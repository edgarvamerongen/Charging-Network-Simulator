/*
 * A small network app for node tests: the engine stack on the tracked European airports and the fixture aircraft, and `add()`
 * that puts a route in the network the way the planner does. /api/simulate is reckoned here with sim.py's formulas and
 * rounding, so no server is needed.
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import { loadStack } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), read = f => fs.readFileSync(path.join(REPO, f), 'utf8');
export const PLANES = Object.fromEntries(JSON.parse(read('tests/fixtures/planes.fixture.json')).map(p => [p.id, p]));
export const CH = Object.fromEntries(JSON.parse(read('chargers.json')).map(c => [c.id, c]));
const cells = line => [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map(m => m[1].replace(/^"|"$/g, '').replace(/""/g, '"'));
const [head, ...lines] = read('european_airports.csv').trim().split(/\r?\n/), cols = cells(head);
export const AIRPORTS = lines.map(l => { const c = cells(l), r = {}; cols.forEach((k, i) => { r[k] = c[i]; }); r.latitude_deg = +r.latitude_deg; r.longitude_deg = +r.longitude_deg; return r; }).filter(a => a.latitude_deg > 47 && a.latitude_deg < 56 && a.longitude_deg > -2 && a.longitude_deg < 14 && a.rwy_paved_m > 0);   // north-western Europe: enough to plan in, quick to search
export const BY = Object.fromEntries(AIRPORTS.map(a => [a.ident, a]));

/** One browser: its own storage, settings and scripts. */
export function app() {
  const S = loadStack(); S.localStorage.clear = () => ['cns_folder', 'cns_airport_cfg', 'cns_schedule', S.CNSSettings.KEY].forEach(k => S.localStorage.removeItem(k));
  Object.assign(S, { PLANES_BY_ID: PLANES, CHARGERS_BY_ID: CH, URLSearchParams, TextEncoder, TextDecoder, btoa, atob, location: { origin: '', pathname: '/', hash: '' } });
  for (const f of ['weather.js', 'charging.js', 'tariff.js', 'flight-entry.js', 'share.js', 'buildshare.js']) vm.runInContext(read('static/' + f), S);
  S.CNSScheduler.init({ chargers: CH }); return S;
}
/** The recompute's surroundings, as ui/network.js gives them. */
export const ctx = S => ({ allAirports: AIRPORTS, allowedTypes: ['small_airport', 'medium_airport', 'large_airport'], allowedIdents: new Set(), routingOptions: {},
  planeFor: t => ({ ...PLANES[t.planeId], battery_kwh: t.battery, range_km: t.range_km, speed_kmh: t.speed_kmh }),
  availableRangeKm: p => (S.CNSFlight.maxFlownLegKm(p) - S.CNSSettings.sidStarPaddingKm(p)) / S.CNSSettings.routingFactor(p) });
export const folder = S => S.CNSDemand.loadFolder();
export const recompute = S => S.CNSDemand.saveFolder(S.CNSRecompute.recomputeAll(folder(S), ctx(S)));

const pt = id => ({ ident: id, name: BY[id].name, lat: BY[id].latitude_deg, lon: BY[id].longitude_deg }), rnd = (v, n) => +v.toFixed(n);
function simulate(S, plane, ids, type) {   // sim.py: great circles in still air, energy linear, times in 2 (direct) or 3 decimals (per leg)
  const p = PLANES[plane], km = (a, b) => S.CNSRouting.haversineKm(pt(a), pt(b)), kwh = d => rnd((p.battery_kwh || 0) / p.range_km * d, 2), out = { trip_type: type, plane: p, charger: CH[p.default_charger_id || 'dc_320'] };
  if (type === 'training') return { ...out, leg_energy_kwh: rnd(Math.min(kwh(p.training_range_km), p.battery_kwh), 2), flight_time_h: rnd(p.training_range_km / p.speed_kmh, 2) };
  if (ids.length === 2) { const d = km(ids[0], ids[1]); return { ...out, leg_energy_kwh: kwh(d), flight_time_h: rnd(d * (type === 'retour' ? 2 : 1) / p.speed_kmh, 2) }; }
  const chain = type === 'retour' ? [...ids, ...ids.slice(0, -1).reverse()] : type === 'circular' ? [...ids, ids[0]] : ids;
  const legs = chain.slice(1).map((b, i) => ({ from: { name: BY[chain[i]].name }, to: { name: BY[b].name }, distance_km: rnd(km(chain[i], b), 2), flight_time_h: rnd(km(chain[i], b) / p.speed_kmh, 3), energy_kwh: kwh(km(chain[i], b)) }));
  let left = p.battery_kwh; const turn = type === 'retour' ? (chain.length - 1) / 2 : type === 'circular' ? chain.length - 2 : chain.length - 1;
  const charges = legs.map((l, i) => { left = Math.max(left, l.energy_kwh) - l.energy_kwh; const last = i === legs.length - 1, e = last ? p.battery_kwh - left : Math.max(0, legs[i + 1].energy_kwh - left); left += e;
    return { ...pt(chain[i + 1]), at_index: i + 1, role: last && type !== 'one-way' ? 'home' : i + 1 === turn ? 'dest' : 'stop', energy_kwh: rnd(e, 2) }; });
  return { ...out, multi_leg: true, legs, charges, stops: ids.slice(1, -1).map(pt), leg_energy_kwh: legs[0].energy_kwh, total_flight_time_h: rnd(legs.reduce((s, l) => s + l.flight_time_h, 0), 2) };
}
/** Plan and add one route: `ids` its airports in order, the last one the destination (none for training). */
export function add(S, id, plane, ids, type, n, extra) {
  const sim = simulate(S, plane, ids, type), e = S.CNSFlightEntry.fromSim(sim, { origin: pt(ids[0]), dest: pt(type === 'training' ? ids[0] : ids[ids.length - 1]), chargerId: sim.charger.id, freqN: n, freqUnit: 'day', id });
  if (e.stops) e.stops = e.stops.map(s => ({ ...s, _manual: true }));
  if (type === 'circular') e.namedDestIdent = e.destIdent;
  S.CNSDemand.saveFolder([...folder(S), Object.assign(e, extra)]); return e;
}
/** A waypoints route without a landing on the way: the turning points in `via`, times from the engine (ui/waypoints.js). */
export function addCustom(S, id, plane, from, to, via, n) {
  const p = PLANES[plane], loop = from === to, legVias = [via], prof = S.CNSFlight.simulateTrip(p, loop ? [pt(from)] : [pt(from), pt(to)], { tripType: loop ? 'circular' : 'one-way', legVias, getChargerKw: () => 320 });
  const h = l => (l.flightMin - l.marginMin) / 60, e = add(S, id, plane, [from, loop ? 'EHAM' : to], 'one-way', n), t = { tripType: loop ? 'circular' : 'one-way', custom: true, closed: loop, legVias, customPoints: via.map(q => ({ kind: 'wp', ...q })), flightTimeH: prof.legs.reduce((s, l) => s + h(l), 0) };
  if (loop) Object.assign(t, { multiLeg: true, stops: [], destIdent: from, destName: e.originName, destLat: e.originLat, destLon: e.originLon, legs: prof.legs.map(l => ({ from: { name: l.fromName }, to: { name: l.toName }, distance_km: l.distKm, flight_time_h: h(l), energy_kwh: l.energyKwh })), charges: prof.charges.map(c => ({ ident: c.ident, name: c.name, lat: c.lat, lon: c.lon, role: c.role, at_index: c.atIndex, energy_kwh: c.energyKwh })) });
  const F = folder(S); Object.assign(F[F.length - 1], t); S.CNSDemand.saveFolder(F);
}
/** Expected traffic at an airport (ui/visits.js makeTrip). */
export function addVisit(S, id, plane, ident, km, n, spread) {
  const p = PLANES[plane], c = CH[p.default_charger_id || 'dc_320'], a = pt(ident), t = { id, visit: true, tripType: 'training', trainingRangeKm: km, spread, fleetMode: 'separate' };
  ['origin', 'dest'].forEach(k => Object.assign(t, { [k + 'Ident']: a.ident, [k + 'Name']: a.name, [k + 'Lat']: a.lat, [k + 'Lon']: a.lon }));
  Object.assign(t, { planeId: p.id, planeName: p.name, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh, chargerId: c.id, chargerName: c.name, chargerPower: c.power_kw, freqN: n, freqUnit: 'day', multiLeg: false, stops: [] });
  S.CNSDemand.saveFolder([...folder(S), S.CNSRecompute.recomputeFlight(t, {})]);
}
