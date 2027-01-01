-- Kommande's daily summary (U1, PR 5): one notice a day to a pupil, and to their guardians, when the pupil's list has changed in the eight weeks it opens with
-- (today and the 55 days after: DEFAULT_DAYS in src/family/family-coming.service.ts, which src/coming/coming-digest-window.spec.ts holds this file to). Off
-- until the school turns it on. What is put further ahead than that is not told, then or when it comes nearer.
--
-- A PICTURE, NOT TRIGGERS ON THE CONTENT. A booked exam hangs on five tables, so the job keeps every coming item of the school as it was at its last run
-- ("ComingDigestItems": kind, id, subject, groups, date, clock, struck; no title, no text and no person) and compares it with what stands now, in one
-- statement with the notices and the new picture. What is added and removed between two runs cancels out, a missed day is caught up with, and what has been
-- removed can be told without keeping a log per pupil. The first run after the school turns it on only takes the picture.
--
-- WHO IS TOLD. A pupil whose items differ, asked of the pupil's class and teaching groups as they are at this run for both the old and the new item, so a
-- change of class alone tells nobody; and the pupil's guardians unless the pupil has come of age. Not followed: a lesson a pupil reaches another way than
-- through their groups (named on it, moved to it for a day, the class they had when it was held). The family's list stays the truth; see DEPLOYMENT 74.
--
-- The job's door (app.coming_digest) refuses every login, as the jobs' doors do (20270224090000). Nobody else reads or writes the two new tables.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "ComingTaskSettings" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools and ComingTaskSettings were not free at once in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- The switch, the picture and the runs
-- ---------------------------------------------------------------------------

ALTER TABLE "ComingTaskSettings" ADD COLUMN "dailyDigest" BOOLEAN NOT NULL DEFAULT false;

-- One coming item as it stood at the last run. "groupIds": the task's group, the lesson's group and then its extra groups (homework), the exam's groups.
CREATE TABLE "ComingDigestItems" (
    "schoolId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "itemId" UUID NOT NULL,
    "subjectId" UUID NOT NULL,
    "groupIds" UUID[] NOT NULL,
    "day" DATE NOT NULL,
    "startTime" TIME(6),
    "cancelled" BOOLEAN NOT NULL,

    CONSTRAINT "ComingDigestItems_pkey" PRIMARY KEY ("schoolId", "kind", "itemId"),
    CONSTRAINT "ComingDigestItems_kind" CHECK ("kind" IN ('EXAM', 'HAND_IN', 'HOMEWORK', 'PLANNED_EXAM'))
);

ALTER TABLE "ComingDigestItems"
    ADD CONSTRAINT "ComingDigestItems_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row per school and day the job ran; none means there is no picture to compare with.
CREATE TABLE "ComingDigests" (
    "schoolId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "composedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "items" INTEGER NOT NULL DEFAULT 0,
    "recipients" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ComingDigests_pkey" PRIMARY KEY ("schoolId", "day")
);

ALTER TABLE "ComingDigests"
    ADD CONSTRAINT "ComingDigests_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Turned off, the picture goes; turned on, there is none to compare with.
CREATE FUNCTION app.coming_digest_switched() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."dailyDigest" IS NOT DISTINCT FROM OLD."dailyDigest" THEN
      RETURN NULL;
    END IF;
  END IF;
  DELETE FROM "ComingDigestItems" WHERE "schoolId" = NEW."schoolId";
  DELETE FROM "ComingDigests" WHERE "schoolId" = NEW."schoolId";
  RETURN NULL;
END
$$;

CREATE TRIGGER "ComingTaskSettings_digest_switched"
    AFTER INSERT OR UPDATE ON "ComingTaskSettings"
    FOR EACH ROW EXECUTE FUNCTION app.coming_digest_switched();

-- ---------------------------------------------------------------------------
-- The job's doors
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.coming_digest_schools() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT s."schoolId" FROM "ComingTaskSettings" s
   -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person: den får ingen skola.
   WHERE nullif(current_setting('request.jwt.claims', true), '') IS NULL
     AND nullif(current_setting('request.jwt.claim.sub', true), '') IS NULL
     AND s."dailyDigest"
   ORDER BY s."schoolId"
$$;

-- One school's run for `p_day`, which is today in the school's own dates. Writes the notices, the new picture and the run in the caller's transaction, and
-- answers the notices with the recipient's address. Nothing when the school has it off or has been run that day.
CREATE FUNCTION app.coming_digest(p_school uuid, p_day date)
RETURNS TABLE (notification_id uuid, user_id uuid, email text, meta jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
#variable_conflict use_column
DECLARE
  tz text;
  first_run boolean;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'COMING_DIGEST_IS_THE_JOBS' USING ERRCODE = 'KM403';
  END IF;
  SELECT s."timezone" INTO tz FROM "Schools" s WHERE s."id" = p_school;
  IF tz IS NULL THEN
    RAISE EXCEPTION 'COMING_DIGEST_NO_SCHOOL' USING ERRCODE = 'KM404';
  END IF;
  IF p_day IS DISTINCT FROM (clock_timestamp() AT TIME ZONE tz)::date THEN
    RAISE EXCEPTION 'COMING_DIGEST_NOT_TODAY' USING ERRCODE = 'KM400';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('coming-digest:' || p_school::text, 0));
  -- Held: a school turning it off waits, and then takes the picture this run leaves.
  PERFORM 1 FROM "ComingTaskSettings" s WHERE s."schoolId" = p_school AND s."dailyDigest" FOR SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  first_run := NOT EXISTS (SELECT 1 FROM "ComingDigests" d WHERE d."schoolId" = p_school);
  INSERT INTO "ComingDigests" ("schoolId", "day") VALUES (p_school, p_day) ON CONFLICT ("schoolId", "day") DO NOTHING;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The runs are kept 60 days. Today's, the latest, says that there is a picture.
  DELETE FROM "ComingDigests" d WHERE d."schoolId" = p_school AND d."day" < p_day - 60;

  -- One statement, so that the notices and the new picture are of the same moment.
  RETURN QUERY
  WITH now_items AS MATERIALIZED (
    -- Everything from today on, as the family's list holds it (src/family/family-coming.service.ts).
    SELECT t."kind"::text AS kind, t."id" AS item, t."subjectId" AS subject, ARRAY[t."studentGroupId"] AS groups,
           t."dueDate" AS day, NULL::time AS clock, t."cancelledAt" IS NOT NULL AS cancelled
      FROM "ComingTasks" t
     WHERE t."schoolId" = p_school AND t."dueDate" >= p_day
    UNION ALL
    SELECT 'HOMEWORK', c."id", c."subjectId",
           c."studentGroupId" || ARRAY(SELECT x."studentGroupId" FROM "CalendarLessonGroups" x
                                        WHERE x."calendarLessonId" = c."id" AND x."studentGroupId" <> c."studentGroupId"
                                        ORDER BY x."studentGroupId"),
           g."homeworkDueDate", NULL::time, false
      FROM "LessonLogs" g
      JOIN "CalendarLessons" c ON c."id" = g."calendarLessonId" AND c."schoolId" = g."schoolId"
     WHERE g."schoolId" = p_school AND g."homeworkDueDate" >= p_day
       AND c."status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')
    UNION ALL
    -- Laid exams, as app.coming_exams lays them: a sitting whose booking is approved, in an activity that stands. A year ahead, as the list may ask.
    SELECT 'PLANNED_EXAM', l.id, l.subject,
           ARRAY(SELECT eg."studentGroupId" FROM "ExamGroups" eg WHERE eg."examId" = l.id ORDER BY eg."studentGroupId"),
           l.starts::date, l.starts::time, false
      FROM (
        SELECT e."id" AS id, e."subjectId" AS subject, min(b."startsAt") AT TIME ZONE tz AS starts
          FROM "Exams" e
          JOIN "ScheduleActivities" a ON a."id" = e."activityId" AND a."schoolId" = e."schoolId" AND a."removedAt" IS NULL
          JOIN "CancellationBatches" cb ON cb."id" = a."batchId" AND cb."schoolId" = a."schoolId" AND cb."reversedAt" IS NULL
          JOIN "ExamSittings" si ON si."examId" = e."id" AND si."schoolId" = e."schoolId"
          JOIN "RoomBookings" b ON b."id" = si."bookingId" AND b."schoolId" = e."schoolId" AND b."status" = 'APPROVED'
         WHERE e."schoolId" = p_school
         GROUP BY e."id", e."subjectId"
      ) l
     WHERE l.starts::date BETWEEN p_day AND p_day + 365
  ),
  -- The items that are new, gone, moved, struck or handed to other pupils, whose old or new date is today or one of the 55 days after. An item that only
  -- slides into those days has not changed.
  changed AS MATERIALIZED (
    SELECT coalesce(o."kind", n.kind) AS kind, coalesce(o."itemId", n.item) AS item,
           o."subjectId" AS old_subject, o."groupIds" AS old_groups, n.subject AS new_subject, n.groups AS new_groups,
           (o."itemId" IS NULL OR n.item IS NULL OR o."day" <> n.day OR o."startTime" IS DISTINCT FROM n.clock
             OR o."cancelled" <> n.cancelled) AS differs
      FROM (SELECT * FROM "ComingDigestItems" kept_before WHERE kept_before."schoolId" = p_school) o
      FULL JOIN now_items n ON n.kind = o."kind" AND n.item = o."itemId"
     WHERE NOT first_run
       AND (o."day" BETWEEN p_day AND p_day + 55 OR n.day BETWEEN p_day AND p_day + 55)
       AND (o."itemId" IS NULL OR n.item IS NULL OR o."day" <> n.day OR o."startTime" IS DISTINCT FROM n.clock
             OR o."cancelled" <> n.cancelled OR o."subjectId" <> n.subject OR o."groupIds" <> n.groups)
  ),
  -- What a pupil is asked, before (side false) and after (side true): a laid exam through each of its groups alone, a task and homework through all of
  -- theirs together, as the family's list asks (src/common/replacing-groups.ts). "own" is the group whose läsår and kind the replacing rule reads.
  asked AS MATERIALIZED (
    SELECT c.kind, c.item, v.side, v.subject,
           CASE WHEN c.kind = 'PLANNED_EXAM' THEN ARRAY[g.id] ELSE v.groups END AS groups,
           CASE WHEN c.kind = 'PLANNED_EXAM' THEN g.id ELSE v.groups[1] END AS own
      FROM changed c
     CROSS JOIN LATERAL (VALUES (false, c.old_subject, c.old_groups), (true, c.new_subject, c.new_groups)) AS v(side, subject, groups)
     CROSS JOIN LATERAL unnest(CASE WHEN c.kind = 'PLANNED_EXAM' THEN v.groups ELSE v.groups[1:1] END) AS g(id)
     WHERE v.subject IS NOT NULL
  ),
  memberships AS MATERIALIZED (
    SELECT u."id" AS pupil, u."studentGroupId" AS grp
      FROM "Users" u
     WHERE u."schoolId" = p_school AND u."role" = 'STUDENT' AND u."isActive" AND u."studentGroupId" IS NOT NULL
    UNION
    SELECT m."studentId", m."studentGroupId"
      FROM "StudentGroupMembers" m
      JOIN "Users" u ON u."id" = m."studentId" AND u."schoolId" = m."schoolId" AND u."role" = 'STUDENT' AND u."isActive"
     WHERE m."schoolId" = p_school
  ),
  replacing AS MATERIALIZED (
    SELECT m."studentId" AS pupil, r."replacesSubjectId" AS subject, r."academicYearId" AS year, r."id" AS grp
      FROM "StudentGroupMembers" m
      JOIN "StudentGroups" r ON r."id" = m."studentGroupId" AND r."schoolId" = m."schoolId" AND r."replacesSubjectId" IS NOT NULL
     WHERE m."schoolId" = p_school
  ),
  keys AS MATERIALIZED (SELECT DISTINCT subject, groups, own FROM asked),
  -- A replacing group takes its pupils from the class's work in the subject, unless one of their replacing groups is among the item's, or the item's
  -- group is a teaching group, not a half, that the pupil is placed in.
  replaced AS MATERIALIZED (
    SELECT k.subject, k.groups, k.own, r.pupil
      FROM keys k
      JOIN "StudentGroups" own ON own."id" = k.own AND own."schoolId" = p_school
      JOIN replacing r ON r.subject = k.subject AND r.year = own."academicYearId"
     WHERE NOT EXISTS (SELECT 1 FROM replacing other
                        WHERE other.pupil = r.pupil AND other.subject = r.subject AND other.year = r.year AND other.grp = ANY (k.groups))
       AND NOT (own."kind" = 'TEACHING_GROUP' AND own."halfOfId" IS NULL
                AND EXISTS (SELECT 1 FROM "StudentGroupMembers" placed WHERE placed."studentGroupId" = own."id" AND placed."studentId" = r.pupil))
  ),
  key_pupils AS MATERIALIZED (
    SELECT k.subject, k.groups, k.own, m.pupil
      FROM keys k
     CROSS JOIN LATERAL unnest(k.groups) AS kg(grp)
      JOIN memberships m ON m.grp = kg.grp
    EXCEPT
    SELECT subject, groups, own, pupil FROM replaced
  ),
  seen AS MATERIALIZED (
    SELECT DISTINCT a.side, a.kind, a.item, p.pupil
      FROM asked a
      JOIN key_pupils p ON p.subject = a.subject AND p.groups = a.groups AND p.own = a.own
  ),
  -- Seen before and not now, seen now and not before, or seen both times and moved or struck.
  told AS MATERIALIZED (
    SELECT DISTINCT coalesce(o.pupil, n.pupil) AS pupil
      FROM (SELECT * FROM seen WHERE NOT side) o
      FULL JOIN (SELECT * FROM seen WHERE side) n ON n.kind = o.kind AND n.item = o.item AND n.pupil = o.pupil
      JOIN changed c ON c.kind = coalesce(o.kind, n.kind) AND c.item = coalesce(o.item, n.item)
     WHERE o.pupil IS NULL OR n.pupil IS NULL OR c.differs
  ),
  recipients AS MATERIALIZED (
    SELECT u."id", u."email" FROM "Users" u JOIN told t ON t.pupil = u."id" WHERE u."schoolId" = p_school
    UNION
    SELECT u."id", u."email"
      FROM told t
      JOIN "GuardianStudents" gs ON gs."studentId" = t.pupil AND gs."schoolId" = p_school
      JOIN "Users" u ON u."id" = gs."guardianId" AND u."schoolId" = p_school AND u."role" = 'GUARDIAN' AND u."isActive"
     WHERE NOT app.pupil_has_come_of_age(t.pupil, p_school)
  ),
  written AS (
    INSERT INTO "Notifications" ("schoolId", "userId", "type", "meta")
    SELECT p_school, r."id", 'COMING_DIGEST', jsonb_build_object('day', p_day) FROM recipients r
    RETURNING "id", "userId", "meta"
  ),
  -- The new picture. The two touch different rows: what is no longer there, and what is.
  dropped AS (
    DELETE FROM "ComingDigestItems" d
     WHERE d."schoolId" = p_school AND NOT EXISTS (SELECT 1 FROM now_items n WHERE n.kind = d."kind" AND n.item = d."itemId")
  ),
  pictured AS (
    INSERT INTO "ComingDigestItems" AS d ("schoolId", "kind", "itemId", "subjectId", "groupIds", "day", "startTime", "cancelled")
    SELECT p_school, n.kind, n.item, n.subject, n.groups, n.day, n.clock, n.cancelled FROM now_items n
    ON CONFLICT ("schoolId", "kind", "itemId") DO UPDATE
       SET "subjectId" = EXCLUDED."subjectId", "groupIds" = EXCLUDED."groupIds", "day" = EXCLUDED."day",
           "startTime" = EXCLUDED."startTime", "cancelled" = EXCLUDED."cancelled"
     WHERE (d."subjectId", d."groupIds", d."day", d."startTime", d."cancelled")
           IS DISTINCT FROM (EXCLUDED."subjectId", EXCLUDED."groupIds", EXCLUDED."day", EXCLUDED."startTime", EXCLUDED."cancelled")
  ),
  counted AS (
    UPDATE "ComingDigests" l
       SET "items" = (SELECT count(*) FROM now_items), "recipients" = (SELECT count(*) FROM written)
     WHERE l."schoolId" = p_school AND l."day" = p_day
  )
  SELECT w."id", w."userId", r."email"::text, w."meta" FROM written w JOIN recipients r ON r."id" = w."userId";
END
$$;

COMMENT ON TABLE "ComingDigestItems" IS
  'Kommande (20270425100000): the school''s coming items as they stood at the daily summary''s last run. No title, no text, no person. The job''s own.';
COMMENT ON TABLE "ComingDigests" IS
  'Kommande (20270425100000): the runs of the daily summary, one per school and day, with counts. The job''s own.';
COMMENT ON FUNCTION app.coming_digest(uuid, date) IS
  'Kommande (20270425100000): one school''s daily summary: tells each pupil and guardian whose list differs in the eight weeks it opens with, keeps the new picture and drops runs older than 60 days. Refuses every login.';
COMMENT ON FUNCTION app.coming_digest_schools() IS
  'Kommande (20270425100000): the schools that have the daily summary on; nothing to a login.';

-- ---------------------------------------------------------------------------
-- Row-level security and grants: no arm and no grant on the tables, the two doors for the API's role alone.
-- ---------------------------------------------------------------------------

ALTER TABLE "ComingDigestItems" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ComingDigests" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl text;
  fn text;
  r text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['ComingDigestItems', 'ComingDigests'] LOOP
    FOREACH r IN ARRAY ARRAY['authenticated', 'app_authenticated', 'anon'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I', tbl, r);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON %I FROM "service_role"', tbl);
      IF current_setting('server_version_num')::int >= 170000 THEN
        EXECUTE format('REVOKE MAINTAIN ON %I FROM "service_role"', tbl);
      END IF;
    END IF;
  END LOOP;
  FOREACH fn IN ARRAY ARRAY['app.coming_digest_switched()', 'app.coming_digest_schools()', 'app.coming_digest(uuid, date)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.coming_digest_schools() TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.coming_digest(uuid, date) TO "app_authenticated";
  END IF;
END
$$;
