-- Honda HFX — Dealer Spike (Powersports). Scrap inventory later; create account + VDP logic now.
-- Customer id: 2473787405 · GA4 property: 490149626
-- Website: https://www.hfxhonda.com/
-- VDP sample: /inventory/2025-honda-pioneer-700-4-deluxe-...-12581145i
-- SRP sample: /search/inventory/...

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
  'Honda HFX',
  'https://www.hfxhonda.com/',
  '2473787405',
  '490149626',
  'Dealer Spike',
  'Powersports',
  true,
  false,
  false,
  false
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_hoot_config
  WHERE ga4_customer_id::text = '2473787405'
);

UPDATE public.smart_hoot_config
SET
  customer_name = 'Honda HFX',
  hoot_url = 'https://www.hfxhonda.com/',
  ga4_property_id = '490149626',
  website_platform = 'Dealer Spike',
  dealer_category = 'Powersports',
  is_active = true
WHERE ga4_customer_id::text = '2473787405';

INSERT INTO public.smart_ga4_config (
  client_id,
  ga4_property_id,
  account_name,
  is_active,
  sync_status
)
SELECT
  '2473787405',
  '490149626',
  'Honda HFX',
  true,
  'Waiting'
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_ga4_config
  WHERE client_id = '2473787405' AND ga4_property_id = '490149626'
);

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
  'Honda HFX',
  '2473787405',
  'https://www.hfxhonda.com/',
  'Dealer Spike',
  'Scrap',
  NULL,
  'off',
  true
WHERE NOT EXISTS (
  SELECT 1 FROM public.dealers
  WHERE dealer_id::text = '2473787405'
);

UPDATE public.dealers
SET
  dealer_name = 'Honda HFX',
  website_url = 'https://www.hfxhonda.com/',
  cms = 'Dealer Spike',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  is_active = true,
  updated_at = now()
WHERE dealer_id::text = '2473787405';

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
  'Honda HFX',
  '2473787405',
  'https://www.hfxhonda.com/',
  'Dealer Spike',
  'Scrap',
  NULL,
  'off',
  $pat$^/inventory/(?:[0-9]{4}-.+|.+-[0-9]+i)$pat$,
  $pat$^/search/inventory$pat$,
  '^/$',
  '490149626',
  now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_vdp_logic
  WHERE dealer_id::text = '2473787405'
);

UPDATE public.smart_vdp_logic
SET
  dealer_name = 'Honda HFX',
  website_url = 'https://www.hfxhonda.com/',
  cms = 'Dealer Spike',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  vdp_logic = $pat$^/inventory/(?:[0-9]{4}-.+|.+-[0-9]+i)$pat$,
  srp_logic = $pat$^/search/inventory$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  ga4_property_id = '490149626',
  updated_at = now()
WHERE dealer_id::text = '2473787405';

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
  'Honda HFX',
  '2473787405',
  'https://www.hfxhonda.com/',
  'Dealer Spike',
  'Scrap',
  NULL,
  'off',
  $pat$^/inventory/(?:[0-9]{4}-.+|.+-[0-9]+i)$pat$,
  $pat$^/search/inventory$pat$,
  '^/$',
  '490149626',
  now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_vdp_logic_2
  WHERE dealer_id = '2473787405'
);

UPDATE public.smart_vdp_logic_2
SET
  dealer_name = 'Honda HFX',
  website_url = 'https://www.hfxhonda.com/',
  cms = 'Dealer Spike',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  vdp_logic = $pat$^/inventory/(?:[0-9]{4}-.+|.+-[0-9]+i)$pat$,
  srp_logic = $pat$^/search/inventory$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  ga4_property_id = '490149626',
  updated_at = now()
WHERE dealer_id = '2473787405';
