-- Report Generation sidebar module — catalog + Aditya-only grant.
INSERT INTO public.smart_reports (report_key, label, href, sort_order)
VALUES ('report-generation', 'Report Generation', '/dashboard/report-generation', 11)
ON CONFLICT (report_key) DO UPDATE
SET label = EXCLUDED.label,
    href = EXCLUDED.href,
    sort_order = EXCLUDED.sort_order;

INSERT INTO public.smart_user_reports (auth_user_id, report_key)
SELECT 'fc6a1d52-e289-4b1d-905b-356dabc97b16', 'report-generation'
WHERE NOT EXISTS (
  SELECT 1
  FROM public.smart_user_reports
  WHERE auth_user_id = 'fc6a1d52-e289-4b1d-905b-356dabc97b16'
    AND report_key = 'report-generation'
);
