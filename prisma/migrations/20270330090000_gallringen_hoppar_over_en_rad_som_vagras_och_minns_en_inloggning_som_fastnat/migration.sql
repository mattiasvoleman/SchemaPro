-- Gallringen hoppar över en rad som en utlösare vägrar, och minns en inloggning som fastnat (granskning g670-673, #673: M1 och g582 L-4).
--
-- 1. EN RAD SOM VÄGRAS. app.gallring_purge tog ett parti i en sats: en rad som en utlösare eller en nyckel alltid vägrar rullade tillbaka hela partiet, och
--    slaget för skolan stod stilla natt efter natt, också de rader i partiet som skulle ha gått (mätt: noll av femtio, varje natt). Nu tas varje sats genom
--    app.gallring_take: samma sats för hela partiet, och faller den för att en rad vägras (en nyckel eller en kontroll, radens egna värden, en utlösare som säger
--    nej: SQLSTATE-klass 22, 23 eller 27, P0001 eller en egen kod) delas partiet på mitten och varje hälft prövas för sig, tills det som vägras är en enda rad. Den raden räknas, och den står inte på något ställe
--    utom som ett tal: GallringRuns.waiting får <slag>_REFUSED (högst så många rader i ett anrop som kvällen fann vägrade), och slaget är inte "klart" (complete). De andra
--    raderna går. Kostnaden är bara att partiet delas: en rad som vägras kostar log2(partiets storlek) satser, och ett parti utan en sådan rad är samma sats som förut.
--    Varje annat fel (en rättighet som saknas, en funktion eller en tabell som är borta, minne, disk, ett lås, ett dödläge, en tidsgräns) är ingen rads och går vidare:
--    slaget lämnas och passet misslyckas, som förut. Antalet vägrade lämnas också i app.gallring_last_refused, som jobbet läser i samma transaktion och loggar.
--
-- 2. EN INLOGGNING SOM FASTNAT. En avgången persons inloggning hos leverantören som inte går att radera hölls kvar i det oändliga: varje försök är ett anrop till
--    leverantören, och natten räknades som inte klar och togs om var andra timme. Nu har personen ett minne, en rad i GallringLoginFailures (en egen liten tabell, inte
--    kolumner på Users: Users läses av många vägar och policyer, och en räknare om gallringen hör inte hemma bredvid en persons uppgifter): failures är antalet NÄTTER
--    (högst ett för varje skoldag) som raderingen misslyckats, lastFailedOn den senaste, parkedOn dagen då inloggningen parkerades. Efter sju nätter är inloggningen
--    "parkerad": den står på sidan som något en människa gör (waiting.DEPARTED_PEOPLE_LOGIN_PARKED) och leverantören anropas bara var fjortonde natt därefter, så att
--    en inloggning som någon rättat hos leverantören tas av sig själv. Ett minne som är äldre än personens senaste avaktivering gäller inte (en person som återaktiverats och
--    slutat igen börjar om). SKÄLET FÖR SJU OCH FJORTON: sju nätter är en veckas leverantörsavbrott eller en inloggning som hålls kvar någon annanstans, och ett fel som
--    varat så länge är inte längre ett som går över av sig själv; fjorton är den långsammaste omtagning som ändå tar en rättad inloggning inom en fjortondag utan en
--    knapp att trycka på, och den håller anropen till leverantören nere till ett i fjorton nätter för en inloggning som ingen rättar. app.gallring_claim_person svarar nu
--    också med attempt (om jobbet ska försöka i natt: inte för en parkerad inloggning som försökts de senaste fjorton nätterna), och app.gallring_login_failed skriver ett misslyckande.
--
-- Tabellen har radsäkerhet på och en enda policy: skolans administratör läser sin skolas rader (som GallringRuns), så att registerutdraget kan ta med den (en uppgift om
-- personen som skolan behandlar; rätten till tillgång gäller). Ingen elev, lärare eller vårdnadshavare läser den, och ingen roll skriver den: bara de två funktionerna ovan
-- skriver, som ägaren, och de vägrar en session som bär en inloggning (GL403). Sidan visar det som körningen sparar (GallringRuns.waiting: ett tal). Raden följer med personen
-- när hen tas bort (främmande nyckel, CASCADE) och står kvar, som ett tal och två datum utan namn, på en person som gallringen pseudonymiserat. Inga rader ändras i någon annan tabell.
--
-- Migreringen är additiv: en tabell och fyra funktioner. En äldre API mot de nya funktionerna gallrar som förut (claim_person har bara fler kolumner, och purge returnerar samma tal).

-- ---------------------------------------------------------------------------
-- Vid sidan av det levande API:t: varje lås på en gång, eller inget (g670b)
-- ---------------------------------------------------------------------------
-- Tabellens två främmande nycklar tar Schools och Users i SHARE ROW EXCLUSIVE (skrivningar väntar, läsningar inte). Förfrågningar tar dem i alla ordningar,
-- så en migrering som väntade på ett lås medan den höll ett annat kunde sluta en cykel (mätt: en förfrågan som skrivit Users och sedan Schools fick "deadlock
-- detected"), och en som väntade köade alla skrivningar bakom sig (mätt: en öppen transaktion på fyra sekunder höll en orelaterad Users-skrivning i drygt tre).
-- De två tas därför först, NOWAIT och tillsammans: en vägran rullar tillbaka delförloppet och med det vad det fått, och försöker igen 50 ms senare. Den väntar
-- aldrig medan den håller ett lås. Efter 30 s av vägranden stoppar den utan att ha ändrat något och kan köras om.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "Users" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools och Users var inte lediga på en gång inom 30 s: ingenting är ändrat. Kör prisma migrate resolve --rolled-back 20270330090000_gallringen_hoppar_over_en_rad_som_vagras_och_minns_en_inloggning_som_fastnat och sedan prisma migrate deploy igen: utan det första svarar deploy P3009 (en misslyckad migrering) och kör ingenting.';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE TABLE "GallringLoginFailures" (
    "userId"       UUID NOT NULL,
    "schoolId"     UUID NOT NULL,
    "failures"     SMALLINT NOT NULL,
    "lastFailedOn" DATE NOT NULL,
    "parkedOn"     DATE,

    CONSTRAINT "GallringLoginFailures_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "GallringLoginFailures_failures_are_nights" CHECK ("failures" >= 1),
    -- Parked exactly when the seventh night has failed (the number is app.gallring_login_failed's and app.gallring_claim_person's).
    CONSTRAINT "GallringLoginFailures_parked_after_seven" CHECK (("parkedOn" IS NOT NULL) = ("failures" >= 7))
);

-- The key's cascade when a school is removed.
CREATE INDEX "GallringLoginFailures_schoolId_idx" ON "GallringLoginFailures"("schoolId");

ALTER TABLE "GallringLoginFailures"
    ADD CONSTRAINT "GallringLoginFailures_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GallringLoginFailures"
    ADD CONSTRAINT "GallringLoginFailures_userId_schoolId_fkey" FOREIGN KEY ("userId", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON DELETE CASCADE ON UPDATE NO ACTION;

COMMENT ON TABLE "GallringLoginFailures" IS
  'What the nightly gallring remembers of a departed person''s login that the provider would not delete (20270330090000): failures = NIGHTS (at most one for each school day), lastFailedOn the latest, parkedOn the day it was parked for a human (seven nights; the provider is then asked every fourteenth night). Written only by app.gallring_claim_person and app.gallring_login_failed, as the owner; read by the school''s administrators (one policy) and read for the person''s registerutdrag. A memory older than the person''s latest deactivation does not count.';

ALTER TABLE "GallringLoginFailures" ENABLE ROW LEVEL SECURITY;

-- The school's administrators read their own school's rows (the registerutdrag takes the person's own row with it); nobody writes through a policy.
CREATE POLICY "gallring_login_failures_admin_select" ON "GallringLoginFailures"
    FOR SELECT TO "authenticated"
    USING ("schoolId" = (select app.current_school_id()) AND (select app.current_user_role()) = 'SCHOOL_ADMIN');

DO $$
DECLARE
  r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    REVOKE ALL ON "GallringLoginFailures" FROM "app_authenticated";
    GRANT SELECT ON "GallringLoginFailures" TO "app_authenticated";
  END IF;
  FOREACH r IN ARRAY ARRAY['authenticated', 'anon'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "GallringLoginFailures" FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    -- Nothing, not even a read: service_role has no use for the table.
    REVOKE ALL ON "GallringLoginFailures" FROM "service_role";
  END IF;
  -- PostgreSQL 17's MAINTAIN (REINDEX, CLUSTER, VACUUM, LOCK): the owner's alone.
  IF current_setting('server_version_num')::int >= 170000 THEN
    FOREACH r IN ARRAY ARRAY['authenticated', 'app_authenticated', 'service_role', 'anon'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE MAINTAIN ON "GallringLoginFailures" FROM %I', r);
      END IF;
    END LOOP;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- app.gallring_take: one statement of a purge, a batch of rows, and what cannot be taken is told from what can
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.gallring_take(p_table text, p_verb text, p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  stmt text;
  n integer;
  half integer;
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN 0;
  END IF;
  stmt := CASE p_verb
    WHEN 'DELETE' THEN format('DELETE FROM %I WHERE "id" = ANY($1)', p_table)
    WHEN 'CLEAR_REASON' THEN format('UPDATE %I SET "reasonId" = NULL WHERE "id" = ANY($1)', p_table)
    ELSE NULL
  END;
  IF stmt IS NULL THEN
    RAISE EXCEPTION 'GALLRING_UNKNOWN_VERB' USING ERRCODE = 'GL400';
  END IF;
  BEGIN
    EXECUTE stmt USING p_ids;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  EXCEPTION
    WHEN OTHERS THEN
      -- A row is refused by a key or a check (23), by its own data (22), by a trigger that undoes the change (27), or by a trigger that says so: a plain RAISE (P0001) or a
      -- code of the product's own (two letters, such as SS409). Nothing else is a row's: no right, or a function or a table that is gone (42), no memory or disk (53, 54),
      -- an error in the server (58, XX), a lock, a deadlock (40, 55P03). Those go up: the job tries a lock or a deadlock again, and anything else leaves the kind and fails
      -- the pass, where it is seen. A statement cancelled for its time (57014) is not caught here at all.
      IF NOT (left(SQLSTATE, 2) IN ('22', '23', '27') OR SQLSTATE = 'P0001' OR (SQLSTATE ~ '^[A-Z]{2}[0-9]{3}$' AND left(SQLSTATE, 2) NOT IN ('HV', 'XX'))) THEN
        RAISE;
      END IF;
      IF cardinality(p_ids) = 1 THEN
        -- One row that is refused: counted, and not taken. app.gallring_purge tells the run and the job.
        PERFORM set_config('app.gallring_refused',
          (COALESCE(NULLIF(current_setting('app.gallring_refused', true), '')::integer, 0) + 1)::text, true);
        RETURN 0;
      END IF;
  END;
  half := cardinality(p_ids) / 2;
  RETURN app.gallring_take(p_table, p_verb, p_ids[1:half]) + app.gallring_take(p_table, p_verb, p_ids[half + 1:cardinality(p_ids)]);
END
$function$;

-- ---------------------------------------------------------------------------
-- app.gallring_purge: every statement through app.gallring_take, and the rows it could not take on the run
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.gallring_purge(p_run uuid, p_type "RetentionDataType", p_limit integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r "GallringRuns";
  cutoff date;
  today date;
  budget integer := greatest(least(p_limit, 5000), 1);
  n integer := 0;
  step integer;
  refused integer;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'GALLRING_IS_THE_JOBS' USING ERRCODE = 'GL403';
  END IF;
  IF p_type = 'DEPARTED_PEOPLE' THEN
    RAISE EXCEPTION 'GALLRING_PEOPLE_ARE_PSEUDONYMISED' USING ERRCODE = 'GL400';
  END IF;
  -- FOR UPDATE: one call of a run at a time.
  SELECT * INTO r FROM "GallringRuns" WHERE "id" = p_run AND "status" = 'RUNNING' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GALLRING_RUN_NOT_RUNNING' USING ERRCODE = 'GL404';
  END IF;
  -- Both NULL when nothing of the kind may go: least() of a NULL is the other.
  IF r."cutoffs" ->> p_type::text IS NULL
     OR app.retention_months_in_force(r."schoolId", p_type, clock_timestamp()) IS NULL THEN
    RETURN 0;
  END IF;
  cutoff := app.gallring_run_cutoff(r."schoolId", r."startedAt", r."cutoffs", p_type);
  today := app.gallring_today(r."schoolId", r."startedAt");

  PERFORM set_config('app.gallring', r."schoolId"::text, true);
  CASE p_type
    WHEN 'ATTENDANCE' THEN
      n := app.gallring_take('AttendanceRecords', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'AttendanceRecords' LIMIT budget));
      -- frånvarobevakning
      IF n < budget THEN
        step := app.gallring_take('AbsenceWatchFindings', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'AbsenceWatchFindings' LIMIT budget - n));
        n := n + step;
      END IF;
      -- rapporteringsgrad
      IF n < budget THEN
        step := app.gallring_take('TeacherReportingDays', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'TeacherReportingDays' LIMIT budget - n));
        n := n + step;
      END IF;
      IF n < budget THEN
        step := app.gallring_take('ReportingReminders', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'ReportingReminders' LIMIT budget - n));
        n := n + step;
      END IF;
      -- elevens lektion
      IF n < budget THEN
        step := app.gallring_take('LessonPupilMoves', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'LessonPupilMoves' LIMIT budget - n));
        n := n + step;
      END IF;
    WHEN 'ABSENCE_REPORTS' THEN
      n := app.gallring_take('AbsenceReports', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'AbsenceReports' LIMIT budget));
    WHEN 'LEAVE_REQUESTS' THEN
      n := app.gallring_take('LeaveRequests', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'LeaveRequests' LIMIT budget));
    WHEN 'NOTIFICATIONS' THEN
      n := app.gallring_take('Notifications', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'Notifications' LIMIT budget));
      -- kvittens: a request goes with the rows under it, by their key
      IF n < budget THEN
        step := app.gallring_take('AckRequests', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'AckRequests' LIMIT budget - n));
        n := n + step;
      END IF;
    -- checklistor: the proofs and the answers of a pupil who has left, then the lists that are left empty
    WHEN 'CHECKLISTS' THEN
      n := app.gallring_take('InstructionProofs', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'InstructionProofs' LIMIT budget));
      IF n < budget THEN
        step := app.gallring_take('ConsentEntries', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'ConsentEntries' LIMIT budget - n));
        n := n + step;
      END IF;
      IF n < budget THEN
        step := app.gallring_take('ConsentLists', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'ConsentLists' LIMIT budget - n));
        n := n + step;
      END IF;
    WHEN 'CHANGE_LOGS' THEN
      step := app.gallring_take('ScheduleChangeLogs', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'ScheduleChangeLogs' LIMIT budget));
      n := step;
      IF n < budget THEN
        step := app.gallring_take('TeacherEmploymentLogs', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'TeacherEmploymentLogs' LIMIT budget - n));
        n := n + step;
      END IF;
      IF n < budget THEN
        step := app.gallring_take('GuardianStudentHistory', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'GuardianStudentHistory' LIMIT budget - n));
        n := n + step;
      END IF;
      -- skyddad identitet
      IF n < budget THEN
        step := app.gallring_take('PersonProtectionEvents', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'PersonProtectionEvents' LIMIT budget - n));
        n := n + step;
      END IF;
    WHEN 'ABSENCE_REASONS' THEN
      n := app.gallring_take('TeacherAbsences', 'CLEAR_REASON', ARRAY(
        SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
         WHERE d."tbl" = 'TeacherAbsences' LIMIT budget));
    -- läslogg
    WHEN 'ACCESS_LOG' THEN
      n := app.gallring_take('PersonalDataAccess', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'PersonalDataAccess' LIMIT budget));
    -- vikarieförfrågningar
    WHEN 'COVER_REQUESTS' THEN
      step := app.gallring_take('CoverRequests', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'CoverRequests' LIMIT budget));
      n := step;
      IF n < budget THEN
        step := app.gallring_take('CoverConfirmations', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'CoverConfirmations' LIMIT budget - n));
        n := n + step;
      END IF;
    -- extern bokning: a series goes with its days, by the key
    WHEN 'EXTERNAL_BOOKINGS' THEN
      n := app.gallring_take('ExternalBookings', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'ExternalBookings' LIMIT budget));
    -- krisläge
    WHEN 'CRISIS_DRILLS', 'CRISIS_ALARMS' THEN
      n := app.gallring_take('CrisisAlarms', 'DELETE', ARRAY(
          SELECT d."id" FROM app.gallring_due(r."schoolId", p_type, cutoff, today) d
           WHERE d."tbl" = 'CrisisAlarms' LIMIT budget));
  END CASE;
  PERFORM set_config('app.gallring', '', true);
  -- The rows this call could not take, which app.gallring_take counted: the run says so, and the kind is not complete.
  refused := COALESCE(NULLIF(current_setting('app.gallring_refused', true), '')::integer, 0);
  PERFORM set_config('app.gallring_refused', '', true);
  -- For the job, which reads it in this transaction and says it in its log: a refused row is not only the school's to see on its page.
  PERFORM set_config('app.gallring_last_refused', refused::text, true);

  UPDATE "GallringRuns" SET
    "counts"   = "counts" || jsonb_build_object(p_type::text, COALESCE(("counts" ->> p_type::text)::bigint, 0) + n),
    "complete" = "complete" || jsonb_build_object(p_type::text, n < budget AND refused = 0),
    "cutoffs"  = "cutoffs" || jsonb_build_object(p_type::text, cutoff::text),
    -- The most rows of the kind a call of the night found refused: the same rows are met by every call, so a sum would count them once for each.
    "waiting"  = CASE WHEN refused > 0
                      THEN "waiting" || jsonb_build_object(p_type::text || '_REFUSED',
                             greatest(COALESCE(("waiting" ->> (p_type::text || '_REFUSED'))::bigint, 0), refused))
                      ELSE "waiting" END
   WHERE "id" = p_run;
  RETURN n;
END
$function$;

-- ---------------------------------------------------------------------------
-- A login that stuck: its memory, and the claim that tells the job
-- ---------------------------------------------------------------------------

DROP FUNCTION app.gallring_claim_person(uuid, uuid);

CREATE FUNCTION app.gallring_claim_person(p_run uuid, p_user uuid)
 RETURNS TABLE(auth_id uuid, invited boolean, attempt boolean, parked boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r "GallringRuns";
  cutoff date;
  today date;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'GALLRING_IS_THE_JOBS' USING ERRCODE = 'GL403';
  END IF;
  SELECT * INTO r FROM "GallringRuns" WHERE "id" = p_run AND "status" = 'RUNNING' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GALLRING_RUN_NOT_RUNNING' USING ERRCODE = 'GL404';
  END IF;
  -- The lock comes first: a reactivation in flight is waited for, one that
  -- comes later waits for this transaction, and every statement below reads
  -- after the wait (read committed: a new snapshot per statement).
  PERFORM 1 FROM "Users" u WHERE u."id" = p_user AND u."schoolId" = r."schoolId" FOR NO KEY UPDATE;
  IF NOT FOUND
     OR r."cutoffs" ->> 'DEPARTED_PEOPLE' IS NULL
     OR app.retention_months_in_force(r."schoolId", 'DEPARTED_PEOPLE', clock_timestamp()) IS NULL THEN
    RETURN;
  END IF;
  -- In variables, as in the run's other functions, so app.gallring_due is
  -- inlined and looks the one person up by id.
  cutoff := app.gallring_run_cutoff(r."schoolId", r."startedAt", r."cutoffs", 'DEPARTED_PEOPLE');
  today := app.gallring_today(r."schoolId", r."startedAt");
  RETURN QUERY
  SELECT u."authId",
         u."invitedAt" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM "Users" o WHERE o."authId" = u."authId" AND o."id" <> u."id")
         AND NOT EXISTS (SELECT 1 FROM "HuvudmanMembers" hm WHERE hm."authId" = u."authId"),
         -- Seven nights park a login, a parked one is tried again every fourteenth night after its last try, and none is tried twice in one night (a night the claim takes again, two hours on, for another reason). A memory from before the person's latest deactivation needs no word: it is more than fourteen nights old.
         (f."userId" IS NULL OR (f."lastFailedOn" < today AND (f."parkedOn" IS NULL OR today - f."lastFailedOn" >= 14))),
         f."userId" IS NOT NULL AND f."parkedOn" IS NOT NULL
    FROM app.gallring_due(r."schoolId", 'DEPARTED_PEOPLE', cutoff, today) d
    JOIN "Users" u ON u."id" = d."id"
    LEFT JOIN "GallringLoginFailures" f ON f."userId" = u."id" AND f."schoolId" = u."schoolId"
   WHERE d."id" = p_user;
END
$function$;

CREATE FUNCTION app.gallring_login_failed(p_run uuid, p_user uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r "GallringRuns";
  today date;
  tz text;
  deactivated date;
  f "GallringLoginFailures";
  kept boolean;
  n integer;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'GALLRING_IS_THE_JOBS' USING ERRCODE = 'GL403';
  END IF;
  SELECT * INTO r FROM "GallringRuns" WHERE "id" = p_run AND "status" = 'RUNNING';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GALLRING_RUN_NOT_RUNNING' USING ERRCODE = 'GL404';
  END IF;
  today := app.gallring_today(r."schoolId", r."startedAt");
  -- A departed person's, in the run's school, only; the row is locked so that two tries of one night count once.
  SELECT sc."timezone", (u."deactivatedAt" AT TIME ZONE sc."timezone")::date INTO tz, deactivated
    FROM "Users" u JOIN "Schools" sc ON sc."id" = u."schoolId"
   WHERE u."id" = p_user AND u."schoolId" = r."schoolId" AND u."isActive" = false
     FOR NO KEY UPDATE OF u;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  SELECT * INTO f FROM "GallringLoginFailures" WHERE "userId" = p_user AND "schoolId" = r."schoolId";
  -- A memory from before the person's latest deactivation is another departure's, and starts again.
  kept := FOUND AND (deactivated IS NULL OR f."lastFailedOn" >= deactivated);
  -- One night is one failure, however many times the night was tried (a school's night that is taken again).
  n := CASE
         WHEN NOT kept THEN 1
         WHEN f."lastFailedOn" = today THEN f."failures"
         ELSE least(f."failures" + 1, 1000)
       END;
  INSERT INTO "GallringLoginFailures" ("userId", "schoolId", "failures", "lastFailedOn", "parkedOn")
  VALUES (p_user, r."schoolId", n, today,
          -- Seven nights park it (the day it was parked is kept).
          CASE WHEN n >= 7 THEN CASE WHEN kept THEN COALESCE(f."parkedOn", today) ELSE today END END)
  ON CONFLICT ("userId") DO UPDATE SET
         "failures" = EXCLUDED."failures",
         "lastFailedOn" = EXCLUDED."lastFailedOn",
         "parkedOn" = EXCLUDED."parkedOn";
  RETURN n;
END
$function$;

COMMENT ON FUNCTION app.gallring_take(text, text, uuid[]) IS
  'One statement of a gallring purge (DELETE, or CLEAR_REASON for an absence''s reason) for a batch of ids: the whole batch in one statement, and when a row is refused (SQLSTATE class 22, 23 or 27, P0001, or a code of the product''s own) the batch is halved and each half tried alone until the rows that are refused stand alone: counted in app.gallring_refused and not taken. Every other error passes up. Not a door: no role but the owner may run it.';
COMMENT ON FUNCTION app.gallring_purge(uuid, "RetentionDataType", integer) IS
  'Purges at most p_limit rows of one kind for a run and counts them on it; never more than the period in force now allows. A row that is refused is left, counted in waiting (<kind>_REFUSED) and in app.gallring_last_refused for the caller''s transaction, and the kind is not complete. Jobbets dörr: refused (GL403) to a session with any login (claims), a person or not.';
COMMENT ON FUNCTION app.gallring_claim_person(uuid, uuid) IS
  'For the nightly job, right before a departed person''s login is deleted: locks their Users row and answers their authId, whether they have a login of their own to delete (invited, and held by no other row: a login another school''s row holds stays, 20261204090000, and so does one a huvudman''s membership holds, 20261212090000), whether the job should try tonight (attempt: not for a login that failed tonight already, nor for one parked after seven nights of failures and tried within the last fourteen days; parked says which of the two it is), only while they are still due under the period in force now; no row otherwise. Jobbets dörr: refused (GL403) to a session with any login (claims), a person or not.';
COMMENT ON FUNCTION app.gallring_login_failed(uuid, uuid) IS
  'Counts one night on which the provider would not delete a departed person''s login (at most one for each school day) and returns the count. Jobbets dörr: refused (GL403) to a session with any login (claims), a person or not.';

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.gallring_take(text, text, uuid[]) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.gallring_claim_person(uuid, uuid) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.gallring_login_failed(uuid, uuid) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.gallring_take(text, text, uuid[]) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.gallring_claim_person(uuid, uuid) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.gallring_login_failed(uuid, uuid) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION app.gallring_take(text, text, uuid[]) FROM app_authenticated';
    GRANT EXECUTE ON FUNCTION app.gallring_claim_person(uuid, uuid) TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.gallring_login_failed(uuid, uuid) TO "app_authenticated";
  END IF;
END
$$;
