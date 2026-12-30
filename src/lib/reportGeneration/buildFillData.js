import 'server-only';

import { JWT } from 'google-auth-library';
import { createClient } from '@supabase/supabase-js';
import { loadGcpServiceAccountCredentials } from '@/lib/pipeline/gcpCredentials';
import {
  fetchVdpOverviewBundle,
  vdpTokensFromBundles,
} from '@/lib/reportGeneration/vdpFillData';
import {
  googleAdsCustomerId,
  ownsSharedGoogleAdsCampaigns,
} from '@/lib/dealers/accountIds';

const EMPTY = {
  vdp_views: 0,
  sessions: 0,
  avg_session_duration: 0,
  users: 0,
  bounce_rate: 0,
  button_interactions: 0,
};

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function formatDuration(seconds) {
  const n = Number(seconds) || 0;
  const minutes = Math.floor(n / 60);
  const secs = Math.floor(n % 60);
  return `${minutes}m ${String(secs).padStart(2, '0')}s`;
}

function formatCurrency(value) {
  const n = Number(value) || 0;
  return `$${n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatNumber(value) {
  const n = Number(value) || 0;
  return Math.round(n).toLocaleString();
}

function formatPercent(value) {
  const n = Number(value) || 0;
  return `${n.toFixed(2)}%`;
}

function getPctChange(current, previous) {
  const curr = Number(current) || 0;
  const prev = Number(previous) || 0;
  if (!prev) return 'N/A';
  const change = ((curr - prev) / prev) * 100;
  const sign = change >= 0 ? '+' : '';
  return `${sign}${change.toFixed(2)}%`;
}

function getSharePct(part, total) {
  const p = Number(part) || 0;
  const t = Number(total) || 0;
  if (!t) return '0.00%';
  return `${((p / t) * 100).toFixed(2)}%`;
}

/** Previous period: month before start → day before start (matches Powerpoint Automations). */
export function previousRange(startDate) {
  const s = new Date(`${startDate}T00:00:00`);
  const prevStart = new Date(s);
  prevStart.setMonth(prevStart.getMonth() - 1);
  const prevEnd = new Date(s);
  prevEnd.setDate(prevEnd.getDate() - 1);
  const ymd = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { start: ymd(prevStart), end: ymd(prevEnd) };
}

export function monthLabel(endDate) {
  const d = new Date(`${endDate}T00:00:00`);
  return d.toLocaleString('en-US', { month: 'long', year: 'numeric' }).replace(' ', '_');
}

async function getGa4Token() {
  const credentials = loadGcpServiceAccountCredentials();
  const authClient = new JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/analytics.readonly'],
  });
  const { token } = await authClient.getAccessToken();
  if (!token) throw new Error('Failed to get GA4 access token');
  return token;
}

async function resolveAccountMeta(ga4CustomerId) {
  const supabase = serviceClient();
  if (!supabase) throw new Error('SUPABASE_SERVICE_ROLE_KEY not configured');
  const { data, error } = await supabase
    .from('smart_ga4_config')
    .select('ga4_property_id, account_name')
    .eq('client_id', String(ga4CustomerId))
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const propertyId = String(data?.ga4_property_id || '')
    .replace(/^properties\//, '')
    .trim();
  if (!propertyId) {
    throw new Error(`No GA4 property for client ${ga4CustomerId}`);
  }
  return { propertyId, accountName: data?.account_name || null };
}

/**
 * Live GA4 property totals + channel split — matches Explore unique users/sessions.
 * Do NOT SUM total_users/sessions from smart_ga4_page_data (page rows double-count).
 */
function metricsFromRow(m) {
  return {
    vdp_views: Number(m[0]?.value || 0),
    sessions: Number(m[1]?.value || 0),
    avg_session_duration: Number(m[2]?.value || 0),
    users: Number(m[3]?.value || 0),
    bounce_rate: Number(m[4]?.value || 0),
    button_interactions: 0,
  };
}

function addMetrics(into, row) {
  const prevSessions = into.sessions;
  const nextSessions = prevSessions + row.sessions;
  if (nextSessions > 0) {
    into.avg_session_duration =
      (into.avg_session_duration * prevSessions +
        row.avg_session_duration * row.sessions) /
      nextSessions;
    into.bounce_rate =
      (into.bounce_rate * prevSessions + row.bounce_rate * row.sessions) /
      nextSessions;
  }
  into.vdp_views += row.vdp_views;
  into.sessions = nextSessions;
  into.users += row.users;
  into.button_interactions += row.button_interactions;
}

async function fetchGa4BundleLive(propertyId, startDate, endDate, token) {
  const result = {
    ga4_paid: { ...EMPTY },
    ga4_org: { ...EMPTY },
    ga4_cross: { ...EMPTY },
    ga4_facebook: { ...EMPTY },
    ga4_direct: { ...EMPTY },
    ga4_total: { ...EMPTY },
  };

  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const metrics = [
    { name: 'screenPageViews' },
    { name: 'sessions' },
    { name: 'averageSessionDuration' },
    { name: 'totalUsers' },
    { name: 'bounceRate' },
  ];

  const [channelsRes, totalsRes] = await Promise.all([
    fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        dateRanges: [{ startDate, endDate }],
        dimensions: [{ name: 'sessionDefaultChannelGroup' }],
        metrics,
      }),
      signal: AbortSignal.timeout(60_000),
    }),
    fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        dateRanges: [{ startDate, endDate }],
        metrics,
      }),
      signal: AbortSignal.timeout(60_000),
    }),
  ]);

  if (!channelsRes.ok) {
    const txt = await channelsRes.text().catch(() => '');
    throw new Error(`GA4 channels ${channelsRes.status}: ${txt.slice(0, 180)}`);
  }
  if (!totalsRes.ok) {
    const txt = await totalsRes.text().catch(() => '');
    throw new Error(`GA4 totals ${totalsRes.status}: ${txt.slice(0, 180)}`);
  }

  const channelsJson = await channelsRes.json();
  const totalsJson = await totalsRes.json();

  // Facebook column in decks = Paid Social + Organic Social (Meta bundle).
  const channelMap = {
    'Paid Search': 'ga4_paid',
    'Organic Search': 'ga4_org',
    'Cross-network': 'ga4_cross',
    Direct: 'ga4_direct',
    'Paid Social': 'ga4_facebook',
    'Organic Social': 'ga4_facebook',
  };

  for (const row of channelsJson.rows || []) {
    const channel = row.dimensionValues?.[0]?.value;
    const key = channelMap[channel];
    if (!key) continue;
    const parsed = metricsFromRow(row.metricValues || []);
    if (key === 'ga4_facebook') {
      addMetrics(result[key], parsed);
    } else {
      result[key] = parsed;
    }
  }

  const totalRow = (totalsJson.rows || [])[0];
  if (totalRow) {
    result.ga4_total = metricsFromRow(totalRow.metricValues || []);
  }

  return result;
}

/** Daily page views for Overview compare chart (current or previous range). */
export async function fetchGa4DailyViews(propertyId, startDate, endDate, token) {
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'date' }],
      metrics: [{ name: 'screenPageViews' }],
      orderBys: [{ dimension: { dimensionName: 'date' } }],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`GA4 daily views ${res.status}: ${txt.slice(0, 180)}`);
  }
  const json = await res.json();
  return (json.rows || []).map((row) => {
    const raw = row.dimensionValues?.[0]?.value || '';
    const iso = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    return {
      date: iso,
      views: Number(row.metricValues?.[0]?.value || 0),
    };
  });
}

/** Paid Search + Cross-network combined (Explore-correct unique users for that filter). */
async function fetchGa4PaidCross(propertyId, startDate, endDate, token) {
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      metrics: [
        { name: 'screenPageViews' },
        { name: 'sessions' },
        { name: 'averageSessionDuration' },
        { name: 'totalUsers' },
        { name: 'bounceRate' },
      ],
      dimensionFilter: {
        filter: {
          fieldName: 'sessionDefaultChannelGroup',
          inListFilter: {
            values: ['Paid Search', 'Cross-network'],
          },
        },
      },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`GA4 paid+cross ${res.status}: ${txt.slice(0, 180)}`);
  }
  const json = await res.json();
  const m = json.rows?.[0]?.metricValues || [];
  return {
    vdp_views: Number(m[0]?.value || 0),
    sessions: Number(m[1]?.value || 0),
    avg_session_duration: Number(m[2]?.value || 0),
    users: Number(m[3]?.value || 0),
    bounce_rate: Number(m[4]?.value || 0),
    button_interactions: 0,
  };
}

function monthNameLabel(isoDate) {
  const d = new Date(`${isoDate}T00:00:00`);
  return d.toLocaleString('en-US', { month: 'long' });
}

function emptyAds() {
  return {
    cost: 0,
    impressions: 0,
    clicks: 0,
    cpc: 0,
    ctr: 0,
    impression_share: 0,
    source: null,
  };
}

function aggregateAdsRows(rows, shareKey = 'impression_share') {
  if (!rows?.length) return null;
  let cost = 0;
  let clicks = 0;
  let impressions = 0;
  let totalEligible = 0;
  let totalActual = 0;
  for (const r of rows) {
    const rowCost = Number(r.cost) || 0;
    const rowClicks = Number(r.clicks) || 0;
    const rowImpr = Number(r.impressions) || 0;
    cost += rowCost;
    clicks += rowClicks;
    impressions += rowImpr;
    const isVal = Number(r[shareKey] ?? r.impression_share) || 0;
    // search_impression_share is usually 0–1; some legacy rows may be 0–100
    const share = isVal > 1 ? isVal / 100 : isVal;
    if (rowImpr > 0 && share > 0) {
      totalEligible += rowImpr / share;
      totalActual += rowImpr;
    }
  }
  return {
    cost,
    impressions,
    clicks,
    cpc: clicks > 0 ? cost / clicks : 0,
    ctr: impressions > 0 ? clicks / impressions : 0,
    impression_share: totalEligible > 0 ? totalActual / totalEligible : 0,
  };
}

/** Page through a Supabase select until exhausted (avoids silent 1k/5k caps). */
async function fetchAllRows(buildQuery) {
  const pageSize = 1000;
  const all = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery(from, from + pageSize - 1);
    if (error) throw error;
    if (!data?.length) break;
    all.push(...data);
    if (data.length < pageSize) break;
  }
  return all;
}

/**
 * Google Ads MoM aggregate for Paid Search Ads Overview.
 * Prefers smart_warehouse_google (fresh), then wheeler_reports_ad_stats,
 * then legacy google_ads_metrics (often stale past mid-year).
 */
async function fetchAdsAggregate(customerId, startDate, endDate) {
  const empty = emptyAds();
  const supabase = serviceClient();
  if (!supabase) return empty;
  // Suffixed VDP ids (…A, …B) share one Google Ads customer. Only A carries spend.
  if (!ownsSharedGoogleAdsCampaigns(customerId)) return empty;
  const cid = googleAdsCustomerId(customerId);
  if (!cid) return empty;

  try {
    // 1) Warehouse clone — current sync path for Media / Wheeler Google Ads
    const warehouseRows = await fetchAllRows((from, to) =>
      supabase
        .from('smart_warehouse_google')
        .select('cost, impressions, clicks, search_impression_share')
        .eq('google_customer_id', cid)
        .gte('report_date', startDate)
        .lte('report_date', endDate)
        .range(from, to)
    );
    const fromWarehouse = aggregateAdsRows(
      warehouseRows,
      'search_impression_share'
    );
    if (fromWarehouse && (fromWarehouse.cost > 0 || fromWarehouse.impressions > 0)) {
      return { ...fromWarehouse, source: 'smart_warehouse_google' };
    }

    // 2) Wheeler reports ad stats (client linked by google_ads_customer_id)
    const { data: wrClient } = await supabase
      .from('wheeler_reports_clients')
      .select('id')
      .eq('google_ads_customer_id', cid)
      .maybeSingle();
    if (wrClient?.id) {
      const wheelerRows = await fetchAllRows((from, to) =>
        supabase
          .from('wheeler_reports_ad_stats')
          .select('cost, impressions, clicks, search_impression_share')
          .eq('client_id', wrClient.id)
          .eq('platform', 'google')
          .gte('date_from', startDate)
          .lte('date_to', endDate)
          .range(from, to)
      );
      const fromWheeler = aggregateAdsRows(
        wheelerRows,
        'search_impression_share'
      );
      if (fromWheeler && (fromWheeler.cost > 0 || fromWheeler.impressions > 0)) {
        return { ...fromWheeler, source: 'wheeler_reports_ad_stats' };
      }
    }

    // 3) Legacy google_ads_metrics (customer_id is bigint)
    const legacyRows = await fetchAllRows((from, to) =>
      supabase
        .from('google_ads_metrics')
        .select('cost, impressions, clicks, impression_share')
        .eq('customer_id', Number(cid))
        .gte('date', startDate)
        .lte('date', endDate)
        .range(from, to)
    );
    const fromLegacy = aggregateAdsRows(legacyRows, 'impression_share');
    if (fromLegacy && (fromLegacy.cost > 0 || fromLegacy.impressions > 0)) {
      return { ...fromLegacy, source: 'google_ads_metrics' };
    }

    // Also try client_id text match on legacy table
    const byClient = await fetchAllRows((from, to) =>
      supabase
        .from('google_ads_metrics')
        .select('cost, impressions, clicks, impression_share')
        .eq('client_id', cid)
        .gte('date', startDate)
        .lte('date', endDate)
        .range(from, to)
    );
    const fromClient = aggregateAdsRows(byClient, 'impression_share');
    if (fromClient) return { ...fromClient, source: 'google_ads_metrics.client_id' };

    return empty;
  } catch {
    return empty;
  }
}

function toTokenMap(current, previous, labels = {}) {
  const p = current.ga4_paid;
  const o = current.ga4_org;
  const c = current.ga4_cross;
  const pcx = current.ga4_paid_cross || EMPTY;
  const fb = current.ga4_facebook || EMPTY;
  const d = current.ga4_direct || EMPTY;
  const t = current.ga4_total;
  const a = current.ads;
  const pp = previous.ga4_paid;
  const po = previous.ga4_org;
  const pc = previous.ga4_cross;
  const ppcx = previous.ga4_paid_cross || EMPTY;
  const pfb = previous.ga4_facebook || EMPTY;
  const pd = previous.ga4_direct || EMPTY;
  const pt = previous.ga4_total;
  const pa = previous.ads;

  return {
    customer_name: labels.customerName || '',
    current_month_label: labels.currentMonthLabel || '',
    previous_month_label: labels.previousMonthLabel || '',

    ga4_total_views: formatNumber(t.vdp_views),
    ga4_total_sessions: formatNumber(t.sessions),
    ga4_total_duration: formatDuration(t.avg_session_duration),
    ga4_total_users: formatNumber(t.users),
    ga4_total_bounce: formatPercent(t.bounce_rate * 100),
    ga4_total_buttons: formatNumber(t.button_interactions),

    ga4_total_views_prev: formatNumber(pt.vdp_views),
    ga4_total_sessions_prev: formatNumber(pt.sessions),
    ga4_total_duration_prev: formatDuration(pt.avg_session_duration),
    ga4_total_users_prev: formatNumber(pt.users),
    ga4_total_bounce_prev: formatPercent(pt.bounce_rate * 100),
    ga4_total_buttons_prev: formatNumber(pt.button_interactions),

    ga4_total_views_pct: getPctChange(t.vdp_views, pt.vdp_views),
    ga4_total_sessions_pct: getPctChange(t.sessions, pt.sessions),
    ga4_total_duration_pct: getPctChange(
      t.avg_session_duration,
      pt.avg_session_duration
    ),
    ga4_total_users_pct: getPctChange(t.users, pt.users),
    ga4_total_bounce_pct: getPctChange(t.bounce_rate, pt.bounce_rate),
    ga4_total_buttons_pct: getPctChange(
      t.button_interactions,
      pt.button_interactions
    ),

    ga4_paid_views: formatNumber(p.vdp_views),
    ga4_paid_sessions: formatNumber(p.sessions),
    ga4_paid_duration: formatDuration(p.avg_session_duration),
    ga4_paid_users: formatNumber(p.users),
    ga4_paid_bounce: formatPercent(p.bounce_rate * 100),
    ga4_paid_buttons: formatNumber(p.button_interactions),
    ga4_paid_views_prev: formatNumber(pp.vdp_views),
    ga4_paid_sessions_prev: formatNumber(pp.sessions),
    ga4_paid_duration_prev: formatDuration(pp.avg_session_duration),
    ga4_paid_users_prev: formatNumber(pp.users),
    ga4_paid_bounce_prev: formatPercent(pp.bounce_rate * 100),
    ga4_paid_buttons_prev: formatNumber(pp.button_interactions),
    ga4_paid_views_pct: getSharePct(p.vdp_views, t.vdp_views),
    ga4_paid_sessions_pct: getSharePct(p.sessions, t.sessions),
    ga4_paid_users_pct: getSharePct(p.users, t.users),
    ga4_paid_buttons_pct: getSharePct(p.button_interactions, t.button_interactions),
    ga4_paid_duration_pct: getPctChange(
      p.avg_session_duration,
      pp.avg_session_duration
    ),
    ga4_paid_bounce_pct: getPctChange(p.bounce_rate, pp.bounce_rate),

    ga4_cross_views: formatNumber(c.vdp_views),
    ga4_cross_sessions: formatNumber(c.sessions),
    ga4_cross_duration: formatDuration(c.avg_session_duration),
    ga4_cross_users: formatNumber(c.users),
    ga4_cross_bounce: formatPercent(c.bounce_rate * 100),
    ga4_cross_buttons: formatNumber(c.button_interactions),
    ga4_cross_views_prev: formatNumber(pc.vdp_views),
    ga4_cross_sessions_prev: formatNumber(pc.sessions),
    ga4_cross_duration_prev: formatDuration(pc.avg_session_duration),
    ga4_cross_users_prev: formatNumber(pc.users),
    ga4_cross_bounce_prev: formatPercent(pc.bounce_rate * 100),
    ga4_cross_buttons_prev: formatNumber(pc.button_interactions),
    ga4_cross_views_pct: getSharePct(c.vdp_views, t.vdp_views),
    ga4_cross_sessions_pct: getSharePct(c.sessions, t.sessions),
    ga4_cross_users_pct: getSharePct(c.users, t.users),
    ga4_cross_buttons_pct: getSharePct(c.button_interactions, t.button_interactions),
    ga4_cross_duration_pct: getPctChange(
      c.avg_session_duration,
      pc.avg_session_duration
    ),
    ga4_cross_bounce_pct: getPctChange(c.bounce_rate, pc.bounce_rate),

    ga4_org_views: formatNumber(o.vdp_views),
    ga4_org_sessions: formatNumber(o.sessions),
    ga4_org_duration: formatDuration(o.avg_session_duration),
    ga4_org_users: formatNumber(o.users),
    ga4_org_bounce: formatPercent(o.bounce_rate * 100),
    ga4_org_buttons: formatNumber(o.button_interactions),
    ga4_org_views_prev: formatNumber(po.vdp_views),
    ga4_org_sessions_prev: formatNumber(po.sessions),
    ga4_org_duration_prev: formatDuration(po.avg_session_duration),
    ga4_org_users_prev: formatNumber(po.users),
    ga4_org_bounce_prev: formatPercent(po.bounce_rate * 100),
    ga4_org_buttons_prev: formatNumber(po.button_interactions),
    ga4_org_views_pct: getSharePct(o.vdp_views, t.vdp_views),
    ga4_org_sessions_pct: getSharePct(o.sessions, t.sessions),
    ga4_org_users_pct: getSharePct(o.users, t.users),
    ga4_org_buttons_pct: getSharePct(o.button_interactions, t.button_interactions),
    ga4_org_duration_pct: getPctChange(
      o.avg_session_duration,
      po.avg_session_duration
    ),
    ga4_org_bounce_pct: getPctChange(o.bounce_rate, po.bounce_rate),
    // MoM % for Overview channel matrix (share tokens above stay as share)
    ga4_org_views_mom: getPctChange(o.vdp_views, po.vdp_views),
    ga4_org_sessions_mom: getPctChange(o.sessions, po.sessions),
    ga4_org_users_mom: getPctChange(o.users, po.users),

    // Facebook = Paid Social + Organic Social
    ga4_facebook_views: formatNumber(fb.vdp_views),
    ga4_facebook_sessions: formatNumber(fb.sessions),
    ga4_facebook_users: formatNumber(fb.users),
    ga4_facebook_views_prev: formatNumber(pfb.vdp_views),
    ga4_facebook_sessions_prev: formatNumber(pfb.sessions),
    ga4_facebook_users_prev: formatNumber(pfb.users),
    ga4_facebook_views_pct: getPctChange(fb.vdp_views, pfb.vdp_views),
    ga4_facebook_sessions_pct: getPctChange(fb.sessions, pfb.sessions),
    ga4_facebook_users_pct: getPctChange(fb.users, pfb.users),

    // Direct
    ga4_direct_views: formatNumber(d.vdp_views),
    ga4_direct_sessions: formatNumber(d.sessions),
    ga4_direct_users: formatNumber(d.users),
    ga4_direct_views_prev: formatNumber(pd.vdp_views),
    ga4_direct_sessions_prev: formatNumber(pd.sessions),
    ga4_direct_users_prev: formatNumber(pd.users),
    ga4_direct_views_pct: getPctChange(d.vdp_views, pd.vdp_views),
    ga4_direct_sessions_pct: getPctChange(d.sessions, pd.sessions),
    ga4_direct_users_pct: getPctChange(d.users, pd.users),

    // Paid Search + Cross-network (global Drive template)
    ga4_paid_cross_views: formatNumber(pcx.vdp_views),
    ga4_paid_cross_sessions: formatNumber(pcx.sessions),
    ga4_paid_cross_duration: formatDuration(pcx.avg_session_duration),
    ga4_paid_cross_users: formatNumber(pcx.users),
    ga4_paid_cross_bounce: formatPercent(pcx.bounce_rate * 100),
    ga4_paid_cross_views_prev: formatNumber(ppcx.vdp_views),
    ga4_paid_cross_sessions_prev: formatNumber(ppcx.sessions),
    ga4_paid_cross_duration_prev: formatDuration(ppcx.avg_session_duration),
    ga4_paid_cross_users_prev: formatNumber(ppcx.users),
    ga4_paid_cross_bounce_prev: formatPercent(ppcx.bounce_rate * 100),
    // Overview MoM %
    ga4_paid_cross_views_pct: getPctChange(pcx.vdp_views, ppcx.vdp_views),
    ga4_paid_cross_sessions_pct: getPctChange(pcx.sessions, ppcx.sessions),
    ga4_paid_cross_duration_pct: getPctChange(
      pcx.avg_session_duration,
      ppcx.avg_session_duration
    ),
    ga4_paid_cross_users_pct: getPctChange(pcx.users, ppcx.users),
    ga4_paid_cross_bounce_pct: getPctChange(pcx.bounce_rate, ppcx.bounce_rate),
    // Share of property total (Paid Search Data slide)
    ga4_paid_cross_views_pct_new: getSharePct(pcx.vdp_views, t.vdp_views),
    ga4_paid_cross_sessions_pct_new: getSharePct(pcx.sessions, t.sessions),
    ga4_paid_cross_duration_pct_new: getPctChange(
      pcx.avg_session_duration,
      ppcx.avg_session_duration
    ),
    ga4_paid_cross_users_pct_new: getSharePct(pcx.users, t.users),
    ga4_paid_cross_bounce_pct_new: getPctChange(
      pcx.bounce_rate,
      ppcx.bounce_rate
    ),

    ads_cost: formatCurrency(a.cost),
    ads_impr: formatNumber(a.impressions),
    ads_clicks: formatNumber(a.clicks),
    ads_cpc: formatCurrency(a.cpc),
    ads_ctr: formatPercent(a.ctr * 100),
    ads_impr_share: formatPercent(a.impression_share * 100),
    ads_cost_prev: formatCurrency(pa.cost),
    ads_impr_prev: formatNumber(pa.impressions),
    ads_clicks_prev: formatNumber(pa.clicks),
    ads_cpc_prev: formatCurrency(pa.cpc),
    ads_ctr_prev: formatPercent(pa.ctr * 100),
    ads_impr_share_prev: formatPercent(pa.impression_share * 100),
    ads_cost_pct: getPctChange(a.cost, pa.cost),
    ads_impr_pct: getPctChange(a.impressions, pa.impressions),
    ads_clicks_pct: getPctChange(a.clicks, pa.clicks),
    ads_cpc_pct: getPctChange(a.cpc, pa.cpc),
    ads_ctr_pct: getPctChange(a.ctr, pa.ctr),
    ads_impr_share_pct: getPctChange(a.impression_share, pa.impression_share),
  };
}

/**
 * Build PPTX token map.
 * Users / sessions / bounce / duration come from live GA4 (Explore-correct).
 * Page-table SUM of users/sessions is intentionally NOT used — it double-counts.
 */
export async function buildPptxFillData({
  ga4CustomerId,
  startDate,
  endDate,
  customerName,
}) {
  const { propertyId, accountName } = await resolveAccountMeta(ga4CustomerId);
  const token = await getGa4Token();
  const prev = previousRange(startDate);

  const [
    currentGa4,
    previousGa4,
    currentPaidCross,
    previousPaidCross,
    currentAds,
    previousAds,
    vdpCurrent,
    vdpPrevious,
  ] = await Promise.all([
    fetchGa4BundleLive(propertyId, startDate, endDate, token),
    fetchGa4BundleLive(propertyId, prev.start, prev.end, token),
    fetchGa4PaidCross(propertyId, startDate, endDate, token),
    fetchGa4PaidCross(propertyId, prev.start, prev.end, token),
    fetchAdsAggregate(ga4CustomerId, startDate, endDate),
    fetchAdsAggregate(ga4CustomerId, prev.start, prev.end),
    fetchVdpOverviewBundle({
      ga4CustomerId,
      startDate,
      endDate,
      ga4PropertyId: propertyId,
    }),
    fetchVdpOverviewBundle({
      ga4CustomerId,
      startDate: prev.start,
      endDate: prev.end,
      ga4PropertyId: propertyId,
    }),
  ]);

  const current = {
    ...currentGa4,
    ga4_paid_cross: currentPaidCross,
    ads: currentAds,
  };
  const previous = {
    ...previousGa4,
    ga4_paid_cross: previousPaidCross,
    ads: previousAds,
  };
  const adsSource = currentAds?.source || previousAds?.source || null;
  const labels = {
    customerName: customerName || accountName || '',
    currentMonthLabel: monthNameLabel(endDate),
    previousMonthLabel: monthNameLabel(prev.end),
  };
  const tokens = {
    ...toTokenMap(current, previous, labels),
    ...vdpTokensFromBundles(vdpCurrent, vdpPrevious, {
      formatNumber,
      getPctChange,
    }),
  };

  return {
    tokens,
    // Smart Analytics VDPs slide — Overview compare chart uses VDP daily
    chartSeries: {
      current: vdpCurrent.daily || [],
      previous: vdpPrevious.daily || [],
      currentLabel: labels.currentMonthLabel,
      previousLabel: labels.previousMonthLabel,
    },
    meta: {
      accountName: labels.customerName,
      propertyId,
      ga4CustomerId: String(ga4CustomerId),
      range: { start: startDate, end: endDate },
      previousRange: prev,
      tokenCount: Object.keys(tokens).length,
      source: 'ga4_live_api+vdp_overview',
      adsSource,
      note: 'GA4 Explore + VDP Overview + Google Ads (warehouse/wheeler/legacy)',
      sampleSlideTokens: {
        customer_name: tokens.customer_name,
        current_month_label: tokens.current_month_label,
        previous_month_label: tokens.previous_month_label,
        ga4_total_users: tokens.ga4_total_users,
        ga4_total_sessions: tokens.ga4_total_sessions,
        ga4_total_views: tokens.ga4_total_views,
        ga4_paid_cross_views: tokens.ga4_paid_cross_views,
        vdp_total_views: tokens.vdp_total_views,
        vdp_org_views: tokens.vdp_org_views,
        vdp_paid_cross_views: tokens.vdp_paid_cross_views,
        vdp_facebook_views: tokens.vdp_facebook_views,
        vdp_direct_views: tokens.vdp_direct_views,
        ads_cost: tokens.ads_cost,
        ads_impr: tokens.ads_impr,
        ads_clicks: tokens.ads_clicks,
        ads_cpc: tokens.ads_cpc,
        ads_ctr: tokens.ads_ctr,
        ads_impr_share: tokens.ads_impr_share,
      },
    },
  };
}
