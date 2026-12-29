"""
Live charger status (charger_status.py + GET /api/charger-status). The provider is a function the test
hands in, on a clock the test moves; the few tests of the real HTTP call talk to a server on 127.0.0.1.
Auth env is set BEFORE importing app, like tests/test_auth.py.
"""
import http.server
import json
import os
import threading
import time
import unittest

os.environ.setdefault('CNS_APP_PASSWORD', 'test-secret-pw')
os.environ.setdefault('CNS_SECRET_KEY', 'unit-test-fixed-key')
os.environ.setdefault('CNS_INSECURE_COOKIES', '1')

import app as cns_app  # noqa: E402
import charger_status as cs  # noqa: E402

FIXTURES = os.path.join(os.path.dirname(__file__), 'fixtures', 'tap')
LELYSTAD, DEN_HELDER = 'loc_08d6dc6981c04dea8b3ff7cac5e83193', 'loc_f27432c48e27472983022c64e6d068ca'


def fixture(name):
    with open(os.path.join(FIXTURES, name), encoding='utf-8') as f:
        return json.load(f)


def charger(cid, status, watt=22000, evse='e1'):
    return {'id': cid, 'connectors': [{'id': '1', 'evseUid': evse, 'status': status, 'powerWatt': watt}]}


class Clock:
    """One clock for both roles, starting at 2026-12-29 13:00:00 UTC."""
    T0 = 1798549200

    def __init__(self):
        self.now = self.T0

    def __call__(self):
        return self.now


class FakeTap:
    """The provider: per location an answer or an exception to raise, and a count of the calls."""

    def __init__(self):
        self.answers = {LELYSTAD: fixture('lelystad.chargers.json'), DEN_HELDER: fixture('denhelder.chargers.json')}
        self.calls = []

    def __call__(self, url):
        self.calls.append(url)
        a = next(v for k, v in self.answers.items() if k in url)
        if isinstance(a, Exception):
            raise a
        return a


def live(tap, clock, catalog=None, **kw):
    kw.setdefault('cache_s', cs.CACHE_S)
    return cs.LiveStatus(catalog or cns_app.AIRPORT_CHARGERS, fetch=tap, clock=clock, wall=clock, **kw)


def by_label(answer, icao):
    return {c['label']: c for c in answer['airports'][icao]['chargers']}


class Mapping(unittest.TestCase):
    def test_status_words(self):
        for word, want in [('AVAILABLE', 'free'), ('Available', 'free'), ('CHARGING', 'busy'), ('occupied', 'busy'), ('PREPARING', 'busy'),
                           ('FINISHING', 'busy'), ('SUSPENDED_EV', 'busy'), ('SuspendedEVSE', 'busy'), ('BLOCKED', 'busy'), ('RESERVED', 'busy'),
                           ('INOPERATIVE', 'down'), ('OUTOFORDER', 'down'), ('OUT_OF_ORDER', 'down'), ('Out of order', 'down'), ('FAULTED', 'down'),
                           ('UNAVAILABLE', 'down'), ('REMOVED', 'down'), ('PLANNED', 'down'),
                           ('SOMETHING_NEW', 'unknown'), ('', 'unknown'), (None, 'unknown'), (3, 'unknown'), (['AVAILABLE'], 'unknown')]:
            self.assertEqual(cs.status_of(word), want, word)

    def test_the_real_answers(self):
        a = live(FakeTap(), Clock()).answer()
        self.assertFalse(a['pending'])
        self.assertEqual(sorted(a['airports']), ['EHKD', 'EHLE'])
        le = a['airports']['EHLE']
        self.assertEqual((le['provider'], le['asOf'], le['ageSec'], le['stale']), ('Tap Electric', '2026-12-29T13:00:00Z', 0, False))
        self.assertEqual([(c['label'], c['use'], c['status'], c['powerKw'], c['connector'], c['location']) for c in le['chargers']],
                         [('Plug 1', 'aircraft', 'free', 21.6, 'CCS2', 'GA Terminal'), ('Plug 2', 'aircraft', 'free', 22.1, 'CCS2', 'GA Terminal'),
                          ('GSE Charger', 'ground', 'free', 22.1, 'CCS2', 'GA Terminal')])
        kd = a['airports']['EHKD']['chargers']
        self.assertEqual({c['use'] for c in kd}, {'car'})            # never an aircraft charger at Den Helder
        self.assertEqual([c['status'] for c in kd].count('busy'), 1)
        self.assertEqual(len(kd), 6)
        self.assertEqual({(c['connector'], c['location']) for c in kd}, {('AC', 'Hangar 5')})

    def test_an_id_the_catalog_does_not_list_still_shows(self):
        tap = FakeTap()
        tap.answers[LELYSTAD] = tap.answers[LELYSTAD] + [charger('Lelystad_4', 'CHARGING')]
        tap.answers[DEN_HELDER] = tap.answers[DEN_HELDER] + [charger('zpr999999', 'AVAILABLE')]
        a = live(tap, Clock()).answer()
        new = by_label(a, 'EHLE')['Lelystad_4']
        self.assertEqual((new['use'], new['status']), ('other', 'busy'))   # not known what it serves, so not an aircraft charger
        self.assertEqual(by_label(a, 'EHKD')['zpr999999']['use'], 'car')

    def test_a_listed_charger_the_provider_leaves_out_is_unknown(self):
        tap = FakeTap()
        tap.answers[LELYSTAD] = [c for c in tap.answers[LELYSTAD] if c['id'] != 'Lelystad_1']
        rows = live(tap, Clock()).answer()['airports']['EHLE']['chargers']
        self.assertEqual([(c['label'], c['status']) for c in rows], [('Plug 1', 'unknown'), ('Plug 2', 'free'), ('GSE Charger', 'free')])

    def test_connectors_of_one_evse_share_it_separate_evses_do_not(self):
        con = [{'evseUid': 'a', 'status': 'AVAILABLE', 'powerWatt': 50000}, {'evseUid': 'a', 'status': 'CHARGING', 'powerWatt': 22000},
               {'evseUid': 'b', 'status': 'AVAILABLE', 'powerWatt': 22000}]
        self.assertEqual(cs.parse_chargers([{'id': 'X', 'connectors': con}]),
                         [{'id': 'X', 'n': 1, 'status': 'busy', 'powerKw': 50.0}, {'id': 'X', 'n': 2, 'status': 'free', 'powerKw': 22.0}])
        half = [{'evseUid': 'a', 'status': 'FAULTED'}, {'evseUid': 'a', 'status': 'AVAILABLE'}]
        self.assertEqual(cs.parse_chargers([{'id': 'X', 'connectors': half}])[0]['status'], 'free')

    def test_garbage_is_left_out_not_passed_on(self):
        rows = cs.parse_chargers([None, 7, {}, {'id': ''}, {'id': 9}, {'id': 'A'}, {'id': 'A', 'connectors': []}, {'id': 'B', 'connectors': 'x'},
                                  {'id': 'C', 'connectors': [None, {'status': 5, 'powerWatt': 'lots'}]}, charger('D', 'AVAILABLE', float('nan')),
                                  charger('E', 'AVAILABLE', 10 ** 400), charger('F', 'AVAILABLE', -4), charger('G', 'AVAILABLE', True),
                                  charger('H' * 500 + '\x00', 'AVAILABLE')])
        self.assertEqual([r['id'] for r in rows], ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H' * 60])
        self.assertEqual([r['status'] for r in rows], ['unknown'] * 3 + ['free'] * 5)
        self.assertEqual({r['powerKw'] for r in rows[:7]}, {None})

    def test_a_flood_of_chargers_is_cut(self):
        self.assertEqual(len(cs.parse_chargers([charger(f'c{i}', 'AVAILABLE') for i in range(5000)])), cs.MAX_CHARGERS)

    def test_no_list_is_a_failed_call(self):
        for bad in ({}, {'message': 'nope'}, 'x', None, 4):
            self.assertRaises(ValueError, cs.parse_chargers, bad)

    def test_the_catalog_names_only_known_uses_and_matches_its_plugs(self):
        aps = {k: v for k, v in cns_app.AIRPORT_CHARGERS.items() if 'live' in v}
        self.assertEqual(sorted(aps), ['EHKD', 'EHLE'])
        for icao, ap in aps.items():
            for loc in ap['live']['locations']:
                for u in [loc['use']] + [c['use'] for c in loc['chargers'].values() if 'use' in c]:
                    self.assertIn(u, cs.USES)
        labels = [p['label'] for p in aps['EHLE']['plugs']]
        for c in aps['EHLE']['live']['locations'][0]['chargers'].values():
            self.assertEqual(labels.count(c['label']), 1, c)          # the page takes the plug with that label as this charger
        self.assertEqual(aps['EHKD']['status'], 'construction')


class Cache(unittest.TestCase):
    def test_one_call_per_location_a_minute(self):
        tap, clock = FakeTap(), Clock()
        s = live(tap, clock)
        s.answer(); clock.now += 59
        a = s.answer()['airports']['EHLE']
        self.assertEqual(len(tap.calls), 2)
        self.assertEqual((a['ageSec'], a['stale'], a['asOf']), (59, False, '2026-12-29T13:00:00Z'))
        clock.now += 1
        a = s.answer()['airports']['EHLE']
        self.assertEqual(len(tap.calls), 4)
        self.assertEqual((a['ageSec'], a['asOf']), (0, '2026-12-29T13:01:00Z'))

    def test_failure_keeps_the_last_status_then_gives_up(self):
        tap, clock = FakeTap(), Clock()
        s = live(tap, clock)
        s.answer(); clock.now += 60
        tap.answers[LELYSTAD] = ValueError('HTTP 500')
        with self.assertLogs(cs.log, 'WARNING') as logged:
            a = s.answer()['airports']
            self.assertEqual((a['EHLE']['stale'], a['EHLE']['asOf'], a['EHLE']['ageSec']), (True, '2026-12-29T13:00:00Z', 60))
            self.assertEqual([c['status'] for c in a['EHLE']['chargers']], ['free'] * 3)
            self.assertFalse(a['EHKD']['stale'])                         # the other site is not dragged along
            clock.now = Clock.T0 + cs.KEEP_S
            self.assertEqual(s.answer()['airports']['EHLE']['chargers'][0]['status'], 'free')
            clock.now += 1
            a = s.answer()['airports']['EHLE']
            self.assertEqual((a['stale'], a['asOf'], a['ageSec']), (True, None, None))
            self.assertEqual([(c['label'], c['status']) for c in a['chargers']], [('Plug 1', 'unknown'), ('Plug 2', 'unknown'), ('GSE Charger', 'unknown')])
            tap.answers[LELYSTAD] = fixture('lelystad.chargers.json'); clock.now += 30
            a = s.answer()['airports']['EHLE']
            self.assertEqual((a['stale'], a['ageSec'], a['chargers'][0]['status']), (False, 0, 'free'))
        self.assertEqual(len(logged.output), 2)                          # one line when it broke, one when it came back

    def test_a_failure_is_not_retried_within_30_seconds(self):
        tap, clock = FakeTap(), Clock()
        tap.answers[LELYSTAD] = tap.answers[DEN_HELDER] = OSError('down')
        s = live(tap, clock)
        with self.assertLogs(cs.log, 'WARNING'):
            s.answer(); clock.now += 29; s.answer()
            self.assertEqual(len(tap.calls), 2)
            clock.now += 1; s.answer()
            self.assertEqual(len(tap.calls), 4)

    def test_one_refresh_at_a_time_and_nobody_waits_for_it(self):
        clock, gate, started, calls = Clock(), threading.Event(), threading.Event(), []

        def slow(url):
            calls.append(url); started.set(); gate.wait(5)
            return fixture('lelystad.chargers.json')

        s = live(slow, clock, {'EHLE': cns_app.AIRPORT_CHARGERS['EHLE']})
        first = {}
        t = threading.Thread(target=lambda: first.update(s.answer()))
        t.start(); self.assertTrue(started.wait(5))
        t0 = time.monotonic()
        others = [s.answer() for _ in range(6)]
        self.assertLess(time.monotonic() - t0, 1)
        self.assertEqual({o['pending'] for o in others}, {True})         # empty, and somebody is fetching: ask again soon
        self.assertEqual({c['status'] for c in others[0]['airports']['EHLE']['chargers']}, {'unknown'})
        gate.set(); t.join(5)
        self.assertEqual(first['airports']['EHLE']['chargers'][0]['status'], 'free')
        self.assertEqual(len(calls), 1)
        # A refresh of an answer that is still good keeps the others on that answer, not pending.
        gate.clear(); started.clear(); clock.now += 60
        t = threading.Thread(target=s.answer); t.start(); self.assertTrue(started.wait(5))
        a = s.answer()
        self.assertEqual((a['pending'], a['airports']['EHLE']['stale'], a['airports']['EHLE']['chargers'][0]['status']), (False, False, 'free'))
        clock.now += 61                                                  # nobody asked for two minutes: old, so it says so
        self.assertEqual((s.answer()['pending'], s.answer()['airports']['EHLE']['stale']), (True, True))
        gate.set(); t.join(5)

    def test_a_hanging_provider_does_not_hold_the_request(self):
        gate = threading.Event(); self.addCleanup(gate.set)
        tap = FakeTap()

        def half(url):
            if LELYSTAD in url:
                gate.wait(10)
            return tap(url)

        t0 = time.monotonic()
        with self.assertLogs(cs.log, 'WARNING'):
            a = live(half, Clock(), refresh_s=.2).answer()['airports']
        self.assertLess(time.monotonic() - t0, 2)
        self.assertEqual((a['EHLE']['stale'], a['EHLE']['asOf']), (True, None))
        self.assertFalse(a['EHKD']['stale'])                             # side by side: the one that answered is in

    def test_a_catalog_without_live_sources_asks_nobody(self):
        tap = FakeTap()
        self.assertEqual(live(tap, Clock(), {'EHTE': cns_app.AIRPORT_CHARGERS['EHTE']}).answer(), {'pending': False, 'airports': {}})
        self.assertEqual(tap.calls, [])


class HttpCall(unittest.TestCase):
    """fetch_json against a server on this machine."""
    @classmethod
    def setUpClass(cls):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                cls.agents.append(self.headers.get('User-Agent'))
                kind = self.path.strip('/')
                self.send_response({'moved': 302, 'broken': 500}.get(kind, 200))
                if kind == 'moved':
                    self.send_header('Location', '/ok')
                self.end_headers()
                body = {'ok': b'[{"id": "A"}]', 'huge': b'[' + b' ' * (cs.MAX_BYTES + 1) + b']', 'html': b'<html>', 'binary': b'\xff\xfe'}.get(kind, b'[]')
                if kind == 'drip':
                    for _ in range(100):      # far less than any block a reader could wait for
                        try:
                            self.wfile.write(b' '); time.sleep(.05)
                        except OSError:
                            return
                if kind == 'silent':
                    time.sleep(5)
                try:
                    self.wfile.write(body)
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

    def setUp(self):
        self._was = cs.SOCKET_S, cs.MAX_BYTES

    def tearDown(self):
        cs.SOCKET_S, cs.MAX_BYTES = self._was

    def test_a_good_answer_and_a_neutral_user_agent(self):
        self.assertEqual(cs.fetch_json(self.base + 'ok'), [{'id': 'A'}])
        self.assertEqual(self.agents[-1], 'charger-status/1.0')

    def test_everything_else_raises(self):
        for kind in ('moved', 'broken', 'huge', 'html', 'binary'):
            with self.assertRaises(Exception, msg=kind):
                cs.fetch_json(self.base + kind)

    def test_silence_and_a_trickle_end_in_time(self):
        cs.SOCKET_S = .3; cs.MAX_BYTES = 10 ** 9
        for kind in ('silent', 'drip'):
            t0 = time.monotonic()
            with self.assertRaises(Exception, msg=kind):
                cs.fetch_json(self.base + kind)
            self.assertLess(time.monotonic() - t0, 2.5, kind)      # .3 s, with room for a busy machine; both stubs go on for 5 s


class Route(unittest.TestCase):
    def setUp(self):
        cns_app.app.config['TESTING'] = True
        self.client = cns_app.app.test_client()
        self._was = cns_app.AUTH_ENABLED, cns_app.LIVE_CHARGERS
        cns_app.AUTH_ENABLED = True

    def tearDown(self):
        cns_app.AUTH_ENABLED, cns_app.LIVE_CHARGERS = self._was

    def test_needs_the_login(self):
        cns_app.LIVE_CHARGERS = None                                     # not even touched
        self.assertEqual(self.client.get('/api/charger-status').status_code, 401)

    def test_answers_and_is_not_stored(self):
        cns_app.AUTH_ENABLED = False
        cns_app.LIVE_CHARGERS = live(FakeTap(), Clock())
        r = self.client.get('/api/charger-status')
        self.assertEqual((r.status_code, r.headers['Cache-Control']), (200, 'no-store'))
        self.assertEqual(by_label(r.get_json(), 'EHLE')['Plug 1']['status'], 'free')

    def test_a_dead_provider_is_a_200(self):
        cns_app.AUTH_ENABLED = False
        tap = FakeTap(); tap.answers[LELYSTAD] = tap.answers[DEN_HELDER] = RuntimeError('boom')
        cns_app.LIVE_CHARGERS = live(tap, Clock())
        with self.assertLogs(cs.log, 'WARNING'):
            r = self.client.get('/api/charger-status')
        self.assertEqual(r.status_code, 200)
        self.assertTrue(all(a['stale'] and a['asOf'] is None for a in r.get_json()['airports'].values()))

    def test_the_address_can_point_at_a_stub(self):
        was = os.environ.get('CNS_TAP_BASE'); os.environ['CNS_TAP_BASE'] = 'http://127.0.0.1:1/api/'
        try:
            seen = []
            cs.LiveStatus(cns_app.AIRPORT_CHARGERS, fetch=lambda url: seen.append(url) or [], cache_s=60).answer()
        finally:
            os.environ.pop('CNS_TAP_BASE') if was is None else os.environ.update(CNS_TAP_BASE=was)
        self.assertEqual(sorted(seen), [f'http://127.0.0.1:1/api/public-locations/{i}/chargers' for i in (LELYSTAD, DEN_HELDER)])


if __name__ == '__main__':
    unittest.main()
