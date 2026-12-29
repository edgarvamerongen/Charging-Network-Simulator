/* tests/ui/weather-stub.mjs — /api/weather/* without a server: a script for the page that answers those two routes itself
   (the contract of the forecast: static/weather.js, static/ui/weather.js). The field is the recorded one (45-55 N, 0-15 E),
   given the hour that was asked; from another day on its wind blows the other way, so another hour gives other figures.
   window.__wx: { calls: [url], fail: 0 | HTTP status, late: ms, airports: {ICAO: answer}, temp: °C at every airport }. */
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const FIELD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'weather', 'field-nl-de.json');

export const stub = (set = {}) => `(function () {
  const field = ${fs.readFileSync(FIELD, 'utf8')}, real = window.fetch.bind(window), wx = window.__wx = Object.assign({ calls: [], fail: 0, late: 0, temp: 9 }, ${JSON.stringify(set)});
  const report = (id, more) => Object.assign({ station: id, km: 0, kind: 'report', time: new Date(Date.now() - 12 * 60000).toISOString().slice(0, 16) + 'Z', wind: { from: 240, kt: 13, gust: null }, visM: 10000, visMore: true, ceilFt: 3400, tempC: wx.temp, wx: null, cat: 'ok' }, more);
  wx.airports = Object.assign({ EHLE: {}, EDDF: { wind: { from: 220, kt: 18, gust: 31 }, visM: 4000, visMore: false, ceilFt: 900, wx: '-SHRA BR', cat: 'below' }, EHSE: { station: 'EHGR', km: 18, ceilFt: 2400, cat: 'marginal' }, EHTE: { ceilFt: 1100, cat: 'below' }, EDFE: null }, wx.airports);
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async function (url, o) {
    const u = new URL(String(url && url.url || url), location.href); if (!u.pathname.startsWith('/api/weather/')) return real(url, o);
    wx.calls.push(u.pathname + u.search); const t = u.searchParams.get('t'), now = t === 'now', valid = now ? new Date(Math.floor(Date.now() / 3600e3) * 3600e3).toISOString().slice(0, 16) + 'Z' : t;
    await new Promise((ok, no) => { const id = setTimeout(ok, wx.late); if (o && o.signal) o.signal.addEventListener('abort', () => { clearTimeout(id); no(new DOMException('aborted', 'AbortError')); }); });
    if (wx.fail) return json(wx.fail, { error: 'The weather service gives no answer.' });
    if (u.pathname.endsWith('/field')) { const back = Date.parse(valid) - Date.now() > 12 * 3600e3 ? -1 : 1, turn = a => a.map(l => l.map(v => v == null ? null : v * back));
      return json(200, Object.assign({}, field, { run: new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 11) + '06:00Z', valid, u: turn(field.u), v: turn(field.v) })); }
    const out = {}; u.searchParams.get('ids').split(',').forEach(id => { const a = wx.airports[id]; out[id] = a === null ? null : report(id, Object.assign({}, a, now ? {} : { kind: 'forecast', tempC: null })); });
    return json(200, { source: 'aviationweather.gov', airports: out });
  };
})();`;
/** Have every page this tab opens answer the weather itself. */
export const install = (page, set) => page.send('Page.addScriptToEvaluateOnNewDocument', { source: stub(set) });
