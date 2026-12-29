/*
 * The forecast (static/weather.js, CNSSettings.windLeg with a place, the route search in it): what a field says at a
 * point and a height, the wind along a leg, the text a field travels in, share links, the two bounds that prune the
 * route search, and that Off and By hand give the figures they always gave.
 * Run:  node --test tests/js_weather.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLANES = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'planes.fixture.json'), 'utf8')).map(p => [p.id, p]));
const REAL = JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'weather', 'field-nl-de.json'), 'utf8'));
const BETA = PLANES.beta_plane, VELIS = PLANES.pipistrel_velis;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const plain = (o) => JSON.parse(JSON.stringify(o));
const random = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };   // the same numbers every run

/** The whole stack with weather.js in it, as the desktop page loads it. */
function stack(save) {
  const S = loadStack(); S.btoa = btoa; S.atob = atob;
  vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'weather.js'), 'utf8'), S);
  S.CNSSettings.reset(); if (save) S.CNSSettings.save(save); return S;
}
/** A field in the server's format from wind(lat, lon, level) -> [u, v] in 0.1 m/s. */
function make({ la0 = 45, lo0 = 0, d = 0.5, nla = 21, nlo = 31, lv = [100, 1000, 3000], z = () => 0, wind = () => [0, 0], temp = () => 100 } = {}) {
  const grid = (f) => Array.from({ length: nla * nlo }, (_, i) => f(la0 + Math.floor(i / nlo) * d, lo0 + (i % nlo) * d));
  return { fmt: 1, source: 'test', run: '2026-12-29T06:00Z', valid: '2026-12-29T14:00Z', la0, lo0, d, nla, nlo, lv,
    u: lv.map((_, k) => grid((a, o) => wind(a, o, k)[0])), v: lv.map((_, k) => grid((a, o) => wind(a, o, k)[1])), t: lv.map((_, k) => grid((a, o) => temp(a, o, k))),
    s: { z: grid(z), u: grid((a, o) => wind(a, o, -1)[0]), v: grid((a, o) => wind(a, o, -1)[1]), t: grid((a, o) => temp(a, o, -1)) } };
}
/** Put a field in force the way the shell does. */
function live(S, raw, more) { const f = S.CNSWeather.check(plain(raw)); assert.ok(f, 'the field is valid'); const key = S.CNSWeather.keep(f, { got: 1 }); S.CNSSettings.save({ wind: Object.assign({ enabled: true, mode: 'live', key, hour: raw.valid }, more) }); return f; }
const typed = (u, v) => ({ fromDeg: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360, kt: Math.hypot(u, v) * 0.36 / 1.852 });
const pt = (lat, lon) => ({ lat, lon });

// ---------- what a field says --------------------------------------------------------------------------------------
test('at a node on a level: the recorded values themselves; in between: linear in place and height', () => {
  const S = stack(), W = S.CNSWeather, f = W.check(plain(REAL));
  const i = 12 * f.nlo + 10, lat = f.la0 + 12 * f.d, lon = f.lo0 + 10 * f.d, k = 4, z = REAL.s.z[i], w = typed(REAL.u[k][i], REAL.v[k][i]);
  const p = W.at(f, lat, lon, REAL.lv[k] - z);
  near(p.kt, w.kt, 1e-9, 'speed'); near(p.fromDeg, w.fromDeg, 1e-9, 'direction'); near(p.tempC, REAL.t[k][i] / 10, 1e-9, 'temperature');
  const g = W.check(make({ wind: (a, o, l) => [Math.round((a - 45) * 10 + (o + l * 5)), 0], temp: () => 50 }));   // linear everywhere
  near(W.at(g, 47.3, 4.1, 1000).kt * 1.852 / 0.36, 23 + 4.1 + 5, 0.51, 'between four nodes');
  near(W.at(g, 47, 4, 2000).kt * 1.852 / 0.36, 20 + 4 + 7.5, 1e-9, 'half way two levels');
  near(W.at(g, 47, 4, 9000).kt * 1.852 / 0.36, 20 + 4 + 10, 1e-9, 'above the highest level: that level');
});

test('height is above the ground: levels below the terrain are skipped, very low flight uses the 10 m wind', () => {
  const S = stack(), W = S.CNSWeather, wind = (a, o, k) => [[100, 200, 300][k] ?? 40, 0], u = (p) => p.kt * 1.852 / 0.36;
  const flat = W.check(make({ wind })), high = W.check(make({ wind, z: () => 1500 }));
  near(u(W.at(flat, 50, 5, 1000)), 200, 1e-9, 'sea level ground: the level at 1,000 m');
  near(u(W.at(high, 50, 5, 1500)), 300, 1e-9, 'ground at 1,500 m, 1,500 m above it: the level at 3,000 m');
  near(u(W.at(high, 50, 5, 10)), 40, 1e-9, '10 m above it: the 10 m wind, not the level at 1,000 m under the hill');
  near(u(W.at(high, 50, 5, 755)), 40 + 260 / 2, 1e-9, 'half way the 10 m wind and the lowest usable level');
  near(u(W.at(flat, 50, 5, 3)), 40, 1e-9, 'lower still: the 10 m wind');
  assert.equal(Math.round(u(W.ground(high, 50, 5))), 40); near(W.ground(high, 50, 5).tempC, 10, 1e-9, '2 m temperature');
});

test('missing values: the other corners take over; nothing at all is no wind; a missing level is bridged', () => {
  const S = stack(), W = S.CNSWeather, raw = make({ wind: () => [100, 0] }), at = (j, i) => j * raw.nlo + i;
  raw.u[1][at(10, 10)] = null; raw.v[0][at(4, 4)] = null;
  [[20, 20], [20, 21], [19, 20], [19, 21]].forEach(([j, i]) => { raw.u.forEach(a => { a[at(j, i)] = null; }); raw.s.u[at(j, i)] = null; });
  const f = W.check(raw), u = (p) => p && p.kt * 1.852 / 0.36;
  near(u(W.at(f, 50.1, 5.1, 1000)), 100, 1e-9, 'level missing at one corner');
  near(u(W.at(f, 47, 2, 100)), 100, 1e-9, 'lowest level missing on the node');
  assert.equal(W.at(f, 54.75, 10.25, 1000), null, 'no wind on any corner');
  near(u(W.at(f, 54.75, 9.75, 1000)), 100, 1e-9, 'two corners left');
  assert.ok(W.leg(f, pt(54.7, 10.2), pt(54.8, 10.3), 1000, 250).gap === 1);
});

test('the edges, longitudes past 180 and either way round; outside there is no wind', () => {
  const S = stack(), W = S.CNSWeather, f = W.check(make({ la0: -10, lo0: 170, d: 1, nla: 21, nlo: 21, wind: (a, o) => [Math.round(o - 170) * 10, 0] }));
  const u = (la, lo) => { const p = W.at(f, la, lo, 1000); return p && Math.round(p.kt * 1.852 / 0.36); };
  assert.deepEqual([u(0, 170), u(0, 180), u(0, -180), u(0, -175), u(0, 185), u(0, -170)], [0, 100, 100, 150, 150, 200]);
  assert.deepEqual([u(-10, 170), u(10, -170)], [0, 200], 'the corners belong to it');
  assert.deepEqual([u(0, 169.9), u(0, -169.9), u(10.1, 175), u(-10.1, 175)], [null, null, null, null]);
  const over = W.leg(f, pt(0, 178), pt(0, -178), 1000, 250), east = W.leg(f, pt(0, 178), pt(0, 182), 1000, 250);
  near(over.factor, east.factor, 1e-12, 'a leg over the date line'); assert.ok(over.headKt < 0 && !over.gap);
  assert.ok(W.covers(f, [pt(0, 178), pt(5, -172)])); assert.ok(!W.covers(f, [pt(0, 178), pt(5, 0)]));
});

test('a wrong answer is no field: sizes, texts for numbers, infinities, levels that do not rise', () => {
  const W = stack().CNSWeather, bad = (change) => { const r = make(); change(r); return W.check(plain(r)); };
  assert.ok(W.check(make()));
  for (const [name, change] of [['fmt', r => { r.fmt = 2; }], ['short column', r => { r.u[0].pop(); }], ['a level less', r => { r.v.pop(); }], ['text', r => { r.t[0][5] = '<b>'; }], ['a gale nobody has seen', r => { r.u[1][3] = 99999; }],
    ['levels', r => { r.lv = [100, 90, 3000]; }], ['too large', r => { r.nla = 1e6; }], ['past the pole', r => { r.la0 = 85; }], ['time', r => { r.valid = 'now'; }], ['no surface', r => { delete r.s; }], ['zero step', r => { r.d = 0; }]]) assert.equal(bad(change), null, name);
  for (const v of [null, 'x', [], {}, 5]) assert.equal(W.check(v), null);
  const evil = make(); evil.source = 'NOAA\u0007<img src=x>' + 'y'.repeat(100); assert.equal(W.check(evil).source.length, 40);
});

// ---------- the wind along a leg ----------------------------------------------------------------------------------------
test('a uniform field gives exactly what the same wind typed by hand gives', () => {
  const rnd = random(7), D = 180 / Math.PI;
  for (let n = 0; n < 60; n++) {
    const u = Math.round(rnd() * 400 - 200), v = Math.round(rnd() * 400 - 200); if (!u && !v) continue;
    const S = stack(), H = stack({ wind: Object.assign({ enabled: true }, typed(u, v)) }), tas = 120 + rnd() * 500;
    live(S, make({ la0: -20, lo0: -30, d: 2, nla: 41, nlo: 41, wind: () => [u, v] }));
    const cmp = (a, b, tol, what) => { const c = S.CNSRouting.courseDeg(a, b), x = S.CNSSettings.windLeg(c, tas, { from: a, to: b, altM: 700 }), y = H.CNSSettings.windLeg(c, tas);
      assert.equal(x.ok, y.ok, what); if (!y.ok) return; for (const k of ['factor', 'gsKmh', 'headKt', 'wcaDeg']) near(x[k], y[k], tol * Math.max(1, Math.abs(y[k])), `${what} ${k}`); };
    // one piece (any course), and long legs that keep their course: along a meridian and the equator
    const la = rnd() * 50, lo = rnd() * 30, br = rnd() * 2 * Math.PI;
    cmp(pt(la, lo), pt(la + 0.3 * Math.cos(br), lo + 0.3 * Math.sin(br)), 1e-9, 'short leg');
    cmp(pt(la, lo), pt(la - 9, lo), 1e-9, 'south'); cmp(pt(0, lo), pt(0, lo - 11), 1e-9, 'west along the equator');
    // any long leg: the pieces of at most 50 km, each with its own course, added up
    const a = pt(la, lo), b = pt(la + rnd() * 6 - 3, lo + rnd() * 8 - 4), km = S.CNSRouting.haversineKm(a, b), N = Math.ceil(km / 50), g = [a];
    const xyz = (p) => [Math.cos(p.lat / D) * Math.cos(p.lon / D), Math.cos(p.lat / D) * Math.sin(p.lon / D), Math.sin(p.lat / D)], A = xyz(a), B = xyz(b), w = km / 6371;
    for (let i = 1; i <= N; i++) { const p = A.map((q, m) => (Math.sin((1 - i / N) * w) * q + Math.sin(i / N * w) * B[m]) / Math.sin(w)); g.push(pt(Math.asin(p[2]) * D, Math.atan2(p[1], p[0]) * D)); }
    const parts = g.slice(1).map((q, i) => H.CNSSettings.windLeg(S.CNSRouting.courseDeg(g[i], q), tas)); if (parts.some(p => !p.ok)) continue;
    near(S.CNSSettings.windLeg(0, tas, { from: a, to: b, altM: 700 }).factor, parts.reduce((s, p) => s + p.factor, 0) / N, 1e-9, 'long leg');
  }
});

test('a wind that turns halfway: head and tail are flown piece by piece, not averaged first', () => {
  const S = stack(); live(S, make({ la0: -5, lo0: 0, d: 1, nla: 11, nlo: 11, wind: (a, o) => [o < 5 ? 200 : o > 5 ? -200 : 0, 0] }));   // 20 m/s: tail, then head
  const w = S.CNSSettings.windLeg(90, 250, { from: pt(0, 0), to: pt(0, 10), altM: 500 });
  near(w.headKt, 0, 0.5, 'on average nothing'); assert.ok(w.factor > 1.07, `but it costs: ${w.factor}`);   // (250/322 + 250/178) / 2 = 1.09
  assert.equal(S.CNSSettings.windLeg(90, 60, { from: pt(0, 0), to: pt(0, 10), altM: 500 }).ok, false, 'too strong anywhere on the leg');
  const half = S.CNSSettings.windLeg(270, 250, { from: pt(0, 5.2), to: pt(0, -4.8), altM: 500 }); near(half.gap, 0.48, 0.03, 'half of it outside the area'); assert.ok(half.factor > 1);
});

test('the engine: legs, a turning point, a return; a visit and a circuit stay in still air', () => {
  const S = stack(), C = stack(); live(S, REAL);
  const wp = (k) => ({ ident: k, name: AP[k].name, lat: AP[k].lat, lon: AP[k].lon }), fly = (s, plane, ids, type, o) => s.CNSFlight.simulateTrip(plane, ids.map(wp), Object.assign({ tripType: type }, o));
  const out = fly(S, BETA, ['EHRD', 'EHGG'], 'one-way').legs[0], back = fly(S, BETA, ['EHGG', 'EHRD'], 'one-way').legs[0], calm = fly(C, BETA, ['EHRD', 'EHGG'], 'one-way').legs[0];
  assert.ok(out.headKt < -5 && back.headKt > 5, `a westerly: ${out.headKt} / ${back.headKt}`); assert.ok(out.energyKwh < calm.energyKwh && back.energyKwh > calm.energyKwh);
  near(out.flightMin, calm.flightMin * out.airKm / out.distKm, 1e-9, 'time goes with the air km'); near(out.distKm, calm.distKm, 1e-12, 'the ground distance stays');
  const ret = fly(S, BETA, ['EHRD', 'EHGG'], 'retour'); assert.ok(ret.totals.energyUsedKwh > fly(C, BETA, ['EHRD', 'EHGG'], 'retour').totals.energyUsedKwh, 'a round trip in wind costs');
  assert.deepEqual(plain(fly(S, BETA, ['EHAM'], 'training', { trainingRangeKm: 100, visit: true })), plain(fly(C, BETA, ['EHAM'], 'training', { trainingRangeKm: 100, visit: true })), 'a visit');
  assert.deepEqual(plain(fly(S, VELIS, ['EHAM'], 'training', { trainingRangeKm: 60 })), plain(fly(C, VELIS, ['EHAM'], 'training', { trainingRangeKm: 60 })), 'a circuit');
  assert.equal(out.windGap, undefined); assert.ok(fly(S, BETA, ['EHAM', 'EHRD'], 'one-way', { legVias: [[pt(52, -3)]] }).legs[0].windGap > 0.3, 'a leg that leaves the area says so');
});

test('cruise height: the plan\'s own, the catalog\'s, else by kind; and it decides the wind', () => {
  const S = stack().CNSSettings, h = (p) => S.cruiseAltM(p);
  assert.deepEqual([h({ type: 'eVTOL', regime: 'IFR+reserves' }), h({ type: 'eVTOL', regime: 'VFR' }), h({ type: 'CTOL', regime: 'VFR', seats: 6 }), h({ type: 'CTOL', regime: 'IFR', seats: 19 }), h({ type: 'STOL', regime: 'IFR+reserves', seats: 9 }), h({ regime: 'IFR', seats: 30 }), h({ regime: 'IFR' }), h(undefined)], [450, 450, 900, 3000, 3000, 6000, 3000, 3000]);
  assert.equal(h({ regime: 'VFR', cruise_alt_m: 2400 }), 2400); assert.equal(h({ regime: 'VFR', cruise_alt_m: 'x' }), 900);
  const L = stack(); live(L, make({ wind: (a, o, k) => [k < 1 ? 50 : 300, 0] })); const f = (s) => s.CNSRouting.windFactor(pt(50, 5), pt(50, 6), VELIS);
  const high = f(L); L.CNSSettings.save({ wind: { altFt: 500 } }); assert.equal(Math.round(L.CNSSettings.cruiseAltM(VELIS)), 152); assert.ok(f(L) > high + 0.1, `${f(L)} vs ${high}`);
  assert.equal(L.CNSSettings.forecast().altFt, 500);
  for (const bad of ['<b>', -5, 0, null]) { L.CNSSettings.save({ wind: { altFt: bad } }); assert.equal(L.CNSSettings.cruiseAltM(VELIS), 900); }
});

// ---------- nothing else changes ---------------------------------------------------------------------------------------------
/** The wind triangle and its two bounds as they were before there was a forecast (settings.js, December 2026). */
function before(w, courseDeg, tasKmh) {
  const tas = +tasKmh || 0; if (!w.enabled || !(tas > 0) || !(+w.kt > 0)) return { factor: 1, gsKmh: tas, headKt: 0, wcaDeg: 0, ok: true };
  const V = +w.kt * 1.852, th = ((+w.fromDeg || 0) - (+courseDeg || 0)) * Math.PI / 180, head = V * Math.cos(th), cross = V * Math.sin(th);
  if (Math.abs(cross) >= tas) return { factor: 10, gsKmh: 0, headKt: head / 1.852, wcaDeg: 90, ok: false };
  const wca = Math.asin(cross / tas), gs = tas * Math.cos(wca) - head;
  if (!(gs > tas / 10)) return { factor: 10, gsKmh: Math.max(0, gs), headKt: head / 1.852, wcaDeg: wca * 180 / Math.PI, ok: false };
  return { factor: tas / gs, gsKmh: gs, headKt: head / 1.852, wcaDeg: wca * 180 / Math.PI, ok: true };
}
test('off and by hand: the same figures to the last digit, whatever place comes with the question', () => {
  const rnd = random(11), S = stack(), C = S.CNSSettings;
  for (let n = 0; n < 4000; n++) {
    const w = { enabled: rnd() > 0.2, fromDeg: Math.floor(rnd() * 36) * 10, kt: Math.floor(rnd() * 11) * 5 }, c = rnd() * 360, tas = 60 + rnd() * 600, a = pt(rnd() * 120 - 60, rnd() * 360 - 180), b = pt(rnd() * 120 - 60, rnd() * 360 - 180);
    if (n % 40 === 0) { S.w = w; C.save({ wind: w }); }
    const was = before(S.w, c, tas); assert.deepEqual(plain(C.windLeg(c, tas, { from: a, to: b, altM: 900 })), was); assert.deepEqual(plain(C.windLeg(c, tas)), was);
    const V = S.w.kt * 1.852, on = S.w.enabled && S.w.kt > 0;
    assert.equal(C.windWorstFactor(tas, BETA, a), on ? (V < tas * 0.9 ? tas / (tas - V) : 10) : 1); assert.equal(C.windBestFactor(tas, BETA), on ? Math.min(1, before(S.w, (S.w.fromDeg + 180) % 360, tas).factor) : 1);
  }
  assert.equal(C.forecast(), null); assert.equal(C.DEFAULTS.wind.mode, undefined);
});

test('forecast chosen but not loaded (yet): the plan is in still air, also where weather.js is not loaded (the phone)', () => {
  const S = stack({ wind: { enabled: true, mode: 'live', key: 'nosuch', kt: 40, fromDeg: 90 } }), P = loadStack(), C = stack(), wps = ['EHAM', 'LFPG'].map(k => ({ ident: k, name: k, lat: AP[k].lat, lon: AP[k].lon }));
  P.CNSSettings.save({ wind: { enabled: true, mode: 'live', key: 'nosuch', kt: 40, fromDeg: 90 } });
  for (const s of [S, P]) { assert.deepEqual(plain(s.CNSFlight.simulateTrip(BETA, wps, { tripType: 'retour' })), plain(C.CNSFlight.simulateTrip(BETA, wps, { tripType: 'retour' }))); assert.equal(s.CNSSettings.forecast(), null); assert.equal(s.CNSSettings.windWorstFactor(250, BETA), 1); assert.equal(s.CNSSettings.windBestFactor(250, BETA), 1); }
});

// ---------- the route search --------------------------------------------------------------------------------------------------
/** The cheapest route when every airport is tried from every other: no reach, no corridor, no estimate. */
function everything(S, O, D, plane, airports, maxLeg, bothWays) {
  const N = [O, ...airports.map(a => ({ ident: a.ident, lat: a.latitude_deg, lon: a.longitude_deg, alternate_km: a.alternate_km, alternate_ident: a.alternate_ident })), D], by = Object.fromEntries(airports.map(a => [a.ident, a]));
  const need = (a, b) => { const d = S.CNSRouting.haversineKm(a, b), ak = +b.alternate_km || 0, alt = by[b.alternate_ident]; return d * S.CNSRouting.windFactor(a, b, plane) + (ak ? ak * S.CNSRouting.divertWindFactor(b, pt(alt.latitude_deg, alt.longitude_deg), plane).factor : 0); };
  const cost = N.map(() => Infinity), from = N.map(() => -1), done = N.map(() => false); cost[0] = 0;
  for (;;) { let i = -1; cost.forEach((c, k) => { if (!done[k] && c < Infinity && (i < 0 || c < cost[i])) i = k; }); if (i < 0) return null; if (i === N.length - 1) break; done[i] = true;
    N.forEach((b, j) => { if (done[j] || j === i || need(N[i], b) > maxLeg || (bothWays && need(b, N[i]) > maxLeg)) return; const t = cost[i] + S.CNSRouting.haversineKm(N[i], b) + (j === N.length - 1 ? 0 : 25); if (t < cost[j]) { cost[j] = t; from[j] = i; } }); }
  const out = []; for (let i = N.length - 1; i > 0; i = from[i]) out.unshift(N[i].ident); return out.slice(0, -1).join();
}
test('a jet in one corner: the search finds the route a search without any pruning finds', () => {
  const jet = (a, o) => (a > 49 && o > 5 ? [400, 40] : [30, -20]);   // 40 m/s in the north-east, calm elsewhere
  const rnd = random(23), S = stack(); live(S, make({ la0: 44, lo0: -2, d: 0.5, nla: 25, nlo: 37, wind: jet }));
  const airports = Array.from({ length: 60 }, (_, i) => ({ ident: 'A' + i, name: 'A' + i, type: 'medium_airport', latitude_deg: 45 + rnd() * 10, longitude_deg: -1 + rnd() * 16, rwy_paved_m: 2000 }));
  airports.forEach(a => { const n = airports.filter(b => b !== a).sort((p, q) => S.CNSRouting.haversineKm(pt(a.latitude_deg, a.longitude_deg), pt(p.latitude_deg, p.longitude_deg)) - S.CNSRouting.haversineKm(pt(a.latitude_deg, a.longitude_deg), pt(q.latitude_deg, q.longitude_deg)))[0]; a.alternate_ident = n.ident; a.alternate_km = S.CNSRouting.haversineKm(pt(a.latitude_deg, a.longitude_deg), pt(n.latitude_deg, n.longitude_deg)); });
  const node = (a) => ({ ident: a.ident, name: a.name, lat: a.latitude_deg, lon: a.longitude_deg, alternate_km: a.alternate_km, alternate_ident: a.alternate_ident });
  const best = S.CNSSettings.windBestFactor, seen = { found: 0, none: 0, missed: 0 };
  for (let n = 0; n < 50; n++) {
    let o = airports[Math.floor(rnd() * 60)], d = airports[Math.floor(rnd() * 60)]; if (o === d) continue;
    if (n % 5 && o.longitude_deg > d.longitude_deg) [o, d] = [d, o];   // mostly with the jet: into it there is no route at all
    const maxLeg = 260 + rnd() * 60, bothWays = n % 5 === 0, rest = airports.filter(a => a !== o && a !== d), full = everything(S, node(o), node(d), BETA, airports, maxLeg, bothWays);
    const plan = () => { const r = S.CNSRouting.planRoute({ origin: node(o), destination: node(d), plane: BETA, allAirports: airports, allowedTypes: ['medium_airport'], options: { maxLegKm: maxLeg, detourCap: 50, maxStops: 60, bothWays, typePenalty: { medium_airport: 0 } } }); return r.error ? null : Array.from(r.stops, s => s.ident).join(); };
    assert.equal(plan(), full, `${o.ident} -> ${d.ident}, reach ${Math.round(maxLeg)} km${bothWays ? ', both ways' : ''}`); full == null ? seen.none++ : seen.found++;
    S.CNSSettings.windBestFactor = () => 1; if (plan() !== full) seen.missed++; S.CNSSettings.windBestFactor = best;   // what this test is for: without the bound routes are missed
  }
  assert.ok(seen.found > 25 && seen.none > 0 && seen.missed > 2, JSON.stringify(seen));
});

test('a divert to an alternate nobody knows is reckoned with the wind at the arrival, not with the jet far away', () => {
  const S = stack(); live(S, make({ wind: (a, o) => (o > 12 ? [900, 0] : [0, 0]) }));
  const O = { ident: 'O', lat: 50, lon: 2 }, D = { ident: 'D', lat: 50, lon: 3, alternate_km: 40, alternate_ident: 'GONE' };
  assert.ok(S.CNSSettings.windWorstFactor(250, BETA) > 9); assert.equal(S.CNSSettings.windWorstFactor(250, BETA, D), 1);
  assert.equal(S.CNSRouting.planRoute({ origin: O, destination: D, plane: BETA, allAirports: [], allowedTypes: [], options: { maxLegKm: 120 } }).legCount, 1);   // 71 + 40 km
});

// ---------- the network's day ---------------------------------------------------------------------------------------------------
test('the timeline flies in the wind too, on every kind of trip, fresh from the server and after a recompute', () => {
  const CH = { dc: { id: 'dc', name: 'DC', power_kw: 320 } }, wp = (k) => ({ ident: k, name: AP[k].name, lat: AP[k].lat, lon: AP[k].lon });
  const airports = Object.keys(AP).map(k => ({ ident: k, name: k, type: 'medium_airport', latitude_deg: AP[k].lat, longitude_deg: AP[k].lon, alternate_km: 0, rwy_paved_m: 3000 }));
  const flown = (S, t) => { S.localStorage.setItem('cns_folder', JSON.stringify([t])); S.CNSScheduler.init({ chargers: CH }); return Array.from(S.CNSScheduler.runGlobal().lanes[0].rotations[0].phases.filter(p => p.kind === 'fly'), p => p.dur); };
  for (const [ids, type] of [[['EHRD', 'EHGG'], 'one-way'], [['EHRD', 'EHGG'], 'retour'], [['LFPG', 'EHRD', 'EHGG'], 'one-way'], [['EHAM', 'EHRD', 'EHGG'], 'retour'], [['EHAM', 'EHRD', 'EHGG'], 'circular']]) {
    const S = stack(), o = wp(ids[0]), d = wp(ids.at(-1)), stops = ids.slice(1, -1).map(wp), chain = type === 'retour' ? [...ids, ...ids.slice(0, -1).reverse()] : type === 'circular' ? [...ids, ids[0]] : ids;
    const h = chain.slice(1).map((b, i) => S.CNSRouting.haversineKm(wp(chain[i]), wp(b)) / BETA.speed_kmh);   // /api/simulate: still air
    const t = { id: 't', planeId: BETA.id, planeName: BETA.name, battery: BETA.battery_kwh, range_km: BETA.range_km, speed_kmh: BETA.speed_kmh, tripType: type, freqN: 1, freqUnit: 'day', chargerId: 'dc', chargerName: 'DC', chargerPower: 320, flightTimeH: h.reduce((a, b) => a + b, 0),
      originIdent: o.ident, originName: o.name, originLat: o.lat, originLon: o.lon, destIdent: d.ident, destName: d.name, destLat: d.lat, destLon: d.lon };
    if (stops.length || type === 'circular') Object.assign(t, { multiLeg: true, stops: stops.map(s => Object.assign({ _manual: true }, s)), charges: [], legs: h.map((x, i) => ({ from: { ident: chain[i] }, to: { ident: chain[i + 1] }, flight_time_h: x, energy_kwh: 1 })) });
    const again = () => S.CNSRecompute.recomputeFlight(t, { allAirports: airports, allowedTypes: ['medium_airport'], allowedIdents: new Set(), routingOptions: {}, planeFor: () => BETA, availableRangeKm: (p) => S.CNSFlight.maxFlownLegKm(p) - S.CNSSettings.sidStarPaddingKm(p) });
    const calm = flown(S, t), calmAgain = flown(S, again()); live(S, REAL);
    const factors = chain.slice(1).map((b, i) => S.CNSRouting.windFactor(wp(chain[i]), wp(b), BETA)), name = `${ids.join('-')} ${type}`;
    assert.ok(factors.some(x => Math.abs(x - 1) > 0.02), name + ': there is wind'); const re = again(); assert.equal(re.feasible, true, name);
    flown(S, t).forEach((m, i) => near(m, calm[i] * factors[i], 1e-6, `${name} leg ${i + 1}, fresh`));
    flown(S, re).forEach((m, i) => near(m, calmAgain[i] * factors[i], 1e-6, `${name} leg ${i + 1}, recomputed`));
    S.CNSSettings.save({ wind: { enabled: false } }); flown(S, re).forEach((m, i) => near(m, calmAgain[i], 1e-6, name + ': switched off, the stored legs carry no wind'));
  }
});

// ---------- the text a field travels in -------------------------------------------------------------------------------------------
test('pack and unpack lose nothing; a damaged text is no field', () => {
  const S = stack(), W = S.CNSWeather, f = W.check(plain(REAL)); f.u[2][7] = NaN; f.z[3] = NaN;
  const p = W.pack(f), g = W.unpack(plain(p)); assert.deepEqual([g.la0, g.lo0, g.d, g.nla, g.nlo, g.run, g.valid, g.source], [f.la0, f.lo0, f.d, f.nla, f.nlo, f.run, f.valid, f.source]);
  for (const k of ['u', 'v', 't']) f[k].forEach((a, l) => assert.deepEqual(Array.from(g[k][l]), Array.from(a), k + l)); for (const k of ['z', 'su', 'sv', 'st']) assert.deepEqual(Array.from(g[k]), Array.from(f[k]), k);
  assert.equal(W.keyOf(p), W.keyOf(W.pack(g))); assert.ok(p.b.length < 60000, `${p.b.length} characters for 102 KB`);
  const bad = (c) => { const q = plain(p); c(q); return W.unpack(q); };
  for (const [name, c] of [['cut off', q => { q.b = q.b.slice(0, 4000); }], ['too long', q => { q.b += 'AAAA'; }], ['not base64', q => { q.b = '<script>'; }], ['another size', q => { q.g[3] = 22; }], ['huge', q => { q.g[3] = 1e9; }], ['level gone', q => { q.lv.pop(); }], ['garbage', q => { q.b = btoa('\xff'.repeat(5000)); }], ['time', q => { q.h = '<b>'; }], ['no grid', q => { q.g = 'x'; }]]) assert.equal(bad(c), null, name);
  for (const v of [null, 5, 'x', [], { f: 1 }]) assert.equal(W.unpack(v), null);
});

test('one field in force: its key changes with any value, it survives a reload, another tab\'s field is not taken for it', () => {
  const S = stack(), W = S.CNSWeather, f = W.check(plain(REAL)), key = W.keep(f, { got: 5 }), stamp = () => S.CNSSettings.stamp(); live(S, REAL); const a = stamp();
  const other = plain(REAL); other.u[3][40] += 1; live(S, other); assert.notEqual(stamp(), a, 'the settings stamp notices one changed value');
  vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'weather.js'), 'utf8'), S);   // the page again, with the same storage
  assert.ok(S.CNSSettings.forecast(), 'still there'); assert.equal(S.CNSWeather.about(S.CNSSettings.loadAll().wind.key).got, 1);
  assert.equal(S.CNSWeather.get(key), null, 'the field before it is not'); assert.equal(S.CNSWeather.get(''), null);
  S.localStorage.setItem(W.STORE, '{broken'); vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'weather.js'), 'utf8'), S); assert.equal(S.CNSSettings.forecast(), null);
  S.localStorage.setItem = () => { throw new Error('full'); }; assert.ok(S.CNSWeather.get(S.CNSWeather.keep(S.CNSWeather.check(plain(REAL)))), 'storage full: this page still has it');
});

// ---------- share links ---------------------------------------------------------------------------------------------------------------
const ROUTE = ['LFPG', 'EHRD', 'EHGG'].map(k => pt(AP[k].lat, AP[k].lon));
const linkOf = (S, o) => S.CNSWeather.intoLink({ v: 1, o: 'LFPG', d: 'EHGG', ms: { wind: S.CNSSettings.loadAll().wind } }, Object.assign({ points: ROUTE, alts: [S.CNSSettings.cruiseAltM(BETA), S.CNSSettings.cruiseAltM(VELIS)] }, o));
test('a link freezes the weather: who opens it gets the same figures to the last digit', () => {
  const S = stack(); live(S, REAL, { now: true, altFt: undefined });
  const st = plain(linkOf(S, { air: { EHGG: { station: 'EHGG', km: 0, kind: 'report', time: '2026-12-29T13:55Z', wind: { from: 240, kt: 13, gust: null }, visM: 10000, visMore: true, ceilFt: 3400, tempC: 9, wx: '-RA', cat: 'ok' } } }));
  assert.ok(JSON.stringify(st).length < 40000, String(JSON.stringify(st).length)); assert.equal(st.wx.c, undefined, 'not coarsened'); assert.ok(st.wx.lv.length < 12 && st.wx.t === 0, 'not what no aircraft needs');
  const R = stack({ wind: { enabled: true, mode: 'live', key: 'mine', now: true, altFt: 5000 } });   // the reader has a forecast and a height of his own
  R.CNSSettings.save(R.CNSWeather.fromLink(st)); const w = R.CNSSettings.forecast();
  assert.deepEqual([w.valid, w.run, w.source, w.frozen, w.altFt], [REAL.valid, REAL.run, 'NOAA GFS', true, null]); assert.equal(R.CNSSettings.loadAll().wind.now, undefined);
  for (const plane of [BETA, VELIS]) for (let i = 0; i < 2; i++) for (const [a, b] of [[ROUTE[i], ROUTE[i + 1]], [ROUTE[i + 1], ROUTE[i]]]) assert.equal(R.CNSRouting.windFactor(a, b, plane), S.CNSRouting.windFactor(a, b, plane));
  assert.equal(R.CNSWeather.about(R.CNSSettings.loadAll().wind.key).air.EHGG.ceilFt, 3400);
  const again = plain(linkOf(R, {})); assert.equal(again.wx.b, st.wx.b, 'shared again: the same weather');
});

test('a link stays small: a wide area is cut, then coarsened, and a full link still leaves room', () => {
  const S = stack(), rnd = random(3), big = make({ la0: 30, lo0: -15, d: 0.5, nla: 91, nlo: 121, wind: (a, o) => [Math.round(150 * Math.sin(a) + rnd() * 90), Math.round(150 * Math.cos(o) + rnd() * 90)] }); live(S, big);
  const near2 = plain(linkOf(S, {})); assert.ok(JSON.stringify(near2).length < 40000); assert.equal(near2.wx.c, undefined, 'cut to the area of the route');
  const all = plain(linkOf(S, { points: [pt(31, -14), pt(74, 44)] })); assert.ok(JSON.stringify(all).length < 40000); assert.ok(all.wx.c > 1, 'coarser'); assert.ok(S.CNSWeather.covers(S.CNSWeather.unpack(all.wx), [pt(31, -14), pt(74, 44)]), 'and still all of it');
  const g = S.CNSWeather.unpack(all.wx); assert.ok(S.CNSWeather.at(g, 50, 5, 900).kt > 0);
  const st = { v: 1, k: 'build', fl: 'x'.repeat(39000), ms: { wind: S.CNSSettings.loadAll().wind } }, full = S.CNSWeather.intoLink(st, { points: ROUTE, alts: [900] });
  assert.ok(full.wx && JSON.stringify(full).length < 62000, 'a large network keeps its weather, under what the server takes');
});

test('a link without a loaded forecast says still air; a typed wind travels as before and replaces the reader\'s forecast', () => {
  const S = stack({ wind: { enabled: true, mode: 'live', now: true }, winter: { enabled: true } }), st = { v: 1, ms: { wind: S.CNSSettings.loadAll().wind, winter: { enabled: true } } }, out = plain(S.CNSWeather.intoLink(st, { points: ROUTE, alts: [900] }));
  assert.deepEqual(out, { v: 1, ms: { winter: { enabled: true } } });
  const hand = { v: 1, ms: { wind: { enabled: true, fromDeg: 90, kt: 25 } } }; assert.deepEqual(plain(S.CNSWeather.intoLink(hand, { points: ROUTE, alts: [900] })), hand);
  const R = stack(); live(R, REAL, { altFt: 5000 }); R.CNSSettings.save(R.CNSWeather.fromLink(hand)); assert.equal(R.CNSSettings.forecast(), null);
  assert.deepEqual(plain(R.CNSSettings.loadAll().wind), hand.ms.wind); near(R.CNSSettings.windLeg(90, 250).headKt, 25, 1e-9, 'headwind');
  for (const wx of [null, 'x', { f: 1, b: '<img>' }]) { const Q = stack(); Q.CNSSettings.save(Q.CNSWeather.fromLink({ ms: { wind: { enabled: true, mode: 'live', key: '<b>' } }, wx })); assert.equal(Q.CNSSettings.forecast(), null, 'unreadable weather: still air'); assert.equal(Q.CNSSettings.loadAll().wind.key, undefined); }
  assert.equal(S.CNSWeather.fromLink({ v: 1 }), undefined); assert.deepEqual(plain(S.CNSWeather.fromLink({ ms: { winter: { enabled: true } } })), { winter: { enabled: true } });
});

// ---------- the rest -------------------------------------------------------------------------------------------------------------------
test('the area to ask for: whole degrees around the points, short way round, inside the poles', () => {
  const box = (...a) => plain(stack().CNSWeather.boxOf(...a));
  assert.deepEqual(box([pt(52.46, 5.53), pt(50.03, 8.57)], 222), { la0: 48, lo0: 2, la1: 55, lo1: 12 });
  assert.deepEqual(box([pt(-17, 178), pt(-14, -172)], 0), { la0: -17, lo0: 178, la1: -14, lo1: 188 });
  const polar = box([pt(89, 0), pt(70, 170)], 300); assert.equal(polar.la1, 90); assert.ok(polar.lo1 - polar.lo0 <= 360 && polar.lo0 >= -180);
  assert.equal(stack().CNSWeather.boxOf([], 100), null); assert.equal(stack().CNSWeather.boxOf([{ lat: 'x', lon: 1 }], 100), null);
});

test('airport weather is checked field by field', () => {
  const W = stack().CNSWeather, a = plain(W.airports({ EHLE: { station: 'EHLE', km: 0, kind: 'report', time: '2026-12-29T13:55Z', wind: { from: null, kt: 3, gust: 'x' }, visM: 10000, visMore: true, ceilFt: 3400, tempC: 9, wx: '-RA BR', cat: 'ok', worse: 'at times 2,000 m in rain' },
    EDFE: null, '<b>': {}, EVIL: { station: '<img>', km: -4, kind: '<b>', time: 'x', wind: 'x', visM: '1', ceilFt: NaN, tempC: 999, wx: '<script>', cat: 'safe', worse: {} } }));
  assert.deepEqual(a.EHLE, { station: 'EHLE', km: 0, kind: 'report', time: '2026-12-29T13:55Z', wind: { from: null, kt: 3, gust: null }, visM: 10000, visMore: true, ceilFt: 3400, tempC: 9, wx: '-RA BR', cat: 'ok', worse: 'at times 2,000 m in rain', worseCat: null });
  assert.equal(a.EDFE, null); assert.equal('<b>' in a, false); assert.deepEqual(a.EVIL, { station: '', km: 0, kind: 'report', time: null, wind: null, visM: null, visMore: false, ceilFt: null, tempC: null, wx: null, cat: null });
  for (const v of [null, 'x', 5]) assert.deepEqual(plain(W.airports(v)), {});
});

test('one day\'s weather is not a year: only where a forecast moves the figures', () => {
  const S = stack(), W = S.CNSWeather, route = { tripType: 'one-way' }, visit = { tripType: 'training', visit: true };
  assert.equal(W.dayOnly([route]), false); S.CNSSettings.save({ wind: { enabled: true } }); assert.equal(W.dayOnly([route]), false, 'by hand');
  live(S, REAL); assert.equal(W.dayOnly([visit, { tripType: 'training' }]), false, 'visits and circuits fly without the wind'); assert.equal(W.dayOnly([visit, route]), true);
});
