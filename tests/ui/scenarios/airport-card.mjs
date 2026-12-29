/* The airport card with everything on it: routes, expected traffic, a grid limit, time windows, winter and the practice
   margin (static/ui/network.js, visits.js, windows.js, winter.js), end to end with real clicks and typing. The search for
   the number of chargers is slowed down (CPU throttling) so that its answer comes while someone is typing. */
export const component = 'airport-card';
export const module = 'network';
const J = JSON.stringify, sleep = ms => new Promise(r => setTimeout(r, ms));

export default async function run(ctx) {
  const v2 = await ctx.v2Page();
  const check = (n, f) => ctx.check(n, f, { retry: 0 }), need = (ok, what) => { if (!ok) throw new Error(what); };
  const text = sel => v2.eval(`((document.querySelector(${J(sel)}) || {}).textContent || '').replace(/[\\u00a0\\s]+/g, ' ').trim()`), cfg = () => v2.eval(`CNSDemand.loadCfg()`);
  const slow = rate => v2.send('Emulation.setCPUThrottlingRate', { rate });
  const wheel = async () => { await v2.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 400, deltaX: 0, deltaY: 3000 }); await sleep(500); };
  /** Where the field stands in the rail, who has the focus, and whether the chargers are being worked out. */
  const at = sel => v2.eval(`(() => { const e = document.querySelector(${J(sel)}), r = e && e.getBoundingClientRect(), b = document.querySelector('#railBody').getBoundingClientRect(), f = document.activeElement; return { y: r && Math.round(r.top), seen: !!r && r.top >= b.top && r.bottom <= b.bottom, focus: f.dataset.win || f.dataset.act || f.tagName, busy: !!document.querySelector('.size.wait') }; })()`);
  const mix = async () => { await v2.click('.ph [data-act=visits]'); await v2.waitFor(`!!document.querySelector('#visForm')`, 3000); await v2.click('#visAp'); await v2.type('EHLE'); await v2.waitFor(`document.querySelectorAll('#visAc button').length > 0`, 3000); await v2.press('Enter'); await sleep(80); await v2.click('#visEx'); await v2.click('#visGo'); await v2.waitFor(`!document.querySelector('#visForm')`, 5000); await sleep(400); };
  const cut = `[...document.querySelectorAll('#railBody *')].filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible' && e.textContent.trim() && !e.matches('select')).map(e => e.textContent.trim().slice(0, 60))`;
  await v2.click('#modeSeg [data-mode=network]'); await sleep(200);

  await check('typing-goes-on-while-the-chargers-are-worked-out', async () => {
    await v2.eval(`(CNSDemand.saveFolder([['vaeridion', 6, 400], ['beta_plane', 30, 230], ['pipistrel_velis', 40, 40]].map(([id, n, km], i) => CNSUI.visits.makeTrip(CNSUI.byId().EHLE, { planeId: CNSUI.resolvePlaneId(id), n, per: 'day', km }, 'peaks', 'v' + i))), CNSUI.folderChanged(), CNSUI.S.filter = 'EHLE', CNSUI.S.openAp = { EHLE: true }, CNSUI.render(), 1)`);
    await v2.waitFor(`!!document.querySelector('.size .tbl') && !document.querySelector('.size.wait')`, 30000); await wheel(); await slow(12);
    const lim = '[data-act=gridLimit]', y0 = (await at(lim)).y; await v2.click(lim); await v2.type('900'); await v2.press('Enter'); await sleep(200); const a = await at(lim);
    need(a.busy && a.seen && a.focus === 'gridLimit' && Math.abs(a.y - y0) <= 2, 'the limit is taken, the field stays: ' + J([y0, a])); await ctx.screenshot(v2, 'updating');
    await v2.waitFor(`!document.querySelector('.size.wait')`, 60000); const b = await at(lim); need(b.seen && b.focus === 'gridLimit' && Math.abs(b.y - a.y) <= 2, 'and when the answer comes: ' + J([a, b]));
    await v2.click('[data-act=winAdd]'); await sleep(150); const from = '[data-win=from]', c = await at(from); need(c.seen && c.focus === 'from', 'the new row is in view with its start focused: ' + J(c));
    await v2.click('[data-win=kw]'); for (const ch of '150') { await v2.type(ch); await sleep(120); } await v2.press('Tab'); await sleep(200); const d = await at('[data-win=eur]'); need(d.focus === 'eur' && d.busy, 'Tab reaches the price while the search runs: ' + J(d));
    for (const ch of '0.45') { await v2.type(ch); await sleep(400); } need((await v2.eval(`document.querySelector('[data-win=eur]').value`)) === '0.45', 'what is typed stays'); await v2.press('Tab'); await sleep(200);
    await v2.waitFor(`!document.querySelector('.size.wait')`, 60000); await slow(1); const w = (await cfg()).EHLE; need(w.gridLimitKw === 900 && J(w.windows) === J([{ from: 420, to: 540, kw: 150, eur: 0.45 }]), 'saved: ' + J(w));
    return { detail: `the grid limit stayed at y ${a.y}, the row at ${c.y}; ${J(w)}`, evidence: [ctx.shot('updating')] };
  });

  await check('clear-all-starts-fresh-and-undo-brings-it-back', async () => {
    const was = await v2.eval(`['cns_folder', 'cns_airport_cfg', 'cns_schedule'].map(k => localStorage.getItem(k))`); await v2.click('.ph [data-act=focus]'); await sleep(300); await v2.click('[data-act=clear]'); await sleep(300);
    need(J(await cfg()) === '{}' && (await v2.eval(`CNSDemand.loadFolder().length`)) === 0, 'cleared: ' + J(await cfg())); await v2.click('#toast .toast-act'); await sleep(400);
    const now = await v2.eval(`['cns_folder', 'cns_airport_cfg', 'cns_schedule'].map(k => localStorage.getItem(k))`); need(J(JSON.parse(now[1])) === J(JSON.parse(was[1])) && now[0] === was[0] && now[2] === was[2], 'undone');
    await v2.click('[data-act=clear]'); await sleep(300); await mix(); need(/^66/.test(await text('.tiles.t4 > div:nth-child(2) .v')),   // three of the 22 kW chargers that stand at Lelystad at once
      'the same traffic again without the old limit: ' + await text('.tiles.t4')); return await text('.tiles.t4');
  });

  await check('routes-and-visits-on-one-card', async () => {
    const err = await ctx.seedNetwork(v2, [{ o: 'EHLE', d: 'EDWI', plane: await v2.eval(`CNSUI.resolvePlaneId('beta_plane')`), trip: 'retour', freq: 4, per: 'day' }]); await v2.eval(`(CNSUI.setMode('network'), CNSUI.S.filter = '', CNSUI.S.openAp = {}, CNSUI.render(), 1)`); await sleep(400);
    need(/18 ?aircraft \/ day/.test(await text('.ap[data-ap=EHLE]')) && /NRG2FLY site/.test(await text('.ap[data-ap=EHLE] .nm')), 'ledger row: ' + await text('.ap[data-ap=EHLE]>button') + J(err)); need(/18 aircraft · 2 airports · 4 flights \/ day · 14 visits \/ day/.test(await text('#drawerSub')), 'timeline: ' + await text('#drawerSub'));
    await v2.eval(`(() => { const c = CNSDemand.loadCfg(); c.EHLE = { chargers: ['dc_1000', 'dc_320', 'dc_22'], gridLimitKw: 400, windows: [{ from: 480, to: 600, kw: 200, eur: .45 }, { from: 780, to: 900, kw: 150, eur: null }] }; CNSDemand.saveCfg(c); CNSUI.S.filter = 'EHLE'; CNSUI.S.openAp = { EHLE: true }; CNSSettings.save({ winter: { enabled: true }, practiceMargin: { enabled: true } }); return 1; })()`); await sleep(1500); await v2.waitFor(`!!document.querySelector('.size .tbl') && !document.querySelector('.size.wait')`, 30000);
    const card = await text('#railBody'); for (const re of [/incl\. 15 % margin/, /Aircraft wait or leave up to \d+:\d\d h later: no charger is free\./, /Longest delay/, /charging \+[\d: hmin]+ \/ day, of which [\d: hmin]+ by the time windows/, /charging takes .* longer · average price/]) need(re.test(card), `${re}: ${card.slice(0, 900)}`);
    const out = []; for (const [w, h] of [[1440, 900], [1280, 720], [1180, 720]]) { await v2.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(500); const c = await v2.eval(cut), wide = await v2.eval(`document.querySelector('#railBody').scrollWidth - document.querySelector('#railBody').clientWidth`); await ctx.screenshot(v2, `card-${w}`);
      const lab = await v2.eval(`[...document.querySelectorAll('#gantt .blk.chg')].filter(b => b.textContent && b.scrollWidth > b.clientWidth).map(b => b.textContent)`); need(!c.length && wide <= 0 && !lab.length, `${w}: cut ${J(c)}, ${wide} px too wide, labels ${J(lab)}`); out.push(w); }
    await v2.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); return { detail: `nothing cut at ${out.join(', ')} px`, evidence: out.map(w => ctx.shot(`card-${w}`)) };
  });

  await check('a-worse-day-says-what-it-leaves-out', async () => {
    await v2.eval(`(CNSSettings.reset(), CNSDemand.saveCfg({}), CNSDemand.saveFolder([['vaeridion', 1, CNSUI.visits.reachKm(CNSUI.PLANES.find(p => p.id === CNSUI.resolvePlaneId('vaeridion'))) - 5], ['beta_plane', 3, 230], ['pipistrel_velis', 10, 40]].map(([id, n, km], i) => CNSUI.visits.makeTrip(CNSUI.byId().EHLE, { planeId: CNSUI.resolvePlaneId(id), n, per: 'day', km }, 'even', 'v' + i))), CNSUI.folderChanged(), CNSUI.render(), 1)`); await sleep(900);
    const calm = await text('#railBody'); need(/1 aircraft type would be too far on one charge\./.test(calm) && !/route has/.test(calm) && !/up to/.test(await text('.tiles.t4')) && /tight in practice/.test(await text('.fl')), calm.slice(0, 500)); await ctx.screenshot(v2, 'tight');
    await v2.click('#winterBtn'); await v2.click('#winterOn'); await v2.press('Escape'); await sleep(900); const cold = await text('#railBody .ph'); need(/1 of 14 visits too far on one charge: not in these figures/.test(cold), cold); await ctx.screenshot(v2, 'too-far'); await v2.eval(`(CNSSettings.reset(), 1)`); return { detail: cold, evidence: [ctx.shot('tight'), ctx.shot('too-far')] };
  });

  await check('search-switches-and-escape', async () => {
    for (const [q, key] of [['winter', 'winter'], ['practice', 'practiceMargin'], ['wind', 'wind']]) for (const want of [true, false]) { await v2.press('k', 4); await v2.type(q); await sleep(120); await v2.press('Enter'); await sleep(250); need((await v2.eval(`CNSSettings.loadAll().${key}.enabled`)) === want, `${q}, Enter: ${key} ${want ? 'on' : 'off'}`); }
    const out = []; for (const m of ['map', 'share', 'exp', 'help', 'wind', 'winter']) { const open = () => v2.eval(`document.querySelector('#${m}Dd').classList.contains('open')`); await v2.focus(`#${m}Btn`); await v2.press('Enter'); await sleep(60); need(await open(), m + ' opens'); await v2.press('Tab'); await v2.press('Escape'); await sleep(60);
      need(!(await open()) && (await v2.eval(`document.activeElement.id`)) === m + 'Btn', `Escape closes ${m} and gives the focus back`); await v2.click(`#${m}Btn`); need(await open(), m + ' opens again'); await v2.click(`#${m}Btn`); need(!(await open()), `${m} closes with its own button`); out.push(m); }
    return out.join(', ');
  });

  await check('an-airport-looked-up-shows-its-chargers', async () => {
    await v2.eval(`CNSUI.live.take({ airports: { EHLE: { provider: 'Tap Electric', asOf: new Date().toISOString(), ageSec: 1, chargers: [{ id: '1', label: 'Plug 1', use: 'aircraft', status: 'free', powerKw: 22, connector: 'CCS2' }] } } }, Date.now())`);
    await v2.press('k', 4); await v2.type('EHLE'); await sleep(150); await v2.press('Enter'); await v2.waitFor(`!!document.querySelector('.cnsgl-popup .pp')`, 8000); await sleep(200); const p = await text('.cnsgl-popup .pp'); need(/On site ?1 of 1 aircraft charger free now/.test(p), p); await ctx.screenshot(v2, 'popup'); return { detail: p, evidence: [ctx.shot('popup')] };
  });
  await check('no-exceptions', async () => { const e = ctx.exceptions(v2); need(!e.length, J(e).slice(0, 400)); return 'none'; });
}
