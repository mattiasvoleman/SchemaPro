-- En lärare får numret till den som ska ringas upp (D3).
--
-- app.call_home_contacts answers the numbers behind "Ring hem" for one active pupil of the current school, to a teacher
-- or an administrator who teaches. Which teacher may ask about which pupil (the pupil's mentor today, or a lesson of
-- today's) is the gateway's rule, where the register's pupil list is counted. What no asker gets is held here:
--   * a pupil with a protected identity: no number at all, neither theirs nor a guardian's (of age, the row that says
--     so still comes, as for one whose number is missing, so that the answer does not tell the mark);
--   * a guardian with a protected identity: left out;
--   * a pupil of age: no guardian, only the pupil's own row (its number may be missing);
--   * a pupil not of age: the active guardians who have a number, and not the pupil's own.
--
-- One function and its grant, in one DO block's file, so that the deploy sends it whole.

CREATE FUNCTION app.call_home_contacts(p_student uuid)
RETURNS TABLE ("personId" uuid, "isPupil" boolean, "firstName" text, "lastName" text, "phone" text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH pupil AS (
    SELECT u."id", u."schoolId", u."firstName", u."lastName", nullif(btrim(u."phone"), '') AS "phone",
           app.pupil_has_come_of_age(u."id", u."schoolId") AS "ofAge",
           EXISTS (SELECT 1 FROM "PersonProtections" m WHERE m."userId" = u."id" AND m."schoolId" = u."schoolId") AS "marked"
      FROM "Users" u
     WHERE u."id" = p_student AND u."schoolId" = app.current_school_id() AND u."role" = 'STUDENT' AND u."isActive"
       AND (app.current_user_role() = 'TEACHER' OR app.current_user_teaches())
  )
  SELECT c."personId", c."isPupil", c."firstName", c."lastName", c."phone"
    FROM (
      SELECT p."id" AS "personId", true AS "isPupil", p."firstName", p."lastName",
             CASE WHEN p."marked" THEN NULL ELSE p."phone" END AS "phone"
        FROM pupil p WHERE p."ofAge"
      UNION ALL
      SELECT g."id", false, g."firstName", g."lastName", btrim(g."phone")
        FROM pupil p
        JOIN "GuardianStudents" gs ON gs."studentId" = p."id" AND gs."schoolId" = p."schoolId"
        JOIN "Users" g ON g."id" = gs."guardianId" AND g."schoolId" = gs."schoolId"
       WHERE NOT p."ofAge" AND NOT p."marked" AND g."isActive" AND nullif(btrim(g."phone"), '') IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM "PersonProtections" m WHERE m."userId" = g."id" AND m."schoolId" = g."schoolId")
    ) c
   ORDER BY c."lastName", c."firstName", c."personId"
$$;

COMMENT ON FUNCTION app.call_home_contacts(uuid) IS
  'The numbers behind "Ring hem" for one active pupil of the current school, to a teacher or an administrator who teaches (20270513090000): the guardians'' for a pupil not of age, the pupil''s own row alone for a pupil of age, no number for a pupil with a protected identity (of age, the pupil''s row without one) and never a protected guardian. The gateway decides which teacher may ask about which pupil, and logs the read.';

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.call_home_contacts(uuid) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.call_home_contacts(uuid) FROM %I', r);
    END IF;
  END LOOP;
  -- The API alone: PostgREST's role cannot ask, so a number is not read past the gateway's rule and log.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.call_home_contacts(uuid) TO app_authenticated;
  END IF;
END
$$;
