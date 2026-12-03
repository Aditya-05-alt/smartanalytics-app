'use client';

/** Same style as Overview All Dealers: spinner + "Loading…" (no percent). */
export default function FreezeScreen({ active = true }: { active?: boolean }) {
  if (!active) return null;

  return (
    <div
      className="adc-table-overlay wr-loading-overlay"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label="Loading"
    >
      <div className="adc-table-loader">
        <span className="adc-table-spinner" aria-hidden />
        <span className="adc-table-loader-text">Loading…</span>
      </div>
    </div>
  );
}
