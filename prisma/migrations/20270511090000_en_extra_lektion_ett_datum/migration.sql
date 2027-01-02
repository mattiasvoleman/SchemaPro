-- EN EXTRA LEKTION ETT DATUM (G6).
--
-- Dagsplaneringen kan lägga till en lektion som grundschemat inte har, ett enstaka datum. Raden är en vanlig CalendarLessons-rad utan mall, och "utan mall" betyder redan två andra saker (mallen
-- är borttagen; en aktivitets ersättningslektion), så den märks: "addedAt" är när den lades till. Märket avgör att den får tas bort igen (Ta bort) och att timplanens publicerade spann inte räknar
-- den. Ingen "vem": en ny personnyckel kräver en gallringsväg och behövs inte (src/calendar/extra-lesson.service.ts).
--
-- Ingen ifyllnad: inga sådana rader finns sedan tidigare. Migreringen körs före merge, och API:t före utgåvan ser inte kolumnen.
--
-- RÄTTIGHETERNA. Rollerna bakom PostgREST har SELECT på hela tabellen och inga rättigheter per kolumn, så kolumnen läses med resten av raden av dem som får läsa raden (RLS). Den säger bara att
-- lektionen är tillagd.
--
-- LÅSEN. CalendarLessons läses av nästan allt, så ett ALTER som väntar på låset ställer alla bakom sig. Därför tas låset NOWAIT, om igen 50 ms senare medan en begäran håller det, och efter 30 s
-- stannar filen utan att ha gjort något och kan köras om: prisma migrate resolve --rolled-back 20270511090000_en_extra_lektion_ett_datum, sedan migrate deploy igen. Filen har ett DO-block och går
-- därför i en transaktion.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "CalendarLessons" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'CalendarLessons was not free in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  ALTER TABLE "CalendarLessons" ADD COLUMN "addedAt" timestamptz(6);
END
$$;

COMMENT ON COLUMN "CalendarLessons"."addedAt" IS
  'G6 (20270511090000): när lektionen lades till för sitt datum från Dagsplaneringen. NULL: en lektion ur grundschemat, en aktivitets ersättningslektion eller en vars mall är borttagen.';
