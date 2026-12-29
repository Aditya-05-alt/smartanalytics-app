// Pull Meta campaign-daily spend from the Wheeler warehouse into AdStat rows.
// Uses meta_ads_campaign_stats + meta_ads_campaigns (joined via meta_ads_accounts).
// Falls back to meta_ads_account_daily on days that have no campaign rows.
import 'server-only';
import { storeForCampaign } from '../campaigns';
import { resolveWarehouseClient, warehouseSql } from '../warehouse';
import type { AdStat, Client, Store } from '../types';

type CampaignDailyRow = {
  report_date: string;
  campaign_id: string;
  campaign_name: string;
  spend: number;
  impressions: number;
  clicks: number;
  meta_leads: number;
};

type AccountDailyRow = {
  report_date: string;
  meta_account_id: string;
  spend: number;
  impressions: number;
  link_clicks: number;
};

export async function fetchWarehouseMetaDaily(
  client: Pick<Client, 'slug' | 'google_ads_customer_id'>,
  from: string,
  to: string,
  stores: Pick<Store, 'id' | 'campaign_terms' | 'sort'>[] = [],
): Promise<{ stats: AdStat[]; mappingName: string; accounts: string[]; level: 'campaign' | 'account'; feed: WarehouseMetaFeed }> {
  const mapping = await resolveWarehouseClient({
    slug: client.slug,
    googleCustomerId: client.google_ads_customer_id,
  });
  if (!mapping) {
    throw new Error(
      `No active qb_client_mapping row for ${client.slug}. Add a WAREHOUSE_QB_NAME_BY_SLUG entry or set google_ads_customer_id.`,
    );
  }
  if (!mapping.meta_ad_account_ids.length) {
    throw new Error(`${mapping.qb_customer_name} has no meta_ad_account_ids in the warehouse.`);
  }

  const db = warehouseSql();
  const accountIds = mapping.meta_ad_account_ids;

  const campaignRows = await db<CampaignDailyRow[]>`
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
    where a.account_id::text in ${db(accountIds)}
      and s.report_date >= ${from}::date
      and s.report_date <= ${to}::date
      and (
        coalesce(s.spend, 0) > 0
        or coalesce(s.impressions, 0) > 0
        or coalesce(s.clicks, 0) > 0
        or coalesce(s.link_clicks, 0) > 0
        or coalesce(s.leads, 0) > 0
      )
    order by s.report_date, c.campaign_id
  `;

  const feed = await fetchWarehouseMetaFeed(accountIds);
  const stats: AdStat[] = campaignRows.map((r) => ({
    platform: 'meta',
    date_from: String(r.report_date).slice(0, 10),
    date_to: String(r.report_date).slice(0, 10),
    campaign_id: String(r.campaign_id),
    campaign_name: String(r.campaign_name || `Meta campaign ${r.campaign_id}`),
    channel: 'Facebook',
    campaign_group: 'Warehouse',
    store_id: storeForCampaign(String(r.campaign_name || ''), stores),
    cost: Number(r.spend) || 0,
    impressions: Math.round(Number(r.impressions) || 0),
    clicks: Math.round(Number(r.clicks) || 0),
    search_impression_share: null,
    // Website leads come from Scout. Do not store Meta form/platform lead counts
    // here — they previously overrode Scout Facebook website leads in the report.
    platform_leads: null,
    source: 'api',
  }));
  const campaignDays = new Set(stats.map((s) => s.date_from));

  // Fallback: account-daily on days without campaign stats.
  const accountRows = await db<AccountDailyRow[]>`
    select d.report_date::text as report_date,
           d.meta_account_id::text as meta_account_id,
           coalesce(d.spend, 0)::float8 as spend,
           coalesce(d.impressions, 0)::float8 as impressions,
           coalesce(d.link_clicks, 0)::float8 as link_clicks
    from meta_ads_account_daily d
    where d.meta_account_id::text in ${db(accountIds)}
      and d.report_date >= ${from}::date
      and d.report_date <= ${to}::date
      and (coalesce(d.spend, 0) > 0 or coalesce(d.impressions, 0) > 0)
    order by d.report_date, d.meta_account_id
  `;

  stats.push(...accountRows.filter((r) => !campaignDays.has(String(r.report_date).slice(0, 10))).map((r): AdStat => ({
    platform: 'meta',
    date_from: String(r.report_date).slice(0, 10),
    date_to: String(r.report_date).slice(0, 10),
    campaign_id: `wh-acct-${r.meta_account_id}`,
    campaign_name: `Meta Ads (account ${r.meta_account_id})`,
    channel: 'Facebook',
    campaign_group: 'Warehouse',
    store_id: null,
    cost: Number(r.spend) || 0,
    impressions: Math.round(Number(r.impressions) || 0),
    clicks: Math.round(Number(r.link_clicks) || 0),
    search_impression_share: null,
    platform_leads: null,
    source: 'api',
  })));

  return {
    stats,
    mappingName: mapping.qb_customer_name,
    accounts: mapping.meta_ad_account_ids,
    level: campaignDays.size ? 'campaign' : 'account',
    feed,
  };
}

export type WarehouseMetaFeed = {
  /** Latest day the warehouse holds any spend data for these accounts. */
  lastDay: string | null;
  /** Latest time the warehouse synced any of these accounts. */
  lastSyncAt: string | null;
};

export async function fetchWarehouseMetaFeed(accountIds: string[]): Promise<WarehouseMetaFeed> {
  const db = warehouseSql();
  const [a] = await db<{ last_sync: Date | null; last_day: string | null }[]>`
    select
      (select max(last_sync_at) from meta_ads_accounts where account_id::text in ${db(accountIds)}) as last_sync,
      (select max(report_date)::text from meta_ads_account_daily where meta_account_id::text in ${db(accountIds)}) as last_day
  `;
  return {
    lastDay: a?.last_day ? String(a.last_day).slice(0, 10) : null,
    lastSyncAt: a?.last_sync ? new Date(a.last_sync).toISOString() : null,
  };
}
