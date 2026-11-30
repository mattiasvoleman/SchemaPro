-- The two trigger functions as they stood before 20270318090000 (the differential proof installs them inside a rolled-back transaction: probe-ss12000-triggar.ts).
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
        SELECT c."id" FROM "CalendarLessons" c JOIN "StudentGroups" g ON g."id" = c."studentGroupId"
         WHERE c."id" = ANY (coalesce(r.adhoc, ARRAY[]::uuid[])) AND g."academicYearId" = app.ss12000_active_year(r.s)
           AND NOT EXISTS (SELECT 1 FROM "PublicationPendingRemovals" pr WHERE pr."calendarLessonId" = c."id")));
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
$function$

;
CREATE OR REPLACE FUNCTION app.ss12000_v_lesson_parts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record; ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF TG_OP <> 'DELETE' THEN
    ids := ids || ARRAY(SELECT x."calendarLessonId" FROM n x);
  END IF;
  IF TG_OP <> 'INSERT' THEN
    ids := ids || ARRAY(SELECT x."calendarLessonId" FROM o x);
  END IF;
  FOR r IN SELECT c."schoolId" s, array_agg(c."id") ids FROM "CalendarLessons" c WHERE c."id" = ANY (ids) GROUP BY 1 LOOP
    PERFORM app.ss12000_bump_lessons(r.s, r.ids);
    -- An ad-hoc lesson's own Activity carries its groups; a pending removal
    -- decides whether the lesson is ad-hoc at all.
    IF TG_TABLE_NAME IN ('CalendarLessonGroups', 'PublicationPendingRemovals') THEN
      PERFORM app.ss12000_bump(r.s, 'Activity', ARRAY(
        SELECT c."id" FROM "CalendarLessons" c JOIN "StudentGroups" g ON g."id" = c."studentGroupId"
         WHERE c."id" = ANY (r.ids) AND c."masterLessonId" IS NULL AND g."academicYearId" = app.ss12000_active_year(r.s)
           AND NOT EXISTS (SELECT 1 FROM "PublicationPendingRemovals" pr WHERE pr."calendarLessonId" = c."id")));
    END IF;
    IF TG_TABLE_NAME = 'PublicationPendingRemovals' THEN
      IF TG_OP = 'INSERT' THEN
        PERFORM app.ss12000_bury(r.s, 'AdhocActivity', r.ids);
      ELSIF TG_OP = 'DELETE' THEN
        PERFORM app.ss12000_unbury(r.s, 'AdhocActivity', ARRAY(
          SELECT c."id" FROM "CalendarLessons" c WHERE c."id" = ANY (r.ids) AND c."masterLessonId" IS NULL));
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END
$function$

;
