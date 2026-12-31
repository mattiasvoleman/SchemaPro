-- Kommande: the write right of many (group, subject) pairs in one call.
--
-- The staff list says of every task whether the reader may change it, and asked app.writes_coming_task once per pair. Each call read the teacher's coming lessons again. A school with many
-- groups has hundreds of pairs in a list, and the list of a teacher took over a second.
--
-- app.coming_pairs_written(groups, subjects) takes the two arrays pairwise and answers the pairs the caller writes. The coming lessons are read at most once (MATERIALIZED), and only
-- when a pair is not already answered by the class teacher's groups or the posts. Those two are not materialized and are read once a pair, which costs little.
--
-- The rule is moved, not changed, and is now written once: app.writes_coming_task asks the new function about its one pair. The policies of "ComingTasks" keep calling it, and its grants
-- stay as they are.
--
-- ## Beside the live API
--
-- Functions only: no table is locked and no row is read or written. The API before this one calls app.writes_coming_task alone and gets the same answers.

CREATE FUNCTION app.coming_pairs_written(p_groups uuid[], p_subjects uuid[]) RETURNS TABLE ("groupId" uuid, "subjectId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH me AS (
    SELECT app.current_user_id() AS id, app.current_school_id() AS school
     WHERE app.current_user_id() IS NOT NULL
       AND (app.current_user_role() = 'TEACHER' OR app.current_user_teaches())
  ),
  asked AS (
    SELECT DISTINCT a.group_id, a.subject_id, g."halfOfId" AS class_id, g."academicYearId" AS year_id
      FROM me
     CROSS JOIN unnest(p_groups, p_subjects) AS a(group_id, subject_id)
      JOIN "StudentGroups" g ON g."id" = a.group_id AND g."schoolId" = me.school
  ),
  mentored AS (
    SELECT a."studentGroupId" AS group_id
      FROM me
      JOIN "ClassTeacherAppointments" a ON a."schoolId" = me.school AND a."userId" = me.id
  ),
  posts AS (
    SELECT p."academicYearId" AS year_id, p."studentGroupId" AS group_id, p."subjectId" AS subject_id
      FROM me
      JOIN "TeachingRequirements" p ON p."schoolId" = me.school
     WHERE me.id IN (p."teacherId", p."coTeacherId")
        OR EXISTS (SELECT 1 FROM "TeachingRequirementShares" s
                    WHERE s."requirementId" = p."id" AND s."schoolId" = me.school AND s."teacherId" = me.id)
  ),
  taught AS MATERIALIZED (
    SELECT DISTINCT x.group_id, l."subjectId" AS subject_id
      FROM me
      JOIN "CalendarLessonTeachers" t ON t."schoolId" = me.school AND t."teacherId" = me.id AND t."role" <> 'SUBSTITUTE'
      JOIN "CalendarLessons" l ON l."id" = t."calendarLessonId" AND l."schoolId" = t."schoolId" AND l."date" >= app.school_today()
     CROSS JOIN LATERAL (
       SELECT l."studentGroupId" AS group_id
       UNION ALL
       SELECT c."studentGroupId" FROM "CalendarLessonGroups" c WHERE c."calendarLessonId" = l."id" AND c."schoolId" = l."schoolId"
     ) x
     -- An activity's replacement lesson (an exam's invigilators, a theme day's leaders) is no teaching of the subject.
     WHERE NOT EXISTS (SELECT 1 FROM "ScheduleActivityLessons" r WHERE r."calendarLessonId" = l."id" AND r."schoolId" = l."schoolId")
  )
  SELECT a.group_id, a.subject_id
    FROM asked a
   WHERE EXISTS (SELECT 1 FROM mentored m WHERE m.group_id IN (a.group_id, a.class_id))
      OR EXISTS (SELECT 1 FROM posts p WHERE p.year_id = a.year_id AND p.subject_id = a.subject_id AND p.group_id IN (a.group_id, a.class_id))
      OR EXISTS (SELECT 1 FROM taught x WHERE x.subject_id = a.subject_id AND x.group_id IN (a.group_id, a.class_id))
$$;

CREATE OR REPLACE FUNCTION app.writes_coming_task(p_group uuid, p_subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (SELECT 1 FROM app.coming_pairs_written(ARRAY[p_group], ARRAY[p_subject]))
$$;

COMMENT ON FUNCTION app.coming_pairs_written(uuid[], uuid[]) IS
  'Kommande (20270422090000): of the (group, subject) pairs, those the calling teacher writes a task of: its klasslärare, its post''s teacher, or a teacher of a coming lesson of it who is not its substitute.';
COMMENT ON FUNCTION app.writes_coming_task(uuid, uuid) IS
  'Kommande (20270422090000): whether the calling teacher writes a task of the group and subject, as app.coming_pairs_written answers it.';

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.coming_pairs_written(uuid[], uuid[]) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.coming_pairs_written(uuid[], uuid[]) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.coming_pairs_written(uuid[], uuid[]) TO "app_authenticated";
  END IF;
END
$$;
