-- BESKEDET OM EN LEDIGHETSANSÖKAN GÅR TILL DEN SOM ANSÖKTE BARA SÅ LÄNGE HEN ÄR BARNETS VÅRDNADSHAVARE.
--
-- Regeln:
--   * En vårdnadshavare får beskedet så länge kopplingen till eleven finns. Är den borta får ingen det.
--   * Är eleven myndig går beskedet till eleven i stället (K6b), utom när en administratör har lagt in ansökan.
--   * Eleven får beskedet om sin egen ansökan, och en administratör om en ansökan hen lagt in åt familjen.
--   * Ingen får besked vars konto är avslutat.
-- Samma regel gäller beskedet om att en vårdnadshavare sagt nej till samtycke.
-- Ett mejl eller en push med något av de två beskeden, som ännu står i kön till en vårdnadshavare, skickas inte när
-- kopplingen till barnet är borta.
--
-- app.leave_decision_recipient håller regeln för beslutet: listan (före beslutet), beslutet, mejlet och pushen frågar den,
-- och ett NULL betyder att ingen får besked. app.leave_requester_is_told är ledet om den som ansökte, som svaret på
-- samtyckesfrågan (app.leave_consent_answer) frågar på samma sätt. app.leave_untold_pupil_of_age säger, när ingen får
-- besked, om skolan ska meddela eleven (myndig) eller hemmet.
--
-- Skriver inga rader och tar inga tabellås: två funktioner skapas och tre byts ut, två av dem i den text databasen har.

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
                            AND q."role" IS DISTINCT FROM 'SCHOOL_ADMIN'
                      THEN r."studentId" ELSE r."requestedById" END AS "id",
                 r."studentId", r."schoolId"
            FROM "LeaveRequests" r
            LEFT JOIN "Users" q ON q."id" = r."requestedById" AND q."schoolId" = r."schoolId"
           WHERE r."id" = p_request AND r."schoolId" = app.current_school_id()
             AND app.current_user_role() IN ('SCHOOL_ADMIN', 'TEACHER')) t
   WHERE app.leave_requester_is_told(t."id", t."studentId", t."schoolId")
$$;

-- När ingen får beskedet: är eleven myndig? Skolan ska då meddela eleven och inte hemmet. Svarar personalen om en
-- ansökan i den egna skolan, och bara när ingen får besked: annars NULL, så att en lärare inte kan fråga om en elevs
-- ålder för något annat.
CREATE FUNCTION app.leave_untold_pupil_of_age(p_request uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT app.pupil_has_come_of_age(r."studentId", r."schoolId")
    FROM "LeaveRequests" r
   WHERE r."id" = p_request AND r."schoolId" = app.current_school_id()
     AND app.current_user_role() IN ('SCHOOL_ADMIN', 'TEACHER')
     AND app.leave_decision_recipient(r."id") IS NULL
$$;

DO $$
DECLARE
  fn text;
  r text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app.leave_requester_is_told(uuid, uuid, uuid)', 'app.leave_untold_pupil_of_age(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.leave_untold_pupil_of_age(uuid) TO app_authenticated;
  END IF;
END
$$;

-- Två funktioner ändras var på ett ställe, i den text databasen har (20270430090000 ändrade app.leave_consent_answer
-- sedan CREATE).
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

-- Utskickets dörr: kön håller kvar beskeden till en vårdnadshavare vars koppling till barnet är borta, som den redan gör
-- med frågan om samtycke. Bara för mottagare med rollen GUARDIAN: elevens och administratörens besked går.
SELECT pg_temp.l84_patch('app.outbound_hidden_leave_notices(uuid, uuid[])'::regprocedure,
$o$n."type"::text IN ('LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER')
                AND n."meta"$o$,
$n$(n."type"::text IN ('LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER')
                     OR (n."type"::text IN ('LEAVE_DECIDED', 'LEAVE_CONSENT_REFUSED')
                         AND EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = n."userId" AND u."schoolId" = p_school AND u."role" = 'GUARDIAN')))
                AND n."meta"$n$);
