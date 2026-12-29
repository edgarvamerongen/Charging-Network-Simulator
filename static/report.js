/*
 * CNS PDF Report — client-side payload assembler.
 * ------------------------------------------------------------------------------
 * Walks CNSDemand + CNSScheduler to build a self-contained snapshot of the
 * current plan, POSTs it to /api/report.pdf, and triggers a download. All of
 * the heavy domain logic (per-airport demand, rotation peaks, queue cascade)
 * stays in the browser modules so the server doesn't need a parallel Python
 * port that could drift out of sync.
 *
 * Depends on: CNSDemand, CNSScheduler, CNSCharging, CNSChargers.
 */
window.CNSReport = (function () {
    const DAY_START = 7 * 60, DAY_END = 23 * 60;
    const _short = (s, n = 18) => (s && s.length > n) ? s.slice(0, n - 1) + '…' : (s || '');
    const _flightsPerDay = CNSDemand.flightsPerDay;   // single source of truth in demand.js
    // Grid side (charger losses included) for power, as the app prints it; 1 while efficiency is off.
    const _gridMul = () => (window.CNSSettings && CNSSettings.gridDemandFactor) ? CNSSettings.gridDemandFactor() : 1;

    // ---------- charger lookup (catalog: window.CHARGERS_BY_ID set by index.html) -
    function _chargerById(id, fallbackName, fallbackPower) {
        const cat = window.CHARGERS_BY_ID || {};
        return cat[id] || (CNSChargers.get && CNSChargers.get(id)) || (window.CNSSites && CNSSites.entry(id)) ||
            (fallbackName && fallbackPower != null
                ? { id, name: fallbackName, power_kw: +fallbackPower }
                : null);
    }

    // ---------- time windows: what each takes of the day, priced as the app prices it ------------
    // null without any, so such an airport's payload is what it always was. The server multiplies the shares by the
    // daily energy (economics.py): the PDF, the spreadsheet formulas and the screen give one revenue.
    function _windowsAt(ident, cfg) {
        const T = window.CNSTariff;
        if (!T || !T.clean(cfg.windows).length) return null;
        const sm = CNSScheduler.smartAt(ident), rate = CNSSettings.chargeRate();
        return {
            applied: sm.enabled, unfinished: sm.unfinished,   // smart charging off = the power limits don't hold
            rows: T.perWindow(cfg, CNSScheduler.loadCurve(ident).pts, rate).rows
                .map(r => ({ from: r.w ? r.w.from : null, to: r.w ? r.w.to : null, kw: r.kw, eur: r.w ? r.w.eur : null, share: r.share })),
        };
    }

    // ---------- expected traffic (visits): stored as tripType 'training' + visit, called a visit everywhere ----------
    const _typeOf = (t) => t.visit ? 'visit' : t.tripType;
    /** The visits of one entry share lanes on the printed day: an aircraft that lands after another has left goes
        on the same line, so a day with 200 visits still fits a page. Other rows stay one lane per aircraft. */
    function _packVisits(rows) {
        const out = rows.filter(r => !r.trip.visit), byTrip = new Map();
        rows.filter(r => r.trip.visit).forEach(r => { if (!byTrip.has(r.trip.id)) byTrip.set(r.trip.id, []); byTrip.get(r.trip.id).push(...r.rotations.map(rot => ({ row: r, rot }))); });
        byTrip.forEach(list => {
            const lanes = [];
            list.sort((a, b) => a.rot.takeoff - b.rot.takeoff).forEach(({ row, rot }) => {
                let L = lanes.find(l => l.end <= rot.takeoff);
                if (!L) lanes.push(L = { row: { ...row, rotations: [] }, end: 0 });
                L.row.rotations.push(rot); L.end = rot.end;
            });
            out.push(...lanes.map(l => l.row));
        });
        return out;
    }

    /** The charger a flight is timed on here: the one it is pinned to; for a flight planned with the chargers on site, and
        wherever such chargers stand, the one the day puts it on; for a visit its own, or with that one gone the one of the
        day. Undefined for any other: planCharging deals those over the fleet by size. */
    function _chargerOf(t, ident, fleet) {
        const day = CNSDemand.byRule(t) || (!!window.CNSSites && fleet.some(c => CNSSites.isSite(c.id)));
        if (t.chargerOverride || (!t.visit && !day)) return t.chargerOverride;
        if (!day && fleet.some(c => c.id === t.chargerId)) return t.chargerId;
        return CNSScheduler.usedAt(t, ident).ids[0];
    }

    // ---------- per-airport: charger fleet, contribs, rotations ------------
    function _buildAirport(a) {
        const ident = a.ident;
        const cfg = (CNSDemand.loadCfg()[ident]) || {};
        const fullCharge = !!cfg.fullCharge;
        const defaultTrip = a.contribs[0].t;
        const fleetIds = CNSDemand.fleetIds(ident, a.contribs, cfg);
        const fleet = fleetIds.map((id) => {
            // Find the contribution-trip that uses this charger so we can fall
            // back to its per-trip name/power when the catalog doesn't know id.
            const carrierTrip = (a.contribs.find(c => c.t.chargerId === id) || {}).t || defaultTrip;
            return _chargerById(id, carrierTrip.chargerName, carrierTrip.chargerPower);
        }).filter(Boolean);

        // Aggregate fleet into { name, power_kw, count } rows.
        const fleetAgg = {};
        fleet.forEach(c => {
            if (!fleetAgg[c.id]) fleetAgg[c.id] = { id: c.id, name: c.name, power_kw: c.power_kw, count: 0 };
            fleetAgg[c.id].count++;
        });
        const chargers = Object.values(fleetAgg);
        chargers.forEach(c => { const why = CNSDemand.fleetWhy(c.id, ident, a.contribs, cfg); if (why) c.why = why; });   // on site, assumed, …: said in the PDF and the workbook

        // One aircraft per contribution feeds CNSCharging — same model +
        // cross-airport target-SoC logic as renderFolder, so the PDF agrees
        // with what the operator sees on screen.
        const route = (window.CNSSettings ? CNSSettings.routingFactor() : 1.0);
        const cfgs = CNSDemand.loadCfg();
        const getTargetSoc = (id) => CNSDemand.resolveTargetSoc(cfgs[id]);
        // Per-airport contribution energy comes from the SAME CNSFlight adapter the demand
        // drawer uses, so the PDF agrees with the screen.
        const engCache = {};
        const aircraftList = a.contribs.map((c, i) => {
            // Feed the trip's assigned charger into the engine so per-leg charge
            // TIMES are real. profileForTrip defaults getChargerKw to () => 0
            // (it's normally only consumed for charge ENERGIES), which makes the
            // profile's per-charge chargeMin explode (energy / 0). The acceptance
            // caps still apply to the effective power, so this matches the charge
            // time shown on the contribution's main row.
            // A flight planned with the chargers on site is timed on the charger the day puts it on at that airport;
            // where it isn't flown, on the one it would get.
            const kwAt = (id) => {
                const plane = (window.PLANES_BY_ID || {})[c.t.planeId] || c.t, used = CNSScheduler.usedAt(c.t, id);
                if (used.ids.length && (CNSDemand.byRule(c.t) || used.ids.some(x => window.CNSSites && CNSSites.isSite(x)))) return used.kw / CNSFlight.nChargers(plane);
                if (!CNSDemand.byRule(c.t)) return +c.t.chargerPower || 0;
                const own = CNSDemand.chargerAt(c.t, id, cfgs[id]);
                return (window.CNSSites ? CNSSites.kwPer(plane, own, CNSDemand.siteIds(id, cfgs[id]), CNSFlight.nChargers(plane)) : null) ?? (+(_chargerById(own.id) || {}).power_kw || +c.t.chargerPower || 0);
            };
            const prof = (c.t.id in engCache) ? engCache[c.t.id]
                : (engCache[c.t.id] = (window.CNSFlight && CNSFlight.profileForTrip) ? CNSFlight.profileForTrip(c.t, { getTargetSoc, getChargerKw: kwAt }) : null);
            return {
                _i: i, name: c.t.planeName,
                energy: prof && c.t.feasible !== false ? (CNSFlight.chargeEnergyAt(prof, c) ?? 0) : 0,   // engine charge energy (0 if unresolvable, or not flown: no route, too far)
                size: CNSDemand.batteryOf(c.t),
                forcedChargerId: _chargerOf(c.t, ident, fleet),
                nChargers: (window.CNSFlight && CNSFlight.nChargers)          // multi-charger aircraft book N bays at once
                    ? CNSFlight.nChargers((window.PLANES_BY_ID || {})[c.t.planeId] || c.t) : 1,
            };
        });
        const plan = CNSCharging.planCharging(fleet, aircraftList);

        let dailyKwh = 0;
        const contribs = a.contribs.map((c, i) => {
            const t = c.t;
            const asg = plan.assignments[i];
            const energy = asg.aircraft.energy;
            const nameplate = asg.power || (asg.charger ? asg.charger.power_kw : 0);   // combined nameplate when N bays are booked
            const battery = CNSDemand.batteryOf(t);
            const maxKw = ((window.PLANES_BY_ID || {})[t.planeId] || t).max_charge_kw;   // published acceptance cap
            const power = window.CNSSettings
                ? CNSSettings.effectiveChargePower(nameplate, battery, maxKw)
                : nameplate;
            const chargeMin = window.CNSSettings && power
                ? CNSSettings.chargeTimeMin(energy, power, battery)
                : asg.chargeTimeMin;
            const fpd = _flightsPerDay(t);
            dailyKwh += energy * fpd;
            // Per-leg charging breakdown for multi-leg trips (origin → stops →
            // terminal, each charge from the engine's per-leg plan).
            let legs = null;
            const prof = engCache[t.id];
            if (t.multiLeg && prof && Array.isArray(prof.charges)) {
                const ls = prof.charges
                    .filter(ch => (ch.energyKwh || 0) > 0.01)
                    .map(ch => {
                        // Energy is authoritative. Time/power are only meaningful
                        // when the stop actually has a charger — planner-inserted
                        // airfields have none, so powerKw is 0 and chargeMin blows
                        // up (energy / 0). Show those as energy-only.
                        const powerKw = (ch.powerKw > 0 && isFinite(ch.powerKw)) ? ch.powerKw : null;
                        const chargeMin = (powerKw && isFinite(ch.chargeMin) && ch.chargeMin >= 0 && ch.chargeMin < 100000)
                            ? ch.chargeMin : null;
                        return { toName: ch.name, energyKwh: ch.energyKwh, chargeMin, powerKw };
                    });
                if (ls.length) legs = ls.slice(0, 8);
            }
            return {
                planeName: t.planeName,
                tripType: _typeOf(t),
                multiLeg: !!t.multiLeg,
                role: c.role,
                other: c.other,
                ...(t.visit ? { flownKm: +t.trainingRangeKm || 0, spread: t.spread, tooFar: t.feasible === false } : t.feasible === false ? { noRoute: true } : {}),
                direction: c.direction || null,
                freqN: t.freqN,
                freqUnit: t.freqUnit,
                flightsPerDay: fpd,
                energyPerFlight: energy,
                chargeMin: isFinite(chargeMin) ? chargeMin : 0,
                chargerName: asg.charger ? asg.charger.name : 'no charger',
                legs,
            };
        });

        const sInfo = CNSScheduler.summary(ident);
        const peakKw = (sInfo.peakKw || (sInfo.chargeMin > 0 ? 0 : plan.peakPower) || 0) * _gridMul();   // grid side, as the app prints it
        // Daily charging hours come from the DES summary (chargeMin = Σ charge-phase
        // minutes here — the very bars the Gantt below draws), so the PDF figure always
        // matches the scheduler. The old per-trip estimate it replaced priced
        // charges at each trip's STORED charger power, blind to the airport's actual
        // charger fleet (and to infeasible flights, which runGlobal already excludes).
        const dailyChargingHours = (sInfo.chargeMin || 0) / 60;

        // Rotations — read straight from the global simulation's per-airport
        // view (CNSScheduler.rotationsAt). The phases are already actual-timed
        // (queue waits + upstream delays baked in), so the PDF Gantt matches
        // the on-screen scheduler exactly and is cross-airport consistent.
        const rows = _packVisits((window.CNSScheduler && CNSScheduler.rotationsAt) ? CNSScheduler.rotationsAt(ident) : []);
        const rotations = rows.map(row => {
            const t = row.trip;
            // Same role vocabulary as the contribs above (both CNSDemand.roleAt) — the rows
            // come from CNSScheduler.rotationsAt, which filters on that role, so it is never null.
            const role = CNSDemand.roleAt(t, ident);
            const instances = row.rotations.map(rot => ({
                start: rot.takeoff,
                phases: rot.phases.map(p => ({
                    // Off-airport charges → 'elsewhere' so the report tints them
                    // lighter; local charges stay 'charge'; fly/wait pass through.
                    kind: p.kind === 'charge' ? (p.atX ? 'charge' : 'elsewhere') : p.kind,
                    start: p.start,
                    dur: p.dur,
                    label: p.label || '',
                })),
            }));
            return {
                route: t.visit ? `Visit, ${Math.round(+t.trainingRangeKm || 0)} km flown in` : t.tripType === 'circular'
                    ? `${_short(t.originName)} → ${_short(t.destName)} → ${_short(t.originName)}`
                    : `${_short(t.originName)} → ${_short(t.destName)}`,
                planeName: t.planeName,
                role,
                multiLeg: !!t.multiLeg,
                instances,
            };
        });

        const dbRec = (window.airportByIdent || {})[ident] || {};
        const windows = _windowsAt(ident, cfg);
        const plugNotes = CNSScheduler.misfitsAt(ident).map(m => CNSSites.clash(m.ids.map(id => ({ ident, id })), m.plane, m.name));
        return {
            ...(windows ? { windows } : {}), ...(plugNotes.length ? { plugNotes } : {}),
            ident,
            name: a.name,
            lat: a.lat,
            lon: a.lon,
            type: dbRec.type || '',
            iso_country: dbRec.iso_country || '',
            fullCharge,
            chargers,
            contribs,
            rotations,
            dailyKwh,
            dailyChargingHours,
            peakKw,
            latestEnd: sInfo.latestEnd || DAY_END,
            overflow: !!sInfo.overflow,
        };
    }

    // ---------- routes for the network map ---------------------------------
    function _routesFromFlights(flights) {
        return flights.map(t => {
            const wp = [[+t.originLat, +t.originLon]];
            if (t.visit) return { waypoints: wp, retour: false };   // an airport on the map, no line
            if (t.multiLeg && Array.isArray(t.stops)) t.stops.forEach(s => wp.push([+s.lat, +s.lon]));
            wp.push([+t.destLat, +t.destLon]);
            return { waypoints: wp, retour: t.tripType === 'retour' };
        }).filter(r => r.waypoints.every(p => isFinite(p[0]) && isFinite(p[1])));
    }

    // ---------- planes / chargers actually used ----------------------------
    function _usedPlanes(flights) {
        // Saved flights carry planeId + planeName + planeSvg + battery. Range,
        // speed, seats, load_kg only live in the plane catalog (built-in or
        // custom). Try both catalogs and fall back to saved fields if neither
        // knows about this plane (e.g. an old saved trip whose plane was deleted).
        const builtin = window.PLANES_BY_ID || {};
        const seen = new Map();
        flights.forEach(t => {
            if (seen.has(t.planeId)) return;
            const cat = builtin[t.planeId] || null;
            seen.set(t.planeId, {
                id: t.planeId,
                name: t.planeName,
                svg: t.planeSvg || (cat && cat.svg) || '',
                image: (cat && cat.image) || '',
                image_url: (cat && cat.image_url) || '',
                battery_kwh: (cat && cat.battery_kwh) ?? t.battery ?? null,   // null (not 0) so the PDF's '—' fallback fires for non-charging hybrids
                range_km: (cat && cat.range_km) ?? 0,
                speed_kmh: (cat && cat.speed_kmh) ?? 0,
                seats: cat && cat.seats,
                load_kg: cat && cat.load_kg,
            });
        });
        return Array.from(seen.values());
    }
    function _usedChargers(rawAirports) {
        // rawAirports = the un-decorated computeAirports() output (contribs still
        // carry their underlying trip via .t): the chargers each airport really has.
        const seen = new Map();
        const cfgs = CNSDemand.loadCfg();
        rawAirports.forEach(a => {
            const cfg = cfgs[a.ident] || {};
            const dflt = a.contribs[0].t;
            CNSDemand.fleetIds(a.ident, a.contribs, cfg).forEach((id) => {
                const of = (a.contribs.find(c => c.t.chargerId === id) || {}).t || dflt;
                const c = _chargerById(id, of.chargerName, of.chargerPower);
                if (c && !seen.has(c.id)) seen.set(c.id, { id: c.id, name: c.name, power_kw: c.power_kw });
            });
        });
        return Array.from(seen.values());
    }

    // Does a flight touch this airport (as origin, destination, or a stop)?
    function _touches(t, ident) {
        if (t.originIdent === ident || t.destIdent === ident) return true;
        if (Array.isArray(t.stops) && t.stops.some(s => s && s.ident === ident)) return true;
        if (Array.isArray(t.charges) && t.charges.some(c => c && c.ident === ident)) return true;
        return false;
    }

    // ---------- time-of-day load curve -------------------------------------
    // Step series [{t: <abs minute>, kw}] of on-airport charging power, grid side: the scheduler's
    // loadCurve (CC-CV taper included), whose maximum IS the reported peak.
    function _loadCurveAt(ident) {
        const c = (window.CNSScheduler && CNSScheduler.loadCurve) ? CNSScheduler.loadCurve(ident) : { pts: [] }, gm = _gridMul();
        return c.pts.map(p => ({ t: p.t, kw: p.kw * gm }));
    }

    // ---------- energy mix by aircraft type --------------------------------
    function _energyByType(contribs) {
        const agg = {};
        (contribs || []).forEach(c => {
            const k = c.planeName || 'Unknown';
            agg[k] = (agg[k] || 0) + (c.energyPerFlight || 0) * (c.flightsPerDay || 0);
        });
        return Object.entries(agg)
            .map(([planeName, value]) => ({ planeName, label: planeName, value }))
            .filter(s => s.value > 0)
            .sort((a, b) => b.value - a.value);
    }

    // ---------- wind, winter and practice margin (when on) -----------------
    // The factors a planner switches on per plan. A report must never hide one that changed its numbers: the PDF
    // prints them under "Simulation settings" (in words), the workbook adds a column per value to tblSettings.
    function _factors() {
        const S = window.CNSSettings;
        if (!S || !S.loadAll || !S.practiceMargin) return {};
        const w = S.loadAll().wind || {}, winter = S.winter(), pm = S.practiceMargin(), out = {};
        const f = S.forecast ? S.forecast() : null;   // the weather of one day: `weather`, and nothing in the report is counted up to a year
        if (f) out.weather = { valid: _utc(f.valid), run: _utc(f.run), source: f.source, height: f.altFt ? `${f.altFt.toLocaleString('en')} ft above the ground` : 'by aircraft, above the ground' };
        else if (w.enabled && w.mode !== 'live' && +w.kt > 0) out.wind = { fromDeg: ((+w.fromDeg || 0) % 360 + 360) % 360, kt: +w.kt };
        if (winter.on) out.winter = { chargeSlower: winter.chargeSlower, capacityLoss: winter.capacityLoss };
        if (pm.on) out.practiceMargin = { pct: pm.pct, legMin: pm.legMin };
        return out;
    }
    /** '2026-12-29T14:00Z' as '29 Dec 2026 14:00 UTC': a report is read anywhere. */
    const _utc = (iso) => `${+iso.slice(8, 10)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)} ${iso.slice(11, 16)} UTC`;
    const _pct = (v) => Math.round(v * 100) + ' %';
    function _factorText(f) {
        const out = {};
        if (f.wind) out.wind = `${f.wind.kt} kt from ${String(Math.round(f.wind.fromDeg)).padStart(3, '0')}° true, the whole plan`;
        if (f.weather) out.weather = `Forecast for ${f.weather.valid} (${f.weather.source}, run ${f.weather.run}) for the whole day. Cruise height ${f.weather.height}.`;
        if (f.winter) out.winter = `Charging takes ${_pct(f.winter.chargeSlower)} longer · ${_pct(f.winter.capacityLoss)} of the battery not available`;
        if (f.practiceMargin) out.practiceMargin = `${_pct(f.practiceMargin.pct)} more energy and ${f.practiceMargin.legMin} min more per leg`;
        return out;
    }

    // ---------- model settings snapshot (for the assumptions panel) --------
    function _modelSettings() {
        const S = window.CNSSettings;
        if (!S) return {};
        const all = S.loadAll ? S.loadAll() : {}, w = all.wind || {}, f = _factors();
        const rp = all.routingPadding || {};
        const lr = all.landingReserve || {};
        return Object.assign({
            // CTOL keeps a state of charge, an eVTOL a final reserve in minutes at cruise (EASA Part-IAM, ruled 2026-11-18)
            landingReserve: lr.enabled ? `${Math.round((+lr.minLandingSoc || 0) * 100)} % SoC (conventional) · ${Math.max(5, +lr.evtolMinutes || 5)} min at cruise (eVTOL)` : false,
            chargeTarget: S.chargeTargetDefault ? S.chargeTargetDefault() : null,
            chargeRate: S.chargeRate ? S.chargeRate() : null,
            routingPadding: { enabled: !!rp.enabled, factor: rp.factor || 1 },
            sidStarPaddingKm: S.sidStarPaddingKm ? S.sidStarPaddingKm() : 0,
            alternateReserve: S.alternateReserveEnabled ? S.alternateReserveEnabled() : false,
            gridDemandFactor: S.gridDemandFactor ? S.gridDemandFactor() : 1,
        }, _factorText(f), w.enabled && w.mode === 'live' && !f.weather ? { weather: 'No forecast was available: planned in still air' } : {});
    }

    // ---------- assemble + send --------------------------------------------
    // focusIdent: the airport ICAO chosen in the required report modal. The
    // whole report is scoped to it — its stats, its page, the charts, and only
    // the flights that touch it.
    function buildPayload(focusIdent) {
        const flights = CNSDemand.loadFolder();
        const rawAirports = Object.values(CNSDemand.computeAirports());
        let airports = rawAirports.map(_buildAirport);

        focusIdent = focusIdent || null;
        let focusAirport = null, scopedRaw = rawAirports;
        if (focusIdent) {
            airports = airports.filter(a => a.ident === focusIdent);
            scopedRaw = rawAirports.filter(a => a.ident === focusIdent);
            focusAirport = (airports[0] || {}).name || null;
        }
        const relevantFlights = focusIdent ? flights.filter(t => _touches(t, focusIdent)) : flights;

        // attach each (focus) airport's time-of-day load curve
        airports.forEach(a => { a.loadCurvePoints = _loadCurveAt(a.ident); });
        const focusA = airports[0] || null;

        const totals = {
            airportCount: airports.length,
            flightCount: relevantFlights.length,
            planeCount: new Set(relevantFlights.map(t => t.planeId)).size,
            totalDailyKwh: airports.reduce((s, a) => s + a.dailyKwh, 0),
            peakKw: airports.reduce((m, a) => Math.max(m, a.peakKw), 0),
        };
        // Expected traffic is counted apart: a visit is not a route.
        const visits = relevantFlights.filter(t => t.visit);
        if (visits.length) { totals.flightCount -= visits.length; totals.visitsPerDay = visits.filter(t => t.feasible !== false).reduce((s, t) => s + _flightsPerDay(t), 0); }
        return {
            generatedAt: new Date().toLocaleString('en-GB', {
                year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit'
            }),
            focusIdent,
            focusAirport,
            chargeRate: (window.CNSSettings && CNSSettings.chargeRate) ? CNSSettings.chargeRate() : 0.60,
            modelSettings: _modelSettings(),
            modelFactors: _factors(),
            ...(window.CNSWeather && CNSWeather.dayOnly(flights) ? { dayOnly: true } : {}),   // one day's weather: no figures per year
            loadCurvePoints: focusA ? focusA.loadCurvePoints : [],
            energyByType: focusA ? _energyByType(focusA.contribs) : [],
            totals,
            airports,
            planes: _usedPlanes(relevantFlights),
            chargers: _usedChargers(scopedRaw),
            flights: relevantFlights.map(t => ({
                originName: t.originName, destName: t.destName, planeName: t.planeName,
                tripType: _typeOf(t), multiLeg: !!t.multiLeg,
            })),
            routes: _routesFromFlights(relevantFlights),
        };
    }

    async function generate(btn, focusIdent) {
        const folder = CNSDemand.loadFolder();
        if (!folder.length) {
            alert('Add at least one flight to the folder before generating a report.');
            return;
        }
        const original = btn && btn.innerHTML;
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Generating PDF…';
        }
        try {
            const payload = buildPayload(focusIdent);
            const resp = await fetch('/api/report.pdf', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!resp.ok) {
                let msg = `Server returned ${resp.status}`;
                try { msg = (await resp.json()).error || msg; } catch (e) {}
                throw new Error(msg);
            }
            const today = new Date().toISOString().slice(0, 10);
            CNSUnits.downloadBlob(await resp.blob(), `nrg2fly-charging-plan-${today}.pdf`);
        } catch (err) {
            alert('Could not generate the PDF: ' + (err && err.message ? err.message : err));
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = original; }
        }
    }

    return { generate, buildPayload };
})();
