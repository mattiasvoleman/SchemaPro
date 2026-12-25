-- Publiceringen frågar om lunchrasten (L1, omgång 21).
--
-- Kontrollen PUB_LUNCH_NOT_SET frågade bara om skolan har ställt in en lunch. Veckan som publiceras kunde ändå lämna en klass utan någon ledig tid i lunchfönstret en veckodag, och ingen fick veta
-- det: efter att en omgång lämnats till motorn räknas lektionerna inte av någon fråga som bara gäller de låsta. Den nya kontrollen PUB_LUNCH_BREAK frågar samma regel (src/swaps/lunch-break.ts)
-- om varje lektion som körs i det publicerade intervallet, låst eller inte.
--
-- En kolumn för skolans val, som de andra kontrollernas: WARN tills skolan valt något annat. Ingen rad ändras.
--
-- PublicationSettings läses av varje skrivning av grundschemat (app.school_publish_mode i triggrarna), så ett ALTER som väntar på låset ställer dem alla bakom sig. Därför tas låset
-- NOWAIT, om igen 50 ms senare medan en begäran håller det, och efter 30 s stannar filen utan att ha gjort något och kan köras om (som 20270312090000): prisma migrate resolve
-- --rolled-back 20270410090000_publiceringen_fragar_om_lunchrasten, sedan migrate deploy igen.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "PublicationSettings" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'PublicationSettings was not free in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  ALTER TABLE "PublicationSettings"
    ADD COLUMN "gateLunchBreak" "PublishGateMode" NOT NULL DEFAULT 'WARN';
END
$$;

COMMENT ON COLUMN "PublicationSettings"."gateLunchBreak" IS
  'Publiceringen frågar om lunchrasten (20270410090000): whether PUB_LUNCH_BREAK, a class with no lunch break on a weekday in the week that is published (every lesson counted, locked or not), warns or stops a publish. WARN until the school chooses.';
