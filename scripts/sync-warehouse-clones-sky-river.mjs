/**
 * Sync Sky River RV warehouse clones, then email a custom completion notice.
 * No frontend changes. Email uses Edge Function ops-notify-email (SMTP secrets).
 *
 * Usage: node scripts/sync-warehouse-clones-sky-river.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const QB = 'Sky River RV #10479';
const FROM = '2026-11-01';
const TO = new Date().toISOString().slice(0, 10);
const CHUNK = 500;
const RECIPIENT = 'aditya@brandmirchi.com';

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

async function upsert(sb, table, rows, onConflict) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await sb.from(table).upsert(rows.slice(i, i + CHUNK), { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

function money(n) {
  return `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const started = Date.now();
const wh = postgres(env.WAREHOUSE_URL, { prepare: false, ssl: 'require', max: 1 });
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const summary = {
  dealer: QB,
  from: FROM,
  to: TO,
  meta: { rows: 0, spend: 0 },
  google: { rows: 0, cost: 0 },
  ga4: { rows: 0, sessions: 0 },
  errors: [],
};

try {
  const map = await wh`
    select qb_customer_name, meta_ad_account_ids, google_customer_ids, ga4_property_ids
    from qb_client_mapping where is_active and qb_customer_name = ${QB} limit 1
  `;
  if (!map.length) throw new Error(`No warehouse mapping for ${QB}`);
  const metas = (map[0].meta_ad_account_ids || []).map(String);
  const googles = (map[0].google_customer_ids || []).map(String);
  const ga4s = (map[0].ga4_property_ids || []).map(String);

  // Meta
  try {
    const metaRaw = await wh`
      select meta_account_id::text, report_date::text, spend, impressions, clicks, reach, link_clicks
      from meta_ads_account_daily
      where meta_account_id::text in ${wh(metas)}
        and report_date >= ${FROM}::date and report_date <= ${TO}::date
    `;
    await upsert(
      sb,
      'smart_warehouse_meta',
      metaRaw.map((r) => ({
        qb_customer_name: QB,
        meta_account_id: String(r.meta_account_id),
        report_date: String(r.report_date).slice(0, 10),
        spend: Number(r.spend) || 0,
        impressions: Math.round(Number(r.impressions) || 0),
        clicks: Math.round(Number(r.clicks) || 0),
        reach: Math.round(Number(r.reach) || 0),
        link_clicks: Math.round(Number(r.link_clicks) || 0),
        synced_at: new Date().toISOString(),
      })),
      'meta_account_id,report_date',
    );
    summary.meta.rows = metaRaw.length;
    summary.meta.spend = metaRaw.reduce((a, r) => a + (Number(r.spend) || 0), 0);
  } catch (e) {
    summary.errors.push(`meta: ${e instanceof Error ? e.message : String(e)}`);
  }

  // Google
  try {
    const gRaw = await wh`
      select a.customer_id::text as google_customer_id, c.campaign_id::text as campaign_id,
             c.campaign_name, c.campaign_type, s.report_date::text as report_date,
             s.cost, s.impressions, s.clicks, s.conversions, s.conversion_value, s.search_impression_share
      from google_ads_accounts a
      join google_ads_campaigns c on c.account_id = a.id
      join google_ads_campaign_stats s on s.campaign_id = c.id
      where a.customer_id::text in ${wh(googles)}
        and s.report_date >= ${FROM}::date and s.report_date <= ${TO}::date
    `;
    await upsert(
      sb,
      'smart_warehouse_google',
      gRaw.map((r) => ({
        qb_customer_name: QB,
        google_customer_id: String(r.google_customer_id),
        campaign_id: String(r.campaign_id),
        campaign_name: r.campaign_name ?? null,
        campaign_type: r.campaign_type ?? null,
        report_date: String(r.report_date).slice(0, 10),
        cost: Number(r.cost) || 0,
        impressions: Math.round(Number(r.impressions) || 0),
        clicks: Math.round(Number(r.clicks) || 0),
        conversions: Number(r.conversions) || 0,
        conversion_value: Number(r.conversion_value) || 0,
        search_impression_share: r.search_impression_share == null ? null : Number(r.search_impression_share),
        synced_at: new Date().toISOString(),
      })),
      'google_customer_id,campaign_id,report_date',
    );
    summary.google.rows = gRaw.length;
    summary.google.cost = gRaw.reduce((a, r) => a + (Number(r.cost) || 0), 0);
  } catch (e) {
    summary.errors.push(`google: ${e instanceof Error ? e.message : String(e)}`);
  }

  // GA4
  try {
    const gaRaw = await wh`
      select property_id::text as ga4_property_id, report_date::text as report_date,
             coalesce(nullif(default_channel_group, ''), '(not set)') as default_channel_group,
             sessions, total_users, new_users, engaged_sessions, conversions, total_revenue
      from ga4_traffic_sources_daily
      where property_id::text in ${wh(ga4s)}
        and report_date >= ${FROM}::date and report_date <= ${TO}::date
    `;
    await upsert(
      sb,
      'smart_warehouse_ga4',
      gaRaw.map((r) => ({
        qb_customer_name: QB,
        ga4_property_id: String(r.ga4_property_id),
        report_date: String(r.report_date).slice(0, 10),
        default_channel_group: r.default_channel_group || '(not set)',
        sessions: Math.round(Number(r.sessions) || 0),
        total_users: Math.round(Number(r.total_users) || 0),
        new_users: Math.round(Number(r.new_users) || 0),
        engaged_sessions: Math.round(Number(r.engaged_sessions) || 0),
        conversions: Math.round(Number(r.conversions) || 0),
        total_revenue: Number(r.total_revenue) || 0,
        synced_at: new Date().toISOString(),
      })),
      'ga4_property_id,report_date,default_channel_group',
    );
    summary.ga4.rows = gaRaw.length;
    summary.ga4.sessions = gaRaw.reduce((a, r) => a + (Number(r.sessions) || 0), 0);
  } catch (e) {
    summary.errors.push(`ga4: ${e instanceof Error ? e.message : String(e)}`);
  }

  await sb.from('smart_warehouse_sync_runs').insert({
    kind: 'all',
    qb_customer_name: QB,
    date_from: FROM,
    date_to: TO,
    status: summary.errors.length ? 'error' : 'ok',
    rows: summary.meta.rows + summary.google.rows + summary.ga4.rows,
    message: JSON.stringify(summary),
    finished_at: new Date().toISOString(),
  });

  const secs = Math.round((Date.now() - started) / 1000);
  const ok = summary.errors.length === 0;
  const subject = ok
    ? `Sky River warehouse sync complete — ${FROM} to ${TO}`
    : `Sky River warehouse sync finished with errors — ${FROM} to ${TO}`;

  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#f1f5f9;font-family:Segoe UI,Arial,sans-serif;color:#0f172a;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;"><tr><td align="center">
<table width="640" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
  <tr><td style="padding:24px 28px;background:#0f172a;color:#fff;">
    <div style="font-size:13px;opacity:.75;letter-spacing:.04em;">SMART ANALYTICS · WHEELER WAREHOUSE</div>
    <div style="font-size:22px;font-weight:700;margin-top:6px;">Sky River sync complete</div>
    <div style="font-size:13px;margin-top:8px;opacity:.85;">${FROM} → ${TO}</div>
  </td></tr>
  <tr><td style="padding:24px 28px;font-size:14px;line-height:1.55;">
    <p style="margin:0 0 12px;">Custom warehouse clone fetch for <b>${QB}</b> finished.</p>
    <ul style="margin:0;padding-left:18px;color:#334155;">
      <li><b>Meta</b>: ${summary.meta.rows} rows · spend ${money(summary.meta.spend)}</li>
      <li><b>Google</b>: ${summary.google.rows} rows · cost ${money(summary.google.cost)}</li>
      <li><b>GA4</b>: ${summary.ga4.rows} rows · ${summary.ga4.sessions.toLocaleString()} sessions</li>
      <li>Tables: smart_warehouse_meta / google / ga4</li>
      <li>Runtime: ${secs}s</li>
      <li>Errors: <b style="color:${ok ? '#15803d' : '#b91c1c'};">${summary.errors.length}</b></li>
    </ul>
    ${
      summary.errors.length
        ? `<p style="margin:16px 0 0;font-size:13px;color:#b91c1c;"><b>Errors:</b><br>${summary.errors.map((e) => e.replace(/</g, '&lt;')).join('<br>')}</p>`
        : ''
    }
  </td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:#94a3b8;">
    One-off Sky River warehouse sync · no frontend change · Smart Analytics
  </td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    'Sky River warehouse sync complete',
    `Dealer: ${QB}`,
    `Range: ${FROM} to ${TO}`,
    `Meta: ${summary.meta.rows} rows, ${money(summary.meta.spend)}`,
    `Google: ${summary.google.rows} rows, ${money(summary.google.cost)}`,
    `GA4: ${summary.ga4.rows} rows, ${summary.ga4.sessions} sessions`,
    `Runtime: ${secs}s`,
    `Errors: ${summary.errors.length}`,
    ...(summary.errors.length ? ['', ...summary.errors] : []),
  ].join('\n');

  // Prefer Edge Function (has SMTP_PASS secret). Fallback: local SMTP_* if present.
  let emailed = false;
  let emailNote = '';
  try {
    const { data, error } = await sb.functions.invoke('ops-notify-email', {
      body: { to: [RECIPIENT], subject, html, text, kind: 'sky_river_warehouse_sync' },
    });
    if (error) throw error;
    emailed = !!(data && data.ok);
    emailNote = JSON.stringify(data);
  } catch (e) {
    const pass = (env.SMTP_PASS || '').replace(/\s+/g, '');
    if (!pass) {
      emailNote = `email skipped: ${e instanceof Error ? e.message : String(e)} (no local SMTP_PASS)`;
    } else {
      const nodemailer = (await import('nodemailer')).default;
      const user = env.SMTP_USER || 'devops@brandmirchi.com';
      const transporter = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        auth: { user, pass },
      });
      await transporter.sendMail({
        from: `Smart Analytics <${user}>`,
        to: RECIPIENT,
        subject,
        html,
        text,
      });
      emailed = true;
      emailNote = 'sent via local SMTP';
    }
  }

  console.log(JSON.stringify({ ok, summary, emailed, emailNote, secs }, null, 2));
  if (!ok) process.exitCode = 1;
} catch (e) {
  console.error('FAIL', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await wh.end({ timeout: 5 });
}
