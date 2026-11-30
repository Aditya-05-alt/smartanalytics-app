// Who is signed in, and what they may open.
import 'server-only';
import { cache } from 'react';
import { redirect, notFound } from 'next/navigation';
import { isActiveMediaCostSlug } from './activeClients';
import { userClient } from './supabase/server';
import type { Client } from './types';

/** Only these emails may add clients / sync Media Cost data (role=admin alone is not enough). */
export const MEDIA_COST_ADMIN_EMAILS = [
  'avi@wheeleradvertising.com',
  'shweta@brandmirchi.com',
  'aditya@brandmirchi.com',
] as const;

export function isMediaCostAdminEmail(email: string | null | undefined): boolean {
  return !!email && (MEDIA_COST_ADMIN_EMAILS as readonly string[]).includes(email.trim().toLowerCase());
}

export type Viewer = { userId: string; email: string | null; role: 'admin' | 'client'; clientId: string | null };

export const getViewer = cache(async (): Promise<Viewer | null> => {
  const sb = await userClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data: p } = await sb.from('wheeler_reports_profiles').select('role, client_id').eq('user_id', user.id).maybeSingle();
  const dbRole = (p?.role as 'admin' | 'client') ?? 'client';
  // Hard-gate: only Avi / Shweta / Aditya keep admin powers (add client, Data & sync).
  const role: 'admin' | 'client' =
    dbRole === 'admin' && isMediaCostAdminEmail(user.email) ? 'admin' : 'client';
  return { userId: user.id, email: user.email ?? null, role, clientId: p?.client_id ?? null };
});

export async function requireViewer(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect('/login?redirectTo=/dashboard/wheeler-reports');
  return v;
}

export async function requireAdmin(): Promise<Viewer> {
  const v = await requireViewer();
  if (v.role !== 'admin') redirect('/dashboard/wheeler-reports');
  return v;
}

/** The client behind a URL slug, if this viewer may see it (RLS decides). */
export const requireClient = cache(async (slug: string): Promise<{ viewer: Viewer; client: Client }> => {
  const viewer = await requireViewer();
  const sb = await userClient();
  if (!isActiveMediaCostSlug(slug)) notFound();
  const { data } = await sb.from('wheeler_reports_clients').select('id, slug, name, timezone, google_ads_customer_id, meta_ad_account_id').eq('slug', slug).maybeSingle();
  if (!data) notFound();
  return { viewer, client: data as Client };
});
