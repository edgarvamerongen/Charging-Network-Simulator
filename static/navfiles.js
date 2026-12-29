/* CNSNavFiles — route and charger files for flight planning apps (pure, no DOM).

   What each app takes, read 29 Dec 2026:
   - SkyDemon opens a route from GPX (Route > Open on a PC; share the file to the app on a tablet or phone) and
     imports user waypoints from GPX. SkyDemon User Guide, "Transferring Routes" and "Importing/Exporting User
     Waypoints": https://skydemon.aero/help/manual.pdf
   - ForeFlight imports FPL routes: https://support.foreflight.com/hc/en-us/articles/360001154607 (its support site
     refuses automated reading, so this one is known from the search extract only) and, since 18.4, GPX files with an
     <rte>: https://foreflight.com/enhancements/gpx-route-support
     Its user waypoints come from a KML with points only; a name is one word in capitals, at least 3 characters with
     a letter in it, and the first 30 to 40 characters of the description show: https://foreflight.com/support/user-waypoints
   - GPX 1.1 schema (element order, longitude from -180 up to, not including, 180): https://www.topografix.com/GPX/1/1/gpx.xsd
   - Garmin FPL v1 schema (identifiers A-Z 0-9 up to 12, comment and route name A-Z 0-9 space / up to 25, a unique
     waypoint table every route point refers to, 300 route points): https://www8.garmin.com/xmlschemas/FlightPlanv1.xsd
   - KML 2.2 schema (longitude first): https://schemas.opengis.net/kml/2.2.0/ogckml22.xsd */
window.CNSNavFiles = (function () {
  const APP = 'NRG2FLY Charging Network Simulator';
  const NOTE = 'Planning aid from the Charging Network Simulator. Not for navigation: check airspace, weather, NOTAMs and charger availability yourself.';
  const FPL_MAX_POINTS = 300;

  // ---- text and numbers ----
  /** Text for an XML element or attribute: one line, without the characters XML 1.0 forbids. */
  const xml = s => String(s == null ? '' : s)
    .replace(/\p{Cs}/gu, '\uFFFD')   // half a surrogate pair is not UTF-8
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const el = (name, text) => `<${name}>${xml(text)}</${name}>`;
  const dec = v => { const s = v.toFixed(6); return s === '-0.000000' ? '0.000000' : s; };
  /** A longitude inside -180 to 180, also when the map was scrolled past the 180th meridian. */
  const wrapLon = v => { const s = dec(((v + 180) % 360 + 360) % 360 - 180); return s === '180.000000' ? '-180.000000' : s; };
  // Letters that do not split into a base letter and an accent.
  const PLAIN = { 'Ø': 'O', 'Æ': 'AE', 'Œ': 'OE', 'Ł': 'L', 'Đ': 'D', 'Ð': 'D', 'Þ': 'TH' };
  /** Capitals and digits only (plus what `keep` allows), as the FPL fields and ForeFlight's waypoint names want them. */
  const caps = (s, keep) => String(s == null ? '' : s).toUpperCase().replace(/[ØÆŒŁĐÐÞ]/g, c => PLAIN[c]).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(keep ? /[^A-Z0-9 /]+/g : /[^A-Z0-9]+/g, keep ? ' ' : '').replace(/\s+/g, ' ').trim();
  const line = s => caps(s, true).slice(0, 25).trim();
  /** '2027-01-02T03:04:05Z' from any ISO time, '' without one. */
  const utc = t => { const d = t ? new Date(t) : null; return d && isFinite(d) ? d.toISOString().replace(/\.\d+Z$/, 'Z') : ''; };
  // An ICAO or national code of three or four characters is an airport the other app can look up. OurAirports makes up
  // codes like AT-0009 for fields without one; those travel as a point with their own name.
  const isCode = id => /^[A-Z0-9]{3,4}$/.test(id);

  // ---- the route ----
  /** The points as flown, from the plan's chain of airport records (a turning point has type 'waypoint').
      `back` flies the chain home again (a return trip), `via` names the far point of a route that ends where it
      began, `created` is the time to put in the file, `charger` says what is at an airport (see STOP). */
  function route(chain, opts) {
    opts = opts || {};
    const pts = (chain || []).map(a => { const lat = +(a.latitude_deg ?? a.lat), lon = +(a.longitude_deg ?? a.lon), ident = String(a.ident || '');
      if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90) throw new Error(`${ident || 'A point'} has no position.`);
      return { ident, name: a.name || ident, lat: dec(lat), lon: wrapLon(lon), turn: a.type === 'waypoint', charger: opts.charger ? opts.charger(ident) : '' }; });
    const flown = opts.back ? pts.concat(pts.slice(0, -1).reverse()) : pts, points = [];
    flown.forEach(p => { const q = points[points.length - 1];   // no app takes the same point twice in a row; the airport stays
      if (!q || q.lat !== p.lat || q.lon !== p.lon) points.push(p); else if (q.turn && !p.turn) points[points.length - 1] = p; });
    return { points, via: opts.via || (opts.back && pts.length > 1 ? pts[pts.length - 1].ident : ''), created: utc(opts.created) };
  }
  const need = r => { if (!r || !r.points || r.points.length < 2) throw new Error('A route needs two different points.'); return r.points; };
  /** The airports that name a route: its ends, with the far point between them when it comes home. */
  function ends(r) {
    const p = r.points, a = p[0], b = p[p.length - 1]; if (!a) return [];
    if (p.length < 2 || a.ident !== b.ident) return [a.ident, b.ident];
    const mid = p.slice(1, -1).filter(x => !x.turn), via = r.via || (mid.length === 1 ? mid[0].ident : '');
    return via && via !== a.ident ? [a.ident, via, b.ident] : [a.ident, b.ident];
  }
  /** File name without its extension: EHLE-EDDF, a return EHLE-EDDF-EHLE. */
  const stem = r => ends(r).map(s => s.replace(/[^A-Za-z0-9-]/g, '')).filter(Boolean).join('-') || 'route';
  // A stop is what the plan assumes, not a promise: the file says what is known about a charger there.
  const STOP = { listed: 'NRG2FLY charger listed', construction: 'charger under construction' }, chargerAt = p => STOP[p.charger] || 'no charger known here';
  const landings = r => r.points.slice(1, -1).filter(p => !p.turn);
  function about(r) {
    const stops = [...new Set(landings(r).map(p => `${p.ident} (${chargerAt(p)})`))];
    return (stops.length ? `Planned charging stop${stops.length > 1 ? 's' : ''}: ${stops.join(', ')}. ` : '') + NOTE;
  }

  const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const gpxDoc = (name, desc, created, body) => `${HEAD}<gpx version="1.1" creator="${xml(APP)}" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
<metadata>${el('name', name)}${el('desc', desc)}${created ? el('time', created) : ''}</metadata>
${body}
</gpx>
`;
  const gpxPoint = (tag, p, name, desc, type) => `<${tag} lat="${p.lat}" lon="${p.lon}">${el('name', name)}${el('desc', desc)}${el('type', type)}</${tag}>`;

  /** GPX 1.1 with one <rte>: airports by their code, turning points by the name on the map. */
  function gpx(r) {
    const pts = need(r), last = pts.length - 1;
    return gpxDoc(stem(r), about(r), r.created, `<rte>${el('name', stem(r))}${el('desc', about(r))}
${pts.map((p, i) => gpxPoint('rtept', p, p.turn || isCode(p.ident) ? p.ident : p.name, p.turn ? 'Turning point' : p.name + (i > 0 && i < last ? ', planned charging stop, ' + chargerAt(p) : ''), p.turn ? 'Turning point' : 'Airport')).join('\n')}
</rte>`);
  }

  /** Garmin flight plan v1: every place once in the waypoint table, then the route by reference. */
  function fpl(r) {
    const pts = need(r); if (pts.length > FPL_MAX_POINTS) throw new Error(`A Garmin flight plan holds up to ${FPL_MAX_POINTS} points; this route has ${pts.length}. Export it as GPX.`);
    const table = [], byPlace = {}, taken = new Set();
    const refs = pts.map(p => { const place = [p.ident, p.lat, p.lon].join('|'); if (byPlace[place]) return byPlace[place];
      const base = caps(p.ident).slice(0, 12) || 'POINT'; let id = base; for (let n = 2; taken.has(id); n++) id = base.slice(0, 12 - String(n).length) + n;
      taken.add(id);
      const w = { id, type: !p.turn && isCode(p.ident) ? 'AIRPORT' : 'USER WAYPOINT', lat: p.lat, lon: p.lon, comment: line(p.turn ? 'Turning point' : p.name) };
      table.push(w); return (byPlace[place] = w); });
    // The schema leaves the country code empty for user waypoints and does not say which code list airports use; an
    // ICAO code is unique without it.
    return `${HEAD}<flight-plan xmlns="http://www8.garmin.com/xmlschemas/FlightPlan/v1">
${el('file-description', about(r))}
<author>${el('author-name', APP)}</author>
${r.created ? el('created', r.created) + '\n' : ''}<waypoint-table>
${table.map(w => `<waypoint>${el('identifier', w.id)}${el('type', w.type)}<country-code></country-code>${el('lat', w.lat)}${el('lon', w.lon)}${el('comment', w.comment)}</waypoint>`).join('\n')}
</waypoint-table>
<route>
${el('route-name', line(ends(r).map(s => caps(s)).join('/')))}
${el('route-description', about(r))}
<flight-plan-index>1</flight-plan-index>
${refs.map(w => `<route-point>${el('waypoint-identifier', w.id)}${el('waypoint-type', w.type)}<waypoint-country-code></waypoint-country-code></route-point>`).join('\n')}
</route>
</flight-plan>
`;
  }

  // ---- the charging airports ----
  /** The plugs without those the catalog knows to serve something else (airport vehicles, cars): a pilot reads every
      plug in the file as one for the aircraft. */
  function forAircraft(x) {
    const other = new Set(); ((x.live || {}).locations || []).forEach(l => Object.values(l.chargers || {}).forEach(c => { if (c.label && (c.use || l.use) !== 'aircraft') other.add(c.label); }));
    return (x.plugs || []).filter(p => !other.has(p.label));
  }
  /** The NRG2FLY sites that are on the map, from /api/airport-chargers and the airport index, by code. */
  function sites(assets, byIdent) {
    return Object.values(assets || {}).map(x => { const a = x && (byIdent || {})[x.icao]; if (!a) return null;
      return { ident: x.icao, name: x.name || a.name, lat: dec(+(a.latitude_deg ?? a.lat)), lon: wrapLon(+(a.longitude_deg ?? a.lon)), construction: x.status === 'construction', plugs: forAircraft(x) }; })
      .filter(Boolean).sort((a, b) => (a.ident < b.ident ? -1 : 1));
  }
  /** What a pilot needs first: plugs by connector and power, then the place. No live status: a file cannot be live. */
  function plugText(s) {
    const n = new Map(); s.plugs.forEach(p => { const k = `${p.connector} ${p.power_kw} kW`; n.set(k, (n.get(k) || 0) + 1); });
    const plugs = [...n].map(([k, c]) => `${c} x ${k}`).join(', ');
    return `${s.construction ? 'Under construction' + (plugs ? ': ' : '. ') : ''}${plugs || 'Plugs not listed'}. ${s.name}. Check availability before you fly.`;
  }
  const listed = (list, opts) => { if (!list || !list.length) throw new Error('No charging airports to export.'); const day = utc((opts || {}).created).slice(0, 10); return `NRG2FLY charging airports${day ? ' as listed on ' + day : ''}. ${NOTE}`; };

  function chargersGpx(list, opts) {
    return gpxDoc('NRG2FLY charging airports', listed(list, opts), utc((opts || {}).created), list.map(s => gpxPoint('wpt', s, 'NRG2FLY ' + s.ident, plugText(s), 'Charging airport')).join('\n'));
  }
  /** Points only, with names ForeFlight takes, so it offers to import them as user waypoints. */
  function chargersKml(list, opts) {
    return `${HEAD}<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
${el('name', 'NRG2FLY charging airports')}
${el('description', listed(list, opts))}
${list.map(s => `<Placemark>${el('name', 'NRG2FLY_' + caps(s.ident))}${el('description', plugText(s))}<Point>${el('coordinates', s.lon + ',' + s.lat)}</Point></Placemark>`).join('\n')}
</Document></kml>
`;
  }

  return { route, ends, stem, gpx, fpl, sites, chargersGpx, chargersKml };
})();
