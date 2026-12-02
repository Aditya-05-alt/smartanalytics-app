/**
 * Compare October Meta campaign-daily vs account-daily (warehouse) and Media Cost DB.
 * Usage: node scripts/check-oct-meta-campaign-level.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const FROM = '2026-10-01';
const TO = '2026-10-31';
const CLIENT = '8c97c60a-a3ab-417e-95c9-c50994646e67';
const QB = 'A&L RV Sales #10431';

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

  const camp = await wh`
    select count(*)::int as n,
           coalesce(sum(s.spend),0)::float8 as spend,
           count(distinct c.campaign_id)::int as campaigns,
           coalesce(sum(coalesce(s.leads,0)),0)::float8 as meta_leads
    from meta_ads_campaign_stats s
    join meta_ads_campaigns c on c.id = s.campaign_id
    join meta_ads_accounts a on a.id = c.account_id
    where a.account_id::text in ${wh(metas)}
      and s.report_date >= ${FROM}::date
      and s.report_date <= ${TO}::date
  `;

  const acct = await wh`
    select count(*)::int as n, coalesce(sum(spend),0)::float8 as spend
    from meta_ads_account_daily
    where meta_account_id::text in ${wh(metas)}
      and report_date >= ${FROM}::date
      and report_date <= ${TO}::date
  `;

  const top = await wh`
    select c.campaign_id::text as campaign_id,
           coalesce(nullif(c.campaign_name,''),'') as campaign_name,
           sum(s.spend)::float8 as spend,
           sum(coalesce(s.leads,0))::float8 as meta_leads
    from meta_ads_campaign_stats s
    join meta_ads_campaigns c on c.id = s.campaign_id
    join meta_ads_accounts a on a.id = c.account_id
    where a.account_id::text in ${wh(metas)}
      and s.report_date >= ${FROM}::date
      and s.report_date <= ${TO}::date
    group by 1,2
    order by spend desc nulls last
    limit 15
  `;

  const { data: db, error } = await sb
    .from('wheeler_reports_ad_stats')
    .select('campaign_id,campaign_name,cost,platform_leads,source,date_from')
    .eq('client_id', CLIENT)
    .eq('platform', 'meta')
    .gte('date_from', FROM)
    .lte('date_from', TO);
  if (error) throw new Error(error.message);

  const by = {};
  let spend = 0;
  for (const r of db || []) {
    spend += Number(r.cost) || 0;
    const k = r.campaign_id;
    by[k] = by[k] || { campaign_id: k, name: r.campaign_name, n: 0, cost: 0, pl: 0 };
    by[k].n += 1;
    by[k].cost += Number(r.cost) || 0;
    by[k].pl += Number(r.platform_leads) || 0;
  }

  const { data: leads } = await sb
    .from('wheeler_reports_leads')
    .select('external_id,person_hash,lead_date,source,medium,campaign,lead_type,store_id')
    .eq('client_id', CLIENT)
    .gte('lead_date', FROM)
    .lte('lead_date', TO)
    .ilike('source', 'facebook%');

  const uniq = new Map();
  for (const l of leads || []) {
    const key = String(l.person_hash || '').trim() || l.external_id;
    const prev = uniq.get(key);
    if (!prev || l.lead_date < prev.lead_date || (l.lead_date === prev.lead_date && l.external_id < prev.external_id)) {
      uniq.set(key, l);
    }
  }
  const uniqueLeads = [...uniq.values()];
  const campCounts = {};
  for (const l of uniqueLeads) {
    const c = String(l.campaign || '').trim() || '(blank)';
    campCounts[c] = (campCounts[c] || 0) + 1;
  }

  console.log(JSON.stringify({
    warehouse: {
      accounts: metas,
      campaign_daily: camp[0],
      account_daily: acct[0],
      top_campaigns: top,
    },
    db: {
      rows: (db || []).length,
      spend: Number(spend.toFixed(2)),
      campaigns: Object.values(by).sort((a, b) => b.cost - a.cost).slice(0, 15),
    },
    scout_fb_unique: {
      total: uniqueLeads.length,
      by_utm_campaign: Object.entries(campCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([campaign, n]) => ({ campaign, n })),
    },
  }, null, 2));
} finally {
  await wh.end({ timeout: 5 });
}
