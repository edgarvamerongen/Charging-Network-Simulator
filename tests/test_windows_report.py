"""Time windows in the exports: the spreadsheet's formulas and the PDF's figures give the revenue the screen gives,
list the windows, and leave an airport without windows exactly as it was. The hand-made day is the one in
tests/js_tariff.test.mjs: 240 kWh, a quarter at EUR 0.30, half at 0.50, a quarter at the usual 0.60, so 0.475 on
average and EUR 114."""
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
from economics import average_price, fmt_price, time_windows
from spreadsheet import generate_xlsx
from tests.xlsx_eval import Book

DAYS = 260
WINDOWS = {'applied': True, 'unfinished': 0, 'rows': [
    {'from': 480, 'to': 540, 'kw': 100, 'eur': 0.3, 'share': 0.25},
    {'from': 600, 'to': 720, 'kw': 450, 'eur': 0.5, 'share': 0.5},
    {'from': None, 'to': None, 'kw': 450, 'eur': None, 'share': 0.25}]}


def airport(ident='EHLE', kwh=120, windows=None):
    a = {'ident': ident, 'name': f'Airport {ident}', 'lat': 52.46, 'lon': 5.52, 'peakKw': 400, 'dailyKwh': kwh * 2, 'latestEnd': 1000,
         'chargers': [{'name': 'DC 400', 'power_kw': 400, 'count': 1}],
         'contribs': [{'role': 'home', 'other': 'Frankfurt', 'planeName': 'Alia', 'tripType': 'retour', 'freqN': 2,
                       'freqUnit': 'day', 'energyPerFlight': kwh, 'chargeMin': 30}],
         'loadCurvePoints': [{'t': 480, 'kw': 60}, {'t': 720, 'kw': 0}]}
    if windows:
        a['windows'] = copy.deepcopy(windows)
    return a


def payload(*airports):
    return {'chargeRate': 0.6, 'airports': list(airports), 'planes': [], 'chargers': [], 'flights': [], 'routes': [],
            'totals': {'totalDailyKwh': sum(a['dailyKwh'] for a in airports)}, 'modelSettings': {}}


def pdf_html(p):
    """The HTML the PDF is typeset from, without WeasyPrint, map tiles or an airport photo."""
    from app import app
    seen = {}

    class Page:
        def __init__(self, string, base_url):
            seen['html'] = string

        def write_pdf(self):
            return b'%PDF-'
    with app.app_context(), mock.patch.dict(sys.modules, {'weasyprint': types.SimpleNamespace(HTML=Page)}), \
            mock.patch.object(report, '_airport_photo', return_value={}), \
            mock.patch.object(report, '_network_map_png', return_value=b''), \
            mock.patch.object(report, '_append_onepager', side_effect=lambda b: b):
        report.generate_pdf(p, css_url='', request_root='')
    return ' '.join(seen['html'].split())


class TestRows(unittest.TestCase):
    def test_hours_prices_and_average(self):
        rows = time_windows(airport(windows=WINDOWS), 0.6)
        self.assertEqual([r['hours'] for r in rows], ['08:00 – 09:00', '10:00 – 12:00', 'Other hours'])
        self.assertEqual([r['price'] for r in rows], [0.3, 0.5, 0.6])
        self.assertEqual([fmt_price(v) for v in (0, 0.3, 0.125, 1, 10)], ['0.00', '0.30', '0.125', '1.00', '10.00'])
        self.assertAlmostEqual(average_price(rows, 0.6), 0.475)
        late = time_windows({'windows': {'rows': [{'from': 1320, 'to': 1440, 'kw': 0, 'share': 1}]}}, 0.6)
        self.assertEqual((late[0]['hours'], late[0]['kw']), ('22:00 – 24:00', 0))

    def test_without_windows_or_with_rubbish_the_tariff_holds(self):
        for a in (airport(), {}, None, {'windows': 5}, {'windows': {'rows': 'x'}}, {'windows': {'rows': [1, None]}}):
            self.assertIsNone(time_windows(a, 0.6))
        self.assertEqual(average_price(None, 0.6), 0.6)
        bad = time_windows({'windows': {'rows': [{'from': 'a', 'to': 5, 'kw': '<b>', 'eur': 'nan', 'share': -1}]}}, 0.6)
        self.assertEqual(bad, [{'hours': 'Other hours', 'kw': None, 'own': None, 'price': 0.6, 'price_label': '€0.60', 'share': 0.0}])
        power_only = [{'from': 0, 'to': 60, 'kw': 10, 'eur': None, 'share': 0.1}, {'from': None, 'to': None, 'share': 0.9}]
        self.assertEqual(average_price(time_windows({'windows': {'rows': power_only}}, 0.6), 0.6), 0.6, 'exactly the tariff')


class TestSpreadsheet(unittest.TestCase):
    def book(self, *airports):
        return Book(io.BytesIO(generate_xlsx(payload(*airports))))

    def test_formulas_give_the_revenue_of_the_windows(self):
        b = self.book(airport(windows=WINDOWS), airport('EHKD', 50))
        self.assertAlmostEqual(b.labelled('EHLE', 'Revenue/day'), 114)
        self.assertAlmostEqual(b.labelled('EHKD', 'Revenue/day'), 60)
        self.assertAlmostEqual(b.labelled('Overview', 'Gross revenue / year'), 174 * DAYS)
        self.assertAlmostEqual(b.value('Overview', 'D3'), (174 - 340 * 0.15) * DAYS)   # the gross margin card
        self.assertAlmostEqual(b.labelled('Overview', 'Revenue band (realisation)'), 174 * DAYS * 0.7)
        self.assertAlmostEqual(b.labelled('EHLE', 'Day, average price', 2), 0.475)
        self.assertEqual([b.labelled('EHLE', '10:00 – 12:00', n) for n in (1, 2, 4, 5)], [450, 0.5, 120, 60])

    def test_the_tariff_cell_still_drives_the_hours_without_their_own_price(self):
        b = self.book(airport(windows=WINDOWS))
        (sheet, ref), = b.wb.defined_names['Settings_tariff'].destinations
        b.wb[sheet][ref.replace('$', '')].value = 1.0
        self.assertAlmostEqual(b.labelled('EHLE', 'Revenue/day'), 60 * 0.3 + 120 * 0.5 + 60 * 1.0)

    def test_an_airport_without_windows_keeps_its_formulas(self):
        b = self.book(airport(), airport('EHKD', 50))
        texts = [c.value for ws in b.wb.worksheets for row in ws.iter_rows() for c in row if isinstance(c.value, str)]
        self.assertFalse([t for t in texts if 'TIME WINDOWS' in t or 'average price' in t])
        self.assertRegex(b.wb['EHLE']['D1'].value, r'^=H\d+\*Settings_tariff$')
        self.assertIn('*(Settings_tariff-Settings_procurement)', b.wb['Overview']['D3'].value)
        self.assertAlmostEqual(b.labelled('Overview', 'Gross revenue / year'), 340 * 0.6 * DAYS)
        mixed = self.book(airport(windows=WINDOWS), airport('EHKD', 50))
        self.assertRegex(mixed.wb['EHKD']['D1'].value, r'^=H\d+\*Settings_tariff$')

    def test_limits_that_are_not_applied_say_so(self):
        off = airport(windows={**WINDOWS, 'applied': False})
        texts = [c.value for row in openpyxl.load_workbook(io.BytesIO(generate_xlsx(payload(off))))['EHLE'].iter_rows() for c in row if isinstance(c.value, str)]
        self.assertTrue([t for t in texts if 'power limits not applied' in t])


class TestPdf(unittest.TestCase):
    def test_lists_the_windows_and_prices_the_year(self):
        html = pdf_html(payload(airport(windows=WINDOWS)))
        self.assertIn('Power and price per time window', html)
        for text in ('08:00 – 09:00', '10:00 – 12:00', 'Other hours', '100 kW', '€0.30', '€0.50', '€18', '€60', '€36', '€114'):
            self.assertIn(f'>{text}<', html, text)
        self.assertIn(f'{114 * DAYS:,}', html)   # gross revenue / year
        self.assertIn('average over the day', html)
        self.assertIn('outside the time windows', html)

    def test_without_windows_the_report_is_what_it_was(self):
        html = pdf_html(payload(airport()))
        self.assertNotIn('time window', html.lower())
        self.assertIn('<td class="num">€0.60 / kWh</td>', html)
        self.assertIn(f'€{240 * 0.6 * DAYS:,.0f}', html)

    def test_charges_that_cannot_finish_are_named(self):
        html = pdf_html(payload({**airport(windows={**WINDOWS, 'unfinished': 2, 'applied': False}), 'overflow': True}))
        self.assertIn('2 charges cannot finish', html)
        self.assertIn('smart charging is switched off', html)

    def test_text_from_the_client_is_escaped(self):
        html = pdf_html(payload(airport(windows={**WINDOWS, 'unfinished': '<script>x</script>'})))
        self.assertNotIn('<script>x', html)


if __name__ == '__main__':
    unittest.main()
