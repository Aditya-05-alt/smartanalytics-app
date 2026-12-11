import { createClient } from '@/lib/supabase/server';
import {
  REPORT_GENERATION_EMAILS,
  canAccessReport,
} from '@/lib/access/permissions';
import { loadNormalizedUserAccess } from '@/lib/access/userAccess';

export async function requireReportGenerationAccess() {
  const supabase = await createClient();
  if (!supabase) {
    return { ok: false, status: 401, error: 'Auth unavailable' };
  }

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user?.email) {
    return { ok: false, status: 401, error: 'Sign in required' };
  }

  const email = String(user.email).trim().toLowerCase();
  if (!REPORT_GENERATION_EMAILS.includes(email)) {
    return { ok: false, status: 403, error: 'Report Generation is Aditya-only for now' };
  }

  let access;
  try {
    access = await loadNormalizedUserAccess(supabase, user.id);
  } catch {
    return { ok: false, status: 403, error: 'Access check failed' };
  }

  if (!canAccessReport(access, 'report-generation', email)) {
    return { ok: false, status: 403, error: 'Report Generation not granted' };
  }

  return { ok: true, user, email, access };
}
