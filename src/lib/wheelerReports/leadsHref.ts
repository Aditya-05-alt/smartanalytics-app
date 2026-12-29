/** Build the in-report leads list URL with optional filters. */
export type LeadsHrefFilters = {
  store?: string;
  channel?: 'facebook' | 'google' | 'all';
  source?: string;
  form?: string;
  campaign?: string;
  /** Report row key behind `campaign`, plus the stores the report was filtered to. */
  campaignKey?: string;
  locations?: string;
  group?: string;
  leadType?: 'unlock_price' | 'financing' | 'other';
  /** Keep unique/all mode when drilling into lead counts. */
  unique?: boolean;
};

export function leadsHref(
  slug: string,
  from: string,
  to: string,
  filters: LeadsHrefFilters = {},
): string {
  const q = new URLSearchParams({ from, to });
  if (filters.channel) q.set('channel', filters.channel);
  if (filters.store) q.set('store', filters.store);
  if (filters.source) q.set('source', filters.source);
  if (filters.form) q.set('form', filters.form);
  if (filters.campaign) q.set('campaign', filters.campaign);
  if (filters.campaignKey) q.set('ckey', filters.campaignKey);
  if (filters.locations) q.set('location', filters.locations);
  if (filters.group) q.set('group', filters.group);
  if (filters.leadType) q.set('lead_type', filters.leadType);
  if (filters.unique === false) q.set('unique', '0');
  else if (filters.unique === true) q.set('unique', '1');
  return `/dashboard/wheeler-reports/c/${slug}/report/leads?${q}`;
}
