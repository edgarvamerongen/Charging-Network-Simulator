/*
 * CNSTariff (static/tariff.js): time windows with their own power limit and price. Pure functions, no server.
 * Run:  node --test tests/js_tariff.test.mjs
 */
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import assert from 'node:assert/strict'; import { test } from 'node:test';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const box = { window: {} }; vm.createContext(box);
vm.runInContext(fs.readFileSync(path.join(REPO, 'static', 'tariff.js'), 'utf8'), box);
const T = box.window.CNSTariff;
const plain = v => JSON.parse(JSON.stringify(v));   // out of the vm's realm, so deepEqual compares values only
const W = (from, to, kw = null, eur = null) => ({ from, to, kw, eur });

test('clean keeps usable windows, sorted by start, and drops or neutralises the rest', () => {
  assert.deepEqual(plain(T.clean([W(720, 840, '50', '0.4'), W(480, 600, 100)])), [W(480, 600, 100), W(720, 840, 50, 0.4)]);
  assert.deepEqual(plain(T.clean([null, 'x', {}, W('a', 5), W(60, 60, 1), W(-1, 5, 1), W(0, 1441, 1), [1, 2]])), []);
  assert.deepEqual(plain([W(60, 120, -5, 'free'), W(200, 260, true, 99)].map(T.read)), [W(60, 120), W(200, 260)], 'a senseless power or price is "as usual"');
  assert.deepEqual(plain(T.clean([W(60, 120), W(200, 260, null, 0)])), [W(200, 260, null, 0)], 'a window that sets nothing does nothing; a price of 0 is a price');
  assert.deepEqual(plain(T.clean([W(1320, 0, 0)])), [W(1320, 1440, 0)], 'ending at 00:00 is the end of the day; 0 kW is a limit, not "none"');
  assert.deepEqual(plain(T.clean([W(0, 0, 10), W(1440, 1440, 10)])), [W(0, 1440, 10), W(0, 1440, 10)], 'midnight to midnight is the whole day, as the form reads it');
  for (const bad of [undefined, null, 5, 'abc', {}]) assert.deepEqual(plain(T.clean(bad)), []);
  assert.ok(T.clean(Array.from({ length: 5000 }, (_, i) => W(i % 1400, i % 1400 + 1, 1))).length <= T.MAX);
});

test('overlap: touching windows are fine, a shared minute is not, midnight included', () => {
  assert.equal(T.overlap(W(480, 600), [W(600, 720), W(420, 480)]), null);
  assert.deepEqual(plain(T.overlap(W(480, 600), [W(0, 60), W(599, 720)])), W(599, 720));
  assert.deepEqual(plain(T.overlap(W(300, 420), [W(1320, 360)])), W(1320, 360));
  assert.equal(T.overlap(W(360, 420), [W(1320, 360)]), null);
  assert.deepEqual(plain(T.overlap(W(1380, 60), [W(1320, 1400)])), W(1320, 1400));
});

test('the limit and the price at the edges of a window, over midnight and on the next day', () => {
  const cfg = { gridLimitKw: 300, windows: [W(480, 720, 100, 0.8), W(1320, 360, 0), W(900, 960, null, 0.2)] };
  assert.equal(T.limitAt(cfg, 479), 300);
  assert.equal(T.limitAt(cfg, 480), 100);          // the start belongs to the window
  assert.equal(T.limitAt(cfg, 719.99), 100);
  assert.equal(T.limitAt(cfg, 720), 300);          // the end does not
  assert.equal(T.limitAt(cfg, 1320), 0); assert.equal(T.limitAt(cfg, 1439), 0); assert.equal(T.limitAt(cfg, 0), 0); assert.equal(T.limitAt(cfg, 359), 0);
  assert.equal(T.limitAt(cfg, 360), 300);
  assert.equal(T.limitAt(cfg, 1440 + 500), 100);   // minutes past midnight wrap
  assert.equal(T.limitAt(cfg, 930), 300);          // a price window leaves the limit as usual
  assert.equal(T.priceAt(cfg, 930, 0.6), 0.2); assert.equal(T.priceAt(cfg, 480, 0.6), 0.8); assert.equal(T.priceAt(cfg, 1330, 0.6), 0.6); assert.equal(T.priceAt(cfg, 2370, 0.6), 0.2);
  assert.equal(T.limitAt({ windows: [W(480, 720, 100)] }, 100), null, 'no grid limit outside the window');
  assert.equal(T.limitAt({ gridLimitKw: 200, windows: [W(480, 720, 500)] }, 500), 500, 'a window may also allow more than the day limit');
  assert.equal(T.limitAt(undefined, 100), null); assert.equal(T.priceAt(null, 100, 0.6), 0.6);
});

test('limitSteps covers the whole day; where bad data overlaps the first window of the day wins', () => {
  const st = plain(T.limitSteps({ gridLimitKw: 200, windows: [W(600, 720, 50), W(480, 660, 100)] }));
  assert.deepEqual(st.map(s => [s.from, s.to, s.kw]), [[0, 480, 200], [480, 600, 100], [600, 660, 100], [660, 720, 50], [720, 1440, 200]]);
  assert.deepEqual(plain(T.limitSteps({})), [{ from: 0, to: 1440, w: null, kw: null }]);
});

test('average price against a hand-made case (the same case as tests/test_windows_report.py)', () => {
  // 60 kW from 08:00 to 12:00 = 240 kWh: 60 kWh at 0.30 (08-09), 120 at 0.50 (10-12), 60 at the usual 0.60 (09-10).
  const cfg = { windows: [W(600, 720, null, 0.5), W(480, 540, null, 0.3)] }, pts = [{ t: 480, kw: 60 }, { t: 720, kw: 0 }];
  const r = plain(T.perWindow(cfg, pts, 0.6));
  assert.equal(r.kwh, 240);
  assert.deepEqual(r.rows.map(x => [x.w && x.w.from, x.kwh, x.share, x.price]), [[480, 60, 0.25, 0.3], [600, 120, 0.5, 0.5], [null, 60, 0.25, 0.6]]);
  assert.ok(Math.abs(r.price - 0.475) < 1e-12 && Math.abs(r.eur - 114) < 1e-9, `${r.price} ${r.eur}`);
  assert.equal(T.avgPrice(cfg, pts, 0.6), r.price);
});

test('the average price of a day that runs past midnight, of an empty day and without price windows', () => {
  const cfg = { windows: [W(0, 60, null, 0.1)] };
  assert.ok(Math.abs(T.avgPrice(cfg, [{ t: 1380, kw: 100 }, { t: 1500, kw: 0 }], 0.5) - 0.3) < 1e-12, 'half before midnight, half after');
  assert.equal(T.avgPrice(cfg, [], 0.5), 0.5); assert.equal(T.avgPrice(cfg, undefined, 0.5), 0.5); assert.equal(T.avgPrice(cfg, [{ t: 0, kw: 5 }], 0.5), 0.5);
  assert.equal(T.avgPrice({ windows: [W(0, 60, 10)] }, [{ t: 0, kw: 100 }, { t: 90, kw: 0 }], 0.6), 0.6, 'exactly the global price');
  assert.equal(T.hasPrice(cfg), true); assert.equal(T.hasLimit(cfg), false); assert.equal(T.hasLimit({ windows: [W(0, 60, 0)] }), true); assert.equal(T.hasPrice({}), false);
});

test('suggest: two hours at the start of the largest gap in the operating day', () => {
  assert.deepEqual(plain(T.suggest([])), W(420, 540));
  assert.deepEqual(plain(T.suggest([W(420, 540)])), W(540, 660));
  assert.deepEqual(plain(T.suggest([W(720, 840)])), W(840, 960));
  assert.deepEqual(plain(T.suggest([W(480, 1380)])), W(420, 480), 'a gap shorter than two hours is filled');
  assert.deepEqual(plain(T.suggest([W(420, 1380)])), W(0, 120), 'the operating day is full: the night');
  assert.equal(T.suggest([W(0, 1440)]), null);
});

test('parse: what is typed becomes a window or a reason', () => {
  const f = (from, to, kw = '', eur = '') => ({ from, to, kw, eur }), p = (x, o) => plain(T.parse(x, o || []));
  assert.deepEqual(p(f('08:00', '12:00', '100', '0,45')), { w: W(480, 720, 100, 0.45) });
  assert.deepEqual(p(f('22:00', '00:00', '0')), { w: W(1320, 1440, 0) });
  assert.deepEqual(p(f('00:00', '00:00', '', '.3')), { w: W(0, 1440, null, 0.3) }, 'midnight to midnight is the whole day');
  assert.deepEqual(p(f('08:00', '09:00', '1.500')).w.kw, 1500); assert.deepEqual(p(f('08:00', '09:00', '1,500')).w.kw, 1500); assert.equal(p(f('08:00', '09:00', '99.6')).w.kw, 100);
  assert.match(p(f('', '09:00')).err, /start and an end time/);
  assert.match(p(f('25:00', '09:00')).err, /start and an end time/);
  assert.match(p(f('09:00', '09:00')).err, /same time/);
  for (const bad of ['-5', 'abc', '1e9', '999999']) assert.match(p(f('08:00', '09:00', bad)).err, /power in kW/, bad);
  for (const bad of ['-1', 'x', '45']) assert.match(p(f('08:00', '09:00', '', bad)).err, /euros per kWh/, bad);
  assert.match(p(f('08:00', '12:00'), [W(660, 780)]).err, /Overlaps 11:00 to 13:00/);
});
