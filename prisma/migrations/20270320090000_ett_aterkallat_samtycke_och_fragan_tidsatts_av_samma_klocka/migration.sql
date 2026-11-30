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
-- Bara två funktionskroppar byts (CREATE OR REPLACE bevarar ägare, GRANT och triggrar). Ingen tabell låses och inga rader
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
     AND NOT EXISTS (SELECT 1 FROM "ConsentEntries" e
                      WHERE e."listId" = a."listId" AND e."schoolId" = a."schoolId" AND e."studentId" = n."studentId"
                        AND e."kind" IN ('WITHDRAWN', 'DECLINED')
                        AND e."recordedAt" > a."createdAt")
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
