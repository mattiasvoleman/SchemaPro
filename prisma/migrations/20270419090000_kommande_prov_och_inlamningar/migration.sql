-- Kommande prov och läxor (U1, PR 1): en lärare säger när ett prov eller en inlämning är, och eleven och vårdnadshavaren ser det framåt.
--
-- ## Vad som skapas
--
--   "ComingTasks"                  a test or a hand-in of one group, one subject and one date
--   "ComingTaskSettings"           the school's weekly limit for the warning; no row means 3, NULL means no warning
--   "LessonLogs"."homeworkDueDate" the day a lesson's homework is due, when the teacher says one
--
-- Homework is written in one place, the lesson's log; a test or a hand-in is not a lesson's and is not written there. A task is kept by group, subject and date and not by
-- calendar lesson: a publication and a moved lesson rewrite calendar rows, and the date was promised to the pupils. One row per group: two classes with the same test are two
-- rows. No files, no results, no row of a single pupil.
--
--   "title"            trimmed, one line, 1..120 characters; "details" NULL or trimmed, 1..1000 characters.
--   "cancelledAt"      the task is called off (*Utgår*) and still listed until its date.
--   "createdById", "updatedById"
--                      written from the claims by a BEFORE trigger (app.coming_task_written_by), ON DELETE SET NULL: the row stays without a name.
--   ("studentGroupId", "academicYearId", "schoolId") -> StudentGroups and ("subjectId", "schoolId") -> Subjects, ON DELETE CASCADE: a task goes with its group and subject.
--   "homeworkDueDate"  only beside a homework text (LessonLogs_due_date_has_homework). That it is not before the lesson is the gateway's to ask: a CHECK cannot read the lesson,
--                      and a lesson may be moved past the date afterwards. It goes with the log, and the log with its calendar row.
--
-- ## Who reads
--
--   staff (SCHOOL_ADMIN, TEACHER)   every task of the school
--   STUDENT                         the tasks of their class and of their teaching groups
--   GUARDIAN                        the same for each child who is NOT of age. A pupil of age is left out for the guardian from the start
--                                   (app.current_guardian_adult_child_ids); a guardian with a minor in the same group reads the row through the minor, and the gateway lists it
--                                   for the minor alone.
--   a pupil in a replacing group (SvA for svenska) does not read the class's task in the replaced subject, by the calendar's rule (app.pupil_is_replaced_in).
--
-- A dated homework is read as the lesson's log is read today, a guardian of a pupil of age included: the gateway leaves it out of *Kommande* for them, and the schedule, the
-- homework line, attendance and absence reports are a change of their own.
--
-- ## Who writes a task
--
--   a teacher, or an administrator who teaches, for a group and a subject when app.writes_coming_task says so:
--       the class teacher (klasslärare) of the group, or of the class a half is of; or
--       the teacher of the group's post in the subject (main, co-teacher or a share; a half also by its class's post); or
--       a teacher of a dated lesson of that group and subject from today on, other than as its substitute
--       and other than of an activity's replacement lesson (an exam's invigilator does not teach the subject).
--     A mentor who does not teach the subject does not write, and a substitute for a day does not. The right follows the teaching and not the writer: after a handover
--     the new teacher changes what the old one wrote.
--   a SCHOOL_ADMIN who writes DRIFT: any task of the school.
--
-- ## Planned exams
--
-- "Exams" and its tables are the administrators'; nothing here opens them. app.coming_exams(from, to) answers name, subject, group, date and clock, and no person, for an exam
-- that is laid: a sitting with an approved booking, an activity that is not removed and a batch that is not reversed. Never a window, never a proposal. Families get the groups
-- their minor children (or they) sit in; staff the school's.
--
-- ## Beside the live API: every lock at once, or none
--
-- The new keys reference Schools, StudentGroups, Subjects and Users, and LessonLogs gains a column. All are taken NOWAIT inside one subtransaction and tried again after 50 ms
-- (policy-migration-lock-order), so the migration never waits while it holds a lock. After 30 s it stops with nothing done and can be rerun. The API before this one reads none
-- of the new things and writes LessonLogs without the column, so it works unchanged between this migration and the deploy.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools", "StudentGroups", "Subjects", "Users" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "LessonLogs" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools, StudentGroups, Subjects, Users and LessonLogs were not free at once in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- The homework's due date
-- ---------------------------------------------------------------------------

ALTER TABLE "LessonLogs" ADD COLUMN "homeworkDueDate" DATE;
ALTER TABLE "LessonLogs"
    ADD CONSTRAINT "LessonLogs_due_date_has_homework" CHECK ("homeworkDueDate" IS NULL OR "homework" IS NOT NULL);
-- Partial: most logs never get a date. schema.prisma cannot state it, and Prisma's differ leaves it alone.
CREATE INDEX "LessonLogs_schoolId_homeworkDueDate_idx" ON "LessonLogs"("schoolId", "homeworkDueDate")
    WHERE "homeworkDueDate" IS NOT NULL;

-- ---------------------------------------------------------------------------
-- ComingTasks and the school's limit
-- ---------------------------------------------------------------------------

CREATE TYPE "ComingTaskKind" AS ENUM ('EXAM', 'HAND_IN');

CREATE TABLE "ComingTasks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId" UUID NOT NULL,
    "academicYearId" UUID NOT NULL,
    "studentGroupId" UUID NOT NULL,
    "subjectId" UUID NOT NULL,
    "kind" "ComingTaskKind" NOT NULL,
    "title" TEXT NOT NULL,
    "details" TEXT,
    "dueDate" DATE NOT NULL,
    "cancelledAt" TIMESTAMPTZ(6),
    "createdById" UUID,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComingTasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ComingTasks_title_is_one_line" CHECK (
        "title" = btrim("title", E' \t\r\n')
        AND char_length("title") BETWEEN 1 AND 120
        AND "title" !~ E'[\\r\\n]'
    ),
    CONSTRAINT "ComingTasks_details_written" CHECK (
        "details" IS NULL OR (
            "details" = btrim("details", E' \t\r\n')
            AND char_length("details") BETWEEN 1 AND 1000
        )
    )
);

CREATE INDEX "ComingTasks_schoolId_dueDate_idx" ON "ComingTasks"("schoolId", "dueDate");
CREATE INDEX "ComingTasks_studentGroupId_dueDate_idx" ON "ComingTasks"("studentGroupId", "dueDate");
CREATE INDEX "ComingTasks_subjectId_schoolId_idx" ON "ComingTasks"("subjectId", "schoolId");
CREATE INDEX "ComingTasks_createdById_idx" ON "ComingTasks"("createdById");
CREATE INDEX "ComingTasks_updatedById_idx" ON "ComingTasks"("updatedById");

ALTER TABLE "ComingTasks"
    ADD CONSTRAINT "ComingTasks_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ComingTasks"
    ADD CONSTRAINT "ComingTasks_studentGroupId_academicYearId_schoolId_fkey" FOREIGN KEY ("studentGroupId", "academicYearId", "schoolId")
    REFERENCES "StudentGroups"("id", "academicYearId", "schoolId") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "ComingTasks"
    ADD CONSTRAINT "ComingTasks_subjectId_schoolId_fkey" FOREIGN KEY ("subjectId", "schoolId")
    REFERENCES "Subjects"("id", "schoolId") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "ComingTasks"
    ADD CONSTRAINT "ComingTasks_createdById_schoolId_fkey" FOREIGN KEY ("createdById", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON UPDATE NO ACTION ON DELETE SET NULL ("createdById");
ALTER TABLE "ComingTasks"
    ADD CONSTRAINT "ComingTasks_updatedById_schoolId_fkey" FOREIGN KEY ("updatedById", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON UPDATE NO ACTION ON DELETE SET NULL ("updatedById");

CREATE TABLE "ComingTaskSettings" (
    "schoolId" UUID NOT NULL,
    "weeklyLimit" INTEGER DEFAULT 3,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComingTaskSettings_pkey" PRIMARY KEY ("schoolId"),
    CONSTRAINT "ComingTaskSettings_weeklyLimit_range" CHECK ("weeklyLimit" IS NULL OR "weeklyLimit" BETWEEN 1 AND 20)
);

ALTER TABLE "ComingTaskSettings"
    ADD CONSTRAINT "ComingTaskSettings_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Who the family's pupils are, and what reaches them
-- ---------------------------------------------------------------------------

-- The pupils whose coming work the caller is shown: a pupil themself, a guardian's children who are not of age. Internal: the functions below ask it.
CREATE FUNCTION app.current_coming_pupil_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT CASE app.current_user_role()
           WHEN 'STUDENT' THEN array_remove(ARRAY[app.current_user_id()], NULL)
           WHEN 'GUARDIAN' THEN ARRAY(SELECT child FROM unnest(app.current_guardian_child_ids()) AS child
                                       WHERE NOT child = ANY (app.current_guardian_adult_child_ids()))
           ELSE '{}'::uuid[]
         END
$$;

CREATE FUNCTION app.current_coming_group_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(array_agg(DISTINCT x.id), '{}'::uuid[])
    FROM (
      SELECT u."studentGroupId" AS id
        FROM "Users" u
       WHERE u."id" = ANY (app.current_coming_pupil_ids()) AND u."schoolId" = app.current_school_id() AND u."studentGroupId" IS NOT NULL
      UNION
      SELECT m."studentGroupId"
        FROM "StudentGroupMembers" m
       WHERE m."studentId" = ANY (app.current_coming_pupil_ids()) AND m."schoolId" = app.current_school_id()
    ) x
$$;

-- The calendar's rule for a replacing group (app.current_student_replaced_lesson_ids), asked of a group and a subject. Not granted to anybody: it answers about any pupil.
CREATE FUNCTION app.pupil_is_replaced_in(p_pupil uuid, p_group uuid, p_subject uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM "StudentGroups" g
      JOIN "StudentGroupMembers" m ON m."studentId" = p_pupil AND m."schoolId" = g."schoolId"
      JOIN "StudentGroups" r ON r."id" = m."studentGroupId" AND r."schoolId" = g."schoolId"
     WHERE g."id" = p_group
       AND r."replacesSubjectId" = p_subject
       AND r."academicYearId" = g."academicYearId"
       -- A teaching group's own members keep what is said to it, the replacing group itself among them.
       AND NOT (g."kind" = 'TEACHING_GROUP' AND g."halfOfId" IS NULL
                AND EXISTS (SELECT 1 FROM "StudentGroupMembers" own
                             WHERE own."studentGroupId" = g."id" AND own."studentId" = p_pupil AND own."schoolId" = g."schoolId"))
  )
$$;

CREATE FUNCTION app.family_reads_coming(p_group uuid, p_subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM unnest(app.current_coming_pupil_ids()) AS pupil
     WHERE (EXISTS (SELECT 1 FROM "Users" u
                     WHERE u."id" = pupil AND u."schoolId" = app.current_school_id() AND u."studentGroupId" = p_group)
            OR EXISTS (SELECT 1 FROM "StudentGroupMembers" m
                        WHERE m."studentId" = pupil AND m."schoolId" = app.current_school_id() AND m."studentGroupId" = p_group))
       AND NOT app.pupil_is_replaced_in(pupil, p_group, p_subject)
  )
$$;

-- ---------------------------------------------------------------------------
-- Who writes a task
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.writes_coming_task(p_group uuid, p_subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM "StudentGroups" g
     CROSS JOIN (SELECT app.current_user_id() AS id, app.current_school_id() AS school) me
     WHERE g."id" = p_group
       AND g."schoolId" = me.school
       AND me.id IS NOT NULL
       AND (app.current_user_role() = 'TEACHER' OR app.current_user_teaches())
       AND (
         EXISTS (SELECT 1 FROM "ClassTeacherAppointments" a
                  WHERE a."schoolId" = me.school AND a."userId" = me.id AND a."studentGroupId" IN (g."id", g."halfOfId"))
         OR EXISTS (SELECT 1 FROM "TeachingRequirements" p
                     WHERE p."schoolId" = me.school AND p."academicYearId" = g."academicYearId" AND p."subjectId" = p_subject
                       AND p."studentGroupId" IN (g."id", g."halfOfId")
                       AND (me.id IN (p."teacherId", p."coTeacherId")
                            OR EXISTS (SELECT 1 FROM "TeachingRequirementShares" s
                                        WHERE s."requirementId" = p."id" AND s."schoolId" = me.school AND s."teacherId" = me.id)))
         OR EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t
                      JOIN "CalendarLessons" l ON l."id" = t."calendarLessonId" AND l."schoolId" = t."schoolId"
                     WHERE t."schoolId" = me.school AND t."teacherId" = me.id AND t."role" <> 'SUBSTITUTE'
                       AND l."subjectId" = p_subject AND l."date" >= app.school_today()
                       -- An activity's replacement lesson (an exam's invigilators, a theme day's leaders) is no teaching of the subject.
                       AND NOT EXISTS (SELECT 1 FROM "ScheduleActivityLessons" r
                                        WHERE r."calendarLessonId" = l."id" AND r."schoolId" = l."schoolId")
                       AND (l."studentGroupId" IN (g."id", g."halfOfId")
                            OR EXISTS (SELECT 1 FROM "CalendarLessonGroups" x
                                        WHERE x."calendarLessonId" = l."id" AND x."schoolId" = l."schoolId"
                                          AND x."studentGroupId" IN (g."id", g."halfOfId"))))
       )
  )
$$;

-- ---------------------------------------------------------------------------
-- Planned exams, as far as they are laid
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.coming_exams(p_from date, p_to date)
RETURNS TABLE ("examId" uuid, "studentGroupId" uuid, "subjectId" uuid, "name" text, "date" date, "startTime" time, "endTime" time)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH me AS (SELECT app.current_school_id() AS school, app.current_user_role() AS role),
  laid AS (
    SELECT e."id", e."subjectId", e."name",
           min(b."startsAt") AT TIME ZONE s."timezone" AS starts,
           max(b."endsAt") AT TIME ZONE s."timezone" AS ends
      FROM me
      JOIN "Schools" s ON s."id" = me.school
      JOIN "Exams" e ON e."schoolId" = me.school
      JOIN "ScheduleActivities" a ON a."id" = e."activityId" AND a."schoolId" = e."schoolId" AND a."removedAt" IS NULL
      JOIN "CancellationBatches" c ON c."id" = a."batchId" AND c."schoolId" = a."schoolId" AND c."reversedAt" IS NULL
      JOIN "ExamSittings" si ON si."examId" = e."id" AND si."schoolId" = e."schoolId"
      JOIN "RoomBookings" b ON b."id" = si."bookingId" AND b."schoolId" = e."schoolId" AND b."status" = 'APPROVED'
     GROUP BY e."id", e."subjectId", e."name", s."timezone"
  )
  SELECT l."id", g."studentGroupId", l."subjectId", l."name", l.starts::date, l.starts::time, l.ends::time
    FROM laid l
    JOIN "ExamGroups" g ON g."examId" = l."id"
   CROSS JOIN me
   WHERE l.starts::date BETWEEN p_from AND p_to
     AND (me.role IN ('SCHOOL_ADMIN', 'TEACHER')
          OR (me.role IN ('STUDENT', 'GUARDIAN') AND app.family_reads_coming(g."studentGroupId", l."subjectId")))
$$;

COMMENT ON FUNCTION app.current_coming_pupil_ids() IS
  'Kommande (20270419090000): the pupils whose coming work the caller is shown: a pupil themself, a guardian''s children who are not of age.';
COMMENT ON FUNCTION app.current_coming_group_ids() IS
  'Kommande (20270419090000): the classes and teaching groups of app.current_coming_pupil_ids().';
COMMENT ON FUNCTION app.pupil_is_replaced_in(uuid, uuid, uuid) IS
  'Kommande (20270419090000): whether a replacing group keeps the pupil from the group''s work in the subject, by the calendar''s rule. Granted to nobody.';
COMMENT ON FUNCTION app.family_reads_coming(uuid, uuid) IS
  'Kommande (20270419090000): whether one of the caller''s pupils is in the group and is not replaced in the subject.';
COMMENT ON FUNCTION app.writes_coming_task(uuid, uuid) IS
  'Kommande (20270419090000): whether the calling teacher writes a task of the group and subject: its klasslärare, its post''s teacher, or a teacher of a coming lesson of it who is not its substitute.';
COMMENT ON FUNCTION app.coming_exams(date, date) IS
  'Kommande (20270419090000): laid exams of the caller''s school with group, subject, date and clock and no person; families get their pupils'' groups.';

-- ---------------------------------------------------------------------------
-- Who wrote it: the claims' user, whatever the writer sends
-- ---------------------------------------------------------------------------

-- The key's ON DELETE SET NULL is an update another trigger makes: stamped, it would name whoever removed the person.
CREATE FUNCTION app.coming_task_written_by() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
DECLARE
  me uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  me := app.current_user_id();
  -- Only a write with no user at all, the owner's, keeps what it sends.
  IF me IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW."createdById" := me;
  ELSE
    NEW."createdById" := OLD."createdById";
  END IF;
  NEW."updatedById" := me;
  RETURN NEW;
END
$$;

COMMENT ON FUNCTION app.coming_task_written_by() IS
  'Kommande (20270419090000): a task''s createdById and updatedById are the claims'' user.';

CREATE TRIGGER "ComingTasks_written_by_the_writer"
    BEFORE INSERT OR UPDATE ON "ComingTasks"
    FOR EACH ROW EXECUTE FUNCTION app.coming_task_written_by();

-- ---------------------------------------------------------------------------
-- Row-level security, grants
-- ---------------------------------------------------------------------------

ALTER TABLE "ComingTasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ComingTaskSettings" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;

  CREATE POLICY "coming_tasks_staff_select" ON "ComingTasks"
      FOR SELECT TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) IN ('SCHOOL_ADMIN', 'TEACHER'));
  -- The array first: it is one initplan, and the function is then asked only of the caller's groups.
  CREATE POLICY "coming_tasks_family_select" ON "ComingTasks"
      FOR SELECT TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) IN ('STUDENT', 'GUARDIAN')
             AND "studentGroupId" = ANY ((select app.current_coming_group_ids())::uuid[])
             AND app.family_reads_coming("studentGroupId", "subjectId"));
  CREATE POLICY "coming_tasks_teacher_insert" ON "ComingTasks"
      FOR INSERT TO "app_authenticated"
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND app.writes_coming_task("studentGroupId", "subjectId"));
  CREATE POLICY "coming_tasks_teacher_update" ON "ComingTasks"
      FOR UPDATE TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND app.writes_coming_task("studentGroupId", "subjectId"))
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND app.writes_coming_task("studentGroupId", "subjectId"));
  CREATE POLICY "coming_tasks_teacher_delete" ON "ComingTasks"
      FOR DELETE TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND app.writes_coming_task("studentGroupId", "subjectId"));
  CREATE POLICY "coming_tasks_admin_insert" ON "ComingTasks"
      FOR INSERT TO "app_authenticated"
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                  AND (select app.current_user_may('DRIFT', true)));
  -- USING does not ask the area (section 106 c).
  CREATE POLICY "coming_tasks_admin_update" ON "ComingTasks"
      FOR UPDATE TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                  AND (select app.current_user_may('DRIFT', true)));
  CREATE POLICY "coming_tasks_admin_delete" ON "ComingTasks"
      FOR DELETE TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
             AND (select app.current_user_may('DRIFT', true)));

  CREATE POLICY "coming_task_settings_staff_select" ON "ComingTaskSettings"
      FOR SELECT TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) IN ('SCHOOL_ADMIN', 'TEACHER'));
  CREATE POLICY "coming_task_settings_admin_insert" ON "ComingTaskSettings"
      FOR INSERT TO "app_authenticated"
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                  AND (select app.current_user_decides()));
  CREATE POLICY "coming_task_settings_admin_update" ON "ComingTaskSettings"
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
    'app.current_coming_pupil_ids()',
    'app.current_coming_group_ids()',
    'app.pupil_is_replaced_in(uuid, uuid, uuid)',
    'app.family_reads_coming(uuid, uuid)',
    'app.writes_coming_task(uuid, uuid)',
    'app.coming_exams(date, date)',
    'app.coming_task_written_by()'];
BEGIN
  FOREACH f IN ARRAY functions LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  -- ALL, so that on Postgres 17 MAINTAIN goes too.
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "ComingTasks" FROM %I', r);
      EXECUTE format('REVOKE ALL ON "ComingTaskSettings" FROM %I', r);
      FOREACH f IN ARRAY functions LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END LOOP;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ComingTasks" TO "app_authenticated";
    GRANT SELECT, INSERT, UPDATE ON "ComingTaskSettings" TO "app_authenticated";
    -- What the policies and the gateway call. Not the pupils behind them, nor the replacing rule.
    GRANT EXECUTE ON FUNCTION app.current_coming_group_ids() TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.family_reads_coming(uuid, uuid) TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.writes_coming_task(uuid, uuid) TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.coming_exams(date, date) TO "app_authenticated";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT ON "ComingTasks" TO "service_role";
    GRANT SELECT ON "ComingTaskSettings" TO "service_role";
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- COMING_REACH: the eleven arms above and no other, every one for the API's
-- role, and no arm of the school's limit names a pupil or a guardian.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  bad text;
  arms int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;
  SELECT string_agg(p.tablename || '.' || p.policyname || ' ' || p.cmd || ' ' || p.roles::text, ', '
                    ORDER BY p.tablename, p.policyname) INTO bad
    FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename IN ('ComingTasks', 'ComingTaskSettings')
     AND NOT (p.roles = '{app_authenticated}'::name[]
              AND p.permissive = 'PERMISSIVE'
              AND (p.tablename, p.policyname, p.cmd) IN (
                    ('ComingTasks', 'coming_tasks_staff_select', 'SELECT'),
                    ('ComingTasks', 'coming_tasks_family_select', 'SELECT'),
                    ('ComingTasks', 'coming_tasks_teacher_insert', 'INSERT'),
                    ('ComingTasks', 'coming_tasks_teacher_update', 'UPDATE'),
                    ('ComingTasks', 'coming_tasks_teacher_delete', 'DELETE'),
                    ('ComingTasks', 'coming_tasks_admin_insert', 'INSERT'),
                    ('ComingTasks', 'coming_tasks_admin_update', 'UPDATE'),
                    ('ComingTasks', 'coming_tasks_admin_delete', 'DELETE'),
                    ('ComingTaskSettings', 'coming_task_settings_staff_select', 'SELECT'),
                    ('ComingTaskSettings', 'coming_task_settings_admin_insert', 'INSERT'),
                    ('ComingTaskSettings', 'coming_task_settings_admin_update', 'UPDATE')));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMING_REACH: these arms reach ComingTasks or ComingTaskSettings beyond the eleven of 20270419090000: %', bad;
  END IF;
  SELECT count(*) INTO arms FROM pg_policies
   WHERE schemaname = 'public' AND tablename IN ('ComingTasks', 'ComingTaskSettings');
  IF arms <> 11 THEN
    RAISE EXCEPTION 'COMING_REACH: ComingTasks and ComingTaskSettings have % arms, not the eleven above', arms;
  END IF;
  SELECT string_agg(p.policyname, ', ') INTO bad
    FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 'ComingTaskSettings'
     AND (coalesce(p.qual, '') || coalesce(p.with_check, '')) ~ '(STUDENT|GUARDIAN|guardian)';
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMING_REACH: the school''s limit is staff''s, and these arms name a pupil or a guardian: %', bad;
  END IF;
END
$$;
