"""Expected traffic (visits) in the PDF and the workbook: called a visit, never a training flight, and a plan
without visits keeps its text and its columns. The PDF template is rendered with a stand-in for WeasyPrint, so
nothing is typeset and nothing is fetched."""
import copy
import io
import os
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import openpyxl

import report
from app import app
from spreadsheet import generate_xlsx
from tests.test_spreadsheet import PAYLOAD


def _visit(plane, n, km, kwh, **extra):
    return {'planeName': plane, 'tripType': 'visit', 'role': 'visit', 'other': '', 'flownKm': km, 'spread': 'even',
            'freqN': n, 'freqUnit': 'day', 'flightsPerDay': n, 'energyPerFlight': kwh, 'chargeMin': 40, **extra}


def _payload(contribs, **totals):
    return {
        'focusIdent': 'EHLE', 'focusAirport': 'Lelystad Airport',
        'totals': {'airportCount': 1, 'flightCount': 0, 'planeCount': 2, 'totalDailyKwh': 500, 'peakKw': 320, **totals},
        'airports': [{'ident': 'EHLE', 'name': 'Lelystad Airport', 'lat': 52.46, 'lon': 5.52, 'dailyKwh': 500, 'peakKw': 320, 'latestEnd': 1200,
                      'chargers': [{'name': 'DC 320', 'power_kw': 320, 'count': 1}], 'contribs': contribs,
                      'rotations': [{'route': 'Visit, 230 km flown in', 'planeName': 'Alia <b>', 'role': 'visit',
                                     'instances': [{'start': 390, 'phases': [{'kind': 'fly', 'start': 0, 'dur': 60, 'label': ''}, {'kind': 'charge', 'start': 60, 'dur': 40, 'label': ''}]}]}]}],
        'routes': [{'waypoints': [[52.46, 5.52]], 'retour': False}],
    }


def _html(payload):
    seen = {}

    class HTML:
        def __init__(self, string, base_url=None):
            seen['html'] = string

        def write_pdf(self):
            return b'%PDF-'

    with mock.patch.dict(sys.modules, {'weasyprint': types.SimpleNamespace(HTML=HTML)}), \
            mock.patch.object(report, '_network_map_png', return_value=b''), mock.patch.object(report, '_airport_photo', return_value={}), \
            mock.patch.object(report, '_append_onepager', side_effect=lambda b: b), app.test_request_context('/'):
        report.generate_pdf(copy.deepcopy(payload), css_url='/static/report.css', request_root='http://localhost/')
    return ' '.join(seen['html'].split())


class TestVisitsPdf(unittest.TestCase):
    def test_visits_are_named_and_counted_apart_from_routes(self):
        html = _html(_payload([_visit('Alia CX300', 3, 230, 118.4), _visit('Velis <script>', 10, 40, 11)], visitsPerDay=13))
        self.assertIn('from an expected 13 visits a day, with 2 aircraft types', html)
        self.assertIn('Expected traffic without routes', html)
        self.assertIn('<div class="kpi-value">13</div> <div class="kpi-label">Visits / day</div>', html)
        self.assertNotIn('<div class="kpi-label">Routes</div>', html)
        self.assertIn('<h3>Expected traffic</h3>', html)
        self.assertIn('230 km', html)
        self.assertIn('spread between 08:00 and 20:00', html)
        self.assertNotIn('raining', html)          # neither "training" nor "Training"
        self.assertNotIn('<script>', html)

    def test_visits_beside_routes(self):
        html = _html(_payload([_visit('Alia CX300', 1, 230, 118.4, spread='peaks', flightsPerDay=1)], visitsPerDay=1, flightCount=2))
        self.assertIn('from an expected 1 visit a day and 2 scheduled routes', html)
        self.assertIn('<div class="kpi-label">Routes</div>', html)
        self.assertIn('Half of the landings fall between 08:00 and 10:30', html)

    def test_too_far_is_said(self):
        html = _html(_payload([_visit('Alia CX300', 1, 480, 0, tooFar=True)], visitsPerDay=0))
        self.assertIn('too far on one charge, not counted', html)

    def test_a_plan_without_visits_reads_as_before(self):
        p = _payload([{'planeName': 'Alia', 'tripType': 'one-way', 'role': 'dest', 'other': 'X', 'freqN': 1, 'freqUnit': 'day', 'energyPerFlight': 100}], flightCount=3)
        html = _html(p)
        self.assertIn('across a network of 1 airport, 3 scheduled routes and 2 aircraft types.', html)
        self.assertIn('<div class="kpi-label">Airports</div>', html)
        self.assertNotIn('xpected traffic', html)
        self.assertNotIn('isits', html)

    def test_a_flight_in_the_air_before_the_chart_starts_is_clipped(self):
        svg = report._gantt_svg(_payload([])['airports'][0]['rotations'])
        fly = next(r for r in svg.split('<rect ') if report._PHASE_COLOR['fly'] in r)
        self.assertIn(f'x="{report._GANTT_LBL_W:.1f}"', fly)          # starts at the axis, not in the label column
        self.assertIn('Alia &lt;b&gt;', svg)


class TestPhone(unittest.TestCase):
    def test_the_phone_page_opens_with_an_aircraft_that_has_no_battery(self):
        import app as app_module
        planes = [{'id': 'a', 'name': 'Alia', 'battery_kwh': 225}, {'id': 'h', 'name': 'Hybrid'}, {'id': 'n', 'name': 'None', 'battery_kwh': None}]
        with mock.patch.object(app_module.simulator, 'planes', planes), app.test_request_context('/m/'):
            html = app_module.index_mobile()
        self.assertIn('Alia — 225 kWh', html)
        self.assertIn('Hybrid — no battery', html)


class TestVisitsXlsx(unittest.TestCase):
    def _book(self, visits):
        p = copy.deepcopy(PAYLOAD)
        if visits:
            p['airports'][0]['contribs'].append(_visit('Alia CX300', 3, 230, 118.4))
            p['flightsFull'].append({'id': 'v1', 'planeId': 'beta', 'planeName': 'Alia CX300', 'originIdent': '', 'originName': '', 'destIdent': 'EHLE',
                                     'destName': 'Lelystad', 'destLat': 52.46, 'destLon': 5.52, 'stops': [], 'tripType': 'visit', 'flownKm': 230,
                                     'chargerId': 'dc_320', 'chargerName': 'DC 320', 'freqN': 3, 'freqUnit': 'day'})
        return openpyxl.load_workbook(io.BytesIO(generate_xlsx(p)))

    def test_labels(self):
        ws = self._book(True)['EHLE']
        rows = [[c.value for c in r] for r in ws.iter_rows()]
        self.assertTrue(any(r[0] == 'VISIT, 230 km flown before landing' and r[2] == 'Visit' for r in rows))
        self.assertFalse(any('raining' in str(c) for r in rows for c in r))

    def test_flights_table_gets_one_column_only_with_visits(self):
        def header(wb):
            ws = wb['Data']
            t = ws.tables['tblFlights']
            first = t.ref.split(':')[0]
            return [c.value for c in ws[ws[first].row] if c.value], t.ref, ws
        plain, _, _ = header(self._book(False))
        self.assertEqual(plain[-1], 'Freq unit')
        cols, ref, ws = header(self._book(True))
        self.assertEqual(cols, plain + ['Flown before landing (km)'])
        last = [c.value for c in ws[ws[ref.split(':')[1]].row]]
        self.assertEqual(last[12], 'visit')
        self.assertEqual(last[18], 230)
        self.assertIn(last[3], (None, ''))        # no origin: it is not known


if __name__ == '__main__':
    unittest.main()
