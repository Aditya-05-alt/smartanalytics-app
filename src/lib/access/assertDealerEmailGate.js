import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  isGa4ClientBlockedForEmail,
  isGa4ClientEmailGated,
} from '@/lib/access/dealerEmailGate';

/**
 * Returns a 403 NextResponse when the signed-in user may not access this GA4 client,
 * otherwise null. No-ops for dealers that are not email-gated.
 */
export async function forbiddenIfGa4ClientBlocked(clientId) {
  if (!isGa4ClientEmailGated(clientId)) return null;

  const supabase = await createClient();
  if (!supabase) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (isGa4ClientBlockedForEmail(clientId, user?.email || '')) {
    return NextResponse.json(
      { error: 'You do not have access to this dealer.' },
      { status: 403 }
    );
  }

  return null;
}
