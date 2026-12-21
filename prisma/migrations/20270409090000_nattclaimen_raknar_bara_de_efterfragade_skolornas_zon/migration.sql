-- Nattclaimen räknar bara de efterfrågade skolornas zon, och en skolas zon har en regel (P4c, omgång 19).
--
-- app.job_claim_nightly är claimen som varje nattjobb delar (gallring, rapporteringsgraden, beskedet om pausen, frånvarobevakningen, köksbrevet). Den räknade `AT TIME ZONE s."timezone"` för
-- varje skola i tabellen och inte bara för dem frågan nämner: plpgsql planerar en sats för sina argument de fem första gångerna en uppkoppling kör den och behåller sedan, om det inte är dyrare, en
-- generell plan, där filtret på listan av id (längden okänd) hamnar efter zonen. Schools.timezone har ingen CHECK, så en skola någonstans med en zon som inte är någon fällde från det sjätte
-- anropet claimen för varje skola, i varje nattjobb (`22023`, time zone "…" not recognized).
--
-- Nu läser ett första uttryck bara de efterfrågade skolorna (MATERIALIZED, så att det aldrig vävs in i det yttre) och ger var och en dess zon, och först därefter räknas tiden.
--
-- EN REGEL FÖR EN SKOLAS ZON (app.is_school_zone): ett namn av formen Område/Stad (eller UTC) som databasen känner. Allt annat läses som Europe/Stockholm, i claimen, i app.school_date_at (och
-- därmed app.school_today_of) och i API:ts todayInZone, som svarar likadant. Förut tog databasen också POSIX-former och förkortningar (`+01`, `UTC+3`, `XYZ5`, `CET`), och läste `+01` omvänt mot
-- hur Node läser det. En skola med ett sådant värde får alltså claim och datum på Stockholms klocka, och fäller inte längre claimen för någon annan. `npm run operator:new-school` skriver bara ett namn av den
-- formen (utan Etc/) som står i pg_timezone_names.
--
-- INTE HÄR. Jobbens egen SQL läser fortfarande det sparade värdet: per skola (app.gallring_today, app.reporting_compute med flera), där felet blir den skolans och loggas, och i fyra listor som
-- läser det för varje skola de listar (app.reporting_schools, app.meal_letter_schools, app.ss12000_due_sources, app.leave_consent_pass), där en sådan skola med den funktionen på fortfarande
-- fäller det jobbet för alla.
--
-- Claimens namn, argument, RETURNS TABLE, flyktighet, SECURITY DEFINER, search_path, rättigheter och JR403-vakten som första sats är desamma (CREATE OR REPLACE behåller ägare och ACL), och
-- likaså app.school_date_at. app.school_today() (inloggningens skola) och beskedets app.fixed_cleanings_notice_at har sina egna regler och rörs inte.
--
-- md5(prosrc) före och efter (före = main när det här skrevs):
--
--   funktion                     före                               efter
--   app.job_claim_nightly        5332d1b162b9d57b3ddb58170dc52047   c3369a5700dcba1a597ea75a2ccb1e46
--   app.school_date_at           9e3263e83453b9ae3d95c3310d981cc4   2d41b427d3d18a94b5f093e25cff40c7
--   app.is_school_zone           (fanns inte)                       eea2c79e3d88b1231333c0480ade76a6
--
-- Inga rader ändras och inga tabeller låses. Körs i produktionen före merge, och den gamla koden går mot den nya databasen som förut.

CREATE FUNCTION app.is_school_zone(p_zone text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF p_zone IS NULL OR p_zone !~* '^(utc|[a-z_]+(/[a-z0-9_+-]+)+)$' THEN
    RETURN false;
  END IF;
  PERFORM now() AT TIME ZONE p_zone;
  RETURN true;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN false;
END
$$;

COMMENT ON FUNCTION app.is_school_zone(text) IS
  'Whether a value can be a school''s time zone: an Area/City name (or UTC) that AT TIME ZONE takes. Anything else is read as Europe/Stockholm. Internal: app.school_date_at and app.job_claim_nightly ask it; the API''s todayInZone answers alike.';

DO $$
DECLARE r text;
BEGIN
  REVOKE ALL ON FUNCTION app.is_school_zone(text) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.is_school_zone(text) FROM %I', r);
    END IF;
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION app.school_date_at(p_school uuid, p_at timestamptz) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  zone text;
BEGIN
  SELECT s."timezone" INTO zone FROM "Schools" s WHERE s."id" = p_school;
  IF NOT app.is_school_zone(zone) THEN
    zone := 'Europe/Stockholm';
  END IF;
  RETURN (p_at AT TIME ZONE zone)::date;
END
$$;

CREATE OR REPLACE FUNCTION app.job_claim_nightly(p_job text, p_hour integer, p_schools uuid[], p_limit integer, p_at timestamp with time zone)
 RETURNS TABLE(school_id uuid, local_day date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'JOB_BOOKKEEPING_IS_THE_JOBS' USING ERRCODE = 'JR403';
  END IF;
  DELETE FROM "JobClaims" WHERE "claimedAt" < p_at - interval '35 days';
  RETURN QUERY
  WITH asked AS MATERIALIZED (
    SELECT s."id", CASE WHEN app.is_school_zone(s."timezone") THEN s."timezone" ELSE 'Europe/Stockholm' END AS zone
      FROM "Schools" s
     WHERE s."id" = ANY (p_schools)
  ), due AS (
    SELECT a."id", (p_at AT TIME ZONE a.zone)::date AS d
      FROM asked a
     WHERE extract(hour FROM p_at AT TIME ZONE a.zone) >= p_hour
       AND NOT EXISTS (
             SELECT 1 FROM "JobClaims" c
              WHERE c."job" = p_job AND c."schoolId" = a."id"
                AND c."day" = (p_at AT TIME ZONE a.zone)::date
                AND (c."finishedAt" IS NOT NULL OR c."claimedAt" > p_at - interval '2 hours'))
     ORDER BY a."id"
     LIMIT greatest(least(p_limit, 50), 0)
  )
  INSERT INTO "JobClaims" AS c ("job", "schoolId", "day", "claimedAt")
  SELECT p_job, due."id", due.d, p_at FROM due
  ON CONFLICT ("job", "schoolId", "day") DO UPDATE SET "claimedAt" = EXCLUDED."claimedAt"
     WHERE c."finishedAt" IS NULL AND c."claimedAt" <= p_at - interval '2 hours'
  RETURNING c."schoolId", c."day";
END
$function$;
