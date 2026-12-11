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
--   * PupilAdultDates: dagen eleven blir myndig, en rad per elev som har en. Eleven är myndig när dagen är i dag eller förbi,
--     räknat i Europe/Stockholm, och den regeln står på ett ställe (app.pupil_is_of_age). Födelsedatumet lagras inte, men ett
--     datum som registersynken satt är födelsedatumet flyttat 18 år och ska skyddas som ett. Därför en egen tabell och ingen
--     kolumn på Users: radskyddet kan inte dölja en kolumn för lärare, elever och vårdnadshavare, som läser Users-rader som
--     samma databasroll som administratören. Tabellens rader läses bara av skolans administratörer (huvudmannens läsare är en
--     av dem) och synken. Allt annat frågar ja eller nej genom funktionerna nedan, och eleven själv får svaret som ett fält
--     på sin egen rad (public."ofAge").
--   * Datumet skrivs av en administratör som skriver registret (Personal) eller av SS12000-synken, och tas bort av en sådan
--     administratör: radskyddets armar nekar alla andra, också eleven själv, en lärare och en integrationsnyckel. En elev som
--     slutar vara elev tappar det, och gallringens pseudonymisering tar bort det och dess spår i loggen.
--   * Vem som satte, ändrade eller tog bort det, och när, står i UserRoleChanges (fromAdultFrom, toAdultFrom), som databasen skriver.
--   * Bara en myndig elev ansöker själv, och en ansökan om en myndig elev frågar ingen vårdnadshavare.
--   * En vårdnadshavare till en myndig elev läser ingen av elevens ledighetsansökningar, inte heller äldre och inte heller egna,
--     skriver ingen (ansöka, samtycka, dra tillbaka), läser inte frånvaron en beviljad ledighet skrev, och ser inte längre notiser om
--     elevens ledighet. Mejl och push om den går inte till vårdnadshavare (app.outbound_hidden_leave_notices).
--   * En väntande ansökan som en vårdnadshavare lämnat innan eleven blev myndig avgörs som vanligt. Samtycket som saknas håller den
--     inte längre (ingen har vårdnaden), beslutet går till eleven (app.leave_decision_recipient), och eleven får dra tillbaka den
--     (app.leave_request_withdraw och LeaveRequests_gate), liksom varje väntande ansökan om sig själv.
--
-- ## Vad som inte ändras
--
-- Vårdnadshavaren läser fortfarande en myndig elevs schema, närvaro och frånvaroanmälningar (utom dem en beviljad ledighet skrev), och
-- Kvittens frågar som förut (app.ack_receipt_open är oförändrad). Det är uppföljningar att besluta.
--
-- ## Låsen
--
-- Den nya tabellens nycklar, triggern på Users, ADD COLUMN och policybytena behöver Schools, Users, UserRoleChanges,
-- LeaveRequests, AbsenceReports och Notifications: alla tas tillsammans, NOWAIT, i en slinga på 30 s med lock_timeout 5 s
-- (policy-migration-lock-order), så att filen aldrig väntar med ett lås i handen och stannar efter 30 s utan att ha ändrat något.
-- Kolumnerna har ingen default och inga rader skrivs.
--
-- ## Funktioner och policyer läses ur katalogen
--
-- Befintliga funktioner ändras på namngivna ställen i den text som står i databasen (som 20270212090000 gör), och policyerna får ett
-- villkor till på det uttryck de har, så att en parallell ändring inte skrivs över: saknas en rad där den väntas stannar filen utan
-- att ha ändrat något.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE API:t och webben mergas: webben läser fältet ofAge i profilen. Det gamla API:t skriver som förut: en
-- omyndig elevs egen ansökan nekas av armen (42501, ett 500 i den gamla koden) tills det nya API:t svarar 403 med en kod. Ingen
-- elev har ett datum förrän en administratör eller synken satt det.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "Users" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "UserRoleChanges" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "LeaveRequests" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "AbsenceReports" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "Notifications" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools, Users, UserRoleChanges, LeaveRequests, AbsenceReports and Notifications were not free at once in 30 s: nothing is changed. Run "prisma migrate resolve --rolled-back 20270402090000_en_myndig_elev_ansoker_om_sin_egen_ledighet" before the next "prisma migrate deploy", which refuses (P3009) until then';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE TABLE "PupilAdultDates" (
    "userId"    UUID NOT NULL,
    "schoolId"  UUID NOT NULL,
    "adultFrom" DATE NOT NULL,
    -- The day is the SS12000 register's (birth date + 18 years), and not one an administrator set by hand: the sync moves its
    -- own days by itself and only proposes to change a day set by hand.
    "fromRegister" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PupilAdultDates_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "PupilAdultDates_userId_schoolId_key" UNIQUE ("userId", "schoolId")
);

ALTER TABLE "PupilAdultDates"
    ADD CONSTRAINT "PupilAdultDates_schoolId_fkey" FOREIGN KEY ("schoolId")
        REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "PupilAdultDates_userId_schoolId_fkey" FOREIGN KEY ("userId", "schoolId")
        REFERENCES "Users"("id", "schoolId") ON DELETE CASCADE ON UPDATE NO ACTION;

CREATE INDEX "PupilAdultDates_schoolId_idx" ON "PupilAdultDates"("schoolId");

COMMENT ON TABLE "PupilAdultDates" IS
  'The day a pupil is of age (20270402090000), a row for a pupil who has one. Of age from that day in Europe/Stockholm (app.pupil_is_of_age): files their own leave requests, no guardian is asked to consent, and no guardian reads or writes the pupil''s leave. Written by an administrator who writes the register or by the SS12000 sync (birth date + 18 years). The date of birth is not stored, but a date the sync wrote reveals it: read by the school''s administrators and the sync alone, everything else asks app.pupil_has_come_of_age. Gallring removes it. Every change is in UserRoleChanges.';

ALTER TABLE "UserRoleChanges"
    ADD COLUMN "fromAdultFrom" DATE,
    ADD COLUMN "toAdultFrom"   DATE;

COMMENT ON COLUMN "UserRoleChanges"."fromAdultFrom" IS
  'PupilAdultDates.adultFrom before the change; NULL where there was none, and on every row written before 20270402090000.';
COMMENT ON COLUMN "UserRoleChanges"."toAdultFrom" IS
  'PupilAdultDates.adultFrom after the change; NULL where there is none.';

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

-- The rule at a given instant: a test can ask it around midnight, the changes of the clock and 29 February without waiting for them.
CREATE FUNCTION app.pupil_is_of_age_at(p_adult_from date, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = "pg_catalog" AS $$
  SELECT p_adult_from IS NOT NULL AND p_adult_from <= (p_at AT TIME ZONE 'Europe/Stockholm')::date
$$;

CREATE FUNCTION app.pupil_is_of_age(p_adult_from date) RETURNS boolean
LANGUAGE sql STABLE SET search_path = "pg_catalog" AS $$
  SELECT app.pupil_is_of_age_at(p_adult_from, now())
$$;

-- Has this pupil of this school come of age? Asked by the functions of this file alone (no role may execute it): it answers
-- about anybody, and says yes or no and never the day.
CREATE FUNCTION app.pupil_has_come_of_age(p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1 FROM "PupilAdultDates" d
     WHERE d."userId" = p_student AND d."schoolId" = p_school AND app.pupil_is_of_age(d."adultFrom"))
$$;

-- A pupil of the current school, for the gateway and the pupil's own arm. It answers about the asker and the asker's own
-- children alone: nobody else is told even yes or no.
CREATE FUNCTION app.leave_pupil_of_age(p_student uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(p_student = app.current_user_id() OR p_student = ANY (app.current_guardian_child_ids()), false)
     AND app.pupil_has_come_of_age(p_student, app.current_school_id())
$$;

-- The signed-in guardian's linked pupils who are of age: asked once per statement by the arms that hide their leave.
CREATE FUNCTION app.current_guardian_adult_child_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(array_agg(u."userId" ORDER BY u."userId"), '{}'::uuid[])
    FROM "GuardianStudents" gs
    JOIN "PupilAdultDates" u ON u."userId" = gs."studentId" AND u."schoolId" = gs."schoolId"
   WHERE app.current_user_role() = 'GUARDIAN'
     AND gs."guardianId" = app.current_user_id()
     AND gs."schoolId" = app.current_school_id()
     AND app.pupil_is_of_age(u."adultFrom")
$$;

-- Custody for leave: Kvittens' rule (a link, both persons active), and the pupil not of age.
CREATE FUNCTION app.leave_custody_open(p_guardian uuid, p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT app.ack_receipt_open(p_guardian, p_student, p_school)
     AND NOT app.pupil_has_come_of_age(p_student, p_school)
$$;

-- Who is told what was decided: whoever applied, or the pupil where the pupil is of age and a guardian applied.
CREATE FUNCTION app.leave_decision_recipient(p_request uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT CASE WHEN app.pupil_has_come_of_age(r."studentId", r."schoolId") AND q."role" = 'GUARDIAN'
              THEN r."studentId" ELSE r."requestedById" END
    FROM "LeaveRequests" r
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
        WHERE r."schoolId" = p_school
          AND app.pupil_has_come_of_age(r."studentId", r."schoolId")
          AND (r."id" = CASE WHEN p_meta ->> 'leaveRequestId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                             THEN (p_meta ->> 'leaveRequestId')::uuid END
               OR (p_meta ->> 'leaveRequestId' IS NULL AND r."requestedById" = p_user
                   AND r."startDate"::text = p_meta ->> 'startDate' AND r."endDate"::text = p_meta ->> 'endDate')))
     -- Such an old notice about a child who is not of age, on the same days as one of age: the child it names decides.
     AND NOT (p_meta ->> 'leaveRequestId' IS NULL AND EXISTS (
       SELECT 1
         FROM "LeaveRequests" r
         JOIN "Users" s ON s."id" = r."studentId" AND s."schoolId" = r."schoolId"
        WHERE r."schoolId" = p_school AND r."requestedById" = p_user
          AND r."startDate"::text = p_meta ->> 'startDate' AND r."endDate"::text = p_meta ->> 'endDate'
          AND NOT app.pupil_has_come_of_age(r."studentId", r."schoolId")
          AND s."firstName" || ' ' || s."lastName" = p_meta ->> 'studentName'))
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

-- The delivery's door (as 20270401090000's): of these notices, the ones that must not go by mail or push: a guardian's about a
-- pupil who has come of age, and a request for consent to a guardian who is no longer the pupil's.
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
       AND (app.leave_notice_is_hidden(n."schoolId", n."userId", n."type"::text, n."meta")
            -- A guardian whose link to the pupil has gone since they were asked is not sent the request for consent.
            OR (n."type"::text IN ('LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER')
                AND n."meta" ->> 'leaveRequestId' IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM "LeaveRequests" r
                    JOIN "GuardianStudents" gs ON gs."studentId" = r."studentId" AND gs."schoolId" = r."schoolId"
                   WHERE r."schoolId" = p_school AND gs."guardianId" = n."userId"
                     AND r."id" = CASE WHEN n."meta" ->> 'leaveRequestId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                       THEN (n."meta" ->> 'leaveRequestId')::uuid END)));
END
$$;

DO $$
DECLARE
  fn text;
  r text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'app.pupil_is_of_age_at(date, timestamptz)', 'app.pupil_is_of_age(date)', 'app.pupil_has_come_of_age(uuid, uuid)', 'app.leave_pupil_of_age(uuid)',
    'app.current_guardian_adult_child_ids()',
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

-- The signed-in pupil's own yes or no, as a computed field of their row (PostgREST: select=...,ofAge). Of anybody else's row,
-- and for anybody else, false: it never says a day, and a teacher cannot ask about a pupil.
CREATE FUNCTION public."ofAge"("Users") RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce($1."id" = app.current_user_id(), false) AND app.leave_pupil_of_age($1."id")
$$;

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION public."ofAge"("Users") FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public."ofAge"("Users") FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public."ofAge"("Users") TO authenticated;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- The register: who writes the date, and what is kept of it
-- ---------------------------------------------------------------------------

-- Read by the school's administrators and the sync; written by an administrator who writes PERSONAL, and by the sync, which sets
-- and moves a day and takes none away (it deletes through no table). No arm for a teacher, a pupil, a guardian or an integration
-- key, and no grant to PostgREST's roles.
ALTER TABLE "PupilAdultDates" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE POLICY "pupil_adult_dates_admin_select" ON "PupilAdultDates"
        FOR SELECT TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN');
    CREATE POLICY "pupil_adult_dates_admin_insert" ON "PupilAdultDates"
        FOR INSERT TO "app_authenticated"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('PERSONAL', true)));
    CREATE POLICY "pupil_adult_dates_admin_update" ON "PupilAdultDates"
        FOR UPDATE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('PERSONAL', true)));
    CREATE POLICY "pupil_adult_dates_admin_delete" ON "PupilAdultDates"
        FOR DELETE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
               AND (select app.current_user_may('PERSONAL', true)));
    CREATE POLICY "pupil_adult_dates_sync_select" ON "PupilAdultDates"
        FOR SELECT TO "app_authenticated"
        USING ("schoolId" = app.current_sync_school_id());
    CREATE POLICY "pupil_adult_dates_sync_insert" ON "PupilAdultDates"
        FOR INSERT TO "app_authenticated"
        WITH CHECK ("schoolId" = app.current_sync_school_id());
    CREATE POLICY "pupil_adult_dates_sync_update" ON "PupilAdultDates"
        FOR UPDATE TO "app_authenticated"
        USING ("schoolId" = app.current_sync_school_id())
        WITH CHECK ("schoolId" = app.current_sync_school_id());

    REVOKE ALL ON "PupilAdultDates" FROM app_authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "PupilAdultDates" TO app_authenticated;
  END IF;

  FOREACH r IN ARRAY ARRAY['authenticated', 'anon'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "PupilAdultDates" FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "PupilAdultDates" FROM service_role;
    GRANT SELECT ON "PupilAdultDates" TO service_role;
  END IF;
  -- PostgreSQL 17's MAINTAIN (REINDEX, CLUSTER, VACUUM, LOCK): the owner's alone.
  IF current_setting('server_version_num')::int >= 170000 THEN
    FOREACH r IN ARRAY ARRAY['authenticated', 'app_authenticated', 'service_role', 'anon'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE MAINTAIN ON "PupilAdultDates" FROM %I', r);
      END IF;
    END LOOP;
  END IF;
END
$$;

-- A pupil's row alone, also for the owner's writes (a seed, a correction by hand). Who may write is the arms' above and no
-- trigger's: their refusal is the one the gateway words by area. AFTER the write, so that row security answers first.
CREATE FUNCTION app.pupil_adult_dates_are_a_pupils() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = NEW."userId" AND u."schoolId" = NEW."schoolId" AND u."role" = 'STUDENT') THEN
    RAISE EXCEPTION 'Only a pupil comes of age: %', NEW."userId"
      USING ERRCODE = '23514', CONSTRAINT = 'PupilAdultDates_only_a_pupil';
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "PupilAdultDates_are_a_pupils"
    AFTER INSERT OR UPDATE ON "PupilAdultDates"
    FOR EACH ROW EXECUTE FUNCTION app.pupil_adult_dates_are_a_pupils();

-- The log: a date set, changed or taken away is a row of the person's history, with what they were at the time. A person who is
-- being removed has no history to add to.
CREATE FUNCTION app.pupil_adult_dates_are_logged() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  was date := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."adultFrom" END;
  becomes date := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."adultFrom" END;
  who uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD."userId" ELSE NEW."userId" END;
BEGIN
  IF was IS NOT DISTINCT FROM becomes THEN
    RETURN NULL;
  END IF;
  INSERT INTO "UserRoleChanges" ("schoolId", "userId", "fromRole", "toRole", "fromProfile", "toProfile",
                                 "fromHrRead", "toHrRead", "fromTeaches", "toTeaches", "fromAdultFrom", "toAdultFrom", "actorId")
  SELECT u."schoolId", u."id", u."role", u."role", u."adminProfile", u."adminProfile",
         u."hrRead", u."hrRead", u."teaches", u."teaches", was, becomes, app.current_user_id()
    FROM "Users" u
   -- A removal of the person cascades here after their row is gone, so it adds nothing.
   WHERE u."id" = who;
  RETURN NULL;
END
$$;

CREATE TRIGGER "PupilAdultDates_are_logged"
    AFTER INSERT OR UPDATE OR DELETE ON "PupilAdultDates"
    FOR EACH ROW EXECUTE FUNCTION app.pupil_adult_dates_are_logged();

-- Of age is a pupil's: the date goes with anybody who stops being one.
CREATE FUNCTION app.users_the_adult_date_follows_the_pupil() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  DELETE FROM "PupilAdultDates" WHERE "userId" = NEW."id";
  RETURN NULL;
END
$$;

CREATE TRIGGER "Users_the_adult_date_follows_the_pupil"
    AFTER UPDATE OF "role" ON "Users"
    FOR EACH ROW WHEN (OLD."role" = 'STUDENT' AND NEW."role" <> 'STUDENT')
    EXECUTE FUNCTION app.users_the_adult_date_follows_the_pupil();

DO $$
DECLARE
  fn text;
  r text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app.pupil_adult_dates_are_a_pupils()', 'app.pupil_adult_dates_are_logged()',
                            'app.users_the_adult_date_follows_the_pupil()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
END
$$;

-- A pseudonym keeps no date, which would give away its day of birth, and no log of one.
SELECT pg_temp.k6b_patch('app.gallring_pseudonymise'::regproc, ARRAY[
$o$  -- Löne-id (20270206090000): the payroll system's number, as the signature.
$o$,
$n$  -- Of age (20270402090000): the date goes, then the rows that only said it, and the others lose it.
  DELETE FROM "PupilAdultDates" WHERE "schoolId" = r."schoolId" AND "userId" = ANY (due);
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
  NEW."consentRequired" := pol."requireAllGuardians" AND NOT app.pupil_has_come_of_age(NEW."studentId", NEW."schoolId");$n$, '1'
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
  IF app.pupil_has_come_of_age(q."studentId", sch) THEN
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
$n$AND r."status" = 'PENDING'
     -- Of age (20270402090000): the pupil takes back any request about themselves, also one a guardian filed before the day,
     -- and a guardian no longer writes the pupil's leave, also what they filed themselves.
     AND (r."requestedById" = me
          OR (r."studentId" = me AND app.current_user_role() = 'STUDENT' AND app.pupil_has_come_of_age(me, school)))
     AND NOT (app.current_user_role() = 'GUARDIAN' AND app.pupil_has_come_of_age(r."studentId", school));$n$, '1'
]);

-- The gate's own rule of who takes a request back (K6) lets the pupil of age through, as the door above does.
SELECT pg_temp.k6b_patch('app.leave_requests_gate()'::regprocedure, ARRAY[
$o$    IF OLD."requestedById" IS DISTINCT FROM app.current_user_id() THEN
$o$,
$n$    -- Of age (20270402090000): the pupil the request is about takes it back too, whoever filed it.
    IF OLD."requestedById" IS DISTINCT FROM app.current_user_id()
       AND NOT coalesce(OLD."studentId" = app.current_user_id() AND app.current_user_role() = 'STUDENT'
                        AND app.pupil_has_come_of_age(OLD."studentId", OLD."schoolId"), false) THEN
$n$, '1'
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
