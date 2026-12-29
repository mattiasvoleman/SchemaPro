-- Ett ägarbyte har ett datum och ett jobb (V2b1): överlämningen, det som gällde före datumet, och det jobbet gjorde.
--
-- ## Vad det är
--
-- En timplanspost har en lärare utan datum. När en ny lärare tar över från ett datum byts posten direkt, som i dag, och det som gällde FÖRE datumet sparas i en daterad
-- rad. Belastningens indata (src/staffing/load-input.ts) delar posten vid datumet, och de som jämför en lektions lärare med postens räknar förehalvan till den plats
-- efterträdaren har nu (src/common/handover-history.ts). Den här migreringen skapar tabellerna. Ingen väg för användaren skriver dem ännu (V2b2); tills dess finns inga
-- rader, och då räknar varje läsare som förut.
--
-- ## Tabellerna
--
--   "TeacherHandovers"           en överlämning, och jobbet som kör den: från vem, till vem, från vilket datum, status och framsteg, lån och försök som i F1b
--   "TeacherHandoverPosts"       en post överlämningen ändrade: postens huvudlärare och medlärare FÖRE, datumet, och vem som lämnade och tog över
--   "TeacherHandoverPostShares"  postens lärarandelar före
--   "TeacherHandoverItems"       vad jobbet skrev, rad för rad, för Ångra allt och listan över det som stannar
--
-- ## Kedjor
--
-- En post kan lämnas över flera gånger (A till B, sedan B till C): en rad per gång. Före det första datumet gäller första radens "before", mellan datumen nästa rads,
-- från det sista datumet posten. Raderna ordnas på "fromDate", sedan "createdAt": två på samma dag ger den första noll dagar. Att en ny överlämning av samma post inte
-- börjar före den förra prövar gatewayn (V2b2), under läsårets lås.
--
-- *Ångra allt* tar bort överlämningens rad i "TeacherHandoverPosts" (andelarna följer) i samma transaktion som posten sätts tillbaka, så att läsarna av raderna inte
-- behöver titta på körningens status.
--
-- "fromDate", "fromTeacherId" och "toTeacherId" står också på postraden: läsarna slipper en join mot "TeacherHandovers", som bara administratörer läser. Datumet är
-- detsamma som överlämningens (den sammansatta nyckeln (handoverId, schoolId, fromDate) kräver det), och kan inte flyttas så länge körningen har poster (ON UPDATE NO ACTION).
--
-- ## Lån, hjärtslag och försök (som i "FirstScheduleRuns", 20270411090000)
--
--   "claimedBy", "attempt", "heartbeatAt", "leaseUntil", "startedAt"   samma sak som i F1b; "startedAt" sätts om när ett nytt försök börjar, också Ångra allt
--   högst en aktiv överlämning (PENDING, RUNNING, STOPPING, UNDOING) per skola och läsår: det partiella unika indexet TeacherHandovers_one_active_per_year
--   "finishedAt"   när körningen framåt blev klar (DONE, STOPPED, FAILED); den står kvar under UNDOING och efter UNDONE, eftersom erbjudandet att ångra räknas därifrån
--   "undoStartedAt"  Ångra allt har börjat. Sätts när den börjar och tas aldrig bort: städningen gör en avbruten ångring till FAILED, och utan tidpunkten syntes inte om
--                  körningen bröts på väg framåt eller mitt i ångringen. Med den satt finns bara ett sätt vidare, att fortsätta ångra, också när 30 dagar har
--                  passerat. UNDOING och UNDONE kräver den och PENDING, RUNNING, STOPPING och DONE får inte ha den, så Stoppa kan inte tryckas under en ångring.
--   "undoneAt"     Ångra allt är klar (status UNDONE)
--   "drivenBy"     användarnas id för dem som tryckt Starta, Fortsätt eller Ångra, den senaste sist. Ingen nyckel, som i F1b, så städningen tömmer den när den inte
--                  längre behövs (se Gallring).
--
-- ## Vad raderna bär
--
-- Inga namn. "selection" (vad skolan valde: rad- och lektionsnycklar) och "wrote" (vad jobbet skrev: tider, roller, datum) bär inga personer; de enda personerna
-- står i nyckelkolumnerna mot "Users", så att radering och gallring når dem.
--
-- ## Gallring
--
-- app.teacher_handover_sweep() gör två saker och svarar med hur många rader den ändrade sammanlagt:
--
--   märker en aktiv körning vars lån gått ut, eller vars försök är äldre än tre timmar, som FAILED (TEACHER_HANDOVER_ABANDONED)
--   tömmer "drivenBy" på en avslutad körning (DONE, STOPPED, FAILED eller UNDONE), 30 dagar efter "finishedAt" ("undoneAt" för en ångrad) och när "fromDate" har
--   passerat: Ångra allt erbjuds 30 dagar och alltid medan datumet ligger framåt, och därefter skulle id:n stå kvar som ingen nyckel når när en person tas bort.
--   Trycker någon Fortsätt eller Ångra allt efter det börjar listan om med den personen.
--
-- Den tar aldrig bort en rad: raderna i "TeacherHandoverPosts" och andelarna behövs så länge läsåret finns, och "TeacherHandoverItems" läses av listan över det som
-- stannar. Läsåret och skolan tar med sig allt (CASCADE).
--
-- ## Vem som läser och skriver
--
-- API-rollen app_authenticated har SELECT, INSERT, UPDATE och DELETE; authenticated och anon har ingenting; service_role har SELECT. Varje policy är TO
-- app_authenticated:
--
--   "TeacherHandovers", "TeacherHandoverItems"             skolans SCHOOL_ADMIN läser; att skriva kräver både PLANERING och SCHEMALAGGNING
--   "TeacherHandoverPosts", "TeacherHandoverPostShares"    skolans SCHOOL_ADMIN och TEACHER läser, som "TeachingRequirementShares" (20261205090000): en lärares egen
--                                                          rapport delar posten vid datumet. Att skriva kräver både PLANERING och SCHEMALAGGNING.
--
-- USING på UPDATE frågar inte området (en radlåsning för en läsning ska fungera för varje administratör); WITH CHECK frågar båda.
--
-- ## Vid sidan av det levande API:t: varje lås på en gång, eller inget
--
-- Nycklarna tar Schools, AcademicYears, Users och TeachingRequirements i SHARE ROW EXCLUSIVE (skrivningar väntar, läsningar inte). De tas först, NOWAIT och
-- tillsammans: en vägran rullar tillbaka delförloppet och försöker igen 50 ms senare, så att migreringen aldrig väntar på ett lås medan den håller ett annat. Efter
-- 30 s stoppar den utan att ha ändrat något och kan köras om (prisma migrate resolve --rolled-back, sedan deploy).
--
-- BAKÅTKOMPATIBEL I EN VERSION. En ny typ, fyra nya tabeller och en ny funktion som det gamla API:t inte nämner.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "AcademicYears" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "Users" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "TeachingRequirements" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools, AcademicYears, Users och TeachingRequirements var inte lediga på en gång inom 30 s: ingenting är ändrat. Kör prisma migrate resolve --rolled-back 20270413090000_ett_agarbyte_har_ett_datum_och_ett_jobb, och sedan deploy igen';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Överlämningen och jobbet.
-- ---------------------------------------------------------------------------

CREATE TYPE "TeacherHandoverStatus" AS ENUM ('PENDING', 'RUNNING', 'STOPPING', 'DONE', 'STOPPED', 'FAILED', 'UNDOING', 'UNDONE');

CREATE TABLE "TeacherHandovers" (
    "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId"       UUID NOT NULL,
    "academicYearId" UUID NOT NULL,
    "fromTeacherId"  UUID,
    "toTeacherId"    UUID,
    "fromDate"       DATE NOT NULL,
    "status"         "TeacherHandoverStatus" NOT NULL DEFAULT 'PENDING',
    "selection"      JSONB NOT NULL DEFAULT '{}',
    "versionId"      UUID,
    "phase"          TEXT,
    "total"          INTEGER NOT NULL DEFAULT 0,
    "done"           INTEGER NOT NULL DEFAULT 0,
    "error"          TEXT,
    "errorCode"      TEXT,
    "errorParams"    JSONB,
    "drivenBy"       UUID[] NOT NULL DEFAULT '{}',
    "attempt"        INTEGER NOT NULL DEFAULT 1,
    "claimedBy"      TEXT,
    "heartbeatAt"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "leaseUntil"     TIMESTAMPTZ(6) NOT NULL DEFAULT (now() + interval '5 minutes'),
    "createdAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "startedAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "finishedAt"     TIMESTAMPTZ(6),
    "undoStartedAt"  TIMESTAMPTZ(6),
    "undoneAt"       TIMESTAMPTZ(6),

    CONSTRAINT "TeacherHandovers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TeacherHandovers_id_schoolId_key" UNIQUE ("id", "schoolId"),
    -- The post's row names this: its date is the handover's.
    CONSTRAINT "TeacherHandovers_id_schoolId_fromDate_key" UNIQUE ("id", "schoolId", "fromDate"),
    CONSTRAINT "TeacherHandovers_not_the_same_person"
        CHECK ("fromTeacherId" IS NULL OR "toTeacherId" IS NULL OR "fromTeacherId" <> "toTeacherId"),
    CONSTRAINT "TeacherHandovers_selection_is_an_object" CHECK (jsonb_typeof("selection") = 'object'),
    CONSTRAINT "TeacherHandovers_counters_are_not_negative" CHECK ("total" >= 0 AND "done" >= 0),
    CONSTRAINT "TeacherHandovers_attempt_starts_at_one" CHECK ("attempt" >= 1),
    -- Open codes, so that a new phase or a new error needs no migration.
    CONSTRAINT "TeacherHandovers_phase_is_a_name" CHECK ("phase" IS NULL OR "phase" ~ '^[A-Z][A-Z0-9_]{0,31}$'),
    CONSTRAINT "TeacherHandovers_errorCode_is_a_name" CHECK ("errorCode" IS NULL OR "errorCode" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
    CONSTRAINT "TeacherHandovers_error_is_short" CHECK ("error" IS NULL OR char_length("error") <= 2000),
    CONSTRAINT "TeacherHandovers_errorParams_is_an_object" CHECK ("errorParams" IS NULL OR jsonb_typeof("errorParams") = 'object'),
    CONSTRAINT "TeacherHandovers_claimedBy_is_short" CHECK ("claimedBy" IS NULL OR char_length("claimedBy") BETWEEN 1 AND 100),
    -- Finished exactly when the run forward has ended. An undo keeps the time, since the offer to undo is counted from it.
    CONSTRAINT "TeacherHandovers_finished_has_a_time"
        CHECK (("status" IN ('DONE', 'STOPPED', 'FAILED', 'UNDOING', 'UNDONE')) = ("finishedAt" IS NOT NULL)),
    CONSTRAINT "TeacherHandovers_undone_has_a_time" CHECK (("status" = 'UNDONE') = ("undoneAt" IS NOT NULL)),
    -- An undo that has begun is remembered through a FAILED; a run going forward or done has none. STOPPED and FAILED may have either.
    CONSTRAINT "TeacherHandovers_undo_is_remembered"
        CHECK (("status" NOT IN ('UNDOING', 'UNDONE') OR "undoStartedAt" IS NOT NULL)
           AND ("status" NOT IN ('PENDING', 'RUNNING', 'STOPPING', 'DONE') OR "undoStartedAt" IS NULL)),
    CONSTRAINT "TeacherHandovers_failed_has_a_code" CHECK ("status" <> 'FAILED' OR "errorCode" IS NOT NULL),
    CONSTRAINT "TeacherHandovers_lease_follows_the_heartbeat"
        CHECK ("leaseUntil" BETWEEN "heartbeatAt" AND "heartbeatAt" + interval '1 hour')
);

-- Ett aktivt jobb per läsår.
CREATE UNIQUE INDEX "TeacherHandovers_one_active_per_year"
    ON "TeacherHandovers"("schoolId", "academicYearId")
    WHERE "status" IN ('PENDING', 'RUNNING', 'STOPPING', 'UNDOING');
-- Sidans lista över läsårets överlämningar, och skolans och läsårets CASCADE.
CREATE INDEX "TeacherHandovers_schoolId_academicYearId_createdAt_idx"
    ON "TeacherHandovers"("schoolId", "academicYearId", "createdAt");
CREATE INDEX "TeacherHandovers_fromTeacherId_idx" ON "TeacherHandovers"("fromTeacherId");
CREATE INDEX "TeacherHandovers_toTeacherId_idx" ON "TeacherHandovers"("toTeacherId");

ALTER TABLE "TeacherHandovers"
    ADD CONSTRAINT "TeacherHandovers_schoolId_fkey"
    FOREIGN KEY ("schoolId") REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeacherHandovers"
    ADD CONSTRAINT "TeacherHandovers_academicYearId_schoolId_fkey"
    FOREIGN KEY ("academicYearId", "schoolId") REFERENCES "AcademicYears"("id", "schoolId")
    ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandovers"
    ADD CONSTRAINT "TeacherHandovers_fromTeacherId_schoolId_fkey"
    FOREIGN KEY ("fromTeacherId", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("fromTeacherId") ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandovers"
    ADD CONSTRAINT "TeacherHandovers_toTeacherId_schoolId_fkey"
    FOREIGN KEY ("toTeacherId", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("toTeacherId") ON UPDATE NO ACTION;

-- ---------------------------------------------------------------------------
-- Det som gällde före datumet.
-- ---------------------------------------------------------------------------

CREATE TABLE "TeacherHandoverPosts" (
    "id"                UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId"          UUID NOT NULL,
    "handoverId"        UUID NOT NULL,
    "requirementId"     UUID NOT NULL,
    "fromDate"          DATE NOT NULL,
    "fromTeacherId"     UUID,
    "toTeacherId"       UUID,
    "beforeTeacherId"   UUID,
    "beforeCoTeacherId" UUID,
    "createdAt"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "TeacherHandoverPosts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TeacherHandoverPosts_id_schoolId_key" UNIQUE ("id", "schoolId"),
    CONSTRAINT "TeacherHandoverPosts_not_the_same_person"
        CHECK ("fromTeacherId" IS NULL OR "toTeacherId" IS NULL OR "fromTeacherId" <> "toTeacherId")
);

CREATE UNIQUE INDEX "TeacherHandoverPosts_handoverId_requirementId_key"
    ON "TeacherHandoverPosts"("handoverId", "requirementId");
-- Läsarna frågar postens rader i datumordning.
CREATE INDEX "TeacherHandoverPosts_requirementId_fromDate_idx" ON "TeacherHandoverPosts"("requirementId", "fromDate");
CREATE INDEX "TeacherHandoverPosts_schoolId_idx" ON "TeacherHandoverPosts"("schoolId");
CREATE INDEX "TeacherHandoverPosts_fromTeacherId_idx" ON "TeacherHandoverPosts"("fromTeacherId");
CREATE INDEX "TeacherHandoverPosts_toTeacherId_idx" ON "TeacherHandoverPosts"("toTeacherId");
CREATE INDEX "TeacherHandoverPosts_beforeTeacherId_idx" ON "TeacherHandoverPosts"("beforeTeacherId");
CREATE INDEX "TeacherHandoverPosts_beforeCoTeacherId_idx" ON "TeacherHandoverPosts"("beforeCoTeacherId");

ALTER TABLE "TeacherHandoverPosts"
    ADD CONSTRAINT "TeacherHandoverPosts_schoolId_fkey"
    FOREIGN KEY ("schoolId") REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeacherHandoverPosts"
    ADD CONSTRAINT "TeacherHandoverPosts_handoverId_schoolId_fromDate_fkey"
    FOREIGN KEY ("handoverId", "schoolId", "fromDate") REFERENCES "TeacherHandovers"("id", "schoolId", "fromDate")
    ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandoverPosts"
    ADD CONSTRAINT "TeacherHandoverPosts_requirementId_schoolId_fkey"
    FOREIGN KEY ("requirementId", "schoolId") REFERENCES "TeachingRequirements"("id", "schoolId")
    ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandoverPosts"
    ADD CONSTRAINT "TeacherHandoverPosts_fromTeacherId_schoolId_fkey"
    FOREIGN KEY ("fromTeacherId", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("fromTeacherId") ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandoverPosts"
    ADD CONSTRAINT "TeacherHandoverPosts_toTeacherId_schoolId_fkey"
    FOREIGN KEY ("toTeacherId", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("toTeacherId") ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandoverPosts"
    ADD CONSTRAINT "TeacherHandoverPosts_beforeTeacherId_schoolId_fkey"
    FOREIGN KEY ("beforeTeacherId", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("beforeTeacherId") ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandoverPosts"
    ADD CONSTRAINT "TeacherHandoverPosts_beforeCoTeacherId_schoolId_fkey"
    FOREIGN KEY ("beforeCoTeacherId", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("beforeCoTeacherId") ON UPDATE NO ACTION;

CREATE TABLE "TeacherHandoverPostShares" (
    "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId"       UUID NOT NULL,
    "handoverPostId" UUID NOT NULL,
    "teacherId"      UUID,
    "lessons"        INTEGER NOT NULL,
    "minutes"        INTEGER NOT NULL,

    CONSTRAINT "TeacherHandoverPostShares_pkey" PRIMARY KEY ("id"),
    -- The shares' own bounds (TeachingRequirementShares): a copy of a row that passed them.
    CONSTRAINT "TeacherHandoverPostShares_lessons_is_sane" CHECK ("lessons" BETWEEN 1 AND 39),
    CONSTRAINT "TeacherHandoverPostShares_minutes_is_sane" CHECK ("minutes" BETWEEN 15 AND 240 AND "minutes" % 5 = 0)
);

-- NULLS DISTINCT, as the shares' own: two deleted teachers leave two teacherless shares.
CREATE UNIQUE INDEX "TeacherHandoverPostShares_handoverPostId_teacherId_minutes_key"
    ON "TeacherHandoverPostShares"("handoverPostId", "teacherId", "minutes");
CREATE INDEX "TeacherHandoverPostShares_teacherId_idx" ON "TeacherHandoverPostShares"("teacherId");
CREATE INDEX "TeacherHandoverPostShares_schoolId_idx" ON "TeacherHandoverPostShares"("schoolId");

ALTER TABLE "TeacherHandoverPostShares"
    ADD CONSTRAINT "TeacherHandoverPostShares_schoolId_fkey"
    FOREIGN KEY ("schoolId") REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeacherHandoverPostShares"
    ADD CONSTRAINT "TeacherHandoverPostShares_handoverPostId_schoolId_fkey"
    FOREIGN KEY ("handoverPostId", "schoolId") REFERENCES "TeacherHandoverPosts"("id", "schoolId")
    ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "TeacherHandoverPostShares"
    ADD CONSTRAINT "TeacherHandoverPostShares_teacherId_schoolId_fkey"
    FOREIGN KEY ("teacherId", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("teacherId") ON UPDATE NO ACTION;

-- ---------------------------------------------------------------------------
-- Vad jobbet skrev.
-- ---------------------------------------------------------------------------

CREATE TABLE "TeacherHandoverItems" (
    "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
    "schoolId"   UUID NOT NULL,
    "handoverId" UUID NOT NULL,
    "kind"       TEXT NOT NULL,
    "refId"      UUID NOT NULL,
    "newRefId"   UUID,
    "wrote"      JSONB NOT NULL DEFAULT '{}',
    "reason"     TEXT,
    "createdAt"  TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "TeacherHandoverItems_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TeacherHandoverItems_kind_is_a_name" CHECK ("kind" ~ '^[A-Z][A-Z0-9_]{0,31}$'),
    CONSTRAINT "TeacherHandoverItems_reason_is_a_name" CHECK ("reason" IS NULL OR "reason" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
    CONSTRAINT "TeacherHandoverItems_wrote_is_an_object" CHECK (jsonb_typeof("wrote") = 'object')
);

-- En rad per sak och överlämning; indexet bär också handoverId:s CASCADE.
CREATE UNIQUE INDEX "TeacherHandoverItems_handoverId_kind_refId_key"
    ON "TeacherHandoverItems"("handoverId", "kind", "refId");
CREATE INDEX "TeacherHandoverItems_schoolId_idx" ON "TeacherHandoverItems"("schoolId");

ALTER TABLE "TeacherHandoverItems"
    ADD CONSTRAINT "TeacherHandoverItems_schoolId_fkey"
    FOREIGN KEY ("schoolId") REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeacherHandoverItems"
    ADD CONSTRAINT "TeacherHandoverItems_handoverId_schoolId_fkey"
    FOREIGN KEY ("handoverId", "schoolId") REFERENCES "TeacherHandovers"("id", "schoolId")
    ON DELETE CASCADE ON UPDATE NO ACTION;

COMMENT ON TABLE "TeacherHandovers" IS
  'Överlämningen och jobbet (V2b, 20270413090000): a teacher''s posts, lessons and duties go to another from a date, in the background of one API process with a lease (claimedBy, attempt, heartbeatAt, leaseUntil), one active per year. Ids and counts only. Never removed by the sweep.';
COMMENT ON TABLE "TeacherHandoverPosts" IS
  'V2b (20270413090000): a timplanspost a handover changed: who held it BEFORE, the date, and who left and took over. The load report splits the post at the date and the readers of a lesson''s teacher count the first half as the successor''s (src/common/handover-history.ts). Read like the post''s shares; removed by Ångra allt, never by a sweep.';
COMMENT ON TABLE "TeacherHandoverPostShares" IS
  'V2b (20270413090000): the post''s lärarandelar before the handover.';
COMMENT ON TABLE "TeacherHandoverItems" IS
  'V2b (20270413090000): what the handover''s job wrote, row by row (kind, the row, the new half or copy, and what it wrote), for Ångra allt and the list of what stays. No foreign key to the rows: they may go.';
COMMENT ON COLUMN "TeacherHandovers"."drivenBy" IS
  'V2b: the users who pressed start, Fortsätt or Ångra, the last one last; no key. Read so that none of them is named as somebody else who changed what the run wrote. Emptied by app.teacher_handover_sweep() 30 days after the run ended, once its date has passed.';
COMMENT ON COLUMN "TeacherHandovers"."undoStartedAt" IS
  'V2b: when Ångra allt began; never taken back. While it is set the only way on is to go on undoing.';
COMMENT ON COLUMN "TeacherHandovers"."versionId" IS
  'V2b: the schedule version saved before the run wrote; no key, the school may remove it. Not what Ångra allt goes back to (that is the items).';
COMMENT ON COLUMN "TeacherHandovers"."finishedAt" IS
  'V2b: when the run forward ended (DONE, STOPPED, FAILED); kept through UNDOING and UNDONE, since the offer to undo is counted from it.';

-- ---------------------------------------------------------------------------
-- Radnivåskydd. Se inledningen.
-- ---------------------------------------------------------------------------

ALTER TABLE "TeacherHandovers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TeacherHandoverPosts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TeacherHandoverPostShares" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TeacherHandoverItems" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  one record;
  admin constant text := '"schoolId" = (select app.current_school_id()) AND (select app.current_user_role()) = ''SCHOOL_ADMIN''';
  writes constant text := ' AND (select app.current_user_may(''PLANERING'', true)) AND (select app.current_user_may(''SCHEMALAGGNING'', true))';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;
  FOR one IN SELECT * FROM (VALUES
      ('TeacherHandovers',          'teacher_handovers',            admin),
      ('TeacherHandoverItems',      'teacher_handover_items',       admin),
      ('TeacherHandoverPosts',      'teacher_handover_posts',       NULL),
      ('TeacherHandoverPostShares', 'teacher_handover_post_shares', NULL)) AS t(tbl, prefix, readers)
  LOOP
    -- The posts and the shares are read by the staff of the school, as the post's shares are; the run and its items by its administrators.
    IF one.readers IS NULL THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO "app_authenticated" USING (%s)', one.prefix || '_staff_select', one.tbl,
                     '"schoolId" = (select app.current_school_id()) AND (select app.current_user_role()) IN (''SCHOOL_ADMIN'', ''TEACHER'')');
    ELSE
      EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO "app_authenticated" USING (%s)', one.prefix || '_admin_select', one.tbl, one.readers);
    END IF;
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO "app_authenticated" WITH CHECK (%s)', one.prefix || '_admin_insert', one.tbl, admin || writes);
    -- USING frågar inte området (se inledningen); WITH CHECK frågar båda.
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO "app_authenticated" USING (%s) WITH CHECK (%s)', one.prefix || '_admin_update', one.tbl, admin, admin || writes);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO "app_authenticated" USING (%s)', one.prefix || '_admin_delete', one.tbl, admin || writes);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Städningen
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.teacher_handover_sweep() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  abandoned integer;
  forgotten integer;
BEGIN
  -- Ett jobbens dörr: gatewayns körare och en start anropar den utan någon inloggning alls. Varje inloggning (en person, en
  -- läsare, nyckelslagningen) vägras (vakten i 20270220090000).
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Städningen av överlämningar tar ingen inloggning' USING ERRCODE = 'TH403';
  END IF;

  -- En körning förnyar sitt lån medan den arbetar. Efter lånet, eller tre timmar in i ett försök, är processen borta eller fast, och körningen håller läsårets plats
  -- tills den markeras. Det den hunnit skriva står kvar, och Fortsätt eller Ångra allt tar vid. En rad som ett steg eller en puls håller just nu hoppas över.
  WITH stale AS (
    SELECT "id", "leaseUntil" FROM "TeacherHandovers"
     WHERE "status" IN ('PENDING', 'RUNNING', 'STOPPING', 'UNDOING')
       AND ("leaseUntil" < now() OR "startedAt" < now() - interval '3 hours')
     FOR UPDATE SKIP LOCKED
  )
  UPDATE "TeacherHandovers" h
     SET "status" = 'FAILED',
         "error" = 'The run stopped before it finished: the service that ran it was restarted or lost.',
         "errorCode" = 'TEACHER_HANDOVER_ABANDONED',
         "errorParams" = NULL,
         "finishedAt" = coalesce(h."finishedAt", least(stale."leaseUntil", now()))
    FROM stale
   WHERE h."id" = stale."id";
  GET DIAGNOSTICS abandoned = ROW_COUNT;

  -- Listan över vem som tryckt behövs så länge Ångra allt erbjuds. "Passerat" är passerat i varje tidszon (UTC:s datum minus en dag): städningen ska inte bero på
  -- att varje skolas tidszonssträng går att läsa, och en dag senare gör ingen skillnad här.
  WITH quiet AS (
    SELECT "id" FROM "TeacherHandovers"
     WHERE "status" IN ('DONE', 'STOPPED', 'FAILED', 'UNDONE')
       AND cardinality("drivenBy") > 0
       AND coalesce("undoneAt", "finishedAt") < now() - interval '30 days'
       AND "fromDate" < (now() AT TIME ZONE 'UTC')::date - 1
     FOR UPDATE SKIP LOCKED
  )
  UPDATE "TeacherHandovers" h
     SET "drivenBy" = '{}'
    FROM quiet
   WHERE h."id" = quiet."id";
  GET DIAGNOSTICS forgotten = ROW_COUNT;

  RETURN abandoned + forgotten;
END
$$;

COMMENT ON FUNCTION app.teacher_handover_sweep() IS
  'V2b (20270413090000): marks an active handover whose lease has run out, or whose attempt began more than 3 hours ago, FAILED (TEACHER_HANDOVER_ABANDONED), and empties "drivenBy" of a finished one (DONE, STOPPED, FAILED or UNDONE) 30 days after it ended and once its date has passed; skips rows another transaction holds; deletes nothing; returns how many rows it changed. Takes no argument, reads nothing back, and refuses (TH403) a call that carries a login.';

-- ---------------------------------------------------------------------------
-- Rättigheter, vaktade
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['TeacherHandovers', 'TeacherHandoverPosts', 'TeacherHandoverPostShares', 'TeacherHandoverItems'] LOOP
    -- ALL, så att MAINTAIN på Postgres 17 också går.
    FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I', t, r);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO "app_authenticated"', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT SELECT ON %I TO "service_role"', t);
    END IF;
  END LOOP;

  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.teacher_handover_sweep() FROM %I', r);
    END IF;
  END LOOP;
  REVOKE ALL ON FUNCTION app.teacher_handover_sweep() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.teacher_handover_sweep() TO "app_authenticated";
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- TEACHER_HANDOVER_REACH: policyerna ovan och ingen annan; ingen för en PostgREST-roll, tjänsten eller synkens principal.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  bad text;
  n int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    RETURN;
  END IF;
  SELECT string_agg(p.tablename || '.' || p.policyname || ' ' || p.cmd || ' ' || p.roles::text, ', ' ORDER BY p.tablename, p.policyname) INTO bad
    FROM pg_policies p
   WHERE p.schemaname = 'public'
     AND p.tablename IN ('TeacherHandovers', 'TeacherHandoverPosts', 'TeacherHandoverPostShares', 'TeacherHandoverItems')
     AND p.roles <> '{app_authenticated}'::name[];
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'TEACHER_HANDOVER_REACH: dessa policyer når överlämningens tabeller utöver API:t: %', bad;
  END IF;
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename IN ('TeacherHandovers', 'TeacherHandoverPosts', 'TeacherHandoverPostShares', 'TeacherHandoverItems');
  IF n <> 16 THEN
    RAISE EXCEPTION 'TEACHER_HANDOVER_REACH: överlämningens fyra tabeller har % policyer, inte 16', n;
  END IF;
END
$$;
