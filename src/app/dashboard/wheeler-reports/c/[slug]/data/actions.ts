'use server';
// Data entry for users who can see this client: uploads, monthly figures and "sync now".
// Auth is requireClient (RLS); writes use the service-role client.
import { revalidatePath } from 'next/cache';
import { requireAdmin, requireClient } from '@/lib/wheelerReports/auth';
import { adminClient } from '@/lib/wheelerReports/supabase/server';
import { loadStores } from '@/lib/wheelerReports/data';
import { parseLeadExport } from '@/lib/wheelerReports/leadImport';
import { parseGoogleReport, readSheet } from '@/lib/wheelerReports/googleReportImport';
import { logRun, replaceAdStats, syncClient, syncWarehouseMeta } from '@/lib/wheelerReports/sync';
import { syncWarehouseClonesForClient, type WarehouseCloneKind } from '@/lib/wheelerReports/warehouseClone';
import { parseMetaReport } from '@/lib/wheelerReports/metaReportImport';
import { USD2 } from '@/lib/wheelerReports/format';
import { addDays, isISODate, monthEnd, todayInZone } from '@/lib/wheelerReports/dates';
import { SCOUT_AL_SLUG, syncScoutLeadsForClient } from '@/lib/wheelerReports/scoutLeads';
import { syncScoutSalesForClient } from '@/lib/wheelerReports/scoutSales';
import type { Platform } from '@/lib/wheelerReports/types';

export type Result = { ok: boolean; message: string } | null;

const optDate = (v: FormDataEntryValue | null) => (isISODate(String(v || '')) ? String(v) : undefined);

async function setup(slug: string) {
  await requireAdmin();
  const { client } = await requireClient(slug);
  return { client, sb: adminClient() };
}

export async function uploadLeads(slug: string, _prev: Result, form: FormData): Promise<Result> {
  const { client, sb } = await setup(slug);
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) return { ok: false, message: 'Choose the lead export CSV first.' };
  try {
    const stores = await loadStores(sb, client.id);
    const res = await logRun(sb, client.id, 'leads_upload', async () => {
      const imp = parseLeadExport(await file.text(), stores, client.timezone, { from: optDate(form.get('from')), to: optDate(form.get('to')) });
      for (let i = 0; i < imp.leads.length; i += 500) {
        const chunk = imp.leads.slice(i, i + 500).map((l) => ({ ...l, client_id: client.id, imported_at: new Date().toISOString() }));
        const { error } = await sb.from('wheeler_reports_leads').upsert(chunk, { onConflict: 'client_id,external_id' });
        if (error) throw new Error(error.message);
      }
      const unknown = Object.entries(imp.unknownLocations).map(([k, n]) => `${k} (${n})`).join(', ');
      const dates = imp.leads.length ? `${imp.leads.reduce((a, l) => (l.lead_date < a ? l.lead_date : a), '9999')} to ${imp.leads.reduce((a, l) => (l.lead_date > a ? l.lead_date : a), '0000')}` : '';
      return {
        rows: imp.leads.length,
        message: `${imp.leads.length} leads saved${dates ? ', ' + dates : ''}.` +
          (imp.skippedOutsideDates ? ` ${imp.skippedOutsideDates} outside the dates were skipped.` : '') +
          (unknown ? ` No store matched these locations: ${unknown}. Add them to a store's lead locations, then upload again.` : '') +
          (imp.badRows ? ` ${imp.badRows} rows had no Lead ID or date.` : ''),
      };
    });
    revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
    return { ok: true, message: res.message ?? 'Saved.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function uploadGoogleReport(slug: string, _prev: Result, form: FormData): Promise<Result> {
  const { client, sb } = await setup(slug);
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) return { ok: false, message: 'Choose the Google Ads campaign report first.' };
  try {
    const stores = await loadStores(sb, client.id);
    const rows = await readSheet({ name: file.name, buffer: await file.arrayBuffer() });
    const parsed = parseGoogleReport(rows, stores, { from: optDate(form.get('from')), to: optDate(form.get('to')) });
    const res = await logRun(sb, client.id, 'google_upload', () =>
      replaceAdStats(sb, client.id, 'google', parsed.from, parsed.to, async () => parsed.stats, { widen: false }));
    revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
    const unassigned = parsed.stats.filter((s) => !s.store_id).length;
    return { ok: true, message: `${res.rows} campaigns saved for ${parsed.from} to ${parsed.to} (any earlier Google Ads figures for those dates were replaced). ${unassigned} campaigns are shared (no single store).` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function uploadMetaReport(slug: string, _prev: Result, form: FormData): Promise<Result> {
  const { client, sb } = await setup(slug);
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) return { ok: false, message: 'Choose the Meta Ads Manager export first.' };
  try {
    const stores = await loadStores(sb, client.id);
    const rows = await readSheet({ name: file.name, buffer: await file.arrayBuffer() });
    const range = { from: optDate(form.get('from')), to: optDate(form.get('to')) };
    let parsed = parseMetaReport(rows, stores, range);
    if (parsed.withoutId) {
      // Recover campaign IDs from earlier synced rows so leads still match by ID.
      const known = new Map<string, string>();
      const since = addDays(parsed.from, -62);
      for (let i = 0; ; i += 1000) {
        const { data, error } = await sb.from('wheeler_reports_ad_stats').select('campaign_id, campaign_name')
          .eq('client_id', client.id).eq('platform', 'meta').gte('date_from', since).order('date_from').order('id').range(i, i + 999);
        if (error) throw new Error(error.message);
        for (const r of data ?? []) if (/^\d+$/.test(r.campaign_id)) known.set(String(r.campaign_name).trim().toLowerCase(), r.campaign_id);
        if (!data || data.length < 1000) break;
      }
      if (known.size) parsed = parseMetaReport(rows, stores, range, known);
    }
    const total = parsed.stats.reduce((a, s) => a + s.cost, 0);
    const campaigns = new Set(parsed.stats.map((s) => s.campaign_id)).size;
    const shared = new Set(parsed.stats.filter((s) => !s.store_id).map((s) => s.campaign_id)).size;
    const res = await logRun(sb, client.id, 'meta_upload', async () => {
      const x = await replaceAdStats(sb, client.id, 'meta', parsed.from, parsed.to, async () => parsed.stats, { widen: false });
      return {
        rows: x.rows,
        message: `${USD2(total)} across ${campaigns} campaigns saved for ${x.from} to ${x.to}. Earlier Meta figures for those dates were replaced.` +
          (shared ? ` ${shared} campaigns name no store, so their spend is split by each store's share of Facebook leads.` : ''),
      };
    });
    revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
    return { ok: true, message: res.message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

const check = ({ error }: { error: { message: string } | null }) => { if (error) throw new Error(error.message); };

/** Media spend, Facebook spend (when Meta isn't connected) and sales, per store, for one month. */
export async function saveMonthly(slug: string, _prev: Result, form: FormData): Promise<Result> {
  const { client, sb } = await setup(slug);
  const month = String(form.get('month') || '');
  if (!/^\d{4}-\d{2}-01$/.test(month)) return { ok: false, message: 'Choose a month.' };
  const end = monthEnd(month);
  const stores = await loadStores(sb, client.id);
  const val = (name: string) => { const v = String(form.get(name) ?? '').trim(); return v === '' ? null : Number(v); };
  // Only fields the user edited are written, so saving one column leaves the others alone.
  const edited = (name: string) => form.has(name) && val(name) !== val(`was_${name}`);
  // Facebook spend entered mid-month is what was spent so far, so spread it over those days only.
  const today = todayInZone(client.timezone);
  const fbEnd = today >= month && today < end ? today : end;
  const notes: string[] = [];
  try {
    for (const s of stores) {
      for (const v of [val(`media_${s.id}`), val(`fb_${s.id}`), val(`sales_${s.id}`)]) {
        if (v != null && (!Number.isFinite(v) || v < 0)) throw new Error(`Check the numbers for ${s.name}.`);
      }
    }
    const { count: synced, error: countErr } = await sb.from('wheeler_reports_ad_stats').select('id', { count: 'exact', head: true })
      .eq('client_id', client.id).eq('platform', 'meta').neq('source', 'manual').lte('date_from', end).gte('date_to', month);
    check({ error: countErr });
    if (synced && stores.some((s) => edited(`fb_${s.id}`))) {
      throw new Error('This month already has synced or uploaded Meta spend, so hand-entered Facebook spend would be counted twice.');
    }

    for (const s of stores) {
      const media = val(`media_${s.id}`), fb = val(`fb_${s.id}`), sales = val(`sales_${s.id}`);

      if (edited(`media_${s.id}`)) {
        if (media == null) check(await sb.from('wheeler_reports_media_spend').delete().eq('client_id', client.id).eq('store_id', s.id).eq('month', month));
        else check(await sb.from('wheeler_reports_media_spend').upsert({ client_id: client.id, store_id: s.id, month, amount: media }, { onConflict: 'client_id,store_id,month' }));
      }

      if (edited(`sales_${s.id}`)) {
        const monthRows = () => sb.from('wheeler_reports_sales').delete().eq('client_id', client.id).eq('store_id', s.id).gte('date_from', month).lte('date_to', end);
        if (sales == null) {
          // Clearing removes a hand-entered total; synced daily sales stay.
          const { count, error } = await sb.from('wheeler_reports_sales').delete({ count: 'exact' }).eq('client_id', client.id).eq('store_id', s.id).eq('date_from', month).eq('date_to', end);
          check({ error });
          if (!count) notes.push(`${s.name}: synced sales were kept.`);
        } else {
          check(await sb.from('wheeler_reports_sales').upsert({ client_id: client.id, store_id: s.id, date_from: month, date_to: end, units: sales }, { onConflict: 'client_id,store_id,date_from,date_to' }));
          check(await monthRows().or(`date_from.neq.${month},date_to.neq.${end}`));
        }
      }

      if (edited(`fb_${s.id}`)) {
        const manualId = 'manual-' + s.id;
        const mine = () => sb.from('wheeler_reports_ad_stats').delete().eq('client_id', client.id).eq('platform', 'meta').eq('source', 'manual').eq('store_id', s.id).gte('date_from', month).lte('date_to', end);
        if (fb != null && fb > 0) {
          check(await sb.from('wheeler_reports_ad_stats').upsert({
            client_id: client.id, platform: 'meta', date_from: month, date_to: fbEnd, campaign_id: manualId, campaign_name: `Facebook spend entered by hand (${s.name})`,
            channel: 'Facebook', campaign_group: 'Manual', store_id: s.id, cost: fb, source: 'manual', updated_at: new Date().toISOString(),
          }, { onConflict: 'client_id,platform,campaign_id,date_from,date_to' }));
          check(await mine().or(`campaign_id.neq.${manualId},date_from.neq.${month},date_to.neq.${fbEnd}`));
        } else check(await mine());
      }
    }
    revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
    return { ok: true, message: ['Saved. The report uses these figures right away.', ...notes].join(' ') };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function syncNow(slug: string, _prev: Result, form: FormData): Promise<Result> {
  const { client, sb } = await setup(slug);
  const platform = String(form.get('platform')) as Platform;
  const from = optDate(form.get('from')), to = optDate(form.get('to'));
  const res = await syncClient(sb, client, platform === 'meta' ? ['meta'] : ['google'], from && to ? { from, to } : undefined);
  revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
  return { ok: res.every((r) => r.ok), message: res.map((r) => `${r.platform === 'google' ? 'Google Ads' : 'Meta Ads'}: ${r.message}`).join(' ') };
}

/**
 * Pull website leads from Scout RV API into Media Cost (A&L only).
 * Upserts by Scout lead id, then removes GA4 synthetic leads in the same dates
 * so the report shows real website leads instead of event backfill.
 */
export async function syncScoutLeads(slug: string, _prev: Result, form: FormData): Promise<Result> {
  if (slug !== SCOUT_AL_SLUG) {
    return { ok: false, message: 'Scout API sync is only enabled for A&L RV Sales.' };
  }
  const { client, sb } = await setup(slug);
  const today = todayInZone(client.timezone);
  const from = optDate(form.get('from')) || `${today.slice(0, 7)}-01`;
  const to = optDate(form.get('to')) || today;
  const res = await syncScoutLeadsForClient(sb, client, { from, to });
  revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
  return { ok: res.ok, message: res.message };
}

/** Pull Motility sales (Scout sales API) into Media Cost sales rows (A&L only). */
export async function syncScoutSales(slug: string, _prev: Result, form: FormData): Promise<Result> {
  if (slug !== SCOUT_AL_SLUG) {
    return { ok: false, message: 'Scout sales sync is only enabled for A&L RV Sales.' };
  }
  const { client, sb } = await setup(slug);
  const today = todayInZone(client.timezone);
  const from = optDate(form.get('from')) || `${today.slice(0, 7)}-01`;
  const to = optDate(form.get('to')) || today;
  const res = await syncScoutSalesForClient(sb, client, { from, to });
  revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
  return { ok: res.ok, message: res.message };
}

/** Pull Meta account-daily spend from Wheeler warehouse into this client's ad_stats. */
export async function syncWarehouseMetaNow(slug: string, _prev: Result, form: FormData): Promise<Result> {
  const { client, sb } = await setup(slug);
  const from = optDate(form.get('from'));
  const to = optDate(form.get('to'));
  const res = await syncWarehouseMeta(sb, client, from && to ? { from, to } : undefined);
  revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
  return { ok: res.ok, message: res.message };
}

/** Fetch warehouse Meta / Google / GA4 into local smart_warehouse_* clone tables. */
export async function syncWarehouseClonesNow(slug: string, _prev: Result, form: FormData): Promise<Result> {
  const { client, sb } = await setup(slug);
  const today = todayInZone(client.timezone);
  const from = optDate(form.get('from')) || `${today.slice(0, 7)}-01`;
  const to = optDate(form.get('to')) || today;
  const kinds = (['meta', 'google', 'ga4'] as WarehouseCloneKind[]).filter((k) => form.get(k) === 'on' || form.get(k) === '1' || form.get(`kind_${k}`) === 'on');
  const selected = kinds.length ? kinds : (['meta', 'google', 'ga4'] as WarehouseCloneKind[]);
  const res = await syncWarehouseClonesForClient(sb, client, selected, { from, to });
  revalidatePath(`/dashboard/wheeler-reports/c/${slug}`, 'layout');
  return { ok: res.ok, message: res.message };
}
