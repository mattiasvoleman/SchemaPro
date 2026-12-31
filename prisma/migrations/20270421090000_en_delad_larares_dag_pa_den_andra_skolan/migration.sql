-- Delade lärare, dag för dag: when a shared teacher is busy at another school of the huvudman on ONE date.
--
-- app.shared_teacher_busy (20261217090000) answers from the other school's grundschema alone. On a given date that can double-book three ways: a lesson moved
-- for that week (the old time reads busy and the new one free), a vikarie taken there, and a lesson or activity without a grundschema lesson behind it.
--
-- app.shared_teacher_day(date) answers with ONE SET of busy times:
--   the other school's grundschema on the date (weekday, week parity, dates), without a lesson moved away from that date and clock that the teacher is still on,
--   UNION the dated lessons of that school on the date that the teacher is on, held or to be held.
-- UNION: a time that is both is one row.
--
-- THE GRUNDSCHEMA IS NEVER TAKEN AWAY. A grundschema lesson whose lesson of the date is cancelled, has the teacher replaced or has the teacher away is busy
-- exactly as an ordinary one: a time that disappears, or a row that says which of the two it came from, would tell this school that the teacher is away from the
-- other one. So the database takes the one removal itself (the old time of a moved lesson the teacher is still on) and no caller is told of it. Known rest,
-- accepted: a dated lesson with no grundschema time behind it (an extra lesson, a moved lesson at its new time, a vikariat) drops out of the answer when it is
-- cancelled or the teacher is replaced on it.
--
-- WHO. As shared_teacher_busy: an administrator of the chosen school who reads Schemaläggning; both schools' marks, one login, one huvudman. ONE DIFFERENCE:
-- the chosen school need NOT plan the teacher. A vikarie from the pool has no teaching planned here and is exactly who is asked for. The week read keeps that
-- condition.
--
-- Only times, the other school's id and the minutes between the schools cross: never a subject, group, room, pupil, or why. The times are the ASKING school's
-- wall clock on the date; the two differ only if the schools are set to different timezones.
--
-- ONE DEFINITION FOR BOTH READS OF TIMES. Which rows are one shared teacher is app.shared_teacher_pairs(), and which grundschema lessons a teacher has over
-- some dates is app.shared_teacher_pattern(). The week read and the day read both call them. Both are the owner's alone: the second answers for any school.
-- app.shared_teachers(), which names the pairs and hands out no time, keeps its own wording of the pair rule and is not touched.
--
-- Functions and rights only: no table is locked, no policy changes, and app.shared_teacher_busy keeps its signature, rows and grants, so this can be applied
-- before the code that reads the new function.

-- Neither of the two has a SET clause, so that the planner inlines them into the reads, which pin the search path (as app.reporting_lessons).

-- The chosen school's own row of a teacher and the other school's row of the same login, where both schools have said so.
CREATE FUNCTION app.shared_teacher_pairs()
RETURNS TABLE (own_id uuid, own_school uuid, other_id uuid, other_school uuid)
LANGUAGE sql STABLE AS $$
  SELECT own."id", own."schoolId", other."id", other."schoolId"
    FROM "SharedTeacherMarks" mine
    JOIN "Users" own ON own."id" = mine."teacherId" AND own."schoolId" = mine."schoolId"
    JOIN "Users" other ON other."authId" = own."authId" AND other."schoolId" = mine."withSchoolId"
    JOIN "SharedTeacherMarks" theirs ON theirs."teacherId" = other."id" AND theirs."withSchoolId" = own."schoolId"
   WHERE mine."schoolId" = (select app.current_school_id())
     AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
     AND (select app.current_user_may('SCHEMALAGGNING', false))
     AND own."isActive" AND own."role" IN ('TEACHER', 'SCHOOL_ADMIN')
     AND other."isActive" AND other."role" IN ('TEACHER', 'SCHOOL_ADMIN')
     AND other."schoolId" = ANY ((select app.same_huvudman_school_ids())::uuid[])
$$;

COMMENT ON FUNCTION app.shared_teacher_pairs() IS
  'Delade lärare: the chosen school''s own staff row and the other school''s active staff row of the same login, both marked. The one definition both reads of another school''s times stand on. The owner''s alone.';

-- One teacher's grundschema lessons at one school whose dates meet [p_from, p_to]: parked lessons left out, a lesson without dates of its own taking the
-- läsår's. The week parity is handed on, not judged: the week read passes it to the gateway, the day read tests its date.
CREATE FUNCTION app.shared_teacher_pattern(p_school uuid, p_teacher uuid, p_from date, p_to date)
RETURNS TABLE (lesson_id uuid, day_of_week integer, start_time time, end_time time, recurrence "LessonRecurrence", start_date date, end_date date)
LANGUAGE sql STABLE AS $$
  SELECT m."id", m."dayOfWeek", m."startTime", m."endTime", m."recurrence", coalesce(m."startDate", y."startDate"), coalesce(m."endDate", y."endDate")
    FROM "MasterLessons" m
    JOIN "AcademicYears" y ON y."id" = m."academicYearId" AND y."schoolId" = m."schoolId"
   WHERE m."schoolId" = p_school
     AND (m."teacherId" = p_teacher OR m."coTeacherId" = p_teacher)
     AND NOT m."isParked"
     AND p_from <= p_to
     AND coalesce(m."startDate", y."startDate") <= p_to
     AND coalesce(m."endDate", y."endDate") >= p_from
$$;

COMMENT ON FUNCTION app.shared_teacher_pattern(uuid, uuid, date, date) IS
  'Delade lärare: one teacher''s grundschema lessons at one school over some dates, parked ones left out. The one definition both reads of another school''s times stand on. The owner''s alone: it answers for any school.';

-- The week read, on the two rules above. Its condition that the chosen school plans the teacher is its own and stands. Same signature, columns and rows.
CREATE OR REPLACE FUNCTION app.shared_teacher_busy(p_from date, p_to date)
RETURNS TABLE (teacher_id uuid, school_id uuid, day_of_week integer, start_time time, end_time time,
               recurrence "LessonRecurrence", start_date date, end_date date, travel_minutes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT sh.own_id, sh.other_school, m.day_of_week, m.start_time, m.end_time, m.recurrence, m.start_date, m.end_date, tt."minutes"
    FROM app.shared_teacher_pairs() sh
   CROSS JOIN LATERAL app.shared_teacher_pattern(sh.other_school, sh.other_id, p_from, p_to) m
    LEFT JOIN "SchoolTravelTimes" tt ON tt."schoolAId" = least(sh.own_school, sh.other_school)
                                    AND tt."schoolBId" = greatest(sh.own_school, sh.other_school)
   -- The chosen school plans teaching for the teacher.
   WHERE EXISTS (SELECT 1 FROM "TeachingRequirements" r
                  WHERE r."schoolId" = sh.own_school AND (r."teacherId" = sh.own_id OR r."coTeacherId" = sh.own_id))
      OR EXISTS (SELECT 1 FROM "TeachingRequirementShares" s
                  WHERE s."schoolId" = sh.own_school AND s."teacherId" = sh.own_id)
      OR EXISTS (SELECT 1 FROM "MasterLessons" ml
                  WHERE ml."schoolId" = sh.own_school AND (ml."teacherId" = sh.own_id OR ml."coTeacherId" = sh.own_id))
   ORDER BY sh.own_id, sh.other_school, m.day_of_week, m.start_time, m.end_time
$$;

-- One date. See the preamble.
CREATE FUNCTION app.shared_teacher_day(p_date date)
RETURNS TABLE (teacher_id uuid, school_id uuid, start_time time, end_time time, travel_minutes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH shared AS (
    SELECT p.own_id, p.own_school, p.other_id, p.other_school, theirs."timezone" AS tz, mine."timezone" AS own_tz
      FROM app.shared_teacher_pairs() p
      JOIN "Schools" theirs ON theirs."id" = p.other_school
      JOIN "Schools" mine ON mine."id" = p.own_school
     WHERE p_date IS NOT NULL
  ),
  busy AS (
    -- The grundschema on the date, in the asking school's clock.
    SELECT sh.own_id, sh.own_school, sh.other_school,
           (((p_date + m.start_time) AT TIME ZONE sh.tz) AT TIME ZONE sh.own_tz)::time AS start_time,
           (((p_date + m.end_time) AT TIME ZONE sh.tz) AT TIME ZONE sh.own_tz)::time AS end_time
      FROM shared sh
     CROSS JOIN LATERAL app.shared_teacher_pattern(sh.other_school, sh.other_id, p_date, p_date) m
     WHERE m.day_of_week = extract(isodow FROM p_date)
       -- ISO week numbers, as src/calendar/lesson-recurrence.ts counts them.
       AND (m.recurrence = 'ALL_WEEKS' OR (m.recurrence = 'ODD_WEEKS') = (extract(week FROM p_date)::integer % 2 = 1))
       -- Not one moved away from exactly this date and clock, the teacher still on the row. A move back to the clock takes the mark off
       -- (src/calendar/moved-from.ts).
       AND NOT EXISTS (SELECT 1
                         FROM "CalendarLessons" l
                         JOIN "CalendarLessonTeachers" t
                           ON t."calendarLessonId" = l."id" AND t."schoolId" = l."schoolId" AND t."teacherId" = sh.other_id
                        WHERE l."schoolId" = sh.other_school
                          AND l."movedFromDate" = p_date
                          AND l."masterLessonId" = m.lesson_id
                          AND l."status" <> 'CANCELLED'
                          AND (l."movedFromStartsAt" AT TIME ZONE sh.tz)::time = m.start_time
                          AND (l."movedFromEndsAt" AT TIME ZONE sh.tz)::time = m.end_time)
    UNION
    SELECT sh.own_id, sh.own_school, sh.other_school,
           (l."startsAt" AT TIME ZONE sh.own_tz)::time, (l."endsAt" AT TIME ZONE sh.own_tz)::time
      FROM shared sh
      JOIN "CalendarLessons" l
        ON l."schoolId" = sh.other_school AND l."date" = p_date AND l."status" IN ('SCHEDULED', 'COMPLETED')
      JOIN "CalendarLessonTeachers" t
        ON t."calendarLessonId" = l."id" AND t."schoolId" = l."schoolId" AND t."teacherId" = sh.other_id
  )
  SELECT b.own_id, b.other_school, b.start_time, b.end_time, tt."minutes"
    FROM busy b
    LEFT JOIN "SchoolTravelTimes" tt ON tt."schoolAId" = least(b.own_school, b.other_school)
                                    AND tt."schoolBId" = greatest(b.own_school, b.other_school)
   ORDER BY b.own_id, b.other_school, b.start_time, b.end_time
$$;

COMMENT ON FUNCTION app.shared_teacher_day(date) IS
  'Delade lärare: when each shared teacher is busy at another school of the huvudman on one date: one set of times, the grundschema (less a lesson moved away) and the dated lessons the teacher is on. Times and the school only, never why. For an administrator.';

DO $$
DECLARE
  fn text;
  r text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'app.shared_teacher_pairs()',
    'app.shared_teacher_pattern(uuid, uuid, date, date)',
    'app.shared_teacher_day(date)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated', 'supabase_auth_admin'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.shared_teacher_day(date) TO "app_authenticated";
  END IF;
END
$$;
