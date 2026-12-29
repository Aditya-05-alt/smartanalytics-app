// Scout RV Sales API → Media Cost wheeler_reports_sales (A&L Motility deals).
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadStores } from './data';
import { env } from './env';
import { SCOUT_AL_SLUG, SCOUT_AL_TENANT } from './scoutLeads';
import { isCountedSale, planSalesWrite, saleDay, scoutSalesRange, soldWindowsFor } from './scoutSalesRules';
import { logRun } from './sync';
import type { Client, Store } from './types';

const DEFAULT_SALES_URL = 'https://www.scout-rv.com/api/content-api/v1/sales';

type ScoutSaleStore = {
  id?: string | null;
  name?: string | null;
  city?: string | null;
  slug?: string | null;
};

export type ScoutDeal = {
  deal_id?: string | null;
  deal_number?: string | null;
  sold_date?: string | null;
  contract_date?: string | null;
  deal_type?: string | null;
  condition?: string | null;
  sold_price?: number | null;
  sales_rep?: string | null;
  dms_lead_source?: string | null;
  store?: ScoutSaleStore | null;
  vehicle?: {
    stock_number?: string | null;
    vin?: string | null;
    year?: number | null;
    make?: string | null;
    model?: string | null;
    line?: string | null;
    type?: string | null;
  } | null;
  match?: {
    status?: string | null;
  } | null;
};

export type ScoutSaleListRow = {
  date: string;
  store: string;
  deal_number: string;
  condition: string;
  stock: string;
  unit: string;
  price: number | null;
  sales_rep: string;
  dms_source: string;
  match: string;
};

type ScoutSalesPayload = {
  success?: boolean;
  data?: {
    total?: number;
    has_more?: boolean;
    next_offset?: number | null;
    deals?: ScoutDeal[];
  };
};

function locationKeys(store: ScoutSaleStore | null | undefined): string[] {
  if (!store) return [];
  return [store.name, store.city, store.slug, store.id]
    .map((x) => (x || '').trim().toLowerCase())
    .filter(Boolean);
}

/** Deals whose sold date is in [from, to] (the only date Scout filters on). */
export async function fetchScoutSales(opts: {
  apiKey: string;
  tenant: string;
  from: string;
  to: string;
  baseUrl?: string;
  pageSize?: number;
}): Promise<{ deals: ScoutDeal[]; total: number }> {
  const base = (opts.baseUrl || DEFAULT_SALES_URL).replace(/\?.*$/, '').replace(/\/$/, '');
  const limit = opts.pageSize ?? 1000;
  const all: ScoutDeal[] = [];
  let offset = 0;
  let total = 0;

  for (let page = 0; page < 40; page++) {
    const url = new URL(base);
    url.searchParams.set('tenant', opts.tenant);
    url.searchParams.set('from', opts.from);
    url.searchParams.set('to', opts.to);
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('limit', String(limit));

    const res = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Scout sales API ${res.status}: ${body.slice(0, 240)}`);
    }
    const json = (await res.json()) as ScoutSalesPayload;
    if (json.success === false) throw new Error('Scout sales API returned success=false');
    const data = json.data || {};
    total = Number(data.total ?? total);
    const batch = data.deals || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) return { deals: all, total };
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }

  throw new Error('Scout sales API returned too many pages. Choose a shorter date range.');
}

/** Every deal that could have a contract date in [from, to]. Filter with saleDay(). */
export async function fetchScoutSalesByContract(opts: {
  apiKey: string;
  tenant: string;
  from: string;
  to: string;
}): Promise<{ deals: ScoutDeal[]; total: number }> {
  const today = new Date().toISOString().slice(0, 10);
  const parts = await Promise.all(
    soldWindowsFor(opts.from, opts.to, today).map((w) => fetchScoutSales({ ...opts, ...w, baseUrl: optSalesUrl() })),
  );
  const seen = new Set<string>();
  const deals: ScoutDeal[] = [];
  for (const d of parts.flatMap((p) => p.deals)) {
    if (d.deal_id) {
      if (seen.has(d.deal_id)) continue;
      seen.add(d.deal_id);
    }
    deals.push(d);
  }
  if (deals.length && !deals.some((d) => saleDay(d))) {
    throw new Error('Scout sales API returned no contract dates.');
  }
  return { deals, total: parts.reduce((s, p) => s + p.total, 0) };
}

/** Aggregate Scout deals into Media Cost daily sales rows (one unit per counted deal, by contract date). */
export function aggregateScoutSalesByStoreDay(
  deals: ScoutDeal[],
  stores: Pick<Store, 'id' | 'lead_locations' | 'name'>[],
  opts: { from: string; to: string },
): {
  rows: { store_id: string; date_from: string; date_to: string; units: number }[];
  unknownStores: Record<string, number>;
  skippedOutside: number;
  excluded: number;
  unmatchedStoreDeals: number;
} {
  const byLocation = new Map<string, string>();
  for (const s of stores) {
    byLocation.set(s.name.trim().toLowerCase(), s.id);
    for (const loc of s.lead_locations || []) byLocation.set(loc.trim().toLowerCase(), s.id);
  }

  const counts = new Map<string, { store_id: string; day: string; units: number }>();
  const unknownStores: Record<string, number> = {};
  let skippedOutside = 0;
  let excluded = 0;
  let unmatchedStoreDeals = 0;

  for (const deal of deals) {
    const day = saleDay(deal);
    if (!day) {
      skippedOutside++;
      continue;
    }
    if (day < opts.from || day > opts.to) {
      skippedOutside++;
      continue;
    }
    if (!isCountedSale(deal)) {
      excluded++;
      continue;
    }

    let storeId: string | null = null;
    for (const k of locationKeys(deal.store)) {
      storeId = byLocation.get(k) ?? null;
      if (storeId) break;
    }
    if (!storeId) {
      unmatchedStoreDeals++;
      const label = deal.store?.name || deal.store?.slug || '(blank)';
      unknownStores[label] = (unknownStores[label] || 0) + 1;
      continue;
    }

    const key = `${storeId}|${day}`;
    const prev = counts.get(key);
    if (prev) prev.units += 1;
    else counts.set(key, { store_id: storeId, day, units: 1 });
  }

  return {
    rows: [...counts.values()].map((r) => ({
      store_id: r.store_id,
      date_from: r.day,
      date_to: r.day,
      units: r.units,
    })),
    unknownStores,
    skippedOutside,
    excluded,
    unmatchedStoreDeals,
  };
}

/**
 * Replace Media Cost sales for a date range with Scout Motility deals (A&L only).
 * Stores one row per store per contract day (units = deals that day).
 * `routine` runs (daily cron) leave hand-entered monthly totals alone.
 */
export async function syncScoutSalesForClient(
  sb: SupabaseClient,
  client: Pick<Client, 'id' | 'slug' | 'timezone'>,
  range?: { from: string; to: string },
  opts: { routine?: boolean } = {},
): Promise<{ ok: boolean; rows: number; message: string }> {
  if (client.slug !== SCOUT_AL_SLUG) {
    return { ok: false, rows: 0, message: 'Scout sales sync is only enabled for A&L RV Sales.' };
  }
  if (!env.scout.configured()) {
    return { ok: false, rows: 0, message: 'SCOUT_RV_API_KEY is missing on the server.' };
  }

  // Default matches the daily cron. Manual Data page always passes dates.
  const today = new Date().toISOString().slice(0, 10);
  const { from, to } = range ?? scoutSalesRange({ from: today, to: today });
  const routine = opts.routine ?? !range;

  try {
    const stores = await loadStores(sb, client.id);
    const res = await logRun(sb, client.id, 'scout_sales', async () => {
      const { deals, total } = await fetchScoutSalesByContract({
        apiKey: env.scout.apiKey(),
        tenant: SCOUT_AL_TENANT,
        from,
        to,
      });
      if (deals.length < total) {
        throw new Error(`Scout sales API returned ${deals.length} of ${total} deals. Saved sales were left unchanged.`);
      }
      const agg = aggregateScoutSalesByStoreDay(deals, stores, { from, to });

      const existing: { id: string; store_id: string; date_from: string; date_to: string; units: number }[] = [];
      for (let i = 0; ; i += 1000) {
        const { data, error } = await sb
          .from('wheeler_reports_sales')
          .select('id, store_id, date_from, date_to, units')
          .eq('client_id', client.id)
          .lte('date_from', to)
          .gte('date_to', from)
          .order('id')
          .range(i, i + 999);
        if (error) throw new Error(error.message);
        existing.push(...(data ?? []));
        if (!data || data.length < 1000) break;
      }

      const plan = planSalesWrite(agg.rows, existing, { from, to, keepManual: routine });
      if ((routine || !deals.length) && plan.unitsBefore > 0 && plan.unitsAfter < plan.unitsBefore / 2) {
        throw new Error(`Scout returned ${plan.unitsAfter} sales for ${from} to ${to}, but ${plan.unitsBefore} are saved. Saved sales were left unchanged.`);
      }

      // Write first, then drop days that no longer have sales, so a failure can't empty the range.
      for (let i = 0; i < plan.write.length; i += 500) {
        const chunk = plan.write.slice(i, i + 500).map((r) => ({
          ...r,
          client_id: client.id,
        }));
        const { error } = await sb.from('wheeler_reports_sales').upsert(chunk, {
          onConflict: 'client_id,store_id,date_from,date_to',
        });
        if (error) throw new Error(error.message);
      }
      for (let i = 0; i < plan.removeIds.length; i += 100) {
        const { error } = await sb
          .from('wheeler_reports_sales')
          .delete()
          .eq('client_id', client.id)
          .in('id', plan.removeIds.slice(i, i + 100));
        if (error) throw new Error(error.message);
      }

      const unknown = Object.entries(agg.unknownStores)
        .map(([k, n]) => `${k} (${n})`)
        .join(', ');

      return {
        rows: plan.write.length,
        message:
          `Scout sales: ${plan.unitsAfter} deals → ${plan.write.length} store-days for ${from} to ${to} by contract date` +
          ` (was ${plan.unitsBefore}). Replaced ${plan.replaced} prior sales rows.` +
          (agg.excluded ? ` ${agg.excluded} deals left out (deal type 3 or $0).` : '') +
          (plan.kept.length ? ` Kept ${plan.kept.length} hand-entered monthly totals.` : '') +
          (unknown ? ` No store matched: ${unknown}.` : ''),
      };
    });
    return { ok: true, rows: res.rows, message: res.message ?? 'Saved.' };
  } catch (e) {
    return { ok: false, rows: 0, message: e instanceof Error ? e.message : String(e) };
  }
}

function optSalesUrl() {
  return (
    process.env.SCOUT_RV_SALES_URL ||
    DEFAULT_SALES_URL
  );
}

export function resolveDealStoreId(
  deal: ScoutDeal,
  stores: Pick<Store, 'id' | 'lead_locations' | 'name'>[],
): string | null {
  const byLocation = new Map<string, string>();
  for (const s of stores) {
    byLocation.set(s.name.trim().toLowerCase(), s.id);
    for (const loc of s.lead_locations || []) byLocation.set(loc.trim().toLowerCase(), s.id);
  }
  for (const k of locationKeys(deal.store)) {
    const id = byLocation.get(k);
    if (id) return id;
  }
  return null;
}

/** Map Scout deals into the Media Cost sales list rows. */
export function mapScoutDealsForList(
  deals: ScoutDeal[],
  stores: Pick<Store, 'id' | 'lead_locations' | 'name'>[],
  opts: { from: string; to: string; storeName?: string | null },
): ScoutSaleListRow[] {
  const nameOf = (id: string | null) =>
    (id && stores.find((s) => s.id === id)?.name) || 'Unassigned';
  const wantStore = (opts.storeName || '').trim();
  const rows: ScoutSaleListRow[] = [];

  for (const deal of deals) {
    const day = saleDay(deal);
    if (!day || day < opts.from || day > opts.to || !isCountedSale(deal)) continue;
    const storeId = resolveDealStoreId(deal, stores);
    const storeName = nameOf(storeId);
    if (wantStore && wantStore !== 'All stores' && storeName !== wantStore) continue;

    const v = deal.vehicle || {};
    const unit = [v.year, v.make, v.line || v.model, v.type].filter(Boolean).join(' ').trim() || '—';
    rows.push({
      date: day,
      store: storeName,
      deal_number: String(deal.deal_number || deal.deal_id || '—'),
      condition: String(deal.condition || '—'),
      stock: String(v.stock_number || '—'),
      unit,
      price: deal.sold_price == null || !Number.isFinite(Number(deal.sold_price)) ? null : Number(deal.sold_price),
      sales_rep: String(deal.sales_rep || '—'),
      dms_source: String(deal.dms_lead_source || '').trim() || '(blank)',
      match: String(deal.match?.status || '').trim() || '(blank)',
    });
  }

  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.deal_number.localeCompare(b.deal_number)));
}
