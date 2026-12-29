"""The public aircraft catalogue (/catalog): which catalog values may be shown, and in which words.

/catalog is open to everyone, so this module is a whitelist, not a filter: a catalog row is first cut down to
PUBLIC_FIELDS and every line on the page is worded from that cut. A new column in the Notion sync stays private until
somebody adds it here.

`source` is never copied: it holds internal working notes. One yes/no per figure is read from it (`_ours`): the sync
says "manufacturer-stated" about a whole row, while the note may say that the battery or the runway in that row is our
own estimate. Without that mark the page would put our number in a manufacturer's mouth. For the same reason a box
the sync only writes when it is ticked (reserves, several chargers) reads as not stated, or not at all, when it is not.

Everything here is a pure function of the catalog rows except the photos (files) and the page cache at the end.
"""
import contextlib
import hashlib
import math
import os
import re
import tempfile
import threading

from werkzeug.utils import safe_join

SITE = 'https://cns.nrg2fly.nl'          # canonical and share-card addresses need the public host, not the request's

PUBLIC_FIELDS = (
    'id', 'aircraft_id', 'name', 'oem', 'type', 'status', 'certification_year', 'propulsion', 'country',
    'profile_label', 'seats', 'load_kg', 'mtow_kg', 'range_km', 'range_incl_reserves', 'regime', 'speed_kmh',
    'max_flight_duration_min', 'battery_kwh', 'max_charge_kw', 'simultaneous_charging', 'runway_req', 'confidence',
)

NOT_PUBLISHED = 'Not published'
OURS = 'our estimate'
KM_PER_NM = 1.852

# Catalog value -> (words, how far along: 1 to 5). Both spellings of stage 2 occur in the catalog.
STATUS = {
    'concept': ('Concept', 1),
    'in development': ('In development', 2),
    'under construction': ('Under construction', 2),
    'prototype flying': ('Prototype flying', 3),
    'certification pending': ('Certification pending', 4),
    'certified': ('Certified', 5),
}
STAGES = 5
TYPE = {'ctol': 'Conventional take-off', 'stol': 'Short take-off (STOL)', 'evtol': 'Vertical take-off (eVTOL)'}
PROPULSION = {'electric': 'Electric', 'fully electric': 'Electric', 'hybrid': 'Hybrid', 'h2': 'Hydrogen',
              'hydrogen': 'Hydrogen'}
REGIME = {'vfr': 'Visual flight (VFR)', 'ifr+reserves': 'Instrument flight (IFR)', 'ifr': 'Instrument flight (IFR)'}
CONFIDENCE = {'manufacturer-stated': 'Stated by the manufacturer', 'estimated': 'Estimated', 'certified': 'Certified'}
COUNTRY = {'nl': 'Netherlands', 'de': 'Germany', 'us': 'United States', 'usa': 'United States', 'uk': 'United Kingdom',
           'gb': 'United Kingdom', 'fr': 'France', 'at': 'Austria', 'se': 'Sweden', 'cn': 'China', 'si': 'Slovenia'}
SURFACES = ('paved', 'grass', 'gravel', 'dirt', 'water', 'unknown')

# A charge from 20 to 80 % at full power. Above that a battery takes less and less, so a time to 100 % worked out this
# way would flatter.
CHARGE_SHARE = 0.60


# ---- values ------------------------------------------------------------------------------------
def _num(v):
    """A positive finite number, else None: 0, text and NaN all read as 'no value'."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v) if math.isfinite(v) and v > 0 else None


def _text(v):
    return re.sub(r'\s+', ' ', v).strip() if isinstance(v, str) else ''


def _n(v):
    return f'{int(v + 0.5):,}'


def _about(v):
    """A computed figure: three digits are as many as it deserves (1,867 reads 1,870)."""
    return _n(round(v, -max(0, len(str(int(v))) - 3)))


def _slug(v):
    return re.sub(r'[^a-z0-9]+', '-', _text(v).lower()).strip('-')


def _words(table, v):
    """The words for a catalog value; an unknown value keeps its own, with a capital."""
    t = _text(v)
    return table.get(t.lower()) or t[:1].upper() + t[1:]


def _duration(minutes):
    m = int(minutes + 0.5)
    return f'{m} min' if m < 60 else f'{m // 60} h' + (f' {m % 60} min' if m % 60 else '')


def _countries(v):
    return ', '.join(COUNTRY.get(p.strip().lower(), p.strip()) for p in _text(v).split(',') if p.strip())


def _line(name, value, more='', missing=NOT_PUBLISHED):
    """One line of the detail view; a missing value says so instead of reading 0."""
    return {'name': name, 'value': value or missing, 'more': more if value else '', 'known': bool(value)}


def _runway(p):
    """Runway needed, in words, or '' when the catalog does not say."""
    req = p.get('runway_req')
    req = {k: v for k, v in req.items() if k in SURFACES} if isinstance(req, dict) else {}
    if 'vtol' in _text(p.get('type')).lower() or (req and all(v == 0 for v in req.values())):
        return 'None, takes off and lands vertically'
    if not req:
        return ''
    if len(req) == len(SURFACES) and len(set(req.values())) == 1:
        m = _num(req['paved'])
        return f'{_n(m)} m, any surface' if m else ''
    known = [(s, _num(req[s])) for s in SURFACES if s in req and s != 'unknown']
    lengths = {m for _, m in known}
    if lengths == {None}:
        return ' or '.join(s for s, _ in known).capitalize() + ', length not published'
    if len(lengths) == 1:
        return f'{_n(lengths.pop())} m, ' + ' or '.join(s for s, _ in known)
    return ', '.join(f'{_n(m)}\u00a0m\u00a0{s}' for s, m in known if m)      # breaks at the comma, not inside a length


# Per figure: how the page names it when it is ours, and the words a note uses for it.
_FIGURES = {
    'range': ('the range', r'range'),
    'speed': ('the cruise speed', r'speed|cruise'),
    'endurance': ('the longest flight', r'endurance|flight (?:time|duration)'),
    'battery': ('the battery', r'batter(?:y|ies)'),
    'power': ('the charging power', r'charg(?:e|ing)'),
    'seats': ('the number of seats', r'seats?|passengers?|pax'),
    'payload': ('the payload', r'payload'),
    'mtow': ('the take-off weight', r'mtow|mtom|take-?off (?:weight|mass)'),
    'runway': ('the runway', r'runway|field length'),
    'certification': ('the certification year', r'certification|entry into service'),
}
# A range "entered" with or without reserves is a remark about the reserves, which have their own line.
_CALLED_OURS = re.compile(r'\b(?:estimat\w+|assum\w+|derived|calculated|guess\w*|placeholder|not published'
                          r'|user-provided (?:figures?|values?|numbers?))\b|\bentered\b(?!.*\breserves?\b)', re.I)


def _ours(row):
    """The figures the working note calls an estimate, an assumption or otherwise ours; the note itself goes nowhere.
    One sentence is one claim: it marks every figure it names. A mark too many only makes us modest, a mark too few
    makes the manufacturer say something it never said."""
    note = row.get('source')
    claims = [c for c in re.split(r'[;\n]|\.(?=\s+[^\sa-z\d]|\s*$)', note if isinstance(note, str) else '') if _CALLED_OURS.search(c)]
    return {k for k, (_, words) in _FIGURES.items() if any(re.search(rf'\b(?:{words})\b', c, re.I) for c in claims)}


# ---- one profile (a cabin or mission of an aircraft) -------------------------------------------
def _profile(row):
    p = {k: row.get(k) for k in PUBLIC_FIELDS}
    label = _text(p['profile_label'])
    ferry = bool(re.search(r'\b(empty|ferry|0 pax)\b', label, re.I))
    cargo = bool(re.search(r'\b(cargo|uncrewed)\b', label, re.I))
    # The catalog needs seats >= 1, so a cargo or empty flight carries a placeholder 1 that must not be shown.
    seats = None if ferry or cargo else _num(p['seats'])
    rng, speed, battery, power = (_num(p[k]) for k in ('range_km', 'speed_kmh', 'battery_kwh', 'max_charge_kw'))
    propulsion = _words(PROPULSION, p['propulsion'])
    electric = propulsion == 'Electric'
    load, mtow, most = _num(p['load_kg']), _num(p['mtow_kg']), _num(p['max_flight_duration_min'])
    simul = p['simultaneous_charging'] if isinstance(p['simultaneous_charging'], dict) else {}
    at_once = int(_num(simul.get('max')) or 1) if simul.get('enabled') else 1
    runway = _runway(p)
    shown = {'range': rng, 'speed': speed, 'endurance': most, 'battery': battery, 'power': power, 'seats': seats, 'payload': load,
             'mtow': mtow, 'runway': runway, 'certification': _num(p['certification_year'])}
    ours = {k for k in _ours(row) if shown[k]}

    def more(key, *parts):      # what stands beside a figure: the same in other units, and whether it is ours
        return ', '.join([x for x in parts if x] + ([OURS] if key in ours else []))

    seat_text = 'No passengers' if ferry else 'Cargo only' if cargo else _n(seats) if seats else NOT_PUBLISHED
    range_text = f'{_n(rng)} km' if rng else NOT_PUBLISHED
    battery_text = f'{_n(battery)} kWh' if battery else NOT_PUBLISHED
    power_text = f'{_n(power)} kW' if power else NOT_PUBLISHED
    nm = f'{_n(rng / KM_PER_NM)} NM' if rng else ''
    speed_alt = more('speed', speed and f'{_n(speed / KM_PER_NM)} kt')
    per100 = battery / rng * 100 if electric and battery and rng else None
    charge = battery * CHARGE_SHARE / power * 60 if battery and power else None

    sure = CONFIDENCE.get(_text(p['confidence']).lower(), '')
    if ours and sure and sure != CONFIDENCE['estimated']:
        *others, last = [name for k, (name, _) in _FIGURES.items() if k in ours]
        sure += f", except {', '.join(others)} and {last}, which are our estimates" if others else f', except {last}, which is our estimate'

    spec = [
        ('Flight', [
            _line('Range', rng and range_text, more('range', nm)),
            _line('Reserves', rng and p['range_incl_reserves'] is True and 'Included in the range', missing='Not stated' if rng else NOT_PUBLISHED),
            _line('Cruise speed', speed and f'{_n(speed)} km/h', speed_alt),
            _line('Flight rules', _words(REGIME, p['regime']), 'as we plan it'),      # our choice for the simulator, for every aircraft
        ] + ([_line('Longest flight', _duration(most), more('endurance'))] if most else [])),
        ('Battery and charging', [
            _line('Battery', battery and battery_text, more('battery')),
            _line('Charging power', power and power_text, more('power', 'the most it accepts')),
        ] + ([_line('Charge time', f'About {_duration(charge)}', 'from 20 to 80%')] if charge else [])
          + ([_line('Charges on', f'Up to {at_once} chargers at once')] if battery and at_once > 1 else [])
          + ([_line('Energy per 100 km', f'About {_about(per100)} kWh')] if per100 else [])
          + ([_line('Per seat, per 100 km', f'About {per100 / seats:.1f} kWh')] if per100 and seats else [])),
        ('Cabin and weight', [
            _line('Seats', '' if seat_text == NOT_PUBLISHED else seat_text, more('seats')),
            _line('Payload', load and f'{_n(load)} kg' or ('None, empty flight' if ferry else ''), more('payload')),
            _line('Take-off weight', mtow and f'{_n(mtow)} kg', more('mtow', 'maximum')),
        ]),
        ('Aircraft', [
            _line('Type', _words(TYPE, p['type'])),
            _line('Runway needed', runway, more('runway')),
            _line('Propulsion', propulsion),
        ]),
    ]
    return {
        'key': '', 'label': 'Empty flight' if ferry else re.sub(r'\bpax\b', 'seats', label) or 'Standard', 'ferry': ferry,
        'propulsion': propulsion, 'propulsion_key': _slug(propulsion),
        'seats': seats, 'seats_text': seat_text, 'seats_alt': more('seats'),
        'range': rng, 'range_text': range_text, 'range_alt': nm,
        'range_note': more('range', 'incl. reserves' if p['range_incl_reserves'] is True else 'reserves not stated') if rng else '',
        'battery': battery, 'battery_text': battery_text, 'battery_alt': more('battery'),
        'speed_text': f'{_n(speed)} km/h' if speed else NOT_PUBLISHED, 'speed_alt': speed_alt,
        'power': power, 'power_text': power_text, 'power_alt': more('power'),
        'card': 'Range {}, battery {}, charging power {}.'.format(*(text + (f' ({OURS})' if k in ours else '') for k, text in
                (('range', range_text), ('battery', battery_text), ('power', power_text)))),
        'ours': ours, 'spec': spec, 'sure': sure or 'Not rated yet', 'energy': bool(per100), 'charge': bool(charge),
    }


# ---- one aircraft ------------------------------------------------------------------------------
def _aircraft(key, rows):
    head = {k: rows[0].get(k) for k in PUBLIC_FIELDS}
    maker = _text(head['oem'])
    name = _text(head['name']).split(' — ')[0].strip()       # "Microliner — 9 seats": the profile has its own control
    if maker and name.lower().startswith(maker.lower() + ' '):
        name = name[len(maker) + 1:]
    status, stage = STATUS.get(_text(head['status']).lower(), (_words({}, head['status']), 0))
    year = int(_num(head['certification_year']) or 0)
    profiles = [_profile(r) for r in rows]
    if len({p['propulsion'] for p in profiles}) > 1:       # one airframe flown electric and hybrid: say which is which
        for p in profiles:
            p['label'] += ', ' + p['propulsion'].lower()
    used = set()
    for p in profiles:
        k = base = _slug(p['label']) or 'standard'
        n = 2
        while k in used:
            k, n = f'{base}-{n}', n + 1
        used.add(k)
        p['key'] = k
        p['spec'][-1][1].extend([
            _line('Status', status),
            _line('Certification', str(year) if year else '', ', '.join(
                ([] if stage == STAGES else ['planned']) + ([OURS] if 'certification' in p['ours'] else []))),
            _line('Country', _countries(head['country'])),
        ])
    kind = _words(TYPE, head['type'])
    powers = [w for w in dict.fromkeys(p['propulsion'] for p in profiles) if w]
    return {
        'key': key, 'maker': maker, 'name': name or 'Unnamed aircraft', 'status': status or 'Status not published', 'stage': stage,
        'status_key': _slug(status), 'type': kind, 'type_key': _slug(head['type']), 'profiles': profiles, 'photo': None,
        'power': ' or '.join([*powers[:1], *(w.lower() for w in powers[1:])]),
    }


def lead(aircraft):
    """The profile a card opens with: the most seats, as the page is sorted (catalog.js does the same for its orders)."""
    return max(aircraft['profiles'], key=lambda p: p['seats'] or 0)


def _scale(values, step):
    top = max([v for v in values if v] or [0])
    return int(math.ceil(top / step) * step) or step


def grouped(rows):
    """[(key, rows)]: the rows of one airframe together, in catalog order. The key is safe in an address."""
    groups = {}
    for r in rows:
        if isinstance(r, dict):
            groups.setdefault(_text(r.get('aircraft_id')) or _text(r.get('id')) or _text(r.get('name')), []).append(r)
    out, taken = [], set()
    for raw, group in groups.items():
        key = re.sub(r'[^A-Za-z0-9_-]+', '-', raw).strip('-')[:64] or 'aircraft'
        while key in taken:
            key += '-2'
        taken.add(key)
        out.append((key, group))
    return out


def build(rows):
    """Everything the page shows, from the catalog rows: one entry per airframe, most seats first."""
    fleet = [_aircraft(key, group) for key, group in grouped(rows)]
    fleet.sort(key=lambda a: (-(lead(a)['seats'] or 0), a['name'].lower()))
    everyone = [p for a in fleet for p in a['profiles']]
    scale = {'range': _scale([p['range'] for p in everyone], 100), 'seats': _scale([p['seats'] for p in everyone], 10)}
    for p in everyone:
        p['range_pct'] = round((p['range'] or 0) / scale['range'] * 100, 2)
        p['seats_pct'] = round((p['seats'] or 0) / scale['seats'] * 100, 2)
    for a in fleet:
        a['lead'] = lead(a)['key']

    def options(pairs):       # [(value, words)], each once
        return list(dict(pairs).items())
    order = {_slug(words): n for words, n in STATUS.values()}
    filters = {
        'type': sorted(options((a['type_key'], a['type']) for a in fleet if a['type_key']),
                       key=lambda o: list(TYPE).index(o[0]) if o[0] in TYPE else 9),
        'propulsion': sorted(options((p['propulsion_key'], p['propulsion']) for p in everyone if p['propulsion_key'])),
        'status': sorted(options((a['status_key'], a['status']) for a in fleet if a['status_key']),
                         key=lambda o: order.get(o[0], 0), reverse=True),
    }
    return {'fleet': fleet, 'scale': scale, 'filters': filters}


# ---- photos ------------------------------------------------------------------------------------
# A photo is asked for by aircraft, never by its file: file names are working material. Only these sizes are made.
PHOTO_SIZES = {('webp', 480), ('webp', 960), ('jpg', 1200)}     # card, large screens and the detail view, share card
_PLACEHOLDER = (233, 234, 239)                                  # behind a cut-out with a transparent background
_MAX_PIXELS = 40_000_000


def photo_file(row, base_dir, data_dir):
    """The photo of a catalog row on disk: the one uploaded in Notion, else the one in pics/, else None."""
    url, image = _text(row.get('image_url')), _text(row.get('image'))
    tries = [safe_join(os.path.join(data_dir, 'plane_images'), url[len('/plane-images/'):]) if url.startswith('/plane-images/') else None,
             safe_join(os.path.join(base_dir, 'pics'), image) if image else None]
    return next((t for t in tries if t and os.path.isfile(t)), None)


def version(data):
    return hashlib.sha1(data).hexdigest()[:12]


def _photo_info(path):
    """{version, width, height} for the page: the version makes a replaced photo a new address."""
    if not path:
        return None
    st = os.stat(path)
    size = (3, 2)
    try:
        from PIL import Image
        with Image.open(path) as im:
            turned = 'exif' in im.info and im.getexif().get(274) in (5, 6, 7, 8)      # orientation: a phone photo on its side
            size = im.size[::-1] if turned else im.size
    except Exception:      # an SVG, or a file Pillow cannot read: served as it is, in the 3:2 frame every card has
        pass
    return {'v': version(f'{os.path.basename(path)}{st.st_mtime_ns}{st.st_size}'.encode()), 'w': size[0], 'h': size[1]}


_making = threading.Lock()      # one at a time in this process: a large photo takes hundreds of megabytes while it is open


def small_photo(src, cache_dir, key, width, ext):
    """Path of the small version of `src`, made on first use; None when it cannot be made (serve the original)."""
    st = os.stat(src)
    out = os.path.join(cache_dir, f'{key}-{width}-{st.st_mtime_ns}-{st.st_size}.{ext}')
    if os.path.exists(out):
        return out
    with _making:      # whoever waited here finds it made
        return out if os.path.exists(out) else _make_small(src, out, cache_dir, key, width, ext)


def _make_small(src, out, cache_dir, key, width, ext):
    """Never enlarges. The temp file is opened first, so a disk that cannot be written costs no decoding per request."""
    tmp = None
    try:
        from PIL import Image, ImageOps
        os.makedirs(cache_dir, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=cache_dir, suffix='.tmp')
        with os.fdopen(fd, 'wb') as f, Image.open(src) as im:
            if im.size[0] * im.size[1] > _MAX_PIXELS:
                raise ValueError('photo too large')
            im.draft('RGB', (2 * width, 2 * width if ext == 'webp' else 2 * 630))      # a JPEG is read at a fraction of its size
            ImageOps.exif_transpose(im, in_place=True)
            im = im.convert('RGBA')
            back = Image.new('RGBA', im.size, _PLACEHOLDER + (255,))
            back.alpha_composite(im)
            im = back.convert('RGB')
            if ext == 'jpg':       # share cards are 1200 x 630
                h = min(im.height, round(im.width * 630 / 1200))
                w = round(h * 1200 / 630)
                left, top = (im.width - w) // 2, (im.height - h) // 2
                im = im.crop((left, top, left + w, top + h))
            if im.width > width:
                im = im.resize((width, max(1, round(im.height * width / im.width))), Image.LANCZOS)
            im.save(f, format='WEBP' if ext == 'webp' else 'JPEG', quality=80)
        os.replace(tmp, out)
    except Exception:
        with contextlib.suppress(OSError, TypeError):
            os.remove(tmp)
        return None
    with contextlib.suppress(OSError):      # the version it replaces; another worker may be at it too
        for old in os.listdir(cache_dir):
            if old.startswith(f'{key}-{width}-') and old.endswith('.' + ext) and old != os.path.basename(out):
                os.remove(os.path.join(cache_dir, old))
    return out


# ---- the page, once per catalog ----------------------------------------------------------------
# simulator.planes is a new list whenever the catalog file changes, so the list itself is the cache key. Pages are kept
# per open aircraft (its share card differs), which the catalog bounds.
_cache = {'rows': None}
_lock = threading.Lock()


def current(rows, base_dir, data_dir):
    """{'data', 'photos', 'pages'} for this catalog; built on the first request after it changed."""
    global _cache
    c = _cache
    if c['rows'] is not rows:
        with _lock:
            c = _cache
            if c['rows'] is not rows:
                data = build(rows)
                photos = {key: photo_file(group[0], base_dir, data_dir) for key, group in grouped(rows)}
                for a in data['fleet']:
                    a['photo'] = _photo_info(photos[a['key']])
                c = _cache = {'rows': rows, 'data': data, 'photos': photos, 'pages': {}}
    return c
