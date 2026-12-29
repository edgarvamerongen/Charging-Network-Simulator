/*
 * The reports (CNSReport.buildPayload, the source of the PDF and the workbook) against the simulated day: the same energy per
 * airport, and per visit the charge time of the charger it uses.
 * Run:  node --test tests/js_report_day.test.mjs
 */
import fs from 'node:fs'; import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, add, addVisit, folder, recompute, CH } from './network_kit.mjs';

const reports = () => { const S = app(); S.CNSUnits = { downloadBlob() {} }; S.CNSChargers = { get: () => null }; S.airportByIdent = {}; vm.runInContext(fs.readFileSync(new URL('../static/report.js', import.meta.url), 'utf8'), S); return S; };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const airport = (S, id) => S.CNSReport.buildPayload(id).airports[0];
/** Every charge flown at an airport on the simulated day. */
const charges = (S, id, trip) => S.CNSScheduler.runGlobal().lanes.filter(L => !trip || L.trip.id === trip).flatMap(L => L.rotations.flatMap(r => r.phases.filter(p => p.kind === 'charge' && p.ident === id && p.dur > 0)));
const MIX = S => { addVisit(S, 'va', 'vaeridion', 'EHLE', 250, 1, 'even'); addVisit(S, 'be', 'beta_plane', 'EHLE', 230, 3, 'even'); addVisit(S, 'pi', 'pipistrel_velis', 'EHLE', 40, 10, 'even'); };

test('a flight without a route brings no energy to a report, and its row says why', () => {
  const S = reports(); add(S, 'near', 'beta_plane', ['EHLE', 'EHGG'], 'retour', 2); add(S, 'far', 'beta_plane', ['EHLE', 'EHAM'], 'one-way', 4); recompute(S); assert.ok(airport(S, 'EHAM').dailyKwh > 40);
  S.CNSDemand.updateTrip('far', { feasible: false, infeasibleReason: 'no route' });   // what a recompute writes when winter or the margin rules it out
  for (const id of ['EHLE', 'EHGG', 'EHAM']) near(airport(S, id).dailyKwh, charges(S, id).reduce((s, p) => s + p.energy, 0), 1e-6, id);
  const row = airport(S, 'EHAM').contribs[0]; assert.equal(row.energyPerFlight, 0); assert.equal(row.chargeMin, 0); assert.equal(row.noRoute, true); assert.equal('noRoute' in airport(S, 'EHGG').contribs[0], false);
  near(S.CNSReport.buildPayload(null).totals.totalDailyKwh, charges(S, 'EHLE').concat(charges(S, 'EHGG')).reduce((s, p) => s + p.energy, 0), 1e-6, 'total');
});
test('a visit is timed on the charger it uses on the day, also beside a route, in winter, and when its own is not there', () => {
  for (const [name, cfg, ms] of [['default chargers', {}, {}], ['winter and margin', {}, { winter: { enabled: true }, practiceMargin: { enabled: true } }], ['without the 320 kW unit', { chargers: ['dc_1000', 'dc_250', 'dc_22'] }, {}], ['only a small one', { chargers: ['dc_50'] }, {}], ['two of each', { chargers: ['dc_1000', 'dc_320', 'dc_320', 'dc_22', 'dc_22'] }, {}]]) {
    const S = reports(); S.CNSSettings.save(ms); add(S, 'r', 'beta_plane', ['EHLE', 'EDWI'], 'retour', 4); MIX(S); S.CNSDemand.saveCfg({ EHLE: cfg });
    const rows = airport(S, 'EHLE').contribs; for (const [id, plane] of [['va', 'vaeridion'], ['be', 'beta_plane'], ['pi', 'pipistrel_velis']]) {
      const t = folder(S).find(x => x.id === id), row = rows.find(r => r.tripType === 'visit' && r.planeName === t.planeName), day = charges(S, 'EHLE', id); near(row.chargeMin, day[0].dur, 0.01, `${name}, ${plane}`);
      const kw = S.CNSScheduler.runGlobal().pools.EHLE[day[0].bays[0]].power; assert.equal(Object.values(CH).find(c => c.name === row.chargerName).power_kw, kw, `${name}, ${plane}: ${row.chargerName}`);
    }
  }
});
test('a route with a charger of its own is timed on that charger', () => {
  const S = reports(); add(S, 'r', 'beta_plane', ['EHLE', 'EDWI'], 'one-way', 1, { chargerOverride: 'dc_100' }); S.CNSDemand.saveCfg({ EDWI: { chargers: ['dc_320', 'dc_100'] } });
  near(airport(S, 'EDWI').contribs.find(c => c.role === 'dest').chargeMin, charges(S, 'EDWI')[0].dur, 1, 'pinned');
});
