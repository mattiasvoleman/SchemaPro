-- Vårdnadshavaren ser barnets frånvaro, om skolan har slagit på det (N1).
--
-- A school decides ("GuardianAttendanceSettings", off while there is no row). While it is on, a guardian reads, for a linked pupil who
-- is active and not of age: each lesson's day, times and subject, the mark or none, and whether an absence report or a granted leave
-- covers it. Nothing else: not the note, not who wrote the mark or when, no teacher, no room, no other pupil. No arm on
-- "AttendanceRecords" is added, since a row arm gives the note with the mark.
--
--   "GuardianAttendanceSettings"                     the school's switch; its administrators read it, those who decide write it
--   app.guardian_attendance_window()                 for a guardian: is the switch on, and from which day are the marks kept
--   app.guardian_child_attendance(pupil, from, to)   the rows; it asks the role, the link, the age, the switch and the retention itself
--
-- WHICH LESSONS. A mark of the pupil's is shown wherever it is. A lesson without one is the pupil's when it has ended, was held
-- (SCHEDULED or COMPLETED, with a teacher who was not away over it) and the pupil was expected: named on it, in a class of theirs on
-- that day ("StudentEnrollments"), or in a teaching group of theirs. A teaching group has no history, and its member rows are written
-- anew every time the members are saved, so its lessons count from the day the member row was written or from the pupil's first mark
-- in the group, whichever is earlier: a lesson before the pupil joined is never said to be theirs. The day's move and the replacing
-- groups (20261211090000) take the pupil off a lesson as they do in the family's week, and so does a mark of theirs on another lesson
-- at the same time.
--
-- HOW LONG BACK. Never before the cutoff of the shortest period the school has ever chosen for attendance: a day before it may have
-- lost its marks, and would read as a day nobody reported (app.lessons_without_attendance, 20270420090000).
--
-- A table, three functions and their rights. Apply it before the code that reads them; the running API reads none of it.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools", "Users" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools and Users were not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270424090000_vardnadshavaren_ser_barnets_franvaro first)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE TABLE "GuardianAttendanceSettings" (
    "schoolId"    UUID NOT NULL,
    "shares"      BOOLEAN NOT NULL DEFAULT false,
    "updatedById" UUID,
    "createdAt"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GuardianAttendanceSettings_pkey" PRIMARY KEY ("schoolId")
);

ALTER TABLE "GuardianAttendanceSettings"
    ADD CONSTRAINT "GuardianAttendanceSettings_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GuardianAttendanceSettings"
    ADD CONSTRAINT "GuardianAttendanceSettings_updatedById_schoolId_fkey" FOREIGN KEY ("updatedById", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON UPDATE NO ACTION ON DELETE SET NULL ("updatedById");
CREATE INDEX "GuardianAttendanceSettings_updatedById_schoolId_idx" ON "GuardianAttendanceSettings"("updatedById", "schoolId");

-- Who turned the switch, and when: the database's word. Another write cannot rename the one who did; only the removal of that person
-- empties the column (ON DELETE SET NULL).
CREATE FUNCTION app.guardian_attendance_settings_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW."shares" IS DISTINCT FROM OLD."shares" THEN
    NEW."updatedById" := app.current_user_id();
    NEW."updatedAt" := now();
  ELSIF NEW."updatedById" IS NOT NULL THEN
    NEW."updatedById" := OLD."updatedById";
    NEW."updatedAt" := OLD."updatedAt";
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "GuardianAttendanceSettings_stamp"
  BEFORE INSERT OR UPDATE ON "GuardianAttendanceSettings"
  FOR EACH ROW EXECUTE FUNCTION app.guardian_attendance_settings_stamp();

CREATE FUNCTION app.guardian_attendance_window()
RETURNS TABLE (shares boolean, kept_from date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH me AS MATERIALIZED (
    SELECT app.current_school_id() AS school WHERE app.current_user_role() = 'GUARDIAN'
  )
  SELECT coalesce((SELECT g."shares" FROM "GuardianAttendanceSettings" g WHERE g."schoolId" = me.school), false),
         app.retention_cutoff(me.school,
           (SELECT min(d."months") FROM "RetentionDecisions" d
             WHERE d."schoolId" = me.school AND d."dataType" = 'ATTENDANCE' AND d."decision" = 'PURGE_AFTER'),
           now())
    FROM me
$$;

COMMENT ON FUNCTION app.guardian_attendance_window() IS
  'For a GUARDIAN: whether the school shows attendance to guardians, and the first day whose marks are kept (null: all). No row for another role.';

CREATE FUNCTION app.guardian_child_attendance(p_student uuid, p_from date, p_to date)
RETURNS TABLE (day date, starts_at timestamptz, ends_at timestamptz, subject text, status text, cover text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  -- One row when this caller may read this pupil now, none otherwise; everything below hangs on it.
  WITH asked AS MATERIALIZED (
    SELECT w.school, s."timezone" AS tz, GREATEST(p_from, w.kept_from) AS from_day
      FROM (SELECT app.current_school_id() AS school, k.kept_from
              FROM app.guardian_attendance_window() k
             WHERE k.shares) w
      JOIN "Schools" s ON s."id" = w.school
     WHERE p_student = ANY (app.current_guardian_child_ids())
       AND NOT app.pupil_has_come_of_age(p_student, w.school)
  ),
  -- Every mark of the pupil's, whatever its day: the first one in a teaching group says since when the group's lessons were theirs.
  marks AS MATERIALIZED (
    SELECT l."id", a."status", l."status" AS lesson, l."studentGroupId" AS g, l."date", l."startsAt", l."endsAt"
      FROM asked
      JOIN "AttendanceRecords" a ON a."studentId" = p_student AND a."schoolId" = asked.school AND a."status" <> 'UNKNOWN'
      JOIN "CalendarLessons" l ON l."id" = a."calendarLessonId" AND l."schoolId" = asked.school
  ),
  member AS MATERIALIZED (
    SELECT m."studentGroupId" AS g,
           LEAST((m."createdAt" AT TIME ZONE asked.tz)::date,
                 (SELECT min(k."date") FROM marks k
                   WHERE k.g = m."studentGroupId"
                      OR EXISTS (SELECT 1 FROM "CalendarLessonGroups" x
                                  WHERE x."calendarLessonId" = k."id" AND x."studentGroupId" = m."studentGroupId"))) AS since
      FROM asked
      JOIN "StudentGroupMembers" m ON m."studentId" = p_student AND m."schoolId" = asked.school
  ),
  -- Each group that was the pupil's, with its days: the classes by their history, the teaching groups from `since`.
  periods AS (
    SELECT e."studentGroupId" AS g, e."validFrom" AS since, e."validTo" AS until
      FROM asked
      JOIN "StudentEnrollments" e ON e."studentId" = p_student AND e."schoolId" = asked.school AND e."studentGroupId" IS NOT NULL
    UNION ALL
    SELECT member.g, member.since, NULL::date FROM member
  ),
  named AS MATERIALIZED (
    SELECT n."calendarLessonId" AS id
      FROM asked
      JOIN "CalendarLessonStudents" n ON n."studentId" = p_student AND n."schoolId" = asked.school
  ),
  expected AS (
    SELECT l."id"
      FROM asked
      JOIN periods p ON true
      JOIN "CalendarLessons" l
        ON l."studentGroupId" = p.g AND l."date" >= GREATEST(p.since, asked.from_day) AND l."date" <= p_to
       AND (p.until IS NULL OR l."date" < p.until)
    UNION
    SELECT l."id"
      FROM asked
      JOIN periods p ON true
      JOIN "CalendarLessonGroups" x ON x."studentGroupId" = p.g
      JOIN "CalendarLessons" l
        ON l."id" = x."calendarLessonId" AND l."date" >= GREATEST(p.since, asked.from_day) AND l."date" <= p_to
       AND (p.until IS NULL OR l."date" < p.until)
    UNION
    SELECT named.id FROM named
  ),
  replacing AS MATERIALIZED (
    SELECT g."id", g."replacesSubjectId" AS subject, g."academicYearId" AS year
      FROM asked
      JOIN "StudentGroupMembers" m ON m."studentId" = p_student AND m."schoolId" = asked.school
      JOIN "StudentGroups" g ON g."id" = m."studentGroupId" AND g."schoolId" = asked.school
     WHERE g."replacesSubjectId" IS NOT NULL
  ),
  -- The lessons nobody marked the pupil on, and that nobody else answers for.
  unmarked AS (
    SELECT l."id"
      FROM asked
      -- The pupil's lessons first, by their ids: as a join the planner read every lesson of the school and compared each with the pupil's marks.
      JOIN "CalendarLessons" l ON l."id" = ANY (ARRAY(SELECT e."id" FROM expected e)) AND l."schoolId" = asked.school
     WHERE l."date" BETWEEN asked.from_day AND p_to
       AND l."endsAt" <= now()
       AND NOT EXISTS (SELECT 1 FROM "LessonPupilMoves" v
                        WHERE v."fromLessonId" = l."id" AND v."studentId" = p_student AND v."schoolId" = asked.school)
       AND EXISTS (
             SELECT 1 FROM "CalendarLessonTeachers" t
               JOIN "Users" u ON u."id" = t."teacherId" AND u."schoolId" = asked.school AND app.teaches_like(u."role", u."teaches")
              WHERE t."calendarLessonId" = l."id"
                AND NOT EXISTS (SELECT 1 FROM "UserDeactivations" d
                                 WHERE d."userId" = u."id" AND d."startsAt" < l."endsAt"
                                   AND (d."endsAt" IS NULL OR l."endsAt" < d."endsAt"))
                AND NOT EXISTS (SELECT 1 FROM "TeacherAbsences" ab
                                 WHERE ab."schoolId" = asked.school AND ab."userId" = u."id" AND ab."status" = 'ACTIVE'
                                   AND ab."startsAt" < l."endsAt" AND l."startsAt" < ab."endsAt"))
       -- A mark on a lesson that was not held says nothing about where the pupil was at that time.
       AND NOT EXISTS (SELECT 1 FROM marks k
                        WHERE k.lesson IN ('SCHEDULED', 'COMPLETED') AND k."startsAt" < l."endsAt" AND l."startsAt" < k."endsAt")
       -- The replacing groups, as app.calendar_feed_pupil_lessons has them.
       AND (
             l."id" IN (SELECT named.id FROM named)
          OR NOT EXISTS (SELECT 1 FROM replacing r
                           JOIN "StudentGroups" og ON og."id" = l."studentGroupId"
                          WHERE r.subject = l."subjectId" AND r.year = og."academicYearId")
          OR EXISTS (SELECT 1 FROM replacing r
                       JOIN "StudentGroups" og ON og."id" = l."studentGroupId"
                       JOIN "CalendarLessonGroups" x ON x."calendarLessonId" = l."id" AND x."studentGroupId" = r."id"
                      WHERE r.subject = l."subjectId" AND r.year = og."academicYearId")
          OR EXISTS (SELECT 1 FROM "StudentGroups" og
                      WHERE og."id" = l."studentGroupId" AND og."kind" = 'TEACHING_GROUP' AND og."halfOfId" IS NULL
                        AND og."id" IN (SELECT member.g FROM member))
       )
  )
  SELECT l."date", l."startsAt", l."endsAt", su."name"::text, k."status"::text,
         (SELECT CASE WHEN bool_or(r."grantedLeave") THEN 'LEAVE' WHEN count(*) > 0 THEN 'REPORTED' END
            FROM "AbsenceReports" r
           WHERE r."studentId" = p_student AND r."schoolId" = asked.school AND r."date" = l."date"
             -- Without both times it is the whole day; with them it is the school's clock (attendance.service's coveredBy).
             AND (r."startTime" IS NULL OR r."endTime" IS NULL
                  OR ((r."date" + r."startTime") AT TIME ZONE asked.tz < l."endsAt"
                      AND l."startsAt" < (r."date" + r."endTime") AT TIME ZONE asked.tz)))
    FROM asked
    JOIN "CalendarLessons" l
      ON l."id" = ANY (ARRAY(SELECT marks."id" FROM marks UNION ALL SELECT unmarked."id" FROM unmarked)) AND l."schoolId" = asked.school
    JOIN "Subjects" su ON su."id" = l."subjectId"
    LEFT JOIN marks k ON k."id" = l."id"
   WHERE l."date" BETWEEN asked.from_day AND p_to
     AND l."status" IN ('SCHEDULED', 'COMPLETED')
   ORDER BY l."startsAt", l."endsAt", l."id"
$$;

COMMENT ON FUNCTION app.guardian_child_attendance(uuid, date, date) IS
  'The lessons of a linked pupil who is not of age, with the mark or none, for that GUARDIAN while the school shows attendance; never a note, a teacher or who marked.';

-- ---------------------------------------------------------------------------
-- Row-level security, grants
-- ---------------------------------------------------------------------------

ALTER TABLE "GuardianAttendanceSettings" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;

  CREATE POLICY "guardian_attendance_settings_admin_select" ON "GuardianAttendanceSettings"
      FOR SELECT TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) = 'SCHOOL_ADMIN');
  CREATE POLICY "guardian_attendance_settings_admin_insert" ON "GuardianAttendanceSettings"
      FOR INSERT TO "app_authenticated"
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                  AND (select app.current_user_decides()));
  CREATE POLICY "guardian_attendance_settings_admin_update" ON "GuardianAttendanceSettings"
      FOR UPDATE TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                  AND (select app.current_user_decides()));
END
$$;

DO $$
DECLARE
  r text;
  f text;
  functions text[] := ARRAY[
    'app.guardian_attendance_settings_stamp()',
    'app.guardian_attendance_window()',
    'app.guardian_child_attendance(uuid, date, date)'];
BEGIN
  FOREACH f IN ARRAY functions LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  -- ALL, so that on Postgres 17 MAINTAIN goes too.
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "GuardianAttendanceSettings" FROM %I', r);
      FOREACH f IN ARRAY functions LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END LOOP;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT SELECT, INSERT, UPDATE ON "GuardianAttendanceSettings" TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.guardian_attendance_window() TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.guardian_child_attendance(uuid, date, date) TO "app_authenticated";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT ON "GuardianAttendanceSettings" TO "service_role";
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- GUARDIAN_ATTENDANCE_REACH: the three arms above and no other.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  bad text;
  arms int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;
  SELECT string_agg(p.policyname || ' ' || p.cmd || ' ' || p.roles::text, ', ' ORDER BY p.policyname) INTO bad
    FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 'GuardianAttendanceSettings'
     AND NOT (p.roles = '{app_authenticated}'::name[]
              AND p.permissive = 'PERMISSIVE'
              AND (p.policyname, p.cmd) IN (
                    ('guardian_attendance_settings_admin_select', 'SELECT'),
                    ('guardian_attendance_settings_admin_insert', 'INSERT'),
                    ('guardian_attendance_settings_admin_update', 'UPDATE'))
              AND coalesce(p.qual, p.with_check) LIKE '%current_user_role()%= ''SCHOOL_ADMIN''::"UserRole"%'
              AND (p.cmd = 'SELECT' OR p.with_check LIKE '%current_user_decides()%'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'GUARDIAN_ATTENDANCE_REACH: these arms reach GuardianAttendanceSettings beyond the administrators'': %', bad;
  END IF;
  SELECT count(*) INTO arms FROM pg_policies WHERE schemaname = 'public' AND tablename = 'GuardianAttendanceSettings';
  IF arms <> 3 THEN
    RAISE EXCEPTION 'GUARDIAN_ATTENDANCE_REACH: GuardianAttendanceSettings has % arms, not the three above', arms;
  END IF;
END
$$;
