/*
 * CNSSettings — operator-facing model factors for the energy / charging model.
 * ------------------------------------------------------------------------------
 * Each factor has a toggle. When OFF the accessor returns the identity value
 * (1.0 / linear), so call sites can use the accessor unconditionally without
 * sprinkling `if (settings.x)` everywhere. The default state is all-off so
 * existing saved plans keep behaving exactly the same until the user opts in.
 *
 * Factors (current set):
 *   landingReserve     — minimum SoC the aircraft must land with. Reduces
 *                        usable battery per leg.
 *   chargerEfficiency  — grid→cell efficiency. Inflates grid kWh demand vs
 *                        aircraft-side kWh; doesn't change charge time.
 *   chargeTaper        — models the real charging curve. Two coupled effects,
 *                        both active when this one factor is on:
 *                          (a) C-rate acceptance cap — effective power is
 *                              limited to min(charger kW, C-rate × battery kWh),
 *                              because a small pack can't physically absorb an
 *                              over-sized charger (e.g. a 3.75 MW MCS into a
 *                              22 kWh Pipistrel). The global `cRate` default is
 *                              deliberately high (5C) so it does NOT bind for the
 *                              current fleet — the cap is kept as a hook, not an
 *                              active constraint. The catalog ships no per-aircraft
 *                              `c_rate` and the model no longer reads one
 *                              (see BACKLOG `max_kw`).
 *                          (b) CV-phase taper — above `threshold` SoC power
 *                              rolls off exponentially toward `taperPower × peak`, stretching the
 *                              top-up to near-full.
 *                        Together they form the plateau-then-taper curve.
 *   routingPadding     — multiplier on great-circle distance for airways routing /
 *                        ATC route extension (SID/STAR is the separate sidStarPadding).
 *   sidStarPadding     — fixed km added to EACH leg for SID/STAR terminal track
 *                        miles. Additive, on top of routingPadding; opt-in (off
 *                        by default so it doesn't double-count with the above).
 *   practiceMargin     — what measured flights use on top of the model: `pct` more energy and
 *                        `legMin` more minutes on every leg (not on training circuits).
 *   winter             — a winter day: a charge takes `chargeSlower` longer and `capacityLoss`
 *                        of the battery is not available in flight. Own control in the topbar.
 *
 * Per-aircraft overrides:
 *   plane.min_landing_soc — if present in the catalog (planes.json), takes
 *                           precedence over the global slider when the
 *                           landingReserve toggle is on.
 *
 * Subscriptions: change events fan out to subscribers so the result panel,
 * demand drawer, scheduler and animation can re-render in lockstep.
 *
 * Depends on: CNSState (load earlier).
 */
window.CNSSettings = (function () {
    // v3: the realistic model is the default (reserve + padding + taper +
    // charge target all ON), and the C-rate acceptance cap is now a non-binding
    // 5C hook (per-aircraft `c_rate` retired from the catalog). Bumping the key
    // retires browsers' old blobs — including any persisted 2.0C cap — so
    // everyone picks up the new defaults on next load.
    // v4: landing-reserve default drops 30% → 20%; the catalog ranges in planes.json
    // are recalibrated against it (range_km = familiar available range ÷ 0.8).
    // v5: alternate reserve + SID/STAR padding default ON (realistic ops out of the box).
    const KEY = 'cns_settings_v5';
    // Annualising: the network flies 5 days a week, so a year is 52 x 5 = 260 operating days and a month a twelfth
    // of that (~21.7). Every per-year / per-month figure is the per-day figure times these. Twin: report.py.
    const OPERATING_DAYS_PER_YEAR = 52 * 5, OPERATING_DAYS_PER_MONTH = OPERATING_DAYS_PER_YEAR / 12;
    const DEFAULTS = Object.freeze({
        landingReserve:    { enabled: true,  minLandingSoc: 0.20, evtolMinutes: 5 },   // minLandingSoc 0..1 for CTOL (catalog ranges are calibrated to it); evtolMinutes = eVTOL final reserve at cruise (EASA Part-IAM floor: 5 min)
        alternateReserve:  { enabled: true },                        // divert-to-nearest-airport reserve; uses each airport's pre-baked alternate_km
        chargerEfficiency: { enabled: false, value: 0.88 },           // 0..1
        chargeTaper:       { enabled: true,  threshold: 0.75, taperPower: 0.30, cRate: 5.0 },  // threshold = CC→CV knee; taperPower = power at 100% as a fraction of peak (exp-taper floor); cRate = global C-rate cap, set high (5C) so it stays non-binding for the current fleet — a hook for later, not an active constraint
        routingPadding:    { enabled: false, factor: 1.05 },          // ≥1; OFF by default — SID/STAR (additive km) is the preferred padding now
        sidStarPadding:    { enabled: true,  km: 10 },                // fixed km added to EACH leg (SID+STAR terminal track miles); additive on top of routingPadding
        climbModel:        { enabled: true,  overheadPct: 0.10, satFrac: 0.15 },  // NET climb overhead (% of battery) per leg, ramping to full by satFrac×range_km; wing-borne only (the engine gates VTOL + training); calibrated so a full-range mission still uses exactly one battery (design doc CLIMB_ENERGY_MODEL.md retired — this code is the record)
        chargeTarget:      { enabled: true,  value: 0.80 },           // 0..1 — default SoC every aircraft charges to (per-airport target overrides)
        chargeRate:        { value: 0.60 },
        smartCharging:     { enabled: true },                         // dynamic load balancing: where an airport has a grid limit (cfg gridLimitKw), the charges there share it (own control in the demand timeline)
        wind:              { enabled: false, fromDeg: 270, kt: 20 },  // one wind for the whole plan: direction it blows FROM (°T) and speed (kt), as forecasts give it. With mode 'live' (absent = this typed wind) the forecast instead: see forecast()                           // €/kWh — charging price for the result panel's potential-revenue figure (the Model-settings €/kWh field edits this same value)
        // Evidence: "International Test Arena Demonstration Programme, Final Report" (Avinor, 2026), Table 3: 13 flights of
        // an electric CTOL aircraft between Stavanger and Bergen, Sept 2025 - Jan 2026, averaging 178.7 km flown, 108.5 kWh and
        // 53.2 min. This engine gives 94.9 kWh and 42.9 min for that distance: 1.14 x the energy, about 10 min more per leg.
        // One route, one aircraft. The track was also 12 % longer than the direct line: that is routingPadding, not this.
        practiceMargin:    { enabled: false, pct: 0.15, legMin: 10 },
        // chargeSlower: operators report about 1.5 hours for a charge that takes 1 hour in mild weather. capacityLoss: an
        // aircraft parked outside around 0 °C. Li-ion cells at 0 °C deliver 92 % of their 25 °C capacity at a gentle 0.2C (BAK
        // N21700CG-50E technical report, 2022) and about 85 % at 0.5C, the rate of a cruise (4.25 of 5 Ah: Wang et al., "Cold
        // Ageing of NMC811 Lithium-ion Batteries", Energies 14, 2021, 4724); an electric trainer's battery at 8-10 °C emptied
        // 5-10 % faster than in spring (University of Waterloo, "Frosty mornings and electric aircraft performance").
        // The 13 flights above left a heated hangar and show no clear effect of the cold: then this is near 0.
        winter:            { enabled: false, chargeSlower: 0.5, capacityLoss: 0.10 },
    });

    // Cloned so call sites can't mutate the frozen defaults via the returned object.
    const _clone = (o) => structuredClone(o);

    // The stored settings over the defaults, parsed once and kept until the stored text changes: planning a day asks for
    // them tens of thousands of times. The object is shared: the accessors below read it, nobody writes to it.
    let _seen = { raw: undefined, all: null };
    function _read() {
        const raw = CNSState.getRaw ? CNSState.getRaw(KEY) : undefined;
        if (raw !== undefined && _seen.all && _seen.raw === raw) return _seen.all;
        const stored = CNSState.getJSON(KEY, null), out = _clone(DEFAULTS);
        // Merge to fill in any new keys we've added since the user last saved.
        if (stored && typeof stored === 'object') Object.keys(out).forEach(k => {
            if (stored[k] && typeof stored[k] === 'object') Object.assign(out[k], stored[k]);
        });
        _seen = { raw, all: out };
        return out;
    }

    let _tmp = null, _tmpAll = null;   // the temporary patch while whatIf() runs, and the settings with it
    let _held = null;                  // the settings while hold() runs
    /** The settings in force right now (shared, read only): the stored ones, or those of a running whatIf(). */
    const _now = () => _held || _tmpAll || _read();
    /** A copy of the settings in force, for call sites outside this file. */
    function loadAll() { return _clone(_now()); }
    /** Run `fn` as if `patch` were saved: nothing is stored and no subscriber hears of it (the practice band is the
     *  engine under a temporary setting). `fn` must be synchronous. */
    function whatIf(patch, fn) {
        const keep = [_tmp, _tmpAll, _held], next = _clone(_tmp || {}), all = _clone(_now());
        Object.keys(patch || {}).forEach(k => { next[k] = Object.assign({}, next[k], patch[k]); if (all[k]) Object.assign(all[k], patch[k]); });
        _tmp = next; _tmpAll = all; _held = null;
        try { return fn(); } finally { [_tmp, _tmpAll, _held] = keep; }
    }
    /** Run `fn` with the settings read once: a day's simulation does not go back to storage for every charge step.
     *  `fn` must be synchronous and must not change the settings. */
    function hold(fn) {
        if (_held) return fn();
        _held = _now();
        try { return fn(); } finally { _held = null; }
    }
    /** What a cache of computed results has to key on: the stored settings plus any whatIf patch. */
    const stamp = () => (localStorage.getItem(KEY) || '') + (_tmp ? '¦' + JSON.stringify(_tmp) : '');

    /** Store `patch` over the settings, or with `fresh` over the defaults: opening a link must not leave the reader's own
     *  winter day or wind in the sender's figures. A `fresh` save that changes nothing stores nothing and tells nobody. */
    function save(patch, fresh) {
        const cur = _clone(fresh ? DEFAULTS : _read());
        Object.keys(patch || {}).forEach(k => {
            if (cur[k]) Object.assign(cur[k], patch[k]);
        });
        if (fresh && JSON.stringify(cur) === JSON.stringify(_read())) return cur;
        CNSState.setJSON(KEY, cur);
        _fire(cur);
        return cur;
    }
    function reset() {
        CNSState.setJSON(KEY, _clone(DEFAULTS));
        _fire(loadAll());
    }

    // ---------- subscribers --------------------------------------------------
    const _subs = new Set();
    function subscribe(cb) { _subs.add(cb); return () => _subs.delete(cb); }
    function _fire(state) { _subs.forEach(fn => { try { fn(state); } catch (e) { console.error(e); } }); }

    // ---------- accessors (identity when toggle is off) ----------------------

    // Published-data gates (Notion catalog): a factor that doesn't apply to an
    // aircraft's REGIME or published-range convention is identity for that plane.
    // No switches — the profile's OEM data decides (ruled 2026-07-29).
    const _isVfr = (p) => String((p && p.regime) || '').toUpperCase() === 'VFR';
    /** A stored number inside [lo, hi]; the default when it is none (a hand-edited save or share link). 0 counts. */
    const _in = (v, lo, hi, dflt) => { const n = (v == null || v === '') ? NaN : +v; return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };

    /** The practice margin in force: `factor` times the energy and `legMin` more minutes per leg. Identity when off.
     *  CNSFlight applies it (legEnergyKwh, maxFlownLegKm, simulateTrip); everything else follows from there. */
    function practiceMargin() {
        const s = _now().practiceMargin, d = DEFAULTS.practiceMargin;
        if (!s.enabled) return { on: false, pct: 0, legMin: 0, factor: 1 };
        const pct = _in(s.pct, 0, 0.5, d.pct);
        return { on: true, pct, legMin: _in(s.legMin, 0, 60, d.legMin), factor: 1 + pct };
    }

    /** The winter day in force: how much longer a charge takes and which share of the battery is not available. */
    function winter() {
        const s = _now().winter, d = DEFAULTS.winter;
        if (!s.enabled) return { on: false, chargeSlower: 0, capacityLoss: 0 };
        return { on: true, chargeSlower: _in(s.chargeSlower, 0, 2, d.chargeSlower), capacityLoss: _in(s.capacityLoss, 0, 0.5, d.capacityLoss) };
    }
    /** The share of THIS aircraft's battery the cold makes unavailable (0 without a battery in the catalog). */
    function coldFraction(plane) {
        if (plane && !(+plane.battery_kwh > 0)) return 0;
        return winter().capacityLoss;
    }

    /** Fraction of nameplate battery available per leg. 1.0 when the reserve
     *  toggle is off. When on: (max takeoff SoC = 1.0) − (min landing SoC).
     *
     *  Precedence (per user decision): the GLOBAL slider value applies to all
     *  aircraft when the toggle is on, overriding per-aircraft min_landing_soc
     *  values in the catalog. Use this for fleet-wide what-if analysis. The
     *  catalog values stay in the JSON as documentation of published per-
     *  aircraft POH limits but no longer change the math.
     *
     *  EXCEPTION (Notion 'Range inc. reserves' checkbox → range_incl_reserves):
     *  the profile's catalog range is already the USABLE range — the reserves
     *  are flown off in the published figure, so applying the landing-reserve
     *  build-down again would double-count. Those aircraft always get 1.0.
     *
     *  On a winter day the cold share comes off on top, for every aircraft: the reserve itself is untouched. */
    function usableFraction(plane) {
        const mild = _usableMild(plane), cold = coldFraction(plane);
        return cold > 0 ? Math.max(0.05, mild - cold) : mild;
    }
    function _usableMild(plane) {
        if (plane && plane.range_incl_reserves) return 1.0;   // reserves already flown off the published range
        const s = _now().landingReserve;
        if (!s.enabled) return 1.0;
        const ev = evtolReserveFraction(plane, s);
        if (ev != null) return Math.max(0.05, Math.min(1.0, 1.0 - ev));
        return Math.max(0.05, Math.min(1.0, 1.0 - s.minLandingSoc));
    }

    /** Powered-lift (Notion Type eVTOL; the catalog's `type`). The engines already exempt it from the
     *  runway gates and the climb model; the reserve, divert and SID/STAR rules below key on it too. */
    function isPoweredLift(plane) { return /vtol/i.test(String((plane && plane.type) || '')); }

    /** eVTOL energy doctrine (ruled 2026-11-18): EASA's VTOL-capable-aircraft rules (Reg. (EU)
     *  2024/1111, Part-IAM; AMC/GM ED Decision 2025/012/R), applied to VFR and IFR alike because the EU
     *  has no IFR rules for VCA yet. The final reserve is a TIME, not a state of charge: the OEM's
     *  go-around time, at least 5 minutes (the AMC floor), flown here at cruise power — so its share of
     *  the battery is minutes/60 × cruise speed / range. The divert to the nearest landing site comes on
     *  top through the alternate reserve (alternateOf). Returns that fraction, or null for an aircraft
     *  the rule doesn't apply to (CTOL, or no speed/range to convert the time). */
    function evtolReserveFraction(plane, s) {
        if (!isPoweredLift(plane)) return null;
        const speed = +(plane && plane.speed_kmh), range = +(plane && plane.range_km);
        if (!(speed > 0 && range > 0)) return null;
        s = s || _now().landingReserve;
        const min = Math.max(5, Math.min(30, +s.evtolMinutes || 5));
        return (min / 60) * speed / range;
    }

    /** The reserve as people read it: '5 min' for an eVTOL, '20 %' for everything else ('' when off). */
    function reserveLabel(plane) {
        if (plane && plane.range_incl_reserves) return 'in published range';
        const s = _now().landingReserve;
        if (!s.enabled) return '';
        if (evtolReserveFraction(plane, s) != null) return Math.max(5, Math.min(30, +s.evtolMinutes || 5)) + ' min';
        return Math.round(s.minLandingSoc * 100) + ' %';
    }

    /** An airport's divert alternate for THIS aircraft: {km, ident}. CTOL needs a paved runway ≥ 300 m
     *  (alternate_km/_ident); an eVTOL can land at any airport, so it takes the nearest one
     *  (vtol_alternate_km/_ident, pre-baked by prepare_data/prepare_world). Falls back to the CTOL pair
     *  for a record without the eVTOL columns (an older CSV, a manual waypoint). */
    function alternateOf(plane, rec) {
        if (!rec) return { km: 0, ident: '' };
        const num = (v) => (v === '' || v == null || !isFinite(+v)) ? null : +v;
        if (isPoweredLift(plane) && num(rec.vtol_alternate_km) != null) {
            return { km: num(rec.vtol_alternate_km), ident: rec.vtol_alternate_ident || '' };
        }
        return { km: num(rec.alternate_km) != null ? num(rec.alternate_km) : 0, ident: rec.alternate_ident || '' };
    }

    /** Multiplier from aircraft-side kWh to grid kWh. 1.0 when efficiency
     *  is off; 1/eff when on (e.g. delivering 100 kWh through an 88%-efficient
     *  charger pulls 113.6 kWh from the grid). */
    function gridDemandFactor() {
        const s = _now().chargerEfficiency;
        if (!s.enabled) return 1.0;
        return 1.0 / Math.max(0.5, Math.min(1.0, +s.value || 0.88));
    }

    /** Multiplier on great-circle distance for airways routing / ATC route extension
     *  (SID/STAR terminal track miles are the separate sidStarPadding factor).
     *  Cascades into leg distance, energy, flight time, and routing reach. */
    function routingFactor(plane) {
        if (_isVfr(plane)) return 1.0;   // VFR flies near the great-circle — airways padding is an IFR construct
        const s = _now().routingPadding;
        if (!s.enabled) return 1.0;
        return Math.max(1.0, Math.min(1.5, +s.factor || 1.05));
    }

    /** Whether the planner must reserve charge at every stop/destination to
     *  divert to its nearest airport. Boolean toggle — the reserve magnitude is
     *  each airport's own `alternate_km` (read by the planner), so there is no
     *  slider here. Identity (false) by default so saved plans are unchanged. */
    function alternateReserveEnabled(plane) {
        // Energy doctrine (ruled 2026-07-30): the landing reserve (min SoC) is
        // sacred — the aircraft must land AT THE ALTERNATE with it intact, so
        // the divert energy comes out of the AVAILABLE range, regardless of
        // regime: leg_d + alternate_d ≤ available range. Only a published
        // range that already INCLUDES reserves (range_incl_reserves) waives
        // the deduction — its figure contains the diversion energy.
        // Seam: when the catalog grows a per-aircraft reserve-distance column,
        // it slots in beside alternate_km in the planner's reserve term.
        if (plane && plane.range_incl_reserves) return false;
        const s = _now().alternateReserve;
        return !!(s && s.enabled);
    }

    /** Fixed km added to EACH leg to approximate SID/STAR terminal track miles.
     *  0 when off (identity); clamped to the slider's [5,50] when on. Additive,
     *  applied AFTER the routingPadding multiplier:
     *  distKm = rawKm·routingFactor + sidStarPaddingKm. Mirrors routingFactor()'s
     *  "identity when off, clamp to UI range when on" shape. */
    function sidStarPaddingKm(plane) {
        if (_isVfr(plane)) return 0;   // SID/STAR are IFR terminal procedures — VFR joins the pattern directly
        if (isPoweredLift(plane)) return 0;   // an eVTOL flies point-in-space approaches to a FATO, not runway SIDs/STARs (ruled 2026-11-18)
        const s = _now().sidStarPadding;
        if (!s || !s.enabled) return 0;
        return Math.max(5, Math.min(50, +s.km || 10));
    }

    /** NET climb-minus-descent overhead as a fraction of battery (design doc
     *  CLIMB_ENERGY_MODEL.md retired — this function is the record). 0 when
     *  off — the engine then reduces to the linear ePerKm model exactly.
     *  Clamped to the slider's [0, 0.20]. The engine itself gates
     *  powered-lift (type ~ VTOL) and training flights, which never pay the
     *  overhead. */
    function climbOverheadPct() {
        const s = _now().climbModel;
        if (!s || !s.enabled) return 0;
        return Math.max(0, Math.min(0.20, +s.overheadPct || 0.10));
    }

    /** Climb saturation distance as a fraction of catalog range:
     *  d_sat = satFrac × range_km — the sector length at which a leg pays one
     *  full climb; shorter legs ramp pro-rata (they cruise lower). Per-aircraft
     *  by construction: range proxies mass + cruise altitude (memo §3.1).
     *  Clamped to [0.05, 0.30]. */
    function climbSatFrac() {
        const s = _now().climbModel;
        return Math.max(0.05, Math.min(0.30, +((s && s.satFrac) || 0.15)));
    }

    /** Default state-of-charge every aircraft charges to at a terminus, unless a
     *  per-airport target overrides it (LOCAL > GLOBAL). Returns a fraction in
     *  (0,1] when the factor is on, or null when off — null means pure deficit
     *  charging (top up only what the next leg needs), the original behaviour.
     *  Resolvers should use `perAirportTarget(id) ?? chargeTargetDefault()`. */
    function chargeTargetDefault() {
        const s = _now().chargeTarget;
        if (!s || !s.enabled) return null;
        return Math.max(0.1, Math.min(1.0, +s.value || 0.80));
    }

    /** Charging price in €/kWh for the result panel's potential-revenue figure.
     *  A pricing parameter, not a physics flag, so it never feeds the model-flag
     *  badge or `activeFlags`. The €/kWh field in Model settings (C1a) edits this
     *  same value; until then it returns the 0.60 default. */
    function chargeRate() {
        const s = _now().chargeRate;
        const v = +(s && s.value);
        return isFinite(v) && v >= 0 ? v : 0.60;
    }

    /** Charge power (kW) a battery can accept in mild weather: the smaller
     *  of the charger's rated power and the pack's C-rate limit
     *  (`cRate × batteryKwh`). This is the CC-plateau half of the charging-curve
     *  model, so it's gated on the SAME `chargeTaper` toggle. Identity (returns
     *  `powerKw`) when that toggle is off or battery size is unknown. The C-rate
     *  is the global `chargeTaper.cRate` — the catalog no longer carries a
     *  per-aircraft one. */
    function acceptanceKw(powerKw, batteryKwh, maxChargeKw) {
        let p = Math.max(0, +powerKw || 0);
        // Published OEM acceptance cap (Notion max_charge_kw): a hard physical
        // limit on the TOTAL power the aircraft can take — applies regardless of
        // the taper toggle, and caps the combined draw of multi-charger aircraft.
        if (maxChargeKw != null && isFinite(+maxChargeKw) && +maxChargeKw > 0) p = Math.min(p, +maxChargeKw);
        const s = _now().chargeTaper;
        if (!s.enabled) return p;
        const batt = Math.max(0, +batteryKwh || 0);
        if (!batt) return p;
        const cr = Math.max(0.1, Math.min(10, +s.cRate || 5.0));
        return Math.min(p, cr * batt);
    }
    /** The power a charge runs on: acceptanceKw, lowered on a winter day so the same charge takes `chargeSlower`
     *  longer. The ONE place the cold touches charging: time, power curve, peak and energy all derive from this power.
     *  Apply it once per charge; a cap per charger inside a multi-charger sum is acceptanceKw. */
    function effectiveChargePower(powerKw, batteryKwh, maxChargeKw) {
        return acceptanceKw(powerKw, batteryKwh, maxChargeKw) / (1 + winter().chargeSlower);
    }

    // A charge's place on the taper curve, shared by chargeTimeMin and chargePowerAt so the two
    // can't drift. Above `thr` SoC the accepted power decays EXPONENTIALLY to floor·peak at 100%:
    // P(SoC) = p · floor^((SoC−thr)/(1−thr)) — a CV-phase current taper. The charge sits at its
    // true SoC range when known (R7), else the legacy top slice (ends at 100%).
    function _taperBand(e, batteryKwh, startSocFrac) {
        const s = _now().chargeTaper;
        const thr   = Math.max(0.5, Math.min(0.95, +s.threshold || 0.75));
        const floor = Math.max(0.05, Math.min(0.95, +s.taperPower || 0.30));
        const batt  = Math.max(1e-9, +batteryKwh);
        const start = (startSocFrac != null && isFinite(+startSocFrac))
            ? Math.max(0, Math.min(1, +startSocFrac))
            : Math.max(0, 1 - e / batt);
        return { thr, b: -Math.log(floor), batt, start, end: Math.min(1, start + e / batt) };   // b: decay constant (> 0)
    }

    /** Minutes to deliver `energyKwh` from a charger rated `powerKw`, against a battery
     *  of size `batteryKwh`, starting at `startSocFrac` (0..1). Linear when the taper toggle
     *  is off. When on: full power up to `threshold` SoC, then an EXPONENTIAL roll-off to
     *  `taperPower × powerKw` at 100% (a realistic CV-phase taper); time is the closed-form
     *  integral of dE/P(SoC) over the charge's actual [start, end] band.
     *  [R7] Pass `startSocFrac` so a charge that ends BELOW the knee pays no taper. When it's
     *  omitted, fall back to the legacy "top slice" assumption (charge ends at 100%,
     *  start = 1 − e/batt) — pre-R7 callers stay byte-identical until they opt in. */
    function chargeTimeMin(energyKwh, powerKw, batteryKwh, startSocFrac) {
        const e = Math.max(0, +energyKwh || 0);
        const p = Math.max(1e-9, +powerKw || 0);
        if (e === 0) return 0;
        const s = _now().chargeTaper;
        if (!s.enabled || !batteryKwh) return 60 * e / p;
        const { thr, b, batt, start, end } = _taperBand(e, batteryKwh, startSocFrac);
        let hours = 0;
        const flatEnd = Math.min(end, thr);          // below the knee → full power
        if (flatEnd > start) hours += batt * (flatEnd - start) / p;
        if (end > thr) {                             // above the knee → exponential roll-off (closed form)
            const u0 = Math.max(0, (start - thr) / (1 - thr));
            const u1 = (end - thr) / (1 - thr);
            hours += batt * (1 - thr) / (p * b) * (Math.exp(u1 * b) - Math.exp(u0 * b));
        }
        return 60 * hours;
    }

    /** Power (kW) a battery of `batteryKwh` accepts at `socFrac` (0..1) from `powerKw`: the same CC-CV curve
     *  chargeTimeMin integrates, by state of charge instead of time (full power to the knee, then the exponential
     *  roll-off). Flat when the taper is off. The smart-charging allocation steps it as the battery fills. */
    function acceptKw(socFrac, powerKw, batteryKwh) {
        const p = Math.max(0, +powerKw || 0), s = _now().chargeTaper;
        if (!s.enabled || !batteryKwh || !p) return p;
        const { thr, b } = _taperBand(0, batteryKwh, 0), soc = Math.max(0, Math.min(1, +socFrac || 0));
        return soc <= thr ? p : p * Math.exp(-b * (soc - thr) / (1 - thr));
    }

    /** Power (kW) `tMin` minutes into the charge chargeTimeMin times: the same curve in time, so it
     *  ends exactly when chargeTimeMin says. Full power up to the knee; above it P = p·floor^u, which
     *  in time is P(τ) = p / (e^(b·u0) + b·k·τ), k = p / (batt·(1 − thr)) per hour. Flat when the
     *  taper is off. Callers keep 0 ≤ tMin < duration. */
    function chargePowerAt(tMin, energyKwh, powerKw, batteryKwh, startSocFrac) {
        const p = Math.max(0, +powerKw || 0), e = Math.max(0, +energyKwh || 0);
        if (!_now().chargeTaper.enabled || !batteryKwh || !p || !e) return p;
        const { thr, b, batt, start, end } = _taperBand(e, batteryKwh, startSocFrac);
        const h = Math.max(0, +tMin || 0) / 60, hFull = start < thr ? batt * (Math.min(end, thr) - start) / p : 0;
        if (end <= thr || h < hFull) return p;
        return p / (Math.exp(b * Math.max(0, (start - thr) / (1 - thr))) + b * p / (batt * (1 - thr)) * (h - hFull));
    }

    // ---- the forecast (weather.js): wind.mode 'live' puts a field in force in place of the one typed wind. Its key, the
    // hour and the height sit in wind; the field itself has its own storage. Not loaded (yet) = still air.
    const _live = (w) => !!(w && w.enabled && w.mode === 'live');
    const _field = (w) => (window.CNSWeather ? CNSWeather.get(w.key) : null);
    /** The forecast the figures run on: { valid, run, source, altFt (null: by aircraft), frozen (saved with a link) }.
     *  null when the wind is off or by hand, and when no forecast is loaded: then the plan is in still air. */
    function forecast() {
        const w = _now().wind, f = _live(w) ? _field(w) : null;
        return f && { valid: f.valid, run: f.run, source: f.source, altFt: _ownFt(w), frozen: !!w.frozen };
    }
    const _ownFt = (w) => (+w.altFt > 0 ? _in(w.altFt, 100, 40000, null) : null);
    /** The height an aircraft cruises at, in m above the GROUND: the plan's own height, else the catalog's cruise_alt_m,
     *  else by kind: an eVTOL 450, VFR 900, IFR 3,000, with more than 19 seats 6,000. Only the forecast asks. */
    function cruiseAltM(plane) {
        const own = _ownFt(_now().wind), p = plane || {}; if (own) return own * 0.3048;
        if (+p.cruise_alt_m > 0) return Math.min(12000, +p.cruise_alt_m);
        return isPoweredLift(p) ? 450 : _isVfr(p) ? 900 : +p.seats > 19 ? 6000 : 3000;
    }

    /** The wind triangle for one leg: the aircraft holds its catalog cruise speed THROUGH THE AIR (true airspeed),
     *  the air moves over the ground. Headwind = V·cos(wind − course), crosswind = V·sin(…); the heading correction
     *  WCA = asin(crosswind / TAS) and the ground speed GS = TAS·cos(WCA) − headwind. `factor` = TAS / GS is the air
     *  distance flown per ground km: time and energy scale with it. Identity when the wind is off. `ok` false: the
     *  crosswind is at least the airspeed or the ground speed is (near) zero, so the leg can't be flown.
     *  `where` = { from, to, altM } ({lat, lon}, height above the ground): a forecast blows differently everywhere, so it
     *  is flown piece by piece along that leg (CNSWeather.leg). The typed wind doesn't need it; without it a forecast
     *  says nothing. */
    function windLeg(courseDeg, tasKmh, where) {
        const w = _now().wind, tas = +tasKmh || 0, f = _live(w) && where && tas > 0 ? _field(w) : null;
        if (f) return CNSWeather.leg(f, where.from, where.to, where.altM, tas);
        if (!w || !w.enabled || _live(w) || !(tas > 0) || !(+w.kt > 0)) return { factor: 1, gsKmh: tas, headKt: 0, wcaDeg: 0, ok: true };
        const V = +w.kt * 1.852, th = ((+w.fromDeg || 0) - (+courseDeg || 0)) * Math.PI / 180;
        const head = V * Math.cos(th), cross = V * Math.sin(th);
        if (Math.abs(cross) >= tas) return { factor: 10, gsKmh: 0, headKt: head / 1.852, wcaDeg: 90, ok: false };
        const wca = Math.asin(cross / tas), gs = tas * Math.cos(wca) - head;
        if (!(gs > tas / 10)) return { factor: 10, gsKmh: Math.max(0, gs), headKt: head / 1.852, wcaDeg: wca * 180 / Math.PI, ok: false };
        return { factor: tas / gs, gsKmh: gs, headKt: head / 1.852, wcaDeg: wca * 180 / Math.PI, ok: true };
    }
    const _worst = (tas, V) => (V < tas * 0.9 ? tas / (tas - V) : 10);
    /** The worst air-km per ground-km in any direction (a straight headwind): for reserves whose direction isn't modelled.
     *  In a forecast: the wind at `at` ({lat, lon}), without it the strongest in the area. */
    function windWorstFactor(tasKmh, plane, at) {
        const w = _now().wind, tas = +tasKmh || 0;
        if (_live(w)) {
            const f = tas > 0 ? _field(w) : null; if (!f) return 1;
            const here = at ? CNSWeather.at(f, at.lat, at.lon, cruiseAltM(plane)) : null;
            return _worst(tas, at ? (here ? here.kt * 1.852 : 0) : CNSWeather.strongestKmh(f, cruiseAltM(plane)));
        }
        if (!w || !w.enabled || !(tas > 0) || !(+w.kt > 0)) return 1;
        return _worst(tas, +w.kt * 1.852);
    }
    /** The best air-km per ground-km anywhere (a straight tailwind; 1 in still air): no leg can do better, so the route
     *  search may leave out what lies beyond it. In a forecast: the strongest wind in the whole area. */
    function windBestFactor(tasKmh, plane) {
        const w = _now().wind, tas = +tasKmh || 0;
        if (!w || !w.enabled) return 1;
        if (!_live(w)) return Math.min(1, windLeg(((+w.fromDeg || 0) + 180) % 360, tas).factor || 1);
        const f = tas > 0 ? _field(w) : null; return f ? tas / (tas + CNSWeather.strongestKmh(f, cruiseAltM(plane))) : 1;
    }

    /** Convenience: state-of-the-world flags for UI badges / explanations. */
    function activeFlags() {
        const s = _now();
        return {
            landingReserve:    !!s.landingReserve.enabled,
            chargerEfficiency: !!s.chargerEfficiency.enabled,
            chargeTaper:       !!s.chargeTaper.enabled,
            routingPadding:    !!s.routingPadding.enabled,
            sidStarPadding:    !!(s.sidStarPadding && s.sidStarPadding.enabled),
            chargeTarget:      !!(s.chargeTarget && s.chargeTarget.enabled),
            alternateReserve:  !!(s.alternateReserve && s.alternateReserve.enabled),
            climbModel:        !!(s.climbModel && s.climbModel.enabled),
            wind:              !!(s.wind && s.wind.enabled),
            practiceMargin:    !!s.practiceMargin.enabled,
            winter:            !!s.winter.enabled,
            anyOn: !!(s.landingReserve.enabled || s.chargerEfficiency.enabled ||
                      s.chargeTaper.enabled || s.routingPadding.enabled ||
                      (s.sidStarPadding && s.sidStarPadding.enabled) ||
                      (s.chargeTarget && s.chargeTarget.enabled) ||
                      (s.alternateReserve && s.alternateReserve.enabled) ||
                      (s.climbModel && s.climbModel.enabled) ||
                      (s.wind && s.wind.enabled) ||
                      s.practiceMargin.enabled || s.winter.enabled),
        };
    }

    return {
        DEFAULTS, KEY,
        loadAll, hold, save, reset, subscribe,
        OPERATING_DAYS_PER_YEAR, OPERATING_DAYS_PER_MONTH, usableFraction, gridDemandFactor, routingFactor, sidStarPaddingKm, chargeTimeMin, chargePowerAt, acceptKw, windLeg, windWorstFactor, windBestFactor, cruiseAltM, forecast,
        effectiveChargePower, chargeTargetDefault, chargeRate, activeFlags,
        alternateReserveEnabled, climbOverheadPct, climbSatFrac,
        isPoweredLift, evtolReserveFraction, reserveLabel, alternateOf,
        practiceMargin, winter, coldFraction, acceptanceKw, whatIf, stamp,
    };
})();
