// Loads the rows a report needs for a client and date range.
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays, monthStart } from './dates';
import { isMeta } from './leadSources';
import { isNumericTag } from './metaCampaigns';
import type { AdStat, Lead, MediaSpend, OtherCost, Sale, Store } from './types';

const PAGE = 1000;

/**
 * Supabase returns at most 1000 rows per request: page through everything.
 * Every query needs a unique final sort key, or rows repeat / vanish between pages.
 */
async function all<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; ; i += PAGE) {
    const { data, error } = await build(i, i + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

export async function loadStores(sb: SupabaseClient, clientId: string): Promise<Store[]> {
  const { data, error } = await sb.from('wheeler_reports_stores').select('*').eq('client_id', clientId).order('sort');
  if (error) throw new Error(error.message);
  return (data ?? []) as Store[];
}

function normalizeAds(ads: AdStat[]): AdStat[] {
  const n = (v: unknown) => (v == null ? null : Number(v));
  const day = (v: unknown) => String(v ?? '').slice(0, 10);
  return ads.map((r) => ({
    ...r,
    date_from: day(r.date_from),
    date_to: day(r.date_to),
    cost: Number(r.cost),
    impressions: Number(r.impressions),
    clicks: Number(r.clicks),
    search_impression_share: n(r.search_impression_share),
    platform_leads: n(r.platform_leads),
  }));
}

/** Leads page only needs stores + leads + ads (campaign labels) — skip media/sales/other. */
export async function loadLeadsPageRows(sb: SupabaseClient, clientId: string, from: string, to: string) {
  const [stores, leads, ads] = await Promise.all([
    loadStores(sb, clientId),
    all<Lead>((a, b) => sb.from('wheeler_reports_leads').select('external_id, store_id, lead_date, source, medium, campaign, lead_type, form, contact_name, person_hash')
      .eq('client_id', clientId).gte('lead_date', from).lte('lead_date', to).order('lead_date').order('external_id').range(a, b)),
    all<AdStat>((a, b) => sb.from('wheeler_reports_ad_stats').select('platform, date_from, date_to, campaign_id, campaign_name, channel, campaign_group, store_id, cost, impressions, clicks, search_impression_share, platform_leads, source')
      .eq('client_id', clientId).lte('date_from', to).gte('date_to', from).order('date_from').order('id').range(a, b)),
  ]);
  return { stores, leads, ads: normalizeAds(ads) };
}

export async function loadReportRows(sb: SupabaseClient, clientId: string, from: string, to: string) {
  const [stores, leads, ads, media, sales, other] = await Promise.all([
    loadStores(sb, clientId),
    all<Lead>((a, b) => sb.from('wheeler_reports_leads').select('external_id, store_id, lead_date, source, medium, campaign, lead_type, form, contact_name, person_hash')
      .eq('client_id', clientId).gte('lead_date', from).lte('lead_date', to).order('lead_date').order('external_id').range(a, b)),
    all<AdStat>((a, b) => sb.from('wheeler_reports_ad_stats').select('platform, date_from, date_to, campaign_id, campaign_name, channel, campaign_group, store_id, cost, impressions, clicks, search_impression_share, platform_leads, source')
      .eq('client_id', clientId).lte('date_from', to).gte('date_to', from).order('date_from').order('id').range(a, b)),
    all<MediaSpend>((a, b) => sb.from('wheeler_reports_media_spend').select('store_id, month, amount').eq('client_id', clientId).gte('month', monthStart(from)).lte('month', monthStart(to)).order('month').order('store_id').range(a, b)),
    all<Sale>((a, b) => sb.from('wheeler_reports_sales').select('store_id, date_from, date_to, units').eq('client_id', clientId).lte('date_from', to).gte('date_to', from).order('id').range(a, b)),
    // Month is always YYYY-MM-01 — filter by month starts that overlap [from, to].
    all<OtherCost>((a, b) => sb.from('wheeler_reports_other_costs').select('id, store_id, month, head, amount, created_at').eq('client_id', clientId).gte('month', monthStart(from)).lte('month', monthStart(to)).order('id').range(a, b)),
  ]);
  // numeric columns arrive as strings from PostgREST; dates may arrive as ISO timestamps
  const day = (v: unknown) => String(v ?? '').slice(0, 10);
  return {
    stores,
    leads,
    ads: normalizeAds(ads),
    media: media.map((r) => ({ ...r, month: day(r.month), amount: Number(r.amount) })),
    sales: sales.map((r) => ({
      ...r,
      date_from: day(r.date_from),
      date_to: day(r.date_to),
      units: Number(r.units),
    })),
    other: other.map((r) => ({ ...r, month: day(r.month), amount: Number(r.amount) })),
  };
}

/** Latest day with spend for a platform before `before`. */
export async function lastSpendDay(sb: SupabaseClient, clientId: string, platform: 'google' | 'meta', before: string): Promise<string | null> {
  const { data, error } = await sb.from('wheeler_reports_ad_stats').select('date_to')
    .eq('client_id', clientId).eq('platform', platform).lt('date_to', before)
    .order('date_to', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return data?.[0] ? String(data[0].date_to).slice(0, 10) : null;
}

/** Names from earlier spend rows for Meta campaign IDs that leads carry but this range lacks. */
export async function loadKnownMetaCampaigns(sb: SupabaseClient, clientId: string, leads: Lead[], ads: AdStat[]): Promise<Record<string, string>> {
  const have = new Set(ads.filter((a) => a.platform === 'meta').map((a) => a.campaign_id));
  const ids = [...new Set(leads.filter(isMeta).map((l) => (l.campaign || '').trim()).filter((id) => isNumericTag(id) && !have.has(id)))].slice(0, 40);
  // One small lookup per ID: a combined query fills its row limit with one campaign's days.
  const found = await Promise.all(ids.map(async (id) => {
    const { data } = await sb.from('wheeler_reports_ad_stats').select('campaign_name')
      .eq('client_id', clientId).eq('platform', 'meta').eq('campaign_id', id)
      .order('date_from', { ascending: false }).limit(1);
    return [id, data?.[0]?.campaign_name as string | undefined] as const;
  }));
  return Object.fromEntries(found.filter((f): f is readonly [string, string] => !!f[1]));
}

/** Other costs and media spend around `month`, for spotting unusual entries. */
export async function loadCostHistory(sb: SupabaseClient, clientId: string, month: string): Promise<{ history: OtherCost[]; media: MediaSpend[] }> {
  const since = monthStart(addDays(month, -366));
  const [history, media] = await Promise.all([
    all<OtherCost>((a, b) => sb.from('wheeler_reports_other_costs').select('id, store_id, month, head, amount, created_at').eq('client_id', clientId).gte('month', since).order('id').range(a, b)),
    all<MediaSpend>((a, b) => sb.from('wheeler_reports_media_spend').select('store_id, month, amount').eq('client_id', clientId).gte('month', since).order('month').order('store_id').range(a, b)),
  ]);
  const fix = <T extends { month: string; amount: number }>(r: T): T => ({ ...r, month: String(r.month).slice(0, 10), amount: Number(r.amount) });
  return { history: history.map(fix), media: media.map(fix) };
}