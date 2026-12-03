/**
 * Probe Scout sales + sales/summary for Oct and Nov.
 * Usage: node scripts/probe-scout-sales.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const TENANT = 'al-rv-sales';

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const headers = { Authorization: `Bearer ${env.SCOUT_RV_API_KEY}`, Accept: 'application/json' };

async function get(url) {
  const res = await fetch(url, { headers });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function fetchSales(from, to) {
  const all = [];
  let offset = 0;
  let total = 0;
  for (let i = 0; i < 40; i++) {
    const url = new URL('https://www.scout-rv.com/api/content-api/v1/sales');
    url.searchParams.set('tenant', TENANT);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.set('limit', '1000');
    url.searchParams.set('offset', String(offset));
    const { status, json } = await get(url.toString());
    if (status !== 200 || json.success === false) {
      return { error: { status, body: JSON.stringify(json).slice(0, 500) }, sales: all, total };
    }
    const data = json.data || {};
    total = Number(data.total ?? total);
    const batch = data.sales || data.results || data.rows || (Array.isArray(data) ? data : []);
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }
  return { sales: all, total };
}

const out = { sample: null, months: {} };

for (const [from, to, label] of [
  ['2026-10-01', '2026-10-31', 'october'],
  ['2026-11-01', '2026-11-30', 'november'],
]) {
  const sales = await fetchSales(from, to);
  const summaryUrl = `https://www.scout-rv.com/api/content-api/v1/sales/summary?tenant=${TENANT}&from=${from}&to=${to}`;
  const summary = await get(summaryUrl);

  if (!out.sample && sales.sales[0]) {
    const s = sales.sales[0];
    out.sample = {
      keys: Object.keys(s),
      store: s.store,
      sold_date: s.sold_date || s.sale_date || s.date,
      condition: s.condition || s.new_used,
      match: s.match,
      deal_number: s.deal_number || s.deal_no || s.id,
      raw_preview: s,
    };
  }

  const byStore = {};
  for (const s of sales.sales) {
    const name = s.store?.name || s.store_name || s.location || 'Unassigned';
    byStore[name] = (byStore[name] || 0) + 1;
  }

  out.months[label] = {
    from,
    to,
    error: sales.error || null,
    api_total: sales.total,
    fetched: sales.sales.length,
    by_store: byStore,
    summary_status: summary.status,
    summary: summary.json?.data || summary.json,
  };
}

console.log(JSON.stringify(out, null, 2));
