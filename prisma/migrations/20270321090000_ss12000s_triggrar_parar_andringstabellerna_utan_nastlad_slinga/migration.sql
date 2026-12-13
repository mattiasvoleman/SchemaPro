-- SS12000:s statements-triggrar läser ändringstabellerna en gång, inte en gång per rad (E9, SS12000:s triggrar).
--
-- De 25 triggerfunktionerna som parar ändringstabellernas rader före och efter en UPDATE (`FROM n JOIN o ON o."id" = n."id"`, 37 satser) fick förr en NÄSTLAD SLINGA som sökte igenom `o`
-- en gång för varje rad i `n`: en skrivning på N rader kostade N² jämförelser. 13 020 lektioner (tolv klasser) är 169 miljoner jämförelser, 33,6 s för en enda sats i app.ss12000_v_attendance_lessons
-- och 52 s för hela UPDATE.
--
-- Varför: ändringstabellens radantal (`enrtuples`) läses när satsen i triggerfunktionen första gången ANALYSERAS i anslutningen och sitter sedan i den sparade frågan (både den anpassade och den
-- generiska planen planeras med det), så en anslutning vars första skrivning rörde EN rad planerar `n JOIN o` som en nästlad slinga (`Named Tuplestore Scan … rows=1`) för resten av sin
-- livstid, och nästa stora skrivning i samma anslutning rescannar `o` en gång per rad. (En anslutning vars första skrivning var stor får en hashjoin: det är ordningen i anslutningen, inte
-- radantalet, som avgör, och därför syns det bara i en pool.) Det är samma slag av fel som L-1 (en plan sparad i anslutningen), men här hjälper inte `DISCARD PLANS` annat än till nästa gång.
--
-- Rättelsen skriver om jämförelsen så att planeraren inte KAN välja en nästlad slinga, vad den än tror om storleken: paret tas i en MATERIALIZED-CTE som är en FULL JOIN av `n` och `o` på id
-- (en full join kan bara bli en hash- eller en mergejoin, aldrig en nästlad slinga), och att raden finns i båda filtreras utanför CTE:n (inuti den skulle planeraren göra om full joinen till en inre
-- join). Satsens alias (`n` och `o`, eller `x` och `y`) blir två LATERAL-delfrågor över CTE:n med de kolumner satsen läser, så resten av varje sats (WHERE, GROUP BY, urvalslistan) är SAMMA TEXT som förut.
-- Funktionernas övriga kropp är orörd (kontrolleras av scripts/test/probe-ss12000-par.ts). Raderna i en grupp kommer i en annan ordning än förr (array_agg utan ORDER BY hade ingen ordning),
-- vilket inget i funktionerna beror på: de skickar id:na vidare som mängder.
--
-- Bara funktionskropparna byts (CREATE OR REPLACE bevarar ägare, SECURITY DEFINER, search_path och rättigheter). Ingen tabell, kolumn, trigger eller index rörs och inget lås tas på någon tabell: en
-- samtidig skrivare ser, för varje sats, antingen den gamla eller den nya kroppen (inte en av dem genom hela sin transaktion: en funktion läses vid varje anrop, och ändringen syns från
-- och med den första sats som börjar efter commit). Spärren i början kräver att varje funktions kropp är exakt den som stod före (md5 av pg_proc.prosrc), så att en annan
-- migrering som ändrat en av dem inte skrivs över i tysthet; stämmer den inte får migreringen felet och inget ändras.
--
-- app.ss12000_v_attendance_years har kvar en LEFT JOIN av `o` mot en skolas egna läsår (några få rader): den är begränsad av antalet läsår en skola har, inte av skrivningens storlek.
--
-- Mätt (Postgres 17 och 16, jit av, en skola med 65 100 lektioner, en anslutning vars första skrivningar var en rad): satsen i app.ss12000_v_attendance_lessons vid 3 000 rader 9 304 ms (8 997 000 rader bort-
-- filtrerade av join-villkoret) före och 86 ms efter; de två CalendarLessons-triggrarna vid 13 020 rader 34 s före och 3,5 s efter (PG 17, relpages 0 och reltuples 0), 74 s och 3,8 s (PG 16), och
-- 30 s och 2,2 s vid reltuples -1; i en anslutning vars första skrivning var stor är de lika (3,6 s och 2,9 s). Småskrivningar (1, 10 och 100 rader) läser lika många block före och efter och tar lika lång tid
-- inom bruset. Se docs/DEPLOYMENT.md §48.

-- Spärren: en funktion som ändrats sedan den här migreringen skrevs (en annan migrering som hunnit före) ersätts inte i tysthet med en gammal kropp.
DO $guard$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('ss12000_v_absence_timezone', '912e4296d2ece8fceb3fba997c56f8e9'),
    ('ss12000_v_absences', '2dc4eef7e1de92d4cccc692b853bccd2'),
    ('ss12000_v_attendance', 'a341b721b83cd08a28e6db3d64f2d3c4'),
    ('ss12000_v_attendance_lessons', '042be4ef9473c2be11d561994a31bcfa'),
    ('ss12000_v_attendance_pupils', 'ad279dab4465c6003964f8acb7e28e96'),
    ('ss12000_v_attendance_years', '6db9f32a727391cfae0cf32a8b07b75c'),
    ('ss12000_v_employments', '357fee31c7ad9ecc2abe94de030f6fbb'),
    ('ss12000_v_group_grades', '85f9125c19a31a99d902480ce2d4b52d'),
    ('ss12000_v_groups', 'da3391bfd38da9c76896b0da390dafc7'),
    ('ss12000_v_lessons', '222ae762ab80559b37d0b160b2daa343'),
    ('ss12000_v_masters', '588be8740eda8bcf4f795322e85e4c88'),
    ('ss12000_v_publication_settings', 'f532f17f108743d6c6efabbb4a355f9a'),
    ('ss12000_v_rooms', 'c5d425cd48eb14dcb528dc89f5c21554'),
    ('ss12000_v_school_types', '96e44d998c68e5ee77dc3371c068348c'),
    ('ss12000_v_school_units', '34ba11d0febbbd6c94178428b1a85a9b'),
    ('ss12000_v_schools', 'f302b1082903b99fca2a603edf7a851f'),
    ('ss12000_v_sources', '9a592f38d0dee248315d20fb1c62d509'),
    ('ss12000_v_split_employments', 'af8e7872b2e2f117fa24051398987b11'),
    ('ss12000_v_split_policies', '38cdf186e4ac51f42157eb052ea5d2ab'),
    ('ss12000_v_split_users', '5bc59d452f5f7ce37e933368782f9dbf'),
    ('ss12000_v_split_years', '153a5855d25297ecabc9b0f5a42c67b6'),
    ('ss12000_v_staffing_policies', 'ddc767fb231e19eac3df181ea0612817'),
    ('ss12000_v_subjects', '57554e9f372d5fc824fe51bbee4390c6'),
    ('ss12000_v_users', '6c9099c91ee0b9c9a6b8ce4165dadb1e'),
    ('ss12000_v_years', '6aef4855426cfe2c7a08625043c0460d')
  ) AS v(name, before_md5) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname = f.name) IS DISTINCT FROM f.before_md5 THEN
      RAISE EXCEPTION 'app.% har ändrats sedan migreringen skrevs (md5 av kroppen är inte %): ingenting är ändrat. Läs den nya kroppen och skriv om migreringen, och kör prisma migrate resolve --rolled-back 20270321090000_ss12000s_triggrar_parar_andringstabellerna_utan_nastlad_slinga innan den körs om', f.name, f.before_md5;
    END IF;
  END LOOP;
END
$guard$;

-- ss12000_v_absence_timezone: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_absence_timezone()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT n."id" AS n_id, o."id" AS o_id, n."timezone" AS "n_timezone", o."timezone" AS "o_timezone"
        FROM n FULL JOIN o ON o."id" = n."id")
    SELECT n."id" s
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_timezone" AS "timezone"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
      CROSS JOIN LATERAL (SELECT pair."o_timezone" AS "timezone") o
      WHERE n."timezone" IS DISTINCT FROM o."timezone"
  LOOP
    CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
    PERFORM app.ss12000_bump(r.s, 'Absence', app.ss12000_absence_emitted(r.s, ARRAY(
      SELECT a."id" FROM "AbsenceReports" a WHERE a."schoolId" = r.s)));
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_absences: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_absences()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT n."schoolId" s, array_agg(n."id") ids FROM n GROUP BY 1 LOOP
      CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
      PERFORM app.ss12000_bump(r.s, 'Absence', r.ids);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."date" AS "n_date",
               n."startTime" AS "n_startTime", n."endTime" AS "n_endTime", n."grantedLeave" AS "n_grantedLeave",
               n."studentId" AS "n_studentId", o."date" AS "o_date", o."startTime" AS "o_startTime",
               o."endTime" AS "o_endTime", o."grantedLeave" AS "o_grantedLeave", o."studentId" AS "o_studentId"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_date" AS "date",
                                pair."n_startTime" AS "startTime", pair."n_endTime" AS "endTime",
                                pair."n_grantedLeave" AS "grantedLeave", pair."n_studentId" AS "studentId"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_date" AS "date", pair."o_startTime" AS "startTime",
                                pair."o_endTime" AS "endTime", pair."o_grantedLeave" AS "grantedLeave",
                                pair."o_studentId" AS "studentId") o
       WHERE (n."date", n."startTime", n."endTime", n."grantedLeave", n."studentId")
             IS DISTINCT FROM (o."date", o."startTime", o."endTime", o."grantedLeave", o."studentId")
       GROUP BY 1
    LOOP
      CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
      PERFORM app.ss12000_bump(r.s, 'Absence', app.ss12000_absence_emitted(r.s, r.ids));
    END LOOP;
  ELSE
    FOR r IN
      SELECT o."schoolId" s, array_agg(o."id") ids, array_agg(o."createdAt") created
        FROM o
        LEFT JOIN "Users" u ON u."id" = o."studentId"
       WHERE u."id" IS NULL OR (u."isActive" AND u."role" = 'STUDENT')
       GROUP BY 1
    LOOP
      PERFORM app.attendance_removals_ordered(r.s);
      CONTINUE WHEN NOT app.attendance_ever_shared(r.s);
      PERFORM app.ss12000_bury(r.s, 'Absence', app.ss12000_may_have_left(r.s, 'Absence', r.ids, r.created));
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_attendance: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_attendance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  years uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Every row, emitted or not: a row created while the school shares has a
    -- version from its creation (meta.modified never before meta.created).
    FOR r IN SELECT n."schoolId" s, array_agg(n."id") ids FROM n GROUP BY 1 LOOP
      CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
      PERFORM app.ss12000_bump(r.s, 'Attendance', r.ids);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Not recordedAt: the register stamps it anew at every save, and it is
    -- not emitted (reportedTimestamp is left out for that reason).
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."status" AS "n_status",
               n."calendarLessonId" AS "n_calendarLessonId", n."studentId" AS "n_studentId", o."status" AS "o_status",
               o."calendarLessonId" AS "o_calendarLessonId", o."studentId" AS "o_studentId"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_status" AS "status",
                                pair."n_calendarLessonId" AS "calendarLessonId", pair."n_studentId" AS "studentId"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_status" AS "status", pair."o_calendarLessonId" AS "calendarLessonId",
                                pair."o_studentId" AS "studentId") o
       WHERE (n."status", n."calendarLessonId", n."studentId")
             IS DISTINCT FROM (o."status", o."calendarLessonId", o."studentId")
       GROUP BY 1
    LOOP
      CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
      PERFORM app.ss12000_bump(r.s, 'Attendance', app.ss12000_attendance_emitted(r.s, r.ids));
    END LOOP;
  ELSE
    -- A pupil already gone was buried with their leaving; a lesson of a year
    -- not emitted never left; nor did a row created while the school has
    -- stopped. A lesson, group or pupil deleted in the same statement (a
    -- cascade) is no longer there to ask, and is buried. A school that never
    -- shared buries nothing; read once the removal is ordered against the
    -- decisions (app.attendance_removals_ordered).
    FOR r IN SELECT DISTINCT o."schoolId" s FROM o LOOP
      PERFORM app.attendance_removals_ordered(r.s);
      CONTINUE WHEN NOT app.attendance_ever_shared(r.s);
      years := app.ss12000_emitted_years(r.s);
      PERFORM app.ss12000_bury(r.s, 'Attendance', (
        SELECT app.ss12000_may_have_left(r.s, 'Attendance', array_agg(o."id"), array_agg(o."createdAt"))
          FROM o
          LEFT JOIN "Users" u ON u."id" = o."studentId"
          LEFT JOIN "CalendarLessons" l ON l."id" = o."calendarLessonId"
          LEFT JOIN "StudentGroups" g ON g."id" = l."studentGroupId"
         WHERE o."schoolId" = r.s
           AND (u."id" IS NULL OR (u."isActive" AND u."role" = 'STUDENT'))
           AND (g."id" IS NULL OR g."academicYearId" = ANY (years))));
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_attendance_lessons: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_attendance_lessons()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."startsAt" AS "n_startsAt",
             n."endsAt" AS "n_endsAt", n."studentGroupId" AS "n_studentGroupId", o."startsAt" AS "o_startsAt",
             o."endsAt" AS "o_endsAt", o."studentGroupId" AS "o_studentGroupId"
        FROM n FULL JOIN o ON o."id" = n."id")
    SELECT n."schoolId" s, array_agg(n."id") lessons
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_startsAt" AS "startsAt",
                              pair."n_endsAt" AS "endsAt", pair."n_studentGroupId" AS "studentGroupId"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
      CROSS JOIN LATERAL (SELECT pair."o_startsAt" AS "startsAt", pair."o_endsAt" AS "endsAt",
                              pair."o_studentGroupId" AS "studentGroupId") o
     WHERE (n."startsAt", n."endsAt", n."studentGroupId") IS DISTINCT FROM (o."startsAt", o."endsAt", o."studentGroupId")
     GROUP BY 1
  LOOP
    CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
    PERFORM app.ss12000_bump(r.s, 'Attendance', app.ss12000_attendance_emitted(r.s, ARRAY(
      SELECT a."id" FROM "AttendanceRecords" a WHERE a."calendarLessonId" = ANY (r.lessons))));
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_attendance_pupils: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_attendance_pupils()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  years uuid[];
  moved uuid[];
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."isActive" AS "n_isActive",
             n."role" AS "n_role", n."ss12000Id" AS "n_ss12000Id", o."isActive" AS "o_isActive", o."role" AS "o_role",
             o."ss12000Id" AS "o_ss12000Id"
        FROM n FULL JOIN o ON o."id" = n."id")
    SELECT n."schoolId" s,
           array_agg(n."id") FILTER (WHERE (o."isActive" AND o."role" = 'STUDENT')
                                       AND NOT (n."isActive" AND n."role" = 'STUDENT')) gone,
           array_agg(n."id") FILTER (WHERE (n."isActive" AND n."role" = 'STUDENT')
                                       AND NOT (o."isActive" AND o."role" = 'STUDENT')) back,
           array_agg(n."id") FILTER (WHERE (n."isActive" AND n."role" = 'STUDENT')
                                       AND (o."isActive" AND o."role" = 'STUDENT')
                                       AND n."ss12000Id" IS DISTINCT FROM o."ss12000Id") relinked
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive",
                              pair."n_role" AS "role", pair."n_ss12000Id" AS "ss12000Id"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
      CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive", pair."o_role" AS "role",
                              pair."o_ss12000Id" AS "ss12000Id") o
     WHERE n."role" = 'STUDENT' OR o."role" = 'STUDENT'
     GROUP BY 1
  LOOP
    CONTINUE WHEN r.gone IS NULL AND r.back IS NULL AND r.relinked IS NULL;
    IF r.gone IS NOT NULL OR r.back IS NOT NULL THEN
      -- A removal, or its undoing: ordered against the decisions, exactly.
      PERFORM app.attendance_removals_ordered(r.s);
      IF app.attendance_ever_shared(r.s) THEN
        IF r.gone IS NOT NULL THEN
          -- Not what was written while the school has stopped: buried with
          -- the pupil's own tombstone, at its instant, it would count the
          -- absences the pupil had while the school chose not to share.
          years := app.ss12000_emitted_years(r.s);
          PERFORM app.ss12000_bury(r.s, 'Attendance', (
            SELECT app.ss12000_may_have_left(r.s, 'Attendance', array_agg(a."id"), array_agg(a."createdAt"))
              FROM "AttendanceRecords" a
              JOIN "CalendarLessons" l ON l."id" = a."calendarLessonId"
              JOIN "StudentGroups" g ON g."id" = l."studentGroupId"
             WHERE a."studentId" = ANY (r.gone) AND g."academicYearId" = ANY (years)));
          PERFORM app.ss12000_bury(r.s, 'Absence', (
            SELECT app.ss12000_may_have_left(r.s, 'Absence', array_agg(a."id"), array_agg(a."createdAt"))
              FROM "AbsenceReports" a WHERE a."studentId" = ANY (r.gone)));
        END IF;
        IF r.back IS NOT NULL THEN
          PERFORM app.ss12000_unbury(r.s, 'Attendance', ARRAY(
            SELECT a."id" FROM "AttendanceRecords" a WHERE a."studentId" = ANY (r.back)));
          PERFORM app.ss12000_unbury(r.s, 'Absence', ARRAY(
            SELECT a."id" FROM "AbsenceReports" a WHERE a."studentId" = ANY (r.back)));
        END IF;
      END IF;
    END IF;
    moved := coalesce(r.back, ARRAY[]::uuid[]) || coalesce(r.relinked, ARRAY[]::uuid[]);
    IF cardinality(moved) > 0 AND app.attendance_recorded_as_shared(r.s) THEN
      PERFORM app.ss12000_bump(r.s, 'AttendancePupil', moved);
      PERFORM app.ss12000_bump(r.s, 'AbsencePupil', moved);
    END IF;
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_attendance_years: 1 statement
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
        OR b.start < coalesce((SELECT a.start FROM before a WHERE a.active LIMIT 1), current_date + 1);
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

-- ss12000_v_employments: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_employments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."signature" AS "n_signature",
               n."userId" AS "n_userId", n."academicYearId" AS "n_academicYearId",
               n."employmentPercent" AS "n_employmentPercent", n."contractKind" AS "n_contractKind",
               o."signature" AS "o_signature", o."userId" AS "o_userId", o."academicYearId" AS "o_academicYearId",
               o."employmentPercent" AS "o_employmentPercent", o."contractKind" AS "o_contractKind"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_signature" AS "signature",
                                pair."n_userId" AS "userId", pair."n_academicYearId" AS "academicYearId",
                                pair."n_employmentPercent" AS "employmentPercent",
                                pair."n_contractKind" AS "contractKind"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_signature" AS "signature", pair."o_userId" AS "userId",
                                pair."o_academicYearId" AS "academicYearId",
                                pair."o_employmentPercent" AS "employmentPercent",
                                pair."o_contractKind" AS "contractKind") o
       WHERE (n."signature", n."userId", n."academicYearId") IS DISTINCT FROM (o."signature", o."userId", o."academicYearId")
          OR ((n."employmentPercent", n."contractKind") IS DISTINCT FROM (o."employmentPercent", o."contractKind")
              AND coalesce((SELECT p."shareEmploymentWithIntegrations" FROM "StaffingPolicies" p WHERE p."schoolId" = n."schoolId"), false))
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Duty', r.ids);
    END LOOP;
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT n."schoolId" s, array_agg(n."id") ids, array_agg(DISTINCT n."userId") users FROM n GROUP BY 1 LOOP
      PERFORM app.ss12000_bump(r.s, 'Duty', r.ids);
      PERFORM app.ss12000_unbury(r.s, 'Duty', r.ids);
      PERFORM app.ss12000_bump_activities(r.s, NULL, NULL, r.users, false);
      PERFORM app.ss12000_bump_lessons(r.s, ARRAY(SELECT ct."calendarLessonId" FROM "CalendarLessonTeachers" ct WHERE ct."teacherId" = ANY (r.users)));
    END LOOP;
  ELSE
    FOR r IN SELECT o."schoolId" s, array_agg(o."id") ids, array_agg(DISTINCT o."userId") users FROM o GROUP BY 1 LOOP
      PERFORM app.ss12000_bury(r.s, 'Duty', r.ids);
      PERFORM app.ss12000_bump_activities(r.s, NULL, NULL, r.users, false);
      PERFORM app.ss12000_bump_lessons(r.s, ARRAY(SELECT ct."calendarLessonId" FROM "CalendarLessonTeachers" ct WHERE ct."teacherId" = ANY (r.users)));
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_group_grades: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_group_grades()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId", x."gradeLevel" AS "n_gradeLevel",
             x."academicYearId" AS "n_academicYearId", y."gradeLevel" AS "o_gradeLevel"
        FROM n x FULL JOIN o y ON y."id" = x."id")
    SELECT DISTINCT x."schoolId" s
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_gradeLevel" AS "gradeLevel",
                              pair."n_academicYearId" AS "academicYearId"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
      CROSS JOIN LATERAL (SELECT pair."o_gradeLevel" AS "gradeLevel") y
     WHERE x."gradeLevel" IS DISTINCT FROM y."gradeLevel" AND app.ss12000_year_is_emitted(x."academicYearId")
  LOOP
    IF (SELECT count(*) FROM "SchoolUnits" u WHERE u."schoolId" = r.s) > 1 THEN
      PERFORM app.ss12000_school_units_moved(r.s, app.ss12000_organisation_ids(r.s));
    END IF;
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_groups: 5 statements
CREATE OR REPLACE FUNCTION app.ss12000_v_groups()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT n."schoolId" s, array_agg(n."id") ids FROM n GROUP BY 1 LOOP
      PERFORM app.ss12000_bump_groups(r.s, r.ids);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."name" AS "n_name",
               n."kind" AS "n_kind", n."gradeLevel" AS "n_gradeLevel", n."academicYearId" AS "n_academicYearId",
               n."ss12000Id" AS "n_ss12000Id", o."name" AS "o_name", o."kind" AS "o_kind",
               o."gradeLevel" AS "o_gradeLevel", o."academicYearId" AS "o_academicYearId",
               o."ss12000Id" AS "o_ss12000Id"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_name" AS "name",
                                pair."n_kind" AS "kind", pair."n_gradeLevel" AS "gradeLevel",
                                pair."n_academicYearId" AS "academicYearId", pair."n_ss12000Id" AS "ss12000Id"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_name" AS "name", pair."o_kind" AS "kind", pair."o_gradeLevel" AS "gradeLevel",
                                pair."o_academicYearId" AS "academicYearId", pair."o_ss12000Id" AS "ss12000Id") o
       WHERE (n."name", n."kind", n."gradeLevel", n."academicYearId", n."ss12000Id")
             IS DISTINCT FROM (o."name", o."kind", o."gradeLevel", o."academicYearId", o."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_groups(r.s, r.ids);
    END LOOP;
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."name" AS "n_name",
               n."ss12000Id" AS "n_ss12000Id", o."name" AS "o_name", o."ss12000Id" AS "o_ss12000Id"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_name" AS "name",
                                pair."n_ss12000Id" AS "ss12000Id"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_name" AS "name", pair."o_ss12000Id" AS "ss12000Id") o
       WHERE (n."name", n."ss12000Id") IS DISTINCT FROM (o."name", o."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_activities(r.s, r.ids, NULL, NULL, false);
    END LOOP;
    -- Ersättande grupper: a replacement set, moved or ended, a kind that
    -- decides whether a group's own lessons keep its members on (keptByOf),
    -- or a läsår (THE RULE compares the replacing group's with the lesson's)
    -- changes which of its members' events list them as not participating:
    -- over the old (subject, läsår) and the new.
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."academicYearId" AS "n_academicYearId",
               n."replacesSubjectId" AS "n_replacesSubjectId", n."kind" AS "n_kind",
               o."academicYearId" AS "o_academicYearId", o."replacesSubjectId" AS "o_replacesSubjectId",
               o."kind" AS "o_kind"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, n."id" g, o."academicYearId" was_y, n."academicYearId" y,
             o."replacesSubjectId" was, n."replacesSubjectId" now
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_academicYearId" AS "academicYearId",
                                pair."n_replacesSubjectId" AS "replacesSubjectId", pair."n_kind" AS "kind"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_academicYearId" AS "academicYearId",
                                pair."o_replacesSubjectId" AS "replacesSubjectId", pair."o_kind" AS "kind") o
       WHERE (n."replacesSubjectId", n."kind", n."academicYearId") IS DISTINCT FROM (o."replacesSubjectId", o."kind", o."academicYearId")
    LOOP
      PERFORM app.ss12000_bump_replaced(r.s,
        ARRAY(SELECT m."studentId" FROM "StudentGroupMembers" m WHERE m."studentGroupId" = r.g
              UNION SELECT u."id" FROM "Users" u WHERE u."studentGroupId" = r.g),
        ARRAY[r.g], ARRAY[r.was, r.now], ARRAY[r.was_y, r.y]);
    END LOOP;
    -- A group (a class without pupils too) moved to another läsår: its own
    -- lessons and those it is added to are judged in the new läsår, by
    -- replacing groups of that year, whoever reaches them. Each of them in a
    -- subject a group of the old or the new läsår replaces moves (R2-L1).
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."academicYearId" AS "n_academicYearId",
               o."academicYearId" AS "o_academicYearId"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, n."id" g, o."academicYearId" was_y, n."academicYearId" y
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_academicYearId" AS "academicYearId"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_academicYearId" AS "academicYearId") o
       WHERE n."academicYearId" IS DISTINCT FROM o."academicYearId"
    LOOP
      PERFORM app.ss12000_defer_lessons(r.s, ARRAY(
        SELECT c."id" FROM "CalendarLessons" c
         WHERE c."schoolId" = r.s
           AND (c."studentGroupId" = r.g
                OR EXISTS (SELECT 1 FROM "CalendarLessonGroups" cg WHERE cg."calendarLessonId" = c."id" AND cg."studentGroupId" = r.g))
           AND c."subjectId" IN (SELECT x."replacesSubjectId" FROM "StudentGroups" x
                                  WHERE x."schoolId" = r.s AND x."replacesSubjectId" IS NOT NULL
                                    AND x."academicYearId" IN (r.was_y, r.y))
         ORDER BY 1));
    END LOOP;
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."ss12000Id" AS "n_ss12000Id",
               n."academicYearId" AS "n_academicYearId", o."ss12000Id" AS "o_ss12000Id"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(coalesce(o."ss12000Id", o."id")) old_ids, array_agg(coalesce(n."ss12000Id", n."id")) new_ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_ss12000Id" AS "ss12000Id",
                                pair."n_academicYearId" AS "academicYearId"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair.o_id AS "id", pair."o_ss12000Id" AS "ss12000Id") o
       WHERE o."ss12000Id" IS DISTINCT FROM n."ss12000Id" AND app.ss12000_year_is_emitted(n."academicYearId")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bury(r.s, 'Group', r.old_ids);
      PERFORM app.ss12000_unbury(r.s, 'Group', r.new_ids);
    END LOOP;
  ELSE
    FOR r IN
      SELECT o."schoolId" s, array_agg(coalesce(o."ss12000Id", o."id")) ids FROM o
       WHERE app.ss12000_year_is_emitted(o."academicYearId") GROUP BY 1
    LOOP
      PERFORM app.ss12000_bury(r.s, 'Group', r.ids);
    END LOOP;
    -- A replacing group removed: its memberships went before this statement
    -- trigger runs (the foreign key's cascade), so who it took off is no
    -- longer known. Every event of its subject in its läsår moves; a
    -- removal is rare, and a consumer reads an unchanged event again.
    FOR r IN SELECT o."schoolId" s, o."replacesSubjectId" subject, o."academicYearId" y FROM o WHERE o."replacesSubjectId" IS NOT NULL LOOP
      PERFORM app.ss12000_defer_lessons(r.s, ARRAY(
        SELECT c."id" FROM "CalendarLessons" c JOIN "StudentGroups" own ON own."id" = c."studentGroupId"
         WHERE c."schoolId" = r.s AND c."subjectId" = r.subject AND own."academicYearId" = r.y
         ORDER BY 1));
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_lessons: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_lessons()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN
      SELECT n."schoolId" s, array_agg(n."id") ids, array_agg(n."id") FILTER (WHERE n."masterLessonId" IS NULL) adhoc
        FROM n GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_lessons(r.s, r.ids);
      PERFORM app.ss12000_bump(r.s, 'Activity', ARRAY(
        SELECT c."id" FROM "CalendarLessons" c JOIN "StudentGroups" g ON g."id" = c."studentGroupId"
         WHERE c."id" = ANY (coalesce(r.adhoc, ARRAY[]::uuid[])) AND g."academicYearId" = app.ss12000_active_year(r.s)));
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."masterLessonId" AS "n_masterLessonId",
               n."startsAt" AS "n_startsAt", n."endsAt" AS "n_endsAt", n."status" AS "n_status",
               n."roomId" AS "n_roomId", n."subjectId" AS "n_subjectId", n."studentGroupId" AS "n_studentGroupId",
               o."masterLessonId" AS "o_masterLessonId", o."startsAt" AS "o_startsAt", o."endsAt" AS "o_endsAt",
               o."status" AS "o_status", o."roomId" AS "o_roomId", o."subjectId" AS "o_subjectId",
               o."studentGroupId" AS "o_studentGroupId"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids,
             array_agg(n."id") FILTER (WHERE n."masterLessonId" IS NULL) adhoc,
             array_agg(n."id") FILTER (WHERE n."masterLessonId" IS NOT NULL AND o."masterLessonId" IS NULL) keyed
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_masterLessonId" AS "masterLessonId", pair."n_startsAt" AS "startsAt",
                                pair."n_endsAt" AS "endsAt", pair."n_status" AS "status", pair."n_roomId" AS "roomId",
                                pair."n_subjectId" AS "subjectId", pair."n_studentGroupId" AS "studentGroupId"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_masterLessonId" AS "masterLessonId", pair."o_startsAt" AS "startsAt",
                                pair."o_endsAt" AS "endsAt", pair."o_status" AS "status", pair."o_roomId" AS "roomId",
                                pair."o_subjectId" AS "subjectId", pair."o_studentGroupId" AS "studentGroupId") o
       WHERE (n."masterLessonId", n."startsAt", n."endsAt", n."status", n."roomId", n."subjectId", n."studentGroupId")
             IS DISTINCT FROM (o."masterLessonId", o."startsAt", o."endsAt", o."status", o."roomId", o."subjectId", o."studentGroupId")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_lessons(r.s, r.ids);
      PERFORM app.ss12000_bump(r.s, 'Activity', ARRAY(
        WITH cand AS MATERIALIZED (
          SELECT c."id" FROM "CalendarLessons" c JOIN "StudentGroups" g ON g."id" = c."studentGroupId"
           WHERE c."id" = ANY (coalesce(r.adhoc, ARRAY[]::uuid[])) AND g."academicYearId" = app.ss12000_active_year(r.s))
        SELECT cand."id" FROM cand
        EXCEPT
        SELECT pr."calendarLessonId" FROM "PublicationPendingRemovals" pr WHERE pr."calendarLessonId" = ANY (ARRAY(SELECT cand."id" FROM cand))));
      PERFORM app.ss12000_unbury(r.s, 'AdhocActivity', r.adhoc);
      PERFORM app.ss12000_bury(r.s, 'AdhocActivity', r.keyed);
    END LOOP;
  ELSE
    FOR r IN
      SELECT o."schoolId" s, array_agg(o."id") ids, array_agg(o."id") FILTER (WHERE o."masterLessonId" IS NULL) adhoc
        FROM o
        LEFT JOIN "StudentGroups" g ON g."id" = o."studentGroupId"
       WHERE g."id" IS NULL OR app.ss12000_year_is_emitted(g."academicYearId")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bury(r.s, 'CalendarEvent', r.ids);
      PERFORM app.ss12000_bury(r.s, 'AdhocActivity', r.adhoc);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_masters: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_masters()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n
       WHERE NOT n."isParked" AND n."academicYearId" = app.ss12000_active_year(n."schoolId")
         AND app.school_publish_mode(n."schoolId") = 'DIRECT'
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Activity', r.ids);
      PERFORM app.ss12000_unbury(r.s, 'Activity', r.ids);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."isParked" AS "n_isParked",
               n."subjectId" AS "n_subjectId", n."studentGroupId" AS "n_studentGroupId",
               n."teacherId" AS "n_teacherId", n."coTeacherId" AS "n_coTeacherId", n."startDate" AS "n_startDate",
               n."endDate" AS "n_endDate", n."academicYearId" AS "n_academicYearId", o."subjectId" AS "o_subjectId",
               o."studentGroupId" AS "o_studentGroupId", o."teacherId" AS "o_teacherId",
               o."coTeacherId" AS "o_coTeacherId", o."startDate" AS "o_startDate", o."endDate" AS "o_endDate",
               o."isParked" AS "o_isParked", o."academicYearId" AS "o_academicYearId"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s,
             array_agg(n."id") FILTER (WHERE NOT n."isParked") live,
             array_agg(n."id") FILTER (WHERE n."isParked") parked
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isParked" AS "isParked",
                                pair."n_subjectId" AS "subjectId", pair."n_studentGroupId" AS "studentGroupId",
                                pair."n_teacherId" AS "teacherId", pair."n_coTeacherId" AS "coTeacherId",
                                pair."n_startDate" AS "startDate", pair."n_endDate" AS "endDate",
                                pair."n_academicYearId" AS "academicYearId"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_subjectId" AS "subjectId", pair."o_studentGroupId" AS "studentGroupId",
                                pair."o_teacherId" AS "teacherId", pair."o_coTeacherId" AS "coTeacherId",
                                pair."o_startDate" AS "startDate", pair."o_endDate" AS "endDate",
                                pair."o_isParked" AS "isParked", pair."o_academicYearId" AS "academicYearId") o
       WHERE (n."subjectId", n."studentGroupId", n."teacherId", n."coTeacherId", n."startDate", n."endDate", n."isParked", n."academicYearId")
             IS DISTINCT FROM (o."subjectId", o."studentGroupId", o."teacherId", o."coTeacherId", o."startDate", o."endDate", o."isParked", o."academicYearId")
         AND n."academicYearId" = app.ss12000_active_year(n."schoolId")
         AND app.school_publish_mode(n."schoolId") = 'DIRECT'
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Activity', r.live);
      PERFORM app.ss12000_unbury(r.s, 'Activity', r.live);
      PERFORM app.ss12000_bury(r.s, 'Activity', r.parked);
    END LOOP;
  ELSE
    FOR r IN
      SELECT o."schoolId" s, array_agg(o."id") ids FROM o
       WHERE NOT o."isParked" AND o."academicYearId" = app.ss12000_active_year(o."schoolId")
         AND app.school_publish_mode(o."schoolId") = 'DIRECT'
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bury(r.s, 'Activity', r.ids);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_publication_settings: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_publication_settings()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT DISTINCT x."schoolId" s FROM n x WHERE x."publishMode" <> 'DIRECT' LOOP
      PERFORM app.ss12000_publish_mode_switched(r.s);
    END LOOP;
  ELSE
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId", x."publishMode" AS "n_publishMode",
               y."publishMode" AS "o_publishMode"
          FROM n x FULL JOIN o y ON y."id" = x."id")
      SELECT DISTINCT x."schoolId" s
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_publishMode" AS "publishMode"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
        CROSS JOIN LATERAL (SELECT pair."o_publishMode" AS "publishMode") y
        WHERE x."publishMode" IS DISTINCT FROM y."publishMode" LOOP
      PERFORM app.ss12000_publish_mode_switched(r.s);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_rooms: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_rooms()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT n."schoolId" s, array_agg(n."id") ids FROM n GROUP BY 1 LOOP
      PERFORM app.ss12000_bump(r.s, 'Room', r.ids);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."name" AS "n_name",
               n."capacity" AS "n_capacity", o."name" AS "o_name", o."capacity" AS "o_capacity"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_name" AS "name",
                                pair."n_capacity" AS "capacity"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_name" AS "name", pair."o_capacity" AS "capacity") o
       WHERE (n."name", n."capacity") IS DISTINCT FROM (o."name", o."capacity") GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Room', r.ids);
    END LOOP;
  ELSE
    FOR r IN SELECT o."schoolId" s, array_agg(o."id") ids FROM o GROUP BY 1 LOOP
      PERFORM app.ss12000_bury(r.s, 'Room', r.ids);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_school_types: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_school_types()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_TABLE_NAME = 'LocalTimplans' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId", x."schoolForm" AS "n_schoolForm",
               y."schoolForm" AS "o_schoolForm"
          FROM n x FULL JOIN o y ON y."id" = x."id")
      SELECT DISTINCT x."schoolId" s
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_schoolForm" AS "schoolForm"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
        CROSS JOIN LATERAL (SELECT pair."o_schoolForm" AS "schoolForm") y
        WHERE x."schoolForm" IS DISTINCT FROM y."schoolForm" LOOP
      PERFORM app.ss12000_school_types_moved(r.s);
    END LOOP;
    RETURN NULL;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    FOR r IN SELECT DISTINCT x."schoolId" s FROM n x LOOP
      PERFORM app.ss12000_school_types_moved(r.s);
    END LOOP;
  ELSE
    FOR r IN SELECT DISTINCT x."schoolId" s FROM o x LOOP
      PERFORM app.ss12000_school_types_moved(r.s);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_school_units: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_school_units()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT DISTINCT x."schoolId" s FROM n x LOOP
      PERFORM app.ss12000_school_units_moved(r.s, ARRAY(
        SELECT coalesce(u."ss12000Id", u."id") FROM "SchoolUnits" u
         WHERE u."schoolId" = r.s AND NOT EXISTS (SELECT 1 FROM n x WHERE x."id" = u."id")));
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Both schools of a unit that moved (the owner's write; an arm refuses
    -- an admin's): the old one loses it, the new one gains it.
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId", x."name" AS "n_name",
               x."code" AS "n_code", x."schoolTypes" AS "n_schoolTypes", x."gradeFrom" AS "n_gradeFrom",
               x."gradeTo" AS "n_gradeTo", x."ss12000Id" AS "n_ss12000Id", y."schoolId" AS "o_schoolId",
               y."name" AS "o_name", y."code" AS "o_code", y."schoolTypes" AS "o_schoolTypes",
               y."gradeFrom" AS "o_gradeFrom", y."gradeTo" AS "o_gradeTo", y."ss12000Id" AS "o_ss12000Id"
          FROM n x FULL JOIN o y ON y."id" = x."id")
      SELECT DISTINCT u.s
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_name" AS "name",
                                pair."n_code" AS "code", pair."n_schoolTypes" AS "schoolTypes",
                                pair."n_gradeFrom" AS "gradeFrom", pair."n_gradeTo" AS "gradeTo",
                                pair."n_ss12000Id" AS "ss12000Id"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
        CROSS JOIN LATERAL (SELECT pair."o_schoolId" AS "schoolId", pair."o_name" AS "name", pair."o_code" AS "code",
                                pair."o_schoolTypes" AS "schoolTypes", pair."o_gradeFrom" AS "gradeFrom",
                                pair."o_gradeTo" AS "gradeTo", pair."o_ss12000Id" AS "ss12000Id") y
       CROSS JOIN LATERAL (VALUES (x."schoolId"), (y."schoolId")) AS u(s)
       WHERE (x."name", x."code", x."schoolTypes", x."gradeFrom", x."gradeTo", x."ss12000Id", x."schoolId")
             IS DISTINCT FROM (y."name", y."code", y."schoolTypes", y."gradeFrom", y."gradeTo", y."ss12000Id", y."schoolId")
    LOOP
      PERFORM app.ss12000_school_units_moved(r.s, ARRAY(
        SELECT coalesce(u."ss12000Id", u."id") FROM "SchoolUnits" u
         WHERE u."schoolId" = r.s AND NOT EXISTS (SELECT 1 FROM n x WHERE x."id" = u."id")
        UNION ALL
        SELECT coalesce(y."ss12000Id", y."id") FROM o y WHERE y."schoolId" = r.s));
    END LOOP;
  ELSE
    FOR r IN SELECT DISTINCT y."schoolId" s FROM o y LOOP
      PERFORM app.ss12000_school_units_moved(r.s, ARRAY(
        SELECT coalesce(u."ss12000Id", u."id") FROM "SchoolUnits" u WHERE u."schoolId" = r.s
        UNION ALL
        SELECT coalesce(y."ss12000Id", y."id") FROM o y WHERE y."schoolId" = r.s));
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_schools: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_schools()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT n."id" AS n_id, o."id" AS o_id, n."name" AS "n_name", o."name" AS "o_name"
        FROM n FULL JOIN o ON o."id" = n."id")
    SELECT n."id" s
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_name" AS "name"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
      CROSS JOIN LATERAL (SELECT pair."o_name" AS "name") o
      WHERE n."name" IS DISTINCT FROM o."name" LOOP
    PERFORM app.ss12000_bump(r.s, 'Organisation', ARRAY[r.s]);
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_sources: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_sources()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT x."schoolId" s, x."organisationIds" orgs FROM n x LOOP
      IF cardinality(r.orgs) > 0 THEN
        PERFORM app.ss12000_organisation_moved(r.s, ARRAY[]::uuid[], r.orgs);
      END IF;
    END LOOP;
  ELSE
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId",
               x."organisationIds" AS "n_organisationIds", x."schoolUnitCodes" AS "n_schoolUnitCodes",
               y."organisationIds" AS "o_organisationIds", y."schoolUnitCodes" AS "o_schoolUnitCodes"
          FROM n x FULL JOIN o y ON y."id" = x."id")
      SELECT x."schoolId" s, y."organisationIds" old_orgs, x."organisationIds" new_orgs,
             y."schoolUnitCodes" IS DISTINCT FROM x."schoolUnitCodes" codes_moved
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_organisationIds" AS "organisationIds",
                                pair."n_schoolUnitCodes" AS "schoolUnitCodes"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
        CROSS JOIN LATERAL (SELECT pair."o_organisationIds" AS "organisationIds",
                                pair."o_schoolUnitCodes" AS "schoolUnitCodes") y
    LOOP
      IF r.old_orgs IS DISTINCT FROM r.new_orgs THEN
        PERFORM app.ss12000_organisation_moved(r.s, r.old_orgs, r.new_orgs);
      ELSIF r.codes_moved THEN
        PERFORM app.ss12000_bump(r.s, 'Organisation', ARRAY[r.s]);
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_split_employments: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_split_employments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId",
             x."employmentPercent" AS "n_employmentPercent", x."userId" AS "n_userId",
             x."academicYearId" AS "n_academicYearId", y."employmentPercent" AS "o_employmentPercent",
             y."userId" AS "o_userId", y."academicYearId" AS "o_academicYearId"
        FROM n x FULL JOIN o y ON y."id" = x."id")
    SELECT x."schoolId" s, array_agg(x."id") posts
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                              pair."n_employmentPercent" AS "employmentPercent", pair."n_userId" AS "userId",
                              pair."n_academicYearId" AS "academicYearId"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
      CROSS JOIN LATERAL (SELECT pair."o_employmentPercent" AS "employmentPercent", pair."o_userId" AS "userId",
                              pair."o_academicYearId" AS "academicYearId") y
     WHERE (x."employmentPercent", x."userId", x."academicYearId") IS DISTINCT FROM (y."employmentPercent", y."userId", y."academicYearId")
     GROUP BY 1
  LOOP
    PERFORM app.ss12000_reconcile_split_duties(r.s, r.posts, NULL);
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_split_policies: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_split_policies()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT DISTINCT x."schoolId" s FROM n x WHERE x."shareEmploymentWithIntegrations" LOOP
      PERFORM app.ss12000_reconcile_split_duties(r.s, app.ss12000_posts_with_periods(r.s, app.ss12000_active_year(r.s), NULL), NULL);
    END LOOP;
  ELSE
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId",
               x."shareEmploymentWithIntegrations" AS "n_shareEmploymentWithIntegrations",
               x."fullTimeAnnualHours" AS "n_fullTimeAnnualHours",
               y."shareEmploymentWithIntegrations" AS "o_shareEmploymentWithIntegrations",
               y."fullTimeAnnualHours" AS "o_fullTimeAnnualHours"
          FROM n x FULL JOIN o y ON y."id" = x."id")
      SELECT DISTINCT x."schoolId" s
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_shareEmploymentWithIntegrations" AS "shareEmploymentWithIntegrations",
                                pair."n_fullTimeAnnualHours" AS "fullTimeAnnualHours"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
        CROSS JOIN LATERAL (SELECT pair."o_shareEmploymentWithIntegrations" AS "shareEmploymentWithIntegrations",
                                pair."o_fullTimeAnnualHours" AS "fullTimeAnnualHours") y
       WHERE x."shareEmploymentWithIntegrations" IS DISTINCT FROM y."shareEmploymentWithIntegrations"
          OR (x."shareEmploymentWithIntegrations" AND x."fullTimeAnnualHours" IS DISTINCT FROM y."fullTimeAnnualHours")
    LOOP
      PERFORM app.ss12000_reconcile_split_duties(r.s, app.ss12000_posts_with_periods(r.s, app.ss12000_active_year(r.s), NULL), NULL);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_split_users: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_split_users()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId", x."isActive" AS "n_isActive",
             y."isActive" AS "o_isActive"
        FROM n x FULL JOIN o y ON y."id" = x."id")
    SELECT x."schoolId" s, array_agg(x."id") users
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
      CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive") y
     WHERE x."isActive" IS DISTINCT FROM y."isActive" AND x."schoolId" IS NOT NULL
     GROUP BY 1
  LOOP
    PERFORM app.ss12000_reconcile_split_duties(r.s, app.ss12000_posts_with_periods(r.s, NULL, r.users), NULL);
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_split_years: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_split_years()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT x."id" AS n_id, z."id" AS o_id, x."schoolId" AS "n_schoolId", x."isActive" AS "n_isActive",
             x."startDate" AS "n_startDate", x."endDate" AS "n_endDate", z."isActive" AS "o_isActive",
             z."startDate" AS "o_startDate", z."endDate" AS "o_endDate"
        FROM n x FULL JOIN o z ON z."id" = x."id")
    SELECT x."schoolId" s, x."id" y
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive",
                              pair."n_startDate" AS "startDate", pair."n_endDate" AS "endDate"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
      CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive", pair."o_startDate" AS "startDate",
                              pair."o_endDate" AS "endDate") z
     WHERE (x."isActive", x."startDate", x."endDate") IS DISTINCT FROM (z."isActive", z."startDate", z."endDate")
  LOOP
    PERFORM app.ss12000_reconcile_split_duties(r.s, app.ss12000_posts_with_periods(r.s, r.y, NULL), NULL);
  END LOOP;
  RETURN NULL;
END
$function$;

-- ss12000_v_staffing_policies: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_staffing_policies()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT DISTINCT x."schoolId" s FROM n x WHERE x."shareEmploymentWithIntegrations" LOOP
      PERFORM app.ss12000_bump(r.s, 'Duty', ARRAY(
        SELECT e."id" FROM "TeacherEmployments" e WHERE e."schoolId" = r.s AND e."academicYearId" = app.ss12000_active_year(r.s)));
    END LOOP;
  ELSE
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT x."id" AS n_id, y."id" AS o_id, x."schoolId" AS "n_schoolId",
               x."shareEmploymentWithIntegrations" AS "n_shareEmploymentWithIntegrations",
               x."fullTimeAnnualHours" AS "n_fullTimeAnnualHours",
               y."shareEmploymentWithIntegrations" AS "o_shareEmploymentWithIntegrations",
               y."fullTimeAnnualHours" AS "o_fullTimeAnnualHours"
          FROM n x FULL JOIN o y ON y."id" = x."id")
      SELECT DISTINCT x."schoolId" s
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_shareEmploymentWithIntegrations" AS "shareEmploymentWithIntegrations",
                                pair."n_fullTimeAnnualHours" AS "fullTimeAnnualHours"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) x
        CROSS JOIN LATERAL (SELECT pair."o_shareEmploymentWithIntegrations" AS "shareEmploymentWithIntegrations",
                                pair."o_fullTimeAnnualHours" AS "fullTimeAnnualHours") y
       WHERE x."shareEmploymentWithIntegrations" IS DISTINCT FROM y."shareEmploymentWithIntegrations"
          OR (x."shareEmploymentWithIntegrations" AND x."fullTimeAnnualHours" IS DISTINCT FROM y."fullTimeAnnualHours")
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Duty', ARRAY(
        SELECT e."id" FROM "TeacherEmployments" e WHERE e."schoolId" = r.s AND e."academicYearId" = app.ss12000_active_year(r.s)));
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_subjects: 2 statements
CREATE OR REPLACE FUNCTION app.ss12000_v_subjects()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT n."schoolId" s, array_agg(n."id") ids FROM n GROUP BY 1 LOOP
      PERFORM app.ss12000_bump(r.s, 'Syllabus', r.ids);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."name" AS "n_name",
               n."nationalCode" AS "n_nationalCode", o."name" AS "o_name", o."nationalCode" AS "o_nationalCode"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_name" AS "name",
                                pair."n_nationalCode" AS "nationalCode"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_name" AS "name", pair."o_nationalCode" AS "nationalCode") o
       WHERE (n."name", n."nationalCode") IS DISTINCT FROM (o."name", o."nationalCode") GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Syllabus', r.ids);
    END LOOP;
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."name" AS "n_name",
               n."countsTowardTimplan" AS "n_countsTowardTimplan", o."name" AS "o_name",
               o."countsTowardTimplan" AS "o_countsTowardTimplan"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_name" AS "name",
                                pair."n_countsTowardTimplan" AS "countsTowardTimplan"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_name" AS "name", pair."o_countsTowardTimplan" AS "countsTowardTimplan") o
       WHERE (n."name", n."countsTowardTimplan") IS DISTINCT FROM (o."name", o."countsTowardTimplan") GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_activities(r.s, NULL, r.ids, NULL, false);
    END LOOP;
  ELSE
    FOR r IN SELECT o."schoolId" s, array_agg(o."id") ids FROM o GROUP BY 1 LOOP
      PERFORM app.ss12000_bury(r.s, 'Syllabus', r.ids);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_users: 8 statements
CREATE OR REPLACE FUNCTION app.ss12000_v_users()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record; subjects uuid[]; years uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR r IN SELECT n."schoolId" s, array_agg(n."id") ids FROM n WHERE n."isActive" GROUP BY 1 LOOP
      PERFORM app.ss12000_bump(r.s, 'Person', r.ids);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."firstName" AS "n_firstName",
               n."lastName" AS "n_lastName", n."email" AS "n_email", n."role" AS "n_role",
               n."isActive" AS "n_isActive", n."ss12000Id" AS "n_ss12000Id", o."firstName" AS "o_firstName",
               o."lastName" AS "o_lastName", o."email" AS "o_email", o."role" AS "o_role",
               o."isActive" AS "o_isActive", o."ss12000Id" AS "o_ss12000Id"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_firstName" AS "firstName",
                                pair."n_lastName" AS "lastName", pair."n_email" AS "email", pair."n_role" AS "role",
                                pair."n_isActive" AS "isActive", pair."n_ss12000Id" AS "ss12000Id"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_firstName" AS "firstName", pair."o_lastName" AS "lastName",
                                pair."o_email" AS "email", pair."o_role" AS "role", pair."o_isActive" AS "isActive",
                                pair."o_ss12000Id" AS "ss12000Id") o
       WHERE (n."firstName", n."lastName", n."email", n."role", n."isActive", n."ss12000Id")
             IS DISTINCT FROM (o."firstName", o."lastName", o."email", o."role", o."isActive", o."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Person', r.ids);
    END LOOP;
    -- Deactivated, or relinked: the id the consumer had is gone.
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."isActive" AS "n_isActive", n."ss12000Id" AS "n_ss12000Id",
               o."schoolId" AS "o_schoolId", o."ss12000Id" AS "o_ss12000Id", o."isActive" AS "o_isActive"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT o."schoolId" s, array_agg(coalesce(o."ss12000Id", o."id")) ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_isActive" AS "isActive", pair."n_ss12000Id" AS "ss12000Id"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair.o_id AS "id", pair."o_schoolId" AS "schoolId", pair."o_ss12000Id" AS "ss12000Id",
                                pair."o_isActive" AS "isActive") o
       WHERE o."isActive" AND (NOT n."isActive" OR o."ss12000Id" IS DISTINCT FROM n."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bury(r.s, 'Person', r.ids);
    END LOOP;
    -- Live again under an id: no longer deleted.
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."ss12000Id" AS "n_ss12000Id",
               n."isActive" AS "n_isActive", o."isActive" AS "o_isActive", o."ss12000Id" AS "o_ss12000Id"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(coalesce(n."ss12000Id", n."id")) ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_ss12000Id" AS "ss12000Id",
                                pair."n_isActive" AS "isActive"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive", pair."o_ss12000Id" AS "ss12000Id") o
       WHERE n."isActive" AND (NOT o."isActive" OR o."ss12000Id" IS DISTINCT FROM n."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_unbury(r.s, 'Person', r.ids);
    END LOOP;
    -- Deactivated: the teacher's Duty of the active year leaves with them,
    -- and every activity and event naming them changes.
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."isActive" AS "n_isActive",
               o."isActive" AS "o_isActive"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive") o
       WHERE o."isActive" AND NOT n."isActive"
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bury(r.s, 'Duty', ARRAY(
        SELECT app.ss12000_duty_id(r.s, u, app.ss12000_active_year(r.s)) FROM unnest(r.ids) u));
      PERFORM app.ss12000_bump_activities(r.s, NULL, NULL, r.ids, false);
      -- Moved at commit (see "Locks" above), as the activities are: a sync's
      -- apply deactivates in the transaction of its memberships (R3-M1).
      PERFORM app.ss12000_defer_lessons(r.s, ARRAY(
        SELECT ct."calendarLessonId" FROM "CalendarLessonTeachers" ct WHERE ct."teacherId" = ANY (r.ids)));
    END LOOP;
    -- Reactivated: it returns.
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."isActive" AS "n_isActive",
               o."isActive" AS "o_isActive"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive") o
       WHERE n."isActive" AND NOT o."isActive"
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_unbury(r.s, 'Duty', ARRAY(
        SELECT app.ss12000_duty_id(r.s, u, app.ss12000_active_year(r.s)) FROM unnest(r.ids) u));
      PERFORM app.ss12000_bump(r.s, 'Duty', ARRAY(
        SELECT e."id" FROM "TeacherEmployments" e
         WHERE e."schoolId" = r.s AND e."userId" = ANY (r.ids) AND e."academicYearId" = app.ss12000_active_year(r.s)));
      PERFORM app.ss12000_bump_activities(r.s, NULL, NULL, r.ids, false);
      -- Moved at commit (see "Locks" above), as the activities are: a sync's
      -- apply deactivates in the transaction of its memberships (R3-M1).
      PERFORM app.ss12000_defer_lessons(r.s, ARRAY(
        SELECT ct."calendarLessonId" FROM "CalendarLessonTeachers" ct WHERE ct."teacherId" = ANY (r.ids)));
    END LOOP;
    -- The emitted id moved: everything that names the person moves (A5.3).
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."ss12000Id" AS "n_ss12000Id",
               n."isActive" AS "n_isActive", o."ss12000Id" AS "o_ss12000Id"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_ss12000Id" AS "ss12000Id",
                                pair."n_isActive" AS "isActive"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_ss12000Id" AS "ss12000Id") o
       WHERE o."ss12000Id" IS DISTINCT FROM n."ss12000Id" AND n."isActive"
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_groups(r.s, ARRAY(
        SELECT e."studentGroupId" FROM "StudentEnrollments" e WHERE e."studentId" = ANY (r.ids) AND e."studentGroupId" IS NOT NULL
        UNION SELECT m."studentGroupId" FROM "StudentGroupMembers" m WHERE m."studentId" = ANY (r.ids)));
      PERFORM app.ss12000_bump(r.s, 'Person', ARRAY(
        SELECT gs."studentId" FROM "GuardianStudents" gs WHERE gs."guardianId" = ANY (r.ids)
        UNION SELECT gs."guardianId" FROM "GuardianStudents" gs WHERE gs."studentId" = ANY (r.ids)));
      -- Moved at commit, as above.
      PERFORM app.ss12000_defer_lessons(r.s, ARRAY(
        SELECT cs."calendarLessonId" FROM "CalendarLessonStudents" cs WHERE cs."studentId" = ANY (r.ids)));
      -- The events that name them as not participating (ersättande grupper).
      PERFORM app.ss12000_bump_replaced(r.s, r.ids, NULL);
      PERFORM app.ss12000_bump(r.s, 'Duty', ARRAY(
        SELECT e."id" FROM "TeacherEmployments" e WHERE e."userId" = ANY (r.ids)));
    END LOOP;
    -- A pupil who moves class leaves the old class's events and joins the new
    -- one's: where a group of theirs replaces the subject, an event that
    -- named them as not participating no longer does, and one of the new
    -- class's does (ersättande grupper).
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."studentGroupId" AS "n_studentGroupId",
               o."studentGroupId" AS "o_studentGroupId"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids, array_agg(o."studentGroupId") || array_agg(n."studentGroupId") moved
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId",
                                pair."n_studentGroupId" AS "studentGroupId"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_studentGroupId" AS "studentGroupId") o
       WHERE o."studentGroupId" IS DISTINCT FROM n."studentGroupId"
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_replaced(r.s, r.ids, r.moved);
    END LOOP;
    -- Deactivated or reactivated: the gateway emits active pupils only, so
    -- the pupil leaves or rejoins every exception that names them.
    FOR r IN
      WITH pair AS MATERIALIZED (
        SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."isActive" AS "n_isActive",
               o."isActive" AS "o_isActive"
          FROM n FULL JOIN o ON o."id" = n."id")
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM pair
        CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive"
                             WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
        CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive") o
       WHERE o."isActive" IS DISTINCT FROM n."isActive"
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_replaced(r.s, r.ids, NULL);
    END LOOP;
  ELSE
    FOR r IN SELECT o."schoolId" s, array_agg(coalesce(o."ss12000Id", o."id")) ids FROM o WHERE o."isActive" GROUP BY 1 LOOP
      PERFORM app.ss12000_bury(r.s, 'Person', r.ids);
    END LOOP;
    -- A pupil's row deleted: the memberships went first (the cascade, whose
    -- own trigger moved the teaching groups' events), so which groups replaced
    -- what for the pupil is no longer known. Every event of the home class in
    -- a subject some group replaces in the event's läsår moves, in every
    -- läsår: the class may be added to a lesson of another (R3-L4).
    FOR r IN
      SELECT o."schoolId" s, array_agg(DISTINCT o."studentGroupId") classes FROM o
       WHERE o."isActive" AND o."studentGroupId" IS NOT NULL
       GROUP BY 1
    LOOP
      SELECT array_agg(g."replacesSubjectId" ORDER BY g."id"), array_agg(g."academicYearId" ORDER BY g."id")
        INTO subjects, years
        FROM "StudentGroups" g
       WHERE g."schoolId" = r.s AND g."replacesSubjectId" IS NOT NULL;
      IF subjects IS NOT NULL THEN
        PERFORM app.ss12000_bump_replaced(r.s, NULL, r.classes, subjects, years);
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

-- ss12000_v_years: 1 statement
CREATE OR REPLACE FUNCTION app.ss12000_v_years()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT n."id" AS n_id, o."id" AS o_id, n."schoolId" AS "n_schoolId", n."isActive" AS "n_isActive",
             n."startDate" AS "n_startDate", n."endDate" AS "n_endDate", o."isActive" AS "o_isActive",
             o."startDate" AS "o_startDate", o."endDate" AS "o_endDate"
        FROM n FULL JOIN o ON o."id" = n."id")
    SELECT n."schoolId" s, n."id" y, o."isActive" was_active, n."isActive" is_active
      FROM pair
      CROSS JOIN LATERAL (SELECT pair.n_id AS "id", pair."n_schoolId" AS "schoolId", pair."n_isActive" AS "isActive",
                              pair."n_startDate" AS "startDate", pair."n_endDate" AS "endDate"
                           WHERE pair.n_id IS NOT NULL AND pair.o_id IS NOT NULL) n
      CROSS JOIN LATERAL (SELECT pair."o_isActive" AS "isActive", pair."o_startDate" AS "startDate",
                              pair."o_endDate" AS "endDate") o
     WHERE (n."isActive", n."startDate", n."endDate") IS DISTINCT FROM (o."isActive", o."startDate", o."endDate")
  LOOP
    IF app.ss12000_year_is_emitted(r.y) THEN
      PERFORM app.ss12000_bump_groups(r.s, ARRAY(SELECT g."id" FROM "StudentGroups" g WHERE g."academicYearId" = r.y));
      PERFORM app.ss12000_bump_lessons(r.s, ARRAY(
        SELECT c."id" FROM "CalendarLessons" c JOIN "StudentGroups" g ON g."id" = c."studentGroupId" WHERE g."academicYearId" = r.y));
    END IF;
    IF r.is_active THEN
      PERFORM app.ss12000_bump_activities(r.s, NULL, NULL, NULL, true);
      PERFORM app.ss12000_bump(r.s, 'Duty', ARRAY(SELECT e."id" FROM "TeacherEmployments" e WHERE e."academicYearId" = r.y));
      PERFORM app.ss12000_unbury(r.s, 'Duty', ARRAY(SELECT e."id" FROM "TeacherEmployments" e WHERE e."academicYearId" = r.y));
    ELSIF r.was_active THEN
      -- v2 serves the active year's activities and duties; this year's go.
      PERFORM app.ss12000_bury(r.s, 'Activity', ARRAY(
        SELECT m."id" FROM "MasterLessons" m WHERE m."academicYearId" = r.y
        UNION SELECT p."masterLessonId" FROM "PublishedLessons" p WHERE p."academicYearId" = r.y));
      PERFORM app.ss12000_bury(r.s, 'Duty', ARRAY(
        SELECT app.ss12000_duty_id(r.s, e."userId", r.y) FROM "TeacherEmployments" e WHERE e."academicYearId" = r.y
        UNION SELECT e."id" FROM "TeacherEmployments" e WHERE e."academicYearId" = r.y));
    END IF;
  END LOOP;
  RETURN NULL;
END
$function$;
