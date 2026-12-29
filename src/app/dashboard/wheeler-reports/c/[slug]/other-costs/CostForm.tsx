'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useFreezeNav } from '@/components/dashboard/wheeler-reports/FreezeContext';
import { monthName } from '@/lib/wheelerReports/dates';
import { addCosts, addHead } from './actions';

/** Month picker that switches as soon as a month is chosen. */
export function MonthPicker({ month, months }: { month: string; months: string[] }) {
  const router = useRouter();
  const [value, setValue] = useState(month);
  const [pending, start] = useTransition();
  const [shown, setShown] = useState(month);
  if (shown !== month) { setShown(month); setValue(month); }
  return (
    <label className="field"><span>Month{pending ? ' (loading…)' : ''}</span>
      <select name="month" value={value} disabled={pending} onChange={(e) => {
        const next = e.target.value;
        setValue(next);
        start(() => router.push(`?month=${next}`));
      }}>{months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select>
    </label>
  );
}

const usd = (v: number) => v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export default function CostForm({ slug, month, stores, heads }: { slug: string; month: string; stores: { id: string; name: string }[]; heads: string[] }) {
  const router = useRouter();
  const { invalidate } = useFreezeNav();
  const [store, setStore] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<string[]>([]);
  const [newHead, setNewHead] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  // Warnings apply only to the exact entries they were raised for.
  const [check, setCheck] = useState<{ key: string; warnings: string[] } | null>(null);
  const label = monthName(month);
  const storeLabel = store === 'all' ? 'All stores' : stores.find((s) => s.id === store)?.name;

  const all = [...heads, ...extra.filter((h) => !heads.some((x) => x.toLowerCase() === h.toLowerCase()))];
  const toggle = (h: string) => setPicked((p) => (p.includes(h) ? p.filter((x) => x !== h) : [...p, h]));
  const total = picked.reduce((a, h) => a + (parseFloat(amounts[h]) || 0), 0);

  const refreshCosts = () => {
    // Drop frozen Other costs + Report panels so the new rows appear immediately.
    invalidate(['other-costs', 'report']);
    router.refresh();
  };

  const items = picked.map((h) => ({ head: h, amount: Math.round(parseFloat(amounts[h]) * 100) / 100 }));
  const key = JSON.stringify([month, store, items]);
  const warnings = check?.key === key ? check.warnings : [];

  const submit = () => {
    if (!store) return setMsg({ ok: false, text: 'Choose a store location.' });
    if (!picked.length) return setMsg({ ok: false, text: 'Pick at least one cost head.' });
    const bad = items.find((i) => !(i.amount > 0));
    if (bad) return setMsg({ ok: false, text: `Enter an amount greater than zero for ${bad.head}.` });
    setMsg(null);
    start(async () => {
      const r = await addCosts(slug, { month, storeId: store, items, confirmed: warnings.length > 0 });
      if (r.warnings?.length) { setCheck({ key, warnings: r.warnings }); return; }
      setCheck(null);
      setMsg({ ok: r.ok, text: r.ok ? `${r.message} ${items.map((i) => `${i.head} ${usd(i.amount)}`).join(', ')} for ${storeLabel}.` : r.message });
      if (r.ok) {
        setPicked([]);
        setAmounts({});
        setStore('');
        refreshCosts();
      }
    });
  };
  const addNew = () => {
    const h = newHead.trim().replace(/\s+/g, ' ');
    if (!h) return;
    const existing = all.find((x) => x.toLowerCase() === h.toLowerCase());
    const name = existing ?? h;
    if (!existing) setExtra((e) => [...e, name]);
    setPicked((p) => (p.includes(name) ? p : [...p, name]));
    setNewHead('');
    if (!existing) {
      start(async () => {
        const r = await addHead(slug, name);
        setMsg({ ok: r.ok, text: r.message });
        if (r.ok) refreshCosts();
      });
    }
  };

  return (
    <div className="body">
      <p className="note">Adding costs for <b>{label}</b>. Change the month at the top of the page. Don&apos;t include Google Ads or Facebook spend here, because the report already adds it.</p>
      <label className="field" style={{ maxWidth: '22rem' }}><span>Store location</span>
        <select value={store} onChange={(e) => setStore(e.target.value)}>
          <option value="">Choose a store</option>
          {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          <option value="all">All stores</option>
        </select>
      </label>
      <div className="field"><span className="lbl" id="heads-lbl">Cost head — pick one or more</span>
        <div className="chips" role="group" aria-labelledby="heads-lbl">
          {all.map((h) => <button key={h} type="button" className="chip" aria-pressed={picked.includes(h)} onClick={() => toggle(h)}>{h}</button>)}
        </div>
        <div className="row" style={{ maxWidth: '30rem' }}>
          <input value={newHead} onChange={(e) => setNewHead(e.target.value)} maxLength={60} placeholder="Add a new cost head, e.g. Podcast" aria-label="New cost head"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addNew(); } }} style={{ flex: '1 1 12rem' }} />
          <button className="btn ghost" type="button" onClick={addNew}>Add to list</button>
        </div>
      </div>
      <div className="field"><span className="lbl">Amount for each cost head (USD)</span>
        {picked.length === 0 && <p className="note">Pick at least one cost head above.</p>}
        {picked.map((h) => (
          <div key={h} className="row" style={{ maxWidth: '30rem' }}>
            <span style={{ flex: 1, fontWeight: 600 }}>{h}</span>
            <input type="number" min="0.01" step="0.01" inputMode="decimal" placeholder="0.00" aria-label={`Amount for ${h}`} style={{ width: '9rem' }}
              value={amounts[h] ?? ''} onChange={(e) => setAmounts((a) => ({ ...a, [h]: e.target.value }))} />
            <button type="button" className="btn ghost" aria-label={`Remove ${h}`} onClick={() => toggle(h)}>×</button>
          </div>
        ))}
        {picked.length > 1 && <p className="note"><b>Total {usd(total)}</b></p>}
      </div>
      {warnings.length > 0 && (
        <div className="alert warn" role="alert">
          <b>Please check before saving to {label}.</b>
          <ul className="notes">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      <div className="row"><button className="btn" type="button" onClick={submit} disabled={pending}>{pending ? 'Saving…' : warnings.length ? `Save anyway for ${label}` : `Add to ${label}`}</button></div>
      {msg && <p className={'note ' + (msg.ok ? 'msg-ok' : 'msg-err')} role="status">{msg.text}</p>}
    </div>
  );
}
