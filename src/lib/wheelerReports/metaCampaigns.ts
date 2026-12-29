// How Facebook website leads are attached to Meta campaigns.
// Shared by the report table and the leads drill-down so both agree.
import { monthEnd, monthStart, overlapDays, prorate } from './dates';
import { inGap, type SpendCoverage } from './spendCoverage';
import type { AdStat, Lead } from './types';

export type MetaLeadType = 'Paid' | 'Referral' | 'Organic';

export function metaLeadType(l: Pick<Lead, 'medium'>): MetaLeadType {
  const m = (l.medium || '').toLowerCase().trim();
  if (m === 'cpc' || m === 'cpm' || m === 'ppc' || m.startsWith('paid')) return 'Paid';
  if (m === 'referral') return 'Referral';
  return 'Organic';
}

/** Account-daily warehouse rows (wh-acct-*). Campaign-daily rows also use group "Warehouse". */
export const isWarehouseMetaAccount = (id: string) => id.startsWith('wh-acct-');
export const isManualMeta = (a: Pick<AdStat, 'campaign_id' | 'source'>) => a.source === 'manual' || a.campaign_id.startsWith('manual-');
export const isNumericTag = (s: string) => /^\d{6,}$/.test(s);

export type MetaCampaign = {
  id: string;
  name: string;
  store_id: string | null;
  spend: number;
  from: string;
  to: string;
  /** Rows with no real Meta campaign ID (hand-entered, or an export without IDs). */
  bucket: boolean;
  manual: boolean;
};

const norm = (s: string) => s.toLowerCase().replace(/[_\s]+/g, ' ').trim();

export function metaCampaigns(meta: AdStat[], from: string, to: string, storeName: (id: string) => string | undefined): Map<string, MetaCampaign> {
  const out = new Map<string, MetaCampaign>();
  for (const a of meta) {
    let c = out.get(a.campaign_id);
    if (!c) {
      const manual = isManualMeta(a);
      const store = a.store_id ? storeName(a.store_id) : undefined;
      c = {
        id: a.campaign_id,
        name: manual ? `Facebook spend entered by hand${store ? ` (${store})` : ''}` : a.campaign_name || 'Meta campaign ' + a.campaign_id,
        store_id: a.store_id,
        spend: 0,
        from: a.date_from,
        to: a.date_to,
        bucket: !isWarehouseMetaAccount(a.campaign_id) && !isNumericTag(a.campaign_id),
        manual,
      };
      out.set(a.campaign_id, c);
    }
    c.spend += a.cost * prorate(a.date_from, a.date_to, from, to);
    if (a.date_from < c.from) c.from = a.date_from;
    if (a.date_to > c.to) c.to = a.date_to;
  }
  return out;
}

/** Returns the campaign id a lead belongs to, or an "utm:" / "none:" key when unmatched. */
export function metaMatcher(camps: Map<string, MetaCampaign>, coverage: SpendCoverage | null) {
  const list = [...camps.values()].sort((a, b) => b.spend - a.spend || (a.id < b.id ? -1 : 1));
  const accounts = list.filter((c) => isWarehouseMetaAccount(c.id));
  const real = list.filter((c) => !isWarehouseMetaAccount(c.id));
  const cache = new Map<string, string>();

  const match = (tag: string, storeId: string | null, type: MetaLeadType, day: string): string => {
    const unmatched = tag ? 'utm:' + tag : 'none:' + type;
    if (tag && camps.has(tag)) return tag;
    if (camps.size === 0 || inGap(coverage, day)) return unmatched;

    const m = monthStart(day), mEnd = monthEnd(m);
    const active = (c: MetaCampaign) => overlapDays(c.from, c.to, m, mEnd) > 0;
    const own = storeId ? real.filter((c) => c.store_id === storeId && active(c)) : [];

    if (tag && !isNumericTag(tag)) {
      const key = norm(tag);
      const named = [...own, ...real.filter((c) => active(c))].filter((c) => !c.manual);
      const exact = named.find((c) => norm(c.name) === key);
      if (exact) return exact.id;
      if (type === 'Paid' && key.length >= 4) {
        const part = own.find((c) => !c.manual && norm(c.name).includes(key));
        if (part) return part.id;
      }
    }
    if (type !== 'Paid') return unmatched;

    // A real campaign ID that matches nothing is a different campaign: only fold it
    // into rows that carry no campaign ID of their own.
    const fallback = isNumericTag(tag) ? own.find((c) => c.bucket) : own[0];
    if (fallback) return fallback.id;

    if (!real.some(active) || !real.length) {
      const acct = accounts.find(active);
      if (acct) return acct.id;
    }
    return unmatched;
  };

  return (l: Pick<Lead, 'campaign' | 'store_id' | 'medium' | 'lead_date'>) => {
    const tag = (l.campaign || '').trim();
    const type = metaLeadType(l);
    const k = [tag, l.store_id, type, l.lead_date].join('\u0001');
    let v = cache.get(k);
    if (v === undefined) { v = match(tag, l.store_id, type, l.lead_date); cache.set(k, v); }
    return v;
  };
}

/** Label for leads that matched no spend row. */
export function unmatchedMetaLabel(key: string, known?: Record<string, string>, store?: string): string {
  if (key === 'none:Paid') return 'Paid, no campaign tagged';
  if (key === 'none:Referral') return 'facebook.com referral';
  if (key.startsWith('none:')) return 'Organic, no campaign tagged';
  const tag = key.slice(4);
  if (known?.[tag]) return known[tag];
  if (!isNumericTag(tag)) return tag;
  return `Meta campaign ${tag}${store ? ` (${store})` : ''}`;
}

/** Most common store among a campaign's leads, used to label campaigns we have no name for. */
export function mainStore(leads: Pick<Lead, 'store_id'>[], storeName: (id: string) => string | undefined): string | undefined {
  const n = new Map<string, number>();
  for (const l of leads) if (l.store_id) n.set(l.store_id, (n.get(l.store_id) || 0) + 1);
  const top = [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  return top ? storeName(top[0]) : undefined;
}
