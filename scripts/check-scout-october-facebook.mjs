/**
 * Scout-only October Facebook check (no warehouse).
 *   node scripts/check-scout-october-facebook.mjs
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
  return { source, medium: medium || '(none)' };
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

const all = [];
let offset = 0;
const limit = 250;
let reportedTotal = 0;
for (let page = 0; page < 40; page++) {
  const url = new URL(baseUrl);
  url.searchParams.set('tenant', TENANT);
  url.searchParams.set('from', FROM);
  url.searchParams.set('to', TO);
  url.searchParams.set('offset', String(offset));
  url.searchParams.set('limit', String(limit));
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
  });
  const json = await res.json();
  if (!res.ok || json.success === false) {
    console.error('Scout leads error', res.status, JSON.stringify(json).slice(0, 400));
    process.exit(1);
  }
  const data = json.data || {};
  reportedTotal = Number(data.total ?? reportedTotal);
  const batch = data.leads || [];
  all.push(...batch);
  if (!data.has_more || !batch.length) break;
  offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
}

const inOct = all.filter((l) => {
  const d = utcDate(l.created_at);
  return d >= FROM && d <= TO;
});
const mapped = inOct.map((l) => ({ ...mapSourceMedium(l), id: l.id, hash: personHash(l), created_at: l.created_at }));
const fb = mapped.filter((l) => l.source.toLowerCase().startsWith('facebook'));
const unique = new Set(fb.map((l) => l.hash));

const sample = inOct[0] || null;
const spendLikeKeys = sample
  ? Object.keys(sample).filter((k) => /spend|cost|budget|ad_spend|revenue/i.test(k))
  : [];

// Probe common Scout ads endpoints (expect 404 if leads-only API)
const probes = [
  '/api/content-api/v1/ads',
  '/api/content-api/v1/meta',
  '/api/content-api/v1/facebook',
  '/api/content-api/v1/spend',
  '/api/content-api/v1/campaigns',
];
const probeResults = [];
for (const p of probes) {
  const u = `https://www.scout-rv.com${p}?tenant=${TENANT}&from=${FROM}&to=${TO}`;
  try {
    const res = await fetch(u, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    const text = await res.text();
    probeResults.push({
      path: p,
      status: res.status,
      body_preview: text.slice(0, 120).replace(/\s+/g, ' '),
    });
  } catch (e) {
    probeResults.push({ path: p, error: e.message });
  }
}

console.log(
  JSON.stringify(
    {
      scout_leads_api: baseUrl,
      october: {
        total_leads: inOct.length,
        facebook_total: fb.length,
        facebook_unique: unique.size,
        facebook_cpc: fb.filter((l) => l.medium.toLowerCase() === 'cpc').length,
        facebook_cpc_unique: new Set(
          fb.filter((l) => l.medium.toLowerCase() === 'cpc').map((l) => l.hash)
        ).size,
      },
      spend_fields_on_lead_object: spendLikeKeys,
      note:
        spendLikeKeys.length === 0
          ? 'Scout leads API has Facebook LEADS only — no ad spend/cost fields on lead records.'
          : 'Found spend-like fields on lead object',
      ads_endpoint_probes: probeResults,
    },
    null,
    2
  )
);
