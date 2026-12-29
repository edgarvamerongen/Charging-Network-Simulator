/*
 * Re-planning a saved network (CNSRecompute): a setting switched on and off again leaves every route as it was planned.
 * Run:  node --test tests/js_replan.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, add, folder, recompute, AIRPORTS } from './network_kit.mjs';

const ring = t => [t.originIdent, ...(t.stops || []).map(s => s.ident), t.destIdent, t.originIdent].join('-');
const kwh = (S, t) => S.CNSFlight.profileForTrip(t).charges.reduce((s, c) => s + c.energyKwh, 0);
const WINTER = { winter: { enabled: true } };

test('a circular route returns to its own far point when winter goes off again', () => {
  const S = app(); add(S, 'c', 'beta_plane', ['EHLE', 'EDDL', 'EDFH'], 'circular', 1); recompute(S);
  const before = folder(S)[0]; assert.equal(ring(before), 'EHLE-EDDL-EDFH-EHLE');
  S.CNSSettings.save(WINTER); recompute(S); const cold = folder(S)[0];
  assert.ok(ring(cold).startsWith('EHLE-EDDL-EDFH-') && cold.stops.length > before.stops.length, 'the test needs a closing stop in winter: ' + ring(cold)); assert.equal(cold.namedDestIdent, 'EDFH');
  recompute(S); assert.equal(ring(folder(S)[0]), ring(cold), 'the same settings again');
  S.CNSSettings.reset(); recompute(S); const after = folder(S)[0];
  assert.equal(ring(after), ring(before)); assert.equal(after.destName, before.destName); assert.equal(after.destLat, before.destLat); assert.ok(Math.abs(kwh(S, after) - kwh(S, before)) < 1e-6);
});
test('so does every ring around the Low Countries, also one saved before the far point was named', () => {
  const near = AIRPORTS.filter(a => a.type !== 'small_airport' && a.rwy_paved_m > 1200 && a.latitude_deg > 48.5 && a.latitude_deg < 55 && a.longitude_deg > 1 && a.longitude_deg < 13).map(a => a.ident).sort();
  let n = 7, grew = 0; const pick = () => near[(n = (n * 1103515245 + 12345) % 2147483648) % near.length];
  for (let i = 0; i < 40; i++) {
    const ids = [...new Set([pick(), pick(), pick()])]; if (ids.length < 3) continue;
    const S = app(); add(S, 'c', 'beta_plane', ids, 'circular', 1, i % 2 ? { namedDestIdent: undefined } : {}); recompute(S); const mild = folder(S)[0]; if (mild.feasible === false) continue;
    S.CNSSettings.save(WINTER); recompute(S); if (folder(S)[0].stops.length > mild.stops.length) grew++;
    S.CNSSettings.reset(); recompute(S); assert.equal(ring(folder(S)[0]), ring(mild), ids.join('-'));
  }
  assert.ok(grew >= 3, `only ${grew} rings changed in winter: the test proves nothing`);
});
