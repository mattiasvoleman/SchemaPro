-- Frånvarons räkningar håller tiden också utan statistik.
--
-- Fyra funktioner räknar en skolas närvaromarkeringar: nattens frånvarobevakning (absence_watch_evaluate), månadens summor
-- (absence_stats_month), klassens elever (absence_stats_class_pupils) och elevens månader (absence_stats_pupil). När databasen saknar
-- statistik över tabellerna, som efter en återläsning eller en första stor inläsning, väljer den skolan som sökväg fast raden redan
-- är hittad på sin egen nyckel:
--
--   * för varje lektion, elev eller dag läses hela skolans index bara för att pröva att raden är skolans egen;
--   * i bevakningen paras varje lektion med varje elev i skolan.
--
-- Uppmätt på en skola med 1 000 elever och 250 000 markeringar, i sekunder (jobbet ger en räkning 9, sidan får 2):
--
--                                  före, utan statistik    efter, utan statistik    med statistik, före och efter (en skola)
--   absence_watch_evaluate         15,6                    0,3                      0,3
--   absence_stats_month            över 13                 0,3                      0,3
--   absence_stats_class_pupils     18                      0,2                      0,1
--   absence_stats_pupil            0,8                     0,01                     0,01
--
-- Detsamma gäller när statistiken togs medan tabellerna nästan var tomma.
--
-- Ändringen: där raden är hittad på sin nyckel prövas skolan på raden (IS NOT DISTINCT FROM, som inget index svarar på), lektionen slås
-- upp från markeringen (LATERAL med OFFSET 0 håller ordningen), och bevakningen läser markeringarna lektion för lektion på samma sätt
-- och prövar eleven mot en lista som läses en gång (IN ... IS TRUE görs inte om till en sammanslagning). Utan LATERAL i bevakningen
-- räknar planeraren listans kostnad en gång per lektion och läser hellre alla skolors markeringar. Vad som räknas är detsamma:
-- "schoolId" är aldrig NULL i de tre tabellerna, så de två jämförelserna träffar samma rader, också när frågan saknar skola (då ingen).
--
-- Texten läses ur katalogen och ändras på namngivna ställen, så att allt annat (SECURITY DEFINER, inställningarna, ägaren, rättigheterna)
-- står kvar. De fyra ändras i en enda sats, eftersom Prisma skickar en fil utan DO-block en sats i taget och utan transaktion. Står en av
-- funktionerna inte som den här filen väntar sig ändras därför ingen. Den som senare ersätter en av funktionerna behåller formen:
-- scripts/test/probe-franvaro-utan-statistik.ts räknar sidorna den läser.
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
      RAISE EXCEPTION '% is not as 20270429100000 expects: % occurrences of "%"', p_fn, seen, left(p_edits[i], 70);
    END IF;
    IF p_edits[i + 1] <> '' AND position(p_edits[i + 1] in def) > 0 THEN
      RAISE EXCEPTION '% already says "%"', p_fn, left(p_edits[i + 1], 70);
    END IF;
    def := replace(def, p_edits[i], p_edits[i + 1]);
  END LOOP;
  EXECUTE def;
END
$$;

SELECT pg_temp.fs_patch_fn('app.absence_stats_month(uuid, date, date)'::regprocedure, ARRAY[
  $o$a."calendarLessonId" = l."id" AND a."schoolId" = p_school$o$,
  $n$a."calendarLessonId" = l."id" AND a."schoolId" IS NOT DISTINCT FROM p_school$n$,
  $o$e."studentId" = d.student AND e."schoolId" = p_school$o$,
  $n$e."studentId" = d.student AND e."schoolId" IS NOT DISTINCT FROM p_school$n$]),

pg_temp.fs_patch_fn('app.absence_stats_class_pupils(uuid, date, date)'::regprocedure, ARRAY[
  $o$a."studentId" = m.id AND a."schoolId" = sid$o$,
  $n$a."studentId" = m.id AND a."schoolId" IS NOT DISTINCT FROM sid$n$,
  $o$      JOIN "CalendarLessons" cl ON cl."id" = a."calendarLessonId" AND cl."schoolId" = sid
$o$,
  $n$     CROSS JOIN LATERAL (SELECT c."date", c."startsAt", c."endsAt", c."status" FROM "CalendarLessons" c
                          WHERE c."id" = a."calendarLessonId" AND c."schoolId" IS NOT DISTINCT FROM sid OFFSET 0) cl
$n$]),

pg_temp.fs_patch_fn('app.absence_stats_pupil(uuid, date, date)'::regprocedure, ARRAY[
  $o$a."studentId" = p_student AND a."schoolId" = sid$o$,
  $n$a."studentId" = p_student AND a."schoolId" IS NOT DISTINCT FROM sid$n$,
  $o$    JOIN "CalendarLessons" cl ON cl."id" = a."calendarLessonId" AND cl."schoolId" = sid
$o$,
  $n$   CROSS JOIN LATERAL (SELECT c."date", c."startsAt", c."endsAt", c."status" FROM "CalendarLessons" c
                        WHERE c."id" = a."calendarLessonId" AND c."schoolId" IS NOT DISTINCT FROM sid OFFSET 0) cl
$n$]),

pg_temp.fs_patch_fn('app.absence_watch_evaluate(uuid, date)'::regprocedure, ARRAY[
  $o$      JOIN "AttendanceRecords" a ON a."calendarLessonId" = cl."id"
      JOIN "Users" u ON u."id" = a."studentId" AND u."schoolId" = p_school
                    AND u."isActive" AND u."role" = 'STUDENT'
     WHERE cl."schoolId" = p_school
       AND cl."date" BETWEEN first_day AND p_as_of
       AND cl."status" IN ('SCHEDULED', 'COMPLETED')
       AND a."status" <> 'UNKNOWN'
$o$,
  $n$     CROSS JOIN LATERAL (
           SELECT x."studentId", x."status" FROM "AttendanceRecords" x
            WHERE x."calendarLessonId" = cl."id" AND x."status" <> 'UNKNOWN'
              AND (x."studentId" IN (SELECT u."id" FROM "Users" u
                                      WHERE u."schoolId" = p_school AND u."isActive" AND u."role" = 'STUDENT')) IS TRUE
           OFFSET 0) a
     WHERE cl."schoolId" = p_school
       AND cl."date" BETWEEN first_day AND p_as_of
       AND cl."status" IN ('SCHEDULED', 'COMPLETED')
$n$]);

DROP FUNCTION pg_temp.fs_patch_fn(regprocedure, text[]);
