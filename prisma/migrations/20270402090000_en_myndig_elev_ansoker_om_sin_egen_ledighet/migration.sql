-- En myndig elev ansöker själv om sin ledighet, och vårdnadshavarna läser den inte längre (K6b, omgång 16).
--
-- ## Vad som fanns
--
-- Armen leave_requests_student_insert (20261015130000) lät varje inloggad elev ansöka om ledighet för sig själv, i en skola för F–9
-- där nästan alla elever är barn: ingenting frågade om eleven är myndig. En myndig elevs ansökan gick, när skolan kräver alla
-- vårdnadshavares samtycke (K4), till vårdnadshavare som inte längre har vårdnaden, och vårdnadshavarna läste och skrev elevens
-- ledighet som en omyndigs.
--
-- ## Vad det blir
--
--   * Users."adultFrom": dagen eleven blir myndig, bara på en elev (CHECK). Eleven är myndig när dagen är i dag eller förbi,
--     räknat i Europe/Stockholm, och den regeln står på ett ställe (app.pupil_is_of_age). Födelsedatumet lagras inte. Observera att
--     ett datum som registersynken satt är födelsedatumet flyttat 18 år: det är lika avslöjande och ska skyddas som ett.
--   * Datumet skrivs och tas bort av en administratör som skriver registret (Personal) eller av SS12000-synken, och av ingen annan
--     (triggern Users_the_adult_date_is_the_registers, AR403): inte av eleven själv, en lärare eller en integrationsnyckel. En elev som
--     slutar vara elev tappar det, och gallringens pseudonymisering tar bort det ur personen och ur loggen.
--   * Vem som satte, ändrade eller tog bort det, och när, står i UserRoleChanges (fromAdultFrom, toAdultFrom), som databasen skriver.
--   * Bara en myndig elev ansöker själv, och en ansökan om en myndig elev frågar ingen vårdnadshavare.
--   * En vårdnadshavare till en myndig elev läser ingen av elevens ledighetsansökningar, inte heller äldre och inte heller egna,
--     skriver ingen (ansöka, samtycka, dra tillbaka), läser inte frånvaron en beviljad ledighet skrev, och ser inte längre notiser om
--     elevens ledighet. Mejl och push om den går inte till vårdnadshavare (app.outbound_hidden_leave_notices).
--   * En väntande ansökan som en vårdnadshavare lämnat innan eleven blev myndig avgörs som vanligt. Samtycket som saknas håller den
--     inte längre (ingen har vårdnaden), och beslutet går till eleven (app.leave_decision_recipient).
--
-- ## Vad som inte ändras
--
-- Vårdnadshavaren läser fortfarande en myndig elevs schema, närvaro och frånvaroanmälningar (utom dem en beviljad ledighet skrev), och
-- Kvittens frågar som förut (app.ack_receipt_open är oförändrad). Det är uppföljningar att besluta.
--
-- ## Låsen
--
-- ADD COLUMN, CHECK, triggerbytet och policybytena tar ACCESS EXCLUSIVE på Users, UserRoleChanges, LeaveRequests, AbsenceReports och
-- Notifications: alla tas tillsammans, NOWAIT, i en slinga på 30 s med lock_timeout 5 s (policy-migration-lock-order), så att filen
-- aldrig väntar med ett lås i handen och stannar efter 30 s utan att ha ändrat något. Kolumnerna har ingen eller konstant default och
-- skriver inga rader, och CHECK:en läser Users en gång (ingen rad har ett datum).
--
-- ## Funktioner och policyer läses ur katalogen
--
-- Befintliga funktioner ändras på namngivna ställen i den text som står i databasen (som 20270212090000 gör), och policyerna får ett
-- villkor till på det uttryck de har, så att en parallell ändring inte skrivs över: saknas en rad där den väntas stannar filen utan
-- att ha ändrat något.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE API:t och webben mergas: webben läser kolumnen i profilen. Det gamla API:t skriver som förut: en omyndig
-- elevs egen ansökan nekas av armen (42501, ett 500 i den gamla koden) tills det nya API:t svarar 403 med en kod. Ingen elev har ett
-- datum förrän en administratör eller synken satt det.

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
      LOCK TABLE "AbsenceReports" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "Notifications" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Users, UserRoleChanges, LeaveRequests, AbsenceReports and Notifications were not free at once in 30 s: nothing is changed. Run "prisma migrate resolve --rolled-back 20270402090000_en_myndig_elev_ansoker_om_sin_egen_ledighet" before the next "prisma migrate deploy", which refuses (P3009) until then';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

ALTER TABLE "Users" ADD COLUMN "adultFrom" DATE;

ALTER TABLE "Users"
    ADD CONSTRAINT "Users_only_a_pupil_comes_of_age" CHECK ("adultFrom" IS NULL OR "role" = 'STUDENT');

COMMENT ON COLUMN "Users"."adultFrom" IS
  'The day a pupil is of age (20270402090000), on a pupil only; NULL is not known. Of age from that day in Europe/Stockholm (app.pupil_is_of_age): files their own leave requests, no guardian is asked to consent, and no guardian reads or writes the pupil''s leave. Written by an administrator who writes the register or by the SS12000 sync (birth date + 18 years). The date of birth is not stored, but a date the sync wrote reveals it; gallring removes it. Every change is in UserRoleChanges.';

ALTER TABLE "UserRoleChanges"
    ADD COLUMN "fromAdultFrom" DATE,
    ADD COLUMN "toAdultFrom"   DATE;

COMMENT ON COLUMN "UserRoleChanges"."fromAdultFrom" IS
  'Users.adultFrom before the change; NULL where there was none, and on every row written before 20270402090000.';
COMMENT ON COLUMN "UserRoleChanges"."toAdultFrom" IS
  'Users.adultFrom after the change; NULL where there is none.';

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

-- One more condition on a policy as it stands (p_clause is 'USING' or 'WITH CHECK'). The roles it applies to are kept.
CREATE FUNCTION pg_temp.k6b_narrow(p_table regclass, p_policy name, p_clause text, p_condition text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  standing text;
BEGIN
  SELECT CASE p_clause WHEN 'USING' THEN pg_get_expr(p.polqual, p.polrelid) ELSE pg_get_expr(p.polwithcheck, p.polrelid) END
    INTO standing FROM pg_policy p WHERE p.polrelid = p_table AND p.polname = p_policy;
  IF standing IS NULL THEN
    -- The policies for the API's role exist only where the role does.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
      RAISE EXCEPTION '20270402090000 expects policy % on %', p_policy, p_table;
    END IF;
    RETURN;
  END IF;
  EXECUTE format('ALTER POLICY %I ON %s %s ((%s) AND (%s))', p_policy, p_table, p_clause, standing, p_condition);
END
$$;

-- ---------------------------------------------------------------------------
-- The rule, in one place
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.pupil_is_of_age(p_adult_from date) RETURNS boolean
LANGUAGE sql STABLE SET search_path = "pg_catalog" AS $$
  SELECT p_adult_from IS NOT NULL AND p_adult_from <= (now() AT TIME ZONE 'Europe/Stockholm')::date
$$;

-- A pupil of the current school, for the gateway and the pupil's own arm.
CREATE FUNCTION app.leave_pupil_of_age(p_student uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1 FROM "Users" u
     WHERE u."id" = p_student AND u."schoolId" = app.current_school_id() AND app.pupil_is_of_age(u."adultFrom"))
$$;

-- The signed-in guardian's linked pupils who are of age: asked once per statement by the arms that hide their leave.
CREATE FUNCTION app.current_guardian_adult_child_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(array_agg(u."id" ORDER BY u."id"), '{}'::uuid[])
    FROM "GuardianStudents" gs
    JOIN "Users" u ON u."id" = gs."studentId" AND u."schoolId" = gs."schoolId"
   WHERE app.current_user_role() = 'GUARDIAN'
     AND gs."guardianId" = app.current_user_id()
     AND gs."schoolId" = app.current_school_id()
     AND app.pupil_is_of_age(u."adultFrom")
$$;

-- Custody for leave: Kvittens' rule (a link, both persons active), and the pupil not of age.
CREATE FUNCTION app.leave_custody_open(p_guardian uuid, p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT app.ack_receipt_open(p_guardian, p_student, p_school)
     AND NOT EXISTS (SELECT 1 FROM "Users" u
                      WHERE u."id" = p_student AND u."schoolId" = p_school AND app.pupil_is_of_age(u."adultFrom"))
$$;

-- Who is told what was decided: whoever applied, or the pupil where the pupil is of age and a guardian applied.
CREATE FUNCTION app.leave_decision_recipient(p_request uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT CASE WHEN app.pupil_is_of_age(s."adultFrom") AND q."role" = 'GUARDIAN' THEN r."studentId" ELSE r."requestedById" END
    FROM "LeaveRequests" r
    JOIN "Users" s ON s."id" = r."studentId" AND s."schoolId" = r."schoolId"
    LEFT JOIN "Users" q ON q."id" = r."requestedById" AND q."schoolId" = r."schoolId"
   WHERE r."id" = p_request AND r."schoolId" = app.current_school_id()
     AND app.current_user_role() IN ('SCHOOL_ADMIN', 'TEACHER')
$$;

-- A notice about the leave of a pupil of age, in a guardian's inbox. A decision written before this migration names no request:
-- it is matched on what it says (the guardian applied for those days).
CREATE FUNCTION app.leave_notice_is_hidden(p_school uuid, p_user uuid, p_type text, p_meta jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT p_type IN ('LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER', 'LEAVE_CONSENT_REFUSED', 'LEAVE_DECIDED')
     AND EXISTS (SELECT 1 FROM "Users" g WHERE g."id" = p_user AND g."schoolId" = p_school AND g."role" = 'GUARDIAN')
     AND EXISTS (
       SELECT 1
         FROM "LeaveRequests" r
         JOIN "Users" s ON s."id" = r."studentId" AND s."schoolId" = r."schoolId"
        WHERE r."schoolId" = p_school
          AND app.pupil_is_of_age(s."adultFrom")
          AND (r."id" = CASE WHEN p_meta ->> 'leaveRequestId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                             THEN (p_meta ->> 'leaveRequestId')::uuid END
               OR (p_meta ->> 'leaveRequestId' IS NULL AND r."requestedById" = p_user
                   AND r."startDate"::text = p_meta ->> 'startDate' AND r."endDate"::text = p_meta ->> 'endDate')))
$$;

CREATE FUNCTION app.current_hidden_leave_notice_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(array_agg(n."id"), '{}'::uuid[])
    FROM "Notifications" n
   WHERE app.current_user_role() = 'GUARDIAN'
     AND n."userId" = app.current_user_id()
     AND n."type"::text IN ('LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER', 'LEAVE_CONSENT_REFUSED', 'LEAVE_DECIDED')
     AND app.leave_notice_is_hidden(n."schoolId", n."userId", n."type"::text, n."meta")
$$;

-- The delivery's door (as 20270401090000's): of these notices, the ones that must not go by mail or push.
CREATE FUNCTION app.outbound_hidden_leave_notices(p_school uuid, p_notifications uuid[])
RETURNS TABLE(notification_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'OUTBOUND_NOTICES_IS_THE_JOBS' USING ERRCODE = 'OB403';
  END IF;
  RETURN QUERY
    SELECT n."id" FROM "Notifications" n
     WHERE n."schoolId" = p_school AND n."id" = ANY (p_notifications)
       AND app.leave_notice_is_hidden(n."schoolId", n."userId", n."type"::text, n."meta");
END
$$;

DO $$
DECLARE
  fn text;
  r text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'app.pupil_is_of_age(date)', 'app.leave_pupil_of_age(uuid)', 'app.current_guardian_adult_child_ids()',
    'app.leave_custody_open(uuid, uuid, uuid)', 'app.leave_decision_recipient(uuid)', 'app.leave_notice_is_hidden(uuid, uuid, text, jsonb)',
    'app.current_hidden_leave_notice_ids()', 'app.outbound_hidden_leave_notices(uuid, uuid[])'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.leave_pupil_of_age(uuid) TO app_authenticated;
    GRANT EXECUTE ON FUNCTION app.leave_decision_recipient(uuid) TO app_authenticated;
    GRANT EXECUTE ON FUNCTION app.outbound_hidden_leave_notices(uuid, uuid[]) TO app_authenticated;
  END IF;
  -- The inbox is read straight from PostgREST too, so the notices' arm applies to its role (and to the API's, a member of it).
  -- So does the guardian's filing arm (leave_requests_guardian_insert). Each answers about the caller alone.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.current_hidden_leave_notice_ids() TO authenticated;
    GRANT EXECUTE ON FUNCTION app.current_guardian_adult_child_ids() TO authenticated;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- The register: who writes the date, and what is kept of it
-- ---------------------------------------------------------------------------

-- The date goes with anybody who is not a pupil. Zeroed and not refused, as the teaching mark is, and the log says so.
SELECT pg_temp.k6b_patch('app.users_profile_follows_the_role()'::regprocedure, ARRAY[
$o$    NEW."teaches" := false;
  END IF;
$o$,
$n$    NEW."teaches" := false;
  END IF;
  -- Of age (20270402090000): the date is a pupil's, and goes with anybody who is not one.
  IF NEW."role" <> 'STUDENT' THEN
    NEW."adultFrom" := NULL;
  END IF;
$n$, '1'
]);

-- The log: a date set, changed or taken away is a row, also for a pupil created with it.
SELECT pg_temp.k6b_patch('app.users_role_changes_are_logged()'::regprocedure, ARRAY[
$o$IF NEW."role" <> 'SCHOOL_ADMIN' THEN$o$,
$n$IF NEW."role" <> 'SCHOOL_ADMIN' AND NEW."adultFrom" IS NULL THEN$n$, '1',
$o$"fromTeaches", "toTeaches", "actorId")$o$,
$n$"fromTeaches", "toTeaches", "fromAdultFrom", "toAdultFrom", "actorId")$n$, '2',
$o$NULL, NEW."teaches", app.current_user_id());$o$,
$n$NULL, NEW."teaches", NULL, NEW."adultFrom", app.current_user_id());$n$, '1',
$o$OLD."teaches", NEW."teaches", app.current_user_id());$o$,
$n$OLD."teaches", NEW."teaches", OLD."adultFrom", NEW."adultFrom", app.current_user_id());$n$, '1',
$o$(NEW."role", NEW."adminProfile", NEW."hrRead", NEW."teaches") IS NOT DISTINCT FROM (OLD."role", OLD."adminProfile", OLD."hrRead", OLD."teaches")$o$,
$n$(NEW."role", NEW."adminProfile", NEW."hrRead", NEW."teaches", NEW."adultFrom") IS NOT DISTINCT FROM (OLD."role", OLD."adminProfile", OLD."hrRead", OLD."teaches", OLD."adultFrom")$n$, '1'
]);

CREATE OR REPLACE TRIGGER "Users_role_changes_are_logged"
    AFTER INSERT OR UPDATE OF "role", "adminProfile", "hrRead", "teaches", "adultFrom" ON "Users"
    FOR EACH ROW EXECUTE FUNCTION app.users_role_changes_are_logged();

-- An administrator who writes the register, or the register's own sync. UPDATE OF fires when a statement names the column, so a
-- role change that zeroes it (above) is not asked again.
CREATE FUNCTION app.users_the_adult_date_is_the_registers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."adultFrom" IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW."adultFrom" IS NOT DISTINCT FROM OLD."adultFrom" THEN
    RETURN NEW;
  END IF;
  -- The owner (seed, a migration, gallring, a correction by hand) writes with no person and no principal.
  IF app.current_user_id() IS NULL AND app.current_service_school_id() IS NULL AND app.current_sync_school_id() IS NULL THEN
    RETURN NEW;
  END IF;
  IF app.current_sync_school_id() = NEW."schoolId" THEN
    RETURN NEW;
  END IF;
  IF app.current_user_id() IS NULL
     OR app.current_user_role() IS DISTINCT FROM 'SCHOOL_ADMIN'
     OR NOT app.current_user_may('PERSONAL', true) THEN
    RAISE EXCEPTION 'ADULT_DATE_IS_THE_REGISTERS: bara en administratör eller registrets synk sätter när en elev blir myndig'
      USING ERRCODE = 'AR403',
            DETAIL  = 'area=PERSONAL';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "Users_the_adult_date_is_the_registers"
    BEFORE INSERT OR UPDATE OF "adultFrom" ON "Users"
    FOR EACH ROW EXECUTE FUNCTION app.users_the_adult_date_is_the_registers();

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.users_the_adult_date_is_the_registers() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.users_the_adult_date_is_the_registers() FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- The sync may write it, with the names, the class and the deactivation it writes already.
SELECT pg_temp.k6b_patch('app.users_sync_writes_are_narrow()'::regprocedure, ARRAY[
$o$'isActive', 'deactivatedAt', 'updatedAt'];$o$,
$n$'isActive', 'deactivatedAt', 'updatedAt', 'adultFrom'];$n$, '1'
]);

-- A pseudonym keeps no date, which would give away its day of birth, and no log of one.
SELECT pg_temp.k6b_patch('app.gallring_pseudonymise'::regproc, ARRAY[
$o$      "invitedAt"       = NULL,
$o$,
$n$      "invitedAt"       = NULL,
      "adultFrom"       = NULL,
$n$, '1',
$o$  -- Löne-id (20270206090000): the payroll system's number, as the signature.
$o$,
$n$  -- Of age (20270402090000): the rows that only said the date go, and the others lose it.
  DELETE FROM "UserRoleChanges" c
   WHERE c."schoolId" = r."schoolId" AND c."userId" = ANY (due)
     AND (c."fromAdultFrom" IS NOT NULL OR c."toAdultFrom" IS NOT NULL)
     AND (c."fromRole", c."fromProfile", c."fromHrRead", c."fromTeaches")
         IS NOT DISTINCT FROM (c."toRole", c."toProfile", c."toHrRead", c."toTeaches");
  UPDATE "UserRoleChanges" SET "fromAdultFrom" = NULL, "toAdultFrom" = NULL
   WHERE "schoolId" = r."schoolId" AND "userId" = ANY (due)
     AND ("fromAdultFrom" IS NOT NULL OR "toAdultFrom" IS NOT NULL);
  -- Löne-id (20270206090000): the payroll system's number, as the signature.
$n$, '1'
]);

-- ---------------------------------------------------------------------------
-- Leave: who files, who consents, who reads
-- ---------------------------------------------------------------------------

-- A request about a pupil of age asks no guardian.
SELECT pg_temp.k6b_patch('app.leave_requests_policy()'::regprocedure, ARRAY[
$o$  NEW."consentRequired" := pol."requireAllGuardians";$o$,
$n$  -- Of age (20270402090000): nobody holds custody of such a pupil.
  NEW."consentRequired" := pol."requireAllGuardians" AND NOT EXISTS (
    SELECT 1 FROM "Users" u
     WHERE u."id" = NEW."studentId" AND u."schoolId" = NEW."schoolId" AND app.pupil_is_of_age(u."adultFrom"));$n$, '1'
]);

-- Custody ends the day the pupil comes of age: nothing waits for, asks or reminds such a guardian.
SELECT pg_temp.k6b_patch('app.leave_consent_met_raw(uuid, uuid)'::regprocedure, ARRAY[
$o$app.ack_receipt_open(c."guardianId", r."studentId", c."schoolId")$o$,
$n$app.leave_custody_open(c."guardianId", r."studentId", c."schoolId")$n$, '1'
]);

SELECT pg_temp.k6b_patch('app.leave_requests_ask_guardians()'::regprocedure, ARRAY[
$o$app.ack_receipt_open(gs."guardianId", gs."studentId", gs."schoolId")$o$,
$n$app.leave_custody_open(gs."guardianId", gs."studentId", gs."schoolId")$n$, '1'
]);

SELECT pg_temp.k6b_patch('app.leave_consent_pass(integer)'::regprocedure, ARRAY[
$o$app.ack_receipt_open(c."guardianId", r."studentId", c."schoolId")$o$,
$n$app.leave_custody_open(c."guardianId", r."studentId", c."schoolId")$n$, '1'
]);

SELECT pg_temp.k6b_patch('app.leave_consent_answer(uuid, boolean)'::regprocedure, ARRAY[
$o$  SELECT lc."consented" INTO c
$o$,
$n$  -- Of age (20270402090000): the guardian no longer answers for the pupil, whatever they answered before.
  IF EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = q."studentId" AND u."schoolId" = sch AND app.pupil_is_of_age(u."adultFrom")) THEN
    RAISE EXCEPTION 'LEAVE_CONSENT_CUSTODY_ENDED' USING ERRCODE = 'LV410';
  END IF;
  SELECT lc."consented" INTO c
$n$, '1',
$o$NOT app.ack_receipt_open(me, q."studentId", sch)$o$,
$n$NOT app.leave_custody_open(me, q."studentId", sch)$n$, '1'
]);

SELECT pg_temp.k6b_patch('app.leave_consent_facts(uuid[])'::regprocedure, ARRAY[
$o$AND r."studentId" = ANY ((SELECT app.current_guardian_child_ids())::uuid[]))$o$,
$n$AND r."studentId" = ANY ((SELECT app.current_guardian_child_ids())::uuid[])
                AND NOT r."studentId" = ANY ((SELECT app.current_guardian_adult_child_ids())::uuid[]))$n$, '1',
$o$app.ack_receipt_open(c."guardianId", r."studentId", c."schoolId")$o$,
$n$app.leave_custody_open(c."guardianId", r."studentId", c."schoolId")$n$, '2'
]);

SELECT pg_temp.k6b_patch('app.leave_request_withdraw(uuid)'::regprocedure, ARRAY[
$o$AND r."requestedById" = me AND r."status" = 'PENDING';$o$,
$n$AND r."requestedById" = me AND r."status" = 'PENDING'
     -- Of age (20270402090000): a guardian no longer writes the pupil's leave, also what they filed themselves.
     AND NOT (app.current_user_role() = 'GUARDIAN' AND app.leave_pupil_of_age(r."studentId"));$n$, '1'
]);

-- The pupil's arm asks that the pupil is of age (20261015130000, and the decided columns of 20261023091000).
SELECT pg_temp.k6b_narrow('"LeaveRequests"', 'leave_requests_student_insert', 'WITH CHECK',
  '(SELECT app.leave_pupil_of_age((SELECT app.current_user_id())))');
-- The guardian's arms, and the absence a granted leave wrote, leave out a pupil of age.
SELECT pg_temp.k6b_narrow('"LeaveRequests"', 'leave_requests_guardian_select', 'USING',
  'NOT ("studentId" = ANY ((SELECT app.current_guardian_adult_child_ids())::uuid[]))');
SELECT pg_temp.k6b_narrow('"LeaveRequests"', 'leave_requests_guardian_insert', 'WITH CHECK',
  'NOT ("studentId" = ANY ((SELECT app.current_guardian_adult_child_ids())::uuid[]))');
SELECT pg_temp.k6b_narrow('"AbsenceReports"', 'absence_reports_guardian_select', 'USING',
  'NOT ("grantedLeave" AND "studentId" = ANY ((SELECT app.current_guardian_adult_child_ids())::uuid[]))');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE POLICY "notifications_leave_of_age_is_the_pupils" ON "Notifications" AS RESTRICTIVE FOR SELECT TO authenticated
      USING (NOT ("id" = ANY ((SELECT app.current_hidden_leave_notice_ids())::uuid[])));
  END IF;
END
$$;
