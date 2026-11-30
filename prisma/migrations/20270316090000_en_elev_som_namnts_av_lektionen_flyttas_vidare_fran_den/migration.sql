-- Elev som flyttats hit, nämnts av lektionen och flyttats vidare (E9, g551 L-4).
--
-- En lektion som börjar nämna en elev som redan flyttats dit för dagen tar över
-- ankomstens rad (CalendarLessonStudents.moveId blir NULL; flytten finns kvar och
-- döljer eleven från sin ursprungslektion, och en Ångra lämnar eleven på raden).
-- En flytt vidare från den lektionen (p_from) tog bort den första flytten ("flytten
-- vidare behåller första flyttens källa"), men raden som lektionen äger blev kvar:
-- eleven stod på lektionen som nämner dem och på den de flyttats vidare till.
--
-- Nu räknas en flytt som det som bär eleven på p_from bara så länge ankomstens rad
-- är flyttens. Annars är p_from där eleven är, flytten vidare görs därifrån och den
-- första flytten står kvar: eleven är flyttad från lektionen som nämner dem. Svaret
-- och refuseringarna är de samma; en flytt vars ankomst en annan skrivare tar över
-- medan den här väntade på lektionernas lås svarar LM409 (försök igen), som en flytt
-- som ändrades.
--
-- Flyttarna av en elev är nu en väg, inte en enda flytt: efter detta kan eleven ha
-- en flytt hit (S>E) och en vidare härifrån (E>T), så att en lektion som nämner
-- eleven kan stå mitt i. Två saker följer av det, och båda hålls av databasen:
--   * en flytt går inte till en lektion som eleven redan flyttats ifrån (S>E, E>T,
--     T>S lämnade eleven på ingen lektion alls), och inte ifrån en som eleven
--     redan flyttats ifrån; vägen tillbaka är Ångra;
--   * en Ångra tar inte bort en flytt som eleven flyttats vidare ifrån (Ångra av
--     S>E medan E>T står lämnade eleven på S och T): den senaste flytten ångras
--     först, som en stapel. Båda nekar med LM409 LESSON_MOVE_EXISTS, som dörren
--     redan svarar och som webben redan har en text för.
--
-- Bara funktionskropparna av app.lesson_pupil_move och app.lesson_pupil_move_undo
-- byts (CREATE OR REPLACE bevarar ägare, GRANT och kommentar). Ingen tabell låses.

CREATE OR REPLACE FUNCTION app.lesson_pupil_move(p_student uuid, p_from uuid, p_to uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  me uuid := app.current_user_id();
  school uuid := app.current_school_id();
  actor text := app.current_user_role()::text;
  prev "LessonPupilMoves";
  origin uuid;
  origin_date date;
  origin_ends timestamptz;
  leaving uuid;
  leaving_ends timestamptz;
  mark record;
  displaced jsonb;
  new_id uuid;
BEGIN
  IF me IS NULL OR school IS NULL OR actor NOT IN ('SCHOOL_ADMIN', 'TEACHER') THEN
    RAISE EXCEPTION 'LESSON_MOVE_NOT_ALLOWED: bara personal flyttar en elev' USING ERRCODE = 'LM403';
  END IF;
  IF p_from = p_to THEN
    RAISE EXCEPTION 'LESSON_MOVE_NOT_PARALLEL: en elev flyttas till en annan lektion' USING ERRCODE = 'LM412';
  END IF;

  -- Where the pupil started: the lesson itself, or the source of the move
  -- that put them on p_from. A move puts them there only while the arrival
  -- row is the move's (moveId). A lesson that names the pupil takes the row
  -- over (E9: the arrival becomes a copy of the lesson's own, with the move
  -- kept, and an Ångra of the move leaves the pupil on the lesson), and from
  -- then on p_from is where the pupil is by the lesson's own say: a move on
  -- starts there, and the first move stays, so that the pupil is moved off
  -- the lesson that names them. Taking the first move away instead left the
  -- pupil standing on the lesson that names them and on the one they went on to.
  SELECT m.* INTO prev FROM "LessonPupilMoves" m
   WHERE m."toLessonId" = p_from AND m."studentId" = p_student AND m."schoolId" = school
     AND EXISTS (SELECT 1 FROM "CalendarLessonStudents" n WHERE n."moveId" = m."id");
  origin := coalesce(prev."fromLessonId", p_from);

  -- The lessons, in id order, before anything else: a register save, a
  -- cancellation and another move all queue here (FOR NO KEY UPDATE conflicts
  -- with the FOR SHARE the register takes and with every update).
  PERFORM 1 FROM "CalendarLessons"
   WHERE "id" IN (p_from, p_to, origin) AND "schoolId" = school
   ORDER BY "id"
     FOR NO KEY UPDATE;
  IF (SELECT count(*) FROM "CalendarLessons" WHERE "id" IN (p_from, p_to, origin) AND "schoolId" = school)
     <> (SELECT count(DISTINCT x) FROM unnest(ARRAY[p_from, p_to, origin]) AS x) THEN
    RAISE EXCEPTION 'LESSON_MOVE_LESSON_NOT_FOUND: lektionen finns inte i skolan' USING ERRCODE = 'LM404';
  END IF;

  -- The move may have been undone or changed while this waited, or its arrival
  -- taken over by a lesson that names the pupil (read again: the row is the
  -- lesson's now, and the answer above was another one).
  IF prev."id" IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM "LessonPupilMoves" WHERE "id" = prev."id")
       OR NOT EXISTS (SELECT 1 FROM "CalendarLessonStudents" n WHERE n."moveId" = prev."id")) THEN
    RAISE EXCEPTION 'LESSON_MOVE_CHANGED: flytten ändrades just nu, försök igen' USING ERRCODE = 'LM409';
  END IF;

  SELECT l."date", l."endsAt" INTO origin_date, origin_ends FROM "CalendarLessons" l WHERE l."id" = origin;
  IF NOT app.lesson_move_may(p_student, ARRAY[origin, p_from, p_to], origin_date) THEN
    RAISE EXCEPTION 'LESSON_MOVE_NOT_ALLOWED: du får inte flytta den här eleven' USING ERRCODE = 'LM403';
  END IF;
  IF origin_date < app.school_today() THEN
    RAISE EXCEPTION 'LESSON_MOVE_IN_THE_PAST: en flytt görs för i dag eller senare' USING ERRCODE = 'LM414';
  END IF;
  -- The day is not the hour: a lesson that ended this morning is still
  -- today's. Its register is its teachers' to change. now() is the
  -- transaction's start: a lesson that ends exactly now is over.
  IF prev."id" IS NULL THEN
    -- A new move writes the pupil's mark on the source (UNKNOWN, the mover as
    -- author), so the teacher of the target alone could erase a colleague's
    -- mark by moving the pupil off a lesson that is over. Refused for everybody.
    IF origin_ends <= now() THEN
      RAISE EXCEPTION 'LESSON_MOVE_LESSON_OVER: lektionen eleven flyttas från är slut, så ingen ny flytt görs ur den'
        USING ERRCODE = 'LM416';
    END IF;
  ELSE
    -- Back to the start (Ångra, from here) puts the source teacher's own mark
    -- back, so the first source is the lesson it is about; a move on writes
    -- nothing on the first source (the displaced mark is carried) and takes the
    -- pupil out of the lesson they stand on, so that one is. Over: only those
    -- who may save that lesson's register may correct the move.
    leaving := CASE WHEN p_to = origin THEN origin ELSE p_from END;
    SELECT l."endsAt" INTO leaving_ends FROM "CalendarLessons" l WHERE l."id" = leaving;
    IF leaving_ends <= now() AND NOT app.lesson_move_may_correct(leaving) THEN
      RAISE EXCEPTION 'LESSON_MOVE_LESSON_OVER: lektionen är slut, så en flytt rättas bara av en administratör med Drift eller en lärare på lektionen eleven lämnar'
        USING ERRCODE = 'LM416';
    END IF;
  END IF;

  -- Leaving a lesson the pupil was moved onto: not while it holds a mark of
  -- theirs, which would stay on a lesson they are no longer on.
  IF prev."id" IS NOT NULL AND EXISTS (
       SELECT 1 FROM "AttendanceRecords" a
        WHERE a."calendarLessonId" = p_from AND a."studentId" = p_student AND a."schoolId" = school
          AND a."status" <> 'UNKNOWN') THEN
    RAISE EXCEPTION 'LESSON_MOVE_HAS_ATTENDANCE: eleven har redan en närvaromarkering på lektionen de flyttats till'
      USING ERRCODE = 'LM415';
  END IF;

  -- The pupil's moves are a path: a move on goes from the lesson they stand on, and
  -- a lesson they were moved off is not one (read after the locks, so a move that
  -- was made while this waited is seen).
  IF EXISTS (SELECT 1 FROM "LessonPupilMoves" x WHERE x."studentId" = p_student AND x."schoolId" = school AND x."fromLessonId" = p_from) THEN
    RAISE EXCEPTION 'LESSON_MOVE_EXISTS: eleven är redan flyttad från lektionen' USING ERRCODE = 'LM409';
  END IF;

  -- Back where they started: the move is undone, the mark put back.
  IF prev."id" IS NOT NULL AND p_to = origin THEN
    PERFORM app.lesson_pupil_move_remove(prev."id", true);
    RETURN NULL;
  END IF;

  -- Nor to a lesson they were moved off: they would be moved off it and onto it,
  -- and stand on neither. Back to where they were is an Ångra.
  IF EXISTS (SELECT 1 FROM "LessonPupilMoves" x WHERE x."studentId" = p_student AND x."schoolId" = school AND x."fromLessonId" = p_to) THEN
    RAISE EXCEPTION 'LESSON_MOVE_EXISTS: eleven är redan flyttad från mållektionen, ångra flytten i stället' USING ERRCODE = 'LM409';
  END IF;
  IF EXISTS (SELECT 1 FROM "CalendarLessonStudents" n WHERE n."calendarLessonId" = p_to AND n."studentId" = p_student) THEN
    RAISE EXCEPTION 'LESSON_MOVE_ALREADY_ON_TARGET: eleven står redan på mållektionen' USING ERRCODE = 'LM409';
  END IF;
  -- Already moved off this lesson: the pupil is not on it to be moved from.
  IF prev."id" IS NULL AND EXISTS (SELECT 1 FROM "LessonPupilMoves" WHERE "fromLessonId" = origin AND "studentId" = p_student) THEN
    RAISE EXCEPTION 'LESSON_MOVE_EXISTS: eleven är redan flyttad från lektionen' USING ERRCODE = 'LM409';
  END IF;

  IF prev."id" IS NOT NULL THEN
    -- Moved on from the lesson they were moved to: the first move's source and
    -- its displaced mark are kept.
    displaced := app.lesson_pupil_move_remove(prev."id", false);
  ELSE
    -- The pupil's mark on the source counts for nobody now. It is kept to be
    -- put back; UNKNOWN is the state the reports, the watch and SS12000 leave
    -- out. A mark made later by a phone's queue is turned away by the register
    -- (AttendanceService), and an older one by recordedAt below.
    SELECT a."status", a."note", a."recordedAt", a."recordedById" INTO mark
      FROM "AttendanceRecords" a
     WHERE a."calendarLessonId" = origin AND a."studentId" = p_student AND a."schoolId" = school
       FOR UPDATE;
    IF FOUND AND mark."status" <> 'UNKNOWN' THEN
      displaced := jsonb_build_object('status', mark."status", 'note', mark."note",
                                      'recordedAt', mark."recordedAt", 'recordedById', mark."recordedById");
      UPDATE "AttendanceRecords" a SET
             "status" = 'UNKNOWN', "note" = NULL, "recordedAt" = now(), "recordedById" = me, "updatedAt" = now()
       WHERE a."calendarLessonId" = origin AND a."studentId" = p_student AND a."schoolId" = school;
    END IF;
  END IF;

  INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId", "movedById", "displacedMark")
  VALUES (school, p_student, origin, p_to, me, displaced)
  RETURNING "id" INTO new_id;

  INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "moveId")
  VALUES (school, p_to, p_student, new_id);

  RETURN new_id;
END
$$;

-- Ångra: the last move of the path first. A move the pupil has been moved on from
-- is not taken away from under the one that follows it (S>E, E>T: Ångra of S>E left
-- the pupil on S, which is theirs again, and on T).
CREATE OR REPLACE FUNCTION app.lesson_pupil_move_undo(p_move uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  school uuid := app.current_school_id();
  m "LessonPupilMoves";
  on_day date;
  ends_at timestamptz;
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

  IF EXISTS (SELECT 1 FROM "AttendanceRecords" a
              WHERE a."calendarLessonId" = m."toLessonId" AND a."studentId" = m."studentId"
                AND a."schoolId" = school AND a."status" <> 'UNKNOWN') THEN
    RAISE EXCEPTION 'LESSON_MOVE_HAS_ATTENDANCE: eleven har redan en närvaromarkering på lektionen de flyttats till'
      USING ERRCODE = 'LM415';
  END IF;

  PERFORM app.lesson_pupil_move_remove(p_move, true);
END
$$;
