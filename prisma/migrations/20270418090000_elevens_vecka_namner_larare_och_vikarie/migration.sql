-- Elevens vecka säger vem som håller lektionen.
--
-- GET /api/v1/family/schedule answers a pupil about themselves too. The teachers and the substitute flag come from
-- app.family_lesson_staff, as for a guardian: by the school's publicTeacherDisplay, nobody on a substituted or
-- cancelled lesson. A teacher with a protected identity is never named to a pupil, as in the pupil's calendar feed.
--
-- The pupil's arm is the pupil's week and no more: a teaching group's lesson (its own group or an extra one), a lesson
-- that names them (an arrival of a day's move is such a row), and the home class's on the days the class history names
-- it; never one a replacing group or a day's move takes them off (app.current_student_replaced_lesson_ids, which the
-- pupil's row security asks too). Every read of the calendar names the school.
--
-- The function keeps its owner and its grants. A guardian's and an administrator's answers are unchanged.
CREATE OR REPLACE FUNCTION app.family_lesson_staff(p_lesson_ids uuid[])
RETURNS TABLE (lesson_id uuid, substitute boolean, labels text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH me AS (
    SELECT app.current_school_id() AS school,
           app.current_user_role() AS role,
           app.current_user_id() AS id,
           app.current_user_group_id() AS home,
           -- Each arm's own lists are asked for that role alone: for anybody else they are work for nothing (the guardian's
           -- cost a call per extra-group and named-pupil row of the school), and the NULL reaches an arm that is false.
           CASE WHEN app.current_user_role() = 'STUDENT' THEN app.current_student_teaching_group_ids() END AS teaching,
           CASE WHEN app.current_user_role() = 'STUDENT' THEN app.current_student_replaced_lesson_ids() END AS off,
           CASE WHEN app.current_user_role() = 'GUARDIAN' THEN app.current_guardian_group_ids() END AS groups,
           CASE WHEN app.current_user_role() = 'GUARDIAN' THEN app.current_guardian_lesson_ids() END AS lessons
  ),
  cfg AS (
    SELECT coalesce(
             (SELECT s."publicTeacherDisplay" FROM "PublicationSettings" s, me WHERE s."schoolId" = me.school),
             'NONE'::"TeacherDisplay") AS display
  ),
  reach AS (
    SELECT cl."id"
      FROM "CalendarLessons" cl, me
     WHERE cl."id" = ANY (p_lesson_ids)
       AND me.school IS NOT NULL
       AND cl."schoolId" = me.school
       AND (
             me.role = 'SCHOOL_ADMIN'
          OR (me.role = 'GUARDIAN' AND (cl."studentGroupId" = ANY (me.groups) OR cl."id" = ANY (me.lessons)))
          OR (me.role = 'STUDENT'
              AND NOT (cl."id" = ANY (me.off))
              AND (
                    cl."studentGroupId" = ANY (me.teaching)
                 OR EXISTS (SELECT 1 FROM "CalendarLessonStudents" s
                             WHERE s."calendarLessonId" = cl."id" AND s."schoolId" = me.school AND s."studentId" = me.id)
                 OR EXISTS (SELECT 1 FROM "CalendarLessonGroups" x
                             WHERE x."calendarLessonId" = cl."id" AND x."schoolId" = me.school
                               AND x."studentGroupId" = ANY (me.teaching))
                 OR (    (    cl."studentGroupId" = me.home
                           OR EXISTS (SELECT 1 FROM "CalendarLessonGroups" x
                                       WHERE x."calendarLessonId" = cl."id" AND x."schoolId" = me.school
                                         AND x."studentGroupId" = me.home))
                     AND EXISTS (SELECT 1 FROM "StudentEnrollments" e
                                  WHERE e."studentId" = me.id AND e."schoolId" = me.school AND e."studentGroupId" = me.home
                                    AND e."validFrom" <= cl."date" AND (e."validTo" IS NULL OR cl."date" < e."validTo")))
              ))
       )
  )
  SELECT l.lesson_id, l.substitute, l.labels
    FROM me, cfg,
         app.family_lesson_labels(me.school, cfg.display, ARRAY(SELECT r."id" FROM reach r), coalesce(me.role = 'STUDENT', false)) l
$$;

COMMENT ON FUNCTION app.family_lesson_staff(uuid[]) IS
  'For the family''s week: whether a substitute holds each lesson, and its teachers by the school''s publicTeacherDisplay. An administrator: any lesson of the school. A guardian: a child''s. A pupil: those of their own week, a protected teacher left out. The API alone calls it.';
