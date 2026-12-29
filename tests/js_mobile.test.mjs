// tests/js_mobile.test.mjs — the phone page (static/mobile.js) on a stub page: pick two airports, simulate, read the result.
// Run: node --test tests/js_mobile.test.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import assert from 'node:assert/strict'; import { test } from 'node:test';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EHLE = { ident: 'EHLE', name: 'Lelystad', latitude_deg: 52.4603, longitude_deg: 5.5272, type: 'medium_airport' }, EHKD = { ident: 'EHKD', name: 'De Kooy', latitude_deg: 52.9234, longitude_deg: 4.7806, type: 'medium_airport' };

/** Simulate EHLE to EHKD as the page does; `answer` is what /api/simulate says. Returns the text of a result field. */
async function result(trip, answer) {
  const els = {}, any = () => new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : any(), apply: () => any() });   // the map: takes every call
  const el = id => els[id] || (els[id] = { id, value: '', textContent: '', innerHTML: '', dataset: {}, style: {}, on: {}, options: [], checked: false, classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
    addEventListener(k, f) { this.on[k] = f; }, focus() {}, blur() {}, querySelector: () => null, querySelectorAll: () => [], appendChild() {}, append() {}, setAttribute() {}, removeAttribute() {}, scrollTo() {}, getBoundingClientRect: () => ({ height: 100 }) });
  let boot; const document = { getElementById: el, addEventListener: (k, f) => { if (k === 'DOMContentLoaded') boot = f; }, querySelector: () => null, querySelectorAll: () => [], createElement: () => el('new'), body: el('body'), documentElement: el('html') };
  const plane = { id: 'p', name: 'Test aircraft', range_km: 500, speed_kmh: 250, battery_kwh: 225 }, window = { innerHeight: 800, addEventListener() {}, PLANES_BY_ID: { p: plane }, CHARGERS_BY_ID: {} };
  const sb = { window, document, navigator: {}, console, L: any(), setTimeout() {}, clearTimeout() {}, localStorage: { getItem: () => null, setItem() {} }, requestAnimationFrame() {},
    fetch: async url => ({ ok: true, json: async () => url === '/api/simulate' ? answer : [EHLE, EHKD] }) };
  Object.assign(window, { document, localStorage: sb.localStorage, L: sb.L }); vm.createContext(sb);
  for (const f of ['state.js', 'units.js', 'routing.js', 'mobile.js']) { vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), sb); for (const k of Object.keys(window)) if (/^CNS/.test(k)) sb[k] = window[k]; }
  await boot(); el('mPlane').value = 'p'; el('mTripType').value = trip; el('mFreqN').value = '1';
  for (const [chip, name] of [['mOriginChip', EHLE.name], ['mDestChip', EHKD.name]]) { el(chip).on.click(); el('mPickerInput').value = name; el('mPickerInput').on.input(); el('mPickerList').on.mousedown({ target: { closest: () => ({ dataset: { i: '0' } }) } }); }
  await el('mSimulateBtn').on.click(); assert.equal(el('mError').textContent, ''); return id => el(id).textContent;
}
const answer = legs => ({ success: true, trip_type: legs === 2 ? 'retour' : 'one-way', legs, leg_distance_km: 71.98, total_distance_km: 71.98 * legs, leg_energy_kwh: 30, flight_time_h: .29 * legs, charge_time_min: 5, origin: {}, destination: {}, plane: {}, charger: {} });

test('the flight time of a round trip is the one the server gives: it covers both legs', async () => {
  const back = await result('retour', answer(2)), out = await result('one-way', answer(1));
  assert.equal(back('mResTrip'), 'Round trip'); assert.equal(back('mResFlight'), '35 min'); assert.equal(back('mResTotal'), '144 km (2 legs)');
  assert.equal(back('mResEnergy'), 60);      // the energy is per leg, so that one is doubled
  assert.equal(out('mResFlight'), '18 min'); assert.equal(out('mResEnergy'), 30);
});
