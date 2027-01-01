-- En myndig elevs frånvaroanmälningar är elevens och skolans.
--
-- ## Regeln
--
-- Från dagen en elev är myndig gör vårdnadshavaren ingenting med elevens frånvaroanmälningar, varken med äldre eller
-- med egna: läser ingen, anmäler ingen och tar inte tillbaka någon. Samma regel och samma dag som för ledigheten
-- (app.pupil_is_of_age, dagen i Europe/Stockholm). Det är i dag som räknas, inte anmälans dag.
--
-- Eleven tar tillbaka en vårdnadshavares anmälan om sig själv. Aldrig en beviljad ledighet, och inte det skolan själv
-- har anmält. En rad utan anmälare (personen är borttagen) räknas som en vårdnadshavares. Elevens egna anmälningar
-- täcks av absence_reports_reporter_delete. Att det bara gäller från i dag håller API:t, som för övriga återkallanden.
--
-- ## Lås
--
-- Ändringen av policyer tar ACCESS EXCLUSIVE på AbsenceReports: ställ dig aldrig i kön för det, där varje läsning
-- ställer sig bakom. NOWAIT i en slinga, och efter 30 s stoppar filen utan att ha ändrat något.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "AbsenceReports" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'AbsenceReports was not free in 30 s: nothing is changed. Run "prisma migrate resolve --rolled-back 20270502090000_en_myndig_elevs_franvaroanmalan_ar_elevens_och_skolans" before the next "prisma migrate deploy", which refuses (P3009) until then';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 1. Vilka som har anmält något om den inloggade eleven och är vårdnadshavare.
-- ---------------------------------------------------------------------------

-- Frågas en gång per sats, av elevens arm nedan och av API:t (removable). Svarar bara en elev, om eleven själv; för alla
-- andra roller är den tom. Policyn läser därför aldrig Users per rad.
CREATE FUNCTION app.current_pupil_guardian_reporter_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT coalesce(array_agg(DISTINCT a."reportedById"), '{}'::uuid[])
    FROM "AbsenceReports" a
    JOIN "Users" u ON u."id" = a."reportedById" AND u."schoolId" = a."schoolId"
   WHERE app.current_user_role() = 'STUDENT'
     AND a."studentId" = app.current_user_id()
     AND a."schoolId" = app.current_school_id()
     AND u."role" = 'GUARDIAN'
$$;

COMMENT ON FUNCTION app.current_pupil_guardian_reporter_ids() IS
  'For a STUDENT: the guardians who have filed a report about them; empty for every other role.';

REVOKE ALL ON FUNCTION app.current_pupil_guardian_reporter_ids() FROM PUBLIC;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.current_pupil_guardian_reporter_ids() FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.current_pupil_guardian_reporter_ids() TO "app_authenticated";
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Vårdnadshavarens tre armar: inte en myndig elev.
--    app.current_guardian_adult_child_ids() (20270402090000) är tom för alla andra roller.
--    ALTER POLICY utan TO behåller armens roller och kommando.
-- ---------------------------------------------------------------------------

ALTER POLICY "absence_reports_guardian_select" ON "AbsenceReports"
    USING (
        "schoolId" = (select app.current_school_id())
        AND "studentId" IN (
            SELECT gs."studentId" FROM "GuardianStudents" gs
            WHERE gs."guardianId" = (select app.current_user_id())
              AND gs."schoolId" = (select app.current_school_id())
        )
        AND NOT ("studentId" = ANY ((SELECT app.current_guardian_adult_child_ids())::uuid[]))
    );

ALTER POLICY "absence_reports_guardian_insert" ON "AbsenceReports"
    WITH CHECK (
        "schoolId" = (select app.current_school_id())
        AND "reportedById" = (select app.current_user_id())
        AND "studentId" IN (
            SELECT gs."studentId" FROM "GuardianStudents" gs
            WHERE gs."guardianId" = (select app.current_user_id())
              AND gs."schoolId" = (select app.current_school_id())
        )
        AND NOT ("studentId" = ANY ((SELECT app.current_guardian_adult_child_ids())::uuid[]))
    );

-- Den som anmälde tar tillbaka, utom en vårdnadshavare när eleven är myndig.
ALTER POLICY "absence_reports_reporter_delete" ON "AbsenceReports"
    USING (
        "reportedById" = (select app.current_user_id())
        AND NOT ("studentId" = ANY ((SELECT app.current_guardian_adult_child_ids())::uuid[]))
    );

-- ---------------------------------------------------------------------------
-- 3. Den myndiga eleven tar tillbaka en vårdnadshavares anmälan om sig.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE POLICY "absence_reports_student_delete" ON "AbsenceReports"
        FOR DELETE TO "app_authenticated"
        USING (
            (select app.current_user_role()) = 'STUDENT'
            AND "schoolId" = (select app.current_school_id())
            AND "studentId" = (select app.current_user_id())
            AND (select app.leave_pupil_of_age((select app.current_user_id())))
            AND NOT "grantedLeave"
            AND ("reportedById" IS NULL
                 OR "reportedById" = ANY ((SELECT app.current_pupil_guardian_reporter_ids())::uuid[]))
        );
  END IF;
END
$$;
