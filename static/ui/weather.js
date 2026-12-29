/* CNS v2 — ui/weather.js: the forecast in the plan (CNSSettings.wind, mode 'live'; the field itself: static/weather.js).
   1. Asking: the field for the area of the plan and the network (GET /api/weather/field) and the weather at the
      airports (GET /api/weather/airports). UI.render() only pokes; a moment later check() compares what is wanted with
      what is there, so typing asks for nothing and a plan inside the loaded area costs no request. The plan is in still
      air until the field is here, and again when it can't be had: that is always said, at the control and in the result.
   2. Saying: the places that show it are slots ([data-wx]) that refresh() fills in place, as in ui/live.js.
   A field that came with a share link is frozen: nothing is asked until the reader wants the weather of now.
   The control in the topbar and the streaks over the map are in ui/wind.js. */
(function () {
  const UI = window.CNSUI, S = UI.S, $$ = UI.$$, esc = UI.esc, ST = () => window.CNSSettings, W = () => window.CNSWeather;
  const MIN = 60000, HOUR = 60 * MIN, OLD_MS = 3 * HOUR, AIR_MS = 10 * MIN, WAIT_MS = 15000, TRIES = 3;
  const WHOLE = [78, 118], BOTH = [45, 70];   // largest area in degrees: what the server takes (80 x 120), and what the plan and the network may share
  const wind = () => ST().loadAll().wind, live = () => { const w = wind(); return !!(w.enabled && w.mode === 'live'); }, frozen = () => live() && !!wind().frozen;
  const field = () => (live() ? W().get(wind().key) : null);
  const save = patch => ST().save({ wind: patch });

  // ---- times: the viewer's clock, with UTC beside it where it matters -----------------------------------------
  const pad = n => String(n).padStart(2, '0'), clock = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const midnight = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const dayOf = (t, now) => Math.round((midnight(t) - midnight(now || Date.now())) / (24 * HOUR));
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const date = t => { const d = new Date(t); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
  /** 'today 14:00', 'tomorrow 09:00', 'Thu 31 Dec 09:00'; a day that has passed (or `plain`): '29 Dec 14:00'. */
  function when(iso, plain) { const t = Date.parse(iso), n = dayOf(t); return `${plain || n < 0 || n > 6 ? date(t) : n === 0 ? 'today' : n === 1 ? 'tomorrow' : DAYS[new Date(t).getDay()] + ' ' + date(t)} ${clock(t)}`; }
  const utc = iso => `${iso.slice(11, 16)} UTC`, utcDay = iso => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${utc(iso)}`;
  const isoHour = t => new Date(Math.floor(t / HOUR) * HOUR).toISOString().slice(0, 16) + 'Z', nowHour = () => isoHour(Date.now() + HOUR / 2);   // "now" is the hour nearest to it, as the server has it
  const ago = ms => (ms < 90 * 1000 ? 'just now' : ms < 90 * MIN ? `${Math.round(ms / MIN)} min ago` : `${Math.round(ms / HOUR)} hours ago`);

  // ---- what the plan needs -----------------------------------------------------------------------------------------
  const ll = a => ({ lat: +(a.latitude_deg ?? a.lat), lon: +(a.longitude_deg ?? a.lon) }), real = p => Number.isFinite(p.lat) && Number.isFinite(p.lon);
  const planPoints = () => [...UI.chain(), S.origin, S.dest, ...S.stops].filter(Boolean).map(ll).filter(real);
  const netPoints = () => (window.CNSDemand ? CNSDemand.loadFolder() : []).flatMap(t => [{ lat: +t.originLat, lon: +t.originLon }, { lat: +t.destLat, lon: +t.destLon }, ...(t.stops || []).map(ll), ...(t.legVias || []).flat().map(ll)]).filter(real);
  /** With "Reachable in one hop" on, the ring around the route's airports counts too, or it bulges where the forecast ends. */
  function ringPoints(plan) { const cb = UI.$('#fReachGraph'); if (!cb || !cb.checked || !plan.length) return []; const b = W().boxOf(plan, Math.min(900, UI.planner.availableRangeKm() || 0)); return [{ lat: b.la0, lon: b.lo0 }, { lat: b.la1, lon: b.lo1 }]; }
  const km = (a, b) => CNSRouting.haversineKm(a, b);
  /** The area to ask for: room around the points for the stops the planner may choose, wider when they lie further apart. */
  function areaOf(pts) { const b0 = W().boxOf(pts, 0), across = km({ lat: b0.la0, lon: b0.lo0 }, { lat: b0.la1, lon: b0.lo1 }); return W().boxOf(pts, Math.max(200, Math.min(700, across * 0.4))); }
  const tooWide = (b, max = WHOLE) => b.la1 - b.la0 > max[0] || b.lo1 - b.lo0 > max[1];
  /** { pts, box } for the plan and the network together; when they lie far apart for the one on screen; { wide } when that
   *  is too wide as well, null without airports. */
  function wanted() {
    const at = planPoints(), plan = [...at, ...ringPoints(at)], net = netPoints();
    for (const [pts, max] of [[[...plan, ...net], BOTH], [S.mode === 'network' ? net : plan, WHOLE]]) { if (!pts.length) continue; const box = areaOf(pts); if (!tooWide(box, max)) return { pts, box }; }
    return plan.length || net.length ? { wide: true } : null;
  }
  /** A stop the planner chose lies outside the field in force: the next area holds the old one too, so two routes that
   *  each fly best in the other's wind can't keep asking for one another. */
  function grown(need, f, w) {
    if (S.mode === 'network' || !f || !rightHour(f, w) || !W().covers(f, [S.origin, S.dest].filter(Boolean).map(ll))) return need;
    const b = need.box, box = W().boxOf([{ lat: b.la0, lon: b.lo0 }, { lat: b.la1, lon: b.lo1 }, { lat: f.la0, lon: f.lo0 }, { lat: f.la0 + (f.nla - 1) * f.d, lon: f.lo0 + (f.nlo - 1) * f.d }], 0);
    return tooWide(box) ? need : { pts: need.pts, box };
  }
  const idOf = (need, w) => `${w.now ? 'now' : w.hour} ${[need.box.la0, need.box.lo0, need.box.la1, need.box.lo1].join(',')}`;
  /** The field in force is the one for the hour the operator chose? One for "now" stays until the next hour strikes. */
  const rightHour = (f, w) => { const past = Date.now() - Date.parse(f.valid); return w.now ? past < HOUR && past > -31 * MIN : f.valid === w.hour; };

  // ---- asking for the field -------------------------------------------------------------------------------------------
  let busy = null, failed = null, timer = 0;   // busy: { id, ctl }; failed: { id, why, at }
  let done = '';                               // the last question answered: an answer smaller than asked is not asked for again
  const pause = (ms, ctl) => new Promise((ok, no) => { const t = setTimeout(ok, ms); ctl.signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('stopped')); }); });
  /** GET as JSON. A server that is still fetching says 503 with Retry-After: when that is soon, we wait and ask again. */
  async function ask(url, ctl) {
    for (let n = 1; ; n++) {
      const stop = new AbortController(), t = setTimeout(() => stop.abort(), WAIT_MS), end = () => stop.abort(); ctl.signal.addEventListener('abort', end);
      let r, j = null;
      try { r = await fetch(url, { signal: stop.signal }); if (/json/.test(r.headers.get('Content-Type') || '')) j = await r.json(); }
      catch (e) { throw new Error(ctl.signal.aborted ? 'stopped' : stop.signal.aborted ? 'The forecast took too long.' : 'There is no connection to the server.'); }
      finally { clearTimeout(t); ctl.signal.removeEventListener('abort', end); }
      if (r.ok && j) return j;
      const later = +r.headers.get('Retry-After');
      if (r.status === 503 && later > 0 && later <= 30 && n < TRIES) { await pause(later * 1000, ctl); continue; }
      if (r.status === 401 || r.redirected) throw new Error('Your session has ended. Reload the page and log in.');
      throw new Error(j && typeof j.error === 'string' ? j.error : 'The forecast service does not answer.');
    }
  }
  async function load(need) {
    const w = wind(), id = idOf(need, w), [t, box] = id.split(' ');
    if (busy && busy.id === id) return; stop();
    const mine = busy = { id, ctl: new AbortController() }; failed = null; show();
    let why = '';
    try {
      const f = W().check(await ask(`/api/weather/field?box=${box}&t=${encodeURIComponent(t)}`, mine.ctl)); if (busy !== mine) return;
      if (!f) throw new Error('The forecast could not be read.');
      if (!w.now && f.valid !== w.hour) throw new Error('The answer is for another hour.');
      busy = null; done = id; air.forEach((x, k) => { if (x.a === undefined) air.delete(k); });   // the service is back: the airports that failed may be asked again
      const key = W().keep(W().cut(f, need.box), { got: Date.now() }); told = '';
      if (key !== w.key) save({ key }); else show();   // the settings subscription re-plans the route and the network
      return;
    } catch (e) { why = e.message; }
    if (busy === mine) { busy = null; giveUp(id, why); }
  }
  const stop = () => { if (busy) { busy.ctl.abort(); busy = null; } };
  /** No forecast. When the field in force still is for the chosen hour it stays, with its age; else the plan goes back to
   *  still air. */
  function giveUp(id, why) { failed = { id, why, at: Date.now() }; const w = wind(), f = field(); if (w.key && !(f && rightHour(f, w))) save({ key: undefined }); else show(); }
  /** Compare the field in force with what is wanted, and ask for it. `again`: the operator said so, also right after a failure. */
  function checkField(again) {
    const w = wind(), f = field(), need = wanted();
    if (!w.now && !(Date.parse(w.hour) > Date.now() - 2 * HOUR)) { UI.toast('The chosen hour has passed. The weather is now that of this hour.'); save({ now: true, hour: undefined }); return; }
    if (!need) return;
    if (need.wide) { if (!failed || failed.id !== 'wide') { stop(); giveUp('wide', 'The routes lie too far apart for one forecast.'); } return; }
    const right = !!f && rightHour(f, w), good = right && W().covers(f, need.pts), young = right && Date.now() - (W().about(w.key).got || 0) < OLD_MS;
    if (good && young && !again) { stop(); if (failed) { failed = null; show(); } return; }
    const here = again || good ? '' : W().find(w.now ? nowHour() : w.hour, need.pts);   // this page had it already
    if (here) { stop(); failed = null; save({ key: here }); return; }
    const next = good ? need : grown(need, f, w), id = idOf(next, w);
    if (!again && failed && failed.id === id && Date.now() - failed.at < 5 * MIN) return;
    if (!again && young && done === id) { stop(); return; }   // asked already: the answer covers less than the route
    load(next);
  }
  function check(again) {
    clearTimeout(timer); timer = 0;
    if (!live() || frozen()) { stop(); failed = null; } else checkField(again);
    askAir(again);
  }
  /** Called at the end of every UI.render(): only sets a timer. */
  function poke() { if (live() || busy) { clearTimeout(timer); timer = setTimeout(check, 350); } }

  // ---- the weather at the airports ----------------------------------------------------------------------------------------
  const air = new Map();   // 'now EHLE' or '2026-12-29T14:00Z EHLE' -> { at, a } (a: null without a station, undefined when it failed)
  let airBusy = false; const extra = new Set();   // airports of open popups
  const hourKey = () => { const w = wind(); return w.now ? 'now' : w.hour; };
  const routeIds = () => (S.trip === 'waypoints' ? UI.chain().filter(a => a.type !== 'waypoint') : UI.chain()).map(a => a.ident).filter((id, i, l) => id && l.indexOf(id) === i);
  /** One airport's weather: { a } (null: no station near it), { wait }, { failed }, { gone } (not saved with the link). */
  function airOf(id) {
    if (frozen()) { const saved = W().about(wind().key).air; return saved && id in saved ? { a: saved[id] } : { gone: true }; }
    const x = air.get(hourKey() + ' ' + id); return !x ? { wait: true } : x.a === undefined ? { failed: true } : { a: x.a };
  }
  async function askAir(again) {
    if (!live() || frozen() || airBusy) return;
    const h = hourKey(), fresh = id => { const x = air.get(h + ' ' + id); return x && Date.now() - x.at < (x.a === undefined ? (again ? 0 : MIN) : AIR_MS); };
    const ids = [...new Set([...(S.mode === 'plan' ? routeIds() : []), ...extra])].filter(id => /^[A-Za-z0-9-]{2,12}$/.test(id) && !fresh(id)).slice(0, 40); if (!ids.length) return;
    airBusy = true; let got = null;
    try { const j = await ask(`/api/weather/airports?ids=${encodeURIComponent(ids.join(','))}&t=${encodeURIComponent(h)}`, new AbortController()); got = W().airports(j.airports); }
    catch (e) { /* said where the weather would stand */ }
    airBusy = false; if (air.size > 400) air.clear();
    ids.forEach(id => air.set(h + ' ' + id, { at: Date.now(), a: got ? (got[id] || null) : undefined }));
    refresh(); poke();   // the route may have changed meanwhile
  }

  // ---- in words --------------------------------------------------------------------------------------------------------------
  const WX = { DZ: 'drizzle', RA: 'rain', SN: 'snow', SG: 'snow grains', IC: 'ice crystals', PL: 'ice pellets', GR: 'hail', GS: 'small hail', UP: 'precipitation', BR: 'mist', FG: 'fog', FU: 'smoke', VA: 'volcanic ash', DU: 'dust', SA: 'sand', HZ: 'haze', PO: 'dust whirls', SQ: 'squalls', FC: 'funnel cloud', SS: 'sandstorm', DS: 'duststorm', PY: 'spray' };
  const HOW = { MI: 'shallow ', BC: 'patches of ', PR: 'partial ', DR: 'drifting ', BL: 'blowing ', FZ: 'freezing ' };
  /** METAR weather codes in words: '-SHRA' light rain showers, 'FZFG' freezing fog; an unknown code stays as it is. */
  function wxText(code) {
    return String(code || '').split(/\s+/).filter(c => c && c !== 'NSW' && !/^\/+$/.test(c)).map(c => {
      const m = /^([-+]|VC)?((?:MI|BC|PR|DR|BL|SH|TS|FZ)*)((?:[A-Z]{2})*)$/.exec(c); if (!m) return c;
      const how = m[2].match(/../g) || [], what = (m[3].match(/../g) || []); if (what.some(x => !WX[x])) return c;
      const words = what.map(x => WX[x]).join(' and '), storm = how.includes('TS'), shower = how.includes('SH');
      const body = storm ? 'thunderstorm' + (words ? ' with ' + words : '') : how.map(x => HOW[x] || '').join('') + words + (shower ? (words ? ' ' : '') + 'showers' : '');
      return (m[1] === '-' ? 'light ' : m[1] === '+' ? 'heavy ' : '') + body + (m[1] === 'VC' ? ' nearby' : '');
    }).join(', ');
  }
  const deg = d => String(Math.round(d) || 360).padStart(3, '0') + '°';
  const windText = w => (!w.kt ? 'calm' : `wind ${w.from == null ? 'variable' : deg(w.from)} at ${w.kt} kt${w.gust > w.kt ? `, gusts ${w.gust}` : ''}`);
  const visText = a => (a.visMore && a.visM >= 9999 ? '10 km or more' : a.visM < 1000 ? `${Math.round(a.visM)} m` : `${+(a.visM / 1000).toFixed(a.visM < 5000 ? 1 : 0)} km`);
  const degC = t => `${Math.round(t) || 0} °C`.replace('-', '−');
  const ft = v => Math.round(v).toLocaleString('en') + ' ft';
  /** An airport's weather in one line. An airport forecast names no temperature: `model`, that of the wind forecast, then. */
  function line(a, model) {
    const text = [a.wind && windText(a.wind), a.visM != null && 'visibility ' + visText(a), a.ceilFt != null ? 'cloud base ' + ft(a.ceilFt) : a.cat && !a.ceilUnknown && 'no cloud ceiling', a.tempC != null ? degC(a.tempC) : model != null && 'about ' + degC(model), a.wx && wxText(a.wx)].filter(Boolean).join(', ');
    return a.worse ? `${text ? text + '. ' : ''}${Cap(a.worse)}` : text;
  }
  const Cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  /** Not VFR weather at that hour, for an aircraft that flies VFR: SERA.5005 in a control zone, which only a large
   *  airport is sure to have; anywhere else it is our own caution limit. '' when it is fine or not known. */
  function vfrWarning(id, a, p) {
    if (!a || !p || p.regime !== 'VFR') return '';
    const low = a.ceilFt != null && a.ceilFt < 1500, dim = a.visM != null && a.visM < 5000, zone = (UI.byId()[id] || {}).type === 'large_airport';
    if (a.cat !== 'below') return a.worseCat === 'below' ? `At times below ${zone ? 'the VFR minimum in a control zone' : '1,500 ft or 5 km, our caution limit,'} at ${id}` : '';
    const what = [low && 'cloud base ' + ft(a.ceilFt), dim && 'visibility ' + visText(a)].filter(Boolean).join(' and ') || 'weather';
    return `${Cap(what)} at ${id}: ${zone ? 'below the VFR minimum in a control zone' : `below ${[low && '1,500 ft', dim && '5 km'].filter(Boolean).join(' and ') || 'the limits'}, our caution limit`}`;
  }
  const from = (id, a) => (a.km > 0 || (a.station && a.station !== id) ? `${a.station}, ${Math.max(1, Math.round(a.km))} km away` : '');
  const kindText = (id, a) => [a.kind === 'report' ? `Report${a.time ? ' of ' + clock(Date.parse(a.time)) : ''}` : 'Airport forecast', from(id, a)].filter(Boolean).join(' · ');
  /** Wind and temperature at the surface from the field: what is left where no station is near. */
  const modelAt = id => { const f = field(), a = UI.byId()[id]; return f && a ? W().ground(f, ll(a).lat, ll(a).lon) : null; }, modelTemp = id => (modelAt(id) || {}).tempC;
  const modelLine = id => { const g = modelAt(id); return g ? `${windText({ from: Math.round(g.fromDeg / 10) * 10, kt: Math.round(g.kt) })}${g.tempC == null ? '' : ', ' + degC(g.tempC)}` : ''; };
  const tempAt = id => { const x = airOf(id); return x.a && x.a.tempC != null ? x.a.tempC : modelTemp(id); };

  // ---- what the wind does to this result: kept per profile, a render never recomputes it ---------------------------------------
  const _sum = new WeakMap(), total = (p, k) => p.legs.reduce((s, l) => s + l[k], 0);
  function effect(prof) {
    if (!prof || prof.training || !field()) return null; if (_sum.has(prof)) return _sum.get(prof);
    const d = S.result || (S.prevLive && S.prevLive.result), calm = ST().whatIf({ wind: { enabled: false } }, () => (d ? UI.plan.profileOf(d) : null)); if (!calm) return null;
    const k = total(calm, 'energyKwh') > 0 ? 'energyKwh' : 'flightMin', of = (a, b) => Math.round((total(a, k) / total(b, k) - 1) * 100);
    const e = { time: k === 'flightMin', pct: of(prof, calm), gap: prof.legs.reduce((s, l) => s + (l.windGap || 0) * l.rawKm, 0) / Math.max(1e-9, total(prof, 'rawKm')), back: null };
    if (prof.tripType === 'one-way') {   // wind costs on a round trip: never only the lucky half
      const turn = a => a.slice().reverse(), b = UI.plan.profileOf(Object.assign({}, d, { _origin: d._dest, _dest: d._origin, stops: turn(d.stops || []), _wps: d._wps && turn(d._wps), _legVias: d._legVias && turn(d._legVias).map(turn) }));
      e.back = { pct: of(b, calm), far: b.legs.some(l => l.overRange) && !prof.legs.some(l => l.overRange), no: b.legs.some(l => CNSFlight.airRatio(l) > 3) };
    }
    _sum.set(prof, e); return e;
  }
  function effectText(e) {
    const noun = e.time ? 'flying time' : 'energy', b = e.back;
    const back = !b ? '' : b.no ? ' The way back cannot be flown in this wind.' : ` The way back would take ${b.pct ? `${Math.abs(b.pct)} % ${b.pct > 0 ? 'more' : 'less'}` : 'the same'}${b.far ? ', which does not fit without another stop' : ''}.`;
    return `${e.pct ? `<b>${Math.abs(e.pct)} % ${e.pct > 0 ? 'more' : 'less'} ${noun}</b> than` : `<b>About the same ${noun}</b> as`} in still air.${back}${e.gap > 0.005 ? ` ${Math.max(1, Math.round(e.gap * 100))} % of the route lies outside the forecast and is flown in still air.` : ''}`;
  }

  // ---- the state of the forecast, once, for every place that says it ---------------------------------------------------------------
  let told = '';   // the hour the operator last heard of by toast
  /** { kind: off | idle (no route yet) | loading | ok | old | frozen | none, text, act: [label, action] } */
  function status() {
    if (!live()) return { kind: 'off', text: '' };
    const w = wind(), f = field(), target = when(w.now ? nowHour() : w.hour);
    if (w.frozen) return f ? { kind: 'frozen', text: `Weather of ${when(f.valid, true)}, saved with this link.`, act: ['Use the weather of now', 'wxNow'] } : { kind: 'none', text: 'The weather saved with this link could not be read. Planned in still air.', act: ['Use the weather of now', 'wxNow'] };
    if (busy) return { kind: 'loading', text: `Fetching the forecast for ${target}. Until it is here, this is the plan ${f ? `in the wind of ${when(f.valid)}` : 'in still air'}.` };
    const need = f && !failed ? null : wanted();
    if (failed) return f ? { kind: 'old', text: `${failed.why} This is the forecast for ${when(f.valid)}, loaded ${ago(Date.now() - (W().about(w.key).got || 0))}.${need && need.pts && !W().covers(f, need.pts) ? ' Outside its area the plan is in still air.' : ''}`, act: ['Try again', 'wxAgain'] } : { kind: 'none', text: `No forecast. ${failed.why} Planned in still air.`, act: failed.id === 'wide' ? null : ['Try again', 'wxAgain'] };
    return f ? { kind: 'ok', text: '' } : need ? { kind: 'loading', text: `Fetching the forecast for ${target}. Until it is here, this is the plan in still air.` } : { kind: 'idle', text: 'Pick an airport first: the forecast is fetched for the area of the route.' };
  }
  const WARN = '<svg class="wx-i" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.2 11.2 10.8H.8z"/><path d="M6 4.6v2.8M6 9.1v.1"/></svg>';
  function statusHtml(st) {
    st = st || status(); if (!st.text) return '';
    const act = st.act ? ` <button type="button" class="lnk" data-act="${st.act[1]}">${st.act[0]}</button>` : '', warn = st.kind === 'none' || st.kind === 'old';
    return `<div class="wx-s${warn ? ' warn' : ''}">${warn ? WARN : ''}<span>${esc(st.text)}${act}</span></div>`;
  }
  /** Always there with the weather: what it is, from whom and for when. */
  function sourceText(airToo) {
    const f = field(); if (!f) return 'Planning aid, not a weather briefing.';
    return `Planning aid, not a weather briefing. Wind: ${f.source}, run ${utcDay(f.run)}, for ${when(f.valid, frozen())} (${utc(f.valid)}).${airToo ? ' Airports: aviationweather.gov.' : ''}`;
  }
  /** The height the wind is read at, in feet, as a pilot says it. */
  const altFt = p => Math.round(ST().cruiseAltM(p) / 0.3048 / 100) * 100;

  // ---- drawn ---------------------------------------------------------------------------------------------------------------------------
  function airRow(id) {
    const x = airOf(id), a = x.a, p = UI.plane(), model = modelLine(id); let text, note = '', warn = '';
    if (a) { text = Cap(line(a, modelTemp(id))) || 'The report holds nothing we can read'; note = kindText(id, a) + (a.cat === 'marginal' && p.regime === 'VFR' ? ' · marginal for VFR' : ''); warn = vfrWarning(id, a, p); }
    else if (x.wait) text = 'Fetching the weather…';
    else { text = x.failed ? 'The weather could not be fetched' : x.gone ? 'No weather saved for this airport' : 'No weather station within 40 km'; if (model) note = `At the ground in the wind forecast: ${model}`; }
    return `<div class="wx-ap"><b>${esc(id)}</b><div><div>${esc(text)}</div>${note ? `<div class="wx-n num">${esc(note)}</div>` : ''}${warn ? `<div class="wx-s warn">${WARN}<span>${esc(warn)}</span></div>` : ''}</div></div>`;
  }
  /** Cold where this aircraft charges, and Winter is off: said, never switched for them. */
  function coldHtml() {
    const prof = S.profile, p = UI.plane(); if (!prof || ST().winter().on || !(p.battery_kwh > 0)) return '';
    const at = [...new Set(prof.charges.filter(c => c.energyKwh > 0).map(c => c.ident))].map(id => ({ id, t: tempAt(id) })).filter(x => x.t != null && x.t <= 5); if (!at.length) return '';
    const cold = degC(Math.min(...at.map(x => x.t))), ids = at.map(x => x.id), names = ids.length > 1 ? ids.slice(0, -1).join(', ') + ' and ' + ids[ids.length - 1] : ids[0];
    return `<div class="wx-cold"><span>${cold} at ${esc(names)}, where this aircraft charges. A cold battery charges slower and holds less.</span><button type="button" class="btn sm" data-act="wxWinter">Switch Winter on</button></div>`;
  }
  const SLOT = {
    sum: () => { const st = status(), e = effect(S.profile || (S.prevLive && S.prevLive.profile)); return statusHtml(st) + (e ? `<div class="num">${effectText(e)}</div>` : ''); },
    air: () => routeIds().map(airRow).join('') + coldHtml(),
    src: () => esc(sourceText(true)),
    pop: id => { const x = airOf(id), t = x.a ? `${line(x.a, modelTemp(id))}${from(id, x.a) ? ` (${from(id, x.a)})` : ''}` : x.wait ? 'fetching the weather…' : modelLine(id) || (x.failed ? 'weather could not be fetched' : 'no weather station within 40 km'); return x.gone && !modelLine(id) ? '' : `<b>${esc(Cap(frozen() ? when(field().valid, true) : hourKey() === 'now' ? 'now' : when(hourKey())))}</b> ${esc(t)}`; },
    form: () => { const st = status(); return ['none', 'old', 'frozen'].includes(st.kind) ? statusHtml(st) : ''; },   // only what is wrong; the figures are in the result
    net: () => { const st = status(), f = field(); return statusHtml(st) + (f && W().dayOnly(CNSDemand.loadFolder()) ? `<div>The whole day is flown in the wind of ${esc(when(f.valid, frozen()))}. One day is not a year, so there are no figures per year.</div>` : '') + `<div class="hint">${esc(sourceText(false))}</div>`; },
  };
  const slot = (what, id, cls) => `<div class="${cls}" data-wx="${what}"${id ? ` data-id="${esc(id)}"` : ''}${what === 'sum' || what === 'net' || what === 'form' ? ' aria-live="polite"' : ''}>${SLOT[what](id)}</div>`;
  /** The weather in a result: what the wind does, the airports on the route, the source. '' while there is no forecast on. */
  function resultHtml() {
    if (!live()) return '';
    return `<section class="wx-sec" aria-label="Weather">${slot('sum', '', 'wx-sum')}<div class="cap">Weather at the airports</div>${slot('air', '', 'wx-air')}${slot('src', '', 'hint')}</section>`;
  }
  const formHtml = () => (live() ? slot('form', '', 'wx-form') : '');
  const netHtml = () => (live() ? slot('net', '', 'wx-net') : '');
  function popupHtml(id) { if (!live()) return ''; if (!frozen()) { extra.clear(); extra.add(id); setTimeout(askAir, 0); } return slot('pop', id, 'wx-pop num'); }
  /** The line under the route table. */
  const legHint = p => { const f = field(); return !f ? '' : `Wind forecast for ${esc(when(f.valid, frozen()))} at ${altFt(p).toLocaleString('en')} ft above the ground; each aircraft holds its cruise airspeed.`; };
  /** A figure per year, or that these figures are one day's: a windy Tuesday is not a year. */
  const perYear = text => (live() && W().dayOnly(CNSDemand.loadFolder()) ? 'this day\'s weather' : text);

  /** Bring every place that shows the weather up to date, without rendering the rail again. */
  function refresh() {
    const box = document.createElement('div'); let popup = false;
    $$('[data-wx]').forEach(el => { box.innerHTML = SLOT[el.dataset.wx](el.dataset.id); if (box.innerHTML === el.innerHTML) return; el.replaceChildren(...box.childNodes); popup = popup || el.dataset.wx === 'pop'; });
    if (popup && UI.map && UI.map.map) UI.map.map.updatePopup();
  }
  function show() { refresh(); if (UI.wind) UI.wind.sync(); }

  // ---- choosing --------------------------------------------------------------------------------------------------------------------------------
  const OFF = { mode: undefined, key: undefined, hour: undefined, now: undefined, frozen: undefined, altFt: undefined };
  let last = { now: true };   // the hour and height chosen before, for when Forecast is switched on again
  /** Off, By hand or Forecast. */
  function setMode(m) {
    const w = wind(); if (live() && !w.frozen) last = { now: w.now, hour: w.hour, altFt: w.altFt, key: w.key };
    if (m === 'live') { if (live()) return; save(Object.assign({}, OFF, last, { enabled: true, mode: 'live', key: W().get(last.key) ? last.key : undefined })); check(); }
    else save(Object.assign({}, OFF, { enabled: m === 'hand' }));
  }
  /** 'now' or an hour (ISO). The figures keep the old hour until the new one is here. */
  function setHour(h) { save({ now: h === 'now' || undefined, hour: h === 'now' ? undefined : h, frozen: undefined }); check(); show(); }
  const setAlt = v => save({ altFt: v > 0 ? Math.max(100, Math.min(40000, Math.round(v))) : undefined });
  /** The hours of a day (0 = today) the forecast goes to: [{ value, label }]; today starts with now. */
  function hours(day) {
    const t0 = Date.parse(nowHour()), out = day ? [] : [{ value: 'now', label: `Now (${clock(t0)})` }];
    for (let t = t0 + (day ? 0 : HOUR); t <= t0 + 72 * HOUR; t += HOUR) if (dayOf(t) === day) out.push({ value: isoHour(t), label: clock(t) });
    return out;
  }

  // ---- links -------------------------------------------------------------------------------------------------------------------------------------
  /** The state of a share link with the weather in it: `net` = the network's flights, else the route on screen. */
  function intoLink(state, net) {
    if (!live()) return state;
    const trips = net ? CNSDemand.loadFolder() : [], planes = net ? [...new Set(trips.map(t => t.planeId))].map(id => (window.PLANES_BY_ID || {})[id]).filter(Boolean) : [UI.plane()], saved = {};
    if (!net) routeIds().slice(0, 14).forEach(id => { const x = airOf(id); if (x.a !== undefined) saved[id] = x.a; });
    return W().intoLink(state, { points: net ? netPoints() : planPoints(), alts: planes.map(p => ST().cruiseAltM(p)), air: saved });
  }
  /** Wait for a forecast on its way, so a link does not go out in still air. */
  async function settled() { for (let n = 0; n < 60 && live() && (busy || airBusy); n++) await new Promise(r => setTimeout(r, 250)); }

  document.addEventListener('click', e => {
    const t = e.target.closest('[data-act=wxAgain],[data-act=wxNow],[data-act=wxWinter]'); if (!t) return;
    if (t.dataset.act === 'wxAgain') check(true);
    if (t.dataset.act === 'wxNow') setHour('now');
    if (t.dataset.act === 'wxWinter') { ST().save({ winter: { enabled: true } }); UI.toast('Winter is on: slower charging, less battery', { label: 'Undo', run: () => ST().save({ winter: { enabled: false } }) }); }
  });
  document.addEventListener('change', e => { if (e.target.id === 'fReachGraph') poke(); });
  /** Called once by boot(): ask for what a saved forecast needs, and keep "now" being now. */
  function start() {
    check();
    setInterval(() => { if (document.hidden || !live() || frozen()) return; const h = nowHour(), f = field(), w = wind();
      if (w.now && f && !rightHour(f, w) && told !== h) { told = h; UI.toast(`Updating the weather to ${clock(Date.parse(h))}`); }
      check(); if (status().kind === 'old') show(); }, MIN);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poke(); });
  }
  UI.weather = { start, poke, check, refresh, status, statusHtml, sourceText, resultHtml, formHtml, netHtml, popupHtml, legHint, perYear, effect, line, wxText, vfrWarning, altFt, when, hours, dayOf, date, live, frozen, field, setMode, setHour, setAlt, intoLink, settled };
})();
