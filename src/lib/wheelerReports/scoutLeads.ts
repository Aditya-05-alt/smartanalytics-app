// Scout RV Content API → Media Cost lead rows (A&L / al-rv-sales).
// Stats-key responses hash PII; contact names stay empty. Email/phone never stored.
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays, dateInZone, todayInZone } from './dates';
import { loadStores } from './data';
import { env } from './env';
import type { LeadImportResult } from './leadImport';
import { logRun } from './sync';
import type { Client, Store } from './types';

export const SCOUT_AL_SLUG = 'al-rv-sales';
export const SCOUT_AL_TENANT = 'al-rv-sales';

/**
 * A&L only: Scout's from/to filter uses the UTC calendar day of created_at.
 * Storing lead_date in America/New_York shifts ~1 day at night and makes
 * ranges like Nov 1–15 disagree with Scout by ~25–30 leads. Match Scout.
 */
export function scoutLeadCalendarDate(createdAt: Date, timeZone: string, slug?: string): string {
  if (slug === SCOUT_AL_SLUG) return createdAt.toISOString().slice(0, 10);
  return dateInZone(createdAt, timeZone);
}

type ScoutClickIds = {
  gclid?: string | null;
  gbraid?: string | null;
  gad_campaignid?: string | null;
  msclkid?: string | null;
  fbclid?: string | null;
};

type ScoutLead = {
  id: string;
  created_at: string;
  category?: string | null;
  lead_type?: string | null;
  form_name?: string | null;
  visitor_id?: string | null;
  customer?: {
    email_sha256?: string | null;
    phone_sha256?: string | null;
  } | null;
  store?: {
    id?: string | null;
    name?: string | null;
    city?: string | null;
    slug?: string | null;
    state?: string | null;
  } | null;
  attribution?: {
    source?: string | null;
    channel?: string | null;
    lead_source?: string | null;
    lead_source_detail?: string | null;
    utm_source?: string | null;
    utm_medium?: string | null;
    utm_campaign?: string | null;
    utm_term?: string | null;
    utm_content?: string | null;
    click_ids?: ScoutClickIds | null;
  } | null;
  session?: {
    traffic_source?: string | null;
    traffic_channel?: string | null;
    utm_source?: string | null;
    utm_medium?: string | null;
    utm_campaign?: string | null;
  } | null;
};

type ScoutListPayload = {
  success?: boolean;
  data?: {
    total?: number;
    returned?: number;
    has_more?: boolean;
    next_offset?: number | null;
    leads?: ScoutLead[];
  };
};

const DEFAULT_BASE = 'https://www.scout-rv.com/api/content-api/v1/leads';

function locationKeys(store: ScoutLead['store']): string[] {
  if (!store) return [];
  return [store.name, store.city, store.slug, store.id]
    .map((x) => (x || '').trim().toLowerCase())
    .filter(Boolean);
}

/** Scout unique=true is one row per email — keep email_sha256 as the person key. */
export function scoutPersonHash(lead: Pick<ScoutLead, 'id' | 'visitor_id' | 'customer'>): string {
  const email = String(lead.customer?.email_sha256 || '').trim().toLowerCase();
  if (email) return email;
  const phone = String(lead.customer?.phone_sha256 || '').trim().toLowerCase();
  if (phone) return `phone:${phone}`;
  const visitor = String(lead.visitor_id || '').trim();
  if (visitor) return `visitor:${visitor}`;
  return `id:${String(lead.id || '').trim()}`;
}

/** Normalize Scout attribution.source (docs) + UTM variants into Media Cost source. */
export function scoutSourceMedium(lead: Pick<ScoutLead, 'attribution' | 'session'>): { source: string; medium: string } {
  const attr = lead.attribution || {};
  const sess = lead.session || {};
  // Docs: attribution.source is the primary channel; UTMs are the original tags.
  let source = String(attr.source || attr.lead_source || attr.utm_source || sess.traffic_source || sess.utm_source || '')
    .trim();
  let medium = String(attr.utm_medium || sess.utm_medium || '').trim();
  if (!source || source.toLowerCase() === 'direct') {
    source = '(direct)';
    medium = '(none)';
  }
  const low = source.toLowerCase().replace(/\+$/, '').trim();
  if (low === 'ig' || low === 'meta' || low === 'fb' || low.startsWith('facebook')) {
    source = 'facebook';
  }
  return { source, medium: medium || '(none)' };
}

/** Map one Scout lead into the same shape as CSV import. */
export function mapScoutLead(
  lead: ScoutLead,
  stores: Pick<Store, 'id' | 'lead_locations'>[],
  timeZone: string,
  opts: { from?: string; to?: string; slug?: string } = {},
): { lead: LeadImportResult['leads'][number] | null; unknownLocation: string | null; skippedOutside: boolean; bad: boolean } {
  const byLocation = new Map<string, string>();
  for (const s of stores) for (const loc of s.lead_locations) byLocation.set(loc.trim().toLowerCase(), s.id);

  const id = (lead.id || '').trim();
  const t = lead.created_at ? new Date(lead.created_at) : null;
  if (!id || !t || Number.isNaN(t.getTime())) return { lead: null, unknownLocation: null, skippedOutside: false, bad: true };

  const date = scoutLeadCalendarDate(t, timeZone, opts.slug);
  if ((opts.from && date < opts.from) || (opts.to && date > opts.to)) {
    return { lead: null, unknownLocation: null, skippedOutside: true, bad: false };
  }

  const keys = locationKeys(lead.store);
  let storeId: string | null = null;
  for (const k of keys) {
    storeId = byLocation.get(k) ?? null;
    if (storeId) break;
  }
  const unknownLocation = storeId ? null : keys[0] || lead.store?.name || '(blank)';

  const attr = lead.attribution || {};
  const sess = lead.session || {};
  const { source, medium } = scoutSourceMedium(lead);

  let campaign = (attr.utm_campaign || sess.utm_campaign || '').trim();
  const detail = String(attr.lead_source_detail || '').split('/');
  const s = source.toLowerCase();
  const m = medium.toLowerCase();
  if (s === 'google' && m === 'cpc' && /^\d+$/.test(detail[2] || '')) campaign = detail[2];
  if (s === 'google' && m === 'organic' && (detail[2] || '').startsWith('google_my_business')) campaign = detail[2];
  if (!campaign && attr.click_ids?.gad_campaignid) campaign = String(attr.click_ids.gad_campaignid);

  return {
    lead: {
      external_id: id,
      store_id: storeId,
      lead_date: date,
      created_at_utc: t.toISOString(),
      source,
      medium,
      campaign,
      lead_type: (lead.lead_type || '').trim(),
      form: (lead.form_name || '').trim(),
      contact_name: '',
      // Scout unique=true = distinct email; store that key (not a secondary hash).
      person_hash: scoutPersonHash(lead),
    },
    unknownLocation,
    skippedOutside: false,
    bad: false,
  };
}

export function mapScoutLeads(
  leads: ScoutLead[],
  stores: Pick<Store, 'id' | 'lead_locations'>[],
  timeZone: string,
  opts: { from?: string; to?: string; slug?: string } = {},
): LeadImportResult {
  const out: LeadImportResult = { leads: [], skippedOutsideDates: 0, unknownLocations: {}, badRows: 0 };
  for (const raw of leads) {
    const mapped = mapScoutLead(raw, stores, timeZone, opts);
    if (mapped.bad) {
      out.badRows++;
      continue;
    }
    if (mapped.skippedOutside) {
      out.skippedOutsideDates++;
      continue;
    }
    if (mapped.unknownLocation) {
      out.unknownLocations[mapped.unknownLocation] =
        (out.unknownLocations[mapped.unknownLocation] || 0) + 1;
    }
    if (mapped.lead) out.leads.push(mapped.lead);
  }
  return out;
}

/** Paginate Scout leads for a tenant + date range. */
export async function fetchScoutLeads(opts: {
  apiKey: string;
  tenant: string;
  from: string;
  to: string;
  baseUrl?: string;
  pageSize?: number;
}): Promise<{ leads: ScoutLead[]; total: number }> {
  const base = (opts.baseUrl || DEFAULT_BASE).replace(/\?.*$/, '').replace(/\/$/, '');
  // Docs: limit up to 1000; page with next_offset.
  const limit = opts.pageSize ?? 1000;
  const all: ScoutLead[] = [];
  let offset = 0;
  let total = 0;

  for (let page = 0; page < 40; page++) {
    const url = new URL(base);
    url.searchParams.set('tenant', opts.tenant);
    url.searchParams.set('from', opts.from);
    url.searchParams.set('to', opts.to);
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('limit', String(limit));
    // Pull every form fill; Unique in Media Cost mirrors Scout email uniqueness locally.
    // Do not pass unique=true here — that drops form-level detail and mis-attributes channel.

    const res = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Scout leads API ${res.status}: ${body.slice(0, 240)}`);
    }
    const json = (await res.json()) as ScoutListPayload;
    if (json.success === false) throw new Error('Scout leads API returned success=false');
    const data = json.data || {};
    total = Number(data.total ?? total);
    const batch = data.leads || [];
    all.push(...batch);
    if (!data.has_more || !batch.length) break;
    offset = data.next_offset != null ? Number(data.next_offset) : offset + batch.length;
  }

  return { leads: all, total };
}

/**
 * Days re-pulled on each scheduled Scout leads sync.
 * Daily cron uses last 5 UTC days so Meta website leads stay fresh. Sales: scoutSalesLookbackDays.
 */
export const scoutDailyLookbackDays = () => {
  const n = Number(
    process.env.SCOUT_DAILY_LOOKBACK_DAYS || process.env.SCOUT_LEADS_LOOKBACK_DAYS || '5',
  );
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 90) : 5;
};

/** @deprecated use scoutDailyLookbackDays */
export const scoutLeadsLookbackDays = scoutDailyLookbackDays;

/** UTC date window for A&L daily Scout sync (inclusive). */
export function scoutDailyRange(lookbackDays = scoutDailyLookbackDays()): { from: string; to: string } {
  const to = new Date().toISOString().slice(0, 10);
  const days = Math.max(1, lookbackDays);
  return { from: addDays(to, -(days - 1)), to };
}

/**
 * Upsert Scout website leads for one Media Cost client (A&L only).
 * Removes GA4 synthetic leads in the same date window to avoid double counts.
 */
export async function syncScoutLeadsForClient(
  sb: SupabaseClient,
  client: Pick<Client, 'id' | 'slug' | 'timezone'>,
  range?: { from: string; to: string },
): Promise<{ ok: boolean; rows: number; message: string }> {
  if (client.slug !== SCOUT_AL_SLUG) {
    return { ok: false, rows: 0, message: 'Scout API sync is only enabled for A&L RV Sales.' };
  }
  if (!env.scout.configured()) {
    return { ok: false, rows: 0, message: 'SCOUT_RV_API_KEY is missing on the server.' };
  }

  // A&L date windows follow Scout (UTC calendar days), including "today".
  const to =
    range?.to ??
    (client.slug === SCOUT_AL_SLUG ? new Date().toISOString().slice(0, 10) : todayInZone(client.timezone));
  const from = range?.from ?? addDays(to, -(scoutDailyLookbackDays() - 1));

  try {
    const stores = await loadStores(sb, client.id);
    const res = await logRun(sb, client.id, 'scout_leads', async () => {
      const { leads: raw, total } = await fetchScoutLeads({
        apiKey: env.scout.apiKey(),
        tenant: SCOUT_AL_TENANT,
        from,
        to,
        baseUrl: env.scout.leadsUrl(),
      });
      const imp = mapScoutLeads(raw, stores, client.timezone, { from, to, slug: client.slug });
      const scoutIds = new Set(imp.leads.map((l) => l.external_id));

      for (let i = 0; i < imp.leads.length; i += 500) {
        const chunk = imp.leads.slice(i, i + 500).map((l) => ({
          ...l,
          client_id: client.id,
          imported_at: new Date().toISOString(),
        }));
        const { error } = await sb.from('wheeler_reports_leads').upsert(chunk, { onConflict: 'client_id,external_id' });
        if (error) throw new Error(error.message);
      }

      // Drop anything in this window that Scout no longer returns (old NY dates, CSV, GA4).
      // Keeps any selected Media Cost range identical to Scout for A&L.
      const { data: existing, error: existErr } = await sb
        .from('wheeler_reports_leads')
        .select('external_id')
        .eq('client_id', client.id)
        .gte('lead_date', from)
        .lte('lead_date', to);
      if (existErr) throw new Error(existErr.message);
      const orphans = (existing ?? []).map((r) => r.external_id).filter((id) => id && !scoutIds.has(id));
      let removedOrphans = 0;
      for (let i = 0; i < orphans.length; i += 200) {
        const chunk = orphans.slice(i, i + 200);
        const { error: delErr, count } = await sb
          .from('wheeler_reports_leads')
          .delete({ count: 'exact' })
          .eq('client_id', client.id)
          .in('external_id', chunk);
        if (delErr) throw new Error(delErr.message);
        removedOrphans += count ?? chunk.length;
      }

      const unknown = Object.entries(imp.unknownLocations).map(([k, n]) => `${k} (${n})`).join(', ');
      const dateBasis = client.slug === SCOUT_AL_SLUG ? 'UTC (matches Scout)' : client.timezone;
      return {
        rows: imp.leads.length,
        message:
          `Scout API: ${imp.leads.length} leads saved for ${from} to ${to}` +
          (total ? ` (API total ${total})` : '') +
          ` · lead_date=${dateBasis}` +
          `. Removed ${removedOrphans} non-Scout rows in range.` +
          (imp.skippedOutsideDates ? ` ${imp.skippedOutsideDates} outside the dates were skipped.` : '') +
          (unknown ? ` No store matched: ${unknown}.` : '') +
          (imp.badRows ? ` ${imp.badRows} rows had no id or date.` : '') +
          ' Contact names are blank on the stats API key (hashes only).',
      };
    });
    return { ok: true, rows: res.rows, message: res.message ?? 'Saved.' };
  } catch (e) {
    return { ok: false, rows: 0, message: e instanceof Error ? e.message : String(e) };
  }
}
