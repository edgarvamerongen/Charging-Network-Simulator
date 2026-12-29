// tests/js_catalog.test.mjs — the public catalogue's address, filters, order and profile choice (static/catalog.js).
// Run: node --test tests/js_catalog.test.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import assert from 'node:assert/strict'; import { test } from 'node:test';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function load() { const sb = { window: {}, URLSearchParams }; vm.createContext(sb); vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'catalog.js'), 'utf8'), sb); return sb.window.CNSCatalog; }
const C = load(), plain = x => JSON.parse(JSON.stringify(x));
const p = (key, propulsion, range, seats, battery, ferry) => ({ key, propulsion, range, seats, battery, ferry: !!ferry });
const FLEET = [
  { key: 'liner', name: 'Liner', type: 'ctol', status: 'concept', profiles: [p('90', 'electric', 750, 90, 14000)] },
  { key: 'es', name: 'ES-30', type: 'ctol', status: 'in-development', profiles: [p('30e', 'electric', 200, 30, 980), p('30h', 'hybrid', 400, 30, 980), p('25h', 'hybrid', 800, 25, 980)] },
  { key: 'el', name: 'EL9', type: 'stol', status: 'in-development', profiles: [p('full', 'hybrid', 611, 9, 0), p('empty', 'hybrid', 2037, 0, 0, true)] },
  { key: 'cargo', name: 'Alia', type: 'evtol', status: 'prototype-flying', profiles: [p('cargo', 'electric', 460, 0, 225)] },
];
const KNOWN = { type: ['ctol', 'stol', 'evtol'], propulsion: ['electric', 'hybrid'], status: ['concept', 'certified'], aircraft: { es: ['30e', '30h'], liner: ['90'] } };
const keys = st => plain(C.order(FLEET.filter(a => C.matches(a, st)), st).map(a => a.key));

test('the address reads back as it was written', () => {
  const st = { type: 'ctol', propulsion: 'hybrid', status: '', sort: 'range', view: 'list', aircraft: 'es', profile: '30h' };
  assert.equal(C.query(st), '?type=ctol&propulsion=hybrid&sort=range&view=list&aircraft=es&profile=30h');
  assert.deepEqual(plain(C.read(C.query(st), KNOWN)), st);
  assert.equal(C.query(C.read('', KNOWN)), '');
});
test('what the page does not have is ignored', () => {
  const st = plain(C.read('?type=%3Cscript%3E&propulsion=nuclear&status=concept&sort=price&view=map&aircraft=__proto__&profile=30h', KNOWN));
  assert.deepEqual(st, { view: '', sort: '', type: '', propulsion: '', status: 'concept', aircraft: '', profile: '' });
  assert.equal(C.read('?aircraft=es&profile=nope', KNOWN).profile, '');
  assert.equal(C.query({ profile: '30h' }), '');      // a profile without an open aircraft says nothing
});
test('filters look at every profile of an aircraft', () => {
  assert.deepEqual(keys({ propulsion: 'hybrid' }), ['es', 'el']);
  assert.deepEqual(keys({ propulsion: 'electric' }), ['liner', 'es', 'cargo']);
  assert.deepEqual(keys({ type: 'evtol', status: 'concept' }), []);
});
test('order: most first, missing values last, name as a plain list', () => {
  assert.deepEqual(keys({}), ['liner', 'es', 'el', 'cargo']);
  assert.deepEqual(keys({ sort: 'range' }), ['es', 'liner', 'el', 'cargo']);
  assert.deepEqual(keys({ sort: 'battery' }), ['liner', 'es', 'cargo', 'el']);
  assert.deepEqual(keys({ sort: 'name' }), ['cargo', 'el', 'es', 'liner']);
});
test('a card opens with the profile that leads, within the filter, never the empty flight', () => {
  const es = FLEET[1].profiles, el = FLEET[2].profiles;
  assert.equal(C.lead(es, {}).key, '30e');
  assert.equal(C.lead(es, { sort: 'range' }).key, '25h');
  assert.equal(C.lead(es, { sort: 'range', propulsion: 'electric' }).key, '30e');
  assert.equal(C.lead(es, { propulsion: 'hybrid' }).key, '30h');
  assert.equal(C.lead(el, { sort: 'range' }).key, 'full');
});
