/* The public aircraft catalogue: filters, sorting, the list view and the detail view, on a page the server already wrote
   in full (templates/catalog.html). No data is loaded: every figure is taken from the page, worded there once.
   The address holds the filters and the open aircraft, so what somebody sees can be shared as a link. */
(function () {
  const DIMS = ['type', 'propulsion', 'status'], SORTS = ['range', 'battery', 'name'];   // no sort = seats, the server's order

  // ---- pure part (tests/js_catalog.test.mjs) ----------------------------------------------------
  /** Address → state. `known` = { type: [...], propulsion: [...], status: [...], aircraft: { key: [profile keys] } }:
      anything the page does not have reads as not set. */
  function read(search, known) {
    const q = new URLSearchParams(search), st = { view: q.get('view') === 'list' ? 'list' : '', sort: SORTS.includes(q.get('sort')) ? q.get('sort') : '' };
    DIMS.forEach(d => { st[d] = (known[d] || []).includes(q.get(d)) ? q.get(d) : ''; });
    const a = q.get('aircraft'), own = a && Object.prototype.hasOwnProperty.call(known.aircraft, a) ? known.aircraft[a] : null;
    st.aircraft = own ? a : ''; st.profile = own && own.includes(q.get('profile')) ? q.get('profile') : '';
    return st;
  }
  /** State → '?…', or '' for the plain page. */
  function query(st) {
    const q = new URLSearchParams(); [...DIMS, 'sort', 'view', 'aircraft'].forEach(k => { if (st[k]) q.set(k, st[k]); });
    if (st.aircraft && st.profile) q.set('profile', st.profile);
    const s = q.toString(); return s ? '?' + s : '';
  }
  const fits = (p, st) => !st.propulsion || p.propulsion === st.propulsion;
  /** The profile a card shows: the one that leads on the sorted measure among those the filter allows. An empty flight
      never leads (its range is not one anybody can sell). The first wins a tie, so the order in the catalog counts. */
  function lead(profiles, st) {
    const m = st.sort === 'name' || !st.sort ? 'seats' : st.sort; let ps = profiles.filter(p => fits(p, st)); if (!ps.length) ps = profiles;
    const real = ps.filter(p => !p.ferry); if (real.length) ps = real;
    return ps.reduce((best, p) => (p[m] || 0) > (best[m] || 0) ? p : best);
  }
  const matches = (a, st) => (!st.type || a.type === st.type) && (!st.status || a.status === st.status) && a.profiles.some(p => fits(p, st));
  /** The aircraft in the order of the page: missing values last, equal ones by name. */
  function order(fleet, st) {
    const m = st.sort || 'seats', name = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true });
    return fleet.slice().sort((a, b) => m === 'name' ? name(a, b) : (lead(b.profiles, st)[m] || 0) - (lead(a.profiles, st)[m] || 0) || name(a, b));
  }
  window.CNSCatalog = { read, query, lead, matches, order };

  // ---- the page -----------------------------------------------------------------------------------
  if (typeof document === 'undefined' || !document.getElementById('grid')) return;
  const $ = (s, el) => (el || document).querySelector(s), $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const grid = $('#grid'), form = $('#tools'), box = $('#detail');
  const fleet = $$('.ac', grid).map(el => ({ el, key: el.dataset.key, name: el.dataset.name, type: el.dataset.type, status: el.dataset.status,
    profiles: $$('.figs', el).map(f => ({ key: f.dataset.p, propulsion: f.dataset.propulsion, range: +f.dataset.range || 0, seats: +f.dataset.seats || 0, battery: +f.dataset.battery || 0, ferry: 'ferry' in f.dataset })) }));
  const byKey = new Map(fleet.map(a => [a.key, a]));
  const known = { aircraft: Object.fromEntries(fleet.map(a => [a.key, a.profiles.map(p => p.key)])) };
  DIMS.forEach(d => { known[d] = form.elements[d] ? Array.from(form.elements[d].options, o => o.value).filter(Boolean) : []; });
  let st = read(location.search, known), shown = fleet, openKey = '';

  const save = push => history[push ? 'pushState' : 'replaceState'](push ? { detail: true } : history.state, '', location.pathname + query(st));

  function setProfile(a, key) {
    a.profile = key;
    $$('.figs,.spec', a.el).forEach(x => { x.hidden = x.dataset.p !== key; });
    const r = $$('.pro input', a.el).find(x => x.value === key); if (r) r.checked = true;
  }
  /** Filters and order on the cards. A new filter or order also picks the profile each card shows. */
  function apply() {
    fleet.forEach(a => { a.el.hidden = !matches(a, st); setProfile(a, lead(a.profiles, st).key); });
    shown = order(fleet.filter(a => !a.el.hidden), st); shown.forEach(a => grid.append(a.el));
    [...DIMS, 'sort'].forEach(k => { const s = form.elements[k]; if (s) { s.value = st[k]; s.classList.toggle('on', k !== 'sort' && !!st[k]); } });
    $('#count').textContent = shown.length === fleet.length ? `${fleet.length} aircraft` : `${shown.length} of ${fleet.length} aircraft`;
    $('#none').hidden = shown.length > 0; $('.lh').hidden = !shown.length; layout();
  }
  function layout() { $('#fleet').classList.toggle('list', st.view === 'list'); $('#fleet').dataset.sort = st.sort; $$('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === st.view))); }

  // ---- detail view: the card's own content, in a dialog ----
  /** The range and seats bars again, with a mark for every other aircraft: where does this one stand? */
  function bars(a) {
    const out = $('#dBars'); const dl = document.createElement('dl'); const fig = x => $$('.figs', x.el).find(f => f.dataset.p === x.profile);
    $$('.bar', fig(a)).forEach((b, i) => { const c = b.cloneNode(true), track = $('.track', c);
      fleet.forEach(o => { const w = o !== a && $$('.bar', fig(o))[i].querySelector('.track i'); if (w) { const m = document.createElement('b'); m.style.left = w.style.width; track.append(m); } });
      dl.append(c); });
    const p = document.createElement('p'); p.className = 'others'; p.textContent = 'The small marks under a bar are the other aircraft.';
    out.replaceChildren(dl, p);
  }
  function fill(a) {
    $('#dMaker').textContent = $('.mk', a.el).textContent; $('#dName').textContent = a.name;
    const ph = $('.ph', a.el).cloneNode(true), img = $('img', ph); if (img) { img.loading = 'eager'; img.sizes = '(min-width:720px) 420px, 100vw'; }
    $('#dPhoto').replaceChildren(...ph.childNodes);
    const id = [$('.st', a.el).cloneNode(true)], pro = $('.pro', a.el);
    if (pro) { const c = pro.cloneNode(true); $$('input', c).forEach(x => { x.name = 'detail'; x.checked = x.value === a.profile; }); id.push(c); }
    $('#dId').replaceChildren(...id);
    figures(a);
    const i = shown.indexOf(a); $('#dPos').textContent = i < 0 ? '' : `${i + 1} of ${shown.length}`;
    $('#dPrev').disabled = i <= 0; $('#dNext').disabled = i < 0 || i === shown.length - 1;
  }
  function figures(a) { const spec = $$('.spec', a.el).find(s => s.dataset.p === a.profile).cloneNode(true);
    bars(a); $('#dNotes').replaceChildren($('.notes', spec)); $('#dSpec').replaceChildren(spec); }
  /** Show the aircraft in `st`; the address is the caller's business. */
  function open() {
    const a = byKey.get(st.aircraft); if (!a) return;
    if (st.profile) setProfile(a, st.profile);
    openKey = a.key; fill(a); if (!box.open) box.showModal(); $('.db').scrollTop = 0;
  }
  const named = a => a.profiles.length > 1 ? a.profile : '';      // the address names a profile only where there is a choice
  function go(key, push) { const a = byKey.get(key); st.aircraft = key; st.profile = named(a); save(push); open(); }

  form.addEventListener('submit', e => e.preventDefault());
  form.addEventListener('change', e => { st[e.target.name] = e.target.value; apply(); save(); });
  $$('[data-view]').forEach(b => b.addEventListener('click', () => { st.view = b.dataset.view; layout(); save(); }));
  $('#reset').addEventListener('click', () => { DIMS.forEach(d => { st[d] = ''; }); apply(); save(); form.elements[0].focus(); });
  grid.addEventListener('click', e => { const l = e.target.closest('.open'); if (!l || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); go(l.closest('.ac').dataset.key, true); });
  grid.addEventListener('change', e => { if (e.target.matches('.pro input')) setProfile(byKey.get(e.target.closest('.ac').dataset.key), e.target.value); });
  $('#dId').addEventListener('change', e => { const a = byKey.get(openKey); setProfile(a, e.target.value); st.profile = named(a); save(); figures(a); });
  $('#dPrev').addEventListener('click', () => step(-1)); $('#dNext').addEventListener('click', () => step(1));
  function step(d) { const a = shown[shown.indexOf(byKey.get(openKey)) + d]; if (a) go(a.key); }
  $('#dClose').addEventListener('click', () => box.close());
  box.addEventListener('click', e => { if (e.target === box) box.close(); });      // the dimmed page around it
  // Escape, the button, the page around it or the Back key: all end here. The view that a click opened is a step in the
  // history, so closing it takes that step back; one that came with the link just leaves the address.
  box.addEventListener('close', () => { const a = byKey.get(openKey); openKey = '';
    if (st.aircraft) { st.aircraft = st.profile = ''; if (history.state && history.state.detail) history.back(); else save(); }
    if (a && !a.el.hidden) { const l = $('.open', a.el); l.focus({ preventScroll: true }); a.el.scrollIntoView({ block: 'nearest' }); } });
  window.addEventListener('popstate', () => { const was = query({ ...st, aircraft: '' }); st = read(location.search, known);
    if (query({ ...st, aircraft: '' }) !== was) apply(); if (st.aircraft) open(); else if (box.open) box.close(); });

  apply(); open();
})();
