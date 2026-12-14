#!/usr/bin/env node
// Writes public/data/towns.json: the place names drawn over the satellite map, one row per ABS Urban Centre and
// Locality (2021 census) with at least 200 people, as [name, lon, lat, population], capitals first, then biggest first. The app shows more
// of them the further you zoom in (see TownLabels in src/app.js); the capital cities are written into app.js itself so
// the first view needs no download.
// The census data only changes every five years, so the file is committed. Re-run when ABS publishes the 2026 UCLs:
//   node tools/towns.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public/data/towns.json');
const UCL = 'https://geo.abs.gov.au/arcgis/rest/services/Hosted/ASGS_2021_UCL_Pop/FeatureServer/0/query';
const MIN_POP = 200;

// Same clean-up as tidy() in src/app.js: 'Albury - Wodonga (Albury Part)' -> 'Albury', 'Clunes (L) (Vic.)' -> 'Clunes',
// 'Colo (Hawkesbury - NSW)' -> 'Colo', 'Perth (WA)' -> 'Perth'. Dual names like 'Gunbalanya (Oenpelli)' stay.
function tidy(s) {
  s = String(s || '').trim();
  const part = s.match(/ - .*\((.+) Part\)$/);
  if (part) s = part[1];
  return s.replace(/(\s*\((?:[^()]* - )?(?:L|NSW|Vic\.?|Qld|SA|WA|Tas\.?|NT|ACT|OT)\))+$/i, '').trim();
}

const rows = [];
for (let offset = 0; ; offset += 1000) {
  const q = new URLSearchParams({
    where: `persons_ur_2021 >= ${MIN_POP} AND ucl_name_2021 NOT LIKE 'Remainder%'`,
    outFields: 'ucl_name_2021,persons_ur_2021', returnGeometry: 'false', returnCentroid: 'true',
    orderByFields: 'persons_ur_2021 DESC', resultOffset: String(offset), resultRecordCount: '1000', f: 'json',
  });
  const res = await fetch(UCL + '?' + q);
  if (!res.ok) throw new Error('ABS UCL: HTTP ' + res.status);
  const j = await res.json();
  if (j.error) throw new Error('ABS UCL: ' + JSON.stringify(j.error));
  for (const f of j.features || []) {
    const a = f.attributes || {}, c = f.centroid;
    const name = tidy(a.ucl_name_2021);
    if (!name || !c || !isFinite(c.x) || !isFinite(c.y)) continue;
    rows.push([name, Math.round(c.x * 1000) / 1000, Math.round(c.y * 1000) / 1000, +a.persons_ur_2021]);
  }
  if (!j.exceededTransferLimit && (j.features || []).length < 1000) break;
}
// The eight capitals come first, marked with a fifth value of 1, and sit on their city centre rather than the centroid
// of the whole urban area (Sydney's is near Parramatta). src/app.js has the same eight rows as CAPITALS.
const CBD = { Sydney: [151.207, -33.868], Melbourne: [144.963, -37.814], Brisbane: [153.026, -27.469], Perth: [115.861, -31.952],
  Adelaide: [138.601, -34.929], Canberra: [149.128, -35.282], Hobart: [147.327, -42.882], Darwin: [130.842, -12.463] };
for (const r of rows) if (CBD[r[0]] && r[3] > 100000) { r[1] = CBD[r[0]][0]; r[2] = CBD[r[0]][1]; r.push(1); }
rows.sort((a, b) => (b[4] || 0) - (a[4] || 0) || b[3] - a[3]);
if (rows.filter(r => r[4]).length !== 8) throw new Error('ABS UCL: expected the eight capital cities');
if (rows.length < 1000) throw new Error('ABS UCL: only ' + rows.length + ' towns came back; not writing the file');
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, '[\n' + rows.map(r => JSON.stringify(r)).join(',\n') + '\n]\n');
console.log('towns.json: ' + rows.length + ' towns of ' + MIN_POP + '+ people');
