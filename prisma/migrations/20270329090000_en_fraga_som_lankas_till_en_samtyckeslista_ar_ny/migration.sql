-- En fråga som länkas till en samtyckeslista är ny (granskning #574, L-5).
--
-- Samtycket till en lista är det senaste svaret, och när den sista vårdnadshavaren bekräftar en fråga som hör till listan skriver databasen
-- GRANTED (app.consent_from_kvittens), om inte personalen skrivit ett återkallande eller ett nej efter länken. Sedan 20270320090000 är det länkens
-- tid (ConsentAsks."createdAt", databasens klocka) som jämförs med svaren, och inte frågans egen (AckRequests."createdAt", API:ets klocka).
--
-- Det öppnade en väg: en vanlig fråga till vårdnadshavarna ("Utflykt på torsdag"), ställd för länge sedan och ännu inte bekräftad av alla,
-- kunde länkas till listan EFTER ett återkallande genom en INSERT på ConsentAsks, och dess sista bekräftelse skrev då GRANTED på listan
-- fastän ingen frågat om samtycket efter återkallandet. Ingen rutt gör det (ConsentService.ask skriver frågan och länken i en transaktion),
-- och API-rollen skriver bara genom tjänsterna: det är ett försvar på djupet, inget hål i drift. Före 20270320090000 gällde frågans egen tid,
-- och då skrevs inget svar.
--
-- Nu kräver vakten att frågan är ny när länken skrivs: skriven högst tio minuter före länkens tid (databasens klocka). En fråga och en länk som
-- skrivs i samma transaktion ligger några sekunder isär, den längsta transaktionen tio sekunder; tio minuter är en marginal för att API:ets och
-- databasens klockor inte går exakt lika. Går API:ets klocka före databasens spelar det ingen roll (frågan ser då ny ut), men går den mer än
-- tio minuter efter får ingen fråga länkas, vilket syns på en gång som ett 422 och inte som ett samtycke som skrivs fel. Marginalen är ett val: vore den en sekund skulle en klocka som går
-- före eller efter nekas, vore den ett dygn skulle en fråga från i förrgår kunna länkas efter ett återkallande. Det som är kvar öppet är en fråga
-- som är yngre än tio minuter och ställdes före ett återkallande som skrevs under de tio minuterna och sedan länkas; den som skriver både
-- återkallandet och länken har redan rätt att skriva båda, och det kräver en INSERT på tabellen som ingen rutt gör.
--
-- Bara en funktionskropp byts (CREATE OR REPLACE bevarar ägare, GRANT, kommentar och triggrar): resten av vakten är exakt den från
-- 20270320090000. Ingen tabell låses och inga rader ändras: en länk som redan är skriven behåller sin tid och sin fråga. En äldre API mot den
-- nya funktionen skriver som förut, eftersom ConsentService.ask alltid skrev frågan och länken i en transaktion.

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
  -- Written within ten minutes of the link, by the database's clock: an older question is not a question about this list's consent (the one
  -- time is the API's, so the margin is wide on purpose; see the header). A link that is already there is no new link: the key refuses it,
  -- as it did, and the answer to a second insert does not depend on how old the question has grown.
  IF NOT EXISTS (SELECT 1 FROM "ConsentAsks" l WHERE l."ackRequestId" = NEW."ackRequestId" AND l."schoolId" = NEW."schoolId")
     AND NOT EXISTS (
       SELECT 1 FROM "AckRequests" q
        WHERE q."id" = NEW."ackRequestId" AND q."schoolId" = NEW."schoolId" AND q."createdAt" >= clock_timestamp() - interval '10 minutes'
     ) THEN
    RAISE EXCEPTION 'CONSENT_ASK_NOT_NEW' USING ERRCODE = 'CL422';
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
