export const REPORT_OPTIONS = [
  { key: 'overview', label: 'Overview', href: '/dashboard' },
  { key: 'all-dealers', label: 'All Dealers', href: '/dashboard/all-dealers' },
  { key: 'campaigns', label: 'Campaigns', href: '/dashboard/campaigns' },
  { key: 'compare', label: 'Compare', href: '/dashboard/compare' },
  { key: 'inventory', label: 'Inventory report', href: '/dashboard/inventory' },
  { key: 'traffic', label: 'Traffic', href: '/dashboard/traffic' },
  { key: 'event-tracking', label: 'Event Tracking', href: '/dashboard/event-tracking' },
  { key: 'vdp-analysis', label: 'VDP Analysis', href: '/dashboard/vdp-analysis' },
  { key: 'vdp-change', label: 'VDP Change', href: '/dashboard/vdp-change' },
  { key: 'wheeler-pump', label: 'Pump In / Pump Out', href: '/dashboard/wheeler-pump' },
  { key: 'wheeler-reports', label: 'Media Cost', href: '/dashboard/wheeler-reports' },
  {
    key: 'report-generation',
    label: 'Report Generation',
    href: '/dashboard/report-generation',
  },
  // { key: 'health', label: 'Portfolio Health', href: '/dashboard/health' },
  // { key: 'attribution', label: 'Attribution', href: '/dashboard/attribution' },
  // { key: 'local', label: 'Local Intel', href: '/dashboard/local' },
];

/** Hard allowlist for Report Generation (PowerPoint wiring). Expand later. */
export const REPORT_GENERATION_EMAILS = Object.freeze([
  'aditya@brandmirchi.com',
]);

/** Not included in Admin / All reports. Only an explicit grant shows these. */
export const EXPLICIT_REPORT_KEYS = new Set([
  'traffic',
  'all-dealers',
  'event-tracking',
  'vdp-analysis',
  'vdp-change',
  'wheeler-pump',
  // Media Cost — only accounts with an explicit grant (aditya + media test users).
  'wheeler-reports',
  // Report Generation — Aditya-only for now (also email-gated).
  'report-generation',
]);

export const DEFAULT_ACCESS = Object.freeze({
  role: 'admin',
  allReports: true,
  reportKeys: REPORT_OPTIONS.map((report) => report.key).filter(
    (key) => !EXPLICIT_REPORT_KEYS.has(key)
  ),
  allDealers: true,
  dealerIds: [],
});

const VALID_REPORT_KEYS = new Set(REPORT_OPTIONS.map((report) => report.key));

function explicitReportKeys(keys) {
  return (keys || []).filter(
    (key) => VALID_REPORT_KEYS.has(key) && EXPLICIT_REPORT_KEYS.has(key)
  );
}

export function normalizeAccess(row) {
  const reportKeys = (row?.report_keys || []).filter((key) => VALID_REPORT_KEYS.has(key));

  if (!row || row.role !== 'user') {
    return {
      ...DEFAULT_ACCESS,
      reportKeys: explicitReportKeys(reportKeys),
    };
  }

  return {
    role: 'user',
    allReports: row.all_reports === true,
    reportKeys,
    allDealers: row.all_dealers === true,
    dealerIds: (row.dealer_ids || [])
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0),
  };
}

export function canAccessReport(access, key, email = '') {
  if (key === 'report-generation') {
    const allowedEmail = REPORT_GENERATION_EMAILS.includes(
      String(email || '')
        .trim()
        .toLowerCase()
    );
    return (
      allowedEmail && Boolean(access?.reportKeys?.includes('report-generation'))
    );
  }
  if (EXPLICIT_REPORT_KEYS.has(key)) {
    return Boolean(access?.reportKeys?.includes(key));
  }
  if (!access || access.role === 'admin' || access.allReports) return true;
  return access.reportKeys.includes(key);
}

export function reportKeyFromPathname(pathname) {
  if (pathname === '/dashboard' || pathname === '/dashboard/') return 'overview';
  const match = REPORT_OPTIONS.find(
    (report) => report.href !== '/dashboard' && pathname?.startsWith(report.href)
  );
  return match?.key || null;
}

export function firstAllowedReportHref(access, email = '') {
  return (
    REPORT_OPTIONS.find((report) =>
      canAccessReport(access, report.key, email)
    )?.href || '/login'
  );
}
