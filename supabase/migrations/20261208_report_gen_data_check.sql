-- Report Generation local data readiness (day coverage on smart_final_data).

CREATE OR REPLACE FUNCTION public.get_report_gen_data_check(
  p_client_id text,
  p_from date,
  p_to date
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expected int;
  v_days int;
  v_rows bigint;
  v_views bigint;
  v_sessions bigint;
  v_users bigint;
  v_vdp_rows bigint;
  v_vdp_views bigint;
  v_missing text[];
  v_page_types jsonb;
  v_account text;
BEGIN
  IF p_client_id IS NULL OR btrim(p_client_id) = '' OR p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_params');
  END IF;

  SELECT COUNT(*)::int
  INTO v_expected
  FROM generate_series(p_from, p_to, '1 day'::interval) AS g(d);

  SELECT
    COUNT(DISTINCT f.report_date)::int,
    COALESCE(COUNT(*), 0)::bigint,
    COALESCE(SUM(f.views), 0)::bigint,
    COALESCE(SUM(f.sessions), 0)::bigint,
    COALESCE(SUM(f.total_users), 0)::bigint,
    COUNT(*) FILTER (WHERE f.vdp_conditions IS TRUE)::bigint,
    COALESCE(SUM(f.views) FILTER (WHERE f.vdp_conditions IS TRUE), 0)::bigint,
    MAX(f.account_name)
  INTO v_days, v_rows, v_views, v_sessions, v_users, v_vdp_rows, v_vdp_views, v_account
  FROM public.smart_final_data f
  WHERE f.client_id = btrim(p_client_id)
    AND f.report_date BETWEEN p_from AND p_to;

  SELECT COALESCE(array_agg(x.d::text ORDER BY x.d), ARRAY[]::text[])
  INTO v_missing
  FROM (
    SELECT g.d::date AS d
    FROM generate_series(p_from, p_to, '1 day'::interval) AS g(d)
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.smart_final_data f
      WHERE f.client_id = btrim(p_client_id)
        AND f.report_date = g.d::date
    )
  ) x;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.rows DESC), '[]'::jsonb)
  INTO v_page_types
  FROM (
    SELECT
      COALESCE(NULLIF(btrim(f.ga4_page_type), ''), '(blank)') AS ga4_page_type,
      COUNT(*)::bigint AS rows,
      COALESCE(SUM(f.views), 0)::bigint AS views
    FROM public.smart_final_data f
    WHERE f.client_id = btrim(p_client_id)
      AND f.report_date BETWEEN p_from AND p_to
    GROUP BY 1
    ORDER BY COUNT(*) DESC
    LIMIT 20
  ) t;

  RETURN jsonb_build_object(
    'ok', true,
    'client_id', btrim(p_client_id),
    'account_name', v_account,
    'from', p_from,
    'to', p_to,
    'expected_days', v_expected,
    'days_with_data', COALESCE(v_days, 0),
    'missing_days', to_jsonb(COALESCE(v_missing, ARRAY[]::text[])),
    'complete', COALESCE(v_days, 0) = v_expected AND COALESCE(v_rows, 0) > 0,
    'rows', COALESCE(v_rows, 0),
    'views', COALESCE(v_views, 0),
    'sessions', COALESCE(v_sessions, 0),
    'users', COALESCE(v_users, 0),
    'vdp_rows', COALESCE(v_vdp_rows, 0),
    'vdp_views', COALESCE(v_vdp_views, 0),
    'page_types', v_page_types
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_report_gen_data_check(text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_report_gen_data_check(text, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_report_gen_data_check(text, date, date) TO service_role;
