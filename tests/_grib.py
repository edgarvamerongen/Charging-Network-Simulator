"""Writes GRIB2 for the tests, the way NOAA's grib filter does: one message per field, simple packing. `answer()` makes a whole
answer for one of weather.py's requests, with smooth made-up weather whose value at any place can be worked out by hand."""
import math
import struct
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit

import weather


def _sm(v, n):
    """Sign and magnitude, GRIB's signed integer."""
    return (abs(v) | ((1 << (8 * n - 1)) if v < 0 else 0)).to_bytes(n, 'big')


def pack(ints, width):
    out = []
    for at in range(0, len(ints), 800):         # in pieces of whole bytes: one number for a whole field takes seconds
        x, part = 0, ints[at:at + 800]
        for v in part:
            x = x << width | v
        size = (len(part) * width + 7) // 8
        out.append((x << (size * 8 - len(part) * width)).to_bytes(size, 'big'))
    return b''.join(out)


def message(key, values, ni, nj, la0, lo0, step=.25, run=0, ahead=0, scale=2, bits=None, south_first=True, packing=0, product=0, grid=0, unit=1, scan=None):
    """One field; `values` row by row from the south-west corner, None = missing (writes a bitmap)."""
    rows = [values[j * ni:(j + 1) * ni] for j in range(nj)]
    flat = [v for row in (rows if south_first else rows[::-1]) for v in row]
    known = [v for v in flat if v is not None]
    low = min(known, default=0)
    ref = struct.unpack('>f', struct.pack('>f', low * 10 ** scale))[0]
    whole = [max(0, round(v * 10 ** scale - ref)) for v in known]
    width = max(whole, default=0).bit_length() if bits is None else bits
    day, corner = datetime.fromtimestamp(run, timezone.utc), lambda v: _sm(round(v * 1e6), 4)
    la1, la2 = (la0, la0 + step * (nj - 1)) if south_first else (la0 + step * (nj - 1), la0)
    disc, cat, num, ltype, level = key

    def section(n, body):
        return struct.pack('>IB', len(body) + 5, n) + body
    parts = [section(1, struct.pack('>HHBBBHBBBBBBB', 7, 0, 2, 1, 1, day.year, day.month, day.day, day.hour, 0, 0, 0, 1)),
             section(3, struct.pack('>BIBBH', 0, ni * nj, 0, 0, grid) + bytes([6]) + bytes(15) + struct.pack('>IIII', ni, nj, 0, 0xffffffff)
                     + corner(la1) + corner(lo0 % 360) + b'\x30' + corner(la2) + corner((lo0 + step * (ni - 1)) % 360)
                     + struct.pack('>II', round(step * 1e6), round(step * 1e6)) + bytes([(0x40 if south_first else 0) if scan is None else scan])),
             section(4, struct.pack('>HHBBBBBHBBI', 0, product, cat, num, 2, 0, 96, 0, 0, unit, ahead) + bytes([ltype, 0]) + _sm(level, 4) + b'\xff' + bytes(5)),
             section(5, struct.pack('>IH', len(known), packing) + struct.pack('>f', ref) + _sm(0, 2) + _sm(scale, 2) + bytes([width, 0])),
             section(6, b'\xff' if len(known) == len(flat) else b'\x00' + pack([int(v is not None) for v in flat], 1)),
             section(7, pack(whole, width) if width else b'')]
    body = b''.join(parts) + b'7777'
    return b'GRIB' + bytes([0, 0, disc, 2]) + struct.pack('>Q', len(body) + 16) + body


def height(p):
    """Height of a pressure level in the standard atmosphere, m."""
    return 44330.8 * (1 - (p / 1013.25) ** .190263)


def made_up(la, lo, ahead):
    """The weather of the stub at a place: a west wind that grows with height and turns with the longitude, colder to the north."""
    terrain = max(0, 40 * (55 - la)) if 45 <= la <= 55 else 0
    out = {}
    for p in weather.LEVELS:
        speed = 4 + 3 * math.log(1100 / p) * 10
        out.update({(0, 3, 5, 100, p * 100): height(p), (0, 2, 2, 100, p * 100): speed * math.cos(math.radians(lo * 3)) + ahead * .1,
                    (0, 2, 3, 100, p * 100): speed * math.sin(math.radians(lo * 3)), (0, 0, 0, 100, p * 100): 293.15 - .4 * abs(la) - .0065 * height(p)})
    out.update({(0, 3, 5, 1, 0): terrain, (0, 0, 0, 1, 0): 290, (0, 2, 2, 103, 10): 4 * math.cos(math.radians(lo * 3)), (0, 2, 3, 103, 10): 4 * math.sin(math.radians(lo * 3)),
                (0, 0, 0, 103, 2): 293.15 - .4 * abs(la), (0, 19, 0, 1, 0): 24135 if lo < 10 else 6000,
                (0, 3, 5, 215, 0): 20000 if lo < 5 else terrain + 900})
    return out


def answer(url, leave_out=()):
    """The bytes NOAA would send for a request of weather.Forecast.url()."""
    q = {k: v[0] for k, v in parse_qs(urlsplit(url).query, keep_blank_values=True).items()}
    day, hour = q['dir'].split('/')[1].split('.')[1], int(q['dir'].split('/')[2])
    run = int(datetime(int(day[:4]), int(day[4:6]), int(day[6:]), hour, tzinfo=timezone.utc).timestamp())
    ahead, top, left, right, bottom = int(q['file'].rsplit('.f', 1)[1]), *(int(q[k]) for k in ('toplat', 'leftlon', 'rightlon', 'bottomlat'))
    ni, nj = (right - left) * 4 + 1, (top - bottom) * 4 + 1
    # Every value depends on the latitude or on the longitude, so a grid is quick to make from its two edges.
    south, rows = [made_up(bottom, left + i / 4, ahead) for i in range(ni)], [made_up(bottom + j / 4, left, ahead) for j in range(nj)]
    out = []
    for key in south[0]:
        if key in leave_out:
            continue
        by_row = key[:3] == (0, 0, 0) or key == (0, 3, 5, 1, 0)
        if key == (0, 3, 5, 215, 0):
            ground = [r[0, 3, 5, 1, 0] for r in rows]
            values = [20000 if left + i / 4 < 5 else g + 900 for g in ground for i in range(ni)]
        else:
            values = [r[key] for r in rows for _ in range(ni)] if by_row else [s[key] for s in south] * nj
        out.append(message(key, values, ni, nj, bottom, left, run=run, ahead=ahead, scale=1))
    return b''.join(out)
