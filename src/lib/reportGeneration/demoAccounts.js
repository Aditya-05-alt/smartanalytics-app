import 'server-only';

import { createClient } from '@supabase/supabase-js';
import { normalizeVdpAccountId } from '@/lib/dealers/accountIds';

/** Known demo keys kept for check URLs / bookmarks. */
export const DEMO_REPORT_ACCOUNTS = Object.freeze([
  {
    key: 'sky-river',
    id: 'sky-river',
    label: 'Sky River RV',
    ga4CustomerId: '9842851162',
    templateKey: 'global-drive-template',
    templateReady: true,
  },
  {
    key: 'al-rv',
    id: 'al-rv',
    label: 'A&L RV Sales',
    ga4CustomerId: '2728830488',
    templateKey: 'global-drive-template',
    templateReady: true,
  },
]);

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function normalizeAccount(row) {
  const ga4CustomerId = normalizeVdpAccountId(
    row.ga4_customer_id || row.ga4CustomerId || ''
  );
  if (!ga4CustomerId) return null;
  const label = String(row.customer_name || row.label || ga4CustomerId).trim();
  const key = String(row.key || row.id || ga4CustomerId)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return {
    // Prefer GA4 customer id as stable API id (unique per dealer).
    id: ga4CustomerId,
    key: key || ga4CustomerId,
    label,
    ga4CustomerId,
    templateKey: 'global-drive-template',
    // Same single Drive/global template for every dealer.
    templateReady: true,
    propertyId: row.ga4_property_id
      ? String(row.ga4_property_id).replace(/^properties\//, '')
      : null,
  };
}

function toClientListItem(acct) {
  return {
    id: acct.id,
    key: acct.key,
    name: acct.label,
    ga4CustomerId: acct.ga4CustomerId,
    templateKey: acct.templateKey,
    hasConfig: Boolean(acct.templateReady),
  };
}

/** Sync list used by older call sites; prefer listReportAccounts(). */
export function listDemoAccounts() {
  return DEMO_REPORT_ACCOUNTS.map(toClientListItem);
}

/**
 * All active dealers with a GA4 customer id — one shared PPT template.
 */
export async function listReportAccounts() {
  const supabase = serviceClient();
  if (!supabase) {
    return listDemoAccounts();
  }

  const { data, error } = await supabase
    .from('smart_hoot_config')
    .select('id, customer_name, ga4_customer_id, ga4_property_id, is_active')
    .eq('is_active', true)
    .not('ga4_customer_id', 'is', null)
    .order('customer_name', { ascending: true })
    .limit(500);

  if (error || !data?.length) {
    return listDemoAccounts();
  }

  const seen = new Set();
  const list = [];
  for (const row of data) {
    const acct = normalizeAccount(row);
    if (!acct || seen.has(acct.ga4CustomerId)) continue;
    seen.add(acct.ga4CustomerId);
    list.push(toClientListItem(acct));
  }
  return list.length ? list : listDemoAccounts();
}

export function getDemoAccount(clientId) {
  const id = String(clientId || '').trim().toLowerCase();
  if (!id) return null;
  const accountId = normalizeVdpAccountId(clientId);
  return (
    DEMO_REPORT_ACCOUNTS.find(
      (acct) =>
        acct.id === id ||
        acct.key === id ||
        acct.ga4CustomerId === accountId
    ) || null
  );
}

/**
 * Resolve any dealer for generate/check (demo key or GA4 customer id).
 */
export async function getReportAccount(clientId) {
  const raw = String(clientId || '').trim();
  if (!raw) return null;

  const demo = getDemoAccount(raw);
  if (demo) {
    return {
      ...demo,
      templateReady: true,
      templateKey: 'global-drive-template',
    };
  }

  const accountId = normalizeVdpAccountId(raw);
  const supabase = serviceClient();
  if (!supabase || !accountId) return null;

  const lookupIds = [accountId];
  // A bare shared Google Ads id resolves to the campaign-owner VDP account.
  if (/^\d{6,}$/.test(accountId)) lookupIds.push(`${accountId}A`);

  for (const lookupId of lookupIds) {
    const { data, error } = await supabase
      .from('smart_hoot_config')
      .select('id, customer_name, ga4_customer_id, ga4_property_id, is_active')
      .eq('ga4_customer_id', lookupId)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();

    if (error) return null;
    if (data) return normalizeAccount(data);
  }

  return null;
}
