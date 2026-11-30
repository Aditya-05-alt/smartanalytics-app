-- Media Cost: only Avi / Shweta / Aditya may add clients and sync data.
-- Everyone else with a Media Cost profile becomes client linked to A&L (view reports only).

with al as (
  select id from public.wheeler_reports_clients where slug = 'al-rv-sales' limit 1
),
admins as (
  select unnest(array[
    'avi@wheeleradvertising.com',
    'shweta@brandmirchi.com',
    'aditya@brandmirchi.com'
  ]) as email
)
update public.wheeler_reports_profiles p
set
  role = case when lower(p.email) in (select email from admins) then 'admin' else 'client' end,
  client_id = case
    when lower(p.email) in (select email from admins) then null
    when p.client_id is not null then p.client_id
    else (select id from al)
  end;
