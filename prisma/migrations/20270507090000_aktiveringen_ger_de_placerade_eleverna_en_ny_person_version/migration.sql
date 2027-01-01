-- Aktiveringen ger de placerade eleverna en ny Person-version.
--
-- En klass i ett läsår som inte lämnas ut (app.ss12000_year_is_emitted: varken aktivt eller före det aktiva) finns inte i /ss12000/v2, så en elevs medlemskap i den syns på personen först när läsåret
-- aktiveras. Då skrivs ingen rad om eleven, för StudentEnrollments-raden skrevs när eleven placerades. app.ss12000_v_years höjer därför Person för eleverna med en öppen rad i det läsår som går från
-- inaktivt till aktivt, i en sats för skolan.
--
-- Åt andra hållet: ett läsår som går från aktivt till inaktivt och därmed inte längre lämnas ut höjer sina öppna rader på samma sätt. Gatewayen byter aktivt läsår i två satser, och efter den första
-- har skolan inget aktivt läsår, så ett påbörjat år lämnas då fortfarande ut. Aktiveringens sats tar därför även de år som börjar efter det aktiverade. Ett läsår som går från aktivt till inaktivt
-- men fortfarande lämnas ut (årets skifte) ger ingen höjning: dess klasser finns kvar hos konsumenten.
--
-- Funktionens text läses ur katalogen och får ett tillägg på ett namngivet ställe, så att ägare, SECURITY DEFINER, search_path och rättigheter är kvar. Spärren kräver att kroppen är exakt den
-- väntade (md5 92b6bfb0e2765710d83605f11b1ca37a före, bbe788ae7f5e1b363c43d6c82b65c672 efter), annars ändras ingenting. Allt står i ett DO-block och körs som en helhet. Ingen tabell, kolumn, trigger eller index rörs
-- och inget tabellås tas. Se docs/DEPLOYMENT.md §86.
DO $migration$
DECLARE
  def text;
  anchor constant text := $anchor$    IF r.is_active THEN
      PERFORM app.ss12000_bump_activities(r.s, NULL, NULL, NULL, true);
$anchor$;
  added constant text := $added$    -- Vilka klasser en elev står i för konsumenten ändras med läsårets flagga: eleverna med en öppen rad i året, och vid en aktivering
    -- också i de år som börjar efter det, som då inte lämnas ut.
    IF r.is_active IS DISTINCT FROM r.was_active AND (r.is_active OR NOT app.ss12000_year_is_emitted(r.y)) THEN
      PERFORM app.ss12000_bump(r.s, 'Person', ARRAY(
        SELECT e."studentId" FROM "StudentEnrollments" e
          JOIN "AcademicYears" y ON y."id" = e."academicYearId"
          JOIN "AcademicYears" x ON x."id" = r.y
         WHERE e."schoolId" = r.s AND e."validTo" IS NULL
           AND (y."id" = r.y OR (r.is_active AND y."startDate" > x."startDate"))));
    END IF;
$added$;
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'app.ss12000_v_years()'::regprocedure) IS DISTINCT FROM '92b6bfb0e2765710d83605f11b1ca37a' THEN
    RAISE EXCEPTION 'app.ss12000_v_years() har ändrats sedan migreringen skrevs (md5 av kroppen är inte 92b6bfb0e2765710d83605f11b1ca37a): ingenting är ändrat. Läs den nya kroppen och skriv om migreringen, och kör prisma migrate resolve --rolled-back 20270507090000_aktiveringen_ger_de_placerade_eleverna_en_ny_person_version innan den körs om';
  END IF;
  def := pg_get_functiondef('app.ss12000_v_years()'::regprocedure);
  IF (length(def) - length(replace(def, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'app.ss12000_v_years() har inte stället migreringen ändrar: ingenting är ändrat';
  END IF;
  EXECUTE replace(def, anchor, added || anchor);
END
$migration$;
