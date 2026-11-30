-- Fill blank/Other/Unknown inv_location on VDP rows when dealer has exactly
-- one smart_dealer_locations row. Used for All-Dealers Group A cleanup.

CREATE OR REPLACE FUNCTION public.fill_single_dealer_location_other(p_client_id text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
DECLARE
  v_loc text;
  v_n int;
  v_updated bigint;
BEGIN
  IF p_client_id IS NULL OR btrim(p_client_id) = '' THEN
    RAISE EXCEPTION 'client_id required';
  END IF;

  SELECT count(*)::int INTO v_n
  FROM public.smart_dealer_locations
  WHERE customer_id::text = btrim(p_client_id)
    AND trim(location_name) <> '';

  IF coalesce(v_n, 0) <> 1 THEN
    RETURN json_build_object(
      'ok', false,
      'client_id', btrim(p_client_id),
      'reason', 'not_single_location',
      'loc_count', coalesce(v_n, 0)
    );
  END IF;

  SELECT trim(location_name) INTO v_loc
  FROM public.smart_dealer_locations
  WHERE customer_id::text = btrim(p_client_id)
    AND trim(location_name) <> ''
  LIMIT 1;

  UPDATE public.smart_final_data
  SET inv_location = v_loc
  WHERE client_id = btrim(p_client_id)
    AND coalesce(vdp_conditions, false) = true
    AND (
      nullif(btrim(inv_location), '') IS NULL
      OR lower(btrim(inv_location)) IN ('other', 'unknown')
    );

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN json_build_object(
    'ok', true,
    'client_id', btrim(p_client_id),
    'location', v_loc,
    'updated', v_updated
  );
END;
$$;
