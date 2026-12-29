/*
 * The features of one round together: expected traffic (visits), time windows, the practice margin, the winter day
 * and the grid limit all change the same day. Each has its own tests; these check that they add up.
 * Run:  node --test tests/js_combined.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), read = f => JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8'));
const PLANES = Object.fromEntries(read('tests/fixtures/planes.fixture.json').map(p => [p.id, p])), CH = Object.fromEntries(read('chargers.json').map(c => [c.id, c]));
const stack = () => { const S = loadStack(); vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'tariff.js'), 'utf8'), S); S.PLANES_BY_ID = PLANES; S.CNSSettings.reset(); S.CNSScheduler.init({ chargers: CH }); return S; };
const visit = (id, planeId, km, n) => { const p = PLANES[planeId], c = CH[p.default_charger_id || 'dc_320'], at = AP.EHAM;
  return { id, visit: true, tripType: 'training', fleetMode: 'separate', spread: 'even', trainingRangeKm: km, originIdent: 'EHAM', originName: at.name, originLat: at.lat, originLon: at.lon, destIdent: 'EHAM', destName: at.name, destLat: at.lat, destLon: at.lon,
    planeId, planeName: p.name, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh, chargerId: c.id, chargerName: c.name, chargerPower: c.power_kw, freqN: n, freqUnit: 'day', multiLeg: false, stops: [] }; };
const MIX = () => [visit('va', 'vaeridion', 250, 2), visit('be', 'beta_plane', 230, 6), visit('pi', 'pipistrel_velis', 40, 12)];
const put = (S, trips, cfg) => { S.localStorage.setItem('cns_folder', JSON.stringify(trips)); S.localStorage.setItem('cns_airport_cfg', JSON.stringify(cfg || {})); S.localStorage.removeItem('cns_schedule'); };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const charges = S => S.CNSScheduler.runGlobal().lanes.flatMap(L => L.rotations.flatMap(r => r.phases.filter(p => p.kind === 'charge' && p.dur > 0)));
const area = pts => pts.reduce((s, p, i) => i + 1 < pts.length ? s + p.kw * (pts[i + 1].t - p.t) / 60 : s, 0);
const MARGIN = { practiceMargin: { enabled: true } }, COLD = { winter: { enabled: true } };

test('a visit equals the same leg flown as a route, also with the practice margin and on a winter day', () => {
  const wp = k => ({ ident: k, ...AP[k] });
  for (const patch of [MARGIN, COLD, { ...MARGIN, ...COLD }]) for (const id of ['beta_plane', 'vaeridion']) {
    const S = stack(); S.CNSSettings.save(patch);
    const kw = CH[PLANES[id].default_charger_id].power_kw, route = S.CNSFlight.simulateTrip(PLANES[id], [wp('EHGG'), wp('EHAM')], { tripType: 'one-way', getChargerKw: () => kw });
    const v = S.CNSFlight.profileForTrip(visit('v', id, route.legs[0].rawKm, 1), { getChargerKw: () => kw }), a = route.charges[0], b = v.charges[0], tag = JSON.stringify(patch) + id;
    near(b.energyKwh, a.energyKwh, 1e-6, tag); near(b.chargeMin, a.chargeMin, 1e-6, tag); near(v.totals.flightMin, route.totals.flightMin, 1e-6, tag); near(v.availRangeKm, route.availRangeKm, 1e-6, tag);
  }
});
test('the margin and the cold change expected traffic: more energy, longer charges, the same number of landings', () => {
  const S = stack(); put(S, MIX(), { EHAM: { chargers: ['dc_320', 'dc_320', 'dc_250', 'dc_22', 'dc_22'] } });
  const sum = () => ({ n: charges(S).length, kwh: charges(S).reduce((s, c) => s + c.energy, 0), min: charges(S).reduce((s, c) => s + c.dur, 0) }), base = sum();
  S.CNSSettings.save(MARGIN); const m = sum(); near(m.kwh / base.kwh, 1.15, 0.002, 'energy with the margin'); assert.equal(m.n, base.n);
  S.CNSSettings.reset(); S.CNSSettings.save(COLD); const c = sum(); near(c.kwh, base.kwh, 1e-6, 'energy in the cold'); assert.ok(c.min > base.min * 1.3, `${c.min} vs ${base.min}`);
});
test('visits, a grid limit, time windows, margin and cold at once: never over the limit in force, every charge gets its energy', () => {
  const S = stack(), windows = [{ from: 540, to: 660, kw: 120, eur: 0.45 }, { from: 780, to: 840, kw: 0, eur: null }, { from: 1020, to: 1080, kw: null, eur: 0.9 }];
  put(S, MIX(), { EHAM: { chargers: ['dc_320', 'dc_320', 'dc_250', 'dc_22', 'dc_22'], gridLimitKw: 300, windows } });
  S.CNSSettings.save({ ...MARGIN, ...COLD, chargerEfficiency: { enabled: true, value: 0.9 } });
  const cfg = S.CNSDemand.loadCfg().EHAM, gm = S.CNSSettings.gridDemandFactor(), lc = S.CNSScheduler.loadCurve('EHAM');
  lc.pts.forEach(p => { const lim = S.CNSTariff.limitAt(cfg, p.t % 1440); if (lim != null) assert.ok(p.kw * gm <= lim + 1e-6, `${p.kw * gm} kW at ${p.t} over ${lim}`); });
  const want = charges(S).reduce((s, c) => s + c.energy, 0); assert.equal(S.CNSScheduler.smartAt('EHAM').unfinished, 0);
  near(area(lc.pts), want, want * 0.002, 'energy under the curve'); assert.ok(charges(S).length === 20, `${charges(S).length} charges`);
});
test('looking at the practice band never changes the day that is on screen', () => {
  const S = stack(); put(S, MIX(), { EHAM: { chargers: ['dc_320', 'dc_250', 'dc_22'], gridLimitKw: 250 } });
  const day = () => JSON.stringify(S.CNSScheduler.runGlobal().lanes.map(L => L.rotations.map(r => [r.takeoff, r.end, r.phases.map(p => [p.start, p.dur, p.power])]))), before = day(), stored = JSON.stringify([...['cns_folder', 'cns_airport_cfg', 'cns_schedule', S.CNSSettings.KEY].map(k => S.localStorage.getItem(k))]);
  const inside = S.CNSSettings.whatIf(MARGIN, () => day()); assert.notEqual(inside, before);
  assert.equal(day(), before); assert.equal(JSON.stringify([...['cns_folder', 'cns_airport_cfg', 'cns_schedule', S.CNSSettings.KEY].map(k => S.localStorage.getItem(k))]), stored);
  // a temporary setting inside a held run is seen, and gone afterwards
  assert.deepEqual([...S.CNSSettings.hold(() => [S.CNSSettings.practiceMargin().factor, S.CNSSettings.whatIf(MARGIN, () => S.CNSSettings.practiceMargin().factor), S.CNSSettings.practiceMargin().factor])], [1, 1.15, 1]);
});
