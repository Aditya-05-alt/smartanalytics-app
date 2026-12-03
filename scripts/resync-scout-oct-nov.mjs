/**
 * Re-sync A&L Scout leads for Oct + Nov using corrected API mapping:
 * - attribution.source first (docs)
 * - facebook / ig / facebook+ → facebook
 * - person_hash = email_sha256 (Scout unique=true key)
 * - limit 1000 + next_offset paging
 *
 * Usage: node scripts/resync-scout-oct-nov.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const CLIENT = '8c97c60a-a3ab-417e-95c9-c50994646e67';
const TENANT = 'al-rv-sales';
const RANGES = [
  ['2026-10-01', '2026-10-31'],
  ['2026-11-01', '2026-11-30'],
];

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

function utcDate(raw) {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw || '').slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function locationKeys(store) {
  if (!store) return [];
  return [store.name, store.city, store.slug, store.id]
    .map((x) => String(x || '').trim().toLowerCase())
    .filter(Boolean);
}

function scoutPersonHash(lead) {
  const email = String(lead.customer?.email_sha256 || '').trim().toLowerCase();
  if (email) return email;
  const phone = String(lead.customer?.phone_sha256 || '').trim().toLowerCase();
  if (phone) return `phone:${phone}`;
  const visitor = String(lead.visitor_id || '').trim();
  if (visitor) return `visitor:${visitor}`;
  return `id:${String(lead.id || '').trim()}`;
}

function scoutSourceMedium(lead) {
  const attr = lead.attribution || {};
  const sess = lead.session || {};
  let source = String(attr.source || attr.lead_source || attr.utm_source || sess.traffic_source || sess.utm_source || '').trim();
  let medium = String(attr.utm_medium || sess.utm_medium || '').trim();
  if (!source || source.toLowerCase() === 'direct') {
    source = '(direct)';
    medium = '(none)';
  }
  const low = source.toLowerCase().replace(/\+$/, '').trim();
  if (low === 'ig' || low === 'meta' || low === 'fb' || low.startsWith('facebook')) source = 'facebook';
  return { source, medium: medium || '(none)' };
}

async function fetchScout(baseUrl, apiKey, from, to) {
  const all = [];
  let offset = 0;
  let total = 0;
  for (let page = 0; page < 40; page++) {
    const url = new URL(baseUrl);
    url.searchParams.set('tenant', TENANT);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.set('limit', '1000');
    url.searchParams.set('offset', String(offset));
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    const json = await res.json();
    if (!res.ok || json.success === false) {
      throw new Error(`Scout ${from}-${to}: ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
    }
    const data = json.data || {};
    total = Number(data.total ?? total);
    const batch = data.leads || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }
  return { leads: all, total };
}

function mapLead(lead, byLocation, from, to) {
  const id = String(lead.id || '').trim();
  const t = lead.created_at ? new Date(lead.created_at) : null;
  if (!id || !t || Number.isNaN(t.getTime())) return null;
  const lead_date = utcDate(lead.created_at);
  if (lead_date < from || lead_date > to) return null;

  const keys = locationKeys(lead.store);
  let store_id = null;
  for (const k of keys) {
    if (byLocation.has(k)) {
      store_id = byLocation.get(k);
      break;
    }
  }

  const { source, medium } = scoutSourceMedium(lead);
  const attr = lead.attribution || {};
  const sess = lead.session || {};
  let campaign = String(attr.utm_campaign || sess.utm_campaign || '').trim();
  const detail = String(attr.lead_source_detail || '').split('/');
  if (source === 'google' && medium.toLowerCase() === 'cpc' && /^\d+$/.test(detail[2] || '')) campaign = detail[2];
  if (source === 'google' && medium.toLowerCase() === 'organic' && (detail[2] || '').startsWith('google_my_business')) campaign = detail[2];
  if (!campaign && attr.click_ids?.gad_campaignid) campaign = String(attr.click_ids.gad_campaignid);

  return {
    client_id: CLIENT,
    external_id: id,
    store_id,
    lead_date,
    created_at_utc: t.toISOString(),
    source,
    medium,
    campaign,
    lead_type: String(lead.lead_type || '').trim(),
    form: String(lead.form_name || '').trim(),
    contact_name: '',
    person_hash: scoutPersonHash(lead),
    imported_at: new Date().toISOString(),
  };
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const apiKey = env.SCOUT_RV_API_KEY;
const baseUrl = (env.SCOUT_RV_LEADS_URL || 'https://www.scout-rv.com/api/content-api/v1/leads')
  .replace(/\?.*$/, '')
  .replace(/\/$/, '');
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data: stores, error: storeErr } = await sb
  .from('wheeler_reports_stores')
  .select('id,name,lead_locations')
  .eq('client_id', CLIENT);
if (storeErr) throw new Error(storeErr.message);

const byLocation = new Map();
for (const s of stores || []) {
  for (const loc of s.lead_locations || []) {
    byLocation.set(String(loc).trim().toLowerCase(), s.id);
  }
  byLocation.set(String(s.name || '').trim().toLowerCase(), s.id);
}

const results = [];

for (const [from, to] of RANGES) {
  console.error(`Fetching Scout ${from}..${to}...`);
  const { leads: raw, total } = await fetchScout(baseUrl, apiKey, from, to);
  const mapped = [];
  let bad = 0;
  for (const r of raw) {
    const row = mapLead(r, byLocation, from, to);
    if (row) mapped.push(row);
    else bad += 1;
  }

  const scoutIds = new Set(mapped.map((l) => l.external_id));

  for (let i = 0; i < mapped.length; i += 500) {
    const chunk = mapped.slice(i, i + 500);
    const { error } = await sb.from('wheeler_reports_leads').upsert(chunk, { onConflict: 'client_id,external_id' });
    if (error) throw new Error(`${from} upsert: ${error.message}`);
  }

  const { data: existing, error: existErr } = await sb
    .from('wheeler_reports_leads')
    .select('external_id')
    .eq('client_id', CLIENT)
    .gte('lead_date', from)
    .lte('lead_date', to);
  if (existErr) throw new Error(existErr.message);
  const orphans = (existing || []).map((r) => r.external_id).filter((id) => id && !scoutIds.has(id));
  let removed = 0;
  for (let i = 0; i < orphans.length; i += 200) {
    const chunk = orphans.slice(i, i + 200);
    const { error, count } = await sb
      .from('wheeler_reports_leads')
      .delete({ count: 'exact' })
      .eq('client_id', CLIENT)
      .in('external_id', chunk);
    if (error) throw new Error(error.message);
    removed += count ?? chunk.length;
  }

  const fbAll = mapped.filter((l) => l.source === 'facebook');
  const uniq = new Map();
  for (const l of fbAll) {
    const prev = uniq.get(l.person_hash);
    if (!prev || l.lead_date < prev.lead_date || (l.lead_date === prev.lead_date && l.external_id < prev.external_id)) {
      uniq.set(l.person_hash, l);
    }
  }

  const now = new Date().toISOString();
  const { data: run } = await sb
    .from('wheeler_reports_sync_runs')
    .insert({ client_id: CLIENT, kind: 'scout_leads' })
    .select('id')
    .single();
  if (run?.id) {
    await sb
      .from('wheeler_reports_sync_runs')
      .update({
        status: 'ok',
        finished_at: now,
        rows: mapped.length,
        message: `Docs-aligned Scout resync ${from}..${to}: API ${total}, saved ${mapped.length}, removed ${removed}, FB all ${fbAll.length} unique ${uniq.size}`,
      })
      .eq('id', run.id);
  }

  results.push({
    from,
    to,
    api_total: total,
    saved: mapped.length,
    removed_orphans: removed,
    bad_or_outside: bad,
    facebook_all: fbAll.length,
    facebook_unique: uniq.size,
  });
}

console.log(JSON.stringify({ ok: true, results }, null, 2));
