// Ops email for Media Cost cron / sync status (via Edge Function ops-notify-email).
import 'server-only';
import { adminClient } from './supabase/server';

export type OpsEmailPayload = {
  subject: string;
  html: string;
  text: string;
  kind?: string;
  to?: string[];
};

/** Who gets the daily Media Cost email. */
export function mediaCostCronRecipients(): string[] {
  const list = (process.env.MEDIA_COST_CRON_EMAILS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : ['aditya@brandmirchi.com'];
}

export async function sendMediaCostOpsEmail(
  payload: OpsEmailPayload,
): Promise<{ ok: boolean; note: string }> {
  const to = payload.to?.length ? payload.to : mediaCostCronRecipients();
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
