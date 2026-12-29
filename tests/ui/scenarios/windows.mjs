/* Time windows on the airport card (static/ui/windows.js) on the hub scenario: two windows entered with real clicks and
   typing, their limit on the load curve and their price in the revenue (screen, report payload, XLSX formulas), an
   overlap refused and repaired, the keyboard's and the mouse's place kept, removal with Undo, reload, a build link. */
export const component = 'windows';
export const module = 'network';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const J = JSON.stringify, sleep = ms => new Promise(r => setTimeout(r, ms));
const AP = 'EHLE';
const FACTS = `(() => { const a = CNSUI.network.rows().find(x => x.ident === ${J(AP)}), box = document.querySelector('.ap[data-ap=${AP}] .pane');
  return { windows: (CNSDemand.loadCfg()[${J(AP)}] || {}).windows || null, kwh: a.kwhAircraft, peak: a.peak, rows: box.querySelectorAll('.win').length, err: [...box.querySelectorAll('.wins .err')].map(e => e.textContent).join('|'),
    note: (box.querySelector('.wins + .glim-note') || {}).textContent || '', tile: box.querySelector('.tiles3 .v').textContent, top: document.querySelector('#railBody .tiles > div:nth-child(4) .v').textContent,
    line: !!document.querySelector('#gantt .load path.lim'), bands: [...document.querySelectorAll('#gantt .load .wb.own')].map(e => e.textContent), limits: [...document.querySelectorAll('#gantt .load .wl')].map(e => e.textContent),
    sw: document.querySelector('#smartSw').classList.contains('idle'), focus: (e => e && e.dataset ? [e.dataset.win || e.dataset.act || e.id, e.dataset.i].join(':') : '')(document.activeElement) }; })()`;
/** The day priced the slow way, apart from CNSTariff: every hundredth of a minute of the load curve at the price that holds then. */
const SLOW = rows => `(() => { const pts = CNSScheduler.loadCurve(${J(AP)}).pts, w = ${J(rows)}; let kwh = 0, eur = 0, over = 0;
  pts.forEach((p, i) => { for (let t = p.t, end = (pts[i + 1] || p).t; t < end; t += .01) { const h = Math.min(.01, end - t) / 60, x = w.find(q => t % 1440 >= q.from && t % 1440 < q.to) || {}; kwh += p.kw * h; eur += p.kw * h * (x.eur ?? CNSSettings.chargeRate()); if (x.kw != null) over = Math.max(over, p.kw - x.kw); } }); return { price: eur / kwh, over }; })()`;

export default async function run(ctx) {
  const v2 = await ctx.v2Page();
  const facts = () => v2.eval(FACTS), field = (k, i) => `[data-win=${k}][data-ap=${AP}][data-i="${i}"]`;
  const ampm = await v2.eval(`!!new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12`);
  /** Type a time as a person does: into the hours of the field, digits only (and a/p where the browser asks for it). */
  const time = async (k, i, hh, mm) => { await v2.focus(field(k, i)); await v2.type(ampm ? String(hh % 12 || 12).padStart(2, '0') + mm + (hh < 12 ? 'a' : 'p') : String(hh).padStart(2, '0') + mm); };
  const number = async (k, i, v) => { await v2.click(field(k, i), { clickCount: 3 }); await v2.eval(`document.querySelector(${J(field(k, i))}).select()`); await v2.type(v); };
  const check = (n, f) => ctx.check(n, f, { retry: 0 }), need = (ok, what) => { if (!ok) throw new Error(what); };
  const euros = s => ctx.num(s.replace('€', ''));

  await v2.eval(`CNSUI.network.loadScenario('hub')`); await v2.waitFor(`CNSUI.S.mode === 'network' && CNSDemand.loadFolder().length > 6`, 60000);
  await v2.eval(`(CNSUI.S.filter = ${J(AP)}, CNSUI.S.openAp = { ${AP}: true }, CNSUI.render(), CNSUI.map.fitNet(), 1)`); await v2.waitForMapIdle();
  const start = await facts();

  await check('add-window-changes-nothing-yet', async () => {
    await v2.click('[data-act=winAdd]'); const f = await facts();
    need(f.rows === 1 && f.windows.length === 1, 'one row: ' + J(f)); need(f.focus === 'from:0', 'focus in the start field: ' + f.focus);
    need(f.tile === start.tile && f.peak === start.peak && !f.line, 'numbers unchanged: ' + J(f));
    return `07:00 to 09:00 offered, revenue still ${f.tile}`;
  });
  const first = { from: 480, to: 600, kw: 100, eur: 0.45 }, second = { from: 720, to: 840, kw: null, eur: 0.3 };
  await check('type-a-window-with-the-keyboard', async () => {
    await time('from', 0, 8, '00'); await v2.press('Tab'); await sleep(150);
    let f = await facts(); need(f.focus === 'to:0', 'Tab reaches the end time after the save: ' + f.focus);
    await time('to', 0, 10, '00'); await v2.press('Tab'); await sleep(150); f = await facts(); need(f.focus === 'kw:0', 'Tab reaches the power: ' + f.focus);
    await v2.type('100'); await v2.press('Tab'); await sleep(150); f = await facts(); need(f.focus === 'eur:0', 'Tab reaches the price: ' + f.focus);
    await v2.type('0,45'); await v2.press('Enter'); await sleep(200); f = await facts();
    need(J(f.windows) === J([first]), 'saved ' + J(f.windows)); need(f.focus === 'eur:0', 'Enter keeps the field: ' + f.focus);
    need(/longer · average price €0\.\d\d/.test(f.note), 'note: ' + f.note); need(!f.sw && f.line && f.limits.includes('100 kW') && f.bands.join() === '€0.45', 'timeline: ' + J(f));
    await ctx.screenshot(v2, 'one-window'); return { detail: f.note, evidence: [ctx.shot('one-window')] };
  });
  await check('typing-then-clicking-add-keeps-both', async () => {
    await number('kw', 0, '120'); await v2.click('[data-act=winAdd]'); await sleep(200);   // the click also ends the edit
    let f = await facts(); need(f.windows.length === 2 && f.windows[0].kw === 120, 'both applied: ' + J(f.windows));
    await number('kw', 0, '100'); await v2.press('Enter'); await time('from', 1, 12, '00'); await v2.press('Tab'); await time('to', 1, 14, '00'); await v2.press('Tab'); await sleep(150);
    await number('eur', 1, '0.3'); await v2.press('Enter'); await sleep(200); f = await facts();
    need(J(f.windows) === J([first, second]), 'saved ' + J(f.windows)); need(f.bands.join() === '€0.45,€0.30', 'bands ' + f.bands);
    await ctx.screenshot(v2, 'two-windows'); return { detail: f.note, evidence: [ctx.shot('two-windows')] };
  });
  await check('curve-and-revenue', async () => {
    const f = await facts(), slow = await v2.eval(SLOW([first, second]), { timeout: 60000 });
    need(slow.over <= 1e-6, `the curve goes ${slow.over} kW over the window's limit`);
    const want = f.kwh * slow.price; need(Math.abs(euros(f.tile) - want) <= 1 && euros(f.top) === euros(f.tile), `${f.tile} and ${f.top}, want ${want}`); need(Math.abs(want - euros(start.tile)) > 20, 'the windows change the revenue');
    const pdf = await v2.eval(`(() => { const a = CNSReport.buildPayload(${J(AP)}).airports[0]; return a.windows.rows.reduce((s, r) => s + r.share * a.dailyKwh * (r.eur ?? CNSSettings.chargeRate()), 0); })()`);
    need(Math.abs(pdf - want) < 0.5, `report payload €${pdf}, screen €${want}`); return `€${want.toFixed(2)} a day at €${slow.price.toFixed(4)}`;
  });
  await check('xlsx-formulas-give-the-same-revenue', async () => {
    await v2.eval(`(CNSUI.S.filter = '', CNSUI.render(), 1)`); await v2.click('#railFoot [data-act=xlsx]'); const dl = await v2.waitForDownload({ timeout: 30000, ext: 'xlsx' });
    const out = JSON.parse(execFileSync('./venv/bin/python', ['tests/xlsx_eval.py', dl.path]).toString()), net = await v2.eval(`CNSUI.network.rows().map(a => [a.ident, CNSUI.network.revOf(a)])`);
    net.forEach(([id, eur]) => need(Math.abs(out.day[id] - eur) < 0.01, `${id}: ${out.day[id]} in the workbook, ${eur} on screen`));
    const year = net.reduce((s, r) => s + r[1], 0) * 260; need(Math.abs(out.year - year) < 1, `${out.year} a year, screen ${year}`); fs.rmSync(dl.path, { force: true });
    await v2.eval(`(CNSUI.S.filter = ${J(AP)}, CNSUI.S.openAp = { ${AP}: true }, CNSUI.render(), 1)`); return `€${out.day[AP].toFixed(2)} at ${AP}, €${Math.round(out.year)} a year`;
  });
  await check('overlap-is-refused-and-explained', async () => {
    const before = await facts(); await time('from', 1, 9, '30'); await v2.press('Tab'); await sleep(150); let f = await facts();
    need(/Overlaps 08:00 to 10:00/.test(f.err), 'reason: ' + f.err); need(J(f.windows) === J(before.windows) && f.tile === before.tile, 'not saved: ' + J(f.windows)); need(f.focus === 'to:1', 'focus moves on: ' + f.focus);
    await ctx.screenshot(v2, 'overlap'); await number('kw', 1, 'lots'); await v2.press('Enter'); await sleep(150); f = await facts(); need(/power in kW/.test(f.err), 'reason: ' + f.err);
    await number('kw', 1, ''); await v2.press('Backspace'); await time('from', 1, 12, '00'); await v2.press('Enter'); await sleep(200); f = await facts();
    need(!f.err && J(f.windows) === J(before.windows), 'repaired: ' + J(f)); return { detail: 'kept 12:00 to 14:00 until the row was right', evidence: [ctx.shot('overlap')] };
  });
  await check('switch-off-keeps-prices', async () => {
    await v2.click('#smartSw'); await sleep(200); const f = await facts(); need(/Smart charging is off/.test(f.note) && /average price/.test(f.note) && !f.line && f.bands.length === 2, J(f));
    await v2.click('#smartSw'); await sleep(200); return f.note;
  });
  const two = await facts();
  await check('reload-keeps-the-windows', async () => {
    await v2.send('Page.navigate', { url: 'about:blank' }); await sleep(200); await v2.goto(ctx.base + '/', { hash: 'network:' + AP, boot: 'v2' }); await v2.waitFor(`document.querySelectorAll('.win').length === 2`); const f = await facts();
    need(J(f.windows) === J(two.windows) && f.tile === two.tile && f.note === two.note, J(f)); return f.tile;
  });
  await check('remove-and-undo', async () => {
    await v2.click('[data-act=winRm][data-i="0"]'); await sleep(200); let f = await facts(); need(f.rows === 1 && J(f.windows) === J([second]) && !f.line, J(f));
    await v2.click('#toast .toast-act'); await sleep(200); f = await facts(); need(J(f.windows) === J(two.windows) && f.tile === two.tile, 'undone: ' + J(f));
    await v2.click('[data-act=winRm][data-i="1"]'); await sleep(200); await v2.click('[data-act=winRm][data-i="0"]'); await sleep(200); f = await facts();
    need(f.windows === null && f.rows === 0 && f.tile === start.tile && f.peak === start.peak && f.kwh === start.kwh && f.sw, 'as before: ' + J(f)); return `back to ${f.tile}`;
  });
  await check('a-build-carries-the-windows', async () => {
    const f = await v2.evalAsync(`const c = CNSDemand.loadCfg(); c.${AP}.windows = [{ from: 1320, to: 360, kw: 0, eur: .2 }]; CNSDemand.saveCfg(c); const blob = JSON.parse(JSON.stringify(CNSBuildShare.currentBuild()));
      CNSDemand.saveCfg({}); CNSDemand.saveFolder([]); await CNSUI.share.applyState(blob); return CNSDemand.loadCfg().${AP}.windows;`);
    need(J(f) === J([{ from: 1320, to: 360, kw: 0, eur: 0.2 }]), J(f)); return J(f);
  });
  await check('no-exceptions', async () => { const e = ctx.exceptions(v2); need(!e.length, J(e).slice(0, 400)); return 'none'; });
}
