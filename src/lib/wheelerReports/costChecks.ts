// Flags "other cost" entries that look like entry mistakes. Never changes amounts.
import { monthName } from './dates';
import { USD2 } from './format';
import type { MediaSpend, OtherCost } from './types';

export type CostIssue = { kind: 'total_spend' | 'high' | 'duplicate'; message: string; usual?: number };

const sameHead = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const cents = (v: number) => Math.round(v * 100);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

/**
 * Checks one entry against the client's other entries (`others`, excluding this one).
 * - duplicate: same store, month and cost head already exists
 * - total_spend: equals another month's media spend + this fee, i.e. ad spend typed in as a fee
 * - high: at least 2.5× the usual amount for this cost head
 */
export function checkCost(entry: OtherCost, others: OtherCost[], media: MediaSpend[]): CostIssue | null {
  const head = others.filter((o) => sameHead(o.head, entry.head));
  const mine = head.filter((o) => (o.store_id ?? null) === (entry.store_id ?? null));

  const dup = mine.filter((o) => o.month === entry.month);
  if (dup.length) {
    return { kind: 'duplicate', message: `${entry.head} is already entered for this store in ${monthName(entry.month)} (${dup.map((d) => USD2(d.amount)).join(', ')}).` };
  }

  const byMonth = new Map<string, number>();
  for (const o of mine) byMonth.set(o.month, (byMonth.get(o.month) || 0) + o.amount);

  if (entry.store_id) {
    for (const m of media) {
      if (m.store_id !== entry.store_id || m.amount <= 0) continue;
      const fee = byMonth.get(m.month);
      if (fee && Math.abs(cents(m.amount + fee) - cents(entry.amount)) <= 1) {
        return {
          kind: 'total_spend', usual: fee,
          message: `${USD2(entry.amount)} equals this store's ${monthName(m.month)} total spend (${USD2(m.amount)} media + ${USD2(fee)} ${entry.head}), so media spend may be counted twice.`,
        };
      }
    }
  }

  // Usual amount: this store's nearest earlier month (or nearest later one), else other stores.
  let usual: number | undefined;
  if (byMonth.size) {
    const months = [...byMonth.keys()].sort();
    const ref = [...months].reverse().find((m) => m < entry.month) ?? months[0];
    usual = byMonth.get(ref);
  } else if (entry.store_id) {
    const peers = head.filter((o) => o.store_id).map((o) => o.amount);
    if (peers.length >= 3) usual = median(peers);
  }
  if (usual && usual > 0 && entry.amount >= usual * 2.5) {
    return { kind: 'high', usual, message: `${USD2(entry.amount)} is ${(entry.amount / usual).toFixed(1)}× the usual ${USD2(usual)} for ${entry.head}.` };
  }
  return null;
}

/** Entries in `entries` that look wrong when compared with the full history. */
export function findCostIssues(entries: OtherCost[], history: OtherCost[], media: MediaSpend[]) {
  const out: { entry: OtherCost; issue: CostIssue }[] = [];
  const seenDup = new Set<string>();
  for (const entry of entries) {
    const rest = history.filter((o) => (entry.id && o.id ? o.id !== entry.id : o !== entry));
    const issue = checkCost(entry, rest, media);
    if (!issue) continue;
    if (issue.kind === 'duplicate') {
      const k = `${entry.store_id}|${entry.month}|${entry.head.toLowerCase()}`;
      if (seenDup.has(k)) continue;
      seenDup.add(k);
    }
    out.push({ entry, issue });
  }
  return out;
}
