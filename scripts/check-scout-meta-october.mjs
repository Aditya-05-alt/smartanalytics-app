/**
 * Pull Scout RV leads for October (A&L) and count Facebook/Meta.
 *   node scripts/check-scout-meta-october.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const FROM = '2026-10-01';
const TO = '2026-10-31';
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

function mapSourceMedium(lead) {
  const attr = lead.attribution || {};
  const sess = lead.session || {};
  let source = String(attr.utm_source || attr.lead_source || attr.source || sess.utm_source || '').trim();
  let medium = String(attr.utm_medium || sess.utm_medium || '').trim();
  if (!source || source.toLowerCase() === 'direct') {
    source = '(direct)';
    medium = '(none)';
  }
  if (/^facebook/i.test(source) || source.toLowerCase() === 'ig') {
    source = source.toLowerCase() === 'ig' ? 'ig' : 'facebook';
  }
  medium = medium || '(none)';
  return { source, medium };
}

function personHash(lead) {
  const who = String(
    lead.customer?.email_sha256 || lead.customer?.phone_sha256 || lead.id || ''
  ).toLowerCase();
  return crypto.createHash('sha256').update(who).digest('hex').slice(0, 16);
}

function utcDate(raw) {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw || '').slice(0, 10);
  return d.toISOString().slice(0, 10);
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const apiKey = env.SCOUT_RV_API_KEY;
const baseUrl = (env.SCOUT_RV_LEADS_URL || 'https://www.scout-rv.com/api/content-api/v1/leads')
  .replace(/\?.*$/, '')
  .replace(/\/$/, '');
if (!apiKey) {
  console.error('Missing SCOUT_RV_API_KEY');
  process.exit(1);
}

const all = [];
let offset = 0;
const limit = 250;
let total = 0;
for (let page = 0; page < 40; page++) {
  const url = new URL(baseUrl);
  url.searchParams.set('tenant', TENANT);
  url.searchParams.set('from', FROM);
  url.searchParams.set('to', TO);
  url.searchParams.set('offset', String(offset));
  url.searchParams.set('limit', String(limit));

  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    console.error('Non-JSON', res.status, text.slice(0, 400));
    process.exit(1);
  }
  if (!res.ok) {
    console.error('Scout API', res.status, text.slice(0, 500));
    process.exit(1);
  }
  if (json.success === false) {
    console.error('success=false', JSON.stringify(json).slice(0, 500));
    process.exit(1);
  }
  const data = json.data || {};
  total = Number(data.total ?? total);
  const batch = data.leads || [];
  all.push(...batch);
  if (!data.has_more || !batch.length) break;
  offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
}

const inOct = all.filter((l) => {
  const d = utcDate(l.created_at);
  return d >= FROM && d <= TO;
});

const mapped = inOct.map((l) => {
  const sm = mapSourceMedium(l);
  return { ...sm, id: l.id, created_at: l.created_at, date: utcDate(l.created_at), hash: personHash(l), raw: l };
});

const bySource = {};
for (const l of mapped) {
  const k = `${l.source} / ${l.medium}`;
  bySource[k] = (bySource[k] || 0) + 1;
}

const fb = mapped.filter((l) => l.source.toLowerCase().startsWith('facebook'));
const unique = new Set(fb.map((l) => l.hash));
const metaish = mapped.filter((l) => /^(facebook|meta|instagram|ig)$/i.test(l.source));

console.log(
  JSON.stringify(
    {
      tenant: TENANT,
      url: baseUrl,
      api_total_reported: total,
      rows_fetched: all.length,
      rows_october_utc: inOct.length,
      facebook_total: fb.length,
      facebook_unique_person: unique.size,
      facebook_cpc_total: fb.filter((l) => l.medium.toLowerCase() === 'cpc').length,
      facebook_cpc_unique: new Set(
        fb.filter((l) => l.medium.toLowerCase() === 'cpc').map((l) => l.hash)
      ).size,
      meta_facebook_ig_total: metaish.length,
      top_sources: Object.entries(bySource)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([source_medium, n]) => ({ source_medium, n })),
      sample_facebook: fb.slice(0, 5).map((l) => ({
        id: l.id,
        source: l.source,
        medium: l.medium,
        date_utc: l.date,
        created_at: l.created_at,
      })),
    },
    null,
    2
  )
);
