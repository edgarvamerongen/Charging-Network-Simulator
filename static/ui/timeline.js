/* CNS v2 — ui/timeline.js: the demand timeline drawer, rendered from CNSScheduler's day.
   Airport lanes = the rotations touching an airport (its charges highlighted, waits striped);
   fleet lanes = the scheduler's aircraft lanes. Load row = charging power over the day, taper included (CNSScheduler.loadCurve), on a kW axis.
   Take-offs are automatic (the scheduler places them) until dragged: a drag FIXES one (CNSScheduler.setTakeoff),
   as the classic Gantt does, and a double-click hands it back to automatic placement. */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, $$ = UI.$$, esc = UI.esc;
  const D = () => window.CNSDemand, SC = () => window.CNSScheduler;
  const H0 = 360, H1 = 1380, SPAN = H1 - H0;            // 06:00 – 23:00 (scheduler DAY_END)
  const pct = m => Math.max(0, Math.min(100, (m - H0) / SPAN * 100)), w = m => Math.max(.4, m / SPAN * 100);
  let px = 0;   // pixels per minute of the chart as it is now (render): 240 px go to the label column, its gap and the padding
  const clock = CNSUnits.fmtClock;   // units.js:45 — one hh:mm formatter (rounds the WHOLE minute, so 07:59.7 reads 08:00, not 07:60)
  const gridMul = () => (window.CNSSettings && CNSSettings.gridDemandFactor) ? CNSSettings.gridDemandFactor() : 1;
  /** Grid-side coincident peak, taper included (CNSScheduler.loadCurve): at `ident`, or the whole network. */
  const peakKw = ident => (ident ? SC().summary(ident).peakKw || 0 : SC().loadCurve(null).peakKw) * gridMul();
  /** A round axis top ≥ v (1, 2, 2.5 or 5 × 10ⁿ steps, as the PDF's load curve). */
  const niceMax = v => { if (!(v > 0)) return 1; const raw = v / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw - 1e-9); return Math.ceil(v / step - 1e-9) * step; };
  /** The load row: charging power over the day on a kW axis. An isolated airport's axis tops at its installed
      chargers, so a full strip reads as every charger drawing full power. */
  function loadRow(foc, R, bare) {
    const gm = gridMul(), lc = SC().loadCurve(foc || null), peak = lc.peakKw * gm, H = 52;
    const inst = foc ? ((R.find(a => a.ident === foc) || {}).fleet || []).reduce((s, c) => s + (+c.power_kw || 0), 0) * gm : 0;
    // Smart charging: the grid limit as a line, and the unmanaged demand behind the curve; what shows above
    // the curve is the demand the limit shaved (moved later in the day as longer charges).
    // Time windows at the airport take over: a step line and price bands (ui/windows.js).
    const sm = SC().smartAt ? SC().smartAt(foc || null) : null, win = foc && UI.windows ? UI.windows.onChart(foc, inst, !!(sm && sm.enabled)) : null;
    const lim = foc && sm && sm.enabled && !win ? sm.limitKw : null, moved = !!win && sm.enabled && sm.slowed + sm.unfinished > 0;   // a window can cut the curve and leave the peak
    const lower = sm && sm.enabled && sm.limited.length && (!foc || lim || moved) && sm.freePeakKw * gm > peak + 0.5, shaved = lower || moved;
    const free = shaved ? SC().loadCurve(foc || null, { free: true }) : null, freePeak = free ? free.peakKw * gm : 0;
    const most = Math.max(peak, freePeak, lim || 0, win ? win.most : 0);
    const top = inst >= most - 1e-6 && inst > 0 ? inst : niceMax(most), pk = UI.fmt.prefixFor([top]);
    const X = t => Math.max(0, Math.min(SPAN, t - H0)).toFixed(1), Y = kw => (H - kw * gm / top * (H - 1)).toFixed(2);
    const area = pts => { let d = `M0 ${H}`, prev = 0; pts.forEach(p => { d += `L${X(p.t)} ${Y(prev)}L${X(p.t)} ${Y(p.kw)}`; prev = p.kw; }); return d + `L${SPAN} ${Y(prev)}L${SPAN} ${H}Z`; };
    const d = area(lc.pts);
    const at = v => `bottom:${(v / top * (H - 1)).toFixed(1)}px`, q = v => UI.fmt.as(v, pk, 'W');
    const yax = `<i class="yg" style="${at(top)}"></i><i class="yg" style="${at(top / 2)}"></i><span class="yl" style="${at(top)}">${q(top).n} ${q(top).u}</span><span class="yl" style="${at(top / 2)}">${q(top / 2).n}</span><span class="yl z" style="bottom:0">0</span>`;
    const limLine = lim ? `<i class="glim-l" style="${at(lim)}"><span>grid limit ${UI.fmt.kw(lim)}</span></i>` : '';
    const on = win ? win.draw({ h0: H0, h1: H1, top, H, px }) : { svg: '', html: '' };
    const sub = lower ? `peak ${UI.fmt.kw(peak)}<span class="was">${UI.fmt.kw(freePeak)} unmanaged</span>` : `peak ${UI.fmt.kw(peak)}`;
    const svg = `<svg viewBox="0 0 ${SPAN} ${H}" preserveAspectRatio="none">${free ? `<path class="free" d="${area(free.pts)}"/><path class="mask" d="${d}"/>` : ''}<path d="${d}"/>${on.svg}</svg>`;
    return { peak, freePeak, html: `<div class="grow load${lower ? ' shaved' : ''}${win && win.priced ? ' priced' : ''}"><div class="lab">${foc ? esc(foc) + ' load' : 'Network load'}<small>${sub}</small></div><div class="track">${bare}${yax}${svg}${limLine}${on.html}</div></div>` };
  }
  const fixTick = (rot, t) => rot.own ? `<i class="fix" style="left:${pct(rot.takeoff + (t.visit ? inMin(rot) : 0))}%"></i>` : '';   // a fixed take-off, marked where it leaves; a visit's fixed landing where it lands
  /** A charge shows its label whole or not at all: it has to fit before the hatching of `slow` minutes and before 23:00. */
  const fits = (kind, start, dur, label, slow) => dur / SPAN * 100 > 5 && (!kind.startsWith('chg') || Math.min(dur - (slow || 0), H1 - start) * px >= String(label || '').length * 5.8 + 8);
  const blk = (kind, start, dur, label, title, extra, inner, slow) => { if (start < H0) { dur = Math.max(0, start + dur - H0); start = H0; }   // a visit can take off before the chart starts
    return `<div class="blk ${kind}" style="left:${pct(start)}%;width:${w(dur)}%" title="${esc(title || '')}" ${extra || ''}>${fits(kind, start, dur, label, slow) ? esc(label || '') : ''}${inner || ''}</div>`; };
  /** Expected traffic is spread and moved by its LANDING: the minutes from take-off to landing, for the drag. */
  const inMin = rot => rot.phases.filter(p => p.kind === 'fly').reduce((s, p) => s + p.dur, 0);
  const flyIn = (t, rot) => t.visit ? ` data-in="${inMin(rot)}"` : '';
  /** A charge the grid limit slowed: its added minutes hatched at the end of the block, and named in the tooltip. */
  let anySlow = false;
  const slowI = ph => { if (!(ph.slow >= 0.5) || !(ph.dur > 0)) return ''; anySlow = true; return `<i class="sl" style="width:${Math.min(100, ph.slow / ph.dur * 100).toFixed(1)}%"></i>`; };
  const slowT = ph => ph.short > 0 ? ` · cannot finish, ${UI.fmt.ekwh(ph.short)} short: the grid limit leaves too little power` : ph.slow >= 0.5 ? ` · +${Math.round(ph.slow)} min, sharing the grid limit (average ${UI.fmt.kw(avgKw(ph))})` : '';
  /** What a charge really drew on average: below the charger's rating when it shared a grid limit. */
  const avgKw = ph => ph.dur > 0 && ph.energy > 0 ? (ph.energy - (ph.short || 0)) / (ph.dur / 60) : ph.power;
  const kwLabel = ph => ph.power ? (ph.slow >= 0.5 ? '~' + UI.fmt.kw(avgKw(ph)) : UI.fmt.kw(ph.power)) : '';
  const smartSub = ident => { const sm = SC().smartAt ? SC().smartAt(ident) : null; return sm && sm.enabled && sm.addedMin >= 0.5 ? ` · smart charging +${UI.fmt.min(sm.addedMin)} charging` : ''; };
  /** The header switch: on/off for every grid limit at once; quiet (and says why) while no airport has one. */
  function smartSwitch() {
    const b = $('#smartSw'); if (!b || !SC() || !SC().smartAt) return;
    const st = window.CNSSettings ? CNSSettings.loadAll().smartCharging : { enabled: false }, n = Object.keys((D() ? D().loadCfg() : {})).filter(k => +((D().loadCfg()[k] || {}).gridLimitKw) > 0 || (window.CNSTariff && CNSTariff.hasLimit(D().loadCfg()[k]))).length;
    b.querySelector('.sw').classList.toggle('on', !!st.enabled); b.classList.toggle('idle', !n); b.setAttribute('aria-checked', String(!!st.enabled));
    b.title = !n ? 'Smart charging shares an airport\'s grid limit between its charges. Set a grid limit on an airport card to use it.'
      : `Smart charging ${st.enabled ? 'on' : 'off'}: ${n} airport${n === 1 ? '' : 's'} with a grid limit. ${st.enabled ? 'Charges there share the limit.' : 'Limits are not applied.'}`;
  }
  function render() {
    smartSwitch();
    const folder = D() ? D().loadFolder() : []; const R = UI.network ? UI.network.rows() : [];
    const foc = S.filter && R.find(a => a.ident === S.filter) ? S.filter : '';
    const chip = $('#focChip'); chip.hidden = !foc; if (foc) chip.innerHTML = `${esc(foc)} ${esc(UI.shortName((UI.byId()[foc] || {}).name || foc))} <svg class="ic" style="width:12px;height:12px"><use href="#i-x"/></svg>`;
    anySlow = false; px = Math.max(0, $('#gantt').clientWidth - 240) / SPAN;
    const ticks = []; for (let m = H0; m < H1; m += 120) ticks.push(`<div class="tick" style="left:${pct(m)}%"><span>${clock(m)}</span></div>`);
    const bare = ticks.map(t => t.replace(/<span>.*?<\/span>/, '')).join('');
    let rows = `<div class="grow axis"><div class="lab"></div><div class="track">${ticks.join('')}</div></div>`, lanes = 0, anyWait = false;
    let laneN = 0; const zebra = () => (laneN++ % 2) ? ' alt' : '';   // banded lanes: a wide network is unreadable without them
    if (!folder.length || !SC()) { rows += `<div class="empty">Add a route to the network to see its charging sessions on the day.</div>`; $('#drawerSub').textContent = 'no flights yet'; }
    else {
      const g = SC().runGlobal(); const load = loadRow(foc, R, bare), netPeak = load.peak; const flights = folder.reduce((s, t) => s + (+D().flightsPerDay(t) || 0), 0);
      rows += load.html;
      // The selection decides the view (no lane or departures switches). Nothing isolated: every aircraft once,
      // grouped under its home base (the route's origin). An airport isolated: the aircraft that use it, with
      // charging here vs elsewhere and the waits at other airports.
      const grp = a => `<div class="grow grp"><div class="lab"><button data-act="focus" data-ap="${esc(a.ident)}" title="Isolate ${esc(a.ident)}">${esc(a.ident)}</button><small>${esc(UI.shortName(a.name))} · peak ${UI.fmt.kw(peakKw(a.ident))}</small></div><div class="track">${bare}</div></div>`;
      const lab = (t, L) => `<div class="lab" data-trip="${esc(t.id)}" role="button" tabindex="0" title="${t.visit ? 'Edit the expected traffic here' : 'Open this route in Plan'}">${esc(UI.planeShort(t.planeName))}${L.planeTotal > 1 ? ' ' + L.planeIdx : ''}<small>${t.visit ? 'Visit · ' + UI.fmt.dist(+t.trainingRangeKm || 0) : esc(t.originIdent) + ' → ' + esc(t.destIdent)}</small></div>`;
      if (!foc) {
        const byBase = new Map(); g.lanes.forEach(L => { const k = L.trip.originIdent; if (!byBase.has(k)) byBase.set(k, []); byBase.get(k).push(L); });
        const order = [...R.map(a => a.ident).filter(k => byBase.has(k)), ...[...byBase.keys()].filter(k => !R.some(a => a.ident === k))];
        order.forEach(k => { const a = R.find(x => x.ident === k) || { ident: k, name: (UI.byId()[k] || {}).name || k }; rows += grp(a); lanes++;
          byBase.get(k).forEach(L => { const t = L.trip; const blocks = L.rotations.map((rot, n) => { const hd = `data-drag="${esc(t.id)}:${L.schedSlot != null ? L.schedSlot : n}" data-takeoff="${rot.takeoff}" data-fixed="${rot.fixed ? 1 : 0}"${flyIn(t, rot)}`; return fixTick(rot, t) + rot.phases.map(ph => { if (ph.kind === 'charge' && ph.wait > 0) { anyWait = true; } return (ph.kind === 'charge' && ph.wait > 0 ? blk('wait', ph.start - ph.wait, ph.wait, '', `Waits ${Math.round(ph.wait)} min for a charger at ${ph.ident}`, hd) : '') + blk(ph.kind === 'fly' ? 'fly' : 'chg', ph.start, ph.dur, ph.kind === 'fly' ? (t.visit ? '' : (ph.label || '').replace(/^Fly (to|back to) /, '→ ')) : (ph.ident || ''), `${ph.label || ph.kind} · ${clock(ph.start)}–${clock(ph.start + ph.dur)}${ph.power ? ' · ' + Math.round(ph.power) + ' kW' : ''}${slowT(ph)}`, hd, ph.kind === 'charge' ? slowI(ph) : '', ph.slow); }).join(''); }).join('');
            rows += `<div class="grow sub${zebra()}">${lab(t, L)}<div class="track">${bare}${blocks}</div></div>`; lanes++; }); });
        $('#drawerSub').textContent = `${g.lanes.length} aircraft · ${R.length} airport${R.length === 1 ? '' : 's'} · ${UI.visits.counts(folder, flights)} · peak load ${UI.fmt.kw(netPeak)}${smartSub(null)}`;
      } else {
        const a = R.find(x => x.ident === foc), rl = SC().rotationsAt(foc);
        if (rl.length) { rows += grp(a); lanes++; }
        rl.forEach(L => { const t = L.trip; const blocks = L.rotations.map((rot, k) => { const handle = () => `data-drag="${esc(t.id)}:${L.schedSlot != null ? L.schedSlot : k}" data-takeoff="${rot.takeoff}" data-fixed="${rot.fixed ? 1 : 0}"${flyIn(t, rot)}`;   // every block of the strip drags the rotation
          return fixTick(rot, t) + rot.phases.map(ph => { const st = rot.takeoff + ph.start;
            if (ph.kind === 'wait') { anyWait = true; return blk('wait', st, ph.dur, '', ph.label, handle()); }
            if (ph.kind === 'waitElsewhere') return blk('wait away', st, ph.dur, '', ph.label, handle());
            if (ph.kind === 'fly') return blk('fly', st, ph.dur, t.visit ? '' : (ph.label || '').replace(/^Fly (to|back to) /, '→ '), `${ph.label} · ${clock(st)}–${clock(st + ph.dur)}`, handle());
            return blk(ph.atX ? 'chg' : 'chg away', st, ph.dur, ph.atX ? kwLabel(ph) : '', `${ph.label} · ${clock(st)}–${clock(st + ph.dur)}${ph.power ? ' · ' + UI.fmt.kw(ph.power) : ''}${slowT(ph)}`, handle(), slowI(ph), ph.slow); }).join(''); }).join('');
          rows += `<div class="grow sub${zebra()}">${lab(t, L)}<div class="track">${bare}${blocks}</div></div>`; lanes++; });
        const nCh = (a.fleet || []).length;
        $('#drawerSub').textContent = `${rl.length} aircraft · ${nCh} ${UI.fmt.pl(nCh, 'charger')} · peak ${UI.fmt.kw(netPeak)}${smartSub(foc)}`;
      }
    }
    const nFix = folder.length && SC() ? SC().fixedCount(foc) : 0;   // what the user fixed, here when an airport is isolated
    // With no airport isolated there is no "here": one charge colour, one legend entry.
    const chgKey = !foc ? '<span><i class="c"></i>Charging</span>' : '<span><i class="c"></i>Charging here</span><span><i class="a"></i>Charging elsewhere</span>';
    $('#gantt').innerHTML = rows + `<div class="glegend">${chgKey}${anySlow ? '<span><i class="c sl"></i>Slowed by the grid limit</span>' : ''}${anyWait ? '<span><i class="w"></i>Waiting for a charger</span>' : ''}<span><i></i>Flying</span>${nFix ? `<span><i class="fx"></i>${!folder.some(t => t.visit) ? 'Fixed take-off' : UI.visits.only(folder) ? 'Fixed landing' : 'Fixed take-off or landing'}<button class="lnk" data-act="releaseAll">Release ${nFix === 1 ? '' : 'all '}${nFix}</button></span>` : ''}<span style="margin-left:auto">Drag to ${UI.visits.only(folder) ? 'move a landing' : 'fix a take-off'} · double-click to release</span></div>`;
    // Fit the drawer to what it holds (measured, not estimated per row), up to 60 % of the window; past that it scrolls.
    const gEl = $('#gantt'), hh = gEl.style.height; gEl.style.height = 'auto'; const need = gEl.offsetHeight; gEl.style.height = hh;
    $('#drawer').style.setProperty('--drawer-h', Math.min(Math.round(window.innerHeight * 0.6), 36 + need + 1) + 'px');
  }
  let resized = null; window.addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(render, 150); });   // which labels fit depends on the width
  // ---- drag a rotation → fixed take-off; double-click → back to automatic (each with an Undo) ----
  const changed = () => { UI.folderChanged(); UI.render(); };
  const undo = prev => ({ label: 'Undo', run: () => { try { if (prev == null) localStorage.removeItem('cns_schedule'); else localStorage.setItem('cns_schedule', prev); } catch (e) { /* private mode */ } changed(); } });
  let drag = null;
  document.addEventListener('pointerdown', e => { const b = e.target.closest('.blk[data-drag]'); if (!b) return; const track = b.parentElement; drag = { key: b.dataset.drag, takeoff: +b.dataset.takeoff, fly: +b.dataset.in || 0, x0: e.clientX, wpx: track.getBoundingClientRect().width, el: b }; b.setPointerCapture(e.pointerId); e.preventDefault(); });
  document.addEventListener('pointermove', e => { if (!drag) return; const dm = (e.clientX - drag.x0) / drag.wpx * SPAN; drag.el.style.transform = `translateX(${(e.clientX - drag.x0)}px)`; drag.dm = dm; });
  document.addEventListener('pointerup', e => { if (!drag) return; const d = drag; drag = null; d.el.style.transform = '';
    // A plain click is not a drag: below the dead zone nothing is written, re-rendered or toasted (the classic
    // Gantt, static/scheduler.js:761-780, gives no feedback on a click either).
    if (Math.abs(d.dm || 0) < 2.5) return;
    // `at` is what moves: the take-off, or for a visit its landing (which may be as early as the chart starts).
    const [tripId, k] = d.key.split(':'); const at = Math.max(d.fly ? H0 : H0 + 60, Math.min(H1, Math.round((d.takeoff + d.fly + d.dm) / 5) * 5)), nt = at - d.fly;
    try { const prev = localStorage.getItem('cns_schedule'); SC().setTakeoff(tripId, +k, nt); changed(); UI.toast(`${d.fly ? 'Landing' : 'Take-off'} fixed at ${clock(at)}`, undo(prev)); } catch (err) { console.warn('[v2] reschedule failed', err); }
  });
  document.addEventListener('dblclick', e => { const b = e.target.closest('#gantt .blk[data-drag]'); if (!b) return;
    const [tripId, k] = b.dataset.drag.split(':'), fixed = b.dataset.fixed === '1', at = +b.dataset.takeoff, fly = +b.dataset.in || 0, what = fly ? 'Landing' : 'Take-off', prev = localStorage.getItem('cns_schedule');
    SC().setTakeoff(tripId, +k, fixed ? null : at); changed(); UI.toast(fixed ? what + ' released' : `${what} fixed at ${clock(at + fly)}`, undo(prev)); });
  const openLane = e => { const lab = e.target.closest && e.target.closest('#gantt .lab[data-trip]'); if (!lab) return false; UI.plan.openTrip(lab.dataset.trip); return true; };
  document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && openLane(e)) e.preventDefault(); });
  document.addEventListener('click', e => { if (openLane(e)) return; const t = e.target.closest('#smartSw,#focChip,#drawerHead,#gantt [data-act=releaseAll]'); if (!t) return;
    if (t.id === 'smartSw') { const on = CNSSettings.loadAll().smartCharging.enabled; CNSSettings.save({ smartCharging: { enabled: !on } }); UI.toast(`Smart charging ${on ? 'off: grid limits not applied' : 'on'}`); return; }
    if (t.dataset.act === 'releaseAll') { const prev = localStorage.getItem('cns_schedule'); SC().releaseAll(D().computeAirports()[S.filter] ? S.filter : ''); changed(); UI.toast(D().loadFolder().some(t => t.visit) ? 'Fixed times released' : 'Take-offs released', undo(prev)); return; }
    if (t.id === 'focChip') { S.filter = ''; S.openAp = {}; UI.render(); UI.map.drawNet(); UI.map.fitNet(); return; }
    if (t.id === 'drawerHead' && !e.target.closest('button')) $('#drawer').classList.toggle('open'); });
  UI.timeline = { render, peak: ident => (SC() ? peakKw(ident) : 0) };   // grid side, coincident
})();
