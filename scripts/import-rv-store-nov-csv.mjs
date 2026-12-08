/**
 * Import THE RV STORE Nov GA4 Explore CSV into smart_ga4_page_data,
 * then apply_vdp_filtration_range so Overview VDP/SRP/Home populate.
 *
 * Usage: node --env-file=.env.local scripts/import-rv-store-nov-csv.mjs
 */
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const CLIENT_ID = '5978801601';
const PROPERTY_ID = '503566392';
const ACCOUNT = 'The RV Store of Utah';
const YEAR = 2026;
const MONTH = 11;
const CHUNK = 400;

const CSV =
  process.env.CSV_PATH ||
  'c:/Users/adity/.cursor/projects/c-htmls-Smart-analytics-Main-smartanalytics-app/attachments/1c769a95-defa-4d17-9b7f-2159189960fe/download__4__1.csv';

/** Channel columns after Day + Page path (order matches CSV header). */
const CHANNELS = [
  'cross_network',
  'direct',
  'paid_search',
  'organic_search',
  'organic_social',
  'referral',
  'unassigned',
  'email',
  'ai_assistant',
  'organic_shopping',
];

const VDP = /^\/product\/(new|used)-(\d{4})/i;
const SRP =
  /^\/(product|new-rvs|used-rvs|rv-search|rv-specials|locations|logan-inventory|helper-inventory|sold-rvs|product-[^/]+)/i;
const HOME = /^\/$/;

function classify(path) {
  if (HOME.test(path)) return { ga4_page_type: 'Home page', vdp_conditions: false };
  if (VDP.test(path)) return { ga4_page_type: 'VDP', vdp_conditions: true };
  if (SRP.test(path)) return { ga4_page_type: 'SRP', vdp_conditions: false };
  return { ga4_page_type: 'Other Page', vdp_conditions: false };
}

function parseCsvLine(line) {
  // Day,path-with-possible-commas-in-query,10 channel ints,total
  const m = line.match(
    /^(\d{2}),(.+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)$/
  );
  if (!m) return null;
  const day = Number(m[1]);
  const rawPath = m[2].replace(/^"+|"+$/g, '');
  const channelViews = CHANNELS.map((_, i) => Number(m[3 + i]) || 0);
  const total = Number(m[13]) || 0;
  return { day, rawPath, channelViews, total };
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Missing Supabase env');

  const supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const text = fs.readFileSync(CSV, 'utf8');
  const lines = text.split(/\r?\n/);
  const rows = [];

  for (const line of lines) {
    if (!/^\d{2},/.test(line)) continue;
    const parsed = parseCsvLine(line);
    if (!parsed) continue;
    const { day, rawPath, channelViews, total } = parsed;
    if (!total) continue;

    const report_date = `${YEAR}-${String(MONTH).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const qIdx = rawPath.indexOf('?');
    const page_path = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath;
    const page_path_q_s = qIdx >= 0 ? rawPath : null;
    const { ga4_page_type, vdp_conditions } = classify(page_path);

    // Prefer channel-split rows when channel views sum; else one totals row as unassigned.
    const channelSum = channelViews.reduce((a, b) => a + b, 0);
    if (channelSum > 0) {
      CHANNELS.forEach((channel, i) => {
        const views = channelViews[i];
        if (!views) return;
        rows.push({
          client_id: CLIENT_ID,
          ga4_property_id: PROPERTY_ID,
          account_name: ACCOUNT,
          report_date,
          page_location: `https://www.thervstore.com${rawPath}`,
          page_path,
          page_path_q_s,
          page_title: '',
          channel,
          source: '(csv)',
          medium: '(csv)',
          source_medium: '(csv) / (csv)',
          session_campaign: '(not set)',
          views,
          total_users: 0,
          new_users: 0,
          sessions: 0,
          ga4_page_type,
          vdp_conditions,
          cms: 'Interact RV',
        });
      });
    } else {
      rows.push({
        client_id: CLIENT_ID,
        ga4_property_id: PROPERTY_ID,
        account_name: ACCOUNT,
        report_date,
        page_location: `https://www.thervstore.com${rawPath}`,
        page_path,
        page_path_q_s,
        page_title: '',
        channel: 'unassigned',
        source: '(csv)',
        medium: '(csv)',
        source_medium: '(csv) / (csv)',
        session_campaign: '(not set)',
        views: total,
        total_users: 0,
        new_users: 0,
        sessions: 0,
        ga4_page_type,
        vdp_conditions,
        cms: 'Interact RV',
      });
    }
  }

  console.log(`Parsed CSV → ${rows.length} grain rows`);

  // Clear Nov window first
  const { error: delErr } = await supabase
    .from('smart_ga4_page_data')
    .delete()
    .eq('client_id', CLIENT_ID)
    .gte('report_date', '2026-11-01')
    .lte('report_date', '2026-11-30');
  if (delErr) throw delErr;
  console.log('Cleared existing Nov rows');

  let inserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const { error } = await supabase.from('smart_ga4_page_data').insert(chunk);
    if (error) throw new Error(`Insert @${i}: ${error.message}`);
    inserted += chunk.length;
    if (i % (CHUNK * 5) === 0) console.log(`… inserted ${inserted}/${rows.length}`);
  }
  console.log(`Inserted ${inserted} rows`);

  const { data: filt, error: filtErr } = await supabase.rpc('apply_vdp_filtration_range', {
    p_client_id: CLIENT_ID,
    p_from: '2026-11-01',
    p_to: '2026-11-30',
  });
  if (filtErr) throw filtErr;
  console.log('Filtration:', filt);

  // Reclassify historical warehouse with new SRP/home logic
  const { data: hist, error: histErr } = await supabase.rpc('apply_vdp_filtration_range', {
    p_client_id: CLIENT_ID,
    p_from: '2026-05-07',
    p_to: '2026-08-26',
  });
  if (histErr) console.warn('Historical filtration warning:', histErr.message);
  else console.log('Historical filtration:', hist);

  const { data: ov, error: ovErr } = await supabase.rpc('get_ga4_overview', {
    p_client_id: CLIENT_ID,
    p_from: '2026-11-01',
    p_to: '2026-11-30',
  });
  if (ovErr) throw ovErr;
  const byType = {};
  let days = new Set();
  for (const r of ov || []) {
    const t = r.ga4_page_type || '(null)';
    byType[t] = (byType[t] || 0) + Number(r.views || 0);
    days.add(r.report_date);
  }
  console.log('Nov overview days:', days.size);
  console.log('Nov overview views by type:', byType);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
