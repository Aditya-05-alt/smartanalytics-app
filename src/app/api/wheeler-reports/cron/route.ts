// Scheduled sync of every client's Google Ads / Meta Ads data, plus A&L Scout
// Meta website leads + Motility sales (last 5 UTC days) and a status email.
// Called with: Authorization: Bearer $CRON_SECRET (or WHEELER_REPORTS_CRON_SECRET)
import { timingSafeEqual } from 'node:crypto';
import { MEDIA_COST_ADMIN_EMAILS } from '@/lib/wheelerReports/auth';
import { isActiveMediaCostSlug } from '@/lib/wheelerReports/activeClients';
import { env } from '@/lib/wheelerReports/env';
import { sendMediaCostOpsEmail } from '@/lib/wheelerReports/notify';
import {
  SCOUT_AL_SLUG,
  scoutDailyLookbackDays,
  scoutDailyRange,
  syncScoutLeadsForClient,
} from '@/lib/wheelerReports/scoutLeads';
import { syncScoutSalesForClient } from '@/lib/wheelerReports/scoutSales';
import { adminClient } from '@/lib/wheelerReports/supabase/server';
import { syncClient, syncWarehouseMeta } from '@/lib/wheelerReports/sync';
import { syncWarehouseClonesForClient } from '@/lib/wheelerReports/warehouseClone';
import type { Client, Platform } from '@/lib/wheelerReports/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type SyncPart = { ok: boolean; rows?: number; message: string };

const authorized = (req: Request) => {
  const got = Buffer.from(req.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${env.cronSecret()}`);
  return got.length === want.length && timingSafeEqual(got, want);
};

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildAlEmail(opts: {
  range: { from: string; to: string };
  leads: SyncPart | null;
  sales: SyncPart | null;
  warehouseMeta: SyncPart | null;
  ads: unknown[] | null;
  secs: number;
}) {
  const { range, leads, sales, warehouseMeta, ads, secs } = opts;
  const parts = [leads, sales, warehouseMeta].filter(Boolean) as SyncPart[];
  const allOk = parts.length > 0 && parts.every((p) => p.ok);
  const statusColor = allOk ? '#15803d' : '#b91c1c';
  const statusLabel = allOk ? 'OK' : 'Needs attention';
  const lookback = scoutDailyLookbackDays();

  const row = (label: string, part: SyncPart | null) => {
    if (!part) {
      return `<tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;">${label}</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#94a3b8;">skipped</td></tr>`;
    }
    const color = part.ok ? '#15803d' : '#b91c1c';
    return `<tr>
      <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;"><b>${label}</b></td>
      <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;">
        <span style="color:${color};font-weight:600;">${part.ok ? 'OK' : 'FAILED'}</span>
        ${part.rows != null ? ` · ${part.rows} rows` : ''}<br>
        <span style="font-size:12px;color:#64748b;">${escapeHtml(part.message)}</span>
      </td>
    </tr>`;
  };

  const subject = `Media Cost A&L daily Scout sync · ${statusLabel} · ${range.from} → ${range.to}`;
  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
  <tr><td style="padding:20px 28px;background:#0f172a;color:#f8fafc;">
    <div style="font-size:13px;letter-spacing:0.04em;color:#94a3b8;">SMART ANALYTICS · MEDIA COST</div>
    <div style="font-size:20px;font-weight:700;margin-top:4px;">A&amp;L daily Scout sync</div>
  </td></tr>
  <tr><td style="padding:22px 28px;">
    <p style="margin:0 0 12px;font-size:14px;color:#334155;">
      Refreshed the last <b>${lookback}</b> UTC days from Scout (Meta website leads + Motility sales)
      ${warehouseMeta ? ' and Meta spend from the Wheeler warehouse' : ''}.
    </p>
    <p style="margin:0 0 16px;font-size:14px;">
      Status: <b style="color:${statusColor};">${statusLabel}</b>
      · Range: <b>${range.from}</b> → <b>${range.to}</b>
      · Runtime: ${secs}s
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;color:#0f172a;">
      ${row('Scout leads (incl. Meta / Facebook)', leads)}
      ${row('Scout sales (Motility deals)', sales)}
      ${row('Warehouse Meta spend', warehouseMeta)}
    </table>
    ${
      ads && ads.length
        ? `<p style="margin:16px 0 0;font-size:12px;color:#64748b;">Also ran platform ads sync: ${escapeHtml(JSON.stringify(ads))}</p>`
        : ''
    }
  </td></tr>
  <tr><td style="padding:14px 28px;border-top:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:#94a3b8;">
    Sent to ${MEDIA_COST_ADMIN_EMAILS.join(', ')} · Media Cost daily cron
  </td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    `Media Cost A&L daily Scout sync — ${statusLabel}`,
    `Range: ${range.from} to ${range.to} (last ${lookback} UTC days)`,
    `Runtime: ${secs}s`,
    '',
    leads ? `Scout leads: ${leads.ok ? 'OK' : 'FAILED'} · ${leads.message}` : 'Scout leads: skipped',
    sales ? `Scout sales: ${sales.ok ? 'OK' : 'FAILED'} · ${sales.message}` : 'Scout sales: skipped',
    warehouseMeta
      ? `Warehouse Meta: ${warehouseMeta.ok ? 'OK' : 'FAILED'} · ${warehouseMeta.message}`
      : 'Warehouse Meta: skipped',
  ].join('\n');

  return { subject, html, text, allOk };
}

export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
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
    range: { from: string; to: string };
    leads: SyncPart | null;
    sales: SyncPart | null;
    warehouseMeta: SyncPart | null;
    ads: unknown[] | null;
  } | null = null;

  for (const c of (clients ?? []) as Client[]) {
    if (!isActiveMediaCostSlug(c.slug)) continue;
    const platforms: Platform[] = [];
    if (c.google_ads_customer_id && env.google.configured()) platforms.push('google');
    // A&L Meta spend comes from Wheeler warehouse (below), not Meta Marketing API.
    if (c.slug !== SCOUT_AL_SLUG && c.meta_ad_account_id && env.meta.configured()) {
      platforms.push('meta');
    }
    const ads = platforms.length ? await syncClient(sb, c, platforms, customRange ?? undefined) : [];

    let scoutLeads: SyncPart | null = null;
    let scoutSales: SyncPart | null = null;
    let warehouseMeta: SyncPart | null = null;

    if (c.slug === SCOUT_AL_SLUG && env.scout.configured()) {
      const range = customRange ?? scoutDailyRange();
      // Meta website leads + Motility sales from Scout (last N UTC days).
      scoutLeads = await syncScoutLeadsForClient(sb, c, range);
      scoutSales = await syncScoutSalesForClient(sb, c, range);

      // Meta spend for the same window (warehouse → ad_stats). Leads stay Scout-only.
      if (env.warehouse.configured()) {
        const wh = await syncWarehouseMeta(sb, c, range);
        warehouseMeta = { ok: wh.ok, message: wh.message };
        if (syncClones) {
          const cl = await syncWarehouseClonesForClient(sb, c, ['meta', 'google', 'ga4'], range);
          warehouseMeta = {
            ok: wh.ok && cl.ok,
            message: `${wh.message} · clones: ${cl.message}`,
          };
        }
      }

      alEmail = {
        range,
        leads: scoutLeads,
        sales: scoutSales,
        warehouseMeta,
        ads: ads.length ? ads : null,
      };
    }

    if (ads.length || scoutLeads || scoutSales || warehouseMeta) {
      results[c.slug] = {
        ...(ads.length ? { ads } : {}),
        ...(scoutLeads ? { scout_leads: scoutLeads } : {}),
        ...(scoutSales ? { scout_sales: scoutSales } : {}),
        ...(warehouseMeta ? { warehouse_meta: warehouseMeta } : {}),
        ...(alEmail ? { lookback_days: scoutDailyLookbackDays(), range: alEmail.range } : {}),
      };
    }
  }

  let email: { ok: boolean; note: string } | null = null;
  if (alEmail && sendEmail) {
    const secs = Math.round((Date.now() - started) / 1000);
    const mail = buildAlEmail({ ...alEmail, secs });
    email = await sendMediaCostOpsEmail({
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
