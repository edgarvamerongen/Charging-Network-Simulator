/* The charger that stands at the airport, end to end with real clicks and typing: Frankfurt to Lelystad on the 22 kW there,
   another charger chosen and given back, a return with two different chargers, the airport card, a link opened where Lelystad
   has another power, a power that changes under an open plan, expected traffic and what to add for it, Den Helder, the built-in
   scenarios and the phone page. Tap Electric is a stub on the harness port + 900 (see scenarios/live.mjs). */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const component = 'onsite';
export const module = 'plan';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'tap'), J = v => JSON.stringify(v);
const must = (ok, msg) => { if (!ok) throw new Error(msg); }, is = (got, want, what) => must(J(got) === J(want), `${what}: ${J(got)}, wanted ${J(want)}`);

export default async function run(ctx) {
  const tap = { kw: null };   // the power Plug 1 and Plug 2 report; null = as recorded (21.6 and 22.1 kW)
  const srv = http.createServer((q, r) => { const list = JSON.parse(fs.readFileSync(path.join(FIX, q.url.includes('loc_08d6') ? 'lelystad.chargers.json' : 'denhelder.chargers.json'), 'utf8'));
    if (tap.kw) list.filter(c => /^Lelystad_[12]$/.test(c.id)).forEach(c => c.connectors.forEach(k => { k.powerWatt = tap.kw * 1000; }));
    r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(J(list)); });
  const port = +new URL(process.env.CNS_TAP_BASE || `http://127.0.0.1:${+new URL(ctx.base).port + 900}`).port;
  await new Promise((ok, no) => { srv.once('error', no); srv.listen(port, '127.0.0.1', ok); });
  ctx.cleanup(() => new Promise(ok => { srv.closeAllConnections(); srv.close(ok); }));

  const v2 = await ctx.v2Page(), page = p => p || v2;
  const text = (sel, p) => page(p).eval(`(function(){ const e = document.querySelector(${J(sel)}); return e ? e.innerText.replace(/\\s+/g, ' ').trim() : null; })()`);
  const poll = async (kw, p) => { tap.kw = kw; await page(p).sleep(1100); await page(p).eval('CNSUI.live.load()'); await page(p).sleep(250); };
  const see = (sel, p) => page(p).eval(`(document.querySelector(${J(sel)}).scrollIntoView({ block: 'center' }), 1)`);
  const airport = async (slot, name, ident) => { await see(`[data-ac=${slot}]`); await v2.click(`[data-ac=${slot}]`); await v2.eval(`document.querySelector('[data-ac=${slot}]').select()`); await v2.type(name); await v2.press('Enter'); await v2.waitFor(`(CNSUI.S.${slot} || {}).ident === '${ident}'`, 4000); await v2.sleep(150); };   // the field takes the focus again a moment after the pick
  const row = (ident, p) => text(`.os-row:has([data-id=${ident}])`, p);
  const sim = async () => { const r = await ctx.v2Simulate(v2); must(!r.err, r.err); return v2.eval(`({ min: CNSUI.S.profile.charges.map(c => [c.ident, Math.round(c.powerKw), Math.round(c.chargeMin)]), head: document.querySelector('.rh2 .m').innerText })`); };
  const press = async (sel, p) => { await see(sel, p); await page(p).click(sel); await page(p).sleep(150); };

  await ctx.check('frankfurt-to-lelystad-uses-the-22-kw-that-stands-there', async () => {
    await v2.waitFor(`CNSUI.live.view('EHLE') && CNSUI.live.view('EHLE').state === 'live'`, 8000); await airport('origin', 'EDDF', 'EDDF'); await airport('dest', 'EHLE', 'EHLE');
    is(await row('EHLE'), 'EHLE On site: CCS2 22 kW, 2 of 2 free now Choose another', 'row'); is(await v2.eval(`document.querySelectorAll('.chg').length`), 0, 'charger cards');
    is(await v2.eval(`document.querySelectorAll('[data-lv][data-id=EHLE]:not(.lv-pin)').length`), 1, 'the live status stands once in the form'); await see('.os-row'); await ctx.screenshot(v2, 'form');
    const r = await sim(); is(r.min[0].slice(0, 2), ['EHLE', 22], 'charge'); must(r.min[0][2] > 540, 'nine hours and more: ' + r.min[0][2]); must(r.head.endsWith('· On site CCS2 22 kW'), r.head);
    await press('[data-acc=charging] > button'); must((await text('[data-acc=charging] table')).includes('EHLE Lelystad terminal On site CCS2 22 kW'), await text('[data-acc=charging] table')); await press('[data-acc=calc] > button'); must(/Charge 1\d\d kWh at 22 kW/.test(await text('.calc')), await text('.calc'));
    await ctx.screenshot(v2, 'result'); ctx.state.slow = r.min[0][2]; return { detail: `${r.min[0][2]} min at 22 kW; ${r.head}`, evidence: [ctx.shot('form'), ctx.shot('result')] };
  }, { retry: 0 });

  await ctx.check('choose-another-and-back', async () => {
    await v2.click('[data-act=edit]'); await press('[data-act=siteChoose]'); is(await v2.eval(`document.querySelector('.os-cards .chg.on').dataset.id`), 'site_ccs2_22', 'the one on site is picked, and first'); await see('.os-cards'); await ctx.screenshot(v2, 'choose');
    await press('.os-cards [data-id=dc_320]'); is(await row('EHLE'), 'EHLE Beta Cube 320 kW, your choice Change On site: CCS2 22 kW Use the one on site', 'row'); is(await v2.eval(`document.activeElement.dataset.act + ' ' + document.activeElement.dataset.ap`), 'siteChoose EHLE', 'focus'); await ctx.screenshot(v2, 'chosen');
    const r = await sim(); is(r.min[0].slice(0, 2), ['EHLE', 320], 'charge'); must(r.min[0][2] < 90 && r.head.endsWith('· Beta Cube 320 kW'), J(r)); must((await v2.eval(`document.querySelector('[data-acc=charging] table').textContent`)).includes('Beta Cube 320 kW, your choice'), 'the table does not say whose choice');
    await v2.click('[data-act=edit]'); await press('[data-act=siteBack]'); is(await row('EHLE'), 'EHLE On site: CCS2 22 kW, 2 of 2 free now Choose another', 'row'); const back = await sim(); is(back.min[0][2], ctx.state.slow, 'minutes'); return { detail: `${r.min[0][2]} min at 320 kW`, evidence: [ctx.shot('choose'), ctx.shot('chosen')] };
  }, { retry: 0 });

  await ctx.check('another-aircraft-starts-on-the-rule', async () => {
    const plane = async id => { await see('[data-act=pick]'); await v2.click('[data-act=pick]'); await v2.sleep(200); await press(`.hangar [data-id=${id}]`); await v2.sleep(200); };
    await v2.click('[data-act=edit]'); await press('[data-act=siteChoose]'); await press('.os-cards [data-id=dc_320]'); must((await row('EHLE')).includes('your choice'), await row('EHLE')); await plane('pipistrel_velis'); await airport('origin', 'EHLE', 'EHLE'); await press('[data-seg=trip] [data-v=training]');
    is(await row('EHLE'), 'EHLE On site: GB/T 22 kW Choose another', 'row'); const r = await sim(); is(r.min[0].slice(0, 2), ['EHLE', 22], 'charge'); is(await v2.eval(`document.querySelectorAll('#railBody .lv-route [data-id=EHLE]').length`), 0, 'no line about the CCS2 chargers'); await ctx.screenshot(v2, 'velis');
    await v2.click('[data-act=edit]'); await plane('beta_alia'); await press('[data-seg=trip] [data-v=one-way]'); await airport('origin', 'EDDF', 'EDDF'); is(await row('EHLE'), 'EHLE On site: CCS2 22 kW, 2 of 2 free now Choose another', 'row'); await sim(); is(await v2.eval(`document.querySelectorAll('#railBody .lv-route [data-id=EHLE]').length`), 1, 'the Alia reads their status'); return { evidence: [ctx.shot('velis')] };
  }, { retry: 0 });

  await ctx.check('a-return-with-two-different-chargers', async () => {
    await v2.click('[data-act=edit]'); await airport('origin', 'EHLE', 'EHLE'); await airport('dest', 'EDDF', 'EDDF'); await press('[data-seg=trip] [data-v=retour]');
    is(await row('EHLE'), 'EHLE On site: CCS2 22 kW, 2 of 2 free now Choose another', 'row'); is(await text('.os-why'), 'EDDF: no charger known. Planned with:', 'the others'); is(await v2.eval(`document.querySelector('.chg.on').dataset.id`), 'dc_320', 'the assumed one'); await see('.os-why'); await ctx.screenshot(v2, 'return-form');
    const r = await sim(); is(r.min.map(x => x.slice(0, 2)), [['EDDF', 320], ['EHLE', 22]], 'charges'); must(!/kW/.test(r.head), 'no single charger in the header: ' + r.head); await press('[data-acc=charging] > button'); await press('[data-acc=calc] > button'); const t = await text('[data-acc=charging]'), c = await text('.calc');
    must(t.includes('2 kinds of charger') && t.includes('Beta Cube 320 kW, assumed') && t.includes('On site CCS2 22 kW'), t); must(/Charge \d+ kWh at 320 kW \(EDDF\) \+ \d+ kWh at 22 kW \(EHLE\)/.test(c), c); await ctx.screenshot(v2, 'return-result'); return { detail: c, evidence: [ctx.shot('return-form'), ctx.shot('return-result')] };
  }, { retry: 0 });

  await ctx.check('the-power-changes-under-an-open-plan', async () => {
    const before = await v2.eval('CNSUI.S.profile.totals.chargeMin'); await v2.eval(`(document.querySelector('[data-act=edit]').focus(), 1)`); await poll(60); is(await text('#toast'), 'EHLE: the charger is now 60 kW', 'toast');
    const s = await v2.eval(`({ min: CNSUI.S.profile.totals.chargeMin, rail: CNSUI.S.rail, f: document.activeElement.dataset.act, shown: document.querySelector('[data-acc=charging]').textContent })`); must(s.min < before * 0.6 && s.shown.includes('On site CCS2 60 kW'), J(s)); is([s.rail, s.f], ['result', 'edit'], 'the same screen, the same focus'); await ctx.screenshot(v2, 'power-60');
    // The next page is asked while somebody types an airport: the row follows, the field is left alone.
    await v2.click('[data-act=edit]'); await see('[data-ac=dest]'); await v2.click('[data-ac=dest]'); await v2.type('x'); await poll(null); is(await v2.eval(`({ v: document.activeElement.value.slice(-1), ac: document.activeElement.dataset.ac })`), { v: 'x', ac: 'dest' }, 'the field'); await v2.press('Escape');
    is(await v2.eval(`CNSUI.onsite.kwAt('EHLE')`), 22, 'power'); return { detail: `${Math.round(before)} → ${Math.round(s.min)} min`, evidence: [ctx.shot('power-60')] };
  }, { retry: 0 });

  await ctx.check('in-the-network-the-card-says-what-stands-there', async () => {
    await v2.eval(`(document.activeElement.blur(), 1)`); await v2.sleep(300); await sim(); await v2.click('[data-act=add]'); await v2.waitFor(`CNSUI.S.mode === 'network'`, 5000); await v2.click('.ap[data-ap=EHLE] > button'); await v2.sleep(200);
    const fleet = () => v2.eval(`CNSUI.network.rows().find(a => a.ident === 'EHLE').fleetIds`), site = ['site_ccs2_22', 'site_ccs2_22', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22']; is(await fleet(), site, 'chargers'); is(await text('.ap[data-ap=EHLE] .os-src'), 'On site today', 'heading'); is(await v2.eval(`CNSUI.network.rows().find(a => a.ident === 'EHLE').peakKw`), 22, 'peak'); await ctx.screenshot(v2, 'card');
    await press('.ap[data-ap=EHLE] [data-act=fleetAdd]'); is(await fleet(), [...site, 'dc_320'], 'one more: the charger made for the aircraft'); is(await text('.ap[data-ap=EHLE] .os-src'), 'Changed by you Back to what is on site', 'heading'); await see('.ap[data-ap=EHLE] .fleet'); await ctx.screenshot(v2, 'card-changed');
    await press('.ap[data-ap=EHLE] [data-act=fleetSite]'); is([await fleet(), await text('.ap[data-ap=EHLE] .os-src'), await text('#toast')], [site, 'On site today', 'EHLE: back to what is on siteUndo'], 'back'); await v2.click('#toast .toast-act'); await v2.sleep(150); is(await fleet(), [...site, 'dc_320'], 'Undo');
    await press('.ap[data-ap=EHLE] .slot:last-child [data-act=fleetRm]'); is(await text('.ap[data-ap=EHLE] .os-src'), 'On site today', 'the added one taken away again: nothing changed'); await v2.click('.ap[data-ap=EDDF] > button'); await v2.sleep(150); is(await text('.ap[data-ap=EDDF] .os-src'), 'Assumed', 'an airport without a known charger');
    return { evidence: [ctx.shot('card'), ctx.shot('card-changed')] };
  }, { retry: 0 });

  await ctx.check('a-link-shows-the-senders-numbers-where-the-power-is-another', async () => {
    const clip = async act => { await v2.eval(`(__cns.clip.length = 0, 1)`); await press(act); await v2.waitFor(`__cns.clip.length > 0`, 8000); return (await v2.eval(`__cns.clip.at(-1)`)).replace(/^https?:\/\/[^/]+/, ctx.base); };
    const DAY = `CNSScheduler.runGlobal().lanes.map(L => L.rotations.map(r => [+r.takeoff.toFixed(3), +r.end.toFixed(3), r.phases.map(p => +p.power.toFixed(3))]))`, build = await clip('[data-act=build]'), day = await v2.eval(DAY); await press('.ap[data-ap=EDDF] [data-act=openTrip]'); await v2.waitFor(`!!CNSUI.S.result`, 8000); await v2.sleep(300);
    const route = await clip('#railFoot [data-act=share]'), want = await v2.eval(`document.querySelector('.stats').innerText`); tap.kw = 90; await v2.sleep(1100);
    const to = await ctx.v2Page(); await to.goto(route, { boot: 'v2' }); await to.waitFor(`!!CNSUI.S.result && CNSUI.live.view('EHLE').state === 'live'`, 15000); await to.sleep(500);
    is(await to.eval(`document.querySelector('.stats').innerText`), want, 'the same figures'); is(await text('.os-notes', to), 'EHLE is planned as in the link. There now: 2 × CCS2 90 kW, 3 × GB/T 22 kW. Use what stands there now', 'note'); await ctx.screenshot(to, 'link'); await press('[data-act=siteNow]', to);
    must((await to.eval(`CNSUI.S.profile.charges.at(-1).powerKw`)) === 90 && (await text('.os-notes', to)) === null, 'not on 90 kW: ' + await text('.os-notes', to));
    await to.goto(build, { boot: 'v2' }); await to.waitFor(`CNSUI.S.mode === 'network' && CNSDemand.loadFolder().length === 1`, 15000); await to.sleep(1200); is(await to.eval(DAY), day, 'the sender\'s day'); await to.eval(`(CNSUI.S.openAp = { EHLE: true }, CNSUI.render(), 1)`);
    is([await text('.ap[data-ap=EHLE] .os-src', to), await text('.ap[data-ap=EHLE] .os-now', to)], ['On site, as in the link', 'There now: 2 × CCS2 90 kW, 3 × GB/T 22 kW. Use what stands there now'], 'card'); await see('.ap[data-ap=EHLE] .fleet', to); await ctx.screenshot(to, 'link-card');
    await press('.ap[data-ap=EHLE] [data-act=fleetNow]', to); is(await to.eval(`CNSUI.network.rows().find(a => a.ident === 'EHLE').peakKw`), 90, 'peak'); must(!to.exceptions().length, J(to.exceptions().slice(0, 2))); await to.browser.close(); await poll(null); return { detail: want.replace(/\s+/g, ' '), evidence: [ctx.shot('link'), ctx.shot('link-card')] };
  }, { retry: 0 });

  await ctx.check('expected-traffic-says-which-chargers-and-what-to-add', async () => {
    await v2.eval(`(CNSUI.setMode('network'), 1)`); await press('[data-act=clear]'); await v2.eval(`(CNSUI.setMode('network'), 1)`); await press('.vis-start [data-act=visits]'); await v2.click('#visAp'); await v2.type('EHSE'); await v2.press('Enter'); await v2.sleep(200);
    is(await text('#visCh'), 'On site at EHSE: 1 × GB/T 22 kW. The plug at EHSE is GB/T, the Alia CX300 has CCS. Check for an adapter or change the chargers on the airport card.', 'Breda'); await ctx.screenshot(v2, 'traffic-breda');
    await v2.click('#visAp'); await v2.eval(`document.querySelector('#visAp').select()`); await v2.type('EHLE'); await v2.press('Enter'); await v2.sleep(200); is(await text('#visCh'), 'On site at EHLE: 2 × CCS2 22 kW, 3 × GB/T 22 kW.', 'Lelystad'); await v2.click('#visRows [data-f=n]'); await v2.eval(`document.querySelector('#visRows [data-f=n]').select()`); await v2.type('6'); await ctx.screenshot(v2, 'traffic'); await v2.click('#visGo'); await v2.sleep(900);
    const need = await text('.size-rec'); must(/^Add [12] × Beta Cube 320 kW: the (longest wait stays under 15 min|last charge then ends at)/.test(need), need); must(/5 NOW 6/.test(await text('.size')), await text('.size')); await see('.size'); await ctx.screenshot(v2, 'needed'); await press('[data-act=useN]'); await v2.sleep(500);
    const f = await v2.eval(`CNSUI.network.rows()[0].fleetIds`); is(f.slice(0, 5), ['site_ccs2_22', 'site_ccs2_22', 'site_gbt_22', 'site_gbt_22', 'site_gbt_22'], 'what stands there stays'); must(f.length > 5 && f.slice(5).every(id => id === 'dc_320'), J(f)); return { detail: need, evidence: ['traffic-breda', 'traffic', 'needed'].map(ctx.shot) };
  }, { retry: 0 });

  await ctx.check('breda-one-small-charger-with-another-plug', async () => {
    const traffic = async list => { await v2.eval(`(CNSUI.setMode('network'), 1)`); await press('.ph [data-act=focus]'); await press('[data-act=clear]'); await v2.eval(`(CNSUI.setMode('network'), 1)`); await press('.vis-start [data-act=visits]'); await v2.click('#visAp'); await v2.type('EHSE'); await v2.press('Enter'); await v2.sleep(200); await list(); await v2.click('#visGo'); await v2.waitFor(`!!document.querySelector('.size-rec') && !document.querySelector('.size.wait')`, 15000); await v2.sleep(300); };
    await traffic(async () => {}); const warn = 'The plug at EHSE is GB/T, the Alia CX300 has CCS. Check for an adapter or add another charger.'; is(await text('.ap[data-ap=EHSE] .os-warn'), warn, 'card'); must(/keeps the longest wait under 15 min, but the plug does not fit the Alia CX300\./.test(await text('.size-rec')), await text('.size-rec')); await see('.ap[data-ap=EHSE] .os-warn'); await ctx.screenshot(v2, 'breda-card');
    await traffic(async () => { await press('#visEx'); await press('#visForm [data-v=peaks]'); }); const need = await text('.size-rec'), n = [...need.matchAll(/(\d+) × /g)].reduce((t, m) => t + +m[1], 0); must(/^Add 1 × Vaeridion 1 MW/.test(need) && n <= 3, need); const ends = /Last charge ends (.*?) Peak/.exec(await text('.size table'))[1]; must(/^([01]\d|2[0-3]):\d\d \+[1-9] /.test(ends) && !/(2[4-9]|[3-9]\d):/.test(ends), 'times of day: ' + ends); await see('.size'); await ctx.screenshot(v2, 'breda-needed');
    return { detail: `${need} Last charge ends ${ends}`, evidence: [ctx.shot('breda-card'), ctx.shot('breda-needed')] };
  }, { retry: 0 });

  await ctx.check('a-link-with-a-hostile-charger-does-no-harm', async () => {
    const pt = (i, la, lo) => ({ i, n: i, la, lo }), state = { v: 1, k: 'build', fl: [{ id: 'a', p: 'beta_alia', c: 'dc_320', t: 'one-way', fn: 1, fu: 'day', cr: 1, o: pt('EDDF', 50.03, 8.57), d: pt('EHLE', 52.46, 5.52) }], cfg: { EHLE: { chargers: ['site_ccs2_22', 'site_constructor_22'], site: ['site_constructor_22'] } } }, to = await ctx.v2Page();
    const j = await to.eval(`fetch('/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: ${J(state)} }) }).then(r => r.json())`); await to.goto(ctx.base + (j.url || '/s/' + (j.slug || j.id)).replace(/^https?:\/\/[^/]+/, ''), { boot: 'v2' }); await to.waitFor(`CNSUI.S.mode === 'network' && CNSDemand.loadFolder().length === 1`, 15000); await to.goto(ctx.base + '/', { boot: 'v2' });
    is(await to.eval(`(CNSUI.setMode('network'), CNSUI.network.rows().find(a => a.ident === 'EHLE').fleetIds)`), ['site_ccs2_22'], 'chargers after a reload'); must(!to.exceptions().length, J(to.exceptions().slice(0, 2))); await to.browser.close(); return 'opens, and so does the next page';
  }, { retry: 0 });

  await ctx.check('den-helder-is-planned-with-an-assumed-charger', async () => {
    await v2.eval(`(CNSUI.setMode('plan'), CNSUI.plan.resetForm(), 1)`); await airport('origin', 'EHLE', 'EHLE'); await airport('dest', 'EHKD', 'EHKD'); is(await text('.os-why'), 'EHKD: aircraft chargers under construction. Planned with:', 'line'); is(await v2.eval(`document.querySelectorAll('.os-row').length`), 0, 'rows'); must(!/free/.test(await text('.sec:has(.os-why)')) && (await v2.eval(`document.querySelectorAll('#railBody [data-id=EHKD]').length`)) === 0, 'its car chargers read as chargers for the plan'); await see('.os-why'); await ctx.screenshot(v2, 'den-helder');
    const r = await sim(); is(r.min[0].slice(0, 2), ['EHKD', 320], 'charge'); must((await v2.eval(`document.querySelector('[data-acc=charging] table').textContent`)).includes('Beta Cube 320 kW, assumed'), 'why'); return { evidence: [ctx.shot('den-helder')] };
  }, { retry: 0 });

  await ctx.check('the-scenarios-keep-their-own-chargers', async () => {
    const load = async k => { await v2.eval(`CNSUI.network.loadScenario('${k}')`, { timeout: 90000 }); await v2.waitFor(`CNSUI.S.mode === 'network' && CNSDemand.loadFolder().length > 0`, 60000); await v2.sleep(400); return v2.eval(`CNSUI.network.rows().map(a => [a.ident, a.fleetIds, +a.peak.toFixed(3), +a.kwh.toFixed(3), +a.chargeMin.toFixed(3), +a.latestEnd.toFixed(3)])`); }, out = [];
    for (const k of ['hub', 'regional', 'training']) { const now = await load(k), src = await v2.eval(`(CNSUI.S.openAp = { [${J({ hub: 'EHLE', regional: 'EHLE', training: 'EHTE' }[k])}]: true }, CNSUI.render(), document.querySelector('.ap.open .os-src').innerText.replace(/\\s+/g, ' ').trim())`); is(src, 'From the scenario Use what is on site', k);
      const keep = await v2.eval(`(window.__a = CNSUI.assets(), CNSSites.load({}), 1)`); const without = await load(k); await v2.eval(`(CNSSites.load(window.__a), 1)`); is(now, without, k + ' as if nothing stood on site'); must(!J(now).includes('site_'), k); out.push(`${k}: ${now.length} airports`); }
    return out.join(', ');
  }, { retry: 0 });

  await ctx.check('the-phone-plans-the-same-way', async () => {
    const m = await v2.browser.newPage('phone'); await m.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await m.goto(ctx.base + '/m/', { boot: null }); await m.waitFor(`!!window.CNSSites && CNSSites.idsAt('EHLE').length === 5 && !document.querySelector('#mPicker').matches(':not(.d-none)')`, 15000); await m.sleep(1500);
    const set = (id, v) => m.eval(`(function(){ const e = document.querySelector('${id}'); e.value = ${J(v)}; e.dispatchEvent(new Event('change')); return 1; })()`), pick = async (chip, name) => { await m.eval(`(document.querySelector('${chip}').click(), 1)`); await m.sleep(120); await m.type(name); await m.sleep(150); await m.eval(`(document.querySelector('#mPickerList [data-i="0"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), 1)`); await m.sleep(120); };
    is(await m.eval(`document.querySelector('#mCharger').value`), '', 'the select starts on the rule'); await pick('#mOriginChip', 'Frankfurt Main'); await pick('#mDestChip', 'Lelystad'); await set('#mPlane', 'beta_alia'); await set('#mTripType', 'one-way');
    const go = async () => { await m.eval(`(document.querySelector('#mSimulateBtn').click(), 1)`); await m.waitFor(`document.querySelector('#mResultSkeleton').classList.contains('d-none') && !document.querySelector('#mResult').classList.contains('d-none')`, 8000); await m.sleep(200); return [await text('#mResCharger', m), await text('#mResCharge', m)]; };
    const own = await go(); is(own[0], 'On site CCS2 22 kW', 'charger'); must(/^7h/.test(own[1]), own[1]); await ctx.screenshot(m, 'phone'); await m.eval(`(document.querySelector('#mBackToPlannerBtn').click(), 1)`); await set('#mCharger', 'dc_320'); const picked = await go(); is(picked[0], 'Beta Cube 320 kW, your choice', 'picked'); must(/^29 ?min/.test(picked[1]), picked[1]);
    await m.eval(`(document.querySelector('#mAddFolderBtn').click(), 1)`); is(await m.eval(`(t => [t.rule, t.chargerId, t.chargerAt])(CNSDemand.loadFolder().at(-1))`), ['site', 'dc_320', { EHLE: 'dc_320' }], 'the trip');
    await m.eval(`(document.querySelector('#mBackToPlannerBtn').click(), 1)`); await set('#mCharger', ''); await pick('#mOriginChip', 'Lelystad'); await pick('#mDestChip', 'Frankfurt Main'); await set('#mTripType', 'retour'); const back = await go(), cards = await m.eval(`[...document.querySelectorAll('.m-stop-card')].map(c => c.innerText.replace(/\\s+/g, ' ').trim())`);
    must(back[0] === 'per airport, see below' && /^\d+h/.test(back[1]) && cards.length === 2 && /EHLE Charger On site CCS2 22 kW/.test(cards[1]), J([back, cards])); await m.eval(`(document.querySelector('#mStopCards').scrollIntoView({ block: 'end' }), 1)`); await m.sleep(200); await ctx.screenshot(m, 'phone-return'); must(!m.exceptions().length, J(m.exceptions().slice(0, 2))); return { detail: `${own.join(', ')}; ${picked.join(', ')}`, evidence: [ctx.shot('phone'), ctx.shot('phone-return')] };
  }, { retry: 0 });

  await ctx.check('no-exceptions', async () => { const e = v2.exceptions(); must(!e.length, J(e).slice(0, 400)); return 'none'; });
}
