/* CNS v2 — ui/plan.js: the Plan rail (form → simulate → result). Numbers come from CNSFlight. */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, $$ = UI.$$, esc = UI.esc, fmt = UI.fmt;
  const tripLabel = { 'one-way': 'One-way', retour: 'Return', circular: 'Circular', training: 'Training', waypoints: 'Waypoints' };
  const tripHint = { 'one-way': 'A to B · charge to full at the destination', retour: 'A to B and back · charge at both ends', circular: 'A → stops → A · needs at least one stop', waypoints: 'A → points → A · click the map to add turning points', training: 'Circuits at the departure airport' };
  const usableKm = p => { if (UI.planner) { const a = UI.planner.availRangeShownKm(p); if (a != null) return Math.round(a); } const f = (window.CNSSettings && CNSSettings.usableFraction) ? CNSSettings.usableFraction(p) : 0.7; return (window.CNSFlight && CNSFlight.maxFlownLegKm) ? Math.round(CNSFlight.maxFlownLegKm(p)) : Math.round(p.range_km * f); };
  const TYPE_TAG = { small_airport: 'S', medium_airport: 'M', large_airport: 'L' };
  const BIAS = [['medium-large-small', 'Medium → Large → Small'], ['large-medium-small', 'Large → Medium → Small'], ['small-medium-large', 'Small → Medium → Large'], ['none', 'No preference']];
  const HARD_FAIL = 'No route within range. This aircraft can\'t bridge a leg to the destination at the current reserves. Use a longer-range aircraft, or lower the landing reserve, SID/STAR or alternate reserve.';
  // Every planning aid shows the SAME number the result table prints: routed + SID/STAR (UI.dispKm,
  // the classic's _dispKm, index.html:4596-4601) — a raw great-circle here contradicts the result.
  const dispKm = (a, b) => UI.dispKm(a, b);
  const directKm = () => { const c = UI.chain(); let d = 0; for (let i = 0; i < c.length - 1; i++) d += dispKm(c[i], c[i + 1]); return d; };
  const kwLabel = c => c.power_kw >= 1000 ? (c.power_kw / 1000) + ' MW' : c.power_kw + ' kW';
  // No photo → a glyph in the thumbnail's place (the classic's .charger-glyph, index.html:6506-6512).
  // Inline-styled: desktop.css sizes .chg img / .pick img, and this stands in for them.
  const glyph = (ch, w, h) => `<i style="width:${w}px;height:${h}px;display:inline-flex;align-items:center;justify-content:center;border-radius:2px;background:#dfe0e8;flex:none;font-style:normal;font-size:15px">${ch}</i>`;
  const BOLT = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3 6 13.5h5.5L10.5 21 18 10.5h-5.5z"/></svg>';   // a charger on site has no photo
  // Catalog values are printed VERBATIM (the classic escHtml's them): CTOL / STOL / eVTOL are cased
  // identifiers, only genuinely lower-case values (electric, hybrid, in development) take a capital.
  const cap1 = s => { s = String(s || ''); return /[A-Z]/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1); };
  const REGIMES = ['VFR', 'IFR+reserves'];               // canonical emitted values (index.html:3677)
  const regShort = r => r === 'IFR+reserves' ? 'IFR' : r;
  const hasBatt = p => !!(p && +p.battery_kwh > 0);      // a non-charging hybrid has no battery at all
  const reachKm = p => usableKm(p);
  const marginNow = () => CNSSettings.practiceMargin(), pct = v => Math.round(v * 100);
  const routeFactor = p => (window.CNSSettings && CNSSettings.routingFactor) ? (CNSSettings.routingFactor(p) || 1) : 1;
  function selectPlane(id) { UI.onsite.newPlane(id); S.planeId = id; S.picking = false; S.availOverride = null; const dc = UI.plane().default_charger_id; if (dc && UI.CHARGERS.find(c => c.id === dc)) S.chargerId = dc; onFormChange(false); }
  function prefsOf(p) { return { label: String(p.profile_label || ''), regime: String(p.regime || ''), propulsion: String(p.propulsion || '') }; }
  // Option 3 · Instrument (static/proto/aircraft-options.html): full-bleed stage with prev/next,
  // status + regime band, name, profile/propulsion knobs, 3×2 spec grid, reach bar, override.
  function aircraftHtml(p, reach, fits, pickHtml) {
    const AC = UI.aircraft, F = S.acFilters; const vis = AC.visible(F); const g = AC.groupOf(p.id); const idx = vis.findIndex(x => g && x.key === g.key);
    const climb = (window.CNSFlight && CNSFlight.climbParams) ? CNSFlight.climbParams(p) : { applies: false };
    // With the climb model on, the engine burns the CRUISE rate per km plus the climb overhead per leg
    // (flight-model.js climbParams), so that is the rate to print next to '+N kWh climb' (classic index.html:3925).
    const usage = climb.applies ? climb.cruisePerKm * 100 : (p.battery_kwh && p.range_km) ? p.battery_kwh / p.range_km * 100 : 0;
    const st = String(p.status || ''), stCls = st.toLowerCase().replace(/[^a-z0-9]+/g, '-'), cert = p.certification_year ? ' · cert. ' + esc(p.certification_year) : '';
    const hasR = r => !!g && g.entries.some(e => String(e.regime || '') === r);
    const labels = g ? [...new Set(g.entries.map(e => String(e.profile_label || '')).filter(Boolean))] : []; const modes = g ? [...new Set(g.entries.map(e => String(e.propulsion || '')).filter(Boolean))] : [];
    const dims = AC.dims(); const active = dims.map(d => F[d.key]).filter(Boolean);
    const summary = active.length ? active.map(v => esc(cap1(v))).join(' · ') : 'All aircraft';
    const pop = S.acFilterOpen ? `<div class="ac-pop">${dims.map(d => `<div class="k">${d.key}</div><div class="chips">${d.values.map(v => { const on = F[d.key] === v; const ok = on || AC.groups().some(gg => AC.matches(gg, Object.assign({}, F, { [d.key]: v }))); return `<button class="chip ${on ? 'on' : ''} ${ok ? '' : 'dis'}" data-act="acFilter" data-dim="${d.key}" data-val="${esc(v)}" ${ok ? '' : 'disabled'}>${esc(cap1(v))}</button>`; }).join('')}</div>`).join('')}${dims.length ? '' : '<div class="hint">The catalog has nothing to filter on yet: every aircraft is the same type and propulsion.</div>'}</div>` : '';
    const img = UI.planeImg(p);
    // Regime knob: the canonical catalog values, labelled short (VFR / IFR) with the classic's
    // titles; a regime the airframe has no profile row for is greyed, never silently "off".
    const rgHtml = REGIMES.map(r => { const exists = hasR(r), on = String(p.regime || '') === r;
      const title = exists ? (r === 'IFR+reserves' ? 'Range incl. IFR reserves' : 'VFR range') : `No ${regShort(r)} profile for this aircraft in the catalog`;
      return `<button data-act="acRegime" data-v="${esc(r)}" class="${on ? 'on' : ''}" aria-pressed="${on}" title="${esc(title)}" ${exists ? '' : 'disabled'}>${esc(regShort(r))}</button>`; }).join('');
    const specLine = [p.seats != null ? p.seats + ' seats' : '', hasBatt(p) ? fmt.ekwh(p.battery_kwh) : 'no charge', p.range_km ? fmt.r(fmt.km(p.range_km)) + ' ' + fmt.ukm() : '', p.speed_kmh ? p.speed_kmh + ' km/h' : ''].filter(Boolean).join(' · ');
    const reachMeta = [`Reach ${fmt.r(fmt.km(reach))} of ${fmt.r(fmt.km(p.range_km || 0))} ${fmt.ukm()}`, usage ? Math.round(usage) + ' kWh/100 km' : '', climb.applies ? '+' + Math.round(climb.eMaxKwh) + ' kWh climb' : '', marginNow().on ? '+' + pct(marginNow().pct) + '&nbsp;% margin' : '', CNSSettings.coldFraction(p) ? 'cold&nbsp;' + pct(CNSSettings.coldFraction(p)) + '&nbsp;%' : '', S.availOverride != null ? '<b>override</b>' : ''].filter(Boolean).join(' · ');
    return `<div class="sec acsec"><div class="lbl"><span class="cap">Aircraft</span><span class="ac-tools"><button class="fbtn" data-act="acFilters">${summary} <span class="ch">▾</span></button><button class="lnk" data-act="pick">${S.picking ? 'Close' : 'Change'}</button>${pop}</span></div>
      ${pickHtml}
      ${UI.PROTO ? `<div class="acrow">${img ? `<img class="thumb" src="${esc(img)}" alt="">` : glyph('✈', 64, 42)}<div class="acrow-t"><div class="name">${esc(p.oem || '')} ${esc(UI.planeShort(p.name).replace(new RegExp('^' + (p.oem || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'i'), ''))}</div><div class="meta num">${specLine}</div><div class="meta"><i class="dot s-${stCls}"></i>${esc(cap1(st) || 'Status unknown')}${cert}${p.max_charge_kw ? ' · accepts ' + p.max_charge_kw + ' kW' : ''}</div></div><span class="seg ac-rg">${rgHtml}</span></div>
        <div class="row" style="justify-content:flex-end;margin-top:4px"><button class="lnk" data-act="acEdit">${S.availOverride != null ? 'Reset override' : 'Edit for this flight'}</button></div>` : `      <div class="ac-stage ov"${img ? ` style="background-image:url('${esc(img)}')"` : ''}><button class="ac-arrow l" data-act="acPrev" title="Previous aircraft" ${vis.length > 1 ? '' : 'disabled'}>‹</button><button class="ac-arrow r" data-act="acNext" title="Next aircraft" ${vis.length > 1 ? '' : 'disabled'}>›</button>
        <span class="ac-st"><i class="dot s-${stCls}"></i>${esc(cap1(st) || 'Status unknown')}${cert}</span><span class="seg ac-rg">${rgHtml}</span>
        <div class="ac-ov"><div class="nm"><span class="mk">${esc(p.oem || '')}</span> ${esc(UI.planeShort(p.name).replace(new RegExp('^' + (p.oem || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'i'), ''))}</div>
          <div class="sp num">${specLine}</div></div></div>
        <div class="row" style="justify-content:space-between;margin-top:8px"><span class="meta num">${vis.length && idx >= 0 ? (idx + 1) + ' of ' + vis.length : ''}${p.max_charge_kw ? ' · accepts ' + p.max_charge_kw + ' kW' : ''}</span><button class="lnk" data-act="acEdit">${S.availOverride != null ? 'Reset override' : 'Edit for this flight'}</button></div>`}

      ${labels.length > 1 || modes.length > 1 ? `<div class="chips" style="margin-top:8px">${labels.length > 1 ? `<span class="seg">${labels.map(l => `<button data-act="acLabel" data-v="${esc(l)}" class="${String(p.profile_label || '') === l ? 'on' : ''}">${esc(l)}</button>`).join('')}</span>` : ''}${modes.length > 1 ? `<span class="seg">${modes.map(m => `<button data-act="acMode" data-v="${esc(m)}" class="${String(p.propulsion || '') === m ? 'on' : ''}">${esc(cap1(m))}</button>`).join('')}</span>` : ''}</div>` : ''}
      ${S.availOverride != null ? `<div class="row" style="margin-top:8px"><span class="hint" style="margin:0">Available range for this flight</span><input type="number" min="1" class="num" data-act="acOverride" value="${Math.round(S.availOverride * routeFactor(p))}" style="width:80px;height:26px;border:1px solid var(--line-2);border-radius:var(--r);padding:0 6px;margin-left:auto;background:var(--surface)"><span class="hint" style="margin:0">km</span></div>` : ''}
      ${hasBatt(p) ? `<div class="bar"><i class="${fits ? '' : 'over'}" style="width:${Math.min(100, Math.round(reach / (p.range_km || 1) * 100))}%"></i></div>` : ''}
      <div class="meta num">${reachMeta}</div></div>`;
  }
  const cName = c => c.name.replace(/\s*\d+(\.\d+)?\s*(k|M)W$/, '');

  function acHtml(list) { return list.map(a => `<button data-id="${esc(a.ident)}"><span class="id">${esc(a.ident)}</span><span class="nm">${esc(a.name)}<small>${esc([a.municipality, a.iso_country].filter(Boolean).join(' · '))}</small></span><span class="ty">${esc((a.type || '').split('_')[0])}</span></button>`).join(''); }
  // ---- airport fields: the classic's setupAutocomplete (index.html:4076-4105) ----------------
  // Typed-but-unpicked text is remembered per field (S.acText) so a re-render keeps it, the airport
  // behind it is dropped, and the field carries .ac-unset — exactly what the classic shows.
  S.acText = {};
  const slotOf = key => key === 'origin' ? S.origin : key === 'dest' ? S.dest : S.stops[+key.slice(4)];
  const setSlot = (key, ap) => { if (key === 'origin') S.origin = ap; else if (key === 'dest') S.dest = ap; else S.stops[+key.slice(4)] = ap; };
  const acValue = key => { const t = S.acText[key]; if (t != null) return t; const s = slotOf(key); return s ? s.name : ''; };
  const acUnset = key => { const t = S.acText[key]; const s = slotOf(key); return t != null && t.trim() !== '' && (!s || s.name !== t); };
  function syncUnset(input) { input.classList.toggle('ac-unset', acUnset(input.dataset.ac)); }
  // ONE delegated outside-click closer for every field, ever (bindAc used to add one per input per
  // rail render and never remove it).
  document.addEventListener('mousedown', e => { if (e.target.closest('.ac') || e.target.closest('[data-ac]')) return; $$('#railBody .ac.open').forEach(b => b.classList.remove('open')); });
  function bindAc(input, box, onPick) {
    const key = input.dataset.ac; let hl = -1; const prev = slotOf(key);   // the chosen airport at render time — Escape puts it back
    const rows = () => $$('button', box);
    const mark = () => rows().forEach((b, i) => { b.classList.toggle('hl', i === hl); b.classList.toggle('active', i === hl); });   // .hl is the painted state in desktop.css, .active the classic's name
    const close = () => { box.classList.remove('open'); hl = -1; };
    const pick = b => { if (!b) return; close(); delete S.acText[key]; onPick(UI.byId()[b.dataset.id]); };
    input.addEventListener('input', () => {
      S.acText[key] = input.value;
      if (slotOf(key)) setSlot(key, null);          // classic 4085: the chosen airport is gone the moment the text stops naming it
      syncUnset(input);
      const l = UI.search(input.value); box.innerHTML = acHtml(l); hl = -1; box.classList.toggle('open', l.length > 0);
    });
    input.addEventListener('focus', () => { if (box.innerHTML) box.classList.add('open'); });
    input.addEventListener('keydown', e => {
      const n = rows().length;
      // Escape abandons the edit: the field goes back to the airport it named, so the route the
      // operator can still see on the map is the route the state holds.
      if (e.key === 'Escape') { if (S.acText[key] != null) { delete S.acText[key]; setSlot(key, prev); input.value = prev ? prev.name : ''; syncUnset(input); } close(); return; }
      if (!box.classList.contains('open') || !n) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); hl = Math.min(hl + 1, n - 1); mark(); rows()[hl].scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); hl = Math.max(hl - 1, 0); mark(); rows()[hl].scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); pick(rows()[hl >= 0 ? hl : 0]); }
    });
    box.addEventListener('mousedown', e => { const b = e.target.closest('button'); if (!b) return; e.preventDefault(); pick(b); });
    // Keyboard blur (Tab) must close the list too; 150 ms is long enough for a mousedown pick.
    input.addEventListener('blur', () => setTimeout(() => { box.classList.remove('open'); if (document.body.contains(input)) syncUnset(input); }, 150));
  }
  /** Put the caret back after a pick: the rail re-render replaces the very element that had focus. */
  function refocusAc(key) { setTimeout(() => { const el = $('[data-ac=' + key + ']'); if (!el) return; el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) {} }, 0); }

  function renderForm() {
    const p = UI.plane(), ch = UI.charger(); const c = UI.chain(); const d = directKm(); const reach = reachKm(p); const P = S.planned; const fits = !P.legIssues.length && !P.error;
    const grip = k => `<span class="grip" data-grip="${k}" title="Drag to reorder"><svg class="ic" style="width:12px;height:12px"><use href="#i-grip"/></svg></span>`;
    const stopsHtml = S.stops.map((s, i) => `<div class="fld wp dr" draggable="true" data-slot="stop${i}" data-stop="${i}">${grip('stop' + i)}<input placeholder="Add a charging stop…" class="${acUnset('stop' + i) ? 'ac-unset' : ''}" value="${esc(acValue('stop' + i))}" data-ac="stop${i}"><button class="x" data-act="rmStop" data-i="${i}" title="Remove stop"><svg class="ic"><use href="#i-x"/></svg></button><span class="icao">${esc(s ? s.ident : '')}</span><div class="ac" id="ac-stop${i}"></div></div>`).join('');
    /** The charger cards: `first` (those on site), then the catalogue: the picked one with its two neighbours, or all.
        For one airport (`ident`) or, without, for every airport where no charger is known. */
    const cards = (first, on, ident) => { const mid = UI.CHARGERS.find(x => x.id === on) || ch;
      const list = S.allChargers ? UI.CHARGERS.slice().sort((a, b) => b.power_kw - a.power_kw) : [mid, ...UI.CHARGERS.filter(x => x.id !== mid.id).sort((a, b) => Math.abs(a.power_kw - mid.power_kw) - Math.abs(b.power_kw - mid.power_kw)).slice(0, 2)].sort((a, b) => b.power_kw - a.power_kw);
      const top = [...first, ...list].find(x => x.id === on) || mid;
      return [...first, ...list].map(x => { const im = x.image_url || (x.image ? '/pics/' + String(x.image).split('/').map(encodeURIComponent).join('/') : '');
        return `<button class="chg ${x.id === on ? 'on' : ''}" data-act="charger" data-id="${esc(x.id)}"${ident ? ` data-ap="${esc(ident)}"` : ''}>${im ? `<img src="${esc(im)}" alt="">` : glyph(x.site ? BOLT : '⚡', 48, 32)}<span class="n">${esc(cName(x))}</span><span class="kw num">${kwLabel(x)}</span></button>`; }).join('')
        + (p.max_charge_kw && top.power_kw > p.max_charge_kw ? `<div class="hint num">Charging is capped at ${p.max_charge_kw} kW, the aircraft's maximum.</div>` : ''); };
    const chargerTools = `<button class="lnk" data-act="ccOpen">Custom</button><button class="lnk" data-act="allChargers">${S.allChargers ? 'Fewer' : 'All chargers'}</button>`;
    // Photo precedence + no photo = no <img> (a bare /pics/ is a 404 per row per render); ranges
    // follow the unit toggle like the card does; a battery-less hybrid reads 'no charge'.
    // The hangar (picker concept A + B's reach bar): photo cards, a spec band, the reach against this route's
    // distance and how each aircraft would fly it, from the planner's own chain-build. Each bar is scaled to the
    // route: the tick (the route) sits at 2/3, so a full bar is 1.5x the route or more; without a route the bar
    // is the reach against the aircraft's own published range, as on the aircraft card.
    // One card per airframe (its default profile, or the selected one); the profile knobs live on the aircraft card.
    const pickHtml = S.picking ? (() => { const PL = UI.planner, reachOf = x => (PL && PL.availRangeShownKm(x)) || 0;
      const list = UI.aircraft.visible(S.acFilters).map(g => g.entries.find(e => e.id === S.planeId) || g.entries[0]);
      const TICK = 200 / 3, route = c.length >= 2 && d > 0;
      const pct = (x, r) => Math.min(100, route ? r / d * TICK : r / (x.range_km || r || 1) * 100);
      return `<div class="hangar">${list.map(x => { const im = UI.planeImg(x), fit = PL && PL.fitFor ? PL.fitFor(x) : null, rch = reachOf(x);
        const verdict = !fit ? '' : fit.none ? '<span class="v no">No route</span>' : `<span class="v ok">${fit.stops ? fmt.pl(fit.stops, fit.stops + ' stop', fit.stops + ' stops') : 'Direct'}</span>`;
        const st = String(x.status || ''), stCls = st.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        return `<button data-act="plane" data-id="${x.id}" class="${x.id === S.planeId ? 'on' : ''}"><span class="img">${im ? `<img src="${esc(im)}" alt="" loading="lazy">` : glyph('✈', 180, 96)}${st ? `<span class="st ${stCls}">${esc(st.charAt(0).toUpperCase() + st.slice(1))}</span>` : ''}<span class="rg">${esc(regShort(x.regime || ''))}</span></span>
          <span class="b"><span class="n">${esc(x.name)}</span><span class="m">${esc(x.oem || '')}</span>
          <span class="spec num"><span><i>Seats</i>${x.seats ?? '–'}</span><span><i>Battery</i>${hasBatt(x) ? fmt.r(x.battery_kwh) + ' kWh' : '–'}</span><span><i>Reach</i>${fmt.r(fmt.km(rch))} ${fmt.ukm()}</span></span>
          <span class="bar" title="${route ? `Reach ${fmt.r(fmt.km(rch))} ${fmt.ukm()} against this route's ${fmt.dist(d)}` : `Reach ${fmt.r(fmt.km(rch))} of ${fmt.r(fmt.km(x.range_km || 0))} ${fmt.ukm()} published`}"><i style="width:${pct(x, rch).toFixed(1)}%"></i>${route ? `<b style="left:${TICK.toFixed(1)}%"></b>` : ''}</span>${verdict}</span></button>`; }).join('')}</div>`; })() : '';
    $('#railBody').innerHTML = `
    ${UI.PROTO ? '' : `<div class="ph"><h3>Create a route</h3><div class="tools"><span class="hint" style="margin:0">${esc(regShort(p.regime || ''))}${p.range_incl_reserves ? ' · range incl. reserves' : ''}</span></div></div>`}
    ${aircraftHtml(p, reach, fits, pickHtml)}
    <div class="sec"><div class="lbl"><span class="cap">Route</span>${S.trip === 'waypoints' ? '' : '<button class="lnk" data-act="addStop">+ Add stop</button>'}</div>
      <div class="fld dr${badSlot('origin')}" draggable="true" data-slot="origin">${grip('origin')}<input placeholder="Departure airport" class="${acUnset('origin') ? 'ac-unset' : ''}" value="${esc(acValue('origin'))}" data-ac="origin"><span class="icao">${esc(S.origin ? S.origin.ident : '')}</span><div class="ac" id="ac-origin"></div></div>
      ${S.trip === 'waypoints' ? (UI.waypoints ? UI.waypoints.formHtml() : '') : `${stopsHtml}
      ${S.trip === 'training' ? '' : `<div class="fld dr${badSlot('dest')}" draggable="true" data-slot="dest">${grip('dest')}<input placeholder="Destination airport" class="${acUnset('dest') ? 'ac-unset' : ''}" value="${esc(acValue('dest'))}" data-ac="dest"><span class="icao">${esc(S.dest ? S.dest.ident : '')}</span><div class="ac" id="ac-dest"></div></div>`}
      ${c.length >= 2 ? routeBlock(c, d, fits) : ''}`}
      ${UI.weather.formHtml()}${UI.onsite.liveHtml(c.filter(a => !UI.onsite.charging().some(x => x.ident === a.ident)))}</div>
    <div class="sec"><div class="cap" style="margin-bottom:8px">Trip type</div><div class="seg sm" data-seg="trip">${Object.keys(tripLabel).map(k => `<button data-v="${k}" class="${S.trip === k ? 'on' : ''}">${tripLabel[k]}</button>`).join('')}</div><div class="hint">${tripHint[S.trip]}</div></div>
    <div class="sec"><div class="cap" style="margin-bottom:8px">Frequency</div><div class="freq"><input type="number" min="1" max="2000" value="${S.freq}" data-act="freq" class="num"><span class="t">${fmt.pl(S.freq, 'flight')} /</span><div class="seg sm" data-seg="per"><button data-v="day" class="${S.per === 'day' ? 'on' : ''}">day</button><button data-v="week" class="${S.per === 'week' ? 'on' : ''}">week</button></div></div>${fleetChoice()}</div>
    ${UI.onsite.formHtml(cards, chargerTools)}
    `;
    // The reason Simulate cannot run sits ON the button, and any refusal sits right above it: both stay
    // in view however far the rail is scrolled (an error at the end of the form read as a dead button).
    const need = missingReason(), showErr = S.err && !(need && (S.errSlots || []).length);   // marked fields + the button already say it
    $('#railFoot').innerHTML = `${showErr ? `<div class="foot-err" role="alert">${esc(S.err)}</div>` : ''}<div class="btns"><button class="btn p ${S.busy ? 'busy' : ''}" data-act="simulate"${need ? ` disabled title="${esc(need)}"` : ''}>${S.busy ? 'Simulating…' : need ? esc(need) : 'Simulate'}</button><button class="btn i" id="planReset" data-act="reset" title="Clear route" aria-label="Clear route"><svg class="ic"><use href="#i-reset"/></svg></button></div>`;
    $$('[data-ac]').forEach(inp => { const key = inp.dataset.ac; bindAc(inp, $('#ac-' + key), a => { setSlot(key, a); onFormChange(false); refocusAc(key); }); });
  }
  function routeBlock(c, d, fits) {
    const P = S.planned, PL = UI.planner; const remedy = P.error ? PL.noRouteRemedy() : null;
    const autoIdents = new Set([...P.stops, ...P.closing].filter(s => s && !S.stops.some(m => m && m.ident === s.ident)).map(s => s.ident));
    const title = P.error ? 'No route' : P.stops.length || P.closing.length ? (P.source === 'user' ? 'Edited route' : 'Suggested route') : 'Direct';
    const legs = c.length - 1;
    const rows = c.map((a, i) => { const bad = i > 0 && P.legIssues.includes(i - 1); const isAuto = i > 0 && i < c.length - 1 && autoIdents.has(a.ident); const ov = S.divertOverrides[a.ident];
      return `<div class="stop ${bad ? 'bad' : ''}"><span class="n num">${String(i + 1).padStart(2, '0')}</span><span>${esc(a.name)}${TYPE_TAG[a.type] ? ` <i class="tt">${TYPE_TAG[a.type]}</i>` : ''}${S.showAlternates && (i > 0 || S.trip === 'retour') ? (ov ? ` <span class="alt">ALT ${esc(ov)} <button class="lnk" data-act="altReset" data-ident="${esc(a.ident)}">reset</button></span>` : ` <button class="lnk alt" data-act="altPick" data-ident="${esc(a.ident)}">divert…</button>`) : ''}</span><span class="d num">${i === 0 ? esc(a.ident) : fmt.dist(dispKm(c[i - 1], a))}${bad ? ' <b style="color:var(--danger)">⚠</b>' : ''}</span>${isAuto ? `<button class="x" data-act="rmPlanned" data-ident="${esc(a.ident)}" title="Remove this stop and plan around it"><svg class="ic"><use href="#i-x"/></svg></button>` : '<span></span>'}</div>`; }).join('');
    const remedyBtn = remedy === 'types' ? `<button class="lnk" data-act="remedyTypes">Enable all airfield sizes</button>` : remedy === 'network' ? `<button class="lnk" data-act="remedyNet">Show charger sites</button>` : remedy === 'both' ? `<button class="lnk" data-act="remedyBoth">Enable all sizes + network</button>` : '';
    // No remedy would fix it → the classic's hard-fail copy (index.html:3211, 3290), which names the
    // real levers; the router's own message only makes sense next to a button that acts on it.
    const shorter = [CNSSettings.winter().capacityLoss ? 'Winter' : '', marginNow().on ? 'the practice margin' : '', CNSSettings.forecast() ? 'Weather' : ''].filter(Boolean);   // on by choice, and each can shorten the reach
    const errText = P.error ? (remedy ? esc(P.error) : HARD_FAIL + (shorter.length ? ` Or switch off ${shorter.join(' or ')}.` : '')) : '';
    return `<div class="route"><div class="rh ${fits ? '' : 'bad'}"><span><b>${title}</b> · ${legs} leg${legs === 1 ? '' : 's'} · <span class="num">${fmt.dist(d)}</span></span><span>${P.error ? '' : fits ? 'fits the usable reach' : 'longest leg exceeds reach'}</span></div>
      ${rows}${P.error ? `<div class="err" style="margin-top:6px">${errText} ${remedyBtn} <button class="lnk" data-act="retry">Retry</button></div>` : ''}
      <div class="row" style="margin-top:8px;gap:8px"><span class="hint" style="margin:0">Prefer</span><select class="sel" data-act="bias">${BIAS.map(([k, l]) => `<option value="${k}" ${S.bias === k ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="sp" style="flex:1"></span>${S.blacklist.size ? `<button class="lnk" data-act="resuggest">Re-suggest</button>` : ''}</div></div>`;
  }
  function onFormChange(fit) { _form++; if (UI.PROTO && S.profile) S.prevLive = { result: S.result, profile: S.profile };
    S.acText = {}; S.result = null; S.profile = null; S.err = ''; S.errSlots = []; S.rail = 'form'; if (UI.planner) UI.planner.replan(); if (UI.PROTO) scheduleLive(); UI.render(); UI.map.drawRoute(fit); UI.map.drawNet(); UI.map.drawAlternates(); if (window.CNSRangeGraph && CNSRangeGraph.refresh) CNSRangeGraph.refresh(); }

  // ---- simulate: the classic payload + the engine profile ---------------------
  const toC = a => ({ ident: a.ident, name: a.name, lat: a.latitude_deg, lon: a.longitude_deg });
  function engineProfile(data) {
    const p = UI.plane(); const o = data._origin, d = data._dest; const wp = x => ({ ident: x.ident, name: x.name, lat: x.lat, lon: x.lon });
    const waypoints = data._wps ? data._wps.map(wp) : data.trip_type === 'training' ? [wp(o)] : [wp(o), ...(data.stops || []).map(wp), wp(d)];
    return CNSFlight.simulateTrip(p, waypoints, { tripType: data.trip_type, legVias: data._legVias, getTargetSoc: () => (window.CNSDemand && CNSDemand.resolveTargetSoc ? CNSDemand.resolveTargetSoc({}) : null), getChargerKw: UI.onsite.kwAt, trainingRangeKm: data.training_range_km });
  }
  /** Every refusal clears the previous result: a stale S.result is a ghost flight waiting to be
      added with the wrong route (the classic nulls lastResult the same way, index.html:5361). */
  function refuse(msg, slots) { S.err = msg; S.errSlots = slots || []; S.result = null; S.profile = null; S.rail = 'form'; S.busy = false; S.pending = false; S.prevLive = null; UI.render(); }
  /** Why Simulate cannot run yet ('' when it can): the same ladder simulate() refuses on. */
  function missingReason() {
    if (S.trip === 'training') return S.origin ? '' : 'Set a departure airport';
    if (S.trip === 'waypoints') { const m = UI.waypoints ? UI.waypoints.model() : { error: 'Set a departure airport' }; return m.error || ''; }
    if (!S.origin && !S.dest) return 'Set a departure and destination';
    if (!S.origin) return 'Set a departure airport';
    if (!S.dest) return 'Set a destination airport';
    if (S.trip === 'circular' && !S.stops.filter(Boolean).length) return 'Add at least one stop';
    return '';
  }
  const badSlot = k => (S.errSlots || []).includes(k) ? ' bad' : '';
  /** Repeated flights that come home (return, circular, training, a closed waypoints loop) can be flown by
      one aircraft per flight or by one aircraft in rotations; a one-way flight always needs its own aircraft. */
  const fleetMode = () => S.fleetMode || (S.trip === 'training' ? 'shared' : 'separate');
  function fleetChoice() {
    const homing = ['retour', 'circular', 'training'].includes(S.trip) || (S.trip === 'waypoints' && S.wpClosed);
    if (!(S.freq > 1) || !homing) return '';
    const fm = fleetMode(), opt = (v, l) => `<label><input type="radio" name="fleetMode" value="${v}" data-act="fleetMode" ${fm === v ? 'checked' : ''}> ${l}</label>`;
    return `<div class="fleetm">${opt('separate', 'One aircraft per flight')}${opt('shared', 'One aircraft, flights in rotation')}</div>`;
  }
  async function simulate(opts) {
    const live = !!(opts && opts.live), seq = ++_seq, form = _form;   // live = the prototype's quiet re-run after a form change
    const stale = () => live && (seq !== _seq || (form !== _form && !!CNSSettings.forecast()));   // a forecast comes in at any moment: its re-run must not land on the route picked meanwhile
    if (S.trip === 'waypoints') { if (UI.waypoints) UI.waypoints.simulate(); return; }   // the engine alone: the server model has no turning points
    // The classic's own ladder (index.html:5297-5305). Text typed over a chosen airport has already
    // dropped it (bindAc), so this is the refusal an unpicked field lands on.
    if (!S.origin || (S.trip !== 'training' && !S.dest)) {
      return refuse(S.trip === 'training' ? 'Set a departure airport. Training flights are circuits at that airport.'
        : S.trip === 'circular' ? 'A circular trip needs a departure and at least one stop; the last stop is the far point of the loop.'
        : 'Set a departure and a destination airport.', ['origin', 'dest'].filter(k => !S[k] && !(k === 'dest' && S.trip === 'training')));
    }
    if (S.trip === 'circular' && !S.stops.filter(Boolean).length) return refuse('A circular trip needs at least one stop.');
    // An id that is not in the catalog must be SAID, not silently swapped for another aircraft.
    if (S.planeId && !UI.PLANES.some(x => x.id === S.planeId)) {
      const res = UI.resolvePlaneId(S.planeId);
      if (!res) return refuse(`Aircraft ${S.planeId} is not in the catalog.`);
      S.planeId = res; if (UI.planner) UI.planner.replan();
    }
    if (UI.planner) { UI.planner.replan(); if (S.planned.error) return refuse(S.planned.error); }
    const stopShape = s => ({ name: s.name, lat: s.lat, lon: s.lon, ident: s.ident, type: s.type });
    const stops = (UI.planner ? S.planned.stops : S.stops.filter(Boolean).map(toC)).map(stopShape); const p = UI.plane(), ch = UI.charger();
    const payload = { origin: toC(S.origin), destination: S.trip === 'training' ? toC(S.origin) : toC(S.dest), plane_id: S.planeId, charger_id: S.chargerId, trip_type: S.trip };
    if (S.trip === 'training') payload.training_range_km = p.training_range_km || 0;
    if (window.CNSChargers && CNSChargers.get && CNSChargers.get(S.chargerId)) payload.charger = CNSChargers.get(S.chargerId);
    if (S.trip === 'circular') { const ring = [...stops, stopShape(toC(S.dest)), ...(UI.planner ? S.planned.closing.map(stopShape) : [])]; payload.destination = ring[ring.length - 1]; payload.stops = ring.slice(0, -1); }
    else if (stops.length) payload.stops = stops;
    const end = UI.onsite.at(payload.destination.ident); if (end.id !== S.chargerId) payload.charger = { id: end.id, name: end.charger.name, power_kw: end.charger.power_kw };   // the server knows one charger: the one at the destination
    S.err = ''; if (!live) { S.busy = true; UI.render(); }
    try { const r = await fetch('/api/simulate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); const j = await r.json();
      if (stale()) return;   // the form changed again meanwhile: that run owns the result
      if (!r.ok || j.error) { S.err = j.error || ('Simulate failed (' + r.status + ')'); S.result = null; S.profile = null; S.rail = 'form'; }
      else { j._origin = toC(S.origin);
        // Circular: the payload destination is the LAST RING NODE (which may be a closing-leg auto
        // stop), not the field the operator named — profiling the named one leaves a 0 km leg and a
        // bogus over-range leg (classic index.html:5365-5372). The named node rides along so
        // addToNetwork can anchor it _manual.
        j._dest = S.trip === 'training' ? toC(S.origin) : S.trip === 'circular' ? Object.assign({}, payload.destination) : toC(S.dest);
        if (S.trip === 'circular') j._namedDestIdent = S.dest.ident;
        j._chargerId = S.chargerId; j._freqN = Math.max(1, Math.min(2000, S.freq)); j._freqUnit = S.per; if (!j.charger) j.charger = { id: ch.id, name: ch.name, power_kw: ch.power_kw };
        S.result = j; S.profile = engineProfile(j); S.rail = 'result'; if (!live) S.open = { route: true, charging: false, calc: false }; }
    } catch (e) { if (stale()) return; S.err = 'Simulate failed: ' + e.message; S.result = null; S.profile = null; S.rail = 'form'; }
    if (live) { S.pending = false; S.prevLive = null; }
    // Simulate never re-frames a map that already shows the whole route; it frames only a route that
    // would otherwise sit under the rail, the timeline or off screen.
    S.busy = false; UI.render(); UI.map.drawRoute(false); if (S.result && S.mode !== 'network') UI.map.ensureRouteVisible();
    if (S.result && !live && window.CNSRangeGraph && CNSRangeGraph.clear) CNSRangeGraph.clear();   // the result, not the reach, is what the map shows now
  }
  /** The settings changed under an open result. Same route: a fresh engine profile. The planner now flies it another
      way (a stop more or less, or no route at all): simulate again, so title, map and table stay one route. */
  function resimulate() {
    const r = S.result, P = S.planned; if (!r) return;
    const ids = a => a.filter(Boolean).map(x => x.ident).join(), ring = S.trip === 'circular';
    const same = r._custom || S.trip === 'training' || (!P.error && ids(ring ? [...P.stops, S.dest, ...P.closing] : P.stops) === ids(ring ? [...(r.stops || []), r._dest] : r.stops || []));
    if (same) { S.profile = engineProfile(r); UI.map.drawRoute(false); } else simulate({ live: true });
  }

  // ---- result -----------------------------------------------------------------
  function derive(prof) {
    const pr = prof || S.profile; if (!pr) return null; const T = pr.totals || {};
    const charged = (pr.charges || []).reduce((s, c) => s + (c.energyKwh || 0), 0);
    return { legs: pr.legs || [], charges: pr.charges || [], used: T.energyUsedKwh || 0, charged, chargeMin: T.chargeMin || 0, flyMin: T.flightMin || 0, travelMin: T.travelMin || ((T.flightMin || 0) + (T.enRouteMin || 0)), dist: T.distKm || 0, terminal: pr.terminal || {}, training: !!pr.training, prof: pr };
  }
  const legsForMap = () => { const d = derive(); return d ? d.legs : null; };
  /** The energy and power of the charges for the Calculation line; each on its own where the airports differ in power. */
  function chargeTerms(d, W) {
    const at = kw => `at ${fmt.int(kw)} kW${W.chargeSlower && d.charged ? ` (${fmt.int(kw * (1 + W.chargeSlower))} kW in mild weather)` : ''}`, real = d.charges.filter(x => x.energyKwh > 0.005);
    if (new Set(real.map(x => fmt.int(x.powerKw || 0))).size > 1) return real.map(x => `${fmt.ekwh(x.energyKwh)} ${at(x.powerKw || 0)} (${esc(x.ident || '')})`).join(' + ');
    return `${fmt.ekwh(d.charged)}${d.charges.length > 1 ? ` in ${d.charges.length} charges` : ''} ${at((real[0] || d.charges[0]).powerKw || 0)}`;
  }
  /** The result's building blocks: the result rail and the prototype's live rail (?proto) share them. */
  function resultParts(d) {
    const p = UI.plane(), ch = UI.charger(); const c = UI.chain(), on = UI.onsite.inResult(d.charges);   // `on`: the charger at each airport, and why
    const fpd = UI.perDay({ freq: S.freq, per: S.per }); const rate = (window.CNSSettings && CNSSettings.chargeRate) ? CNSSettings.chargeRate() : 0.6; const costDay = d.charged * fpd * rate;   // revenue on the EXACT charged kWh, like the network ledger; only the display rounds
    const climb = (window.CNSFlight && CNSFlight.climbParams) ? CNSFlight.climbParams(p) : { applies: false };
    const batt = hasBatt(p);
    // The Calculation panel shows the chain a professional can check (audit T7): routed distance × the
    // engine's cruise rate + the climb term = the flight's energy (flight-model.js legEnergyKwh); the
    // charge at the effective power, full power up to the taper knee.
    const distSum = d.legs.reduce((s, l) => s + (l.distKm || 0), 0), per100 = climb.applies ? climb.cruisePerKm * 100 : (batt && p.range_km ? p.battery_kwh / p.range_km * 100 : 0);
    // With wind the legs burn on their AIR distance, and the practice margin comes on top: each is its own term, so the
    // printed line adds up. All in the model's own kWh: used = distance + climb + wind, then the margin.
    const M = marginNow(), W = CNSSettings.winter(), marginSum = d.legs.reduce((s, l) => s + (l.marginKwh || 0), 0), model = d.used - marginSum;
    const windSum = d.training ? 0 : d.legs.reduce((s, l) => s + CNSFlight.modelLegKwh(p, l.airKm) - CNSFlight.modelLegKwh(p, l.distKm), 0);
    const climbSum = Math.max(0, model - per100 / 100 * distSum - windSum), taper = (window.CNSSettings && CNSSettings.loadAll) ? CNSSettings.loadAll().chargeTaper : null;
    const knee = taper && taper.enabled ? Math.round((taper.threshold || 0.75) * 100) : 0, top = Math.round(Math.max(0, ...d.charges.map(x => (x.departSocFrac || 0) * 100)));
    const calc = { energy: batt ? `${fmt.int(distSum)} km × ${per100.toFixed(1)} kWh/100 km${climbSum >= 0.5 ? ` + ${Math.round(climbSum)} kWh climb` : ''}${Math.abs(windSum) >= 0.5 ? ` ${windSum > 0 ? '+' : '−'} ${Math.round(Math.abs(windSum))} kWh wind` : ''}${d.legs.length > 1 ? ` (${d.legs.length} legs)` : ''} = ${marginSum ? fmt.ekwh(model).replace(' ', '&nbsp;') : `<b>${fmt.ekwh(d.used)}</b>`}` : 'none drawn from the network',
      margin: !M.on || d.training ? '' : `${batt && M.pct ? `<div><span class="mu">Practice margin</span> ${fmt.ekwh(model)} + ${pct(M.pct)} % (${(fmt.r(d.used) - fmt.r(model)).toLocaleString('en')} kWh) = <b>${fmt.ekwh(d.used)}</b></div>` : ''}
      ${M.legMin ? `<div><span class="mu">Flying</span> ${fmt.min(d.flyMin - d.legs.length * M.legMin)} + ${d.legs.length > 1 ? d.legs.length + ' legs × ' : ''}${fmt.r(M.legMin)} min practice margin = <b>${fmt.min(d.flyMin)}</b></div>` : ''}`,
      charge: d.charges.length ? `${chargeTerms(d, W)}${knee && top > knee ? `, full power to ${knee} %, tapering to ${top} %` : ''} = <b>${fmt.long(d.chargeMin)}</b>` : 'no charge' };
    const soc = batt ? UI.soc.series(d.legs, d.charges, p.battery_kwh, M.on ? Object.assign({}, climb, { cruisePerKm: climb.cruisePerKm * M.factor }) : climb, { training: d.training }) : null;
    const RES = Math.round((1 - ((window.CNSSettings && CNSSettings.usableFraction) ? CNSSettings.usableFraction(p) : 0.7)) * 100);
    const COLD = pct(CNSSettings.coldFraction(p)), resText = COLD ? `reserve ${RES - COLD} %, cold ${COLD} %` : `reserve ${RES} %`;   // the line is what the aircraft may not use: the reserve, plus what the cold takes
    const under = v => v < RES - 0.05;   // landing exactly on the line (what an en-route charge is sized for) is not below it
    const railW = Math.max(240, (($('#railBody') || {}).clientWidth || 320) - 28);
    const CW = Math.max(railW, d.legs.length * 120);   // px = viewBox units, so labels never stretch
    const X = v => 6 + v * (CW - 12) / 100, Y = v => 8 + (100 - Math.max(0, v)) * 0.62;
    // No battery = nothing to chart: a non-charging hybrid draws nothing from the network, so the
    // classic prints the fact instead of a 0 %-to-0 % curve (index.html:5153, 5190).
    const socSvg = !batt ? `<div class="sec"><div class="hint" style="margin:0">Non-charging aircraft: no battery in the catalog, so this flight draws nothing from the charging network; the grid supplies 0 kWh.</div></div>` : `<div class="soc"><div class="lbl"><span class="cap">Battery</span><span class="r">lowest <b class="${under(soc.low) ? 'low' : ''}">${Math.round(soc.low)} %</b>${(soc.pts.find(q => q.soc === soc.low) || {}).id ? ' at ' + esc(soc.pts.find(q => q.soc === soc.low).id) : ''} · ${resText}</span></div>
      <div class="scroll"><svg viewBox="0 0 ${CW} 84" preserveAspectRatio="none" style="width:${CW}px">${soc.zones.map(z => `<rect x="${X(z.x0).toFixed(1)}" y="4" width="${(X(z.x1) - X(z.x0)).toFixed(1)}" height="74" fill="${z.t === 'climb' ? 'rgba(196,66,31,.07)' : 'rgba(50,50,110,.05)'}"/>`).join('')}
      <line x1="6" y1="${Y(RES).toFixed(1)}" x2="${CW - 6}" y2="${Y(RES).toFixed(1)}" stroke="#cfcfda" stroke-dasharray="3 4"/><line x1="6" y1="${Y(0).toFixed(1)}" x2="${CW - 6}" y2="${Y(0).toFixed(1)}" stroke="#e2e2ea"/>
      ${soc.segs.map(s => `<path d="M${X(s.x0).toFixed(1)} ${Y(s.y0).toFixed(1)} L${X(s.x1).toFixed(1)} ${Y(s.y1).toFixed(1)}" stroke="${s.t === 'fly' ? '#32326E' : '#c4421f'}" stroke-width="${s.t === 'fly' ? 2 : 2.5}" fill="none" stroke-linecap="round"/>`).join('')}
      ${(() => { let lastX = -1e9; const ptX = soc.pts.map(q => X(q.x));   // turning points: the map's diamond, its name only where it has room
        return (soc.wps || []).map(w => { const x = X(w.x), y = Y(w.soc), room = x - lastX >= 26 && ptX.every(px => Math.abs(px - x) >= 22); if (room) lastX = x;
          return `<rect x="${(x - 3.5).toFixed(1)}" y="${(y - 3.5).toFixed(1)}" width="7" height="7" transform="rotate(45 ${x.toFixed(1)} ${y.toFixed(1)})" fill="#fff" stroke="#32326E" stroke-width="1.5"><title>${w.id} · ${Math.round(w.soc)} %</title></rect>${room ? `<text x="${x.toFixed(1)}" y="${(y - 8).toFixed(1)}" font-size="9.5" font-weight="600" fill="#63668a" text-anchor="middle">${w.id}</text>` : ''}`; }).join(''); })()}
      ${soc.pts.map((q, i) => `<circle cx="${X(q.x).toFixed(1)}" cy="${Y(q.soc).toFixed(1)}" r="3" fill="${under(q.soc) ? '#b3261e' : '#32326E'}"/><text x="${X(q.x).toFixed(1)}" y="${(Y(q.soc) + (i === 0 ? -8 : 14)).toFixed(1)}" font-size="10.5" font-weight="600" fill="${under(q.soc) ? '#b3261e' : '#32326E'}" text-anchor="${i === 0 ? 'start' : i === soc.pts.length - 1 ? 'end' : 'middle'}">${Math.round(q.soc)} %${q.id ? ' · ' + esc(q.id) : ''}</text>`).join('')}
      <text x="6" y="${(Y(RES) + 11).toFixed(1)}" font-size="9.5" fill="#63668a">${resText}</text></svg></div></div>`;
    const durV = m => m >= 2880 ? (m / 1440).toFixed(1) + '<small>days</small>' : m >= 60 ? fmt.h(m) + '<small>h</small>' : fmt.r(m) + '<small>min</small>';   // min below 60, h:mm from 60
    const tE = `<div><div class="cap">Energy</div><div class="v num">${fmt.int(d.used)}<small>kWh</small></div><div class="s">${d.legs.length > 1 ? d.legs.length + ' legs' : 'per flight'}</div>${batt ? UI.practice.energyLine(d.prof, d.used) : ''}</div>`;
    const tT = `<div><div class="cap">Travel</div><div class="v num">${durV(d.travelMin)}</div><div class="s">${d.travelMin > d.flyMin + 0.5 ? 'incl. charging' : 'block time'}</div>${UI.practice.travelLine(d.prof, d.travelMin)}</div>`;
    const tC = `<div><div class="cap">Charge</div><div class="v num">${durV(d.chargeMin)}</div><div class="s">${d.charges.length > 2 ? 'at ' + d.charges.length + ' airports' : d.charges.length === 2 ? 'at ' + d.charges.map(x => esc(x.ident || '')).join(' + ') : 'at ' + esc(d.terminal.ident || 'destination')}</div></div>`;
    const tR = `<div><div class="cap">Revenue</div><div class="v num">€${Math.round(costDay).toLocaleString('en')}<small>/ day</small></div><div class="s num">at €${rate.toFixed(2)} / kWh</div></div>`;
    return { p, ch, c,
      head: `<div class="rh2"><div><div class="ttl">${c.map(a => esc(a.ident)).join(' <span class="ar">→</span> ')}</div><div class="m">${S.editId ? '<b>Network route</b> · ' : ''}${esc(p.name)} · ${tripLabel[S.trip]} · ${S.freq} / ${S.per}${on.kinds.length > 1 ? '' : ' · ' + esc(on.name || ch.name)}</div></div></div>`,
      sites: on.notes ? `<div class="os-notes">${on.notes}</div>` : '',
      stats: `<div class="stats">${tE}
      ${tT}
      ${tC}</div>${UI.practice.planNote(d.prof)}`,
      live: `<div class="stats s4">${tE}${tT}${tC}${tR}</div>${UI.practice.planNote(d.prof)}`,
      cost: `<div class="cost"><div><div class="cap">Revenue</div><div class="v num">€${fmt.eur(costDay)}<small>/ day</small></div></div><div class="m num">at €${rate.toFixed(2)} / kWh${fpd === 1 ? '' : ` · ${S.freq} / ${S.per}`}</div></div>`,
      split: `<div class="split"><div class="b"><i class="f" style="flex:${(d.flyMin / 60).toFixed(3)}"></i><i class="c" style="flex:${(d.chargeMin / 60).toFixed(3)}"></i></div><div class="lg"><span><i></i>Fly ${fmt.min(d.flyMin)}</span><span><i class="c"></i>Charge ${fmt.long(d.chargeMin)}</span><span style="margin-left:auto" class="num">${fmt.dist(d.dist)}</span></div></div>`,
      soc: socSvg,
      details: `<div class="acc ${S.open.route ? 'open' : ''}" data-acc="route"><button><span>Route <span class="sub">${d.legs.length} leg${d.legs.length > 1 ? 's' : ''} · ${c.length - 2 > 0 ? (c.length - 2) + ' stop' + (c.length - 2 > 1 ? 's' : '') : 'no stops'}</span></span><svg class="ic"><use href="#i-chev"/></svg></button>
      <div class="pane"><table class="tbl"><tr><th>Leg</th><th class="r u">${fmt.ukm()}</th><th class="r">Time</th><th class="r u">kWh</th></tr>
      ${d.legs.map((l, i) => `<tr><td><span class="mu num">${String(i + 1).padStart(2, '0')}</span> ${esc(UI.shortName(l.fromName))} → ${esc(UI.shortName(l.toName))}${l.overRange ? ' <span class="mu" style="color:var(--danger)">over range</span>' : ''}</td><td class="r num">${fmt.r(fmt.km(l.distKm))}</td><td class="r num">${fmt.min(l.flightMin)}${Math.round(l.headKt || 0) ? `<small class="mu" style="display:block" title="${l.headKt > 0 ? 'Headwind' : 'Tailwind'}, ground speed ${Math.round(l.gsKmh)} km/h">${l.headKt > 0 ? 'HW' : 'TW'} ${Math.abs(Math.round(l.headKt))} kt</small>` : ''}</td><td class="r num">${fmt.r(l.energyKwh)}</td></tr>`).join('')}</table>
      ${(() => { const w = (window.CNSSettings && CNSSettings.loadAll().wind) || {}; if (w.mode === 'live') return CNSSettings.forecast() ? `<div class="hint num">${UI.weather.legHint(p)}</div>` : ''; return w.enabled && w.kt > 0 ? `<div class="hint num">Wind ${String(+w.fromDeg || 0).padStart(3, '0')}°T / ${+w.kt} kt for the whole plan; each aircraft holds its cruise airspeed.</div>` : ''; })()}
      ${climb.applies && !d.training ? `<div class="hint num">Includes up to ${Math.round(climb.eMaxKwh)} kWh net climb per leg.</div>` : ''}${M.on && !d.training ? `<div class="hint num">Includes the practice margin: ${pct(M.pct)} % more energy and ${fmt.r(M.legMin)} min more per leg.</div>` : ''}</div></div>
    <div class="acc alt ${S.open.charging ? 'open' : ''}" data-acc="charging"><button><span>Charging <span class="sub">${esc(on.sub)} · ${fmt.ekwh(d.charged)}</span></span><svg class="ic"><use href="#i-chev"/></svg></button>
      <div class="pane"><table class="tbl"><tr><th>Where</th><th class="r">Arrive</th><th class="r">To</th><th class="r u">kWh</th><th class="r">Time</th></tr>
      ${d.charges.map(x => `<tr><td>${esc(x.ident || '')} ${esc(UI.shortName(x.name))} <span class="mu">${x.isTerminal ? 'terminal' : 'en route'}</span><small class="os-by num">${esc(on.by(x.ident))}</small></td><td class="r num">${Math.round((x.arrivalSocFrac || 0) * 100)} %</td><td class="r num">${Math.round((x.targetSocFrac || 0) * 100)} %</td><td class="r num">${fmt.r(x.energyKwh)}</td><td class="r num">${fmt.long(x.chargeMin)}</td></tr>`).join('')}</table>${W.chargeSlower ? `<div class="hint num">Winter: charging takes ${pct(W.chargeSlower)} % longer than in mild weather.</div>` : ''}</div></div>
    <div class="acc ${S.open.calc ? 'open' : ''}" data-acc="calc"><button><span>Calculation</span><svg class="ic"><use href="#i-chev"/></svg></button>
      <div class="pane calc num"><div><span class="mu">Battery</span> ${batt ? `${p.battery_kwh} kWh · usable ${Math.round(((window.CNSSettings && CNSSettings.usableFraction) ? CNSSettings.usableFraction(p) : 0.7) * 100)} %${COLD ? ` (${resText})` : ''}` : 'none · a non-charging aircraft; the grid supplies 0 kWh'}</div>
      <div><span class="mu">Energy</span> ${calc.energy}</div>${calc.margin}
      <div><span class="mu">Charge</span> ${calc.charge}</div>
      <div><span class="mu">Revenue</span> ${d.charged.toFixed(2)} kWh charged × ${fpd.toFixed(fpd % 1 ? 2 : 0)} / day × €${rate.toFixed(2)} = <b>€${fmt.eur(costDay)}</b></div></div></div>` };
  }
  function renderResult() {
    const R = resultParts(derive());
    $('#railBody').innerHTML = `
    ${R.head}
    ${R.stats}
    ${R.sites}
    ${R.cost}
    ${R.split}
    ${UI.weather.resultHtml()}
    ${UI.onsite.liveHtml(R.c)}
    ${R.soc}
    ${R.details}`;
    $('#railFoot').innerHTML = `<div class="btns"><button class="btn p" data-act="add">${S.editId ? 'Update route' : 'Add to network'}</button><button class="btn" data-act="edit">Edit</button><button class="btn i" data-act="share" title="Copy a share link"><svg class="ic"><use href="#i-share"/></svg></button></div>`;
  }

  // ---- prototype (?proto; design audit P2 + P6): the result heads the form and follows every change ----
  let _liveT = null, _seq = 0, _form = 0;   // _form: changes of the form
  function scheduleLive() {
    clearTimeout(_liveT); _liveT = null;
    if (missingReason()) { S.pending = false; S.prevLive = null; return; }
    S.pending = true; _liveT = setTimeout(() => { _liveT = null; simulate({ live: true }); }, 120);
  }
  function cancelLive() { clearTimeout(_liveT); _liveT = null; S.pending = false; S.prevLive = null; }
  /** The model behind every figure, in one line: default or N changes, then the knobs that move the numbers. */
  function assumptions(p) {
    const ST = window.CNSSettings; if (!ST || !ST.loadAll) return '';
    const s = ST.loadAll();
    const cp = (window.CNSFlight && CNSFlight.climbParams) ? CNSFlight.climbParams(p) : { applies: false }; const sid = ST.sidStarPaddingKm ? ST.sidStarPaddingKm(p) : 0;
    const resL = ST.reserveLabel ? ST.reserveLabel(p) : (s.landingReserve && s.landingReserve.enabled ? Math.round(s.landingReserve.minLandingSoc * 100) + ' %' : '');   // '5 min' for an eVTOL (EASA), '20 %' for CTOL
    const parts = [resL ? 'reserve ' + resL : 'no landing reserve', ST.coldFraction(p) ? 'cold ' + pct(ST.coldFraction(p)) + ' %' : '', marginNow().on ? 'practice margin ' + pct(marginNow().pct) + ' %' : '', cp.applies ? 'climb +' + Math.round(cp.eMaxKwh) + ' kWh' : '',
      sid ? 'SID/STAR ' + sid + ' km' : '', s.chargeTaper && s.chargeTaper.enabled ? 'taper from ' + Math.round(s.chargeTaper.threshold * 100) + ' % SoC' : 'no taper', '€' + (ST.chargeRate ? ST.chargeRate() : 0.6).toFixed(2) + ' / kWh'].filter(Boolean);
    return `<div class="live-as"><button class="lnk" data-act="model">Model: ${UI.settings.label()}</button> · ${parts.join(' · ')}</div>`;
  }
  // A live re-render replaces the field the operator is typing in: put the caret back.
  function focusKey() { const a = document.activeElement; if (!a || !$('#railBody') || !$('#railBody').contains(a)) return null; const k = a.dataset.ac ? `[data-ac="${a.dataset.ac}"]` : a.dataset.act ? `[data-act="${a.dataset.act}"]` : null; let sel = null; try { sel = [a.selectionStart, a.selectionEnd]; } catch (e) { /* number inputs have no selection */ } return k ? { k, sel } : null; }
  function restoreFocus(f) { if (!f) return; const el = $('#railBody ' + f.k); if (!el || document.activeElement === el) return; el.focus(); if (f.sel && f.sel[0] != null) { try { el.setSelectionRange(f.sel[0], f.sel[1]); } catch (e) { /* not a text field */ } } }
  function renderLive() {
    const f = focusKey();
    const pr = S.profile || (S.pending && S.prevLive ? S.prevLive.profile : null), stale = !S.profile;
    renderForm();
    const body = $('#railBody');
    if (pr) {
      const R = resultParts(derive(pr));
      body.insertAdjacentHTML('afterbegin', `<div class="live${stale ? ' stale' : ''}"><div class="live-hd"><div class="ttl">${R.c.map(a => esc(a.ident)).join(' <span class="ar">→</span> ')}</div><div class="m">${S.editId ? '<b>Network route</b> · ' : ''}${esc(UI.planeShort(R.p.name))} · ${tripLabel[S.trip]} · ${S.freq} / ${S.per}</div></div>${R.live}</div>${R.sites}${UI.weather.resultHtml()}${R.soc}${assumptions(R.p)}`);
      body.insertAdjacentHTML('beforeend', R.details);
    } else {
      const need = missingReason(); const msg = need ? need + '. Energy, time, charging and revenue appear here as you plan.' : S.err || 'Calculating…';
      body.insertAdjacentHTML('afterbegin', `<div class="live"><div class="live-hd"><div class="ttl">New route</div></div><div class="live-empty${S.err && !need ? ' err' : ''}">${esc(msg)}</div></div>${assumptions(UI.plane())}`);
      if (!need && !S.err && !S.pending && S.mode === 'plan') scheduleLive();   // a route that never changed (the boot demo) still gets its figures
    }
    const why = S.result ? '' : missingReason() || (S.err ? 'Fix the route first' : 'Calculating…');
    $('#railFoot').innerHTML = `<div class="btns"><button class="btn p" data-act="add"${why ? ` disabled title="${esc(why)}"` : ''}>${S.editId ? 'Update route' : 'Add to network'}</button><button class="btn i" data-act="share" title="Copy a share link" aria-label="Copy a share link"${S.result ? '' : ' disabled'}><svg class="ic"><use href="#i-share"/></svg></button><button class="btn i" id="planReset" data-act="reset" title="Clear route" aria-label="Clear route"><svg class="ic"><use href="#i-reset"/></svg></button></div>`;
    restoreFocus(f);
  }
  /** `opts.scenario`: a flight of a built-in scenario, which keeps its own charger everywhere. */
  function addToNetwork(opts) {
    const r = S.result; if (!r || !window.CNSFlightEntry || !window.CNSDemand) return;
    // fromSim wants {ident,name,lat,lon} (the API shape), not the airport record — without lat/lon the
    // engine profile is null and the scheduler sees a flight with no phases. An id is required too:
    // remove/edit/recompute address flights by id (the classic uses Date.now()).
    // The saved destination is the result's own _dest (for a circular ring the LAST ring node, not
    // the field the operator named — classic index.html:5874).
    const entry = CNSFlightEntry.fromSim(r, { origin: r._origin || toC(S.origin), dest: r._dest || toC(S.trip === 'training' ? S.origin : S.dest), chargerId: S.chargerId, freqN: S.freq, freqUnit: S.per, id: String(Date.now()) });
    // _manual is lost on the sim round-trip; carry it back by ident, or the next recompute re-plans
    // the operator's own stops away (classic index.html:5891-5895). A circular ring additionally
    // anchors the NAMED destination, which now rides in stops.
    if (entry.stops && window.CNSRecompute && CNSRecompute.mergeManualFlags) {
      const planned = (S.planned && S.planned.stops) || [];
      const ref = (S.trip === 'circular' && r._namedDestIdent) ? [...planned, { ident: r._namedDestIdent, _manual: true }] : planned;
      entry.stops = CNSRecompute.mergeManualFlags(entry.stops, ref);
    }
    entry.fleetMode = fleetMode();   // the planner's choice (Frequency)
    Object.assign(entry, { chargerName: UI.charger().name, chargerPower: UI.charger().power_kw });   // the charger where none is known; the others follow from the airport (demand.js)
    if (!(opts && opts.scenario)) UI.onsite.stamp(entry);
    if (entry.legs && CNSSettings.activeFlags().wind) entry.legs = entry.legs.map(l => Object.assign({ air: 1 }, l));   // the server's times are still air (recompute.js _storeLeg)
    if (r._custom) Object.assign(entry, { custom: true, legVias: r._custom.legVias, closed: r._custom.closed, customPoints: r._custom.points });   // a waypoints route: kept as drawn, never re-routed
    if (S.trip === 'circular' && r._namedDestIdent) entry.namedDestIdent = r._namedDestIdent;   // openTrip puts the far point back in Destination
    // A network route opened in the planner (openTrip) is UPDATED in place: same id, so its fixed take-offs and
    // its place in the list stay; the aircraft-per-flight choice and a charger pin carry over.
    const folder = CNSDemand.loadFolder(), at = S.editId ? folder.findIndex(x => x.id === S.editId) : -1;
    if (at >= 0) { const prev = folder[at]; entry.id = prev.id; ['chargerOverride'].forEach(k => { if (prev[k] != null) entry[k] = prev[k]; }); folder[at] = entry; } else folder.push(entry);
    CNSDemand.saveFolder(folder); S.editId = null; UI.folderChanged();
    UI.toast(`${at >= 0 ? 'Updated' : 'Added'} ${UI.chain().map(a => a.ident).join(' → ')} ${at >= 0 ? 'in' : 'to'} the network`);
    // Adding is the hand-off from planning to the network: follow the flight into Network mode, where
    // setMode() draws and frames the network for us. Simulating alone stays in the Plan rail.
    if (S.mode !== 'network') UI.setMode('network'); else { UI.map.drawNet(); UI.render(); }
  }
  /** One-click no-route remedy: tick the Map-menu controls (the classic's `change` dispatch), so the
      menu's own listener sets the state, redraws AND snapshots cns_map_options. */
  function remedy(types, network) {
    let hit = false;
    if (types) $$('.airport-filter').forEach(cb => { if (!cb.checked) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); hit = true; } });
    if (network) { const t = $('#nrgChargerToggle'); if (t && !t.checked) { t.checked = true; t.dispatchEvent(new Event('change', { bubbles: true })); hit = true; } }
    if (!hit) onFormChange(false);   // nothing to tick (no menu in the DOM) — still re-plan
  }
  function resetForm() { S.editId = null; S.fleetMode = null; UI._applyDefaults({ seedRoute: false }); S.stops = []; S.acText = {}; S.trip = 'one-way'; S.freq = 1; S.per = 'day'; S.picking = false; S.allChargers = false; S.availOverride = null; S.blacklist.clear(); S.divertOverrides = {}; onFormChange(false); }
  /** Open a network route in the planner, as it was planned: its airports, the operator's own stops, trip type,
      aircraft, charger and frequency, simulated. "Update route" then replaces it in the network (same id). */
  function openTrip(id) {
    const t = (window.CNSDemand ? CNSDemand.loadFolder() : []).find(x => x.id === id); if (!t) return;
    if (t.visit) { UI.visits.open(t.originIdent); return; }   // expected traffic has no route to plan
    const by = UI.byId(), ap = (i, n, la, lo) => by[i] || { ident: i, name: n, latitude_deg: +la, longitude_deg: +lo, type: '' };
    cancelLive();
    S.trip = t.custom ? 'waypoints' : (t.tripType || 'one-way');
    if (t.custom && UI.waypoints) UI.waypoints.restore(t);
    // A circular ring saves its LAST node as dest; the far point the operator named rides along (namedDestIdent).
    const far = S.trip === 'circular' && t.namedDestIdent ? (t.stops || []).find(s => s && s.ident === t.namedDestIdent) : null;
    S.origin = ap(t.originIdent, t.originName, t.originLat, t.originLon);
    S.dest = S.trip === 'training' ? null : far ? ap(far.ident, far.name, far.lat, far.lon) : ap(t.destIdent, t.destName, t.destLat, t.destLon);
    S.stops = (t.stops || []).filter(s => s && s._manual && s.ident !== (S.dest && S.dest.ident)).map(s => ap(s.ident, s.name, s.lat, s.lon));
    const pid = UI.PLANES.some(p => p.id === t.planeId) ? t.planeId : UI.resolvePlaneId(t.planeId); if (pid) S.planeId = pid;
    if (UI.CHARGERS.some(c => c.id === t.chargerId)) S.chargerId = t.chargerId;
    S.freq = Math.max(1, +t.freqN || 1); S.per = t.freqUnit === 'week' ? 'week' : 'day'; S.fleetMode = t.fleetMode || null;
    S.availOverride = null; S.picking = false; S.acText = {}; S.blacklist.clear();
    UI.onsite.clear(); const cfgs = CNSDemand.loadCfg(), lands = CNSDemand.chargingAt(t); lands.filter(i => (cfgs[i] || {}).site).forEach(i => { S.siteAs[i] = cfgs[i].site; });
    if (CNSDemand.byRule(t)) Object.assign(S.chargerAt, t.chargerAt); else UI.onsite.chooseEverywhere(lands, S.chargerId);
    S.editId = t.id;
    if (S.mode !== 'plan') UI.setMode('plan');
    onFormChange(true); simulate();
  }
  function render() { if (UI.PROTO) return renderLive(); if (S.rail === 'result' && S.profile) renderResult(); else renderForm(); }

  // Any field can be dragged to a new place in the chain. The sequence [origin, ...stops, dest] is
  // rebuilt from the drop, so the top field always departs and the bottom one always arrives; empty
  // stop fields travel with the order. A training pattern has no destination and reorders the rest.
  const chainSeq = () => S.trip === 'training' ? [S.origin, ...S.stops] : [S.origin, ...S.stops, S.dest];
  const applySeq = seq => { if (S.trip === 'training') { S.origin = seq[0] || null; S.stops = seq.slice(1); } else { S.origin = seq[0] || null; S.dest = seq[seq.length - 1] || null; S.stops = seq.slice(1, -1); } S.acText = {}; onFormChange(false); };
  const slotIdx = k => k === 'origin' ? 0 : k === 'dest' ? chainSeq().length - 1 : 1 + (+k.slice(4));
  let dragSlot = null;
  document.addEventListener('dragstart', e => { const f = e.target.closest && e.target.closest('.fld.dr[data-slot]'); if (!f || !$('#railBody').contains(f)) return; dragSlot = f.dataset.slot; f.classList.add('dragging'); try { e.dataTransfer.setData('text/plain', dragSlot); e.dataTransfer.effectAllowed = 'move'; } catch (x) {} });
  document.addEventListener('dragover', e => { if (!dragSlot) return; const f = e.target.closest && e.target.closest('.fld.dr[data-slot]'); if (!f) return; e.preventDefault(); const r = f.getBoundingClientRect(); const below = e.clientY > r.top + r.height / 2; $$('.fld.dr').forEach(x => x.classList.remove('over-top', 'over-bottom')); if (f.dataset.slot !== dragSlot) f.classList.add(below ? 'over-bottom' : 'over-top'); });
  document.addEventListener('drop', e => { if (!dragSlot) return; const f = e.target.closest && e.target.closest('.fld.dr[data-slot]'); if (!f) return; e.preventDefault();
    const from = slotIdx(dragSlot), r = f.getBoundingClientRect(); let to = slotIdx(f.dataset.slot) + (e.clientY > r.top + r.height / 2 ? 1 : 0);
    const seq = chainSeq(); const [item] = seq.splice(from, 1); if (to > from) to--; seq.splice(to, 0, item); dragSlot = null; applySeq(seq); });
  document.addEventListener('dragend', () => { dragSlot = null; $$('.fld.dr').forEach(x => x.classList.remove('dragging', 'over-top', 'over-bottom')); });

  document.addEventListener('click', e => {
    if (S.mode !== 'plan') return;
    const t = e.target.closest('[data-act],[data-seg] button,[data-acc]>button'); if (!t) return;
    const seg = t.closest('[data-seg]'); if (seg) { S[seg.dataset.seg] = t.dataset.v; if (seg.dataset.seg === 'trip') onFormChange(false); else UI.render(); return; }
    const acc = t.closest('[data-acc]'); if (acc) { S.open[acc.dataset.acc] = !S.open[acc.dataset.acc]; acc.classList.toggle('open'); return; }
    switch (t.dataset.act) {
      case 'simulate': simulate(); break;
      case 'reset': { const snap = { origin: S.origin, dest: S.dest, stops: S.stops.slice(), trip: S.trip, freq: S.freq, per: S.per, planeId: S.planeId, chargerId: S.chargerId, chargerAt: S.chargerAt, siteAs: S.siteAs, availOverride: S.availOverride, divertOverrides: Object.assign({}, S.divertOverrides) }; const bl = [...S.blacklist];
        resetForm(); UI.toast('Route cleared', { label: 'Undo', run: () => { Object.assign(S, snap); S.blacklist.clear(); bl.forEach(x => S.blacklist.add(x)); onFormChange(false); } }); break; }
      case 'edit': S.rail = 'form'; UI.render(); break;
      case 'add': addToNetwork(); break;
      case 'share': UI.share.copyRouteLink(); break;
      case 'pick': S.picking = !S.picking; UI.render(); break;
      case 'plane': selectPlane(t.dataset.id); break;
      case 'acFilters': S.acFilterOpen = !S.acFilterOpen; UI.render(); break;
      case 'acFilter': { const F = S.acFilters; F[t.dataset.dim] = F[t.dataset.dim] === t.dataset.val ? null : t.dataset.val; const AC = UI.aircraft; const vis = AC.visible(F); const g = AC.groupOf(S.planeId);
        if (vis.length && (!g || !vis.some(x => x.key === g.key))) selectPlane(AC.pick(vis[0], prefsOf(UI.plane())).id); else UI.render(); break; }
      case 'acPrev': case 'acNext': { const AC = UI.aircraft; const vis = AC.visible(S.acFilters); if (!vis.length) break; const g = AC.groupOf(S.planeId); let i = vis.findIndex(x => g && x.key === g.key); i = (i + (t.dataset.act === 'acNext' ? 1 : -1) + vis.length) % vis.length; selectPlane(AC.pick(vis[i], prefsOf(UI.plane())).id); break; }
      case 'acRegime': case 'acLabel': case 'acMode': { const AC = UI.aircraft; const g = AC.groupOf(S.planeId); if (!g) break; const want = prefsOf(UI.plane()); want[{ acRegime: 'regime', acLabel: 'label', acMode: 'propulsion' }[t.dataset.act]] = t.dataset.v; const e = AC.pick(g, want); if (e.id !== S.planeId) selectPlane(e.id); break; }
      // The field shows the FULL (padded) range; the STORED override is the great-circle base the
      // router consumes — v / routingFactor, exactly like the classic (index.html:4052-4056).
      // Seeding it with the exact current base makes opening the editor a no-op on every number.
      case 'acEdit': { const pl = UI.plane(); const shown = (UI.planner && UI.planner.availRangeShownKm(pl)) || reachKm(pl);
        S.availOverride = S.availOverride != null ? null : shown / routeFactor(pl); onFormChange(false); break; }
      case 'charger': if (t.dataset.ap) UI.onsite.choose(t.dataset.ap, t.dataset.id); else { S.chargerId = t.dataset.id; onFormChange(false); } break;
      case 'fleetMode': S.fleetMode = t.value; UI.render(); break;
      case 'allChargers': S.allChargers = !S.allChargers; UI.render(); break;
      case 'addStop': S.stops.push(null); UI.render(); setTimeout(() => { const i = $$('[data-ac^=stop]').pop(); i && i.focus(); }, 0); break;
      case 'rmStop': S.stops.splice(+t.dataset.i, 1); onFormChange(false); break;
      case 'rmPlanned': S.blacklist.add(t.dataset.ident); onFormChange(false); break;
      case 'resuggest': S.blacklist.clear(); onFormChange(false); break;
      case 'retry': onFormChange(false); break;
      // Drive the Map-menu checkboxes and let their own change listener apply + PERSIST the pools,
      // exactly as the classic's remedy buttons do (index.html:3132, 3207) — reaching past them
      // leaves cns_map_options stale, so the change is lost on reload and invisible to the classic.
      case 'remedyTypes': remedy(true, false); break;
      case 'remedyNet': remedy(false, true); break;
      case 'remedyBoth': remedy(true, true); break;
      case 'altPick': UI.planner.altPick(t.dataset.ident); break;
      case 'altReset': UI.planner.altReset(t.dataset.ident); break;
      case 'model': UI.settings.open(); break;
    }
  });
  document.addEventListener('change', e => { const t = e.target; if (t.dataset.act === 'bias') { S.bias = t.value; onFormChange(false); } if (t.dataset.act === 'freq') { S.freq = Math.max(1, Math.min(2000, +t.value || 1)); UI.render(); }   /* the aircraft choice shows from 2 flights */ if (t.dataset.act === 'acOverride') { S.availOverride = Math.max(1, +t.value || 1) / routeFactor(UI.plane()); onFormChange(false); } });
  document.addEventListener('mousedown', e => { if (S.acFilterOpen && !e.target.closest('.ac-pop,[data-act=acFilters]')) { S.acFilterOpen = false; UI.render(); } });
  document.addEventListener('input', e => { if (e.target.dataset.act === 'freq') { S.freq = Math.max(1, Math.min(2000, +e.target.value || 1)); if (UI.PROTO && S.result) UI.render(); } });

  UI.plan = { openTrip, render, simulate, resimulate, addToNetwork, derive, profileOf: engineProfile, legsForMap, onFormChange, resetForm, cancelLive };
  UI.plan.missingReason = missingReason;   // ui/navexport.js: is there a route to export?
})();
