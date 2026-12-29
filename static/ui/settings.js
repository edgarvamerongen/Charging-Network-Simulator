/* CNS v2 — ui/settings.js: the Model settings dialog over CNSSettings (same keys, same storage —
   both shells read the same values), plus the Model chip in the topbar: "Model: default" or
   "Model: N changes" from the defaults (audit P6; the old gear badge counted enabled features). */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, $$ = UI.$$, esc = UI.esc;
  const ST = () => window.CNSSettings;
  const pct = v => Math.round(v * 100);
  const FIELDS = [
    { key: 'landingReserve', title: 'Landing reserve', desc: 'Energy left on landing. Conventional aircraft keep a minimum state of charge; an eVTOL keeps a final reserve in minutes at cruise power (EASA rules for VTOL-capable aircraft: at least 5 min). Reduces the usable range of every leg.', sliders: [{ f: 'minLandingSoc', label: 'Reserve', min: 5, max: 50, step: 5, to: v => v / 100, from: v => pct(v), unit: '%' }, { f: 'evtolMinutes', label: 'eVTOL', min: 5, max: 30, step: 1, to: v => v, from: v => v, unit: 'min' }] },
    { key: 'alternateReserve', title: 'Alternate reserve', desc: 'Energy to divert to the nearest suitable airport after a missed approach: the nearest paved runway for conventional aircraft, the nearest airport of any kind for an eVTOL. Uses each airport\'s pre-computed alternate or your manual divert.' },
    { key: 'climbModel', title: 'Climb overhead', desc: 'Net climb-minus-descent energy per leg, ramping to full by a fraction of the catalog range.', sliders: [{ f: 'overheadPct', label: 'Overhead', min: 0, max: 20, step: 1, to: v => v / 100, from: v => pct(v), unit: '% of battery', show: v => v > 0 ? v + ' % of battery' : '10 % of battery (model default)' }], example: true },
    { key: 'sidStarPadding', title: 'SID / STAR padding', desc: 'Fixed kilometres added to each leg for terminal procedures. Not applied to VFR aircraft or to an eVTOL (point-in-space approaches, no runway SIDs/STARs).', sliders: [{ f: 'km', label: 'Per leg', min: 5, max: 50, step: 5, to: v => v, from: v => v, unit: 'km' }] },
    { key: 'routingPadding', title: 'Airways padding', desc: 'Multiplier on great-circle distance for airways routing. Off by default; SID / STAR padding is the preferred model.', sliders: [{ f: 'factor', label: 'Factor', min: 100, max: 125, step: 1, to: v => v / 100, from: v => Math.round(v * 100), unit: '%', show: v => (v / 100).toFixed(2) + '×' }] },
    { key: 'practiceMargin', title: 'Practice margin', desc: 'Extra energy and time per leg on top of this model, measured on 13 flights of one electric aircraft on one route (Avinor, 2026). Other aircraft and routes can differ. A longer track is a separate setting: Airways padding. Not applied to training circuits.', sliders: [{ f: 'pct', label: 'Energy', min: 0, max: 30, step: 1, to: v => v / 100, from: v => pct(v), unit: '%', show: v => '+' + v + ' %' }, { f: 'legMin', label: 'Time', min: 0, max: 30, step: 1, to: v => v, from: v => v, unit: 'min', show: v => '+' + v + ' min per leg' }] },
    { key: 'chargeTaper', title: 'Charge taper', desc: 'Real charging curve: full power up to the knee, then an exponential roll-off toward the floor.', curve: true, sliders: [{ f: 'threshold', label: 'Knee', min: 50, max: 95, step: 5, to: v => v / 100, from: v => pct(v), unit: '% SoC' }, { f: 'taperPower', label: 'Floor', min: 5, max: 90, step: 5, to: v => v / 100, from: v => pct(v), unit: '% of peak' }] },
    { key: 'chargeTarget', title: 'Charge target', desc: 'Default state of charge every aircraft charges to. Per-airport targets in Network mode override it.', sliders: [{ f: 'value', label: 'Target', min: 50, max: 100, step: 5, to: v => v / 100, from: v => pct(v), unit: '%' }] },
    { key: 'chargerEfficiency', title: 'Charger efficiency', desc: 'Grid-to-cell efficiency. Inflates grid energy and peak load versus what the aircraft receives.', sliders: [{ f: 'value', label: 'Efficiency', min: 50, max: 100, step: 1, to: v => v / 100, from: v => pct(v), unit: '%' }] },
  ];
  function example() {
    const p = UI.plane(); if (!p || !window.CNSFlight || !CNSFlight.climbParams) return '';
    const c = CNSFlight.climbParams(p); return c.applies ? `${esc(UI.planeShort(p.name))}: +${Math.round(c.eMaxKwh)} kWh per leg, full from ${Math.round(c.dSatKm)} km` : `${esc(UI.planeShort(p.name))}: not applied (powered-lift or no battery)`;
  }
  function body() {
    const s = ST().loadAll(); const rate = (s.chargeRate || {}).value ?? 0.6; const nm = !!(window.CNSUnits && CNSUnits.isNautical && CNSUnits.isNautical());
    return `<div class="mh"><h3>Model settings</h3><button class="tb icon" data-modal="close"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="mb ms">
        ${FIELDS.map(F => { const v = s[F.key] || {}; return `<div class="msr ${v.enabled ? '' : 'off'}"><div class="row" style="align-items:flex-start;gap:10px"><button class="sw ${v.enabled ? 'on' : ''}" data-ms="toggle" data-key="${F.key}" title="${v.enabled ? 'On' : 'Off'}"></button><div style="flex:1"><div class="name" style="font-size:13px">${F.title}</div><div class="hint" style="margin-top:2px">${F.desc}</div>
          ${(F.sliders || []).map(sl => Object.assign({ at: +sl.from(v[sl.f]) || 0 }, sl)).map(sl => `<div class="msl"><span class="cap">${sl.label}</span><input type="range" min="${sl.min}" max="${sl.max}" step="${sl.step}" value="${sl.at}" data-ms="slider" data-key="${F.key}" data-f="${sl.f}" ${v.enabled ? '' : 'disabled'}><b class="num" data-ms-val="${F.key}.${sl.f}">${sl.show ? sl.show(sl.at) : sl.at + ' ' + sl.unit}</b></div>`).join('')}
          ${F.example ? `<div class="hint num" data-ms="example">${example()}</div>` : ''}${F.curve ? `<svg class="taper" data-ms-taper viewBox="0 0 320 72" preserveAspectRatio="none" role="img" aria-label="Charge power against state of charge"></svg>` : ''}</div></div></div>`; }).join('')}
        <div class="msr"><div class="row" style="align-items:flex-start;gap:10px"><span style="width:26px"></span><div style="flex:1"><div class="name" style="font-size:13px">Charge tariff</div><div class="hint" style="margin-top:2px">Price per charged kWh for the revenue figures.</div>
          <div class="msl"><span class="cap">Tariff</span><input type="range" min="0" max="200" step="5" value="${Math.round(rate * 100)}" data-ms="rate"><b class="num" data-ms-val="rate">€${(+rate).toFixed(2)} / kWh</b></div></div></div></div>
        <div class="msr"><div class="row" style="align-items:center;gap:10px"><span style="width:26px"></span><div style="flex:1"><div class="name" style="font-size:13px">Distance units</div><div class="hint" style="margin-top:2px">Display only; the model is unchanged.</div></div><div class="seg sm" id="unitSeg"><button data-u="km" class="${nm ? '' : 'on'}">km</button><button data-u="nm" class="${nm ? 'on' : ''}">NM</button></div></div></div>
        <div class="hint" style="margin-top:12px">Applies to every calculation.</div></div>
      <div class="btns"><button class="btn" data-ms="reset">Reset to defaults</button><span style="flex:1"></span><button class="btn p" data-modal="close">Done</button></div>`;
  }
  /** Charge power against state of charge for the current knee + floor (the classic's drawTaperCurve):
      full power to the knee, then an exponential roll-off toward the floor. Live sliders win over storage. */
  function drawTaper() {
    const svg = $('[data-ms-taper]'); if (!svg) return;
    const live = f => { const i = $(`input[data-ms=slider][data-key=chargeTaper][data-f=${f}]`); return i ? +i.value / 100 : null; };
    const st = (ST().loadAll().chargeTaper) || {};
    const thr = Math.max(0.05, Math.min(0.95, live('threshold') ?? st.threshold ?? 0.75)), floor = Math.max(0.02, Math.min(0.95, live('taperPower') ?? st.taperPower ?? 0.30));
    const W = 360, H = 104, mL = 40, mR = 12, mT = 24, mB = 20; const px = x => mL + x * (W - mL - mR), py = y => (H - mB) - y * (H - mT - mB);
    const pts = []; for (let i = 0; i <= 100; i++) { const soc = i / 100; const P = soc < thr ? 1 : Math.pow(floor, (soc - thr) / Math.max(1e-6, 1 - thr)); pts.push(px(soc).toFixed(1) + ',' + py(P).toFixed(1)); }
    let g = '';
    [0, 0.5, 1].forEach(v => { g += `<line x1="${mL}" y1="${py(v)}" x2="${W - mR}" y2="${py(v)}" stroke="#e2e2ea"/><text x="${mL - 6}" y="${(py(v) + 3).toFixed(1)}" font-size="9" text-anchor="end" fill="#63668a">${v * 100} %</text>`; });
    [[0, '0 %', 'start'], [0.5, '50 % SoC', 'middle'], [1, '100 %', 'end']].forEach(([v, t, an]) => { g += `<text x="${px(v)}" y="${H - 6}" font-size="9" text-anchor="${an}" fill="#63668a">${t}</text>`; });
    g += `<line x1="${px(thr).toFixed(1)}" y1="${py(0)}" x2="${px(thr).toFixed(1)}" y2="${py(1)}" stroke="#c4421f" stroke-dasharray="3 3"/><text x="${px(thr).toFixed(1)}" y="${mT - 8}" font-size="9" font-weight="600" text-anchor="${thr > 0.85 ? 'end' : 'middle'}" fill="#c4421f">knee ${Math.round(thr * 100)} %</text>`;
    g += `<path d="M${px(0)},${py(0)} L${pts.join(' L')} L${px(1)},${py(0)} Z" fill="rgba(50,50,110,.10)"/><polyline fill="none" stroke="#32326E" stroke-width="1.5" points="${pts.join(' ')}"/>`;
    g += `<text x="${mL - 6}" y="${mT - 8}" font-size="9" text-anchor="end" fill="#63668a">power</text>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = g;
  }
  /** `key`: the setting to bring into view (the "in practice" links open on the practice margin). */
  function open(key) { UI.modal.open(body()); drawTaper(); const t = key && $(`#modalBox [data-ms=toggle][data-key=${key}]`); if (t) { t.closest('.msr').scrollIntoView({ block: 'center' }); setTimeout(() => t.focus(), 40); } }   // after the dialog took focus
  function refresh() { if (!UI.modal.isOpen() || !$('#modalBox .ms')) return; const box = $('#modalBox'); const top = box.scrollTop; box.innerHTML = body(); box.scrollTop = top; drawTaper(); }
  /** Model settings that differ from the defaults: what the chip and the assumptions line count. */
  function changes() { if (!ST() || !ST().loadAll) return 0; const s = ST().loadAll(), D0 = ST().DEFAULTS || {}; return Object.keys(D0).filter(k => k !== 'wind' && k !== 'winter' && k !== 'smartCharging' && JSON.stringify(s[k]) !== JSON.stringify(D0[k])).length; }   // wind and winter (topbar) and smart charging (demand timeline) have their own controls
  const label = () => { const n = changes(); return n ? n + ' change' + (n > 1 ? 's' : '') : 'default'; };
  function badge() { const b = $('#modelState'); if (!b) return; b.textContent = label(); b.parentElement.setAttribute('aria-label', 'Model settings: ' + label()); }
  document.addEventListener('click', e => {
    if (e.target.closest('#setBtn')) { open(); return; }   // must precede the [data-ms] guard — the chip is not a [data-ms] element
    const t = e.target.closest('[data-ms]'); if (!t) return;
    if (t.dataset.ms === 'toggle') { const cur = ST().loadAll()[t.dataset.key] || {}; ST().save({ [t.dataset.key]: { enabled: !cur.enabled } }); refresh(); badge(); }
    if (t.dataset.ms === 'reset') { const prev = ST().loadAll(); ST().reset(); refresh(); badge(); UI.toast('Model settings reset to defaults', { label: 'Undo', run: () => { ST().save(prev); refresh(); badge(); } }); }
  });
  document.addEventListener('input', e => { const t = e.target; if (!t.dataset || !t.dataset.ms) return;
    if (t.dataset.ms === 'slider') { const F = FIELDS.find(f => f.key === t.dataset.key); const sl = F.sliders.find(x => x.f === t.dataset.f); const lbl = $(`[data-ms-val="${t.dataset.key}.${t.dataset.f}"]`); if (lbl) lbl.textContent = sl.show ? sl.show(+t.value) : t.value + ' ' + sl.unit; if (t.dataset.key === 'chargeTaper') drawTaper(); }
    if (t.dataset.ms === 'rate') { const lbl = $('[data-ms-val=rate]'); if (lbl) lbl.textContent = '€' + (+t.value / 100).toFixed(2) + ' / kWh'; } });
  document.addEventListener('change', e => { const t = e.target; if (!t.dataset || !t.dataset.ms) return;
    if (t.dataset.ms === 'slider') { const F = FIELDS.find(f => f.key === t.dataset.key); const sl = F.sliders.find(x => x.f === t.dataset.f); ST().save({ [t.dataset.key]: { [sl.f]: sl.to(+t.value) } }); const ex = $('[data-ms=example]'); if (ex) ex.textContent = example().replace(/<[^>]+>/g, ''); }
    if (t.dataset.ms === 'rate') ST().save({ chargeRate: { value: +t.value / 100 } }); });
  if (ST() && ST().subscribe) ST().subscribe(badge);
  document.addEventListener('DOMContentLoaded', badge);
  UI.settings = { open, badge, changes, label, FIELDS };
})();
