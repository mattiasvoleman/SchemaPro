-- En raderad eller pseudonymiserad elevs namn lämnar vårdnadshavarens notiser.
--
-- ## Vad notisen säger
--
-- En vårdnadshavare med mer än ett barn i skolan får i notisen om en lektion veta vilket eller vilka barn den gäller:
-- meta.children, en lista av {id, name}, på vårdnadshavarens egen rad (NotificationsService.childrenToName). Namnet är det som
-- vårdnadshavarens egna sidor använder: förnamnet, och mer när två barn heter lika. Push och e-post har det inte.
--
-- ## Elevens id och namn i json
--
-- meta.children är ingen nyckel, så varken raderingen eller pseudonymiseringen når den av sig själv. Utlösarna på "Users" från
-- 20270426090000 (app.notices_forget_pupils) tar redan elevens id ur meta.pupilIds. Samma funktion tar nu också elevens post ur
-- meta.children, i alla slags notiser, i samma transaktion som eleven raderas eller pseudonymiseras.
--
-- ## Låset
--
-- Funktionen byts och inget annat: utlösarna står kvar, och ingen tabell låses.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE att API:t mergas, så att ingen notis får meta.children innan funktionen tar hand om den. API:t som är ute
-- märker ingenting.

CREATE OR REPLACE FUNCTION app.notices_forget_pupils()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  schools uuid[];
  gone text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT o."schoolId"), array_agg(o."id"::text) INTO schools, gone
      FROM o WHERE o."role" = 'STUDENT';
  ELSE
    -- The pair of 20270321090000: a FULL JOIN in a materialised CTE cannot be planned as a nested loop, whatever the first
    -- write of the connection was (scripts/test/probe-ss12000-planer.ts).
    WITH pair AS MATERIALIZED (
      SELECT o."id" AS before_id, o."pseudonymisedAt" AS before_at, n."id" AS after_id, n."pseudonymisedAt" AS after_at, n."schoolId" AS school
        FROM n FULL JOIN o ON o."id" = n."id"
    )
    SELECT array_agg(DISTINCT school), array_agg(after_id::text) INTO schools, gone
      FROM pair
     WHERE before_id IS NOT NULL AND after_id IS NOT NULL AND before_at IS NULL AND after_at IS NOT NULL;
  END IF;
  IF gone IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE "Notifications" nt
     SET "meta" = jsonb_set(nt."meta", '{pupilIds}', coalesce(
           (SELECT jsonb_agg(p.id) FROM jsonb_array_elements_text(nt."meta" -> 'pupilIds') AS p(id) WHERE p.id <> ALL (gone)),
           '[]'::jsonb))
   WHERE nt."schoolId" = ANY (schools)
     AND nt."type" = 'ABSENCE_WATCH_DIGEST'
     AND jsonb_typeof(nt."meta" -> 'pupilIds') = 'array'
     AND nt."meta" -> 'pupilIds' ?| gone;
  -- The children a guardian's notice names, whatever its kind: the id and the name go together.
  UPDATE "Notifications" nt
     SET "meta" = jsonb_set(nt."meta", '{children}', coalesce(
           (SELECT jsonb_agg(c.entry ORDER BY c.at)
              FROM jsonb_array_elements(nt."meta" -> 'children') WITH ORDINALITY AS c(entry, at)
             WHERE c.entry ->> 'id' <> ALL (gone)),
           '[]'::jsonb))
   WHERE nt."schoolId" = ANY (schools)
     AND jsonb_typeof(nt."meta" -> 'children') = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(nt."meta" -> 'children') AS c(entry) WHERE c.entry ->> 'id' = ANY (gone));
  RETURN NULL;
END
$$;
