"""Reader for the GRIB2 answers of NOAA's grib filter. Standard library only.

It reads what the filter sends for a cut-out area: fields on a regular latitude/longitude grid (template 3.0), a forecast
at one point in time (4.0), simple packing (5.0), with or without a bitmap. Every length and template is checked before a
value is read, and anything else raises GribError: a cut-off or unknown answer must never become a wrong field.

    for f in fields(answer):          # one Field per grid in the file, nothing unpacked yet
        f.key, f.ref, f.step          # what it is, the model run (epoch seconds), the forecast hour
        f.values(thin=2)              # every second row and column, row by row from the south-west corner
"""
import math
import struct
from datetime import datetime, timezone

MAX_POINTS = 1_000_000


class GribError(ValueError):
    """The bytes are no complete GRIB2 file of the kind this reader knows."""


def _signed(b):
    """GRIB's signed integers: the first bit is the sign, the rest the size."""
    v, top = int.from_bytes(b, 'big'), 1 << (8 * len(b) - 1)
    return top - v if v & top else v


def _need(ok, what):
    if not ok:
        raise GribError(what)


class Field:
    """One grid. key = (discipline, category, number, level type, level); a level is in the units of its type (Pa, m)."""
    __slots__ = ('key', 'ref', 'step', 'ni', 'nj', 'la0', 'lo0', 'dla', 'dlo', '_south_first', '_base', '_unit', '_bits', '_data', '_map')

    def values(self, thin=1):
        """The values from the south-west corner, eastward and then northward; None where the bitmap says missing."""
        ni, w, base, unit, out = self.ni, self._bits, self._base, self._unit, []
        rows = range(0, self.nj, thin)
        if not self._south_first:
            rows = [self.nj - 1 - j for j in rows]
        if self._map is not None:
            return self._masked(rows, thin)
        if not w:
            return [base] * (len(rows) * len(range(0, ni, thin)))
        # One row at a time: shifting the whole field as a single number costs seconds on a region of 29,000 points.
        data, mask, step = self._data, (1 << w) - 1, w * thin
        for j in rows:
            first = j * ni * w
            lo, hi = first >> 3, (first + ni * w + 7) >> 3
            x, top = int.from_bytes(data[lo:hi], 'big'), (hi - lo) * 8 - (first & 7) - w
            out += [base + unit * ((x >> s) & mask) for s in range(top, top - ni * w, -step)]
        return out

    def _masked(self, rows, thin):
        """With a bitmap only the present points are packed, so a point's place is the number of present points before it."""
        ni, w, data, out = self.ni, self._bits, self._data, []
        bits, size = int.from_bytes(self._map, 'big'), len(self._map) * 8
        for j in rows:
            k = (bits >> (size - j * ni)).bit_count()
            row = (bits >> (size - (j + 1) * ni)) & ((1 << ni) - 1)
            for i in range(ni):
                here = (row >> (ni - 1 - i)) & 1
                if i % thin == 0:
                    first = k * w
                    hi = (first + w + 7) >> 3
                    out.append(self._base + self._unit * ((int.from_bytes(data[first >> 3:hi], 'big') >> (hi * 8 - first - w)) & ((1 << w) - 1)) if here else None)
                k += here
        return out


def _grid(f, b):
    _need(len(b) >= 72 and b[5] == 0 and b[12:14] == b'\0\0', 'grid is not latitude/longitude')
    n, f.ni, f.nj = (int.from_bytes(b[i:i + 4], 'big') for i in (6, 30, 34))
    _need(f.ni > 1 and f.nj > 1 and n == f.ni * f.nj <= MAX_POINTS, 'grid size')
    _need(b[38:42] == b'\0\0\0\0', 'angle unit')           # 0: the coordinates below are in millionths of a degree
    la1, lo1, la2, lo2 = (_signed(b[i:i + 4]) for i in (46, 50, 55, 59))
    dlo, dla = (int.from_bytes(b[i:i + 4], 'big') for i in (63, 67))
    scan = b[71]
    _need(scan & ~0x40 == 0, 'scan order')                  # west to east, row by row; bit 0x40: the southern row first
    f._south_first = bool(scan & 0x40)
    _need((la2 - la1 if f._south_first else la1 - la2) == dla * (f.nj - 1) and (lo2 - lo1) % 360_000_000 == dlo * (f.ni - 1) % 360_000_000, 'grid corners')
    f.la0, f.lo0, f.dla, f.dlo = min(la1, la2) / 1e6, lo1 / 1e6, dla / 1e6, dlo / 1e6


def _product(f, b, discipline):
    _need(len(b) >= 34 and b[5:7] == b'\0\0', 'grid with vertical coordinates')
    _need(b[7:9] == b'\0\0', f'product template {int.from_bytes(b[7:9], "big")}')
    _need(b[17] == 1, 'forecast time not in hours')
    f.step = int.from_bytes(b[18:22], 'big')
    level = 0 if b[23] == 255 else _signed(b[24:28]) / 10 ** _signed(b[23:24])
    f.key = (discipline, b[9], b[10], b[22], level)


def _packing(f, b):
    _need(len(b) >= 21 and b[9:11] == b'\0\0', f'packing template {int.from_bytes(b[9:11], "big")}')
    ref, e, d, f._bits = struct.unpack('>f', b[11:15])[0], _signed(b[15:17]), _signed(b[17:19]), b[19]
    _need(math.isfinite(ref) and abs(e) <= 64 and abs(d) <= 20 and f._bits <= 32, 'packing numbers')
    f._base, f._unit = ref / 10 ** d, 2.0 ** e / 10 ** d
    return int.from_bytes(b[5:9], 'big')


def fields(buf):
    """Yield every field of a GRIB2 file, in file order. Raises GribError at the first thing that does not fit."""
    buf, at = memoryview(buf), 0
    _need(len(buf) > 0, 'empty answer')
    while at < len(buf):
        _need(len(buf) - at >= 16 and buf[at:at + 4] == b'GRIB', 'no GRIB message where one should start')
        _need(buf[at + 7] == 2, f'GRIB edition {buf[at + 7]}')
        end = at + int.from_bytes(buf[at + 8:at + 16], 'big')
        _need(at + 20 <= end <= len(buf) and buf[end - 4:end] == b'7777', 'message cut off')
        discipline, at, seen = buf[at + 6], at + 16, {}
        while at < end - 4:
            size, number = (int.from_bytes(buf[at:at + 4], 'big'), buf[at + 4]) if at + 5 <= end - 4 else (0, 0)
            _need(5 <= size <= end - 4 - at, 'section cut off')
            _need(1 <= number <= 7, f'section {number}')
            _need(number == 1 or 1 in seen, 'sections out of order')
            seen[number] = bytes(buf[at:at + size])
            at += size
            if number == 7:
                yield _field(seen, discipline)
                seen = {k: v for k, v in seen.items() if k in (1, 3)}      # a message may repeat sections 4 to 7
        _need(set(seen) == {1, 3}, 'message without data')
        at = end


def _field(s, discipline):
    _need({1, 3, 4, 5, 6, 7} <= set(s), 'section missing')
    f = Field()
    _need(len(s[1]) >= 21, 'identification')
    try:
        f.ref = int(datetime(int.from_bytes(s[1][12:14], 'big'), *s[1][14:19], tzinfo=timezone.utc).timestamp())
    except ValueError:
        raise GribError('reference time') from None
    _grid(f, s[3])
    _product(f, s[4], discipline)
    count, points = _packing(f, s[5]), f.ni * f.nj
    _need(len(s[6]) >= 6 and s[6][5] in (0, 255), 'bitmap kind')
    f._map = None
    if s[6][5] == 0:
        f._map = s[6][6:]
        _need(len(f._map) == (points + 7) // 8, 'bitmap size')
        points = (int.from_bytes(f._map, 'big') >> (len(f._map) * 8 - points)).bit_count()
    _need(count == points and len(s[7]) - 5 == (count * f._bits + 7) // 8, 'number of values')
    f._data = s[7][5:]
    return f
