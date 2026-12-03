// Builds every table of the monthly marketing report for a date range.
// Pure function: give it the rows, get the numbers. Covered by tests/report.test.ts.
//
// Spend rules
// - Every spend row (ad platform, media, other cost) is spread evenly over the days it covers,
//   and only the part inside the selected dates counts.
// - Total spend for a month = that month's media spend per store, when it has been entered,
//   otherwise Google Ads + Meta Ads spend. Client "other costs" are added on top either way.
import { daysIncl, monthEnd, monthsIn, overlapDays, prorate } from './dates';
import { SHARED_LABEL, channelFor, googleGroupFor } from './campaigns';
import { SOURCE_COLUMNS, type SourceKey, formGroup, isExcludedLeadSource, isGoogleAds, isMeta, sourceBucket } from './leadSources';
import type { AdStat, Lead, MediaSpend, OtherCost, Sale, Store } from './types';

export type ReportInput = {
  stores: Pick<Store, 'id' | 'name' | 'sort'>[];
  leads: Lead[];
  ads: AdStat[];
  media: MediaSpend[];
  sales: Sale[];
  other: OtherCost[];
  from: string;
  to: string;
  /** When true (default), count one lead per person_hash. When false, count every form fill. */
  uniquePeople?: boolean;
};

export const ALL = 'All stores';
export const UNASSIGNED = 'Unassigned store';

const div = (a: number, b: number) => (b ? a / b : null);
const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0);

/**
 * Scout / Media Cost lead counts are unique people, not every form fill.
 * person_hash is Scout email_sha256 when present (same idea as unique=true).
 * Keep the earliest row per person_hash (fallback: external_id).
 */
export function uniqueLeadsByPerson<T extends Pick<Lead, 'external_id' | 'lead_date'> & { person_hash?: string | null }>(
  leads: T[],
): T[] {
  const best = new Map<string, T>();
  for (const l of leads) {
    const key = String(l.person_hash || '').trim() || l.external_id;
    const prev = best.get(key);
    if (
      !prev ||
      l.lead_date < prev.lead_date ||
      (l.lead_date === prev.lead_date && l.external_id < prev.external_id)
    ) {
      best.set(key, l);
    }
  }
  return [...best.values()];
}

export function buildReport(input: ReportInput) {
  const { from, to } = input;
  const uniquePeople = input.uniquePeople !== false;
  const stores = [...input.stores].sort((a, b) => a.sort - b.sort);
  const nameOf = (id: string | null) => (id ? stores.find((s) => s.id === id)?.name ?? UNASSIGNED : UNASSIGNED);

  const inRange = input.leads.filter((l) => l.lead_date >= from && l.lead_date <= to);
  // Total Leads: Scout-style unique across all sources (distinct email / person_hash).
  const leads = uniquePeople ? uniqueLeadsByPerson(inRange) : inRange;
  const ads = input.ads.filter((a) => overlapDays(a.date_from, a.date_to, from, to) > 0);
  const share = (a: AdStat) => prorate(a.date_from, a.date_to, from, to);
  const google = ads.filter((a) => a.platform === 'google');
  const meta = ads.filter((a) => a.platform === 'meta');
  // Channel tables unique independently (Scout summary: uniques counted per grouping).
  const channelUnique = <T extends Parameters<typeof uniqueLeadsByPerson>[0][number]>(rows: T[]) =>
    uniquePeople ? uniqueLeadsByPerson(rows) : rows;
  // Store list for tables: RV Trader is excluded from this pool; Unassigned only when
  // remaining leads (incl. Facebook) lack a store.
  const storeLeadPool = leads.filter((l) => !isExcludedLeadSource(l));
  const storeLabels = [...stores.map((s) => s.name), ...(storeLeadPool.some((l) => !l.store_id) ? [UNASSIGNED] : [])];

  // ----- Total spend by store, month by month ---------------------------------
  const spend: Record<string, number> = Object.fromEntries([...storeLabels, ALL].map((s) => [s, 0]));
  const basis: { month: string; kind: 'media' | 'ads' }[] = [];
  for (const m of monthsIn(from, to)) {
    const mEnd = monthEnd(m), mFrom = from > m ? from : m, mTo = to < mEnd ? to : mEnd;
    const monthShare = overlapDays(m, mEnd, mFrom, mTo) / daysIncl(m, mEnd);
    const media = input.media.filter((r) => r.month === m);
    if (media.length) {
      basis.push({ month: m, kind: 'media' });
      for (const r of media) { const v = r.amount * monthShare; spend[nameOf(r.store_id)] = (spend[nameOf(r.store_id)] || 0) + v; spend[ALL] += v; }
    } else {
      basis.push({ month: m, kind: 'ads' });
      for (const a of ads) {
        const v = a.cost * prorate(a.date_from, a.date_to, mFrom, mTo);
        if (!v) continue;
        if (a.store_id) spend[nameOf(a.store_id)] = (spend[nameOf(a.store_id)] || 0) + v;
        spend[ALL] += v;
      }
    }
    for (const c of input.other.filter((r) => r.month === m)) {
      const v = c.amount * monthShare;
      if (c.store_id) spend[nameOf(c.store_id)] = (spend[nameOf(c.store_id)] || 0) + v;
      spend[ALL] += v;
    }
  }

  // ----- Leads by store and source -------------------------------------------
  // RV Trader stays at 0 in this table; Facebook website leads are counted per store.
  const empty = () => Object.fromEntries(SOURCE_COLUMNS.map((c) => [c.key, 0])) as Record<SourceKey, number>;
  const bySource: Record<string, Record<SourceKey, number>> = Object.fromEntries([...storeLabels, ALL].map((s) => [s, empty()]));
  for (const l of storeLeadPool) {
    const k = sourceBucket(l);
    if (k === 'rv_trader') continue;
    bySource[nameOf(l.store_id)][k]++;
    bySource[ALL][k]++;
  }
  const leadCount = (s: string) => sum(SOURCE_COLUMNS as unknown as { key: SourceKey }[], (c) => bySource[s][c.key]);
  const leadsTotal = leadCount(ALL);
  const leadsByStore = [...storeLabels, ALL].map((s) => ({
    store: s, total_spend: spend[s] || 0, leads: leadCount(s), ...bySource[s], share: div(leadCount(s), leadsTotal) ?? 0,
  }));

  // ----- Leads by channel (one row per source bucket) --------------------------
  // Spend / CPL only for paid channels we can attribute: Google Ads + Facebook.
  // All channels spend matches Total spend (ads + media + other for the range).
  const gSpendEarly = sum(google, (a) => a.cost * share(a));
  const mSpendEarly = sum(meta, (a) => a.cost * share(a));
  const channelSpend = (key: SourceKey): number | null => {
    if (key === 'google_ads') return google.length ? gSpendEarly : null;
    if (key === 'facebook') return meta.length ? mSpendEarly : null;
    return null;
  };
  const allChannelSpend = spend[ALL] || 0;
  const leadsByChannel = [
    ...SOURCE_COLUMNS.map((c) => {
      // RV Trader is excluded from store totals but still listed here when present.
      const n = c.key === 'rv_trader'
        ? leads.filter((l) => sourceBucket(l) === 'rv_trader').length
        : bySource[ALL][c.key];
      const sp = channelSpend(c.key);
      const shareBase = c.key === 'rv_trader' ? leads.length : leadsTotal;
      return {
        channel: c.label,
        source_key: c.key,
        leads: n,
        share: div(n, shareBase) ?? 0,
        spend: sp,
        cost_per_lead: sp == null ? null : div(sp, n),
      };
    }).filter((r) => r.leads > 0 || (r.spend != null && r.spend > 0)),
    {
      channel: 'All channels',
      source_key: 'all' as const,
      leads: leadsTotal,
      share: leadsTotal ? 1 : 0,
      spend: allChannelSpend,
      cost_per_lead: div(allChannelSpend, leadsTotal),
    },
  ];

  // ----- Google Ads by store -------------------------------------------------
  // Leads may carry either the Google campaign id or the campaign name (GA4/UTM).
  const googleById = new Map(google.map((a) => [a.campaign_id, a]));
  const googleByName = new Map<string, AdStat>();
  for (const a of google) {
    const key = a.campaign_name.trim().toLowerCase();
    if (key && !googleByName.has(key)) googleByName.set(key, a);
  }
  const resolveGoogleAd = (campaign: string) => {
    const raw = campaign.trim();
    if (!raw) return null;
    const exact = googleById.get(raw) ?? googleByName.get(raw.toLowerCase());
    if (exact) return exact;
    // Soft name match: lead tag is contained in an ads name, or the reverse.
    const low = raw.toLowerCase();
    if (!/^\d+$/.test(raw) && low.includes('|')) {
      for (const [name, ad] of googleByName) {
        if (name.includes(low) || low.includes(name)) return ad;
      }
    }
    return null;
  };
  /** Always derive group from campaign name so location (TN Jackson, etc.) is kept. */
  const groupOfAd = (a: AdStat) =>
    googleGroupFor(a.campaign_name, a.channel || channelFor(a.campaign_name));
  const groupForLead = (campaign: string) => {
    const ad = resolveGoogleAd(campaign);
    if (ad) return groupOfAd(ad);
    const raw = campaign.trim();
    // Fall back to Wheeler naming convention when the lead only has a campaign name.
    if (raw.includes('|')) return googleGroupFor(raw, channelFor(raw));
    return null;
  };
  const sharedGoogle = new Set(google.filter((a) => !a.store_id).map((a) => a.campaign_id));
  const gLeads = channelUnique(inRange.filter(isGoogleAds));
  const gStoreOf = (l: Lead) => {
    const ad = resolveGoogleAd(l.campaign);
    if (ad && sharedGoogle.has(ad.campaign_id)) return SHARED_LABEL;
    if (sharedGoogle.has(l.campaign)) return SHARED_LABEL;
    return nameOf(l.store_id);
  };
  const gLabels = [...stores.map((s) => s.name), ...(gLeads.some((l) => !l.store_id) ? [UNASSIGNED] : []), SHARED_LABEL];
  const googleByStore = [...gLabels, ALL].map((s) => {
    const sp = s === ALL ? sum(google, (a) => a.cost * share(a)) : sum(google.filter((a) => (a.store_id ? nameOf(a.store_id) : SHARED_LABEL) === s), (a) => a.cost * share(a));
    const n = s === ALL ? gLeads.length : gLeads.filter((l) => gStoreOf(l) === s).length;
    return { store: s, spend: sp, leads: n, cost_per_lead: div(sp, n) };
  }).filter((r) => r.store === ALL || r.store !== SHARED_LABEL || r.spend || r.leads);

  // ----- Google Ads by campaign group -----------------------------------------
  type Agg = { campaigns: Set<string>; cost: number; impressions: number; clicks: number; isImpr: number; isElig: number; leads: number };
  const newAgg = (): Agg => ({ campaigns: new Set(), cost: 0, impressions: 0, clicks: 0, isImpr: 0, isElig: 0, leads: 0 });
  const groups: Record<string, Agg> = {};
  const allG = newAgg();
  const addIS = (g: Agg, a: AdStat, f: number) => {
    const is = a.search_impression_share;
    if (is != null && is > 0) { g.isImpr += a.impressions * f; g.isElig += (a.impressions * f) / is; }
  };
  for (const a of google) {
    const f = share(a);
    const groupKey = groupOfAd(a);
    for (const g of [groups[groupKey] ??= newAgg(), allG]) {
      g.campaigns.add(a.campaign_id); g.cost += a.cost * f; g.impressions += a.impressions * f; g.clicks += a.clicks * f;
    }
    addIS(groups[groupKey], a, f);
    if (a.channel === 'Search' || groupKey.startsWith('Search |')) addIS(allG, a, f);
  }
  for (const l of gLeads) {
    const g = groupForLead(l.campaign);
    if (g) (groups[g] ??= newAgg()).leads++;
    allG.leads++;
  }
  const groupRow = (group: string, g: Agg) => ({
    group, campaigns: g.campaigns.size, cost: g.cost, impressions: Math.round(g.impressions), clicks: Math.round(g.clicks),
    cpc: div(g.cost, g.clicks), ctr: div(g.clicks, g.impressions), search_is: g.isElig ? g.isImpr / g.isElig : null,
    leads: g.leads, cost_per_lead: div(g.cost, g.leads),
  });
  const googleByGroup = [
    ...Object.entries(groups).sort((a, b) => b[1].cost - a[1].cost).map(([k, g]) => groupRow(k, g)),
    groupRow('All campaigns', allG),
  ];

  // ----- Google Ads by location (store from campaign name / campaign_terms) ---
  // Same metrics as campaign group, but split by store when Wheeler names include
  // a location ("… | TN Jackson", "… | NC Greenville"). Shared / unmatched → SHARED_LABEL.
  const locGroups: Record<string, Agg> = {};
  const allLoc = newAgg();
  const locOfAd = (a: AdStat) => (a.store_id ? nameOf(a.store_id) : SHARED_LABEL);
  for (const a of google) {
    const f = share(a);
    const loc = locOfAd(a);
    for (const g of [locGroups[loc] ??= newAgg(), allLoc]) {
      g.campaigns.add(a.campaign_id);
      g.cost += a.cost * f;
      g.impressions += a.impressions * f;
      g.clicks += a.clicks * f;
    }
    addIS(locGroups[loc], a, f);
    if (a.channel === 'Search') addIS(allLoc, a, f);
  }
  for (const l of gLeads) {
    const loc = gStoreOf(l);
    (locGroups[loc] ??= newAgg()).leads++;
    allLoc.leads++;
  }
  const locRow = (location: string, g: Agg) => ({
    location,
    campaigns: g.campaigns.size,
    cost: g.cost,
    impressions: Math.round(g.impressions),
    clicks: Math.round(g.clicks),
    cpc: div(g.cost, g.clicks),
    ctr: div(g.clicks, g.impressions),
    search_is: g.isElig ? g.isImpr / g.isElig : null,
    leads: g.leads,
    cost_per_lead: div(g.cost, g.leads),
  });
  const googleByLocation = [
    ...Object.entries(locGroups)
      .filter(([k, g]) => k !== SHARED_LABEL || g.cost > 0 || g.leads > 0)
      .sort((a, b) => {
        // Real stores first (by cost), shared last among detail rows.
        if (a[0] === SHARED_LABEL) return 1;
        if (b[0] === SHARED_LABEL) return -1;
        return b[1].cost - a[1].cost;
      })
      .map(([k, g]) => locRow(k, g)),
    locRow('All locations', allLoc),
  ];

  // ----- Meta (Facebook / Instagram) -----------------------------------------
  const fbLeads = channelUnique(inRange.filter(isMeta));
  const metaPlatformLeads = (rows: AdStat[]) =>
    Math.round(sum(rows, (a) => (a.platform_leads ?? 0) * share(a)));
  // Prefer Scout/website Facebook leads when present. Manual Meta platform_leads
  // (or empty warehouse leads) must not override Scout counts.
  const metaHasPlatformLeads =
    fbLeads.length === 0 && meta.some((a) => (a.platform_leads ?? 0) > 0);
  const metaSpendOf = (rows: AdStat[]) => sum(rows, (a) => a.cost * share(a));
  // Warehouse Meta is account-daily (store_id null). Split that shared spend across
  // stores by Facebook website-lead share so Cost / lead is readable per store.
  // Campaign-level Meta with store_id stays on that store only.
  const sharedMetaSpend = metaSpendOf(meta.filter((a) => !a.store_id));
  const fbLeadsForStore = (s: string) => fbLeads.filter((l) => nameOf(l.store_id) === s).length;
  const fbLeadAllocBase = sum(storeLabels, (s) => fbLeadsForStore(s));
  const metaByStore = [...storeLabels, SHARED_LABEL, ALL].map((s) => {
    if (s === ALL) {
      const sp = metaSpendOf(meta);
      const n = metaHasPlatformLeads ? metaPlatformLeads(meta) : fbLeads.length;
      return { store: s, spend: sp, leads: n, cost_per_lead: div(sp, n) };
    }
    if (s === SHARED_LABEL) {
      // Only leftover shared Meta when there are no store leads to allocate by.
      const sp = fbLeadAllocBase > 0 ? 0 : sharedMetaSpend;
      const n = metaHasPlatformLeads ? metaPlatformLeads(meta.filter((a) => !a.store_id)) : 0;
      return { store: s, spend: sp, leads: n, cost_per_lead: div(sp, n) };
    }
    const directRows = meta.filter((a) => a.store_id && nameOf(a.store_id) === s);
    const direct = metaSpendOf(directRows);
    const storeFb = fbLeadsForStore(s);
    const allocated = fbLeadAllocBase > 0 ? sharedMetaSpend * (storeFb / fbLeadAllocBase) : 0;
    const sp = direct + allocated;
    const n = metaHasPlatformLeads ? metaPlatformLeads(directRows) : storeFb;
    return { store: s, spend: sp, leads: n, cost_per_lead: div(sp, n) };
  }).filter((r) => r.store !== SHARED_LABEL || r.spend);

  const typeOfLead = (l: Lead) => {
    const m = l.medium.toLowerCase().trim();
    if (m === 'cpc' || m === 'paid' || m.startsWith('paid ')) return 'Paid';
    if (m === 'referral') return 'Referral';
    return 'Organic';
  };
  // Account-daily only (wh-acct-*). Campaign-daily warehouse rows also use
  // campaign_group "Warehouse" but must stay real campaigns for Facebook by campaign.
  const isWarehouseMetaRow = (a: AdStat) => a.campaign_id.startsWith('wh-acct-');
  type MetaAgg = { name: string; type: string; spend: number | null; impressions: number; clicks: number; platform_leads: number; leads: Lead[]; warehouseAcct?: boolean };
  const camps = new Map<string, MetaAgg>();
  for (const a of meta) {
    const c = camps.get(a.campaign_id) ?? {
      name: a.campaign_name || 'Meta campaign ' + a.campaign_id,
      type: 'Paid',
      spend: 0,
      impressions: 0,
      clicks: 0,
      platform_leads: 0,
      leads: [],
      warehouseAcct: isWarehouseMetaRow(a),
    };
    const f = share(a);
    c.spend = (c.spend ?? 0) + a.cost * f; c.impressions += a.impressions * f; c.clicks += a.clicks * f; c.platform_leads += (a.platform_leads ?? 0) * f;
    if (isWarehouseMetaRow(a)) c.warehouseAcct = true;
    camps.set(a.campaign_id, c);
  }
  // Map website FB leads onto Meta campaigns by campaign id, then by store's Meta campaign.
  // Warehouse Meta is account-daily (wh-acct-*) — paid Scout leads never match those IDs,
  // so attach paid website leads to the account spend row for Cost / lead.
  const metaIdByStore = new Map<string, string>();
  for (const a of meta) {
    if (a.store_id && !metaIdByStore.has(a.store_id)) metaIdByStore.set(a.store_id, a.campaign_id);
  }
  const warehouseAcctIds = [...camps.entries()].filter(([, c]) => c.warehouseAcct).map(([id]) => id);
  const warehouseMetaOnly = meta.length > 0 && meta.every(isWarehouseMetaRow);
  for (const l of fbLeads) {
    const id = l.campaign.trim();
    const byStore = l.store_id ? metaIdByStore.get(l.store_id) : undefined;
    const paid = typeOfLead(l) === 'Paid';
    const key =
      id && camps.has(id) ? id
        : byStore && camps.has(byStore) ? byStore
          : warehouseMetaOnly && paid && warehouseAcctIds.length ? warehouseAcctIds[0]
            : id ? 'utm:' + id
              : 'none:' + typeOfLead(l);
    const c = camps.get(key) ?? {
      name: id ? (/^\d{6,}$/.test(id) ? 'Meta campaign ' + id : id) : typeOfLead(l) === 'Paid' ? 'Paid, no campaign tagged' : typeOfLead(l) === 'Referral' ? 'facebook.com referral' : 'Organic, no campaign tagged',
      type: typeOfLead(l), spend: null, impressions: 0, clicks: 0, platform_leads: 0, leads: [],
    };
    c.leads.push(l);
    camps.set(key, c);
  }
  // Website-lead counts always prefer Scout when present; platform_leads is fallback only.
  const fbLeadTotal = metaHasPlatformLeads ? metaPlatformLeads(meta) : fbLeads.length;
  const metaLeadCount = (c: Pick<MetaAgg, 'platform_leads' | 'leads'>) =>
    metaHasPlatformLeads ? Math.round(c.platform_leads) : c.leads.length;
  const metaRow = (c: Pick<MetaAgg, 'name' | 'type' | 'spend' | 'impressions' | 'clicks' | 'platform_leads' | 'leads' | 'warehouseAcct'>) => {
    const leadN = metaLeadCount(c);
    return {
      campaign: c.name, type: c.type, spend: c.spend, impressions: Math.round(c.impressions), clicks: Math.round(c.clicks),
      ctr: div(c.clicks, c.impressions), cpc: c.spend == null ? null : div(c.spend, c.clicks), platform_leads: Math.round(c.platform_leads),
      // Keep Website leads / CPL / share on the same lead denominator.
      leads: leadN, share: div(leadN, fbLeadTotal) ?? 0,
      cost_per_lead: c.spend == null ? null : div(c.spend, leadN),
      price_unlock: c.leads.filter((l) => l.lead_type === 'unlock_price').length,
      payment_calc: c.leads.filter((l) => l.lead_type === 'financing').length,
      other_forms: c.leads.filter((l) => l.lead_type !== 'unlock_price' && l.lead_type !== 'financing').length,
      // Warehouse account rows roll up many UTM campaigns — don't filter leads by this label.
      link_campaign: c.warehouseAcct || c.name === 'All Facebook' ? null : c.name,
    };
  };
  const metaList = [...camps.values()];
  const metaByCampaign = [
    ...metaList.map(metaRow).filter((r) => r.leads || r.spend || r.platform_leads).sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0) || b.leads - a.leads),
    metaRow({ name: 'All Facebook', type: '', spend: sum(meta, (a) => a.cost * share(a)), impressions: sum(metaList, (c) => c.impressions), clicks: sum(metaList, (c) => c.clicks), platform_leads: sum(metaList, (c) => c.platform_leads), leads: fbLeads }),
  ];

  // ----- Other costs -----------------------------------------------------------
  const otherRows = input.other
    .map((c) => {
      const month = String(c.month).slice(0, 10);
      return {
        ...c,
        month,
        part: overlapDays(month, monthEnd(month), from, to) / daysIncl(month, monthEnd(month)),
      };
    })
    .filter((c) => c.part > 0);
  const otherTotal = sum(otherRows, (c) => c.amount * c.part);
  // Empty arrays (not a zero total row) so the report UI can show the empty message.
  const otherByStore = !otherRows.length ? [] : [
    ...[...new Set(otherRows.map((c) => (c.store_id ? nameOf(c.store_id) : ALL + ' (shared)')))]
      .sort((a, b) => storeLabels.indexOf(a) - storeLabels.indexOf(b))
      .map((s) => {
        const cs = otherRows.filter((c) => (c.store_id ? nameOf(c.store_id) : ALL + ' (shared)') === s);
        return { store: s, entries: cs.length, amount: sum(cs, (c) => c.amount * c.part) };
      }),
    { store: ALL, entries: otherRows.length, amount: otherTotal },
  ];
  const heads = [...new Set(otherRows.map((c) => c.head))];
  const otherByHead = !otherRows.length ? [] : [
    ...heads.map((h) => {
      const cs = otherRows.filter((c) => c.head === h);
      const amount = sum(cs, (c) => c.amount * c.part);
      return { head: h, stores: new Set(cs.map((c) => c.store_id ?? 'all')).size, entries: cs.length, amount, share: div(amount, otherTotal) ?? 0 };
    }).sort((a, b) => b.amount - a.amount),
    { head: 'All cost heads', stores: new Set(otherRows.map((c) => c.store_id ?? 'all')).size, entries: otherRows.length, amount: otherTotal, share: otherTotal ? 1 : 0 },
  ];

  // ----- Leads by form ---------------------------------------------------------
  const forms = new Map<string, number>();
  for (const l of leads) forms.set(formGroup(l.form), (forms.get(formGroup(l.form)) || 0) + 1);
  const leadsByForm = [
    ...[...forms.entries()].sort((a, b) => b[1] - a[1]).map(([form, n]) => ({ form, leads: n, share: div(n, leads.length) ?? 0 })),
    { form: 'All forms', leads: leads.length, share: leads.length ? 1 : 0 },
  ];

  // ----- Sales -----------------------------------------------------------------
  // Sales entered for a period (usually a month) are spread evenly over it, like spend.
  const sales = input.sales.filter((s) => overlapDays(s.date_from, s.date_to, from, to) > 0);
  const salesShare = (s: Sale) => s.units * prorate(s.date_from, s.date_to, from, to);
  const salesByStore = [...stores.map((s) => s.name), ALL].map((s) => {
    const units = sum(sales.filter((x) => s === ALL || nameOf(x.store_id) === s), salesShare);
    return { store: s, units, total_spend: spend[s] || 0, cost_per_sale: div(spend[s] || 0, units), leads: leadCount(s), close_rate: div(units, leadCount(s)) };
  });

  // ----- Headline figures ------------------------------------------------------
  // Total Leads = unique people in range (Scout), including RV Trader.
  // The by-store source matrix still hides RV Trader (column stays 0).
  const gSpend = sum(google, (a) => a.cost * share(a));
  const mSpend = sum(meta, (a) => a.cost * share(a));
  const units = sum(sales, salesShare);
  const totalLeadsKpi = leads.length;
  const kpis = {
    total_spend: spend[ALL], leads: totalLeadsKpi, cost_per_lead: div(spend[ALL], totalLeadsKpi),
    sales: sales.length ? units : null, cost_per_sale: sales.length ? div(spend[ALL], units) : null,
    google_spend: google.length ? gSpend : null, google_leads: gLeads.length, google_cpl: google.length ? div(gSpend, gLeads.length) : null,
    meta_spend: meta.length ? mSpend : null,
    meta_leads: metaHasPlatformLeads ? metaPlatformLeads(meta) : fbLeads.length,
    meta_cpl: meta.length
      ? div(mSpend, metaHasPlatformLeads ? metaPlatformLeads(meta) : fbLeads.length)
      : null,
  };

  // What data the range has, so the page can say what is missing.
  const span = (rows: { date_from: string; date_to: string }[]) =>
    rows.length ? { from: rows.reduce((a, r) => (r.date_from < a ? r.date_from : a), rows[0].date_from), to: rows.reduce((a, r) => (r.date_to > a ? r.date_to : a), rows[0].date_to) } : null;
  const coverage = {
    google: span(google),
    meta: span(meta),
    leads: leads.length ? { from: leads.reduce((a, l) => (l.lead_date < a ? l.lead_date : a), leads[0].lead_date), to: leads.reduce((a, l) => (l.lead_date > a ? l.lead_date : a), leads[0].lead_date) } : null,
    sales: sales.length > 0,
  };

  return { from, to, basis, kpis, leadsByStore, leadsByChannel, googleByStore, googleByGroup, googleByLocation, metaByStore, metaByCampaign, otherByStore, otherByHead, leadsByForm, salesByStore, coverage };
}

export type Report = ReturnType<typeof buildReport>;
