-- Ett återkallat samtycke och frågan till vårdnadshavarna tidsätts av samma klocka.
--
-- När den sista vårdnadshavaren bekräftar en fråga om samtycke skriver databasen svaret GRANTED, om inte
-- personalen efter frågan skrivit att samtycket är återkallat eller nekat (app.consent_from_kvittens). "Efter" lästes ur
-- två klockor: svarets tid sätts av databasen (ConsentEntries_stamp), men frågans (AckRequests."createdAt") av API:et.
-- Gick API:ets klocka före databasens såg ett återkallande som kom strax efter frågan ut att vara äldre än den, och den
-- sista bekräftelsen gjorde samtycket giltigt igen. Gick den efter räknades en fråga som ställts efter ett
-- återkallande som äldre: den visades inte som öppen, och vårdnadshavarnas bekräftelser gav inget samtycke.
--
-- Nu sätts länkens tid (ConsentAsks."createdAt") av databasen, vad skrivaren än säger, och det är den tiden som jämförs med
-- svaren, här och på sidan (src/checklists/consent-state.ts läser redan länkens tid).
--
-- Ett återkallande som bär exakt samma tid som länken står kvar (>= och inte >): vem som kom först går inte att veta, och sidan läser en
-- fråga som ställts i samma ögonblick som det senaste svaret som inte öppen (consent-state.ts).
--
-- Och ett återkallande som personalen skriver och den sista bekräftelsen av en äldre fråga utesluter varandra (granskning #574): det
-- räcker inte att jämföra tiderna om bekräftelsen läser medan återkallandets transaktion ännu är öppen, för då ser den inget
-- återkallande, skriver GRANTED med en senare tid än återkallandet, och samtycket står som givet fast ingen frågat efter
-- återkallandet. Båda tar därför listans lås (app.consent_entries_stamp tar det före stämpeln, app.consent_from_kvittens efter
-- frågans eget), och det som kommer sist läser det som det första skrivit.
--
-- Bara tre funktionskroppar byts (CREATE OR REPLACE bevarar ägare, GRANT, kommentar och triggrar). Ingen tabell låses och inga rader
-- ändras: en fråga som redan är ställd behåller den tid den har. En äldre API mot de nya funktionerna skriver och läser som förut.

CREATE OR REPLACE FUNCTION app.consent_asks_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  closed timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "AckRequests" q WHERE q."id" = NEW."ackRequestId" AND q."schoolId" = NEW."schoolId" AND q."rule" = 'ALL') THEN
    RAISE EXCEPTION 'CONSENT_ASK_NEEDS_ALL' USING ERRCODE = 'CL422';
  END IF;
  IF EXISTS (SELECT 1 FROM "AckReceipts" r WHERE r."requestId" = NEW."ackRequestId" AND r."schoolId" = NEW."schoolId" AND r."ackedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'CONSENT_ASK_ALREADY_ANSWERED' USING ERRCODE = 'CL422';
  END IF;
  SELECT c."closedAt" INTO closed
    FROM "ConsentLists" c WHERE c."id" = NEW."listId" AND c."schoolId" = NEW."schoolId" FOR SHARE;
  IF FOUND AND closed IS NOT NULL THEN
    RAISE EXCEPTION 'CONSENT_LIST_CLOSED' USING ERRCODE = 'CL409';
  END IF;
  -- The database's clock, whatever the writer says: an answer is stamped by this clock (ConsentEntries_stamp), and
  -- which of the two came first decides whether a consent taken back stays taken back.
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION app.consent_from_kvittens() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  -- Two guardians who confirm at the same moment each see the other's receipt as unconfirmed (their
  -- transactions have not committed), and neither would find the pupil met. The confirmations of one request
  -- that belongs to a list therefore take a lock of their own, per request, in the id's order, to the
  -- commit: the second waits for the first, and its statement below, which takes its snapshot after the wait,
  -- sees the first's confirmation. The lock is on a key of this trigger's own, which no other statement
  -- takes; the confirmation holds the request FOR SHARE and the links FOR KEY SHARE, which the writer of the
  -- answers (FOR SHARE on the list, KEY SHARE on the pupil) does not conflict with. A request that belongs to no
  -- list takes no lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('consent-ask:' || x."requestId"::text, 0))
    FROM (SELECT DISTINCT n."requestId"
            FROM nw n
            JOIN "ConsentAsks" a ON a."ackRequestId" = n."requestId" AND a."schoolId" = n."schoolId"
           WHERE n."ackedAt" IS NOT NULL
           ORDER BY n."requestId") x;
  -- Then the list's, which a withdrawal or a no from staff takes before it is stamped (app.consent_entries_stamp) and keeps to the
  -- commit: whichever comes second reads what the first wrote. Without it a confirmation that runs while the withdrawal's
  -- transaction is open sees no withdrawal, and writes an answer stamped later than it. Always after the request's lock, in the list's id order.
  PERFORM pg_advisory_xact_lock(hashtextextended('consent-list:' || y."listId"::text, 0))
    FROM (SELECT DISTINCT a."listId"
            FROM nw n
            JOIN "ConsentAsks" a ON a."ackRequestId" = n."requestId" AND a."schoolId" = n."schoolId"
           WHERE n."ackedAt" IS NOT NULL
           ORDER BY a."listId") y;
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", "kind", "source", "givenOn", "ackRequestId")
  SELECT DISTINCT a."schoolId", a."listId", n."studentId", 'GRANTED'::"ConsentEntryKind", 'KVITTENS'::"ConsentEntrySource",
         (clock_timestamp() AT TIME ZONE sc."timezone")::date, n."requestId"
    FROM nw n
    JOIN od o ON o."requestId" = n."requestId" AND o."schoolId" = n."schoolId" AND o."studentId" = n."studentId" AND o."guardianId" = n."guardianId"
    JOIN "ConsentAsks" a ON a."ackRequestId" = n."requestId" AND a."schoolId" = n."schoolId"
    JOIN "Schools" sc ON sc."id" = n."schoolId"
   WHERE o."ackedAt" IS NULL AND n."ackedAt" IS NOT NULL
     AND EXISTS (SELECT 1 FROM app.ack_status_raw(ARRAY[n."requestId"]) s WHERE s.student_id = n."studentId" AND s.met)
     -- An answer staff wrote after the request was made, a withdrawal or a no, is not undone by the request's last confirmation.
     -- Read after the lock above, in a statement of its own, so a withdrawal that has committed is seen. The request's time is the
     -- link's (ConsentAsks), which this database stamps as it stamps the answers. AckRequests."createdAt" is the API's clock:
     -- an API ahead of the database made a withdrawal look older than the request, and its last confirmation granted the consent.
     -- A withdrawal stamped at the very instant of the link stands (>=): which came first cannot be told, and the page reads a request made at the
     -- very instant of the latest answer as not open (consent-state.ts, openAskOf), so the database agrees with it.
     AND NOT EXISTS (SELECT 1 FROM "ConsentEntries" e
                      WHERE e."listId" = a."listId" AND e."schoolId" = a."schoolId" AND e."studentId" = n."studentId"
                        AND e."kind" IN ('WITHDRAWN', 'DECLINED')
                        AND e."recordedAt" >= a."createdAt")
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;

-- An answer is written to an open list, for an active pupil of the school, not for a day that has not come (20270129091000, as it was) and
-- a withdrawal or a no written by staff takes the list's lock before anything else, and keeps it to the commit: the last confirmation
-- of a request made before it (app.consent_from_kvittens) takes the same lock, so one of them reads the other's row.
CREATE OR REPLACE FUNCTION app.consent_entries_stamp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  closed timestamptz;
  listed boolean;
  today date;
  pupil boolean;
BEGIN
  IF NEW."source" = 'REGISTERED' AND NEW."kind" IN ('WITHDRAWN', 'DECLINED') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('consent-list:' || NEW."listId"::text, 0));
  END IF;
  SELECT c."closedAt" INTO closed
    FROM "ConsentLists" c WHERE c."id" = NEW."listId" AND c."schoolId" = NEW."schoolId" FOR SHARE;
  listed := FOUND;
  SELECT EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = NEW."studentId" AND u."schoolId" = NEW."schoolId" AND u."role" = 'STUDENT' AND u."isActive") INTO pupil;
  IF NEW."source" = 'KVITTENS' THEN
    IF NOT listed OR closed IS NOT NULL OR NOT pupil THEN
      RETURN NULL;
    END IF;
    -- The instant of the confirmation and not of the transaction's start, so that a withdrawal written
    -- while the guardian's transaction was open is not taken for later than the confirmation.
    NEW."recordedAt" := clock_timestamp();
    RETURN NEW;
  END IF;
  IF listed AND closed IS NOT NULL THEN
    RAISE EXCEPTION 'CONSENT_LIST_CLOSED' USING ERRCODE = 'CL409';
  END IF;
  IF NOT pupil THEN
    RAISE EXCEPTION 'CHECKLIST_NOT_A_PUPIL' USING ERRCODE = 'CL422';
  END IF;
  SELECT (clock_timestamp() AT TIME ZONE s."timezone")::date INTO today FROM "Schools" s WHERE s."id" = NEW."schoolId";
  IF NEW."givenOn" > today THEN
    RAISE EXCEPTION 'CHECKLIST_DATE_IN_THE_FUTURE' USING ERRCODE = 'CL422';
  END IF;
  IF app.current_user_id() IS NOT NULL THEN
    NEW."recordedById" := app.current_user_id();
    NEW."recordedAt" := clock_timestamp();
  END IF;
  RETURN NEW;
END
$$;
