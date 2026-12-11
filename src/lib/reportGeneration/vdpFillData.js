import 'server-only';

import { createClient } from '@supabase/supabase-js';
import { fetchVdpKpiFiltered } from '@/lib/api/vdpKpiFetch';
import { mergeChannelBreakdownRows } from '@/lib/ga4/channelBreakdownMerge';
import { normalizeChannelKey } from '@/lib/ga4/channelGroups';

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function viewsByChannel(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const name = String(row.channel_bucket || '').trim();
    if (!name) continue;
    map.set(
      normalizeChannelKey(name),
      (map.get(normalizeChannelKey(name)) || 0) + (Number(row.views) || 0)
    );
  }
  const get = (...names) =>
    names.reduce((sum, n) => sum + (map.get(normalizeChannelKey(n)) || 0), 0);

  return {
    organic: get('Organic Search'),
    paidSearch: get('Paid Search'),
    crossNetwork: get('Cross-network'),
    paidCross: get('Paid Search', 'Cross-network'),
    facebook: get('Paid Social', 'Organic Social'),
    direct: get('Direct'),
  };
}

async function fetchVdpChannelBreakdown(supabase, clientId, from, to, ga4PropertyId) {
  const propertyId = ga4PropertyId
    ? String(ga4PropertyId).replace(/^properties\//, '')
    : null;
  const base = {
    p_client_id: String(clientId).trim(),
    p_from: String(from).slice(0, 10),
    p_to: String(to).slice(0, 10),
    p_page_type: 'VDP',
    p_channels: null,
    p_ga4_property_id: propertyId,
  };

  // Prefer summary RPC (same path Overview uses when available).
  const { data: summary, error: summaryError } = await supabase.rpc(
    'get_ga4_channel_breakdown_summary',
    base
  );
  if (!summaryError) {
    return mergeChannelBreakdownRows(summary || []);
  }

  const { data, error } = await supabase.rpc('get_ga4_channel_breakdown', {
    ...base,
    p_types: null,
    p_classes: null,
    p_condition: 'BOTH',
    p_makes: null,
    p_models: null,
    p_years: null,
    p_locations: null,
    p_sources: null,
  });
  if (error) throw new Error(`VDP channel breakdown: ${error.message}`);
  return mergeChannelBreakdownRows(data || []);
}

/**
 * VDP totals + channel split + daily series — same sources as Overview KPI / channel table.
 */
export async function fetchVdpOverviewBundle({
  ga4CustomerId,
  startDate,
  endDate,
  ga4PropertyId,
}) {
  const supabase = serviceClient();
  if (!supabase) {
    return {
      total: 0,
      channels: {
        organic: 0,
        paidCross: 0,
        facebook: 0,
        direct: 0,
      },
      daily: [],
      source: 'unavailable',
    };
  }

  const [kpi, channelRows] = await Promise.all([
    fetchVdpKpiFiltered(supabase, {
      clientId: ga4CustomerId,
      from: startDate,
      to: endDate,
      ga4PropertyId,
      invParams: {},
    }),
    fetchVdpChannelBreakdown(
      supabase,
      ga4CustomerId,
      startDate,
      endDate,
      ga4PropertyId
    ),
  ]);

  const channels = viewsByChannel(channelRows);
  const dailyMap = kpi?.daily || {};
  const daily = Object.keys(dailyMap)
    .sort()
    .map((date) => ({ date, views: Number(dailyMap[date]) || 0 }));

  return {
    total: Number(kpi?.total) || daily.reduce((s, d) => s + d.views, 0),
    channels: {
      organic: channels.organic,
      paidCross: channels.paidCross,
      facebook: channels.facebook,
      direct: channels.direct,
    },
    daily,
    source: 'vdp_overview',
  };
}

export function vdpTokensFromBundles(current, previous, formatters) {
  const { formatNumber, getPctChange } = formatters;
  const c = current.channels || {};
  const p = previous.channels || {};

  return {
    vdp_total_views: formatNumber(current.total),
    vdp_org_views: formatNumber(c.organic),
    vdp_paid_cross_views: formatNumber(c.paidCross),
    vdp_facebook_views: formatNumber(c.facebook),
    vdp_direct_views: formatNumber(c.direct),

    vdp_total_views_prev: formatNumber(previous.total),
    vdp_org_views_prev: formatNumber(p.organic),
    vdp_paid_cross_views_prev: formatNumber(p.paidCross),
    vdp_facebook_views_prev: formatNumber(p.facebook),
    vdp_direct_views_prev: formatNumber(p.direct),

    vdp_total_views_pct: getPctChange(current.total, previous.total),
    vdp_org_views_pct: getPctChange(c.organic, p.organic),
    vdp_paid_cross_views_pct: getPctChange(c.paidCross, p.paidCross),
    vdp_facebook_views_pct: getPctChange(c.facebook, p.facebook),
    vdp_direct_views_pct: getPctChange(c.direct, p.direct),
  };
}
