-- En frånvaroanmälan och en ledighetsansökan står kvar när den som gjorde den tas bort (E0).
--
-- ## Regeln
--
-- Raden är elevens. Den försvinner med eleven (nyckeln på "studentId" är oförändrad) och med skolan, inte med den som
-- skrev den. Tas den personen bort töms "reportedById" respektive "requestedById" och raden står kvar, som
-- "decidedById" redan gör. Tomt betyder bara en sak: personen är borttagen.
--
--   * Ingen skriver en rad med tomt fält (23502), och ingen tömmer en anmälans fält för hand (23502).
--   * Den som ansökte byts inte ut, och en ansöknings fält töms inte för hand (LV409). Enda undantaget är tömningen
--     inifrån borttagningen.
--   * Ett villkor som jämför den tomma kolumnen med en inloggad person svarar nej, aldrig ja.
--
-- ## Bredvid API:t som kör
--
-- API:t som kör när filen körs ska läsa båda kolumnerna som valfria (reportedById String?, requestedById String?):
-- för ett API som kräver dem faller hela listan så snart en rad har ett tomt fält. Filen ändrar två nycklar: att ta
-- bort en nyckel kräver ACCESS EXCLUSIVE på både barnet och "Users" (mätt i 20270115090000), så de tre tabellerna tas
-- tillsammans, NOWAIT, i en slinga: ett nekat lås
-- lämnar tillbaka allt och försöker igen efter 50 ms. Ingenting läses igenom under låsen (nycklarna är NOT VALID;
-- 20270430090100 validerar). Efter 30 s stoppar filen utan att ha ändrat något och kan köras om
-- (prisma migrate resolve --rolled-back 20270430090000_anmalan_star_kvar_nar_anmalaren_tas_bort, sedan deploy).

-- ---------------------------------------------------------------------------
-- 1. Alla lås på en gång, eller inget.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "AbsenceReports" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "LeaveRequests" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "Users" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'The three tables were not free at once in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270430090000_anmalan_star_kvar_nar_anmalaren_tas_bort, then deploy)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Kolumnerna får vara tomma; nycklarna tömmer dem. Bara den kolumnen: "schoolId" rörs aldrig.
-- ---------------------------------------------------------------------------

ALTER TABLE "AbsenceReports" ALTER COLUMN "reportedById" DROP NOT NULL;
ALTER TABLE "AbsenceReports" DROP CONSTRAINT "AbsenceReports_reportedById_schoolId_fkey";
ALTER TABLE "AbsenceReports" ADD CONSTRAINT "AbsenceReports_reportedById_schoolId_fkey"
    FOREIGN KEY ("reportedById", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("reportedById") ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "LeaveRequests" ALTER COLUMN "requestedById" DROP NOT NULL;
ALTER TABLE "LeaveRequests" DROP CONSTRAINT "LeaveRequests_requestedById_schoolId_fkey";
ALTER TABLE "LeaveRequests" ADD CONSTRAINT "LeaveRequests_requestedById_schoolId_fkey"
    FOREIGN KEY ("requestedById", "schoolId") REFERENCES "Users"("id", "schoolId")
    ON DELETE SET NULL ("requestedById") ON UPDATE NO ACTION NOT VALID;

-- ---------------------------------------------------------------------------
-- 3. Tomt uppstår bara genom en borttagning.
--
-- AFTER INSERT, inte BEFORE: radsäkerheten (WITH CHECK) svarar då först.
-- BEFORE UPDATE: nyckelns tömning körs inifrån borttagningens utlösare (pg_trigger_depth() > 1); en AFTER-utlösare
-- köas till den yttre satsen och kan inte skilja dem åt.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.filing_names_its_filer() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'FILING_NAMES_ITS_FILER: en anmälan och en ansökan skrivs med den som gör den; tomt blir fältet bara när personen tas bort'
    USING ERRCODE = '23502';
END
$$;
REVOKE ALL ON FUNCTION app.filing_names_its_filer() FROM PUBLIC;

CREATE TRIGGER "AbsenceReports_reporter_is_named_on_insert"
    AFTER INSERT ON "AbsenceReports"
    FOR EACH ROW WHEN (NEW."reportedById" IS NULL)
    EXECUTE FUNCTION app.filing_names_its_filer();

CREATE TRIGGER "AbsenceReports_reporter_is_named_on_update"
    BEFORE UPDATE OF "reportedById" ON "AbsenceReports"
    FOR EACH ROW WHEN (NEW."reportedById" IS NULL AND OLD."reportedById" IS NOT NULL)
    EXECUTE FUNCTION app.filing_names_its_filer();

-- En ansöknings "requestedById" kan inte ändras alls av en anropare (avsnitt 4), så bara insättningen behöver en egen spärr.
CREATE TRIGGER "LeaveRequests_requester_is_named_on_insert"
    AFTER INSERT ON "LeaveRequests"
    FOR EACH ROW WHEN (NEW."requestedById" IS NULL)
    EXECUTE FUNCTION app.filing_names_its_filer();

-- ---------------------------------------------------------------------------
-- 4. Funktionerna som läser "requestedById".
-- ---------------------------------------------------------------------------

-- Den som ansökte byts inte ut. Nyckelns tömning vid en borttagning är det enda som går igenom.
CREATE OR REPLACE FUNCTION app.leave_requests_request_is_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF NEW."schoolId" IS DISTINCT FROM OLD."schoolId"
     OR NEW."studentId" IS DISTINCT FROM OLD."studentId"
     OR (NEW."requestedById" IS DISTINCT FROM OLD."requestedById"
         AND NOT (NEW."requestedById" IS NULL AND pg_trigger_depth() > 1))
     OR NEW."startDate" IS DISTINCT FROM OLD."startDate"
     OR NEW."endDate" IS DISTINCT FROM OLD."endDate"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'LEAVE_REQUEST_IS_FIXED: en ansökans elev, datum och anledning ändras inte'
      USING ERRCODE = 'LV409';
  END IF;
  RETURN NEW;
END
$$;

-- Beslutet går till den myndiga eleven när en vårdnadshavare ansökte (K6b), också när vårdnadshavaren sedan tagits
-- bort. För en omyndig elevs ansökan utan anmälare svarar funktionen NULL: ingen får beskedet.
CREATE OR REPLACE FUNCTION app.leave_decision_recipient(p_request uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT CASE WHEN app.pupil_has_come_of_age(r."studentId", r."schoolId")
                   AND (r."requestedById" IS NULL OR q."role" = 'GUARDIAN')
              THEN r."studentId" ELSE r."requestedById" END
    FROM "LeaveRequests" r
    LEFT JOIN "Users" q ON q."id" = r."requestedById" AND q."schoolId" = r."schoolId"
   WHERE r."id" = p_request AND r."schoolId" = app.current_school_id()
     AND app.current_user_role() IN ('SCHOOL_ADMIN', 'TEACHER')
$$;

-- Två stora funktioner ändras på en rad var, i den text databasen har (andra migreringar har ändrat dem sedan CREATE).
CREATE FUNCTION pg_temp.e0_patch(p_fn regprocedure, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  def text := pg_get_functiondef(p_fn);
  seen int := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
BEGIN
  IF seen <> 1 THEN
    RAISE EXCEPTION '% is not as 20270430090000 expects: % occurrences of "%", expected 1', p_fn, seen, left(p_old, 70);
  END IF;
  EXECUTE replace(def, p_old, p_new);
END
$$;

-- NULL IS DISTINCT FROM NULL är falskt: utan det första ledet kunde en skrivning utan inloggad person dra tillbaka en
-- ansökan utan anmälare. Den myndiga elevens egen väg (det följande AND NOT) är oförändrad.
SELECT pg_temp.e0_patch('app.leave_requests_gate()'::regprocedure,
$o$IF OLD."requestedById" IS DISTINCT FROM app.current_user_id()$o$,
$n$IF (OLD."requestedById" IS NULL OR OLD."requestedById" IS DISTINCT FROM app.current_user_id())$n$);

-- En vårdnadshavares nej stoppar ansökan också när anmälaren är borttagen; det finns då ingen att meddela, och en rad
-- i "Notifications" utan mottagare skulle fälla hela svaret.
SELECT pg_temp.e0_patch('app.leave_consent_answer(uuid, boolean)'::regprocedure,
$o$FROM "Users" s WHERE s."id" = q."studentId" AND s."schoolId" = q."schoolId"$o$,
$n$FROM "Users" s WHERE s."id" = q."studentId" AND s."schoolId" = q."schoolId"
           AND q."requestedById" IS NOT NULL$n$);
