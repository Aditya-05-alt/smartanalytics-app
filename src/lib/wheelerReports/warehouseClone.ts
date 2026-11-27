// Fetch Meta / Google / GA4 daily stats from the Wheeler warehouse into local
// smart_warehouse_* clone tables in our Supabase.
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveWarehouseClient, warehouseSql, WAREHOUSE_QB_NAME_BY_SLUG } from './warehouse';
import { env } from './env';
import type { Client } from './types';

const CHUNK = 500;

export type WarehouseCloneKind = 'meta' | 'google' | 'ga4';

function day(v: unknown) {
  return String(v ?? '').slice(0, 10);
}
function num(v: unknown) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

async function upsertChunks(
  sb: SupabaseClient,
  table: string,
  rows: Record<string, unknown>[],
  onConflict: string,
) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await sb.from(table).upsert(rows.slice(i, i + CHUNK), { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

async function startRun(
  sb: SupabaseClient,
  kind: string,
  qbCustomerName: string | null,
  from: string,
  to: string,
) {
  const { data, error } = await sb
    .from('smart_warehouse_sync_runs')
    .insert({ kind, qb_customer_name: qbCustomerName, date_from: from, date_to: to, status: 'running' })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  return data.id as number;
}

async function finishRun(
  sb: SupabaseClient,
  id: number,
  status: 'ok' | 'error',
  rows: number | null,
  message: string,
) {
  await sb
    .from('smart_warehouse_sync_runs')
    .update({ status, rows, message: message.slice(0, 2000), finished_at: new Date().toISOString() })
    .eq('id', id);
}

export async function syncWarehouseMetaClone(
  sb: SupabaseClient,
  qbCustomerName: string,
  from: string,
  to: string,
) {
  const db = warehouseSql();
  const mapping = await resolveWarehouseClient({ qbCustomerName });
  if (!mapping?.meta_ad_account_ids.length) {
    throw new Error(`${qbCustomerName}: no Meta account IDs in warehouse mapping.`);
  }
  const accounts = mapping.meta_ad_account_ids;
  const raw = await db`
    select d.meta_account_id::text as meta_account_id,
           d.report_date::text as report_date,
           coalesce(d.spend, 0) as spend,
           coalesce(d.impressions, 0) as impressions,
           coalesce(d.clicks, 0) as clicks,
           coalesce(d.reach, 0) as reach,
           coalesce(d.link_clicks, 0) as link_clicks
    from meta_ads_account_daily d
    where d.meta_account_id::text in ${db(accounts)}
      and d.report_date >= ${from}::date
      and d.report_date <= ${to}::date
  `;
  const rows = raw.map((r) => ({
    qb_customer_name: mapping.qb_customer_name,
    meta_account_id: String(r.meta_account_id),
    report_date: day(r.report_date),
    spend: num(r.spend),
    impressions: Math.round(num(r.impressions)),
    clicks: Math.round(num(r.clicks)),
    reach: Math.round(num(r.reach)),
    link_clicks: Math.round(num(r.link_clicks)),
    synced_at: new Date().toISOString(),
  }));
  await upsertChunks(sb, 'smart_warehouse_meta', rows, 'meta_account_id,report_date');
  return { rows: rows.length, mappingName: mapping.qb_customer_name };
}

export async function syncWarehouseGoogleClone(
  sb: SupabaseClient,
  qbCustomerName: string,
  from: string,
  to: string,
) {
  const db = warehouseSql();
  const mapping = await resolveWarehouseClient({ qbCustomerName });
  if (!mapping?.google_customer_ids.length) {
    throw new Error(`${qbCustomerName}: no Google customer IDs in warehouse mapping.`);
  }
  const customers = mapping.google_customer_ids;
  const raw = await db`
    select a.customer_id::text as google_customer_id,
           c.campaign_id::text as campaign_id,
           c.campaign_name,
           c.campaign_type,
           s.report_date::text as report_date,
           coalesce(s.cost, 0) as cost,
           coalesce(s.impressions, 0) as impressions,
           coalesce(s.clicks, 0) as clicks,
           coalesce(s.conversions, 0) as conversions,
           coalesce(s.conversion_value, 0) as conversion_value,
           s.search_impression_share
    from google_ads_accounts a
    join google_ads_campaigns c on c.account_id = a.id
    join google_ads_campaign_stats s on s.campaign_id = c.id
    where a.customer_id::text in ${db(customers)}
      and s.report_date >= ${from}::date
      and s.report_date <= ${to}::date
  `;
  const rows = raw.map((r) => ({
    qb_customer_name: mapping.qb_customer_name,
    google_customer_id: String(r.google_customer_id),
    campaign_id: String(r.campaign_id),
    campaign_name: r.campaign_name ? String(r.campaign_name) : null,
    campaign_type: r.campaign_type ? String(r.campaign_type) : null,
    report_date: day(r.report_date),
    cost: num(r.cost),
    impressions: Math.round(num(r.impressions)),
    clicks: Math.round(num(r.clicks)),
    conversions: num(r.conversions),
    conversion_value: num(r.conversion_value),
    search_impression_share: r.search_impression_share == null ? null : num(r.search_impression_share),
    synced_at: new Date().toISOString(),
  }));
  await upsertChunks(sb, 'smart_warehouse_google', rows, 'google_customer_id,campaign_id,report_date');
  return { rows: rows.length, mappingName: mapping.qb_customer_name };
}

export async function syncWarehouseGa4Clone(
  sb: SupabaseClient,
  qbCustomerName: string,
  from: string,
  to: string,
) {
  const db = warehouseSql();
  const mapping = await resolveWarehouseClient({ qbCustomerName });
  if (!mapping?.ga4_property_ids.length) {
    throw new Error(`${qbCustomerName}: no GA4 property IDs in warehouse mapping.`);
  }
  const props = mapping.ga4_property_ids;
  const raw = await db`
    select t.property_id::text as ga4_property_id,
           t.report_date::text as report_date,
           coalesce(nullif(t.default_channel_group, ''), '(not set)') as default_channel_group,
           coalesce(t.sessions, 0) as sessions,
           coalesce(t.total_users, 0) as total_users,
           coalesce(t.new_users, 0) as new_users,
           coalesce(t.engaged_sessions, 0) as engaged_sessions,
           coalesce(t.conversions, 0) as conversions,
           coalesce(t.total_revenue, 0) as total_revenue
    from ga4_traffic_sources_daily t
    where t.property_id::text in ${db(props)}
      and t.report_date >= ${from}::date
      and t.report_date <= ${to}::date
  `;
  const rows = raw.map((r) => ({
    qb_customer_name: mapping.qb_customer_name,
    ga4_property_id: String(r.ga4_property_id),
    report_date: day(r.report_date),
    default_channel_group: String(r.default_channel_group || '(not set)'),
    sessions: Math.round(num(r.sessions)),
    total_users: Math.round(num(r.total_users)),
    new_users: Math.round(num(r.new_users)),
    engaged_sessions: Math.round(num(r.engaged_sessions)),
    conversions: Math.round(num(r.conversions)),
    total_revenue: num(r.total_revenue),
    synced_at: new Date().toISOString(),
  }));
  await upsertChunks(sb, 'smart_warehouse_ga4', rows, 'ga4_property_id,report_date,default_channel_group');
  return { rows: rows.length, mappingName: mapping.qb_customer_name };
}

/** Sync one or more clone kinds for a Media Cost client (slug → warehouse QB name). */
export async function syncWarehouseClonesForClient(
  sb: SupabaseClient,
  client: Pick<Client, 'slug' | 'google_ads_customer_id' | 'name'>,
  kinds: WarehouseCloneKind[],
  range: { from: string; to: string },
) {
  if (!env.warehouse.configured()) {
    return { ok: false as const, message: 'WAREHOUSE_URL is not set on the server.' };
  }
  const mapping =
    (await resolveWarehouseClient({
      slug: client.slug,
      googleCustomerId: client.google_ads_customer_id,
    })) ||
    (WAREHOUSE_QB_NAME_BY_SLUG[client.slug]
      ? await resolveWarehouseClient({ qbCustomerName: WAREHOUSE_QB_NAME_BY_SLUG[client.slug] })
      : null);
  if (!mapping) {
    return {
      ok: false as const,
      message: `No warehouse mapping for ${client.name} (${client.slug}).`,
    };
  }

  const { from, to } = range;
  const parts: string[] = [];
  let ok = true;
  for (const kind of kinds) {
    const runId = await startRun(sb, kind, mapping.qb_customer_name, from, to);
    try {
      const res =
        kind === 'meta'
          ? await syncWarehouseMetaClone(sb, mapping.qb_customer_name, from, to)
          : kind === 'google'
            ? await syncWarehouseGoogleClone(sb, mapping.qb_customer_name, from, to)
            : await syncWarehouseGa4Clone(sb, mapping.qb_customer_name, from, to);
      const msg = `${res.mappingName}: ${res.rows} ${kind} rows, ${from} to ${to}`;
      await finishRun(sb, runId, 'ok', res.rows, msg);
      parts.push(msg);
    } catch (e) {
      ok = false;
      const message = e instanceof Error ? e.message : String(e);
      await finishRun(sb, runId, 'error', null, message);
      parts.push(`${kind}: ${message}`);
    }
  }
  return { ok, message: parts.join(' · ') };
}
