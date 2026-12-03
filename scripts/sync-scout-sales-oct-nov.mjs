/**
 * Load Scout Motility sales (deals) for Oct + Nov into Media Cost wheeler_reports_sales.
 * One unit per sold deal, aggregated store × sold day.
 *
 * Usage: node scripts/sync-scout-sales-oct-nov.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const CLIENT = '8c97c60a-a3ab-417e-95c9-c50994646e67';
const TENANT = 'al-rv-sales';
const RANGES = [
  ['2026-10-01', '2026-10-31'],
  ['2026-11-01', '2026-11-30'],
];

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

function locationKeys(store) {
  if (!store) return [];
  return [store.name, store.city, store.slug, store.id]
    .map((x) => String(x || '').trim().toLowerCase())
    .filter(Boolean);
}

async function fetchDeals(baseUrl, apiKey, from, to) {
  const all = [];
  let offset = 0;
  let total = 0;
  for (let page = 0; page < 40; page++) {
    const url = new URL(baseUrl);
    url.searchParams.set('tenant', TENANT);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.set('limit', '1000');
    url.searchParams.set('offset', String(offset));
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    const json = await res.json();
    if (!res.ok || json.success === false) {
      throw new Error(`Scout sales ${from}-${to}: ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
    }
    const data = json.data || {};
    total = Number(data.total ?? total);
    const batch = data.deals || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }
  return { deals: all, total };
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const apiKey = env.SCOUT_RV_API_KEY;
const baseUrl = (env.SCOUT_RV_SALES_URL || 'https://www.scout-rv.com/api/content-api/v1/sales')
  .replace(/\?.*$/, '')
  .replace(/\/$/, '');
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data: stores, error: storeErr } = await sb
  .from('wheeler_reports_stores')
  .select('id,name,lead_locations')
  .eq('client_id', CLIENT);
if (storeErr) throw new Error(storeErr.message);

const byLocation = new Map();
for (const s of stores || []) {
  byLocation.set(String(s.name || '').trim().toLowerCase(), s.id);
  for (const loc of s.lead_locations || []) {
    byLocation.set(String(loc).trim().toLowerCase(), s.id);
  }
}

const results = [];

for (const [from, to] of RANGES) {
  console.error(`Fetching Scout sales ${from}..${to}...`);
  const { deals, total } = await fetchDeals(baseUrl, apiKey, from, to);

  const counts = new Map();
  const unknown = {};
  let skipped = 0;
  for (const deal of deals) {
    const day = String(deal.sold_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day > to) {
      skipped += 1;
      continue;
    }
    let storeId = null;
    for (const k of locationKeys(deal.store)) {
      if (byLocation.has(k)) {
        storeId = byLocation.get(k);
        break;
      }
    }
    if (!storeId) {
      const label = deal.store?.name || '(blank)';
      unknown[label] = (unknown[label] || 0) + 1;
      continue;
    }
    const key = `${storeId}|${day}`;
    const prev = counts.get(key);
    if (prev) prev.units += 1;
    else counts.set(key, { store_id: storeId, date_from: day, date_to: day, units: 1 });
  }

  const rows = [...counts.values()].map((r) => ({ ...r, client_id: CLIENT }));

  const { error: delErr, count: deleted } = await sb
    .from('wheeler_reports_sales')
    .delete({ count: 'exact' })
    .eq('client_id', CLIENT)
    .lte('date_from', to)
    .gte('date_to', from);
  if (delErr) throw new Error(delErr.message);

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from('wheeler_reports_sales').upsert(rows.slice(i, i + 500), {
      onConflict: 'client_id,store_id,date_from,date_to',
    });
    if (error) throw new Error(error.message);
  }

  const byStore = {};
  for (const r of rows) {
    const name = stores.find((s) => s.id === r.store_id)?.name || r.store_id;
    byStore[name] = (byStore[name] || 0) + r.units;
  }
  const units = rows.reduce((s, r) => s + r.units, 0);

  const now = new Date().toISOString();
  const { data: run } = await sb
    .from('wheeler_reports_sync_runs')
    .insert({ client_id: CLIENT, kind: 'scout_sales' })
    .select('id')
    .single();
  if (run?.id) {
    await sb
      .from('wheeler_reports_sync_runs')
      .update({
        status: 'ok',
        finished_at: now,
        rows: rows.length,
        message: `Scout sales ${from}..${to}: ${units} deals, ${rows.length} store-days (API ${total}, replaced ${deleted ?? 0})`,
      })
      .eq('id', run.id);
  }

  results.push({
    from,
    to,
    api_total: total,
    fetched: deals.length,
    units,
    store_days: rows.length,
    deleted: deleted ?? 0,
    skipped,
    unknown,
    by_store: byStore,
  });
}

console.log(JSON.stringify({ ok: true, results }, null, 2));
