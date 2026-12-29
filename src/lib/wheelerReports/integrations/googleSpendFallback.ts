// Google Ads spend when the Google Ads API isn't available here:
// 1. smart_campaign_history, filled daily by the Smart Analytics campaign sync
// 2. the Wheeler warehouse, for days that history lacks and for impression share
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { channelFor, googleGroupFor, storeForCampaign } from '../campaigns';
import { env } from '../env';
import { warehouseSql } from '../warehouse';
import type { AdStat, Store } from '../types';

type Day = { day: string; id: string; name: string; type: string | null; cost: number; impressions: number; clicks: number; share: number | null };

async function fromHistory(sb: SupabaseClient, cid: string, from: string, to: string): Promise<Day[]> {
  const out: Day[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from('smart_campaign_history')
      .select('campaign_id, name, channel_type, report_from, report_to, impressions, clicks, cost')
      .eq('customer_id', cid).eq('platform', 'google').gte('report_from', from).lte('report_to', to)
      .order('id').range(i, i + 999);
    if (error) throw new Error(`smart_campaign_history: ${error.message}`);
    for (const r of data ?? []) {
      if (r.report_from !== r.report_to || !r.campaign_id) continue;
      out.push({
        day: String(r.report_from).slice(0, 10), id: String(r.campaign_id), name: String(r.name || r.campaign_id), type: r.channel_type ?? null,
        cost: Number(r.cost) || 0, impressions: Number(r.impressions) || 0, clicks: Number(r.clicks) || 0, share: null,
      });
    }
    if (!data || data.length < 1000) return out;
  }
}

async function fromWarehouse(cid: string, from: string, to: string): Promise<Day[]> {
  const db = warehouseSql();
  const rows = await db<Day[]>`
    select s.report_date::text as day, c.campaign_id::text as id,
           coalesce(nullif(c.campaign_name, ''), c.campaign_id::text) as name, c.campaign_type as type,
           coalesce(s.cost, 0)::float8 as cost, coalesce(s.impressions, 0)::float8 as impressions,
           coalesce(s.clicks, 0)::float8 as clicks, s.search_impression_share::float8 as share
    from google_ads_accounts a
    join google_ads_campaigns c on c.account_id = a.id
    join google_ads_campaign_stats s on s.campaign_id = c.id
    where a.customer_id::text = ${cid} and s.report_date between ${from}::date and ${to}::date
  `;
  return [...rows];
}

export async function fetchGoogleSpendFallback(
  sb: SupabaseClient,
  customerId: string,
  from: string,
  to: string,
  stores: Pick<Store, 'id' | 'campaign_terms' | 'sort'>[],
): Promise<{ stats: AdStat[]; source: string }> {
  const cid = customerId.replace(/-/g, '');
  if (!/^\d+$/.test(cid)) throw new Error(`Google Ads customer ID "${customerId}" isn't valid.`);
  const live = (rows: Day[]) => rows.filter((r) => r.impressions > 0);

  const [h, w] = await Promise.allSettled([
    fromHistory(sb, cid, from, to),
    env.warehouse.configured() ? fromWarehouse(cid, from, to) : Promise.resolve([] as Day[]),
  ]);
  const history = live(h.status === 'fulfilled' ? h.value : []);
  const warehouse = live(w.status === 'fulfilled' ? w.value : []);
  if (!history.length && !warehouse.length) {
    const failed = [h, w].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  const shares = new Map(warehouse.map((r) => [`${r.id}|${r.day}`, r.share]));
  const historyDays = new Set(history.map((r) => r.day));
  const extra = warehouse.filter((r) => !historyDays.has(r.day));
  const rows = [...history.map((r) => ({ ...r, share: shares.get(`${r.id}|${r.day}`) ?? null })), ...extra];

  const stats = rows.map((r): AdStat => {
    const channel = channelFor(r.name, r.type);
    return {
      platform: 'google', date_from: r.day, date_to: r.day, campaign_id: r.id, campaign_name: r.name, channel,
      campaign_group: googleGroupFor(r.name, channel), store_id: storeForCampaign(r.name, stores),
      cost: Math.round(r.cost * 100) / 100, impressions: Math.round(r.impressions), clicks: Math.round(r.clicks),
      search_impression_share: r.share == null ? null : Number(r.share), platform_leads: null, source: 'api',
    };
  });
  const source = [history.length ? 'Smart Analytics campaign sync' : '', extra.length ? 'Wheeler warehouse' : ''].filter(Boolean).join(' + ');
  return { stats, source };
}
