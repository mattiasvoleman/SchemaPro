-- Statistiken i transaktionen (E9, g580 M-1, med #604:s tillägg om läsårets och klassens radering).
--
-- Kontrollen och kaskaden för en främmande nyckel är en sats som Postgres planerar efter det den VET om tabellen: pg_class.relpages och reltuples. En stor transaktion
-- skriver eller tar bort tiotusentals rader innan autovacuum har sagt något om dem, och planeraren tror då att tabellen är en sida eller några få rader: den läser hela
-- tabellen en gång för varje rad. DISCARD PLANS (E9, L-1, plan-hygiene.ts) räcker bara när tabellen aldrig har analyserats (0 sidor, 0 rader): den planerar om mot samma tal.
-- ANALYZE i transaktionen skriver de tal planeraren läser, och ogiltigförklarar dessutom alla sparade planer på tabellen.
--
-- API-rollen får inte analysera tabellerna (bara ägaren får det, och MAINTAIN ges inte bort). Två SECURITY DEFINER-funktioner utan argument och med fasta tabellnamn gör det
-- åt den: föräldrarna (mellan lektionerna och deras barn i en stor skrivning) och barnen (före en stor borttagning). De returnerar ingenting.
--
-- LÅSET. ANALYZE tar SHARE UPDATE EXCLUSIVE på tabellen och håller det till transaktionens slut. Det stänger inte ute läsningar eller skrivningar, men två transaktioner som
-- analyserar samma tabell väntar på varandra, och så gör en analys och autovacuum (som Postgres avbryter efter deadlock_timeout, 1 s). Väntan har därför ett tak (3 s, längre än
-- deadlock_timeout så att autovacuum hinner avbrytas): får funktionen inte låset, eller är den offret i ett dödläge, ger den upp den tabellen och de som står efter med en
-- NOTICE, och transaktionen går vidare med den statistik som finns. Varje tabell har ett eget block, så det som redan analyserats står kvar.
--
-- ÄGAREN. En funktion vars ägare inte äger tabellen får bara en varning av ANALYZE och gör ingenting. Migreringen avbryts därför om någon av tabellerna har en annan ägare än
-- migreringens roll (funktionernas ägare); RLS-sviten påstår detsamma.
--
-- Ingen tabell, kolumn, trigger eller index rörs och inget lås tas på någon tabell. Funktionerna finns kvar för en äldre API-version, som inte anropar dem; ordningen är
-- migreringen före koden och tillbaka i omvänd ordning (docs/DEPLOYMENT.md).

DO $$
DECLARE
  wanted text;
  held text;
BEGIN
  FOREACH wanted IN ARRAY ARRAY[
    'CalendarLessons', 'MasterLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents',
    'AttendanceRecords', 'LessonLogs', 'LessonSubstituteNotes', 'ScheduleActivityLessons', 'PublicationPendingRemovals']
  LOOP
    SELECT r.rolname INTO held FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
     WHERE c.oid = format('public.%I', wanted)::regclass;
    IF held IS DISTINCT FROM current_user THEN
      RAISE EXCEPTION 'statistiken i transaktionen: % ägs av %, inte av migreringens roll %: funktionen skulle inte kunna analysera den', wanted, held, current_user;
    END IF;
  END LOOP;
END
$$;

CREATE FUNCTION app.analyze_lesson_parents() RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
SET lock_timeout = '3s'
AS $$
DECLARE
  wanted text;
BEGIN
  FOREACH wanted IN ARRAY ARRAY['CalendarLessons', 'MasterLessons'] LOOP
    BEGIN
      EXECUTE format('ANALYZE public.%I', wanted);
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      RAISE NOTICE 'app.analyze_lesson_parents: % och tabellerna efter den analyseras inte (%)', wanted, SQLERRM;
      EXIT;
    END;
  END LOOP;
END
$$;

CREATE FUNCTION app.analyze_lesson_children() RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
SET lock_timeout = '3s'
AS $$
DECLARE
  wanted text;
BEGIN
  FOREACH wanted IN ARRAY ARRAY[
    'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents', 'AttendanceRecords',
    'LessonLogs', 'LessonSubstituteNotes', 'ScheduleActivityLessons', 'PublicationPendingRemovals']
  LOOP
    BEGIN
      EXECUTE format('ANALYZE public.%I', wanted);
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      RAISE NOTICE 'app.analyze_lesson_children: % och tabellerna efter den analyseras inte (%)', wanted, SQLERRM;
      EXIT;
    END;
  END LOOP;
END
$$;

COMMENT ON FUNCTION app.analyze_lesson_parents() IS
  'E9 (20270322090000): ANALYZE of CalendarLessons and MasterLessons inside the transaction, so that the key checks of a big write are planned against the rows it has just written. Gives up a table it cannot lock within 3 s.';
COMMENT ON FUNCTION app.analyze_lesson_children() IS
  'E9 (20270322090000): ANALYZE of the eight tables that hang on a lesson inside the transaction, so that the cascades of a big removal are planned against what they hold. Gives up a table it cannot lock within 3 s.';

REVOKE ALL ON FUNCTION app.analyze_lesson_parents() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.analyze_lesson_children() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.analyze_lesson_parents() TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.analyze_lesson_children() TO "app_authenticated";
  END IF;
END
$$;
