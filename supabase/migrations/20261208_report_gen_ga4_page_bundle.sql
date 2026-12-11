-- Aggregate smart_ga4_page_data for Report Generation PPTX tokens.

CREATE OR REPLACE FUNCTION public.get_report_gen_ga4_page_bundle(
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
  v_total jsonb;
  v_channels jsonb;
BEGIN
  IF p_client_id IS NULL OR btrim(p_client_id) = '' OR p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_params');
  END IF;

  SELECT jsonb_build_object(
    'views', COALESCE(SUM(views), 0)::bigint,
    'sessions', COALESCE(SUM(sessions), 0)::bigint,
    'users', COALESCE(SUM(total_users), 0)::bigint,
    'rows', COUNT(*)::bigint
  )
  INTO v_total
  FROM public.smart_ga4_page_data
  WHERE client_id = btrim(p_client_id)
    AND report_date BETWEEN p_from AND p_to;

  SELECT COALESCE(jsonb_object_agg(channel_key, payload), '{}'::jsonb)
  INTO v_channels
  FROM (
    SELECT
      lower(replace(COALESCE(NULLIF(btrim(channel), ''), 'unassigned'), ' ', '_')) AS channel_key,
      jsonb_build_object(
        'views', COALESCE(SUM(views), 0)::bigint,
        'sessions', COALESCE(SUM(sessions), 0)::bigint,
        'users', COALESCE(SUM(total_users), 0)::bigint,
        'rows', COUNT(*)::bigint
      ) AS payload
    FROM public.smart_ga4_page_data
    WHERE client_id = btrim(p_client_id)
      AND report_date BETWEEN p_from AND p_to
    GROUP BY 1
  ) x;

  RETURN jsonb_build_object(
    'ok', true,
    'client_id', btrim(p_client_id),
    'from', p_from,
    'to', p_to,
    'total', COALESCE(v_total, jsonb_build_object('views',0,'sessions',0,'users',0,'rows',0)),
    'channels', COALESCE(v_channels, '{}'::jsonb),
    'source', 'smart_ga4_page_data'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_report_gen_ga4_page_bundle(text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_report_gen_ga4_page_bundle(text, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_report_gen_ga4_page_bundle(text, date, date) TO service_role;
