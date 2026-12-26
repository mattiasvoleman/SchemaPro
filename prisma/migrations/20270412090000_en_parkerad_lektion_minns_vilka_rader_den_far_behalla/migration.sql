-- EN PARKERAD LEKTION MINNS VILKA KALENDERRADER DEN FÅR BEHÅLLA (S2b).
--
-- En återställning, eller brädets Ångra, kan lägga en lektion tillbaka på brickan. Lektionen får då de rader den hade, inte de som har lagts ut sedan
-- dess. I Direkt tas de sena raderna direkt. I Utkast får kalendern inte ändras före publiceringen, så det lektionen får behålla skrivs här och
-- publiceringen tar de andra raderna (src/calendar/tray-rows.ts).
--
--   {"weeks": [{"from": "2096-08-13", "to": "2096-10-15"}]}   måndagarna i första och sista veckan av varje följd av veckor med rader
--   {"until": "2096-08-01T10:00:00.000Z"}                      en version sparad innan veckorna antecknades: rader gjorda till dess
--
-- NULL (det vanliga) betyder att ingenting väntar. Kolumnen säger inget om grundschemat och räknas inte som en ändring av lektionen.
--
-- Anteckningen slutar gälla när lektionen lämnar eller återvänder till brickan, vad som än skriver det: läggs den igen eller parkeras den för hand
-- står raderna där de står. Därför en trigger och inte en rad i varje skrivväg.
--
-- MasterLessons läses av nästan allt, så ett ALTER som väntar på låset ställer alla bakom sig. Därför tas låset NOWAIT, om igen 50 ms senare medan en begäran håller det, och efter 30 s
-- stannar filen utan att ha gjort något och kan köras om: prisma migrate resolve --rolled-back 20270412090000_en_parkerad_lektion_minns_vilka_rader_den_far_behalla, sedan migrate deploy igen.

CREATE FUNCTION app.master_lesson_tray_note_ends() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
BEGIN
  NEW."trayRows" := NULL;
  RETURN NEW;
END
$$;

-- Ingen får köra funktionen själv: en trigger behöver ingen EXECUTE för att gå.
REVOKE ALL ON FUNCTION app.master_lesson_tray_note_ends() FROM PUBLIC;
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.master_lesson_tray_note_ends() FROM %I', r);
    END IF;
  END LOOP;
END
$$;

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "MasterLessons" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'MasterLessons was not free in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  ALTER TABLE "MasterLessons" ADD COLUMN "trayRows" jsonb;

  CREATE TRIGGER "MasterLessons_tray_note_ends"
      BEFORE UPDATE OF "isParked" ON "MasterLessons"
      FOR EACH ROW WHEN (OLD."isParked" IS DISTINCT FROM NEW."isParked" AND OLD."trayRows" IS NOT NULL)
      EXECUTE FUNCTION app.master_lesson_tray_note_ends();
END
$$;

COMMENT ON COLUMN "MasterLessons"."trayRows" IS
  'S2b (20270412090000): vilka kalenderrader en lektion på brickan får behålla när nästa publicering i Utkast tar de andra. NULL: ingenting väntar. Slutar gälla när isParked ändras.';
