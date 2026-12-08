-- The RV Store of Utah (5978801601) — Interact RV VDP/SRP from GA4 Explore CSV (Nov 2026)
-- VDP: /product/new|used-YYYY-...
-- SRP: product category pages, rv-search, *-for-sale (via new-rvs|used-rvs), locations, brand product-* pages

UPDATE public.smart_vdp_logic
SET
  dealer_name = 'The RV Store of Utah',
  website_url = 'https://www.thervstore.com/',
  cms = 'Interact RV',
  data_source = 'GA4',
  vdp_logic = $pat$^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(product|new-rvs|used-rvs|rv-search|rv-specials|locations|logan-inventory|helper-inventory|sold-rvs|product-[^/]+)$pat$,
  home_page_logic = '^/$',
  ga4_property_id = '503566392',
  updated_at = now()
WHERE dealer_id::text = '5978801601';

INSERT INTO public.smart_vdp_logic (
  dealer_name,
  dealer_id,
  website_url,
  cms,
  data_source,
  hoot_link,
  vdp_logic,
  srp_logic,
  home_page_logic,
  ga4_property_id,
  updated_at
)
SELECT
  'The RV Store of Utah',
  '5978801601',
  'https://www.thervstore.com/',
  'Interact RV',
  'GA4',
  'https://api.hootinteractive.net/v1.0/feed/122086?token=XN46ebYWf0&advertiser=21811&format=Internal&fname=Internal',
  $pat$^/product/(new|used)-(\d{4})$pat$,
  $pat$^/(product|new-rvs|used-rvs|rv-search|rv-specials|locations|logan-inventory|helper-inventory|sold-rvs|product-[^/]+)$pat$,
  '^/$',
  '503566392',
  now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_vdp_logic WHERE dealer_id::text = '5978801601'
);

INSERT INTO public.smart_vdp_logic_2 (
  dealer_name,
  dealer_id,
  website_url,
  cms,
  data_source,
  hoot_link,
  vdp_logic,
  srp_logic,
  home_page_logic,
  ga4_property_id,
  updated_at
)
SELECT
  'The RV Store of Utah',
  '5978801601',
  'https://www.thervstore.com/',
  'Interact RV',
  'GA4',
  'https://api.hootinteractive.net/v1.0/feed/122086?token=XN46ebYWf0&advertiser=21811&format=Internal&fname=Internal',
  $pat$^/product/(new|used)-(\d{4})$pat$,
  $pat$^/(product|new-rvs|used-rvs|rv-search|rv-specials|locations|logan-inventory|helper-inventory|sold-rvs|product-[^/]+)$pat$,
  '^/$',
  '503566392',
  now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.smart_vdp_logic_2 WHERE dealer_id = '5978801601'
);

UPDATE public.smart_vdp_logic_2
SET
  dealer_name = 'The RV Store of Utah',
  website_url = 'https://www.thervstore.com/',
  cms = 'Interact RV',
  data_source = 'GA4',
  vdp_logic = $pat$^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(product|new-rvs|used-rvs|rv-search|rv-specials|locations|logan-inventory|helper-inventory|sold-rvs|product-[^/]+)$pat$,
  home_page_logic = '^/$',
  ga4_property_id = '503566392',
  updated_at = now()
WHERE dealer_id = '5978801601';
