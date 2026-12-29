// tests/js_navexport.test.mjs — static/ui/navexport.js on the real static/navfiles.js: which route goes out per trip
// type, the reason when there is none, and the name and toast of each download.
// Run: node --test tests/js_navexport.test.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import assert from 'node:assert/strict'; import { test } from 'node:test';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ap = (ident, lat, lon) => ({ ident, name: ident + ' field', latitude_deg: lat, longitude_deg: lon, type: 'medium_airport' });
const A = ap('EHLE', 52.46, 5.53), M = ap('EDLN', 51.23, 6.5), B = ap('EDDF', 50.03, 8.56), W = { ident: 'WP1', name: 'WP1', latitude_deg: 51.9, longitude_deg: 5, type: 'waypoint' };
const ASSETS = { EHLE: { icao: 'EHLE', name: 'Lelystad', plugs: [{ connector: 'CCS2', power_kw: 22 }] } };

function load(S, chain, opts = {}) {
  const out = { toasts: [], files: [] };
  const window = { CNSUI: { $: () => null, toast: t => out.toasts.push(t), chain: () => chain, assets: () => opts.assets || ASSETS, byId: () => opts.byId || { EHLE: A }, plan: { missingReason: () => opts.need || '' },
    waypoints: { profile: () => ({ legs: [{ overRange: !!opts.over }] }) }, S: Object.assign({ trip: 'one-way', origin: A, dest: B, planned: { error: null } }, S) } };
  const sb = { window, Blob: function (parts, o) { this.text = parts.join(''); this.type = o.type; }, CNSUnits: { downloadBlob: (b, name) => out.files.push({ name, text: b.text, type: b.type }) } };
  vm.createContext(sb); for (const f of ['sites.js', 'navfiles.js', 'ui/navexport.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), sb);
  return { X: window.CNSUI.navexport, out };
}
const flown = X => [...X.planned().route.points.map(p => p.ident)];

test('each trip type goes out as it is flown', () => {
  assert.deepEqual(flown(load({}, [A, M, B]).X), ['EHLE', 'EDLN', 'EDDF']);
  assert.deepEqual(flown(load({ trip: 'retour' }, [A, M, B]).X), ['EHLE', 'EDLN', 'EDDF', 'EDLN', 'EHLE']);
  assert.deepEqual(flown(load({ trip: 'circular' }, [A, M, B, A]).X), ['EHLE', 'EDLN', 'EDDF', 'EHLE']);
  assert.deepEqual(flown(load({ trip: 'waypoints' }, [A, W, B, A]).X), ['EHLE', 'WP1', 'EDDF', 'EHLE']);
});

test('the route knows which stops have an NRG2FLY charger, are being built or have none', () => {
  const KD = ap('EHKD', 52.92, 4.78), GSE = { icao: 'EDLN', name: 'Vehicles only', plugs: [{ label: 'G', connector: 'CCS2', power_kw: 22 }], live: { locations: [{ use: 'ground', chargers: { g: { label: 'G' } } }] } };
  const { X, out } = load({}, [B, A, KD, M, B], { assets: Object.assign({ EHKD: { icao: 'EHKD', name: 'Den Helder', status: 'construction', plugs: [] }, EDLN: GSE }, ASSETS), byId: { EHLE: A, EHKD: KD, EDLN: M } });
  X.run('gpx'); assert.match(out.files[0].text, /Planned charging stops: EHLE \(NRG2FLY charger listed\), EHKD \(charger under construction\), EDLN \(no charger known here\)\. /);
});

test('the menu line names every point of a short route, the ends and the far point of a long one', () => {
  const line = (S, c) => { const { X } = load(S, c); return X.routeLine(X.planned().route); };
  assert.equal(line({}, [A, M, B]), 'EHLE → EDLN → EDDF'); assert.equal(line({ trip: 'retour' }, [A, M, B]), 'EHLE → EDLN → EDDF → EDLN → EHLE');
  assert.equal(line({ trip: 'retour' }, [A, M, ap('EDFE', 49.96, 8.64), B]), 'EHLE → EDDF → EHLE · 7 points');
});

test('no route: the menu and the toast say what to change', () => {
  const why = (S, c, o) => { const { X, out } = load(S, c, o); assert.equal(X.run('gpx'), true); assert.equal(X.run('fpl'), true); assert.equal(out.files.length, 0); assert.equal(X.planned().why, out.toasts[0]); assert.equal(out.toasts[0], out.toasts[1]); return out.toasts[0]; };
  assert.equal(why({}, [], { need: 'Set a departure and destination' }), 'Set a departure and destination first.');
  assert.equal(why({ trip: 'training' }, [A]), 'Training circuits have no route to export.');
  assert.equal(why({ planned: { error: '1 leg exceeds' } }, [A, B]), 'This aircraft cannot fly the route yet. Fix it in Plan first.');
  assert.equal(why({ trip: 'waypoints' }, [A, W, A], { over: true }), 'This aircraft cannot fly the route yet. Fix it in Plan first.');
  assert.equal(why({ dest: A }, [A, A]), 'Departure and destination are the same airport.');
});

test('downloads: file names, types and the toast; the PDF and the workbook are not ours', () => {
  const { X, out } = load({}, [A, M, B]); ['gpx', 'fpl', 'chargers-gpx', 'chargers-kml'].forEach(k => assert.equal(X.run(k), true)); assert.equal(X.run('pdf'), false); assert.equal(X.run('xlsx'), false);
  assert.deepEqual(out.files.map(f => f.name), ['EHLE-EDDF.gpx', 'EHLE-EDDF.fpl', 'nrg2fly-chargers.gpx', 'nrg2fly-chargers.kml']);
  assert.deepEqual(out.toasts, out.files.map(f => f.name + ' downloaded. Not for navigation.'));
  assert.ok(out.files.every(f => f.text.startsWith('<?xml') && f.text.includes('Not for navigation') && f.text.includes(String(new Date().getUTCFullYear()))));
  assert.equal(X.actions().length, 4);
});

test('without charging airports the charger items say so', () => {
  const { X, out } = load({}, [A, B], { assets: {} }); X.run('chargers-kml'); assert.deepEqual(out.files, []); assert.match(out.toasts[0], /did not load/);
});
