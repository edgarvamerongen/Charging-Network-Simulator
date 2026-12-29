"""Shared assumptions for the two export pipelines.

report.py (PDF) and spreadsheet.py (XLSX) both present the same revenue/cost
scenario and operating day. Keeping the numbers here means the two exports can
never quietly disagree — change a figure once and both pick it up.
"""
import math

# Operating day (minutes from 00:00). The scheduler runs 07:00–23:00.
DAY_START_MIN = 7 * 60
DAY_END_MIN = 23 * 60

# Revenue realisation BAND: not every available kWh is billed at the headline
# tariff (off-peak, contracted rates, idle capacity), so annual revenue is shown
# as a low–high range rather than a single figure.
REALISATION_LOW = 0.70
REALISATION_HIGH = 1.00

# Wholesale energy procurement cost (EUR/kWh). Tariff minus this is the gross
# margin, before grid fees, demand charges and operating costs.
PROCUREMENT_EUR_PER_KWH = 0.15

# Annualising: the network flies 5 days a week, so a year is 52 x 5 = 260 operating days and a month a
# twelfth of that (~21.7). Per-year figures are the per-day figure times this. Twin: static/settings.js.
OPERATING_DAYS_PER_YEAR = 52 * 5
OPERATING_DAYS_PER_MONTH = OPERATING_DAYS_PER_YEAR / 12


def _number(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) and f >= 0 else None


def time_windows(airport, tariff):
    """An airport's time windows from the payload (static/report.js), the hours outside them last:
    [{hours, kw, own, price, share}], where kw is the power limit (None = no limit), `own` the window's own
    price (None = the tariff) and `share` its part of the day's energy. None for an airport without windows."""
    win = airport.get('windows') if isinstance(airport, dict) else None
    rows = win.get('rows') if isinstance(win, dict) else None
    out = []
    for r in (rows if isinstance(rows, list) else [])[:25]:
        if not isinstance(r, dict):
            continue
        start, end, own = _number(r.get('from')), _number(r.get('to')), _number(r.get('eur'))
        hours = 'Other hours' if start is None or end is None \
            else f"{fmt_clock(start)} – {'24:00' if end == 24 * 60 else fmt_clock(end)}"
        out.append({'hours': hours, 'kw': _number(r.get('kw')), 'own': own,
                    'price': tariff if own is None else own,
                    'price_label': '€' + fmt_price(tariff if own is None else own), 'share': _number(r.get('share')) or 0.0})
    return out or None


def average_price(rows, tariff):
    """The energy-weighted average price over time_windows() rows; the tariff itself without windows of their own price."""
    total = sum(r['share'] for r in rows or [])
    if not total or all(r['own'] is None for r in rows):
        return tariff
    return sum(r['share'] * r['price'] for r in rows) / total


def fmt_price(eur) -> str:
    """A price per kWh in at least two decimals, as the app shows a window's: 0.3 -> '0.30', 0.125 -> '0.125'."""
    whole, _, dec = f'{eur:.4f}'.rstrip('0').partition('.')
    return f'{whole}.{dec:0<2}'


def fmt_clock(minutes) -> str:
    """Minutes from 00:00 as 'hh:mm', rounded and wrapped to 24h
    (e.g. 405.9 -> '06:46', 1470 -> '00:30'). '' for anything unparseable."""
    try:
        m = max(0, int(round(float(minutes)))) % (24 * 60)
    except (TypeError, ValueError):
        return ''
    return f'{m // 60:02d}:{m % 60:02d}'
