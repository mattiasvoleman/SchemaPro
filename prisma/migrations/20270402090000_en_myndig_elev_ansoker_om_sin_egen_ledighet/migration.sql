-- En myndig elev ansöker själv om sin egen ledighet (K6b, omgång 16).
--
-- ## Vad som fanns
--
-- Armen leave_requests_student_insert (20261015130000) lät varje inloggad elev ansöka om ledighet för sig själv, i en skola för F–9
-- där nästan alla elever är barn: ingenting frågade om eleven är myndig. Rastra lagrar inget födelsedatum och ska inte göra det.
-- Och en myndig elevs ansökan gick, när skolan kräver alla vårdnadshavares samtycke (K4), till vårdnadshavare som inte längre har
-- vårdnaden.
--
-- ## Vad det blir
--
--   * Users."adultPupil": ett märke, bara på en elev (CHECK), utan datum. En elev som inte längre är elev tappar det
--     (Users_a_profile_follows_the_role, som redan nollar lärarmärket för den som slutar vara administratör).
--   * Märket sätts och tas bort av en administratör och ingen annan (triggern Users_the_adult_mark_is_an_administrators, AR403):
--     inte av eleven själv, en lärare, synken eller en integrationsnyckel. Att en läsare eller en profil utan PERSONAL inte får det
--     följer av samma fråga som för personregistret i övrigt. Ägaren (seed, migrering) skriver utan person och släpps in.
--   * Vem som satte eller tog bort det, och när, står i loggen UserRoleChanges, som skrivs av databasen för den som skriver Users
--     (två nya kolumner, fromAdultPupil och toAdultPupil), med samma läsare, registerutdrag och borttagning som resten av loggen.
--   * Armen leave_requests_student_insert kräver märket: en omärkt elev kan inte längre ansöka. En väntande ansökan från en omärkt
--     elev rörs inte, och den eleven drar fortfarande tillbaka sin.
--   * En ansökan om en myndig elev frågar ingen vårdnadshavare om samtycke när den inte kommer från en vårdnadshavare (eleven själv,
--     eller en administratör som skriver in den för eleven). Vårdnadshavarens egen ansökan är oförändrad, liksom varje ansökan som
--     redan står i tabellen: kravet stämplas när ansökan skrivs (LeaveRequests_policy), och ändras inte efteråt.
--
-- ## Vad som inte ändras
--
-- Vårdnadshavaren läser fortfarande en myndig elevs ledighet som förut (en uppföljning att besluta), och frånvaroanmälan av en elev
-- frågar inte efter märket.
--
-- ## Låsen
--
-- ADD COLUMN och CHECK tar ACCESS EXCLUSIVE på Users och UserRoleChanges, ALTER POLICY på LeaveRequests, och triggerbytet på Users:
-- alla tre tas tillsammans, NOWAIT, i en slinga på 30 s med lock_timeout 5 s (policy-migration-lock-order), så att filen aldrig väntar
-- med ett lås i handen och stannar efter 30 s utan att ha ändrat något. Kolumnen har en konstant default och skriver inga rader, och
-- CHECK:en läser Users en gång (ingen rad har märket).
--
-- ## Funktionerna läses ur katalogen
--
-- Users_a_profile_follows_the_role, Users_role_changes_are_logged och LeaveRequests_policy ändras på namngivna ställen i den text som
-- står i databasen (som 20270212090000 gör), så att en parallell ändring av samma funktion inte skrivs över: saknas en rad där den
-- väntas stannar filen utan att ha ändrat något.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE API:t och webben mergas. Det gamla API:t skriver som förut: en omärkt elevs ansökan nekas av armen (42501, ett
-- 500 i den gamla koden) tills det nya API:t svarar 403 med en kod. Webben läser kolumnen i profilen, så den får inte driftsättas före
-- migreringen.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Users" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "UserRoleChanges" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "LeaveRequests" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Users, UserRoleChanges and LeaveRequests were not free at once in 30 s: nothing is changed. Run "prisma migrate resolve --rolled-back 20270402090000_en_myndig_elev_ansoker_om_sin_egen_ledighet" before the next "prisma migrate deploy", which refuses (P3009) until then';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

ALTER TABLE "Users" ADD COLUMN "adultPupil" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Users"
    ADD CONSTRAINT "Users_an_adult_pupil_is_a_pupil" CHECK (NOT "adultPupil" OR "role" = 'STUDENT');

COMMENT ON COLUMN "Users"."adultPupil" IS
  'A pupil the school has marked as of age (20270402090000): files their own leave requests, and their requests ask no guardian''s consent. Set and taken away by an administrator alone (Users_the_adult_mark_is_an_administrators); no date of birth is stored. Every change is in UserRoleChanges.';

ALTER TABLE "UserRoleChanges"
    ADD COLUMN "fromAdultPupil" BOOLEAN,
    ADD COLUMN "toAdultPupil"   BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN "UserRoleChanges"."fromAdultPupil" IS
  'Users.adultPupil before the change; NULL where there was none to name (the person''s creation, and every row written before 20270402090000).';
COMMENT ON COLUMN "UserRoleChanges"."toAdultPupil" IS
  'Users.adultPupil after the change; false on every row written before 20270402090000, when nobody was marked.';

-- p_edits is [old, new, count, old, new, count, ...]: each old text must occur exactly count times in the function as it stands, or
-- nothing is changed.
CREATE FUNCTION pg_temp.k6b_patch(p_fn regprocedure, p_edits text[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  def text := pg_get_functiondef(p_fn);
  i int;
  seen int;
  want int;
BEGIN
  FOR i IN 1..cardinality(p_edits) BY 3 LOOP
    want := p_edits[i + 2]::int;
    seen := (length(def) - length(replace(def, p_edits[i], ''))) / length(p_edits[i]);
    IF seen <> want THEN
      RAISE EXCEPTION '% is not as 20270402090000 expects: % occurrences of "%", expected %',
        p_fn, seen, left(p_edits[i], 70), want;
    END IF;
    def := replace(def, p_edits[i], p_edits[i + 1]);
  END LOOP;
  EXECUTE def;
END
$$;

-- The mark goes with anybody who is not a pupil. Zeroed and not refused, as the teaching mark is, and the log says so.
SELECT pg_temp.k6b_patch('app.users_profile_follows_the_role()'::regprocedure, ARRAY[
$o$    NEW."teaches" := false;
  END IF;
$o$,
$n$    NEW."teaches" := false;
  END IF;
  -- Of age (20270402090000): the mark is a pupil's, and goes with anybody who is not one.
  IF NEW."role" <> 'STUDENT' THEN
    NEW."adultPupil" := false;
  END IF;
$n$, '1'
]);

-- The log: a mark set or taken away is a row, also for a pupil created with it.
SELECT pg_temp.k6b_patch('app.users_role_changes_are_logged()'::regprocedure, ARRAY[
$o$IF NEW."role" <> 'SCHOOL_ADMIN' THEN$o$,
$n$IF NEW."role" <> 'SCHOOL_ADMIN' AND NOT NEW."adultPupil" THEN$n$, '1',
$o$"fromTeaches", "toTeaches", "actorId")$o$,
$n$"fromTeaches", "toTeaches", "fromAdultPupil", "toAdultPupil", "actorId")$n$, '2',
$o$NULL, NEW."teaches", app.current_user_id());$o$,
$n$NULL, NEW."teaches", NULL, NEW."adultPupil", app.current_user_id());$n$, '1',
$o$OLD."teaches", NEW."teaches", app.current_user_id());$o$,
$n$OLD."teaches", NEW."teaches", OLD."adultPupil", NEW."adultPupil", app.current_user_id());$n$, '1',
$o$(NEW."role", NEW."adminProfile", NEW."hrRead", NEW."teaches") IS NOT DISTINCT FROM (OLD."role", OLD."adminProfile", OLD."hrRead", OLD."teaches")$o$,
$n$(NEW."role", NEW."adminProfile", NEW."hrRead", NEW."teaches", NEW."adultPupil") IS NOT DISTINCT FROM (OLD."role", OLD."adminProfile", OLD."hrRead", OLD."teaches", OLD."adultPupil")$n$, '1'
]);

CREATE OR REPLACE TRIGGER "Users_role_changes_are_logged"
    AFTER INSERT OR UPDATE OF "role", "adminProfile", "hrRead", "teaches", "adultPupil" ON "Users"
    FOR EACH ROW EXECUTE FUNCTION app.users_role_changes_are_logged();

-- Only an administrator marks a pupil as of age. UPDATE OF fires when a statement names the column, so a role change that zeroes it
-- (above) is not asked again.
CREATE FUNCTION app.users_the_adult_mark_is_an_administrators() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW."adultPupil" THEN
      RETURN NEW;
    END IF;
  ELSIF NEW."adultPupil" IS NOT DISTINCT FROM OLD."adultPupil" THEN
    RETURN NEW;
  END IF;
  -- The owner (seed, a migration, a correction by hand) writes with no person and no principal.
  IF app.current_user_id() IS NULL AND app.current_service_school_id() IS NULL AND app.current_sync_school_id() IS NULL THEN
    RETURN NEW;
  END IF;
  IF app.current_user_id() IS NULL
     OR app.current_user_role() IS DISTINCT FROM 'SCHOOL_ADMIN'
     OR NOT app.current_user_may('PERSONAL', true) THEN
    RAISE EXCEPTION 'ADULT_PUPIL_IS_AN_ADMINISTRATORS: bara en administratör märker en elev som myndig'
      USING ERRCODE = 'AR403',
            DETAIL  = 'area=PERSONAL';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "Users_the_adult_mark_is_an_administrators"
    BEFORE INSERT OR UPDATE OF "adultPupil" ON "Users"
    FOR EACH ROW EXECUTE FUNCTION app.users_the_adult_mark_is_an_administrators();

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.users_the_adult_mark_is_an_administrators() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.users_the_adult_mark_is_an_administrators() FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- A request about a pupil of age that no guardian filed asks no guardian.
SELECT pg_temp.k6b_patch('app.leave_requests_policy()'::regprocedure, ARRAY[
$o$  NEW."consentRequired" := pol."requireAllGuardians";$o$,
$n$  -- Of age (20270402090000): nobody holds custody of such a pupil, so their own request (and one an administrator files for
  -- them) asks no guardian. A guardian's own request is unchanged.
  NEW."consentRequired" := pol."requireAllGuardians" AND NOT EXISTS (
    SELECT 1 FROM "Users" u
     WHERE u."id" = NEW."studentId" AND u."schoolId" = NEW."schoolId" AND u."adultPupil"
       AND NOT EXISTS (SELECT 1 FROM "GuardianStudents" gs
                        WHERE gs."studentId" = u."id" AND gs."schoolId" = u."schoolId" AND gs."guardianId" = NEW."requestedById"));$n$, '1'
]);

-- The pupil's arm asks for the mark (20261015130000, and the decided columns of 20261023091000).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    ALTER POLICY "leave_requests_student_insert" ON "LeaveRequests"
        WITH CHECK (
            (select app.current_user_role()) = 'STUDENT'
            AND "schoolId" = (select app.current_school_id())
            AND "studentId" = (select app.current_user_id())
            AND "requestedById" = (select app.current_user_id())
            AND "status" = 'PENDING'
            AND "decidedById" IS NULL
            AND "decidedAt" IS NULL
            AND "decisionNote" IS NULL
            AND "decidedAs" IS NULL
            AND "referredAt" IS NULL
            AND "referredById" IS NULL
            -- The pupil reads their own row (users_self_select).
            AND EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = (select app.current_user_id()) AND u."adultPupil")
        );
  END IF;
END
$$;
