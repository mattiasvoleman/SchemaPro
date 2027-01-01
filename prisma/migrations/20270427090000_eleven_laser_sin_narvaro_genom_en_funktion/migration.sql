-- Eleven läser sin egen närvaro genom en funktion (N1).
--
--   app.pupil_own_attendance()   for a signed-in, active pupil: their own marks, each with the lesson's day, start, end and subject,
--                                also where the lesson is one of a class or a teaching group they have since left. The latest 200,
--                                latest saved first. Nothing else of the mark. It takes no argument: whose marks they are is the
--                                token's to say, and it asks the role, the school and that the pupil is active itself.
--   "AttendanceRecords"          the pupil's arm is the API role's alone (attendance_student_select TO app_authenticated), as
--                                the other read arms of the table since 20261026100000. No arm of the table is left for
--                                PostgREST's role to read with.
--
-- Apply it before the code that calls the function, and after the release whose pupil pages read through the API is live: the
-- attendance page of the web from before that release shows no marks until it is reloaded. The running API connects as
-- app_authenticated and reads as before.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "AttendanceRecords" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'AttendanceRecords was not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270427090000_eleven_laser_sin_narvaro_genom_en_funktion first)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE FUNCTION app.pupil_own_attendance()
RETURNS TABLE (status text, day date, starts_at timestamptz, ends_at timestamptz, subject text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  -- One row when the caller is an active pupil of the school they are signed in to, none otherwise; everything below hangs on it.
  WITH me AS MATERIALIZED (
    SELECT u."id", u."schoolId" AS school
      FROM "Users" u
     WHERE u."id" = (SELECT app.current_user_id())
       AND u."schoolId" = (SELECT app.current_school_id())
       AND u."role" = 'STUDENT'
       AND u."isActive"
  )
  SELECT a."status"::text, l."date", l."startsAt", l."endsAt", su."name"::text
    FROM me
    JOIN "AttendanceRecords" a ON a."studentId" = me."id" AND a."schoolId" = me.school
    JOIN "CalendarLessons" l ON l."id" = a."calendarLessonId" AND l."schoolId" = me.school
    JOIN "Subjects" su ON su."id" = l."subjectId"
   ORDER BY a."recordedAt" DESC, a."id" DESC
   LIMIT 200
$$;

COMMENT ON FUNCTION app.pupil_own_attendance() IS
  'For an active STUDENT: their own latest 200 marks with the lesson''s day, times and subject; never a note, a teacher or who marked.';

-- ---------------------------------------------------------------------------
-- Grants, and the arm
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.pupil_own_attendance() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.pupil_own_attendance() FROM %I', r);
    END IF;
  END LOOP;

  -- A bare Postgres without app_authenticated has no API role to give either to (20261026100000).
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;
  GRANT EXECUTE ON FUNCTION app.pupil_own_attendance() TO "app_authenticated";
  ALTER POLICY "attendance_student_select" ON "AttendanceRecords" TO "app_authenticated";
END
$$;

-- ---------------------------------------------------------------------------
-- ATTENDANCE_DIRECT_READ: no arm reads the table for a signed-in user but through the API.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  bad text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;
  SELECT string_agg(p.policyname || ' ' || p.cmd || ' ' || p.roles::text, ', ' ORDER BY p.policyname) INTO bad
    FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 'AttendanceRecords'
     AND p.cmd IN ('SELECT', 'ALL')
     AND p.roles && ARRAY['authenticated', 'anon', 'public']::name[];
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'ATTENDANCE_DIRECT_READ: these arms still read AttendanceRecords outside the API: %', bad;
  END IF;
END
$$;
