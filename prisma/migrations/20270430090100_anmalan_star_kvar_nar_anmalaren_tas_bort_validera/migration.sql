-- AbsenceReports_ends_after_it_starts och de två nycklarna från 20270430090000 valideras.
--
-- Att tömma anmälaren är en UPDATE av raden, och villkoret om tiderna prövas vid varje UPDATE. Validerat lovar det att
-- ingen anmälan slutar före den börjar, så ingen sådan kan stoppa att den som anmälde tas bort.
--
-- SHARE UPDATE EXCLUSIVE på barnet och ROW SHARE på "Users": läsningar och skrivningar går som vanligt under
-- genomläsningen.
--
-- Finns en anmälan som slutar före den börjar stannar filen vid första satsen, och 20270430090000 står kvar och
-- gäller. Rätta eller ta bort anmälan, sedan prisma migrate resolve --rolled-back
-- 20270430090100_anmalan_star_kvar_nar_anmalaren_tas_bort_validera och deploy.

ALTER TABLE "AbsenceReports" VALIDATE CONSTRAINT "AbsenceReports_ends_after_it_starts";
ALTER TABLE "AbsenceReports" VALIDATE CONSTRAINT "AbsenceReports_reportedById_schoolId_fkey";
ALTER TABLE "LeaveRequests" VALIDATE CONSTRAINT "LeaveRequests_requestedById_schoolId_fkey";
