/*
 * Time windows through the whole stack: the scheduler's smart charging under a limit that changes over the day
 * (static/scheduler.js), and the revenue the network screen, the PDF payload and the spreadsheet payload print.
 * Server-free: the flights carry fixed coordinates and times, the engine sizes their charges.
 * Run:  node --test tests/js_windows.test.mjs
 */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict'; import { test } from 'node:test'; import { performance } from 'node:perf_hooks';
import { loadStack, AP } from './golden_capture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'planes.fixture.json'), 'utf8')).find(p => p.id === 'beta_plane');
const plain = v => JSON.parse(JSON.stringify(v));
const W = (from, to, kw = null, eur = null) => ({ from, to, kw, eur });
const DC = { dc_250: { id: 'dc_250', name: '250 kW DC', power_kw: 250 } };
const run = (S, f) => vm.runInContext(fs.readFileSync(path.join(REPO, 'static', f), 'utf8'), S);

// Six aircraft turn at EHGG (two chargers) and recharge at home on six: the home recharges overlap.
const trip = (over = {}) => ({ id: 't-w', planeId: 'beta_plane', planeName: P.name, tripType: 'retour',
  originIdent: 'EHAM', originName: AP.EHAM.name, originLat: AP.EHAM.lat, originLon: AP.EHAM.lon,
  destIdent: 'EHGG', destName: AP.EHGG.name, destLat: AP.EHGG.lat, destLon: AP.EHGG.lon,
  battery: P.battery_kwh, range_km: P.range_km, speed_kmh: P.speed_kmh, chargerId: 'dc_250', chargerName: 'dc_250', chargerPower: 250,
  legEnergy: 60, flightTimeH: 1.1, freqN: 6, freqUnit: 'day', fleetMode: 'separate', ...over });
function setup(home = {}, { settings, trips = [trip()], away = {}, files = [] } = {}) {
  const S = loadStack(); ['tariff.js', ...files].forEach(f => run(S, f)); S.CNSSettings.reset(); if (settings) S.CNSSettings.save(settings);
  S.localStorage.setItem('cns_folder', JSON.stringify(trips));
  S.localStorage.setItem('cns_airport_cfg', JSON.stringify({ EHGG: { chargers: ['dc_250', 'dc_250'], ...away }, EHAM: { chargers: new Array(6).fill('dc_250'), ...home } }));
  S.CNSScheduler.init({ chargers: DC });
  S.CNSScheduler.runGlobal(); S.CNSScheduler.runGlobal();   // write the default take-offs, then settle on them
  return S;
}
const lanes = S => S.CNSScheduler.runGlobal().lanes.map(L => L.rotations.map(r => ({ t: r.takeoff, end: r.end, p: r.phases })));
const charges = (S, ident) => S.CNSScheduler.runGlobal().lanes.flatMap(L => L.rotations.flatMap(r => r.phases)).filter(ph => ph.kind === 'charge' && ph.ident === ident && ph.energy > 0);
const given = ph => { const end = ph.start + ph.dur; return ph.series.reduce((kwh, q, i) => kwh + q.kw * Math.max(0, Math.min(end, i + 1 < ph.series.length ? ph.series[i + 1].t : end) - q.t) / 60, 0); };
const free = setup(), curve = free.CNSScheduler.loadCurve('EHAM'), first = curve.pts.find(p => p.kw > 0).t, last = curve.pts[curve.pts.length - 1].t;
const from = Math.ceil(first) + 5, mid = from + 20;   // windows inside the recharges

test('the fixture overlaps its home recharges (else nothing here would bind)', () => {
  assert.ok(curve.peakKw >= 500 && last - first > 40, `peak ${curve.peakKw} kW, ${first} to ${last}`);
});

test('several windows: the draw never exceeds the limit in force, and every charge gets its energy', () => {
  const home = { gridLimitKw: 700, windows: [W(from, mid, 200), W(mid, mid + 15, 0), W(mid + 30, mid + 90, 350)] };
  for (const eff of [false, true]) {
    const S = setup(home, { settings: { chargerEfficiency: { enabled: eff, value: 0.8 } } }), gm = eff ? 1.25 : 1, c = S.CNSScheduler.loadCurve('EHAM');
    c.pts.forEach((p, i) => { for (let t = p.t; t < (c.pts[i + 1] || p).t; t += 0.25) assert.ok(p.kw * gm <= S.CNSTariff.limitAt(home, t) + 1e-6, `${p.kw * gm} kW at ${t}, limit ${S.CNSTariff.limitAt(home, t)}`); });
    assert.ok(c.pts.some(p => p.t >= from && p.t < mid && Math.abs(p.kw * gm - 200) < 1e-6), 'the window is used in full');
    const list = charges(S, 'EHAM'); assert.equal(list.length, 6);
    list.forEach(ph => assert.ok(Math.abs(given(ph) - ph.energy) / ph.energy < 1e-6, `${given(ph)} kWh of ${ph.energy}`));
    const sm = S.CNSScheduler.smartAt('EHAM'); assert.ok(sm.addedMin > 5 && sm.windowMin > 1 && sm.windowMin <= sm.addedMin + 0.5 && sm.unfinished === 0, JSON.stringify(sm));
  }
});

test('0 kW: a charge in progress pauses and goes on when the window ends, its aircraft leaves later', () => {
  const S = setup({ windows: [W(from, from + 60, 0)] }), c = S.CNSScheduler.loadCurve('EHAM');
  assert.ok(c.pts.filter(p => p.t >= from && p.t < from + 60).every(p => p.kw === 0), 'no draw in the window');
  const paused = charges(S, 'EHAM').filter(ph => ph.start < from && ph.start + ph.dur > from + 60);
  assert.ok(paused.length >= 1); paused.forEach(ph => { assert.ok(Math.abs(given(ph) - ph.energy) < 1e-6); assert.ok(Math.abs(ph.slow - 60) < 1.5, `${ph.slow} min longer`); });
  const sm = S.CNSScheduler.smartAt('EHAM'); assert.ok(Math.abs(sm.windowMin - sm.addedMin) < 1, `all of it is the window's: ${sm.windowMin} of ${sm.addedMin}`);
  assert.equal(S.CNSScheduler.summary('EHAM').overflow, false);
});

test('0 kW until closing time runs past 23:00; 0 kW all day ends, and says the charges cannot finish', () => {
  const late = setup({ windows: [W(420, 1380, 0)] });
  assert.equal(late.CNSScheduler.summary('EHAM').overflow, true); assert.equal(late.CNSScheduler.smartAt('EHAM').unfinished, 0);
  charges(late, 'EHAM').forEach(ph => assert.ok(Math.abs(given(ph) - ph.energy) < 1e-6));
  const never = setup({ windows: [W(0, 1440, 0)] }), sm = never.CNSScheduler.smartAt('EHAM'), sum = never.CNSScheduler.summary('EHAM');
  assert.equal(sm.unfinished, 6); assert.equal(sum.overflow, true); assert.equal(sum.peakKw, 0);
  assert.ok(sum.chargeMin <= 6 * 16 * 60, 'counted to closing time');
  assert.equal(never.CNSScheduler.loadCurve('EHGG').peakKw, free.CNSScheduler.loadCurve('EHGG').peakKw, 'the other airport charges as before');
  // the same cut under a day limit nobody can finish on: what was given counts, not the charger's full power
  const tiny = setup({ gridLimitKw: 1 }); assert.ok(tiny.CNSScheduler.smartAt('EHAM').unfinished > 0); assert.ok(tiny.CNSScheduler.loadCurve('EHAM').peakKw <= 1 + 1e-6, `${tiny.CNSScheduler.loadCurve('EHAM').peakKw} kW`);
  // one aircraft, three rotations: the ones it can no longer fly are not drawn
  const one = setup({ windows: [W(0, 1440, 0)] }, { trips: [trip({ freqN: 3, fleetMode: 'shared' })] });
  assert.equal(one.CNSScheduler.runGlobal().lanes[0].rotations.length, 1);
  assert.ok(one.CNSScheduler.rotationsAt('EHAM')[0].rotations[0].phases.some(p => p.short > 0));
  assert.equal(one.CNSScheduler.instanceStarts(trip({ freqN: 3, fleetMode: 'shared' })).length, 1);
});

test('windows that never bind leave the plan identical, to the second', () => {
  const cases = [W(0, 300, 5), W(from, mid, 1e5), W(from, mid), W(from, mid, null, 0.2), W(from, mid, Math.ceil(curve.peakKw))];
  cases.forEach(w => assert.deepEqual(plain(lanes(setup({ windows: [w] }))), plain(lanes(free)), JSON.stringify(w)));
  assert.deepEqual(plain(lanes(setup({ windows: [W(from, mid, 50)] }, { settings: { smartCharging: { enabled: false } } }))), plain(lanes(free)), 'smart charging off');
  const both = setup({ gridLimitKw: 400, windows: [W(0, 300, 5)] }), day = setup({ gridLimitKw: 400 });
  assert.ok(Math.abs(both.CNSScheduler.smartAt('EHAM').addedMin - day.CNSScheduler.smartAt('EHAM').addedMin) < 1e-6 && both.CNSScheduler.smartAt('EHAM').windowMin === 0, 'the day limit works as before');
});

test('an airport joins only when a delay elsewhere brings it over its window', () => {
  const S = setup({ windows: [W(0, 300, 5)] }, { away: { gridLimitKw: 100 } });   // EHGG binds, EHAM never does
  assert.ok(S.CNSScheduler.smartAt('EHGG').slowed > 0);
  charges(S, 'EHAM').forEach(ph => assert.equal(ph.series, undefined, 'EHAM charges at full power, untouched by the steps'));
  const late = Math.ceil(last) + 5, T = setup({ windows: [W(late, 1440, 5)] }, { away: { gridLimitKw: 60 } });   // the free day is done by then, the delayed one is not
  T.CNSScheduler.loadCurve('EHAM').pts.forEach(p => assert.ok(p.t < late || p.kw <= 5 + 1e-6 || p.t >= 1440, `${p.kw} at ${p.t}`));
});

test('a window over midnight holds on both sides of it', () => {
  const S = setup({ windows: [W(420, 1380, 0), W(1380, 60, 100)] });
  const pts = S.CNSScheduler.loadCurve('EHAM').pts;
  assert.ok(pts.some(p => p.t > 1440 && p.kw > 0), 'the day runs past midnight');
  pts.forEach(p => assert.ok(p.kw <= (p.t < 1380 ? 0 : p.t < 1500 ? 100 : Infinity) + 1e-6, `${p.kw} at ${p.t}`));
});

test('changing a window recalculates, removing it brings the plan back, a what-if keeps the windows', () => {
  const S = setup({ windows: [W(from, mid, 100)] }), key = 'cns_airport_cfg', cfg = JSON.parse(S.localStorage.getItem(key));
  const a = S.CNSScheduler.smartAt('EHAM').addedMin; assert.ok(a > 1);
  cfg.EHAM.windows[0].kw = 50; S.localStorage.setItem(key, JSON.stringify(cfg)); assert.ok(S.CNSScheduler.smartAt('EHAM').addedMin > a + 1);
  const six = S.CNSScheduler.whatIfChargers('EHAM', new Array(6).fill('dc_250'), () => S.CNSScheduler.smartAt('EHAM').addedMin);
  assert.equal(six, S.CNSScheduler.smartAt('EHAM').addedMin);
  const peak = S.CNSScheduler.whatIfChargers('EHAM', new Array(7).fill('dc_250'), () => Math.max(...S.CNSScheduler.loadCurve('EHAM').pts.filter(p => p.t >= from && p.t < mid).map(p => p.kw)));
  assert.ok(peak <= 50 + 1e-6, `${peak} kW in the window with seven chargers`);
  delete cfg.EHAM.windows; S.localStorage.setItem(key, JSON.stringify(cfg)); assert.deepEqual(plain(lanes(S)), plain(lanes(free)));
});

test('bad windows from a share link never break the day', () => {
  for (const bad of ['x', 5, null, {}, [null], [{ from: 'a' }], [W(NaN, 5, 5)], [W(from, from, 1)], [W(from, mid, -5, -5)], [{ from, to: mid, kw: '<img src=x>' }]])
    assert.deepEqual(plain(lanes(setup({ windows: bad }))), plain(lanes(free)), JSON.stringify(bad));
  const S = setup({ windows: [W(from, mid + 10, 100), W(from + 1, mid, 0)] });   // overlapping: the first holds
  const at = t => S.CNSScheduler.loadCurve('EHAM').pts.filter(p => p.t <= t).pop().kw;
  assert.ok(Math.abs(at(from + 5) - 100) < 1e-6, `${at(from + 5)} kW`);
});

test('eighty flights with a limit at their base: the day is planned in well under a second', () => {
  // Re-arming the queue per waiting charge doubled its events per early arrival: 48 flights took minutes.
  const dests = [['EHGG', 53.119, 6.577], ['EHRD', 51.957, 4.437], ['EHEH', 51.45, 5.37], ['EDDL', 51.28, 6.76], ['EBBR', 50.9, 4.48], ['EHBK', 50.91, 5.77], ['EDLP', 51.61, 8.61], ['EDDH', 53.63, 9.99]];
  const trips = dests.map(([id, la, lo]) => trip({ id: 't-' + id, destIdent: id, destName: id, destLat: la, destLon: lo, freqN: 10 }));
  for (const home of [{ chargers: new Array(8).fill('dc_250'), gridLimitKw: 900 }, { chargers: new Array(8).fill('dc_250'), windows: [W(480, 720, 400), W(900, 960, 0), W(1020, 1200, 600)] }]) {
    const S = setup(home, { trips }); S.localStorage.setItem('cns_schedule', S.localStorage.getItem('cns_schedule') + ' ');   // a new stamp: compute again
    const t = performance.now(); S.CNSScheduler.runGlobal(); const ms = performance.now() - t;
    assert.ok(S.CNSScheduler.smartAt('EHAM').slowed > 0); assert.ok(ms < 2000, `${ms.toFixed(0)} ms`);   // about 150 ms on a laptop; the margin is for a loaded test machine
  }
});

test('CNSSettings.hold reads the settings once for a run, nests, and lets go afterwards', () => {
  const S = loadStack().CNSSettings; S.reset();
  const seen = S.hold(() => [S.loadAll(), S.hold(() => S.loadAll())]); assert.deepEqual(seen[0], seen[1]);
  assert.equal(S.hold(() => S.chargeRate()), S.chargeRate()); assert.throws(() => S.hold(() => { throw new Error('x'); }), /x/);
  S.save({ chargeRate: { value: 0.7 } }); assert.equal(S.chargeRate(), 0.7); assert.notEqual(S.loadAll(), S.loadAll());
});

// ---- revenue: the network screen, the PDF payload and the spreadsheet payload ----
/** The network ledger's own row and price code (static/ui/network.js) and the report's payload, in one stack. */
function shell(home, opts) {
  const S = setup(home, opts), none = () => null;
  S.document = { addEventListener() {}, querySelector: none, querySelectorAll: () => [] }; S.location = { search: '' };
  S.CNSState.getRaw = k => S.localStorage.getItem(k); S.CNS_DATA = { planes: [], chargers: Object.values(DC) }; S.CNSChargers = { get: none };
  ['units.js', 'charging.js', 'report.js', 'ui/app.js', 'ui/windows.js', 'ui/network.js'].forEach(f => run(S, f)); S.CHARGERS_BY_ID = DC;
  return S;
}
const rowOf = (S, ident) => S.CNSUI.network.rows().find(a => a.ident === ident), reportOf = (S, ident) => S.CNSReport.buildPayload(null).airports.find(a => a.ident === ident);
/** What economics.py makes of the payload: the shares times the daily energy, each at its own price or the tariff. */
const paid = (a, rate) => a.windows ? a.windows.rows.reduce((s, r) => s + r.share * a.dailyKwh * (r.eur ?? rate), 0) : a.dailyKwh * rate;

test('the revenue on screen is the one the PDF and the spreadsheet get, with weekly flights too', () => {
  const windows = [W(from, mid, 200, 0.95), W(mid, mid + 60, null, 0.15), W(0, 300, 5)];
  for (const trips of [[trip()], [trip({ freqN: 9, freqUnit: 'week' })]]) {
    const S = shell({ windows }, { trips }), a = rowOf(S, 'EHAM'), r = reportOf(S, 'EHAM'), rate = S.CNSSettings.chargeRate();
    const screen = S.CNSUI.network.revOf(a); assert.ok(Math.abs(screen - paid(r, rate)) < 1e-6 * screen, `${screen} on screen, ${paid(r, rate)} in the report`);
    // against the curve itself: every quarter minute at the price that holds then, times the week's average energy
    const pts = S.CNSScheduler.loadCurve('EHAM').pts; let kwh = 0, eur = 0;
    pts.forEach((p, i) => { for (let t = p.t, end = (pts[i + 1] || p).t; t < end; t += 0.01) { const h = Math.min(0.01, end - t) / 60; kwh += p.kw * h; eur += p.kw * h * S.CNSTariff.priceAt({ windows }, t, rate); } });
    assert.ok(Math.abs(S.CNSUI.network.priceOf(a) - eur / kwh) < 1e-4, `${S.CNSUI.network.priceOf(a)} vs ${eur / kwh}`);
    assert.ok(Math.abs(screen - a.kwhAircraft * rate) > 1, 'the windows change the revenue');
    assert.equal(r.windows.rows.length, 4); assert.ok(Math.abs(r.windows.rows.reduce((s, x) => s + x.share, 0) - 1) < 1e-9); assert.deepEqual(plain(r.windows.rows[3].from), null);
  }
});

test('an airport without windows: the global price to the last digit, and the payload it always had', () => {
  const S = shell({ gridLimitKw: 400 }), a = rowOf(S, 'EHAM'), r = reportOf(S, 'EHAM');
  assert.equal(S.CNSUI.network.revOf(a), a.kwhAircraft * S.CNSSettings.chargeRate()); assert.equal('windows' in r, false);
  const P0 = shell({ gridLimitKw: 400, windows: [W(from, mid)] });   // a window that sets nothing yet
  assert.equal('windows' in reportOf(P0, 'EHAM'), false); assert.equal(P0.CNSUI.network.revOf(rowOf(P0, 'EHAM')), S.CNSUI.network.revOf(a));
  const off = shell({ windows: [W(from, mid, 100, 0.2)] }, { settings: { smartCharging: { enabled: false } } }), w = reportOf(off, 'EHAM').windows;
  assert.equal(w.applied, false); assert.ok(off.CNSUI.network.priceOf(rowOf(off, 'EHAM')) < 0.6, 'a price needs no smart charging');
});

test('no power at all reads as a peak of 0 kW, not as the installed chargers', () => {
  const S = shell({ windows: [W(0, 1440, 0)] });
  assert.equal(rowOf(S, 'EHAM').peak, 0); assert.equal(reportOf(S, 'EHAM').peakKw, 0); assert.equal(reportOf(S, 'EHAM').windows.unfinished, 6);
});

test('the airport card: one row per window in day order, from clean numbers only, with what they do', () => {
  const S = shell({ windows: [W(720, 780, null, 0.3), W(from, mid, 100), { from: '"><img src=x>', to: 5, kw: 1 }, { from: 60, to: 120, kw: '<b>', eur: 0.1 }] });
  const html = S.CNSUI.windows.paneHtml(rowOf(S, 'EHAM'));
  assert.doesNotMatch(html, /<img|<b>/); assert.equal((html.match(/class="win"/g) || []).length, 3);
  assert.deepEqual([...html.matchAll(/data-win="from" data-ap="EHAM" data-i="(\d)"/g)].map(m => m[1]).join(''), from < 720 ? '210' : '201');
  assert.match(html, /charging takes [\d: ]+(h|min) longer · average price €0\.\d\d/);
  const one = shell({ windows: [W(from, mid, 100)] }); assert.match(one.CNSUI.windows.paneHtml(rowOf(one, 'EHAM')), /to \d\d:\d\d at most 100 kW: charging takes /);
  const none = shell(); assert.doesNotMatch(none.CNSUI.windows.paneHtml(rowOf(none, 'EHAM')), /class="win|glim-note/);
  const bad = shell({ windows: [W(480, 600, 1e5), W(540, 660, 1e5)] }); assert.match(bad.CNSUI.windows.paneHtml(rowOf(bad, 'EHAM')), /Overlaps 09:00 to 11:00/);
});

test('share links: a build carries the windows and gives them back', async () => {
  const S = shell({ gridLimitKw: 300, windows: [W(from, mid, 0, 0.25), W(1320, 360, 50)] }, { files: ['buildshare.js'] });
  const blob = JSON.parse(JSON.stringify(S.CNSBuildShare.currentBuild())), T = shell();
  assert.deepEqual(blob.cfg.EHAM.windows, [W(from, mid, 0, 0.25), W(1320, 360, 50)]);
  run(T, 'buildshare.js'); T.renderFolder = () => {}; await T.CNSBuildShare.applyBuild(blob, null, { planeById: () => P, chargerById: id => DC[id] });
  assert.deepEqual(plain(T.CNSDemand.loadCfg()), plain(S.CNSDemand.loadCfg()));
  T.CNSScheduler.runGlobal(); assert.deepEqual(plain(T.CNSScheduler.gridLimits()), plain(S.CNSScheduler.gridLimits()));
});
