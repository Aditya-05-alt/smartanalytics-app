-- Fill blank/Other/Unknown VDP inv_location for multi-location dealers:
-- 1) reuse location from same page_path when available
-- 2) else assign dealer's majority real location
-- Also includes date-range variant for large clients (e.g. A&L).

CREATE OR REPLACE FUNCTION public.fill_other_location_from_path_then_majority(p_client_id text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
DECLARE
  v_path_updated bigint := 0;
  v_maj_updated bigint := 0;
  v_majority text;
  v_remaining bigint;
BEGIN
  IF p_client_id IS NULL OR btrim(p_client_id) = '' THEN
    RAISE EXCEPTION 'client_id required';
  END IF;

  WITH path_loc AS (
    SELECT page_path, loc FROM (
      SELECT
        page_path,
        nullif(btrim(inv_location), '') AS loc,
        sum(views) AS v,
        row_number() OVER (
          PARTITION BY page_path
          ORDER BY sum(views) DESC, nullif(btrim(inv_location), '')
        ) AS rn
      FROM public.smart_final_data
      WHERE client_id = btrim(p_client_id)
        AND coalesce(vdp_conditions, false) = true
        AND nullif(btrim(page_path), '') IS NOT NULL
        AND nullif(btrim(inv_location), '') IS NOT NULL
        AND lower(btrim(inv_location)) NOT IN ('other', 'unknown')
      GROUP BY page_path, nullif(btrim(inv_location), '')
    ) s
    WHERE rn = 1
  )
  UPDATE public.smart_final_data f
  SET inv_location = p.loc
  FROM path_loc p
  WHERE f.client_id = btrim(p_client_id)
    AND coalesce(f.vdp_conditions, false) = true
    AND f.page_path = p.page_path
    AND (
      nullif(btrim(f.inv_location), '') IS NULL
      OR lower(btrim(f.inv_location)) IN ('other', 'unknown')
    );
  GET DIAGNOSTICS v_path_updated = ROW_COUNT;

  SELECT loc INTO v_majority
  FROM (
    SELECT nullif(btrim(inv_location), '') AS loc, sum(views) AS v
    FROM public.smart_final_data
    WHERE client_id = btrim(p_client_id)
      AND coalesce(vdp_conditions, false) = true
      AND nullif(btrim(inv_location), '') IS NOT NULL
      AND lower(btrim(inv_location)) NOT IN ('other', 'unknown')
    GROUP BY 1
    ORDER BY v DESC, loc
    LIMIT 1
  ) m;

  IF v_majority IS NOT NULL THEN
    UPDATE public.smart_final_data
    SET inv_location = v_majority
    WHERE client_id = btrim(p_client_id)
      AND coalesce(vdp_conditions, false) = true
      AND (
        nullif(btrim(inv_location), '') IS NULL
        OR lower(btrim(inv_location)) IN ('other', 'unknown')
      );
    GET DIAGNOSTICS v_maj_updated = ROW_COUNT;
  END IF;

  SELECT count(*) INTO v_remaining
  FROM public.smart_final_data
  WHERE client_id = btrim(p_client_id)
    AND coalesce(vdp_conditions, false) = true
    AND (
      nullif(btrim(inv_location), '') IS NULL
      OR lower(btrim(inv_location)) IN ('other', 'unknown')
    );

  RETURN json_build_object(
    'ok', true,
    'client_id', btrim(p_client_id),
    'path_updated', v_path_updated,
    'majority_updated', v_maj_updated,
    'majority_location', v_majority,
    'remaining_other_rows', v_remaining
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.fill_other_location_majority_range(
  p_client_id text,
  p_from date,
  p_to date
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
DECLARE
  v_path_updated bigint := 0;
  v_maj_updated bigint := 0;
  v_majority text;
BEGIN
  WITH path_loc AS (
    SELECT page_path, loc FROM (
      SELECT
        page_path,
        nullif(btrim(inv_location), '') AS loc,
        sum(views) AS v,
        row_number() OVER (
          PARTITION BY page_path
          ORDER BY sum(views) DESC, nullif(btrim(inv_location), '')
        ) AS rn
      FROM public.smart_final_data
      WHERE client_id = btrim(p_client_id)
        AND report_date BETWEEN p_from AND p_to
        AND coalesce(vdp_conditions, false) = true
        AND nullif(btrim(page_path), '') IS NOT NULL
        AND nullif(btrim(inv_location), '') IS NOT NULL
        AND lower(btrim(inv_location)) NOT IN ('other', 'unknown')
      GROUP BY page_path, nullif(btrim(inv_location), '')
    ) s
    WHERE rn = 1
  )
  UPDATE public.smart_final_data f
  SET inv_location = p.loc
  FROM path_loc p
  WHERE f.client_id = btrim(p_client_id)
    AND f.report_date BETWEEN p_from AND p_to
    AND coalesce(f.vdp_conditions, false) = true
    AND f.page_path = p.page_path
    AND (
      nullif(btrim(f.inv_location), '') IS NULL
      OR lower(btrim(f.inv_location)) IN ('other', 'unknown')
    );
  GET DIAGNOSTICS v_path_updated = ROW_COUNT;

  SELECT loc INTO v_majority
  FROM (
    SELECT nullif(btrim(inv_location), '') AS loc, sum(views) AS v
    FROM public.smart_final_data
    WHERE client_id = btrim(p_client_id)
      AND report_date BETWEEN p_from AND p_to
      AND coalesce(vdp_conditions, false) = true
      AND nullif(btrim(inv_location), '') IS NOT NULL
      AND lower(btrim(inv_location)) NOT IN ('other', 'unknown')
    GROUP BY 1
    ORDER BY v DESC, loc
    LIMIT 1
  ) m;

  IF v_majority IS NOT NULL THEN
    UPDATE public.smart_final_data
    SET inv_location = v_majority
    WHERE client_id = btrim(p_client_id)
      AND report_date BETWEEN p_from AND p_to
      AND coalesce(vdp_conditions, false) = true
      AND (
        nullif(btrim(inv_location), '') IS NULL
        OR lower(btrim(inv_location)) IN ('other', 'unknown')
      );
    GET DIAGNOSTICS v_maj_updated = ROW_COUNT;
  END IF;

  RETURN json_build_object(
    'ok', true,
    'from', p_from,
    'to', p_to,
    'path_updated', v_path_updated,
    'majority_updated', v_maj_updated,
    'majority_location', v_majority
  );
END;
$$;
