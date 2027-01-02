-- EN LEKTION MINNS SIN SAL FÖRE ETT BYTE FÖR DAGEN (A4b).
--
-- Veckan säger "Ny sal" på en lektion vars sal har bytts för dagen. Grundschemat går före kalendern i Utkast och gamla veckor behåller gamla salar i båda lägena, så det går inte att räkna fram vid
-- läsningen: raden minns salen den stod i. Tomt: salen är inte bytt för dagen. Det första bytet sätter kolumnen, fler byten rör den inte, och ett byte tillbaka till samma sal tömmer den
-- (src/calendar/room-change.ts). Den töms när raden får schemats sal igen. En borttagen sal lämnar kolumnen tom.
--
-- Ingen ifyllnad: det finns inget spår av tidigare byten. Migreringen körs före merge, och API:t före utgåvan ser inte kolumnen.
--
-- LÅSEN. CalendarLessons läses av nästan allt, så ett ALTER som väntar på låset ställer alla bakom sig. Därför tas låsen NOWAIT, om igen 50 ms senare medan en begäran håller dem, och efter 30 s
-- stannar filen utan att ha gjort något och kan köras om: prisma migrate resolve --rolled-back 20270512090000_en_lektion_minns_sin_sal_fore_ett_byte_for_dagen, sedan migrate deploy igen. Filen
-- har ett DO-block och går därför i en transaktion.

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
    ADD COLUMN "roomChangedFromId" uuid,
    ADD CONSTRAINT "CalendarLessons_roomChangedFromId_schoolId_fkey" FOREIGN KEY ("roomChangedFromId", "schoolId")
      REFERENCES "Rooms" ("id", "schoolId") ON DELETE SET NULL ("roomChangedFromId") ON UPDATE NO ACTION;

  -- En sal som tas bort letar upp sina rader här: bara de märkta, som är få.
  CREATE INDEX "CalendarLessons_roomChangedFromId_schoolId_idx" ON "CalendarLessons" ("roomChangedFromId", "schoolId") WHERE "roomChangedFromId" IS NOT NULL;
END
$$;

COMMENT ON COLUMN "CalendarLessons"."roomChangedFromId" IS
  'A4b (20270512090000): salen lektionen stod i innan någon bytte den för dagen. NULL: inte bytt, ingen sal då, eller salen är borttagen sedan dess.';
