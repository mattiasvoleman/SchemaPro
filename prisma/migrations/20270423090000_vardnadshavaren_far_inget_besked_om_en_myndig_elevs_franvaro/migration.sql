-- En vårdnadshavare får inget besked om en myndig elevs frånvaro.
--
-- ## Regeln
--
-- Från den dag eleven är myndig (PupilAdultDates, app.pupil_is_of_age) får vårdnadshavarna varken notis, mejl eller push om
-- elevens oanmälda frånvaro, och frånvarobevakningens fynd och sammanställningar når dem inte. Skolans egna mottagare får det de
-- får. En elev utan datum räknas som omyndig, som i resten av systemet.
--
-- ## Var den hålls
--
--   * app.absence_notice_guardians svarar gatewayen vilka vårdnadshavare som får höra om elevers frånvaro: inga för en myndig
--     elev. Notis, mejl och push byggs på det svaret. Den som rapporterar får inte veta dagen, och varken den eller någon annan
--     når funktionen utanför gatewayen.
--   * Notifications skriver inte en vårdnadshavares ABSENCE_UNREPORTED om en myndig elev (triggern notifications_absence_of_age),
--     vem som än ber om det. meta.studentId säger vem raden gäller. Nämner den inte någon av mottagarens elever skrivs den inte till
--     den som har en myndig elev: då går det inte att visa att den gäller någon annan. Raden hoppas över utan fel, så att
--     närvaron sparas. Triggern frågar som den som skriver, och bara API:ts roll får ställa frågan: ett annat rolls försök att
--     skriva en sådan rad nekas (42501) oavsett elevens ålder, så att inget svar avslöjar dagen.
--   * Policyn absence_watch_findings_guardian_select lämnar inte ut en myndig elevs fynd, oavsett när de räknades.
--   * app.absence_watch_digest_plan räknar inte en myndig elev i vårdnadshavarnas sammanställning.
--
-- Inga rader skrivs och inga befintliga notiser ändras.
--
-- ## Låsen
--
-- Triggern behöver Notifications och policybytet AbsenceWatchFindings: båda tas tillsammans, NOWAIT, i en slinga på 30 s med
-- lock_timeout 5 s (policy-migration-lock-order), så att filen aldrig väntar med ett lås i handen och stannar efter 30 s utan att ha
-- ändrat något.
--
-- ## Funktionen och policyn läses ur katalogen
--
-- Sammanställningens plan ändras på ett namngivet ställe i den text som står i databasen, och policyn får ett villkor till på det
-- uttryck den har: saknas det väntade stannar filen utan att ha ändrat något.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE att API:t mergas, och merga direkt efteråt: det nya API:t frågar app.absence_notice_guardians, och mejl och
-- push följer regeln först när det är ute. Under mellantiden sparar det API som är ute närvaro som vanligt; dess notisrader saknar
-- meta.studentId och skrivs därför inte till en vårdnadshavare som har en myndig elev.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Notifications" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "AbsenceWatchFindings" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Notifications and AbsenceWatchFindings were not free at once in 30 s: nothing is changed. Run "prisma migrate resolve --rolled-back 20270423090000_vardnadshavaren_far_inget_besked_om_en_myndig_elevs_franvaro" before the next "prisma migrate deploy", which refuses (P3009) until then';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Who is told of an unreported absence
-- ---------------------------------------------------------------------------

-- The guardians the gateway may tell that pupils of the current school were absent: each pupil's linked guardians, and none of a
-- pupil of age. For those who record attendance; anybody else is answered nothing.
CREATE FUNCTION app.absence_notice_guardians(p_students uuid[]) RETURNS TABLE (student_id uuid, guardian_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT gs."studentId", gs."guardianId"
    FROM "GuardianStudents" gs
   WHERE app.current_user_role() IN ('TEACHER', 'SCHOOL_ADMIN')
     AND gs."schoolId" = app.current_school_id()
     AND gs."studentId" = ANY (p_students)
     AND NOT app.pupil_has_come_of_age(gs."studentId", gs."schoolId")
   ORDER BY gs."studentId", gs."guardianId"
$$;

-- Is this a notice of an unreported absence that must not be written? A row that names one of the recipient's own pupils
-- (meta.studentId) is judged by that pupil; any other row by whether the recipient has a pupil of age at all. A recipient who
-- is nobody's guardian is refused nothing.
CREATE FUNCTION app.absence_notice_is_withheld(p_school uuid, p_recipient uuid, p_meta jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH own AS (
    SELECT gs."studentId" AS pupil, app.pupil_has_come_of_age(gs."studentId", p_school) AS of_age,
           coalesce(gs."studentId"::text = lower(p_meta ->> 'studentId'), false) AS named
      FROM "GuardianStudents" gs
     WHERE gs."schoolId" = p_school AND gs."guardianId" = p_recipient
       -- A signed-in caller is answered only where it may report: its own school, as a teacher or an administrator. Anybody else's
       -- row goes on to row security, which refuses it whatever the pupil's age.
       AND (app.current_user_id() IS NULL
            OR (app.current_user_role() IN ('TEACHER', 'SCHOOL_ADMIN') AND p_school = app.current_school_id()))
  )
  SELECT coalesce(bool_or(of_age) FILTER (WHERE named), bool_or(of_age), false) FROM own
$$;

-- Runs as whoever writes (not SECURITY DEFINER): see "Var den hålls".
CREATE FUNCTION app.withhold_absence_notice() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF app.absence_notice_is_withheld(NEW."schoolId", NEW."userId", NEW."meta") THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "notifications_absence_of_age" BEFORE INSERT ON "Notifications"
  FOR EACH ROW WHEN (NEW."type" = 'ABSENCE_UNREPORTED') EXECUTE FUNCTION app.withhold_absence_notice();

DO $$
DECLARE
  fn text;
  r text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'app.absence_notice_guardians(uuid[])', 'app.absence_notice_is_withheld(uuid, uuid, jsonb)', 'app.withhold_absence_notice()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.absence_notice_guardians(uuid[]) TO app_authenticated;
    GRANT EXECUTE ON FUNCTION app.absence_notice_is_withheld(uuid, uuid, jsonb) TO app_authenticated;
  END IF;
END
$$;

COMMENT ON FUNCTION app.absence_notice_guardians(uuid[]) IS
  'The guardians who may be told of the pupils'' absence (20270423090000): none of a pupil of age.';
COMMENT ON FUNCTION app.absence_notice_is_withheld(uuid, uuid, jsonb) IS
  'Whether an ABSENCE_UNREPORTED notice is left unwritten because it concerns, or may concern, a guardian''s pupil of age (20270423090000).';

-- ---------------------------------------------------------------------------
-- The absence watch
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  standing text;
BEGIN
  SELECT pg_get_expr(p.polqual, p.polrelid) INTO standing
    FROM pg_policy p
   WHERE p.polrelid = '"AbsenceWatchFindings"'::regclass AND p.polname = 'absence_watch_findings_guardian_select';
  IF standing IS NULL THEN
    -- The policy exists only where the API's role does.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
      RAISE EXCEPTION '20270423090000 expects policy absence_watch_findings_guardian_select on AbsenceWatchFindings';
    END IF;
    RETURN;
  END IF;
  EXECUTE format('ALTER POLICY "absence_watch_findings_guardian_select" ON "AbsenceWatchFindings" USING ((%s) AND (%s))',
    standing, 'NOT ("studentId" = ANY ((select app.current_guardian_adult_child_ids())::uuid[]))');
END
$$;

DO $$
DECLARE
  fn constant regprocedure := 'app.absence_watch_digest_plan(uuid, "AbsenceWatchGroup", date, date, date)'::regprocedure;
  old constant text := $o$WHERE gs."schoolId" = p_school AND p_group = 'GUARDIAN'$o$;
  def text := pg_get_functiondef(fn);
  seen int := (length(def) - length(replace(def, old, ''))) / length(old);
BEGIN
  IF seen <> 1 THEN
    RAISE EXCEPTION '% is not as 20270423090000 expects: % occurrences of the guardians'' scope, expected 1', fn, seen;
  END IF;
  EXECUTE replace(def, old, old || $n$
       AND NOT app.pupil_has_come_of_age(gs."studentId", p_school)$n$);
END
$$;
