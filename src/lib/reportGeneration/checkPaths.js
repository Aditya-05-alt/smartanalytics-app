/** Client-safe helpers for Report Generation data-check URLs / probes. */

export function buildCheckPath({ accountId, from, to }) {
  const q = new URLSearchParams({
    account: String(accountId || '').trim(),
    from: String(from || '').slice(0, 10),
    to: String(to || '').slice(0, 10),
  });
  return `/dashboard/report-generation/check?${q.toString()}`;
}

export const LIVE_PROBE_DEFS = Object.freeze([
  {
    key: 'overview',
    label: 'Overview GA4',
    path: (ga4, from, to) =>
      `/api/dashboard/overview?clientId=${encodeURIComponent(ga4)}&from=${from}&to=${to}`,
  },
  {
    key: 'channel-breakdown',
    label: 'Channel breakdown',
    path: (ga4, from, to) =>
      `/api/dashboard/channel-breakdown?clientId=${encodeURIComponent(ga4)}&from=${from}&to=${to}`,
  },
  {
    key: 'source-breakdown',
    label: 'Source breakdown',
    path: (ga4, from, to) =>
      `/api/dashboard/source-breakdown?clientId=${encodeURIComponent(ga4)}&from=${from}&to=${to}`,
  },
  {
    key: 'vdp-daily',
    label: 'VDP daily',
    path: (ga4, from, to) =>
      `/api/dashboard/vdp-daily?clientId=${encodeURIComponent(ga4)}&from=${from}&to=${to}`,
  },
]);

export async function probeLivePath(path) {
  try {
    const res = await fetch(path, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(45_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        detail: data?.error || `HTTP ${res.status}`,
      };
    }
    const rows = Array.isArray(data?.rows)
      ? data.rows
      : Array.isArray(data?.data)
        ? data.data
        : [];
    const rowCount = rows.length;
    const ok = rowCount > 0 || Boolean(data?.meta) || data?.ok === true;
    return {
      ok,
      detail: ok
        ? rowCount
          ? `${rowCount.toLocaleString()} rows fetched`
          : 'Fetched OK'
        : 'Empty response',
      metrics: { rowCount, source: data?.meta?.source || null },
    };
  } catch (err) {
    return { ok: false, detail: err?.message || 'Probe failed' };
  }
}
