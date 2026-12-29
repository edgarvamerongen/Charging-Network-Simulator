/* CNSTariff — time windows with their own power limit and price (pure, no DOM).
 * ------------------------------------------------------------------------------
 * An airport's cfg may carry `windows: [{ from, to, kw, eur }]`: minutes of the day (0..1440), `kw` the grid-side
 * power cap in that window (like gridLimitKw; 0 = no charging) and `eur` the price per charged kWh, each null when
 * the window leaves it as usual. A window may cross midnight (from > to). Outside every window the airport's
 * gridLimitKw and the global price hold. Windows should not overlap (the interface refuses it); where they do, the
 * first one of the day wins, so a bad share link never breaks the simulation.
 * Users: scheduler.js (limits), ui/network.js + report.js (price), ui/windows.js and ui/timeline.js (what is shown).
 */
window.CNSTariff = (function () {
    const DAY = 1440, MAX = 24, MAX_EUR = 10, MAX_KW = 100000;
    const wrap = (m) => ((m % DAY) + DAY) % DAY;
    const num = (v) => (v == null || v === '' || typeof v === 'boolean' || !isFinite(+v)) ? null : +v;
    const clock = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

    /** One stored window as clean numbers, or null when it has no usable times. A power or price that is not a
        sensible number counts as "as usual". `to` runs 1..1440, so a window that ends at midnight reads 24:00. */
    function read(w) {
        if (!w || typeof w !== 'object') return null;
        let from = num(w.from), to = num(w.to);
        if (from == null || to == null || from < 0 || from > DAY || to < 0 || to > DAY) return null;
        from = Math.round(from) % DAY; to = Math.round(to) || DAY;
        if (from === to) return null;
        const kw = num(w.kw), eur = num(w.eur);
        return { from, to, kw: kw != null && kw >= 0 && kw <= MAX_KW ? kw : null, eur: eur != null && eur >= 0 && eur <= MAX_EUR ? Math.round(eur * 1e4) / 1e4 : null };
    }
    const all = (list) => (Array.isArray(list) ? list : []).slice(0, 10 * MAX).map(read).filter(Boolean).slice(0, MAX).sort((a, b) => a.from - b.from);
    /** The windows of a list that set a power or a price, sorted by start (at most MAX: a day of hours). */
    const clean = (list) => all(list).filter(w => w.kw != null || w.eur != null);
    /** "08:00 to 12:00" */
    const label = (w) => clock(w.from) + ' to ' + clock(w.to);
    /** A price as people write it: "0.30", "0.125". */
    const euro = (v) => String(v).length > v.toFixed(2).length ? String(v) : v.toFixed(2);

    // A window as one or two plain stretches of the day (two when it crosses midnight).
    const parts = (w) => w.from < w.to ? [[w.from, w.to]] : [[w.from, DAY], [0, w.to]];
    const holds = (w, m) => w.from < w.to ? m >= w.from && m < w.to : m >= w.from || m < w.to;
    /** The first window of `others` that shares a minute with `w`, or null. */
    const overlap = (w, others) => (others || []).find(o => parts(w).some(a => parts(o).some(b => a[0] < b[1] && b[0] < a[1]))) || null;

    /** The day cut where a clean window starts or ends: [{ from, to, w }] from 0 to 1440, w = the window that holds or null. */
    function cut(ws) {
        const at = [...new Set([0, DAY, ...ws.flatMap(w => [w.from, w.to])])].sort((a, b) => a - b);
        return at.slice(0, -1).map((from, i) => ({ from, to: at[i + 1], w: ws.find(w => holds(w, from)) || null }));
    }
    const dayLimit = (cfg) => { const g = num(cfg && cfg.gridLimitKw); return g > 0 ? g : null; };
    const limitOf = (cfg, w) => w && w.kw != null ? w.kw : dayLimit(cfg);
    const windowAt = (cfg, minute) => { const m = wrap(minute); return clean(cfg && cfg.windows).find(w => holds(w, m)) || null; };
    /** The power limit in force at a minute (grid side, kW), or null for none. Minutes past midnight wrap. */
    const limitAt = (cfg, minute) => limitOf(cfg, windowAt(cfg, minute));
    /** The price per charged kWh at a minute; `base` is the global one. */
    const priceAt = (cfg, minute, base) => { const w = windowAt(cfg, minute); return w && w.eur != null ? w.eur : base; };
    /** The day as steps [{ from, to, w, kw }] from 0 to 1440: the window that holds (null = none) and the limit in force (null = none). */
    const limitSteps = (cfg) => cut(clean(cfg && cfg.windows)).map(s => ({ ...s, kw: limitOf(cfg, s.w) }));

    /** Walk a load curve ([{ t, kw }], a step series: kw holds until the next point) through day steps from limitSteps():
        fn(step, kw, minutes) for every stretch with power. The curve may run past midnight: those minutes fall in the
        steps of the next morning. */
    function walk(steps, pts, fn) {
        (pts || []).forEach((p, i) => {
            const end = i + 1 < pts.length ? pts[i + 1].t : p.t;
            for (let t = p.t; p.kw > 0 && t < end;) {
                const m = wrap(t), s = steps.find(x => m < x.to), next = Math.min(end, t + Math.max(1e-6, s.to - m));   // at least a sliver, so rounding never stalls it
                fn(s, p.kw, next - t); t = next;
            }
        });
    }

    const some = (cfg, k) => !!cfg && Array.isArray(cfg.windows) && clean(cfg.windows).some(w => w[k] != null);
    const hasLimit = (cfg) => some(cfg, 'kw'), hasPrice = (cfg) => some(cfg, 'eur');

    /** What a day's load curve takes in each window. `rows` = every window in day order plus, last, the hours outside
        them (w null): the power limit in force (null = none), kwh, the share of the day's energy, the price per kWh and
        the revenue. `price` is the energy-weighted average, `base` when nothing is charged. */
    function perWindow(cfg, pts, base) {
        const ws = clean(cfg && cfg.windows), kwh = new Map(ws.concat([null]).map(w => [w, 0]));
        walk(cut(ws), pts, (s, kw, min) => kwh.set(s.w, kwh.get(s.w) + kw * min / 60));
        const total = [...kwh.values()].reduce((a, b) => a + b, 0);
        const rows = ws.concat([null]).map(w => { const e = kwh.get(w), price = w && w.eur != null ? w.eur : base;
            return { w, kw: limitOf(cfg, w), kwh: e, share: total > 0 ? e / total : 0, price, eur: e * price }; });
        return { rows, kwh: total, eur: rows.reduce((s, r) => s + r.eur, 0), price: total > 0 ? rows.reduce((s, r) => s + r.share * r.price, 0) : base };
    }
    /** The energy-weighted average price over a load curve; exactly `base` for an airport without price windows. */
    const avgPrice = (cfg, pts, base) => hasPrice(cfg) ? perWindow(cfg, pts, base).price : base;

    /** The times a new window starts with: two hours at the start of the largest gap in the operating day (07:00 to
        23:00), else of the largest gap in the night. null when the day is full. */
    function suggest(list) {
        const ws = all(list); if (ws.length >= MAX) return null;   // one still without power or price counts too
        const free = cut(ws).filter(s => !s.w);
        const gaps = (a, b) => { const out = []; free.forEach(s => { const from = Math.max(a, s.from), to = Math.min(b, s.to), last = out[out.length - 1];
            if (from < to) { if (last && last.to === from) last.to = to; else out.push({ from, to }); } }); return out; };
        const best = (g) => g.reduce((m, x) => !m || x.to - x.from > m.to - m.from ? x : m, null);
        const g = best(gaps(7 * 60, 23 * 60)) || best(gaps(23 * 60, DAY).concat(gaps(0, 7 * 60)));
        return g ? { from: g.from, to: Math.min(g.to, g.from + 120), kw: null, eur: null } : null;
    }

    /** "08:30" → 510; null when it is not a time. */
    const minuteOf = (s) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(s == null ? '' : s).trim()); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
    /** A typed number: '' = null (as usual), NaN when it is not one. A decimal comma is fine; for a power "1,500" and
        "1.500" are fifteen hundred. */
    function numberOf(s, thousands) {
        const v = String(s == null ? '' : s).trim(); if (!v) return null;
        if (thousands && /^\d{1,3}([., ]\d{3})+$/.test(v)) return +v.replace(/[., ]/g, '');
        return /^\d*[.,]?\d+$|^\d+[.,]$/.test(v) ? +v.replace(',', '.') : NaN;
    }
    /** The four typed fields of a row as a window, checked against the airport's other windows: { w } or { err }. */
    function parse(f, others) {
        const from = minuteOf(f.from), to = minuteOf(f.to), kw = numberOf(f.kw, true), eur = numberOf(f.eur);
        if (from == null || to == null) return { err: 'Enter a start and an end time.' };
        if (from === to && from !== 0) return { err: 'The start and the end are the same time.' };
        if (kw !== null && !(kw <= MAX_KW)) return { err: 'Enter the power in kW, for example 100. Use 0 for no charging, or leave it empty.' };
        if (eur !== null && !(eur <= MAX_EUR)) return { err: 'Enter the price in euros per kWh, for example 0.45, or leave it empty.' };
        const w = { from, to: to || DAY, kw: kw == null ? null : Math.round(kw), eur: eur == null ? null : Math.round(eur * 1e4) / 1e4 }, o = overlap(w, others);
        return o ? { err: `Overlaps ${label(o)}. Not saved: windows cannot overlap.` } : { w };
    }

    return { DAY, MAX, read, clean, label, clock, euro, overlap, limitSteps, limitAt, priceAt, walk, hasLimit, hasPrice, perWindow, avgPrice, suggest, parse };
})();
