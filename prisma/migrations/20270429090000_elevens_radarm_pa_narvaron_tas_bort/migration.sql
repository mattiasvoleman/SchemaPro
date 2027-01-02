-- Elevens radarm på närvaron tas bort (N1).
--
--   "AttendanceRecords"   attendance_student_select har ingen läsare kvar: sedan 20270427090000 läser API:t elevens markeringar genom
--                         app.pupil_own_attendance(), som inte frågar efter någon arm.
--
-- Kör den när API:t som anropar funktionen har varit i drift minst ett dygn. Före eller efter merge spelar ingen roll: ingen kod läser genom armen.
-- Återgång: bara om koden som anropar funktionen backas behöver armen skapas igen, i en ny migrering:
--   CREATE POLICY "attendance_student_select" ON "AttendanceRecords" FOR SELECT TO "app_authenticated"
--     USING ("studentId" = (select app.current_user_id()));

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "AttendanceRecords" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'AttendanceRecords was not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270429090000_elevens_radarm_pa_narvaron_tas_bort first)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

DROP POLICY IF EXISTS "attendance_student_select" ON "AttendanceRecords";

-- No arm of the table asks only whose mark it is: what is left is the staff's and the administrator's.
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(p.policyname, ', ' ORDER BY p.policyname) INTO bad
    FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 'AttendanceRecords'
     AND p.cmd IN ('SELECT', 'ALL')
     AND p.qual LIKE '%"studentId" = %current_user_id%';
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'ATTENDANCE_PUPIL_ARM: these arms still show a pupil the rows of AttendanceRecords: %', bad;
  END IF;
END
$$;
