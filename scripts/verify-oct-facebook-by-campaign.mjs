/**
 * Verify October A&L Facebook by campaign after campaign-daily sync:
 * Scout unique leads matched onto Meta campaign spend by UTM campaign id.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve('c:/htmls/Smart_analytics_Main/smartanalytics-app');
const CLIENT = '8c97c60a-a3ab-417e-95c9-c50994646e67';
const FROM = '2026-10-01';
const TO = '2026-10-31';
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

async function allAds(sb) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from('wheeler_reports_ad_stats')
      .select('platform,date_from,date_to,campaign_id,campaign_name,store_id,cost,impressions,clicks,platform_leads,campaign_group,source')
      .eq('client_id', CLIENT)
      .eq('platform', 'meta')
      .gte('date_from', FROM)
      .lte('date_from', TO)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

const env = loadEnv(path.join(ROOT, '.env.local'));
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const ads = await allAds(sb);
const { data: leads } = await sb
  .from('wheeler_reports_leads')
  .select('external_id,person_hash,lead_date,source,medium,campaign,lead_type,store_id')
  .eq('client_id', CLIENT)
  .gte('lead_date', FROM)
  .lte('lead_date', TO)
  .ilike('source', 'facebook%');

const uniq = new Map();
for (const l of leads || []) {
  const key = String(l.person_hash || '').trim() || l.external_id;
  const prev = uniq.get(key);
  if (!prev || l.lead_date < prev.lead_date || (l.lead_date === prev.lead_date && l.external_id < prev.external_id)) {
    uniq.set(key, l);
  }
}
const fb = [...uniq.values()];

const spendByCamp = new Map();
for (const a of ads) {
  const prev = spendByCamp.get(a.campaign_id) || {
    campaign_id: a.campaign_id,
    name: a.campaign_name,
    spend: 0,
    impressions: 0,
    clicks: 0,
    platform_leads: 0,
    days: 0,
  };
  prev.spend += Number(a.cost) || 0;
  prev.impressions += Number(a.impressions) || 0;
  prev.clicks += Number(a.clicks) || 0;
  prev.platform_leads += Number(a.platform_leads) || 0;
  prev.days += 1;
  spendByCamp.set(a.campaign_id, prev);
}

let matched = 0;
let unmatched = 0;
const matchedByCamp = {};
const unmatchedSamples = [];
for (const l of fb) {
  const id = String(l.campaign || '').trim();
  if (id && spendByCamp.has(id)) {
    matched += 1;
    const camp = spendByCamp.get(id);
    matchedByCamp[id] = matchedByCamp[id] || { campaign_id: id, name: camp.name, leads: 0, spend: camp.spend };
    matchedByCamp[id].leads += 1;
  } else {
    unmatched += 1;
    if (unmatchedSamples.length < 8) {
      unmatchedSamples.push({ campaign: id || '(blank)', medium: l.medium, lead_type: l.lead_type });
    }
  }
}

const totalSpend = [...spendByCamp.values()].reduce((s, r) => s + r.spend, 0);
const accountRows = [...spendByCamp.keys()].filter((k) => String(k).startsWith('wh-acct-')).length;

console.log(JSON.stringify({
  meta_rows: ads.length,
  meta_campaigns: spendByCamp.size,
  account_level_campaigns: accountRows,
  total_spend: Number(totalSpend.toFixed(2)),
  platform_leads_sum: [...spendByCamp.values()].reduce((s, r) => s + r.platform_leads, 0),
  scout_fb_unique: fb.length,
  matched_to_spend_campaign: matched,
  unmatched_utm: unmatched,
  top_matched: Object.values(matchedByCamp).sort((a, b) => b.leads - a.leads || b.spend - a.spend).slice(0, 10),
  unmatched_samples: unmatchedSamples,
}, null, 2));
