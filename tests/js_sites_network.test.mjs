/*
 * The network with the chargers that stand on site (static/sites.js through demand.js, scheduler.js, report.js, buildshare.js),
 * on the real engines, the tracked airports and the real list of chargers: networks from before the rule keep every number,
 * new flights use what stands there in every role, the day respects plugs, a change of power is followed, and the screen's
 * list, the PDF payload and the workbook payload are one.
 * Run:  node --test tests/js_sites_network.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict'; import { test } from 'node:test';
import { app, add, addVisit, folder, recompute, PLANES } from './network_kit.mjs';
import { NETWORKS, GOLDEN, snapshot } from './old_networks.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), read = f => fs.readFileSync(path.join(REPO, f), 'utf8'), plain = v => JSON.parse(JSON.stringify(v));
const ASSETS = JSON.parse(read('airports/airport_chargers.json')), WAS = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
const live = (kw1, kw2 = kw1) => [['Plug 1', kw1], ['Plug 2', kw2]].map(([label, powerKw]) => ({ label, use: 'aircraft', status: 'free', powerKw, connector: 'CCS2' }));
/** The network app with the chargers on site in it, as the shell has them after boot. */
function sited() { const S = app(); vm.runInContext(read('static/sites.js'), S); S.CNSSites.load(ASSETS); S.CHARGERS_BY_ID = S.CNSSites.index({ ...S.CHARGERS_BY_ID }); S.CNSScheduler.init({ chargers: S.CHARGERS_BY_ID }); S.CNSChargers = { get: () => null };
  for (const f of ['report.js', 'spreadsheet.js']) vm.runInContext(read('static/' + f), S); return S; }
const RULE = { rule: 'site' }, cfg = (S, c) => S.CNSDemand.saveCfg(c);
const fleet = (S, id) => plain(S.CNSDemand.fleetIds(id, S.CNSDemand.computeAirports()[id].contribs, S.CNSDemand.loadCfg()[id]));
const charges = (S, id, trip) => S.CNSScheduler.runGlobal().lanes.filter(L => !trip || L.trip.id === trip).flatMap(L => L.rotations.flatMap(r => r.phases)).filter(p => p.kind === 'charge' && p.ident === id && p.dur > 0);
const powers = (S, id, trip) => [...new Set(charges(S, id, trip).map(p => p.power))].sort((a, b) => a - b);
const LELYSTAD = ['site_ccs2_22', 'site_ccs2_22', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22'], TEUGE = [...Array(4).fill('site_ccs2_44'), ...Array(4).fill('site_gbt_22')];

for (const name of Object.keys(NETWORKS)) test(`a network from before the rule keeps every number: ${name}`, () => {
  const S = sited(); NETWORKS[name](S); assert.deepEqual(snapshot(S), WAS[name]);
  recompute(S); assert.deepEqual(snapshot(S), WAS[name + ', reckoned again']);
  S.CNSSites.take('EHLE', live(150)); assert.deepEqual(snapshot(S), WAS[name + ', reckoned again'], 'also when the power on site changes');
});

test('a new flight uses what stands there in every role: destination, home base, stop, circuit, ring and visit', () => {
  const at = (id, build, trip) => { const S = sited(); build(S); return [fleet(S, id), powers(S, id, trip)]; };
  assert.deepEqual(at('EHLE', S => add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, RULE)), [LELYSTAD, [22]]);
  assert.deepEqual(at('EHLE', S => add(S, 'a', 'beta_plane', ['EHLE', 'EDDF'], 'retour', 1, RULE)), [LELYSTAD, [22]]);
  assert.deepEqual(at('EDDF', S => add(S, 'a', 'beta_plane', ['EHLE', 'EDDF'], 'retour', 1, RULE)), [['dc_320'], [320]], 'none known at the other end');
  assert.deepEqual(at('EHTE', S => add(S, 'a', 'beta_plane', ['EHGG', 'EHTE', 'EDDF'], 'one-way', 1, RULE)), [TEUGE, [44]]);
  assert.deepEqual(at('EHTE', S => add(S, 'a', 'pipistrel_velis', ['EHTE'], 'training', 3, RULE)), [TEUGE, [22]]);
  assert.deepEqual(at('EHSE', S => add(S, 'a', 'vaeridion', ['EHSE', 'EHLE', 'EHGG'], 'circular', 1, RULE)), [['site_gbt_22'], [22]]);
  assert.deepEqual(at('EHLE', S => addVisit(S, 'v', 'beta_plane', 'EHLE', 230, 2, 'even')), [['dc_320'], [320]], 'a visit without the mark is an old one');
  const S = sited(); addVisit(S, 'v', 'beta_plane', 'EHLE', 230, 2, 'even'); S.CNSDemand.saveFolder(folder(S).map(t => ({ ...t, ...RULE }))); assert.deepEqual([fleet(S, 'EHLE'), powers(S, 'EHLE')], [LELYSTAD, [22]]);
  assert.deepEqual(at('EHLE', T => add(T, 'a', 'beta_plane', ['EHLE', 'EDDF'], 'one-way', 1, RULE)), [LELYSTAD, []], 'a departure charges nothing, the airport still has its chargers');
});
test('Den Helder: being built, so the plan assumes one; an airport without a known charger is as before', () => {
  const S = sited(); add(S, 'a', 'beta_plane', ['EHGG', 'EHKD'], 'one-way', 1, RULE); assert.deepEqual([fleet(S, 'EHKD'), powers(S, 'EHKD')], [['dc_320'], [320]]);
  const a = S.CNSDemand.computeAirports().EHKD; assert.equal(S.CNSDemand.fleetWhy('dc_320', 'EHKD', a.contribs, undefined), 'assumed');
});
test('a charger chosen for an airport: used there, next to what stands there, and nowhere else', () => {
  const S = sited(); add(S, 'a', 'beta_plane', ['EHLE', 'EHTE'], 'retour', 1, { ...RULE, chargerAt: { EHLE: 'dc_250' } }); add(S, 'b', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, RULE);
  assert.deepEqual(fleet(S, 'EHLE'), [...LELYSTAD, 'dc_250']); assert.deepEqual(fleet(S, 'EHTE'), TEUGE); assert.deepEqual(powers(S, 'EHLE', 'a'), [250]); assert.deepEqual(powers(S, 'EHTE', 'a').filter(p => p !== 44), []);
  const why = id => S.CNSDemand.fleetWhy(id, 'EHLE', S.CNSDemand.computeAirports().EHLE.contribs, undefined); assert.deepEqual([why('site_ccs2_22'), why('dc_250')], ['on site', 'chosen']);
  const T = sited(); add(T, 'a', 'beta_plane', ['EHGG', 'EHTE'], 'one-way', 2, { ...RULE, chargerAt: { EHTE: 'dc_22' } }); assert.deepEqual(powers(T, 'EHTE'), [22], 'also a slower one than stands there');
});
test('old and new flights at one airport: what is on site plus the charger of the old ones', () => {
  const S = sited(); add(S, 'old', 'vaeridion', ['EHGG', 'EHLE'], 'one-way', 1); assert.deepEqual(fleet(S, 'EHLE'), ['dc_1000']);
  add(S, 'new', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, RULE); assert.deepEqual(fleet(S, 'EHLE'), [...LELYSTAD, 'dc_1000']); cfg(S, { EHLE: { by: 'site' } }); assert.deepEqual(fleet(S, 'EHLE'), LELYSTAD, 'back to what is on site');
  const T = sited(); add(T, 'old', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1); cfg(T, { EHLE: { by: 'site' } }); assert.deepEqual([fleet(T, 'EHLE'), powers(T, 'EHLE')], [LELYSTAD, [22]], 'also for a network with only old flights');
});

test('Teuge: every aircraft on a charger with its own plug, whatever is free', () => {
  const S = sited(); add(S, 'v', 'pipistrel_velis', ['EHTE'], 'training', 10, { ...RULE, fleetMode: 'separate' }); add(S, 'a', 'beta_plane', ['EHGG', 'EHTE'], 'one-way', 6, RULE); add(S, 'm', 'vaeridion', ['EDDL', 'EHTE'], 'one-way', 2, RULE);
  const g = S.CNSScheduler.runGlobal(), plugs = trip => new Set(g.lanes.filter(L => L.trip.id === trip).flatMap(L => L.rotations.flatMap(r => r.phases)).filter(p => p.bays && p.ident === 'EHTE').flatMap(p => p.bays.map(b => g.pools.EHTE[b].plug)));
  assert.deepEqual([...plugs('v')], ['GB/T']); assert.deepEqual([...plugs('a')], ['CCS2']); assert.ok(plugs('m').size >= 1);
  assert.deepEqual([powers(S, 'EHTE', 'v'), powers(S, 'EHTE', 'a')], [[22], [44]]);
});
test('no plug on site fits: the aircraft uses what stands there; a charger without a stated plug is for everybody', () => {
  const S = sited(); add(S, 'a', 'beta_plane', ['EDDL', 'EHSE'], 'one-way', 1, RULE); assert.deepEqual([fleet(S, 'EHSE'), powers(S, 'EHSE')], [['site_gbt_22'], [22]]);
  cfg(S, { EHSE: { chargers: ['site_gbt_22', 'dc_100'] } }); assert.deepEqual(powers(S, 'EHSE'), [100], 'one that does go on it comes first');
});
test('the plugs hold under a grid limit too', () => {
  const S = sited(); S.CNSSettings.save({ smartCharging: { enabled: true } }); add(S, 'v', 'pipistrel_velis', ['EHTE'], 'training', 9, { ...RULE, fleetMode: 'separate' }); add(S, 'a', 'beta_plane', ['EHGG', 'EHTE'], 'one-way', 6, RULE); cfg(S, { EHTE: { gridLimitKw: 90 } });
  for (const p of charges(S, 'EHTE', 'v')) assert.ok(p.power <= 22 + 1e-9, `${p.power} kW`); for (const p of charges(S, 'EHTE', 'a')) assert.ok(Math.abs(p.power - 44) < 1e-9, `${p.power} kW`);
  assert.ok(S.CNSScheduler.summary('EHTE').peakKw <= 90 + 1e-6);
});

test('the power on site changes: the day follows by itself, also a list changed by hand and a chosen plug', () => {
  const S = sited(); add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, RULE); const slow = charges(S, 'EHLE')[0].dur; assert.deepEqual(powers(S, 'EHLE'), [22]); assert.ok(slow > 360, `${slow} min`);
  assert.ok(S.CNSSites.take('EHLE', live(60.3))); assert.deepEqual(powers(S, 'EHLE'), [60]); assert.ok(charges(S, 'EHLE')[0].dur < slow / 2); assert.deepEqual(fleet(S, 'EHLE').slice(0, 2), ['site_ccs2_60', 'site_ccs2_60']);
  cfg(S, { EHLE: { chargers: ['site_ccs2_22', 'dc_22'] } }); assert.deepEqual(fleet(S, 'EHLE'), ['site_ccs2_60', 'dc_22']); assert.deepEqual(powers(S, 'EHLE'), [60]);
  const T = sited(); add(T, 'v', 'pipistrel_velis', ['EHGG', 'EHLE'], 'one-way', 1, { ...RULE, chargerAt: { EHLE: 'site_ccs2_22' } }); T.CNSSites.take('EHLE', live(60)); assert.deepEqual(powers(T, 'EHLE'), [40], 'chosen: that plug, at the 40 kW the aircraft takes');
});

const kinds = list => Object.fromEntries(list.map(c => [c.id, c.count])), count = ids => ids.reduce((o, id) => ({ ...o, [id]: (o[id] || 0) + 1 }), {});
test('screen, PDF payload and workbook payload: one list of chargers, with where each comes from', () => {
  const S = sited(); add(S, 'a', 'beta_plane', ['EHLE', 'EDDF'], 'retour', 2, { ...RULE, chargerAt: { EHLE: 'dc_250' } }); add(S, 'b', 'pipistrel_velis', ['EHGG', 'EHLE'], 'one-way', 3, RULE); add(S, 'c', 'vaeridion', ['EDDF', 'EHSE'], 'one-way', 1, RULE); add(S, 'd', 'beta_plane', ['EHGG', 'EDDF'], 'one-way', 1, RULE);
  cfg(S, { EHSE: { chargers: ['site_gbt_22', 'dc_1000'] } });
  const p = plain(S.CNSReport.buildPayload(null)), of = id => p.airports.find(a => a.ident === id);
  for (const id of Object.keys(S.CNSDemand.computeAirports())) assert.deepEqual(kinds(of(id).chargers), count(fleet(S, id)), id);
  assert.deepEqual(of('EHLE').chargers.map(c => [c.name, c.count, c.why]), [['On site CCS2 22 kW', 2, 'on site'], ['On site GB/T 22 kW', 3, 'on site'], ['NRG2fly 250 kW', 1, 'chosen']]);
  assert.deepEqual(of('EDDF').chargers.map(c => [c.id, c.why]), [['dc_320', 'assumed'], ['dc_1000', 'assumed']]); assert.deepEqual(of('EHSE').chargers.map(c => [c.id, c.why]), [['site_gbt_22', 'on site'], ['dc_1000', 'by hand']]);
  assert.deepEqual(p.chargers.map(c => c.id).sort(), [...new Set(Object.keys(S.CNSDemand.computeAirports()).flatMap(id => fleet(S, id)))].sort(), 'the list of types names every one');
  // what the report times a flight on is what the day used
  const row = (id, plane) => of(id).contribs.find(c => c.planeName === PLANES[plane].name && c.energyPerFlight > 0); assert.equal(row('EHLE', 'pipistrel_velis').chargerName, 'NRG2fly 250 kW', 'without a stated plug, and faster for the 40 kW it takes'); assert.equal(row('EHLE', 'beta_plane').chargerName, 'NRG2fly 250 kW'); assert.equal(row('EHSE', 'vaeridion').chargerName, 'Vaeridion 1 MW');
  for (const a of p.airports) assert.ok(Math.abs(a.dailyChargingHours * 60 - S.CNSScheduler.summary(a.ident).chargeMin) < 1e-6 && Math.abs(a.peakKw - S.CNSScheduler.summary(a.ident).peakKw) < 1e-6);
  const f = plain(S.CNSSpreadsheet.flights()); assert.deepEqual(f.map(x => [x.id, x.chargerId, x.chargersAt]), [['a', 'dc_250', 'EDDF: Vaeridion 1 MW (assumed), Beta Cube 320 kW (assumed); EHLE: NRG2fly 250 kW (chosen)'], ['b', 'dc_250', 'EHLE: NRG2fly 250 kW (chosen), On site GB/T 22 kW (on site)'], ['c', 'dc_1000', 'EHSE: Vaeridion 1 MW (by hand)'], ['d', 'dc_1000', 'EDDF: Vaeridion 1 MW (assumed)']], 'the chargers the day put them on, the first one first');
  agree(S);
});
/** The PDF's row, its times per stop and the workbook's Flights row name, for every flight at every airport, what the day used. */
function agree(S) {
  const p = plain(S.CNSReport.buildPayload(null)), flights = Object.fromEntries(plain(S.CNSSpreadsheet.flights()).map(f => [f.id, f])), aps = S.CNSDemand.computeAirports(), nameOf = kw => Object.values(S.CHARGERS_BY_ID).filter(c => c.power_kw === kw).map(c => c.name);
  for (const a of p.airports) aps[a.ident].contribs.forEach((c, i) => { const day = S.CNSScheduler.runGlobal().lanes.filter(L => L.trip.id === c.t.id).flatMap(L => L.rotations[0].phases).find(x => x.kind === 'charge' && x.ident === a.ident && x.dur > 0); if (!day || !flights[c.t.id].chargersAt) return;   // an older flight keeps the charger it was saved with
    const row = a.contribs[i], said = flights[c.t.id].chargersAt.split('; ').find(x => x.startsWith(a.ident + ': ')) || ''; assert.ok(said.startsWith(`${a.ident}: ${row.chargerName}`), `${c.t.id} at ${a.ident}: the workbook says "${said}", the PDF ${row.chargerName}`);
    for (const l of row.legs || []) if (l.toName === aps[a.ident].name && l.powerKw) assert.ok(nameOf(l.powerKw).includes(row.chargerName) && Math.abs(l.chargeMin - day.dur) < 1, `${c.t.id} per stop: ${l.powerKw} kW, ${l.chargeMin} min; the day ${day.power} kW, ${day.dur} min`); });
}
test('a list set by hand on the airport card counts in the PDF, per stop too, and in the workbook', () => {
  const of = (build, c) => { const S = sited(); build(S); cfg(S, c); agree(S); return plain(S.CNSSpreadsheet.flights()).map(f => [f.chargerId, f.chargerPower, f.chargersAt]); }, one = S => add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, RULE);
  assert.deepEqual(of(one, { EHLE: { chargers: [...LELYSTAD, 'dc_320'] } }), [['dc_320', 320, 'EHLE: Beta Cube 320 kW (by hand)']]); assert.deepEqual(of(one, { EHLE: { chargers: ['dc_320'] } }), [['dc_320', 320, 'EHLE: Beta Cube 320 kW (by hand)']]);
  assert.deepEqual(of(S => add(S, 'a', 'beta_plane', ['EDDF', 'EHLE', 'EDDL'], 'one-way', 1, RULE), { EHLE: { chargers: ['dc_320'] } }), [['dc_320', 320, 'EHLE: Beta Cube 320 kW (by hand); EDDL: Beta Cube 320 kW (assumed)']]);
  assert.deepEqual(of(S => add(S, 'a', 'beta_plane', ['EDDF', 'EDDL'], 'one-way', 1, RULE), { EDDL: { chargers: ['dc_100'] } }), [['dc_100', 100, 'EDDL: NRG2fly 100 kW (by hand)']], 'without a known charger too');
  assert.deepEqual(of(S => add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, { ...RULE, chargerAt: { EHLE: 'dc_320' } }), { EHLE: { chargers: ['site_ccs2_22', 'site_ccs2_22'] } }), [['site_ccs2_22', 22, 'EHLE: On site CCS2 22 kW (on site)']], 'the chosen one was taken away on the card');
  assert.deepEqual(of(S => add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1), { EHLE: { by: 'site' } }), [['site_ccs2_22', 22, 'EHLE: On site CCS2 22 kW (on site)']], 'an older flight, back on what is on site'); assert.deepEqual(of(S => add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1), { EHLE: { chargers: ['dc_100'] } }).map(x => x[2]), [undefined]);
  assert.deepEqual(of(S => add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, { ...RULE, feasible: false }), {}).map(x => x[2]), ['EHLE: On site CCS2 22 kW (on site)'], 'not flown: what it would get');
});
test('an aircraft that takes several chargers at once: the power per stop is theirs together', () => {
  const S = sited(); add(S, 'e', 'elysian_e9x', ['EDDF', 'EHTE'], 'one-way', 1, RULE); const used = plain(S.CNSScheduler.usedAt(folder(S)[0], 'EHTE')); assert.equal(used.kw, charges(S, 'EHTE')[0].power); assert.ok(used.kw > 44, 'more than one'); assert.deepEqual(plain(S.CNSScheduler.usedAt(folder(S)[0], 'EDDF')), { ids: [], kw: 0 });
});
test('a plug that does not fit goes into the PDF and the workbook', () => {
  const S = sited(); add(S, 'a', 'beta_plane', ['EDDL', 'EHSE'], 'one-way', 1, RULE); add(S, 'b', 'pipistrel_velis', ['EHSE'], 'training', 2, RULE); add(S, 'c', 'beta_plane', ['EHSE', 'EHTE'], 'one-way', 1, RULE); const of = id => plain(S.CNSReport.buildPayload(null)).airports.find(a => a.ident === id);
  assert.deepEqual(of('EHSE').plugNotes, ['The plug at EHSE is GB/T, the Beta Alia CX300 has CCS. Check for an adapter or choose another charger.']); assert.ok(!('plugNotes' in of('EHTE')) && !('plugNotes' in of('EDDL')));
  cfg(S, { EHSE: { chargers: ['site_gbt_22', 'dc_320'] } }); assert.ok(!('plugNotes' in of('EHSE')), 'one that fits stands next to it');
});
test('a report of an old network says nothing new: no reasons, no extra field', () => {
  const S = sited(); NETWORKS.roles(S); const p = plain(S.CNSReport.buildPayload(null)); assert.ok(!JSON.stringify(p).includes('"why"')); assert.ok(plain(S.CNSSpreadsheet.flights()).every(f => !('chargersAt' in f)));
});

// ---- links ----
const local = S => ({ planeById: id => PLANES[id], chargerById: id => S.CHARGERS_BY_ID[id] });
async function open(S, blob) { const r = await S.CNSBuildShare.applyBuild(plain(blob), null, local(S)); recompute(S); return r; }
const day = S => { const { report, ...rest } = snapshot(S); return rest; };
test('a network link: the receiver reads the sender\'s day, whatever stands there now, until they ask for today\'s', async () => {
  const A = sited(); A.CNSSites.take('EHLE', live(60)); add(A, 'a', 'beta_plane', ['EHLE', 'EDDF'], 'retour', 2, { ...RULE, chargerAt: { EHLE: 'dc_250' } }); add(A, 'b', 'beta_plane', ['EDDL', 'EHLE'], 'one-way', 2, RULE); addVisit(A, 'v', 'pipistrel_velis', 'EHTE', 40, 6, 'even'); A.CNSDemand.saveFolder(folder(A).map(t => (t.id === 'v' ? { ...t, ...RULE } : t)));
  const blob = plain(A.CNSBuildShare.currentBuild()); assert.deepEqual(blob.fl.map(f => [f.id, f.cr, f.ca]), [['a', 1, { EHLE: 'dc_250' }], ['b', 1, undefined], ['v', 1, undefined]]); assert.deepEqual(blob.cfg, { EHLE: { site: ['site_ccs2_60', 'site_ccs2_60', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22'] }, EHTE: { site: TEUGE }, EDDF: { site: [] }, EDDL: { site: [] } }, 'also where none was known');
  recompute(A); const want = day(A), B = sited(); assert.equal((await open(B, blob)).restored, 3); assert.deepEqual(day(B), want, 'here Lelystad has 22 kW'); assert.deepEqual(folder(B).map(t => [t.rule, t.chargerAt]), [['site', { EHLE: 'dc_250' }], ['site', undefined], ['site', undefined]]);
  B.CNSSites.take('EHLE', live(90)); assert.deepEqual(day(B), want, 'nor does a later change move it'); assert.deepEqual(plain(B.CNSBuildShare.currentBuild().cfg), plain(A.CNSBuildShare.currentBuild().cfg), 'passed on as it came');
  const c = B.CNSDemand.loadCfg(); delete c.EHLE.site; cfg(B, c); assert.deepEqual(fleet(B, 'EHLE'), ['site_ccs2_90', 'site_ccs2_90', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22', 'dc_250']);
});
test('a link keeps its numbers where chargers come to stand later, until the reader takes them', async () => {
  const later = () => { const S = sited(), list = plain(ASSETS); delete list.EHKD.status; list.EDDL = { ...list.EHTE, icao: 'EDDL' }; S.CNSSites.load(list); return S; };
  const A = sited(); add(A, 'a', 'beta_plane', ['EHGG', 'EHKD'], 'one-way', 2, RULE); add(A, 'b', 'beta_plane', ['EHTE', 'EDDL'], 'one-way', 1, RULE); addVisit(A, 'v', 'beta_plane', 'EHKD', 230, 2, 'even'); A.CNSDemand.saveFolder(folder(A).map(t => ({ ...t, ...RULE })));
  const blob = plain(A.CNSBuildShare.currentBuild()); recompute(A); const want = day(A), B = later(); await open(B, blob); assert.deepEqual([fleet(B, 'EHKD'), fleet(B, 'EDDL')], [['dc_320'], ['dc_320']]); assert.deepEqual(day(B), want); assert.deepEqual(plain(B.CNSBuildShare.currentBuild().cfg), blob.cfg, 'passed on as it came');
  B.CNSBuildShare.cleanStored(); assert.deepEqual(day(B), want, 'nor on the next page'); const c = B.CNSDemand.loadCfg(); delete c.EHKD.site; cfg(B, c); assert.deepEqual(fleet(B, 'EHKD'), ['site_gbt_22']);
});
test('an older network link keeps its chargers everywhere, and a link of an old network has nothing new in it', async () => {
  const old = app(); NETWORKS.roles(old); const blob = plain(old.CNSBuildShare.currentBuild()), S = sited(); NETWORKS.roles(S); assert.deepEqual(plain(S.CNSBuildShare.currentBuild()), blob);
  const was = app(), B = sited(); await open(was, blob); await open(B, blob); assert.deepEqual(day(B), day(was), 'as a page without the rule opens it'); assert.ok(folder(B).every(t => !('rule' in t)));
});
test('a hand-made link: chargers on site and choices only in their own form, everything else as if it was not there', () => {
  const { CNSBuildShare: B } = sited(), bad = '"><img src=x onerror=pwn()>', pt = (i, la, lo) => ({ i, n: i, la, lo }), f = x => ({ id: 'a', p: 'beta_plane', c: 'dc_320', t: 'one-way', fn: 1, fu: 'day', o: pt('EDDF', 50, 8.5), d: pt('EHLE', 52.4, 5.5), ...x });
  const one = x => plain(B.cleanBuild({ fl: [f(x)] }).fl[0]); assert.deepEqual([one({ cr: 1, ca: { EHLE: 'dc_250' } }).cr, one({ cr: 1, ca: { EHLE: 'dc_250' } }).ca], [1, { EHLE: 'dc_250' }]); assert.ok(!('ca' in one({ ca: { EHLE: 'dc_250' } })), 'no choice without the rule');
  for (const ca of [bad, [bad], 5, null, { [bad]: 'dc_250' }, { EHLE: bad }, { EHLE: 'constructor' }, { constructor: 'dc_250' }, { EHLE: ['dc_250'] }, { EHLE: { x: 1 } }]) assert.ok(!('ca' in one({ cr: 1, ca })), JSON.stringify(ca));
  assert.equal(one({ cr: bad }).cr, 1); assert.deepEqual(Object.keys(one({ cr: 1, ca: Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['A' + i, 'dc_22'])) }).ca).length, 200);
  const site = v => plain(B.cleanBuild({ fl: [f()], cfg: { EHLE: { site: v } } }).cfg.EHLE); assert.deepEqual(site(['site_ccs2_60', bad, 'dc_320', 'site_ccs2_10001', 'site_ccs2_0', 'site_CCS2_22', 5, null, 'site_x_10000']), { site: ['site_ccs2_60', 'site_x_10000'] });
  for (const v of [bad, 5, {}, [bad]]) assert.deepEqual(site(v), {}, JSON.stringify(v)); assert.deepEqual(site([]), { site: [] }, 'none stood there'); assert.equal(site(Array(500).fill('site_ccs2_22')).site.length, 60);
  assert.deepEqual(plain(B.cleanBuild({ fl: [f()], cfg: { EHLE: { by: 'scenario' }, EHTE: { by: bad }, EHSE: { by: 'constructor' } } }).cfg), { EHLE: { by: 'scenario' }, EHTE: {}, EHSE: {} });
  const r = s => plain(B.cleanRoute({ v: 1, o: 'EDDF', d: 'EHLE', c: 'dc_320', ...s })); assert.deepEqual(r({ cr: 1, ca: { EHLE: 'dc_250', [bad]: 'x' }, cs: { EHLE: ['site_ccs2_22', bad], EHTE: [bad], EHKD: [], EHSE: {}, [bad]: ['site_ccs2_22'] } }), { cr: 1, ca: { EHLE: 'dc_250' }, cs: { EHLE: ['site_ccs2_22'], EHKD: [] }, v: 1, c: 'dc_320', o: 'EDDF', d: 'EHLE', s: [], t: 'one-way', f: { n: 1, u: 'day' }, ms: {} });
  assert.ok(!['cr', 'ca', 'cs'].some(k => k in r({ ca: { EHLE: 'dc_250' }, cs: { EHLE: ['site_ccs2_22'] } })), 'without the mark it is an older link');
});
test('a charger on site named after something every object has: the link opens, and so does the next page', async () => {
  const pt = (i, la, lo) => ({ i, n: i, la, lo }), fl = x => [{ id: 'a', p: 'beta_plane', c: 'dc_320', t: 'one-way', fn: 1, fu: 'day', o: pt('EDDF', 50.03, 8.57), d: pt('EHLE', 52.46, 5.52), cr: 1, ...x }];
  for (const plug of ['constructor', 'tostring', 'valueof']) for (const [f, c] of [[fl(), { EHLE: { chargers: [`site_${plug}_22`] } }], [fl(), { EHLE: { chargers: ['site_ccs2_22'], site: [`site_${plug}_22`] } }], [fl({ cr: 0, d: pt('EDDL', 51.28, 6.76) }), { EDDL: { chargers: [`site_${plug}_22`] } }], [fl({ ca: { EHLE: `site_${plug}_22` } }), {}]]) {
    const S = sited(), what = JSON.stringify(c); await open(S, { v: 1, k: 'build', fl: f, cfg: c }); S.CNSScheduler.summary('EHLE'); assert.doesNotMatch(S.localStorage.getItem('cns_airport_cfg') + S.localStorage.getItem('cns_folder'), /site_constructor/, what);
    cfg(S, c); S.CNSScheduler.runGlobal(); S.CNSReport.buildPayload(null); S.CNSBuildShare.cleanStored(); S.CNSScheduler.runGlobal(); assert.doesNotMatch(S.localStorage.getItem('cns_airport_cfg'), /site_constructor/, 'what an earlier version stored: ' + what); }
});
test('what an earlier page or a link left in this browser is checked by the same rules', () => {
  const S = sited(), bad = '"><img>'; add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, { ...RULE, chargerAt: { EHLE: 'dc_250' } }); add(S, 'b', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, { rule: bad, chargerAt: { EHLE: bad } }); add(S, 'c', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 1, { ...RULE, chargerAt: 5 });
  cfg(S, { EHLE: { site: ['site_ccs2_60', bad], by: 'site' }, EHTE: { site: bad, by: bad, gridLimitKw: 90 }, EDDF: { gridLimitKw: 500 } }); S.CNSBuildShare.cleanStored();
  assert.deepEqual(folder(S).map(t => [t.rule, t.chargerAt]), [['site', { EHLE: 'dc_250' }], [undefined, undefined], ['site', undefined]]); assert.deepEqual(plain(S.CNSDemand.loadCfg()), { EHLE: { site: ['site_ccs2_60'], by: 'site' }, EHTE: { gridLimitKw: 90 }, EDDF: { gridLimitKw: 500 } });
  const raw = S.localStorage.getItem('cns_folder'); let writes = 0; const save = S.CNSDemand.saveFolder; S.CNSDemand.saveFolder = f => { writes++; save(f); }; S.CNSBuildShare.cleanStored(); assert.equal(writes, 0); assert.equal(S.localStorage.getItem('cns_folder'), raw, 'a sound network is left as it was');
});
