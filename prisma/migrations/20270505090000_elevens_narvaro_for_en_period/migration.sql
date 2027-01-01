-- Elevens hela närvaro, en period i taget.
--
--   app.pupil_own_attendance_between(p_from, p_to)   for a signed-in, active pupil: their own marks on the lessons held between the two
--                                                    days (both counted), each with the lesson's day, start, end and subject, also where
--                                                    the lesson is one of a class or a teaching group they have since left. In the order
--                                                    of the lessons. Nothing else of the mark.
--
-- It is app.pupil_own_attendance() (20270427090000) without that one's limit of 200, and the same door: whose marks they are is the
-- token's to say. A mark nobody has taken (UNKNOWN) and a lesson that was not held say nothing of where the pupil was, as in the
-- guardian's answer (20270424090000) and in the school's sums, and are left out.
--
-- The school is a test of the row a key has found (IS NOT DISTINCT FROM, which no index answers). The marks are looked up from the pupil
-- and each lesson from its mark (LATERAL ... OFFSET 0), by those keys alone: the period and the status are asked of the row the lesson's
-- key gives. So the answer keeps its time in a database without statistics (20270429100000), where a period beside the key can be taken
-- for the way in, and every school's lessons of it read for each mark.
--
-- Apply it before the code that calls it. No row is changed and no table is locked; the running API does not call it, and the function
-- without arguments stays for it.

CREATE FUNCTION app.pupil_own_attendance_between(p_from date, p_to date)
RETURNS TABLE (status text, day date, starts_at timestamptz, ends_at timestamptz, subject text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  -- One row when the caller is an active pupil of the school they are signed in to, none otherwise; everything below hangs on it.
  WITH me AS MATERIALIZED (
    SELECT u."id", u."schoolId" AS school
      FROM "Users" u
     WHERE u."id" = (SELECT app.current_user_id())
       AND u."schoolId" IS NOT DISTINCT FROM (SELECT app.current_school_id())
       AND u."role" = 'STUDENT'
       AND u."isActive"
  )
  SELECT a."status"::text, l."date", l."startsAt", l."endsAt", su."name"::text
    FROM me
   CROSS JOIN LATERAL (
         SELECT r."id", r."status", r."calendarLessonId"
           FROM "AttendanceRecords" r
          WHERE r."studentId" = me."id" AND r."schoolId" IS NOT DISTINCT FROM me.school AND r."status" <> 'UNKNOWN'
         OFFSET 0) a
   CROSS JOIN LATERAL (
         SELECT c."date", c."startsAt", c."endsAt", c."subjectId", c."status"
           FROM "CalendarLessons" c
          WHERE c."id" = a."calendarLessonId" AND c."schoolId" IS NOT DISTINCT FROM me.school
         OFFSET 0) l
    JOIN "Subjects" su ON su."id" = l."subjectId"
   WHERE l."date" BETWEEN p_from AND p_to AND l."status" IN ('SCHEDULED', 'COMPLETED')
   ORDER BY l."startsAt", l."endsAt", a."id"
$$;

COMMENT ON FUNCTION app.pupil_own_attendance_between(date, date) IS
  'For an active STUDENT: their own marks on the lessons held in the period, with the lesson''s day, times and subject; never a note, a teacher or who marked.';

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.pupil_own_attendance_between(date, date) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.pupil_own_attendance_between(date, date) FROM %I', r);
    END IF;
  END LOOP;
  -- A bare Postgres without app_authenticated has no API role to give it to (20261026100000).
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.pupil_own_attendance_between(date, date) TO "app_authenticated";
  END IF;
END
$$;
