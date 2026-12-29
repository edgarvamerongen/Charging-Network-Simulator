"""
Desktop shell — route + template smoke tests (in-process Flask client).
Auth env is set BEFORE importing app, like tests/test_auth.py.
"""
import os
import unittest
from unittest import mock

os.environ.setdefault('CNS_APP_PASSWORD', 'test-secret-pw')
os.environ.setdefault('CNS_SECRET_KEY', 'unit-test-fixed-key')
os.environ.setdefault('CNS_INSECURE_COOKIES', '1')

import app as cns_app  # noqa: E402


class V2ShellTestCase(unittest.TestCase):
    def setUp(self):
        cns_app.app.config['TESTING'] = True
        self.client = cns_app.app.test_client()
        self._auth = cns_app.AUTH_ENABLED
        cns_app.AUTH_ENABLED = False

    def tearDown(self):
        cns_app.AUTH_ENABLED = self._auth

    def test_index_renders_the_new_shell(self):
        r = self.client.get('/')
        self.assertEqual(r.status_code, 200)
        html = r.get_data(as_text=True)
        self.assertIn('window.CNS_DATA', html)
        self.assertIn('/static/desktop.css', html)
        self.assertIn('/static/ui/app.js', html)
        self.assertIn('/static/flight-model.js', html)      # engines are loaded
        self.assertNotIn('bootstrap', html)                 # no Bootstrap in v2

    def test_v2_bridge_carries_catalogs(self):
        html = self.client.get('/').get_data(as_text=True)
        self.assertIn('"battery_kwh"', html)                # planes JSON
        self.assertIn('"power_kw"', html)                   # chargers JSON

    def test_v2_urls_redirect_to_the_root(self):
        self.assertEqual(self.client.get('/v2').headers['Location'], '/')
        self.assertEqual(self.client.get('/v2?proto=1').headers['Location'], '/?proto=1')
        self.assertEqual(self.client.get('/v2/s/AbC1234').headers['Location'], '/s/AbC1234')

    def test_phones_still_go_to_mobile(self):
        r = self.client.get('/', headers={'User-Agent': 'iPhone Mobile Safari'})
        self.assertEqual(r.headers['Location'], '/m/')

    def test_mobile_opens_with_an_aircraft_without_a_battery(self):
        # hybrids that never charge carry no battery_kwh in the catalog; the aircraft list used to 500 on them
        planes = [{'id': 'hyb', 'name': 'Hybrid'}, {'id': 'b', 'name': 'Beta', 'battery_kwh': 225}]
        with mock.patch.object(cns_app.simulator, 'planes', planes), mock.patch.object(cns_app.simulator, 'maybe_reload_planes'):
            r = self.client.get('/m/')
        html = r.get_data(as_text=True)
        self.assertEqual(r.status_code, 200)
        self.assertIn('>Hybrid — no battery</option>', html)
        self.assertIn('>Beta — 225 kWh</option>', html)

    def test_classic_shell_is_not_served(self):
        self.assertEqual(self.client.get('/classic').status_code, 404)

    def test_v2_is_gated_like_index(self):
        cns_app.AUTH_ENABLED = True
        r = self.client.get('/v2')
        self.assertEqual(r.status_code, 302)
        self.assertIn('/login', r.headers['Location'])
