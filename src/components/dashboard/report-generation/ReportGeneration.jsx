'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildCheckPath } from '@/lib/reportGeneration/checkPaths';

function initialRange() {
  const today = new Date();
  const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const last = new Date(today.getFullYear(), today.getMonth(), 0);
  const ymd = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { start: ymd(first), end: ymd(last) };
}

function formatElapsed(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function deriveOverallPercent(lines, phase) {
  if (phase === 'complete') return 100;
  let p = 8;
  for (const line of lines) {
    const t = line.text;
    if (typeof t !== 'string') continue;
    if (t.includes('Date range')) p = Math.max(p, 28);
    if (t.includes('PowerPoint export')) p = Math.max(p, 48);
    if (t.includes('Excel export')) p = Math.max(p, 58);
    if (t.includes('template')) p = Math.max(p, 72);
    if (t.includes('redesigned') || t.includes('Local pipeline')) p = Math.max(p, 88);
    if (t.includes('=== RESULT ===')) p = 100;
    if (t.includes('ERROR')) p = Math.min(p, 95);
  }
  return Math.min(100, Math.round(p));
}

async function readGenerateStream(res, onEvent) {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('No response body');
  const decoder = new TextDecoder();
  let buffer = '';
  let finalData = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() || '';
    for (const block of chunks) {
      const line = block.trim();
      if (!line.startsWith('data:')) continue;
      let ev;
      try {
        ev = JSON.parse(line.replace(/^data:\s?/, ''));
      } catch {
        continue;
      }
      onEvent?.(ev);
      if (ev.event === 'result') finalData = ev.data;
      if (ev.event === 'error') {
        throw new Error(ev.detail || 'Generate stream error');
      }
    }
  }

  if (finalData == null) throw new Error('Stream ended without a result');
  return finalData;
}

const EXPORT_OPTIONS = [
  { value: 'ppt', label: 'PowerPoint' },
  { value: 'excel', label: 'Excel' },
  { value: 'both', label: 'Both' },
];

export default function ReportGeneration() {
  const [clients, setClients] = useState([]);
  const [clientsError, setClientsError] = useState('');
  const [loadingClients, setLoadingClients] = useState(true);
  const [selectedId, setSelectedId] = useState('');
  const [startDate, setStartDate] = useState(() => initialRange().start);
  const [endDate, setEndDate] = useState(() => initialRange().end);
  const [exportMode, setExportMode] = useState('ppt');
  const [phase, setPhase] = useState('idle');
  const [logLines, setLogLines] = useState([]);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const logEndRef = useRef(null);
  const startedAtRef = useRef(0);

  const selected = useMemo(
    () => clients.find((c) => c.id === selectedId) || null,
    [clients, selectedId]
  );

  const overallPercent = useMemo(
    () => deriveOverallPercent(logLines, phase),
    [logLines, phase]
  );
  const busy = phase === 'running';

  const loadClients = useCallback(async () => {
    setLoadingClients(true);
    setClientsError('');
    try {
      const res = await fetch('/api/report-generation/clients', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `Failed (${res.status})`);
      const list = Array.isArray(data.clients) ? data.clients : [];
      setClients(list);
      setSelectedId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev;
        return list[0]?.id || '';
      });
      if (!list.length) setClientsError('No dealers found.');
    } catch (e) {
      setClients([]);
      setSelectedId('');
      setClientsError(e?.message || 'Failed to load dealers');
    } finally {
      setLoadingClients(false);
    }
  }, []);

  useEffect(() => {
    loadClients();
  }, [loadClients]);

  useEffect(() => {
    if (phase !== 'running') return undefined;
    const t = setInterval(() => {
      setElapsedMs(Date.now() - startedAtRef.current);
    }, 250);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (phase === 'running') {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [logLines, phase]);

  async function handleGenerate(e) {
    e.preventDefault();
    if (!selectedId || busy) return;
    setPhase('running');
    setError('');
    setResult(null);
    setLogLines([{ id: '0', text: 'Starting local generate…' }]);
    startedAtRef.current = Date.now();
    setElapsedMs(0);

    try {
      const res = await fetch('/api/report-generation/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: selectedId,
          start_date: startDate,
          end_date: endDate,
          generate_ppt: exportMode === 'ppt' || exportMode === 'both',
          generate_excel: exportMode === 'excel' || exportMode === 'both',
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || `Generate failed (${res.status})`);
      }

      const data = await readGenerateStream(res, (ev) => {
        if (ev.event === 'progress') {
          const msg =
            ev.payload?.message ||
            (typeof ev.payload === 'string' ? ev.payload : null) ||
            JSON.stringify(ev.payload || {});
          setLogLines((prev) => [
            ...prev,
            { id: `${Date.now()}-${prev.length}`, text: String(msg) },
          ]);
        }
      });

      setResult(data);
      setPhase('complete');
      setLogLines((prev) => [
        ...prev,
        { id: `${Date.now()}-done`, text: '=== RESULT === Local check finished' },
      ]);

      const download = data?.ppt?.download_url;
      if (download) {
        window.open(download, '_blank', 'noopener,noreferrer');
      }
      const path = data?.checkPath || data?.checkUrl;
      if (path) {
        window.open(path, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setError(err?.message || 'Generate failed');
      setPhase('error');
      setLogLines((prev) => [
        ...prev,
        { id: `${Date.now()}-err`, text: `ERROR: ${err?.message || 'failed'}` },
      ]);
    }
  }

  const checkPath = useMemo(() => {
    if (result?.checkPath || result?.checkUrl) {
      return result.checkPath || result.checkUrl;
    }
    if (!selectedId || !startDate || !endDate) return '';
    return buildCheckPath({
      accountId: selectedId,
      from: startDate,
      to: endDate,
    });
  }, [result, selectedId, startDate, endDate]);

  const showProgress = phase === 'running' || phase === 'complete' || phase === 'error';

  return (
    <main className="wrap">
      <header className="head">
        <div>
          <h1>Report Generation</h1>
          <p className="sub">
            One shared PPT template for every dealer. Each Generate creates a
            new download file — nothing overwrites another user&apos;s report.
          </p>
        </div>
        <span className="badge">Shared template</span>
      </header>

      <form className="card" onSubmit={handleGenerate}>
        <div className="bar">
          <h2>Generate report</h2>
          <span>{selected ? selected.name : 'Pick a dealer'}</span>
        </div>
        <div className="body">
          <label className="field">
            <span>Dealer</span>
            {loadingClients ? (
              <span className="skel" style={{ height: 38, display: 'block' }} />
            ) : clients.length ? (
              <select
                value={selectedId}
                onChange={(e) => setSelectedId(e.target.value)}
                disabled={busy}
                required
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.ga4CustomerId}
                  </option>
                ))}
              </select>
            ) : (
              <p className="empty" style={{ padding: 0, margin: 0 }}>
                {clientsError || 'No dealers available.'}
              </p>
            )}
          </label>

          <div className="form-grid">
            <label className="field">
              <span>Start</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                disabled={busy}
                required
              />
            </label>
            <label className="field">
              <span>End</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                disabled={busy}
                required
              />
            </label>
          </div>

          <div className="field">
            <span className="lbl">Export</span>
            <div className="chips" role="group" aria-label="Export format">
              {EXPORT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="chip"
                  aria-pressed={exportMode === opt.value}
                  disabled={busy}
                  onClick={() => setExportMode(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="alert">
            Same Drive template for all dealers. Your filled PPT is saved as a
            unique file (UUID) — concurrent generates for different accounts do
            not overwrite each other or the master template.
          </div>

          {clientsError && clients.length ? (
            <p className="msg-err">{clientsError}</p>
          ) : null}

          <div className="row">
            <button
              type="submit"
              className="btn"
              disabled={!selectedId || loadingClients || busy}
            >
              {busy ? 'Generating…' : 'Generate PPTX'}
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!checkPath || busy}
              onClick={() => {
                if (!checkPath) return;
                window.open(checkPath, '_blank', 'noopener,noreferrer');
              }}
            >
              Open data check URL
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={loadClients}
              disabled={loadingClients || busy}
            >
              Refresh dealers
            </button>
          </div>
          {checkPath ? (
            <p className="note" style={{ wordBreak: 'break-all' }}>
              Local check URL: {checkPath}
            </p>
          ) : null}
        </div>
      </form>

      {showProgress ? (
        <section className="card" aria-live="polite">
          <div className="bar">
            <h2>
              {phase === 'running' && `Running for ${selected?.name || 'account'}…`}
              {phase === 'complete' && 'Local check complete'}
              {phase === 'error' && 'Generate failed'}
            </h2>
            <span>Elapsed {formatElapsed(elapsedMs)}</span>
          </div>
          <div className="body">
            <div
              className={`rg-progress${phase === 'error' ? ' is-error' : ''}`}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={overallPercent}
            >
              <span style={{ width: `${overallPercent}%` }} />
            </div>

            {error ? <p className="msg-err">{error}</p> : null}

            {result?.message ? <p className="note">{result.message}</p> : null}

            <div className="row">
              {result?.ppt?.download_url ? (
                <a
                  className="btn"
                  href={result.ppt.download_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Download filled PPTX
                </a>
              ) : null}
              {(result?.checkPath || result?.checkUrl) && (
                <a
                  className="btn ghost"
                  href={result.checkPath || result.checkUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open data check
                </a>
              )}
            </div>
            {result?.ppt?.filename ? (
              <p className="note">
                {result.ppt.filename}
                {result.ppt.placeholders_found != null
                  ? ` · ${result.ppt.placeholders_found} placeholders filled`
                  : ''}
              </p>
            ) : null}

            <div className="rg-log">
              {logLines.map((line) => (
                <div key={line.id} className="rg-log-line">
                  {line.text}
                </div>
              ))}
              <span ref={logEndRef} />
            </div>
          </div>
        </section>
      ) : null}
    </main>
  );
}
