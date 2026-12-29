import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { addDays } from '@/lib/wheelerReports/dates';
import { aggregateScoutSalesByStoreDay, fetchScoutSalesByContract, mapScoutDealsForList, type ScoutDeal } from '@/lib/wheelerReports/scoutSales';
import { planSalesWrite, scoutSalesRange, soldWindowsFor } from '@/lib/wheelerReports/scoutSalesRules';
import { authorizeCron, buildCronEmail } from '@/lib/wheelerReports/cronJob';
import { AL_STORES } from './helpers';

const deal = (p: Partial<ScoutDeal>): ScoutDeal => ({
  deal_id: 'd1', deal_number: '100', sold_date: '2026-10-20', contract_date: '2026-11-05', deal_type: '1', sold_price: 50000, store: { name: 'Jackson' }, ...p,
});
const nov = { from: '2026-11-01', to: '2026-11-30' };

describe('Scout sales', () => {
  const deals = [
    deal({}),
    deal({ deal_number: '101', condition: null, deal_type: '4' }),
    deal({ deal_number: '102', deal_type: '3' }),
    deal({ deal_number: '103', sold_price: 0 }),
    deal({ deal_number: '104', sold_date: '2026-11-28', contract_date: '2026-12-04' }),
  ];

  it('counts by contract date without deal type 3 or $0 deals', () => {
    const agg = aggregateScoutSalesByStoreDay(deals, AL_STORES, nov);
    expect(agg.rows).toEqual([{ store_id: 's1', date_from: '2026-11-05', date_to: '2026-11-05', units: 2 }]);
    expect(agg.excluded).toBe(2);
  });

  it('lists the same deals it counts', () => {
    const list = mapScoutDealsForList(deals, AL_STORES, nov);
    expect(list.map((r) => [r.deal_number, r.date])).toEqual([['100', '2026-11-05'], ['101', '2026-11-05']]);
  });

  it('fetches a gapless sold-date window around the contract dates', async () => {
    const w = soldWindowsFor(nov.from, nov.to, '2027-06-01');
    expect(w[0].from).toBe(addDays(nov.from, -240));
    expect(w[w.length - 1].to).toBe('2026-12-30');
    w.slice(1).forEach((x, i) => expect(x.from).toBe(addDays(w[i].to, 1)));
    expect(soldWindowsFor('2026-12-01', '2026-12-29', '2026-12-29').pop().to).toBe('2026-12-30');

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: { total: 1, deals: [deal({})] } })));
    const res = await fetchScoutSalesByContract({ apiKey: 'k', tenant: 't', ...nov });
    vi.unstubAllGlobals();
    expect(res.deals).toHaveLength(1);
  });

  it('refreshes 90 days on routine runs', () => {
    expect(scoutSalesRange({ from: '2026-12-26', to: '2026-12-30' })).toEqual({ from: '2026-10-02', to: '2026-12-30' });
  });

  it('protects hand-entered totals', () => {
    const manual = { id: 'm', store_id: 's1', date_from: '2026-11-01', date_to: '2026-11-30', units: 20 };
    const old = { id: 'o', store_id: 's2', date_from: '2026-11-03', date_to: '2026-11-03', units: 1 };
    const rows = [{ store_id: 's1', date_from: '2026-11-05', date_to: '2026-11-05', units: 2 }];
    const routine = planSalesWrite(rows, [manual, old], { ...nov, keepManual: true });
    expect(routine).toMatchObject({ write: [], removeIds: ['o'], unitsBefore: 1 });
    const byHand = planSalesWrite(rows, [manual, old], { ...nov, keepManual: false });
    expect(byHand).toMatchObject({ write: rows, removeIds: ['m', 'o'], unitsAfter: 2 });
    expect(planSalesWrite(rows, [manual], { from: '2026-11-02', to: nov.to, keepManual: false }).kept).toHaveLength(1);
  });
});

describe('daily cron', () => {
  const ok = { ok: true, message: 'ok' };
  const mail = { range: nov, salesRange: nov, leads: ok, sales: ok, google: ok, warehouseMeta: ok, recipients: ['a@b.c'], reportUrl: 'https://x', secs: 3 };

  it('announces the update and flags failures', () => {
    expect(buildCronEmail(mail).subject).toBe('Media Cost updated · A&L RV Sales · Nov 30');
    expect(buildCronEmail({ ...mail, warehouseMeta: { ok: false, stale: true, latest: '2026-11-20', message: 's' } }).subject)
      .toBe('Media Cost updated · A&L RV Sales · Nov 30 (no new Meta spend since Nov 20)');
    expect(buildCronEmail({ ...mail, sales: { ok: false, message: '<x>' } }).subject).toContain('needs attention');
    expect(buildCronEmail({ ...mail, warehouseMeta: { ok: false, message: 'down' } }).subject).toContain('needs attention');
  });

  it('rejects calls without valid credentials', async () => {
    const never = () => { throw new Error('no lookup expected'); };
    expect(await authorizeCron(null, never)).toBe(false);
    expect(await authorizeCron('Bearer ', never)).toBe(false);
    expect(await authorizeCron('Ticket abc', never)).toBe(false);
  });
});
