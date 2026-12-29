-- Media Cost daily sync at 10:00 AM IST (04:30 UTC), after the Google campaign sync.
-- The route refreshes A&L Scout leads and ad spend (last 5 days) and Motility sales
-- (last 90 contract days), then sends the status email.
-- No shared secret: each run issues a one-time ticket valid for 10 minutes. Only its
-- hash is stored; /api/wheeler-reports/cron consumes it (src/lib/wheelerReports/cronJob.ts).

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
  '30 4 * * *',
  $$
  DO $job$
  DECLARE ticket text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  BEGIN
    DELETE FROM public.wheeler_reports_sync_runs WHERE kind = 'cron_ticket' AND client_id IS NULL;
    INSERT INTO public.wheeler_reports_sync_runs (client_id, kind, message)
    VALUES (NULL, 'cron_ticket', encode(sha256(convert_to(ticket, 'UTF8')), 'hex'));
    PERFORM net.http_post(
      url := 'https://smartanalyticsapp.vercel.app/api/wheeler-reports/cron',
      headers := jsonb_build_object(
        'Authorization', 'Ticket ' || ticket,
        'Content-Type', 'application/json'
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 290000
    );
  END $job$;
  $$
);
