/**
 * Compare A&L Media Cost October Facebook/Meta:
 *   DB (wheeler_reports_ad_stats) vs warehouse Meta tables (live pull).
 *
 *   node scripts/compare-al-meta-october.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const FROM = '2026-10-01';
const TO = '2026-10-31';
const CLIENT = {
  slug: 'al-rv-sales',
  clientId: '8c97c60a-a3ab-417e-95c9-c50994646e67',
  qb: 'A&L RV Sales #10431',
};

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

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function sum(rows, fn) {
  return rows.reduce((a, r) => a + (Number(fn(r)) || 0), 0);
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const wh = postgres(env.WAREHOUSE_URL, { prepare: false, ssl: 'require', max: 1 });
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

try {
  console.log(`Client: ${CLIENT.slug} (${CLIENT.qb})`);
  console.log(`Range: ${FROM} → ${TO}\n`);

  // ----- DB -----
  const { data: dbMeta, error: dbErr } = await sb
    .from('wheeler_reports_ad_stats')
    .select(
      'date_from,date_to,campaign_id,campaign_name,cost,impressions,clicks,platform_leads,source,store_id'
    )
    .eq('client_id', CLIENT.clientId)
    .eq('platform', 'meta')
    .gte('date_from', FROM)
    .lte('date_from', TO);
  if (dbErr) throw new Error(dbErr.message);

  const dbRows = dbMeta || [];
  const dbByDay = new Map();
  for (const r of dbRows) {
    const d = String(r.date_from).slice(0, 10);
    const prev = dbByDay.get(d) || {
      spend: 0,
      impressions: 0,
      clicks: 0,
      platform_leads: 0,
      rows: 0,
    };
    prev.spend += Number(r.cost) || 0;
    prev.impressions += Number(r.impressions) || 0;
    prev.clicks += Number(r.clicks) || 0;
    prev.platform_leads += Number(r.platform_leads) || 0;
    prev.rows += 1;
    dbByDay.set(d, prev);
  }

  console.log('=== MEDIA COST DB (wheeler_reports_ad_stats meta) ===');
  console.log(
    JSON.stringify(
      {
        rows: dbRows.length,
        days: dbByDay.size,
        spend: round2(sum(dbRows, (r) => r.cost)),
        impressions: Math.round(sum(dbRows, (r) => r.impressions)),
        clicks: Math.round(sum(dbRows, (r) => r.clicks)),
        platform_leads: Math.round(sum(dbRows, (r) => r.platform_leads)),
        sources: [...new Set(dbRows.map((r) => r.source || ''))],
        campaigns: [...new Set(dbRows.map((r) => r.campaign_name).filter(Boolean))].slice(0, 10),
      },
      null,
      2
    )
  );

  const { data: leads, error: lErr } = await sb
    .from('wheeler_reports_leads')
    .select('source, medium')
    .eq('client_id', CLIENT.clientId)
    .gte('lead_date', FROM)
    .lte('lead_date', TO);
  if (lErr) throw new Error(lErr.message);
  const fbLeads = (leads || []).filter((l) =>
    String(l.source || '')
      .trim()
      .toLowerCase()
      .startsWith('facebook')
  );
  const fbBy = {};
  for (const l of fbLeads) {
    const k = `${l.source} / ${l.medium}`;
    fbBy[k] = (fbBy[k] || 0) + 1;
  }
  console.log('\n=== MEDIA COST DB Facebook form leads ===');
  console.log(JSON.stringify({ facebook_leads: fbLeads.length, by_source_medium: fbBy }, null, 2));

  // ----- Warehouse -----
  const map = await wh`
    select qb_customer_name, meta_ad_account_ids
    from qb_client_mapping where is_active and qb_customer_name = ${CLIENT.qb} limit 1
  `;
  if (!map.length) throw new Error(`No warehouse mapping for ${CLIENT.qb}`);
  const metas = (map[0].meta_ad_account_ids || []).map(String);
  console.log('\n=== WAREHOUSE META (live) ===');
  console.log('accounts:', metas.join(', ') || '(none)');

  const campaignRows = await wh`
    select s.report_date::text as report_date,
           c.campaign_id::text as campaign_id,
           coalesce(nullif(c.campaign_name, ''), 'Meta campaign ' || c.campaign_id::text) as campaign_name,
           coalesce(s.spend, 0)::float8 as spend,
           coalesce(s.impressions, 0)::float8 as impressions,
           coalesce(s.link_clicks, s.clicks, 0)::float8 as clicks,
           coalesce(s.leads, 0)::float8 as meta_leads
    from meta_ads_campaign_stats s
    join meta_ads_campaigns c on c.id = s.campaign_id
    join meta_ads_accounts a on a.id = c.account_id
    where a.account_id::text in ${wh(metas)}
      and s.report_date >= ${FROM}::date
      and s.report_date <= ${TO}::date
      and (
        coalesce(s.spend, 0) > 0
        or coalesce(s.impressions, 0) > 0
        or coalesce(s.clicks, 0) > 0
        or coalesce(s.link_clicks, 0) > 0
        or coalesce(s.leads, 0) > 0
      )
    order by s.report_date, c.campaign_id
  `;

  const accountRows = await wh`
    select d.report_date::text as report_date,
           d.meta_account_id::text as meta_account_id,
           coalesce(d.spend, 0)::float8 as spend,
           coalesce(d.impressions, 0)::float8 as impressions,
           coalesce(d.link_clicks, 0)::float8 as link_clicks
    from meta_ads_account_daily d
    where d.meta_account_id::text in ${wh(metas)}
      and d.report_date >= ${FROM}::date
      and d.report_date <= ${TO}::date
    order by d.report_date, d.meta_account_id
  `;

  console.log(
    JSON.stringify(
      {
        campaign_level: {
          rows: campaignRows.length,
          days: new Set(campaignRows.map((r) => String(r.report_date).slice(0, 10))).size,
          spend: round2(sum(campaignRows, (r) => r.spend)),
          impressions: Math.round(sum(campaignRows, (r) => r.impressions)),
          clicks: Math.round(sum(campaignRows, (r) => r.clicks)),
          platform_leads: Math.round(sum(campaignRows, (r) => r.meta_leads)),
        },
        account_daily: {
          rows: accountRows.length,
          days: new Set(accountRows.map((r) => String(r.report_date).slice(0, 10))).size,
          spend: round2(sum(accountRows, (r) => r.spend)),
          impressions: Math.round(sum(accountRows, (r) => r.impressions)),
          clicks: Math.round(sum(accountRows, (r) => r.link_clicks)),
          platform_leads: null,
        },
      },
      null,
      2
    )
  );

  // Prefer campaign if present (same as app), else account-daily
  const apiLevel = campaignRows.length ? 'campaign' : 'account';
  const apiRows = campaignRows.length
    ? campaignRows.map((r) => ({
        date: String(r.report_date).slice(0, 10),
        spend: Number(r.spend) || 0,
        impressions: Number(r.impressions) || 0,
        clicks: Number(r.clicks) || 0,
        platform_leads: Number(r.meta_leads) || 0,
      }))
    : accountRows.map((r) => ({
        date: String(r.report_date).slice(0, 10),
        spend: Number(r.spend) || 0,
        impressions: Number(r.impressions) || 0,
        clicks: Number(r.link_clicks) || 0,
        platform_leads: 0,
      }));

  const apiByDay = new Map();
  for (const r of apiRows) {
    const prev = apiByDay.get(r.date) || {
      spend: 0,
      impressions: 0,
      clicks: 0,
      platform_leads: 0,
    };
    prev.spend += r.spend;
    prev.impressions += r.impressions;
    prev.clicks += r.clicks;
    prev.platform_leads += r.platform_leads;
    apiByDay.set(r.date, prev);
  }

  const dbSpend = round2(sum(dbRows, (r) => r.cost));
  const apiSpend = round2(sum(apiRows, (r) => r.spend));
  const dbImp = Math.round(sum(dbRows, (r) => r.impressions));
  const apiImp = Math.round(sum(apiRows, (r) => r.impressions));
  const dbClk = Math.round(sum(dbRows, (r) => r.clicks));
  const apiClk = Math.round(sum(apiRows, (r) => r.clicks));
  const dbPl = Math.round(sum(dbRows, (r) => r.platform_leads));
  const apiPl = Math.round(sum(apiRows, (r) => r.platform_leads));

  console.log(`\n=== COMPARE DB vs WAREHOUSE (${apiLevel}) ===`);
  console.log(
    JSON.stringify(
      {
        spend: { db: dbSpend, warehouse: apiSpend, delta: round2(dbSpend - apiSpend) },
        impressions: { db: dbImp, warehouse: apiImp, delta: dbImp - apiImp },
        clicks: { db: dbClk, warehouse: apiClk, delta: dbClk - apiClk },
        platform_leads: { db: dbPl, warehouse: apiPl, delta: dbPl - apiPl },
        rows: { db: dbRows.length, warehouse: apiRows.length },
        days: { db: dbByDay.size, warehouse: apiByDay.size },
        facebook_form_leads_db: fbLeads.length,
        warehouse_providing_october: apiRows.length > 0,
      },
      null,
      2
    )
  );

  const allDays = [...new Set([...dbByDay.keys(), ...apiByDay.keys()])].sort();
  const mismatches = [];
  for (const d of allDays) {
    const a = round2(dbByDay.get(d)?.spend || 0);
    const b = round2(apiByDay.get(d)?.spend || 0);
    if (Math.abs(a - b) > 0.02) {
      mismatches.push({ date: d, db: a, warehouse: b, delta: round2(a - b) });
    }
  }
  console.log(`\nDay spend mismatches (> $0.02): ${mismatches.length} of ${allDays.length} days`);
  for (const m of mismatches.slice(0, 20)) {
    console.log(`  ${m.date}  db=${m.db}  wh=${m.warehouse}  delta=${m.delta}`);
  }
  if (mismatches.length > 20) console.log(`  … +${mismatches.length - 20} more`);

  // Meta Marketing API optional
  const token = env.META_ACCESS_TOKEN || env.FACEBOOK_ACCESS_TOKEN;
  const acct = env.META_AD_ACCOUNT_ID || metas[0];
  console.log('\n=== META MARKETING API (graph) ===');
  if (!token || !acct) {
    console.log('SKIP: META_ACCESS_TOKEN / account not configured in .env.local');
  } else {
    try {
      const account = String(acct).replace(/^act_/, '');
      const params = new URLSearchParams({
        level: 'campaign',
        time_increment: '1',
        time_range: JSON.stringify({ since: FROM, until: TO }),
        fields: 'campaign_id,campaign_name,spend,impressions,clicks,actions',
        limit: '500',
        access_token: token,
      });
      let next = `https://graph.facebook.com/v21.0/act_${account}/insights?${params}`;
      const apiGraph = [];
      while (next) {
        const res = await fetch(next);
        const body = await res.json();
        if (!res.ok || body.error) {
          throw new Error(body.error?.message || `HTTP ${res.status}`);
        }
        for (const r of body.data || []) apiGraph.push(r);
        next = body.paging?.next || null;
      }
      const gSpend = round2(sum(apiGraph, (r) => r.spend));
      console.log(
        JSON.stringify(
          {
            rows: apiGraph.length,
            spend: gSpend,
            impressions: Math.round(sum(apiGraph, (r) => r.impressions)),
            clicks: Math.round(sum(apiGraph, (r) => r.clicks)),
            vs_db_spend_delta: round2(dbSpend - gSpend),
            vs_warehouse_spend_delta: round2(apiSpend - gSpend),
          },
          null,
          2
        )
      );
    } catch (e) {
      console.log('ERROR:', e instanceof Error ? e.message : e);
    }
  }
} catch (e) {
  console.error('FAIL', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await wh.end({ timeout: 5 });
}
