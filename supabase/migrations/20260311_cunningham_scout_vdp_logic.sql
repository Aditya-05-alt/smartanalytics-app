-- Cunningham Campers & RVs (7974781395) — Scout RV CMS + VDP URL patterns.
-- Sample paths:
--   /inventory/new/travel-trailer-2026-jayco-jay-feather-j2679
--   /inventory/new/2023-kz-durango-half-ton-fifth-wheel-250red
--   /inventory/used/class-a-2006-newmar-dutch-star-c2624
-- GA4 property: 569259493

UPDATE public.smart_hoot_config
SET
  website_platform = 'Scout RV',
  ga4_property_id = '569259493'
WHERE ga4_customer_id = '7974781395';

UPDATE public.smart_vdp_logic
SET
  cms = 'Scout RV',
  data_source = COALESCE(NULLIF(btrim(data_source), ''), 'Hoot'),
  scrap_link = COALESCE(NULLIF(btrim(scrap_link), ''), 'off'),
  vdp_logic = $pat$^/(inventory)/(new|used)[/ \-]+.*(\d{4}) OR ^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(inventory|product|new-rvs|used-rvs|rv-search|boat-search|showroom|locations)$pat$,
  home_page_logic = '^/$',
  ga4_property_id = '569259493',
  website_url = 'https://www.cunninghamcampers.com/',
  others = 'CMS → Scout RV. Scout inventory/(new|used) + product patterns.',
  updated_at = now()
WHERE dealer_id::text = '7974781395';

UPDATE public.smart_vdp_logic_2
SET
  cms = 'Scout RV',
  data_source = COALESCE(NULLIF(btrim(data_source), ''), 'Hoot'),
  scrap_link = COALESCE(NULLIF(btrim(scrap_link), ''), 'off'),
  vdp_logic = $pat$^/(inventory)/(new|used)[/ \-]+.*(\d{4}) OR ^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(inventory|product|new-rvs|used-rvs|rv-search|boat-search|showroom|locations)$pat$,
  home_page_logic = '^/$',
  ga4_property_id = '569259493',
  website_url = 'https://www.cunninghamcampers.com/',
  updated_at = now()
WHERE dealer_id = '7974781395';

UPDATE public.dealers
SET
  cms = 'Scout RV',
  updated_at = now()
WHERE dealer_id::text = '7974781395';
