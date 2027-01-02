-- Ett samtycke går att återkalla så länge det gäller (D10).
--
--   * Personalen kan skriva in Återkallat när det senaste räknade svaret om eleven på listan är ett Samtycke, också på en
--     avslutad lista och för en elev som har slutat (consent_entries_stamp). Inget annat svar skrivs på en avslutad lista
--     eller för en elev som har slutat. Vem som får skriva säger radskyddet. Triggern svarar före radskyddet, så undantaget
--     gäller bara den som får skriva för eleven, med samma villkor som radskyddets insert-regler: alla andra får samma
--     svar vare sig ett samtycke står eller inte.
--   * Vårdnadshavarens kort får veta om vilka av barnen i en samtyckesfråga ett nej som personalen skrivit in efter frågan
--     gäller (ack_consent_staff_noes).
--
-- Bara funktioner: ingen tabell låses och inga rader ändras. Triggerns kropp byts på en punkt, och finns den text som ska
-- bytas inte exakt en gång ändras ingenting (ett DO-block i filen gör att hela filen går som en transaktion): kör då
-- "prisma migrate resolve --rolled-back 20270516090000_ett_samtycke_kan_aterkallas_efter_att_listan_avslutats" och sedan
-- deploy igen. Migreringen går före API:et, som läser den nya funktionen.

DO $$
DECLARE
  def text;
  old constant text := $o$  IF listed AND closed IS NOT NULL THEN
    RAISE EXCEPTION 'CONSENT_LIST_CLOSED' USING ERRCODE = 'CL409';
  END IF;
  IF NOT pupil THEN
    RAISE EXCEPTION 'CHECKLIST_NOT_A_PUPIL' USING ERRCODE = 'CL422';
  END IF;
$o$;
  new constant text := $n$  -- A consent that stands can be taken back whatever has become of the list and the pupil; every other answer needs an
  -- open list and an active pupil. The answer is read after the list's lock above, so of two withdrawals one is refused.
  -- Only for those who may write the pupil's answers (the insert policies' own condition): this runs as the owner and
  -- before row security, so to anyone else it answers the same whether or not a consent stands.
  IF NEW."kind" = 'WITHDRAWN'
     AND NEW."schoolId" = app.current_school_id()
     AND ((app.current_user_role() = 'SCHOOL_ADMIN' AND app.current_user_may('DRIFT', true))
          OR (app.current_user_role() = 'TEACHER' AND NEW."studentId" = ANY (app.ack_mentee_ids())))
     AND (
       SELECT e."kind" FROM "ConsentEntries" e
        WHERE e."listId" = NEW."listId" AND e."schoolId" = NEW."schoolId" AND e."studentId" = NEW."studentId" AND e."retractedAt" IS NULL
        ORDER BY e."recordedAt" DESC, e."id" DESC
        LIMIT 1) = 'GRANTED' THEN
    IF NOT EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = NEW."studentId" AND u."schoolId" = NEW."schoolId" AND u."role" = 'STUDENT') THEN
      RAISE EXCEPTION 'CHECKLIST_NOT_A_PUPIL' USING ERRCODE = 'CL422';
    END IF;
  ELSE
    IF listed AND closed IS NOT NULL THEN
      RAISE EXCEPTION 'CONSENT_LIST_CLOSED' USING ERRCODE = 'CL409';
    END IF;
    IF NOT pupil THEN
      RAISE EXCEPTION 'CHECKLIST_NOT_A_PUPIL' USING ERRCODE = 'CL422';
    END IF;
  END IF;
$n$;
  hits integer;
BEGIN
  def := pg_get_functiondef('app.consent_entries_stamp()'::regprocedure);
  hits := (length(def) - length(replace(def, old, ''))) / length(old);
  IF hits <> 1 THEN
    RAISE EXCEPTION 'app.consent_entries_stamp har ändrats sedan migreringen skrevs: den text som ska bytas står % gånger, inte en. Inget har ändrats. Läs funktionens nuvarande kropp (pg_get_functiondef) och anpassa migreringen; prisma migrate deploy svarar P3009 tills prisma migrate resolve --rolled-back 20270516090000_ett_samtycke_kan_aterkallas_efter_att_listan_avslutats har körts', hits;
  END IF;
  EXECUTE replace(def, old, new);
END
$$;

-- Barnen, per samtyckesfråga till den inloggade vårdnadshavaren, om vilka ett nej som personalen skrivit in efter frågan
-- gäller: det senaste av personalens svar och de samtycken som skrivits är personalens nej. En vårdnadshavares nej räknas
-- inte i det, så att kortet inte säger något om vad den andra vårdnadshavaren svarat. Bara barn vars länk är öppen och som
-- inte är myndiga; en myndig elev svarar själv. Vem som skrev in nejet sägs inte.
CREATE FUNCTION app.ack_consent_staff_noes() RETURNS TABLE (request_id uuid, student_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT a."ackRequestId", r."studentId"
    FROM "ConsentAsks" a
    JOIN "AckReceipts" r ON r."requestId" = a."ackRequestId" AND r."schoolId" = a."schoolId" AND r."guardianId" = app.current_user_id()
   CROSS JOIN LATERAL (
           SELECT e."source", e."kind", e."recordedAt"
             FROM "ConsentEntries" e
            WHERE e."listId" = a."listId" AND e."schoolId" = a."schoolId" AND e."studentId" = r."studentId" AND e."retractedAt" IS NULL
              AND (e."source" = 'REGISTERED' OR e."kind" = 'GRANTED')
            ORDER BY e."recordedAt" DESC, e."id" DESC
            LIMIT 1) latest
   WHERE a."schoolId" = app.current_school_id()
     AND app.current_user_role() = 'GUARDIAN'
     AND a."ackRequestId" = ANY ((SELECT app.ack_my_request_ids())::uuid[])
     AND latest."source" = 'REGISTERED' AND latest."kind" <> 'GRANTED' AND latest."recordedAt" >= a."createdAt"
     AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
     AND NOT app.pupil_has_come_of_age(r."studentId", r."schoolId")
$$;

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.ack_consent_staff_noes() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.ack_consent_staff_noes() FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.ack_consent_staff_noes() TO "app_authenticated";
  END IF;
END
$$;

COMMENT ON FUNCTION app.ack_consent_staff_noes() IS
  'Kvittens: the calling guardian''s children, per consent question, about whom a no that staff wrote after the question stands; another guardian''s no is not counted (20270516090000).';
