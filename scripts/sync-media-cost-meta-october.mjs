/**
 * Replace October Media Cost Facebook (meta ad_stats) for A&L (+ Sky River)
 * with Wheeler warehouse Meta spend — campaign-daily first (for Facebook by campaign),
 * account-daily fallback. Website leads stay Scout-only (platform_leads null).
 *
 * Usage: node scripts/sync-media-cost-meta-october.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const FROM = '2026-10-01';
const TO = '2026-10-31';
const CHUNK = 500;

const DEALERS = [
  {
    slug: 'al-rv-sales',
    clientId: '8c97c60a-a3ab-417e-95c9-c50994646e67',
    qb: 'A&L RV Sales #10431',
  },
  {
    slug: 'sky-river-rv',
    clientId: '423a5186-411d-4468-93ee-56a6bf3feb93',
    qb: 'Sky River RV #10479',
  },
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

function storeForCampaign(name, stores) {
  const low = String(name || '').toLowerCase();
  if (low.includes('all locations')) return null;
  const sorted = [...stores].sort((a, b) => a.sort - b.sort);
  for (const s of sorted) {
    if ((s.campaign_terms || []).some((t) => t && low.includes(String(t).toLowerCase()))) return s.id;
  }
  return null;
}

async function upsert(sb, rows) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await sb.from('wheeler_reports_ad_stats').upsert(rows.slice(i, i + CHUNK), {
      onConflict: 'client_id,platform,campaign_id,date_from,date_to',
    });
    if (error) throw new Error(error.message);
  }
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const wh = postgres(env.WAREHOUSE_URL, { prepare: false, ssl: 'require', max: 1 });
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const results = [];

try {
  for (const d of DEALERS) {
    const map = await wh`
      select qb_customer_name, meta_ad_account_ids
      from qb_client_mapping where is_active and qb_customer_name = ${d.qb} limit 1
    `;
    if (!map.length) throw new Error(`No warehouse mapping for ${d.qb}`);
    const metas = (map[0].meta_ad_account_ids || []).map(String);
    if (!metas.length) throw new Error(`${d.qb} has no meta_ad_account_ids`);

    const { data: stores, error: storeErr } = await sb
      .from('wheeler_reports_stores')
      .select('id, campaign_terms, sort')
      .eq('client_id', d.clientId)
      .order('sort');
    if (storeErr) throw new Error(`${d.slug} stores: ${storeErr.message}`);

    const campaignRaw = await wh`
      select s.report_date::text as report_date,
             c.campaign_id::text as campaign_id,
             coalesce(nullif(c.campaign_name, ''), 'Meta campaign ' || c.campaign_id::text) as campaign_name,
             coalesce(s.spend, 0)::float8 as spend,
             coalesce(s.impressions, 0)::float8 as impressions,
             coalesce(s.link_clicks, s.clicks, 0)::float8 as clicks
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
        )
      order by s.report_date, c.campaign_id
    `;

    let level = 'campaign';
    let raw = campaignRaw;
    if (!raw.length) {
      level = 'account';
      raw = await wh`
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
    }

    const { error: delErr, count: deleted } = await sb
      .from('wheeler_reports_ad_stats')
      .delete({ count: 'exact' })
      .eq('client_id', d.clientId)
      .eq('platform', 'meta')
      .lte('date_from', TO)
      .gte('date_to', FROM);
    if (delErr) throw new Error(`${d.slug} delete: ${delErr.message}`);

    const now = new Date().toISOString();
    const rows =
      level === 'campaign'
        ? raw.map((r) => ({
            client_id: d.clientId,
            platform: 'meta',
            date_from: String(r.report_date).slice(0, 10),
            date_to: String(r.report_date).slice(0, 10),
            campaign_id: String(r.campaign_id),
            campaign_name: String(r.campaign_name || `Meta campaign ${r.campaign_id}`),
            channel: 'Facebook',
            campaign_group: 'Warehouse',
            store_id: storeForCampaign(r.campaign_name, stores || []),
            cost: Number(r.spend) || 0,
            impressions: Math.round(Number(r.impressions) || 0),
            clicks: Math.round(Number(r.clicks) || 0),
            search_impression_share: null,
            platform_leads: null,
            source: 'api',
            updated_at: now,
          }))
        : raw.map((r) => ({
            client_id: d.clientId,
            platform: 'meta',
            date_from: String(r.report_date).slice(0, 10),
            date_to: String(r.report_date).slice(0, 10),
            campaign_id: `wh-acct-${r.meta_account_id}`,
            campaign_name: `Meta account ${r.meta_account_id}`,
            channel: 'Facebook',
            campaign_group: 'Warehouse',
            store_id: null,
            cost: Number(r.spend) || 0,
            impressions: Math.round(Number(r.impressions) || 0),
            clicks: Math.round(Number(r.link_clicks) || 0),
            search_impression_share: null,
            platform_leads: null,
            source: 'api',
            updated_at: now,
          }));

    await upsert(sb, rows);

    const spend = rows.reduce((s, r) => s + r.cost, 0);
    const campaigns = new Set(rows.map((r) => r.campaign_id)).size;
    const { data: run } = await sb
      .from('wheeler_reports_sync_runs')
      .insert({ client_id: d.clientId, kind: 'warehouse_meta' })
      .select('id')
      .single();
    if (run?.id) {
      await sb
        .from('wheeler_reports_sync_runs')
        .update({
          status: 'ok',
          finished_at: now,
          rows: rows.length,
          message: `${d.qb}: ${rows.length} ${level}-days (${campaigns} campaigns), ${FROM} to ${TO}; spend $${spend.toFixed(2)} (replaced ${deleted ?? 0} prior Meta rows)`,
        })
        .eq('id', run.id);
    }

    results.push({
      slug: d.slug,
      level,
      deleted: deleted ?? 0,
      rows: rows.length,
      campaigns,
      spend: Number(spend.toFixed(2)),
      impressions: rows.reduce((s, r) => s + r.impressions, 0),
      clicks: rows.reduce((s, r) => s + r.clicks, 0),
      min: rows[0]?.date_from ?? null,
      max: rows.at(-1)?.date_from ?? null,
      accounts: metas,
    });
  }

  console.log(JSON.stringify({ ok: true, from: FROM, to: TO, results }, null, 2));
} catch (e) {
  console.error('FAIL', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await wh.end({ timeout: 5 });
}
