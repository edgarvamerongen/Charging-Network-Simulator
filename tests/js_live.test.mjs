// tests/js_live.test.mjs — live charger status in words and marks (static/ui/live.js), in a vm sandbox.
// Run: node --test tests/js_live.test.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import assert from 'node:assert/strict'; import { test } from 'node:test';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = JSON.parse(fs.readFileSync(path.join(REPO, 'airports', 'airport_chargers.json'), 'utf8'));
const T0 = Date.UTC(2026, 11, 29, 13, 22, 5), ISO = '2026-12-29T13:22:05Z';
const HHMM = (d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'))(new Date(T0));   // the reader's own clock

/** app.js + live.js on the real charger catalog; `slots` are the elements refresh() would fill. */
function load({ now = T0, assets = ASSETS, reply = null } = {}) {
  const doc = { hidden: false, createElement: () => ({ innerHTML: '', childNodes: [] }), querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
  const clock = { now }, calls = [];
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { return clock.now; } }
  const window = { CNS_DATA: { planes: [], chargers: [] } };
  const sb = { window, console, Date: FakeDate, AbortSignal, localStorage: { getItem: () => null, setItem() {} },
    fetch: async url => { calls.push(url); if (reply instanceof Error) throw reply; return reply || { ok: false, status: 500 }; } };
  window.window = window; vm.createContext(sb);
  const run = f => vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), sb);
  run('state.js'); sb.CNSState = window.CNSState; run('units.js'); sb.CNSUnits = window.CNSUnits; run('sites.js'); run('ui/app.js');
  window.CNSUI.assets = () => assets; sb.document = doc; run('ui/live.js');
  return { L: window.CNSUI.live, clock, calls, setReply: r => { reply = r; } };
}
const c = (label, use, status, more) => Object.assign({ id: label, label, use, status, powerKw: 22.1, connector: 'CCS2', location: 'GA Terminal' }, more);
const lelystad = (p1, p2, gse = 'free') => [c('Plug 1', 'aircraft', p1), c('Plug 2', 'aircraft', p2), c('GSE Charger', 'ground', gse)];
const cars = (...st) => st.map((s, i) => c('ZPR' + i, 'car', s, { connector: 'AC', location: 'Hangar 5' }));
const site = (chargers, more) => Object.assign({ provider: 'Tap Electric', asOf: ISO, ageSec: 0, stale: false, chargers }, more);
const feed = (airports, pending = false) => ({ pending, airports });
const text = (L, id) => { const s = L.summary(id); return s.text + (s.note ? ' | ' + s.note : ''); };

test('the sentence counts aircraft chargers only, and says "now"', () => {
  const { L } = load();
  const say = (p1, p2) => { L.take(feed({ EHLE: site(lelystad(p1, p2)) }), T0); const s = L.summary('EHLE'); return [s.mark, s.text]; };
  assert.deepEqual(say('free', 'free'), ['free', '2 of 2 aircraft chargers free now']);
  assert.deepEqual(say('busy', 'free'), ['free', '1 of 2 aircraft chargers free now']);
  assert.deepEqual(say('down', 'free'), ['free', '1 of 2 aircraft chargers free now (1 out of order)']);
  assert.deepEqual(say('busy', 'busy'), ['busy', 'No aircraft charger free now (2 in use)']);        // the free GSE charger does not count
  assert.deepEqual(say('busy', 'down'), ['busy', 'No aircraft charger free now (1 in use, 1 out of order)']);
  assert.deepEqual(say('down', 'down'), ['down', 'No aircraft charger free now (2 out of order)']);
  assert.deepEqual(say('unknown', 'busy'), ['none', 'Aircraft chargers now: 1 in use, 1 unknown']);   // not "none free": one is not known
  assert.deepEqual(say('unknown', 'unknown'), ['none', 'Aircraft chargers now: 2 unknown']);
});

test('the line says which connector and power it counts, for these are not the simulated charger', () => {
  const { L } = load(); L.take(feed({ EHLE: site(lelystad('free', 'free')) }), T0);
  assert.equal(L.summary('EHLE').spec, 'CCS2 · 22 kW'); assert.match(L.paneHtml('EHLE'), /free now&ensp;<small class="num">CCS2 · 22 kW<\/small>/);
  L.take(feed({ EHLE: site([c('Plug 1', 'aircraft', 'free', { powerKw: 44 }), c('New', 'aircraft', 'free', { connector: null, powerKw: null }), c('Plug 2', 'aircraft', 'free', { powerKw: null })]) }), T0);
  assert.equal(L.summary('EHLE').spec, 'CCS2 · 44 kW, 22 kW');                 // no power from the provider: the catalog's
});

test('one charger reads in the singular', () => {
  const { L } = load(); L.take(feed({ EHLE: site([c('Plug 1', 'aircraft', 'free')]) }), T0);
  assert.equal(L.summary('EHLE').text, '1 of 1 aircraft charger free now');
});

test('Den Helder: car chargers never read as aircraft chargers, and its pin stays as it is', () => {
  const { L } = load(); L.take(feed({ EHKD: site(cars('free', 'free', 'free', 'free', 'busy', 'free')) }), T0);
  assert.equal(text(L, 'EHKD'), 'Aircraft chargers under construction | Cars, landside: 5 of 6 free now');
  assert.equal(L.summary('EHKD').mark, '');
  assert.equal(L.pinHtml(ASSETS.EHKD), ''); assert.equal(L.pinTitle(ASSETS.EHKD), ASSETS.EHKD.name);
  for (const html of [L.popupHtml(ASSETS.EHKD), L.paneHtml('EHKD'), L.routeHtml([{ ident: 'EHKD' }])]) assert.doesNotMatch(html, /aircraft chargers? free/i);
  const pop = L.popupHtml(ASSETS.EHKD);
  assert.ok(pop.indexOf('Aircraft, under construction') < pop.indexOf('Cars, landside'), 'what is under construction comes first');
  L.take(feed({ EHKD: site(cars('busy', 'busy')) }), T0);
  assert.equal(L.summary('EHKD').note, 'Cars, landside: none of 2 free now');
});

test('a site without a live source says so and gets no line in Plan; another airport gets nothing', () => {
  const { L } = load();
  assert.equal(L.view('EHTE'), null);
  assert.equal(L.pinHtml(ASSETS.EHTE), '');
  assert.match(L.popupHtml(ASSETS.EHTE), /No live status from this site/);
  assert.equal(L.popupHtml(ASSETS.EHTE).split('<b class="num">').length - 1, ASSETS.EHTE.plugs.length);
  assert.match(L.paneHtml('EHTE'), /No live status from this site/);
  assert.equal(L.paneHtml('EDDF'), '');
  assert.equal(L.routeHtml([{ ident: 'EHTE' }, { ident: 'EDDF' }, null]), '');
});

test('Plan: one line per live airport on the route, once', () => {
  const { L } = load(); L.take(feed({ EHLE: site(lelystad('free', 'free')) }), T0);
  const html = L.routeHtml([{ ident: 'EHLE' }, { ident: 'EDDF' }, { ident: 'EHLE' }]);
  assert.equal(html.split('data-id="EHLE"').length - 1, 1); assert.match(html, /2 of 2 aircraft chargers free now/);
});

test('a last known status drops "now" and says when; after 15 minutes it is unavailable', async () => {
  const x = load(), { L } = x; L.take(feed({ EHLE: site(lelystad('free', 'busy'), { ageSec: 70, stale: true }) }), T0);
  assert.equal(L.summary('EHLE').text, `Last known at ${HHMM}: 1 of 2 aircraft chargers free`);
  assert.match(L.pinHtml(ASSETS.EHLE), /lv-m free old/);                      // the shape stays, in outline
  assert.match(L.popupHtml(ASSETS.EHLE), new RegExp(`From Tap Electric, last known at ${HHMM}`));
  await L.load();                                                              // a failed request (HTTP 500)
  x.clock.now = T0 + 829000; assert.equal(L.view('EHLE').state, 'old');
  x.clock.now = T0 + 832000; assert.equal(L.summary('EHLE').text, 'Live status unavailable');
  assert.match(L.pinHtml(ASSETS.EHLE), /lv-m none/); assert.match(L.pinTitle(ASSETS.EHLE), /Live status unavailable/);
  assert.equal(L.popupHtml(ASSETS.EHLE).split('<b class="num">').length - 1, ASSETS.EHLE.plugs.length);   // the plugs stay listed
});

test('without a status the popup still keeps the plug for airport vehicles apart', () => {
  const { L } = load(), rows = L.popupHtml(ASSETS.EHLE).replace(/&ensp;/g, ' ').split('data-lv="foot"')[0], at = s => rows.indexOf(s);
  assert.ok(at('Plug 1') > 0 && at('Airport vehicles') > at('ROC Lelystad') && at('GSE Charger') > at('Airport vehicles'), rows);
  assert.equal(rows.split('lv-cap').length - 1, 1); assert.doesNotMatch(L.popupHtml(ASSETS.EHTE), /lv-cap/);
});

test('a page left alone goes from live to last known by itself, and re-asks before it says unavailable', async () => {
  const x = load({ reply: { ok: true, json: async () => feed({ EHLE: site(lelystad('free', 'free'), { ageSec: 10 }) }) } }), { L } = x;
  assert.equal(L.summary('EHLE').text, 'Checking live status…');               // nothing asked yet
  assert.equal(L.pinTitle(ASSETS.EHLE), ASSETS.EHLE.name); assert.doesNotMatch(L.pinHtml(ASSETS.EHLE), /svg/);   // no mark that means something before we know
  await L.load(); assert.equal(L.view('EHLE').state, 'live');
  x.clock.now = T0 + 135000; assert.equal(L.view('EHLE').state, 'live');
  x.clock.now = T0 + 145000; assert.equal(L.view('EHLE').state, 'old');
  x.clock.now = T0 + 3600000; assert.equal(L.view('EHLE').state, 'wait');      // hours later, back on the page: not "free", not "unavailable"
});

test('no answer at all: unavailable; a server that is just fetching: still checking', async () => {
  const x = load({ reply: new Error('offline') }), { L } = x;
  await L.load(); assert.equal(L.view('EHLE').state, 'off'); assert.equal(L.summary('EHKD').text, 'Live status unavailable');
  assert.deepEqual(x.calls, ['/api/charger-status']);
  const unknown = site(lelystad('unknown', 'unknown', 'unknown'), { asOf: null, ageSec: null, stale: true });
  L.take(feed({ EHLE: unknown }, true), T0); assert.equal(L.view('EHLE').state, 'wait');
  L.take(feed({ EHLE: unknown }), T0); assert.equal(L.view('EHLE').state, 'off');
});

test('an older answer from the other server process never replaces a newer one', () => {
  const { L } = load(); L.take(feed({ EHLE: site(lelystad('busy', 'busy'), { ageSec: 5 }) }), T0);
  L.take(feed({ EHLE: site(lelystad('free', 'free'), { asOf: '2026-12-29T13:21:20Z', ageSec: 50 }) }), T0 + 1000);
  assert.equal(L.summary('EHLE').mark, 'busy');
  L.take(feed({ EHLE: site(lelystad('unknown', 'unknown', 'unknown'), { asOf: null, ageSec: null, stale: true }) }), T0 + 2000);
  assert.equal(L.view('EHLE').state, 'live');                                   // that process lost the provider, this answer is seconds old
  L.take(feed({ EHLE: site(lelystad('busy', 'busy'), { ageSec: 7, stale: true }) }), T0 + 2000);
  assert.equal(L.view('EHLE').state, 'old');                                    // the same answer, now marked stale
});

test('the popup groups by use, keeps the plugs without a source, and rounds the power to the charger', () => {
  const { L } = load(); L.take(feed({ EHLE: site([...lelystad('free', 'unknown'), c('Lelystad_4', 'other', 'busy', { connector: null, powerKw: 21.6 })]) }), T0);
  const html = L.popupHtml(ASSETS.EHLE), order = ['Aircraft<', 'Plug 1 · CCS2', 'Plug 2 · CCS2', 'Airport vehicles', 'GSE Charger · CCS2', 'Other chargers', 'Lelystad_4', 'No live status', 'Mobile Charger · GB/T', 'ROC Lelystad'].map(s => html.indexOf(s));
  assert.ok(order.every((v, i) => v >= 0 && (!i || v > order[i - 1])), order.join());
  assert.equal(html.split('Plug 1').length - 1, 1);                             // listed once, not again under the plugs
  assert.deepEqual([...html.matchAll(/<b class="num">([^<]*)</g)].map(m => m[1]), Array(7).fill('22 kW'));
  assert.match(html, new RegExp(`Live from Tap Electric, updated ${HHMM}`));
});

test('the place on the airport is said once', () => {
  const { L } = load(); L.take(feed({ EHLE: site(lelystad('free', 'free')) }), T0);
  assert.equal(L.popupHtml(ASSETS.EHLE).split('GA Terminal').length - 1, 1);
});

test('text from outside is escaped and odd values are taken as unknown', () => {
  const { L } = load(); const evil = '<img src=x onerror=alert(1)>"';
  L.take(feed({ EHLE: site([c(evil, 'aircraft', 'free', { connector: evil, location: evil }), c('Plug 2', 'sudo', 'dancing')], { provider: evil }) }), T0);
  for (const html of [L.popupHtml(ASSETS.EHLE), L.paneHtml('EHLE'), L.routeHtml([{ ident: 'EHLE' }]), L.pinHtml(ASSETS.EHLE)]) { assert.doesNotMatch(html, /<img/); assert.doesNotMatch(html, /onerror=alert\(1\)>"/); }
  assert.match(L.popupHtml(ASSETS.EHLE), /Other chargers[\s\S]*Plug 2[\s\S]*Unknown/);
  for (const junk of [null, 5, {}, { airports: 3 }, { airports: { EHLE: null } }, { airports: { EHLE: { chargers: 'x' } } }]) L.take(junk, T0);
  assert.equal(L.view('EHLE').state, 'live');
});
