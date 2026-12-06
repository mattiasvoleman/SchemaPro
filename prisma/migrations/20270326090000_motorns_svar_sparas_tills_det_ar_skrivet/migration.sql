-- Motorns svar sparas tills det är skrivet, och en misslyckad körning har alltid en kod (E9, omgång 15, beslutet ~06:55).
--
-- Generera är tre steg: läsningen av skolan, motorns lösning (upp till flera minuter) och skrivningen av veckan. Svaret fanns bara i API-processens
-- minne tills skrivningen hade committat: föll skrivningen (en omstart, ett dödläge, en transaktion som tog slut) var lösningen borta och körningen
-- kostade en ny. Nu sparas svaret i jobbraden, i lektionernas riktiga id:n och utan namn (samma form som ett schemaförslags lektioner), i en egen kort
-- transaktion före skrivningen, och skrivningen tar bort det i sin egen. Är det kvar när körningen slutar är körningen FAILED med
-- ENGINE_ANSWER_KEPT, och en administratör kan skriva in det (POST /optimization/jobs/:id/answer/apply, samma väg som ett schemaförslags "Använd"):
-- basen jämförs med skolans nu, och har skolan ändrats sägs det och svaret kastas. Det är kvar i 24 timmar.
--
--   * "OptimizationJobs"."answer" JSONB och "answerStoredAt" TIMESTAMPTZ(6): båda eller ingen, och svaret ett objekt på högst 2 MiB (1 500 lektioner är
--     cirka 220 kB). Läsningarna av jobbet tar aldrig med kolumnen; jobbvyn säger bara att ett svar finns ("answerKept").
--   * app.optimization_jobs_sweep(): CREATE OR REPLACE med sin text som den var, till på två ställen: en körning vars lån gått ut med ett svar kvar
--     skrivs som ENGINE_ANSWER_KEPT och inte som ENGINE_RUN_ABANDONED, och ett svar äldre än 24 timmar tas bort. Signaturen, ägaren, SECURITY DEFINER,
--     search_path, vakten som nekar (GQ403) en anropare med inloggning och rättigheterna är desamma; returvärdet är fortfarande antalet körningar den
--     failade.
--   * En trigger, "OptimizationJobs_failed_has_a_code": en rad som blir FAILED utan kod får RUN_FAILED_UNCLASSIFIED. API:t ger varje misslyckande en egen
--     kod (src/optimization/run-failure.ts); triggern är nätet under det, så att ingen väg, inte heller ett API från före den här, lämnar en körning
--     utan kod (i produktionen fanns körningar som slutat FAILED utan någon). Äldre rader rörs inte.
--
-- ## Radsäkerhet
--
-- Ingen arm ändras, ingen tabellrättighet ändras: tabellen läses och skrivs av administratörer med Schemaläggning, och nu också svaret, som bara är id:n.
--
-- ## Vid sidan av det levande API:t
--
-- API:t före det här läser inga nya kolumner och skriver ingen: dess körningar slutar som förut, och en som slutar FAILED utan kod får triggerns kod.
--
-- ADD COLUMN och ADD CONSTRAINT tar tabellens ACCESS EXCLUSIVE, och en körnings hjärtslag håller raden: därför tas låset NOWAIT, allt eller inget, om igen
-- 50 ms senare, och efter 30 s stannar det utan att ha gjort något och kan köras om (som 20270222090000 och 20270307090000). Filen har en $$-kropp, så
-- Prisma kör den som en transaktion: ett avslag lämnar inget ändrat.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "OptimizationJobs" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'OptimizationJobs was not free in 30 s: nothing is changed, run the migration again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  ALTER TABLE "OptimizationJobs" ADD COLUMN "answer" JSONB, ADD COLUMN "answerStoredAt" TIMESTAMPTZ(6);
  ALTER TABLE "OptimizationJobs"
    ADD CONSTRAINT "OptimizationJobs_answer_is_an_object_of_at_most_2_MiB"
        CHECK ("answer" IS NULL OR (jsonb_typeof("answer") = 'object' AND octet_length("answer"::text) <= 2097152)),
    ADD CONSTRAINT "OptimizationJobs_answer_has_its_time" CHECK (("answer" IS NULL) = ("answerStoredAt" IS NULL));

  CREATE FUNCTION app.optimization_job_failed_has_a_code() RETURNS trigger
  LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $fn$
  BEGIN
    NEW."errorCode" := 'RUN_FAILED_UNCLASSIFIED';
    RETURN NEW;
  END
  $fn$;
  CREATE TRIGGER "OptimizationJobs_failed_has_a_code"
    BEFORE INSERT OR UPDATE ON "OptimizationJobs"
    FOR EACH ROW WHEN (NEW."status" = 'FAILED' AND (NEW."errorCode" IS NULL OR NEW."errorCode" = ''))
    EXECUTE FUNCTION app.optimization_job_failed_has_a_code();
END
$$;

COMMENT ON COLUMN "OptimizationJobs"."answer" IS
  'E9 (20270326090000): the engine''s answer to a Generera run, in the lessons'' real ids (a schedule candidate''s form), stored right after the solve and before the write, and cleared by the write in its own transaction. Left when the run ends FAILED (ENGINE_ANSWER_KEPT); written by an administrator through the same path as a candidate''s "Använd". Kept 24 hours (app.optimization_jobs_sweep). Never read by the job''s views.';
COMMENT ON COLUMN "OptimizationJobs"."answerStoredAt" IS
  'E9 (20270326090000): when "answer" was stored; both or neither (OptimizationJobs_answer_has_its_time).';
COMMENT ON FUNCTION app.optimization_job_failed_has_a_code() IS
  'E9 (20270326090000): a run that becomes FAILED without a code is given RUN_FAILED_UNCLASSIFIED; the API gives each failure its own (run-failure.ts), this is the net under it.';

CREATE OR REPLACE FUNCTION app.optimization_jobs_sweep() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  abandoned integer;
BEGIN
  -- A job door: the gateway's runner and a start call it with no login at
  -- all. A login of any kind (a person, a reader, the key lookup) is refused
  -- (the guard of 20270220090000).
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'The sweep of Generera runs takes no login' USING ERRCODE = 'GQ403';
  END IF;

  -- A run's process renews its lease every half minute and each renewal is
  -- the longest its engine call can still be solving. Past the lease, or half
  -- an hour after it began, the process is gone and the run holds the year's
  -- one place until it is marked. A row a heartbeat holds this instant is
  -- skipped: it is alive. The row the sweep locks is read again as it now is,
  -- so a heartbeat that committed in between takes it out.
  WITH stale AS (
    SELECT "id", "leaseUntil" FROM "OptimizationJobs"
     WHERE "status" IN ('PENDING', 'RUNNING')
       AND ("leaseUntil" < now() OR "createdAt" < now() - interval '30 minutes')
     FOR UPDATE SKIP LOCKED
  )
  UPDATE "OptimizationJobs" j
     SET "status" = 'FAILED',
         "error" = CASE WHEN j."answer" IS NOT NULL
                        THEN 'The run stopped after the engine had answered and before the schedule was written: the answer is kept for 24 hours and can be written.'
                        ELSE 'The run stopped before it finished: the service that ran it was restarted or lost.' END,
         "errorCode" = CASE WHEN j."answer" IS NOT NULL THEN 'ENGINE_ANSWER_KEPT' ELSE 'ENGINE_RUN_ABANDONED' END,
         "errorParams" = NULL,
         "finishedAt" = least(stale."leaseUntil", now())
    FROM stale
   WHERE j."id" = stale."id";
  GET DIAGNOSTICS abandoned = ROW_COUNT;

  -- The engine's answer a run kept (20270326090000) is kept for 24 hours from the moment it was stored, and then it is gone: what a school
  -- can still write is what it can still judge. A row the answer's own write holds this instant is skipped (it is being written, and the
  -- write clears it), and is read again as it now is. The count returned is the first part's alone, as it always was.
  WITH old AS (
    SELECT "id" FROM "OptimizationJobs"
     WHERE "answer" IS NOT NULL AND "answerStoredAt" < now() - interval '24 hours'
       FOR UPDATE SKIP LOCKED
  )
  UPDATE "OptimizationJobs" j SET "answer" = NULL, "answerStoredAt" = NULL
    FROM old
   WHERE j."id" = old."id";

  -- The analysis of a refused run (G6, "suggestions"): the same place the sweep keeps clean, by the same
  -- rule the gateway reads it by (src/optimization/suggestions.ts holdsUntil). A RUNNING analysis holds its
  -- place until its lease runs out (leaseUntil, the process renews it every half minute), or, written by an
  -- API from before the lease, six minutes from its start. Past that its process is gone and nothing will
  -- finish it: it is written as what it is, FAILED ABANDONED, or as the finished analysis it was asked over
  -- when it had one (g385-L-5: a press never replaces a list with a failure).
  --
  -- The times are compared as the text they are stored as (an ISO-8601 time in UTC sorts as time does) and
  -- never cast: a value nobody wrote through the service must not be able to stop this function, which is
  -- also the sweep of Generera's runs. A lease that is not in the shape the service writes is no lease.
  -- It ended when its lease ran out; one with no lease ended now (the sweep is the first to say so).
  -- The row is locked as the first part locks its rows: one a heartbeat or the analysis's own write holds
  -- this instant is skipped, being alive, and is read again as it now is. The count returned is the first
  -- part's alone, as it always was.
  WITH lapsed AS (
    SELECT "id", "suggestions" AS held
      FROM "OptimizationJobs"
     WHERE "suggestions"->>'state' = 'RUNNING'
       AND CASE
             WHEN "suggestions"->>'leaseUntil' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
               THEN ("suggestions"->>'leaseUntil') COLLATE "C"
                      < to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             ELSE ("suggestions"->>'startedAt') COLLATE "C"
                      < to_char((now() - interval '6 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           END
       FOR UPDATE SKIP LOCKED
  )
  UPDATE "OptimizationJobs" j
     SET "suggestions" = CASE
           WHEN jsonb_typeof(lapsed.held->'previous') = 'object' AND lapsed.held->'previous'->>'state' = 'DONE'
             THEN lapsed.held->'previous'
           ELSE jsonb_build_object(
                  'version', 1,
                  'state', 'FAILED',
                  'startedAt', lapsed.held->'startedAt',
                  'finishedAt', CASE
                                  WHEN lapsed.held->>'leaseUntil' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
                                    THEN lapsed.held->'leaseUntil'
                                  ELSE to_jsonb(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                                END,
                  'verdict', NULL,
                  'verified', false,
                  'total', 0,
                  'searchSeconds', NULL,
                  'verifySeconds', NULL,
                  'changes', '[]'::jsonb,
                  'failure', 'ABANDONED',
                  'leaseUntil', NULL,
                  'previous', NULL
                )
         END
    FROM lapsed
   WHERE j."id" = lapsed."id";

  RETURN abandoned;
END
$$;

COMMENT ON FUNCTION app.optimization_jobs_sweep() IS
  'Generera lease (20270222090000, extended 20270313090000 and 20270326090000: a run that is given up with a kept answer is ENGINE_ANSWER_KEPT, and an answer older than 24 hours is removed): marks an active Generera run whose lease has run out, or that began more than 30 minutes ago, FAILED (ENGINE_RUN_ABANDONED), finished when its lease ran out, skipping rows another transaction holds; returns how many it marked. Also writes a RUNNING analysis of a refused run ("suggestions") whose lease has run out (six minutes from its start when it has none) as FAILED ABANDONED, or as the finished analysis it was asked over, and counts none of them. Takes no argument, reads nothing back, and refuses (GQ403) a call that carries a login.';

-- ---------------------------------------------------------------------------
-- Grants, as they were
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.optimization_jobs_sweep() FROM %I', r);
    END IF;
  END LOOP;
  REVOKE ALL ON FUNCTION app.optimization_jobs_sweep() FROM PUBLIC;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.optimization_jobs_sweep() TO "app_authenticated";
  END IF;
END
$$;
