/**
 * Analyze Scout Facebook (Meta) leads for Oct + Nov — total vs unique —
 * vs Media Cost DB and the user's sheet. Check Nov 30 sync. Analysis only.
 *
 * Usage: node scripts/analyze-scout-meta-oct-nov.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const CLIENT = '8c97c60a-a3ab-417e-95c9-c50994646e67';
const TENANT = 'al-rv-sales';
const PAGE = 1000;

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

function utcDate(raw) {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw || '').slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function mapSourceMedium(lead) {
  const attr = lead.attribution || {};
  const sess = lead.session || {};
  let source = String(attr.utm_source || attr.lead_source || attr.source || sess.utm_source || '').trim();
  let medium = String(attr.utm_medium || sess.utm_medium || '').trim();
  if (!source || source.toLowerCase() === 'direct') {
    source = '(direct)';
    medium = '(none)';
  }
  if (/^facebook/i.test(source) || source.toLowerCase() === 'ig') {
    source = source.toLowerCase() === 'ig' ? 'ig' : 'facebook';
  }
  return { source, medium: medium || '(none)' };
}

function personHash(lead) {
  const who = String(
    lead.customer?.email_sha256 || lead.customer?.phone_sha256 || lead.id || ''
  ).toLowerCase();
  return crypto.createHash('sha256').update(who).digest('hex').slice(0, 16);
}

function locationKeys(store) {
  if (!store) return [];
  return [store.name, store.city]
    .map((x) => String(x || '').trim().toLowerCase())
    .filter(Boolean);
}

function shortStore(name) {
  const n = String(name || '');
  if (/richmond/i.test(n)) return 'Richmond';
  if (/johnson/i.test(n)) return 'Johnson City';
  if (/lake\s*park/i.test(n)) return 'Lake Park';
  if (/murfreesboro|christiana/i.test(n)) return 'Murfreesboro';
  if (/greenville|chocowinity/i.test(n)) return 'Greenville';
  if (/sevierville/i.test(n)) return 'Sevierville';
  if (/columbia/i.test(n)) return 'Columbia';
  if (/jackson/i.test(n)) return 'Jackson';
  return n || 'Unassigned';
}

function isMeta(source) {
  return /^facebook/i.test(String(source || '').trim());
}

function uniqueByPerson(rows) {
  const best = new Map();
  for (const l of rows) {
    const key = String(l.person_hash || '').trim() || l.external_id;
    const prev = best.get(key);
    if (
      !prev ||
      l.lead_date < prev.lead_date ||
      (l.lead_date === prev.lead_date && String(l.external_id) < String(prev.external_id))
    ) {
      best.set(key, l);
    }
  }
  return [...best.values()];
}

async function fetchScout(baseUrl, apiKey, from, to) {
  const all = [];
  let offset = 0;
  const limit = 250;
  let reportedTotal = 0;
  for (let page = 0; page < 40; page++) {
    const url = new URL(baseUrl);
    url.searchParams.set('tenant', TENANT);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('limit', String(limit));
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    const json = await res.json();
    if (!res.ok || json.success === false) {
      throw new Error(`Scout ${from}-${to}: ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
    }
    const data = json.data || {};
    reportedTotal = Number(data.total ?? reportedTotal);
    const batch = data.leads || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }
  return { leads: all, reportedTotal };
}

function mapScoutRows(rawLeads, from, to, byLocation, stores) {
  const out = [];
  for (const lead of rawLeads) {
    const lead_date = utcDate(lead.created_at);
    if (lead_date < from || lead_date > to) continue;
    const { source, medium } = mapSourceMedium(lead);
    const keys = locationKeys(lead.store);
    let store_id = null;
    let store_name = 'Unassigned';
    for (const k of keys) {
      if (byLocation.has(k)) {
        store_id = byLocation.get(k);
        store_name = stores.find((s) => s.id === store_id)?.name || k;
        break;
      }
    }
    if (!store_id && keys[0]) store_name = keys[0];
    out.push({
      external_id: String(lead.id || ''),
      person_hash: personHash(lead),
      lead_date,
      source,
      medium,
      store_id,
      store_name,
      short: shortStore(store_name),
      form: lead.form_name || '',
      lead_type: lead.lead_type || '',
    });
  }
  return out;
}

function summarize(rows) {
  const fbAll = rows.filter((l) => isMeta(l.source));
  const fbUnique = uniqueByPerson(fbAll);
  const byStoreAll = {};
  const byStoreUnique = {};
  for (const l of fbAll) {
    byStoreAll[l.short] = (byStoreAll[l.short] || 0) + 1;
  }
  for (const l of fbUnique) {
    byStoreUnique[l.short] = (byStoreUnique[l.short] || 0) + 1;
  }
  return {
    facebook_all: fbAll.length,
    facebook_unique: fbUnique.length,
    by_store_all: byStoreAll,
    by_store_unique: byStoreUnique,
  };
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const apiKey = env.SCOUT_RV_API_KEY;
const baseUrl = (env.SCOUT_RV_LEADS_URL || 'https://www.scout-rv.com/api/content-api/v1/leads')
  .replace(/\?.*$/, '')
  .replace(/\/$/, '');
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const sheet = {
  '2026-10': {
    Richmond: 9,
    'Johnson City': 8,
    'Lake Park': 11,
    Murfreesboro: 5,
    Greenville: 5,
    Sevierville: 5,
    Columbia: 0,
    Jackson: 2,
  },
  '2026-11': {
    Richmond: 11,
    'Johnson City': 7,
    'Lake Park': 1,
    Murfreesboro: 4,
    Greenville: 3,
    Sevierville: 1,
    Columbia: 4,
    Jackson: 2,
  },
};

const { data: stores } = await sb
  .from('wheeler_reports_stores')
  .select('id,name,sort,lead_locations')
  .eq('client_id', CLIENT)
  .order('sort');

const byLocation = new Map();
for (const s of stores || []) {
  for (const loc of s.lead_locations || []) {
    byLocation.set(String(loc).trim().toLowerCase(), s.id);
  }
}

async function dbLeads(from, to) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await sb
      .from('wheeler_reports_leads')
      .select('external_id,person_hash,lead_date,source,medium,campaign,lead_type,store_id')
      .eq('client_id', CLIENT)
      .gte('lead_date', from)
      .lte('lead_date', to)
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows.map((l) => {
    const store_name = stores?.find((s) => s.id === l.store_id)?.name || 'Unassigned';
    return { ...l, store_name, short: shortStore(store_name) };
  });
}

const { data: syncRuns } = await sb
  .from('wheeler_reports_sync_runs')
  .select('id,kind,status,started_at,finished_at,rows,message')
  .eq('client_id', CLIENT)
  .eq('kind', 'scout_leads')
  .gte('started_at', '2026-11-28T00:00:00Z')
  .order('started_at', { ascending: false })
  .limit(50);

console.error('Fetching Scout Oct...');
const scoutOctFetch = await fetchScout(baseUrl, apiKey, '2026-10-01', '2026-10-31');
console.error('Fetching Scout Nov...');
const scoutNovFetch = await fetchScout(baseUrl, apiKey, '2026-11-01', '2026-11-30');

const scoutOct = mapScoutRows(scoutOctFetch.leads, '2026-10-01', '2026-10-31', byLocation, stores || []);
const scoutNov = mapScoutRows(scoutNovFetch.leads, '2026-11-01', '2026-11-30', byLocation, stores || []);
const scoutNov30 = scoutNov.filter((l) => l.lead_date === '2026-11-30');
const scoutNov129 = scoutNov.filter((l) => l.lead_date <= '2026-11-29');

const dbOct = await dbLeads('2026-10-01', '2026-10-31');
const dbNov = await dbLeads('2026-11-01', '2026-11-30');

const sOct = summarize(scoutOct);
const sNov = summarize(scoutNov);
const sNov30 = summarize(scoutNov30);
const sNov129 = summarize(scoutNov129);
const dOct = summarize(dbOct);
const dNov = summarize(dbNov);

const storeList = [
  'Richmond',
  'Johnson City',
  'Lake Park',
  'Murfreesboro',
  'Greenville',
  'Sevierville',
  'Columbia',
  'Jackson',
];

const byStoreCompare = storeList.map((s) => ({
  store: s,
  oct_sheet: sheet['2026-10'][s],
  oct_scout_unique: sOct.by_store_unique[s] || 0,
  oct_scout_all: sOct.by_store_all[s] || 0,
  oct_db_unique: dOct.by_store_unique[s] || 0,
  oct_delta_scout_vs_sheet: (sOct.by_store_unique[s] || 0) - sheet['2026-10'][s],
  nov_sheet: sheet['2026-11'][s],
  nov_scout_unique: sNov.by_store_unique[s] || 0,
  nov_scout_all: sNov.by_store_all[s] || 0,
  nov_db_unique: dNov.by_store_unique[s] || 0,
  nov_delta_scout_vs_sheet: (sNov.by_store_unique[s] || 0) - sheet['2026-11'][s],
}));

const crossUnique = uniqueByPerson([
  ...scoutOct.filter((l) => isMeta(l.source)),
  ...scoutNov.filter((l) => isMeta(l.source)),
]).length;

const out = {
  scout_api_live: {
    october: {
      reported_total_all_sources: scoutOctFetch.reportedTotal,
      facebook_all: sOct.facebook_all,
      facebook_unique: sOct.facebook_unique,
      by_store_unique: sOct.by_store_unique,
      by_store_all: sOct.by_store_all,
    },
    november: {
      reported_total_all_sources: scoutNovFetch.reportedTotal,
      facebook_all: sNov.facebook_all,
      facebook_unique: sNov.facebook_unique,
      by_store_unique: sNov.by_store_unique,
      by_store_all: sNov.by_store_all,
      nov_1_29: { facebook_all: sNov129.facebook_all, facebook_unique: sNov129.facebook_unique },
      nov_30: {
        facebook_all: sNov30.facebook_all,
        facebook_unique: sNov30.facebook_unique,
        by_store_unique: sNov30.by_store_unique,
      },
    },
    oct_plus_nov: {
      facebook_all: sOct.facebook_all + sNov.facebook_all,
      unique_sum_of_months: sOct.facebook_unique + sNov.facebook_unique,
      unique_cross_months: crossUnique,
    },
  },
  media_cost_db: {
    october: { facebook_all: dOct.facebook_all, facebook_unique: dOct.facebook_unique, by_store_unique: dOct.by_store_unique },
    november: { facebook_all: dNov.facebook_all, facebook_unique: dNov.facebook_unique, by_store_unique: dNov.by_store_unique },
  },
  your_sheet: { oct: 45, nov: 33, total: 78 },
  ui_screenshot_facebook_by_store: { leads: 36, spend: 10572.85, note: 'Spend matches October Meta (~10583); leads 36 ≠ Scout Oct unique 38 or all 45' },
  by_store_compare: byStoreCompare,
  totals_compare: {
    october: {
      sheet: 45,
      scout_all: sOct.facebook_all,
      scout_unique: sOct.facebook_unique,
      db_all: dOct.facebook_all,
      db_unique: dOct.facebook_unique,
      ui_leads: 36,
    },
    november: {
      sheet: 33,
      scout_all: sNov.facebook_all,
      scout_unique: sNov.facebook_unique,
      db_all: dNov.facebook_all,
      db_unique: dNov.facebook_unique,
    },
  },
  scout_sync_runs_since_nov_28: (syncRuns || []).map((r) => ({
    status: r.status,
    started_at: r.started_at,
    finished_at: r.finished_at,
    rows: r.rows,
    message: r.message,
  })),
  analysis_notes: [],
};

// Fill analysis notes
const notes = out.analysis_notes;
if (sOct.facebook_all === 45 && sOct.facebook_unique === 38) {
  notes.push('October sheet total 45 matches Scout Facebook ALL fills; Scout UNIQUE is 38.');
}
if (sOct.facebook_unique !== 45 && sheet) {
  notes.push('Your sheet Oct=45 is NOT unique — it matches Scout all Facebook form fills.');
}
if (dOct.facebook_unique !== sOct.facebook_unique || dOct.facebook_all !== sOct.facebook_all) {
  notes.push(`October DB vs Scout mismatch: Scout unique ${sOct.facebook_unique}/all ${sOct.facebook_all} vs DB unique ${dOct.facebook_unique}/all ${dOct.facebook_all}.`);
} else {
  notes.push('October Media Cost DB matches Scout API (all + unique).');
}
if (dNov.facebook_unique !== sNov.facebook_unique || dNov.facebook_all !== sNov.facebook_all) {
  notes.push(`November DB vs Scout mismatch: Scout unique ${sNov.facebook_unique}/all ${sNov.facebook_all} vs DB unique ${dNov.facebook_unique}/all ${dNov.facebook_all}.`);
} else {
  notes.push('November Media Cost DB matches Scout API (all + unique).');
}
if (sNov.facebook_unique !== 33 && sNov.facebook_all === 33) {
  notes.push('November sheet 33 matches Scout ALL fills, not unique.');
}
notes.push(`UI screenshot 36 leads with ~$10.5k spend looks like October spend with Unique on — but Scout Oct unique is ${sOct.facebook_unique}, so UI is short by ${sOct.facebook_unique - 36}.`);

console.log(JSON.stringify(out, null, 2));
