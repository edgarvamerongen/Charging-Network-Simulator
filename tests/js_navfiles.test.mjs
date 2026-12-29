/*
 * CNSNavFiles: the files a flight planning app opens (GPX and Garmin FPL routes, GPX and KML charging airports).
 * Pins the order of elements each schema asks for, the identifier rules, the points as flown, and that names with
 * accents, quotes and ampersands come out as the same text on the other side.
 * Run:  node --test tests/js_navfiles.test.mjs
 */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import vm from 'node:vm';
import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict'; import { test } from 'node:test';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const box = { window: {} }; vm.createContext(box);
for (const f of ['sites.js', 'navfiles.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), box);
const N = box.window.CNSNavFiles;
const plain = v => JSON.parse(JSON.stringify(v));   // out of the vm's realm, so deepEqual compares values

// ---- a small XML reader: throws on anything that is not well-formed, returns { name, attrs, text, kids } ----
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = s => { if (/&(?!(amp|lt|gt|quot|apos);)/.test(s) || /</.test(s)) throw new Error('bad text: ' + s); return s.replace(/&(\w+);/g, (m, k) => ENT[k]); };
function parse(xml) {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(xml)) throw new Error('a character XML 1.0 forbids');
  const head = /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/.exec(xml); if (!head) throw new Error('no XML declaration');
  const root = { name: '', kids: [], text: '' }, stack = [root], re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)/y; re.lastIndex = head[0].length;
  while (re.lastIndex < xml.length) { const at = re.lastIndex, m = re.exec(xml), top = stack[stack.length - 1]; if (!m) throw new Error('not XML at ' + xml.slice(at, at + 60));
    if (m[5] != null) { top.text += unesc(m[5]); continue; }
    if (m[1]) { if (top.name !== m[2]) throw new Error(`</${m[2]}> closes <${top.name}>`); stack.pop(); continue; }
    const attrs = {}; for (const a of m[3].matchAll(/([\w:.-]+)="([^"]*)"/g)) { if (a[1] in attrs) throw new Error('attribute twice: ' + a[1]); attrs[a[1]] = unesc(a[2]); }
    const el = { name: m[2], attrs, kids: [], text: '' }; top.kids.push(el); if (!m[4]) stack.push(el); }
  if (stack.length !== 1 || root.kids.length !== 1 || root.text.trim()) throw new Error('not one closed root element');
  return root.kids[0];
}
const kids = (el, name) => el.kids.filter(k => k.name === name), kid = (el, name) => kids(el, name)[0], txt = (el, name) => (kid(el, name) || { text: null }).text;
const names = el => el.kids.map(k => k.name);
/** The children of `el` follow `order`, each allowed but none out of place. */
const inOrder = (el, order) => { const at = names(el).map(n => order.indexOf(n)); assert.ok(at.every(i => i >= 0), `${el.name}: ${names(el)}`); assert.deepEqual(at, at.slice().sort((a, b) => a - b), `${el.name}: ${names(el)}`); };
const WPT = ['ele', 'time', 'magvar', 'geoidheight', 'name', 'cmt', 'desc', 'src', 'link', 'sym', 'type'];   // gpx.xsd wptType
const RTE = ['name', 'cmt', 'desc', 'src', 'link', 'number', 'type', 'extensions', 'rtept'];                  // gpx.xsd rteType

const NOTE = 'Planning aid from the Charging Network Simulator. Not for navigation: check airspace, weather, NOTAMs and charger availability yourself.';
const ap = (ident, name, lat, lon, type) => ({ ident, name, latitude_deg: lat, longitude_deg: lon, type: type || 'medium_airport' });
const wp = (i, lat, lon) => ({ ident: 'WP' + i, name: 'WP' + i, latitude_deg: lat, longitude_deg: lon, type: 'waypoint' });
const EHLE = ap('EHLE', 'Lelystad Airport', 52.460278, 5.527222), EDLN = ap('EDLN', 'Mönchengladbach Airport', 51.230278, 6.504444), EDDF = ap('EDDF', 'Frankfurt Main Airport', 50.0302, 8.55885, 'large_airport');
const gpxPts = r => kids(kid(parse(N.gpx(r)), 'rte'), 'rtept'), rtNames = r => gpxPts(r).map(p => txt(p, 'name'));
const fplOf = r => { const doc = parse(N.fpl(r)), table = kids(kid(doc, 'waypoint-table'), 'waypoint').map(w => ({ id: txt(w, 'identifier'), type: txt(w, 'type'), cc: txt(w, 'country-code'), lat: txt(w, 'lat'), lon: txt(w, 'lon'), comment: txt(w, 'comment') })), route = kid(doc, 'route');
  return { doc, table, name: txt(route, 'route-name'), points: kids(route, 'route-point').map(p => ({ id: txt(p, 'waypoint-identifier'), type: txt(p, 'waypoint-type'), cc: txt(p, 'waypoint-country-code') })) }; };

test('GPX: a one-way route with an automatic stop, elements in the order of the schema', () => {
  const r = N.route([EHLE, EDLN, EDDF], { created: '2027-01-02T03:04:05.678Z' }), doc = parse(N.gpx(r));
  assert.equal(doc.name, 'gpx'); assert.equal(doc.attrs.version, '1.1'); assert.equal(doc.attrs.xmlns, 'http://www.topografix.com/GPX/1/1'); assert.ok(doc.attrs.creator);
  assert.deepEqual(names(doc), ['metadata', 'rte']);
  const meta = kid(doc, 'metadata'); inOrder(meta, ['name', 'desc', 'author', 'copyright', 'link', 'time']); assert.equal(txt(meta, 'time'), '2027-01-02T03:04:05Z');
  assert.ok(txt(meta, 'desc').includes(NOTE));
  const rte = kid(doc, 'rte'); inOrder(rte, RTE); assert.equal(txt(rte, 'name'), 'EHLE-EDDF'); assert.ok(txt(rte, 'desc').startsWith('Planned charging stop: EDLN (no charger known here). ')); assert.ok(txt(rte, 'desc').includes(NOTE));
  const pts = kids(rte, 'rtept'); pts.forEach(p => inOrder(p, WPT));
  assert.deepEqual(pts.map(p => txt(p, 'name')), ['EHLE', 'EDLN', 'EDDF']);
  assert.deepEqual(pts.map(p => txt(p, 'desc')), ['Lelystad Airport', 'Mönchengladbach Airport, planned charging stop, no charger known here', 'Frankfurt Main Airport']);
  assert.deepEqual([pts[0].attrs.lat, pts[0].attrs.lon], ['52.460278', '5.527222']);
});

test('without a creation time the files have none, and stay the same', () => {
  const r = N.route([EHLE, EDDF]);
  assert.equal(kid(kid(parse(N.gpx(r)), 'metadata'), 'time'), undefined); assert.equal(kid(parse(N.fpl(r)), 'created'), undefined);
  assert.equal(N.gpx(r), N.gpx(r));
});

test('FPL: waypoint table, then the route, in the order of the Garmin schema', () => {
  const f = fplOf(N.route([EHLE, EDLN, EDDF], { created: '2027-01-02T03:04:05Z' }));
  assert.equal(f.doc.name, 'flight-plan'); assert.equal(f.doc.attrs.xmlns, 'http://www8.garmin.com/xmlschemas/FlightPlan/v1');
  inOrder(f.doc, ['file-description', 'author', 'link', 'created', 'waypoint-table', 'route']); assert.equal(txt(f.doc, 'created'), '2027-01-02T03:04:05Z');
  assert.ok(txt(f.doc, 'file-description').includes(NOTE));
  kids(kid(f.doc, 'waypoint-table'), 'waypoint').forEach(w => assert.deepEqual(names(w).slice(0, 6), ['identifier', 'type', 'country-code', 'lat', 'lon', 'comment']));
  inOrder(kid(f.doc, 'route'), ['route-name', 'route-description', 'flight-plan-index', 'route-point']); assert.equal(txt(kid(f.doc, 'route'), 'flight-plan-index'), '1');
  assert.equal(f.name, 'EHLE/EDDF');
  assert.deepEqual(f.table.map(w => [w.id, w.type]), [['EHLE', 'AIRPORT'], ['EDLN', 'AIRPORT'], ['EDDF', 'AIRPORT']]);
  assert.deepEqual(f.points.map(p => p.id), ['EHLE', 'EDLN', 'EDDF']);
  assert.equal(f.table[1].comment, 'MONCHENGLADBACH AIRPORT');
});

test('a return route is written as flown; the FPL table names every airport once', () => {
  const r = N.route([EHLE, EDLN, EDDF], { back: true });
  assert.equal(N.stem(r), 'EHLE-EDDF-EHLE');
  assert.deepEqual(rtNames(r), ['EHLE', 'EDLN', 'EDDF', 'EDLN', 'EHLE']);
  const f = fplOf(r); assert.equal(f.name, 'EHLE/EDDF/EHLE');
  assert.deepEqual(f.table.map(w => w.id), ['EHLE', 'EDLN', 'EDDF']); assert.deepEqual(f.points.map(p => p.id), ['EHLE', 'EDLN', 'EDDF', 'EDLN', 'EHLE']);
  assert.ok(txt(kid(parse(N.gpx(r)), 'rte'), 'desc').includes('Planned charging stops: EDLN (no charger known here), EDDF (no charger known here). '));   // each named once
});

test('a stop says what is known about its charger: a cockpit app must not read a planned stop as a charger', () => {
  const EHKD = ap('EHKD', 'De Kooy', 52.923401, 4.78062), EHTE = ap('EHTE', 'Teuge Airport', 52.244701, 6.04667), known = { EHTE: 'listed', EHKD: 'construction' };
  const r = N.route([EHLE, EHTE, EHKD, EDLN, EDDF], { charger: id => known[id] || '' }), desc = gpxPts(r).map(p => txt(p, 'desc'));
  assert.deepEqual(desc, ['Lelystad Airport', 'Teuge Airport, planned charging stop, NRG2FLY charger listed', 'De Kooy, planned charging stop, charger under construction', 'Mönchengladbach Airport, planned charging stop, no charger known here', 'Frankfurt Main Airport']);
  const all = 'Planned charging stops: EHTE (NRG2FLY charger listed), EHKD (charger under construction), EDLN (no charger known here). ' + NOTE, f = fplOf(r);
  assert.equal(txt(kid(parse(N.gpx(r)), 'rte'), 'desc'), all); assert.equal(txt(f.doc, 'file-description'), all); assert.equal(txt(kid(f.doc, 'route'), 'route-description'), all);
});

test('a circular route closes at the departure and is named after its far point', () => {
  const r = N.route([EHLE, EDLN, EDDF, EHLE], { via: 'EDDF' });
  assert.equal(N.stem(r), 'EHLE-EDDF-EHLE'); assert.deepEqual(rtNames(r), ['EHLE', 'EDLN', 'EDDF', 'EHLE']);
});

test('a waypoints route keeps its turning points in order, as user waypoints', () => {
  const r = N.route([EHLE, wp(1, 52.9, 4.7), wp(2, 53.4, 5.1), EDLN, wp(3, 51.9, 6), EHLE]);
  assert.equal(N.stem(r), 'EHLE-EDLN-EHLE');   // one landing on the way: it names the route
  assert.deepEqual(rtNames(r), ['EHLE', 'WP1', 'WP2', 'EDLN', 'WP3', 'EHLE']);
  assert.deepEqual(gpxPts(r).map(p => txt(p, 'type')), ['Airport', 'Turning point', 'Turning point', 'Airport', 'Turning point', 'Airport']);
  const f = fplOf(r); assert.deepEqual(f.points.map(p => p.type), ['AIRPORT', 'USER WAYPOINT', 'USER WAYPOINT', 'AIRPORT', 'USER WAYPOINT', 'AIRPORT']);
  assert.equal(f.table.length, 5); assert.ok(f.table.every(w => w.cc === ''));   // the schema: empty for user waypoints
  const loop = N.route([EHLE, wp(1, 52.9, 4.7), wp(2, 53.4, 5.1), EHLE]); assert.equal(N.stem(loop), 'EHLE-EHLE'); assert.equal(fplOf(loop).name, 'EHLE/EHLE');
  assert.ok(!/charging stop/i.test(N.gpx(loop)));
});

test('the same point twice in a row is written once', () => {
  const r = N.route([EHLE, EHLE, wp(1, 52.9, 4.7), wp(2, 52.9, 4.7), EDDF, EDDF]);
  assert.deepEqual(rtNames(r), ['EHLE', 'WP1', 'EDDF']); assert.deepEqual(fplOf(r).points.map(p => p.id), ['EHLE', 'WP1', 'EDDF']);
  assert.equal(N.route([EHLE, EHLE]).points.length, 1); assert.throws(() => N.gpx(N.route([EHLE, EHLE])), /two different points/); assert.throws(() => N.fpl(N.route([])), /two different points/);
});

test('FPL identifiers: capitals and digits, 12 at most, unique; an airfield without an ICAO code is a user waypoint', () => {
  const strip = ap('AT-0009', 'Ameis Airstrip', 48.657837, 16.540234, 'small_airport'), other = ap('AT0009', 'Another & field', 48.7, 16.6), long = ap('a very long identifier', 'x', 48.8, 16.7), odd = ap('ÇŒ-ø', 'Søndre Strømfjord', 48.9, 16.8), none = ap('--', '', 49, 16.9);
  const r = N.route([strip, other, long, odd, none, ap('00N', "O'Neil \"North\"", 39.5, -75.1), EHLE]), f = fplOf(r);
  assert.deepEqual(f.table.map(w => [w.id, w.type]), [['AT0009', 'USER WAYPOINT'], ['AT00092', 'USER WAYPOINT'], ['AVERYLONGIDE', 'USER WAYPOINT'], ['COEO', 'USER WAYPOINT'], ['POINT', 'USER WAYPOINT'], ['00N', 'AIRPORT'], ['EHLE', 'AIRPORT']]);
  for (const w of f.table) { assert.match(w.id, /^[A-Z0-9]{1,12}$/); assert.match(w.comment, /^([A-Z0-9 /]{1,25})?$/); assert.ok(w.comment === w.comment.trim()); }
  assert.match(f.name, /^[A-Z0-9 /]{1,25}$/);
  assert.equal(new Set(f.table.map(w => w.id)).size, f.table.length); f.points.forEach(p => assert.ok(f.table.some(w => w.id === p.id && w.type === p.type && w.cc === p.cc)));
  assert.equal(f.table[3].comment, 'SONDRE STROMFJORD'); assert.equal(f.table[5].comment, 'O NEIL NORTH');
  assert.equal(rtNames(r)[0], 'Ameis Airstrip');   // a made-up database code says nothing in the other app: the field's name does
  assert.equal(N.stem(N.route([strip, EHLE])), 'AT-0009-EHLE');
});

test('a long name ends within the limits of the format', () => {
  const f = fplOf(N.route([ap('EHLE', 'Aéroport de Très Longue Dénomination Internationale', 52, 5), EDDF]));
  assert.equal(f.table[0].comment, 'AEROPORT DE TRES LONGUE D');
  assert.equal(fplOf(N.route([ap('AVERYLONGIDENT', 'a', 1, 1), ap('BVERYLONGIDENT', 'b', 2, 2), ap('AVERYLONGIDENT', 'a', 1, 1)])).name.length <= 25, true);
});

test('names with ampersands, quotes, accents and forbidden characters arrive as the same text', () => {
  const nasty = 'Zürich & <Søn> "A" \'b\' ]]> 機場', r = N.route([ap('EHLE', nasty + '\u0007\u0000 \n two', 52, 5), ap('EDDF', 'half \ud800 pair\udc00\udc00', 50, 8)]);
  const d = gpxPts(r).map(p => txt(p, 'desc')); assert.equal(d[0], nasty + ' two'); assert.equal(d[1], 'half \ufffd pair\ufffd\ufffd');
  parse(N.fpl(r)); assert.ok(!/undefined|NaN|null/.test(N.gpx(r) + N.fpl(r)));
  const bytes = Buffer.from(N.gpx(r), 'utf8'); assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(bytes), N.gpx(r));
});

test('coordinates: six decimals, a point, south and west negative, longitudes inside -180 to 180', () => {
  const r = N.route([ap('SBGR', 'Guarulhos', -23.4356, -46.4731), ap('NFFR', 'Rabi', -16.533, 179.9757), ap('NFNA', 'Crossed', -18, 181.25), ap('NZAA', 'Edge', 0, 180), ap('YSSY', 'Rounds up', -1e-9, 179.99999996), ap('EGLL', 'Wrapped', 51.4706, -360.461941)]);
  const pts = gpxPts(r).map(p => [p.attrs.lat, p.attrs.lon]);
  assert.deepEqual(pts, [['-23.435600', '-46.473100'], ['-16.533000', '179.975700'], ['-18.000000', '-178.750000'], ['0.000000', '-180.000000'], ['51.470600', '-0.461941']]);   // the two on the edge are one point
  fplOf(r).table.forEach(w => { assert.match(w.lat, /^-?\d+\.\d{6}$/); assert.match(w.lon, /^-?\d+\.\d{6}$/); assert.ok(+w.lon >= -180 && +w.lon < 180); });
});

test('a point without coordinates is an error, not a file with a hole', () => {
  assert.throws(() => N.route([EHLE, { ident: 'XXXX', name: 'x' }]), /XXXX/);
  assert.throws(() => N.route([EHLE, ap('XXXX', 'x', 95, 5)]), /XXXX/);
});

test('FPL holds up to 300 route points and says so', () => {
  const many = n => N.route([EHLE, ...Array.from({ length: n - 1 }, (_, i) => wp(i + 1, 50 + i / 100, 5))]);
  assert.equal(fplOf(many(300)).points.length, 300); assert.throws(() => N.fpl(many(301)), /300 points/); assert.equal(gpxPts(many(301)).length, 301);
});

// ---- charging airports ----
const ASSETS = {
  EHTE: { name: 'Teuge', icao: 'EHTE', plugs: [{ connector: 'CCS2', power_kw: 44, label: 'A' }, { connector: 'GB/T', power_kw: 22 }, { connector: 'CCS2', power_kw: 44 }] },
  EHKD: { name: 'Den Helder & "De Kooy"', icao: 'EHKD', status: 'construction', plugs: [{ connector: 'GB/T', power_kw: 22 }] },
  ZZZZ: { name: 'Not on the map', icao: 'ZZZZ', plugs: [] }, EHAA: { name: 'Élan', icao: 'EHAA' },
};
const BY = { EHTE: ap('EHTE', 'Teuge Airport', 52.244701, 6.04667), EHKD: ap('EHKD', 'De Kooy', 52.923401, 4.78062), EHAA: ap('EHAA', 'Élan', -1.5, -2.25) };
const SITES = N.sites(ASSETS, BY);

test('sites: the airports on the map, with the plugs grouped', () => {
  assert.deepEqual(plain(SITES.map(s => s.ident)), ['EHAA', 'EHKD', 'EHTE']);   // an unknown airport has no place on a map
  assert.deepEqual(plain(N.sites(null, BY)), []); assert.deepEqual(plain(N.sites(ASSETS, {})), []);
});

test('a plug that serves airport vehicles or cars is not in the files', () => {
  const plug = (label, connector) => ({ label, connector, power_kw: 22 }), site = live => N.sites({ EHTE: { icao: 'EHTE', name: 'Teuge', plugs: [plug('A', 'CCS2'), plug('B', 'CCS2'), plug('C', 'GB/T'), { connector: 'CCS2', power_kw: 44 }], live } }, BY)[0].plugs.map(p => p.label);
  assert.deepEqual(plain(site()), ['A', 'B', 'C', null]);
  assert.deepEqual(plain(site({ locations: [{ use: 'aircraft', chargers: { 1: { label: 'A' }, 2: { label: 'B', use: 'ground' }, 3: { use: 'car' } } }] })), ['A', 'C', null]);      // no live entry: it stays
  assert.deepEqual(plain(site({ locations: [{ use: 'car', chargers: { 1: { label: 'A', use: 'aircraft' }, 2: { label: 'B' } } }, { chargers: { 3: { label: 'C' } } }, {}] })), ['A', null]);      // the location's use, or not known
});

test('charging airports as GPX waypoints', () => {
  const doc = parse(N.chargersGpx(SITES, { created: '2027-01-02T03:04:05Z' })); assert.deepEqual(names(doc), ['metadata', 'wpt', 'wpt', 'wpt']);
  assert.equal(txt(kid(doc, 'metadata'), 'desc'), `NRG2FLY charging airports as listed on 2027-01-02. ${NOTE}`);
  const w = kids(doc, 'wpt'); w.forEach(x => inOrder(x, WPT));
  assert.deepEqual(w.map(x => txt(x, 'name')), ['NRG2FLY EHAA', 'NRG2FLY EHKD', 'NRG2FLY EHTE']); assert.deepEqual([w[2].attrs.lat, w[2].attrs.lon], ['52.244701', '6.046670']);
  assert.equal(txt(w[2], 'desc'), '2 x CCS2 44 kW, 1 x GB/T 22 kW. Teuge. Check availability before you fly.');
  assert.equal(txt(w[1], 'desc'), 'Under construction: 1 x GB/T 22 kW. Den Helder & "De Kooy". Check availability before you fly.');
  assert.equal(txt(w[0], 'desc'), 'Plugs not listed. Élan. Check availability before you fly.');
});

test('charging airports as KML placemarks ForeFlight takes as user waypoints', () => {
  const doc = parse(N.chargersKml(SITES)); assert.equal(doc.name, 'kml'); assert.equal(doc.attrs.xmlns, 'http://www.opengis.net/kml/2.2');
  const d = kid(doc, 'Document'), pm = kids(d, 'Placemark'); assert.equal(txt(d, 'description'), 'NRG2FLY charging airports. ' + NOTE); assert.equal(pm.length, 3);
  pm.forEach(p => { assert.deepEqual(names(p), ['name', 'description', 'Point']); assert.match(txt(p, 'name'), /^[A-Z0-9_]{3,}$/); assert.match(txt(kid(p, 'Point'), 'coordinates'), /^-?\d+\.\d{6},-?\d+\.\d{6}$/); });
  assert.equal(txt(pm[2], 'name'), 'NRG2FLY_EHTE'); assert.equal(txt(kid(pm[2], 'Point'), 'coordinates'), '6.046670,52.244701');   // longitude first
  assert.equal(txt(kid(pm[0], 'Point'), 'coordinates'), '-2.250000,-1.500000');
});

test('the tracked charger catalog makes both files', () => {
  const real = JSON.parse(fs.readFileSync(path.join(REPO, 'airports', 'airport_chargers.json'), 'utf8')), ids = Object.keys(real), by = {}; ids.forEach((k, i) => { by[k] = ap(k, real[k].name, 52 + i / 10, 5 + i / 10); });
  const s = N.sites(real, by); assert.equal(s.length, ids.length); assert.equal(kids(parse(N.chargersGpx(s)), 'wpt').length, ids.length);
  const lelystad = '2 x CCS2 22 kW, 3 x GB/T 22 kW. '; assert.ok(N.chargersGpx(s).includes(lelystad) && N.chargersKml(s).includes(lelystad));   // its third CCS2 plug is for airport vehicles
  assert.equal((N.chargersKml(s).match(/Under construction/g) || []).length, Object.values(real).filter(x => x.status === 'construction').length);
  assert.throws(() => N.chargersGpx([]), /No charging airports/); assert.throws(() => N.chargersKml([]), /No charging airports/);
});

test('xmllint reads every file', t => {
  if (spawnSync('xmllint', ['--version']).error) return t.skip('xmllint is not installed');
  const r = N.route([EHLE, wp(1, 52.9, 4.7), EDLN, EDDF], { back: true, created: '2027-01-02T03:04:05Z' }), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cns-nav-'));
  try { for (const [n, x] of [['a.gpx', N.gpx(r)], ['a.fpl', N.fpl(r)], ['c.gpx', N.chargersGpx(SITES)], ['c.kml', N.chargersKml(SITES)]]) { const f = path.join(dir, n); fs.writeFileSync(f, x); const p = spawnSync('xmllint', ['--noout', '--nonet', f]); assert.equal(p.status, 0, n + ': ' + p.stderr); } }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
