/*
 * CNSDemand — the per-airport demand model: pure data + logic, no DOM.
 * --------------------------------------------------------------------
 *   • Folder/cfg storage (saved flights + per-airport charger config).
 *   • Helpers for the role a flight plays at a given airport.
 *   • computeAirports(): groups all saved flights into per-airport demand.
 *
 * This is the layer any future UI (the current vanilla one, React, Svelte)
 * sits on top of. Backend-agnostic; the only inputs are localStorage.
 *
 * Depends on: CNSState (load earlier). The chargers that stand at an airport come from CNSSites (sites.js); a page
 * without it plans as before.
 */
window.CNSDemand = (function () {
    const FKEY = CNSState.KEYS.folder;
    const CKEY = CNSState.KEYS.cfg;

    const loadFolder = () => CNSState.getJSON(FKEY, []);
    const saveFolder = (f) => CNSState.setJSON(FKEY, f);
    const loadCfg = () => CNSState.getJSON(CKEY, {});
    const saveCfg = (c) => CNSState.setJSON(CKEY, c);

    const flightsPerDay = t => t.freqUnit === 'week' ? t.freqN / 7 : t.freqN;

    const numOf = (t, k, d = 0) => { const v = Number(t[k]); return isFinite(v) ? v : d; };
    const batteryOf = (t) => t.battery != null ? numOf(t, 'battery') : 2 * numOf(t, 'legEnergy');

    // Role this trip plays at `ident`:
    //   'training' — training pattern based at this airport (origin = destination)
    //   'visit'    — expected traffic: lands here from somewhere unspecified, charges, leaves
    //   'dest'     — the trip arrives here (one-way or retour destination)
    //   'home'     — the trip's home base (retour/circular origin only)
    //   'origin'   — a one-way departure hub: the aircraft leaves FULL, so it
    //                contributes no charging demand here — listed for completeness.
    //   'stop'     — an intermediate charging stop on a multi-leg trip
    //   null       — this airport isn't touched by the trip
    function roleAt(trip, ident) {
        if (trip.tripType === 'training') {
            return trip.originIdent === ident ? (trip.visit ? 'visit' : 'training') : null;
        }
        if (trip.destIdent === ident) return 'dest';
        if (trip.originIdent === ident && (trip.tripType === 'retour' || trip.tripType === 'circular')) return 'home';
        if (trip.originIdent === ident) return 'origin';   // one-way departure hub (departs full → 0 charging)
        if (trip.multiLeg && Array.isArray(trip.stops) && trip.stops.some(s => s && s.ident === ident)) return 'stop';
        return null;
    }

    // Group every saved flight into the airports it touches, with its base
    // demand contribution at each one. The UI then layers on per-airport
    // charger assignment (charging.js) for charge times + peak.
    function computeAirports() {
        const airports = {};
        // Group flights into airports by a STABLE key. Normally that key is the
        // ICAO `ident`, which is unique per airport. But if a waypoint ever
        // reaches here WITHOUT an ident (a hand-edited or legacy stop, or a
        // backend stop emitted with no code), an empty ident would make EVERY
        // such airport collapse onto one and the same key — so only the first
        // would ever show and all the others would silently disappear from the
        // calculator. Falling back to the name, then the coordinates, gives each
        // airport its own key. When a real ident is present this is unchanged.
        const keyFor = (ident, name, lat, lon) =>
            (ident && String(ident).trim()) ||
            (name && String(name).trim()) ||
            `@${lat},${lon}`;
        const ensure = (ident, name, lat, lon) => {
            const key = keyFor(ident, name, lat, lon);
            return airports[key] || (airports[key] = { ident: ident || key, name, lat, lon, contribs: [] });
        };

        loadFolder().forEach(t => {
            // Multi-leg trip: each backend-precomputed charge event becomes one
            // contribution at its airport. A retour stop visited outbound + return
            // is two distinct contributions at the same airport.
            if (t.multiLeg && Array.isArray(t.charges) && t.charges.length) {
                // For retour, charges after the destination are on the return leg —
                // the stop label flips direction so it's clear the plane is heading
                // back. (Energy can also differ between visits because the plane
                // arrives with different remaining battery each time.)
                const nStops = (t.stops || []).length;
                const turnIdx = (t.tripType === 'retour' || t.tripType === 'circular') ? nStops + 1 : null;
                const hit = new Set();
                t.charges.forEach((c, idx) => {
                    if (!c) return;   // keep real charge events even if they lack an ident — ensure() keys them by name/coords instead of dropping them
                    const a = ensure(c.ident, c.name, c.lat, c.lon); hit.add(a.ident);
                    const isReturnVisit = (turnIdx !== null) && (Number(c.at_index) > turnIdx);
                    const other =
                        c.role === 'home' ? t.destName :
                        c.role === 'dest' ? t.originName :
                        isReturnVisit     ? `${t.destName} → ${t.originName}`
                                          : `${t.originName} → ${t.destName}`;
                    a.contribs.push({
                        t, role: c.role, other,
                        base: numOf(c, 'energy_kwh'),
                        chargeIdx: idx,
                        direction: isReturnVisit ? 'back' : 'out'
                    });
                });
                // Every airport the route LANDS at is in the network, charged there or not. The stored charges
                // keep energy > 0 only (recompute.js), so a stop reached with battery to spare would otherwise
                // vanish from the airport list while the map draws it. It gets a zero-energy contribution.
                const homing = t.tripType === 'retour' || t.tripType === 'circular';
                [...(homing ? [{ ident: t.originIdent, name: t.originName, lat: t.originLat, lon: t.originLon, role: 'home' }] : []),
                 ...(t.stops || []).map(s => s && { ident: s.ident, name: s.name, lat: s.lat, lon: s.lon, role: 'stop' }),
                 { ident: t.destIdent, name: t.destName, lat: t.destLat, lon: t.destLon, role: t.destIdent === t.originIdent ? 'home' : 'dest' }]
                    .forEach(n => {
                        if (!n || !n.ident || hit.has(n.ident) || (!homing && n.ident === t.originIdent)) return;
                        hit.add(n.ident);
                        ensure(n.ident, n.name, n.lat, n.lon).contribs.push({ t, role: n.role, other: `${t.originName} → ${t.destName}`, base: 0, noCharge: true });
                    });
                // A one-way departure leaves FULL, so it contributes no CHARGING
                // (the charge is attributed where the plane last landed — a 'dest'
                // contribution — and adding one here would double-count). It still
                // gets a zero-energy 'origin' contribution so the departure hub is
                // listed in the DC with its take-off rotation instead of vanishing.
                // (Retour/circular origins charge as 'home' via the charges loop above.)
                if (t.tripType !== 'retour' && t.tripType !== 'circular') {
                    ensure(t.originIdent, t.originName, t.originLat, t.originLon)
                        .contribs.push({ t, role: 'origin', other: t.destName, base: 0 });
                }
                return;
            }
            // Expected traffic: one contribution, the energy per visit (legEnergy, kept by recompute.js); a visit
            // that can't be flown brings nothing.
            if (t.visit) {
                ensure(t.originIdent, t.originName, t.originLat, t.originLon)
                    .contribs.push({ t, role: 'visit', other: '', base: t.feasible === false ? 0 : numOf(t, 'legEnergy') });
                return;
            }
            // Training path: a single contribution at the home base. The base
            // value is the per-flight recharge already capped at usable battery
            // by sim.py; the role tag drives the demand-drawer label.
            if (t.tripType === 'training') {
                ensure(t.originIdent, t.originName, t.originLat, t.originLon)
                    .contribs.push({ t, role: 'training', other: t.originName, base: numOf(t, 'legEnergy') });
                return;
            }
            // Legacy single-leg path (unchanged behaviour)
            const battery = batteryOf(t);
            if (t.tripType === 'retour') {
                ensure(t.originIdent, t.originName, t.originLat, t.originLon)
                    .contribs.push({ t, role: 'home', other: t.destName, base: Math.min(2 * t.legEnergy, battery) });
                ensure(t.destIdent, t.destName, t.destLat, t.destLon)
                    .contribs.push({ t, role: 'dest', other: t.originName, base: Math.max(0, 2 * t.legEnergy - battery) });
            } else {
                // One-way single-leg: the departure leaves FULL, so the arrival top-up
                // at the DEST is the only CHARGING attributed. The origin still gets a
                // zero-energy 'origin' contribution so the departure hub appears in the
                // DC (listed + its take-off rotation) instead of vanishing — no charging,
                // by construction (base 0), so totals are unchanged.
                ensure(t.destIdent, t.destName, t.destLat, t.destLon)
                    .contribs.push({ t, role: 'dest', other: t.originName, base: t.legEnergy });
                ensure(t.originIdent, t.originName, t.originLat, t.originLon)
                    .contribs.push({ t, role: 'origin', other: t.destName, base: 0 });
            }
        });
        return airports;
    }

    function updateTrip(id, patch) {
        const trips = loadFolder();
        const t = trips.find(x => x.id === id);
        if (!t) return;
        Object.assign(t, patch);
        saveFolder(trips);
    }

    // ---------- which chargers ----------
    // A trip with `rule: 'site'` was planned with the chargers that stand at its airports (sites.js, the rule). It keeps the
    // charger it assumes where none is known (chargerId) and the ones chosen for an airport (chargerAt: { ident: id }).
    // A trip without that mark is older: its charger counts as chosen everywhere, so it keeps the numbers it had.
    // An airport's cfg can hold: chargers (its own list, changed by hand), by ('scenario': that list came with a scenario;
    // 'site': what is on site, also for older trips) and site (the chargers on site as a shared link had them; [] = none then).
    const Sites = () => window.CNSSites || null;
    const byRule = (trip) => !!trip && trip.rule === 'site';
    const chosenAt = (trip, ident) => (byRule(trip) && trip.chargerAt && Object.prototype.hasOwnProperty.call(trip.chargerAt, ident) ? trip.chargerAt[ident] : null);
    /** The chargers that stand at an airport, by id, one per physical charger: as the link had them, else today's. */
    const siteIds = (ident, cfg) => !Sites() || !ident ? [] : cfg && Array.isArray(cfg.site) ? cfg.site.filter(Sites().isSite) : Sites().idsAt(ident);
    const planeOf = (trip) => (window.PLANES_BY_ID || {})[trip.planeId] || { id: trip.planeId };

    /** The charger a trip gets at an airport: { id, why: 'chosen' | 'site' | 'assumed' | 'old', fits }. */
    function chargerAt(trip, ident, cfg) {
        if (!byRule(trip) || !Sites()) return { id: trip.chargerId, why: 'old', fits: true };
        return Sites().pick(planeOf(trip), ident, { chosen: chosenAt(trip, ident), assumed: trip.chargerId, ids: siteIds(ident, cfg) });
    }
    /** The airports where a trip charges, in the order it lands there. */
    function chargingAt(trip) {
        if (trip.tripType === 'training') return [trip.originIdent];
        const homing = trip.tripType === 'retour' || trip.tripType === 'circular';
        return [...new Set([...(trip.stops || []).map(s => s && s.ident), trip.destIdent, ...(homing ? [trip.originIdent] : [])].filter(Boolean))];
    }

    // Default charger fleet for an airport, *unless* the user has configured one
    // explicitly: what stands there (each physical charger) plus the chargers chosen
    // for a flight there. Where none is known, and with only older trips: the UNION
    // of every distinct charger used by trips touching this airport — that way a hub
    // serving Pipistrels AND Betas gets BOTH chargers by default, instead of
    // inheriting only the first one (which is what happened pre-fix and caused Beta
    // planes to home-charge on a Pipistrel-grade 40 kW unit).
    function defaultChargerFleet(airportContribs, ident, cfg) {
        if (!Array.isArray(airportContribs) || !airportContribs.length) return [];
        const site = siteIds(ident, cfg), only = !!cfg && cfg.by === 'site';
        const ruled = site.length > 0 && (only || airportContribs.some(c => c && byRule(c.t))), seen = ruled ? site.slice() : [];
        airportContribs.forEach(c => {
            const t = c && c.t, own = t && chosenAt(t, ident);
            const id = !t ? null : own ? (Sites() ? Sites().current(own, site) : own) : ruled && (only || byRule(t)) ? null : t.chargerId;
            if (id && !seen.includes(id)) seen.push(id);
        });
        return seen;
    }
    /** The chargers at an airport, by id: the list the user made there, else the default. The one place it is decided: the
     *  day, the airport card, the PDF and the workbook all ask here. */
    function fleetIds(ident, contribs, cfg) {
        if (!cfg || !cfg.chargers || !cfg.chargers.length) return defaultChargerFleet(contribs, ident, cfg);
        return Sites() ? Sites().follow(cfg.chargers, siteIds(ident, cfg)) : cfg.chargers;
    }
    /** Where a charger in that list comes from: 'on site', 'chosen' (for a flight), 'assumed', 'by hand', 'scenario', or ''
     *  when nothing is known about it (only older trips). */
    function fleetWhy(id, ident, contribs, cfg) {
        if (Sites() && Sites().isSite(id)) return 'on site';
        const of = contribs.map(c => c.t).filter(byRule), site = siteIds(ident, cfg);
        if (cfg && cfg.chargers && cfg.chargers.length) return cfg.by === 'scenario' ? 'scenario' : of.length ? 'by hand' : '';
        return of.some(t => chosenAt(t, ident) === id) ? 'chosen' : !site.length && of.some(t => t.chargerId === id) ? 'assumed' : '';
    }

    // Per-airport "departure SoC target" used by the new slider control. Returns
    // a number in [0,1] when the operator has set a target, or `null` for the
    // default deficit behaviour. Old cfgs with the legacy `fullCharge: true`
    // toggle migrate transparently to `targetDepartureSoc: 1.0`.
    function targetSocFromCfg(cfg) {
        if (!cfg) return null;
        if (cfg.targetDepartureSoc != null && isFinite(+cfg.targetDepartureSoc)) {
            return Math.max(0, Math.min(1, +cfg.targetDepartureSoc));
        }
        if (cfg.fullCharge) return 1.0;
        return null;
    }

    // Resolve the EFFECTIVE charge target for an airport: the per-airport
    // (LOCAL) target wins; otherwise fall back to the GLOBAL default from model
    // settings. Returns null only when neither is set (chargeTarget factor off)
    // → pure deficit charging, the original behaviour. Energy math uses THIS;
    // the per-airport control keeps reading the raw `targetSocFromCfg` so it can
    // still show "Auto" when no local override exists.
    function resolveTargetSoc(cfg) {
        const local = targetSocFromCfg(cfg);
        if (local != null) return local;
        return (window.CNSSettings && window.CNSSettings.chargeTargetDefault)
            ? window.CNSSettings.chargeTargetDefault() : null;
    }


    return {
        loadFolder, saveFolder, loadCfg, saveCfg,
        flightsPerDay, batteryOf, roleAt,
        computeAirports, updateTrip,
        byRule, siteIds, chargerAt, chargingAt, fleetIds, fleetWhy,
        defaultChargerFleet, targetSocFromCfg, resolveTargetSoc,
    };
})();
