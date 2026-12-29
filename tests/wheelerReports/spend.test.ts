import { describe, expect, it } from 'vitest';
import { adCoverage, buildReport, scopedCoverage } from '@/lib/wheelerReports/report';
import { parseMetaReport } from '@/lib/wheelerReports/metaReportImport';
import { checkCost, findCostIssues } from '@/lib/wheelerReports/costChecks';
import { dayRuns, spendCoverage } from '@/lib/wheelerReports/spendCoverage';
import type { AdStat, Lead, OtherCost } from '@/lib/wheelerReports/types';
import { AL_STORES } from './helpers';

const base = { stores: AL_STORES, leads: [] as Lead[], ads: [] as AdStat[], media: [], sales: [], other: [] as OtherCost[], from: '2026-12-01', to: '2026-12-29' };
let n = 0;
const ad = (p: Partial<AdStat>): AdStat => ({
  platform: 'meta', date_from: '2026-12-01', date_to: '2026-12-31', campaign_id: '120249441819310186', campaign_name: 'A&L Jackson - Dynamic', channel: 'Facebook',
  campaign_group: 'Warehouse', store_id: 's1', cost: 310, impressions: 1000, clicks: 50, search_impression_share: null, platform_leads: null, source: 'api', ...p,
});
const lead = (p: Partial<Lead>): Lead => ({ external_id: String(++n), store_id: 's1', lead_date: '2026-12-10', source: 'facebook', medium: 'cpc', campaign: '120249441819310186', lead_type: 'unlock_price', form: 'Price Unlock', ...p });

describe('missing spend', () => {
  it('shows unknown spend as empty in every table', () => {
    const r = buildReport({ ...base, leads: [lead({}), lead({ campaign: '120245876775810186' }), lead({ source: 'google', campaign: '' })], knownCampaigns: { '120245876775810186': 'A&L Richmond - Dynamic' } });
    expect(r.kpis.meta_spend).toBeNull();
    expect(r.coverage.spend).toBe(false);
    for (const row of [...r.metaByStore, ...r.googleByStore]) expect(row).toMatchObject({ spend: null, cost_per_lead: null });
    for (const row of r.metaByCampaign) expect(row).toMatchObject({ spend: null, cost_per_lead: null, impressions: null, clicks: null });
    expect(r.metaByCampaign.map((c) => c.campaign)).toEqual(expect.arrayContaining(['Meta campaign 120249441819310186 (Jackson, TN)', 'A&L Richmond - Dynamic']));
    expect(r.metaByCampaign.find((c) => c.campaign === 'A&L Richmond - Dynamic')?.link_key).toBe('utm:120245876775810186');
  });

  it('keeps a real zero for a store that did not spend when data exists', () => {
    const r = buildReport({ ...base, ads: [ad({})], leads: [lead({})] });
    expect(r.metaByStore.find((x) => x.store === 'Columbia, TN')?.spend).toBe(0);
    expect(r.metaByStore.find((x) => x.store === 'Jackson, TN')?.spend).toBeCloseTo(290);
  });

  it('treats another store’s data as coverage for a filtered report', () => {
    const all = [ad({ store_id: 's2' })];
    const r = buildReport({ ...base, stores: [AL_STORES[0]], coverage: scopedCoverage(all, [], base.from, base.to) });
    expect(r.kpis.meta_spend).toBe(0);
    const manual = [ad({ store_id: 's2', source: 'manual', campaign_id: 'manual-s2' })];
    expect(scopedCoverage(manual, [], base.from, base.to).meta).toBeNull();
  });

  it('breaks Total spend into its parts', () => {
    const r = buildReport({ ...base, ads: [ad({}), ad({ platform: 'google', campaign_id: '1', cost: 620 })], other: [{ store_id: 's1', month: '2026-12-01', head: 'Fees', amount: 3100 }] });
    expect(r.spendBreakdown.meta).toBeCloseTo(290);
    expect(r.spendBreakdown.google).toBeCloseTo(580);
    expect(r.spendBreakdown.other).toBeCloseTo(2900);
    expect(r.kpis.total_spend).toBeCloseTo(3770);
  });

  it('reports gaps and keeps leads from those days off older campaigns', () => {
    const nov = ad({ date_from: '2026-11-01', date_to: '2026-11-29', campaign_id: '120245876775810186' });
    const r = buildReport({ ...base, from: '2026-11-01', ads: [nov], leads: [lead({ campaign: '' }), lead({ campaign: '', lead_date: '2026-11-10' })] });
    expect(r.coverage.meta?.gaps).toEqual([{ from: '2026-11-30', to: '2026-12-29' }]);
    expect(r.coverage.metaLeadsInGap).toBe(1);
    expect(r.metaByCampaign.find((c) => c.campaign === 'Paid, no campaign tagged')?.leads).toBe(1);
    expect(r.metaByCampaign[0].leads).toBe(1);
  });

  it('ignores normal sync lag', () => {
    expect(adCoverage([ad({ date_to: '2026-12-27' })], base.from, base.to).meta?.gaps).toEqual([]);
    expect(spendCoverage([], base.from, base.to)).toBeNull();
    expect(dayRuns(['2026-12-03', '2026-12-01', '2026-12-02', '2026-12-05'])).toEqual([{ from: '2026-12-01', to: '2026-12-03' }, { from: '2026-12-05', to: '2026-12-05' }]);
  });
});

describe('Facebook campaign matching', () => {
  it('matches named tags and keeps unpaid or foreign leads separate', () => {
    const ads = [ad({}), ad({ campaign_id: '120249441819310999', campaign_name: 'A&L Jackson - Family Legacy Video', cost: 100 })];
    const r = buildReport({ ...base, ads, leads: [
      lead({ medium: 'Paid Video', campaign: 'Family Legacy' }),
      lead({ medium: 'referral', campaign: '' }),
      lead({ campaign: '120200000000000000' }),
    ] });
    const by = (c: string) => r.metaByCampaign.find((x) => x.campaign.startsWith(c));
    expect(by('A&L Jackson - Family Legacy')?.leads).toBe(1);
    expect(by('A&L Jackson - Dynamic')?.leads).toBe(0);
    expect(by('facebook.com referral')).toMatchObject({ leads: 1, link_key: 'none:Referral' });
    expect(by('Meta campaign 120200000000000000')?.leads).toBe(1);
  });

  it('gives hand-entered spend its own row per store', () => {
    const m = (s: string) => ad({ campaign_id: 'manual-' + s, source: 'manual', store_id: s, impressions: 0, clicks: 0 });
    const r = buildReport({ ...base, ads: [m('s1'), m('s2')], leads: [lead({})] });
    expect(r.metaByCampaign[r.metaByCampaign.length - 1]).toMatchObject({ leads: 1, impressions: null });
    expect(r.metaByCampaign.find((c) => c.link_key === 'manual-s1')).toMatchObject({ campaign: 'Facebook spend entered by hand (Jackson, TN)', leads: 1 });
    expect(r.metaByStore.find((x) => x.store === 'Richmond, VA')?.spend).toBeNull();
  });

  it('does not double count daily sales under a month total', () => {
    const r = buildReport({ ...base, to: '2026-12-31', sales: [
      { store_id: 's1', date_from: '2026-12-01', date_to: '2026-12-31', units: 5 },
      { store_id: 's1', date_from: '2026-12-04', date_to: '2026-12-04', units: 2 },
    ] });
    expect(r.kpis.sales).toBe(5);
  });
});

describe('parseMetaReport', () => {
  const head = ['Reporting starts', 'Reporting ends', 'Campaign name', 'Campaign ID', 'Amount spent (USD)', 'Impressions', 'Link clicks'];
  it('reads an Ads Manager export and drops the totals row', () => {
    const p = parseMetaReport([head,
      ['2026-12-01', '2026-12-02', null, null, '30', '300', '9'],
      ['2026-12-01', '2026-12-01', 'A&L Jackson - Dynamic', '120249441819310186', '$10.50', '1,200', '5'],
      ['2026-12-02', '2026-12-02', 'A&L Shared', null, '19.50', '100', '4'],
      ['2026-12-02', '2026-12-02', 'Idle', null, '0', '0', '0'],
    ], AL_STORES);
    expect(p).toMatchObject({ from: '2026-12-01', to: '2026-12-02', skipped: 2, withoutId: 1 });
    expect(p.stats[0]).toMatchObject({ platform: 'meta', campaign_id: '120249441819310186', store_id: 's1', cost: 10.5, impressions: 1200, clicks: 5, source: 'upload' });
    expect(p.stats[1]).toMatchObject({ campaign_id: 'name:A&L Shared', store_id: null });
  });
  it('does not trust IDs rounded by Excel and needs dates', () => {
    const rows = [['Campaign name', 'Campaign ID', 'Amount spent (USD)'], ['A&L Jackson - Dynamic', 120249441819310190, 5]];
    expect(() => parseMetaReport(rows, AL_STORES)).toThrow(/dates/);
    const range = { from: '2026-12-01', to: '2026-12-05' };
    expect(parseMetaReport(rows, AL_STORES, range).stats[0].campaign_id).toBe('name:A&L Jackson - Dynamic');
    expect(parseMetaReport(rows, AL_STORES, range, new Map([['a&l jackson - dynamic', '123456789']])).stats[0].campaign_id).toBe('123456789');
  });
});

describe('checkCost', () => {
  const c = (month: string, amount: number, id?: string): OtherCost => ({ id, store_id: 's1', month, head: 'Fees', amount });
  const history = [c('2026-10-01', 2485, 'a'), c('2026-11-01', 2485, 'b')];
  const media = [{ store_id: 's1', month: '2026-10-01', amount: 5983.64 }];
  it('flags entries that look wrong', () => {
    expect(checkCost(c('2026-12-01', 8468.64), history, media)?.kind).toBe('total_spend');
    expect(checkCost(c('2026-12-01', 7000), history, media)?.kind).toBe('high');
    expect(checkCost(c('2026-11-01', 2485), history, media)?.kind).toBe('duplicate');
    expect(checkCost(c('2026-12-01', 2600), history, media)).toBeNull();
    expect(checkCost(c('2026-12-01', 9000), [], [])).toBeNull();
  });
  it('reports a duplicated pair once', () => {
    const pair = [c('2026-12-01', 2485, 'x'), c('2026-12-01', 2485, 'y')];
    expect(findCostIssues(pair, [...history, ...pair], media)).toHaveLength(1);
  });
});
