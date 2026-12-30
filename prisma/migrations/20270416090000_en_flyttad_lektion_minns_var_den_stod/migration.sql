-- EN FLYTTAD LEKTION MINNS VAR DEN STOD (V1a).
--
-- En klasslärares flytt av en lektion för dagen står i ClassTeacherChanges, och den raden kan ingen annan skriva. Administratören ska kunna göra samma flytt och ångra den (V1b), så spåret läggs på
-- lektionen själv: dagen, klockslagen och salen före flytten. Tomt: lektionen står inte flyttad. Den första flytten sätter dem, fler flyttar rör dem inte, och en flytt tillbaka till samma tid
-- tömmer dem (src/calendar/moved-from.ts). En borttagen sal lämnar salen före flytten tom.
--
-- IFYLLNADEN. De flyttar som redan är publicerade fylls i ur klasslärarens rader: dagen, tiden och salen som den FÖRSTA flytten fann, för en lektion som står där den SENASTE satte den. En lektion
-- som en malländring har skrivit om sedan dess står inte där, och märks inte. Migreringen körs före merge, så API:t före utgåvan skriver under några minuter flyttar utan kolumnerna. Blocken mellan
-- märkena nedan kan köras igen som de står: de ändrar ingen rad som redan stämmer. En lektion som flyttats, flyttats tillbaka och flyttats igen får den allra första flyttens dag, inte den senaste
-- utflyttningens, och det godtas. En post som saknar lektionens klockslag före flytten hoppas över.
--
-- LÄSFRÅGAN, efter driftsättningen. 0 och 0 väntat; annat: kör de två satserna mellan ifyllnadens märken en gång till.
-- >>> läsfråga
-- WITH origin AS (
--   SELECT DISTINCT ON (t."calendarLessonId") t."calendarLessonId", t."schoolId", t."baseSnapshot"
--     FROM "ClassTeacherChanges" t
--    WHERE t."kind" = 'OCCASION_MOVE' AND t."status" = 'PUBLISHED' AND t."calendarLessonId" IS NOT NULL
--    ORDER BY t."calendarLessonId", t."publishedAt", t."id"
-- ), latest AS (
--   SELECT DISTINCT ON (t."calendarLessonId") t."calendarLessonId",
--          (t."targetDate" + t."targetStart") AT TIME ZONE s."timezone" AS "startsAt",
--          (t."targetDate" + t."targetEnd") AT TIME ZONE s."timezone" AS "endsAt"
--     FROM "ClassTeacherChanges" t JOIN "Schools" s ON s."id" = t."schoolId"
--    WHERE t."kind" = 'OCCASION_MOVE' AND t."status" = 'PUBLISHED' AND t."calendarLessonId" IS NOT NULL
--    ORDER BY t."calendarLessonId", t."publishedAt" DESC, t."id" DESC
-- )
-- SELECT (SELECT count(*) FROM "CalendarLessons" c
--           JOIN origin o ON o."calendarLessonId" = c."id" AND o."schoolId" = c."schoolId"
--           JOIN latest l ON l."calendarLessonId" = c."id"
--          WHERE c."movedFromDate" IS NULL AND c."startsAt" = l."startsAt" AND c."endsAt" = l."endsAt"
--            AND o."baseSnapshot" ->> 'startsAt' IS NOT NULL AND o."baseSnapshot" ->> 'endsAt' IS NOT NULL
--            AND (c."startsAt" <> (o."baseSnapshot" ->> 'startsAt')::timestamptz OR c."endsAt" <> (o."baseSnapshot" ->> 'endsAt')::timestamptz)) AS "utanKolumner",
--        (SELECT count(*) FROM "CalendarLessons" c
--          WHERE c."movedFromDate" IS NOT NULL AND c."startsAt" = c."movedFromStartsAt" AND c."endsAt" = c."movedFromEndsAt") AS "tillbakaMenMarkta";
-- <<< läsfråga
--
-- LÅSEN. CalendarLessons läses av nästan allt, så ett ALTER som väntar på låset ställer alla bakom sig. Därför tas låsen NOWAIT, om igen 50 ms senare medan en begäran håller dem, och efter 30 s
-- stannar filen utan att ha gjort något och kan köras om: prisma migrate resolve --rolled-back 20270416090000_en_flyttad_lektion_minns_var_den_stod, sedan migrate deploy igen. Filen har ett
-- DO-block och går därför i en transaktion.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "CalendarLessons" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "Rooms" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'CalendarLessons and Rooms were not free in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  ALTER TABLE "CalendarLessons"
    ADD COLUMN "movedFromDate" date,
    ADD COLUMN "movedFromStartsAt" timestamptz(6),
    ADD COLUMN "movedFromEndsAt" timestamptz(6),
    ADD COLUMN "movedFromRoomId" uuid,
    ADD CONSTRAINT "CalendarLessons_movedFrom_check" CHECK (
      ("movedFromDate" IS NULL AND "movedFromStartsAt" IS NULL AND "movedFromEndsAt" IS NULL AND "movedFromRoomId" IS NULL)
      OR ("movedFromDate" IS NOT NULL AND "movedFromStartsAt" IS NOT NULL AND "movedFromEndsAt" IS NOT NULL AND "movedFromStartsAt" < "movedFromEndsAt")),
    ADD CONSTRAINT "CalendarLessons_movedFromRoomId_schoolId_fkey" FOREIGN KEY ("movedFromRoomId", "schoolId")
      REFERENCES "Rooms" ("id", "schoolId") ON DELETE SET NULL ("movedFromRoomId") ON UPDATE NO ACTION;

  -- En sal som tas bort letar upp sina rader här: bara de märkta, som är få.
  CREATE INDEX "CalendarLessons_movedFromRoomId_schoolId_idx" ON "CalendarLessons" ("movedFromRoomId", "schoolId") WHERE "movedFromRoomId" IS NOT NULL;
  -- Utläggningen frågar vilka dagar en skolas flyttade lektioner flyttades från (calendar.service.ts), och läser bara de märkta.
  CREATE INDEX "CalendarLessons_schoolId_movedFromDate_idx" ON "CalendarLessons" ("schoolId", "movedFromDate") WHERE "movedFromDate" IS NOT NULL;
END
$$;

-- >>> ifyllnad
WITH origin AS (
  SELECT DISTINCT ON (t."calendarLessonId") t."calendarLessonId", t."schoolId", t."date", t."baseSnapshot"
    FROM "ClassTeacherChanges" t
   WHERE t."kind" = 'OCCASION_MOVE' AND t."status" = 'PUBLISHED' AND t."calendarLessonId" IS NOT NULL
   ORDER BY t."calendarLessonId", t."publishedAt", t."id"
), latest AS (
  SELECT DISTINCT ON (t."calendarLessonId") t."calendarLessonId",
         (t."targetDate" + t."targetStart") AT TIME ZONE s."timezone" AS "startsAt",
         (t."targetDate" + t."targetEnd") AT TIME ZONE s."timezone" AS "endsAt"
    FROM "ClassTeacherChanges" t JOIN "Schools" s ON s."id" = t."schoolId"
   WHERE t."kind" = 'OCCASION_MOVE' AND t."status" = 'PUBLISHED' AND t."calendarLessonId" IS NOT NULL
   ORDER BY t."calendarLessonId", t."publishedAt" DESC, t."id" DESC
)
UPDATE "CalendarLessons" c
   SET "movedFromDate" = o."date",
       "movedFromStartsAt" = (o."baseSnapshot" ->> 'startsAt')::timestamptz,
       "movedFromEndsAt" = (o."baseSnapshot" ->> 'endsAt')::timestamptz,
       "movedFromRoomId" = (SELECT r."id" FROM "Rooms" r WHERE r."id" = (o."baseSnapshot" ->> 'roomId')::uuid AND r."schoolId" = c."schoolId")
  FROM origin o
  JOIN latest l ON l."calendarLessonId" = o."calendarLessonId"
 WHERE c."id" = o."calendarLessonId" AND c."schoolId" = o."schoolId"
   AND c."movedFromDate" IS NULL
   AND c."startsAt" = l."startsAt" AND c."endsAt" = l."endsAt"
   AND o."baseSnapshot" ->> 'startsAt' IS NOT NULL AND o."baseSnapshot" ->> 'endsAt' IS NOT NULL
   AND (c."startsAt" <> (o."baseSnapshot" ->> 'startsAt')::timestamptz OR c."endsAt" <> (o."baseSnapshot" ->> 'endsAt')::timestamptz);

-- En märkt lektion som står på sin gamla tid igen (flyttad tillbaka av API:t före utgåvan) är inte flyttad.
UPDATE "CalendarLessons"
   SET "movedFromDate" = NULL, "movedFromStartsAt" = NULL, "movedFromEndsAt" = NULL, "movedFromRoomId" = NULL
 WHERE "movedFromDate" IS NOT NULL AND "startsAt" = "movedFromStartsAt" AND "endsAt" = "movedFromEndsAt";
-- <<< ifyllnad

COMMENT ON COLUMN "CalendarLessons"."movedFromDate" IS
  'V1a (20270416090000): dagen lektionen stod på före den första flytten för dagen. NULL: inte flyttad. Sätts och töms tillsammans med movedFromStartsAt och movedFromEndsAt.';
COMMENT ON COLUMN "CalendarLessons"."movedFromRoomId" IS
  'V1a (20270416090000): salen före flytten. NULL: inte flyttad, ingen sal då, eller salen är borttagen sedan dess.';
