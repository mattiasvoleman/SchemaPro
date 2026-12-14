-- U15 (g720b F1): the page said that the first night would take reminder rows it never takes. app.reporting_remind leaves before it removes anything when the school's
-- teacherReminders is off (20270112090100), so a ledger row older than 60 days of such a school stays for as long as the reminders are off. app.fixed_cleanings_waiting_for
-- counted it all the same. It now counts the reminder ledger only for a school whose reminders are on: the predicate the night deletes by.
-- Nothing is deleted by this and no right is changed: the function is replaced in place (same signature, same grants), the two others it serves are untouched.
CREATE OR REPLACE FUNCTION app.fixed_cleanings_waiting_for(p_school uuid, p_ledger interval)
RETURNS TABLE (absence_months bigint, export_orders bigint, reminders bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  today date;
  first_month date;
BEGIN
  today := (clock_timestamp() AT TIME ZONE coalesce((SELECT s."timezone" FROM "Schools" s WHERE s."id" = p_school), 'Europe/Stockholm'))::date;
  -- The night counts to yesterday (app.absence_stats_trim is asked a day that is over).
  first_month := coalesce(app.absence_stats_window_first(p_school, today - 1), date_trunc('month', (today - 1) - interval '36 months')::date);
  RETURN QUERY SELECT
    (SELECT count(*) FROM "AbsenceStatsMonths" a WHERE a."schoolId" = p_school AND a."month" < first_month),
    (SELECT count(*) FROM "SchoolExports" e WHERE e."schoolId" = p_school AND e."status" IN ('EXPIRED', 'FAILED') AND e."finishedAt" < clock_timestamp() - p_ledger),
    (SELECT count(*) FROM "ReportingReminders" r
      WHERE r."schoolId" = p_school AND r."lessonDate" < today - 60
        AND EXISTS (SELECT 1 FROM "ReportingSettings" s WHERE s."schoolId" = p_school AND s."teacherReminders"));
END
$$;

COMMENT ON FUNCTION app.fixed_cleanings_waiting_for(uuid, interval) IS
  'P3b: the rows each of the three fixed cleanings would remove tonight from a school (absence months, export order rows, reminder rows of a school whose reminders are on), counted by their own predicates. No API role runs it.';
