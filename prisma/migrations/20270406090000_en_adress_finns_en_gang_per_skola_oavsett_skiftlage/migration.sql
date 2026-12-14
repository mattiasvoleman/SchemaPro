-- P4 (omgång 18, dataskyddet före 2027-01-01): en e-postadress finns en gång per skola, i vilket skiftläge den än skrivs (g718 H-1, g481 L-4).
--
-- Nyckeln på "Users" är ("schoolId", "email") och jämför bytes, så `Anna@skola.se` och `anna@skola.se` är två rader för den. Gatewayen jämför utan skiftläge på varje skrivväg
-- (assertAddressIsFree i src/users/users.service.ts, och kravimporten läser en adress med mode: 'insensitive'), men två skrivningar i samma ögonblick kan båda passera den, och en
-- skrivväg som inte frågar (en SQL-funktion, ett skript) gjorde det inte alls. Här lägger databasen sin egen nyckel: en adress är en person i skolan, hur den än stavas.
--
-- Vad migreringen gör, i ordning, i en transaktion:
--   1. Tar "Users" i SHARE (skrivningar mot tabellen väntar på filen, läsningar och KEY SHARE från främmande nycklar gör det inte), med NOWAIT i en slinga: den väntar aldrig medan den håller
--      ett lås, och efter 30 s stoppar den utan att ha ändrat något och kan köras om.
--   2. Räknar de adresser som två eller fler personer i samma skola har när skiftläget bortses från. Finns någon stoppar migreringen med antalet (aldrig en adress) och ändrar inget:
--      den städar inte åt skolan, eftersom vilken av två personer som ska behålla adressen är skolans val.
--   3. `CREATE UNIQUE INDEX "Users_schoolId_lower_email_key" ON "Users" ("schoolId", lower("email"))`. En person utan adress (NULL) har ingen post att stöta mot: nyckeln tillåter lika många som förut.
--
-- Den gamla nyckeln ("Users_schoolId_email_key", Prisma-schemats @@unique) står kvar: ett Prisma-anrop på schoolId_email och varje ON CONFLICT ("schoolId", "email") läser den. Den nya är
-- strängare, så den gamla skyddar inget som den nya inte redan gör; den kan tas bort i en senare migrering när ingen läser den. Samma adress i två skolor är fortfarande två rader (en
-- inloggning kan ha flera skolor, 20261204090000).
--
-- En skrivning som nu stöter mot nyckeln får SQLSTATE 23505, som gatewayens filter svarar som ett 409 ("A resource with the same unique identifier already exists."), på samma sätt som
-- assertAddressIsFree svarar. Kravimporten rapporterar den på raden (P2002 i writePeople).

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
  clashes integer;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Users" IN SHARE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Users was not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270406090000_en_adress_finns_en_gang_per_skola_oavsett_skiftlage, then deploy)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  SELECT count(*)::integer INTO clashes
    FROM (
      SELECT 1
        FROM "Users" u
       WHERE u."email" IS NOT NULL
       GROUP BY u."schoolId", lower(u."email")
      HAVING count(*) > 1
    ) AS d;
  IF clashes > 0 THEN
    RAISE EXCEPTION '% address(es) are held by more than one person of the same school when case is ignored: nothing is changed. Say which person keeps each address and change the others first (the migration never names an address).', clashes
      USING ERRCODE = 'unique_violation';
  END IF;
END
$$;

CREATE UNIQUE INDEX "Users_schoolId_lower_email_key" ON "Users" ("schoolId", lower("email"));

COMMENT ON INDEX "Users_schoolId_lower_email_key" IS
  'En adress är en person i skolan, i vilket skiftläge den än skrivs (P4, g718 H-1). NULL har ingen post. Prisma-schemat kan inte uttrycka den; ("schoolId", "email") står kvar för @@unique.';
