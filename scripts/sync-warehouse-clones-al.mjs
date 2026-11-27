/**
 * Smoke sync A&L Nov into smart_warehouse_meta / google / ga4.
 * Usage: node scripts/sync-warehouse-clones-al.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const QB = 'A&L RV Sales #10431';
const FROM = '2026-11-01';
const TO = new Date().toISOString().slice(0, 10);
const CHUNK = 500;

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

async function upsert(sb, table, rows, onConflict) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await sb.from(table).upsert(rows.slice(i, i + CHUNK), { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const wh = postgres(env.WAREHOUSE_URL, { prepare: false, ssl: 'require', max: 1 });
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

try {
  const map = await wh`
    select qb_customer_name, meta_ad_account_ids, google_customer_ids, ga4_property_ids
    from qb_client_mapping where is_active and qb_customer_name = ${QB} limit 1
  `;
  if (!map.length) throw new Error('mapping missing');
  const m = map[0];
  const metas = (m.meta_ad_account_ids || []).map(String);
  const googles = (m.google_customer_ids || []).map(String);
  const ga4s = (m.ga4_property_ids || []).map(String);
  console.log('mapping', { metas, googles, ga4s });

  const metaRaw = await wh`
    select meta_account_id::text, report_date::text, spend, impressions, clicks, reach, link_clicks
    from meta_ads_account_daily
    where meta_account_id::text in ${wh(metas)}
      and report_date >= ${FROM}::date and report_date <= ${TO}::date
  `;
  await upsert(
    sb,
    'smart_warehouse_meta',
    metaRaw.map((r) => ({
      qb_customer_name: QB,
      meta_account_id: String(r.meta_account_id),
      report_date: String(r.report_date).slice(0, 10),
      spend: Number(r.spend) || 0,
      impressions: Math.round(Number(r.impressions) || 0),
      clicks: Math.round(Number(r.clicks) || 0),
      reach: Math.round(Number(r.reach) || 0),
      link_clicks: Math.round(Number(r.link_clicks) || 0),
      synced_at: new Date().toISOString(),
    })),
    'meta_account_id,report_date',
  );
  console.log('meta rows', metaRaw.length);

  const gRaw = await wh`
    select a.customer_id::text as google_customer_id, c.campaign_id::text as campaign_id,
           c.campaign_name, c.campaign_type, s.report_date::text as report_date,
           s.cost, s.impressions, s.clicks, s.conversions, s.conversion_value, s.search_impression_share
    from google_ads_accounts a
    join google_ads_campaigns c on c.account_id = a.id
    join google_ads_campaign_stats s on s.campaign_id = c.id
    where a.customer_id::text in ${wh(googles)}
      and s.report_date >= ${FROM}::date and s.report_date <= ${TO}::date
  `;
  await upsert(
    sb,
    'smart_warehouse_google',
    gRaw.map((r) => ({
      qb_customer_name: QB,
      google_customer_id: String(r.google_customer_id),
      campaign_id: String(r.campaign_id),
      campaign_name: r.campaign_name ?? null,
      campaign_type: r.campaign_type ?? null,
      report_date: String(r.report_date).slice(0, 10),
      cost: Number(r.cost) || 0,
      impressions: Math.round(Number(r.impressions) || 0),
      clicks: Math.round(Number(r.clicks) || 0),
      conversions: Number(r.conversions) || 0,
      conversion_value: Number(r.conversion_value) || 0,
      search_impression_share: r.search_impression_share == null ? null : Number(r.search_impression_share),
      synced_at: new Date().toISOString(),
    })),
    'google_customer_id,campaign_id,report_date',
  );
  console.log('google rows', gRaw.length);

  const gaRaw = await wh`
    select property_id::text as ga4_property_id, report_date::text as report_date,
           coalesce(nullif(default_channel_group, ''), '(not set)') as default_channel_group,
           sessions, total_users, new_users, engaged_sessions, conversions, total_revenue
    from ga4_traffic_sources_daily
    where property_id::text in ${wh(ga4s)}
      and report_date >= ${FROM}::date and report_date <= ${TO}::date
  `;
  await upsert(
    sb,
    'smart_warehouse_ga4',
    gaRaw.map((r) => ({
      qb_customer_name: QB,
      ga4_property_id: String(r.ga4_property_id),
      report_date: String(r.report_date).slice(0, 10),
      default_channel_group: r.default_channel_group || '(not set)',
      sessions: Math.round(Number(r.sessions) || 0),
      total_users: Math.round(Number(r.total_users) || 0),
      new_users: Math.round(Number(r.new_users) || 0),
      engaged_sessions: Math.round(Number(r.engaged_sessions) || 0),
      conversions: Math.round(Number(r.conversions) || 0),
      total_revenue: Number(r.total_revenue) || 0,
      synced_at: new Date().toISOString(),
    })),
    'ga4_property_id,report_date,default_channel_group',
  );
  console.log('ga4 rows', gaRaw.length);
  console.log('ok');
} catch (e) {
  console.error('FAIL', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await wh.end({ timeout: 5 });
}
