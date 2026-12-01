/**
 * Southwest Ford VDP sync:
 * - Daily graph totals from day-wise Explore CSVs
 * - Channel mix from previous month Explore CSVs (page × channel)
 *
 * Each day is split across channels by the month channel share so:
 *   sum(channels) per day = day-wise daily total
 *   sum(days) per channel ≈ month channel total from old CSV
 *
 *   node scripts/import-southwest-ford-vdp-synced.mjs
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
    year: 2026,
    month: 10,
    from: '2026-10-01',
    to: '2026-10-31',
    daywise: path.join(ATTACH, 'Southwest_Ford_-_October__day_wise_.csv'),
    channel: path.join(ATTACH, 'Southwest_Ford_-_October_2026.csv'),
  },
  {
    label: 'November 2026',
    year: 2026,
    month: 11,
    from: '2026-11-01',
    to: '2026-11-30',
    daywise: path.join(ATTACH, 'Southwest_Ford_-_November__day_wise_.csv'),
    channel: path.join(ATTACH, 'Southwest_Ford_-_November_2026.csv'),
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

function splitViews(total, n) {
  const base = Math.floor(total / n);
  let rem = total % n;
  const arr = Array(n).fill(base);
  for (let i = 0; i < n && rem > 0; i++) {
    arr[i] += 1;
    rem -= 1;
  }
  return arr;
}

/** Largest remainder method: allocate `total` across weights. */
function allocateByWeights(total, weights) {
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (total <= 0 || sumW <= 0 || !weights.length) {
    return weights.map(() => 0);
  }
  const raw = weights.map((w) => (total * w) / sumW);
  const floors = raw.map((x) => Math.floor(x));
  let left = total - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac);
  const out = floors.slice();
  for (let k = 0; k < order.length && left > 0; k++) {
    out[order[k].i] += 1;
    left -= 1;
  }
  return out;
}

/** Channel totals from previous month CSV (page path × channel). */
function loadChannelMonthTotals(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  let channels = null;
  let start = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('Session default channel')) {
      channels = parseCsvLine(lines[i]).slice(1);
      if (channels[channels.length - 1] === 'Totals') channels = channels.slice(0, -1);
    }
    if (lines[i].startsWith('Page path')) {
      start = i + 1;
      break;
    }
  }
  const byChan = Object.fromEntries(channels.map((c) => [c, 0]));
  for (let i = start; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const row = parseCsvLine(lines[i]);
    if (!isVdp(normPath(row[0]))) continue;
    for (let c = 0; c < channels.length; c++) {
      byChan[channels[c]] += Number(row[c + 1] || 0) || 0;
    }
  }
  return byChan;
}

/**
 * Daily VDP totals from day-wise CSV (known day cols + remainder spread),
 * same logic as before so the graph shape stays.
 */
function loadDailyTotals(meta) {
  const lines = fs.readFileSync(meta.daywise, 'utf8').split(/\r?\n/);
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
  if (channels[channels.length - 1] === 'Totals') {
    channels = channels.slice(0, -1);
    days = days.slice(0, -1);
  }
  const cols = channels.map((channel, i) => ({
    channel,
    date: `${meta.year}-${String(meta.month).padStart(2, '0')}-${String(Number(days[i])).padStart(2, '0')}`,
  }));

  const knownByDate = Object.create(null);
  let monthTotal = 0;
  let knownSum = 0;
  for (let i = start; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const row = parseCsvLine(lines[i]);
    if (!isVdp(normPath(row[0]))) continue;
    monthTotal += Number(row[cols.length + 1] || 0) || 0;
    for (let c = 0; c < cols.length; c++) {
      const v = Number(row[c + 1] || 0) || 0;
      if (!v) continue;
      knownSum += v;
      knownByDate[cols[c].date] = (knownByDate[cols[c].date] || 0) + v;
    }
  }

  const dates = eachDate(meta.from, meta.to);
  const remParts = splitViews(Math.max(0, monthTotal - knownSum), dates.length);
  const daily = dates.map((date, i) => (knownByDate[date] || 0) + remParts[i]);
  return { dates, daily, monthTotal, knownSum };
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

  for (const meta of MONTHS) {
    const channelTotals = loadChannelMonthTotals(meta.channel);
    const channelLabels = Object.keys(channelTotals).filter((c) => channelTotals[c] > 0);
    const channelWeights = channelLabels.map((c) => channelTotals[c]);
    const channelMonthSum = channelWeights.reduce((a, b) => a + b, 0);

    const { dates, daily, monthTotal, knownSum } = loadDailyTotals(meta);

    console.log(`\n${meta.label}`);
    console.log(`  day-wise monthTotal=${monthTotal} knownCols=${knownSum}`);
    console.log(`  channel CSV total=${channelMonthSum} channels=${channelLabels.length}`);
    const channelLabelsDesc = [...channelLabels].sort(
      (a, b) => channelTotals[b] - channelTotals[a]
    );
    for (const c of channelLabelsDesc) {
      console.log(`    ${c}: ${channelTotals[c]}`);
    }

    // Allocate each day across channels by month channel shares
    const accByChan = Object.fromEntries(channelLabels.map((c) => [c, 0]));
    const rows = [];
    for (let i = 0; i < dates.length; i++) {
      const parts = allocateByWeights(daily[i], channelWeights);
      for (let j = 0; j < channelLabels.length; j++) {
        const views = parts[j];
        if (!views) continue;
        accByChan[channelLabels[j]] += views;
        rows.push({
          report_date: dates[i],
          channel: channelNorm(channelLabels[j]),
          channel_label: channelLabels[j],
          views,
        });
      }
    }

    console.log('  allocated channel sums (should ≈ CSV):');
    for (const c of channelLabelsDesc) {
      console.log(`    ${c}: csv=${channelTotals[c]} alloc=${accByChan[c]}`);
    }
    console.log(
      `  daily sample: ${dates[0]}=${daily[0]}, ${dates[14]}=${daily[14]}, ${dates[dates.length - 1]}=${daily[daily.length - 1]}`
    );

    const payload = rows.map((r) => ({
      client_id: CLIENT_ID,
      ga4_property_id: PROPERTY_ID,
      account_name: ACCOUNT,
      report_date: r.report_date,
      page_location: 'https://www.southwestford.com/viewdetails/import',
      page_path: '/viewdetails/import/synced',
      page_title: '',
      channel: r.channel,
      source: '(csv_synced)',
      medium: '(csv_import)',
      source_medium: '(csv_synced) / (csv_import)',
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

  console.log(`\nInserted ${inserted} synced VDP rows`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
