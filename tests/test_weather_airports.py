"""Conditions at the airports (airport_weather.py + GET /api/weather/airports), on real reports of 29 Dec 2026: awc-metars.csv and
awc-tafs.xml hold the odd ones out of the two world files, as the source wrote them. No network: the test hands in the fetch."""
import gzip
import json
import os
import re
import shutil
import tempfile
import threading
import time
import unittest

os.environ.setdefault('CNS_APP_PASSWORD', 'test-secret-pw')
os.environ.setdefault('CNS_SECRET_KEY', 'unit-test-fixed-key')
os.environ.setdefault('CNS_INSECURE_COOKIES', '1')

import _helpers  # noqa: E402,F401
import airport_weather as aw  # noqa: E402
import app as cns_app  # noqa: E402
import weather as w  # noqa: E402

T = w.stamp
FIXTURES = os.path.join(os.path.dirname(__file__), 'fixtures', 'weather')


def fixture(name):
    with open(os.path.join(FIXTURES, name), 'rb') as f:
        return f.read()


METARS, TAFS = fixture('awc-metars.csv'), fixture('awc-tafs.xml')
PLACES = {'EHLE': (52.4603, 5.5272), 'EHSE': (51.5547, 4.5525), 'EDDF': (50.0333, 8.5706), 'EHTX': (53.1153, 4.8336), 'EDFE': (49.96, 8.6436), 'TNCB': (12.131, -68.2685),
          'XX-FAR': (0, 0), 'XX-POLE': (89.9, 10)}


class Clock:
    def __init__(self, text='2026-12-29T14:12Z'):
        self.now = T(text)

    def __call__(self):
        return self.now


class Source:
    def __init__(self):
        self.files = {'metars': gzip.compress(METARS), 'tafs': gzip.compress(TAFS)}
        self.asked = []

    def __call__(self, url, limit, seconds):
        kind = re.search(r'/(metars|tafs)\.cache\.(csv|xml)\.gz$', url)[1]
        self.asked.append(kind)
        got = self.files[kind]
        if isinstance(got, Exception):
            raise got
        return got


class Case(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix='cns-wx-')
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        self.clock, self.source = Clock(), Source()

    def conditions(self, **kw):
        kw.setdefault('fetch', self.source)
        kw.setdefault('wait_s', 5)
        return aw.AirportConditions(self.folder, PLACES.get, clock=self.clock, **kw)

    def ask(self, c, ids, t='now'):
        return c.answer(ids.split(','), w.parse_hour(t, self.clock.now))['airports']

    def settle(self, c):
        """Wait until no fetch is running."""
        end = time.monotonic() + 5
        while (c.metars._busy or c.tafs._busy) and time.monotonic() < end:
            time.sleep(.005)


def reports():
    c = aw.AirportConditions('/nowhere', PLACES.get, clock=Clock())
    return {sid: c._report(s, 0) for sid, s in aw.parse_metars(gzip.compress(METARS)).items()}


class Reports(unittest.TestCase):
    def test_a_plain_report_is_the_contract(self):
        self.assertEqual(reports()['EHLE'], {
            'kind': 'report', 'time': '2026-12-29T13:55Z', 'wind': {'from': 240, 'kt': 17, 'gust': None}, 'visM': 10000, 'visMore': True, 'ceilFt': 4300,
            'tempC': 9, 'wx': None, 'raw': 'METAR EHLE 291355Z AUTO 24017KT 210V280 9999 OVC043 09/04 Q1014 NOSIG', 'cat': 'ok'})

    def test_the_odd_ones(self):
        got = {k: (v['wind'] and (v['wind']['from'], v['wind']['kt'], v['wind']['gust']), v['visM'], v['visMore'], v['ceilFt'], v['tempC'], v['wx'], v['cat'], v.get('ceilUnknown', False))
               for k, v in reports().items()}
        for sid, want in {
                'LTAR': ((230, 5, None), 2000, False, 200, 1, 'BCFG -SN', 'below', False),           # 2000 0200N: the prevailing one counts
                'UOOO': ((180, 31, 41), 150, False, 600, -17, 'SN BLSN', 'below', False),            # 18016G21MPS in knots
                'CYGX': ((None, 2, None), 2800, False, 200, -23, 'HZ', 'below', False),              # VRB02KT, 1 3/4 mile
                'KMKC': ((270, 3, None), 400, False, 200, -1, 'FZFG', 'below', False),               # VV002: the sky cannot be seen
                'URRP': ((130, 6, None), 600, False, 0, 3, 'FG', 'below', False),                    # VV000 is a ceiling of 0, not none
                'ZHEC': ((260, 2, None), 10000, True, None, 7, None, 'ok', False),                   # CAVOK
                'KSTC': ((170, 4, None), 9700, False, 600, -2, 'BR', 'below', False),                # 6SM is just under 10 km
                'VAHS': ((50, 5, None), 4000, False, None, 20, 'FU', 'below', False),                # NSC
                'ENBR': ((150, 5, None), 10000, True, 3600, 2, '-RA', 'ok', False),                  # the TEMPO behind it is a trend, no report
                'KBDE': ((300, 4, None), None, False, 1000, -4, None, 'below', False),               # no visibility in it
                'NCMK': ((120, 3, None), None, False, None, 24, None, None, True),                   # //// //////: nothing about sight or clouds
                'FQPB': (None, 10000, True, None, 31, None, 'ok', True),                             # /////KT and BKN///
                'KQFX': (None, 10000, True, None, -6, None, 'ok', False)}.items():
            self.assertEqual(got[sid], want, sid)

    def test_visibility(self):
        for miles, want in (('6+', 10000), ('10+', 10000), ('9', 10000), ('6.21', 10000), ('30', 10000), ('6', 9700), ('5.59', 9000), ('4.97', 8000), ('4.35', 7000), ('3.73', 6000),
                            ('3.11', 5000), ('3.04', 4900), ('3', 4800), ('2.49', 4000), ('1.86', 3000), ('1.24', 2000), ('0.93', 1500), ('0.5', 800), ('0.43', 700), ('0.22', 350),
                            ('0.12', 200), ('0.06', 100), ('0', 0), ('', None), (None, None), ('nan', None), ('-1', None), ('lots', None)):
            self.assertEqual(aw._visibility(miles), want, miles)

    def test_wind(self):
        for told, want in ((('0', '0', ''), {'from': 0, 'kt': 0, 'gust': None}), (('360', '10', ''), {'from': 360, 'kt': 10, 'gust': None}), (('VRB', '3', None), {'from': None, 'kt': 3, 'gust': None}),
                           (('0', '3', ''), {'from': None, 'kt': 3, 'gust': None}), (('', '12', '25'), {'from': None, 'kt': 12, 'gust': 25}), (('90', '12', '10'), {'from': 90, 'kt': 12, 'gust': None}),
                           (('90', '', '20'), None), (('90', None, None), None), (('90', 'x', ''), None), (('400', '5', ''), {'from': None, 'kt': 5, 'gust': None}), (('90', '999', ''), None)):
            self.assertEqual(aw._wind_at(*told), want, told)

    def test_the_limits_exactly(self):
        for vis, ceil, want in ((5000, 1500, 'marginal'), (4900, 3000, 'below'), (10000, 1400, 'below'), (8000, 3000, 'ok'), (7900, 3000, 'marginal'), (8000, 2900, 'marginal'),
                                (None, None, None), (None, 1499, 'below'), (None, 3000, 'ok'), (4999, None, 'below'), (10000, None, 'ok'), (5000, None, 'marginal'), (0, 0, 'below')):
            self.assertEqual(aw.category(vis, ceil), want, (vis, ceil))

    def test_rows_that_make_no_sense_are_left_out(self):
        head, *rows = METARS.decode().splitlines()
        broken = [head, rows[0], rows[1][:40], '', ',,,,', '"METAR X",XXXX,yesterday,1,2', rows[2].replace('50.0450', 'north').replace('220,11', 'x,-4')]
        got = aw.parse_metars(gzip.compress('\n'.join(broken).encode()))
        self.assertEqual(sorted(got), ['EDDF', 'EHLE'])
        self.assertEqual((got['EDDF'].la, got['EDDF'].data['wind']), (None, None))
        self.assertIsNone(aw.parse_metars(gzip.compress(METARS))['KQFU'].la)                         # -99.99: the source does not know where it is
        for bad in (b'', b'a,b,c\n1,2,3\n', head.encode() + b'\n', head.replace('wind_speed_kt', 'wind_speed').encode() + b'\n' + rows[0].encode()):
            self.assertRaises(ValueError, aw.parse_metars, gzip.compress(bad))
        self.assertRaises(Exception, aw.parse_metars, b'<html>no gzip</html>')
        self.assertRaises(ValueError, aw.parse_metars, gzip.compress(METARS)[:-300])

    def test_no_text_of_the_source_can_be_long_or_carry_control_characters(self):
        head, row = METARS.decode().splitlines()[:2]
        s = aw.parse_metars(gzip.compress((head + '\n' + row.replace('NOSIG', 'X\x00\x1b' + 'Y' * 5000)).encode()))['EHLE']
        self.assertEqual(len(s.raw), 2000)
        self.assertTrue(s.raw.isprintable())


class Forecasts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tafs = aw.parse_tafs(gzip.compress(TAFS))

    def at(self, sid, t):
        got = aw.taf_at(self.tafs[sid].data, T(t if 'T' in t else '2026-12-' + t.replace('/', 'T') + ':00Z'))
        if not got:
            return None
        d, worse, worst = got
        return (d['wind']['from'], d['wind']['kt'], d['wind']['gust'], d['vis'], d['ceil'], d['wx']), worse, worst

    def test_the_base_then_changes_that_took_effect(self):
        """TAF EHLE 291114Z 2912/3018 23014KT 9999 FEW025 BECMG 2921/2924 23015G25KT 7000 -RADZ BKN012 TEMPO 2922/3012 4000 RADZ BKN008
        BECMG 3008/3011 23008KT 9999 NSW SCT020 PROB30 TEMPO 3011/3018 7000 SHRA FEW020CB"""
        base, rain, clear = (230, 14, None, 10000, None, ''), (230, 15, 25, 7000, 1200, '-RA -DZ'), (230, 8, None, 10000, None, '')
        passing = 'at times 4,000 m in rain and drizzle, cloud base 800 ft'
        coming = 'by 00:00 UTC 7,000 m in light rain and drizzle, cloud base 1,200 ft, gusts to 25 kt'
        for t, want in (('29/12', (base, None, None)), ('29/20', (base, None, None)), ('29/21', (base, coming, 'below')), ('29/23', (base, coming + '; ' + passing, 'below')),
                        ('30/00', (rain, passing, 'below')), ('30/08', (rain, passing, 'below')), ('30/11', (clear, passing + '; 30% chance at times of 7,000 m in rain showers', 'below')),
                        ('30/12', (clear, '30% chance at times of 7,000 m in rain showers', 'marginal')), ('30/18', (clear, None, None))):
            self.assertEqual(self.at('EHLE', t), want, t)
        self.assertIsNone(self.at('EHLE', '29/11'))
        self.assertIsNone(self.at('EHLE', '30/19'))

    def test_from_a_time_on(self):
        """TAF COR MMTJ ... BECMG 2917/2918 5SM -RA BKN015 FM291900 27010KT 6SM HZ SCT020 BKN050 PROB40 2919/2923 5SM -RA BKN018 FM300400 ..."""
        self.assertEqual(self.at('MMTJ', '29/18')[0], (110, 5, None, 8000, 1500, '-RA'))
        self.assertEqual(self.at('MMTJ', '29/19'), ((270, 10, None, 9700, 5000, 'HZ'), '40% chance of 8,000 m in light rain, cloud base 1,800 ft', 'marginal'))
        self.assertEqual(self.at('MMTJ', '30/03')[0], (270, 10, None, 9700, 5000, 'HZ'))
        self.assertEqual(self.at('MMTJ', '30/04'), ((220, 5, None, 10000, 5000, ''), None, None))

    def test_two_passing_groups_and_a_stronger_wind(self):
        """TAF AMD YPDN ... INTER 3004/3012 VRB15G25KT 4000 SHRA BKN010 SCT030TCU PROB30 TEMPO 3006/3014 VRB25G45KT 1000 TSRA BKN008 SCT040CB"""
        self.assertEqual(self.at('YPDN', '30/06')[1:], ('at times 4,000 m in rain showers, cloud base 1,000 ft, gusts to 25 kt; '
                                                        '30% chance at times of 1,000 m in thunderstorms with rain, cloud base 800 ft, gusts to 45 kt', 'below'))
        self.assertEqual(self.at('EDDF', '30/08')[1:], ('30% chance at times of gusts to 25 kt', 'ok'))
        self.assertEqual(self.at('ENZV', '29/15')[1], 'at times 4,000 m in rain showers and small hail showers, cloud base 1,400 ft; 30% chance at times of thunderstorms')

    def test_only_what_is_worse_and_matters_is_said(self):
        self.assertEqual(self.at('KCBM', '29/14'), ((None, 6, None, 3200, 500, 'BR'), 'at times 400 m in freezing fog, cloud base 200 ft', 'below'))      # the change to better weather is not in it
        self.assertEqual(self.at('KCBM', '30/01')[1:], (None, None))                                 # clouds at 25,000 ft are on their way
        self.assertEqual(self.at('NZAA', '30/01')[1:], (None, None))                                 # from calm to 10 kt
        self.assertEqual(self.at('TNCA', '29/13')[1:], ('30% chance at times of cloud base 1,400 ft', 'below'))
        self.assertEqual(self.at('LPAR', '29/20'), ((350, 5, None, 10000, None, ''), None, None))    # CAVOK carried through the change

    def test_a_change_keeps_what_it_leaves_unsaid(self):
        self.assertEqual(self.at('LQSA', '29/17')[0], (None, 2, None, 1500, 300, 'BR'))              # BECMG 2915/2917 1500 OVC003
        group = lambda kind, a, b, **kw: {'kind': kind, 'from': a, 'to': b, 'done': b, 'prob': None, 'wind': None, 'vis': None, 'ceil': None, 'sky': False, 'wx': '', **kw}
        taf = {'from': 0, 'to': 9, 'groups': [group('', 0, 9, wind={'from': 10, 'kt': 5, 'gust': None}, vis=4000, ceil=700, sky=True), group('BECMG', 2, 4, vis=9000)]}
        d = aw.taf_at(taf, 5)[0]
        self.assertEqual((d['wind']['kt'], d['vis'], d['ceil']), (5, 9000, 700))

    def test_every_hour_of_every_forecast_has_an_answer(self):
        for s in self.tafs.values():
            for t in range(s.data['from'], s.data['to'] + 1, 3600):
                d, worse, worst = aw.taf_at(s.data, t)
                self.assertIn(aw.category(d['vis'], d['ceil']), aw.RANK)
                self.assertEqual(worse is None, worst is None)

    def test_nothing_in_the_file_can_expand(self):
        bomb = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><response><data>&b;</data></response>'
        for bad in (bomb, bomb.decode().encode('utf-16'), TAFS.replace(b'<response', b'<!ENTITY z "z"><response', 1), b'<response/>', b''):
            self.assertRaises(Exception, aw.parse_tafs, gzip.compress(bad))
        self.assertRaises(ValueError, aw._gunzip, gzip.compress(b' ' * 5000), 1000)                  # nor is more unpacked than fits

    def test_a_broken_forecast_does_not_take_the_others_along(self):
        some = TAFS.decode().replace('<station_id>EHAM</station_id>', '').replace('<valid_time_from>2026-12-29T12:00:00.000Z</valid_time_from>', '<valid_time_from>noon</valid_time_from>', 2)
        got = aw.parse_tafs(gzip.compress(some.encode()))
        self.assertNotIn('EHAM', got)
        self.assertGreater(len(got), 10)

    def test_weather_in_words(self):
        for codes, words in (('', ''), ('-RA', 'light rain'), ('+TSRAGR', 'heavy thunderstorms with rain and hail'), ('TS', 'thunderstorms'), ('VCSH', 'showers nearby'), ('VCTS', 'thunderstorms nearby'),
                             ('-SHSN BR', 'light snow showers and mist'), ('FZRA', 'freezing rain'), ('BCFG', 'patches of fog'), ('MIFG', 'shallow fog'), ('-RA -DZ BR', 'light rain, drizzle and mist'),
                             ('BLSN', 'blowing snow'), ('NSWHZ', ''), ('ZZ', ''), ('<b>', ''), ('RASN', 'rain and snow')):
            self.assertEqual(aw.in_words(codes), words, codes)


class Airports(Case):
    def test_now_the_report_another_hour_the_forecast(self):
        c = self.conditions()
        a = c.answer(['EHLE', 'EHSE', 'XXXX', 'XX-FAR'], w.parse_hour('now', self.clock.now))
        self.assertEqual(a['source'], 'aviationweather.gov')
        a = a['airports']
        self.assertEqual((a['EHLE']['station'], a['EHLE']['km'], a['EHLE']['kind']), ('EHLE', 0, 'report'))
        self.assertEqual((a['EHSE']['station'], a['EHSE']['km'], a['EHSE']['kind']), ('EHGR', 26, 'report'))      # no station of its own: the nearest one
        self.assertEqual((a['XXXX'], a['XX-FAR']), (None, None))
        self.assertEqual(self.source.asked, ['metars'])          # the forecasts are not needed for it
        f = self.ask(c, 'EHLE,EHSE,EDFE', '2026-12-30T06:00Z')
        self.assertEqual({k: f['EHLE'][k] for k in ('station', 'km', 'kind', 'time', 'issued', 'visM', 'ceilFt', 'tempC', 'cat', 'worse', 'worseCat')},
                         {'station': 'EHLE', 'km': 0, 'kind': 'forecast', 'time': '2026-12-30T06:00Z', 'issued': '2026-12-29T11:14Z', 'visM': 7000, 'ceilFt': 1200, 'tempC': None,
                          'cat': 'below', 'worse': 'at times 4,000 m in rain and drizzle, cloud base 800 ft', 'worseCat': 'below'})
        self.assertIsNone(f['EHSE'])                             # Gilze-Rijen sends no TAF, and the next one is too far
        self.assertEqual((f['EDFE']['station'], f['EDFE']['km']), ('EDDF', 10))
        self.assertIsNone(self.ask(c, 'EHLE', '2026-12-31T06:00Z')['EHLE'])      # beyond the TAF
        self.assertEqual(self.ask(c, 'EHLE', '2026-12-29T14:00Z')['EHLE']['kind'], 'report')     # this hour, written out

    def test_a_station_that_says_nothing_gives_way_to_a_neighbour(self):
        old = METARS.decode().replace('"METAR EHLE 291355Z', '"METAR EHLE 291055Z').replace('EHLE,2026-12-29T13:55', 'EHLE,2026-12-29T10:55')
        self.source.files['metars'] = gzip.compress(old.replace('52.3150,4.7900', '52.4000,5.3000').encode())    # Schiphol moved next door
        a = self.ask(self.conditions(), 'EHLE')['EHLE']
        self.assertEqual((a['station'], a['km'], a['time']), ('EHAM', 17, '2026-12-29T13:55Z'))
        self.clock.now += 2 * 3600
        self.assertIsNone(self.ask(self.conditions(), 'EHLE')['EHLE'])                               # reports of two hours ago are not "now"

    def test_the_nearest_station_is_the_nearest_everywhere(self):
        """Against measuring all of them, also across the date line and near the poles."""
        import random
        rnd = random.Random(5)
        spots = [(rnd.uniform(-90, 90), rnd.uniform(-180, 180)) for _ in range(3000)] + [(rnd.uniform(60, 62), rnd.choice((179.8, -179.9)) + rnd.uniform(-.1, .1)) for _ in range(40)] + \
                [(rnd.uniform(89.4, 90), rnd.uniform(-180, 180)) for _ in range(40)]
        table = {str(i): aw.Station(str(i), la, lo, 0, '', None) for i, (la, lo) in enumerate(spots)}
        f = aw.WorldFile('/nowhere', '', None, None, self.clock, 1)
        f._keep(table, 0)
        hits = 0
        for la, lo in spots[2000:3080:3]:
            la, lo = max(-90, min(90, la + .1)), (lo + .2 + 180) % 360 - 180
            want = sorted((round(aw.haversine(la, lo, s.la, s.lo), 6), s.id) for s in table.values() if aw.haversine(la, lo, s.la, s.lo) <= aw.NEAR_KM)
            self.assertEqual([(round(km, 6), s.id) for km, s in f.near(la, lo)], want, (la, lo))
            hits += len(want)
        self.assertGreater(hits, 400)

    def test_one_fetch_in_ten_minutes_for_everybody(self):
        a, b = self.conditions(), self.conditions()              # the two workers
        for _ in range(4):
            self.ask(a, 'EHLE'); self.ask(b, 'EDDF')
        self.assertEqual(self.source.asked, ['metars'])
        self.clock.now += 9 * 60 + 59
        self.ask(a, 'EHLE'); self.settle(a)
        self.assertEqual(self.source.asked, ['metars'])
        self.source.files['metars'] = gzip.compress(METARS.replace(b'EHLE,2026-12-29T13:55', b'EHLE,2026-12-29T14:15').replace(b'240,17', b'270,19'))
        self.clock.now += 1
        self.assertEqual(self.ask(a, 'EHLE')['EHLE']['time'], '2026-12-29T13:55Z')                   # nobody waits for the refresh...
        self.settle(a)
        self.assertEqual(self.ask(a, 'EHLE')['EHLE']['time'], '2026-12-29T14:15Z')                   # ...the next one has it
        self.assertEqual(self.ask(b, 'EHLE')['EHLE']['time'], '2026-12-29T14:15Z')
        self.assertEqual(self.source.asked, ['metars'] * 2)

    def test_after_a_quiet_time_the_question_waits_for_the_new_file(self):
        c = self.conditions()
        self.ask(c, 'EHLE')
        self.clock.now += 21 * 60
        self.source.files['metars'] = gzip.compress(METARS.replace(b'EHLE,2026-12-29T13:55', b'EHLE,2026-12-29T14:25'))
        self.assertEqual(self.ask(c, 'EHLE')['EHLE']['time'], '2026-12-29T14:25Z')

    def test_a_source_that_fails(self):
        c = self.conditions()
        self.source.files['metars'] = w.Blocked('HTTP 403')
        with self.assertLogs(aw.log, 'WARNING') as logged:
            for _ in range(3):
                with self.assertRaisesRegex(w.Unavailable, 'cannot be had right now') as e:
                    self.ask(c, 'EHLE')
                self.settle(c)
            self.assertEqual((len(logged.output), self.source.asked), (1, ['metars']))               # not asked again within a minute
            self.assertEqual(e.exception.retry, 60)
            self.clock.now += 61
            self.source.files['metars'] = gzip.compress(METARS)
            self.assertEqual(self.ask(c, 'EHLE')['EHLE']['station'], 'EHLE')
            for bad in (OSError('down'), b'<html>busy</html>', gzip.compress(b'new,layout\n1,2\n')):
                self.source.files['metars'] = bad
                self.clock.now += 25 * 60
                self.assertEqual(self.ask(c, 'EHLE')['EHLE']['time'], '2026-12-29T13:55Z')           # the last good file stays
                self.settle(c)
            self.clock.now += 61 * 60
            with self.assertRaises(w.Unavailable):
                self.ask(c, 'EHLE')
            self.settle(c)

    def test_a_slow_source_does_not_hold_the_request(self):
        gate = threading.Event(); self.addCleanup(gate.set)

        def slow(url, limit, seconds):
            gate.wait(10)
            return self.source(url, limit, seconds)
        c = self.conditions(fetch=slow, wait_s=.3)
        t0 = time.monotonic()
        with self.assertRaises(w.Unavailable):
            self.ask(c, 'EHLE')
        self.assertLess(time.monotonic() - t0, 2)
        got = []

        def ask():
            try:
                got.append(self.ask(c2, 'EHLE')['EHLE']['station'])
            except w.Unavailable:
                got.append(None)
        c2 = self.conditions(fetch=slow, wait_s=5)               # the other worker: only two of its threads wait
        ts = [threading.Thread(target=ask) for _ in range(5)]
        for t in ts:
            t.start()
        end = time.monotonic() + 3
        while len(got) < 3 and time.monotonic() < end:
            time.sleep(.01)
        self.assertEqual(got, [None] * 3)
        gate.set()
        for t in ts:
            t.join(8)
        self.assertEqual(got[3:], ['EHLE'] * 2)
        self.settle(c); self.settle(c2)
        self.assertEqual(self.source.asked, ['metars'])

    def test_a_damaged_file_on_disk_is_replaced(self):
        self.ask(self.conditions(), 'EHLE')
        with open(os.path.join(self.folder, 'metars.cache.csv.gz'), 'r+b') as f:
            f.truncate(200)
        os.utime(os.path.join(self.folder, 'metars.cache.csv.gz'), (self.clock.now,) * 2)
        c = self.conditions()
        with self.assertLogs(aw.log, 'WARNING'), self.assertRaises(w.Unavailable):
            self.ask(c, 'EHLE')
        self.assertEqual(self.ask(c, 'EHLE')['EHLE']['station'], 'EHLE')

    def test_the_address_can_point_at_a_stub(self):
        was = os.environ.get('CNS_AWC_BASE')
        os.environ['CNS_AWC_BASE'] = 'http://127.0.0.1:1/data/'
        try:
            c = self.conditions()
        finally:
            os.environ.pop('CNS_AWC_BASE') if was is None else os.environ.update(CNS_AWC_BASE=was)
        self.assertEqual((c.metars._url, c.tafs._url), ('http://127.0.0.1:1/data/metars.cache.csv.gz', 'http://127.0.0.1:1/data/tafs.cache.xml.gz'))
        self.assertEqual(self.conditions().metars._url, 'https://aviationweather.gov/data/cache/metars.cache.csv.gz')


class Route(Case):
    def setUp(self):
        super().setUp()
        cns_app.app.config['TESTING'] = True
        self.client = cns_app.app.test_client()
        was = cns_app.AUTH_ENABLED, cns_app.AIRPORT_CONDITIONS
        self.addCleanup(lambda: (setattr(cns_app, 'AUTH_ENABLED', was[0]), setattr(cns_app, 'AIRPORT_CONDITIONS', was[1])))
        cns_app.AUTH_ENABLED = False
        cns_app.AIRPORT_CONDITIONS = aw.AirportConditions(self.folder, cns_app._airport_place, fetch=self.source, clock=self.clock)

    def get(self, query, **headers):
        return self.client.get('/api/weather/airports?' + query, headers=headers)

    def test_needs_the_login(self):
        cns_app.AUTH_ENABLED, cns_app.AIRPORT_CONDITIONS = True, None        # not even touched
        self.assertEqual(self.get('ids=EHLE').status_code, 401)

    def test_which_airports(self):
        self.assertEqual(aw.parse_ids(' ehle,EDDF,,EHLE,de-0001 '), ['EHLE', 'EDDF', 'DE-0001'])
        self.assertEqual(len(aw.parse_ids(','.join(f'A{i:03d}' for i in range(40)))), 40)
        for query, words in (('', 'list of codes'), ('ids=', 'list of codes'), ('ids=EHLE,<b>', 'list of codes'), ('ids=' + ','.join(f'A{i:03d}' for i in range(41)), 'At most 40'),
                             ('ids=EHLE&t=noon', 'Give the hour'), ('ids=EHLE&t=2020-01-01T00:00Z', 'The forecast runs from')):
            r = self.get(query)
            self.assertEqual(r.status_code, 400, query)
            self.assertIn(words, r.get_json()['error'])
        self.assertEqual(self.source.asked, [])

    def test_the_answer(self):
        r = self.get('ids=EHLE,EHSE,ZZZZ', **{'Accept-Encoding': 'gzip'})
        self.assertEqual((r.status_code, r.headers['Content-Encoding'], r.headers['Cache-Control']), (200, 'gzip', 'private, max-age=60'))
        a = json.loads(gzip.decompress(r.data))['airports']
        self.assertEqual((list(a), a['ZZZZ'], a['EHSE']['station'], a['EHSE']['km']), (['EHLE', 'EHSE', 'ZZZZ'], None, 'EHGR', 26))     # positions from the simulator's own list

    def test_no_reports_to_be_had(self):
        self.source.files['metars'] = OSError('down')
        with self.assertLogs(aw.log, 'WARNING'):
            r = self.get('ids=EHLE')
        self.assertEqual((r.status_code, r.headers['Retry-After'], r.get_json()), (503, '60', {'error': 'The airport reports cannot be had right now. Try again in a minute.'}))


if __name__ == '__main__':
    unittest.main()
