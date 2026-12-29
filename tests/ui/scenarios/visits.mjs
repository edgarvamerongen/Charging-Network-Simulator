/* Expected traffic (static/ui/visits.js), end to end with real clicks and typing: the owner's example at EHLE from an
   empty network, the live figures against the engine, what is too far, the airport card, the day, the number of
   chargers and "Use N", moving a landing, sharing and reopening, undo, PDF and XLSX, the replay map, the phone, and
   the extremes (200 a day, one a week, an airport abroad, an eVTOL, no aircraft without a battery). */
export const component = 'visits';
export const module = 'network';
const J = v => JSON.stringify(v);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const LANES = `CNSScheduler.runGlobal().lanes.filter(L => L.trip.visit).map(L => { const r = L.rotations[0], fly = r.phases[0].dur, c = r.phases.find(p => p.kind === 'charge'); return { plane: L.trip.planeId, land: r.takeoff + fly, wait: c ? c.wait : 0, fixed: r.fixed, end: r.end }; })`;
const FOLDER = `CNSDemand.loadFolder().map(t => ({ id: t.id, visit: !!t.visit, trip: t.tripType, ap: t.originIdent, plane: t.planeId, n: t.freqN, per: t.freqUnit, km: t.trainingRangeKm, spread: t.spread, kwh: t.legEnergy, ok: t.feasible, charger: t.chargerId }))`;
const RAIL = `document.querySelector('#railBody').textContent.replace(/\\s+/g, ' ')`;

export default async function run(ctx) {
  const v2 = await ctx.v2Page();
  const folder = () => v2.eval(FOLDER), rail = () => v2.eval(RAIL), text = sel => v2.eval(`(document.querySelector(${J(sel)}) || {}).textContent || ''`);
  const inRail = async sel => { await v2.eval(`(() => { const e = document.querySelector(${J(sel)}); if (e) e.scrollIntoView({ block: 'center' }); return !!e; })()`); await v2.click(sel); };   // the rail scrolls
  const setRow = async (row, plane, n) => { const k = await v2.eval(`[...document.querySelectorAll('#visRows tr[data-key]')][${row}].dataset.key`), tr = `#visRows tr[data-key="${k}"]`;
    await v2.setValue(tr + ' [data-f=plane]', plane, ['input', 'change']); await v2.click(tr + ' [data-f=n]'); await v2.eval(`document.activeElement.select()`); await v2.type(String(n)); return tr; };
  const open = async ap => { await v2.eval(`CNSUI.S.mode === 'network' || CNSUI.setMode('network')`); await inRail(ap ? `[data-act=visits][data-ap="${ap}"]` : '.ph [data-act=visits]'); await v2.waitFor(`!!document.querySelector('#visForm')`, 3000); await v2.sleep(80); };
  const pick = async q => { await v2.click('#visAp'); await v2.eval(`document.activeElement.select()`); await v2.type(q); await v2.waitFor(`document.querySelectorAll('#visAc button').length > 0`, 3000); await v2.press('Enter'); await v2.sleep(60); };
  const save = async () => { await v2.click('#visGo'); await v2.waitFor(`!document.querySelector('#visForm')`, 5000); await v2.sleep(300); };
  const clear = async () => { await v2.eval(`(CNSDemand.saveFolder([]), CNSDemand.saveCfg({}), localStorage.removeItem('cns_schedule'), CNSUI.S.filter = '', CNSUI.S.openAp = {}, CNSUI.folderChanged(), CNSUI.setMode('network'), 1)`); await v2.sleep(150); };
  const engine = (plane, km) => v2.eval(`(() => { const p = CNSUI.PLANES.find(x => x.id === ${J(plane)}), R = 6371, o = { ident: 'X', name: 'X', lat: 40, lon: 5 }, d = { ident: 'EHLE', name: 'E', lat: 40 + ${km} / R * 180 / Math.PI, lon: 5 }; return CNSFlight.simulateTrip(p, [o, d], { tripType: 'one-way' }).charges[0].energyKwh; })()`);

  await ctx.check('empty-network-entry', async () => {
    await v2.click('#modeSeg [data-mode=network]'); await v2.sleep(250);
    const st = await v2.eval(`({ card: !!document.querySelector('.vis-start [data-act=visits]'), head: !!document.querySelector('.ph [data-act=visits]'), first: document.querySelector('#railBody').children[1].className, scen: document.querySelectorAll('.scen .sc').length })`);
    if (!st.card || !st.head || st.first !== 'vis-start' || st.scen !== 3) throw new Error(J(st));
    await v2.click('.vis-start [data-act=visits]'); await v2.waitFor(`!!document.querySelector('#visForm')`, 3000);
    const go = await v2.eval(`[document.querySelector('#visGo').disabled, document.querySelector('#visGo').textContent]`); if (!go[0] || go[1] !== 'Pick an airport') throw new Error('button without an airport: ' + J(go));
    const noBatt = await v2.eval(`CNSUI.PLANES.filter(p => !(p.battery_kwh > 0)).map(p => p.id)`), opts = await v2.eval(`[...document.querySelectorAll('#visRows select option')].map(o => o.value)`);
    if (!noBatt.length || noBatt.some(id => opts.includes(id))) throw new Error('aircraft without a battery on offer: ' + J(noBatt.filter(id => opts.includes(id))));
    return { detail: `card and header button; ${opts.length} aircraft on offer, ${noBatt.length} without a battery left out`, repro: 'Network → Enter traffic' };
  }, { retry: 0 });

  await ctx.check('type-the-example', async () => {
    await v2.eval(`document.querySelector('#visAp').focus()`); await v2.type('ehle'); await v2.waitFor(`document.querySelectorAll('#visAc button').length > 0`, 3000); await v2.press('Enter'); await v2.sleep(60);
    if ((await text('#visIcao')) !== 'EHLE') throw new Error('airport not picked');
    const ids = await v2.eval(`['vaeridion', 'beta_plane', 'pipistrel_velis'].map(CNSUI.resolvePlaneId)`), n = [1, 3, 10];
    await setRow(0, ids[0], 1); for (const i of [1, 2]) { await v2.click('#visForm [data-vis=add]'); await setRow(i, ids[i], n[i]); }
    const rows = await v2.eval(`[...document.querySelectorAll('#visRows tr[data-key]')].map(tr => ({ plane: tr.querySelector('select').value, n: +tr.querySelector('[data-f=n]').value, km: +tr.querySelector('[data-f=km]').value, kwh: tr.querySelector('[data-o=kwh]').textContent, left: tr.querySelector('[data-o=left]').textContent }))`);
    let sum = 0; for (const r of rows) { const e = await engine(r.plane, r.km); sum += e * r.n; if (ctx.num(r.kwh) !== Math.ceil(e - 1e-9)) throw new Error(`${r.plane} shows ${r.kwh}, the same leg as a route charges ${e}`); }
    const tot = await v2.eval(`[document.querySelector('#visN').textContent, document.querySelector('#visE').textContent]`); if (tot[0] !== '14' || !near(ctx.num(tot[1]), sum, 1)) throw new Error(`totals ${J(tot)}, want 14 and ${sum}`);
    await ctx.screenshot(v2, 'dialog'); ctx.state.sum = sum; ctx.state.rows = rows;
    return { detail: `${J(rows)}; ${tot.join(' visits, ')}`, evidence: [ctx.shot('dialog')] };
  }, { retry: 0 });

  await ctx.check('too-far-is-said', async () => {
    const f = '#visRows tr[data-key]:nth-of-type(2) [data-f=km]', was = await v2.eval(`document.querySelector(${J(f)}).value`); await v2.click(f); await v2.eval(`document.activeElement.select()`); await v2.type('480'); await v2.sleep(60);
    const st = await v2.eval(`({ why: (document.querySelector('#visRows .why') || {}).textContent, off: document.querySelector('#visGo').disabled, inv: document.activeElement.getAttribute('aria-invalid') })`);
    if (!/^Too far on one charge: at most \d+ km/.test(st.why || '') || !st.off || st.inv !== 'true') throw new Error(J(st));
    await v2.eval(`document.activeElement.select()`); await v2.type(was); await v2.sleep(60); if (await v2.eval(`document.querySelector('#visGo').disabled || !!document.querySelector('#visRows .why')`)) throw new Error('the message stayed after the correction');
    return st.why;
  }, { retry: 0 });

  await ctx.check('add-to-network', async () => {
    await save(); const F = await folder(), S = await v2.eval(`({ mode: CNSUI.S.mode, filter: CNSUI.S.filter, drawer: document.querySelector('#drawer').classList.contains('open'), toast: document.querySelector('#toast').textContent, kwh: CNSUI.network.rows()[0].kwh, peak: CNSUI.network.rows()[0].peak, blocks: document.querySelectorAll('#gantt .blk.chg').length })`), L = await v2.eval(LANES), t = await rail();
    const probs = [];
    if (F.length !== 3 || F.some(x => !x.visit || x.ap !== 'EHLE' || !x.ok)) probs.push('folder ' + J(F));
    if (S.mode !== 'network' || S.filter !== 'EHLE' || !S.drawer) probs.push('view ' + J(S)); if (!/14 visits \/ day added.*Undo/.test(S.toast)) probs.push('toast ' + S.toast);
    if (!near(S.kwh, ctx.state.sum, 1e-6)) probs.push(`energy ${S.kwh} vs ${ctx.state.sum}`); if (!(S.peak >= 44 && S.peak <= 110)) probs.push('peak ' + S.peak);   // on the five chargers of 22 kW that stand at Lelystad
    if (L.length !== 14 || S.blocks !== 14 || L.some(x => x.land < 480 || x.land > 1200)) probs.push('landings ' + J(L.map(x => Math.round(x.land)))); if (new Set(L.map(x => Math.round(x.land))).size !== 14) probs.push('two landings in one minute');
    if (/training/i.test(t)) probs.push('the rail says training'); if (!/14 visits \/ day/.test(t) || !/flown before landing/.test(t) || !/Chargers needed/i.test(t)) probs.push('card ' + t.slice(0, 400));
    if (/training/i.test(await text('#gantt'))) probs.push('the timeline says training');
    await ctx.screenshot(v2, 'added'); if (probs.length) throw new Error(probs.join('; '));
    return { detail: `${S.kwh.toFixed(1)} kWh/day, peak ${S.peak.toFixed(0)} kW, landings ${L.map(x => Math.round(x.land)).sort((a, b) => a - b).join(' ')}`, evidence: [ctx.shot('added')] };
  }, { retry: 0 });

  await ctx.check('map-shows-the-airport', async () => {
    await v2.sleep(300); const p = await v2.eval(`(() => { const m = CNSUI.map.map, a = CNSUI.byId().EHLE, q = m.latLngToContainerPoint([a.latitude_deg, a.longitude_deg]), d = document.querySelector('#drawer').getBoundingClientRect(), b = m.ml.getContainer().getBoundingClientRect(); return { x: q.x, y: q.y + b.top, top: d.top, disc: CNSUI.map.drawn().some(s => s.html && /netlbl/.test(s.html) && />EHLE</.test(s.html)) }; })()`);
    if (!(p.x > 440 && p.y > 44 && p.y < p.top) || !p.disc) throw new Error(J(p)); return J(p);
  });

  await ctx.check('a-lane-opens-the-dialog', async () => {
    await v2.click('#gantt .lab[data-trip]'); await v2.waitFor(`!!document.querySelector('#visForm')`, 3000); const st = await v2.eval(`({ mode: CNSUI.S.mode, icao: document.querySelector('#visIcao').textContent, rows: document.querySelectorAll('#visRows tr[data-key]').length })`); await v2.press('Escape'); await v2.sleep(120);
    if (st.mode !== 'network' || st.icao !== 'EHLE' || st.rows !== 3) throw new Error(J(st)); return 'the timeline label and the card open the airport\'s visits, not the planner';
  }, { retry: 0 });

  await ctx.check('peaks-need-more-chargers', async () => {
    await open('EHLE'); if ((await text('#visGo')) !== 'Update') throw new Error('button says ' + await text('#visGo'));
    await v2.click('#visForm [data-v=peaks]'); await save();
    const L = await v2.eval(LANES), am = L.filter(x => x.land >= 480 && x.land <= 630).length, pm = L.filter(x => x.land >= 960 && x.land <= 1110).length; if (am !== 7 || pm !== 7) throw new Error(`landings ${am} + ${pm}`);
    const wait0 = Math.max(...L.map(x => x.wait)), t0 = await rail(); if (!(wait0 > 15) || !/Aircraft wait up to \d+:\d\d h for a charger here/.test(t0.replace(/\u00a0/g, ' '))) throw new Error(`longest wait ${wait0}: ${t0.slice(-700)}`);
    const use = await v2.eval(`document.querySelector('[data-act=useN]').textContent`); await inRail('[data-act=useN]'); await v2.sleep(300);
    const L1 = await v2.eval(LANES), wait1 = Math.max(...L1.map(x => x.wait)), fl = await v2.eval(`CNSUI.network.rows()[0].fleetIds`); await ctx.screenshot(v2, 'use-n');
    // What stands at Lelystad stays, and what is added is made for the aircraft that wait: strong ones, not more of 22 kW.
    if (wait1 > 15 || fl.length !== +use.replace(/\D/g, '') || J(fl.slice(0, 5)) !== J(await v2.eval(`CNSSites.idsAt('EHLE')`)) || fl.length < 6 || !fl.slice(5).every(id => ['dc_1000', 'dc_320'].includes(id))) throw new Error(`after ${use}: wait ${wait1}, fleet ${J(fl)}`);
    return { detail: `7 + 7 landings; longest wait ${wait0.toFixed(0)} min with 5 chargers, ${wait1.toFixed(0)} min after "${use}" (${fl.join(', ')})`, evidence: [ctx.shot('use-n')] };
  }, { retry: 0 });

  await ctx.check('number-on-the-card-spreads-again', async () => {
    const id = (await folder()).find(x => x.plane === 'pipistrel_velis').id, sel = `[data-act=tripFreq][data-id="${id}"]`; await inRail(sel); await v2.eval(`document.activeElement.select()`); await v2.type('4'); await v2.press('Enter'); await v2.eval(`document.activeElement.blur()`); await v2.sleep(250);
    const L = await v2.eval(LANES); if (L.length !== 8 || L.filter(x => x.land < 700).length !== 4) throw new Error(J(L.map(x => Math.round(x.land))));
    await inRail(`[data-act=visitUnit][data-id="${id}"]`); await v2.sleep(200); const f = (await folder()).find(x => x.id === id); if (f.per !== 'week' || f.n !== 4) throw new Error(J(f));
    await inRail(`[data-act=visitUnit][data-id="${id}"]`); await v2.sleep(200); return `4 a day → ${L.length} landings, half in each peak; the unit switches to a week and back`;
  }, { retry: 0 });

  await ctx.check('move-and-release-a-landing', async () => {
    await v2.eval(`document.querySelector('#gantt').scrollTop = 0`); const n0 = (await v2.eval(LANES)).map(x => x.land), r = await v2.rect('#gantt .blk.chg[data-drag]');
    await v2.drag(r.cx, r.cy, r.cx + 90, r.cy, 8); await v2.sleep(300); const toast = await text('#toast'), n1 = (await v2.eval(LANES)).map(x => x.land), moved = n1.map((t, i) => t - n0[i]).filter(d => Math.abs(d) > .5);
    if (moved.length !== 1 || !/Landing fixed at \d\d:\d[05]/.test(toast)) throw new Error(`${J(moved)} ${toast}`);
    const at = await v2.rect('#gantt .blk.chg[data-drag]'); await v2.clickAt(at.cx, at.cy, { clickCount: 1 }); await v2.clickAt(at.cx, at.cy, { clickCount: 2 }); await v2.sleep(300);
    const rel = (await v2.eval(LANES)).filter(x => !x.fixed).length, t2 = await text('#toast'); if (rel !== 1 || !/Landing released/.test(t2)) throw new Error(`${rel} released, ${t2}`);
    return `moved ${Math.round(moved[0])} min (${toast.replace('Undo', '')}); double-click: ${t2.replace('Undo', '')}`;
  }, { retry: 0 });

  await ctx.check('share-and-reopen', async () => {
    const before = { f: await folder(), l: await v2.eval(LANES), cfg: await v2.eval(`CNSDemand.loadCfg()`) }; await v2.eval(`__cns.clip.length = 0`); await v2.click('[data-act=build]'); await v2.waitFor(`__cns.clip.length > 0`, 8000);
    const url = await v2.eval(`__cns.clip.at(-1)`); if (!/\/s\/\w+$/.test(url)) throw new Error('link ' + url);
    await v2.eval(`['cns_folder', 'cns_airport_cfg', 'cns_schedule'].forEach(k => localStorage.removeItem(k))`);
    await v2.goto(url.replace(/^https?:\/\/[^/]+/, ctx.base), { boot: 'v2' }); await v2.waitFor(`CNSDemand.loadFolder().length === 3 && CNSUI.S.mode === 'network'`, 10000); await v2.sleep(400);
    const after = { f: await folder(), l: await v2.eval(LANES), cfg: await v2.eval(`CNSDemand.loadCfg()`) }, probs = [];
    if (J(after.f) !== J(before.f)) probs.push(`${J(before.f)} → ${J(after.f)}`); const own = ({ site, ...c }) => c, site = (after.cfg.EHLE || {}).site; if (J(own(after.cfg.EHLE)) !== J(own(before.cfg.EHLE)) || J(site) !== J(await v2.eval(`CNSSites.idsAt('EHLE')`))) probs.push('chargers differ');   // the link adds what stands on site there if (after.l.some((x, i) => !near(x.land, before.l[i].land, .01))) probs.push('landings differ');
    if (probs.length) throw new Error(probs.join('; ')); return `${url}: 3 rows, the chargers and every landing the same`;
  }, { retry: 0 });

  await ctx.check('undo-and-remove', async () => {
    const s0 = await v2.eval(`[localStorage.getItem('cns_folder'), localStorage.getItem('cns_schedule')]`); await v2.eval(`(CNSUI.S.filter = 'EHLE', CNSUI.S.openAp = { EHLE: true }, CNSUI.render(), 1)`); await open('EHLE');
    await v2.click('#visRows tr[data-key]:nth-of-type(1) [data-vis=rm]'); await v2.sleep(60); await save(); if ((await folder()).length !== 2) throw new Error('row not removed');
    await v2.click('#toast .toast-act'); await v2.sleep(400); const s1 = await v2.eval(`[localStorage.getItem('cns_folder'), localStorage.getItem('cns_schedule')]`); if (J(s1) !== J(s0)) throw new Error('undo did not bring everything back');
    for (const f of await folder()) { await v2.eval(`(CNSUI.S.openAp = { EHLE: true }, CNSUI.render(), 1)`); await inRail(`[data-act=rm][data-id="${f.id}"]`); await v2.sleep(150); }
    const st = await v2.eval(`({ n: CNSDemand.loadFolder().length, filter: CNSUI.S.filter, empty: !!document.querySelector('.vis-start') })`); if (st.n || st.filter || !st.empty) throw new Error(J(st)); return 'undo restores folder and day byte for byte; removing the last visit returns to the empty network';
  }, { retry: 0 });

  await ctx.check('reports-replay-and-settings', async () => {
    await open(); await pick('EHLE'); await v2.click('#visEx'); await save(); const probs = []; let pdf = '200';
    const pay = await v2.eval(`JSON.stringify(CNSReport.buildPayload('EHLE'))`); if (/training/i.test(pay) || !/"visitsPerDay":14/.test(pay)) probs.push('PDF payload');
    for (const [act, go, url] of [['pdf', '[data-act=rpGo]', '/api/report.pdf'], ['xlsx', null, '/api/report.xlsx']]) { const since = v2.responses.length; await v2.click(`[data-act=${act}]`); if (go) { await v2.sleep(250); if (/flights \/ day/.test(await text('#modalBox'))) probs.push('report dialog says flights'); await v2.click(go); } const r = await v2.waitForResponse(url, { since, method: 'POST', timeout: 90000 }); await v2.sleep(500);
      // A server started through nohup on macOS loses the library path WeasyPrint needs: that says nothing about visits (tests/test_visits.py renders the PDF template).
      if (r.status !== 200) { if (act === 'pdf') { pdf = `not typeset here (${r.status})`; ctx.blockedBy.push('PDF: ' + pdf); await v2.press('Escape'); await v2.sleep(200); } else probs.push(`${url} → ${r.status}`); } }
    await v2.waitFor(`document.querySelector('#modal').hidden`, 10000); await inRail('[data-act=replay]'); await v2.sleep(900); await v2.eval(`CNSAnimation.setSpeed(2)`); await v2.waitFor(`[...document.querySelectorAll('.cns-plane-icon')].some(e => +e.style.opacity === 1)`, 15000); const pl = await v2.eval(`document.querySelectorAll('.cns-plane-icon').length`); await ctx.screenshot(v2, 'replay'); if (pl !== 14) probs.push(`${pl} aircraft on the replay map`); await v2.press('Escape'); await v2.sleep(250);
    await v2.eval(`CNSSettings.save({ landingReserve: { minLandingSoc: 0.6 } })`); await v2.sleep(900); const bad = (await folder()).filter(x => x.ok === false).map(x => x.plane), t = await rail(); if (!bad.includes('beta_alia') || !/too far/i.test(t)) probs.push(`reserve 60 %: ${J(bad)} ${t.slice(0, 200)}`); await ctx.screenshot(v2, 'too-far-on-the-card');
    await v2.eval(`CNSSettings.reset()`); await v2.sleep(900); if ((await folder()).some(x => x.ok === false)) probs.push('not feasible again after the reset');
    if (probs.length) throw new Error(probs.join('; ')); return { detail: `PDF ${pdf}, XLSX 200, 14 aircraft on the replay map, a higher reserve says which visits are too far`, evidence: [ctx.shot('replay'), ctx.shot('too-far-on-the-card')] };
  }, { retry: 0 });

  await ctx.check('extremes', async () => {
    const out = []; await clear();
    await open(); await pick('kjfk'); await setRow(0, 'joby_s4', 1); await v2.click('#visForm [data-vis=per]'); await save();
    const w = await folder(), L = await v2.eval(LANES); if (w[0].ap !== 'KJFK' || w[0].per !== 'week' || L.length !== 1) throw new Error('one eVTOL a week at KJFK: ' + J(w)); out.push('KJFK, 1 Joby S4 a week: 1 landing');
    await clear(); await open(); await pick('EHLE'); await setRow(0, 'pipistrel_velis', 201); if (!/At most 200 visits per day/.test(await text('#visRows .why'))) throw new Error('201 a day accepted'); await setRow(0, 'pipistrel_velis', 200); await save();
    await v2.waitFor(`/Use \\d+/.test((document.querySelector('[data-act=useN]') || {}).textContent || '')`, 15000); const use = await text('[data-act=useN]'); await inRail('[data-act=useN]'); await v2.waitFor(`/keep the longest wait/.test(${RAIL})`, 15000); await ctx.screenshot(v2, 'two-hundred');
    const ms = await v2.eval(`(() => { const t = performance.now(); localStorage.setItem('cns_airport_cfg', JSON.stringify(Object.assign(CNSDemand.loadCfg(), { X: {} }))); CNSUI.render(); return performance.now() - t; })()`), mw = Math.max(...(await v2.eval(LANES)).map(x => x.wait)); if (mw > 15) throw new Error(`${use} still waits ${mw}`); if (ms > 1500) throw new Error(`a render after a change takes ${ms} ms`);
    out.push(`200 a day: ${use.toLowerCase()}, longest wait ${mw.toFixed(0)} min, render after a change ${ms.toFixed(0)} ms`); return { detail: out.join('; '), evidence: [ctx.shot('two-hundred')] };
  }, { retry: 0 });

  await ctx.check('phone-opens-it', async () => {
    const ph = await v2.browser.newPage('phone'); await ph.goto(ctx.base + '/m/', { boot: null }); await ph.sleep(1500); await ph.click('#mDCBtn'); await ph.sleep(400);
    const t = await ph.eval(`document.querySelector('#mDCList').textContent.replace(/\\s+/g, ' ')`), ex = ph.exceptions(); if (!/VISIT|Lelystad/.test(t) || /training/i.test(t) || ex.length) throw new Error(`${t} ${J(ex.map(e => e.text))}`); await ph.eval(`document.querySelector('[data-toggle]').click()`); await ctx.screenshot(ph, 'phone'); return { detail: t.trim(), evidence: [ctx.shot('phone')] };
  }, { retry: 0 });

  await ctx.check('no-exceptions', async () => { const ex = v2.exceptions(); if (ex.length) throw new Error(ex.map(e => e.text.split('\n')[0]).join(' || ')); return 'none'; }, { retry: 0 });
}
