/* The public aircraft catalogue (/catalog, templates/catalog.html + static/catalog.js) end to end: the way in from the
   app, filter, sort, list view, detail view, profile, shared link, Escape and Back, a phone, and no JavaScript at all.
   Names no aircraft: it takes them from whatever catalog the server has. */
import fs from 'node:fs';
import path from 'node:path';
export const component = 'catalog';
export const module = 'shell';

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ok = (c, m) => { if (!c) throw new Error(m); };
/** What a visitor sees: the cards on screen, in order, with the figures of the profile each one shows. */
const CARDS = `[...document.querySelectorAll('.ac')].filter(a => !a.hidden).map(a => { const f = a.querySelector('.figs:not([hidden])'); return { key: a.dataset.key, name: a.dataset.name, type: a.dataset.type,
  status: a.dataset.status, profiles: a.querySelectorAll('.figs').length, p: f.dataset.p, propulsion: f.dataset.propulsion, range: +f.dataset.range || 0, seats: +f.dataset.seats || 0, text: f.textContent.replace(/\\s+/g, ' ') }; })`;
const DETAIL = `(() => { const d = document.getElementById('detail'); return { open: d.open, name: document.getElementById('dName').textContent, range: d.open ? d.querySelector('#dBars .v').textContent : '',
  spec: document.getElementById('dSpec').textContent.replace(/\\s+/g, ' '), profile: (d.querySelector('#dId input:checked') || {}).value || '', inside: d.contains(document.activeElement), search: location.search }; })()`;
const OVERFLOW = `document.documentElement.scrollWidth - document.documentElement.clientWidth`;

export default async function run(ctx) {
  const v2 = await ctx.v2Page(), browser = v2.browser;
  await ctx.check('way-in-from-the-app', async () => {
    await v2.click('#helpBtn'); const link = '#helpDd a[href="/catalog"]'; const r = await v2.rect(link); ok(r && r.w && !r.covered, 'no visible link in the Help menu'); await v2.press('Escape');
    await v2.eval(`(window.__opened = [], window.open = u => { __opened.push(u); return null; }, 1)`);
    await v2.click('#cmdkIn'); await v2.type('catalogue'); await v2.press('Enter');
    ok(JSON.stringify(await v2.eval('__opened')) === '["/catalog"]', 'the palette did not open /catalog'); return 'Help menu link and palette command';
  }, { retry: 0 });

  const open = async (url, { width = 1440, height = 900, ua } = {}) => { const p = await browser.newPage('catalog' + ctx.pages.length); ctx.pages.push(p);
    if (ua) await p.send('Emulation.setUserAgentOverride', { userAgent: ua }); await p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: !!ua });
    await p.goto(ctx.base + url); return p; };
  const page = await open('/catalog'), cards = () => page.eval(CARDS), detail = () => page.eval(DETAIL);
  const pick = async (name, value) => { await page.setValue(`#tools select[name=${name}]`, value, ['change']); };
  const all = await cards();

  await ctx.check('every-aircraft-with-its-figures', async () => {
    ok(all.length > 0 && new Set(all.map(c => c.key)).size === all.length, 'cards: ' + all.length);
    const bad = all.filter(c => /undefined|NaN|null|None\b/.test(c.text)); ok(!bad.length, 'odd text: ' + JSON.stringify(bad[0]));
    ok(all.every((c, i) => !i || all[i - 1].seats >= c.seats), 'not in order of seats');
    const outside = page.responses.map(r => r.url).filter(u => !u.startsWith(ctx.base) && !u.startsWith('data:')); ok(!outside.length, 'loaded from elsewhere: ' + outside[0]);
    return `${all.length} aircraft`; });
  await ctx.check('filter', async () => {
    const t = all.find(c => c.type !== all[0].type).type; await pick('type', t); let now = await cards();
    ok(now.length === all.filter(c => c.type === t).length && now.every(c => c.type === t), 'type filter'); ok((await page.eval('location.search')) === '?type=' + t, 'address ' + await page.eval('location.search'));
    ok(new RegExp(`^${now.length} of ${all.length} aircraft$`).test(await page.eval(`document.getElementById('count').textContent`)), 'count');
    await page.click('#tools select[name=type]'); await page.press('Escape'); await pick('type', ''); await pick('propulsion', 'hybrid'); now = await cards();
    ok(now.length && now.every(c => c.propulsion === 'hybrid'), 'a card shows a profile the filter leaves out'); await pick('propulsion', '');
    return `${t}, then hybrid: ${now.length}`; });
  await ctx.check('nothing-left-can-be-undone', async () => {
    const pair = await page.eval(`(() => { const o = n => [...document.querySelector('#tools select[name=' + n + ']').options].map(x => x.value).filter(Boolean); const c = [...document.querySelectorAll('.ac')];
      for (const t of o('type')) for (const s of o('status')) if (!c.some(a => a.dataset.type === t && a.dataset.status === s)) return [t, s]; return null; })()`);
    if (!pair) return 'every type has every status in this catalog';
    await pick('type', pair[0]); await pick('status', pair[1]); ok((await cards()).length === 0, 'cards left'); await page.click('#reset');
    ok((await cards()).length === all.length && (await page.eval('location.search')) === '', 'reset'); return pair.join(' + '); });
  await ctx.check('sort-by-range', async () => { await pick('sort', 'range'); const now = await cards();
    ok(now.every((c, i) => !i || now[i - 1].range >= c.range), 'order: ' + now.map(c => c.range).join(', ')); return now.slice(0, 3).map(c => `${c.name} ${c.range}`).join(', '); });
  await ctx.check('list-view-bars-share-one-scale', async () => {
    await page.click('[data-view=list]'); const t = await page.eval(`[...document.querySelectorAll('.ac:not([hidden]) .figs:not([hidden]) .bar:first-child .track')].map(x => { const r = x.getBoundingClientRect(), i = x.firstElementChild; return [r.left, r.width, i ? i.getBoundingClientRect().width : 0, +x.closest('.figs').dataset.range || 0]; })`);
    ok(t.every(x => Math.abs(x[0] - t[0][0]) < 1 && Math.abs(x[1] - t[0][1]) < 1), 'the bars do not line up');
    const perKm = t[0][2] / t[0][3]; ok(t.every(x => Math.abs(x[2] - x[3] * perKm) < 1), 'a bar is not to scale'); await ctx.screenshot(page, 'list');
    ok((await page.eval('location.search')) === '?sort=range&view=list', 'address'); await page.click('[data-view=""]'); return `${t.length} bars of ${Math.round(t[0][1])} px`; });

  await ctx.check('a-range-says-whether-reserves-are-in-it', async () => {
    const t = await page.eval(`[...document.querySelectorAll('.ac:not([hidden]) .figs:not([hidden])')].filter(f => +f.dataset.range).map(f => (f.querySelector('.bar .note') || {}).textContent || '')`);
    ok(t.length && t.every(x => /^(incl\. reserves|reserves not stated)(, our estimate)?$/.test(x)), JSON.stringify(t)); return [...new Set(t)].join(' / '); });
  await ctx.check('list-shows-the-figure-it-is-sorted-on', async () => {      // a narrow list leaves figures out, never the one that orders it
    const out = []; for (const [w, h] of [[390, 844], [768, 1024], [1100, 900]]) { const p = await open('/catalog?sort=battery&view=list', { width: w, height: h });
      const seen = () => p.eval(`(() => { const f = [...document.querySelectorAll('.ac:not([hidden]) .figs:not([hidden])')]; return { n: f.length, battery: f.filter(x => x.querySelector('dl').children[2].getBoundingClientRect().height > 1).length }; })()`);
      const s = await seen(); ok(s.battery === s.n, `${w} px: the battery shows in ${s.battery} of ${s.n} rows`); ok((await p.eval(OVERFLOW)) <= 0, w + ' px scrolls sideways'); await ctx.screenshot(p, 'list-battery-' + w);
      await p.setValue('#tools select[name=sort]', 'range', ['change']); if (w < 1020) ok((await seen()).battery === 0, w + ' px: the battery stays when the order is another one'); out.push(w); }
    return out.join(', ') + ' px'; }, { retry: 0 });
  await ctx.check('print', async () => {      // the browser leaves backgrounds out unless the page says they carry meaning
    const pages = async p => { const { data } = await p.send('Page.printToPDF', { paperWidth: 8.27, paperHeight: 11.69, printBackground: false }); const pdf = Buffer.from(data, 'base64'); return { n: (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length, pdf }; };
    const p = await open('/catalog'), key = all.find(c => c.profiles > 1).key, list = await pages(p); await p.send('Emulation.setEmulatedMedia', { media: 'print' });
    const kept = await p.eval(`['.track', '.track i', '.steps i', '.pro input:checked+span'].filter(s => getComputedStyle(document.querySelector(s)).printColorAdjust !== 'exact')`); ok(!kept.length, 'not printed: ' + kept.join(', '));
    ok(await p.eval(`['.seg', '.tools', '.df'].every(s => getComputedStyle(document.querySelector(s)).display === 'none')`), 'controls on paper');
    const d = await open('/catalog?aircraft=' + key), one = await pages(d); ok(list.n > 2 && one.n <= 2, `list ${list.n} pages, open aircraft ${one.n}`); await d.send('Emulation.setEmulatedMedia', { media: 'print' });
    ok(await d.eval(`(() => { const n = document.getElementById('dNotes').getBoundingClientRect(), b = document.getElementById('detail').getBoundingClientRect(); return n.height > 0 && n.bottom <= b.bottom + 1 && getComputedStyle(document.querySelector('main')).display === 'none'; })()`), 'the open aircraft is cut off, or the list prints with it');
    const dir = path.dirname(ctx.shot('x')); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'print-list.pdf'), list.pdf); fs.writeFileSync(path.join(dir, 'print-detail.pdf'), one.pdf);
    return `list ${list.n} pages, ${key} ${one.n}`; }, { retry: 0 });

  const many = all.find(c => c.profiles > 1);
  await ctx.check('open-a-detail-and-change-the-profile', async () => {
    await page.click(`#ac-${many.key} .open`, { force: true }); let d = await detail();
    ok(d.open && d.name === many.name && d.inside, 'dialog ' + JSON.stringify(d).slice(0, 200)); ok(d.search.includes('aircraft=' + many.key), 'address ' + d.search);
    ok(/Runway needed/.test(d.spec) && /Take-off weight/.test(d.spec), 'figures missing'); await ctx.screenshot(page, 'detail');
    const other = await page.eval(`[...document.querySelectorAll('#dId input')].find(x => !x.checked).value`), was = d;
    await page.click(`#dId input[value="${other}"]`); d = await detail();
    ok(d.profile === other && d.range + d.spec !== was.range + was.spec, 'the figures did not change'); ok(d.search.endsWith('profile=' + other), 'address ' + d.search);
    ctx.state.link = d.search; ctx.state.d = d; return `${d.name}, ${was.profile} → ${other}, ${was.range} → ${d.range}`; }, { retry: 0 });
  await ctx.check('escape-closes-and-gives-the-focus-back', async () => {
    await page.press('Escape'); await page.waitFor(`!document.getElementById('detail').open && location.search === '?sort=range'`, 3000);
    ok(await page.eval(`document.activeElement === document.querySelector('#ac-${many.key} .open')`), 'focus on ' + await page.eval('document.activeElement.className'));
    await page.press('Enter'); ok((await detail()).open, 'Enter on the card did not open it'); await page.eval('history.back()'); await page.waitFor(`!document.getElementById('detail').open`, 3000);
    ok((await page.eval('location.search')) === '?sort=range', 'Back left the page'); return 'Escape, Enter, Back'; }, { retry: 0 });
  await ctx.check('shared-link-opens-the-same-view', async () => {
    const p = await open('/catalog' + ctx.state.link); const d = await p.eval(DETAIL); const w = ctx.state.d;
    ok(d.open && d.name === w.name && d.profile === w.profile && d.range === w.range && d.search === w.search, JSON.stringify(d).slice(0, 300));
    await p.click('#dNext'); const n = await p.eval(DETAIL); ok(n.open && n.name !== d.name, 'Next did nothing'); await p.click('#dClose');
    await p.waitFor(`!document.getElementById('detail').open && location.search === '?sort=range'`, 3000); return ctx.state.link; }, { retry: 0 });
  await ctx.check('phone', async () => {
    const p = await open('/catalog', { width: 390, height: 844, ua: PHONE }); ok((await p.eval('location.pathname')) === '/catalog', 'sent to ' + await p.eval('location.pathname'));
    ok((await p.eval(OVERFLOW)) <= 0, 'the page scrolls sideways'); await ctx.screenshot(p, 'phone');
    await p.click('.ac:not([hidden]) .ph', { force: true }); ok((await p.eval(DETAIL)).open, 'a tap on the photo did not open the aircraft');
    const box = await p.rect('#detail'); ok(box.w === 390 && box.h === 844 && (await p.eval(OVERFLOW)) <= 0, 'detail ' + JSON.stringify(box)); await ctx.screenshot(p, 'phone-detail'); return '390 px'; });
  await ctx.check('without-javascript', async () => {
    const p = await browser.newPage('nojs'); ctx.pages.push(p); await p.send('Emulation.setScriptExecutionDisabled', { value: true }); await p.send('Page.navigate', { url: ctx.base + '/catalog' }); await p.sleep(1500);
    const shot = await ctx.screenshot(p, 'nojs'); const { root } = await p.send('DOM.getDocument', { depth: 1 }); const n = async s => (await p.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: s })).nodeIds;
    ok((await n('.ac')).length === all.length, 'cards'); const vis = async s => { const [id] = await n(s); try { return (await p.send('DOM.getBoxModel', { nodeId: id })).model.height > 0; } catch (e) { return false; } };
    ok(await vis('.more summary'), 'the figures cannot be reached'); ok(!(await vis('.tools')), 'filters that cannot work are shown'); return { detail: 'complete', evidence: [shot] }; });
  await ctx.check('no-errors-no-cookies', async () => {
    const ex = ctx.pages.slice(1).flatMap(p => p.errors); ok(!ex.length, JSON.stringify(ex[0] || '')); const { cookies } = await page.send('Network.getCookies', { urls: [ctx.base + '/catalog'] }); ok(!cookies.length, 'cookies: ' + cookies.map(c => c.name)); return 'clean'; });
}
