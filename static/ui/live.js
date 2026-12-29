/* CNS v2 — ui/live.js: live charger status at NRG2FLY sites, from GET /api/charger-status (charger_status.py).
   Shown on the pin and in its popup, on the airport card in Network mode, and in Plan where the route lands or
   departs. Only a charger whose use is `aircraft` ever counts as an aircraft charger; which site has a live source,
   and what each charger is for, is in airports/airport_chargers.json (`live`; read by CNSSites.useOf). The power a
   charger reports goes to CNSSites too: plans are reckoned with it (ui/onsite.js).
   The server is asked once a minute, and only while the page is visible and something on it shows a status. The
   places that show one are slots ([data-lv]) that refresh() fills in place: a poll never re-renders the rail, so it
   never takes the caret out of a field. */
(function () {
  const UI = window.CNSUI, esc = UI.esc, fmt = UI.fmt;
  const POLL_MS = 60000, SOON_MS = 5000;
  const STALE_S = 150, KEEP_S = 900;   // older than two missed polls = "last known"; after a quarter of an hour it says nothing any more
  const USE = { aircraft: 'Aircraft', ground: 'Airport vehicles', car: 'Cars, landside', other: 'Other chargers' };
  const WORD = { free: 'Free', busy: 'In use', down: 'Out of order', unknown: 'Unknown' };
  const useOf = (x, p) => window.CNSSites.useOf(x, p);   // what a plug is for: sites.js
  const got = {};   // ident → the newest answer for that airport, with `at` = when it arrived here
  let asked = 0, busy = false, heard = false, failed = false, soon = false;

  // ---- what we know -----------------------------------------------------------------------------------------
  const ageOf = (a, now) => a.ageSec == null ? Infinity : a.ageSec + (now - a.at) / 1000;
  /** Take in an answer. The two server processes each keep their own minute, so a next answer can be older than
      the one on screen: it never replaces a newer one. */
  function take(j, now) {
    const aps = (j && j.airports) || {}, moved = []; soon = !!(j && j.pending);
    Object.keys(aps).forEach(id => { const a = aps[id]; if (!a || !Array.isArray(a.chargers)) return;
      const next = { at: now, ageSec: a.asOf && a.ageSec >= 0 ? +a.ageSec : null, asOf: a.asOf, stale: !!a.stale, provider: String(a.provider || ''),
        chargers: a.chargers.filter(c => c && c.label).map(c => Object.assign({}, c, { use: USE[c.use] ? c.use : 'other', status: WORD[c.status] ? c.status : 'unknown' })) };
      if (got[id] && ageOf(got[id], now) + 3 < ageOf(next, now)) return;
      got[id] = next; const m = window.CNSSites.take(id, next.chargers); if (m) moved.push(m); });
    return moved;   // the airports where the chargers themselves changed: another power, one more or less
  }
  /** The status of one airport as it stands now, null without a live source. state: 'live', 'old' (last known),
      'wait' (not asked yet) or 'off' (unavailable). */
  function view(id, now) {
    const x = UI.assets()[id]; if (!x || !x.live) return null;
    now = now || Date.now(); const a = got[id], age = a ? ageOf(a, now) : Infinity;
    if (age <= KEEP_S && a.chargers.some(c => c.status !== 'unknown')) return { state: a.stale || age > STALE_S ? 'old' : 'live', chargers: a.chargers, asOf: a.asOf, provider: a.provider };
    return { state: soon || !heard || (a && a.ageSec != null && age > KEEP_S && !failed) ? 'wait' : 'off', chargers: [] };
  }
  const tally = (cs, use) => cs.filter(c => c.use === use).reduce((t, c) => { t.n++; t[c.status]++; return t; }, { n: 0, free: 0, busy: 0, down: 0, unknown: 0 });
  const kind = t => t.free ? 'free' : t.unknown || !t.n ? 'none' : t.busy ? 'busy' : 'down';
  const forAircraft = x => !!(x && x.live) && (x.live.locations || []).some(l => l.use === 'aircraft' || Object.values(l.chargers || {}).some(c => c.use === 'aircraft'));
  const clock = iso => { const d = new Date(iso); return isNaN(d) ? '' : CNSUnits.fmtClock(d.getHours() * 60 + d.getMinutes()); };

  // ---- in words ---------------------------------------------------------------------------------------------
  const list = (t, ks) => ks.filter(k => t[k]).map(k => t[k] + ' ' + WORD[k].toLowerCase()).join(', ');
  /** "now" is part of the sentence: it says nothing about the time of arrival. */
  function aircraftText(t, v) {
    const now = v.state === 'live' ? ' now' : '', rest = list(t, t.free ? ['down', 'unknown'] : ['busy', 'down', 'unknown']);
    const s = t.free ? `${t.free} of ${t.n} aircraft ${fmt.pl(t.n, 'charger')} free${now}` : t.unknown ? `Aircraft chargers${now}` : `No aircraft charger free${now}`;
    const txt = s + (!rest ? '' : t.free || !t.unknown ? ` (${rest})` : `: ${rest}`);
    return now ? txt : `Last known at ${clock(v.asOf)}: ${txt.charAt(0).toLowerCase() + txt.slice(1)}`;
  }
  const kwOf = (c, x) => { const p = (x.plugs || []).find(q => q.label === c.label), n = c.powerKw || (p && p.power_kw); return n ? fmt.kw(Math.round(n)) : ''; };   // 22,080 W is a 22 kW charger
  const each = f => (cs, x) => [...new Set(cs.map(c => f(c, x)).filter(Boolean))].join(', ');
  const connectors = each(c => c.connector), powers = each(kwOf);
  /** One line for an airport: { mark, text, spec, note }. `spec` is the connector and power of the aircraft chargers it
      counts: they are not the simulated charger, and not every aircraft fits them. `note` carries chargers that are not
      for aircraft, at a site without a live aircraft charger. */
  function summary(id, now) {
    const x = UI.assets()[id], v = view(id, now); if (!x) return null;
    if (!v) return { mark: '', text: 'No live status from this site', note: '' };
    if (v.state === 'wait') return { mark: '', text: 'Checking live status…', note: '' };
    if (v.state === 'off') return { mark: 'none', text: 'Live status unavailable', note: '' };
    const air = v.chargers.filter(c => c.use === 'aircraft'), t = tally(air, 'aircraft');
    if (t.n) return { mark: kind(t), old: v.state === 'old', text: aircraftText(t, v), spec: [connectors(air, x), powers(air, x)].filter(Boolean).join(' · '), note: '' };
    const when = v.state === 'live' ? ' now' : ` at ${clock(v.asOf)}`;
    const others = Object.keys(USE).map(u => [u, tally(v.chargers, u)]).filter(q => q[1].n).map(([u, q]) => `${USE[u]}: ${q.free || 'none'} of ${q.n} free${when}`);
    return { mark: '', text: x.status === 'construction' ? 'Aircraft chargers under construction' : 'No live status from the aircraft chargers', note: others.join(' · ') };
  }
  function source(v) {
    return !v ? 'No live status from this site' : v.state === 'wait' ? 'Checking live status…' : v.state === 'off' ? 'Live status unavailable'
      : v.state === 'live' ? `Live from ${v.provider}, updated ${clock(v.asOf)}` : `From ${v.provider}, last known at ${clock(v.asOf)}`;
  }

  // ---- drawn ------------------------------------------------------------------------------------------------
  // Told apart by shape first: a tick in a disc, a bar in a square, a mark in a triangle, a dash in a ring. A last
  // known status is the same shape in outline.
  const SHAPE = { free: '<circle cx="6" cy="6" r="5"/><path d="M3.6 6.2 5.3 7.9 8.5 4.3"/>', busy: '<rect x="1.2" y="1.2" width="9.6" height="9.6" rx="1.2"/><path d="M3.7 6h4.6"/>',
    down: '<path d="M6 1.2 11.2 10.8H.8z"/><path d="M6 4.6v2.8M6 9.1v.1"/>', none: '<circle cx="6" cy="6" r="5"/><path d="M4 6h4"/>' };
  const mark = (k, old) => `<svg class="lv-m ${k}${old ? ' old' : ''}" viewBox="0 0 12 12" aria-hidden="true">${SHAPE[k]}</svg>`;
  const lineHtml = s => `<div><span class="lv-t">${s.mark ? mark(s.mark, s.old) : ''}<span>${esc(s.text)}${s.spec ? `&ensp;<small class="num">${esc(s.spec)}</small>` : ''}</span></span>${s.note ? `<div class="lv-n num">${esc(s.note)}</div>` : ''}</div>`;
  const SLOT = {
    pin: id => { const v = view(id); if (!v || v.state === 'wait') return ''; const s = summary(id); return mark(s.mark || 'none', s.old); },
    pane: id => `<span class="cap">On site</span>${lineHtml(summary(id))}`,
    route: id => `<b>${esc(id)}</b>${lineHtml(summary(id))}`,
    rows: id => rowsHtml(UI.assets()[id], view(id)),
    foot: id => esc(source(view(id))),
  };
  // Changes are read out where the status itself stands (not the pin, not the time under the popup).
  const slot = (what, id, cls) => `<div class="${cls}" data-lv="${what}" data-id="${esc(id)}"${what === 'pin' || what === 'foot' ? '' : ' aria-live="polite"'}${what === 'pane' || what === 'route' ? ` title="${esc(source(view(id)))}"` : ''}>${SLOT[what](id)}</div>`;

  const plugHtml = p => `<div><span>${esc(p.label)} · ${esc(p.connector)}</span><b class="num">${p.power_kw} kW</b></div>`;
  /** The popup's chargers: live ones per use, then the plugs without a live source. At a site under construction
      those come first, or its car chargers would read as the site's chargers. */
  function rowsHtml(x, v) {
    const plugs = x.plugs || [], cap = (t, r) => `<div class="lv-cap"><span class="cap">${t}</span><span>${esc(r)}</span></div>`;
    if (!v || !v.chargers.length) return Object.keys(USE).map(u => { const ps = plugs.filter(p => useOf(x, p) === u); return (ps.length && u !== 'aircraft' ? cap(USE[u], '') : '') + ps.map(plugHtml).join(''); }).join('');
    const row = (label, connector, kw, state) => `<div class="lv-c"><span>${esc(label)}${connector ? ' · ' + esc(connector) : ''}</span><b class="num">${kw}</b><span class="lv-t">${state}</span></div>`;
    let where = '';   // the place on the airport, said once while it stays the same
    const groups = Object.keys(USE).map(u => { const cs = v.chargers.filter(c => c.use === u); if (!cs.length) return '';
      const at = each(c => c.location)(cs), head = cap(USE[u], at === where ? '' : at); where = at;
      return head + cs.map(c => row(c.label, c.connector, kwOf(c, x), mark(c.status === 'unknown' ? 'none' : c.status, v.state === 'old') + WORD[c.status])).join(''); }).join('');
    const rest = plugs.filter(p => !v.chargers.some(c => c.label === p.label)), building = x.status === 'construction';
    const restHtml = rest.length ? cap(building ? 'Aircraft, under construction' : 'No live status', '') + rest.map(p => row(p.label, p.connector, p.power_kw + ' kW', '')).join('') : '';
    return building ? restHtml + groups : groups + restHtml;
  }

  // ---- the places that show it (called while rendering: no requests here) -------------------------------------
  /** The mark on a pin, '' for a site without live aircraft chargers: that pin stays as it is. */
  const pinHtml = x => forAircraft(x) ? slot('pin', x.icao, 'lv-pin') : '';
  const pinTitle = x => forAircraft(x) && view(x.icao).state !== 'wait' ? `${x.name}: ${summary(x.icao).text}` : x.name;
  const popupHtml = x => x.live ? slot('rows', x.icao, 'plugs lv') + slot('foot', x.icao, 'lv-foot') : `<div class="plugs">${rowsHtml(x, null)}</div><div class="lv-foot">${source(null)}</div>`;
  /** The airport card in Network mode: what stands at the airport today, next to the simulated chargers above it. */
  const paneHtml = id => { const x = UI.assets()[id]; return !x ? '' : x.live ? slot('pane', id, 'lv-ap lv-pane') : `<div class="lv-ap lv-pane">${SLOT.pane(id)}</div>`; };
  /** Plan: one line per airport of the route that has a live source. */
  function routeHtml(chain) {
    const ids = [...new Set((chain || []).map(a => a && a.ident))].filter(id => view(id));
    return ids.length ? `<div class="lv-route">${ids.map(id => slot('route', id, 'lv-ap')).join('')}</div>` : '';
  }

  // ---- asking + filling the slots in place ---------------------------------------------------------------------
  function refresh() {
    const box = document.createElement('div'); let popup = false;
    UI.$$('[data-lv]').forEach(el => { const what = el.dataset.lv, id = el.dataset.id;
      if (what === 'pin') { const ic = el.closest('.cnsgl-icon'); if (ic) ic.title = pinTitle(UI.assets()[id]); } else if (el.title) el.title = source(view(id));
      box.innerHTML = SLOT[what](id); if (box.innerHTML === el.innerHTML) return;
      el.replaceChildren(...box.childNodes); popup = popup || what === 'rows'; });
    if (popup && UI.map && UI.map.map) UI.map.map.updatePopup();   // it may have grown: place it again
  }
  async function load() {
    if (busy) return; busy = true; asked = Date.now(); let moved = [];
    try {
      const r = await fetch('/api/charger-status', { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error('HTTP ' + r.status);
      moved = take(await r.json(), Date.now()); failed = false;
    } catch (e) { failed = true; soon = false; }   // the places that show a status say it is unavailable
    busy = false; heard = true; refresh(); if (moved.length && UI.onsite) UI.onsite.moved(moved);
  }
  function tick() { if (!document.hidden && Date.now() - asked >= (soon ? SOON_MS : POLL_MS) && UI.$('[data-lv]')) load(); }
  /** Called once by boot(). */
  function start() {
    if (!Object.values(UI.assets()).some(x => x.live)) return;
    load(); setInterval(tick, SOON_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); tick(); } });
  }
  UI.live = { start, load, take, view, summary, pinHtml, pinTitle, popupHtml, paneHtml, routeHtml, slots: SLOT, mark, tally, kind, clock };
})();
