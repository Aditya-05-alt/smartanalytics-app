-- Media Cost daily sync: re-pulls the previous 4 days + today every day
-- (A&L Scout Meta leads, Motility sales, warehouse Meta spend, Google Ads spend) + status email.
-- Hits the Next.js route: POST /api/wheeler-reports/cron?from=<today-4>&to=<today>
-- Replace __APP_URL__ and __CRON_SECRET__ before scheduling (do not commit real secrets).
-- Suggested time: 07:15 UTC (after warehouse / overnight Scout settles).

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT jobname FROM cron.job WHERE jobname = 'media-cost-daily-sync'
  LOOP
    PERFORM cron.unschedule(r.jobname);
  END LOOP;
END $$;

SELECT cron.schedule(
  'media-cost-daily-sync',
  '15 7 * * *',
  $$
  SELECT net.http_post(
    url := '__APP_URL__/api/wheeler-reports/cron?from='
           || to_char((now() AT TIME ZONE 'UTC')::date - 4, 'YYYY-MM-DD')
           || '&to='
           || to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD'),
    headers := jsonb_build_object(
      'Authorization', 'Bearer __CRON_SECRET__',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 290000
  ) AS request_id;
  $$
);
