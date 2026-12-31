-- Ett köat besked om en elevs frånvaro går inte till vårdnadshavaren efter 18-årsdagen.
--
-- ## Regeln
--
-- Ett mejl eller en push om en elevs frånvaro går inte ut till en vårdnadshavare om eleven är myndig när det ska skickas, också
-- när beskedet skrevs dagen före. Det gäller ABSENCE_UNREPORTED och vårdnadshavarnas ABSENCE_WATCH_DIGEST. Sammanställningen går
-- inte ut när något av barnen den bygger på är myndigt: antalet i texten räknar det annars med. Notisen och sidan har
-- vårdnadshavaren kvar.
--
-- ## Var den hålls
--
--   * app.outbound_withheld_absence_notices svarar leveransen, när raden planeras och före varje paket, vilka av notiserna som
--     inte får gå. Den är en jobbdörr som de andra app.outbound_*: en inloggning nekas.
--   * app.absence_watch_digest skriver i vårdnadshavarens notis vilka elever sammanställningen bygger på (meta.pupilIds, mottagarens
--     egna barn). Raderna som funktionen svarar leveransen med har dem inte.
--   * En oanmäld frånvaro prövas mot eleven den nämner (meta.studentId), också när kopplingen till eleven har tagits bort sedan den
--     skrevs.
--   * En notis som inte säger vem den gäller (skriven före filen) hålls inne för den som har ett myndigt barn: då går det inte att
--     visa att den gäller något annat.
--
-- Inga rader skrivs och inga befintliga notiser ändras.
--
-- ## Elevens id i json
--
-- meta.pupilIds är ingen nyckel, så varken raderingen eller pseudonymiseringen når den av sig själv. En utlösare på "Users" tar
-- id:t ur varje notis i samma transaktion som eleven raderas eller pseudonymiseras, vilken väg det än sker.
--
-- ## Funktionen läses ur katalogen
--
-- app.absence_watch_digest ändras på två namngivna ställen i den text som står i databasen: saknas något av dem stannar filen utan
-- att ha ändrat något.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE att API:t mergas: det nya API:t frågar app.outbound_withheld_absence_notices. API:t som är ute märker
-- ingenting.
--
-- ## Låset
--
-- En utlösare på "Users" kräver SHARE ROW EXCLUSIVE på tabellen. Ett väntande lås skulle köa varje senare skrivning på "Users"
-- bakom sig, så låset tas först i filen, NOWAIT, med nya försök i 30 sekunder. Går det inte stannar filen utan att ha ändrat
-- något.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Users" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Users was not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270426090000_ett_koat_besked_om_franvaro_gar_inte_till_vardnadshavaren_efter_18_arsdagen first)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE FUNCTION app.outbound_withheld_absence_notices(p_school uuid, p_notifications uuid[])
RETURNS TABLE(notification_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'OUTBOUND_NOTICES_IS_THE_JOBS' USING ERRCODE = 'OB403';
  END IF;
  RETURN QUERY
    SELECT n."id" FROM "Notifications" n
     WHERE n."schoolId" = p_school AND n."id" = ANY (p_notifications)
       AND CASE
             WHEN n."type"::text = 'ABSENCE_UNREPORTED' THEN
               app.absence_notice_is_withheld(n."schoolId", n."userId", n."meta")
               OR app.pupil_has_come_of_age(
                    CASE WHEN n."meta" ->> 'studentId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                         THEN (n."meta" ->> 'studentId')::uuid END, n."schoolId")
             WHEN n."type"::text = 'ABSENCE_WATCH_DIGEST' AND n."meta" ->> 'group' = 'GUARDIAN' THEN
               coalesce(
                 -- One pupil it rests on is of age now, and the text counts that one too.
                 (SELECT bool_or(app.pupil_has_come_of_age(p.id::uuid, n."schoolId"))
                    FROM jsonb_array_elements_text(
                           CASE WHEN jsonb_typeof(n."meta" -> 'pupilIds') = 'array' THEN n."meta" -> 'pupilIds' ELSE '[]'::jsonb END) AS p(id)
                   WHERE p.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
                 -- It names nobody: the pupils the guardian has.
                 EXISTS (SELECT 1 FROM "GuardianStudents" gs
                          WHERE gs."schoolId" = n."schoolId" AND gs."guardianId" = n."userId"
                            AND app.pupil_has_come_of_age(gs."studentId", gs."schoolId")))
             ELSE false
           END;
END
$$;

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.outbound_withheld_absence_notices(uuid, uuid[]) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.outbound_withheld_absence_notices(uuid, uuid[]) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.outbound_withheld_absence_notices(uuid, uuid[]) TO app_authenticated;
  END IF;
END
$$;

COMMENT ON FUNCTION app.outbound_withheld_absence_notices(uuid, uuid[]) IS
  'The notices of a pupil''s absence that must not go by mail or push to a guardian, the pupil being of age (20270426090000).';

-- ---------------------------------------------------------------------------
-- What a guardians' digest rests on
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  fn constant regprocedure := 'app.absence_watch_digest(uuid, "AbsenceWatchGroup", date, date, date)'::regprocedure;
  olds constant text[] := ARRAY[
    $o$'open', p.open_n, 'crossed', p.crossed_n)$o$,
    $o$SELECT w."id", w."userId", pl.email, w."meta"$o$];
  news constant text[] := ARRAY[
    $n$'open', p.open_n, 'crossed', p.crossed_n)
           || CASE WHEN p_group = 'GUARDIAN' THEN jsonb_build_object('pupilIds', p.student_ids) ELSE '{}'::jsonb END$n$,
    $n$SELECT w."id", w."userId", pl.email, w."meta" - 'pupilIds'$n$];
  def text := pg_get_functiondef(fn);
  seen int;
BEGIN
  FOR i IN 1 .. array_length(olds, 1) LOOP
    seen := (length(def) - length(replace(def, olds[i], ''))) / length(olds[i]);
    IF seen <> 1 THEN
      RAISE EXCEPTION '% is not as 20270426090000 expects: % occurrences of "%", expected 1', fn, seen, olds[i];
    END IF;
    def := replace(def, olds[i], news[i]);
  END LOOP;
  EXECUTE def;
END
$$;

-- ---------------------------------------------------------------------------
-- A pupil who is deleted or pseudonymised leaves what the digests name
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.notices_forget_pupils()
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
  RETURN NULL;
END
$$;

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.notices_forget_pupils() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.notices_forget_pupils() FROM %I', r);
    END IF;
  END LOOP;
END
$$;

CREATE TRIGGER "Users_notices_forget_deleted_pupils"
  AFTER DELETE ON "Users" REFERENCING OLD TABLE AS o
  FOR EACH STATEMENT EXECUTE FUNCTION app.notices_forget_pupils();
CREATE TRIGGER "Users_notices_forget_pseudonymised_pupils"
  AFTER UPDATE ON "Users" REFERENCING OLD TABLE AS o NEW TABLE AS n
  FOR EACH STATEMENT EXECUTE FUNCTION app.notices_forget_pupils();
