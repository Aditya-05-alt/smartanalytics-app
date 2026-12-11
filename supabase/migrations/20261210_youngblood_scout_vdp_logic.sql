-- Youngblood RV (8342406219) moved from Interact RV to Scout RV.
-- Keep legacy Interact /product/ patterns OR'd with Scout /inventory/ patterns.
-- Applied 2026-12-10; December page data re-filtered + scrap final rebuild.
-- Oct/Nov remain Interact /product/ format (0 Scout inventory VDP paths).

UPDATE public.smart_hoot_config
SET website_platform = 'Scout RV'
WHERE ga4_customer_id = '8342406219';

UPDATE public.smart_vdp_logic
SET
  cms = 'Scout RV',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'on'),
  vdp_logic = $pat$^/(inventory)/(new|used)[/ \-]+.*(\d{4}) OR ^/product/(new|used)-(\d{4})$pat$,
  srp_logic = $pat$^/(inventory|product|new-rvs|used-rvs|rv-search|boat-search|showroom|locations)$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  updated_at = now()
WHERE dealer_id::text = '8342406219';

UPDATE public.smart_vdp_logic_2
SET
  cms = 'Scout RV',
  data_source = 'Scrap',
  scrap_link = COALESCE(NULLIF(scrap_link, ''), 'on'),
  vdp_logic = $pat$^/(inventory)/(new|used)[/ \-]+.*(\d{4}) OR ^/product/(new|used)-[0-9]{4}-.+$pat$,
  srp_logic = $pat$^/(inventory|product|new-rvs|used-rvs|rv-search|boat-search|showroom|locations)$pat$,
  home_page_logic = COALESCE(home_page_logic, '^/$'),
  updated_at = now()
WHERE dealer_id = '8342406219';

UPDATE public.dealers
SET
  cms = 'Scout RV',
  updated_at = now()
WHERE dealer_id::text = '8342406219';
