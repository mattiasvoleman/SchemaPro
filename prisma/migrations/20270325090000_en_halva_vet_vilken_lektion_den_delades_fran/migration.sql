-- En halva vet vilken lektion den delades från (E6-2b, U2).
--
-- Att dela en lektion från en vecka (E6-2) gör en ny lektion, B, av lektionens veckor från delningen. I Direkt flyttar delningen
-- själv de publicerade raderna från A till B och rad-id:na är desamma. I Utkast skrivs bara lektionerna, och raderna flyttas av nästa
-- publicering, som jämför varje lektion med sin rad i den gällande ögonblicksbilden: B finns inte där, och A:s rad säger att A hålls
-- hela läsåret. Publiceringen såg därför A som en lektion som kortats (raderna efter dess nya slut tas, med vikarie, sal för en dag
-- och anteckning) och B som en ny lektion (som läggs ut på nytt). Utan ett band mellan halvorna kan den inte se en delning som en delning.
--
-- Bandet är en kolumn på lektionen, "MasterLessons"."splitOfId": lektionen den delades från. Publiceringen följer den tills den når
-- en lektion som finns i ögonblicksbilden, gör B:s rad av A:s och flyttar A:s rader för B:s veckor till B. När B själv finns i den
-- gällande ögonblicksbilden används bandet inte: då är B:s eget id identiteten. Ögonblicksbilden bär det också
-- ("PublishedLessons"."splitOfId"): bandet av en lektion som publicerats gäller äldre publiceringar där lektionen ännu inte fanns.
--
--   * "MasterLessons"."splitOfId" UUID NULL, med nyckeln (splitOfId, schoolId) -> MasterLessons(id, schoolId): bandet pekar bara på en
--     lektion i samma skola. ON DELETE SET NULL ("splitOfId"): tas A bort nollas bandet och ingenting nekas (kolumnlistan finns från
--     Postgres 15, och utan den försöker en sammansatt nyckel nolla schoolId, som är NOT NULL). ON UPDATE NO ACTION, som skolans övriga
--     sammansatta nycklar sedan 20270115090000.
--   * CHECK: en lektion är inte sin egen halva.
--   * Ett delindex på de rader som har ett band, så att borttagningen av en lektion hittar dem som pekar på den utan att läsa tabellen.
--   * "PublishedLessons"."splitOfId" UUID NULL: ögonblicksbilden, utan nyckel, eftersom en publicerad rad överlever lektionen.
--
-- Kolumnerna är nya och tomma: ingen rad skrivs om, och en lektion som delats förut har inget band och behandlas som förut (en ny lektion).
-- API:t före den här namnger sina kolumner och läser inget band, så det påverkas inte av att kolumnen finns.
--
-- ADD COLUMN och ADD CONSTRAINT tar tabellens ACCESS EXCLUSIVE, och en lektionsskrivning som håller den ställer varje läsare bakom en
-- migrering som väntar. Därför tas låset på båda tabellerna NOWAIT, allt eller inget, i samma ordning som 20270307090000 (MasterLessons
-- först), om igen 50 ms senare medan en begäran håller det, och efter 30 s stannar den utan att ha gjort något och kan köras om.
-- lock_timeout begränsar varje väntan ingen förutsett. Filen har en $$-kropp, så Prisma kör den som en transaktion: ett avslag nedan
-- lämnar inget ändrat. Sitter en körning fast i Prismas migreringstabell efter ett avbrott (P3009) rättas det med
-- `prisma migrate resolve --rolled-back <namn>` innan den körs om.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "MasterLessons", "PublishedLessons" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'MasterLessons and PublishedLessons were not free in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  ALTER TABLE "MasterLessons" ADD COLUMN "splitOfId" UUID;
  ALTER TABLE "MasterLessons"
    ADD CONSTRAINT "MasterLessons_splitOfId_is_not_itself" CHECK ("splitOfId" IS NULL OR "splitOfId" <> "id");
  ALTER TABLE "MasterLessons"
    ADD CONSTRAINT "MasterLessons_splitOfId_schoolId_fkey"
    FOREIGN KEY ("splitOfId", "schoolId") REFERENCES "MasterLessons"("id", "schoolId")
    ON DELETE SET NULL ("splitOfId") ON UPDATE NO ACTION;
  CREATE INDEX "MasterLessons_splitOfId_schoolId_idx" ON "MasterLessons"("splitOfId", "schoolId") WHERE "splitOfId" IS NOT NULL;
  ALTER TABLE "PublishedLessons" ADD COLUMN "splitOfId" UUID;
END
$$;

COMMENT ON COLUMN "MasterLessons"."splitOfId" IS
  'E6-2b (20270325090000): the lesson this one was split from (E6-2, a cut from a week), set when the cut is made in Utkast. A publication follows it to a lesson in the snapshot it carries from and moves that lesson''s rows for this one''s weeks here, so that a cut is a cut and not one lesson cut short and another made. Used only while the published snapshot lacks this lesson. Cleared when the lesson it names is deleted.';
COMMENT ON COLUMN "PublishedLessons"."splitOfId" IS
  'E6-2b (20270325090000): MasterLessons.splitOfId as the publication had it. No key: a published row outlives its lesson.';
