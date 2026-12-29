/* CNS v2 — ui/navexport.js: Export › Flight planning apps. The route as planned (automatic stops included) as GPX or
   FPL, and the NRG2FLY charging airports as GPX or KML. The files themselves are written by CNSNavFiles. */
(function () {
  const UI = window.CNSUI, S = UI.S, $ = UI.$, N = window.CNSNavFiles;
  const now = () => new Date().toISOString();

  const sites = () => N.sites(UI.assets(), UI.byId());
  /** What is known about a charger for aircraft at an airport: 'listed', 'construction' or ''. */
  const charger = id => { const s = sites().find(x => x.ident === id); return !s ? '' : s.construction ? 'construction' : s.plugs.length ? 'listed' : ''; };
  /** { route } as it is flown, or { why }: what has to change in Plan before there is a route to export. */
  function planned() {
    if (S.trip === 'training') return { why: 'Training circuits have no route to export.' };
    const need = UI.plan.missingReason(); if (need) return { why: `${need} first.` };
    // Too long for the aircraft as planned: the planner says why on the form; that route does not belong in a cockpit.
    const custom = S.trip === 'waypoints', prof = custom ? UI.waypoints.profile() : null;
    if (custom ? prof && prof.legs.some(l => l.overRange) : S.planned.error) return { why: 'This aircraft cannot fly the route yet. Fix it in Plan first.' };
    const route = N.route(UI.chain(), { back: S.trip === 'retour', via: S.trip === 'circular' ? S.dest.ident : '', created: now(), charger });
    return route.points.length < 2 ? { why: 'Departure and destination are the same airport.' } : { route };
  }
  const chargers = write => { const l = sites(); if (!l.length) throw new Error('The charging airports did not load. Reload the page.'); return write(l, { created: now() }); };

  // The .fpl goes out as plain bytes: a browser that knows the type as XML would add .xml to the name.
  const KINDS = {
    gpx: { label: 'Export route for SkyDemon (GPX)', type: 'application/gpx+xml', file: r => N.stem(r) + '.gpx', write: N.gpx, route: true },
    fpl: { label: 'Export route for ForeFlight or Garmin (FPL)', type: 'application/octet-stream', file: r => N.stem(r) + '.fpl', write: N.fpl, route: true },
    'chargers-gpx': { label: 'Export charging airports (GPX)', type: 'application/gpx+xml', file: () => 'nrg2fly-chargers.gpx', write: () => chargers(N.chargersGpx) },
    'chargers-kml': { label: 'Export charging airports (KML)', type: 'application/vnd.google-earth.kml+xml', file: () => 'nrg2fly-chargers.kml', write: () => chargers(N.chargersKml) }
  };
  /** Write and download one of the files; false when `kind` is not one of ours (the PDF and the workbook). */
  function run(kind) {
    const k = KINDS[kind]; if (!k) return false;
    try {
      const p = k.route ? planned() : {}; if (p.why) { UI.toast(p.why); return true; }
      const text = k.write(p.route), file = k.file(p.route);
      CNSUnits.downloadBlob(new Blob([text], { type: k.type }), file); UI.toast(`${file} downloaded. Not for navigation.`);
    } catch (e) { UI.toast(e.message); }
    return true;
  }

  /** The route the two route items would write; a long one by its ends and its far point, so it stays one line. */
  const routeLine = r => (r.points.length > 5 ? `${N.ends(r).join(' → ')} · ${r.points.length} points` : r.points.map(p => p.ident).join(' → '));
  /** Bring the menu up to date when it opens: which route goes out, or why there is none. */
  function sync() {
    let p; try { p = planned(); } catch (e) { p = { why: e.message }; }
    $('#navRoute').textContent = p.why || `From Plan: ${routeLine(p.route)}`;
    ['gpx', 'fpl'].forEach(k => { $(`#expDd [data-exp=${k}]`).disabled = !p.route; });
  }
  if (typeof document !== 'undefined') document.addEventListener('click', e => { if (e.target.closest('#expBtn')) sync(); });

  UI.navexport = { planned, routeLine, run, actions: () => Object.keys(KINDS).map(k => [KINDS[k].label, () => run(k)]) };
})();
