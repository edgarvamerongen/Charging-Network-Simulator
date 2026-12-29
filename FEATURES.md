# FEATURES.md: how the parts work, and the rules that keep them right

Added 29 Dec 2026. `CLAUDE.md` names the rules every session must know; this file holds the rest. Read the section of the part you change.

## Share links

Share links are untrusted input. `static/buildshare.js` cleans them: `cleanBuild` (network), `cleanRoute` (route), `cleanStored` (the saved network, once at page load). A new field in a link, an airport's settings or a trip must be added there, or it is dropped. A link opens with its own settings over the defaults (`CNSSettings.save(ms, true)`), and it carries the flying hours of the sender's day (`h` per flight). `tests/network_kit.mjs` gives node tests a small network app without a server.

Escaping on the screens (`UI.esc`) is the second layer: every value of a stored trip or airport row that lands in HTML goes through it.

## Live charger status

- `charger_status.py` + `GET /api/charger-status` (behind the login) ask Tap Electric's open API, no key needed. Which sites have a live source, and what every charger is FOR, is in `airports/airport_chargers.json` under `live` (`use`: aircraft | ground | car | other). Only `aircraft` ever counts as an aircraft charger: never give a car charger that use, and leave an unknown one `other`. A live charger takes the plug with the same `label`, so keep the labels equal.
- Per worker one refresh at a time, 60 s apart, only when a page asks; after a failure the last status stays (stale) for 15 minutes, then unknown. A provider problem is never an error response.
- `static/ui/live.js` (`CNSUI.live`) shows it on the pin, in its popup, on the airport card and in Plan. Every place is a slot (`[data-lv]`) that a poll fills in place: never call `UI.render()` for a new status, it would take the caret out of a field. "now" belongs in the sentence: it says nothing about the arrival time.
- `CNS_TAP_BASE` points it at another address, `CNS_LIVE_CACHE_S` shortens the minute (harness only). `tests/ui/server.sh` sets both, so UI scenarios use the stub in `tests/ui/scenarios/live.mjs` (port + 900) and never the real provider.

## The charger on site

Rule, for every airport where a flight charges: (1) the charger the user chose for that airport, (2) else one for aircraft that stands there, (3) else the charger the plan assumes (`S.chargerId`: the aircraft's own, or what the user picked for airports without a known one).

- `static/sites.js` (`CNSSites`, pure) holds it: `at(ident)` (one entry per physical charger), `pick(plane, ident, { chosen, assumed, ids })`, `plugOf` / `fits`, `useOf` (what a plug is for: the one place). "Stands there" = use `aircraft` and not `status: construction`.
- **Power is live.** `ui/live.js` hands every accepted answer to `CNSSites.take`; the power in `airport_chargers.json` counts only where no live source has answered. Free, in use or out of order never changes a plan. The last known power stays for the session. `ui/onsite.js` `moved()` reckons an open plan and the network again and says it in a toast.
- Ids say what they are: `site_<plug>_<kW>` (`site_ccs2_22`). `CNSSites.entry(id)` makes the catalogue entry, also for a charger that is not there any more, and `index(obj)` keeps `CHARGERS_BY_ID` filled. `UI.CHARGERS` (the cards) never holds them, and `S.chargerId` is never one.
- A trip planned under the rule has `rule: 'site'`, `chargerId` (the assumed one) and `chargerAt: { ident: id }` (chosen). **A trip or link without that mark is older: its charger counts everywhere and it keeps its numbers** (`tests/goldens/old-networks.golden.json`; never rewrite that file).
- An airport's cfg: `chargers` (list changed by hand), `by` (`'scenario'`: that list came with a scenario; `'site'`: what is on site, also for older trips), `site` (the chargers on site as a link had them; they hold until the reader takes today's).
- **Which chargers an airport has is decided in `CNSDemand.fleetIds(ident, contribs, cfg)` only.** The day, the card, the PDF and the workbook ask there; `fleetWhy` gives the reason they print (words in `economics.py`). Never read `cfg.chargers` directly.
- The day: an aircraft with a known plug takes a charger with that plug or without a stated one, any other only when none fits (`_fitting` in `scheduler.js`). A chosen charger is a pin at that airport. The caches key on `CNSSites.stamp()`.
- Links: a flight or route carries `cr` (the mark) and `ca` (choices), a route also `cs` (chargers on site), a network `cfg[ident].site`. All go through `cleanBuild`, `cleanRoute` and `cleanStored`.
- Plan state: `S.chargerAt`, `S.siteAs`, `S.chargerFor` (`ui/app.js`, `NO_CHOICE`). The charger rows are `[data-lv="plan"]` slots that a poll fills in place.
- "Chargers needed" and "+ Add charger" never repeat or remove a charger on site; they add the one made for the aircraft.
- The built-in scenarios keep their own chargers: `loadScenario` saves their flights without the mark and gives the airports with a site an explicit list.
- The phone (`mobile.js`) follows the same rule; its Charger select starts on it and any other choice holds for the whole trip.
- Plugs of aircraft: `plane.connector` when the catalogue has it, else the small table `PLUGS` in `sites.js` (public facts only).
- Tests: `js_sites`, `js_sites_network`, `js_sites_ui`, `test_onsite_report.py`, UI scenario `onsite`. Parity checks against the classic page strip `rule` from their flights, because that page knows no chargers on site.
- Which charger a flight really used is asked with `CNSScheduler.usedAt(trip, ident)`, aircraft on a plug that does not fit with `misfitsAt(ident)`: the PDF, the workbook and the card use these.
- `cfg[ident].site` or `cs[ident]` as an empty list means "no charger was known when the link was made"; that is not the same as absent.
- Another aircraft clears `S.chargerAt` through `UI.onsite.newPlane`; call it before you set `S.planeId`.

## Weather: the forecast on the server

- `weather.py` serves the forecast wind field (`GET /api/weather/field`), `airport_weather.py` the airports' METAR and TAF (`GET /api/weather/airports`), `grib2.py` reads NOAA's files. Both routes are behind the login. The sources are NOAA GFS (NOMADS grib filter) and aviationweather.gov: public domain, no key.
- **NOAA's rule is binding: 10 seconds between two fetches from this address.** Never fetch per user or per small area. One queue in `data/weather/` (`fetch.lock`, `state.json`) keeps the gap over both gunicorn workers. A script that asks NOMADS from the same address must keep to it too.
- A daemon thread in the app fetches, only while somebody uses the forecast (it stops two hours after the last question). No systemd unit.
- NOAA's one-degree files come only every third hour. Do not switch to them for hourly answers.
- **Server needs:** a writable `data/weather/` (capped at 300 MB; Europe for two days is about 20 MB); outgoing HTTPS to `nomads.ncep.noaa.gov` and `aviationweather.gov`; Python 3.10 or newer. No new packages and no required environment variables. In use, Europe costs about 120 MB of download per model run (every 6 hours).
- Optional variables: `CNS_NOMADS_BASE`, `CNS_AWC_BASE` (point at a stub; only an address on this machine drops the 10 seconds) and `CNS_WEATHER_DIR` (another folder; always set it together with a stub, so made-up weather never lands between the real files).
- Tests never touch the network. `tests/_grib.py` writes GRIB2 and `tests/weather_stub.py PORT` plays NOAA for the browser harness; `tests/ui/server.sh` points the server at port + 901.

## Weather in the app (Off, By hand, Forecast)

- `CNSSettings.wind` holds all three: `enabled:false` is off, no `mode` is the typed wind, `mode:'live'` is the forecast. Live adds `key` (hash of the field), `hour` or `now`, `altFt` (own cruise height) and `frozen` (came with a share link). The field itself is under its own storage key `cns_weather`; `static/weather.js` (`CNSWeather`) checks, stores, interpolates and packs it.
- Anything that asks for wind on a leg calls `CNSSettings.windLeg(course, tas, { from, to, altM })`; `CNSRouting.legAt(a, b, plane)` makes the third argument. Without it a forecast says nothing (still air). `CNSSettings.forecast()` is null unless a forecast is really in the figures.
- Heights are above the GROUND: `CNSSettings.cruiseAltM(plane)` = the plan's own height, else the catalogue's `cruise_alt_m`, else by kind.
- The route search prunes with `windBestFactor`: it must stay a bound for the whole area, or valid routes are missed (test "a jet in one corner").
- A forecast is one day. Never show or export a figure per year while `CNSWeather.dayOnly(trips)` is true (payload field `dayOnly`).
- `static/ui/weather.js` does the asking. `UI.render()` only calls `poke()`; places that show weather are `[data-wx]` slots filled in place.
- Stored legs carry `air` when wind is in their time; the scheduler replaces it with the wind in force.
- Browser tests answer `/api/weather/*` inside the page with `tests/ui/weather-stub.mjs`.

## Practice margin and winter day

- `CNSSettings.practiceMargin` (`{enabled:false, pct:.15, legMin:10}`) is calibrated on 13 measured flights (Avinor, 2026; evidence in the comment in `settings.js`, pinned by `tests/js_practice.test.mjs`). It is applied ONCE, in `flight-model.js` (`legEnergyKwh`, `maxFlownLegKm`, `simulateTrip`); training circuits are exempt. `climbParams` and `modelLegKwh` stay the plain model. Each leg names its share (`marginKwh`, `marginMin`).
- Stored leg times (`legs[].flight_time_h`, `flightTimeH`) never contain the margin: `scheduler.js` adds `legMin` when it reads them. Any new code that stores engine times must subtract `marginMin`.
- `CNSSettings.winter` (`{enabled:false, chargeSlower:.5, capacityLoss:.1}`): the cold lowers power only in `effectiveChargePower` (call it once per charge; the cap per charger inside a multi-charger sum is `acceptanceKw`) and the usable battery only in `usableFraction` (`coldFraction(plane)` is its share).
- Read both through `practiceMargin()` and `winter()`: clamped, identity when off.
- What-if numbers: `CNSSettings.whatIf(patch, fn)` runs the engine under a temporary setting without storing it (synchronous only). Caches of computed results key on `CNSSettings.stamp()`.
- The band on screen is `UI.practice` in `static/ui/winter.js`. Winter and wind have their own topbar control and do not count in the Model chip; the margin does.
- A factor that changes numbers must also go into `CNSReport._factors` (PDF settings and workbook). `tblSettings` only grows at its right end.

## Expected traffic (visits)

A visit is a saved trip with `tripType: 'training'` plus `visit: true`: one airport, the aircraft lands after `trainingRangeKm`, charges to full and leaves. Other fields: `spread` (`even` | `peaks` | `auto`), `fleetMode: 'separate'`. Anything that branches on `tripType === 'training'` must check `visit` first; the role is `'visit'`, never `'training'`.

- Energy and time: `CNSFlight` flies a visit as an ordinary one-way leg (`_visitProfile` calls `simulateTrip`, still air). Put new leg factors in the ordinary leg code and visits follow. Never add a second formula.
- The day: `CNSScheduler.visitArrivals` spreads the LANDINGS of all types at an airport together. Those times are not stored: in `cns_schedule` a slot is `'spread'` (follows the spread), a number (moved by hand; the LANDING minute) or null (released). A changed number per day spreads again.
- Chargers: a visit uses the chargers that stand at the airport; where none is known, the charger made for it (`_visitBays`), so a small aircraft does not hold a megawatt unit. Route flights still take whichever charger finishes first.
- UI: `static/ui/visits.js` (`UI.visits`) holds the dialog, the Visits list on the airport card and the search for the number of chargers; `network.js` draws the table. `openTrip` on a visit opens the dialog, not the planner.
- PDF and XLSX: `totals.visitsPerDay` exists only when there are visits; without them reports and workbooks keep their text and columns.
- Tests: `tests/js_visits.test.mjs`, `tests/js_ui_visits.test.mjs`, `tests/test_visits.py`, UI scenario `visits`.

## Time windows (power and price per part of the day)

- Data: `cfg[ident].windows = [{ from, to, kw, eur }]`: minutes of the day, `kw` on the grid side (0 = no charging), `eur` per charged kWh, null = as usual, `from > to` crosses midnight. Only `CNSTariff` (`static/tariff.js`, pure) reads them; never use `cfg.windows` raw, share links can carry anything.
- Limits: `CNSScheduler.gridLimits()` gives a windowed airport `steps`, and `_dispatch` uses the step that holds at that minute. Windows that never bind leave the plan identical. A charge that cannot finish is cut at the horizon and carries `ph.short`; `smartAt(ident)` reports `windowMin` and `unfinished`.
- Revenue: always `UI.network.revOf(row)` / `priceOf(row)`, never `kwhAircraft * rate`. The report payload carries `airport.windows` only when there are windows; `economics.py` (`time_windows`, `average_price`) prices them for the PDF and the XLSX, so the three agree.
- `CNSSettings.hold(fn)` reads the settings once for a whole run. Wrap long calculations in it, and do not change settings inside.
- `static/ui/windows.js` saves an edit at once and redraws a moment later, so Tab and mouse clicks keep their place. Keep that when changing the card.
- `tests/xlsx_eval.py` works out the workbook's formulas for tests.

## Export to flight planning apps

`static/navfiles.js` (`CNSNavFiles`, pure, no DOM) writes the files: `route(chain, { back, via, created })` gives the points as flown, `gpx(route)` and `fpl(route)` the route files, `sites(assets, byIdent)` with `chargersGpx` / `chargersKml` the NRG2FLY charging airports. `static/ui/navexport.js` (`CNSUI.navexport`) decides which route goes out (`planned()` returns `{ route }` or `{ why }`), fills the Export menu when it opens and downloads the file. Links to the format documentation are at the top of `navfiles.js`.

- The FPL schema is strict: identifiers `[A-Z0-9]{1,12}`, comment and route name `[A-Z0-9 /]{1,25}`, every place once in the waypoint table, at most 300 route points. GPX longitudes run from -180 up to, not including, 180. ForeFlight only takes KML names of one word in capitals.
- After a change to the format, validate the output against the real schemas (`xmllint --schema`); the unit tests check well-formedness and element order only.
- Every file must keep the "Not for navigation" note. No live charger status in a file.
- A route the aircraft cannot fly as planned is not exported.
- Tests: `tests/js_navfiles.test.mjs`, `tests/js_navexport.test.mjs`, `node tests/ui/run.mjs navexport`.

## Public aircraft catalogue (`/catalog`)

`/catalog` is public (no login, no cookies) and server-rendered: `catalog_page.py` (data and wording), `templates/catalog.html`, `static/catalog.css`, `static/catalog.js` (filters, sorting, list view, detail dialog; the page is complete without it).

- **`catalog_page.PUBLIC_FIELDS` is a whitelist.** A new column from the Notion sync stays private until it is added there. `source` holds internal notes and must never be shown; only a yes/no ("is the battery our estimate?") is read from it. `tests/test_catalog_page.py` guards this.
- All wording and number formatting happens in Python; `catalog.js` only shows, hides, sorts and clones what the server wrote.
- The page is cached per worker with `simulator.planes` (the list object) as key, so a sync refreshes it by itself. Template edits need a server restart.
- Small photos: `/plane-images/card/<aircraft>-<480|960>.webp` and `-1200.jpg`, made on first use in `data/plane_images_small/` (safe to delete). They are requested by aircraft id, never by file name.
- What people type in Notion (names, status, confidence, seats, photo) is now visible to everybody within one sync.
- Browser check: `node tests/ui/run.mjs catalog`.
- The working note decides one thing: which figures are ours. A sentence with estimate, assumption, derived, calculated, guess, placeholder, entered, not published or user-provided figures marks every figure it names as "our estimate". Write one claim per sentence in Notion. The note itself is never shown.

## Redraws in the rail

A redraw that comes later than the edit (a fetch, a timer, a background search) calls `UI.windows.redraw()`, not `UI.render()`: the latter takes the focus and what is being typed. A number field that saves on change sets `t.dataset.done = t.value` before that redraw. Use `UI.visits.unit(trips, n)` or `UI.visits.counts(trips, flights)` for any "per day" text.
