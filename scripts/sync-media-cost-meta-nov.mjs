/**
 * Replace November Media Cost Facebook (meta ad_stats) for A&L + Sky River
 * with actual Wheeler warehouse meta_ads_account_daily spend.
 *
 * Usage: node scripts/sync-media-cost-meta-nov.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const FROM = '2026-11-01';
const TO = new Date().toISOString().slice(0, 10);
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

    const raw = await wh`
      select meta_account_id::text as meta_account_id,
             report_date::text as report_date,
             coalesce(spend, 0)::float8 as spend,
             coalesce(impressions, 0)::float8 as impressions,
             coalesce(link_clicks, 0)::float8 as link_clicks
      from meta_ads_account_daily
      where meta_account_id::text in ${wh(metas)}
        and report_date >= ${FROM}::date
        and report_date <= ${TO}::date
      order by report_date, meta_account_id
    `;

    // Remove any overlapping Nov Meta rows (manual CSV month rows + prior syncs).
    const { error: delErr, count: deleted } = await sb
      .from('wheeler_reports_ad_stats')
      .delete({ count: 'exact' })
      .eq('client_id', d.clientId)
      .eq('platform', 'meta')
      .lte('date_from', '2026-11-30')
      .gte('date_to', '2026-11-01');
    if (delErr) throw new Error(`${d.slug} delete: ${delErr.message}`);

    const now = new Date().toISOString();
    const rows = raw.map((r) => ({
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
          message: `${d.qb}: ${rows.length} account-days, ${FROM} to ${TO}; spend $${spend.toFixed(2)} (replaced ${deleted ?? 0} prior Meta rows)`,
        })
        .eq('id', run.id);
    }

    results.push({
      slug: d.slug,
      deleted: deleted ?? 0,
      rows: rows.length,
      spend: Number(spend.toFixed(2)),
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
