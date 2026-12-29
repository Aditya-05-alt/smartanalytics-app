// Read-only connection to the Wheeler data warehouse (Supabase pooler).
// Server-only — never import from client components.
import 'server-only';
import postgres from 'postgres';
import { env } from './env';

/** Slug → qb_client_mapping.qb_customer_name (active rows ending in #NNNN). */
export const WAREHOUSE_QB_NAME_BY_SLUG: Record<string, string> = {
  'al-rv-sales': 'A&L RV Sales #10431',
};

/** Meta ad accounts of Scout-fed clients, used by the direct API when the client row has none set. */
export const META_ACCOUNTS_BY_SLUG: Record<string, string[]> = {
  'al-rv-sales': ['972140550428384'],
};

let sql: ReturnType<typeof postgres> | null = null;

/** Shared pooler client. prepare: false is required on port 6543. */
export function warehouseSql() {
  if (!env.warehouse.configured()) {
    throw new Error('WAREHOUSE_URL is not set on the server (.env.local).');
  }
  if (!sql) {
    sql = postgres(env.warehouse.url(), {
      prepare: false,
      max: 3,
      idle_timeout: 20,
      connect_timeout: 30,
      ssl: 'require',
    });
  }
  return sql;
}

export type WarehouseClientMapping = {
  qb_customer_name: string;
  meta_ad_account_ids: string[];
  google_customer_ids: string[];
  ga4_property_ids: string[];
};

function asIdList(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map((x) => String(x));
  return [String(v)];
}

/** Resolve dealer mapping by slug, exact QB name, or Google Ads customer id. */
export async function resolveWarehouseClient(opts: {
  slug?: string;
  qbCustomerName?: string | null;
  googleCustomerId?: string | null;
}): Promise<WarehouseClientMapping | null> {
  const db = warehouseSql();
  const qbName = opts.qbCustomerName || (opts.slug ? WAREHOUSE_QB_NAME_BY_SLUG[opts.slug] : null) || null;
  const googleId = opts.googleCustomerId?.replace(/-/g, '') || null;

  const rows = qbName
    ? await db`
        select qb_customer_name, meta_ad_account_ids, google_customer_ids, ga4_property_ids
        from qb_client_mapping
        where is_active and qb_customer_name = ${qbName}
        limit 1
      `
    : googleId
      ? await db`
          select qb_customer_name, meta_ad_account_ids, google_customer_ids, ga4_property_ids
          from qb_client_mapping
          where is_active
            and ${googleId} = any (select x::text from unnest(google_customer_ids) as x)
          order by qb_customer_name
          limit 1
        `
      : [];
  const r = rows[0];
  if (!r) return null;
  return {
    qb_customer_name: String(r.qb_customer_name),
    meta_ad_account_ids: asIdList(r.meta_ad_account_ids),
    google_customer_ids: asIdList(r.google_customer_ids),
    ga4_property_ids: asIdList(r.ga4_property_ids),
  };
}
