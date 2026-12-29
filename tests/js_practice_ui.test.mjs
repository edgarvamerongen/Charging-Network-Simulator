/*
 * The practice band on screen (static/ui/winter.js UI.practice) and the factors in the report payload (static/report.js),
 * on the real engine stack with a stub shell: the band comes from the engine under a temporary setting, is computed once
 * per result and per network state, and the report names wind, winter and margin only when they are on.
 * Run:  node --test tests/js_practice_ui.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLANES = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'planes.fixture.json'), 'utf8')).map(p => [p.id, p]));
const BETA = PLANES.beta_plane, VELIS = PLANES.pipistrel_velis;
const wp = (k) => ({ ident: k, name: AP[k].name, lat: AP[k].lat, lon: AP[k].lon });
const plain = (o) => JSON.parse(JSON.stringify(o));
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** The engines + app.js helpers + winter.js; `result(plane, ids, trip)` opens a result as plan.js does. */
function shell(save) {
  const S = loadStack(); S.CNSSettings.reset(); if (save) S.CNSSettings.save(save);
  S.document = { readyState: 'loading', addEventListener() {}, querySelector: () => ({ classList: { toggle() {} }, setAttribute() {} }), querySelectorAll: () => [], body: null }; S.location = { search: '' }; S.WeakMap = WeakMap; S.CNSState.getRaw = (k) => S.localStorage.getItem(k);
  for (const f of ['units.js', 'charging.js', 'ui/app.js', 'ui/winter.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), S);
  const UI = S.CNSUI, runs = { n: 0 };
  let cur = null, divert = [];
  UI.plan = { profileOf: () => { runs.n++; return cur(); } };
  UI.planner = { legIssuesWith: () => divert };
  const result = (plane, ids, trip) => { cur = () => S.CNSFlight.simulateTrip(plane, ids.map(wp), { tripType: trip || 'one-way', getChargerKw: () => 320, trainingRangeKm: plane.training_range_km }); UI.S.result = {}; return cur(); };
  return { S, UI, runs, result, setDivert: (d) => { divert = d; } };
}

test('a result shows the band for energy and time, from one engine run however often it renders', () => {
  const { UI, runs, result } = shell(), p = result(BETA, ['EHAM', 'EHGG']);
  assert.equal(text(UI.practice.energyLine(p, p.totals.energyUsedKwh)), `up to ${Math.ceil(p.totals.energyUsedKwh * 1.15)} in practice`);
  assert.equal(text(UI.practice.travelLine(p, p.totals.travelMin)), `up to ${Math.ceil(p.totals.travelMin + 10)} min in practice`);
  assert.equal(UI.practice.planNote(p), '', 'everything still fits');
  for (let i = 0; i < 5; i++) { UI.practice.energyLine(p, p.totals.energyUsedKwh); UI.practice.planNote(p); }
  assert.equal(runs.n, 1);
});

test('a leg that no longer fits the usable battery is named, with both figures', () => {
  const { UI, result } = shell(), one = result(BETA, ['EHAM', 'EGLL']);   // 177 kWh of 180; x 1.15 = 204
  assert.equal(text(UI.practice.planNote(one)), 'Tight in practice: with 15 % extra this leg needs 204 of the 180 kWh usable.');
  const two = result(BETA, ['EHGG', 'EHAM', 'EGLL']);
  assert.equal(text(UI.practice.planNote(two)), 'Tight in practice: with 15 % extra leg 2 (EHAM → EGLL) needs 204 of the 180 kWh usable.');
  const back = result(BETA, ['EHAM', 'EGLL'], 'retour');
  assert.equal(text(UI.practice.planNote(back)), 'Tight in practice: with 15 % extra leg 1 (EHAM → EGLL) needs 204 of the 180 kWh usable, and 1 more leg does not fit.');
});

test('a leg that fits, but no longer with its divert, says that instead', () => {
  const { UI, result, setDivert } = shell(); setDivert([0]);
  assert.equal(text(UI.practice.planNote(result(BETA, ['EHAM', 'EHGG']))), 'Tight in practice: with 15 % extra this leg fits, but not together with the reserve for a divert.');
});

test('with the margin on the tiles say they include it; training circuits show neither', () => {
  const { UI, result } = shell({ practiceMargin: { enabled: true } }), p = result(BETA, ['EHAM', 'EHRD', 'EHGG']);
  assert.equal(text(UI.practice.energyLine(p, p.totals.energyUsedKwh)), 'incl. 15 % margin');
  assert.equal(text(UI.practice.travelLine(p, p.totals.travelMin)), 'incl. 20 min margin');
  assert.equal(UI.practice.planNote(p), '');
  for (const save of [null, { practiceMargin: { enabled: true } }]) { const s = shell(save), t = s.result(VELIS, ['EHAM'], 'training'); assert.equal(s.UI.practice.energyLine(t, 1) + s.UI.practice.travelLine(t, 1) + s.UI.practice.planNote(t), ''); }
  const zero = shell({ practiceMargin: { enabled: false, pct: 0, legMin: 0 } }), z = zero.result(BETA, ['EHAM', 'EHGG']);
  assert.equal(zero.UI.practice.energyLine(z, z.totals.energyUsedKwh), '', 'a margin of nothing is no band');
});

// ---- the network ----------------------------------------------------------------------------------------------------
const trip = (id, plane, a, b, freqN, extra) => { const o = wp(a), d = wp(b); return Object.assign({ id, planeId: plane.id, planeName: plane.name, battery: plane.battery_kwh, range_km: plane.range_km, speed_kmh: plane.speed_kmh, tripType: 'one-way', freqN, freqUnit: 'day', chargerId: 'dc', chargerName: 'DC', chargerPower: 320, legEnergy: 1, flightTimeH: 1,
  originIdent: a, originName: o.name, originLat: o.lat, originLon: o.lon, destIdent: b, destName: d.name, destLat: d.lat, destLon: d.lon }, extra); };
/** The ledger rows network.js hands over (the fields the band reads). */
function rows(S) {
  return Object.values(S.CNSDemand.computeAirports()).map(a => { const trips = [...new Set(a.contribs.map(c => c.t))];
    const kwh = a.contribs.reduce((s, c) => s + (c.t.feasible === false ? 0 : S.CNSFlight.chargeEnergyAt(S.CNSFlight.profileForTrip(c.t, { getTargetSoc: () => 0.8 }), c) || 0) * c.t.freqN, 0);
    return { ident: a.ident, contribs: a.contribs, trips, kwh, gridMul: 1 }; });
}
test('the network band adds up per airport, follows the state, and names the tight routes', () => {
  const { S, UI } = shell(), put = (t) => S.localStorage.setItem('cns_folder', JSON.stringify(t));
  put([trip('a', BETA, 'EHAM', 'EHGG', 2), trip('b', BETA, 'EHAM', 'EGLL', 1), trip('c', BETA, 'EHAM', 'EGLL', 9, { feasible: false })]);
  const R = rows(S), b = UI.practice.network(R), total = R.reduce((s, a) => s + a.kwh, 0);
  assert.ok(Math.abs(b.total - total * 1.15) < 1e-6, `${b.total} vs ${total * 1.15}`);
  assert.deepEqual([...b.tight], ['b'], 'only the feasible route that stops fitting');
  assert.equal(UI.practice.network(rows(S)), b, 'the same state is not computed twice');
  assert.equal(text(UI.practice.dayLine(R)), `up to ${Math.ceil(total * 1.15)} kWh in practice`);
  assert.equal(text(UI.practice.dayNote(R)), 'Tight in practice: with 15 % extra, 1 route has a leg that no longer fits the usable battery.');
  const gg = R.find(a => a.ident === 'EHGG'); assert.equal(UI.practice.dayNote(R, gg), ''); assert.equal(UI.practice.tripNote(R, { id: 'b' }), ' · tight in practice'); assert.equal(UI.practice.tripNote(R, { id: 'a' }), '');
  put([trip('a', BETA, 'EHAM', 'EHGG', 1)]); assert.notEqual(UI.practice.network(rows(S)), b, 'another network, another band');
  S.CNSSettings.save({ practiceMargin: { enabled: true } });
  assert.equal(UI.practice.network(rows(S)), null); assert.equal(text(UI.practice.dayLine(rows(S))), 'incl. 15 % margin');
});

// ---- the report payload ---------------------------------------------------------------------------------------------
function payload(save) {
  const { S } = shell(save); S.CNSChargers = { get: () => null }; S.CHARGERS_BY_ID = { dc: { id: 'dc', name: 'DC', power_kw: 320 } };
  vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'report.js'), 'utf8'), S);
  S.localStorage.setItem('cns_folder', JSON.stringify([trip('a', BETA, 'EHAM', 'EHGG', 1)])); S.CNSScheduler.init({ chargers: S.CHARGERS_BY_ID });
  return plain(S.CNSReport.buildPayload('EHGG'));
}
test('the report names wind, winter and margin when they are on, and is unchanged when they are off', () => {
  const off = payload(); assert.deepEqual(off.modelFactors, {});
  for (const k of ['wind', 'winter', 'practiceMargin']) assert.equal(k in off.modelSettings, false, k);
  const on = payload({ wind: { enabled: true, fromDeg: 90, kt: 15 }, winter: { enabled: true }, practiceMargin: { enabled: true } });
  assert.deepEqual(on.modelFactors, { wind: { fromDeg: 90, kt: 15 }, winter: { chargeSlower: 0.5, capacityLoss: 0.1 }, practiceMargin: { pct: 0.15, legMin: 10 } });
  assert.equal(on.modelSettings.wind, '15 kt from 090° true, the whole plan');
  assert.equal(on.modelSettings.winter, 'Charging takes 50 % longer · 10 % of the battery not available');
  assert.equal(on.modelSettings.practiceMargin, '15 % more energy and 10 min more per leg');
});
test("the report's own charge figures follow the winter day and the margin", () => {
  const a = payload().airports[0], b = payload({ winter: { enabled: true }, practiceMargin: { enabled: true } }).airports[0];
  assert.ok(Math.abs(b.dailyKwh - a.dailyKwh * 1.15) < 1e-6, `${b.dailyKwh} vs ${a.dailyKwh} x 1.15`);
  assert.ok(Math.abs(b.peakKw - a.peakKw / 1.5) < 1e-6); assert.ok(b.contribs[0].chargeMin > a.contribs[0].chargeMin * 1.5);
});
