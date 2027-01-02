-- En samtyckesfråga gäller inte en myndig elev (D8).
--
-- En myndig elev (app.pupil_has_come_of_age: 18 år enligt PupilAdultDates, i Europe/Stockholm; en elev utan dag är
-- inte myndig) svarar själv, och skolan skriver in det svaret på listan:
--   * en samtyckesfråga skrivs inte för en förfrågan med en kvittensrad om en myndig elev (consent_asks_of_age_guard);
--   * en vårdnadshavares ja eller nej skriver inte raden om en myndig elev, och gäller frågan bara sådana elever
--     svarar ack_confirm och ack_decline KV409 ACK_PUPIL_OF_AGE;
--   * inget svar skriver, återtar eller säger något om en myndig elev på listan (consent_from_kvittens);
--   * ingen påminns om hen (consent_question_ended), och hen räknas inte som väntande (ack_status_raw).
-- Det som redan står på listan står kvar. Vanlig kvittens läses och besvaras utan hänsyn till ålder.
--
-- Läsningar för personalen: vilka av listans elever en vårdnadshavare har ett stående nej om (consent_noes_standing),
-- om en förfrågans påminnelse väntar därför att ett nej står (ack_reminder_waits) och om någon finns kvar att påminna
-- (ack_reminder_due).
--
-- Allt är funktioner och en utlösare. Utlösaren tar ConsentAsks i SHARE ROW EXCLUSIVE; lock_timeout begränsar väntan,
-- och filen går som en transaktion (DO-blocket), så att en vägran lämnar allt som det var: kör då "prisma migrate
-- resolve --rolled-back 20270515090000_en_samtyckesfraga_gar_inte_till_en_myndig_elevs_vardnadshavare" och sedan
-- deploy igen. Migreringen går före API:et; däremellan säger databasen nej om en myndig elev.

DO $$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
END
$$;

-- Om den här förfrågan är en samtyckesfråga och eleven är myndig.
CREATE FUNCTION app.consent_ask_of_age(p_request uuid, p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT app.pupil_has_come_of_age(p_student, p_school)
     AND EXISTS (SELECT 1 FROM "ConsentAsks" a WHERE a."ackRequestId" = p_request AND a."schoolId" = p_school)
$$;

-- Listans myndiga elever, bland dem den inloggade får skriva in svar för: administratör med Drift alla, lärare sina
-- mentorselever. Listans elever är klassens, de med en rad på listan och de listan har frågat om. Den tar listans id
-- och ingen annan elev, och säger aldrig dagen.
CREATE FUNCTION app.consent_pupils_of_age(p_list uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH pupils AS (
    SELECT u."id"
      FROM "ConsentLists" c
      JOIN "Users" u ON u."schoolId" = c."schoolId" AND u."studentGroupId" = c."studentGroupId"
     WHERE c."id" = p_list AND c."schoolId" = app.current_school_id()
    UNION
    SELECT e."studentId" FROM "ConsentEntries" e
     WHERE e."listId" = p_list AND e."schoolId" = app.current_school_id()
    UNION
    SELECT r."studentId"
      FROM "ConsentAsks" a
      JOIN "AckReceipts" r ON r."requestId" = a."ackRequestId" AND r."schoolId" = a."schoolId"
     WHERE a."listId" = p_list AND a."schoolId" = app.current_school_id()
  )
  SELECT coalesce(array_agg(p."id"), '{}')
    FROM pupils p
    JOIN "Users" u ON u."id" = p."id" AND u."schoolId" = app.current_school_id() AND u."role" = 'STUDENT' AND u."isActive"
   WHERE ((app.current_user_role() = 'SCHOOL_ADMIN' AND app.current_user_may('DRIFT', true))
          OR (app.current_user_role() = 'TEACHER' AND p."id" = ANY ((SELECT app.ack_mentee_ids())::uuid[])))
     AND app.pupil_has_come_of_age(p."id", app.current_school_id())
$$;

-- Listans elever som en vårdnadshavare har ett stående nej om i Rastra, med dagen för det senaste: vad sidan säger
-- innan personalen skriver in ett samtycke, också när personalens eget nej är den senaste raden. Ett stående nej är att
-- det senaste en vårdnadshavare som kan svara har sagt, på någon av listans frågor om eleven, är ett nej. Samma läsare
-- som consent_pupils_of_age; en myndig elev står inte här.
CREATE FUNCTION app.consent_noes_standing(p_list uuid) RETURNS TABLE (student_id uuid, said_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT w."student", (max(w."no_at") AT TIME ZONE s."timezone")::date
    FROM (SELECT r."studentId" AS "student", r."guardianId" AS "guardian", max(r."ackedAt") AS "yes_at", max(r."declinedAt") AS "no_at"
            FROM "ConsentAsks" q
            JOIN "AckReceipts" r ON r."requestId" = q."ackRequestId" AND r."schoolId" = q."schoolId"
           WHERE q."listId" = p_list AND q."schoolId" = app.current_school_id()
           GROUP BY r."studentId", r."guardianId") w
    JOIN "Schools" s ON s."id" = app.current_school_id()
   WHERE w."no_at" IS NOT NULL AND (w."yes_at" IS NULL OR w."no_at" >= w."yes_at")
     AND ((app.current_user_role() = 'SCHOOL_ADMIN' AND app.current_user_may('DRIFT', true))
          OR (app.current_user_role() = 'TEACHER' AND w."student" = ANY ((SELECT app.ack_mentee_ids())::uuid[])))
     AND app.ack_receipt_open(w."guardian", w."student", app.current_school_id())
     AND NOT app.pupil_has_come_of_age(w."student", app.current_school_id())
   GROUP BY w."student", s."timezone"
$$;

-- Om förfrågans påminnelse väntar därför att ett nej står: det app.ack_remind_request finner när den inte skriver
-- något utfall (ingen att påminna nu, men någon vars fråga är avgjord av ett nej som kan ändras). Sagt till den som
-- läser förfrågan (administratör, den som skrev den, mentor till en elev i den), också en mentor som inte kan läsa
-- samtyckeslistan.
CREATE FUNCTION app.ack_reminder_waits(p_request uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM "AckRequests" q
     WHERE q."id" = p_request AND q."schoolId" = app.current_school_id()
       AND q."remindAt" IS NOT NULL AND q."reminderOutcome" IS NULL
       AND (app.current_user_role() = 'SCHOOL_ADMIN'
            OR (app.current_user_role() = 'TEACHER'
                AND (q."authorId" = app.current_user_id() OR q."id" = ANY ((SELECT app.ack_mentee_request_ids())::uuid[]))))
       AND EXISTS (
             SELECT 1 FROM "AckReceipts" r
              WHERE r."requestId" = q."id" AND r."schoolId" = q."schoolId" AND r."ackedAt" IS NULL AND r."declinedAt" IS NULL
                AND r."remindedAt" IS NULL AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
                AND app.consent_question_settled(r."requestId", r."studentId", r."schoolId")
                AND NOT app.consent_question_ended(r."requestId", r."studentId", r."schoolId"))
       AND NOT EXISTS (
             SELECT 1 FROM "AckReceipts" r
              WHERE r."requestId" = q."id" AND r."schoolId" = q."schoolId" AND r."ackedAt" IS NULL AND r."declinedAt" IS NULL
                AND r."remindedAt" IS NULL AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
                AND NOT app.consent_question_settled(r."requestId", r."studentId", r."schoolId")))
$$;

-- Om någon finns kvar att påminna: om det app.ack_remind_request nu skulle skriva till finns någon. Samma läsare som
-- app.ack_reminder_waits, och om hela förfrågan, också för en mentor som bara ser sina egna elever i den.
CREATE FUNCTION app.ack_reminder_due(p_request uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM "AckRequests" q
      JOIN "AckReceipts" r ON r."requestId" = q."id" AND r."schoolId" = q."schoolId"
     WHERE q."id" = p_request AND q."schoolId" = app.current_school_id()
       AND q."remindAt" IS NOT NULL AND q."reminderOutcome" IS NULL
       AND (app.current_user_role() = 'SCHOOL_ADMIN'
            OR (app.current_user_role() = 'TEACHER'
                AND (q."authorId" = app.current_user_id() OR q."id" = ANY ((SELECT app.ack_mentee_request_ids())::uuid[]))))
       AND r."ackedAt" IS NULL AND r."declinedAt" IS NULL AND r."remindedAt" IS NULL
       AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
       AND NOT app.consent_question_settled(r."requestId", r."studentId", r."schoolId"))
$$;

-- Efter raden, så att den bara svarar den som får skriva länken (radskyddet prövas först).
CREATE FUNCTION app.consent_asks_of_age_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "AckReceipts" r
              WHERE r."requestId" = NEW."ackRequestId" AND r."schoolId" = NEW."schoolId"
                AND app.pupil_has_come_of_age(r."studentId", r."schoolId")) THEN
    RAISE EXCEPTION 'CONSENT_PUPIL_OF_AGE' USING ERRCODE = 'CL422';
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "consent_asks_of_age_guard" AFTER INSERT ON "ConsentAsks"
    FOR EACH ROW EXECUTE FUNCTION app.consent_asks_of_age_guard();

-- En samtyckesfråga tar för eleven inte längre emot ett ja som räknas när listan är avslutad, när personalen skrivit
-- ett nej efter att frågan ställdes, eller när eleven är myndig.
CREATE OR REPLACE FUNCTION app.consent_question_ended(p_request uuid, p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM "ConsentAsks" a
      JOIN "ConsentLists" c ON c."id" = a."listId" AND c."schoolId" = a."schoolId"
     WHERE a."ackRequestId" = p_request AND a."schoolId" = p_school
       AND (c."closedAt" IS NOT NULL
            OR app.pupil_has_come_of_age(p_student, p_school)
            OR EXISTS (SELECT 1 FROM "ConsentEntries" e
                        WHERE e."listId" = a."listId" AND e."schoolId" = p_school AND e."studentId" = p_student
                          AND e."source" = 'REGISTERED' AND e."kind" IN ('WITHDRAWN', 'DECLINED')
                          AND e."recordedAt" >= a."createdAt")))
$$;

-- Den som svarat nej väntas inte in, och ingen väntar på svar om en myndig elev på en samtyckesfråga.
CREATE OR REPLACE FUNCTION app.ack_status_raw(p_requests uuid[])
RETURNS TABLE (request_id uuid, student_id uuid, asked integer, acked integer, waiting integer, met boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT r."requestId", r."studentId", count(*)::integer,
         (count(*) FILTER (WHERE r."ackedAt" IS NOT NULL))::integer,
         (count(*) FILTER (WHERE r."ackedAt" IS NULL AND r."declinedAt" IS NULL AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
                             AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId")))::integer,
         CASE q."rule"
           WHEN 'ANY' THEN bool_or(r."ackedAt" IS NOT NULL)
           ELSE bool_or(r."ackedAt" IS NOT NULL)
                AND NOT bool_or(r."ackedAt" IS NULL AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId"))
         END
    FROM "AckReceipts" r
    JOIN "AckRequests" q ON q."id" = r."requestId" AND q."schoolId" = r."schoolId"
   WHERE r."requestId" = ANY (p_requests)
   GROUP BY r."requestId", r."studentId", q."rule"
$$;

CREATE OR REPLACE FUNCTION app.ack_confirm(p_request uuid, p_change boolean DEFAULT false) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  me uuid := app.current_user_id();
  sch uuid := app.current_school_id();
  stamp timestamptz;
  linked integer;
  result timestamptz;
BEGIN
  IF me IS NULL OR app.current_user_role() IS DISTINCT FROM 'GUARDIAN' THEN
    RAISE EXCEPTION 'ACK_NOT_A_GUARDIAN' USING ERRCODE = 'KV403';
  END IF;
  -- Shared: answers do not wait for one another, and the reminder pass
  -- (FOR UPDATE SKIP LOCKED) neither waits for this nor asks someone who is
  -- answering.
  PERFORM 1 FROM "AckRequests" q WHERE q."id" = p_request AND q."schoolId" = sch FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (
       SELECT 1 FROM "AckReceipts" r WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch) THEN
    RAISE EXCEPTION 'ACK_NOT_FOUND' USING ERRCODE = 'KV404';
  END IF;
  -- The links, key-shared: a link that is being removed finishes first and this
  -- then refuses; a link this has locked is removed after this commits.
  SELECT count(*) INTO linked FROM (
    SELECT 1
      FROM "AckReceipts" r
      JOIN "GuardianStudents" gs ON gs."guardianId" = r."guardianId" AND gs."studentId" = r."studentId" AND gs."schoolId" = r."schoolId"
     WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch
       AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
       FOR KEY SHARE OF gs) x;
  IF linked = 0 THEN
    RAISE EXCEPTION 'ACK_CUSTODY_ENDED' USING ERRCODE = 'KV410';
  END IF;
  -- A consent question about pupils of age alone takes no answer from a guardian.
  IF NOT EXISTS (
       SELECT 1 FROM "AckReceipts" r
        WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch
          AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
          AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId")) THEN
    RAISE EXCEPTION 'ACK_PUPIL_OF_AGE' USING ERRCODE = 'KV409';
  END IF;
  stamp := clock_timestamp();
  UPDATE "AckReceipts" r SET "ackedAt" = stamp, "declinedAt" = NULL
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."ackedAt" IS NULL
     AND (p_change OR r."declinedAt" IS NULL)
     AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
     AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId");
  -- A no is made a yes only when the caller says it changes the answer. Read after the write, so a no that
  -- committed while this waited for the row is seen.
  IF NOT p_change AND EXISTS (
       SELECT 1 FROM "AckReceipts" r
        WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."declinedAt" IS NOT NULL
          AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
          AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId")) THEN
    -- An ended list takes no change, so it is not asked for one.
    IF EXISTS (SELECT 1 FROM "ConsentAsks" a JOIN "ConsentLists" c ON c."id" = a."listId" AND c."schoolId" = a."schoolId"
                WHERE a."ackRequestId" = p_request AND a."schoolId" = sch AND c."closedAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'ACK_CONSENT_LIST_CLOSED' USING ERRCODE = 'KV409';
    END IF;
    RAISE EXCEPTION 'ACK_ANSWER_CHANGE_NEEDED' USING ERRCODE = 'KV412';
  END IF;
  SELECT min(r."ackedAt") INTO result
    FROM "AckReceipts" r
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."ackedAt" IS NOT NULL
     AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId");
  UPDATE "Notifications" nt SET "readAt" = stamp
   WHERE nt."userId" = me AND nt."schoolId" = sch AND nt."readAt" IS NULL
     AND nt."type" IN ('ACK_REQUESTED', 'ACK_REMINDER')
     AND nt."meta" ->> 'requestId' = p_request::text;
  RETURN result;
END
$$;

CREATE OR REPLACE FUNCTION app.ack_decline(p_request uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  me uuid := app.current_user_id();
  sch uuid := app.current_school_id();
  stamp timestamptz;
  linked integer;
  result timestamptz;
BEGIN
  IF me IS NULL OR app.current_user_role() IS DISTINCT FROM 'GUARDIAN' THEN
    RAISE EXCEPTION 'ACK_NOT_A_GUARDIAN' USING ERRCODE = 'KV403';
  END IF;
  PERFORM 1 FROM "AckRequests" q WHERE q."id" = p_request AND q."schoolId" = sch FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (
       SELECT 1 FROM "AckReceipts" r WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch) THEN
    RAISE EXCEPTION 'ACK_NOT_FOUND' USING ERRCODE = 'KV404';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "ConsentAsks" a WHERE a."ackRequestId" = p_request AND a."schoolId" = sch) THEN
    RAISE EXCEPTION 'ACK_NOT_A_CONSENT_ASK' USING ERRCODE = 'KV422';
  END IF;
  SELECT count(*) INTO linked FROM (
    SELECT 1
      FROM "AckReceipts" r
      JOIN "GuardianStudents" gs ON gs."guardianId" = r."guardianId" AND gs."studentId" = r."studentId" AND gs."schoolId" = r."schoolId"
     WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch
       AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
       FOR KEY SHARE OF gs) x;
  IF linked = 0 THEN
    RAISE EXCEPTION 'ACK_CUSTODY_ENDED' USING ERRCODE = 'KV410';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM "AckReceipts" r
        WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch
          AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
          AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId")) THEN
    RAISE EXCEPTION 'ACK_PUPIL_OF_AGE' USING ERRCODE = 'KV409';
  END IF;
  stamp := clock_timestamp();
  UPDATE "AckReceipts" r SET "declinedAt" = stamp, "ackedAt" = NULL
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."declinedAt" IS NULL
     AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
     AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId");
  SELECT min(r."declinedAt") INTO result
    FROM "AckReceipts" r
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."declinedAt" IS NOT NULL
     AND NOT app.consent_ask_of_age(r."requestId", r."studentId", r."schoolId");
  UPDATE "Notifications" nt SET "readAt" = stamp
   WHERE nt."userId" = me AND nt."schoolId" = sch AND nt."readAt" IS NULL
     AND nt."type" IN ('ACK_REQUESTED', 'ACK_REMINDER')
     AND nt."meta" ->> 'requestId' = p_request::text;
  RETURN result;
END
$$;

-- app.consent_from_kvittens: en myndig elevs rad på listan rörs inte av någon vårdnadshavares svar. En rad läggs till
-- överst i slingan; resten står kvar som det var.
DO $$
DECLARE
  def text;
  old constant text := $o$  LOOP
    SELECT max(e."recordedAt") INTO staff_yes$o$;
  hits integer;
BEGIN
  def := pg_get_functiondef('app.consent_from_kvittens()'::regprocedure);
  hits := (length(def) - length(replace(def, old, ''))) / length(old);
  IF hits <> 1 THEN
    RAISE EXCEPTION 'app.consent_from_kvittens har ändrats sedan migreringen skrevs: den text som ska bytas står % gånger, inte en. Inget har ändrats. Läs funktionens nuvarande kropp (pg_get_functiondef) och anpassa migreringen; prisma migrate deploy svarar P3009 tills prisma migrate resolve --rolled-back 20270515090000_en_samtyckesfraga_gar_inte_till_en_myndig_elevs_vardnadshavare har körts', hits;
  END IF;
  EXECUTE replace(def, old, $n$  LOOP
    -- A pupil of age answers for themself: no guardian's word writes, takes back or tells anything.
    CONTINUE WHEN app.pupil_has_come_of_age(answered."studentId", answered."schoolId");

    SELECT max(e."recordedAt") INTO staff_yes$n$);
END
$$;

DO $$
DECLARE
  r text;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'app.consent_ask_of_age(uuid, uuid, uuid)',
    'app.consent_pupils_of_age(uuid)',
    'app.consent_asks_of_age_guard()',
    'app.consent_noes_standing(uuid)',
    'app.ack_reminder_waits(uuid)',
    'app.ack_reminder_due(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
  -- The gateway asks which pupils of a list are of age or have a no standing, and whether a reminder waits or has
  -- someone to go to; the other two are the owner's.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.consent_pupils_of_age(uuid) TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.consent_noes_standing(uuid) TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.ack_reminder_waits(uuid) TO "app_authenticated";
    GRANT EXECUTE ON FUNCTION app.ack_reminder_due(uuid) TO "app_authenticated";
  END IF;
END
$$;

COMMENT ON FUNCTION app.consent_pupils_of_age(uuid) IS
  'The list''s pupils who are of age, among those the signed-in staff may write answers for; yes or no, never the day (20270515090000).';
COMMENT ON FUNCTION app.consent_noes_standing(uuid) IS
  'The list''s pupils a guardian has a standing no about, with its day, among those the signed-in staff may write answers for (20270515090000).';
COMMENT ON FUNCTION app.ack_reminder_waits(uuid) IS
  'Kvittens: whether a request''s reminder waits only because a no stands, for the staff who read the request (20270515090000).';
COMMENT ON FUNCTION app.ack_reminder_due(uuid) IS
  'Kvittens: whether a request''s scheduled reminder has someone to go to, for the staff who read the request (20270515090000).';
