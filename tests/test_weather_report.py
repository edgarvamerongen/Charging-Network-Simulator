"""The forecast of one day in the PDF and the workbook: both name it, and neither counts its figures up to a year; without
it both read as before. In-process, no WeasyPrint layout and no network."""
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
from tests.xlsx_eval import Book

VALID = '29 Dec 2026 14:00 UTC'
WEATHER = {'valid': VALID, 'run': '29 Dec 2026 06:00 UTC', 'source': 'NOAA GFS', 'height': 'by aircraft, above the ground'}
TEXT = f'Forecast for {VALID} (NOAA GFS, run 29 Dec 2026 06:00 UTC) for the whole day.'


def payload(day=False, windows=False, **more):
    airport = {'ident': 'EHLE', 'name': 'Lelystad', 'peakKw': 320, 'dailyKwh': 1000, 'chargers': [],
               'contribs': [{'role': 'home', 'other': 'Frankfurt', 'planeName': 'Alia', 'tripType': 'retour', 'freqN': 2,
                             'freqUnit': 'day', 'energyPerFlight': 500, 'chargeMin': 30}]}
    if windows:
        airport['windows'] = {'applied': True, 'unfinished': 0, 'rows': [
            {'from': 540, 'to': 660, 'kw': None, 'eur': 0.3, 'share': 0.5}, {'from': None, 'to': None, 'kw': None, 'eur': None, 'share': 0.5}]}
    p = {'chargeRate': 0.6, 'totals': {'totalDailyKwh': 1000}, 'modelSettings': {'chargeTarget': 0.8}, 'airports': [airport]}
    if day:
        p.update(dayOnly=True, modelFactors={'weather': WEATHER}, modelSettings={'chargeTarget': 0.8, 'weather': TEXT})
    p.update(more)
    return p


class TestPdf(unittest.TestCase):
    def html(self, p):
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

    def test_one_day_has_no_figure_per_year(self):
        html = self.html(payload(day=True))
        self.assertNotIn('/ year', html)
        self.assertNotIn('days / year', html)
        self.assertIn('Gross charging revenue / day', html)
        self.assertIn('€600', html)            # 1,000 kWh at 0.60, once
        self.assertIn('Gross margin band / day', html)
        self.assertIn(f'modelled in the wind forecast for {VALID}: the figures are those of one day', html)
        self.assertIn(f'<th>Weather</th> <td>{TEXT}</td>', html)
        self.assertIn(f'one day, in the weather of {VALID}', html)
        self.assertIn('only includes the forecast wind of one day (see Simulation settings)', html)

    def test_without_it_the_year_is_there(self):
        html = self.html(payload())
        self.assertIn('260 MWh / year', html)
        self.assertIn('Gross charging revenue / year', html)
        self.assertIn('5 days a week (260 days / year)', html)
        for word in ('one day', 'forecast', '<th>Weather</th>'):
            self.assertNotIn(word, html)

    def test_hostile_values(self):
        html = self.html(payload(dayOnly='yes', modelFactors={'weather': 'x'}))
        self.assertIn('Gross charging revenue / year', html)   # only a real true counts
        html = self.html(payload(day=True, modelFactors={'weather': dict(WEATHER, valid='<script>' + 'x' * 200)}))
        self.assertNotIn('<script>x', html)
        self.assertNotIn('x' * 41, html)
        self.assertIn('the wind forecast for one day', self.html(payload(day=True, modelFactors=None)))


class TestWorkbook(unittest.TestCase):
    def book(self, p):
        return openpyxl.load_workbook(io.BytesIO(generate_xlsx(p)))

    def texts(self, ws):
        return [str(c.value) for row in ws.iter_rows() for c in row if c.value is not None]

    def settings(self, wb):
        ws = wb['Data']
        c0, r0, c1, r1 = openpyxl.utils.range_boundaries(ws.tables['tblSettings'].ref)
        return {ws.cell(row=r0, column=c).value: ws.cell(row=r1, column=c).value for c in range(c0, c1 + 1)}

    def test_one_day_has_no_figure_per_year(self):
        for windows in (False, True):
            wb = self.book(payload(day=True, windows=windows))
            for ws in wb:
                for t in self.texts(ws):
                    self.assertNotIn('operatingDays', t)
                    self.assertNotRegex(t, r'(?i)/ ?(year|yr)\b')
            self.assertNotIn('Settings_operatingDays', wb.defined_names)
            over = self.texts(wb['Overview'])
            self.assertIn(f'In the wind forecast for {VALID}: one day, not a year', over)
            for label in ('Gross revenue / day', 'Gross margin / day', 'Energy cost / day'):
                self.assertIn(label, over)
            row = self.settings(wb)
            self.assertNotIn('Operating days / year', row)
            self.assertEqual([row['Weather: forecast for'], row['Weather: source'], row['Weather: forecast run'], row['Weather: cruise height']],
                             [VALID, 'NOAA GFS', '29 Dec 2026 06:00 UTC', 'by aircraft, above the ground'])

    def test_the_formulas_give_the_day(self):
        for windows, revenue in ((False, 600), (True, 450)):
            book = Book(io.BytesIO(generate_xlsx(payload(day=True, windows=windows))))
            ws = book.wb['Overview']
            got = {ws.cell(row=4, column=c).value: book.value('Overview', f'{openpyxl.utils.get_column_letter(c)}3') for c in range(1, 5)}
            self.assertAlmostEqual(got['Gross revenue / day'], revenue)
            self.assertAlmostEqual(got['Gross margin / day'], revenue - 150)
            self.assertAlmostEqual(book.labelled('Overview', 'Energy cost / day'), 150)

    def test_without_it_nothing_changes(self):
        wb = self.book(payload())
        self.assertIn('Energy / year', self.texts(wb['Overview']))
        self.assertEqual(self.settings(wb)['Operating days / year'], 260)
        self.assertFalse([k for k in self.settings(wb) if k.startswith('Weather')])

    def test_hostile_values(self):
        row = self.settings(self.book(payload(day=True, modelFactors={'weather': {'valid': '=1+1', 'run': 5, 'source': None}})))
        self.assertEqual(row['Weather: forecast for'], "'=1+1")
        self.assertIsNone(row['Weather: forecast run'])
        for factors in ('x', [], {'weather': 'x'}, None):
            self.assertNotIn('Weather: source', self.settings(self.book(payload(day=True, modelFactors=factors))))


if __name__ == '__main__':
    unittest.main()
