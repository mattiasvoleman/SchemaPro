-- Bara vårdnadshavaren och en myndig elev anmäler frånvaro. The pupil's arm asks that the pupil is of age, as the pupil's own
-- arm on LeaveRequests does (20270402090000): a pupil with no day of age on record is not of age. It moves to the API's role,
-- where that arm already is: app.leave_pupil_of_age is the API's to execute, and every client reports through the API.
-- The guardian's and the administrator's arms are unchanged.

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
  END IF;
END
$$;
