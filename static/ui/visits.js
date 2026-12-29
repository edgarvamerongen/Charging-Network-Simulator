/* CNS v2 — ui/visits.js: expected traffic, charging demand without routes. An airport knows how many aircraft to
   expect, not where they come from: a VISIT lands after so many km, charges here to full and leaves. It is saved as
   a trip with tripType 'training' + visit:true (one airport), so the engine, the day, sharing and the exports treat
   it like any other; this file holds the dialog, the airport card's Visits list and the search for the number of
   chargers (network.js draws it). */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, $$ = UI.$$, esc = UI.esc, fmt = UI.fmt;
  const D = () => window.CNSDemand, SC = () => window.CNSScheduler, ST = () => window.CNSSettings;
  const MAX_DAY = 200;   // the scheduler flies at most 200 of one trip a day (MAX_INSTANCES_PER_DAY)
  const SPREAD = {
    even: ['Spread over the day', 'Landings evenly between 08:00 and 20:00.', 12 * 60],
    peaks: ['Two peaks', 'Half land between 08:00 and 10:30, half between 16:00 and 18:30.', 150],
    auto: ['Automatic', 'From 07:00, each aircraft lands when its charger is free.', 16 * 60] };
  const EXAMPLE = [['vaeridion', 1], ['beta_plane', 3], ['pipistrel_velis', 10]];
  const hasBattery = p => +p.battery_kwh > 0 && +p.range_km > 0;
  const planes = () => UI.PLANES.filter(hasBattery);
  const planeOf = id => UI.PLANES.find(p => p.id === id);
  const onSite = id => !!window.CNSSites && CNSSites.isSite(id);   // a charger that stands at the airport (sites.js)
  const visitsAt = ident => D().loadFolder().filter(t => t.visit && t.originIdent === ident);
  const num1 = v => v % 1 ? v.toFixed(1) : String(v);
  const perDay = t => +D().flightsPerDay(t) || 0;   // a number, whatever a stored trip holds
  const perDayText = v => { v = +v.toFixed(6); return `${num1(v)} visit${v === 1 ? '' : 's'} / day`; };

  // ---- one visit ----
  /** Catalog name with its maker; two rows that would read the same get their propulsion too. */
  function planeLabel(p) {
    const name = q => `${q.oem && !String(q.name).startsWith(q.oem) ? q.oem + ' ' : ''}${q.name}`;
    return name(p) + (planes().some(q => q.id !== p.id && name(q) === name(p)) && p.propulsion ? ` · ${p.propulsion}` : '');
  }
  /** The aircraft's own default charger; without one, the smallest that fills it in about an hour (never more than
      it accepts, if a unit that small does it), else the strongest there is. */
  function chargerFor(p) {
    const own = UI.CHARGERS.find(c => c.id === p.default_charger_id); if (own) return own;
    const want = Math.min(+p.battery_kwh || 0, +p.max_charge_kw || Infinity), up = UI.CHARGERS.slice().sort((a, b) => a.power_kw - b.power_kw);
    return up.find(c => c.power_kw >= want) || up[up.length - 1];
  }
  const profile = (p, km) => CNSFlight.simulateTrip(p, [{ ident: '', name: '', lat: 0, lon: 0 }], { tripType: 'training', visit: true, trainingRangeKm: km, getChargerKw: () => (chargerFor(p) || {}).power_kw || 0 });
  const reachKm = p => profile(p, 0).availRangeKm;   // the farthest it can come from at the current settings
  /** A first guess for the distance flown before landing: 60 % of the reach, a round number in the user's unit. */
  function defaultKm(p) {
    const v = fmt.km(reachKm(p) * 0.6), step = v >= 100 ? 10 : v >= 25 ? 5 : 1, back = fmt.km(1);
    return Math.max(step, Math.round(v / step) * step) / back;
  }
  function makeTrip(ap, row, spread, id) {
    const p = planeOf(row.planeId), c = chargerFor(p) || {}, at = { Ident: ap.ident, Name: ap.name, Lat: +(ap.latitude_deg ?? ap.lat), Lon: +(ap.longitude_deg ?? ap.lon) };
    const t = { id, visit: true, tripType: 'training', trainingRangeKm: row.km, spread, fleetMode: 'separate', rule: 'site' };   // on the chargers that stand here (demand.js)
    if (row.at) t.chargerAt = { [ap.ident]: row.at };
    ['origin', 'dest'].forEach(k => Object.keys(at).forEach(f => { t[k + f] = at[f]; }));
    Object.assign(t, { planeId: p.id, planeName: p.name, planeSvg: p.svg, battery: p.battery_kwh, range_km: p.range_km, speed_kmh: p.speed_kmh,
      chargerId: c.id, chargerName: c.name, chargerPower: c.power_kw, freqN: row.n, freqUnit: row.per, multiLeg: false, stops: [] });
    return CNSRecompute.recomputeFlight(t, {});
  }
  const tooFar = p => `Too far on one charge: at most ${Math.floor(fmt.km(reachKm(p))).toLocaleString('en')} ${fmt.ukm()}`;

  // ---- what the network view prints ----
  /** "5 flights / day · 14 visits / day", without the part that is not there. */
  function counts(trips, flights) {
    const v = trips.filter(t => t.visit), vd = v.reduce((s, t) => s + perDay(t), 0), fd = v.length ? +(flights - vd).toFixed(6) : flights;
    const parts = v.length < trips.length || !v.length ? [`${num1(fd)} flight${fd === 1 ? '' : 's'} / day`] : [];
    if (v.length) parts.push(perDayText(vd).replace(/ /g, '\u00a0'));   // a narrow header breaks between the parts
    return parts.join(' · ');
  }
  /** The same with the number of routes in front: "2 routes · 5 flights / day · 14 visits / day". */
  const tally = (trips, flights) => { const n = trips.filter(t => !t.visit).length; return (n || !trips.length ? `${n} route${n === 1 ? '' : 's'} · ` : '') + counts(trips, flights); };
  /** What one number per day counts at an airport: visits, flights, or aircraft where it has both. */
  const unit = (trips, n) => only(trips) ? fmt.pl(n, 'visit') : trips.some(t => t.visit) ? 'aircraft' : fmt.pl(n, 'flight');
  /** What the header adds when a distance no longer fits one charge at the current settings: those visits are in the
      count, not in the energy, the peak or the revenue, so a worse day must not read as less demand. */
  const tooFarNote = trips => { const v = trips.filter(t => t.visit), sum = l => l.reduce((s, t) => s + perDay(t), 0), n = sum(v.filter(t => t.feasible === false)); return n ? `<div class="vis-far">${num1(+n.toFixed(1))} of ${num1(+sum(v).toFixed(1))} visits too far on one charge: not in these figures</div>` : ''; };
  /** "2 routes and 14 visits / day": what a shared build brought back. */
  const restored = trips => { const v = trips.filter(t => t.visit), r = trips.length - v.length; return [r || !v.length ? `${r} route${r === 1 && v.length ? '' : 's'}` : '', v.length ? perDayText(v.reduce((s, t) => s + perDay(t), 0)) : ''].filter(Boolean).join(' and '); };
  const only = trips => trips.length > 0 && trips.every(t => t.visit);
  /** What a set of trips is made of: "2 routes", "visits", "2 routes and visits" (the ledger row, the toasts). */
  const rowText = trips => { const v = trips.some(t => t.visit), r = trips.filter(t => !t.visit).length; return [r || !v ? `${r} route${r === 1 ? '' : 's'}` : '', v ? 'visits' : ''].filter(Boolean).join(' and '); };
  /** An isolated airport without visits: the way to add them. */
  const addHtml = a => S.filter === a.ident && !a.trips.some(t => t.visit) ? `<div class="lbl vis-add"><span class="cap">Visits</span><button class="lnk" data-act="visits" data-ap="${esc(a.ident)}">Add expected traffic</button></div>` : '';
  /** The Visits list on the airport card (`R`: all rows, for what the practice margin puts out of reach). */
  function paneHtml(a, R) {
    const list = a.contribs.filter(c => c.t.visit).map(c => c.t);
    if (!list.length) return '';
    const sp = [...new Set(list.map(t => t.spread))];
    return `<div class="lbl" style="margin-top:12px"><span class="cap">Visits</span><span class="vis-lnks"><button class="lnk" data-act="visits" data-ap="${esc(a.ident)}">Edit traffic</button>${only(a.trips) ? `<button class="lnk" data-act="replay" data-ap="${esc(a.ident)}">View on map</button>` : ''}</span></div>
      ${list.map(t => { const p = planeOf(t.planeId) || t, bad = t.feasible === false, wk = t.freqUnit === 'week', tight = R && !bad ? UI.practice.tripNote(R, t).replace(/ in /, '\u00a0in\u00a0') : '';   // kept together where the row wraps
        return `<div class="fl ${bad ? 'bad' : ''}"><button class="t" data-act="visits" data-ap="${esc(a.ident)}" title="Edit the expected traffic at ${esc(a.ident)}"><span class="r">${esc(p.oem && hasBattery(p) ? planeLabel(p) : t.planeName)}</span><small${tight ? ' class="wrap"' : ''}>${bad ? esc(tooFar(p)) : `${fmt.dist(+t.trainingRangeKm || 0)} flown before landing · ${fmt.ekwh((t.legEnergy || 0) * (a.gridMul || 1))} each${tight}`}</small></button>
        <span class="mu num freq vis-f"><input type="number" min="1" max="${wk ? MAX_DAY * 7 : MAX_DAY}" value="${esc(t.freqN)}" data-act="tripFreq" data-id="${esc(t.id)}" aria-label="Visits per ${wk ? 'week' : 'day'}, ${esc(t.planeName)}"><button class="u" data-act="visitUnit" data-id="${esc(t.id)}" title="Per ${wk ? 'week' : 'day'}, click for per ${wk ? 'day' : 'week'}">/${wk ? 'wk' : 'day'}</button></span>
        <button class="rm" data-act="rm" data-id="${esc(t.id)}" title="Remove" aria-label="Remove ${esc(t.planeName)}"><svg class="ic"><use href="#i-x"/></svg></button></div>`; }).join('')}
      <div class="hint vis-when">${sp.length === 1 && SPREAD[sp[0]] ? SPREAD[sp[0]][1] : 'Landing times differ per aircraft.'}</div>`;
  }

  // ---- how many chargers ----
  // Fixed landings queue, so the wait is real. From the chargers there are today the search adds the kind that keeps
  // aircraft waiting longest until the wait fits, or drops the ones nobody misses. One of each kind that is made for
  // an aircraft landing here stays: a two-seater must not end up on a megawatt unit, nor the other way round.
  // Steady landings make the queue grow evenly, so the longest wait tells about how many are short: that skips
  // most of the steps.
  const kw = id => +((window.CHARGERS_BY_ID || {})[id] || {}).power_kw || 0;
  const plus = (ids, id, k) => { const i = ids.lastIndexOf(id) + 1 || ids.length; return [...ids.slice(0, i), ...new Array(k).fill(id), ...ids.slice(i)]; };
  const minus = (ids, id, k) => { const i = ids.lastIndexOf(id) + 1; return ids.filter((_, j) => j >= i || j < i - (k || 1)); };
  function dayAt(ident) {
    const g = SC().runGlobal(), pool = g.pools[ident] || []; let maxWait = 0, queue = 0, end = 0, busy = 0, worst = null, slow = null, longest = 0; const use = {}, most = {}, cfg = D().loadCfg()[ident];
    const tied = t => !!t.chargerOverride || (D().byRule(t) && D().chargerAt(t, ident, cfg).why === 'chosen');   // to a charger the user chose: another one is no help
    g.lanes.forEach(L => L.rotations.forEach(rot => rot.phases.forEach((ph, i) => { if (ph.kind !== 'charge' || ph.ident !== ident || !(ph.dur > 0)) return;
      const w = L.trip.visit ? ph.wait || 0 : ph.queue || 0;   // a route leaves later instead of waiting: its queue counts, as elsewhere
      queue += w; busy += ph.dur; end = Math.max(end, ph.start + ph.dur);
      const bays = ph.bays || (rot.plannedBays || [])[i] || [], at = Math.max(0, ...bays.map(b => (pool[b] || {}).power || 0));   // under a grid limit the plan holds the chargers
      use[at] = (use[at] || 0) + ph.dur; if (kw(L.trip.chargerId) <= at && !(most[at] && most[at].dur > ph.dur)) most[at] = { dur: ph.dur, L };
      if (ph.dur > longest + 1e-6 && kw(L.trip.chargerId) > at && !tied(L.trip)) { slow = L.trip.chargerId; longest = ph.dur; }
      if (w > maxWait + 1e-6) { worst = { kw: at, spread: L.trip.visit ? L.trip.spread : null, own: tied(L.trip) ? '' : L.trip.chargerId, plane: L.plane }; maxWait = w; } })));
    if (!worst) { const k = Object.keys(use).sort((x, y) => use[y] / pool.filter(b => b.power === +y).length - use[x] / pool.filter(b => b.power === +x).length)[0], m = most[k]; worst = { kw: +k || 0, spread: null, own: m && m.L.trip.chargerId, plane: m && m.L.plane, auto: !!m && m.L.trip.spread === 'auto' }; }   // nobody waits: the busiest kind
    return { maxWait, queue, end, busy, worst, slow, misfits: SC().misfitsAt(ident), overflow: end > SC().DAY_END, peak: (SC().summary(ident).peakKw || 0) * (ST() ? ST().gridDemandFactor() : 1) };
  }
  /** The search, one day at a time: it yields the chargers it wants tried and gets that day back (dayAt), so a busy
      airport can be worked out in slices. `late()` = time is up: it settles for what it knows. */
  // What stands at the airport stays, and is often slow: whoever waits there waits for a large aircraft that charges for hours
  // on a small charger. So next to it the search first adds the charger made for the aircraft with the longest charge (`slow`),
  // then the one made for whoever still waits, and at the end takes away every added one that is not missed.
  function* search(a, lim, late) {
    const cur = a.fleetIds, cols = new Map(), ok = c => c.maxWait <= lim && !c.overflow, sited = cur.some(onSite), count = (ids, id) => ids.filter(x => x === id).length;
    const own = new Set(a.trips.filter(t => t.visit).map(t => t.chargerId));   // also of a visit that is too far just now
    const seen = new Map(), look = function* (ids) { const k = ids.join(); if (!seen.has(k)) seen.set(k, Object.assign({ n: ids.length, ids, now: ids.length === cur.length }, yield ids)); return seen.get(k); };
    const keep = c => { cols.set(c.n, c); return c; };
    const made = c => (kw(c.worst.own) ? c.worst.own : [...own].filter(kw).sort((x, y) => kw(y) - kw(x))[0]);
    const more = (c, k) => { const w = c.worst, slow = sited && c.slow; let id = slow || (sited && kw(w.own) ? w.own : '') || c.ids.find(x => kw(x) === w.kw) || c.ids[c.ids.length - 1]; if (onSite(id)) id = made(c) || id;
      const have = sited ? c.ids.filter(x => kw(x) === w.kw && CNSSites.fits(w.plane, window.CHARGERS_BY_ID[x])).length : count(c.ids, id), T = slow ? 0 : (SPREAD[w.spread || (sited && w.auto && c.overflow ? 'auto' : '')] || [])[2];
      const over = c.overflow ? Math.max(0, c.end - SC().DAY_END) : 0, est = T ? Math.floor(have * (T + Math.max(c.maxWait, over)) / (T + (over ? 0 : lim))) - have : 1;
      return { id, ids: plus(c.ids, id, k || Math.max(1, Math.min(60, est))) }; };
    const spare = (c, id) => c.ids.length > 1 && !onSite(id) && (!own.has(id) || count(c.ids, id) > 1), added = (c, id) => count(c.ids, id) > count(cur, id);
    const fewer = function* (c, may) { const tried = [];
      for (const id of new Set(c.ids)) if (!late() && may(c, id)) tried.push(yield* look(minus(c.ids, id)));
      return tried.sort((x, y) => ok(y) - ok(x) || x.maxWait - y.maxWait || x.busy - y.busy)[0]; };
    let r = keep(yield* look(cur.slice()));
    if (!ok(r)) {
      let last = null, idle = 0; const kinds = new Set(sited ? [...cur, ...a.trips.map(t => t.chargerId)] : cur).size;   // idle: rounds that did not help. As many as there are kinds means more chargers are no answer (a grid limit)
      for (let i = 0; i < 12 && !ok(r) && !late() && r.n < cur.length + 80 && idle <= kinds; i++) { last = more(r); const q = keep(yield* look(last.ids)); idle = q.maxWait < r.maxWait - 1 || q.end < r.end - 1 ? 0 : idle + 1; r = q; }
      // Of each added kind the fewest that will do, the small ones first; then one less of any kind is no longer enough.
      if (sited) for (const id of [...new Set(r.ids)].filter(x => added(r, x)).sort((x, y) => kw(x) - kw(y))) for (let lo = count(cur, id), hi = count(r.ids, id); ok(r) && lo < hi && !late();) {
        const mid = (lo + hi) >> 1, q = yield* look(minus(r.ids, id, hi - mid)); if (ok(q)) { r = keep(q); hi = mid; } else lo = mid + 1; }
      while (sited && ok(r) && !late() && r.n - 1 > cur.length) { const q = yield* fewer(r, added); if (!q) break; keep(q); if (!ok(q)) break; r = q; }
      if (sited && ok(r)) [...cols.keys()].filter(n => n > r.n).forEach(n => cols.delete(n));   // what was tried on the way up says nothing next to the answer
      while (!sited && ok(r) && !late() && r.n - 1 > cur.length && !cols.has(r.n - 1)) { const q = keep(yield* look(minus(r.ids, last.id))); if (!ok(q)) break; r = q; }
    } else for (let i = 0; i < 8; i++) { const q = yield* fewer(r, spare); if (!q) break; keep(q); if (!ok(q)) break; r = q; }
    if (!cols.has(cur.length - 1)) { const q = yield* fewer(cols.get(cur.length), spare); if (q) keep(q); }
    if (ok(r) && !cols.has(r.n + 1) && (r.maxWait > 0.5 || cols.size < 2) && !late()) keep(yield* look(more(r, 1).ids));
    const rec = ok(r) ? r.n : null, pick = [cur.length, r.n, r.n - 1, r.n + 1, cur.length - 1, cur.length + 1].filter((n, i, l) => cols.has(n) && l.indexOf(n) === i).slice(0, 5);
    return { cols: pick.sort((x, y) => x - y).map(n => cols.get(n)), cur: cur.length, rec };
  }
  const _found = {}, _busy = {}, BUDGET = 6000;   // ms, for the busiest days
  const sizeKey = lim => ['cns_folder', 'cns_airport_cfg', 'cns_schedule', ST() ? ST().KEY : ''].map(k => localStorage.getItem(k) || '').join('¦') + '¦' + lim + (window.CNSSites ? '¦' + CNSSites.stamp() : '');
  /** { cols, cur, rec } for an airport with visits; null when there is nothing to size, { wait: true } while a busy
      day is still being worked out (after the render, which it must not hold up), with the last answer (`prev`, for
      `lim` minutes) so that the card keeps its height meanwhile. */
  function sizing(a, lim) {
    if (!SC() || !SC().whatIfChargers || !a.fleetIds.length || !a.trips.some(t => t.visit && t.feasible !== false)) return null;
    const key = sizeKey(lim), f = _found[a.ident], id = a.ident; if (f && f.key === key) return f.v;
    const day = ids => ids.length === a.fleetIds.length ? dayAt(id) : SC().whatIfChargers(id, ids, () => dayAt(id));
    if (a.flights * (+(a.cfg || {}).gridLimitKw > 0 ? 6 : 1) <= 60) { const run = search(a, lim, () => false); let s = run.next(); while (!s.done) s = run.next(day(s.value)); _found[id] = { key, v: s.value, lim }; return s.value; }   // sharing a grid limit takes a day several times longer to fly
    if (_busy[id] !== key) { _busy[id] = key;
      const t0 = performance.now(), run = search(a, lim, () => performance.now() - t0 > BUDGET); let s = run.next();
      const slice = () => { if (_busy[id] !== key || sizeKey(lim) !== key) { if (_busy[id] === key) delete _busy[id]; return; }   // something changed: the next render starts again
        s = run.next(day(s.value)); if (!s.done) { setTimeout(slice, 0); return; }
        delete _busy[id]; _found[id] = { key, v: s.value, lim }; if (S.mode === 'network') UI.windows.redraw(); };
      setTimeout(slice, 30); }
    return f && f.v ? { wait: true, prev: f.v, lim: f.lim } : { wait: true };
  }
  /** "1 × Vaeridion 1 MW, 2 × Pipistrel 22 kW": what the chargers of a mixed fleet are. */
  const fleetText = ids => { const c = window.CHARGERS_BY_ID || {}, kinds = [...new Set(ids)].sort((x, y) => kw(y) - kw(x)); return kinds.length < 2 ? '' : kinds.map(id => `${ids.filter(x => x === id).length} × ${esc((c[id] || {}).name || id)}`).join(', '); };

  // ---- the dialog ----
  let V = null, seq = 0;
  const newRow = (p, n) => ({ key: ++seq, id: null, planeId: p.id, n: n || 1, per: 'day', km: defaultKm(p) });
  /** The charger a saved visit was given here, at an airport that has its own: an older visit keeps the one it had. */
  const givenAt = (t, ident) => !D().siteIds(ident, D().loadCfg()[ident]).length ? null : D().byRule(t) ? (t.chargerAt || {})[ident] : t.chargerId;
  const rowsOf = ident => visitsAt(ident).map(t => ({ key: ++seq, id: t.id, at: givenAt(t, ident), planeId: UI.resolvePlaneId(t.planeId) || planes()[0].id, n: +t.freqN || 1, per: t.freqUnit === 'week' ? 'week' : 'day', km: +t.trainingRangeKm || 0 }));
  /** The palette's way in: the isolated airport, when there is one. */
  const openHere = () => open(S.filter && D().computeAirports()[S.filter] ? S.filter : '');
  /** Open the dialog for an airport (its visits, when it has them) or for one still to pick. */
  function open(ident) {
    const ap = ident ? UI.byId()[ident] || null : null, have = ap ? rowsOf(ap.ident) : [], cur = UI.plane();
    if (!planes().length) { UI.toast('The catalog has no aircraft with a battery.'); return; }
    V = { ap, rows: have.length ? have : [newRow(cur && hasBattery(cur) ? cur : planes()[0])], fresh: !have.length, from: have.length ? ap.ident : '', spread: (have.length && SPREAD[visitsAt(ap.ident)[0].spread]) ? visitsAt(ap.ident)[0].spread : 'even', again: false };
    UI.modal.open(`<form class="vis" id="visForm" novalidate><div class="mh"><h3>Expected traffic</h3><button type="button" class="tb icon" data-modal="close" aria-label="Close"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="mb"><p class="vis-intro">How many aircraft land here, without planning their routes. Each one lands, charges to full and leaves.</p>
      <div class="fld vis-ap"><label class="cap" for="visAp">Airport</label><input id="visAp" type="text" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="visAc" aria-autocomplete="list" placeholder="Name, city or code" value="${esc(ap ? ap.name : '')}"><span class="icao" id="visIcao">${esc(ap ? ap.ident : '')}</span><div class="ac" id="visAc" role="listbox" aria-label="Airports"></div></div>
      <div class="hint" id="visNote"></div><div class="hint num" id="visCh" aria-live="polite"></div>
      <table class="tbl vis-t"><thead><tr><th>Aircraft</th><th class="r">Visits</th><th class="r">Flown before<br>landing</th><th class="r">Energy<br>per visit<span id="visGrid"></span></th><th class="r">Battery<br>on arrival</th><th><span class="sr">Remove</span></th></tr></thead><tbody id="visRows"></tbody></table>
      <div class="vis-more"><button type="button" class="lnk" data-vis="add">+ Add aircraft</button><button type="button" class="lnk" data-vis="example" id="visEx">Example mix</button></div>
      <div class="hint">The distance starts at about 60&nbsp;% of what the aircraft can fly on one charge. That is an assumption: change it if you know better.<span id="visWind"></span></div>
      <fieldset class="vis-sp"><legend class="cap">Landings</legend><div class="seg sm">${Object.entries(SPREAD).map(([k, s]) => `<button type="button" data-vis="spread" data-v="${k}">${s[0]}</button>`).join('')}</div><div class="hint" id="visSp" aria-live="polite"></div></fieldset></div>
      <div class="vis-foot"><div class="vis-sum" aria-live="polite"><div><span class="cap">Visits / day</span><b class="num" id="visN"></b></div><div><span class="cap" id="visEcap">Energy / day</span><b class="num" id="visE"></b></div></div>
      <div class="btns"><button type="submit" class="btn p" id="visGo"></button><button type="button" class="btn" data-modal="close">Cancel</button></div></div></form>`);
    $('#toast').classList.remove('show', 'act');   // the last toast's Undo belongs to the view behind the dialog
    const w = ST() && ST().loadAll().wind; if (w && w.enabled) $('#visWind').textContent = ' The wind is not counted: the direction they come from is not known.';
    drawRows(); note();
    if (ap) setTimeout(() => { const i = $('#visRows input'); if (i) { i.focus(); i.select(); } }, 40);   // after the modal's own focus
  }
  const rowEl = r => $(`#visRows tr[data-key="${r.key}"]`);
  function drawRows() {
    const opts = planes().map(p => [p.id, planeLabel(p)]).sort((x, y) => x[1].localeCompare(y[1]));
    $('#visRows').innerHTML = V.rows.map(r => { const nm = esc((opts.find(o => o[0] === r.planeId) || ['', ''])[1]);
      return `<tr data-key="${r.key}"><td><select class="sel" data-f="plane" aria-label="Aircraft">${opts.map(([id, l]) => `<option value="${esc(id)}" ${id === r.planeId ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>
      <td class="r"><span class="vis-in"><input type="number" min="1" max="${r.per === 'week' ? MAX_DAY * 7 : MAX_DAY}" step="1" inputmode="numeric" value="${r.n}" data-f="n" aria-label="Visits per ${r.per}, ${nm}"><button type="button" class="u" data-vis="per" title="Per ${r.per}, click for per ${r.per === 'week' ? 'day' : 'week'}">/${r.per === 'week' ? 'wk' : 'day'}</button></span></td>
      <td class="r"><span class="vis-in km"><input type="number" min="1" step="1" inputmode="numeric" value="${fmt.r(fmt.km(r.km))}" data-f="km" aria-label="Flown before landing in ${fmt.ukm()}, ${nm}"><small>${fmt.ukm()}</small></span></td>
      <td class="r num" data-o="kwh"></td><td class="r num" data-o="left"></td><td class="r"><button type="button" class="rm" data-vis="rm" aria-label="Remove ${nm}"><svg class="ic"><use href="#i-x"/></svg></button></td></tr>`; }).join('');
    calc();
  }
  /** What stops this row: [the field, why in words], or null. */
  function rowErr(r) {
    const max = r.per === 'week' ? MAX_DAY * 7 : MAX_DAY;
    if (!(r.n >= 1) || r.n % 1) return ['n', 'Visits: a whole number, 1 or more.'];
    if (r.n > max) return ['n', `At most ${max.toLocaleString('en')} visits per ${r.per} for one aircraft type.`];
    if (!(r.km > 0)) return ['km', 'Fill in how far it flew before landing.'];
    return profile(planeOf(r.planeId), r.km).legs[0].overRange ? ['km', tooFar(planeOf(r.planeId)) + ' at the current settings.'] : null;
  }
  /** Everything worked out from the rows: energy and battery per row, the totals, what still blocks the button. */
  function calc() {
    const gm = ST() && ST().gridDemandFactor ? ST().gridDemandFactor() : 1; let n = 0, kwh = 0, bad = 0;
    V.rows.forEach(r => { const p = planeOf(r.planeId), err = rowErr(r), tr = rowEl(r), c = r.km > 0 ? profile(p, r.km).charges[0] : null, day = r.per === 'week' ? r.n / 7 : r.n;
      tr.querySelector('[data-o=kwh]').textContent = err ? '–' : fmt.ekwh(c.energyKwh * gm); tr.querySelector('[data-o=left]').textContent = err ? '–' : Math.round(c.arrivalSocFrac * 100) + ' %';
      tr.classList.toggle('bad', !!err); let e = tr.nextElementSibling; if (e && !e.classList.contains('why')) e = null;
      if (err && !e) { e = document.createElement('tr'); e.className = 'why'; e.innerHTML = '<td colspan="6"></td>'; tr.after(e); }
      if (err) e.firstChild.textContent = err[1]; else if (e) e.remove();
      $$('input', tr).forEach(i => i.setAttribute('aria-invalid', String(!!err && err[0] === i.dataset.f)));
      if (err) bad++; else { n += day; kwh += c.energyKwh * gm * day; } });
    const had = V.ap ? visitsAt(V.ap.ident).length : 0, q = fmt.parts(kwh, 'Wh'), go = $('#visGo');
    $('#visN').textContent = num1(+n.toFixed(1)); $('#visE').innerHTML = `${q.n}<small>${q.u}</small>`; $('#visEcap').textContent = 'Energy / day' + (gm > 1 ? ' (grid)' : ''); $('#visGrid').textContent = gm > 1 ? ' (grid)' : '';
    $$('#visForm [data-vis=spread]').forEach(b => { const on = b.dataset.v === V.spread; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); $('#visSp').textContent = SPREAD[V.spread][1];
    $('#visEx').hidden = !V.fresh; V.bad = bad; $('#visCh').innerHTML = chargersHtml();
    const why = !V.ap ? 'Pick an airport' : !V.rows.length && !had ? 'Add an aircraft' : '';   // the reason sits on the button, as on Simulate
    go.disabled = !!why || bad > 0; go.textContent = why || (!V.rows.length ? 'Remove the visits' : had ? 'Update' : 'Add to network');
  }
  /** Which chargers this traffic will use at the airport, and where they come from; a plug that does not fit is said too. */
  function chargersHtml() {
    if (!V.ap || !V.rows.length) return '';
    const id = V.ap.ident, cfg = D().loadCfg()[id] || {}, at = D().computeAirports()[id], flights = at ? at.contribs.filter(c => !c.t.visit) : [], ap = `<b>${esc(id)}</b>`;
    const mine = V.rows.map((r, i) => makeTrip(V.ap, asRow(r), V.spread, 'x' + i)), ids = D().fleetIds(id, [...flights, ...mine.map(t => ({ t }))], cfg), here = ids.filter(onSite), rest = ids.filter(x => !onSite(x));
    const list = l => [...new Set(l)].map(x => `${l.filter(y => y === x).length} × ${esc((window.CHARGERS_BY_ID[x] || {}).name || x)}`).join(', ');
    const said = (cfg.chargers || []).length ? `Chargers at ${ap}, as set on its card: ${list(ids)}.`
      : here.length ? `On site at ${ap}: ${UI.nb(CNSSites.text(here))}.${rest.length ? ` Also there, chosen earlier: ${list(rest)}.` : ''}`
      : `${window.CNSSites && CNSSites.building(id) ? `The aircraft chargers at ${ap} are under construction` : cfg.site && window.CNSSites && CNSSites.idsAt(id).length ? `No charger was known at ${ap} when the link was made` : `No charger is known at ${ap}`}. Assumed: ${list(ids)}.`;
    const bad = [...new Set(mine.filter(t => t.feasible !== false).map(t => t.planeId))].map(planeOf).filter(p => ids.length && here.length && !ids.some(x => CNSSites.fits(p, window.CHARGERS_BY_ID[x])));
    return said + bad.map(p => `<div class="os-warn">${esc(CNSSites.clash([{ ident: id, id: CNSSites.best(p, here) }], p, UI.planeShort(p.name), 'change the chargers on the airport card'))}</div>`).join('');
  }
  /** The row as it is saved: the charger it was given belongs to the airport and the aircraft it was given for. */
  const asRow = r => (V.from === V.ap.ident ? r : { ...r, at: null });
  function note() { const old = V.ap ? visitsAt(V.ap.ident) : [], other = old.length && V.from !== V.ap.ident; $('#visNote').textContent = other ? `${V.ap.ident} already has expected traffic (${tally(old, old.reduce((s, t) => s + perDay(t), 0))}). Saving replaces it.` : ''; }
  // the airport field: the same search as the planner's
  function suggest(list, hl) {
    const box = $('#visAc'), inp = $('#visAp'); V.list = list; V.hl = hl == null ? -1 : hl;
    box.innerHTML = list.map((a, i) => `<button type="button" role="option" id="visAc${i}" aria-selected="${i === V.hl}" class="${i === V.hl ? 'hl' : ''}" data-id="${esc(a.ident)}"><span class="id">${esc(a.ident)}</span><span class="nm">${esc(a.name)}<small>${esc([a.municipality, a.iso_country].filter(Boolean).join(' · '))}</small></span><span class="ty">${esc((a.type || '').split('_')[0])}</span></button>`).join('');
    box.classList.toggle('open', list.length > 0); inp.setAttribute('aria-expanded', String(list.length > 0)); if (V.hl >= 0) { inp.setAttribute('aria-activedescendant', 'visAc' + V.hl); $('#visAc' + V.hl).scrollIntoView({ block: 'nearest' }); } else inp.removeAttribute('aria-activedescendant');
  }
  function pick(a) {
    V.ap = a; $('#visAp').value = a.name; $('#visIcao').textContent = a.ident; suggest([]);
    const have = rowsOf(a.ident); if (have.length && V.fresh) { V.rows = have; V.fresh = false; V.from = a.ident; V.spread = SPREAD[visitsAt(a.ident)[0].spread] ? visitsAt(a.ident)[0].spread : 'even'; drawRows(); } else calc();
    note(); const i = $('#visRows input'); if (i) { i.focus(); i.select(); }
  }

  // ---- save ----
  const SCHED = 'cns_schedule';
  function save() {
    if (!V || !V.ap || V.bad) return;
    const ap = V.ap, folder = D().loadFolder(), old = folder.filter(t => t.visit && t.originIdent === ap.ident), sched0 = localStorage.getItem(SCHED), drawer = $('#drawer');
    const back = { folder, sched: sched0, mode: S.mode, filter: S.filter, openAp: S.openAp, open: drawer.classList.contains('open') };
    const stamp = Date.now().toString(36), made = V.rows.map((r, i) => { const was = old.find(t => t.id === r.id), t = makeTrip(ap, asRow(r), V.spread, was ? was.id : `v${stamp}${i}`); if (was && was.chargerOverride && was.planeId === t.planeId) t.chargerOverride = was.chargerOverride; return t; });
    // Landings moved by hand stay, unless the spread was chosen (again) or the number changed (the scheduler sees that).
    const sched = CNSState.getJSON(SCHED, {}) || {}; old.forEach(t => { const m = made.find(x => x.id === t.id); if (!m || V.again || m.spread !== t.spread) delete sched[t.id]; }); CNSState.setJSON(SCHED, sched);
    const at = old.length ? folder.indexOf(old[0]) : folder.length, rest = folder.filter(t => !old.includes(t)); rest.splice(Math.min(at, rest.length), 0, ...made);
    D().saveFolder(rest); UI.modal.close(); V = null;
    show(made.length ? ap.ident : '');
    const vd = made.reduce((s, t) => s + perDay(t), 0);
    UI.toast(!made.length ? `${ap.ident}: expected traffic removed` : `${ap.ident}: ${perDayText(vd)} ${old.length ? 'updated' : 'added'}`, { label: 'Undo', run: () => {
      D().saveFolder(back.folder); if (back.sched == null) localStorage.removeItem(SCHED); else localStorage.setItem(SCHED, back.sched);
      S.filter = back.filter; S.openAp = back.openAp; drawer.classList.toggle('open', back.open); UI.folderChanged(); UI.timeline.render(); UI.setMode(back.mode); } });
  }
  /** Network mode with that airport isolated and its day open. The timeline first: the map then fits above it. */
  function show(ident) { S.filter = ident; S.openAp = ident ? { [ident]: true } : {}; UI.folderChanged(); if (ident) $('#drawer').classList.add('open'); UI.timeline.render(); UI.setMode('network'); }

  // ---- events ----
  if (typeof document !== 'undefined') {
    const rowAt = el => { const tr = el.closest('#visRows tr'); return tr && V ? V.rows.find(r => String(r.key) === tr.dataset.key) : null; };
    document.addEventListener('click', e => {
      const o = e.target.closest('[data-act=visits]'); if (o) { open(o.dataset.ap); return; }
      const u = e.target.closest('[data-act=visitUnit]'); if (u) { const t = D().loadFolder().find(x => x.id === u.dataset.id); if (t) { const day = t.freqUnit === 'week'; D().updateTrip(t.id, { freqUnit: day ? 'day' : 'week', freqN: day ? Math.min(MAX_DAY, t.freqN) : t.freqN }); UI.folderChanged(); UI.render(); } return; }
      const b = e.target.closest('#visForm [data-vis]'); if (!b || !V) return; const r = rowAt(b);
      if (b.dataset.vis === 'add') { const used = V.rows.map(x => x.planeId), p = planes().find(q => !used.includes(q.id)) || planes()[0]; V.rows.push(newRow(p)); V.fresh = false; drawRows(); note(); $(`#visRows tr[data-key="${seq}"] select`).focus(); }
      if (b.dataset.vis === 'rm') { const i = V.rows.indexOf(r); V.rows.splice(i, 1); V.fresh = false; drawRows(); note(); const n = $$('#visRows [data-vis=rm]')[Math.min(i, V.rows.length - 1)] || $('#visForm [data-vis=add]'); n.focus(); }
      if (b.dataset.vis === 'per') { r.per = r.per === 'week' ? 'day' : 'week'; V.fresh = false; drawRows(); rowEl(r).querySelector('[data-vis=per]').focus(); }
      if (b.dataset.vis === 'example') { V.rows = EXAMPLE.map(([id, n]) => [planeOf(UI.resolvePlaneId(id)), n]).filter(([p]) => p && hasBattery(p)).map(([p, n]) => newRow(p, n)); V.fresh = false; drawRows(); note(); if (!V.ap) $('#visAp').focus(); else $('#visGo').focus(); }
      if (b.dataset.vis === 'spread') { V.spread = b.dataset.v; V.again = true; calc(); }
    });
    document.addEventListener('input', e => { if (!V || !e.target.closest('#visForm')) return;
      if (e.target.id === 'visAp') { V.ap = null; $('#visIcao').textContent = ''; suggest(UI.search(e.target.value)); calc(); note(); return; }
      const r = rowAt(e.target), f = e.target.dataset.f; if (!r || f === 'plane') return;
      V.fresh = false; if (f === 'n') r.n = e.target.value === '' ? 0 : +e.target.value; if (f === 'km') r.km = Math.max(0, +e.target.value || 0) / fmt.km(1); calc(); });
    document.addEventListener('change', e => { const r = V && e.target.dataset && e.target.dataset.f === 'plane' ? rowAt(e.target) : null; if (!r) return;
      r.planeId = e.target.value; r.at = null; r.km = defaultKm(planeOf(r.planeId)); V.fresh = false; drawRows(); rowEl(r).querySelector('select').focus(); });   // another aircraft, another distance
    document.addEventListener('submit', e => { if (e.target.id !== 'visForm') return; e.preventDefault(); save(); });
    document.addEventListener('mousedown', e => { if (!V) return; const b = e.target.closest('#visAc button'); if (b) { e.preventDefault(); pick(UI.byId()[b.dataset.id]); } else if ($('#visAc') && !e.target.closest('.vis-ap')) suggest([]); });
    document.addEventListener('keydown', e => { if (!V || e.target.id !== 'visAp') return; const n = (V.list || []).length, open = n && $('#visAc').classList.contains('open');
      if (e.key === 'Enter') { e.preventDefault(); if (open) pick(V.list[Math.max(0, V.hl)]); return; }
      if (e.key === 'Escape' && open) { e.stopImmediatePropagation(); suggest([]); return; }   // closes the list, not the dialog
      if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); suggest(V.list, Math.max(0, Math.min(n - 1, V.hl + (e.key === 'ArrowDown' ? 1 : -1)))); } }, true);
    document.addEventListener('focusout', e => { if (e.target.id === 'visAp') setTimeout(() => { if (V && $('#visAc') && document.activeElement !== e.target) suggest([]); }, 150); });
  }

  /** The chargers on site changed (ui/onsite.js) while the dialog is open. */
  const moved = () => { if (V && $('#visCh')) $('#visCh').innerHTML = chargersHtml(); };

  UI.visits = { moved, open, openHere, paneHtml, sizing, fleetText, tally, counts, unit, tooFarNote, rowText, restored, only, addHtml, chargerFor, defaultKm, reachKm, makeTrip, planeLabel, SPREAD };
})();
