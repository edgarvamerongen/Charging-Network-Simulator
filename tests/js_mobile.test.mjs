// tests/js_mobile.test.mjs — the phone page (static/mobile.js) on a stub page: pick two airports, simulate, read the result.
// Run: node --test tests/js_mobile.test.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import assert from 'node:assert/strict'; import { test } from 'node:test';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EHLE = { ident: 'EHLE', name: 'Lelystad', latitude_deg: 52.4603, longitude_deg: 5.5272, type: 'medium_airport' }, EHKD = { ident: 'EHKD', name: 'De Kooy', latitude_deg: 52.9234, longitude_deg: 4.7806, type: 'medium_airport' };

/** Simulate EHLE to EHKD as the page does; `answer` is what /api/simulate says. Returns the text of a result field.
    `on`: the chargers on site (assets), what they report (live), the catalogue (chargers) and the one picked in the form. */
async function result(trip, answer, on = {}) {
  const els = {}, any = () => new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : any(), apply: () => any() });   // the map: takes every call
  const el = id => els[id] || (els[id] = { id, value: '', textContent: '', innerHTML: '', dataset: {}, style: {}, on: {}, options: [], checked: false, classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
    addEventListener(k, f) { this.on[k] = f; }, focus() {}, blur() {}, querySelector: () => null, querySelectorAll: () => [], appendChild() {}, append() {}, setAttribute() {}, removeAttribute() {}, scrollTo() {}, getBoundingClientRect: () => ({ height: 100 }) });
  let boot; const document = { getElementById: el, addEventListener: (k, f) => { if (k === 'DOMContentLoaded') boot = f; }, querySelector: () => null, querySelectorAll: () => [], createElement: () => el('new'), body: el('body'), documentElement: el('html') };
  const plane = { id: 'p', name: 'Test aircraft', range_km: 500, speed_kmh: 250, battery_kwh: 225 }, window = { innerHeight: 800, addEventListener() {}, PLANES_BY_ID: { p: plane }, CHARGERS_BY_ID: on.chargers || {} };
  const sb = { window, document, navigator: {}, console, L: any(), setTimeout() {}, clearTimeout() {}, localStorage: { getItem: () => null, setItem() {} }, requestAnimationFrame() {},
    fetch: async url => ({ ok: true, json: async () => url === '/api/simulate' ? answer : url === '/api/airport-chargers' && on.assets ? on.assets : url === '/api/charger-status' ? on.live || {} : [EHLE, EHKD] }), AbortSignal, setInterval() {} };
  Object.assign(window, { document, localStorage: sb.localStorage, L: sb.L }); vm.createContext(sb);
  for (const f of ['state.js', 'units.js', 'sites.js', 'routing.js', 'mobile.js']) { vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), sb); for (const k of Object.keys(window)) if (/^CNS/.test(k)) sb[k] = window[k]; }
  await boot(); el('mPlane').value = 'p'; el('mTripType').value = trip; el('mFreqN').value = '1'; el('mCharger').value = on.picked || '';
  for (const [chip, name] of [['mOriginChip', EHLE.name], ['mDestChip', EHKD.name]]) { el(chip).on.click(); el('mPickerInput').value = name; el('mPickerInput').on.input(); el('mPickerList').on.mousedown({ target: { closest: () => ({ dataset: { i: '0' } }) } }); }
  await el('mSimulateBtn').on.click(); assert.equal(el('mError').textContent, ''); return Object.assign(id => el(id).textContent, { html: id => el(id).innerHTML });
}
const answer = legs => ({ success: true, trip_type: legs === 2 ? 'retour' : 'one-way', legs, leg_distance_km: 71.98, total_distance_km: 71.98 * legs, leg_energy_kwh: 30, flight_time_h: .29 * legs, charge_time_min: 5, origin: {}, destination: {}, plane: {}, charger: {} });

test('the flight time of a round trip is the one the server gives: it covers both legs', async () => {
  const back = await result('retour', answer(2)), out = await result('one-way', answer(1));
  assert.equal(back('mResTrip'), 'Round trip'); assert.equal(back('mResFlight'), '35 min'); assert.equal(back('mResTotal'), '144 km (2 legs)');
  assert.equal(back('mResEnergy'), 60);      // the energy is per leg, so that one is doubled
  assert.equal(out('mResFlight'), '18 min'); assert.equal(out('mResEnergy'), 30);
});

test('the charge time follows the charger at each airport: on site with its live power, else the aircraft\'s own, or the one picked', async () => {
  const chargers = { dc_320: { id: 'dc_320', name: 'Beta Cube 320 kW', power_kw: 320 } }, plane = { id: 'p' }, assets = { EHKD: { icao: 'EHKD', plugs: [{ label: 'A', connector: 'CCS2', power_kw: 22 }], live: { locations: [{ use: 'aircraft', chargers: { 1: { label: 'A' } } }] } } };
  const one = { ...answer(1), plane, charger: chargers.dc_320, recharge_energy_kwh: 60 }, two = () => ({ ...answer(1), plane, charger: chargers.dc_320, multi_leg: true, legs: [], charges: [{ ident: 'EDDF', name: 'Frankfurt', at_index: 1, energy_kwh: 32 }, { ident: 'EHKD', name: 'De Kooy', at_index: 2, energy_kwh: 44 }] });
  const at = async on => { const r = await result('one-way', { ...one }, { chargers, ...on }); return [r('mResCharger'), r('mResCharge')]; };
  assert.deepEqual(await at({ assets }), ['On site CCS2 22 kW', '2h 44min']); assert.deepEqual(await at({ assets, live: { airports: { EHKD: { chargers: [{ label: 'A', use: 'aircraft', powerKw: 59.6, connector: 'CCS2' }] } } } }), ['On site CCS2 60 kW', '60 min']);
  assert.deepEqual(await at({}), ['Beta Cube 320 kW, assumed', '12 min']); assert.deepEqual(await at({ assets, picked: 'dc_320' }), ['Beta Cube 320 kW, your choice', '12 min']);
  const r = await result('one-way', two(), { chargers, assets }); assert.deepEqual([r('mResCharger'), r('mResCharge')], ['per airport, see below', '2h 6min']);
});
test('a direct round trip charges at both ends: the charge at home is in the time and has its own card', async () => {
  const chargers = { dc_320: { id: 'dc_320', name: 'Beta Cube 320 kW', power_kw: 320 } }, plane = { id: 'p', battery_kwh: 225 }, assets = { EHLE: { icao: 'EHLE', plugs: [{ label: 'A', connector: 'CCS2', power_kw: 22 }] } };
  const go = async (leg, deficit, on) => { const r = await result('retour', { ...answer(2), plane, charger: chargers.dc_320, leg_energy_kwh: leg, recharge_energy_kwh: deficit }, { chargers, assets, ...on }), cards = r.html('mStopCards').split('<div class="m-stop-card">').slice(1).map(c => c.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()); return [r('mResCharger'), r('mResCharge'), cards]; };
  assert.deepEqual(await go(150, 75), ['per airport, see below', '10h 28min', ['De Kooy EHKD Charger Beta Cube 320 kW, assumed Dwell 15 min Arrival SoC 33%', 'Lelystad EHLE Charger On site CCS2 22 kW Dwell 10h 14min Arrival SoC 0%']]);
  assert.deepEqual(await go(30, 0), ['On site CCS2 22 kW', '2h 44min', ['De Kooy EHKD Charger Beta Cube 320 kW, assumed Dwell 0 min Arrival SoC 87%', 'Lelystad EHLE Charger On site CCS2 22 kW Dwell 2h 44min Arrival SoC 73%']], 'the battery covers both legs: nothing to charge there');
  assert.deepEqual((await go(150, 75, { picked: 'dc_320' })).slice(0, 2), ['Beta Cube 320 kW, your choice', '57 min']);
});
