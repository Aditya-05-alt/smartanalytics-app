-- Maxie Price RV — Interact RV logic.
-- Customer id: 5755644291 · GA4 property: 387146228
-- Website: https://www.maxiepricerv.com/
-- VDP sample: /product/used-2025-forest-river-rv-... /product/new-2027-...
-- SRP sample: /rv-search, /product, /new-rvs, /used-rvs

INSERT INTO public.smart_hoot_config (
  customer_name,
  hoot_url,
  ga4_customer_id,
  ga4_property_id,
  website_platform,
  dealer_category,
  is_active,
  show_all_dealers_vdp,
  show_all_dealers_all,
  show_all_dealers_srp
)
SELECT
  'Maxie Price RV',
  'https://www.maxiepricerv.com/',
  '5755644291',
  '387146228',
  'Interact RV',
  'RV',
  false,
  false,
  false,
  false
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_hoot_config
  WHERE ga4_customer_id::text = '5755644291'
);

UPDATE public.smart_hoot_config
SET
  customer_name = 'Maxie Price RV',
  hoot_url = 'https://www.maxiepricerv.com/',
  ga4_property_id = '387146228',
  website_platform = 'Interact RV',
  dealer_category = 'RV',
  is_active = false
WHERE ga4_customer_id::text = '5755644291';

INSERT INTO public.smart_ga4_config (
  client_id,
  ga4_property_id,
  account_name,
  is_active,
  sync_status
)
SELECT
  '5755644291',
  '387146228',
  'Maxie Price RV',
  false,
  'Waiting'
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_ga4_config
  WHERE client_id = '5755644291' AND ga4_property_id = '387146228'
);

UPDATE public.smart_ga4_config
SET
  account_name = 'Maxie Price RV',
  is_active = false,
  sync_status = COALESCE(NULLIF(sync_status, ''), 'Waiting')
WHERE client_id = '5755644291' AND ga4_property_id = '387146228';

INSERT INTO public.dealers (
  dealer_name,
  dealer_id,
  website_url,
  cms,
  data_source,
  hoot_link,
  scrap_link,
  is_active
)
SELECT
  'Maxie Price RV',
  '5755644291',
  'https://www.maxiepricerv.com/',
  'Interact RV',
  'Scrap',
  NULL,
  'off',
  false
WHERE NOT EXISTS (
  SELECT 1 FROM public.dealers
  WHERE dealer_id::text = '5755644291'
);

UPDATE public.dealers
SET
  dealer_name = 'Maxie Price RV',
  website_url = 'https://www.maxiepricerv.com/',
  cms = 'Interact RV',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  is_active = false,
  updated_at = now()
WHERE dealer_id::text = '5755644291';

INSERT INTO public.smart_vdp_logic (
  dealer_name,
  dealer_id,
  website_url,
  cms,
  data_source,
  hoot_link,
  scrap_link,
  vdp_logic,
  srp_logic,
  home_page_logic,
  ga4_property_id,
  updated_at
)
SELECT
  'Maxie Price RV',
  '5755644291',
  'https://www.maxiepricerv.com/',
  'Interact RV',
  'Scrap',
  NULL,
  'off',
  $pat$^/product/(new|used)-(\d{4})$pat$,
  $pat$^/(product|new-rvs|used-rvs|rv-search)$pat$,
  '^/$',
  '387146228',
  now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_vdp_logic
  WHERE dealer_id::text = '5755644291'
);

UPDATE public.smart_vdp_logic
SET
  dealer_name = 'Maxie Price RV',
  website_url = 'https://www.maxiepricerv.com/',
  cms = 'Interact RV',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  vdp_logic = $pat$^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(product|new-rvs|used-rvs|rv-search)$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  ga4_property_id = '387146228',
  updated_at = now()
WHERE dealer_id::text = '5755644291';

INSERT INTO public.smart_vdp_logic_2 (
  dealer_name,
  dealer_id,
  website_url,
  cms,
  data_source,
  hoot_link,
  scrap_link,
  vdp_logic,
  srp_logic,
  home_page_logic,
  ga4_property_id,
  updated_at
)
SELECT
  'Maxie Price RV',
  '5755644291',
  'https://www.maxiepricerv.com/',
  'Interact RV',
  'Scrap',
  NULL,
  'off',
  $pat$^/product/(new|used)-(\d{4})$pat$,
  $pat$^/(product|new-rvs|used-rvs|rv-search)$pat$,
  '^/$',
  '387146228',
  now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_vdp_logic_2
  WHERE dealer_id = '5755644291'
);

UPDATE public.smart_vdp_logic_2
SET
  dealer_name = 'Maxie Price RV',
  website_url = 'https://www.maxiepricerv.com/',
  cms = 'Interact RV',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  vdp_logic = $pat$^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(product|new-rvs|used-rvs|rv-search)$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  ga4_property_id = '387146228',
  updated_at = now()
WHERE dealer_id = '5755644291';
