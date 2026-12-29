"""The chargers in the PDF and the workbook say where they come from (CNSDemand.fleetWhy through economics.py): on site,
assumed, chosen, set by hand. A plan from before the chargers on site keeps its tables as they were."""
import copy
import io
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import openpyxl

from economics import basis_note, charger_basis, charger_label, fmt_day_clock
from report import _gantt_svg, _load_curve_svg
from spreadsheet import generate_xlsx
from tests.test_spreadsheet import PAYLOAD
from tests.test_visits import _html, _payload

SITE = [{'id': 'site_ccs2_22', 'name': 'On site CCS2 22 kW', 'power_kw': 22, 'count': 2, 'why': 'on site'},
        {'id': 'dc_250', 'name': 'NRG2fly 250 kW', 'power_kw': 250, 'count': 1, 'why': 'chosen'}]
ROUTE = {'planeName': 'Alia CX300', 'tripType': 'one-way', 'role': 'dest', 'other': 'Frankfurt', 'freqN': 1, 'freqUnit': 'day', 'flightsPerDay': 1, 'energyPerFlight': 160}


PLUG = 'The plug at EHLE is GB/T, the Alia CX300 has CCS. Check for an adapter or choose another charger.'


def _pdf(chargers, **more):
    p = _payload([ROUTE])
    p['airports'][0].update(chargers=copy.deepcopy(chargers), **more)
    return _html(p)


def _sheet(chargers, flight=None):
    p = copy.deepcopy(PAYLOAD)
    p['airports'][0]['chargers'] = copy.deepcopy(chargers)
    p['flightsFull'][0].update(flight or {})
    wb = openpyxl.load_workbook(io.BytesIO(generate_xlsx(p)))
    return wb, [[c.value for c in r] for r in wb['EHLE'].iter_rows()]


class TestWords(unittest.TestCase):
    def test_every_reason_has_words_and_anything_else_has_none(self):
        self.assertEqual([charger_basis({'why': w}) for w in ('on site', 'assumed', 'chosen', 'by hand', 'scenario')],
                         ['On site today', 'Assumed', 'Chosen for a flight', 'Set by hand', 'From the scenario'])
        for odd in ({}, {'why': '<b>'}, {'why': ['on site']}, {'why': None}, None, 'x'):
            self.assertEqual(charger_basis(odd), '')
        self.assertEqual(basis_note([]), '')
        self.assertEqual(basis_note([{'name': 'DC'}]), '')
        self.assertEqual(basis_note(None), '')

    def test_the_name_does_not_say_it_twice(self):
        self.assertEqual([charger_label(c) for c in SITE], ['CCS2 22 kW', 'NRG2fly 250 kW'])
        self.assertEqual(charger_label({'name': 'On site hangar', 'why': 'by hand'}), 'On site hangar')


class TestPdf(unittest.TestCase):
    def test_the_chargers_say_why(self):
        html = _pdf(SITE)
        for text in ('Why this one', '<td>CCS2 22 kW</td>', 'On site today', 'Chosen for a flight', 'On site: the charger stands at the airport today.'):
            self.assertIn(text, html)
        self.assertIn('Assumed: no charger is known at this airport', _pdf([{**SITE[1], 'why': 'assumed'}]))

    def test_an_older_plan_reads_as_it_did(self):
        html = _pdf([{'name': 'DC 400', 'power_kw': 400, 'count': 1}])
        self.assertIn('<td>DC 400</td>', html)
        self.assertNotIn('Why this one', html)

    def test_a_hostile_reason_is_not_printed(self):
        self.assertNotIn('onerror', _pdf([{**SITE[0], 'why': '<img src=x onerror=1>'}]))


    def test_a_plug_that_does_not_fit_is_said(self):
        self.assertIn(PLUG, _pdf(SITE, plugNotes=[PLUG]))
        self.assertNotIn('The plug at', _pdf(SITE))
        for odd in ('x', 5, None, {}, [None, 5, {}, '']):
            self.assertNotIn('<p class="footnote"></p>', _pdf(SITE, plugNotes=odd))
        self.assertIn('&lt;img src=x onerror=1&gt;', _pdf(SITE, plugNotes=['<img src=x onerror=1>']))


class TestXlsx(unittest.TestCase):
    def test_a_plug_that_does_not_fit_is_said(self):
        p = copy.deepcopy(PAYLOAD)
        p['airports'][0].update(chargers=copy.deepcopy(SITE), plugNotes=[PLUG, '=1+1'])
        cells = [c.value for r in openpyxl.load_workbook(io.BytesIO(generate_xlsx(p)))['EHLE'].iter_rows() for c in r]
        self.assertIn(PLUG, cells)
        self.assertNotIn('=1+1', cells)
    def test_the_chargers_say_why_and_the_total_still_adds_up(self):
        _, rows = _sheet(SITE)
        head = next(i for i, r in enumerate(rows) if r[0] == 'Charger')
        self.assertEqual(rows[head][:5], ['Charger', 'Count', 'Power each (kW)', 'Total (kW)', 'Why this one'])
        self.assertEqual([r[0] for r in rows[head + 1:head + 4]], ['CCS2 22 kW', 'NRG2fly 250 kW', 'Total installed power'])
        self.assertEqual([r[4] for r in rows[head + 1:head + 3]], ['On site today', 'Chosen for a flight'])
        self.assertEqual(rows[head + 3][3], f'=SUM(D{head + 2}:D{head + 3})')
        self.assertTrue(rows[head + 4][0].startswith('On site: the charger stands'))

    def test_the_flights_table_names_the_charger_per_airport(self):
        wb, _ = _sheet(SITE, {'chargersAt': 'EDDF: Beta Cube 320 kW (assumed); EHLE: On site CCS2 22 kW (on site)'})
        ws = wb['Data']
        first, last = ws.tables['tblFlights'].ref.split(':')
        rows = [[c.value for c in r] for r in ws[f'{first}:{last}']]
        self.assertEqual(rows[0][-1], 'Chargers per airport')
        self.assertEqual(rows[1][-1], 'EDDF: Beta Cube 320 kW (assumed); EHLE: On site CCS2 22 kW (on site)')

    def test_an_older_plan_keeps_its_columns(self):
        wb, rows = _sheet([{'name': 'DC 400', 'power_kw': 400, 'count': 1}])
        head = next(r for r in rows if r[0] == 'Charger')
        self.assertIsNone(head[4])
        first, last = wb['Data'].tables['tblFlights'].ref.split(':')
        self.assertNotIn('Chargers per airport', [c.value for c in wb['Data'][f'{first}:{last}'][0]])


class TestAfterMidnight(unittest.TestCase):
    """A 22 kW charger on site is still busy after midnight more often than an assumed fast one: the report must read well then."""
    ROT = [{'route': 'Visit', 'planeName': 'Alia CX300', 'role': 'visit', 'instances': [{'start': 960, 'phases': [{'kind': 'charge', 'start': 0, 'dur': 797}]}]}]

    def test_the_hours_start_again_at_midnight(self):
        for svg in (_gantt_svg(copy.deepcopy(self.ROT)), _load_curve_svg([{'t': 960, 'kw': 22}, {'t': 1757, 'kw': 0}], 22, 110)):
            labels = re.findall(r'text-anchor="middle"[^>]*>(\d\d)<', svg)
            self.assertEqual(labels[labels.index('23') + 1:][:3], ['00', '01', '02'])
            self.assertFalse(any(int(h) > 23 for h in labels), labels)
            self.assertIn('>+1<', svg)
        self.assertNotIn('+1', _gantt_svg([{**self.ROT[0], 'instances': [{'start': 960, 'phases': [{'kind': 'charge', 'start': 0, 'dur': 60}]}]}]))

    def test_a_charge_that_goes_on_stops_at_the_edge(self):
        long = copy.deepcopy(self.ROT); long[0]['instances'][0]['phases'][0]['dur'] = 1500
        svg = _gantt_svg(long); x, w = map(float, re.search(r'<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="22"', svg).groups())
        frame = max(float(v) for v in re.findall(r'<line x1="([\d.]+)"', svg)); self.assertLessEqual(x + w, frame + 0.2)

    def test_the_end_says_which_day(self):
        self.assertEqual([fmt_day_clock(m) for m in (1219, 1439.6, 1757, 3700, None, 'x')], ['20:19', '00:00 +1', '05:17 +1', '13:40 +2', '', ''])
        self.assertEqual([fmt_day_clock(m, words=True) for m in (1219, 1757, 3700)], ['20:19', '05:17 the next day', '13:40, 2 days later'])
        html = _pdf(SITE, latestEnd=1757, overflow=True, rotations=copy.deepcopy(self.ROT))
        self.assertIn('<div class="kpi-value">05:17 +1</div>', html); self.assertIn('the last finishes 05:17 the next day', html)
        self.assertNotIn('chart stops', html)
        self.assertIn('The chart stops at 06:00; the last charge ends 13:40, 2 days later.', _pdf(SITE, latestEnd=3700, overflow=True, rotations=copy.deepcopy(self.ROT)))


if __name__ == '__main__':
    unittest.main()
