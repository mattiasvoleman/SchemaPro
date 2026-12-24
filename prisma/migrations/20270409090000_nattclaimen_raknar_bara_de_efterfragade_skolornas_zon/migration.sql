-- Nattclaimen räknar bara de efterfrågade skolornas zon, en skolas zon har en regel, och en zon som inte är någon skrivs inte längre (P4c, omgång 19).
--
-- app.job_claim_nightly är claimen som varje nattjobb delar (gallring, rapporteringsgraden, beskedet om pausen, frånvarobevakningen, köksbrevet). Den räknade `AT TIME ZONE s."timezone"` för
-- varje skola i tabellen och inte bara för dem frågan nämner: plpgsql planerar en sats för sina argument de fem första gångerna en uppkoppling kör den och behåller sedan, om det inte är dyrare, en
-- generell plan, där filtret på listan av id (längden okänd) hamnar efter zonen. Schools.timezone hade ingen kontroll, så en skola någonstans med en zon som inte var någon fällde från det sjätte
-- anropet claimen för varje skola, i varje nattjobb (`22023`, time zone "…" not recognized). Fyra listor läste dessutom zonen för varje skola de listar (rapporteringsgraden, köksbrevet,
-- SS12000-hämtningen och påminnelsen om samtycke till ledighet), och en sådan skola med den funktionen på fällde jobbet för alla.
--
-- ## En regel för att läsa (app.is_school_zone, app.school_zone)
-- Ett namn av formen Område/Stad, eller UTC, som databasen känner läses som det står. Allt annat läses som Europe/Stockholm: i claimen, i app.school_date_at (och därmed app.school_today_of), i de
-- fyra listorna, i gallringens steg per skola (app.gallring_today, app.gallring_due, app.gallring_held, app.gallring_login_failed) och i API:ts todayInZone, som svarar likadant. En skola med ett
-- sådant värde claimas och behandlas alltså på Stockholms klocka och hoppas inte över. Förut tog databasen också POSIX-former och förkortningar (`+01`, `UTC+3`, `CET`), och läste `+01` omvänt mot
-- hur Node läser det.
--
-- ## En regel för att skriva (app.school_zone_can_be_written, triggern Schools_timezone_can_be_written)
-- En skolas zon skrivs bara som UTC eller ett Område/Stad-namn (inte Etc/, posix/ eller right/) stavat exakt som pg_timezone_names har det. Triggern på Schools nekar allt annat vid INSERT, och vid
-- UPDATE av timezone när värdet ändras (`TZ400`, SCHOOL_TIMEZONE_UNKNOWN). En rad som inte ändras nekas aldrig. `npm run operator:new-school` frågar samma funktion. Befintliga rader räknas först:
-- finns det en som triggern skulle neka stoppar migrationen med antalet, och inget ändras (produktionen har bara Europe/Stockholm).
--
-- Claimens och listornas namn, argument, RETURNS, flyktighet, SECURITY DEFINER, search_path, rättigheter och vakter är desamma (CREATE OR REPLACE behåller ägare och ACL). app.school_today()
-- (inloggningens skola), app.fixed_cleanings_notice_phase (som har en egen regel: hoppar över och loggar) och andra frågor i en inloggnings egen skola rörs inte; triggern hindrar nya fel dit.
--
-- md5(prosrc) före och efter (före = main när det här skrevs):
--
--   funktion                          före                               efter
--   app.job_claim_nightly             5332d1b162b9d57b3ddb58170dc52047   3bce1b77bd68c04e534096785ca46880
--   app.school_date_at                9e3263e83453b9ae3d95c3310d981cc4   f10cfb5cc215738d0caf2b104a63dcc6
--   app.reporting_schools             bd505c0aab88a4a2db25643067bd7529   988621a4eb999f684c62b1289a044957
--   app.meal_letter_schools           d30fffeb44fbaa9ac84ffcca38145914   6d36f8c4bf99b2c415fbd84f4404582c
--   app.ss12000_due_sources           9495a294971450b17d3f76c2370b1b0c   b833f95cc6cc490bdd0d8c23febc672a
--   app.leave_consent_pass            59828a9cbd981ccb606ea344a21de959   ec64b59b669a93c0a1775743e67ea78e
--   app.gallring_today                3b30cb7c4e66928f7886a3430eeeede0   02c68b979d4d7548c1e1198cef4c4279
--   app.gallring_due                  9581d0360a19741db05f1fa7e609207f   72b4bac63bc261106a70672ce4ce309c
--   app.gallring_held                 8c9980489b83b4d0024842c06db09c26   cbbef5ff6f3993ff9f41bfcb41d5b3c5
--   app.gallring_login_failed         b3ae44733918e83f1803db96e5ae3e86   9a87d8cf67abdb9e612340e01bb6d1fa
--
-- Inga rader ändras och inga tabeller skrivs om (triggern tar ett kort SHARE ROW EXCLUSIVE på Schools). Körs i produktionen före merge, och den gamla koden går mot den nya databasen som förut.

CREATE FUNCTION app.is_school_zone(p_zone text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = "public", "pg_temp" AS $$
BEGIN
  -- Bara namnets former: bokstäver och understreck (och bindestreck inuti ett ord) i varje led, och siffror och tecken bara i Etc/GMT±N. Postgres tar annars också `Foo/+1`, `UTC/+3` och
  -- `Europe/Stockholm+1` som POSIX-zoner med ett fast, omvänt förskjutet tecken, och de ska läsas som Europe/Stockholm.
  IF p_zone IS NULL OR p_zone !~* '^(utc|etc/gmt(0|[+-]0|\+([1-9]|1[0-2])|-([1-9]|1[0-4]))|[a-z_]+(-[a-z_]+)*(/[a-z_]+(-[a-z_]+)*)+)$' THEN
    RETURN false;
  END IF;
  PERFORM now() AT TIME ZONE p_zone;
  RETURN true;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN false;
END
$$;

CREATE FUNCTION app.school_zone(p_zone text) RETURNS text
LANGUAGE sql STABLE SET search_path = "public", "pg_temp" AS $$
  SELECT CASE WHEN app.is_school_zone(p_zone) THEN p_zone ELSE 'Europe/Stockholm' END
$$;

CREATE FUNCTION app.school_zone_can_be_written(p_zone text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = "public", "pg_temp" AS $$
BEGIN
  -- Den zon som alla skolor har: utan att läsa listan, som räknas om ur tidszonsfilerna vid varje fråga.
  IF p_zone = 'Europe/Stockholm' THEN
    RETURN true;
  END IF;
  IF p_zone IS NULL OR NOT (p_zone = 'UTC' OR (p_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)+$' AND p_zone !~* '^(etc|posix|right)/')) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_zone);
END
$$;

COMMENT ON FUNCTION app.is_school_zone(text) IS
  'Whether a stored value is read as itself: an Area/City name (or UTC) that AT TIME ZONE takes. Internal.';
COMMENT ON FUNCTION app.school_zone(text) IS
  'The zone a school''s stored value is read as: the value, or Europe/Stockholm for one that is no zone name. Internal: the database''s job lists, claim, gallring steps and school dates read it; the API''s todayInZone answers alike.';
COMMENT ON FUNCTION app.school_zone_can_be_written(text) IS
  'Whether a school''s zone may be written as this value: UTC or an Area/City name (not Etc/, posix/ or right/) spelt as pg_timezone_names spells it. The trigger on Schools and npm run operator:new-school ask it.';

CREATE FUNCTION app.schools_timezone_can_be_written() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW."timezone" IS DISTINCT FROM OLD."timezone") AND NOT app.school_zone_can_be_written(NEW."timezone") THEN
    RAISE EXCEPTION 'SCHOOL_TIMEZONE_UNKNOWN' USING ERRCODE = 'TZ400',
      DETAIL = format('"%s" is not a time zone a school can have: UTC or an Area/City name spelt as pg_timezone_names spells it, for example Europe/Stockholm.', NEW."timezone");
  END IF;
  RETURN NULL;
END
$$;

DO $$
DECLARE r text; f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.is_school_zone(text)', 'app.school_zone(text)', 'app.school_zone_can_be_written(text)', 'app.schools_timezone_can_be_written()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END IF;
    END LOOP;
  END LOOP;
END
$$;

-- Befintliga rader, före dörren: en skola vars zon triggern skulle neka stoppar migrationen, med antalet och inget namn.
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM "Schools" WHERE NOT app.school_zone_can_be_written("timezone");
  IF n > 0 THEN
    RAISE EXCEPTION 'SCHOOL_TIMEZONES_NOT_WRITABLE: % school(s) have a timezone the new trigger would refuse. Set an Area/City name (for example Europe/Stockholm) before this migration.', n;
  END IF;
END
$$;

-- AFTER, så att radsäkerheten har svarat först: en som inte får ändra skolan får det nejet, inte det här.
-- Triggern tar SHARE ROW EXCLUSIVE på Schools. Fås inte låset på 5 s stoppar migrationen, med ingenting ändrat, hellre än att ställa varje skrivning av en skola i kö bakom sig (som 20270402090000,
-- 20270403090000 och 20270406090000 gör).
SELECT set_config('lock_timeout', '5s', true);
CREATE TRIGGER "Schools_timezone_can_be_written"
  AFTER INSERT OR UPDATE OF "timezone" ON "Schools"
  FOR EACH ROW EXECUTE FUNCTION app.schools_timezone_can_be_written();

CREATE OR REPLACE FUNCTION app.school_date_at(p_school uuid, p_at timestamptz) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  zone text;
BEGIN
  SELECT s."timezone" INTO zone FROM "Schools" s WHERE s."id" = p_school;
  RETURN (p_at AT TIME ZONE app.school_zone(zone))::date;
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
    SELECT s."id", app.school_zone(s."timezone") AS zone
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

-- De fyra listorna och gallringens steg per skola (P4c). Kropparna är de förras; bara zonuttrycket är nytt (app.school_zone).

CREATE OR REPLACE FUNCTION app.reporting_schools()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT s."id" FROM "Schools" s
   -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person: den får ingen skola.
   WHERE nullif(current_setting('request.jwt.claims', true), '') IS NULL
     AND nullif(current_setting('request.jwt.claim.sub', true), '') IS NULL
     AND EXISTS (SELECT 1 FROM "CalendarLessons" cl
                  WHERE cl."schoolId" = s."id"
                    AND cl."date" >= (clock_timestamp() AT TIME ZONE app.school_zone(s."timezone"))::date - 90)
   ORDER BY s."id"
$function$;

CREATE OR REPLACE FUNCTION app.meal_letter_schools(p_at timestamp with time zone, p_grace_minutes integer)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET jit TO 'off'
AS $function$
  WITH local AS (
    SELECT k."schoolId" AS school_id,
           (p_at AT TIME ZONE app.school_zone(s."timezone")) AS now_local,
           ((p_at AT TIME ZONE app.school_zone(s."timezone"))::date + k."cutoffTime") AS cutoff_local
      FROM "KitchenSettings" k
      JOIN "Schools" s ON s."id" = k."schoolId"
     WHERE k."letterEnabled" AND k."cutoffTime" IS NOT NULL AND k."kitchenEmail" IS NOT NULL
  )
  SELECT l.school_id
    FROM local l
   -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person: den får ingen skola.
   WHERE nullif(current_setting('request.jwt.claims', true), '') IS NULL
     AND nullif(current_setting('request.jwt.claim.sub', true), '') IS NULL
     AND l.now_local >= l.cutoff_local
     AND l.now_local < l.cutoff_local + make_interval(mins => greatest(p_grace_minutes, 0))
     AND EXISTS (SELECT 1 FROM "CalendarLunches" cl
                  WHERE cl."schoolId" = l.school_id AND cl."date" = l.now_local::date)
   ORDER BY l.school_id
$function$;

CREATE OR REPLACE FUNCTION app.ss12000_due_sources(p_limit integer, p_now timestamp with time zone DEFAULT now())
 RETURNS TABLE(source_id uuid, school_id uuid, full_due boolean, local_date date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'SS12000_SCHEDULER_IS_THE_JOBS' USING ERRCODE = 'SS403';
  END IF;
  RETURN QUERY
  WITH due AS (
    SELECT s."id", (p_now AT TIME ZONE app.school_zone(sc."timezone"))::date AS today
      FROM "Ss12000Sources" s
      JOIN "Schools" sc ON sc."id" = s."schoolId"
     WHERE s."enabled" AND s."scheduleEnabled"
       AND cardinality(s."organisationIds") > 0
       AND extract(hour FROM (p_now AT TIME ZONE app.school_zone(sc."timezone"))) >= s."scheduleHourLocal"
       AND (s."lastScheduledLocalDate" IS NULL
            OR s."lastScheduledLocalDate" < (p_now AT TIME ZONE app.school_zone(sc."timezone"))::date)
     ORDER BY s."lastScheduledLocalDate" NULLS FIRST, s."id"
     LIMIT greatest(least(p_limit, 50), 0)
       FOR UPDATE OF s SKIP LOCKED
  )
  UPDATE "Ss12000Sources" s
     SET "schedulerClaimedAt" = p_now, "lastScheduledLocalDate" = due.today
    FROM due
   WHERE s."id" = due."id"
  RETURNING s."id", s."schoolId",
            (s."lastFullAt" IS NULL OR s."modifiedCursor" IS NULL OR s."incrementalUnsupported"
             OR s."lastFullAt" < p_now - make_interval(days => s."fullEveryDays")),
            due.today;
END
$function$;

CREATE OR REPLACE FUNCTION app.leave_consent_pass(p_limit integer DEFAULT 200)
 RETURNS TABLE("notificationId" uuid, "userId" uuid, email text, type text, meta jsonb, "schoolId" uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  school uuid;
BEGIN
  -- Leveransens dörr sätter inga claims; varje inloggning gör det, också en som inte är en person (huvudmannens
  -- läsare, en kommunadministratör). Vakten frågar efter det dörren är, ingen inloggning alls (som Kvittens tre
  -- dörrar sedan 20270202090000): tom sträng räknas som ingenting, för en poolad anslutning läser inställningarna som ''.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    WITH due AS (
      SELECT c."leaveRequestId", c."schoolId", c."guardianId", r."studentId", r."startDate", r."endDate"
        FROM "LeaveConsents" c
        JOIN "LeaveRequests" r ON r."id" = c."leaveRequestId" AND r."schoolId" = c."schoolId"
        JOIN "Schools" sc ON sc."id" = c."schoolId"
       WHERE c."consented" IS NULL AND c."remindedAt" IS NULL
         AND r."status" = 'PENDING' AND r."createdAt" <= clock_timestamp() - interval '2 days'
         AND r."endDate" >= (now() AT TIME ZONE app.school_zone(sc."timezone"))::date
         AND app.leave_custody_open(c."guardianId", r."studentId", c."schoolId")
       ORDER BY r."createdAt", c."guardianId"
       LIMIT greatest(p_limit, 0)
         FOR UPDATE OF c SKIP LOCKED
    ),
    marked AS (
      UPDATE "LeaveConsents" c SET "remindedAt" = clock_timestamp()
        FROM due d
       WHERE c."leaveRequestId" = d."leaveRequestId" AND c."schoolId" = d."schoolId" AND c."guardianId" = d."guardianId"
      RETURNING c."leaveRequestId", c."schoolId", c."guardianId"
    ),
    written AS (
      INSERT INTO "Notifications" AS nt ("schoolId", "userId", "type", "meta")
      SELECT d."schoolId", d."guardianId", 'LEAVE_CONSENT_REMINDER',
             jsonb_build_object(
               'leaveRequestId', d."leaveRequestId",
               'studentName', s."firstName" || ' ' || s."lastName",
               'startDate', d."startDate"::text,
               'endDate', d."endDate"::text)
        FROM due d
        JOIN marked m ON m."leaveRequestId" = d."leaveRequestId" AND m."schoolId" = d."schoolId" AND m."guardianId" = d."guardianId"
        JOIN "Users" s ON s."id" = d."studentId" AND s."schoolId" = d."schoolId"
      RETURNING nt."id", nt."userId", nt."type", nt."meta", nt."schoolId"
    )
    SELECT w."id", w."userId", u."email", w."type"::text, w."meta", w."schoolId"
      FROM written w JOIN "Users" u ON u."id" = w."userId";

  FOR school IN
    SELECT DISTINCT r."schoolId" FROM "LeaveRequests" r
     WHERE r."consentRequired" AND r."status" = 'PENDING' AND r."referredAt" IS NULL
     ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtext('leave_tell_mentors'), hashtext(school::text));
    RETURN QUERY
      SELECT t."notificationId", t."userId", t."email", 'LEAVE_REQUESTED'::text, t."meta", school
        FROM app.leave_tell_mentors(school, NULL) t
       ORDER BY t."userId";
  END LOOP;
END
$function$;

CREATE OR REPLACE FUNCTION app.gallring_today(p_school uuid, p_at timestamp with time zone)
 RETURNS date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT (p_at AT TIME ZONE app.school_zone(s."timezone"))::date FROM "Schools" s WHERE s."id" = p_school;
$function$;

CREATE OR REPLACE FUNCTION app.gallring_due(p_school uuid, p_type "RetentionDataType", p_before date, p_today date)
 RETURNS TABLE(tbl text, id uuid)
 LANGUAGE sql
 STABLE
AS $function$
  WITH school AS (
    SELECT s."id", (p_before::timestamp AT TIME ZONE app.school_zone(s."timezone")) AS before_at
      FROM "public"."Schools" s WHERE s."id" = p_school AND p_before IS NOT NULL
  )
  SELECT 'AttendanceRecords', a."id"
    FROM school, "public"."AttendanceRecords" a
    JOIN "public"."CalendarLessons" l ON l."id" = a."calendarLessonId"
   WHERE p_type = 'ATTENDANCE' AND a."schoolId" = school."id" AND l."date" < p_before
  UNION ALL
  -- frånvarobevakning
  SELECT 'AbsenceWatchFindings', w."id"
    FROM school, "public"."AbsenceWatchFindings" w
   WHERE p_type = 'ATTENDANCE' AND w."schoolId" = school."id" AND w."lastSeenOn" < p_before
  UNION ALL
  -- rapporteringsgrad
  SELECT 'TeacherReportingDays', d."id"
    FROM school, "public"."TeacherReportingDays" d
   WHERE p_type = 'ATTENDANCE' AND d."schoolId" = school."id" AND d."day" < p_before
  UNION ALL
  SELECT 'ReportingReminders', r."id"
    FROM school, "public"."ReportingReminders" r
   WHERE p_type = 'ATTENDANCE' AND r."schoolId" = school."id" AND r."lessonDate" < p_before
  UNION ALL
  -- elevens lektion: a move goes with the register of the day it took a pupil out of
  SELECT 'LessonPupilMoves', mv."id"
    FROM school, "public"."LessonPupilMoves" mv
    JOIN "public"."CalendarLessons" l ON l."id" = mv."fromLessonId" AND l."schoolId" = mv."schoolId"
   WHERE p_type = 'ATTENDANCE' AND mv."schoolId" = school."id" AND l."date" < p_before
  UNION ALL
  SELECT 'AbsenceReports', r."id"
    FROM school, "public"."AbsenceReports" r
   WHERE p_type = 'ABSENCE_REPORTS' AND r."schoolId" = school."id" AND r."date" < p_before
  UNION ALL
  SELECT 'LeaveRequests', r."id"
    FROM school, "public"."LeaveRequests" r
   WHERE p_type = 'LEAVE_REQUESTS' AND r."schoolId" = school."id" AND r."endDate" < p_before
  UNION ALL
  SELECT 'Notifications', n."id"
    FROM school, "public"."Notifications" n
   WHERE p_type = 'NOTIFICATIONS' AND n."schoolId" = school."id" AND n."createdAt" < school.before_at
  UNION ALL
  -- kvittens
  SELECT 'AckRequests', k."id"
    FROM school, "public"."AckRequests" k
   WHERE p_type = 'NOTIFICATIONS' AND k."schoolId" = school."id" AND k."createdAt" < school.before_at
  UNION ALL
  -- checklistor: what belongs to a pupil who has left, and the lists that are old and empty
  SELECT 'InstructionProofs', p."id"
    FROM school, "public"."InstructionProofs" p
    JOIN "public"."Users" s ON s."id" = p."studentId" AND s."schoolId" = p."schoolId"
   WHERE p_type = 'CHECKLISTS' AND p."schoolId" = school."id"
     AND NOT s."isActive" AND s."deactivatedAt" < school.before_at
  UNION ALL
  SELECT 'ConsentEntries', e."id"
    FROM school, "public"."ConsentEntries" e
    JOIN "public"."Users" s ON s."id" = e."studentId" AND s."schoolId" = e."schoolId"
   WHERE p_type = 'CHECKLISTS' AND e."schoolId" = school."id"
     AND NOT s."isActive" AND s."deactivatedAt" < school.before_at
  UNION ALL
  SELECT 'ConsentLists', l."id"
    FROM school, "public"."ConsentLists" l
   WHERE p_type = 'CHECKLISTS' AND l."schoolId" = school."id" AND l."createdAt" < school.before_at
     AND NOT EXISTS (SELECT 1 FROM "public"."ConsentEntries" e WHERE e."listId" = l."id" AND e."schoolId" = l."schoolId")
  UNION ALL
  SELECT 'ScheduleChangeLogs', c."id"
    FROM school, "public"."ScheduleChangeLogs" c
   WHERE p_type = 'CHANGE_LOGS' AND c."schoolId" = school."id" AND c."createdAt" < school.before_at
  UNION ALL
  SELECT 'TeacherEmploymentLogs', g."id"
    FROM school, "public"."TeacherEmploymentLogs" g
    JOIN "public"."AcademicYears" y ON y."id" = g."academicYearId" AND y."schoolId" = g."schoolId"
   WHERE p_type = 'CHANGE_LOGS' AND g."schoolId" = school."id" AND y."endDate" < p_before
  UNION ALL
  SELECT 'GuardianStudentHistory', h."id"
    FROM school, "public"."GuardianStudentHistory" h
   WHERE p_type = 'CHANGE_LOGS' AND h."schoolId" = school."id" AND h."unlinkedAt" < school.before_at
  UNION ALL
  -- skyddad identitet
  SELECT 'PersonProtectionEvents', e."id"
    FROM school, "public"."PersonProtectionEvents" e
   WHERE p_type = 'CHANGE_LOGS' AND e."schoolId" = school."id" AND e."at" < school.before_at
  UNION ALL
  SELECT 'TeacherAbsences', t."id"
    FROM school, "public"."TeacherAbsences" t
   WHERE p_type = 'ABSENCE_REASONS' AND t."schoolId" = school."id" AND t."reasonId" IS NOT NULL
     AND t."endsAt" < school.before_at
  UNION ALL
  -- läslogg
  SELECT 'PersonalDataAccess', p."id"
    FROM school, "public"."PersonalDataAccess" p
   WHERE p_type = 'ACCESS_LOG' AND p."schoolId" = school."id" AND p."at" < school.before_at
  UNION ALL
  -- vikarieförfrågningar
  SELECT 'CoverRequests', q."id"
    FROM school, "public"."CoverRequests" q
   WHERE p_type = 'COVER_REQUESTS' AND q."schoolId" = school."id"
     AND ((q."status" <> 'OPEN' AND q."closedAt" < school.before_at)
          OR (q."status" = 'OPEN' AND q."expiresAt" < school.before_at))
  UNION ALL
  SELECT 'CoverConfirmations', c."id"
    FROM school, "public"."CoverConfirmations" c
   WHERE p_type = 'COVER_REQUESTS' AND c."schoolId" = school."id" AND c."confirmedAt" < school.before_at
  UNION ALL
  -- extern bokning: a series that has ended, or was cancelled, longer ago than the school's time
  SELECT 'ExternalBookings', x."id"
    FROM school, "public"."ExternalBookings" x
   WHERE p_type = 'EXTERNAL_BOOKINGS' AND x."schoolId" = school."id"
     AND (x."endDate" < p_before OR x."cancelledAt" < school.before_at)
  UNION ALL
  -- krisläge
  SELECT 'CrisisAlarms', k."id"
    FROM school, "public"."CrisisAlarms" k
   WHERE k."schoolId" = school."id" AND k."endedAt" < school.before_at
     AND ((p_type = 'CRISIS_DRILLS' AND k."mode" = 'DRILL')
          OR (p_type = 'CRISIS_ALARMS' AND k."mode" = 'LIVE'))
  UNION ALL
  SELECT 'Users', u."id"
    FROM school, "public"."Users" u
   WHERE p_type = 'DEPARTED_PEOPLE' AND u."schoolId" = school."id"
     AND NOT u."isActive" AND u."pseudonymisedAt" IS NULL
     AND u."deactivatedAt" < school.before_at
     AND NOT app.gallring_held_for_scb(u."id", u."schoolId", p_today);
$function$;

CREATE OR REPLACE FUNCTION app.gallring_held(p_school uuid, p_before date, p_today date)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT count(*)
    FROM "Users" u, "Schools" s
   WHERE s."id" = p_school AND u."schoolId" = s."id" AND p_before IS NOT NULL
     AND NOT u."isActive" AND u."pseudonymisedAt" IS NULL
     AND u."deactivatedAt" < (p_before::timestamp AT TIME ZONE app.school_zone(s."timezone"))
     AND app.gallring_held_for_scb(u."id", u."schoolId", p_today);
$function$;

CREATE OR REPLACE FUNCTION app.gallring_login_failed(p_run uuid, p_user uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r "GallringRuns";
  today date;
  tz text;
  deactivated date;
  f "GallringLoginFailures";
  kept boolean;
  n integer;
BEGIN
  -- Jobbets dörr sätter inga claims; varje inloggning gör det, också en som inte är en person.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'GALLRING_IS_THE_JOBS' USING ERRCODE = 'GL403';
  END IF;
  SELECT * INTO r FROM "GallringRuns" WHERE "id" = p_run AND "status" = 'RUNNING';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GALLRING_RUN_NOT_RUNNING' USING ERRCODE = 'GL404';
  END IF;
  today := app.gallring_today(r."schoolId", r."startedAt");
  -- A departed person's, in the run's school, only; the row is locked so that two tries of one night count once.
  SELECT app.school_zone(sc."timezone"), (u."deactivatedAt" AT TIME ZONE app.school_zone(sc."timezone"))::date INTO tz, deactivated
    FROM "Users" u JOIN "Schools" sc ON sc."id" = u."schoolId"
   WHERE u."id" = p_user AND u."schoolId" = r."schoolId" AND u."isActive" = false
     FOR NO KEY UPDATE OF u;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  SELECT * INTO f FROM "GallringLoginFailures" WHERE "userId" = p_user AND "schoolId" = r."schoolId";
  -- A memory from before the person's latest deactivation is another departure's, and starts again.
  kept := FOUND AND (deactivated IS NULL OR f."lastFailedOn" >= deactivated);
  -- One night is one failure, however many times the night was tried (a school's night that is taken again).
  n := CASE
         WHEN NOT kept THEN 1
         WHEN f."lastFailedOn" = today THEN f."failures"
         ELSE least(f."failures" + 1, 1000)
       END;
  INSERT INTO "GallringLoginFailures" ("userId", "schoolId", "failures", "lastFailedOn", "parkedOn")
  VALUES (p_user, r."schoolId", n, today,
          -- Seven nights park it (the day it was parked is kept).
          CASE WHEN n >= 7 THEN CASE WHEN kept THEN COALESCE(f."parkedOn", today) ELSE today END END)
  ON CONFLICT ("userId") DO UPDATE SET
         "failures" = EXCLUDED."failures",
         "lastFailedOn" = EXCLUDED."lastFailedOn",
         "parkedOn" = EXCLUDED."parkedOn";
  RETURN n;
END
$function$;
