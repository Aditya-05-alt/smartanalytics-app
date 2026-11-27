-- Clone tables for Wheeler warehouse Meta / Google Ads / GA4 daily stats.
-- Populated by server sync from WAREHOUSE_URL (read-only); dashboards read these locally.

create table if not exists public.smart_warehouse_meta (
  id                bigserial primary key,
  qb_customer_name  text not null,
  meta_account_id   text not null,
  report_date       date not null,
  spend             numeric not null default 0,
  impressions       bigint not null default 0,
  clicks            bigint not null default 0,
  reach             bigint not null default 0,
  link_clicks       bigint not null default 0,
  synced_at         timestamptz not null default now(),
  constraint smart_warehouse_meta_uniq unique (meta_account_id, report_date)
);

create index if not exists smart_warehouse_meta_dealer_date_idx
  on public.smart_warehouse_meta (qb_customer_name, report_date);

create table if not exists public.smart_warehouse_google (
  id                   bigserial primary key,
  qb_customer_name     text not null,
  google_customer_id   text not null,
  campaign_id          text not null,
  campaign_name        text,
  campaign_type        text,
  report_date          date not null,
  cost                 numeric not null default 0,
  impressions          bigint not null default 0,
  clicks               bigint not null default 0,
  conversions          numeric not null default 0,
  conversion_value     numeric not null default 0,
  search_impression_share numeric,
  synced_at            timestamptz not null default now(),
  constraint smart_warehouse_google_uniq unique (google_customer_id, campaign_id, report_date)
);

create index if not exists smart_warehouse_google_dealer_date_idx
  on public.smart_warehouse_google (qb_customer_name, report_date);

create table if not exists public.smart_warehouse_ga4 (
  id                      bigserial primary key,
  qb_customer_name        text not null,
  ga4_property_id         text not null,
  report_date             date not null,
  default_channel_group   text not null default '(not set)',
  sessions                integer not null default 0,
  total_users             integer not null default 0,
  new_users               integer not null default 0,
  engaged_sessions        integer not null default 0,
  conversions             integer not null default 0,
  total_revenue           numeric not null default 0,
  synced_at               timestamptz not null default now(),
  constraint smart_warehouse_ga4_uniq unique (ga4_property_id, report_date, default_channel_group)
);

create index if not exists smart_warehouse_ga4_dealer_date_idx
  on public.smart_warehouse_ga4 (qb_customer_name, report_date);

create table if not exists public.smart_warehouse_sync_runs (
  id           bigserial primary key,
  kind         text not null, -- meta | google | ga4 | all
  qb_customer_name text,
  date_from    date,
  date_to      date,
  status       text not null default 'running', -- running | ok | error
  rows         integer,
  message      text,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);

alter table public.smart_warehouse_meta enable row level security;
alter table public.smart_warehouse_google enable row level security;
alter table public.smart_warehouse_ga4 enable row level security;
alter table public.smart_warehouse_sync_runs enable row level security;

drop policy if exists smart_warehouse_meta_read on public.smart_warehouse_meta;
create policy smart_warehouse_meta_read on public.smart_warehouse_meta
  for select to authenticated using (true);

drop policy if exists smart_warehouse_google_read on public.smart_warehouse_google;
create policy smart_warehouse_google_read on public.smart_warehouse_google
  for select to authenticated using (true);

drop policy if exists smart_warehouse_ga4_read on public.smart_warehouse_ga4;
create policy smart_warehouse_ga4_read on public.smart_warehouse_ga4
  for select to authenticated using (true);

drop policy if exists smart_warehouse_sync_runs_read on public.smart_warehouse_sync_runs;
create policy smart_warehouse_sync_runs_read on public.smart_warehouse_sync_runs
  for select to authenticated using (true);

grant select on public.smart_warehouse_meta to authenticated;
grant select on public.smart_warehouse_google to authenticated;
grant select on public.smart_warehouse_ga4 to authenticated;
grant select on public.smart_warehouse_sync_runs to authenticated;
