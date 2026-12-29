// Meta Ads Manager export (xlsx or csv) for when the Meta feed isn't available.
// Needs Campaign name and Amount spent. Campaign ID, Day, Impressions and Clicks are optional.
import { storeForCampaign } from './campaigns';
import { fromUTC, isISODate } from './dates';
import type { AdStat, Store } from './types';

type Cell = string | number | null | undefined;

const num = (v: Cell): number => {
  if (v == null) return 0;
  if (typeof v === 'number') return v;
  return Number(v.replace(/[^0-9.-]/g, '')) || 0;
};
const text = (v: Cell) => (v == null ? '' : String(v).trim());

function parseDate(v: Cell): string | null {
  const s = text(v);
  if (!s) return null;
  if (isISODate(s.slice(0, 10))) return s.slice(0, 10);
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) {
    const d = `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
    return isISODate(d) ? d : null;
  }
  // Excel serial date
  if (typeof v === 'number' && v > 30000 && v < 80000) return fromUTC(Date.UTC(1899, 11, 30) + v * 86_400_000);
  return null;
}

/** Meta IDs have 18 digits, so an ID Excel stored as a number has lost precision and is unusable. */
function parseId(v: Cell): string | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
  const s = text(v).replace(/^['"]|['"]$/g, '');
  return /^\d{6,}$/.test(s) ? s : null;
}

export function parseMetaReport(
  rows: Cell[][],
  stores: Pick<Store, 'id' | 'campaign_terms' | 'sort'>[],
  range?: { from?: string; to?: string },
  /** Known campaign IDs by lowercased name, for exports without a Campaign ID column. */
  idByName: Map<string, string> = new Map(),
): { stats: AdStat[]; from: string; to: string; skipped: number; withoutId: number } {
  const isCost = (h: string) => /^amount spent|^spend$|^cost$/.test(h);
  const isName = (h: string) => h === 'campaign name' || h === 'campaign';
  const heads = (r: Cell[]) => Array.from(r, (c) => text(c).toLowerCase());
  const h = rows.findIndex((r) => { const x = heads(r); return x.some(isCost) && x.some(isName); });
  if (h < 0) throw new Error('Could not find "Campaign name" and "Amount spent" columns. Export the Campaigns tab from Meta Ads Manager.');

  const head = heads(rows[h]);
  const ix = (...names: string[]) => names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1;
  const iName = head.findIndex(isName), iCost = head.findIndex(isCost), iId = ix('campaign id'),
    iImpr = ix('impressions', 'impr.'), iClicks = ix('link clicks', 'clicks (all)', 'clicks'),
    iDay = ix('day', 'date'), iFrom = ix('reporting starts', 'date start', 'date_start'), iTo = ix('reporting ends', 'date stop', 'date_stop');

  const merged = new Map<string, AdStat>();
  const noId = new Set<string>();
  let skipped = 0;
  const dated = iDay >= 0 || (iFrom >= 0 && iTo >= 0);
  if (!dated && (!range?.from || !range.to)) throw new Error('This file has no dates. Enter the From and To dates it covers.');
  for (const r of rows.slice(h + 1)) {
    const name = text(r[iName]);
    // Ads Manager puts a totals row without a campaign name first.
    if (!name || /^total\b/i.test(name)) { skipped++; continue; }
    const cost = Math.round(num(r[iCost]) * 100) / 100;
    const impressions = iImpr >= 0 ? Math.round(num(r[iImpr])) : 0;
    const clicks = iClicks >= 0 ? Math.round(num(r[iClicks])) : 0;
    if (cost <= 0 && impressions <= 0) { skipped++; continue; }

    const day = iDay >= 0 ? parseDate(r[iDay]) : null;
    const from = dated ? day ?? (iFrom >= 0 ? parseDate(r[iFrom]) : null) : range!.from;
    const to = dated ? day ?? (iTo >= 0 ? parseDate(r[iTo]) : null) : range!.to;
    if (!from || !to) throw new Error(`Could not read the dates for "${name}".`);
    if (from > to) throw new Error(`The dates for "${name}" end before they start.`);
    if (dated) {
      if ((range?.from && to < range.from) || (range?.to && from > range.to)) { skipped++; continue; }
      if ((range?.from && from < range.from) || (range?.to && to > range.to)) {
        throw new Error(`The file covers ${from} to ${to}, which goes past the dates you entered. Leave From and To empty to use the file's dates.`);
      }
    }

    const id = (iId >= 0 ? parseId(r[iId]) : null) ?? idByName.get(name.toLowerCase()) ?? null;
    const campaignId = id ?? 'name:' + name;
    if (!id) noId.add(campaignId);
    const key = `${campaignId}|${from}|${to}`;
    const prev = merged.get(key);
    if (prev) {
      prev.cost = Math.round((prev.cost + cost) * 100) / 100; prev.impressions += impressions; prev.clicks += clicks;
      continue;
    }
    merged.set(key, {
      platform: 'meta', date_from: from, date_to: to, campaign_id: campaignId, campaign_name: name,
      channel: 'Facebook', campaign_group: 'Upload', store_id: storeForCampaign(name, stores),
      cost, impressions, clicks, search_impression_share: null, platform_leads: null, source: 'upload',
    });
  }
  const stats = [...merged.values()];
  if (!stats.length) throw new Error('No campaign rows with spend were found in this file.');
  return {
    stats,
    from: stats.reduce((a, s) => (s.date_from < a ? s.date_from : a), stats[0].date_from),
    to: stats.reduce((a, s) => (s.date_to > a ? s.date_to : a), stats[0].date_to),
    skipped,
    withoutId: noId.size,
  };
}
