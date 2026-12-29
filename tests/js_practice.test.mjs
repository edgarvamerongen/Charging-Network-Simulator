/*
 * Practice margin (CNSSettings.practiceMargin): 1 + pct times the energy and legMin more minutes on every leg.
 * Pins the evidence it is calibrated on (13 measured flights Stavanger - Bergen: "International Test Arena
 * Demonstration Programme, Final Report", Avinor 2026, Table 3), that every path applies it exactly once (legs, reach,
 * router, recompute, the scheduler's day), that training circuits are exempt, and that off changes nothing.
 * Run:  node --test tests/js_practice.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLANES = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'planes.fixture.json'), 'utf8')).map(p => [p.id, p]));
const BETA = PLANES.beta_plane, VELIS = PLANES.pipistrel_velis, ELYSIAN = PLANES.elysian_e9x;
const ALIA = { id: 'beta_alia', type: 'CTOL', regime: 'VFR', battery_kwh: 225, range_km: 500, speed_kmh: 250, max_charge_kw: 400 };   // the measured aircraft, as the catalog has it
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const plain = (o) => JSON.parse(JSON.stringify(o));
const wp = (k) => ({ ident: k, name: AP[k].name, lat: AP[k].lat, lon: AP[k].lon });
const stack = (save) => { const S = loadStack(); S.CNSSettings.reset(); if (save) S.CNSSettings.save(save); return S; };
const ON = { practiceMargin: { enabled: true } };
const fly = (S, plane, ids, tripType, opts) => S.CNSFlight.simulateTrip(plane, ids.map(wp), Object.assign({ tripType: tripType || 'one-way', getChargerKw: () => 320, trainingRangeKm: plane.training_range_km }, opts));

test('off by default, with the calibrated values ready', () => {
  const S = stack().CNSSettings;
  assert.deepEqual(plain(S.DEFAULTS.practiceMargin), { enabled: false, pct: 0.15, legMin: 10 });
  assert.deepEqual(plain(S.practiceMargin()), { on: false, pct: 0, legMin: 0, factor: 1 });
  assert.deepEqual(plain(stack(ON).CNSSettings.practiceMargin()), { on: true, pct: 0.15, legMin: 10, factor: 1.15 });
  assert.equal(S.activeFlags().practiceMargin, false);
  assert.equal(stack(ON).CNSSettings.activeFlags().practiceMargin, true);
});

test('a stored value that is no number falls back, one outside the range is clamped', () => {
  const of = (m) => plain(stack({ practiceMargin: Object.assign({ enabled: true }, m) }).CNSSettings.practiceMargin());
  assert.equal(of({ pct: '<img src=x>' }).pct, 0.15);
  assert.equal(of({ pct: null }).pct, 0.15);
  assert.equal(of({ pct: 0 }).factor, 1, '0 % is a value, not "unset"');
  assert.equal(of({ pct: -1 }).pct, 0);
  assert.equal(of({ pct: 9 }).pct, 0.5);
  assert.equal(of({ legMin: 'x' }).legMin, 10);
  assert.equal(of({ legMin: 0 }).legMin, 0);
  assert.equal(of({ legMin: 1e9 }).legMin, 60);
});

// ---- the evidence ---------------------------------------------------------------------------------------------------
const STAVANGER = { ident: 'ENZV', name: 'Stavanger', lat: 58.8767, lon: 5.6378 }, BERGEN = { ident: 'ENBR', name: 'Bergen', lat: 60.2934, lon: 5.2181 };
const MEASURED = { km: 178.7, kwh: 108.5, min: 53.2 };
/** One turning point west of the direct line, far enough out that the track is the distance really flown. */
function flownTrack(S, km) {
  const h = S.CNSRouting.haversineKm, lat = (STAVANGER.lat + BERGEN.lat) / 2; let lo = 0, hi = 5;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2, p = { lat, lon: 5.4 - m }; if (h(STAVANGER, p) + h(p, BERGEN) < km) lo = m; else hi = m; }
  return [[{ lat, lon: 5.4 - lo }]];
}
const measuredLeg = (save, onTrack) => { const S = stack(save); return S.CNSFlight.simulateTrip(ALIA, [STAVANGER, BERGEN], { tripType: 'one-way', legVias: onTrack ? flownTrack(S, MEASURED.km) : undefined }).legs[0]; };

test('evidence: on the distance really flown, the margin lands within 3 % of the measured energy and time', () => {
  const off = (l) => [Math.abs(l.energyKwh / MEASURED.kwh - 1), Math.abs(l.flightMin / MEASURED.min - 1)];
  const l = measuredLeg(ON, true);
  near(l.rawKm, MEASURED.km, 0.05, 'the track is the distance flown');
  assert.ok(off(l)[0] < 0.03 && off(l)[1] < 0.03, `with the margin: ${l.energyKwh.toFixed(1)} kWh, ${l.flightMin.toFixed(1)} min`);
  for (const [name, m] of [['on the track flown', measuredLeg(null, true)], ['on the direct line', measuredLeg(null, false)]]) {
    assert.ok(off(m)[0] > 0.03 && off(m)[1] > 0.03, `without the margin ${name}: ${m.energyKwh.toFixed(1)} kWh, ${m.flightMin.toFixed(1)} min`);
  }
});

// ---- the engine: once per leg, everywhere ---------------------------------------------------------------------------
test('every leg uses 1 + pct times the energy and takes legMin longer, and names its own share', () => {
  for (const [trip, ids] of [['one-way', ['EHAM', 'LFPG']], ['retour', ['EHAM', 'EHGG']], ['one-way', ['EHAM', 'EHRD', 'EGLL']], ['retour', ['EHAM', 'EHRD', 'EGLL']], ['circular', ['EHAM', 'EHRD', 'EHGG']]]) {
    const a = fly(stack(), BETA, ids, trip), b = fly(stack(ON), BETA, ids, trip);
    a.legs.forEach((l, i) => {
      const m = b.legs[i], at = `${trip} ${ids.join('-')} leg ${i + 1}`;
      near(m.energyKwh, l.energyKwh * 1.15, 1e-9, at + ' energy'); near(m.flightMin, l.flightMin + 10, 1e-9, at + ' time');
      near(m.marginKwh, l.energyKwh * 0.15, 1e-9, at + ' its share, kWh'); assert.equal(m.marginMin, 10);
      assert.equal(m.distKm, l.distKm, at + ' distance is not changed'); assert.equal(l.marginKwh, 0); assert.equal(l.marginMin, 0);
    });
    near(b.totals.flightMin, a.totals.flightMin + 10 * a.legs.length, 1e-9, trip + ' flight time');
    near(b.totals.energyUsedKwh, a.totals.energyUsedKwh * 1.15, 1e-6, trip + ' charged energy');
    assert.ok(b.totals.chargeMin > a.totals.chargeMin, 'the larger charge takes longer');
  }
});

test('off, the profile is the one a browser without the setting gets', () => {
  const S = stack(), old = loadStack(), blob = plain(S.CNSSettings.DEFAULTS); delete blob.practiceMargin; delete blob.winter;
  old.localStorage.setItem(old.CNSSettings.KEY, JSON.stringify(blob));
  assert.deepEqual(plain(fly(old, BETA, ['EHAM', 'EHRD', 'EGLL'], 'retour')), plain(fly(S, BETA, ['EHAM', 'EHRD', 'EGLL'], 'retour')));
});

test('training circuits are exempt: their catalog range is an operational figure', () => {
  assert.deepEqual(plain(fly(stack(ON), VELIS, ['EHAM'], 'training')), plain(fly(stack(), VELIS, ['EHAM'], 'training')));
});

test('reach: the longest leg uses exactly the usable battery, for every kind of aircraft', () => {
  const evtol = Object.assign({}, BETA, { type: 'eVTOL', range_km: 160, speed_kmh: 240 }), incl = Object.assign({}, BETA, { range_incl_reserves: true });
  for (const [name, p, save] of [['CTOL', BETA, {}], ['short-range CTOL', VELIS, {}], ['eVTOL', evtol, {}], ['range includes reserves', incl, {}], ['climb model off', BETA, { climbModel: { enabled: false } }]]) {
    const S = stack(Object.assign({}, ON, save)), base = stack(save), usable = p.battery_kwh * S.CNSSettings.usableFraction(p);
    near(S.CNSFlight.legEnergyKwh(p, S.CNSFlight.maxFlownLegKm(p)), usable, 1e-6, name + ': E(longest leg)');
    assert.ok(S.CNSFlight.maxFlownLegKm(p) < base.CNSFlight.maxFlownLegKm(p), name + ': shorter reach');
    near(S.CNSFlight.legEnergyKwh(p, 120), base.CNSFlight.legEnergyKwh(p, 120) * 1.15, 1e-9, name + ': leg energy');
  }
  const fuel = { type: 'CTOL', battery_kwh: null, range_km: 800, speed_kmh: 300 };   // a hybrid that never charges: no battery to size, the reach still shrinks
  near(stack(ON).CNSFlight.maxFlownLegKm(fuel), 800 * 0.8 / 1.15, 1e-9, 'no battery in the catalog');
});

test('climbParams stays the plain model, so the calculation can show the margin as its own term', () => {
  assert.deepEqual(plain(stack(ON).CNSFlight.climbParams(BETA)), plain(stack().CNSFlight.climbParams(BETA)));
  const S = stack(ON); near(S.CNSFlight.modelLegKwh(BETA, 200) * 1.15, S.CNSFlight.legEnergyKwh(BETA, 200), 1e-9, 'model x margin');
});

test('the profile reach the planner enforces shrinks with the margin (not for training)', () => {
  near(fly(stack(ON), VELIS, ['EHRD', 'EHAM']).availRangeKm, stack(ON).CNSFlight.maxFlownLegKm(VELIS), 1e-9, 'VFR: no padding');
  assert.equal(fly(stack(ON), VELIS, ['EHAM'], 'training').availRangeKm, fly(stack(), VELIS, ['EHAM'], 'training').availRangeKm);
});

test('router without an explicit reach (the phone planner) shortens its own', () => {
  const O = { ident: 'O', lat: 0, lon: 0, alternate_km: 0 }, D = { ident: 'D', lat: 0, lon: 3.4, alternate_km: 0 };   // 378 km; 500 x 0.8 = 400, / 1.15 = 348
  const S1 = { ident: 'S', name: 'S', type: 'medium_airport', latitude_deg: 0, longitude_deg: 1.7, alternate_km: 0, rwy_paved_m: 2000 };
  const plan = (s) => Array.from(s.CNSRouting.planRoute({ origin: O, destination: D, plane: BETA, allowedTypes: ['medium_airport'], allAirports: [S1] }).stops, x => x.ident);
  assert.deepEqual(plan(stack()), []); assert.deepEqual(plan(stack(ON)), ['S']);
});

// ---- the network: recompute and the scheduler's day -----------------------------------------------------------------
const CH = { dc: { id: 'dc', name: 'DC', power_kw: 320 }, slow: { id: 'slow', name: 'Slow', power_kw: 150 } };
const HOURS = (S, plane, a, b) => S.CNSRouting.haversineKm(wp(a), wp(b)) / plane.speed_kmh;   // /api/simulate: still-air time over the great circle
/** A folder trip as the shell saves it from /api/simulate (which knows no settings: no margin in its times). */
function trip(S, plane, ids, tripType, extra) {
  const o = wp(ids[0]), d = wp(ids[ids.length - 1]), stops = ids.slice(1, -1).map(wp), chain = tripType === 'retour' ? [...ids, ...ids.slice(0, -1).reverse()] : tripType === 'circular' ? [...ids, ids[0]] : ids;
  const t = { id: 't', planeId: plane.id, planeName: plane.name, battery: plane.battery_kwh, range_km: plane.range_km, speed_kmh: plane.speed_kmh, tripType, freqN: 1, freqUnit: 'day', chargerId: 'dc', chargerName: 'DC', chargerPower: 320,
    originIdent: o.ident, originName: o.name, originLat: o.lat, originLon: o.lon, destIdent: d.ident, destName: d.name, destLat: d.lat, destLon: d.lon };
  const h = chain.slice(1).map((b, i) => HOURS(S, plane, chain[i], b));
  if (stops.length || tripType === 'circular') Object.assign(t, { multiLeg: true, stops: stops.map(s => Object.assign({ _manual: true }, s)), charges: [], flightTimeH: h.reduce((x, y) => x + y, 0),
    legs: h.map((x, i) => ({ from: { ident: chain[i] }, to: { ident: chain[i + 1] }, distance_km: x * plane.speed_kmh, flight_time_h: x, energy_kwh: 1 })) });
  else t.flightTimeH = h.reduce((x, y) => x + y, 0);
  return Object.assign(t, extra);
}
const airports = ['EHAM', 'LFPG', 'EGLL', 'EHGG', 'EHRD'].map(k => ({ ident: k, name: AP[k].name, type: 'medium_airport', latitude_deg: AP[k].lat, longitude_deg: AP[k].lon, alternate_km: 0, rwy_paved_m: 3000 }));
const ctx = (S) => ({ allAirports: airports, allowedTypes: ['medium_airport'], allowedIdents: new Set(), routingOptions: {},
  planeFor: (t) => Object.assign({}, PLANES[t.planeId]), availableRangeKm: (p) => { const r = S.CNSSettings.routingFactor(p); return (S.CNSFlight.maxFlownLegKm(p) - S.CNSSettings.sidStarPaddingKm(p)) / r; } });
const flyDur = (S, t) => { S.localStorage.setItem('cns_folder', JSON.stringify([t])); S.CNSScheduler.init({ chargers: CH }); const L = S.CNSScheduler.runGlobal().lanes; return L.length ? Array.from(L[0].rotations[0].phases.filter(p => p.kind === 'fly'), p => p.dur) : null; };

test("scheduler: each leg flies legMin longer, once, fresh from the server and after a recompute", () => {
  for (const [name, plane, ids, type] of [['single leg', BETA, ['EHAM', 'EHGG'], 'one-way'], ['return', BETA, ['EHAM', 'EHGG'], 'retour'], ['with a stop', BETA, ['EHGG', 'EHAM', 'EHRD'], 'one-way'], ['return with a stop', BETA, ['EHGG', 'EHAM', 'EHRD'], 'retour'], ['circular', BETA, ['EHAM', 'EHRD', 'EHGG'], 'circular']]) {
    const S = stack(), t = trip(S, plane, ids, type), again = () => S.CNSRecompute.recomputeFlight(t, ctx(S));
    const off = flyDur(S, t), offAgain = flyDur(S, again());
    S.CNSSettings.save(ON);
    const on = flyDur(S, t), re = again(), onAgain = flyDur(S, re);
    assert.equal(re.feasible, true, name + ': still flies');
    off.forEach((m, i) => { near(on[i], m + 10, 1e-9, `${name} leg ${i + 1}, fresh`); near(onAgain[i], offAgain[i] + 10, 1e-9, `${name} leg ${i + 1}, recomputed`); });
    S.CNSSettings.save({ practiceMargin: { enabled: false } });
    flyDur(S, re).forEach((m, i) => near(m, offAgain[i], 1e-9, name + ': switched off again, the stored legs carry no margin'));
  }
});

test('scheduler: a training circuit keeps its time; the charge follows the engine energy', () => {
  const S = stack(), t = trip(S, VELIS, ['EHAM'], 'training', { flightTimeH: 0.6, trainingRangeKm: 87.5 }), off = flyDur(S, t);
  S.CNSSettings.save(ON); assert.deepEqual(flyDur(S, t), off);
  const B = stack(ON), u = trip(B, BETA, ['EHAM', 'LFPG'], 'one-way'); flyDur(B, u);
  const ph = B.CNSScheduler.runGlobal().lanes[0].rotations[0].phases.find(p => p.kind === 'charge');
  near(ph.energy, fly(B, BETA, ['EHAM', 'LFPG']).legs[0].energyKwh, 1e-6, 'charged energy in the day');
});

test('recompute: a route that only fits without the margin gets a stop, or is marked as not flying', () => {
  // Rotterdam - Paris, 354 km + 10 km SID/STAR: 170 kWh, x 1.15 = 195 of the 180 usable
  const S = stack(), t = trip(S, BETA, ['EHRD', 'LFPG'], 'one-way'), mid = { ident: 'MID', name: 'Mid', type: 'medium_airport', latitude_deg: 50.48, longitude_deg: 3.5, alternate_km: 0, rwy_paved_m: 3000 };
  const re = (extra) => S.CNSRecompute.recomputeFlight(t, Object.assign(ctx(S), extra, { allAirports: [...airports, ...((extra || {}).via || [])] }));
  assert.deepEqual([re().feasible, re().multiLeg], [true, false]);
  S.CNSSettings.save(ON); const on = re({ via: [mid] });
  assert.equal(on.feasible, true, on.infeasibleReason); assert.deepEqual(Array.from(on.stops, s => s.ident), ['MID']);
  assert.equal(re().feasible, false, 'no airport to stop at');
});

// ---- the temporary setting behind the band --------------------------------------------------------------------------
test('whatIf: the band is computed under a temporary setting that is never stored', () => {
  const S = stack(), C = S.CNSSettings, before = S.localStorage.getItem(C.KEY), stamp = C.stamp(); let fired = 0; C.subscribe(() => fired++);
  const inside = C.whatIf(ON, () => ({ on: C.practiceMargin().on, kwh: fly(S, BETA, ['EHAM', 'LFPG']).legs[0].energyKwh, stamp: C.stamp(), stored: S.localStorage.getItem(C.KEY) }));
  assert.equal(inside.on, true); near(inside.kwh, fly(stack(ON), BETA, ['EHAM', 'LFPG']).legs[0].energyKwh, 1e-9, 'as if it were on');
  assert.notEqual(inside.stamp, stamp, 'a cache keyed on the stamp cannot mix the two');
  assert.equal(C.practiceMargin().on, false); assert.equal(C.stamp(), stamp); assert.equal(inside.stored, before); assert.equal(fired, 0);
  assert.throws(() => C.whatIf(ON, () => { throw new Error('x'); })); assert.equal(C.practiceMargin().on, false, 'restored after an error');
  C.whatIf(ON, () => C.save({ chargeRate: { value: 0.7 } })); assert.equal(C.practiceMargin().on, false, 'a save meanwhile stores only its own patch'); assert.equal(C.chargeRate(), 0.7);
  assert.equal(C.whatIf(ON, () => C.whatIf({ winter: { enabled: true } }, () => C.practiceMargin().on && C.winter().on)), true, 'nested');
});

test("whatIf: the scheduler's cached day never leaks into or out of it", () => {
  const S = stack(), t = trip(S, BETA, ['EHAM', 'LFPG'], 'one-way'), off = flyDur(S, t);
  const day = () => S.CNSScheduler.runGlobal().lanes[0].rotations[0].phases[0].dur;
  near(S.CNSSettings.whatIf(ON, day), off[0] + 10, 1e-9, 'inside'); near(day(), off[0], 1e-9, 'after');
});

test('the kept settings follow every write, and a caller cannot change them', () => {
  const S = stack(), C = S.CNSSettings; S.CNSState.getRaw = (k) => S.localStorage.getItem(k);   // as static/state.js: the parsed settings are kept until the stored text changes
  assert.equal(C.practiceMargin().on, false);
  C.save(ON); assert.equal(C.practiceMargin().on, true);
  const all = C.loadAll(); all.practiceMargin.pct = 0.4; all.landingReserve.minLandingSoc = 0.5;
  assert.equal(C.practiceMargin().pct, 0.15); assert.equal(C.loadAll().landingReserve.minLandingSoc, 0.2);
  S.localStorage.setItem(C.KEY, JSON.stringify({ practiceMargin: { enabled: true, pct: 0.05 } }));   // another tab
  assert.equal(C.practiceMargin().pct, 0.05); assert.equal(C.whatIf({ practiceMargin: { pct: 0.3 } }, () => C.practiceMargin().pct), 0.3); assert.equal(C.practiceMargin().pct, 0.05);
  S.localStorage.removeItem(C.KEY); assert.equal(C.practiceMargin().on, false);
});

// ---- share links ----------------------------------------------------------------------------------------------------
test('share links carry the margin and the winter day as part of the settings delta', () => {
  const S = stack(); Object.assign(S, { TextEncoder, TextDecoder, Uint8Array, btoa, atob, URLSearchParams, document: { getElementById: () => null } });
  for (const f of ['share.js', 'buildshare.js', 'flight-entry.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), S);
  assert.equal(S.CNSShare.settingsDelta(), undefined, 'defaults: nothing to carry');
  S.CNSSettings.save({ practiceMargin: { enabled: true, pct: 0.2 }, winter: { enabled: true, capacityLoss: 0.15 } });
  const ms = plain(S.CNSShare.settingsDelta());
  assert.deepEqual(ms, { winter: { enabled: true, chargeSlower: 0.5, capacityLoss: 0.15 }, practiceMargin: { enabled: true, pct: 0.2, legMin: 10 } });
  assert.deepEqual(plain(S.CNSShare.decode(S.CNSShare.encode({ v: 1, ms }))).ms, ms);
  S.localStorage.setItem('cns_folder', JSON.stringify([trip(S, BETA, ['EHAM', 'LFPG'], 'one-way')]));
  assert.deepEqual(plain(S.CNSBuildShare.currentBuild().ms), ms, 'a network build too');
  const R = stack(); R.CNSSettings.save(ms);   // what opening the link does
  assert.deepEqual(plain(R.CNSSettings.practiceMargin()), { on: true, pct: 0.2, legMin: 10, factor: 1.2 }); near(R.CNSSettings.usableFraction(BETA), 0.65, 1e-9, 'usable');
});
