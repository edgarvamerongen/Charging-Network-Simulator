/* CNSSites — the chargers for aircraft that stand at an airport, and which charger a flight gets (pure, no DOM).
 * ------------------------------------------------------------------------------------------------------------
 * The rule, for every airport where a flight charges:
 *   1. the charger the user chose for that airport,
 *   2. else one that stands there (airports/airport_chargers.json),
 *   3. else the charger the plan assumes: the aircraft's own, or what the user picked for airports without a known one.
 * What counts as standing there: a plug for aircraft (useOf) at a site that is not under construction. Its power is what
 * the live source reported last (take(), from GET /api/charger-status), else the power in the list.
 *
 * A charger on site has an id that says what it is, "site_ccs2_22" for a 22 kW CCS2: a stored network or a share link
 * can name one that is not there any more and still be reckoned. Two chargers of the same plug and power share an id.
 * Every id that comes by is put in the lists where the app looks chargers up (index()).
 * Users: demand.js (which chargers an airport has), scheduler.js (which plug an aircraft takes), ui/onsite.js, mobile.js.
 */
window.CNSSites = (function () {
    const MAX_KW = 10000, ID = /^site_([a-z0-9]{1,12})_([1-9]\d{0,4})$/;
    const NAMES = { ccs2: 'CCS2', ccs1: 'CCS1', ccs: 'CCS', gbt: 'GB/T', mcs: 'MCS', type2: 'Type 2', chademo: 'CHAdeMO', x: '' };
    // Until the aircraft catalogue has a connector per aircraft. Published by the makers; any other aircraft: not known.
    const PLUGS = { pipistrel_velis: 'GB/T', beta_alia: 'CCS', beta_alia_a250: 'CCS', beta_plane: 'CCS' };

    // ---- plugs ----
    const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
    const slug = (plug) => String(plug || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'x';
    /** Plugs that go together: CCS1 and CCS2 count as one kind here, as the makers say "CCS". */
    const kind = (plug) => { const s = slug(plug); return /^(ccs|combo)/.test(s) ? 'ccs' : s === 'x' ? '' : s; };
    /** The plug of an aircraft, '' when it is not known: then anything fits. */
    const plugOf = (plane) => { const p = plane || {}; return String(p.connector || PLUGS[p.id] || PLUGS[p.aircraft_id] || ''); };
    /** Does this charger go on that aircraft? A charger without a stated plug (the catalogue) and an unknown plug always do. */
    const fits = (plane, charger) => { const has = plugOf(plane).split(/[,;+&]| or | and /).map(kind).filter(Boolean), at = kind((charger || {}).plug); return !at || !has.length || has.includes(at); };

    // ---- the chargers as catalogue entries ----
    const known = new Map(), lists = [];
    const idOf = (plug, kw) => `site_${slug(plug)}_${Math.round(kw)}`;
    /** The entry behind an id, null for one that is no charger on site. */
    function entry(id) {
        if (known.has(id)) return known.get(id);
        const m = typeof id === 'string' && ID.exec(id); if (!m || +m[2] > MAX_KW) return null;
        const plug = own(NAMES, m[1]) ?? m[1].toUpperCase();
        const e = { id, name: `On site ${plug ? plug + ' ' : ''}${+m[2]} kW`, power_kw: +m[2], type: 'On site', image: '', plug, site: true };
        known.set(id, e); lists.forEach((o) => { o[id] = e; });
        return e;
    }
    const isSite = (id) => !!entry(id);
    /** Keep the chargers on site in `o`, an object of chargers by id: those known now and every later one. */
    function index(o) { if (o && !lists.includes(o)) lists.push(o); known.forEach((e, id) => { o[id] = e; }); return o; }

    // ---- what stands where ----
    let assets = {}, version = 0;
    const live = {};   // ident -> { label: [{ plug, kw }] }: the last power each live charger reported, one per place to charge
    const USES = ['aircraft', 'ground', 'car', 'other'];
    /** What a plug at a site is for, as the list says; a plug without a live source is one for aircraft. */
    function useOf(x, p) {
        for (const l of (x.live || {}).locations || []) for (const c of Object.values(l.chargers || {})) if (p.label && c.label === p.label) return USES.includes(c.use || l.use) ? c.use || l.use : 'other';
        return 'aircraft';
    }
    const building = (ident) => { const x = own(assets, ident); return !!x && x.status === 'construction'; };
    /** The chargers for aircraft that stand at an airport today, one entry per physical charger: { label, plug, kw, id }. */
    function at(ident) {
        const x = own(assets, ident); if (!x || building(ident)) return [];
        const now = live[ident] || {}, out = [], add = (label, plug, kw) => { const n = Math.round(+kw); if (n >= 1 && n <= MAX_KW) out.push({ label, plug: String(plug || ''), kw: n, id: idOf(plug, n) }); };
        const plugs = (x.plugs || []).filter((p) => p && useOf(x, p) === 'aircraft');
        plugs.forEach((p, i) => { const got = own(now, p.label); if (!got) add(p.label, p.connector, p.power_kw);
            else if (plugs.findIndex((q) => q.label === p.label) === i) got.forEach((g) => add(p.label, g.plug || p.connector, g.kw)); });
        Object.keys(now).filter((label) => !(x.plugs || []).some((p) => p.label === label)).forEach((label) => now[label].forEach((g) => add(label, g.plug, g.kw)));   // the provider has one more
        return out;
    }
    const memo = {};
    /** Their ids. */
    const idsAt = (ident) => { const m = memo[ident]; if (m && m.version === version) return m.ids; const ids = at(ident).map((c) => c.id); memo[ident] = { version, ids }; return ids; };
    function load(list) { assets = list && typeof list === 'object' ? list : {}; version++; Object.keys(assets).forEach((k) => idsAt(k).forEach(entry)); }
    /** Take in the live chargers of one airport as the status route gives them ({ label, use, powerKw, connector }). Free, in
        use or out of order does not matter here, nor does a source that fell silent: the last power it reported stays.
        Returns { ident, before, after } (ids) when the plan's chargers there changed, else null. */
    function take(ident, chargers) {
        if (!own(assets, ident)) return null;
        const before = idsAt(ident), got = {};
        (Array.isArray(chargers) ? chargers : []).forEach((c) => {
            const kw = c && c.use === 'aircraft' && typeof c.powerKw === 'number' && isFinite(c.powerKw) ? Math.round(c.powerKw) : 0; if (kw < 1 || kw > MAX_KW) return;
            const label = String(c.label || '').replace(/ \(\d+\)$/, ''); (got[label] = own(got, label) || []).push({ plug: typeof c.connector === 'string' ? c.connector : '', kw });   // "Plug 1 (2)": the second place on that charger
        });
        const next = Object.assign({}, live[ident], got); if (JSON.stringify(next) === JSON.stringify(live[ident] || {})) return null;
        live[ident] = next; const after = at(ident).map((c) => c.id);
        if (before.slice().sort().join() === after.slice().sort().join()) return null;
        version++; after.forEach(entry); return { ident, before, after };
    }

    // ---- which one a flight gets ----
    /** The best of a list of chargers for an aircraft: one whose plug fits first, then the most power it can use. */
    function best(plane, ids) {
        const cap = +(plane || {}).max_charge_kw > 0 ? +plane.max_charge_kw : Infinity; let top = null, score = -1;
        ids.forEach((id) => { const e = entry(id); if (!e) return; const s = (fits(plane, e) ? MAX_KW + 1 : 0) + Math.min(e.power_kw, cap); if (s > score) { top = id; score = s; } });
        return top;
    }
    /** An id that was chosen or stored, as it stands now: a charger on site keeps its plug and takes the power there is today. */
    function current(id, ids) {
        const e = entry(id); if (!e || ids.includes(id)) return id;
        const same = ids.map(entry).filter((x) => x && slug(x.plug) === slug(e.plug)).sort((a, b) => b.power_kw - a.power_kw);
        return same.length ? same[0].id : id;
    }
    /** A stored list of chargers as they stand now: its first CCS2 on site is today's first CCS2, and so on. */
    function follow(list, ids) {
        if (!list.some(isSite)) return list;
        const left = Object.create(null), of = (id) => slug(entry(id).plug);   // by plug, and a stored one can be called anything
        ids.forEach((id) => { if (entry(id)) (left[of(id)] = left[of(id)] || []).push(id); });
        return list.map((id) => (isSite(id) && (left[of(id)] || []).length ? left[of(id)].shift() : id));
    }
    /** The rule. `opts`: chosen (an id or nothing), assumed (an id), ids (what stands there; default: today).
        Returns { id, why: 'chosen' | 'site' | 'assumed', fits }. */
    function pick(plane, ident, opts) {
        const ids = opts.ids || idsAt(ident), chosen = opts.chosen ? current(opts.chosen, ids) : null;
        const here = chosen ? null : best(plane, ids), id = chosen || here || opts.assumed;
        return { id, why: chosen ? 'chosen' : here ? 'site' : 'assumed', fits: fits(plane, entry(id)) };
    }

    /** The power of a picked charger for an aircraft that charges on `n` at once (catalogue simultaneous_charging): on site
        it finds no more than stand there. Per charger, since the engine multiplies by `n`; just its power for all others. */
    function kwPer(plane, picked, ids, n) {
        const e = entry(picked.id); if (!e || !(n > 1)) return e ? e.power_kw : null;
        const here = ids.map(entry).filter((x) => x && fits(plane, x) === picked.fits).map((x) => x.power_kw).sort((a, b) => b - a).slice(0, n);
        return (here.length ? here.reduce((s, kw) => s + kw, 0) : e.power_kw) / n;
    }

    // ---- in words ----
    /** "CCS2 22 kW": a charger on site without the words that it is on site. */
    const short = (id) => { const e = entry(id); return e ? `${e.plug ? e.plug + ' ' : ''}${e.power_kw} kW` : ''; };
    /** "2 × CCS2 22 kW, 3 × GB/T 22 kW", the strongest first. */
    const text = (ids) => [...new Set(ids)].filter(isSite).sort((a, b) => entry(b).power_kw - entry(a).power_kw).map((id) => `${ids.filter((x) => x === id).length} × ${short(id)}`).join(', ');
    /** What to say when plugs do not go on the aircraft: `places` = [{ ident, id }] (all of them that don't), '' for none.
        `or`: what else than an adapter helps, where the reader is. */
    function clash(places, plane, name, or) {
        const by = {}; places.forEach((p) => { const plug = entry(p.id).plug; (by[plug] = by[plug] || []).push(p.ident); });
        const and = (l) => (l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0]);
        const said = Object.keys(by).map((plug) => `The plug at ${and([...new Set(by[plug])])} is ${plug}`);
        return said.length ? `${said.join('. ')}, the ${name} has ${plugOf(plane)}. Check for an adapter or ${or || 'choose another charger'}.` : '';
    }

    return { short, text, clash, load, take, at, idsAt, building, useOf, entry, isSite, entries: () => [...known.values()], index, best, current, follow, pick, kwPer, plugOf, fits, stamp: () => version };
})();
