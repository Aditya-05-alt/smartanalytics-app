'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import CalendarRangePicker, {
  rangePickerValueFromISO,
  resolveRangePickerValue,
} from '@/components/dashboard/CalendarRangePicker';
import Table, { Card } from './Table';
import ReportNavLink from './ReportNavLink';

export type LeadRow = {
  date: string;
  store: string;
  form: string;
  formGroup: string;
  source: string;
  medium: string;
  campaign: string;
  type: string;
};

type Option = { value: string; label: string };

const TYPE_OPTIONS: Option[] = [
  { value: '', label: 'All types' },
  { value: 'unlock_price', label: 'Price unlock' },
  { value: 'financing', label: 'Payment calc' },
  { value: 'other', label: 'Other forms' },
];

type Props = {
  slug: string;
  clientName: string;
  reportHref: string;
  from: string;
  to: string;
  rangeText: string;
  contextBits: string[];
  keep: Record<string, string>;
  rows: LeadRow[];
  formOptions: Option[];
  mediumOptions: Option[];
  maxDate?: string;
  initialForm?: string;
  initialMedium?: string;
  initialLeadType?: string;
};

function useLoadPercent(active: boolean) {
  const [percent, setPercent] = useState(0);
  useEffect(() => {
    if (!active) {
      setPercent(100);
      return undefined;
    }
    setPercent(0);
    const timer = setInterval(() => {
      setPercent((value) => Math.min(95, value + Math.max(0.5, (95 - value) * 0.08)));
    }, 120);
    return () => clearInterval(timer);
  }, [active]);
  return Math.round(percent);
}

export default function LeadsClient({
  slug,
  clientName,
  reportHref,
  from,
  to,
  rangeText,
  contextBits,
  keep,
  rows,
  formOptions,
  mediumOptions,
  maxDate,
  initialForm = '',
  initialMedium = '',
  initialLeadType = '',
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const loadPercent = useLoadPercent(pending);
  const [form, setForm] = useState(initialForm);
  const [medium, setMedium] = useState(initialMedium);
  const [leadType, setLeadType] = useState(initialLeadType);
  const [dates, setDates] = useState({ from, to });

  useEffect(() => {
    setForm(initialForm);
    setMedium(initialMedium);
    setLeadType(initialLeadType);
    setDates({ from, to });
  }, [initialForm, initialMedium, initialLeadType, from, to, rows]);

  const pickerValue = useMemo(
    () => rangePickerValueFromISO(dates.from, dates.to) || { start: dates.from, end: dates.to, preset: 'custom' },
    [dates.from, dates.to],
  );

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (form && r.formGroup !== form) return false;
      if (medium && r.medium !== medium) return false;
      if (leadType === 'unlock_price' && r.type !== 'unlock_price') return false;
      if (leadType === 'financing' && r.type !== 'financing') return false;
      if (leadType === 'other' && (r.type === 'unlock_price' || r.type === 'financing')) return false;
      return true;
    });
  }, [rows, form, medium, leadType]);

  const typeLabel =
    leadType === 'unlock_price' ? 'Price unlock'
      : leadType === 'financing' ? 'Payment calc'
        : leadType === 'other' ? 'Other forms'
          : null;

  const bits = [
    ...contextBits,
    form || null,
    medium || null,
    typeLabel,
    rangeText,
    `${filtered.length} lead${filtered.length === 1 ? '' : 's'}`,
  ].filter(Boolean);

  const hrefForDates = (f: string, t: string) => {
    const q = new URLSearchParams({ from: f, to: t });
    for (const [k, v] of Object.entries(keep)) if (v) q.set(k, v);
    // Form/medium/type stay client-only — no round-trip for those.
    return `/dashboard/wheeler-reports/c/${slug}/report/leads?${q}`;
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
          <h1>{clientName} | Leads</h1>
          <p className="sub">{bits.join(' · ')}</p>
        </div>
        <ReportNavLink className="btn ghost" href={reportHref}>← Back to report</ReportNavLink>
      </header>

      <section className={'controls' + (pending ? ' is-pending' : '')} aria-label="Lead filters" aria-busy={pending || undefined}>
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
            <span>Form</span>
            <select value={form} onChange={(e) => setForm(e.target.value)} aria-label="Filter by form">
              <option value="">All forms</option>
              {formOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <span>Medium</span>
            <select value={medium} onChange={(e) => setMedium(e.target.value)} aria-label="Filter by medium">
              <option value="">All mediums</option>
              {mediumOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <span>Type</span>
            <select value={leadType} onChange={(e) => setLeadType(e.target.value)} aria-label="Filter by type">
              {TYPE_OPTIONS.map((o) => (
                <option key={o.value || 'all'} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
          {(form || medium || leadType) && (
            <div className="field wr-leads-clear">
              <span>&nbsp;</span>
              <button type="button" className="btn ghost" onClick={() => { setForm(''); setMedium(''); setLeadType(''); }}>
                Clear filters
              </button>
            </div>
          )}
        </div>
      </section>

      <div className="wr-leads-table-wrap">
        {pending && (
          <div className="adc-table-overlay wr-loading-overlay" role="status" aria-live="polite" aria-label={`Loading ${loadPercent}%`}>
            <div className="adc-table-loader dealer-compare-loader">
              <span className="adc-table-spinner" aria-hidden />
              <span className="adc-table-loader-text">Loading {loadPercent}%</span>
            </div>
          </div>
        )}
        <Card id="leads-list" title="Leads" sub={bits.slice(0, -1).join(' · ') || 'All'} wide>
          <Table
            rows={filtered}
            empty="No website leads for this filter and date range."
            bodyScrollRows={18}
            cols={[
              { key: 'date', label: 'Date', left: true },
              { key: 'store', label: 'Store', left: true },
              { key: 'form', label: 'Form', left: true },
              { key: 'source', label: 'Source', left: true },
              { key: 'medium', label: 'Medium', left: true },
              { key: 'campaign', label: 'Campaign', left: true },
              { key: 'type', label: 'Type', left: true },
            ]}
          />
        </Card>
      </div>
    </main>
  );
}
