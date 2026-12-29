import ActionForm from '@/components/dashboard/wheeler-reports/ActionForm';
import { Card } from '@/components/dashboard/wheeler-reports/Table';
import { requireAdmin, requireClient } from '@/lib/wheelerReports/auth';
import { adminClient } from '@/lib/wheelerReports/supabase/server';
import { loadStores } from '@/lib/wheelerReports/data';
import { env } from '@/lib/wheelerReports/env';
import { addDays, monthEnd, monthName, monthStart, todayInZone } from '@/lib/wheelerReports/dates';
import { SCOUT_AL_SLUG } from '@/lib/wheelerReports/scoutLeads';
import { scoutSalesLookbackDays } from '@/lib/wheelerReports/scoutSalesRules';
import { saveMonthly, syncNow, syncScoutLeads, syncScoutSales, syncWarehouseClonesNow, syncWarehouseMetaNow, uploadGoogleReport, uploadLeads, uploadMetaReport } from './actions';
import { metaAccounts } from '@/lib/wheelerReports/sync';

export default async function DataPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ month?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  await requireAdmin();
  const { client } = await requireClient(slug);
  const sb = adminClient();

  const thisMonth = monthStart(todayInZone(client.timezone));
  const months: string[] = [];
  for (let m = thisMonth, i = 0; i < 13; i++, m = monthStart(addDays(m, -1))) months.push(m);
  const month = sp.month && /^\d{4}-\d{2}-01$/.test(sp.month) ? sp.month : thisMonth;
  const end = monthEnd(month);

  const [stores, { data: media }, { data: salesRows }, { data: manual }, { count: metaApi }, { data: runs }] = await Promise.all([
    loadStores(sb, client.id),
    sb.from('wheeler_reports_media_spend').select('store_id, amount').eq('client_id', client.id).eq('month', month),
    // Monthly manual rows or Scout daily store-days overlapping this month.
    sb.from('wheeler_reports_sales').select('store_id, units, date_from, date_to').eq('client_id', client.id).lte('date_from', end).gte('date_to', month),
    sb.from('wheeler_reports_ad_stats').select('store_id, cost').eq('client_id', client.id).eq('platform', 'meta').eq('source', 'manual').gte('date_from', month).lte('date_to', end),
    sb.from('wheeler_reports_ad_stats').select('id', { count: 'exact', head: true }).eq('client_id', client.id).eq('platform', 'meta').neq('source', 'manual').lte('date_from', end).gte('date_to', month),
    sb.from('wheeler_reports_sync_runs').select('kind, started_at, status, rows, message').eq('client_id', client.id).order('started_at', { ascending: false }).limit(15),
  ]);
  const salesByStore = new Map<string, number>();
  const monthlySales = new Map<string, number>();
  const dailySales = new Map<string, number>();
  for (const r of salesRows || []) {
    const units = Number(r.units) || 0;
    if (r.date_from === month && r.date_to === end) monthlySales.set(r.store_id, units);
    else dailySales.set(r.store_id, (dailySales.get(r.store_id) || 0) + units);
  }
  for (const s of stores) {
    if (monthlySales.has(s.id)) salesByStore.set(s.id, monthlySales.get(s.id)!);
    else if (dailySales.has(s.id)) salesByStore.set(s.id, dailySales.get(s.id)!);
  }
  const get = (rows: { store_id: string; [k: string]: unknown }[] | null, id: string, col: string) => {
    const r = rows?.find((x) => x.store_id === id);
    return r ? String(r[col]) : '';
  };
  const getSales = (id: string) => {
    const n = salesByStore.get(id);
    return n == null ? '' : String(n);
  };
  // The original value travels with each input so only edited cells are saved.
  const cell = (name: string, value: string, label: string, step: string, width: string) => (
    <>
      <input type="hidden" name={`was_${name}`} value={value} />
      <input key={`${name}:${month}:${value}`} name={name} type="number" min="0" step={step} defaultValue={value} aria-label={label} style={{ width }} />
    </>
  );
  const googleReady = !!client.google_ads_customer_id && env.google.configured();
  const metaAccount = metaAccounts(client)[0];
  const metaReady = !!metaAccount && env.meta.configured();
  const warehouseReady = env.warehouse.configured();
  const scoutReady = slug === SCOUT_AL_SLUG && env.scout.configured();
  const scoutMonthStart = monthStart(todayInZone(client.timezone));
  const scoutToday = todayInZone(client.timezone);

  return (
    <>
      <main className="wrap">
        <header className="head">
          <div>
            <h1>{client.name} | Data &amp; sync</h1>
            <p className="sub">Everything saved here shows in the report right away.</p>
          </div>
        </header>

        <div className="grid">
          <Card id="sync" title="Ad spend sync" sub="Google Ads and Meta Ads">
            <div className="body">
              <p className="note">
                Google Ads: {googleReady ? <span className="msg-ok">connected (customer {client.google_ads_customer_id})</span>
                  : client.google_ads_customer_id ? <span className="msg-ok">from the Smart Analytics campaign sync (customer {client.google_ads_customer_id})</span>
                  : <span className="msg-warn">no customer ID set</span>}.{' '}
                Meta Ads: {metaReady ? <span className="msg-ok">connected (act_{metaAccount})</span>
                  : <span className="msg-warn">{metaAccount ? 'API token (META_ACCESS_TOKEN) missing on the server' : 'no ad account ID set'}</span>}.
                {' '}Set the IDs under Clients &amp; users.
              </p>
              <ActionForm action={syncNow.bind(null, slug)} submit="Sync now">
                <label className="field"><span>Platform</span>
                  <select name="platform" defaultValue="google"><option value="google">Google Ads</option><option value="meta">Meta Ads</option></select>
                </label>
                <label className="field"><span>From (optional)</span><input type="date" name="from" /></label>
                <label className="field"><span>To (optional)</span><input type="date" name="to" /></label>
              </ActionForm>
              <p className="note">Without dates it syncs the last {env.syncLookbackDays()} days. Synced days replace uploaded or hand-entered figures for the same dates. If a sync finds no data, saved figures are kept.{' '}
                {slug === SCOUT_AL_SLUG && 'With a Meta API token set, the daily Meta sync uses it and falls back to the warehouse.'}</p>
            </div>
          </Card>

          <Card id="warehouse-clones" title="Fetch warehouse → smart_warehouse_* tables" sub="clone Meta / Google / GA4 into our Supabase">
            <div className="body">
              <p className="note">
                Warehouse: {warehouseReady
                  ? <span className="msg-ok">WAREHOUSE_URL connected</span>
                  : <span className="msg-warn">WAREHOUSE_URL missing on the server</span>}.
                {' '}Writes into <code>smart_warehouse_meta</code>, <code>smart_warehouse_google</code>, and <code>smart_warehouse_ga4</code> for this dealer&apos;s mapped accounts.
              </p>
              <ActionForm action={syncWarehouseClonesNow.bind(null, slug)} submit="Fetch into clone tables">
                <label className="field"><span>From</span><input type="date" name="from" defaultValue={scoutMonthStart} required /></label>
                <label className="field"><span>To</span><input type="date" name="to" defaultValue={scoutToday} required /></label>
                <label className="field"><span>Include</span>
                  <span style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                    <label><input type="checkbox" name="kind_meta" defaultChecked /> Meta</label>
                    <label><input type="checkbox" name="kind_google" defaultChecked /> Google</label>
                    <label><input type="checkbox" name="kind_ga4" defaultChecked /> GA4</label>
                  </span>
                </label>
              </ActionForm>
              <p className="note">Meta clone = account-daily. Google = campaign-daily. GA4 = traffic sources daily. Upserts by unique keys; safe to re-run.</p>
            </div>
          </Card>

          <Card id="warehouse-meta" title="Sync Meta from Wheeler warehouse → Media Cost" sub="writes wheeler_reports_ad_stats for this report">
            <div className="body">
              <p className="note">
                Pulls Meta <strong>campaign-daily</strong> spend (IDs + names) into this report&apos;s <code>wheeler_reports_ad_stats</code> for Facebook by campaign. Falls back to account-daily on days without campaign stats. Days the warehouse doesn&apos;t have, and uploaded or hand-entered period totals, are left unchanged.
              </p>
              <ActionForm action={syncWarehouseMetaNow.bind(null, slug)} submit="Sync warehouse Meta into report">
                <label className="field"><span>From</span><input type="date" name="from" defaultValue={scoutMonthStart} required /></label>
                <label className="field"><span>To</span><input type="date" name="to" defaultValue={scoutToday} required /></label>
              </ActionForm>
            </div>
          </Card>

          {slug === SCOUT_AL_SLUG && (
            <Card id="scout-api" title="Sync Scout website leads (API)" sub="A&L only · daily cron · last 5 UTC days + email">
              <div className="body">
                <p className="note">
                  Scout API: {scoutReady
                    ? <span className="msg-ok">connected · daily cron refreshes the last 5 UTC days (Meta / Facebook website leads included)</span>
                    : <span className="msg-warn">SCOUT_RV_API_KEY missing on the server</span>}.
                  {' '}Pulls real website leads (Google CPC, organic, direct, Facebook, etc.). Facebook website leads always come from Scout; Meta and Google Ads spend sync on the same cron at 10:00 AM IST. A status email is sent after each run.
                </p>
                <ActionForm action={syncScoutLeads.bind(null, slug)} submit="Sync Scout leads now">
                  <label className="field"><span>From</span><input type="date" name="from" defaultValue={scoutMonthStart} required /></label>
                  <label className="field"><span>To</span><input type="date" name="to" defaultValue={scoutToday} required /></label>
                </ActionForm>
                <p className="note">Manual sync for any range. Scheduled job uses the same API for the last 5 days. Upserts by Scout Lead ID; non-Scout rows in that window are removed. Stats API key does not include contact names.</p>
              </div>
            </Card>
          )}

          {slug === SCOUT_AL_SLUG && (
            <Card id="scout-sales" title="Sync Scout sales (Motility deals)" sub={`A&L only · daily cron · last ${scoutSalesLookbackDays()} days + email`}>
              <div className="body">
                <p className="note">
                  Pulls sold units from Scout <code>/sales</code> (Motility deals file) into Media Cost sales by store and contract date, leaving out deal type 3 and $0 deals.
                  A manual sync replaces prior sales rows and hand-entered monthly totals inside the selected range. The daily cron refreshes the last {scoutSalesLookbackDays()} days, keeps hand-entered monthly totals and includes the result in the status email.
                </p>
                <ActionForm action={syncScoutSales.bind(null, slug)} submit="Sync Scout sales now">
                  <label className="field"><span>From</span><input type="date" name="from" defaultValue={scoutMonthStart} required /></label>
                  <label className="field"><span>To</span><input type="date" name="to" defaultValue={scoutToday} required /></label>
                </ActionForm>
              </div>
            </Card>
          )}

          <Card id="leads" title="Upload lead export" sub="Scout website leads, CSV">
            <div className="body">
              <ActionForm action={uploadLeads.bind(null, slug)} submit="Upload leads">
                <label className="field" style={{ gridColumn: '1 / -1' }}><span>Lead export (.csv)</span><input type="file" name="file" accept=".csv,text/csv" required /></label>
                <label className="field"><span>Keep from (optional)</span><input type="date" name="from" /></label>
                <label className="field"><span>Keep to (optional)</span><input type="date" name="to" /></label>
              </ActionForm>
              <p className="note">Leads are matched by Lead ID, so uploading an overlapping export again updates leads instead of adding duplicates. Contact name is stored for the report leads list; emails and phones are not.</p>
            </div>
          </Card>

          <Card id="google-upload" title="Upload Google Ads report" sub="when the API isn't connected">
            <div className="body">
              <ActionForm action={uploadGoogleReport.bind(null, slug)} submit="Upload report">
                <label className="field" style={{ gridColumn: '1 / -1' }}><span>Campaign report (.xlsx or .csv)</span><input type="file" name="file" accept=".xlsx,.csv" required /></label>
                <label className="field"><span>From (if not in the file)</span><input type="date" name="from" /></label>
                <label className="field"><span>To (if not in the file)</span><input type="date" name="to" /></label>
              </ActionForm>
              <p className="note">Use the Google Ads &quot;Campaign report&quot; with Cost, Impr., Clicks, Search impr. share and Campaign ID. It replaces any Google Ads figures for the same dates.</p>
            </div>
          </Card>

          <Card id="meta-upload" title="Upload Meta Ads report" sub="when Meta spend isn't syncing">
            <div className="body">
              <ActionForm action={uploadMetaReport.bind(null, slug)} submit="Upload Meta report">
                <label className="field" style={{ gridColumn: '1 / -1' }}><span>Ads Manager export (.xlsx or .csv)</span><input type="file" name="file" accept=".xlsx,.csv" required /></label>
                <label className="field"><span>From (if not in the file)</span><input type="date" name="from" /></label>
                <label className="field"><span>To (if not in the file)</span><input type="date" name="to" /></label>
              </ActionForm>
              <p className="note">Export the Campaigns tab with Campaign name and Amount spent. Add Campaign ID, Impressions, Link clicks and a Day breakdown for the best match with leads; CSV keeps IDs intact. It replaces any Meta figures for the same dates.</p>
            </div>
          </Card>

          <Card id="monthly" title="Monthly figures by store" sub={monthName(month)} wide>
            <div className="body">
              <form method="get" className="row">
                <label className="field"><span>Month</span>
                  <select name="month" defaultValue={month}>{months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select>
                </label>
                <button className="btn ghost" type="submit">Show</button>
              </form>
              <ActionForm action={saveMonthly.bind(null, slug)} submit={`Save ${monthName(month)}`} className="">
                <input type="hidden" name="month" value={month} />
                <div className="tbl"><table>
                  <thead><tr><th>Store</th><th>Total media spend ($)</th><th>Facebook spend ($)</th><th>Sales (units)</th></tr></thead>
                  <tbody>{stores.map((s) => (
                    <tr key={s.id}>
                      <td>{s.name}</td>
                      <td>{cell(`media_${s.id}`, get(media, s.id, 'amount'), `Media spend, ${s.name}`, '0.01', '9rem')}</td>
                      <td>{metaApi ? <span className="note">from Meta sync or upload</span>
                        : cell(`fb_${s.id}`, get(manual, s.id, 'cost'), `Facebook spend, ${s.name}`, '0.01', '9rem')}</td>
                      <td>{cell(`sales_${s.id}`, getSales(s.id), `Sales, ${s.name}`, '1', '7rem')}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              </ActionForm>
              <p className="note">Only cells you change are saved. Empty a spend cell to clear it. Total media spend, when entered, is used as the month&apos;s Total spend instead of Google + Meta spend. Facebook spend here is only for months without synced or uploaded Meta data; for the current month, enter what has been spent through today. Sales include Scout Motility sync (by contract date); changing a sales figure replaces that store&apos;s sales for the month.</p>
            </div>
          </Card>

          <Card id="runs" title="Recent imports and syncs" wide>
            {runs?.length ? (
              <div className="tbl"><table>
                <thead><tr><th>When</th><th className="l">What</th><th className="l">Result</th><th>Rows</th><th className="l">Details</th></tr></thead>
                <tbody>{runs.map((r, i) => (
                  <tr key={i}>
                    <td>{new Date(r.started_at).toLocaleString('en-US', { timeZone: client.timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                    <td className="l">{({ google: 'Google Ads sync', meta: 'Meta Ads sync', leads_upload: 'Lead upload', google_upload: 'Google Ads upload', meta_upload: 'Meta Ads upload', warehouse_meta: 'Warehouse Meta sync', scout_leads: 'Scout leads API', scout_sales: 'Scout sales API' } as Record<string, string>)[r.kind] ?? r.kind}</td>
                    <td className={'l ' + (r.status === 'ok' ? 'msg-ok' : r.status === 'error' ? 'msg-err' : '')}>{r.status}</td>
                    <td>{r.rows ?? '–'}</td>
                    <td className="l" style={{ whiteSpace: 'normal', minWidth: '18rem' }}>{r.message}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <p className="empty">Nothing imported yet.</p>}
          </Card>
        </div>
      </main>
    </>
  );
}
