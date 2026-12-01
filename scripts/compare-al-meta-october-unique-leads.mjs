/**
 * October Meta/Facebook leads: warehouse platform leads + Media Cost unique FB leads.
 *   node scripts/compare-al-meta-october-unique-leads.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const FROM = '2026-10-01';
const TO = '2026-10-31';
const QB = 'A&L RV Sales #10431';
const CLIENT = '8c97c60a-a3ab-417e-95c9-c50994646e67';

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
const wh = postgres(env.WAREHOUSE_URL, { prepare: false, ssl: 'require', max: 1 });
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

try {
  const map = await wh`
    select meta_ad_account_ids from qb_client_mapping
    where is_active and qb_customer_name = ${QB} limit 1
  `;
  const metas = (map[0]?.meta_ad_account_ids || []).map(String);

  const tables = await wh`
    select table_name from information_schema.tables
    where table_schema = 'public'
      and (table_name ilike '%meta%' or table_name ilike '%lead%')
    order by 1
  `;

  const acctCols = await wh`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'meta_ads_account_daily'
    order by ordinal_position
  `;
  const campStatCols = await wh`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'meta_ads_campaign_stats'
    order by ordinal_position
  `;

  const camp = await wh`
    select coalesce(sum(s.leads), 0)::float8 as leads_sum,
           coalesce(sum(s.spend), 0)::float8 as spend,
           count(*)::int as rows,
           count(*) filter (where coalesce(s.leads, 0) > 0)::int as rows_with_leads
    from meta_ads_campaign_stats s
    join meta_ads_campaigns c on c.id = s.campaign_id
    join meta_ads_accounts a on a.id = c.account_id
    where a.account_id::text in ${wh(metas)}
      and s.report_date >= ${FROM}::date
      and s.report_date <= ${TO}::date
  `;

  let accountLeads = null;
  let accountLeadsErr = null;
  try {
    const a = await wh`
      select coalesce(sum(leads), 0)::float8 as leads_sum
      from meta_ads_account_daily
      where meta_account_id::text in ${wh(metas)}
        and report_date >= ${FROM}::date
        and report_date <= ${TO}::date
    `;
    accountLeads = a[0]?.leads_sum;
  } catch (e) {
    accountLeadsErr = e.message;
  }

  // Look for other lead-like columns on campaign stats
  const leadish = campStatCols
    .map((r) => r.column_name)
    .filter((c) => /lead|result|conversion|action/i.test(c));

  // Media Cost DB ad_stats platform_leads + FB website leads unique
  const { data: ads } = await sb
    .from('wheeler_reports_ad_stats')
    .select('platform_leads, cost')
    .eq('client_id', CLIENT)
    .eq('platform', 'meta')
    .gte('date_from', FROM)
    .lte('date_from', TO);

  const { data: leads } = await sb
    .from('wheeler_reports_leads')
    .select('source, medium, person_hash, external_id, lead_date')
    .eq('client_id', CLIENT)
    .gte('lead_date', FROM)
    .lte('lead_date', TO);

  const fb = (leads || []).filter((l) =>
    String(l.source || '')
      .trim()
      .toLowerCase()
      .startsWith('facebook')
  );
  const uniquePerson = new Set(fb.map((l) => l.person_hash).filter(Boolean));
  const uniqueExt = new Set(fb.map((l) => l.external_id).filter(Boolean));
  const paidFb = fb.filter((l) => String(l.medium || '').toLowerCase() === 'cpc');
  const uniquePaidPerson = new Set(paidFb.map((l) => l.person_hash).filter(Boolean));

  console.log(
    JSON.stringify(
      {
        range: { from: FROM, to: TO },
        warehouse: {
          accounts: metas,
          meta_related_tables: tables.map((t) => t.table_name),
          account_daily_columns: acctCols.map((c) => c.column_name),
          campaign_stats_leadish_columns: leadish,
          campaign_stats: {
            spend: Number(camp[0]?.spend || 0),
            leads_sum: Number(camp[0]?.leads_sum || 0),
            rows: camp[0]?.rows,
            rows_with_leads: camp[0]?.rows_with_leads,
            note: 'Warehouse Meta does not expose a unique-lead metric — only sum(leads) on campaign_stats (0 for Oct).',
          },
          account_daily_leads_sum: accountLeads,
          account_daily_leads_error: accountLeadsErr,
        },
        media_cost_db: {
          meta_ad_stats_platform_leads_sum: Math.round(
            (ads || []).reduce((s, r) => s + (Number(r.platform_leads) || 0), 0)
          ),
          facebook_form_leads_total: fb.length,
          facebook_form_leads_unique_person_hash: uniquePerson.size,
          facebook_form_leads_unique_external_id: uniqueExt.size,
          facebook_cpc_total: paidFb.length,
          facebook_cpc_unique_person_hash: uniquePaidPerson.size,
        },
      },
      null,
      2
    )
  );
} catch (e) {
  console.error('FAIL', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await wh.end({ timeout: 5 });
}
