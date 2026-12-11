-- Treat days with day_state but no overview_daily rows as uncovered so
-- empty "stamp" refreshes fall back to raw GA4 instead of blank charts.
CREATE OR REPLACE FUNCTION public.ga4_summary_uncovered_days(p_client_id text, p_from date, p_to date)
RETURNS date[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(array_agg(gs::date ORDER BY gs), '{}')
  FROM generate_series(p_from, p_to, interval '1 day') gs
  LEFT JOIN smart_sum_day_state s
    ON s.client_id = btrim(p_client_id) AND s.report_date = gs::date
  LEFT JOIN smart_ga4_day_complete c
    ON c.client_id = btrim(p_client_id) AND c.report_date = gs::date
  WHERE NOT EXISTS (SELECT 1 FROM smart_sum_pilot p WHERE p.client_id = btrim(p_client_id) AND p.enabled)
     OR s.refreshed_at IS NULL
     OR (c.completed_at IS NOT NULL AND c.completed_at > s.refreshed_at)
     OR NOT EXISTS (
       SELECT 1
       FROM smart_sum_ga4_overview_daily o
       WHERE o.client_id = btrim(p_client_id)
         AND o.report_date = gs::date
         AND o.ga4_property_id = '*'
     );
$function$;
