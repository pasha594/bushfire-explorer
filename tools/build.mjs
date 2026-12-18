#!/usr/bin/env node
// Builds the site into dist/: copies public/ (static files) and src/app.js + src/app.css, then generates the home
// page, /fires-near-me/, one page per state (/nsw/ … /act/), the disclaimer page and sitemap.xml from
// templates/page.html. Each page gets its own title, description, canonical URL, link-preview tags,
// structured data and static text inside <main>, so crawlers that don't run JavaScript still see real text.
//
// When the app (app.js) starts it replaces <main>, except the section marked data-keep (the hand-written state text,
// "Fires near me in {State}" and the state links), which it keeps at the foot of the page, so that text stays in the
// rendered page that Google indexes. The disclaimer page (data-static) stays as served.
//
// The asset version in every page is a hash of app.js and app.css, so browsers fetch them again when they change.
//
// With snapshot/fires.json (written by tools/snapshot.mjs) it also writes a page per NSW and Queensland fire
// (tools/fire-pages.mjs), lists those fires on the state and home pages, bakes each state's satellite hotspot count and
// the NSW and ACT fire danger ratings and Total Fire Bans into the pages, dates the home and state pages (dateModified,
// the visible "last changed" line and the sitemap's lastmod), draws a share image for every state, the home page and
// each indexed fire (tools/share-images.mjs), and publishes the log as /data/fires.json (the next snapshot reads it
// back) and /data/pages.json (the app's fire id -> path map).
//   node tools/snapshot.mjs && node tools/build.mjs
// dist/ is not committed: the GitHub Actions workflow (.github/workflows/pages.yml) builds and deploys it to GitHub
// Pages on every push to main and on its schedule.
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFirePages, when, STATE_NAME } from './fire-pages.mjs';
import { STATE_TEXT, REVIEWED } from './state-text.mjs';
import { shareImage } from './share-images.mjs';
import { transformSync } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://bushfiremap.com';
const SITE = 'Bushfire Map';
const OUT = join(ROOT, 'dist');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const write = (p, s) => { mkdirSync(dirname(join(OUT, p)), { recursive: true }); writeFileSync(join(OUT, p), s); };

rmSync(OUT, { recursive: true, force: true });
cpSync(join(ROOT, 'public'), OUT, { recursive: true });
// app.js and app.css go out minified: about a third less to download and quicker for phones to parse. A source map sits
// beside app.js so errors and DevTools still show src/app.js. No syntax is rewritten (esbuild's default target).
const minify = (code, loader, sourcefile) => transformSync(code, { loader, minify: true, sourcefile, sourcemap: loader === 'js' ? 'external' : false });
const APP_JS = minify(read('src/app.js'), 'js', 'src/app.js');
write('app.js', APP_JS.code + '//# sourceMappingURL=app.js.map\n');
write('app.js.map', APP_JS.map);
// The skin test's stylesheet rides at the end of app.css: its rules apply only to visitors the page's first script puts
// on that look, and shipping it in the page's own stylesheet means it can't arrive after the page has painted.
const APP_CSS = read('src/app.css') + '\n' + read('src/skins/public-notice.css');
write('app.css', minify(APP_CSS, 'css', 'app.css').code);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Titles follow the audit's section 7 rules: about 50 to 60 characters, no counts or clock times. The app's own copy
// of these strings lives in app.js (pageMeta); keep the two in step.
const STATES = [
  { id: 'NSW', name: 'New South Wales', agency: 'NSW Rural Fire Service', official: 'https://www.rfs.nsw.gov.au/fire-information/fires-near-me', officialName: 'NSW RFS Fires Near Me',
    title: 'NSW fire map: live RFS bushfires in New South Wales today' },
  { id: 'VIC', name: 'Victoria', agency: 'VicEmergency (CFA, DEECA and FRV)', official: 'https://emergency.vic.gov.au/respond/', officialName: 'VicEmergency',
    title: 'VIC fire map: live CFA and VicEmergency bushfires today' },
  { id: 'QLD', name: 'Queensland', agency: 'Queensland Fire Department', official: 'https://www.fire.qld.gov.au/Current-Incidents', officialName: 'Queensland Fire Department current incidents',
    title: 'QLD fire map: live Queensland bushfires and warnings today',
    description: 'Live Queensland bushfire map: incidents and warnings from Queensland Fire Department, fire danger ratings and local fire bans. Unofficial.' },
  { id: 'SA', name: 'South Australia', agency: 'SA Country Fire Service (CFS) and MFS', official: 'https://www.cfs.sa.gov.au/warnings-restrictions/warnings/incidents-warnings/', officialName: 'SA CFS incidents and warnings',
    title: 'SA fire map: live CFS bushfires in South Australia today' },
  { id: 'WA', name: 'Western Australia', agency: 'Emergency WA (DFES) and DBCA', official: 'https://emergency.wa.gov.au/', officialName: 'Emergency WA',
    title: 'WA fire map: live DFES bushfires, Perth and Western Australia',
    description: 'Live WA bushfire map for Perth and Western Australia: Emergency WA (DFES) incidents and warnings, fire danger ratings and total fire bans. Unofficial.',
    lede: 'Track active bushfires in Perth and across Western Australia on a live WA fire map. It shows the incidents and warnings DFES publishes on Emergency WA, its official incident map, with fire danger ratings by district and satellite hotspots.' },
  { id: 'TAS', name: 'Tasmania', agency: 'Tasmania Fire Service', official: 'https://alert.tas.gov.au/', officialName: 'TasALERT',
    title: 'TAS fire map: live Tasmania bushfires and fire alerts today',
    description: 'Live Tasmania bushfire map: incidents and warnings from Tasmania Fire Service, fire danger ratings and satellite hotspots. Unofficial.' },
  { id: 'NT', name: 'Northern Territory', agency: null, official: 'https://www.pfes.nt.gov.au/incidentmap', officialName: 'PFES Fire Incident Map',
    title: 'NT fire map: live Northern Territory bushfires today',
    description: 'Live Northern Territory fire map: satellite hotspots, fire scars and links to the official NT incident map. Unofficial.' },
  { id: 'ACT', name: 'Australian Capital Territory', agency: 'ACT Emergency Services Agency', official: 'https://esa.act.gov.au/', officialName: 'ACT Emergency Services Agency',
    title: 'ACT fire map: live Canberra and ACT bushfires today' },
];
const slug = (st) => '/' + st.id.toLowerCase() + '/';

const HOME = {
  path: '/',
  title: 'Bushfire Map: live fires and warnings across Australia today',
  description: 'Live map of Australian bushfires from every state fire agency, with warnings, fire danger ratings and total fire bans. Unofficial.',
};
const stateMeta = (st) => ({
  path: slug(st), title: st.title,
  description: st.description || `Live ${st.name} bushfire map: incidents and warnings from ${st.agency}, fire danger ratings and total fire bans. Unofficial.`,
});
const NEAR = {
  path: '/fires-near-me/',
  title: 'Fires near me: live bushfire map of Australia - Bushfire Map',
  description: 'Find bushfires near your location, or choose a state or town.',
};
// The app's own copy of these strings is WARN_META in app.js.
const WARN = {
  path: '/warnings/',
  title: 'Bushfire warnings and alerts in Australia today - Bushfire Map',
  description: 'Current bushfire warnings across Australia: Emergency Warning, Watch and Act and Advice from every state fire agency, and what each level means. Unofficial.',
};

const ldScript = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
// share: { url, alt } for the page's own share image, or null for the site's default picture.
function head(meta, ld, robots, share) {
  const url = ORIGIN + meta.path;
  return [
    `<title>${esc(meta.title)}</title>`,
    `<meta name="description" content="${esc(meta.description)}">`,
    ...(robots ? [`<meta name="robots" content="${esc(robots)}">`] : []),
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${SITE}">`,
    `<meta property="og:locale" content="en_AU">`,
    `<meta property="og:title" content="${esc(meta.title)}">`,
    `<meta property="og:description" content="${esc(meta.description)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${ORIGIN}${share ? share.url : '/assets/og-image.png'}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${esc(share ? share.alt : `${SITE}: live bushfire map of Australia`)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    ldScript(ld),
  ].join('\n');
}

const WEBSITE = { '@type': 'WebSite', '@id': ORIGIN + '/#website', name: SITE, alternateName: ['bushfiremap.com', 'Bushfire Explorer'], url: ORIGIN + '/', inLanguage: 'en-AU' };
const webPage = (meta) => ({ '@type': 'WebPage', '@id': ORIGIN + meta.path + '#webpage', url: ORIGIN + meta.path, name: meta.title, description: meta.description, inLanguage: 'en-AU', isPartOf: { '@id': WEBSITE['@id'] } });

// The fire snapshot. The CI build always has one (the workflow runs tools/snapshot.mjs first); a local build without
// one just leaves out the fire pages, lists, facts and share images.
const SNAP = join(ROOT, 'snapshot', 'fires.json'), HOT = join(ROOT, 'snapshot', 'hotspots.json');
if (!existsSync(SNAP) && process.env.GITHUB_ACTIONS) throw new Error('snapshot/fires.json missing: run node tools/snapshot.mjs first');
const LOG = existsSync(SNAP) ? JSON.parse(readFileSync(SNAP, 'utf8')) : null;
const HOTSPOTS = existsSync(HOT) ? JSON.parse(readFileSync(HOT, 'utf8')) : null;
if (!LOG) console.warn('build: no snapshot/fires.json, so no fire pages, facts or share images (run node tools/snapshot.mjs for them)');
const BUILT = LOG ? Date.parse(LOG.builtAt) : Date.now();
// Facts older than this at build time are left out rather than shown as today's.
const FRESH_MS = 3 * 3600e3;
const fresh = (x) => !!(x && x.at && BUILT - Date.parse(x.at) <= FRESH_MS);
const changedAt = (key) => (LOG && LOG.pages && LOG.pages[key] && LOG.pages[key].changedAt) || null;

// ---------- share images ----------
const SHARES = [];
const share = (key, spec, alt) => { const img = shareImage(key, Object.assign({ kicker: SITE }, spec)); SHARES.push(img); return { url: img.url, alt }; };
const FOOT_TIME = (st) => `As at ${when(LOG.builtAt, st)}`;
function fireDots(st) {
  return LOG ? Object.values(LOG.fires).filter(e => e.state === st && !e.ended).map(e => [e.lon, e.lat]) : [];
}
function stateShare(st) {
  if (!LOG) return null;
  const h = LOG.facts && fresh(LOG.facts.hotspots) ? LOG.facts.hotspots : null, sum = FIRES && FIRES.summary[st.id];
  const lines = [];
  if (sum && !sum.stale) lines.push(`${sum.count} ${sum.count === 1 ? 'fire' : 'fires'} listed by ${sum.agency}${sum.warned ? `, ${sum.warned} with a warning` : ''}`);
  if (h) lines.push(`${h.byState[st.id].toLocaleString('en-AU')} satellite ${h.byState[st.id] === 1 ? 'hotspot' : 'hotspots'} in the last 24 hours`);
  if (!lines.length) lines.push(`Fires and warnings from ${st.agency || 'satellite hotspots and NAFI burnt areas'}`);
  const check = st.agency ? `check ${st.officialName} for current warnings` : 'check the PFES Fire Incident Map for official NT incidents';
  return share(st.id.toLowerCase(), { title: `${st.name} fire map`, lines, foot: `${FOOT_TIME(st.id)} · Unofficial: ${check}`, states: [st.id],
    dots: { hot: h && HOTSPOTS ? (st.id === 'ACT' ? [...HOTSPOTS.points.ACT, ...HOTSPOTS.points.NSW] : HOTSPOTS.points[st.id]) : [], fires: st.id === 'ACT' ? fireDots('NSW') : fireDots(st.id) } }, `${st.name} fire map with satellite hotspots`);
}
function homeShare() {
  if (!LOG) return null;
  const h = LOG.facts && fresh(LOG.facts.hotspots) ? LOG.facts.hotspots : null;
  const lines = [];
  if (h) lines.push(`${h.total.toLocaleString('en-AU')} satellite hotspots in the last 24 hours`);
  lines.push('Fires and warnings from every state agency');
  return share('home', { title: 'Australia bushfire map', lines, foot: `${FOOT_TIME('NSW')} · Unofficial: follow your state fire agency · In an emergency call 000`,
    states: STATES.map(s => s.id), dots: { hot: h && HOTSPOTS ? Object.values(HOTSPOTS.points).flat() : [], fires: [...fireDots('NSW'), ...fireDots('QLD')] } }, 'Map of Australia with the last 24 hours of satellite hotspots');
}
// Indexed fire pages (called by fire-pages.mjs). No warning level: platforms keep the picture for days.
function fireShare(e, { name, near, agency }) {
  const kind = { bushfire: 'Bush fire', grassfire: 'Grass fire', other_veg: 'Vegetation fire' }[e.kind] || 'Fire';
  const lines = [`${kind}${near ? ` near ${near}` : ''}, ${STATE_NAME[e.state]}`, e.ended ? `No longer listed since ${when(e.ended, e.state)}` : `First listed ${when(e.firstSeen, e.state)}`];
  const id = e.uid.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return share(`fire-${id}`, { kicker: `${SITE} · ${e.state} fire`, title: name, lines, foot: `${FOOT_TIME(e.state)} · Unofficial: check ${agency} for the current warning`,
    states: [e.state], marker: [e.lon, e.lat] }, `Map of ${STATE_NAME[e.state]} marking the ${name} fire`);
}

// ---------- shared page parts ----------
const stateLinks = (except) => `<ul class="shell-links">${STATES.filter(s => s !== except).map(s => `<li><a href="${slug(s)}">${esc(s.name)} fire map</a></li>`).join('')}</ul>`;
// The map placeholder keeps the page's layout close to the app's, so the swap when the app starts doesn't jump.
const MAP_PLACEHOLDER = '<div class="mapcard shell-map" aria-hidden="true"><div class="mapbar"></div><div class="mapslot"></div></div>';
const NOSCRIPT = '<noscript><p class="shell-note">The live map and fire list need JavaScript. Turn it on, or use the official links on this page.</p></noscript>';
const EMERGENCY = `<p class="shell-note"><strong>Unofficial.</strong> ${SITE} is not a replacement for official sources. Always follow advice and warnings from your state fire agency and emergency broadcaster. In an emergency call <strong>000</strong>.</p>`;
const changedLine = (key, st) => { const c = changedAt(key); return c ? `<p class="updated-line">Last changed ${esc(when(c, st))}</p>` : ''; };
// "in the Northern Territory", "in New South Wales"
const theName = (st) => (/Territory$/.test(st.name) ? 'the ' : '') + st.name;
const plural = (n, one, many) => `${n.toLocaleString('en-AU')} ${n === 1 ? one : many}`;

// Satellite hotspots in the last 24 hours: counts move on every run, so they sit inside <!--v--> (IndexNow ignores them).
function hotspotLine(st) {
  const h = LOG && LOG.facts && LOG.facts.hotspots;
  if (!fresh(h)) return '';
  const n = h.byState[st.id];
  return `<p>Satellites detected <strong><!--v-->${n ? plural(n, 'hotspot', 'hotspots') : 'no hotspots'}<!--/v--></strong> in ${esc(theName(st))} in the 24 hours to <!--v-->${esc(when(h.at, st.id))}<!--/v-->. A hotspot is a heat signature, not a confirmed fire: it can also be a planned burn or another source of heat. Source: Geoscience Australia, DEA Hotspots (CC BY 4.0).</p>`;
}

// NSW and ACT: the day's fire danger rating and Total Fire Ban by district, from the RFS and ESA feeds (CC BY 4.0).
const RATING_ORDER = ['No Rating', 'Moderate', 'High', 'Extreme', 'Catastrophic'];
const longDate = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); };
const banTxt = (b) => b === true ? 'Yes' : b === false ? 'No' : 'Not known';
function dangerBlock(st) {
  const d = LOG && LOG.facts && LOG.facts.danger && LOG.facts.danger[st.id];
  if (!fresh(d) || !d.districts.length) return '';
  const rows = d.districts, day = longDate(d.date);
  const rank = (r) => RATING_ORDER.indexOf(r.today.rating);
  const top = Math.max(...rows.map(rank)), bans = rows.filter(r => r.today.ban).map(r => r.name);
  let lead;
  if (st.id === 'ACT') {
    const r = rows[0];
    lead = `The ACT’s fire danger rating for ${esc(day)} is <strong>${esc(r.today.rating || 'not yet issued')}</strong>, and ${r.today.ban ? '<strong>a Total Fire Ban is in force</strong>' : r.today.ban === false ? 'there is no Total Fire Ban' : 'the Total Fire Ban status is not known'}.${r.tomorrow.rating ? ` Tomorrow: ${esc(r.tomorrow.rating)}${r.tomorrow.ban ? ', with a Total Fire Ban' : ''}.` : ''}`;
  } else {
    const at = rows.filter(r => rank(r) === top && top > 0).map(r => r.name);
    lead = `${top > 0 ? `The highest fire danger rating in New South Wales for ${esc(day)} is <strong>${esc(RATING_ORDER[top])}</strong>, in ${esc(at.join(', '))}.` : `No district in New South Wales has a fire danger rating above No Rating for ${esc(day)}.`} ${bans.length ? `<strong>Total Fire Ban</strong> in ${esc(bans.join(', '))}.` : 'There is no Total Fire Ban in any NSW district.'}`;
  }
  const table = st.id === 'ACT' ? '' : `<div class="tablewrap"><table class="shell-table"><caption class="vh">Fire danger rating and Total Fire Ban by fire weather district, ${esc(day)}</caption><thead><tr><th scope="col">Fire weather district</th><th scope="col">Today</th><th scope="col">Tomorrow</th><th scope="col">Total Fire Ban today</th></tr></thead><tbody>${rows.map(r => `<tr><th scope="row">${esc(r.name)}</th><td>${esc(r.today.rating || '–')}</td><td>${esc(r.tomorrow.rating || '–')}</td><td>${banTxt(r.today.ban)}</td></tr>`).join('')}</tbody></table></div>`;
  return `<h2>Fire danger ratings and Total Fire Bans</h2><p>${lead}</p>${table}<p class="shell-note">As published by <a href="${esc(d.home)}" rel="noopener">${esc(d.label)}</a> for ${esc(day)}; received <!--v-->${esc(when(d.at, st.id))}<!--/v-->. ${esc(d.attribution)}. Ratings and bans can change during the day: check the agency before you act.</p>`;
}

// The section the app keeps after it starts (data-keep holds the page's path).
function keepBlock(path, html) { return `<section class="section shell-text shell-keep" data-keep="${path}">\n${html}\n</section>`; }
function nearSection(st) {
  const what = st.id === 'NT' ? 'the nearest satellite hotspots' : `the distance to the nearest fire listed by ${esc(st.agency)}`;
  return `<h2>Fires near me in ${esc(theName(st))}</h2>
<p>To see the fires closest to you, use your location or type a town or postcode into the search box on the map: it shows ${what}. <a href="/fires-near-me/">Fires near me</a> lists every fire reported by any state agency within 50 km of you, nearest first. Your location stays in your browser.</p>
<p class="shell-actions"><a class="nearbtn" href="/fires-near-me/" data-near-gps>Use my location</a> <a href="/fires-near-me/">Search for a town</a></p>`;
}

// ---------- pages ----------
function homeSummary() {
  if (!FIRES) return '';
  const parts = Object.entries(FIRES.summary).map(([st, s]) => s.stale ? `${esc(s.agency)}'s feed hasn't been received since ${esc(when(s.okAt, st) || 'an unknown time')}`
    : `${esc(s.agency)} lists ${plural(s.count, 'fire', 'fires')} in ${esc(STATE_NAME[st])}${s.warned ? `, ${s.warned} with a warning` : ''}`);
  const h = LOG.facts && LOG.facts.hotspots;
  const hot = fresh(h) ? `<p>Satellite hotspots in the 24 hours to <!--v-->${esc(when(h.at, 'NSW'))}: ${Object.entries(h.byState).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${esc(STATE_NAME[s])} ${n.toLocaleString('en-AU')}`).join(', ')}<!--/v-->. A hotspot is a heat signature, not a confirmed fire.</p>` : '';
  const warned = FIRES.warned.slice(0, 15);
  const bans = ['NSW', 'ACT'].map(st => { const d = LOG.facts.danger && LOG.facts.danger[st]; if (!fresh(d)) return null; const b = d.districts.filter(r => r.today.ban).map(r => r.name); return `${st === 'ACT' ? 'ACT' : 'NSW'}: ${b.length ? 'Total Fire Ban in ' + esc(b.join(', ')) : 'no Total Fire Ban'}`; }).filter(Boolean);
  return `<h2>Bushfires in Australia today</h2>
<p>As at <!--v-->${esc(when(LOG.builtAt, 'NSW'))}<!--/v-->, ${parts.join('; and ')}. Planned burns are not included. Fires in the other states and territories are on the live map and their state pages.</p>
${warned.length ? `<h3>Fires with a warning</h3><ul class="shell-links shell-fires">${warned.map(e => `<li><a href="${e.path}">${esc(e.name)}</a> <span>${esc(STATE_NAME[e.state])} · ${esc(e.alert)}</span></li>`).join('')}</ul><p><a href="/warnings/">All bushfire warnings, and what each level means</a></p>` : ''}
${hot}
${bans.length ? `<p>Total Fire Bans today: ${bans.join('; ')}. Other states: see their pages or agencies.</p>` : ''}`;
}

function homeMain() {
  return `<div class="shell" data-shell="home">
<div class="home-top"><h1>Australia bushfire map</h1><span>Active fires, warnings and satellite hotspots</span></div>
${changedLine('HOME', 'NSW')}
${MAP_PLACEHOLDER}
${NOSCRIPT}
<section class="section shell-text">
${homeSummary()}
${FIRES ? FIRES.homeList : ''}
</section>
${keepBlock('/', `<h2>About this map</h2>
<p>${SITE} is a free, unofficial live map of bushfires across Australia. It puts incidents and warnings from every state and territory fire agency on one map: the NSW Rural Fire Service, VicEmergency, the Queensland Fire Department, the SA Country Fire Service, Emergency WA, the Tasmania Fire Service and the ACT Emergency Services Agency.</p>
<p>The map adds satellite hotspots from Geoscience Australia's DEA Hotspots, burnt areas in northern Australia from NAFI, Australian Fire Danger Rating System forecasts for every fire weather district, and each state's total fire ban status. Every fire has its own page with the agency's status and warning, size, mapped perimeter, nearby hotspots, weather and air quality.</p>
<p>The live map in your browser fetches each agency's public feed directly and refreshes it every one to five minutes. Pages for individual NSW and Queensland fires are also rebuilt from those agencies' feeds by a scheduled job. The Northern Territory doesn't publish a reusable incident feed, so NT fires appear as satellite hotspots and burnt areas only.</p>
<p class="shell-actions"><a class="nearbtn" href="/fires-near-me/" data-near-gps>Use my location</a> <a href="/fires-near-me/">Find fires near a town</a></p>
<h2>Fire maps by state and territory</h2>
${stateLinks(null)}
${EMERGENCY}`)}
</div>`;
}

function stateMain(st) {
  const lede = st.id === 'NT'
    ? 'Track fires in the Northern Territory with satellite hotspots from Geoscience Australia and NAFI burnt-area mapping. NT Fire and Rescue doesn\'t publish a reusable incident feed, so official NT incidents and warnings are linked below.'
    : st.lede || `Track active ${st.name} bushfires on a live ${st.id} fire map. See fires in ${theName(st)} today (location, size and status) with official warnings from ${st.agency}, fire danger ratings by district and satellite hotspots.`;
  const officialLink = `<a href="${st.official}" rel="noopener">${esc(st.officialName)}</a>`;
  return `<div class="shell" data-shell="state">
<a class="back" href="/#/states">← All states</a>
<header class="statehead"><h1>${esc(st.name)} fire map</h1><hr><p class="lede">${esc(lede)}</p>${changedLine(st.id, st.id)}<a class="nearbtn" href="/fires-near-me/" data-near-gps>Show fires near me</a></header>
${MAP_PLACEHOLDER}
${NOSCRIPT}
<section class="section shell-text">
${FIRES && FIRES.stateList[st.id] ? FIRES.stateList[st.id] : ''}
<p>${st.agency ? `Incidents and warnings on this page come from ${esc(st.agency)}. ` : ''}Fire danger ratings come from the Australian Fire Danger Rating System, and satellite hotspots from Geoscience Australia's DEA Hotspots. Your browser fetches each feed directly and refreshes it every few minutes.</p>
<p>Official information: ${officialLink}.</p>
${hotspotLine(st)}
${dangerBlock(st)}
</section>
${keepBlock(slug(st), `${nearSection(st)}
<h2>About bushfires in ${esc(theName(st))}</h2>
${STATE_TEXT[st.id].map(p => `<p>${p}</p>`).join('\n')}
<p class="shell-note">Facts about agencies, seasons and bans last checked ${REVIEWED}. Rules and dates can change: check ${officialLink}.</p>
<h2>Other states and territories</h2>
${stateLinks(st)}
${EMERGENCY}`)}
</div>`;
}

// The NSW and Queensland fires with a warning, as baked at build time (the app shows every state's, live).
function warnedList(limit) {
  if (!FIRES) return '';
  const w = FIRES.warned.slice(0, limit);
  return w.length ? `<ul class="shell-links shell-fires">${w.map(e => `<li><a href="${e.path}">${esc(e.name)}</a> <span>${esc(STATE_NAME[e.state])} · ${esc(e.alert)}</span></li>`).join('')}</ul>` : '';
}
const warnedAsAt = () => FIRES ? `As at <!--v-->${esc(when(LOG.builtAt, 'NSW'))}<!--/v-->` : 'Right now';

// Crawlers don't share a location, so this fallback is what gets indexed: what the page does, the fires with a warning
// now, and (kept by the app) how it works, the official apps and the state maps.
function nearMain() {
  const warned = warnedList(15);
  return `<div class="shell" data-shell="near">
<a class="back" href="/">← All fires</a>
<header class="statehead"><h1>Fires near me</h1><hr><p class="lede">Find bushfires near your location, or search for a town. The page lists fires reported by every state fire agency within 50 km, nearest first.</p></header>
${NOSCRIPT}
<section class="section shell-text">
<p class="shell-actions"><a class="nearbtn" href="/fires-near-me/" data-near-gps>Use my location</a></p>
${warned ? `<h2>Fires with a warning</h2><p>${warnedAsAt()}, these New South Wales and Queensland fires have a warning in place. The live list covers every state.</p>${warned}` : ''}
</section>
${keepBlock(NEAR.path, `<h2>How fires near me works</h2>
<p>Use your location or search for a town to see the nearest listed fire, with its distance and direction, each agency's status and any warning in place. It covers incidents from the NSW Rural Fire Service, VicEmergency, the Queensland Fire Department, the SA Country Fire Service, Emergency WA, the Tasmania Fire Service and the ACT Emergency Services Agency, plus satellite hotspots from Geoscience Australia.</p>
<p>Your location is used only in your browser to measure distances. It isn't saved or sent to this site. Distances are to each incident's reported location, not the fire's edge.</p>
<h2>Official warnings near you</h2>
<p>Each state and territory issues its own warnings. In New South Wales, the RFS app that was called Fires Near Me is now Hazards Near Me NSW. Check your agency before you act:</p>
${officialList}
<h2>Fire maps by state and territory</h2>
${stateLinks(null)}
${EMERGENCY}`)}
</div>`;
}

// /warnings/: the warning levels explained (kept by the app under its live list of every state's warnings).
function warningsMain() {
  const warned = warnedList(40);
  return `<div class="shell" data-shell="warnings">
<a class="back" href="/">← All fires</a>
<header class="statehead"><h1>Bushfire warnings</h1><hr><p class="lede">Every bushfire warning current across Australia, from each state and territory fire agency, and what each warning level means.</p></header>
${NOSCRIPT}
<section class="section shell-text">
<h2>Current warnings</h2>
<p>${warned ? `${warnedAsAt()}, these New South Wales and Queensland fires have a warning in place. The live list covers every state.` : `${warnedAsAt()}, no New South Wales or Queensland fire has a warning in place. The live list covers every state.`}</p>
${warned}
</section>
${keepBlock(WARN.path, `<h2>What the warning levels mean</h2>
<p>Fire agencies across Australia use the three levels of the Australian Warning System, each with its own colour.</p>
<dl class="shell-facts">
<dt>Advice (yellow)</dt><dd>A fire has started, but there is no immediate danger. Stay up to date in case things change.</dd>
<dt>Watch and Act (orange)</dt><dd>The threat is rising and conditions are changing. Start taking action now to protect yourself and your family.</dd>
<dt>Emergency Warning (red)</dt><dd>The highest level. You may be in danger and need to act immediately: any delay puts your life at risk.</dd>
</dl>
<p>Each warning also says what to do, such as Prepare to leave or Avoid the area. Western Australia words the levels slightly differently and no longer issues an All Clear: it issues an Advice that the threat is reduced instead.</p>
<p>A warning on this site is copied from the agency's feed and can arrive late or be missing. Follow the agency's own warning, and your emergency broadcaster.</p>
<h2>Official warnings by state</h2>
${officialList}
<h2>Fire maps by state and territory</h2>
${stateLinks(null)}
${EMERGENCY}`)}
</div>`;
}

// The disclaimer page (part of audit C1). data-static: the app leaves it as served.
const OFFICIAL = [
  ['New South Wales', 'NSW Rural Fire Service', 'https://www.rfs.nsw.gov.au/', 'Bush Fire Information Line 1800 679 737'],
  ['Victoria', 'VicEmergency', 'https://emergency.vic.gov.au/', 'VicEmergency Hotline 1800 226 226'],
  ['Queensland', 'Queensland Fire Department', 'https://www.fire.qld.gov.au/', null],
  ['South Australia', 'SA Country Fire Service', 'https://www.cfs.sa.gov.au/', 'CFS Information Hotline 1800 362 361'],
  ['Western Australia', 'Emergency WA (DFES)', 'https://emergency.wa.gov.au/', '13 DFES (13 3337)'],
  ['Tasmania', 'Tasmania Fire Service and TasALERT', 'https://www.fire.tas.gov.au/', 'TFS Information Line 1800 000 699'],
  ['Northern Territory', 'PFES Fire Incident Map and SecureNT', 'https://www.pfes.nt.gov.au/incidentmap', null],
  ['Australian Capital Territory', 'ACT Emergency Services Agency', 'https://esa.act.gov.au/', 'Access Canberra 13 22 81'],
];
const officialList = `<ul class="shell-official">${OFFICIAL.map(([s, a, u, ph]) => `<li><strong>${esc(s)}:</strong> <a href="${u}" rel="noopener">${esc(a)}</a>${ph ? ` · ${esc(ph)}` : ''}</li>`).join('')}</ul>`;
const INFO = [
  { path: '/disclaimer/', title: `Disclaimer: ${SITE} is not an official warning service`, h1: 'Disclaimer',
    description: `${SITE} compiles official fire feeds automatically. It is not an official warning service. Follow your state fire agency, and call 000 in an emergency.`,
    body: `<p><strong>${SITE} is not an official warning service and is not for safety-of-life decisions.</strong> It compiles official feeds automatically, and data can be delayed, incomplete or wrong. Always follow advice and warnings from your state fire agency and emergency broadcaster. In an emergency call <strong>000</strong>.</p>
<h2>Official sources by state</h2>
${officialList}
<h2>What can go wrong</h2>
<p>An agency's feed can stop, arrive late or change format, and this site may then show old information: each page shows when each feed was last received. Fire locations are the agency's reported point, not the fire's edge. Satellite hotspots are heat signatures detected from space, hours old at times, and may be planned burns or other heat sources. Fire danger ratings and total fire bans can change during the day.</p>
<p>${SITE} is provided as is, without any warranty, and is not affiliated with any agency named on it. Agency names are used only to credit their data.</p>` },
];
const infoMain = (p) => `<div class="shell" data-shell="info" data-static="${p.path}">
<a class="back" href="/">← Australia bushfire map</a>
<header class="statehead"><h1>${esc(p.h1)}</h1><hr></header>
<section class="section shell-text">
${p.body}
${EMERGENCY}
</section>
</div>`;

const ASSET_V = createHash('sha1').update(read('src/app.js')).update(APP_CSS).digest('hex').slice(0, 10);
const TEMPLATE = read('templates/page.html');
const page = (headHtml, mainHtml) => TEMPLATE.replace('{{HEAD}}', headHtml).replace('{{MAIN}}', mainHtml).replace(/\{\{V\}\}/g, ASSET_V);
const FIRES = LOG ? buildFirePages(LOG, { esc, page, head, ORIGIN, WEBSITE, webPage, MAP_PLACEHOLDER, NOSCRIPT, EMERGENCY, SITE, shareFor: fireShare }) : null;

const crumb = (name, path) => ({ '@type': 'BreadcrumbList', itemListElement: [
  { '@type': 'ListItem', position: 1, name: 'Australia', item: ORIGIN + '/' },
  { '@type': 'ListItem', position: 2, name, item: ORIGIN + path },
] });
const dated = (obj, key) => { const c = changedAt(key); return c ? Object.assign(obj, { dateModified: c }) : obj; };

write('index.html', page(head(HOME, { '@context': 'https://schema.org', '@graph': [WEBSITE, dated(webPage(HOME), 'HOME')] }, null, homeShare()), homeMain()));
for (const st of STATES) {
  const meta = stateMeta(st);
  write(slug(st).slice(1) + 'index.html', page(head(meta, { '@context': 'https://schema.org', '@graph': [dated(Object.assign(webPage(meta), { breadcrumb: crumb(`${st.name} fire map`, slug(st)) }), st.id)] }, null, stateShare(st)), stateMain(st)));
}
write('warnings/index.html', page(head(WARN, { '@context': 'https://schema.org', '@graph': [Object.assign(webPage(WARN), { breadcrumb: crumb('Bushfire warnings', WARN.path) })] }), warningsMain()));
write('fires-near-me/index.html', page(head(NEAR, { '@context': 'https://schema.org', '@graph': [Object.assign(webPage(NEAR), { breadcrumb: crumb('Fires near me', NEAR.path) })] }), nearMain()));
for (const p of INFO) write(p.path.slice(1) + 'index.html', page(head(p, { '@context': 'https://schema.org', '@graph': [Object.assign(webPage(p), { breadcrumb: crumb(p.h1, p.path) })] }), infoMain(p)));
// Fire pages, the published log (the next snapshot's starting point) and the app's id -> path map.
if (FIRES) {
  for (const p of FIRES.pages) write(p.path.slice(1) + 'index.html', p.html);
  write('data/fires.json', JSON.stringify(LOG));
  write('data/pages.json', JSON.stringify(FIRES.index));
}
for (const img of SHARES) { mkdirSync(dirname(join(OUT, img.file)), { recursive: true }); writeFileSync(join(OUT, img.file), img.png); }
// lastmod on the home and state pages is the time the facts they name last changed (snapshot.mjs); indexed fire
// pages carry the time their facts last changed.
const lastmod = (key) => { const c = changedAt(key); return c ? `<lastmod>${c}</lastmod>` : ''; };
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${ORIGIN}/</loc>${lastmod('HOME')}</url>
${STATES.map(st => `  <url><loc>${ORIGIN}${slug(st)}</loc>${lastmod(st.id)}</url>`).join('\n')}
${[NEAR.path, WARN.path, ...INFO.map(p => p.path)].map(p => `  <url><loc>${ORIGIN}${p}</loc></url>`).join('\n')}
${FIRES ? FIRES.sitemap.map(s => `  <url><loc>${ORIGIN}${s.path}</loc><lastmod>${s.lastmod}</lastmod></url>`).join('\n') : ''}
</urlset>
`.replace(/\n\n<\/urlset>/, '\n</urlset>'));
const nFire = FIRES ? Object.keys(FIRES.index).length : 0;
console.log(`Built dist/: index.html, fires-near-me, warnings, ${STATES.length} state pages, ${INFO.length} disclaimer page, ${nFire} fire pages (${FIRES ? FIRES.sitemap.length : 0} in the sitemap), ${SHARES.length} share images and sitemap.xml (assets v=${ASSET_V}).`);
