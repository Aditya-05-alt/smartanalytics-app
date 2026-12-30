/**
 * VDP account ids are normally the numeric Google Ads customer id.
 * Shared Google Ads accounts are split for VDP with a trailing letter:
 * 9846124293A, 9846124293B, ...
 * Campaigns stay on the numeric customer id, and only suffix A owns that spend.
 */

const SUFFIXED_ID = /^(\d{6,})([A-Za-z])$/;
const DIGIT_ID = /^\d{6,}$/;

export function normalizeVdpAccountId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  const suffixed = raw.match(SUFFIXED_ID);
  if (suffixed) return `${suffixed[1]}${suffixed[2].toUpperCase()}`;

  if (DIGIT_ID.test(raw)) return raw;

  if (!/[A-Za-z]/.test(raw)) {
    const digits = raw.replace(/\D/g, '');
    if (DIGIT_ID.test(digits)) return digits;
  }

  return raw;
}

export function googleAdsCustomerId(accountId) {
  const normalized = normalizeVdpAccountId(accountId);
  const suffixed = normalized.match(SUFFIXED_ID);
  if (suffixed) return suffixed[1];
  const digits = normalized.replace(/\D/g, '');
  return digits || '';
}

/** Unsuffixed dealers, and suffix A on a shared ads account, own campaign spend. */
export function ownsSharedGoogleAdsCampaigns(accountId) {
  const normalized = normalizeVdpAccountId(accountId);
  const suffixed = normalized.match(SUFFIXED_ID);
  if (!suffixed) return true;
  return suffixed[2] === 'A';
}

export function isAccountIdQuery(value) {
  const raw = String(value || '').trim();
  return SUFFIXED_ID.test(raw) || DIGIT_ID.test(raw);
}
