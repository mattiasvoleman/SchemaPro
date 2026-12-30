-- Bara vårdnadshavaren och en myndig elev anmäler frånvaro. The pupil's insert arm asks that the pupil is of age, as the
-- pupil's own arm on LeaveRequests does (20270402090000): a pupil with no day of age on record is not of age, and
-- app.leave_pupil_of_age is the API's to execute. Every client writes this table through the API, so the arms that write a
-- report of one's own are the API's role's: the pupil's and the guardian's insert, and the reporter's delete. The
-- administrator's arms are unchanged.

-- The policy change takes ACCESS EXCLUSIVE on AbsenceReports: never wait for it in the queue, where every read lines up behind.
DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "AbsenceReports" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'AbsenceReports was not free in 30 s: nothing is changed. Run "prisma migrate resolve --rolled-back 20270417090000_en_elevs_franvaroanmalan_kraver_myndighet" before the next "prisma migrate deploy", which refuses (P3009) until then';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

DROP POLICY IF EXISTS "absence_reports_student_insert" ON "AbsenceReports";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE POLICY "absence_reports_student_insert" ON "AbsenceReports"
        FOR INSERT TO "app_authenticated"
        WITH CHECK (
            (select app.current_user_role()) = 'STUDENT'
            AND "schoolId" = (select app.current_school_id())
            AND "reportedById" = (select app.current_user_id())
            AND "studentId" = (select app.current_user_id())
            AND (select app.leave_pupil_of_age((select app.current_user_id())))
        );
    -- The other two arms for one's own report, their conditions as they were.
    ALTER POLICY "absence_reports_guardian_insert" ON "AbsenceReports" TO "app_authenticated";
    ALTER POLICY "absence_reports_reporter_delete" ON "AbsenceReports" TO "app_authenticated";
  END IF;
END
$$;
