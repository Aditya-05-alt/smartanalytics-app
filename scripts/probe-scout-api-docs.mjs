/**
 * Probe Scout API per docs: leads (+unique=true), summary, sample fields.
 * Usage: node scripts/probe-scout-api-docs.mjs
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
const apiKey = env.SCOUT_RV_API_KEY;
const headers = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' };

async function get(url) {
  const res = await fetch(url, { headers });
  const json = await res.json();
  return { status: res.status, json };
}

async function fetchAll(base, from, to, extra = {}) {
  const all = [];
  let offset = 0;
  let total = 0;
  for (let i = 0; i < 40; i++) {
    const url = new URL(base);
    url.searchParams.set('tenant', TENANT);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.set('limit', '1000');
    url.searchParams.set('offset', String(offset));
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, String(v));
    const { status, json } = await get(url.toString());
    if (status !== 200 || json.success === false) {
      return { error: { status, body: JSON.stringify(json).slice(0, 400) }, leads: all, total };
    }
    const data = json.data || {};
    total = Number(data.total ?? total);
    const batch = data.leads || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }
  return { leads: all, total };
}

function sourceOf(l) {
  const a = l.attribution || {};
  const s = l.session || {};
  return {
    attr_source: a.source || null,
    attr_channel: a.channel || null,
    attr_lead_source: a.lead_source || null,
    utm_source: a.utm_source || s.utm_source || null,
    utm_medium: a.utm_medium || s.utm_medium || null,
    utm_campaign: a.utm_campaign || s.utm_campaign || null,
    our_old: (a.utm_source || a.lead_source || a.source || s.utm_source || '').trim() || '(blank)',
  };
}

function isFb(src) {
  return /^facebook/i.test(String(src || '')) || String(src || '').toLowerCase() === 'ig' || /meta|fb/i.test(String(src || ''));
}

function countFb(leads, pick) {
  let n = 0;
  const byStore = {};
  for (const l of leads) {
    const s = pick(l);
    if (!isFb(s)) continue;
    n += 1;
    const store = l.store?.name || l.store?.city || 'Unassigned';
    byStore[store] = (byStore[store] || 0) + 1;
  }
  return { n, byStore };
}

const months = [
  ['2026-10-01', '2026-10-31', 'october'],
  ['2026-11-01', '2026-11-30', 'november'],
];

const out = { samples: {}, months: {} };

for (const [from, to, label] of months) {
  const all = await fetchAll('https://www.scout-rv.com/api/content-api/v1/leads', from, to);
  const uniq = await fetchAll('https://www.scout-rv.com/api/content-api/v1/leads', from, to, { unique: 'true' });
  const summaryUrl = `https://www.scout-rv.com/api/content-api/v1/leads/summary?tenant=${TENANT}&from=${from}&to=${to}`;
  const summary = await get(summaryUrl);

  const sample = (all.leads || [])[0] || null;
  if (sample && !out.samples.keys) {
    out.samples = {
      top_keys: Object.keys(sample),
      attribution_keys: Object.keys(sample.attribution || {}),
      session_keys: Object.keys(sample.session || {}),
      customer_keys: Object.keys(sample.customer || {}),
      store: sample.store,
      visitor_id: sample.visitor_id ?? sample.visitorId ?? null,
      source_fields: sourceOf(sample),
      // find a facebook-ish row
      fb_sample: null,
    };
    const fbRow = (all.leads || []).find((l) => {
      const s = sourceOf(l);
      return [s.attr_source, s.attr_channel, s.attr_lead_source, s.utm_source].some((x) => isFb(x));
    });
    if (fbRow) {
      out.samples.fb_sample = {
        id: fbRow.id,
        store: fbRow.store,
        form_name: fbRow.form_name,
        category: fbRow.category,
        lead_type: fbRow.lead_type,
        visitor_id: fbRow.visitor_id ?? null,
        source_fields: sourceOf(fbRow),
        attribution: fbRow.attribution,
      };
    }
  }

  const byUtm = countFb(all.leads || [], (l) => sourceOf(l).utm_source || sourceOf(l).attr_lead_source || sourceOf(l).attr_source);
  const byAttrSource = countFb(all.leads || [], (l) => sourceOf(l).attr_source);
  const byChannel = countFb(all.leads || [], (l) => sourceOf(l).attr_channel);
  const byOurOld = countFb(all.leads || [], (l) => sourceOf(l).our_old);

  const uniqByUtm = countFb(uniq.leads || [], (l) => sourceOf(l).utm_source || sourceOf(l).attr_lead_source || sourceOf(l).attr_source);
  const uniqByAttr = countFb(uniq.leads || [], (l) => sourceOf(l).attr_source);
  const uniqByOur = countFb(uniq.leads || [], (l) => sourceOf(l).our_old);

  // Source distribution for all leads
  const dist = {};
  for (const l of all.leads || []) {
    const s = sourceOf(l);
    const key = `utm=${s.utm_source || '-'}|src=${s.attr_source || '-'}|ch=${s.attr_channel || '-'}|ls=${s.attr_lead_source || '-'}`;
    dist[key] = (dist[key] || 0) + 1;
  }
  const topDist = Object.entries(dist)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([k, n]) => ({ k, n }));

  out.months[label] = {
    from,
    to,
    all: {
      api_total: all.total,
      fetched: (all.leads || []).length,
      error: all.error || null,
      facebook_by_utm: byUtm.n,
      facebook_by_attr_source: byAttrSource.n,
      facebook_by_channel: byChannel.n,
      facebook_by_our_old_logic: byOurOld.n,
      facebook_by_store_our_old: byOurOld.byStore,
    },
    unique_true: {
      api_total: uniq.total,
      fetched: (uniq.leads || []).length,
      error: uniq.error || null,
      facebook_by_utm: uniqByUtm.n,
      facebook_by_attr_source: uniqByAttr.n,
      facebook_by_our_old_logic: uniqByOur.n,
      facebook_by_store_our_old: uniqByOur.byStore,
    },
    summary: {
      status: summary.status,
      body: summary.json?.data || summary.json,
    },
    top_source_combos: topDist,
  };
}

console.log(JSON.stringify(out, null, 2));
