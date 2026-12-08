/**
 * Sync The RV Store of Utah GA4 pages + apply VDP filtration for Overview.
 * Usage: node --env-file=.env.local scripts/sync-rv-store-nov.mjs
 */
import { createClient } from '@supabase/supabase-js';
import { JWT } from 'google-auth-library';
import { buildVdpMatchers, classifyPage } from '../src/lib/ga4/classifyPage.js';
import { loadGcpServiceAccountCredentials } from '../src/lib/pipeline/gcpCredentials.js';
import { coerceDateRange } from '../src/lib/pipeline/dates.js';

const CLIENT_ID = '5978801601';
const PAGE_SIZE = 1500;
const CHUNK_SIZE = 500;
const GLOBAL_BUDGET_MS = 120_000;

function channelNorm(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/ /g, '_')
    .replace(/\//g, '_');
}

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(0 + 2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function* rangeChunks(from, to, size) {
  let cur = from;
  while (cur <= to) {
    let end = addDays(cur, size - 1);
    if (end > to) end = to;
    yield [cur, end];
    cur = addDays(end, 1);
  }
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

async function syncRange(supabase, { propertyId, accountName, from, to, vdpMatchers }) {
  const startTime = Date.now();
  const { dates } = coerceDateRange(from, to);
  const TOKEN = await getGa4Token();
  let dealerRows = 0;
  let dealerDays = 0;
  let dealerError = null;

  for (const dateStr of dates) {
    if (Date.now() - startTime > GLOBAL_BUDGET_MS) {
      console.log('⏱️ budget — stop chunk');
      break;
    }
    try {
      await supabase
        .from('smart_ga4_page_data')
        .delete()
        .eq('client_id', CLIENT_ID)
        .eq('report_date', dateStr);

      let offset = 0;
      let hasMore = true;
      let dayRows = 0;

      while (hasMore) {
        const res = await fetch(
          `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${TOKEN}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              dateRanges: [{ startDate: dateStr, endDate: dateStr }],
              dimensions: [
                { name: 'pageLocation' },
                { name: 'pageTitle' },
                { name: 'sessionDefaultChannelGroup' },
                { name: 'sessionSource' },
                { name: 'sessionMedium' },
                { name: 'sessionCampaignName' },
              ],
              metrics: [
                { name: 'screenPageViews' },
                { name: 'totalUsers' },
                { name: 'newUsers' },
                { name: 'sessions' },
              ],
              limit: PAGE_SIZE,
              offset,
            }),
          }
        );
        if (!res.ok) {
          const txt = await res.text();
          throw new Error(`GA4 API ${res.status}: ${txt.slice(0, 240)}`);
        }
        const r2 = await res.json();
        const rows = r2.rows || [];
        if (!rows.length) {
          hasMore = false;
          break;
        }

        const pageData = rows.map((row) => {
          const dv = row.dimensionValues;
          const mv = row.metricValues;
          const loc = dv?.[0]?.value || '';
          let path = loc;
          try {
            path = new URL(loc).pathname;
          } catch {
            /* keep */
          }
          const src = dv?.[3]?.value || '(direct)';
          const med = dv?.[4]?.value || '(none)';
          const pageType = classifyPage(loc, path, vdpMatchers);
          return {
            client_id: CLIENT_ID,
            ga4_property_id: propertyId,
            account_name: accountName,
            report_date: dateStr,
            page_location: loc,
            page_path: path,
            page_title: dv?.[1]?.value || '',
            channel: channelNorm(dv?.[2]?.value),
            source: src,
            medium: med,
            source_medium: `${src} / ${med}`,
            session_campaign: dv?.[5]?.value || '(not set)',
            views: parseInt(mv?.[0]?.value || '0', 10) || 0,
            total_users: parseInt(mv?.[1]?.value || '0', 10) || 0,
            new_users: parseInt(mv?.[2]?.value || '0', 10) || 0,
            sessions: parseInt(mv?.[3]?.value || '0', 10) || 0,
            ga4_page_type: pageType,
            vdp_conditions: String(pageType).toLowerCase().startsWith('vdp'),
            cms: 'Interact RV',
          };
        });

        for (let j = 0; j < pageData.length; j += CHUNK_SIZE) {
          const chunk = pageData.slice(j, j + CHUNK_SIZE);
          const { error } = await supabase.from('smart_ga4_page_data').insert(chunk);
          if (error) throw new Error(`Insert ${dateStr}: ${error.message}`);
          dealerRows += chunk.length;
          dayRows += chunk.length;
        }

        if (rows.length < PAGE_SIZE) hasMore = false;
        else offset += PAGE_SIZE;
      }

      dealerDays += 1;
      console.log(`✅ ${dateStr}: ${dayRows} rows`);
    } catch (e) {
      dealerError = e.message;
      console.log(`❌ ${dateStr}: ${dealerError}`);
      await supabase
        .from('smart_ga4_page_data')
        .delete()
        .eq('client_id', CLIENT_ID)
        .eq('report_date', dateStr);
      if (/permission|403|forbidden/i.test(dealerError)) break;
    }
  }

  return { dealerRows, dealerDays, dealerError, datesAttempted: dates.length };
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');

  const supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: cfg, error: cfgErr } = await supabase
    .from('smart_ga4_config')
    .select('client_id, ga4_property_id, account_name, is_active')
    .eq('client_id', CLIENT_ID)
    .maybeSingle();
  if (cfgErr) throw cfgErr;
  if (!cfg?.is_active) throw new Error('smart_ga4_config inactive or missing');
  const propertyId = String(cfg.ga4_property_id || '').replace('properties/', '');
  const accountName = cfg.account_name || CLIENT_ID;

  const { data: logic } = await supabase
    .from('smart_vdp_logic')
    .select('vdp_logic')
    .eq('dealer_id', CLIENT_ID)
    .limit(1)
    .maybeSingle();

  const vdpMatchers = buildVdpMatchers(logic?.vdp_logic || '^/product/(new|used)-(\\d{4})');
  console.log('VDP matcher from smart_vdp_logic:', logic?.vdp_logic);

  // Last Month on Overview = Nov 2026 (matches uploaded CSV window)
  const syncFrom = process.env.SYNC_FROM || '2026-11-01';
  const syncTo = process.env.SYNC_TO || '2026-11-30';
  const chunkDays = Number(process.env.SYNC_CHUNK_DAYS || 4);

  console.log(`Sync ${CLIENT_ID} ${syncFrom} → ${syncTo}`);

  for (const [from, to] of rangeChunks(syncFrom, syncTo, chunkDays)) {
    console.log(`\n=== PAGE SYNC ${from} → ${to} ===`);
    const r = await syncRange(supabase, {
      propertyId,
      accountName,
      from,
      to,
      vdpMatchers,
    });
    console.log(r);
    if (r.dealerError && /permission|403|forbidden/i.test(r.dealerError)) {
      process.exit(1);
    }
  }

  console.log(`\n=== apply_vdp_filtration_range ${syncFrom} → ${syncTo} ===`);
  const { data: filt, error: filtErr } = await supabase.rpc('apply_vdp_filtration_range', {
    p_client_id: CLIENT_ID,
    p_from: syncFrom,
    p_to: syncTo,
  });
  if (filtErr) throw filtErr;
  console.log(filt);

  console.log('\n=== reclassify historical May–Aug ===');
  const { data: hist, error: histErr } = await supabase.rpc('apply_vdp_filtration_range', {
    p_client_id: CLIENT_ID,
    p_from: '2026-05-07',
    p_to: '2026-08-26',
  });
  if (histErr) throw histErr;
  console.log(hist);

  const { data: novCheck, error: ovErr } = await supabase.rpc('get_ga4_overview', {
    p_client_id: CLIENT_ID,
    p_from: '2026-11-01',
    p_to: '2026-11-30',
  });
  if (ovErr) throw ovErr;
  const byType = {};
  for (const r of novCheck || []) {
    const t = r.ga4_page_type || '(null)';
    byType[t] = (byType[t] || 0) + Number(r.views || 0);
  }
  console.log('\nNov overview views by type:', byType);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
