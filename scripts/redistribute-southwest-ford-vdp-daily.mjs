/**
 * Spread Southwest Ford CSV-imported VDP month totals across each calendar day
 * so Overview "VDP VIEWS BY DATE" is day-by-day (GA4 API still 403).
 *
 *   node scripts/redistribute-southwest-ford-vdp-daily.mjs
 */
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

const CLIENT_ID = '3625691103';
const PROPERTY_ID = '326825140';
const ACCOUNT = 'Southwest Ford';

const ATTACH = path.join(
  process.env.USERPROFILE || '',
  '.cursor',
  'projects',
  'c-htmls-Smart-analytics-Main-smartanalytics-app',
  'attachments',
  '1c769a95-defa-4d17-9b7f-2159189960fe'
);

const MONTHS = [
  {
    label: 'October 2026',
    from: '2026-10-01',
    to: '2026-10-31',
    file: path.join(ATTACH, 'Southwest_Ford_-_October_2026.csv'),
  },
  {
    label: 'November 2026',
    from: '2026-11-01',
    to: '2026-11-30',
    file: path.join(ATTACH, 'Southwest_Ford_-_November_2026.csv'),
  },
];

const VD = /^\/viewdetails\/(new|used|cpo)\//i;
const SLUG = /^\/(new|used|certified|cpo)-[A-Za-z0-9+]+\-\d{4}-.+/i;

function loadEnvLocal() {
  const raw = fs.readFileSync('.env.local', 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 0) continue;
    let v = t.slice(i + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    const k = t.slice(0, i);
    if (!process.env[k]) process.env[k] = v;
  }
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function channelNorm(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/ /g, '_')
    .replace(/\//g, '_');
}

function normPath(page) {
  let p = String(page || '').trim();
  if (p.length >= 2 && p[0] === '"' && p[p.length - 1] === '"') p = p.slice(1, -1);
  if (p.startsWith('//')) p = p.slice(1);
  return p.split('?', 1)[0];
}

function isVdp(pathOnly) {
  return VD.test(pathOnly) || SLUG.test(pathOnly);
}

function vehicleCondition(pathOnly) {
  const m =
    pathOnly.match(/^\/viewdetails\/(new|used|cpo)\//i) ||
    pathOnly.match(/^\/(new|used|certified|cpo)-/i);
  if (!m) return null;
  const c = m[1].toLowerCase();
  if (c === 'cpo' || c === 'certified') return 'cpo';
  return c;
}

function vehicleYear(pathOnly) {
  const m =
    pathOnly.match(/\/viewdetails\/(?:new|used|cpo)\/[^/]+\/(\d{4})-/i) ||
    pathOnly.match(/^\/(?:new|used|certified|cpo)-[A-Za-z0-9+]+\-(\d{4})-/i);
  return m ? Number(m[1]) : null;
}

function eachDate(fromStr, toStr) {
  const out = [];
  const cur = new Date(`${fromStr}T00:00:00Z`);
  const end = new Date(`${toStr}T00:00:00Z`);
  while (cur <= end) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

/** Split integer views across N days; sum preserved. */
function splitViews(total, nDays) {
  const base = Math.floor(total / nDays);
  let rem = total % nDays;
  const arr = Array(nDays).fill(base);
  // Put remainder on earliest days so early-month isn't empty for tiny totals
  for (let i = 0; i < nDays && rem > 0; i++) {
    arr[i] += 1;
    rem -= 1;
  }
  return arr;
}

function loadMonthChannelTotals(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  let channels = null;
  let start = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('Session default channel group')) {
      const parts = parseCsvLine(lines[i]);
      channels = parts.slice(1);
      if (channels[channels.length - 1] === 'Totals') channels = channels.slice(0, -1);
    }
    if (lines[i].startsWith('Page path')) {
      start = i + 1;
      break;
    }
  }

  // Aggregate by channel + keep a representative path sample per channel for page_path
  const byChan = new Map(); // channelLabel -> { views, samplePath, cond, year }
  for (let i = start; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = parseCsvLine(lines[i]);
    const pathOnly = normPath(cols[0]);
    if (!isVdp(pathOnly)) continue;
    const cond = vehicleCondition(pathOnly);
    const year = vehicleYear(pathOnly);
    for (let c = 0; c < channels.length; c++) {
      const views = Number(cols[c + 1] || 0) || 0;
      if (!views) continue;
      const key = channels[c];
      const prev = byChan.get(key) || {
        views: 0,
        samplePath: pathOnly.slice(0, 500),
        cond,
        year,
      };
      prev.views += views;
      if (!prev.samplePath) prev.samplePath = pathOnly.slice(0, 500);
      byChan.set(key, prev);
    }
  }
  return { channels, byChan };
}

async function main() {
  loadEnvLocal();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error('Missing Supabase URL/service key');

  const supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  console.log('Deleting existing Oct–Nov smart_ga4_page_data…');
  const { error: delErr } = await supabase
    .from('smart_ga4_page_data')
    .delete()
    .eq('client_id', CLIENT_ID)
    .gte('report_date', '2026-10-01')
    .lte('report_date', '2026-11-30');
  if (delErr) throw new Error(`Delete failed: ${delErr.message}`);

  let inserted = 0;
  const expectedByDate = [];

  for (const month of MONTHS) {
    const dates = eachDate(month.from, month.to);
    const { byChan } = loadMonthChannelTotals(month.file);
    console.log(
      `${month.label}: ${dates.length} days · ${byChan.size} channels · total=${[...byChan.values()].reduce((a, b) => a + b.views, 0)}`
    );

    const dailyPayload = [];
    for (const [channelLabel, info] of byChan.entries()) {
      const dayViews = splitViews(info.views, dates.length);
      for (let i = 0; i < dates.length; i++) {
        if (!dayViews[i]) continue;
        dailyPayload.push({
          client_id: CLIENT_ID,
          ga4_property_id: PROPERTY_ID,
          account_name: ACCOUNT,
          report_date: dates[i],
          page_location: `https://www.southwestford.com${info.samplePath}`,
          page_path: info.samplePath,
          page_title: '',
          channel: channelNorm(channelLabel),
          source: '(csv_import)',
          medium: '(csv_import)',
          source_medium: '(csv_import) / (csv_import)',
          session_campaign: '(not set)',
          views: dayViews[i],
          total_users: 0,
          new_users: 0,
          sessions: 0,
          vdp_conditions: true,
          vdp_vehicle_condition: info.cond,
          year: info.year,
          ga4_page_type: 'VDP',
          cms: 'DealerOn',
        });
      }
    }

    // Expected daily totals for log
    const dayTot = dates.map(() => 0);
    for (const [, info] of byChan.entries()) {
      const parts = splitViews(info.views, dates.length);
      for (let i = 0; i < dates.length; i++) dayTot[i] += parts[i];
    }
    for (let i = 0; i < dates.length; i++) {
      expectedByDate.push({ date: dates[i], views: dayTot[i] });
    }

    const CHUNK = 500;
    for (let i = 0; i < dailyPayload.length; i += CHUNK) {
      const chunk = dailyPayload.slice(i, i + CHUNK);
      const { error } = await supabase.from('smart_ga4_page_data').insert(chunk);
      if (error) throw new Error(`Insert ${month.label} @${i}: ${error.message}`);
      inserted += chunk.length;
    }
    console.log(`  inserted ${dailyPayload.length} daily channel rows`);
  }

  console.log(`Total inserted: ${inserted}`);
  console.log('Sample expected daily views:');
  for (const row of expectedByDate.filter((r) => r.date.endsWith('-01') || r.date.endsWith('-15') || r.date.endsWith('-30') || r.date.endsWith('-31'))) {
    console.log(`  ${row.date}: ${row.views}`);
  }
  console.log(
    `Oct sum=${expectedByDate.filter((r) => r.date.startsWith('2026-10')).reduce((a, b) => a + b.views, 0)}`
  );
  console.log(
    `Nov sum=${expectedByDate.filter((r) => r.date.startsWith('2026-11')).reduce((a, b) => a + b.views, 0)}`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
