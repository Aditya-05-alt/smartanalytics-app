-- Discover RV (1275929107) moved from Interact RV to Scout RV.
-- Keep legacy Interact /product/ patterns OR'd with Scout /inventory/ patterns.
-- Applied 2026-12-08; Dec 1–8 page data re-filtered + Conner final rebuild.

UPDATE public.smart_hoot_config
SET website_platform = 'Scout RV'
WHERE ga4_customer_id = '1275929107';

UPDATE public.smart_vdp_logic
SET
  cms = 'Scout RV',
  data_source = 'Conner',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  vdp_logic = $pat$^/(inventory)/(new|used)[/ \-]+.*(\d{4}) OR ^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(inventory|product|new-rvs|used-rvs|rv-search|boat-search|showroom|locations)$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  updated_at = now()
WHERE dealer_id::text = '1275929107';

UPDATE public.smart_vdp_logic_2
SET
  cms = 'Scout RV',
  data_source = 'Conner',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'off'),
  vdp_logic = $pat$^/(inventory)/(new|used)[/ \-]+.*(\d{4}) OR ^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(inventory|product|new-rvs|used-rvs|rv-search|boat-search|showroom|locations)$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  updated_at = now()
WHERE dealer_id = '1275929107';

UPDATE public.dealers
SET
  cms = 'Scout RV',
  updated_at = now()
WHERE dealer_id::text = '1275929107';
