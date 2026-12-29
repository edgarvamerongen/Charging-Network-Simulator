/*
 * Networks as they were saved before a plan used the chargers on site (static/sites.js), and everything the app reckons
 * from them: the whole day per airport and the report payload. tests/goldens/old-networks.golden.json holds the numbers of the
 * last version without that rule; js_sites_network.test.mjs compares. Written once with
 *   node tests/old_networks.mjs --write      (on the commit before the rule)
 */
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import { app, add, addVisit, recompute } from './network_kit.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GOLDEN = path.join(REPO, 'tests', 'goldens', 'old-networks.golden.json');
/** The built-in scenarios (ui/network.js) by the fixture's aircraft; airfields without a paved runway are not in the kit. */
const HUB = [['EDDF', 'beta_plane', 3], ['EDDL', 'beta_plane', 3], ['EBBR', 'beta_plane', 2], ['EGKB', 'beta_plane', 2], ['LFPB', 'beta_plane', 2], ['EDDH', 'vaeridion', 2], ['EDDV', 'beta_plane', 2], ['EDDS', 'beta_plane', 2]];
const REGIONAL = [['EHLE', 'EDDF', 'beta_plane', 1, 'one-way'], ['EHAM', 'EDLS', 'beta_plane', 3, 'one-way'], ['EHRD', 'EBBR', 'beta_plane', 2, 'one-way'], ['EHGG', 'EDDH', 'beta_plane', 1, 'retour'], ['EHEH', 'EDDL', 'vaeridion', 2, 'one-way'], ['EHBK', 'EDDL', 'pipistrel_velis', 2, 'one-way'], ['EHAM', 'EHGG', 'beta_plane', 2, 'retour'], ['EDLS', 'EDDF', 'beta_plane', 1, 'one-way']];
export const NETWORKS = {
  hub: S => { HUB.forEach(([d, p, n], i) => add(S, 'h' + i, p, ['EHLE', d], 'retour', n)); S.CNSDemand.saveCfg({ EHLE: { chargers: ['dc_320', 'dc_320'] } }); },
  regional: S => REGIONAL.forEach(([o, d, p, n, t], i) => add(S, 'r' + i, p, [o, d], t, n)),
  training: S => { add(S, 't0', 'pipistrel_velis', ['EHTE'], 'training', 12); S.CNSDemand.saveCfg({ EHTE: { chargers: ['dc_22', 'dc_22', 'dc_22'] } }); },
  // Every airport role at an airport where NRG2FLY chargers stand today, planned with the aircraft's own charger.
  roles: S => { add(S, 'a', 'beta_plane', ['EDDF', 'EHLE'], 'one-way', 3); add(S, 'b', 'beta_plane', ['EHLE', 'EDDL'], 'retour', 2); add(S, 'c', 'pipistrel_velis', ['EHTE'], 'training', 4, { fleetMode: 'shared' });
    add(S, 'd', 'beta_plane', ['EHGG', 'EHTE', 'EDDK'], 'retour', 1); add(S, 'e', 'vaeridion', ['EHSE', 'EHLE', 'EHGG'], 'circular', 2); add(S, 'f', 'pipistrel_velis', ['EHLE', 'EHTE'], 'one-way', 5); add(S, 'g', 'beta_plane', ['EHKD', 'EHTW'], 'one-way', 1); },
  visits: S => { addVisit(S, 'v1', 'vaeridion', 'EHLE', 300, 1, 'even'); addVisit(S, 'v2', 'beta_plane', 'EHLE', 230, 3, 'even'); addVisit(S, 'v3', 'pipistrel_velis', 'EHLE', 40, 10, 'even'); addVisit(S, 'v4', 'beta_plane', 'EHTE', 230, 4, 'peaks'); addVisit(S, 'v5', 'pipistrel_velis', 'EHTE', 40, 8, 'auto'); },
  limited: S => { NETWORKS.roles(S); addVisit(S, 'v', 'pipistrel_velis', 'EHLE', 40, 12, 'peaks'); S.CNSDemand.saveCfg({ EHLE: { gridLimitKw: 250, targetDepartureSoc: 1 }, EHTE: { windows: [{ from: 600, to: 720, kw: 20, eur: 0.3 }] } }); },
};
const round = v => (typeof v === 'number' ? +v.toFixed(5) : Array.isArray(v) ? v.map(round) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])) : v);
const hash = v => crypto.createHash('sha256').update(JSON.stringify(round(v))).digest('hex').slice(0, 24);
/** What the app says about the network in `S`: a few figures per airport to read, and a hash of the whole day and report. */
export function snapshot(S) {
  if (!S.CNSReport) { S.CNSChargers = S.CNSChargers || { get: () => null }; vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'report.js'), 'utf8'), S); }
  const day = S.CNSScheduler.runGlobal(), aps = Object.keys(S.CNSDemand.computeAirports()).sort(), rep = S.CNSReport.buildPayload(null);
  delete rep.generatedAt; delete rep.chargers;   // the list of charger types: compared apart, it left types out
  return { day: hash(day.lanes.map(L => [L.trip.id, L.rotations.map(r => [r.takeoff, r.end, r.phases.map(p => [p.kind, p.ident, p.start, p.dur, p.power, p.energy, p.wait, p.bays || null])])])), report: hash(rep),
    airports: Object.fromEntries(aps.map(id => { const s = S.CNSScheduler.summary(id); return [id, round([s.peakKw, s.chargeMin, s.latestEnd])]; })) };
}
export const build = name => { const S = app(); NETWORKS[name](S); return S; };
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--write'))
  fs.writeFileSync(GOLDEN, JSON.stringify(Object.fromEntries(Object.keys(NETWORKS).flatMap(n => { const S = build(n), a = snapshot(S); recompute(S); return [[n, a], [n + ', reckoned again', snapshot(S)]]; })), null, 1) + '\n');
