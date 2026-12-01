/**
 * Import Southwest Ford Oct/Nov Explore CSV VDP views into smart_ga4_page_data
 * (GA4 Data API returns 403 for property 326825140).
 *
 * Also writes Excel summary to Downloads.
 *
 *   node scripts/import-southwest-ford-csv-vdp.mjs
 */
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');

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
    month: '2026-10',
    reportDate: '2026-10-01',
    label: 'October 2026',
    file: path.join(ATTACH, 'Southwest_Ford_-_October_2026.csv'),
  },
  {
    month: '2026-11',
    reportDate: '2026-11-01',
    label: 'November 2026',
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

function loadExplore(filePath) {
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
  const rows = [];
  for (let i = start; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = parseCsvLine(lines[i]);
    const page = cols[0];
    const vals = channels.map((_, idx) => {
      const n = Number(cols[idx + 1] || 0);
      return Number.isFinite(n) ? n : 0;
    });
    rows.push({ page, vals });
  }
  return { channels, rows };
}

function summarizeMonth(filePath) {
  const { channels, rows } = loadExplore(filePath);
  const byChan = Object.fromEntries(channels.map((c) => [c, 0]));
  let matchedPaths = 0;
  const insertRows = [];

  for (const { page, vals } of rows) {
    const pathOnly = normPath(page);
    if (!isVdp(pathOnly)) continue;
    matchedPaths += 1;
    const cond = vehicleCondition(pathOnly);
    const year = vehicleYear(pathOnly);
    for (let i = 0; i < channels.length; i++) {
      const views = vals[i] || 0;
      if (!views) continue;
      byChan[channels[i]] += views;
      insertRows.push({
        page_path: pathOnly.slice(0, 500),
        channel: channelNorm(channels[i]),
        channel_label: channels[i],
        views,
        vdp_vehicle_condition: cond,
        year,
      });
    }
  }

  return {
    channels,
    byChan,
    matchedPaths,
    total: Object.values(byChan).reduce((a, b) => a + b, 0),
    insertRows,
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

  const monthSummaries = [];

  for (const meta of FILES) {
    console.log(`Parsing ${meta.label}…`);
    const summary = summarizeMonth(meta.file);
    monthSummaries.push({ ...meta, summary });
    console.log(
      `  VDP paths=${summary.matchedPaths} views=${summary.total} insertCells=${summary.insertRows.length}`
    );
  }

  // Replace any prior Oct/Nov page rows for this dealer
  console.log('Deleting existing Oct–Nov smart_ga4_page_data…');
  const { error: delErr } = await supabase
    .from('smart_ga4_page_data')
    .delete()
    .eq('client_id', CLIENT_ID)
    .gte('report_date', '2026-10-01')
    .lte('report_date', '2026-11-30');
  if (delErr) throw new Error(`Delete failed: ${delErr.message}`);

  let inserted = 0;
  for (const { reportDate, label, summary } of monthSummaries) {
    console.log(`Inserting ${label}…`);
    const payload = summary.insertRows.map((r) => ({
      client_id: CLIENT_ID,
      ga4_property_id: PROPERTY_ID,
      account_name: ACCOUNT,
      report_date: reportDate,
      page_location: `https://www.southwestford.com${r.page_path}`,
      page_path: r.page_path,
      page_title: '',
      channel: r.channel,
      source: '(csv_import)',
      medium: '(csv_import)',
      source_medium: '(csv_import) / (csv_import)',
      session_campaign: '(not set)',
      views: r.views,
      total_users: 0,
      new_users: 0,
      sessions: 0,
      vdp_conditions: true,
      vdp_vehicle_condition: r.vdp_vehicle_condition,
      year: r.year,
      ga4_page_type: 'VDP',
      cms: 'DealerOn',
    }));

    const CHUNK = 400;
    for (let i = 0; i < payload.length; i += CHUNK) {
      const chunk = payload.slice(i, i + CHUNK);
      const { error } = await supabase.from('smart_ga4_page_data').insert(chunk);
      if (error) throw new Error(`Insert ${label} @${i}: ${error.message}`);
      inserted += chunk.length;
      if (i % 4000 === 0) console.log(`  …${inserted} rows`);
    }
  }
  console.log(`Inserted ${inserted} VDP rows`);

  // Verify via SQL-ish select
  for (const { reportDate, label, summary } of monthSummaries) {
    const { data, error } = await supabase
      .from('smart_ga4_page_data')
      .select('views')
      .eq('client_id', CLIENT_ID)
      .eq('report_date', reportDate)
      .eq('vdp_conditions', true);
    if (error) throw new Error(error.message);
    const dbSum = (data || []).reduce((a, r) => a + (r.views || 0), 0);
    console.log(
      `Verify ${label}: csv=${summary.total} db=${dbSum} delta=${dbSum - summary.total}`
    );
  }

  // Excel sheet
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('SW Ford VDP by Channel');
  ws.columns = [
    { header: 'Month', key: 'month', width: 16 },
    { header: 'Channel', key: 'channel', width: 20 },
    { header: 'VDP Views', key: 'views', width: 14 },
    { header: 'Share %', key: 'share', width: 12 },
    { header: 'Logic', key: 'logic', width: 70 },
  ];

  const logic =
    "^/viewdetails/(new|used|cpo)/ OR ^/(new|used|certified)-[A-Za-z0-9+]-\\d{4}-.+";

  for (const { label, summary } of monthSummaries) {
    const items = Object.entries(summary.byChan)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1]);
    for (const [channel, views] of items) {
      ws.addRow({
        month: label,
        channel,
        views,
        share: Number(((100 * views) / summary.total).toFixed(1)),
        logic,
      });
    }
    ws.addRow({
      month: label,
      channel: 'TOTAL',
      views: summary.total,
      share: 100,
      logic,
    });
    ws.addRow({});
  }

  ws.addRow({
    month: 'Note',
    channel: '',
    views: '',
    share: '',
    logic:
      'GA4 API 403 for property 326825140 — Overview VDP loaded from Explore CSV import into smart_ga4_page_data (report_date = month start). Southwest Ford enabled on Overview; vdp_logic updated to viewdetails OR slug.',
  });

  const outXlsx = path.join(
    process.env.USERPROFILE || '.',
    'Downloads',
    'Southwest_Ford_VDP_by_Channel_Oct_Nov_2026.xlsx'
  );
  await wb.xlsx.writeFile(outXlsx);
  console.log(`Wrote ${outXlsx}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
