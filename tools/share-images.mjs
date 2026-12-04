// Share images (SEO audit L2): the 1200 x 630 picture that Facebook, X, LinkedIn, messaging apps and Google Discover
// show when someone shares a page. Used by tools/build.mjs on every run:
//   - one per state page and the home page: the state's outline (ABS, CC BY 4.0) with the last 24 hours' satellite
//     hotspots (Geoscience Australia DEA Hotspots, CC BY 4.0) and, for NSW and Queensland, the listed fires;
//   - one per indexed NSW or Queensland fire page: its name, nearest town and position.
// Platforms keep a copy of the picture for days, so a card never shows a warning level, carries the full date and time,
// and says "unofficial" and where to check. The URL carries a hash of the picture, so a new picture is fetched again.
//   node tools/share-images.mjs --brand   # rewrites public/assets/og-image.png, the fallback picture
// One dependency, @resvg/resvg-js (SVG to PNG). Text uses the system's fonts (Liberation and DejaVu on the CI runner).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = 1200, H = 630;
const OUTLINES = JSON.parse(readFileSync(join(ROOT, 'tools', 'data', 'states.json'), 'utf8')); // ABS ASGS 2021 states, simplified
const SERIF = "Newsreader, Georgia, 'Liberation Serif', 'DejaVu Serif', serif";
const SANS = "'Public Sans', 'Helvetica Neue', Helvetica, Arial, 'Liberation Sans', 'DejaVu Sans', sans-serif";
const C = { bg: '#1b1618', ink: '#f2ece7', ink2: '#c1b6b0', gold: '#f6c46a', land: '#2f2729', edge: '#5a4c4f', hot: '#ff7a1a', fire: '#ffe08a' };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Greedy word wrap by an average glyph width (em fraction), good enough for card titles.
function wrap(text, size, width, em, maxLines) {
  const per = Math.max(8, Math.floor(width / (size * em))), words = String(text).split(/\s+/), lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w; else if ((cur + ' ' + w).length <= per) cur += ' ' + w; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\W*\s*\S*$/, '') + '…'; }
  return lines;
}
// The largest title size (from 72 px down) whose wrap fits in the allowed lines. Bold serif runs about 0.6 em a glyph.
function fitTitle(text, width, maxLines) {
  for (let size = 72; size >= 40; size -= 4) {
    const lines = wrap(text, size, width, 0.6, 99);
    if (lines.length <= maxLines) return { size, lines };
  }
  return { size: 40, lines: wrap(text, 40, width, 0.6, maxLines) };
}

// The outline of one or more states, fitted into a box (equirectangular, x scaled by cos(latitude)).
// focus: the state whose outline sets the view (default: all of them). The ACT is drawn inside NSW, with room around it.
function mapPanel(states, box, dots, marker, focus) {
  if (focus === 'ACT' || (states.length === 1 && states[0] === 'ACT')) { states = ['NSW', 'ACT']; focus = 'ACT'; }
  const rings = states.flatMap(s => OUTLINES[s] || []);
  let x0 = 180, x1 = -180, y0 = 90, y1 = -90;
  for (const r of (focus ? OUTLINES[focus] : rings)) for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (focus === 'ACT') { x0 -= 0.45; x1 += 0.45; y0 -= 0.35; y1 += 0.35; }
  const k = Math.cos(((y0 + y1) / 2) * Math.PI / 180), sw = (x1 - x0) * k, sh = y1 - y0;
  const s = Math.min(box.w / sw, box.h / sh), ox = box.x + (box.w - sw * s) / 2, oy = box.y + (box.h - sh * s) / 2;
  const P = (x, y) => [ox + (x - x0) * k * s, oy + (y1 - y) * s];
  const inBox = ([x, y]) => x >= box.x - 4 && x <= box.x + box.w + 4 && y >= box.y - 4 && y <= box.y + box.h + 4;
  const path = rings.map(r => 'M' + r.map(([x, y]) => P(x, y).map(v => v.toFixed(1)).join(',')).join('L') + 'Z').join('');
  const hot = (dots.hot || []).map(([x, y]) => P(x, y)).filter(inBox).map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6"/>`).join('');
  const fires = (dots.fires || []).map(([x, y]) => P(x, y)).filter(inBox).map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6"/>`).join('');
  let mk = '';
  if (marker) {
    const [x, y] = P(marker[0], marker[1]);
    mk = `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="26" fill="${C.hot}" fill-opacity=".25"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="11" fill="${C.fire}" stroke="${C.bg}" stroke-width="3"/>`;
  }
  const focusPath = focus === 'ACT' ? `<path d="${OUTLINES.ACT.map(r => 'M' + r.map(([x, y]) => P(x, y).map(v => v.toFixed(1)).join(',')).join('L') + 'Z').join('')}" fill="#3d3235" stroke="${C.gold}" stroke-width="2.5" stroke-linejoin="round"/>` : '';
  return `<defs><clipPath id="mapclip"><rect x="${box.x - 10}" y="${box.y - 10}" width="${box.w + 20}" height="${box.h + 20}" rx="14"/></clipPath></defs>
<g clip-path="url(#mapclip)"><path d="${path}" fill="${C.land}" stroke="${C.edge}" stroke-width="2" stroke-linejoin="round"/>${focusPath}
<g fill="${C.hot}" fill-opacity=".8">${hot}</g><g fill="${C.fire}" stroke="${C.bg}" stroke-width="2">${fires}</g>${mk}</g>`;
}

const COL = 600; // left text column, x 80 to 680; the map sits at x 720 to 1140
function card({ kicker, title, lines, foot, states, dots, marker }) {
  const t = fitTitle(title, COL, 3);
  let y = 150 + t.size * 0.9;
  const titleSvg = t.lines.map((l, i) => `<text x="80" y="${(y + i * t.size * 1.08).toFixed(0)}" font-family="${SERIF}" font-weight="800" font-size="${t.size}" fill="${C.ink}">${esc(l)}</text>`).join('');
  y += (t.lines.length - 1) * t.size * 1.08 + 58;
  // Body lines (sans, about 0.47 em a glyph) fill the space down to y = 505, above the footer.
  const room = Math.max(1, Math.floor((505 - y) / 40) + 1);
  const all = lines.flatMap(l => wrap(l, 29, COL, 0.45, 3)), bodyLines = all.slice(0, room);
  if (all.length > room) bodyLines[room - 1] = bodyLines[room - 1].replace(/\W*\s*\S*$/, '') + '…';
  const body = bodyLines.map((l, i) => `<text x="80" y="${(y + i * 40).toFixed(0)}" font-family="${SANS}" font-size="29" fill="${C.ink2}">${esc(l)}</text>`).join('');
  const footSvg = wrap(foot, 21, 1040, 0.47, 2).map((l, i) => `<text x="80" y="${565 + i * 28}" font-family="${SANS}" font-size="21" fill="${C.ink2}">${esc(l)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="${C.bg}"/><rect width="${W}" height="10" fill="${C.gold}"/>
${states ? mapPanel(states, { x: 720, y: 60, w: 420, h: 430 }, dots || {}, marker) : ''}
<text x="80" y="105" font-family="${SERIF}" font-weight="800" font-size="28" letter-spacing="5" fill="${C.gold}">${esc(kicker.toUpperCase())}</text>
${titleSvg}${body}
<line x1="80" y1="530" x2="1120" y2="530" stroke="${C.edge}" stroke-width="1"/>
<text x="1120" y="512" text-anchor="end" font-family="${SANS}" font-weight="700" font-size="26" fill="${C.ink}">bushfiremap.com</text>
${footSvg}
</svg>`;
}

// Loading every system font for each picture is slow (about 80 ms a card), so load a known serif and sans pair when
// one is installed: Liberation on the Ubuntu CI runner, then DejaVu, then the macOS fonts; else all system fonts.
const FONT_SETS = [
  ['Liberation Sans', ['/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf']],
  ['DejaVu Sans', ['/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']],
  ['Arial', ['/System/Library/Fonts/Supplemental/Georgia Bold.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf']],
];
const FONTS = FONT_SETS.find(([, files]) => files.every(f => existsSync(f)));
const FONT_OPTS = FONTS ? { loadSystemFonts: false, fontFiles: FONTS[1], defaultFontFamily: FONTS[0] } : { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' };
const render = (svg) => new Resvg(svg, { fitTo: { mode: 'width', value: W }, font: FONT_OPTS }).render().asPng();

// Renders a card and returns { file, png, url }: file is the path under dist/, url carries the content hash.
export function shareImage(key, spec) {
  const png = render(card(spec));
  const file = `assets/share/${key}.png`;
  return { file, png, url: `/${file}?v=${createHash('sha1').update(png).digest('hex').slice(0, 10)}` };
}

if (process.argv.includes('--brand')) {
  const png = render(card({ kicker: 'Bushfire Map', title: 'Live bushfire map of Australia',
    lines: ['Fires and warnings from every state agency, with satellite hotspots.'],
    foot: 'Unofficial · In an emergency call 000', states: ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT'] }));
  writeFileSync(join(ROOT, 'public', 'assets', 'og-image.png'), png);
  console.log('wrote public/assets/og-image.png');
}
