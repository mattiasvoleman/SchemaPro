-- En vårdnadshavare svarar nej på en samtyckesfråga och kan ändra svaret tills listan avslutas (D8).
--
-- En samtyckesfråga är en kvittensförfrågan som hör till en samtyckeslista (ConsentAsks). På den svarar
-- vårdnadshavaren ja (AckReceipts."ackedAt", app.ack_confirm) eller nej (AckReceipts."declinedAt",
-- app.ack_decline), aldrig båda, och kan byta tills listan avslutas. Listan får, under samma två lås som
-- förut (frågan, sedan listan), läget för eleven räknat ur vad alla säger nu, efter varje svar:
--   * en vårdnadshavares ord är det senaste ja eller nej hen gett på någon av listans frågor om eleven, och
--     räknas så länge hen får svara (app.ack_receipt_open);
--   * säger någon nej, senare än personalens senaste Samtycke, är läget nej: DECLINED, eller WITHDRAWN om det
--     senaste som gällde var ett ja. Ett samtycke som tas tillbaka så ger en notis i Rastra till den som gjorde
--     listan om hen är administratör med Drift eller ser eleven, annars elevens mentorer i dag om listans klass är
--     elevens klass i dag, annars skolans administratörer med Drift;
--   * annars ja, GRANTED, om alla som får svara i dag och har frågats på någon av listans frågor om eleven svarade
--     ja sist, vart och ett av de jagen på en fråga som ställdes efter personalens senaste nej. En fråga räknas
--     alltså aldrig för sig: den som får svara nu kan ha frågats bara på en annan. En listas text ändras aldrig, så
--     ett ja på en fråga är ett ja till samma sak som på en annan;
--   * annars oavgjort: ett nej ur appen som ingen längre säger märks återtaget (ConsentEntries."retractedAt")
--     och räknas inte, och den senaste rad som gäller står.
-- En rad skrivs när läget ändras. Dessutom: ett nej när den senaste rad som gäller inte är ett Samtycke och är äldre
-- än listans nyaste fråga om eleven skrivs som en ny DECLINED, med den besvarade frågan och utan notis. Sidan visar en
-- nyare fråga före en äldre rad (consent-state.ts), och utan raden stod eleven som frågad när ett nej räcker. Ingen
-- fler rad skrivs förrän skolan frågar igen.
-- En avslutad lista tar inget svar och ingen ändring. Den som svarat nej påminns inte, och inte heller den
-- andra vårdnadshavaren så länge ett nej gäller för eleven.
--
-- Allt är tillägg: ett API från före migreringen läser och bekräftar som förut (ack_confirm utan p_change).
--
-- Produktionen kör migreringen medan API:et före den betjänar förfrågningar. AckReceipts och ConsentEntries
-- får en kolumn, villkor och policyer, ConsentEntries förlorar ett index, och båda tas i ACCESS EXCLUSIVE, tillsammans och NOWAIT i en loop:
-- en vägran rullar tillbaka delbehandlingen med vad den fått och försöker igen 50 ms senare, och den väntar
-- aldrig med ett lås i handen. Efter 30 s stannar den med ingenting gjort och kan köras om (prisma migrate
-- resolve --rolled-back, sedan deploy). lock_timeout begränsar varje väntan ingen räknat med.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "AckReceipts" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE "ConsentEntries" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'AckReceipts and ConsentEntries were not free at once in 30 s: nothing is changed. Prisma now holds this migration as failed, so run "prisma migrate resolve --rolled-back 20270514091000_en_vardnadshavare_svarar_nej_pa_en_samtyckesfraga" and then "prisma migrate deploy" again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Kolumnerna och villkoren
-- ---------------------------------------------------------------------------

ALTER TABLE "AckReceipts" ADD COLUMN "declinedAt" TIMESTAMPTZ(6);
ALTER TABLE "AckReceipts" ADD CONSTRAINT "AckReceipts_an_answer_is_yes_or_no" CHECK ("ackedAt" IS NULL OR "declinedAt" IS NULL);

ALTER TABLE "ConsentEntries" ADD COLUMN "retractedAt" TIMESTAMPTZ(6);
ALTER TABLE "ConsentEntries" DROP CONSTRAINT "ConsentEntries_a_kvittens_entry_names_its_request";
ALTER TABLE "ConsentEntries" ADD CONSTRAINT "ConsentEntries_a_kvittens_entry_names_its_request"
    CHECK ("source" <> 'KVITTENS' OR "ackRequestId" IS NOT NULL);
-- Bara ett nej ur appen kan vara återtaget.
ALTER TABLE "ConsentEntries" ADD CONSTRAINT "ConsentEntries_only_a_no_from_the_app_is_retracted"
    CHECK ("retractedAt" IS NULL OR ("source" = 'KVITTENS' AND "kind" <> 'GRANTED'));

-- Samma fråga kan ge eleven ett ja, ett återkallande och ett ja igen. En rad skrivs bara när läget ändras, under
-- listans lås, så inget index håller reda på det.
DROP INDEX "ConsentEntries_one_per_request";

-- ---------------------------------------------------------------------------
-- Vem som får veta att ett samtycke tagits tillbaka, och när en fråga är avgjord
-- ---------------------------------------------------------------------------

-- Den som gjorde listan om hen är administratör med Drift eller ser eleven i dag (som mentor, eller som lärare på
-- det app.checklist_taught_ids räknar, frågat om en annan än den inloggade), annars elevens mentorer i dag om listans
-- klass är elevens klass i dag (då kan de läsa listan, consent_lists_teacher_select), annars skolans administratörer
-- med Drift. En lista utan klass (klassen borttagen) har därmed ingen mentor att säga det till.
CREATE FUNCTION app.consent_list_watchers(p_list uuid, p_school uuid, p_pupil uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  WITH mentors AS (
    SELECT m.mentor_id AS "id"
      FROM "Schools" s
     CROSS JOIN LATERAL app.absence_watch_mentees(s."id", (clock_timestamp() AT TIME ZONE s."timezone")::date) m
     WHERE s."id" = p_school AND m.student_id = p_pupil
  ), maker AS (
    SELECT u."id"
      FROM "ConsentLists" c
      JOIN "Users" u ON u."id" = c."createdById" AND u."schoolId" = p_school AND u."isActive"
     WHERE c."id" = p_list AND c."schoolId" = p_school
       AND ((u."role" = 'SCHOOL_ADMIN' AND 'DRIFT' = ANY (app.admin_profile_writes(u."adminProfile")))
            OR (app.teaches_like(u."role", u."teaches")
                AND (u."id" IN (SELECT "id" FROM mentors)
                     OR EXISTS (
                       SELECT 1
                         FROM "MasterLessons" l
                         JOIN "AcademicYears" y ON y."id" = l."academicYearId" AND y."schoolId" = l."schoolId" AND y."isActive"
                        CROSS JOIN LATERAL (
                          SELECT l."studentGroupId" AS "groupId"
                          UNION
                          SELECT g."studentGroupId" FROM "MasterLessonGroups" g WHERE g."masterLessonId" = l."id" AND g."schoolId" = p_school
                        ) taught
                        WHERE l."schoolId" = p_school AND NOT l."isParked" AND (l."teacherId" = u."id" OR l."coTeacherId" = u."id")
                          AND (EXISTS (SELECT 1 FROM "Users" p WHERE p."id" = p_pupil AND p."schoolId" = p_school AND p."studentGroupId" = taught."groupId")
                               OR EXISTS (SELECT 1 FROM "StudentGroupMembers" gm WHERE gm."schoolId" = p_school AND gm."studentId" = p_pupil AND gm."studentGroupId" = taught."groupId")
                               OR EXISTS (SELECT 1 FROM "MasterLessonStudents" ls WHERE ls."schoolId" = p_school AND ls."masterLessonId" = l."id" AND ls."studentId" = p_pupil))))))
  ), readers AS (
    SELECT "id" FROM mentors
     WHERE EXISTS (SELECT 1
                     FROM "ConsentLists" c
                     JOIN "Users" p ON p."id" = p_pupil AND p."schoolId" = p_school AND p."studentGroupId" = c."studentGroupId"
                    WHERE c."id" = p_list AND c."schoolId" = p_school)
  ), administrators AS (
    SELECT u."id" FROM "Users" u
     WHERE u."schoolId" = p_school AND u."isActive" AND u."role" = 'SCHOOL_ADMIN'
       AND 'DRIFT' = ANY (app.admin_profile_writes(u."adminProfile"))
  )
  SELECT "id" FROM maker
  UNION ALL
  SELECT "id" FROM readers WHERE NOT EXISTS (SELECT 1 FROM maker)
  UNION ALL
  SELECT "id" FROM administrators WHERE NOT EXISTS (SELECT 1 FROM maker) AND NOT EXISTS (SELECT 1 FROM readers)
$$;

-- En samtyckesfråga tar för eleven inte längre emot ett ja som räknas när listan är avslutad eller när personalen
-- skrivit ett nej efter att frågan ställdes. Det går inte tillbaka.
CREATE FUNCTION app.consent_question_ended(p_request uuid, p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT EXISTS (
    SELECT 1
      FROM "ConsentAsks" a
      JOIN "ConsentLists" c ON c."id" = a."listId" AND c."schoolId" = a."schoolId"
     WHERE a."ackRequestId" = p_request AND a."schoolId" = p_school
       AND (c."closedAt" IS NOT NULL
            OR EXISTS (SELECT 1 FROM "ConsentEntries" e
                        WHERE e."listId" = a."listId" AND e."schoolId" = p_school AND e."studentId" = p_student
                          AND e."source" = 'REGISTERED' AND e."kind" IN ('WITHDRAWN', 'DECLINED')
                          AND e."recordedAt" >= a."createdAt")))
$$;

-- Avgjord för eleven, och ingen påminns om hen: som ovan, eller så är det senaste en vårdnadshavare som kan svara har
-- sagt, på någon av listans frågor om eleven, ett nej. Ett nej går att ändra.
CREATE FUNCTION app.consent_question_settled(p_request uuid, p_student uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT app.consent_question_ended(p_request, p_student, p_school)
      OR EXISTS (SELECT 1
                   FROM "ConsentAsks" here
                   JOIN "ConsentAsks" q ON q."listId" = here."listId" AND q."schoolId" = here."schoolId"
                   JOIN "AckReceipts" r ON r."requestId" = q."ackRequestId" AND r."schoolId" = q."schoolId" AND r."studentId" = p_student
                  WHERE here."ackRequestId" = p_request AND here."schoolId" = p_school
                    AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
                  GROUP BY r."guardianId"
                 HAVING max(r."declinedAt") >= coalesce(max(r."ackedAt"), '-infinity'))
$$;

-- ---------------------------------------------------------------------------
-- Vårdnadshavarens svar
-- ---------------------------------------------------------------------------

-- Bara en signatur: den gamla tas bort, och ett anrop utan p_change får förvalet.
DROP FUNCTION app.ack_confirm(uuid);
CREATE FUNCTION app.ack_confirm(p_request uuid, p_change boolean DEFAULT false) RETURNS timestamptz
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
  stamp := clock_timestamp();
  UPDATE "AckReceipts" r SET "ackedAt" = stamp, "declinedAt" = NULL
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."ackedAt" IS NULL
     AND (p_change OR r."declinedAt" IS NULL)
     AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId");
  -- A no is made a yes only when the caller says it changes the answer. Read after the write, so a no that
  -- committed while this waited for the row is seen.
  IF NOT p_change AND EXISTS (
       SELECT 1 FROM "AckReceipts" r
        WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."declinedAt" IS NOT NULL
          AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")) THEN
    -- An ended list takes no change, so it is not asked for one.
    IF EXISTS (SELECT 1 FROM "ConsentAsks" a JOIN "ConsentLists" c ON c."id" = a."listId" AND c."schoolId" = a."schoolId"
                WHERE a."ackRequestId" = p_request AND a."schoolId" = sch AND c."closedAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'ACK_CONSENT_LIST_CLOSED' USING ERRCODE = 'KV409';
    END IF;
    RAISE EXCEPTION 'ACK_ANSWER_CHANGE_NEEDED' USING ERRCODE = 'KV412';
  END IF;
  SELECT min(r."ackedAt") INTO result
    FROM "AckReceipts" r
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."ackedAt" IS NOT NULL;
  UPDATE "Notifications" nt SET "readAt" = stamp
   WHERE nt."userId" = me AND nt."schoolId" = sch AND nt."readAt" IS NULL
     AND nt."type" IN ('ACK_REQUESTED', 'ACK_REMINDER')
     AND nt."meta" ->> 'requestId' = p_request::text;
  RETURN result;
END
$$;

-- Nej, och bara på en samtyckesfråga.
CREATE FUNCTION app.ack_decline(p_request uuid) RETURNS timestamptz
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
  stamp := clock_timestamp();
  UPDATE "AckReceipts" r SET "declinedAt" = stamp, "ackedAt" = NULL
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."declinedAt" IS NULL
     AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId");
  SELECT min(r."declinedAt") INTO result
    FROM "AckReceipts" r
   WHERE r."requestId" = p_request AND r."guardianId" = me AND r."schoolId" = sch AND r."declinedAt" IS NOT NULL;
  UPDATE "Notifications" nt SET "readAt" = stamp
   WHERE nt."userId" = me AND nt."schoolId" = sch AND nt."readAt" IS NULL
     AND nt."type" IN ('ACK_REQUESTED', 'ACK_REMINDER')
     AND nt."meta" ->> 'requestId' = p_request::text;
  RETURN result;
END
$$;

-- Vilka av den inloggade vårdnadshavarens förfrågningar som är samtyckesfrågor, och om listan tar svar än.
-- Ingen annan läsrätt ges: vårdnadshavaren läser varken ConsentAsks eller ConsentLists.
CREATE FUNCTION app.ack_consent_asks() RETURNS TABLE (request_id uuid, open boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT a."ackRequestId", c."closedAt" IS NULL
    FROM "ConsentAsks" a
    JOIN "ConsentLists" c ON c."id" = a."listId" AND c."schoolId" = a."schoolId"
   WHERE a."schoolId" = app.current_school_id()
     AND app.current_user_role() = 'GUARDIAN'
     AND a."ackRequestId" = ANY ((SELECT app.ack_my_request_ids())::uuid[])
$$;

-- ---------------------------------------------------------------------------
-- Listan skrivs av svaren
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.consent_from_kvittens() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  answered record;
  staff_yes timestamptz;
  staff_no timestamptz;
  stands_no boolean;
  anyone_no boolean;
  stands_yes boolean;
  latest "ConsentEntryKind";
  latest_at timestamptz;
  newest_ask timestamptz;
  written uuid;
BEGIN
  -- Two guardians who answer at the same moment each see the other's receipt as unanswered (their
  -- transactions have not committed), and neither would find the pupil met, or a no standing. The answers of one
  -- request that belongs to a list therefore take a lock of their own, per request, in the id's order, to the
  -- commit: the second waits for the first, and its statements below, which take their snapshots after the wait,
  -- see the first's answer. The lock is on a key of this trigger's own, which no other statement
  -- takes; the answer holds the request FOR SHARE and the links FOR KEY SHARE, which the writer of the
  -- answers (FOR SHARE on the list, KEY SHARE on the pupil) does not conflict with. A request that belongs to no
  -- list takes no lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('consent-ask:' || x."requestId"::text, 0))
    FROM (SELECT DISTINCT n."requestId"
            FROM nw n
            JOIN od o ON o."requestId" = n."requestId" AND o."schoolId" = n."schoolId" AND o."studentId" = n."studentId" AND o."guardianId" = n."guardianId"
            JOIN "ConsentAsks" a ON a."ackRequestId" = n."requestId" AND a."schoolId" = n."schoolId"
           WHERE n."ackedAt" IS DISTINCT FROM o."ackedAt" OR n."declinedAt" IS DISTINCT FROM o."declinedAt"
           ORDER BY n."requestId") x;
  -- Then the list's, which an answer from staff takes before it is stamped (app.consent_entries_stamp) and keeps to the
  -- commit: whichever comes second reads what the first wrote. Without it an answer that runs while the withdrawal's
  -- transaction is open sees no withdrawal, and writes an answer stamped later than it. Always after the request's lock, in the list's id order.
  PERFORM pg_advisory_xact_lock(hashtextextended('consent-list:' || y."listId"::text, 0))
    FROM (SELECT DISTINCT a."listId"
            FROM nw n
            JOIN od o ON o."requestId" = n."requestId" AND o."schoolId" = n."schoolId" AND o."studentId" = n."studentId" AND o."guardianId" = n."guardianId"
            JOIN "ConsentAsks" a ON a."ackRequestId" = n."requestId" AND a."schoolId" = n."schoolId"
           WHERE n."ackedAt" IS DISTINCT FROM o."ackedAt" OR n."declinedAt" IS DISTINCT FROM o."declinedAt"
           ORDER BY a."listId") y;

  -- A closed list takes no answer and no change. The lists are locked first and read in a statement of their own, so a
  -- closing that committed while this waited is seen, and none commits before this does.
  PERFORM 1 FROM "ConsentLists" c
    WHERE (c."id", c."schoolId") IN (
            SELECT a."listId", a."schoolId"
              FROM nw n
              JOIN od o ON o."requestId" = n."requestId" AND o."schoolId" = n."schoolId" AND o."studentId" = n."studentId" AND o."guardianId" = n."guardianId"
              JOIN "ConsentAsks" a ON a."ackRequestId" = n."requestId" AND a."schoolId" = n."schoolId"
             WHERE n."ackedAt" IS DISTINCT FROM o."ackedAt" OR n."declinedAt" IS DISTINCT FROM o."declinedAt")
    FOR SHARE;
  IF EXISTS (
       SELECT 1
         FROM nw n
         JOIN od o ON o."requestId" = n."requestId" AND o."schoolId" = n."schoolId" AND o."studentId" = n."studentId" AND o."guardianId" = n."guardianId"
         JOIN "ConsentAsks" a ON a."ackRequestId" = n."requestId" AND a."schoolId" = n."schoolId"
         JOIN "ConsentLists" c ON c."id" = a."listId" AND c."schoolId" = a."schoolId"
        WHERE (n."ackedAt" IS DISTINCT FROM o."ackedAt" OR n."declinedAt" IS DISTINCT FROM o."declinedAt")
          AND c."closedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'ACK_CONSENT_LIST_CLOSED' USING ERRCODE = 'KV409';
  END IF;

  -- The state of each pupil an answer here is about, worked out from what everyone says now. A row is written only
  -- when the state is not what the latest row that counts says. Read after the locks above, each in a statement of its
  -- own, so what committed while this waited is seen.
  FOR answered IN
    SELECT k."listId", k."schoolId", n."studentId", n."requestId",
           bool_or(o."declinedAt" IS NULL AND n."declinedAt" IS NOT NULL) AS said_no
      FROM nw n
      JOIN od o ON o."requestId" = n."requestId" AND o."schoolId" = n."schoolId" AND o."studentId" = n."studentId" AND o."guardianId" = n."guardianId"
      JOIN "ConsentAsks" k ON k."ackRequestId" = n."requestId" AND k."schoolId" = n."schoolId"
     WHERE n."ackedAt" IS DISTINCT FROM o."ackedAt" OR n."declinedAt" IS DISTINCT FROM o."declinedAt"
     GROUP BY k."listId", k."schoolId", n."studentId", n."requestId"
     ORDER BY k."listId", n."studentId", n."requestId"
  LOOP
    SELECT max(e."recordedAt") INTO staff_yes
      FROM "ConsentEntries" e
     WHERE e."listId" = answered."listId" AND e."schoolId" = answered."schoolId" AND e."studentId" = answered."studentId"
       AND e."source" = 'REGISTERED' AND e."kind" = 'GRANTED';

    -- A guardian's word is the later of their last yes and their last no over the list's questions about the pupil;
    -- the rows here are those whose word is no. It stands against staff's yes only while they may answer.
    SELECT coalesce(bool_or(w.no_at > coalesce(staff_yes, '-infinity') AND app.ack_receipt_open(w.guardian, answered."studentId", answered."schoolId")), false),
           count(*) > 0
      INTO stands_no, anyone_no
      FROM (SELECT r."guardianId" AS guardian, max(r."ackedAt") AS yes_at, max(r."declinedAt") AS no_at
              FROM "ConsentAsks" q
              JOIN "AckReceipts" r ON r."requestId" = q."ackRequestId" AND r."schoolId" = q."schoolId" AND r."studentId" = answered."studentId"
             WHERE q."listId" = answered."listId" AND q."schoolId" = answered."schoolId"
             GROUP BY r."guardianId") w
     WHERE w.no_at IS NOT NULL AND (w.yes_at IS NULL OR w.no_at >= w.yes_at);
    -- A no of this answer is later than any yes staff wrote, also one stamped while the answer waited for the lock.
    stands_no := answered.said_no OR stands_no;

    SELECT max(e."recordedAt") INTO staff_no
      FROM "ConsentEntries" e
     WHERE e."listId" = answered."listId" AND e."schoolId" = answered."schoolId" AND e."studentId" = answered."studentId"
       AND e."source" = 'REGISTERED' AND e."kind" IN ('WITHDRAWN', 'DECLINED');

    -- Everyone who may answer today, and has been asked about the pupil on any of the list's questions, said yes last,
    -- each of them to a question made after staff's last no. A question's time is the link's (ConsentAsks), which this
    -- database stamps as it stamps the answers; AckRequests."createdAt" is the API's clock. A no written at the very
    -- instant of a link stands (the link must be later), as consent-state.ts reads it. One rule for every question: no
    -- question is met by itself, since somebody who may answer now may have been asked only on another.
    stands_yes := NOT stands_no AND coalesce((
      SELECT bool_and(w.yes_at IS NOT NULL AND (staff_no IS NULL OR w.asked_at > staff_no))
        FROM (SELECT DISTINCT ON (r."guardianId") r."guardianId" AS guardian, r."ackedAt" AS yes_at, q."createdAt" AS asked_at
                FROM "ConsentAsks" q
                JOIN "AckReceipts" r ON r."requestId" = q."ackRequestId" AND r."schoolId" = q."schoolId" AND r."studentId" = answered."studentId"
               WHERE q."listId" = answered."listId" AND q."schoolId" = answered."schoolId"
               ORDER BY r."guardianId", coalesce(r."ackedAt", r."declinedAt") DESC NULLS LAST, q."createdAt" DESC) w
       WHERE app.ack_receipt_open(w.guardian, answered."studentId", answered."schoolId")), false);

    SELECT e."kind", e."recordedAt" INTO latest, latest_at
      FROM "ConsentEntries" e
     WHERE e."listId" = answered."listId" AND e."schoolId" = answered."schoolId" AND e."studentId" = answered."studentId" AND e."retractedAt" IS NULL
     ORDER BY e."recordedAt" DESC, e."id" DESC
     LIMIT 1;

    -- The newest of the list's questions about the pupil, whichever was answered: the page compares the same time.
    SELECT max(q."createdAt") INTO newest_ask
      FROM "ConsentAsks" q
      JOIN "AckReceipts" r ON r."requestId" = q."ackRequestId" AND r."schoolId" = q."schoolId" AND r."studentId" = answered."studentId"
     WHERE q."listId" = answered."listId" AND q."schoolId" = answered."schoolId";

    IF stands_no THEN
      -- Already a no: written again only for a no of this answer when the row that says it is older than that question,
      -- which the page would otherwise show as waiting.
      CONTINUE WHEN latest IS NOT NULL AND latest <> 'GRANTED' AND NOT (answered.said_no AND latest_at < newest_ask);
    ELSIF stands_yes THEN
      CONTINUE WHEN latest IS NOT DISTINCT FROM 'GRANTED';
    ELSE
      -- Undecided. A no of the app that no guardian says any more is taken back; a guardian who may no longer answer
      -- still says theirs, so a withdrawal is not undone by a custody that ends.
      IF NOT anyone_no THEN
        UPDATE "ConsentEntries" e SET "retractedAt" = clock_timestamp()
         WHERE e."listId" = answered."listId" AND e."schoolId" = answered."schoolId" AND e."studentId" = answered."studentId"
           AND e."source" = 'KVITTENS' AND e."kind" <> 'GRANTED' AND e."retractedAt" IS NULL;
      END IF;
      CONTINUE;
    END IF;

    INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", "kind", "source", "givenOn", "ackRequestId")
    SELECT answered."schoolId", answered."listId", answered."studentId",
           CASE WHEN NOT stands_no THEN 'GRANTED' WHEN latest = 'GRANTED' THEN 'WITHDRAWN' ELSE 'DECLINED' END::"ConsentEntryKind",
           'KVITTENS'::"ConsentEntrySource", (clock_timestamp() AT TIME ZONE sc."timezone")::date, answered."requestId"
      FROM "Schools" sc
     WHERE sc."id" = answered."schoolId"
    RETURNING "id" INTO written;

    -- A consent taken back tells the list's watchers, in the inbox and nowhere else. No row was written (the entry's
    -- own trigger drops one for an ended list or a pupil who has left), nothing is told.
    IF written IS NOT NULL AND stands_no AND latest = 'GRANTED' THEN
      INSERT INTO "Notifications" ("schoolId", "userId", "type", "meta")
      SELECT c."schoolId", watcher.id, 'CONSENT_WITHDRAWN',
             jsonb_build_object('listId', c."id", 'listTitle', c."title",
               'children', jsonb_build_array(jsonb_build_object('id', u."id", 'name', u."firstName" || ' ' || u."lastName")))
        FROM "ConsentLists" c
        JOIN "Users" u ON u."id" = answered."studentId" AND u."schoolId" = c."schoolId"
       CROSS JOIN LATERAL app.consent_list_watchers(c."id", c."schoolId", answered."studentId") AS watcher(id)
       WHERE c."id" = answered."listId" AND c."schoolId" = answered."schoolId";
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------
-- Räkningen och påminnelsen
-- ---------------------------------------------------------------------------

-- Den som svarat nej väntas inte in. met är oförändrad: ett nej är inget ja.
CREATE OR REPLACE FUNCTION app.ack_status_raw(p_requests uuid[])
RETURNS TABLE (request_id uuid, student_id uuid, asked integer, acked integer, waiting integer, met boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
  SELECT r."requestId", r."studentId", count(*)::integer,
         (count(*) FILTER (WHERE r."ackedAt" IS NOT NULL))::integer,
         (count(*) FILTER (WHERE r."ackedAt" IS NULL AND r."declinedAt" IS NULL AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")))::integer,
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

-- app.consent_entries_stamp: personalens alla svar tar listans lås, också Samtycke, som triggern ovan nu läser.
DO $$
DECLARE
  def text;
  old constant text := $o$  IF NEW."source" = 'REGISTERED' AND NEW."kind" IN ('WITHDRAWN', 'DECLINED') THEN$o$;
  hits integer;
BEGIN
  def := pg_get_functiondef('app.consent_entries_stamp()'::regprocedure);
  hits := (length(def) - length(replace(def, old, ''))) / length(old);
  IF hits <> 1 THEN
    RAISE EXCEPTION 'app.consent_entries_stamp har ändrats sedan migreringen skrevs: den text som ska bytas står % gånger, inte en. Inget har ändrats. Läs funktionens nuvarande kropp (pg_get_functiondef) och anpassa migreringen; prisma migrate deploy svarar P3009 tills prisma migrate resolve --rolled-back 20270514091000_en_vardnadshavare_svarar_nej_pa_en_samtyckesfraga har körts', hits;
  END IF;
  EXECUTE replace(def, old, $n$  IF NEW."source" = 'REGISTERED' THEN$n$);
END
$$;

-- app.ack_remind_request: ingen påminnelse till den som svarat nej, och ingen om en elev vars samtyckesfråga
-- är avgjord. Påminnelsens notis säger att den gäller ett samtycke, så att klockan och telefonen ber om ett
-- svar och inte om en bekräftelse. Ett pass medan ett nej står skriver inget utfall, så att förfrågan ses på
-- nytt om nejet ändras. Kroppen byts på tre punkter; resten står kvar som det var.
DO $$
DECLARE
  def text;
  pairs text[][];
  i integer;
  hits integer;
BEGIN
  def := pg_get_functiondef('app.ack_remind_request(uuid)'::regprocedure);
  pairs := ARRAY[
    ARRAY[
      $o$       WHERE r."requestId" = q."id" AND r."schoolId" = q."schoolId" AND r."ackedAt" IS NULL AND r."remindedAt" IS NULL$o$,
      $n$       WHERE r."requestId" = q."id" AND r."schoolId" = q."schoolId" AND r."ackedAt" IS NULL AND r."remindedAt" IS NULL
         AND r."declinedAt" IS NULL AND NOT app.consent_question_settled(r."requestId", r."studentId", r."schoolId")$n$
    ],
    ARRAY[
      $o$             jsonb_build_object('requestId', q."id", 'title', q."title")$o$,
      $n$             jsonb_build_object('requestId', q."id", 'title', q."title")
             || CASE WHEN EXISTS (SELECT 1 FROM "ConsentAsks" ca WHERE ca."ackRequestId" = q."id" AND ca."schoolId" = q."schoolId")
                     THEN '{"consent": true}'::jsonb ELSE '{}'::jsonb END$n$
    ],
    ARRAY[
      $o$    how := CASE WHEN cardinality(ids) > 0 THEN 'SENT'::"AckReminderOutcome" ELSE 'NOT_NEEDED'::"AckReminderOutcome" END;$o$,
      $n$    how := CASE WHEN cardinality(ids) > 0 THEN 'SENT'::"AckReminderOutcome" ELSE 'NOT_NEEDED'::"AckReminderOutcome" END;
    -- Nobody to remind only because a no stands, which may be changed: no outcome is written, and the request is
    -- looked at again at the next pass (LAPSED ends it after thirty days).
    IF cardinality(ids) = 0 AND EXISTS (
         SELECT 1 FROM "AckReceipts" r
          WHERE r."requestId" = q."id" AND r."schoolId" = q."schoolId" AND r."ackedAt" IS NULL AND r."declinedAt" IS NULL
            AND r."remindedAt" IS NULL AND app.ack_receipt_open(r."guardianId", r."studentId", r."schoolId")
            AND app.consent_question_settled(r."requestId", r."studentId", r."schoolId")
            AND NOT app.consent_question_ended(r."requestId", r."studentId", r."schoolId")) THEN
      RETURN;
    END IF;$n$
    ]
  ];
  FOR i IN 1 .. array_length(pairs, 1) LOOP
    hits := (length(def) - length(replace(def, pairs[i][1], ''))) / length(pairs[i][1]);
    IF hits <> 1 THEN
      RAISE EXCEPTION 'app.ack_remind_request har ändrats sedan migreringen skrevs: den text som ska bytas (nr %) står % gånger, inte en. Inget har ändrats. Läs funktionens nuvarande kropp (pg_get_functiondef) och anpassa migreringen; prisma migrate deploy svarar P3009 tills prisma migrate resolve --rolled-back 20270514091000_en_vardnadshavare_svarar_nej_pa_en_samtyckesfraga har körts', i, hits;
    END IF;
    def := replace(def, pairs[i][1], pairs[i][2]);
  END LOOP;
  EXECUTE def;
END
$$;

-- ---------------------------------------------------------------------------
-- En ny rad börjar obesvarad, och personalen skriver inga återtaganden
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  r text;
  fn text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    ALTER POLICY "ack_receipts_teacher_insert" ON "AckReceipts"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'TEACHER'
                    AND "ackedAt" IS NULL AND "declinedAt" IS NULL AND "remindedAt" IS NULL
                    AND app.ack_is_author("requestId")
                    AND app.ack_asks_open("studentId", "guardianId")
                    AND "studentId" = ANY ((select app.ack_mentee_ids())::uuid[]));
    ALTER POLICY "ack_receipts_admin_insert" ON "AckReceipts"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('DRIFT', true))
                    AND "ackedAt" IS NULL AND "declinedAt" IS NULL AND "remindedAt" IS NULL
                    AND app.ack_asks_open("studentId", "guardianId"));
    ALTER POLICY "consent_entries_teacher_insert" ON "ConsentEntries"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'TEACHER'
                    AND "source" = 'REGISTERED' AND "ackRequestId" IS NULL AND "retractedAt" IS NULL
                    AND "studentId" = ANY ((select app.ack_mentee_ids())::uuid[]));
    ALTER POLICY "consent_entries_admin_insert" ON "ConsentEntries"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('DRIFT', true))
                    AND "source" = 'REGISTERED' AND "ackRequestId" IS NULL AND "retractedAt" IS NULL);
  END IF;

  FOREACH fn IN ARRAY ARRAY[
    'app.consent_list_watchers(uuid, uuid, uuid)',
    'app.consent_question_ended(uuid, uuid, uuid)',
    'app.consent_question_settled(uuid, uuid, uuid)',
    'app.ack_confirm(uuid, boolean)',
    'app.ack_decline(uuid)',
    'app.ack_consent_asks()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
  END LOOP;
  -- The API role answers and asks what is a consent question; the watchers and the two rules of an ended and a
  -- settled question are the owner's, called by the functions above.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    FOREACH fn IN ARRAY ARRAY['app.ack_confirm(uuid, boolean)', 'app.ack_decline(uuid)', 'app.ack_consent_asks()'] LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO "app_authenticated"', fn);
    END LOOP;
  END IF;
END
$$;

COMMENT ON COLUMN "AckReceipts"."declinedAt" IS
  'När vårdnadshavaren svarade nej på en samtyckesfråga (app.ack_decline); aldrig tillsammans med "ackedAt", som betyder ja (20270514091000).';
COMMENT ON COLUMN "ConsentEntries"."retractedAt" IS
  'När ett nej ur appen togs tillbaka för att ingen vårdnadshavare längre säger nej; en sådan rad räknas inte (20270514091000).';
COMMENT ON FUNCTION app.ack_confirm(uuid, boolean) IS
  'The signed-in guardian''s yes, or confirmation, for their own children in one request. A no becomes a yes only with p_change (KV412); a consent question of a closed list takes no answer (KV409).';
COMMENT ON FUNCTION app.ack_decline(uuid) IS
  'The signed-in guardian''s no to a consent question (KV422 for any other request); a closed list takes none (KV409).';

COMMENT ON FUNCTION app.consent_from_kvittens() IS
  'Checklistor: after an answer to a consent question, works out the pupil''s state on the list from every guardian''s latest word and staff''s answers, writes GRANTED, DECLINED or WITHDRAWN from KVITTENS when it differs, and takes back a no of the app that nobody says any more.';
