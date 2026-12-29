/* Links between two browsers, and the day behind them: what the sender sees is what the receiver sees, whatever the
   receiver had on; the reader's own settings come back with Undo; a link someone made by hand runs nothing, now or on a
   later visit; the grid limit holds, a release leaves expected traffic on its spread, a ring returns after winter. */
export const component = 'links';
export const module = 'network';
const J = v => JSON.stringify(v), must = (ok, msg) => { if (!ok) throw new Error(msg); };
const DAY = `(() => ({ peak: CNSScheduler.loadCurve(null).peakKw, tile: document.querySelector('.tiles').textContent.replace(/\\s+/g, ' '), rev: CNSUI.network.rows().map(a => [a.ident, CNSUI.network.revOf(a)]), lanes: CNSScheduler.runGlobal().lanes.map(L => [L.trip.id, L.rotations.map(r => [r.takeoff, r.end, r.phases.map(p => [p.kind, p.start, p.dur, p.power])])]) }))()`;
const same = (a, b, path = '') => { if (typeof a === 'number') return must(Math.abs(a - b) < 1e-6, `${path}: ${a} vs ${b}`); if (!a || typeof a !== 'object') return must(a === b, `${path}: ${a} vs ${b}`); must(b && Object.keys(a).length === Object.keys(b).length, `${path}: another number of entries`); Object.keys(a).forEach(k => same(a[k], b[k], path + '.' + k)); };
const encode = st => Buffer.from(J(st)).toString('base64url');

export default async function run(ctx) {
  const v2 = await ctx.v2Page(), text = (p, sel) => p.eval(`(document.querySelector(${J(sel)}) || {}).textContent || ''`);
  const visit = (p, id, plane, km, n, spread) => p.eval(`(() => { const t = CNSUI.visits.makeTrip(CNSUI.byId().EHLE, { planeId: CNSUI.resolvePlaneId(${J(plane)}), km: ${km}, n: ${n}, per: 'day' }, ${J(spread)}, ${J(id)}); CNSDemand.saveFolder([...CNSDemand.loadFolder(), t]); CNSUI.folderChanged(); CNSUI.setMode('network'); return 1; })()`);
  const clear = p => p.eval(`(CNSDemand.saveFolder([]), CNSDemand.saveCfg({}), localStorage.removeItem('cns_schedule'), CNSUI.S.filter = '', CNSUI.S.openAp = {}, CNSUI.folderChanged(), CNSUI.setMode('network'), 1)`);
  const isolate = (p, id) => p.eval(`(CNSUI.S.filter = ${J(id)}, CNSUI.S.openAp = { [${J(id)}]: true }, document.querySelector('#drawer').classList.add('open'), CNSUI.render(), 1)`);
  const planned = async () => { await clear(v2); const r = await ctx.seedNetwork(v2, [{ o: 'EHLE', d: 'EDWI', plane: 'beta_alia', charger: 'dc_320', trip: 'retour', freq: 4 }, { o: 'EHLE', d: 'EDDF', plane: 'beta_alia', charger: 'dc_320', trip: 'one-way', freq: 2 }, { o: 'EHLE', d: 'EDDF', stops: ['EDDL'], plane: 'beta_alia', charger: 'dc_320', trip: 'circular', freq: 1 }, { o: 'EHTE', d: 'EHTE', plane: 'pipistrel_velis', charger: 'dc_22', trip: 'training', freq: 6 }]); must(r.every(x => !x.err), J(r)); await visit(v2, 'v1', 'beta_plane', 230, 3, 'even'); };

  await ctx.check('network-link-shows-the-senders-day', async () => {
    await v2.eval(`(CNSSettings.reset(), 1)`); await v2.sleep(400); await planned(); await v2.eval(`(CNSDemand.saveCfg({ EHLE: { gridLimitKw: 500, windows: [{ from: 420, to: 465, kw: null, eur: 0.2 }] } }), CNSUI.folderChanged(), CNSUI.setMode('network'), 1)`); await v2.sleep(300);
    const want = await v2.eval(DAY); await v2.eval(`__cns.clip.length = 0`); await v2.click('[data-act=build]'); await v2.waitFor(`__cns.clip.length > 0`, 8000); ctx.state.build = (await v2.eval(`__cns.clip.at(-1)`)).replace(/^https?:\/\/[^/]+/, ctx.base);
    // a receiver with a winter day, a tariff and a limit of their own
    const own = { cns_settings_v5: { winter: { enabled: true }, chargeRate: { value: 0.9 } }, cns_airport_cfg: { EHLE: { gridLimitKw: 60 } } }, to = await ctx.v2Page({ seedLocalStorage: own }); ctx.state.to = to;
    await to.goto(ctx.state.build, { boot: 'v2', seedLocalStorage: own }); await to.waitFor(`CNSUI.S.mode === 'network' && CNSDemand.loadFolder().length === 5`, 10000); await to.sleep(900);   // past the recompute that a settings change starts
    same(want, await to.eval(DAY)); const toast = await text(to, '#toast'); must(/^Build restored: 4 routes and 3 visits \/ day\. Opened with the settings of this linkUndo$/.test(toast), 'toast: ' + toast); must((await text(to, '#winterState')) === 'off', 'winter still on');
    await ctx.screenshot(to, 'opened-with-its-settings'); await to.click('#toast .toast-act'); await to.sleep(600); must((await text(to, '#winterState')) === 'on' && (await to.eval(`CNSSettings.chargeRate()`)) === 0.9, 'Undo did not give the settings back'); must(!to.exceptions().length, J(to.exceptions()));
    return { detail: `${want.lanes.length} aircraft, peak ${want.peak.toFixed(0)} kW, ${want.tile}: the same on both sides; Undo puts winter back`, evidence: [ctx.shot('opened-with-its-settings')] };
  }, { retry: 0 });

  await ctx.check('route-link-shows-the-senders-route', async () => {
    const R = `({ via: CNSUI.S.result.stops ? CNSUI.S.result.stops.map(s => s.ident) : [], stats: document.querySelector('.stats').textContent })`, to = ctx.state.to, hash = 'r=' + encode({ v: 1, a: 'beta_alia', o: 'EHLE', d: 'EDDF', s: [], t: 'one-way', f: { n: 1, u: 'day' }, c: 'dc_320', w: true });
    const go = async p => { await p.goto(ctx.base + '/?n=' + Math.floor(performance.now()), { hash, boot: 'v2' }); await p.waitFor(`!!CNSUI.S.result`, 15000); await p.sleep(700); return p.eval(R); };
    await v2.eval(`(CNSSettings.reset(), 1)`); const want = await go(v2), plain = await text(v2, '#toast'); must(plain === 'Shared route opened', plain);
    await to.eval(`(CNSSettings.save({ winter: { enabled: true } }), 1)`); const got = await go(to), toast = await text(to, '#toast'); must(J(got) === J(want), `${J(want)} → ${J(got)}`); must(toast === 'Opened with the settings of this linkUndo', toast);
    await ctx.screenshot(to, 'route-opened'); await to.click('#toast .toast-act'); await to.sleep(1200); const back = await to.eval(R); must(J(back) !== J(want) && (await text(to, '#winterState')) === 'on', 'Undo: ' + J(back)); return { detail: `${want.stats} on both sides; after Undo: ${back.stats}`, evidence: [ctx.shot('route-opened')] };
  }, { retry: 0 });

  await ctx.check('hand-made-links-run-nothing', async () => {
    const to = ctx.state.to, bad = '<img src=x onerror="window.__pwn=1">', o = { i: 'EHLE', n: 'Lelystad', la: 52.46, lo: 5.52 }, d = { i: 'EHGG', n: 'Groningen', la: 53.12, lo: 6.58 }, f = x => ({ id: 'a', p: 'beta_alia', c: 'dc_320', t: 'retour', fn: 1, fu: 'day', o, d, ...x }), ok = f({ id: 'ok' });
    const links = { 'visit code': f({ t: 'training', d: undefined, o: { ...o, i: bad }, vi: { km: 200, sp: 'even' } }), 'training code': f({ t: 'training', d: undefined, o: { ...o, i: bad } }), 'destination code': f({ d: { ...d, i: 'X">' + bad } }), 'stop code': f({ s: [{ ...d, i: bad }] }), 'no code, a script for a name': f({ d: { ...d, i: '', n: bad } }), frequency: f({ fn: bad }), 'trip type': f({ t: bad }), 'visit frequency': f({ t: 'training', d: undefined, fn: 'abc', vi: { km: 200 } }), charger: f({ c: bad, po: bad }), id: f({ id: bad }), name: f({ o: { ...o, n: bad } }) };
    const out = [];
    for (const [name, x] of Object.entries(links)) for (const then of ['open', 'later']) {
      if (then === 'open') await to.goto(ctx.base + '/?n=' + Math.floor(performance.now()), { hash: 'r=' + encode({ v: 1, k: 'build', fl: [x, ok], cfg: { [bad]: {}, EHLE: { chargers: ['dc_320', bad] } }, ms: { wind: { kt: bad } } }), boot: 'v2' }); else await to.goto(ctx.base + '/?m=' + Math.floor(performance.now()), { boot: 'v2' });
      await to.sleep(250); await to.eval(`(CNSUI.setMode('network'), 1)`);
      for (const id of await to.eval(`CNSUI.network.rows().map(a => a.ident)`)) { await isolate(to, id); await to.sleep(30); } await isolate(to, ''); await to.sleep(120);
      const st = await to.eval(`({ pwn: window.__pwn || 0, img: document.querySelectorAll('img[src=x]').length, n: CNSDemand.loadFolder().length, rail: document.querySelector('#railBody').children.length })`); must(!st.pwn && !st.img && st.n >= 1 && st.rail > 1, `${name}, ${then}: ${J(st)}`); if (then === 'open') out.push(`${name}: ${st.n} of 2`);
    }
    must(!to.exceptions().length, J(to.exceptions().slice(0, 3)));
    // a browser that opened such a link in an older version
    const old = { id: 'p', tripType: 'training', visit: true, spread: 'even', trainingRangeKm: 200, freqN: 'abc', freqUnit: 'day', originIdent: bad, originName: 'X', originLat: 52, originLon: 5, destIdent: bad, planeId: 'beta_alia', planeName: 'Alia', battery: 225, range_km: 500, speed_kmh: 250, chargerId: 'dc_320' };
    await to.eval(`(localStorage.setItem('cns_folder', ${J(J([old]))}), 1)`); await to.goto(ctx.base + '/?p=1', { boot: 'v2' }); await to.eval(`(CNSUI.setMode('network'), 1)`); await to.sleep(300); must(!(await to.eval(`window.__pwn || CNSDemand.loadFolder().length`)), 'an old network still holds it');
    return out.join('; ');
  }, { retry: 0 });

  await ctx.check('grid-limit-holds', async () => {
    await v2.eval(`(CNSSettings.reset(), 1)`); await v2.sleep(400); await clear(v2); await visit(v2, 'e', 'eve_evtol', 50, 5, 'peaks'); await v2.eval(`(CNSDemand.saveCfg({ EHLE: { chargers: ['dc_250', 'dc_250'] } }), 1)`); await isolate(v2, 'EHLE'); await v2.sleep(200);
    const sel = '[data-act=gridLimit]'; await v2.eval(`document.querySelector('${sel}').scrollIntoView({ block: 'center' })`); await v2.click(sel); await v2.type('100'); await v2.press('Enter'); await v2.sleep(500);
    const tile = (await text(v2, '.tiles')).replace(/\s+/g, ' '), note = await text(v2, '.glim-note'); must(/100\s?kW/.test(tile) && /→ 100 kW/.test(note), `${tile} | ${note}`); await ctx.screenshot(v2, 'grid-limit');
    await clear(v2); await visit(v2, 'p', 'pipistrel_velis', 50, 200, 'auto'); await v2.eval(`(CNSDemand.saveCfg({ EHLE: { chargers: ['dc_22'], gridLimitKw: 20 } }), 1)`); await isolate(v2, 'EHLE'); await v2.sleep(600);
    const busy = (await text(v2, '.tiles')).replace(/\s+/g, ' '), n2 = await text(v2, '.glim-note'), left = await v2.eval(`CNSScheduler.runGlobal().lanes.filter(L => !L.rotations.length).length`); must(/20\s?kW/.test(busy) && !/MW(?!h)/.test(busy) && +(/^(\d+) charges cannot finish/.exec(n2) || [])[1] > left && left > 50, `${busy} | ${n2} | ${left}`); await ctx.screenshot(v2, 'too-busy');
    return { detail: `5 eVTOLs: ${note}; 200 trainers on one charger: ${busy}, ${n2}`, evidence: [ctx.shot('grid-limit'), ctx.shot('too-busy')] };
  }, { retry: 0 });

  await ctx.check('release-puts-the-spread-back', async () => {
    await clear(v2); const r = await ctx.seedNetwork(v2, [{ o: 'EHLE', d: 'EDWI', plane: 'beta_alia', charger: 'dc_320', trip: 'retour', freq: 1 }]); must(!r[0].err, J(r)); await visit(v2, 'be', 'beta_plane', 230, 3, 'even'); await visit(v2, 'pi', 'pipistrel_velis', 40, 6, 'even'); await isolate(v2, 'EHLE'); await v2.sleep(300);
    const LAND = `CNSScheduler.runGlobal().lanes.filter(L => L.trip.visit).map(L => L.rotations[0].takeoff + L.rotations[0].phases[0].dur)`, legend = () => text(v2, '.glegend'), ticks = () => v2.eval(`document.querySelectorAll('#gantt .fix').length`), spread = await v2.eval(LAND); must(!/Release/.test(await legend()) && !(await ticks()), 'nothing is fixed yet: ' + await legend());
    await v2.eval(`document.querySelector('#gantt').scrollTop = 1e4`); await v2.sleep(60); const bar = await v2.eval(`(() => { const b = [...document.querySelectorAll('#gantt .blk.chg[data-drag^="pi:"]')].at(-1).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`); await v2.drag(bar.x, bar.y, bar.x - 160, bar.y, 8); await v2.sleep(300);
    const toast = await text(v2, '#toast'), at = /Landing fixed at (\d\d):(\d\d)/.exec(toast); must(at, toast); const min = +at[1] * 60 + +at[2], moved = (await v2.eval(LAND)).filter((t, i) => Math.abs(t - spread[i]) > .5); must(moved.length === 1 && Math.abs(moved[0] - min) < .01 && /Release 1/.test(await legend()) && (await ticks()) === 1, `${toast} ${J(moved)} ${await legend()}`); await ctx.screenshot(v2, 'one-landing-moved');
    await v2.eval(`(CNSSettings.save({ practiceMargin: { enabled: true } }), 1)`); await v2.sleep(600); must((await v2.eval(LAND)).some(t => Math.abs(t - min) < .01), 'the fixed landing moved with the margin');
    await isolate(v2, 'EDWI'); await v2.sleep(200); must(!/Release/.test(await legend()), 'EDWI has nothing to release'); await isolate(v2, 'EHLE'); await v2.sleep(200); await v2.eval(`document.querySelector('#gantt').scrollTop = 1e4`); await v2.click('#gantt [data-act=releaseAll]'); await v2.sleep(300);
    (await v2.eval(LAND)).forEach((t, i) => must(Math.abs(t - spread[i]) < 1e-6, `landing ${i}: ${t} vs ${spread[i]}`)); must((await text(v2, '#toast')).startsWith('Fixed times released') && !/Release/.test(await legend()), await text(v2, '#toast')); await v2.eval(`(CNSSettings.reset(), 1)`); await v2.sleep(400);
    return { detail: `${toast.replace('Undo', '')}, still there with the practice margin; released: all 9 landings back on their spread`, evidence: [ctx.shot('one-landing-moved')] };
  }, { retry: 0 });

  await ctx.check('winter-on-and-off-leaves-the-network-as-it-was', async () => {
    await clear(v2); const r = await ctx.seedNetwork(v2, [{ o: 'EHLE', d: 'EDDF', stops: ['EDDL'], plane: 'beta_alia', charger: 'dc_320', trip: 'circular', freq: 1 }]); must(!r[0].err, J(r));
    const RING = `CNSDemand.loadFolder().map(t => [t.originIdent, ...t.stops.map(s => s.ident), t.destIdent].join('-') + ' ' + Math.round(CNSUI.network.rows().reduce((s, a) => s + a.kwh, 0) * 10) / 10)[0]`, sw = async () => { await v2.click('#winterBtn'); await v2.click('#winterOn'); await v2.sleep(900); await v2.press('Escape'); };
    const a = await v2.eval(RING); await sw(); const w = await v2.eval(RING); await sw(); const b = await v2.eval(RING); must(a === b && w !== a, `${a} → ${w} → ${b}`);
    const reach = `CNSUI.planner.availRangeShownKm(CNSUI.PLANES.find(p => p.id === 'electra_el9'))`, warm = await v2.eval(reach), cold = await v2.eval(`CNSSettings.whatIf({ winter: { enabled: true } }, () => ${reach})`); must(warm > 100 && warm === cold, `reach without a battery ${warm} → ${cold}`);
    return `${a} → winter ${w} → ${b}; an aircraft without a battery keeps its ${Math.round(warm)} km`;
  }, { retry: 0 });

  await ctx.check('no-exceptions', async () => { const e = v2.exceptions(); must(!e.length, J(e)); return 'none'; }, { retry: 0 });
}
