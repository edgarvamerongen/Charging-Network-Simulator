"""The GRIB2 reader (grib2.py): NOAA's real answer against the recorded field, every kind of packing, and above all that a
damaged or unknown answer raises GribError instead of giving a wrong field."""
import json
import os
import random
import struct
import unittest

import _helpers  # noqa: F401  (puts the repo on the path)
import _grib
import grib2
import weather

FIXTURES = os.path.join(os.path.dirname(__file__), 'fixtures', 'weather')
KEY = (0, 2, 2, 100, 85000)
RUN = 1798524000        # 2026-12-29 06:00 UTC


def real():
    """NOAA's own answer for 51 to 52.5 N, 5 to 7 E: 06 UTC run of 29 Dec 2026, hour 8."""
    with open(os.path.join(FIXTURES, 'gfs-nl.grib2'), 'rb') as f:
        return f.read()


def one(values, ni, nj, **kw):
    kw.setdefault('la0', 50); kw.setdefault('lo0', 5)
    got = list(grib2.fields(_grib.message(KEY, values, ni, nj, run=RUN, ahead=8, **kw)))
    assert len(got) == 1
    return got[0]


class RealAnswer(unittest.TestCase):
    def test_the_same_numbers_as_the_recorded_field(self):
        """field-nl-de.json was made from the same run and hour with another reader, over a larger area."""
        with open(os.path.join(FIXTURES, 'field-nl-de.json'), encoding='utf-8') as f:
            field = json.load(f)
        region = weather.Region(51, 5, 53, 7)
        region.la1, region.nla = 52.5, 4                        # the sample is smaller than any real region
        got = weather.Hour.from_grib(real(), region, RUN, RUN + 8 * 3600).cut((51, 5, 52.5, 7))
        self.assertEqual((got['run'], got['valid']), (field['run'], field['valid']))
        self.assertEqual((got['la0'], got['lo0'], got['d'], got['nla'], got['nlo']), (51, 5, .5, 4, 5))
        at = [round((51 + j * .5 - 45) / .5) * field['nlo'] + round((5 + i * .5) / .5) for j in range(4) for i in range(5)]
        for name in 'uvt':
            for level in range(12):
                self.assertEqual(got[name][level], [field[name][level][k] for k in at], (name, level))
        for name in field['s']:
            self.assertEqual(got['s'][name], [field['s'][name][k] for k in at], name)

    def test_what_the_fields_say_about_themselves(self):
        fs = list(grib2.fields(real()))
        self.assertEqual(len(fs), 55)
        self.assertEqual({(f.ref, f.step, f.ni, f.nj, f.la0, f.lo0, f.dla, f.dlo) for f in fs}, {(RUN, 8, 9, 7, 51.0, 5.0, .25, .25)})
        vis = next(f for f in fs if f.key == (0, 19, 0, 1, 0))
        self.assertEqual({round(v) for v in vis.values()}, {24135})     # zero bits a value: the whole field is one number


class Packing(unittest.TestCase):
    def test_every_width_and_both_row_orders(self):
        rnd = random.Random(7)
        for bits in (1, 3, 7, 8, 9, 12, 13, 16, 23):
            for south_first in (True, False):
                values = [rnd.randrange(1 << bits) / 100 - 200 for _ in range(11 * 5)]
                f = one(values, 11, 5, bits=bits, south_first=south_first)
                got = f.values()
                self.assertTrue(all(abs(a - b) < .011 for a, b in zip(values, got)), (bits, south_first))
                self.assertEqual(len(got), 55)
                self.assertEqual(f.values(thin=2), [got[j * 11 + i] for j in (0, 2, 4) for i in range(0, 11, 2)])

    def test_the_bitmap_leaves_holes(self):
        rnd = random.Random(3)
        for south_first in (True, False):
            values = [None if rnd.random() < .4 else round(rnd.uniform(-60, 60), 1) for _ in range(9 * 7)]
            f = one(values, 9, 7, scale=1, south_first=south_first)
            got = f.values()
            self.assertEqual([None if v is None else round(v, 1) for v in got], values)
            self.assertEqual(f.values(thin=2), [got[j * 9 + i] for j in range(0, 7, 2) for i in range(0, 9, 2)])

    def test_a_field_of_one_value_and_one_without_any(self):
        self.assertEqual(one([4.5] * 12, 4, 3).values(), [4.5] * 12)
        self.assertEqual(one([None] * 12, 4, 3).values(thin=2), [None] * 4)
        self.assertEqual(one([4.5, None] * 6, 4, 3).values(), [4.5, None] * 6)

    def test_a_message_with_several_fields(self):
        a, b = (_grib.message(KEY, [x] * 12, 4, 3, 50, 5, run=RUN) for x in (1.5, 2.5))
        first4 = a.index(struct.pack('>IB', 34, 4))              # sections 4 to 7 of the second, hung behind the first
        body = a[16:-4] + b[first4:-4] + b'7777'
        both = a[:8] + struct.pack('>Q', len(body) + 16) + body
        self.assertEqual([f.values()[0] for f in grib2.fields(both)], [1.5, 2.5])

    def test_the_grid_may_cross_the_meridians(self):
        self.assertEqual(one([1, 2] * 6, 4, 3, lo0=-.5).lo0, 359.5)
        self.assertEqual(one([1, 2] * 6, 4, 3, lo0=179.5).lo0, 179.5)


class Damage(unittest.TestCase):
    def bad(self, buf, why=''):
        with self.assertRaises(grib2.GribError) as e:
            for f in grib2.fields(buf):
                f.values()
        self.assertIn(why, str(e.exception))

    def test_cut_off_anywhere(self):
        whole = real()
        first = 179
        ends = {179, 179 + 274}                                 # after a whole message: fewer fields, which weather.Hour refuses
        for n in range(first + 274):
            if n not in ends:
                self.bad(whole[:n])
        self.assertEqual(len(list(grib2.fields(whole[:first]))), 1)
        self.bad(whole[:-1]); self.bad(whole + b'GRIB'); self.bad(whole[1:])

    def test_an_answer_that_is_no_grib(self):
        self.bad(b'', 'empty')
        self.bad(b'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN"><html>', 'no GRIB message')

    def test_kinds_it_does_not_know(self):
        for kw, why in (({'packing': 3}, 'packing template 3'), ({'packing': 40}, 'packing template 40'), ({'product': 8}, 'product template 8'),
                        ({'grid': 30}, 'latitude/longitude'), ({'unit': 0}, 'not in hours'), ({'scan': 0x80}, 'scan order'), ({'scan': 0x60}, 'scan order')):
            self.bad(_grib.message(KEY, [1, 2] * 6, 4, 3, 50, 5, run=RUN, **kw), why)
        m = bytearray(_grib.message(KEY, [1, 2] * 6, 4, 3, 50, 5, run=RUN))
        m[7] = 1
        self.bad(bytes(m), 'edition 1')

    def test_numbers_that_do_not_fit_each_other(self):
        m = _grib.message(KEY, [1, 2] * 6, 4, 3, 50, 5, run=RUN)
        s3, s5, s6 = (m.index(struct.pack('>IB', n, k)) for n, k in ((72, 3), (21, 5), (6, 6)))

        def change(at, new):
            return m[:at] + new + m[at + len(new):]
        self.bad(change(s3 + 30, struct.pack('>I', 5)), 'grid size')
        self.bad(change(s3 + 63, struct.pack('>I', 260000)), 'grid corners')
        self.bad(change(s5 + 5, struct.pack('>I', 13)), 'number of values')
        self.bad(change(s5 + 19, b'\x09'), 'number of values')
        self.bad(change(s5 + 19, b'\x40'), 'packing numbers')
        self.bad(change(s5 + 11, b'\x7f\xc0\0\0'), 'packing numbers')       # not a number
        self.bad(change(s6 + 5, b'\xfe'), 'bitmap kind')

    def test_random_damage_never_raises_anything_else(self):
        rnd, whole = random.Random(11), real()[:179 + 274 + 242]
        for _ in range(4000):
            b = bytearray(whole)
            for _ in range(rnd.choice((1, 1, 2, 5))):
                b[rnd.randrange(len(b))] = rnd.randrange(256)
            try:
                for f in grib2.fields(bytes(b)):
                    self.assertEqual(len(f.values(2)), ((f.ni + 1) // 2) * ((f.nj + 1) // 2))
            except grib2.GribError:
                pass


if __name__ == '__main__':
    unittest.main()
