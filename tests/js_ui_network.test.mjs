/*
 * The network screen as it is drawn (static/ui/network.js, visits.js, windows.js, winter.js, timeline.js, palette.js,
 * wind.js, report.js) on the real engines and the fixture catalog, with a stub document: what stands in the header, the
 * ledger, the airport card and the timeline, what the controls save, and that nothing stored reaches the page as HTML.
 * Run:  node --test tests/js_ui_network.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict'; import { test } from 'node:test';
import { loadStack } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const CHARGERS = JSON.parse(read('chargers.json')), PLANES = [...JSON.parse(read('tests', 'fixtures', 'planes.fixture.json')),
  { id: 'nine', name: 'Nine-seater', oem: 'Test', type: 'CTOL', battery_kwh: 600, range_km: 540, speed_kmh: 350, regime: 'IFR+reserves', range_incl_reserves: true, default_charger_id: 'dc_1000' }];   // flies its battery empty: its range leaves the reserves out
const APS = [['EHLE', 'Lelystad Airport', 52.46, 5.52], ['EDWI', 'Wilhelmshaven Airport', 53.50, 8.05], ['EHGG', 'Groningen Airport', 53.12, 6.58]]
  .map(([ident, name, latitude_deg, longitude_deg]) => ({ ident, name, latitude_deg, longitude_deg, type: 'medium_airport', municipality: name.split(' ')[0], iso_country: 'NL' }));
const MIX = [['vaeridion', 1], ['beta_plane', 3], ['pipistrel_velis', 10]];
const text = h => String(h).replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\u00a0/g, ' ').replace(/\s+/g, ' ').replace(/ ([,.:;)])/g, '$1').trim();

/** The shell without a browser. `el(sel)` is the stub behind a selector, `fire(type, target, more)` runs the listeners. */
function shell(settings) {
  const S = loadStack(), els = {}, on = {}, late = [], doc = { body: null, readyState: 'loading', activeElement: null };
  const node = sel => { const cls = new Set(), at = {}; return { sel, id: sel.slice(1), dataset: {}, style: { setProperty() {} }, value: '', innerHTML: '', textContent: '', hidden: false, isConnected: true, clientWidth: 980, offsetHeight: 200, scrollTop: 0,
    classList: { add: c => cls.add(c), remove: (...c) => c.forEach(x => cls.delete(x)), contains: c => cls.has(c), toggle: (c, v) => ((v === undefined ? !cls.has(c) : v) ? cls.add(c) : cls.delete(c)) },
    setAttribute: (k, v) => { at[k] = String(v); }, getAttribute: k => at[k] ?? null, removeAttribute: k => { delete at[k]; }, appendChild(b) { this.button = b; }, append() {}, addEventListener() {}, contains(x) { return x === this || !!x && x.inside === this; },
    querySelector: () => node('#x'), querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, left: 0, width: 740, height: 20 }), closest(q) { return q.split(',').some(x => x.trim() === this.sel) ? this : null; }, matches: () => false, focus() { doc.activeElement = this; }, blur() {}, select() {}, after() {}, remove() {}, firstChild: {} }; };
  const el = sel => els[sel] || (els[sel] = node(sel)); doc.body = node('body');
  Object.assign(doc, { querySelector: q => /^#[\w-]+$/.test(q) ? el(q) : /^#visRows tr/.test(q) ? node('#tr') : null, querySelectorAll: q => q === '.dd' ? ['#windDd', '#winterDd', '#mapDd', '#shareDd', '#expDd', '#helpDd'].map(el) : [], getElementById: id => el('#' + id), createElement: () => { const b = node('#new'); b.addEventListener = (t, f) => { b.run = f; }; return b; },
    addEventListener: (t, f) => (on[t] = on[t] || []).push(f) });
  Object.assign(S, { document: doc, location: { search: '' }, innerHeight: 900, performance, CSS: { escape: s => s }, WeakMap, setTimeout: f => { late.push(f); return late.length; }, clearTimeout() {}, addEventListener() {}, CNS_DATA: { planes: PLANES, chargers: CHARGERS }, CNSChargers: { get: () => null } });
  S.CNSState.KEYS.units = 'cns_units'; S.CNSState.getRaw = k => S.localStorage.getItem(k); S.CNSState.notify = () => {};
  const run = f => vm.runInContext(read('static', f), S);
  ['weather.js', 'units.js', 'tariff.js', 'charging.js', 'sites.js', 'ui/app.js', 'ui/live.js', 'ui/weather.js', 'ui/windows.js', 'ui/network.js', 'ui/visits.js', 'ui/timeline.js', 'ui/palette.js', 'ui/wind.js', 'ui/winter.js', 'ui/report.js'].forEach(run);
  const UI = S.CNSUI, calls = { drawNet: 0 }; UI.map = { drawNet() { calls.drawNet++; }, fitNet() {}, fit() {}, showRoute() {}, hideRoute() {}, drawAlternates() {} }; UI.plan = { render() {}, onFormChange() {} };
  S.CNSSettings.reset(); if (settings) S.CNSSettings.save(settings); UI._setAirports(APS); S.CNSScheduler.init({ chargers: S.CHARGERS_BY_ID }); UI.S.mode = 'network'; UI.S.windDrift = false;   // no canvas here
  const T = { S, UI, el, doc, calls, run,
    fire: (type, target, more) => (on[type] || []).forEach(f => f(Object.assign({ target, preventDefault() {}, stopImmediatePropagation() {} }, more))),
    later: () => { for (let i = 0; late.length && i < 500; i++) late.shift()(); },   // the timers, now
    put: (trips, cfg) => { S.localStorage.setItem('cns_folder', JSON.stringify(trips)); S.localStorage.setItem('cns_airport_cfg', JSON.stringify(cfg || {})); S.localStorage.removeItem('cns_schedule'); S.CNSScheduler.runGlobal(); },
    draw: filter => { if (filter != null) { UI.S.filter = filter; UI.S.openAp = filter ? { [filter]: true } : {}; } UI.render(); return T.rail(); },
    rail: () => el('#railBody').innerHTML, row: (ident, R) => (R || UI.network.rows()).find(a => a.ident === ident) };
  return T;
}
const visits = (T, rows, spread, at) => rows.map(([id, n, km], i) => T.UI.visits.makeTrip(T.UI.byId()[at || 'EHLE'], { planeId: id, n, per: 'day', km: km || T.UI.visits.defaultKm(PLANES.find(p => p.id === id)) }, spread || 'even', 'v' + i));
const route = (T, from, to, planeId, n, more) => { const p = PLANES.find(x => x.id === planeId), a = T.UI.byId()[from], b = T.UI.byId()[to], c = T.S.CHARGERS_BY_ID[p.default_charger_id];
  return T.S.CNSRecompute.recomputeFlight(Object.assign({ id: `r-${from}-${to}`, planeId, planeName: p.name, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh, tripType: 'retour', freqN: n, freqUnit: 'day', fleetMode: 'separate', multiLeg: false, stops: [], flightTimeH: .5,
    chargerId: c.id, chargerName: c.name, chargerPower: c.power_kw, originIdent: from, originName: a.name, originLat: a.latitude_deg, originLon: a.longitude_deg, destIdent: to, destName: b.name, destLat: b.latitude_deg, destLon: b.longitude_deg }, more), { allAirports: APS, allowedTypes: ['medium_airport'], allowedIdents: new Set(), planeFor: () => p, availableRangeKm: () => null, routingOptions: {} }); };
const input = (data, value, was) => ({ dataset: data, value, defaultValue: was || '', isConnected: true, type: 'number', matches: q => /number/.test(q), closest: () => null, getBoundingClientRect: () => ({ top: 500 }) });

// ---- a redraw that comes later than the edit (manager-1) ----
test('while the chargers are worked out again, the last answer stays in place, and its button waits', () => {
  const T = shell(), limited = { EHLE: { gridLimitKw: 300 } }; T.put(visits(T, MIX, 'peaks'), limited);
  const first = T.draw('EHLE'); assert.match(text(first), /Working out how many chargers this traffic needs/); T.later();
  const known = T.rail(), box = h => (/<div class="size[^]*?<\/table>/.exec(h) || [''])[0]; assert.match(text(known), /Longest wait/); assert.match(known, /sm p" data-act="useN"/);
  T.S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHLE: { gridLimitKw: 310 } })); const again = T.draw();
  assert.match(again, /class="size wait" aria-busy="true"/); assert.match(text(again), /Chargers needed updating…/); assert.match(again, /sm p" disabled data-act="useN"/); assert.doesNotMatch(text(again), /Working out/);
  assert.equal((box(again).match(/<tr>/g) || []).length, (box(known).match(/<tr>/g) || []).length, 'as many rows as before: nothing under it moves');
  T.later(); assert.doesNotMatch(T.rail(), /aria-busy/);
});
test('a late redraw waits for whoever types in the rail, and comes when the field is left', () => {
  const T = shell(); let n = 0; const render = T.UI.render; T.UI.render = () => { n++; render(); }; T.put(visits(T, MIX));
  for (const data of [{ act: 'gridLimit', ap: 'EHLE' }, { act: 'tripFreq', id: 'v0' }, { win: 'kw', ap: 'EHLE', i: '0' }]) {
    n = 0; const f = input(data, '30', '10'); T.doc.activeElement = f; T.UI.windows.redraw(); T.later(); assert.equal(n, 0, JSON.stringify(data));
    f.value = '10'; T.doc.activeElement = null; T.fire('focusout', f); T.later(); assert.equal(n, 1, 'typed back and left: the redraw that was due comes'); }
});
test('a late redraw leaves a time field alone from its first key on, and comes when it is left', () => {
  const T = shell(); let n = 0; const render = T.UI.render; T.UI.render = () => { n++; render(); }; T.put(visits(T, MIX));
  const f = Object.assign(input({ win: 'from', ap: 'EHLE', i: '0' }, '07:00', '07:00'), { type: 'time', matches: () => false }); T.doc.activeElement = f; T.UI.windows.redraw(); T.later(); assert.equal(n, 1, 'nobody is typing yet');
  T.fire('keydown', f, { key: 'Tab' }); T.UI.windows.redraw(); T.later(); assert.equal(n, 1, 'on the minutes now'); T.doc.activeElement = null; T.fire('focusout', f); T.later(); assert.equal(n, 2);
});
test('a grid limit or a number of visits that is taken is drawn at once, and saved', () => {
  const T = shell(); T.put(visits(T, MIX)); T.draw('EHLE');
  const lim = input({ act: 'gridLimit', ap: 'EHLE' }, '500'); T.doc.activeElement = lim; T.fire('change', lim); T.later();
  assert.equal(T.S.CNSDemand.loadCfg().EHLE.gridLimitKw, 500); assert.match(T.rail(), /value="500" data-act="gridLimit"/);
  const freq = input({ act: 'tripFreq', id: 'v2' }, '4', '10'); T.doc.activeElement = freq; T.fire('change', freq); T.later(); assert.match(text(T.rail()), /8 visits \/ day/);
});

// ---- the words on the airport card (manager-4, manager-11) ----
test('an airport with routes and visits: what the chargers cause is a delay, not a wait', () => {
  const T = shell(), mix = visits(T, [['vaeridion', 1], ['beta_plane', 3], ['pipistrel_velis', 10]], 'peaks'), home = route(T, 'EHLE', 'EDWI', 'beta_plane', 6);
  T.UI.S.waitOk = 5; T.put(mix); T.draw('EHLE'); T.later(); const own = text(T.rail());
  assert.match(own, /Aircraft wait up to \d:\d\d h for a charger here\./); assert.match(own, /Longest wait/); assert.match(own, /Wait per day/);
  T.put([...mix, home]); T.draw('EHLE'); T.later(); const both = text(T.rail());
  assert.match(both, /Aircraft wait or leave up to \d:\d\d h later: no charger is free\./); assert.match(both, /longest delay under/); assert.match(both, /Longest delay/); assert.match(both, /Delay per day/); assert.doesNotMatch(both, /[Ll]ongest wait|Wait per day/);
});
test('the line under the grid limit says which part of the extra time the time windows cause', () => {
  const T = shell(), cfg = { gridLimitKw: 500 }, note = () => text((/class="glim-note num">([^]*?)<\/div>/.exec(T.draw('EHLE')) || [])[1] || '');
  T.put(visits(T, MIX, 'peaks'), { EHLE: cfg }); assert.match(note(), /charging \+[\d:]+ (min|h) \/ day$/);
  T.put(visits(T, MIX, 'peaks'), { EHLE: { ...cfg, windows: [{ from: 1020, to: 1140, kw: 150, eur: null }] } }); const sm = T.S.CNSScheduler.smartAt('EHLE'); assert.ok(sm.windowMin >= 0.5 && sm.windowMin < sm.addedMin - 1, JSON.stringify(sm));
  assert.ok(note().endsWith(`charging +${T.UI.fmt.min(sm.addedMin)} / day, of which ${T.UI.fmt.min(sm.windowMin)} by the time windows`), note());
});

// ---- the practice margin and winter on visits (manager-6, manager-8, manager-9, visitor-11) ----
const energy = T => (/<div class="tiles t4">\s*<div>([^]*?)<\/div>\s*<div><div class="cap">Peak/.exec(T.draw('EHLE')) || [])[1] || '';
test('with the margin on the energy says so, also at an airport with only visits, on a line that may wrap', () => {
  const T = shell({ practiceMargin: { enabled: true } }); T.put(visits(T, MIX)); assert.match(energy(T), /<div class="s prac num">incl\. 15 % margin<\/div>/);
  T.put([route(T, 'EHLE', 'EDWI', 'beta_plane', 4)]); assert.match(energy(T), /<div class="s prac num">incl\. 15 % margin<\/div>/);
  T.put([route(T, 'EHLE', 'EHLE', 'pipistrel_velis', 4, { tripType: 'training' })]); assert.doesNotMatch(energy(T), /margin/, 'a training circuit has no margin');
});
test('visits that are too far drop out of the figures: the header says how many, of how many', () => {
  const T = shell(), far = visits(T, [['vaeridion', 2, 2000], ['beta_plane', 3], ['pipistrel_velis', 10]]); assert.equal(far[0].feasible, false); T.put(far);
  for (const at of ['EHLE', '']) assert.match(text((/<div class="ph">[^]*?<div class="tools">/.exec(T.draw(at)) || [''])[0]), /2 of 15 visits too far on one charge: not in these figures/);
  T.put(visits(T, MIX)); assert.doesNotMatch(text(T.draw('EHLE')), /too far/);
});
test('visits that the margin puts out of reach: no band without its full 15 %, words about visits, a mark on the row', () => {
  const T = shell(), rows = [['nine', 1, T.UI.visits.reachKm(PLANES.find(x => x.id === 'nine')) - 5], ['beta_plane', 3], ['pipistrel_velis', 10]]; T.put(visits(T, rows));
  const h = T.draw('EHLE'); assert.doesNotMatch(energy(T), /up to/, 'its charge stops at a full battery, so the band would fall short');
  assert.match(text(h), /Tight in practice: with 15 % extra, 1 aircraft type would be too far on one charge\./); assert.doesNotMatch(text(h), /route has/);
  const marks = [...h.matchAll(/<div class="fl [^]*?<\/small>/g)].map(m => /tight.in.practice/.test(m[0])); assert.deepEqual(marks, [true, false, false]);
  T.put(visits(T, [['beta_plane', 3, 370], ['pipistrel_velis', 10]])); assert.match(text(energy(T)), /up to \d+ kWh in practice/, 'tight, but it still charges the full 15 % more'); assert.match(text(T.draw('EHLE')), /1 aircraft type would be too far/);
  T.put([...visits(T, rows), route(T, 'EHLE', 'EDWI', 'beta_plane', 1)]); assert.match(text(T.draw('EHLE')), /1 aircraft type would be too far on one charge\./);
});

// ---- the figures of one airport ----
test('the four figures of an airport: short labels, "per day" with the figure', () => {
  const T = shell(), four = () => [...(/<div class="tiles t4">([^]*?)<div class="ntool">/.exec(T.draw('EHLE')) || [])[1].matchAll(/class="cap">([^<]*)<\/div><div class="v num">(.*?)<\/div>/g)].map(m => `${m[1]}: ${text(m[2])}`);
  T.put(visits(T, MIX)); assert.deepEqual(four().map(x => x.replace(/[\d.,:]*\d/g, 'N')), ['Energy: N kWh / day', 'Peak load: N kW', 'Charging: N h / day', 'Revenue: €N / day']);
  T.S.CNSSettings.save({ chargerEfficiency: { enabled: true } }); assert.deepEqual(four().map(x => x.split(':')[0]), ['Energy (grid)', 'Peak (grid)', 'Charging', 'Revenue']);
});

// ---- one meaning of "flights" (manager-10) ----
test('an airport with routes and visits counts aircraft, not flights; the timeline keeps the two apart', () => {
  const T = shell(), mix = visits(T, MIX), home = route(T, 'EHLE', 'EDWI', 'beta_plane', 4), unit = id => new RegExp(`data-ap="${id}"><button>[^]*?<span class="st num">([^]*?)<\\/span>`).exec(T.rail()), of = id => text((unit(id) || [])[1]);
  const drawer = () => T.el('#drawerSub').textContent.replace(/\u00a0/g, ' ');
  T.put([...mix, home]); T.draw(''); assert.equal(of('EHLE'), '18 aircraft / day'); assert.equal(of('EDWI'), '4 flights / day');
  assert.match(drawer(), /^18 aircraft · 2 airports · 4 flights \/ day · 14 visits \/ day · peak load /);
  T.put(mix); T.draw(''); assert.equal(of('EHLE'), '14 visits / day'); assert.match(drawer(), /^14 aircraft · 1 airport · 14 visits \/ day · peak load /);
  T.put([home]); T.draw(''); assert.equal(of('EHLE'), '4 flights / day'); assert.match(drawer(), /^4 aircraft · 2 airports · 4 flights \/ day · peak load /);
  T.UI.modal.open = h => { T.dialog = h; }; T.put([...mix, home]); T.UI.report.pick(); assert.match(text(T.dialog), /EHLE Lelystad 18 aircraft \/ day/); assert.match(text(T.dialog), /EDWI Wilhelmshaven 4 flights \/ day/);
});

// ---- Clear all (manager-12) ----
test('Clear all clears the settings of the airports and the moved times too, and Undo brings all of it back', () => {
  const T = shell(), mix = visits(T, MIX), cfg = { EHLE: { gridLimitKw: 300, windows: [{ from: 780, to: 900, kw: 0, eur: null }] } }, sched = { v1: [500, 600, 700] }; T.put(mix, cfg); T.S.localStorage.setItem('cns_schedule', JSON.stringify(sched)); T.draw('');
  const keys = ['cns_folder', 'cns_airport_cfg', 'cns_schedule'], now = () => keys.map(k => JSON.parse(T.S.localStorage.getItem(k) || 'null')), was = now(), btn = T.el('#clearBtn'); btn.dataset.act = 'clear'; btn.closest = q => /^\[data-act\]/.test(q) ? btn : null;
  T.fire('click', btn); assert.equal(now()[0].length, 0); assert.deepEqual(now()[1], {}); T.put(mix, now()[1]); assert.ok(Math.round(T.row('EHLE').peak) > 300, 'the same traffic again: no old limit on it');
  T.S.localStorage.setItem('cns_folder', '[]'); T.S.localStorage.removeItem('cns_schedule'); T.el('#toast').button.run(); assert.deepEqual(now(), was);
});

// ---- the timeline (manager-13) ----
test('a power label stands whole in its block or not at all, clear of the hatching', () => {
  const T = shell({ winter: { enabled: true } }), blocks = w => { T.el('#gantt').clientWidth = w; T.draw('EHLE'); return [...T.el('#gantt').innerHTML.matchAll(/<div class="blk chg" style="left:[\d.]+%;width:([\d.]+)%"[^>]*>([^<]*)(?:<i class="sl" style="width:([\d.]+)%)?/g)].map(m => ({ px: (w - 240) * m[1] / 100 * (1 - (m[3] || 0) / 100), t: m[2] })); };
  T.put([route(T, 'EHLE', 'EDWI', 'beta_plane', 4, { flightTimeH: 2.4 }), ...visits(T, MIX)]);
  for (const cfg of [{}, { EHLE: { gridLimitKw: 200 } }]) { T.S.localStorage.setItem('cns_airport_cfg', JSON.stringify(cfg));
    for (const w of [700, 800, 960, 1400]) { const b = blocks(w), bad = b.filter(x => x.t && x.px < x.t.length * 5.8 + 8); assert.ok(b.length > 10); assert.deepEqual(bad, [], `${w} px wide`); } }
  assert.ok(blocks(1400).some(x => /kW/.test(x.t)), 'room enough: the label is there'); assert.match(T.el('#gantt').innerHTML, /class="blk fly"[^>]*>→ /, 'the route on a flight stays as it was');
});

// ---- the palette and the topbar menus (visitor-9, visitor-10) ----
const labels = (T, q) => T.UI.palette.items(q).map(x => `${x.g}: ${text(x.label)}`);
test('the search finds the new controls by the words on their buttons, before airports with that name', () => {
  const T = shell(); T.UI._setAirports([...APS, ...['Winter Beach Airport', 'Windsor Airport', 'Practice Field'].map((name, i) => ({ ident: 'KX0' + i, name, latitude_deg: 27.7, longitude_deg: -80.5, type: 'small_airport', municipality: '', iso_country: 'US' }))]);
  T.S.localStorage.setItem('cns_folder', '[]');
  for (const [q, key, name] of [['winter', 'winter', 'Winter'], ['practice', 'practiceMargin', 'Practice margin']]) {
    assert.equal(labels(T, q)[0], `Actions: ${name}: turn on`); assert.ok(labels(T, q).some(l => l.startsWith('Airports:')), 'the airports are still there');
    const was = T.S.CNSSettings.loadAll()[key]; T.UI.palette.items(q)[0].run(); const now = T.S.CNSSettings.loadAll()[key]; assert.deepEqual({ ...now }, { ...was, enabled: true }, key);
    assert.equal(labels(T, q)[0], `Actions: ${name}: turn off`); T.UI.palette.items(q)[0].run(); assert.equal(T.S.CNSSettings.loadAll()[key].enabled, false); }
  assert.deepEqual([...labels(T, 'wind')].slice(0, 2), ['Actions: Weather: fly in the forecast wind', 'Actions: Wind by hand: turn on']); T.UI.palette.items('wind')[1].run(); assert.equal(T.S.CNSSettings.loadAll().wind.enabled, true);
  assert.equal(labels(T, 'wind')[0], 'Actions: Wind by hand: turn off'); T.UI.palette.items('wind')[0].run(); assert.equal(T.S.CNSSettings.loadAll().wind.enabled, false);
  assert.equal(labels(T, 'weather')[0], 'Actions: Weather: fly in the forecast wind'); T.UI.palette.items('weather')[0].run(); assert.equal(T.S.CNSSettings.loadAll().wind.mode, 'live');
  assert.equal(labels(T, 'weather')[0], 'Actions: Weather: turn the forecast off'); T.UI.palette.items('weather')[0].run(); assert.equal(T.S.CNSSettings.loadAll().wind.enabled, false); assert.equal(T.S.CNSSettings.loadAll().wind.mode, undefined);
  assert.match(labels(T, 'margin').join(), /Practice margin: turn on/); assert.match(labels(T, 'visits').join(), /Actions: Expected traffic \(visits\)/); assert.match(labels(T, 'expected')[0], /Expected traffic/);
  assert.ok(!labels(T, '').some(l => /turn on/.test(l)), 'the list without a word stays as it was');
});
test('Escape closes an open topbar menu and gives the focus back; Wind closes with its own button', () => {
  const T = shell(), open = id => T.el(id).classList.contains('open');
  for (const [btn, dd] of [['#mapBtn', '#mapDd'], ['#shareBtn', '#shareDd'], ['#expBtn', '#expDd'], ['#helpBtn', '#helpDd'], ['#windBtn', '#windDd'], ['#winterBtn', '#winterDd']]) {
    T.fire('click', T.el(btn)); assert.ok(open(dd), btn); T.fire('click', T.el(btn)); assert.ok(!open(dd), `${btn} a second time`);
    T.fire('click', T.el(btn)); assert.ok(open(dd), btn); T.doc.activeElement = null; T.fire('keydown', T.el('#x'), { key: 'Escape' }); assert.ok(!open(dd), `Escape on ${dd}`); assert.equal(T.doc.activeElement, T.el(btn), `focus back on ${btn}`);
    T.fire('click', T.el(btn)); assert.ok(open(dd), `${btn} opens again`); T.fire('click', T.el('#elsewhere')); assert.ok(!open(dd), 'a click elsewhere'); T.fire('click', T.el(btn)); assert.ok(open(dd), `${btn} after a click elsewhere`); T.fire('click', T.el('#elsewhere')); }
  assert.equal(T.el('#windBtn').getAttribute('aria-expanded'), 'false');
});

// ---- the popup of an airport (visitor-12) ----
test('the popup of an airport found by its name shows the charger status of an NRG2FLY site', () => {
  const T = shell(); T.S.CNSGL = { L: { popup: () => { const p = { setLatLng: () => p, setContent: h => { T.popup = h; return p; }, openOn() {} }; return p; } }, supported: () => true, map: () => T.gl };
  const layer = { addTo: () => layer, clearLayers() {}, addLayer() {}, eachLayer() {} }, L = T.S.CNSGL.L; L.layerGroup = () => layer; L.marker = () => layer; L.divIcon = () => ({}); layer.bindPopup = () => layer;
  T.gl = { ml: { addControl() {}, getLayer: () => null }, createPane: () => ({ style: {} }), on() {}, whenReady() {}, flyTo() {}, getZoom: () => 6 }; T.S.maplibregl = {};
  T.UI.assets = () => ({ EHLE: { icao: 'EHLE', name: 'Lelystad', status: 'operational', plugs: [{ label: 'Plug 1', connector: 'CCS2', power_kw: 22 }], live: { locations: [{ use: 'aircraft' }] } } });
  T.run('ui/map.js'); T.UI.map.init(); T.UI.map.flyTo(T.UI.byId().EHLE); T.later();
  assert.match(T.popup, /data-lv="pane" data-id="EHLE"/); assert.match(text(T.popup), /On site Checking live status… Departure Destination Stop$/);
  T.UI.live.take({ airports: { EHLE: { provider: 'Tap Electric', asOf: new Date().toISOString(), ageSec: 0, chargers: [{ id: '1', label: 'Plug 1', use: 'aircraft', status: 'free' }] } } }, Date.now()); T.UI.map.flyTo(T.UI.byId().EHLE); T.later(); assert.match(text(T.popup), /1 of 1 aircraft charger free now/);
  T.UI.map.flyTo(T.UI.byId().EHGG); T.later(); assert.doesNotMatch(T.popup, /data-lv|On site/, 'not at an airport without a site');
});

// ---- nothing stored reaches the page as HTML ----
const BAD = '"><img src=x onerror="pwn()">\'<b>';
/** Every place in a trip or a setting that holds a value, as a path. */
const paths = (v, at = []) => v && typeof v === 'object' ? Object.keys(v).flatMap(k => paths(v[k], [...at, k])) : [at];
const poison = (v, at) => { const c = structuredClone(v); at.slice(0, -1).reduce((o, k) => o[k], c)[at.at(-1)] = BAD; return c; };
test('a stored network with hostile values in any field draws text, not HTML', () => {
  const T = shell(), out = []; T.UI.modal.open = h => out.push(h); T.S.L = { map: () => ({ setView() { return this; }, remove() {}, stop() {} }), tileLayer: () => ({ addTo() {} }) };
  const stop = { ident: 'EDWI', name: 'Wilhelmshaven', lat: 53.5, lon: 8.05 }, legs = route(T, 'EHLE', 'EHGG', 'beta_plane', 2, { tripType: 'one-way', multiLeg: true, stops: [stop] });
  legs.charges = legs.charges && legs.charges.length ? legs.charges : [{ at_index: 1, ident: 'EDWI', name: 'W', lat: 53.5, lon: 8.05, energy_kwh: 40, role: 'stop' }];
  const trips = [...visits(T, [['beta_plane', 3]]), route(T, 'EHLE', 'EDWI', 'beta_plane', 2), legs, { ...route(T, 'EHLE', 'EHLE', 'pipistrel_velis', 2, { tripType: 'training' }), chargerOverride: 'dc_22' }];
  const cfg = { EHLE: { chargers: ['dc_320', 'dc_22'], gridLimitKw: 300, targetDepartureSoc: .9, windows: [{ from: 780, to: 900, kw: 100, eur: .4 }] } };
  const look = (folder, settings, what) => {
    out.length = 0; T.put(folder, settings); T.UI.S.socOpen = { EHLE: true, [BAD]: true };
    for (const at of ['', 'EHLE', BAD]) { T.draw(at); T.later(); out.push(T.rail(), T.el('#gantt').innerHTML, T.el('#focChip').innerHTML, T.el('#railFoot').innerHTML); }
    T.UI.report.pick(); T.UI.visits.open('EHLE'); T.later(); out.push(T.el('#visRows').innerHTML); const b = T.el('#replayBtn'); b.dataset = { act: 'replay', ap: BAD }; b.closest = q => /^\[data-act\]/.test(q) ? b : null; T.fire('click', b); T.UI.modal.close();
    const hit = out.find(h => h.includes('<img src=x')); assert.ok(!hit, `${what}: ${hit && hit.slice(Math.max(0, hit.indexOf('<img src=x') - 120), hit.indexOf('<img src=x') + 40)}`); };
  look(trips, cfg, 'clean'); let n = 0; const threw = [];
  trips.forEach((t, i) => paths(t).forEach(at => { n++; const what = `trip ${i} ${at.join('.')}`; try { look(trips.map((x, k) => k === i ? poison(x, at) : x), cfg, what); } catch (e) { if (e.code === 'ERR_ASSERTION') throw e; threw.push(`${what}: ${e.message}`); } }));
  paths(cfg.EHLE).forEach(at => { n++; const what = `settings ${at.join('.')}`; try { look(trips, { EHLE: poison(cfg.EHLE, at) }, what); } catch (e) { if (e.code === 'ERR_ASSERTION') throw e; threw.push(`${what}: ${e.message}`); } });
  look(trips, { ...cfg, [BAD]: cfg.EHLE }, 'settings of a hostile code'); assert.ok(n > 100, `${n} fields`); assert.deepEqual(threw, []);
});

// ---- chargers on site (static/sites.js) on the airport card ----
const EHSE = { ident: 'EHSE', name: 'Breda Airport', latitude_deg: 51.555, longitude_deg: 4.552, type: 'medium_airport', municipality: 'Breda', iso_country: 'NL' }, RULED = t => ({ ...t, rule: 'site' });
const sited = () => { const T = shell(); T.UI._setAirports([...APS, EHSE]); T.S.CNSSites.load(JSON.parse(read('airports', 'airport_chargers.json'))); return T; }, act = (act, ap) => { const t = { dataset: { act, ap }, classList: { contains: () => false }, closest: q => (/data-act/.test(q) ? t : null) }; return t; };
test('a last charge that ends days later says how many', () => {
  const T = sited(), ends = (trips, id) => { T.put(trips); T.draw(id); T.later(); return text(/Last charge ends<\/td>(.*?)<\/tr>/.exec(T.draw(id))[1]).split(/ (?=\d\d:)/); };
  const slow = ends(visits(T, [['vaeridion', 3]], 'even', 'EHSE'), 'EHSE'); assert.match(slow[0], /^\d\d:\d\d \+2$/, 'three on one 22 kW: ' + slow); assert.match(slow[1], /^\d\d:\d\d$/);
  for (const e of [...slow, ...ends(visits(T, [['beta_plane', 2]], 'even', 'EHSE'), 'EHSE'), ...ends(visits(T, [['vaeridion', 9]], 'even', 'EHSE'), 'EHSE')]) assert.match(e, /^([01]\d|2[0-3]):[0-5]\d( \+[1-9]\d*)?$/, 'a time of day: ' + e);
});
test('a day that runs over with nobody waiting is not called a delay of 0:00', () => {
  const T = sited(); T.put([...visits(T, [['pipistrel_velis', 4]]), RULED(route(T, 'EHGG', 'EHLE', 'beta_plane', 1, { tripType: 'one-way', chargerAt: { EHLE: 'dc_22' }, flightTimeH: 1 }))]); T.S.localStorage.setItem('cns_schedule', JSON.stringify({ _v: 2, 'r-EHGG-EHLE': [22 * 60] }));
  T.draw('EHLE'); T.later(); assert.match(text(T.draw('EHLE')), /Even with \d+ chargers the last charge ends at 04:\d\d \+1, past 23:00: spread the flights or use a faster charger\./); assert.doesNotMatch(T.rail(), /0:00&nbsp;h:/);
});
test('+ Add charger: the one made for the largest aircraft that charges here, not for one that only departs', () => {
  const T = sited(), add = trips => { T.put(trips); T.draw('EHLE'); T.fire('click', act('fleetAdd', 'EHLE')); return T.S.CNSDemand.loadCfg().EHLE.chargers.slice(5); }, off = RULED(route(T, 'EHLE', 'EHGG', 'vaeridion', 1, { tripType: 'one-way' }));
  assert.deepEqual([...add([RULED(route(T, 'EHGG', 'EHLE', 'pipistrel_velis', 4, { tripType: 'one-way' })), off])], ['dc_22']); assert.deepEqual([...add([off])], ['dc_1000'], 'nothing charges here: any of them');
  assert.deepEqual([...add([RULED(route(T, 'EHGG', 'EHLE', 'pipistrel_velis', 4, { tripType: 'one-way' })), RULED(route(T, 'EHLE', 'EHGG', 'vaeridion', 1))])], ['dc_1000'], 'a return charges at home');
});
test('a plug that does not fit is said on the airport card, and Chargers needed does not call that charger enough', () => {
  const T = sited(), one = 'The plug at EHSE is GB/T, the Alia CX300 has CCS. Check for an adapter or add another charger.', card = (trips, cfg) => { T.put(trips, cfg); T.draw('EHSE'); T.later(); return text(T.draw('EHSE')); };
  const visit = card(visits(T, [['beta_plane', 1]], 'even', 'EHSE')); assert.ok(visit.includes(one), visit); assert.match(visit, /The 1 charger here keeps the longest wait under 15 min, but the plug does not fit the Alia CX300\./);
  const flight = card([RULED(route(T, 'EHGG', 'EHSE', 'beta_plane', 1, { tripType: 'one-way' }))]); assert.ok(flight.includes(one), 'a route too');
  assert.doesNotMatch(card(visits(T, [['beta_plane', 1]], 'even', 'EHSE'), { EHSE: { chargers: ['site_gbt_22', 'dc_320'] } }), /plug/, 'one that fits stands next to it');
  assert.doesNotMatch(card(visits(T, [['pipistrel_velis', 2], ['vaeridion', 1]], 'even', 'EHSE')), /plug/, 'it fits, or its plug is not known');
  assert.doesNotMatch(card([RULED(route(T, 'EHSE', 'EHGG', 'beta_plane', 1, { tripType: 'one-way' }))]), /plug/, 'it only departs here');
});
test('opened from a link where no charger was known, while one stands there now: said on the card, with the way to it', () => {
  const T = sited(), list = visits(T, [['pipistrel_velis', 2]], 'even', 'EHSE'), src = h => text(/<span class="os-src">.*?<\/span>/.exec(h)[0]); T.put(list, { EHSE: { site: [] } }); let h = T.draw('EHSE');
  assert.deepEqual([...T.row('EHSE').fleetIds], ['dc_22']); assert.equal(src(h), 'Assumed'); assert.ok(text(h).includes('There now: 1 × GB/T 22 kW. Use what stands there now'), text(h));
  T.fire('click', act('fleetNow', 'EHSE')); h = T.draw('EHSE'); assert.deepEqual([...T.row('EHSE').fleetIds], ['site_gbt_22']); assert.equal(src(h), 'On site today'); assert.doesNotMatch(text(h), /There now/);
  T.put(list, { EHSE: { site: [], chargers: ['dc_100'] } }); assert.doesNotMatch(text(T.draw('EHSE')), /There now/, 'a list made by hand does not look at it');
  T.put([RULED(route(T, 'EHLE', 'EHGG', 'beta_plane', 1, { tripType: 'one-way' }))], { EHGG: { site: [] } }); assert.doesNotMatch(text(T.draw('EHGG')), /There now/, 'nothing stands there now either');
});
