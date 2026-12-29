/*
 * CNSRecompute — re-plan saved Demand-Calculator flights under current model
 * settings and recompute feasibility. Pure (no DOM): the caller supplies the
 * airport catalog + per-plane available-range. Depends on CNSRouting, CNSFlight.
 */
window.CNSRecompute = (function () {
    // Copy the planner's _manual flag onto the saved stop objects (which come from
    // /api/simulate and have lost it), matched by ident. EVERY stop is tagged
    // explicitly — manual ones `_manual`, the rest `_auto` — so recomputeFlight can tell
    // a planner-inserted stop (re-plannable) from one the operator chose (preserve). Without
    // the _auto tag a fully-auto route looks "untagged" and gets frozen instead of re-planned.
    function mergeManualFlags(savedStops, plannedStops) {
        const manualIdents = new Set((plannedStops || []).filter(s => s && s._manual).map(s => s.ident));
        // divertOverride (manual divert pick, CNSDivertEdit) is lost on the sim
        // round-trip like _manual — carry it back by ident as well.
        const divertByIdent = {};
        (plannedStops || []).forEach(s => { if (s && s.divertOverride) divertByIdent[s.ident] = s.divertOverride; });
        return (savedStops || []).map(s => {
            if (!s) return s;
            const out = manualIdents.has(s.ident) ? { ...s, _manual: true } : { ...s, _auto: true };
            if (divertByIdent[s.ident]) out.divertOverride = divertByIdent[s.ident];
            return out;
        });
    }

    // Map an engine profile.charges[] entry to the stored shape computeAirports reads.
    function _storeCharge(ch) {
        return { ident: ch.ident, name: ch.name, lat: ch.lat, lon: ch.lon, role: ch.role, at_index: ch.atIndex, energy_kwh: ch.energyKwh };
    }
    // The stored time never holds the practice margin: the scheduler adds it from the settings in force, so
    // a leg from /api/simulate (which knows no settings) and a recomputed one get it exactly once. Of the wind in it
    // the leg says how much that is (`air`, absent in still air), so the scheduler can put the wind in force in its place.
    function _storeLeg(l) {
        const air = window.CNSFlight.airRatio(l);
        return { from: { name: l.fromName, ident: l.fromIdent }, to: { name: l.toName, ident: l.toIdent }, distance_km: l.distKm, flight_time_h: ((l.flightMin || 0) - (l.marginMin || 0)) / 60, energy_kwh: l.energyKwh, ...(air !== 1 ? { air } : {}) };
    }

    // The flying hours the day uses for a route without a landing on the way: the great circle at cruise speed in still
    // air, in two decimals, as /api/simulate gives them when a route is added (a waypoints route: the way as drawn, as the
    // engine reckons it). For a trip that has none: one from a link that carries no times, or one that lost its stops.
    function _directHours(t) {
        const prof = window.CNSFlight.profileForTrip(t), speed = +t.speed_kmh || +((window.PLANES_BY_ID || {})[t.planeId] || {}).speed_kmh || 0;
        if (!prof || !speed) return undefined;
        return t.custom ? prof.legs.reduce((s, l) => s + l.distKm, 0) / speed : +(prof.legs.reduce((s, l) => s + l.rawKm, 0) / speed).toFixed(2);
    }
    // A route from a link brings the hours of its legs (buildshare.js): the first time it is reckoned here it flies them.
    function _givenHours(t, hours) { if (hours && hours.length === t.legs.length) t.legs.forEach((l, i) => { l.flight_time_h = hours[i] * (l.air || 1); }); }

    // Expected traffic: no route to plan, but the distance flown before landing must fit one charge.
    function _recomputeVisit(t) {
        const prof = window.CNSFlight.profileForTrip(t, { getChargerKw: () => +t.chargerPower || 0 }), leg = prof && prof.legs[0];
        if (!leg) { t.feasible = false; t.infeasibleReason = 'this aircraft has no published range'; return t; }
        t.legEnergy = t.rechargeEnergy = prof.charges[0].energyKwh;
        t.flightTimeH = leg.flightMin / 60 / prof.routingFactor;   // the phone reads these: it runs without the flight engine
        t.feasible = !leg.overRange;
        t.infeasibleReason = leg.overRange ? `${Math.round(+t.trainingRangeKm || 0)} km is too far on one charge: at most ${Math.floor(prof.availRangeKm)} km at the current settings` : null;
        return t;
    }

    // Re-plan one saved trip under current settings; return a NEW trip with refreshed
    // route + feasibility. Training/direct skip routing. ctx = { allAirports, planeFor,
    // availableRangeKm, allowedTypes, allowedIdents, routingOptions }.
    function recomputeFlight(trip, ctx) {
        const t = { ...trip }, given = trip.legHours; delete t.legHours;
        if (trip.visit) return _recomputeVisit(t);
        if (trip.tripType === 'training') { if (t.flightTimeH == null) t.flightTimeH = _directHours(t); t.feasible = true; t.infeasibleReason = null; return t; }
        const plane = ctx.planeFor(trip);
        // A custom (waypoints) route is flown as drawn: re-check it under current settings, never re-route it.
        if (trip.custom) {
            const prof = window.CNSFlight.profileForTrip(trip, { getChargerKw: () => +trip.chargerPower || 0 });
            if (!prof) { t.feasible = false; t.infeasibleReason = 'route could not be flown'; return t; }
            const over = (prof.legs || []).findIndex(l => l.overRange);
            if (over >= 0) { t.feasible = false; t.infeasibleReason = `leg ${over + 1} is too long for the aircraft at the current settings`; return t; }
            t.charges = (prof.charges || []).filter(c => (c.energyKwh || 0) > 0).map(_storeCharge);
            t.legs = (prof.legs || []).map(_storeLeg); t.legEnergy = prof.legs[0] ? prof.legs[0].energyKwh : trip.legEnergy;
            _givenHours(t, given); if (!t.multiLeg && t.flightTimeH == null) t.flightTimeH = _directHours(t);
            t.feasible = true; t.infeasibleReason = null; return t;
        }
        const mk = (ident, name, lat, lon) => {
            const full = ident && ctx.allAirports.find(a => a.ident === ident);
            return { ident, name, lat: +lat, lon: +lon, alternate_km: full ? full.alternate_km : undefined,
                     vtol_alternate_km: full ? full.vtol_alternate_km : undefined };   // the planner picks per aircraft (CNSSettings.alternateOf)
        };
        const origin = mk(trip.originIdent, trip.originName, trip.originLat, trip.originLon);
        // Preserve ONLY stops the operator explicitly chose (_manual). Planner-inserted
        // (_auto) and legacy untagged stops are re-planned from scratch, so the recompute
        // produces the same route a fresh planner run would — not a frozen old auto-route.
        const all = Array.isArray(trip.stops) ? trip.stops : [];
        // The far point of a ring: the closing stops an earlier run put behind it (a winter day, a shorter reach) are
        // planned anew, or the route would never get shorter again. A ring just opened from a link stays as it was shared.
        const at = !given && trip.tripType === 'circular' && trip.namedDestIdent && trip.namedDestIdent !== trip.destIdent ? all.findIndex(s => s && s.ident === trip.namedDestIdent) : -1;
        const stops = at < 0 ? all : all.slice(0, at);
        const dest = at < 0 ? mk(trip.destIdent, trip.destName, trip.destLat, trip.destLon) : mk(all[at].ident, all[at].name, all[at].lat, all[at].lon);
        const manualStops = stops.filter(s => s && s._manual === true)
            .map(s => mk(s.ident, s.name, s.lat, s.lon));

        const chain = window.CNSRouting.planChain({
            origin, dest, manualStops, plane,
            allowedTypes: ctx.allowedTypes, allowedIdents: ctx.allowedIdents,
            allAirports: ctx.allAirports,
            // Forward the planner's routing options (the "Prefer" control → typePenalty), or the
            // recompute diverges from the live planner: a hard-coded {} applies the DEFAULT
            // small-airport penalty, which can push a small-field route over maxStops and wrongly
            // flag a planner-feasible flight as "no route".
            maxLegKm: ctx.availableRangeKm(plane), options: Object.assign({}, ctx.routingOptions || {}, { bothWays: trip.tripType === 'retour' }),
        });
        if (chain.error) { t.feasible = false; t.infeasibleReason = chain.error; return t; }

        // Circular: also re-plan the CLOSING leg (the loop closes dest → origin;
        // per the ring contract the stored dest is the LAST ring node). New
        // closing auto-stops extend the ring past the current dest, so the
        // stored dest is folded into stops (anchored — it's a kept waypoint)
        // and destIdent/destName shift to the new last ring node.
        let ringDest = dest;
        if (trip.tripType === 'circular') {
            const used = new Set([origin.ident, dest.ident, ...chain.stops.map(s => s && s.ident)].filter(Boolean));
            const seg = window.CNSRouting.planRoute({
                origin: dest, destination: origin, plane,
                allAirports: ctx.allAirports.filter(a => !used.has(a.ident)),
                allowedTypes: ctx.allowedTypes, allowedIdents: ctx.allowedIdents,
                options: Object.assign({}, ctx.routingOptions || {}, { maxLegKm: ctx.availableRangeKm(plane) }),
            });
            if (seg.error) { t.feasible = false; t.infeasibleReason = seg.error; return t; }
            const closing = (seg.stops || []).map(s => ({ ...s, _auto: true }));
            if (closing.length) {
                const ring = [...chain.stops, { ...dest, _manual: true }, ...closing];
                ringDest = ring[ring.length - 1];
                if (!t.namedDestIdent) t.namedDestIdent = dest.ident;
                chain.stops = ring.slice(0, -1);
            }
        }

        // Re-derive energy through the SAME client engine the DES/DC display uses.
        const wps = [origin, ...chain.stops, ringDest].map(n => ({ ident: n.ident, name: n.name, lat: n.lat, lon: n.lon }));
        const prof = window.CNSFlight.simulateTrip(plane, wps, {
            tripType: trip.tripType,
            getTargetSoc: (id) => (window.CNSDemand && window.CNSDemand.resolveTargetSoc) ? window.CNSDemand.resolveTargetSoc((window.CNSDemand.loadCfg && window.CNSDemand.loadCfg()[id]) || null) : null,
            getChargerKw: () => +trip.chargerPower || 0,
        });
        const overLeg = (prof.legs || []).findIndex(l => l.overRange);
        if (overLeg >= 0) {
            t.feasible = false;
            t.infeasibleReason = `leg ${overLeg + 1} exceeds the aircraft's range at the current settings`;
            return t;
        }
        // Persist the refreshed route. Stop coords + tags from the chain; charges/legs from the engine.
        t.stops = chain.stops.map(s => ({ ident: s.ident, name: s.name, lat: s.lat, lon: s.lon, type: s.type, iata_code: s.iata_code || '', _manual: !!s._manual, _auto: !!s._auto }));
        // A circular trip is structurally multi-leg (the closing leg exists even
        // when a replan leaves zero intermediate stops) — every consumer reads
        // its route from charges[]/legs[], which need the multiLeg path.
        t.multiLeg = trip.tripType === 'circular' ? true : chain.stops.length > 0;
        if (ringDest !== dest || at >= 0) {
            t.destIdent = ringDest.ident; t.destName = ringDest.name;
            t.destLat = ringDest.lat; t.destLon = ringDest.lon;
        }
        t.charges = (prof.charges || []).filter(c => (c.energyKwh || 0) > 0).map(_storeCharge);
        t.legs = (prof.legs || []).map(_storeLeg);
        t.legEnergy = (prof.legs && prof.legs[0]) ? prof.legs[0].energyKwh : trip.legEnergy;
        _givenHours(t, given); if (!t.multiLeg && (t.flightTimeH == null || trip.multiLeg)) t.flightTimeH = _directHours(t);
        t.feasible = true; t.infeasibleReason = null;
        return t;
    }

    // The queue: recompute every trip (by value) and return the updated list. Pure —
    // the caller persists + re-renders. Any one trip that throws is marked infeasible
    // rather than aborting the whole pass.
    function recomputeAll(trips, ctx) {
        return (trips || []).map(t => {
            try { return recomputeFlight(t, ctx); }
            catch (e) { return { ...t, feasible: false, infeasibleReason: 'recompute error: ' + (e && e.message) }; }
        });
    }

    return { mergeManualFlags, recomputeFlight, recomputeAll, storeLeg: _storeLeg };
})();
