import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
const env = loadEnv(path.join(ROOT, '.env.local'));
const url = 'https://www.scout-rv.com/api/content-api/v1/sales?tenant=al-rv-sales&from=2026-10-01&to=2026-10-31&limit=3&offset=0';
const res = await fetch(url, {
  headers: { Authorization: `Bearer ${env.SCOUT_RV_API_KEY}`, Accept: 'application/json' },
});
const json = await res.json();
const data = json.data || {};
const candidates = ['sales', 'deals', 'items', 'results', 'rows'];
const found = {};
for (const k of candidates) found[k] = Array.isArray(data[k]) ? data[k].length : null;
console.log(JSON.stringify({
  status: res.status,
  topKeys: Object.keys(json),
  dataKeys: Object.keys(data),
  total: data.total,
  arrayLens: found,
  preview: JSON.stringify(json).slice(0, 2000),
}, null, 2));
