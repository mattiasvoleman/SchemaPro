-- Publiceringen frågar om lunchrasten (L1, omgång 19).
--
-- Kontrollen PUB_LUNCH_NOT_SET frågade bara om skolan har ställt in en lunch. Veckan som publiceras kunde ändå lämna en klass utan någon ledig tid i lunchfönstret en veckodag, och ingen fick veta
-- det: efter att en omgång lämnats till motorn räknas lektionerna inte av någon fråga som bara gäller de låsta. Den nya kontrollen PUB_LUNCH_BREAK frågar samma regel (src/swaps/lunch-break.ts)
-- om varje lektion som körs i det publicerade intervallet, låst eller inte.
--
-- En kolumn för skolans val, som de andra kontrollernas: WARN tills skolan valt något annat. Ingen rad ändras.

ALTER TABLE "PublicationSettings"
  ADD COLUMN "gateLunchBreak" "PublishGateMode" NOT NULL DEFAULT 'WARN';

COMMENT ON COLUMN "PublicationSettings"."gateLunchBreak" IS
  'Publiceringen frågar om lunchrasten (20270410090000): whether PUB_LUNCH_BREAK, a class with no lunch break on a weekday in the week that is published (every lesson counted, locked or not), warns or stops a publish. WARN until the school chooses.';
