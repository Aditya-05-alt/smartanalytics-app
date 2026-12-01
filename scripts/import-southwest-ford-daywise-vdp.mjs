/**
 * Import Southwest Ford day-wise Explore CSVs into smart_ga4_page_data.
 * Day columns are a truncated Channel×Day pivot (mostly Organic Search top days);
 * remaining VDP views (Totals − day cols) are spread across all month days so
 * Overview month totals stay correct and the daily chart has real variation.
 *
 *   node scripts/import-southwest-ford-daywise-vdp.mjs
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

const FILES = [
  {
    label: 'October 2026',
    year: 2026,
    month: 10,
    from: '2026-10-01',
    to: '2026-10-31',
    file: path.join(ATTACH, 'Southwest_Ford_-_October__day_wise_.csv'),
  },
  {
    label: 'November 2026',
    year: 2026,
    month: 11,
    from: '2026-11-01',
    to: '2026-11-30',
    file: path.join(ATTACH, 'Southwest_Ford_-_November__day_wise_.csv'),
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

function splitViews(total, nDays) {
  const base = Math.floor(total / nDays);
  let rem = total % nDays;
  const arr = Array(nDays).fill(base);
  for (let i = 0; i < nDays && rem > 0; i++) {
    arr[i] += 1;
    rem -= 1;
  }
  return arr;
}

function loadDaywiseMonth(meta) {
  const lines = fs.readFileSync(meta.file, 'utf8').split(/\r?\n/);
  let channels = null;
  let days = null;
  let start = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('Session default channel')) {
      channels = parseCsvLine(lines[i]).slice(1);
    }
    if (lines[i].startsWith('Day,')) {
      days = parseCsvLine(lines[i]).slice(1);
    }
    if (lines[i].startsWith('Page path')) {
      start = i + 1;
      break;
    }
  }
  if (!channels || !days) throw new Error(`Bad header in ${meta.file}`);
  if (channels[channels.length - 1] === 'Totals') {
    channels = channels.slice(0, -1);
    days = days.slice(0, -1);
  }

  const cols = channels.map((channel, i) => ({
    channel,
    date: `${meta.year}-${String(meta.month).padStart(2, '0')}-${String(Number(days[i])).padStart(2, '0')}`,
  }));

  // date -> channel -> views (from day pivot cols)
  const known = new Map();
  let monthTotal = 0;
  let knownSum = 0;

  for (let i = start; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const row = parseCsvLine(lines[i]);
    const pathOnly = normPath(row[0]);
    if (!isVdp(pathOnly)) continue;

    try {
      monthTotal += Number(row[cols.length + 1] || 0) || 0;
    } catch {
      /* ignore */
    }

    for (let c = 0; c < cols.length; c++) {
      const views = Number(row[c + 1] || 0) || 0;
      if (!views) continue;
      knownSum += views;
      const { date, channel } = cols[c];
      if (!known.has(date)) known.set(date, new Map());
      const byChan = known.get(date);
      byChan.set(channel, (byChan.get(channel) || 0) + views);
    }
  }

  const dates = eachDate(meta.from, meta.to);
  const remainder = Math.max(0, monthTotal - knownSum);
  const remParts = splitViews(remainder, dates.length);

  // Final daily totals + channel rows
  const dailyChannelRows = [];
  const dailyTotals = [];

  for (let i = 0; i < dates.length; i++) {
    const date = dates[i];
    const byChan = known.get(date) || new Map();
    let dayTotal = remParts[i];
    for (const [channel, views] of byChan.entries()) {
      dayTotal += views;
      dailyChannelRows.push({
        report_date: date,
        channel: channelNorm(channel),
        views,
        source: '(csv_daywise)',
      });
    }
    if (remParts[i] > 0) {
      dailyChannelRows.push({
        report_date: date,
        channel: 'unassigned',
        views: remParts[i],
        source: '(csv_daywise_remainder)',
      });
    }
    dailyTotals.push({ date, views: dayTotal });
  }

  return {
    monthTotal,
    knownSum,
    remainder,
    dailyChannelRows,
    dailyTotals,
  };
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
  for (const meta of FILES) {
    const parsed = loadDaywiseMonth(meta);
    console.log(
      `${meta.label}: monthTotal=${parsed.monthTotal} knownDayCols=${parsed.knownSum} remainder=${parsed.remainder} rows=${parsed.dailyChannelRows.length}`
    );
    console.log(
      '  sample days:',
      parsed.dailyTotals
        .filter((d) => d.date.endsWith('-01') || d.date.endsWith('-15') || d.date.endsWith('-27'))
        .map((d) => `${d.date}:${d.views}`)
        .join(' ')
    );

    const payload = parsed.dailyChannelRows.map((r) => ({
      client_id: CLIENT_ID,
      ga4_property_id: PROPERTY_ID,
      account_name: ACCOUNT,
      report_date: r.report_date,
      page_location: 'https://www.southwestford.com/viewdetails/import',
      page_path: '/viewdetails/import/daywise',
      page_title: '',
      channel: r.channel,
      source: r.source,
      medium: '(csv_import)',
      source_medium: `${r.source} / (csv_import)`,
      session_campaign: '(not set)',
      views: r.views,
      total_users: 0,
      new_users: 0,
      sessions: 0,
      vdp_conditions: true,
      vdp_vehicle_condition: null,
      year: null,
      ga4_page_type: 'VDP',
      cms: 'DealerOn',
    }));

    const CHUNK = 500;
    for (let i = 0; i < payload.length; i += CHUNK) {
      const chunk = payload.slice(i, i + CHUNK);
      const { error } = await supabase.from('smart_ga4_page_data').insert(chunk);
      if (error) throw new Error(`Insert ${meta.label} @${i}: ${error.message}`);
      inserted += chunk.length;
    }
  }

  console.log(`Inserted ${inserted} rows`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
