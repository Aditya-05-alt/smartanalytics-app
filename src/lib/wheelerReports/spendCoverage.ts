// Which days of a selected range have ad spend data, so gaps in a feed are visible.
import { addDays, daysIncl } from './dates';

export type DateSpan = { from: string; to: string };
export type SpendCoverage = DateSpan & { gaps: DateSpan[] };

/** Short breaks are normal (today, weekends, sync lag). Longer ones are treated as missing data. */
export const MIN_GAP_DAYS = 4;

/** Coverage of [from, to] by `rows`, clamped to the range. Null when nothing overlaps. */
export function spendCoverage(rows: { date_from: string; date_to: string }[], from: string, to: string): SpendCoverage | null {
  const spans = rows
    .filter((r) => r.date_from <= to && r.date_to >= from)
    .map((r) => ({ from: r.date_from < from ? from : r.date_from, to: r.date_to > to ? to : r.date_to }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  if (!spans.length) return null;

  const merged: DateSpan[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.from <= addDays(last.to, 1)) { if (s.to > last.to) last.to = s.to; } else merged.push({ ...s });
  }

  const gaps: DateSpan[] = [];
  const gap = (a: string, b: string) => { if (a <= b && daysIncl(a, b) >= MIN_GAP_DAYS) gaps.push({ from: a, to: b }); };
  gap(from, addDays(merged[0].from, -1));
  for (let i = 1; i < merged.length; i++) gap(addDays(merged[i - 1].to, 1), addDays(merged[i].from, -1));
  const end = merged[merged.length - 1].to;
  gap(addDays(end, 1), to);
  return { from: merged[0].from, to: end, gaps };
}

export const inGap = (cov: SpendCoverage | null, day: string) => !!cov && cov.gaps.some((g) => day >= g.from && day <= g.to);

/** Contiguous runs of the given days. */
export function dayRuns(days: Iterable<string>): DateSpan[] {
  const out: DateSpan[] = [];
  for (const d of [...new Set(days)].sort()) {
    const last = out[out.length - 1];
    if (last && addDays(last.to, 1) === d) last.to = d; else out.push({ from: d, to: d });
  }
  return out;
}
