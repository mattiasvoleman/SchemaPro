-- De fasta städningarna kan pausas per skola, och är pausade för varje skola från 2027-01-01 tills skolan slår på dem (P3b, omgång 17).
--
-- Från 2027-01-01 gäller offentlighetsprincipen hos enskilda huvudmän (OSL 2 kap. 3 a §, skollagen 29 kap. 15-16 f §§), och det som en skola tar emot eller upprättar kan vara en allmän handling.
-- Om bevarandetiden når just de upptagningar som står nedan är en öppen fråga till juristen (dataskydd-sakbeskrivningen). Gallring går inte att ångra, bevarande går att ändra senare.
-- Rastras fasta städningar (dataskydd-sakbeskrivningen 8.3) är de som ingen gallringsperiod hos skolan når. De flesta rör teknisk data och ingen handling, men tre rör upptagningar om personer, och de pausas här:
--
--   * frånvarostatistiken per klass och månad efter de tre senaste läsåren     (app.absence_stats_trim)
--   * exportens beställningsrad ("vem tog en kopia") efter 13 månader          (app.school_export_expire, bara raderna, inte filens bitar)
--   * liggaren över vilka lärare som påmints om rapportering, efter 60 dagar   (app.reporting_remind, raden som städar)
--
-- Det som fortsätter att städa, med skäl: exportens fil (zip-bitarna efter 72 timmar: en tillfällig fil och ingen handling, och dess lista över personer töms på samma sätt), privata schemaförslag
-- (7 dagar) och sökningar efter lärarval (24 timmar: arbetsmaterial och körresultat), push-kvitton, enhetstoken, utgående kön, SS12000:s gravstenar och leveransförsök, jobbkörningar och jobbclaims
-- (teknik utan innehåll om en person, eller åtkomstuppgifter som ska bort av säkerhetsskäl).
--
-- Regeln: pausad = ingen av de tre städningarna rör en rad. Är skolans inställning "kör" (runs = true) körs de som förut; är den "pausa" (runs = false) körs de inte; finns ingen inställning
-- körs de till och med 2026-12-31 (skolans dag) och är pausade från 2027-01-01. Rastra vet inte vilken skola som är en enskild huvudman, så pausen gäller varje skola: det kostar lagringsplats och inget annat.
--
-- Beslutet har en historik (g720 F1): en rad för varje beslut i FixedCleaningDecisions, med vem som fattade det, vad och när, skriven av en utlösare när skolans rad ändras, så att en skola kan visa
-- vem som slog på en radering som inte går att ångra. Den som fattade beslutet nollas när personen tas bort (som RetentionDecisions): beslutet står kvar utan namn.
--
-- ## Beside the live API: Schools and Users at once, or nothing
--
-- The keys (FixedCleaningSettings -> Schools, FixedCleaningDecisions -> Schools and -> Users) take Schools and Users in SHARE ROW EXCLUSIVE for the length of the file (it blocks writes to them, not reads
-- or the KEY SHARE of a foreign-key check; both tables are empty, so the keys validate nothing). The lock is taken NOWAIT in a loop, never waits while it holds a lock, and after 30 s stops with nothing done and can be rerun. The three functions are
-- replaced with CREATE OR REPLACE (owner, GRANT and comment are kept), and the migration stops, changing nothing, if any of them has another body than the one it was written for (md5).

DO $$
DECLARE
  want record;
BEGIN
  FOR want IN
    SELECT * FROM (VALUES
      ('app.absence_stats_trim(uuid,date)', 'b56fcdcab451c1efc3dea6261e1e21c6'),
      ('app.school_export_expire(interval)', '15a062b3d4dc53c4454d3777e551f53a'),
      ('app.reporting_remind(uuid,date)', '117b6e6aed8b4dae2b08602d8b915bda')
    ) AS v(fn, md5)
  LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = want.fn::regprocedure) IS DISTINCT FROM want.md5 THEN
      RAISE EXCEPTION '% har en annan kropp än den migreringen skrevs mot: stoppad, inget ändrat', want.fn;
    END IF;
  END LOOP;
END
$$;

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
        RAISE EXCEPTION 'Schools and Users were not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270403090000_de_fasta_stadningarna_kan_pausas_for_skolan, then deploy)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE TABLE "FixedCleaningSettings" (
    "schoolId"  UUID NOT NULL,
    "runs"      BOOLEAN NOT NULL,
    "reference" TEXT,
    "decidedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "FixedCleaningSettings_pkey" PRIMARY KEY ("schoolId"),
    CONSTRAINT "FixedCleaningSettings_reference_is_short" CHECK ("reference" IS NULL OR char_length("reference") BETWEEN 1 AND 200)
);

ALTER TABLE "FixedCleaningSettings"
    ADD CONSTRAINT "FixedCleaningSettings_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMENT ON TABLE "FixedCleaningSettings" IS
  'P3b (20270403090000): whether the school runs the fixed cleanings that touch records about people (absence statistics, the export ledger, the reporting-reminder ledger). One row per school, the decision in force; no row is "run until 2027-01-01 and paused after". It names no person: every write is also a row of FixedCleaningDecisions, which does.';

-- The time of the decision is the database's, whatever the client sent.
CREATE FUNCTION app.fixed_cleaning_settings_are_stamped() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  NEW."decidedAt" := clock_timestamp();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.fixed_cleaning_settings_are_stamped() FROM PUBLIC;

CREATE TRIGGER "FixedCleaningSettings_stamped"
    BEFORE INSERT OR UPDATE ON "FixedCleaningSettings"
    FOR EACH ROW EXECUTE FUNCTION app.fixed_cleaning_settings_are_stamped();

-- The history of the decision (g720 F1): one row for every time a school decided, with who decided it. Written by the trigger below when the school's row is made or changed; no API role writes it,
-- and nobody (not the owner either) changes or removes a row of it but the school's or the person's own deletion (a cascade, SET NULL), as with RetentionDecisions.
CREATE TABLE "FixedCleaningDecisions" (
    "id"          UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId"    UUID NOT NULL,
    "runs"        BOOLEAN NOT NULL,
    "reference"   TEXT,
    "decidedById" UUID,
    "decidedAt"   TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "FixedCleaningDecisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FixedCleaningDecisions_reference_is_short" CHECK ("reference" IS NULL OR char_length("reference") BETWEEN 1 AND 200)
);

CREATE INDEX "FixedCleaningDecisions_schoolId_decidedAt_idx" ON "FixedCleaningDecisions"("schoolId", "decidedAt" DESC);
-- Removing a person finds the rows that name them.
CREATE INDEX "FixedCleaningDecisions_decidedById_schoolId_idx" ON "FixedCleaningDecisions"("decidedById", "schoolId");

ALTER TABLE "FixedCleaningDecisions"
    ADD CONSTRAINT "FixedCleaningDecisions_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- The decider is kept while they are a Users row (pseudonymised or not), and NULL once the row is deleted: the decision stands without them. A key that holds a school does not follow its
-- parent when the parent is updated (ON UPDATE NO ACTION, as 20270115090000 made every such key): a person's school is not changed under the rows that name them.
ALTER TABLE "FixedCleaningDecisions"
    ADD CONSTRAINT "FixedCleaningDecisions_decidedById_schoolId_fkey" FOREIGN KEY ("decidedById", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON DELETE SET NULL ("decidedById") ON UPDATE NO ACTION;

COMMENT ON TABLE "FixedCleaningDecisions" IS
  'P3b (20270403090000): the school''s decisions on the fixed cleanings, one row each time, with who decided (NULL once the person is deleted), what (runs) and when. Append-only. Written by the trigger on FixedCleaningSettings, never by an API role.';

CREATE FUNCTION app.fixed_cleaning_decision_is_logged() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  INSERT INTO "FixedCleaningDecisions" ("schoolId", "runs", "reference", "decidedById", "decidedAt")
  VALUES (NEW."schoolId", NEW."runs", NEW."reference", app.current_user_id(), NEW."decidedAt");
  RETURN NULL;
END
$$;

CREATE FUNCTION app.fixed_cleaning_decisions_are_append_only() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  -- A school's or a decider's referential action (cascade, SET NULL).
  IF TG_OP <> 'TRUNCATE' AND pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'FIXED_CLEANING_DECISIONS_ARE_APPEND_ONLY: ett beslut om de fasta städningarna ändras inte, ett nytt beslut ersätter det'
    USING ERRCODE = 'FC409',
          DETAIL  = format('operation=%s', TG_OP);
END
$$;

REVOKE ALL ON FUNCTION app.fixed_cleaning_decision_is_logged() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.fixed_cleaning_decisions_are_append_only() FROM PUBLIC;

CREATE TRIGGER "FixedCleaningSettings_logged"
    AFTER INSERT OR UPDATE ON "FixedCleaningSettings"
    FOR EACH ROW EXECUTE FUNCTION app.fixed_cleaning_decision_is_logged();
CREATE TRIGGER "FixedCleaningDecisions_append_only"
    BEFORE UPDATE OR DELETE ON "FixedCleaningDecisions"
    FOR EACH ROW EXECUTE FUNCTION app.fixed_cleaning_decisions_are_append_only();
CREATE TRIGGER "FixedCleaningDecisions_no_truncate"
    BEFORE TRUNCATE ON "FixedCleaningDecisions"
    FOR EACH STATEMENT EXECUTE FUNCTION app.fixed_cleaning_decisions_are_append_only();

-- Whether the fixed cleanings that touch records about people may run for a school: its own decision, or, with none, until the end of 2026 at the school.
-- `p_at` is the moment the question is asked at (now when it is left out): the rule can be shown at a moment that has not come, in any school's zone, which a clock cannot.
CREATE FUNCTION app.fixed_cleanings_run(p_school uuid, p_at timestamptz DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(
    (SELECT f."runs" FROM "FixedCleaningSettings" f WHERE f."schoolId" = p_school),
    (coalesce(p_at, clock_timestamp()) AT TIME ZONE coalesce((SELECT s."timezone" FROM "Schools" s WHERE s."id" = p_school), 'Europe/Stockholm'))::date < DATE '2027-01-01')
$$;

COMMENT ON FUNCTION app.fixed_cleanings_run(uuid, timestamptz) IS
  'P3b: whether the fixed cleanings that touch records about people (absence statistics, the export ledger, the reporting-reminder ledger) may run for the school: its FixedCleaningSettings.runs, or with no row, before 2027-01-01 (at p_at, or now, on the school''s own day).';

-- What the page asks: the answer for the caller's own school and no other (the function above takes any school and is run by the cleanings, which are definers, and by the owner).
CREATE FUNCTION app.fixed_cleanings_run_today() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT app.fixed_cleanings_run(app.current_school_id())
$$;

COMMENT ON FUNCTION app.fixed_cleanings_run_today() IS
  'P3b: app.fixed_cleanings_run for the caller''s own school now. A session with no school is asked about no school, and is told the rule of the day (at Europe/Stockholm); the page asks only for a signed-in administrator, so it never reaches that.';

-- What the first night would take if the school turned the cleanings on now (g720 F6): the rows each of the three would remove, counted by the predicates they delete by. `p_ledger` is the
-- ledger's age the export job passes to app.school_export_expire (LEDGER_INTERVAL in src/school-export/school-export.ts), so the number is the job's own. The first function takes any
-- school and is run by no API role (the probe holds it to what the three remove); the second answers the caller's own school, to its administrators.
CREATE FUNCTION app.fixed_cleanings_waiting_for(p_school uuid, p_ledger interval)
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
    (SELECT count(*) FROM "ReportingReminders" r WHERE r."schoolId" = p_school AND r."lessonDate" < today - 60);
END
$$;

CREATE FUNCTION app.fixed_cleanings_waiting(p_ledger interval)
RETURNS TABLE (absence_months bigint, export_orders bigint, reminders bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF app.current_school_id() IS NULL OR app.current_user_role() IS DISTINCT FROM 'SCHOOL_ADMIN' THEN
    RAISE EXCEPTION 'FIXED_CLEANINGS_ARE_THE_ADMINS: bara skolans administratör ser vad städningarna skulle ta bort' USING ERRCODE = 'FC403';
  END IF;
  RETURN QUERY SELECT * FROM app.fixed_cleanings_waiting_for(app.current_school_id(), p_ledger);
END
$$;

COMMENT ON FUNCTION app.fixed_cleanings_waiting_for(uuid, interval) IS
  'P3b: the rows each of the three fixed cleanings would remove tonight from a school (absence months, export order rows, reminder rows), counted by their own predicates. No API role runs it.';
COMMENT ON FUNCTION app.fixed_cleanings_waiting(interval) IS
  'P3b: app.fixed_cleanings_waiting_for for the caller''s own school, to its administrators (FC403 to anybody else).';

ALTER TABLE "FixedCleaningSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FixedCleaningDecisions" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE POLICY "fixed_cleaning_settings_admin_select" ON "FixedCleaningSettings"
        FOR SELECT TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN');
    CREATE POLICY "fixed_cleaning_settings_admin_insert" ON "FixedCleaningSettings"
        FOR INSERT TO "app_authenticated"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_decides()));
    CREATE POLICY "fixed_cleaning_settings_admin_update" ON "FixedCleaningSettings"
        FOR UPDATE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_decides()));

    REVOKE ALL ON "FixedCleaningSettings" FROM app_authenticated;
    GRANT SELECT ON "FixedCleaningSettings" TO app_authenticated;
    GRANT INSERT ("schoolId", "runs", "reference") ON "FixedCleaningSettings" TO app_authenticated;
    GRANT UPDATE ("runs", "reference") ON "FixedCleaningSettings" TO app_authenticated;

    CREATE POLICY "fixed_cleaning_decisions_admin_select" ON "FixedCleaningDecisions"
        FOR SELECT TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN');
    REVOKE ALL ON "FixedCleaningDecisions" FROM app_authenticated;
    GRANT SELECT ON "FixedCleaningDecisions" TO app_authenticated;

    -- The page asks what the school's cleanings do today, and what the first night would take, through the functions that answer for the caller's own school (the day rule is the database's).
    GRANT EXECUTE ON FUNCTION app.fixed_cleanings_run_today() TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.fixed_cleanings_waiting(interval) TO "app_authenticated";
  END IF;

  FOREACH r IN ARRAY ARRAY['authenticated', 'anon'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "FixedCleaningSettings" FROM %I', r);
      EXECUTE format('REVOKE ALL ON "FixedCleaningDecisions" FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "FixedCleaningSettings" FROM service_role;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "FixedCleaningDecisions" FROM service_role;
  END IF;
  -- PostgreSQL 17's MAINTAIN (REINDEX, CLUSTER, VACUUM, LOCK): the owner's alone.
  IF current_setting('server_version_num')::int >= 170000 THEN
    FOREACH r IN ARRAY ARRAY['authenticated', 'app_authenticated', 'service_role', 'anon'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE MAINTAIN ON "FixedCleaningSettings" FROM %I', r);
        EXECUTE format('REVOKE MAINTAIN ON "FixedCleaningDecisions" FROM %I', r);
      END IF;
    END LOOP;
  END IF;

  REVOKE ALL ON FUNCTION app.fixed_cleanings_run(uuid, timestamptz) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_run_today() FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_waiting_for(uuid, interval) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_waiting(interval) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_run(uuid, timestamptz) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_run_today() FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_waiting_for(uuid, interval) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_waiting(interval) FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- De tre städningarna, med grinden. Kropparna är de förras, med en rad (och en kommentar) tillagd.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.absence_stats_trim(p_school uuid, p_as_of date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  tz text;
  today date;
  first_month date;
  n integer;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'ABSENCE_STATS_IS_THE_JOBS' USING ERRCODE = 'AS403';
  END IF;
  SELECT s."timezone" INTO tz FROM "Schools" s WHERE s."id" = p_school;
  IF tz IS NULL THEN
    RAISE EXCEPTION 'ABSENCE_STATS_NO_SCHOOL' USING ERRCODE = 'AS404';
  END IF;
  today := (clock_timestamp() AT TIME ZONE tz)::date;
  IF p_as_of IS NULL OR p_as_of >= today THEN
    RAISE EXCEPTION 'ABSENCE_STATS_DAY_IS_NOT_OVER: statistiken räknar till och med en dag som gått'
      USING ERRCODE = 'AS400';
  END IF;
  -- En skola som har pausat de fasta städningarna (och varje skola från 2027-01-01 tills den slagit på dem) tar inte bort några månader.
  IF NOT app.fixed_cleanings_run(p_school) THEN
    RETURN 0;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('absence-stats:' || p_school::text, 0));
  first_month := coalesce(app.absence_stats_window_first(p_school, p_as_of),
                          date_trunc('month', p_as_of - interval '36 months')::date);
  DELETE FROM "AbsenceStatsMonths" s WHERE s."schoolId" = p_school AND s."month" < first_month;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$function$;

CREATE OR REPLACE FUNCTION app.school_export_expire(p_ledger interval)
 RETURNS TABLE(expired integer, purged integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  n_expired integer;
  n_purged  integer;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'SCHOOL_EXPORT_IS_THE_JOBS' USING ERRCODE = 'SS403';
  END IF;
  IF p_ledger IS NULL OR p_ledger < interval '30 days' THEN
    RAISE EXCEPTION 'school_export_expire: the ledger is kept for at least 30 days' USING ERRCODE = 'SS409';
  END IF;
  DELETE FROM "SchoolExportChunks" c
   USING "SchoolExports" e
   WHERE e."id" = c."exportId" AND e."status" = 'READY' AND e."expiresAt" <= clock_timestamp();
  WITH gone AS (
    UPDATE "SchoolExports" SET "status" = 'EXPIRED', "readAbout" = NULL
     WHERE "status" = 'READY' AND "expiresAt" <= clock_timestamp()
    RETURNING 1)
  SELECT count(*)::integer INTO n_expired FROM gone;
  WITH gone AS (
    DELETE FROM "SchoolExports"
     WHERE "status" IN ('EXPIRED', 'FAILED') AND "finishedAt" < clock_timestamp() - p_ledger
       -- Beställningsraden ("vem tog en kopia") är en upptagning om en person: den ligger kvar för en skola som pausat de fasta städningarna.
       AND app.fixed_cleanings_run("schoolId")
    RETURNING 1)
  SELECT count(*)::integer INTO n_purged FROM gone;
  RETURN QUERY SELECT n_expired, n_purged;
END
$function$;

CREATE OR REPLACE FUNCTION app.reporting_remind(p_school uuid, p_today date)
 RETURNS TABLE(notification_id uuid, user_id uuid, email text, meta jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  st "ReportingSettings";
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'REPORTING_RATE_IS_THE_JOBS' USING ERRCODE = 'RR403';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('reporting-remind:' || p_school::text, 0));
  SELECT * INTO st FROM "ReportingSettings" s WHERE s."schoolId" = p_school AND s."teacherReminders" FOR SHARE;
  IF NOT FOUND OR extract(isodow FROM p_today) >= 6 THEN
    RETURN;
  END IF;
  -- Liggaren över vilka lärare som påmints är en upptagning om personer: den rensas bara när skolan inte pausat de fasta städningarna.
  IF app.fixed_cleanings_run(p_school) THEN
    DELETE FROM "ReportingReminders" r WHERE r."schoolId" = p_school AND r."lessonDate" < p_today - 60;
  END IF;
  RETURN QUERY
  WITH due AS MATERIALIZED (
    SELECT l.lesson_id, l.teacher_id, l.day
      FROM app.reporting_lessons(
             p_school, greatest(p_today - 30, st."teacherRemindersOn"), p_today - st."openAfterDays", clock_timestamp()) l
     WHERE NOT l.reported
  ),
  -- Once per lesson and teacher: the ledger's key says so, and a lesson already in it adds no row here.
  ledger AS (
    INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate")
    SELECT p_school, d.teacher_id, d.lesson_id, d.day FROM due d
    ON CONFLICT ("calendarLessonId", "teacherId") DO NOTHING
    RETURNING "teacherId"
  ),
  per_teacher AS (
    SELECT g."teacherId" AS user_id, count(*)::integer AS n FROM ledger g GROUP BY g."teacherId"
  ),
  written AS (
    INSERT INTO "Notifications" ("schoolId", "userId", "type", "meta")
    SELECT p_school, pt.user_id, 'LESSON_REPORT_REMINDER',
           jsonb_build_object('count', pt.n, 'limitDays', st."openAfterDays")
      FROM per_teacher pt
    RETURNING "id", "userId", "meta"
  )
  SELECT w."id", w."userId", u."email", w."meta"
    FROM written w JOIN "Users" u ON u."id" = w."userId" AND u."schoolId" = p_school;
END
$function$;

COMMENT ON FUNCTION app.absence_stats_trim(uuid, date) IS
  'Frånvarostatistik: tar bort månader före de tre senaste läsårens början, utom för en skola som pausat de fasta städningarna (app.fixed_cleanings_run; P3b). Jobbets dörr: refused (AS403) to a session with any login (claims), a person or not.';
COMMENT ON FUNCTION app.school_export_expire(interval) IS
  'K5: READY files past their expiry lose their pieces and their list of persons (EXPIRED); finished orders past the ledger''s period are deleted, except for a school that has paused the fixed cleanings (app.fixed_cleanings_run; P3b). Jobbets dörr: refused (SS403) to a session with any login (claims), a person or not.';
COMMENT ON FUNCTION app.reporting_remind(uuid, date) IS
  'Rapporteringsgrad: tells each teacher of lessons that stood open longer than the school''s limit, once per lesson, in one statement with the ledger; nothing at the weekend or with the switch off; the ledger''s old rows are removed only when the school has not paused the fixed cleanings (app.fixed_cleanings_run; P3b). Answers the notices with the addresses, for the delivery after the commit. Jobbets dörr: refused (RR403) to a session with any login (claims), a person or not.';
