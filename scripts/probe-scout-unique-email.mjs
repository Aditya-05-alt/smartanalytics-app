/**
 * Compare Scout unique=true Facebook counts vs email-only / phone / visitor uniqueness.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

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

async function fetchAll(from, to, extra = {}) {
  const all = [];
  let offset = 0;
  let total = 0;
  for (let i = 0; i < 40; i++) {
    const url = new URL('https://www.scout-rv.com/api/content-api/v1/leads');
    url.searchParams.set('tenant', TENANT);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.set('limit', '1000');
    url.searchParams.set('offset', String(offset));
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, String(v));
    const res = await fetch(url, { headers });
    const json = await res.json();
    const data = json.data || {};
    total = Number(data.total ?? total);
    const batch = data.leads || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }
  return { leads: all, total };
}

function normalizeSource(l) {
  const a = l.attribution || {};
  const s = l.session || {};
  let source = String(a.source || a.lead_source || a.utm_source || s.utm_source || '').trim();
  let medium = String(a.utm_medium || s.utm_medium || '').trim();
  const low = source.toLowerCase().replace(/\+$/, '').trim();
  if (low === 'ig' || low.startsWith('facebook') || low === 'meta' || low === 'fb') {
    source = 'facebook';
  }
  return { source, medium: medium || '(none)' };
}

function isFb(l) {
  return normalizeSource(l).source === 'facebook';
}

function oldHash(l) {
  const who = String(l.customer?.email_sha256 || l.customer?.phone_sha256 || l.id || '').toLowerCase();
  return crypto.createHash('sha256').update(who).digest('hex').slice(0, 16);
}

function emailKey(l) {
  const e = String(l.customer?.email_sha256 || '').trim().toLowerCase();
  return e || null;
}

function uniqueBy(rows, keyFn) {
  const best = new Map();
  for (const l of rows) {
    const key = keyFn(l);
    if (!key) continue;
    const date = String(l.created_at || '').slice(0, 10);
    const prev = best.get(key);
    if (!prev || String(prev.created_at).slice(0, 10) > date || (String(prev.created_at).slice(0, 10) === date && l.id < prev.id)) {
      best.set(key, l);
    }
  }
  return [...best.values()];
}

function byStore(rows) {
  const o = {};
  for (const l of rows) {
    const s = l.store?.name || 'Unassigned';
    o[s] = (o[s] || 0) + 1;
  }
  return o;
}

const out = {};
for (const [from, to, label] of [
  ['2026-10-01', '2026-10-31', 'october'],
  ['2026-11-01', '2026-11-30', 'november'],
]) {
  const all = await fetchAll(from, to);
  const uniqApi = await fetchAll(from, to, { unique: 'true' });
  const fbAll = all.leads.filter(isFb);
  const fbUniqApi = uniqApi.leads.filter(isFb);

  const noEmail = fbAll.filter((l) => !emailKey(l)).length;
  const withEmail = fbAll.filter((l) => emailKey(l)).length;

  // Scout-like: unique by email only; leads without email each keep own id
  const emailUniq = uniqueBy(fbAll, (l) => emailKey(l) || `id:${l.id}`);
  // Strict email only (drop no-email) — unlikely
  const emailOnly = uniqueBy(fbAll, (l) => emailKey(l));
  const oldUniq = uniqueBy(fbAll, oldHash);
  // Prefer email, else phone, else visitor, else id
  const preferEmail = uniqueBy(fbAll, (l) => {
    const e = emailKey(l);
    if (e) return `e:${e}`;
    const p = String(l.customer?.phone_sha256 || '').trim().toLowerCase();
    if (p) return `p:${p}`;
    const v = String(l.visitor_id || '').trim();
    if (v) return `v:${v}`;
    return `id:${l.id}`;
  });

  out[label] = {
    facebook_all: fbAll.length,
    scout_unique_true_facebook: fbUniqApi.length,
    scout_unique_true_by_store: byStore(fbUniqApi),
    our_old_hash_unique: oldUniq.length,
    email_or_id_unique: emailUniq.length,
    email_or_id_by_store: byStore(emailUniq),
    email_only_drop_no_email: emailOnly.length,
    prefer_email_phone_visitor: preferEmail.length,
    prefer_by_store: byStore(preferEmail),
    fb_with_email: withEmail,
    fb_without_email: noEmail,
    api_unique_total_all_sources: uniqApi.total,
    match_unique_true:
      emailUniq.length === fbUniqApi.length
        ? 'email_or_id'
        : oldUniq.length === fbUniqApi.length
          ? 'old_hash'
          : preferEmail.length === fbUniqApi.length
            ? 'prefer_email'
            : emailOnly.length === fbUniqApi.length
              ? 'email_only'
              : 'none',
  };

  // Exact set compare email_or_id vs unique=true ids
  const apiIds = new Set(fbUniqApi.map((l) => l.id));
  const emailIds = new Set(emailUniq.map((l) => l.id));
  out[label].email_or_id_vs_api = {
    only_in_email_or_id: [...emailIds].filter((id) => !apiIds.has(id)).length,
    only_in_api: [...apiIds].filter((id) => !emailIds.has(id)).length,
  };
}

console.log(JSON.stringify(out, null, 2));
