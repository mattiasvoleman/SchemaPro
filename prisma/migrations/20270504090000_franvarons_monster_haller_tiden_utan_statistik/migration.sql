-- Frånvarons mönster, klassens elever, månadens summor och elevkortet håller tiden också i tabeller som tömts och inte krympt.
--
--   app.absence_stats_patterns       frånvaron per veckodag, tid på dagen och ämne, för en klass eller en elev
--   app.absence_stats_class_pupils   klassens elever, en rad var
--   app.absence_stats_month          månadens summor per klass, som natten skriver
--   app.absence_stats_pupil_head     elevkortet: namn, klass, första och sista dagen med en markering
--
-- 20270429100000 gav klassen och månaden en form som håller där tabellerna aldrig räknats. I tabeller som tömts tror databasen att de är tomma
-- men har sidorna kvar, och läste då skolans alla markeringar för varje elev eller lektion. Här slås varje markering upp från sin elev
-- eller sin lektion (LATERAL ... OFFSET 0) och varje lektion från sin markering, på den nyckeln ensam. Skolan prövas på raden nyckeln gav
-- (IS NOT DISTINCT FROM, som inget index svarar på), och mönstrens period och läge likaså: bredvid nyckeln kan datumet tas för vägen in,
-- och varje markering läser då alla skolors lektioner i perioden. Klassens inskrivningar räknas en gång (MATERIALIZED) och läses inte om för
-- varje markering.
--
-- Vad som räknas är detsamma: "schoolId" är aldrig NULL i tabellerna, och utan skola nekas anropet.
--
-- Texterna läses ur katalogen och ändras på namngivna ställen, så att allt annat (SECURITY DEFINER, inställningarna, ägaren,
-- rättigheterna) står kvar. Står någon av funktionerna inte som den här filen väntar sig ändras ingen av dem: de fyra ändras i en sats.
-- Den som senare ersätter en av dem behåller formen: scripts/test/probe-franvaro-utan-statistik.ts räknar sidorna den läser.
--
-- Inga rader ändras och inget lås tas på någon tabell. Ordningen mot API:t spelar ingen roll.

-- p_edits är [gammal, ny, gammal, ny, ...]: varje gammal text ska stå precis en gång, och ingen ny får redan stå där.
CREATE FUNCTION pg_temp.fs_patch_fn(p_fn regprocedure, p_edits text[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  def text := pg_get_functiondef(p_fn);
  i int;
  seen int;
BEGIN
  FOR i IN 1..cardinality(p_edits) BY 2 LOOP
    seen := (length(def) - length(replace(def, p_edits[i], ''))) / length(p_edits[i]);
    IF seen <> 1 THEN
      RAISE EXCEPTION '% is not as 20270504090000 expects: % occurrences of "%"', p_fn, seen, left(p_edits[i], 70);
    END IF;
    IF p_edits[i + 1] <> '' AND position(p_edits[i + 1] in def) > 0 THEN
      RAISE EXCEPTION '% already says "%"', p_fn, left(p_edits[i + 1], 70);
    END IF;
    def := replace(def, p_edits[i], p_edits[i + 1]);
  END LOOP;
  EXECUTE def;
END
$$;

SELECT pg_temp.fs_patch_fn('app.absence_stats_patterns(uuid, uuid, date, date)'::regprocedure, ARRAY[
  $o$a."studentId" = p_student AND a."schoolId" = sid$o$,
  $n$a."studentId" = p_student AND a."schoolId" IS NOT DISTINCT FROM sid$n$,
  $o$      JOIN "AttendanceRecords" a ON a."studentId" = p.student AND a."schoolId" = sid AND a."status" <> 'UNKNOWN'
$o$,
  $n$     CROSS JOIN LATERAL (
           SELECT x."studentId", x."calendarLessonId", x."status" FROM "AttendanceRecords" x
            WHERE x."studentId" = p.student AND x."schoolId" IS NOT DISTINCT FROM sid AND x."status" <> 'UNKNOWN'
           OFFSET 0) a
$n$,
  $o$           SELECT c."date", c."startsAt", c."endsAt", c."subjectId" FROM "CalendarLessons" c
            WHERE c."id" = m.lesson AND c."schoolId" = sid AND c."date" BETWEEN p_from AND p_to
              AND c."status" IN ('SCHEDULED', 'COMPLETED')
            LIMIT 1) cl
     WHERE p_class IS NULL
        OR EXISTS (SELECT 1 FROM roster r
                    WHERE r.student = m.student AND cl."date" >= r."validFrom" AND (r."validTo" IS NULL OR cl."date" < r."validTo"))
$o$,
  $n$           SELECT c."date", c."startsAt", c."endsAt", c."subjectId", c."status" FROM "CalendarLessons" c
            WHERE c."id" = m.lesson AND c."schoolId" IS NOT DISTINCT FROM sid
            LIMIT 1) cl
     WHERE cl."date" BETWEEN p_from AND p_to AND cl."status" IN ('SCHEDULED', 'COMPLETED')
       AND (p_class IS NULL
            OR EXISTS (SELECT 1 FROM roster r
                        WHERE r.student = m.student AND cl."date" >= r."validFrom" AND (r."validTo" IS NULL OR cl."date" < r."validTo")))
$n$]),

pg_temp.fs_patch_fn('app.absence_stats_class_pupils(uuid, date, date)'::regprocedure, ARRAY[
  $o$  segments AS (
$o$,
  $n$  segments AS MATERIALIZED (
$n$,
  $o$      JOIN "AttendanceRecords" a ON a."studentId" = m.id AND a."schoolId" IS NOT DISTINCT FROM sid AND a."status" <> 'UNKNOWN'
$o$,
  $n$     CROSS JOIN LATERAL (
           SELECT x."studentId", x."calendarLessonId", x."status" FROM "AttendanceRecords" x
            WHERE x."studentId" = m.id AND x."schoolId" IS NOT DISTINCT FROM sid AND x."status" <> 'UNKNOWN'
           OFFSET 0) a
$n$,
  $o$JOIN "Users" u ON u."id" = m.id AND u."schoolId" = sid AND$o$,
  $n$JOIN LATERAL (SELECT x."firstName", x."lastName", x."schoolId", x."role" FROM "Users" x WHERE x."id" = m.id OFFSET 0) u
      ON u."schoolId" = sid AND$n$]),

pg_temp.fs_patch_fn('app.absence_stats_month(uuid, date, date)'::regprocedure, ARRAY[
  $o$      JOIN "AttendanceRecords" a ON a."calendarLessonId" = l."id" AND a."schoolId" IS NOT DISTINCT FROM p_school
     WHERE a."status" <> 'UNKNOWN'
$o$,
  $n$     CROSS JOIN LATERAL (
           SELECT x."studentId", x."status" FROM "AttendanceRecords" x
            WHERE x."calendarLessonId" = l."id" AND x."schoolId" IS NOT DISTINCT FROM p_school AND x."status" <> 'UNKNOWN'
           OFFSET 0) a
$n$]),

pg_temp.fs_patch_fn('app.absence_stats_pupil_head(uuid)'::regprocedure, ARRAY[
  $o$(SELECT min(cl."date") FROM "AttendanceRecords" a JOIN "CalendarLessons" cl ON cl."id" = a."calendarLessonId"
           WHERE a."studentId" = p_student AND a."schoolId" = sid AND a."status" <> 'UNKNOWN' AND cl."status" IN ('SCHEDULED', 'COMPLETED'))$o$,
  $n$(SELECT min(cl."date")
            FROM (SELECT x."calendarLessonId" AS lesson FROM "AttendanceRecords" x
                   WHERE x."studentId" = p_student AND x."schoolId" IS NOT DISTINCT FROM sid AND x."status" <> 'UNKNOWN'
                  OFFSET 0) a
            CROSS JOIN LATERAL (SELECT c."date", c."status" FROM "CalendarLessons" c WHERE c."id" = a.lesson OFFSET 0) cl
           WHERE cl."status" IN ('SCHEDULED', 'COMPLETED'))$n$,
  $o$(SELECT max(cl."date") FROM "AttendanceRecords" a JOIN "CalendarLessons" cl ON cl."id" = a."calendarLessonId"
           WHERE a."studentId" = p_student AND a."schoolId" = sid AND a."status" <> 'UNKNOWN' AND cl."status" IN ('SCHEDULED', 'COMPLETED'))$o$,
  $n$(SELECT max(cl."date")
            FROM (SELECT x."calendarLessonId" AS lesson FROM "AttendanceRecords" x
                   WHERE x."studentId" = p_student AND x."schoolId" IS NOT DISTINCT FROM sid AND x."status" <> 'UNKNOWN'
                  OFFSET 0) a
            CROSS JOIN LATERAL (SELECT c."date", c."status" FROM "CalendarLessons" c WHERE c."id" = a.lesson OFFSET 0) cl
           WHERE cl."status" IN ('SCHEDULED', 'COMPLETED'))$n$]);

DROP FUNCTION pg_temp.fs_patch_fn(regprocedure, text[]);
