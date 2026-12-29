"""Conditions at the airports (GET /api/weather/airports): the latest report (METAR) for the present hour, the airport's own
forecast (TAF) for any other.

The source is aviationweather.gov (NOAA, public domain, no key): two files with every METAR and every TAF in the world. Each is
fetched at most every 10 minutes for everybody together, only when somebody asks, and kept in data/weather/ for both gunicorn
workers. An airport without a station of its own gets the nearest one within 40 km.

This is information for planning, no weather briefing. CNS_AWC_BASE points at a stub in the tests and the browser harness.
"""
import contextlib
import csv
import io
import logging
import math
import os
import re
import threading
import time
import xml.etree.ElementTree as ET
import zlib

from sim import haversine
from weather import FETCH_S, HOUR, SEATS, BadRequest, Unavailable, download, file_age, iso, locked, stamp, this_hour, write_file

log = logging.getLogger(__name__)

VFR_CEIL_FT, VFR_VIS_M = 1500, 5000         # below these no VFR take-off or landing in a control zone (SERA.5005)
FAIR_CEIL_FT, FAIR_VIS_M = 3000, 8000       # below these we call it marginal: our own limit, no rule
RANK = {'ok': 0, 'marginal': 1, 'below': 2}


def category(vis_m, ceil_ft):
    """below | marginal | ok; None when neither is known."""
    if vis_m is None and ceil_ft is None:
        return None
    vis, ceil = 99999 if vis_m is None else vis_m, 99999 if ceil_ft is None else ceil_ft
    if vis < VFR_VIS_M or ceil < VFR_CEIL_FT:
        return 'below'
    return 'marginal' if vis < FAIR_VIS_M or ceil < FAIR_CEIL_FT else 'ok'


def _number(text):
    """A finite number, else None."""
    try:
        v = float(text)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _visibility(miles):
    """The source's statute miles -> metres as reported. "6+" is its word for 9999 and CAVOK, "10+" for ten miles or more:
    10 km or more. Converting back lands on the steps of a report: 50 m below 800 m, 100 m above."""
    text = (miles or '').strip()
    v = _number(text.rstrip('+'))
    if v is None or v < 0:
        return None
    m = v * 1609.344
    if m >= 9950 or (text.endswith('+') and v >= 6):
        return 10000
    step = 50 if m < 800 else 100
    return round(m / step) * step


def _wind_at(degrees, speed, gust):
    """{from, kt, gust}, or None without a speed. The source writes a variable wind as VRB or as 0 degrees; north is 360."""
    kt, g, way = _number(speed), _number(gust), _number(degrees)
    if kt is None or not 0 <= kt < 300:
        return None
    way = 0 if kt == 0 else round(way) if way and 0 < way <= 360 else None
    return {'from': way, 'kt': round(kt), 'gust': round(g) if g and kt < g < 300 else None}


def _ceiling(layers):
    """Lowest broken, overcast or obscured layer in feet; None when there is none."""
    return min((round(base) for cover, base in layers if cover in ('BKN', 'OVC', 'OVX') and base is not None), default=None)


def _text(v, limit):
    return ''.join(c if c.isprintable() else ' ' for c in v or '').strip()[:limit]


def _gunzip(blob, limit=40 * 1024 * 1024):
    d = zlib.decompressobj(31)
    out = d.decompress(blob, limit)
    if not d.eof:
        raise ValueError('cut off or too large')
    return out.decode('utf-8', 'replace')


class Station:
    """What the world files say about one station: a METAR, or a TAF with its groups."""
    __slots__ = ('id', 'la', 'lo', 'time', 'raw', 'data')

    def __init__(self, sid, la, lo, t, raw, data):
        self.id, self.time, self.raw, self.data = sid, t, _text(raw, 2000), data
        la, lo = _number(la), _number(lo)
        self.la, self.lo = (la, lo) if la is not None and lo is not None and -90 <= la <= 90 and -180 <= lo <= 180 else (None, None)


_NO_CLOUD = re.compile(r'\b(CLR|SKC|NSC|NCD|CAVOK)\b')
_CLOUD_OF_UNKNOWN_HEIGHT = re.compile(r'\b(BKN|OVC|VV)///')


def parse_metars(blob):
    """The METAR world file (csv.gz) -> {station id: Station}. Rows that make no sense are left out; an unknown layout raises."""
    rows = csv.reader(io.StringIO(_gunzip(blob)))
    head = next(rows, [])
    at = {k: head.index(k) for k in ('raw_text', 'station_id', 'observation_time', 'latitude', 'longitude', 'temp_c', 'wind_dir_degrees',
                                     'wind_speed_kt', 'wind_gust_kt', 'visibility_statute_mi', 'wx_string')}
    layers = [i for i, k in enumerate(head) if k == 'sky_cover']            # the same two headings four times over
    out = {}
    for r in rows:
        try:
            sid, raw, t = r[at['station_id']], r[at['raw_text']], stamp(r[at['observation_time']])
            said = re.split(r'\s(?:RMK|TEMPO|BECMG|NOSIG)\b', raw)[0]       # the trend and the remarks are not the report
            sky = [(r[i], _number(r[i + 1])) for i in layers if r[i]]
            ceil = _ceiling(sky)
            out[sid] = Station(sid, r[at['latitude']], r[at['longitude']], t, raw, {
                'wind': _wind_at(r[at['wind_dir_degrees']], r[at['wind_speed_kt']], r[at['wind_gust_kt']]),
                'vis': _visibility(r[at['visibility_statute_mi']]), 'ceil': ceil,
                'dark': ceil is None and bool(_CLOUD_OF_UNKNOWN_HEIGHT.search(said) or not (sky or _NO_CLOUD.search(said))),
                'temp': _number(r[at['temp_c']]), 'wx': r[at['wx_string']]})
        except (ValueError, IndexError):
            continue
    if len(out) < 1:
        raise ValueError('no reports in the file')
    return out


def parse_tafs(blob):
    """The TAF world file (xml.gz) -> {station id: Station}, data = {from, to, groups}. The groups in order of their start, the
    opening one first; the source has already carried over in a BECMG group what it leaves unsaid."""
    text = _gunzip(blob)
    if '<!DOCTYPE' in text or '<!ENTITY' in text:       # the real file has neither, so nothing can be made to expand
        raise ValueError('a document type in the TAF file')
    out = {}
    for e in ET.fromstring(text).iter('TAF'):
        try:
            sid, groups = e.findtext('station_id'), []
            for f in e.iter('forecast'):
                sky = [(s.get('sky_cover'), _number(s.get('cloud_base_ft_agl'))) for s in f.iter('sky_condition')]
                sky += [('OVX', _number(f.findtext('vert_vis_ft')))]
                kind, end = f.findtext('change_indicator') or '', stamp(f.findtext('fcst_time_to'))
                groups.append({'kind': kind, 'from': stamp(f.findtext('fcst_time_from')), 'to': end,
                               'done': stamp(f.findtext('time_becoming')) if f.findtext('time_becoming') else end,
                               'prob': _number(f.findtext('probability')),
                               'wind': _wind_at(f.findtext('wind_dir_degrees'), f.findtext('wind_speed_kt'), f.findtext('wind_gust_kt')),
                               'vis': _visibility(f.findtext('visibility_statute_mi')), 'ceil': _ceiling(sky), 'sky': any(c for c, b in sky if c != 'OVX' or b is not None),
                               'wx': ' '.join(w for w in (f.findtext('wx_string') or '').split() if w != 'NSW')})
            groups.sort(key=lambda g: (g['from'], g['kind'] != ''))
            if sid and groups:
                out[sid] = Station(sid, e.findtext('latitude'), e.findtext('longitude'), stamp(e.findtext('issue_time')), e.findtext('raw_text'),
                                   {'from': stamp(e.findtext('valid_time_from')), 'to': stamp(e.findtext('valid_time_to')), 'groups': groups})
        except (ValueError, TypeError, AttributeError):
            continue
    if len(out) < 1:
        raise ValueError('no forecasts in the file')
    return out


_WX = {'DZ': 'drizzle', 'RA': 'rain', 'SN': 'snow', 'SG': 'snow grains', 'IC': 'ice crystals', 'PL': 'ice pellets', 'GR': 'hail', 'GS': 'small hail',
       'UP': 'precipitation', 'BR': 'mist', 'FG': 'fog', 'FU': 'smoke', 'VA': 'volcanic ash', 'DU': 'dust', 'SA': 'sand', 'HZ': 'haze',
       'PO': 'dust whirls', 'SQ': 'squalls', 'FC': 'a funnel cloud', 'SS': 'a sandstorm', 'DS': 'a dust storm'}
_WX_WAY = {'MI': 'shallow %s', 'PR': 'partial %s', 'BC': 'patches of %s', 'DR': 'drifting %s', 'BL': 'blowing %s', 'SH': '%s showers', 'FZ': 'freezing %s'}


def in_words(wx):
    """Weather codes in plain words: "-SHRA BR" -> "light rain showers and mist". Codes we do not know are left out."""
    out = []
    for code in wx.split():
        m = re.fullmatch(r'(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:[A-Z]{2})*)', code)
        if not m:
            continue
        said = ' and '.join(_WX[p] for p in re.findall('..', m[3]) if p in _WX)
        if m[2] == 'TS':
            said = 'thunderstorms' + (f' with {said}' if said else '')
        elif m[2]:
            said = _WX_WAY[m[2]] % said if said else 'showers' if m[2] == 'SH' else ''
        if said:
            said = {'+': 'heavy ', '-': 'light '}.get(m[1], '') + said + (' nearby' if m[1] == 'VC' else '')
            # The source splits -RADZ into two codes; "light rain and light drizzle" says light once too often.
            if out and said.startswith('light ') and out[-1].startswith('light '):
                said = said[6:]
            out.append(said)
    return ' and '.join(out) if len(out) < 3 else ', '.join(out[:-1]) + ' and ' + out[-1]


LOW_FT, WINDY_KT = 5000, 15           # a cloud base above this (where CAVOK stops looking too) or a lighter wind is no warning


def _worse(now, g):
    """What a passing group makes worse than the prevailing condition, in words; '' when nothing worth saying."""
    out, wx = [], in_words(g['wx']) if g['wx'] != now['wx'] else ''
    if g['vis'] is not None and g['vis'] < (10000 if now['vis'] is None else now['vis']):
        out.append(f"{g['vis']:,} m" + (f' in {wx}' if wx else ''))
    elif wx:
        out.append(wx)
    if g['ceil'] is not None and g['ceil'] < min(LOW_FT, LOW_FT if now['ceil'] is None else now['ceil']):
        out.append(f"cloud base {g['ceil']:,} ft")
    top = lambda w: max(w['kt'], w['gust'] or 0) if w else 0
    if top(g['wind']) > max(top(now['wind']), WINDY_KT - 1):
        out.append(f"gusts to {g['wind']['gust']} kt" if g['wind']['gust'] else f"wind {g['wind']['kt']} kt")
    return ', '.join(out)


def taf_at(taf, t):
    """A TAF at one hour: (condition, worse in words or None, worst category or None), or None outside its validity.
    The condition is the opening group, then every FM and BECMG change that has taken effect. A change still under way, TEMPO
    and PROB only show in `worse`, and only for what they make worse."""
    if not taf['from'] <= t <= taf['to']:
        return None
    now, passing = None, []
    for g in taf['groups']:
        if g['kind'] in ('TEMPO', 'PROB'):
            if g['from'] <= t < g['to']:
                chance = f"{g['prob']:.0f}% chance " if g['prob'] else ''
                passing.append((chance + ('of ' if g['kind'] == 'PROB' else 'at times ' + ('of ' if chance else '')), g))
        elif g['from'] <= t:
            if g['kind'] == 'BECMG' and t < g['done']:
                passing.append((f"by {iso(g['done'])[11:16]} UTC ", g))
            elif g['kind'] == 'BECMG' and now:                  # what a change leaves unsaid stays as it was
                now = {**g, **{k: now[k] for k in ('wind', 'vis') if g[k] is None}, **({} if g['sky'] else {'ceil': now['ceil'], 'sky': now['sky']})}
            else:
                now = g
    if now is None:
        return None
    said, worst = [], category(now['vis'], now['ceil'])
    for how, g in passing:
        what = _worse(now, g)
        if what:
            said.append(how + what)
            both = category(min((v for v in (g['vis'], now['vis']) if v is not None), default=None), min((c for c in (g['ceil'], now['ceil']) if c is not None), default=None))
            worst = max(worst, both, key=lambda c: RANK.get(c, -1))
    return now, '; '.join(said) or None, worst if said else None


AWC = 'https://aviationweather.gov/data/cache'
FRESH_S = 10 * 60           # a world file is fetched at most this often, for everybody together
OLD_S = 20 * 60             # older than this (nobody asked for a while): the request waits for the new one
REPORT_S = 2 * HOUR         # a METAR older than this says nothing about now
FORECAST_S = 12 * HOUR      # nor does a TAF file this old, when no newer one can be had
FILE_WAIT_S = 6
FILE_RETRY_S = 60
FILE_BYTES = 8 * 1024 * 1024
NEAR_KM = 40


class WorldFile:
    """One world file, on disk for both workers and parsed in memory. `parse(blob)` -> {id: Station}."""

    def __init__(self, path, url, parse, fetch, clock, wait_s):
        self._path, self._url, self._parse, self._fetch, self._clock, self._wait_s = path, url, parse, fetch, clock, wait_s
        self._lock, self._busy, self._seats = threading.Lock(), False, threading.BoundedSemaphore(SEATS)
        self._read, self._table, self._cells = None, {}, {}     # the file time that is in memory, and its stations

    def age(self):
        return file_age(self._path, self._clock())

    def ready(self, too_old):
        """Bring the file up to date and in memory. False when it is missing or older than `too_old`."""
        age = self.age()
        if age is None or age >= FRESH_S:
            done = self._refresh()
            if (age is None or age >= OLD_S) and self._seats.acquire(blocking=False):
                try:
                    done.wait(self._wait_s)
                finally:
                    self._seats.release()
        self._load()
        age = self.age()
        return bool(self._table) and age is not None and age <= too_old

    def _refresh(self):
        """Fetch the file in a thread, one at a time over both workers. Returns an Event that is set when it is over."""
        with self._lock:
            if not self._busy:
                self._busy = threading.Event()
                threading.Thread(target=self._fetch_it, args=(self._busy,), name='weather-reports', daemon=True).start()
            return self._busy

    def _fetch_it(self, done):
        try:
            with locked(self._path + '.lock') as mine:
                age, failed = self.age(), file_age(self._path + '.failed', self._clock())
                if not mine:                                    # the other worker has it: wait for its file
                    end = time.monotonic() + self._wait_s
                    while time.monotonic() < end and (age is None or age >= FRESH_S):
                        time.sleep(.2)
                        age = self.age()
                elif (age is None or age >= FRESH_S) and not (failed is not None and 0 <= failed < FILE_RETRY_S):
                    try:
                        blob = self._fetch(self._url, FILE_BYTES, FETCH_S)
                        table = self._parse(blob)               # a file that cannot be read never replaces a good one
                        write_file(self._path, blob, self._clock())
                        with self._lock:
                            self._keep(table, os.path.getmtime(self._path))
                    except Exception as e:
                        log.warning('weather reports %s failed: %s: %s', os.path.basename(self._path), type(e).__name__, e)
                        write_file(self._path + '.failed', b'', self._clock())
        except OSError:
            log.exception('weather reports')
        finally:
            with self._lock:
                self._busy = False
            done.set()

    def _load(self):
        with self._lock:
            try:
                written = os.path.getmtime(self._path)
                if written == self._read:
                    return
                with open(self._path, 'rb') as f:
                    table = self._parse(f.read())
            except FileNotFoundError:
                return
            except (ValueError, OSError, EOFError, zlib.error, ET.ParseError) as e:
                log.warning('weather file %s removed: %s', os.path.basename(self._path), e)
                with contextlib.suppress(OSError):
                    os.remove(self._path)
                return
            self._keep(table, written)

    def _keep(self, table, written):
        cells = {}
        for s in table.values():
            if s.la is not None:
                cells.setdefault((math.floor(s.la), (math.floor(s.lo) + 180) % 360 - 180), []).append(s)
        self._read, self._table, self._cells = written, table, cells

    def get(self, sid):
        return self._table.get(sid)

    def near(self, la, lo):
        """[(km, Station)] within NEAR_KM, nearest first, from the one-degree cells around the point."""
        reach = NEAR_KM / 111
        across = min(180, math.ceil(reach / max(.002, math.cos(math.radians(min(90, abs(la) + reach))))))
        cells = {(j, (math.floor(lo) + i + 180) % 360 - 180) for j in range(math.floor(la - reach), math.floor(la + reach) + 1) for i in range(-across, across + 1)}
        found = [(haversine(la, lo, s.la, s.lo), s) for c in cells for s in self._cells.get(c, ())]
        return sorted((f for f in found if f[0] <= NEAR_KM), key=lambda f: f[0])


class AirportConditions:
    """Reports and forecasts per airport. `locate(ident)` -> (lat, lon) or None."""

    def __init__(self, folder, locate, fetch=download, clock=time.time, wait_s=FILE_WAIT_S):
        base = (os.environ.get('CNS_AWC_BASE') or AWC).rstrip('/')
        self._locate, self.clock = locate, clock
        self.metars, self.tafs = (WorldFile(os.path.join(folder, name), f'{base}/{name}', parse, fetch, clock, wait_s)
                                  for name, parse in (('metars.cache.csv.gz', parse_metars), ('tafs.cache.xml.gz', parse_tafs)))

    def answer(self, idents, t):
        """The page's answer for airports at an hour: the reports for the present one, the forecasts for any other.
        Raises Unavailable when the world file cannot be had."""
        now = t == this_hour(self.clock())
        file, say = (self.metars, self._report) if now else (self.tafs, self._forecast)
        if not file.ready(REPORT_S if now else FORECAST_S):
            raise Unavailable('The airport reports cannot be had right now. Try again in a minute.', FILE_RETRY_S)
        return {'source': 'aviationweather.gov', 'airports': {i: self._airport(i, file, lambda s: say(s, t)) for i in idents}}

    def _airport(self, ident, file, say):
        """What the airport's own station says, else the nearest one within 40 km that has something to say."""
        own = file.get(ident)
        said, km = say(own) if own else None, 0
        if not said:
            place = self._locate(ident) or ((own.la, own.lo) if own and own.la is not None else None)
            for km, own in file.near(*place) if place else ():
                said = say(own)
                if said:
                    break
        return {'station': own.id, 'km': round(km), **said} if said else None

    def _report(self, s, t):
        d = s.data
        if self.clock() - s.time > REPORT_S or (d['wind'] is None and d['vis'] is None and d['ceil'] is None):
            return None
        return self._condition(d, 'report', s.time, s.raw, None if d['temp'] is None else round(d['temp']), d['dark'])

    def _forecast(self, s, t):
        at = taf_at(s.data, t)
        if not at:
            return None
        d, worse, worst = at
        return {**self._condition(d, 'forecast', t, s.raw, None, not d['sky']), 'issued': iso(s.time), 'worse': worse, 'worseCat': worst}

    @staticmethod
    def _condition(d, kind, t, raw, temp, dark):
        """`ceilUnknown` is there only when the station says nothing about the clouds: ceilFt null then means not known, not none."""
        return {'kind': kind, 'time': iso(t), 'wind': d['wind'], 'visM': d['vis'], 'visMore': d['vis'] == 10000, 'ceilFt': d['ceil'],
                **({'ceilUnknown': True} if dark else {}), 'tempC': temp, 'wx': _text(d['wx'], 60) or None, 'raw': raw, 'cat': category(d['vis'], d['ceil'])}


MAX_IDS = 40


def parse_ids(text):
    """`ids` -> [ident], upper case, each once."""
    ids = list(dict.fromkeys(i.strip().upper() for i in (text or '').split(',') if i.strip()))
    if not ids or not all(re.fullmatch(r'[A-Z0-9-]{2,10}', i) for i in ids):
        raise BadRequest('Give the airports as a list of codes, like EHLE,EDDF.')
    if len(ids) > MAX_IDS:
        raise BadRequest(f'At most {MAX_IDS} airports at a time.')
    return ids
