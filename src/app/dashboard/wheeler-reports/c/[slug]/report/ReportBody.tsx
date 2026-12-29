import Table, { Card } from '@/components/dashboard/wheeler-reports/Table';
import LeadCountLink from '@/components/dashboard/wheeler-reports/LeadCountLink';
import { userClient } from '@/lib/wheelerReports/supabase/server';
import { lastSpendDay, loadKnownMetaCampaigns, loadReportRows } from '@/lib/wheelerReports/data';
import { buildReport, scopedCoverage } from '@/lib/wheelerReports/report';
import type { SpendCoverage } from '@/lib/wheelerReports/spendCoverage';
import { SHARED_LABEL } from '@/lib/wheelerReports/campaigns';
import { isMeta, SOURCE_COLUMNS } from '@/lib/wheelerReports/leadSources';
import { monthName, rangeLabel } from '@/lib/wheelerReports/dates';
import { NUM, PCT, USD, USD2 } from '@/lib/wheelerReports/format';
import { leadsHref, type LeadsHrefFilters } from '@/lib/wheelerReports/leadsHref';
import { salesHref, type SalesHrefFilters } from '@/lib/wheelerReports/salesHref';
import { filterRowsByLocation, serializeLocations } from '@/lib/wheelerReports/filterByLocation';

function link(slug: string, from: string, to: string, count: unknown, filters: LeadsHrefFilters = {}, enabled = true) {
  const label = NUM(count as number);
  if (!enabled) return label;
  return <LeadCountLink href={leadsHref(slug, from, to, filters)}>{label}</LeadCountLink>;
}

function salesLink(slug: string, from: string, to: string, count: unknown, filters: SalesHrefFilters = {}, enabled = true) {
  const label = NUM(count as number);
  if (!enabled || count == null) return label;
  return <LeadCountLink href={salesHref(slug, from, to, filters)} title="Open sales">{label}</LeadCountLink>;
}

function storeFilter(store: unknown): { filters: LeadsHrefFilters; ok: boolean } {
  const s = String(store ?? '');
  if (!s || s === SHARED_LABEL) return { filters: {}, ok: false };
  return { filters: { store: s }, ok: true };
}

/** Heavy tables — streamed under Suspense so the report shell paints immediately. */
export default async function ReportBody({
  clientId,
  slug,
  from,
  to,
  locations = [],
  uniquePeople = true,
}: {
  clientId: string;
  slug: string;
  from: string;
  to: string;
  /** Selected store names; empty = all locations. */
  locations?: string[];
  /** Unique people (default) vs every form fill. */
  uniquePeople?: boolean;
}) {
  const sb = await userClient();
  const raw = await loadReportRows(sb, clientId, from, to);
  const rows = filterRowsByLocation(raw, locations);
  const coverage = scopedCoverage(raw.ads, rows.ads, from, to);
  // Supporting details only: the report still renders if one of these lookups fails.
  const [knownCampaigns, lastMeta] = await Promise.all([
    loadKnownMetaCampaigns(sb, clientId, rows.leads, rows.ads).catch(() => ({})),
    !coverage.meta && raw.leads.some(isMeta) ? lastSpendDay(sb, clientId, 'meta', from).catch(() => null) : null,
  ]);
  const r = buildReport({ ...rows, from, to, uniquePeople, coverage, knownCampaigns });
  const k = r.kpis;
  const b = r.spendBreakdown;
  const parts = ([['Media', b.media], ['Google', b.google], ['Facebook', b.meta], ['Other costs', b.other]] as [string, number][])
    .filter(([, v]) => v > 0).map(([name, v]) => `${name} ${USD(v)}`);
  const day = (d: string) => rangeLabel(d, d);
  const gapsOf = (c: SpendCoverage | null) => (c?.gaps ?? []).map((g) => rangeLabel(g.from, g.to)).join(', ');
  const total = <T,>(list: T[]) => ({ rows: list.slice(0, -1), total: list[list.length - 1] });
  const adsMonths = r.basis.filter((b) => b.kind === 'ads').map((b) => monthName(b.month).split(' ')[0]);
  const mediaMonths = r.basis.filter((b) => b.kind === 'media').map((b) => monthName(b.month).split(' ')[0]);
  const locStore = locations.length === 1 ? locations[0] : undefined;
  const withLoc = (filters: LeadsHrefFilters): LeadsHrefFilters =>
    locStore && !filters.store ? { ...filters, store: locStore, unique: uniquePeople } : { ...filters, unique: uniquePeople };
  const L = (count: unknown, filters: LeadsHrefFilters = {}, enabled = true) =>
    link(slug, from, to, count, withLoc(filters), enabled);
  const withSalesLoc = (filters: SalesHrefFilters): SalesHrefFilters =>
    locStore && !filters.store ? { ...filters, store: locStore } : filters;
  const S = (count: unknown, filters: SalesHrefFilters = {}, enabled = true) =>
    salesLink(slug, from, to, count, withSalesLoc(filters), enabled);
  const C = (count: unknown, row: { link_campaign?: unknown; link_key?: unknown }, leadType?: LeadsHrefFilters['leadType']) =>
    L(count, {
      channel: 'facebook',
      ...(leadType ? { leadType } : {}),
      ...(row.link_key ? { campaign: String(row.link_campaign), campaignKey: String(row.link_key), locations: serializeLocations(locations) ?? undefined } : {}),
    });
  const metaNote = lastMeta ? `Latest Meta data: ${day(lastMeta)}` : 'Waiting on Meta Ads data';
  const money = (has: boolean, f: (v: number) => string) => (v: unknown) => (has ? f(v as number) : '–');
  const leadsSub = uniquePeople
    ? 'unique website leads (one per person) — click a lead count'
    : 'all website form fills — click a lead count';
  const storeLeadsSub = uniquePeople
    ? 'unique website leads by source — click any lead count'
    : 'all form fills by source — click any lead count';

  return (
    <>
      <div className="alert" role="note">
        {mediaMonths.length > 0 && <>Total spend for {mediaMonths.join(', ')} is the media spend entered per store plus other costs. </>}
        {adsMonths.length > 0 && <>Total spend for {adsMonths.join(', ')} is Google Ads + Meta Ads spend plus other costs (no media spend entered). </>}
        Google Ads data: {r.coverage.google ? rangeLabel(r.coverage.google.from, r.coverage.google.to) : <b>none for these dates</b>}.{' '}
        Meta Ads data: {r.coverage.meta ? rangeLabel(r.coverage.meta.from, r.coverage.meta.to) : <b>none for these dates</b>}.{' '}
        Leads: {r.coverage.leads ? rangeLabel(r.coverage.leads.from, r.coverage.leads.to) : <b>none for these dates</b>}.
      </div>

      <section className="kpis" aria-label="Totals">
        <div className="kpi"><span className="v">{r.coverage.spend ? USD(k.total_spend) : '—'}</span><span className="l">Total spend</span>{parts.length > 0 && <span className="n">{parts.join(' + ')}</span>}</div>
        <div className="kpi"><span className="v">{L(k.leads, { channel: 'all', store: 'All stores' })}</span><span className="l">Total leads</span></div>
        <div className="kpi"><span className="v">{k.sales == null ? '—' : S(k.sales, { store: 'All stores' })}</span><span className="l">Total sales</span>{k.sales == null && <span className="n">Waiting on wheeler_reports_sales data</span>}</div>
        <div className="kpi"><span className="v">{r.coverage.spend ? USD2(k.cost_per_lead) : '—'}</span><span className="l">Cost per lead</span></div>
        <div className="kpi"><span className="v">{k.cost_per_sale == null || !r.coverage.spend ? '—' : USD2(k.cost_per_sale)}</span><span className="l">Cost per sale</span>{k.sales == null && <span className="n">Waiting on wheeler_reports_sales data</span>}</div>
      </section>
      <section className="kpis ch" aria-label="Google Ads and Meta Ads">
        <div className="kpi"><span className="v">{k.google_spend == null ? '—' : USD(k.google_spend)}</span><span className="l">Google spend</span>{k.google_spend == null && <span className="n">Waiting on Google Ads data</span>}{gapsOf(coverage.google) && <span className="n">Missing {gapsOf(coverage.google)}</span>}</div>
        <div className="kpi"><span className="v">{L(k.google_leads, { channel: 'google', store: 'All stores' })}</span><span className="l">Google leads</span></div>
        <div className="kpi"><span className="v">{k.google_cpl == null ? '—' : USD2(k.google_cpl)}</span><span className="l">Google cost per lead</span></div>
        <div className="kpi fb"><span className="v">{k.meta_spend == null ? '—' : USD(k.meta_spend)}</span><span className="l">Facebook spend</span>{k.meta_spend == null && <span className="n">{metaNote}</span>}{gapsOf(coverage.meta) && <span className="n">Missing {gapsOf(coverage.meta)}</span>}</div>
        <div className="kpi fb"><span className="v">{L(k.meta_leads, { channel: 'facebook', store: 'All stores' })}</span><span className="l">Facebook leads</span></div>
        <div className="kpi fb"><span className="v">{k.meta_cpl == null ? '—' : USD2(k.meta_cpl)}</span><span className="l">Facebook cost per lead</span>{r.coverage.metaLeadsInGap > 0 && <span className="n">Includes {NUM(r.coverage.metaLeadsInGap)} paid leads from days without spend</span>}</div>
      </section>

      <div className="grid">
        {/* <Card id="t-channels" title="By channels" sub="Scout website leads by source — Google Ads + Meta spend on paid rows; All channels = Total spend — click any lead count" wide>
          <Table {...total(r.leadsByChannel)} cols={[
            { key: 'channel', label: 'Channel', left: true },
            {
              key: 'leads', label: 'Leads', bold: true,
              fmt: (v, row) => {
                const key = String(row.source_key ?? '');
                if (key === 'all') return L(v, { channel: 'all', store: 'All stores' });
                return L(v, { channel: 'all', source: key, store: 'All stores' });
              },
            },
            { key: 'share', label: '% of leads', fmt: (v) => PCT(v as number) },
            {
              key: 'spend', label: 'Spend',
              fmt: (v) => (v == null || v === '' ? '—' : USD2(v as number)),
            },
            {
              key: 'cost_per_lead', label: 'Cost / lead', bold: true,
              fmt: (v) => (v == null || v === '' ? '—' : USD2(v as number)),
            },
          ]} />
        </Card> */}

        <Card id="t-leads" title="1. Leads by store" sub={storeLeadsSub} wide>
          <Table {...total(r.leadsByStore)} cols={[
            { key: 'store', label: 'Store', left: true },
            { key: 'total_spend', label: 'Total spend', fmt: money(r.coverage.spend, USD2) },
            {
              key: 'leads', label: 'Leads', bold: true,
              fmt: (v, row) => { const s = storeFilter(row.store); return L(v, { ...s.filters, channel: 'all' }, s.ok || String(row.store) === 'All stores'); },
            },
            ...SOURCE_COLUMNS.map((c) => ({
              key: c.key,
              label: c.label,
              fmt: (v: unknown, row: Record<string, unknown>) => {
                const s = storeFilter(row.store);
                return L(v, { ...s.filters, channel: 'all', source: c.key }, s.ok || String(row.store) === 'All stores');
              },
            })),
            { key: 'share', label: '% of leads', fmt: (v) => PCT(v as number) },
          ]} />
        </Card>

        <Card id="t-fb" title="2. Facebook leads by store" sub="Scout website leads · spend from Meta Ads — click a lead count" foot={coverage.meta ? undefined : `Spend and cost per lead appear once Meta Ads data is loaded. ${lastMeta ? metaNote + '.' : ''}`}>
          <Table {...total(r.metaByStore)} sharedLabel={SHARED_LABEL} cols={[
            { key: 'store', label: 'Store', left: true },
            { key: 'spend', label: 'Spend', fmt: (v) => USD2(v as number) },
            {
              key: 'leads', label: 'Leads', bold: true,
              fmt: (v, row) => { const s = storeFilter(row.store); return L(v, { ...s.filters, channel: 'facebook' }, s.ok || String(row.store) === 'All stores'); },
            },
            { key: 'cost_per_lead', label: 'Cost / lead', fmt: (v) => USD(v as number) },
          ]} />
        </Card>

        <Card id="t-google" title="3. Google leads by store" sub="spend, leads and cost per lead — click a lead count">
          <Table {...total(r.googleByStore)} sharedLabel={SHARED_LABEL} cols={[
            { key: 'store', label: 'Store', left: true },
            { key: 'spend', label: 'Spend', fmt: (v) => USD(v as number) },
            {
              key: 'leads', label: 'Leads', bold: true,
              fmt: (v, row) => { const s = storeFilter(row.store); return L(v, { ...s.filters, channel: 'google' }, s.ok || String(row.store) === 'All stores'); },
            },
            { key: 'cost_per_lead', label: 'Cost / lead', bold: true, fmt: (v) => USD(v as number) },
          ]} />
        </Card>

        <Card id="t-google-loc" title="Google Ads by location" sub="location from campaign name (campaign_terms) — cost, traffic, IS and leads" wide>
          <Table {...total(r.googleByLocation)} sharedLabel={SHARED_LABEL} bodyScrollRows={10} cols={[
            { key: 'location', label: 'Location', left: true },
            { key: 'campaigns', label: 'Campaigns', fmt: (v) => NUM(v as number) },
            { key: 'cost', label: 'Cost', fmt: (v) => USD(v as number) },
            { key: 'impressions', label: 'Impr.', fmt: (v) => NUM(v as number) },
            { key: 'clicks', label: 'Clicks', fmt: (v) => NUM(v as number) },
            { key: 'cpc', label: 'CPC', fmt: (v) => USD2(v as number) },
            { key: 'ctr', label: 'CTR', fmt: (v) => PCT(v as number, 1) },
            { key: 'search_is', label: 'Search IS', fmt: (v) => PCT(v as number, 1) },
            {
              key: 'leads', label: 'Leads', bold: true,
              fmt: (v, row) => {
                const s = storeFilter(row.location);
                const all = String(row.location ?? '') === 'All locations';
                return L(v, { ...s.filters, channel: 'google' }, s.ok || all);
              },
            },
            { key: 'cost_per_lead', label: 'Cost / lead', bold: true, fmt: (v) => USD2(v as number) },
          ]} />
        </Card>

        <Card id="t-group" title="Google Ads by campaign group" sub="group + location from campaign name (e.g. Search | RV_Dealer | TN Jackson) — click a lead count" wide>
          <Table {...total(r.googleByGroup)} bodyScrollRows={10} cols={[
            { key: 'group', label: 'Campaign group', left: true },
            { key: 'campaigns', label: 'Campaigns', fmt: (v) => NUM(v as number) },
            { key: 'cost', label: 'Cost', fmt: (v) => USD(v as number) },
            { key: 'impressions', label: 'Impr.', fmt: (v) => NUM(v as number) },
            { key: 'clicks', label: 'Clicks', fmt: (v) => NUM(v as number) },
            { key: 'cpc', label: 'CPC', fmt: (v) => USD2(v as number) },
            { key: 'ctr', label: 'CTR', fmt: (v) => PCT(v as number, 1) },
            { key: 'search_is', label: 'Search IS', fmt: (v) => PCT(v as number, 1) },
            { key: 'leads', label: 'Leads', bold: true, fmt: (v, row) => L(v, { channel: 'google', group: String(row.group ?? '') }) },
            { key: 'cost_per_lead', label: 'Cost / lead', bold: true, fmt: (v) => USD2(v as number) },
          ]} />
        </Card>

        <Card id="t-fbc" title="Facebook by campaign" sub="Meta Ads spend by campaign · Scout website leads matched by UTM campaign — click any lead count" wide foot={coverage.meta ? undefined : 'Spend, impressions and clicks appear once Meta Ads data is loaded. Campaigns without a known name show their ID and store.'}>
          <Table {...total(r.metaByCampaign)} bodyScrollRows={15} cols={[
            { key: 'campaign', label: 'Campaign', left: true },
            { key: 'type', label: 'Type', left: true },
            { key: 'spend', label: 'Spend', fmt: (v) => USD2(v as number) },
            { key: 'impressions', label: 'Impr.', fmt: (v) => NUM(v as number) },
            { key: 'clicks', label: 'Clicks', fmt: (v) => NUM(v as number) },
            { key: 'ctr', label: 'CTR', fmt: (v) => PCT(v as number, 1) },
            {
              key: 'leads', label: 'Website leads', bold: true,
              fmt: (v, row) => C(v, row),
            },
            { key: 'cost_per_lead', label: 'Cost / lead', fmt: (v) => USD2(v as number) },
            {
              key: 'price_unlock', label: 'Price unlock',
              fmt: (v, row) => C(v, row, 'unlock_price'),
            },
            {
              key: 'payment_calc', label: 'Payment calc',
              fmt: (v, row) => C(v, row, 'financing'),
            },
            {
              key: 'other_forms', label: 'Other forms',
              fmt: (v, row) => C(v, row, 'other'),
            },
          ]} />
        </Card>

        <Card id="t-other" title="Other costs" sub="client-provided, by store">
          <Table {...total(r.otherByStore)} empty="No other costs for these dates." cols={[
            { key: 'store', label: 'Store', left: true },
            { key: 'entries', label: 'Entries', fmt: (v) => NUM(v as number) },
            { key: 'amount', label: 'Cost', bold: true, fmt: (v) => USD2(v as number) },
          ]} />
        </Card>

        <Card id="t-head" title="Other costs by cost head" sub="client-provided, all stores">
          <Table {...total(r.otherByHead)} empty="No other costs for these dates." cols={[
            { key: 'head', label: 'Cost head', left: true },
            { key: 'stores', label: 'Stores', fmt: (v) => NUM(v as number) },
            { key: 'entries', label: 'Entries', fmt: (v) => NUM(v as number) },
            { key: 'amount', label: 'Amount', bold: true, fmt: (v) => USD2(v as number) },
            { key: 'share', label: 'Share', fmt: (v) => PCT(v as number) },
          ]} />
        </Card>

        <Card id="t-form" title="4. Leads by form" sub={leadsSub}>
          <Table {...total(r.leadsByForm)} cols={[
            { key: 'form', label: 'Form', left: true },
            { key: 'leads', label: 'Leads', bold: true, fmt: (v, row) => L(v, { channel: 'all', form: String(row.form ?? '') }) },
            { key: 'share', label: '% of leads', fmt: (v) => PCT(v as number) },
          ]} />
        </Card>

        <Card id="t-sales" title="5. Sales by store" sub="Scout Motility units by contract date — click a sales count">
          {r.coverage.sales ? (
            <Table {...total(r.salesByStore)} cols={[
              { key: 'store', label: 'Store', left: true },
              {
                key: 'units',
                label: 'Sales',
                bold: true,
                fmt: (v, row) => {
                  const s = storeFilter(row.store);
                  return S(v, { store: String(row.store) === 'All stores' ? 'All stores' : String(row.store) }, s.ok || String(row.store) === 'All stores');
                },
              },
              { key: 'total_spend', label: 'Total spend', fmt: money(r.coverage.spend, USD) },
              { key: 'cost_per_sale', label: 'Cost / sale', bold: true, fmt: money(r.coverage.spend, USD) },
              { key: 'close_rate', label: 'Close rate', fmt: (v) => PCT(v as number, 1) },
            ]} />
          ) : <p className="empty">Waiting on wheeler_reports_sales data for these dates.</p>}
        </Card>
      </div>
    </>
  );
}

export function ReportBodyFallback() {
  return (
    <div className="wr-report-pending" aria-busy="true">
      <div className="kpis">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="kpi">
            <div className="wr-skel" style={{ width: 72, height: 10, marginBottom: 10 }} />
            <div className="wr-skel" style={{ width: 110, height: 22 }} />
          </div>
        ))}
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <div className="bar">
          <div className="wr-skel" style={{ width: 160, height: 12 }} />
        </div>
        <div className="body">
          <div className="wr-skel" style={{ width: '100%', height: 180 }} />
        </div>
      </div>
    </div>
  );
}
