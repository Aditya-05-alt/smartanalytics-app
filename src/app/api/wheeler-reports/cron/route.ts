// Scheduled sync of every client's Google Ads / Meta Ads data, plus A&L Scout
// leads (last 5 UTC days), Motility sales (last 90 contract days) and a status email.
// Called with: Authorization: Bearer $CRON_SECRET, or a one-time ticket from pg_cron.
import { isActiveMediaCostSlug } from '@/lib/wheelerReports/activeClients';
import { authorizeCron, buildCronEmail, loadFreshness, type SyncPart } from '@/lib/wheelerReports/cronJob';
import { env } from '@/lib/wheelerReports/env';
import { mediaCostCronRecipients, sendMediaCostOpsEmail } from '@/lib/wheelerReports/notify';
import {
  SCOUT_AL_SLUG,
  scoutDailyLookbackDays,
  scoutDailyRange,
  syncScoutLeadsForClient,
} from '@/lib/wheelerReports/scoutLeads';
import { syncScoutSalesForClient } from '@/lib/wheelerReports/scoutSales';
import { scoutSalesRange } from '@/lib/wheelerReports/scoutSalesRules';
import { adminClient } from '@/lib/wheelerReports/supabase/server';
import { addDays, daysIncl } from '@/lib/wheelerReports/dates';
import { canSyncMetaSpend, catchUpFrom, syncClient, syncMetaSpend } from '@/lib/wheelerReports/sync';
import { syncWarehouseClonesForClient } from '@/lib/wheelerReports/warehouseClone';
import type { Client, Platform } from '@/lib/wheelerReports/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type Range = { from: string; to: string };

const failedPart = (e: unknown): SyncPart & { rows: number } => ({ ok: false, rows: 0, message: e instanceof Error ? e.message : String(e) });

export async function POST(req: Request) {
  if (!(await authorizeCron(req.headers.get('authorization'), adminClient))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const started = Date.now();
  const sb = adminClient();

  // Optional manual backfill: POST /api/wheeler-reports/cron?from=YYYY-MM-DD&to=YYYY-MM-DD[&email=0][&clones=1]
  const qs = new URL(req.url).searchParams;
  const isDate = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const qFrom = qs.get('from');
  const qTo = qs.get('to');
  const customRange = isDate(qFrom) && isDate(qTo) && qFrom <= qTo ? { from: qFrom, to: qTo } : null;
  const sendEmail = qs.get('email') !== '0';
  const syncClones = qs.get('clones') === '1';
  const { data: clients, error } = await sb
    .from('wheeler_reports_clients')
    .select('id, slug, name, timezone, google_ads_customer_id, meta_ad_account_id');
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const results: Record<string, unknown> = {};
  let alEmail: {
    clientId: string;
    range: Range;
    salesRange: Range;
    leads: SyncPart | null;
    sales: SyncPart | null;
    warehouseMeta: SyncPart | null;
    google: SyncPart | null;
  } | null = null;

  // Routine runs reach further back for spend when days were missed (e.g. a repaired feed),
  // and refresh a long stretch of sales because deals arrive late.
  const today = new Date().toISOString().slice(0, 10);
  const routine = !customRange || (daysIncl(customRange.from, customRange.to) <= 7 && customRange.to >= addDays(today, -1));
  const spendRange = async (c: Client, p: Platform, r: Range) =>
    routine ? { from: await catchUpFrom(sb, c.id, p, r.from).catch(() => r.from), to: r.to } : r;

  for (const c of (clients ?? []) as Client[]) {
    if (!isActiveMediaCostSlug(c.slug)) continue;
    const isAl = c.slug === SCOUT_AL_SLUG;
    const platforms: Platform[] = [];
    // Without API keys, Google spend comes from the app's campaign sync or the warehouse.
    if (c.google_ads_customer_id) platforms.push('google');
    // A&L Meta spend is synced below, with the Scout window.
    if (!isAl && c.meta_ad_account_id && env.meta.configured()) {
      platforms.push('meta');
    }
    const adsRange = isAl
      ? await spendRange(c, 'google', customRange ?? scoutDailyRange())
      : customRange ?? undefined;
    const ads = platforms.length
      ? await syncClient(sb, c, platforms, adsRange).catch((e) => platforms.map((platform) => ({ platform, ...failedPart(e) })))
      : [];

    let scoutLeads: SyncPart | null = null;
    let scoutSales: SyncPart | null = null;
    let warehouseMeta: SyncPart | null = null;

    if (isAl) {
      const range = customRange ?? scoutDailyRange();
      const salesRange = routine ? scoutSalesRange(range) : range;
      // Both report a missing SCOUT_RV_API_KEY as a failure, which then reaches the email.
      [scoutLeads, scoutSales] = await Promise.all([
        syncScoutLeadsForClient(sb, c, range),
        syncScoutSalesForClient(sb, c, salesRange, { routine }),
      ]);

      // Meta spend (Meta API if connected, else warehouse). Leads stay Scout-only.
      if (canSyncMetaSpend(c)) {
        const wh: SyncPart = await syncMetaSpend(sb, c, await spendRange(c, 'meta', range)).catch(failedPart);
        warehouseMeta = wh;
        if (syncClones && env.warehouse.configured()) {
          const cl = await syncWarehouseClonesForClient(sb, c, ['meta', 'google', 'ga4'], range).catch(failedPart);
          warehouseMeta = {
            ok: wh.ok && cl.ok,
            stale: !!wh.stale && cl.ok,
            message: `${wh.message} · clones: ${cl.message}`,
          };
        }
      } else {
        warehouseMeta = { ok: false, stale: true, message: 'Meta spend was not synced: neither WAREHOUSE_URL nor META_ACCESS_TOKEN is set on the server.' };
      }

      const g = ads.find((a) => a.platform === 'google');
      alEmail = {
        clientId: c.id,
        range,
        salesRange,
        leads: scoutLeads,
        sales: scoutSales,
        warehouseMeta,
        google: g ? { ok: g.ok, message: g.message } : null,
      };
    }

    if (ads.length || scoutLeads || scoutSales || warehouseMeta) {
      results[c.slug] = {
        ...(ads.length ? { ads } : {}),
        ...(scoutLeads ? { scout_leads: scoutLeads } : {}),
        ...(scoutSales ? { scout_sales: scoutSales } : {}),
        ...(warehouseMeta ? { warehouse_meta: warehouseMeta } : {}),
        ...(alEmail ? { lookback_days: scoutDailyLookbackDays(), range: alEmail.range, sales_range: alEmail.salesRange } : {}),
      };
    }
  }

  let email: { ok: boolean; note: string } | null = null;
  if (alEmail && sendEmail) {
    const { clientId, ...run } = alEmail;
    const fresh = await loadFreshness(sb, clientId, today).catch(() => null);
    const withLatest = (p: SyncPart | null, latest: string | null | undefined) => (p ? { ...p, latest } : null);
    const recipients = mediaCostCronRecipients();
    const mail = buildCronEmail({
      ...run,
      leads: withLatest(run.leads, fresh?.lead),
      sales: withLatest(run.sales, fresh?.sale),
      google: withLatest(run.google, fresh?.google),
      warehouseMeta: withLatest(run.warehouseMeta, fresh?.meta),
      monthSales: fresh?.monthSales != null ? { month: fresh.month, units: fresh.monthSales } : null,
      recipients,
      reportUrl: `https://smartanalyticsapp.vercel.app/dashboard/wheeler-reports/c/${SCOUT_AL_SLUG}/report`,
      secs: Math.round((Date.now() - started) / 1000),
    });
    email = await sendMediaCostOpsEmail({
      to: recipients,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      kind: 'media_cost_al_daily_scout',
    });
  }

  return Response.json({
    ok: true,
    lookback_days: scoutDailyLookbackDays(),
    results,
    email,
    elapsed_ms: Date.now() - started,
  });
}
