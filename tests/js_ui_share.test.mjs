/*
 * Opening a share link in the shell (static/ui/share.js): the link's own settings, said in the toast with a way back, and
 * nothing a hand-made link holds is looked up or shown unchecked.
 * Run:  node --test tests/js_ui_share.test.mjs
 */
import fs from 'node:fs'; import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, add, folder, recompute, BY, PLANES, CH } from './network_kit.mjs';

const plain = o => JSON.parse(JSON.stringify(o));
/** The stack with the shell's surroundings: what share.js asks of the other ui files, recorded. */
function shell() {
  const S = app(), log = { toasts: [], simulated: 0, recomputed: 0 };
  Object.assign(S, { document: { addEventListener() {}, createElement: () => ({ classList: { add() {}, remove() {} } }), body: { appendChild() {} } }, setTimeout, clearTimeout, navigator: { clipboard: { writeText: async () => {} } }, console: { ...console, warn() {} } });
  S.CNSUI = { S: { planeId: 'beta_plane', chargerId: 'dc_320', origin: null, dest: null, stops: [], trip: 'one-way', freq: 1, per: 'day' }, $: () => null, esc: s => s, PLANES: Object.values(PLANES), CHARGERS: Object.values(CH), byId: () => BY,
    resolvePlaneId: id => (PLANES[id] ? id : { old_alia: 'beta_plane', old_velis: 'pipistrel_velis' }[id] || null), plane: () => PLANES[S.CNSUI.S.planeId], planeShort: n => n,
    toast: (t, act) => log.toasts.push({ t, act }), folderChanged() {}, setMode: m => { log.mode = m; }, map: { drawNet() {}, fitNet() {} }, plan: { onFormChange() {}, simulate: async () => { log.simulated++; } },
    network: { recomputeAll: () => { log.recomputed++; recompute(S); } }, visits: { restored: t => `${t.length} routes` }, modal: {} };
  vm.runInContext(fs.readFileSync(new URL('../static/ui/share.js', import.meta.url), 'utf8'), S); return { S, U: S.CNSUI, log };
}
const WINTER = { winter: { enabled: true } }, ROUTE = { v: 1, a: 'beta_plane', o: 'EHLE', d: 'EDDK', s: [], t: 'retour', f: { n: 2, u: 'day' }, c: 'dc_250', w: true };
const settings = S => plain(S.CNSSettings.loadAll());

test('a route link opens with its settings over the defaults; when those were not the reader\'s own, the toast says so and Undo gives them back', async () => {
  const { S, U, log } = shell(); S.CNSSettings.save({ ...WINTER, chargeRate: { value: 0.45 } }); const own = settings(S);
  await U.share.applyState(ROUTE); assert.deepEqual(settings(S), plain(S.CNSSettings.DEFAULTS)); assert.equal(log.simulated, 1); assert.equal(U.S.trip, 'retour'); assert.equal(U.S.chargerId, 'dc_250');
  assert.equal(log.toasts.length, 1); assert.equal(log.toasts[0].t, 'Opened with the settings of this link'); assert.equal(log.toasts[0].act.label, 'Undo');
  log.toasts[0].act.run(); assert.deepEqual(settings(S), own); assert.equal(log.toasts[1].t, 'Your own settings are back');
  await U.share.applyState({ ...ROUTE, ms: { practiceMargin: { enabled: true, pct: 0.2, legMin: 10 } } }); assert.equal(S.CNSSettings.practiceMargin().pct, 0.2); assert.equal(S.CNSSettings.winter().on, false);
});
test('the same settings on both sides: a plain toast, and no settings event', async () => {
  const { S, U, log } = shell(); let n = 0; S.CNSSettings.subscribe(() => n++);
  await U.share.applyState(ROUTE); assert.deepEqual(plain(log.toasts), [{ t: 'Shared route opened' }]); assert.equal(n, 0);
  S.CNSSettings.save(WINTER); n = 0; await U.share.applyState({ ...ROUTE, ms: { winter: settings(S).winter } }); assert.equal(log.toasts[1].t, 'Shared route opened'); assert.equal(n, 0);
});
test('a network link does the same, and one that holds nothing leaves everything as it was', async () => {
  const A = shell(); add(A.S, 'a', 'beta_plane', ['EHLE', 'EDWI'], 'retour', 2); const blob = plain(A.S.CNSBuildShare.currentBuild());
  const { S, U, log } = shell(); add(S, 'mine', 'beta_plane', ['EHLE', 'EHGG'], 'one-way', 1); S.CNSSettings.save(WINTER); const own = settings(S);
  assert.equal(await U.share.applyState({ ...blob, fl: [{ ...blob.fl[0], o: { ...blob.fl[0].o, i: '<b>' } }] }), true); assert.equal(folder(S)[0].id, 'mine'); assert.deepEqual(settings(S), own); assert.equal(log.toasts.at(-1).t, 'This share link could not be opened'); assert.equal(log.mode, undefined);
  await U.share.applyState(blob); assert.equal(folder(S)[0].id, 'a'); assert.deepEqual(settings(S), plain(S.CNSSettings.DEFAULTS)); assert.equal(log.mode, 'network');
  assert.equal(log.toasts.at(-1).t, 'Build restored: 1 routes. Opened with the settings of this link'); log.toasts.at(-1).act.run(); assert.deepEqual(settings(S), own); assert.equal(folder(S)[0].id, 'a', 'the network stays the shared one');
  S.CNSSettings.reset(); await U.share.applyState(blob); assert.deepEqual(plain(log.toasts.at(-1)), { t: 'Build restored: 1 routes' });
});
test('a hand-made route link: unknown codes and words change nothing, and nothing crashes', async () => {
  const bad = '"><img src=x onerror=pwn()>';
  for (const o of [{ o: 'constructor', d: '__proto__' }, { o: bad, d: bad, a: bad, c: bad, s: [bad, 'toString'], t: bad, f: { n: bad, u: bad } }, { t: 'constructor' }, { s: 'EHLE' }, { s: 5 }, { f: null }, { f: { n: 1e99, u: 'week' } }, { ms: { winter: { enabled: bad }, x: 5 } }]) {
    const { U, S } = shell(); await U.share.applyState({ ...ROUTE, ...o }); const st = U.S, tag = JSON.stringify(o);
    assert.ok(['one-way', 'retour', 'circular', 'training'].includes(st.trip), tag); assert.ok(st.freq >= 1 && st.freq <= 2000, tag); assert.ok(['day', 'week'].includes(st.per), tag);
    [st.origin, st.dest, ...st.stops].filter(Boolean).forEach(a => assert.ok(a.ident && isFinite(a.latitude_deg), tag)); assert.ok(PLANES[st.planeId] && CH[st.chargerId], tag); assert.equal(S.CNSSettings.winter().on, false);
  }
  const { U } = shell(); assert.equal(await U.share.applyState(null), false); assert.equal(await U.share.applyState('x'), false); assert.equal(await U.share.applyState({ o: 'EHLE' }), false);
});
test('a link from before the catalogue moved: its old aircraft ids open as the aircraft they are now', async () => {
  const A = shell(); add(A.S, 'a', 'beta_plane', ['EHLE', 'EDWI'], 'retour', 2); add(A.S, 'b', 'pipistrel_velis', ['EHLE'], 'training', 3); const blob = plain(A.S.CNSBuildShare.currentBuild());
  const now = shell(); await now.U.share.applyState(blob); const old = shell(); blob.fl[0].p = 'old_alia'; blob.fl[1].p = 'old_velis'; await old.U.share.applyState(blob);
  assert.deepEqual(folder(old.S).map(t => t.planeId), ['beta_plane', 'pipistrel_velis']); assert.deepEqual(folder(old.S), folder(now.S)); assert.equal(old.log.toasts.at(-1).t, 'Build restored: 2 routes');
  const R = shell(); await R.U.share.applyState({ ...ROUTE, a: 'old_velis' }); assert.equal(R.U.S.planeId, 'pipistrel_velis', 'not the aircraft that happened to be on'); assert.equal(R.log.toasts.at(-1).t, 'Shared route opened');
});
test('a route link for an aircraft that is gone says so', async () => {
  const { S, U, log } = shell(); await U.share.applyState({ ...ROUTE, a: 'gone_plane' }); assert.equal(U.S.planeId, 'beta_plane'); const said = `The aircraft of this link is not in the catalogue any more. Shown with the ${PLANES.beta_plane.name}`;
  assert.equal(log.toasts.at(-1).t, said); S.CNSSettings.save(WINTER); await U.share.applyState({ ...ROUTE, a: 'gone_plane' }); assert.equal(log.toasts.at(-1).t, said + '. Opened with the settings of this link');
});
test('the two Microliners of an old link are the ones they were: "vaeridion" had 9 seats, "vaeridion_light" 4', async () => {
  for (const [was, now] of [['vaeridion', 'vaeridion_microliner_9_seats'], ['vaeridion_light', 'vaeridion_microliner'], ['vaeridion_microliner', 'vaeridion_microliner']]) {
    const { U } = shell(), like = id => ({ ...PLANES.beta_plane, id }); U.PLANES = [like('beta_plane'), like('vaeridion_microliner'), like('vaeridion_microliner_9_seats')]; U.resolvePlaneId = () => 'beta_plane';
    await U.share.applyState({ ...ROUTE, a: was }); assert.equal(U.S.planeId, now, was);
  }
});
