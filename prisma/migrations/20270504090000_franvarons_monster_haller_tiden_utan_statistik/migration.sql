-- Klassens och elevens mönster håller tiden när databasen saknar statistik, som räkningarna i 20270429100000.
--
-- app.absence_stats_patterns räknar frånvaron per veckodag, tid på dagen och ämne. Där raden är hittad på sin egen nyckel prövas skolan
-- på raden (IS NOT DISTINCT FROM, som inget index svarar på), så att databasen inte väljer skolan som väg och läser hela skolans index för
-- varje elev eller markering. Vad som räknas är detsamma: "schoolId" är aldrig NULL i de två tabellerna, och utan skola nekas anropet.
--
-- Texten läses ur katalogen och ändras på tre namngivna ställen, så att allt annat (SECURITY DEFINER, inställningarna, ägaren,
-- rättigheterna) står kvar. Står funktionen inte som den här filen väntar sig ändras ingenting. Den som senare ersätter den behåller
-- formen: scripts/test/probe-franvaro-utan-statistik.ts räknar sidorna den läser.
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
  $o$a."studentId" = p.student AND a."schoolId" = sid$o$,
  $n$a."studentId" = p.student AND a."schoolId" IS NOT DISTINCT FROM sid$n$,
  $o$c."id" = m.lesson AND c."schoolId" = sid$o$,
  $n$c."id" = m.lesson AND c."schoolId" IS NOT DISTINCT FROM sid$n$]);

DROP FUNCTION pg_temp.fs_patch_fn(regprocedure, text[]);
