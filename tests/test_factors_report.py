"""Wind, the winter day and the practice margin in the PDF and the workbook: when one is on it changed the numbers, so
both name it; when all are off both read as before. In-process, no WeasyPrint layout and no network."""
import io
import os
import sys
import types
import unittest
from unittest import mock

os.environ.setdefault('CNS_APP_PASSWORD', 'test-secret-pw')
os.environ.setdefault('CNS_SECRET_KEY', 'unit-test-fixed-key')
os.environ.setdefault('CNS_INSECURE_COOKIES', '1')
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import openpyxl

import app as cns_app
import report
from spreadsheet import generate_xlsx

SETTINGS = {'landingReserve': '20 % SoC (conventional)', 'chargeTarget': 0.8, 'gridDemandFactor': 1}
FACTORS = {'wind': {'fromDeg': 270, 'kt': 20}, 'winter': {'chargeSlower': 0.5, 'capacityLoss': 0.1},
           'practiceMargin': {'pct': 0.15, 'legMin': 10}}
TEXT = {'wind': '20 kt from 270° true, the whole plan',
        'winter': 'Charging takes 50 % longer · 10 % of the battery not available',
        'practiceMargin': '15 % more energy and 10 min more per leg'}
COLUMNS = {'Wind from (deg true)': 270, 'Wind speed (kt)': 20, 'Winter: charging longer': 0.5,
           'Winter: battery not available': 0.1, 'Practice margin: energy': 0.15, 'Practice margin (min/leg)': 10}


def payload(factors=None, text=None):
    p = {'chargeRate': 0.6, 'modelSettings': dict(SETTINGS, **(text or {})),
         'airports': [{'ident': 'EHLE', 'name': 'Lelystad', 'peakKw': 320, 'dailyKwh': 100, 'chargers': [], 'contribs': []}]}
    if factors is not None:
        p['modelFactors'] = factors
    return p


class TestPdf(unittest.TestCase):
    def html(self, p):
        """The report's HTML as it goes to the PDF renderer."""
        seen = []

        class FakeHTML:
            def __init__(self, string, base_url=None):
                seen.append(string)

            def write_pdf(self):
                return b'%PDF'
        with cns_app.app.app_context(), mock.patch.dict(sys.modules, {'weasyprint': types.SimpleNamespace(HTML=FakeHTML)}), \
                mock.patch.object(report, '_network_map_png', return_value=None), \
                mock.patch.object(report, '_airport_photo', return_value={}), \
                mock.patch.object(report, '_append_onepager', side_effect=lambda b: b):
            report.generate_pdf(p, css_url='/static/report.css', request_root='http://localhost/')
        return ' '.join(seen[0].split())

    def test_factors_are_listed_under_simulation_settings(self):
        html = self.html(payload(FACTORS, TEXT))
        for label, text in (('Wind', TEXT['wind']), ('Winter day', TEXT['winter']), ('Practice margin (from measured flights)', TEXT['practiceMargin'])):
            self.assertIn(f'<th>{label}</th> <td>{text}</td>', html)
        self.assertIn('only includes the wind, a winter day and a practice margin (see Simulation settings)', html)

    def test_all_off_reads_as_before(self):
        for factors in (None, {}, 'x', {'wind': None}):
            html = self.html(payload(factors))
            self.assertIn('none modelled here. A strategic', html)
            for label in ('Winter day', 'Practice margin', '<th>Wind</th>'):
                self.assertNotIn(label, html)


class TestWorkbook(unittest.TestCase):
    def settings(self, p):
        """tblSettings as a reader sees it: header -> value, found by table name."""
        ws = openpyxl.load_workbook(io.BytesIO(generate_xlsx(p)))['Data']
        c0, r0, c1, r1 = openpyxl.utils.range_boundaries(ws.tables['tblSettings'].ref)
        self.assertEqual(r1, r0 + 1, 'still a single-row table')
        return [(ws.cell(row=r0, column=c).value, ws.cell(row=r1, column=c).value) for c in range(c0, c1 + 1)]

    def test_columns_are_added_at_the_right_only_when_on(self):
        base, full = self.settings(payload()), self.settings(payload(FACTORS))
        self.assertEqual(base[-1][0], 'Operating days / year')
        self.assertEqual(full[:len(base)], base, 'the existing columns keep their place and value')
        self.assertEqual(dict(full[len(base):]), COLUMNS)
        self.assertEqual([h for h, _ in self.settings(payload({'winter': FACTORS['winter']}))[len(base):]],
                         ['Winter: charging longer', 'Winter: battery not available'])

    def test_hostile_factors_do_not_break_or_reach_the_sheet(self):
        for factors in ('x', [], {'wind': 'x'}, {'evil': {'a': '=1+1'}}):
            self.assertEqual(self.settings(payload(factors)), self.settings(payload()))
        row = dict(self.settings(payload({'wind': {'fromDeg': '=1+1', 'kt': 20}})))
        self.assertIsNone(row['Wind from (deg true)'])


if __name__ == '__main__':
    unittest.main()
