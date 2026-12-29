/*
 * Expected traffic (visits): a trip with tripType 'training' + visit:true. One airport; the aircraft flies in from
 * somewhere unspecified, charges to full and leaves. The energy must be that of an ordinary leg of the same length,
 * the landings are spread over the day, and everything that lists or exports trips must call it a visit.
 * No server: the engines run in a vm on the fixture catalog.
 * Run:  node --test tests/js_visits.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'planes.fixture.json'), 'utf8'));
const PLANES = Object.fromEntries(FIX.map(p => [p.id, p]));
const CH = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(REPO, 'chargers.json'), 'utf8')).map(c => [c.id, c]));
const EVTOL = { id: 'evtol', name: 'Test eVTOL', type: 'eVTOL', battery_kwh: 150, range_km: 161, speed_kmh: 322, regime: 'IFR+reserves', default_charger_id: 'dc_250' };
const NOBATT = { id: 'nobatt', name: 'Hybrid without a battery', type: 'STOL', battery_kwh: null, range_km: 611, speed_kmh: 324, regime: 'IFR+reserves' };

const stack = () => { const S = loadStack(); S.PLANES_BY_ID = { ...PLANES, evtol: EVTOL, nobatt: NOBATT }; S.CNSSettings.reset(); S.CNSScheduler.init({ chargers: CH }); return S; };
const visit = (id, planeId, km, n, extra) => { const p = { ...PLANES, evtol: EVTOL, nobatt: NOBATT }[planeId], c = CH[p.default_charger_id || 'dc_320'];
  return { id, visit: true, tripType: 'training', fleetMode: 'separate', spread: 'even', trainingRangeKm: km,
    originIdent: 'EHAM', originName: AP.EHAM.name, originLat: AP.EHAM.lat, originLon: AP.EHAM.lon, destIdent: 'EHAM', destName: AP.EHAM.name, destLat: AP.EHAM.lat, destLon: AP.EHAM.lon,
    planeId, planeName: p.name, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh, chargerId: c.id, chargerName: c.name, chargerPower: c.power_kw,
    freqN: n, freqUnit: 'day', multiLeg: false, stops: [], ...extra }; };
const put = (S, trips, sched) => { S.localStorage.setItem('cns_folder', JSON.stringify(trips)); S.localStorage.setItem('cns_airport_cfg', '{}'); if (sched === undefined) S.localStorage.removeItem('cns_schedule'); else S.localStorage.setItem('cns_schedule', JSON.stringify(sched)); };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
/** Landing time of every aircraft of a trip on the simulated day, in minutes. */
const landings = (S, id) => S.CNSScheduler.runGlobal().lanes.filter(L => L.trip.id === id).flatMap(L => L.rotations.map(r => r.takeoff + r.phases.filter(p => p.kind === 'fly').reduce((s, p) => s + p.dur, 0)));
const KM = (a, b) => { const R = Math.PI / 180, x = Math.sin((b.lat - a.lat) * R / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin((b.lon - a.lon) * R / 2) ** 2; return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)); };

// ---- energy -------------------------------------------------------------------------------------------------------
test('a visit charges exactly what the same leg flown as a route charges at its destination', () => {
  const S = stack(), wp = k => ({ ident: k, ...AP[k] }), km = KM(AP.EHGG, AP.EHAM);
  const settings = { default: s => s.reset(), 'airways + efficiency': s => { s.reset(); s.save({ routingPadding: { enabled: true, factor: 1.1 }, chargerEfficiency: { enabled: true } }); }, 'no climb': s => { s.reset(); s.save({ climbModel: { enabled: false } }); }, 'SID/STAR 25': s => { s.reset(); s.save({ sidStarPadding: { enabled: true, km: 25 } }); } };
  for (const [name, set] of Object.entries(settings)) for (const id of ['beta_plane', 'vaeridion', 'evtol']) {
    set(S.CNSSettings);
    const kw = CH[(id === 'evtol' ? EVTOL : PLANES[id]).default_charger_id].power_kw, plane = id === 'evtol' ? EVTOL : PLANES[id];
    const route = S.CNSFlight.simulateTrip(plane, [wp('EHGG'), wp('EHAM')], { tripType: 'one-way', getChargerKw: () => kw });
    const v = S.CNSFlight.profileForTrip(visit('v', id, km, 1), { getChargerKw: () => kw });
    const a = route.charges[0], b = v.charges[0];
    near(b.energyKwh, a.energyKwh, 1e-6, `${name} ${id} energy`); near(b.gridKwh, a.gridKwh, 1e-6, `${name} ${id} grid`);
    near(b.chargeMin, a.chargeMin, 1e-6, `${name} ${id} charge time`); near(b.arrivalSocFrac, a.arrivalSocFrac, 1e-9, `${name} ${id} arrival`);
    near(v.totals.flightMin, route.totals.flightMin, 1e-6, `${name} ${id} flight time`); near(v.legs[0].distKm, route.legs[0].distKm, 1e-6);
    assert.equal(b.role, 'visit'); assert.equal(b.ident, 'EHAM'); assert.equal(b.departSocFrac, 1); assert.equal(v.visit, true);
  }
});
test('the wind does not touch a visit: its direction is unknown', () => {
  const S = stack(), still = S.CNSFlight.profileForTrip(visit('v', 'beta_plane', 200, 1));
  S.CNSSettings.save({ wind: { enabled: true, fromDeg: 0, kt: 40 } });
  near(S.CNSFlight.profileForTrip(visit('v', 'beta_plane', 200, 1)).charges[0].energyKwh, still.charges[0].energyKwh, 1e-9);
});
test('too far is reported, never capped; the airport abroad and the poles change nothing', () => {
  const S = stack(), ok = S.CNSFlight.profileForTrip(visit('v', 'beta_plane', 300, 1)), far = S.CNSFlight.profileForTrip(visit('v', 'beta_plane', 480, 1));
  assert.equal(ok.legs[0].overRange, false); assert.equal(far.legs[0].overRange, true);
  assert.ok(far.legs[0].energyKwh > far.usable_kwh); assert.equal(far.errors.length, 1);
  assert.ok(ok.availRangeKm > 370 && ok.availRangeKm < 390, `reach ${ok.availRangeKm}`);
  assert.equal(S.CNSFlight.profileForTrip(visit('v', 'beta_plane', ok.availRangeKm - 0.01, 1)).legs[0].overRange, false);
  assert.equal(S.CNSFlight.profileForTrip(visit('v', 'beta_plane', ok.availRangeKm + 0.01, 1)).legs[0].overRange, true);
  for (const [lat, lon] of [[-33.9, 151.2], [78.2, 15.5], [0, -179.9], [-89, 0]]) near(S.CNSFlight.profileForTrip(visit('v', 'beta_plane', 300, 1, { originLat: lat, originLon: lon, destLat: lat, destLon: lon })).charges[0].energyKwh, ok.charges[0].energyKwh, 1e-6, `${lat}`);
});
test('a real training flight keeps its own model', () => {
  const S = stack(), t = { ...visit('t', 'pipistrel_velis', 40, 1), visit: undefined, spread: undefined }, p = S.CNSFlight.profileForTrip(t);
  assert.equal(p.charges[0].role, 'training'); assert.equal(p.visit, undefined);
  near(p.charges[0].energyKwh, 22 / 87.5 * 40, 1e-9);                                  // linear, no climb
  assert.equal(S.CNSDemand.roleAt(t, 'EHAM'), 'training');
});

// ---- the day ------------------------------------------------------------------------------------------------------
const MIX = () => [visit('va', 'vaeridion', 320, 1), visit('be', 'beta_plane', 230, 3), visit('pi', 'pipistrel_velis', 40, 10)];
test('even: the landings are spread between 08:00 and 20:00, equally far apart over all types together', () => {
  const S = stack(); put(S, MIX());
  const all = ['va', 'be', 'pi'].flatMap(id => landings(S, id)).sort((a, b) => a - b);
  assert.equal(all.length, 14); assert.ok(all[0] >= 480 && all[13] <= 1200, `${all[0]}..${all[13]}`);
  const gaps = all.slice(1).map((t, i) => t - all[i]); assert.ok(Math.min(...gaps) >= 51 - 1e-6 && Math.max(...gaps) <= 52 + 1e-6, gaps.join(' '));
  const be = landings(S, 'be').sort((a, b) => a - b); assert.ok(be[1] - be[0] > 180 && be[2] - be[1] > 180, `beta ${be}`);   // each type keeps its own rhythm
  assert.deepEqual(landings(S, 'pi'), (put(S, MIX()), landings(S, 'pi')), 'not deterministic');
});
test('peaks: half between 08:00 and 10:30, half between 16:00 and 18:30', () => {
  const S = stack(); put(S, MIX().map(t => ({ ...t, spread: 'peaks' })));
  const all = ['va', 'be', 'pi'].flatMap(id => landings(S, id)), am = all.filter(t => t >= 480 && t <= 630), pm = all.filter(t => t >= 960 && t <= 1110);
  assert.equal(am.length, 7); assert.equal(pm.length, 7);
  assert.equal(landings(S, 'pi').filter(t => t < 700).length, 5);
});
test('no two aircraft land in the same minute, whatever the mix', () => {
  const S = stack(), ids = ['beta_plane', 'vaeridion', 'pipistrel_velis', 'evtol'];
  for (const [ns, spreads] of [[[1, 3, 10, 7], ['even']], [[2, 2, 2, 2], ['even']], [[200, 200, 100, 200], ['even']], [[33, 40, 50, 20], ['peaks']], [[9, 12, 30, 5], ['even', 'peaks']], [[200, 1, 60, 1], ['even', 'peaks']]]) {
    const trips = ns.map((n, i) => visit('v' + i, ids[i], 40, n, { spread: spreads[i % spreads.length] })), r = S.CNSScheduler.visitArrivals(trips);
    const all = trips.flatMap(t => r[t.id]); assert.equal(all.length, ns.reduce((a, b) => a + b, 0));
    assert.equal(new Set(all.map(Math.round)).size, all.length, `${ns} ${spreads}: two landings in one minute`);
    assert.ok(all.every(t => t >= 480 && t <= 1200 && Number.isInteger(t)));
  }
});
test('more landings than minutes still gives every aircraft a landing', () => {
  const S = stack(), trips = [0, 1, 2, 3, 4].map(i => visit('v' + i, 'pipistrel_velis', 40, 200, { spread: 'peaks' })), r = S.CNSScheduler.visitArrivals(trips);
  trips.forEach(t => assert.equal(r[t.id].length, 200));
});
test('auto: placed by the scheduler, like any other trip', () => {
  const S = stack(); put(S, [visit('pi', 'pipistrel_velis', 40, 6, { spread: 'auto' })]);
  const g = S.CNSScheduler.runGlobal(); assert.ok(g.lanes.every(L => L.rotations.every(r => !r.fixed)));
  assert.equal(S.CNSScheduler.fixedCount(), 0);
  g.lanes.forEach(L => L.rotations[0].phases.forEach(p => assert.ok(!(p.wait > 0), 'waits')));
});
test('auto: nobody waits at any mix, and the charger never does two aircraft at once', () => {
  const S = stack();
  for (const [v, b, p] of [[1, 3, 10], [2, 7, 25], [0, 12, 3], [4, 4, 4]]) {
    put(S, [visit('va', 'vaeridion', 320, v), visit('be', 'beta_plane', 230, b), visit('pi', 'pipistrel_velis', 40, p)].filter(t => t.freqN).map(t => ({ ...t, spread: 'auto' })));
    const byBay = {}, g = S.CNSScheduler.runGlobal();
    g.lanes.forEach(L => L.rotations[0].phases.forEach(q => { if (q.kind !== 'charge') return; assert.ok(!(q.wait > 0.01), `${L.trip.id} waits ${q.wait} min in ${v}/${b}/${p}`); (byBay[q.bays[0]] = byBay[q.bays[0]] || []).push([q.start, q.start + q.dur]); }));
    Object.values(byBay).forEach(l => l.sort((x, y) => x[0] - y[0]).forEach((q, i) => { if (i) assert.ok(q[0] >= l[i - 1][1], 'overlap'); }));
    assert.ok(S.CNSScheduler.loadCurve('EHAM').peakKw <= 1342 + 1e-6);
  }
});
test('one a day and one a week are one landing on the modelled day', () => {
  const S = stack(); put(S, [visit('va', 'vaeridion', 320, 1), visit('be', 'beta_plane', 230, 1, { freqUnit: 'week' })]);
  assert.equal(landings(S, 'va').length, 1); assert.equal(landings(S, 'be').length, 1);
  near(S.CNSDemand.flightsPerDay(visit('be', 'beta_plane', 230, 1, { freqUnit: 'week' })), 1 / 7, 1e-12);
});
test('a spread landing is flown as set: it can be moved and released, the others stay', () => {
  const S = stack(); put(S, MIX()); const SC = S.CNSScheduler, before = landings(S, 'pi');
  assert.equal(SC.fixedCount(), 0, 'nobody fixed anything yet'); assert.ok(SC.runGlobal().lanes.every(L => L.rotations.every(r => r.fixed)));
  const fly = before[2] - SC.instanceStarts(MIX()[2])[2];
  SC.setTakeoff('pi', 2, 900 - fly);
  const after = landings(S, 'pi'); near(after[2], 900, 0.01); after.forEach((t, k) => { if (k !== 2) near(t, before[k], 1e-6, 'moved ' + k); });
  assert.equal(SC.fixedCount(), 1); SC.setTakeoff('pi', 2, null); assert.equal(SC.fixedCount(), 0);
  assert.equal(SC.runGlobal().lanes.filter(L => L.trip.id === 'pi')[2].rotations[0].fixed, false);
});
test('changing the number per day spreads again, and so does releasing all', () => {
  const S = stack(); put(S, MIX()); const SC = S.CNSScheduler; SC.setTakeoff('pi', 0, 700);
  S.localStorage.setItem('cns_folder', JSON.stringify(MIX().map(t => t.id === 'pi' ? { ...t, freqN: 4 } : t)));
  const all = ['va', 'be', 'pi'].flatMap(id => landings(S, id)).sort((a, b) => a - b); assert.equal(all.length, 8);
  const gaps = all.slice(1).map((t, i) => t - all[i]); assert.ok(Math.min(...gaps) >= 89 && Math.max(...gaps) <= 91, gaps.join(' '));
  SC.setTakeoff('pi', 0, 700); SC.releaseAll(); assert.equal(SC.fixedCount(), 0); ['va', 'be', 'pi'].flatMap(id => landings(S, id)).sort((a, b) => a - b).forEach((t, i) => near(t, all[i], 1e-9));
});
test('a longer flight in moves the take-off, not the landing', () => {
  const S = stack(); put(S, MIX()); const t0 = landings(S, 'be');
  S.localStorage.setItem('cns_folder', JSON.stringify(MIX().map(t => t.id === 'be' ? { ...t, trainingRangeKm: 380 } : t)));
  landings(S, 'be').forEach((t, k) => near(t, t0[k], 1e-6));
});
test('peak and energy on the day equal the visits: no charge is lost or doubled', () => {
  const S = stack(); put(S, MIX()); const lc = S.CNSScheduler.loadCurve('EHAM'); let kwh = 0;
  lc.pts.forEach((p, i) => { if (i + 1 < lc.pts.length) kwh += p.kw * (lc.pts[i + 1].t - p.t) / 60; });
  const want = MIX().reduce((s, t) => s + S.CNSFlight.profileForTrip(t).charges[0].energyKwh * t.freqN, 0);
  let booked = 0; S.CNSScheduler.runGlobal().lanes.forEach(L => L.rotations.forEach(r => r.phases.forEach(p => { if (p.kind === 'charge') booked += p.energy; })));
  near(booked, want, 1e-6); assert.ok(kwh >= want && (kwh - want) / want < 0.02, `${kwh} vs ${want}`);   // a step series: each minute holds its first value of a falling taper
  assert.ok(lc.peakKw >= 700 && lc.peakKw <= 1160, `peak ${lc.peakKw}`);              // the 9-seater at the 800 kW it accepts, less the taper
});
test('a small aircraft never blocks the megawatt unit: a visit charges on the charger made for it', () => {
  const S = stack(); put(S, MIX()); const g = S.CNSScheduler.runGlobal(), power = {};
  assert.deepEqual([...g.pools.EHAM.map(b => b.power)], [1000, 320, 22]);
  g.lanes.forEach(L => L.rotations.forEach(r => r.phases.forEach(p => { if (p.kind === 'charge') (power[L.trip.id] = power[L.trip.id] || new Set()).add(g.pools.EHAM[p.bays[0]].power); })));
  assert.deepEqual([...power.pi], [22]); assert.deepEqual([...power.be], [320]); assert.deepEqual([...power.va], [1000]);
  // the right charger taken away: the next one up serves it, never "no charger"
  S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHAM: { chargers: ['dc_1000', 'dc_320'] } }));
  S.CNSScheduler.runGlobal().lanes.filter(L => L.trip.id === 'pi').forEach(L => assert.equal(S.CNSScheduler.runGlobal().pools.EHAM[L.rotations[0].phases[1].bays[0]].power, 320));
  // only a small one left: everybody uses it
  S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHAM: { chargers: ['dc_100'] } }));
  assert.ok(S.CNSScheduler.runGlobal().lanes.every(L => L.rotations[0].phases[1].dur > 0));
});
test('a long queue under a grid limit: the day ends, the limit holds, everybody gets the energy', () => {
  const S = stack(); put(S, [visit('pi', 'pipistrel_velis', 40, 40, { spread: 'peaks' })]);   // 20 aircraft in one queue used to double the events until the browser hung
  S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHAM: { chargers: ['dc_22', 'dc_22'], gridLimitKw: 30 } }));
  const t0 = Date.now(), g = S.CNSScheduler.runGlobal(), each = S.CNSFlight.profileForTrip(visit('pi', 'pipistrel_velis', 40, 40)).charges[0].energyKwh; assert.ok(Date.now() - t0 < 20000);
  assert.ok(S.CNSScheduler.loadCurve('EHAM').peakKw <= 30 + 1e-6); assert.equal(g.lanes.length, 40);
  g.lanes.forEach(L => { const c = L.rotations[0].phases[1]; assert.ok(c.dur > 0 && c.start >= L.rotations[0].takeoff); if (!c.series) return near(c.energy, each, 1e-9);
    const kwh = c.series.reduce((s, p, i) => s + p.kw * ((i + 1 < c.series.length ? c.series[i + 1].t : c.start + c.dur) - p.t) / 60, 0); near(kwh, each, 1e-6); });
});
test('an eVTOL visit and an aircraft without a battery run through the day', () => {
  const S = stack(); put(S, [visit('ev', 'evtol', 60, 4), visit('nb', 'nobatt', 200, 2)]);
  assert.equal(landings(S, 'ev').length, 4); assert.equal(landings(S, 'nb').length, 2);
  assert.ok(S.CNSScheduler.summary('EHAM').peakKw > 0);
  assert.equal(S.CNSFlight.profileForTrip(visit('nb', 'nobatt', 200, 2)).charges[0].energyKwh, 0);
});

// ---- the model around it ------------------------------------------------------------------------------------------
test('demand: role visit, one contribution with the energy per visit, nothing when it cannot be flown', () => {
  const S = stack(); put(S, [{ ...visit('be', 'beta_plane', 230, 3), legEnergy: 118.5 }, { ...visit('x', 'beta_plane', 480, 1), legEnergy: 200, feasible: false }]);
  const a = S.CNSDemand.computeAirports().EHAM; assert.equal(a.contribs.length, 2); assert.equal(a.contribs[0].role, 'visit'); assert.equal(a.contribs[0].base, 118.5); assert.equal(a.contribs[1].base, 0);
  assert.equal(S.CNSDemand.roleAt(a.contribs[0].t, 'EHAM'), 'visit'); assert.equal(S.CNSDemand.roleAt(a.contribs[0].t, 'EHGG'), null);
  const p = S.CNSFlight.profileForTrip(a.contribs[0].t); assert.equal(S.CNSFlight.chargeEnergyAt(p, a.contribs[0]), p.charges[0].energyKwh);
});
test('recompute: feasibility and energy follow the settings, and it says why in words', () => {
  const S = stack(), ctx = { planeFor: t => PLANES[t.planeId], availableRangeKm: () => 0, allAirports: [], allowedTypes: [], allowedIdents: new Set() };
  const [ok, far] = S.CNSRecompute.recomputeAll([visit('a', 'beta_plane', 330, 1), visit('b', 'beta_plane', 480, 1)], ctx);
  assert.equal(ok.feasible, true); assert.ok(ok.legEnergy > 140 && ok.legEnergy < 180); assert.ok(ok.flightTimeH > 1.3); assert.equal(ok.trainingRangeKm, 330); assert.equal(ok.visit, true);
  assert.equal(far.feasible, false); assert.match(far.infeasibleReason, /^480 km is too far on one charge: at most 378 km at the current settings$/);
  S.CNSSettings.save({ landingReserve: { minLandingSoc: 0.4 } });
  assert.equal(S.CNSRecompute.recomputeFlight(ok, ctx).feasible, false);
  S.CNSSettings.reset(); assert.equal(S.CNSRecompute.recomputeFlight({ ...ok, feasible: false }, ctx).feasible, true);
  const t = S.CNSRecompute.recomputeFlight({ ...visit('t', 'pipistrel_velis', 87.5, 1), visit: undefined }, ctx); assert.equal(t.feasible, true);   // training as before
});
test('a phone (no flight engine loaded) still gets landings, energy and a peak', () => {
  const S = stack(), done = S.CNSRecompute.recomputeAll(MIX(), { planeFor: t => PLANES[t.planeId] }); const want = done.map(t => S.CNSFlight.profileForTrip(t).totals.flightMin);
  delete S.CNSFlight; S.window.CNSFlight = undefined; put(S, done);
  assert.equal(landings(S, 'pi').length, 10); assert.ok(landings(S, 'pi').every(t => t >= 480 && t <= 1200));
  const L = S.CNSScheduler.runGlobal().lanes[0]; near(L.rotations[0].phases[0].dur, want[0], 1e-6);
  assert.ok(S.CNSScheduler.summary('EHAM').peakKw > 0); assert.equal(S.CNSDemand.computeAirports().EHAM.contribs.length, 3);
});

// ---- share links --------------------------------------------------------------------------------------------------
function share(S) { const sb = { window: {}, console, JSON, CNSDemand: S.CNSDemand, CNSState: S.CNSState, CNSSettings: S.CNSSettings }; vm.createContext(sb); vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'buildshare.js'), 'utf8'), sb); return sb.window.CNSBuildShare; }
const local = { planeById: id => PLANES[id], chargerById: id => CH[id] };
test('a share link restores visits exactly: distance, spread, number and moved landings', async () => {
  const S = stack(); put(S, [visit('be', 'beta_plane', 231.5, 3, { spread: 'peaks' }), { ...visit('tr', 'pipistrel_velis', 87.5, 5), visit: undefined, spread: undefined, fleetMode: 'shared' }, visit('pi', 'pipistrel_velis', 40, 10, { spread: 'auto', freqUnit: 'week' })]);
  S.CNSScheduler.setTakeoff('be', 1, 700); const a = landings(S, 'be'), blob = JSON.parse(JSON.stringify(share(S).currentBuild()));
  const T = stack(); await share(T).applyBuild(blob, null, local); const F = T.CNSDemand.loadFolder();
  assert.deepEqual(F.map(t => [t.id, !!t.visit, t.tripType, t.trainingRangeKm, t.spread, t.freqN, t.freqUnit, t.fleetMode]), [['be', true, 'training', 231.5, 'peaks', 3, 'day', 'separate'], ['tr', false, 'training', undefined, undefined, 5, 'day', 'shared'], ['pi', true, 'training', 40, 'auto', 10, 'week', 'separate']]);
  landings(T, 'be').forEach((t, k) => near(t, a[k], 1e-6));
  near(T.CNSFlight.profileForTrip(F[0]).charges[0].energyKwh, S.CNSFlight.profileForTrip(S.CNSDemand.loadFolder()[0]).charges[0].energyKwh, 1e-9);
});
test('a hand-made link cannot put nonsense in a visit', async () => {
  const S = stack(), fl = [{ id: 'x', p: 'beta_plane', c: 'dc_320', t: 'training', fn: 2, fu: 'day', o: { i: 'EHAM', n: 'A', la: 52.3, lo: 4.7 }, vi: { km: '<b>', sp: 'constructor' } }, { id: 'y', p: 'beta_plane', c: 'dc_320', t: 'one-way', fn: 1, fu: 'day', o: { i: 'EHAM', la: 52.3, lo: 4.7 }, d: { i: 'EHGG', la: 53.1, lo: 6.6 }, vi: { km: -5, sp: 'even' } }];
  await share(S).applyBuild({ k: 'build', v: 1, fl }, null, local); const [x, y] = S.CNSDemand.loadFolder();
  assert.equal(x.trainingRangeKm, 0); assert.equal(x.spread, 'even'); assert.equal(y.visit, undefined);
  assert.equal(landings(S, 'x').length, 2);
});

// ---- PDF and XLSX payloads -----------------------------------------------------------------------------------------
function reports(S) {
  S.CNSUnits = { downloadBlob() {} }; S.CNSChargers = { get: () => null }; S.CHARGERS_BY_ID = CH; S.airportByIdent = {};
  for (const f of ['charging.js', 'report.js', 'spreadsheet.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), S);
  return S;
}
test('the PDF payload calls them visits, counts them apart from routes and prints the energy the screen shows', () => {
  const S = reports(stack()); put(S, [...MIX(), visit('far', 'beta_plane', 480, 2, { feasible: false })]); const p = S.CNSReport.buildPayload('EHAM'), a = p.airports[0];
  assert.equal(p.totals.flightCount, 0); assert.equal(p.totals.visitsPerDay, 14);
  assert.deepEqual([...a.contribs.map(c => c.tripType)], ['visit', 'visit', 'visit', 'visit']); assert.deepEqual([...a.contribs.map(c => c.flownKm)], [320, 230, 40, 480]);
  assert.equal(a.contribs[3].tooFar, true); assert.equal(a.contribs[3].energyPerFlight, 0);
  near(a.dailyKwh, MIX().reduce((s, t) => s + S.CNSFlight.profileForTrip(t).charges[0].energyKwh * t.freqN, 0), 1e-6);
  assert.ok(!/training/i.test(JSON.stringify(p)), 'says training somewhere');
  assert.deepEqual([...p.chargers.map(c => c.id)], ['dc_1000', 'dc_320', 'dc_22']); assert.ok(p.routes.every(r => r.waypoints.length === 1));
  const want = Math.max(...S.CNSScheduler.loadCurve('EHAM').pts.map(q => q.kw)); near(a.peakKw, want, 1e-6);
});
test('printed day: the visits of one entry share lines without overlap, every landing kept', () => {
  const S = reports(stack()); put(S, [visit('pi', 'pipistrel_velis', 40, 200)]);
  S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHAM: { chargers: new Array(20).fill('dc_22') } }));
  const rot = S.CNSReport.buildPayload('EHAM').airports[0].rotations; assert.ok(rot.length <= 40, `${rot.length} lines`);
  assert.equal(rot.reduce((s, r) => s + r.instances.length, 0), 200);
  rot.forEach(r => { assert.equal(r.role, 'visit'); r.instances.forEach((x, i) => { if (i) assert.ok(x.start >= Math.max(...r.instances[i - 1].phases.map(p => r.instances[i - 1].start + p.start + p.dur)) - 1e-6); }); });
});
test('a report without visits is unchanged in shape', () => {
  const S = reports(stack()); put(S, [{ ...visit('t', 'pipistrel_velis', 87.5, 2), visit: undefined, spread: undefined }]); const p = S.CNSReport.buildPayload('EHAM');
  assert.equal(p.totals.flightCount, 1); assert.equal('visitsPerDay' in p.totals, false); assert.equal(p.airports[0].contribs[0].tripType, 'training'); assert.equal('flownKm' in p.airports[0].contribs[0], false);
  assert.equal(p.routes[0].waypoints.length, 2);
});
