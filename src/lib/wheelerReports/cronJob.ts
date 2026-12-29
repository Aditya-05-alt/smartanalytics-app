// Auth and status email for the daily Media Cost cron.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { monthName, monthStart, rangeLabel, shortDate } from './dates';

export type SyncPart = { ok: boolean; rows?: number; message: string; stale?: boolean; latest?: string | null };

const TICKET_KIND = 'cron_ticket';
const TICKET_TTL_MS = 10 * 60_000;

/**
 * Accepts the shared CRON secret, or a one-time ticket issued by the pg_cron job
 * (supabase/cron/media-cost-daily-sync.schedule.sql), which stores only its hash.
 */
export async function authorizeCron(header: string | null, sb: () => SupabaseClient): Promise<boolean> {
  const given = header ?? '';
  const secret = process.env.WHEELER_REPORTS_CRON_SECRET || process.env.CRON_SECRET;
  if (secret) {
    const got = Buffer.from(given);
    const want = Buffer.from(`Bearer ${secret}`);
    if (got.length === want.length && timingSafeEqual(got, want)) return true;
  }
  const ticket = given.match(/^Ticket ([0-9a-f]{64})$/)?.[1];
  if (!ticket) return false;
  // Deleting claims the ticket, so it works once.
  const { data, error } = await sb()
    .from('wheeler_reports_sync_runs')
    .delete()
    .eq('kind', TICKET_KIND)
    .is('client_id', null)
    .eq('message', createHash('sha256').update(ticket).digest('hex'))
    .gte('started_at', new Date(Date.now() - TICKET_TTL_MS).toISOString())
    .select('id');
  return !error && !!data?.length;
}

/** Latest saved day per feed and month-to-date sales, for the email. */
export async function loadFreshness(sb: SupabaseClient, clientId: string, today: string) {
  const latest = async (table: string, col: string, platform?: string) => {
    let q = sb.from(table).select(col).eq('client_id', clientId);
    if (platform) q = q.eq('platform', platform);
    const { data } = await q.lte(col, today).order(col, { ascending: false }).limit(1);
    const v = (data?.[0] as unknown as Record<string, string> | undefined)?.[col];
    return v ? String(v).slice(0, 10) : null;
  };
  const month = monthStart(today);
  const [lead, sale, google, meta, mtd] = await Promise.all([
    latest('wheeler_reports_leads', 'lead_date'),
    latest('wheeler_reports_sales', 'date_from'),
    latest('wheeler_reports_ad_stats', 'date_to', 'google'),
    latest('wheeler_reports_ad_stats', 'date_to', 'meta'),
    sb.from('wheeler_reports_sales').select('units').eq('client_id', clientId).gte('date_from', month).lte('date_from', today),
  ]);
  return {
    lead, sale, google, meta, month,
    monthSales: mtd.error ? null : (mtd.data ?? []).reduce((s, r) => s + Number(r.units), 0),
  };
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const staleFeed = (p: SyncPart | null) => !!p && !p.ok && !!p.stale;

export function buildCronEmail(opts: {
  range: { from: string; to: string };
  salesRange: { from: string; to: string };
  leads: SyncPart | null;
  sales: SyncPart | null;
  warehouseMeta: SyncPart | null;
  google: SyncPart | null;
  monthSales?: { month: string; units: number } | null;
  recipients: string[];
  reportUrl: string;
  secs: number;
}) {
  const { range, salesRange, leads, sales, warehouseMeta, google, secs } = opts;
  const parts: [string, SyncPart | null][] = [
    ['Leads', leads],
    ['Sales', sales],
    ['Google Ads spend', google],
    ['Meta spend', warehouseMeta],
  ];
  const ran = [leads, sales, google, warehouseMeta].filter(Boolean) as SyncPart[];
  const allOk = ran.length > 0 && ran.every((p) => p.ok);
  // A warehouse feed that has been down for a while is flagged but doesn't hide a good run.
  const updated = allOk || (staleFeed(warehouseMeta) && ran.length > 1 && ran.every((p) => p === warehouseMeta || p.ok));
  const heading = updated ? 'Media Cost updated' : 'Media Cost sync needs attention';
  const statusColor = updated ? '#15803d' : '#b91c1c';
  const day = shortDate(range.to);
  const metaNote = updated && staleFeed(warehouseMeta)
    ? ` (no new Meta spend${warehouseMeta.latest ? ` since ${shortDate(warehouseMeta.latest)}` : ''})`
    : '';
  const subject = `${heading} · A&L RV Sales · ${day}${metaNote}`;
  const summary = updated ? 'The daily Media Cost sync finished and the report is updated.' : 'Part of the daily Media Cost sync failed. Details below.';
  const covers = `Leads: ${rangeLabel(range.from, range.to)}. Sales: ${rangeLabel(salesRange.from, salesRange.to)}, by contract date.`;
  const mtd = opts.monthSales ? `${opts.monthSales.units} sales so far in ${monthName(opts.monthSales.month)}.` : '';
  const cell = 'padding:8px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;';

  const state = (p: SyncPart) => p.ok ? { label: 'Updated', color: '#15803d' }
    : staleFeed(p) ? { label: 'No new data', color: '#b45309' } : { label: 'Failed', color: '#b91c1c' };

  const row = ([label, part]: [string, SyncPart | null]) => {
    if (!part) {
      return `<tr><td style="${cell}color:#64748b;">${label}</td><td style="${cell}color:#94a3b8;">Skipped</td></tr>`;
    }
    const s = state(part);
    return `<tr>
      <td style="${cell}padding-right:12px;white-space:nowrap;"><b>${label}</b></td>
      <td style="${cell}">
        <span style="color:${s.color};font-weight:600;">${s.label}</span>
        ${part.latest ? ` · latest data ${shortDate(part.latest)}` : ''}<br>
        <span style="font-size:12px;color:#64748b;">${escapeHtml(part.message)}</span>
      </td>
    </tr>`;
  };

  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
  <tr><td style="padding:20px 28px;background:#0f172a;color:#f8fafc;">
    <div style="font-size:13px;letter-spacing:0.04em;color:#94a3b8;">SMART ANALYTICS · A&amp;L RV SALES</div>
    <div style="font-size:20px;font-weight:700;margin-top:4px;">${heading}</div>
  </td></tr>
  <tr><td style="padding:22px 28px;font-size:14px;color:#334155;">
    <p style="margin:0 0 12px;"><b style="color:${statusColor};">${summary}</b>${mtd ? ` ${mtd}` : ''}</p>
    <p style="margin:0 0 16px;">${covers}</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;color:#0f172a;">
      ${parts.map(row).join('')}
    </table>
    <p style="margin:18px 0 0;"><a href="${opts.reportUrl}" style="color:#1d4ed8;font-weight:600;">Open the Media Cost report</a></p>
  </td></tr>
  <tr><td style="padding:14px 28px;border-top:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:#94a3b8;">
    Media Cost daily sync · ${secs}s · Sent to ${escapeHtml(opts.recipients.join(', '))}
  </td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    `${heading} (A&L RV Sales, ${day})`,
    summary,
    ...(mtd ? [mtd] : []),
    covers,
    '',
    ...parts.map(([label, p]) => `${label}: ${p ? `${state(p).label}${p.latest ? ` (latest data ${p.latest})` : ''} · ${p.message}` : 'Skipped'}`),
    '',
    opts.reportUrl,
  ].join('\n');

  return { subject, html, text, allOk };
}
