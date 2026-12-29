// tests/js_ui_visits.test.mjs — static/ui/visits.js without a document: the first guess for the distance, the default
// charger, the wording, and the search for the number of chargers, on the real engines and the fixture catalog.
// Run: node --test tests/js_ui_visits.test.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict'; import { test } from 'node:test';
import { loadStack } from './golden_capture.mjs';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const CHARGERS = JSON.parse(read('chargers.json')), FIX = JSON.parse(read('tests', 'fixtures', 'planes.fixture.json'));
const EXTRA = [{ id: 'small', name: 'Two-seater', oem: 'Test', type: 'CTOL', battery_kwh: 50, range_km: 240, speed_kmh: 118, regime: 'VFR' },
  { id: 'big', name: 'Thirty-seater', oem: 'Test', type: 'CTOL', battery_kwh: 980, range_km: 400, speed_kmh: 278, regime: 'IFR+reserves', range_incl_reserves: true, max_charge_kw: 1000, propulsion: 'electric' },
  { id: 'big2', name: 'Thirty-seater', oem: 'Test', type: 'CTOL', battery_kwh: 980, range_km: 800, speed_kmh: 278, regime: 'IFR+reserves', range_incl_reserves: true, max_charge_kw: 1000, propulsion: 'hybrid' },
  { id: 'tiny', name: 'Air taxi', oem: 'Test', type: 'eVTOL', battery_kwh: 75, range_km: 20, speed_kmh: 89, regime: 'IFR+reserves', range_incl_reserves: true, default_charger_id: 'dc_100' },
  { id: 'nobatt', name: 'No battery', oem: 'Test', type: 'STOL', battery_kwh: null, range_km: 611, speed_kmh: 324 }];
const EHLE = { ident: 'EHLE', name: 'Lelystad Airport', latitude_deg: 52.46, longitude_deg: 5.52, type: 'medium_airport' };

function load(units) {
  const S = loadStack(); S.CNS_DATA = { planes: [...FIX, ...EXTRA], chargers: CHARGERS }; S.setTimeout = setTimeout; S.clearTimeout = clearTimeout; S.performance = performance;
  if (units) S.localStorage.setItem('cns_units', units);
  S.CNSState.KEYS.units = 'cns_units'; S.CNSState.getRaw = k => S.localStorage.getItem(k);
  for (const f of ['units.js', 'ui/app.js', 'ui/visits.js']) vm.runInContext(read('static', f), S);
  S.CNSSettings.reset(); S.CNSUI._setAirports([EHLE]); S.CNSScheduler.init({ chargers: S.CHARGERS_BY_ID });
  return S;
}
const plane = (S, id) => S.CNSUI.PLANES.find(p => p.id === id);
function net(S, rows, spread, chargers) {
  S.localStorage.setItem('cns_folder', JSON.stringify(rows.map(([id, n, per], i) => S.CNSUI.visits.makeTrip(EHLE, { planeId: id, n, per: per || 'day', km: S.CNSUI.visits.defaultKm(plane(S, id)) }, spread || 'even', 'v' + i))));
  S.localStorage.setItem('cns_airport_cfg', JSON.stringify(chargers ? { EHLE: { chargers } } : {})); S.localStorage.removeItem('cns_schedule');
  const a = S.CNSDemand.computeAirports().EHLE, trips = a.contribs.map(c => c.t);
  return { ident: 'EHLE', trips, contribs: a.contribs, flights: 1, fleetIds: chargers || [...S.CNSDemand.defaultChargerFleet(a.contribs)] };   // flights: 1 = worked out at once
}

test('first guess for the distance: about 60 % of the reach, a round number in the user\'s unit', () => {
  const S = load(), V = S.CNSUI.visits;
  for (const [id, want] of [['beta_plane', 230], ['pipistrel_velis', 40], ['tiny', 12]]) { const km = V.defaultKm(plane(S, id)); assert.equal(Math.round(km), want, id); assert.ok(Math.abs(km / V.reachKm(plane(S, id)) - .6) < .05, `${id} ${km}`); }
  const N = load('nautical'), nm = N.CNSUI.visits.defaultKm(plane(N, 'beta_plane')) / 1.852; assert.ok(Math.abs(nm - Math.round(nm)) < 1e-9 && Math.round(nm) % 10 === 0, `${nm} NM`);
});
test('default charger: the aircraft\'s own; without one a unit of its size, never a megawatt for a two-seater', () => {
  const S = load(), c = id => S.CNSUI.visits.chargerFor(plane(S, id)).id;
  assert.equal(c('beta_plane'), 'dc_320'); assert.equal(c('pipistrel_velis'), 'dc_22'); assert.equal(c('small'), 'dc_50'); assert.equal(c('big'), 'dc_1000'); assert.equal(c('elysian_e9x'), 'dc_3750');
});
test('a visit is saved whole: feasible, with its energy, at the airport it lands at', () => {
  const S = load(), t = S.CNSUI.visits.makeTrip(EHLE, { planeId: 'beta_plane', n: 3, per: 'day', km: 230 }, 'even', 'v1');
  assert.equal(t.visit, true); assert.equal(t.tripType, 'training'); assert.equal(t.originIdent, 'EHLE'); assert.equal(t.destLat, 52.46); assert.equal(t.feasible, true); assert.ok(t.legEnergy > 100 && t.legEnergy < 140); assert.equal(t.fleetMode, 'separate');
  assert.equal(S.CNSUI.visits.makeTrip(EHLE, { planeId: 'beta_plane', n: 3, per: 'day', km: 480 }, 'even', 'v1').feasible, false);
});
test('two catalog rows with one name are told apart', () => {
  const S = load(); assert.equal(S.CNSUI.visits.planeLabel(plane(S, 'big')), 'Test Thirty-seater · electric'); assert.equal(S.CNSUI.visits.planeLabel(plane(S, 'big2')), 'Test Thirty-seater · hybrid'); assert.equal(S.CNSUI.visits.planeLabel(plane(S, 'beta_plane')), 'Beta Alia CX300');
});
test('counts: routes, flights and visits apart; without visits the old wording', () => {
  const U = load().CNSUI.visits, V = { ...U, tally: (...x) => U.tally(...x).replace(/\u00a0/g, ' ') }, r = (n) => ({ freqN: n, freqUnit: 'day' }), v = (n, u) => ({ visit: true, freqN: n, freqUnit: u || 'day' });
  assert.equal(V.tally([r(2), r(3)], 5), '2 routes · 5 flights / day'); assert.equal(V.tally([r(1)], 1), '1 route · 1 flight / day'); assert.equal(V.tally([], 0), '0 routes · 0 flights / day');
  assert.equal(V.tally([r(2), v(14)], 16), '1 route · 2 flights / day · 14 visits / day'); assert.equal(V.tally([v(1)], 1), '1 visit / day'); assert.equal(V.tally([v(1, 'week')], 1 / 7), '0.1 visits / day');
  assert.equal(V.rowText([r(1), v(1)]), '1 route and visits'); assert.equal(V.only([v(1)]), true); assert.equal(V.only([]), false);
  assert.equal(V.restored([r(1), r(1)]), '2 routes'); assert.equal(V.restored([r(1), v(3), v(11)]), '1 route and 14 visits / day'); assert.equal(V.restored([v(1)]), '1 visit / day');
});

// ---- how many chargers ----
test('the example mix: one of each kind is enough when spread, more two-seater chargers in two peaks', () => {
  const S = load(), mix = [['vaeridion', 1], ['beta_plane', 3], ['pipistrel_velis', 10]];
  const even = S.CNSUI.visits.sizing(net(S, mix), 15); assert.equal(even.rec, 3); assert.ok(even.cols.find(c => c.n === 3).now);
  const peaks = S.CNSUI.visits.sizing(net(S, mix, 'peaks'), 15), rec = peaks.cols.find(c => c.n === peaks.rec);
  assert.ok(peaks.rec > 3, `rec ${peaks.rec}`); assert.ok(rec.maxWait <= 15); assert.ok(peaks.cols.find(c => c.now).maxWait > 15);
  assert.deepEqual([rec.ids.filter(x => x === 'dc_1000').length, rec.ids.filter(x => x === 'dc_320').length], [1, 1]); assert.equal(rec.ids.filter(x => x === 'dc_22').length, peaks.rec - 2);
});
/** The smallest number that keeps the wait under the limit, by trying them all. */
const brute = (S, id, lim) => { for (let n = 1; n < 90; n++) { const w = S.CNSScheduler.whatIfChargers('EHLE', new Array(n).fill(id), () => Math.max(...S.CNSScheduler.runGlobal().lanes.map(L => L.rotations[0].phases[1].wait || 0))); const end = S.CNSScheduler.whatIfChargers('EHLE', new Array(n).fill(id), () => S.CNSScheduler.summary('EHLE').overflow); if (w <= lim && !end) return n; } return null; };
test('the search finds the same number as trying them all, up to 200 visits a day', () => {
  const S = load();
  for (const [id, n, spread, lim] of [['pipistrel_velis', 200, 'even', 15], ['pipistrel_velis', 60, 'peaks', 15], ['beta_plane', 90, 'even', 5], ['pipistrel_velis', 25, 'peaks', 60], ['beta_plane', 1, 'even', 15]]) {
    const a = net(S, [[id, n]], spread), z = S.CNSUI.visits.sizing(a, lim); assert.equal(z.rec, brute(S, a.fleetIds[0], lim), `${n} × ${id} ${spread} ${lim} min`);
    assert.ok(z.cols.length <= 5 && z.cols.some(c => c.now) && z.cols.some(c => c.n === z.rec));
  }
});
test('too many chargers: it says how few would do, and never drops the last one made for an aircraft', () => {
  const S = load(), a = net(S, [['vaeridion', 1], ['pipistrel_velis', 2]], 'even', ['dc_1000', 'dc_22', 'dc_22', 'dc_22', 'dc_100']), z = S.CNSUI.visits.sizing(a, 15), rec = z.cols.find(c => c.n === z.rec);
  assert.equal(z.rec, 2); assert.deepEqual([...rec.ids].sort(), ['dc_1000', 'dc_22']);
});
test('automatic landings: nobody waits, the day just has to end before 23:00', () => {
  const S = load(), z = S.CNSUI.visits.sizing(net(S, [['pipistrel_velis', 40]], 'auto'), 15), rec = z.cols.find(c => c.n === z.rec);
  assert.ok(z.cols.find(c => c.now).overflow); assert.ok(!rec.overflow && rec.maxWait < 1); assert.equal(z.rec, brute(S, 'dc_22', 15));
});
test('automatic landings that run past 23:00: the search adds the kind that is busiest, not the last in the list', () => {
  const S = load();
  for (const n of [30, 45]) { const z = S.CNSUI.visits.sizing(net(S, [['vaeridion', 1], ['beta_plane', n], ['pipistrel_velis', 10]], 'auto'), 15), rec = z.cols.find(c => c.n === z.rec);
    assert.ok(z.cols.find(c => c.now).overflow, `${n}: the day runs over`); assert.ok(rec && !rec.overflow, `${n}: an answer`);
    assert.deepEqual([rec.ids.filter(x => x === 'dc_1000').length, rec.ids.filter(x => x === 'dc_22').length], [1, 1], `${n}: only the 320 kW kind is short, got ${rec.ids}`); }
});
test('under a grid limit more chargers are no answer: it stops looking', () => {
  const S = load(), a = { ...net(S, [['beta_plane', 6]], 'peaks'), cfg: { gridLimitKw: 60 } }; S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHLE: { chargers: a.fleetIds, gridLimitKw: 60 } }));
  let runs = 0; const wi = S.CNSScheduler.whatIfChargers; S.CNSScheduler.whatIfChargers = (...x) => { runs++; return wi(...x); };
  const z = S.CNSUI.visits.sizing(a, 5); assert.ok(runs <= 14, `${runs} runs`); assert.ok(z.cols.some(c => c.now)); assert.ok(z.rec === null || z.cols.find(c => c.n === z.rec).maxWait <= 5);
});
test('a busy airport is worked out in slices after the render, with the same answer, and dropped when something changes', async () => {
  const S = load(), a = { ...net(S, [['pipistrel_velis', 120]], 'peaks'), flights: 120 }; S.CNSScheduler.runGlobal(); S.CNSScheduler.runGlobal(); let renders = 0; S.CNSUI.S.mode = 'network'; S.CNSUI.windows = { redraw: () => { renders++; } };   // the redraw that waits for whoever is typing (ui/windows.js)
  assert.deepEqual({ ...S.CNSUI.visits.sizing(a, 15) }, { wait: true }); S.CNSUI.visits.sizing(a, 15); for (let i = 0; i < 200 && !renders; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(renders, 1); assert.equal(S.CNSUI.visits.sizing(a, 15).rec, brute(S, 'dc_22', 15));
  S.CNSUI.visits.sizing(a, 30); S.localStorage.setItem('cns_airport_cfg', '{"X":{}}'); await new Promise(r => setTimeout(r, 150)); assert.equal(renders, 1);
  const w = S.CNSUI.visits.sizing(a, 30); assert.equal(w.wait, true); assert.equal(w.lim, 15); assert.ok(w.prev.cols.length, 'the last answer, for the card to keep');
});
test('sizing saves nothing, answers from memory the second time, and is off without visits', () => {
  const S = load(), a = net(S, [['pipistrel_velis', 30]], 'peaks'), day = (S.CNSScheduler.runGlobal(), S.CNSScheduler.runGlobal()), keys = ['cns_folder', 'cns_airport_cfg', 'cns_schedule'], was = keys.map(k => S.localStorage.getItem(k));
  const z = S.CNSUI.visits.sizing(a, 15); assert.deepEqual(keys.map(k => S.localStorage.getItem(k)), was); assert.equal(S.CNSUI.visits.sizing(a, 15), z); assert.equal(S.CNSScheduler.runGlobal(), day); assert.notEqual(S.CNSUI.visits.sizing(a, 30), z);
  assert.equal(S.CNSUI.visits.sizing({ ...a, trips: a.trips.map(t => ({ ...t, visit: undefined })) }, 15), null);
});
test('the airport card escapes what a shared link can carry', () => {
  const S = load(); S.CNSUI.S.filter = 'EHLE'; const t = { ...S.CNSUI.visits.makeTrip(EHLE, { planeId: 'beta_plane', n: 3, per: 'day', km: 230 }, 'even', '"><img src=x>'), planeId: 'gone', planeName: '<script>x</script>', freqN: '"><b>' };
  const h = S.CNSUI.visits.paneHtml({ ident: '"><i>', contribs: [{ t }], trips: [t] }); assert.ok(!/<script>|<img|<b>|<i>/.test(h), h);
});
