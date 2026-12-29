"""
The public aircraft catalogue: what /catalog shows, and above all what it does not.
In-process Flask client on made-up aircraft; no network, nothing read from data/.
Auth env is set BEFORE importing app, like tests/test_auth.py.
"""
import io
import json
import os
import re
import tempfile
import threading
import time
import unittest
from html.parser import HTMLParser
from unittest import mock

os.environ.setdefault('CNS_APP_PASSWORD', 'test-secret-pw')
os.environ.setdefault('CNS_SECRET_KEY', 'unit-test-fixed-key')
os.environ.setdefault('CNS_INSECURE_COOKIES', '1')

from PIL import Image  # noqa: E402

from tests import _helpers  # noqa: E402,F401  (pins the fixture catalog)
import app as cns_app  # noqa: E402
import catalog_page  # noqa: E402


def row(**kw):
    """A complete catalog row, as notion_sync.py writes it."""
    r = {'id': 'glider', 'aircraft_id': 'glider', 'name': 'Glider', 'oem': 'Maker', 'type': 'CTOL', 'status': 'in development',
         'certification_year': 2030, 'propulsion': 'electric', 'country': 'NL, DE', 'profile_label': '9 seats', 'seats': 9,
         'load_kg': 900, 'mtow_kg': 5670, 'range_km': 400, 'range_incl_reserves': True, 'regime': 'IFR+reserves',
         'speed_kmh': 400, 'battery_kwh': 600, 'max_charge_kw': 800, 'runway_req': {'paved': 1000, 'grass': 1250},
         'confidence': 'manufacturer-stated'}
    r.update(kw)
    return {k: v for k, v in r.items() if v is not None}


def profiles(*rows):
    return catalog_page.build(list(rows))['fleet'][0]['profiles']


def spec(profile):
    return {line['name']: (line['value'], line['more']) for _, lines in profile['spec'] for line in lines}


class BuildTest(unittest.TestCase):
    def test_a_complete_aircraft(self):
        a = catalog_page.build([row()])['fleet'][0]
        p = a['profiles'][0]
        self.assertEqual((a['maker'], a['name'], a['status'], a['stage'], a['power']), ('Maker', 'Glider', 'In development', 2, 'Electric'))
        self.assertEqual((p['range_text'], p['range_alt'], p['speed_text'], p['speed_alt']), ('400 km', '216 NM', '400 km/h', '216 kt'))
        self.assertEqual((p['battery_text'], p['power_text'], p['seats_text']), ('600 kWh', '800 kW', '9'))
        s = spec(p)
        self.assertEqual(s['Reserves'][0], 'Included in the range')
        self.assertEqual(s['Payload'][0], '900 kg')
        self.assertEqual(s['Take-off weight'][0], '5,670 kg')
        self.assertEqual(s['Certification'], ('2030', 'planned'))
        self.assertEqual(s['Country'][0], 'Netherlands, Germany')
        self.assertEqual(s['Runway needed'][0].replace('\u00a0', ' '), '1,000 m paved, 1,250 m grass')
        self.assertEqual(s['Flight rules'][0], 'Instrument flight (IFR)')
        self.assertEqual(p['sure'], 'Stated by the manufacturer')

    def test_charge_time_and_energy_are_computed_as_the_page_says(self):
        s = spec(profiles(row())[0])
        self.assertEqual(s['Charge time'], ('About 27 min', 'from 20 to 80%'))      # 60% of 600 kWh at 800 kW
        self.assertEqual(s['Energy per 100 km'][0], 'About 150 kWh')                # 600 kWh over 400 km
        self.assertEqual(s['Per seat, per 100 km'][0], 'About 16.7 kWh')
        self.assertEqual(spec(profiles(row(battery_kwh=14000, range_km=750))[0])['Energy per 100 km'][0], 'About 1,870 kWh')
        self.assertEqual(spec(profiles(row(battery_kwh=200, max_charge_kw=80))[0])['Charge time'][0], 'About 1 h 30 min')

    def test_a_hybrid_gets_no_battery_only_energy_figure(self):
        s = spec(profiles(row(propulsion='hybrid'))[0])
        self.assertNotIn('Energy per 100 km', s)
        self.assertIn('Charge time', s)

    def test_missing_values_are_not_published_never_zero(self):
        p = profiles({'id': 'x', 'name': 'X', 'range_km': 0, 'speed_kmh': float('nan'), 'seats': None, 'runway_req': {'paved': None}})[0]
        for k in ('range_text', 'speed_text', 'battery_text', 'power_text', 'seats_text'):
            self.assertEqual(p[k], 'Not published', k)
        s = spec(p)
        for name in ('Range', 'Reserves', 'Cruise speed', 'Flight rules', 'Payload', 'Take-off weight', 'Certification', 'Country', 'Propulsion', 'Type'):
            self.assertEqual(s[name], ('Not published', ''), name)
        self.assertNotIn('Charge time', s)
        self.assertNotIn('Energy per 100 km', s)
        self.assertEqual(s['Runway needed'][0], 'Paved, length not published')
        self.assertEqual(p['sure'], 'Not rated yet')
        self.assertFalse(re.search(r'(^|\s)0\b', ' '.join(v for v, _ in s.values())))

    def test_rows_of_one_airframe_are_one_aircraft_with_profiles(self):
        d = catalog_page.build([
            row(id='m4', aircraft_id='m', name='Microliner — 4 seats', profile_label='4 seats', seats=4, range_km=550),
            row(id='solo', aircraft_id='solo', name='Maker Solo', seats=2, profile_label='Standard'),
            row(id='m9', aircraft_id='m', name='Microliner — 9 seats', profile_label='9 seats'),
        ])
        self.assertEqual([a['key'] for a in d['fleet']], ['m', 'solo'])      # most seats first
        m, solo = d['fleet']
        self.assertEqual((m['name'], solo['name']), ('Microliner', 'Solo'))      # no profile, no maker in the name
        self.assertEqual([(p['key'], p['label']) for p in m['profiles']], [('4-seats', '4 seats'), ('9-seats', '9 seats')])
        self.assertEqual(m['lead'], '9-seats')
        self.assertEqual(d['scale'], {'range': 600, 'seats': 10})
        self.assertEqual(m['profiles'][0]['range_pct'], round(550 / 600 * 100, 2))

    def test_the_same_cabin_flown_electric_and_hybrid_is_told_apart(self):
        ps = profiles(row(id='a', profile_label='30 pax'), row(id='b', profile_label='30 pax', propulsion='hybrid'),
                      row(id='c', profile_label='25 pax', propulsion='hybrid'))
        self.assertEqual([p['label'] for p in ps], ['30 seats, electric', '30 seats, hybrid', '25 seats, hybrid'])
        self.assertEqual(len({p['key'] for p in ps}), 3)
        twins = profiles(row(id='a'), row(id='b'))
        self.assertEqual([p['key'] for p in twins], ['9-seats', '9-seats-2'])

    def test_placeholder_seats_of_cargo_and_empty_flights_are_not_shown(self):
        cargo = profiles(row(seats=1, profile_label='Cargo (uncrewed)'))[0]
        self.assertEqual((cargo['seats_text'], cargo['seats']), ('Cargo only', None))
        self.assertNotIn('Per seat, per 100 km', spec(cargo))
        full, empty = profiles(row(id='f', profile_label='Full (9 pax)'), row(id='e', profile_label='Empty (0 pax)', seats=1, load_kg=0, range_km=2000))
        self.assertEqual((empty['label'], empty['seats_text'], spec(empty)['Payload'][0]), ('Empty flight', 'No passengers', 'None, empty flight'))
        a = catalog_page.build([row(id='e', profile_label='Empty (0 pax)', range_km=2000), row(id='f')])['fleet'][0]
        self.assertEqual(a['lead'], '9-seats')      # an empty flight never leads

    def test_a_battery_we_estimated_is_not_put_in_the_makers_mouth(self):
        for note in ('Range as published. We estimated the battery.', 'Data sheet (battery 100 kWh estimated)',
                     'Battery: engineering assumption', 'Battery approx. 22.5 kWh, estimated'):
            p = profiles(row(source=note))[0]
            self.assertEqual((p['battery_alt'], p['sure']), ('our estimate', 'Stated by the manufacturer, except the battery, which is our estimate'), note)
        p = profiles(row(source='Battery from the brochure. Payload not published.', load_kg=None))[0]
        self.assertEqual((p['battery_alt'], p['sure']), ('', 'Stated by the manufacturer'))

    def test_a_runway_we_assumed_is_not_put_in_the_makers_mouth(self):
        p = profiles(row(source='Battery from the brochure. Runway length assumed by us.'))[0]
        self.assertEqual(spec(p)['Runway needed'][1], 'our estimate')
        self.assertEqual((p['battery_alt'], p['sure']), ('', 'Stated by the manufacturer, except the runway, which is our estimate'))
        p = profiles(row(source='Runway: our assumption. Battery: our estimate.'))[0]
        self.assertEqual((spec(p)['Runway needed'][1], spec(p)['Battery'][1]), ('our estimate', 'our estimate'))
        self.assertEqual(p['sure'], 'Stated by the manufacturer, except the battery and the runway, which are our estimates')

    def test_every_figure_the_note_calls_ours_is_marked(self):
        # (note, line in the detail view, what stands beside the figure)
        for note, line, more in (
                ('Range derived by us', 'Range', '216 NM, our estimate'),
                ('User-provided values for battery and range', 'Range', '216 NM, our estimate'),
                ('User-provided values for battery and range', 'Battery', 'our estimate'),
                ('Cruise speed is assumed', 'Cruise speed', '216 kt, our estimate'),
                ('Endurance calculated from the battery', 'Longest flight', 'our estimate'),
                ('Charging power entered as 1.3 C', 'Charging power', 'the most it accepts, our estimate'),
                ('Seats: placeholder', 'Seats', 'our estimate'),
                ('Payload 900 kg is a guess', 'Payload', 'our estimate'),
                ('MTOW estimated from drawings', 'Take-off weight', 'maximum, our estimate'),
                ('Estimated certification year 2030', 'Certification', 'planned, our estimate')):
            p = profiles(row(source='From the brochure. ' + note, max_flight_duration_min=60))[0]
            self.assertEqual(spec(p)[line][1], more, note)
            self.assertIn('our estimate', p['sure'], note)
        p = profiles(row(source='Range derived. Battery assumed. Runway assumed.'))[0]
        self.assertEqual(p['sure'], 'Stated by the manufacturer, except the range, the battery and the runway, which are our estimates')
        self.assertEqual(p['card'], 'Range 400 km (our estimate), battery 600 kWh (our estimate), charging power 800 kW.')
        self.assertEqual(profiles(row(source='Battery assumed.', confidence='estimated'))[0]['sure'], 'Estimated')

    def test_a_figure_from_the_maker_is_not_marked(self):
        for note in ('Range from a user-provided PDF of the brochure.', 'Range as published, entered excl. reserves.',
                     'Nine passengers and a pilot. Payload from the 2024 sheet.', 'Range and runway from the data sheet; cabin layout assumed'):
            p = profiles(row(source=note))[0]
            self.assertEqual(p['sure'], 'Stated by the manufacturer', note)
            self.assertNotIn('our estimate', str(p['spec']), note)

    def test_reserves_are_only_included_when_the_catalog_says_so(self):
        for flag, words in ((True, 'Included in the range'), (None, 'Not stated'), (False, 'Not stated')):      # the sync leaves an empty box out
            p = profiles(row(range_incl_reserves=flag))[0]
            self.assertEqual(spec(p)['Reserves'], (words, ''), flag)

    def test_our_planning_rule_is_not_the_makers_statement(self):
        self.assertEqual(spec(profiles(row())[0])['Flight rules'], ('Instrument flight (IFR)', 'as we plan it'))

    def test_confidence_status_and_type_in_plain_words(self):
        self.assertEqual(profiles(row(confidence='estimated'))[0]['sure'], 'Estimated')
        self.assertEqual(profiles(row(confidence='certified'))[0]['sure'], 'Certified')
        self.assertEqual(profiles(row(confidence='see page 4 of the memo'))[0]['sure'], 'Not rated yet')
        d = catalog_page.build([row(status='certified', type='eVTOL', certification_year=2024), row(id='b', aircraft_id='b', status='grounded', type='WIG')])
        self.assertEqual([(a['status'], a['stage'], a['type']) for a in d['fleet']],
                         [('Certified', 5, 'Vertical take-off (eVTOL)'), ('Grounded', 0, 'WIG')])
        self.assertEqual(spec(d['fleet'][0]['profiles'][0])['Certification'], ('2024', ''))
        self.assertEqual(d['filters']['type'], [('evtol', 'Vertical take-off (eVTOL)'), ('wig', 'WIG')])

    def test_runway_in_words(self):
        for req, kind, words in [
            ({s: 46 for s in catalog_page.SURFACES}, 'STOL', '46 m, any surface'),
            ({s: 0 for s in catalog_page.SURFACES}, 'STOL', 'None, takes off and lands vertically'),
            (None, 'eVTOL', 'None, takes off and lands vertically'),
            ({'paved': 281, 'grass': 281}, 'CTOL', '281 m, paved or grass'),
            ({'paved': 1100}, 'CTOL', '1,100 m, paved'),
            ({'<b>': 1}, 'CTOL', 'Not published'),
        ]:
            with self.subTest(words):
                self.assertEqual(spec(profiles(row(runway_req=req, type=kind))[0])['Runway needed'][0], words)

    def test_chargers_at_once(self):
        self.assertEqual(spec(profiles(row(simultaneous_charging={'enabled': True, 'max': 4}))[0])['Charges on'][0], 'Up to 4 chargers at once')
        self.assertNotIn('Charges on', spec(profiles(row())[0]))      # the sync only writes two or more, so one is not known
        self.assertNotIn('Charges on', spec(profiles(row(battery_kwh=None, propulsion='hybrid'))[0]))


class PageTestCase(unittest.TestCase):
    def setUp(self):
        cns_app.app.config['TESTING'] = True
        self.client = cns_app.app.test_client()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        for p in (mock.patch.object(cns_app, 'AUTH_ENABLED', True), mock.patch.object(cns_app, 'DATA_DIR', self.tmp.name),
                  mock.patch.object(cns_app.simulator, 'planes', cns_app.simulator.planes)):
            p.start()
            self.addCleanup(p.stop)

    def show(self, *rows):
        cns_app.simulator.planes = list(rows)
        return self.html('/catalog')

    def html(self, url):
        r = self.client.get(url)
        self.assertEqual(r.status_code, 200)
        return r.get_data(as_text=True)


class PublicTest(PageTestCase):
    def test_the_catalogue_needs_no_login_and_the_rest_still_does(self):
        self.assertEqual(self.client.get('/catalog').status_code, 200)
        self.assertEqual(self.client.get('/catalog/').status_code, 200)      # how many people and site editors write it
        for url in ('/', '/m/', '/s/AbC1234', '/v2'):
            r = self.client.get(url)
            self.assertEqual(r.status_code, 302, url)
            self.assertIn('/login', r.headers['Location'])
        for url in ('/api/airports', '/api/airports/world', '/api/airport-chargers', '/api/custom/chargers', '/api/airport-photo/EHAM'):
            self.assertEqual(self.client.get(url).status_code, 401, url)
        for url in ('/api/simulate', '/api/share', '/api/report.pdf', '/api/report.xlsx', '/api/custom/chargers'):
            self.assertEqual(self.client.post(url, json={}).status_code, 401, url)
        self.assertEqual(self.client.get('/catalog/anything').status_code, 302)      # nothing else hides under the name

    def test_no_cookie_and_no_redirect_for_a_phone(self):
        r = self.client.get('/catalog', headers={'User-Agent': 'iPhone Mobile Safari'})
        self.assertEqual(r.status_code, 200)
        self.assertNotIn('Set-Cookie', r.headers)
        self.assertIn('Content-Security-Policy', r.headers)

    def test_no_working_notes_and_nothing_outside_the_whitelist(self):
        secret = {k: f'INTERNAL {k}' for k in ('source', 'default_charger_id', 'svg', 'page_id', 'notes', 'price')}
        html = self.show(row(image='INTERNAL-image.png', image_url='/plane-images/INTERNAL-photo.png', training_range_km=98765, **secret))
        self.assertIn('Glider', html)
        for word in ('INTERNAL', 'default_charger_id', '98765', 'manufacturer-stated', 'plane-images/INTERNAL'):
            self.assertNotIn(word, html)
        self.assertNotIn('source', html.lower())

    def test_nothing_of_the_real_notes_in_any_page_of_the_fixture_catalog(self):
        noted = [dict(p, source=f'Working note {i}: seats are a placeholder') for i, p in enumerate(cns_app.simulator.planes)]
        html = self.show(*noted) + ''.join(self.html('/catalog?aircraft=' + a) for a in {p['aircraft_id'] for p in noted})
        self.assertNotIn('Working note', html)
        self.assertNotIn('placeholder', html)

    def test_only_whitelisted_fields_are_read(self):
        class Watched(dict):
            read = set()

            def get(self, k, d=None):
                self.read.add(k)
                return super().get(k, d)
        catalog_page.build([Watched(row(source='x'))])
        self.assertLessEqual(Watched.read, set(catalog_page.PUBLIC_FIELDS) | {'source'})      # source: a yes/no only
        self.assertNotIn('source', catalog_page.PUBLIC_FIELDS)

    def test_catalog_text_is_escaped(self):
        bad = '"><script>alert(1)</script>'
        html = self.show(row(name='A' + bad, oem='B' + bad, status='C' + bad, type='D' + bad, country='E' + bad, propulsion='F' + bad,
                             regime='G' + bad, profile_label='H' + bad, aircraft_id='I' + bad),
                         row(id='two', aircraft_id='I' + bad, profile_label='J' + bad))
        self.assertNotIn('<script>alert', html)
        self.assertIn('&lt;script&gt;', html)

        class Tags(HTMLParser):      # and nothing broke out of an attribute: the page still has only its own script
            inline = 0

            def handle_starttag(self, tag, attrs):
                self.inline += tag == 'script' and 'src' not in dict(attrs)
        tags = Tags()
        tags.feed(html)
        self.assertEqual(tags.inline, 0)

    def test_links_onward(self):
        html = self.html('/catalog')
        self.assertIn('href="/">Open the simulator</a>', html)
        self.assertIn('href="https://nrg2fly.com"', html)
        self.assertNotIn('method="post"', html.lower())
        self.assertIn('href="/catalog"', self.html('/login'))
        with mock.patch.object(cns_app, 'AUTH_ENABLED', False):
            self.assertIn('href="/catalog"', self.html('/'))


class RenderTest(PageTestCase):
    def test_complete_without_javascript(self):
        html = self.show(row(), row(id='b', aircraft_id='b', name='Other', oem='Else', range_km=120, propulsion='hybrid', battery_kwh=None, max_charge_kw=None))
        self.assertEqual(html.count('<article '), 2)
        for text in ('Glider', '400 km', '216 NM', '600 kWh', '800 kW', '400 km/h', 'In development', 'About 27 min', 'Not published'):
            self.assertIn(text, html)

    def test_a_range_says_on_the_card_whether_reserves_are_in_it(self):
        html = self.show(row(), row(id='b', aircraft_id='b', name='Other', range_incl_reserves=None), row(id='c', aircraft_id='c', name='Third', range_km=None))
        cards = {a: re.search(rf'id="ac-{a}".*?<dt>Range</dt><dd>(.*?)<span class="track">', html, re.S).group(1) for a in ('glider', 'b', 'c')}
        self.assertIn('<span class="alt note">incl. reserves</span>', cards['glider'])
        self.assertIn('<span class="alt note">reserves not stated</span>', cards['b'])
        self.assertNotIn('reserves', cards['c'])      # no range, nothing to say about it
        self.assertIn('<span class="alt note">incl. reserves, our estimate</span>', self.show(row(source='Range derived by us')))
        self.assertIn('Some ranges include reserves and some do not say, so compare them with care.', html)

    def test_empty_catalog(self):
        html = self.show()
        self.assertIn('The catalogue is empty at the moment', html)
        self.assertNotIn('<article', html)
        self.assertNotIn('<select', html)

    def test_share_card(self):
        html = self.html('/catalog')
        self.assertIn('<link rel="canonical" href="https://cns.nrg2fly.nl/catalog">', html)
        self.assertIn('property="og:image" content="https://cns.nrg2fly.nl/pics/og_card.png"', html)
        html = self.html('/catalog?aircraft=beta_alia&type=ctol')
        self.assertIn('<title>Beta Alia CX300, electric aircraft catalogue | NRG2FLY</title>', html)
        self.assertIn('content="https://cns.nrg2fly.nl/plane-images/card/beta_alia-1200.jpg?v=', html)
        self.assertIn('og:url" content="https://cns.nrg2fly.nl/catalog?aircraft=beta_alia"', html)
        self.assertIn('<link rel="canonical" href="https://cns.nrg2fly.nl/catalog">', html)      # one page for search engines

    def test_head(self):
        got, head = self.client.get('/catalog'), self.client.head('/catalog')
        self.assertEqual((head.status_code, head.data), (200, b''))
        self.assertEqual(head.headers['Content-Length'], got.headers['Content-Length'])

    def test_kept_until_the_catalog_changes(self):
        with mock.patch.object(cns_app, 'render_template', wraps=cns_app.render_template) as rendered:
            self.show(row())
            first = self.client.get('/catalog')
            self.client.get('/catalog?aircraft=nonsense-1')
            self.client.get('/catalog?aircraft=nonsense-2&x=1')
            self.assertEqual(rendered.call_count, 1)      # an unknown aircraft is the plain page, not a new one
            self.assertEqual(self.client.get('/catalog', headers={'If-None-Match': first.headers['ETag']}).status_code, 304)
            self.assertIn('Renamed', self.show(row(name='Renamed')))
            self.assertEqual(rendered.call_count, 2)
            self.assertEqual(self.client.get('/catalog', headers={'If-None-Match': first.headers['ETag']}).status_code, 200)

    def test_gzip(self):
        import gzip
        r = self.client.get('/catalog', headers={'Accept-Encoding': 'gzip'})
        self.assertEqual((r.headers['Content-Encoding'], r.headers['Vary']), ('gzip', 'Accept-Encoding'))
        self.assertEqual(gzip.decompress(r.data), self.client.get('/catalog').data)


class PhotoTest(PageTestCase):
    def upload(self, name, data):
        d = os.path.join(self.tmp.name, 'plane_images')
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, name), 'wb') as f:
            f.write(data)
        cns_app.simulator.planes = [row(image_url='/plane-images/' + name)]

    def get(self, url):
        r = self.client.get(url, buffered=True)
        r.close()      # a file response keeps its file open until then
        return r

    @staticmethod
    def png(w, h, color=(10, 20, 30, 0)):
        b = io.BytesIO()
        Image.new('RGBA', (w, h), color).save(b, 'PNG')
        return b.getvalue()

    def test_small_versions(self):
        self.upload('glider__Screenshot 1.png', self.png(2000, 1000))
        for width in (480, 960):
            r = self.get(f'/plane-images/card/glider-{width}.webp')
            self.assertEqual((r.status_code, r.mimetype), (200, 'image/webp'))
            im = Image.open(io.BytesIO(r.data))
            self.assertEqual(im.size, (width, width // 2))
            self.assertGreater(min(im.convert('RGB').getpixel((5, 5))), 220)      # see-through parts turn light, not black
            self.assertNotIn('Screenshot', str(r.headers))
        card = Image.open(io.BytesIO(self.get('/plane-images/card/glider-1200.jpg').data))
        self.assertEqual(card.size, (1200, 630))

    def test_made_once_and_replaced_with_the_photo(self):
        self.upload('a.png', self.png(1000, 600))
        with mock.patch.object(Image, 'open', wraps=Image.open) as opened:
            self.get('/plane-images/card/glider-480.webp')
            n = opened.call_count
            self.get('/plane-images/card/glider-480.webp')
            self.assertEqual(opened.call_count, n)
        self.upload('b.png', self.png(500, 500))
        self.assertEqual(Image.open(io.BytesIO(self.get('/plane-images/card/glider-480.webp').data)).size, (480, 480))
        self.assertEqual(len(os.listdir(os.path.join(self.tmp.name, 'plane_images_small'))), 1)

    @staticmethod
    def jpeg(w, h, turn=None):
        b, exif = io.BytesIO(), Image.Exif()
        if turn:
            exif[274] = turn
        Image.new('RGB', (w, h), (200, 210, 220)).save(b, 'JPEG', exif=exif)
        return b.getvalue()

    def test_visitors_who_come_together_have_each_version_made_once_and_one_at_a_time(self):
        self.upload('a.png', self.png(1000, 600))
        src, small = os.path.join(self.tmp.name, 'plane_images', 'a.png'), os.path.join(self.tmp.name, 'small')
        real, made, busy, most, count = Image.open, [], [0], [0], threading.Lock()

        def slow(path, *a, **kw):
            with count:
                made.append(path)
                busy[0] += 1
                most[0] = max(most[0], busy[0])
            time.sleep(.02)
            with count:
                busy[0] -= 1
            return real(path, *a, **kw)
        with mock.patch.object(Image, 'open', side_effect=slow):
            got = []
            crowd = [threading.Thread(target=lambda w=w: got.append(catalog_page.small_photo(src, small, 'glider', w, 'webp'))) for w in (480, 960) * 4]
            for t in crowd:
                t.start()
            for t in crowd:
                t.join()
        self.assertEqual((len(got), None in got, len(set(got))), (8, False, 2))
        self.assertEqual((len(made), most[0]), (2, 1))

    def test_a_large_photo_is_not_decoded_in_full(self):
        self.upload('a.jpg', self.jpeg(6000, 4000))
        sizes, real = [], Image.Image.convert

        def seen(im, *a, **kw):
            sizes.append(im.size)
            return real(im, *a, **kw)
        for url, size in (('480.webp', (480, 320)), ('960.webp', (960, 640)), ('1200.jpg', (1200, 630))):
            sizes.clear()
            with mock.patch.object(Image.Image, 'convert', autospec=True, side_effect=seen):
                r = self.get('/plane-images/card/glider-' + url)
            self.assertEqual(Image.open(io.BytesIO(r.data)).size, size)
            self.assertLessEqual(max(sizes), (3000, 2000), url)

    def test_a_phone_photo_stands_upright(self):
        for turn, size in ((6, (300, 400)), (3, (400, 300)), (None, (400, 300))):
            self.upload('a.jpg', self.jpeg(400, 300, turn))
            self.assertEqual(Image.open(io.BytesIO(self.get('/plane-images/card/glider-480.webp').data)).size, size, turn)
            self.assertIn('width="{}" height="{}"'.format(*size), self.html('/catalog'), turn)
        self.upload('a.jpg', self.jpeg(4000, 3000, 6))
        self.assertEqual(Image.open(io.BytesIO(self.get('/plane-images/card/glider-1200.jpg').data)).size, (1200, 630))

    def test_the_answer_with_a_session_cookie_is_not_for_shared_caches(self):
        self.upload('a.png', self.png(1000, 600))
        with self.client.session_transaction() as s:
            s['authed'] = s.permanent = True
        r = self.get('/plane-images/card/glider-480.webp')
        self.assertIn('session=', r.headers.get('Set-Cookie', ''))
        self.assertEqual(r.headers['Cache-Control'], 'private, max-age=2592000')      # still 30 days in the visitor's own browser

    def test_never_enlarged(self):
        self.upload('a.png', self.png(300, 200))
        self.assertEqual(Image.open(io.BytesIO(self.get('/plane-images/card/glider-960.webp').data)).size, (300, 200))

    def test_only_these_sizes_and_only_catalog_aircraft(self):
        self.upload('a.png', self.png(30, 20))
        for url in ('glider-481.webp', 'glider-1200.webp', 'glider-480.jpg', 'other-480.webp', '../a-480.webp', 'glider-480.png'):
            self.assertEqual(self.get('/plane-images/card/' + url).status_code, 404, url)
        os.remove(os.path.join(self.tmp.name, 'plane_images', 'a.png'))      # taken away by a sync a moment ago
        self.assertEqual(self.get('/plane-images/card/glider-480.webp').status_code, 404)

    def test_the_original_when_no_small_version_can_be_made(self):
        self.upload('a.svg', b'<svg xmlns="http://www.w3.org/2000/svg"/>')
        r = self.get('/plane-images/card/glider-480.webp')
        self.assertEqual((r.status_code, r.mimetype, r.data[:4]), (200, 'image/svg+xml', b'<svg'))
        self.upload('b.png', self.png(600, 400))
        with mock.patch('tempfile.mkstemp', side_effect=OSError('read-only')):      # a full or read-only disk
            self.assertEqual(self.get('/plane-images/card/glider-480.webp').mimetype, 'image/png')
        self.assertEqual([f for f in os.listdir(os.path.join(self.tmp.name, 'plane_images_small')) if f.endswith('.tmp')], [])

    def test_photo_lookup(self):
        base = _helpers.REPO_ROOT
        self.assertIsNone(catalog_page.photo_file(row(image='../app.py'), base, self.tmp.name))
        self.assertIsNone(catalog_page.photo_file(row(image_url='/plane-images/../../app.py'), base, self.tmp.name))
        self.assertIsNone(catalog_page.photo_file(row(), base, self.tmp.name))
        gone = catalog_page.photo_file(row(image_url='/plane-images/gone.png', image='beta.png'), base, self.tmp.name)
        self.assertTrue(gone.endswith(os.path.join('pics', 'beta.png')))      # the uploaded photo wins, when it is there
        self.assertIn('No photo', self.show(row()))


if __name__ == '__main__':
    unittest.main()
