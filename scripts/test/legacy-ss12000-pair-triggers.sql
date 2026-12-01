-- SS12000:s triggerfunktioner som de stod före 20270321090000 (E9, SS12000:s triggrar): de 25 funktioner som parar ändringstabellerna n och o med `n JOIN o ON o."id" = n."id"`.
-- Prober (probe-ss12000-par.ts, probe-ss12000-planer.ts, probe-ss12000-varldar.ts) installerar dem för att visa att de nya ger samma resultat och att de gamla blir en nästlad slinga
-- när anslutningens första skrivning rörde en rad. Utdraget ur en databas med alla migreringar före 20270321090000 (pg_get_functiondef); ändra inte för hand.

CREATE OR REPLACE FUNCTION app.ss12000_v_absence_timezone()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n."id" s FROM n JOIN o ON o."id" = n."id" WHERE n."timezone" IS DISTINCT FROM o."timezone"
  LOOP
    CONTINUE WHEN NOT app.attendance_recorded_as_shared(r.s);
    PERFORM app.ss12000_bump(r.s, 'Absence', app.ss12000_absence_emitted(r.s, ARRAY(
      SELECT a."id" FROM "AbsenceReports" a WHERE a."schoolId" = r.s)));
  END LOOP;
  RETURN NULL;
END
$function$;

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
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids
        FROM n JOIN o ON o."id" = n."id"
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

CREATE OR REPLACE FUNCTION app.ss12000_v_attendance_lessons()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n."schoolId" s, array_agg(n."id") lessons
      FROM n JOIN o ON o."id" = n."id"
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
    SELECT n."schoolId" s,
           array_agg(n."id") FILTER (WHERE (o."isActive" AND o."role" = 'STUDENT')
                                       AND NOT (n."isActive" AND n."role" = 'STUDENT')) gone,
           array_agg(n."id") FILTER (WHERE (n."isActive" AND n."role" = 'STUDENT')
                                       AND NOT (o."isActive" AND o."role" = 'STUDENT')) back,
           array_agg(n."id") FILTER (WHERE (n."isActive" AND n."role" = 'STUDENT')
                                       AND (o."isActive" AND o."role" = 'STUDENT')
                                       AND n."ss12000Id" IS DISTINCT FROM o."ss12000Id") relinked
      FROM n JOIN o ON o."id" = n."id"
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
    SELECT DISTINCT n."schoolId" s
      FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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
    SELECT DISTINCT x."schoolId" s FROM n x JOIN o y ON y."id" = x."id"
     WHERE x."gradeLevel" IS DISTINCT FROM y."gradeLevel" AND app.ss12000_year_is_emitted(x."academicYearId")
  LOOP
    IF (SELECT count(*) FROM "SchoolUnits" u WHERE u."schoolId" = r.s) > 1 THEN
      PERFORM app.ss12000_school_units_moved(r.s, app.ss12000_organisation_ids(r.s));
    END IF;
  END LOOP;
  RETURN NULL;
END
$function$;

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
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
       WHERE (n."name", n."kind", n."gradeLevel", n."academicYearId", n."ss12000Id")
             IS DISTINCT FROM (o."name", o."kind", o."gradeLevel", o."academicYearId", o."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_groups(r.s, r.ids);
    END LOOP;
    FOR r IN
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, n."id" g, o."academicYearId" was_y, n."academicYearId" y,
             o."replacesSubjectId" was, n."replacesSubjectId" now
        FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, n."id" g, o."academicYearId" was_y, n."academicYearId" y
        FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(coalesce(o."ss12000Id", o."id")) old_ids, array_agg(coalesce(n."ss12000Id", n."id")) new_ids
        FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids,
             array_agg(n."id") FILTER (WHERE n."masterLessonId" IS NULL) adhoc,
             array_agg(n."id") FILTER (WHERE n."masterLessonId" IS NOT NULL AND o."masterLessonId" IS NULL) keyed
        FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s,
             array_agg(n."id") FILTER (WHERE NOT n."isParked") live,
             array_agg(n."id") FILTER (WHERE n."isParked") parked
        FROM n JOIN o ON o."id" = n."id"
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
    FOR r IN SELECT DISTINCT x."schoolId" s FROM n x JOIN o y ON y."id" = x."id" WHERE x."publishMode" IS DISTINCT FROM y."publishMode" LOOP
      PERFORM app.ss12000_publish_mode_switched(r.s);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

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
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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

CREATE OR REPLACE FUNCTION app.ss12000_v_school_types()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_TABLE_NAME = 'LocalTimplans' THEN
    FOR r IN SELECT DISTINCT x."schoolId" s FROM n x JOIN o y ON y."id" = x."id" WHERE x."schoolForm" IS DISTINCT FROM y."schoolForm" LOOP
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
      SELECT DISTINCT u.s FROM n x JOIN o y ON y."id" = x."id"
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

CREATE OR REPLACE FUNCTION app.ss12000_v_schools()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN SELECT n."id" s FROM n JOIN o ON o."id" = n."id" WHERE n."name" IS DISTINCT FROM o."name" LOOP
    PERFORM app.ss12000_bump(r.s, 'Organisation', ARRAY[r.s]);
  END LOOP;
  RETURN NULL;
END
$function$;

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
      SELECT x."schoolId" s, y."organisationIds" old_orgs, x."organisationIds" new_orgs,
             y."schoolUnitCodes" IS DISTINCT FROM x."schoolUnitCodes" codes_moved
        FROM n x JOIN o y ON y."id" = x."id"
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

CREATE OR REPLACE FUNCTION app.ss12000_v_split_employments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT x."schoolId" s, array_agg(x."id") posts FROM n x JOIN o y ON y."id" = x."id"
     WHERE (x."employmentPercent", x."userId", x."academicYearId") IS DISTINCT FROM (y."employmentPercent", y."userId", y."academicYearId")
     GROUP BY 1
  LOOP
    PERFORM app.ss12000_reconcile_split_duties(r.s, r.posts, NULL);
  END LOOP;
  RETURN NULL;
END
$function$;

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
      SELECT DISTINCT x."schoolId" s FROM n x JOIN o y ON y."id" = x."id"
       WHERE x."shareEmploymentWithIntegrations" IS DISTINCT FROM y."shareEmploymentWithIntegrations"
          OR (x."shareEmploymentWithIntegrations" AND x."fullTimeAnnualHours" IS DISTINCT FROM y."fullTimeAnnualHours")
    LOOP
      PERFORM app.ss12000_reconcile_split_duties(r.s, app.ss12000_posts_with_periods(r.s, app.ss12000_active_year(r.s), NULL), NULL);
    END LOOP;
  END IF;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION app.ss12000_v_split_users()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT x."schoolId" s, array_agg(x."id") users FROM n x JOIN o y ON y."id" = x."id"
     WHERE x."isActive" IS DISTINCT FROM y."isActive" AND x."schoolId" IS NOT NULL
     GROUP BY 1
  LOOP
    PERFORM app.ss12000_reconcile_split_duties(r.s, app.ss12000_posts_with_periods(r.s, NULL, r.users), NULL);
  END LOOP;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION app.ss12000_v_split_years()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT x."schoolId" s, x."id" y FROM n x JOIN o z ON z."id" = x."id"
     WHERE (x."isActive", x."startDate", x."endDate") IS DISTINCT FROM (z."isActive", z."startDate", z."endDate")
  LOOP
    PERFORM app.ss12000_reconcile_split_duties(r.s, app.ss12000_posts_with_periods(r.s, r.y, NULL), NULL);
  END LOOP;
  RETURN NULL;
END
$function$;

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
      SELECT DISTINCT x."schoolId" s FROM n x JOIN o y ON y."id" = x."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
       WHERE (n."name", n."nationalCode") IS DISTINCT FROM (o."name", o."nationalCode") GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Syllabus', r.ids);
    END LOOP;
    FOR r IN
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
       WHERE (n."firstName", n."lastName", n."email", n."role", n."isActive", n."ss12000Id")
             IS DISTINCT FROM (o."firstName", o."lastName", o."email", o."role", o."isActive", o."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump(r.s, 'Person', r.ids);
    END LOOP;
    -- Deactivated, or relinked: the id the consumer had is gone.
    FOR r IN
      SELECT o."schoolId" s, array_agg(coalesce(o."ss12000Id", o."id")) ids FROM n JOIN o ON o."id" = n."id"
       WHERE o."isActive" AND (NOT n."isActive" OR o."ss12000Id" IS DISTINCT FROM n."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bury(r.s, 'Person', r.ids);
    END LOOP;
    -- Live again under an id: no longer deleted.
    FOR r IN
      SELECT n."schoolId" s, array_agg(coalesce(n."ss12000Id", n."id")) ids FROM n JOIN o ON o."id" = n."id"
       WHERE n."isActive" AND (NOT o."isActive" OR o."ss12000Id" IS DISTINCT FROM n."ss12000Id")
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_unbury(r.s, 'Person', r.ids);
    END LOOP;
    -- Deactivated: the teacher's Duty of the active year leaves with them,
    -- and every activity and event naming them changes.
    FOR r IN
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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
      SELECT n."schoolId" s, array_agg(n."id") ids, array_agg(o."studentGroupId") || array_agg(n."studentGroupId") moved
        FROM n JOIN o ON o."id" = n."id"
       WHERE o."studentGroupId" IS DISTINCT FROM n."studentGroupId"
       GROUP BY 1
    LOOP
      PERFORM app.ss12000_bump_replaced(r.s, r.ids, r.moved);
    END LOOP;
    -- Deactivated or reactivated: the gateway emits active pupils only, so
    -- the pupil leaves or rejoins every exception that names them.
    FOR r IN
      SELECT n."schoolId" s, array_agg(n."id") ids FROM n JOIN o ON o."id" = n."id"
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

CREATE OR REPLACE FUNCTION app.ss12000_v_years()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n."schoolId" s, n."id" y, o."isActive" was_active, n."isActive" is_active
      FROM n JOIN o ON o."id" = n."id"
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
