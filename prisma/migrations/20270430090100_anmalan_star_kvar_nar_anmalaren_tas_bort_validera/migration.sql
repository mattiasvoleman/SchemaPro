-- De två nycklarna från 20270430090000 valideras. SHARE UPDATE EXCLUSIVE på barnet och ROW SHARE på "Users":
-- läsningar och skrivningar går som vanligt under genomläsningen. Raderna var giltiga under de tidigare nycklarna.

ALTER TABLE "AbsenceReports" VALIDATE CONSTRAINT "AbsenceReports_reportedById_schoolId_fkey";
ALTER TABLE "LeaveRequests" VALIDATE CONSTRAINT "LeaveRequests_requestedById_schoolId_fkey";
