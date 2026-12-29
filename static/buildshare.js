/*
 * CNSBuildShare — share a whole saved NETWORK (multi-route "build") as one
 * short /s/<slug> link, the sibling of CNSShare (single route, static/share.js).
 *
 * A flight planned with the chargers on site (sites.js) says so (`cr`), with the chargers chosen for an airport (`ca`); the
 * airport's cfg then holds the chargers on site as the sender had them (`site`), an empty list where none was known: chargers
 * that come to stand there later do not move the sender's numbers. A link without `cr` is an older one: its
 * charger counts everywhere, as it did when it was made.
 *
 * A build blob is { v:1, k:'build', fl:[...flights...], cfg, sch, ms }, stored
 * verbatim by the existing /api/share slug store. Per flight we keep only the
 * INPUTS (plane, charger, trip type, frequency, origin/destination/stops). The
 * computed energies are deliberately dropped and recomputed on open, so a shared
 * build never goes stale when the catalog or model changes. The v2 shell rebuilds
 * each flight with the browser engine (applyBuild's `local` lookups + its own
 * recompute), so whatever the planner can plan survives a link (a circuit with no
 * intermediate stop, a waypoints route); without them it re-simulates via
 * /api/simulate as before.
 *
 * Browser globals (CNSDemand, CNSState, CNSShare, CNSSettings, CNSFlightEntry,
 * renderFolder) are read LAZILY inside functions and typeof-guarded, so loading
 * this file in the bare node test harness never throws.
 */
window.CNSBuildShare = (function () {
    'use strict';
    const SCHEMA = 1;

    // ---------- what a link may bring in ----------
    // Anyone can write a link, and what it holds is stored, reckoned with and printed on every screen. So each value is
    // checked here, once, before anything else sees it: codes and ids by their form, words from their list, numbers finite
    // and in range, lists of a sensible length. Names stay the text they are (whatever prints one escapes it).
    const TYPES = { oneway: 'one-way', 'one-way': 'one-way', retour: 'retour', circular: 'circular', training: 'training' };
    const CODE = /^[A-Za-z0-9-]{1,12}$/, ID = /^[\w.-]{1,80}$/, WORD = /^[\w:.+-]{0,40}$/;   // all 48,103 airport codes pass CODE
    const _word = (v, re) => (typeof v === 'string' && re.test(v) && !(v in {}) ? v : undefined);   // `in {}`: "constructor" finds something in any object
    const _num = (v) => ((typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && isFinite(+v) ? +v : null);
    const _in = (v, lo, hi, dflt) => { const n = _num(v); return n == null ? dflt : Math.max(lo, Math.min(hi, n)); };
    const _of = (v, max) => { const n = _num(v); return n != null && n >= 0 && n <= max ? n : null; };
    const _list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
    const _obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    // ---- the chargers on site (sites.js): ids that say what they are, checked by their form ----
    const SITE = /^site_[a-z0-9]{1,12}_(10000|[1-9]\d{0,3})$/;
    /** The id of a charger. One on site carries its plug, which must be a plain word too. */
    const _charger = (v) => (_word(v, ID) && !(v.startsWith('site_') && v.split('_')[1] in {}) ? v : undefined);
    /** A list of them; an empty one says that none was known. Undefined for anything else, also when nothing in it is sound. */
    const _sites = (v) => { const l = _list(v, 60).filter((id) => _charger(id) && _word(id, SITE)); return l.length || (Array.isArray(v) && !v.length) ? l : undefined; };
    /** { code: value } with every value through `read`; what is none is left out. */
    function _byCode(o, read) { const out = {}; Object.keys(_obj(o)).slice(0, 200).forEach((k) => { const v = _word(k, CODE) && read(o[k]); if (v !== undefined) out[k] = v; }); return out; }
    const _chosen = (o) => _byCode(o, _charger);
    const _some = (o) => Object.keys(o).length > 0;
    /** A code of the known form; without one the name takes its place in the lists, so that must be plain text. */
    const _named = (code, name) => (code ? !!_word(code, CODE) : !/[<>"]/.test(name || '') && !(String(name) in {}));
    const _type = (t) => (typeof t === 'string' && _word(t, WORD) && TYPES[t]) || 'one-way';
    /** How often: a visit in whole aircraft, at most what its dialog takes; a route may fly less than once a week (an import). */
    const _freq = (n, week, visit) => (visit ? Math.round(_in(n, 1, week ? 1400 : 200, 1)) : _num(n) > 0 ? Math.min(2000, _num(n)) : 1);
    const _spot = (la, lo) => (_num(la) != null && _num(lo) != null && Math.abs(la) <= 90 && Math.abs(lo) <= 360 ? { la: +la, lo: +lo } : null);

    function _cleanPoint(p) {
        const at = p && _spot(p.la, p.lo), n = p && typeof p.n === 'string' ? p.n.slice(0, 120) : '';
        return at && _named(p.i, n) ? _pt(p.i, n, at.la, at.lo) : null;
    }
    /** The turning points of a waypoints route; null when one of them is no place. */
    function _cleanCustom(cu) {
        const at = (q) => { const s = q && _spot(q.lat, q.lon); return s && { lat: s.la, lon: s.lo }; };
        const lv = _list(cu.lv, 200).map((leg) => _list(leg, 200).map(at));
        const pts = _list(cu.pts, 500).map((q) => (q && q.kind === 'ap' ? (_word(q.ident, CODE) ? { kind: 'ap', ident: q.ident } : null) : at(q) && { kind: 'wp', ...at(q) }));
        return lv.some((leg) => leg.includes(null) || leg.includes(undefined)) || pts.some((q) => !q) ? null : { lv, cl: !!cu.cl, pts };
    }
    /** One flight of a build link, or null when it can't be flown as it stands. */
    function _cleanFlight(fl) {
        if (!fl || typeof fl !== 'object') return null;
        const t = _type(fl.t), visit = t === 'training' && !!fl.vi, week = fl.fu === 'week';
        const p = _word(fl.p, ID), o = _cleanPoint(fl.o), d = fl.d ? _cleanPoint(fl.d) : undefined, s = _list(fl.s, 500).map(_cleanPoint), cu = fl.cu ? _cleanCustom(fl.cu) : undefined;
        if (!p || !o || d === null || s.includes(null) || cu === null) return null;
        const out = { id: _word(String(fl.id), ID), p, c: _charger(fl.c) || '', t, fn: _freq(fl.fn, week, visit), fu: week ? 'week' : 'day', o };
        if (d) out.d = d;
        if (s.length) out.s = s;
        if (fl.fm === 'shared' || fl.fm === 'separate') out.fm = fl.fm;
        if (_charger(fl.po)) out.po = fl.po;
        if (_word(fl.nd, CODE)) out.nd = fl.nd;
        if (visit) out.vi = { km: _in(_obj(fl.vi).km, 0, 20000, 0), sp: ['peaks', 'auto'].includes(_obj(fl.vi).sp) ? fl.vi.sp : 'even' };
        if (cu) out.cu = cu;
        if (fl.cr) { const ca = _chosen(fl.ca); out.cr = 1; if (_some(ca)) out.ca = ca; }
        const hours = (h) => _num(h) > 0 && +h <= 100;
        if (Array.isArray(fl.h) ? fl.h.length <= 1002 && fl.h.every(hours) : hours(fl.h)) out.h = Array.isArray(fl.h) ? fl.h.map(Number) : +fl.h;
        return out;
    }
    function _cleanCfg(cfg) {
        const out = {};
        Object.keys(_obj(cfg)).slice(0, 2000).forEach((k) => {
            const c = _obj(cfg[k]), a = {}, ch = _list(c.chargers, 200).filter(_charger); if (!_named(null, k)) return;
            if (ch.length) a.chargers = ch;
            if (_sites(c.site)) a.site = _sites(c.site);
            if (['scenario', 'site'].includes(c.by)) a.by = c.by;
            if (c.fullCharge === true) a.fullCharge = true;
            if (_num(c.targetDepartureSoc) != null) a.targetDepartureSoc = _in(c.targetDepartureSoc, 0, 1);
            if (_num(c.gridLimitKw) > 0) a.gridLimitKw = _in(c.gridLimitKw, 0, 1e6);
            const w = _list(c.windows, 24).map(_obj).map((x) => ({ from: _of(x.from, 1440), to: _of(x.to, 1440), kw: _of(x.kw, 1e5), eur: _of(x.eur, 10) })).filter((x) => x.from != null && x.to != null);   // the bounds of tariff.js read()
            if (w.length) a.windows = w;
            out[k] = a;
        });
        return out;
    }
    /** The times fixed on the timeline, of the flights that came through: a minute, null or a word per rotation. */
    function _cleanSched(sch, ids) {
        const s = _obj(sch), out = s._v === 2 ? { _v: 2 } : {};
        ids.forEach((id) => { if (Object.prototype.hasOwnProperty.call(s, id) && Array.isArray(s[id])) out[id] = _list(s[id], 2000).map((v) => (typeof v === 'number' ? _in(v, -1440, 2880, null) : _word(v, WORD) || null)); });
        return out;
    }
    /** Model settings: a known one has the type of its default, any other is a plain number, switch or word. */
    function _cleanSettings(ms) {
        const def = (typeof CNSSettings !== 'undefined' && CNSSettings.DEFAULTS) || {}, out = {};
        Object.keys(_obj(ms)).forEach((k) => {
            if (k in {}) return;
            out[k] = {};
            Object.keys(_obj(ms[k])).forEach((f) => { const v = ms[k][f], d = _obj(def[k])[f];
                if (f in {} || !_word(f, WORD) || (d !== undefined && typeof v !== typeof d)) return;
                if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Math.abs(v) <= 1e6) || (typeof v === 'string' && WORD.test(v))) out[k][f] = v; });
        });
        return out;
    }
    /** A build link, clean: `fl` keeps null for a flight that is refused. */
    function cleanBuild(st) {
        const used = new Set(), fl = _list(_obj(st).fl, 1000).map(_cleanFlight);
        fl.forEach((f, i) => { if (!f) return; if (!f.id || used.has(f.id)) f.id = 'link' + i + '_' + Date.now().toString(36); used.add(f.id); });
        return { v: SCHEMA, k: 'build', fl, cfg: _cleanCfg(st.cfg), sch: _cleanSched(st.sch, used), ms: _cleanSettings(st.ms) };
    }
    /** A route link (CNSShare schema 1), clean: codes and ids of the known form (the planner looks them up), the rest as above. */
    function cleanRoute(st) {
        const s = _obj(st), f = _obj(s.f), ca = _chosen(s.ca), cs = _byCode(s.cs, _sites);
        return { ...(s.cr ? { cr: 1, ...(_some(ca) ? { ca } : {}), ...(_some(cs) ? { cs } : {}) } : {}), v: SCHEMA, a: _word(s.a, ID), c: _charger(s.c), o: _word(s.o, CODE), d: _word(s.d, CODE), s: _list(s.s, 100).filter((id) => _word(id, CODE)), t: _type(s.t), f: { n: Math.max(1, _freq(f.n)), u: f.u === 'week' ? 'week' : 'day' }, ms: _cleanSettings(s.ms) };
    }

    /** The network saved in this browser by the same rules: an earlier version stored links unchecked, and what they brought
     *  would still reach the screens. Runs once, as the page loads. A trip with a code, place or turning point that is none
     *  goes; any other value that is none is corrected; a sound trip or airport is left as it was. */
    function cleanStored() {
        const was = CNSDemand.loadFolder(), used = new Set(), one = (o, k, v) => { if (v === undefined) delete o[k]; else o[k] = v; };
        const sound = (t) => [[t.originIdent, t.originName], [t.destIdent, t.destName], [t.namedDestIdent], ...[..._list(t.stops, 1e4), ...(_list(t.charges, 1e4))].map((p) => (p ? [p.ident, p.name] : []))].every((p) => _named(p[0], p[1]))
            && _list(t.legs, 1e4).every((l) => [_obj(l).from, _obj(l).to].every((p) => !_obj(p).ident || _word(p.ident, CODE)))
            && [t.originLat, t.originLon, t.destLat, t.destLon].every((v) => v == null || _num(v) != null) && (!t.custom || !!_cleanCustom({ lv: t.legVias, pts: t.customPoints }));
        const folder = _list(was, 1e4).filter((t) => t && typeof t === 'object' && sound(t)).map((x, i) => {
            const t = { ...x }, week = t.freqUnit === 'week', visit = !!t.visit;
            if (!_word(String(t.id), ID) || used.has(t.id)) t.id = 'trip' + i + '_' + Date.now().toString(36);
            used.add(t.id);
            if (t.tripType !== undefined && !(_word(t.tripType, WORD) && TYPES[t.tripType])) t.tripType = 'one-way';
            if (typeof t.freqN !== 'number' || visit || !(t.freqN > 0)) t.freqN = _freq(t.freqN, week, visit);
            if (t.freqUnit !== undefined && !week) t.freqUnit = 'day';
            ['chargerId', 'chargerOverride'].forEach((k) => { if (t[k] !== undefined) one(t, k, _charger(t[k])); });
            if (t.rule !== undefined && t.rule !== 'site') delete t.rule;
            if (t.chargerAt !== undefined) { const at = _chosen(t.chargerAt); one(t, 'chargerAt', _some(at) ? at : undefined); }
            if (visit) Object.assign(t, { trainingRangeKm: _in(t.trainingRangeKm, 0, 20000, 0), spread: ['peaks', 'auto'].includes(t.spread) ? t.spread : 'even' });
            return t;
        });
        if (JSON.stringify(folder) !== JSON.stringify(was)) CNSDemand.saveFolder(folder);
        const old = CNSDemand.loadCfg(), cfg = {};
        Object.keys(_obj(old)).forEach((k) => { const c = old[k]; if (!_named(null, k) || !c || typeof c !== 'object') return;
            cfg[k] = c.chargers === undefined ? { ...c } : { ...c, chargers: _list(c.chargers, 1000).filter(_charger) };
            if (c.site !== undefined) one(cfg[k], 'site', _sites(c.site));
            if (c.by !== undefined && !['scenario', 'site'].includes(c.by)) delete cfg[k].by; });
        if (JSON.stringify(cfg) !== JSON.stringify(old)) CNSDemand.saveCfg(cfg);
    }

    // Compact point: ident/lat/lon/name, omitting blanks to keep the blob small.
    function _pt(ident, name, lat, lon) {
        const p = {};
        if (ident) p.i = ident;
        if (name) p.n = name;
        if (lat != null) p.la = lat;
        if (lon != null) p.lo = lon;
        return p;
    }

    /** The airports' settings with the chargers on site as they are here now, where the network uses them; where none is known
     *  an empty list, for the flights that would use them. */
    function _withSites(cfg) {
        const D = (typeof CNSDemand !== 'undefined') ? CNSDemand : null;
        if (!D || !D.siteIds || typeof CNSSites === 'undefined') return cfg;
        const out = { ...cfg };
        Object.values(D.computeAirports()).forEach((a) => { const c = out[a.ident], ids = D.siteIds(a.ident, c); if (ids.length ? D.fleetIds(a.ident, a.contribs, c).some(CNSSites.isSite) : a.contribs.some((x) => D.byRule(x.t))) out[a.ident] = { ...c, site: ids.slice() }; });
        return out;
    }
    // Read the saved network into a build blob (INPUTS only).
    function currentBuild() {
        const D = (typeof CNSDemand !== 'undefined') ? CNSDemand : null;
        const folder = (D && D.loadFolder) ? D.loadFolder() : [];
        const fl = folder.map((t) => {
            const rec = {
                id: t.id, p: t.planeId, c: t.chargerId,
                t: t.tripType, fn: t.freqN, fu: t.freqUnit,
                o: _pt(t.originIdent, t.originName, t.originLat, t.originLon),
            };
            if (t.tripType !== 'training' && t.destIdent) {
                rec.d = _pt(t.destIdent, t.destName, t.destLat, t.destLon);
            }
            const stops = (t.stops || [])
                .map((s) => _pt(s.ident, s.name, s.lat, s.lon))
                .filter((s) => s.la != null && s.lo != null);
            if (stops.length) rec.s = stops;
            // Planner-side inputs the route can't be rebuilt without: the aircraft-per-flight choice, a
            // charger pin, a circular's named far point, and a waypoints route's turning points.
            if (t.fleetMode) rec.fm = t.fleetMode;
            if (t.chargerOverride) rec.po = t.chargerOverride;
            if (t.namedDestIdent) rec.nd = t.namedDestIdent;
            if (t.rule === 'site') { rec.cr = 1; if (t.chargerAt && Object.keys(t.chargerAt).length) rec.ca = t.chargerAt; }   // planned with the chargers on site
            if (t.visit) rec.vi = { km: +t.trainingRangeKm || 0, sp: t.spread || 'even' };   // expected traffic
            // The flying hours of the sender's day: a route reckoned again gets the engine's, a few minutes more per leg than
            // those of a route fresh from the planner, and the receiver would see other waits and another peak.
            const h = t.multiLeg ? (t.legs || []).map((l) => l.flight_time_h / (l.air || 1)) : t.visit ? null : t.flightTimeH;
            if (h != null) rec.h = h;
            if (t.custom) rec.cu = { lv: t.legVias || [], cl: !!t.closed, pts: t.customPoints || [] };
            return rec;
        });

        const blob = { v: SCHEMA, k: 'build', fl };
        const cfg = _withSites((D && D.loadCfg) ? D.loadCfg() : {});
        if (cfg && Object.keys(cfg).length) blob.cfg = cfg;
        const St = (typeof CNSState !== 'undefined') ? CNSState : null;
        const sch = (St && St.getJSON) ? St.getJSON(St.KEYS.sched, {}) : {};
        if (sch && Object.keys(sch).length) blob.sch = sch;
        const ms = (typeof CNSShare !== 'undefined' && CNSShare.settingsDelta) ? CNSShare.settingsDelta() : undefined;
        if (ms) blob.ms = ms;
        return blob;
    }

    // A stored flight's inputs → an /api/simulate request body.
    function _simPayload(fl) {
        const wp = (p) => ({ ident: p.i, name: p.n, lat: p.la, lon: p.lo });
        const body = { plane_id: fl.p, charger_id: fl.c, trip_type: fl.t, origin: wp(fl.o) };
        if (fl.d) body.destination = wp(fl.d);
        if (fl.s && fl.s.length) body.stops = fl.s.map(wp);
        return body;
    }

    const _ruled = (entry, fl) => { if (fl.cr) { entry.rule = 'site'; if (fl.ca) entry.chargerAt = fl.ca; } return entry; };
    // Re-simulate one stored flight → a folder entry (null if it can't fly now).
    async function _restoreFlight(fl, _fetch) {
        const f = _fetch || (typeof fetch !== 'undefined' ? fetch : null);
        if (!f) return null;
        let d;
        try {
            d = await f('/api/simulate', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(_simPayload(fl)),
            }).then((r) => r.json());
        } catch (e) { return null; }
        if (!d || d.error || !d.plane) return null;
        const wp = (p) => ({ ident: p.i, name: p.n, lat: p.la, lon: p.lo });
        const FE = (typeof CNSFlightEntry !== 'undefined') ? CNSFlightEntry : null;
        if (!FE || !FE.fromSim) return null;
        const entry = FE.fromSim(d, {
            origin: wp(fl.o), dest: fl.d ? wp(fl.d) : wp(fl.o),
            chargerId: fl.c, freqN: fl.fn, freqUnit: fl.fu, id: fl.id,
        });
        // Imported stops are intentional itinerary waypoints (a reconstructed
        // rotation's real legs), not auto-inserted charging stops — tag them
        // _manual so the demand-calc recompute preserves them (otherwise it
        // drops untagged stops and collapses the rotation into one long leg).
        if (entry && Array.isArray(entry.stops)) {
            entry.stops = entry.stops.map((s) => ({ ...s, _manual: true }));
        }
        return _ruled(entry, fl);
    }

    // A stored flight's inputs → a folder entry built in the browser (no server round-trip). The caller's
    // recompute fills charges/legs/feasibility with the same engine the planner uses. null = unknown aircraft.
    function _entryFromSpec(fl, local) {
        const plane = local.planeById(fl.p); if (!plane) return null;
        const ch = local.chargerById(fl.c) || {};
        const wp = (p) => ({ ident: p.i, name: p.n, lat: p.la, lon: p.lo });
        const o = wp(fl.o), d = fl.d ? wp(fl.d) : o, stops = (fl.s || []).map((p) => ({ ...wp(p), _manual: true }));
        const e = {
            id: fl.id, tripType: fl.t, freqN: fl.fn, freqUnit: fl.fu, fleetMode: fl.fm || 'separate',
            originIdent: o.ident, originName: o.name, originLat: o.lat, originLon: o.lon,
            destIdent: d.ident, destName: d.name, destLat: d.lat, destLon: d.lon,
            planeName: plane.name, planeId: plane.id, planeSvg: plane.svg, battery: plane.battery_kwh,
            range_km: plane.range_km, speed_kmh: plane.speed_kmh,
            chargerId: fl.c, chargerName: ch.name, chargerPower: ch.power_kw,
            multiLeg: fl.t === 'circular' || stops.length > 0, stops, charges: [], legs: [],
        };
        if (e.multiLeg) e.legHours = fl.h || []; else if (fl.h != null) e.flightTimeH = fl.h;   // recompute.js flies them
        if (fl.po) e.chargerOverride = fl.po;
        if (fl.nd) e.namedDestIdent = fl.nd;
        if (fl.vi) Object.assign(e, { visit: true, fleetMode: 'separate', trainingRangeKm: fl.vi.km, spread: fl.vi.sp });
        if (fl.cu) Object.assign(e, { custom: true, legVias: fl.cu.lv, closed: fl.cu.cl, customPoints: fl.cu.pts });
        return _ruled(e, fl);
    }

    // Restore a build blob: rebuild every flight (in the browser when
    // `local` = { planeById, chargerById } is given, else via /api/simulate in parallel),
    // then put the sender's plan in place of what was here: the link's settings over the defaults, the folder, the
    // per-airport config and the schedule, so the receiver reads the sender's figures whatever was on in this browser.
    async function applyBuild(st, _fetch, local) {
        if (!st || st.k !== 'build') return { restored: 0, dropped: 0 };
        const sent = Array.isArray(st.fl) ? st.fl.length : 0; st = cleanBuild(st);
        const specs = st.fl.filter(Boolean);
        const entries = (local && local.planeById) ? specs.map((fl) => _entryFromSpec(fl, local))
            : await Promise.all(specs.map((fl) => _restoreFlight(fl, _fetch)));
        const ok = entries.filter(Boolean);
        const dropped = sent - ok.length;
        if (dropped && typeof CNSShare !== 'undefined' && CNSShare.toast) {
            CNSShare.toast(dropped + ' flight' + (dropped > 1 ? 's' : '') + ' couldn’t be restored — skipped', 4500);
        }
        if (!ok.length) return { restored: 0, dropped };   // nothing to show: what was here stays

        if (typeof CNSSettings !== 'undefined' && CNSSettings.save) {
            try { CNSSettings.save(st.ms, true); } catch (e) { /* ignore */ }
        }
        if (typeof CNSDemand !== 'undefined') {
            if (CNSDemand.saveFolder) CNSDemand.saveFolder(ok);
            if (CNSDemand.saveCfg) CNSDemand.saveCfg(st.cfg);
        }
        if (typeof CNSState !== 'undefined' && CNSState.setJSON) {
            CNSState.setJSON(CNSState.KEYS.sched, st.sch);
        }
        if (typeof renderFolder === 'function') renderFolder();
        return { restored: ok.length, dropped };
    }

    // POST the current network as a build and copy its /s/<slug> link. _deps is
    // injectable for tests; defaults to CNSShare.createShortLink + the clipboard.
    async function copyBuildLink(_deps) {
        const deps = _deps || {};
        const createShortLink = deps.createShortLink
            || (typeof CNSShare !== 'undefined' ? CNSShare.createShortLink : null);
        const writeText = deps.writeText
            || ((typeof navigator !== 'undefined' && navigator.clipboard) ? navigator.clipboard.writeText.bind(navigator.clipboard) : null);
        const toast = (m, ms) => { if (typeof CNSShare !== 'undefined' && CNSShare.toast) CNSShare.toast(m, ms); };

        const folder = (typeof CNSDemand !== 'undefined' && CNSDemand.loadFolder) ? CNSDemand.loadFolder() : [];
        if (!folder.length) { toast('Add at least one flight before sharing a build.', 3500); return null; }

        let url;
        try { url = await createShortLink(currentBuild()); }
        catch (e) { toast('Couldn’t create a share link — try again.', 4000); return null; }   // build links are slug-only: no hash fallback

        try { if (writeText) await writeText(url); toast('Build link copied'); }
        catch (e) { if (typeof window !== 'undefined' && window.prompt) window.prompt('Copy this shareable build link:', url); }
        return url;
    }

    if (typeof CNSDemand !== 'undefined' && CNSDemand.saveFolder && CNSDemand.saveCfg) { try { cleanStored(); } catch (e) { /* no storage (private mode): nothing was kept */ } }

    return { currentBuild, applyBuild, copyBuildLink, cleanBuild, cleanRoute, cleanStored, _simPayload, _entryFromSpec, SCHEMA };
})();
