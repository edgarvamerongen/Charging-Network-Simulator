/*
 * The simulated day at its edges: the grid limit holds to the kilowatt, aircraft that never get their turn are counted and
 * draw nothing, and a landing the user fixed stays where it was fixed.
 * No server: the engines run in a vm on the fixture catalog.
 * Run:  node --test tests/js_day.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), read = f => JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8'));
const EVTOL = { id: 'evtol', name: 'Test eVTOL', type: 'eVTOL', battery_kwh: 150, range_km: 100, speed_kmh: 200, regime: 'IFR+reserves', default_charger_id: 'dc_250' };
const PLANES = { ...Object.fromEntries(read('tests/fixtures/planes.fixture.json').map(p => [p.id, p])), evtol: EVTOL }, CH = Object.fromEntries(read('chargers.json').map(c => [c.id, c]));
const stack = () => { const S = loadStack(); S.PLANES_BY_ID = PLANES; S.CNSSettings.reset(); S.CNSScheduler.init({ chargers: CH }); return S; };
const at = (k, id) => ({ [k + 'Ident']: id, [k + 'Name']: AP[id].name, [k + 'Lat']: AP[id].lat, [k + 'Lon']: AP[id].lon });
const spec = (planeId) => { const p = PLANES[planeId], c = CH[p.default_charger_id || 'dc_320'];
  return { planeId, planeName: p.name, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh, chargerId: c.id, chargerName: c.name, chargerPower: c.power_kw, freqUnit: 'day', fleetMode: 'separate', multiLeg: false, stops: [] }; };
const visit = (id, planeId, km, n, extra) => ({ id, visit: true, tripType: 'training', spread: 'even', trainingRangeKm: km, ...at('origin', 'EHAM'), ...at('dest', 'EHAM'), ...spec(planeId), freqN: n, ...extra });
const route = (id, planeId, d, n, extra) => ({ id, tripType: 'retour', flightTimeH: 1.2, ...at('origin', 'EHAM'), ...at('dest', d), ...spec(planeId), freqN: n, ...extra });
const put = (S, trips, cfg) => { S.localStorage.setItem('cns_folder', JSON.stringify(trips)); S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHAM: cfg || {} })); S.localStorage.removeItem('cns_schedule'); };
const charges = S => S.CNSScheduler.runGlobal().lanes.flatMap(L => L.rotations.flatMap(r => r.phases.filter(p => p.kind === 'charge')));
/** Landing time of every aircraft of a visit on the simulated day, in minutes. */
const landings = (S, id) => S.CNSScheduler.runGlobal().lanes.filter(L => L.trip.id === id).flatMap(L => L.rotations.map(r => r.takeoff + r.phases[0].dur));
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

test('the peak never passes the grid limit, however the charges follow each other', () => {
  const S = stack(), over = [];
  for (const km of [30, 40, 50]) for (const n of [3, 5, 7, 9]) for (const spread of ['even', 'peaks', 'auto']) for (const kw of [100, 130, 180]) {
    put(S, [visit('e', 'evtol', km, n, { spread })], { chargers: ['dc_250', 'dc_250'], gridLimitKw: kw });
    const p = S.CNSScheduler.loadCurve('EHAM').peakKw; if (p > kw + 1e-6) over.push(`${n} a day, ${km} km, ${spread}, ${kw} kW: ${p}`);
  }
  assert.deepEqual(over, []);
});
test('a day too busy to end: the aircraft that never took off draw nothing and are counted as not served', () => {
  const S = stack(), cases = [
    ['200 trainers on one 22 kW charger under 20 kW', [visit('p', 'pipistrel_velis', 50, 200, { spread: 'auto' })], { chargers: ['dc_22'], gridLimitKw: 20 }, 20],
    ['120 CX300 on one 320 kW charger under 200 kW', [visit('b', 'beta_plane', 250, 120, { spread: 'auto' })], { chargers: ['dc_320'], gridLimitKw: 200 }, 200],
    ['a route: 60 returns to one 50 kW charger under 40 kW', [route('r', 'beta_plane', 'EHGG', 60)], { chargers: ['dc_50'], gridLimitKw: 40 }, 40]];
  for (const [name, trips, cfg, kw] of cases) {
    put(S, trips, cfg); const SC = S.CNSScheduler, g = SC.runGlobal(), sm = SC.smartAt('EHAM'), here = charges(S).filter(p => p.ident === 'EHAM');
    near(SC.loadCurve('EHAM').peakKw, kw, 1e-6, name);
    assert.ok(here.every(p => p.start >= 7 * 60 - 1e-6), `${name}: a charge before the day starts`);
    const done = here.filter(p => p.dur > 0 && !(p.short > 0)).length;
    assert.equal(done + sm.unfinished, trips[0].freqN, `${name}: ${done} served, ${sm.unfinished} not`); assert.ok(sm.unfinished > 5, name);
    assert.equal(g.lanes.length, trips[0].freqN); assert.equal(SC.instanceStarts(trips[0]).length, g.lanes.filter(L => L.rotations.length).length);
    assert.ok(SC.summary('EHAM').chargeMin < 3 * 24 * 60, `${name}: ${SC.summary('EHAM').chargeMin} charging minutes`);
    assert.equal(SC.rotationsAt('EHAM').length, trips[0].freqN);
  }
});

// ---- landings the user fixed ------------------------------------------------------------------------------------------
const MIX = () => [visit('va', 'vaeridion', 320, 1), visit('be', 'beta_plane', 230, 3), visit('pi', 'pipistrel_velis', 40, 10)];
const edit = (S, id, patch) => S.localStorage.setItem('cns_folder', JSON.stringify(S.CNSDemand.loadFolder().map(t => t.id === id ? { ...t, ...patch } : t)));
test('a landing fixed by hand stays at its minute when the distance, the margin or the airways padding changes', () => {
  for (const spread of ['even', 'auto']) {
    const S = stack(); put(S, [visit('be', 'beta_plane', 250, 3, { spread })]); const SC = S.CNSScheduler, fly = () => SC.tripPhases(S.CNSDemand.loadFolder()[0]).ph[0].dur;
    SC.setTakeoff('be', 1, 700 - fly()); near(landings(S, 'be')[1], 700, 1e-6, spread);
    edit(S, 'be', { trainingRangeKm: 350 }); near(landings(S, 'be')[1], 700, 1e-6, `${spread}, 350 km`);
    S.CNSSettings.save({ practiceMargin: { enabled: true } }); near(landings(S, 'be')[1], 700, 1e-6, `${spread}, margin`);
    S.CNSSettings.save({ routingPadding: { enabled: true, factor: 1.2 } }); near(landings(S, 'be')[1], 700, 1e-6, `${spread}, airways`);
    SC.setTakeoff('be', 1, null); assert.equal(SC.runGlobal().lanes[1].rotations[0].fixed, false);
  }
});
test('a fixed take-off of a route stays a take-off', () => {
  const S = stack(); put(S, [route('r', 'beta_plane', 'EHGG', 2)]); S.CNSScheduler.setTakeoff('r', 1, 600);
  S.CNSSettings.save({ practiceMargin: { enabled: true } }); near(S.CNSScheduler.runGlobal().lanes[1].rotations[0].takeoff, 600, 1e-9);
});
test('only what the user fixed counts as fixed; a release puts the landings back on their spread', () => {
  const S = stack(); put(S, MIX()); const SC = S.CNSScheduler, all = () => MIX().flatMap(t => landings(S, t.id)), spread = all();
  assert.equal(SC.fixedCount(), 0);
  SC.setTakeoff('pi', 2, 500); SC.setTakeoff('pi', 4, null); assert.equal(SC.fixedCount(), 1, 'one moved, one handed to the scheduler');
  const own = rows => rows.filter(L => L.trip.id === 'pi').flatMap(L => L.rotations.map(r => r.own)), want = [...new Array(10)].map((_, k) => k === 2);
  assert.deepEqual([...own(SC.runGlobal().lanes)], want, 'the timeline marks only the moved one'); assert.deepEqual([...own(SC.rotationsAt('EHAM'))], want);
  S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHAM: { gridLimitKw: 300 } })); assert.deepEqual([...own(SC.runGlobal().lanes)], want, 'under a grid limit too'); S.localStorage.setItem('cns_airport_cfg', '{}');
  edit(S, 'pi', { freqN: 4 }); assert.ok(own(SC.runGlobal().lanes).every(x => !x), 'another number a day spreads again'); edit(S, 'pi', { freqN: 10 });
  SC.releaseAll(); assert.equal(SC.fixedCount(), 0); all().forEach((t, i) => near(t, spread[i], 1e-9, 'landing ' + i));
  edit(S, 'pi', { feasible: false }); assert.equal(SC.fixedCount(), 0);
});
test('counting and releasing at one airport leaves the others alone', () => {
  const S = stack(); put(S, [...MIX(), { ...route('r', 'beta_plane', 'EHGG', 2), ...at('origin', 'EHRD') }]); const SC = S.CNSScheduler;
  SC.setTakeoff('pi', 2, 500); SC.setTakeoff('r', 0, 600);
  assert.deepEqual(['EHAM', 'EHGG', 'EHRD', undefined].map(id => SC.fixedCount(id)), [1, 1, 1, 2]);
  SC.releaseAll('EHGG'); assert.deepEqual(['EHAM', 'EHGG', undefined].map(id => SC.fixedCount(id)), [1, 0, 1]);
});
