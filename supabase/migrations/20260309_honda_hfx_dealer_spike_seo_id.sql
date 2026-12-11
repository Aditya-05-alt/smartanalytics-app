-- Honda HFX / Dealer Spike powersports SEO VDPs end with -<productId>i
-- (e.g. /inventory/2026-honda-trail-125-hastings-ne-68901-14397994i).
-- Extractor and scrap Step 3 spike_id previously missed the trailing "i", so Overview
-- inventory mapping failed even when the unit existed in smart_scrap_inventory.

CREATE OR REPLACE FUNCTION public.extract_dealer_spike_listing_id_from_page_path(
  p_page_path text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (regexp_match(p_page_path, '[?&]id=(\d+)', 'i'))[1],
    (regexp_match(p_page_path, '---(\d+)$'))[1],
    CASE
      WHEN p_page_path ~* '/(?:New|Pre-?Owned|Used)-Inventory-'
        THEN (regexp_match(split_part(btrim(p_page_path), '?', 1), '-(\d+)/?$'))[1]
      ELSE NULL
    END,
    (regexp_match(split_part(btrim(p_page_path), '?', 1), '-(\d{5,})i/?$', 'i'))[1],
    CASE
      WHEN p_page_path ~* '/inventory/'
        THEN (regexp_match(split_part(btrim(p_page_path), '?', 1), '-(\d{5,})/?$'))[1]
      ELSE NULL
    END
  );
$$;

GRANT EXECUTE ON FUNCTION public.extract_dealer_spike_listing_id_from_page_path(text)
  TO anon, authenticated, service_role;

-- Prefer shared extractor for scrap/hoot spike ids (handles ...-12345678i).
-- Deploy full scrap Step 3 from migration 20261111 + extractor above by re-applying
-- spike_id expressions. We replace the function body via the canonical RPC file content
-- already improved in extract; patch live function spike_id lines with execute below
-- only when needed — full REPLACE follows in apply script.

UPDATE public.smart_vdp_logic
SET
  scrap_link = 'on',
  data_source = 'Scrap',
  cms = 'Dealer Spike',
  updated_at = now()
WHERE dealer_id::text = '2473787405';

UPDATE public.smart_vdp_logic_2
SET
  scrap_link = 'on',
  data_source = 'Scrap',
  cms = 'Dealer Spike',
  updated_at = now()
WHERE dealer_id = '2473787405';

UPDATE public.dealers
SET
  scrap_link = 'on',
  data_source = 'Scrap',
  cms = 'Dealer Spike',
  updated_at = now()
WHERE dealer_id::text = '2473787405';
