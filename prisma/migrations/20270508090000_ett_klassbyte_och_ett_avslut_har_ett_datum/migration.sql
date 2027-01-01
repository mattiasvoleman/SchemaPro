-- Ett klassbyte och ett avslut har ett datum (E3a).
--
-- A change of a pupil's class, or the end of a pupil's time at school, is planned for a day. A job makes it on that day
-- through the same rules as a hand change, as the SS12000 sync's identity (app.sync_school_id). Nothing else reads the
-- day: class lists, attendance and the schedule follow because the row of "Users" changes then.
--
--   "PupilChanges"                        the plan: one class change (START or MOVE) and one END a pupil may wait for
--   app.pupil_changes_due(limit, now)     the job's door: the rows whose day has come, by id and school
--   app.family_planned_class_changes()    what a pupil or a guardian reads: a start or a move, never an end
--   app.pupil_changes_follow_users()      the bookkeeping: every writer of a class or of "isActive" passes it
--   app.student_enrollments_follow_the_class()   replaced: dates the history with the planned day
--
-- WHO. The school's administrators read the plans; those who may write people (PERSONAL) make, change and remove them.
-- A teacher has no arm. A pupil and a guardian have no arm on the table: they ask the function, which leaves out the END.
-- The sync reads the school's rows and writes only why a change was refused.
--
-- THE DAY. START and MOVE: the first day in the class. END: the last day at school, made the day after. A user cannot write
-- a day that has passed (an END: before yesterday), so no caller can date the history backwards.
--
-- A table, four functions, and one function replaced. Apply it before the code that reads them; the running API reads none
-- of it.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools", "Users", "StudentGroups" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools, Users and StudentGroups were not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270508090000_ett_klassbyte_och_ett_avslut_har_ett_datum first)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE TYPE "PupilChangeKind" AS ENUM ('START', 'MOVE', 'END');

CREATE TABLE "PupilChanges" (
    "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId"       UUID NOT NULL,
    "studentId"      UUID NOT NULL,
    "kind"           "PupilChangeKind" NOT NULL,
    "date"           DATE NOT NULL,
    "studentGroupId" UUID,
    "createdById"    UUID,
    "doneAt"         TIMESTAMPTZ(6),
    "refusedAt"      TIMESTAMPTZ(6),
    "refusedCode"    TEXT,
    "createdAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PupilChanges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PupilChanges_an_end_names_no_class" CHECK ("kind" <> 'END' OR "studentGroupId" IS NULL),
    CONSTRAINT "PupilChanges_a_refusal_says_why" CHECK (("refusedAt" IS NULL) = ("refusedCode" IS NULL)),
    CONSTRAINT "PupilChanges_done_or_refused" CHECK ("doneAt" IS NULL OR "refusedAt" IS NULL)
);

ALTER TABLE "PupilChanges"
    ADD CONSTRAINT "PupilChanges_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PupilChanges"
    ADD CONSTRAINT "PupilChanges_studentId_schoolId_fkey" FOREIGN KEY ("studentId", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON DELETE CASCADE ON UPDATE NO ACTION;
-- A class that is deleted leaves the row, which the job then refuses: the plan does not vanish unseen.
ALTER TABLE "PupilChanges"
    ADD CONSTRAINT "PupilChanges_studentGroupId_schoolId_fkey" FOREIGN KEY ("studentGroupId", "schoolId")
    REFERENCES "StudentGroups"("id", "schoolId") ON DELETE SET NULL ("studentGroupId") ON UPDATE NO ACTION;
ALTER TABLE "PupilChanges"
    ADD CONSTRAINT "PupilChanges_createdById_schoolId_fkey" FOREIGN KEY ("createdById", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON DELETE SET NULL ("createdById") ON UPDATE NO ACTION;

-- Waiting (not done): one class change, and one end, a pupil.
CREATE UNIQUE INDEX "PupilChanges_one_class_change_per_pupil"
    ON "PupilChanges"("studentId") WHERE "kind" IN ('START', 'MOVE') AND "doneAt" IS NULL;
CREATE UNIQUE INDEX "PupilChanges_one_end_per_pupil"
    ON "PupilChanges"("studentId") WHERE "kind" = 'END' AND "doneAt" IS NULL;
CREATE INDEX "PupilChanges_schoolId_studentId_idx" ON "PupilChanges"("schoolId", "studentId");
CREATE INDEX "PupilChanges_waiting_date_idx" ON "PupilChanges"("date") WHERE "doneAt" IS NULL AND "refusedAt" IS NULL;
CREATE INDEX "PupilChanges_studentId_schoolId_idx" ON "PupilChanges"("studentId", "schoolId");
CREATE INDEX "PupilChanges_studentGroupId_schoolId_idx" ON "PupilChanges"("studentGroupId", "schoolId");
CREATE INDEX "PupilChanges_createdById_schoolId_idx" ON "PupilChanges"("createdById", "schoolId");

-- ---------------------------------------------------------------------------
-- What may be written to a plan, and by whom. The referential actions and the bookkeeping write from inside another
-- trigger (pg_trigger_depth() > 1) and pass.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.pupil_changes_are_checked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  today date;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF app.current_sync_school_id() IS NOT NULL THEN
    IF TG_OP <> 'UPDATE'
       OR (to_jsonb(NEW) - ARRAY['refusedAt', 'refusedCode', 'updatedAt'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['refusedAt', 'refusedCode', 'updatedAt']) THEN
      RAISE EXCEPTION 'PUPIL_CHANGES_ARE_PLANNED_BY_PEOPLE: jobbet skriver bara varför ett byte vägrades' USING ERRCODE = 'SS403';
    END IF;
    RETURN NEW;
  END IF;

  IF app.current_user_id() IS NOT NULL THEN
    -- Row-level security refuses everybody but an administrator of the row's school, after this trigger. Answering them here
    -- would tell them what the school's rows hold.
    IF app.current_user_role() IS DISTINCT FROM 'SCHOOL_ADMIN' OR NEW."schoolId" IS DISTINCT FROM app.current_school_id() THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW."doneAt" IS NOT NULL THEN
        RAISE EXCEPTION 'PUPIL_CHANGE_DONE_IS_THE_DATABASES: bara databasen säger att ett byte är gjort' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW."createdById" IS DISTINCT FROM app.current_user_id() THEN
        RAISE EXCEPTION 'PUPIL_CHANGE_IS_PLANNED_IN_ONES_OWN_NAME: den som planerar är den som skriver' USING ERRCODE = 'SS403';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = NEW."studentId" AND u."schoolId" = NEW."schoolId" AND u."role" = 'STUDENT') THEN
        RAISE EXCEPTION 'PUPIL_CHANGE_IS_ABOUT_A_PUPIL: en ändring planeras för en elev i skolan' USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      IF NEW."doneAt" IS DISTINCT FROM OLD."doneAt" THEN
        RAISE EXCEPTION 'PUPIL_CHANGE_DONE_IS_THE_DATABASES: bara databasen säger att ett byte är gjort' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW."studentId" IS DISTINCT FROM OLD."studentId" OR NEW."kind" IS DISTINCT FROM OLD."kind"
         OR NEW."createdById" IS DISTINCT FROM OLD."createdById" THEN
        RAISE EXCEPTION 'PUPIL_CHANGE_KEEPS_WHOSE_AND_WHAT: eleven, slaget och den som planerade ändras inte' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    -- A row that waits after the write has a day that has not passed (a last day: yesterday at the earliest), whatever was changed.
    IF NEW."doneAt" IS NULL THEN
      SELECT (now() AT TIME ZONE s."timezone")::date INTO today FROM "Schools" s WHERE s."id" = NEW."schoolId";
      IF NEW."date" < today - (CASE WHEN NEW."kind" = 'END' THEN 1 ELSE 0 END) THEN
        RAISE EXCEPTION 'PUPIL_CHANGE_DATE_HAS_PASSED: dagen har passerat' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  -- The last day is not before the day of the class change that waits with it.
  IF NEW."doneAt" IS NULL AND (TG_OP = 'INSERT' OR NEW."date" IS DISTINCT FROM OLD."date") AND EXISTS (
       SELECT 1 FROM "PupilChanges" c
        WHERE c."studentId" = NEW."studentId" AND c."id" <> NEW."id" AND c."doneAt" IS NULL
          AND CASE WHEN NEW."kind" = 'END' THEN c."kind" <> 'END' AND c."date" > NEW."date"
                   ELSE c."kind" = 'END' AND c."date" < NEW."date" END) THEN
    RAISE EXCEPTION 'PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS: sista skoldagen ligger före klassbytet' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "PupilChanges_are_checked"
  BEFORE INSERT OR UPDATE ON "PupilChanges"
  FOR EACH ROW EXECUTE FUNCTION app.pupil_changes_are_checked();

-- ---------------------------------------------------------------------------
-- The bookkeeping. A class change or an end that happens, by whichever door, marks the due plan done and takes away the
-- plans it replaces. The läsårsskiftet moves a pupil to a class of ANOTHER läsår: a plan for this year's class stays, and
-- the job refuses it, so a person sees it.
--
-- Its trigger sorts after "Users_enrollment_on_update", which reads the plan's day first.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.pupil_changes_follow_users() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  today date;
BEGIN
  SELECT (now() AT TIME ZONE s."timezone")::date INTO today FROM "Schools" s WHERE s."id" = NEW."schoolId";
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NEW."role" <> 'STUDENT' THEN
    DELETE FROM "PupilChanges" c WHERE c."studentId" = NEW."id" AND c."doneAt" IS NULL;
    RETURN NULL;
  END IF;

  IF OLD."isActive" AND NOT NEW."isActive" THEN
    UPDATE "PupilChanges" c SET "doneAt" = now(), "updatedAt" = now()
     WHERE c."studentId" = NEW."id" AND c."kind" = 'END' AND c."date" < today
       AND c."doneAt" IS NULL AND c."refusedAt" IS NULL;
    DELETE FROM "PupilChanges" c WHERE c."studentId" = NEW."id" AND c."doneAt" IS NULL;
    RETURN NULL;
  END IF;

  IF NEW."studentGroupId" IS DISTINCT FROM OLD."studentGroupId" THEN
    UPDATE "PupilChanges" c SET "doneAt" = now(), "updatedAt" = now()
     WHERE c."studentId" = NEW."id" AND c."kind" IN ('START', 'MOVE') AND c."studentGroupId" = NEW."studentGroupId"
       AND c."date" <= today AND c."doneAt" IS NULL AND c."refusedAt" IS NULL;
    DELETE FROM "PupilChanges" c
     WHERE c."studentId" = NEW."id" AND c."kind" IN ('START', 'MOVE') AND c."doneAt" IS NULL
       AND CASE
             -- To another class: of the läsår the plan is for (or the plan's class is gone).
             WHEN NEW."studentGroupId" IS NOT NULL THEN NOT EXISTS (
               SELECT 1 FROM "StudentGroups" t, "StudentGroups" n
                WHERE t."id" = c."studentGroupId" AND n."id" = NEW."studentGroupId" AND t."academicYearId" <> n."academicYearId")
             -- Out of a class of the active läsår, which is still there.
             ELSE EXISTS (
               SELECT 1 FROM "StudentGroups" o JOIN "AcademicYears" y ON y."id" = o."academicYearId"
                WHERE o."id" = OLD."studentGroupId" AND y."isActive")
           END;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "Users_pupil_changes_follow"
    AFTER UPDATE OF "studentGroupId", "isActive", "role" ON "Users"
    FOR EACH ROW
    WHEN (OLD."studentGroupId" IS DISTINCT FROM NEW."studentGroupId"
          OR OLD."isActive" IS DISTINCT FROM NEW."isActive"
          OR OLD."role" IS DISTINCT FROM NEW."role")
    EXECUTE FUNCTION app.pupil_changes_follow_users();

-- ---------------------------------------------------------------------------
-- The history's day. As 20261010120000 made it, and one thing more: a planned change whose day has come says what day it
-- is, so that a job that runs late writes the same history. The day is read from the plan, never from a caller.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.student_enrollments_follow_the_class() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  tz text;
  today date;
  planned date;
  ends boolean := false;
  want_open boolean := NEW."role" = 'STUDENT' AND NEW."isActive" AND NEW."studentGroupId" IS NOT NULL;
  -- The class asked for and its year.
  g_id uuid;
  g_grade integer;
  y_id uuid;
  y_start date;
  y_end date;
  -- The open row, if any. Flags, not "record IS NULL": a row with one NULL
  -- column (a deleted class) is neither NULL nor NOT NULL.
  has_open boolean;
  o_id uuid;
  o_year uuid;
  o_group uuid;
  o_grade integer;
  o_from date;
  o_year_end date;
  prev uuid;
  last_end date;
  from_day date;
  to_day date;
  hint text;
  hint_match text[];
  hint_day date;
  check_class boolean;
BEGIN
  -- Inside a school's cascade the school is already gone: nothing to record.
  SELECT s."timezone" INTO tz FROM "Schools" s WHERE s."id" = NEW."schoolId";
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  today := (now() AT TIME ZONE tz)::date;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."isActive" AND NOT NEW."isActive" THEN
      -- The END's day is the last at school: the segment closes the day after it.
      ends := true;
      SELECT c."date" + 1 INTO planned FROM "PupilChanges" c
       WHERE c."studentId" = NEW."id" AND c."schoolId" = NEW."schoolId" AND c."kind" = 'END'
         AND c."date" < today AND c."doneAt" IS NULL AND c."refusedAt" IS NULL;
    ELSIF NEW."studentGroupId" IS DISTINCT FROM OLD."studentGroupId" THEN
      SELECT c."date" INTO planned FROM "PupilChanges" c
       WHERE c."studentId" = NEW."id" AND c."schoolId" = NEW."schoolId" AND c."kind" IN ('START', 'MOVE')
         AND c."studentGroupId" = NEW."studentGroupId"
         AND c."date" <= today AND c."doneAt" IS NULL AND c."refusedAt" IS NULL;
    END IF;
    today := coalesce(planned, today);
  END IF;

  -- A class written to the pupil must be a class of the pupil's school,
  -- whether or not a segment opens (an inactive pupil, too). Refused in
  -- Users' own key's words, so the refusal of another school's class id
  -- reads exactly like the refusal of an id that exists nowhere: an existence
  -- oracle for other tenants' classes otherwise (this function runs as the
  -- owner, so a key error raised inside it would name another school's year).
  IF NEW."studentGroupId" IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      check_class := true;
    ELSE
      check_class := want_open OR OLD."studentGroupId" IS DISTINCT FROM NEW."studentGroupId";
    END IF;
    IF check_class AND NOT EXISTS (
         SELECT 1 FROM "StudentGroups" g
          WHERE g."id" = NEW."studentGroupId" AND g."schoolId" = NEW."schoolId") THEN
      RAISE EXCEPTION 'insert or update on table "Users" violates foreign key constraint "Users_studentGroupId_fkey"'
        USING ERRCODE = 'foreign_key_violation',
              DETAIL = 'Key is not present in table "StudentGroups".',
              SCHEMA = 'public',
              TABLE = 'Users',
              CONSTRAINT = 'Users_studentGroupId_fkey';
    END IF;
  END IF;

  IF want_open THEN
    SELECT g."id", g."gradeLevel", y."id", y."startDate", y."endDate"
      INTO g_id, g_grade, y_id, y_start, y_end
      FROM "StudentGroups" g JOIN "AcademicYears" y ON y."id" = g."academicYearId"
     WHERE g."id" = NEW."studentGroupId" AND g."schoolId" = NEW."schoolId";
    IF NOT FOUND THEN
      want_open := false;
    ELSE
      from_day := CASE WHEN today > y_end THEN y_end + 1 ELSE GREATEST(today, y_start) END;
    END IF;
  END IF;

  SELECT e."id", e."academicYearId", e."studentGroupId", e."gradeLevel", e."validFrom"
    INTO o_id, o_year, o_group, o_grade, o_from
    FROM "StudentEnrollments" e
   WHERE e."studentId" = NEW."id" AND e."validTo" IS NULL
     FOR UPDATE;
  has_open := FOUND;
  -- A segment that began after the last day was not ended by it: the day the ending is made is its last.
  IF ends AND planned IS NOT NULL AND has_open AND o_from >= planned THEN
    today := (now() AT TIME ZONE tz)::date;
  END IF;

  IF want_open AND has_open AND o_year <> y_id THEN
    -- The activation's hint: only for a move out of an EARLIER year's class.
    hint := NULLIF(current_setting('app.enrolment_from', true), '');
    IF hint IS NOT NULL THEN
      hint_match := regexp_match(hint, '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9]{4}-[0-9]{2}-[0-9]{2})$');
      IF hint_match IS NOT NULL AND hint_match[1] = y_id::text THEN
        BEGIN
          hint_day := hint_match[2]::date;
        EXCEPTION WHEN others THEN
          hint_day := NULL;
        END;
        IF hint_day IS NOT NULL
           AND hint_day BETWEEN y_start AND LEAST(today, y_end)
           AND EXISTS (SELECT 1 FROM "AcademicYears" oy
                        WHERE oy."id" = o_year AND oy."startDate" < y_start) THEN
          from_day := hint_day;
        END IF;
      END IF;
    END IF;
  END IF;

  IF has_open THEN
    IF want_open AND o_year = y_id AND o_from >= from_day THEN
      -- A correction: the open row has held no day yet.
      IF o_group IS NOT DISTINCT FROM g_id AND o_grade IS NOT DISTINCT FROM g_grade THEN
        RETURN NULL;
      END IF;
      SELECT e."id" INTO prev FROM "StudentEnrollments" e
       WHERE e."studentId" = NEW."id" AND e."academicYearId" = y_id
         AND e."validTo" = o_from AND e."studentGroupId" = g_id;
      IF prev IS NOT NULL THEN
        -- Back to the class it left the same day: one segment, as if never moved.
        DELETE FROM "StudentEnrollments" WHERE "id" = o_id;
        UPDATE "StudentEnrollments"
           SET "validTo" = NULL, "gradeLevel" = g_grade, "updatedAt" = now()
         WHERE "id" = prev;
      ELSE
        UPDATE "StudentEnrollments"
           SET "studentGroupId" = g_id, "gradeLevel" = g_grade,
               "source" = 'RECORDED', "updatedAt" = now()
         WHERE "id" = o_id;
      END IF;
      RETURN NULL;
    END IF;

    IF want_open AND o_year = y_id THEN
      to_day := from_day;
    ELSE
      SELECT y."endDate" INTO o_year_end FROM "AcademicYears" y WHERE y."id" = o_year;
      to_day := LEAST(GREATEST(today, o_from), o_year_end + 1);
    END IF;
    IF to_day IS NULL OR to_day <= o_from THEN
      -- It never held a day.
      DELETE FROM "StudentEnrollments" WHERE "id" = o_id;
    ELSE
      UPDATE "StudentEnrollments" SET "validTo" = to_day, "updatedAt" = now() WHERE "id" = o_id;
    END IF;
  END IF;

  IF NOT want_open THEN
    RETURN NULL;
  END IF;

  -- Never earlier than the end of a segment this pupil already has in the year.
  SELECT max(e."validTo") INTO last_end FROM "StudentEnrollments" e
   WHERE e."studentId" = NEW."id" AND e."academicYearId" = y_id;
  IF last_end IS NOT NULL AND last_end > from_day THEN
    from_day := last_end;
  END IF;

  prev := NULL;
  SELECT e."id" INTO prev FROM "StudentEnrollments" e
   WHERE e."studentId" = NEW."id" AND e."academicYearId" = y_id
     AND e."validTo" = from_day AND e."studentGroupId" = g_id;
  IF prev IS NOT NULL THEN
    UPDATE "StudentEnrollments"
       SET "validTo" = NULL, "gradeLevel" = g_grade, "updatedAt" = now()
     WHERE "id" = prev;
  ELSE
    INSERT INTO "StudentEnrollments"
        ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom", "validTo", "source")
    VALUES (NEW."schoolId", NEW."id", y_id, g_id, g_grade, from_day, NULL, 'RECORDED');
  END IF;
  -- An AFTER trigger's return value is ignored.
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------
-- The job's door, and the family's.
-- ---------------------------------------------------------------------------

-- No claim column and no nightly claim: the job runs every few minutes, and each row is taken FOR UPDATE SKIP LOCKED in
-- the transaction that makes it.
CREATE FUNCTION app.pupil_changes_due(p_limit integer, p_now timestamptz DEFAULT now())
RETURNS TABLE (id uuid, school_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'PUPIL_CHANGES_ARE_THE_JOBS' USING ERRCODE = 'SS403';
  END IF;
  RETURN QUERY
    SELECT c."id", c."schoolId"
      FROM "PupilChanges" c
      JOIN "Schools" s ON s."id" = c."schoolId"
     WHERE c."doneAt" IS NULL AND c."refusedAt" IS NULL
       AND c."date" <= (p_now AT TIME ZONE s."timezone")::date - (CASE WHEN c."kind" = 'END' THEN 1 ELSE 0 END)
     ORDER BY c."date", c."createdAt", c."id"
     LIMIT greatest(least(p_limit, 500), 0);
END
$$;

-- For a STUDENT, their own; for a GUARDIAN, a linked child's. A start or a move that still holds; never an END: that a
-- pupil is leaving may be something one of their guardians is not to learn from the school's system.
CREATE FUNCTION app.family_planned_class_changes()
RETURNS TABLE (student_id uuid, kind text, day date, class_name text, current_class_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH me AS MATERIALIZED (
    SELECT app.current_school_id() AS school,
           CASE app.current_user_role()
             WHEN 'STUDENT' THEN ARRAY[app.current_user_id()]
             WHEN 'GUARDIAN' THEN app.current_guardian_child_ids()
           END AS pupils
  )
  SELECT c."studentId", c."kind"::text, c."date", g."name"::text, now_in."name"::text
    FROM me
    JOIN "PupilChanges" c ON c."schoolId" = me.school AND c."studentId" = ANY (me.pupils)
    JOIN "Users" u ON u."id" = c."studentId" AND u."schoolId" = me.school AND u."isActive" AND u."role" = 'STUDENT'
    JOIN "StudentGroups" g ON g."id" = c."studentGroupId" AND g."schoolId" = me.school
    LEFT JOIN "StudentGroups" now_in ON now_in."id" = u."studentGroupId" AND now_in."schoolId" = me.school
   WHERE c."kind" IN ('START', 'MOVE') AND c."doneAt" IS NULL AND c."refusedAt" IS NULL
$$;

COMMENT ON FUNCTION app.family_planned_class_changes() IS
  'For a STUDENT or a GUARDIAN: the planned start or move of their own, or a linked child''s, class. Never the planned end.';

-- ---------------------------------------------------------------------------
-- Row-level security, grants
-- ---------------------------------------------------------------------------

ALTER TABLE "PupilChanges" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;

  CREATE POLICY "pupil_changes_admin_select" ON "PupilChanges"
      FOR SELECT TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) = 'SCHOOL_ADMIN');
  CREATE POLICY "pupil_changes_admin_insert" ON "PupilChanges"
      FOR INSERT TO "app_authenticated"
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                  AND (select app.current_user_may('PERSONAL', true)));
  CREATE POLICY "pupil_changes_admin_update" ON "PupilChanges"
      FOR UPDATE TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
      WITH CHECK ("schoolId" = (select app.current_school_id())
                  AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                  AND (select app.current_user_may('PERSONAL', true)));
  CREATE POLICY "pupil_changes_admin_delete" ON "PupilChanges"
      FOR DELETE TO "app_authenticated"
      USING ("schoolId" = (select app.current_school_id())
             AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
             AND (select app.current_user_may('PERSONAL', true)));

  CREATE POLICY "pupil_changes_sync_select" ON "PupilChanges"
      FOR SELECT TO "app_authenticated"
      USING ("schoolId" = app.current_sync_school_id());
  CREATE POLICY "pupil_changes_sync_update" ON "PupilChanges"
      FOR UPDATE TO "app_authenticated"
      USING ("schoolId" = app.current_sync_school_id())
      WITH CHECK ("schoolId" = app.current_sync_school_id());
END
$$;

DO $$
DECLARE
  r text;
  f text;
  functions text[] := ARRAY[
    'app.pupil_changes_are_checked()',
    'app.pupil_changes_follow_users()',
    'app.student_enrollments_follow_the_class()',
    'app.pupil_changes_due(integer, timestamptz)',
    'app.family_planned_class_changes()'];
BEGIN
  FOREACH f IN ARRAY functions LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  -- ALL, so that on Postgres 17 MAINTAIN goes too.
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "PupilChanges" FROM %I', r);
      FOREACH f IN ARRAY functions LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END LOOP;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "PupilChanges" TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.pupil_changes_due(integer, timestamptz) TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.family_planned_class_changes() TO "app_authenticated";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT ON "PupilChanges" TO "service_role";
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- PUPIL_CHANGES_REACH: the six arms above and no other.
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
   WHERE p.schemaname = 'public' AND p.tablename = 'PupilChanges'
     AND NOT (p.roles = '{app_authenticated}'::name[]
              AND p.permissive = 'PERMISSIVE'
              AND (p.policyname, p.cmd) IN (
                    ('pupil_changes_admin_select', 'SELECT'),
                    ('pupil_changes_admin_insert', 'INSERT'),
                    ('pupil_changes_admin_update', 'UPDATE'),
                    ('pupil_changes_admin_delete', 'DELETE'),
                    ('pupil_changes_sync_select', 'SELECT'),
                    ('pupil_changes_sync_update', 'UPDATE')));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'PUPIL_CHANGES_REACH: these arms reach PupilChanges beyond the administrators and the job: %', bad;
  END IF;
  SELECT count(*) INTO arms FROM pg_policies WHERE schemaname = 'public' AND tablename = 'PupilChanges';
  IF arms <> 6 THEN
    RAISE EXCEPTION 'PUPIL_CHANGES_REACH: PupilChanges has % arms, not the six above', arms;
  END IF;
END
$$;
