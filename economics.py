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


def fmt_day_clock(minutes, words=False) -> str:
    """The clock with the day it falls in, counted from 00:00 of the first day: '20:19', '05:17 +1', '13:40 +2';
    in a sentence (words): '05:17 the next day', '13:40, 2 days later'."""
    clock = fmt_clock(minutes)
    days = int(round(float(minutes))) // (24 * 60) if clock else 0
    if days < 1:
        return clock
    if not words:
        return f'{clock} +{days}'
    return f'{clock} the next day' if days == 1 else f'{clock}, {days} days later'


# ---- why a charger is in the plan (CNSDemand.fleetWhy), in words, for the PDF and the workbook ----
_BASIS = {'on site': 'On site today', 'assumed': 'Assumed', 'chosen': 'Chosen for a flight', 'by hand': 'Set by hand', 'scenario': 'From the scenario'}


def charger_basis(charger):
    """The words for one charger, '' when nothing is known about it (a plan from before the chargers on site)."""
    why = charger.get('why') if isinstance(charger, dict) else None
    return _BASIS.get(why, '') if isinstance(why, str) else ''


def charger_label(charger):
    """Its name next to those words: "CCS2 22 kW", where the app says "On site CCS2 22 kW"."""
    name = charger.get('name') if isinstance(charger, dict) else None
    return name[8:] if isinstance(name, str) and charger.get('why') == 'on site' and name.startswith('On site ') else name


def plug_notes(airport):
    """What the app says about plugs that do not go on an aircraft here (CNSSites.clash): plain sentences, [] for none."""
    notes = airport.get('plugNotes') if isinstance(airport, dict) else None
    return [n[:400] for n in notes[:20] if isinstance(n, str) and n] if isinstance(notes, list) else []


def basis_note(chargers):
    """One line under the list of chargers; '' when no charger says where it comes from."""
    has = {charger_basis(c) for c in (chargers or [])} - {''}
    return ' '.join(text for key, text in (
        ('On site today', 'On site: the charger stands at the airport today.'),
        ('Assumed', 'Assumed: no charger is known at this airport, so the plan uses the one made for the aircraft.')) if key in has) or (
        'The chargers were set for this plan.' if has else '')
