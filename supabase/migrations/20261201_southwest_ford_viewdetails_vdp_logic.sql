-- Southwest Ford (3625691103): site uses /viewdetails/(new|used|cpo)/{vin}/{slug}
-- (same DealerOn change as SouthWest Nissan / VW / Johnson Bros Ford).
-- Keep legacy /new-Weatherford-YYYY-... slug pattern for residual URLs.

UPDATE public.smart_vdp_logic
SET
  vdp_logic = '^/viewdetails/(new|used|cpo)/ OR ^/(new|used|certified)-[A-Za-z0-9+]+\-\d{4}-.+',
  updated_at = now()
WHERE dealer_id = '3625691103';

UPDATE public.smart_vdp_logic_2
SET
  vdp_logic = '^/viewdetails/(new|used|cpo)/ OR ^/(new|used|certified)-[A-Za-z0-9+]+\-\d{4}-.+',
  home_page_logic = COALESCE(NULLIF(btrim(home_page_logic), ''), '^/$'),
  updated_at = now()
WHERE dealer_id = '3625691103';

-- Overview / All-Dealers visibility
UPDATE public.smart_hoot_config
SET
  is_active = true,
  show_all_dealers_vdp = true,
  website_platform = 'DealerOn'
WHERE id = 42
   OR ga4_customer_id::text = '3625691103';

-- Keep Overview visible via hoot is_active, but do NOT daily-sync GA4
-- (property access 403; VDP loaded from CSV import).
UPDATE public.smart_ga4_config
SET is_active = false
WHERE client_id = '3625691103';

-- Step 3: extract mid-path VIN from /viewdetails/... for this dealer too
DO $patch$
DECLARE
  d text;
  a1 text := $a$CASE WHEN g.client_id IN ('1992343311', '9052006098', '2113544353')$a$;
  r1 text := $r$CASE WHEN g.client_id IN ('1992343311', '9052006098', '2113544353', '3625691103')$r$;
BEGIN
  d := pg_get_functiondef('public.build_smart_final_data(text,integer,date,date)'::regprocedure);
  IF position('3625691103' in d) > 0 THEN
    RETURN;
  END IF;
  IF (length(d) - length(replace(d, a1, ''))) / length(a1) <> 1 THEN
    RAISE EXCEPTION 'build_smart_final_data: viewdetails VIN dealer list anchor not found exactly once';
  END IF;
  EXECUTE replace(d, a1, r1);
END
$patch$;
