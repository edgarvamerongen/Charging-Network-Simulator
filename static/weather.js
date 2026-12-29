/*
 * CNSWeather — one hour of forecast over an area, and the wind it puts on a leg.
 * ------------------------------------------------------------------------------
 * A FIELD is what GET /api/weather/field answers, checked: wind and temperature on a few levels (heights above SEA
 * level) over a latitude/longitude grid, plus the terrain, the 10 m wind and the 2 m temperature. Aircraft fly at a
 * height above the GROUND, so for each height asked the field is first cut level at that height over its own terrain
 * (slab): levels below the terrain are skipped, very low flight falls between the 10 m wind and the first level above it.
 * Everything after that is a flat map: bilinear between the four nodes around a point.
 *
 * leg() flies a great circle in pieces of at most 50 km: per piece the wind triangle with its own course and its own
 * wind, the air kilometres added up. CNSSettings.windLeg calls it when the plan's wind is the forecast.
 *
 * One field is in force at a time. It lives under its own storage key, and the settings hold only its KEY, a hash of
 * its content: every cache that keys on the settings notices another field. pack()/unpack() write a field as a short
 * text without losing a digit; the same text goes into share links (freeze), cut to the area and levels in use.
 *
 * Pure, except keep()/get() (storage). No DOM, no fetch. Loads before settings.js is used, not before it is loaded.
 */
window.CNSWeather = (function () {
    'use strict';
    const STORE = 'cns_weather', RAD = Math.PI / 180, EARTH = 6371;   // routing.js's earth radius
    const PIECE_KM = 50, KMH = 0.36;                                  // 0.1 m/s in km/h
    const MAX_NODES = 50000, MAX_LEVELS = 24;
    const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z$/;

    // ---------- checking what came in ---------------------------------------
    /** A grid column of numbers as Float64Array (missing = NaN), or null when it is no such thing. */
    function _nums(a, n, lim) {
        if (!Array.isArray(a) || a.length !== n) return null;
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const v = a[i];
            if (v === null) { out[i] = NaN; continue; }
            if (typeof v !== 'number' || !(Math.abs(v) <= lim)) return null;
            out[i] = Math.round(v);
        }
        return out;
    }
    const _blank = (n) => new Float64Array(n).fill(NaN);
    /** Position and size of the grid, checked: { la0, lo0, d, nla, nlo } or null. */
    function _grid(la0, lo0, d, nla, nlo) {
        const ok = [la0, lo0, d].every(Number.isFinite) && Number.isInteger(nla) && Number.isInteger(nlo)
            && d > 0 && d <= 10 && nla >= 2 && nlo >= 2 && nla * nlo <= MAX_NODES
            && la0 >= -90 && la0 + (nla - 1) * d <= 90 + 1e-6 && Math.abs(lo0) <= 360 && (nlo - 1) * d <= 360 + 1e-6;
        return ok ? { la0, lo0, d, nla, nlo } : null;
    }
    const _levels = (lv) => Array.isArray(lv) && lv.length > 0 && lv.length <= MAX_LEVELS
        && lv.every((h, k) => Number.isFinite(h) && Math.abs(h) < 40000 && (!k || h > lv[k - 1]));
    const _text = (s, most) => String(s == null ? '' : s).replace(/[^\x20-\x7e]/g, '').slice(0, most || 40);

    /** The server's answer as a field, or null when anything in it is not what the contract says. */
    function check(raw) {
        if (!raw || typeof raw !== 'object' || raw.fmt !== 1 || !ISO.test(raw.run) || !ISO.test(raw.valid) || !_levels(raw.lv)) return null;
        const g = _grid(raw.la0, raw.lo0, raw.d, raw.nla, raw.nlo); if (!g) return null;
        const n = g.nla * g.nlo, col = (name, lim) => Array.isArray(raw[name]) && raw[name].length === raw.lv.length ? raw[name].map((a) => _nums(a, n, lim)) : [null];
        const u = col('u', 2000), v = col('v', 2000), t = col('t', 1500), s = raw.s || {};
        const f = Object.assign(g, { source: _text(raw.source), run: raw.run, valid: raw.valid, lv: raw.lv.slice(), u, v, t,
            z: _nums(s.z, n, 9000), su: _nums(s.u, n, 2000), sv: _nums(s.v, n, 2000), st: _nums(s.t, n, 1500) });
        return [...u, ...v, ...t, f.z, f.su, f.sv, f.st].every(Boolean) ? f : null;
    }

    // ---------- the field at one height above the ground ----------------------
    /** Per node, which two heights the wind at `altM` lies between: fn(node, lower, upper, weight of the upper); -1 is the
     *  10 m wind, and a node without any wind is not reported. */
    function _between(f, altM, fn) {
        for (let i = 0, n = f.nla * f.nlo; i < n; i++) {
            const ground = Number.isFinite(f.z[i]) ? f.z[i] : 0, h = ground + altM;
            let lo = -2, hLo = 0, hi = -2, hHi = 0;
            if (Number.isFinite(f.su[i]) && Number.isFinite(f.sv[i])) { if (altM >= 10) { lo = -1; hLo = ground + 10; } else { hi = -1; hHi = ground + 10; } }
            for (let k = 0; k < f.lv.length; k++) {
                const at = f.lv[k];
                if (at <= ground + 10 || !Number.isFinite(f.u[k][i]) || !Number.isFinite(f.v[k][i])) continue;   // below the terrain: meaningless
                if (at <= h) { lo = k; hLo = at; } else { if (hi === -2) { hi = k; hHi = at; } break; }
            }
            if (lo === -2 && hi === -2) continue;
            if (lo === -2) fn(i, hi, hi, 0); else if (hi === -2) fn(i, lo, lo, 0); else fn(i, lo, hi, (h - hLo) / (hHi - hLo));
        }
    }
    const _slabs = new WeakMap();
    /** Wind (km/h to the east and north) and temperature (°C) at `altM` above the ground on every node, and the strongest
     *  wind among them: between the nodes it is never stronger. Kept per field and height. */
    function slab(f, altM) {
        altM = Math.round(Math.max(0, +altM || 0));
        let per = _slabs.get(f); if (!per) _slabs.set(f, per = new Map());
        let S = per.get(altM); if (S) return S;
        const n = f.nla * f.nlo; S = { f, u: _blank(n), v: _blank(n), t: _blank(n), max: 0, full: true };
        const pick = (levels, ground, k, i) => (k < 0 ? ground[i] : levels[k][i]);
        let have = 0;
        _between(f, altM, (i, a, b, w) => {
            const mix = (levels, ground) => { const p = pick(levels, ground, a, i); return a === b ? p : p + (pick(levels, ground, b, i) - p) * w; };
            S.u[i] = mix(f.u, f.su) * KMH; S.v[i] = mix(f.v, f.sv) * KMH; S.t[i] = mix(f.t, f.st) / 10;
            S.max = Math.max(S.max, Math.hypot(S.u[i], S.v[i])); have++;
        });
        S.full = have === n;
        if (per.size > 12) per.clear();
        per.set(altM, S); return S;
    }

    // ---------- between the nodes ----------------------------------------------
    const _at = { i: 0, j: 0, x: 0, y: 0 };   // the last cell found: its south-west node and the place in it
    /** Finds the cell of a point; false outside the area. Longitudes may be written either way round. */
    function _cell(f, lat, lon) {
        const y = (lat - f.la0) / f.d; let x = lon - f.lo0;
        if (x < -1e-6 || x >= 360) x = ((x % 360) + 360) % 360;
        x /= f.d;
        if (!(y >= -1e-6 && y <= f.nla - 1 + 1e-6)) return false;
        if (!(x <= f.nlo - 1 + 1e-6)) return false;
        _at.j = Math.max(0, Math.min(f.nla - 2, Math.floor(y))); _at.i = Math.max(0, Math.min(f.nlo - 2, Math.floor(x)));
        _at.y = Math.max(0, Math.min(1, y - _at.j)); _at.x = Math.max(0, Math.min(1, x - _at.i));
        return true;
    }
    /** Bilinear in the last cell; a missing corner leaves its share to the others, NaN when none is left. */
    function _mix(f, a) {
        const k = _at.j * f.nlo + _at.i, x = _at.x, y = _at.y;
        const p = a[k], q = a[k + 1], r = a[k + f.nlo], s = a[k + f.nlo + 1];
        const all = (p * (1 - x) + q * x) * (1 - y) + (r * (1 - x) + s * x) * y;
        if (all === all) return all;
        let sum = 0, w = 0;
        [[p, (1 - x) * (1 - y)], [q, x * (1 - y)], [r, (1 - x) * y], [s, x * y]].forEach(([v, c]) => { if (Number.isFinite(v) && c > 0) { sum += v * c; w += c; } });
        return w > 1e-9 ? sum / w : NaN;
    }
    const _told = (u, v, t) => (Number.isFinite(u) && Number.isFinite(v)
        ? { fromDeg: (Math.atan2(-u, -v) / RAD + 360) % 360, kt: Math.hypot(u, v) / 1.852, tempC: Number.isFinite(t) ? t : null } : null);
    /** Wind and temperature at a point, `altM` above the ground: { fromDeg, kt, tempC }, null outside the area. */
    function at(f, lat, lon, altM) {
        if (!f || !_cell(f, +lat, +lon)) return null;
        const S = slab(f, altM); return _told(_mix(f, S.u), _mix(f, S.v), _mix(f, S.t));
    }
    /** The same at the surface: the 10 m wind and the 2 m temperature. */
    function ground(f, lat, lon) {
        if (!f || !_cell(f, +lat, +lon)) return null;
        return _told(_mix(f, f.su) * KMH, _mix(f, f.sv) * KMH, _mix(f, f.st) / 10);
    }
    /** The strongest wind anywhere in the area at that height, in km/h. */
    const strongestKmh = (f, altM) => slab(f, altM).max;

    // ---------- the wind on a leg --------------------------------------------------
    /** The wind triangle over a whole leg from -> to ({lat, lon}): the same figures as CNSSettings.windLeg gives for a
     *  typed wind (its formula, with the wind as a vector), plus `gap`: the share of the leg outside the area, flown in
     *  still air. A piece takes the course at its start and the wind at its middle. */
    function leg(f, from, to, altM, tas) {
        const S = slab(f, altM);
        const la1 = +from.lat * RAD, lo1 = +from.lon * RAD, la2 = +to.lat * RAD, lo2 = +to.lon * RAD;
        const ax = Math.cos(la1) * Math.cos(lo1), ay = Math.cos(la1) * Math.sin(lo1), az = Math.sin(la1);
        const bx = Math.cos(la2) * Math.cos(lo2), by = Math.cos(la2) * Math.sin(lo2), bz = Math.sin(la2);
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;            // the pole of the great circle
        const sin = Math.sqrt(nx * nx + ny * ny + nz * nz), ang = Math.atan2(sin, ax * bx + ay * by + az * bz);
        const same = !(sin > 1e-12); if (!same) { nx /= sin; ny /= sin; nz /= sin; }
        const qx = ny * az - nz * ay, qy = nz * ax - nx * az, qz = nx * ay - ny * ax;            // the direction of flight at `from`
        const n = Math.max(1, Math.ceil(ang * EARTH / PIECE_KM - 1e-9)), half = ang / n / 2, ch = Math.cos(half), sh = Math.sin(half);
        let c = 1, s = 0, air = 0, headSum = 0, wcaSum = 0, gap = 0, ok = true;
        for (let k = 0; k < n; k++) {
            // the piece's start: position P = A cos + Q sin, direction T = Q cos - A sin, read as east and north
            const px = ax * c + qx * s, py = ay * c + qy * s, r = Math.max(1e-12, Math.sqrt(px * px + py * py));   // not Math.hypot: the route search comes here for every leg it looks at
            const tx = qx * c - ax * s, ty = qy * c - ay * s, tz = qz * c - az * s;
            const east = same ? 0 : (px * ty - py * tx) / r, north = same ? 1 : tz / r;
            let c2 = c * ch - s * sh, s2 = s * ch + c * sh;                                      // half a piece on: its middle
            const mz = az * c2 + qz * s2, lat = Math.asin(Math.max(-1, Math.min(1, mz))) / RAD, lon = Math.atan2(ay * c2 + qy * s2, ax * c2 + qx * s2) / RAD;
            c = c2 * ch - s2 * sh; s = s2 * ch + c2 * sh;
            const inside = _cell(f, lat, lon), u = inside ? _mix(f, S.u) : NaN, v = inside ? _mix(f, S.v) : NaN;
            if (!(u === u && v === v)) { air += 1; gap += 1; continue; }
            const head = -(u * east + v * north), cross = v * east - u * north;
            headSum += head;
            if (Math.abs(cross) >= tas) { ok = false; air += 10; wcaSum += 90; continue; }
            const gs = Math.sqrt(tas * tas - cross * cross) - head;
            wcaSum += Math.asin(cross / tas) / RAD;
            if (!(gs > tas / 10)) { ok = false; air += 10; } else air += tas / gs;
        }
        const factor = air / n;
        return { factor, gsKmh: ok ? tas / factor : 0, headKt: headSum / n / 1.852, wcaDeg: wcaSum / n, ok, gap: gap / n };
    }

    // ---------- areas ----------------------------------------------------------------
    /** The smallest box around points ({lat, lon}) plus a margin, in whole degrees outward: { la0, lo0, la1, lo1 }.
     *  lo0 is in -180..180 and lo1 runs on past 180, so a route over the date line stays short. null without points. */
    function boxOf(points, marginKm) {
        const p = (points || []).filter((q) => q && Number.isFinite(+q.lat) && Number.isFinite(+q.lon)); if (!p.length) return null;
        const las = p.map((q) => +q.lat), los = p.map((q) => ((+q.lon % 360) + 540) % 360 - 180).sort((a, b) => a - b);
        let start = 0, widest = los[0] + 360 - los[los.length - 1];                              // the widest empty stretch is what the box leaves out
        for (let i = 1; i < los.length; i++) if (los[i] - los[i - 1] > widest) { widest = los[i] - los[i - 1]; start = i; }
        const span = 360 - widest, dLat = Math.max(0, +marginKm || 0) / 111.19;
        const la0 = Math.max(-90, Math.floor(Math.min(...las) - dLat)), la1 = Math.min(90, Math.ceil(Math.max(...las) + dLat));
        const dLon = dLat / Math.max(0.15, Math.cos(Math.min(89, Math.max(Math.abs(Math.min(...las)), Math.abs(Math.max(...las)))) * RAD));
        let lo0 = Math.floor(los[start] - dLon), lo1 = Math.ceil(los[start] + span + dLon);
        if (lo1 - lo0 >= 360) { lo0 = -180; lo1 = 180; }
        while (lo0 < -180) { lo0 += 360; lo1 += 360; }
        return { la0, lo0, la1, lo1 };
    }
    /** Every point inside the field's area? */
    const covers = (f, points) => !!f && (points || []).every((p) => _cell(f, +p.lat, +p.lon));
    /** Columns [first, count] of the grid that hold lo0..lo1, or all of them when the box is not inside it. */
    function _cols(f, lo0, lo1) {
        const west = (((lo0 - f.lo0) % 360) + 360) % 360, last = (f.nlo - 1) * f.d;
        const from = west <= last ? west : 0, to = west <= last ? west + (lo1 - lo0) : last;
        const i0 = Math.max(0, Math.min(f.nlo - 2, Math.floor(from / f.d + 1e-6))), i1 = Math.max(i0 + 1, Math.min(f.nlo - 1, Math.ceil(to / f.d - 1e-6)));
        return [i0, i1 - i0 + 1];
    }
    /** The part of a field inside a box, every `step`-th node of it and only the levels `keep` lists (default: all). At
     *  the far edge a coarser grid repeats the last node, so the area never gets smaller than the box. */
    function cut(f, box, step, keep) {
        const k = Math.max(1, Math.floor(step || 1)), b = box || { la0: f.la0, la1: f.la0 + (f.nla - 1) * f.d, lo0: f.lo0, lo1: f.lo0 + (f.nlo - 1) * f.d };
        const j0 = Math.max(0, Math.min(f.nla - 2, Math.floor((b.la0 - f.la0) / f.d + 1e-6))), j1 = Math.max(j0 + 1, Math.min(f.nla - 1, Math.ceil((b.la1 - f.la0) / f.d - 1e-6)));
        const [i0, ni] = _cols(f, b.lo0, b.lo1), last = i0 + ni - 1;
        const la0 = f.la0 + j0 * f.d, d = f.d * k, nlo = Math.max(2, Math.ceil((ni - 1) / k) + 1);
        let nla = Math.max(2, Math.ceil((j1 - j0) / k) + 1); while (nla > 2 && la0 + (nla - 1) * d > 90 + 1e-6) nla--;   // no row past the pole
        const take = (a) => { const o = new Float64Array(nla * nlo); for (let j = 0; j < nla; j++) for (let i = 0; i < nlo; i++) o[j * nlo + i] = a[Math.min(j1, j0 + j * k) * f.nlo + Math.min(last, i0 + i * k)]; return o; };
        const ls = keep || f.lv.map((_, l) => l); let lo0 = f.lo0 + i0 * f.d; if (lo0 > 180) lo0 -= 360;
        const each = (levels) => ls.map((l) => take(levels[l]));
        return { source: f.source, run: f.run, valid: f.valid, la0, lo0, d, nla, nlo, lv: ls.map((l) => f.lv[l]), u: each(f.u), v: each(f.v), t: each(f.t), z: take(f.z), su: take(f.su), sv: take(f.sv), st: take(f.st) };
    }

    // ---------- a field as a short text --------------------------------------------------
    // Whole numbers, each as its difference with the node before it (at the start of a row: with the row below), one
    // byte for a small difference, more for a large one; 0 = missing. Nothing is lost.
    const _columns = (f, temps) => [...f.u, ...f.v, ...(temps ? f.t : []), f.z, f.su, f.sv, f.st];
    function _write(cols, nlo) {
        const out = [];
        cols.forEach((a) => {
            let row = 0, prev = 0;
            for (let i = 0; i < a.length; i++) {
                if (i % nlo === 0) prev = row;
                const v = a[i]; if (!Number.isFinite(v)) { out.push(0); continue; }
                let d = v - prev; d = (d >= 0 ? 2 * d : -2 * d - 1) + 1; prev = v; if (i % nlo === 0) row = v;
                while (d > 127) { out.push((d % 128) + 128); d = Math.floor(d / 128); }
                out.push(d);
            }
        });
        let bin = ''; for (let i = 0; i < out.length; i += 8192) bin += String.fromCharCode.apply(null, out.slice(i, i + 8192));
        return btoa(bin);
    }
    function _read(text, count, n, nlo, lims) {
        const bin = atob(text), cols = []; let p = 0;
        for (let q = 0; q < count; q++) {
            const a = new Float64Array(n); let row = 0, prev = 0;
            for (let i = 0; i < n; i++) {
                if (i % nlo === 0) prev = row;
                let d = 0, m = 1, b; do { if (p >= bin.length || m > 2097152) return null; b = bin.charCodeAt(p++); d += (b & 127) * m; m *= 128; } while (b > 127);
                if (d === 0) { a[i] = NaN; continue; }
                d--; prev += d % 2 ? -(d + 1) / 2 : d / 2; if (i % nlo === 0) row = prev;
                if (Math.abs(prev) > lims) return null; a[i] = prev;
            }
            cols.push(a);
        }
        return p === bin.length ? cols : null;
    }
    /** A field as a small plain object (the text in `b`); `temps` false leaves the temperatures aloft out. */
    function pack(f, temps) {
        const keep = temps !== false;
        return { f: 1, s: f.source, r: f.run, h: f.valid, g: [f.la0, f.lo0, f.d, f.nla, f.nlo], lv: f.lv.slice(), t: keep ? 1 : 0, b: _write(_columns(f, keep), f.nlo) };
    }
    /** pack() undone, checked like an answer of the server: from a link it can be anything. null when it is no field. */
    function unpack(o) {
        try {
            if (!o || o.f !== 1 || !ISO.test(o.r) || !ISO.test(o.h) || !_levels(o.lv) || !Array.isArray(o.g) || typeof o.b !== 'string') return null;
            const g = _grid(...o.g); if (!g) return null;
            const n = g.nla * g.nlo, L = o.lv.length, temps = o.t === 1, c = _read(o.b, L * (temps ? 3 : 2) + 4, n, g.nlo, 9000); if (!c) return null;
            const rest = c.slice(-4);
            return Object.assign(g, { source: _text(o.s), run: o.r, valid: o.h, lv: o.lv.slice(), u: c.slice(0, L), v: c.slice(L, 2 * L), t: temps ? c.slice(2 * L, 3 * L) : o.lv.map(() => _blank(n)),
                z: rest[0], su: rest[1], sv: rest[2], st: rest[3] });
        } catch (e) { return null; }   // not base64
    }
    /** The key of a field: a hash of all that is in it. */
    function keyOf(packed) {
        const s = JSON.stringify(packed); let a = 0xdeadbeef, b = 0x41c6ce57;
        for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
        a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
        return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
    }

    // ---------- the field in force ---------------------------------------------------------
    const _held = new Map();   // key -> { f, got, air }: this page's last few
    let _none = '';            // a key known not to be here: get() runs for every leg
    /** Keep a field (in this page and in storage) and return its key. `extra`: { got: when it was loaded (ms), air: the
     *  airports' weather saved with a link }. */
    function keep(f, extra) {
        const p = pack(f), key = keyOf(p), x = Object.assign({ got: null, air: null }, extra);
        _held.delete(key); _held.set(key, Object.assign({ f }, x)); if (_held.size > 6) _held.delete(_held.keys().next().value);
        _none = '';
        try { localStorage.setItem(STORE, JSON.stringify({ k: key, got: x.got, air: x.air, p })); } catch (e) { /* storage full or private: this page still has it */ }
        return key;
    }
    function _entry(key) {
        if (!key || key === _none) return null;
        if (_held.has(key)) return _held.get(key);
        let o = null; try { o = JSON.parse(localStorage.getItem(STORE)); } catch (e) { /* unreadable: as if there is none */ }
        const f = o && o.k === key ? unpack(o.p) : null;
        if (!f) { _none = key; return null; }
        const x = { f, got: Number.isFinite(o.got) ? o.got : null, air: o.air && typeof o.air === 'object' ? o.air : null }; _held.set(key, x); return x;
    }
    /** The field with this key, null when it is not here. */
    const get = (key) => { const x = _entry(key); return x ? x.f : null; };
    /** What was kept beside it: { got, air }. */
    const about = (key) => { const x = _entry(key); return x ? { got: x.got, air: x.air } : { got: null, air: null }; };
    /** The key of a field held by this page for that hour (ISO) over these points, '' when there is none. */
    function find(valid, points) { for (const [k, x] of [..._held].reverse()) if (x.f.valid === valid && x.got && covers(x.f, points)) return k; return ''; }

    // ---------- links -------------------------------------------------------------------------
    const KINDS_M = [450, 900, 3000, 6000];   // CNSSettings.cruiseAltM by kind
    /** The levels the wind at these heights is read from. */
    function _used(f, alts) { const on = new Set(); alts.forEach((h) => _between(f, h, (i, a, b) => { if (a >= 0) on.add(a); if (b >= 0) on.add(b); })); const l = [...on].sort((a, b) => a - b); return l.length ? l : [0]; }
    /** A field for a share link, at most `room` bytes: only the levels in use, then a smaller area around the points, then
     *  a coarser grid. While only levels and area are cut, every leg gets the same wind to the last digit. null when it
     *  can't be made small enough. */
    function freeze(f, o) {
        const box = (km) => { const b = boxOf(o.points, km), all = { la0: f.la0, la1: f.la0 + (f.nla - 1) * f.d }; return b && { la0: Math.max(b.la0, all.la0), la1: Math.min(b.la1, all.la1), lo0: b.lo0, lo1: b.lo1 }; };
        const alts = (o.alts || []).map((a) => Math.round(Math.max(0, +a || 0)));
        for (const [km, step] of [[0, 1], [300, 1], [150, 1], [150, 2], [150, 3], [150, 4], [80, 6]]) for (const others of [KINDS_M, []]) {   // the other kinds' heights when there is room: who opens it may pick another aircraft
            const g = cut(f, km ? box(km) : null, step), p = pack(cut(g, null, 1, _used(g, [...new Set([...alts, ...others])])), false);
            if (step > 1) p.c = step;
            if (JSON.stringify(p).length <= o.room) return p;
        }
        return null;
    }
    /** Bytes a value takes as the server counts them (Python's json.dumps: a space after every , and :, \uXXXX). */
    function _bytes(x) { const s = JSON.stringify(x); let n = s.length; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 126) n += 5; else if (c === 44 || c === 58) n++; } return n; }
    const LINK_MAX = 40000, SERVER_MAX = 62000;   // shares.py refuses 64 KB
    const NO_LIVE = { mode: undefined, key: undefined, hour: undefined, now: undefined, altFt: undefined, frozen: undefined };
    /** Put the forecast in force into a link's state ({ ms: settings, … }). `o`: { points, alts (heights in use), air }.
     *  Without a forecast (still loading, or it failed) the figures are in still air, and so is the link. */
    function intoLink(state, o) {
        const w = state.ms && state.ms.wind; if (!w || w.mode !== 'live') return state;
        const f = get(w.key), rest = _bytes(state) + _bytes(o.air || null) + 40;
        const p = f && freeze(f, { points: o.points, alts: o.alts, room: Math.max(LINK_MAX - rest, Math.min(8000, SERVER_MAX - rest)) });
        if (!p) { const { wind, ...ms } = state.ms; const out = Object.assign({}, state); if (Object.keys(ms).length) out.ms = ms; else delete out.ms; return out; }
        if (o.air && Object.keys(o.air).length) p.a = o.air;
        return Object.assign({}, state, { wx: p, ms: Object.assign({}, state.ms, { wind: Object.assign({}, w, { key: undefined, now: undefined, hour: f.valid, frozen: true }) }) });
    }
    /** The settings of a link, with its weather kept here and in force. Every wind setting the link does not name is
     *  cleared, or the reader's own forecast would show through. `cleanAir`: checks one airport's saved weather. */
    function fromLink(state) {
        const ms = state && state.ms; if (!ms || typeof ms !== 'object' || !ms.wind || typeof ms.wind !== 'object') return ms;
        const w = Object.assign({}, NO_LIVE, ms.wind);
        if (w.mode === 'live') {
            const f = unpack(state.wx); w.frozen = true; w.now = undefined; w.key = undefined;
            w.hour = f ? f.valid : undefined; if (f) w.key = keep(f, { air: airports(state.wx.a) });
        } else Object.assign(w, NO_LIVE);
        return Object.assign({}, ms, { wind: w });
    }

    // ---------- airport conditions (GET /api/weather/airports) ------------------------------------
    const _cat = (c) => (['below', 'marginal', 'ok'].includes(c) ? c : null);
    const _n = (v, lo, hi) => (typeof v === 'number' && v >= lo && v <= hi ? v : null);
    /** The answer's airports, each checked: from the server or from a link. A known airport without a station is null. */
    function airports(raw) {
        const out = {}; if (!raw || typeof raw !== 'object') return out;
        Object.keys(raw).slice(0, 60).forEach((id) => {
            const a = raw[id]; if (!/^[A-Za-z0-9-]{2,12}$/.test(id)) return;
            if (!a || typeof a !== 'object') { out[id] = null; return; }
            const w = a.wind && typeof a.wind === 'object' ? a.wind : null, kt = w ? _n(w.kt, 0, 250) : null;
            out[id] = { station: /^[A-Z0-9-]{2,12}$/.test(a.station) ? a.station : '', km: _n(a.km, 0, 1000) || 0, kind: a.kind === 'forecast' ? 'forecast' : 'report', time: ISO.test(a.time) ? a.time : null,
                wind: kt == null ? null : { from: _n(w.from, 0, 360), kt, gust: _n(w.gust, 0, 300) }, visM: _n(a.visM, 0, 200000), visMore: a.visMore === true, ceilFt: _n(a.ceilFt, 0, 60000), tempC: _n(a.tempC, -95, 65),
                wx: typeof a.wx === 'string' && /^[-+A-Z /]{1,60}$/.test(a.wx) ? a.wx : null, cat: _cat(a.cat),
                // what the server may add: nothing is known of the clouds, and what comes and goes in the hour, in words
                ...(a.ceilUnknown === true ? { ceilUnknown: true } : {}), ...(typeof a.worse === 'string' && a.worse ? { worse: _text(a.worse, 240), worseCat: _cat(a.worseCat) } : {}) };
        });
        return out;
    }

    /** Are these trips' figures one day's weather? Then nothing may be counted up to a year. Expected traffic and
     *  training circuits fly without the wind. */
    const dayOnly = (trips) => !!(window.CNSSettings && CNSSettings.forecast && CNSSettings.forecast()) && (trips || []).some((t) => !t.visit && t.tripType !== 'training');

    return { check, slab, at, ground, strongestKmh, leg, boxOf, covers, cut, pack, unpack, keyOf, keep, get, about, find, freeze, intoLink, fromLink, airports, dayOnly, STORE };
})();
