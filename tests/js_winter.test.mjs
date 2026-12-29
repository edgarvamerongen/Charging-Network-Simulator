/*
 * Winter day (CNSSettings.winter): a charge takes chargeSlower longer (the accepted power is lowered in the one place
 * that sizes charging, so time, power curve, peak and energy stay consistent) and capacityLoss of the battery is not
 * available in flight (less usable energy per leg, the reserve untouched). Off changes nothing.
 * Run:  node --test tests/js_winter.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLANES = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'planes.fixture.json'), 'utf8')).map(p => [p.id, p]));
const BETA = PLANES.beta_plane, VELIS = PLANES.pipistrel_velis, ELYSIAN = PLANES.elysian_e9x;
const EVTOL = { type: 'eVTOL', regime: 'IFR+reserves', battery_kwh: 160, range_km: 161, speed_kmh: 241 };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const plain = (o) => JSON.parse(JSON.stringify(o));
const wp = (k) => ({ ident: k, name: AP[k].name, lat: AP[k].lat, lon: AP[k].lon });
const stack = (save) => { const S = loadStack(); S.CNSSettings.reset(); if (save) S.CNSSettings.save(save); return S; };
const winter = (w) => ({ winter: Object.assign({ enabled: true }, w) });
const fly = (S, plane, ids, tripType, kw) => S.CNSFlight.simulateTrip(plane, ids.map(wp), { tripType: tripType || 'one-way', getChargerKw: () => kw || 320, trainingRangeKm: plane.training_range_km });

test('off by default; garbage falls back, out-of-range values are clamped', () => {
  const S = stack().CNSSettings;
  assert.deepEqual(plain(S.DEFAULTS.winter), { enabled: false, chargeSlower: 0.5, capacityLoss: 0.1 });
  assert.deepEqual(plain(S.winter()), { on: false, chargeSlower: 0, capacityLoss: 0 });
  assert.deepEqual(plain(stack(winter()).CNSSettings.winter()), { on: true, chargeSlower: 0.5, capacityLoss: 0.1 });
  const of = (w) => plain(stack(winter(w)).CNSSettings.winter());
  assert.equal(of({ chargeSlower: '<b>' }).chargeSlower, 0.5); assert.equal(of({ chargeSlower: 0 }).chargeSlower, 0); assert.equal(of({ chargeSlower: 99 }).chargeSlower, 2);
  assert.equal(of({ capacityLoss: 'x' }).capacityLoss, 0.1); assert.equal(of({ capacityLoss: 0 }).capacityLoss, 0); assert.equal(of({ capacityLoss: 5 }).capacityLoss, 0.5);
  assert.equal(S.activeFlags().winter, false); assert.equal(stack(winter()).CNSSettings.activeFlags().winter, true);
});

test('capacity: that share of the battery is not available, the reserve stays, for every aircraft type', () => {
  const S = stack(winter()).CNSSettings, W = stack().CNSSettings;
  for (const [name, p, warm] of [['CTOL', BETA, 0.8], ['eVTOL', EVTOL, 1 - (5 / 60) * 241 / 161], ['range includes reserves', Object.assign({}, BETA, { range_incl_reserves: true }), 1], ['no plane given', undefined, 0.8]]) {
    near(W.usableFraction(p), warm, 1e-9, name + ', mild'); near(S.usableFraction(p), warm - 0.1, 1e-9, name + ', winter');
    assert.equal(S.reserveLabel(p || BETA), W.reserveLabel(p || BETA), name + ': the reserve reads the same');
  }
  assert.equal(S.coldFraction({ battery_kwh: null, range_km: 800 }), 0, 'an aircraft without a battery in the catalog loses nothing');
  near(S.usableFraction({ battery_kwh: null, range_km: 800 }), 0.8, 1e-9, 'and keeps its reach');
  assert.equal(S.coldFraction({ id: 'hybrid', range_km: 611 }), 0, 'the catalog leaves the key out for such an aircraft');
  near(stack(winter()).CNSFlight.maxFlownLegKm({ id: 'hybrid', type: 'STOL', range_km: 611 }), stack().CNSFlight.maxFlownLegKm({ id: 'hybrid', type: 'STOL', range_km: 611 }), 1e-9, 'its reach in winter');
  const off = stack(Object.assign({ landingReserve: { enabled: false } }, winter())).CNSSettings;
  near(off.usableFraction(BETA), 0.9, 1e-9, 'landing reserve off');
  near(stack(Object.assign({ landingReserve: { minLandingSoc: 0.5 } }, winter({ capacityLoss: 0.5 }))).CNSSettings.usableFraction(BETA), 0.05, 1e-9, 'never below 5 %');
});

test('a shorter reach: the longest leg uses exactly what the cold battery has available', () => {
  for (const p of [BETA, VELIS, EVTOL, Object.assign({}, BETA, { range_incl_reserves: true })]) {
    const S = stack(winter()), usable = p.battery_kwh * S.CNSSettings.usableFraction(p);
    near(S.CNSFlight.legEnergyKwh(p, S.CNSFlight.maxFlownLegKm(p)), usable, 1e-6, 'E(longest leg)');
    assert.ok(S.CNSFlight.maxFlownLegKm(p) < stack().CNSFlight.maxFlownLegKm(p));
  }
  const mild = fly(stack(), BETA, ['EHAM', 'EHGG']), cold = fly(stack(winter()), BETA, ['EHAM', 'EHGG']);
  assert.equal(cold.legs[0].energyKwh, mild.legs[0].energyKwh, 'a leg does not use more energy'); assert.equal(cold.legs[0].flightMin, mild.legs[0].flightMin);
  const far = (S) => fly(S, BETA, ['EHAM', 'EGLL']).legs[0].overRange;   // 371 km + 10: 177 kWh fits 80 % of the battery (180), not 70 % (157.5)
  assert.equal(far(stack()), false); assert.equal(far(stack(winter())), true);
});

test('an en-route stop still charges enough to land the next leg on reserve + cold', () => {
  const S = stack(Object.assign({ chargeTarget: { enabled: false } }, winter())), prof = fly(S, BETA, ['EHGG', 'EHRD'], 'retour'), stop = prof.charges[0], next = prof.legs[1];
  near(next.socEndFrac, 0.3, 1e-9, 'lands with 20 % reserve + 10 % it cannot use'); near(stop.departSocFrac * 225, next.energyKwh + 0.3 * 225, 1e-6, 'departs with');
});

test('charging: exactly chargeSlower longer for the same energy, taper or not, whatever caps the power', () => {
  for (const save of [{}, { chargeTaper: { enabled: false } }]) for (const [p, ids, kw] of [[BETA, ['EHAM', 'LFPG'], 320], [BETA, ['EHAM', 'LFPG'], 1000], [VELIS, ['EHRD', 'EHAM'], 250], [ELYSIAN, ['EHAM', 'LFPG'], 1000]]) {
    const a = fly(stack(save), p, ids, 'one-way', kw).charges[0], b = fly(stack(Object.assign({}, save, winter())), p, ids, 'one-way', kw).charges[0];
    near(b.energyKwh, a.energyKwh, 1e-9, 'same energy'); near(b.chargeMin, a.chargeMin * 1.5, 1e-6, 'time'); near(b.powerKw, a.powerKw / 1.5, 1e-9, 'power');
  }
  assert.equal(stack(winter({ chargeSlower: 0 })).CNSSettings.effectiveChargePower(320, 225, 400), 320);
  assert.equal(stack(winter()).CNSSettings.acceptanceKw(320, 225, 400), 320, 'the rating the pack can take, before the cold');
});

// ---- the scheduler's day --------------------------------------------------------------------------------------------
const CH = { dc: { id: 'dc', name: 'DC', power_kw: 320 }, mw: { id: 'mw', name: 'MW', power_kw: 1000 } };
const trip = (S, id, plane, a, b, extra) => { const o = wp(a), d = wp(b); return Object.assign({ id, planeId: plane.id, planeName: plane.name, battery: plane.battery_kwh, range_km: plane.range_km, speed_kmh: plane.speed_kmh, tripType: 'one-way', freqN: 1, freqUnit: 'day', chargerId: 'dc', chargerPower: 320,
  originIdent: a, originName: o.name, originLat: o.lat, originLon: o.lon, destIdent: b, destName: d.name, destLat: d.lat, destLon: d.lon, flightTimeH: S.CNSRouting.haversineKm(o, d) / plane.speed_kmh }, extra); };
function day(save, trips, cfg) { const S = stack(save); S.localStorage.setItem('cns_folder', JSON.stringify(trips(S))); S.localStorage.setItem('cns_airport_cfg', JSON.stringify(cfg || {})); S.CNSScheduler.init({ chargers: CH });
  const charges = S.CNSScheduler.runGlobal().lanes.flatMap(L => L.rotations.flatMap(r => r.phases.filter(p => p.kind === 'charge'))); return { S, charges }; }
/** kWh under the load curve: the energy the day's power really adds up to. */
const area = (S, id) => { const pts = S.CNSScheduler.loadCurve(id).pts; let e = 0; for (let i = 0; i + 1 < pts.length; i++) e += pts[i].kw * (pts[i + 1].t - pts[i].t) / 60; return e; };

test("scheduler: power, duration and peak follow together, also for an aircraft on several chargers", () => {
  for (const [name, plane, cfg, a, b] of [['one charger', BETA, {}, 'EHAM', 'LFPG'], ['two chargers at once', ELYSIAN, { LFPG: { chargers: ['mw', 'mw'] } }, 'EHAM', 'LFPG'], ['capped by the aircraft', VELIS, {}, 'EHRD', 'EHAM']]) {
    const mk = (S) => [trip(S, 't', plane, a, b)], mild = day(null, mk, cfg), cold = day(winter(), mk, cfg), p = mild.charges[0], q = cold.charges[0];
    near(q.energy, p.energy, 1e-9, name + ' energy'); near(q.power, p.power / 1.5, 1e-9, name + ' power (once, not per charger and again in total)'); near(q.dur, p.dur * 1.5, 1e-6, name + ' time');
    near(cold.S.CNSScheduler.summary(b).peakKw, mild.S.CNSScheduler.summary(b).peakKw / 1.5, 1e-6, name + ' peak');
    near(area(cold.S, b), q.energy, q.energy * 0.02, name + ' energy under the curve');
  }
});

test('scheduler: with a grid limit the draw stays under it and every charge still gets its energy', () => {
  const mk = (S) => [0, 1, 2].map(i => trip(S, 't' + i, BETA, 'EHAM', 'LFPG')), cfg = { LFPG: { chargers: ['dc', 'dc', 'dc'], gridLimitKw: 300 } };
  const mild = day(null, mk, cfg), cold = day(winter(), mk, cfg);
  assert.ok(cold.S.CNSScheduler.loadCurve('LFPG').peakKw <= 300 + 1e-6, 'under the limit');
  assert.ok(cold.S.CNSScheduler.loadCurve('LFPG', { free: true }).peakKw < mild.S.CNSScheduler.loadCurve('LFPG', { free: true }).peakKw, 'less demand to shave');
  const want = cold.charges.reduce((s, c) => s + c.energy, 0); near(area(cold.S, 'LFPG'), want, want * 0.02, 'energy');
});
