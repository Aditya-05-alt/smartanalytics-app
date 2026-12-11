import 'server-only';

import { createClient } from '@supabase/supabase-js';
import { getReportAccount } from '@/lib/reportGeneration/demoAccounts';
import {
  buildCheckPath,
  LIVE_PROBE_DEFS,
} from '@/lib/reportGeneration/checkPaths';

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Server check: smart_final_data day coverage for the demo account.
 */
export async function runReportDataCheck({ accountId, from, to }) {
  const account = await getReportAccount(accountId);
  if (!account) {
    return { ok: false, error: 'Unknown dealer account', status: 404 };
  }

  const start = String(from || '').slice(0, 10);
  const end = String(to || '').slice(0, 10);
  if (!start || !end) {
    return { ok: false, error: 'from and to are required', status: 400 };
  }

  const supabase = serviceClient();
  if (!supabase) {
    return { ok: false, error: 'SUPABASE_SERVICE_ROLE_KEY not configured', status: 503 };
  }

  const { data: finalPayload, error: finalErr } = await supabase.rpc(
    'get_report_gen_data_check',
    {
      p_client_id: account.ga4CustomerId,
      p_from: start,
      p_to: end,
    }
  );

  if (finalErr) {
    return {
      ok: false,
      error: finalErr.message || 'Final data check failed',
      status: 502,
      account,
      range: { from: start, to: end },
    };
  }

  const finalData =
    typeof finalPayload === 'string' ? JSON.parse(finalPayload) : finalPayload || {};

  const finalCheck = {
    key: 'smart_final_data',
    label: 'Smart Final Data (VDP / pages)',
    ok: Boolean(finalData.complete),
    detail: finalData.complete
      ? `${finalData.days_with_data}/${finalData.expected_days} days · ${Number(finalData.rows || 0).toLocaleString()} rows · ${Number(finalData.views || 0).toLocaleString()} views`
      : `${finalData.days_with_data || 0}/${finalData.expected_days || 0} days with data · missing ${(finalData.missing_days || []).length}`,
    metrics: {
      daysWithData: finalData.days_with_data || 0,
      expectedDays: finalData.expected_days || 0,
      rows: finalData.rows || 0,
      views: finalData.views || 0,
      sessions: finalData.sessions || 0,
      users: finalData.users || 0,
      vdpRows: finalData.vdp_rows || 0,
      vdpViews: finalData.vdp_views || 0,
      missingDays: finalData.missing_days || [],
      pageTypes: finalData.page_types || [],
      accountName: finalData.account_name || account.label,
    },
  };

  const checkPath = buildCheckPath({ accountId: account.id, from: start, to: end });

  return {
    ok: true,
    status: 200,
    allOk: finalCheck.ok,
    account: {
      id: account.id,
      name: account.label,
      ga4CustomerId: account.ga4CustomerId,
      templateReady: account.templateReady,
    },
    range: { from: start, to: end },
    checkPath,
    checks: [finalCheck],
    liveProbes: LIVE_PROBE_DEFS.map((p) => ({
      key: p.key,
      label: p.label,
      path: p.path(account.ga4CustomerId, start, end),
    })),
  };
}
