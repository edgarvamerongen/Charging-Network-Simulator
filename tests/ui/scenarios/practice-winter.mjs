/* practice-winter: the practice margin and the winter day end to end, with real clicks and keys.
   The band while the margin is off (result tiles, the "tight" line, the network), the way from "in practice" to the
   setting, the calculation that adds up with the margin as its own term, the Winter control in the topbar (switch,
   sliders by keyboard, closing), charge time and power, the timeline, reset, a share link, the PDF and the workbook,
   the topbar at three widths, and the phone version with both keys set.

   Run: node tests/ui/run.mjs practice-winter [--only <check>] */
export const component = 'practice-winter';
export const module = 'plan';

const BETA = 'beta_alia', CH = 'dc_320', ON = `{ practiceMargin: { enabled: true } }`;
const int = s => parseInt(String(s).replace(/[^\d]/g, ''), 10);
/** "1:33 h" / "53 min" → minutes. */
const mins = s => { const m = String(s).match(/(\d+):(\d\d)/); return m ? +m[1] * 60 + +m[2] : int(s); };
const must = (ok, msg) => { if (!ok) throw new Error(msg); };

export default async function run(ctx) {
  const v2 = await ctx.v2Page();
  const route = cfg => v2.eval(`(function(){ const S = CNSUI.S, by = CNSUI.byId(), F = ${JSON.stringify(cfg)}; if (S.mode !== 'plan') CNSUI.setMode('plan');
    S.origin = by[F.o]; S.dest = by[F.d]; S.stops = []; S.planeId = F.plane || '${BETA}'; S.chargerId = '${CH}'; S.trip = F.trip || 'one-way'; S.freq = 1; S.per = 'day'; CNSUI.plan.onFormChange(false); return S.planned.stops.length; })()`);
  const simulate = async cfg => { await route(cfg); const r = await ctx.v2Simulate(v2); must(!r.err, 'simulate: ' + r.err); };
  const tiles = () => v2.eval(`[...document.querySelectorAll('#railBody .stats > div')].map(e => ({ cap: e.querySelector('.cap').textContent, v: e.querySelector('.v').textContent, s: [...e.querySelectorAll('.s')].map(x => x.textContent.trim()) }))`);
  const note = () => v2.eval(`(document.querySelector('#railBody .prac-note') || { textContent: '' }).textContent.trim()`);
  const calc = async () => { if (!(await v2.eval(`CNSUI.S.open.calc`))) await v2.click('#railBody .acc[data-acc=calc]>button'); return v2.eval(`Object.fromEntries([...document.querySelectorAll('#railBody .calc > div')].map(d => { const k = d.querySelector('.mu').textContent; return [k, d.textContent.replace(k, '').replace(/\\u00a0/g, ' ').trim()]; }))`); };
  const settled = () => v2.waitFor(`!CNSUI.S.pending && !CNSUI.S.busy && (CNSUI.S.rail !== 'result' || CNSUI.chain().length - 1 === CNSUI.S.profile.legs.length || CNSUI.S.trip !== 'one-way')`, 8000);
  const winterOpen = () => v2.eval(`document.querySelector('#winterDd').classList.contains('open')`);

  await ctx.check('band-in-the-result', async () => {
    await simulate({ o: 'EHLE', d: 'EDDF' });
    const t = await tiles(), n = await note();
    const w = await v2.eval(`(function(){ const p = CNSSettings.whatIf(${ON}, () => CNSUI.plan.profileOf(CNSUI.S.result)); return { kwh: p.legs.reduce((s, l) => s + l.energyKwh, 0), min: p.totals.travelMin, usable: p.usable_kwh }; })()`);
    must(t[0].s[1] === `up to ${Math.ceil(w.kwh)} in practice`, `energy tile ${JSON.stringify(t[0])}, engine ${w.kwh}`);
    must(mins(t[1].s[1]) === Math.ceil(w.min) && /in practice$/.test(t[1].s[1]), `travel tile ${JSON.stringify(t[1])}, engine ${w.min}`);
    must(n === `Tight in practice: with 15 % extra this leg needs ${Math.ceil(w.kwh)} of the ${Math.floor(w.usable)} kWh usable.`, `note "${n}"`);
    must(await v2.eval(`!CNSSettings.loadAll().practiceMargin.enabled && localStorage.getItem(CNSSettings.KEY) === null`), 'showing the band stored a setting');
    await ctx.screenshot(v2, 'band-in-the-result');
    return { detail: `${t[0].v} · ${t[0].s[1]} | ${t[1].v} · ${t[1].s[1]} | ${n}`, evidence: [ctx.shot('band-in-the-result')] };
  });

  await ctx.check('switch-the-margin-on', async () => {
    await v2.click('#railBody [data-prac]');
    const row = await v2.eval(`(function(){ const t = document.querySelector('#modalBox [data-ms=toggle][data-key=practiceMargin]'), m = document.querySelector('#modalBox').getBoundingClientRect(), r = t && t.closest('.msr').getBoundingClientRect(); return t && { inView: r.top >= m.top && r.bottom <= m.bottom, text: t.closest('.msr').textContent }; })()`);
    must(row && row.inView, '"in practice" did not open Model settings on the practice margin'); must(/13 flights/.test(row.text) && /Airways padding/.test(row.text), 'the description: ' + row.text);
    await ctx.screenshot(v2, 'margin-setting');
    await v2.click('#modalBox [data-ms=toggle][data-key=practiceMargin]'); await v2.click('#modalBox [data-modal=close]'); await settled();
    const t = await tiles(), c = await calc(), chip = await v2.eval(`document.querySelector('#modelState').textContent`), st = await v2.eval(`({ legs: CNSUI.S.profile.legs.length, over: CNSUI.S.profile.legs.some(l => l.overRange), title: document.querySelector('.rh2 .ttl').textContent, api: CNSUI.S.result.stops ? CNSUI.S.result.stops.length : 0 })`);
    must(chip === '1 change', `chip "${chip}"`); must(await note() === '', 'the note stays');
    must(st.legs === 2 && st.api === 1 && !st.over, `the leg no longer fits, so the planner adds a stop and the result follows: ${JSON.stringify(st)}`);
    must(t[0].s.includes('incl. 15 % margin') && t[1].s.includes('incl. 20 min margin'), 'tiles ' + JSON.stringify(t));
    // the calculation, line by line, from what is printed
    const e = c.Energy.match(/^([\d,]+) km × ([\d.]+) kWh\/100 km \+ (\d+) kWh climb \(2 legs\) = (\d+) kWh$/), m = c['Practice margin'].match(/^(\d+) kWh \+ 15 % \((\d+) kWh\) = (\d+) kWh$/), f = c.Flying.match(/^(.+?) \+ 2 legs × 10 min practice margin = (.+)$/);
    must(e && m && f, 'calculation ' + JSON.stringify(c));
    must(Math.abs(int(e[1]) * +e[2] / 100 + +e[3] - +e[4]) <= 1.5, 'energy line does not add up: ' + c.Energy);
    must(e[4] === m[1] && +m[1] + +m[2] === +m[3] && +m[3] === int(t[0].v) && Math.abs(+m[1] * 0.15 - +m[2]) <= 1, `margin line does not add up to the tile ${t[0].v}: ${c['Practice margin']}`);
    must(mins(f[1]) + 20 === mins(f[2]), 'flying line does not add up: ' + c.Flying);
    await ctx.screenshot(v2, 'margin-on');
    return { detail: `${st.title.trim()} · ${c.Energy} · ${c['Practice margin']} · ${c.Flying}`, evidence: [ctx.shot('margin-setting'), ctx.shot('margin-on')] };
  }, { retry: 0 });

  await ctx.check('winter-control', async () => {
    await v2.eval(`(CNSSettings.reset(), 1)`); await simulate({ o: 'EHLE', d: 'EDDL' });
    const chg = () => v2.eval(`({ min: CNSUI.S.profile.totals.chargeMin, kw: CNSUI.S.profile.charges.at(-1).powerKw, kwh: CNSUI.S.profile.totals.energyUsedKwh, legs: CNSUI.S.profile.legs.length })`), mild = await chg();
    await v2.click('#winterBtn'); must(await winterOpen(), 'the panel did not open'); must(await v2.eval(`document.querySelector('#winterSlow').disabled`), 'sliders are live while it is off');
    await v2.click('#winterOn'); await settled();
    const cold = await chg(), c = await calc(), txt = await v2.eval(`({ state: document.querySelector('#winterState').textContent, chip: document.querySelector('#modelState').textContent, soc: document.querySelector('.soc .r').textContent })`);
    must(cold.legs === mild.legs && Math.abs(cold.kwh - mild.kwh) < 1e-6, 'the flight itself must not change here'); must(Math.abs(cold.min - mild.min * 1.5) < 1e-6 && Math.abs(cold.kw * 1.5 - mild.kw) < 1e-6, `charge ${JSON.stringify(mild)} → ${JSON.stringify(cold)}`);
    must(txt.state === 'on' && txt.chip === 'default', `state "${txt.state}", Model chip "${txt.chip}" (winter has its own control)`);
    must(/reserve 20 %, cold 10 %/.test(txt.soc) && c.Battery.endsWith('usable 70 % (reserve 20 %, cold 10 %)') && /\(320 kW in mild weather\)/.test(c.Charge), JSON.stringify([txt.soc, c.Battery, c.Charge]));
    await v2.focus('#winterSlow'); await v2.press('ArrowRight'); await v2.sleep(150); await v2.focus('#winterLoss'); await v2.press('ArrowLeft'); await v2.sleep(300); await settled();
    const w = await v2.eval(`({ w: CNSSettings.winter(), slow: document.querySelector('#winterSlowV').textContent, loss: document.querySelector('#winterLossV').textContent })`);
    must(Math.abs(w.w.chargeSlower - 0.6) < 1e-9 && Math.abs(w.w.capacityLoss - 0.05) < 1e-9 && w.slow === '60 % longer' && w.loss === '5 %', 'sliders by keyboard: ' + JSON.stringify(w));
    await ctx.screenshot(v2, 'winter-on');
    await v2.click('#winterBtn'); must(!(await winterOpen()), 'its own button does not close it'); await v2.click('#winterBtn'); await v2.press('Escape'); must(!(await winterOpen()), 'Escape does not close it');
    await v2.click('#winterBtn'); await v2.click('#windBtn'); must(!(await winterOpen()), 'another menu does not close it'); await v2.clickAt(900, 700); await v2.sleep(150);
    must(await v2.eval(`document.querySelector('#winterBtn').getAttribute('aria-expanded') === 'false'`), 'aria-expanded');
    return { detail: `charge ${mild.min.toFixed(1)} → ${cold.min.toFixed(1)} min at ${mild.kw} → ${cold.kw.toFixed(1)} kW · ${txt.soc.trim()} · ${c.Charge}`, evidence: [ctx.shot('winter-on')] };
  }, { retry: 0 });

  await ctx.check('reset-resets-both', async () => {
    await v2.eval(`(CNSSettings.save({ practiceMargin: { enabled: true, pct: .2 }, wind: { enabled: true } }), 1)`);
    await v2.click('#setBtn'); await v2.click('#modalBox [data-ms=reset]'); await v2.click('#modalBox [data-modal=close]');
    const s = await v2.eval(`({ on: [CNSSettings.winter().on, CNSSettings.practiceMargin().on, CNSSettings.loadAll().wind.enabled], pct: CNSSettings.loadAll().practiceMargin.pct, winter: document.querySelector('#winterState').textContent, wind: document.querySelector('#windState').textContent, chip: document.querySelector('#modelState').textContent })`);
    must(!s.on.some(Boolean) && s.pct === 0.15 && s.winter === 'off' && s.wind === 'off' && s.chip === 'default', JSON.stringify(s)); return JSON.stringify(s);
  }, { retry: 0 });

  // ---- the network ------------------------------------------------------------------------------------------------
  const net = () => v2.eval(`(function(){ const e = document.querySelector('#railBody .tiles.t3 > div'), R = CNSUI.network.rows(), g = CNSScheduler.runGlobal(), of = k => g.lanes.flatMap(L => L.rotations.flatMap(r => r.phases.filter(p => p.kind === k).map(p => p.dur)));
    return { tile: e.innerText.replace(/\\n+/g, ' | '), kwh: R.reduce((s, a) => s + a.kwh, 0), fly: of('fly'), chg: of('charge'), peak: CNSUI.timeline.peak(), small: [...document.querySelectorAll('.ap.open .fl .t small')].map(x => x.textContent) }; })()`);
  await ctx.check('network-band-and-timeline', async () => {
    const seeded = await ctx.seedNetwork(v2, [{ o: 'EHLE', d: 'EDDF', plane: BETA, charger: CH }, { o: 'EHLE', d: 'EDDL', plane: BETA, charger: CH, trip: 'retour' }]); must(seeded.every(s => s.added !== false && !s.err), JSON.stringify(seeded));
    await v2.eval(`(CNSUI.setMode('network'), CNSUI.S.openAp = { EHLE: true }, CNSUI.render(), 1)`); await v2.sleep(300);
    const off = await net(), n = await note(); await ctx.screenshot(v2, 'network-band');
    must(/up to \d+ kWh in practice/.test(off.tile.replace(' | in practice', ' in practice')) && Math.abs(int(off.tile.match(/up to (\d+)/)[1]) - off.kwh * 1.15) <= 1.01, `tile ${off.tile}, engine ${off.kwh}`);
    must(/^Tight in practice: with 15 % extra, 1 route has a leg/.test(n) && off.small.filter(s => /tight in practice/.test(s)).length === 1, `${n} / ${JSON.stringify(off.small)}`);
    await v2.click('#winterBtn'); await v2.click('#winterOn'); await v2.sleep(900); await v2.press('Escape');   // the network re-plans 250 ms after a change
    const cold = await net(); const c1 = off.chg.reduce((a, b) => a + b, 0), c2 = cold.chg.reduce((a, b) => a + b, 0);
    must(c2 > c1 * 1.4 && cold.peak < off.peak, `charging ${c1.toFixed(0)} → ${c2.toFixed(0)} min, peak ${off.peak} → ${cold.peak}`);
    await v2.eval(`(CNSSettings.save({ winter: { enabled: false }, practiceMargin: { enabled: true } }), 1)`); await v2.sleep(900);
    const on = await net(), sum = await v2.eval(`CNSDemand.loadFolder().map(t => ({ mk: (t.legs || []).length || (t.tripType === 'retour' ? 2 : 1), id: t.id }))`);
    must(/incl\. 15 % margin/.test(on.tile) && !(await note()), 'margin on: ' + on.tile); await ctx.screenshot(v2, 'network-margin');
    // the return route keeps its legs: each of them 10 minutes longer on the timeline, once
    const legs = await v2.eval(`(function(){ const t = CNSDemand.loadFolder().find(x => x.tripType === 'retour'), f = () => CNSScheduler.tripPhases(t, null).ph.filter(p => p.kind === 'fly').map(p => p.dur); return [f(), CNSSettings.whatIf({ practiceMargin: { enabled: false } }, f)]; })()`);
    must(legs[0].length === 2 && legs[0].every((d, i) => Math.abs(d - legs[1][i] - 10) < 1e-6), 'timeline legs ' + JSON.stringify(legs));
    return { detail: `${off.tile} · winter: charging ${c1.toFixed(0)} → ${c2.toFixed(0)} min, peak ${off.peak.toFixed(0)} → ${cold.peak.toFixed(0)} kW · margin: ${on.tile} (${sum.length} routes)`, evidence: [ctx.shot('network-band'), ctx.shot('network-margin')] };
  }, { retry: 0 });

  await ctx.check('waypoints-route', async () => {
    await v2.eval(`(CNSSettings.reset(), CNSSettings.save({ practiceMargin: { enabled: true } }), CNSDemand.saveFolder([]), 1)`);
    await route({ o: 'EHLE', d: 'EDDL', trip: 'waypoints' }); await v2.eval(`(CNSUI.waypoints.addPoint(52.9, 5.2), CNSUI.waypoints.addPoint(52.8, 6.0), 1)`);
    const r = await ctx.v2Simulate(v2); must(!r.err, r.err); const leg = await v2.eval(`({ min: CNSUI.S.profile.legs[0].flightMin, m: CNSUI.S.profile.legs[0].marginMin })`); must(leg.m === 10, JSON.stringify(leg));
    await v2.click('[data-act=add]'); await v2.waitFor(`CNSUI.S.mode === 'network'`, 5000);
    const day = `CNSScheduler.tripPhases(CNSDemand.loadFolder()[0], null).ph.filter(p => p.kind === 'fly').map(p => p.dur)`, fresh = await v2.eval(day); await v2.eval(`(CNSUI.network.recomputeAll(), 1)`); const re = await v2.eval(day);
    must([fresh, re].every(d => d.length === 1 && Math.abs(d[0] - leg.min) < 1e-6), `result ${leg.min}, timeline ${fresh}, after a recompute ${re}`); return `result, timeline and recomputed timeline: ${leg.min.toFixed(1)} min`;
  }, { retry: 0 });

  await ctx.check('reports-name-the-factors', async () => {
    await v2.eval(`(CNSDemand.saveFolder([]), CNSSettings.reset(), 1)`); const seeded = await ctx.seedNetwork(v2, [{ o: 'EHLE', d: 'EDDL', plane: BETA, charger: CH, trip: 'one-way' }]); must(!seeded[0].err, JSON.stringify(seeded));
    await v2.eval(`(CNSUI.setMode('network'), CNSSettings.save({ practiceMargin: { enabled: true }, winter: { enabled: true }, wind: { enabled: true, fromDeg: 270, kt: 20 } }), 1)`); await v2.sleep(900);
    await v2.eval(`(function(){ window.__bodies = []; if (!window.__f0) { window.__f0 = window.fetch; window.fetch = (u, o) => { if (/report\\.(pdf|xlsx)/.test(String(u))) __bodies.push(JSON.parse(o.body)); return __f0(u, o); }; } return 1; })()`);
    let since = v2.responses.length; await v2.click('[data-act=xlsx]'); const x = await v2.waitForResponse('/api/report.xlsx', { since, method: 'POST', timeout: 60000 });
    const b = await v2.eval(`__bodies.at(-1)`);
    must(x.status === 200, 'workbook ' + x.status); must(JSON.stringify(b.modelFactors) === JSON.stringify({ wind: { fromDeg: 270, kt: 20 }, winter: { chargeSlower: 0.5, capacityLoss: 0.1 }, practiceMargin: { pct: 0.15, legMin: 10 } }), JSON.stringify(b.modelFactors));
    since = v2.responses.length; await v2.eval(`(CNSReport.generate(null, 'EDDL'), 1)`); const p = await v2.waitForResponse('/api/report.pdf', { since, method: 'POST', timeout: 90000 });
    const m = await v2.eval(`__bodies.at(-1).modelSettings`); must(m.wind === '20 kt from 270° true, the whole plan' && /50 % longer/.test(m.winter) && /15 % more energy/.test(m.practiceMargin), JSON.stringify(m));
    // the harness server can lack WeasyPrint's system libraries (macOS drops DYLD_* under nohup); the page itself is covered by tests/test_factors_report.py
    return `${m.wind} · ${m.winter} · ${m.practiceMargin} · workbook ${x.status}, PDF ${p.status}`;
  }, { retry: 0 });

  await ctx.check('share-link', async () => {
    await v2.eval(`(CNSSettings.reset(), CNSSettings.save({ practiceMargin: { enabled: true, pct: .2 }, winter: { enabled: true, capacityLoss: .15 } }), 1)`); await route({ o: 'EHLE', d: 'EDDL' });
    const blob = await v2.eval(`CNSShare.encode({ v: 1, a: CNSUI.S.planeId, o: 'EHLE', d: 'EDDL', s: [], t: 'one-way', f: { n: 1, u: 'day' }, c: CNSUI.S.chargerId, w: true, ms: CNSShare.settingsDelta() })`);
    const other = await ctx.v2Page({ hash: 'r=' + blob }); await other.waitFor(`!!CNSUI.S.profile`, 15000);
    const s = await other.eval(`({ m: CNSSettings.practiceMargin(), w: CNSSettings.winter(), winter: document.querySelector('#winterState').textContent, chip: document.querySelector('#modelState').textContent, tile: document.querySelector('.stats').textContent })`);
    must(s.m.pct === 0.2 && s.w.capacityLoss === 0.15 && s.winter === 'on' && s.chip === '1 change' && /incl\. 20 % margin/.test(s.tile), JSON.stringify(s)); must(!other.exceptions().length, JSON.stringify(other.exceptions())); return JSON.stringify(s);
  }, { retry: 0 });

  await ctx.check('topbar-fits', async () => {
    await v2.eval(`(CNSSettings.save({ winter: { enabled: true }, wind: { enabled: true, fromDeg: 270, kt: 50 }, chargeTaper: { threshold: .8 }, climbModel: { overheadPct: .12 } }), 1)`); const out = [];
    for (const w of [1440, 1280, 1180]) {
      await v2.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false }); await v2.sleep(300);
      const r = await v2.eval(`(function(){ const t = document.querySelector('.topbar'), k = [...t.querySelectorAll('.tb')].map(b => b.getBoundingClientRect()); return { over: t.scrollWidth - t.clientWidth, right: Math.max(...k.map(b => b.right)), tall: Math.max(...k.map(b => b.height)), clip: k.filter((b, i) => i && b.left < k[i - 1].right - 1).length, search: document.querySelector('.search').offsetWidth, two: [...t.querySelectorAll('.tb')].filter(b => b.scrollHeight > b.clientHeight + 1).length }; })()`);
      must(r.over <= 0 && r.right <= w && r.tall <= 28 && !r.clip && !r.two && r.search >= 150, `${w} px: ${JSON.stringify(r)}`); await ctx.screenshot(v2, 'topbar-' + w); out.push(`${w}: search ${r.search} px`);
    }
    await v2.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); return out.join(' · ');
  }, { retry: 0 });

  await ctx.check('phone-version', async () => {
    const m = await v2.browser.newPage('mobile'); ctx.pages.push(m); await m.goto(ctx.base + '/m/', { boot: null }); await m.waitFor(`typeof CNSRouting !== 'undefined' && document.querySelector('#mPlane') && document.querySelector('#mPlane').options.length > 3`, 20000); await m.sleep(1500);
    const s = await m.eval(`({ on: [CNSSettings.winter().on, CNSSettings.practiceMargin().on], days: CNSScheduler.runGlobal().lanes.length })`); must(s.on.every(Boolean) && s.days > 0, JSON.stringify(s));
    await m.click('#mSettingsBtn', { force: true }); await m.sleep(300); await m.eval(`(document.getElementById('mSettingsClose').click(), document.getElementById('mDCBtn').click(), 1)`); await m.sleep(600); await ctx.screenshot(m, 'phone');
    const dc = await m.eval(`(document.getElementById('mDCOverlay') || {}).innerText || ''`); must(/kWh/.test(dc) && !/NaN|undefined|Infinity/.test(dc), 'demand view: ' + dc.slice(0, 200));
    must(!m.exceptions().length, 'exceptions ' + JSON.stringify(m.exceptions())); return { detail: dc.replace(/\s+/g, ' ').slice(0, 160), evidence: [ctx.shot('phone')] };
  }, { retry: 0 });

  await ctx.check('no-exceptions', async () => { const e = v2.exceptions(); must(!e.length, JSON.stringify(e)); return 'none'; });
}
