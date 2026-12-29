"""The forecast field (weather.py + GET /api/weather/field). NOAA is a function the test hands in, on a clock the test moves;
the few tests of the real HTTP call talk to a server on 127.0.0.1. Auth env is set BEFORE importing app, like tests/test_auth.py."""
import gzip
import http.server
import json
import os
import shutil
import tempfile
import threading
import time
import unittest
from unittest import mock

os.environ.setdefault('CNS_APP_PASSWORD', 'test-secret-pw')
os.environ.setdefault('CNS_SECRET_KEY', 'unit-test-fixed-key')
os.environ.setdefault('CNS_INSECURE_COOKIES', '1')

import _helpers  # noqa: E402,F401
import _grib  # noqa: E402
import app as cns_app  # noqa: E402
import grib2  # noqa: E402
import weather as w  # noqa: E402

HOUR = 3600
T = w.stamp                                     # T('2026-12-29T14:10Z') -> epoch seconds
ARUBA = (11, -71, 13.5, -67.25)                 # in the smallest fixed region, so quick to make
FIXTURES = os.path.join(os.path.dirname(__file__), 'fixtures', 'weather')


class Clock:
    def __init__(self, text='2026-12-29T14:10Z'):
        self.now = T(text)

    def __call__(self):
        return self.now


class Noaa:
    """NOAA's filter: made-up weather for any request, unless told otherwise. Every fetch takes 2 seconds of the test's clock."""
    made = {}

    def __init__(self, clock):
        self.clock, self.asked, self.say = clock, [], lambda run, ahead: None

    def __call__(self, url, limit, seconds):
        q = dict(p.split('=') for p in url.split('?')[1].split('&'))
        run, ahead = q['dir'][-13:-10] and q['dir'].split('%2F')[1][4:] + q['dir'].split('%2F')[2], int(q['file'][-3:])
        self.asked.append((self.clock.now, run, ahead, f"{q['bottomlat']}_{q['leftlon']}_{q['toplat']}_{q['rightlon']}"))
        self.clock.now += 2
        said = self.say(run, ahead)
        if isinstance(said, Exception):
            raise said
        if said is None:
            if url not in self.made:
                self.made[url] = _grib.answer(url)
            said = self.made[url]
        return said


class Case(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix='cns-wx-')
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        self.clock = Clock()
        self.noaa = Noaa(self.clock)

    def forecast(self, **kw):
        kw.setdefault('background', False)
        kw.setdefault('wait_s', .01)
        kw.setdefault('fetch', self.noaa)
        return w.Forecast(self.folder, clock=self.clock, **kw)

    def ask(self, f, box=ARUBA, t='now'):
        return f.field(box, w.parse_hour(t, self.clock.now))

    def work(self, f, seconds):
        """Let the background thread's work happen for so many seconds, on the test's clock."""
        end = self.clock.now + seconds
        while self.clock.now < end:
            pause = f.turn()
            self.clock.now += 30 if pause is None else pause

    def filled(self, f, box=ARUBA, t='now'):
        """Ask, let one fetch happen, ask again."""
        with self.assertRaises(w.Unavailable):
            self.ask(f, box, t)
        while f.turn() != 0:
            self.clock.now += .25
        return self.ask(f, box, t)


class Questions(unittest.TestCase):
    NOW = T('2026-12-29T14:10Z')

    def test_the_hour(self):
        for text, want in (('now', '14:00'), (None, '14:00'), ('2026-12-29T16:00Z', '16:00'), ('2026-12-29T16:00:00.000Z', '16:00'),
                           ('2026-12-29T16:00', '16:00'), ('2026-12-29T17:00+01:00', '16:00'), ('2026-12-29T11:00Z', '11:00'), ('2026-12-29T16:29Z', '16:00')):
            self.assertEqual(w.iso(w.parse_hour(text, self.NOW)), f'2026-12-29T{want}Z', text)
        self.assertEqual(w.iso(w.parse_hour('now', T('2026-12-29T14:40Z'))), '2026-12-29T15:00Z')
        self.assertEqual(w.iso(w.parse_hour('2027-01-01T14:00Z', self.NOW)), '2027-01-01T14:00Z')
        for text in ('2026-12-29T10:00Z', '2027-01-01T15:00Z', '1970-01-01', '9999-12-31T00:00Z'):
            with self.assertRaisesRegex(w.BadRequest, 'The forecast runs from 2026-12-29T11:00Z to 2027-01-01T14:00Z'):
                w.parse_hour(text, self.NOW)
        for text in ('tomorrow', '14', '2026-13-01T00:00Z', '0001-01-01T00:00+14:00', "';--"):
            with self.assertRaisesRegex(w.BadRequest, 'Give the hour|runs from'):
                w.parse_hour(text, self.NOW)

    def test_the_area(self):
        self.assertEqual(w.parse_box('49,4.5,53.5,9.75'), (49, 4.5, 53.5, 9.75))
        self.assertEqual(w.parse_box('-20,170,-10,-170'), (-20, 170, -10, 190))      # across the date line, both ways to write it
        self.assertEqual(w.parse_box('-20,170,-10,190'), (-20, 170, -10, 190))
        self.assertEqual(w.parse_box('-20,-190,-10,-170'), (-20, 170, -10, 190))
        self.assertEqual(w.parse_box('0,350,10,355'), (0, -10, 10, -5))
        self.assertEqual(w.parse_box('0,350,10,-350'), (0, -10, 10, 10))
        self.assertEqual(w.parse_box('80,0,90,120'), (80, 0, 90, 120))
        for text in ('', None, '1,2,3', '1,2,3,4,5', 'a,b,c,d', '50;5;51;6'):
            with self.assertRaisesRegex(w.BadRequest, 'south,west,north,east'):
                w.parse_box(text)
        for text in ('nan,0,10,10', '0,nan,10,10', '0,0,inf,10', '-91,0,0,10', '80,0,91,10', '53,4,49,9', '0,-400,10,10'):
            with self.assertRaisesRegex(w.BadRequest, 'not on the map'):
                w.parse_box(text)
        for text in ('-40,0,41,10', '0,0,10,121', '0,10,10,5', '0,-180,10,180'):
            with self.assertRaisesRegex(w.BadRequest, 'too large: at most 80'):
                w.parse_box(text)


class Regions(unittest.TestCase):
    def test_which_region_answers(self):
        for box, want, step in (((49, 4.5, 53.5, 9.75), '34_-12_72_35', .5), ((34, -12, 72, 35), '34_-12_72_35', .5), (ARUBA, '8_-75_20_-58', .5),
                                ((33.9, 0, 50, 5), '30_0_50_20', .5), ((28, -16.5, 52, 5), '10_-20_70_20', .5),      # the Canaries to the Netherlands: one combined block
                                ((-20, 170, -10, 190), '-30_160_-10_200', .5), ((80, 0, 90, 10), '70_0_90_20', .5), ((-90, -180, -80, -170), '-90_-180_-70_-160', .5),
                                ((90, 5, 90, 5), '70_0_90_20', .5), ((10, 20, 10, 20), '10_20_30_40', .5),
                                ((5, -60, 60, 40), '-10_-60_70_40', 1), ((-40, -60, 40, 60), '-50_-60_50_60', 1)):
            r = w.Region.around(box)
            self.assertEqual((r.name, r.d), (want, step), box)
            self.assertTrue(r.la0 <= box[0] and r.lo0 <= box[1] and box[2] <= r.la1 and box[3] <= r.lo1)
            self.assertEqual(w.Region.named(r.name).__dict__, r.__dict__)

    def test_a_block_is_always_a_whole_region_on_the_globe(self):
        for la in range(-90, 91, 7):
            for lo in range(-180, 180, 13):
                for high, wide in ((0, 0), (3, 40), (80, 120)):
                    if la + high <= 90:
                        r = w.Region.around((la, lo, la + high, lo + wide))
                        self.assertTrue(-90 <= r.la0 < r.la1 <= 90 and -180 <= r.lo0 < 180 and r.lo1 - r.lo0 <= 140, (la, lo, r.name))
                        self.assertTrue(r.la0 <= la and la + high <= r.la1 and r.lo0 <= lo and lo + wide <= r.lo1)

    def test_the_request(self):
        url = w.Forecast('/nowhere').url(w.Region(34, -12, 72, 35), T('2026-12-29T06:00Z'), 8)
        self.assertTrue(url.startswith('https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl?dir=%2Fgfs.20261229%2F06%2Fatmos&file=gfs.t06z.pgrb2.0p25.f008&'))
        self.assertTrue(url.endswith('&subregion=&toplat=72&leftlon=-12&rightlon=35&bottomlat=34'))
        self.assertEqual((url.count('var_'), url.count('lev_')), (5, 16))


class Answer(Case):
    def test_the_answer_is_the_contract(self):
        a = self.filled(self.forecast())
        with open(os.path.join(FIXTURES, 'field-nl-de.json'), encoding='utf-8') as f:
            example = json.load(f)
        self.assertEqual(list(a), list(example))
        self.assertEqual(list(a['s']), list(example['s']))
        self.assertEqual((a['fmt'], a['source'], a['run'], a['valid']), (1, 'NOAA GFS', '2026-12-29T06:00Z', '2026-12-29T14:00Z'))
        self.assertEqual((a['la0'], a['lo0'], a['d'], a['nla'], a['nlo']), (11, -71, .5, 6, 9))
        self.assertEqual(a['lv'], [round(_grib.height(p)) for p in w.LEVELS])
        for name in 'uvt':
            self.assertEqual({len(x) for x in a[name]}, {6 * 9})
        for j in range(6):                                      # every value where it belongs: row by row from the south-west
            for i in range(9):
                here, k = _grib.made_up(11 + j * .5, -71 + i * .5, 8), j * 9 + i
                for n, p in enumerate(w.LEVELS):
                    self.assertAlmostEqual(a['u'][n][k] / 10, here[0, 2, 2, 100, p * 100], delta=.11)
                    self.assertAlmostEqual(a['v'][n][k] / 10, here[0, 2, 3, 100, p * 100], delta=.11)
                    self.assertAlmostEqual(a['t'][n][k] / 10, here[0, 0, 0, 100, p * 100] - 273.15, delta=.11)

    def test_clouds_count_from_the_ground(self):
        box = (48, 3, 56, 12)                                   # the made-up terrain runs from 280 m in the south to 0 at 55 N
        a = self.filled(self.forecast(), box)
        rows, cols = a['nla'], a['nlo']
        self.assertEqual([a['s']['z'][j * cols] for j in range(rows)], [max(0, 280 - 20 * j) for j in range(rows)])
        self.assertEqual({(i * .5 < 2, a['s']['ceil'][j * cols + i]) for j in range(rows) for i in range(cols)}, {(True, None), (False, 900)})
        self.assertEqual({a['s']['vis'][i] for i in range(cols)}, {24135, 6000})

    def test_a_cloud_below_the_hill_is_zero_not_negative(self):
        region, run = w.Region(8, -75, 20, -58), T('2026-12-29T06:00Z')
        buf = _grib.answer(self.forecast().url(region, run, 8), leave_out=[(0, 3, 5, 215, 0), (0, 19, 0, 1, 0)])
        n = 69 * 49
        buf += _grib.message((0, 3, 5, 215, 0), [-40 if k % 69 < 30 else None if k % 69 < 50 else 19500 for k in range(n)], 69, 49, 8, -75, run=run, ahead=8)
        got = w.Hour.from_grib(buf, region, run, run + 8 * HOUR).cut((8, -75, 20, -58))
        self.assertEqual({(i < 15, got['s']['ceil'][i]) for i in range(35)}, {(True, 0), (False, None)})
        self.assertEqual(set(got['s']['vis']), {None})          # not sent: unknown, the wind is still good

    def test_the_area_is_at_least_as_large_as_asked(self):
        f = self.forecast()
        self.filled(f)
        for box in ((11, -71, 13.5, -67.25), (11.01, -70.99, 11.02, -70.98), (12.5, -70, 12.5, -70), (8, -75, 20, -58), (20, -58, 20, -58), (8, -75, 8, -75), (12.4999, -70.0001, 13.0001, -69.9999)):
            a = self.ask(f, box)
            self.assertGreaterEqual(min(a['nla'], a['nlo']), 2)
            self.assertTrue(a['la0'] <= box[0] and a['lo0'] <= box[1] and a['la0'] + (a['nla'] - 1) * a['d'] >= box[2] and a['lo0'] + (a['nlo'] - 1) * a['d'] >= box[3], box)
            self.assertLess((a['nla'] - 1) * a['d'] - (box[2] - box[0]), 1.01)
            self.assertEqual(len(a['u'][11]), a['nla'] * a['nlo'])

    def test_across_the_date_line(self):
        a = self.filled(self.forecast(), w.parse_box('-20,175,-14,-175'))
        self.assertEqual((a['lo0'], a['nlo'], a['d']), (175, 21, .5))
        self.assertAlmostEqual(a['v'][4][20] / 10, _grib.made_up(-20, 185, 8)[0, 2, 3, 100, 90000], delta=.11)

    def test_a_wrong_answer_is_refused(self):
        f, region, run = self.forecast(), w.Region(8, -75, 20, -58), T('2026-12-29T06:00Z')
        good = _grib.answer(f.url(region, run, 8))
        w.Hour.from_grib(good, region, run, run + 8 * HOUR)

        def refused(why, buf=good, region=region, run=run, ahead=8):
            with self.assertRaisesRegex(grib2.GribError, why):
                w.Hour.from_grib(buf, region, run, run + ahead * HOUR)
        refused('another run or hour', ahead=9)
        refused('another run or hour', run=run - 6 * HOUR)
        refused('another area', region=w.Region(8, -75, 20, -57))
        refused('another area', region=w.Region(8, -74, 20, -57))
        refused('1 fields missing', buf=_grib.answer(f.url(region, run, 8), leave_out=[(0, 2, 3, 100, 70000)]))
        first = int.from_bytes(good[8:16], 'big')
        refused('twice', buf=good + good[:first])
        refused('missing', buf=good[:first])                    # cut off exactly between two messages
        for heights in ([None] + [3000] * (69 * 49 - 1), [4500] * (69 * 49)):          # a hole; 700 hPa above 600 hPa
            refused('above each other', buf=_grib.answer(f.url(region, run, 8), leave_out=[(0, 3, 5, 100, 70000)])
                    + _grib.message((0, 3, 5, 100, 70000), heights, 69, 49, 8, -75, run=run, ahead=8))
        wild = _grib.message((0, 2, 2, 100, 70000), [400] * (69 * 49), 69, 49, 8, -75, run=run, ahead=8)
        refused("'u', 700.* from 4000", buf=_grib.answer(f.url(region, run, 8), leave_out=[(0, 2, 2, 100, 70000)]) + wild)


class Runs(Case):
    def runs(self, now, valid, absent=None):
        return [w.iso(r)[5:13] for r in w.Forecast._runs(T(valid), T(now), {'absent': absent or {}})]

    def test_the_newest_run_that_has_the_hour(self):
        self.assertEqual(self.runs('2026-12-29T14:10Z', '2026-12-29T14:00Z')[:2], ['12-29T06', '12-29T00'])
        self.assertEqual(self.runs('2026-12-29T09:20Z', '2026-12-29T10:00Z')[0], '12-29T00')     # hour 4 of the 06 run comes after 09:36
        self.assertEqual(self.runs('2026-12-29T09:37Z', '2026-12-29T10:00Z')[0], '12-29T06')
        self.assertEqual(self.runs('2026-12-29T09:37Z', '2027-01-01T09:00Z')[0], '12-29T00')     # the far hours of a run come later
        self.assertEqual(self.runs('2026-12-29T09:56Z', '2027-01-01T09:00Z')[0], '12-29T06')
        self.assertEqual(self.runs('2026-12-29T16:00Z', '2026-12-29T11:00Z')[0], '12-29T06')     # an hour before the newest run started
        self.assertEqual(self.runs('2026-12-29T00:10Z', '2026-12-28T21:00Z')[0], '12-28T18')

    def test_there_is_always_a_run_for_every_hour_that_can_be_asked(self):
        for minute in range(0, 24 * 60, 10):
            now = T('2026-12-29T00:00Z') + minute * 60
            for h in range(-w.PAST_H, w.AHEAD_H + 1):
                valid = w.this_hour(now) + h * HOUR
                runs = list(w.Forecast._runs(valid, now, {'absent': {}}))
                self.assertTrue(len(runs) >= 3 and all(0 <= valid - r <= 120 * HOUR for r in runs))      # further out the files are not hourly
                self.assertLess(now - runs[0], 12 * HOUR)

    def test_a_run_that_is_late_is_passed_over_and_tried_again(self):
        self.clock = self.noaa.clock = Clock('2026-12-29T15:59Z')
        self.noaa.say = lambda run, ahead: w.NotThere('HTTP 404') if run == '2026122912' else None
        f = self.forecast()
        with self.assertRaises(w.Unavailable):
            self.ask(f)
        self.work(f, 20)
        self.assertEqual([a[1:3] for a in self.noaa.asked], [('2026122912', 4), ('2026122906', 10)])
        self.assertEqual(self.ask(f)['run'], '2026-12-29T06:00Z')
        self.assertEqual(f._state()['fails'], 0)                 # not there yet is no fault of NOAA
        self.noaa.say = lambda run, ahead: None
        self.work(f, 4 * 60)
        self.assertEqual([a[1] for a in self.noaa.asked].count('2026122912'), 1)     # one miss is enough for five minutes
        self.work(f, 2 * 60)
        self.assertEqual(self.ask(f)['run'], '2026-12-29T12:00Z')

    def test_the_older_run_serves_until_the_newer_one_has_the_hour(self):
        f = self.forecast()
        self.assertEqual(self.filled(f, t='2026-12-29T20:00Z')['run'], '2026-12-29T06:00Z')
        self.clock.now = T('2026-12-29T15:50Z')
        self.noaa.say = lambda run, ahead: ConnectionError('gone')
        with self.assertLogs(w.log, 'WARNING'):
            self.assertEqual(self.ask(f, t='2026-12-29T20:00Z')['run'], '2026-12-29T06:00Z')
            self.work(f, 60)
        self.assertEqual(self.ask(f, t='2026-12-29T20:00Z')['run'], '2026-12-29T06:00Z')
        self.noaa.say = lambda run, ahead: None
        self.work(f, 120)
        self.assertEqual(self.ask(f, t='2026-12-29T20:00Z')['run'], '2026-12-29T12:00Z')
        kept = [x for x in f.store._files() if x[1] == T('2026-12-29T20:00Z')]
        self.assertEqual([w.iso(x[2]) for x in kept], ['2026-12-29T12:00Z'])     # and only then the old one goes


class Queue(Case):
    def gaps(self):
        t = [a[0] for a in self.noaa.asked]
        return [b - (a + 2) for a, b in zip(t, t[1:])]           # from the end of one fetch to the start of the next

    def test_nobody_asks_nothing_happens(self):
        f = self.forecast(background=True)
        self.assertIsNone(f._thread)
        self.assertIsNone(f.turn())
        self.assertEqual(self.noaa.asked, [])

    def test_after_a_question_the_hours_around_it_then_two_days(self):
        f = self.forecast()
        with self.assertRaises(w.Unavailable):
            self.ask(f, t='2026-12-29T20:00Z')
        self.work(f, 20 * 60)
        valid = [(T(f'2026-12-29T{int(run[-2:]):02d}:00Z') + ahead * HOUR - T('2026-12-29T14:00Z')) // HOUR for _, run, ahead, _ in self.noaa.asked]
        self.assertEqual(valid[:9], [6, 7, 5, 8, 9, 4, 10, 11, 12])
        self.assertEqual(valid[9:], [h for h in range(49) if not 4 <= h <= 12])
        self.assertGreaterEqual(min(self.gaps()), 10)            # NOAA's rule, also without anybody waiting
        self.assertEqual(self.ask(f, t='2026-12-30T20:00Z')['valid'], '2026-12-30T20:00Z')      # there without a fetch
        self.assertEqual(len(self.noaa.asked), 49)

    def test_a_waiting_user_goes_first(self):
        f = self.forecast()
        self.filled(f)
        self.clock.now += 9
        with self.assertRaises(w.Unavailable):
            self.ask(f, t='2027-01-01T10:00Z')
        self.assertEqual(f.turn(), .25)                          # 9 seconds after the last fetch: not yet, not even for a user
        self.clock.now += 1
        self.assertEqual(f.turn(), 0)
        self.assertEqual(self.noaa.asked[-1][1:3], ('2026122906', 76))
        self.assertEqual(self.gaps(), [10])
        self.assertEqual(self.ask(f, t='2027-01-01T10:00Z')['valid'], '2027-01-01T10:00Z')

    def test_the_longest_waiting_goes_first_and_old_questions_drop_out(self):
        f = self.forecast()
        for t in ('2026-12-29T18:00Z', '2026-12-29T16:00Z', '2026-12-29T18:00Z'):
            with self.assertRaises(w.Unavailable):
                self.ask(f, t=t)
            self.clock.now += 1
        self.work(f, 30)
        self.assertEqual([a[2] for a in self.noaa.asked[:2]], [12, 10])
        with self.assertRaises(w.Unavailable):
            self.ask(f, (55, -24, 66, -20), '2026-12-29T17:00Z')
        self.clock.now += w.WANT_S + 1
        self.assertIsNone(f._wanted(f._state(), self.clock.now))
        self.assertEqual(os.listdir(os.path.join(self.folder, 'want')), [])

    def test_it_stops_two_hours_after_the_last_question(self):
        self.clock.now = T('2026-12-29T13:00Z')
        f = self.forecast()
        self.filled(f)
        self.work(f, 2 * HOUR - 60)
        self.assertIsNone(f.turn())                              # everything there, waiting for the next run
        n = len(self.noaa.asked)
        self.clock.now = T('2026-12-29T16:15Z')                  # the 12 run is in, but the last question was at 13:00
        self.work(f, HOUR)
        self.assertEqual(len(self.noaa.asked), n)
        self.assertEqual(os.listdir(os.path.join(self.folder, 'used')), [])
        self.assertEqual(self.ask(f)['run'], '2026-12-29T06:00Z')   # the next question gets the old run at once...
        self.work(f, 20)
        self.assertEqual(self.ask(f)['run'], '2026-12-29T12:00Z')   # ...and the new one moments later

    def test_a_large_area_is_not_collected_two_days_ahead(self):
        f = self.forecast()
        f._note('used', '-10_-60_70_40', T('2026-12-29T14:00Z'), self.clock.now)
        state, jobs = f._state(), []
        with mock.patch.object(f.store, 'runs', lambda: {(r.name, v): run for r, v, run in jobs}):
            for _ in range(60):
                job = f._planned(state, self.clock.now)
                if not job:
                    break
                jobs.append(job)
        self.assertEqual(len(jobs), 9)

    def test_two_workers_share_the_hours_the_queue_and_the_ten_seconds(self):
        a, b = self.forecast(), self.forecast()
        self.filled(a)
        self.assertEqual(self.ask(b)['valid'], '2026-12-29T14:00Z')      # fetched by the other one
        with self.assertRaises(w.Unavailable):
            self.ask(b, t='2026-12-30T09:00Z')
        self.assertEqual((a.turn(), b.turn()), (.25, .25))
        self.clock.now += 10
        self.assertEqual(a.turn(), 0)                            # a takes the hour that somebody asked b for
        self.assertEqual(self.ask(b, t='2026-12-30T09:00Z')['valid'], '2026-12-30T09:00Z')
        inside = []
        self.noaa.say = lambda run, ahead: inside.append(b.turn())        # while a is fetching...
        self.clock.now += 20
        a.turn()
        self.assertEqual(inside, [.25])                          # ...b leaves it alone
        self.assertEqual(len(self.noaa.asked), 3)

    def test_the_folder_is_kept_small(self):
        f = self.forecast()
        self.filled(f)
        hours = os.path.join(self.folder, 'hours')
        name, = os.listdir(hours)
        size = os.path.getsize(os.path.join(hours, name))
        region, valid, run, _ = f.store._files()[0]
        for k in range(1, 7):
            path = os.path.join(hours, f'{region}.{valid // HOUR + k}.{run // HOUR}.gz')
            shutil.copy(os.path.join(hours, name), path)
            os.utime(path, (self.clock.now - k * 60,) * 2)
        gone = os.path.join(hours, f'{region}.{valid // HOUR - 5}.{run // HOUR}.gz')     # an hour nobody can ask any more
        shutil.copy(os.path.join(hours, name), gone)
        old = os.path.join(hours, f'{region}.{valid // HOUR + 40}.{run // HOUR}.gz')
        shutil.copy(os.path.join(hours, name), old)
        os.utime(old, (self.clock.now - 2 * 24 * HOUR - 1,) * 2)
        with mock.patch.object(w.Store, 'CAP_BYTES', 4 * size):
            f.store.tidy(self.clock.now)
            self.assertEqual(sorted(v // HOUR - valid // HOUR for _, v, _, _ in f.store._files()), [0, 1, 2, 3])    # the last written stay
            self.assertIsNone(f._planned(f._state(), self.clock.now))    # full: only what somebody waits for is fetched

    def test_a_damaged_file_is_removed_and_fetched_again(self):
        f = self.forecast()
        self.filled(f)
        path = os.path.join(self.folder, 'hours', os.listdir(os.path.join(self.folder, 'hours'))[0])
        with open(path, 'rb') as fh:
            good = fh.read()
        for bad in (good[:-100], b'', b'no gzip', gzip.compress(b'{}\nxx'), gzip.compress(gzip.decompress(good).replace(b'8_-75', b'9_-75', 1))):
            with open(path, 'wb') as fh:
                fh.write(bad)
            with self.assertLogs(w.log, 'WARNING'), self.assertRaises(w.Unavailable):
                self.ask(self.forecast())                        # another worker, that has nothing in memory
            self.assertFalse(os.path.exists(path))
        self.clock.now += 10
        self.assertEqual(f.turn(), 0)
        self.assertEqual(self.ask(self.forecast())['valid'], '2026-12-29T14:00Z')

    def test_a_clock_that_was_set_back_does_not_lock_us_out(self):
        f = self.forecast()
        self.filled(f)
        self.clock.now -= 5 * HOUR
        with self.assertRaises(w.Unavailable):
            self.ask(f)
        self.work(f, 20)
        self.assertEqual(self.ask(f)['valid'], '2026-12-29T09:00Z')

    def test_only_a_stub_on_this_machine_goes_without_the_ten_seconds(self):
        for base, gap in (('', 10), ('https://nomads.ncep.noaa.gov/cgi-bin/', 10), ('http://127.0.0.1:5999', 0), ('http://localhost:5999/x', 0), ('http://127.0.0.1.example.org', 10)):
            with mock.patch.dict(os.environ, {'CNS_NOMADS_BASE': base}):
                f = self.forecast()
                self.assertEqual(f._gap_s, gap, base)
                self.assertTrue(f.url(w.Region(8, -75, 20, -58), 0, 0).startswith((base.rstrip('/') or w.NOMADS) + '/filter_gfs_0p25.pl?'))


class Trouble(Case):
    def test_errors_back_off_and_the_user_hears_it_at_once(self):
        f, waits = self.forecast(wait_s=8), []
        self.noaa.say = lambda run, ahead: TimeoutError('answer too slow')
        f._note('want', '8_-75_20_-58.' + str(T('2026-12-29T14:00Z') // HOUR), T('2026-12-29T14:00Z'), self.clock.now)
        f._note('used', '8_-75_20_-58', T('2026-12-29T14:00Z'), self.clock.now)
        with self.assertLogs(w.log, 'WARNING') as logged:
            for _ in range(8):
                while f.turn() != 0:
                    self.clock.now += .25
                waits.append(f._state()['until'] - self.clock.now)
            t0 = time.monotonic()
            with self.assertRaisesRegex(w.Unavailable, 'does not answer right now.*type the wind yourself') as e:
                self.ask(f)
        self.assertLess(time.monotonic() - t0, 1)
        self.assertEqual(e.exception.retry, 600)
        self.assertEqual(waits, [15, 30, 60, 120, 240, 480, 600, 600])
        self.assertEqual(len(logged.output), 8)
        self.noaa.say = lambda run, ahead: None
        self.clock.now += 600
        self.assertEqual(f.turn(), 0)
        self.assertEqual(self.ask(f)['run'], '2026-12-29T06:00Z')
        self.assertEqual((f._state()['fails'], f._state()['until']), (0, 0))

    def test_a_refusal_keeps_us_away_for_ten_minutes(self):
        f = self.forecast()
        self.noaa.say = lambda run, ahead: w.Blocked('HTTP 403')
        with self.assertLogs(w.log, 'WARNING'), self.assertRaises(w.Unavailable):
            self.filled(f)
        self.work(f, 595)
        self.assertEqual(len(self.noaa.asked), 1)

    def test_an_answer_we_cannot_read_is_an_error_not_a_field(self):
        f = self.forecast()
        for bad in (b'<html>busy</html>', _grib.answer(f.url(w.Region(8, -75, 20, -58), T('2026-12-29T06:00Z'), 8))[:-7]):
            self.noaa.say = lambda run, ahead: bad
            with self.assertLogs(w.log, 'WARNING') as logged, self.assertRaises(w.Unavailable):
                self.filled(f)
            self.assertIn('GribError', logged.output[0])
            self.clock.now += 60
        self.assertEqual(f.store._files(), [])

    def test_how_long_until_it_makes_sense_to_ask_again(self):
        f = self.forecast()
        s = lambda **kw: f._soonest({'job': 'other', 'begin': 0, 'end': 0, 'until': 0, **kw}, 1000, 'mine')
        self.assertEqual(s(), 3)                                 # free: one fetch
        self.assertEqual(s(begin=996, end=998), 11)              # 8 seconds of the ten to go
        self.assertEqual(s(begin=999, end=900), 15)              # a fetch under way, its ten seconds, ours
        self.assertEqual(s(begin=999, end=900, job='mine'), 3)   # the very hour that is asked is on its way
        self.assertEqual(s(begin=100, end=90), 3)                # one that died half-way does not count
        f._save({**f._state(), 'begin': self.clock.now - 9, 'end': self.clock.now - 60})
        self.assertEqual(f.turn(), .25)                          # but its ten seconds do

    def test_a_request_that_cannot_make_it_does_not_hold_a_thread(self):
        f = self.forecast(wait_s=8)
        self.filled_quick(f)
        t0 = time.monotonic()
        with self.assertRaisesRegex(w.Unavailable, 'is being fetched') as e:
            self.ask(f, t='2026-12-30T02:00Z')                   # the last fetch ended just now
        self.assertLess(time.monotonic() - t0, 1)
        self.assertEqual(e.exception.retry, 13)

    def filled_quick(self, f):
        f._note('want', '8_-75_20_-58.' + str(T('2026-12-29T14:00Z') // HOUR), T('2026-12-29T14:00Z'), self.clock.now)
        self.assertEqual(f.turn(), 0)


class Threads(Case):
    """The real thread, with a fetch that takes a moment."""
    def slow(self, gate):
        def fetch(url, limit, seconds):
            self.started.set()
            gate.wait(10)
            return self.noaa(url, limit, seconds)
        self.started = threading.Event()
        return fetch

    def test_many_ask_the_same_hour_one_fetch_and_two_who_wait(self):
        gate = threading.Event(); self.addCleanup(gate.set)
        f, got = self.forecast(fetch=self.slow(gate), background=True, wait_s=8), []

        def ask():
            try:
                got.append(self.ask(f)['valid'])
            except w.Unavailable as e:
                got.append(e.retry)
        ts = [threading.Thread(target=ask) for _ in range(6)]
        for t in ts:
            t.start()
        self.assertTrue(self.started.wait(5))
        end = time.monotonic() + 5
        while len(got) < 4 and time.monotonic() < end:
            time.sleep(.01)
        self.assertEqual(len(got), 4)                            # the threads of the worker stay free for the rest of the app
        self.assertTrue(all(isinstance(g, int) and g >= 3 for g in got), got)
        late = threading.Thread(target=ask); late.start(); late.join(5)      # nor does one that comes while it is being fetched
        self.assertEqual(len(got), 5)
        gate.set()
        for t in ts:
            t.join(10)
        self.assertEqual(got[5:], ['2026-12-29T14:00Z'] * 2)
        self.assertEqual(len(self.noaa.asked), 1)

    def test_the_wait_ends_in_time_when_noaa_is_slow(self):
        gate = threading.Event(); self.addCleanup(gate.set)
        f = self.forecast(fetch=self.slow(gate), background=True, wait_s=3.5)
        t0 = time.monotonic()
        with self.assertRaisesRegex(w.Unavailable, 'Try again in a few seconds'):
            self.ask(f)
        self.assertTrue(3 < time.monotonic() - t0 < 5)

    def test_the_thread_ends_when_nobody_uses_the_forecast(self):
        f = self.forecast(background=True, wait_s=8)
        self.ask(f)
        first = f._thread
        self.assertTrue(first.is_alive() and first.daemon)
        self.clock.now += w.USED_S + 60
        with f._lock:
            f._wake.set()
        first.join(10)
        self.assertFalse(first.is_alive())
        self.assertIsNone(f._thread)
        self.assertEqual(self.ask(f, t='2026-12-29T17:00Z')['valid'], '2026-12-29T17:00Z')      # the next question starts another
        self.assertIsNot(f._thread, first)

    def test_a_bug_or_a_full_disk_does_not_end_the_thread(self):
        f = self.forecast(background=True, wait_s=8)
        with mock.patch.object(f, 'turn', side_effect=[OSError('disk full')] + [None] * 99), mock.patch.object(w.time, 'sleep') as slept, self.assertLogs(w.log, 'ERROR'):
            f._note('used', '8_-75_20_-58', 0, self.clock.now)
            f._start()
            end = time.monotonic() + 5
            while f._wake.is_set() and time.monotonic() < end:
                f._wake.wait(.01)
            self.assertTrue(f._thread.is_alive())
        slept.assert_any_call(30)


class Download(unittest.TestCase):
    """The HTTP call against a server on this machine."""
    @classmethod
    def setUpClass(cls):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                cls.agents.append(self.headers.get('User-Agent'))
                kind = self.path.strip('/')
                code = {'missing': 404, 'future': 403, 'refused': 403, 'moved': 302, 'busy': 429, 'broken': 500}.get(kind, 200)
                self.send_response(code)
                if code == 302:
                    self.send_header('Location', '/ok')
                self.end_headers()
                with_text = {'future': b'<p>This data is not yet available. </p>', 'refused': b'<h1>Access Denied</h1>', 'ok': b'GRIB'}
                try:
                    if kind == 'drip':
                        for _ in range(40):
                            self.wfile.write(b' ' * 64 * 1024)
                            time.sleep(.05)
                    self.wfile.write(b' ' * 3000 if kind == 'huge' else with_text.get(kind, b''))
                except OSError:
                    pass

            def log_message(self, *a):
                pass
        cls.agents = []
        cls.srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        cls.base = f'http://127.0.0.1:{cls.srv.server_port}/'
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown(); cls.srv.server_close()

    def test_what_each_answer_means(self):
        self.assertEqual(w.download(self.base + 'ok', 100, 5), b'GRIB')
        self.assertEqual(self.agents[-1], 'flight-weather/1.0')
        for kind, error in (('missing', w.NotThere), ('future', w.NotThere), ('refused', w.Blocked), ('moved', w.Blocked), ('busy', w.Blocked), ('broken', ValueError), ('huge', ValueError)):
            with self.assertRaises(error, msg=kind):
                w.download(self.base + kind, 2000, 5)

    def test_a_trickle_ends_in_time(self):
        t0 = time.monotonic()
        with self.assertRaises(TimeoutError):
            w.download(self.base + 'drip', 10 ** 9, .3)
        self.assertLess(time.monotonic() - t0, 1.5)


class Route(Case):
    def setUp(self):
        super().setUp()
        cns_app.app.config['TESTING'] = True
        self.client = cns_app.app.test_client()
        was = cns_app.AUTH_ENABLED, cns_app.FORECAST
        self.addCleanup(lambda: (setattr(cns_app, 'AUTH_ENABLED', was[0]), setattr(cns_app, 'FORECAST', was[1])))
        cns_app.AUTH_ENABLED, cns_app.FORECAST = False, self.forecast()

    def get(self, query='box=11,-71,13.5,-67.25', **headers):
        return self.client.get('/api/weather/field?' + query, headers=headers)

    def test_needs_the_login(self):
        cns_app.AUTH_ENABLED, cns_app.FORECAST = True, None      # not even touched
        self.assertEqual(self.get().status_code, 401)

    def test_a_question_that_cannot_be_answered(self):
        for query, words in (('', 'Give the area'), ('box=1,2,3', 'Give the area'), ('box=0,0,85,10', 'too large'), ('box=11,-71,13,-67&t=2020-01-01T00:00Z', 'The forecast runs from'),
                             ('box=11,-71,13,-67&t=<script>', 'Give the hour')):
            r = self.get(query)
            self.assertEqual(r.status_code, 400, query)
            self.assertIn(words, r.get_json()['error'])
            self.assertNotIn('script', r.get_json()['error'])
        self.assertFalse(os.path.exists(os.path.join(self.folder, 'used')))      # and nothing is fetched for it

    def test_503_then_the_field(self):
        r = self.get()
        self.assertEqual((r.status_code, r.headers['Retry-After'], r.headers['Cache-Control']), (503, '3', 'no-store'))
        self.assertEqual(r.get_json(), {'error': 'The forecast for this hour is being fetched. Try again in a few seconds.'})
        cns_app.FORECAST.turn()
        r = self.get()
        self.assertEqual((r.status_code, r.headers['Content-Type'], r.headers['Cache-Control'], r.headers['Vary'], r.headers.get('Content-Encoding')),
                         (200, 'application/json', 'private, max-age=60', 'Accept-Encoding', None))
        self.assertEqual((r.get_json()['nla'], r.get_json()['nlo']), (6, 9))
        z = self.get('box=11,-71,13.5,-67.25&t=2026-12-29T14:00:00.000Z', **{'Accept-Encoding': 'gzip, br'})
        self.assertEqual((z.headers['Content-Encoding'], z.headers['Cache-Control']), ('gzip', 'private, max-age=300'))
        self.assertEqual(json.loads(gzip.decompress(z.data)), r.get_json())
        self.assertLess(len(z.data), len(r.data) / 2)
        again = self.get(**{'If-None-Match': r.headers['ETag']})
        self.assertEqual((again.status_code, again.data), (304, b''))

    def test_a_folder_that_cannot_be_written_is_a_503(self):
        with open(os.path.join(self.folder, 'used'), 'w'):      # a file where the folder should come
            pass
        with self.assertLogs(cns_app.app.logger, 'ERROR'):
            r = self.get()
        self.assertEqual((r.status_code, r.headers['Retry-After'], r.get_json()['error']), (503, '60', 'The weather cannot be had right now. Try again in a few minutes.'))

    def test_the_app_starts_no_thread_and_makes_no_folder_by_itself(self):
        self.assertIsNone(self._default()._thread)
        self.assertFalse(os.path.exists(os.path.join(self.folder, 'fetch.lock')))

    @staticmethod
    def _default():
        return w.Forecast(cns_app.WEATHER_DIR)


if __name__ == '__main__':
    unittest.main()
