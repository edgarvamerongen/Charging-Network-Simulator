/*
 * The forecast on screen (static/ui/weather.js), on the real engines with a stub shell, a stub server and a clock of its
 * own: what is asked and when, that the plan says when it is in still air, the last forecast with its age, the airports'
 * weather in words and its VFR warning, the comparison with still air, and what the reports get.
 * Run:  node --test tests/js_weather_ui.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLANES = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'planes.fixture.json'), 'utf8')).map(p => [p.id, p]));
const REAL = JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'weather', 'field-nl-de.json'), 'utf8'));
const BETA = Object.assign({}, PLANES.beta_plane, { regime: 'VFR' }), T0 = Date.parse('2026-12-29T14:20:00Z'), HOUR = 3600e3, MIN = 60e3;
const plain = (o) => JSON.parse(JSON.stringify(o)), text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const APS = Object.fromEntries(Object.entries(AP).map(([k, a]) => [k, { ident: k, name: a.name, latitude_deg: a.lat, longitude_deg: a.lon, type: k === 'EHGG' ? 'medium_airport' : 'large_airport' }]));
const iso = (t) => new Date(t).toISOString().slice(0, 16) + 'Z', hhmm = (t) => (d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'))(new Date(t));
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };

/** The engines, app.js and ui/weather.js. `server(url)` answers ({ status, body, later }) or throws; timers run at once. */
function shell({ server, route = ['EHRD', 'EHGG'], trip = 'one-way', plane = BETA, seed } = {}) {
  const S = loadStack(), clock = { now: T0 }, calls = [], toasts = [], waits = [];
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { return clock.now; } }
  const field = (url) => { const t = new URL(url, 'http://x').searchParams.get('t'); return { status: 200, body: Object.assign({}, REAL, { valid: t === 'now' ? iso(Math.floor(clock.now / HOUR) * HOUR) : t }) }; };
  const airports = (url) => ({ status: 200, body: { airports: Object.fromEntries(new URL(url, 'http://x').searchParams.get('ids').split(',').map(id => [id, { station: id, km: 0, kind: 'report', time: iso(clock.now), wind: { from: 240, kt: 13 }, visM: 10000, visMore: true, ceilFt: 3400, tempC: 9, cat: 'ok' }])) } });
  const st = { server: server || ((url) => (url.includes('/field') ? field(url) : airports(url))), field, airports };
  Object.assign(S, { btoa, atob, URL, WeakMap, AbortController, Date: FakeDate, encodeURIComponent, setInterval: () => 0, clearTimeout: () => {}, setTimeout: (fn, ms) => { if (ms < 1000) setImmediate(fn); else if (ms <= 15000 && ms !== 15000) { waits.push(ms); setImmediate(fn); } return 1; },   // 15,000: the time limit of a request
    fetch: async (url) => { calls.push(url); const r = st.server(url); if (r.throw) throw new TypeError('network'); return { ok: r.status < 400, status: r.status, redirected: !!r.redirected, headers: { get: (h) => (h === 'Content-Type' ? (r.html ? 'text/html' : 'application/json') : h === 'Retry-After' ? r.later || null : null) }, json: async () => plain(r.body) }; },
    document: { hidden: false, readyState: 'loading', addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ innerHTML: '' }), body: null }, location: { search: '' } });
  S.CNSState.getRaw = (k) => S.localStorage.getItem(k); if (seed) Object.entries(seed).forEach(([k, v]) => S.localStorage.setItem(k, v));
  for (const f of ['weather.js', 'units.js', 'charging.js', 'ui/app.js', 'ui/weather.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), S);
  const UI = S.CNSUI, node = (k) => ({ ident: k, name: k, lat: AP[k].lat, lon: AP[k].lon }); Object.assign(UI, { byId: () => APS, plane: () => plane, chain: () => route.map(k => APS[k]), toast: (t) => toasts.push(t) });
  UI.S.trip = trip; UI.S.origin = APS[route[0]]; UI.S.dest = APS[route.at(-1)];
  UI.plan = { profileOf: (d) => S.CNSFlight.simulateTrip(plane, [d._origin, ...d.stops, d._dest], { tripType: trip, getChargerKw: () => 320 }) };
  const result = () => { UI.S.result = { _origin: node(route[0]), _dest: node(route.at(-1)), stops: route.slice(1, -1).map(node) }; UI.S.profile = UI.plan.profileOf(UI.S.result); return UI.S.profile; };
  const on = async () => { UI.weather.setMode('live'); await settle(); };
  return { S, UI, W: UI.weather, clock, calls, toasts, waits, st, result, on, fields: () => calls.filter(u => u.includes('/field')), wind: () => S.CNSSettings.loadAll().wind };
}

test('off asks for nothing; on asks once, for the area of the route, and says still air until the answer is there', async () => {
  const h = shell(); h.W.start(); h.W.poke(); await settle(); assert.equal(h.calls.length, 0); assert.equal(h.W.resultHtml(), ''); assert.equal(h.W.formHtml(), ''); assert.equal(h.W.netHtml(), ''); assert.equal(h.W.popupHtml('EHRD'), '');
  h.W.setMode('live'); assert.match(h.W.status().text, new RegExp(`^Fetching the forecast for today ${hhmm(T0 - 20 * MIN)}\\. Until it is here, this is the plan in still air\\.$`)); assert.equal(h.S.CNSSettings.forecast(), null);
  await settle(); assert.deepEqual([h.W.status().kind, h.S.CNSSettings.forecast().valid], ['ok', '2026-12-29T14:00Z']); assert.equal(h.fields().length, 1); assert.match(h.fields()[0], /box=50,1,55,10&t=now$/);
  for (let i = 0; i < 5; i++) { h.W.poke(); await settle(); } assert.equal(h.fields().length, 1, 'a render asks for nothing more'); assert.equal(h.calls.filter(u => u.includes('/airports')).length, 1);
  assert.match(h.W.sourceText(), /^Planning aid, not a weather briefing\. Wind: NOAA GFS, run 29 Dec 06:00 UTC, for today .* \(14:00 UTC\)\.$/);
});

test('a server that is still fetching is asked again after the time it names; then it is a failure, with still air and the reason', async () => {
  let n = 0; const h = shell(); h.st.server = (u) => (!u.includes('/field') ? h.st.airports(u) : ++n < 3 ? { status: 503, body: { error: 'Busy.' }, later: '8' } : h.st.field(u));
  await h.on(); assert.equal(h.W.status().kind, 'ok'); assert.equal(n, 3); assert.deepEqual(h.waits, [8000, 8000]);
  for (const [answer, why] of [[{ status: 503, body: { error: 'No forecast <b>now</b>.' } }, 'No forecast <b>now</b>.'], [{ status: 503, body: {}, later: '5' }, 'The forecast service does not answer.'], [{ status: 503, body: { error: 'Out for a while.' }, later: '600' }, 'Out for a while.'], [{ throw: true }, 'There is no connection to the server.'], [{ status: 200, html: true, redirected: true }, 'Your session has ended. Reload the page and log in.'],
    [{ status: 200, body: { fmt: 1, hello: 'x' } }, 'The forecast could not be read.'], [{ status: 400, body: { error: 'That hour is too far ahead.' } }, 'That hour is too far ahead.']]) {
    const f = shell({ server: () => answer }); f.result(); await f.on(); assert.deepEqual([f.W.status().kind, f.W.status().text], ['none', `No forecast. ${why} Planned in still air.`]); assert.equal(f.S.CNSSettings.forecast(), null); assert.equal(f.wind().mode, 'live');
    const html = f.W.resultHtml(); assert.match(text(html), /Planned in still air\. Try again/); assert.ok(!html.includes('<b>now'), 'the reason is escaped'); assert.match(text(f.W.formHtml()), /Planned in still air/);
    const asked = f.fields().length; f.W.poke(); await settle(); assert.equal(f.fields().length, asked, 'not asked again by a render'); f.clock.now += 6 * MIN; f.W.poke(); await settle(); assert.ok(f.fields().length > asked, 'after five minutes it is');
    f.st.server = shell().st.server; f.W.check(true); await settle(); assert.equal(f.W.status().kind, 'ok', 'Try again');
  }
});

test('the last forecast stays, with its age, while it is for the chosen hour; for another hour it is still air', async () => {
  const h = shell(); await h.on(); const ok = h.st.server, key = h.wind().key; h.clock.now += 35 * MIN; h.st.server = () => ({ throw: true });
  h.UI.S.dest = APS.LFPG; h.UI.chain = () => [APS.EHRD, APS.LFPG]; h.W.check(); await settle();   // the route leaves the area
  const s = h.W.status(); assert.equal(s.kind, 'old'); assert.match(s.text, /^There is no connection to the server\. This is the forecast for today .*, loaded 35 min ago\. Outside its area the plan is in still air\.$/); assert.equal(h.wind().key, key);
  h.UI.S.dest = APS.EHGG; h.UI.chain = () => [APS.EHRD, APS.EHGG]; h.W.check(); await settle(); assert.deepEqual([h.W.status().kind, h.W.status().text], ['ok', ''], 'back inside: nothing is wrong'); h.UI.S.dest = APS.LFPG; h.UI.chain = () => [APS.EHRD, APS.LFPG];
  h.clock.now += 6 * MIN; h.W.check(); await settle(); assert.equal(h.W.status().kind, 'none', '15:01 is no longer the weather of 14:00'); assert.equal(h.S.CNSSettings.forecast(), null);
  h.st.server = ok; h.W.check(true); await settle(); assert.equal(h.S.CNSSettings.forecast().valid, '2026-12-29T15:00Z');
  const n = h.fields().length; h.W.setHour('2026-12-30T08:00Z'); assert.equal(h.S.CNSSettings.forecast().valid, '2026-12-29T15:00Z'); assert.match(h.W.status().text, /in the wind of today/, 'another hour: says which wind the figures still hold'); await settle(); assert.equal(h.S.CNSSettings.forecast().valid, '2026-12-30T08:00Z');
  h.W.setHour('now'); await settle(); assert.equal(h.S.CNSSettings.forecast().valid, '2026-12-29T15:00Z'); assert.equal(h.fields().length, n + 1, 'this page had that hour already');
});

test('off, by hand and back: nothing of the forecast stays in the settings, the choice is remembered; a passed hour becomes now', async () => {
  const h = shell(); await h.on(); h.W.setHour('2026-12-30T08:00Z'); await settle(); h.W.setAlt(5000); h.W.setMode('off'); assert.deepEqual(plain(h.wind()), { enabled: false, fromDeg: 270, kt: 20 });
  h.W.setMode('hand'); assert.deepEqual(plain(h.wind()), { enabled: true, fromDeg: 270, kt: 20 }); const n = h.calls.length; await h.on(); assert.equal(h.calls.length, n, 'still here'); assert.deepEqual([h.wind().hour, h.wind().altFt, h.S.CNSSettings.forecast().altFt], ['2026-12-30T08:00Z', 5000, 5000]);
  h.clock.now = Date.parse('2026-12-31T09:00Z'); h.W.check(); assert.match(h.toasts.at(-1), /chosen hour has passed/); h.W.check(); await settle(); assert.deepEqual([h.wind().now, h.wind().hour, h.S.CNSSettings.forecast().valid], [true, undefined, '2026-12-31T09:00Z']);
  h.W.setAlt(-3); assert.equal(h.wind().altFt, undefined); h.W.setAlt(9e9); assert.equal(h.wind().altFt, 40000);
});

test('switched off while the answer is on its way: it changes nothing', async () => {
  const h = shell(); h.W.setMode('live'); h.W.setMode('off'); h.W.check(); await settle(); assert.deepEqual(plain(h.wind()), { enabled: false, fromDeg: 270, kt: 20 }); assert.equal(h.W.status().kind, 'off');
});

test('routes too far apart for one forecast: said, and not asked; the plan on screen comes first', async () => {
  const far = { ident: 'WIII', name: 'Jakarta', latitude_deg: -6, longitude_deg: 106, type: 'large_airport' }, h = shell(); h.S.CNSUI.chain = () => [APS.EHRD, far]; h.UI.S.dest = far; await h.on(); assert.equal(h.fields().length, 0); assert.match(h.W.status().text, /too far apart for one forecast\. Planned in still air/); assert.equal(h.W.status().act, null);
  const n = shell(); n.S.localStorage.setItem('cns_folder', JSON.stringify([{ id: '1', tripType: 'one-way', originLat: 12.5, originLon: -70, destLat: 12.1, destLon: -68.3, stops: [] }])); await n.on(); assert.match(n.fields()[0], /box=50,1,55,10/, 'the network is far away: the plan alone');
  n.UI.S.mode = 'network'; n.W.check(); await settle(); assert.match(n.fields()[1], /box=10,-72,15,-66/, 'in Network mode the network alone');
});

test('a server that answers with less than the area asked is not asked over and over', async () => {
  const h = shell({ route: ['EHRD', 'EGLL'] }); await h.on(); assert.ok(h.S.CNSSettings.forecast(), 'the recorded field starts at 0 degrees east, London lies west of it'); for (let i = 0; i < 6; i++) { h.W.poke(); await settle(); } assert.equal(h.fields().length, 1);
  h.result(); assert.match(text(h.W.resultHtml()), /% of the route lies outside the forecast and is flown in still air/);
});

test('what the wind does: against still air, and for a one-way route the way back too', async () => {
  const h = shell(); await h.on(); const p = h.result(), e = h.W.effect(p), calm = h.S.CNSSettings.whatIf({ wind: { enabled: false } }, () => h.UI.plan.profileOf(h.UI.S.result)), back = h.UI.plan.profileOf({ _origin: h.UI.S.result._dest, _dest: h.UI.S.result._origin, stops: [] });
  assert.equal(e.pct, Math.round((p.legs[0].energyKwh / calm.legs[0].energyKwh - 1) * 100)); assert.equal(e.back.pct, Math.round((back.legs[0].energyKwh / calm.legs[0].energyKwh - 1) * 100)); assert.ok(e.pct < 0 && e.back.pct > 0); assert.equal(h.W.effect(p), e, 'kept with the result');
  assert.match(text(h.W.resultHtml()), new RegExp(`^${-e.pct} % less energy than in still air\\. The way back would take ${e.back.pct} % more\\.`));
  const r = shell({ trip: 'retour' }); await r.on(); const x = r.W.effect(r.result()); assert.equal(x.back, null); assert.ok(x.pct > 0, 'a round trip in wind costs'); assert.match(text(r.W.resultHtml()), /^\d+ % more energy than in still air\. Weather at/);
});

test('an airport in words, from every kind of report; codes, units, a station nearby, no station', () => {
  const { W } = shell(), a = (o) => Object.assign({ station: 'EHLE', km: 0, kind: 'report', wind: { from: 240, kt: 13, gust: null }, visM: 10000, visMore: true, ceilFt: 3400, tempC: 9, wx: null, cat: 'ok', worse: '' }, o);
  assert.equal(W.line(a()), 'wind 240° at 13 kt, visibility 10 km or more, cloud base 3,400 ft, 9 °C');
  assert.equal(W.line(a({ wind: { from: null, kt: 3, gust: null }, visM: 4500, visMore: false, ceilFt: null, tempC: -0.4 })), 'wind variable at 3 kt, visibility 4.5 km, no cloud ceiling, 0 °C');
  assert.equal(W.line(a({ wind: { from: 0, kt: 25, gust: 38 }, visM: 800, visMore: false, wx: '+TSRA', worse: 'at times 2,000 m in rain' })), 'wind 360° at 25 kt, gusts 38, visibility 800 m, cloud base 3,400 ft, 9 °C, heavy thunderstorm with rain. At times 2,000 m in rain'); assert.equal(W.line(a({ ceilFt: null, ceilUnknown: true, visM: null, tempC: null })), 'wind 240° at 13 kt', 'nothing is known of the clouds');
  assert.equal(W.line(a({ wind: { from: 0, kt: 0 }, visM: null, ceilFt: null, tempC: null, cat: null })), 'calm'); assert.equal(W.line(a({ tempC: null }), 5.6), 'wind 240° at 13 kt, visibility 10 km or more, cloud base 3,400 ft, about 6 °C');
  const wx = { '-RA': 'light rain', '-SHRA BR': 'light rain showers, mist', FZFG: 'freezing fog', VCSH: 'showers nearby', BLSN: 'blowing snow', RASN: 'rain and snow', 'BCFG NSW': 'patches of fog', TS: 'thunderstorm', '//': '', 'XX YY': 'XX, YY', '': '' };
  Object.entries(wx).forEach(([c, t]) => assert.equal(W.wxText(c), t, c));
});

test('VFR: the rule in a control zone, our own limit elsewhere, and only for an aircraft that flies VFR', () => {
  const { W } = shell(), a = (o) => Object.assign({ ceilFt: 900, visM: 10000, visMore: true, cat: 'below' }, o), IFR = { regime: 'IFR+reserves' }, VFR = { regime: 'VFR' };
  assert.equal(W.vfrWarning('EHAM', a(), VFR), 'Cloud base 900 ft at EHAM: below the VFR minimum in a control zone'); assert.equal(W.vfrWarning('EHGG', a(), VFR), 'Cloud base 900 ft at EHGG: below 1,500 ft, our caution limit');
  assert.equal(W.vfrWarning('EHGG', a({ ceilFt: 4000, visM: 3200, visMore: false }), VFR), 'Visibility 3.2 km at EHGG: below 5 km, our caution limit'); assert.equal(W.vfrWarning('EHGG', a({ visM: 700, visMore: false }), VFR), 'Cloud base 900 ft and visibility 700 m at EHGG: below 1,500 ft and 5 km, our caution limit');
  assert.equal(W.vfrWarning('EHAM', a({ cat: 'ok', ceilFt: 4000, worse: 'x', worseCat: 'below' }), VFR), 'At times below the VFR minimum in a control zone at EHAM'); assert.equal(W.vfrWarning('EHGG', a({ cat: 'ok', worseCat: 'below' }), VFR), 'At times below 1,500 ft or 5 km, our caution limit, at EHGG');
  for (const [x, p] of [[a({ worseCat: 'below' }), IFR], [a(), IFR], [a({ cat: 'marginal', ceilFt: 2500 }), VFR], [a({ cat: null }), VFR], [null, VFR], [a(), null]]) assert.equal(W.vfrWarning('EHAM', x, p), '');
});

test('the airports of a result: warning, hint for a cold battery, no data said; answers of the server are escaped', async () => {
  const h = shell(), all = h.st.airports; h.st.server = (u) => { if (u.includes('/field')) return h.st.field(u); const r = all(u); Object.assign(r.body.airports.EHRD, { ceilFt: 700, cat: 'below', wx: '<img src=x>', worse: '<script>x</script>' }); r.body.airports.EHGG = { station: 'EHLE', km: 32.4, kind: 'forecast', wind: { from: 200, kt: 9 }, visM: 8000, visMore: false, ceilFt: 2600, tempC: 4, cat: 'marginal' }; return r; };
  h.result(); await h.on(); h.result(); const html = h.W.resultHtml(), t = text(html); assert.ok(!html.includes('<img') && !html.includes('<script>'), html);
  assert.match(t, /EHRD Wind 240° at 13 kt.*Cloud base 700 ft at EHRD: below the VFR minimum in a control zone/); assert.match(t, /EHGG Wind 200° at 9 kt, visibility 8 km, cloud base 2,600 ft, 4 °C Airport forecast · EHLE, 32 km away · marginal for VFR/);
  assert.match(t, /4 °C at EHGG, where this aircraft charges\. A cold battery charges slower and holds less\. Switch Winter on/); h.S.CNSSettings.save({ winter: { enabled: true } }); assert.ok(!/Switch Winter on/.test(h.W.resultHtml()), 'it is on');
  const n = shell(); n.st.server = (u) => (u.includes('/field') ? n.st.field(u) : { status: 200, body: { airports: { EHRD: null } } }); await n.on(); n.result(); assert.match(text(n.W.resultHtml()), /EHRD No weather station within 40 km At the ground in the wind forecast: wind \d{3}° at \d+ kt, \d+ °C/);
  assert.match(text(n.W.popupHtml('EHRD')), /^Now wind \d{3}° at \d+ kt/);
});

test('a link: the reader sees the weather that was saved and asks for nothing, until it is to be that of now', async () => {
  const h = shell(); await h.on(); const p = h.result(), link = plain(h.W.intoLink({ v: 1, ms: { wind: h.wind() } })); assert.ok(link.wx && link.wx.a.EHRD.ceilFt === 3400);
  const r = shell(); r.S.CNSSettings.save(r.S.CNSWeather.fromLink(link)); r.W.start(); await settle(); assert.equal(r.calls.length, 0); assert.equal(r.result().legs[0].energyKwh, p.legs[0].energyKwh);
  assert.match(r.W.status().text, /^Weather of (29|30) Dec \d\d:\d\d, saved with this link\.$/); assert.match(text(r.W.resultHtml()), /saved with this link\. Use the weather of now \d+ % less energy.*EHRD Wind 240° at 13 kt/); r.clock.now += 80 * HOUR; r.W.check(); await settle(); assert.equal(r.calls.length, 0, 'days later still the same');
  r.W.setHour('now'); await settle(); assert.deepEqual([r.wind().frozen, r.W.status().kind, r.S.CNSSettings.forecast().valid], [undefined, 'ok', iso(Math.floor(r.clock.now / HOUR) * HOUR)]);
  const x = shell(); x.S.CNSSettings.save(x.S.CNSWeather.fromLink({ ms: { wind: { enabled: true, mode: 'live' } }, wx: 'broken' })); assert.match(x.W.status().text, /could not be read\. Planned in still air/); assert.match(text(x.W.formHtml()), /Use the weather of now/);
});

test('hours to choose from: today from now on, then two whole days, never past what the server has', () => {
  const h = shell(), d0 = h.W.hours(0), d1 = h.W.hours(1), d2 = h.W.hours(2); assert.equal(d0[0].value, 'now'); assert.equal(d0[0].label, `Now (${hhmm(T0 - 20 * MIN)})`); assert.equal(d1.length, 24); assert.equal(d2.length, 24); assert.match(d1[0].label, /^00:(00|30)$/); assert.ok(d2.every(o => Date.parse(o.value) - T0 <= 72 * HOUR));
  assert.equal(new Set([...d0, ...d1, ...d2].map(o => o.value)).size, d0.length + 48); h.clock.now = Date.parse('2026-12-29T22:59:00Z'); assert.ok(h.W.hours(0).length >= 1 && h.W.hours(2).length >= 23); assert.equal(h.W.hours(0)[0].label, `Now (${hhmm(Date.parse('2026-12-29T23:00Z'))})`, 'the hour nearest to now');
  h.clock.now = T0 + 25 * MIN; assert.equal(h.W.hours(0)[0].label, `Now (${hhmm(T0 + 40 * MIN)})`);
});

test('the reports name the forecast and are told it is one day; off or by hand their payload is what it was', async () => {
  const h = shell(), S = h.S; S.CNSChargers = { get: () => null }; vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'report.js'), 'utf8'), S); S.CNSScheduler.init({ chargers: {} }); const day = () => { const p = S.CNSReport.buildPayload(null); return [plain(p.modelFactors), p.modelSettings.weather, p.modelSettings.wind, p.dayOnly]; };
  S.localStorage.setItem('cns_folder', JSON.stringify([{ id: '1', planeId: 'beta_plane', planeName: 'B', battery: 225, range_km: 500, speed_kmh: 250, tripType: 'one-way', freqN: 1, freqUnit: 'day', flightTimeH: 0.6, chargerId: 'x', originIdent: 'EHRD', originName: 'R', originLat: AP.EHRD.lat, originLon: AP.EHRD.lon, destIdent: 'EHGG', destName: 'G', destLat: AP.EHGG.lat, destLon: AP.EHGG.lon }]));
  assert.deepEqual(day(), [{}, undefined, undefined, undefined]); h.W.setMode('hand'); assert.deepEqual(day(), [{ wind: { fromDeg: 270, kt: 20 } }, undefined, '20 kt from 270° true, the whole plan', undefined]);
  await h.on(); assert.deepEqual(day(), [{ weather: { valid: '29 Dec 2026 14:00 UTC', run: '29 Dec 2026 06:00 UTC', source: 'NOAA GFS', height: 'by aircraft, above the ground' } }, 'Forecast for 29 Dec 2026 14:00 UTC (NOAA GFS, run 29 Dec 2026 06:00 UTC) for the whole day. Cruise height by aircraft, above the ground.', undefined, true]);
  h.W.setAlt(5000); assert.match(day()[1], /Cruise height 5,000 ft above the ground/); assert.equal(h.W.perYear('5 / year'), "this day's weather"); assert.match(text(h.W.netHtml()), /One day is not a year, so there are no figures per year\. Planning aid/);
  S.localStorage.setItem('cns_folder', JSON.stringify([{ id: '2', visit: true, tripType: 'training', planeId: 'beta_plane', battery: 225, range_km: 500, speed_kmh: 250, trainingRangeKm: 100, freqN: 1, freqUnit: 'day', originIdent: 'EHRD', originName: 'R', originLat: AP.EHRD.lat, originLon: AP.EHRD.lon }])); assert.equal(day()[3], undefined, 'expected traffic flies without the wind'); assert.equal(h.W.perYear('5 / year'), '5 / year');
  h.st.server = () => ({ throw: true }); h.W.setHour('2026-12-31T08:00Z'); await settle(); assert.deepEqual(day().slice(0, 2), [{}, 'No forecast was available: planned in still air']); h.W.setMode('off'); assert.deepEqual(day(), [{}, undefined, undefined, undefined]);
});
