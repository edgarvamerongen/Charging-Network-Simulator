/* tests/ui/scenarios/live.mjs — live charger status (static/ui/live.js + charger_status.py) end to end.
   The provider is a stub started here on the harness port + 900, where tests/ui/server.sh points CNS_TAP_BASE; the server
   keeps an answer 1 s (CNS_LIVE_CACHE_S) instead of a minute. Walks the chargers from free through in use, out of order,
   provider down and recovery, and reads the pin, its popup, the Plan line, the result and the airport card each time.
   `poll()` stands in for the minute: it is the page's own request, asked for now. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const component = 'live';
export const module = 'map';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'tap');
const answer = f => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
const LINE = '#railBody [data-lv=route][data-id=EHLE]', PIN = '.nrg-pin:has([data-id=EHLE])', POP = '.cnsgl-popup';

export default async function run(ctx) {
  // ---- the stub provider ----
  const tap = { hits: 0, dead: false, over: {} };   // over: charger id -> status
  const srv = http.createServer((q, r) => { tap.hits++;
    if (tap.dead) { r.writeHead(500); r.end('{"message":"down"}'); return; }
    const list = answer(q.url.includes('loc_08d6dc6981c04dea8b3ff7cac5e83193') ? 'lelystad.chargers.json' : 'denhelder.chargers.json');
    list.forEach(c => { if (tap.over[c.id]) c.connectors[0].status = tap.over[c.id]; });
    r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(list)); });
  const port = +new URL(process.env.CNS_TAP_BASE || `http://127.0.0.1:${+new URL(ctx.base).port + 900}`).port;
  await new Promise((ok, no) => { srv.once('error', no); srv.listen(port, '127.0.0.1', ok); });
  ctx.cleanup(() => new Promise(ok => { srv.closeAllConnections(); srv.close(ok); }));

  const v2 = await ctx.v2Page();
  const text = sel => v2.eval(`(function(){ const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText.replace(/\\s+/g, ' ').trim() : null; })()`);
  const markOf = sel => v2.eval(`(function(){ const e = document.querySelector(${JSON.stringify(sel + ' .lv-m')}); return e ? e.getAttribute('class').replace('lv-m ', '') : null; })()`);
  const poll = async () => { await v2.sleep(1100); await v2.eval('CNSUI.live.load()'); };
  const is = (got, want, what) => { if (got !== want) throw new Error(`${what}: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); };
  const has = (got, want, what) => { if (!String(got).includes(want)) throw new Error(`${what}: ${JSON.stringify(got)} lacks ${JSON.stringify(want)}`); };
  const seen = async () => ({ pin: await markOf(PIN), title: await v2.eval(`document.querySelector('${PIN}').closest('.cnsgl-icon').title`), line: await text(LINE) });

  await ctx.check('free-on-the-pin-and-in-plan', async () => {
    await v2.waitFor(`!!document.querySelector('${PIN} .lv-m')`, 8000);
    const s = await seen();
    is(s.pin, 'free', 'pin mark'); is(s.title, 'Lelystad Airport: 2 of 2 aircraft chargers free now', 'pin title');
    is(s.line, 'EHLE 2 of 2 aircraft chargers free now CCS2 · 22 kW', 'Plan line');
    const marks = await v2.eval(`document.querySelectorAll('.nrg-pin .lv-m').length`); is(marks, 1, 'pins with a mark');   // Den Helder has car chargers only
    await ctx.screenshot(v2, 'plan-free'); return { detail: JSON.stringify(s), evidence: [ctx.shot('plan-free')] };
  });

  await ctx.check('popup-lists-chargers-by-use', async () => {
    await v2.eval(`(CNSUI.map.map.setView([52.45, 5.4], 9), 1)`); await v2.waitForMapRender();
    await v2.click(PIN + ' .head'); await v2.waitFor(`!!document.querySelector('${POP} [data-lv=rows]')`, 3000);
    const t = await text(POP); await ctx.screenshot(v2, 'popup-free');
    for (const w of ['AIRCRAFT GA Terminal', 'Plug 1 · CCS2 22 kW Free', 'Plug 2 · CCS2 22 kW Free', 'AIRPORT VEHICLES', 'GSE Charger · CCS2 22 kW Free', 'NO LIVE STATUS Mobile Charger · GB/T 22 kW', 'Live from Tap Electric, updated ']) has(t, w, 'popup');
    return { detail: t, evidence: [ctx.shot('popup-free')] };
  }, { retry: 0 });

  await ctx.check('open-popup-follows-in-place', async () => {
    await v2.eval(`(window.__pop = document.querySelector('${POP}'), 1)`);
    tap.over = { Lelystad_1: 'CHARGING' }; await poll();
    has(await text(POP), 'Plug 1 · CCS2 22 kW In use', 'popup'); is(await v2.eval(`window.__pop === document.querySelector('${POP}') && window.__pop.isConnected`), true, 'the same popup');
    const s = await seen(); is(s.pin, 'free', 'pin'); is(s.line, 'EHLE 1 of 2 aircraft chargers free now CCS2 · 22 kW', 'Plan line');
    tap.over = { Lelystad_1: 'CHARGING', Lelystad_2: 'OCCUPIED' }; await poll();
    const b = await seen(); is(b.pin, 'busy', 'pin'); is(b.line, 'EHLE No aircraft charger free now (2 in use) CCS2 · 22 kW', 'Plan line');   // the free GSE charger does not count
    await ctx.screenshot(v2, 'popup-busy'); await v2.closePopups();
    return { detail: JSON.stringify([s, b]), evidence: [ctx.shot('popup-busy')] };
  }, { retry: 0 });

  await ctx.check('a-poll-leaves-the-field-being-typed-in-alone', async () => {
    await v2.click('[data-ac=dest]'); await v2.eval(`document.querySelector('[data-ac=dest]').select()`); await v2.type('Den Hel');
    tap.over = { Lelystad_1: 'CHARGING' }; await poll();
    const f = await v2.eval(`({ v: document.activeElement.value, ac: document.activeElement.dataset.ac, at: document.activeElement.selectionStart, list: document.querySelector('#ac-dest').classList.contains('open') })`);
    is(JSON.stringify(f), JSON.stringify({ v: 'Den Hel', ac: 'dest', at: 7, list: true }), 'the field'); is(await text(LINE), 'EHLE 1 of 2 aircraft chargers free now CCS2 · 22 kW', 'Plan line');
    return JSON.stringify(f);
  }, { retry: 0 });

  await ctx.check('den-helder-never-offers-aircraft-chargers', async () => {
    await v2.press('ArrowDown'); await v2.press('Enter'); await v2.waitFor(`CNSUI.S.dest && CNSUI.S.dest.ident === 'EHKD'`, 3000);
    const t = await text('#railBody .sec:has(.os-why)'); has(t, 'EHKD: aircraft chargers under construction. Planned with:', 'Plan, the charger section'); is(await v2.eval(`document.querySelectorAll('#railBody [data-id=EHKD]').length`), 0, 'live lines about its car chargers in the form');
    await ctx.screenshot(v2, 'plan-ehkd');
    const sim = await ctx.v2Simulate(v2); if (sim.err) throw new Error(sim.err);
    is(await text('#railBody > .lv-route'), 'EHLE 1 of 2 aircraft chargers free now CCS2 · 22 kW EHKD Aircraft chargers under construction Cars, landside: 5 of 6 free now', 'result');
    await ctx.screenshot(v2, 'result-ehkd');
    await v2.eval(`(CNSUI.map.map.setView([52.8, 4.9], 9), 1)`); await v2.waitForMapRender(); await v2.click('.nrg-pin.construction .head'); await v2.waitFor(`!!document.querySelector('${POP} [data-lv=rows]')`, 3000);
    const p = await text(POP); await ctx.screenshot(v2, 'popup-ehkd'); await v2.closePopups();
    for (const w of ['AIRCRAFT, UNDER CONSTRUCTION Mobile Aircraft Charger · GB/T 22 kW CARS, LANDSIDE Hangar 5 ZPR302108 · AC 22 kW Free', 'ZPR303189 · AC 22 kW In use']) has(p, w, 'popup');
    return { detail: p, evidence: ['plan-ehkd', 'result-ehkd', 'popup-ehkd'].map(ctx.shot) };
  }, { retry: 0 });

  await ctx.check('airport-card', async () => {
    await v2.click('[data-act=add]'); await v2.waitFor(`CNSUI.S.mode === 'network'`, 5000);
    await v2.click('.ap[data-ap=EHLE] > button'); is(await text('.ap[data-ap=EHLE] .lv-pane'), 'ON SITE 1 of 2 aircraft chargers free now CCS2 · 22 kW', 'EHLE card'); await ctx.screenshot(v2, 'card-ehle');
    await v2.click('.ap[data-ap=EHKD] > button'); is(await text('.ap[data-ap=EHKD] .lv-pane'), 'ON SITE Aircraft chargers under construction Cars, landside: 5 of 6 free now', 'EHKD card'); await ctx.screenshot(v2, 'card-ehkd');
    const live = await v2.eval(`CNSUI.live.paneHtml('EHTE') + '|' + CNSUI.live.paneHtml('EDDF')`); has(live, 'No live status from this site', 'EHTE card'); is(live.endsWith('|'), true, 'nothing for an airport that is no NRG2FLY site');
    return { evidence: ['card-ehle', 'card-ehkd'].map(ctx.shot) };
  }, { retry: 0 });

  await ctx.check('out-of-order', async () => {
    tap.over = { Lelystad_1: 'OUTOFORDER', Lelystad_2: 'FAULTED' }; await poll(); await v2.click('.ap[data-ap=EHLE] > button');
    is(await text('.ap[data-ap=EHLE] .lv-pane'), 'ON SITE No aircraft charger free now (2 out of order) CCS2 · 22 kW', 'card'); is(await markOf(PIN), 'down', 'pin');
    await ctx.screenshot(v2, 'card-down'); return { evidence: [ctx.shot('card-down')] };
  }, { retry: 0 });

  await ctx.check('provider-down-then-recovery', async () => {
    tap.over = {}; await poll(); is(await markOf(PIN), 'free', 'pin'); const at = /updated (\d\d:\d\d)/.exec(await v2.eval(`document.querySelector('.ap[data-ap=EHLE] .lv-pane').title`))[1];
    tap.dead = true; await poll();
    is(await text('.ap[data-ap=EHLE] .lv-pane'), `ON SITE Last known at ${at}: 2 of 2 aircraft chargers free CCS2 · 22 kW`, 'card, stale'); is(await markOf(PIN), 'free old', 'pin, stale'); await ctx.screenshot(v2, 'card-stale');
    // Sixteen minutes on the page's own clock, with our own server out of reach too: it stops saying anything.
    await v2.eval(`(window.__now = Date.now, window.__fetch = window.fetch, Date.now = () => window.__now() + 16 * 60000, window.fetch = async () => { throw new TypeError('offline'); }, 1)`); await poll();
    is(await text('.ap[data-ap=EHLE] .lv-pane'), 'ON SITE Live status unavailable', 'card, given up'); is(await markOf(PIN), 'none', 'pin, given up'); await ctx.screenshot(v2, 'card-unavailable');
    tap.dead = false; await v2.eval(`(Date.now = window.__now, window.fetch = window.__fetch, 1)`); await poll();
    is(await text('.ap[data-ap=EHLE] .lv-pane'), 'ON SITE 2 of 2 aircraft chargers free now CCS2 · 22 kW', 'card, back'); is(await markOf(PIN), 'free', 'pin, back');
    is(await v2.eval(`document.querySelector('#toast').classList.contains('show')`), false, 'a toast');
    return { evidence: ['card-stale', 'card-unavailable'].map(ctx.shot) };
  }, { retry: 0 });

  await ctx.check('asks-again-after-a-minute-and-on-return-only-when-shown', async () => {
    const asks = () => v2.responses.filter(r => r.url.endsWith('/api/charger-status')).length;
    const back = ms => v2.eval(`(function(){ const t = Date.now; Date.now = () => t() + ${ms}; document.dispatchEvent(new Event('visibilitychange')); setTimeout(() => { Date.now = t; }, 50); return 1; })()`);
    await v2.eval('CNSUI.live.load()'); await v2.sleep(300); const a = asks();
    await back(30000); await v2.sleep(400); is(asks(), a, 'requests after half a minute');
    await back(61000); await v2.sleep(400); is(asks(), a + 1, 'requests on return after a minute');
    // The layer off: no pins, and with no card or line on screen nobody asks.
    const layer = async () => { await v2.click('#mapBtn'); await v2.click('#nrgChargerToggle'); await v2.click('#mapBtn'); };
    await layer(); is(await v2.eval(`document.querySelectorAll('.nrg-pin').length`), 0, 'pins');
    is(await text('.ap[data-ap=EHLE] .lv-pane'), 'ON SITE 2 of 2 aircraft chargers free now CCS2 · 22 kW', 'the card without the layer');
    await v2.click('.ap[data-ap=EHLE] > button'); await v2.eval(`(document.querySelectorAll('[data-lv]').forEach(e => e.remove()), 1)`);
    const n = asks(); await back(61000); await v2.sleep(400); is(asks(), n, 'requests with nothing to show');
    await layer(); await v2.waitFor(`!!document.querySelector('${PIN} .lv-m')`, 3000);
    return `${a} requests so far, one more after a minute away, none with nothing to show`;
  }, { retry: 0 });

  await ctx.check('no-exceptions', async () => { const e = v2.exceptions(); if (e.length) throw new Error(JSON.stringify(e).slice(0, 400)); return `${tap.hits} requests to the stub`; });
}
