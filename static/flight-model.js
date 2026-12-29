/*
 * CNSFlight — the unified flight engine.  simulateTrip(plane, waypoints, opts) -> FlightProfile
 * ---------------------------------------------------------------------------------------------
 * One pure forward-SoC walk that every view READS (no DOM / localStorage / fetch). Layered on
 * settings.js + routing.js. Replaces the divergent math in sim.py / scheduler.js+demand.js /
 * index.html _legEst / report.js.  Built to docs/unified-flight-model-decisions.md (G1, R1-R12):
 *
 *   R1  engine OWNS waypoint expansion — caller passes origin+stops+dest (never pre-mirrored);
 *       the engine derives the retour return leg + the training loop from opts.tripType.
 *   D6  origin/base departs at 100%; the terminus (one-way dest / retour home / training origin)
 *       always recharges to 100%; the charge target governs ONLY away-from-base intermediate stops.
 *   R2  per-node target via opts.getTargetSoc(ident) -> 0..1 | null  (keys by ident; twice-visited ok).
 *   R5  padding is the FLOWN path: leg ENERGY + TIME are x routingFactor; geographic DISTANCE is not.
 *       over-range when padded leg energy > usable battery (flagged, never aborted — R6).
 *       The practice margin (CNSSettings.practiceMargin) is on top of that: x factor on the energy, + legMin on the
 *       time of every leg; each leg names its own share (marginKwh, marginMin). Training circuits are exempt.
 *   R3  charge time here is a preview/TEMPLATE (chargeTimeMin); the DES re-sizes per claimed charger.
 *   R8  reserve/usable from the global CNSSettings.usableFraction only.
 *   R9  no 'charge <= previous leg' clamp — a terminal top-up may exceed the last leg (carried deficit).
 *
 * FlightProfile (units explicit):
 *   { tripType, multiLeg, training, battery_kwh, usable_kwh, reserve_kwh, availRangeKm,
 *     routingFactor, gridDemandFactor,
 *     legs:    [{ fromIdent,fromName,toIdent,toName, rawKm, distKm, flightMin, energyKwh,   // rawKm=great-circle; distKm=ROUTED (rawKm*pad)
 *                 socStartFrac, socEndFrac, overRange, legIndex }],   // routing padding lands on distKm, so energyKwh==ePerKm*distKm & flightMin==distKm/speed
 *     charges: [{ atIndex, ident,name,lat,lon, role, direction, arrivalSocFrac, targetSocFrac,
 *                 departSocFrac, energyKwh, gridKwh, powerKw, chargeMin, isTerminal }],
 *     phases:  [{ kind:'fly'|'charge', legIndex?, chargeIndex?, start, dur, ident?, label }],
 *     totals:  { rawKm, distKm, flightMin, chargeMin, enRouteMin, terminalMin, travelMin,
 *                energyUsedKwh, gridKwh, avgUsageKwhPer100km },
 *     terminal:{ name,ident, arrivalSocFrac, targetSocFrac, energyKwh, chargeMin },
 *     energyAt(ident)->kWh, errors:[] }
 */
window.CNSFlight = (function () {
    function _settings() { return window.CNSSettings || null; }
    function _routingFactor(plane) { const s = _settings(); return s && s.routingFactor ? s.routingFactor(plane) : 1; }
    function _sidStarKm(plane) { const s = _settings(); return s && s.sidStarPaddingKm ? s.sidStarPaddingKm(plane) : 0; }
    function _usableFraction(plane) { const s = _settings(); return s && s.usableFraction ? s.usableFraction(plane) : 1; }
    function _gridDemandFactor() { const s = _settings(); return s && s.gridDemandFactor ? s.gridDemandFactor() : 1; }
    function _chargeTargetDefault() { const s = _settings(); return s && s.chargeTargetDefault ? s.chargeTargetDefault() : null; }
    function _effectiveChargePower(kw, batt, maxKw) { const s = _settings(); return (s && s.effectiveChargePower) ? s.effectiveChargePower(kw, batt, maxKw) : (kw || 0); }
    function _chargeTimeMin(e, kw, batt, soc) { const s = _settings(); return (s && s.chargeTimeMin) ? s.chargeTimeMin(e, kw, batt, soc) : (kw ? 60 * e / kw : 0); }
    function _climbOverheadPct() { const s = _settings(); return (s && s.climbOverheadPct) ? s.climbOverheadPct() : 0; }
    function _climbSatFrac() { const s = _settings(); return (s && s.climbSatFrac) ? s.climbSatFrac() : 0.15; }
    function _margin() { const s = _settings(); return (s && s.practiceMargin) ? s.practiceMargin() : { on: false, pct: 0, legMin: 0, factor: 1 }; }

    // How many chargers this aircraft charges on AT ONCE (catalog
    // simultaneous_charging, Notion-driven; e.g. Elysian: 2). Routes carry no
    // charger-availability info, so planning assumes ALL N are available —
    // charge power is N × the airport's charger, and the demand calculator
    // books N bays (CNSCharging/DES honour the same count). 1 for everyone else.
    function nChargers(plane) {
        const s = plane && plane.simultaneous_charging;
        return (s && s.enabled) ? Math.max(1, Math.floor(+s.max) || 1) : 1;
    }

    // ---- Climb-energy model (design doc CLIMB_ENERGY_MODEL.md retired; this is the record) ----
    // Wing-borne aircraft pay a NET climb-minus-descent overhead per leg:
    //     E(leg) = cruisePerKm·distKm + eMaxKwh·min(1, distKm / dSatKm)
    // with eMaxKwh = overheadPct × battery and dSatKm = satFrac × range_km
    // (range proxies mass + cruise altitude, so both scale per aircraft with no
    // new catalog data). Calibrated so E(range_km) = battery exactly — full-range
    // missions are unchanged; short legs pay proportionally more; every charging
    // stop restarts a climb. Powered-lift (type ~ VTOL) is excluded — hover
    // economics break the fixed-wing symmetry — as are training flights (ruled).
    // overheadPct = 0 reduces every consumer to the linear ePerKm model exactly.
    function climbParams(plane) {
        const batt = Math.max(0, +plane.battery_kwh || 0);
        const range = Math.max(0, +plane.range_km || 0);
        const wingBorne = !/vtol/i.test(String(plane.type || ''));
        const eMaxKwh = (wingBorne && batt > 0 && range > 0) ? _climbOverheadPct() * batt : 0;
        const dSatKm = _climbSatFrac() * range;
        return {
            applies: eMaxKwh > 0 && dSatKm > 0,
            eMaxKwh, dSatKm,
            cruisePerKm: range > 0 ? (batt - eMaxKwh) / range : 0,
        };
    }
    // Leg energy (kWh) for a FLOWN distance — the one formula every estimator shares: the model, times the practice margin.
    function legEnergyKwh(plane, flownKm) { return modelLegKwh(plane, flownKm) * _margin().factor; }
    // The same leg without the margin (the calculation shows the margin as its own term).
    function modelLegKwh(plane, flownKm) {
        const cp = climbParams(plane);
        if (!cp.applies) {
            const batt = Math.max(0, +plane.battery_kwh || 0), range = Math.max(0, +plane.range_km || 0);
            return range > 0 ? batt / range * flownKm : 0;
        }
        return cp.cruisePerKm * flownKm + cp.eMaxKwh * Math.min(1, flownKm / cp.dSatKm);
    }
    // Max FLOWN leg (km) on usable battery: the closed-form piecewise inverse of
    // E(d) = usable. Falls back to the distance form range×usableFrac when the
    // climb model doesn't apply (also correct for battery-less hybrids). The practice
    // margin divides out: model energy × factor = usable.
    function maxFlownLegKm(plane) {
        const range = Math.max(0, +plane.range_km || 0);
        const usableFrac = _usableFraction(plane) / _margin().factor;
        const cp = climbParams(plane);
        if (!cp.applies || cp.cruisePerKm <= 0) return range * usableFrac;
        const usable = Math.max(0, +plane.battery_kwh || 0) * usableFrac;
        const dAff = (usable - cp.eMaxKwh) / cp.cruisePerKm;          // affine branch (past d_sat)
        return dAff >= cp.dSatKm ? dAff : Math.max(0, usable) / (cp.cruisePerKm + cp.eMaxKwh / cp.dSatKm);
    }
    const _pt = (w) => ({ lat: +w.lat, lon: +w.lon });

    // ---- [R1] expand the caller's origin+stops+dest into the actually-visited chain ----------
    function _expandChain(waypoints, tripType) {
        if (tripType === 'retour') {
            const stops = waypoints.slice(1, -1);
            const back = stops.slice().reverse();
            return waypoints.concat(back, [waypoints[0]]);   // O..stops..D..reversed-stops..O
        }
        if (tripType === 'circular') {
            return waypoints.concat([waypoints[0]]);         // close the ring: O..stops..D..O
        }
        return waypoints.slice();                            // one-way: O..stops..D  (training handled separately)
    }

    // A VISIT (expected traffic): the aircraft lands here after `trainingRangeKm` from somewhere unspecified and
    // charges to full. It IS an ordinary one-way leg of that length, so it is flown as one, from a point that far
    // away on the airport's meridian: airways padding, SID/STAR, climb, reserve and every later factor apply
    // without a second formula. Its direction is unknown, so the wind is left out.
    function _visitProfile(plane, o, opts) {
        const km = Math.max(0, +opts.trainingRangeKm || 0), lat = +o.lat || 0;
        const from = { ident: '', name: 'elsewhere', lat: lat + (lat > 0 ? -1 : 1) * km / 6371 * 180 / Math.PI, lon: o.lon };   // 6371: routing.js's earth radius
        const p = simulateTrip(plane, [from, o], { tripType: 'one-way', stillAir: true, getTargetSoc: opts.getTargetSoc, getChargerKw: opts.getChargerKw });
        p.charges.forEach(c => { c.role = 'visit'; });
        return Object.assign(p, { tripType: 'training', visit: true });
    }

    function simulateTrip(plane, waypoints, opts) {
        opts = opts || {};
        const tripType = opts.tripType || 'one-way';
        const training = tripType === 'training';
        const route = _routingFactor(plane);   // identity for VFR (published regime — no airways padding)
        const sidStar = _sidStarKm(plane);     // identity for VFR (no SID/STAR terminal procedures)                                 // fixed km added to EACH leg (SID/STAR); 0 when off
        const grid = _gridDemandFactor();
        const batt = Math.max(0, +plane.battery_kwh || 0);
        const range = Math.max(0, +plane.range_km || 0);
        const speed = Math.max(0, +plane.speed_kmh || 0);
        const usableFrac = _usableFraction(plane);
        const usable = batt * usableFrac;
        const reserve = batt - usable;
        const altM = _settings() && _settings().cruiseAltM ? _settings().cruiseAltM(plane) : 0;   // above the ground; a forecast's wind is read there
        const ePerKm = range > 0 ? batt / range : 0;
        // Climb model: training is excluded (ruled), so its legs keep the linear rate.
        const _cp = climbParams(plane);
        const eMaxClimb = (!training && _cp.applies) ? _cp.eMaxKwh : 0;
        const dSatKm = _cp.dSatKm;
        const ePerKmCruise = range > 0 ? (batt - eMaxClimb) / range : 0;   // == ePerKm when the model is off/gated
        const margin = _margin();
        const modelEnergy = (d) => (eMaxClimb > 0 && dSatKm > 0)   // == modelLegKwh; the training branch below doesn't use it
            ? ePerKmCruise * d + eMaxClimb * Math.min(1, d / dSatKm)
            : ePerKm * d;
        const maxFlownKm = training ? range * usableFrac : maxFlownLegKm(plane);   // usable-energy max leg, flown km
        const availRangeKm = (range > 0 && route > 0) ? Math.max(0, maxFlownKm - sidStar) / route : 0;   // great-circle reach the planner enforces: the fixed SID/STAR pad is carved out so a padded leg (rawKm·route + sidStar) still respects the plane's max range. The DISPLAYED available range stays the full usable reach (pad shown in the LEG, not the headline reach). With the climb model on, the usable reach solves E(d)=usable in closed form (maxFlownLegKm).
        const getTarget = (typeof opts.getTargetSoc === 'function') ? opts.getTargetSoc : (() => _chargeTargetDefault());
        const _rawChargerKw = (typeof opts.getChargerKw === 'function') ? opts.getChargerKw : (() => 0);
        // Multi-charger aircraft draw N chargers at once (assume all N available —
        // routes carry no charger-availability info); the pack-side caps (C-rate,
        // published max) still apply to the COMBINED power inside _effectiveChargePower.
        const nCharge = nChargers(plane);
        const getChargerKw = (ident) => _rawChargerKw(ident) * nCharge;
        // Interim-deficit charging (per-rotation opts supplied by the scheduler): a shared aircraft
        // flying this route >1x/day may depart a non-first rotation below full, and a non-final rotation
        // tops the terminus only to the away-stop target instead of 100%. Defaults reproduce D6 exactly.
        const departSocFrac = (opts.departSocFrac != null && isFinite(+opts.departSocFrac)) ? Math.max(0, Math.min(1, +opts.departSocFrac)) : 1;
        const terminusToFull = (opts.terminusToFull === false) ? false : true;

        const errors = [];
        const profile = {
            tripType, multiLeg: false, training,
            battery_kwh: batt, usable_kwh: usable, reserve_kwh: reserve, availRangeKm,
            routingFactor: route, sidStarKm: sidStar, gridDemandFactor: grid,
            legs: [], charges: [], phases: [],
            totals: { rawKm: 0, distKm: 0, flightMin: 0, chargeMin: 0, enRouteMin: 0, terminalMin: 0, travelMin: 0, energyUsedKwh: 0, gridKwh: 0, avgUsageKwhPer100km: 0 },
            terminal: null, errors,
        };
        profile.energyAt = function (ident) { return profile.charges.filter(c => c.ident === ident).reduce((s, c) => s + c.energyKwh, 0); };

        // ---- TRAINING: closed loop, one charge at the origin (energy capped at usable; UNpadded per G4a/R7) ----
        if (training) {
            const o = waypoints[0];
            if (opts.visit) return _visitProfile(plane, o, opts);
            const trainKm = Math.max(0, +opts.trainingRangeKm || +plane.training_range_km || 0);
            const consumed = Math.min(ePerKm * trainKm, usable);     // pattern flight burn (unchanged by charging policy)
            const depart = departSocFrac * batt;                      // departs full (departSocFrac=1) unless an interim rotation
            const arrival = Math.max(0, depart - consumed);
            // terminus: full (default), or — interim rotation (terminusToFull=false) — only enough for the
            // next pattern (= consumed, the route repeats) + reserve, honouring any per-airport target.
            const tgt = getTarget(o.ident);
            const departTo = terminusToFull ? batt
                : Math.min(batt, (tgt != null) ? Math.max(tgt * batt, consumed + reserve) : (consumed + reserve));
            const chargeE = Math.max(0, departTo - arrival);
            const powerKw = _effectiveChargePower(getChargerKw(o.ident), batt, plane.max_charge_kw);
            const chargeMin = _chargeTimeMin(chargeE, powerKw, batt, batt > 0 ? arrival / batt : 0);   // [R7] SoC-aware
            const arrFrac = batt > 0 ? arrival / batt : 0;
            const depFrac = batt > 0 ? Math.min(1, departTo / batt) : 0;
            const tgtFrac = terminusToFull ? 1 : (tgt != null ? tgt : depFrac);
            const flightMin = speed > 0 ? (trainKm * route) / speed * 60 : 0;   // pattern flight time IS padded (flown path)
            profile.legs.push({ fromIdent: o.ident, fromName: o.name, toIdent: o.ident, toName: o.name, rawKm: trainKm, distKm: trainKm, flightMin, energyKwh: consumed, socStartFrac: batt > 0 ? depart / batt : 0, socEndFrac: arrFrac, overRange: consumed > usable + 1e-9, legIndex: 0 });
            profile.charges.push({ atIndex: 0, ident: o.ident, name: o.name, lat: +o.lat, lon: +o.lon, role: 'training', direction: 'out', arrivalSocFrac: arrFrac, targetSocFrac: tgtFrac, departSocFrac: depFrac, energyKwh: chargeE, gridKwh: chargeE * grid, powerKw, chargeMin, isTerminal: true });
            profile.phases.push({ kind: 'fly', legIndex: 0, start: 0, dur: flightMin, ident: o.ident, label: 'Training pattern' });
            if (chargeMin > 0) profile.phases.push({ kind: 'charge', chargeIndex: 0, start: flightMin, dur: chargeMin, ident: o.ident, label: 'Recharge @ ' + o.name });
            profile.totals = { rawKm: trainKm, distKm: trainKm, flightMin, chargeMin, enRouteMin: 0, terminalMin: chargeMin, travelMin: flightMin, energyUsedKwh: consumed, gridKwh: chargeE * grid, avgUsageKwhPer100km: trainKm > 0 ? consumed / (trainKm * route) * 100 : 0 };
            profile.terminal = { name: o.name, ident: o.ident, arrivalSocFrac: arrFrac, targetSocFrac: tgtFrac, energyKwh: chargeE, chargeMin };
            return profile;
        }

        // ---- ONE-WAY / RETOUR / CIRCULAR: forward-SoC walk over the expanded chain ---------------
        const chain = _expandChain(waypoints, tripType);
        profile.multiLeg = (waypoints.length > 2);
        const nLegs = chain.length - 1;

        // legs: rawKm = great-circle (geographic); distKm = ROUTED length (rawKm * pad).
        // Routing padding lands on the LENGTH; energy + time + reach all derive from the
        // flown distance (single-count), so distKm, energyKwh and flightMin reconcile. (R5)
        for (let i = 0; i < nLegs; i++) {
            const a = chain[i], b = chain[i + 1];
            // A custom (waypoints) route turns over points between landings (opts.legVias[i]): the leg is the
            // path through them, segment by segment; an ordinary leg is the one great circle a -> b.
            const path = [_pt(a), ...((opts.legVias && opts.legVias[i]) || []).map(_pt), _pt(b)];
            const segs = path.slice(1).map((q, k) => ({ km: CNSRouting.haversineKm(path[k], q), from: path[k], to: q }));
            const rawKm = segs.reduce((t, g) => t + g.km, 0);   // great-circle (geographic) — routing.js loads first everywhere
            const distKm = rawKm * route + sidStar;              // ROUTED length: airways multiplier, then fixed SID/STAR terminal km
            // Wind: the aircraft holds its cruise airspeed; over the ground it covers distKm at GS, so it flies
            // airKm = distKm × TAS/GS through the air (per segment course, distance-weighted). Identity in still air.
            const S = _settings(), ws = (S && S.windLeg && !opts.stillAir) ? segs.map(g => ({ g, w: S.windLeg(CNSRouting.courseDeg(g.from, g.to), speed, { from: g.from, to: g.to, altM }) })) : null;
            const w = ws && ws.length ? { ok: ws.every(x => x.w.ok), factor: rawKm > 0 ? ws.reduce((t, x) => t + x.g.km * x.w.factor, 0) / rawKm : ws[0].w.factor,
                headKt: rawKm > 0 ? ws.reduce((t, x) => t + x.g.km * x.w.headKt, 0) / rawKm : 0 } : null;
            if (w) w.gsKmh = speed / w.factor;
            const windGap = w && rawKm > 0 ? ws.reduce((t, x) => t + x.g.km * (x.w.gap || 0), 0) / rawKm : 0;   // share of the leg outside the forecast's area: still air there
            const airKm = distKm * (w ? w.factor : 1);
            const modelKwh = modelEnergy(airKm);                 // flown — the routed length in the air (climb ramp + cruise; linear when the model is off/gated)
            const energyKwh = modelKwh * margin.factor;          // x the practice margin (1 when off)
            const marginMin = speed > 0 ? margin.legMin : 0;
            const flightMin = speed > 0 ? airKm / speed * 60 + marginMin : 0;   // = distKm / GS, + the margin per leg
            const overRange = (w && !w.ok) || energyKwh > usable + 1e-9;   // [R5] padded energy > usable, or a wind the aircraft can't fly
            if (overRange) errors.push({ kind: 'over-range', legIndex: i, energyKwh, usable });
            // Where each turning point falls along the leg, as a fraction of its length (the battery chart marks them).
            let acc = 0; const viaFracs = segs.length > 1 && rawKm > 0 ? segs.slice(0, -1).map(g => (acc += g.km) / rawKm) : undefined;
            profile.legs.push({ fromIdent: a.ident, fromName: a.name, toIdent: b.ident, toName: b.name, rawKm, distKm, airKm, gsKmh: w ? w.gsKmh : speed, headKt: w ? w.headKt : 0, flightMin, energyKwh, socStartFrac: 0, socEndFrac: 0, overRange, legIndex: i, viaFracs, marginKwh: energyKwh - modelKwh, marginMin, ...(windGap > 0 ? { windGap } : {}) });
        }
        const turnIdx = (tripType === 'retour' || tripType === 'circular') ? (waypoints.length - 1) : -1;   // chain index of the turnaround (dest); for circular only the closing leg lies past it

        let socKwh = departSocFrac * batt;                        // [D6] origin departs full (departSocFrac=1) unless an interim rotation overrides it
        let off = 0;
        for (let i = 0; i < nLegs; i++) {
            const leg = profile.legs[i];
            leg.socStartFrac = batt > 0 ? socKwh / batt : 0;
            profile.phases.push({ kind: 'fly', legIndex: i, start: off, dur: leg.flightMin, ident: leg.toIdent, label: 'Fly to ' + leg.toName });
            off += leg.flightMin;
            const arrival = Math.max(0, socKwh - leg.energyKwh);  // clamp to 0, not reserve
            leg.socEndFrac = batt > 0 ? arrival / batt : 0;

            const node = chain[i + 1];
            const isTerminal = (i === nLegs - 1);
            let departTo;
            if (isTerminal && terminusToFull) {
                departTo = batt;                                  // [D6] terminus fills to 100%
            } else {
                // A non-terminal stop charges for the NEXT leg; an interim terminus (terminusToFull=false,
                // the route repeats) charges for the next FLIGHT = this trip's first leg. Both honour the target.
                const nextLeg = isTerminal ? profile.legs[0].energyKwh : profile.legs[i + 1].energyKwh;
                const tgt = getTarget(node.ident);
                departTo = (tgt != null) ? Math.max(tgt * batt, nextLeg + reserve) : (nextLeg + reserve);
                departTo = Math.min(departTo, batt);
            }
            const chargeE = Math.max(0, departTo - arrival);      // [R9] no clamp to prev leg
            const isReturn = (turnIdx >= 0) && (i + 1 > turnIdx);
            const role = isTerminal ? ((tripType === 'retour' || tripType === 'circular') ? 'home' : 'dest')
                       : (i + 1 === turnIdx ? 'dest' : 'stop');
            const powerKw = _effectiveChargePower(getChargerKw(node.ident), batt, plane.max_charge_kw);
            const chargeMin = _chargeTimeMin(chargeE, powerKw, batt, batt > 0 ? arrival / batt : 0);   // [R7] SoC-aware
            const targetFrac = (isTerminal && terminusToFull) ? 1 : (getTarget(node.ident) != null ? getTarget(node.ident) : (batt > 0 ? Math.min(1, departTo / batt) : 0));
            profile.charges.push({
                atIndex: i + 1, ident: node.ident, name: node.name, lat: +node.lat, lon: +node.lon,
                role, direction: isReturn ? 'back' : 'out',
                arrivalSocFrac: batt > 0 ? arrival / batt : 0, targetSocFrac: targetFrac, departSocFrac: batt > 0 ? (arrival + chargeE) / batt : 0,
                energyKwh: chargeE, gridKwh: chargeE * grid, powerKw, chargeMin, isTerminal,
            });
            if (chargeMin > 0) { profile.phases.push({ kind: 'charge', chargeIndex: profile.charges.length - 1, start: off, dur: chargeMin, ident: node.ident, label: (isTerminal && (tripType === 'retour' || tripType === 'circular') ? 'Recharge @ ' : 'Charge @ ') + node.name }); off += chargeMin; }
            socKwh = arrival + chargeE;
        }

        // ---- totals + terminal ----
        const chargeMins = profile.charges.map(c => c.chargeMin);
        const terminal = profile.charges.length ? profile.charges[profile.charges.length - 1] : null;
        const T = profile.totals;
        T.rawKm = profile.legs.reduce((s, l) => s + l.rawKm, 0);
        T.distKm = profile.legs.reduce((s, l) => s + l.distKm, 0);
        T.flightMin = profile.legs.reduce((s, l) => s + l.flightMin, 0);
        T.chargeMin = chargeMins.reduce((s, m) => s + m, 0);
        T.enRouteMin = chargeMins.slice(0, -1).reduce((s, m) => s + m, 0);
        T.terminalMin = terminal ? terminal.chargeMin : 0;
        T.travelMin = T.flightMin + T.enRouteMin;
        T.energyUsedKwh = profile.charges.reduce((s, c) => s + c.energyKwh, 0);
        T.gridKwh = T.energyUsedKwh * grid;
        T.avgUsageKwhPer100km = T.distKm > 0 ? (T.energyUsedKwh) / T.distKm * 100 : 0;   // distKm already routed -> no extra *route (value unchanged)
        profile.terminal = terminal ? { name: terminal.name, ident: terminal.ident, arrivalSocFrac: terminal.arrivalSocFrac, targetSocFrac: terminal.targetSocFrac, energyKwh: terminal.energyKwh, chargeMin: terminal.chargeMin } : null;
        return profile;
    }

    // ---- saved-trip adapters (shared by the demand drawer + the PDF report) -------
    // Rebuild a FlightProfile for a SAVED folder trip: geometry from persisted coords,
    // plane from the saved spec (R4) or the catalog (planeId), per-AIRPORT target via
    // opts.getTargetSoc. Returns null (caller falls back to the legacy math) when the
    // trip lacks coords or a resolvable plane spec.
    function profileForTrip(trip, opts) {
        opts = opts || {};
        if (!trip || trip.originLat == null || trip.originLon == null) return null;
        try {
            const cat = (window.PLANES_BY_ID || {})[trip.planeId] || {};
            const plane = {
                battery_kwh: trip.battery != null ? trip.battery : cat.battery_kwh,
                range_km: trip.range_km != null ? trip.range_km : cat.range_km,
                speed_kmh: trip.speed_kmh != null ? trip.speed_kmh : cat.speed_kmh,
                training_range_km: trip.trainingRangeKm != null ? trip.trainingRangeKm : cat.training_range_km,
                seats: cat.seats, cruise_alt_m: cat.cruise_alt_m,   // the height it cruises at (CNSSettings.cruiseAltM)
                type: cat.type,                       // climb-model gate (wing-borne vs powered-lift) — catalog-sourced, trips don't persist it
                range_incl_reserves: cat.range_incl_reserves,   // reserves already flown off the catalog range — usableFraction returns 1
                simultaneous_charging: cat.simultaneous_charging,   // multi-charger aircraft charge on N units at once
                regime: cat.regime,                   // published regime gates airways/SID-STAR padding + alternate deduction
                max_charge_kw: cat.max_charge_kw,     // published OEM acceptance cap on total charge power
            };
            // Battery deliberately NOT required: an absent battery_kwh is a
            // non-charging hybrid — batt=0 flows through simulateTrip as zero
            // charge energy/time (SoC fractions are batt>0-guarded throughout).
            if (!plane.range_km) return null;
            const wp = (x) => ({ ident: x.ident, name: x.name, lat: x.lat, lon: x.lon });
            const o = { ident: trip.originIdent, name: trip.originName, lat: trip.originLat, lon: trip.originLon };
            const d = { ident: trip.destIdent, name: trip.destName, lat: trip.destLat, lon: trip.destLon };
            const stops = (trip.stops || []).map(wp);
            // A custom (waypoints) loop with no airport stop closes on its own origin: [O] + the circular ring.
            const loopOnly = trip.custom && trip.tripType === 'circular' && trip.destIdent === trip.originIdent;
            const waypoints = (trip.tripType === 'training') ? [wp(o)] : loopOnly ? [wp(o), ...stops] : [wp(o), ...stops, wp(d)];
            return simulateTrip(plane, waypoints, {
                legVias: trip.legVias,
                tripType: trip.tripType,
                getTargetSoc: opts.getTargetSoc,
                getChargerKw: opts.getChargerKw || (() => 0),
                trainingRangeKm: plane.training_range_km,
                visit: !!trip.visit,
                departSocFrac: opts.departSocFrac,      // per-rotation (scheduler); undefined -> default 1
                terminusToFull: opts.terminusToFull,    // per-rotation (scheduler); undefined -> default true
            });
        } catch (err) { if (window.console) console.warn('[CNSFlight] saved-trip profile failed; legacy fallback:', err); return null; }
    }
    // The charge energy (kWh) a demand contribution draws at its airport, off a profile
    // from profileForTrip. Multi-leg maps by chargeIdx (position-indexed, so a retour stop
    // visited twice resolves); single-leg by role. null -> caller uses the legacy math.
    function chargeEnergyAt(profile, contrib) {
        if (!profile || !contrib) return null;
        const t = contrib.t || {};
        // chargeIdx indexes the STORED charges, which keep energy > 0 only (recompute.js), while the profile
        // lists every landing: match the stored charge's leg index + airport, not its position.
        const pc = profile.charges || [], sc = (contrib.chargeIdx != null && Array.isArray(t.charges)) ? t.charges[contrib.chargeIdx] : null;
        const ch = t.multiLeg
            ? (contrib.chargeIdx == null ? null : sc ? (pc.find(x => x.atIndex === sc.at_index && x.ident === sc.ident) || (pc[contrib.chargeIdx] && pc[contrib.chargeIdx].ident === sc.ident ? pc[contrib.chargeIdx] : null) || pc.find(x => x.ident === sc.ident)) : pc[contrib.chargeIdx])
            : pc.find(x => x.role === contrib.role);
        return ch ? ch.energyKwh : null;
    }

    /** Air km per ground km on a profile's leg: what the wind does to its time. 1 in still air and for a circuit. */
    const airRatio = (l) => (l && l.airKm > 0 && l.distKm > 0 ? l.airKm / l.distKm : 1);

    return { simulateTrip, airRatio, _expandChain, profileForTrip, chargeEnergyAt, climbParams, legEnergyKwh, modelLegKwh, maxFlownLegKm, nChargers };
})();
