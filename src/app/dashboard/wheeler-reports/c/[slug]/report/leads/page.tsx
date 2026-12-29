import LeadsClient, { type LeadRow } from '@/components/dashboard/wheeler-reports/LeadsClient';
import { requireClient } from '@/lib/wheelerReports/auth';
import { loadKnownMetaCampaigns, loadLeadsPageRows } from '@/lib/wheelerReports/data';
import { filterRowsByLocation, parseLocationParam } from '@/lib/wheelerReports/filterByLocation';
import { metaCampaigns, metaMatcher } from '@/lib/wheelerReports/metaCampaigns';
import { channelFor, googleGroupFor, SHARED_LABEL } from '@/lib/wheelerReports/campaigns';
import { formGroup, isGoogleAds, isMeta, sourceBucket, type SourceKey, SOURCE_COLUMNS } from '@/lib/wheelerReports/leadSources';
import { isISODate, monthEnd, monthStart, rangeLabel, todayInZone } from '@/lib/wheelerReports/dates';
import { scopedCoverage, uniqueLeadsByPerson } from '@/lib/wheelerReports/report';
import { userClient } from '@/lib/wheelerReports/supabase/server';
import type { AdStat, Lead } from '@/lib/wheelerReports/types';

type SP = Promise<{
  from?: string;
  to?: string;
  store?: string;
  channel?: string;
  source?: string;
  campaign?: string;
  ckey?: string;
  location?: string;
  group?: string;
  unique?: string;
}>;

const CHANNELS = {
  facebook: { label: 'Facebook', match: isMeta },
  google: { label: 'Google Ads', match: isGoogleAds },
  all: { label: 'All sources', match: () => true },
} as const;

type ChannelKey = keyof typeof CHANNELS;

const SOURCE_LABEL: Record<string, string> = Object.fromEntries(SOURCE_COLUMNS.map((c) => [c.key, c.label]));

function resolveGoogleAd(campaign: string, google: AdStat[]) {
  const raw = campaign.trim();
  if (!raw) return null;
  const byId = google.find((a) => a.campaign_id === raw);
  if (byId) return byId;
  const low = raw.toLowerCase();
  return google.find((a) => a.campaign_name.toLowerCase() === low) ?? null;
}

function groupForLead(campaign: string, google: AdStat[]) {
  const ad = resolveGoogleAd(campaign, google);
  if (ad) return googleGroupFor(ad.campaign_name, ad.channel || channelFor(ad.campaign_name));
  const raw = campaign.trim();
  if (raw.includes('|')) return googleGroupFor(raw, channelFor(raw));
  return null;
}

function campaignLabelOf(l: Lead, campaignNameById: Map<string, string>) {
  const camp = (l.campaign || '').trim();
  return (camp && campaignNameById.get(camp)) || camp || '';
}

export default async function ReportLeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: SP;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { client } = await requireClient(slug);

  const latest = todayInZone(client.timezone);
  const defaultMonth = monthStart(latest);
  const defaultTo = monthEnd(defaultMonth) <= latest ? monthEnd(defaultMonth) : latest;
  let from = isISODate(sp.from) ? sp.from! : defaultMonth;
  let to = isISODate(sp.to) ? sp.to! : defaultTo;
  if (from > to) [from, to] = [to, from];

  const store = (sp.store || '').trim();
  const channelKey = (sp.channel && sp.channel in CHANNELS ? sp.channel : 'all') as ChannelKey;
  const channel = CHANNELS[channelKey];
  const sourceKey = (sp.source || '').trim() as SourceKey | '';
  const campaign = (sp.campaign || '').trim();
  const group = (sp.group || '').trim();

  const uniquePeople = sp.unique !== '0';
  const reportQ = new URLSearchParams({ from, to, unique: uniquePeople ? '1' : '0' });

  const sb = await userClient();
  const loaded = await loadLeadsPageRows(sb, client.id, from, to);
  const stores = loaded.stores;
  const ads = loaded.ads;
  // Match report tables: unique people vs every form fill.
  // Campaign rows of "Facebook by campaign": rebuild the same grouping the report used.
  const ckey = channelKey === 'facebook' ? (sp.ckey || '').trim() : '';
  let pool = loaded.leads;
  if (ckey) {
    const locs = parseLocationParam(sp.location, stores.map((s) => s.name));
    const scoped = filterRowsByLocation({ ...loaded, media: [], sales: [], other: [] }, locs);
    const coverage = scopedCoverage(ads, scoped.ads, from, to).meta;
    const match = metaMatcher(metaCampaigns(scoped.ads.filter((a) => a.platform === 'meta'), from, to, (id) => stores.find((s) => s.id === id)?.name), coverage);
    const fb = scoped.leads.filter(isMeta);
    pool = (uniquePeople ? uniqueLeadsByPerson(fb) : fb).filter((l) => match(l) === ckey);
  }
  const leads = uniquePeople ? uniqueLeadsByPerson(pool) : pool;
  const nameOf = (id: string | null) => stores.find((s) => s.id === id)?.name ?? SHARED_LABEL;
  const google = ads.filter((a) => a.platform === 'google');

  const campaignNameById = new Map<string, string>();
  for (const a of ads) {
    if (!a.campaign_id || !a.campaign_name) continue;
    if (!campaignNameById.has(a.campaign_id)) campaignNameById.set(a.campaign_id, a.campaign_name);
  }
  if (channelKey === 'facebook') {
    for (const [id, name] of Object.entries(await loadKnownMetaCampaigns(sb, client.id, leads, ads))) campaignNameById.set(id, name);
  }

  // Server applies context filters from the report (channel/store/source/campaign/group).
  // Form / Medium / Type stay client-side for instant filtering.
  const base = leads
    .filter(channel.match)
    .filter((l) => {
      if (ckey || !store || store === 'All stores') return true;
      return nameOf(l.store_id) === store;
    })
    .filter((l) => !sourceKey || sourceBucket(l) === sourceKey)
    .filter((l) => {
      if (ckey || !campaign || campaign === 'All Facebook') return true;
      const label = campaignLabelOf(l, campaignNameById);
      return label === campaign || l.campaign === campaign;
    })
    .filter((l) => {
      if (!group || group === 'All campaigns') return true;
      return groupForLead(l.campaign, google) === group;
    })
    .sort((a, b) => (a.lead_date < b.lead_date ? 1 : a.lead_date > b.lead_date ? -1 : 0));

  const rows: LeadRow[] = base.map((l) => {
    const camp = (l.campaign || '').trim();
    const campaignLabel = (camp && campaignNameById.get(camp)) || camp || '—';
    return {
      date: l.lead_date,
      store: nameOf(l.store_id),
      form: l.form || '—',
      formGroup: formGroup(l.form),
      source: l.source || '—',
      medium: (l.medium || '').trim() || '—',
      campaign: campaignLabel,
      type: l.lead_type || '—',
    };
  });

  const formOptions = [...new Set(rows.map((r) => r.formGroup))]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
    .map((v) => ({ value: v, label: v }));

  const mediumOptions = [...new Set(rows.map((r) => r.medium).filter((m) => m && m !== '—'))]
    .sort((a, b) => a.localeCompare(b))
    .map((v) => ({ value: v, label: v }));

  const contextBits = [
    channel.label,
    store || null,
    sourceKey ? (SOURCE_LABEL[sourceKey] || sourceKey) : null,
    campaign && campaign !== 'All Facebook' ? campaign : null,
    group && group !== 'All campaigns' ? group : null,
  ].filter(Boolean) as string[];

  const keep: Record<string, string> = {};
  if (channelKey !== 'all') keep.channel = channelKey;
  if (store) keep.store = store;
  if (sourceKey) keep.source = sourceKey;
  if (campaign) keep.campaign = campaign;
  if (ckey) {
    keep.ckey = ckey;
    if (sp.location) { keep.location = sp.location; reportQ.set('location', sp.location); }
  }
  if (group) keep.group = group;
  const reportHref = `/dashboard/wheeler-reports/c/${slug}/report?${reportQ}`;
  keep.unique = uniquePeople ? '1' : '0';
  if (uniquePeople) contextBits.push('Unique leads');
  else contextBits.push('All form fills');

  return (
    <LeadsClient
      slug={slug}
      clientName={client.name}
      reportHref={reportHref}
      from={from}
      to={to}
      rangeText={rangeLabel(from, to)}
      contextBits={contextBits}
      keep={keep}
      rows={rows}
      formOptions={formOptions}
      mediumOptions={mediumOptions}
      maxDate={latest}
    />
  );
}
