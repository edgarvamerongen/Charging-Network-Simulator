/* CNS v2 — ui/onsite.js: the planner uses the charger that stands at the airport (sites.js holds the rule). A row per
   charging airport in the form, the charger chosen for one airport, what the result says about them, and following the
   live power: when a charger reports another one, the open plan and the network are reckoned again.
   State (ui/app.js): S.chargerId = the charger where none is known; S.chargerAt = { ident: id } chosen for an airport;
   S.siteAs = { ident: [ids] } the chargers on site as an opened link had them; S.chargerFor = the airport whose cards are open. */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, esc = UI.esc, C = window.CNSSites, D = () => window.CNSDemand;
  const same = (x, y) => x.slice().sort().join() === y.slice().sort().join();
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const entry = id => (window.CHARGERS_BY_ID || {})[id] || C.entry(id);

  // ---- the rule for the plan as it stands ----
  /** The chargers that stand at an airport: as the link had them, else today's. */
  const idsAt = ident => (has(S.siteAs, ident) ? S.siteAs[ident] : C.idsAt(ident));
  /** Where the plan charges, each airport once: every landing, and the departure of a flight that comes home. */
  function charging() {
    const p = UI.plane(); if (!p || !(+p.battery_kwh > 0)) return [];
    const c = UI.chain().filter(a => a && a.type !== 'waypoint'), ends = S.trip === 'training' ? c : c.length < 2 ? [] : [...c.slice(1), ...(S.trip === 'retour' ? [c[0]] : [])];
    return ends.filter((a, i) => ends.findIndex(b => b.ident === a.ident) === i);
  }
  /** The charger at one airport: { id, charger, why: 'chosen' | 'site' | 'assumed', fits }. */
  function at(ident, ids) {
    const own = has(S.chargerAt, ident) && entry(S.chargerAt[ident]) ? S.chargerAt[ident] : null, p = C.pick(UI.plane(), ident, { chosen: own, assumed: UI.charger().id, ids: ids || idsAt(ident) });
    return Object.assign(p, { ident, charger: entry(p.id) || UI.charger() });
  }
  /** The power the engine charges with there; an aircraft that charges on several at once finds what stands there. */
  const kwAt = ident => { const p = at(ident); return C.kwPer(UI.plane(), p, idsAt(ident), window.CNSFlight ? CNSFlight.nChargers(UI.plane()) : 1) ?? (+p.charger.power_kw || 0); };
  /** What a trip saved from this plan keeps, and a link: the rule, and the chargers chosen for its airports. */
  function chosen() { const out = {}; charging().forEach(a => { if (has(S.chargerAt, a.ident) && at(a.ident).why === 'chosen') out[a.ident] = S.chargerAt[a.ident]; }); return out; }
  const stamp = t => { const c = chosen(); return Object.assign(t, { rule: 'site' }, Object.keys(c).length ? { chargerAt: c } : {}); };
  /** A flight from before this rule, or a link to one: its charger counts as chosen wherever chargers stand. */
  function chooseEverywhere(idents, id) { idents.filter(i => idsAt(i).length).forEach(i => { S.chargerAt[i] = id; }); }
  /** Before the plan takes another aircraft: the chargers chosen for its airports were chosen for the one it had. Another
      variant of the same aircraft keeps them. */
  function newPlane(id) { const key = x => (UI.aircraft.groupOf(x) || {}).key; if (key(id) !== key(S.planeId)) { S.chargerAt = {}; S.chargerFor = ''; } }
  function clear() { S.chargerAt = {}; S.siteAs = {}; S.chargerFor = ''; }
  /** For a link: { cr, ca, cs } (buildshare.js cleanRoute); an empty list in `cs` = no charger known there. */
  function intoLink() { const ca = chosen(), cs = {}; charging().forEach(a => { cs[a.ident] = idsAt(a.ident).slice(); }); return Object.assign({ cr: 1 }, Object.keys(ca).length ? { ca } : {}, Object.keys(cs).length ? { cs } : {}); }

  // ---- the form ----
  /** The live lines under a route (live.js), without the airports whose live chargers all have another plug than the aircraft. */
  const liveHtml = chain => UI.live.routeHtml(chain.filter(a => { const own = a && UI.assets()[a.ident], cs = own ? C.at(a.ident).filter(c => liveAt(own, [c.label])) : []; return !cs.length || cs.some(c => C.fits(UI.plane(), c)); }));
  const liveAt = (x, labels) => ((x.live || {}).locations || []).some(l => Object.values(l.chargers || {}).some(c => labels.includes(c.label)));   // does one of them have a live source
  /** "2 of 2 free now": the live status of the chargers of this kind, null where they have no live source. */
  function status(ident, id) {
    const v = UI.live.view(ident), own = C.at(ident).filter(c => c.id === id).map(c => c.label); if (!v || v.state === 'wait') return null;
    if (v.state === 'off') return liveAt(UI.assets()[ident], own) ? { text: 'live status unavailable' } : null;
    const cs = v.chargers.filter(c => c.use === 'aircraft' && own.includes(c.label.replace(/ \(\d+\)$/, ''))); if (!cs.length) return null;
    const t = UI.live.tally(cs, 'aircraft'), now = v.state === 'live' ? ' now' : '', rest = [[t.busy, 'in use'], [t.down, 'out of order'], [t.unknown, 'unknown']].filter(q => q[0]);
    const say = t.free ? `${t.free} of ${t.n} free${now}${t.down ? `, ${t.down} out of order` : ''}` : rest.length > 1 ? `none free${now} (${rest.map(q => q.join(' ')).join(', ')})` : t.unknown ? 'status unknown' : `${t.n > 1 && t.busy ? `all ${t.n} ` : ''}${rest[0][1]}${now}`;
    return { mark: UI.live.kind(t), old: v.state === 'old', text: now ? say : `last known at ${UI.live.clock(v.asOf)}: ${say}` };
  }
  function rowText(ident) {
    const p = at(ident), st = C.isSite(p.id) ? status(ident, p.id) : null;
    const name = C.isSite(p.id) ? `On site: ${C.short(p.id)}` : p.charger.name;
    return `<span class="num">${esc(name)}${p.why === 'chosen' ? ', your choice' : st && st.text ? ',' : ''}</span>${st && st.text ? ` <span class="os-st num">${st.mark ? UI.live.mark(st.mark, st.old) : ''}${esc(st.text)}</span>` : ''}`;
  }
  /** What a link had, and what stands there now, when that is something else. */
  function nowHtml(ident) {
    const now = C.idsAt(ident); if (!has(S.siteAs, ident) || same(S.siteAs[ident], now)) return '';
    return `<div class="os-now num">${esc(ident)} is planned as in the link. ${now.length ? `There now: ${UI.nb(C.text(now))}.` : 'No charger is known there now.'} <button class="lnk" data-act="siteNow" data-ap="${esc(ident)}">${now.length ? 'Use what stands there now' : 'Leave it out'}</button></div>`;
  }
  const clashHtml = list => { const bad = list.filter(p => !p.fits), p = UI.plane(); return bad.length ? `<div class="os-warn">${esc(C.clash(bad, p, UI.planeShort(p.name)))}</div>` : ''; };
  /** The section Charger: a row for every charging airport with chargers on site, the cards for the others.
      `cards(list, on, ident)` draws charger cards (plan.js); `tools` are the links over them. */
  function formHtml(cards, tools) {
    const list = charging(), here = list.filter(a => idsAt(a.ident).length), rest = list.filter(a => !idsAt(a.ident).length), open = here.some(a => a.ident === S.chargerFor) ? S.chargerFor : '';
    const row = a => { const p = at(a.ident), on = open === a.ident;
      const list = on ? [...new Set([C.best(UI.plane(), idsAt(a.ident)), ...idsAt(a.ident)])].map(entry) : [];
      return `<div class="os-row"><b>${esc(a.ident)}</b><div class="os-t" data-lv="plan" data-id="${esc(a.ident)}" aria-live="polite">${rowText(a.ident)}</div><button class="lnk" data-act="siteChoose" data-ap="${esc(a.ident)}" aria-expanded="${on}" aria-label="${on ? 'Close the list' : p.why === 'chosen' ? 'Change the charger' : 'Choose another charger'} for ${esc(a.ident)}">${on ? 'Close' : p.why === 'chosen' ? 'Change' : 'Choose another'}</button>
        ${p.why === 'chosen' ? `<div class="os-back num">On site: ${esc(C.short(C.best(UI.plane(), idsAt(a.ident))))} <button class="lnk" data-act="siteBack" data-ap="${esc(a.ident)}" aria-label="Use the one on site at ${esc(a.ident)}">Use the one on site</button></div>` : ''}${nowHtml(a.ident)}${clashHtml([p])}</div>
        ${on ? `<div class="os-cards">${cards(list, p.id, a.ident)}<div class="os-tools">${tools}</div></div>` : ''}`; };
    const ids = f => rest.filter(f).map(a => a.ident), since = a => C.idsAt(a.ident).length > 0, built = ids(a => C.building(a.ident)), none = ids(a => !C.building(a.ident) && !since(a)), then = ids(since);   // since: one stands there now, not when the link was made
    const why = [built.length ? `${built.join(', ')}: aircraft chargers under construction.` : '', none.length ? `${none.join(', ')}: no charger known.` : '', then.length ? `${then.join(', ')}: no charger known when the link was made.` : ''].filter(Boolean).join(' ');
    const shown = rest.length > 0 || !here.length;
    return `<div class="sec"><div class="lbl"><span class="cap">Charger</span>${shown && !open ? `<span class="os-tools">${tools}</span>` : ''}</div>
      ${here.map(row).join('')}${rest.map(a => nowHtml(a.ident)).join('')}${why ? `<div class="os-why">${esc(why)} Planned with:</div>` : ''}${shown ? cards([], S.chargerId, '') : ''}</div>`;
  }

  // ---- the result ----
  /** What the result says about the chargers of its charges (engine profile): the kinds, each one's name with why, warnings. */
  function inResult(charges) {
    const used = charges.filter(x => x.energyKwh > 0.005), list = (used.length ? used : charges).map(x => at(x.ident)), kinds = [...new Set(list.map(p => p.id))];
    const once = list.filter((p, i) => list.findIndex(q => q.ident === p.ident) === i);
    return { kinds, name: kinds.length === 1 ? list[0].charger.name : '',
      sub: kinds.length === 1 ? list[0].charger.name : kinds.length ? kinds.length + ' kinds of charger' : UI.charger().name,
      by: ident => { const p = at(ident); return p.charger.name + ({ chosen: ', your choice', assumed: ', assumed' }[p.why] || ''); },
      notes: clashHtml(once) + once.map(p => nowHtml(p.ident)).join('') };
  }

  // ---- the live power ----
  function say(text, n) { const t = $('#toast'); if (t && t.classList.contains('act') && !(n > 8)) { setTimeout(() => say(text, (n || 0) + 1), 1000); return; } UI.toast(text); }   // an Undo that is still up goes first
  /** Chargers on site report another power, or there is one more or less: `list` = [{ ident, before, after }] (ids). The
      plan and the network that use them are reckoned again, quietly; what changed on screen is said. */
  function moved(list) {
    const here = charging().map(a => a.ident), words = [], kw = id => `${(entry(id) || {}).power_kw} kW`;
    const planned = list.filter(m => here.includes(m.ident) && !has(S.siteAs, m.ident)).map(m => ({ m, was: at(m.ident, m.before), is: at(m.ident, m.after) })).filter(x => x.was.id !== x.is.id);
    if (planned.length && S.result) UI.plan.resimulate();
    const cfgs = D() ? D().loadCfg() : {}, aps = D() ? D().computeAirports() : {};
    const drawn = S.mode === 'network' || !!($('#drawer') && $('#drawer').classList.contains('open'));
    const net = list.filter(m => aps[m.ident] && !(cfgs[m.ident] || {}).site && D().fleetIds(m.ident, aps[m.ident].contribs, cfgs[m.ident]).some(C.isSite));
    if (S.mode === 'plan') planned.forEach(x => words.push(`${x.m.ident}: the charger is now ${kw(x.is.id)}`));
    if (drawn) net.filter(m => !words.some(w => w.startsWith(m.ident + ':'))).forEach(m => { const fresh = [...new Set(m.after.filter(id => !m.before.includes(id)))]; words.push(`${m.ident}: ${fresh.length === 1 ? `the ${C.entry(fresh[0]).plug} charger${m.after.filter(id => id === fresh[0]).length > 1 ? 's are' : ' is'} now ${kw(fresh[0])}` : `on site now ${C.text(m.after)}`}`); });
    if (UI.visits) UI.visits.moved();
    // The row in the form is a slot that the poll has filled already. A field with an airport being typed in keeps its caret.
    const f = document.activeElement, typing = S.mode === 'plan' && f && f.dataset && f.dataset.ac;
    if (typing) f.addEventListener('blur', () => UI.windows.redraw(), { once: true }); else if ((planned.length && S.mode === 'plan') || (net.length && drawn)) UI.windows.redraw();
    if (words.length) say(words.join('. '));
  }

  // ---- events ----
  const changed = () => UI.plan.onFormChange(false);
  /** The charger for one airport; the one that stands there is no choice but the rule. */
  function choose(ident, id) { if (id === C.best(UI.plane(), idsAt(ident))) delete S.chargerAt[ident]; else S.chargerAt[ident] = id; S.chargerFor = ''; changed(); focus('siteChoose', ident); }
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-act]'); if (!t || S.mode !== 'plan') return; const ap = t.dataset.ap;
    if (t.dataset.act === 'siteChoose') { S.chargerFor = S.chargerFor === ap ? '' : ap; UI.render(); focus('siteChoose', ap); }
    if (t.dataset.act === 'siteBack') { delete S.chargerAt[ap]; S.chargerFor = ''; changed(); focus('siteChoose', ap); }
    if (t.dataset.act === 'siteNow') { delete S.siteAs[ap]; if (S.result) { UI.plan.resimulate(); UI.render(); } else changed(); UI.toast(`${ap}: the chargers that stand there now`); }
  });
  const focus = (act, ap) => { const b = $(`#railBody [data-act="${act}"][data-ap="${ap}"]`); if (b) b.focus(); };
  UI.live.slots.plan = rowText;   // filled in place by every poll (live.js refresh)

  UI.onsite = { at, kwAt, idsAt, charging, chosen, stamp, chooseEverywhere, newPlane, clear, intoLink, liveHtml, formHtml, inResult, moved, choose };
})();
