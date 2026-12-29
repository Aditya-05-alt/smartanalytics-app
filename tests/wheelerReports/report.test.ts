import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { buildReport, uniqueLeadsByPerson } from '@/lib/wheelerReports/report';
import { parseLeadExport } from '@/lib/wheelerReports/leadImport';
import { parseGoogleReport, readSheet } from '@/lib/wheelerReports/googleReportImport';
import type { AdStat, Lead, OtherCost } from '@/lib/wheelerReports/types';
import { AL_STORES, storeId } from './helpers';

const base = { stores: AL_STORES, leads: [] as Lead[], ads: [] as AdStat[], media: [], sales: [], other: [] as OtherCost[] };
const ad = (p: Partial<AdStat>): AdStat => ({
  platform: 'google', date_from: '2026-11-01', date_to: '2026-11-15', campaign_id: '1', campaign_name: 'x', channel: 'Search',
  campaign_group: 'Search | Brand', store_id: 's1', cost: 150, impressions: 1500, clicks: 150, search_impression_share: 0.5,
  platform_leads: null, source: 'upload', ...p,
});
const lead = (p: Partial<Lead>): Lead => ({ external_id: Math.random().toString(36), store_id: 's1', lead_date: '2026-11-03', source: 'google', medium: 'cpc', campaign: '1', lead_type: 'unlock_price', form: 'Price Unlock', ...p });

describe('uniqueLeadsByPerson', () => {
  it('keeps one lead per person_hash (earliest date)', () => {
    const rows = [
      lead({ external_id: 'b', person_hash: 'p1', lead_date: '2026-11-05', form: 'Payment Calculator' }),
      lead({ external_id: 'a', person_hash: 'p1', lead_date: '2026-11-03', form: 'Price Unlock' }),
      lead({ external_id: 'c', person_hash: 'p2', lead_date: '2026-11-04', form: 'Contact Form' }),
    ];
    const u = uniqueLeadsByPerson(rows);
    expect(u).toHaveLength(2);
    expect(u.find((x) => x.person_hash === 'p1')).toMatchObject({ external_id: 'a', form: 'Price Unlock' });
  });
});

describe('buildReport (synthetic)', () => {
  it('counts unique people not duplicate form fills', () => {
    const r = buildReport({
      ...base,
      from: '2026-11-01',
      to: '2026-11-30',
      leads: [
        lead({ external_id: '1', person_hash: 'same', form: 'Price Unlock', lead_date: '2026-11-02' }),
        lead({ external_id: '2', person_hash: 'same', form: 'Payment Calculator', lead_date: '2026-11-10' }),
        lead({ external_id: '3', person_hash: 'other', form: 'Contact Form', lead_date: '2026-11-05' }),
      ],
    });
    expect(r.kpis.leads).toBe(2);
    expect(r.leadsByForm.find((x) => x.form === 'All forms')?.leads).toBe(2);
    expect(r.leadsByForm.find((x) => x.form === 'Price Unlock')?.leads).toBe(1);
    expect(r.leadsByForm.find((x) => x.form === 'Payment Calculator')).toBeUndefined();
  });
  it('can count all form fills when uniquePeople is false', () => {
    const r = buildReport({
      ...base,
      from: '2026-11-01',
      to: '2026-11-30',
      uniquePeople: false,
      leads: [
        lead({ external_id: '1', person_hash: 'same', form: 'Price Unlock', lead_date: '2026-11-02' }),
        lead({ external_id: '2', person_hash: 'same', form: 'Payment Calculator', lead_date: '2026-11-10' }),
      ],
    });
    expect(r.kpis.leads).toBe(2);
    expect(r.leadsByForm.find((x) => x.form === 'Payment Calculator')?.leads).toBe(1);
  });
  it('spreads a period over its days and adds other costs', () => {
    const r = buildReport({ ...base, from: '2026-11-01', to: '2026-11-05', ads: [ad({})], leads: [lead({}), lead({ source: '(direct)', medium: '(none)' })],
      other: [{ store_id: 's1', month: '2026-11-01', head: 'Billboard', amount: 300 }] });
    expect(r.kpis.google_spend).toBeCloseTo(50);         // 150 × 5/15
    expect(r.kpis.total_spend).toBeCloseTo(50 + 50);     // + 300 × 5/30
    expect(r.kpis.leads).toBe(2);
    expect(r.kpis.google_leads).toBe(1);
    expect(r.leadsByStore.find((x) => x.store === 'Jackson, TN')?.direct).toBe(1);
    expect(r.otherByHead[0]).toMatchObject({ head: 'Billboard', entries: 1 });
  });
  it('uses media spend for a month when entered', () => {
    const r = buildReport({ ...base, from: '2026-10-01', to: '2026-10-31', ads: [ad({ date_from: '2026-10-01', date_to: '2026-10-31' })],
      media: [{ store_id: 's1', month: '2026-10-01', amount: 1000 }] });
    expect(r.kpis.total_spend).toBeCloseTo(1000);
    expect(r.basis).toEqual([{ month: '2026-10-01', kind: 'media' }]);
  });
  it('puts shared campaigns and their leads in their own row', () => {
    const r = buildReport({ ...base, from: '2026-11-01', to: '2026-11-15', ads: [ad({ campaign_id: '9', store_id: null })], leads: [lead({ campaign: '9' })] });
    expect(r.googleByStore.find((x) => x.store.startsWith('All locations'))).toMatchObject({ leads: 1 });
  });
  it('attaches paid website leads to warehouse Meta account spend on Facebook by campaign', () => {
    const r = buildReport({
      ...base,
      from: '2026-11-01',
      to: '2026-11-30',
      ads: [
        ad({
          platform: 'meta',
          campaign_id: 'wh-acct-972140550428384',
          campaign_name: 'Meta account 972140550428384',
          channel: 'Facebook',
          campaign_group: 'Warehouse',
          store_id: null,
          cost: 7500,
          impressions: 1000,
          clicks: 100,
          search_impression_share: null,
          source: 'api',
          date_from: '2026-11-01',
          date_to: '2026-11-30',
        }),
      ],
      leads: [
        lead({ source: 'facebook', medium: 'cpc', campaign: '120249007369030186', lead_type: 'unlock_price' }),
        lead({ source: 'facebook', medium: 'cpc', campaign: '120249006983470186', lead_type: 'financing' }),
        lead({ source: 'facebook', medium: 'referral', campaign: '', lead_type: 'contact_form' }),
      ],
    });
    const acct = r.metaByCampaign.find((x) => String(x.campaign).startsWith('Meta account'));
    const referral = r.metaByCampaign.find((x) => x.campaign === 'facebook.com referral');
    const orphanCamp = r.metaByCampaign.find((x) => String(x.campaign).includes('120249007369030186'));
    expect(acct).toMatchObject({ leads: 2, spend: 7500 });
    expect(acct?.cost_per_lead).toBeCloseTo(3750);
    expect(acct?.link_campaign).toBeNull();
    expect(referral).toMatchObject({ leads: 1, spend: null });
    expect(orphanCamp).toBeUndefined();
  });
  it('matches Scout Facebook leads onto Meta campaign-daily spend by campaign id', () => {
    const r = buildReport({
      ...base,
      from: '2026-10-01',
      to: '2026-10-31',
      ads: [
        ad({
          platform: 'meta',
          campaign_id: '120248547360460186',
          campaign_name: 'A&L Greenville - Video',
          channel: 'Facebook',
          campaign_group: 'Warehouse',
          store_id: 's1',
          cost: 300,
          impressions: 1000,
          clicks: 40,
          search_impression_share: null,
          platform_leads: 99,
          source: 'api',
          date_from: '2026-10-01',
          date_to: '2026-10-31',
        }),
        ad({
          platform: 'meta',
          campaign_id: '120248547409020186',
          campaign_name: 'A&L Richmond - Branding',
          channel: 'Facebook',
          campaign_group: 'Warehouse',
          store_id: 's2',
          cost: 200,
          impressions: 800,
          clicks: 20,
          search_impression_share: null,
          platform_leads: 50,
          source: 'api',
          date_from: '2026-10-01',
          date_to: '2026-10-31',
        }),
      ],
      leads: [
        lead({ source: 'facebook', medium: 'cpc', campaign: '120248547360460186', lead_type: 'unlock_price', lead_date: '2026-10-03' }),
        lead({ source: 'facebook', medium: 'cpc', campaign: '120248547360460186', lead_type: 'financing', lead_date: '2026-10-03' }),
        lead({ source: 'facebook', medium: 'cpc', campaign: '120248547409020186', lead_type: 'contact_form', lead_date: '2026-10-03' }),
        lead({ source: 'facebook', medium: 'referral', campaign: '', lead_type: 'contact_form', lead_date: '2026-10-03' }),
      ],
    });
    const greenville = r.metaByCampaign.find((x) => x.campaign === 'A&L Greenville - Video');
    const richmond = r.metaByCampaign.find((x) => x.campaign === 'A&L Richmond - Branding');
    const all = r.metaByCampaign.find((x) => x.campaign === 'All Facebook');
    expect(greenville).toMatchObject({ leads: 2, spend: 300, price_unlock: 1, payment_calc: 1 });
    expect(richmond).toMatchObject({ leads: 1, spend: 200, other_forms: 1 });
    expect(greenville?.cost_per_lead).toBeCloseTo(150);
    expect(greenville?.link_campaign).toBe('A&L Greenville - Video');
    expect(richmond?.link_campaign).toBe('A&L Richmond - Branding');
    expect(all).toMatchObject({ leads: 4, spend: 500 });
    // Scout website leads win over Meta platform_leads on ad rows.
    expect(r.kpis.meta_leads).toBe(4);
    expect(r.kpis.meta_cpl).toBeCloseTo(125);
  });
  it('allocates account-level Meta spend across stores by Facebook lead share', () => {
    const r = buildReport({
      ...base,
      from: '2026-11-01',
      to: '2026-11-30',
      ads: [
        ad({
          platform: 'meta',
          campaign_id: 'wh-acct-1',
          campaign_name: 'Meta account 1',
          channel: 'Facebook',
          campaign_group: 'Warehouse',
          store_id: null,
          cost: 270,
          search_impression_share: null,
          source: 'api',
          date_from: '2026-11-01',
          date_to: '2026-11-30',
        }),
      ],
      leads: [
        lead({ store_id: 's1', source: 'facebook', medium: 'cpc', campaign: '' }),
        lead({ store_id: 's1', source: 'facebook', medium: 'cpc', campaign: '' }),
        lead({ store_id: 's2', source: 'facebook', medium: 'paid', campaign: '' }),
      ],
    });
    const jackson = r.metaByStore.find((x) => x.store === 'Jackson, TN');
    const columbia = r.metaByStore.find((x) => x.store === 'Columbia, TN');
    const shared = r.metaByStore.find((x) => x.store.startsWith('All locations'));
    const all = r.metaByStore.find((x) => x.store === 'All stores');
    expect(jackson).toMatchObject({ leads: 2, spend: 180 });
    expect(columbia).toMatchObject({ leads: 1, spend: 90 });
    expect(shared).toBeUndefined();
    expect(all).toMatchObject({ leads: 3, spend: 270 });
    expect(jackson?.cost_per_lead).toBeCloseTo(90);
  });
  it('attributes Google and Facebook spend on By channels and sums them on All channels', () => {
    const r = buildReport({
      ...base,
      from: '2026-11-01',
      to: '2026-11-15',
      ads: [
        ad({ cost: 150 }),
        ad({
          platform: 'meta', campaign_id: 'm1', campaign_name: 'FB', channel: 'Facebook',
          campaign_group: 'Manual', cost: 90, search_impression_share: null, source: 'manual',
        }),
      ],
      leads: [
        lead({}),
        lead({ source: 'facebook', medium: 'cpc', campaign: 'm1' }),
        lead({ source: '(direct)', medium: '(none)' }),
      ],
    });
    const googleRow = r.leadsByChannel.find((x) => x.source_key === 'google_ads');
    const fbRow = r.leadsByChannel.find((x) => x.source_key === 'facebook');
    const allRow = r.leadsByChannel.find((x) => x.source_key === 'all');
    expect(googleRow?.spend).toBeCloseTo(150);
    expect(fbRow?.spend).toBeCloseTo(90);
    expect(allRow?.spend).toBeCloseTo(240);
    expect(allRow?.leads).toBe(3);
  });
});

// Checks against the October and November figures of the original dashboard,
// when the real files are available (they hold client data, so they aren't in the repo):
//   FIXTURE_DIR=/path/to/files npm test
const dir = process.env.FIXTURE_DIR;
describe.skipIf(!dir)('buildReport (A&L real data)', () => {
  if (!dir) { it.skip('needs FIXTURE_DIR', () => {}); return; }
  const read = (f: string) => fs.readFileSync(path.join(dir!, f), 'utf8');
  const oct = Papa.parse<Record<string, string>>(read('oct_leads.csv'), { header: true, skipEmptyLines: true }).data;
  const octLeads: Lead[] = oct.map((l) => {
    const [source, medium] = l.source_medium.split(' / ');
    return { external_id: l.lead, store_id: storeId(l.store), lead_date: l.date, source, medium, campaign: l.campaign, lead_type: l.lead_type, form: l.form };
  });
  const octGoogle: AdStat[] = Papa.parse<Record<string, string>>(read('oct_google.csv'), { header: true, skipEmptyLines: true }).data.map((c) => ad({
    date_from: '2026-10-01', date_to: '2026-10-31', campaign_id: c.campaign_id, campaign_name: c.campaign, channel: c.campaign_type,
    campaign_group: c.group, store_id: c.store.startsWith('All locations') ? null : storeId(c.store), cost: +c.cost, impressions: +c.impressions,
    clicks: +c.clicks, search_impression_share: c.search_is ? +c.search_is : null,
  }));
  const media = [8791.30, 4835.96, 5533.57, 5983.64, 6382.75, 6645.65, 6886.45, 4981.09].map((amount, i) => ({
    store_id: storeId(['Christiana / Murfreesboro, TN', 'Columbia, TN', 'Greenville / Chocowinity, NC', 'Jackson, TN', 'Johnson City, TN', 'Lake Park, GA', 'Richmond, VA', 'Sevierville, TN'][i])!, month: '2026-10-01', amount,
  }));
  const fb = [1871.97, 1128.78, 1160.95, 1297.07, 1446.08, 1306.33, 1268.28, 1162.77].map((cost, i) => ad({
    platform: 'meta', date_from: '2026-10-01', date_to: '2026-10-31', campaign_id: 'manual-' + i, channel: 'Facebook', campaign_group: 'Manual', search_impression_share: null,
    store_id: storeId(['Christiana / Murfreesboro, TN', 'Columbia, TN', 'Greenville / Chocowinity, NC', 'Jackson, TN', 'Johnson City, TN', 'Lake Park, GA', 'Richmond, VA', 'Sevierville, TN'][i]), cost,
  }));
  const other: OtherCost[] = [
    ['Christiana / Murfreesboro, TN', 'All Other Wheeler Fees', 2722.5], ['Columbia, TN', 'All Other Wheeler Fees', 1922.5], ['Greenville / Chocowinity, NC', 'All Other Wheeler Fees', 1922.5],
    ['Johnson City, TN', 'All Other Wheeler Fees', 1922.5], ['Lake Park, GA', 'All Other Wheeler Fees', 1922.5], ['Richmond, VA', 'All Other Wheeler Fees', 1922.5],
    ['Sevierville, TN', 'All Other Wheeler Fees', 1922.5], ['Jackson, TN', 'All Other Wheeler Fees', 1922.5], ['Richmond, VA', 'Streaming Video', 1700], ['Columbia, TN', 'Billboard', 500],
  ].map(([s, head, amount]) => ({ store_id: storeId(s as string), month: '2026-10-01', head: head as string, amount: amount as number }));

  it('October matches the original dashboard', () => {
    const r = buildReport({ ...base, from: '2026-10-01', to: '2026-10-31', leads: octLeads, ads: [...octGoogle, ...fb], media, other });
    expect(r.kpis.total_spend).toBeCloseTo(68420.41, 1);
    expect(r.kpis.leads).toBe(997);
    expect(r.kpis.google_spend).toBeCloseTo(37198.97, 1);
    expect(r.kpis.google_leads).toBe(371);
    expect(r.kpis.meta_spend).toBeCloseTo(10642.23, 1);
    expect(r.kpis.meta_leads).toBe(45);
    expect(r.leadsByStore.find((x) => x.store === 'Jackson, TN')?.total_spend).toBeCloseTo(7906.14, 1);
    expect(r.otherByHead[0]).toMatchObject({ head: 'All Other Wheeler Fees', entries: 8 });
    expect(r.googleByGroup.find((g) => g.group === 'All campaigns')?.campaigns).toBe(95);
  });

  it('November 1–15 imports the raw files and matches', async () => {
    const imp = parseLeadExport(read('nov_leads_raw.csv'), AL_STORES, 'America/New_York', { from: '2026-11-01', to: '2026-11-15' });
    expect(imp.leads.length).toBe(284);
    expect(imp.skippedOutsideDates).toBe(13);
    expect(imp.unknownLocations).toEqual({});
    const buf = fs.readFileSync(path.join(dir!, 'nov_google.xlsx'));
    const rows = await readSheet({ name: 'nov_google.xlsx', buffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer });
    const g = parseGoogleReport(rows, AL_STORES);
    expect(g.from).toBe('2026-11-01');
    expect(g.to).toBe('2026-11-15');
    expect(g.stats.filter((s) => s.cost > 0).length).toBe(86); // plus 2 with impressions but no cost
    const r = buildReport({ ...base, from: '2026-11-01', to: '2026-11-15', leads: imp.leads, ads: g.stats });
    expect(r.kpis.total_spend).toBeCloseTo(14224.94, 1);
    expect(r.kpis.leads).toBe(284);
    expect(r.kpis.google_leads).toBe(97);
    expect(r.googleByStore.find((x) => x.store === 'Jackson, TN')?.spend).toBeCloseTo(1960.48, 1);
    expect(r.googleByLocation.find((x) => x.location === 'Jackson, TN')?.cost).toBeCloseTo(1960.48, 1);
    expect(r.googleByLocation.find((x) => x.location === 'All locations')?.leads).toBe(97);
    // Brand is split location-wise (Search | Brand | TN Jackson, …) — sum still 30.
    expect(
      r.googleByGroup.filter((x) => x.group === 'Search | Brand' || x.group.startsWith('Search | Brand |'))
        .reduce((n, x) => n + x.leads, 0),
    ).toBe(30);
    expect(r.leadsByForm.find((x) => x.form === 'Price Unlock')?.leads).toBe(121);
    // first week only: Google cost is 7/15 of the period
    const w = buildReport({ ...base, from: '2026-11-01', to: '2026-11-07', leads: imp.leads, ads: g.stats });
    expect(w.kpis.google_spend).toBeCloseTo(14224.94 * 7 / 15, 1);
  });
});
