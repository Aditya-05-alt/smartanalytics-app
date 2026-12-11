'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { probeLivePath } from '@/lib/reportGeneration/checkPaths';

function StatusPill({ ok, pending }) {
  if (pending) return <span className="badge">Checking…</span>;
  return (
    <span
      className="badge"
      style={
        ok
          ? undefined
          : {
              background: 'color-mix(in srgb, var(--red) 16%, transparent)',
              color: 'var(--red)',
              borderColor: 'color-mix(in srgb, var(--red) 28%, transparent)',
            }
      }
    >
      {ok ? 'OK' : 'Missing'}
    </span>
  );
}

function ReportDataCheckInner() {
  const sp = useSearchParams();
  const account = sp.get('account') || sp.get('client') || 'sky-river';
  const from = sp.get('from') || '';
  const to = sp.get('to') || '';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payload, setPayload] = useState(null);
  const [live, setLive] = useState([]);

  const localUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return window.location.href;
  }, [account, from, to, payload]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setLive([]);
    try {
      const q = new URLSearchParams({ account, from, to });
      const res = await fetch(`/api/report-generation/data-check?${q}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `Failed (${res.status})`);
      setPayload(data);

      const probes = Array.isArray(data.liveProbes) ? data.liveProbes : [];
      const liveResults = [];
      for (const probe of probes) {
        liveResults.push({
          key: probe.key,
          label: probe.label,
          path: probe.path,
          pending: true,
          ok: false,
          detail: 'Checking…',
        });
      }
      setLive(liveResults);

      const settled = [];
      for (const probe of probes) {
        const result = await probeLivePath(probe.path);
        settled.push({
          key: probe.key,
          label: probe.label,
          path: probe.path,
          pending: false,
          ok: Boolean(result.ok),
          detail: result.detail || '',
          metrics: result.metrics || null,
        });
        setLive([...settled, ...probes.slice(settled.length).map((p) => ({
          key: p.key,
          label: p.label,
          path: p.path,
          pending: true,
          ok: false,
          detail: 'Checking…',
        }))]);
      }
      setLive(settled);
    } catch (e) {
      setPayload(null);
      setError(e?.message || 'Data check failed');
    } finally {
      setLoading(false);
    }
  }, [account, from, to]);

  useEffect(() => {
    if (!from || !to) {
      setLoading(false);
      setError('Add from and to dates in the URL, or open this page from Report Generation.');
      return;
    }
    load();
  }, [from, to, load]);

  const finalCheck = payload?.checks?.[0] || null;
  const livePending = live.some((x) => x.pending);
  const allLiveOk = live.length > 0 && live.every((x) => !x.pending && x.ok);
  const overallOk = Boolean(payload?.allOk) && allLiveOk;

  return (
    <main className="wrap">
      <header className="head">
        <div>
          <h1>Data check</h1>
          <p className="sub">
            Local URL to verify whether report inputs are fetched for the selected account and dates.
          </p>
        </div>
        <StatusPill
          ok={overallOk}
          pending={loading || livePending}
        />
      </header>

      <div className="card">
        <div className="bar">
          <h2>Local URL</h2>
          <Link href="/dashboard/report-generation" className="btn ghost">
            Back
          </Link>
        </div>
        <div className="body">
          <p className="note" style={{ wordBreak: 'break-all' }}>
            {localUrl || `/dashboard/report-generation/check?account=${account}&from=${from}&to=${to}`}
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={load} disabled={loading || !from || !to}>
              {loading ? 'Checking…' : 'Re-check'}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                const text =
                  localUrl ||
                  `${window.location.origin}/dashboard/report-generation/check?account=${account}&from=${from}&to=${to}`;
                navigator.clipboard?.writeText(text);
              }}
            >
              Copy URL
            </button>
          </div>
          {error ? <p className="msg-err">{error}</p> : null}
        </div>
      </div>

      {payload ? (
        <div className="card">
          <div className="bar">
            <h2>
              {payload.account?.name || account}
            </h2>
            <span>
              {payload.range?.from} → {payload.range?.to}
              {payload.account?.ga4CustomerId
                ? ` · GA4 ${payload.account.ga4CustomerId}`
                : ''}
            </span>
          </div>
          <div className="body">
            {finalCheck ? (
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div className="lbl">{finalCheck.label}</div>
                  <p className="note" style={{ marginTop: 4 }}>
                    {finalCheck.detail}
                  </p>
                </div>
                <StatusPill ok={finalCheck.ok} />
              </div>
            ) : null}

            {finalCheck?.metrics ? (
              <div className="form-grid">
                {[
                  ['Days', `${finalCheck.metrics.daysWithData}/${finalCheck.metrics.expectedDays}`],
                  ['Rows', Number(finalCheck.metrics.rows || 0).toLocaleString()],
                  ['Views', Number(finalCheck.metrics.views || 0).toLocaleString()],
                  ['VDP views', Number(finalCheck.metrics.vdpViews || 0).toLocaleString()],
                  ['Sessions', Number(finalCheck.metrics.sessions || 0).toLocaleString()],
                  ['Users', Number(finalCheck.metrics.users || 0).toLocaleString()],
                ].map(([label, value]) => (
                  <div key={label} className="field">
                    <span>{label}</span>
                    <strong style={{ color: 'var(--t)', fontSize: 14 }}>{value}</strong>
                  </div>
                ))}
              </div>
            ) : null}

            {Array.isArray(finalCheck?.metrics?.missingDays) &&
            finalCheck.metrics.missingDays.length ? (
              <div className="alert">
                Missing days: {finalCheck.metrics.missingDays.join(', ')}
              </div>
            ) : null}

            {Array.isArray(finalCheck?.metrics?.pageTypes) &&
            finalCheck.metrics.pageTypes.length ? (
              <div>
                <div className="lbl" style={{ marginBottom: 8 }}>
                  Page types
                </div>
                <div className="rg-log">
                  {finalCheck.metrics.pageTypes.map((pt) => (
                    <div key={pt.ga4_page_type} className="rg-log-line">
                      {pt.ga4_page_type}: {Number(pt.rows || 0).toLocaleString()} rows ·{' '}
                      {Number(pt.views || 0).toLocaleString()} views
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {live.length ? (
        <div className="card">
          <div className="bar">
            <h2>Live dashboard fetches</h2>
            <span>{livePending ? 'Running…' : allLiveOk ? 'All OK' : 'Gaps found'}</span>
          </div>
          <div className="body" style={{ gap: 10 }}>
            {live.map((item) => (
              <div
                key={item.key}
                className="row"
                style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{item.label}</div>
                  <p className="note" style={{ marginTop: 2 }}>
                    {item.detail}
                  </p>
                </div>
                <StatusPill ok={item.ok} pending={item.pending} />
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </main>
  );
}

export default function ReportDataCheck() {
  return (
    <Suspense
      fallback={
        <main className="wrap">
          <header className="head">
            <div>
              <h1>Data check</h1>
              <p className="sub">Loading…</p>
            </div>
          </header>
        </main>
      }
    >
      <ReportDataCheckInner />
    </Suspense>
  );
}
