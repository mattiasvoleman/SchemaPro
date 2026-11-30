-- SS12000:s versioner beror inte på hur många borttagna rader skolan har (E9, Genereras sparande i Utkast).
--
-- Mätt (scripts/test/probe-genereras-sparande.ts, API-rollen, Postgres 16, läsår publicerat och läget Utkast): en omgenerering raderar läsårets egna lektioner, och i
-- Utkast spelar triggern MasterLessons_record_pending_removals in varje publicerad rad i PublicationPendingRemovals och databasen sätter raderna utan lektion
-- (ON DELETE SET NULL). Då kör CalendarLessons-triggern app.ss12000_v_lessons ETT uttalande över alla de raderna, och dess fråga
--
--     ... WHERE c.id = ANY (r.adhoc) AND ... AND NOT EXISTS (SELECT 1 FROM "PublicationPendingRemovals" pr WHERE pr."calendarLessonId" = c.id)
--
-- planeras, för en tabell som skrevs i samma transaktion och inte har någon statistik, som en nästlad loop med antijoin mot HELA PublicationPendingRemovals (alla skolors
-- poster) per kandidatrad: 24 klasser (26 040 rader) 35 s i det ena uttalandet, 339 miljoner jämförelser, och hela borttagandet 40,5 s mot 7,6 s med statistik. Med
-- statistik väljer planeraren en hashjoin och uttalandet tar 0,1 s: tiden hänger på om planeraren vet något om tabellen, och en skola som publicerat och gör om samma
-- dag har ingen statistik. Samma mönster står i app.ss12000_v_lesson_parts (en gång per inspelad lektion, 600 gånger i samma borttagande).
--
-- Och i ss12000_v_lesson_parts finns en andra sak av samma slag: frågan har BÅDE `c.id = ANY (r.ids)` och `c."masterLessonId" IS NULL`, och planeraren (utan statistik
-- tror den att få rader saknar lektion) väljer indexet på masterLessonId IS NULL och filtrerar på id: den läser då alla rader utan lektion i hela tabellen (alla skolors
-- föräldralösa rader och fristående lektioner), en gång per inspelad lektion. Id:na hämtas därför i en egen CTE som bara har `id = ANY (...)` (nyckelns index är då det enda
-- att välja), och villkoret på masterLessonId tas på de hämtade raderna.
--
-- Rättelsen skriver om de två frågorna så att deras kostnad inte kan bero på tabellens storlek: kandidaterna (av id, som förut) och mängden av dem som har en post tas med
-- `= ANY (array)` på nyckeln (en indexuppslagning per kandidat), och skillnaden är en EXCEPT, som alltid är en hashoperation över de två små mängderna. Resultatet är
-- samma mängd id:n (en rad är kandidat och saknar post, exakt som NOT EXISTS sa), så versionerna, gravstenarna och Activity är de samma som förut.
--
-- Bara de två funktionskropparna byts (CREATE OR REPLACE bevarar ägare, SECURITY DEFINER, search_path och rättigheter). Ingen tabell, kolumn, trigger eller index
-- rörs och inget lås tas på någon tabell: funktionerna byts i migreringens egen transaktion och en samtidig skrivare ser antingen den gamla eller den nya.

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
        WITH cand AS MATERIALIZED (
          SELECT c."id" FROM "CalendarLessons" c JOIN "StudentGroups" g ON g."id" = c."studentGroupId"
           WHERE c."id" = ANY (coalesce(r.adhoc, ARRAY[]::uuid[])) AND g."academicYearId" = app.ss12000_active_year(r.s))
        SELECT cand."id" FROM cand
        EXCEPT
        SELECT pr."calendarLessonId" FROM "PublicationPendingRemovals" pr WHERE pr."calendarLessonId" = ANY (ARRAY(SELECT cand."id" FROM cand))));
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
$function$;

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
        WITH picked AS MATERIALIZED (
          SELECT c."id", c."masterLessonId", c."studentGroupId" FROM "CalendarLessons" c WHERE c."id" = ANY (r.ids)),
        cand AS MATERIALIZED (
          SELECT p."id" FROM picked p JOIN "StudentGroups" g ON g."id" = p."studentGroupId"
           WHERE p."masterLessonId" IS NULL AND g."academicYearId" = app.ss12000_active_year(r.s))
        SELECT cand."id" FROM cand
        EXCEPT
        SELECT pr."calendarLessonId" FROM "PublicationPendingRemovals" pr WHERE pr."calendarLessonId" = ANY (ARRAY(SELECT cand."id" FROM cand))));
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
$function$;
