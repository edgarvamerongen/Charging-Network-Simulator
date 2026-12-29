/* CNS v2 — ui/winter.js: the two "what does it do in practice" factors on screen.
   1. UI.practice: the band next to the energy and travel figures while the practice margin is off, and what does not
      fit any more with it. The band is the engine run again under a temporary setting (CNSSettings.whatIf), kept per
      result / per network state, so a render never recomputes it.
   2. UI.winter: the Winter control in the topbar (CNSSettings.winter), in the style of Wind. */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, esc = UI.esc, fmt = UI.fmt, ST = () => window.CNSSettings;
  const ON = { practiceMargin: { enabled: true } }, pct = v => Math.round(v * 100);

  // ---- the practice band ----
  /** The margin as set, also while it is off (the band shows what it would do). */
  const margin = () => ST().whatIf(ON, () => ST().practiceMargin());
  const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
  /** The first leg that fits the usable battery on its own but not with the margin: { i, kwh, usable, more } or null. */
  function tightLeg(base, prac) {
    const over = prac.legs.filter((l, i) => l.overRange && !(base.legs[i] || {}).overRange); if (!over.length) return null;
    const l = over[0]; return { i: l.legIndex, from: l.fromIdent, to: l.toIdent, kwh: l.energyKwh, usable: prac.usable_kwh, more: over.length - 1 };
  }
  const _plan = new WeakMap();   // result profile → its band: a new result or setting makes a new profile
  /** The result's band: { m, kwh, min, tight, divert } or null (margin already on, or a training circuit, which is exempt). */
  function plan(prof) {
    if (!prof || prof.training || ST().practiceMargin().on) return null;
    if (_plan.has(prof)) return _plan.get(prof);
    const data = S.result || (S.prevLive && S.prevLive.result), p2 = data ? ST().whatIf(ON, () => UI.plan.profileOf(data)) : null;
    const b = p2 && { m: margin(), kwh: sum(p2.legs, l => l.energyKwh), min: p2.totals.travelMin, tight: tightLeg(prof, p2),
      divert: UI.planner ? UI.planner.legIssuesWith(ON).length > 0 : false };
    _plan.set(prof, b); return b;
  }
  const link = '<button type="button" class="lnk" data-prac title="What the practice margin is based on">in practice</button>';
  const upTo = t => `<div class="s prac num">up to ${t} ${link}</div>`;
  /** The line under the Energy and Travel figures of a result: the band, or that the figure includes the margin. */
  function energyLine(prof, kwh) {
    const m = ST().practiceMargin(); if (m.on) return prof.training || !m.pct ? '' : `<div class="s num">incl. ${pct(m.pct)} % margin</div>`;
    const b = plan(prof); return b && b.kwh >= kwh + 0.5 ? upTo(fmt.int(b.kwh)) : '';
  }
  function travelLine(prof, min) {
    const m = ST().practiceMargin(); if (m.on) return prof.training || !m.legMin ? '' : `<div class="s num">incl. ${fmt.r(sum(prof.legs, l => l.marginMin || 0))} min margin</div>`;
    const b = plan(prof); return b && b.min >= min + 0.5 ? upTo(fmt.min(b.min)) : '';
  }
  /** What would not fit any more, in plain words ('' when everything still does). */
  function planNote(prof) {
    const b = plan(prof); if (!b || !(b.tight || b.divert)) return '';
    const t = b.tight, one = prof.legs.length === 1, extra = `with ${pct(b.m.pct)} % extra `;
    const text = t ? `${extra}${one ? 'this leg' : `leg ${t.i + 1} (${esc(t.from)} → ${esc(t.to)})`} needs ${fmt.int(t.kwh)} of the ${Math.floor(t.usable + 1e-9).toLocaleString('en')} kWh usable${t.more ? `, and ${t.more} more ${fmt.pl(t.more, 'leg does', 'legs do')} not fit` : ''}.`
      : `${extra}${one ? 'this leg fits' : 'every leg fits'}, but not together with the reserve for a divert.`;
    return `<div class="prac-note num"><b>Tight in practice:</b> ${text}</div>`;
  }

  let _net = null;   // the last network band, with the state it belongs to
  /** The network's band per day, grid side: { m, kwh: {ident: kWh}, total, tight, full: Sets of trip ids } or null (margin on).
      `full`: a charge stops at a full battery, so what it adds is less than the margin. */
  function network(rows) {
    if (ST().practiceMargin().on || !rows.length) return null;
    const key = [ST().stamp(), localStorage.getItem('cns_folder'), localStorage.getItem('cns_airport_cfg')].join('¦');
    if (_net && _net.key === key) return _net.v;
    const D = window.CNSDemand, cfgs = D.loadCfg(), getTargetSoc = id => D.resolveTargetSoc(cfgs[id]), prof = t => CNSFlight.profileForTrip(t, { getTargetSoc });
    const v = { m: margin(), kwh: {}, total: 0, tight: new Set(), full: new Set() }, trips = {}, prac = {};
    rows.forEach(a => a.trips.forEach(t => { if (t.feasible !== false) trips[t.id] = t; }));
    const base = {}; Object.keys(trips).forEach(id => { base[id] = prof(trips[id]); });
    ST().whatIf(ON, () => {
      Object.keys(trips).forEach(id => { prac[id] = prof(trips[id]); if (base[id] && prac[id] && tightLeg(base[id], prac[id])) v.tight.add(id);
        if (prac[id] && prac[id].legs.some(l => l.energyKwh > prac[id].battery_kwh + 1e-9)) v.full.add(id); });
      rows.forEach(a => { v.kwh[a.ident] = sum(a.contribs, c => prac[c.t.id] ? (CNSFlight.chargeEnergyAt(prac[c.t.id], c) || 0) * D.flightsPerDay(c.t) : 0) * a.gridMul; v.total += v.kwh[a.ident]; });
    });
    _net = { key, v }; return v;
  }
  /** The line under an energy-per-day figure: of one airport row, or of the network without one. */
  function dayLine(rows, a) {
    const m = ST().practiceMargin();
    if (m.on) return m.pct && (a ? [a] : rows).some(r => r.trips.some(t => t.visit || t.tripType !== 'training')) ? `<div class="s prac num">incl. ${pct(m.pct)} % margin</div>` : '';
    const b = network(rows), kwh = b && (a ? b.kwh[a.ident] : b.total), now = a ? a.kwh : sum(rows, r => r.kwh);
    if (!b || (a ? [a] : rows).some(r => r.trips.some(t => b.full.has(String(t.id))))) return '';   // the band would fall short of its margin: dayNote says what does not fit
    return kwh >= now + 0.5 ? upTo(fmt.kwh(kwh)) : '';
  }
  const tripNote = (rows, t) => { const b = network(rows); return b && b.tight.has(String(t.id)) ? ' · tight in practice' : ''; };
  function dayNote(rows, a) {
    const b = network(rows); if (!b) return '';
    const list = [...new Set((a ? [a] : rows).flatMap(r => r.trips))].filter(t => b.tight.has(String(t.id))), v = list.filter(t => t.visit).length, n = list.length - v; if (!list.length) return '';
    const what = [n && `${n} ${fmt.pl(n, 'route has', 'routes have')} a leg that no longer fits the usable battery`, v && `${v} aircraft ${fmt.pl(v, 'type')} would be too far on one charge`].filter(Boolean).join(' and ');
    return `<div class="prac-note num"><b>Tight in practice:</b> with ${pct(b.m.pct)} % extra, ${what}.</div>`;
  }
  UI.practice = { plan, energyLine, travelLine, planNote, network, dayLine, dayNote, tripNote, tightLeg };
  document.addEventListener('click', e => { if (e.target.closest('[data-prac]')) UI.settings.open('practiceMargin'); });

  // ---- the Winter control ----
  const get = () => ST().loadAll().winter;
  const label = { winterSlow: v => v + ' % longer', winterLoss: v => v + ' %' };
  function sync() {
    const raw = get(), w = ST().whatIf({ winter: { enabled: true } }, () => ST().winter()), on = !!raw.enabled;   // the values in force, also while it is off
    $('#winterState').textContent = on ? 'on' : 'off';
    $('#winterBtn').classList.toggle('on', on);
    $('#winterOn').checked = on;
    [['winterSlow', w.chargeSlower], ['winterLoss', w.capacityLoss]].forEach(([id, v]) => { const i = $('#' + id); i.value = pct(v); i.disabled = !on; $('#' + id + 'V').textContent = label[id](pct(v)); });
  }
  const save = patch => { ST().save({ winter: patch }); sync(); };   // the settings subscription re-plans the route and the network
  const show = open => { $('#winterDd').classList.toggle('open', open); $('#winterBtn').setAttribute('aria-expanded', String(open)); };
  document.addEventListener('click', e => {
    if (e.target.closest('#winterBtn')) { show($('#winterBtn').getAttribute('aria-expanded') !== 'true'); return; }   // not a class toggle: palette.js has just closed every menu
    if (!$('#winterDd').contains(e.target)) show(false);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#winterDd').classList.contains('open')) { show(false); $('#winterBtn').focus(); } });
  document.addEventListener('input', e => { if (label[e.target.id]) $('#' + e.target.id + 'V').textContent = label[e.target.id](+e.target.value); });
  document.addEventListener('change', e => { const t = e.target;
    if (t.id === 'winterOn') save({ enabled: t.checked });
    if (t.id === 'winterSlow') save({ chargeSlower: +t.value / 100 });
    if (t.id === 'winterLoss') save({ capacityLoss: +t.value / 100 }); });
  ST().subscribe(sync);   // Model settings › Reset and an opened share link change it too
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sync); else sync();
  UI.winter = { sync };
})();
