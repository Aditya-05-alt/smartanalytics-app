import SalesClient from '@/components/dashboard/wheeler-reports/SalesClient';
import { requireClient } from '@/lib/wheelerReports/auth';
import { loadStores } from '@/lib/wheelerReports/data';
import { isISODate, monthEnd, monthStart, rangeLabel, todayInZone } from '@/lib/wheelerReports/dates';
import { env } from '@/lib/wheelerReports/env';
import { SCOUT_AL_SLUG, SCOUT_AL_TENANT } from '@/lib/wheelerReports/scoutLeads';
import { fetchScoutSalesByContract, mapScoutDealsForList } from '@/lib/wheelerReports/scoutSales';
import { userClient } from '@/lib/wheelerReports/supabase/server';

type SP = Promise<{
  from?: string;
  to?: string;
  store?: string;
}>;

export default async function ReportSalesPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: SP;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { client } = await requireClient(slug);

  const latest = todayInZone(client.timezone);
  const defaultMonth = monthStart(latest);
  const defaultTo = monthEnd(defaultMonth) <= latest ? monthEnd(defaultMonth) : latest;
  let from = isISODate(sp.from) ? sp.from! : defaultMonth;
  let to = isISODate(sp.to) ? sp.to! : defaultTo;
  if (from > to) [from, to] = [to, from];

  const store = (sp.store || '').trim();
  const reportQ = new URLSearchParams({ from, to });
  const reportHref = `/dashboard/wheeler-reports/c/${slug}/report?${reportQ}`;

  const sb = await userClient();
  const stores = await loadStores(sb, client.id);

  let rows: ReturnType<typeof mapScoutDealsForList> = [];
  let errorMessage: string | null = null;

  if (slug !== SCOUT_AL_SLUG) {
    errorMessage = 'Scout sales list is only available for A&L RV Sales.';
  } else if (!env.scout.configured()) {
    errorMessage = 'SCOUT_RV_API_KEY is missing on the server.';
  } else {
    try {
      const { deals } = await fetchScoutSalesByContract({
        apiKey: env.scout.apiKey(),
        tenant: SCOUT_AL_TENANT,
        from,
        to,
      });
      rows = mapScoutDealsForList(deals, stores, {
        from,
        to,
        storeName: store || null,
      });
    } catch (e) {
      errorMessage = e instanceof Error ? e.message : String(e);
    }
  }

  const contextBits = [store && store !== 'All stores' ? store : 'All stores'].filter(Boolean) as string[];
  const keep: Record<string, string> = {};
  if (store) keep.store = store;

  return (
    <SalesClient
      slug={slug}
      clientName={client.name}
      reportHref={reportHref}
      from={from}
      to={to}
      rangeText={rangeLabel(from, to)}
      contextBits={contextBits}
      keep={keep}
      rows={rows}
      maxDate={latest}
      errorMessage={errorMessage}
    />
  );
}
