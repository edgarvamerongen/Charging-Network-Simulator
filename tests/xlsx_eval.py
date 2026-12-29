"""Work out the formulas of an exported workbook the way Excel would, for the tests: openpyxl writes them but
computes nothing. Knows what spreadsheet.py uses: + - * /, comparisons, SUM, MAX, IF, SUMIF, sheet references,
ranges and defined names.

  python tests/xlsx_eval.py plan.xlsx    → JSON: the revenue per day of every airport tab, and of the year
"""
import json
import re
import sys

import openpyxl
from openpyxl.utils import range_boundaries

_TOKEN = re.compile(r"""("[^"]*")|(?:'([^']+)'!|([A-Za-z_]\w*)!)?(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)(?![\w(])|([A-Za-z_]\w*)""")


class Book:
    def __init__(self, source):
        self.wb = openpyxl.load_workbook(source)

    def value(self, sheet, ref):
        v = self.wb[sheet][ref.replace('$', '')].value
        return self.formula(sheet, v[1:]) if isinstance(v, str) and v.startswith('=') else v

    def cells(self, sheet, ref):
        c1, r1, c2, r2 = range_boundaries(ref.replace('$', ''))
        return [self.value(sheet, f'{openpyxl.utils.get_column_letter(c)}{r}') for r in range(r1, r2 + 1) for c in range(c1, c2 + 1)]

    def formula(self, sheet, text):
        def swap(m):
            string, quoted, bare, ref, name = m.groups()
            if string is not None:
                return string
            if ref:
                return f"{'_r' if ':' in ref else '_v'}({(quoted or bare or sheet)!r}, {ref!r})"
            if name in ('SUM', 'MAX', 'IF', 'SUMIF'):
                return name
            (where, at), = self.wb.defined_names[name].destinations
            return f'_v({where!r}, {at!r})'
        code = re.sub(r'(?<![<>=])=(?!=)', '==', _TOKEN.sub(swap, text))
        flat = lambda a: [x for v in a for x in (v if isinstance(v, list) else [v]) if isinstance(x, (int, float))]
        return eval(code, {'__builtins__': {}}, {   # only ever run on a workbook this repository wrote
            '_v': self.value, '_r': self.cells, 'SUM': lambda *a: sum(flat(a)), 'MAX': lambda *a: max(flat(a)),
            'IF': lambda c, a, b: a if c else b, 'SUMIF': lambda r, k, v: sum(x for t, x in zip(r, v) if t == k)})

    def labelled(self, sheet, label, dc=1):
        """The value `dc` columns right of the first cell that reads `label`."""
        for row in self.wb[sheet].iter_rows():
            for c in row:
                if c.value == label:
                    return self.value(sheet, self.wb[sheet].cell(row=c.row, column=c.column + dc).coordinate)
        raise KeyError(f'{label} on {sheet}')


def revenues(book):
    tabs = [n for n in book.wb.sheetnames if n not in ('Overview', 'Data')]
    return {'day': {n: book.labelled(n, 'Revenue/day') for n in tabs}, 'year': book.labelled('Overview', 'Gross revenue / year')}


if __name__ == '__main__':
    print(json.dumps(revenues(Book(sys.argv[1]))))
