-- Skolans dag i tre funktioner, och inte databasens (W-E9c, omgång 19).
--
-- Tre funktioner läste dagens datum med `current_date`, som är sessionens dag: i API:ets transaktioner är den UTC sedan W-E9b (varje dörr sätter zonen), så mellan midnatt och klockan 01
-- (vintertid) eller 02 (sommartid) svensk tid är det gårdagens datum. Funktionerna svarar om skolans dag och ska räkna den på skolans egen klocka, som `app.school_today()` gör för
-- lärarnas egen frånvaro:
--
--   app.class_teacher_room_is_lent_in(p_school, p_room)   en sal är utlånad om ett lån inte har tagit slut: `endDate >= idag`. Idag är den frågande skolans dag.
--   app.ss12000_year_is_emitted(p_year)                   ett läsår lämnas ut om det är aktivt eller började före det aktiva läsåret, och annars före morgondagen: skolans morgondag.
--   app.ss12000_v_attendance_years()                      samma regel, räknad före en ändring av ett läsår (triggern), och skolans är den som läsåret hör till.
--
-- `app.school_today()` räknar skolan ur sessionens claims, och funktionerna har skolan som argument eller som radens skola (triggern körs också av nyckelns och synkens roller), så de får en
-- hjälp som tar skolan: app.school_date_at(skola, ögonblick) och app.school_today_of(skola). Det första tar ett ögonblick så att ett prov kan pröva zonerna utan att flytta en klocka (som
-- app.fixed_cleanings_notice_at, 20270407090100), det andra är `now()`.
--
-- EN SKOLA MED EN ZON SOM DATABASEN INTE KÄNNER. Schools.timezone har ingen CHECK, och `AT TIME ZONE` kastar för ett namn som inte är en zon. `current_date` kastade aldrig, och triggern körs
-- av varje ändring av ett läsår: ett kast där hade stoppat en ändring som gick igenom förut. Hjälpen svarar därför med Europe/Stockholm för en skola som saknar zon, saknas eller har en zon
-- som inte finns, som app.school_today() gör för de två första.
--
-- Inga rader ändras. Funktionerna är samma som förut utom dagen, så ingen migrering av data behövs; de tre byts med CREATE OR REPLACE och behåller sina rättigheter.

CREATE FUNCTION app.school_date_at(p_school uuid, p_at timestamptz) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  zone text;
BEGIN
  SELECT s."timezone" INTO zone FROM "Schools" s WHERE s."id" = p_school;
  BEGIN
    RETURN (p_at AT TIME ZONE coalesce(zone, 'Europe/Stockholm'))::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    RETURN (p_at AT TIME ZONE 'Europe/Stockholm')::date;
  END;
END
$$;

-- Skolans dag nu. Ett eget plpgsql-steg och inte ett SQL-omslag runt app.school_date_at: ett omslag med SECURITY DEFINER och SET search_path kan inte infogas och kostar ett eget funktionsanrop (cirka 6 us),
-- och app.ss12000_year_is_emitted anropas en gång per rad som en SS12000-trigger rör i en skola utan aktivt läsår (20 000 borttagna lektioner: 20 000 anrop). Skolan med den zon som alla skolor har
-- (Europe/Stockholm) tas därför här utan ett andra anrop; en annan zon, en zon databasen inte känner och en skola som saknas går genom app.school_date_at, som är regeln för dem.
CREATE FUNCTION app.school_today_of(p_school uuid) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  zone text;
BEGIN
  SELECT s."timezone" INTO zone FROM "Schools" s WHERE s."id" = p_school;
  IF zone = 'Europe/Stockholm' THEN
    RETURN (now() AT TIME ZONE 'Europe/Stockholm')::date;
  END IF;
  RETURN app.school_date_at(p_school, now());
END
$$;

COMMENT ON FUNCTION app.school_date_at(uuid, timestamptz) IS
  'The date at an instant on a school''s clock (its timezone; Europe/Stockholm for a school with none, an unknown one or a zone the database does not know). Internal: the functions that ask about the school''s day call it.';
COMMENT ON FUNCTION app.school_today_of(uuid) IS
  'Today on a school''s clock. Internal: app.school_today() is the caller''s school''s, this is the school given.';

DO $$
DECLARE r text;
BEGIN
  REVOKE ALL ON FUNCTION app.school_date_at(uuid, timestamptz) FROM PUBLIC;
  REVOKE ALL ON FUNCTION app.school_today_of(uuid) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.school_date_at(uuid, timestamptz) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.school_today_of(uuid) FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- Är salen utlånad? (20270128090000, en klasslärare utses): en rad som inte har tagit slut på den frågande skolans dag.
CREATE OR REPLACE FUNCTION app.class_teacher_room_is_lent_in(p_school uuid, p_room uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1 FROM "RoomLoans" l
     WHERE l."status" IN ('PENDING', 'APPROVED')
       AND l."endedAt" IS NULL
       AND l."endDate" >= (SELECT app.school_today_of(p_school))
       AND ((l."roomId" = p_room AND l."ownerSchoolId" = p_school)
         OR (l."localRoomId" = p_room AND l."borrowerSchoolId" = p_school))
  )
$$;

-- Lämnas läsåret ut? (20261014130000, en konsument kan prenumerera): aktivt, eller före det aktiva läsåret, och annars före skolans morgondag.
CREATE OR REPLACE FUNCTION app.ss12000_year_is_emitted(p_year uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1 FROM "AcademicYears" y
     WHERE y."id" = p_year
       AND (y."isActive" OR y."startDate" < coalesce(
             (SELECT a."startDate" FROM "AcademicYears" a WHERE a."schoolId" = y."schoolId" AND a."isActive"),
             app.school_today_of(y."schoolId") + 1)))
$$;

-- Triggern som säger att närvaron i läsår som börjat lämnas ut (20270321090000): samma regel före en ändring av ett läsår, på skolans dag.
CREATE OR REPLACE FUNCTION app.ss12000_v_attendance_years()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  was uuid[];
  now_emitted uuid[];
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."isActive" AS "n_isActive",
             n."startDate" AS "n_startDate", o."isActive" AS "o_isActive", o."startDate" AS "o_startDate"
        FROM n FULL JOIN o ON o."id" = n."id")
    SELECT DISTINCT n."schoolId" s
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive",
                              pair."n_startDate" AS "startDate"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
      CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive", pair."o_startDate" AS "startDate") o
     WHERE (n."isActive", n."startDate") IS DISTINCT FROM (o."isActive", o."startDate")
  LOOP
    CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
    WITH before AS (
      SELECT y."id",
             coalesce(o."isActive", y."isActive") AS active,
             coalesce(o."startDate", y."startDate") AS start
        FROM "AcademicYears" y
        LEFT JOIN o ON o."id" = y."id"
       WHERE y."schoolId" = r.s
    )
    SELECT coalesce(array_agg(b."id"), ARRAY[]::uuid[]) INTO was
      FROM before b
     WHERE b.active
        OR b.start < coalesce((SELECT a.start FROM before a WHERE a.active LIMIT 1), app.school_today_of(r.s) + 1);
    now_emitted := app.ss12000_emitted_years(r.s);
    CONTINUE WHEN now_emitted <@ was;
    PERFORM app.ss12000_bump(r.s, 'Attendance', app.ss12000_attendance_emitted(r.s, ARRAY(
      SELECT a."id" FROM "AttendanceRecords" a
        JOIN "CalendarLessons" l ON l."id" = a."calendarLessonId"
        JOIN "StudentGroups" g ON g."id" = l."studentGroupId"
       WHERE a."schoolId" = r.s
         AND g."academicYearId" = ANY (now_emitted)
         AND NOT g."academicYearId" = ANY (was))));
  END LOOP;
  RETURN NULL;
END
$function$;
