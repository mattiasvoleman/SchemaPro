-- *Lägg ett första schema* är ett jobb med lease: raden i "FirstScheduleRuns".
--
-- ## Vad det är
--
-- Brädet lägger en hel vecka omgång för omgång: Föreslå, Ta in, Lås upp, sedan Gör plats för det som blev över (src/board-fill/). Det tar minuter, så det körs i
-- bakgrunden av den API-process som tog emot begäran, som den administratör som bad om det. Varje steg är EN transaktion: lektionerna, överlämningen till motorn och
-- den här raden skrivs tillsammans eller inte alls. Brädet är därför körningens tillstånd: dör processen mitt i ett steg står de steg som hann bli klara, och inget
-- av det sista. Raden bär det som inte syns på brädet: vem som kör, till när, hur långt den kommit, vad brädet såg ut som när den senast skrev och vad *Ångra allt*
-- går tillbaka till.
--
-- ## Lån, hjärtslag och försök
--
--   "claimedBy"    vilken API-process som kör den, för loggen
--   "attempt"      1 vid start, ett högre tal vid varje Fortsätt. Varje skrivning av raden från en körande process villkoras på det försök den startades med, så att en
--                  process som städningen har gett upp, eller som har blivit omkörd av en Fortsätt, inte kan skriva något mer (hela stegets transaktion rullar tillbaka).
--   "heartbeatAt"  databasens klocka vid körningens senaste livstecken
--   "leaseUntil"   till när körningen håller läsårets plats; förnyas av processen. Högst en timme efter heartbeatAt (CHECK).
--   "startedAt"    när det nuvarande försöket började (städningens tak räknas härifrån, inte från createdAt, eftersom en körning kan fortsättas dagen efter)
--   ett aktivt jobb per läsår, i databasen: det partiella unika indexet FirstScheduleRuns_one_active_per_year (23505)
--
-- ## Vad raden bär
--
--   "mayMoveStanding"  kryssrutan "Får även flytta lektioner som redan låg"
--   "drivenBy"         användarnas id för dem som tryckt Starta eller Fortsätt, den senaste sist. Ingen nyckel. Läses bara så att ingen av dem pekas ut som någon annan
--                      som har ändrat schemat: körningen skriver som den som tryckte.
--   "versionId"        versionen *Före första schemat*, sparad i samma transaktion som den första skrivningen. Ingen nyckel: skolan får ta bort versionen, och då erbjuds
--                      inte *Ångra allt*.
--   "boardState"       grundschemaState (32 hex) efter körningens senaste skrivning. Före nästa skrivning jämförs brädet med den, under årets exklusiva lås.
--   "othersWroteAt"    första gången körningen fann något annat än det den lämnat. Tas aldrig bort: *Ångra allt* återställer hela årets grundschema och får då inte erbjudas.
--   "undoneAt"         *Ångra allt* är gjord.
--   "ownLessons"       {lektionens id: md5 av raden som körningen lämnade den}. En lektion är körningens egen så länge dess rad är oförändrad; har skolan ändrat den är den
--                      skolans. Bara id:n och hashvärden.
--   räknarna           "total", "laid", "moved", och var i körningen den är: "phase", "pass", "round", "rounds", "roundGrade"
--   "leftover"         det som blev över: [{postId, studentGroupId, subjectId, reason, count}], id:n och tal
--
-- Inga namn: av personerna bär raden bara id:n, i "drivenBy" (vem som skrev vad står i ändringsloggen, rad för rad).
--
-- ## Gallring
--
-- app.first_schedule_sweep() (körarens jobb, och före varje start) gör två saker: en aktiv körning vars lån gått ut, eller vars försök är äldre än tre timmar, blir FAILED
-- (FIRST_SCHEDULE_ABANDONED, avslutad när lånet gick ut); en avslutad körning tas bort 30 dagar efter att den avslutades. Med raden försvinner knappen *Ångra allt* och
-- listan över det som blev över. Versionen *Före första schemat* tas inte bort av det: den står kvar i Versioner tills skolan tar bort den.
--
-- ## Vem som läser och skriver
--
-- Genom gatewayn bara, som sökningen efter lärarval (20270227090000): API-rollen app_authenticated har SELECT, INSERT, UPDATE och DELETE; authenticated och anon har
-- ingenting; service_role har SELECT; ingen har TRUNCATE, REFERENCES, TRIGGER eller, på Postgres 17, MAINTAIN. Varje policy är TO app_authenticated:
--
--   first_schedule_runs_admin_select   skolans SCHOOL_ADMIN: varje administratör läser.
--   first_schedule_runs_admin_insert   skolans SCHOOL_ADMIN som skriver SCHEMALAGGNING.
--   first_schedule_runs_admin_update   skolans SCHOOL_ADMIN som skriver SCHEMALAGGNING i WITH CHECK. USING frågar inte området: en radlåsning för en läsning ska
--                                      fungera för varje administratör, och en ändring som området inte tillåter nekas ändå av WITH CHECK.
--   first_schedule_runs_admin_delete   skolans SCHOOL_ADMIN som skriver SCHEMALAGGNING.
--
-- Ingen arm för lärare, mentor, vårdnadshavare, elev, anon, authenticated eller servicen. FORCE ROW LEVEL SECURITY är av, som på varje tabell i schemat.
--
-- ## Vid sidan av det levande API:t: varje lås på en gång, eller inget
--
-- Nycklarna tar Schools och AcademicYears i SHARE ROW EXCLUSIVE (skrivningar väntar, läsningar inte). De tas först, NOWAIT och tillsammans: en vägran rullar tillbaka
-- delförloppet och försöker igen 50 ms senare, så att migreringen aldrig väntar på ett lås medan den håller ett annat. Efter 30 s stoppar den utan att ha ändrat något
-- och kan köras om (prisma migrate resolve --rolled-back, sedan deploy).
--
-- BAKÅTKOMPATIBEL I EN VERSION. En ny typ, en ny tabell och en ny funktion som det gamla API:t inte nämner.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "AcademicYears" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools och AcademicYears var inte lediga på en gång inom 30 s: ingenting är ändrat. Kör prisma migrate resolve --rolled-back 20270411090000_ett_forsta_schema_laggs_av_ett_jobb_med_lease, och sedan deploy igen';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Tabellen.
-- ---------------------------------------------------------------------------

CREATE TYPE "FirstScheduleRunStatus" AS ENUM ('PENDING', 'RUNNING', 'STOPPING', 'SUCCEEDED', 'STOPPED', 'FAILED');

CREATE TABLE "FirstScheduleRuns" (
    "id"              UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId"        UUID NOT NULL,
    "academicYearId"  UUID NOT NULL,
    "status"          "FirstScheduleRunStatus" NOT NULL DEFAULT 'PENDING',
    "mayMoveStanding" BOOLEAN NOT NULL DEFAULT false,
    "drivenBy"        UUID[] NOT NULL DEFAULT '{}',
    "attempt"         INTEGER NOT NULL DEFAULT 1,
    "versionId"       UUID,
    "boardState"      TEXT,
    "othersWroteAt"   TIMESTAMPTZ(6),
    "undoneAt"        TIMESTAMPTZ(6),
    "ownLessons"      JSONB NOT NULL DEFAULT '{}',
    "phase"           TEXT,
    "pass"            INTEGER NOT NULL DEFAULT 0,
    "round"           INTEGER NOT NULL DEFAULT 0,
    "rounds"          INTEGER NOT NULL DEFAULT 0,
    "roundGrade"      INTEGER,
    "total"           INTEGER NOT NULL DEFAULT 0,
    "laid"            INTEGER NOT NULL DEFAULT 0,
    "moved"           INTEGER NOT NULL DEFAULT 0,
    "leftover"        JSONB,
    "stopReason"      TEXT,
    "error"           TEXT,
    "errorCode"       TEXT,
    "errorParams"     JSONB,
    "claimedBy"       TEXT,
    "heartbeatAt"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "leaseUntil"      TIMESTAMPTZ(6) NOT NULL DEFAULT (now() + interval '5 minutes'),
    "createdAt"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "startedAt"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "finishedAt"      TIMESTAMPTZ(6),

    CONSTRAINT "FirstScheduleRuns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirstScheduleRuns_id_schoolId_key" UNIQUE ("id", "schoolId"),
    CONSTRAINT "FirstScheduleRuns_attempt_starts_at_one" CHECK ("attempt" >= 1),
    -- The version and what the board looked like at the run's last write come together: without the one the other cannot be used.
    CONSTRAINT "FirstScheduleRuns_version_has_its_board_state" CHECK (("versionId" IS NULL) = ("boardState" IS NULL)),
    CONSTRAINT "FirstScheduleRuns_boardState_is_a_digest" CHECK ("boardState" IS NULL OR "boardState" ~ '^[0-9a-f]{32}$'),
    -- Undo is of a run that has ended and saved a version.
    CONSTRAINT "FirstScheduleRuns_undone_has_ended_with_a_version" CHECK ("undoneAt" IS NULL OR ("finishedAt" IS NOT NULL AND "versionId" IS NOT NULL)),
    CONSTRAINT "FirstScheduleRuns_ownLessons_is_an_object" CHECK (jsonb_typeof("ownLessons") = 'object'),
    CONSTRAINT "FirstScheduleRuns_leftover_is_a_list" CHECK ("leftover" IS NULL OR jsonb_typeof("leftover") = 'array'),
    CONSTRAINT "FirstScheduleRuns_counters_are_not_negative"
        CHECK ("pass" >= 0 AND "round" >= 0 AND "rounds" >= 0 AND "total" >= 0 AND "laid" >= 0 AND "moved" >= 0),
    -- Open codes, so that a new phase or a new reason needs no migration.
    CONSTRAINT "FirstScheduleRuns_phase_is_a_name" CHECK ("phase" IS NULL OR "phase" ~ '^[A-Z][A-Z0-9_]{0,31}$'),
    CONSTRAINT "FirstScheduleRuns_stopReason_is_a_name" CHECK ("stopReason" IS NULL OR "stopReason" ~ '^[A-Z][A-Z0-9_]{0,31}$'),
    CONSTRAINT "FirstScheduleRuns_errorCode_is_a_name" CHECK ("errorCode" IS NULL OR "errorCode" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
    CONSTRAINT "FirstScheduleRuns_error_is_short" CHECK ("error" IS NULL OR char_length("error") <= 2000),
    -- Finished exactly when it has a finishing time: an active run is never "done", and a done run is never held.
    CONSTRAINT "FirstScheduleRuns_finished_has_a_time"
        CHECK (("status" IN ('SUCCEEDED', 'STOPPED', 'FAILED')) = ("finishedAt" IS NOT NULL)),
    CONSTRAINT "FirstScheduleRuns_failed_has_a_code" CHECK ("status" <> 'FAILED' OR "errorCode" IS NOT NULL),
    CONSTRAINT "FirstScheduleRuns_lease_follows_the_heartbeat"
        CHECK ("leaseUntil" BETWEEN "heartbeatAt" AND "heartbeatAt" + interval '1 hour'),
    CONSTRAINT "FirstScheduleRuns_claimedBy_is_short" CHECK ("claimedBy" IS NULL OR char_length("claimedBy") BETWEEN 1 AND 100)
);

-- Ett aktivt jobb per läsår.
CREATE UNIQUE INDEX "FirstScheduleRuns_one_active_per_year"
    ON "FirstScheduleRuns"("schoolId", "academicYearId")
    WHERE "status" IN ('PENDING', 'RUNNING', 'STOPPING');
-- Sidans läsning av läsårets senaste körning, och skolans och läsårets CASCADE.
CREATE INDEX "FirstScheduleRuns_schoolId_academicYearId_createdAt_idx"
    ON "FirstScheduleRuns"("schoolId", "academicYearId", "createdAt");
-- Städningens fråga över skolor: vilka avslutade rader är äldre än 30 dagar.
CREATE INDEX "FirstScheduleRuns_finishedAt_idx"
    ON "FirstScheduleRuns"("finishedAt") WHERE "finishedAt" IS NOT NULL;

ALTER TABLE "FirstScheduleRuns"
    ADD CONSTRAINT "FirstScheduleRuns_schoolId_fkey"
    FOREIGN KEY ("schoolId") REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Läsåret och skolan tillsammans (skolbundna nycklar, 20270115090000).
ALTER TABLE "FirstScheduleRuns"
    ADD CONSTRAINT "FirstScheduleRuns_academicYearId_schoolId_fkey"
    FOREIGN KEY ("academicYearId", "schoolId") REFERENCES "AcademicYears"("id", "schoolId")
    ON DELETE CASCADE ON UPDATE NO ACTION;

COMMENT ON TABLE "FirstScheduleRuns" IS
  'Lägg ett första schema (F1b, 20270411090000): a run of the board''s own fill in the background of one API process, with a lease (claimedBy, attempt, heartbeatAt, leaseUntil), one active run per year. Every step is one transaction that writes the lessons and this row together. Ids and counts only. Finished rows are removed 30 days after they ended by app.first_schedule_sweep().';
COMMENT ON COLUMN "FirstScheduleRuns"."attempt" IS
  'F1b (20270411090000): 1 at the start, one more at each Fortsätt; every write of the row by a running process is conditioned on the attempt it was started with.';
COMMENT ON COLUMN "FirstScheduleRuns"."drivenBy" IS
  'F1b: the users who pressed start or Fortsätt, the last one last; no key. Read so that none of them is named as somebody else who changed the schedule.';
COMMENT ON COLUMN "FirstScheduleRuns"."versionId" IS
  'F1b: the schedule version saved in the transaction of the run''s first write, the one Ångra allt goes back to. No key: the school may remove the version.';
COMMENT ON COLUMN "FirstScheduleRuns"."boardState" IS
  'F1b: grundschemaState of the year after the run''s last write (32 hex), compared before the next write and by Ångra allt.';
COMMENT ON COLUMN "FirstScheduleRuns"."othersWroteAt" IS
  'F1b: when the run first found the grundschema other than it had left it. Never cleared; Ångra allt is not offered then.';
COMMENT ON COLUMN "FirstScheduleRuns"."ownLessons" IS
  'F1b: {lesson id: md5 of its row as the run left it}. A lesson is the run''s own while its row is unchanged; changed by anyone else it is the school''s.';
COMMENT ON COLUMN "FirstScheduleRuns"."leftover" IS
  'F1b: what was left over, [{postId, studentGroupId, subjectId, reason, count}]: ids and counts.';
COMMENT ON COLUMN "FirstScheduleRuns"."leaseUntil" IS
  'F1b: until when the run holds the year; past it an active run is abandoned (app.first_schedule_sweep). At most an hour past the heartbeat (CHECK).';

-- ---------------------------------------------------------------------------
-- Radnivåskydd. Se inledningen.
-- ---------------------------------------------------------------------------

ALTER TABLE "FirstScheduleRuns" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE POLICY "first_schedule_runs_admin_select" ON "FirstScheduleRuns"
        FOR SELECT TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN');
    CREATE POLICY "first_schedule_runs_admin_insert" ON "FirstScheduleRuns"
        FOR INSERT TO "app_authenticated"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('SCHEMALAGGNING', true)));
    -- USING frågar inte området (avsnitt 106 c): en radlåsning för en läsning ska fungera för varje administratör; WITH CHECK frågar det.
    CREATE POLICY "first_schedule_runs_admin_update" ON "FirstScheduleRuns"
        FOR UPDATE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('SCHEMALAGGNING', true)));
    CREATE POLICY "first_schedule_runs_admin_delete" ON "FirstScheduleRuns"
        FOR DELETE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
               AND (select app.current_user_may('SCHEMALAGGNING', true)));
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Städningen
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.first_schedule_sweep() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  abandoned integer;
  removed integer;
BEGIN
  -- Ett jobbens dörr: gatewayns körare och en start anropar den utan någon inloggning alls. Varje inloggning (en person, en
  -- läsare, nyckelslagningen) vägras (vakten i 20270220090000).
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Städningen av körningar av ett första schema tar ingen inloggning' USING ERRCODE = 'FS403';
  END IF;

  -- En körning förnyar sitt lån medan den arbetar. Efter lånet, eller tre timmar in i ett försök, är processen borta eller fast, och körningen håller läsårets plats
  -- tills den markeras. Det den hunnit lägga står kvar, och Fortsätt tar vid. En rad som ett steg eller en puls håller just nu hoppas över: den lever.
  WITH stale AS (
    SELECT "id", "leaseUntil" FROM "FirstScheduleRuns"
     WHERE "status" IN ('PENDING', 'RUNNING', 'STOPPING')
       AND ("leaseUntil" < now() OR "startedAt" < now() - interval '3 hours')
     FOR UPDATE SKIP LOCKED
  )
  UPDATE "FirstScheduleRuns" r
     SET "status" = 'FAILED',
         "error" = 'The run stopped before it finished: the service that ran it was restarted or lost.',
         "errorCode" = 'FIRST_SCHEDULE_ABANDONED',
         "errorParams" = NULL,
         "finishedAt" = least(stale."leaseUntil", now())
    FROM stale
   WHERE r."id" = stale."id";
  GET DIAGNOSTICS abandoned = ROW_COUNT;

  -- Avslutade rader efter 30 dagar. En aktiv rad (och med den läsårets plats) rörs aldrig här.
  WITH old AS (
    SELECT "id" FROM "FirstScheduleRuns"
     WHERE "finishedAt" IS NOT NULL AND "finishedAt" < now() - interval '30 days'
     FOR UPDATE SKIP LOCKED
  )
  DELETE FROM "FirstScheduleRuns" r
   USING old
   WHERE r."id" = old."id";
  GET DIAGNOSTICS removed = ROW_COUNT;

  RETURN abandoned + removed;
END
$$;

COMMENT ON FUNCTION app.first_schedule_sweep() IS
  'F1b (20270411090000): marks an active first-schedule run whose lease has run out, or whose attempt began more than 3 hours ago, FAILED (FIRST_SCHEDULE_ABANDONED) and deletes runs that ended more than 30 days ago, skipping rows another transaction holds; returns how many rows it changed. Takes no argument, reads nothing back, and refuses (FS403) a call that carries a login.';

-- ---------------------------------------------------------------------------
-- Rättigheter, vaktade
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  r text;
BEGIN
  -- ALL, så att MAINTAIN på Postgres 17 också går.
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "FirstScheduleRuns" FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.first_schedule_sweep() FROM %I', r);
    END IF;
  END LOOP;
  REVOKE ALL ON FUNCTION app.first_schedule_sweep() FROM PUBLIC;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "FirstScheduleRuns" TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.first_schedule_sweep() TO "app_authenticated";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT ON "FirstScheduleRuns" TO "service_role";
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- FIRST_SCHEDULE_REACH: de fyra policyerna ovan och ingen annan; ingen för en PostgREST-roll, tjänsten eller synkens principal.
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
   WHERE p.schemaname = 'public' AND p.tablename = 'FirstScheduleRuns'
     AND NOT (p.roles = '{app_authenticated}'::name[]
              AND p.policyname = 'first_schedule_runs_'
                                 || CASE p.cmd WHEN 'SELECT' THEN 'admin_select'
                                               WHEN 'INSERT' THEN 'admin_insert'
                                               WHEN 'UPDATE' THEN 'admin_update'
                                               WHEN 'DELETE' THEN 'admin_delete'
                                               ELSE 'a policy for every command' END);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIRST_SCHEDULE_REACH: dessa policyer når FirstScheduleRuns utöver administratörernas: %', bad;
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'FirstScheduleRuns') <> 4 THEN
    RAISE EXCEPTION 'FIRST_SCHEDULE_REACH: FirstScheduleRuns har % policyer, inte de fyra ovan',
      (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'FirstScheduleRuns');
  END IF;
END
$$;
