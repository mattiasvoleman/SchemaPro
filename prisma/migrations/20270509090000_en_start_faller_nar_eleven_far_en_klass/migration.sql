-- En start faller när eleven får en klass (E3b).
--
-- A planned START is for a pupil in no class. Given a class by hand, of whichever läsår, they have started: the waiting
-- start is removed, so the job cannot move them to the class the plan named. A planned MOVE keeps the rule of
-- 20270508090000: a class of another läsår leaves it. One function replaced, whole; its trigger stands.

CREATE OR REPLACE FUNCTION app.pupil_changes_follow_users() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
DECLARE
  today date;
BEGIN
  SELECT (now() AT TIME ZONE s."timezone")::date INTO today FROM "Schools" s WHERE s."id" = NEW."schoolId";
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NEW."role" <> 'STUDENT' THEN
    DELETE FROM "PupilChanges" c WHERE c."studentId" = NEW."id" AND c."doneAt" IS NULL;
    RETURN NULL;
  END IF;

  IF OLD."isActive" AND NOT NEW."isActive" THEN
    UPDATE "PupilChanges" c SET "doneAt" = now(), "updatedAt" = now()
     WHERE c."studentId" = NEW."id" AND c."kind" = 'END' AND c."date" < today
       AND c."doneAt" IS NULL AND c."refusedAt" IS NULL;
    DELETE FROM "PupilChanges" c WHERE c."studentId" = NEW."id" AND c."doneAt" IS NULL;
    RETURN NULL;
  END IF;

  IF NEW."studentGroupId" IS DISTINCT FROM OLD."studentGroupId" THEN
    UPDATE "PupilChanges" c SET "doneAt" = now(), "updatedAt" = now()
     WHERE c."studentId" = NEW."id" AND c."kind" IN ('START', 'MOVE') AND c."studentGroupId" = NEW."studentGroupId"
       AND c."date" <= today AND c."doneAt" IS NULL AND c."refusedAt" IS NULL;
    DELETE FROM "PupilChanges" c
     WHERE c."studentId" = NEW."id" AND c."kind" IN ('START', 'MOVE') AND c."doneAt" IS NULL
       AND CASE
             -- A start is for a pupil in no class: whatever class they are given, of whichever läsår, it falls.
             WHEN c."kind" = 'START' AND NEW."studentGroupId" IS NOT NULL THEN true
             -- To another class: of the läsår the plan is for (or the plan's class is gone).
             WHEN NEW."studentGroupId" IS NOT NULL THEN NOT EXISTS (
               SELECT 1 FROM "StudentGroups" t, "StudentGroups" n
                WHERE t."id" = c."studentGroupId" AND n."id" = NEW."studentGroupId" AND t."academicYearId" <> n."academicYearId")
             -- Out of a class of the active läsår, which is still there.
             ELSE EXISTS (
               SELECT 1 FROM "StudentGroups" o JOIN "AcademicYears" y ON y."id" = o."academicYearId"
                WHERE o."id" = OLD."studentGroupId" AND y."isActive")
           END;
  END IF;
  RETURN NULL;
END
$$;
