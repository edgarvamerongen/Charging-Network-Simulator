/* tests/ui/scenarios/weather.mjs — the forecast in the plan (static/weather.js, ui/weather.js, ui/wind.js) end to end, with real
   clicks: switched on, another hour, legs, airports, streaks, a share link opened elsewhere, a failure and the way back, the
   network without figures per year, by hand again. /api/weather/* is answered in the page (weather-stub.mjs). */
import { install } from '../weather-stub.mjs';
export const component = 'weather';
export const module = 'plan';

const BTN = '#windState', SEC = '#railBody .wx-sec';
const must = (ok, msg) => { if (!ok) throw new Error(msg); };

export default async function run(ctx) {
  const open = async (browser, label, set, path = '/') => { const p = await browser.newPage(label); ctx.pages.push(p); await install(p, set); await p.goto(ctx.base + path, { boot: 'v2' }); return p; };
  const b = await ctx.browser(), v2 = await open(b, 'v2');
  const text = (sel, p = v2) => p.eval(`(document.querySelector(${JSON.stringify(sel)}) || { innerText: '' }).innerText.replace(/\\s+/g, ' ').trim()`);
  const figures = (p = v2) => p.eval(`(() => { const d = CNSUI.plan.derive(); return { kwh: d.used, min: d.travelMin, legs: d.legs.map(l => [l.fromIdent, l.toIdent, l.energyKwh, l.flightMin, l.headKt]) }; })()`);
  const calls = (p = v2) => p.eval(`__wx.calls`), set = o => v2.eval(`Object.assign(__wx, ${JSON.stringify(o)}) && 1`);
  const idle = (p = v2) => p.waitFor(`CNSUI.weather.status().kind !== 'loading' && !CNSUI.S.busy`, 8000);
  const size = (w, h) => v2.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const panel = async open => { if ((await v2.eval(`document.querySelector('#windDd').classList.contains('open')`)) !== open) await v2.click('#windBtn'); };
  await ctx.v2Simulate(v2); const calm = await figures(); let live;

  await ctx.check('forecast-on', async () => {
    must(await text(BTN) === 'off', 'off at first'); must((await calls()).length === 0, 'nothing asked while it is off');
    await set({ late: 900 }); await panel(true); await v2.click('[data-wx-mode=live]'); await v2.sleep(150);
    const wait = await text(SEC), same = await figures(); must(/Fetching the forecast/.test(wait) && /in still air/.test(wait), 'says it is on its way: ' + wait); must(same.kwh === calm.kwh, 'the plan stands in still air meanwhile');
    await v2.waitFor(`!!CNSSettings.forecast()`, 8000); await idle(); await set({ late: 0 }); await v2.sleep(300); live = await figures();
    must(/^(today|tomorrow) \d\d:00$/.test(await text(BTN)), 'button: ' + await text(BTN)); must(live.kwh < calm.kwh - 5, `${live.kwh} against ${calm.kwh} in still air`); must(live.legs[0][4] < -10, 'a tailwind to Frankfurt');
    const s = await text(SEC); must(/^\d+ % less energy than in still air\. The way back would take \d+ % more/.test(s), s); must(/Planning aid, not a weather briefing\. Wind: NOAA GFS, run .* UTC, for to(day|morrow)/.test(s), s);
    must(/within about 4 kt/.test(await text('#wxLive')) && /3,000 ft/.test(await text('#wxAltBy')), 'the panel: how good it is, and the height');
    return { detail: `${Math.round(calm.kwh)} -> ${Math.round(live.kwh)} kWh; ${s.slice(0, 110)}`, evidence: [await ctx.screenshot(v2, 'forecast-on')] };
  }, { retry: 0 });

  await ctx.check('typing-asks-for-nothing', async () => { const n = (await calls()).length; await v2.press('Escape'); await v2.click('[data-act=edit]'); await v2.click('[data-ac=dest]'); await v2.press('a', 4); await v2.type('Dort'); await v2.sleep(900); const m = (await calls()).length; await v2.press('Escape'); await v2.press('Escape'); await ctx.v2Simulate(v2); must(m === n, `${m - n} requests while typing`); return `${n} requests so far`; }, { retry: 0 });

  await ctx.check('tomorrow-0900', async () => {
    await panel(true); await v2.click('[data-wx-day="1"]'); await v2.setValue('#wxHour', await v2.eval(`[...document.querySelector('#wxHour').options].find(o => o.textContent === '09:00').value`), ['change']); await idle(); await v2.sleep(900);
    must(await text(BTN) === 'tomorrow 09:00', await text(BTN)); const f = await figures(), s = await text(SEC), table = await text('#railBody [data-acc=route]');
    must(f.kwh > calm.kwh + 5, 'a headwind now'); must(/HW \d+ kt/.test(table), 'the table names it: ' + table); must(/^\d+ % more energy/.test(s) && /Airport forecast/.test(s), s); must(/Wind forecast for tomorrow 09:00 at 3,000 ft above the ground/.test(table), table);
    const asked = (await calls()).at(-1); must(/t=\d{4}-\d\d-\d\dT\d\d%3A00Z/.test(asked), asked);
    return { detail: `${Math.round(f.kwh)} kWh, ${f.legs.length} legs`, evidence: [await ctx.screenshot(v2, 'tomorrow')] };
  }, { retry: 0 });

  await ctx.check('height', async () => {
    const before = await figures(); await v2.click('#wxAlt'); await v2.type('500'); await v2.press('Enter'); await v2.press('Tab'); await v2.sleep(700); const low = await figures(); must(low.kwh < before.kwh - 3, `lower, less wind: ${low.kwh} against ${before.kwh}`);
    must(/at 500 ft above the ground/.test(await text('#railBody [data-acc=route]')), 'said under the table'); await v2.click('#wxAltBack'); await v2.sleep(700); must(Math.abs((await figures()).kwh - before.kwh) < 1e-9, 'back to by aircraft');
    return `${Math.round(before.kwh)} kWh at 3,000 ft, ${Math.round(low.kwh)} at 500 ft`;
  }, { retry: 0 });

  await ctx.check('airports', async () => {
    await v2.click('[data-wx-day="0"]'); await idle(); await v2.sleep(700); await v2.press('Escape'); const s = await text(SEC + ' .wx-air');
    must(/EHLE Wind 240° at 13 kt, visibility 10 km or more, cloud base 3,400 ft, 9 °C Report of/.test(s), s); must(/EDDF Wind 220° at 18 kt, gusts 31, visibility 4 km, cloud base 900 ft, 9 °C, light rain showers, mist/.test(s), s);
    must(/Cloud base 900 ft and visibility 4 km at EDDF: below the VFR minimum in a control zone/.test(s), s); must(!/EHLE: /.test(s), 'no warning where it is fine');
    await v2.eval(`(window.setDest(CNSUI.byId()['EHSE']), 1)`); await ctx.v2Simulate(v2); await v2.sleep(900); const near = await text(SEC + ' .wx-air'); must(/EHSE .*EHGR, 18 km away · marginal for VFR/.test(near), near);
    await v2.eval(`(window.setDest(CNSUI.byId()['EDFE']), 1)`); await ctx.v2Simulate(v2); await v2.sleep(900); const none = await text(SEC + ' .wx-air'); must(/EDFE No weather station within 40 km At the ground in the wind forecast: wind \d+° at \d+ kt/.test(none), none);
    await v2.eval(`(window.setDest(CNSUI.byId()['EHTE']), 1)`); await ctx.v2Simulate(v2); await v2.sleep(900); const small = await text(SEC + ' .wx-air'); must(/Cloud base 1,100 ft at EHTE: below 1,500 ft, our caution limit/.test(small), small);
    await v2.eval(`(window.setDest(CNSUI.byId()['EDDF']), 1)`); await ctx.v2Simulate(v2); await v2.sleep(600); return small.slice(-90);
  }, { retry: 0 });

  await ctx.check('popup', async () => {
    await v2.eval(`(CNSUI.map.map.setView([52.24, 6.05], 9), 1)`); await v2.waitForMapIdle(); await v2.waitForMapRender(); await v2.eval(`(CNSUI.map.flyTo(CNSUI.byId()['EHTE']), 1)`); await v2.waitFor(`!!document.querySelector('.cnsgl-popup [data-wx=pop]')`, 8000); await v2.sleep(700);
    const s = await text('.cnsgl-popup [data-wx=pop]'); must(/^Now wind 240° at 13 kt, visibility 10 km or more, cloud base 1,100 ft, 9 °C$/.test(s), s); const shot = await ctx.screenshot(v2, 'popup'); await v2.closePopups(); return { detail: s, evidence: [shot] };
  }, { retry: 0 });

  await ctx.check('streaks-follow-the-field', async () => {
    // only inside the area; and in it the streaks lie along the wind that is there
    await v2.eval(`(CNSUI.map.map.setView([51.5, CNSUI.weather.field().lo0 + (CNSUI.weather.field().nlo - 1) * CNSUI.weather.field().d], 6), 1)`); await v2.waitForMapIdle(); await v2.sleep(3500);
    const n = await v2.eval(`(() => { const f = CNSUI.weather.field(), m = CNSUI.map.map, c = document.querySelector('#windDrift'), x = Math.round(m.latLngToContainerPoint({ lat: 51.5, lng: f.lo0 + (f.nlo - 1) * f.d }).x), k = c.width / c.clientWidth, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let inside = 0, outside = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 20) { const px = ((i - 3) / 4 % c.width) / k; if (px > x + 30) outside++; else inside++; } return { inside, outside, x, w: c.clientWidth }; })()`);
    must(n.x > 400 && n.x < n.w - 200, 'the edge is in view: ' + JSON.stringify(n)); must(n.inside > 300 && n.outside === 0, JSON.stringify(n)); const shot = await ctx.screenshot(v2, 'streaks'); await v2.eval(`(CNSUI.map.fit(), 1)`); await v2.waitForMapIdle(); return { detail: JSON.stringify(n), evidence: [shot] };
  }, { retry: 1 });

  await ctx.check('cold-airport-hint', async () => {
    await set({ temp: 3 }); await v2.eval(`(CNSUI.weather.setHour(CNSUI.weather.hours(0).length > 1 ? CNSUI.weather.hours(0)[1].value : 'now'), CNSUI.weather.setHour('now'), 1)`); await idle();
    // the report of this hour is known already: a newer page would ask for it again after ten minutes
    const p = await open(await ctx.browser(), 'cold', { temp: 3 }); await p.click('#windBtn'); await p.click('[data-wx-mode=live]'); await idle(p); await p.press('Escape'); await p.click('[data-act=simulate]'); await p.waitFor(`CNSUI.S.rail === 'result'`); await p.sleep(900);
    const s = await text('.wx-cold', p); must(/^3 °C at EDDF, where this aircraft charges\./.test(s), s); must(!(await p.eval(`CNSSettings.winter().on`)), 'not switched on by itself');
    await p.click('.wx-cold [data-act=wxWinter]'); await p.sleep(700); must(await p.eval(`CNSSettings.winter().on`), 'on after the click'); must(await text('#winterState', p) === 'on' && await text('.wx-cold', p) === '', 'and the hint is gone'); await set({ temp: 9 }); return s;
  }, { retry: 0 });

  await ctx.check('share-link-freezes-the-weather', async () => {
    const mine = await figures(); await v2.click('#railFoot [data-act=share]'); await v2.waitFor(`__cns.clip.length > 0`, 8000); const url = new URL(await v2.eval(`__cns.clip.at(-1)`));
    const p = await open(await ctx.browser(), 'reader', { fail: 500 }, url.pathname); await p.waitFor(`CNSUI.S.rail === 'result' && !!CNSSettings.forecast()`, 10000); await p.sleep(800);
    const theirs = await figures(p), s = await text(SEC, p); must(JSON.stringify(theirs) === JSON.stringify(mine), `the same figures: ${JSON.stringify(theirs)} against ${JSON.stringify(mine)}`);
    must(/^Weather of \d+ [A-Z][a-z]{2} \d\d:00, saved with this link\. Use the weather of now/.test(s) && /EDDF Wind 220° at 18 kt/.test(s), s); must((await calls(p)).length === 0, 'nothing asked'); const shot = await ctx.screenshot(p, 'shared');
    await p.eval(`(__wx.fail = 0, 1)`); await p.click(SEC + ' [data-act=wxNow]'); await p.sleep(200); await idle(p); await p.sleep(500); must(/^to(day|morrow)/.test(await text(BTN, p)) && !(await p.eval(`CNSSettings.forecast().frozen`)), 'the weather of now'); must((await calls(p)).length > 0, 'asked now');
    const bytes = await p.eval(`JSON.stringify(CNSUI.D.shareState).length`); must(bytes < 40000, bytes + ' bytes'); return { detail: `${bytes} bytes; ${s.slice(0, 80)}`, evidence: [shot] };
  }, { retry: 0 });

  await ctx.check('failure-and-try-again', async () => {
    await set({ fail: 503 }); await panel(true); await v2.click('[data-wx-day="2"]'); await v2.waitFor(`CNSUI.weather.status().kind === 'none'`, 8000); await v2.sleep(500);
    const s = await text(SEC), f = await figures(); must(/^No forecast\. The weather service gives no answer\. Planned in still air\. Try again/.test(s), s); must(Math.abs(f.kwh - calm.kwh) < 1e-9, 'the figures of still air'); must(await text(BTN) === 'no forecast', await text(BTN));
    const amber = await v2.eval(`[getComputedStyle(document.querySelector('#windState')).color, getComputedStyle(document.querySelector('.wx-sum .warn')).color]`); must(amber.every(c => c === 'rgb(138, 83, 0)'), String(amber)); const shot = await ctx.screenshot(v2, 'failed');
    await set({ fail: 0 }); await v2.click('#wxStatus [data-act=wxAgain]'); await v2.waitFor(`!!CNSSettings.forecast()`, 8000); await v2.sleep(700); must((await figures()).kwh !== calm.kwh && !/No forecast/.test(await text(SEC)), 'back'); must(!/could not be fetched/.test(await text(SEC)), await text(SEC));
    return { detail: s.slice(0, 90), evidence: [shot] };
  }, { retry: 0 });

  await ctx.check('topbar-one-line', async () => {
    const out = {}; for (const w of [1440, 1280, 1180]) { await size(w, 800); await v2.sleep(300); out[w] = await v2.eval(`(() => { const t = document.querySelector('.topbar'), k = [...t.querySelectorAll('button.tb, #modeSeg, .search, .brand')].filter(e => e.offsetParent).map(e => e.getBoundingClientRect()); return { over: t.scrollWidth - t.clientWidth, right: Math.round(Math.max(...k.map(r => r.right))), high: Math.max(...k.map(r => r.height)), text: document.querySelector('#windBtn').innerText }; })()`); must(out[w].over <= 0 && out[w].right <= w && out[w].high <= 30, `${w}: ${JSON.stringify(out[w])}`); }
    await size(1440, 900); return JSON.stringify(out);
  }, { retry: 0 });

  await ctx.check('network-one-day-no-year', async () => {
    await v2.press('Escape'); await v2.click('[data-wx-mode=live]', { force: true }).catch(() => {}); await v2.eval(`(CNSUI.weather.setHour('now'), 1)`); await idle(); await v2.sleep(500); await v2.click('#railFoot [data-act=add]'); await v2.waitFor(`CNSUI.S.mode === 'network'`); await v2.sleep(600);
    await v2.click('#railBody .ap[data-ap=EDDF] > button'); await v2.sleep(300); const s = await text('#railBody'); must(!/ \/ year/.test(s), 'no figure per year: ' + s.slice(0, 400)); must((s.match(/this day's weather/g) || []).length >= 4, s.slice(0, 300)); must(/One day is not a year/.test(s) && /Planning aid, not a weather briefing/.test(s), s.slice(0, 500));
    const p = await v2.evalAsync(`const p = CNSReport.buildPayload(null); const r = await fetch('/api/report.xlsx', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ flightsFull: [] }, p)) }); return { day: p.dayOnly, set: p.modelSettings.weather, status: r.status };`); must(p.day === true && p.status === 200 && /^Forecast for \d+ [A-Z][a-z]{2} \d{4} \d\d:00 UTC \(NOAA GFS, run/.test(p.set), JSON.stringify(p));
    // the network's link: another browser gets the same day, and asks for nothing
    const net = q => q.eval(`JSON.stringify(CNSUI.network.rows().map(a => [a.ident, a.kwh, a.peakKw]))`); await v2.click('#railFoot [data-act=build]'); await v2.waitFor(`/\\/s\\//.test(__cns.clip.at(-1) || '') && __cns.clip.length > 1`, 8000);
    const r = await open(await ctx.browser(), 'build', { fail: 500 }, new URL(await v2.eval(`__cns.clip.at(-1)`)).pathname); await r.waitFor(`CNSUI.S.mode === 'network' && !!CNSSettings.forecast()`, 10000); await r.sleep(900);
    must(await net(r) === await net(v2), `${await net(r)} against ${await net(v2)}`); must((await calls(r)).length === 0, 'nothing asked'); must(/^Weather of \d+ [A-Z][a-z]{2} \d\d:00, saved with this link/.test(await text('.wx-net', r)), await text('.wx-net', r)); await ctx.screenshot(r, 'shared-network');
    const shot = await ctx.screenshot(v2, 'network'), day = await v2.eval(`CNSScheduler.runGlobal().lanes[0].rotations[0].phases[0].dur`); await panel(true); await v2.click('[data-wx-mode=off]'); await v2.sleep(900);
    const off = await text('#railBody'); must(/ \/ year/.test(off) && !/this day's weather/.test(off), 'off: the year is back'); const still = await v2.eval(`CNSScheduler.runGlobal().lanes[0].rotations[0].phases[0].dur`); must(day < still - 3, `the timeline flies in the wind: ${day} against ${still} min`); return { detail: `${p.set} | flying ${Math.round(day)} min, ${Math.round(still)} in still air`, evidence: [shot] };
  }, { retry: 0 });

  await ctx.check('back-to-by-hand', async () => {
    await v2.click('#modeSeg [data-mode=plan]'); await v2.sleep(400); must(Math.abs((await figures()).kwh - calm.kwh) < 1e-9, 'off: the figures of the start'); await panel(true); await v2.click('[data-wx-mode=hand]'); await v2.sleep(900); must(await text(BTN) === '270° 20 kt', await text(BTN));
    const w = await v2.eval(`JSON.parse(localStorage.getItem('cns_settings_v5')).wind`); must(JSON.stringify(w) === '{"enabled":true,"fromDeg":270,"kt":20}', 'stored as before: ' + JSON.stringify(w)); must(/Wind 270°T \/ 20 kt for the whole plan/.test(await text('#railBody [data-acc=route]')), 'the line of a typed wind'); must(await text(SEC) === '', 'no weather block');
    const n = (await calls()).length; await v2.setValue('#windDir', '90', ['input', 'change']); await v2.sleep(900); must((await figures()).legs[0][4] > 0 && await text(BTN) === '090° 20 kt', 'from the east: a headwind'); must((await calls()).length === n, 'nothing asked'); await v2.click('[data-wx-mode=off]'); return 'as it was';
  }, { retry: 0 });

  await ctx.check('no-exceptions', async () => { const e = ctx.pages.flatMap(p => p.exceptions()); must(!e.length, JSON.stringify(e).slice(0, 600)); return 'none'; }, { retry: 0 });
}
