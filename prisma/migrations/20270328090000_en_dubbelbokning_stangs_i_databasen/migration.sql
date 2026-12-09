-- D1 Exklusionsregeln på grundschemat: en lärare, en sal och en klass kan inte bokas två gånger i samma läsår, vem som än skriver.
--
-- ## Vad
--
-- Grundschemats lektioner ("MasterLessons") skrivs längs tio vägar (handredigering, byten, Ta in, Flera på en gång, återställning, Generera, filimporten,
-- Skriv in förläggningarna, Optimera salar och ett kastat utkast), och varje väg prövar krocken i applikationen (MasterLessonsService.findConflicts) i en
-- läsning som inget håller still. Två samtidiga skrivningar läser var sin ledig tid och skriver båda: en lärare, en sal eller en klass har då två lektioner
-- på en timme. Här står samma fråga i databasen, där den kan hållas.
--
-- Villkorstriggrar, DEFERRABLE INITIALLY DEFERRED, på "MasterLessons" (vid insats, och vid en ändring av något regeln läser) och på "MasterLessonGroups" (klassens extra klasser). Den körs när transaktionen
-- ska bekräftas, tar läsårets lås och frågar om någon annan lektion av läsåret bokar samma lärare, sal eller klass på samma dag, i en överlappande
-- tid och i en vecka som båda lektionerna går. Finns en, avslås bekräftelsen med SQLSTATE ML409 och DETAIL med de två lektionernas id; API:t svarar 409
-- MASTER_LESSON_REFUSED med den andra lektionen vid namn (src/calendar/lesson-exclusion.ts).
--
-- ## Varför uppskjuten
--
-- En återställning av en version lägger de nya lektionerna innan den tar bort de gamla, ett byte skriver två lektioner efter varandra, och Generera tar bort
-- sina lektioner och skriver nya i en transaktion. Mitt i en sådan står två lektioner på en tid ett ögonblick. Det är läget när transaktionen bekräftas som
-- döms, inte vart steg.
--
-- ## Varför lås och trigger, inte EXCLUDE
--
-- En EXCLUDE-regel (btree_gist) var det som beslutades, och den kan inte säga det applikationens regel säger. Den läser en rad mot en rad, utan något
-- som ligger i andra tabeller:
--   - två lektioner vars datumfönster bara möts i veckor utan skola (en höstterminslektion till den 10 januari och en vårterminslektion från den 4:e, med
--     jullov emellan) är ingen dubbelbokning (src/calendar/school-weeks.ts meetOnlyInClosedWeeks), och motorn lägger dem med flit på en timme. Vilka veckor
--     som är utan skola står i "SchoolBreaks" och "StudentGroups", och en EXCLUDE kan inte läsa dem. Utan det hade Generera nekats för en skola vars
--     terminer går in i varandra över ett lov;
--   - en lärare som är medlärare på den andra lektionen (teacherId mot coTeacherId) är en krock, men en EXCLUDE jämför en kolumn med samma kolumn;
--   - en klass som är extra klass på den andra lektionen ligger i "MasterLessonGroups", en annan tabell;
--   - en sal som skolan har markerat som delbar ("Rooms"."canBeShared") hör inte hit alls.
-- En EXCLUDE som utelämnade det här hade antingen nekat det brädet godtar, eller lämnat varje lektion med ett datumfönster utanför. Triggern är samma
-- regel som applikationens, omskriven mot databasen, och en kontrollsats i skriptet (scripts/test/probe-dubbelbokning.ts) håller dem lika.
--
-- Den som skriver sist ser den som skrev först: båda tar läsårets lås (pg_advisory_xact_lock) i sin trigger, vid COMMIT och inte tidigare, och den
-- andra frågar därför efter att den första är bekräftad och syns. Låset hålls bara medan frågan och bekräftelsen pågår, så ingen skrivare köar bakom
-- en annans minutlånga transaktion (det var invändningen mot lås per sal 20260822131500). Två skrivare av olika läsår köar aldrig.
--
-- ## Vad regeln jämför
--
-- Samma som findConflicts, och inte mer (en databasregel som nekar något brädet godtar är ett fel, en som godtar något brädet nekar är en lucka):
--   TEACHER  lärare eller medlärare på den ena är lärare eller medlärare på den andra
--   ROOM     samma sal, om salen inte är markerad delbar. Är den det (och skolans regel om delade salar är på) räknar applikationen platserna,
--            och det kan databasen inte: en delbar sal prövas inte här, vilken som än är skolans inställning
--   GROUP    samma klass, eller en klass som den ena har som extra klass och den andra som klass eller extra klass
-- på samma dag, med klockslag som överlappar halvöppet (start < slut), i en vecka båda går (udda/jämna veckor, datumfönstren, och inte bara i veckor
-- utan skola). Parkerade lektioner räknas inte. Pupilernas ombyte och dusch, halvklassernas par, ersättande grupper, namngivna elever och otillgänglighet
-- prövas inte här: de är regler om vad en klass behöver, inte om en timme som två lektioner delar, och de kvarstår i applikationen.
--
-- ## Vad ingen rad får
--
-- Inga rader ändras och ingen rad prövas när migreringen körs: en trigger frågar bara om de rader som skrivs. En dubbelbokning som redan finns nekar
-- ingen skrivning förrän någon skriver om en av de två lektionernas dag, tid, vecka, lärare, sal eller klass, och då nekas just den skrivningen, som
-- findConflicts redan gör. Triggern tar ingen tabellrättighet från någon.
--
-- ## Vid sidan av det levande API:t
--
-- API:t före den här vet inte om ML409: en samtidig dubbelbokning svarar 500 "okänt fel" tills det nya serverar, i stället för att bekräftas. Det är
-- ingen försämring (förut sparades dubbelbokningen). Migreringen körs före merge (DEPLOYMENT §2).
--
-- ## Städ U2 i samma migrering
--
-- g467 L-1: triggerfunktionen app.master_lesson_exemption_ends() saknade REVOKE ... FROM PUBLIC (158 av 161 triggerfunktioner har den).
-- g467 L-5 (elever och deltagare läser "exemptFrom" genom PostgREST) rörs inte här: en kolumnbehörighet gäller en databasroll, och administratören läser kolumnen genom PostgREST som samma roll som en elev (DEPLOYMENT §53).
--
-- CREATE TRIGGER tar tabellens SHARE ROW EXCLUSIVE, som ställer varje skrivare bakom en migrering som väntar. Därför tas låset på båda tabellerna
-- NOWAIT, allt eller inget, om igen 50 ms senare medan en begäran håller det, och efter 30 s stannar den utan att ha gjort något och kan köras om
-- (som 20270307090000). lock_timeout begränsar varje väntan ingen förutsett. Filen har en $$-kropp, så Prisma kör den som en transaktion.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "MasterLessons", "MasterLessonGroups" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'MasterLessons and MasterLessonGroups were not free in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  CREATE FUNCTION app.master_lesson_is_booked_once() RETURNS trigger
  LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $fn$
  DECLARE
    l "MasterLessons"%ROWTYPE;
    lesson_id uuid;
    cand record;
    yr record;
    closed date[];
    closed_read boolean := false;
    monday date;
    odd boolean;
    v_start date;
    v_end date;
    asked boolean;
    open_found boolean;
  BEGIN
    -- Raden som den står när transaktionen ska bekräftas, inte som den stod när händelsen köades: en rad som skrivits om efter sin insats döms
    -- som den blev. En rad som försvunnit eller parkerats i transaktionen står ingenstans.
    IF TG_TABLE_NAME = 'MasterLessonGroups' THEN
      lesson_id := NEW."masterLessonId";
    ELSE
      lesson_id := NEW."id";
    END IF;
    SELECT * INTO l FROM "MasterLessons" WHERE "id" = lesson_id;
    IF NOT FOUND OR l."isParked" THEN
      RETURN NULL;
    END IF;

    -- Läsårets lås, först här, vid COMMIT: den som kommer sist frågar efter att den som kom först är bekräftad och syns (READ COMMITTED: varje sats
    -- ser det som är bekräftat när den börjar). Låset hålls till transaktionens slut, alltså bara medan frågan och bekräftelsen pågår.
    PERFORM pg_advisory_xact_lock(hashtextextended('MasterLessons:' || l."academicYearId"::text, 0));

    FOR cand IN
      SELECT o."id", o."recurrence", o."startDate", o."endDate",
             CASE
               WHEN (l."teacherId" IS NOT NULL AND (o."teacherId" = l."teacherId" OR o."coTeacherId" = l."teacherId"))
                 OR (l."coTeacherId" IS NOT NULL AND (o."teacherId" = l."coTeacherId" OR o."coTeacherId" = l."coTeacherId"))
                 THEN 'TEACHER'
               WHEN l."roomId" IS NOT NULL AND o."roomId" = l."roomId"
                 THEN 'ROOM'
               ELSE 'GROUP'
             END AS kind
        FROM "MasterLessons" o
       WHERE o."schoolId" = l."schoolId"
         AND o."academicYearId" = l."academicYearId"
         AND o."dayOfWeek" = l."dayOfWeek"
         AND o."id" <> l."id"
         AND NOT o."isParked"
         AND o."startTime" < l."endTime"
         AND l."startTime" < o."endTime"
         -- weeksCanOverlap (src/calendar/lesson-recurrence.ts): udda mot jämna veckor möts aldrig, och två fönster som inte rör varandra inte heller.
         AND NOT ((l."recurrence" = 'ODD_WEEKS' AND o."recurrence" = 'EVEN_WEEKS') OR (l."recurrence" = 'EVEN_WEEKS' AND o."recurrence" = 'ODD_WEEKS'))
         AND (o."endDate" IS NULL OR l."startDate" IS NULL OR o."endDate" >= l."startDate")
         AND (l."endDate" IS NULL OR o."startDate" IS NULL OR l."endDate" >= o."startDate")
         AND (
           (l."teacherId" IS NOT NULL AND (o."teacherId" = l."teacherId" OR o."coTeacherId" = l."teacherId"))
           OR (l."coTeacherId" IS NOT NULL AND (o."teacherId" = l."coTeacherId" OR o."coTeacherId" = l."coTeacherId"))
           -- En delbar sal prövas inte: platserna räknas av applikationen (src/common/shared-rooms.ts), som databasen inte kan.
           OR (l."roomId" IS NOT NULL AND o."roomId" = l."roomId"
               AND NOT EXISTS (SELECT 1 FROM "Rooms" r WHERE r."id" = l."roomId" AND r."canBeShared" IS TRUE))
           -- Klassen: lektionens egen klass och dess extra klasser, mot den andras.
           OR EXISTS (
             SELECT 1
               FROM (SELECT l."studentGroupId" AS g
                     UNION
                     SELECT mg."studentGroupId" FROM "MasterLessonGroups" mg WHERE mg."masterLessonId" = l."id") mine
              WHERE mine.g = o."studentGroupId"
                 OR EXISTS (SELECT 1 FROM "MasterLessonGroups" og WHERE og."masterLessonId" = o."id" AND og."studentGroupId" = mine.g)
           )
         )
       -- Det tyngsta först, som domaren säger det (TEACHER, ROOM, GROUP).
       ORDER BY CASE
                  WHEN (l."teacherId" IS NOT NULL AND (o."teacherId" = l."teacherId" OR o."coTeacherId" = l."teacherId"))
                    OR (l."coTeacherId" IS NOT NULL AND (o."teacherId" = l."coTeacherId" OR o."coTeacherId" = l."coTeacherId"))
                    THEN 0
                  WHEN l."roomId" IS NOT NULL AND o."roomId" = l."roomId" THEN 1
                  ELSE 2
                END, o."id"
    LOOP
      -- meetOnlyInClosedWeeks (src/calendar/school-weeks.ts): två lektioner vars fönster bara möts i veckor utan skola är ingen dubbelbokning.
      -- Läsårets veckor utan skola läses först när något annars krockar, alltså nästan aldrig.
      IF NOT closed_read THEN
        closed_read := true;
        SELECT "startDate", "endDate" INTO yr FROM "AcademicYears" WHERE "id" = l."academicYearId";
        IF FOUND AND EXISTS (SELECT 1 FROM "SchoolBreaks" WHERE "academicYearId" = l."academicYearId") THEN
          -- noSchoolDays + weeksWithSchool: en dag är utan skola när ett lov för hela skolan täcker den, eller när lov tillsammans täcker varje
          -- klass årskurs (en klass utan årskurs bara av ett lov för hela skolan). En vecka är utan skola när varje vardag i den som ligger i läsåret
          -- är en sådan dag. Läsåret utan klasser läses inte som "alla årskurser täckta".
          SELECT array_agg(c.monday) INTO closed FROM (
            SELECT date_trunc('week', d.d::timestamp)::date AS monday
              FROM generate_series(yr."startDate"::timestamp, yr."endDate"::timestamp, interval '1 day') AS d(d)
             WHERE extract(isodow FROM d.d) <= 5
             GROUP BY 1
            HAVING bool_and(
              EXISTS (
                SELECT 1 FROM "SchoolBreaks" b
                 WHERE b."academicYearId" = l."academicYearId" AND d.d::date BETWEEN b."startDate" AND b."endDate"
                   AND b."minGradeLevel" IS NULL AND b."maxGradeLevel" IS NULL
              )
              OR (
                EXISTS (SELECT 1 FROM "StudentGroups" sg WHERE sg."academicYearId" = l."academicYearId")
                AND NOT EXISTS (
                  SELECT 1 FROM (SELECT DISTINCT sg."gradeLevel" AS grade FROM "StudentGroups" sg WHERE sg."academicYearId" = l."academicYearId") gr
                   WHERE NOT EXISTS (
                     SELECT 1 FROM "SchoolBreaks" b
                      WHERE b."academicYearId" = l."academicYearId" AND d.d::date BETWEEN b."startDate" AND b."endDate"
                        AND (
                          (b."minGradeLevel" IS NULL AND b."maxGradeLevel" IS NULL)
                          OR (gr.grade IS NOT NULL
                              AND (b."minGradeLevel" IS NULL OR gr.grade >= b."minGradeLevel")
                              AND (b."maxGradeLevel" IS NULL OR gr.grade <= b."maxGradeLevel"))
                        )
                   )
                )
              )
            )
          ) c;
        END IF;
      END IF;

      IF closed IS NOT NULL AND l."dayOfWeek" <= 5 THEN
        v_start := greatest(coalesce(l."startDate", yr."startDate"), coalesce(cand."startDate", yr."startDate"));
        v_end := least(coalesce(l."endDate", yr."endDate"), coalesce(cand."endDate", yr."endDate"));
        IF NOT (v_start > v_end OR v_start < yr."startDate" OR v_end > yr."endDate") THEN
          asked := false;
          open_found := false;
          FOR monday IN
            SELECT g.g::date FROM generate_series(date_trunc('week', v_start::timestamp), v_end::timestamp, interval '7 days') AS g(g)
          LOOP
            odd := (extract(week FROM monday)::int % 2) = 1;
            IF (l."recurrence" = 'ALL_WEEKS' OR ((l."recurrence" = 'ODD_WEEKS') = odd))
               AND (cand."recurrence" = 'ALL_WEEKS' OR ((cand."recurrence" = 'ODD_WEEKS') = odd)) THEN
              asked := true;
              IF NOT (monday = ANY (closed)) THEN
                open_found := true;
                EXIT;
              END IF;
            END IF;
          END LOOP;
          IF asked AND NOT open_found THEN
            CONTINUE;
          END IF;
        END IF;
      END IF;

      RAISE EXCEPTION 'ML409 %: lesson % stands against lesson %', cand.kind, l."id", cand."id"
        USING ERRCODE = 'ML409',
              DETAIL = format('kind=%s lessonId=%s otherLessonId=%s', cand.kind, l."id", cand."id");
    END LOOP;

    RETURN NULL;
  END
  $fn$;

  REVOKE ALL ON FUNCTION app.master_lesson_is_booked_once() FROM PUBLIC;

  CREATE CONSTRAINT TRIGGER "MasterLessons_a_lesson_is_booked_once"
      AFTER INSERT ON "MasterLessons"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW WHEN (NOT NEW."isParked")
      EXECUTE FUNCTION app.master_lesson_is_booked_once();

  -- Bara när det som regeln läser har ändrats: en skrivning som sätter en kolumn till det värde den redan har (en PATCH utan ändring, en ändring av flera lektioner som
  -- nämner läraren och lämnar den) ändrar ingen dubbelbokning och nekas inte för en som redan fanns.
  CREATE CONSTRAINT TRIGGER "MasterLessons_a_lesson_is_booked_once_on_update"
      AFTER UPDATE OF "academicYearId", "teacherId", "coTeacherId", "roomId", "studentGroupId", "dayOfWeek", "startTime", "endTime",
                      "recurrence", "startDate", "endDate", "isParked"
      ON "MasterLessons"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW WHEN (
        NOT NEW."isParked"
        AND ROW(OLD."academicYearId", OLD."teacherId", OLD."coTeacherId", OLD."roomId", OLD."studentGroupId", OLD."dayOfWeek", OLD."startTime", OLD."endTime",
                OLD."recurrence", OLD."startDate", OLD."endDate", OLD."isParked")
            IS DISTINCT FROM
            ROW(NEW."academicYearId", NEW."teacherId", NEW."coTeacherId", NEW."roomId", NEW."studentGroupId", NEW."dayOfWeek", NEW."startTime", NEW."endTime",
                NEW."recurrence", NEW."startDate", NEW."endDate", NEW."isParked"))
      EXECUTE FUNCTION app.master_lesson_is_booked_once();

  CREATE CONSTRAINT TRIGGER "MasterLessonGroups_a_lesson_is_booked_once"
      AFTER INSERT OR UPDATE OF "masterLessonId", "studentGroupId"
      ON "MasterLessonGroups"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION app.master_lesson_is_booked_once();
END
$$;

COMMENT ON FUNCTION app.master_lesson_is_booked_once() IS
  'D1 (20270328090000): at COMMIT, takes the läsår''s advisory lock and raises ML409 (DETAIL kind=TEACHER|ROOM|GROUP lessonId= otherLessonId=) when another lesson of the year books the same teacher, room or class at an overlapping time in a week both run. The same rule as MasterLessonsService.findConflicts'' TEACHER, ROOM and GROUP arms, less what only the application can ask (pupils, buffers, shared rooms).';

-- g467 L-1: som de andra triggerfunktionerna.
REVOKE ALL ON FUNCTION app.master_lesson_exemption_ends() FROM PUBLIC;
