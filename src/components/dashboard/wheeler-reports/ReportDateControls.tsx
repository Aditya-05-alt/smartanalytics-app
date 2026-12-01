'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import CalendarRangePicker, {
  rangePickerValueFromISO,
  resolveRangePickerValue,
} from '@/components/dashboard/CalendarRangePicker';
import LocationMultiSelect from './LocationMultiSelect';
import { serializeLocations } from '@/lib/wheelerReports/filterByLocation';

type Range = { label: string; from: string; to: string };
type Location = { id: string; name: string };

type Props = {
  slug: string;
  from: string;
  to: string;
  /** Selected store names; empty = all locations. */
  locationsSelected: string[];
  locations: Location[];
  months: Range[];
  /** Latest selectable day (client timezone today). */
  maxDate?: string;
  /** Unique people (default) vs every form fill. */
  uniquePeople?: boolean;
};

export default function ReportDateControls({
  slug, from, to, locationsSelected, locations, months, maxDate, uniquePeople = true,
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [sel, setSel] = useState({ from, to, locations: locationsSelected, unique: uniquePeople });
  useEffect(() => {
    setSel({ from, to, locations: locationsSelected, unique: uniquePeople });
  }, [from, to, locationsSelected, uniquePeople]);

  const pickerValue = useMemo(
    () => rangePickerValueFromISO(sel.from, sel.to) || { start: sel.from, end: sel.to, preset: 'custom' },
    [sel.from, sel.to],
  );

  const reportHref = (f: string, t: string, locs: string[], unique = sel.unique) => {
    const q = new URLSearchParams({ from: f, to: t });
    const loc = serializeLocations(locs);
    if (loc) q.set('location', loc);
    q.set('unique', unique ? '1' : '0');
    return `/dashboard/wheeler-reports/c/${slug}/report?${q}`;
  };

  useEffect(() => {
    const focus = [
      ...months.map((x) => reportHref(x.from, x.to, sel.locations, sel.unique)),
      reportHref(sel.from, sel.to, [], sel.unique),
      reportHref(sel.from, sel.to, sel.locations, true),
      reportHref(sel.from, sel.to, sel.locations, false),
    ];
    for (const h of focus) router.prefetch(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, sel.from, sel.to, sel.locations, sel.unique, months, router]);

  const sameLocs = (a: string[], b: string[]) => {
    if (a.length !== b.length) return false;
    const sb = new Set(b);
    return a.every((x) => sb.has(x));
  };

  // Soft replace — no freeze overlay / green bar; Suspense shows table skeleton.
  const go = (f: string, t: string, locs = sel.locations, unique = sel.unique) => {
    if (f === sel.from && t === sel.to && sameLocs(locs, sel.locations) && unique === sel.unique) return;
    setSel({ from: f, to: t, locations: locs, unique });
    startTransition(() => {
      router.replace(reportHref(f, t, locs, unique));
    });
  };

  const onRangeChange = (next: string | { start: string; end: string; preset?: string }) => {
    const resolved = resolveRangePickerValue(next);
    if (!resolved?.start || !resolved?.end) return;
    let f = resolved.start;
    let t = resolved.end;
    if (f > t) [f, t] = [t, f];
    go(f, t, sel.locations, sel.unique);
  };

  const monthActive = (x: Range) =>
    (sel.from === x.from && sel.to === x.to) ||
    (sel.from.slice(0, 7) === x.from.slice(0, 7) && sel.to.slice(0, 7) === x.from.slice(0, 7));

  return (
    <section className={'controls' + (pending ? ' is-pending' : '')} aria-label="Report filters" aria-busy={pending || undefined}>
      <div className="wr-month-date-row">
        <div className="chips" role="group" aria-label="Month">
          {months.map((x) => (
            <button
              key={x.from}
              type="button"
              className="chip"
              aria-current={monthActive(x) || undefined}
              onClick={() => go(x.from, x.to)}
            >
              {x.label}
            </button>
          ))}
        </div>
        <div className="field wr-date-field wr-date-beside-months">
          <span>Date range</span>
          <CalendarRangePicker
            value={pickerValue}
            onChange={onRangeChange}
            maxDate={maxDate || undefined}
          />
        </div>
      </div>
      <div className="row wr-filter-row">
        <div className="field wr-location-field">
          <span>Location</span>
          <LocationMultiSelect
            locations={locations}
            value={Array.isArray(sel.locations) ? sel.locations : []}
            onChange={(next) => go(sel.from, sel.to, next)}
          />
        </div>
        <label className="wr-unique-leads-check">
          <input
            type="checkbox"
            checked={sel.unique}
            onChange={(e) => go(sel.from, sel.to, sel.locations, e.target.checked)}
          />
          <span>Unique leads</span>
        </label>
      </div>
    </section>
  );
}
