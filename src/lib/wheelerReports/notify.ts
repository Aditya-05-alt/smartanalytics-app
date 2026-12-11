// Ops email for Media Cost cron / sync status (via Edge Function ops-notify-email).
import 'server-only';
import { MEDIA_COST_ADMIN_EMAILS } from './auth';
import { adminClient } from './supabase/server';

export type OpsEmailPayload = {
  subject: string;
  html: string;
  text: string;
  kind?: string;
  to?: string[];
};

/** Send status mail to Media Cost admins (Avi / Shweta / Aditya). */
export async function sendMediaCostOpsEmail(
  payload: OpsEmailPayload,
): Promise<{ ok: boolean; note: string }> {
  const to = payload.to?.length ? payload.to : [...MEDIA_COST_ADMIN_EMAILS];
  const body = {
    to,
    subject: payload.subject,
    html: payload.html,
    text: payload.text,
    kind: payload.kind || 'media_cost_daily_sync',
  };

  try {
    const sb = adminClient();
    const { data, error } = await sb.functions.invoke('ops-notify-email', { body });
    if (error) throw error;
    if (data && data.ok === false) {
      throw new Error(String(data.error || 'ops-notify-email failed'));
    }
    return { ok: true, note: JSON.stringify(data ?? { ok: true, to }) };
  } catch (e) {
    return {
      ok: false,
      note: `email failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
