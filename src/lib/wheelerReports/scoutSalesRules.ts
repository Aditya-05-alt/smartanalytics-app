// Which Scout RV deals count as A&L sales, and on which day.
// This matches A&L's own Motility report (checked per store for November 2026).
import { addDays, daysIncl } from './dates';

type DealFields = {
  contract_date?: string | null;
  deal_type?: string | number | null;
  sold_price?: number | string | null;
};

/** Scout filters /sales by sold date. Contract dates have fallen 9 days before to 188 days after it. */
export const SOLD_LOOKBACK_DAYS = 240;
export const SOLD_LOOKAHEAD_DAYS = 30;

/** Motility deal type 3 (low-priced used units and non-RV trade-ins) is not in their sales counts. */
const EXCLUDED_DEAL_TYPES = new Set(['3']);

export function dealDay(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = String(raw).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

/** Sales are dated by contract date. */
export const saleDay = (deal: DealFields) => dealDay(deal.contract_date);

export function isCountedSale(deal: DealFields): boolean {
  if (EXCLUDED_DEAL_TYPES.has(String(deal.deal_type ?? '').trim())) return false;
  if (deal.sold_price == null || deal.sold_price === '') return true;
  return !(Number(deal.sold_price) <= 0);
}

/** Contract days re-pulled by each scheduled sync, so late deals are picked up. */
export const scoutSalesLookbackDays = () => {
  const n = Number(process.env.SCOUT_SALES_LOOKBACK_DAYS || '90');
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 365) : 90;
};

/** Widen a routine window to at least the sales lookback. */
export function scoutSalesRange(range: { from: string; to: string }) {
  const wide = addDays(range.to, -(scoutSalesLookbackDays() - 1));
  return { from: wide < range.from ? wide : range.from, to: range.to };
}

/** Sold-date windows that together hold every deal contracted in [from, to]. */
export function soldWindowsFor(from: string, to: string, today: string): { from: string; to: string }[] {
  const start = addDays(from, -SOLD_LOOKBACK_DAYS);
  const latest = addDays(today > to ? today : to, 1);
  const padded = addDays(to, SOLD_LOOKAHEAD_DAYS);
  const end = padded < latest ? padded : latest;
  const span = daysIncl(start, end);
  const parts = Math.min(4, Math.ceil(span / 90));
  const size = Math.ceil(span / parts);
  const out: { from: string; to: string }[] = [];
  for (let f = start; f <= end; f = addDays(f, size)) {
    const t = addDays(f, size - 1);
    out.push({ from: f, to: t < end ? t : end });
  }
  return out;
}

type SaleRow = { store_id: string; date_from: string; date_to: string; units: number };

/**
 * Decide what a sync writes. Routine runs keep hand-entered period totals; a manual
 * run replaces the ones that fit inside its dates. Totals that reach outside are always kept.
 */
export function planSalesWrite<T extends SaleRow>(
  rows: T[],
  existing: (SaleRow & { id: string })[],
  opts: { from: string; to: string; keepManual: boolean },
) {
  const spans = existing.filter((r) => r.date_from !== r.date_to);
  const kept = spans.filter((r) => opts.keepManual || r.date_from < opts.from || r.date_to > opts.to);
  const keptIds = new Set(kept.map((r) => r.id));
  const write = rows.filter((r) => !kept.some((k) => k.store_id === r.store_id && r.date_from >= k.date_from && r.date_from <= k.date_to));
  const key = (r: SaleRow) => `${r.store_id}|${r.date_from}|${r.date_to}`;
  const keys = new Set(write.map(key));
  const replaceable = existing.filter((r) => !keptIds.has(r.id));
  const sum = (list: SaleRow[]) => list.reduce((s, r) => s + Number(r.units), 0);
  return {
    write,
    kept,
    removeIds: replaceable.filter((r) => !keys.has(key(r))).map((r) => r.id),
    replaced: replaceable.length,
    unitsBefore: sum(replaceable),
    unitsAfter: sum(write),
  };
}
