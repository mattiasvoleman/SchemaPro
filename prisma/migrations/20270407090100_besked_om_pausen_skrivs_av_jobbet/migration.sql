-- Beskedet om pausen av de fasta städningarna skrivs av jobbet (P4, omgång 18).
--
-- De fasta städningarna (20270403090000) är pausade för varje skola som inte har beslutat från 2027-01-01, skolans egen dag. Rektor och fulla administratörer, de som
-- beslutar, får ett besked i inkorgen (FIXED_CLEANINGS_PAUSE, 20270407090000) två gånger, med skolans egen dag som mått:
--
--   AHEAD    från och med 2026-12-25 till och med 2026-12-31: en vecka före, att städningarna pausas från 2027-01-01 om skolan inte har beslutat före dess;
--   STARTED  från och med 2027-01-01 till och med 2027-01-15: att de är pausade sedan 2027-01-01, och att skolan bestämmer under Dataskydd.
--
-- Bara för en skola som inte har beslutat (ingen rad i FixedCleaningSettings): en skola som har valt, Kör eller Pausa, har inget att bli sagd. Beskedet säger vilket av de
-- två det är och datumet, aldrig en siffra, en person eller ett namn; sidan har det som hålls kvar (app.fixed_cleanings_waiting).
--
-- VARFÖR FÖNSTER OCH INGEN LISTA. Ett besked som skrivs en gång per person och fas kräver ett minne av att det skrevs. Notiser gallras tidigast efter en månad (MIN_MONTHS) och fönstret är
-- femton dagar, så en notis som redan finns är minnet: ingen ny tabell, och ingen administratör får samma besked två gånger. Efter fönstret skrivs inget mer; en administratör som tillkommer
-- senare, och en skola som läggs upp senare, ser pausen på sidan, som säger att de pausades automatiskt från 2027-01-01.
--
-- VAD SOM SKRIVS OCH TILL VEM. En rad i Notifications för varje aktiv administratör i skolan med profilen REKTOR eller FULL som inte har fått just den fasen, i en sats, under ett
-- rådgivande lås per skola (jobbet körs av en instans, men två kan finnas under en driftsättning). Vilka som får det är de som kan besluta: app.admin_profile_decides, som app.current_user_decides och
-- politiken på FixedCleaningSettings frågar (REKTOR och FULL). Adressen följer med tillbaka så att e-post och push kan gå efter commit, som för rapporteringsgraden.
--
-- DÖRRARNA. app.fixed_cleanings_notice_at(uuid, timestamptz) och app.fixed_cleanings_notice_schools_at(timestamptz) tar ett ögonblick så att provet kan pröva fönstrens kanter i flera
-- tidszoner utan att flytta en klocka, och körs av ingen API-roll. Jobbets dörrar är app.fixed_cleanings_notice_schools() och app.fixed_cleanings_notify(uuid), som frågar klockan själva och är
-- jobbets: de nekar (FC403) en session med någon inloggning (claims), en person eller inte, som alla jobbets dörrar (20270224090000).
-- Inget lås på någon tabell, ingen rad ändras, och inga andra funktioner ersätts.

-- Vilken fas skolan är i, vid ögonblicket: NULL när skolan har beslutat, eller dagen ligger utanför fönstren. Skolans egen dag, som app.fixed_cleanings_run.
CREATE FUNCTION app.fixed_cleanings_notice_phase(p_school uuid, p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM "FixedCleaningSettings" f WHERE f."schoolId" = p_school) THEN NULL
           WHEN d.day >= DATE '2026-12-25' AND d.day < DATE '2027-01-01' THEN 'AHEAD'
           WHEN d.day >= DATE '2027-01-01' AND d.day <= DATE '2027-01-15' THEN 'STARTED'
         END
    FROM (SELECT (p_at AT TIME ZONE coalesce((SELECT s."timezone" FROM "Schools" s WHERE s."id" = p_school), 'Europe/Stockholm'))::date AS day) d
$$;

COMMENT ON FUNCTION app.fixed_cleanings_notice_phase(uuid, timestamptz) IS
  'P4: which notice about the pause of the fixed cleanings the school is due at the moment: AHEAD (school days 2026-12-25 to 2026-12-31), STARTED (2027-01-01 to 2027-01-15), or NULL (the school has decided, or the day is outside both). No API role runs it.';

CREATE FUNCTION app.fixed_cleanings_notice_schools_at(p_at timestamptz) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT s."id" FROM "Schools" s WHERE app.fixed_cleanings_notice_phase(s."id", p_at) IS NOT NULL ORDER BY s."id"
$$;

COMMENT ON FUNCTION app.fixed_cleanings_notice_schools_at(timestamptz) IS
  'P4: the schools that are due a notice about the pause of the fixed cleanings at the moment (app.fixed_cleanings_notice_phase is not NULL). No API role runs it; the job asks app.fixed_cleanings_notice_schools().';

-- Jobbets dörr: skolorna som är skyldiga ett besked nu. Tom för en session med någon inloggning.
CREATE FUNCTION app.fixed_cleanings_notice_schools() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT s FROM app.fixed_cleanings_notice_schools_at(clock_timestamp()) s
   -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person: den får ingen skola.
   WHERE nullif(current_setting('request.jwt.claims', true), '') IS NULL
     AND nullif(current_setting('request.jwt.claim.sub', true), '') IS NULL
$$;

COMMENT ON FUNCTION app.fixed_cleanings_notice_schools() IS
  'P4: the job''s door: the schools due a notice about the pause of the fixed cleanings now. Empty for a session with any login (claims), a person or not.';

-- Kärnan: skriver beskedet för en skola vid ett ögonblick och ger tillbaka raderna med adresserna, så att e-post och push kan gå efter commit.
CREATE FUNCTION app.fixed_cleanings_notice_at(p_school uuid, p_at timestamptz)
RETURNS TABLE (notification_id uuid, user_id uuid, email text, meta jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
#variable_conflict use_column
DECLARE
  phase text;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'FIXED_CLEANINGS_NOTICE_IS_THE_JOBS' USING ERRCODE = 'FC403';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Schools" s WHERE s."id" = p_school) THEN
    RAISE EXCEPTION 'FIXED_CLEANINGS_NOTICE_NO_SCHOOL' USING ERRCODE = 'FC404';
  END IF;
  -- Ett lås per skola, och fasen frågas efter det: en skola som hann besluta medan vi väntade ska inte sägas att den inte har gjort det.
  PERFORM pg_advisory_xact_lock(hashtextextended('fixed-cleanings-notice:' || p_school::text, 0));
  phase := app.fixed_cleanings_notice_phase(p_school, p_at);
  IF phase IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH recipients AS MATERIALIZED (
    SELECT u."id", u."email"
      FROM "Users" u
     WHERE u."schoolId" = p_school AND u."role" = 'SCHOOL_ADMIN' AND u."isActive" AND app.admin_profile_decides(u."adminProfile")
       AND NOT EXISTS (SELECT 1 FROM "Notifications" n
                        WHERE n."userId" = u."id" AND n."schoolId" = p_school
                          AND n."type" = 'FIXED_CLEANINGS_PAUSE' AND n."meta" ->> 'phase' = phase)
  ),
  written AS (
    INSERT INTO "Notifications" ("schoolId", "userId", "type", "meta")
    SELECT p_school, r."id", 'FIXED_CLEANINGS_PAUSE', jsonb_build_object('phase', phase, 'pausedFrom', '2027-01-01')
      FROM recipients r
    RETURNING "id", "userId", "meta"
  )
  SELECT w."id", w."userId", rc."email", w."meta"
    FROM written w JOIN recipients rc ON rc."id" = w."userId";
END
$$;

COMMENT ON FUNCTION app.fixed_cleanings_notice_at(uuid, timestamptz) IS
  'P4: writes the notice about the pause of the fixed cleanings for a school at a moment: one Notifications row for each active rektor and full administrator that has not had that phase, and returns the rows with the addresses. Nothing for a school that has decided or on a day outside the windows. Refused (FC403) to a session with any login (claims). No API role runs it; the job asks app.fixed_cleanings_notify(uuid).';

-- Jobbets dörr: skriver beskedet för en skola nu.
CREATE FUNCTION app.fixed_cleanings_notify(p_school uuid)
RETURNS TABLE (notification_id uuid, user_id uuid, email text, meta jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT * FROM app.fixed_cleanings_notice_at(p_school, clock_timestamp())
$$;

COMMENT ON FUNCTION app.fixed_cleanings_notify(uuid) IS
  'P4: the job''s door: app.fixed_cleanings_notice_at for the school and the moment now. Refused (FC403) to a session with any login (claims), a person or not.';

-- Ägarens: ingen API-roll kör kärnan eller dess hjälpare; jobbets två dörrar kör bara app_authenticated.
DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_phase(uuid, timestamptz) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_schools_at(timestamptz) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_schools() FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_at(uuid, timestamptz) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.fixed_cleanings_notify(uuid) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_phase(uuid, timestamptz) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_schools_at(timestamptz) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_schools() FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_notice_at(uuid, timestamptz) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.fixed_cleanings_notify(uuid) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.fixed_cleanings_notice_schools() TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.fixed_cleanings_notify(uuid) TO "app_authenticated";
  END IF;
END
$$;
