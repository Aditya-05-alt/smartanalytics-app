/**
 * Does Media Cost unique-then-filter-FB match Scout unique=true FB?
 * And what matches UI 36 / sheet store all-fills?
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const TENANT = 'al-rv-sales';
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
const headers = { Authorization: `Bearer ${env.SCOUT_RV_API_KEY}`, Accept: 'application/json' };

async function fetchAll(from, to, extra = {}) {
  const all = [];
  let offset = 0;
  for (let i = 0; i < 40; i++) {
    const url = new URL('https://www.scout-rv.com/api/content-api/v1/leads');
    url.searchParams.set('tenant', TENANT);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.set('limit', '1000');
    url.searchParams.set('offset', String(offset));
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, String(v));
    const res = await fetch(url, { headers });
    const json = await res.json();
    const data = json.data || {};
    const batch = data.leads || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }
  return all;
}

function normSource(l) {
  const a = l.attribution || {};
  const s = l.session || {};
  let source = String(a.source || a.lead_source || a.utm_source || s.utm_source || '').trim();
  const low = source.toLowerCase().replace(/\+$/, '').trim();
  if (!source || low === 'direct') return { source: '(direct)', medium: '(none)' };
  if (low === 'ig' || low.startsWith('facebook') || low === 'meta' || low === 'fb') source = 'facebook';
  const medium = String(a.utm_medium || s.utm_medium || '').trim() || '(none)';
  return { source, medium };
}

function isFb(l) {
  return normSource(l).source === 'facebook';
}

function emailKey(l) {
  return String(l.customer?.email_sha256 || '').trim().toLowerCase() || null;
}

function uniqueByEmail(rows) {
  // Scout: one row per email; no-email rows kept individually by id
  const best = new Map();
  for (const l of rows) {
    const key = emailKey(l) || `id:${l.id}`;
    const prev = best.get(key);
    const d = String(l.created_at);
    if (!prev || d < String(prev.created_at) || (d === String(prev.created_at) && l.id < prev.id)) best.set(key, l);
  }
  return [...best.values()];
}

function byStore(rows) {
  const o = {};
  for (const l of rows) {
    const s = l.store?.name || 'Unassigned';
    o[s] = (o[s] || 0) + 1;
  }
  return o;
}

const from = '2026-10-01';
const to = '2026-10-31';
const all = await fetchAll(from, to);
const uniqApi = await fetchAll(from, to, { unique: 'true' });

const mapped = all.map((l) => ({ ...l, ...normSource(l) }));
const globalUniq = uniqueByEmail(mapped);
const fbAfterGlobal = globalUniq.filter((l) => l.source === 'facebook');
const fbFirst = mapped.filter((l) => l.source === 'facebook');
const fbThenUniq = uniqueByEmail(fbFirst);

console.log(JSON.stringify({
  october: {
    all_facebook_fills: fbFirst.length,
    unique_global_then_facebook: fbAfterGlobal.length,
    unique_global_then_facebook_by_store: byStore(fbAfterGlobal),
    unique_within_facebook: fbThenUniq.length,
    unique_within_facebook_by_store: byStore(fbThenUniq),
    scout_unique_true_then_facebook: uniqApi.filter(isFb).length,
    scout_unique_true_fb_by_store: byStore(uniqApi.filter(isFb)),
    ui_target: 36,
    sheet_all: 45,
  },
}, null, 2));
