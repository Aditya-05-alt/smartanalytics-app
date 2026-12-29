// Writes ad platform rows into ad_stats, replacing what was there for the same dates.
// Used by the API sync (Google Ads, Meta), its fallback sources and report uploads.
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays, todayInZone } from './dates';
import { env } from './env';
import { lastSpendDay, loadStores } from './data';
import { fetchGoogleAdsDaily } from './integrations/googleAds';
import { fetchGoogleSpendFallback } from './integrations/googleSpendFallback';
import { fetchMetaDaily } from './integrations/metaAds';
import { fetchWarehouseMetaDaily } from './integrations/warehouseMeta';
import { dayRuns } from './spendCoverage';
import { META_ACCOUNTS_BY_SLUG } from './warehouse';
import type { AdStat, Client, Platform, Store } from './types';

const CHUNK = 500;

/**
 * Replace a platform's rows for [from, to] with `rows`.
 * Rows that only partly overlap the dates (e.g. a monthly upload when a daily sync starts
 * mid-month) widen the range so nothing is counted twice; the caller must then supply
 * data for the widened range, which is why `fetchFor` is passed in. An upload can't fetch
 * more data, so it passes widen: false and is refused instead.
 */
export async function replaceAdStats(
  sb: SupabaseClient,
  clientId: string,
  platform: Platform,
  from: string,
  to: string,
  fetchFor: (from: string, to: string) => Promise<AdStat[]>,
  opts: { widen: boolean } = { widen: true },
): Promise<{ rows: number; from: string; to: string }> {
  let f = from, t = to;
  for (let i = 0; i < 5; i++) {
    const { data, error } = await sb.from('wheeler_reports_ad_stats').select('date_from, date_to').eq('client_id', clientId).eq('platform', platform)
      .lte('date_from', t).gte('date_to', f).or(`date_from.lt.${f},date_to.gt.${t}`);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    if (!opts.widen) {
      const r = data[0];
      throw new Error(`Saved ${platform} figures for ${r.date_from} to ${r.date_to} only partly overlap ${from} to ${to}. Upload a report for exactly that period, or one that doesn't overlap it.`);
    }
    for (const r of data) { if (r.date_from < f) f = r.date_from; if (r.date_to > t) t = r.date_to; }
  }
  const rows = await fetchFor(f, t);
  // An empty result is far more often a broken feed than a real stop: keep what is saved.
  if (!rows.length) throw new Error(`No ${platform === 'google' ? 'Google Ads' : 'Meta Ads'} data found for ${f} to ${t}. Saved figures were left unchanged.`);
  const { error: delErr } = await sb.from('wheeler_reports_ad_stats').delete().eq('client_id', clientId).eq('platform', platform).gte('date_from', f).lte('date_to', t);
  if (delErr) throw new Error(delErr.message);
  // Merge duplicates (same campaign and dates) that a report can contain.
  const merged = new Map<string, AdStat>();
  for (const r of rows) {
    const k = `${r.campaign_id}|${r.date_from}|${r.date_to}`;
    const m = merged.get(k);
    if (m) { m.cost += r.cost; m.impressions += r.impressions; m.clicks += r.clicks; } else merged.set(k, { ...r });
  }
  const list = [...merged.values()].map((r) => ({ ...r, client_id: clientId, updated_at: new Date().toISOString() }));
  for (let i = 0; i < list.length; i += CHUNK) {
    const { error } = await sb.from('wheeler_reports_ad_stats').upsert(list.slice(i, i + CHUNK), { onConflict: 'client_id,platform,campaign_id,date_from,date_to' });
    if (error) throw new Error(error.message);
  }
  return { rows: list.length, from: f, to: t };
}

export async function logRun<T>(sb: SupabaseClient, clientId: string | null, kind: string, work: () => Promise<{ rows: number; message?: string } & T>) {
  const { data: run } = await sb.from('wheeler_reports_sync_runs').insert({ client_id: clientId, kind }).select('id').single();
  try {
    const res = await work();
    await sb.from('wheeler_reports_sync_runs').update({ status: 'ok', finished_at: new Date().toISOString(), rows: res.rows, message: res.message ?? null }).eq('id', run?.id);
    return res;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await sb.from('wheeler_reports_sync_runs').update({ status: 'error', finished_at: new Date().toISOString(), message: message.slice(0, 2000) }).eq('id', run?.id);
    throw e;
  }
}

/**
 * Save daily rows from a secondary source, touching only the days it returned.
 * Days the source lacks, and days inside a saved multi-day total, keep their figures.
 */
export async function replaceCoveredDays(sb: SupabaseClient, clientId: string, platform: Platform, rows: AdStat[]) {
  if (!rows.length) throw new Error('No rows to save.');
  const runs = dayRuns(rows.map((r) => r.date_from));
  const first = runs[0].from, last = runs[runs.length - 1].to;
  const kept = new Map<string, { from: string; to: string }>();
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from('wheeler_reports_ad_stats').select('date_from, date_to')
      .eq('client_id', clientId).eq('platform', platform).lte('date_from', last).gte('date_to', first)
      .order('id').range(i, i + 999);
    if (error) throw new Error(error.message);
    for (const o of data ?? []) if (o.date_from !== o.date_to) kept.set(`${o.date_from}|${o.date_to}`, { from: o.date_from, to: o.date_to });
    if (!data || data.length < 1000) break;
  }
  // Multi-day totals (uploads, hand entries) are kept whole. Single uploaded days give way to the feed.
  const spans = [...kept.values()].sort((a, b) => (a.from < b.from ? -1 : 1));
  const free = rows.filter((r) => !spans.some((k) => r.date_from >= k.from && r.date_from <= k.to));
  const targets = dayRuns(free.map((r) => r.date_from));
  let saved = 0;
  for (const t of targets) {
    const part = free.filter((r) => r.date_from >= t.from && r.date_from <= t.to);
    saved += (await replaceAdStats(sb, clientId, platform, t.from, t.to, async () => part, { widen: false })).rows;
  }
  return {
    rows: saved,
    from: targets[0]?.from ?? null,
    to: targets[targets.length - 1]?.to ?? null,
    keptNote: spans.length ? ` Kept the saved totals for ${spans.map((k) => `${k.from} to ${k.to}`).join(', ')}.` : '',
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Pull the start of a routine sync back to cover days missed since the last saved one. */
export async function catchUpFrom(sb: SupabaseClient, clientId: string, platform: Platform, from: string): Promise<string> {
  const last = await lastSpendDay(sb, clientId, platform, from);
  if (!last || last >= addDays(from, -1)) return from;
  const floor = addDays(from, -62);
  return last < floor ? floor : addDays(last, 1);
}

async function syncGoogle(sb: SupabaseClient, client: Client, stores: Store[], from: string, to: string) {
  const cid = client.google_ads_customer_id!;
  return logRun(sb, client.id, 'google', async () => {
    let apiError = '';
    if (env.google.configured()) {
      try {
        const x = await replaceAdStats(sb, client.id, 'google', from, to, (f, t) => fetchGoogleAdsDaily(cid, f, t, stores));
        return { rows: x.rows, message: `${x.rows} campaign-days, ${x.from} to ${x.to}` };
      } catch (e) {
        apiError = errText(e);
      }
    }
    const fb = await fetchGoogleSpendFallback(sb, cid, from, to, stores);
    if (!fb.stats.length) {
      throw new Error(`${apiError || 'Google Ads API keys are not set on the server.'} No other Google Ads spend found for ${from} to ${to}.`);
    }
    const x = await replaceCoveredDays(sb, client.id, 'google', fb.stats);
    return {
      rows: x.rows,
      message: `${x.rows} campaign-days${x.from ? `, ${x.from} to ${x.to}` : ''} from ${fb.source}.${x.keptNote}` + (apiError ? ` (API failed: ${apiError.slice(0, 200)})` : ''),
    };
  });
}

/** Meta ad account for the direct API: the client's own ID, else a known default. */
export function metaAccounts(client: Pick<Client, 'slug' | 'meta_ad_account_id'>): string[] {
  return client.meta_ad_account_id ? [client.meta_ad_account_id] : META_ACCOUNTS_BY_SLUG[client.slug] ?? [];
}

async function syncMetaApi(sb: SupabaseClient, client: Client, stores: Store[], accounts: string[], from: string, to: string) {
  const scoutLeads = client.slug in META_ACCOUNTS_BY_SLUG;
  return logRun(sb, client.id, 'meta', async () => {
    const x = await replaceAdStats(sb, client.id, 'meta', from, to, async (f, t) =>
      (await Promise.all(accounts.map((a) => fetchMetaDaily(a, f, t, stores, { scoutLeads })))).flat());
    return { rows: x.rows, message: `${x.rows} campaign-days, ${x.from} to ${x.to} (Meta API)` };
  });
}

export async function syncClient(sb: SupabaseClient, client: Client, platforms: Platform[], range?: { from: string; to: string }) {
  const to = range?.to ?? todayInZone(client.timezone);
  const from = range?.from ?? addDays(to, -env.syncLookbackDays());
  const stores = await loadStores(sb, client.id);
  const results: { platform: Platform; ok: boolean; message: string }[] = [];

  for (const platform of platforms) {
    try {
      if (platform === 'google') {
        if (!client.google_ads_customer_id) { results.push({ platform, ok: false, message: 'No Google Ads customer ID set for this client.' }); continue; }
        const r = await syncGoogle(sb, client, stores, from, to);
        results.push({ platform, ok: true, message: r.message });
      } else {
        const accounts = metaAccounts(client);
        if (!accounts.length) { results.push({ platform, ok: false, message: 'No Meta ad account ID set for this client.' }); continue; }
        if (!env.meta.configured()) { results.push({ platform, ok: false, message: 'Meta API token is not set on the server (.env).' }); continue; }
        const r = await syncMetaApi(sb, client, stores, accounts, from, to);
        results.push({ platform, ok: true, message: r.message });
      }
    } catch (e) {
      results.push({ platform, ok: false, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

/** True when there is a configured Meta spend source for a warehouse-fed client. */
export const canSyncMetaSpend = (client: Pick<Client, 'slug' | 'meta_ad_account_id'>) =>
  env.warehouse.configured() || (metaAccounts(client).length > 0 && env.meta.configured());

/**
 * Daily Meta spend for warehouse-fed clients. Uses the Meta API when a token is set
 * and falls back to the warehouse.
 */
export async function syncMetaSpend(sb: SupabaseClient, client: Client, range: { from: string; to: string }): Promise<{ ok: boolean; rows: number; message: string; stale?: boolean }> {
  const accounts = metaAccounts(client);
  let apiError = '';
  if (accounts.length && env.meta.configured()) {
    try {
      const stores = await loadStores(sb, client.id);
      const r = await syncMetaApi(sb, client, stores, accounts, range.from, range.to);
      return { ok: true, rows: r.rows, message: r.message };
    } catch (e) {
      apiError = errText(e);
    }
  }
  const wh = await syncWarehouseMeta(sb, client, range);
  if (!wh.ok) {
    // Spend someone uploaded or entered for these dates covers for the missing feed.
    const { data } = await sb.from('wheeler_reports_ad_stats').select('date_from').eq('client_id', client.id).eq('platform', 'meta')
      .neq('source', 'api').lte('date_from', range.to).gte('date_to', addDays(range.to, -3)).limit(1);
    if (data?.length) return { ok: true, rows: 0, message: 'Using uploaded or hand-entered Meta spend for these dates.' };
  }
  return { ...wh, message: apiError ? `${wh.message} (Meta API failed: ${apiError.slice(0, 200)})` : wh.message };
}

/**
 * Pull Meta campaign-daily spend from the Wheeler warehouse into ad_stats
 * (falls back to account-daily on days without campaign stats).
 * Only replaces days the warehouse has. Fails when the warehouse feed has stopped.
 */
export async function syncWarehouseMeta(
  sb: SupabaseClient,
  client: Client,
  range?: { from: string; to: string },
) {
  if (!env.warehouse.configured()) {
    return { ok: false, rows: 0, message: 'WAREHOUSE_URL is not set on the server (.env.local).' };
  }
  const today = todayInZone(client.timezone);
  const to = range?.to ?? today;
  const from = range?.from ?? addDays(to, -env.syncLookbackDays());
  let feedStale = false;
  try {
    const stores = await loadStores(sb, client.id);
    const r = await logRun(sb, client.id, 'warehouse_meta', async () => {
      const pulled = await fetchWarehouseMetaDaily(client, from, to, stores);
      const syncedDay = pulled.feed.lastSyncAt?.slice(0, 10) ?? null;
      const need = to < today ? to : today;
      const stale = (!syncedDay || syncedDay < addDays(need, -3)) && (!pulled.feed.lastDay || pulled.feed.lastDay < addDays(need, -3));
      feedStale = stale;
      const staleNote = `The Wheeler warehouse stopped syncing Meta account ${pulled.accounts.join(', ')}` +
        `${syncedDay ? ` on ${syncedDay}` : ''}${pulled.feed.lastDay ? `; its last day of spend is ${pulled.feed.lastDay}` : ''}. ` +
        'Fix the warehouse connection, or add Meta spend on Data & sync (upload an Ads Manager export, enter monthly figures, or connect META_ACCESS_TOKEN).';
      if (!pulled.stats.length) {
        if (stale) throw new Error(`${staleNote} Saved figures were left unchanged.`);
        return { rows: 0, message: `${pulled.mappingName}: no Meta spend in the warehouse for ${from} to ${to}.` };
      }
      const saved = await replaceCoveredDays(sb, client.id, 'meta', pulled.stats);
      const unit = pulled.level === 'campaign' ? 'campaign-days' : 'account-days';
      const message = `${pulled.mappingName}: ${saved.rows} ${unit}${saved.from ? `, ${saved.from} to ${saved.to}` : ''} (accounts ${pulled.accounts.join(', ')}).${saved.keptNote}`;
      if (stale) throw new Error(`${message} ${staleNote}`);
      return { rows: saved.rows, message };
    });
    return { ok: true, rows: r.rows, message: r.message };
  } catch (e) {
    return { ok: false, rows: 0, message: errText(e), stale: feedStale };
  }
}
