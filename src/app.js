// ===== util.js =====
// Shared helpers for all adapters/modules. Plain browser JS (no modules); also loaded by the Node test harness.
// Everything hangs off the global AUF namespace.
var AUF = (typeof globalThis !== 'undefined' ? globalThis : window).AUF || {};
(typeof globalThis !== 'undefined' ? globalThis : window).AUF = AUF;
AUF.adapters = AUF.adapters || [];   // state incident adapters register here
AUF.modules = AUF.modules || {};     // enrichment / layer modules register here by name

AUF.util = (function () {
  const TZ = { NSW: 'Australia/Sydney', ACT: 'Australia/Sydney', VIC: 'Australia/Melbourne', TAS: 'Australia/Hobart',
               QLD: 'Australia/Brisbane', SA: 'Australia/Adelaide', NT: 'Australia/Darwin', WA: 'Australia/Perth' };

  async function fetchRaw(url, opts) {
    opts = opts || {};
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), opts.timeout || 25000) : null;
    try {
      const res = await fetch(url, { method: opts.method || 'GET', body: opts.body, headers: opts.headers, signal: ctrl && ctrl.signal, cache: opts.cache || 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      return res;
    } finally { if (t) clearTimeout(t); }
  }
  async function fetchJSON(url, opts) { return (await fetchRaw(url, opts)).json(); }
  async function fetchText(url, opts) { return (await fetchRaw(url, opts)).text(); }
  async function fetchXML(url, opts) { return parseXML(await fetchText(url, opts)); }

  function parseXML(text) {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    return doc;
  }
  // Namespace-agnostic element helpers for CAP / RSS / Atom.
  function els(node, localName) {
    if (!node) return [];
    const list = node.getElementsByTagNameNS ? node.getElementsByTagNameNS('*', localName) : node.getElementsByTagName(localName);
    let arr = Array.from(list);
    if (!arr.length && node.getElementsByTagName) {
      // Fallback for parsers without full namespace support: match "prefix:localName" or bare localName.
      const suffix = ':' + localName;
      const walk = (n) => { for (const c of Array.from(n.children || n.childNodes || [])) { if (c.nodeType !== 1) continue; const t = c.tagName || ''; if (t === localName || t.endsWith(suffix)) arr.push(c); walk(c); } };
      walk(node);
    }
    return arr;
  }
  function el(node, localName) { return els(node, localName)[0] || null; }
  function txt(node, localName) { const e = localName ? el(node, localName) : node; return e ? (e.textContent || '').trim() : ''; }

  // Strip HTML to plain text, preserving line breaks for <br>, </p>, </li>, </div>.
  function stripHtml(html) {
    if (html == null) return '';
    return String(html)
      .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|li|div|h\d|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Parse "14 ha", "1,234.5 ha", "0.01 ha", "12 hectares", 14 -> number of hectares (or null).
  function parseHa(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    const m = String(v).replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)/);
    if (!m) return null;
    const n = parseFloat(m[1]);
    return isFinite(n) ? n : null;
  }

  // Convert a Date / epoch ms / parseable string to ISO-8601 UTC, or null.
  function toISO(v) {
    if (v == null || v === '') return null;
    const d = v instanceof Date ? v : (typeof v === 'number' ? new Date(v) : new Date(v));
    return isNaN(d.getTime()) ? null : d.toISOString();
  }

  // Interpret a wall-clock local time (no offset) in an IANA zone and return ISO UTC.
  // e.g. localToISO('2026-10-05T14:30:00', 'Australia/Adelaide')
  function localToISO(localStr, tz) {
    if (!localStr) return null;
    const m = String(localStr).match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return toISO(localStr);
    const asUTC = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    // find offset of tz at that instant (iterate twice for DST edges)
    let guess = asUTC;
    for (let i = 0; i < 2; i++) guess = asUTC - tzOffsetMs(guess, tz);
    return new Date(guess).toISOString();
  }
  function tzOffsetMs(utcMs, tz) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const p = {}; f.formatToParts(new Date(utcMs)).forEach(x => p[x.type] = x.value);
    const asIfUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return asIfUTC - utcMs;
  }

  // Build an ArcGIS REST query URL. params is an object; f defaults to geojson, outSR 4326.
  function arcgisQueryURL(layerUrl, params) {
    const p = Object.assign({ where: '1=1', outFields: '*', outSR: '4326', f: 'geojson' }, params || {});
    return layerUrl.replace(/\/$/, '') + '/query?' + Object.keys(p).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(p[k])).join('&');
  }
  async function arcgisQuery(layerUrl, params, opts) { return fetchJSON(arcgisQueryURL(layerUrl, params), opts); }

  // Rough centroid of a GeoJSON geometry (average of outer-ring vertices / points). Returns [lon, lat] or null.
  function centroid(g) {
    if (!g) return null;
    if (g.type === 'Point') return g.coordinates.slice(0, 2);
    let sx = 0, sy = 0, n = 0;
    const add = c => { sx += c[0]; sy += c[1]; n++; };
    const walk = (coords, depth) => { if (typeof coords[0] === 'number') add(coords); else coords.forEach(c => walk(c, depth + 1)); };
    if (g.type === 'GeometryCollection') { (g.geometries || []).forEach(x => { const c = centroid(x); if (c) add(c); }); }
    else if (g.type === 'Polygon') walk(g.coordinates[0], 0);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(p => walk(p[0], 0));
    else walk(g.coordinates, 0);
    return n ? [sx / n, sy / n] : null;
  }
  // Extract only polygonal parts of a geometry (handles GeometryCollection). Returns Polygon/MultiPolygon or null.
  function polygonsOnly(g) {
    if (!g) return null;
    if (g.type === 'Polygon' || g.type === 'MultiPolygon') return g;
    if (g.type === 'GeometryCollection') {
      const polys = [];
      (g.geometries || []).forEach(x => { const p = polygonsOnly(x); if (!p) return; if (p.type === 'Polygon') polys.push(p.coordinates); else polys.push(...p.coordinates); });
      if (!polys.length) return null;
      return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
    }
    return null;
  }
  // First point found in a geometry, as [lon, lat].
  function firstPoint(g) {
    if (!g) return null;
    if (g.type === 'Point') return g.coordinates.slice(0, 2);
    if (g.type === 'GeometryCollection') { for (const x of g.geometries || []) { if (x.type === 'Point') return x.coordinates.slice(0, 2); } return centroid(g); }
    return centroid(g);
  }
  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371, toR = Math.PI / 180;
    const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  // Point-in-polygon for GeoJSON Polygon/MultiPolygon ([lon,lat]).
  function pointInGeom(pt, g) {
    if (!g) return false;
    const inRing = (ring) => { let inside = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1]; if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) inside = !inside; } return inside; };
    const inPoly = (rings) => inRing(rings[0]) && !rings.slice(1).some(inRing);
    if (g.type === 'Polygon') return inPoly(g.coordinates);
    if (g.type === 'MultiPolygon') return g.coordinates.some(inPoly);
    if (g.type === 'GeometryCollection') return (g.geometries || []).some(x => pointInGeom(pt, x));
    return false;
  }
  function titleCase(s) { return s ? String(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()) : s; }
  function clean(s) { if (s == null) return null; s = String(s).trim(); return s === '' || /^(null|undefined|n\/a|-)$/i.test(s) ? null : s; }

  return { TZ, fetchRaw, fetchJSON, fetchText, fetchXML, parseXML, els, el, txt, stripHtml, parseHa, toISO, localToISO, tzOffsetMs,
           arcgisQueryURL, arcgisQuery, centroid, polygonsOnly, firstPoint, haversineKm, pointInGeom, titleCase, clean };
})();

// ===== adapter-act.js =====
// ACT Emergency Services Agency adapter.
// Primary: the ESA website's incident JSON (ACT CAD incidents + a mirror of every NSW RFS incident; we keep region 'act').
// Always also fetched: esa-cap-incidents.xml. It carries the CAD ControlStatus the JSON lacks, ISO times, and the
// current ACT bushfire warnings (Advice / Watch and Act / Emergency Warning text), and it is the fallback if the JSON fails.
// Warning areas + per-warning pages come from the ESA Drupal JSON:API, queried only when a warning is current.
// ACT publishes no fire size or burnt-area polygons.
(function () {
  const U = AUF.util;
  const FEED = 'https://data.esa.act.gov.au/act-gov-esa/incidents/feed';
  const CAP = 'https://data.esa.act.gov.au/feeds/esa-cap-incidents.xml';
  const SITE = 'https://esa.act.gov.au';
  const NEWS = SITE + '/jsonapi/node/news';
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const RANK = { advice: 1, watch_act: 2, emergency: 3 };
  const LABEL = { advice: 'Advice', watch_act: 'Watch and Act', emergency: 'Emergency Warning' };
  const pad = (n) => String(n).padStart(2, '0');

  // ESA JSON and CAP descriptions give Canberra wall time with no offset: '06 Oct 2026 10:00:16(.657)'.
  function actTime(s) {
    const m = /(\d{1,2}) ([a-z]{3})[a-z]* (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?/i.exec(s || '');
    const mo = m && MON[m[2].toLowerCase()];
    return mo ? U.localToISO(`${m[3]}-${pad(mo)}-${pad(m[1])}T${pad(m[4])}:${m[5]}:${m[6] || '00'}`, U.TZ.ACT) : null;
  }
  // CAP times carry an offset; older snapshots wrote it without a colon ('+1100').
  const capTime = (s) => U.toISO(String(s || '').trim().replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  // 'GRASS AND BUSH FIRE - MOLONGLO VALLEY' -> 'Grass and Bush Fire - Molonglo Valley'
  const nice = (s) => (s ? U.titleCase(s).replace(/(?!^)\b(And|Of|The|On|At|To)\b/g, (w) => w.toLowerCase()) : null);

  // CAD types (uppercase), e.g. GRASS AND BUSH FIRE, HAZARD REDUCTION BURN, HOUSE FIRE, CAR FIRE, RUBBISH FIRE,
  // LANDFILL TIP FIRES, TRANSPORT FIRE, AMBULANCE RESPONSE, MOTOR VEHICLE ACCIDENT. Non-vegetation -> null (dropped).
  // ACT CAD lumps grass and bush together, so 'GRASS AND BUSH FIRE' is the ambiguous 'other_veg'.
  function mapKind(type) {
    const t = (type || '').toUpperCase();
    if (/HAZARD REDUCTION|BURN ?OFF|PLANNED|PRESCRIBED|ECOLOGICAL BURN|PILE BURN/.test(t)) return 'planned';
    if (/GRASS (AND|&) BUSH|BUSH (AND|&) GRASS|VEGETATION/.test(t)) return 'other_veg';
    if (/BUSH ?FIRE|SCRUB|FOREST/.test(t)) return 'bushfire';
    if (/GRASS|CROP|STUBBLE/.test(t)) return 'grassfire';
    return null;
  }
  // ESA has two vocabularies. Control status (CAP ControlStatus): Out of control / Being controlled / Under control /
  // Not Applicable. CAD resource status (JSON status, CAP ResourceStatus, older CAP 'Status'): Resource Allocation
  // Pending / Units On Route / On Scene / Finished / Out / Completed. Control status wins when it is set.
  // Resource status: pending or en route = responding = out_of_control; crews on scene = being_controlled;
  // Finished / Out / Completed = under_control. A planned burn waiting for crews is not out of control: 'unknown'.
  // (The JSON status field may also carry control wording, so control patterns are tried on it when ControlStatus is absent.)
  function mapStatus(control, resource, kind) {
    const c = (control || resource || '').toLowerCase(), r = (resource || '').toLowerCase();
    if (/out of control|uncontrolled|not yet|going/.test(c)) return 'out_of_control';
    if (/being controlled|contained/.test(c)) return 'being_controlled';
    if (/under control|controlled|patrol|safe|complete|finished|closed|\bout\b/.test(c)) return 'under_control';
    if (/on scene/.test(r)) return 'being_controlled';
    if (/pending|on route|responding|dispatch/.test(r)) return kind === 'planned' ? 'unknown' : 'out_of_control';
    return 'unknown';
  }
  // '' / 'N/A' / 'Not Applicable' / 'Planned Burn' carry no AWS level.
  function mapAlert(s) {
    s = (s || '').toLowerCase();
    if (/emergency/.test(s)) return 'emergency';
    if (/watch (and|&) act/.test(s)) return 'watch_act';
    if (/advice/.test(s)) return 'advice';
    return null;
  }
  const realControl = (c) => (c && !/^(not applicable|n\/a)$/i.test(c) ? c : null);
  const msg = (e) => (e && e.message) || String(e);

  function fromJSON(list) {
    return list.filter((x) => x && String(x.region).toLowerCase() === 'act').map((x) => ({
      id: U.clean(x.id), type: U.clean(x.type), title: U.clean(x.title), resource: U.clean(x.status), control: null,
      alertLevel: U.clean(x.alert_level), lat: parseFloat(x.latitude), lon: parseFloat(x.longitude),
      location: U.clean(x.location), service: U.clean(x.agency), size: U.clean(x.size),
      started: actTime(x.time_of_call), updated: actTime(x.updated),
    }));
  }

  // CAP alerts are either CAD incidents (description has an 'Incident Number:' line) or ESA warnings.
  // Quirk: <identifier> is not reliable (archived feeds show a warning's '41-71' copied onto later incidents),
  // so incidents are keyed by the Incident Number line.
  function fromCAP(doc) {
    const incidents = [], warnings = [];
    for (const a of U.els(doc, 'alert')) {
      const info = U.el(a, 'info');
      if (!info) continue;
      const p = {};
      U.els(info, 'parameter').forEach((n) => { p[U.txt(n, 'valueName')] = U.txt(n, 'value'); });
      const desc = U.txt(info, 'description'), headline = U.clean(U.txt(info, 'headline'));
      const line = (k) => { const m = new RegExp('^' + k + ':[ \\t]*(.*)$', 'mi').exec(desc); return m ? U.clean(m[1]) : null; };
      const pt = (p.WarningPinLocation || U.txt(info, 'point') || U.txt(info, 'circle') || '').split(/[\s,]+/).map(parseFloat);
      const base = { lat: pt[0], lon: pt[1], type: U.clean(p.IncidentType) || line('Type'), alertLevel: U.clean(p.AlertLevel),
        control: U.clean(p.ControlStatus), authority: U.clean(p.ControlAuthority) };
      const cad = line('Incident Number');
      if (cad) {
        incidents.push(Object.assign(base, { id: cad, title: headline || line('Incident'), location: line('Location'),
          resource: U.clean(p.ResourceStatus) || U.clean(p.Status) || line('Status'), service: line('Agency'),
          size: /^\d/.test(p.Fireground || '') ? p.Fireground : null,
          started: actTime(line('Time of Call')) || capTime(U.txt(a, 'sent')), updated: actTime(line('Updated')) }));
      } else if (headline && !/^test|test only/i.test(headline) && mapKind(base.type || headline)) {
        // ESA also warns for storms, floods and smoke from structure fires: keep only vegetation-fire warnings
        // (by IncidentType; the headline is only used when the type is missing, since place names like '... Forest' mislead).
        const id = U.txt(a, 'identifier'), alert = mapAlert(base.alertLevel) || mapAlert(headline);
        if (alert) warnings.push(Object.assign(base, { id: /^\d+-\d+$/.test(id) ? id : null, headline, alert,
          body: U.stripHtml(desc).replace(/\r\n?/g, '\n') || null, status: U.clean(p.Status) || base.control,
          updated: capTime(U.txt(a, 'sent') || U.txt(info, 'effective')) }));
      }
    }
    return { incidents, warnings };
  }

  // JSON:API spot shapes: {type:'polygon', path:[{lat,lng}...]} or {type:'circle', center:{lat,lng}, radius (m)}.
  function spotGeom(s) {
    let j;
    try { j = typeof s === 'string' ? JSON.parse(s) : s; } catch (e) { return null; }
    if (Array.isArray(j)) {
      const polys = j.map(spotGeom).filter(Boolean).map((g) => g.coordinates);
      return polys.length ? (polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys }) : null;
    }
    if (!j || typeof j !== 'object') return null;
    let ring = null;
    if (/polygon/i.test(j.type) && Array.isArray(j.path) && j.path.length > 2) ring = j.path.map((q) => [+q.lng, +q.lat]);
    else if (/circle/i.test(j.type) && j.center && +j.radius > 0) {
      const dLat = j.radius / 111320, dLon = dLat / Math.cos(j.center.lat * Math.PI / 180);
      ring = [];
      for (let i = 0; i < 48; i++) { const t = i / 48 * 2 * Math.PI; ring.push([+j.center.lng + dLon * Math.cos(t), +j.center.lat + dLat * Math.sin(t)]); }
    }
    if (!ring || ring.some((c) => !isFinite(c[0]) || !isFinite(c[1]))) return null;
    ring.push(ring[0].slice());
    return { type: 'Polygon', coordinates: [ring] };
  }
  // The warning's news nodes (one per update): latest page URL + latest drawn warning area.
  // CAP identifier '41-71' = field_warning_group_id 41 + field_incident_id 'W-71'; else match the exact title.
  async function addWarningExtras(w) {
    const q = { sort: '-created', 'page[limit]': '10', 'fields[node--news]': 'created,path,field_spot_json_data' };
    const m = /^(\d+)-(\d+)$/.exec(w.id || '');
    if (m) { q['filter[field_warning_group_id]'] = m[1]; q['filter[field_incident_id]'] = 'W-' + m[2]; } else q['filter[title]'] = w.headline;
    const res = await U.fetchJSON(NEWS + '?' + Object.keys(q).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(q[k])).join('&'));
    const nodes = (res && res.data) || [];
    const alias = nodes[0] && nodes[0].attributes && nodes[0].attributes.path && nodes[0].attributes.path.alias;
    w.url = alias ? SITE + alias : null;
    for (const n of nodes) { const g = spotGeom(n.attributes && n.attributes.field_spot_json_data); if (g) { w.geometry = g; break; } }
  }

  function toFire(r, kind) {
    const control = realControl(r.control);
    const suburb = r.title && r.title.includes(' - ') ? r.title.split(' - ').slice(1).join(' - ') : null;
    const alert = mapAlert(r.alertLevel);
    const extra = { 'Incident number': r.id, 'ESA service': r.service || null, 'Resource status': control ? r.resource : null };
    Object.keys(extra).forEach((k) => { if (extra[k] == null) delete extra[k]; });
    return {
      uid: 'act:' + r.id, state: 'ACT', source: 'ACT ESA', sourceId: r.id,
      name: nice(r.type) + (suburb ? ' – ' + nice(suburb) : ''), kind, typeLabel: nice(r.type),
      status: mapStatus(control, r.resource, kind), statusLabel: control || r.resource || null,
      alert, alertLabel: alert ? LABEL[alert] : null, sizeHa: U.parseHa(r.size),
      lat: r.lat, lon: r.lon, geometry: null, warningGeometry: null,
      location: r.location ? nice(r.location.replace(/,?\s*0000\s*$/, '')) : nice(suburb),
      lga: null, agency: r.authority || 'ACT Emergency Services Agency', resources: null, resourcesLabel: null,
      started: r.started || null, updated: r.updated || r.started || null, url: null, headline: null, body: null,
      extra: Object.keys(extra).length ? extra : null,
    };
  }

  AUF.adapters.push({
    id: 'act',
    state: 'ACT',
    label: 'ACT Emergency Services Agency',
    homepage: 'https://esa.act.gov.au/?fullmap=true',
    attribution: 'Incidents © ACT Emergency Services Agency (no licence statement published for the incident feeds)',
    refreshMs: 120000,
    async load() {
      const errors = [];
      const [feed, capRes] = await Promise.allSettled([U.fetchJSON(FEED), U.fetchXML(CAP)]);
      let cap = { incidents: [], warnings: [] }, rows, primary = 'json', capOk = false;
      if (capRes.status === 'fulfilled') {
        try {
          const root = capRes.value.documentElement; // an HTML error page parses too: require a CAP/EDXL root
          capOk = !!root && /^(EDXLDistribution|alert)$/.test(String(root.localName || root.tagName).split(':').pop());
          if (capOk) cap = fromCAP(capRes.value); else errors.push('CAP: not a CAP document');
        } catch (e) { capOk = false; errors.push('CAP parse: ' + msg(e)); }
      } else errors.push('CAP: ' + msg(capRes.reason));
      // Quirk: until ~Sep 2025 CAP put AlertLevel 'Advice' on EVERY incident (ambulance calls included), current CAP uses
      // 'N/A'. If any non-vegetation incident carries an AWS level, the levels are a blanket default: ignore them.
      if (cap.incidents.some((c) => !mapKind(c.type) && mapAlert(c.alertLevel))) cap.incidents.forEach((c) => { c.alertLevel = null; });
      if (feed.status === 'fulfilled' && Array.isArray(feed.value)) {
        rows = fromJSON(feed.value);
        const byId = new Map(cap.incidents.map((c) => [c.id, c]));
        rows.forEach((r) => {
          const c = byId.get(r.id);
          if (!c) return;
          r.control = c.control; r.authority = c.authority;
          for (const k of ['title', 'location', 'size', 'started', 'updated']) r[k] = r[k] || c[k];
          if (!mapAlert(r.alertLevel)) r.alertLevel = c.alertLevel || r.alertLevel;
          if (!isFinite(r.lat) || !isFinite(r.lon)) { r.lat = c.lat; r.lon = c.lon; }
        });
      } else {
        errors.push('JSON feed: ' + (feed.status === 'rejected' ? msg(feed.reason) : 'not an array'));
        if (!capOk) throw new Error('ACT ESA feeds unavailable: ' + errors.join('; '));
        rows = cap.incidents; primary = 'cap';
      }

      const fires = [], seen = new Set();
      for (const r of rows) {
        const kind = mapKind(r.type);
        if (!kind || !r.id || seen.has(r.id) || !isFinite(r.lat) || !isFinite(r.lon)) continue;
        seen.add(r.id);
        fires.push(toFire(r, kind));
      }

      // Current warnings: fetch area + page, then attach each to the nearest ACT vegetation fire inside its area or within 5 km.
      const dup = new Set();
      const ws = cap.warnings.filter((w) => { const k = w.id || w.headline; return !dup.has(k) && dup.add(k); });
      (await Promise.allSettled(ws.map(addWarningExtras))).forEach((s) => { if (s.status === 'rejected') errors.push('JSON:API warning: ' + msg(s.reason)); });
      const warnings = [], textRank = new Map();
      let linked = 0;
      for (const w of ws) {
        if (!isFinite(w.lat) || !isFinite(w.lon)) { // no pin: use the drawn area
          const c = U.centroid(w.geometry);
          if (!c) { errors.push('ACT warning without location: ' + w.headline); continue; }
          [w.lon, w.lat] = c;
        }
        // Fires inside the drawn area rank first (nearest to the pin among them), then any fire within 5 km of the pin.
        let best = null, bestKm = 5;
        for (const f of fires) {
          const d = U.haversineKm(w.lat, w.lon, f.lat, f.lon), km = w.geometry && U.pointInGeom([f.lon, f.lat], w.geometry) ? d - 1e3 : d;
          if (km <= bestKm) { best = f; bestKm = km; }
        }
        if (!best) {
          warnings.push({ uid: 'act:w' + (w.id || w.headline.replace(/\W+/g, '-').toLowerCase()), state: 'ACT', alert: w.alert, alertLabel: LABEL[w.alert],
            title: w.headline, body: w.body, geometry: w.geometry || { type: 'Point', coordinates: [w.lon, w.lat] }, updated: w.updated, url: w.url || null });
          continue;
        }
        linked++;
        if ((RANK[best.alert] || 0) < RANK[w.alert]) Object.assign(best, { alert: w.alert, alertLabel: LABEL[w.alert] });
        if ((textRank.get(best) || 0) > RANK[w.alert]) continue; // keep the highest-level warning's text
        textRank.set(best, RANK[w.alert]);
        Object.assign(best, { headline: w.headline, body: w.body, warningGeometry: w.geometry || best.warningGeometry, url: w.url || best.url });
        if (w.updated && (!best.updated || w.updated > best.updated)) best.updated = w.updated;
        if (w.status) best.extra = Object.assign(best.extra || {}, { 'Warning status': w.status });
      }
      return { fires, warnings, meta: { fetchedAt: new Date().toISOString(), primary,
        counts: { actIncidents: rows.length, fires: fires.length, capWarnings: cap.warnings.length, linkedWarnings: linked, unlinkedWarnings: warnings.length }, errors } };
    },
  });
})();

// ===== adapter-nsw.js =====
// NSW Rural Fire Service adapter.
// Primary: majorIncidents.json (GeoJSON). Enrichment: majorIncidentsCAP.xml (ISO times + structured parameters)
// and IncidentAlerts.xml (Advice / Watch and Act / Emergency Warning text + warning polygons; often empty).
// All three join on the RFS incident id, which is also Geoscience Australia's fire_id.
(function () {
  const U = AUF.util;
  const HOSTS = ['https://www.rfs.nsw.gov.au/feeds/',
    // Official S3 origin behind /feeds/ (same files, CORS *); used only if the www host fails.
    'https://aws-173-datafeeds.s3.ap-southeast-2.amazonaws.com/prod/feeds/'];
  const HOME = 'https://www.rfs.nsw.gov.au/fire-information/fires-near-me';
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const RANK = { advice: 1, watch_act: 2, emergency: 3 };
  const LABEL = { advice: 'Advice', watch_act: 'Watch and Act', emergency: 'Emergency Warning' };

  // fn must throw on a wrong payload too (e.g. a 200 HTML challenge page), so the next host gets tried.
  async function get(file, fn) {
    let err;
    for (const h of HOSTS) { try { return await fn(h + file); } catch (e) { err = e; } }
    throw err;
  }
  const geojson = (u) => U.fetchJSON(u).then((j) => { if (!Array.isArray(j && j.features)) throw new Error('no features'); return j; });
  const capXML = (u) => U.fetchXML(u).then((d) => { if (!U.el(d, 'EDXLDistribution') && !U.el(d, 'alert')) throw new Error('not a CAP feed'); return d; });

  // RFS STATUS: Out of control / Being controlled / Under control (Fires Near Me also has a 'Responding' layer).
  function mapStatus(s) {
    s = (s || '').toLowerCase();
    if (/out of control|uncontrolled|not yet|going|responding/.test(s)) return 'out_of_control';
    if (/being controlled|contained/.test(s)) return 'being_controlled';
    if (/under control|controlled|patrol|safe|complete/.test(s)) return 'under_control';
    return 'unknown';
  }
  // ALERT LEVEL / category / warning headline prefix. 'Not Applicable', 'Planned Burn', 'Responding' carry no AWS level.
  function mapAlert(s) {
    s = (s || '').toLowerCase();
    if (/^\s*emergency/.test(s)) return 'emergency';
    if (/^\s*watch (and|&) act/.test(s)) return 'watch_act';
    if (/^\s*advice/.test(s)) return 'advice';
    return null;
  }
  // TYPE (e.g. Bush Fire, Grass Fire, Hazard Reduction, Burn off, Structure Fire, MVA/Transport, Haystack fire, Other)
  // plus CAP IncidentFullType (Forest, Grass, HazardReduction, CaneFireBurnOff, PileBurn, ...) and eventCode.
  // Returns null for non-vegetation incidents, which are dropped.
  function mapKind(type, full, category, code, hasArea) {
    const t = ((type || '') + ' ' + (full || '')).toLowerCase();
    if (/planned/i.test(category || '') || /hazard ?reduction|burn ?off|pile ?burn|prescribed|back ?burn|planned/.test(t)) return 'planned';
    if (/structure|building|house|vehicle|equipment|mva|transport|rescue|hazmat|alarm|rubbish|flood|storm|medical/.test(t)) return null;
    if (/grass|crop|stubble|pasture|cane/.test(t)) return 'grassfire';
    if (/bush|scrub|forest|tree/.test(t)) return 'bushfire';
    if (code === 'bushFire') return 'bushfire';
    if (code === 'grassFire') return 'grassfire';
    if (/hay ?stack|vegetation/.test(t)) return 'other_veg';
    // 'Other', 'Assist Other Agency', unknown: keep only if RFS mapped a burnt area or issued a warning for it.
    return hasArea ? 'other_veg' : null;
  }

  // Description blob: 'KEY: value <br />...'. The MAJOR FIRE UPDATE key contains a time with ':' so match it first.
  function parseDesc(html) {
    const out = {};
    html = String(html || '');
    const mfu = /MAJOR FIRE UPDATE AS AT (.+?):\s*<a[^>]*href=['"]([^'"]+)['"]/i.exec(html);
    if (mfu) { out.mfuAt = mfu[1].trim(); out.mfuUrl = mfu[2]; }
    html.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, '').split(/<br\s*\/?>/i).forEach((line) => {
      const m = /^\s*([A-Z][A-Z ]*?)\s*:\s*([\s\S]*)$/.exec(U.stripHtml(line));
      if (m) out[m[1]] = U.clean(m[2]);
    });
    return out;
  }
  // pubDate is UTC in 'd/M/yyyy h:mm:ss AM/PM'.
  function pubISO(s) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?/i.exec(s || '');
    if (!m) return null;
    let h = +m[4];
    if (m[7]) h = (h % 12) + (/p/i.test(m[7]) ? 12 : 0);
    return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], h, +m[5], +(m[6] || 0))).toISOString();
  }
  // UPDATED is NSW wall-clock 'd Mon yyyy HH:mm' with no offset.
  function updatedISO(s) {
    const m = /(\d{1,2}) ([A-Za-z]{3})\w* (\d{4}) (\d{1,2}):(\d{2})/.exec(s || '');
    if (!m || !MON[m[2].toLowerCase()]) return null;
    const p2 = (n) => String(n).padStart(2, '0');
    return U.localToISO(`${m[3]}-${p2(MON[m[2].toLowerCase()])}-${p2(m[1])}T${p2(m[4])}:${m[5]}:00`, U.TZ.NSW);
  }
  const r5 = (n) => Math.round(n * 1e5) / 1e5;
  const roundGeom = (g) => g && { type: g.type, coordinates: JSON.parse(JSON.stringify(g.coordinates), (k, v) => typeof v === 'number' ? r5(v) : v) };
  // CAP polygons: majorIncidentsCAP uses standard 'lat,lon' but IncidentAlerts uses 'lon,lat'.
  // In Australia lat < 0 < lon, so detect the order per pair.
  function capPolys(nodes) {
    const rings = nodes.map((n) => U.txt(n).split(/\s+/).map((pr) => pr.split(',').map(Number))
      .filter((c) => c.length >= 2 && isFinite(c[0]) && isFinite(c[1])).map(([a, b]) => (a < 0 ? [r5(b), r5(a)] : [r5(a), r5(b)])))
      .filter((r) => r.length >= 4);
    if (!rings.length) return null;
    return rings.length === 1 ? { type: 'Polygon', coordinates: [rings[0]] } : { type: 'MultiPolygon', coordinates: rings.map((r) => [r]) };
  }
  // IncidentAlerts Summary/Instruction are markdown: render as plain text without changing the words.
  const mdText = (s) => U.stripHtml(String(s || '').replace(/\*\*([\s\S]*?)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\(\s*([^)\s]+)\s*\)/g, '$1 ($2)').replace(/^[ \t]*\*[ \t]+/gm, '• '));
  const warnBody = (w) => [w.p.Summary, w.p.Instruction, w.p.Other].map(mdText).filter(Boolean).join('\n\n') || null;
  const localTime = (iso) => iso && new Date(iso).toLocaleString('en-AU', { timeZone: U.TZ.NSW, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const https = (u) => (u ? String(u).trim().replace(/^http:\/\//i, 'https://') : null);
  const maxISO = (...a) => a.filter(Boolean).sort().pop() || null;

  // CAP alerts (both CAP feeds) keyed by incident id. dropExpired: skip alerts past their <expires>.
  function parseCap(doc, dropExpired) {
    const map = new Map();
    for (const a of U.els(doc, 'alert')) {
      const id = U.txt(a, 'incidents') || U.txt(a, 'identifier').split(':').pop();
      const info = U.el(a, 'info');
      if (!id || !info || /cancel/i.test(U.txt(a, 'msgType'))) continue;
      if (dropExpired && Date.parse(U.txt(info, 'expires')) < Date.now()) continue;
      const p = {};
      U.els(info, 'parameter').forEach((x) => { p[U.txt(x, 'valueName')] = U.clean(U.txt(x, 'value')); });
      const circle = U.txt(info, 'circle').split(/[\s,]+/).map(Number);
      const rec = { id, sent: U.toISO(U.txt(info, 'effective') || U.txt(a, 'sent')), code: U.txt(U.el(info, 'eventCode'), 'value'),
        headline: U.clean(U.txt(info, 'headline')), description: U.txt(info, 'description'), instruction: U.clean(U.txt(info, 'instruction')),
        p, polys: capPolys(U.els(info, 'polygon')), pt: circle.length >= 2 && circle[0] < 0 ? [circle[1], circle[0]] : null };
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(rec);
    }
    return map;
  }

  async function load() {
    const errors = [];
    const [jr, cr, ar] = await Promise.allSettled([
      get('majorIncidents.json', geojson), get('majorIncidentsCAP.xml', capXML), get('IncidentAlerts.xml', capXML)]);
    const safeCap = (r, name, dropExpired) => {
      try { if (r.status === 'rejected') throw r.reason; return parseCap(r.value, dropExpired); } catch (e) { errors.push(name + ': ' + e); return new Map(); }
    };
    const caps = safeCap(cr, 'majorIncidentsCAP.xml'), alerts = safeCap(ar, 'IncidentAlerts.xml', true);

    // Incident list from the GeoJSON; fall back to the CAP feed (same incidents) if the GeoJSON failed.
    let src;
    if (jr.status === 'fulfilled') {
      src = jr.value.features.filter(Boolean).map((f) => {
        const p = f.properties || {}, g = f.geometry || null;
        return { id: (/(\d+)\s*$/.exec(p.guid || '') || [])[1] || null, title: p.title, category: p.category, desc: p.description,
          pub: pubISO(p.pubDate), link: p.link, geom: U.polygonsOnly(g), pt: U.firstPoint(g) };
      });
    } else {
      errors.push('majorIncidents.json: ' + jr.reason);
      if (!caps.size) throw new Error('NSW RFS feeds unavailable: ' + errors.join('; '));
      src = [...caps.values()].map(([c]) => ({ id: c.id, title: c.p.IncidentName || c.headline, category: c.p.AlertLevel,
        desc: c.description, link: null, geom: c.polys, pt: c.pt }));
    }

    const fires = [], seen = new Set();
    let dropped = 0;
    for (const s of src) {
      if (s.id && seen.has(s.id)) continue;
      const cap = (s.id && caps.get(s.id) || [])[0] || { p: {} };
      const P = cap.p;
      const warns = (s.id && alerts.get(s.id)) || [];
      if (s.id) seen.add(s.id);
      // The JSON and CAP files are regenerated minutes apart: describe the incident from whichever record is newer.
      const useCap = !!(cap.description && cap.sent && (!s.pub || cap.sent > s.pub));
      const d = parseDesc(useCap ? cap.description : s.desc);
      const type = d.TYPE || P.IncidentType || null;
      // FIRE: No = not a fire (e.g. Assist Other Agency, MVA).
      if (/^no$/i.test(d.FIRE || P.IsFire || '')) { dropped++; continue; }
      const category = U.clean(useCap ? P.AlertLevel : s.category) || d['ALERT LEVEL'] || P.AlertLevel || null;
      const geometry = (useCap && cap.polys) || (s.geom ? roundGeom(s.geom) : cap.polys || null);
      const kind = mapKind(type, P.IncidentFullType, category, cap.code, !!geometry || !!mapAlert(category) || warns.length > 0);
      const pt = (s.pt || cap.pt || U.centroid(geometry) || []).map(r5);
      if (!kind || pt.length < 2) { dropped++; continue; }

      // Highest AWS level across the incident's own level and any IncidentAlerts warning for it.
      let alert = mapAlert(category), alertLabel = alert ? category : null, warn = null;
      for (const w of warns) {
        const lvl = mapAlert(w.headline);
        if (!warn || (RANK[lvl] || 0) > (RANK[mapAlert(warn.headline)] || 0) || (lvl === mapAlert(warn.headline) && w.sent > warn.sent)) warn = w;
        if (lvl && (RANK[lvl] > (RANK[alert] || 0))) { alert = lvl; alertLabel = LABEL[lvl]; }
      }
      const wGeoms = warns.map((w) => w.polys).filter(Boolean);
      const warningGeometry = !wGeoms.length ? null : wGeoms.length === 1 ? wGeoms[0]
        : { type: 'MultiPolygon', coordinates: wGeoms.flatMap((g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)) };
      const body = warn ? warnBody(warn) : (alert && cap.instruction && !/^unknown$/i.test(cap.instruction) ? cap.instruction : null);

      const unmapped = /\(unmapped incident\)/i.test(s.title || '');
      const location = d.LOCATION || null;
      const name = U.clean(String(s.title || '').replace(/\s*\(unmapped incident\)\s*/i, ' ')) ||
        `${type || 'Fire'} – ${location ? location.split(',').slice(-1)[0].replace(/\b\d{4}\b|\bNSW\b/g, '').trim() : 'NSW'}`;
      const resRaw = P.AllocatedResources || null;
      const mfuUrl = https(P.MfuUrl || d.mfuUrl);
      const extra = {};
      if (P.IncidentFullType && !/^(forest|grass|hazardreduction)$/i.test(P.IncidentFullType)) extra['Sub-type'] = P.IncidentFullType.replace(/([a-z])([A-Z])/g, '$1 $2');
      if (d.mfuAt) extra['Major Fire Update'] = d.mfuAt;
      if (P.Evacuation) extra['Evacuation'] = P.Evacuation;
      if (unmapped) extra['Location accuracy'] = 'Unmapped: shown at the council area centre';
      if (warn && warn.sent) extra['Warning issued'] = localTime(warn.sent);

      fires.push({
        uid: 'nsw:' + (s.id || `${r5(pt[1])},${r5(pt[0])}`), state: 'NSW', source: 'NSW RFS', sourceId: s.id || null,
        name, kind, typeLabel: type, status: mapStatus(d.STATUS || P.Status), statusLabel: d.STATUS || P.Status || null,
        alert, alertLabel, sizeHa: U.parseHa(d.SIZE || P.Fireground), lat: pt[1], lon: pt[0], geometry, warningGeometry,
        location, lga: d['COUNCIL AREA'] || P.CouncilArea || null, agency: d['RESPONSIBLE AGENCY'] || P.ControlAuthority || null,
        resources: resRaw && /\d/.test(resRaw) ? +/\d+/.exec(resRaw)[0] : null, resourcesLabel: resRaw,
        started: null, // NSW feeds publish no ignition / report time
        updated: maxISO(cap.sent, s.pub, warn && warn.sent) || updatedISO(d.UPDATED),
        // Feed 'link' is the generic Fires Near Me page; only a Major Fire Update page is per-incident.
        url: mfuUrl || (s.link && !/fires-near-me\/?$|major-fire-updates\/?$/i.test(s.link) ? https(s.link) : null),
        headline: warn ? warn.headline : null, body, extra: Object.keys(extra).length ? extra : null,
      });
    }

    // IncidentAlerts warnings whose incident is not in majorIncidents at all.
    const warnings = [];
    for (const [id, ws] of alerts) {
      if (seen.has(id)) continue;
      ws.forEach((w, i) => {
        warnings.push({ uid: 'nsw:w:' + id + (i ? ':' + i : ''), state: 'NSW', alert: mapAlert(w.headline),
          alertLabel: LABEL[mapAlert(w.headline)] || null, title: w.headline || 'NSW RFS warning',
          body: warnBody(w), geometry: w.polys || (w.pt ? { type: 'Point', coordinates: w.pt } : null), updated: w.sent, url: HOME });
      });
    }
    return { fires, warnings, meta: { fetchedAt: new Date().toISOString(),
      counts: { incidents: src.length, fires: fires.length, dropped, capJoined: fires.filter((f) => caps.has(f.sourceId)).length,
        alerts: [...alerts.values()].reduce((n, a) => n + a.length, 0), unlinkedWarnings: warnings.length }, errors } };
  }

  AUF.adapters.push({
    id: 'nsw', state: 'NSW', label: 'NSW Rural Fire Service', homepage: HOME,
    attribution: '© State of New South Wales (NSW Rural Fire Service), CC BY 4.0. For current information go to www.rfs.nsw.gov.au',
    refreshMs: 120000, load,
  });
})();

// ===== adapter-qld.js =====
// Queensland Fire Department (QFD) adapter. Uses QFD's public ArcGIS Online layers (CORS *), not the S3 feeds (no CORS).
//  - ESCAD_Current_Incidents_Public: incident points (primary). Epoch-ms dates here are TRUE UTC (checked against
//    FMETimestamp and warning "as at" times); only the S3 copies carry the +10h shift.
//  - OCS_Warnings_Points_Public_View + OCSWarnings_PublicView: AWS warnings (text, point, polygon). MasterIncidentNum is
//    null in practice, so warnings are linked spatially/textually below.
//  - QFES_Operational_Burnt_Areas_RO: mapped burnt areas, no incident ID, attached to the nearest incident within 2 km.
//  - FBAN_Incidents_Hosted_Read_Only (UNOFFICIAL, undocumented "back up only" view, owner-approved): mirrors ESCAD (same
//    incident_number, finer incident_type, used to refine kind) and adds QPWS park fires ('QPWS Incident', numeric IDs
//    = QPWS FLAME 'ID') that ESCAD lacks. No name/type/hectares for QPWS rows; lastupdate is true UTC (= FLAME 'Updated').
//  - ParksFireHistory (QLD Government spatial, CC BY 4.0, CORS echoes origin): QPWS perimeters with type WF/PB and area_ha
//    (= FLAME 'Total Hectares', i.e. the whole fire; 'Department Hectares' is only the part on QPWS estate). About a day
//    behind; ignitiondate is local AEST stored as if UTC. Joined spatially to FBAN QPWS points for kind/size/perimeter.
//  Both extra sources are optional: failures land in meta.errors and the ESCAD output is unchanged.
(function () {
  const U = AUF.util;
  const BASE = 'https://services1.arcgis.com/vkTwD8kHw2woKBqV/arcgis/rest/services/';
  const LAYER = {
    inc: BASE + 'ESCAD_Current_Incidents_Public/FeatureServer/0',
    wpt: BASE + 'OCS_Warnings_Points_Public_View/FeatureServer/0',
    wpoly: BASE + 'OCSWarnings_PublicView/FeatureServer/0',
    burnt: BASE + 'QFES_Operational_Burnt_Areas_RO/FeatureServer/0',
    fban: BASE + 'FBAN_Incidents_Hosted_Read_Only/FeatureServer/0',
    pfh: 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Environment/ParksFireHistory/FeatureServer/0',
  };
  const WFIELDS = 'UniqueID,WarningTitle,MasterIncidentNum,WarningLevel,CallToAction,WarningText,Header,WarningArea,WarningLevelSort,ModifiedDate';
  const DAY = 864e5, H10 = 36e6; // QLD is UTC+10 all year (no DST)
  const qday = ms => Math.floor((ms + H10) / DAY); // Brisbane calendar day
  // FBAN incident_number is the FLAME advice 'ID', which QPWS re-issues with every advice update of the same fire (seen
  // live: White Mountain 13516258 -> 13516298 an hour later, same point). To keep uids stable across refreshes, a QPWS
  // fire with a new number takes the uid of a QPWS fire from the previous load that vanished, on the same estate, <= 1 km.
  let lastQ = [];

  // ESCAD CurrentStatus: Going -> out_of_control; Contained (held within control lines, may still burn) -> being_controlled;
  // Patrolled (crews only monitoring) -> under_control. QPWS (FLAME) adds Safe and Out -> under_control. Else unknown.
  function mapStatus(s) {
    s = String(s || '').trim().toLowerCase();
    if (/going|out of control|not yet|responding/.test(s)) return 'out_of_control';
    if (/contained|being controlled/.test(s)) return 'being_controlled';
    if (/patrol|under control|controlled|safe|complete|^out$/.test(s)) return 'under_control';
    return 'unknown';
  }
  // QPWS type vocab (FLAME Type / ParksFireHistory type and label code): Wildfire, WF, BF -> bushfire (park/forest estate);
  // Hazard Reduction, Planned burn, PB, P, Conservation/Weed/Grazing Management -> planned. 'QPWS Incident' -> null.
  const qpwsKind = t => { t = String(t || '').trim().toUpperCase(); return /^(PB|P)$|HAZARD|PLANNED|BURN|MANAGEMENT/.test(t) ? 'planned' : /^(WF|BF)$|WILD|BUSH/.test(t) ? 'bushfire' : null; };
  const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  // ESCAD GroupedType: 'FIRE VEGETATION' does not distinguish bush from grass, so it is other_veg. 'FIRE PERMITTED BURN'
  // (landholder/council burns under permit) is planned. Structure, vehicle, 'FIRE OTHER', power, rescue etc. are dropped.
  function mapKind(t) {
    t = String(t || '').toUpperCase();
    if (/PERMIT|BURN|HAZARD|PLANNED/.test(t)) return 'planned';
    if (/GRASS|CROP|STUBBLE/.test(t)) return 'grassfire';
    if (/BUSH|FOREST|SCRUB/.test(t)) return 'bushfire';
    if (/VEG/.test(t)) return 'other_veg';
    return null;
  }
  function mapAlert(level, cta) {
    if (/cancel/i.test(cta || '') || /cancel/i.test(level || '')) return null;
    const s = String(level || '').toLowerCase();
    return /emergency/.test(s) ? 'emergency' : /watch/.test(s) ? 'watch_act' : /advice/.test(s) ? 'advice' : null;
  }
  const ALERT_RANK = { emergency: 3, watch_act: 2, advice: 1 };
  const typeLabel = t => { t = String(t || '').toUpperCase().replace(/^FIRE\s+/, ''); return U.titleCase(/BURN|FIRE/.test(t) ? t : t + ' fire'); };
  // ESCAD text is often ALL CAPS: title-case it, but keep park abbreviations (NP, SF, CP) upper case.
  const pretty = s => { s = U.clean(s); if (!s || /^unknown$/i.test(s)) return null; return s === s.toUpperCase() ? U.titleCase(s).replace(/\b(Np|Sf|Cp|Rp|Qld)\b/g, m => m.toUpperCase()) : s; };
  // Words to look for in warning text: the locality and the road name(s) without their suffix.
  const ROAD = /\s+(rd|road|st|street|hwy|highway|dr|drive|ave|avenue|trk|track|ln|lane|ct|court|pde|parade|cres|crt|way|tce|pl|cl|esp)\.?$/i;
  const words = s => ' ' + String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' '; // match whole words only
  function matchKeys(p) {
    const parts = [p.Locality].concat(String(p.Location || '').split(/&|,|\//));
    return parts.map(s => words(String(s || '').trim().replace(ROAD, '').replace(/\s+(np|sf|cp)$/i, '')))
      .filter(s => s.length >= 6 && s !== ' unknown ');
  }
  async function query(url, params) {
    const j = await U.arcgisQuery(url, Object.assign({ geometryPrecision: 5 }, params));
    if (j && j.error) throw new Error('ArcGIS error ' + (j.error.code || '') + ' ' + (j.error.message || '') + ' for ' + url);
    return j;
  }

  // Distance (km) from [lon,lat] to a Polygon/MultiPolygon: 0 if inside, else to the nearest edge (local flat projection).
  function distKm(pt, g) {
    if (U.pointInGeom(pt, g)) return 0;
    const kx = 111.32 * Math.cos(pt[1] * Math.PI / 180), ky = 110.57;
    let best = Infinity;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    for (const poly of polys) for (const ring of poly) for (let i = 0; i + 1 < ring.length; i++) {
      const ax = (ring[i][0] - pt[0]) * kx, ay = (ring[i][1] - pt[1]) * ky;
      const dx = (ring[i + 1][0] - pt[0]) * kx - ax, dy = (ring[i + 1][1] - pt[1]) * ky - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return best;
  }
  const polyList = g => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
  // Polygon/MultiPolygon with a usable outer ring in every part, else null (malformed geometry must not throw).
  const okPoly = g => { g = U.polygonsOnly(g); return g && Array.isArray(g.coordinates) && polyList(g).length && polyList(g).every(p => Array.isArray(p) && Array.isArray(p[0]) && p[0].length >= 4) ? g : null; };
  // Fallback area (ha) if area_ha is missing: shoelace on a local flat projection.
  function areaHa(g) {
    let a = 0;
    for (const poly of polyList(g)) poly.forEach((ring, i) => {
      const kx = 111.32 * Math.cos(ring[0][1] * Math.PI / 180), ky = 110.57; let s = 0;
      for (let j = 0; j + 1 < ring.length; j++) s += ring[j][0] * kx * ring[j + 1][1] * ky - ring[j + 1][0] * kx * ring[j][1] * ky;
      a += (i ? -1 : 1) * Math.abs(s) / 2;
    });
    return a * 100;
  }

  AUF.adapters.push({
    id: 'qld',
    state: 'QLD',
    label: 'Queensland Fire Department',
    homepage: 'https://www.fire.qld.gov.au/Current-Incidents',
    attribution: '© State of Queensland (Queensland Fire Department; Queensland Parks and Wildlife Service), CC BY 4.0',
    refreshMs: 180000, // ESCAD layer is refreshed by FME about every 5 minutes
    // Field mappings shared with tools/snapshot.mjs, which reads the same ESCAD fields from QFD's open-data feed.
    parse: { mapStatus, mapKind, mapAlert, typeLabel, pretty },
    async load() {
      const errors = [];
      const soft = (p, what) => p.catch(e => { errors.push(what + ': ' + (e && e.message || e)); return null; });
      const incP = query(LAYER.inc, {
        where: "GroupedType LIKE '%VEG%' OR GroupedType LIKE '%BURN%' OR GroupedType LIKE '%BUSH%' OR GroupedType LIKE '%GRASS%'",
        outFields: 'OBJECTID,Master_Incident_Number,Response_Date,LastUpdate,CurrentStatus,Location,Locality,Jurisdiction,GroupedType,VehiclesAssigned,VehiclesOnRoute,VehiclesOnScene,Latitude,Longitude,FMETimestamp',
      });
      const wptP = soft(query(LAYER.wpt, { outFields: WFIELDS + ',EventType' }), 'warning points');
      const wpolyP = soft(query(LAYER.wpoly, { outFields: WFIELDS, maxAllowableOffset: 0.0005 }), 'warning areas');
      const fbanP = soft(query(LAYER.fban, { outFields: 'objectid,groupedtype,incident_type,incident_number,locality,currentstatus,jurisdiction,lastupdate,created_date,archived' }), 'FBAN layer (QPWS fires)');
      const inc = await incP; // primary feed: let it throw

      const recs = []; let dropped = 0, feedTime = 0;
      for (const f of inc.features || []) {
        const p = (f && f.properties) || {};
        feedTime = Math.max(feedTime, p.FMETimestamp || 0);
        const kind = mapKind(p.GroupedType);
        const c = (f.geometry && f.geometry.coordinates) || [p.Longitude, p.Latitude];
        const lon = +c[0], lat = +c[1];
        if (!kind || !(lat < -9 && lat > -45 && lon > 112 && lon < 160)) { dropped++; continue; }
        const sid = U.clean(p.Master_Incident_Number), id = sid || 'oid' + (p.OBJECTID != null ? p.OBJECTID : lat.toFixed(4) + ',' + lon.toFixed(4));
        const veh = [p.VehiclesOnScene, p.VehiclesOnRoute, p.VehiclesAssigned].map(v => (typeof v === 'number' ? v : 0));
        const total = veh[0] + veh[1] + veh[2];
        const anyVeh = [p.VehiclesOnScene, p.VehiclesOnRoute, p.VehiclesAssigned].some(v => typeof v === 'number');
        const vparts = [[veh[0], 'on scene'], [veh[1], 'en route'], [veh[2], 'assigned']].filter(x => x[0]).map(x => x[0] + ' ' + x[1]);
        const locality = pretty(p.Locality), road = pretty(p.Location);
        const region = U.clean(p.Jurisdiction);
        recs.push({
          start: p.Response_Date || null, keys: matchKeys(p), warns: [], burnt: [],
          fire: {
            uid: 'qld:' + id, state: 'QLD', source: 'QFD', sourceId: sid,
            name: null, kind, typeLabel: typeLabel(p.GroupedType),
            status: mapStatus(p.CurrentStatus), statusLabel: U.clean(p.CurrentStatus),
            alert: null, alertLabel: null, sizeHa: null, lat, lon, geometry: null, warningGeometry: null,
            location: [road, locality].filter(Boolean).join(', ') || null,
            lga: null, agency: 'Queensland Fire Department',
            resources: anyVeh ? total : null,
            resourcesLabel: anyVeh ? (total ? total + ' vehicle' + (total > 1 ? 's' : '') + ' (' + vparts.join(', ') + ')' : 'No vehicles assigned') : null,
            started: U.toISO(p.Response_Date), updated: U.toISO(p.LastUpdate), url: null,
            headline: null, body: null,
            extra: { 'Incident number': sid, Region: region ? region.replace(/^\d+[A-Z]?\s+/, '') : null },
          },
          place: locality || road || null, region,
        });
      }

      // Burnt areas: only polygons edited on/after (oldest incident start - 1 day). Layer total is a few hundred (max 1000).
      const starts = recs.map(r => r.start).filter(Boolean);
      const cutoff = new Date((starts.length ? Math.min.apply(null, starts) : Date.now() - 60 * DAY) - DAY).toISOString().slice(0, 19).replace('T', ' ');
      const burntP = recs.length ? soft(query(LAYER.burnt, { where: "last_edited >= TIMESTAMP '" + cutoff + "'", outFields: 'OBJECTID,last_edited,data_source,area_ha', orderByFields: 'last_edited DESC', maxAllowableOffset: 0.0005 }), 'burnt areas') : Promise.resolve(null);

      // --- FBAN: refine ESCAD kind from incident_type (shared incident_number), collect QPWS park fires.
      const fban = await fbanP, byNum = new Map(recs.filter(r => r.fire.sourceId).map(r => [r.fire.sourceId, r]));
      const qps = []; let refined = 0;
      for (const f of (fban && fban.features) || []) {
        const p = (f && f.properties) || {}, num = U.clean(p.incident_number), it = U.clean(p.incident_type);
        if (U.clean(p.archived) && !/^(n|no|false|0)$/i.test(p.archived)) continue;
        if (!/QPWS/i.test((p.groupedtype || '') + ' ' + (it || ''))) {
          const r = num && byNum.get(num), k = r && it && mapKind(it); // 'FIRE BUSHFIRE (EXPOSURES)', 'XE BUSHFIRE' -> bushfire
          if (r && (k === 'bushfire' || k === 'grassfire') && r.fire.kind === 'other_veg') { r.fire.kind = k; r.fire.typeLabel = k === 'bushfire' ? 'Bushfire' : 'Grass fire'; refined++; }
          if (r && it) r.fire.extra['Incident type'] = U.titleCase(it);
          continue;
        }
        const c = (f.geometry && f.geometry.coordinates) || [], lon = +c[0], lat = +c[1];
        if (!num || qps.some(o => o.num === num) || !(lat < -9 && lat > -45 && lon > 112 && lon < 160)) continue;
        const j = U.clean(p.jurisdiction);
        qps.push({ p, num, lon, lat, it, uid: 'qld:qpws-' + num, estate: U.clean(U.stripHtml(p.locality)), region: j ? U.titleCase(j) + ' Region' : null, pfh: null });
      }
      const gone = lastQ.filter(o => !qps.some(q => q.uid === o.uid));
      for (const q of qps) {
        if (lastQ.some(o => o.uid === q.uid)) continue;
        const i = gone.findIndex(o => o.estate === q.estate && U.haversineKm(o.lat, o.lon, q.lat, q.lon) <= 1);
        if (i >= 0) q.uid = gone.splice(i, 1)[0].uid;
      }
      if (fban) lastQ = qps.map(q => ({ uid: q.uid, lat: q.lat, lon: q.lon, estate: q.estate }));
      const pfhP = qps.length ? soft(query(LAYER.pfh, { where: "burnstatus IN ('GOING','SAFE')", outFields: 'label,type,general_location,burnstatus,ignitiondate,area_ha', maxAllowableOffset: 0.0005 }), 'QPWS fire history') : Promise.resolve(null);
      const [wpt, wpoly, burnt, pfh] = await Promise.all([wptP, wpolyP, burntP, pfhP]);

      // ParksFireHistory -> QPWS point: polygon within 1 km (inside preferred, then newest ignition). The label prefix
      // ('<estate>/BF/2026/003') must equal the FBAN estate when both exist (old scars of a neighbouring park overlap),
      // and a Going fire only takes a GOING polygon (SAFE ones are older fires on the same estate).
      const pfhs = ((pfh && pfh.features) || []).filter(Boolean).map(f => {
        const p = f.properties || {}, g = okPoly(f.geometry), lbl = U.clean(p.label);
        return g && { g, p, lbl, pre: lbl ? lbl.split('/')[0].trim() : null, t: typeof p.ignitiondate === 'number' ? p.ignitiondate - H10 : null };
      }).filter(Boolean);
      for (const q of qps) {
        let bs = -Infinity;
        for (const x of pfhs) {
          if (/going/i.test(q.p.currentstatus || '') && !/going/i.test(x.p.burnstatus || '')) continue;
          if (q.estate && x.pre && normName(q.estate) !== normName(x.pre)) continue;
          const d = distKm([q.lon, q.lat], x.g);
          const s = d === 0 ? (x.t || 0) : d <= 1 ? -1e15 - d : -Infinity;
          if (s > bs) { bs = s; q.pfh = x; }
        }
      }
      // De-duplicate against ESCAD: same incident number, else the nearest ESCAD incident within ~1 km (1.5 km: the two
      // agencies' points for one fire differ by up to ~1 km) of the QPWS point or its mapped perimeter, dispatched on the
      // same Brisbane day as the QPWS ignition, record creation or last update (e.g. Paddock #2 / Lawn Hill: 13 min apart).
      // Duplicates stay as the ESCAD record (official) and only note the QPWS number (+ perimeter if ESCAD has none).
      let merged = 0;
      for (const q of qps) {
        const times = [q.pfh && q.pfh.t, q.p.created_date, q.p.lastupdate].filter(t => typeof t === 'number').map(qday);
        let dup = byNum.get(q.num) || null, bd = 1.5;
        if (!dup) for (const r of recs) {
          const t = r.start || Date.parse(r.fire.updated);
          if (r.own || !t || !times.includes(qday(t))) continue;
          let d = U.haversineKm(q.lat, q.lon, r.fire.lat, r.fire.lon);
          if (d > bd && q.pfh) d = Math.min(d, distKm([r.fire.lon, r.fire.lat], q.pfh.g));
          if (d <= bd) { dup = r; bd = d; }
        }
        if (dup) {
          const ex = dup.fire.extra; ex['QPWS incident number'] = ex['QPWS incident number'] ? ex['QPWS incident number'] + ', ' + q.num : q.num;
          ex['QPWS status'] = ex['QPWS status'] || U.clean(q.p.currentstatus); // may differ, e.g. ESCAD Patrolled vs QPWS Going
          dup.qp = dup.qp || q; merged++; continue;
        }
        const x = q.pfh, kind = (x && (qpwsKind(x.p.type) || qpwsKind(x.lbl && x.lbl.split('/')[1]))) || qpwsKind(q.it) || 'other_veg';
        const gl = x && U.clean(String(x.p.general_location || '').replace(/\s+/g, ' '));
        const place = q.estate || (x && x.pre) || null;
        recs.push({
          own: true, qp: q, start: x ? x.t : null, keys: matchKeys({ Locality: q.estate, Location: x && x.pre }), warns: [], burnt: [],
          place: place && place.replace(/\s*\(Cape York Peninsula Aboriginal Land\)/i, ''), region: q.region,
          fire: {
            uid: q.uid, state: 'QLD', source: 'QPWS', sourceId: q.num, name: null, kind,
            typeLabel: kind === 'planned' ? 'Planned burn' : kind === 'bushfire' ? 'Wildfire' : (q.it || 'QPWS incident'),
            status: mapStatus(q.p.currentstatus), statusLabel: U.clean(q.p.currentstatus),
            alert: null, alertLabel: null, sizeHa: null, lat: q.lat, lon: q.lon, geometry: null, warningGeometry: null,
            location: q.estate || gl, lga: null, agency: 'Queensland Parks and Wildlife Service', resources: null, resourcesLabel: null,
            started: x ? U.toISO(x.t) : null, updated: U.toISO(q.p.lastupdate), url: null, headline: null, body: null,
            extra: { 'Data source': 'QFD fire behaviour layer (unofficial public layer)', 'Incident number': q.num, Region: q.region,
              'QPWS fire record': x && x.lbl, 'Location detail': q.estate ? gl : null },
          },
        });
      }

      // --- Warnings. The points layer is the authoritative list (the polygon layer can keep stale areas, e.g. a
      // cancelled warning lingered there for 10 days); polygons only add geometry. Fall back to polygons if points fail.
      const polyById = new Map(((wpoly && wpoly.features) || []).map(f => [f.properties && f.properties.UniqueID, f]));
      const master = ((wpt ? wpt.features : wpoly && wpoly.features) || []).filter(Boolean);
      const warnings = [];
      for (const f of master) {
        const p = f.properties || {}, id = U.clean(p.UniqueID);
        if (!id || /^other$/i.test(p.EventType || '')) continue; // EventType Other = non-fire hazard
        const pf = polyById.get(id);
        const area = okPoly(pf ? pf.geometry : f.geometry);
        const pt = (f.geometry && f.geometry.type === 'Point') ? f.geometry.coordinates : U.centroid(area);
        const alert = mapAlert(p.WarningLevel, p.CallToAction);
        if (!pt || !alert) continue; // no location, or a cancellation (not a current warning)
        const title = U.clean(p.WarningTitle);
        warnings.push({
          id, p, area, pt, title, time: p.ModifiedDate || null, alert,
          mid: U.clean(p.MasterIncidentNum), hrb: /hazard reduction|planned burn|permitted burn/i.test((p.CallToAction || '') + ' ' + (title || '')),
          hay: words([title, p.WarningArea, p.Header].join(' ')),
          body: U.clean(U.stripHtml(String(p.WarningText || p.Header || '').replace(/\r\n?/g, '\n'))),
        });
      }
      // Link each warning to ONE incident. Candidates: inside the warning polygon or within 5 km of the warning point,
      // or named in the warning text (locality / road) within 30 km. Incidents created after the warning was last issued
      // cannot be its subject. Score: text match > geography > HRB-vs-planned type match > active status > distance.
      const unlinked = [];
      for (const w of warnings) {
        let best = null, bestScore = -Infinity;
        for (const r of recs) {
          const fr = r.fire;
          if (w.mid && w.mid === fr.sourceId) { best = r; break; }
          if (r.start && w.time && r.start > w.time + 10 * 60e3) continue;
          const d = U.haversineKm(fr.lat, fr.lon, w.pt[1], w.pt[0]);
          const geo = (w.area && U.pointInGeom([fr.lon, fr.lat], w.area)) || d <= 5;
          const named = r.keys.some(k => w.hay.includes(k));
          if (!geo && !(named && d <= 30)) continue;
          const s = (named ? 4 : 0) + (geo ? 3 : 0) + ((fr.kind === 'planned') === w.hrb ? 2 : 0) +
            (fr.status === 'out_of_control' ? 1 : fr.status === 'being_controlled' ? 0.5 : 0) - d / 100 - (r.own ? 1.5 : 0); // QFD warnings: prefer QFD incidents
          if (s > bestScore) { best = r; bestScore = s; }
        }
        if (best) best.warns.push(w); else unlinked.push(w);
      }

      // --- Burnt areas: each polygon goes to the nearest incident whose point is inside it or within 2 km, provided the
      // polygon was edited no earlier than a day before the incident started (older polygons are earlier fires/burns).
      const polys = ((burnt && burnt.features) || []).filter(Boolean).map(f => ({ g: okPoly(f.geometry), p: f.properties || {} })).filter(x => x.g);
      for (const x of polys) {
        let lo = [180, 90], hi = [-180, -90];
        polyList(x.g).forEach(poly => poly[0].forEach(c => { lo = [Math.min(lo[0], c[0]), Math.min(lo[1], c[1])]; hi = [Math.max(hi[0], c[0]), Math.max(hi[1], c[1])]; }));
        let best = null, bd = 2.0001;
        for (const r of recs) {
          const fr = r.fire;
          if (r.own && r.qp.pfh) continue; // QPWS fire already has its own perimeter: leave QFD polygons to QFD incidents
          if (fr.lon < lo[0] - 0.05 || fr.lon > hi[0] + 0.05 || fr.lat < lo[1] - 0.05 || fr.lat > hi[1] + 0.05) continue;
          if (r.start && x.p.last_edited && x.p.last_edited < r.start - DAY) continue;
          const d = distKm([fr.lon, fr.lat], x.g);
          if (d < bd) { best = r; bd = d; }
        }
        if (best) best.burnt.push(x);
      }

      const fires = [];
      for (const r of recs) {
        const fr = r.fire;
        if (r.warns.length) {
          r.warns.sort((a, b) => (ALERT_RANK[b.alert] || 0) - (ALERT_RANK[a.alert] || 0) || (a.p.WarningLevelSort || 99) - (b.p.WarningLevelSort || 99) || (b.time || 0) - (a.time || 0));
          const w = r.warns[0];
          Object.assign(fr, { alert: w.alert, alertLabel: U.clean(w.p.WarningLevel), headline: w.title, body: w.body, warningGeometry: w.area });
          if (w.time && (!fr.updated || w.time > Date.parse(fr.updated))) fr.updated = U.toISO(w.time);
          Object.assign(fr.extra, { 'Warning': U.clean(w.p.CallToAction), 'Warning area': U.clean(w.p.WarningArea), 'Warning ID': w.id, 'Warning issued': U.toISO(w.time) });
          if (r.warns.length > 1) fr.extra['Other warnings'] = r.warns.slice(1).map(x => x.title || x.id).join(' | ');
          if (!r.place && w.title) r.place = (w.title.split(' - ')[1] || '').trim() || null; // e.g. 'Wallangarra to Ballandean'
        }
        const px = r.qp && r.qp.pfh;
        if (px && (r.own || !r.burnt.length)) { // QPWS perimeter: preferred for QPWS fires, fallback for merged ESCAD ones
          fr.geometry = px.g; fr.sizeHa = Math.round((typeof px.p.area_ha === 'number' ? px.p.area_ha : areaHa(px.g)) * 10) / 10;
          fr.extentSource = 'QPWS fire history mapping (daily, may lag)'; fr.extentCaptured = null;
          if (!r.own) fr.extra['QPWS fire record'] = px.lbl;
        } else if (r.burnt.length) {
          // Crews may map overlapping/duplicate polygons: biggest first, skip any whose centroid or most vertices lie in one already kept.
          const kept = [];
          r.burnt.map(x => Object.assign(x, { ha: typeof x.p.area_ha === 'number' ? x.p.area_ha : areaHa(x.g) })).sort((a, b) => b.ha - a.ha).forEach(x => {
            const verts = polyList(x.g).flatMap(poly => poly[0]);
            const inKept = pt => kept.some(k => U.pointInGeom(pt, k.g));
            if (inKept(U.centroid(x.g)) || verts.filter(inKept).length > verts.length / 2) return;
            kept.push(x);
          });
          const coords = kept.flatMap(k => polyList(k.g));
          fr.geometry = coords.length === 1 ? { type: 'Polygon', coordinates: coords[0] } : { type: 'MultiPolygon', coordinates: coords };
          fr.sizeHa = Math.round(kept.reduce((s, k) => s + k.ha, 0) * 10) / 10;
          fr.extentSource = 'QFD operational burnt-area mapping';
          fr.extentCaptured = U.toISO(Math.max.apply(null, kept.map(k => k.p.last_edited || 0)) || null);
          fr.extra['Mapped burnt area'] = kept.length + ' polygon' + (kept.length > 1 ? 's' : '') + ' (' +
            Array.from(new Set(kept.map(k => String(k.p.data_source || '').replace(/\s*-.*$/, '').trim()).filter(Boolean))).join(', ') + ')';
        }
        for (const k of Object.keys(fr.extra)) if (fr.extra[k] == null || fr.extra[k] === '') delete fr.extra[k];
        fr.name = fr.typeLabel + ' – ' + (r.place || (r.region ? r.region.replace(/^\d+[A-Z]?\s+/, '') : 'Queensland'));
        fires.push(fr);
      }

      const warningsOut = unlinked.map(w => ({
        uid: 'qld:' + w.id, state: 'QLD', alert: w.alert, alertLabel: U.clean(w.p.WarningLevel), title: w.title || w.id, body: w.body,
        geometry: w.area || { type: 'Point', coordinates: w.pt.slice(0, 2) }, updated: U.toISO(w.time), url: null,
      }));
      return {
        fires, warnings: warningsOut,
        meta: {
          fetchedAt: new Date().toISOString(), feedUpdated: U.toISO(feedTime || null),
          counts: { incidents: (inc.features || []).length, fires: fires.length, dropped, kindRefinedByFban: refined,
            qpws: { listed: qps.length, added: qps.length - merged, mergedWithEscad: merged, withPerimeter: qps.filter(q => q.pfh).length }, warnings: warnings.length, warningsLinked: warnings.length - unlinked.length, warningsUnlinked: unlinked.length, burntPolygons: polys.length, firesWithPolygon: fires.filter(f => f.geometry).length },
          errors,
        },
      };
    },
  });
})();

// ===== adapter-sa.js =====
// South Australia CFS + MFS adapter.
// Primary: data.eso.sa.gov.au WebEOC JSON (every CFS/MFS incident; local report times, status, level, resources).
// Enrichment, all from the CFS GeoHub static mirror (CORS *, query params ignored, Esri JSON in Web Mercator):
//   IMS incidents layer (control authority, street location, CAP sent time), IMS warning points + polygons,
//   and burnt-area polygons with hectares (SACFS_Area_Burnt + SACFS_Bushfires_Current_Season).
(function () {
  const U = AUF.util, TZ = U.TZ.SA;
  const FEED = 'https://data.eso.sa.gov.au/feeds/prod/cfs_current_incidents.json';
  const GH = 'https://cfs-feeds.geohub.sa.gov.au/FL/';
  const IMS_INC = GH + 'IMS_Read/SACFS_and_SAMFS_Incidents_and_Incident_Updates/FeatureServer/1/query';
  const WARN = [GH + 'IMS_Read/SACFS_and_SAMFS_Warnings/FeatureServer/0/query', GH + 'IMS_Read/SACFS_and_SAMFS_Warnings/FeatureServer/1/query'];
  const BURNT = [GH + 'CFS_Incident_Read/SACFS_Area_Burnt/FeatureServer/0/query', GH + 'CFS_Incident_Read/SACFS_Bushfires_Current_Season/FeatureServer/0/query'];
  const BURNT_TTL = 10 * 60e3;   // the mirror only refreshes these about every 30 min
  const RANK = { advice: 1, watch_act: 2, emergency: 3 };

  // Types mix old CRIIMSON title case ('Scrub and Grass Fire', 'Grain/Crop Fire') and WebEOC upper case
  // ('BURN OFF', 'BURNOFF PRESCRIBED', 'RUBBISH OR WASTE'). Burn-offs are private/agency planned burns.
  // Anything else (building, vehicle, rubbish, dump, incinerator, fence, BBQ, smoke checks, alarms...) returns null and is dropped.
  // CFS site type list also has 'Controlled Burn Off' and 'Investigate Burnoff' (both kept as planned burns).
  function kindOf(t) {
    t = String(t || '').toLowerCase();
    if (/burn ?off|prescribed|planned burn|hazard reduction|fuel reduction/.test(t)) return 'planned';
    if (/scrub|forest|\bbush|vegetation|wildfire|plantation|mallee|heath/.test(t)) return 'bushfire';
    if (/grass|crop|grain|stubble|pasture|cereal/.test(t)) return 'grassfire';
    if (/tree fire|hay ?stack/.test(t)) return 'other_veg';
    return null;
  }
  // SA vocabulary: Going -> out_of_control; Contained -> being_controlled; Controlled / Safe / Completed -> under_control.
  function statusOf(s) {
    s = String(s || '').toLowerCase();
    if (/going|not yet|out of control|uncontrol|respond/.test(s)) return 'out_of_control';
    if (/contain|being controlled/.test(s)) return 'being_controlled';
    if (/control|safe|complete|patrol|extinguish|closed/.test(s)) return 'under_control';
    return 'unknown';
  }
  function alertOf(s) {
    s = String(s || '').toLowerCase();
    return /emergency/.test(s) ? 'emergency' : /watch/.test(s) ? 'watch_act' : /advice/.test(s) ? 'advice' : null;
  }
  const METRO = { N: 'North', S: 'South', E: 'East', W: 'West', C: 'Central' };
  const regionOf = (r) => !r ? null : /^R\d$/.test(r) ? 'CFS Region ' + r.slice(1) : /^METR[NSEWC]$/.test(r) ? 'MFS Metro ' + METRO[r[4]] : r;
  const fmtId = (id) => /^F\d{10}$/.test(id) ? `F-${id.slice(1, 7)}-${id.slice(7)}` : id;
  const https = (u) => /^https:\/\//.test(u || '') ? u : null;
  const tc = (s) => s && U.titleCase(s).replace(/(\d)([a-z])\b/g, (m, d, c) => d + c.toUpperCase());   // '37b' -> '37B'

  // Esri JSON -> GeoJSON. Mirror geometries are Web Mercator; Esri outer rings are clockwise, holes anticlockwise.
  const D = 180 / Math.PI, R = 6378137;
  function esriGeom(g, merc) {
    if (!g) return null;
    const ll = merc ? (c) => [+(c[0] / R * D).toFixed(5), +((2 * Math.atan(Math.exp(c[1] / R)) - Math.PI / 2) * D).toFixed(5)] : (c) => [+(+c[0]).toFixed(5), +(+c[1]).toFixed(5)];
    if (g.x != null && g.y != null) { const p = ll([g.x, g.y]); return p.every(isFinite) ? { type: 'Point', coordinates: p } : null; }
    if (!Array.isArray(g.rings) || !g.rings.length) return null;
    const polys = [];
    for (const ring of g.rings) {
      if (!ring || ring.length < 4) continue;
      const r = ring.map(ll);
      let a = 0; for (let i = 1; i < ring.length; i++) a += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
      if (a >= 0 || !polys.length) polys.push([r]);
      else (polys.find(p => U.pointInGeom(r[0], { type: 'Polygon', coordinates: p })) || polys[polys.length - 1]).push(r);
    }
    return !polys.length ? null : polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
  }
  function features(fs) {
    if (!fs) return [];
    if (fs.error) throw new Error(fs.error.message || 'ArcGIS error');
    const list = Array.isArray(fs.features) ? fs.features.filter(f => f && typeof f === 'object') : [];
    if (fs.type === 'FeatureCollection') return list.map(f => ({ a: f.properties || {}, g: f.geometry || null }));
    // Esri SR: Web Mercator or lon/lat; any other projection (e.g. SA Lambert 3107 of the source layers) is unusable here.
    const sr = fs.spatialReference || {}, wk = sr.latestWkid || sr.wkid, merc = [102100, 102113, 3857, 900913].includes(wk);
    const geo = merc || !wk || [4326, 4283, 7844].includes(wk);
    return list.map(f => ({ a: f.attributes || {}, g: geo ? esriGeom(f.geometry, merc) : null }));
  }
  const mergePolys = (gs) => {
    const parts = [];
    gs.map(U.polygonsOnly).filter(Boolean).forEach(g => g.type === 'Polygon' ? parts.push(g.coordinates) : parts.push(...g.coordinates));
    return !parts.length ? null : parts.length === 1 ? { type: 'Polygon', coordinates: parts[0] } : { type: 'MultiPolygon', coordinates: parts };
  };

  // TIME BUG: GeoHub IMS / CAP times are Adelaide wall clock labelled +09:30 all year, so in daylight saving their
  // epochs run 1 h fast. The wall-clock part of atom_id ('F2610060034-2026-10-06T10:07:39+09:30') is right, so
  // measure each record's error against it and remove it from every epoch (falls back to a +09:30 wall-clock read).
  function timeFixer(a) {
    const m = /(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?)/.exec(a.atom_id || '');
    const wall = m ? Date.parse(U.localToISO(m[1], TZ)) : NaN;   // atom_id may carry the sent or the last-updated time
    const d = [a.sent, a.updated, a.effective].filter(v => typeof v === 'number')
      .map(v => [0, 3600e3].find(k => Math.abs(v - wall - k) < 2000)).find(k => k != null);
    return (ms) => typeof ms !== 'number' ? null
      : d != null ? U.toISO(ms - d) : U.localToISO(new Date(ms + 9.5 * 3600e3).toISOString().slice(0, 19), TZ);
  }
  // Incident numbers mentioned by a GeoHub record: ident, atom_id and incs ('F-261006-0034 MILLBROOK, 37B (BURN OFF)').
  const incKeys = (a) => new Set((`${a.ident || ''} ${a.atom_id || ''} ${a.incs || ''}`.toUpperCase()
    .replace(/F-(\d{6})-(\d{4})/g, 'F$1$2').match(/F\d{9,11}(?!\d)/g)) || []);

  let burntCache = null;
  async function loadBurnt(errors) {
    if (burntCache && Date.now() - burntCache.t < BURNT_TTL) return burntCache.layers;
    let ok = true;
    const layers = await Promise.all(BURNT.map(u => U.fetchJSON(u).then(features)
      .catch(e => { ok = false; errors.push('burnt area ' + u.split('/')[5] + ': ' + (e.message || e)); return []; })));
    if (ok) burntCache = { t: Date.now(), layers };
    return layers;
  }
  // Burnt-area polygons for a fire: by incident number, else spatially (origin inside, or polygon centroid within 2 km),
  // ignoring polygons last edited well before the fire was reported (earlier scars in the season layer).
  function burntFor(f, layers) {
    const digits = f.sourceId.replace(/\D/g, ''), pt = [f.lon, f.lat], t0 = f.started ? Date.parse(f.started) - 12 * 3600e3 : 0;
    let best = null;
    for (const feats of layers) {
      const m = feats.filter(({ a, g }) => {
        g = U.polygonsOnly(g);
        if (!g || /unburnt/i.test(a.featuretype || '') || (typeof a.editdatetime === 'number' && a.editdatetime < t0)) return false;
        const n = a.incidentnumber != null ? String(a.incidentnumber) : '';
        if (n.length >= 6 && digits.endsWith(n)) return true;
        const c = U.centroid(g);
        return U.pointInGeom(pt, g) || (c && U.haversineKm(f.lat, f.lon, c[1], c[0]) < 2);
      });
      if (!m.length) continue;
      const t = Math.max(...m.map(x => x.a.editdatetime || 0));
      if (!best || t > best.t) best = { m, t };
    }
    if (!best) return null;
    // Earlier captures of a growing fire stay in the layer, so hectares sum only the latest capture (same
    // featuredate + featuretime); the geometry still shows every matched capture.
    const last = best.m.find(x => (x.a.editdatetime || 0) === best.t) || best.m[0];
    const cap = (x) => U.clean(`${x.a.featuredate || ''} ${x.a.featuretime || ''}`) || x;
    const ha = best.m.filter(x => cap(x) === cap(last)).map(x => U.parseHa(x.a.hectares)).filter(v => v != null && v >= 0);
    return { geometry: mergePolys(best.m.map(x => x.g)), sizeHa: ha.length ? +ha.reduce((s, v) => s + v, 0).toFixed(2) : null,
      mapped: U.clean([last.a.featuredate, last.a.featuretime].filter(Boolean).join(' ')) };
  }

  AUF.adapters.push({
    id: 'sa', state: 'SA', label: 'SA Country Fire Service & MFS',
    homepage: 'https://www.cfs.sa.gov.au/warnings-restrictions/warnings/incidents-warnings/',
    // The CFS copyright page prescribes this form: "The Government of South Australia, <title>, sourced on <date>, <URL>".
    get attribution() { return 'The Government of South Australia, SA CFS current incidents and warnings, sourced on ' + new Date().toLocaleDateString('en-AU', { timeZone: 'Australia/Adelaide', day: 'numeric', month: 'long', year: 'numeric' }) + ', ' + FEED + '. CFS website: CC BY 4.0; data.sa.gov.au lists the incident feed as CC BY-NC-ND 4.0'; },
    refreshMs: 120000,
    async load() {
      const errors = [];
      const soft = (p, what) => p.catch(e => { errors.push(what + ': ' + (e && e.message || e)); return null; });
      const [rows, imsInc, wPts, wPoly, burnt] = await Promise.all([
        U.fetchJSON(FEED),   // the retired criimson path served HTML with HTTP 200; a parse error here is fatal on purpose
        soft(U.fetchJSON(IMS_INC), 'IMS incidents'),
        soft(U.fetchJSON(WARN[0]), 'warning points'), soft(U.fetchJSON(WARN[1]), 'warning polygons'), loadBurnt(errors),
      ]);
      if (!Array.isArray(rows)) throw new Error('SA incident feed did not return a JSON array');
      let warnFailed = !wPts || !wPoly;

      const ims = new Map();
      try { features(imsInc).forEach(({ a }) => a.ident && ims.set(a.ident, a)); } catch (e) { errors.push('IMS incidents: ' + e.message); }

      // Group warning points and polygons that belong to the same warning message (attributes merged, first non-empty wins).
      const warns = new Map();
      for (const fs of [wPts, wPoly]) {
        let list = [];
        try { list = features(fs); } catch (e) { warnFailed = true; errors.push('warnings: ' + e.message); }
        for (const { a, g } of list) {
          const k = a.atom_id || a.ident || 'o' + a.objectid, w = warns.get(k) || { k, a: {}, pt: null, polys: [] };
          for (const n in a) if (w.a[n] == null || w.a[n] === '') w.a[n] = a[n];
          if (g && g.type === 'Point') w.pt = g; else if (U.polygonsOnly(g)) w.polys.push(g);
          if (!w.pt && typeof a.lat === 'number' && typeof a.long === 'number') w.pt = { type: 'Point', coordinates: [a.long, a.lat] };
          warns.set(k, w);
        }
      }
      warns.forEach(w => Object.assign(w, { alert: alertOf(w.a.warn_level), keys: incKeys(w.a), fix: timeFixer(w.a) }));
      const wBody = (a) => U.clean([a.cta, a.instruct].map(U.clean).filter(Boolean).map(U.stripHtml).join('\n\n'));
      const applyWarn = (f, w) => {
        w.absorbed = true;
        f.updated = [f.updated, w.fix(w.a.updated) || w.fix(w.a.sent)].filter(Boolean).sort().pop() || null;
        f.extra = Object.assign(f.extra || {}, w.a.cta ? { 'Call to action': w.a.cta } : {}, w.a.expires ? { 'Warning expires': w.fix(w.a.expires) } : {});
        return Object.assign(f, { alert: w.alert, alertLabel: w.a.warn_level, headline: U.clean(w.a.headline) || U.clean(w.a.title),
          body: wBody(w.a) || f.body, warningGeometry: mergePolys(w.polys) });
      };

      const fires = [], seen = new Set(), feedIds = new Set();
      let dropped = 0;
      for (const r of rows) {
        const id = U.clean(r && r.id);
        if (!id) { dropped++; continue; }
        feedIds.add(id);
        const inc = r.incident || {}, loc = r.location || {}, c = loc.coordinates || {}, rep = r.reported || {}, res = r.resources || {};
        const im = ims.get(id) || {};
        const kind = kindOf(inc.type) || (inc.type ? null : kindOf(im.sub_cat || im.event));
        const ok = (la, lo) => la < -9 && la > -45 && lo > 112 && lo < 160;
        let lat = parseFloat(c.lat), lon = parseFloat(c.lon);   // coordinates arrive as strings
        if (!ok(lat, lon)) { lat = +im.lat; lon = +im.long; }
        if (!kind || seen.has(id) || !ok(lat, lon)) { dropped++; continue; }
        seen.add(id);

        // reported.date is DD/MM/YYYY and reported.time HH:MM, both Adelaide wall clock (the reliable SA time source).
        const dm = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(rep.date || '').trim()), tm = /^(\d{1,2}):(\d\d)/.exec(String(rep.time || '').trim());
        const imFix = timeFixer(im), imUpdated = imFix(im.updated) || imFix(im.sent);
        const started = dm && tm ? U.localToISO(`${dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}T${tm[1].padStart(2, '0')}:${tm[2]}`, TZ)
          : imFix(im.effective) || imFix(im.sent);
        // messages[] (incident updates / warnings) come newest first; ids, when present, are YYYYMMDDHHMMSS stamps.
        const msgs = (Array.isArray(r.messages) ? r.messages : []).filter(m => m && typeof m === 'object')
          .sort((x, y) => String(y.id || '').localeCompare(String(x.id || '')));
        const lastMsg = msgs.find(m => m.is_warning !== false && alertOf(m.category));

        // The IMS layer can lag the JSON, so its nicer sub_cat label is only used when it describes the same kind.
        const typeLabel = (kindOf(im.sub_cat) === kind && U.clean(im.sub_cat)) || U.titleCase(U.clean(inc.type)) || U.clean(im.sub_cat) || 'Fire';
        const locality = U.titleCase(U.clean(loc.name) || U.clean(im.inc_name)) || null;
        // Address: incs ('F-261006-0032 MASLIN BEACH, COMMERCIAL RD (BURN OFF)') is fuller than location ('COMMERCIAL, MASLIN BEACH').
        const addr = (s) => U.clean(String(s || '').replace(/^F-?\d{6}-?\d{4}\s*/, '').replace(/\([^)]*\)\s*$/, '').replace(/\bunnamed\b,?/i, '')
          .replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/^[\s,]+|[\s,]+$/g, ''));
        const place = addr(im.incs) || addr(im.location);
        const gr = Number(res.ground) || 0, air = Number(res.aircraft) || 0, hasRes = res.ground != null || res.aircraft != null;
        const f = {
          uid: 'sa:' + id, state: 'SA', source: r.agency === 'MFS' ? 'SA MFS' : 'SA CFS', sourceId: id,
          name: `${typeLabel} – ${locality || fmtId(id)}`, kind, typeLabel,
          status: statusOf(inc.status || im.inc_status), statusLabel: U.clean(inc.status) || U.clean(im.inc_status),
          alert: null, alertLabel: null, sizeHa: null, lat, lon, geometry: null, warningGeometry: null,
          location: tc(place) || locality, lga: null,
          agency: U.clean(im.authority) || (r.agency === 'MFS' ? 'SA Metropolitan Fire Service' : 'SA Country Fire Service'),
          resources: hasRes ? gr + air : null, resourcesLabel: hasRes ? `${gr} ground · ${air} aircraft` : null,
          started, updated: [started, imUpdated].filter(Boolean).sort().pop() || null,
          url: https((msgs.find(m => https(m.url)) || {}).url),
          headline: null, body: U.clean(U.stripHtml(im.instruct)),
          extra: { 'Incident number': fmtId(id),
            'Incident level': U.clean(inc.level) ? String(inc.level).replace(/^L/i, 'Level ') : (im.inc_level ? 'Level ' + im.inc_level : null),
            'Fire ban district': U.titleCase(U.clean(loc.fbd) || U.clean(im.fbd)), 'Region': regionOf(U.clean(loc.region)),
            'Incident updates': msgs.length || null },
        };

        // Alert: active GeoHub warnings naming this incident (highest level wins), else the IMS incident's own level.
        // messages[] keeps superseded warnings, so it is only used when the warning layers could not be loaded,
        // and never for an incident that is already under control.
        const linked = [...warns.values()].filter(w => w.keys.has(id) && w.alert).sort((x, y) => RANK[y.alert] - RANK[x.alert]);
        linked.forEach(w => { w.linked = f.uid; if (!w.polys.length) w.absorbed = true; });   // point-only extras add nothing
        const useMsg = warnFailed && lastMsg && f.status !== 'under_control';
        if (linked.length) applyWarn(f, linked[0]);
        else if (alertOf(im.warn_level)) Object.assign(f, { alert: alertOf(im.warn_level), alertLabel: im.warn_level, headline: U.clean(im.headline) });
        else if (useMsg) Object.assign(f, { alert: alertOf(lastMsg.category), alertLabel: lastMsg.category, headline: U.clean(lastMsg.warning_type) || U.clean(lastMsg.title) });
        if (lastMsg && !(useMsg && f.alertLabel === lastMsg.category)) f.extra['Latest warning message'] = [lastMsg.category, U.clean(lastMsg.warning_type)].filter(Boolean).join(': ');

        const b = burntFor(f, burnt);
        if (b && b.geometry) Object.assign(f, { geometry: b.geometry, sizeHa: b.sizeHa }, b.mapped ? { extra: Object.assign(f.extra, { 'Area mapped': b.mapped }) } : {});
        fires.push(f);
      }

      // Warnings without an incident number: tie a fire-warning polygon to the fire whose origin it contains.
      for (const w of warns.values()) {
        if (w.keys.size || !w.alert || !w.polys.length) continue;
        const g = mergePolys(w.polys), f = fires.find(x => !x.alert && U.pointInGeom([x.lon, x.lat], g));
        if (f) applyWarn(f, w);
      }
      fires.forEach(f => { for (const k in f.extra) if (f.extra[k] == null || f.extra[k] === '') delete f.extra[k]; });
      // Remaining warnings: unlinked ones, plus lower-level linked warnings that carry their own area polygon (fireUid set).
      // Warnings about dropped non-vegetation incidents and non-fire hazards (e.g. hazmat) are skipped.
      const warnings = [];
      for (const w of warns.values()) {
        if (w.absorbed || !w.alert || (w.a.cat && !/fire|burn/i.test(w.a.cat))) continue;
        if (!w.linked && [...w.keys].some(k => feedIds.has(k))) continue;
        const geometry = mergePolys(w.polys) || w.pt;
        if (geometry) warnings.push({ uid: 'sa:w:' + w.k, state: 'SA', alert: w.alert, alertLabel: w.a.warn_level, fireUid: w.linked || null,
          title: U.clean(w.a.title) || U.clean(w.a.headline) || U.titleCase(U.clean(w.a.inc_name)) || 'SA warning',
          body: wBody(w.a), geometry, updated: w.fix(w.a.updated) || w.fix(w.a.sent), url: https(w.a.web) });
      }

      return { fires, warnings, meta: { fetchedAt: new Date().toISOString(), errors,
        counts: { feed: rows.length, fires: fires.length, dropped, imsIncidents: ims.size, warnings: warns.size, unlinkedWarnings: warnings.length,
          burntPolygons: burnt.reduce((s, l) => s + l.length, 0) } } };
    },
  });
})();

// ===== adapter-tas.js =====
// Tasmania Fire Service adapter.
// Incidents: TFS 'Alerts' AGOL layer (primary) + legacy bfKml (first-report time, nicer locality; full fallback).
// Perimeters: TFS 'Burnt_Area'. Planned burns: TFS 'Fuel_Reduction_Program' (What's Burning Now).
// Warnings: theLIST EmergencyManagementPublic 72 (TasALERT warning points) + 81 (warning polygons).
(function () {
  const U = AUF.util, TZ = U.TZ.TAS;
  const AGOL = 'https://services6.arcgis.com/OWiNqVszgclESSTd/ArcGIS/rest/services/';
  const LIST = 'https://services.thelist.tas.gov.au/arcgis/rest/services/Public/EmergencyManagementPublic/MapServer/';
  const KML = 'https://www.fire.tas.gov.au/Show?pageId=bfKml';
  const FRP_ACTIVE = "UPPER(status) LIKE '%BURNING%' OR UPPER(status) LIKE '%PATROL%' OR UPPER(status) LIKE '%GOING%'";

  // Quirk: date fields in the TFS AGOL layers (LastUpdate) and theLIST (EFFECTIVE_FROM_DATE etc.) hold Tasmanian
  // wall-clock time stored as if it were UTC (verified against CAP <sent> and TransferDate, which is true UTC).
  const wallMs = ms => (typeof ms === 'number' && isFinite(ms)) ? U.localToISO(new Date(ms).toISOString().slice(0, 19), TZ) : null;
  // bfKml times: '06-10-2026 7:38 am', local, no zone.
  function kmlTime(s) {
    const m = String(s || '').match(/(\d{1,2})-(\d{1,2})-(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    if (!m) return null;
    let h = +m[4]; if (m[6]) h = h % 12 + (/pm/i.test(m[6]) ? 12 : 0);
    const p = n => String(n).padStart(2, '0');
    return U.localToISO(`${m[3]}-${p(m[2])}-${p(m[1])}T${p(h)}:${m[5]}:00`, TZ);
  }
  const fmtLocal = iso => iso ? new Intl.DateTimeFormat('en-AU', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : null;

  // TFS types. 'VEGETATION FIRE' is TFS's catch-all for bush and grass fires, so it is the contract's ambiguous 'other_veg'
  // (TasALERT labels it 'Bushfire'; typeLabel keeps the raw text).
  function kindOf(type) {
    const t = String(type || '').toUpperCase();
    if (/FUEL REDUCTION|PLANNED|HAZARD REDUCTION|BURN.?OFF|PRESCRIBED|ECOLOGICAL|PERMIT/.test(t)) return 'planned';
    if (/STRUCTURE|BUILDING|VEHICLE|CAR\b|RUBBISH|ALARM|HAZMAT|CHIMNEY|ELECTRICAL|ACCIDENT|RESCUE|HAY/.test(t)) return null;
    if (/GRASS|CROP|STUBBLE|PASTURE/.test(t)) return 'grassfire';
    if (/BUSH|SCRUB|FOREST|HEATH|MOORLAND|PEAT/.test(t)) return 'bushfire';
    if (/VEGETATION/.test(t)) return 'other_veg';
    return null; // anything else (smoke sightings, other incident types) is not a vegetation fire
  }
  // TFS / TasALERT status vocab -> normalized:
  //   Going / Investigating / Advised / Mobilised (TasALERT shows all as Going) / Not (Yet) Under Control / Responding /
  //   Burning Today (FRP) -> out_of_control
  //   Being Controlled / Stop (TasALERT shows it as Being Controlled) -> being_controlled
  //   Under Control / Controlled / Patrol / Safe / Complete -> under_control
  //   Contained -> under_control: unlike SA, TFS uses it AFTER Patrol (seen live: 26040053 went Patrol -> Contained and
  //   was then dropped from the Alerts layer while bfKml kept it), so it must not resurface as an active fire.
  function statusOf(s) {
    const t = String(s || '').trim().toLowerCase();
    if (!t) return 'unknown';
    if (/not (yet )?under control|uncontrolled|out of control|going|investigat|advised|mobilis|responding|burning/.test(t)) return 'out_of_control';
    if (/being controlled|^stop/.test(t)) return 'being_controlled';
    if (/under control|controlled|contained|patrol|safe|complete|mop/.test(t)) return 'under_control';
    return 'unknown';
  }
  // TFS AlertLevel / TasALERT warning type -> AWS level. 'Smoke Alert' and 'No Alert Level' are not AWS levels.
  function alertOf(s) {
    const t = String(s || '').toLowerCase();
    return /emergency/.test(t) ? 'emergency' : /watch/.test(t) ? 'watch_act' : /advice/.test(t) ? 'advice' : null;
  }
  const RANK = { emergency: 3, watch_act: 2, advice: 1 };
  const rank = a => RANK[a] || 0;

  // Join key = TFS IncidentNo '26039715'. TasALERT ids look like '039715-04102026[-85895]' (6-digit number + ddmmyyyy).
  function incKey(v) {
    const s = String(v || '');
    let m = s.match(/(\d{6})-\d{4}(\d{4})/); if (m) return m[2].slice(2) + m[1];
    m = s.match(/\b(\d{8})\b/); return m ? m[1] : null;
  }
  // Geodesic polygon area (TFS Shape__Area is Web Mercator, ~1.9x too large in Tasmania).
  function ringM2(r) {
    const d = Math.PI / 180; let a = 0;
    for (let i = 0; i < r.length - 1; i++) a += (r[i + 1][0] - r[i][0]) * d * (2 + Math.sin(r[i][1] * d) + Math.sin(r[i + 1][1] * d));
    return Math.abs(a * 6378137 * 6378137 / 2);
  }
  function areaHa(g) {
    if (!g) return null;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const m2 = polys.reduce((s, p) => s + ringM2(p[0]) - p.slice(1).reduce((h, r) => h + ringM2(r), 0), 0);
    return Math.round(m2 / 100) / 100;
  }
  function mergePolys(list) {
    const cs = [];
    list.forEach(g => { g = U.polygonsOnly(g); if (g) g.type === 'Polygon' ? cs.push(g.coordinates) : cs.push(...g.coordinates); });
    return !cs.length ? null : cs.length === 1 ? { type: 'Polygon', coordinates: cs[0] } : { type: 'MultiPolygon', coordinates: cs };
  }
  // TasALERT message text arrives with its paragraph breaks squashed ('...Avoid smokeThis is', 'Areas.There is',
  // 'tasalert.comCommunity'). Re-insert line breaks only; the words themselves are left unaltered.
  function unsquash(s, title) {
    if (!s) return null;
    s = U.stripHtml(s);
    if (title && s.startsWith(title) && /^[A-Z]/.test(s.slice(title.length))) s = title + '\n' + s.slice(title.length);
    return s.replace(/([.:!?])(?=[A-Z])/g, '$1\n').replace(/(\.(?:com|au|org|net))(?=[A-Z])/g, '$1\n').replace(/\/(?=[A-Z][a-z]+ )/g, '/\n');
  }

  async function loadKml() {
    const doc = await U.fetchXML(KML);
    const out = {};
    for (const pm of U.els(doc, 'Placemark')) {
      const row = {};
      U.txt(pm, 'description').replace(/<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/gi, (_, k, v) => { row[U.stripHtml(k)] = U.stripHtml(v); });
      // Quirk: bfKml writes <coordinates> as lat,lon (against the KML spec); pick by sign.
      const c = U.txt(pm, 'coordinates').split(',').map(Number);
      const [lat, lon] = c[0] < 0 ? [c[0], c[1]] : [c[1], c[0]];
      const no = U.clean(row['Incident No']) || pm.getAttribute('id');
      if (no && isFinite(lat) && isFinite(lon)) out[no] = { no, name: U.txt(pm, 'name'), row, lat, lon };
    }
    return out;
  }

  AUF.adapters.push({
    id: 'tas', state: 'TAS', label: 'Tasmania Fire Service',
    homepage: 'https://alert.tas.gov.au/',
    attribution: 'Incidents © Tasmania Fire Service (TFS), CC BY 4.0; warnings © State of Tasmania (theLIST, replicated from TasALERT), CC BY 3.0 AU',
    // Required by TFS's data feed conditions (https://www.fire.tas.gov.au/Show?pageId=xmlFeedsHome), shown with the data.
    disclaimer: 'Disclaimer: This information is extracted from the Tasmania Fire Service\'s Fire Incident Response Management (FIRM) system. This information is not necessarily \'real time\' information, but is provided as a general indication of current activity. During outages of the TFS Website members of the public should refer to their ABC Local Radio for bushfire information and updates.',
    disclaimerLink: { text: 'ABC Local Radio', url: 'https://www.abc.net.au/radio/hobart/live/' },
    refreshMs: 120000,
    async load() {
      const errors = [];
      const soft = (label, p) => p.catch(e => { errors.push(label + ': ' + ((e && e.message) || e)); return null; });
      const q = (layer, params) => U.arcgisQuery(layer, params).then(j => { if (!j || j.error || !j.features) throw new Error((j && j.error && j.error.message) || 'bad ArcGIS response'); return j.features; });
      const [alerts, burnt, frpPts, frpAreas, wPts, wPolys, kml] = await Promise.all([
        soft('TFS Alerts', q(AGOL + 'Alerts/FeatureServer/0', { outFields: 'IncidentNo,Name,Status,AlertLevel,Type,LastUpdate', geometryPrecision: 5 })),
        soft('TFS Burnt_Area', q(AGOL + 'Burnt_Area/FeatureServer/0', { outFields: 'IncidentNo', geometryPrecision: 6, maxAllowableOffset: 0.00005 })),
        soft('TFS Fuel_Reduction_Program', q(AGOL + 'Fuel_Reduction_Program/FeatureServer/0', { where: FRP_ACTIVE, outFields: 'objectid,fmu_name,agn_name,fmu_ar_ha,fmu_obj,fmu_sp_obj,pub_number,status', geometryPrecision: 5 })),
        soft('TFS Fuel_Reduction_Program areas', q(AGOL + 'Fuel_Reduction_Program/FeatureServer/1', { where: FRP_ACTIVE, outFields: 'fmu_name,agn_name', geometryPrecision: 5, maxAllowableOffset: 0.0005 })),
        soft('theLIST TasAlert warnings', q(LIST + '72', { outFields: 'OBJECTID,ALERT_TYPE,ALERT_SUMMARY,AREA_DESCRIPTION,FULL_DESCRIPTION,IDENTIFIER,EVENT,TASALERT_LINK,EFFECTIVE_FROM_DATE,EXPIRES_DATE', geometryPrecision: 5 })),
        soft('theLIST TasAlert warning polygons', q(LIST + '81', { outFields: 'OBJECTID,NAME,TITLE,TYPE,INCIDENT_NUMBER,INCIDENT_LEVEL,URL,UPDATED,ISSUED', geometryPrecision: 5, maxAllowableOffset: 0.0002 })),
        soft('TFS bfKml', loadKml()),
      ]);
      if (!alerts && !kml) throw new Error('TFS incident feeds unavailable: ' + errors.join('; '));

      // Incidents: Alerts layer, plus bfKml records it lacks (seen live: a 'Contained' fire in bfKml but not in Alerts).
      const incs = (alerts || []).map(f => { const p = f.properties || {}; return { no: U.clean(p.IncidentNo), name: U.clean(p.Name), status: U.clean(p.Status), level: U.clean(p.AlertLevel), type: U.clean(p.Type), updated: wallMs(p.LastUpdate), raw: p.LastUpdate, pt: U.firstPoint(f.geometry) }; });
      const seen = new Set(incs.map(i => i.no));
      Object.values(kml || {}).forEach(k => { if (!seen.has(k.no)) incs.push({ no: k.no, name: U.titleCase(k.name), status: k.row.Status, level: k.row['Alert Level'], type: k.row.Type, pt: [k.lon, k.lat],
        // bfKml 'Last Update' is just the first-report time (identical on every record seen), so it is not used as 'updated'.
        updated: k.row['Last Update'] !== k.row['First Report'] ? kmlTime(k.row['Last Update']) : null }); });

      // Burnt areas by incident (several polygons per incident are merged).
      const burntBy = {};
      (burnt || []).forEach(f => { const k = U.clean(f.properties && f.properties.IncidentNo); if (k && f.geometry) (burntBy[k] = burntBy[k] || []).push(f.geometry); });

      // Warnings (points carry the text, polygons the area). Drop expired ones; replication can lag.
      // theLIST OBJECTIDs change on every replication, so ids come from TasALERT identifiers/numbers.
      const now = Date.now(), warns = [];
      (wPts || []).forEach(f => {
        const p = f.properties || {}, exp = wallMs(p.EXPIRES_DATE);
        if (exp && Date.parse(exp) < now) return;
        const label = U.clean(p.ALERT_TYPE) || U.clean(p.EVENT), id = U.clean(p.IDENTIFIER) || 'p' + p.OBJECTID;
        if (warns.some(w => w.id === id)) return; // same message replicated twice
        warns.push({ id, key: incKey(p.IDENTIFIER), url: U.clean(p.TASALERT_LINK), alert: alertOf(label), alertLabel: label,
          title: U.clean(p.ALERT_SUMMARY), body: unsquash(p.FULL_DESCRIPTION, U.clean(p.ALERT_SUMMARY)), area: U.clean(p.AREA_DESCRIPTION), updated: wallMs(p.EFFECTIVE_FROM_DATE), expires: exp,
          point: f.geometry, polys: [], text: [p.ALERT_TYPE, p.EVENT, p.ALERT_SUMMARY].join(' ') });
      });
      (wPolys || []).forEach(f => {
        const p = f.properties || {}, key = incKey(p.INCIDENT_NUMBER), url = U.clean(p.URL);
        const w = warns.find(x => (key && x.key === key) || (url && x.url === url));
        if (w) { w.polys.push(f.geometry); return; }
        const label = U.clean(p.INCIDENT_LEVEL);
        warns.push({ id: key || url || 'g' + p.OBJECTID, key, url, alert: alertOf(label), alertLabel: label, title: U.clean(p.TITLE) || U.clean(p.NAME), body: null,
          updated: wallMs(p.UPDATED || p.ISSUED), point: null, polys: [f.geometry], text: [p.TYPE, p.TITLE, p.NAME, label].join(' ') });
      });

      // Active fuel-reduction burns (What's Burning Now); polygons joined by unit name + land manager.
      const frpArea = {};
      (frpAreas || []).forEach(f => { const p = f.properties || {}; frpArea[p.fmu_name + '|' + p.agn_name] = f.geometry; });
      const frp = (frpPts || []).filter(f => f.geometry).map(f => ({ p: f.properties || {}, pt: U.firstPoint(f.geometry), area: frpArea[(f.properties || {}).fmu_name + '|' + (f.properties || {}).agn_name] || null })).filter(b => b.pt);
      const frpExtra = (p) => ({ 'Burn unit': U.clean(p.fmu_name), 'Land manager': U.clean(p.agn_name), 'Burn objective': U.clean(p.fmu_sp_obj) || U.clean(p.fmu_obj),
        'Burn unit area (ha)': p.fmu_ar_ha != null ? p.fmu_ar_ha : null, 'Burn program status': U.clean(p.status), 'Public contact': U.clean(p.pub_number) });

      const fires = [], dropped = new Set();
      for (const i of incs) {
        const kind = kindOf(i.type), k = kml && kml[i.no], row = (k && k.row) || {};
        if (i.no && !kind) dropped.add(i.no);
        const pt = [i.pt, k && [k.lon, k.lat]].find(c => c && isFinite(c[0]) && isFinite(c[1]));
        if (!i.no || !kind || !pt) continue;
        const started = kmlTime(row['First Report']);
        // Guard in case TFS fixes LastUpdate to true UTC: a wall-clock reading would then precede the first report.
        if (started && i.updated && Date.parse(i.updated) < Date.parse(started) - 600e3 && i.raw <= Date.now()) i.updated = U.toISO(i.raw);
        const geometry = mergePolys(burntBy[i.no] || []);
        const typeLabel = i.type ? U.titleCase(i.type) : null;
        const fire = { uid: 'tas:' + i.no, state: 'TAS', source: 'TFS', sourceId: i.no,
          name: U.titleCase(i.name) || `${typeLabel || 'Fire'} – ${k ? U.titleCase(k.name) : 'Tasmania'}`,
          kind, typeLabel, status: statusOf(i.status), statusLabel: i.status ? i.status.trim() : null,
          alert: alertOf(i.level), alertLabel: i.level && !/^no alert/i.test(i.level) ? i.level : null,
          sizeHa: geometry ? areaHa(geometry) : null, lat: pt[1], lon: pt[0], geometry, warningGeometry: null,
          location: k ? U.titleCase(k.name) : null, lga: null, agency: U.clean(row.Agency) || 'Tasmania Fire Service',
          resources: null, resourcesLabel: null, started, updated: i.updated, url: null,
          headline: null, body: null, extra: { 'Incident number': i.no } };
        // Linked warnings: highest level wins the headline/body; all polygons are merged.
        const linked = warns.filter(w => w.key === i.no);
        linked.sort((a, b) => rank(b.alert) - rank(a.alert));
        if (linked.length) {
          const w = linked[0];
          linked.forEach(x => { x.used = true; });
          if (rank(w.alert) > rank(fire.alert)) { fire.alert = w.alert; fire.alertLabel = w.alertLabel; }
          else if (!fire.alertLabel) fire.alertLabel = w.alertLabel; // e.g. 'Smoke Alert' (not an AWS level, alert stays null)
          Object.assign(fire, { headline: w.title, body: w.body, url: w.url, warningGeometry: mergePolys(linked.flatMap(x => x.polys)) });
          if (w.area) fire.extra['Warning area'] = w.area;
          if (w.expires) fire.extra['Warning expires'] = fmtLocal(w.expires);
        }
        // A TFS fuel-reduction incident is usually one What's Burning Now unit: enrich it (point inside unit, else nearest <= 1 km).
        if (kind === 'planned' && frp.length) {
          let m = frp.find(b => !b.used && b.area && U.pointInGeom(pt, b.area));
          if (!m) { const near = frp.filter(b => !b.used).map(b => ({ b, d: U.haversineKm(fire.lat, fire.lon, b.pt[1], b.pt[0]) })).sort((a, b) => a.d - b.d)[0]; if (near && near.d <= 1) m = near.b; }
          if (m) { m.used = true; Object.assign(fire.extra, frpExtra(m.p)); }
        }
        fires.push(fire);
      }

      // What's Burning Now units burning/patrolled without a TFS incident -> planned burns of their own.
      const slugs = new Set();
      frp.filter(b => !b.used).forEach(b => {
        const p = b.p; let slug = String(p.fmu_name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || String(p.objectid);
        if (slugs.has(slug)) slug += '-' + p.objectid; slugs.add(slug);
        const geometry = U.polygonsOnly(b.area);
        fires.push({ uid: 'tas:frp-' + slug, state: 'TAS', source: 'TFS', sourceId: null, name: U.clean(p.fmu_name) || 'Fuel Reduction Burn',
          kind: 'planned', typeLabel: 'Fuel Reduction Burn', status: statusOf(p.status), statusLabel: U.clean(p.status), alert: null, alertLabel: null,
          // sizeHa stays null: fmu_ar_ha / the unit polygon are the PLANNED unit (up to ~8000 ha), not the area burnt so far.
          sizeHa: null, lat: b.pt[1], lon: b.pt[0], geometry, warningGeometry: null,
          location: null, lga: null, agency: U.clean(p.agn_name), resources: null, resourcesLabel: null, started: null, updated: null,
          url: 'https://www.fire.tas.gov.au/Show?pageId=colWhatsBurningNow', headline: null, body: null, extra: frpExtra(p) });
      });

      // Fire-related warnings that could not be tied to a vegetation fire (skip ones tied to dropped structure fires etc.).
      const warnings = warns.filter(w => !w.used && !(w.key && dropped.has(w.key)) && /fire|burn|smoke/i.test(w.text)).map(w => ({
        uid: 'tas:w-' + w.id.replace(/^https?:\/\/[^?]*\?id=/, ''), state: 'TAS', alert: w.alert, alertLabel: w.alertLabel, title: w.title || w.alertLabel || 'TasALERT warning', body: w.body,
        geometry: mergePolys(w.polys) || (w.point && w.point.type === 'Point' ? w.point : null), updated: w.updated, url: w.url }));

      fires.forEach(f => { Object.keys(f.extra).forEach(k => { if (f.extra[k] == null) delete f.extra[k]; }); });
      const counts = { incidents: incs.length, fires: fires.length, frp: (frpPts || []).length, warnings: (wPts || []).length + (wPolys || []).length, unlinkedWarnings: warnings.length, dropped: dropped.size };
      return { fires, warnings, meta: { fetchedAt: new Date().toISOString(), counts, errors } };
    }
  });
})();

// ===== adapter-vic.js =====
// Victoria: VicEmergency OSOM GeoJSON (incidents + warnings + DEECA burn areas), enriched with the public
// FFMVic ArcGIS layers (DEECA cause/district/region, planned burns in progress/patrol and their boundaries).
(function () {
  const U = AUF.util, TZ = U.TZ.VIC, OSOM = 'https://emergency.vic.gov.au/public/osom-geojson.json';
  const FFM = 'https://maps.ffm.vic.gov.au/arcgis/rest/services/', SPA = 'https://emergency.vic.gov.au/respond/#!/';
  // OSOM sourceOrg suffix -> [short source, lead agency]
  const DEECA = ['DEECA', 'Forest Fire Management Victoria (DEECA)'];
  const AGENCY = { CFA: ['CFA', 'Country Fire Authority'], FRV: ['FRV', 'Fire Rescue Victoria'], DEECA, DELWP: DEECA, ESTA: ['Triple Zero Vic', 'Triple Zero Victoria (ESTA)'] };
  const ALERT_RANK = { emergency: 3, watch_act: 2, advice: 1 }, STATUS_RANK = { out_of_control: 3, being_controlled: 2, under_control: 1, unknown: 0 };

  // OSOM mixes 'Z' and '+11:00' and sometimes 7 fractional digits; trim to ms so every browser parses it.
  const iso = (v) => U.toISO(typeof v === 'string' ? v.replace(/(\.\d{3})\d+/, '$1') : v);
  // FFMVic ArcGIS dates are Melbourne wall-clock time stored as if UTC (verified: INC_DATE_TIME is exactly
  // +10h/+11h vs the same incident's OSOM 'created'/'updated'), so re-interpret them in Australia/Melbourne.
  const ffmTime = (ms) => (typeof ms === 'number' ? U.localToISO(new Date(ms).toISOString().slice(0, 19), TZ) : null);
  const norm = (s) => String(s || '').toLowerCase().replace(/\bmt\b/g, 'mount').replace(/[^a-z0-9]+/g, ' ').trim();
  // '4.1Km Nw Of Paradise Beach' -> '4.1 km NW of Paradise Beach'
  const tidyLoc = (s) => U.clean(s) && U.clean(s).replace(/(\d)\s*km\b/gi, '$1 km').replace(/\b[nsew]{1,3}(?= of\b)/gi, (d) => d.toUpperCase()).replace(/\bOf\b/g, 'of');
  const crossBorder = (p) => /^(NSW|SA|ACT|QLD|TAS|NT|WA)\//.test(p.sourceOrg || '') || /^(rfs|cfs)-/.test(p.sourceFeed || '');

  // Vegetation filter on category2 (2026 vocab: Bushfire, Grass Fire, Scrub Fire, Forest Fire, Building Fire,
  // Non Structure Fire, Other, Fire, False Alarm, Total Fire Ban). Generic 'Fire'/'Other' are dropped as non-vegetation.
  function vegKind(type) {
    if (/planned|burn.?off|fuel reduction/i.test(type)) return 'planned';
    if (/grass|crop|stubble|pasture/i.test(type)) return 'grassfire';
    if (/bush|scrub|forest/i.test(type)) return 'bushfire';
    return /vegetation/i.test(type) ? 'other_veg' : null;
  }
  // Status vocab: Responding / Not Yet Under Control / Going -> out_of_control; Being Controlled / Contained /
  // planned burn 'In Progress' -> being_controlled; Under Control (DEECA 'UNDER CONTROL - 1/2') / Safe /
  // Patrolled / Patrol / Complete -> under_control.
  function normStatus(s) {
    s = String(s || '').toLowerCase();
    if (/not yet under control|out of control|going|responding/.test(s)) return 'out_of_control';
    if (/being controlled|contained|in progress/.test(s)) return 'being_controlled';
    if (/under control|controlled|safe|patrol|complete/.test(s)) return 'under_control';
    return 'unknown';
  }
  // VicEmergency warning category1 -> AWS level; 'Community Update' (Community Information) is below Advice -> null.
  function awsLevel(p) {
    const c = String(p.category1 || ''), sev = (p.cap && p.cap.severity) || '';
    if (/emergency|watch|advice/i.test(c)) return /emergency/i.test(c) ? 'emergency' : /watch/i.test(c) ? 'watch_act' : 'advice';
    if (/community|information|update|clear/i.test(c)) return null;
    return sev === 'Extreme' ? 'emergency' : /Severe|Moderate/.test(sev) ? 'watch_act' : sev === 'Minor' ? 'advice' : null;
  }
  // HTML source newlines are just whitespace; one bullet line per list item.
  const htmlText = (h) => U.stripHtml(String(h).replace(/\s*\n\s*/g, ' ').replace(/<\/li>/gi, '').replace(/<li[^>]*>/gi, '\n• ')) || null;

  // Approximate distance (km) from [lon,lat] to a Polygon/MultiPolygon edge; 0 if inside.
  function distToGeom(pt, g) {
    if (!g || U.pointInGeom(pt, g)) return g ? 0 : Infinity;
    const kx = 111.32 * Math.cos(pt[1] * Math.PI / 180), ky = 110.57;
    let best = Infinity;
    for (const r of g.type === 'Polygon' ? g.coordinates : g.coordinates.flat()) {
      for (let i = 1; i < r.length; i++) {
        const ax = (r[i - 1][0] - pt[0]) * kx, ay = (r[i - 1][1] - pt[1]) * ky, dx = (r[i][0] - r[i - 1][0]) * kx, dy = (r[i][1] - r[i - 1][1]) * ky;
        const L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
    return best;
  }
  function mergePolys(list) {
    const parts = list.flatMap((g) => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.coordinates));
    return !parts.length ? null : parts.length === 1 ? { type: 'Polygon', coordinates: parts[0] } : { type: 'MultiPolygon', coordinates: parts };
  }
  const cache = {}; // FFMVic layers change slowly; re-query at most every 10 min to be polite to DEECA's server
  const cached = async (key, fn) => (cache[key] && Date.now() - cache[key].t < 10 * 60e3 ? cache[key] : (cache[key] = { t: Date.now(), v: await fn() })).v;
  async function arcgis(path, params) {
    const fc = await U.arcgisQuery(FFM + path, Object.assign({ geometryPrecision: 5 }, params), { timeout: 12000 }); // optional extras: don't stall VIC
    if (!fc || !Array.isArray(fc.features)) throw new Error(path + ': ' + ((fc && fc.error && fc.error.message) || 'bad response'));
    return fc.features;
  }

  function baseFire(id, o) {
    return Object.assign({ uid: 'vic:' + id, state: 'VIC', alert: null, alertLabel: null, sizeHa: null, geometry: null, warningGeometry: null,
      lga: null, resources: null, resourcesLabel: null, started: null, updated: null, url: null, headline: null, body: null, extra: {} }, o);
  }
  function fromOsom(f) {
    const p = f.properties || {};
    const kind = p.category1 === 'Planned Burn' ? 'planned' : p.category1 === 'Fire' ? vegKind(p.category2 || '') : null;
    const pt = kind && U.firstPoint(f.geometry);
    if (!pt || p.id == null) return null;
    const ag = AGENCY[String(p.sourceOrg || '').split('/')[1]] || ['VicEmergency', null];
    const type = kind === 'planned' ? 'Planned Burn' : p.category2;
    const title = U.clean(p.sourceTitle) || U.clean(p.name), loc = tidyLoc(p.location);
    // DEECA/planned burns carry a real name; CFA/ESTA sourceTitle is usually just the street within 'location'.
    const named = title && !(loc || '').toLowerCase().includes(title.toLowerCase());
    const sizeHa = typeof p.size === 'number' || /^\d/.test(p.size || '') ? U.parseHa(p.size) : null;
    const res = typeof p.resources === 'number' ? p.resources : null;
    const fire = baseFire(p.id, {
      source: ag[0], sourceId: String(p.cfaId || p.sourceId || p.id), // = GA NRT fire_id (DEECA INC_ID / CFA incident no)
      name: named ? title : type + ' – ' + (loc || title || 'Victoria'), kind, typeLabel: type,
      status: normStatus(p.status), statusLabel: U.clean(p.status), sizeHa, lat: pt[1], lon: pt[0], location: loc, agency: ag[1],
      resources: res, resourcesLabel: res == null ? null : res + (res === 1 ? ' vehicle' : ' vehicles'),
      started: iso(p.created), updated: iso(p.updated), url: SPA + 'incident/' + p.id + '/moreinfo', _title: title, geometry: U.polygonsOnly(f.geometry),
    });
    if (sizeHa == null && typeof p.sizeFmt === 'string' && U.clean(p.sizeFmt)) fire.extra['Size class'] = p.sizeFmt; // CFA: Small/Medium/Large
    if (p.cfaId) fire.extra['CFA incident no.'] = String(p.cfaId);
    return fire;
  }

  // Pick the incident a warning is about. VicEmergency's own link (incidentList) first; otherwise the
  // 'Incident Location' text plus proximity to the warning area (warnings carry no incident id in 2026).
  // Returns { fire, strong (incidentList or road-name confirmed), key, cands (text-matched fires) }.
  function linkWarning(p, g, wpt, fires, byId) {
    for (const x of p.incidentList || []) { const f = byId.get(String(x && x.id)); if (f) return { fire: f, strong: true }; }
    const inc = p.incidentFeatures && p.incidentFeatures[0] && p.incidentFeatures[0].properties;
    const locTxt = (inc && inc.location) || ((p.text || '').match(/Incident Location:\s*(.+)/i) || [])[1] || '';
    const key = norm(locTxt.replace(/^.*?\b(?:of|near)\s+/i, '')); // 'East of Carlisle River' -> 'carlisle river'
    const wtext = norm((p.text || '') + ' ' + U.stripHtml(p.webBody || ''));
    const planned = /planned|burn/i.test((p.cap && p.cap.event) || '');
    const scored = fires.filter((f) => planned || f.kind !== 'planned').map((f) => {
      const d = g ? distToGeom([f.lon, f.lat], g) : wpt ? U.haversineKm(wpt[1], wpt[0], f.lat, f.lon) : Infinity;
      const nm = f.name.split(' – ').pop(), parts = [nm.split(' - ')[0], (f.location || '').split(',').pop(), (f.location || '').split(/ of /i).pop()];
      const text = key && (norm(f.name + ' ' + (f.location || '')).includes(key) || parts.some((x) => norm(x).length > 3 && key.includes(norm(x))));
      const street = nm.includes(' - ') ? norm(nm.split(' - ').slice(1).join(' ')) : norm(f._title);
      return { f, d, score: (text ? 1 : 0) + (text && street.length > 3 && wtext.includes(street) ? 2 : 0) };
    }).filter((s) => (s.score ? s.d < 30 : !key && s.d < 3 && s.f.status !== 'under_control')); // no text match -> never guess
    scored.sort((a, b) => b.score - a.score || STATUS_RANK[b.f.status] - STATUS_RANK[a.f.status] || a.d - b.d || (b.f.sizeHa || 0) - (a.f.sizeHa || 0));
    return { fire: scored.length ? scored[0].f : null, strong: !!scored.length && scored[0].score >= 3, key, cands: scored.filter((s) => s.score).map((s) => s.f) };
  }
  function warningInfo(f) {
    const p = f.properties || {}, alert = awsLevel(p), cap = p.cap || {};
    const alertLabel = alert ? p.category1 : U.clean(p.name) || U.clean(p.category1);
    const event = U.clean(cap.event) || 'Fire', locTxt = ((p.text || '').match(/Incident Location:\s*(.+)/i) || [])[1];
    return {
      p, alert, alertLabel, geom: U.polygonsOnly(f.geometry), pt: U.firstPoint(f.geometry),
      headline: U.clean(p.webHeadline) || [alertLabel, event, U.clean(p.action)].filter(Boolean).join(' – '),
      title: [alertLabel, event, U.clean(locTxt) || U.clean(p.location)].filter(Boolean).join(' – '),
      body: (p.webBody && htmlText(p.webBody)) || U.clean(p.text), updated: iso(p.updated || p.created),
      url: SPA + 'warning/' + p.id + '/moreinfo', nextUpdate: ((p.text || '').match(/Next Update:\s*(.+)/i) || [])[1],
    };
  }
  const toWarning = (w, extra) => Object.assign({ uid: 'vic:w:' + w.p.id, state: 'VIC', alert: w.alert, alertLabel: w.alertLabel, title: w.title,
    body: w.body, geometry: w.geom || (w.pt ? { type: 'Point', coordinates: w.pt } : null), updated: w.updated, url: w.url }, extra);

  async function load() {
    const errors = [], counts = { crossBorderDropped: 0, ffmAdded: 0, pbnsAdded: 0 };
    for (const k in cache) if (Date.now() - cache[k].t > 10 * 60e3) delete cache[k]; // drop stale 'pb5:<ids>' entries
    const [osomR, ffmR, ...pbR] = await Promise.allSettled([
      U.fetchJSON(OSOM + '?b=' + Math.floor(Date.now() / 60000)), // per-minute cache-bust: CloudFront hits warmed without Origin lack the CORS header; a minute bucket lets viewers share the cache
      cached('ffm', () => arcgis('ext_incidents_public/MapServer/0', { outFields: 'INC_ID,NAME,Status,Agency,Type,Cause,District,Region,Location,INC_DATE_TIME,LastUpdatedAt,ClosedAt' })),
      ...[[4, 'In Progress'], [1, 'Patrol']].map(([l, stage]) => cached('pbns' + l, () =>
        arcgis('pbns/MapServer/' + l, { outFields: 'EVENTID,BURN_NAME,LOCATION,BURN_TYPE,BURN_NUMBER,BURN_STATUS,BURN_DISTRICT,BURN_REGION' })
          .then((fs) => fs.map((f) => Object.assign(f, { stage }))))),
    ]);
    if (osomR.status !== 'fulfilled') throw new Error('VicEmergency OSOM feed failed: ' + (osomR.reason && osomR.reason.message));
    if (!osomR.value || !Array.isArray(osomR.value.features)) throw new Error('VicEmergency OSOM feed: no features array');
    const feats = osomR.value.features.filter((f) => f && typeof f === 'object');
    counts.osomFeatures = feats.length;

    // 1. Incidents (vegetation fires + planned burns); cross-border NSW RFS / SA CFS items are left to their own adapters.
    const byId = new Map();
    for (const f of feats) {
      const p = f.properties || {}, fire = p.feedType === 'incident' && !crossBorder(p) && fromOsom(f);
      if (p.feedType === 'incident' && crossBorder(p)) counts.crossBorderDropped++;
      if (fire && (!byId.has(fire.uid) || p.cfaId)) byId.set(fire.uid, fire); // prefer the CFA record over a raw ESTA event
    }

    // 2. FFMVic DEECA incidents: add Cause/District/Region; DEECA fires at 'UNDER CONTROL - 2' drop off VicEmergency
    //    but stay public here, so add the not-closed ones as under-control fires.
    if (ffmR.status === 'fulfilled') {
      for (const f of ffmR.value) {
        const a = f.properties || {}, uid = 'vic:' + a.INC_ID, pt = U.firstPoint(f.geometry);
        const extra = { Cause: U.clean(a.Cause), 'DEECA district': U.clean(a.District), 'DEECA region': U.clean(a.Region), 'DEECA status': U.clean(a.Status) };
        if (byId.has(uid)) { Object.assign(byId.get(uid).extra, extra); continue; }
        if (!pt || a.ClosedAt || /safe/i.test(a.Status || '')) continue;
        // A joint fire may already be on VicEmergency under its CFA id: don't add a second marker for it.
        if ([...byId.values()].some((x) => x.kind !== 'planned' && U.haversineKm(pt[1], pt[0], x.lat, x.lon) < 2)) continue;
        const fire = baseFire(a.INC_ID, { source: 'DEECA', sourceId: String(a.INC_ID), name: U.clean(a.NAME) || 'Bushfire – ' + (a.Location || 'Victoria'),
          kind: vegKind(a.Type || '') || 'other_veg', typeLabel: U.clean(a.Type), status: normStatus(a.Status), statusLabel: U.titleCase(U.clean(a.Status)),
          lat: pt[1], lon: pt[0], location: tidyLoc(a.Location), agency: a.Agency === 'FFMVic' ? DEECA[1] : U.clean(a.Agency),
          started: ffmTime(a.INC_DATE_TIME), updated: ffmTime(a.LastUpdatedAt), _title: U.clean(a.NAME) });
        fire.extra = Object.assign(extra, { 'Listed by': 'FFMVic (no longer on VicEmergency)' });
        byId.set(uid, fire); counts.ffmAdded++;
      }
    } else errors.push('FFMVic incidents: ' + (ffmR.reason && ffmR.reason.message));

    // 3. Planned burns in progress / on patrol (PBNS). Joined to OSOM planned burns by EVENTID.
    pbR.forEach((r, i) => {
      if (r.status !== 'fulfilled') return errors.push('FFMVic planned burns (' + ['In Progress', 'Patrol'][i] + '): ' + (r.reason && r.reason.message));
      for (const f of r.value) {
        const a = f.properties || {}, uid = 'vic:' + a.EVENTID, pt = U.firstPoint(f.geometry);
        const extra = { 'Burn type': U.titleCase(U.clean(a.BURN_TYPE)), 'Burn number': U.clean(a.BURN_NUMBER), 'DEECA district': U.clean(a.BURN_DISTRICT),
          'DEECA region': U.clean(a.BURN_REGION), 'DEECA status': U.clean(a.BURN_STATUS) };
        if (byId.has(uid)) { Object.assign(byId.get(uid).extra, extra); continue; }
        if (!pt || a.EVENTID == null || /mulch|slash|mow/i.test(a.BURN_TYPE || '')) continue; // PBNS also lists non-burning treatments
        const name = U.clean(a.BURN_NAME) || 'Planned Burn – ' + (a.LOCATION || 'Victoria');
        byId.set(uid, baseFire(a.EVENTID, { source: 'DEECA', sourceId: String(a.EVENTID), name, kind: 'planned',
          typeLabel: 'Planned Burn' + (a.BURN_TYPE ? ' – ' + U.titleCase(a.BURN_TYPE) : ''), status: normStatus(f.stage), statusLabel: f.stage,
          lat: pt[1], lon: pt[0], location: tidyLoc(a.LOCATION), agency: DEECA[1], extra, _title: name }));
        counts.pbnsAdded++;
      }
    });
    const fires = [...byId.values()];

    // 4. Burn-area polygons (DEECA/CFA 'Current Burnt Area'): no incident id, so join by name (+ proximity), else point-in-polygon.
    const areas = feats.filter((f) => (f.properties || {}).feedType === 'burn-area')
      .map((f) => ({ key: norm(f.properties.sourceTitle || f.properties.location), g: U.polygonsOnly(f.geometry), t: Date.parse(f.properties.created), fire: null })).filter((a) => a.g);
    for (const fire of fires) for (const a of areas) if (!a.fire && a.key && a.key === norm(fire._title) && distToGeom([fire.lon, fire.lat], a.g) < 15) a.fire = fire;
    // Spatial fallback; an area mapped (date only) over a day before a fire started belongs to an older fire.
    for (const a of areas) if (!a.fire) a.fire = fires.find((f) => f.kind !== 'planned' && !areas.some((b) => b.fire === f) && !(a.t + 864e5 < Date.parse(f.started)) && U.pointInGeom([f.lon, f.lat], a.g)) || null;
    for (const fire of fires) { const mine = areas.filter((a) => a.fire === fire).map((a) => a.g); if (mine.length) fire.geometry = mergePolys([fire.geometry, ...mine]); }
    counts.burnAreas = areas.length; counts.burnAreasMatched = areas.filter((a) => a.fire).length;

    // 5. Planned-burn boundaries for burns still without a polygon (one small query).
    const need = fires.filter((f) => f.kind === 'planned' && !f.geometry && /^\d+$/.test(f.sourceId)).map((f) => f.sourceId).sort();
    if (need.length) try {
      const bfs = await cached('pb5:' + need.join(','), () => arcgis('pbns/MapServer/5', { where: 'EVENTID IN (' + need.join(',') + ')', outFields: 'EVENTID', maxAllowableOffset: 0.0001 }));
      for (const fire of fires) if (fire.kind === 'planned' && need.includes(fire.sourceId)) fire.geometry = mergePolys(bfs.filter((b) => String((b.properties || {}).EVENTID) === fire.sourceId).map((b) => U.polygonsOnly(b.geometry)));
    } catch (e) { errors.push('FFMVic burn boundaries: ' + e.message); }

    // 6. Fire warnings: link each to one incident; the fire takes its highest level. Lower-level warnings linked to the
    //    same fire are also returned in `warnings` (with fireUid) so their own areas keep their own colour.
    const warnings = [], linked = new Map(), idMap = new Map(fires.map((f) => [String(f.uid.slice(4)), f]));
    const fws = feats.filter((f) => { const p = f.properties || {};
      return p.feedType === 'warning' && p.id != null && !crossBorder(p) && (p.category2 === 'Fire' || (p.cap && p.cap.category === 'Fire')) &&
        !/structure|building|vehicle|industrial|factory|hazardous|chemical/i.test((p.cap && p.cap.event) || ''); })
      .map((f) => { const w = warningInfo(f); return Object.assign(w, linkWarning(w.p, w.geom, w.pt, fires, idMap)); });
    // Several warnings for one fire share its 'Incident Location' (e.g. an Emergency Warning near it, an Advice further
    // out): an ambiguous one follows a confirmed link with the same location instead of the nearest same-named fire.
    const keyFire = new Map(fws.filter((w) => w.strong && w.key).map((w) => [w.key, w.fire]));
    for (const w of fws) {
      const k = !w.strong && keyFire.get(w.key), fire = k && w.cands.includes(k) ? k : w.fire;
      if (fire) (linked.get(fire) || linked.set(fire, []).get(fire)).push(w);
      else warnings.push(toWarning(w));
    }
    for (const [fire, ws] of linked) {
      ws.sort((a, b) => (ALERT_RANK[b.alert] || 0) - (ALERT_RANK[a.alert] || 0));
      const top = ws.filter((w) => w.alert === ws[0].alert);
      Object.assign(fire, { alert: ws[0].alert, alertLabel: ws[0].alertLabel, headline: ws[0].headline,
        body: top.map((w) => w.body).filter(Boolean).join('\n\n———\n\n') || null, warningGeometry: mergePolys(top.map((w) => w.geom)) });
      Object.assign(fire.extra, { 'Warning action': U.clean(ws[0].p.action), 'Warning area': U.clean(ws[0].p.location), 'Next update': U.clean(ws[0].nextUpdate),
        'Warning issued by': U.clean(ws[0].p.cap && ws[0].p.cap.senderName), Warnings: ws.length > 1 ? ws.map((w) => w.alertLabel).join(', ') : null });
      ws.slice(top.length).forEach((w) => warnings.push(toWarning(w, { fireUid: fire.uid })));
    }
    counts.warningsLinked = [...linked.values()].reduce((n, ws) => n + ws.length, 0);
    counts.warningsUnlinked = warnings.filter((w) => !w.fireUid).length;

    for (const fire of fires) {
      delete fire._title;
      fire.extra = Object.fromEntries(Object.entries(fire.extra).filter(([, v]) => v != null && v !== ''));
      if (!Object.keys(fire.extra).length) fire.extra = null;
    }
    counts.fires = fires.length;
    // EMV licence: show the time of the last update received from the feed (meta.feedUpdated).
    const feedUpdated = iso(osomR.value && osomR.value.properties && osomR.value.properties.lastUpdated);
    return { fires, warnings, meta: { fetchedAt: new Date().toISOString(), feedUpdated, counts, errors } };
  }

  AUF.adapters.push({
    id: 'vic', state: 'VIC', label: 'VicEmergency (CFA · DEECA · FRV)',
    homepage: 'https://emergency.vic.gov.au/respond/',
    attribution: '© State of Victoria, Australia (Emergency Management Victoria, VicEmergency), CC BY 3.0 AU; FFMVic/DEECA',
    licenceUrl: 'https://www.emv.vic.gov.au/responsibilities/victorias-warning-system/emergency-data',
    refreshMs: 120000,
    load,
  });
})();

// ===== adapter-wa.js =====
// Western Australia adapter: Emergency WA (DFES) JSON API, plus DBCA fire shapes from SLIP.
// TERMS NOTE: Emergency WA's terms limit automated access to the designated RSS / CAP-AU / SLIP feeds
// (max 1 request per feed per 5 min) and say other endpoints may be blocked. Those feeds send no CORS header,
// so the owner accepted calling the JSON API (/v1/incidents, /v1/warnings, and /v1/events only when a fire
// warning exists) directly from the browser. Hence refreshMs = 5 min and a 5-min in-memory cache in load().
// Content is CC BY-ND 4.0, so warning text is passed through unaltered.
// Prescribed burns: DBCA Prescribed Burn System live WFS (DBCA's own GeoServer, CORS echoes Origin, CC BY-NC 4.0).
// The layer is emptied around 08:00 AWST and refilled once the day's burns are entered, so 0 features is normal early.
(function () {
  const U = AUF.util, API = 'https://api.emergency.wa.gov.au/v1/';
  const SLIP = 'https://services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Disaster/MapServer/2'; // DBCA-089 public fire shapes
  const DBCA = 'https://kmi.dbca.wa.gov.au/geoserver/public/ows?service=WFS&version=2.0.0&request=GetFeature&typeNames=public:todays_burns&outputFormat=application/json';
  const DBCA_FIELDS = '&propertyName=burn_id,burn_stat,burn_target_date,burn_est_start,burn_planned_area_today,burn_planned_distance_today,indicative_area,burn_purpose,location,forest_blocks,burn_target_lat,burn_target_long,wkb_geometry';
  const DBCA_T = { timeout: 15000 };   // optional extra: don't hold the whole WA load for the default 25 s
  const DBCA_PAGE = 'https://www.dbca.wa.gov.au/management/fire/prescribed-burning/todays-burns', DBCA_AGENCY = 'Parks and Wildlife Service (DBCA)';
  const MIN_MS = 300000, RANK = { advice: 1, watch_act: 2, emergency: 3 };
  const lc = (s) => String(s || '').toLowerCase();
  const tc = (s) => s ? U.titleCase(s).replace(/ (Of|And|The) /g, (m) => m.toLowerCase()) : null;
  const first = (a) => Array.isArray(a) && a.length ? a[0] : null;
  const list = (a) => Array.isArray(a) && a.length ? a.map(tc).join(', ') : null;
  const maxISO = (...v) => v.map(U.toISO).filter(Boolean).sort().pop() || null;
  const okList = (r, k) => r.status === 'fulfilled' && r.value && Array.isArray(r.value[k]) ? r.value[k] : null;
  const why = (r) => r.reason ? r.reason.message : 'unexpected response';
  const agencyOf = (s) => !s ? null : /\bDFES\b|Fire and Emergency Services/i.test(s) ? 'DFES'
    : /Parks and Wildlife|Biodiversity, Conservation/i.test(s) ? DBCA_AGENCY : s;
  const smokeText = (w) => U.stripHtml(w['description-note'] || w['alert-line'] || '').replace(/\n+/g, '\n') || U.clean(w.title);

  // Incident type -> kind (name/type first, icon as fallback). EWA names are generic ('Bushfire', 'Burn Off', 'Fire');
  // 'Fire' (ew-other-fire) is an unclassified outdoor fire, so other_veg. Alarms, structure/vehicle fires, crashes,
  // quakes etc. are dropped.
  function kindOf(i) {
    for (const t of [lc([i.name, i['incident-type'], i.entitySubType].join(' ')), lc(i['incident-icon'])]) {
      if (/alarm|structure|building|vehicle|car fire|rubbish|refuse|hazmat|hazardous|crash|rescue|earthquake|flood|storm|cyclone|tsunami/.test(t)) return null;
      if (/escaped/.test(t)) return 'bushfire';
      if (/burn.?off|prescribed|hazard reduction|planned burn/.test(t)) return 'planned';
      if (/grass|crop|stubble|pasture/.test(t)) return 'grassfire';
      if (/bush|scrub|forest/.test(t)) return 'bushfire';
      if (/fire/.test(t)) return 'other_veg';
    }
    return null;
  }
  // WA CAD status vocabulary seen: Active, Monitoring, Responding, On scene. Responding / On scene / Going / Not contained -> out_of_control;
  // Monitoring (crews watching, often still uncontained in the north) / Contained -> being_controlled;
  // Controlled / Under control / Safe / Patrol / Complete -> under_control. 'Active' on a registered burn-off means
  // the landholder burn is alight as planned -> being_controlled; on a wildfire -> out_of_control.
  // Warning text ('It is not contained or controlled.') overrides this when present (see behaviourStatus).
  function statusOf(s, kind) {
    s = lc(s);
    if (!s) return 'unknown';
    if (/contained but not|being controlled/.test(s)) return 'being_controlled';
    if (/respond|on scene|going|out of control|not (yet )?(contained|controlled|under control)|uncontrolled|uncontained/.test(s)) return 'out_of_control';
    if (/under control|^controlled|and controlled|safe|complete|patrol|closed|resolved|extinguished/.test(s)) return 'under_control';
    if (/contain|monitor/.test(s)) return 'being_controlled';
    if (/active/.test(s)) return kind === 'planned' ? 'being_controlled' : 'out_of_control';
    return 'unknown';
  }
  const behaviourStatus = (b) => (b = lc(b), /contained but not|being controlled|is contained\./.test(b) ? 'being_controlled'
    : /not contained|not (yet )?(controlled|under control)|out of control/.test(b) ? 'out_of_control'
    : /(contained and|is) (controlled|under control)|under control/.test(b) ? 'under_control' : null);
  const wtype = (w) => lc([w.entitySubType, w['warning-type']].join(' '));
  function alertOf(w) { const s = wtype(w); return /emergency/.test(s) ? 'emergency' : /watch.?and.?act/.test(s) ? 'watch_act' : /advice/.test(s) ? 'advice' : null; }
  function isFireWarning(w) { const s = wtype(w) + ' ' + lc([].concat(w['cap-event-type'] || []).join(' ')); return !/total.?fire.?ban|fire.?danger/.test(s) && /fire|smoke/.test(s); }
  const isSmoke = (w) => /smoke/.test(wtype(w));

  const geoms = (fc) => ((fc && fc.features) || []).map((f) => f && f.geometry).filter(Boolean);
  const polysOf = (gs) => U.polygonsOnly({ type: 'GeometryCollection', geometries: gs.filter(Boolean) });
  const num = (v) => (v == null || v === '' ? NaN : +v);
  const pointOf = (o) => {
    const p = geoms(o['geo-source']).find((g) => g.type === 'Point' && Array.isArray(g.coordinates)), l = o.location || {};
    const xy = p ? p.coordinates.slice(0, 2).map(num) : [num(l.longitude), num(l.latitude)];
    return Number.isFinite(xy[0]) && Number.isFinite(xy[1]) && xy[1] ? xy : null;
  };

  // Event web-message (HTML accordion) -> plain text, with a blank line before each section heading (<h2>/<h3>).
  function eventText(html) {
    if (!html) return null;
    return U.stripHtml(String(html).replace(/<h[23]\b[^>]*>/gi, '\n\u0001\n').replace(/<\/b>/gi, '</b>\n'))
      .split('\n').map((l) => l.trim()).filter(Boolean).join('\n').replace(/\n?\u0001\n?/g, '\n\n').trim() || null;
  }
  // Fallback warning text when /v1/events is unavailable.
  const warnText = (w) => [w['alert-line'], w['description-note'], w['what-to-do-note'] && '<p>WHAT TO DO</p>' + w['what-to-do-note']]
    .filter(Boolean).map((h) => U.stripHtml(h).replace(/\n+/g, '\n')).join('\n\n') || null;

  // Behaviour, cause, managing agency etc. exist only as free text inside the official event message.
  function applyEvent(f, ev) {
    const text = eventText(ev['web-message']), sec = {}, x = f.extra, one = (s) => s.replace(/\n/g, ' ');
    (text || '').split('\n\n').forEach((b) => { const ls = b.split('\n'); sec[lc(ls[0])] = ls.slice(1).join('\n'); });
    const beh = Object.keys(sec).find((k) => /behaviour/.test(k));
    if (beh && sec[beh]) { x['Behaviour'] = one(sec[beh]); f.status = behaviourStatus(sec[beh]) || f.status; }
    if (sec['what firefighters are doing']) x['What firefighters are doing'] = one(sec['what firefighters are doing']);
    const roads = (sec['road closures and conditions'] || '').split('\n').filter((l) => l && !/^Motorists are asked/.test(l)).join(' ');
    const evac = Object.keys(sec).find((k) => /evacuat|relief centre|recovery centre/.test(k)), info = sec['extra information'] || '';
    const mg = info.match(/^(.+?) (?:is|are) managing the (?:fire|incident|burn)/m), cause = info.match(/cause of the (?:fire|incident) is ([^\n]+?)\.?$/im);
    const next = (text || '').match(/The next update will be [^\n]+/);
    if (roads) x['Roads'] = roads;
    if (evac && sec[evac]) x[tc(evac)] = one(sec[evac]);
    if (mg) f.agency = agencyOf(mg[1]);
    if (cause) x['Cause'] = cause[1];
    if (next) x['Next update'] = next[0];
    if (ev['issuing-agency']) { x['Issued by'] = ev['issuing-agency']; f.agency = f.agency || agencyOf(ev['issuing-agency']); }
    return text;
  }

  // Geodesic polygon area (spherical excess, as in d3/turf) in hectares.
  function areaHa(g) {
    const R = 6378137, r = Math.PI / 180;
    const ring = (c) => { let s = 0; for (let i = 0; i < c.length - 1; i++) s += (c[i + 1][0] - c[i][0]) * r * (2 + Math.sin(c[i][1] * r) + Math.sin(c[i + 1][1] * r)); return Math.abs(s * R * R / 2); };
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    return Math.round(polys.reduce((a, p) => a + ring(p[0]) - p.slice(1).reduce((h, q) => h + ring(q), 0), 0) / 1e3) / 10;
  }
  // km from a point to a polygon: 0 inside, else to the nearest ring EDGE (local equirectangular; simplified rings have long edges).
  function nearKm(pt, g) {
    if (U.pointInGeom(pt, g)) return 0;
    const kx = 111.32 * Math.cos(pt[1] * Math.PI / 180), ky = 110.57; let m = Infinity;
    for (const p of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) for (const r of p) for (let i = 1; i < r.length; i++) {
      const ax = (r[i - 1][0] - pt[0]) * kx, ay = (r[i - 1][1] - pt[1]) * ky, dx = (r[i][0] - pt[0]) * kx - ax, dy = (r[i][1] - pt[1]) * ky - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0; m = Math.min(m, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return m;
  }

  function toFire(i, kind) {
    const pt = pointOf(i), sub = first(i.suburbs), loc = i.location || {}, cross = i['nearest-cross-street'], extra = {};
    if (first(i['dfes-regions'])) extra['DFES region'] = list(i['dfes-regions']);
    if (i['cad-id']) extra['DFES incident (CAD) no.'] = String(i['cad-id']);
    if (cross && cross.value && cross.value !== loc.value) extra['Nearest cross street'] = tc(cross.value);
    const typeLabel = U.clean(i.name) || [U.clean(i['incident-type'])].find((t) => t && !/other/i.test(t))
      || { bushfire: 'Bushfire', grassfire: 'Grass fire', planned: 'Burn Off', other_veg: 'Fire' }[kind];
    return {
      uid: 'wa:' + i.id, state: 'WA', source: 'DFES', sourceId: String(i['cad-id'] || i.id),
      name: [typeLabel || 'Fire', tc(sub || loc.value)].filter(Boolean).join(' – '),
      kind, typeLabel, status: statusOf(i['incident-status'], kind), statusLabel: U.clean(i['incident-status']),
      alert: null, alertLabel: null, sizeHa: null, lat: pt ? pt[1] : null, lon: pt ? pt[0] : null,
      geometry: polysOf(geoms(i['geo-source'])), warningGeometry: null,
      location: [tc(loc.value), tc(sub)].filter((v, k, a) => v && a.indexOf(v) === k).join(', ') || null,
      lga: list(i.lga), agency: null, resources: null, resourcesLabel: null,
      started: U.toISO(i['start-date-time']), updated: U.toISO(i['updated-date-time'] || i.updatedAt),
      url: 'https://emergency.wa.gov.au/incidents/' + encodeURIComponent(i.id), headline: null, body: null, extra,
    };
  }

  // DBCA prescribed burns have no EWA incident; their Smoke Alert is the only public trace, so it becomes the planned burn.
  function burnFromSmoke(w, ev, pt) {
    const text = smokeText(w) || '', agency = (ev && ev['issuing-agency']) || null;
    const where = text.match(/prescribed burn(?:ing)?(?: operations?)? (?:is |are )?being carried out ([^.\n]+)/i);
    return {
      uid: 'wa:burn-' + (w.event || w.id), state: 'WA', source: /biodiversity|parks and wildlife/i.test(agency || text) ? 'DBCA' : 'DFES', sourceId: null,
      name: 'Prescribed Burn – ' + (tc(first(w.suburbs)) || tc((w.location || {}).value) || 'WA'),
      kind: 'planned', typeLabel: 'Prescribed burn', status: 'unknown', statusLabel: null, alert: null, alertLabel: null, sizeHa: null,
      lat: pt[1], lon: pt[0], geometry: null, warningGeometry: polysOf(geoms(w['geo-source'])),
      location: where ? where[1].trim() : U.clean((w.location || {}).value), lga: list(w.lga), agency: agencyOf(agency), resources: null, resourcesLabel: null,
      started: null, updated: maxISO(w['issued-date-time'], w['published-date-time']),
      url: 'https://emergency.wa.gov.au/warnings/' + encodeURIComponent(w.id), headline: null, body: null,
      extra: Object.assign({ 'Smoke alert': text }, agency ? { 'Issued by': agency } : {}),
    };
  }

  // ---- DBCA Prescribed Burn System (public:todays_burns) ----
  // burn_stat -> status: 'Active - Planned Ignitions Today' = alight under management (being_controlled); 'Active - No Planned
  // Ignitions Today' = already lit, no new lighting today (under_control); 'Planned - No Prior Ignitions' = not yet lit (unknown).
  const burnStatus = (s) => (s = lc(s), !/^active/.test(s) ? 'unknown' : /no planned/.test(s) ? 'under_control' : 'being_controlled');
  const r4 = (p) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4];
  const dedupe = (r) => r.map(r4).filter((p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
  // Douglas-Peucker (tol in degrees) + 4 dp (~11 m): the raw burn polygons are ~40 KB each at full precision.
  function simplify(g, tol) {
    if (!g) return null;
    const dp = (c, a, b, out) => {
      const x1 = c[a][0], y1 = c[a][1], dx = c[b][0] - x1, dy = c[b][1] - y1, L = dx * dx + dy * dy; let m = tol * tol, k = -1;
      for (let i = a + 1; i < b; i++) {
        const t = L ? Math.max(0, Math.min(1, ((c[i][0] - x1) * dx + (c[i][1] - y1) * dy) / L)) : 0, d = (c[i][0] - x1 - t * dx) ** 2 + (c[i][1] - y1 - t * dy) ** 2;
        if (d > m) { m = d; k = i; }
      }
      if (k > 0) { dp(c, a, k, out); out.push(c[k]); dp(c, k, b, out); }
    };
    const ring = (c) => {
      if (!Array.isArray(c) || c.length < 4) return null;
      const out = [c[0]]; dp(c, 0, c.length - 1, out); out.push(c[c.length - 1]);
      const r = dedupe(out), full = r.length >= 4 ? r : dedupe(c);   // a ring smaller than the tolerance keeps its own vertices
      return full.length >= 4 ? full : null;
    };
    const poly = (rs) => { const o = ring(rs && rs[0]); return o ? [o].concat(rs.slice(1).map(ring).filter(Boolean)) : null; };
    const ps = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates || []).map(poly).filter(Boolean);
    return !ps.length ? null : ps.length === 1 ? { type: 'Polygon', coordinates: ps[0] } : { type: 'MultiPolygon', coordinates: ps };
  }
  const has = (hay, w) => !!w && new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(hay);

  // One record per burn_id: simplified polygon, target point, reference town ('3km E of <town> (blocks)') and forest block names.
  function dbcaBurns(features) {
    const by = new Map(); let bad = 0;
    for (const ft of features) try {   // a malformed record is skipped on its own
      const p = (ft && ft.properties) || {}, id = U.clean(p.burn_id), g = id ? simplify(U.polygonsOnly(ft.geometry), 1e-4) : null;
      if (!id) continue;
      if (by.has(id)) { const b = by.get(id); b.g = polysOf([b.g, g]); continue; }
      const xy = [num(p.burn_target_long), num(p.burn_target_lat)], tp = xy.every(Number.isFinite) && xy[1] ? xy : g && U.centroid(g);
      const loc = U.clean(p.location) || '', town = U.clean((loc.match(/\bof\s+([^(]+?)\s*(?:\(|$)/i) || [])[1]);
      const blocks = (U.clean(p.forest_blocks) || (loc.match(/\(([^)]+)\)/) || [])[1] || '').replace(/\bforest blocks?\b/gi, '')
        .split(/\s*(?:,|&|\band\b)\s*/i).map((s) => s.trim()).filter((s) => s.length > 2);
      if (tp) by.set(id, { id, p, g, tp, town, blocks });
    } catch (e) { bad++; }
    return { burns: [...by.values()], bad };
  }

  // One-to-one join of DBCA burns to existing planned fires, best score first. DBCA smoke-alert burns join when the burn polygon
  // contains / lies within 5 km of their point, or up to 25 km when the alert text names one of the burn's forest blocks or its
  // reference town (alert points sit on the affected community, e.g. Jarrahwood is ~15 km from '20km SE of Busselton').
  // DFES 'Burn Off' incidents are mostly private landholder burns, often 3-5 km from a state-forest burn (Carmel, Glen Forrest,
  // Mount Helena vs the Perth Hills burns), so they need <= 1 km, or <= 10 km when the CAD location IS a block name ('AMPHION');
  // suburbs are not compared, since blocks share locality names (block 'Sawyers' vs private burns in Sawyers Valley).
  function joinDbca(fires, burns) {
    const cands = [], used = new Set(), hit = new Map();
    for (const b of burns) for (const f of fires) {
      if (f.kind !== 'planned') continue;
      const own = f.source === 'DBCA', d = b.g ? nearKm([f.lon, f.lat], b.g) : U.haversineKm(f.lat, f.lon, b.tp[1], b.tp[0]);
      const hay = [f.name, f.location, f.extra && f.extra['Smoke alert']].filter(Boolean).join(' ');
      const head = lc((f.location || '').split(',')[0]).replace(/\s+(forest\s+)?block$/, '').trim();
      const text = own ? b.blocks.some((w) => has(hay, w)) || has(hay, b.town) : b.blocks.some((w) => lc(w) === head);
      if (d <= (own ? 5 : 1) || (text && d <= (own ? 25 : 10))) cands.push({ b, f, s: d + (text ? 0 : 2) + (own ? 0 : 1) });
    }
    cands.sort((x, y) => x.s - y.s).forEach((c) => { if (!hit.has(c.b) && !used.has(c.f)) { hit.set(c.b, c.f); used.add(c.f); } });
    return hit;
  }

  function applyBurn(f, b, isNew) {
    const p = b.p, c = (k) => U.clean(p[k]), x = f.extra, st = c('burn_stat'), s = burnStatus(st), ind = num(p.indicative_area), today = num(p.burn_planned_area_today);
    const km = num(p.burn_planned_distance_today), at = (String(p.burn_est_start || '').match(/^(\d{1,2}:\d{2})/) || [])[1];
    const ha = (v) => (Math.round(v * 10) / 10).toLocaleString('en-AU') + ' ha';
    if (b.g) f.geometry = f.geometry ? polysOf([f.geometry, b.g]) : b.g;
    if (ind > 0 || today > 0) { f.sizeHa = ind > 0 ? Math.round(ind * 10) / 10 : today; x['Size basis'] = ind > 0 ? 'Indicative area of the whole burn (DBCA)' : 'Area planned for ignition today (DBCA)'; }
    // DBCA status wins, except that 'Planned' never hides a known status and DFES 'Responding'/'On scene' is never downgraded.
    if (st && (s !== 'unknown' || f.status === 'unknown') && f.status !== 'out_of_control') { if (!isNew && f.statusLabel && f.statusLabel !== st) x['DFES status'] = f.statusLabel; f.status = s; f.statusLabel = st; }
    if (f.source === 'DBCA') { f.lon = b.tp[0]; f.lat = b.tp[1]; }   // smoke-alert point is the smoke area; use DBCA's burn target point
    f.sourceId = f.sourceId || b.id; f.agency = f.agency || DBCA_AGENCY;
    x['DBCA burn ID'] = b.id;
    if (st) x['DBCA burn status'] = st;
    if (!isNew && c('location') && c('location') !== f.location) x['DBCA location'] = c('location');
    if (c('forest_blocks')) x['Forest blocks'] = c('forest_blocks');
    if (c('burn_purpose')) x['Burn purpose'] = c('burn_purpose').replace(/\s*,\s*/g, ', ');
    if (c('burn_target_date')) x['Burn target date'] = c('burn_target_date');
    if (ind > 0) x['Indicative burn area'] = ha(ind);
    const plan = [today > 0 && ha(today), km > 0 && km + ' km of edge', at && 'from ' + at + ' AWST'].filter(Boolean).join(', ');
    if (plan) x['Planned ignition today'] = plan;
    return f;
  }
  const newBurn = (b) => ({
    uid: 'wa:dbca-' + b.id, state: 'WA', source: 'DBCA', sourceId: b.id, name: 'Prescribed Burn – ' + (b.town || U.clean(String(b.p.location || '').replace(/\s*\(.*$/, '')) || b.id),
    kind: 'planned', typeLabel: 'Prescribed burn', status: 'unknown', statusLabel: null, alert: null, alertLabel: null, sizeHa: null,
    lat: b.tp[1], lon: b.tp[0], geometry: null, warningGeometry: null, location: U.clean(b.p.location), lga: null, agency: DBCA_AGENCY,
    resources: null, resourcesLabel: null, started: null, updated: null, url: DBCA_PAGE, headline: null, body: null, extra: {},
  });

  async function loadFresh() {
    const errors = [], [incRes, warnRes] = await Promise.allSettled([U.fetchJSON(API + 'incidents'), U.fetchJSON(API + 'warnings')]);
    if (!okList(incRes, 'incidents')) throw new Error('WA feed unavailable (Emergency WA API: ' + why(incRes) + ')');
    const published = (o) => o && (!o['publishing-status'] || o['publishing-status'] === 'Published');
    const incidents = incRes.value.incidents.filter(published);
    const warns = (okList(warnRes, 'warnings') || []).filter((w) => published(w) && isFireWarning(w));
    if (!okList(warnRes, 'warnings')) errors.push('warnings: ' + why(warnRes));

    const fires = [], byEvent = new Map(), evOf = new Map(), droppedEvents = new Set();
    for (const i of incidents) {
      const kind = kindOf(i), f = kind && i.id ? toFire(i, kind) : null;
      if (!kind && i.event) droppedEvents.add(i.event);   // non-vegetation incident: its warnings are dropped too
      if (!f || f.lat == null) continue;
      fires.push(f);
      if (i.event) { byEvent.set(i.event, (byEvent.get(i.event) || []).concat(f)); evOf.set(f, i.event); }
    }

    // Optional extras in parallel: event messages (only if a fire warning exists) and DBCA fire shapes.
    const [evRes, slipRes, dbcaRes] = await Promise.allSettled([
      warns.length ? U.fetchJSON(API + 'events') : Promise.resolve({ events: [] }),
      U.arcgisQuery(SLIP, { outFields: 'district,fire_numbe,capt_date,capt_time', geometryPrecision: 5 }),
      // An unknown propertyName (a renamed field) gives HTTP 400 / an XML exception: retry once with all fields.
      U.fetchJSON(DBCA + DBCA_FIELDS, DBCA_T).catch((e) => e && (e.name === 'SyntaxError' || /^HTTP 400/.test(e.message)) ? U.fetchJSON(DBCA, DBCA_T) : Promise.reject(e)),
    ]);
    const events = new Map((okList(evRes, 'events') || []).map((e) => [e.id, e]));
    if (!okList(evRes, 'events')) errors.push('events: ' + why(evRes));

    // Link warnings by shared event id; else AWS warnings spatially (incident inside warning polygon, else <= 5 km).
    const warnings = [], linked = new Map(), burns = new Map();
    let nSmoke = 0, nDropped = 0;
    for (const w of warns) {
      if (droppedEvents.has(w.event)) { nDropped++; continue; }   // e.g. smoke alert for a structure fire: never re-home it
      const lvl = alertOf(w), smoke = isSmoke(w), wpoly = polysOf(geoms(w['geo-source'])), ev = events.get(w.event);
      const wpt = pointOf(w) || (wpoly && U.centroid(wpoly)) || null;
      let targets = byEvent.get(w.event);
      if (!targets && lvl && wpt) {
        const hit = fires.filter((f) => f.kind !== 'planned').map((f) => ({ f, d: U.haversineKm(wpt[1], wpt[0], f.lat, f.lon) }))
          .filter((c) => (wpoly && U.pointInGeom([c.f.lon, c.f.lat], wpoly)) || c.d <= 5).sort((a, b) => a.d - b.d)[0];
        if (hit) targets = [hit.f];
      }
      if (smoke) nSmoke++;
      if (targets) targets.forEach((f) => linked.set(f, (linked.get(f) || []).concat(w)));
      else if (smoke && wpt && /prescribed burn/i.test(w['description-note'] || w['alert-line'] || '')) {
        const key = w.event || w.id, b = burns.get(key);
        if (b) b.extra['Smoke alert'] += '\n\n' + smokeText(w);
        else { burns.set(key, burnFromSmoke(w, ev, wpt)); fires.push(burns.get(key)); }
      } else warnings.push({
        uid: 'wa:w-' + w.id, state: 'WA', alert: lvl, alertLabel: U.clean(w['warning-type']), title: U.clean(w.title) || U.clean(w['warning-type']),
        body: (ev && eventText(ev['web-message'])) || warnText(w), geometry: wpoly || (wpt ? { type: 'Point', coordinates: wpt } : null),
        updated: maxISO(w['issued-date-time'], w['published-date-time']), url: 'https://emergency.wa.gov.au/warnings/' + encodeURIComponent(w.id),
      });
    }

    // Per fire: event message details, highest AWS level, merged warning polygons, smoke-alert notes (never an AWS level).
    for (const f of fires) {
      const ev = events.get(evOf.get(f)), ws = linked.get(f) || [];
      let text = ev ? applyEvent(f, ev) : null;
      const aws = ws.filter(alertOf).sort((a, b) => RANK[alertOf(b)] - RANK[alertOf(a)]), top = aws[0];
      const smk = ws.filter(isSmoke).map(smokeText).filter(Boolean);
      if (smk.length) f.extra['Smoke alert'] = smk.join('\n\n');
      if (!top) continue;
      // Spatially linked warning: its own event holds the warning message (and the current behaviour text).
      if (top.event && top.event !== evOf.get(f) && events.get(top.event)) text = applyEvent(f, events.get(top.event));
      f.alert = alertOf(top); f.alertLabel = U.clean(top['warning-type']); f.headline = U.clean(top.title);
      f.body = text || aws.map(warnText).filter(Boolean).join('\n\n') || null;
      f.warningGeometry = polysOf(aws.map((w) => polysOf(geoms(w['geo-source']))));
      f.updated = maxISO(f.updated, ...aws.map((w) => w['issued-date-time']));
      if (U.clean(top['action-statement'])) f.extra['Warning action'] = top['action-statement'];
      // A registered burn-off that now carries a bushfire warning has escaped: show it as a bushfire, not behind the planned toggle.
      if (f.kind === 'planned') { f.kind = 'bushfire'; f.extra['Registered as'] = f.typeLabel; if (!f.extra['Behaviour']) f.status = statusOf(f.statusLabel, f.kind); }
    }

    // DBCA fire shapes (DBCA-managed fires only; no shared id, so join to the nearest wildfire within 2 km).
    let nShapes = 0; const shapes = okList(slipRes, 'features');
    if (!shapes) errors.push('DBCA fire shapes: ' + why(slipRes));
    for (const s of shapes || []) {
      const g = U.polygonsOnly(s.geometry), p = s.properties || {};
      const best = g && fires.filter((f) => f.kind !== 'planned').map((f) => ({ f, d: nearKm([f.lon, f.lat], g) })).filter((c) => c.d <= 2).sort((a, b) => a.d - b.d)[0];
      if (!best) continue;
      const f = best.f;
      f.geometry = polysOf([f.geometry, g]); f.sizeHa = areaHa(f.geometry);
      // capt_date is a date-only epoch (UTC midnight); capt_time is Perth wall time.
      const day = typeof p.capt_date === 'number' ? new Date(+p.capt_date + 8 * 3600e3).toISOString().slice(0, 10) : null;
      const hm = /^\d{1,2}:\d{2}$/.test(p.capt_time || '') ? p.capt_time : null;
      f.extentSource = 'DBCA fire shape (SLIP DBCA-089)'; f.extentCaptured = day ? U.localToISO(day + 'T' + (hm || '00:00'), U.TZ.WA) : null;
      f.extra['Fire shape'] = 'Mapped by DBCA' + (day ? ' ' + day + (hm ? ' ' + hm + ' AWST' : '') : '') + (U.clean(p.district) ? ', ' + p.district.trim() + ' district' : '');
      nShapes++;
    }

    // DBCA prescribed burns (after escaped burn-offs became bushfires): enrich the matching planned fire, else add one. Optional.
    let nBurns = 0, nBurnsMatched = 0;
    try {
      const feats = okList(dbcaRes, 'features');
      if (!feats) throw new Error(why(dbcaRes));
      const { burns, bad } = dbcaBurns(feats), hit = joinDbca(fires, burns);
      nBurns = burns.length; nBurnsMatched = hit.size;
      if (bad) errors.push('DBCA prescribed burns: skipped ' + bad + ' malformed record(s)');
      burns.forEach((b) => (hit.get(b) ? applyBurn(hit.get(b), b) : fires.push(applyBurn(newBurn(b), b, true))));
    } catch (e) { errors.push('DBCA prescribed burns: ' + (e && e.message)); }

    fires.forEach((f) => { if (!f.extra || !Object.keys(f.extra).length) f.extra = null; });
    return { fires, warnings, meta: { fetchedAt: new Date().toISOString(), errors,
      counts: { incidents: incidents.length, fires: fires.length, fireWarnings: warns.length, linkedFires: linked.size, unlinkedWarnings: warnings.length, droppedWarnings: nDropped,
                smokeAlerts: nSmoke, burnsFromSmokeAlerts: burns.size, events: events.size, dbcaShapes: nShapes,
                dbcaBurns: nBurns, dbcaBurnsMatched: nBurnsMatched, dbcaBurnsAdded: nBurns - nBurnsMatched } } };
  }

  let cache = null;
  AUF.adapters.push({
    id: 'wa', state: 'WA', label: 'WA Department of Fire and Emergency Services', homepage: 'https://emergency.wa.gov.au/',
    attribution: '© State of Western Australia acting through the Department of Fire and Emergency Services. For current information go to www.emergency.wa.gov.au. (CC BY-ND 4.0.) Fire shapes © DBCA via Landgate SLIP; prescribed burns © DBCA Prescribed Burn System, CC BY-NC 4.0',
    refreshMs: MIN_MS,
    load() {   // never poll Emergency WA more than once per 5 min (concurrent callers share one request; failures are not cached)
      if (!cache || Date.now() - cache.t >= MIN_MS) { const c = cache = { t: Date.now(), p: loadFresh() }; c.p.catch(() => { if (cache === c) cache = null; }); }
      return cache.p;
    },
  });
})();

// ===== mod-context.js =====
// Context module: where is this fire? Suburb / council / state / remoteness (ABS ASGS 2021), nearest town (ABS UCL),
// vegetation at the point (NVIS 7.0 extant MVG + MVS) and the protected area it is in (CAPAD terrestrial).
// All four lookups run in parallel and each one degrades to nulls (recorded in `errors`) if it fails.
(function () {
  const U = AUF.util;
  const ABS = 'https://geo.abs.gov.au/arcgis/rest/services/';                       // CORS *
  const ENV = 'https://gis.environment.gov.au/gispubmap/rest/services/ogc_services/'; // echoes Origin
  const TOWN_KM = 50, TOWN_MIN_POP = 200;
  const STATE_ABBR = { 1: 'NSW', 2: 'VIC', 3: 'QLD', 4: 'SA', 5: 'WA', 6: 'TAS', 7: 'NT', 8: 'ACT', 9: 'OT' };
  // CAPAD AUTHORITY codes -> managing agency (DCCEEW is resolved by type below; unknown codes fall back to the raw code).
  const AUTHORITY = {
    NSW_DCCEEW: 'NSW National Parks and Wildlife Service', FC_NSW: 'Forestry Corporation of NSW',
    VIC_DEECA: 'Parks Victoria / DEECA', TFN_VIC: 'Trust for Nature',
    QLD_DES: 'Queensland Parks and Wildlife Service', SA_DEW: 'SA Department for Environment and Water',
    SA_FRST: 'ForestrySA', NF_SA: 'Nature Foundation SA', WA_DBCA: 'WA Parks and Wildlife Service (DBCA)',
    NTWA: 'National Trust of WA', NRE_TAS: 'Tasmania Parks and Wildlife Service', TAS_PRIV: 'Private landholder',
    TAS_VAR: 'Tasmanian Government (various agencies)', TLC: 'Tasmanian Land Conservancy', TAS_HYDRO: 'Hydro Tasmania',
    NT_PWCNT: 'Parks and Wildlife Commission NT', ACT_EPSDD: 'ACT Parks and Conservation Service',
    AAD: 'Australian Antarctic Division', AWC: 'Australian Wildlife Conservancy',
    BHA: 'Bush Heritage Australia', IMG: 'Traditional Owners (Indigenous Protected Area)',
    LILC: 'Traditional Owners (Indigenous Protected Area)', ILC: 'Indigenous Land and Sea Corporation',
    TSRA: 'Torres Strait Regional Authority', SET: 'South Endeavour Trust', TAS_WATER: 'TasWater',
    TAS_PAHSMA: 'Port Arthur Historic Site Management Authority', TAS_WPMT: 'Wellington Park Management Trust',
    HCR_CMA: 'Hunter-Central Rivers CMA', MINCA_QLD: 'Magnetic Island Nature Care Association',
  };
  const GOVT_CODE = /^(NSW|VIC|QLD|SA|WA|NT|ACT)_|^NRE_TAS$/; // state agencies (P-governed rows = covenants on private land)
  const cache = new Map();

  const qs = (p) => Object.keys(p).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(p[k])).join('&');
  const arr = (x) => (Array.isArray(x) ? x : []);
  const ok = (j) => { if (j && j.error) throw new Error('ArcGIS ' + (j.error.code || '') + ' ' + (j.error.message || '')); return j; };
  // MapServer point identify. A tight mapExtent makes raster identify (NVIS) read the full-res 100 m pixel, not a pyramid level.
  async function identify(service, layers, lat, lon) {
    const d = 0.01;
    const j = await U.fetchJSON(service + '/MapServer/identify?' + qs({
      geometry: lon + ',' + lat, geometryType: 'esriGeometryPoint', sr: 4326, layers, tolerance: 0,
      mapExtent: [lon - d, lat - d, lon + d, lat + d].join(','), imageDisplay: '200,200,96', returnGeometry: false, f: 'json' }));
    return arr(ok(j).results);
  }
  const pointQuery = (lat, lon, extra) => Object.assign({ geometry: lon + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326,
    spatialRel: 'esriSpatialRelIntersects', returnGeometry: false, f: 'json' }, extra);
  // Raster identify attribute keys are prefixed ('Raster.MVG_NAME'); match on the suffix.
  const attr = (a, name) => { if (!a) return null; const k = Object.keys(a).find(x => x === name || x.endsWith('.' + name)); return k ? U.clean(a[k]) : null; };

  // ABS disambiguates duplicate names with suffixes: 'Uralla (NT)', 'Central Highlands (Tas.)', 'Clunes (L) (Vic.)'
  // ('(L)' = locality under 1000 people), and same-state SAL duplicates with the LGA: 'Colo (Hawkesbury - NSW)'.
  // Cross-border UCLs read 'Albury - Wodonga (Albury Part)' -> 'Albury'. Dual names like 'Gunbalanya (Oenpelli)' stay.
  function tidy(s) {
    s = U.clean(s);
    if (!s) return null;
    const part = s.match(/ - .*\((.+) Part\)$/);
    if (part) s = part[1];
    return s.replace(/(\s*\((?:[^()]* - )?(?:L|NSW|Vic\.?|Qld|SA|WA|Tas\.?|NT|ACT|OT)\))+$/i, '').trim() || null;
  }
  function bearingDeg(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180, dl = (lon2 - lon1) * r;
    const y = Math.sin(dl) * Math.cos(lat2 * r);
    const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos(dl);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  const compass = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];

  function parseAsgs(results) {
    const L = {};
    arr(results).forEach(r => { if (r) L[r.layerId] = r.attributes || {}; });
    const ra = U.clean((L[25] || {}).RA_NAME_2021);
    return {
      suburb: tidy((L[16] || {}).SAL_NAME_2021),
      lga: tidy((L[30] || {}).LGA_NAME_2025 || (L[14] || {}).LGA_NAME_2021), // 2025 LGA boundaries, 2021 as fallback
      state: STATE_ABBR[(L[7] || {}).STATE_CODE_2021] || null,
      stateName: U.clean((L[7] || {}).STATE_NAME_2021),
      remoteness: ra ? ra.replace(/\s+(of\s+)?Australia$/i, '') : null, // 'Inner Regional Australia' -> 'Inner Regional'
      uclCode: U.clean((L[24] || {}).UCL_CODE_2021),                       // UCL containing the point, if any
    };
  }

  // Nearest UCL by centroid distance (the server only filters by polygon distance and has no nearest-first order).
  // If the fire is inside a town's polygon that town wins with distKm 0.
  function nearestTown(towns, lat, lon, insideCode) {
    const list = arr(towns && towns.features).filter(f => f && f.centroid && f.attributes).map(f => {
      const a = f.attributes, c = f.centroid, inside = !!insideCode && a.ucl_code_2021 === insideCode;
      return { a, c, inside, d: inside ? 0 : U.haversineKm(lat, lon, c.y, c.x) };
    }).sort((x, y) => x.d - y.d);
    const t = list[0];
    if (!t) return null;
    const deg = t.inside ? null : bearingDeg(lat, lon, t.c.y, t.c.x);
    return {
      name: tidy(t.a.ucl_name_2021), population: t.a.persons_ur_2021 == null ? null : +t.a.persons_ur_2021,
      distKm: Math.round(t.d * 10) / 10, inside: t.inside,
      bearing: deg == null ? null : compass(deg),                    // direction from the fire to the town
      bearingDeg: deg == null ? null : Math.round(deg),
      fromTown: deg == null ? null : compass((deg + 180) % 360),     // fire as seen from the town: 'x km NE of Town'
    };
  }

  function vegetation(mvg, mvs) {
    const a = mvg && mvg[0] && mvg[0].attributes, b = mvs && mvs[0] && mvs[0].attributes;
    const group = attr(a, 'MVG_NAME'), sub = attr(b, 'MVS_NAME'); // 'NoData' pixels (sea, outside AU) carry no *_NAME
    return { group, subgroup: sub && sub.toLowerCase() !== (group || '').toLowerCase() ? sub : null, desc: attr(a, 'MVG_COMMON_DESC') };
  }

  // Overlapping CAPAD polygons are common (wilderness zones / reference areas inside parks, IPAs over parks,
  // flora reserves inside jointly managed NSW parks, covenants inside conservation areas). Rank: government or
  // jointly managed (GOVERNANCE G/J) first, then IPAs (C), then private; within a tier the primary polygon
  // (OVERLAP '1'; '2' marks the one overlapping another) and then the largest = the overarching reserve.
  function protectedArea(capad) {
    const fs = arr(capad && capad.features).map(f => (f && f.attributes) || {}).filter(a => U.clean(a.NAME));
    if (!fs.length) return null;
    const tier = (a) => (/^[GJ]$/.test(a.GOVERNANCE) ? 0 : a.GOVERNANCE === 'C' ? 1 : 2) * 2 + (String(a.OVERLAP) === '2' ? 1 : 0);
    fs.sort((x, y) => (tier(x) - tier(y)) || ((y.GIS_AREA || 0) - (x.GIS_AREA || 0)));
    const a = fs[0], name = U.clean(a.NAME), type = U.clean(a.TYPE), code = U.clean(a.AUTHORITY);
    let authority = code ? (AUTHORITY[code] || AUTHORITY[code.split('_')[0]] || (/^[A-Z]{2,3}C_TAS$/.test(code) ? 'Local council (Tas.)' : code)) : null;
    if (code === 'DCCEEW') authority = /Commonwealth/.test(type || '') ? 'Parks Australia' : 'Australian Government (DCCEEW)';
    else if (a.GOVERNANCE === 'P' && code && GOVT_CODE.test(code)) authority = 'Private landholder'; // Nature Refuge, Heritage Agreement...
    return {
      name, type, authority, authorityCode: code,
      iucn: U.clean(a.IUCN), label: type && name.toLowerCase().indexOf(type.toLowerCase()) < 0 ? name + ' ' + type : name,
    };
  }

  async function run(lat, lon) {
    const errors = [];
    const safe = (label, p) => p.catch(e => { errors.push(label + ': ' + ((e && e.message) || e)); return null; });
    const [asgs, towns, mvg, mvs, capad] = await Promise.all([
      safe('ABS ASGS', identify(ABS + 'ASGS2021/SEARCH', 'all:7,14,16,24,25,30', lat, lon)),
      safe('ABS UCL', U.arcgisQuery(ABS + 'Hosted/ASGS_2021_UCL_Pop/FeatureServer/0', pointQuery(lat, lon, {
        distance: TOWN_KM, units: 'esriSRUnit_Kilometer', returnCentroid: true,
        // 'Remainder of State/Territory' is the catch-all rural UCL and is not a town.
        where: 'persons_ur_2021 >= ' + TOWN_MIN_POP + " AND ucl_name_2021 NOT LIKE 'Remainder%'",
        outFields: 'ucl_code_2021,ucl_name_2021,persons_ur_2021' })).then(ok)),
      safe('NVIS MVG', identify(ENV + 'NVIS_ext_mvg', 'all', lat, lon)),
      safe('NVIS MVS', identify(ENV + 'NVIS_ext_mvs', 'all', lat, lon)),
      safe('CAPAD', U.arcgisQuery(ENV + 'CAPAD/FeatureServer/0', pointQuery(lat, lon, {
        outFields: 'NAME,TYPE,IUCN,AUTHORITY,GOVERNANCE,OVERLAP,GIS_AREA' })).then(ok)),
    ]);
    const g = parseAsgs(asgs);
    return {
      suburb: g.suburb, lga: g.lga, state: g.state, stateName: g.stateName, remoteness: g.remoteness,
      nearestTown: nearestTown(towns, lat, lon, g.uclCode),
      vegetation: vegetation(mvg, mvs),
      protectedArea: protectedArea(capad),
      errors,
    };
  }

  AUF.modules.context = {
    attribution: 'Boundaries and towns: © Commonwealth of Australia (ABS), CC BY 4.0. Vegetation: NVIS 7.0 and protected areas: CAPAD, © Commonwealth of Australia (DCCEEW), CC BY 4.0',
    sources: [
      { name: 'ABS Australian Statistical Geography Standard (ASGS) 2021', url: 'https://www.abs.gov.au/statistics/standards/australian-statistical-geography-standard-asgs-edition-3' },
      { name: 'ABS Urban Centres and Localities 2021 (population)', url: 'https://geo.abs.gov.au/arcgis/rest/services/Hosted/ASGS_2021_UCL_Pop/FeatureServer/0' },
      { name: 'National Vegetation Information System (NVIS) 7.0', url: 'https://www.dcceew.gov.au/environment/land/native-vegetation/national-vegetation-information-system' },
      { name: 'Collaborative Australian Protected Areas Database (CAPAD)', url: 'https://www.dcceew.gov.au/environment/land/nrs/science/capad' },
    ],
    // Results are static per point, so successful lookups are cached by ~100 m cell.
    async forFire(p) {
      const lat = +p.lat, lon = +p.lon;
      if (!isFinite(lat) || !isFinite(lon)) throw new Error('context.forFire: lat/lon required');
      const key = lat.toFixed(3) + ',' + lon.toFixed(3);
      if (cache.has(key)) return cache.get(key);
      const res = await run(lat, lon);
      if (!res.errors.length) cache.set(key, res);
      return res;
    },
  };
})();

// ===== mod-danger.js =====
// AUF.modules.danger: AFDRS 4-day fire danger ratings (+ FBI) per fire weather district, and Total Fire Bans per state.
// Ratings come from Esri Australia's CORS-enabled mirror of the BoM 4-day product (matched BoM exactly in research);
// for VIC the official VicEmergency rating overrides it (FBI still from Esri).
(function () {
  const U = AUF.util;
  const FDR = 'https://services1.arcgis.com/vHnIGBHHqDR6y0CR/arcgis/rest/services/Fire_Districts_-_4_Day_Forecast/FeatureServer/5';
  const QLD_LGA = 'https://services1.arcgis.com/vkTwD8kHw2woKBqV/arcgis/rest/services/LGAs_Firebans_Public_View/FeatureServer/0';
  const FEED = { NSW: 'https://www.rfs.nsw.gov.au/feeds/fdrToban.xml', ACT: 'https://data.esa.act.gov.au/feeds/firedangerrating.xml',
    VIC: 'https://emergency.vic.gov.au/public/osom-fdrtfb.json', VIC_CFA: 'https://www.cfa.vic.gov.au/api/cfa/tfbfdr/viewfdr', SA: 'https://data.eso.sa.gov.au/prod/cfs/criimson/fireDangerRating.xml',
    WA: 'https://api.emergency.wa.gov.au/v1/total-fire-bans' };
  const AGENCY = { NSW: 'NSW RFS', ACT: 'ACT ESA', VIC: 'CFA', SA: 'SA CFS', WA: 'DFES', QLD: 'QFD', TAS: 'TFS', NT: 'NT Fire and Rescue Service / Bushfires NT' };
  const PAGE = { NSW: 'https://www.rfs.nsw.gov.au/fire-information/fdr-and-tobans', ACT: 'https://esa.act.gov.au/be-emergency-ready/total-fire-bans',
    VIC: 'https://www.cfa.vic.gov.au/warnings-restrictions/fire-bans-ratings-and-restrictions/total-fire-bans-fire-danger-ratings',
    SA: 'https://www.cfs.sa.gov.au/warnings-restrictions/restrictions/total-fire-bans-ratings/', WA: 'https://www.dfes.wa.gov.au/hazard-information/bushfire/total-fire-ban',
    QLD: 'https://www.fire.qld.gov.au/safety-education/using-fire-outdoors/fire-bans-and-restrictions',
    TAS: 'https://www.fire.tas.gov.au/Show?pageId=colFireBan', NT: 'https://securent.nt.gov.au/' };
  const STATE_NAME = { TAS: 'Tasmania', NT: 'the Northern Territory' }, RATINGS = ['No Rating', 'Moderate', 'High', 'Extreme', 'Catastrophic'];
  const COLOR = { 'No Rating': '#ffffff', Moderate: '#64bf30', High: '#fedd3a', Extreme: '#f78100', Catastrophic: '#ad0909' };

  // ---- helpers ----
  const TTL = 15 * 60e3, cache = new Map();
  function cached(key, fn) { // failures are dropped; results carrying errors (degraded/fallback) live only 1 min
    const hit = cache.get(key); if (hit && Date.now() - hit.t < hit.ttl) return hit.p;
    const ent = { t: Date.now(), ttl: TTL }; ent.p = Promise.resolve().then(fn); cache.set(key, ent);
    ent.p.then(v => { if (v && v.errors && v.errors.length) ent.ttl = 60e3; }, () => { if (cache.get(key) === ent) cache.delete(key); });
    return ent.p;
  }
  function normRating(s) {
    const k = String(s == null ? '' : s).trim().toLowerCase();
    // RFS writes NONE, CFA NO RATING, VicEmergency NO FORECAST (= FBI < 12: matched Esri/BoM 'No Rating' for all 36 VIC rows)
    if (k === 'none' || k === 'nil' || k === 'no rating' || k === 'no forecast') return 'No Rating';
    return RATINGS.find(r => r.toLowerCase() === k) || null;
  }
  const ratingColor = r => COLOR[normRating(r)] || null;
  const yn = s => { s = String(s == null ? '' : s).trim().toLowerCase(); return ['yes', 'y', 'true'].includes(s) ? true : ['no', 'n', 'false'].includes(s) ? false : null; };
  const normName = s => String(s || '').toLowerCase().replace(/fire district/g, '').replace(/[^a-z0-9]/g, '');
  // 'MOUNT MAGNET, SHIRE OF' / 'Shire of Mount Magnet' / 'Napranum Aboriginal Shire' / ABS 'Central Highlands (Qld)' -> one key
  const normLga = s => String(s || '').toUpperCase().replace(/\(.*?\)/g, '').replace(/\b(SHIRE|CITY|TOWN|MUNICIPALITY|REGIONAL|COUNCIL|ABORIGINAL|AREA|OF|THE)\b/g, '').replace(/[^A-Z0-9]/g, '');
  // A fire's lga may be a string listing several councils ('Shire of Capel, City of Busselton') or an array.
  const lgaKeys = v => Array.from(new Set([].concat(v == null ? [] : v).join(',').split(/[,;|]/).map(normLga).filter(Boolean)));
  const lgaTitle = s => { const m = /^(.*),\s*(SHIRE|CITY|TOWN) OF$/i.exec(s); return U.titleCase(m ? m[2] + ' of ' + m[1] : s).replace(/ Of /g, ' of '); };
  const dayKey = (ms, tz) => { const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }) // local 'YYYY-MM-DD'
    .formatToParts(new Date(ms)).forEach(x => p[x.type] = x.value); return p.year + '-' + p.month + '-' + p.day; };
  const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
  // Forecast day of an Esri row, in the district's own zone: periods end at local midnight (period 1 starts at issue time).
  const rowDate = (r, tz) => r.End_Time ? dayKey(r.End_Time - 1, tz) : r.Start_Time ? dayKey(r.Start_Time, tz) : null;
  const dayStart = (key, tz) => Date.parse(U.localToISO(key + 'T00:00:00', tz));
  // Does [from, to) overlap local day `key`? For today only the rest of the day counts. null bounds are open.
  function overlapsDay(from, to, key, tz, isToday) {
    const a = isToday ? Date.now() : dayStart(key, tz), b = dayStart(addDays(key, 1), tz);
    return (from == null || from < b) && (to == null || to > a);
  }
  const ags = (url, params) => U.arcgisQuery(url, Object.assign({ f: 'json', returnGeometry: 'false' }, params))
    .then(r => { if (!r || r.error) throw new Error('ArcGIS ' + (r && r.error ? r.error.message || r.error.code : 'empty response')); return r; });
  const within = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('timed out after ' + ms / 1e3 + ' s')), ms); })]).finally(() => clearTimeout(t)); };
  const pointQ = (lat, lon) => ({ geometry: lon + ',' + lat, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' });
  function sentence(today, tomorrow, where, noun) {
    const n = noun || 'Total Fire Ban', N = n[0].toUpperCase() + n.slice(1), at = where ? ' in ' + where : '';
    if (today) return N + ' in force today' + (tomorrow ? ' and tomorrow' : '') + at + '.';
    if (tomorrow) return N + ' declared for tomorrow' + at + '.';
    if (today === false) return 'No ' + n + ' today' + (tomorrow === false ? ' or tomorrow' + at + '.' : at + '; tomorrow not yet known.');
    return N + ' status unknown' + (where ? ' for ' + where : '') + '.';
  }

  // ---- Total Fire Ban loaders: each returns { updated, districts: [{name, num?, today, tomorrow, text?}], complete? } ----
  // RFS/ESA "FireDangerMap": Today/Tomorrow are relative to when the file was written. Between local midnight and
  // the ~5am reissue the file is still yesterday's, so its "Tomorrow" is really today.
  async function fdrMap(url, tz) {
    const res = await U.fetchRaw(url);
    const doc = U.parseXML(await res.text());
    const ref = Date.parse(U.txt(doc, 'lastBuildDate')) || Date.parse(res.headers.get('last-modified')) || null;
    const today = dayKey(Date.now(), tz), fd = ref ? dayKey(ref, tz) : today;
    const shift = fd >= today ? 0 : fd === addDays(today, -1) ? 1 : -1;
    const districts = U.els(doc, 'District').map(d => {
      const t = yn(U.txt(d, 'FireBanToday')), m = yn(U.txt(d, 'FireBanTomorrow'));
      return { name: U.txt(d, 'Name'), num: +U.txt(d, 'RegionNumber') || null, today: shift === 0 ? t : shift === 1 ? m : null, tomorrow: shift === 0 ? m : null, councils: U.txt(d, 'Councils') || null };
    });
    if (!districts.length) throw new Error('no districts in ' + url);
    return { updated: U.toISO(ref), districts };
  }
  async function loadACT() {
    try { return await fdrMap(FEED.ACT, U.TZ.ACT); } catch (e) {
      const n = await fdrMap(FEED.NSW, U.TZ.NSW); // RFS feed also carries ACT as district 8
      return { updated: n.updated, source: 'NSW RFS', note: 'ACT ESA feed failed (' + e.message + '); using NSW RFS', districts: n.districts.filter(d => d.num === 8) };
    }
  }
  // VicEmergency osom-fdrtfb.json: results[0..3] = TFB days {issueFor 'dd/mm/yyyy', status 'Y'|'N', declaration, declareList[{name,
  // status 'NO - RESTRICTIONS MAY APPLY'|'YES - TOTAL FIRE BAN…'}]}, results[4..7] = FDR days {issueFor, issueAt, declareList[{name, status rating}]}.
  // Keyed by issueFor, so the post-midnight window (yesterday still listed first) resolves itself.
  const dmy = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(s || '').trim()); return m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : null; };
  const banText = s => /^\s*no\b/i.test(s || '') ? false : /^\s*yes\b|total fire ban/i.test(s || '') ? true : null; // CFA keys on the leading word
  async function loadVicEm() {
    const tz = U.TZ.VIC, today = dayKey(Date.now(), tz), tomorrow = addDays(today, 1), by = new Map(), decl = {};
    // Per-minute cache-buster: CloudFront copies warmed by Origin-less requests lack Access-Control-Allow-Origin.
    const res = await U.fetchRaw(FEED.VIC + '?b=' + Math.floor(Date.now() / 60000), { timeout: 12000 }), r = await res.json(); // short: CFA fallback waits on it
    (r && Array.isArray(r.results) ? r.results : []).forEach(x => {
      const key = dmy(x && x.issueFor); if (!key) return;
      const isTfb = x.declaration != null || /^[YN]$/i.test(x.status || ''); // FDR days carry issueAt and no status
      if (isTfb) decl[key] = x;
      (Array.isArray(x.declareList) ? x.declareList : []).forEach(i => {
        if (!i || !i.name) return;
        const d = by.get(i.name) || { name: i.name, ban: {}, txt: {}, fdr: {} }; by.set(i.name, d);
        if (isTfb) { const b = banText(i.status); d.ban[key] = b != null ? b : /^N$/i.test(x.status || '') ? false : null; d.txt[key] = i.status || null; }
        else { const rt = normRating(i.status); if (rt) d.fdr[key] = rt; }
      });
    });
    if (!by.size) throw new Error('VicEmergency: no districts in osom-fdrtfb.json');
    if (!decl[today] && !decl[tomorrow]) throw new Error('VicEmergency: osom-fdrtfb.json is stale (no TFB day for ' + today + ')'); // -> CFA API
    return { source: 'CFA via VicEmergency', updated: U.toISO(res.headers.get('last-modified')), // file write time (CORS-safelisted header)
      declaration: [today, tomorrow].map(k => decl[k] && decl[k].declaration).filter(Boolean).join(' '),
      districts: Array.from(by.values()).map(d => ({ name: d.name, today: d.ban[today] ?? null, tomorrow: d.ban[tomorrow] ?? null,
        text: [d.txt[today], d.txt[tomorrow]].filter(Boolean).join(' / ') || null, fdr: d.fdr })) };
  }
  async function loadCfa() { // fallback: CFA API, today + tomorrow only
    const tz = U.TZ.VIC, today = dayKey(Date.now(), tz);
    const day = async key => { // form-encoded POST is a CORS "simple" request (no preflight); GET returns 405
      const r = await U.fetchJSON(FEED.VIC_CFA, { method: 'POST', body: 'IssueDate=' + encodeURIComponent(key + ' 0:00:00'), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      const x = Array.isArray(r) ? r[0] : r;
      return x && String(x.IssueDate || '').slice(0, 10) === key ? x : null; // null = nothing issued for that date yet
    };
    const [t, m] = await Promise.all([day(today), day(addDays(today, 1)).catch(() => null)]); // m: tomorrow may not be issued yet
    if (!t && !m) throw new Error('CFA: no forecast for ' + today);
    const info = (x, n) => x && (x.DistrictInformation || []).find(i => i.DistrictName === n);
    const ban = (x, n) => { const d = info(x, n); return d && d.DistrictData ? banText(d.DistrictData) : null; };
    const names = ((t || m).DistrictInformation || []).map(i => i.DistrictName);
    return { source: 'CFA', updated: U.localToISO((t || m).IssueAt, tz), // BoM issue time, Melbourne wall clock
      declaration: [t && t.Declaration, m && m.Declaration].filter(Boolean).join(' '),
      districts: names.map(n => ({ name: n, today: ban(t, n), tomorrow: ban(m, n), text: [info(t, n), info(m, n)].filter(Boolean).map(d => d.DistrictData).join(' / ') || null,
        fdr: Object.fromEntries([t, m].filter(Boolean).map(x => [String(x.IssueDate).slice(0, 10), normRating((info(x, n) || {}).DistrictRating)]).filter(e => e[1])) })) };
  }
  async function loadVIC() {
    try { return await loadVicEm(); } catch (e) {
      let r; try { r = await loadCfa(); } catch (e2) { throw new Error('VicEmergency: ' + e.message + '; CFA API: ' + e2.message); }
      return Object.assign(r, { note: 'VicEmergency feed failed; using the CFA API.', errors: ['VIC: VicEmergency osom-fdrtfb.json failed (' + e.message + '); used CFA API fallback'] });
    }
  }
  async function loadSA() {
    const doc = await U.fetchXML(FEED.SA);
    const tz = U.TZ.SA, today = dayKey(Date.now(), tz), tomorrow = addDays(today, 1);
    const districts = U.els(doc, 'area').filter(a => a.getAttribute('type') === 'fire-district').map(a => {
      const ban = {};
      U.els(a, 'forecast-period').forEach(p => {
        // Periods 1 and 2 are both today; key by the local wall-clock date (this feed's offsets have had DST errors).
        const key = String(p.getAttribute('start-time-local') || '').slice(0, 10);
        const t = U.els(p, 'text').find(x => x.getAttribute('type') === 'fire_ban');
        if (key && t && !(key in ban)) ban[key] = yn(U.txt(t));
      });
      return { name: a.getAttribute('description'), today: ban[today] ?? null, tomorrow: ban[tomorrow] ?? null };
    });
    if (!districts.length) throw new Error('SA CFS: no districts');
    // <updated> carries the wrong offset in DST (+09:30), but its wall clock is right.
    return { updated: U.localToISO(U.txt(doc, 'updated').slice(0, 19), tz), districts };
  }
  async function loadWA() {
    const r = await U.fetchJSON(FEED.WA);
    const tz = U.TZ.WA, today = dayKey(Date.now(), tz), by = new Map();
    const perth = s => { s = String(s || ''); if (/^\d{4}-\d\d-\d\d$/.test(s)) s += 'T00:00:00'; return Date.parse(/Z$|[+-]\d\d:?\d\d$/i.test(s) ? s : U.localToISO(s, tz)); }; // zone-less = Perth
    // Schema from the emergency.wa.gov.au bundle (no ban was active to sample): fire-ban-lga ('MOUNT MAGNET, SHIRE OF'),
    // ban-level ('Ban' | 'No ban' | 'No ban - revoked'), date-of-ban, expiry, ban-duration. Only LGAs with a declaration are listed.
    (r && r.totalFireBans || []).forEach(b => {
      const raw = b['fire-ban-lga'] || b.lga; if (!raw) return;
      const on = b['ban-level'] === 'Ban', d = perth(b['date-of-ban']), dk = isNaN(d) ? null : dayKey(d, tz);
      const from = dk ? dayStart(dk, tz) : null, to = (b.expiry && perth(b.expiry)) || (dk ? dayStart(addDays(dk, 1), tz) : null);
      const cur = by.get(raw) || { name: lgaTitle(raw), key: normLga(raw), today: false, tomorrow: false, text: null, url: null };
      cur.today = cur.today || (on && overlapsDay(from, to, today, tz, true));
      cur.tomorrow = cur.tomorrow || (on && overlapsDay(from, to, addDays(today, 1), tz));
      if (on) cur.text = [b['ban-level'], b['ban-duration'], dk].filter(Boolean).join(' · ');
      by.set(raw, cur);
    });
    return { complete: true, sparse: true, updated: null, districts: Array.from(by.values()) }; // sparse: unlisted LGA = no ban
  }
  const QLD_FIELDS = 'SHIRE_NAME,HASFIREBAN,DATE_FROM,DATE_TO,Link';
  // QLD declares Local Fire Bans per council (LGA), not district TFBs. HASFIREBAN is 'No Fire Ban' or the ban text.
  function qldLga(a) {
    const tz = U.TZ.QLD, today = dayKey(Date.now(), tz), on = !!a.HASFIREBAN && !/^no fire ban/i.test(a.HASFIREBAN);
    return { name: a.SHIRE_NAME, key: normLga(a.SHIRE_NAME), today: on && overlapsDay(a.DATE_FROM, a.DATE_TO, today, tz, true),
      tomorrow: !on ? false : a.DATE_TO == null ? null : overlapsDay(a.DATE_FROM, a.DATE_TO, addDays(today, 1), tz),
      text: on ? a.HASFIREBAN : null, url: a.Link || null };
  }
  async function loadQLD() {
    const r = await ags(QLD_LGA, { where: '1=1', outFields: QLD_FIELDS });
    return { complete: true, updated: null, noun: 'local fire ban', note: 'QLD declares local fire bans per council (LGA), not district Total Fire Bans.', districts: (r.features || []).map(f => qldLga(f.attributes || {})) };
  }
  const loadNSW = () => fdrMap(FEED.NSW, U.TZ.NSW).then(r => Object.assign(r, { districts: r.districts.filter(d => d.num !== 8) })); // ACT reported separately
  const LOADERS = { NSW: loadNSW, ACT: loadACT, VIC: loadVIC, SA: loadSA, WA: loadWA, QLD: loadQLD };
  const stateTfb = st => cached('tfb:' + st, async () => Object.assign({ source: AGENCY[st], url: PAGE[st] }, await LOADERS[st]()));
  const onList = (s, k) => s.districts.filter(x => x[k] === true).map(x => x.name);
  // Any ban in the state? false only when the list is complete (WA/QLD) or every district says no.
  const anyBan = (s, k) => onList(s, k).length ? true : (s.complete || (s.districts.length && s.districts.every(x => x[k] === false))) ? false : null;
  const noFeed = st => ({ today: null, tomorrow: null, source: AGENCY[st] || null, url: PAGE[st] || null, district: null, updated: null,
    text: 'No browser-readable Total Fire Ban feed exists for ' + (STATE_NAME[st] || st || 'this location') + '; check ' + (AGENCY[st] || 'the state fire agency') + '.' });

  // WA/QLD council bans: match the fire's own council(s). null = can't tell from this table.
  function byLga(s, lga) {
    const keys = lgaKeys(lga); if (!keys.length) return null;
    const hit = s.districts.filter(x => keys.includes(x.key));
    if (!hit.length) return s.sparse ? { name: lgaTitle([].concat(lga).join(', ')), today: false, tomorrow: false } : null;
    const any = k => hit.some(x => x[k]) ? true : hit.every(x => x[k] === false) ? false : null; // a fire spanning councils: any ban counts
    return hit.length === 1 ? hit[0] : { name: hit.map(x => x.name).join(', '), today: any('today'), tomorrow: any('tomorrow'),
      text: hit.map(x => x.text).filter(Boolean).join('; ') || null, url: (hit.find(x => x.url) || {}).url || null };
  }
  async function tfbForFire(state, d, f, errors) {
    if (!LOADERS[state]) return noFeed(state);
    let m = null, s = null, sErr = null;
    try { s = await stateTfb(state); (s.errors || []).forEach(e => errors.push('tfb: ' + e)); } catch (e) { sErr = e; }
    if (s && f.lga && (state === 'WA' || state === 'QLD')) m = byLga(s, f.lga); // the fire's own council
    if (!m && state === 'QLD') { // no/unknown lga: council at the fire's point
      try {
        const a = ((await cached('qldpt:' + f.lat.toFixed(3) + ',' + f.lon.toFixed(3), () => ags(QLD_LGA, Object.assign(pointQ(f.lat, f.lon), { outFields: QLD_FIELDS })))).features || [])[0];
        if (a) m = qldLga(a.attributes || {});
      } catch (e) { errors.push('tfb: QLD council lookup: ' + e.message); }
    }
    if (sErr) { if (!m) throw sErr; errors.push('tfb: ' + sErr.message); } // QLD point lookup still answered
    if (!m && state === 'ACT') m = s.districts[0] || null;
    else if (!m && d && state !== 'QLD' && state !== 'WA') m = s.districts.find(x => (state === 'NSW' && x.num != null && x.num === d.DIST_NO) || normName(x.name) === normName(d.DIST_NAME)) || null;
    const noun = state === 'QLD' ? 'local fire ban' : (s && s.noun) || 'Total Fire Ban', src = s ? s.source : AGENCY[state], url = s ? s.url : PAGE[state], upd = (s && s.updated) || null;
    if (m) return { today: m.today, tomorrow: m.tomorrow, source: src, url: m.url || url, district: m.name, updated: upd,
      text: sentence(m.today, m.tomorrow, m.name, noun) + ((state === 'QLD' || state === 'WA') && m.text && (m.today || m.tomorrow) && !/^local fire ban$/i.test(m.text) ? ' (' + m.text + ')' : '') };
    // Unmatched (e.g. WA fire without an LGA): only a statewide "no bans anywhere" is definitive.
    const st = k => anyBan(s, k) ? null : anyBan(s, k), on = onList(s, 'today');
    return { today: st('today'), tomorrow: st('tomorrow'), source: src, url, district: null, updated: upd,
      text: on.length ? noun[0].toUpperCase() + noun.slice(1) + ' today in: ' + on.join(', ') + '. Check whether it applies to this fire.' : sentence(st('today'), st('tomorrow'), state, noun) };
  }

  // ---- public API ----
  const FDR_FIELDS = 'AAC,DIST_NO,DIST_NAME,STATE_CODE,Forecast_Period,FireDanger,FireBehavIndex,Start_Time,End_Time';
  async function districtAt(lat, lon, state) {
    const q = extra => ags(FDR, Object.assign(pointQ(lat, lon), { outFields: FDR_FIELDS, orderByFields: 'Forecast_Period' }, extra));
    let rows = (await q()).features || [];
    if (!rows.length) rows = (await q({ distance: 10, units: 'esriSRUnit_Kilometer' })).features || []; // coast/islands just outside a polygon
    rows = rows.map(r => r.attributes || {}); if (!rows.length) return null;
    const pick = rows.find(r => r.STATE_CODE === state) || rows[0]; // a border point can hit two districts
    return rows.filter(r => r.AAC === pick.AAC);
  }

  async function forFire(arg) {
    const f = Object.assign({}, arg || {}); f.lat = +f.lat; f.lon = +f.lon;
    if (!isFinite(f.lat) || !isFinite(f.lon)) throw new Error('danger.forFire needs lat/lon');
    // f.lga (optional, string or array): the fire's council(s), used for WA/QLD council-level bans.
    const st0 = String(f.state || '').toUpperCase(), key = ['fire', f.lat.toFixed(3), f.lon.toFixed(3), st0, lgaKeys(f.lga).join(',')].join('|');
    return cached(key, async () => {
      const errors = []; let rows = null;
      try { rows = await districtAt(f.lat, f.lon, st0); } catch (e) { errors.push('ratings: ' + e.message); }
      const d = rows && rows[0], state = (d && d.STATE_CODE) || st0 || null; // the district's jurisdiction decides the TFB (ACT = NSW_FW008)
      // tz: IANA zone of the fire's state, i.e. the jurisdiction whose district/TFB applies (only a point that falls in another
      // state's district differs). days[].date and tfb today/tomorrow are local dates in this zone, so the UI can mark today.
      const tz = U.TZ[state] || U.TZ[st0] || U.TZ.NSW, now = Date.now(), seen = new Set();
      let days = [], ratingSource = rows && rows.length ? 'BoM via Esri Australia' : null;
      (rows || []).filter(r => !(r.End_Time <= now)).sort((a, b) => a.Forecast_Period - b.Forecast_Period).forEach(r => {
        const date = rowDate(r, tz), rating = normRating(r.FireDanger), fbi = r.FireBehavIndex == null ? null : +r.FireBehavIndex;
        if (date && !seen.has(date) && (rating || fbi != null)) { seen.add(date); days.push({ date, rating, fbi }); }
      });
      if (state === 'VIC' && d) { // official VicEmergency/CFA ratings override Esri's; FBI stays from Esri
        try {
          const s = await stateTfb('VIC'), v = s.districts.find(x => normName(x.name) === normName(d.DIST_NAME)), today = dayKey(now, tz);
          Object.keys((v && v.fdr) || {}).filter(k => k >= today).forEach(k => { const x = days.find(y => y.date === k); if (x) x.rating = v.fdr[k]; else days.push({ date: k, rating: v.fdr[k], fbi: null }); });
          if (v && Object.keys(v.fdr || {}).length) { days = days.sort((a, b) => a.date < b.date ? -1 : 1).slice(0, 4); ratingSource = s.source + ' (FBI: BoM via Esri Australia)'; }
          else errors.push('ratings: no VicEmergency rating for ' + d.DIST_NAME);
        } catch (e) { errors.push('ratings: VIC official ratings unavailable (' + e.message + '); showing BoM via Esri'); }
      }
      if (rows && rows.length && !days.length) errors.push('ratings: no current forecast for this district in the layer');
      let tfb; try { tfb = await tfbForFire(state, d, f, errors); }
      catch (e) { errors.push('tfb: ' + e.message); tfb = { today: null, tomorrow: null, text: 'Total Fire Ban status unavailable (' + e.message + ').', source: AGENCY[state] || null, url: PAGE[state] || null, district: null, updated: null }; }
      return { district: d ? d.DIST_NAME : null, aac: d ? d.AAC : null, state, tz, days, ratingSource, tfb, errors }; // errors -> cached 1 min only
    });
  }

  // districtsLayer(n): day n = the district's local today + n-1. Forecast_Period drifts from that (NSW/VIC/WA/NT keep
  // yesterday as period 1 until the ~5am reissue syncs; after the afternoon issue QLD/SA/TAS period 1 is tomorrow),
  // so period-1 polygons are joined to all 556 rating rows by AAC + date. VIC uses the official VicEmergency rating.
  // A district with no rating for that day gets rating 'No Rating', fbi null, noData true (UI shows "not yet issued").
  const tzOf = st => U.TZ[st] || U.TZ.NSW;
  async function districtsLayer(period) {
    const n = Math.min(4, Math.max(1, parseInt(period, 10) || 1)), by = new Map(), errors = [];
    // VIC official ratings are capped at 8 s so a slow VicEmergency/CFA never holds up the national layer.
    const [fc, rows, vic] = await Promise.all([cached('geom', () => U.arcgisQuery(FDR, { where: 'Forecast_Period=1', outFields: 'AAC,DIST_NAME,STATE_CODE', geometryPrecision: 3, maxAllowableOffset: 0.02, f: 'geojson' })
      .then(fc => { if (!fc || fc.error || !Array.isArray(fc.features)) throw new Error('Fire districts layer: ' + (fc && fc.error ? fc.error.message : 'bad response')); return fc; })),
      cached('rows', () => ags(FDR, { where: '1=1', outFields: 'AAC,STATE_CODE,FireDanger,FireBehavIndex,Start_Time,End_Time' })),
      within(stateTfb('VIC'), 8000).then(s => { (s.errors || []).forEach(e => errors.push(e)); return new Map(s.districts.map(x => [normName(x.name), x.fdr || {}])); },
        e => { errors.push('VIC official ratings unavailable (' + e.message + '); using BoM via Esri'); return null; })]);
    (rows.features || []).forEach(x => { const r = x.attributes || {}; by.set(r.AAC + '|' + rowDate(r, tzOf(r.STATE_CODE)), r); });
    const out = { type: 'FeatureCollection', features: fc.features.map(ft => {
      const a = ft.properties || {}, g = U.polygonsOnly(ft.geometry), date = addDays(dayKey(Date.now(), tzOf(a.STATE_CODE)), n - 1);
      const r = by.get(a.AAC + '|' + date) || {}, rating = (a.STATE_CODE === 'VIC' && vic && (vic.get(normName(a.DIST_NAME)) || {})[date]) || normRating(r.FireDanger);
      return g && { type: 'Feature', geometry: g, properties: { name: a.DIST_NAME || null, aac: a.AAC || null, state: a.STATE_CODE || null, rating: rating || 'No Rating',
        fbi: r.FireBehavIndex == null ? null : +r.FireBehavIndex, date, color: rating ? COLOR[rating] : null, noData: !rating } };
    }).filter(Boolean) };
    if (errors.length) out.errors = errors;
    return out;
  }

  async function tfbSummary() {
    const out = {}, blank = { today: null, tomorrow: null, districts: [], districtsTomorrow: [], updated: null };
    const rows = await Promise.all(Object.keys(LOADERS).map(st => stateTfb(st).then(s => [st, { today: anyBan(s, 'today'), tomorrow: anyBan(s, 'tomorrow'),
      districts: onList(s, 'today'), districtsTomorrow: onList(s, 'tomorrow'), source: s.source, url: s.url, updated: s.updated || null, note: [s.note, s.declaration].filter(Boolean).join(' ') || null, errors: s.errors || [] }],
    e => [st, Object.assign({}, blank, { source: AGENCY[st], url: PAGE[st], error: e.message })])));
    rows.forEach(([st, v]) => out[st] = v);
    ['TAS', 'NT'].forEach(st => { const n = noFeed(st); out[st] = Object.assign({}, blank, { source: n.source, url: n.url, note: n.text }); });
    return out;
  }

  AUF.modules.danger = {
    attribution: 'Fire danger ratings © Bureau of Meteorology, via Esri Australia "Fire Districts – 4 Day Forecast" (reference only). VIC ratings and Total Fire Bans: CFA via VicEmergency (CFA API fallback). Total Fire Bans: NSW RFS, ACT ESA, SA CFS, DFES, QFD (council bans). ACT fire danger ratings and Total Fire Bans © ACT Emergency Services Agency, CC BY 4.0.',
    sources: [{ name: 'Esri Australia – Fire Districts 4 Day Forecast (BoM AFDRS)', url: 'https://www.arcgis.com/home/item.html?id=b8505ee34f414a5a842b0f0a32ea3e94' },
      { name: 'NSW RFS – Fire Danger Ratings and Total Fire Bans', url: FEED.NSW }, { name: 'ACT ESA – Fire Danger Rating Meter', url: FEED.ACT },
      { name: 'VicEmergency – Fire danger ratings and Total Fire Bans (CFA)', url: FEED.VIC }, { name: 'CFA – Total Fire Bans and Ratings (fallback API)', url: PAGE.VIC }, { name: 'SA CFS – Fire Danger and Total Fire Ban', url: FEED.SA },
      { name: 'DFES – EmergencyWA Total Fire Bans', url: 'https://www.emergency.wa.gov.au/' }, { name: 'QFD – Local fire bans by council', url: PAGE.QLD }],
    ratings: RATINGS,
    ratingColor, forFire, districtsLayer, tfbSummary,
  };
})();

// ===== mod-hotspots.js =====
// Satellite hotspots: Geoscience Australia DEA Hotspots (primary), NASA FIRMS firms2 mirror (fallback for national()),
// plus WMS overlays (NAFI fire scars, DEA hotspots raster).
(function () {
  const U = AUF.util;
  const DEA_WFS = 'https://hotspots.dea.ga.gov.au/geoserver/public/wfs';
  const DEA_WMS = 'https://hotspots.dea.ga.gov.au/geoserver/public/wms';
  const NAFI_WMS = 'https://firenorth.org.au/geoserver/public/wms';
  const FIRMS = 'https://firms2.modaps.eosdis.nasa.gov/data/active_fire/'; // the main firms.* host sends no CORS header
  // latitude/longitude are 4-dp copies of the geometry; asking for them instead of `location` makes the JSON ~25% smaller
  // (GeoServer then returns geometry:null and we build the Point ourselves).
  const PROPS = 'latitude,longitude,satellite,product,confidence,power,datetime,australian_state';
  const POLAR = "product IN ('AFIMG','MOD14')"; // VIIRS 375 m + MODIS 1 km. AFMOD / LANDGATE * are re-detections of the same pixels.
  const AHI = "product = 'BRIGHT AHI'";         // Himawari-9, every 10 min, 2 km pixels
  const LIVE_H = 3;                             // Himawari 'live' subset window
  const NATIONAL_CAP = 20000;                   // rows (incl. duplicates), ~15 B each gzipped, so ~300 KB worst case (newest kept)
  const POLAR_CAP = 5000;                       // nearFire rows (~70 KB gzipped worst case)
  const AU_BOUNDS = [[-44.5, 112], [-9, 154.5]];
  const ATTR_DEA = '© Commonwealth of Australia (Geoscience Australia), DEA Hotspots, CC BY 4.0';
  const ATTR_FIRMS = 'NASA LANCE FIRMS (ESDIS)';
  const ATTR_NAFI = 'Fire scars: NAFI, Charles Darwin University';

  const qs = (p) => Object.keys(p).map(k => k + '=' + encodeURIComponent(p[k])).join('&');
  const clamp = (v, lo, hi, d) => { v = +v; return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const r2 = (v) => Math.round(v * 100) / 100;
  const num = (v) => (v == null || v === '' || !isFinite(+v)) ? null : +v;

  // CloudFront in front of GeoServer caches identical URLs (seen: age 549 s, no Cache-Control), so add a time bucket.
  // Viewers in the same bucket still share the CDN copy.
  const bucket = (ms) => Math.floor(Date.now() / ms);
  // Build our own https URL every time. GeoServer's paging 'next' links come back as http:// (mixed content), so never follow them.
  function wfsURL(cql, extra) {
    return DEA_WFS + '?' + qs(Object.assign({ service: 'WFS', version: '2.0.0', request: 'GetFeature', typeNames: 'public:hotspots_three_days',
      outputFormat: 'application/json', propertyName: PROPS, sortBy: 'datetime D', CQL_FILTER: cql, _: bucket(3e5) }, extra || {}));
  }
  async function wfs(cql, count) {
    const fc = await U.fetchJSON(wfsURL(cql, { count }), { timeout: 30000 });
    if (!fc || !Array.isArray(fc.features)) throw new Error('DEA WFS: unexpected response');
    return fc;
  }

  function feature(p, now, live) {
    const t = U.toISO(p.datetime); // DEA JSON datetimes are UTC with 'Z' (the CSV output drops the Z, so we use JSON)
    const lat = num(p.latitude), lon = num(p.longitude);
    if (!t || lat == null || lon == null) return null;
    const props = { t, ageH: r2((now - Date.parse(t)) / 3.6e6), sat: p.satellite || null, product: p.product || null,
      conf: num(p.confidence), frp: num(p.power) != null && p.power >= 0 ? +p.power : null, // Landgate rows use -1 for "no FRP"
      state: U.clean(p.australian_state) }; // 'NT ', 'WA ', 'SA ' are space padded
    if (live) props.live = true;
    return { type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props };
  }
  // DEA loads each VIIRS pass from two overlapping granule files (same start, different end time), so about a third of
  // AFIMG rows are exact copies (same lat/lon, datetime and satellite). Keep one of each.
  function toFeatures(fc, now, live) {
    const seen = new Set();
    return fc.features.map(f => feature(f.properties || {}, now, live)).filter(f => {
      if (!f) return false;
      const p = f.properties, k = f.geometry.coordinates.join(',') + p.t + p.sat + p.product;
      return seen.has(k) ? false : (seen.add(k), true);
    });
  }
  // Himawari re-detects the same fixed 2 km pixel every 10 min: keep the newest per pixel (input is newest first), n = detections.
  function dedupePixels(feats) {
    const seen = new Map();
    for (const f of feats) {
      const k = f.geometry.coordinates.join(','), first = seen.get(k);
      if (first) { first.properties.n++; if (f.properties.frp != null && f.properties.frp > (first.properties.frpMax || 0)) first.properties.frpMax = f.properties.frp; }
      else { f.properties.n = 1; f.properties.frpMax = f.properties.frp; seen.set(k, f); }
    }
    return Array.from(seen.values());
  }
  const byNewest = (a, b) => (b.properties.t < a.properties.t ? -1 : b.properties.t > a.properties.t ? 1 : 0);

  // ---- FIRMS fallback (VIIRS NOAA-21 + NOAA-20, Australia/NZ region CSVs, no key) ----
  const FIRMS_FILES = { 'NOAA 21': 'noaa-21-viirs-c2/csv/J2_VIIRS_C2', 'NOAA 20': 'noaa-20-viirs-c2/csv/J1_VIIRS_C2' };
  const FIRMS_CONF = { low: 30, nominal: 80, high: 100 }; // same scale DEA uses for AFIMG
  // FIRMS has no state field. Use coarse straight-line borders. This is approximate within ~20 km of a border and is used only by the fallback.
  const MURRAY = [[141, -34], [142.2, -34.2], [143.6, -35.4], [144.8, -36.1], [147, -36.05], [148.2, -36.8], [150, -37.5]]; // VIC/NSW
  function approxState(lon, lat) {
    if (lat < -39.2) return 'TAS';
    if (lon < 129) return 'WA';
    if (lon < 141) return lat > -26 ? (lon < 138 ? 'NT' : 'QLD') : 'SA';
    if (lat > (lon < 151 ? -29 : -28.9 + (lon - 151) * 0.28)) return 'QLD';
    let i = 1; while (i < MURRAY.length - 1 && lon > MURRAY[i][0]) i++;
    const [a, b] = [MURRAY[i - 1], MURRAY[i]];
    return lat < a[1] + (b[1] - a[1]) * (lon - a[0]) / (b[0] - a[0]) ? 'VIC' : 'NSW';
  }
  async function firmsNational(hours, now, errors) {
    // The "_24h" files actually span ~40 h, so always filter on acq_date/acq_time (both UTC).
    const span = hours <= 24 ? '24h' : hours <= 48 ? '48h' : '7d';
    const feats = [];
    let ok = 0;
    await Promise.all(Object.keys(FIRMS_FILES).map(async (sat) => {
      try {
        const lines = (await U.fetchText(FIRMS + FIRMS_FILES[sat] + '_Australia_NewZealand_' + span + '.csv', { timeout: 30000 })).trim().split(/\r?\n/);
        const h = lines.shift().split(',');
        const ix = (k) => h.indexOf(k);
        const iLat = ix('latitude'), iLon = ix('longitude'), iD = ix('acq_date'), iT = ix('acq_time'), iC = ix('confidence'), iF = ix('frp');
        if (iLat < 0 || iLon < 0 || iD < 0 || iT < 0) throw new Error('unexpected CSV header');
        for (const line of lines) {
          const c = line.split(','), lat = +c[iLat], lon = +c[iLon];
          if (!(lon > 112 && lon < 155 && lat < -9 && lat > -45)) continue; // drop New Zealand / ocean
          // The region file reaches north to -10, so it also holds West Timor/Rote/Sumba and PNG (Milne Bay) detections.
          if ((lat > -12.6 && lon < 129.4) || (lat > -12 && lon > 144.5)) continue;
          const tm = String(c[iT] || '').padStart(4, '0');
          const t = U.toISO(c[iD] + 'T' + tm.slice(0, 2) + ':' + tm.slice(2) + ':00Z');
          if (!t || now - Date.parse(t) > hours * 3.6e6) continue;
          feats.push(feature({ latitude: Math.round(lat * 1e4) / 1e4, longitude: Math.round(lon * 1e4) / 1e4, datetime: t, satellite: sat,
            product: 'AFIMG', confidence: FIRMS_CONF[c[iC]] != null ? FIRMS_CONF[c[iC]] : num(c[iC]), power: c[iF],
            australian_state: approxState(lon, lat) }, now));
        }
        ok++;
      } catch (e) { errors.push('FIRMS ' + sat + ': ' + e.message); }
    }));
    if (!ok) throw new Error('Hotspots unavailable (DEA and FIRMS both failed): ' + errors.join('; '));
    return feats.filter(Boolean).sort(byNewest);
  }

  // ---- national layer ----
  async function national(opts) {
    opts = opts || {};
    // opts.after: leave out the newest `after` hours (the app adds 24–72 h to a 24 h set it already has). The Himawari
    // live subset is the newest few hours, so it comes only without `after`. The NASA FIRMS fallback ignores `after`.
    const hours = clamp(opts.hours, 1, 72, 24), after = clamp(opts.after, 0, hours - 1, 0), live = opts.live !== false && !after, now = Date.now(), errors = [];
    // Rows come newest first, so the cap must cover the whole window or the oldest detections silently drop out.
    // ~37k rows (duplicates included) in a busy 72 h window → allow 60k for 72 h (~0.9 MB gzipped).
    const cap = opts.cap || (hours > 24 ? NATIONAL_CAP * 3 : NATIONAL_CAP);
    const base = 'australian_state IS NOT NULL AND hours_since_hotspot<'; // hours_since_hotspot is computed at query time
    const [polar, ahi] = await Promise.all([
      wfs(base + hours + (after ? ' AND hours_since_hotspot>=' + after : '') + ' AND ' + POLAR, cap).catch(e => { errors.push('DEA: ' + e.message); return null; }),
      live ? wfs(base + Math.min(hours, LIVE_H) + ' AND ' + AHI, 5000).catch(e => { errors.push('DEA Himawari: ' + e.message); return null; }) : null,
    ]);
    let features, source, matched = null, rows = 0;
    if (polar) {
      features = toFeatures(polar, now, false);
      matched = num(polar.numberMatched); // counts rows, duplicates included
      rows = polar.features.length;
      source = 'DEA Hotspots';
    } else {
      features = await firmsNational(hours, now, errors);
      source = 'NASA FIRMS';
    }
    const liveFeats = ahi ? dedupePixels(toFeatures(ahi, now, true)) : [];
    const meta = { source, fetchedAt: new Date(now).toISOString(), hours, liveHours: live ? Math.min(hours, LIVE_H) : 0,
      counts: { polar: features.length, live: liveFeats.length, dropped: rows ? rows - features.length : 0 }, // dropped = duplicate/invalid rows
      matched, truncated: matched != null && matched > rows, attribution: source === 'NASA FIRMS' ? ATTR_FIRMS : ATTR_DEA, errors };
    console.log('[hotspots] ' + source + ': ' + features.length + ' polar-orbiter + ' + liveFeats.length + ' Himawari (last ' + meta.liveHours + ' h)' +
      (meta.truncated ? ' (capped, ' + matched + ' matched)' : ''));
    // Oldest first, Himawari last, so the freshest points draw on top in Leaflet.
    return { type: 'FeatureCollection', features: features.reverse().concat(liveFeats.reverse()), meta };
  }

  // ---- hotspots around one fire ----
  async function nearFire(opts) {
    opts = opts || {};
    const lat = num(opts.lat), lon = num(opts.lon);
    if (lat == null || lon == null) throw new Error('nearFire needs lat/lon');
    const km = clamp(opts.km, 0.1, 100, 10), hours = clamp(opts.hours, 1, 72, 72), now = Date.now(), errors = [];
    // Axis-order gotcha: without the SRID=4326; prefix GeoServer reads POINT(a b) as lat lon. With it, it is lon lat.
    const near = 'DWITHIN(location,SRID=4326;POINT(' + lon + ' ' + lat + '),' + km + ',kilometers) AND hours_since_hotspot<';
    const [polar, ahi] = await Promise.all([
      wfs(near + hours + ' AND ' + POLAR, POLAR_CAP), // fetch enough for exact stats, return only the newest 300 points
      wfs(near + Math.min(hours, LIVE_H) + ' AND ' + AHI, 1000).catch(e => { errors.push('DEA Himawari: ' + e.message); return null; }),
    ]);
    // DWITHIN overshoots by 2-4% (10 km returns points up to ~10.4 km), and numberMatched counts duplicate rows,
    // so trim to the true great-circle distance and count on the client.
    const inside = (f) => U.haversineKm(lat, lon, f.geometry.coordinates[1], f.geometry.coordinates[0]) <= km;
    const pts = toFeatures(polar, now, false).filter(inside), liveAll = ahi ? toFeatures(ahi, now, true).filter(inside) : [];
    const livePts = dedupePixels(liveAll.slice());
    const matched = num(polar.numberMatched), rows = polar.features.length, truncated = matched != null && matched > rows;
    const bySat = {};
    let maxFrp = null, count24 = 0;
    for (const f of pts) {
      const p = f.properties;
      bySat[p.sat || 'unknown'] = (bySat[p.sat || 'unknown'] || 0) + 1;
      if (p.ageH <= 24) count24++;
      if (p.frp != null && (maxFrp == null || p.frp > maxFrp)) maxFrp = p.frp;
    }
    const all = pts.slice(0, 300).concat(livePts.slice(0, 60)).sort(byNewest);
    return {
      // count72 = unique polar detections in the requested window (max 72 h). If capped, the stats cover the newest
      // POLAR_CAP rows and count72 is scaled from numberMatched (approximate).
      count24, count72: truncated ? Math.round(matched * pts.length / rows) : pts.length,
      latest: all.length ? all[0].properties.t : null,         // newest heat signal, Himawari included
      latestPolar: pts.length ? pts[0].properties.t : null,
      maxFrp, bySat,
      live: { hours: Math.min(hours, LIVE_H), count: liveAll.length, pixels: livePts.length,
        latest: livePts.length ? livePts[0].properties.t : null, maxFrp: livePts.reduce((m, f) => f.properties.frpMax != null && (m == null || f.properties.frpMax > m) ? f.properties.frpMax : m, null) },
      km, hours, truncated, errors,
      points: { type: 'FeatureCollection', features: all },
    };
  }

  // ---- WMS overlays (Leaflet L.tileLayer.wms: pass url + {layers, format, transparent, opacity, bounds, attribution}) ----
  function overlays() {
    // Leaflet appends its WMS params with '&' when the url already has a '?', so the CQL filter can ride in the url.
    // Call overlays() again on each refresh to get a fresh cache bucket for the DEA layer.
    const deaCql = 'australian_state IS NOT NULL AND hours_since_hotspot<24';
    return [
      { id: 'nafi-firescars', name: 'Fire scars this year, by month (NAFI, northern Australia)',
        url: NAFI_WMS, layers: 'fsm_current', styles: '', format: 'image/png', transparent: true, opacity: 0.7,
        bounds: [[-34.5, 112.92], [-9.33, 154.0]], attribution: ATTR_NAFI,
        note: 'Burnt areas mapped from satellite imagery for the current calendar year, coloured by month of burn. Updated every week or two; not real time.' },
      { id: 'dea-hotspots-wms', name: 'Satellite hotspots, last 24 h (DEA raster)',
        url: DEA_WMS + '?' + qs({ CQL_FILTER: deaCql, _: bucket(6e5) }), layers: 'public:hotspots_three_days', styles: '', format: 'image/png',
        transparent: true, opacity: 0.85, bounds: AU_BOUNDS, attribution: ATTR_DEA,
        note: 'Image alternative to the point layer. All products incl. Himawari; click-through via WMS GetFeatureInfo (info_format=application/json).' },
    ];
  }

  AUF.modules.hotspots = {
    national, nearFire, overlays,
    attribution: ATTR_DEA + '; ' + ATTR_FIRMS + '; ' + ATTR_NAFI,
    sources: [
      { name: 'Geoscience Australia DEA Hotspots', url: 'https://hotspots.dea.ga.gov.au/' },
      { name: 'NASA FIRMS (fallback)', url: 'https://firms.modaps.eosdis.nasa.gov/' },
      { name: 'NAFI – North Australia & Rangelands Fire Information', url: 'https://firenorth.org.au/' },
    ],
  };
})();

// ===== mod-perimeters.js =====
// Geoscience Australia national fire extents (Digital Atlas): Near Real-Time layer + 3-hourly season accumulation.
// Registers AUF.modules.perimeters = { national(), seasonToDate(), attach(fires, fc), attribution, sources }.
(function () {
  const U = AUF.util;
  const BASE = 'https://services-ap1.arcgis.com/ypkPEy1AmwPKGNNv/arcgis/rest/services/';
  const NRT = BASE + 'Near_Real_Time_Bushfire_Boundaries_view/FeatureServer/3';
  const ACC = BASE + '3-Hourly_Bushfire_Accumulation_2_view/FeatureServer/3';
  const FIELDS = 'OBJECTID,fire_id,fire_name,fire_type,ignition_date,capt_date,capt_method,area_ha,perim_km,state,agency,date_retrieved';
  const LABEL = { nrt: 'GA Near Real-Time Bushfire Extents', acc: 'GA 3-hourly Bushfire Accumulation' };
  const PAGE = 2000;                        // layer maxRecordCount
  const ID_STATES = ['NSW', 'VIC', 'TAS'];  // GA fire_id = agency incident no; these extents join by ID only
  const MATCH_KM = 2;

  // GA quirk (verified 2026-10-06 against QFES Operational Burnt Areas last_edited, exact to the second): QLD dates are
  // the true UTC instant minus 10 h (GA treated UTC as local time). NSW/VIC/ACT/WA are true UTC (NSW = RFS 'UPDATED').
  // TAS capt_date is likewise shifted, but once corrected it is only TFS's TransferDate (= GA's own fetch time, the same
  // for every TAS row), not a mapping time, so TAS gets captured = null rather than a misleading "mapped just now".
  const SHIFTED = { QLD: U.TZ.QLD };
  function gaTime(ms, state) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0 || state === 'TAS') return null;
    const tz = SHIFTED[state];
    if (tz) ms = ms + U.tzOffsetMs(ms + U.tzOffsetMs(ms, tz), tz);
    return U.toISO(ms);
  }
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

  // fire_type vocab: NSW 'Bushfire'/'Prescribed Burn', TAS 'VEGETATION FIRE'/'FUEL REDUCTION BURN'/'FIRE INCIDENT',
  // VIC 'Current Burnt Area' (no type), QLD null. kind mirrors Fire.kind; type is a display label.
  const KIND_LABEL = { bushfire: 'Bushfire', grassfire: 'Grass fire', planned: 'Planned burn', other_veg: 'Vegetation fire' };
  function kindOf(t, name) {
    t = t || '';
    if (/prescribed|fuel reduction|hazard reduction|planned|burn.?off/i.test(t)) return 'planned';
    if (/grass|crop|stubble/i.test(t)) return 'grassfire';
    if (/bush|vegetation|forest|scrub/i.test(t)) return 'bushfire';
    if (/\b(HR|HRB|hazard reduction|prescribed|planned burn|fuel reduction)\b/i.test(name || '')) return 'planned';
    return 'other_veg';
  }

  // Polygons with a usable outer ring only (generalisation can leave empty or degenerate parts), else null.
  function okGeom(g) {
    g = U.polygonsOnly(g);
    const polys = g && Array.isArray(g.coordinates) ? (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)
      .filter((p) => Array.isArray(p) && Array.isArray(p[0]) && p[0].length >= 4 && Array.isArray(p[0][0])) : [];
    return !polys.length ? null : polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
  }

  function toFeature(f, ds) {
    if (!f || typeof f !== 'object') return null;
    const p = f.properties || {}, geometry = okGeom(f.geometry);
    if (!geometry) return null;
    const state = (U.clean(p.state) || '').toUpperCase() || null;
    let fireId = U.clean(p.fire_id);
    if (fireId && /not available/i.test(fireId)) fireId = null;
    const name = U.clean(p.fire_name), kind = kindOf(p.fire_type, name);
    // VIC quirk: GA's ignition_date holds the EMSINA observation time (the real capture time); capt_date is record creation.
    const capt = state === 'VIC' && num(p.ignition_date) ? p.ignition_date : p.capt_date;
    return { type: 'Feature', id: 'ga-' + ds + '-' + (p.OBJECTID != null ? p.OBJECTID : f.id), geometry, properties: {
      fireId, state, name, type: KIND_LABEL[kind], kind, typeLabel: U.clean(p.fire_type),
      areaHa: num(p.area_ha), perimKm: num(p.perim_km), captured: gaTime(capt, state),
      method: p.capt_method ? U.clean(String(p.capt_method).replace(/\s+/g, ' ').slice(0, 100)) : null, // VIC appends free-text comments
      agency: U.clean(p.agency), retrieved: U.toISO(p.date_retrieved), dataset: ds, source: LABEL[ds] } };
  }

  // Paged ArcGIS query, retrying each page once: GA occasionally answers 'Unable to perform query' (HTTP 200 + error
  // body). Throws only if the first page fails; a later failed page returns what was read, with out.partial set.
  async function queryAll(url, params) {
    const out = [];
    for (let page = 0; page < 10; page++) {
      const q = Object.assign({ where: '1=1', outFields: FIELDS, orderByFields: 'OBJECTID', resultOffset: out.length, resultRecordCount: PAGE }, params);
      let res = null;
      for (let attempt = 0; !res; attempt++) {
        try {
          res = await U.arcgisQuery(url, q);
          if (!res || res.error || !Array.isArray(res.features)) throw new Error('ArcGIS: ' + ((res && res.error && (res.error.message || res.error.details)) || 'bad response'));
        } catch (e) {
          res = null;
          if (attempt < 1) { await new Promise((r) => setTimeout(r, 1500)); continue; }
          if (!out.length) throw e;
          return Object.assign(out, { partial: 'page ' + (page + 1) + ' failed (' + e.message + '); kept the first ' + out.length + ' rows' });
        }
      }
      out.push(...res.features);
      const more = (res.properties && res.properties.exceededTransferLimit) || res.exceededTransferLimit;
      if (!res.features.length || (!more && res.features.length < PAGE)) break;
    }
    return out;
  }

  // GA truncates and reloads each layer on every run (~15 min NRT, 3 h accumulation), leaving it empty or partial for a
  // few seconds (seen live 2026-10-06 00:14:11Z). Retry once when a result looks truncated.
  const lastCount = {};
  async function fetchStable(url, params, ds) {
    let raw = await queryAll(url, params), note = null;
    if (!raw.length || raw.length < (lastCount[ds] || 0) * 0.5) {
      await new Promise((r) => setTimeout(r, 6000));
      const again = await queryAll(url, params).catch(() => []); // keep the first answer if the retry fails
      if (again.length > raw.length || lastCount[ds]) note = 'GA layer looked mid-reload (' + raw.length + ' rows, previously ' + (lastCount[ds] || 0) + '); retry got ' + again.length;
      if (again.length > raw.length) raw = again;
    }
    const fc = collection(raw, ds);
    if (raw.length && !raw.partial) lastCount[ds] = raw.length;
    fc.meta.errors.push(...[raw.partial, note].filter(Boolean));
    return fc;
  }

  function collection(raw, ds) {
    const seen = new Set(), features = [];
    for (const f of raw) {
      const x = toFeature(f, ds);
      if (!x) continue;
      const p = x.properties, k = p.fireId ? [p.state, p.fireId, p.areaHa, p.perimKm, p.captured].join('|') : x.id;
      if (seen.has(k)) continue; // GA sometimes repeats an identical polygon
      seen.add(k); features.push(x);
    }
    features.sort((a, b) => (b.properties.areaHa || 0) - (a.properties.areaHa || 0)); // big first, small drawn on top
    return { type: 'FeatureCollection', features, meta: { source: LABEL[ds], fetchedAt: new Date().toISOString(), raw: raw.length, count: features.length, errors: [] } };
  }

  // ---- geometry helpers (bbox cache kept off the features so payloads stay clean) ----
  const BB = new WeakMap();
  function bbox(g) {
    if (BB.has(g)) return BB.get(g);
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const walk = (c) => { if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(walk); };
    walk(g.coordinates); BB.set(g, b); return b;
  }
  function insideBox(a, b) { // a within b, with slack for re-digitised snapshots
    const tol = Math.max(0.0005, 0.02 * Math.max(b[2] - b[0], b[3] - b[1]));
    return a[0] >= b[0] - tol && a[1] >= b[1] - tol && a[2] <= b[2] + tol && a[3] <= b[3] + tol;
  }
  function rings(g) { return g.type === 'Polygon' ? g.coordinates : [].concat(...g.coordinates); }
  // Distance (km) from a point to a polygon: 0 inside, else nearest edge (local equirectangular projection).
  function distKm(lon, lat, g) {
    if (U.pointInGeom([lon, lat], g)) return 0;
    const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 110.574;
    let best = Infinity;
    for (const r of rings(g)) for (let i = 1; i < r.length; i++) {
      const ax = (r[i - 1][0] - lon) * kx, ay = (r[i - 1][1] - lat) * ky, bx = (r[i][0] - lon) * kx, by = (r[i][1] - lat) * ky;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return best;
  }

  // Accumulation keeps successive snapshots of the same fire: drop a polygon whose bbox lies inside a larger one of the same fire.
  function pruneSnapshots(fc) {
    const groups = new Map();
    fc.features.forEach((f) => { const k = f.properties.fireId ? f.properties.state + '|' + f.properties.fireId : f.id; (groups.get(k) || groups.set(k, []).get(k)).push(f); });
    const keep = new Set();
    for (const fs of groups.values()) {
      const kept = [];
      fs.slice().sort((a, b) => (b.properties.areaHa || 0) - (a.properties.areaHa || 0))
        .forEach((f) => { if (!kept.some((k) => insideBox(bbox(f.geometry), bbox(k.geometry)))) kept.push(f); });
      kept.forEach((f) => keep.add(f));
    }
    fc.features = fc.features.filter((f) => keep.has(f));
    fc.meta.count = fc.features.length;
    return fc;
  }

  const FILLED = new WeakMap(); // fires filled by a previous attach(), so a refresh can replace or clear what we set
  function attachSync(fires, fc) {
    const matched = new Set(), groups = new Map(), done = new Set();
    for (const f of (fc && fc.features) || []) {
      const geom = f && okGeom(f.geometry);
      if (!geom) continue;
      if (geom.coordinates !== f.geometry.coordinates) f.geometry = geom; // only for foreign/dirty input
      const p = f.properties || (f.properties = {});
      delete p.fireUid;
      const k = p.fireId ? p.state + '|' + String(p.fireId).toLowerCase() : f.id;
      let g = groups.get(k);
      if (!g) groups.set(k, g = { state: p.state, fireId: p.fireId, feats: [], bb: [Infinity, Infinity, -Infinity, -Infinity] });
      g.feats.push(f);
      const b = bbox(f.geometry);
      g.bb = [Math.min(g.bb[0], b[0]), Math.min(g.bb[1], b[1]), Math.max(g.bb[2], b[2]), Math.max(g.bb[3], b[3])];
    }
    const apply = (fire, gs, how) => {
      const parts = [].concat(...gs.map((g) => g.feats)), prev = FILLED.get(fire) || {};
      // QFES re-maps the same ground (overlapping MICA/FireMapper snapshots, even under one GUID): biggest first, skip a
      // part whose centroid or most vertices lie in one already kept, so the area is not double-counted (as the QLD adapter).
      const kept = [], inKept = (pt) => kept.some((k) => U.pointInGeom(pt, k.geometry));
      parts.slice().sort((a, b) => (b.properties.areaHa || 0) - (a.properties.areaHa || 0)).forEach((f) => {
        const v = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : [].concat(...f.geometry.coordinates.map((p) => p[0]));
        if (!kept.length || !(inKept(U.centroid(f.geometry)) || v.filter(inKept).length > v.length / 2)) kept.push(f);
      });
      const polys = [].concat(...kept.map((f) => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates)));
      const areas = kept.map((f) => f.properties.areaHa).filter((a) => a != null);
      const area = areas.length ? Math.round(areas.reduce((s, a) => s + a, 0) * 100) / 100 : null;
      const captured = parts.map((f) => f.properties.captured).filter(Boolean).sort().pop() || null;
      const method = parts.map((f) => f.properties.method).find(Boolean);
      if (!fire.geometry || prev.geom) {
        fire.geometry = polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
        fire.extentSource = (parts[0].properties.source || 'Geoscience Australia') + (method ? ' (' + method + ')' : '');
        fire.extentCaptured = captured;
        prev.geom = true;
      }
      // A reported 0 ha means "not yet sized" when the matched extent has a real area (NSW RFS lists new fires as 0 ha).
      if ((fire.sizeHa == null || fire.sizeHa === 0 || prev.size) && area > 0) { if (!prev.size) prev.origSize = fire.sizeHa; fire.sizeHa = area; prev.size = true; }
      fire.extentAreaHa = area; fire.extentMatch = how;
      FILLED.set(fire, prev); done.add(fire);
      gs.forEach((g) => { g.hit = true; if (g.fireId) matched.add(g.fireId); });
      parts.forEach((f) => { matched.add(f.id); f.properties.fireUid = fire.uid; });
    };

    // 1) ID join, scoped to the fire's state. Keys tried: sourceId and the uid suffix, plus their last ':'/'/' segment.
    for (const fire of fires) {
      const keys = new Set();
      [fire.sourceId, fire.uid && String(fire.uid).replace(/^[a-z]+:/i, '')].forEach((v) => {
        if (v == null || v === '') return;
        const s = String(v).trim().toLowerCase(); keys.add(s); keys.add(s.split(/[/:#]/).pop());
      });
      for (const k of keys) { const g = k && groups.get(fire.state + '|' + k); if (g) { apply(fire, [g], 'id'); break; } }
    }
    // 2) Spatial join (QLD and others, no shared ID). Like the QLD adapter: each remaining extent goes to the NEAREST
    // same-state fire whose point is inside it or within 2 km, so one fire can collect several extents (QFES maps one
    // fire as several GUIDs) and no extent is given to two fires. Extents of ID states are never matched spatially.
    const cand = fires.filter((f) => !done.has(f) && Number.isFinite(f.lat) && Number.isFinite(f.lon));
    const take = new Map();
    for (const g of groups.values()) {
      if (g.hit || ID_STATES.includes(g.state)) continue;
      const dLat = MATCH_KM / 110.574, dLon = MATCH_KM / (111.32 * Math.cos(((g.bb[1] + g.bb[3]) / 2) * Math.PI / 180));
      const tMax = Math.max(...g.feats.map((f) => (f.properties.captured ? Date.parse(f.properties.captured) : Infinity)));
      let best = null, bestD = Infinity;
      for (const fire of cand) {
        if (fire.state !== g.state || fire.lon < g.bb[0] - dLon || fire.lon > g.bb[2] + dLon || fire.lat < g.bb[1] - dLat || fire.lat > g.bb[3] + dLat) continue;
        // an extent last mapped over a day before this fire started belongs to an earlier fire
        const t0 = fire.started ? Date.parse(fire.started) : NaN;
        if (tMax < t0 - 864e5) continue;
        const d = Math.min(...g.feats.map((f) => distKm(fire.lon, fire.lat, f.geometry)));
        if (d <= MATCH_KM && d < bestD) { best = fire; bestD = d; }
      }
      if (best) (take.get(best) || take.set(best, []).get(best)).push(g);
    }
    take.forEach((gs, fire) => apply(fire, gs, 'spatial'));
    // Undo fills from an earlier call whose extent has since gone.
    for (const fire of fires) {
      const prev = FILLED.get(fire);
      if (!prev || done.has(fire)) continue;
      if (prev.geom) { fire.geometry = null; delete fire.extentSource; delete fire.extentCaptured; }
      if (prev.size) fire.sizeHa = prev.origSize ?? null;
      delete fire.extentAreaHa; delete fire.extentMatch; FILLED.delete(fire);
    }
    return matched;
  }

  const api = {
    attribution: '© Commonwealth of Australia (Geoscience Australia) and state fire agencies, CC BY 4.0',
    sources: [
      { name: 'Geoscience Australia – Near Real-Time Bushfire Extents', url: 'https://data.gov.au/data/dataset/national-bushfire-extents-near-real-time' },
      { name: 'Geoscience Australia – Accumulation Bushfire Extents (3-hourly)', url: 'https://www.arcgis.com/home/item.html?id=64e4825780624e9abdd42e1d49afd27a' },
    ],
    // Current extents (~15 min refresh). QLD/VIC are limited by GA to the last 14 days; no NT.
    async national() {
      return fetchStable(NRT, { outSR: '4326', geometryPrecision: 5, maxAllowableOffset: 0.0005 }, 'nrt');
    },
    // Season-to-date burnt area (3-hourly run, ~2k polygons incl. WA/ACT); heavier simplification (~200 m).
    // The layer also carries last season's VIC areas (Jan-Feb 2026, some with no capt_date), so keep only polygons
    // captured or observed (VIC ignition_date) since 1 July, the start of the fire year.
    async seasonToDate() {
      const now = new Date(), d = "DATE '" + (now.getUTCFullYear() - (now.getUTCMonth() < 6 ? 1 : 0)) + "-07-01'";
      const where = 'capt_date >= ' + d + ' OR ignition_date >= ' + d;
      return pruneSnapshots(await fetchStable(ACC, { where, outSR: '4326', geometryPrecision: 4, maxAllowableOffset: 0.002 }, 'acc'));
    },
    // Mutates fires (geometry/sizeHa/extentSource/extentCaptured/extentAreaHa/extentMatch) and tags matched extents with
    // properties.fireUid. Returns a Set holding each matched extent's properties.fireId and feature id.
    // Synchronous when fc is given; with no fc it fetches national() and returns a Promise.
    attach(fires, fc) {
      if (fires && !Array.isArray(fires) && fires.fires) { fc = fc || fires.fc; fires = fires.fires; }
      fires = Array.isArray(fires) ? fires.filter((f) => f && typeof f === 'object') : [];
      if (!fc) return api.national().then((x) => attachSync(fires, x));
      return attachSync(fires, fc);
    },
  };
  AUF.modules.perimeters = api;
})();

// ===== mod-weather.js =====
// Weather + air quality near a fire point (Open-Meteo forecast + Open-Meteo/CAMS air quality). Both send CORS '*', no key.
// Free tier is non-commercial; limits count per viewer IP because every call is made from the viewer's browser.
(function () {
  const U = AUF.util;
  const WX = 'https://api.open-meteo.com/v1/forecast';
  const AQ = 'https://air-quality-api.open-meteo.com/v1/air-quality';
  const TTL = 10 * 60e3;
  const cache = new Map(); // "lat,lon" (0.01 deg) -> {t, promise}

  // WMO weather interpretation codes (Open-Meteo docs), worded the Australian way.
  const WMO = {
    0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Rime fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Light freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Light freezing rain', 67: 'Freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
    80: 'Light showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Light snow showers', 86: 'Snow showers',
    95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with heavy hail',
  };
  const wmoText = (c) => (c == null ? null : WMO[c] || 'Unknown');

  const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const compass = (deg) => (deg == null || !isFinite(deg) ? null : POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]);

  // Australian 5-band air quality category for 1-hour average PM2.5 (µg/m³), per the 2025 enHealth guidance
  // ("Air quality categories and public health advice") used by QLD, VIC and TAS:
  //   Good 0–12.5 · Fair >12.5–25 · Poor >25–50 · Very poor >50–150 · Extremely poor >150.
  // NSW and WA live pages still appear to use the older 25/50/100/300 bands; we apply the 2025 bands everywhere
  // for national consistency. Colours follow the conventional green/yellow/orange/red/maroon AQC ramp.
  const AQ_BANDS = [
    { max: 12.5, category: 'Good', color: '#3a9b47' },
    { max: 25, category: 'Fair', color: '#e8c31c' },
    { max: 50, category: 'Poor', color: '#ef8a23' },
    { max: 150, category: 'Very poor', color: '#d7263d' },
    { max: Infinity, category: 'Extremely poor', color: '#7e0023' },
  ];
  const aqBand = (pm25) => (pm25 == null || !isFinite(pm25) ? null : AQ_BANDS.find((b) => pm25 <= b.max));
  const AQ_NOTE = 'Modelled PM2.5 from CAMS (about 45 km grid), not a monitor reading. Smoke from small or new fires ' +
    'may be missed or lag. Category uses 1-hour PM2.5 against the 2025 enHealth bands (Good ≤12.5, Fair ≤25, ' +
    'Poor ≤50, Very poor ≤150, Extremely poor >150 µg/m³). Check your state EPA for official readings.';

  const num = (v) => (v == null || !isFinite(v) ? null : +v);
  const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
  const qs = (o) => Object.keys(o).map((k) => k + '=' + encodeURIComponent(o[k])).join('&');
  // Open-Meteo times are wall-clock strings with no offset, but every timestamp in a response is shifted by ONE fixed
  // offset (utc_offset_seconds = the zone's offset at request time), even across a DST change (e.g. a '02:00' row on
  // the spring-forward day). So convert with that offset; the IANA zone is only a fallback.
  const omISO = (t, d, tz) => {
    if (!t) return null;
    const off = d && d.utc_offset_seconds;
    if (typeof off !== 'number') return U.localToISO(t, tz);
    const ms = Date.parse(String(t).slice(0, 16) + ':00Z');
    return isNaN(ms) ? null : new Date(ms - off * 1000).toISOString();
  };

  async function fetchWeather(lat, lon) {
    const url = WX + '?' + qs({
      latitude: lat, longitude: lon, timezone: 'auto', forecast_days: 4, past_days: 7,
      wind_speed_unit: 'kmh', temperature_unit: 'celsius', precipitation_unit: 'mm',
      current: 'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m,weather_code,precipitation',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,' +
        'wind_gusts_10m_max,wind_direction_10m_dominant,weather_code,relative_humidity_2m_min',
      // Hourly precip only for the rolling 24 h / 7 d totals: 169 contiguous real hours ending at the current hour.
      hourly: 'precipitation', past_hours: 168, forecast_hours: 1,
    });
    return U.fetchJSON(url);
  }

  async function fetchAQ(lat, lon) {
    const url = AQ + '?' + qs({
      latitude: lat, longitude: lon, timezone: 'auto', forecast_days: 4, domains: 'cams_global',
      current: 'pm2_5,pm10', hourly: 'pm2_5',
    });
    return U.fetchJSON(url);
  }

  function shapeWeather(d, tzFallback) {
    const tz = d.timezone || tzFallback;
    const c = d.current || {}, dy = d.daily || {}, h = d.hourly || {};
    const now = {
      time: omISO(c.time, d, tz),
      tempC: num(c.temperature_2m), rh: num(c.relative_humidity_2m),
      windKmh: num(c.wind_speed_10m), gustKmh: num(c.wind_gusts_10m),
      windDir: compass(c.wind_direction_10m), windDeg: num(c.wind_direction_10m),
      code: num(c.weather_code), text: wmoText(c.weather_code), precipMm: num(c.precipitation),
    };
    const dates = dy.time || [];
    const today = (c.time || '').slice(0, 10);
    let i0 = dates.indexOf(today);
    if (i0 < 0) i0 = Math.max(0, dates.length - 4);
    const col = (k, i) => num((dy[k] || [])[i]);
    const daily = dates.slice(i0, i0 + 4).map((date, j) => {
      const i = i0 + j, code = col('weather_code', i), deg = col('wind_direction_10m_dominant', i);
      return {
        date, tMaxC: col('temperature_2m_max', i), tMinC: col('temperature_2m_min', i),
        precipMm: col('precipitation_sum', i), precipProb: col('precipitation_probability_max', i),
        windMaxKmh: col('wind_speed_10m_max', i), gustMaxKmh: col('wind_gusts_10m_max', i),
        windDirDominant: compass(deg), windDegDominant: deg, code, text: wmoText(code), rhMin: col('relative_humidity_2m_min', i),
      };
    });
    // Rolling totals from hourly rows (each value = precipitation over the preceding hour). Because of the fixed
    // offset above, rows are contiguous real hours even across DST, so the last N rows are exactly the last N hours.
    const ht = h.time || [], hp = h.precipitation || [];
    let end = -1;
    for (let i = 0; i < ht.length; i++) if (!c.time || ht[i] <= c.time) end = i;
    const sumLast = (n) => {
      if (end < 0) return null;
      const vals = hp.slice(Math.max(0, end - n + 1), end + 1).filter((v) => v != null);
      return vals.length ? r1(vals.reduce((a, b) => a + b, 0)) : null;
    };
    // Daily totals for the 7 calendar days before today (from past_days=7).
    const days = dates.slice(Math.max(0, i0 - 7), i0).map((date, j) => ({ date, precipMm: col('precipitation_sum', Math.max(0, i0 - 7) + j) }));
    const past = { precip24hMm: sumLast(24), precip7dMm: sumLast(168), days };
    return { tz, now, daily, past, elevationM: num(d.elevation) };
  }

  function shapeAQ(d, tzFallback) {
    const tz = d.timezone || tzFallback;
    const c = d.current || {}, h = d.hourly || {};
    const pm25 = num(c.pm2_5), band = aqBand(pm25);
    const byDate = new Map();
    (h.time || []).forEach((t, i) => {
      const v = num((h.pm2_5 || [])[i]);
      if (v == null || !t) return;
      const k = String(t).slice(0, 10);
      byDate.set(k, Math.max(byDate.has(k) ? byDate.get(k) : -Infinity, v));
    });
    const forecast = [...byDate.entries()].slice(0, 4).map(([date, max]) => {
      const b = aqBand(max);
      return { date, pm25Max: r1(max), category: b ? b.category : null, color: b ? b.color : null };
    });
    return {
      time: omISO(c.time, d, tz), pm25, pm10: num(c.pm10),
      category: band ? band.category : null, color: band ? band.color : null, note: AQ_NOTE, forecast,
    };
  }

  async function load(lat, lon, state) {
    const [wx, aq] = await Promise.allSettled([fetchWeather(lat, lon), fetchAQ(lat, lon)]);
    if (wx.status === 'rejected' && aq.status === 'rejected') throw new Error('Weather and air quality unavailable: ' + wx.reason);
    const tzFallback = (aq.value && aq.value.timezone) || U.TZ[state] || 'Australia/Sydney';
    const errors = [];
    let w = { tz: tzFallback, now: null, daily: [], past: null };
    if (wx.status === 'fulfilled') { try { w = shapeWeather(wx.value, tzFallback); } catch (e) { errors.push('weather: ' + e.message); } }
    else errors.push('weather: ' + (wx.reason && wx.reason.message || wx.reason));
    let a = null;
    if (aq.status === 'fulfilled') { try { a = shapeAQ(aq.value, w.tz); } catch (e) { errors.push('air quality: ' + e.message); } }
    else errors.push('air quality: ' + (aq.reason && aq.reason.message || aq.reason));
    return { now: w.now, daily: w.daily, aq: a, past: w.past, tz: w.tz, elevationM: w.elevationM ?? null,
      fetchedAt: new Date().toISOString(), errors };
  }

  AUF.modules.weather = {
    attribution: 'Weather data by Open-Meteo.com (CC BY 4.0) · Air quality: Copernicus Atmosphere Monitoring Service (CAMS) via Open-Meteo',
    sources: [
      { name: 'Open-Meteo Forecast API', url: 'https://open-meteo.com/en/docs' },
      { name: 'Open-Meteo Air Quality API (CAMS global)', url: 'https://open-meteo.com/en/docs/air-quality-api' },
      { name: 'Copernicus Atmosphere Monitoring Service', url: 'https://atmosphere.copernicus.eu/' },
    ],
    AQ_BANDS, aqBand, compass, wmoText,
    async forFire({ lat, lon, state } = {}) {
      const bad = (v) => v == null || v === '' || !isFinite(v); // isFinite(null) is true, so check null first
      if (bad(lat) || bad(lon)) throw new Error('weather.forFire needs lat/lon');
      const la = Math.round(lat * 100) / 100, lo = Math.round(lon * 100) / 100, key = la + ',' + lo;
      for (const [k, v] of cache) if (Date.now() - v.t >= TTL) cache.delete(k);
      const hit = cache.get(key);
      if (hit) return hit.promise;
      const promise = load(la, lo, state);
      cache.set(key, { t: Date.now(), promise });
      promise.then((r) => { if (r.errors.length) cache.delete(key); }, () => cache.delete(key)); // don't cache partial failures
      return promise;
    },
  };
})();

// ===== mod-wxmap.js =====
// Map overlays for rain, wind and smoke. All three are free, need no key and allow browser requests (CORS '*').
// - Rain radar: RainViewer's composite of the Bureau of Meteorology radars, as map tiles: the newest of its last 2 hours
//   of 10-minute frames. Tiles stop at zoom 7 (zoom 8 and up return a "Zoom Level Not Supported" picture), so the app
//   stretches zoom 7 tiles when zoomed in. Colour scheme 2 (Universal Blue) is the only one RainViewer offers.
// - Smoke: NASA GIBS tiles of Himawari-9's visible band (red, 0.64 µm, 1 km, every 10 minutes, zoom 7 at most). Smoke
//   shows as grey haze and cloud as bright white; the image is black at night, so after dark the app shows the last
//   daylight frame instead. GIBS keeps about six weeks of frames (a few are missing and return 404) and names the frame
//   it served in a layer-time-actual response header, which it exposes to browsers.
// - Wind: Open-Meteo's current 10 m wind for a grid of points, drawn as arrows. A many-point request uses more of the
//   viewer's free daily allowance than one point, so values are kept for 15 minutes and the grid is sized to the screen.
(function () {
  const RV = 'https://api.rainviewer.com/public/weather-maps.json';
  const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Himawari_AHI_Band3_Red_Visible_1km/default/';
  const GIBS_TMS = '/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png';
  const WX = 'https://api.open-meteo.com/v1/forecast';
  const FRAME_TTL = 4 * 60e3, WIND_TTL = 15 * 60e3, WIND_BATCH = 200;
  const memo = {};
  function once(key, ttl, fn) { // a failed request is dropped so the next call retries
    const e = memo[key];
    if (e && Date.now() - e.at < ttl) return e.p;
    const n = memo[key] = { at: Date.now(), p: fn() };
    n.p.catch(() => { if (memo[key] === n) delete memo[key]; });
    return n.p;
  }
  // Newest frame of each tile overlay: { at: epoch ms of the image, tiles: Leaflet URL template, maxNativeZoom }.
  const radar = () => once('radar', FRAME_TTL, async () => {
    const r = await fetch(RV, { cache: 'no-store' });
    if (!r.ok) throw new Error('RainViewer HTTP ' + r.status);
    const j = await r.json(), past = (j.radar && j.radar.past) || [], f = past[past.length - 1];
    if (!f || !j.host) throw new Error('RainViewer listed no radar frames');
    return { at: f.time * 1000, tiles: j.host + f.path + '/256/{z}/{x}/{y}/2/1_0.png', maxNativeZoom: 7 }; // smoothed, no snow colours
  });
  // One Himawari frame: ask for the world tile at time t ('default' is the newest), read which 10-minute frame GIBS
  // served, then pin every tile to that frame so a half-loaded map never mixes two images. null: no frame at t.
  const frame = (t) => once('smoke:' + t, t === 'default' ? FRAME_TTL : 864e5, async () => {
    const r = await fetch(GIBS + t + GIBS_TMS.replace('{z}/{y}/{x}', '0/0/0'), t === 'default' ? { cache: 'no-store' } : {});
    if (r.status === 404 && t !== 'default') return null;
    if (!r.ok) throw new Error('NASA GIBS HTTP ' + r.status);
    const at = r.headers.get('layer-time-actual');
    if (!at || isNaN(Date.parse(at))) throw new Error('NASA GIBS gave no image time');
    return { at: Date.parse(at), tiles: GIBS + at + GIBS_TMS, maxNativeZoom: 7 };
  });
  // lit(ms) counts the places the caller cares about that were in daylight at time ms. The newest frame is used if any
  // were; if none were, the newest frame where at least `need` were (up to a day back), marked lastLight. The search
  // is arithmetic: only the chosen frame (and any missing ones just before it) is requested.
  async function smoke(lit, need) {
    const f = await frame('default');
    if (!lit || lit(f.at) > 0) return f;
    let t = Math.floor(f.at / 6e5) * 6e5;
    for (let n = 0; n < 144 && lit(t) < need; n++) t -= 6e5;
    if (lit(t) < need) return f;
    for (let k = 0; k < 6; k++, t -= 6e5) {
      const g = await frame(new Date(t).toISOString().replace('.000Z', 'Z'));
      if (g) return Object.assign({ lastLight: true }, g);
    }
    return f;
  }
  // Sun height in degrees (low-precision almanac formula, good to about a degree).
  function sunAlt(lat, lon, ms) {
    const r = Math.PI / 180, d = (ms - 946728000000) / 864e5; // days from 1 Jan 2000, 12:00 UTC
    const g = (357.529 + 0.98560028 * d) * r, l = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, e = (23.439 - 3.6e-7 * d) * r;
    const dec = Math.asin(Math.sin(e) * Math.sin(l)), ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l));
    const ha = (280.46061837 + 360.98564736629 * d + lon) * r - ra;
    return Math.asin(Math.sin(lat * r) * Math.sin(dec) + Math.cos(lat * r) * Math.cos(dec) * Math.cos(ha)) / r;
  }
  // points: [[lat, lon]] on a fixed grid (so pans reuse values). Returns [{ lat, lon, kmh, dir, gust, at }], where dir
  // is the direction the wind blows from, in degrees, and at is the model time (epoch ms).
  const windCache = new Map(), key = (p) => p[0] + ',' + p[1];
  const known = (points) => points.map(p => { const c = windCache.get(key(p)); return c && c.v ? Object.assign({ lat: p[0], lon: p[1] }, c.v) : null; }).filter(Boolean);
  // The points already fetched (no request), so a redraw can show them straight away.
  const windCached = (points) => known(points.filter(p => { const c = windCache.get(key(p)); return c && Date.now() - c.t < WIND_TTL; }));
  async function wind(points) {
    const now = Date.now();
    for (const [k, v] of windCache) if (now - v.t >= WIND_TTL) windCache.delete(k);
    const need = points.filter(p => !windCache.has(key(p)));
    for (let i = 0; i < need.length; i += WIND_BATCH) {
      const part = need.slice(i, i + WIND_BATCH);
      const qs = 'latitude=' + part.map(p => p[0]).join(',') + '&longitude=' + part.map(p => p[1]).join(',') +
        '&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kmh&timezone=UTC';
      const r = await fetch(WX + '?' + qs);
      let j = await r.json().catch(() => null);
      if (!r.ok || !j || j.error) throw new Error('Open-Meteo ' + ((j && j.reason) || 'HTTP ' + r.status));
      if (!Array.isArray(j)) j = [j]; // one point comes back as an object, several as a list in the same order
      part.forEach((p, n) => {
        const c = j[n] && j[n].current, ok = c && c.wind_speed_10m != null && c.wind_direction_10m != null;
        windCache.set(key(p), { t: now, v: ok ? { kmh: c.wind_speed_10m, dir: c.wind_direction_10m, gust: c.wind_gusts_10m, at: Date.parse(c.time + 'Z') } : null });
      });
    }
    return known(points);
  }

  AUF.modules.wxmap = {
    radar, smoke, wind, windCached, sunAlt,
    attribution: 'Rain radar: RainViewer (Bureau of Meteorology radars) · Smoke: Himawari-9 imagery (JMA) via NASA GIBS · Wind: Open-Meteo.com (CC BY 4.0)',
    // Map credits, shown in the map's "i" panel while an overlay is on.
    credit: {
      radar: 'Rain radar: <a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>',
      smoke: 'Himawari-9 imagery (JMA) via <a href="https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api" target="_blank" rel="noopener">NASA GIBS</a>',
      wind: 'Wind: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0)',
    },
    sources: [
      { name: 'RainViewer weather maps API', url: 'https://www.rainviewer.com/api.html' },
      { name: 'NASA GIBS (Himawari-9 AHI visible band)', url: 'https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api' },
      { name: 'Open-Meteo Forecast API', url: 'https://open-meteo.com/en/docs' },
    ],
  };
})();

// ===== app.js =====
// App core: routing (home / state / fire), one shared Leaflet map, refresh loop. Consumes AUF.adapters + AUF.modules (CONTRACT.md).
// Layout follows fires.cornea.is: national map + ranked "Top active fires" + by-state cards; state page; per-fire page.
(function () {
  'use strict';
  const U = AUF.util, M = AUF.modules;
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => s == null ? '' : String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATES = ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT'];
  const STATE_NAME = { NSW: 'New South Wales', VIC: 'Victoria', QLD: 'Queensland', SA: 'South Australia', WA: 'Western Australia', TAS: 'Tasmania', NT: 'Northern Territory', ACT: 'Australian Capital Territory' };
  const STATE_BOUNDS = { NSW: [[-37.6, 140.9], [-28.1, 153.7]], VIC: [[-39.2, 140.9], [-33.9, 150]], QLD: [[-29.2, 137.9], [-10, 153.6]], SA: [[-38.1, 129], [-25.9, 141]], WA: [[-35.2, 112.9], [-13.6, 129]], TAS: [[-43.7, 143.8], [-39.5, 148.5]], NT: [[-26, 129], [-10.9, 138]], ACT: [[-35.95, 148.75], [-35.1, 149.4]], ALL: [[-43.8, 113], [-10.5, 153.8]] };
  const TICK_MS = 60000, HOTSPOT_MS = 10 * 60000, EXTENT_MS = 15 * 60000, TFB_MS = 30 * 60000, PAGE = 15;
  const ALERT_RANK = { emergency: 3, watch_act: 2, advice: 1 };
  const STATUS_RANK = { out_of_control: 3, being_controlled: 2, unknown: 1, under_control: 0 };
  const STATUS_TXT = { out_of_control: 'Out of control', being_controlled: 'Being controlled', under_control: 'Under control', unknown: 'Status not given' };
  const ALERT_TXT = { emergency: 'Emergency Warning', watch_act: 'Watch and Act', advice: 'Advice' };
  // Skin test (templates/page.html): true when this visitor sees the "Public Notice" look, which uses the official
  // Australian Warning System colours and moves a few page parts (src/skins/public-notice.css).
  const PN = document.documentElement.classList.contains('pn');
  const AWS_COL = PN ? { emergency: '#d50032', watch_act: '#ff7f00', advice: '#ffd400' } : { emergency: '#d2232a', watch_act: '#f07f00', advice: '#f2cd00' };
  const KIND_TXT = { bushfire: 'bushfire', grassfire: 'grass fire', planned: 'planned burn', other_veg: 'vegetation fire' };
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  // ---------- per-viewer prefs ----------
  const prefs = (() => { try { return JSON.parse(localStorage.getItem('auf-prefs3') || '{}'); } catch (e) { return {}; } })();
  const savePrefs = () => { try { localStorage.setItem('auf-prefs3', JSON.stringify(prefs)); } catch (e) { /* ignore */ } };

  const S = {
    byAdapter: {}, adStatus: {}, fires: [], warnings: [], fireByUid: new Map(), pending: null,
    hotspots: null, hotspotsAt: 0, hotspotErr: null, extents: null, extentsAt: 0, extentErr: null, tfb: null, tfbAt: 0, extMatched: new Set(),
    detailCache: new Map(), nextTick: Date.now() + TICK_MS,
    route: { view: 'home' }, fitPending: true,
    // Overlay and forecast day are per-visit choices; every visit starts on hotspots. Layer toggles are remembered.
    ui: Object.assign({ extents: true, warnAreas: true, show: { active: true, controlled: false, planned: false } }, prefs.ui || {}, { overlay: 'hotspots', dangerDay: 1 }),
    table: Object.assign({ kind: 'fires', controlled: false, within: 0, q: '', page: 1, sort: 'size', dir: 'desc' }, prefs.table || {}, { q: '', page: 1 }),
    warnAll: false,
    boot: {}, firstFiresAt: 0,
  };

  if (![0, 1, 3, 7].includes(S.table.within)) S.table.within = 0; // saved from the older 7/5/3/1 picker
  if (!['name', 'state', 'cont', 'size'].includes(S.table.sort)) S.table.sort = 'size';
  if (S.table.dir !== 'asc' && S.table.dir !== 'desc') S.table.dir = 'desc';

  // ---------- formatting ----------
  const fmtHa = (ha) => ha == null ? null : ha >= 10 ? Math.round(ha).toLocaleString('en-AU') : ha >= 1 ? ha.toFixed(1).replace(/\.0$/, '') : ha > 0 ? 'under 1' : '0';
  // Agencies publish 0 ha for fires not yet sized, so 0 counts as unknown everywhere (as on the state cards).
  const hasSize = (f) => f.sizeHa > 0;
  function fmtTime(iso, st, opts) {
    if (!iso) return '—';
    const d = new Date(iso); if (isNaN(d)) return '—';
    const o = Object.assign({ timeZone: U.TZ[st] || 'Australia/Sydney', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }, opts || {});
    return d.toLocaleString('en-AU', o).replace(/\s?([ap])\.?m\.?/i, (m, a) => ' ' + a.toLowerCase() + 'm');
  }
  const fmtDay = (iso, st) => { if (!iso) return null; const d = new Date(iso); return isNaN(d) ? null : d.toLocaleDateString('en-AU', { timeZone: U.TZ[st] || 'Australia/Sydney', weekday: 'short', day: 'numeric', month: 'short' }); };
  function rel(iso) {
    if (!iso) return '';
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (isNaN(s)) return '';
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400 * 2) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
  }
  const todayIn = (zoneOrState) => new Intl.DateTimeFormat('en-CA', { timeZone: U.TZ[zoneOrState] || zoneOrState || 'Australia/Sydney' }).format(new Date());
  function dayLabel(iso, zoneOrState) {
    const t = todayIn(zoneOrState);
    if (iso === t) return 'Today';
    const d = new Date(iso + 'T12:00:00Z');
    return d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
  }
  // Agencies often publish ALL-CAPS names ("TERREEL RD, WARDS RIVER"); show them in title case like cornea.
  const KEEP_CAPS = /^(NP|SF|NR|CP|SCA|RFS|QPWS|DBCA|ACT|NSW|QLD|WA|SA|NT|VIC|TAS|RX|HR|II|III|IV|STH|NTH|LGA|DFES)$/;
  function prettyName(n) {
    if (!n) return n;
    const letters = n.replace(/[^A-Za-z]/g, '');
    if (!letters) return n;
    if (letters !== letters.toUpperCase()) return /^[a-z]/.test(n) ? n.charAt(0).toUpperCase() + n.slice(1) : n; // "crop fire – Alawoona"
    return n.toLowerCase().replace(/\b([a-z][a-z']*)/g, (w) => KEEP_CAPS.test(w.toUpperCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)).replace(/\bMc([a-z])/g, (m, c) => 'Mc' + c.toUpperCase());
  }
  // ALL-CAPS agency text ("MONITOR CONDITIONS - CHEYNES") in sentence case; place names keep their capitals via prettyName.
  // The first part reads as a sentence ("Monitor conditions"); parts after a dash are usually places, so they keep
  // title case with small words lowered ("City Beach, Mount Claremont and Swanbourne").
  const SMALL = /^(and|or|of|the|to|in|on|at|for|from|near|with)$/i;
  const calm = (t) => {
    t = String(t || '').trim(); const l = t.replace(/[^A-Za-z]/g, '');
    if (!(l && l === l.toUpperCase() && l.length > 3)) return t;
    const parts = t.split(/(\s[-–]\s)/);
    return parts.map((part, i) => {
      if (/^\s[-–]\s$/.test(part)) return part;
      const tc = prettyName(part).replace(/\b(\w+)\b/g, (w, x, at) => at > 0 && SMALL.test(w) ? w.toLowerCase() : w);
      if (i > 0 || parts.length === 1) return tc; // no dash: an address or place name
      const sc = part.toLowerCase().replace(/\b(\w+)\b/g, (w) => KEEP_CAPS.test(w.toUpperCase()) ? w.toUpperCase() : w);
      return sc.charAt(0).toUpperCase() + sc.slice(1);
    }).join('');
  };
  const clip = (t, n) => { t = String(t || ''); if (t.length <= n) return t; const c = t.slice(0, n), i = c.lastIndexOf(' '); return (i > n * 0.6 ? c.slice(0, i) : c).replace(/[\s,;:–-]+$/, '') + '…'; };
  const cat = (f) => f.kind === 'planned' ? 'planned' : f.status === 'under_control' ? 'controlled' : 'active';
  const statusLabel = (f) => f.statusLabel || STATUS_TXT[f.status] || 'Unknown';
  // The agency's own status words (NSW "Not Yet Controlled", WA "Contained" …), tidied from ALL CAPS; the shared
  // three-step scale stays in the bar beside it.
  const agencyStatus = (f) => { const t = String(f.statusLabel || '').trim(); if (!t) return STATUS_TXT[f.status] || 'Not reported'; return t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t; };
  const stCls = (f) => f.kind === 'planned' ? 'st-planned' : 'st-' + f.status;
  const isStale = (f) => f.updated && (Date.now() - Date.parse(f.updated)) > 3 * 864e5;
  // State pages live at real paths (/nsw/ … /act/) so search engines can index them. Fires that the scheduled build
  // has written a page for (NSW and Queensland, listed in /data/pages.json) link to that page, /{state}/fire/{name}-{id}/;
  // other fires and all warnings stay in the #fragment of the home page.
  // BAKED: the fire page this document was served as, if any: its uid, path, head tags and static content, which stand
  // in while the feed loads and when the fire is no longer listed (an ended fire's page keeps its summary).
  let PAGES = null, PAGES_REV = {};
  const bakedEl = document.querySelector('#view [data-fire-uid]');
  const BAKED = bakedEl ? { uid: bakedEl.getAttribute('data-fire-uid'), path: location.pathname.replace(/\/?$/, '/'), html: $('#view').innerHTML, title: document.title,
    description: (document.querySelector('meta[name="description"]') || {}).content || '', robots: (document.querySelector('meta[name="robots"]') || {}).content || null } : null;
  // KEPT: the section of the served page marked data-keep (the hand-written state text, "Fires near me in {State}" and
  // the state links). The app adds it back at the foot of the view for that path, so the text stays in the rendered page.
  // STATIC_PAGE: the disclaimer page, which the app leaves as served.
  const keptEl = document.querySelector('#view [data-keep]'), staticEl = document.querySelector('#view [data-static]');
  const KEPT = keptEl ? { path: keptEl.getAttribute('data-keep'), html: keptEl.outerHTML } : null;
  const kept = (path) => KEPT && KEPT.path === path ? KEPT.html : '';
  const STATIC_PAGE = staticEl ? { path: staticEl.getAttribute('data-static'), html: $('#view').innerHTML, title: document.title, description: (document.querySelector('meta[name="description"]') || {}).content || '' } : null;
  const fireHref = (uid) => PAGES && PAGES[uid] ? PAGES[uid][0] : '/#/fire/' + encodeURIComponent(uid);
  const stateHref = (st) => '/' + st.toLowerCase() + '/';
  const adapterFor = (x) => AUF.adapters.find(a => a.id === String(x.uid).split(':')[0]) || {};

  // ---------- icons ----------
  function awsSvg(level, w) {
    w = w || 20; const h = Math.round(w * 0.9);
    return `<svg class="aws" width="${w}" height="${h}" viewBox="0 0 22 20" aria-hidden="true"><path d="M11 1.2 21 18.8H1z" fill="${AWS_COL[level]}" stroke="rgba(0,0,0,.55)" stroke-width="1.2"/><path d="M10 7h2l-.3 6h-1.4zM11 14.4a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4z" fill="${level === 'emergency' ? '#fff' : '#1d1200'}"/></svg>`;
  }
  const ICON = {
    ext: '<svg class="ext" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9 3h4v4M13 3 7 9M11 9.5V13H3V5h3.5"/></svg><span class="vh"> (opens in a new tab)</span>',
    up: '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 2 9 8H1z" fill="currentColor"/></svg>',
    down: '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8 1 2h8z" fill="currentColor"/></svg>',
    tri: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M10 2.5 18 17H2z"/></svg>',
    flame: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M10 1.5c2.3 3.2 5.5 5.4 5.5 9.6a5.5 5.5 0 0 1-11 0c0-2.1.9-3.6 2.1-4.9.3 1.7 1.2 2.9 2.4 3.4-.5-3.1.2-5.9 1-8.1z"/></svg>',
    check: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m4 10.5 4 4 8-9"/></svg>',
    leaf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 19c0-8 5-13 15-14-1 10-6 15-14 15"/><path d="M5 19 13 11"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    bino: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="6.5" cy="15.5" r="4"/><circle cx="17.5" cy="15.5" r="4"/><path d="M10.5 15h3M6 11.5 8 5h3v6M18 11.5 16 5h-3"/></svg>',
    search: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="8.5" cy="8.5" r="6"/><path d="m13 13 5 5"/></svg>',
    pinpt: '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M10 1.5a6 6 0 0 0-6 6c0 4.5 6 11 6 11s6-6.5 6-11a6 6 0 0 0-6-6zm0 8.2a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4z"/></svg>',
    agency: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z" opacity=".85"/></svg>',
    truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 7h11v9H2zM13 10h4l3 3v3h-7z"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/></svg>',
    map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/></svg>',
    town: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 21V10l5-4 5 4v11M13 21v-8h8v8M2 21h20"/></svg>',
  };
  function wxIcon(code) {
    const sun = '<circle cx="12" cy="12" r="4.2" fill="#f6b73c"/><g stroke="#f6b73c" stroke-width="1.8" stroke-linecap="round"><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></g>';
    const cloud = (x, op) => `<path d="M${7 + x} 18.5h10a4 4 0 0 0 .4-8 5.6 5.6 0 0 0-10.7 1.4A3.3 3.3 0 0 0 ${7 + x} 18.5z" fill="#a9b0b8" opacity="${op || 1}"/>`;
    const c = Number(code);
    let g;
    if (c <= 1) g = sun;
    else if (c === 2) g = '<g transform="translate(1.2 1.2) scale(.65)">' + sun + '</g>' + cloud(1); // small sun behind the cloud, kept inside the 24x25 box
    else if (c === 3) g = cloud(0);
    else if (c === 45 || c === 48) g = '<g stroke="#a9b0b8" stroke-width="2" stroke-linecap="round"><path d="M4 9h16M3 13h18M5 17h14"/></g>';
    else if (c >= 95) g = cloud(0) + '<path d="m12.5 18.5-2 3.5h3l-2 3" stroke="#f6b73c" stroke-width="1.8" fill="none"/>';
    else if ((c >= 71 && c <= 77) || c === 85 || c === 86) g = cloud(0) + '<g fill="#dfe6ee"><circle cx="9" cy="21.5" r="1"/><circle cx="13" cy="22.5" r="1"/><circle cx="17" cy="21.5" r="1"/></g>';
    else g = cloud(0) + '<g stroke="#6aa6d8" stroke-width="1.8" stroke-linecap="round"><path d="M9 20.5l-1 2.5M13 20.5l-1 2.5M17 20.5l-1 2.5"/></g>';
    return `<svg viewBox="0 0 24 25" aria-hidden="true">${g}</svg>`;
  }
  function pinSvg(f, sel) {
    const c = cat(f);
    const fill = c === 'planned' ? css('--beige') : c === 'controlled' ? '#9db89f' : '#f6c46a';
    const h = Math.round(26 + Math.min(18, Math.log10(1 + (f.sizeHa || 0)) * 4.5)) + (sel ? 8 : 0), w = Math.round(h * 0.76);
    const n2 = (v) => Math.round(v * 100) / 100;
    const cx = w / 2, cy = w / 2 + 0.5, r = w / 2 - 1.5;
    let inner;
    if (f.alert) {
      // AWS triangle centred in the pin head, with a "!" built from a bar and a dot on the same centre line.
      const H = r * 1.3, W = r * 1.46, top = cy - H * 0.57, bot = top + H, ink = f.alert === 'emergency' ? '#fff' : '#1d1200', bw = Math.max(1.6, r * 0.2);
      inner = `<path d="M${n2(cx)} ${n2(top)}L${n2(cx + W / 2)} ${n2(bot)}H${n2(cx - W / 2)}Z" fill="${AWS_COL[f.alert]}" stroke="#1b1618" stroke-width="1" stroke-linejoin="round"/>`
        + `<rect x="${n2(cx - bw / 2)}" y="${n2(top + H * 0.36)}" width="${n2(bw)}" height="${n2(H * 0.33)}" rx="${n2(bw / 2)}" fill="${ink}"/>`
        + `<circle cx="${n2(cx)}" cy="${n2(top + H * 0.82)}" r="${n2(bw * 0.6)}" fill="${ink}"/>`;
    } else inner = `<circle cx="${n2(cx)}" cy="${n2(cy)}" r="${n2(w * 0.17)}" fill="rgba(60,30,0,.35)"/>`;
    const html = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="M${w / 2} ${h - 1}C${w / 2} ${h - 1} 1.5 ${n2(h * 0.56)} 1.5 ${w / 2 + 0.5}a${w / 2 - 1.5} ${w / 2 - 1.5} 0 0 1 ${w - 3} 0C${w - 1.5} ${n2(h * 0.56)} ${w / 2} ${h - 1} ${w / 2} ${h - 1}z" fill="${fill}" stroke="rgba(30,20,10,.55)" stroke-width="1.2"/>${inner}</svg>`;
    return { html, w, h };
  }

  // ---------- map (one instance, moved between views) ----------
  const mapEl = $('#map');
  // Scroll-wheel zoom is always on (no click-to-activate), through SmoothWheel below rather than Leaflet's own handler.
  const map = L.map(mapEl, { zoomControl: true, minZoom: 3, maxZoom: 18, zoomSnap: 0.5, zoomDelta: 0.5, attributionControl: true, scrollWheelZoom: false });
  // Leaflet's wheel zoom moves in animated steps and ignores the wheel while a step animates, so continuous scrolling
  // crawled. This handler follows the wheel or trackpad every frame instead, keeping the point under the pointer fixed.
  // It drives the map the way Leaflet's own pinch zoom does (_moveStart, _move with pinch, _moveEnd), so tiles, the
  // MapLibre base map, markers and vector layers all follow it.
  const SmoothWheel = L.Handler.extend({
    addHooks() { L.DomEvent.on(this._map.getContainer(), 'wheel', this._onWheel, this); },
    removeHooks() { L.DomEvent.off(this._map.getContainer(), 'wheel', this._onWheel, this); this._end(); },
    _onWheel(e) {
      const m = this._map;
      L.DomEvent.preventDefault(e); // the page doesn't scroll while the pointer is over the map
      const px = e.deltaY * (e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 60 : 1);
      if (!px || m._animatingZoom) return;
      if (!this._on) {
        this._on = true; m._stop();
        this._zoom = this._goal = m.getZoom();
        m._moveStart(true, false);
        this._raf = L.Util.requestAnimFrame(this._frame, this);
      }
      // 150 px of scrolling is one zoom level, so a mouse-wheel notch (about 100 px) is two thirds of one; a trackpad
      // pinch arrives as small ctrl+wheel deltas, so it gets a higher rate.
      const dz = Math.max(-0.75, Math.min(0.75, -px / (e.ctrlKey ? 40 : 150)));
      this._goal = Math.max(m.getMinZoom(), Math.min(m.getMaxZoom(), this._goal + dz));
      this._pt = m.mouseEventToContainerPoint(e);
      this._ll = m.containerPointToLatLng(this._pt);
      this._last = performance.now();
    },
    _frame() {
      const m = this._map, d = this._goal - this._zoom;
      if (d) {
        this._zoom = Math.abs(d) < 0.003 ? this._goal : this._zoom + d * 0.3;
        const c = m.unproject(m.project(this._ll, this._zoom).subtract(this._pt.subtract(m.getSize().divideBy(2))), this._zoom);
        m._move(c, this._zoom, { pinch: true });
      }
      // Stay active through short pauses in the gesture (trackpad momentum) so the map settles once, not per event.
      if (d || performance.now() - this._last < 180) this._raf = L.Util.requestAnimFrame(this._frame, this);
      else this._end();
    },
    _end() {
      if (!this._on) return;
      this._on = false; L.Util.cancelAnimFrame(this._raf);
      this._map.fire('zoom'); // a plain zoom event lets tile layers drop the tiles of the zoom level they left
      this._map._moveEnd(true);
    },
  });
  map.addHandler('smoothWheel', SmoothWheel).smoothWheel.enable();
  // Popups pan clear of the place search box in the top-right corner.
  L.Popup.mergeOptions({ autoPanPaddingTopLeft: L.point(12, 64) });
  map.fitBounds(STATE_BOUNDS.ALL);
  // Base map: a plain look (muted land, quiet labels, shaded relief) that follows the page theme, like cornea's.
  ['danger', 'extents', 'warnings', 'hotspots', 'nearhot', 'labels'].forEach((p, i) => { map.createPane(p); map.getPane(p).style.zIndex = 380 + i * 10; });
  map.getPane('labels').style.pointerEvents = 'none';
  map.createPane('wx'); map.getPane('wx').style.zIndex = 385; // rain radar and smoke: above fire danger, under perimeters
  // Wind arrows sit above the hotspot canvases, which would otherwise take their clicks, and under the place labels.
  map.createPane('wind'); map.getPane('wind').style.zIndex = 425;
  // Light and dark: OpenFreeMap vector tiles (OpenStreetMap data; free, no key, no usage limits) drawn by MapLibre GL
  // through the maplibre-gl-leaflet bridge, with shaded relief from the AWS Terrain Tiles open dataset. MapLibre
  // (~280 KB compressed) is fetched only when a light or dark map is first shown, after the page has painted.
  // Without WebGL the map falls back to standard OpenStreetMap raster tiles.
  const OFM = 'https://tiles.openfreemap.org/styles/';
  const OFM_ATTR = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
  const DEM_ATTR = 'Terrain: Mapzen, AWS Open Data';
  const hasWebGL = (() => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; } })();
  let glReady = null;
  function loadGL() {
    if (glReady) return glReady;
    const add = (tag, attrs) => new Promise((res, rej) => { const el = Object.assign(document.createElement(tag), attrs); el.onload = res; el.onerror = () => rej(new Error('could not load ' + (attrs.src || attrs.href))); document.head.appendChild(el); });
    // Wait for the page to finish loading and the browser to go idle, so MapLibre's parse doesn't hold up first paint.
    const idle = new Promise(res => { const go = () => (window.requestIdleCallback ? requestIdleCallback(res, { timeout: 2500 }) : setTimeout(res, 200)); if (document.readyState === 'complete') go(); else window.addEventListener('load', go, { once: true }); });
    glReady = idle.then(() => Promise.all([add('link', { rel: 'stylesheet', href: '/lib/maplibre-gl/maplibre-gl.css' }), add('script', { src: '/lib/maplibre-gl/maplibre-gl.js' })]))
      .then(() => add('script', { src: '/lib/maplibre-gl-leaflet/leaflet-maplibre-gl.js' }));
    glReady.catch(() => { glReady = null; }); // let a later theme switch retry
    return glReady;
  }
  const osmFallback = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' });
  // opts.relief: add shaded relief under the labels. opts.pane: Leaflet pane. opts.fallback: raster layer without WebGL.
  // style: a style URL, or a function returning a Promise of a style object.
  function glBase(style, opts) {
    const g = L.layerGroup(), ATTR = opts.attr;
    let isGl = false; // the bridge layer doesn't report its attribution to Leaflet, so add it here while shown
    g.on('remove', () => { if (isGl) map.attributionControl.removeAttribution(ATTR); });
    g.on('add', () => {
      if (isGl) map.attributionControl.addAttribution(ATTR);
      if (g.getLayers().length) return; // built on first use; re-adding the group re-adds it
      const fallback = () => { if (!g.getLayers().length && opts.fallback) opts.fallback().addTo(g); };
      if (!hasWebGL) { fallback(); return; }
      loadGL().then(() => (typeof style === 'function' ? style() : style)).then((st) => {
        if (g.getLayers().length) return;
        const gl = L.maplibreGL({ style: st, interactive: false, attributionControl: false, pane: opts.pane || 'tilePane' });
        gl.addTo(g); isGl = true;
        if (map.hasLayer(g)) map.attributionControl.addAttribution(ATTR);
        if (!opts.relief) return;
        const m = gl.getMaplibreMap(), dark = opts.relief === 'dark';
        m.on('load', () => {
          try {
            const firstLabel = (m.getStyle().layers || []).find(l => l.type === 'symbol');
            m.addSource('dem', { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 512, maxzoom: 13 }); // 256 px tiles read as 512: one zoom lower, a quarter of the bytes
            m.addLayer({ id: 'relief', type: 'hillshade', source: 'dem', paint: dark
              ? { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': 'rgba(0,0,0,0.55)', 'hillshade-highlight-color': 'rgba(255,255,255,0.06)', 'hillshade-accent-color': 'rgba(0,0,0,0.25)' }
              : { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': 'rgba(70,50,40,0.35)', 'hillshade-highlight-color': 'rgba(255,255,255,0.3)', 'hillshade-accent-color': 'rgba(70,50,40,0.15)' } }, firstLabel && firstLabel.id);
          } catch (e) { console.warn('[basemap relief]', e); }
        });
      }).catch(e => { console.warn('[basemap]', e); fallback(); });
    });
    return g;
  }
  // Satellite: EOxCloudless 2025, a cloud-free Sentinel-2 mosaic (10 m; free for non-commercial use, CC BY-NC-SA 4.0),
  // with the site's own town names drawn above the fire overlays.
  const EOX_ATTR = '<a href="https://cloudless.eox.at" target="_blank" rel="noopener">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025)';
  // Town names over the satellite map: ABS Urban Centres and Localities (2021 census), white on a dark halo. They replace
  // OpenFreeMap's label layers, which needed MapLibre plus about 1.5 MB of vector tiles, icons and glyphs before one name
  // showed. The capitals are written in here, so the national view needs no download; the other ~1,700 towns
  // (/data/towns.json from tools/towns.mjs, ~26 KB compressed) load the first time the map is zoomed in far enough to
  // show them. The further in, the smaller the towns shown; a name that would overlap a bigger town's is left out.
  const CAPITALS = [['Sydney', 151.207, -33.868, 4697472, 1], ['Melbourne', 144.963, -37.814, 4585183, 1], ['Brisbane', 153.026, -27.469, 2287954, 1],
    ['Perth', 115.861, -31.952, 2043586, 1], ['Adelaide', 138.601, -34.929, 1244640, 1], ['Canberra', 149.128, -35.282, 452537, 1],
    ['Hobart', 147.327, -42.882, 197383, 1], ['Darwin', 130.842, -12.463, 122184, 1]]; // same rows as the top of towns.json
  const townMinPop = (z) => z >= 10 ? 0 : z >= 9 ? 1000 : z >= 8 ? 2000 : z >= 7 ? 5000 : z >= 6 ? 15000 : z >= 5 ? 50000 : null; // null: capitals only
  let towns = null, townsReq = null, townsFailAt = 0;
  function loadTowns() {
    if (towns || townsReq || Date.now() - townsFailAt < 60000) return townsReq;
    townsReq = fetch('/data/towns.json').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(t => { towns = t; }, e => { townsFailAt = Date.now(); console.warn('[towns]', e); })
      .then(() => { townsReq = null; });
    return townsReq;
  }
  const TownLabels = L.Layer.extend({
    options: { pane: 'labels', attribution: 'Town names: <a href="https://www.abs.gov.au/" target="_blank" rel="noopener">ABS</a> (CC BY 4.0)' },
    onAdd(m) { this._g = L.layerGroup().addTo(m); m.on('moveend resize', this._draw, this); this._draw(); },
    onRemove(m) { m.off('moveend resize', this._draw, this); m.removeLayer(this._g); this._g = null; },
    _draw() {
      const m = this._map, g = this._g;
      if (!m || !g) return;
      const size = m.getSize();
      g.clearLayers();
      if (!size.x || !size.y) return; // parked off screen
      const min = townMinPop(m.getZoom());
      if (min != null && !towns) { const p = loadTowns(); if (p) p.then(() => { if (towns) this._draw(); }); }
      const list = min != null && towns ? towns : CAPITALS, b = m.getBounds().pad(0.05), boxes = [];
      const free = (r) => r[0] >= 2 && r[1] >= 2 && r[2] <= size.x - 2 && r[3] <= size.y - 2 // inside the map, 3 px apart
        && !boxes.some(o => r[0] < o[2] + 3 && r[2] + 3 > o[0] && r[1] < o[3] + 3 && r[3] + 3 > o[1]);
      // Each town is a dot with its name to the right, else left, above or below: the first spot clear of the names
      // already placed (bigger towns go first). A town with no clear spot is left out. The capitals' dots are placed
      // before any name, so Canberra isn't crowded out by Sydney's name at the national view.
      const shown = list.filter(t => (t[4] || (min != null && t[3] >= min)) && b.contains([t[2], t[1]])).slice(0, 400)
        .map(t => { const p = m.latLngToContainerPoint([t[2], t[1]]); return { t, x: p.x, y: p.y, dot: [p.x - 3, p.y - 3, p.x + 3, p.y + 3] }; });
      shown.forEach(s => { if (s.t[4]) boxes.push(s.dot); });
      let n = 0;
      for (const { t, x, y, dot } of shown) {
        if (n >= 150) break;
        if (!t[4] && !free(dot)) continue;
        const fs = t[4] ? 13 : 12, w = t[0].length * fs * 0.6, h = fs + 2; // rough text box
        const spots = { r: [x + 6, y - h / 2, x + 6 + w, y + h / 2], l: [x - 6 - w, y - h / 2, x - 6, y + h / 2],
          t: [x - w / 2, y - 6 - h, x + w / 2, y - 6], b: [x - w / 2, y + 6, x + w / 2, y + 6 + h] };
        const side = Object.keys(spots).find(k => free(spots[k]));
        if (!side) continue;
        if (!t[4]) boxes.push(dot);
        boxes.push(spots[side]); n++;
        L.marker([t[2], t[1]], { pane: 'labels', interactive: false, keyboard: false,
          icon: L.divIcon({ className: 'town ' + side + (t[4] ? ' cap' : ''), html: '<i></i><span aria-hidden="true">' + esc(t[0]) + '</span>', iconSize: null }) }).addTo(g);
      }
    },
  });
  const satTiles = L.tileLayer('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/{z}/{y}/{x}.jpg', { maxZoom: 18, maxNativeZoom: 15, attribution: EOX_ATTR });
  // The first screen of satellite tiles is what a visitor waits for, so the national hotspots (the biggest download)
  // start once those tiles are in, or after 2.5 s at most (see loadHotspots).
  const firstTiles = new Promise(res => { satTiles.once('load', res); setTimeout(res, 2500); });
  const BASE = {
    light: glBase(OFM + 'positron', { relief: 'light', attr: OFM_ATTR + ' · ' + DEM_ATTR, fallback: osmFallback }),
    dark: glBase(OFM + 'dark', { relief: 'dark', attr: OFM_ATTR + ' · ' + DEM_ATTR, fallback: osmFallback }),
    sat: L.layerGroup([satTiles, new TownLabels()]),
  };
  const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark'; // light unless ?theme=dark
  let baseKey = null;
  function setBase() {
    const k = satOn ? 'sat' : isDark() ? 'dark' : 'light';
    if (k === baseKey) return;
    Object.values(BASE).forEach(l => map.removeLayer(l)); BASE[k].addTo(map); baseKey = k;
    // Fire-danger colours read best multiplied into a light map, and as a plain translucent fill on dark/satellite.
    map.getPane('danger').style.mixBlendMode = k === 'light' ? 'multiply' : 'normal';
  }
  const SAT_THUMB = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/4/9/14.jpg'; // south-east Australia
  const BaseSwitch = L.Control.extend({
    options: { position: 'bottomleft' },
    onAdd() {
      const b = this._b = L.DomUtil.create('button', 'baseswitch');
      b.type = 'button';
      L.DomEvent.disableClickPropagation(b); L.DomEvent.disableScrollPropagation(b);
      b.onclick = () => { satOn = !satOn; track('layer_toggled', { layer: 'satellite', on: satOn }); drawMap(true); this.update(); };
      this.update();
      return b;
    },
    update() {
      if (!this._b) return;
      this._b.innerHTML = `<span class="bs-thumb ${satOn ? 'map' : 'sat'}" aria-hidden="true"${satOn ? '' : ` style="background-image:url('${SAT_THUMB}')"`}></span><span class="bs-lbl">${satOn ? 'Map' : 'Satellite'}</span>`;
      this._b.setAttribute('aria-label', satOn ? 'Switch to the plain map' : 'Switch to satellite imagery');
    },
  });
  const hotR = L.canvas({ pane: 'hotspots', padding: 0.3 }), nearR = L.canvas({ pane: 'nearhot', padding: 0.3 });
  // Every fire and warning gets its own pin at every zoom (no grouping); pin z-order puts warnings and active fires on top.
  // L_place holds the searched-place pin, which outlives redraws.
  const L_danger = L.layerGroup().addTo(map), L_ext = L.layerGroup().addTo(map), L_warn = L.layerGroup().addTo(map), L_hot = L.layerGroup().addTo(map), L_near = L.layerGroup().addTo(map), L_fires = L.layerGroup().addTo(map), L_pins = L.layerGroup().addTo(map), L_place = L.layerGroup().addTo(map);
  const L_wind = L.layerGroup().addTo(map); // wind arrows, kept across redraws
  // Satellite is the default view each visit; the Satellite switch turns it off for the plain light or dark map.
  let scarLayer = null, satOn = true; // drawMap puts the base map on, once the map has its first view
  new BaseSwitch().addTo(map); // after satOn exists
  function mountMap(slot) {
    if (!slot) { $('#mapholder').appendChild(mapEl); return; }
    if (mapEl.parentNode !== slot) slot.appendChild(mapEl);
    map.invalidateSize();
  }
  // Map credits show when the page loads, then fold behind an "i" button on the first touch, click, drag, scroll or key
  // press on the map, or after 6 seconds, so they don't cover the map. The button opens and closes them.
  (function foldCredits() {
    const attr = map.attributionControl.getContainer(), corner = attr.parentNode;
    attr.id = 'map-credits';
    const btn = L.DomUtil.create('button', 'attr-btn', corner);
    btn.type = 'button'; btn.textContent = 'Credits'; btn.setAttribute('aria-controls', 'map-credits');
    L.DomEvent.disableClickPropagation(btn);
    const set = (open) => { corner.classList.toggle('attr-open', open); btn.setAttribute('aria-expanded', String(open)); btn.title = open ? 'Hide map credits' : 'Map credits'; btn.setAttribute('aria-label', btn.title); };
    const AUTO = ['pointerdown', 'wheel', 'keydown'];
    let timer = 0;
    const stopAuto = () => { clearTimeout(timer); AUTO.forEach(t => mapEl.removeEventListener(t, onUse, true)); };
    function onUse(e) { if (e && e.target && corner.contains(e.target)) return; stopAuto(); set(false); } // using the credits' own links doesn't fold them
    btn.onclick = () => { stopAuto(); set(!corner.classList.contains('attr-open')); };
    set(true);
    timer = setTimeout(onUse, 6000);
    AUTO.forEach(t => mapEl.addEventListener(t, onUse, { capture: true, passive: true }));
  })();

  // ---------- data loading (unchanged behaviour: per-adapter refresh, keep-last-good) ----------
  async function runAdapter(ad) {
    const st = S.adStatus[ad.id] = Object.assign(S.adStatus[ad.id] || {}, { state: 'loading' });
    const t0 = performance.now();
    try {
      const out = await ad.load();
      const prev = S.byAdapter[ad.id], n = (out.fires || []).length;
      // A feed that suddenly drops from several fires to zero is more often a glitch than an all-clear: keep the last copy, re-check in a minute.
      if (n === 0 && prev && prev.fires.length >= 3 && !st.suspectEmpty) {
        st.suspectEmpty = true; Object.assign(st, { state: 'ok', note: 'Feed returned no records; showing the previous copy and re-checking.' });
        st.nextAt = Date.now() + 60000; rebuild(); return;
      }
      st.suspectEmpty = false; st.note = null;
      S.byAdapter[ad.id] = { fires: out.fires || [], warnings: out.warnings || [] };
      Object.assign(st, { state: 'ok', count: n, at: Date.now(), error: null, notes: (out.meta && out.meta.errors) || [] });
    } catch (e) {
      Object.assign(st, { state: 'err', error: String(e && e.message || e), at: Date.now() });
      console.warn('[adapter ' + ad.id + ']', e);
    }
    st.nextAt = Date.now() + (st.state === 'err' ? Math.max(90000, Math.min(ad.refreshMs || 120000, 300000)) : (ad.refreshMs || 120000));
    if (st.ms0 == null) st.ms0 = Math.round(performance.now() - t0);
    rebuild();
    health();
  }
  async function loadExtents() {
    if (!M.perimeters) return;
    const t0 = performance.now();
    try {
      const fc = await M.perimeters.national();
      if (fc && fc.features && fc.features.length === 0 && S.extents && S.extents.features.length > 5 && !S.extSuspect) { S.extSuspect = true; S.extentsAt = Date.now() - EXTENT_MS + 60000; return; }
      S.extSuspect = false; S.extents = fc; S.extentErr = null;
    } catch (e) { S.extentErr = String(e.message || e); console.warn('[extents]', e); }
    S.extentsAt = Date.now(); rebuild();
    if (!S.boot.perimeters) { S.boot.perimeters = { ms: Math.round(performance.now() - t0), err: S.extentErr, n: S.extents ? S.extents.features.length : null }; health(); }
  }
  // Every map shows the same 72 h of satellite hotspots as the fire pages. On first load the last 24 h is fetched
  // first so the map paints quickly, then the 24–72 h window is added to it; later refreshes fetch the full 72 h.
  const hotKey = (f) => f.properties.t + ',' + f.geometry.coordinates.join(',') + ',' + (f.properties.sat || '');
  async function loadHotspots() {
    if (!M.hotspots) return;
    const first = !S.hotspots;
    if (first) await firstTiles; // the first screen of map tiles goes ahead of this, the biggest download
    const t0 = performance.now();
    const get = async (hours) => { const fc = await M.hotspots.national({ hours }); if (fc && fc.features && (fc.features.length || !S.hotspots)) S.hotspots = fc; S.hotspotErr = null; };
    // The 24–72 h window, merged under the 24 h set. Points crossing the 24 h mark between the two requests come back
    // in both, so they're dropped by key; a set from the other source (NASA FIRMS when DEA failed) isn't mixed in.
    const addOlder = async () => {
      const recent = S.hotspots, old = await M.hotspots.national({ hours: 72, after: 24 });
      if (!recent || S.hotspots !== recent || !old || !old.features || !old.features.length || (old.meta && recent.meta && old.meta.source !== recent.meta.source)) return;
      const seen = new Set(recent.features.map(hotKey));
      S.hotspots = { type: 'FeatureCollection', features: old.features.filter(f => !seen.has(hotKey(f))).concat(recent.features), meta: Object.assign({}, recent.meta, { hours: 72, older: old.meta }) };
    };
    try {
      // First load: the 24 h set paints first; the older window (larger again) waits until the browser is idle.
      if (first) { await get(24); scheduleRender(); await new Promise(r => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 5000 }) : setTimeout(r, 1500))); await addOlder(); }
      else await get(72);
    } catch (e) { S.hotspotErr = String(e.message || e); console.warn('[hotspots]', e); }
    S.hotspotsAt = Date.now(); scheduleRender();
    if (!S.boot.hotspots) { S.boot.hotspots = { ms: Math.round(performance.now() - t0), err: S.hotspotErr, n: S.hotspots ? S.hotspots.features.length : null }; health(); }
  }
  async function loadTfb() {
    if (!M.danger || !M.danger.tfbSummary) return;
    const t0 = performance.now(); let err = null;
    try { S.tfb = await M.danger.tfbSummary(); } catch (e) { err = String(e.message || e); console.warn('[tfb]', e); }
    S.tfbAt = Date.now(); scheduleRender();
    if (!S.boot.tfb) { S.boot.tfb = { ms: Math.round(performance.now() - t0), err, n: S.tfb ? 1 : 0 }; health(); }
  }
  function tick(force) {
    const now = Date.now();
    AUF.adapters.forEach(ad => { const st = S.adStatus[ad.id]; if (force || !st || (st.state !== 'loading' && now >= (st.nextAt || 0))) runAdapter(ad); });
    if (force || now - S.hotspotsAt >= HOTSPOT_MS) loadHotspots();
    if (force || now - S.extentsAt >= EXTENT_MS) loadExtents();
    if (force || now - S.tfbAt >= TFB_MS) loadTfb();
    if (WX_LABEL[S.ui.overlay]) drawWx(); // new radar and satellite frames every 10 minutes; cached for 4
    S.nextTick = now + TICK_MS;
  }
  function rebuild() {
    const all = [], warns = [];
    Object.values(S.byAdapter).forEach(b => { all.push(...b.fires); warns.push(...b.warnings); });
    S.extMatched = new Set();
    if (S.extents && M.perimeters && M.perimeters.attach) {
      try { const m = M.perimeters.attach(all, S.extents); if (m && m.forEach) m.forEach(id => S.extMatched.add(id)); } catch (e) { console.warn('[attach]', e); }
    }
    // NSW RFS sometimes re-lists ACT incidents; prefer the ACT ESA record when both exist.
    const act = all.filter(f => f.state === 'ACT');
    const inACT = (f) => /australian capital territory/i.test(f.lga || '') || (f.lat > -35.93 && f.lat < -35.12 && f.lon > 148.76 && f.lon < 149.4);
    S.fires = act.length ? all.filter(f => !(f.state === 'NSW' && inACT(f) && act.some(a => U.haversineKm(a.lat, a.lon, f.lat, f.lon) < 3))) : all;
    S.fireByUid = new Map(S.fires.map(f => [f.uid, f]));
    if (!S.firstFiresAt && S.fires.length) S.firstFiresAt = performance.now(); // painted on the next frame
    S.warnings = warns;
    scheduleRender();
  }
  // Background redraws (a feed arrived, hotspots refreshed) rebuild the whole page and every map layer. About a dozen
  // feeds land in the first couple of seconds, and redrawing for each one kept phones busy and slow to respond, so a
  // redraw waits until RENDER_GAP ms after the previous one and the arrivals in between share it. The first one after
  // a quiet spell still runs on the next frame.
  const RENDER_GAP = 700;
  let renderQueued = false, lastRefreshAt = -Infinity;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    const run = () => requestAnimationFrame(() => { renderQueued = false; lastRefreshAt = performance.now(); renderView(false, true); });
    const wait = lastRefreshAt + RENDER_GAP - performance.now();
    if (wait > 0) setTimeout(run, wait); else run();
  }

  // ---------- selections ----------
  // A warning whose fire is listed is "linked": the fire carries the top level; lower-level ones are extra areas for it.
  const linkedFire = (w) => w.fireUid ? S.fireByUid.get(w.fireUid) : null;
  const warnHref = (w) => '/#/warning/' + encodeURIComponent(w.uid);
  function allWarnings(st) {
    const a = S.fires.filter(f => f.alert && (!st || f.state === st)).map(f => ({ fire: f, alert: f.alert, title: prettyName(f.name), sub: calm(f.headline || f.location || ''), state: f.state, updated: f.updated, href: fireHref(f.uid) }));
    const b = S.warnings.filter(w => w.alert && (!st || w.state === st)).map(w => { const f = linkedFire(w); return { alert: w.alert, title: w.title || ALERT_TXT[w.alert], sub: f ? 'Also issued for ' + prettyName(f.name) : '', state: w.state, updated: w.updated, href: warnHref(w) }; });
    return a.concat(b).sort((x, y) => (ALERT_RANK[y.alert] - ALERT_RANK[x.alert]) || (Date.parse(y.updated || 0) - Date.parse(x.updated || 0)));
  }
  // Column sorting. Ties (and the default) fall back to largest first, then warning level and status.
  // Fires with unknown size always sort after sized ones, whichever direction size is sorted.
  const CONT_RANK = (f) => cat(f) === 'planned' ? 0 : ({ out_of_control: 4, being_controlled: 3, unknown: 2, under_control: 1 }[f.status] || 2);
  function rowCompare(a, b) {
    const t = S.table, sgn = t.dir === 'asc' ? 1 : -1;
    const bySize = (hasSize(b) - hasSize(a)) || ((b.sizeHa || 0) - (a.sizeHa || 0)) || ((ALERT_RANK[b.alert] || 0) - (ALERT_RANK[a.alert] || 0)) || ((STATUS_RANK[b.status] || 0) - (STATUS_RANK[a.status] || 0));
    let d = 0;
    if (t.sort === 'size') d = (hasSize(b) - hasSize(a)) || sgn * ((a.sizeHa || 0) - (b.sizeHa || 0));
    else if (t.sort === 'name') d = sgn * prettyName(a.name).localeCompare(prettyName(b.name), 'en-AU', { sensitivity: 'base', numeric: true });
    else if (t.sort === 'state') d = sgn * a.state.localeCompare(b.state);
    else if (t.sort === 'cont') d = sgn * (CONT_RANK(a) - CONT_RANK(b));
    return d || bySize;
  }
  function tableRows(st) {
    const t = S.table, q = t.q.trim().toLowerCase();
    return S.fires.filter(f => {
      if (st && f.state !== st) return false;
      const c = cat(f);
      if (t.kind === 'fires' && c === 'planned') return false;
      if (t.kind === 'planned' && c !== 'planned') return false;
      if (c === 'controlled' && !t.controlled) return false;
      if (t.within && (!f.updated || Date.now() - Date.parse(f.updated) > t.within * 864e5)) return false;
      if (q && ![f.name, f.location, f.lga, f.agency, f.typeLabel, STATE_NAME[f.state], f.state].some(v => v && String(v).toLowerCase().includes(q))) return false;
      return true;
    }).sort(rowCompare);
  }
  // The chips only hide fires without a warning: a fire carrying an AWS warning keeps its pin and warning area.
  const mapFires = (st) => S.fires.filter(f => (!st || f.state === st) && (S.ui.show[cat(f)] || f.alert));

  // ---------- router ----------
  const STATE_PATH = /^\/(nsw|vic|qld|sa|wa|tas|nt|act)\/?$/i;
  const pathState = (path) => { const m = STATE_PATH.exec(path || ''); return m ? m[1].toUpperCase() : null; };
  const NEAR_PATH = /^\/fires-near-me\/?$/;
  const WARN_PATH = /^\/warnings\/?$/;
  const FIRE_PATH = /^\/(nsw|vic|qld|sa|wa|tas|nt|act)\/fire\/([a-z0-9-]+)\/?$/i;
  // A fire page's uid: the page itself says (data-fire-uid), else /data/pages.json, else the id at the end of the path
  // (Queensland incident numbers look like qf7-26-158562, NSW ones are digits). tools/fire-pages.mjs and 404.html agree.
  function firePathUid(path, m) {
    const p = path.replace(/\/?$/, '/'), st = m[1].toLowerCase(), seg = m[2].toLowerCase();
    if (BAKED && BAKED.path === p) return BAKED.uid;
    if (PAGES_REV[p]) return PAGES_REV[p];
    const q = st === 'qld' && /(?:^|-)(qf\d+-\d+-\d+)$/.exec(seg), d = /(?:^|-)(\d+)$/.exec(seg);
    return st + ':' + (q ? q[1].toUpperCase() : d ? d[1] : seg);
  }
  // The route comes from the path (/nsw/, /nsw/fire/…) unless the #fragment names a fire, warning or state.
  function parseHash() {
    let h = (location.hash || '').replace(/^#/, '');
    try { h = decodeURIComponent(h); } catch (e) { /* a truncated link ("%3"): keep the raw text */ }
    let m;
    if ((m = h.match(/^\/state\/([a-z]+)/i)) && STATES.includes(m[1].toUpperCase())) return { view: 'state', st: m[1].toUpperCase() };
    if ((m = h.match(/^\/fire\/(.+)$/))) return { view: 'fire', uid: m[1] };
    if ((m = h.match(/^\/warning\/(.+)$/))) return { view: 'warning', uid: m[1] };
    if (/^[a-z]{2,3}:.+/.test(h)) return { view: 'fire', uid: h }; // legacy #nsw:123 links
    if (STATIC_PAGE && location.pathname.replace(/\/?$/, '/') === STATIC_PAGE.path) return { view: 'static' };
    const fp = FIRE_PATH.exec(location.pathname);
    if (fp) return { view: 'fire', uid: firePathUid(location.pathname, fp) };
    const ps = pathState(location.pathname);
    if (ps) return { view: 'state', st: ps };
    if (NEAR_PATH.test(location.pathname)) return { view: 'near' };
    if (WARN_PATH.test(location.pathname)) return { view: 'warnings' };
    if ((m = h.match(/^\/(top|states)$/))) return { view: 'home', anchor: m[1] === 'top' ? 'top-fires' : 'states' };
    return { view: 'home' };
  }
  // Old #/state/nsw links (and /nsw/#/state/nsw) move to the state's real path, and #/fire/{uid} links to the fire's
  // page once /data/pages.json lists one, without a new history entry.
  function canonicalizeUrl() {
    let h = location.hash || '';
    try { h = decodeURIComponent(h); } catch (e) { /* keep raw */ }
    const m = h.match(/^#\/state\/([a-z]+)\/?$/i), f = h.match(/^#\/fire\/(.+)$/);
    const to = m && STATES.includes(m[1].toUpperCase()) ? stateHref(m[1].toUpperCase()) : f && PAGES && PAGES[f[1]] ? PAGES[f[1]][0] : null;
    if (to) { try { history.replaceState(history.state, '', to); } catch (e) { /* file:// or sandboxed: keep the hash route */ } }
  }
  // Same-site links to the home page or a state page change the URL without reloading the app (feeds stay loaded).
  function inAppUrl(a) {
    const href = a.getAttribute('href');
    if (!href || href.charAt(0) !== '/' || href.charAt(1) === '/' || a.target === '_blank' || a.hasAttribute('download')) return null;
    let u; try { u = new URL(href, location.href); } catch (e) { return null; }
    if (u.origin !== location.origin || u.search) return null;
    return u.pathname === '/' || pathState(u.pathname) || NEAR_PATH.test(u.pathname) || WARN_PATH.test(u.pathname) || FIRE_PATH.test(u.pathname) ? u : null;
  }
  // Each history entry gets a key in history.state, so Back/Forward (not a fresh click) restores that entry's list
  // page and scroll position. Scroll restoration is manual so the browser's own restore doesn't fight the re-render.
  const navMem = new Map();
  let navSeq = 0, curKey = null;
  function entryKey() {
    const st = history.state;
    if (st && st.auf) return st.auf;
    const k = Date.now().toString(36) + '.' + (++navSeq);
    try { history.replaceState(Object.assign({}, st, { auf: k }), ''); } catch (e) { /* ignore */ }
    return k;
  }
  // A scroll target (section anchor or restored y) stays in force across re-renders and async fills until the user
  // scrolls, types or taps, so content loading above it can't leave the page in the wrong place.
  const PENDING_MS = 30000;
  function reScroll() {
    const p = S.pending;
    if (p && Date.now() > p.until) S.pending = null;
    if (!S.pending) return false;
    if (p.anchor) { const el = document.getElementById(p.anchor); if (el) el.scrollIntoView(); } else window.scrollTo(0, p.y);
    return true;
  }
  ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(t => window.addEventListener(t, () => { S.pending = null; }, { passive: true, capture: true }));
  function closeMenu() { $('#menu').hidden = true; $('#burger').setAttribute('aria-expanded', 'false'); }
  function onRoute() {
    canonicalizeUrl();
    const r = parseHash(), prev = S.route, key = entryKey();
    const same = prev && prev.view === r.view && prev.st === r.st && prev.uid === r.uid;
    if (curKey && curKey !== key) navMem.set(curKey, { page: S.table.page, y: window.scrollY, warnAll: S.warnAll });
    const saved = curKey !== key ? navMem.get(key) : null;
    curKey = key; S.route = r; closeMenu();
    S.pending = r.anchor ? { anchor: r.anchor, until: Date.now() + PENDING_MS } : saved ? { y: saved.y, until: Date.now() + PENDING_MS } : null;
    if (!same) { S.fitPending = true; S.table.page = saved ? saved.page : 1; S.warnAll = saved ? saved.warnAll : false; trackedFire = trackedMissing = null; popupsThisRoute = 0; mapTouched = false; routeVia = takeVia(); renderView(true); trackRoute(r); }
    else if (saved && !r.anchor) window.scrollTo(0, saved.y);
    if (r.anchor) requestAnimationFrame(() => { const el = document.getElementById(r.anchor); if (el) el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
  }

  // Focus survives a re-render through a stable key: id, name+value, a data-* attribute, the pager button's label, or
  // a link's class+href. If the element is gone, focus goes to its section heading instead of <body>.
  function focusKey(el, view) {
    if (!el || el === document.body) return null;
    if (mapEl.contains(el)) return { map: el };
    if (!view.contains(el)) return null;
    const q = (v) => '"' + CSS.escape(v) + '"', sec = el.closest('section[id]'), k = { sec: sec && sec.id };
    const d = ['data-within', 'data-tab', 'data-day', 'data-show', 'data-sort'].find(n => el.hasAttribute(n));
    if (el.id) k.sel = '#' + CSS.escape(el.id);
    else if (el.type === 'radio' && el.name) k.sel = `input[name=${q(el.name)}][value=${q(el.value)}]`;
    else if (el.closest('.pager')) { k.sel = '.pager button'; k.text = el.textContent; } // data-page shifts when paging
    else if (d) k.sel = `[${d}=${q(el.getAttribute(d))}]`;
    else if (el.tagName === 'A' && el.getAttribute('href')) k.sel = 'a' + (el.classList[0] ? '.' + CSS.escape(el.classList[0]) : '') + `[href=${q(el.getAttribute('href'))}]`;
    if (el.id === 'rq') k.range = [el.selectionStart, el.selectionEnd, el.selectionDirection];
    return k;
  }
  function restoreFocus(k, view) {
    if (k.map) { (k.map.isConnected ? k.map : mapEl).focus({ preventScroll: true }); return; }
    let el = !k.sel ? null : k.text != null ? Array.from(view.querySelectorAll(k.sel)).find(b => b.textContent === k.text) : view.querySelector(k.sel);
    if (el && el.disabled) el = k.text != null ? view.querySelector('.pager [aria-current]') : null;
    if (!el && k.sec) { el = view.querySelector('#' + CSS.escape(k.sec) + ' h2'); if (el) el.tabIndex = -1; }
    if (!el) return;
    el.focus({ preventScroll: true });
    if (k.range) try { el.setSelectionRange(k.range[0], k.range[1], k.range[2] || 'none'); } catch (e) { /* not a text field */ }
  }

  let composing = false, renderDeferred = false, deferredAt = 0;
  const KEEP = ['fdrtable', 'p-now', 'p-wx', 'p-fdr', 'p-veg', 'p-hot', 'd-town', 'd-park', 'f-lga'];
  const isPlaceholder = (el) => !!el.querySelector('.loading') || /^[…—]?$/.test(el.textContent.trim());
  // isNav: a route change. fromRefresh: a background data refresh (scheduleRender); everything else is a user action.
  // Analytics: no-op unless PostHog loaded (live site only). The snippet's stub queues calls made before the library arrives.
  const uidState = (uid) => (AUF.adapters.find(a => a.id === String(uid || '').split(':')[0]) || {}).state || null;
  const routeState = (r) => r.st || (r.uid ? uidState(r.uid) : null);
  // Every event carries the page it happened on (view + state); an event's own props win.
  const track = (event, props) => { try { if (window.posthog && window.posthog.capture) window.posthog.capture(event, Object.assign({ view: S.route.view, state: routeState(S.route) }, props)); } catch (e) { /* never break the page */ } };
  let trackedFire = null, trackedMissing = null, searchTimer = 0, pendingVia = null, routeVia = 'landing', routeN = 0, popupsThisRoute = 0, mapTouched = false;
  // How the visitor reached the route: the in-app link they clicked (set by the boot click listener), Back/Forward
  // ('history'), or the first route of the page load ('landing'; $referrer says from where).
  const VIA = [['.rrow', 'table'], ['.wrow', 'warnings_list'], ['.scard', 'state_card'], ['.leaflet-popup', 'map_popup'], ['.tfbline', 'fire_ban_line'], ['.warncard', 'linked_warning'], ['.note', 'warning_page'], ['.facts', 'fire_page'], ['.back', 'back_link'], ['.viewall', 'view_all'], ['#menu', 'menu'], ['.masthead', 'header'], ['.foot', 'footer']];
  const viaFor = (a) => { const v = (VIA.find(([sel]) => a.closest(sel)) || [0, 'other_link'])[1]; return v === 'table' && S.table.q.trim() ? 'table_search' : v; };
  const takeVia = () => { const p = pendingVia; pendingVia = null; return routeN++ === 0 ? 'landing' : p && Date.now() - p.at < 2000 ? p.via : 'history'; };
  function trackRoute(r) {
    track('$pageview', { $current_url: location.href, view: r.view, state: routeState(r), fire_uid: r.view === 'fire' ? r.uid : null, warning_uid: r.view === 'warning' ? r.uid : null, via: routeVia });
  }
  function trackFire(f) {
    if (!f || trackedFire === f.uid) return;
    trackedFire = f.uid;
    track('fire_viewed', { fire_uid: f.uid, state: f.state, source: f.source, kind: f.kind, status: f.status, alert: f.alert || 'none', size_ha: f.sizeHa != null ? Math.round(f.sizeHa) : null, has_perimeter: !!f.geometry, has_official_link: !!f.url, stale: !!isStale(f), via: routeVia });
  }
  function trackWarning(w) {
    if (!w || trackedFire === w.uid) return;
    trackedFire = w.uid;
    track('warning_viewed', { warning_uid: w.uid, state: w.state, alert: w.alert || 'none', linked_fire_uid: w.fireUid || null, has_area: !!(w.geometry && w.geometry.type !== 'Point'), has_official_link: !!w.url, via: routeVia });
  }
  function trackMissing(uid, what, reason) {
    if (trackedMissing === uid) return;
    trackedMissing = uid;
    track('route_unresolved', { what, reason, fire_uid: what === 'fire' ? uid : null, warning_uid: what === 'warning' ? uid : null, via: routeVia });
  }
  // ---- data health: one summary per page load, once every feed has answered once (or the tab hides / 60 s pass) ----
  const errKind = (m) => { m = String(m || ''); const h = /HTTP (\d)\d\d/.exec(m); return h ? 'http_' + h[1] + 'xx' : /abort|timed? ?out/i.test(m) ? 'timeout' : /failed to fetch|networkerror|load failed|network request failed/i.test(m) ? 'network' : /json|unexpected (token|end)|not a cap|not an array|pars|xml|syntax/i.test(m) ? 'parse' : 'other'; };
  const partLabel = (e) => String(e).split(':')[0].trim().slice(0, 32) + ':' + errKind(e); // 'CAP parse:parse', never the raw message (URLs, headlines)
  const partLabels = (errs) => [...new Set((errs || []).map(partLabel))].slice(0, 4).join(',') || null;
  let healthSent = false;
  function health(trigger) {
    if (healthSent) return;
    const pend = AUF.adapters.filter(a => !S.adStatus[a.id] || S.adStatus[a.id].ms0 == null).length + ['hotspots', 'perimeters', 'tfb'].filter(k => !S.boot[k]).length;
    if (!trigger && pend) return;
    healthSent = true;
    const p = { trigger: trigger || 'complete', pending_feeds: pend, first_fires_ms: S.firstFiresAt ? Math.round(S.firstFiresAt) : null, fires: S.fires.length, warnings: S.warnings.length, online: navigator.onLine, net: (navigator.connection && navigator.connection.effectiveType) || null };
    const by = { error: [], empty: [], partial: [] }; let slow = null;
    AUF.adapters.forEach(a => {
      const st = S.adStatus[a.id] || {}, k = a.id;
      const status = st.ms0 == null ? 'pending' : st.state === 'err' ? 'error' : !st.count ? 'empty' : st.notes && st.notes.length ? 'partial' : 'ok';
      p[k + '_status'] = status; p[k + '_ms'] = st.ms0 != null ? st.ms0 : null; p[k + '_count'] = st.state === 'err' ? null : st.count != null ? st.count : null;
      if (status === 'error') p[k + '_error'] = errKind(st.error);
      if (status === 'partial') p[k + '_partial'] = partLabels(st.notes);
      if (by[status]) by[status].push(a.state);
      if (st.ms0 != null && (!slow || st.ms0 > slow.ms)) slow = { id: k, ms: st.ms0 };
    });
    ['hotspots', 'perimeters', 'tfb'].forEach(k => { const b = S.boot[k]; p[k + '_status'] = !b ? 'pending' : b.err ? 'error' : b.n === 0 ? 'empty' : 'ok'; p[k + '_ms'] = b ? b.ms : null; if (b && b.err) p[k + '_error'] = errKind(b.err); });
    p.failed_states = by.error.sort().join(',') || 'none'; p.empty_states = by.empty.sort().join(',') || 'none'; p.partial_states = by.partial.sort().join(',') || 'none';
    p.slowest_feed = slow && slow.id;
    track('feeds_loaded', p);
  }
  // Fire-page enrichment and state danger table: one event per fire (or panel) per page load, and only when something failed.
  const detailsSent = new Set();
  function reportDetails(f, ps) {
    if (detailsSent.has(f.uid)) return; detailsSent.add(f.uid);
    const t0 = performance.now(), names = Object.keys(ps).filter(k => ps[k]);
    Promise.allSettled(names.map(k => ps[k])).then(rs => {
      const failed = [], parts = [];
      rs.forEach((r, i) => { if (r.status === 'rejected') failed.push(names[i] + ':' + errKind(r.reason && r.reason.message || r.reason)); else ((r.value && r.value.errors) || []).forEach(e => parts.push(names[i] + '.' + partLabel(e))); });
      if (failed.length || parts.length) track('details_degraded', { view: 'fire', fire_uid: f.uid, state: f.state, panels_failed: failed.join(',') || 'none', parts_failed: [...new Set(parts)].slice(0, 6).join(',') || 'none', ms: Math.round(performance.now() - t0) });
    });
  }
  function degradedOnce(panel, e) { const k = panel + ':' + (S.route.st || ''); if (detailsSent.has(k)) return; detailsSent.add(k); track('details_degraded', { panels_failed: panel + ':' + errKind(e && e.message || e), parts_failed: 'none' }); }
  const cleanQuery = (q) => q.toLowerCase().replace(/\S+@\S+/g, '[email]').replace(/\d/g, '#').replace(/\s+/g, ' ').slice(0, 40);
  // Title, description and canonical URL for the page the route belongs to. tools/build.mjs writes the same strings
  // into the static pages; keep the two in step.
  const STATE_TITLE = { NSW: 'NSW fire map: live RFS bushfires in New South Wales today', VIC: 'VIC fire map: live CFA and VicEmergency bushfires today',
    QLD: 'QLD fire map: live Queensland bushfires and warnings today', SA: 'SA fire map: live CFS bushfires in South Australia today', WA: 'WA fire map: live DFES bushfires, Perth and Western Australia',
    TAS: 'TAS fire map: live Tasmania bushfires and fire alerts today', NT: 'NT fire map: live Northern Territory bushfires today', ACT: 'ACT fire map: live Canberra and ACT bushfires today' };
  const STATE_DESC = { QLD: 'Live Queensland bushfire map: incidents and warnings from Queensland Fire Department, fire danger ratings and local fire bans. Unofficial.',
    WA: 'Live WA bushfire map for Perth and Western Australia: Emergency WA (DFES) incidents and warnings, fire danger ratings and total fire bans. Unofficial.',
    TAS: 'Live Tasmania bushfire map: incidents and warnings from Tasmania Fire Service, fire danger ratings and satellite hotspots. Unofficial.',
    NT: 'Live Northern Territory fire map: satellite hotspots, fire scars and links to the official NT incident map. Unofficial.' };
  const STATE_LEDE = { WA: 'Track active bushfires in Perth and across Western Australia on a live WA fire map. It shows the incidents and warnings DFES publishes on Emergency WA, its official incident map, with fire danger ratings by district and satellite hotspots.' };
  function pageMeta(st) {
    if (!st) return { path: '/', title: 'Bushfire Map: live fires and warnings across Australia today', description: 'Live map of Australian bushfires from every state fire agency, with warnings, fire danger ratings and total fire bans. Unofficial.' };
    const ad = AUF.adapters.find(a => a.state === st);
    return { path: stateHref(st), title: STATE_TITLE[st],
      description: STATE_DESC[st] || `Live ${STATE_NAME[st]} bushfire map: incidents and warnings from ${STATE_AGENCY[st] || (ad && ad.label) || 'the state fire agency'}, fire danger ratings and total fire bans. Unofficial.` };
  }
  const STATE_AGENCY = { NSW: 'NSW Rural Fire Service', VIC: 'VicEmergency (CFA, DEECA and FRV)', QLD: 'Queensland Fire Department', SA: 'SA Country Fire Service (CFS) and MFS', WA: 'Emergency WA (DFES) and DBCA', TAS: 'Tasmania Fire Service', ACT: 'ACT Emergency Services Agency' };
  // robots: null (indexable), or the robots meta value, e.g. 'noindex' for a view whose fire or warning isn't listed (a
  // soft error page) or 'noindex, follow' for a minor fire's page.
  function setHead(meta, robots) {
    document.title = meta.title;
    const tag = (sel, make) => document.head.querySelector(sel) || document.head.appendChild(make());
    tag('meta[name="description"]', () => Object.assign(document.createElement('meta'), { name: 'description' })).setAttribute('content', meta.description);
    tag('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' })).setAttribute('href', 'https://bushfiremap.com' + meta.path);
    let rb = document.head.querySelector('meta[name="robots"]');
    if (robots) { if (!rb) { rb = document.createElement('meta'); rb.name = 'robots'; document.head.appendChild(rb); } rb.content = robots; }
    else if (rb) rb.remove();
  }
  function renderView(isNav, fromRefresh) {
    const view = $('#view'), active = document.activeElement;
    // Replacing the search box mid-composition breaks IME / Android keyboard input, and replacing the overlay <select>
    // closes its open dropdown: skip the refresh and render once afterwards (compositionend / focusout below).
    // The select keeps focus after a choice, so its hold lasts at most 20 s; otherwise the page would stop updating.
    if (fromRefresh && !isNav && active && ((composing && active.id === 'rq') || active.id === 'overlay' || /^ov-/.test(active.id) || active.id === 'nq')) {
      if (!renderDeferred) deferredAt = Date.now();
      if (active.id === 'rq' || Date.now() - deferredAt < 20000) { renderDeferred = true; return; }
    }
    renderDeferred = false;
    const y = window.scrollY, fk = isNav ? null : focusKey(active, view);
    // Keep async panels that are already filled across a same-route render, so the page never gets shorter and the
    // scroll position isn't clamped (browsers without scroll anchoring, e.g. Safari). The fills then refresh them.
    const keep = {};
    if (!isNav) KEEP.forEach(id => { const el = document.getElementById(id); if (el && !isPlaceholder(el)) keep[id] = [el.innerHTML, el.getAttribute('style')]; });
    mountMap(null); // park the map before replacing markup
    const r = S.route;
    let html = '', meta = pageMeta(r.view === 'state' ? r.st : null), robots = null;
    if (r.view === 'static') { html = STATIC_PAGE.html; meta = { path: STATIC_PAGE.path, title: STATIC_PAGE.title, description: STATIC_PAGE.description }; }
    else if (r.view === 'state') html = stateView(r.st);
    else if (r.view === 'warnings') { html = warningsView(); meta = WARN_META; }
    else if (r.view === 'near') { html = nearView(); meta = { path: '/fires-near-me/', title: 'Fires near me: live bushfire map of Australia - Bushfire Map', description: 'Find bushfires near your location, or choose a state or town.' }; }
    else if (r.view === 'fire') {
      // A fire's own page keeps the head tags it was served with; its static content shows until the feed lists the fire.
      const f = S.fireByUid.get(r.uid), baked = BAKED && BAKED.uid === r.uid, pg = PAGES && PAGES[r.uid];
      html = !f && baked ? BAKED.html : fireView(f, r.uid); trackFire(f);
      if (baked) { meta = { path: BAKED.path, title: BAKED.title, description: BAKED.description }; robots = BAKED.robots; }
      else if (!f) robots = 'noindex';
      else { meta.title = `${prettyName(f.name)}, ${STATE_NAME[f.state]}: map and status - Bushfire Map`; if (pg) { meta.path = pg[0]; robots = pg[1] ? null : 'noindex, follow'; } }
    }
    else if (r.view === 'warning') { const w = S.warnings.find(x => x.uid === r.uid); html = warningView(w, r.uid); trackWarning(w); robots = w ? null : 'noindex'; if (w) meta.title = `${w.title || ALERT_TXT[w.alert]} (${w.state} ${ALERT_TXT[w.alert] || 'warning'}) - Bushfire Map`; }
    else html = homeView();
    setHead(meta, robots);
    view.innerHTML = html;
    Object.keys(keep).forEach(id => { const el = document.getElementById(id); if (el && isPlaceholder(el)) { el.innerHTML = keep[id][0]; if (keep[id][1]) el.setAttribute('style', keep[id][1]); } });
    mountMap($('.mapslot', view));
    drawMap(isNav || !fromRefresh); // only background refreshes wait behind an open popup
    afterRender();
    renderChrome();
    if (isNav) { if (!r.anchor) window.scrollTo(0, S.pending && S.pending.y != null ? S.pending.y : 0); }
    else if (!reScroll()) window.scrollTo(0, y);
    if (fk) restoreFocus(fk, view);
  }
  document.addEventListener('compositionstart', e => { if (e.target.id === 'rq') composing = true; });
  document.addEventListener('compositionend', e => { if (e.target.id !== 'rq') return; composing = false; S.table.q = e.target.value; S.table.page = 1; renderView(false); });
  document.addEventListener('focusout', e => { if (e.target.id === 'rq') composing = false; if (renderDeferred && (e.target.id === 'overlay' || /^ov-/.test(e.target.id) || e.target.id === 'rq' || e.target.id === 'nq')) scheduleRender(); });

  // ---------- shared components ----------
  // NAFI colours each burnt area by the month it burnt: the fsm_current palette (read from its WMS images in November
  // 2026), with the label colour that reads best on each swatch.
  const SCAR_MONTHS = [['#826482', '#fff'], ['#6e82a5', '#1d1a10'], ['#374b37', '#fff'], ['#46af91', '#1d1a10'], ['#33ff99', '#1d1a10'], ['#33ff33', '#1d1a10'],
    ['#338433', '#fff'], ['#ffff00', '#1d1a10'], ['#ff964b', '#1d1a10'], ['#ff80ff', '#1d1a10'], ['#a03ca0', '#fff'], ['#320032', '#fff']];
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function scarLegend() {
    const n = Number(todayIn('Australia/Darwin').slice(5, 7)); // the layer covers this calendar year, so January to now
    const label = `Colour key: burnt areas are coloured by the month they burnt, ${n > 1 ? 'January to ' : ''}${MONTH_NAMES[n - 1]}`;
    return `<span class="lg-scar"><span>Burnt in</span><span class="scarbar" role="img" aria-label="${esc(label)}">${SCAR_MONTHS.slice(0, n).map(([bg, ink], i) => `<i style="background:${bg};color:${ink}" title="${MONTH_NAMES[i]}" aria-hidden="true">${MONTH_NAMES[i][0]}</i>`).join('')}</span><span class="lg-note">Northern Australia · NAFI</span></span>`;
  }
  // Rain colours: RainViewer's Universal Blue scheme from 15 to 50 dBZ, then its hail pink (from its published colour table).
  const RAIN_KEY = ['#88ddee', '#00a3e0', '#0077aa', '#005588', '#ffee00', '#ffaa00', '#ff4400', '#c10000', '#ff77ff'];
  // Wind arrows: [up to km/h, fill].
  const WIND_BANDS = [[10, '#78b4dc'], [20, '#50aa96'], [30, '#ffdc50'], [40, '#ff9628'], [60, '#e63c32'], [80, '#aa2882'], [Infinity, '#6e1450']];
  const WX_LABEL = { radar: 'Rain radar', wind: 'Wind', smoke: 'Smoke' };
  const wxNote = {}; // overlay -> "Radar image at 3:40 pm AEDT (5 min ago)", filled in once the overlay has loaded
  // The key for a rain, wind or smoke overlay, shown in a panel in the map's bottom-left corner.
  function wxKeyHtml(kind) {
    const note = `<div class="wxk-note" data-wxnote="${kind}">${esc(wxNote[kind] || 'Loading…')}</div>`;
    if (kind === 'radar') return `<div class="wxk-h">Rain radar</div>
      <div class="wxk-bar" role="img" aria-label="Colour key: light rain is pale blue, moderate rain dark blue, heavy rain yellow to red, hail pink">${RAIN_KEY.map(c => `<i style="background:${c}"></i>`).join('')}</div>
      <div class="wxk-ticks wxk-rain" aria-hidden="true"><span>Light</span><span>Heavy</span><span>Hail</span></div>${note}`;
    if (kind === 'wind') return `<div class="wxk-h">Wind speed, km/h</div>
      <div class="wxk-bar" role="img" aria-label="Colour key: arrows are pale blue under 10 km/h, teal from 10, yellow from 20, orange from 30, red from 40, purple from 60 and dark purple from 80 km/h">${WIND_BANDS.map(([, c]) => `<i style="background:${c}"></i>`).join('')}</div>
      <div class="wxk-ticks wxk-wind" aria-hidden="true">${WIND_BANDS.map((b, i) => `<span>${i ? WIND_BANDS[i - 1][0] : 0}${i === WIND_BANDS.length - 1 ? '+' : ''}</span>`).join('')}</div>
      <div class="wxk-sub">Arrows point downwind.</div>${note}`;
    return `<div class="wxk-h">Smoke from space</div>
      <div class="wxk-sw"><span><i class="sw-smoke"></i>Smoke: grey haze</span><span><i class="sw-cloud"></i>Cloud: bright white</span></div>${note}`;
  }
  const loadingFires = () => AUF.adapters.some(a => !S.byAdapter[a.id] && (!S.adStatus[a.id] || S.adStatus[a.id].state === 'loading'));
  const OVERLAYS = [['hotspots', 'Satellite hotspots'], ['danger', 'Fire danger'], ['radar', 'Rain radar'], ['wind', 'Wind'], ['smoke', 'Smoke'], ['scars', 'Burnt areas this year'], ['none', 'No overlay']];
  const ovSvg = (d) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const OV_ICON = {
    hotspots: '<svg viewBox="0 0 20 20" fill="currentColor"><circle cx="6" cy="7" r="1.8"/><circle cx="12.5" cy="5.5" r="1.4"/><circle cx="10" cy="11" r="2"/><circle cx="15" cy="12.5" r="1.5"/><circle cx="6.5" cy="14.5" r="1.3"/></svg>',
    danger: ovSvg('<path d="M3 14a7 7 0 0 1 14 0"/><path d="M10 14l3.5-4.5"/><circle cx="10" cy="14" r="1" fill="currentColor"/>'),
    radar: ovSvg('<path d="M6 12h8.5a3 3 0 0 0 .3-6 4.5 4.5 0 0 0-8.6 1A2.5 2.5 0 0 0 6 12z"/><path d="M7.5 14.5l-.8 2M11 14.5l-.8 2M14.5 14.5l-.8 2"/>'),
    wind: ovSvg('<path d="M2.5 8h9.5a2.5 2.5 0 1 0-2.5-2.5"/><path d="M2.5 12h12a2.5 2.5 0 1 1-2.5 2.5"/>'),
    smoke: ovSvg('<path d="M9 17c-2-2.2 2-3.8 0-6s2-4 0-6.5"/><path d="M13 17c-1.5-1.8 1.5-3 0-4.8"/>'),
    scars: ovSvg('<rect x="3.5" y="3.5" width="13" height="13" rx="2"/><path d="M3.5 10 10 3.5M3.5 15.5l12-12M9 16.5l7.5-7.5"/>'),
    none: ovSvg('<path d="m3 6 4.5-2 5 2 4.5-2v10l-4.5 2-5-2L3 16z"/><path d="M7.5 4v10M12.5 6v10"/>'),
  };
  function mapCard(opts) {
    const o = S.ui;
    const st = opts.st;
    const n = { active: 0, controlled: 0, planned: 0 };
    S.fires.forEach(f => { if (!st || f.state === st) n[cat(f)]++; });
    const cur = OVERLAYS.find(x => x[0] === o.overlay) || OVERLAYS[0];
    const overlayOpts = OVERLAYS.map(([v, l]) => `<li role="option" id="ov-${v}" data-ov="${v}" tabindex="-1" aria-selected="${o.overlay === v}"><span class="ls-radio" aria-hidden="true"></span><span class="ls-t">${l}</span><span class="ls-ico" aria-hidden="true">${OV_ICON[v]}</span></li>`).join('');
    const dayBtns = o.overlay === 'danger' ? `<div class="daypick"><span class="lbl">Show</span>${[1, 2, 3, 4].map(d => `<button type="button" data-day="${d}" aria-pressed="${o.dangerDay === d}">${['Today', 'Tomorrow', 'Day 3', 'Day 4'][d - 1]}</button>`).join('')}</div>` : '';
    const warnKey = `<span>${awsSvg('advice', 14)}Advice</span><span>${awsSvg('watch_act', 14)}Watch and Act</span><span>${awsSvg('emergency', 14)}Emergency Warning</span>`;
    const legend = o.overlay === 'danger'
      ? ['Moderate', 'High', 'Extreme', 'Catastrophic'].map(r => `<span><i style="background:${M.danger ? M.danger.ratingColor(r) : '#ccc'}"></i>${r}</span>`).join('')
      : o.overlay === 'scars' ? scarLegend() + warnKey
      : warnKey + (o.overlay === 'hotspots' ? '<span class="lg-note">Hotspots detected:</span><span><i style="background:var(--hot1);border-radius:50%"></i>in the last 3 h</span><span><i style="background:var(--hot3);border-radius:50%"></i>3–24 h ago</span><span><i style="background:#b39a76;border-radius:50%"></i>1–3 days ago</span>' : '');
    // Fire and warning maps have no category chips; they still get the key when an overlay needs one to be read.
    const legendOnly = opts.noChips && (o.overlay === 'scars' || o.overlay === 'danger');
    return `<div class="mapcard${opts.cls ? ' ' + opts.cls : ''}">
      <div class="mapbar"><div class="lsel"><button type="button" class="lsel-btn" id="overlay" aria-haspopup="listbox" aria-expanded="false" aria-controls="overlay-list"><span class="vh">Map layer: </span><span class="ls-ico" aria-hidden="true">${OV_ICON[cur[0]]}</span>${cur[1]}<svg class="ls-chev" viewBox="0 0 12 8" aria-hidden="true"><path d="m1 1.5 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.7"/></svg></button><ul class="lsel-list" id="overlay-list" role="listbox" aria-label="Map layer" hidden><li class="ls-h" role="presentation">Map layer</li>${overlayOpts}</ul></div>
        <div class="sw-row"><label class="sw" title="Mapped fire boundaries: the area burnt so far"><input type="checkbox" role="switch" id="sw-ext"${o.extents ? ' checked' : ''}>Perimeters<span class="sw-key perim" aria-hidden="true"></span></label><label class="sw"><input type="checkbox" role="switch" id="sw-warn"${o.warnAreas ? ' checked' : ''}>Warning areas<span class="sw-key warn" aria-hidden="true"></span></label></div></div>
      <div class="mapslot${opts.short ? ' short' : ''}"></div>
      ${opts.noChips ? (legendOnly ? `<div class="mapfoot"><div class="legend-inline">${legend}</div></div>` : '') : `<div class="mapfoot"><div class="chips" role="group" aria-label="Show on map"><button type="button" class="chip wild" data-show="active" aria-pressed="${o.show.active}"><i class="pdot" aria-hidden="true"></i>${loadingFires() ? '' : n.active + ' '}active fire${n.active === 1 ? '' : 's'}</button><button type="button" class="chip ctrl" data-show="controlled" aria-pressed="${o.show.controlled}"><i class="pdot" aria-hidden="true"></i>${loadingFires() ? '' : n.controlled + ' '}under control</button><button type="button" class="chip rx" data-show="planned" aria-pressed="${o.show.planned}"><i class="pdot" aria-hidden="true"></i>${loadingFires() ? '' : n.planned + ' '}planned burn${n.planned === 1 ? '' : 's'}</button></div><div class="legend-inline">${legend}</div></div>`}
      ${opts.tabs ? `<div class="tabs2" role="group" aria-label="Map view"><button type="button" data-tab="now" aria-pressed="${o.overlay !== 'danger'}">Fires now</button><button type="button" data-tab="forecast" aria-pressed="${o.overlay === 'danger'}">Fire danger forecast</button></div>` : ''}
      ${dayBtns}
    </div>`;
  }
  // Status column: the agency's own words, coloured by the shared out of control / being controlled / under control scale.
  function containCell(f) {
    if (cat(f) === 'planned') return `<span class="stat st-planned">Planned burn${f.statusLabel ? ' · ' + esc(agencyStatus(f)) : ''}</span>`;
    return `<span class="stat ${stCls(f)}">${esc(agencyStatus(f))}</span>`;
  }
  const SORT_FIRST = { name: 'asc', state: 'asc', cont: 'desc', size: 'desc' }; // first click on a column
  const SORT_SAYS = { name: ['A to Z', 'Z to A'], state: ['A to Z', 'Z to A'], cont: ['least severe first', 'most severe first'], size: ['smallest first', 'largest first'] };
  function sortBtn(key, label, cls) {
    const t = S.table, on = t.sort === key, dir = on ? t.dir : null;
    const now = on ? `, sorted ${SORT_SAYS[key][dir === 'asc' ? 0 : 1]}` : '';
    // The sort state is in the button's label: aria-sort is only valid on table column headers, and this list isn't a table.
    return `<span class="${cls || ''}"><button type="button" class="sortb${on ? ' on' : ''}" data-sort="${key}" aria-label="Sort by ${label}${now}">${label}${on ? (dir === 'asc' ? ICON.up : ICON.down) : ''}</button></span>`;
  }
  function rankTable(st) {
    const t = S.table, rows = tableRows(st), pages = Math.max(1, Math.ceil(rows.length / PAGE));
    if (t.page > pages) t.page = pages;
    const slice = rows.slice((t.page - 1) * PAGE, t.page * PAGE);
    const loading = AUF.adapters.some(a => !S.byAdapter[a.id] && (!S.adStatus[a.id] || S.adStatus[a.id].state === 'loading'));
    const cols = 'cols' + (st ? ' nostate' : '');
    const kind = [['fires', 'Bushfires'], ['planned', 'Planned burns'], ['all', 'Bushfires and planned burns']].map(([v, l]) => `<option value="${v}"${t.kind === v ? ' selected' : ''}>${l}</option>`).join('');
    const within = [[0, 'Updated any time'], [1, 'Updated in the last day'], [3, 'Updated in the last 3 days'], [7, 'Updated in the last 7 days']].map(([d, l]) => `<option value="${d}"${t.within === d ? ' selected' : ''}>${l}</option>`).join('');
    const body = slice.map((f, i) => {
      const place = f.lga || f.location;
      return `<a class="rrow ${cols}" href="${fireHref(f.uid)}">
        <span class="nmcell"><span class="nm">${esc(prettyName(f.name))}</span><span class="sub">${f.alert ? `<span class="alv">${awsSvg(f.alert, 15)}${esc(ALERT_TXT[f.alert])}</span>` : ''}${place ? `<span>${esc(place)}</span>` : ''}${isStale(f) ? '<span class="stale">No update for 3+ days</span>' : ''}</span>
          <span class="mobmeta">${containCell(f)}${st ? '' : ` <span class="stag">${f.state}</span>`}</span></span>
        ${st ? '' : `<span class="c-state">${f.state}</span>`}<span class="c-cont">${containCell(f)}</span>
        <span class="sz">${hasSize(f) ? esc(fmtHa(f.sizeHa)) + ' ha' : '<span class="unk">Not reported</span>'}</span></a>`;
    }).join('');
    const pager = pages > 1 ? `<div class="pager"><button type="button" data-page="${t.page - 1}"${t.page === 1 ? ' disabled' : ''}>Previous</button>${Array.from({ length: pages }, (_, i) => i + 1).filter(p => pages <= 7 || Math.abs(p - t.page) <= 2 || p === 1 || p === pages).map(p => `<button type="button" data-page="${p}"${p === t.page ? ' aria-current="page"' : ''}>${p}</button>`).join('')}<button type="button" data-page="${t.page + 1}"${t.page === pages ? ' disabled' : ''}>Next</button></div>` : '';
    return `<div class="rank">
        <div class="rtools">
          <div class="rsearch">${ICON.search}<label class="vh" for="rq">Search fires</label><input type="search" id="rq" placeholder="Search fires, towns or councils" value="${esc(t.q)}" autocomplete="off"></div>
          <label class="vh" for="rkind">Fire type</label><select id="rkind">${kind}</select>
          <label class="vh" for="rwithin">Last updated</label><select id="rwithin">${within}</select>
          <label class="chk"><input type="checkbox" id="rctl"${t.controlled ? ' checked' : ''}> Include fires under control</label>
        </div>
        <div class="rhead ${cols}">${sortBtn('name', 'Fire')}${st ? '' : sortBtn('state', 'State', 'h-state')}${sortBtn('cont', 'Status', 'h-cont')}${sortBtn('size', 'Size', 'r')}</div>
        <div>${body || `<div class="empty">${loading ? 'Loading fires from state agencies…' : 'No fires match these filters.'}</div>`}</div>${pager}</div>`;
  }
  function warnList(st, all) {
    const ws = allWarnings(st); if (!ws.length) return '';
    const shown = S.warnAll || all ? ws : ws.slice(0, 6);
    return `<section class="section" id="warnings"><h2 class="big-h">Current warnings <span class="hcount">${ws.length}</span></h2><p class="big-sub">Australian Warning System alerts issued by fire agencies${st ? ' in ' + STATE_NAME[st] : ''}, highest level first.${all ? '' : ' <a href="/warnings/">What the levels mean</a>'}</p>
      <div class="warnlist">${shown.map(w => `<a class="wrow ${w.alert}" href="${w.href}">${awsSvg(w.alert, 26)}<span><span class="t">${esc(calm(w.title))}</span><span class="s">${w.state} · ${esc(ALERT_TXT[w.alert])}${w.sub ? ' · ' + esc(clip(calm(w.sub), 140)) : ''}</span></span><span class="when">${esc(rel(w.updated))}</span></a>`).join('')}</div>
      ${ws.length > shown.length ? `<p class="showall"><button type="button" class="linkbtn" id="warnall">Show all ${ws.length} warnings</button></p>` : ''}</section>`;
  }
  // /warnings/: every current warning, then the served page's explainer of the levels (kept).
  const WARN_META = { path: '/warnings/', title: 'Bushfire warnings and alerts in Australia today - Bushfire Map',
    description: 'Current bushfire warnings across Australia: Emergency Warning, Watch and Act and Advice from every state fire agency, and what each level means. Unofficial.' };
  function warningsView() {
    const loading = AUF.adapters.some(a => !S.byAdapter[a.id] && (!S.adStatus[a.id] || S.adStatus[a.id].state === 'loading'));
    const list = warnList(null, true);
    return `      <header class="statehead"><h1>Bushfire warnings</h1><p class="lede">Every bushfire warning current across Australia, from each state and territory fire agency, and what each warning level means.</p></header>
      ${list || `<section class="section" id="warnings"><h2 class="big-h">Current warnings</h2><p class="big-sub">${loading ? 'Loading warnings from state agencies…' : 'No bushfire warnings are current in the state agency feeds this map reads.'}</p></section>`}
      ${kept('/warnings/')}`;
  }
  function tfbLine(only) {
    const t = S.tfb;
    if (!t) return '<div class="tfbline"><strong>Total fire bans today:</strong> loading…</div>';
    if (only) { const v = t[only]; if (!v || v.today == null) return ''; const what = only === 'QLD' ? 'Local fire bans' : 'Total fire ban';
      return `<div class="tfbline"><strong>${what} today:</strong> ${v.today ? `<span class="ban">Yes${v.districts && v.districts.length ? ' – ' + esc(v.districts.join(', ')) : ''}</span>` : 'None declared'}</div>`; }
    const on = [], local = [], unk = [];
    // WA bans are declared per council; QLD councils declare local fire bans, which are not Total Fire Bans.
    const where = (v, s) => v.districts && v.districts.length ? ` (${v.districts.length === 1 ? esc(v.districts[0]) : v.districts.length + (s === 'WA' || s === 'QLD' ? ' councils' : ' districts')})` : '';
    STATES.forEach(s => { const v = t[s]; if (!v || v.today == null) unk.push(s); else if (v.today) (s === 'QLD' ? local : on).push(`<a href="${stateHref(s)}">${s}</a>${where(v, s)}`); });
    return `<div class="tfbline"><strong>Total fire bans today:</strong> ${on.length ? `<span class="ban">${on.join(', ')}</span>` : 'None declared'}${local.length ? ` · <span class="ban">${local.join(', ')}: local fire ban${t.QLD.districts.length === 1 ? '' : 's'}</span>` : ''}${unk.length ? ` <span style="color:var(--ink-3)">· ${unk.join(', ')}: not published here</span>` : ''}</div>`;
  }
  const banNoun = (s) => s === 'QLD' ? 'Local fire ban' : 'Total fire ban';

  // ---------- views ----------
  function homeView() {
    const lv = (l) => allWarnings().filter(w => w.alert === l).length;
    const busy = loadingFires(), hs = hot24(S.hotspots), hs72 = S.hotspots ? S.hotspots.features.length : null;
    const cnt = (v) => busy || v == null ? '…' : v.toLocaleString('en-AU');
    const rows = STATES.map(s => {
      const a = S.fires.filter(f => f.state === s && cat(f) === 'active'), w = allWarnings(s);
      const big = a.filter(hasSize).sort((x, y) => y.sizeHa - x.sizeHa)[0];
      const tfb = S.tfb && S.tfb[s] && S.tfb[s].today;
      const ad = AUF.adapters.find(x => x.state === s), st = ad && S.adStatus[ad.id];
      const down = st && st.state === 'err';
      return `<tr><td><a href="${stateHref(s)}">${STATE_NAME[s]}</a>${tfb ? `<span class="ban mob">${banNoun(s)}</span>` : ''}</td>${s === 'NT'
        ? '<td class="n muted">–</td><td class="n muted">–</td><td class="muted">No public incident feed; satellite data only</td>'
        : down ? '<td class="n muted">–</td><td class="n muted">–</td><td class="ban">Agency feed unavailable</td>'
        : `<td class="n">${cnt(a.length)}</td><td class="n">${cnt(w.length)}</td><td>${big ? `${esc(prettyName(big.name))} <span class="muted">${esc(fmtHa(big.sizeHa))} ha</span>` : '<span class="muted">–</span>'}</td>`}<td>${tfb ? `<span class="ban">${banNoun(s)}</span>` : ''}</td></tr>`;
    }).join('');
    const sum = `<p class="alertsum"><span>${awsSvg('emergency', 16)}<b>${cnt(lv('emergency'))}</b> Emergency Warning${lv('emergency') === 1 ? '' : 's'}</span><span>${awsSvg('watch_act', 16)}<b>${cnt(lv('watch_act'))}</b> Watch and Act</span><span>${awsSvg('advice', 16)}<b>${cnt(lv('advice'))}</b> Advice</span><span>Satellite hotspots: <b>${hs == null ? '…' : hs.toLocaleString('en-AU')}</b> in the last 24 h${hs72 ? `, ${hs72.toLocaleString('en-AU')} in 3 days` : ''}</span></p>`;
    // Skin test: the Public Notice look leads with the warning counts, above the map.
    return `<div class="home-top"><h1>Australia bushfire map</h1><span>Active fires, warnings and satellite hotspots</span></div>
      ${PN ? sum : ''}${mapCard({})}${PN ? '' : sum}
      ${tfbLine()}
      <section class="section" id="top-fires"><h2 class="big-h">Top active fires</h2><p class="big-sub">The largest fires burning in Australia, ranked by known size.</p>${rankTable(null)}</section>
      ${warnList(null)}
      <section class="section" id="states"><h2 class="big-h">By state</h2><p class="big-sub">State pages show incidents reported by each state or territory fire agency, with fire danger ratings by district.</p><div class="tablewrap"><table class="statetable"><thead><tr><th>State or territory</th><th class="n">Active fires</th><th class="n">Warnings</th><th>Largest fire</th><th>Fire ban today</th></tr></thead><tbody>${rows}</tbody></table></div></section>
      ${kept('/')}`;
  }

  function stateView(st) {
    const ad = AUF.adapters.find(a => a.state === st), as = ad && S.adStatus[ad.id];
    // NT has no incident feed: its page is dated by the hotspot feed instead.
    const latest = st === 'NT' ? (S.hotspotsAt ? new Date(S.hotspotsAt) : null) : as && as.at ? new Date(as.at) : null;
    const stamp = (d) => fmtTime(d.toISOString(), st);
    const updatedLine = latest ? (st === 'NT' ? 'Hotspots updated ' : 'Updated ') + esc(stamp(latest)) + (ad && as && as.state !== 'err' ? ' from ' + esc(ad.label) : '') : (st === 'NT' ? (S.hotspotErr ? '' : 'Loading…') : as && as.state === 'err' ? '' : 'Loading…');
    // Licence conditions (EMV, TFS): the last time an update was received from the feed, shown next to the data, plus
    // each agency's attribution and any disclaimer it requires.
    const credit = ad ? `<p class="attrib">${esc(ad.attribution)}${ad.licenceUrl ? ` · <a href="${esc(ad.licenceUrl)}" target="_blank" rel="noopener">Licence notice</a>` : ''}</p>${ad.disclaimer ? `<p class="attrib">${ad.disclaimerLink ? esc(ad.disclaimer).replace(esc(ad.disclaimerLink.text), `<a href="${esc(ad.disclaimerLink.url)}" target="_blank" rel="noopener">${esc(ad.disclaimerLink.text)}</a>`) : esc(ad.disclaimer)}</p>` : ''}` : '';
    const lede = st === 'NT'
      ? `Track fires in the Northern Territory with satellite hotspots from Geoscience Australia and NAFI burnt-area mapping. NT Fire and Rescue doesn't publish a reusable incident feed, so official NT incidents and warnings are linked below.`
      : STATE_LEDE[st] || `Track active ${STATE_NAME[st]} bushfires on a live ${st} fire map. See fires in ${STATE_NAME[st]} today – location, size and status – with official warnings from ${ad ? esc(ad.label) : 'the state fire agency'}, fire danger ratings by district and satellite hotspots.`;
    const agencyCard = ad && as && as.state === 'err' ? `<p class="agency" style="color:var(--em-ink)"><span class="dotok err"></span>${esc(ad.label)} feed unavailable. Check <a href="${esc(ad.homepage)}" target="_blank" rel="noopener">${esc(ad.label)}${ICON.ext}</a>.</p>` : '';
    return `<a class="back" href="/#/states">All states</a>
      <header class="statehead"><h1>${STATE_NAME[st]} fire map</h1><p class="lede">${lede}</p><p class="updated-line">${updatedLine}</p>${agencyCard}<a class="nearbtn" href="/fires-near-me/" data-near-gps>Show fires near me</a></header>
      ${mapCard({ st, tabs: true })}
      ${tfbLine(st)}
      ${warnList(st)}
      ${st === 'NT' ? '' : `<section class="section" id="top-fires"><h2 class="big-h">Top active fires</h2><p class="big-sub">The largest fires burning in ${STATE_NAME[st]}, ranked by known size.</p>${rankTable(st)}</section>`}
      <section class="section" id="danger"><h2 class="big-h">Fire danger by district</h2><p class="big-sub">Australian Fire Danger Rating System forecasts for ${STATE_NAME[st]}'s fire weather districts.</p><div class="panel"><div class="tablewrap" id="fdrtable"><div class="loading">Loading fire danger ratings</div></div></div></section>
      <section class="section">${st === 'NT' ? `<p class="agency">Official NT incidents: <a href="https://www.pfes.nt.gov.au/incidentmap" target="_blank" rel="noopener">PFES Fire Incident Map${ICON.ext}</a> · <a href="https://www.securent.nt.gov.au/" target="_blank" rel="noopener">SecureNT${ICON.ext}</a> · Burnt areas: <a href="https://firenorth.org.au/nafi3/" target="_blank" rel="noopener">NAFI${ICON.ext}</a></p>` : ad ? `<p class="agency">Data from <strong>${esc(ad.label)}</strong>${as && as.count != null ? ` · ${as.count} incidents` : ''} · <a href="${esc(ad.homepage)}" target="_blank" rel="noopener">Official ${esc(st)} incidents${ICON.ext}</a></p>` : ''}${credit}</section>
      ${kept(stateHref(st)) || '<a class="viewall" href="/#/states">View all states</a>'}`;
  }

  // A uid that isn't listed: wait only for the feed that owns it (the uid prefix is the adapter id), and say so when
  // that feed is down rather than claiming the incident closed.
  function missingView(uid, what) {
    const ad = AUF.adapters.find(a => a.id === String(uid).split(':')[0]), as = ad && S.adStatus[ad.id], have = ad && S.byAdapter[ad.id];
    const stateLink = ad ? `<a class="viewall" href="${stateHref(ad.state)}">${STATE_NAME[ad.state]} fires</a>` : '';
    let body;
    // A retry keeps the last error until it succeeds, so a feed that is down doesn't flash back to "Loading" every 90 s.
    if (ad && !have && (!as || (as.state === 'loading' && !as.error))) body = `<div class="loading">Loading ${what}</div>`;
    else if (ad && !have && as.error) body = `<h1 class="big-h" style="font-size:30px">${esc(ad.label)} feed unavailable</h1><p class="big-sub">This ${what} can't be shown while the agency's feed is unreachable. The page will update when the feed is back. Meanwhile, check <a href="${esc(ad.homepage)}" target="_blank" rel="noopener">${esc(ad.label)}${ICON.ext}</a>.</p>${stateLink}`;
    else body = what === 'fire' ? `<h1 class="big-h" style="font-size:30px">Fire not found</h1><p class="big-sub">This incident is no longer in the agency's feed. It may have been closed or merged.</p>${stateLink}` : `<h1 class="big-h" style="font-size:30px">Warning no longer current</h1>${stateLink}`;
    if (!(ad && !have && (!as || (as.state === 'loading' && !as.error)))) trackMissing(uid, what, ad && !have ? 'feed_down' : ad ? 'not_found' : 'unknown_source');
    return `<div style="padding:40px 0">${body}</div>`;
  }
  function fireView(f, uid) {
    if (!f) return missingView(uid, 'fire');
    const ad = adapterFor(f), c = cat(f);
    const extra = f.extra ? Object.entries(f.extra).filter(([, v]) => v != null && v !== '') : [];
    const take = (re) => { const i = extra.findIndex(([k]) => re.test(k)); return i >= 0 ? extra.splice(i, 1)[0][1] : null; };
    const cause = take(/^cause$/i), region = take(/region|district/i), behaviour = take(/behaviou?r/i), basis = take(/^size basis$/i);
    // Fields that repeat another row: the agency's incident number (shown as Incident ID) and its own perimeter note.
    for (let i = extra.length - 1; i >= 0; i--) { const [k, v] = extra[i]; if (String(v) === String(f.sourceId) || ((f.extentSource || f.geometry) && /fire shape|perimeter/i.test(k))) extra.splice(i, 1); }
    const causeUnk = cause && /^(unknown|undetermined|not known|under investigation|tbc|tba)$/i.test(String(cause).trim());
    const unlit = c === 'planned' && /no prior ignitions|not (yet )?(started|commenced|lit)/i.test(f.statusLabel || '');
    const sizeK = c === 'planned' && (unlit || f.status === 'unknown') ? 'Planned area' : c === 'planned' || basis ? 'Burn area' : 'Area burnt';
    const sizeNote = [unlit ? 'Not yet lit' : '', basis || ''].filter(Boolean).join(' · ');
    const lbl = f.resourcesLabel || '', rm = /^(\d+)\s*/.exec(lbl), rest = rm && +rm[1] === f.resources ? lbl.slice(rm[0].length) : lbl;
    const resources = f.resources != null ? `${esc(f.resources)} ${esc(rest || 'resources')}` : f.resourcesLabel ? esc(f.resourcesLabel) : null;
    const linkedW = S.warnings.filter(w => w.alert && w.fireUid === f.uid).sort((a, b) => ALERT_RANK[b.alert] - ALERT_RANK[a.alert]);
    const causeTxt = causeUnk ? 'Under investigation' : cause ? cause.charAt(0).toUpperCase() + cause.slice(1) : null;
    const row = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : '';
    return `<a class="back" href="${stateHref(f.state)}">${STATE_NAME[f.state]} fires</a>
      <div class="firehead">
        <h1>${esc(prettyName(f.name))}</h1>
        ${f.alert ? `<div class="badges"><span class="badge aws ${f.alert}">${awsSvg(f.alert, 16)}${esc(f.alertLabel || ALERT_TXT[f.alert])}</span></div>` : ''}
        <p class="updated-line">${f.updated ? 'Updated ' + esc(fmtTime(f.updated, f.state)) + ' by ' + esc(ad.label || f.source) : 'Update time not published'}</p>
        <dl class="keyfacts">
          <div><dt>Status</dt><dd class="stat ${stCls(f)}">${esc(c === 'planned' ? 'Planned burn' : agencyStatus(f))}${c === 'planned' && f.statusLabel ? `<small>${esc(agencyStatus(f))}</small>` : ''}</dd></div>
          <div><dt>${sizeK}</dt><dd>${hasSize(f) ? esc(fmtHa(f.sizeHa)) + ' ha' : 'Not reported'}${sizeNote ? `<small>${esc(sizeNote)}</small>` : ''}</dd></div>
          <div><dt>Council area</dt><dd id="f-lga">${esc(f.lga || '–')}</dd></div>
          <div><dt>Nearest town</dt><dd id="d-town"><span style="color:var(--ink-3);font-weight:400">Looking up…</span></dd></div>
        </dl>
      </div>
      ${f.headline || f.body ? `<div class="warncard ${f.alert || ''}">${PN && f.alert && f.headline ? `<div class="badges"><span class="badge aws ${f.alert}">${awsSvg(f.alert, 16)}${esc(f.alertLabel || ALERT_TXT[f.alert])}</span></div>` /* skin test: the level leads the warning band */ : ''}${f.headline ? `<h3>${esc(calm(f.headline))}</h3>` : ''}${f.body ? `<div class="wtxt">${esc(f.body)}</div>` : ''}<div class="wsrc">From ${esc(ad.label || f.source)}${f.updated ? ', ' + esc(fmtTime(f.updated, f.state)) : ''}</div></div>` : ''}
      ${linkedW.map(w => `<div class="warncard ${w.alert}"><div class="badges"><span class="badge aws ${w.alert}">${awsSvg(w.alert, 16)}${esc(w.alertLabel || ALERT_TXT[w.alert])}</span></div>${w.title ? `<h3>${esc(calm(w.title))}</h3>` : ''}${w.body ? `<div class="wtxt">${esc(w.body)}</div>` : ''}<div class="wsrc">Also issued for this fire by ${esc(ad.label || f.source)}${w.updated ? ', ' + esc(fmtTime(w.updated, w.state)) : ''} · <a href="${warnHref(w)}">Warning area map</a></div></div>`).join('')}
      <div class="firemap">${mapCard({ st: null, short: true, noChips: true })}</div>
      <div class="actions">${f.url ? `<a class="primary" href="${esc(f.url)}" target="_blank" rel="noopener">Official incident page${ICON.ext}</a>` : ''}${ad.homepage ? `<a href="${esc(ad.homepage)}" target="_blank" rel="noopener">${esc(ad.label || 'Agency')}${ICON.ext}</a>` : ''}</div>
      <h2 class="sub-h">Weather and fire danger</h2>
      <div class="envgrid">
        <div class="panel" id="p-now"><h4>Now</h4><div class="loading">Loading weather</div></div>
        <div class="panel" id="p-wx"><h4>Forecast</h4><div class="loading">Loading forecast</div></div>
        <div class="panel" id="p-fdr"><h4>Fire danger rating</h4><div class="loading">Loading ratings</div></div>
        <div class="panel" id="p-veg"><h4>Vegetation</h4><div class="loading">Looking up vegetation</div></div>
      </div>
      <h2 class="sub-h">Satellite hotspots within 10 km</h2>
      <div class="panel" id="p-hot"><div class="loading">Checking satellite data</div></div>
      <h2 class="sub-h">Details</h2>
      <dl class="kvx">
        ${row('Overview', esc(overview(f)))}
        ${row('Warning', f.alert ? `<span class="lvl-${f.alert}">${awsSvg(f.alert, 14)}${esc(ALERT_TXT[f.alert])}</span>` : 'None')}
        ${row('Lead agency', esc(f.agency || f.source || ad.label || '–'))}
        ${row('Resources', resources || 'Not reported')}
        ${row('Region', region ? esc(region) : null)}
        ${row('Cause', causeTxt ? esc(causeTxt) : c === 'planned' ? null : 'Not reported')}
        ${row('Behaviour', behaviour ? esc(behaviour) : null)}
        ${row('Location', f.location ? esc(calm(f.location)) : null)}
        ${row('Type', esc(c === 'planned' ? 'Planned burn' : (f.typeLabel || KIND_TXT[f.kind] || 'fire').replace(/^./, m => m.toUpperCase())))}
        ${row('Reported', f.started ? esc(fmtTime(f.started, f.state)) : null)}
        ${extra.map(([k, v]) => row(esc(k), esc(/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v) ? fmtTime(v, f.state) : calm(v)))).join('')}
        ${row('Perimeter mapped', f.extentSource || f.geometry ? esc(String(f.extentSource || f.source).replace(/\s*\(SLIP [^)]*\)/, '')) + (f.extentCaptured ? ', ' + esc(fmtTime(f.extentCaptured, f.state)) : '') : null)}
        ${row('Protected area', '<span id="d-park">…</span>')}
        ${row('Incident ID', esc(f.sourceId || f.uid))}
        ${row('Coordinates', `${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}`)}
      </dl>
      <a class="viewall" href="${stateHref(f.state)}">All ${STATE_NAME[f.state]} fires</a>`;
  }
  function overview(f) {
    const nm = prettyName(f.name), started = fmtDay(f.started, f.state), size = hasSize(f) ? fmtHa(f.sizeHa) + ' ha' : null;
    if (f.kind === 'planned') return `${nm} is a planned burn${f.agency ? ' managed by ' + f.agency : ''}${size ? ', covering about ' + size : ''}. Status: ${statusLabel(f).toLowerCase()}.`;
    const st = f.statusLabel ? `listed by ${f.source || 'the agency'} as "${agencyStatus(f)}"` : ({ out_of_control: 'out of control', being_controlled: 'being controlled', under_control: 'under control' }[f.status] || 'listed with no status');
    return `${nm} ${started ? 'was reported on ' + started + ' and ' : ''}is ${st}${size ? ' at ' + size : ''}${f.alert ? `, with ${f.alert === 'advice' ? 'an' : 'a'} ${ALERT_TXT[f.alert]} in place` : ''}.`;
  }
  function warningView(w, uid) {
    if (!w) return missingView(uid, 'warning');
    const ad = adapterFor(w), lf = linkedFire(w);
    return `<a class="back" href="${stateHref(w.state)}">${STATE_NAME[w.state]} fires</a>
      <div class="firehead"><div><h1>${esc(calm(w.title || ALERT_TXT[w.alert]))}</h1><div class="badges"><span class="badge aws ${w.alert}">${awsSvg(w.alert, 16)}${esc(w.alertLabel || ALERT_TXT[w.alert])}</span></div><p class="updated-line">${w.updated ? 'Issued ' + esc(fmtTime(w.updated, w.state)) : ''}</p></div></div>
      ${w.body ? `<div class="warncard ${w.alert}"><div class="wtxt">${esc(w.body)}</div><div class="wsrc">From ${esc(ad.label || '')}</div></div>` : ''}
      ${w.geometry ? `<div class="firemap">${mapCard({ short: true, noChips: true })}</div>` : ''}
      <p class="note">${lf ? `This warning is issued for <a href="${fireHref(lf.uid)}">${esc(prettyName(lf.name))}</a>, alongside that fire's ${esc(ALERT_TXT[lf.alert] || 'main warning')}.` : `This warning may cover smoke, several fires, or a fire not yet on the map.`}</p>
      <div class="actions">${w.url ? `<a class="primary" href="${esc(w.url)}" target="_blank" rel="noopener">Official warning${ICON.ext}</a>` : ''}${ad.homepage ? `<a href="${esc(ad.homepage)}" target="_blank" rel="noopener">${esc(ad.label)}${ICON.ext}</a>` : ''}</div>`;
  }

  // ---------- fires near me ----------
  // The visitor's position (from the browser or a chosen town) stays in memory: it never goes into the URL, storage or
  // analytics. Distances are to each incident's reported point, not the fire edge.
  const NEAR_KM = 50;
  const UCL_STATE = { 1: 'NSW', 2: 'VIC', 3: 'QLD', 4: 'SA', 5: 'WA', 6: 'TAS', 7: 'NT', 8: 'ACT' }; // first digit of an ABS UCL code
  const ABS_UCL = 'https://geo.abs.gov.au/arcgis/rest/services/Hosted/ASGS_2021_UCL_Pop/FeatureServer/0';
  Object.assign(S, { near: null, nearQ: '', nearHits: null, nearMsg: '', nearBusy: false });
  const COMPASS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  function bearingTo(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180, y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
    const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
    return COMPASS16[Math.round(((Math.atan2(y, x) / r + 360) % 360) / 22.5) % 16];
  }
  const kmTxt = (km) => km < 1 ? 'under 1 km' : (km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString('en-AU')) + ' km';
  function nearRows() {
    const n = S.near; if (!n) return [];
    return S.fires.filter(f => cat(f) !== 'planned' && isFinite(f.lat) && isFinite(f.lon))
      .map(f => ({ f, km: U.haversineKm(n.lat, n.lon, f.lat, f.lon), dir: bearingTo(n.lat, n.lon, f.lat, f.lon) }))
      .sort((a, b) => a.km - b.km);
  }
  function setNear(pt, method) {
    S.near = pt; S.nearHits = null; S.nearMsg = ''; S.fitPending = true;
    track('near_location_set', { method, state: pt.state || null }); // no coordinates or place names
    renderView(false);
  }
  function nearGps() {
    if (!navigator.geolocation) { S.nearMsg = "This browser can't share its location. Search for a town instead."; renderView(false); return; }
    S.nearBusy = true; S.nearMsg = 'Finding your location…'; renderView(false);
    navigator.geolocation.getCurrentPosition(
      (p) => { S.nearBusy = false; setNear({ lat: p.coords.latitude, lon: p.coords.longitude, label: 'your location', state: null }, 'device'); },
      (e) => { S.nearBusy = false; S.nearMsg = e && e.code === 1 ? 'Location permission was declined. Search for a town instead.' : "Your location couldn't be found. Search for a town instead."; track('near_location_failed', { method: 'device', reason: e && e.code === 1 ? 'denied' : 'unavailable' }); renderView(false); },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
  }
  async function nearSearch(q) {
    q = q.trim().replace(/[^A-Za-z0-9 '\-.()]/g, '').slice(0, 40);
    if (q.length < 2) { S.nearMsg = 'Type at least two letters of a town name.'; renderView(false); return; }
    S.nearBusy = true; S.nearMsg = 'Searching…'; renderView(false);
    try {
      const j = await U.arcgisQuery(ABS_UCL, { where: `UPPER(ucl_name_2021) LIKE '${q.toUpperCase().replace(/'/g, "''")}%' AND ucl_name_2021 NOT LIKE 'Remainder%'`,
        outFields: 'ucl_code_2021,ucl_name_2021,persons_ur_2021', returnGeometry: 'false', returnCentroid: 'true', orderByFields: 'persons_ur_2021 DESC', resultRecordCount: '8', f: 'json' });
      const hits = ((j && j.features) || []).filter(x => x.centroid && x.attributes).map(x => ({ lat: x.centroid.y, lon: x.centroid.x, label: String(x.attributes.ucl_name_2021).replace(/ \(.*Part\)$/, ''), state: UCL_STATE[String(x.attributes.ucl_code_2021).charAt(0)] || null }));
      S.nearBusy = false;
      track('near_search', { results: hits.length });
      if (hits.length === 1) { setNear(hits[0], 'search'); return; }
      S.nearHits = hits; S.nearMsg = hits.length ? 'Choose a place:' : 'No town found with that name. Try the start of the name, e.g. "Bend" for Bendigo.';
    } catch (e) { S.nearBusy = false; S.nearMsg = 'Town search is unavailable right now. Use your location, or choose a state below.'; }
    renderView(false);
  }
  function nearView() {
    const n = S.near, rows = nearRows(), within = rows.filter(x => x.km <= NEAR_KM), first = rows[0];
    const loading = AUF.adapters.some(a => !S.byAdapter[a.id] && (!S.adStatus[a.id] || S.adStatus[a.id].state === 'loading'));
    const failed = AUF.adapters.filter(a => (S.adStatus[a.id] || {}).state === 'err' && !S.byAdapter[a.id]).map(a => a.state);
    const asAt = new Date().toLocaleTimeString('en-AU', Object.assign({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }, n && n.state ? { timeZone: U.TZ[n.state] } : {}));
    const place = n ? (n.label === 'your location' ? 'your location' : esc(n.label) + (n.state ? ', ' + n.state : '')) : '';
    const fireTxt = (x) => `<a href="${fireHref(x.f.uid)}">${esc(prettyName(x.f.name))}</a>, ${kmTxt(x.km)} ${x.dir} (${esc(agencyStatus(x.f))}${x.f.alert ? ', ' + esc(ALERT_TXT[x.f.alert]) : ''})`;
    let answer = '';
    if (n) {
      const hs = S.hotspots ? S.hotspots.features.filter(h => { const c = h.geometry && h.geometry.coordinates; return c && hotAge(h.properties) < 24 && U.haversineKm(n.lat, n.lon, c[1], c[0]) <= NEAR_KM; }).length : null;
      answer = `<div class="nearanswer" role="status">
        <p>${within.length ? `As at ${esc(asAt)}, state agencies list <strong>${within.length} ${within.length === 1 ? 'fire' : 'fires'}</strong> within ${NEAR_KM} km of ${place}. The nearest is ${fireTxt(within[0])}.`
          : first ? `As at ${esc(asAt)}, no fires are listed within ${NEAR_KM} km of ${place}. The nearest listed fire is ${fireTxt(first)}.`
          : `As at ${esc(asAt)}, no fires are listed by the state agencies.`}${loading ? ' Some state feeds are still loading.' : ''}</p>
        ${hs != null ? `<p class="attrib">${hs.toLocaleString('en-AU')} satellite ${hs === 1 ? 'hotspot' : 'hotspots'} within ${NEAR_KM} km in the last 24 hours. A hotspot is a heat signature, not a confirmed fire.</p>` : ''}
        ${failed.length ? `<p class="attrib" style="color:var(--em-ink)">Feeds unavailable right now: ${failed.join(', ')}. Fires in those states may be missing.</p>` : ''}
        ${n.state === 'NT' ? '<p class="attrib">The NT doesn\'t publish a reusable incident feed. Check the <a href="https://www.pfes.nt.gov.au/incidentmap" target="_blank" rel="noopener">PFES Fire Incident Map</a>.</p>' : ''}
        <p class="attrib">Distances are to each fire's reported location, not its edge.</p></div>`;
    }
    const list = within.length ? `<section class="section" id="near-list"><h2 class="big-h">Fires within ${NEAR_KM} km of ${place}</h2>
      <div class="warnlist">${within.map(x => `<a class="wrow" href="${fireHref(x.f.uid)}">${x.f.alert ? awsSvg(x.f.alert, 26) : `<span class="nkm">${esc(x.dir)}</span>`}<span><span class="t">${esc(prettyName(x.f.name))}</span><span class="s">${x.f.state} · ${esc(agencyStatus(x.f))}${hasSize(x.f) ? ' · ' + esc(fmtHa(x.f.sizeHa)) + ' ha' : ''}${x.f.alert ? ' · ' + esc(ALERT_TXT[x.f.alert]) : ''}</span></span><span class="when">${kmTxt(x.km)} ${esc(x.dir)}</span></a>`).join('')}</div></section>` : '';
    return `<header class="statehead"><h1>Fires near me</h1><p class="lede">Find bushfires near your location, or search for a town. The page lists fires reported by every state fire agency within ${NEAR_KM} km, nearest first.</p></header>
      <div class="nearbox">
        <div class="nearrow"><button type="button" class="nearbtn" id="near-gps"${S.nearBusy ? ' disabled' : ''}>Use my location</button>
        <form id="near-form" class="nearform" role="search"><label class="vh" for="nq">Town or locality</label><input type="search" id="nq" placeholder="or type a town, e.g. Bendigo" value="${esc(S.nearQ)}" autocomplete="off" enterkeyhint="search"><button type="submit"${S.nearBusy ? ' disabled' : ''}>Search</button></form></div>
        ${S.nearMsg ? `<p class="nearmsg" role="status">${esc(S.nearMsg)}</p>` : ''}
        ${S.nearHits && S.nearHits.length ? `<div class="nearhits">${S.nearHits.map((h, i) => `<button type="button" data-pick="${i}">${esc(h.label)}${h.state ? ' <span>' + h.state + '</span>' : ''}</button>`).join('')}</div>` : ''}
        <p class="attrib">Your location stays on your device.</p>
      </div>
      ${answer}
      ${mapCard({ short: true })}
      ${list}
      ${n ? '' : warnList(null)}
      ${kept('/fires-near-me/') || `<section class="section"><h2 class="big-h">Fire maps by state</h2><ul class="shell-links">${STATES.map(s => `<li><a href="${stateHref(s)}">${STATE_NAME[s]}</a></li>`).join('')}</ul></section>`}`;
  }

  // ---------- map drawing ----------
  function popupFor(f) {
    return `<div class="pop"><h5>${esc(prettyName(f.name))}</h5><div class="meta"><span class="stag">${f.state}</span>${f.alert ? awsSvg(f.alert, 14) + `<span class="vh">${ALERT_TXT[f.alert]}</span>` : ''}<span class="stx ${stCls(f)}">${esc(cat(f) === 'planned' ? 'Planned burn' : agencyStatus(f))}</span>${hasSize(f) ? `<span>${esc(fmtHa(f.sizeHa))} ha</span>` : ''}</div>${f.updated ? `<div class="meta" style="margin-top:3px">Updated ${esc(rel(f.updated))}</div>` : ''}<a class="go" href="${fireHref(f.uid)}">View fire</a></div>`;
  }
  const hotAge = (p) => { const t = Date.parse(p && p.t); return isNaN(t) ? (p && p.ageH) || 0 : (Date.now() - t) / 36e5; };
  const hot24 = (fc, st) => fc ? fc.features.filter(h => (!st || (h.properties || {}).state === st) && hotAge(h.properties) < 24).length : null;
  function hotColor(ageH) { return ageH < 3 ? css('--hot1') : ageH < 12 ? css('--hot2') : ageH < 24 ? css('--hot3') : '#b39a76'; }
  // Hotspot markers are built once per data load and state filter, then reused by every redraw (72 h is ~30k points).
  let hotCache = null;
  function hotLayer(st) {
    const key = st || 'ALL';
    if (hotCache && hotCache.src === S.hotspots && hotCache.key === key) return hotCache.layer;
    const g = L.layerGroup();
    S.hotspots.features.map(h => ({ h, p: h.properties || {}, age: hotAge(h.properties) }))
      .filter(x => (!st || x.p.state === st) && x.h.geometry && x.h.geometry.coordinates)
      .sort((a, b) => b.age - a.age) // oldest first, so fresh detections are drawn on top
      .forEach(({ h, p, age }) => {
        const c = h.geometry.coordinates, old = age >= 24;
        L.circleMarker([c[1], c[0]], { renderer: hotR, radius: old ? 2.2 : 2.6, weight: old ? 0.4 : 0.6, color: old ? 'rgba(60,40,10,.45)' : 'rgba(60,10,0,.55)', fillColor: hotColor(age), fillOpacity: old ? 0.65 : 0.9 }).bindPopup(() => hotPopup(p)).addTo(g);
      });
    hotCache = { src: S.hotspots, key, layer: g };
    return g;
  }
  function hotPopup(p) {
    return `<div class="pop"><h5>Satellite hotspot</h5><dl><dt>Detected</dt><dd>${esc(rel(p.t))}</dd><dt>Satellite</dt><dd>${esc([p.sat, p.product].filter(Boolean).join(' · '))}</dd><dt>Confidence</dt><dd>${p.conf != null ? esc(p.conf) + '%' : '—'}</dd><dt>Power</dt><dd>${p.frp != null && p.frp >= 0 ? esc(Math.round(p.frp)) + ' MW' : '—'}</dd></dl><div class="meta" style="margin-top:6px">A heat signature, not a confirmed fire.</div></div>`;
  }
  // A data refresh shouldn't close a popup someone is reading: defer redraws until it closes.
  let mapDirty = false, nearUid = null; // nearUid: the fire whose 10 km hotspots are in L_near
  map.on('popupclose', () => { if (mapDirty) { mapDirty = false; setTimeout(() => drawMap(true), 0); } });
  map.on('popupopen', (e) => {
    if (++popupsThisRoute > 20) return; // cap per route view
    const src = e.popup && e.popup._source, o = (src && src.options) || {};
    const kind = o.place ? 'searched_place' : o.cat === 'warning' ? 'warning' : o.cat ? 'fire' : o.renderer === hotR ? 'hotspot' : o.renderer === nearR ? 'hotspot_near' : o.pane === 'danger' ? 'danger_district' : o.pane === 'extents' ? 'perimeter' : 'other';
    track('map_popup_opened', { kind, fire_uid: kind === 'fire' ? o.uid : null, warning_uid: kind === 'warning' ? o.uid : null, overlay: S.ui.overlay });
  });
  const mapInput = (input) => () => { if (mapTouched) return; mapTouched = true; track('map_interacted', { input, overlay: S.ui.overlay }); };
  mapEl.addEventListener('wheel', mapInput('wheel'), { passive: true });
  map.on('dragstart', mapInput('drag')); // Leaflet fires dragstart only for user drags
  function drawMap(force) {
    if (!force && map._popup && map.hasLayer(map._popup)) { mapDirty = true; return; }
    mapDirty = false;
    const r = S.route, st = r.view === 'state' ? r.st : null;
    const sel = r.view === 'fire' ? S.fireByUid.get(r.uid) : null;
    const selW = r.view === 'warning' ? S.warnings.find(w => w.uid === r.uid) : null;
    L_pins.clearLayers(); L_fires.clearLayers(); L_warn.clearLayers(); L_ext.clearLayers(); L_hot.clearLayers();
    // Fit only once the target exists and the map sits in a visible slot: a cold fire/warning link renders before its
    // feed arrives, and fitting the parked 0x0 map then would leave the fire at continent scale.
    const mounted = mapEl.parentNode && mapEl.parentNode.classList.contains('mapslot');
    const ready = r.view === 'fire' ? !!sel : r.view === 'warning' ? !!(selW && selW.geometry) : true;
    const fitNow = S.fitPending && mounted && ready;
    // The base map goes on after the first fit, so its first tiles are fetched at the zoom the visitor will see, not at
    // the parked map's zoom first (that was a wasted screen of tiles ahead of the real one).
    if (baseKey || !fitNow) setBase();
    // Pins: on fire pages show every fire nearby (so context is visible) and highlight the selected one.
    const fires = sel ? S.fires.filter(f => f.uid === sel.uid || cat(f) !== 'controlled' || f.alert) : mapFires(st);
    fires.forEach(f => {
      const isSel = sel && f.uid === sel.uid, p = pinSvg(f, isSel);
      const zo = (ALERT_RANK[f.alert] || 0) * 1000 + (STATUS_RANK[f.status] || 0) * 100 + (isSel ? 9000 : 0) + Math.round(Math.log10(1 + (f.sizeHa || 0)) * 10);
      const mk = L.marker([f.lat, f.lon], { icon: L.divIcon({ className: 'pin' + (isSel ? ' sel' : ''), html: p.html, iconSize: [p.w, p.h], iconAnchor: [p.w / 2, p.h - 1], popupAnchor: [0, -p.h + 4] }), zIndexOffset: zo, title: prettyName(f.name), keyboard: false, cat: cat(f), uid: f.uid })
        .bindPopup(() => popupFor(f));
      mk.addTo(isSel ? L_pins : L_fires);
      if (S.ui.warnAreas && f.warningGeometry && f.alert) L.geoJSON(f.warningGeometry, { pane: 'warnings', interactive: false, style: { color: AWS_COL[f.alert], weight: 2, dashArray: '5 4', fillColor: AWS_COL[f.alert], fillOpacity: 0.08 } }).addTo(L_warn);
      if (S.ui.extents && f.geometry) L.geoJSON(f.geometry, { pane: 'extents', interactive: false, style: { color: isSel ? '#e2482a' : '#c8401c', weight: isSel ? 2.5 : 1.5, fillColor: '#c8401c', fillOpacity: isSel ? 0.3 : 0.2 } }).addTo(L_ext);
    });
    // Separate warnings: loose ones (no listed fire) get their own marker; linked ones are extra areas of a fire whose
    // pin already shows its top warning, so they get a marker only on their own warning page.
    S.warnings.filter(w => w.alert && (!st || w.state === st) && (!selW || w.uid === selW.uid)).forEach(w => {
      const g = w.geometry; if (!g) return;
      if (S.ui.warnAreas && g.type !== 'Point') L.geoJSON(g, { pane: 'warnings', interactive: false, style: { color: AWS_COL[w.alert], weight: 2, dashArray: '5 4', fillColor: AWS_COL[w.alert], fillOpacity: 0.08 } }).addTo(L_warn);
      if (linkedFire(w) && !selW) return;
      const pt = U.firstPoint(g); if (!pt) return;
      const wm = L.marker([pt[1], pt[0]], { icon: L.divIcon({ className: 'pin', html: awsSvg(w.alert, 22), iconSize: [22, 20], iconAnchor: [11, 13] }), zIndexOffset: 800, title: w.title || '', cat: 'warning', uid: w.uid })
        .bindPopup(`<div class="pop"><h5>${esc(w.title || ALERT_TXT[w.alert])}</h5><div class="meta"><span class="stag">${w.state}</span>${esc(ALERT_TXT[w.alert])}</div><a class="go" href="${warnHref(w)}">View warning</a></div>`);
      wm.addTo(selW ? L_pins : L_fires);
    });
    // National extents not matched to a listed fire
    if (S.ui.extents && S.extents) {
      S.extents.features.forEach(ft => {
        const p = ft.properties || {};
        if (S.extMatched.has(p.fireId) || (ft.id != null && S.extMatched.has(ft.id))) return;
        if (st && p.state && String(p.state).toUpperCase().indexOf(st) !== 0) return;
        if (/prescribed|planned|fuel reduction|hazard/i.test(p.type || '') && !S.ui.show.planned) return;
        const c = U.centroid(ft.geometry);
        if (c && fires.some(f => f.geometry && U.pointInGeom(c, f.geometry))) return;
        L.geoJSON(ft, { pane: 'extents', style: { color: '#9a6a3a', weight: 1, fillColor: '#9a6a3a', fillOpacity: 0.16 } })
          .bindPopup(() => `<div class="pop"><h5>${esc(prettyName(p.name) || 'Mapped fire perimeter')}</h5><dl><dt>Area</dt><dd>${p.areaHa != null ? esc(fmtHa(p.areaHa)) + ' ha' : '—'}</dd><dt>Type</dt><dd>${esc(p.type || '—')}</dd><dt>Agency</dt><dd>${esc(p.agency || '—')}</dd><dt>Mapped</dt><dd>${esc(rel(p.captured))}</dd></dl><div class="meta" style="margin-top:6px">Fire perimeter from Geoscience Australia's national bushfire boundaries. Shows the area burnt so far, not live flames.</div></div>`).addTo(L_ext);
      });
    }
    // Overlays
    if (S.ui.overlay === 'hotspots' && S.hotspots) L_hot.addLayer(hotLayer(st));
    drawDanger(); drawScars(); drawWx(); drawPlace();
    if (!sel || nearUid !== sel.uid) { L_near.clearLayers(); nearUid = null; } // never show another fire's hotspots
    const here = r.view === 'near' && S.near;
    if (here) {
      L.circle([here.lat, here.lon], { radius: NEAR_KM * 1000, interactive: false, color: css('--gold'), weight: 1.5, dashArray: '6 5', fill: false }).addTo(L_pins);
      L.circleMarker([here.lat, here.lon], { radius: 7, weight: 3, color: '#fff', fillColor: '#2a6fdb', fillOpacity: 1, interactive: false }).addTo(L_pins);
    }
    if (fitNow) {
      S.fitPending = false;
      requestAnimationFrame(() => {
        map.invalidateSize();
        // No zoom animation before the base map is on: the tiles would load at the starting zoom, then again.
        const a = baseKey ? {} : { animate: false };
        if (sel) { try { if (sel.geometry) map.fitBounds(L.geoJSON(sel.geometry).getBounds(), Object.assign({ maxZoom: 13, padding: [30, 30] }, a)); else map.setView([sel.lat, sel.lon], 11, a); } catch (e) { map.setView([sel.lat, sel.lon], 11, a); } }
        else if (selW && selW.geometry) { try { if (selW.geometry.type === 'Point') map.setView([selW.geometry.coordinates[1], selW.geometry.coordinates[0]], 11, a); else map.fitBounds(L.geoJSON(selW.geometry).getBounds(), Object.assign({ maxZoom: 12 }, a)); } catch (e) { /* ignore */ } }
        else if (here) map.fitBounds(L.latLng(here.lat, here.lon).toBounds(NEAR_KM * 2200), a);
        else map.fitBounds(STATE_BOUNDS[st || 'ALL'], a);
        setBase();
      });
    }
  }
  // District forecasts, shared by the map layer and the state table; a failed request is evicted so the next use retries.
  const dangerCache = {};
  function dangerFc(d) {
    let e = dangerCache[d];
    if (!e || Date.now() - e.at > 30 * 60000) {
      e = dangerCache[d] = { at: Date.now(), p: M.danger.districtsLayer(d) };
      e.p.catch(() => { if (dangerCache[d] === e) delete dangerCache[d]; });
    }
    return e.p;
  }
  async function drawDanger() {
    L_danger.clearLayers();
    if (S.ui.overlay !== 'danger' || !M.danger) return;
    const day = S.ui.dangerDay, st = S.route.view === 'state' ? S.route.st : null;
    try {
      const fc = await dangerFc(day);
      if (S.ui.overlay !== 'danger' || S.ui.dangerDay !== day) return;
      L_danger.clearLayers();
      L.geoJSON(fc, {
        pane: 'danger',
        filter: (ft) => !st || !ft.properties.state || ft.properties.state === st || (st === 'ACT' && /ACT/.test(ft.properties.state)),
        style: (ft) => { const r = ft.properties.rating, none = !r || ft.properties.noData; return { color: 'rgba(40,40,40,.45)', weight: 0.8, dashArray: none ? '3 3' : null, fillColor: none ? '#999' : (M.danger.ratingColor(r) || '#999'), fillOpacity: none ? 0.04 : r === 'No Rating' ? 0.05 : (baseKey === 'light' ? 0.5 : 0.42) }; },
        onEachFeature: (ft, lyr) => { const p = ft.properties; lyr.bindPopup(`<div class="pop"><h5>${esc(p.name)}</h5><dl><dt>Fire danger</dt><dd>${esc(p.noData || !p.rating ? 'Not yet issued' : p.rating)}</dd><dt>FBI</dt><dd>${esc(p.fbi ?? '—')}</dd><dt>Date</dt><dd>${esc(p.date || '')}</dd></dl></div>`); },
      }).addTo(L_danger);
    } catch (e) { console.warn('[danger layer]', e); degradedOnce('danger_layer', e); }
  }
  function drawScars() {
    if (scarLayer) { map.removeLayer(scarLayer); scarLayer = null; }
    if (S.ui.overlay !== 'scars' || !M.hotspots || !M.hotspots.overlays) return;
    const list = typeof M.hotspots.overlays === 'function' ? M.hotspots.overlays() : M.hotspots.overlays;
    const o = (list || []).find(x => /nafi/i.test(x.id || x.name)) || (list || [])[0];
    if (!o) return;
    scarLayer = L.tileLayer.wms(o.url, { layers: o.layers, styles: o.styles || '', format: o.format || 'image/png', transparent: true, opacity: o.opacity || 0.7, attribution: o.attribution || '', pane: 'danger' }).addTo(map);
  }
  // Rain radar and smoke are tile layers: a newer frame loads on top of the old one, which goes once the new one has
  // loaded, so the map never flashes empty. Wind is a grid of arrows that are moved, recoloured or added in place.
  let wxTiles = null, wxPrev = null, wxTilesKind = '', wxTilesUrl = '', wxSeq = 0, windSeq = 0, windCredit = false;
  // Times in the state's own zone on state and fire pages, Sydney time on the national map.
  const wxClock = (at) => { const r = S.route, st = r.st || (r.view === 'fire' && (S.fireByUid.get(r.uid) || {}).state);
    return new Date(at).toLocaleTimeString('en-AU', { timeZone: U.TZ[st] || 'Australia/Sydney', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); };
  function setWxNote(kind, text) {
    wxNote[kind] = text;
    document.querySelectorAll(`[data-wxnote="${kind}"]`).forEach(el => { el.textContent = text; });
  }
  // The key panel (bottom left of the map) follows the overlay.
  const WxKey = L.Control.extend({
    options: { position: 'bottomleft' },
    onAdd() { const el = L.DomUtil.create('div', 'wxkey leaflet-control'); L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el); return el; },
  });
  const wxKey = new WxKey();
  let wxKeyKind = '';
  function showWxKey(kind) {
    if (kind === wxKeyKind) return;
    wxKeyKind = kind;
    if (!WX_LABEL[kind]) { wxKey.remove(); return; }
    if (!wxKey.getContainer() || !wxKey.getContainer().parentNode) wxKey.addTo(map);
    const el = wxKey.getContainer();
    el.className = 'wxkey leaflet-control wxkey-' + kind;
    el.innerHTML = wxKeyHtml(kind);
  }
  function dropWxTiles() { [wxTiles, wxPrev].forEach(l => { if (l) map.removeLayer(l); }); wxTiles = wxPrev = null; wxTilesKind = wxTilesUrl = ''; }
  function showWxTiles(kind, f, opacity) {
    if (wxTiles && wxTilesUrl === f.tiles) { wxTiles.setOpacity(opacity); return; }
    if (wxPrev) map.removeLayer(wxPrev);
    const old = wxPrev = wxTiles;
    const next = wxTiles = L.tileLayer(f.tiles, { pane: 'wx', maxNativeZoom: f.maxNativeZoom, maxZoom: 18, opacity, keepBuffer: 4, attribution: M.wxmap.credit[kind], className: 'wx-' + kind }).addTo(map);
    wxTilesKind = kind; wxTilesUrl = f.tiles;
    if (old) { const drop = () => { if (wxPrev === old) { map.removeLayer(old); wxPrev = null; } }; next.once('load', drop); setTimeout(drop, 10000); }
  }
  async function drawWx() {
    const kind = S.ui.overlay, seq = ++wxSeq;
    if (wxTilesKind && wxTilesKind !== kind) dropWxTiles();
    showWxKey(kind);
    // The visible band is a black-and-white photo: screened onto a dark or satellite map only its bright smoke and
    // cloud show; on the light map it's drawn as is.
    const screen = kind === 'smoke' && baseKey !== 'light';
    map.getPane('wx').style.mixBlendMode = screen ? 'screen' : 'normal';
    drawWind();
    if ((kind !== 'radar' && kind !== 'smoke') || !M.wxmap) return;
    try {
      let f;
      if (kind === 'radar') f = await M.wxmap.radar();
      else {
        // Smoke can only be seen in daylight. Five points across the part of Australia in view (so the sea or New
        // Zealand at the edge of a wide view doesn't count): if any is lit in the newest image, show it; if it's night
        // at all five, show the last image in which most of them were lit.
        const b = map.getBounds(), cl = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
        const la = cl(b.getCenter().lat, -39, -12), w = cl(b.getWest(), 113, 153.6), e = cl(b.getEast(), 113, 153.6);
        const pts = [0, 0.25, 0.5, 0.75, 1].map(k => [la, w + (e - w) * k]);
        f = await M.wxmap.smoke(ms => pts.filter(([y, x]) => M.wxmap.sunAlt(y, x, ms) >= 5).length, 3);
      }
      if (seq !== wxSeq || S.ui.overlay !== kind) return;
      const when = wxClock(f.at) + ' (' + rel(new Date(f.at).toISOString()) + ')';
      setWxNote(kind, kind === 'radar' ? 'Radar image at ' + when : f.lastLight ? 'Night now: last daylight image, ' + when : 'Himawari-9 image at ' + when);
      showWxTiles(kind, f, kind === 'radar' ? 0.85 : screen ? 1 : 0.85);
    } catch (e) {
      if (seq !== wxSeq) return;
      console.warn('[' + kind + ' overlay]', e); degradedOnce(kind + '_overlay', e);
      setWxNote(kind, (kind === 'radar' ? 'Rain radar' : 'Satellite image') + ' unavailable right now');
    }
  }
  // Grid points on whole multiples of a step chosen so arrows sit at least 56 px apart (40 on a phone), over the view plus a quarter on
  // each side (so a pan already has arrows waiting), within Australia and its seas. The model grid is about 10 km, but
  // a zoomed-in fire map still gets a 2 km grid so the fire always has arrows around it. Nearest the centre first, so
  // the cap trims the margins.
  const WIND_STEPS = [0.02, 0.05, 0.1, 0.15, 0.2, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 8], WIND_MAX = 320;
  function windGrid() {
    const b = map.getBounds().pad(0.25), c = map.getCenter(), pxPerDeg = 256 * Math.pow(2, map.getZoom()) / 360;
    const gap = map.getSize().x < 600 ? 40 : 56, step = WIND_STEPS.find(d => d * pxPerDeg >= gap) || 8;
    const s = Math.max(b.getSouth(), -47), n = Math.min(b.getNorth(), -8), w = Math.max(b.getWest(), 110), e = Math.min(b.getEast(), 157);
    const pts = [];
    for (let i = Math.ceil(s / step); i * step <= n; i++) for (let j = Math.ceil(w / step); j * step <= e; j++) pts.push([+(i * step).toFixed(3), +(j * step).toFixed(3)]);
    const d = (p) => (p[0] - c.lat) ** 2 + (p[1] - c.lng) ** 2;
    return pts.sort((p, q) => d(p) - d(q)).slice(0, WIND_MAX);
  }
  const WIND_WORD = ['Northerly', 'North-easterly', 'Easterly', 'South-easterly', 'Southerly', 'South-westerly', 'Westerly', 'North-westerly'];
  const windWord = (dir) => WIND_WORD[Math.round((((dir % 360) + 360) % 360) / 45) % 8];
  const windTitle = (v) => windWord(v.dir) + ', ' + Math.round(v.kmh) + ' km/h';
  function windIcon(v) {
    const px = Math.round(16 + Math.min(v.kmh, 80) / 80 * 14), fill = WIND_BANDS.find(([max]) => v.kmh < max)[1];
    const turn = Math.round((v.dir + 180) % 360); // Open-Meteo gives where the wind comes from; the arrow points where it goes
    return L.divIcon({ className: 'windarrow', iconSize: [px, px], iconAnchor: [px / 2, px / 2], popupAnchor: [0, -px / 2],
      html: `<svg width="${px}" height="${px}" viewBox="0 0 24 24" style="transform:rotate(${turn}deg)" aria-hidden="true"><path d="M12 1.5 19 11.5h-4.6V22.5H9.6V11.5H5z" fill="${fill}" stroke="rgba(20,14,8,.8)" stroke-width="1.4" stroke-linejoin="round"/></svg>` });
  }
  const windPopup = (v) => {
    const from = (M.weather && M.weather.compass && M.weather.compass(v.dir)) || '';
    return `<div class="pop"><h5>${esc(windTitle(v))}</h5><dl><dt>Gusts</dt><dd>${v.gust != null ? Math.round(v.gust) + ' km/h' : '—'}</dd><dt>From</dt><dd>${esc(from)} (${Math.round(v.dir)}°)</dd><dt>Time</dt><dd>${esc(wxClock(v.at))}</dd></dl><div class="meta" style="margin-top:6px">Model estimate 10 m above the ground (Open-Meteo), not a weather station reading.</div></div>`;
  };
  const windMarks = new Map(); // grid point "lat,lon" -> { mk, v, sig }
  function placeWind(vs) {
    vs.forEach(v => {
      const k = v.lat + ',' + v.lon, sig = v.kmh + ',' + v.dir + ',' + v.at, e = windMarks.get(k);
      if (e) { if (e.sig !== sig) { Object.assign(e, { v, sig }); e.mk.options.title = windTitle(v); e.mk.setIcon(windIcon(v)); } return; }
      const rec = { v, sig };
      rec.mk = L.marker([v.lat, v.lon], { pane: 'wind', icon: windIcon(v), keyboard: false, title: windTitle(v) }).bindPopup(() => windPopup(rec.v)).addTo(L_wind);
      windMarks.set(k, rec);
    });
  }
  // Arrows not on the current grid go, except one whose popup is open.
  function pruneWind(grid) {
    const want = new Set(grid.map(p => p[0] + ',' + p[1]));
    for (const [k, e] of windMarks) if (!want.has(k) && !e.mk.isPopupOpen()) { L_wind.removeLayer(e.mk); windMarks.delete(k); }
  }
  const windNote = (vs) => setWxNote('wind', vs.length ? 'Model wind for ' + wxClock(vs[0].at) : 'No wind data for this area');
  async function drawWind() {
    const seq = ++windSeq, on = S.ui.overlay === 'wind' && !!M.wxmap;
    if (on !== windCredit) { map.attributionControl[on ? 'addAttribution' : 'removeAttribution'](M.wxmap.credit.wind); windCredit = on; }
    if (!on) { L_wind.clearLayers(); windMarks.clear(); return; }
    if (map.getSize().x === 0) return; // the map is parked off-page; mounting it redraws
    const grid = windGrid(), have = M.wxmap.windCached(grid);
    placeWind(have); // what's already known shows at once; the old grid's arrows stay until the new grid is complete
    if (have.length === grid.length) { pruneWind(grid); windNote(have); return; }
    try {
      const vs = await M.wxmap.wind(grid);
      if (seq !== windSeq || S.ui.overlay !== 'wind') return;
      placeWind(vs); pruneWind(grid); windNote(vs);
    } catch (e) {
      if (seq !== windSeq) return;
      console.warn('[wind overlay]', e); degradedOnce('wind_overlay', e);
      setWxNote('wind', /limit/i.test(e.message) ? 'Wind data limit reached; try again in a minute' : 'Wind unavailable right now');
    }
  }
  let wxMoveT = 0;
  map.on('moveend', () => { // new arrows for the new view; smoke checks whether the new view is in daylight
    const o = S.ui.overlay; if (o !== 'wind' && o !== 'smoke') return;
    clearTimeout(wxMoveT); wxMoveT = setTimeout(o === 'wind' ? drawWind : drawWx, 120);
  });

  // ---------- map search: a town, suburb, postcode or coordinates, pinned with the distance to the nearest fire ----------
  // Places come from the ABS 2021 Suburbs and Localities (every named locality in Australia, ranked by population) and
  // postcode points, both public ArcGIS layers that allow browser requests, like the ABS town search on /fires-near-me/.
  // Search text and places are never sent to analytics.
  const ABS_SAL = 'https://geo.abs.gov.au/arcgis/rest/services/Hosted/ABS_Socio_Economic_Indexes_for_Areas_SEIFA_by_2021_SAL/FeatureServer/0';
  const ABS_POA = 'https://geo.abs.gov.au/arcgis/rest/services/ASGS2021/POA/MapServer/2';
  async function findPlaces(q) {
    q = q.trim();
    const c = q.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{2,3}(?:\.\d+)?)$/);
    if (c) {
      const lat = -Math.abs(+c[1]), lon = +c[2]; // all of Australia is south of the equator, so "33.9, 151.2" means -33.9
      return { kind: 'coordinates', hits: lat >= -44.5 && lat <= -9 && lon >= 112 && lon <= 154.5 ? [{ lat, lon, label: lat.toFixed(4) + ', ' + lon.toFixed(4), sub: '' }] : [] };
    }
    if (/^\d{4}$/.test(q)) {
      const j = await U.arcgisQuery(ABS_POA, { where: `poa_code_2021='${q}'`, outFields: 'poa_code_2021', returnGeometry: 'true', f: 'json' }, { timeout: 10000 });
      const g = j && j.features && j.features[0] && j.features[0].geometry, pt = g && (g.points ? g.points[0] : g.x != null ? [g.x, g.y] : null);
      return { kind: 'postcode', hits: pt ? [{ lat: pt[1], lon: pt[0], label: 'Postcode ' + q, sub: '' }] : [] };
    }
    const s = q.split(',')[0].replace(/[^A-Za-z0-9 '\-.()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40).toUpperCase(); // "Katoomba, NSW" searches "Katoomba"
    if (s.replace(/[^A-Z]/g, '').length < 2) return { kind: 'place', hits: [] };
    const j = await U.arcgisQuery(ABS_SAL, { where: `UPPER(sal_name_2021) LIKE '${s.replace(/'/g, "''")}%'`, outFields: 'sal_code_2021,sal_name_2021,urp', returnGeometry: 'false', returnCentroid: 'true', orderByFields: 'urp DESC', resultRecordCount: '6', f: 'json' }, { timeout: 10000 });
    return { kind: 'place', hits: ((j && j.features) || []).filter(x => x.centroid && x.attributes).map(x => {
      // ABS names repeated across Australia carry their area and state: "Springfield (Central Coast - NSW)".
      const a = x.attributes, m = String(a.sal_name_2021).match(/^(.*?) \((.*)\)$/), st = UCL_STATE[String(a.sal_code_2021).charAt(0)] || null;
      const area = m ? m[2].replace(/\s*-?\s*\b(NSW|Vic\.|Qld|SA|WA|Tas\.|NT|ACT|OT)$/, '').trim() : '';
      return { lat: x.centroid.y, lon: x.centroid.x, label: m ? m[1] : String(a.sal_name_2021), sub: [area, st].filter(Boolean).join(', ') };
    }) };
  }
  // Nearest fire among the pins on the map (the category chips apply), not counting planned burns.
  function nearestFire(lat, lon) {
    let best = null;
    mapFires(null).forEach(f => {
      if (cat(f) === 'planned' || !isFinite(f.lat) || !isFinite(f.lon)) return;
      const km = U.haversineKm(lat, lon, f.lat, f.lon);
      if (!best || km < best.km) best = { f, km };
    });
    if (best) best.dir = bearingTo(lat, lon, best.f.lat, best.f.lon);
    return best;
  }
  let place = null, placeMk = null, placeLines = [];
  const placeIcon = L.divIcon({ className: 'place-pin', iconSize: [26, 36], iconAnchor: [13, 35], popupAnchor: [0, -32],
    html: '<svg width="26" height="36" viewBox="0 0 26 36" aria-hidden="true"><path d="M13 35S1.5 21.5 1.5 12.5a11.5 11.5 0 0 1 23 0C24.5 21.5 13 35 13 35z" fill="#2a6fdb" stroke="#fff" stroke-width="2"/><circle cx="13" cy="12.5" r="4.3" fill="#fff"/></svg>' });
  function placePopup() {
    const nf = nearestFire(place.lat, place.lon);
    const loading = !S.fires.length && AUF.adapters.some(a => !S.byAdapter[a.id]);
    const line = nf ? `Nearest fire on the map: <a href="${fireHref(nf.f.uid)}">${esc(prettyName(nf.f.name))}</a>, <strong>${kmTxt(nf.km)} ${nf.dir}</strong> (${esc(agencyStatus(nf.f))}${nf.f.alert ? ', ' + esc(ALERT_TXT[nf.f.alert]) : ''})`
      : loading ? 'Fire feeds are still loading. Open this pin again in a moment.' : 'No fires are shown on the map right now.';
    return `<div class="pop"><h5>${esc(place.label)}</h5>${place.sub ? `<div class="meta">${esc(place.sub)}</div>` : ''}<p class="near-line">${line}</p>${nf ? '<div class="meta" style="margin-top:4px">Measured to the fire\'s reported location, not its edge.</div>' : ''}<button type="button" class="linkbtn" data-place-clear>Remove pin</button></div>`;
  }
  // The dashed line points from the searched place to the nearest fire; redrawn with the pins as fires update.
  function drawPlace() {
    placeLines.forEach(l => L_place.removeLayer(l)); placeLines = [];
    const nf = place && nearestFire(place.lat, place.lon);
    if (!nf) return;
    const ll = [[place.lat, place.lon], [nf.f.lat, nf.f.lon]];
    placeLines = [L.polyline(ll, { color: '#fff', weight: 5, opacity: 0.6, interactive: false }), L.polyline(ll, { color: '#2a6fdb', weight: 2.5, dashArray: '6 6', interactive: false })];
    placeLines.forEach(l => l.addTo(L_place));
  }
  function clearPlace() { place = null; placeMk = null; placeLines = []; L_place.clearLayers(); }
  function showPlace(hit) {
    place = hit;
    if (placeMk) placeMk.setLatLng([hit.lat, hit.lon]);
    else placeMk = L.marker([hit.lat, hit.lon], { icon: placeIcon, zIndexOffset: 20000, keyboard: false, place: true }).bindPopup(placePopup).addTo(L_place);
    drawPlace();
    // Zoom to the place; when the nearest fire is within 25 km, frame both.
    const here = L.latLng(hit.lat, hit.lon), nf = nearestFire(hit.lat, hit.lon);
    let center = here, zoom = Math.max(11, Math.min(map.getZoom(), 13));
    if (nf && nf.km <= 25) { const b = L.latLngBounds([here, [nf.f.lat, nf.f.lon]]).pad(0.3); center = b.getCenter(); zoom = Math.min(13, map.getBoundsZoom(b)); }
    map.closePopup();
    map.once('moveend', () => { if (placeMk) placeMk.openPopup(); });
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) map.setView(center, zoom, { animate: false });
    else map.flyTo(center, zoom, { duration: 1.1 });
  }
  map.on('popupopen', (e) => { const b = e.popup.getElement() && e.popup.getElement().querySelector('[data-place-clear]'); if (b) b.onclick = () => { map.closePopup(); clearPlace(); }; });
  const PlaceSearch = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const el = L.DomUtil.create('div', 'msearch leaflet-control');
      el.innerHTML = `<form role="search" autocomplete="off"><label class="vh" for="msq">Search the map for a town, suburb or postcode</label><input type="search" id="msq" placeholder="Search a town or postcode" enterkeyhint="search" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="msq-list"><button type="submit" aria-label="Search">${ICON.search}</button></form><ul class="msq-list" id="msq-list" role="listbox" aria-label="Places" hidden></ul><p class="msq-msg" role="status" hidden></p>`;
      L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el);
      return el;
    },
  });
  (function wireSearch(el) {
    const form = el.querySelector('form'), input = el.querySelector('input'), list = el.querySelector('.msq-list'), msg = el.querySelector('.msq-msg');
    let hits = [], kind = 'place', active = -1, seq = 0, timer = 0;
    const say = (t) => { msg.textContent = t || ''; msg.hidden = !t; };
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
    function show() {
      list.innerHTML = hits.map((h, i) => `<li role="option" id="msq-${i}" data-i="${i}" aria-selected="${i === active}"><span>${esc(h.label)}</span>${h.sub ? `<span class="sub">${esc(h.sub)}</span>` : ''}</li>`).join('');
      list.hidden = !hits.length; input.setAttribute('aria-expanded', String(!!hits.length));
      if (active >= 0) input.setAttribute('aria-activedescendant', 'msq-' + active); else input.removeAttribute('aria-activedescendant');
    }
    function pick(i) {
      const h = hits[i]; if (!h) return;
      close(); say('');
      input.value = h.label + (h.sub ? ', ' + h.sub : '');
      input.blur(); // closes the phone keyboard so the map is visible
      track('map_place_searched', { kind, results: hits.length });
      showPlace(h);
    }
    async function lookup(q, go) {
      const my = ++seq;
      try {
        const r = await findPlaces(q);
        if (my !== seq) return; // a newer search has started
        hits = r.hits; kind = r.kind; active = -1;
        if (go && hits.length) { pick(0); return; }
        show();
        say(hits.length || !go ? '' : r.kind === 'coordinates' ? 'Those coordinates are outside Australia.' : r.kind === 'postcode' ? 'No postcode ' + q + ' found.' : 'No place found. Try the start of the name, e.g. "Katoo" for Katoomba.');
      } catch (e) { if (my === seq) { close(); say('Place search is unavailable right now.'); } }
    }
    input.addEventListener('input', () => {
      clearTimeout(timer); say('');
      const q = input.value.trim();
      // Suggestions for names and full postcodes; coordinates wait for Enter.
      if (q.length < 2 || (/^-?\d/.test(q) && !/^\d{4}$/.test(q))) { seq++; hits = []; close(); return; }
      timer = setTimeout(() => lookup(q, false), 250);
    });
    input.addEventListener('keydown', (e) => {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length && !list.hidden) { e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; show(); }
      else if (e.key === 'Escape') { close(); say(''); }
    });
    input.addEventListener('blur', close);
    form.addEventListener('submit', (e) => {
      e.preventDefault(); clearTimeout(timer);
      const q = input.value.trim(); if (!q) return;
      if (!list.hidden && hits.length) { pick(active >= 0 ? active : 0); return; }
      say('Searching…'); lookup(q, true);
    });
    list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box while a suggestion is clicked
    list.addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) pick(+li.dataset.i); });
  })(new PlaceSearch().addTo(map).getContainer());

  // ---------- after render: wire controls, async enrichment ----------
  function persist() { prefs.ui = { extents: S.ui.extents, warnAreas: S.ui.warnAreas, show: S.ui.show }; prefs.table = Object.assign({}, S.table, { q: '', page: 1 }); savePrefs(); }
  // Map layer menu: a button and a listbox (arrow keys, Home/End, Enter or Space to choose, Escape to close).
  function layerMenu(v) {
    const btn = $('#overlay', v), list = $('#overlay-list', v); if (!btn || !list) return;
    const opts = Array.from(list.querySelectorAll('[role="option"]'));
    const open = (focusSel) => { list.hidden = false; btn.setAttribute('aria-expanded', 'true'); if (focusSel) (opts.find(o => o.getAttribute('aria-selected') === 'true') || opts[0]).focus(); setTimeout(() => document.addEventListener('pointerdown', outside, true)); };
    const close = (refocus) => { list.hidden = true; btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside, true); if (refocus) btn.focus(); };
    const outside = (e) => { if (!btn.contains(e.target) && !list.contains(e.target)) close(false); };
    const choose = (o) => { const val = o.dataset.ov; close(true); if (val === S.ui.overlay) return; S.ui.overlay = val; track('overlay_changed', { overlay: val, view: S.route.view }); persist(); renderView(false); };
    btn.onclick = () => (list.hidden ? open(true) : close(false));
    btn.onkeydown = (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(true); } };
    opts.forEach((o, i) => {
      o.onclick = () => choose(o);
      o.onkeydown = (e) => {
        const go = (j) => { e.preventDefault(); opts[(j + opts.length) % opts.length].focus(); };
        if (e.key === 'ArrowDown') go(i + 1); else if (e.key === 'ArrowUp') go(i - 1); else if (e.key === 'Home') go(0); else if (e.key === 'End') go(opts.length - 1);
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(o); }
        else if (e.key === 'Escape') { e.preventDefault(); close(true); }
        else if (e.key === 'Tab') close(false);
      };
    });
  }
  function afterRender() {
    const v = $('#view');
    layerMenu(v);
    const se = $('#sw-ext', v); if (se) se.onchange = () => { S.ui.extents = se.checked; track('layer_toggled', { layer: 'perimeters', on: se.checked }); persist(); drawMap(true); };
    const sw = $('#sw-warn', v); if (sw) sw.onchange = () => { S.ui.warnAreas = sw.checked; track('layer_toggled', { layer: 'warning_areas', on: sw.checked }); persist(); drawMap(true); };
    v.querySelectorAll('[data-show]').forEach(b => b.onclick = () => { const k = b.dataset.show; S.ui.show[k] = !S.ui.show[k]; track('map_category_toggled', { category: k, on: S.ui.show[k] }); persist(); b.setAttribute('aria-pressed', S.ui.show[k]); drawMap(true); });
    v.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { track('state_tab_changed', { tab: b.dataset.tab, state: S.route.st || null }); S.ui.overlay = b.dataset.tab === 'forecast' ? 'danger' : 'hotspots'; persist(); renderView(false); });
    v.querySelectorAll('[data-day]').forEach(b => b.onclick = () => { S.ui.dangerDay = +b.dataset.day; track('danger_day_changed', { day: S.ui.dangerDay }); persist(); renderView(false); });
    const rq = $('#rq', v); if (rq) rq.oninput = (e) => { S.table.q = rq.value; S.table.page = 1; clearTimeout(searchTimer); const sv = S.route.view, sst = sv === 'state' ? S.route.st : null; searchTimer = setTimeout(() => { const q = S.table.q.trim(); if (q) track('fires_searched', { query: cleanQuery(q), query_length: q.length, result_count: tableRows(sst).length, kind: S.table.kind, include_controlled: S.table.controlled, within_days: S.table.within, view: sv, state: sst }); }, 1500); if (!e.isComposing && !composing) renderView(false); }; // compositionend renders
    [$('#rkind', v)].filter(Boolean).forEach(x => x.onchange = () => { S.table.kind = x.value; track('table_filtered', { filter: 'kind', value: x.value }); S.table.page = 1; persist(); renderView(false); });
    const rc = $('#rctl', v); if (rc) rc.onchange = () => { S.table.controlled = rc.checked; track('table_filtered', { filter: 'include_under_control', value: rc.checked }); S.table.page = 1; persist(); renderView(false); };
    [$('#rwithin', v)].filter(Boolean).forEach(b => b.onchange = () => { S.table.within = +b.value; track('table_filtered', { filter: 'updated_within_days', value: S.table.within }); S.table.page = 1; persist(); renderView(false); });
    v.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => { const k = b.dataset.sort, t = S.table; t.dir = t.sort === k ? (t.dir === 'asc' ? 'desc' : 'asc') : SORT_FIRST[k]; t.sort = k; t.page = 1; track('table_sorted', { sort: t.sort, dir: t.dir }); persist(); renderView(false); });
    v.querySelectorAll('[data-page]').forEach(b => b.onclick = () => { S.table.page = +b.dataset.page; renderView(false); const t = document.getElementById('top-fires'); if (t) t.scrollIntoView(); });
    const wa = $('#warnall', v); if (wa) wa.onclick = () => { S.warnAll = true; renderView(false); const r = $('#warnings .wrow:nth-child(7)'); if (r) r.focus({ preventScroll: true }); };
    if (S.route.view === 'near') {
      const g = $('#near-gps', v); if (g) g.onclick = nearGps;
      const fm = $('#near-form', v), nq = $('#nq', v);
      if (nq) nq.oninput = () => { S.nearQ = nq.value; };
      if (fm) fm.onsubmit = (e) => { e.preventDefault(); S.nearQ = nq.value; nearSearch(nq.value); };
      v.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { const h = S.nearHits && S.nearHits[+b.dataset.pick]; if (h) { S.nearQ = h.label; setNear(h, 'search'); } });
    }
    if (S.route.view === 'state') fillDangerTable(S.route.st);
    if (S.route.view === 'fire') { const f = S.fireByUid.get(S.route.uid); if (f) enrich(f); }
  }
  // Detail lookups are kept 10 min; a result that came back degraded (errors from a failed sub-lookup) only ~1 min.
  function cached(key, fn) {
    const c = S.detailCache.get(key);
    if (c && Date.now() - c.at < 10 * 60000) return c.p;
    const p = fn(), e = { at: Date.now(), p }; S.detailCache.set(key, e);
    p.then(v => { if (v && v.errors && v.errors.length && S.detailCache.get(key) === e) e.at = Date.now() - 9 * 60000; },
      () => { if (S.detailCache.get(key) === e) S.detailCache.delete(key); });
    return p;
  }
  const failedSrc = (x, re) => ((x && x.errors) || []).some(e => re.test(e));
  function fillPanel(id, html) { const el = document.getElementById(id); if (el) { el.innerHTML = (el.querySelector('h4') ? el.querySelector('h4').outerHTML : '') + html; reScroll(); } }
  function enrich(f) {
    const key = f.uid + '@' + f.lat.toFixed(3) + ',' + f.lon.toFixed(3);
    const arg = { lat: f.lat, lon: f.lon, state: f.state, lga: f.lga || null };
    const still = () => S.route.view === 'fire' && S.route.uid === f.uid;
    const fail = (id, what) => (e) => { console.warn('[' + id + ']', e); if (still()) fillPanel(id, `<div class="err">${what} unavailable right now.</div>`); };
    if (M.weather) cached('wx:' + key, () => M.weather.forFire(arg)).then(w => { if (!still()) return; fillPanel('p-now', nowHtml(w)); fillPanel('p-wx', wxHtml(w, f)); }).catch(e => { fail('p-now', 'Weather')(e); fail('p-wx', 'Forecast')(e); });
    else { fillPanel('p-now', '<div class="err">Not available.</div>'); fillPanel('p-wx', '<div class="err">Not available.</div>'); }
    if (M.danger) cached('fdr:' + key, () => M.danger.forFire(arg)).then(d => still() && fillPanel('p-fdr', fdrHtml(d, f))).catch(fail('p-fdr', 'Fire danger ratings'));
    else fillPanel('p-fdr', '<div class="err">Not available.</div>');
    if (M.context) cached('ctx:' + key, () => M.context.forFire(arg)).then(c => { if (!still()) return; fillPanel('p-veg', vegHtml(c)); ctxFill(c, f); }).catch(e => { fail('p-veg', 'Vegetation')(e); const t = $('#d-town'); if (t) t.textContent = '—'; const pk = $('#d-park'); if (pk) pk.textContent = '—'; });
    if (M.hotspots) cached('hot:' + key, () => M.hotspots.nearFire({ lat: f.lat, lon: f.lon, km: 10, hours: 72 })).then(h => { if (!still()) return; fillPanel('p-hot', hotHtml(h)); drawNear(h, f.uid); }).catch(e => { if (still()) { L_near.clearLayers(); nearUid = null; } fail('p-hot', 'Hotspot data')(e); });
    else fillPanel('p-hot', '<div class="err">Not available.</div>');
    // Same keys as above, called synchronously, so these return the in-flight promises (no second request).
    reportDetails(f, { weather: M.weather && cached('wx:' + key, () => M.weather.forFire(arg)), danger: M.danger && cached('fdr:' + key, () => M.danger.forFire(arg)), context: M.context && cached('ctx:' + key, () => M.context.forFire(arg)), hotspots: M.hotspots && cached('hot:' + key, () => M.hotspots.nearFire({ lat: f.lat, lon: f.lon, km: 10, hours: 72 })) });
  }
  function nowHtml(w) {
    if (!w || !w.now) return '<div class="err">Weather unavailable right now.</div>';
    const n = w.now, a = w.aq;
    const arrow = n.windDeg != null ? `<svg viewBox="0 0 24 24" style="transform:rotate(${(n.windDeg + 180) % 360}deg)" aria-hidden="true"><path d="M12 3v18M12 3l-5 6M12 3l5 6" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round"/></svg>` : '';
    const windWord = n.windKmh == null ? 'Wind' : n.windKmh < 6 ? 'Calm' : n.windKmh < 20 ? 'Light wind' : n.windKmh < 40 ? 'Moderate wind' : n.windKmh < 62 ? 'Strong wind' : 'Gale-force wind';
    return `<div class="rightnow"><div class="temp">${wxIcon(n.code)}<span>${n.tempC != null ? Math.round(n.tempC) : '–'}<sup>°C</sup></span></div><div class="cond">${esc(n.text || '')}</div><div class="updated-line">Humidity ${n.rh != null ? Math.round(n.rh) + '%' : '–'}${w.past && w.past.precip24hMm != null ? ' · ' + w.past.precip24hMm.toFixed(1) + ' mm rain in 24 h' : ''}</div></div>
      <div class="tiles2"><div><b>${windWord}</b>${arrow}${n.windKmh != null ? Math.round(n.windKmh) + ' km/h' : '–'} from the ${esc(n.windDir || '–')}${n.gustKmh != null ? ', gusts ' + Math.round(n.gustKmh) : ''}</div>
        <div>${a && a.pm25 != null ? `<b><span class="aqdot" style="background:${esc(a.color || '#ccc')}"></span>${esc(a.category)} air quality</b>PM2.5 ${Math.round(a.pm25)} µg/m³` : '<b>Air quality</b>Not available'}</div></div>`; // credited in the Sources dialog and footer, like every other feed
  }
  function wxHtml(w, f) {
    if (!w || !w.daily || !w.daily.length) return '<div class="err">Forecast unavailable right now.</div>';
    return `<div class="days4">${w.daily.slice(0, 4).map(d => `<div><div class="dn">${esc(dayLabel(d.date, w.tz || f.state))}</div>${wxIcon(d.code)}<div class="hi">${d.tMaxC != null ? Math.round(d.tMaxC) + '°' : '—'}</div><div class="lo">${d.tMinC != null ? Math.round(d.tMinC) + '°' : ''}</div><div class="xs">${d.windMaxKmh != null ? Math.round(d.windMaxKmh) + ' km/h ' + esc(d.windDirDominant || '') : ''}${d.rhMin != null ? '<br>RH ' + Math.round(d.rhMin) + '%' : ''}${d.precipMm ? '<br>' + d.precipMm.toFixed(1) + ' mm' : ''}</div></div>`).join('')}</div>`;
  }
  function fdrHtml(d, f) {
    if (!d) return '<div class="err">Fire danger ratings unavailable right now.</div>';
    const days = d.days || [];
    const cells = days.slice(0, 4).map(x => { const c = M.danger.ratingColor(x.rating); return `<div style="background:${c};${x.rating === 'Catastrophic' ? 'color:#fff;' : ''}${x.rating === 'No Rating' ? 'box-shadow:inset 0 0 0 1px var(--line-2);' : ''}"><span class="dn">${esc(dayLabel(x.date, d.tz || f.state))}</span><span class="r">${esc(x.rating === 'No Rating' ? 'No rating' : x.rating)}</span><span class="f">${x.fbi != null ? 'FBI ' + esc(x.fbi) : '&nbsp;'}</span></div>`; }).join('');
    // The module words the ban for each state (QLD council "local fire ban", WA council TFB, district TFB elsewhere).
    const t = d.tfb || {}, on = t.today || t.tomorrow;
    const tfb = t.text ? (on ? `<span class="ban">${esc(t.text)}</span>` : esc(t.text)) : t.today == null ? 'Total fire ban status not published for this state. Check the agency.' : (t.today ? '<span class="ban">Total fire ban today.</span> ' : 'No total fire ban today. ') + (t.tomorrow == null ? '' : t.tomorrow ? '<span class="ban">Total fire ban tomorrow.</span>' : 'None declared for tomorrow.');
    return `${days.length ? `<div class="fdr4">${cells}</div>` : `<div class="err">${failedSrc(d, /^ratings:/) ? 'Fire danger ratings unavailable right now.' : 'No rating for this location.'}</div>`}<div class="tfbnote">${d.district ? esc(d.district) + ' district. ' : ''}${tfb}</div>`;
  }
  function vegHtml(c) {
    const v = c && c.vegetation;
    if (!v || !(v.group || v.subgroup)) return `<div class="err">${failedSrc(c, /^NVIS/) ? 'Vegetation data unavailable right now.' : 'No vegetation mapping at this point.'}</div>`;
    const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
    return `<div class="vegrow"><div class="t">${esc(v.group || v.subgroup)}</div>${v.subgroup && norm(v.subgroup) !== norm(v.group) ? `<div class="s" style="color:var(--ink-2)">${esc(v.subgroup)}</div>` : ''}<div class="s">Source: National Vegetation Information System</div></div>`;
  }
  function ctxFill(c, f) {
    const t = c && c.nearestTown, el = $('#d-town');
    // A failed lookup shows "—", never a negative fact ("no town", "None"); a suburb fallback is labelled as such.
    const uclDown = failedSrc(c, /^ABS UCL/);
    const near = t && (t.inside ? 'fire is within the town' : t.distKm != null ? `${t.distKm < 1 ? 'under 1' : Math.round(t.distKm)} km${t.bearing ? ' ' + esc(t.bearing) : ''} of the fire` : null);
    if (el) el.innerHTML = t ? `${esc(t.name)}${near ? `<small>${near}</small>` : ''}`
      : c && c.suburb ? `${esc(c.suburb)}${uclDown ? '' : '<small>no town within 50 km</small>'}` : uclDown ? '–' : 'None within 50 km';
    const pk = $('#d-park'); if (pk) pk.textContent = c && c.protectedArea ? [c.protectedArea.name, c.protectedArea.type].filter(Boolean).join(' · ') : failedSrc(c, /^CAPAD/) ? '—' : 'None';
    const lga = $('#f-lga'); if (lga && !f.lga && c && c.lga) lga.textContent = c.lga;
    reScroll();
  }
  function hotHtml(h) {
    if (!h) return '<div class="err">No data.</div>';
    const lv = h.live || {};
    const liveLine = lv.count ? `<div class="hotnote">Himawari weather satellite: ${lv.pixels || lv.count} hot spot${(lv.pixels || lv.count) === 1 ? '' : 's'} in the last ${lv.hours || 3} h, latest ${esc(rel(lv.latest))}.</div>` : '';
    const sats = h.bySat ? Object.entries(h.bySat).map(([k, v]) => `${esc(k)} ${v}`).join(' · ') : '';
    const n72 = h.count72 || 0, n24 = h.count24 || 0;
    return `<div class="hotline">${n72 ? `${n24.toLocaleString('en-AU')} in the last 24 hours, ${n72.toLocaleString('en-AU')} in the last 3 days. Latest ${esc(rel(h.latest))}.` : 'None in the last 3 days.'}</div>
      ${n72 && (h.maxFrp != null || sats) ? `<div class="hotnote">${h.maxFrp != null ? `Peak intensity ${Math.round(h.maxFrp)} MW. ` : ''}${sats ? 'Satellites: ' + sats : ''}</div>` : ''}${liveLine}`;
  }
  function drawNear(h, uid) {
    L_near.clearLayers(); nearUid = uid;
    if (!h || !h.points || !h.points.features) return;
    h.points.features.forEach(pt => { const c = pt.geometry.coordinates, p = pt.properties || {}; L.circleMarker([c[1], c[0]], { renderer: nearR, radius: 4, weight: 1, color: '#3a0a00', fillColor: hotColor(hotAge(p)), fillOpacity: 0.95 }).bindPopup(() => hotPopup(p)).addTo(L_near); });
  }
  async function fillDangerTable(st) {
    const el = $('#fdrtable'); if (!el || !M.danger) return;
    try {
      const fcs = await Promise.all([1, 2, 3, 4].map(dangerFc));
      if (S.route.view !== 'state' || S.route.st !== st || !document.getElementById('fdrtable')) return;
      const rows = new Map(), dates = [];
      fcs.forEach((fc, i) => (fc.features || []).forEach(ft => {
        const p = ft.properties || {}; if (!(p.state === st || (st === 'ACT' && p.aac === 'NSW_FW008'))) return;
        if (!rows.has(p.name)) rows.set(p.name, []);
        rows.get(p.name)[i] = p; if (p.date && !dates[i]) dates[i] = p.date;
      }));
      if (!rows.size) { el.innerHTML = '<div class="err">No fire weather districts found for this state.</div>'; return; }
      // TFB column: exact district names (normalised like mod-danger), never substrings ("North Coast" is not "Far
      // North Coast"). ACT is one district named "ACT" in the feed. WA and QLD bans are per council, which don't map to
      // fire weather districts, so those rows only say whether any council has one.
      const T = (S.tfb && S.tfb[st]) || {}, tfbKnown = T.today != null;
      const norm = (s) => String(s || '').toLowerCase().split(' (')[0].replace(/fire district/g, '').replace(/[^a-z0-9]/g, '');
      const tfbSet = new Set((T.districts || []).map(norm)), perCouncil = st === 'WA' || st === 'QLD';
      const banLink = (txt) => T.url ? `<a href="${esc(T.url)}" target="_blank" rel="noopener">${txt}${ICON.ext}</a>` : txt;
      const tfbCell = (name) => {
        if (!tfbKnown || (st === 'QLD' && !T.today)) return '<td class="tfb">—</td>';
        if (perCouncil) return T.today ? `<td class="tfb on">${banLink(st === 'QLD' ? 'Local bans' : 'Council bans')}</td>` : '<td class="tfb">No</td>';
        const on = st === 'ACT' ? T.today === true : tfbSet.has(norm(name));
        return `<td class="tfb${on ? ' on' : ''}">${on ? 'Yes' : 'No'}</td>`;
      };
      const cell =(p) => { if (!p || p.noData || !p.rating) return '<td><div class="fdrcell" style="background:transparent;color:var(--ink-3)">–</div></td>'; const c = M.danger.ratingColor(p.rating); return `<td><div class="fdrcell" style="background:${c};${p.rating === 'Catastrophic' ? 'color:#fff' : ''}">${esc(p.rating === 'No Rating' ? 'No rating' : p.rating)}${p.fbi != null ? `<small>FBI ${esc(p.fbi)}</small>` : ''}</div></td>`; };
      el.innerHTML = `<table class="fdrtable"><thead><tr><th>District</th>${[0, 1, 2, 3].map(i => `<th>${dates[i] ? esc(dayLabel(dates[i], st)) : ['Today', 'Tomorrow', 'Day 3', 'Day 4'][i]}</th>`).join('')}<th>Fire ban today</th></tr></thead><tbody>${Array.from(rows.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([name, ps]) => `<tr><td>${esc(name)}</td>${[0, 1, 2, 3].map(i => cell(ps[i])).join('')}${tfbCell(name)}</tr>`).join('')}</tbody></table>`;
      el.style.padding = '8px 12px';
      reScroll();
    } catch (e) { console.warn('[fdr table]', e); degradedOnce('danger_table', e); el.innerHTML = '<div class="err">Fire danger ratings unavailable right now.</div>'; }
  }

  // ---------- chrome (menu, footer, sources dialog) ----------
  function renderChrome() {
    $('#menu-states').innerHTML = STATES.map(s => `<a href="${stateHref(s)}">${s}</a>`).join('');
    $('#foot-states').innerHTML = STATES.map(s => `<a href="${stateHref(s)}">${STATE_NAME[s]}</a>`).join(' · ');
    renderSources();
  }
  function renderSources() {
    const body = $('#srcbody'); if (!body) return;
    const row = (dot, name, cnt, at, extra, link) => `<tr><td>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(name)}</a>` : esc(name)}</td><td>${dot === 'err' ? '<span style="color:var(--em-ink)">Unavailable</span>' : at ? esc(rel(new Date(at).toISOString())) : dot === 'loading' ? 'Loading…' : '–'}</td><td>${extra || ''}</td></tr>`;
    let h = AUF.adapters.map(a => { const s = S.adStatus[a.id] || {}; return row(s.state === 'err' ? 'err' : s.state === 'ok' ? '' : 'loading', a.label + ' (' + a.state + ')', s.count, s.at, s.state === 'err' ? `<span style="color:var(--em-ink)">${esc(s.error)}</span>` : (s.note ? `<span style="color:color-mix(in srgb, var(--bc) 55%, var(--ink))">${esc(s.note)}</span> ` : '') + esc(a.attribution), a.homepage); }).join('');
    h += row('', 'NT Fire and Rescue (NT)', null, null, 'Not shown: no public incident feed.', 'https://www.pfes.nt.gov.au/incidentmap');
    if (M.perimeters) h += row(S.extentErr ? 'err' : S.extents ? '' : 'loading', 'National fire perimeters (Geoscience Australia)', S.extents ? S.extents.features.length : null, S.extentsAt, esc(S.extentErr || M.perimeters.attribution || ''));
    if (M.hotspots) h += row(S.hotspotErr ? 'err' : S.hotspots ? '' : 'loading', 'Satellite hotspots (DEA Hotspots)', S.hotspots ? S.hotspots.features.length : null, S.hotspotsAt, esc(S.hotspotErr || M.hotspots.attribution || ''));
    [['danger', 'Fire danger ratings & total fire bans'], ['weather', 'Weather & air quality'], ['wxmap', 'Map overlays: rain radar, smoke & wind'], ['context', 'Location, vegetation & land tenure']].forEach(([k, n]) => { if (M[k]) h += row('', n, null, null, esc(M[k].attribution || '')); });
    body.innerHTML = h;
  }
  function openSources(e) { track('sources_opened', { from: (e && e.currentTarget && e.currentTarget.id) || 'menu', feeds_failing: AUF.adapters.filter(a => (S.adStatus[a.id] || {}).state === 'err').length }); renderSources(); const d = $('#sources'); if (d.showModal) d.showModal(); else d.setAttribute('open', ''); }
  function setTheme(t) {
    track('theme_changed', { theme: t });
    try { if (t === 'system') localStorage.removeItem('auf-theme'); else localStorage.setItem('auf-theme', t); } catch (e) { /* ignore */ }
    if (t === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
    document.querySelectorAll('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', b.dataset.themeSet === t));
    drawMap(true);
  }

  // ---------- boot ----------
  // Collapse the menu and park focus on the burger first, so closing the dialog returns focus to a visible control.
  $('#about').onclick = openSources; $('#menu-sources').onclick = () => { closeMenu(); $('#burger').focus(); openSources(); };
  $('#srcclose').onclick = () => { const d = $('#sources'); if (d.close) d.close(); else d.removeAttribute('open'); };
  $('#burger').onclick = () => {
    const m = $('#menu'); m.hidden = !m.hidden; $('#burger').setAttribute('aria-expanded', String(!m.hidden));
    // Skin test: the Public Notice look has an emergency strip above the masthead, so open the menu right under it.
    if (PN && !m.hidden) m.style.top = Math.max(0, $('.masthead').getBoundingClientRect().bottom) + 'px';
  };
  document.querySelectorAll('[data-theme-set]').forEach(b => b.onclick = () => setTheme(b.dataset.themeSet));
  (() => { let t = 'system'; try { t = localStorage.getItem('auf-theme') || 'system'; } catch (e) { /* ignore */ } document.querySelectorAll('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', b.dataset.themeSet === t)); })();
  window.addEventListener('hashchange', onRoute);
  window.addEventListener('popstate', onRoute); // Back/Forward between in-app path changes (a repeat after hashchange is a no-op)
  // "Use my location" on the home and state pages (a link to /fires-near-me/ without JavaScript): open Fires near me and
  // ask for the location in the same click, so the browser's permission prompt follows the user's gesture.
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('[data-near-gps]');
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); pendingVia = { via: 'near_button', at: Date.now() };
    try { history.pushState(null, '', '/fires-near-me/'); } catch (x) { location.href = '/fires-near-me/'; return; }
    onRoute(); nearGps();
  }, true);
  // In-app links: path changes go through the History API; a link to the URL already showing routes anyway, so it
  // closes the menu and re-scrolls (a link to the current hash fires no hashchange).
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[href^="#/"], a[href^="/"]');
    if (!a) return;
    const u = a.getAttribute('href').charAt(0) === '#' ? new URL(a.getAttribute('href'), location.href) : inAppUrl(a);
    if (u) pendingVia = { via: viaFor(a), at: Date.now() };
    if (!u || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (u.href === location.href) { e.preventDefault(); onRoute(); return; }
    // Same path + a #fragment is a plain hash navigation (hashchange); anything else would reload the page.
    if (u.pathname !== location.pathname || !u.hash) { e.preventDefault(); try { history.pushState(null, '', u.href); } catch (x) { location.href = u.href; return; } onRoute(); }
  });
  // Outbound links (all open in a new tab, so the page stays and the event is sent normally). auxclick = middle-click.
  const outKind = (a) => a.closest('.actions') ? (a.classList.contains('primary') ? (S.route.view === 'warning' ? 'official_warning' : 'incident_page') : 'agency_home') : a.closest('.agency') ? 'agency_state_page' : a.closest('#fdrtable, .tfbnote') ? 'fire_ban' : a.closest('#sources') ? 'sources_dialog' : a.closest('.leaflet-control-attribution') ? 'map_attribution' : a.closest('.foot') ? 'footer' : 'other';
  ['click', 'auxclick'].forEach(type => document.addEventListener(type, e => {
    const a = e.target.closest && e.target.closest('a[href^="http"]');
    if (!a || a.hostname === location.hostname || (type === 'auxclick' && e.button !== 1)) return;
    const r = S.route, f = r.view === 'fire' ? S.fireByUid.get(r.uid) : null, w = r.view === 'warning' ? S.warnings.find(x => x.uid === r.uid) : null;
    track('outbound_clicked', { link: outKind(a), domain: a.hostname.replace(/^www\./, ''), fire_uid: f ? f.uid : null, warning_uid: w ? w.uid : null, alert: (f || w || {}).alert || 'none' });
  }, true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') health('hidden'); });
  setTimeout(() => health('timeout'), 60000);
  window.addEventListener('resize', () => map.invalidateSize());
  try { history.scrollRestoration = 'manual'; } catch (e) { /* ignore */ }
  setInterval(() => tick(false), TICK_MS);
  canonicalizeUrl();
  S.route = parseHash(); curKey = entryKey();
  if (S.route.anchor) S.pending = { anchor: S.route.anchor, until: Date.now() + PENDING_MS }; // instant, so no smooth scroll for a render to cancel
  routeVia = takeVia();
  renderView(true);
  trackRoute(S.route);
  if (S.route.anchor) requestAnimationFrame(reScroll);
  tick(true);
  // Which fires have their own page. Links switch to those pages once it arrives; until then (or without it) they use
  // the #/fire/ route, which always works.
  fetch('/data/pages.json').then(r => (r.ok ? r.json() : null)).then(j => {
    if (!j || typeof j !== 'object') return;
    PAGES = j; PAGES_REV = {}; Object.keys(j).forEach(uid => { PAGES_REV[j[uid][0]] = uid; });
    canonicalizeUrl(); // a #/fire/ link moves to the fire's page
    if (S.route.view === 'fire' && parseHash().uid !== S.route.uid) onRoute(); // a uid guessed from the path is corrected
    else scheduleRender();
  }).catch(() => { /* links keep the #/fire/ form */ });
})();

