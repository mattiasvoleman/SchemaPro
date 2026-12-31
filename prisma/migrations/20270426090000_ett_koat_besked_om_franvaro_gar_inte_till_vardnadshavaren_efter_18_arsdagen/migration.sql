-- Ett köat besked om en elevs frånvaro går inte till vårdnadshavaren efter 18-årsdagen.
--
-- ## Regeln
--
-- Ett mejl eller en push om en elevs frånvaro går inte ut till en vårdnadshavare om eleven är myndig när det ska skickas, också
-- när beskedet skrevs dagen före. Det gäller ABSENCE_UNREPORTED och vårdnadshavarnas ABSENCE_WATCH_DIGEST. En vårdnadshavare vars
-- sammanställning också bygger på ett omyndigt barn får den.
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
-- ## Funktionen läses ur katalogen
--
-- app.absence_watch_digest ändras på två namngivna ställen i den text som står i databasen: saknas något av dem stannar filen utan
-- att ha ändrat något.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE att API:t mergas: det nya API:t frågar app.outbound_withheld_absence_notices. API:t som är ute märker
-- ingenting.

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
               CASE WHEN jsonb_typeof(n."meta" -> 'pupilIds') = 'array' THEN
                      -- Every pupil it rests on is of age now; one who is not keeps it.
                      (SELECT coalesce(bool_and(app.pupil_has_come_of_age(p.id::uuid, n."schoolId")), false)
                         FROM jsonb_array_elements_text(n."meta" -> 'pupilIds') AS p(id))
                    ELSE
                      EXISTS (SELECT 1 FROM "GuardianStudents" gs
                               WHERE gs."schoolId" = n."schoolId" AND gs."guardianId" = n."userId"
                                 AND app.pupil_has_come_of_age(gs."studentId", gs."schoolId"))
               END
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
