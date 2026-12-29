/*
 * A link to a whole network (CNSBuildShare): whoever opens it sees the sender's day, whatever was on in their own browser,
 * and nothing in a link that someone made by hand reaches the page or breaks it.
 * Run:  node --test tests/js_buildlink.test.mjs
 */
import fs from 'node:fs'; import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, add, addCustom, addVisit, folder, recompute, PLANES, CH } from './network_kit.mjs';

const plain = o => JSON.parse(JSON.stringify(o)), local = { planeById: id => PLANES[id], chargerById: id => CH[id] };
const link = S => plain(S.CNSBuildShare.currentBuild());
/** What ui/share.js does with a build link. */
const open = async (T, blob) => { const r = await T.CNSBuildShare.applyBuild(blob, null, local); recompute(T); return r; };
const route = t => [t.originIdent, ...(t.stops || []).map(s => s.ident), t.destIdent].join('-');
const idents = S => Object.keys(S.CNSDemand.computeAirports()).sort();
/** The simulated day in full: every aircraft, take-off, flight, wait and charge, the peaks and what the windows bring in. */
const day = S => plain({
  lanes: S.CNSScheduler.runGlobal().lanes.map(L => [L.trip.id, L.planeIdx || 0, L.rotations.map(r => [r.takeoff, r.end, !!r.own, r.phases.map(p => [p.kind, p.ident, p.start, p.dur, p.power, p.energy, p.wait, p.slow || 0])])]),
  peak: S.CNSScheduler.loadCurve(null).peakKw,
  airports: idents(S).map(id => [id, S.CNSScheduler.summary(id), S.CNSTariff.perWindow(S.CNSDemand.loadCfg()[id], S.CNSScheduler.loadCurve(id).pts, S.CNSSettings.chargeRate()).eur]) });
function same(a, b, msg, path = '') {
  if (typeof a === 'number' && typeof b === 'number') return assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${path} ${a} vs ${b}`);
  if (!a || typeof a !== 'object') return assert.equal(b, a, `${msg}: ${path}`);
  assert.deepEqual(Object.keys(b || {}), Object.keys(a), `${msg}: ${path}`); Object.keys(a).forEach(k => same(a[k], b[k], msg, `${path}.${k}`));
}

// ---- the sender's day -------------------------------------------------------------------------------------------------
const VIA = [{ lat: 53.4, lon: 5.9 }, { lat: 53.5, lon: 6.4 }];
const NETS = {
  'one-way': S => add(S, 'a', 'beta_plane', ['EHLE', 'EDDK'], 'one-way', 2),
  return: S => add(S, 'b', 'beta_plane', ['EHLE', 'EDWI'], 'retour', 4),
  'return, one aircraft': S => add(S, 'b', 'beta_plane', ['EHLE', 'EHGG'], 'retour', 3, { fleetMode: 'shared' }),
  training: S => add(S, 't', 'pipistrel_velis', ['EHTE'], 'training', 6, { fleetMode: 'shared' }),
  'with a stop': S => add(S, 's', 'beta_plane', ['EHLE', 'EDDK', 'EDDS'], 'one-way', 2),
  'return with a stop': S => add(S, 's', 'beta_plane', ['EHLE', 'EDDK', 'EDDF'], 'retour', 1),
  circular: S => add(S, 'c', 'beta_plane', ['EHLE', 'EDDL', 'EDDK'], 'circular', 2),
  waypoints: S => addCustom(S, 'w', 'beta_plane', 'EHLE', 'EHGG', VIA, 2),
  'waypoints loop': S => addCustom(S, 'l', 'beta_plane', 'EHLE', 'EHLE', VIA, 1),
  visits: S => { addVisit(S, 'v1', 'beta_plane', 'EHLE', 230, 3, 'even'); addVisit(S, 'v2', 'pipistrel_velis', 'EHLE', 40, 8, 'peaks'); addVisit(S, 'v3', 'vaeridion', 'EHLE', 300, 2, 'auto'); },
};
NETS['everything together'] = S => ['one-way', 'return', 'training', 'with a stop', 'circular', 'waypoints', 'visits'].forEach(k => NETS[k](S));
const SETTINGS = { defaults: {}, margin: { practiceMargin: { enabled: true } }, winter: { winter: { enabled: true, capacityLoss: 0.05 } }, wind: { wind: { enabled: true, fromDeg: 240, kt: 25 } }, airways: { routingPadding: { enabled: true, factor: 1.05 } },
  all: { practiceMargin: { enabled: true, pct: 0.05, legMin: 5 }, winter: { enabled: true, capacityLoss: 0.05 }, wind: { enabled: true, fromDeg: 200, kt: 15 }, chargerEfficiency: { enabled: true, value: 0.9 } } };
const CFG = { EHLE: { chargers: ['dc_320', 'dc_320', 'dc_1000', 'dc_22', 'dc_22'], gridLimitKw: 400, windows: [{ from: 420, to: 600, kw: null, eur: 0.2 }, { from: 720, to: 840, kw: 150, eur: 0.9 }] }, EHGG: { chargers: ['dc_250'], targetDepartureSoc: 0.9 } };

for (const [name, ms] of Object.entries(SETTINGS)) test(`${name}: the receiver flies the sender's day, for every kind of route`, async () => {
  for (const [net, make] of Object.entries(NETS)) for (const cfg of [{}, CFG]) for (const replanned of [false, true]) {
    const S = app(), tag = `${net}, ${replanned ? 'settings changed after planning' : 'planned with them'}${cfg.EHLE ? ', limit and windows' : ''}`;
    if (!replanned) S.CNSSettings.save(ms); make(S); if (replanned) { S.CNSSettings.save(ms); recompute(S); }
    S.CNSDemand.saveCfg(cfg); const C = app(); C.CNSSettings.save(ms); C.CNSDemand.saveFolder(folder(S)); recompute(C);
    assert.deepEqual(folder(C).map(route), folder(S).map(route), `${tag}: the test network has to be the one a planner would make`); assert.ok(folder(C).every(t => t.feasible !== false), tag);
    S.CNSScheduler.setTakeoff(folder(S)[0].id, 0, 640); const want = day(S), blob = link(S);
    const T = app(); await open(T, blob); same(want, day(T), tag);
  }
});

test('a ring that needed a closing stop in winter arrives as it is, and loses the stop when the receiver leaves winter', async () => {
  const S = app(); add(S, 'c', 'beta_plane', ['EHLE', 'EDDL', 'EDFH'], 'circular', 1); S.CNSSettings.save(SETTINGS.winter); S.CNSSettings.save({ winter: { capacityLoss: 0.1 } }); recompute(S);
  const T = app(); await open(T, link(S)); assert.equal(route(folder(S)[0]), 'EHLE-EDDL-EDFH-ETNN'); assert.equal(route(folder(T)[0]), 'EHLE-EDDL-EDFH-ETNN'); same(day(S), day(T), 'winter ring');
  T.CNSSettings.reset(); recompute(T); assert.equal(route(folder(T)[0]), 'EHLE-EDDL-EDFH');
});
test('a link from before the hours travelled still gives direct routes, circuits and training their flying time', async () => {
  for (const k of ['one-way', 'return', 'return, one aircraft', 'training', 'waypoints', 'visits']) {
    const S = app(); NETS[k](S); const blob = link(S); blob.fl.forEach(f => delete f.h); const T = app(); await open(T, blob); same(day(S), day(T), k);
  }
  const S = app(); NETS['with a stop'](S); const blob = link(S); delete blob.fl[0].h; const T = app(); await open(T, blob);
  assert.ok(day(T).lanes[0][2][0][3].filter(p => p[0] === 'fly').every(p => p[3] > 20), 'legs with a landing keep the time of the engine');
});
test('a network that was opened from an old link in an older version gets its flying times at the next change', () => {
  const S = app(); NETS.return(S); NETS.training(S); const want = folder(S).map(t => t.flightTimeH); S.CNSDemand.saveFolder(folder(S).map(({ flightTimeH, ...t }) => t));
  recompute(S); assert.deepEqual(folder(S).map(t => t.flightTimeH), want);
});

// ---- the receiver's own browser ---------------------------------------------------------------------------------------
test("a link opens with the sender's settings, airports and times, whatever the receiver had on", async () => {
  for (const ms of [{}, SETTINGS.margin]) for (const cfg of [{}, CFG]) {
    const S = app(); S.CNSSettings.save(ms); NETS['everything together'](S); S.CNSDemand.saveCfg(cfg); const blob = link(S), want = day(S);
    const T = app(); NETS['everything together'](T); T.CNSDemand.saveCfg({ EHLE: { gridLimitKw: 60 }, EDDK: { chargers: ['dc_22'] } }); T.CNSSettings.save({ ...SETTINGS.winter, ...SETTINGS.wind, chargeRate: { value: 0.95 } });
    ['a', 'b', 'v1'].forEach(id => T.CNSScheduler.setTakeoff(id, 0, 900));   // the same trips, moved: it was opened here before
    await open(T, blob); same(want, day(T), JSON.stringify([Object.keys(ms), Object.keys(cfg)])); assert.deepEqual(plain(T.CNSSettings.loadAll()), plain(S.CNSSettings.loadAll()));
  }
});
test('settings: save over the defaults drops everything that was on, and tells its subscribers once', () => {
  const S = app(), C = S.CNSSettings; C.save({ ...SETTINGS.all, wind: { enabled: true, mode: 'live', key: 'x' } }); let n = 0; C.subscribe(() => n++);
  C.save({ winter: { enabled: true } }, true); assert.equal(n, 1);
  assert.deepEqual(plain(C.loadAll()), plain({ ...C.DEFAULTS, winter: { ...C.DEFAULTS.winter, enabled: true } })); C.save({}, true); assert.deepEqual(plain(C.loadAll()), plain(C.DEFAULTS));
});

// ---- a link someone made by hand --------------------------------------------------------------------------------------
const PWN = ['<img src=x onerror="pwn()">', 'X"><svg onload=pwn()>', "'-pwn()-'", '__proto__', 'constructor', 'toString', '', 'abc', 'x'.repeat(3000), -5, 0, 1e9, 1e308, null, true, {}, [], [['pwn<b>']], { pwn: '<b>' }];
const NAMES = /^(origin|dest|plane|charger)Name$|^name$|^n$|^infeasibleReason$/;   // text, escaped wherever it is printed
/** Every value in a tree with its path, the branches too. */
const walk = (o, path = [], out = []) => { Object.keys(o).forEach(k => { out.push([...path, k]); if (o[k] && typeof o[k] === 'object') walk(o[k], [...path, k], out); }); return out; };
const put = (o, path, v) => { const c = plain(o); path.slice(0, -1).reduce((x, k) => x[k], c)[path[path.length - 1]] = v; return c; };
/** Outside the names: no markup, no endless text, no number that is none. */
function seen(o, k, tag) {
 if (typeof o === 'string' && !NAMES.test(k)) assert.ok(!/[<>"'&]/.test(o) && o.length < 200, `${tag}: ${k} = ${o.slice(0, 80)}`); 
  if (typeof o === 'number') assert.ok(isFinite(o) && Math.abs(o) <= 1e6, `${tag}: ${k} = ${o}`);
  if (o && typeof o === 'object') Object.keys(o).forEach(x => { assert.ok(!/[<>"'&]/.test(x), `${tag}: key ${x}`); seen(o[x], Array.isArray(o) ? k : x, tag); });
}
/** What was stored is harmless too, and the day, the lists and the reports work on it. */
function harmless(T, tag) {
  ['cns_folder', 'cns_airport_cfg', 'cns_schedule', T.CNSSettings.KEY].forEach(k => seen(JSON.parse(T.localStorage.getItem(k) || '{}'), k, tag));
  folder(T).forEach(t => { assert.ok(t.freqN > 0 && t.freqN <= 2000 && (!t.visit || t.freqN <= 1400), `${tag}: ${t.freqN} a ${t.freqUnit}`); assert.ok(['day', 'week'].includes(t.freqUnit)); assert.ok(['one-way', 'retour', 'circular', 'training'].includes(t.tripType), `${tag}: ${t.tripType}`); });
  const d = day(T); assert.ok(isFinite(d.peak) && d.airports.every(a => isFinite(a[1].peakKw) && isFinite(a[2])), `${tag}: a number on the day is none`);
  const p = JSON.stringify(T.CNSReport.buildPayload(null)); assert.ok(!/null,"dailyChargingHours|NaN|Infinity/.test(p), tag); seen(JSON.parse(p).airports.map(a => a.ident), 'report', tag);
}
const reports = S => { S.CNSUnits = { downloadBlob() {} }; S.CNSChargers = { get: () => null }; S.airportByIdent = {}; vm.runInContext(fs.readFileSync(new URL('../static/report.js', import.meta.url), 'utf8'), S); return S; };
function whole() {   // one trip of each kind, every setting, airport setting and moved time a link can carry
  const S = app(); S.CNSSettings.save(SETTINGS.all); ['return', 'training', 'with a stop', 'circular', 'waypoints'].forEach(k => NETS[k](S)); addVisit(S, 'v1', 'beta_plane', 'EHLE', 230, 2, 'even');
  const F = folder(S); F[0].freqN = 1; F[0].chargerOverride = 'dc_320'; S.CNSDemand.saveFolder(F); S.CNSDemand.saveCfg({ EHLE: { ...CFG.EHLE, fullCharge: true, targetDepartureSoc: 0.9 } }); S.CNSScheduler.setTakeoff('v1', 1, 700); S.CNSScheduler.setTakeoff('b', 0, 600); return link(S);
}
test('any value in any field of a build link: refused or made harmless, never on a screen, never a crash', async () => {
  const T = reports(app()), blob = whole(), paths = walk(blob).filter(p => p[0] !== 'v' && p[0] !== 'k'), B = app().CNSBuildShare; assert.ok(paths.length > 100, `${paths.length} fields`);
  for (const [i, p] of paths.entries()) for (const [j, v] of PWN.entries()) {
    const bad = put(blob, p, v), tag = `${p.join('.')} = ${JSON.stringify(v).slice(0, 40)}`; seen(plain(B.cleanBuild(bad)), 'link', tag);
    if (j === i % PWN.length || (!j && typeof p.reduce((x, k) => x[k], blob) === 'string')) { T.localStorage.clear(); await open(T, bad); harmless(T, tag); }   // one or two of them all the way: stored, planned, flown, reported
  }
});

const EHLE = { i: 'EHLE', n: 'Lelystad', la: 52.46, lo: 5.52 }, EHGG = { i: 'EHGG', n: 'Groningen', la: 53.12, lo: 6.58 }, BAD = { i: 'X"><img src=x onerror=pwn()>', n: 'X', la: 52, lo: 5 };
const fl = o => ({ id: 'f', p: 'beta_plane', c: 'dc_320', t: 'one-way', fn: 1, fu: 'day', o: EHLE, d: EHGG, ...o }), build = (...f) => ({ v: 1, k: 'build', fl: f });
test('a flight with a code that is none is refused, the others open and the count says so', async () => {
  for (const bad of [{ o: BAD }, { d: BAD }, { s: [EHGG, BAD] }, { t: 'training', o: BAD }, { t: 'training', o: BAD, vi: { km: 40, sp: 'even' } }, { o: { ...EHLE, i: 'constructor' } }, { o: { ...EHLE, i: undefined, n: BAD.i } }, { o: null }, { d: { i: 'EHGG', la: 'x', lo: 5 } }, { p: 'gone' }]) {
    const T = app(), r = await open(T, build(fl({ id: 'bad', ...bad }), fl({ id: 'ok' }))); assert.deepEqual(plain(r), { restored: 1, dropped: 1 }, JSON.stringify(bad)); assert.deepEqual(folder(T).map(t => t.id), ['ok']);
  }
});
test('a link with nothing that can be opened leaves the network and the settings that were there', async () => {
  const T = app(); NETS.return(T); T.CNSDemand.saveCfg(CFG); T.CNSSettings.save(SETTINGS.winter); const keys = ['cns_folder', 'cns_airport_cfg', 'cns_schedule', T.CNSSettings.KEY], before = keys.map(k => T.localStorage.getItem(k));
  for (const st of [build(fl({ o: BAD })), build(), { v: 1, k: 'build' }, { v: 1, k: 'build', fl: 'x', ms: 5, cfg: [] }]) { const r = await T.CNSBuildShare.applyBuild(st, null, local); assert.equal(r.restored, 0); assert.deepEqual(keys.map(k => T.localStorage.getItem(k)), before); }
});
test('how often: corrected to what the screens take; an import that flies less than once a week keeps its number', async () => {
  const vi = { km: 40, sp: 'even' }, of = async o => { const T = app(); await open(T, build(fl(o))); const t = folder(T)[0]; return [t.freqN, t.freqUnit]; };
  for (const [fn, want] of [['abc', 1], [-5, 1], [0, 1], [1e9, 200], [2.6, 3], ['7', 7], [null, 1], [14, 14]]) assert.deepEqual(await of({ t: 'training', vi, fn }), [want, 'day'], `visits ${fn}`);
  assert.deepEqual(await of({ t: 'training', vi, fn: 900, fu: 'week' }), [900, 'week']); assert.deepEqual(await of({ fn: 'abc', fu: '<b>' }), [1, 'day']); assert.deepEqual(await of({ fn: 1e9 }), [2000, 'day']);
  assert.deepEqual(await of({ t: 'oneway', fn: 0.25, fu: 'week' }), [0.25, 'week']);
});
test('two flights with one id, or an id that is none: both stay editable', async () => {
  const T = app(); await open(T, { ...build(fl({ id: 'a' }), fl({ id: 'a' }), fl({ id: 'x:"y' }), fl({ id: undefined }), fl({ id: 1735460000000 })), sch: { _v: 2, a: [600], 'x:"y': [700] } });
  const ids = folder(T).map(t => t.id); assert.equal(new Set(ids).size, 5); assert.equal(ids[0], 'a'); assert.equal(ids[4], '1735460000000'); assert.ok(ids.every(id => /^[\w.-]+$/.test(id)), ids.join()); assert.deepEqual(Object.keys(T.CNSDemand.loadCfg()), []);
});
test('names arrive as they were written', async () => {
  const T = app(); await open(T, build(fl({ o: { ...EHLE, n: 'L\'Aquila "Preturo" & <Sons>' } }))); assert.equal(folder(T)[0].originName, 'L\'Aquila "Preturo" & <Sons>');
});
test('a route link: codes, ids, trip type and frequency of the known form only', () => {
  const B = app().CNSBuildShare, ok = { v: 1, a: 'beta_plane', o: 'EHLE', d: 'EHGG', s: ['EDDK'], t: 'retour', f: { n: 3, u: 'week' }, c: 'dc_320', w: true, ms: { winter: { enabled: true } } };
  assert.deepEqual(plain(B.cleanRoute(ok)), { v: 1, a: 'beta_plane', c: 'dc_320', o: 'EHLE', d: 'EHGG', s: ['EDDK'], t: 'retour', f: { n: 3, u: 'week' }, ms: { winter: { enabled: true } } });
  for (const p of walk(ok)) for (const v of PWN) seen(plain(B.cleanRoute(put(ok, p, v))), 'route', `${p.join('.')} = ${JSON.stringify(v).slice(0, 40)}`);
  assert.equal(B.cleanRoute({ v: 1, t: 'oneway' }).t, 'one-way'); assert.equal(B.cleanRoute({ v: 1, t: 'constructor', f: { n: 0.2 } }).t, 'one-way'); assert.equal(B.cleanRoute({ v: 1, f: { n: 0.2 } }).f.n, 1);
  assert.deepEqual(plain(B.cleanRoute({ v: 1, s: 'EHLE', ms: { winter: { enabled: 'yes', chargeSlower: '9', extra: 1 }, wind: { enabled: true, mode: 'live', hour: '2026-12-29T14:00Z', altFt: null } } }).ms), { winter: { extra: 1 }, wind: { enabled: true, mode: 'live', hour: '2026-12-29T14:00Z', altFt: null } });
});
test('what an earlier version stored from such a link is made harmless when the page loads, and nothing else is touched', () => {
  const S = app(); Object.keys(NETS).filter(k => k !== 'everything together').forEach((k, i) => NETS[k](S)); S.CNSDemand.saveFolder(folder(S).map((t, i) => ({ ...t, id: 't' + i })));
  S.CNSDemand.saveFolder([...folder(S), { id: 'old', tripType: 'oneway', originName: "L'Aquila", freqN: 0.25, freqUnit: 'week', planeId: 'gone', legEnergy: 5 }]);   // a save from before coordinates and codes were kept
  S.CNSDemand.saveCfg(CFG); const clean = [S.localStorage.getItem('cns_folder'), S.localStorage.getItem('cns_airport_cfg')];
  S.CNSBuildShare.cleanStored(); assert.deepEqual([S.localStorage.getItem('cns_folder'), S.localStorage.getItem('cns_airport_cfg')], clean, 'a sound network keeps every byte');
  const x = BAD.i, t = folder(S)[1], ring = folder(S).find(q => q.tripType === 'circular' && !q.custom), v = folder(S).find(q => q.visit);
  const poisoned = [{ ...t, originIdent: x }, { ...t, destIdent: x }, { ...ring, stops: [{ ...ring.stops[0], ident: x }] }, { ...ring, charges: [{ ...ring.charges[0], ident: x }] }, { ...ring, namedDestIdent: x }, { ...v, originIdent: undefined, originName: x }, null, 'x'];
  S.CNSDemand.saveFolder([t, ...poisoned, { ...v, id: 'v:"1', freqN: 'abc' }, { ...v, freqN: 1e9 }, { ...v, freqN: -5 }, { ...t, tripType: x, freqN: x, freqUnit: x, chargerId: x, chargerOverride: x }]);
  S.CNSDemand.saveCfg({ ...CFG, [x]: { gridLimitKw: 5 }, EDDK: { chargers: [x, 'dc_22'] } }); S.CNSBuildShare.cleanStored();
  const F = folder(S); assert.equal(F.length, 5); assert.deepEqual(F[0], t); assert.deepEqual(F.slice(1).map(q => q.freqN), [1, 200, 1, 1]); assert.equal(F[4].tripType, 'one-way'); assert.equal(new Set(F.map(q => q.id)).size, 5);
  assert.deepEqual(S.CNSDemand.loadCfg(), { ...CFG, EDDK: { chargers: ['dc_22'] } }); seen(F, 'folder', 'stored'); harmless(reports(S), 'stored');
  for (const junk of ['{', '5', '"x"', '{"a":1}', 'null']) { S.localStorage.setItem('cns_folder', junk); S.localStorage.setItem('cns_airport_cfg', junk); S.CNSBuildShare.cleanStored(); assert.ok(Array.isArray(folder(S)), junk); assert.equal(typeof S.CNSDemand.loadCfg(), 'object'); }
});
