/** Build the in-report sales list URL with optional store filter. */
export type SalesHrefFilters = {
  store?: string;
};

export function salesHref(
  slug: string,
  from: string,
  to: string,
  filters: SalesHrefFilters = {},
): string {
  const q = new URLSearchParams({ from, to });
  if (filters.store) q.set('store', filters.store);
  return `/dashboard/wheeler-reports/c/${slug}/report/sales?${q}`;
}
