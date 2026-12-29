/* CNS v2 — ui/share.js: route share links (CNSShare schema 1), build links (CNSBuildShare), the
   custom-charger dialog. State is read from S instead of the classic's form ids; the blob format
   and the /api/share endpoint are the classic's, so its old links still open. */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, esc = UI.esc;
  function currentState() {
    const st = { v: (window.CNSShare && CNSShare.SCHEMA) || 1, a: S.planeId || '', o: S.origin ? S.origin.ident : '', d: S.dest ? S.dest.ident : '',
      s: S.stops.filter(Boolean).map(a => a.ident), t: S.trip, f: { n: +S.freq || 1, u: S.per || 'day' }, c: S.chargerId || '', w: true };
    if (UI.onsite) Object.assign(st, UI.onsite.intoLink());   // the chargers on site as they are here, and the ones chosen
    const ms = (window.CNSShare && CNSShare.settingsDelta) ? CNSShare.settingsDelta() : null; if (ms) st.ms = ms;
    return st;
  }
  /** A forecast travels with the link (weather.js intoLink): one that is still on its way is waited for. */
  async function withWeather() { if (UI.weather.status().kind === 'loading') { UI.toast('Waiting for the forecast…'); await UI.weather.settled(); } }
  async function copyRouteLink() {
    await withWeather();
    let url; try { url = await CNSShare.createShortLink(UI.weather.intoLink(currentState())); } catch (e) { UI.toast('Share link failed. Check the connection and try again.'); return; }
    try { await navigator.clipboard.writeText(url); UI.toast('Link copied'); } catch (e) { window.prompt('Copy this shareable link:', url); }
  }
  async function copyBuildLink() {
    if (!window.CNSBuildShare) return;
    await withWeather();
    try { await CNSBuildShare.copyBuildLink({ createShortLink: st => CNSShare.createShortLink(UI.weather.intoLink(st, true)), writeText: async t => { await navigator.clipboard.writeText(t); }   /* CNSBuildShare shows its own .cns-share-toast; a second toast here would double up */ }); }
    catch (e) { UI.toast('Build link failed: ' + e.message); }
  }
  /** The toast after opening a link. It opens with its own settings: when those took the place of the reader's, it says so
      and Undo puts theirs back (the route or network stays). */
  function opened(text, own, changed) {
    if (JSON.stringify(CNSSettings.loadAll()) === JSON.stringify(own)) { UI.toast(text); return; }
    UI.toast(changed, { label: 'Undo', run: () => { CNSSettings.save(own, true); UI.toast('Your own settings are back'); } });
  }
  /** The aircraft of a link, also under the id it had before the catalogue moved in July 2026 (beta_plane is beta_alia now).
      The two Microliners are named here: in those links "vaeridion" is the one with 9 seats, while the scenarios use it for the other. */
  const WAS = { vaeridion: 'vaeridion_microliner_9_seats', vaeridion_light: 'vaeridion_microliner' }, row = id => UI.PLANES.find(p => p.id === id) || null;
  const planeOf = id => row(id) || row(WAS[id]) || row(UI.resolvePlaneId(id));
  async function applyState(st) {
    if (!st) return false;
    const own = CNSSettings.loadAll(), withLink = 'Opened with the settings of this link';
    if (window.CNSWeather && st.ms) st = Object.assign({}, st, { ms: CNSWeather.fromLink(st) });   // the weather saved with it, or none: never the reader's own
    if (st.k === 'build' && window.CNSBuildShare) { const r = await CNSBuildShare.applyBuild(st, null, { planeById: planeOf, chargerById: id => (window.CHARGERS_BY_ID || {})[id] }); if (!r.restored) { UI.toast('This share link could not be opened'); return true; } UI.network.recomputeAll(); UI.folderChanged(); UI.setMode('network'); UI.map.drawNet(); UI.map.fitNet(); const done = `Build restored: ${UI.visits.restored(CNSDemand.loadFolder())}`; opened(done, own, `${done}. ${withLink}`); return true; }
    if (st.v == null) return false;
    st = CNSBuildShare.cleanRoute(st);
    const by = UI.byId();
    const flown = st.a ? planeOf(st.a) : null; if (flown) S.planeId = flown.id;
    const said = st.a && !flown ? `The aircraft of this link is not in the catalogue any more. Shown with the ${UI.planeShort(UI.plane().name)}` : '';
    if (st.c && UI.CHARGERS.find(c => c.id === st.c)) S.chargerId = st.c;
    if (st.o && by[st.o]) S.origin = by[st.o]; S.dest = by[st.d] || null;   // an embed's range card names only a departure
    S.stops = st.s.map(id => by[id]).filter(Boolean);
    S.trip = st.t; S.freq = st.f.n; S.per = st.f.u;
    CNSSettings.save(st.ms, true);   // over the defaults: the sender's figures, whatever was on here
    if (UI.onsite) { UI.onsite.clear(); Object.assign(S.chargerAt, st.ca); Object.assign(S.siteAs, st.cs); }
    UI.plan.onFormChange(true);
    if (UI.onsite && !st.cr) { UI.onsite.chooseEverywhere(UI.onsite.charging().map(a => a.ident), S.chargerId); if (!S.dest) UI.render(); }   // an older link: its charger, at every airport the planner lands on
    if (S.dest || S.trip === 'training') await UI.plan.simulate(); opened(said || 'Shared route opened', own, said ? `${said}. ${withLink}` : withLink); return true;
  }
  // Links that carry the state in the hash (#r=...): every /embed card clicks through to one.
  async function openHashLink() {
    const blob = new URLSearchParams(location.hash.slice(1)).get('r'); if (!blob) return;
    try { await applyState(CNSShare.decode(blob)); } catch (e) { console.warn('[v2] hash link unreadable', e); UI.toast('This share link could not be opened'); }
  }
  // ---- custom chargers ----
  const MAX = 5;
  function chargerModal() {
    const customs = (window.CNSChargers && CNSChargers.list) ? CNSChargers.list() : [];
    const atMax = customs.length >= MAX;
    UI.modal.open(`<div class="mh"><h3>Custom charger</h3><button class="tb icon" data-modal="close"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="mb"><div class="row" style="gap:8px"><label class="fld" style="flex:1"><input id="ccName" placeholder="Name (e.g. Hangar 4 DC)" maxlength="40"></label><label class="fld" style="width:120px"><input id="ccPower" type="number" min="1" max="10000" placeholder="kW" class="num"></label></div>
      <div class="err" id="ccError" hidden></div>
      <div class="cap" style="margin:14px 0 6px">Your custom chargers · ${customs.length} / ${MAX}</div>
      ${customs.length ? customs.map(c => `<div class="fl" style="grid-template-columns:1fr auto auto"><span class="t">${esc(c.name)}</span><span class="mu num">${c.power_kw} kW</span><button class="rm" data-act="ccRemove" data-id="${esc(c.id)}" title="Remove"><svg class="ic"><use href="#i-x"/></svg></button></div>`).join('') : '<div class="hint">None yet. Custom chargers are shared with everyone on this server.</div>'}</div>
      <div class="btns"><button class="btn p" data-act="ccSave" ${atMax ? 'disabled' : ''}>${atMax ? 'Limit reached (' + MAX + ')' : 'Add charger'}</button><button class="btn" data-modal="close">Close</button></div>`);
  }
  document.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    if (t.dataset.act === 'ccOpen') { chargerModal(); return; }
    if (t.dataset.act === 'ccSave') { const name = $('#ccName').value.trim(), power = parseFloat($('#ccPower').value); const err = $('#ccError');
      if (!name || !(power > 0)) { err.textContent = 'Give the charger a name and a power in kW.'; err.hidden = false; return; }
      try { const c = await CNSChargers.add({ name, power_kw: power }); if (!UI.CHARGERS.find(x => x.id === c.id)) UI.CHARGERS.push(Object.assign({ type: 'Custom', image: '' }, c)); UI.rebuildIndexes(); if (S.chargerFor) UI.onsite.choose(S.chargerFor, c.id); else S.chargerId = c.id; UI.modal.close(); UI.toast('Charger added'); UI.plan.onFormChange(false); }
      catch (ex) { err.textContent = ex.message || 'Could not add the charger.'; err.hidden = false; } return; }
    if (t.dataset.act === 'ccRemove') { try { await CNSChargers.remove(t.dataset.id); const i = UI.CHARGERS.findIndex(x => x.id === t.dataset.id); if (i >= 0) UI.CHARGERS.splice(i, 1); UI.rebuildIndexes(); if (S.chargerId === t.dataset.id) S.chargerId = UI.CHARGERS[0].id; chargerModal(); UI.plan.onFormChange(false); } catch (ex) { UI.toast('Could not remove: ' + ex.message); } }
  });
  UI.share = { copyRouteLink, copyBuildLink, applyState, openHashLink };
})();
