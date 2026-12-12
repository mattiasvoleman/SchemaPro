-- De fasta städningarna kan pausas per skola, och är pausade för varje skola från 2027-01-01 tills skolan slår på dem (P3b, omgång 17).
--
-- Från 2027-01-01 gäller offentlighetsprincipen hos enskilda huvudmän (OSL 2 kap. 3 a §, skollagen 29 kap. 15-16 f §§), och det som en skola tar emot eller upprättar kan vara en allmän handling.
-- Om bevarandetiden når just de upptagningar som står nedan är en öppen fråga till juristen (dataskydd-sakbeskrivningen). Gallring går inte att ångra, bevarande går att ändra senare.
-- Rastras fasta städningar (dataskydd-sakbeskrivningen 8.3) körs oavsett skolans beslut. De flesta rör teknisk data och ingen handling, men tre rör upptagningar om personer, och de pausas här:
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
-- ## Beside the live API: Schools at once, or nothing
--
-- The one key (FixedCleaningSettings -> Schools) takes Schools in SHARE ROW EXCLUSIVE for the length of the file (it blocks writes to Schools, not reads or the KEY SHARE of a foreign-key check; the
-- table is empty, so the key validates nothing). The lock is taken NOWAIT in a loop, never waits while it holds a lock, and after 30 s stops with nothing done and can be rerun. The three functions are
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
      LOCK TABLE "Schools" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools was not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270403090000_de_fasta_stadningarna_kan_pausas_for_skolan, then deploy)';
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
  'P3b (20270403090000): whether the school runs the fixed cleanings that touch records about people (absence statistics, the export ledger, the reporting-reminder ledger). One row per school; no row is "run until 2027-01-01 and paused after". No person is named: the decision is stamped with its time and an optional reference to the dokumenthanteringsplan.';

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

-- Whether the fixed cleanings that touch records about people may run for a school: its own decision, or, with none, until the end of 2026 at the school.
-- `p_on` is the day the question is asked on (the school's today when it is left out): the rule can be shown on a day that has not come, which a clock cannot.
CREATE FUNCTION app.fixed_cleanings_run(p_school uuid, p_on date DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(
    (SELECT f."runs" FROM "FixedCleaningSettings" f WHERE f."schoolId" = p_school),
    coalesce(p_on, (clock_timestamp() AT TIME ZONE coalesce((SELECT s."timezone" FROM "Schools" s WHERE s."id" = p_school), 'Europe/Stockholm'))::date) < DATE '2027-01-01')
$$;

COMMENT ON FUNCTION app.fixed_cleanings_run(uuid, date) IS
  'P3b: whether the fixed cleanings that touch records about people (absence statistics, the export ledger, the reporting-reminder ledger) may run for the school: its FixedCleaningSettings.runs, or with no row, before 2027-01-01 (on p_on, or at the school today).';

-- What the page asks: the answer for the caller's own school and no other (the function above takes any school and is run by the cleanings, which are definers, and by the owner).
CREATE FUNCTION app.fixed_cleanings_run_today() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT app.fixed_cleanings_run(app.current_school_id())
$$;

COMMENT ON FUNCTION app.fixed_cleanings_run_today() IS
  'P3b: app.fixed_cleanings_run for the caller''s own school today; NULL for a session with no school.';

ALTER TABLE "FixedCleaningSettings" ENABLE ROW LEVEL SECURITY;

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

    -- The page asks what the school's cleanings do today, through the function that answers for the caller's own school (the day rule is the database's).
    GRANT EXECUTE ON FUNCTION app.fixed_cleanings_run_today() TO "app_authenticated";
  END IF;

  FOREACH r IN ARRAY ARRAY['authenticated', 'anon'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "FixedCleaningSettings" FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "FixedCleaningSettings" FROM service_role;
  END IF;
  -- PostgreSQL 17's MAINTAIN (REINDEX, CLUSTER, VACUUM, LOCK): the owner's alone.
  IF current_setting('server_version_num')::int >= 170000 THEN
    FOREACH r IN ARRAY ARRAY['authenticated', 'app_authenticated', 'service_role', 'anon'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE MAINTAIN ON "FixedCleaningSettings" FROM %I', r);
      END IF;
    END LOOP;
  END IF;

  REVOKE ALL ON FUNCTION app.fixed_cleanings_run(uuid, date) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_run_today() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_run(uuid, date) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_run_today() FROM %I', r);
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
