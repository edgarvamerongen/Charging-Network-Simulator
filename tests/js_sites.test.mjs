/*
 * CNSSites (static/sites.js): which chargers for aircraft stand at an airport, their power from the live source or the
 * list, which one an aircraft gets, and the ids they go by. On the real list of airports.
 * Run:  node --test tests/js_sites.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict'; import { test } from 'node:test';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), read = f => fs.readFileSync(path.join(REPO, f), 'utf8');
const ASSETS = JSON.parse(read('airports/airport_chargers.json')), plain = v => JSON.parse(JSON.stringify(v));
const PLANES = Object.fromEntries(JSON.parse(read('tests/fixtures/planes.fixture.json')).map(p => [p.id, p])), { beta_plane: ALIA, pipistrel_velis: VELIS, vaeridion: MICRO } = PLANES;
function load(assets = ASSETS) { const S = {}; S.window = S; vm.createContext(S); vm.runInContext(read('static/sites.js'), S); if (assets) S.CNSSites.load(assets); return S.CNSSites; }
const row = (label, powerKw, more) => ({ label, use: 'aircraft', status: 'free', powerKw, connector: 'CCS2', ...more });
const TAP = [row('Plug 1', 21.6), row('Plug 2', 22.1), row('GSE Charger', 150, { use: 'ground' })];

test('what stands at an airport: one per physical charger, without the one for airport vehicles, the cars or a site still being built', () => {
  const C = load();
  assert.deepEqual(plain(C.idsAt('EHLE')), ['site_ccs2_22', 'site_ccs2_22', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22']);
  assert.ok(!C.at('EHLE').some(c => c.label === 'GSE Charger')); assert.equal(C.useOf(ASSETS.EHLE, { label: 'GSE Charger' }), 'ground');
  assert.deepEqual(plain(C.idsAt('EHTE')), [...Array(4).fill('site_ccs2_44'), ...Array(4).fill('site_gbt_22')]);
  assert.deepEqual(plain(C.idsAt('EHKD')), []); assert.equal(C.building('EHKD'), true); assert.equal(C.building('EHLE'), false);
  for (const id of ['EDDF', '', undefined, 'constructor', '__proto__']) assert.deepEqual(plain(C.idsAt(id)), [], String(id));
  assert.deepEqual(plain(load(null).idsAt('EHLE')), []); assert.deepEqual(plain(load('x').idsAt('EHLE')), []);
});
test('the live source says how much power: whole kW, matched by label, only chargers for aircraft', () => {
  const C = load(), v = C.stamp(); assert.equal(C.take('EHLE', TAP), null, '21.6 and 22.1 kW are the 22 kW of the list'); assert.equal(C.stamp(), v, 'nothing to reckon again');
  const up = C.take('EHLE', [row('Plug 1', 60.2), row('Plug 2', 59.8)]); assert.deepEqual(plain(up), { ident: 'EHLE', before: ['site_ccs2_22', 'site_ccs2_22', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22'], after: ['site_ccs2_60', 'site_ccs2_60', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22'] });
  assert.ok(C.stamp() > v); assert.equal(C.take('EHLE', [row('Plug 1', 60), row('Plug 2', 60)]), null, 'the same again');
  assert.deepEqual(plain(C.take('EHLE', [row('Plug 1', 150)]).after.slice(0, 2)), ['site_ccs2_150', 'site_ccs2_60'], 'each its own');
});
test('free, in use and out of order change nothing; a source that falls silent leaves the last power', () => {
  const C = load(); C.take('EHLE', [row('Plug 1', 60), row('Plug 2', 60)]);
  for (const status of ['free', 'busy', 'down', 'unknown']) assert.equal(C.take('EHLE', [row('Plug 1', 60, { status }), row('Plug 2', 60, { status })]), null, status);
  assert.equal(C.take('EHLE', [row('Plug 1', null, { status: 'unknown' }), row('Plug 2', null, { status: 'unknown' })]), null); assert.equal(C.take('EHLE', []), null); assert.equal(C.take('EHLE', null), null);
  assert.equal(C.idsAt('EHLE')[0], 'site_ccs2_60');
});
test('a site that is being built or has no aircraft charger live stays without one, whatever its cars report', () => {
  const C = load(); assert.equal(C.take('EHKD', [row('ZPR302108', 22, { use: 'car', connector: 'AC' }), row('Mobile Aircraft Charger', 22)]), null); assert.deepEqual(plain(C.idsAt('EHKD')), []);
  assert.equal(C.take('EDDF', [row('Plug 1', 22)]), null); assert.deepEqual(plain(C.idsAt('EDDF')), []);
});
test('a live charger the list does not have counts, and one with two places to charge counts twice', () => {
  const C = load(); assert.deepEqual(plain(C.take('EHLE', [row('Plug 1 (1)', 60), row('Plug 1 (2)', 60), row('Plug 2', 22), row('Plug 9', 90, { connector: 'GB/T' })]).after), ['site_ccs2_60', 'site_ccs2_60', 'site_ccs2_22', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22', 'site_gbt_90']);
  assert.equal(C.take('EHLE', [row('Plug 1', null, { status: 'unknown' })]), null, 'the source fails: still two');
});
test('odd values from outside are left out', () => {
  const C = load(); for (const kw of [0, -5, NaN, Infinity, 1e9, '60', null, true]) assert.equal(C.take('EHLE', [row('Plug 1', kw)]), null, String(kw));
  assert.equal(C.take('EHLE', [null, 5, 'x', { label: 3 }]), null); assert.equal(C.idsAt('EHLE').length, 5);
});

test('an id says what it is, also of a charger that is not there any more; anything else is no charger', () => {
  const C = load(null), e = C.entry('site_ccs2_60'); assert.deepEqual(plain(e), { id: 'site_ccs2_60', name: 'On site CCS2 60 kW', power_kw: 60, type: 'On site', image: '', plug: 'CCS2', site: true });
  assert.equal(C.entry('site_gbt_22').name, 'On site GB/T 22 kW'); assert.equal(C.entry('site_x_22').name, 'On site 22 kW'); assert.equal(C.entry('site_x_22').plug, ''); assert.equal(C.entry('site_constructor_22').name, 'On site CONSTRUCTOR 22 kW');
  for (const id of ['dc_320', 'site_ccs2_0', 'site_ccs2_10001', 'site_ccs2_99999', 'site_ccs2_022', 'site__22', 'site_ccs2_22x', 'site_<b>_22', '', null, undefined, 5, {}, 'constructor']) assert.equal(C.entry(id), null, String(id));
});
test('every id that comes by is in the lists where chargers are looked up, before and after', () => {
  const C = load(), a = { dc_22: 1 }, b = {}; C.index(a); assert.ok(a.site_ccs2_22 && a.site_gbt_22 && a.site_ccs2_44); C.index(b); C.take('EHLE', [row('Plug 1', 60)]); C.entry('site_mcs_1000');
  for (const o of [a, b]) assert.ok(o.site_ccs2_60 && o.site_mcs_1000); assert.equal(a.dc_22, 1); assert.ok(C.entries().length >= 5);
});

test('which one an aircraft gets: a plug that fits first, then the most power it can use', () => {
  const C = load(), best = (p, id) => C.best(p, C.idsAt(id));
  assert.equal(best(VELIS, 'EHTE'), 'site_gbt_22', 'not the stronger CCS2'); assert.equal(best(ALIA, 'EHTE'), 'site_ccs2_44'); assert.equal(best(MICRO, 'EHTE'), 'site_ccs2_44', 'plug not known: the strongest');
  assert.equal(best(ALIA, 'EHLE'), 'site_ccs2_22'); assert.equal(best(VELIS, 'EHLE'), 'site_gbt_22');
  assert.equal(best(ALIA, 'EHSE'), 'site_gbt_22', 'no plug fits: what stands there all the same'); assert.equal(best(ALIA, 'EDDF'), null);
  assert.equal(C.best({ max_charge_kw: 40 }, ['site_ccs2_22', 'site_ccs2_44', 'site_ccs2_150']), 'site_ccs2_44', 'more than it can take is no better'); assert.equal(C.best(null, ['nope', 'site_ccs2_22']), 'site_ccs2_22');
});
test('plugs: a connector in the catalogue wins over what we know ourselves, CCS1 and CCS2 are one kind', () => {
  const C = load(), at = plug => ({ plug });
  assert.equal(C.plugOf(ALIA), 'CCS'); assert.equal(C.plugOf(VELIS), 'GB/T'); assert.equal(C.plugOf(MICRO), ''); assert.equal(C.plugOf(null), ''); assert.equal(C.plugOf({ id: 'beta_alia_a250' }), 'CCS'); assert.equal(C.plugOf({ ...VELIS, connector: 'CCS2' }), 'CCS2');
  assert.ok(C.fits(ALIA, at('CCS2')) && C.fits(ALIA, at('CCS1')) && !C.fits(ALIA, at('GB/T')) && C.fits(VELIS, at('GB-T')) && !C.fits(VELIS, at('CCS2')));
  assert.ok(C.fits(MICRO, at('GB/T')) && C.fits(ALIA, at('')) && C.fits(ALIA, null) && C.fits({ connector: 'GB/T, CCS2' }, at('CCS2')) && C.fits({ connector: 'CCS or MCS' }, at('MCS')));
});
test('the rule: chosen, else on site, else assumed; and whether the plug fits', () => {
  const C = load(), pick = (p, id, chosen, ids) => plain(C.pick(p, id, { chosen, assumed: 'dc_320', ids }));
  assert.deepEqual(pick(ALIA, 'EHLE'), { id: 'site_ccs2_22', why: 'site', fits: true }); assert.deepEqual(pick(ALIA, 'EHLE', 'dc_250'), { id: 'dc_250', why: 'chosen', fits: true });
  assert.deepEqual(pick(ALIA, 'EDDF'), { id: 'dc_320', why: 'assumed', fits: true }); assert.deepEqual(pick(ALIA, 'EHKD'), { id: 'dc_320', why: 'assumed', fits: true });
  assert.deepEqual(pick(ALIA, 'EHSE'), { id: 'site_gbt_22', why: 'site', fits: false }); assert.deepEqual(pick(VELIS, 'EHTE', 'site_ccs2_44'), { id: 'site_ccs2_44', why: 'chosen', fits: false });
  assert.deepEqual(pick(ALIA, 'EDDF', null, ['site_ccs2_90']), { id: 'site_ccs2_90', why: 'site', fits: true }, 'as a link had them');
});
test('an aircraft that charges on several at once finds no more than stand there', () => {
  const C = load(), big = { id: 'big' }, per = (p, id, n) => { const ids = C.idsAt(id); return C.kwPer(p, C.pick(p, id, { assumed: 'dc_1000', ids }), ids, n); };
  assert.equal(per(big, 'EHSE', 2) * 2, 22, 'one charger is one charger'); assert.equal(per(big, 'EHTE', 2) * 2, 88); assert.equal(per(big, 'EHTE', 6) * 6, 4 * 44 + 2 * 22); assert.equal(per(ALIA, 'EHTE', 6) * 6, 4 * 44, 'with a known plug those that fit'); assert.equal(per(ALIA, 'EHTE', 1), 44); assert.equal(per(big, 'EDDF', 2), null, 'not one on site');
});
test('in words: what stands there, and a plug that does not fit', () => {
  const C = load(); assert.equal(C.text(C.idsAt('EHTE')), '4 × CCS2 44 kW, 4 × GB/T 22 kW'); assert.equal(C.text(['dc_320']), ''); assert.equal(C.short('site_x_22'), '22 kW');
  assert.equal(C.clash([{ ident: 'EHSE', id: 'site_gbt_22' }], ALIA, 'Alia CX300'), 'The plug at EHSE is GB/T, the Alia CX300 has CCS. Check for an adapter or choose another charger.');
  assert.match(C.clash([{ ident: 'EHSE', id: 'site_gbt_22' }, { ident: 'EHTW', id: 'site_gbt_22' }], ALIA, 'Alia'), /^The plug at EHSE and EHTW is GB\/T, the Alia/); assert.equal(C.clash([], ALIA, 'Alia'), '');
});
test('a chosen or stored charger on site follows its plug when the power changes', () => {
  const C = load(); C.take('EHLE', [row('Plug 1', 60), row('Plug 2', 60)]); const ids = C.idsAt('EHLE');
  assert.equal(C.current('site_ccs2_22', ids), 'site_ccs2_60'); assert.equal(C.current('site_gbt_22', ids), 'site_gbt_22'); assert.equal(C.current('dc_320', ids), 'dc_320'); assert.equal(C.current('site_mcs_900', ids), 'site_mcs_900');
  assert.deepEqual(plain(C.follow(['site_ccs2_22', 'dc_320', 'site_ccs2_22', 'site_gbt_22', 'site_ccs2_22'], ids)), ['site_ccs2_60', 'dc_320', 'site_ccs2_60', 'site_gbt_22', 'site_ccs2_22'], 'a third one that is not there keeps its own');
  const list = ['dc_320', 'dc_22']; assert.equal(C.follow(list, ids), list, 'nothing on site in it: the same list');
});
