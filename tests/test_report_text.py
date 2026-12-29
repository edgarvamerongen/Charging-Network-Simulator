"""What a report says about flights that are not in its figures, and that text from a plan (it may have come in with
someone's link) stays text: no markup in the PDF, no formula in the workbook."""
import copy
import io
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import openpyxl

import report
from spreadsheet import generate_xlsx
from tests.test_spreadsheet import PAYLOAD
from tests.test_visits import _html, _payload, _visit

ROUTE = {'planeName': 'Alia CX300', 'tripType': 'one-way', 'role': 'dest', 'other': 'Hoogeveen', 'freqN': 4, 'freqUnit': 'day', 'flightsPerDay': 4, 'energyPerFlight': 90}


def _marked(value, mark):
    """`value` with every text in it replaced by `mark` plus that text (numbers and the few words with a meaning stay)."""
    if isinstance(value, dict):
        return {k: v if k in ('tripType', 'role', 'kind', 'freqUnit', 'focusIdent') else _marked(v, mark) for k, v in value.items()}
    if isinstance(value, list):
        return [_marked(v, mark) for v in value]
    return mark + value if isinstance(value, str) else value


class TestPdf(unittest.TestCase):
    def test_a_route_that_cannot_be_flown_is_named_as_left_out(self):
        html = _html(_payload([ROUTE, {**ROUTE, 'other': 'De <Kooy>', 'energyPerFlight': 0, 'noRoute': True}, {**ROUTE, 'other': 'Texel', 'freqN': 2, 'freqUnit': 'week', 'energyPerFlight': 0, 'noRoute': True}]))
        self.assertIn('No route at the current settings, not in these figures: Alia CX300, De &lt;Kooy&gt; (4 / day); Alia CX300, Texel (2 / week).', html)
        self.assertNotIn('Hoogeveen', html)
        self.assertNotIn('No route at the current settings', _html(_payload([ROUTE])))

    def test_text_from_a_plan_is_never_markup(self):
        p = _payload([ROUTE, {**ROUTE, 'noRoute': True}, _visit('Velis', 3, 40, 11)], visitsPerDay=3)
        p['planes'] = [{'id': 'a', 'name': 'Alia', 'range_km': 400, 'speed_kmh': 250}]
        p['chargers'] = [{'id': 'dc', 'name': 'DC', 'power_kw': 320}]
        p['energyByType'] = [{'planeName': 'Alia', 'label': 'Alia', 'value': 400}, {'planeName': 'Velis', 'label': 'Velis', 'value': 100}]
        p['modelSettings'] = {'wind': '20 kt', 'winter': 'on'}
        html = _html(_marked(p, '"><img src=x onerror=pwn()>'))
        self.assertIn('&lt;img src=x', html)
        self.assertNotIn('<img src=x', html)


class TestXlsx(unittest.TestCase):
    def _rows(self, contribs):
        p = copy.deepcopy(PAYLOAD)
        p['airports'][0]['contribs'] = contribs
        ws = openpyxl.load_workbook(io.BytesIO(generate_xlsx(p)))['EHLE']
        return [[c.value for c in r] for r in ws.iter_rows()]

    def test_flights_that_are_not_counted_say_why(self):
        rows = self._rows([ROUTE, {**ROUTE, 'energyPerFlight': 0, 'noRoute': True}, _visit('Alia CX300', 1, 480, 0, tooFar=True)])
        names = [r[0] for r in rows]
        self.assertIn('DEST from Hoogeveen', names)
        self.assertIn('DEST from Hoogeveen (no route at the current settings)', names)
        self.assertIn('VISIT, 480 km flown before landing (too far on one charge)', names)

    def test_text_from_a_plan_is_never_a_formula(self):
        for mark in ('=HYPERLINK("http://x","y")&"', "+cmd|'/c calc'!A1", "x'!A1+", '@SUM(1)'):
            wb = openpyxl.load_workbook(io.BytesIO(generate_xlsx(_marked({**copy.deepcopy(PAYLOAD), 'modelSettings': {}}, mark))))
            formulas = [str(c.value) for ws in wb for row in ws.iter_rows() for c in row if c.data_type == 'f']
            self.assertTrue(formulas)
            for f in formulas:   # a sheet's name may stand in one, between its quotes
                self.assertNotRegex(re.sub(r"'[^']*'!", '', f), r"HYPERLINK|cmd|'|@")
            for ws in wb:
                self.assertNotIn("'", ws.title)


class WaitingInTheReportTest(unittest.TestCase):
    """WeasyPrint draws nothing for an SVG pattern: a wait must be a flat bar, and the verdict must name a long one."""
    def _rot(self, wait):
        return [{'route': 'Visit', 'planeName': 'Velis', 'role': 'visit', 'instances': [{'start': 480, 'phases': [
            {'kind': 'fly', 'start': 0, 'dur': 20}, {'kind': 'wait', 'start': 20, 'dur': wait}, {'kind': 'charge', 'start': 20 + wait, 'dur': 60}]}]}]

    def test_a_wait_is_drawn(self):
        svg = report._gantt_svg(self._rot(90))
        self.assertNotIn('url(#', svg)
        self.assertEqual(svg.count('fill="#F0892B"'), 1)

    def test_the_longest_wait(self):
        self.assertEqual(report._longest_wait(self._rot(168)), '2:48')
        self.assertEqual(report._longest_wait(self._rot(15)), '')
        self.assertEqual(report._longest_wait([{'instances': [{'phases': [{'kind': 'wait', 'dur': 'x'}, {'kind': 'charge', 'dur': 99}]}]}]), '')
        self.assertEqual(report._longest_wait([]), '')


if __name__ == '__main__':
    unittest.main()
