-- Elevens lektion för dagen: kanten i g562 L-1, en elev som står kvar genom sin klass (E9, beslutet 2026-12-05).
--
-- 20270323090000 lät en närvaromarkering på lektionen hindra Ångra bara när ankomstens rad är flyttens. En elev kan stå kvar på lektionen ändå: elevens klass har lagts till
-- på den, eller en undervisningsgrupp eleven går i. Då nekades Ångra (LM415) fast eleven blir kvar och markeringen med dem. Ångra frågar nu, efter att flytten tagits bort,
-- om lektionen fortfarande är elevens (app.calendar_feed_pupil_lessons: klass, grupper, namngivna och ersättande grupper, som elevens schema); en nekan rullar tillbaka
-- borttagningen med resten.
--
-- Bara kroppen av app.lesson_pupil_move_undo byts (CREATE OR REPLACE bevarar ägare, GRANT och kommentar). Ingen tabell låses. Migreringen avbryts om funktionen har en annan
-- kropp än den den skrevs mot (md5).

DO $$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'app.lesson_pupil_move_undo(uuid)'::regprocedure) IS DISTINCT FROM 'ede0757599ea13969a061b044ead93aa' THEN
    RAISE EXCEPTION 'app.lesson_pupil_move_undo har en annan kropp än den migreringen skrevs mot: stoppad, inget ändrat';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app.lesson_pupil_move_undo(p_move uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  school uuid := app.current_school_id();
  m "LessonPupilMoves";
  on_day date;
  ends_at timestamptz;
  to_day date;
  carried boolean;
  marked boolean;
BEGIN
  IF app.current_user_id() IS NULL OR school IS NULL THEN
    RAISE EXCEPTION 'LESSON_MOVE_NOT_ALLOWED: bara personal ångrar en flytt' USING ERRCODE = 'LM403';
  END IF;
  SELECT * INTO m FROM "LessonPupilMoves" WHERE "id" = p_move AND "schoolId" = school;
  IF m."id" IS NULL THEN
    RAISE EXCEPTION 'LESSON_MOVE_NOT_FOUND: flytten finns inte' USING ERRCODE = 'LM404';
  END IF;

  PERFORM 1 FROM "CalendarLessons"
   WHERE "id" IN (m."fromLessonId", m."toLessonId") AND "schoolId" = school
   ORDER BY "id"
     FOR NO KEY UPDATE;
  -- Gone while this waited (a lapse, or another Ångra).
  IF NOT EXISTS (SELECT 1 FROM "LessonPupilMoves" WHERE "id" = p_move) THEN
    RAISE EXCEPTION 'LESSON_MOVE_NOT_FOUND: flytten finns inte' USING ERRCODE = 'LM404';
  END IF;

  SELECT l."date", l."endsAt" INTO on_day, ends_at FROM "CalendarLessons" l WHERE l."id" = m."fromLessonId";
  IF NOT app.lesson_move_may(m."studentId", ARRAY[m."fromLessonId", m."toLessonId"], on_day) THEN
    RAISE EXCEPTION 'LESSON_MOVE_NOT_ALLOWED: du får inte ångra den här flytten' USING ERRCODE = 'LM403';
  END IF;
  IF on_day < app.school_today() THEN
    RAISE EXCEPTION 'LESSON_MOVE_IN_THE_PAST: en flytt ångras för i dag eller senare' USING ERRCODE = 'LM414';
  END IF;
  -- Ångra puts the pupil's mark back on the lesson they were moved from, with
  -- its author and time: once that lesson is over, only those who may save its
  -- register may do it (the source's teacher, an administrator with Drift).
  IF ends_at <= now() AND NOT app.lesson_move_may_correct(m."fromLessonId") THEN
    RAISE EXCEPTION 'LESSON_MOVE_LESSON_OVER: lektionen eleven flyttades från är slut, så flytten ångras bara av en administratör med Drift eller en lärare på den lektionen'
      USING ERRCODE = 'LM416';
  END IF;
  -- Moved on from the lesson this move put the pupil on: that move is Ångra'd first.
  -- Read after the lock of the lesson, which a move on takes too.
  IF EXISTS (SELECT 1 FROM "LessonPupilMoves" later
              WHERE later."studentId" = m."studentId" AND later."schoolId" = school AND later."fromLessonId" = m."toLessonId") THEN
    RAISE EXCEPTION 'LESSON_MOVE_EXISTS: eleven är redan flyttad vidare från lektionen, ångra den flytten först' USING ERRCODE = 'LM409';
  END IF;

  -- A mark on the lesson the move put the pupil on stays theirs when they stay on
  -- it: the lesson names them (the row is the lesson's, moveId NULL), or their class
  -- or a teaching group of theirs is on it. It holds Ångra only when the pupil is
  -- off the lesson once the move is gone, which is asked after the move is taken
  -- away, as the lesson reads them then: a refusal here rolls the removal back with
  -- the rest. Read after the lessons' locks, which the writers of who attends take.
  carried := EXISTS (SELECT 1 FROM "CalendarLessonStudents" n WHERE n."moveId" = m."id");
  marked := EXISTS (SELECT 1 FROM "AttendanceRecords" a
              WHERE a."calendarLessonId" = m."toLessonId" AND a."studentId" = m."studentId"
                AND a."schoolId" = school AND a."status" <> 'UNKNOWN');
  SELECT l."date" INTO to_day FROM "CalendarLessons" l WHERE l."id" = m."toLessonId";

  PERFORM app.lesson_pupil_move_remove(p_move, true);

  IF carried AND marked AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(app.calendar_feed_pupil_lessons(school, m."studentId", to_day, to_day, 'UTC', 'NONE')) AS theirs
        WHERE theirs ->> 'id' = m."toLessonId"::text) THEN
    RAISE EXCEPTION 'LESSON_MOVE_HAS_ATTENDANCE: eleven har redan en närvaromarkering på lektionen de flyttats till'
      USING ERRCODE = 'LM415';
  END IF;
END
$$;

-- The function's comment is the one it was given with the door (20270122091000); it said that a mark on the target lesson refuses Ångra whatever the pupil does after it. It is the pupil's
-- leaving the lesson that refuses, and the lesson that names them or carries their class or group is one they do not leave (20270323090000, and above).
COMMENT ON FUNCTION app.lesson_pupil_move_undo(uuid) IS
  'Ångrar en flytt: tar bort den (ankomsten går med) och lägger tillbaka elevens markering på källan om ingen skrivit en ny. Vägras (LM415) när eleven har en markering på mållektionen och lämnar den när flytten är borta, alltså när lektionen inte längre är deras: en markering på en lektion som nämner eleven, eller som eleven går på genom sin klass eller en grupp, hindrar inte, (LM414) när källektionens dag är förbi, och (LM416) när källektionen är slut och den som ångrar varken är en administratör med Drift eller en lärare på den.';
