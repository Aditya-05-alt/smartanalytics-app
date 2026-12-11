-- Media Cost daily sync (A&L Scout Meta leads + Motility sales, last 5 UTC days + email).
-- Hits the Next.js route: POST /api/wheeler-reports/cron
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
    url := '__APP_URL__/api/wheeler-reports/cron',
    headers := jsonb_build_object(
      'Authorization', 'Bearer __CRON_SECRET__',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  ) AS request_id;
  $$
);
