/* CNS v2 — ui/windows.js: time windows on the airport card, each with its own maximum power, price or both.
   Stored as cfg[ident].windows (tariff.js); a row is saved when it reads as a window that fits beside the others,
   else what was typed stays in the row (S.winDraft) with the reason under it. Edits are saved at once but drawn a
   moment later: the ledger is rebuilt on every render, and that must not take the field or button away that the
   Tab key or the mouse is on its way to. */
(function () {
  const UI = window.CNSUI, S = UI.S, esc = UI.esc;
  const D = () => window.CNSDemand, SC = () => window.CNSScheduler, T = window.CNSTariff;
  S.winDraft = {};   // { ident: { i: { from, to, kw, eur, err, was } } }: typed but not (yet) valid
  const FIELDS = ['from', 'to', 'kw', 'eur'];

  const listOf = ap => { const w = ((D().loadCfg() || {})[ap] || {}).windows; return (Array.isArray(w) ? w : []).map(T.read).filter(Boolean).slice(0, T.MAX); };
  const save = (ap, list) => { const c = D().loadCfg(); c[ap] = Object.assign({}, c[ap] || {}, { windows: list.length ? list : undefined }); D().saveCfg(c); UI.folderChanged(); };
  const others = (list, i) => list.filter((_, k) => k !== i);
  const text = w => ({ from: T.clock(w.from), to: T.clock(w.to % T.DAY), kw: w.kw == null ? '' : String(w.kw), eur: w.eur == null ? '' : T.euro(w.eur) });
  /** The draft of row i, unless the window under it was replaced since (undo, a share link, another network). */
  const draftOf = (ap, list, i) => { const d = (S.winDraft[ap] || {})[i]; return d && d.was === JSON.stringify(list[i]) ? d : null; };

  // ---- what the windows do now ----
  /** Do this airport's time windows make charging longer today? */
  const slows = ap => { if (!SC().smartAt) return false; const sm = SC().smartAt(ap); return sm.windowMin >= 0.5 || (sm.unfinished > 0 && listOf(ap).some(w => w.kw != null)); };
  function noteHtml(a, list) {
    const cap = list.filter(w => w.kw != null), priced = list.some(w => w.eur != null), out = [];
    if (cap.length) {
      const sm = SC().smartAt(a.ident), one = cap.length === 1 && !priced ? `${T.label(cap[0])} ${cap[0].kw ? 'at most ' + UI.fmt.kw(cap[0].kw) : 'no power'}: ` : '';
      out.push(!sm.enabled ? '<span class="off">Smart charging is off: power limits not applied</span>'
        : sm.unfinished ? `<span class="off">${sm.unfinished} charge${sm.unfinished === 1 ? '' : 's'} cannot finish: allow more power</span>`
        : sm.windowMin >= 0.5 ? `${one}charging takes ${UI.fmt.min(sm.windowMin)} longer`
        : `${one}no charge is slowed`);
    }
    if (priced) out.push(`average price €${UI.network.priceOf(a).toFixed(2)}`);
    return out.length ? `<div class="glim-note num">${out.join(' · ')}</div>` : '';
  }

  // ---- the block on the airport card, right under the grid limit ----
  function paneHtml(a) {
    const ap = esc(a.ident), list = listOf(a.ident);
    const field = (i, k, v, name) => k === 'from' || k === 'to' ? `<input type="time" value="${esc(v)}" data-win="${k}" data-ap="${ap}" data-i="${i}" aria-label="${name}">`
      : `<span class="glim">${k === 'eur' ? '<small class="pre">€</small>' : ''}<input type="text" inputmode="decimal" autocomplete="off" placeholder="as usual" value="${esc(v)}" data-win="${k}" data-ap="${ap}" data-i="${i}" aria-label="${name}"><small>${k === 'kw' ? 'kW' : '/kWh'}</small></span>`;
    const row = i => { const d = draftOf(a.ident, list, i), clash = d ? null : T.overlap(list[i], others(list, i)), v = d || text(list[i]);
      const err = d ? d.err : clash ? `Overlaps ${T.label(clash)}. Change or remove one of the two.` : '';
      const id = `winErr-${ap}-${i}`;
      return `<div class="win${err ? ' bad' : ''}" role="group" data-was="${esc(JSON.stringify(list[i]))}" aria-label="Time window ${esc(v.from)} to ${esc(v.to)}"${err ? ` aria-describedby="${id}"` : ''}>${field(i, 'from', v.from, 'Start')}<span class="mu">to</span>${field(i, 'to', v.to, 'End')}${field(i, 'kw', v.kw, 'Maximum power in kW, empty is as usual')}${field(i, 'eur', v.eur, 'Price in euros per kWh, empty is as usual')}<button class="rm" data-act="winRm" data-ap="${ap}" data-i="${i}" title="Remove" aria-label="Remove time window ${esc(v.from)} to ${esc(v.to)}"><svg class="ic"><use href="#i-x"/></svg></button></div>${err ? `<div class="err" role="alert" id="${id}">${esc(err)}</div>` : ''}`; };
    return `<div class="lbl wins-h"><span class="cap">Time windows</span><button class="lnk" data-act="winAdd" data-ap="${ap}">+ Add window</button></div>${list.length
      ? `<div class="wins">${list.map((w, i) => i).sort((x, y) => list[x].from - list[y].from).map(row).join('')}</div>${noteHtml(a, list)}` : ''}`;
  }

  // ---- on the demand timeline of an isolated airport (ui/timeline.js loadRow) ----
  /** The windows on the load row: null without any, else whether a price needs room above the curve, the highest limit
      to fit under the axis and a draw function.
      The limit runs as a step line (nothing where no limit can bind: none, or at least the installed power `inst`);
      a window with its own price is a quiet band with the price on it. Labels only where they fit. */
  function onChart(ident, inst, enabled) {
    const cfg = (D().loadCfg() || {})[ident] || {}, ws = T.clean(cfg.windows); if (!ws.length) return null;
    const steps = !enabled ? [] : T.limitSteps(cfg).map(s => ({ from: s.from, to: s.to, w: s.w && s.w.kw != null ? s.w : null, kw: s.kw != null && (!inst || s.kw < inst) ? s.kw : null }));
    return { priced: ws.some(w => w.eur != null), most: Math.max(0, ...steps.map(s => s.kw || 0)), draw: g => drawOn(g, ws, steps) };
  }
  /** `g` = { h0, h1, top, H, px }: the drawn minutes, the axis top in kW, the height, the pixels per minute. */
  function drawOn({ h0, h1, top, H, px }, ws, steps) {
    const span = h1 - h0, X = m => Math.max(0, Math.min(span, m - h0)), Y = kw => kw / top * (H - 1), pct = v => (v / span * 100).toFixed(2) + '%';
    const seen = steps.filter(s => s.kw != null && s.to > h0 && s.from < h1).reduce((out, s) => { const l = out[out.length - 1];   // equal neighbours read as one step
      if (l && l.to === s.from && l.kw === s.kw && l.w === s.w) l.to = s.to; else out.push(Object.assign({}, s)); return out; }, []);
    const y = s => (H - Y(s.kw)).toFixed(2), d = seen.map((s, i) => { const l = seen[i - 1], n = seen[i + 1], joined = l && l.to === s.from;
      return `${joined ? '' : s.from > h0 ? `M${X(s.from)} 0` : `M0 ${y(s)}`}L${X(s.from)} ${y(s)}L${X(s.to)} ${y(s)}${n && n.from === s.to || s.to >= h1 ? '' : `L${X(s.to)} 0`}`; }).join('');
    const label = (s, t, cls) => { const b = Y(s.kw); return `<span class="wl${cls}" style="left:${pct(X(s.from))};width:${pct(X(s.to) - X(s.from))};bottom:${(b > H - 14 ? b - 12 : b + 1).toFixed(1)}px"><b>${t}</b></span>`; };
    const room = (s, chars) => (X(s.to) - X(s.from)) * px >= chars * 5.8 + 8;
    const caps = seen.filter(s => s.w && room(s, UI.fmt.kw(s.kw).length)).map(s => label(s, UI.fmt.kw(s.kw), ''));
    const day = seen.filter(s => !s.w).map(s => ({ s, t: 'grid limit ' + UI.fmt.kw(s.kw) })).filter(q => room(q.s, q.t.length)).pop(); if (day) caps.push(label(day.s, day.t, ' day'));
    const bands = ws.flatMap(w => (w.from < w.to ? [[w.from, w.to]] : [[w.from, T.DAY], [0, w.to]]).filter(([a, b]) => b > h0 && a < h1).map(([a, b]) => {
      const p = w.eur != null ? '€' + T.euro(w.eur) : '', tip = `${T.label(w)}${w.kw != null ? ` · ${w.kw ? 'at most ' + UI.fmt.kw(w.kw) : 'no power'}` : ''}${p ? ` · ${p} per kWh` : ''}`;
      return `<i class="wb${p ? ' own' : ''}" style="left:${pct(X(a))};width:${pct(X(b) - X(a))}" title="${esc(tip)}">${p && room({ from: a, to: b }, p.length) ? `<b>${p}</b>` : ''}</i>`; }));
    return { svg: d ? `<path class="lim" d="${d}"/>` : '', html: bands.join('') + caps.join('') };
  }

  // ---- edits ----
  const typedIn = x => x.value !== (x.dataset.done ?? x.defaultValue);   // against what was last taken from it, or drawn in it
  /** Is someone busy in this field? Also the grid limit and the numbers per day. A time field counts from its first key on:
      drawn again it would jump from the minutes back to the hours. */
  const typing = x => !!x && (!!x.dataset.keys || (!!x.dataset.win || x.matches('#railBody input[type=number]')) && typedIn(x));
  function commit(el) {
    const ap = el.dataset.ap, i = +el.dataset.i, list = listOf(ap), box = el.closest('.win'), was = JSON.stringify(list[i]);
    if (!box || box.dataset.was !== was) return;   // a field of a ledger that has been redrawn since, with other windows
    const f = FIELDS.map(k => box.querySelector(`[data-win=${k}]`));
    if (!f.some(typedIn)) { if (due) draw(); return; }
    const typed = {}; FIELDS.forEach((k, n) => { typed[k] = f[n].dataset.done = f[n].value; });
    const r = T.parse(typed, others(list, i)), drafts = S.winDraft[ap] = S.winDraft[ap] || {};
    if (r.err) drafts[i] = Object.assign(typed, { err: r.err, was });
    else { delete drafts[i]; list[i] = r.w; box.dataset.was = JSON.stringify(r.w); save(ap, list); }
    draw();
  }
  function add(ap) {
    const list = listOf(ap), w = T.suggest(list);
    if (!w) { UI.toast(list.length >= T.MAX ? `An airport takes at most ${T.MAX} time windows` : 'The whole day has windows already. Shorten one first.'); return; }
    list.push(w); save(ap, list); UI.render();
    const f = document.querySelector(`[data-win=from][data-ap="${CSS.escape(ap)}"][data-i="${list.length - 1}"]`); if (f) f.focus();
  }
  function remove(ap, i) {
    const list = listOf(ap), gone = list[i], prev = list.slice(); if (!gone) return;
    list.splice(i, 1); delete S.winDraft[ap]; save(ap, list); UI.render();
    UI.toast(`Time window ${T.label(gone)} removed`, { label: 'Undo', run: () => { save(ap, prev); UI.render(); } });
  }

  // ---- drawing after an edit, without losing the keyboard's or the mouse's place ----
  let pressed = false, due = false;
  const released = () => { pressed = false; if (due) setTimeout(flush); };
  function draw() { due = true; setTimeout(flush); }
  function flush() {
    const f = document.activeElement;
    if (!due || pressed || typing(f)) return;   // someone is typing in a field: leaving it draws
    due = false;
    const by = (el, ks) => ks.filter(k => el.dataset[k] != null).map(k => `[data-${k}="${CSS.escape(el.dataset[k])}"]`).join('');
    const own = f ? by(f, ['win', 'act', 'ap', 'i', 'id']) : '', up = f && !own && f.parentElement ? by(f.parentElement, ['acc', 'ap', 'seg']) : '';   // the head of a section or an airport, a button in a row of choices
    const at = up ? `${up}>button${by(f, ['v'])}` : own, y = at ? f.getBoundingClientRect().top : 0;
    UI.render();
    const to = at && !f.isConnected && document.querySelector('#rail ' + at); if (!to) return;   // the body or the buttons under it
    to.focus({ preventScroll: true }); if (to.type === 'text' || to.type === 'number') to.select();
    document.querySelector('#railBody').scrollTop += to.getBoundingClientRect().top - y;   // what grew or shrank above it leaves it where it was
  }
  document.addEventListener('pointerdown', () => { pressed = true; }, true);
  ['pointerup', 'pointercancel'].forEach(n => document.addEventListener(n, released, true));
  document.addEventListener('pointermove', e => { if (pressed && !e.buttons) released(); }, true);   // let go outside the window or in a select's own list

  document.addEventListener('focusout', () => { if (due) setTimeout(flush); });   // left without a change: the redraw that waited for it

  // A time field reports every digit as a change, so it counts when it is left (or on Enter); the numbers on change.
  document.addEventListener('focusout', e => { if (e.target.dataset && e.target.dataset.win && e.target.type === 'time') commit(e.target); });
  document.addEventListener('change', e => { if (e.target.dataset && e.target.dataset.win && e.target.type !== 'time') commit(e.target); });
  document.addEventListener('keydown', e => { const t = e.target; if (!t.dataset || !t.dataset.win || t.type !== 'time') return; if (e.key === 'Enter') { delete t.dataset.keys; commit(t); } else t.dataset.keys = '1'; });
  document.addEventListener('click', e => { const t = e.target.closest('[data-act=winAdd],[data-act=winRm]'); if (!t) return; if (t.dataset.act === 'winAdd') add(t.dataset.ap); else remove(t.dataset.ap, +t.dataset.i); });

  UI.windows = { paneHtml, slows, onChart, redraw: draw };   // redraw: for every edit or answer that is drawn while someone may be typing
})();
