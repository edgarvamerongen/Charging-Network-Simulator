/* tests/ui/scenarios/weather-server.mjs — the weather routes (weather.py, airport_weather.py) as the page meets them: asked with
   fetch() from the app's own page, against the real server, with NOAA replaced by tests/weather_stub.py on the harness port + 901
   (where tests/ui/server.sh points CNS_NOMADS_BASE and CNS_AWC_BASE). The stub sends real GRIB2 with made-up weather, so every
   byte goes the whole way: NOAA's format, the store on disk, the cut, gzip, the browser. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const component = 'weather-server';
export const module = 'shell';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300];
const NL_DE = '49,4.5,53.5,9.75';

export default async function run(ctx) {
  const port = +new URL(process.env.CNS_NOMADS_BASE || `http://127.0.0.1:${+new URL(ctx.base).port + 901}`).port, noaa = `http://127.0.0.1:${port}`;
  const stub = spawn(path.join(ROOT, 'venv/bin/python'), [path.join(ROOT, 'tests/weather_stub.py'), String(port)], { cwd: ROOT, stdio: 'inherit' });
  ctx.cleanup(() => stub.kill());
  const hits = () => fetch(noaa + '/hits').then(r => r.json());
  for (let i = 0; ; i++) { try { await hits(); break; } catch (e) { if (i > 50) throw e; await new Promise(ok => setTimeout(ok, 100)); } }

  const v2 = await ctx.v2Page();
  /** GET from inside the page, as the app does it: a 503 with Retry-After is asked again (at most `tries` times). */
  const ask = (url, tries = 1) => v2.evalAsync(`
    const t0 = performance.now(); let r, n = 0;
    for (;;) { n++; r = await fetch(${JSON.stringify(url)}); const later = +r.headers.get('Retry-After'); if (r.status !== 503 || n >= ${tries}) break; await new Promise(ok => setTimeout(ok, Math.min(5, later) * 1000)); }
    const h = k => r.headers.get(k); return { status: r.status, n, ms: Math.round(performance.now() - t0), retry: h('Retry-After'), cache: h('Cache-Control'), zip: h('Content-Encoding'), type: h('Content-Type'), body: await r.json() };`);
  const is = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); };
  const near = (got, want, tol, what) => { if (!(Math.abs(got - want) <= tol)) throw new Error(`${what}: ${got}, wanted ${want}`); };
  const hour = h => new Date((Math.round(Date.now() / 3600e3) + h) * 3600e3).toISOString().slice(0, 16) + 'Z';
  /** The stub's wind (tests/_grib.py made_up) at a longitude, m/s, for a pressure level. */
  const wind = (p, lo, ahead) => { const s = 4 + 30 * Math.log(1100 / p), a = lo * 3 * Math.PI / 180; return [s * Math.cos(a) + ahead * 0.1, s * Math.sin(a)]; };

  await ctx.check('the-first-question-is-answered', async () => {
    const r = await ask(`/api/weather/field?box=${NL_DE}&t=now`, 3), f = r.body; is(r.status, 200, 'status ' + JSON.stringify(f).slice(0, 200));
    is([r.zip, r.type, r.cache], ['gzip', 'application/json', 'private, max-age=60'], 'headers');
    is([f.fmt, f.source, f.valid, f.la0, f.lo0, f.d, f.nla, f.nlo], [1, 'NOAA GFS', hour(0), 49, 4.5, 0.5, 10, 12], 'the field');
    is(Object.keys(f), ['fmt', 'source', 'run', 'valid', 'la0', 'lo0', 'd', 'nla', 'nlo', 'lv', 'u', 'v', 't', 's'], 'keys');
    is([...['u', 'v', 't'].flatMap(k => f[k].map(l => l.length)), ...Object.values(f.s).map(l => l.length)].every(n => n === 120), true, 'sizes');
    const ahead = (Date.parse(f.valid) - Date.parse(f.run)) / 3600e3;
    LEVELS.forEach((p, k) => [0, 5, 11].forEach(i => { const [u, v] = wind(p, 4.5 + i / 2, ahead), at = 7 * 12 + i; near(f.u[k][at] / 10, u, 0.11, `u at ${p} hPa`); near(f.v[k][at] / 10, v, 0.11, `v at ${p} hPa`); }));
    if (r.ms > 15000) throw new Error(`took ${r.ms} ms`);
    return `${r.ms} ms, ${r.n} request(s), run ${f.run}, valid ${f.valid}, level heights ${f.lv.join(' ')}`;
  }, { retry: 0 });

  await ctx.check('the-hours-around-it-are-there-before-they-are-asked', async () => {
    await v2.sleep(9000); const before = await hits(), said = [];
    for (const h of [1, -1, 2]) { const r = await ask(`/api/weather/field?box=${NL_DE}&t=${hour(h)}`); is([r.status, r.body.valid, r.cache], [200, hour(h), 'private, max-age=300'], `hour ${h}`); if (r.ms > 500) throw new Error(`hour ${h} took ${r.ms} ms`); said.push(r.ms); }
    return `${before.field} hours fetched in the background; answers in ${said.join(', ')} ms`;
  }, { retry: 0 });

  await ctx.check('another-area-of-europe-costs-no-fetch', async () => {
    const r = await ask('/api/weather/field?box=57.75,3.5,61.5,7&t=now'); is([r.status, r.body.la0, r.body.lo0, r.body.nla, r.body.nlo], [200, 57.5, 3.5, 9, 8], 'southern Norway');
    return `${r.ms} ms`;
  });

  await ctx.check('across-the-date-line', async () => {
    const r = await ask('/api/weather/field?box=-20,175,-14,-175&t=now', 3), f = r.body; is([r.status, f.lo0, f.nlo], [200, 175, 21], 'Fiji');
    near(f.v[4][20] / 10, wind(900, 185, 0)[1], 0.11, 'v at 175 W'); return `${r.ms} ms, ${r.n} request(s)`;
  });

  await ctx.check('reports-now-forecasts-later', async () => {
    const now = await ask('/api/weather/airports?ids=EHLE,EHSE,EDDF,TNCB,XXXX&t=now'), a = now.body.airports; is(now.status, 200, 'status ' + JSON.stringify(now.body).slice(0, 200));
    is([a.EHLE.station, a.EHLE.kind, a.EHLE.wind, a.EHLE.visM, a.EHLE.visMore, a.EHLE.ceilFt, a.EHLE.tempC, a.EHLE.cat], ['EHLE', 'report', { from: 240, kt: 17, gust: null }, 10000, true, 4300, 9, 'ok'], 'EHLE');
    is([a.EHSE.station, a.EHSE.km, a.EDDF.cat, a.EDDF.wx, a.XXXX], ['EHGR', 26, 'marginal', '-SHRA', null], 'the others');
    const later = await ask(`/api/weather/airports?ids=EHLE&t=${hour(16)}`), b = later.body.airports.EHLE;
    is([b.kind, b.time, b.cat, b.tempC, b.worse], ['forecast', hour(16), 'below', null, 'at times 4,000 m in rain and drizzle, cloud base 800 ft'], 'EHLE tomorrow');
    return `${now.ms} and ${later.ms} ms; ${a.EHLE.raw}`;
  });

  await ctx.check('a-wrong-question-is-a-plain-400', async () => {
    const said = []; for (const q of ['field?box=0,0,85,10', 'field?box=x', `field?box=${NL_DE}&t=2020-01-01T00:00Z`, 'airports?ids=%3Cb%3E', 'airports']) { const r = await ask('/api/weather/' + q); is(r.status, 400, q); said.push(r.body.error); }
    return said.join(' | ');
  });

  await ctx.check('noaa-out-old-hours-stay-new-ones-say-so', async () => {
    await fetch(noaa + '/say?fail=500'); await v2.sleep(1500);
    const old = await ask(`/api/weather/field?box=${NL_DE}&t=now`); is(old.status, 200, 'an hour we have');
    const r = await ask('/api/weather/field?box=11,-71,13.5,-67.25&t=now'); is([r.status, +r.retry > 0, r.body.error], [503, true, 'The weather service does not answer right now. Try again in a few minutes, or type the wind yourself.'], 'an hour we do not have');
    if (r.ms > 9000) throw new Error(`the request hung for ${r.ms} ms`);
    return `${r.ms} ms, Retry-After ${r.retry}`;
  }, { retry: 0 });
}
