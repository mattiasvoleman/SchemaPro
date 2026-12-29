-- En avbruten överlämning sägs till de två lärarna (V2b2, granskningen av #811, M3).
--
-- Jobbet skickar lärarnas notis när en körning slutar (DONE, STOPPED, FAILED). En körning som avbröts av att tjänsten startades om (TEACHER_HANDOVER_INTERRUPTED) eller
-- vars lån gick ut (TEACHER_HANDOVER_ABANDONED) slutar utan att någon inloggad är kvar att skriva den, fast den kan ha skrivit. Svepet har ingen inloggning, så det får
-- den här dörren: när lånet har gått ut och ingen har fortsatt skrivs notisen för varje sådan körning som har skrivit något nytt sedan förra beskedet, åt det hållet den
-- gick. Skrivs det mer efteråt (Fortsätt) får lärarna en ny när körningen slutar. Markören i "TeacherHandoverItems" (TOLD_HANDOVER, TOLD_UNDO) bär försöket och
-- antalet skrivna rader den gällde; det är det jobbet och dörren jämför med.
--
-- Raden låses (FOR UPDATE SKIP LOCKED) medan den sägs, så att ett Fortsätt väntar och en körning som just nu rörs får vänta till nästa minut.
--
-- BAKÅTKOMPATIBEL I EN VERSION: en ny funktion som det gamla API:t inte nämner. Ingen tabell och inget data ändras.

CREATE FUNCTION app.teacher_handover_notify()
RETURNS TABLE (notification_id uuid, user_id uuid, school_id uuid, meta jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
#variable_conflict use_column
DECLARE
  run record;
  way text;
  written integer;
  said integer;
  subjects text;
  body jsonb;
BEGIN
  -- Ett jobbens dörr, som app.teacher_handover_sweep(): varje inloggning vägras.
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Beskedet om en avbruten överlämning tar ingen inloggning' USING ERRCODE = 'TH403';
  END IF;

  FOR run IN
    SELECT h."id", h."schoolId", h."academicYearId", h."fromTeacherId", h."toTeacherId", h."fromDate", h."attempt", h."undoStartedAt"
      FROM "TeacherHandovers" h
     WHERE h."status" = 'FAILED'
       AND h."errorCode" IN ('TEACHER_HANDOVER_INTERRUPTED', 'TEACHER_HANDOVER_ABANDONED')
       AND h."leaseUntil" < now()
       AND h."fromTeacherId" IS NOT NULL AND h."toTeacherId" IS NOT NULL
       -- Något skrivet som inget besked har gällt: de flesta körningarna faller bort här, så att gränsen nedan gäller dem som har något att säga.
       AND (SELECT count(*) FROM "TeacherHandoverItems" i
             WHERE i."handoverId" = h."id" AND i."kind" IN ('POST', 'LESSON', 'CALENDAR_ROW')
               AND (h."undoStartedAt" IS NULL OR i."wrote" ->> 'u' = 'true'))
           > coalesce((SELECT (t."wrote" ->> 'n')::integer FROM "TeacherHandoverItems" t
             WHERE t."handoverId" = h."id" AND t."kind" = CASE WHEN h."undoStartedAt" IS NULL THEN 'TOLD_HANDOVER' ELSE 'TOLD_UNDO' END), 0)
     ORDER BY h."leaseUntil", h."id"
     LIMIT 20
       FOR UPDATE OF h SKIP LOCKED
  LOOP
    way := CASE WHEN run."undoStartedAt" IS NULL THEN 'HANDOVER' ELSE 'UNDO' END;
    SELECT count(*) INTO written FROM "TeacherHandoverItems" i
     WHERE i."handoverId" = run."id" AND i."kind" IN ('POST', 'LESSON', 'CALENDAR_ROW')
       AND (way = 'HANDOVER' OR i."wrote" ->> 'u' = 'true');

    -- Ett anrop som band raden mellan frågan ovan och dess lås har redan sagt den: frågans ögonblicksbild såg det inte, den här satsen gör det.
    SELECT (t."wrote" ->> 'n')::integer INTO said FROM "TeacherHandoverItems" t
     WHERE t."handoverId" = run."id" AND t."kind" = CASE WHEN way = 'UNDO' THEN 'TOLD_UNDO' ELSE 'TOLD_HANDOVER' END;
    IF coalesce(said, 0) >= written THEN CONTINUE; END IF;

    -- Ämnena i det som skrivits, som jobbets notis: ett kortsyskons lektion som bara klipptes (wrote.a = null) är ingen av de två lärarnas och nämns inte.
    SELECT left(string_agg(named."name", ', ' ORDER BY named."name"), 200) INTO subjects
      FROM (
        SELECT DISTINCT s."name"
          FROM "TeacherHandoverItems" i
          CROSS JOIN LATERAL (
            SELECT r."subjectId" FROM "TeachingRequirements" r WHERE i."kind" = 'POST' AND r."id" IN (i."refId", i."newRefId")
            UNION ALL
            SELECT m."subjectId" FROM "MasterLessons" m WHERE i."kind" = 'LESSON' AND i."wrote" -> 'a' IS DISTINCT FROM 'null'::jsonb AND m."id" IN (i."refId", i."newRefId")
            UNION ALL
            SELECT c."subjectId" FROM "CalendarLessons" c WHERE i."kind" = 'CALENDAR_ROW' AND c."id" IN (i."refId", i."newRefId")
          ) found
          JOIN "Subjects" s ON s."id" = found."subjectId"
         WHERE i."handoverId" = run."id" AND i."kind" IN ('POST', 'LESSON', 'CALENDAR_ROW')
           AND (way = 'HANDOVER' OR i."wrote" ->> 'u' = 'true')
      ) named;

    IF subjects IS NOT NULL THEN
      body := jsonb_build_object('subjectName', subjects, 'handoverId', run."id", 'direction', way, 'fromDate', to_char(run."fromDate", 'YYYY-MM-DD'));
      RETURN QUERY
      WITH written_notices AS (
        INSERT INTO "Notifications" ("schoolId", "userId", "type", "meta")
        SELECT run."schoolId", u."id", 'SCHEDULE_CHANGED', body
          FROM "Users" u
         WHERE u."id" IN (run."fromTeacherId", run."toTeacherId") AND u."schoolId" = run."schoolId" AND u."isActive"
        RETURNING "id", "userId", "schoolId", "meta"
      )
      SELECT w."id", w."userId", w."schoolId", w."meta" FROM written_notices w;
    END IF;

    INSERT INTO "TeacherHandoverItems" ("schoolId", "handoverId", "kind", "refId", "wrote")
    VALUES (run."schoolId", run."id", CASE WHEN way = 'UNDO' THEN 'TOLD_UNDO' ELSE 'TOLD_HANDOVER' END, run."id", jsonb_build_object('attempt', run."attempt", 'n', written))
    ON CONFLICT ("handoverId", "kind", "refId") DO UPDATE SET "wrote" = EXCLUDED."wrote";
  END LOOP;
END
$$;

COMMENT ON FUNCTION app.teacher_handover_notify() IS
  'V2b (20270414090000): for each handover FAILED as interrupted or abandoned, whose lease has run out and that has written something its notice has not covered, writes one SCHEDULE_CHANGED notice to each of the two active teachers and marks what it covered; returns the notices for delivery. At most 20 runs a call; skips rows another transaction holds. Refused (TH403) with a login. Run by app_authenticated only.';

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.teacher_handover_notify() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION app.teacher_handover_notify() FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    GRANT EXECUTE ON FUNCTION app.teacher_handover_notify() TO "app_authenticated";
  END IF;
END
$$;
