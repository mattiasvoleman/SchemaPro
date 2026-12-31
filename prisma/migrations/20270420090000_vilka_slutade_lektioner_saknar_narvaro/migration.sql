-- I dag på startsidan: which lessons of one date have ended and have no attendance saved.
--
-- The start page counts them and the lesson page lists them, both from this one function, so the number and the list cannot disagree.
--
-- THE RULE IS NOT WRITTEN HERE. It is app.reporting_lessons, the one Rapporteringsgrad counts by: a lesson that is held (SCHEDULED or COMPLETED), has ended, has pupils, has
-- an active teacher who is not away over it, and no saved register. That function is the owner's alone, since it answers for any school and names teachers, so an
-- administrator asks through this one: the chosen school, lesson ids and nothing else. It takes now() and no other clock, which lets the rule be inlined.
--
-- A function and its rights: no table is locked, no policy changes, and the running API does not call it, so it can be applied before the code that does.

CREATE FUNCTION app.lessons_without_attendance(p_date date)
RETURNS TABLE (lesson_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  -- The caller once, in a CTE the planner may not fold back: the helpers look the person up, and in a filter they would be asked for every lesson read.
  WITH me AS MATERIALIZED (
    SELECT app.current_school_id() AS school, app.current_user_role() AS role
  ),
  -- Gallringen: a day before the cutoff of the shortest period the school has chosen for attendance may have lost its marks, and
  -- would read as a day nobody reported. Nothing is listed for it, as app.reporting_compute counts nothing there.
  kept AS MATERIALIZED (
    SELECT app.retention_cutoff(me.school,
             (SELECT min(d."months") FROM "RetentionDecisions" d
               WHERE d."schoolId" = me.school AND d."dataType" = 'ATTENDANCE' AND d."decision" = 'PURGE_AFTER'),
             now()) AS from_day
      FROM me
  )
  SELECT l.lesson_id
    FROM me
   CROSS JOIN kept
   CROSS JOIN LATERAL app.reporting_lessons(me.school, p_date, p_date, now()) l
   WHERE me.role = 'SCHOOL_ADMIN'
     AND (kept.from_day IS NULL OR p_date >= kept.from_day)
     AND NOT l.reported
   GROUP BY l.lesson_id
$$;

COMMENT ON FUNCTION app.lessons_without_attendance(date) IS
  'I dag: the lessons of the date that have ended without a saved register, by Rapporteringsgrad''s rule (app.reporting_lessons), of the chosen school. Ids only, for an administrator.';

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.lessons_without_attendance(date) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.lessons_without_attendance(date) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.lessons_without_attendance(date) TO "app_authenticated";
  END IF;
END
$$;
