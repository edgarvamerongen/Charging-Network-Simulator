/*
 * The charger on site on the screens (static/ui/onsite.js, with app.js, live.js, visits.js, network.js and share.js) without a
 * browser: which airports of a plan charge, the rows in the form, what a new power does to an open plan, what a link brings
 * along, and what expected traffic proposes to add.
 * Run:  node --test tests/js_sites_ui.test.mjs
 */
import fs from 'node:fs'; import vm from 'node:vm';
import assert from 'node:assert/strict'; import { test } from 'node:test';
import { app, BY, AIRPORTS, PLANES, CH } from './network_kit.mjs';

const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), plain = v => JSON.parse(JSON.stringify(v)), text = h => String(h).replace(/&nbsp;/g, ' ').replace(/<svg[^]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/ ([,.:])/g, '$1').trim();
const ASSETS = JSON.parse(read('airports/airport_chargers.json')), HERE = ['EHLE', 'EHTE', 'EHSE', 'EHKD'];
const tap = (kw, s1 = 'free', s2 = 'free', more) => ({ airports: { EHLE: { provider: 'Tap Electric', asOf: '2026-12-29T13:22:05Z', ageSec: 0, stale: false, chargers: [['Plug 1', s1], ['Plug 2', s2]].map(([label, status]) => ({ label, use: 'aircraft', status, powerKw: kw, connector: 'CCS2' })), ...more } } });
/** The shell with the parts this feature touches; `plan` and `windows` are recorded, the rest is real. */
function shell() {
  const S = app(), log = { toasts: [], redraws: 0, again: 0, changes: 0 }, els = {}, on = {};
  const node = sel => { const cls = new Set(); return { sel, dataset: {}, innerHTML: '', textContent: '', classList: { contains: c => cls.has(c), add: c => cls.add(c), remove: c => cls.delete(c), toggle() {} }, addEventListener(t, f) { this['on' + t] = f; }, focus() {} }; };
  const el = sel => els[sel] || (els[sel] = node(sel)), doc = { hidden: false, activeElement: null, body: null, querySelector: q => (/^#[\w-]+$/.test(q) ? el(q) : null), querySelectorAll: () => [], createElement: () => node('new'), addEventListener: (t, f) => (on[t] = on[t] || []).push(f) };
  Object.assign(S, { document: doc, location: { search: '', hash: '' }, performance, setTimeout: () => 0, clearTimeout() {}, CNS_DATA: { planes: Object.values(PLANES), chargers: Object.values(CH) }, CNSChargers: { get: () => null, list: () => [] } });
  S.CHARGERS_BY_ID = {}; S.CNSState.KEYS.units = 'cns_units'; S.CNSState.getRaw = k => S.localStorage.getItem(k); S.CNSState.notify = () => {};
  for (const f of ['units.js', 'sites.js', 'ui/app.js', 'ui/live.js', 'ui/onsite.js', 'ui/visits.js', 'ui/share.js']) vm.runInContext(read('static/' + f), S);
  const UI = S.CNSUI; UI.assets = () => ASSETS; UI.toast = (t, act) => log.toasts.push(t); UI.render = () => {}; UI.windows = { redraw: () => log.redraws++ };
  UI.plan = { onFormChange: () => log.changes++, resimulate: () => log.again++, simulate: async () => {} };
  S.CNSSites.load(ASSETS); UI._setAirports(AIRPORTS); S.CNSScheduler.init({ chargers: S.CHARGERS_BY_ID }); Object.assign(UI.S, { planeId: 'beta_plane', chargerId: 'dc_320' });
  const T = { S, UI, O: UI.onsite, st: UI.S, log, doc, el, route: (o, d, trip = 'one-way', stops = []) => Object.assign(UI.S, { origin: BY[o] || null, dest: BY[d] || null, trip, stops: stops.map(id => BY[id]) }),
    live: j => { const m = UI.live.take(j, Date.now()); if (m.length) UI.onsite.moved(m); }, form: () => UI.onsite.formHtml((list, sel, ident) => `[cards ${ident || 'all'}: ${list.map(x => x.id).join(' ')} | ${sel}]`, '[tools]'), click: (act, ap) => (on.click || []).forEach(f => f({ target: { classList: { contains: () => false }, closest: q => (q === '[data-act]' ? { dataset: { act, ap } } : null) } })) };
  return T;
}
const ids = T => plain(T.O.charging().map(a => a.ident));

test('where a plan charges: every landing, and the departure of a flight that comes home', () => {
  const T = shell(); T.route('EHLE', 'EDDF'); assert.deepEqual(ids(T), ['EDDF']); T.route('EHLE', 'EDDF', 'retour', ['EHTE']); assert.deepEqual(ids(T), ['EHTE', 'EDDF', 'EHLE']);
  T.route('EHLE', 'EDDF', 'circular', ['EHTE']); assert.deepEqual(ids(T), ['EHTE', 'EDDF', 'EHLE']); T.route('EHTE', null, 'training'); assert.deepEqual(ids(T), ['EHTE']);
  T.route('EHLE', null); assert.deepEqual(ids(T), []); T.route('EHLE', 'EDDF'); T.UI.PLANES.push({ id: 'dry', name: 'No battery', battery_kwh: null, range_km: 600 }); T.st.planeId = 'dry'; assert.deepEqual(ids(T), [], 'nothing charges without a battery');
});
test('the form: a row per airport with chargers on site, cards under one line for the others', () => {
  const T = shell(); T.route('EDDF', 'EHLE'); assert.equal(text(T.form()), 'Charger EHLE On site: CCS2 22 kW Choose another', 'no cards');
  T.route('EHLE', 'EDDF', 'retour'); assert.equal(text(T.form()), 'Charger [tools] EHLE On site: CCS2 22 kW Choose another EDDF: no charger known. Planned with: [cards all: | dc_320]');
  T.route('EHLE', 'EHKD'); assert.equal(text(T.form()), 'Charger [tools] EHKD: aircraft chargers under construction. Planned with: [cards all: | dc_320]');
  T.route('EHKD', 'EDDF', 'retour'); assert.match(text(T.form()), /EHKD: aircraft chargers under construction\. EDDF: no charger known\. Planned with:/);
  T.route('EHLE', null); assert.equal(text(T.form()), 'Charger [tools] [cards all: | dc_320]', 'no route yet: as before');
  T.route('EDDF', 'EHTE'); assert.match(text(T.form()), /EHTE On site: CCS2 44 kW/); T.st.planeId = 'pipistrel_velis'; assert.match(text(T.form()), /EHTE On site: GB\/T 22 kW/);
});
test('the live status stands in that row, for the chargers of its kind only', () => {
  const T = shell(), row = j => { T.live(j); return text(T.UI.live.slots.plan('EHLE')); }; T.route('EDDF', 'EHLE'); assert.equal(text(T.UI.live.slots.plan('EHLE')), 'On site: CCS2 22 kW', 'nothing heard yet');
  assert.equal(row(tap(22)), 'On site: CCS2 22 kW, 2 of 2 free now'); assert.equal(row(tap(22, 'busy')), 'On site: CCS2 22 kW, 1 of 2 free now'); assert.equal(row(tap(22, 'down')), 'On site: CCS2 22 kW, 1 of 2 free now, 1 out of order');
  assert.equal(row(tap(22, 'down', 'down')), 'On site: CCS2 22 kW, out of order now'); assert.equal(row(tap(22, 'busy', 'busy')), 'On site: CCS2 22 kW, all 2 in use now'); assert.equal(row(tap(22, 'busy', 'down')), 'On site: CCS2 22 kW, none free now (1 in use, 1 out of order)');
  assert.match(row(tap(22, 'free', 'free', { stale: true })), /^On site: CCS2 22 kW, last known at \d\d:\d\d: 2 of 2 free$/); assert.equal(T.log.toasts.length + T.log.again + T.log.redraws, 0, 'a status changes no plan');
  T.st.planeId = 'pipistrel_velis'; assert.equal(text(T.UI.live.slots.plan('EHLE')), 'On site: GB/T 22 kW', 'the GB/T chargers have no live source');
});
test('the live line under a route is about chargers the aircraft can use', () => {
  const T = shell(), line = (...l) => { T.route(...l); return text(T.O.liveHtml(T.UI.chain())); }; T.live(tap(22)); assert.match(line('EDDF', 'EHLE'), /^EHLE 2 of 2 aircraft chargers free now/);
  T.st.planeId = 'pipistrel_velis'; assert.equal(line('EHLE', null, 'training'), '', 'the two with a live source are CCS2, the Velis charges on GB/T'); assert.equal(line('EHLE', 'EHTE'), ''); assert.match(line('EHTE', 'EHKD'), /^EHKD /, 'an airport that is still building them keeps its line');
  T.st.planeId = 'vaeridion'; assert.match(line('EDDF', 'EHLE'), /^EHLE 2 of 2/, 'its plug is not known');
});
test('another charger for one airport, and back; the choice is for that airport alone', () => {
  const T = shell(); T.route('EHLE', 'EDDF', 'retour'); T.click('siteChoose', 'EHLE'); assert.match(text(T.form()), /EHLE On site: CCS2 22 kW Close \[cards EHLE: site_ccs2_22 site_gbt_22 \| site_ccs2_22\] \[tools\]/);
  T.O.choose('EHLE', 'dc_320'); assert.equal(T.st.chargerFor, ''); assert.match(text(T.form()), /EHLE Beta Cube 320 kW, your choice Change On site: CCS2 22 kW Use the one on site/); assert.equal(T.O.kwAt('EHLE'), 320); assert.equal(T.O.at('EDDF').why, 'assumed');
  assert.deepEqual(plain(T.O.stamp({})), { rule: 'site', chargerAt: { EHLE: 'dc_320' } }); T.route('EDDL', 'EHTE'); assert.deepEqual(plain(T.O.stamp({})), { rule: 'site' }, 'an airport that is not in the route takes no choice along');
  T.route('EHLE', 'EDDF', 'retour'); T.click('siteBack', 'EHLE'); assert.equal(T.O.kwAt('EHLE'), 22); T.O.choose('EHLE', 'site_ccs2_22'); assert.deepEqual(plain(T.st.chargerAt), {}, 'the one on site is no choice');
  T.O.choose('EHLE', 'dc_gone'); assert.equal(T.O.at('EHLE').why, 'site', 'a charger that is not in the catalogue any more'); assert.ok(T.log.changes >= 4);
});
test('a charger chosen for one aircraft does not stay for another; another variant of the same one keeps it', () => {
  const T = shell(), go = id => { T.route('EHLE', 'EDDF', 'retour'); T.st.planeId = 'beta_plane'; T.st.chargerAt = {}; T.O.choose('EHLE', 'dc_320'); T.click('siteChoose', 'EHLE'); T.O.newPlane(id); T.st.planeId = id; return [T.O.at('EHLE').why, T.O.kwAt('EHLE'), T.st.chargerFor]; };
  assert.deepEqual(go('pipistrel_velis'), ['site', 22, '']); T.UI.PLANES.push({ ...PLANES.beta_plane, id: 'beta_plane_ifr', regime: 'IFR+reserves' }); assert.deepEqual(go('beta_plane_ifr'), ['chosen', 320, 'EHLE']); assert.deepEqual(go('beta_plane'), ['chosen', 320, 'EHLE']);
  T.st.siteAs = { EHLE: ['site_ccs2_60'] }; T.O.newPlane('vaeridion'); assert.deepEqual(plain(T.st.siteAs), { EHLE: ['site_ccs2_60'] }, 'what a link says about the airport stays');
  vm.runInContext(read('static/ui/palette.js'), T.S); T.UI.setMode = () => {}; go('beta_plane'); T.UI.palette.items('velis').find(i => i.g === 'Aircraft').run(); assert.deepEqual([T.st.planeId, plain(T.st.chargerAt)], ['pipistrel_velis', {}], 'picked with the search too');
});
test('a plug that does not fit is said, in the form and once in the result', () => {
  const T = shell(), want = 'The plug at EHSE is GB/T, the Alia CX300 has CCS. Check for an adapter or choose another charger.'; T.route('EHGG', 'EHSE'); assert.ok(text(T.form()).includes(want)); assert.equal(T.O.kwAt('EHSE'), 22, 'it is used all the same');
  const r = T.O.inResult([{ ident: 'EHSE', energyKwh: 50 }, { ident: 'EHSE', energyKwh: 60 }]); assert.equal(text(r.notes), want); T.st.planeId = 'vaeridion'; assert.doesNotMatch(text(T.form()), /plug/, 'its plug is not known');
});
test('the result names the charger when there is one kind, and says why each one', () => {
  const T = shell(), at = (...l) => T.O.inResult(l.map(([ident, energyKwh]) => ({ ident, energyKwh }))); T.route('EHLE', 'EDDF', 'retour');
  const one = at(['EHLE', 100]); assert.deepEqual([one.name, one.sub, one.by('EHLE')], ['On site CCS2 22 kW', 'On site CCS2 22 kW', 'On site CCS2 22 kW']);
  const two = at(['EDDF', 90], ['EHLE', 100]); assert.deepEqual([two.name, two.sub, two.by('EDDF')], ['', '2 kinds of charger', 'Beta Cube 320 kW, assumed']); assert.equal(at(['EDDF', 0], ['EHLE', 100]).name, 'On site CCS2 22 kW', 'a landing that charges nothing does not count');
  T.O.choose('EHLE', 'dc_250'); assert.equal(at(['EHLE', 1]).by('EHLE'), 'NRG2fly 250 kW, your choice');
});

test('the power on site changes while a plan is open: reckoned again quietly, and said', () => {
  const T = shell(); T.route('EDDF', 'EHLE'); T.st.result = {}; T.live(tap(21.6)); assert.deepEqual([T.log.again, T.log.redraws, T.log.toasts.length], [0, 0, 0], '21.6 kW is the 22 kW of the list');
  T.live(tap(60.2)); assert.deepEqual([T.log.again, T.log.redraws, plain(T.log.toasts)], [1, 1, ['EHLE: the charger is now 60 kW']]); assert.equal(T.O.kwAt('EHLE'), 60); T.live(tap(60)); assert.equal(T.log.toasts.length, 1);
  T.live(tap(null, 'unknown', 'unknown')); T.live({ airports: {} }); assert.equal(T.O.kwAt('EHLE'), 60, 'the source falls silent: the last known power'); assert.equal(T.log.toasts.length, 1);
});
test('a plan that does not use that charger stays as it is', () => {
  for (const set of [T => T.route('EHLE', 'EDDF'), T => { T.route('EDDF', 'EHLE'); T.O.choose('EHLE', 'dc_320'); }, T => { T.route('EDDF', 'EHLE'); T.st.planeId = 'pipistrel_velis'; }, T => { T.route('EDDF', 'EHLE'); T.st.siteAs = { EHLE: ['site_ccs2_22'] }; }]) {
    const T = shell(); set(T); T.st.result = {}; T.live(tap(60)); assert.deepEqual([T.log.again, T.log.redraws, T.log.toasts.length], [0, 0, 0], String(set)); }
});
test('while an airport is being typed the field is left alone; the redraw comes when it is left', () => {
  const T = shell(), field = { dataset: { ac: 'dest' }, addEventListener(t, f) { this[t] = f; } }; T.route('EDDF', 'EHLE'); T.doc.activeElement = field; T.live(tap(60)); assert.equal(T.log.redraws, 0); assert.deepEqual(plain(T.log.toasts), ['EHLE: the charger is now 60 kW']); field.blur(); assert.equal(T.log.redraws, 1);
});
test('in the network: said for an airport that uses its own chargers, not for one with a list of its own', () => {
  const go = cfg => { const T = shell(), p = PLANES.beta_plane, a = BY.EDDL, b = BY.EHLE; T.st.mode = 'network'; T.S.CNSDemand.saveCfg(cfg);
    T.S.CNSDemand.saveFolder([{ id: 'a', rule: 'site', planeId: p.id, planeName: p.name, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh, tripType: 'one-way', freqN: 1, freqUnit: 'day', chargerId: 'dc_320', originIdent: 'EDDL', originName: a.name, originLat: a.latitude_deg, originLon: a.longitude_deg, destIdent: 'EHLE', destName: b.name, destLat: b.latitude_deg, destLon: b.longitude_deg, legEnergy: 80, flightTimeH: .6 }]);
    T.live(tap(60)); return [T.log.redraws, plain(T.log.toasts)]; };
  assert.deepEqual(go({}), [1, ['EHLE: the CCS2 chargers are now 60 kW']]); assert.deepEqual(go({ EHLE: { chargers: ['dc_320'] } }), [0, []]); assert.deepEqual(go({ EHLE: { site: ['site_ccs2_22'] } }), [0, []]);
});

test('a route link: the receiver reckons with the sender\'s chargers, sees that something else stands there now, and can take that', async () => {
  const A = shell(); A.live(tap(60)); A.route('EHLE', 'EHTE', 'retour'); A.O.choose('EHTE', 'dc_250'); const st = plain({ v: 1, a: 'beta_plane', o: 'EHLE', d: 'EHTE', s: [], t: 'retour', f: { n: 1, u: 'day' }, c: 'dc_320', ...A.O.intoLink() });
  assert.deepEqual([st.cr, st.ca, st.cs.EHLE.slice(0, 2)], [1, { EHTE: 'dc_250' }, ['site_ccs2_60', 'site_ccs2_60']]);
  const B = shell(); await B.UI.share.applyState(st); assert.deepEqual([B.O.kwAt('EHLE'), B.O.kwAt('EHTE'), B.O.at('EHTE').why], [60, 250, 'chosen']);
  assert.match(text(B.form()), /EHLE is planned as in the link\. There now: 2 × CCS2 22 kW, 3 × GB\/T 22 kW\. Use what stands there now/); assert.doesNotMatch(text(B.form()), /EHTE is planned/); assert.match(text(B.O.inResult([{ ident: 'EHLE', energyKwh: 9 }]).notes), /EHLE is planned as in the link/);
  assert.deepEqual(plain(B.O.intoLink()), { cr: 1, ca: { EHTE: 'dc_250' }, cs: st.cs }, 'and passes on what it got'); B.click('siteNow', 'EHLE'); assert.equal(B.O.kwAt('EHLE'), 22); assert.doesNotMatch(text(B.form()), /as in the link/);
});
test('a route link made when no charger was known somewhere: the same numbers when one stands there now, and it says so', async () => {
  const A = shell(); A.route('EHLE', 'EHKD', 'retour'); const st = plain({ v: 1, a: 'beta_plane', o: 'EHLE', d: 'EHKD', s: [], t: 'retour', f: { n: 1, u: 'day' }, c: 'dc_320', ...A.O.intoLink() }); assert.deepEqual(st.cs.EHKD, []);
  const B = shell(), list = plain(ASSETS); delete list.EHKD.status; B.UI.assets = () => list; B.S.CNSSites.load(list); await B.UI.share.applyState(st); assert.deepEqual([B.O.kwAt('EHKD'), B.O.at('EHKD').why], [320, 'assumed']);
  const note = 'EHKD is planned as in the link. There now: 1 × GB/T 22 kW. Use what stands there now'; assert.ok(text(B.form()).includes(note + ' EHKD: no charger known when the link was made. Planned with:'), text(B.form())); assert.equal(text(B.O.inResult([{ ident: 'EHKD', energyKwh: 9 }]).notes), note); B.click('siteNow', 'EHKD'); assert.equal(B.O.kwAt('EHKD'), 22); assert.ok(!text(B.form()).includes('as in the link'));
});
test('an older route link keeps its charger everywhere it lands; a hand-made one brings nothing in', async () => {
  const base = { v: 1, a: 'beta_plane', o: 'EHLE', d: 'EHTE', s: [], t: 'retour', f: { n: 1, u: 'day' }, c: 'dc_250' }, T = shell(); await T.UI.share.applyState(base); assert.deepEqual(plain(T.st.chargerAt), { EHTE: 'dc_250', EHLE: 'dc_250' }); assert.deepEqual([T.O.kwAt('EHLE'), T.O.kwAt('EDDF')], [250, 250]);
  const bad = '"><img src=x onerror=pwn()>', U = shell(); await U.UI.share.applyState({ ...base, cr: 1, ca: { EHLE: bad, [bad]: 'dc_22' }, cs: { EHLE: [bad, 'site_img_22'], EHTE: 'x' } }); assert.deepEqual(plain([U.st.chargerAt, U.st.siteAs]), [{}, { EHLE: ['site_img_22'] }]); assert.doesNotMatch(U.form(), /<img/);
});

// ---- expected traffic ----
const EHLE = { ident: 'EHLE', name: 'Lelystad Airport', latitude_deg: 52.46, longitude_deg: 5.52 };
/** An airport with expected traffic (`rows`: aircraft and number a day); `more(T)`: trips to put next to it. */
function traffic(rows, { cfg, at = EHLE, spread = 'even', more } = {}) {
  const T = shell(), V = T.UI.visits, plane = id => T.UI.PLANES.find(p => p.id === id); T.S.CNSDemand.saveCfg(cfg || {});
  T.S.CNSDemand.saveFolder([...rows.map(([id, n], i) => V.makeTrip(at, { planeId: id, n, per: 'day', km: V.defaultKm(plane(id)) }, spread, 'v' + i)), ...(more || [])]);
  const a = T.S.CNSDemand.computeAirports()[at.ident], own = (cfg || {})[at.ident]; return { T, a: { ident: at.ident, cfg: own || {}, trips: a.contribs.map(c => c.t), contribs: a.contribs, flights: 1, fleetIds: plain(T.S.CNSDemand.fleetIds(at.ident, a.contribs, own)) } };
}
const added = (from, to) => { const left = from.slice(); return to.filter(id => { const i = left.indexOf(id); if (i >= 0) left.splice(i, 1); return i < 0; }); };
test('visits land on the chargers on site; the proposal adds the charger made for the aircraft that waits, and takes nothing away', () => {
  const { T, a } = traffic([['beta_plane', 6]]); assert.equal(a.fleetIds.length, 5); const z = T.UI.visits.sizing(a, 15), rec = z.cols.find(c => c.n === z.rec), plus = added(a.fleetIds, rec.ids);
  assert.ok(z.cols.find(c => c.now).maxWait > 15 && rec.maxWait <= 15, JSON.stringify(z.cols.map(c => [c.n, c.maxWait]))); assert.ok(plus.length >= 1 && plus.length <= 2 && plus.every(id => id === 'dc_320'), 'one or two strong ones, not ten more of 22 kW: ' + plus); assert.equal(rec.ids.length, 5 + plus.length); assert.ok(z.cols.every(c => c.n >= 5));
  const v = traffic([['pipistrel_velis', 40]]), y = v.T.UI.visits.sizing(v.a, 15), r = y.cols.find(c => c.n === y.rec); assert.ok(added(v.a.fleetIds, r.ids).every(id => id === 'dc_22'), 'a two-seater gets its own kind: ' + r.ids);
  const few = traffic([['pipistrel_velis', 4]]), x = few.T.UI.visits.sizing(few.a, 15); assert.equal(x.rec, 5, 'enough: what stands there stays');
});
const MIX = [['vaeridion', 1], ['beta_plane', 3], ['pipistrel_velis', 10]], EHSE = BY.EHSE, tally = ids => ids.reduce((o, id) => ({ ...o, [id]: (o[id] || 0) + 1 }), {});
/** What the search says to add, checked: enough, and nothing in it that can stay away. */
function proposal(rows, opts) {
  const { T, a } = traffic(rows, opts), z = T.UI.visits.sizing(a, 15), rec = z.cols.find(c => c.n === z.rec); assert.ok(rec, JSON.stringify(z.cols.map(c => [c.ids, c.maxWait, c.end]))); const plus = added(a.fleetIds, rec.ids);
  const fine = ids => T.S.CNSScheduler.whatIfChargers(a.ident, ids, () => Math.max(...T.S.CNSScheduler.runGlobal().lanes.flatMap(L => L.rotations.flatMap(r => r.phases)).filter(p => p.kind === 'charge' && p.ident === a.ident).map(p => p.wait)) <= 15 && !T.S.CNSScheduler.summary(a.ident).overflow);
  assert.ok(fine(rec.ids)); if (plus.length > 1) for (const id of new Set(plus)) { const less = rec.ids.slice(); less.splice(less.lastIndexOf(id), 1); assert.ok(!fine(less), `without one ${id} it is enough too: ${rec.ids}`); }
  assert.deepEqual(plain(rec.ids).filter(id => /^site_/.test(id)), a.fleetIds, 'what stands there stays'); return tally(plus);
}
test('mixed traffic at an airport with one small charger: the strong one first, not a row of small ones', () => {
  assert.deepEqual(proposal(MIX, { at: EHSE }), { dc_1000: 1 }); assert.deepEqual(proposal(MIX, { at: EHSE, spread: 'peaks' }), { dc_1000: 1, dc_22: 1 }); assert.deepEqual(proposal([['pipistrel_velis', 12], ['beta_plane', 1], ['vaeridion', 1]], { at: EHSE, spread: 'peaks' }), { dc_1000: 1, dc_22: 1 });
  assert.deepEqual(proposal(MIX), { dc_1000: 1 }, 'Lelystad'); assert.deepEqual(proposal([['beta_plane', 3]], { at: EHSE }), { dc_320: 1 });
  for (const spread of ['even', 'peaks', 'auto']) for (const rows of [[['pipistrel_velis', 24], ['beta_plane', 4]], [['pipistrel_velis', 40], ['beta_plane', 2], ['vaeridion', 1]], [['pipistrel_velis', 60]]]) for (const at of [EHSE, EHLE]) assert.ok(Object.values(proposal(rows, { at, spread })).reduce((s, n) => s + n, 0) <= 8, `${at.ident} ${spread} ${JSON.stringify(rows)}`);
});
test('a route that ends late, with nobody waiting: the charger made for that aircraft', () => {
  const p = PLANES.beta_plane, a = BY.EDDF, b = BY.EHLE, late = { id: 'r', rule: 'site', planeId: p.id, planeName: p.name, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh, tripType: 'one-way', freqN: 1, freqUnit: 'day', chargerId: 'dc_320', originIdent: 'EDDF', originName: a.name, originLat: a.latitude_deg, originLon: a.longitude_deg, destIdent: 'EHLE', destName: b.name, destLat: b.latitude_deg, destLon: b.longitude_deg, legEnergy: 150, flightTimeH: 1.4 };
  const go = more => { const { T, a } = traffic([['pipistrel_velis', 4]], { more: [{ ...late, ...more }] }); T.S.CNSState.setJSON('cns_schedule', { _v: 2, r: [18 * 60] }); const z = T.UI.visits.sizing(a, 15); return plain([z.cols.find(c => c.now).overflow, z.rec && added(a.fleetIds, z.cols.find(c => c.n === z.rec).ids)]); };
  assert.deepEqual(go(), [true, ['dc_320']]); assert.deepEqual(go({ chargerAt: { EHLE: 'dc_22' } }), [true, null], 'the charger was chosen for it: another one is no help');
});
