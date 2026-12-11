/**
 * Dealers visible only to specific emails (everyone else keeps normal access).
 * Keys: smart_hoot_config.id and/or ga4_customer_id.
 */
/** Restricted dealers: Shweta + Aditya only (same pattern as Southwest Ford). */
const RESTRICTED_DEALER_EMAILS = [
  'shweta@brandmirchi.com',
  'aditya@brandmirchi.com',
];

const BY_HOOT_ID = {
  42: RESTRICTED_DEALER_EMAILS, // Southwest Ford
  111: RESTRICTED_DEALER_EMAILS, // The RV Store of Utah
  50: RESTRICTED_DEALER_EMAILS, // United Motorsports of Lexington
};

const BY_GA4_CLIENT_ID = {
  '3625691103': RESTRICTED_DEALER_EMAILS, // Southwest Ford
  '5978801601': RESTRICTED_DEALER_EMAILS, // The RV Store of Utah
  '5232980684': RESTRICTED_DEALER_EMAILS, // United Motorsports of Lexington
};

function normEmail(email) {
  return String(email || '')
    .trim()
    .toLowerCase();
}

function allowlistForDealer(dealer) {
  const id = Number(dealer?.id);
  if (Number.isInteger(id) && BY_HOOT_ID[id]) return BY_HOOT_ID[id];
  const ga4 = String(
    dealer?.ga4CustomerId || dealer?.ga4_customer_id || dealer?.clientId || ''
  ).trim();
  if (ga4 && BY_GA4_CLIENT_ID[ga4]) return BY_GA4_CLIENT_ID[ga4];
  return null;
}

/** True when this dealer has no email gate, or the user email is on the allowlist. */
export function canUserSeeDealer(email, dealer) {
  const allow = allowlistForDealer(dealer);
  if (!allow) return true;
  return allow.includes(normEmail(email));
}

export function isGa4ClientEmailGated(clientId) {
  return Boolean(BY_GA4_CLIENT_ID[String(clientId || '').trim()]);
}

/** True when this GA4 client_id is gated and email is not allowed. */
export function isGa4ClientBlockedForEmail(clientId, email) {
  const allow = BY_GA4_CLIENT_ID[String(clientId || '').trim()];
  if (!allow) return false;
  return !allow.includes(normEmail(email));
}

export function filterDealersForEmail(dealers, email) {
  return (dealers || []).filter((d) => canUserSeeDealer(email, d));
}
