/* Export › Flight planning apps, end to end with real clicks and typing: a route with an automatic stop, the same
   route as a return, a waypoints route drawn on the map, the charging airports, the reasons when there is no route to
   export, the palette commands, and the PDF and workbook items that share the menu.
   Run: node tests/ui/run.mjs navexport [--only <check>] */
import fs from 'node:fs';
export const component = 'navexport';
export const module = 'shell';

const j = v => JSON.stringify(v);
const all = (s, re) => [...s.matchAll(re)].map(m => m[1]);
const NOTE = 'Not for navigation: check airspace, weather, NOTAMs and charger availability yourself.';
const MENU = `(function () { const q = k => document.querySelector('#expDd [data-exp=' + k + ']'); return { open: document.querySelector('#expDd').classList.contains('open'), line: document.querySelector('#navRoute').textContent,
  gpx: !q('gpx').disabled, fpl: !q('fpl').disabled, cg: !q('chargers-gpx').disabled, ck: !q('chargers-kml').disabled, items: [...document.querySelectorAll('#expDd button')].map(b => b.textContent.trim()) }; })()`;
const CHAIN = `CNSUI.chain().map(a => a.ident)`;
const assert = (ok, msg) => { if (!ok) throw new Error(msg); };

export default async function run(ctx) {
  const v2 = await ctx.v2Page();
  const openMenu = async () => { if (!(await v2.eval(MENU)).open) await v2.click('#expBtn'); await v2.waitFor(`document.querySelector('#expDd').classList.contains('open')`, 2000, 50); return v2.eval(MENU); };
  const closeMenu = async () => { if ((await v2.eval(MENU)).open) await v2.click('#expBtn'); };
  const toast = () => v2.eval(`document.querySelector('#toast').textContent`);
  /** Real click on a menu item → the file on disk and the toast. */
  const take = async (kind, ext) => { await openMenu(); await v2.click(`#expDd [data-exp=${kind}]`); const d = await v2.waitForDownload({ ext, timeout: 8000 }); return { name: d.filename, text: fs.readFileSync(d.path, 'utf8'), toast: await toast(), menu: (await v2.eval(MENU)).open }; };
  const checkToast = f => { assert(f.toast === `${f.name} downloaded. Not for navigation.`, `toast "${f.toast}" for ${f.name}`); assert(!f.menu, 'the menu stayed open'); };
  const setAirport = async (key, ident) => { await v2.click(`[data-ac=${key}]`); await v2.eval(`document.querySelector('[data-ac=${key}]').select()`); await v2.type(ident); await v2.sleep(80); await v2.press('Enter'); await v2.waitFor(`(CNSUI.S.${key} || {}).ident === '${ident}'`, 3000, 50); await v2.sleep(150); };
  const trip = async t => { await v2.click(`[data-seg=trip] button[data-v=${t}]`); await v2.waitFor(`CNSUI.S.trip === '${t}'`, 3000, 50); await v2.sleep(120); };
  const rte = s => all(s, /<rtept[^>]*><name>([^<]*)</g), refs = s => all(s, /<route-point><waypoint-identifier>([^<]*)</g), table = s => all(s, /<waypoint><identifier>([^<]*)</g);

  await ctx.check('route-with-automatic-stop', async () => {
    await setAirport('dest', 'EDDM');
    const chain = await v2.eval(CHAIN); assert(chain.length > 2, 'no automatic stop on the way: ' + j(chain));
    const m = await openMenu(); await ctx.screenshot(v2, 'menu-route');
    assert(m.gpx && m.fpl && m.cg && m.ck, j(m)); assert(m.line === 'From Plan: ' + chain.join(' → '), `line "${m.line}" ≠ ${j(chain)}`);
    const g = await take('gpx', '.gpx'); await ctx.screenshot(v2, 'toast-gpx'); checkToast(g); assert(g.name === 'EHLE-EDDM.gpx', g.name); assert(j(rte(g.text)) === j(chain), `rtept ${j(rte(g.text))} ≠ ${j(chain)}`);
    assert(g.text.includes(NOTE) && g.text.includes(', planned charging stop, ') && !/[^d] charging stop/i.test(g.text) && (g.text.match(/<rte>/g) || []).length === 1, 'GPX text: ' + g.text.slice(0, 900));
    const at = await v2.eval(`CNSUI.chain().map(a => [(+a.latitude_deg).toFixed(6), (+a.longitude_deg).toFixed(6)])`), pts = [...g.text.matchAll(/<rtept lat="([^"]*)" lon="([^"]*)"/g)].map(x => [x[1], x[2]]); assert(j(pts) === j(at), `coordinates ${j(pts)} ≠ ${j(at)}`);
    const f = await take('fpl', '.fpl'); checkToast(f); assert(f.name === 'EHLE-EDDM.fpl', f.name); assert(j(refs(f.text)) === j(chain) && j(table(f.text)) === j(chain), `FPL ${j(table(f.text))} / ${j(refs(f.text))}`);
    assert(f.text.includes(NOTE) && f.text.includes('<route-name>EHLE/EDDM</route-name>') && !f.text.includes('USER WAYPOINT'), 'FPL text: ' + f.text.slice(0, 900));
    return { detail: `${chain.join(' → ')}: ${g.name} (${g.text.length} B), ${f.name} (${f.text.length} B); toast "${f.toast}"`, repro: 'type EDDM in Destination, Enter; Export › Route for SkyDemon / ForeFlight', evidence: [ctx.shot('menu-route'), ctx.shot('toast-gpx')] };
  }, { retry: 0 });

  await ctx.check('same-files-from-the-result', async () => {   // Simulate must not change what goes out
    const before = await v2.eval(CHAIN); await v2.click('[data-act=simulate]'); await v2.waitFor(`CNSUI.S.rail === 'result' && !!CNSUI.S.profile`, 20000);
    const g = await take('gpx', '.gpx'); assert(j(rte(g.text)) === j(before), `${j(rte(g.text))} ≠ ${j(before)}`);
    const flown = await v2.eval(`[CNSUI.S.profile.legs[0].fromIdent, ...CNSUI.S.profile.legs.map(l => l.toIdent)]`); assert(j(flown) === j(before), 'flown ' + j(flown));
    await v2.click('[data-act=edit]'); await v2.waitFor(`CNSUI.S.rail === 'form'`, 3000);
    return { detail: `result legs ${flown.join(' → ')} = ${g.name}` };
  }, { retry: 0 });

  await ctx.check('return-closes-as-flown', async () => {
    await trip('retour'); const out = await v2.eval(CHAIN), want = out.concat(out.slice(0, -1).reverse());
    const g = await take('gpx', '.gpx'), f = await take('fpl', '.fpl'); assert(g.name === 'EHLE-EDDM-EHLE.gpx' && f.name === 'EHLE-EDDM-EHLE.fpl', g.name + ' / ' + f.name);
    assert(j(rte(g.text)) === j(want) && j(refs(f.text)) === j(want), `${j(rte(g.text))} / ${j(refs(f.text))} ≠ ${j(want)}`); assert(new Set(table(f.text)).size === table(f.text).length && table(f.text).length === out.length, 'table ' + j(table(f.text)));
    return { detail: want.join(' → ') };
  }, { retry: 0 });

  await ctx.check('waypoints-route', async () => {
    await trip('waypoints'); let m = await openMenu(); await ctx.screenshot(v2, 'menu-waypoints-empty');
    assert(!m.gpx && !m.fpl && m.line === 'Click the map to add a point first.', j(m)); await closeMenu();
    // departure → a turning point → land at a nearby airport (its popup's Stop button) → a turning point → home
    const home = await v2.mapPoint('EHLE'), busy = await v2.eval(`[...document.querySelectorAll('.nrg-pin')].map(p => { const r = p.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }).concat(CNSUI.map.dots().map(d => [d.x, d.y]))`);
    const side = (d, s) => [(home.x + d.x) / 2 - s * (d.y - home.y) / d.far * 40, (home.y + d.y) / 2 + s * (d.x - home.x) / d.far * 40], free = p => busy.every(b => Math.hypot(b[0] - p[0], b[1] - p[1]) > 24);   // away from pins and airport dots
    const dot = (await v2.pickClickableDots(200)).map(d => Object.assign(d, { far: Math.hypot(d.x - home.x, d.y - home.y) })).filter(d => d.far > 110 && d.far < 240 && free(side(d, 1)) && free(side(d, -1))).sort((a, b) => a.far - b.far)[0]; assert(dot, 'no airport dot with free map beside the leg');
    const turn = async (sign, n) => { await v2.clickAt(...side(dot, sign)); await v2.waitFor(`CNSUI.S.points.length === ${n}`, 3000, 50); await v2.sleep(400); };
    await turn(1, 1); await v2.clickAt(dot.x, dot.y); await v2.waitFor(`!!document.querySelector('.cnsgl-popup .acts')`, 3000, 50); await v2.click('.cnsgl-popup .acts button:nth-child(3)'); await v2.waitFor(`CNSUI.S.points.length === 2`, 3000, 50); await v2.sleep(400); await turn(-1, 3);
    const pts = await v2.eval(`CNSUI.S.points.map(p => p.kind === 'ap' ? p.ap.ident : [p.lat, p.lon])`), want = ['EHLE', 'WP1', dot.ident, 'WP2', 'EHLE']; assert(pts[1] === dot.ident, j(pts));
    m = await openMenu(); await ctx.screenshot(v2, 'menu-waypoints'); assert(m.gpx && m.fpl && m.line === 'From Plan: ' + want.join(' → '), j(m));
    const g = await take('gpx', '.gpx'), f = await take('fpl', '.fpl'), stem = `EHLE-${dot.ident}-EHLE`; assert(g.name === stem + '.gpx' && f.name === stem + '.fpl', g.name + ' / ' + f.name);
    assert(j(rte(g.text)) === j(want) && j(refs(f.text)) === j(want) && table(f.text).length === 4, j(rte(g.text)) + j(refs(f.text)) + j(table(f.text)));
    assert((f.text.match(/<type>USER WAYPOINT<\/type>/g) || []).length === 2 && g.text.includes(`lat="${pts[0][0].toFixed(6)}" lon="${pts[0][1].toFixed(6)}"`) && f.text.includes(`<lat>${pts[2][0].toFixed(6)}</lat><lon>${pts[2][1].toFixed(6)}</lon>`), 'turning points: ' + f.text.slice(300, 1400));
    // a loop too long for the aircraft does not go out
    await v2.clickAt(1100, 640); await v2.sleep(500); await v2.closePopups(); m = await openMenu(); await ctx.screenshot(v2, 'menu-waypoints-too-long'); assert(!m.gpx && !m.fpl && m.line === 'This aircraft cannot fly the route yet. Fix it in Plan first.', j(m)); await closeMenu();
    return { detail: `${want.join(' → ')} over ${j(pts)}: ${g.name}, ${f.name}`, evidence: [ctx.shot('menu-waypoints-empty'), ctx.shot('menu-waypoints'), ctx.shot('menu-waypoints-too-long')] };
  }, { retry: 0 });

  await ctx.check('a-stop-says-whether-a-charger-is-there', async () => {   // Den Helder's is being built: no charger yet
    await trip('retour'); await setAirport('dest', 'EHKD'); const g = await take('gpx', '.gpx'), f = await take('fpl', '.fpl');
    assert(await v2.eval(`CNSUI.assets().EHKD.status`) === 'construction', 'EHKD is no longer under construction: take another airport');
    for (const x of [g, f]) assert(x.text.includes('Planned charging stop: EHKD (charger under construction). '), x.text.slice(0, 900)); assert(g.text.includes(', planned charging stop, charger under construction</desc>'), g.text.slice(0, 1500));
    return { detail: g.text.match(/<rtept[^]*?EHKD<[^]*?<desc>([^<]*)/)[1] };
  }, { retry: 0 });

  await ctx.check('no-route-says-why', async () => {
    const seen = [];
    await trip('training'); let m = await openMenu(); seen.push(m.line); assert(!m.gpx && !m.fpl && m.cg && m.line === 'Training circuits have no route to export.', j(m)); await closeMenu();
    await trip('one-way'); await setAirport('dest', 'KJFK'); m = await openMenu(); seen.push(m.line); assert(!m.gpx && !m.fpl && m.line === 'This aircraft cannot fly the route yet. Fix it in Plan first.', j(m)); await closeMenu();
    await v2.click('#planReset'); await v2.waitFor(`!CNSUI.S.origin`, 3000); m = await openMenu(); seen.push(m.line); await ctx.screenshot(v2, 'menu-disabled');
    assert(!m.gpx && !m.fpl && m.cg && m.ck && m.line === 'Set a departure and destination first.', j(m));
    const r = await v2.rect('#expDd [data-exp=gpx]'), n = v2.browser.downloads.length; await v2.clickAt(r.cx, r.cy); await v2.sleep(500); assert(v2.browser.downloads.length === n, 'a disabled item downloaded a file'); await closeMenu();
    return { detail: seen.join(' | '), evidence: [ctx.shot('menu-disabled')] };
  }, { retry: 0 });

  await ctx.check('charging-airports', async () => {
    const real = await v2.eval(`Object.values(CNSUI.assets()).filter(x => CNSUI.byId()[x.icao]).map(x => ({ id: x.icao, build: x.status === 'construction' })).sort((a, b) => a.id < b.id ? -1 : 1)`); assert(real.length > 3, j(real));
    const g = await take('chargers-gpx', '.gpx'), k = await take('chargers-kml', '.kml'); checkToast(g); checkToast(k); assert(g.name === 'nrg2fly-chargers.gpx' && k.name === 'nrg2fly-chargers.kml', g.name + ' / ' + k.name);
    assert(j(all(g.text, /<wpt[^>]*><name>NRG2FLY ([^<]*)</g)) === j(real.map(x => x.id)) && j(all(k.text, /<Placemark><name>NRG2FLY_([^<]*)</g)) === j(real.map(x => x.id)), g.text.slice(0, 1500));
    const n = real.filter(x => x.build).length; for (const f of [g, k]) assert((f.text.match(/Under construction/g) || []).length === n && f.text.includes(NOTE) && f.text.includes('GB/T 22 kW') && f.text.includes('2 x CCS2 22 kW, 3 x GB/T 22 kW. '), f.name);   // Lelystad without the plug for airport vehicles
    return { detail: `${real.length} airports, ${n} under construction, in both files` };
  }, { retry: 0 });

  await ctx.check('keyboard-and-palette', async () => {
    await v2.focus('#expBtn'); await v2.press('Enter'); await v2.waitFor(`document.querySelector('#expDd').classList.contains('open')`, 2000); await v2.focus('#expDd [data-exp=chargers-kml]'); await ctx.screenshot(v2, 'menu-focus'); await v2.press('Enter'); const k = await v2.waitForDownload({ ext: '.kml', timeout: 8000 });
    const rows = await v2.eval(`CNSUI.palette.items('export').map(i => i.label)`); for (const l of ['Export route for SkyDemon (GPX)', 'Export route for ForeFlight or Garmin (FPL)', 'Export charging airports (GPX)', 'Export charging airports (KML)', 'Export demand workbook (XLSX)', 'Export advisory report (PDF)']) assert(rows.includes(l), `${l} not in ${j(rows)}`);
    await v2.click('#cmdkIn'); await v2.type('skydemon'); await v2.sleep(120); await ctx.screenshot(v2, 'palette'); await v2.press('Enter'); await v2.sleep(150); const why = await toast(); assert(why === 'Set a departure and destination first.', 'toast without a route: ' + why);
    await setAirport('origin', 'EHLE'); await setAirport('dest', 'EHGG'); await v2.click('#cmdkIn'); await v2.type('foreflight'); await v2.sleep(120); await v2.press('Enter'); const f = await v2.waitForDownload({ ext: '.fpl', timeout: 8000 }); assert(f.filename === 'EHLE-EHGG.fpl', f.filename);
    return { detail: `Enter on the item: ${k.filename}; ⌘K skydemon without a route: "${why}"; ⌘K foreflight: ${f.filename}`, evidence: [ctx.shot('menu-focus'), ctx.shot('palette')] };
  }, { retry: 0 });

  await ctx.check('pdf-and-workbook-still-there', async () => {
    const m = await openMenu(); assert(m.items[0] === 'Advisory report (PDF)' && m.items[1] === 'Demand workbook (XLSX)', j(m.items));
    await v2.click('#expDd [data-exp=pdf]'); await v2.sleep(150); const t = await toast(); assert(/Add a route to the network first/.test(t), t);
    const n = await v2.eval(`__cns.alerts.length`); await openMenu(); await v2.click('#expDd [data-exp=xlsx]'); await v2.waitFor(`__cns.alerts.length > ${n}`, 3000);
    const added = await ctx.seedNetwork(v2, [{ o: 'EHLE', d: 'EDDF' }]); await openMenu(); await v2.click('#expDd [data-exp=xlsx]'); const x = await v2.waitForDownload({ ext: '.xlsx', timeout: 20000 }); assert(x.bytes > 5000, j(x));
    await v2.click('#modeSeg [data-mode=network]'); await v2.waitFor(`CNSUI.S.mode === 'network'`, 3000); await v2.sleep(600); const net = await openMenu(); await ctx.screenshot(v2, 'menu-network'); assert(net.gpx && /^From Plan: EHLE → .*EDDF$/.test(net.line), `Network mode: ${net.line}`); await closeMenu();
    const ex = v2.exceptions(); assert(!ex.length, 'exceptions: ' + j(ex));
    return { detail: `empty network: "${t}" and an alert; with ${j(added.map(a => a.count))} route: ${x.filename} ${x.bytes} B`, evidence: [ctx.shot('menu-network')] };
  }, { retry: 0 });
}
