'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import CalendarRangePicker, {
  rangePickerValueFromISO,
  resolveRangePickerValue,
} from '@/components/dashboard/CalendarRangePicker';
import Table, { Card } from './Table';
import ReportNavLink from './ReportNavLink';
import { USD } from '@/lib/wheelerReports/format';

export type SaleRow = {
  date: string;
  store: string;
  deal_number: string;
  condition: string;
  stock: string;
  unit: string;
  price: number | null;
  sales_rep: string;
  dms_source: string;
  match: string;
};

type Props = {
  slug: string;
  clientName: string;
  reportHref: string;
  from: string;
  to: string;
  rangeText: string;
  contextBits: string[];
  keep: Record<string, string>;
  rows: SaleRow[];
  maxDate?: string;
  errorMessage?: string | null;
  initialDmsSource?: string;
  initialMatch?: string;
};

function optionValues(rows: SaleRow[], key: 'dms_source' | 'match') {
  return [...new Set(rows.map((r) => r[key]).filter(Boolean))]
    .sort((a, b) => {
      if (a === '(blank)') return 1;
      if (b === '(blank)') return -1;
      return a.localeCompare(b);
    });
}

export default function SalesClient({
  slug,
  clientName,
  reportHref,
  from,
  to,
  rangeText,
  contextBits,
  keep,
  rows,
  maxDate,
  errorMessage,
  initialDmsSource = '',
  initialMatch = '',
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [dates, setDates] = useState({ from, to });
  const [dmsSource, setDmsSource] = useState(initialDmsSource);
  const [match, setMatch] = useState(initialMatch);

  useEffect(() => {
    setDates({ from, to });
    setDmsSource(initialDmsSource);
    setMatch(initialMatch);
  }, [from, to, rows, initialDmsSource, initialMatch]);

  const pickerValue = useMemo(
    () => rangePickerValueFromISO(dates.from, dates.to) || { start: dates.from, end: dates.to, preset: 'custom' },
    [dates.from, dates.to],
  );

  const dmsOptions = useMemo(() => optionValues(rows, 'dms_source'), [rows]);
  const matchOptions = useMemo(() => optionValues(rows, 'match'), [rows]);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (dmsSource && r.dms_source !== dmsSource) return false;
      if (match && r.match !== match) return false;
      return true;
    });
  }, [rows, dmsSource, match]);

  const bits = [
    ...contextBits,
    dmsSource || null,
    match || null,
    rangeText,
    `${filtered.length} sale${filtered.length === 1 ? '' : 's'}`,
  ].filter(Boolean);

  const hrefForDates = (f: string, t: string) => {
    const q = new URLSearchParams({ from: f, to: t });
    for (const [k, v] of Object.entries(keep)) if (v) q.set(k, v);
    // DMS / Match stay client-only — no round-trip for those.
    return `/dashboard/wheeler-reports/c/${slug}/report/sales?${q}`;
  };

  const onRangeChange = (next: string | { start: string; end: string; preset?: string }) => {
    const resolved = resolveRangePickerValue(next);
    if (!resolved?.start || !resolved?.end) return;
    let f = resolved.start;
    let t = resolved.end;
    if (f > t) [f, t] = [t, f];
    if (f === dates.from && t === dates.to) return;
    setDates({ from: f, to: t });
    startTransition(() => {
      router.replace(hrefForDates(f, t));
    });
  };

  return (
    <main className="wrap wr-leads-page">
      <header className="head">
        <div>
          <h1>{clientName} | Sales</h1>
          <p className="sub">{bits.join(' · ')}</p>
        </div>
        <ReportNavLink className="btn ghost" href={reportHref}>← Back to report</ReportNavLink>
      </header>

      <section className={'controls' + (pending ? ' is-pending' : '')} aria-label="Sales filters" aria-busy={pending || undefined}>
        <div className="row wr-filter-row wr-leads-filters">
          <div className="field wr-date-field">
            <span>Date range</span>
            <CalendarRangePicker
              value={pickerValue}
              onChange={onRangeChange}
              maxDate={maxDate || undefined}
            />
          </div>
          <div className="field">
            <span>DMS source</span>
            <select value={dmsSource} onChange={(e) => setDmsSource(e.target.value)} aria-label="Filter by DMS source">
              <option value="">All DMS sources</option>
              {dmsOptions.map((v) => (
                <option key={v} value={v}>{v}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <span>Match</span>
            <select value={match} onChange={(e) => setMatch(e.target.value)} aria-label="Filter by match status">
              <option value="">All matches</option>
              {matchOptions.map((v) => (
                <option key={v} value={v}>{v}</option>
              ))}
            </select>
          </div>
          {(dmsSource || match) && (
            <div className="field wr-leads-clear">
              <span>&nbsp;</span>
              <button type="button" className="btn ghost" onClick={() => { setDmsSource(''); setMatch(''); }}>
                Clear filters
              </button>
            </div>
          )}
        </div>
      </section>

      {errorMessage && <p className="msg-warn" role="status">{errorMessage}</p>}

      <div className="wr-leads-table-wrap">
        {pending && (
          <div className="adc-table-overlay wr-loading-overlay" role="status" aria-live="polite" aria-busy="true" aria-label="Loading">
            <div className="adc-table-loader">
              <span className="adc-table-spinner" aria-hidden />
              <span className="adc-table-loader-text">Loading…</span>
            </div>
          </div>
        )}
        <Card id="sales-list" title="Sales" sub={bits.slice(0, -1).join(' · ') || 'All'} wide>
          <Table
            rows={filtered}
            empty="No Scout Motility sales for this filter and date range."
            bodyScrollRows={18}
            cols={[
              { key: 'date', label: 'Contract date', left: true },
              { key: 'store', label: 'Store', left: true },
              { key: 'deal_number', label: 'Deal #', left: true },
              { key: 'condition', label: 'New/Used', left: true },
              { key: 'stock', label: 'Stock', left: true },
              { key: 'unit', label: 'Unit', left: true },
              {
                key: 'price',
                label: 'Sale price',
                fmt: (v) => (v == null || v === '' ? '—' : USD(v as number)),
              },
              { key: 'sales_rep', label: 'Sales rep', left: true },
              { key: 'dms_source', label: 'DMS source', left: true },
              { key: 'match', label: 'Match', left: true },
            ]}
          />
        </Card>
      </div>
    </main>
  );
}
