-- Ett pass som släpps följer lektionen (dagsbeslut, avbokningar).
--
-- Ett pass slutar följa sin lektion när det blir inställt eller får en vikarie. Ändras lektionens lärare medan passet är låst, fanns det sedan ingenting
-- att jämföra med när det släpptes: den gamla läraren gick inte att skilja från en lärare som gällde bara den dagen. Här sparas lektionens lärare och
-- medlärare som de var när passet slutade följa den: {"lead": uuid | null, "co": uuid | null}. NULL betyder att passet följer lektionen, eller att det
-- låstes före den här kolumnen; då gör ett släpp som förr. API:et skriver värdet när passet låses och tömmer det när passet släpps.
--
-- Ingen främmande nyckel: värdet är bara det ett släpp jämför med, och en borttagen persons id pekar då på ingen rad.
--
-- BAKÅTKOMPATIBEL I EN VERSION: en ny nullbar kolumn utan standardvärde, ingen tabell skrivs om och inget data ändras. Det gamla API:t nämner den inte.
--
-- CalendarLessons läses av nästan allt, så ett ALTER som väntar på låset ställer alla bakom sig. Därför tas låset NOWAIT, om igen 50 ms senare medan en
-- begäran håller det, och efter 30 s stannar filen utan att ha gjort något och kan köras om: prisma migrate resolve --rolled-back
-- 20270415090000_ett_pass_minns_lektionens_larare, sedan migrate deploy igen.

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

  ALTER TABLE "CalendarLessons" ADD COLUMN "teachersWhenLeft" jsonb;
END
$$;

COMMENT ON COLUMN "CalendarLessons"."teachersWhenLeft" IS
  '20270415090000: lektionens lärare och medlärare när passet slutade följa den (inställt eller vikarie). NULL: passet följer lektionen, eller låstes före kolumnen.';
