"""The forecast wind field (GET /api/weather/field), and what it shares with the airports' reports (airport_weather.py).

The source is NOAA's GFS model through its grib filter: public domain, no key. One request fetches a whole region for one
hour, and the answer to the page is cut out of it. NOAA allows a script one fetch per 10 seconds, so nothing is ever fetched
per visitor:
  - regions are fixed (Europe, the southern Caribbean, elsewhere blocks of 20 degrees), kept on disk per model run and hour,
    thinned to half a degree, and shared by both gunicorn workers and a restart;
  - one queue for both workers, in data/weather/: whoever holds `fetch.lock` may fetch, `state.json` says when the last fetch
    ended and how long to stay away after an error. An hour somebody waits for goes first;
  - a daemon thread in the app does the fetching. After somebody used the forecast it also collects the hours around that one
    and then today and tomorrow, and it stops when nobody asked for two hours. Nobody asking means nothing fetched;
  - an hour from an older run is a normal answer; the newer run replaces it in the background. A request waits at most
    WAIT_S for an hour that is not there, on at most SEATS threads per worker, then gets `Unavailable` (503, Retry-After).

The tests hand in the fetch, the clock and the folder. CNS_NOMADS_BASE points at a stub, CNS_WEATHER_DIR (app.py) at another
folder: a stub's weather must never land between the real files.
"""
import contextlib
import gzip
import json
import logging
import math
import os
import re
import sys
import threading
import time
import zlib
from array import array
from collections import OrderedDict
from datetime import datetime, timezone
from urllib.parse import urlencode, urlsplit

import requests

import grib2

try:
    import fcntl            # POSIX only; absent on Windows dev boxes
except ImportError:
    fcntl = None

log = logging.getLogger(__name__)

HOUR = 3600
PAST_H, AHEAD_H = 3, 72     # the hours that can be asked, from now
MAX_LA, MAX_LO = 80, 120    # the largest area that can be asked, in degrees


class BadRequest(ValueError):
    """What was asked cannot be answered; the text is for the user."""


class Unavailable(Exception):
    """No weather right now. `retry`: seconds after which asking again makes sense."""

    def __init__(self, text, retry):
        super().__init__(text)
        self.retry = max(1, math.ceil(retry))


class NotThere(Exception):
    """NOAA does not have this file yet."""


class Blocked(Exception):
    """NOAA refuses us: stay away for a while."""


# ---- what is asked ---------------------------------------------------------------------------------------------------
def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime('%Y-%m-%dT%H:%MZ')


def stamp(text):
    """ISO time in UTC -> epoch seconds. Raises ValueError."""
    d = datetime.fromisoformat(text.strip().replace('Z', '+00:00'))
    return int((d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp())


def this_hour(now):
    """The whole hour nearest to now."""
    return int((now + HOUR // 2) // HOUR) * HOUR


def parse_hour(text, now):
    """`t` -> the hour asked, in epoch seconds: "now" or an ISO time in UTC, to the nearest hour."""
    here = this_hour(now)
    if (text or 'now').strip().lower() == 'now':
        return here
    try:
        t = this_hour(stamp(text))
    except (ValueError, OverflowError):
        raise BadRequest('Give the hour as "now" or like 2026-12-29T14:00Z, in UTC.') from None
    if not here - PAST_H * HOUR <= t <= here + AHEAD_H * HOUR:
        raise BadRequest(f'The forecast runs from {iso(here - PAST_H * HOUR)} to {iso(here + AHEAD_H * HOUR)}. Choose an hour in between.')
    return t


def parse_box(text):
    """`box` -> (la0, lo0, la1, lo1), south-west to north-east. Longitudes run on past 180, so lo1 > lo0 always."""
    try:
        la0, lo0, la1, lo1 = (float(v) for v in (text or '').split(','))
    except ValueError:
        raise BadRequest('Give the area as south,west,north,east in degrees.') from None
    if not (-90 <= la0 <= la1 <= 90 and -360 <= lo0 <= 360 and -360 <= lo1 <= 360):      # NaN fails too
        raise BadRequest('That area is not on the map: latitude from -90 to 90, south before north.')
    if lo1 < lo0:
        lo1 += 360 * math.ceil((lo0 - lo1) / 360)               # 170,-170: twenty degrees across the date line
    if la1 - la0 > MAX_LA or lo1 - lo0 > MAX_LO:
        raise BadRequest(f'That area is too large: at most {MAX_LA} degrees of latitude and {MAX_LO} of longitude.')
    turn = math.floor((lo0 + 180) / 360) * 360
    return la0, lo0 - turn, la1, lo1 - turn


# ---- regions: what one request to NOAA covers ------------------------------------------------------------------------
class Region:
    """A fixed area, corners in whole degrees. `d`: the grid step of what is kept from NOAA's quarter-degree file (its coarser
    files would be lighter for a large area, but they come only every third hour)."""
    FIXED = ((34, -12, 72, 35), (8, -75, 20, -58))              # Europe, the southern Caribbean
    BLOCK = 20
    FINE_AREA = 2400                                            # square degrees; above it one value per degree is kept
    SRC = .25

    def __init__(self, la0, lo0, la1, lo1):
        self.la0, self.lo0, self.la1, self.lo1 = la0, lo0, la1, lo1
        self.large = (la1 - la0) * (lo1 - lo0) > self.FINE_AREA
        self.d = 1 if self.large else .5
        self.name = f'{la0}_{lo0}_{la1}_{lo1}'
        self.nla, self.nlo = round((la1 - la0) / self.d) + 1, round((lo1 - lo0) / self.d) + 1

    @classmethod
    def named(cls, name):
        return cls(*(int(v) for v in name.split('_')))

    @classmethod
    def around(cls, box):
        """The region that answers for a box: a fixed one that holds it, else the 20-degree blocks it touches."""
        la0, lo0, la1, lo1 = box
        for r in cls.FIXED:
            if r[0] <= la0 and r[1] <= lo0 and la1 <= r[2] and lo1 <= r[3]:
                return cls(*r)
        b = cls.BLOCK
        down, up = (lambda v, o: math.floor((v + o) / b) * b - o), (lambda v, o: math.ceil((v + o) / b) * b - o)
        s, w = min(down(la0, 90), 90 - b), down(lo0, 180)
        return cls(s, w, max(up(la1, 90), s + b), max(up(lo1, 180), w + b))


# ---- the fields of one hour ------------------------------------------------------------------------------------------
LEVELS = (1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300)       # hPa
MISSING = -32768
NO_CEILING_M = 19000        # NOAA writes 20 km for a sky without a ceiling


def _wind(v):
    return round(v * 10)


def _celsius(v):
    return round((v - 273.15) * 10)


# GRIB key -> (name, how a value is kept as a whole number, smallest and largest believable). Anything outside is a wrong field.
_LEVEL_FIELDS = {(0, 3, 5): ('h', round, -1500, 20000), (0, 2, 2): ('u', _wind, -1500, 1500),
                 (0, 2, 3): ('v', _wind, -1500, 1500), (0, 0, 0): ('t', _celsius, -1200, 700)}
_WANTED = {(*k, 100, p * 100): ((name, p), *how) for k, (name, *how) in _LEVEL_FIELDS.items() for p in LEVELS}
_WANTED.update({(0, 3, 5, 1, 0): ('z', round, -1000, 9500), (0, 2, 2, 103, 10): ('u', _wind, -1500, 1500),
                (0, 2, 3, 103, 10): ('v', _wind, -1500, 1500), (0, 0, 0, 103, 2): ('t', _celsius, -1200, 700),
                (0, 19, 0, 1, 0): ('vis', round, 0, 30000), (0, 3, 5, 215, 0): ('ceil', round, -1000, 25000)})
_ORDER = [(name, p) for p in LEVELS for name in 'huvt'] + ['z', 'u', 'v', 't', 'vis', 'ceil']
_OPTIONAL = {'vis', 'ceil'}


class Hour:
    """One forecast hour of a region: whole numbers per field, row by row from the south-west corner."""

    def __init__(self, region, run, valid, data):
        self.region, self.run, self.valid, self.data = region, run, valid, data

    @classmethod
    def from_grib(cls, buf, region, run, valid):
        """Raises grib2.GribError unless the answer is this region, run and hour, with every field we need."""
        data, thin = {}, round(region.d / region.SRC)
        for f in grib2.fields(buf):
            if (f.ref, f.step) != (run, (valid - run) // HOUR):
                raise grib2.GribError('another run or hour than asked')
            if (f.la0, (f.lo0 - region.lo0) % 360, f.dla, f.dlo, f.ni - 1, f.nj - 1) != (
                    region.la0, 0, region.SRC, region.SRC, (region.lo1 - region.lo0) / region.SRC, (region.la1 - region.la0) / region.SRC):
                raise grib2.GribError('another area than asked')
            want = _WANTED.get(f.key)
            if not want:
                continue
            name, whole, low, high = want
            if name in data:
                raise grib2.GribError(f'{name} twice')
            values = [None if v is None else whole(v) for v in f.values(thin)]
            known = [v for v in values if v is not None]
            if known and not low <= min(known) <= max(known) <= high:
                raise grib2.GribError(f'{name} from {min(known)} to {max(known)}')
            data[name] = values
        lost = [k for k in _ORDER if k not in data and k not in _OPTIONAL]
        if lost:
            raise grib2.GribError(f'{len(lost)} fields missing, first {lost[0]}')
        heights = [data['h', p] for p in LEVELS]
        if any(None in h for h in heights) or any(a >= b for low, high in zip(heights, heights[1:]) for a, b in zip(low, high)):
            raise grib2.GribError('the levels do not lie above each other')
        blank = [None] * (region.nla * region.nlo)
        # Clouds come above sea level; a pilot counts from the ground.
        data['ceil'] = [None if c is None or z is None or c > NO_CEILING_M else max(0, c - z) for c, z in zip(data.get('ceil', blank), data['z'])]
        data.setdefault('vis', blank)
        return cls(region, run, valid, {k: array('h', [MISSING if v is None else v for v in data[k]]) for k in _ORDER})

    # A file is one line of JSON that says what it holds, then the numbers as little-endian 16-bit integers.
    def _head(self):
        return {'fmt': 1, 'region': self.region.name, 'run': self.run, 'valid': self.valid, 'levels': LEVELS}

    def pack(self):
        body = array('h')
        for k in _ORDER:
            body += self.data[k]
        if sys.byteorder == 'big':
            body.byteswap()
        return gzip.compress(json.dumps(self._head()).encode() + b'\n' + body.tobytes(), 6)

    @classmethod
    def unpack(cls, blob, region, run, valid):
        """Raises ValueError, OSError, EOFError or zlib.error for a damaged file."""
        head, _, raw = gzip.decompress(blob).partition(b'\n')
        hour, n = cls(region, run, valid, {}), region.nla * region.nlo
        if json.loads(head) != json.loads(json.dumps(hour._head())) or len(raw) != 2 * n * len(_ORDER):
            raise ValueError('not the hour its name says')
        body = array('h', raw)
        if sys.byteorder == 'big':
            body.byteswap()
        hour.data = {k: body[i * n:(i + 1) * n] for i, k in enumerate(_ORDER)}
        return hour

    def cut(self, box):
        """The answer for a box: the grid points around it, at least two each way so that the page can interpolate."""
        r = self.region

        def span(lo, hi, start, n):
            first = min(max(0, math.floor((lo - start) / r.d + 1e-9)), n - 2)
            return first, max(first + 2, min(n, math.ceil((hi - start) / r.d - 1e-9) + 1))
        (j0, j1), (i0, i1) = span(box[0], box[2], r.la0, r.nla), span(box[1], box[3], r.lo0, r.nlo)

        def part(k):
            a = self.data[k]
            return [None if v == MISSING else v for j in range(j0, j1) for v in a[j * r.nlo + i0:j * r.nlo + i1]]
        heights = [[v for v in part(('h', p)) if v is not None] for p in LEVELS]
        whole = lambda v: int(v) if v == int(v) else v
        return {'fmt': 1, 'source': 'NOAA GFS', 'run': iso(self.run), 'valid': iso(self.valid),
                'la0': whole(r.la0 + j0 * r.d), 'lo0': whole(r.lo0 + i0 * r.d), 'd': r.d, 'nla': j1 - j0, 'nlo': i1 - i0,
                'lv': [round(sum(h) / len(h)) for h in heights],
                **{name: [part((name, p)) for p in LEVELS] for name in 'uvt'},
                's': {name: part(name) for name in ('z', 'u', 'v', 't', 'vis', 'ceil')}}


# ---- files on disk ---------------------------------------------------------------------------------------------------
def write_file(path, blob, now):
    """Whole or not at all, and stamped with our clock."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f'{path}.{os.getpid()}.{threading.get_ident()}.tmp'
    with open(tmp, 'wb') as f:
        f.write(blob)
    os.utime(tmp, (now, now))
    os.replace(tmp, path)


def file_age(path, now):
    """Seconds since the file was written; None when it is not there."""
    try:
        return now - os.path.getmtime(path)
    except OSError:
        return None


@contextlib.contextmanager
def locked(path):
    """True for the one thread of the one worker that gets the lock, False at once for every other."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'a') as f:
        try:
            if fcntl:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True              # closing the file lets go of the lock


class Store:
    """The hours on disk: hours/<region>.<valid>.<run>.gz, times in hours since 1970."""
    KEEP_S = 2 * 24 * HOUR
    CAP_BYTES = 300 * 1024 * 1024
    IN_MEMORY = 8               # unpacked hours per worker, about 0.8 MB each for Europe

    def __init__(self, folder):
        self.folder, self._memory, self._lock = folder, OrderedDict(), threading.Lock()

    def _files(self):
        """[(region name, valid, run, file name)]"""
        out = []
        with contextlib.suppress(OSError):
            for name in os.listdir(self.folder):
                m = re.fullmatch(r'([-\d_]+)\.(\d+)\.(\d+)\.gz', name)
                if m:
                    out.append((m[1], int(m[2]) * HOUR, int(m[3]) * HOUR, name))
        return out

    def runs(self):
        """{(region name, valid): the newest run kept}"""
        out = {}
        for name, valid, run, _ in self._files():
            out[name, valid] = max(run, out.get((name, valid), 0))
        return out

    def _path(self, region, valid, run):
        return os.path.join(self.folder, f'{region.name}.{valid // HOUR}.{run // HOUR}.gz')

    def get(self, region, valid):
        """The hour from the newest run we have, or None. A damaged file is removed and counts as not there."""
        for run in sorted((r for n, v, r, _ in self._files() if (n, v) == (region.name, valid)), reverse=True):
            path = self._path(region, valid, run)
            with self._lock:
                if path in self._memory:
                    self._memory.move_to_end(path)
                    return self._memory[path]
            try:
                with open(path, 'rb') as f:
                    hour = Hour.unpack(f.read(), region, run, valid)
            except FileNotFoundError:
                continue                                        # replaced by a newer run this very moment
            except (ValueError, OSError, EOFError, zlib.error) as e:
                log.warning('weather file %s removed: %s', os.path.basename(path), e)
                with contextlib.suppress(OSError):
                    os.remove(path)
                continue
            with self._lock:
                self._memory[path] = hour
                while len(self._memory) > self.IN_MEMORY:
                    self._memory.popitem(last=False)
            return hour
        return None

    def put(self, hour, now):
        """Keep an hour, then drop the older runs of that same hour: never the other way round."""
        write_file(self._path(hour.region, hour.valid, hour.run), hour.pack(), now)
        for name, valid, run, file in self._files():
            if (name, valid) == (hour.region.name, hour.valid) and run < hour.run:
                self._remove(file)

    def _remove(self, file):
        with contextlib.suppress(OSError):
            os.remove(os.path.join(self.folder, file))

    def size(self):
        return sum(s for _, s, _ in self._stats())

    def _stats(self):
        """[(written, bytes, file)], oldest first."""
        out = []
        with contextlib.suppress(OSError):
            for e in os.scandir(self.folder):
                with contextlib.suppress(OSError):
                    st = e.stat()
                    out.append((st.st_mtime, st.st_size, e.name))
        return sorted(out)

    def tidy(self, now):
        """Hours nobody can ask any more, files older than two days, then the oldest until the folder fits."""
        for _, valid, _, file in self._files():
            if valid < now - (PAST_H + 1) * HOUR:
                self._remove(file)
        left = self._stats()
        total = sum(s for _, s, _ in left)
        for written, size, file in left:
            if now - written > self.KEEP_S or total > self.CAP_BYTES or (file.endswith('.tmp') and now - written > HOUR):
                self._remove(file)
                total -= size


# ---- fetching --------------------------------------------------------------------------------------------------------
AGENT = 'flight-weather/1.0'


def download(url, limit, seconds):
    """GET at most `limit` bytes within about `seconds`. Raises NotThere, Blocked, or anything else that went wrong."""
    end = time.monotonic() + seconds
    with requests.get(url, headers={'User-Agent': AGENT}, timeout=(5, min(seconds, 15)), stream=True, allow_redirects=False) as r:
        body = bytearray()
        for chunk in r.iter_content(64 * 1024):
            body += chunk
            if len(body) > limit:
                raise ValueError('answer too large')
            if time.monotonic() > end:
                raise TimeoutError('answer too slow')
        if r.status_code == 404 or (r.status_code == 403 and b'not yet available' in body):       # 403: a run of later today
            raise NotThere(f'HTTP {r.status_code}')
        if r.status_code in (302, 403, 429):
            raise Blocked(f'HTTP {r.status_code}')
        if r.status_code != 200:
            raise ValueError(f'HTTP {r.status_code}')
        return bytes(body)


NOMADS = 'https://nomads.ncep.noaa.gov/cgi-bin'
RUN_S = 6 * HOUR            # a new run at 00, 06, 12 and 18 UTC
# When a run's files appear: measured 3 h 28 for hour 0 and 4 h 00 for hour 120 (06 UTC run, 29 Dec 2026).
LAG_S, LAG_PER_H = 3 * HOUR + 35 * 60, 16
SURE_S = 10 * 60            # for somebody who waits: a run that is certainly there, a miss would cost another 10 seconds
RUNS_BACK_S = 36 * HOUR
GAP_S = 10                  # NOAA: a script waits 10 seconds between two fetches
EASY_GAP_S = 15             # between fetches nobody waits for, so that somebody who does come seldom meets the 10 seconds
FETCH_S = 25
FETCH_BYTES = 40 * 1024 * 1024          # Europe is 2.5 MB
TYPICAL_S = 3               # one fetch with unpacking, usually
WAIT_S = 8                  # a request waits this long at most
SEATS = 2                   # of a worker's 4 threads, this many may wait at the same time
WANT_S = 120                # an hour that was asked for is fetched first for this long
USED_S = 2 * HOUR           # the background work goes on this long after the last question
BACK_OFF_S, MAX_BACK_OFF_S = 15, 600
MISSING_S = 5 * 60          # a run that is late is not tried again sooner
AHEAD_OF_USE_H = 48         # today and tomorrow, whatever time it is
REGIONS_AT_WORK = 4         # the background work is for the regions used last


class Forecast:
    """The forecast field. `fetch(url, limit, seconds)` returns bytes or raises; `clock` is wall time (both workers share it)."""

    def __init__(self, folder, fetch=download, clock=time.time, wait_s=WAIT_S, background=True):
        self._folder, self._fetch, self.clock, self._wait_s = folder, fetch, clock, wait_s
        self._base = (os.environ.get('CNS_NOMADS_BASE') or NOMADS).rstrip('/')
        # The 10 seconds are NOAA's rule; only a stub on this machine can do without.
        self._gap_s, self._easy_gap_s = (0, 0) if urlsplit(self._base).hostname in ('127.0.0.1', 'localhost') else (GAP_S, EASY_GAP_S)
        self.store = Store(os.path.join(folder, 'hours'))
        self._background = background           # the tests take the turns themselves
        self._seats = threading.BoundedSemaphore(SEATS)
        self._lock, self._thread, self._wake, self._landed = threading.Lock(), None, threading.Event(), threading.Condition()

    # ---- a question ----
    def field(self, box, valid):
        """The answer for a box and an hour (parse_box, parse_hour). Raises Unavailable."""
        region, now = Region.around(box), self.clock()
        self._note('used', region.name, valid, now)
        hour = self.store.get(region, valid)
        if hour is None:
            self._note('want', self._name(region, valid), valid, now, once_in=WANT_S)     # keeps its place in the queue
        self._start()
        return (hour or self._wait(region, valid)).cut(box)

    @staticmethod
    def _name(region, valid):
        return f'{region.name}.{valid // HOUR}'

    def _wait(self, region, valid):
        state, now, name = self._state(), self.clock(), self._name(region, valid)
        if state['until'] > now + self._wait_s:                 # NOAA is out: do not hold the request for nothing
            raise Unavailable('The weather service does not answer right now. Try again in a few minutes, or type the wind yourself.', state['until'] - now)
        soon, text = self._soonest(state, now, name), 'The forecast for this hour is being fetched. Try again in a few seconds.'
        if soon > self._wait_s or not self._seats.acquire(blocking=False):
            raise Unavailable(text, soon)
        try:
            end = time.monotonic() + self._wait_s
            while time.monotonic() < end:
                with self._landed:
                    self._landed.wait(.2)                       # the other worker may be the one that fetches: look on disk too
                hour = self.store.get(region, valid)
                if hour:
                    return hour
        finally:
            self._seats.release()
        raise Unavailable(text, self._soonest(self._state(), self.clock(), name))

    def _soonest(self, state, now, name):
        """Seconds until an hour asked for now can be in, when it is the first in the queue or already on its way."""
        busy = state['begin'] > state['end'] and now - state['begin'] < FETCH_S
        if busy and state['job'] == name:
            return TYPICAL_S
        free = state['begin'] + TYPICAL_S if busy else state['end']
        return max(0, free + self._gap_s - now) + TYPICAL_S

    # ---- what both workers know: small files ----
    def _state(self):
        """job, begin, end: the last fetch. fails, until: errors in a row and when to come back. absent: {run: until}, runs that turned
        out to be late and when to look again."""
        state = {'job': '', 'begin': 0, 'end': 0, 'fails': 0, 'until': 0, 'absent': {}}
        with contextlib.suppress(OSError, ValueError):
            with open(os.path.join(self._folder, 'state.json'), encoding='utf-8') as f:
                state.update(json.load(f))
        now = self.clock()                                      # times from before the clock was set back would lock us out for hours
        for k, most in (('begin', 60), ('end', 60), ('until', MAX_BACK_OFF_S)):
            state[k] = 0 if state[k] > now + most else state[k]
        state['absent'] = {run: until for run, until in state['absent'].items() if now < until <= now + MISSING_S}
        return state

    def _save(self, state):
        write_file(os.path.join(self._folder, 'state.json'), json.dumps(state).encode(), self.clock())

    def _note(self, kind, name, valid, now, once_in=0):
        """Leave word for the fetching thread of either worker; the file's time is the time of asking."""
        path = os.path.join(self._folder, kind, name)
        age = file_age(path, now)
        if age is None or not 0 <= age < once_in:
            write_file(path, str(valid).encode(), now)

    def _notes(self, kind, now, keep):
        """[(asked at, name, hour)] younger than `keep`; older ones are removed."""
        out, folder = [], os.path.join(self._folder, kind)
        with contextlib.suppress(OSError):
            for name in os.listdir(folder):
                path = os.path.join(folder, name)
                with contextlib.suppress(OSError, ValueError):
                    if now - os.path.getmtime(path) > keep:
                        os.remove(path)
                    elif not name.endswith('.tmp'):
                        with open(path, encoding='utf-8') as f:
                            out.append((os.path.getmtime(path), name, int(f.read())))
        return out

    # ---- the thread ----
    def _start(self):
        if not self._background:
            return
        with self._lock:
            self._wake.set()
            if self._thread is None:
                self._thread = threading.Thread(target=self._work, name='weather', daemon=True)
                self._thread.start()

    def _work(self):
        while True:
            try:
                pause = self.turn()
            except Exception:                                   # a full disk or a bug: say so, and do not spin on it
                log.exception('weather fetch')
                pause = 30
            if pause is None:
                with self._lock:
                    if not self._wake.is_set() and not self._notes('used', self.clock(), USED_S):
                        self._thread = None                     # nobody uses the forecast: the next question starts a new thread
                        return
                self._wake.wait(30)
                self._wake.clear()
            else:
                time.sleep(pause)

    def turn(self):
        """At most one fetch. Returns the seconds to wait before the next turn, None when there is nothing to do."""
        with locked(os.path.join(self._folder, 'fetch.lock')) as mine:
            if not mine:
                return .25                                      # the other worker is fetching
            now, state = self.clock(), self._state()
            last = max(state['begin'], state['end'])            # a begin without an end: a worker that was stopped half-way
            if now < max(last + self._gap_s, state['until']):
                return .25                                      # choose only when it may go: a waiting user can still come in
            job = self._wanted(state, now)
            if job is None:
                if now < last + self._easy_gap_s:
                    return .25
                job = self._planned(state, now)
            if job is None:
                return None
            state.update(job=self._name(*job[:2]), begin=now)
            self._save(state)
            try:
                self._get(*job)
                state.update(fails=0, until=0)
            except NotThere:
                state['absent'][str(job[2])] = self.clock() + MISSING_S
            except Exception as e:                              # whatever NOAA can do wrong is one thing here: no answer
                state['fails'] += 1
                state['until'] = self.clock() + (MAX_BACK_OFF_S if isinstance(e, Blocked) else min(MAX_BACK_OFF_S, BACK_OFF_S * 2 ** min(state['fails'] - 1, 9)))
                log.warning('weather forecast %s hour %s run %s failed (%s: %s), next try in %d s', job[0].name, iso(job[1]), iso(job[2]),
                            type(e).__name__, e, state['until'] - self.clock())
            state['end'] = self.clock()
            self._save(state)
            self.store.tidy(self.clock())
        with self._landed:
            self._landed.notify_all()
        return 0

    def _wanted(self, state, now):
        """The hour somebody has been waiting for longest."""
        kept = self.store.runs()
        for _, name, valid in sorted(self._notes('want', now, WANT_S)):
            region = Region.named(name.partition('.')[0])
            run = next(self._runs(valid, now - SURE_S, state), None)
            if run and (region.name, valid) not in kept:
                return region, valid, run
        return None

    def _planned(self, state, now):
        """The next hour of the background work, or None: the hours around the last question, then today and tomorrow (not for a
        large area: that would be hundreds of megabytes a run)."""
        used = sorted(self._notes('used', now, USED_S), reverse=True)[:REGIONS_AT_WORK]
        if not used or self.store.size() > .9 * Store.CAP_BYTES:
            return None
        kept, here = self.store.runs(), this_hour(now)
        for _, name, asked in used:
            region = Region.named(name)
            hours = [asked + h * HOUR for h in (0, 1, -1, 2, 3, -2, 4, 5, 6)]
            hours += [] if region.large else [here + h * HOUR for h in range(AHEAD_OF_USE_H + 1)]
            for valid in hours:
                if here - PAST_H * HOUR <= valid <= here + AHEAD_H * HOUR:
                    run = next(self._runs(valid, now, state), None)
                    if run and run > kept.get((name, valid), 0):
                        return region, valid, run
        return None

    @staticmethod
    def _runs(valid, now, state):
        """The runs that should have this hour by now, newest first."""
        run = int(min(now, valid) // RUN_S) * RUN_S
        while run > now - RUNS_BACK_S:
            ahead = (valid - run) // HOUR
            if now >= run + LAG_S + LAG_PER_H * ahead and str(run) not in state['absent']:
                yield run
            run -= RUN_S

    def _get(self, region, valid, run):
        ahead = (valid - run) // HOUR
        self.store.put(Hour.from_grib(self._fetch(self.url(region, run, ahead), FETCH_BYTES, FETCH_S), region, run, valid), self.clock())

    def url(self, region, run, ahead):
        """The filter's request for every field of a region: one run, one forecast hour."""
        day = datetime.fromtimestamp(run, timezone.utc)
        levels = [f'{p}_mb' for p in LEVELS] + ['10_m_above_ground', '2_m_above_ground', 'surface', 'cloud_ceiling']
        return f'{self._base}/filter_gfs_0p25.pl?' + urlencode(
            {'dir': f'/gfs.{day:%Y%m%d}/{day:%H}/atmos', 'file': f'gfs.t{day:%H}z.pgrb2.0p25.f{ahead:03d}',
             **{f'var_{v}': 'on' for v in ('UGRD', 'VGRD', 'TMP', 'HGT', 'VIS')}, **{f'lev_{lv}': 'on' for lv in levels},
             'subregion': '', 'toplat': region.la1, 'leftlon': region.lo0, 'rightlon': region.lo1, 'bottomlat': region.la0})
