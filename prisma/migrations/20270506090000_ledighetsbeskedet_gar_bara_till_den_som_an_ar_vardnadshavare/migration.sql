-- BESKEDET OM EN LEDIGHETSANSÖKAN GÅR TILL DEN SOM ANSÖKTE BARA SÅ LÄNGE HEN ÄR BARNETS VÅRDNADSHAVARE.
--
-- Regeln:
--   * En vårdnadshavare får beskedet så länge kopplingen till eleven finns. Är den borta får ingen det.
--   * Är eleven myndig går beskedet om en vårdnadshavares ansökan till eleven (K6b), som förut.
--   * Eleven får beskedet om sin egen ansökan, och en administratör om en ansökan hen lagt in åt familjen.
--   * Ingen får besked vars konto är avslutat.
-- Samma regel gäller beskedet om att en vårdnadshavare sagt nej till samtycke.
--
-- app.leave_decision_recipient håller regeln för beslutet: listan (före beslutet), beslutet, mejlet och pushen frågar den,
-- och ett NULL betyder att ingen får besked. app.leave_requester_is_told är ledet om den som ansökte, som svaret på
-- samtyckesfrågan (app.leave_consent_answer) frågar på samma sätt.
--
-- Skriver inga rader och tar inga tabellås: två funktioner byts ut och en skapas.

-- Får den som ansökte besked? Ägarens: funktionerna nedan frågar den, ingen roll får köra den (den svarar om vem som helst).
CREATE FUNCTION app.leave_requester_is_told(p_requester uuid, p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM "Users" u
     WHERE u."id" = p_requester AND u."schoolId" = p_school AND u."isActive"
       AND (u."id" = p_student
            OR u."role" = 'SCHOOL_ADMIN'
            OR EXISTS (SELECT 1 FROM "GuardianStudents" gs
                        WHERE gs."guardianId" = u."id" AND gs."studentId" = p_student AND gs."schoolId" = p_school)))
$$;

CREATE OR REPLACE FUNCTION app.leave_decision_recipient(p_request uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT t."id"
    FROM (SELECT CASE WHEN app.pupil_has_come_of_age(r."studentId", r."schoolId")
                            AND (r."requestedById" IS NULL OR q."role" = 'GUARDIAN')
                      THEN r."studentId" ELSE r."requestedById" END AS "id",
                 r."studentId", r."schoolId"
            FROM "LeaveRequests" r
            LEFT JOIN "Users" q ON q."id" = r."requestedById" AND q."schoolId" = r."schoolId"
           WHERE r."id" = p_request AND r."schoolId" = app.current_school_id()
             AND app.current_user_role() IN ('SCHOOL_ADMIN', 'TEACHER')) t
   WHERE app.leave_requester_is_told(t."id", t."studentId", t."schoolId")
$$;

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.leave_requester_is_told(uuid, uuid, uuid) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.leave_requester_is_told(uuid, uuid, uuid) FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- En stor funktion ändras på ett ställe, i den text databasen har (20270430090000 ändrade den sedan CREATE).
CREATE FUNCTION pg_temp.l84_patch(p_fn regprocedure, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  def text := pg_get_functiondef(p_fn);
  seen int := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
BEGIN
  IF seen <> 1 THEN
    RAISE EXCEPTION '% is not as 20270506090000 expects: % occurrences of "%", expected 1', p_fn, seen, left(p_old, 70);
  END IF;
  EXECUTE replace(def, p_old, p_new);
END
$$;

-- En vårdnadshavares nej stoppar ansökan också när den som ansökte inte får besked; då skrivs ingen notis.
SELECT pg_temp.l84_patch('app.leave_consent_answer(uuid, boolean)'::regprocedure,
$o$AND q."requestedById" IS NOT NULL$o$,
$n$AND app.leave_requester_is_told(q."requestedById", q."studentId", q."schoolId")$n$);
