"""Live status of the chargers at NRG2FLY sites (GET /api/charger-status).

Which chargers an airport has a live source for, and what each one is FOR, is written down in
airports/airport_chargers.json under `live`: a provider, its locations, and per charger id a label
and a use. The use is what keeps a car charger from ever reading as an aircraft charger:
  aircraft | ground (airport vehicles) | car (landside) | other (not known what it serves)
An id the provider returns that the catalog does not list still shows, under its own id and the
location's use. A listed charger that the provider leaves out reads as unknown.

The provider is polled here, never by the browser: at most once a minute per worker, one refresh at a
time, and only when somebody asks. The request that finds the answer too old refreshes it, bounded to
a few seconds; every other request gets the last answer at once. When the provider fails, the last
known status stays, marked stale, for 15 minutes; after that every charger reads as unknown.
"""
import json
import logging
import os
import re
import threading
import time
from datetime import datetime, timezone
from urllib.parse import quote

import requests

log = logging.getLogger(__name__)

CACHE_S = 60            # a location is asked at most once a minute (Tap's own data is up to a minute old)
RETRY_S = 30            # after a failure, no sooner than this
STALE_S = 2 * CACHE_S   # an answer this old is marked stale even when nothing failed (nobody asked for a while)
KEEP_S = 15 * 60        # the last known status is shown this long, then it is unknown
SOCKET_S = 4            # connect / read timeout of one call
REFRESH_S = 5           # the whole refresh, all locations side by side
MAX_BYTES = 256 * 1024  # a real answer is about 1 kB
MAX_CHARGERS = 60       # per location

USES = ('aircraft', 'ground', 'car', 'other')
PROVIDERS = {'tap': {'name': 'Tap Electric', 'env': 'CNS_TAP_BASE',
                     'base': 'https://api.tapelectric.app/api/v1',
                     'path': '/public-locations/%s/chargers'}}

# Provider words with case and separators dropped ("OUT_OF_ORDER" = "OutOfOrder").
_BUSY = {'CHARGING', 'OCCUPIED', 'PREPARING', 'FINISHING', 'BLOCKED', 'RESERVED'}
_DOWN = {'INOPERATIVE', 'OUTOFORDER', 'FAULTED', 'UNAVAILABLE', 'REMOVED', 'PLANNED'}


def status_of(word):
    """A provider's status word → free | busy | down | unknown."""
    w = re.sub(r'[^A-Z]', '', word.upper()) if isinstance(word, str) else ''
    if w == 'AVAILABLE':
        return 'free'
    if w in _BUSY or w.startswith('SUSPENDED'):
        return 'busy'
    return 'down' if w in _DOWN else 'unknown'


def _text(v, limit=60):
    """A short printable string, or '' for anything else."""
    return ''.join(c for c in v if c.isprintable()).strip()[:limit] if isinstance(v, str) else ''


def _kw(watt):
    """Watts → kW with one decimal, None when it is no sane number."""
    ok = isinstance(watt, (int, float)) and not isinstance(watt, bool) and 0 < watt <= 10_000_000   # NaN fails both
    return round(watt / 1000, 1) if ok else None


def _evses(connectors):
    """Connectors grouped by the EVSE they hang on: [(status, kW)], in the provider's order. Connectors
    of one EVSE share it, so one car on it takes them all; separate EVSEs are separate places to charge."""
    groups = {}
    for i, c in enumerate(connectors if isinstance(connectors, list) else []):
        if isinstance(c, dict):
            groups.setdefault(_text(c.get('evseUid')) or i, []).append((status_of(c.get('status')), _kw(c.get('powerWatt'))))
    out = []
    for cs in groups.values():
        states = {s for s, _ in cs}
        kws = [kw for _, kw in cs if kw is not None]
        out.append((next((s for s in ('busy', 'free', 'unknown') if s in states), 'down'), max(kws) if kws else None))
    return out


def parse_chargers(answer):
    """The provider's charger list → [{id, status, powerKw}], garbage left out. Raises ValueError when
    the answer is no list at all: that is a failed call, not a location without chargers."""
    if not isinstance(answer, list):
        raise ValueError('not a list of chargers')
    out, seen = [], set()
    for c in answer:
        cid = _text(c.get('id')) if isinstance(c, dict) else ''
        if not cid or cid in seen:
            continue
        seen.add(cid)
        evses = _evses(c.get('connectors')) or [('unknown', None)]
        for n, (status, kw) in enumerate(evses, 1):
            out.append({'id': cid, 'n': n if len(evses) > 1 else 0, 'status': status, 'powerKw': kw})
        if len(out) >= MAX_CHARGERS:
            break
    return out[:MAX_CHARGERS]


def fetch_json(url):
    """GET a JSON answer of at most MAX_BYTES within about SOCKET_S. Raises on anything else."""
    end = time.monotonic() + SOCKET_S
    with requests.get(url, headers={'User-Agent': 'charger-status/1.0', 'Accept': 'application/json'},
                      timeout=SOCKET_S, stream=True, allow_redirects=False) as r:
        if r.status_code != 200:
            raise ValueError(f'HTTP {r.status_code}')
        body = bytearray()
        for chunk in r.iter_content(1):      # a larger block waits until it is full, and the clock below with it
            body += chunk
            if len(body) > MAX_BYTES:
                raise ValueError('answer too large')
            if time.monotonic() > end:
                raise ValueError('answer too slow')
    return json.loads(body.decode('utf-8'))


def _sites(catalog):
    """The catalog's `live` entries, checked: {icao: {provider, locations: [...], plugs: {label: connector}}}."""
    out = {}
    for icao, ap in (catalog or {}).items():
        live = ap.get('live') if isinstance(ap, dict) else None
        if not isinstance(live, dict) or live.get('provider') not in PROVIDERS:
            continue
        locs = [x for x in live.get('locations') or [] if isinstance(x, dict) and _text(x.get('id'))]
        if locs:
            out[icao] = {'provider': PROVIDERS[live['provider']], 'locations': locs,
                         'plugs': {p.get('label'): p.get('connector') for p in ap.get('plugs') or []}}
    return out


class LiveStatus:
    """The per-worker cache over every live location in the catalog. `fetch(url)` returns the parsed
    JSON or raises; it, both clocks and the time a refresh may take are injected by the tests."""

    def __init__(self, catalog, fetch=fetch_json, clock=time.monotonic, wall=time.time, cache_s=None, refresh_s=REFRESH_S):
        self.sites = _sites(catalog)
        self._fetch, self._clock, self._wall, self._refresh_s = fetch, clock, wall, refresh_s
        self._cache_s = float(os.environ.get('CNS_LIVE_CACHE_S') or CACHE_S) if cache_s is None else cache_s
        self._retry_s = min(RETRY_S, self._cache_s)
        self._urls = {loc['id']: self._url(site, loc) for site in self.sites.values() for loc in site['locations']}
        self._last = {}                # location id -> {'chargers', 't' (clock), 'at' (wall)}: the last good answer
        self._next = {}                # location id -> clock time of the next allowed call
        self._failed = {}              # location id -> True while its last call failed
        self._refreshing = threading.Lock()

    @staticmethod
    def _url(site, loc):
        p = site['provider']
        return (os.environ.get(p['env']) or p['base']).rstrip('/') + p['path'] % quote(loc['id'], safe='')

    # ---- refresh -------------------------------------------------------------------------
    def _due(self):
        now = self._clock()
        return [i for i in self._urls if now >= self._next.get(i, now)]

    def refresh(self):
        """Ask the provider for every location that is due. False when another request is already at it."""
        if not self._due():
            return True
        if not self._refreshing.acquire(blocking=False):
            return False
        try:
            box = {}

            def ask(loc_id):
                try:
                    box[loc_id] = parse_chargers(self._fetch(self._urls[loc_id]))
                except Exception as e:             # whatever a provider can do wrong is one thing here: no answer
                    box[loc_id] = e

            ids = self._due()                      # again, now that nobody else is refreshing
            threads = [threading.Thread(target=ask, args=(i,), daemon=True) for i in ids]
            for t in threads:
                t.start()
            end = time.monotonic() + self._refresh_s
            for t in threads:
                t.join(max(0, end - time.monotonic()))
            for i in ids:
                self._store(i, box.get(i, TimeoutError('no answer in time')))
        finally:
            self._refreshing.release()
        return True

    def _store(self, loc_id, got):
        now, bad = self._clock(), isinstance(got, Exception)
        if bad != self._failed.get(loc_id, False):   # log the change, not every minute of an outage
            log.warning('charger status %s: %s', loc_id, f'failed ({got})' if bad else 'back')
        self._failed[loc_id] = bad
        self._next[loc_id] = now + (self._retry_s if bad else self._cache_s)
        if not bad:
            self._last[loc_id] = {'chargers': got, 't': now, 'at': self._wall()}

    # ---- answer --------------------------------------------------------------------------
    def answer(self):
        """Everything the page needs: {'pending', 'airports': {icao: {provider, asOf, ageSec, stale, chargers}}}.
        `pending`: another request is fetching right now and this answer is old or empty, so ask again soon."""
        done = self.refresh()
        airports = {icao: self._airport(site) for icao, site in self.sites.items()}
        return {'pending': not done and any(a['stale'] for a in airports.values()), 'airports': airports}

    def _airport(self, site):
        now, rows, known, stale = self._clock(), [], [], False
        for loc in site['locations']:
            last = self._last.get(loc['id'])
            age = max(0, now - last['t']) if last else None
            if age is None or age > KEEP_S:
                last = None
            else:
                known.append((age, last['at']))
            stale = stale or last is None or age > STALE_S or self._failed.get(loc['id'], False)
            rows += self._rows(site, loc, last)
        age, at = max(known) if known else (None, None)   # the oldest of its locations speaks for the airport
        return {'provider': site['provider']['name'],
                'asOf': datetime.fromtimestamp(at, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ') if known else None,
                'ageSec': round(age) if known else None, 'stale': stale, 'chargers': rows}

    @staticmethod
    def _rows(site, loc, last):
        listed = loc.get('chargers') if isinstance(loc.get('chargers'), dict) else {}
        got = last['chargers'] if last else []
        got = got + [{'id': i, 'n': 0, 'status': 'unknown', 'powerKw': None} for i in listed if i not in {g['id'] for g in got}]
        order = {i: n for n, i in enumerate(listed)}   # the catalog's order, then whatever else the provider has
        rows = []
        for g in sorted(got, key=lambda g: order.get(g['id'], len(order))):
            info = listed.get(g['id']) or {}
            label, use = info.get('label') or g['id'], info.get('use') or loc.get('use')
            rows.append({'id': g['id'], 'label': f"{label} ({g['n']})" if g['n'] else label,
                         'use': use if use in USES else 'other', 'status': g['status'], 'powerKw': g['powerKw'],
                         'connector': info.get('connector') or site['plugs'].get(label) or loc.get('connector'),
                         'location': loc.get('name') or ''})
        return rows
