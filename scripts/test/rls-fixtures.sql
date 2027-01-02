-- Fixtures for scripts/test/rls-policies.sql. Run as the database OWNER, since
-- it must create rows across two tenants:
--
--   docker compose exec -T db psql -U postgres -d schemapro \
--     -v ON_ERROR_STOP=1 -f scripts/test/rls-fixtures.sql
--
-- Assumes `npm run db:seed` has already created the demo school. Adds a second
-- school plus one user, so the policy tests can prove a principal scoped to the
-- first school cannot see the second. Without a second tenant, every isolation
-- assertion would pass vacuously.
--
-- Idempotent: safe to re-run.

\set ON_ERROR_STOP on

INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
VALUES ('RLS Fixture School', 'rls-fixture-school', 'Europe/Stockholm', now())
ON CONFLICT (slug) DO NOTHING;

-- Users has no unique constraint beyond the primary key, so guard with NOT
-- EXISTS rather than ON CONFLICT to stay idempotent.
INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
SELECT s.id, 'rls-fixture@example.invalid', 'Fixture', 'User', 'TEACHER',
       '00000000-0000-4000-8000-000000000001', true, now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
  AND NOT EXISTS (
    SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000001'
  );

-- A PUPIL in the second school. The cross-tenant guardian assertion needs a
-- real child to try to claim; without one it would pass while proving nothing,
-- which is the failure mode every fixture here exists to avoid.
INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
SELECT s.id, 'rls-fixture-pupil@example.invalid', 'Fixture', 'Pupil', 'STUDENT',
       '00000000-0000-4000-8000-000000000002', true, now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
  AND NOT EXISTS (
    SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000002'
  );

-- A DEACTIVATED SCHOOL_ADMIN in the FIRST school — the principal the identity
-- helpers must now resolve to nothing. An admin rather than a teacher because
-- an admin is the worst case: before the helpers required `isActive`, a
-- deactivated one kept full read and write access to the school and could set
-- their own `isActive` back to true through `users_admin_all`.
--
-- They belong to the first school on purpose. The assertions also prove the
-- other half — that an ACTIVE admin of that same school still sees this row
-- and can still reactivate it, which is the only way back for a locked-out
-- colleague.
INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
SELECT s.id, 'rls-fixture-inactive@example.invalid', 'Fixture', 'Inactive', 'SCHOOL_ADMIN',
       '00000000-0000-4000-8000-000000000003', false, now()
FROM "Schools" s
WHERE s.slug <> 'rls-fixture-school'
  AND NOT EXISTS (
    SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000003'
  )
ORDER BY s."createdAt" LIMIT 1;

-- The reactivation assertion flips this row and rolls back, so a completed run
-- leaves it inactive. A run killed mid-transaction would not, and the next run
-- would then assert "an inactive principal sees nothing" against an active
-- user and pass while proving nothing. Repair it rather than assume it.
UPDATE "Users" SET "isActive" = false, "updatedAt" = now()
 WHERE "authId" = '00000000-0000-4000-8000-000000000003' AND "isActive";

-- A GUARDIAN in the FIRST school, linked to one pupil who has a home class.
--
-- Section 7e needs one. The lunch and rast policies join a guardian to their
-- child through Users."studentGroupId" — the home class — and the seed creates
-- no guardian link at all, so without this the guardian arm would be asserted
-- against an empty set and pass while proving nothing.
INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
SELECT s.id, 'rls-fixture-guardian@example.invalid', 'Fixture', 'Guardian', 'GUARDIAN',
       '00000000-0000-4000-8000-000000000004', true, now()
FROM "Schools" s
WHERE s.slug <> 'rls-fixture-school'
  AND NOT EXISTS (
    SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000004'
  )
ORDER BY s."createdAt" LIMIT 1;

INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId", "createdAt")
SELECT g."schoolId", g.id, c.id, now()
FROM "Users" g
CROSS JOIN LATERAL (
  SELECT u.id FROM "Users" u
  WHERE u."schoolId" = g."schoolId" AND u.role = 'STUDENT'
    AND u."studentGroupId" IS NOT NULL
  ORDER BY u.id LIMIT 1
) c
WHERE g."authId" = '00000000-0000-4000-8000-000000000004'
  AND NOT EXISTS (
    SELECT 1 FROM "GuardianStudents" gs
    WHERE gs."guardianId" = g.id AND gs."studentId" = c.id
  );

-- A room rule in the SECOND school, with its one room, so the tenant half of
-- section 7d counts rows that exist over there rather than a table that
-- happens to be empty. A LOCK rather than a wish because 7d counts locks: a
-- policy that lost its tenant predicate then moves the teacher's count as well
-- as the admin's. The fixture school has no subject or room of its own, so it
-- gets one of each.
INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt")
SELECT s.id, 'RLS Fixture Subject', 'RLSFIX', now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("schoolId", code) DO NOTHING;

INSERT INTO "Rooms" ("schoolId", name, code, capacity, "updatedAt")
SELECT s.id, 'RLS Fixture Room', 'RLSFIX', 20, now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("schoolId", name) DO NOTHING;

-- RoomPreferences has no unique key (equal locks union, so duplicates are
-- harmless to the solver), hence NOT EXISTS rather than ON CONFLICT.
INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, weight, "updatedAt")
SELECT sub."schoolId", sub.id, 'LOCK', 5, now()
FROM "Subjects" sub
JOIN "Schools" s ON s.id = sub."schoolId"
WHERE s.slug = 'rls-fixture-school'
  AND sub.code = 'RLSFIX'
  AND NOT EXISTS (
    SELECT 1 FROM "RoomPreferences" p WHERE p."subjectId" = sub.id
  );

INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId")
SELECT p."schoolId", p.id, r.id
FROM "RoomPreferences" p
JOIN "Schools" s ON s.id = p."schoolId"
JOIN "Rooms" r ON r."schoolId" = p."schoolId" AND r.code = 'RLSFIX'
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("preferenceId", "roomId") DO NOTHING;

-- A lesson in EACH school, weekly and dated, with a row in every table the
-- SS12000 feeds select through. `/activities` reads MasterLessons with their
-- Subjects, StudentGroups, MasterLessonGroups and MasterLessonStudents;
-- `/calendarEvents` reads CalendarLessons with Subjects, StudentGroups, Rooms,
-- CalendarLessonTeachers, CalendarLessonGroups and CalendarLessonStudents.
--
-- The seed creates no lessons at all. Without these, section 3 would find the
-- service principal's own lesson rows missing for want of rows rather than for
-- want of a policy, and would find none of the other school's because there
-- are none to find.
--
-- The second school has no year or class of its own, so it gets one year and
-- two classes: the lesson's own and an extra one.
INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
SELECT s.id, 'RLS Fixture Year', current_date - 180, current_date + 180, true, now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("schoolId", name) DO NOTHING;

INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt")
SELECT y."schoolId", y.id, g.name, now()
FROM "AcademicYears" y
JOIN "Schools" s ON s.id = y."schoolId"
CROSS JOIN (VALUES ('RLS Fixture Class'), ('RLS Fixture Extra')) AS g(name)
WHERE s.slug = 'rls-fixture-school' AND y.name = 'RLS Fixture Year'
ON CONFLICT ("schoolId", "academicYearId", name) DO NOTHING;

-- The second school's guardian, linked to that school's pupil, so section 3
-- counts a GuardianStudents row that exists over there. The first school's
-- guardian above is the one sections 7e and 7f act as; this one is never a
-- principal.
INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
SELECT s.id, 'rls-fixture-guardian-b@example.invalid', 'Fixture', 'Guardian B', 'GUARDIAN',
       '00000000-0000-4000-8000-000000000005', true, now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
  AND NOT EXISTS (
    SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000005'
  );

INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId", "createdAt")
SELECT g."schoolId", g.id, p.id, now()
FROM "Users" g
JOIN "Users" p ON p."authId" = '00000000-0000-4000-8000-000000000002'
WHERE g."authId" = '00000000-0000-4000-8000-000000000005'
ON CONFLICT ("guardianId", "studentId") DO NOTHING;

-- A PUPIL WITH A CLASS in the SECOND school, so section 26's tenant half
-- counts class history that exists over there: the Users trigger
-- (20261010120000) opens the segment as this row is written. A pupil of its
-- own rather than the cross-tenant guardian assertion's child above, whose
-- classlessness other sections may rely on.
INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt", "studentGroupId")
SELECT s.id, 'rls-fixture-pupil-class@example.invalid', 'Fixture', 'Pupil With Class', 'STUDENT',
       '00000000-0000-4000-8000-000000000007', true, now(), g.id
FROM "Schools" s
JOIN "AcademicYears" y ON y."schoolId" = s.id AND y.name = 'RLS Fixture Year'
JOIN "StudentGroups" g ON g."academicYearId" = y.id AND g.name = 'RLS Fixture Class'
WHERE s.slug = 'rls-fixture-school'
  AND NOT EXISTS (
    SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000007'
  );

-- A published "Undervisningstid" statement in the SECOND school, about its
-- pupil with a class, so section 26d's tenant half counts a statement and a
-- publication that exist over there. The publisher is NULL (the column's
-- SET NULL state), which the CHECKs and keys allow.
INSERT INTO "TimplanStatementPublications" ("schoolId", "academicYearId", "asOfDate", "pupils")
SELECT y."schoolId", y.id, current_date, 1
FROM "AcademicYears" y
JOIN "Schools" s ON s.id = y."schoolId"
WHERE s.slug = 'rls-fixture-school' AND y.name = 'RLS Fixture Year'
ON CONFLICT ("schoolId") DO NOTHING;

INSERT INTO "TimplanStatements"
  ("schoolId", "publicationId", "academicYearId", "asOfDate", "studentId", stage, "subjectCode", "versionCode",
   "distributionPublished", "gradesFrom", "gradesTo", "nationalHours", "plannedHours", "outcomeHours", "projectedHours",
   status, "projectedStatus", complete)
SELECT p."schoolId", p.id, p."academicYearId", p."asOfDate", u.id, 'HOG', 'MA', 'SFS2023:945/B1', true, 7, 9, 400, 403, 100, 403,
       'UNRECORDED', 'UNRECORDED', false
FROM "TimplanStatementPublications" p
JOIN "Schools" s ON s.id = p."schoolId"
JOIN "Users" u ON u."authId" = '00000000-0000-4000-8000-000000000007'
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("publicationId", "studentId", stage, "subjectCode") DO NOTHING;

-- A tillgodoräknad dag in the SECOND school, its fixture class scoped and its
-- fixture subject named, so section 23's tenant half counts a credit that
-- exists over there. NOT EXISTS rather than ON CONFLICT: the table has no
-- natural key (a split day is two rows), on purpose.
INSERT INTO "TimplanCredits"
  ("schoolId", "academicYearId", date, minutes, "subjectId", "studentGroupId", name, "updatedAt")
SELECT y."schoolId", y.id, y."startDate" + 30, 300, sub.id, g.id, 'RLS fixture friluftsdag', now()
FROM "AcademicYears" y
JOIN "Schools" s ON s.id = y."schoolId"
JOIN "Subjects" sub ON sub."schoolId" = y."schoolId" AND sub.code = 'RLSFIX'
JOIN "StudentGroups" g ON g."academicYearId" = y.id AND g.name = 'RLS Fixture Class'
WHERE s.slug = 'rls-fixture-school' AND y.name = 'RLS Fixture Year'
  AND NOT EXISTS (
    SELECT 1 FROM "TimplanCredits" c WHERE c."schoolId" = y."schoolId" AND c.name = 'RLS fixture friluftsdag'
  );

-- A policy, a post and a behörighet in the SECOND school, for its fixture
-- teacher in its fixture year and subject, so the tenant half of section 7h
-- counts rows that exist over there rather than a table that happens to be
-- empty — the reason the room lock above exists for 7d. The post is the one
-- that matters: TeacherEmployments is the first table whose teacher arm is
-- narrower than the school, and a tenant predicate it lost would show here
-- before anything the API renders would notice.
INSERT INTO "StaffingPolicies" ("schoolId", "fullTimeTeachingMinutesPerWeek", "updatedAt")
SELECT s.id, 1080, now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("schoolId") DO NOTHING;

INSERT INTO "TeacherEmployments"
  ("schoolId", "userId", "academicYearId", "employmentPercent", "signature", "updatedAt")
SELECT u."schoolId", u.id, y.id, 80, 'RLS', now()
FROM "Users" u
JOIN "AcademicYears" y ON y."schoolId" = u."schoolId" AND y.name = 'RLS Fixture Year'
WHERE u."authId" = '00000000-0000-4000-8000-000000000001'
ON CONFLICT ("schoolId", "userId", "academicYearId") DO NOTHING;

-- A period of that post (20261022120000): section 91's tenant half counts
-- it, and school B's admin reads it and nothing of school A's.
INSERT INTO "TeacherEmploymentPeriods"
  ("schoolId", "employmentId", "userId", "academicYearId", "validFrom", "employmentPercent", "updatedAt")
SELECT e."schoolId", e.id, e."userId", e."academicYearId", y."startDate" + 14, 60, now()
FROM "TeacherEmployments" e
JOIN "Users" u ON u.id = e."userId"
JOIN "AcademicYears" y ON y.id = e."academicYearId" AND y.name = 'RLS Fixture Year'
WHERE u."authId" = '00000000-0000-4000-8000-000000000001'
  AND NOT EXISTS (SELECT 1 FROM "TeacherEmploymentPeriods" p WHERE p."employmentId" = e.id);

INSERT INTO "TeacherSubjectQualifications"
  ("schoolId", "userId", "subjectId", "minGradeLevel", "maxGradeLevel", kind, "updatedAt")
SELECT u."schoolId", u.id, sub.id, 1, 9, 'LEGITIMATION', now()
FROM "Users" u
JOIN "Subjects" sub ON sub."schoolId" = u."schoolId" AND sub.code = 'RLSFIX'
WHERE u."authId" = '00000000-0000-4000-8000-000000000001'
ON CONFLICT ("schoolId", "userId", "subjectId") DO NOTHING;

-- An uppdrag in the SECOND school with its fixed slot: the fixture teacher's
-- APT on Tuesdays, an UNAVAILABLE TEACHER constraint, and a duty linked to it
-- through a TeacherDutySlots row (20261017090000). Sections 17 and 40 need them. The duty is what the tenant half counts (school A's
-- admin, teacher and service principal see none of it; school B's admin sees
-- it), and the constraint is what an admin of school A points a duty of their
-- own at, stamped with their own school — the shape only the composite key
-- refuses, and which the link trigger must leave to that key rather than
-- answer about school B. AvailabilityConstraints has no unique key, so NOT
-- EXISTS on the reason keeps this idempotent.
INSERT INTO "AvailabilityConstraints"
  ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, reason, "updatedAt")
SELECT u."schoolId", 'TEACHER', u.id, 2, '15:00', '17:00', 'UNAVAILABLE', 'RLS fixture: APT', now()
FROM "Users" u
WHERE u."authId" = '00000000-0000-4000-8000-000000000001'
  AND NOT EXISTS (
    SELECT 1 FROM "AvailabilityConstraints" c
     WHERE c."schoolId" = u."schoolId" AND c.reason = 'RLS fixture: APT'
  );

INSERT INTO "TeacherDuties"
  ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt")
SELECT u."schoolId", u.id, y.id, 'APT_KONFERENS', 'RLS fixture APT', 120, now()
FROM "Users" u
JOIN "AcademicYears" y ON y."schoolId" = u."schoolId" AND y.name = 'RLS Fixture Year'
WHERE u."authId" = '00000000-0000-4000-8000-000000000001'
  AND NOT EXISTS (
    SELECT 1 FROM "TeacherDuties" d
     WHERE d."schoolId" = u."schoolId" AND d.label = 'RLS fixture APT'
  );

-- The link. A database at an older suite's fixtures already has it: the
-- one-time column it was written through was backfilled (20261017090000).
INSERT INTO "TeacherDutySlots" ("schoolId", "teacherDutyId", "availabilityConstraintId")
SELECT d."schoolId", d.id, c.id
FROM "TeacherDuties" d
JOIN "AvailabilityConstraints" c ON c."schoolId" = d."schoolId" AND c.reason = 'RLS fixture: APT'
WHERE d.label = 'RLS fixture APT'
  AND NOT EXISTS (
    SELECT 1 FROM "TeacherDutySlots" s
     WHERE s."schoolId" = d."schoolId" AND s."availabilityConstraintId" = c.id
  );

-- A SCHOOL_ADMIN in the SECOND school, and two local timplans there — a DRAFT
-- and a DECIDED one, each with an entry — so section 16 can ask both halves of
-- tenant isolation with rows that exist: school A's admin sees none of these,
-- and this admin, acting in their own school, sees these and none of A's. An
-- admin rather than the fixture teacher because admin_all is the widest arm on
-- the two tables; a tenant predicate it lost is the one that would leak most.
INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
SELECT s.id, 'rls-fixture-admin-b@example.invalid', 'Fixture', 'Admin B', 'SCHOOL_ADMIN',
       '00000000-0000-4000-8000-000000000006', true, now()
FROM "Schools" s
WHERE s.slug = 'rls-fixture-school'
  AND NOT EXISTS (
    SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000006'
  );

INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId", "updatedAt")
SELECT s.id, p.name, 'GRUNDSKOLA', v.id, now()
FROM "Schools" s
JOIN "NationalTimplanVersions" v ON v.code = 'SFS2023:945/B1'
CROSS JOIN (VALUES ('RLS Fixture Utkast'), ('RLS Fixture Beslutad')) AS p(name)
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("schoolId", name) DO NOTHING;

-- Entries go in while the plan is a draft — the entries trigger refuses them
-- once it is decided, so a re-run must not try (the BEFORE INSERT trigger
-- fires before ON CONFLICT can skip the row).
INSERT INTO "LocalTimplanEntries" ("schoolId", "localTimplanId", "subjectId", "gradeLevel", "minutesPerWeek")
SELECT p."schoolId", p.id, sub.id, 7, 120
FROM "LocalTimplans" p
JOIN "Schools" s ON s.id = p."schoolId"
JOIN "Subjects" sub ON sub."schoolId" = p."schoolId" AND sub.code = 'RLSFIX'
WHERE s.slug = 'rls-fixture-school' AND p.status = 'DRAFT'
ON CONFLICT ("localTimplanId", "subjectId", "gradeLevel") DO NOTHING;

UPDATE "LocalTimplans" p
   SET status = 'DECIDED', "decidedAt" = now(), "decidedByUserId" = u.id,
       "decisionNote" = 'RLS fixture: beslutad', "updatedAt" = now()
  FROM "Users" u
 WHERE u."authId" = '00000000-0000-4000-8000-000000000006'
   AND p."schoolId" = u."schoolId"
   AND p.name = 'RLS Fixture Beslutad'
   AND p.status = 'DRAFT';

-- The second school's year follows both of its plans: årskurs 7 the DECIDED
-- one, årskurs 8 the DRAFT. Section 18 asserts that school A sees neither
-- attachment and that school B's admin sees both; with nothing planted here
-- each half would pass while proving nothing. One of each status, for the
-- reason the plans above have one: a family arm that ignored the tenant would
-- show the decided one, an admin arm that ignored it would show both.
INSERT INTO "AcademicYearTimplans" ("schoolId", "academicYearId", "gradeLevel", "localTimplanId", "updatedAt")
SELECT p."schoolId", y.id, g.grade, p.id, now()
FROM "LocalTimplans" p
JOIN "Schools" s ON s.id = p."schoolId"
JOIN "AcademicYears" y ON y."schoolId" = p."schoolId" AND y.name = 'RLS Fixture Year'
JOIN (VALUES ('RLS Fixture Beslutad', 7), ('RLS Fixture Utkast', 8)) AS g(name, grade)
  ON g.name = p.name
WHERE s.slug = 'rls-fixture-school'
ON CONFLICT ("academicYearId", "gradeLevel") DO NOTHING;

-- What each school's lesson is made of, and the lessons themselves once they
-- exist. A view rather than a CTE because every statement below reads it
-- afresh, so the link rows find the lessons the statements before them
-- inserted. The weekly lesson sits on a Monday at 06:10, an hour no seeded or
-- generated timetable uses, and that is what it is recognised by.
--
-- Every ingredient is joined LEFT, so a school that lacks one still has a row
-- here and the check below can name what is missing.
CREATE OR REPLACE TEMP VIEW rls_fixture_lesson AS
SELECT s.id AS "schoolId", y.id AS year_id, sub.id AS subject_id, room.id AS room_id,
       home.id AS group_id, extra.id AS extra_group_id, teacher.id AS teacher_id,
       pupil.id AS pupil_id,
       y."startDate" + (8 - extract(isodow FROM y."startDate")::int) % 7 AS lesson_date,
       ml.id AS master_lesson_id, cl.id AS calendar_lesson_id
FROM "Schools" s
LEFT JOIN LATERAL (
  SELECT id, "startDate" FROM "AcademicYears"
  WHERE "schoolId" = s.id AND "isActive" ORDER BY "createdAt" LIMIT 1
) y ON true
LEFT JOIN LATERAL (
  SELECT id FROM "Subjects" WHERE "schoolId" = s.id ORDER BY code LIMIT 1
) sub ON true
LEFT JOIN LATERAL (
  SELECT id FROM "Rooms" WHERE "schoolId" = s.id ORDER BY name LIMIT 1
) room ON true
LEFT JOIN LATERAL (
  SELECT id FROM "StudentGroups"
  WHERE "schoolId" = s.id AND "academicYearId" = y.id AND kind = 'CLASS'
  ORDER BY name LIMIT 1
) home ON true
LEFT JOIN LATERAL (
  SELECT id FROM "StudentGroups"
  WHERE "schoolId" = s.id AND "academicYearId" = y.id AND kind = 'CLASS'
  ORDER BY name OFFSET 1 LIMIT 1
) extra ON true
LEFT JOIN LATERAL (
  SELECT id FROM "Users"
  WHERE "schoolId" = s.id AND role = 'TEACHER' AND "isActive" ORDER BY email LIMIT 1
) teacher ON true
LEFT JOIN LATERAL (
  SELECT id FROM "Users"
  WHERE "schoolId" = s.id AND role = 'STUDENT' AND "isActive" ORDER BY email LIMIT 1
) pupil ON true
LEFT JOIN LATERAL (
  SELECT id FROM "MasterLessons"
  WHERE "schoolId" = s.id AND "dayOfWeek" = 1 AND "startTime" = '06:10' LIMIT 1
) ml ON true
LEFT JOIN LATERAL (
  SELECT id FROM "CalendarLessons" WHERE "masterLessonId" = ml.id LIMIT 1
) cl ON true
WHERE s.slug = 'rls-fixture-school'
   OR s.id = (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school'
              ORDER BY "createdAt" LIMIT 1);

-- A school the view cannot build a lesson for would otherwise get none, and
-- section 3 would then report the service principal's zero there as a policy
-- that cannot read, which sends whoever reads the failure to the wrong file.
DO $$
DECLARE
  f       record;
  schools int;
  missing text;
BEGIN
  SELECT count(*) INTO schools FROM rls_fixture_lesson;
  IF schools <> 2 THEN
    RAISE EXCEPTION
      'rls-fixtures: found % school(s) for the lesson fixture, expected the seeded school and rls-fixture-school', schools;
  END IF;

  FOR f IN SELECT * FROM rls_fixture_lesson LOOP
    missing := concat_ws(', ',
      CASE WHEN f.year_id IS NULL THEN 'an active academic year' END,
      CASE WHEN f.subject_id IS NULL THEN 'a subject' END,
      CASE WHEN f.room_id IS NULL THEN 'a room' END,
      CASE WHEN f.extra_group_id IS NULL THEN 'two classes in its active year' END,
      CASE WHEN f.teacher_id IS NULL THEN 'an active teacher' END,
      CASE WHEN f.pupil_id IS NULL THEN 'an active pupil' END);
    IF missing <> '' THEN
      RAISE EXCEPTION
        'rls-fixtures: school % lacks %, so the lesson fixture cannot plant a lesson there',
        f."schoolId", missing;
    END IF;
  END LOOP;
END $$;

INSERT INTO "MasterLessons"
  ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId",
   "dayOfWeek", "startTime", "endTime", "updatedAt")
SELECT "schoolId", year_id, subject_id, group_id, teacher_id, room_id,
       1, '06:10', '06:50', now()
FROM rls_fixture_lesson
WHERE master_lesson_id IS NULL;

INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId")
SELECT "schoolId", master_lesson_id, extra_group_id FROM rls_fixture_lesson
ON CONFLICT ("masterLessonId", "studentGroupId") DO NOTHING;

INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId")
SELECT "schoolId", master_lesson_id, pupil_id FROM rls_fixture_lesson
ON CONFLICT ("masterLessonId", "studentId") DO NOTHING;

INSERT INTO "CalendarLessons"
  ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId",
   date, "startsAt", "endsAt", "updatedAt")
SELECT "schoolId", master_lesson_id, subject_id, group_id, room_id, lesson_date,
       (lesson_date + time '06:10') AT TIME ZONE 'Europe/Stockholm',
       (lesson_date + time '06:50') AT TIME ZONE 'Europe/Stockholm', now()
FROM rls_fixture_lesson
WHERE calendar_lesson_id IS NULL;

INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId")
SELECT "schoolId", calendar_lesson_id, teacher_id FROM rls_fixture_lesson
ON CONFLICT ("calendarLessonId", "teacherId") DO NOTHING;

INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId")
SELECT "schoolId", calendar_lesson_id, extra_group_id FROM rls_fixture_lesson
ON CONFLICT ("calendarLessonId", "studentGroupId") DO NOTHING;

INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId")
SELECT "schoolId", calendar_lesson_id, pupil_id FROM rls_fixture_lesson
ON CONFLICT ("calendarLessonId", "studentId") DO NOTHING;

-- There is no link row filed under one school and attached to the other's lessons
-- any more: until 20270115090000 every link table named its lesson by id alone,
-- so such a row could be written, and this fixture planted one of each kind to
-- prove that the service-principal policies answer by the row's own school. The
-- keys are now ("lessonId", "schoolId"), the database refuses the row, and
-- section 330 proves that it does; a policy can no longer be told from one that
-- asks the lesson's school.

-- An active key for the FIRST school, so the key-lookup assertions have
-- something to find, and a revoked one so revocation can be asserted.
INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", "createdAt")
SELECT id, 'rls-fixture-active',
       encode(sha256('rls-fixture-active-key'::bytea), 'hex'), now()
FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1
ON CONFLICT ("keyHash") DO NOTHING;

INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", "createdAt", "revokedAt")
SELECT id, 'rls-fixture-revoked',
       encode(sha256('rls-fixture-revoked-key'::bytea), 'hex'), now(), now()
FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1
ON CONFLICT ("keyHash") DO NOTHING;

-- A THIRD school for gallring (sections 80 to 89). Its own school, because a
-- purge deletes rows and sections 83 and 84 must count exactly what goes;
-- nothing of school A or B may move. It is planted afresh on every run: a
-- database that has it loses it and its rows first, so a change made here
-- reaches a database used before the change. (#222 took a lesson ON the
-- attendance cutoff out of this block; a database planted before it kept the
-- lesson, which a day later lay a day before the cutoff, and section 86
-- counted three rows due.) The read log's old row of this school, which
-- section 125 needs, is planted at the end of the block for the same reason.
-- Every date is relative to today in Europe/Stockholm and a month or more
-- from its cutoff, so the cutoffs below hold whenever the suite runs, a
-- midnight between these fixtures and the suite included. A row ON a cutoff
-- has no such margin: the lesson on the attendance cutoff is planted by
-- sections 83, 86 and 87 inside their own transactions, a year before their
-- own school day. Planted here, a Stockholm midnight before the suite would
-- leave it a day before the cutoff, and the night would take it.
--
--   ATTENDANCE       12 months   lessons 13 months ago (go) and 11 months ago
--                                (stays); the sections add one on the
--                                cutoff day (stays)
--   ABSENCE_REPORTS   6 months   reports 7 months ago (go), 5 months ago (stay)
--   LEAVE_REQUESTS   12 months   ended 13 months ago (goes); ended 11 months
--                                ago, and one that began 14 months ago but
--                                ended 11 months ago (stay)
--   NOTIFICATIONS    no decision a notice five years old (stays)
--   CHANGE_LOGS      24 months   schedule logs 25 and 23 months ago; the
--                                tjänst history of 2019/20 (goes) and of this
--                                läsår (stays); guardian unlinks 25 months
--                                and one month ago
--   ABSENCE_REASONS  12 months   absences ended 13 months ago (reason goes,
--                                cover stays) and 11 months ago (stays)
--   DEPARTED_PEOPLE  12 months   a pupil deactivated two years ago (goes),
--                                one deactivated a month ago (stays), a
--                                teacher two years ago with a tjänst only in
--                                2019/20 (goes) and one two years ago with a
--                                tjänst this läsår (held for SCB)
--
-- The decisions are dated two days back, past the 24-hour wait, with the
-- stamping trigger off for those inserts only; the history dates and the
-- deactivation dates likewise. Nothing else here goes past a trigger.
DO $$
DECLARE
  g uuid;
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  y_old uuid; y_prev uuid; y_cur uuid;
  grp uuid; sub uuid; reason uuid;
  admin uuid; teacher uuid; pupil uuid; guardian uuid;
  pupil_gone uuid; pupil_recent uuid; teacher_gone uuid; teacher_scb uuid;
  l_old uuid; l_new uuid;
  a_old uuid;
BEGIN
  DELETE FROM "Schools" WHERE slug = 'rls-gallring-school';
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Gallring School', 'rls-gallring-school', 'Europe/Stockholm', now())
  RETURNING id INTO g;

  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (g, 'Gallring 2019/20', '2019-08-01', '2020-06-30', false, now()) RETURNING id INTO y_old;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (g, 'Gallring förra', today - interval '15 months', today - interval '62 days', false, now()) RETURNING id INTO y_prev;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (g, 'Gallring i år', today - 30, today + 300, true, now()) RETURNING id INTO y_cur;

  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (g, 'Gallringsämne', 'GAL', now()) RETURNING id INTO sub;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (g, y_prev, 'G7A', now()) RETURNING id INTO grp;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (g, 'gallring-admin@example.invalid', 'Gallring', 'Admin', 'SCHOOL_ADMIN', '00000000-0000-4000-8000-000000000081', true, now())
    RETURNING id INTO admin;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (g, 'gallring-teacher@example.invalid', 'Gallring', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000082', true, now())
    RETURNING id INTO teacher;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (g, 'gallring-pupil@example.invalid', 'Gallring', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000083', true, now())
    RETURNING id INTO pupil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (g, 'gallring-guardian@example.invalid', 'Gallring', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000000084', true, now())
    RETURNING id INTO guardian;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "invitedAt", "phone", "ss12000Id", "updatedAt") VALUES
    (g, 'gallring-gone@example.invalid', 'Slutad', 'Elevsson', 'STUDENT', '00000000-0000-4000-8000-000000000085', false, now(), '070-0000000', NULL, now())
    RETURNING id INTO pupil_gone;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (g, 'gallring-recent@example.invalid', 'Nyss', 'Slutad', 'STUDENT', '00000000-0000-4000-8000-000000000086', false, now())
    RETURNING id INTO pupil_recent;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (g, 'gallring-teacher-gone@example.invalid', 'Gammal', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000087', true, now())
    RETURNING id INTO teacher_gone;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (g, 'gallring-teacher-scb@example.invalid', 'Höstens', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000088', true, now())
    RETURNING id INTO teacher_scb;

  -- Tjänster: 2019/20 for the teacher and the departed teacher (whose
  -- signature and note pseudonymisation clears), this läsår for the teacher
  -- and the one SCB holds. Written while both are active; the log trigger
  -- versions each.
  INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", signature, note, "updatedAt") VALUES
    (g, teacher, y_old, 100, 'GLÄ', NULL, now()),
    (g, teacher_gone, y_old, 80, 'GAL', 'Gallring: anteckning', now()),
    (g, teacher, y_cur, 100, 'GLÄ', NULL, now()),
    (g, teacher_scb, y_cur, 50, 'HÖL', NULL, now());
  UPDATE "Users" SET "isActive" = false, "updatedAt" = now() WHERE id IN (teacher_gone, teacher_scb);

  -- An SS12000 id for the departed pupil, written as the school's admin, the
  -- only writer the guard allows: pseudonymisation must clear it.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-000000000081')::text, true);
  UPDATE "Users" SET "ss12000Id" = gen_random_uuid() WHERE id = pupil_gone;
  PERFORM set_config('request.jwt.claims', '', true);

  ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update";
  UPDATE "Users" SET "deactivatedAt" = now() - interval '2 years' WHERE id IN (pupil_gone, teacher_gone, teacher_scb);
  UPDATE "Users" SET "deactivatedAt" = now() - interval '1 month' WHERE id = pupil_recent;
  ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update";

  -- The departed pupil's guardian link, device, opt-out and own notice.
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (g, guardian, pupil_gone), (g, guardian, pupil);
  INSERT INTO "DevicePushTokens" ("schoolId", "userId", token, platform) VALUES (g, pupil_gone, 'ExponentPushToken[gallringgone01]', 'IOS');
  INSERT INTO "NotificationOptOuts" ("userId", "schoolId", type) VALUES (pupil_gone, g, 'SCHEDULE_CHANGED');
  INSERT INTO "Notifications" ("schoolId", "userId", type, "createdAt") VALUES (g, pupil_gone, 'SCHEDULE_CHANGED', now());
  -- NOTIFICATIONS has no decision: this one is five years old and stays.
  INSERT INTO "Notifications" ("schoolId", "userId", type, "createdAt") VALUES (g, pupil, 'SCHEDULE_CHANGED', now() - interval '5 years');

  -- Lessons and attendance.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (g, sub, grp, today - interval '13 months', (today - interval '13 months')::date + time '06:10', (today - interval '13 months')::date + time '06:50', now())
  RETURNING id INTO l_old;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (g, sub, grp, today - interval '11 months', (today - interval '11 months')::date + time '06:10', (today - interval '11 months')::date + time '06:50', now())
  RETURNING id INTO l_new;
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES
    (g, l_old, pupil, 'PRESENT', now()), (g, l_old, pupil_gone, 'ABSENT', now()),
    (g, l_new, pupil, 'PRESENT', now());

  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES
    (g, pupil, guardian, today - interval '7 months'), (g, pupil, guardian, today - interval '5 months');

  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES
    (g, pupil, guardian, today - interval '14 months', today - interval '13 months', 'Gallring: gammal'),
    (g, pupil, guardian, today - interval '14 months', today - interval '11 months', 'Gallring: lång'),
    (g, pupil, guardian, today - interval '11 months', today - interval '11 months', 'Gallring: ny');

  INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt") VALUES
    (g, y_prev, 'UPDATE', now() - interval '25 months'), (g, y_prev, 'UPDATE', now() - interval '23 months');

  ALTER TABLE "GuardianStudentHistory" DISABLE TRIGGER "GuardianStudentHistory_written_by_trigger";
  INSERT INTO "GuardianStudentHistory" ("schoolId", "guardianId", "studentId", origin, "linkedAt", "unlinkedAt") VALUES
    (g, guardian, pupil, 'MANUAL', now() - interval '30 months', now() - interval '25 months'),
    (g, guardian, pupil, 'MANUAL', now() - interval '3 months', now() - interval '1 month');
  ALTER TABLE "GuardianStudentHistory" ENABLE TRIGGER "GuardianStudentHistory_written_by_trigger";

  INSERT INTO "TeacherAbsenceReasons" ("schoolId", builtin) VALUES (g, 'SICK') RETURNING id INTO reason;
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "reasonId") VALUES
    (g, teacher, now() - interval '13 months' - interval '2 days', now() - interval '13 months', reason)
    RETURNING id INTO a_old;
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "reasonId") VALUES
    (g, teacher, now() - interval '11 months' - interval '2 days', now() - interval '11 months', reason);
  INSERT INTO "TeacherAbsenceCovers" ("schoolId", "absenceId", "calendarLessonId", "absentTeacherId", decision) VALUES
    (g, a_old, l_old, teacher, 'CANCELLED');

  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt") VALUES
    (g, 'ATTENDANCE', 'PURGE_AFTER', 12, 'DHP 1.2', admin, now() - interval '2 days'),
    (g, 'ABSENCE_REPORTS', 'PURGE_AFTER', 6, NULL, admin, now() - interval '2 days'),
    (g, 'LEAVE_REQUESTS', 'PURGE_AFTER', 12, NULL, admin, now() - interval '2 days'),
    (g, 'CHANGE_LOGS', 'PURGE_AFTER', 24, NULL, admin, now() - interval '2 days'),
    (g, 'ABSENCE_REASONS', 'PURGE_AFTER', 12, NULL, admin, now() - interval '2 days'),
    (g, 'DEPARTED_PEOPLE', 'PURGE_AFTER', 12, NULL, admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";

  -- The school has decided nothing for ACCESS_LOG: this read-log row, five
  -- years old, is one no other school's purge may take (section 125).
  INSERT INTO "PersonalDataAccess" ("schoolId", "at", "actorId", "actorRole", channel, kind, "subjectIds", "readSize")
  VALUES (g, now() - interval '5 years', admin, 'SCHOOL_ADMIN', 'WEB', 'PEOPLE', ARRAY[pupil], 1);
END $$;

-- Old rows of every kind in the SECOND school, which has decided nothing:
-- sections 83 and 86 run the gallring school's night and assert that none of
-- these moves. Without them a purge that forgot its school would pass, since
-- the seeded school has nothing that old. Planted once.
DO $$
DECLARE
  b uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school');
  teacher uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000001');
  pupil uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000002');
  y uuid; grp uuid; sub uuid; lesson uuid; reason uuid; gone uuid;
BEGIN
  IF b IS NULL OR teacher IS NULL OR pupil IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the second school lacks its teacher or pupil for the old rows';
  END IF;
  IF EXISTS (SELECT 1 FROM "AcademicYears" WHERE "schoolId" = b AND name = 'RLS Fixture 2019/20') THEN
    RETURN;
  END IF;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (b, 'RLS Fixture 2019/20', '2019-08-01', '2020-06-30', false, now()) RETURNING id INTO y;
  SELECT id INTO sub FROM "Subjects" WHERE "schoolId" = b ORDER BY code LIMIT 1;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (b, y, 'RLS 2019', now()) RETURNING id INTO grp;
  INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt")
  VALUES (b, teacher, y, 100, now());
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (b, sub, grp, '2020-01-15', '2020-01-15 07:10+00', '2020-01-15 07:50+00', now()) RETURNING id INTO lesson;
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (b, lesson, pupil, 'ABSENT', now());
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES (b, pupil, pupil, '2020-01-15');
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (b, pupil, pupil, '2020-01-10', '2020-01-12', 'RLS fixture: gammal ledighet');
  INSERT INTO "Notifications" ("schoolId", "userId", type, "createdAt") VALUES (b, pupil, 'SCHEDULE_CHANGED', '2020-01-15');
  INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt") VALUES (b, y, 'UPDATE', '2020-01-01');
  ALTER TABLE "GuardianStudentHistory" DISABLE TRIGGER "GuardianStudentHistory_written_by_trigger";
  INSERT INTO "GuardianStudentHistory" ("schoolId", "guardianId", "studentId", origin, "linkedAt", "unlinkedAt")
  VALUES (b, teacher, pupil, 'MANUAL', '2019-09-01', '2020-01-01');
  ALTER TABLE "GuardianStudentHistory" ENABLE TRIGGER "GuardianStudentHistory_written_by_trigger";
  INSERT INTO "TeacherAbsenceReasons" ("schoolId", builtin) VALUES (b, 'SICK') RETURNING id INTO reason;
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "reasonId")
  VALUES (b, teacher, '2020-01-13 07:00+00', '2020-01-14 16:00+00', reason);
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (b, 'rls-fixture-gone@example.invalid', 'Fixture', 'Gone', 'STUDENT', '00000000-0000-4000-8000-000000000089', false, now())
  RETURNING id INTO gone;
  ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update";
  UPDATE "Users" SET "deactivatedAt" = '2020-01-01' WHERE id = gone;
  ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update";
END $$;

-- The SECOND school's sign-in method (20261020090000): Entra ID, SSO-only for
-- staff, on a domain of its own and on one it shares. Sections 70 and 74 ask
-- whether school A's admin sees or changes it and what /login's lookup makes
-- of a domain two schools name; with nothing planted over there both pass
-- while proving nothing.
INSERT INTO "SchoolSignInMethods" ("schoolId", provider, domains, "entraTenantId", "ssoOnlyForStaff", "updatedAt")
SELECT id, 'azure', ARRAY['rls-fixture-b.example', 'rls-delad.example'],
       '7b0c2a9e-3c1d-4e5f-8a6b-0c1d2e3f4a5b', true, now()
FROM "Schools" WHERE slug = 'rls-fixture-school'
ON CONFLICT ("schoolId") DO NOTHING;

-- The läslogg's school (20261026091000, sections 120–127): an admin (121),
-- two teachers (122, 126), two pupils of one class (123, 124), the
-- guardian of the first (125), a teaching group of the first with a lesson,
-- marks, a report and a request for the first, and an integration key.
--
-- The read log as it stood before the suite: the teacher 122 read pupil
-- 123's roster 13 and 11 months ago, and ACCESS_LOG is to be kept 12
-- months, decided two days ago (section 125 gallrar the first). The
-- GALLRING school, which has decided nothing for ACCESS_LOG, has a log row
-- five years old that no other school's purge may take; it is planted with
-- that school, above. The rows section 121 measures the quarter-hour
-- against are planted fresh on every run, below.
DO $$
DECLARE
  l uuid;
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  y uuid; home uuid; tg uuid; sub uuid; lesson uuid;
  admin uuid; t122 uuid; t126 uuid; p123 uuid; p124 uuid; g125 uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-laslogg-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Läslogg School', 'rls-laslogg-school', 'Europe/Stockholm', now())
  RETURNING id INTO l;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (l, 'Läslogg i år', today - 30, today + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (l, 'Läsloggsämne', 'LÄS', now()) RETURNING id INTO sub;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (l, y, 'L7A', now()) RETURNING id INTO home;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (l, y, 'L7 Ma-nivå', now()) RETURNING id INTO tg;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'laslogg-admin@example.invalid', 'Läslogg', 'Admin', 'SCHOOL_ADMIN', '00000000-0000-4000-8000-000000000121', true, now())
    RETURNING id INTO admin;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'laslogg-teacher@example.invalid', 'Läslogg', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000122', true, now())
    RETURNING id INTO t122;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (l, 'laslogg-pupil@example.invalid', 'Läslogg', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000123', true, home, now())
    RETURNING id INTO p123;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (l, 'laslogg-pupil2@example.invalid', 'Läslogg', 'Klasskamrat', 'STUDENT', '00000000-0000-4000-8000-000000000124', true, home, now())
    RETURNING id INTO p124;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'laslogg-guardian@example.invalid', 'Läslogg', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000000125', true, now())
    RETURNING id INTO g125;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'laslogg-teacher2@example.invalid', 'Läslogg', 'Kollega', 'TEACHER', '00000000-0000-4000-8000-000000000126', true, now())
    RETURNING id INTO t126;

  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (l, g125, p123);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (l, tg, p123);
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (l, sub, tg, today, today + time '07:10', today + time '07:50', now()) RETURNING id INTO lesson;
  INSERT INTO "CalendarLessonTeachers" ("calendarLessonId", "teacherId", "schoolId") VALUES (lesson, t122, l);
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt")
  VALUES (l, lesson, p123, 'PRESENT', now());
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, note)
  VALUES (l, p123, g125, today + 1, 'Läslogg: tandläkare');
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (l, p123, g125, today + 10, today + 12, 'Läslogg: resa');
  INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", "createdAt")
  VALUES (l, 'Läslogg-nyckel', md5('rls-laslogg-key') || md5('rls-laslogg-key-2'), now());

  INSERT INTO "PersonalDataAccess" ("schoolId", "at", "actorId", "actorRole", channel, kind, "subjectIds", "readSize") VALUES
    (l, now() - interval '13 months', t122, 'TEACHER', 'APP', 'ROSTER', ARRAY[p123], 1),
    (l, now() - interval '11 months', t122, 'TEACHER', 'APP', 'ROSTER', ARRAY[p123], 1);

  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (l, 'ACCESS_LOG', 'PURGE_AFTER', 12, 'DHP 9.1', admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
END $$;

-- The quarter-hour of section 121, on EVERY run: the teacher 126 read pupil
-- 124's roster ten minutes ago and its attendance twenty minutes ago.
-- Planted once with the school they would age past the window between two
-- runs on one database, and the suite would fail for the clock's sake. The
-- log is append-only to its owner too, so the earlier run's rows go the one
-- way the trigger allows: app.gallring set to the school, no principal.
DO $$
DECLARE
  l uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-laslogg-school');
  t126 uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000126');
  p124 uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000124');
BEGIN
  PERFORM set_config('app.gallring', l::text, true);
  DELETE FROM "PersonalDataAccess" WHERE "schoolId" = l AND "actorId" = t126;
  PERFORM set_config('app.gallring', '', true);
  INSERT INTO "PersonalDataAccess" ("schoolId", "at", "actorId", "actorRole", channel, kind, "subjectIds", "readSize") VALUES
    (l, now() - interval '10 minutes', t126, 'TEACHER', 'WEB', 'ROSTER', ARRAY[p124], 1),
    (l, now() - interval '20 minutes', t126, 'TEACHER', 'WEB', 'ATTENDANCE', ARRAY[p124], 1);
END $$;

-- The läslogg school's staff and timplan rows (20261028090000, sections 128
-- and 129): a post, an uppdrag and an absence for each teacher (122 and
-- 126), a time for 122's uppdrag and a cover of 122's absence on 122's
-- lesson, a published statement for both pupils, and an SS12000 run with
-- one change about pupil 123. The posts' and uppdrag's history is the log
-- trigger's; the class history is the class trigger's, from the pupils'
-- home class. Planted once.
DO $$
DECLARE
  l uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-laslogg-school');
  t122 uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000122');
  t126 uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000126');
  p123 uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000123');
  p124 uuid := (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000124');
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  y uuid; lesson uuid; slot uuid; duty uuid; absence uuid; pub uuid; src uuid; run uuid;
BEGIN
  IF l IS NULL OR t122 IS NULL OR t126 IS NULL OR p123 IS NULL OR p124 IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the läslogg school lacks its teachers or pupils for the staff rows';
  END IF;
  IF EXISTS (SELECT 1 FROM "TeacherEmployments" WHERE "schoolId" = l) THEN
    RETURN;
  END IF;
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = l;
  SELECT c.id INTO lesson FROM "CalendarLessons" c
    JOIN "CalendarLessonTeachers" t ON t."calendarLessonId" = c.id AND t."teacherId" = t122
   WHERE c."schoolId" = l;

  INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", note, "updatedAt") VALUES
    (l, t122, y, 100, NULL, now()),
    (l, t126, y, 80, 'Läslogg: tjänstledig på fredagar', now());

  INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, reason, "updatedAt")
  VALUES (l, 'TEACHER', t122, 2, '15:00', '17:00', 'UNAVAILABLE', 'Läslogg: APT', now()) RETURNING id INTO slot;
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt")
  VALUES (l, t122, y, 'APT_KONFERENS', 'Läslogg APT', 120, now()) RETURNING id INTO duty;
  INSERT INTO "TeacherDutySlots" ("schoolId", "teacherDutyId", "availabilityConstraintId") VALUES (l, duty, slot);
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt")
  VALUES (l, t126, y, 'APT_KONFERENS', 'Läslogg APT', 120, now());

  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
  VALUES (l, t122, today::timestamptz, today::timestamptz + interval '1 day') RETURNING id INTO absence;
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
  VALUES (l, t126, today::timestamptz + interval '2 days', today::timestamptz + interval '3 days');
  INSERT INTO "TeacherAbsenceCovers" ("schoolId", "absenceId", "calendarLessonId", "absentTeacherId", decision)
  VALUES (l, absence, lesson, t122, 'CANCELLED');

  INSERT INTO "TimplanStatementPublications" ("schoolId", "academicYearId", "asOfDate", "pupils")
  VALUES (l, y, today, 2) RETURNING id INTO pub;
  INSERT INTO "TimplanStatements"
    ("schoolId", "publicationId", "academicYearId", "asOfDate", "studentId", stage, "subjectCode", "versionCode",
     "distributionPublished", "gradesFrom", "gradesTo", "nationalHours", "plannedHours", "outcomeHours", "projectedHours",
     status, "projectedStatus", complete)
  SELECT l, pub, y, today, pupil, 'HOG', 'MA', 'SFS2023:945/B1', true, 7, 9, 400, 403, 100, 403, 'UNRECORDED', 'UNRECORDED', false
    FROM unnest(ARRAY[p123, p124]) pupil;

  INSERT INTO "Ss12000Sources" ("schoolId", name, "baseUrl", "authKind", "tokenUrl", "clientId", "organisationIds")
  VALUES (l, 'Läslogg', 'https://api.ist.example/ss12000v2-api/source/SE00100/v2.0', 'OAUTH2_CLIENT_CREDENTIALS',
          'https://skolid.example/connect/token', 'laslogg', ARRAY['aaaaaaaa-0000-4000-8000-000000000128']::uuid[])
  RETURNING id INTO src;
  INSERT INTO "Ss12000SyncRuns" ("schoolId", "sourceId", "trigger", "mode") VALUES (l, src, 'MANUAL', 'FULL') RETURNING id INTO run;
  INSERT INTO "Ss12000SyncChanges" ("runId", "schoolId", seq, entity, op, "externalId", "localId", "before", "after", selected)
  VALUES (run, l, 0, 'PERSON', 'UPDATE', 'bbbbbbbb-0000-4000-8000-000000000128', p123,
          '{"lastName": "Elev"}', '{"lastName": "Elevsdotter"}', true);
  UPDATE "Ss12000SyncRuns" SET status = 'DIFF_READY', "basisHash" = repeat('c', 64), "fetchedAt" = now() WHERE id = run;
END $$;

-- Mentorns ledighetsbeslut (20261023091000, RLS sections 95–99): a school of
-- its own, with fixed dates in läsår 2095/96 so no section depends on today.
-- 9A has two mentors, Anna for the whole year and Bertil until the jullov;
-- 9B has Cecilia; 9C's only mentor, Erik, has left (inactive), so 9C's pupils
-- have no mentor. David holds no mentorskap. The guardian's children are Ella
-- (9A) and Frida (9C); Gustav (9B) signs in himself. Sportlov is v.8, the
-- jullov runs 2095-12-21 to 2096-01-06, and åk 9 has prao in v.10. No
-- delegation is recorded: the sections record their own and roll it back.
-- Planted once.
DO $$
DECLARE
  l uuid; y uuid; g9a uuid; g9b uuid; g9c uuid;
  admin uuid; anna uuid; bertil uuid; cecilia uuid; erik uuid; guardian uuid; ella uuid; frida uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-ledighet') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('RLS Ledighet', 'rls-ledighet', 'Europe/Stockholm', now())
  RETURNING id INTO l;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (l, 'Ledighet 2095/96', '2095-08-15', '2096-06-12', false, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (l, y, '9A', 9, now()) RETURNING id INTO g9a;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (l, y, '9B', 9, now()) RETURNING id INTO g9b;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (l, y, '9C', 9, now()) RETURNING id INTO g9c;
  INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "updatedAt") VALUES
    (l, y, 'Jullov', '2095-12-21', '2096-01-06', now()),
    (l, y, 'Sportlov', '2096-02-20', '2096-02-24', now());
  INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "minGradeLevel", "maxGradeLevel", "updatedAt") VALUES
    (l, y, 'Prao åk 9', '2096-03-05', '2096-03-09', 9, 9, now());

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'ledighet-rektor@example.invalid', 'Rut', 'Rektor', 'SCHOOL_ADMIN', '00000000-0000-4000-8000-000000000950', true, now())
    RETURNING id INTO admin;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'ledighet-anna@example.invalid', 'Anna', 'Mentor', 'TEACHER', '00000000-0000-4000-8000-000000000951', true, now())
    RETURNING id INTO anna;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'ledighet-bertil@example.invalid', 'Bertil', 'Mentor', 'TEACHER', '00000000-0000-4000-8000-000000000952', true, now())
    RETURNING id INTO bertil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'ledighet-cecilia@example.invalid', 'Cecilia', 'Mentor', 'TEACHER', '00000000-0000-4000-8000-000000000953', true, now())
    RETURNING id INTO cecilia;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'ledighet-david@example.invalid', 'David', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000954', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'ledighet-erik@example.invalid', 'Erik', 'Slutad', 'TEACHER', '00000000-0000-4000-8000-000000000959', true, now())
    RETURNING id INTO erik;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (l, 'ledighet-guardian@example.invalid', 'Vera', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000000955', true, now())
    RETURNING id INTO guardian;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (l, 'ledighet-ella@example.invalid', 'Ella', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000956', true, g9a, now())
    RETURNING id INTO ella;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (l, 'ledighet-gustav@example.invalid', 'Gustav', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000957', true, g9b, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (l, 'ledighet-frida@example.invalid', 'Frida', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000958', true, g9c, now())
    RETURNING id INTO frida;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (l, guardian, ella), (l, guardian, frida);

  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "validTo", "updatedAt") VALUES
    (l, anna, y, 'MENTORSKAP', 'Mentor 9A', 60, g9a, NULL, now()),
    (l, bertil, y, 'MENTORSKAP', 'Mentor 9A', 60, g9a, '2095-12-20', now()),
    (l, cecilia, y, 'MENTORSKAP', 'Mentor 9B', 60, g9b, NULL, now()),
    (l, erik, y, 'MENTORSKAP', 'Mentor 9C', 60, g9c, NULL, now());
  UPDATE "Users" SET "isActive" = false, "updatedAt" = now() WHERE id = erik;

  -- Gustav files for himself, so he is of age (20270402090000): the pupil's arm asks that he is (section 98).
  INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom")
  SELECT u.id, u."schoolId", DATE '2020-01-01' FROM "Users" u WHERE u."authId" = '00000000-0000-4000-8000-000000000957';

  -- Gustav's own request, filed in this earlier transaction while the
  -- school delegated nothing, so its trigger told nobody: section 98 asserts
  -- that the staff catch-up tells its mentor once.
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  SELECT l, u.id, u.id, '2096-01-23', '2096-01-23', 'rls fixture tidigare'
    FROM "Users" u WHERE u."authId" = '00000000-0000-4000-8000-000000000957';
END $$;

-- Skolenheter (sections 130–133, 20261031090000). Two schools: one with no
-- unit yet (its admin creates them inside the sections' transactions) and a
-- source choosing one skolenhet, and one already split into F–6 and 7–9,
-- committed, so a class's årskurs can be moved under it.
DO $$
DECLARE
  today date := current_date;
  s1 uuid;
  s2 uuid;
  y uuid;
  klass uuid;
  pupil uuid;
  guardian uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-skolenheter-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Skolenheter', 'rls-skolenheter-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Skolenheter i år', today - 30, today + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'SE7A', 7, now()) RETURNING id INTO klass;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (s1, 'skolenheter-admin@example.invalid', 'Skolenhet', 'Admin', 'SCHOOL_ADMIN', '00000000-0000-4000-8000-000000000130', true, now()),
    (s1, 'skolenheter-teacher@example.invalid', 'Skolenhet', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000131', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'skolenheter-pupil@example.invalid', 'Skolenhet', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000132', true, klass, now())
  RETURNING id INTO pupil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'skolenheter-guardian@example.invalid', 'Skolenhet', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000000133', true, now())
  RETURNING id INTO guardian;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, guardian, pupil);
  INSERT INTO "Ss12000Sources" ("schoolId", name, "baseUrl", "authKind", "tokenUrl", "clientId", "organisationIds")
  VALUES (s1, 'Skolenheter', 'https://api.ist.example/ss12000v2-api/source/SE00130/v2.0', 'OAUTH2_CLIENT_CREDENTIALS',
          'https://skolid.example/connect/token', 'skolenheter', ARRAY['aaaaaaaa-0000-4000-8000-000000000130']::uuid[]);

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Skolenheter delad', 'rls-skolenheter-delad', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Delad i år', today - 30, today + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y, 'SD6A', 6, now()) RETURNING id INTO klass;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'skolenheter-delad-admin@example.invalid', 'Delad', 'Admin', 'SCHOOL_ADMIN', '00000000-0000-4000-8000-000000000134', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s2, 'skolenheter-delad-pupil@example.invalid', 'Delad', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000135', true, klass, now());
  INSERT INTO "SchoolUnits" ("schoolId", name, code, "schoolTypes", "gradeFrom", "gradeTo") VALUES
    (s2, 'Delad F–6', '31313131', '{FKLASS,GR}', 0, 6),
    (s2, 'Delad 7–9', '32323232', '{GR}', 7, 9);
END $$;

-- Skolområden och restid (20261124090000), sections 180–183: a school with
-- two sites, a room on each, the minutes between them, and every role; and
-- another school with a site of its own that nothing here may reach.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  klass uuid;
  pupil uuid;
  guardian uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-skolomraden-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Skolområden', 'rls-skolomraden-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Skolområden i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'SO7A', 7, now()) RETURNING id INTO klass;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'skolomraden-admin@example.invalid', 'Skolområde', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001240', true, now()),
    (s1, 'skolomraden-exp@example.invalid', 'Skolområde', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-000000001244', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'skolomraden-teacher@example.invalid', 'Skolområde', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000001241', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'skolomraden-pupil@example.invalid', 'Skolområde', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000001242', true, klass, now())
  RETURNING id INTO pupil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'skolomraden-guardian@example.invalid', 'Skolområde', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000001243', true, now())
  RETURNING id INTO guardian;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, guardian, pupil);
  INSERT INTO "Sites" ("schoolId", name) VALUES (s1, 'SO Norra'), (s1, 'SO Södra');
  INSERT INTO "SiteTravelTimes" ("schoolId", "siteAId", "siteBId", minutes)
  SELECT s1, least(a.id, b.id), greatest(a.id, b.id), 15
    FROM "Sites" a, "Sites" b WHERE a."schoolId" = s1 AND b."schoolId" = s1 AND a.name = 'SO Norra' AND b.name = 'SO Södra';
  INSERT INTO "Rooms" ("schoolId", name, "siteId", "updatedAt")
  SELECT s1, 'SO ' || x.name, x.id, now() FROM "Sites" x WHERE x."schoolId" = s1;

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Skolområden annan', 'rls-skolomraden-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'skolomraden-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001245', true, now());
  INSERT INTO "Sites" ("schoolId", name) VALUES (s2, 'Annan Norra'), (s2, 'Annan Södra');
  INSERT INTO "SiteTravelTimes" ("schoolId", "siteAId", "siteBId", minutes)
  SELECT s2, least(a.id, b.id), greatest(a.id, b.id), 20
    FROM "Sites" a, "Sites" b WHERE a."schoolId" = s2 AND b."schoolId" = s2 AND a.name = 'Annan Norra' AND b.name = 'Annan Södra';
  INSERT INTO "Rooms" ("schoolId", name, "siteId", "updatedAt")
  SELECT s2, 'Annan rum', id, now() FROM "Sites" WHERE "schoolId" = s2 AND name = 'Annan Norra';
END $$;

-- The role × table matrix's school (Roller i skolan, 20261110100000): one row
-- in every table an administrator's arm reaches, and one administrator of
-- each profile. Section 116 runs every profile against every table here; no
-- other section looks at this school, so nothing planted here moves theirs.
-- Planted as the owner, so row security does not apply and the triggers that
-- answer only for a signed-in person let the rows through.
DO $$
DECLARE
  m uuid;
  yr uuid;
  subj uuid;
  rtype uuid;
  room uuid;
  grp uuid;
  tgrp uuid;
  admin_full uuid;
  teacher uuid;
  pupil uuid;
  pupil2 uuid;
  guardian uuid;
  ml uuid;
  cl uuid;
  cl2 uuid;
  plan uuid;
  ntv uuid;
  absence uuid;
  reason uuid;
  batch uuid;
  credit uuid;
  pref uuid;
  pub uuid;
  tpub uuid;
  src uuid;
  run uuid;
  ikey uuid;
  sub uuid;
  ac uuid;
  duty uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-roller-school') THEN
    RETURN;
  END IF;

  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS Roller', 'rls-roller-school', now()) RETURNING id INTO m;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (m, 'Roller 2030/31', '2030-08-15', '2031-06-15', true, now()) RETURNING id INTO yr;
  INSERT INTO "RoomTypes" ("schoolId", name) VALUES (m, 'Roller sal') RETURNING id INTO rtype;
  INSERT INTO "Rooms" ("schoolId", name, "roomTypeId", "updatedAt") VALUES (m, 'Roller 1', rtype, now()) RETURNING id INTO room;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (m, 'Roller ämne', 'RLSR', now()) RETURNING id INTO subj;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (m, yr, 'Roller 7A', 7, now()) RETURNING id INTO grp;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (m, yr, 'Roller Spanska', 7, 'TEACHING_GROUP', now()) RETURNING id INTO tgrp;

  -- One administrator of each profile; two with HR-läs. The log trigger
  -- gives each a UserRoleChanges row, which is that table's row here. The
  -- läsare are planted in the block after this one.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "hrRead", "authId", "isActive", "updatedAt")
  VALUES
    (m, 'roller-full@example.invalid',    'Roller', 'Full',          'SCHOOL_ADMIN', 'FULL',          false, '00000000-0000-4000-8000-000000000105', true, now()),
    (m, 'roller-rektor@example.invalid',  'Roller', 'Rektor',        'SCHOOL_ADMIN', 'REKTOR',        false, '00000000-0000-4000-8000-000000000106', true, now()),
    (m, 'roller-schema@example.invalid',  'Roller', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', false, '00000000-0000-4000-8000-000000000107', true, now()),
    (m, 'roller-exp@example.invalid',     'Roller', 'Expedition',    'SCHOOL_ADMIN', 'EXPEDITION',    false, '00000000-0000-4000-8000-000000000108', true, now()),
    (m, 'roller-schema-hr@example.invalid','Roller', 'Schema HR',    'SCHOOL_ADMIN', 'SCHEMALAGGARE', true,  '00000000-0000-4000-8000-000000000109', true, now()),
    (m, 'roller-exp-hr@example.invalid',  'Roller', 'Expedition HR', 'SCHOOL_ADMIN', 'EXPEDITION',    true,  '00000000-0000-4000-8000-000000000110', true, now());
  SELECT id INTO admin_full FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (m, 'roller-teacher@example.invalid', 'Roller', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000111', true, now())
  RETURNING id INTO teacher;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (m, 'roller-pupil@example.invalid', 'Roller', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000112', true, grp, now())
  RETURNING id INTO pupil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (m, 'roller-pupil2@example.invalid', 'Roller', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-000000000114', true, grp, now())
  RETURNING id INTO pupil2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (m, 'roller-guardian@example.invalid', 'Roller', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000000113', true, now())
  RETURNING id INTO guardian;

  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (m, guardian, pupil);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (m, tgrp, pupil);

  -- Planering.
  SELECT id INTO ntv FROM "NationalTimplanVersions" WHERE "schoolForm" = 'GRUNDSKOLA' ORDER BY id LIMIT 1;
  INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId", "updatedAt")
  VALUES (m, 'Roller timplan', 'GRUNDSKOLA', ntv, now()) RETURNING id INTO plan;
  INSERT INTO "LocalTimplanEntries" ("schoolId", "localTimplanId", "subjectId", "gradeLevel", "minutesPerWeek")
  VALUES (m, plan, subj, 7, 60);
  INSERT INTO "AcademicYearTimplans" ("schoolId", "academicYearId", "gradeLevel", "localTimplanId", "updatedAt")
  VALUES (m, yr, 7, plan, now());
  INSERT INTO "TimplanCredits" ("schoolId", "academicYearId", date, minutes, name, "updatedAt")
  VALUES (m, yr, '2030-09-10', 60, 'Roller friluftsdag', now()) RETURNING id INTO credit;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "updatedAt")
  VALUES (m, yr, subj, grp, teacher, 1, now());
  INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (m, 'TEACHER', teacher, 1, '08:00', '09:00', now()) RETURNING id INTO ac;
  INSERT INTO "SchoolBreaks" ("schoolId", "academicYearId", name, "startDate", "endDate", "updatedAt")
  VALUES (m, yr, 'Roller lov', '2030-10-28', '2030-11-01', now());
  INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "startTime", "endTime", "updatedAt")
  VALUES (m, 7, 9, '08:00', '16:00', now());
  INSERT INTO "Rasts" ("schoolId", name, "minGradeLevel", "maxGradeLevel", "startTime", "endTime", "updatedAt")
  VALUES (m, 'Roller rast', 7, 9, '10:00', '10:15', now());
  INSERT INTO "LunchSettings" ("schoolId", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt")
  VALUES (m, '11:00', '13:00', 30, now());
  INSERT INTO "LunchServings" ("schoolId", "minGradeLevel", "maxGradeLevel", "startTime", "endTime", "updatedAt")
  VALUES (m, 7, 9, '11:30', '12:00', now());
  INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (m, yr, grp, 1, '11:30', '12:00', now());
  INSERT INTO "RoomPreferences" ("schoolId", "subjectId", "updatedAt") VALUES (m, subj, now()) RETURNING id INTO pref;
  INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES (m, pref, room);
  INSERT INTO "StaffingPolicies" ("schoolId", "updatedAt") VALUES (m, now());
  -- Kolumnmappning (20270223090000): a template of the school's, which section 116 reads and copies.
  INSERT INTO "ImportMappingTemplates" ("schoolId", kind, name, "headerRow", placements, "updatedAt")
  VALUES (m, 'requirements', 'Roller mall', NULL, '[{"key":"grupp","label":"Grupp","field":"groupName"},{"key":"amne","label":"Ämne","field":"subject"}]', now());
  INSERT INTO "TeacherSubjectQualifications" ("schoolId", "userId", "subjectId", "minGradeLevel", "maxGradeLevel", kind, "updatedAt")
  VALUES (m, teacher, subj, 7, 9, 'LEGITIMATION', now());
  INSERT INTO "TeacherWorkRules" ("schoolId", "userId", "updatedAt") VALUES (m, teacher, now());
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt")
  VALUES (m, teacher, yr, 'RASTVAKT', 'Roller rastvakt', 30, now()) RETURNING id INTO duty;
  INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (m, 'TEACHER', teacher, 2, '12:00', '12:30', now()) RETURNING id INTO ac;
  INSERT INTO "TeacherDutySlots" ("schoolId", "teacherDutyId", "availabilityConstraintId") VALUES (m, duty, ac);
  -- HR: the post, which the log trigger also records, and a period of it
  -- from two weeks into the year (Tjänstens perioder).
  INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "reductionPercent", signature, "updatedAt")
  VALUES (m, teacher, yr, 80, 10, 'RL', now());
  INSERT INTO "TeacherEmploymentPeriods" ("schoolId", "employmentId", "userId", "academicYearId", "validFrom", "employmentPercent", "updatedAt")
  SELECT e."schoolId", e.id, e."userId", e."academicYearId", y."startDate" + 14, 60, now()
    FROM "TeacherEmployments" e JOIN "AcademicYears" y ON y.id = e."academicYearId"
   WHERE e."schoolId" = m AND e."userId" = teacher;

  -- Planering: a skolenhet and a block of parallel teaching.
  INSERT INTO "SchoolUnits" ("schoolId", name, code, "schoolTypes", "gradeFrom", "gradeTo")
  VALUES (m, 'Roller F–9', '41414141', '{FKLASS,GR}', 0, 9);
  INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES (m, yr, 'Roller block', now());

  -- The decisions: rektor's delegation of short leave to the mentors.
  INSERT INTO "LeaveDelegationDecisions" ("schoolId", "mentorMaxSchoolDays", reference) VALUES (m, 3, 'Roller');

  -- Schemaläggning.
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId",
                               "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (m, yr, subj, grp, teacher, room, 1, '09:00', '10:00', now()) RETURNING id INTO ml;
  INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES (m, ml, tgrp);
  INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES (m, ml, pupil2);
  INSERT INTO "ScheduleVersions" ("schoolId", "academicYearId", name, lessons, "lessonCount") VALUES (m, yr, 'Roller version', '[]', 0);
  INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action) VALUES (m, yr, 'CREATE');
  -- A run that has ended: a year has at most one active run (OptimizationJobs_one_active_per_year, 20270222090000),
  -- and the sections that start one of their own in this year must be able to.
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "solverStatus", "finishedAt")
  VALUES (m, yr, 'SUCCEEDED', 'OPTIMAL', now());

  -- Drift.
  INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (m, ml, subj, grp, room, '2030-09-02', '2030-09-02 07:00+00', '2030-09-02 08:00+00', now()) RETURNING id INTO cl;
  INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (m, ml, subj, grp, room, '2030-09-09', '2030-09-09 07:00+00', '2030-09-09 08:00+00', now()) RETURNING id INTO cl2;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId") VALUES (m, cl, teacher);
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (m, cl, tgrp);
  INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES (m, cl, pupil2);
  INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (m, grp, '2030-09-02', '2030-09-02 09:30+00', '2030-09-02 10:00+00', now());
  INSERT INTO "CalendarRasts" ("schoolId", "studentGroupId", name, date, "startsAt", "endsAt", "updatedAt")
  VALUES (m, grp, 'Roller rast', '2030-09-02', '2030-09-02 08:00+00', '2030-09-02 08:15+00', now());
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", "updatedAt") VALUES (m, cl, pupil, now());
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES (m, pupil, guardian, '2030-09-03');
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (m, pupil, guardian, '2030-09-20', '2030-09-20', 'Roller');
  INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", "updatedAt")
  VALUES (m, room, teacher, 'Roller bokning', '2030-09-04 12:00+00', '2030-09-04 13:00+00', now());
  INSERT INTO "Notifications" ("schoolId", "userId", type) VALUES (m, teacher, 'SCHEDULE_CHANGED');
  INSERT INTO "TeacherAbsenceReasons" ("schoolId", builtin) VALUES (m, 'SICK') RETURNING id INTO reason;
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "reasonId")
  VALUES (m, teacher, '2030-09-02 06:00+00', '2030-09-02 15:00+00', reason) RETURNING id INTO absence;
  INSERT INTO "TeacherAbsenceCovers" ("schoolId", "absenceId", "calendarLessonId", "absentTeacherId", decision)
  VALUES (m, absence, cl, teacher, 'CANCELLED');
  INSERT INTO "CoverSettings" ("schoolId") VALUES (m);
  INSERT INTO "SubstitutePoolMembers" ("schoolId", "userId") VALUES (m, teacher);
  INSERT INTO "SubstituteAvailabilities" ("schoolId", "userId", "dayOfWeek", "startTime", "endTime")
  VALUES (m, teacher, 3, '08:00', '12:00');
  INSERT INTO "CancellationBatches" ("schoolId", "academicYearId", name, cause, "fromDate", "toDate", scope)
  VALUES (m, yr, 'Roller prao', 'EVENT', '2030-09-09', '2030-09-09', 'SCHOOL') RETURNING id INTO batch;
  INSERT INTO "CancellationBatchLessons" ("schoolId", "batchId", "calendarLessonId") VALUES (m, batch, cl2);
  INSERT INTO "CancellationBatchCredits" ("schoolId", "batchId", "creditId") VALUES (m, batch, credit);

  -- Publicering.
  INSERT INTO "PublicationSettings" ("schoolId") VALUES (m);
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo", "publishedByUserId")
  VALUES (m, yr, 'PUBLISH', 'PUBLISHED', 'DRAFT', '2030-08-15', '2031-06-15', admin_full) RETURNING id INTO pub;
  INSERT INTO "PublishedLessons" ("schoolId", "publicationId", "academicYearId", "masterLessonId", "subjectId", "studentGroupId",
                                  "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "isParked", recurrence)
  VALUES (m, pub, yr, ml, subj, grp, 1, '09:00', '10:00', false, false, false, 'ALL_WEEKS');
  INSERT INTO "PublishedLunchSittings" ("schoolId", "publicationId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime")
  VALUES (m, pub, yr, grp, 1, '11:30', '12:00');
  ALTER TABLE "PublicationPendingRemovals" DISABLE TRIGGER "PublicationPendingRemovals_only_by_trigger";
  INSERT INTO "PublicationPendingRemovals" ("schoolId", "calendarLessonId", "academicYearId", "masterLessonId", reconcilable)
  VALUES (m, cl2, yr, ml, true);
  ALTER TABLE "PublicationPendingRemovals" ENABLE TRIGGER "PublicationPendingRemovals_only_by_trigger";
  INSERT INTO "PublicTimetableLinks" ("schoolId", "academicYearId", kind, "targetGroupId", "tokenHash")
  VALUES (m, yr, 'GROUP', grp, encode(sha256('roller-token'), 'hex'));
  INSERT INTO "TeacherPublicLabels" ("userId", "schoolId", hidden) VALUES (teacher, m, true);
  -- Schemavisarens lägen (20270118090000): a class hidden from the viewer.
  INSERT INTO "PublicTimetableHidden" ("schoolId", "targetGroupId") VALUES (m, grp);
  INSERT INTO "TimplanStatementPublications" ("schoolId", "academicYearId", "asOfDate", pupils)
  VALUES (m, yr, '2030-12-01', 1) RETURNING id INTO tpub;
  INSERT INTO "TimplanStatements" ("schoolId", "publicationId", "academicYearId", "asOfDate", "studentId", stage, "subjectCode",
                                   "distributionPublished", "gradesFrom", "gradesTo", "plannedHours", "outcomeHours", "projectedHours",
                                   status, "projectedStatus", complete)
  VALUES (m, tpub, yr, '2030-12-01', pupil, 'HOG', 'EN', true, 7, 9, 10, 5, 10, 'MET', 'MET', false);

  -- Integrationer.
  INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash") VALUES (m, 'Roller nyckel', encode(sha256('roller-key'), 'hex')) RETURNING id INTO ikey;
  INSERT INTO "Ss12000Subscriptions" ("schoolId", "keyId", name, target, "resourceTypes")
  VALUES (m, ikey, 'Roller prenumeration', 'https://roller.example.invalid/hook', ARRAY['Person']) RETURNING id INTO sub;
  INSERT INTO "Ss12000SubscriptionDeliveries" ("schoolId", "subscriptionId", outcome, "durationMs") VALUES (m, sub, 'OK', 10);
  INSERT INTO "Ss12000Sources" ("schoolId", name, "baseUrl", "authKind") VALUES (m, 'Roller källa', 'https://roller.example.invalid', 'BEARER_TOKEN')
  RETURNING id INTO src;
  INSERT INTO "Ss12000SyncRuns" ("schoolId", "sourceId", trigger, mode, status) VALUES (m, src, 'MANUAL', 'FULL', 'RUNNING') RETURNING id INTO run;
  INSERT INTO "Ss12000SyncChanges" ("schoolId", "runId", seq, entity, op, selected) VALUES (m, run, 1, 'PERSON', 'INFO', false);
  INSERT INTO "Ss12000DutyLinks" ("schoolId", "userId", "academicYearId", "ss12000DutyId", "dutyRole", "startDate")
  VALUES (m, teacher, yr, gen_random_uuid(), 'Lärare', '2030-08-15');
  INSERT INTO "SchoolSignInMethods" ("schoolId", provider, domains, "entraTenantId", "ssoOnlyForStaff", "updatedAt") VALUES (m, 'azure', ARRAY['rls-roller.example'], '7b0c2a9e-3c1d-4e5f-8a6b-0c1d2e3f4a5c', false, now());

  -- Beslut: a dataskydd decision, and a gallring run beside it.
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision) VALUES (m, 'NOTIFICATIONS', 'KEEP');
  INSERT INTO "GallringRuns" ("schoolId", "localDay", "startedAt") VALUES (m, '2030-09-01', now());

  -- A link removed, so the history has its row.
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (m, guardian, pupil2);
  DELETE FROM "GuardianStudents" WHERE "guardianId" = guardian AND "studentId" = pupil2;

  -- A read in the läslogg, which those who decide read (20261026091000).
  INSERT INTO "PersonalDataAccess" ("schoolId", "at", "actorId", "actorRole", channel, kind, "subjectIds", "readSize")
  VALUES (m, now(), teacher, 'TEACHER', 'WEB', 'ROSTER', ARRAY[pupil], 1);
END $$;

-- The läsare of the matrix's school (Läsbehörighet, 20261120100000): an
-- administrator whose profile writes nothing, with and without HR-läs.
-- Planted on their own and only when missing, so a database whose
-- rls-roller-school an older suite made (production's order, main's suite
-- first) gets them too.
DO $$
DECLARE
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
BEGIN
  IF m IS NULL OR EXISTS (SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115') THEN
    RETURN;
  END IF;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "hrRead", "authId", "isActive", "updatedAt")
  VALUES
    (m, 'roller-lasare@example.invalid',    'Roller', 'Läsare',    'SCHOOL_ADMIN', 'LASARE', false, '00000000-0000-4000-8000-000000000115', true, now()),
    (m, 'roller-lasare-hr@example.invalid', 'Roller', 'Läsare HR', 'SCHOOL_ADMIN', 'LASARE', true,  '00000000-0000-4000-8000-000000000116', true, now());
END $$;

-- The matrix school's eleventh administrator (En administratör som undervisar, 20270212090000): a full administrator
-- without the mark. Section 116 marks them inside its own transaction (rektor gives the post, then the mark: a mark is
-- refused without one) and runs them as a principal whose cells must be the full administrator's. Planted without a post
-- and unmarked, so that no other section meets a second post or a marked person it did not plant. Planted on its own and
-- only when missing, like the läsare above.
DO $$
DECLARE
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
BEGIN
  IF m IS NULL OR EXISTS (SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000117') THEN
    RETURN;
  END IF;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "hrRead", "authId", "isActive", "updatedAt")
  VALUES (m, 'roller-full-teaches@example.invalid', 'Roller', 'Full undervisar', 'SCHOOL_ADMIN', 'FULL', false, '00000000-0000-4000-8000-000000000117', true, now());
END $$;

-- The matrix school's schemabrytande aktivitet (20270101090000, sections
-- 310–314): the activity that owns the school's 'Roller prao' avbokning, a
-- lead for its class and the replacement lesson of the day, so section 116
-- has a row of each of the three tables to probe. Planted on their own and
-- only when missing, like the läsare above: a database whose
-- rls-roller-school was planted before the migration gets them too.
DO $$
DECLARE
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
  yr uuid;
  batch uuid;
  subj uuid;
  grp uuid;
  teacher uuid;
  activity uuid;
  lesson uuid;
BEGIN
  IF m IS NULL OR EXISTS (SELECT 1 FROM "ScheduleActivities" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO yr FROM "AcademicYears" WHERE "schoolId" = m AND "isActive";
  SELECT id INTO batch FROM "CancellationBatches" WHERE "schoolId" = m AND name = 'Roller prao';
  SELECT id INTO subj FROM "Subjects" WHERE "schoolId" = m AND code = 'RLSR';
  SELECT id INTO grp FROM "StudentGroups" WHERE "schoolId" = m AND name = 'Roller 7A';
  SELECT id INTO teacher FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000111';
  IF yr IS NULL OR batch IS NULL OR subj IS NULL OR grp IS NULL OR teacher IS NULL THEN
    RAISE EXCEPTION 'fixtures: the matrix school lacks what its activity hangs on';
  END IF;
  INSERT INTO "ScheduleActivities" ("schoolId", "academicYearId", "batchId", "replacementSubjectId", description, "scopeGroupIds")
  VALUES (m, yr, batch, subj, 'Roller prao', ARRAY[grp]) RETURNING id INTO activity;
  INSERT INTO "ScheduleActivityTeachers" ("activityId", "studentGroupId", "teacherId", "schoolId", role)
  VALUES (activity, grp, teacher, m, 'LEAD');
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (m, subj, grp, '2030-09-09', '2030-09-09 09:00+00', '2030-09-09 10:00+00', now()) RETURNING id INTO lesson;
  INSERT INTO "ScheduleActivityLessons" ("activityId", "calendarLessonId", "studentGroupId", date, "schoolId")
  VALUES (activity, lesson, grp, '2030-09-09', m);
END $$;

-- The matrix school's Provplanering (20270127090000, sections 420–424): the
-- school's settings, a skrivsal (its room Roller 1), an exam in the class with its sitting in that
-- room and an invigilator, so section 116 has a row of each of the six tables
-- to probe. Planted on their own and only when missing, like the activity
-- above.
DO $$
DECLARE
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
  yr uuid;
  subj uuid;
  grp uuid;
  teacher uuid;
  room uuid;
  exam uuid;
BEGIN
  IF m IS NULL OR EXISTS (SELECT 1 FROM "Exams" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO yr FROM "AcademicYears" WHERE "schoolId" = m AND "isActive";
  SELECT id INTO subj FROM "Subjects" WHERE "schoolId" = m AND code = 'RLSR';
  SELECT id INTO grp FROM "StudentGroups" WHERE "schoolId" = m AND name = 'Roller 7A';
  SELECT id INTO teacher FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000111';
  IF yr IS NULL OR subj IS NULL OR grp IS NULL OR teacher IS NULL THEN
    RAISE EXCEPTION 'fixtures: the matrix school lacks what its exam hangs on';
  END IF;
  -- One of the school's two rooms: section 278 counts exactly two offered to the school that borrows from it.
  SELECT id INTO room FROM "Rooms" WHERE "schoolId" = m AND name = 'Roller 1';
  IF room IS NULL THEN
    RAISE EXCEPTION 'fixtures: the matrix school lacks its room Roller 1';
  END IF;
  INSERT INTO "ExamPlanSettings" ("schoolId") VALUES (m);
  INSERT INTO "ExamRooms" ("roomId", "schoolId", seats) VALUES (room, m, 40);
  INSERT INTO "Exams" ("schoolId", "academicYearId", "subjectId", name, "lengthMinutes", writers, "windowKind", "windowFrom", "windowTo")
  VALUES (m, yr, subj, 'Roller prov', 60, 28, 'WEEK', '2030-10-07', '2030-10-11') RETURNING id INTO exam;
  INSERT INTO "ExamGroups" ("examId", "studentGroupId", "schoolId") VALUES (exam, grp, m);
  INSERT INTO "ExamSittings" ("examId", "roomId", "schoolId", writers) VALUES (exam, room, m, 28);
  INSERT INTO "ExamInvigilators" ("examId", "roomId", "teacherId", "schoolId") VALUES (exam, room, teacher, m);
END $$;

-- SS12000-närvaro (sections 155–159, 20261114090000). Two schools with a
-- lesson, two pupils' attendance and absences and integration keys: one that
-- has not decided (its admin decides inside the sections' transactions) and
-- one that shares, so a key of either can be held to its own school's rows.
-- A lesson of next year, whose attendance the provider never emits.
DO $$
DECLARE
  today date := current_date;
  s1 uuid;
  s2 uuid;
  y uuid;
  nextYear uuid;
  klass uuid;
  nextClass uuid;
  subj uuid;
  lesson uuid;
  later uuid;
  admin uuid;
  pupil uuid;
  classmate uuid;
  guardian uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-narvaro-school') THEN
    RETURN;
  END IF;
  -- Roller i skolan's matrix school (section 116) gets a decision not to share, so the role
  -- matrix has a row of AttendanceSharingDecisions to probe and the school's recorders stay
  -- idle. Here and not in its block: on a database that ran main's fixtures, that block has
  -- already returned.
  INSERT INTO "AttendanceSharingDecisions" ("schoolId", shares, reference)
  SELECT id, false, 'Roller' FROM "Schools" WHERE slug = 'rls-roller-school';
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Närvaro', 'rls-narvaro-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Närvaro i år', today - 30, today + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Närvaro nästa år', today + 330, today + 650, false, now()) RETURNING id INTO nextYear;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'NV7A', 7, now()) RETURNING id INTO klass;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, nextYear, 'NV8A', 8, now()) RETURNING id INTO nextClass;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'narvaro-admin@example.invalid', 'Närvaro', 'Admin', 'SCHOOL_ADMIN', '00000000-0000-4000-8000-000000000150', true, now())
  RETURNING id INTO admin;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'narvaro-teacher@example.invalid', 'Närvaro', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000000151', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'narvaro-guardian@example.invalid', 'Närvaro', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000000152', true, now())
  RETURNING id INTO guardian;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'narvaro-pupil@example.invalid', 'Närvaro', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000153', true, klass, now())
  RETURNING id INTO pupil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'narvaro-classmate@example.invalid', 'Närvaro', 'Klasskamrat', 'STUDENT', '00000000-0000-4000-8000-000000000154', true, klass, now())
  RETURNING id INTO classmate;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, guardian, pupil);
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (s1, 'NV Matematik', now()) RETURNING id INTO subj;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES (s1, subj, klass, today - 2, (today - 2) + time '08:00', (today - 2) + time '09:00', 'SCHEDULED', now()) RETURNING id INTO lesson;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES (s1, subj, nextClass, today + 340, (today + 340) + time '08:00', (today + 340) + time '09:00', 'SCHEDULED', now()) RETURNING id INTO later;
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, note, "updatedAt") VALUES
    (s1, lesson, pupil, 'PRESENT', 'rls155 anteckning', now()),
    (s1, lesson, classmate, 'ABSENT', 'rls155 anteckning', now()),
    (s1, later, pupil, 'ABSENT', 'rls155 nästa år', now());
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, type, note, "grantedLeave") VALUES
    (s1, pupil, guardian, today - 2, 'SICK', 'rls155 feber', false),
    (s1, classmate, admin, today + 5, 'OTHER', 'Approved leave', true);
  INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", scopes, "revokedAt") VALUES
    (s1, 'NV hel', repeat('a1', 32), '{attendances.read,absences.read}', NULL),
    (s1, 'NV utan', repeat('a2', 32), '{persons.read}', NULL),
    (s1, 'NV återkallad', repeat('a3', 32), '{attendances.read,absences.read}', now()),
    (s1, 'NV frånvaro', repeat('a4', 32), '{absences.read}', NULL);

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Närvaro delar', 'rls-narvaro-shares', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Delar i år', today - 30, today + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y, 'ND7A', 7, now()) RETURNING id INTO klass;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'narvaro-delar-admin@example.invalid', 'Delar', 'Admin', 'SCHOOL_ADMIN', '00000000-0000-4000-8000-000000000155', true, now())
  RETURNING id INTO admin;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s2, 'narvaro-delar-pupil@example.invalid', 'Delar', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000000156', true, klass, now())
  RETURNING id INTO pupil;
  -- Decided before its rows are written, so they are versioned as they come.
  INSERT INTO "AttendanceSharingDecisions" ("schoolId", shares, reference) VALUES (s2, true, 'RLS: delar');
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (s2, 'ND Matematik', now()) RETURNING id INTO subj;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES (s2, subj, klass, today - 2, (today - 2) + time '08:00', (today - 2) + time '09:00', 'SCHEDULED', now()) RETURNING id INTO lesson;
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (s2, lesson, pupil, 'LATE', now());
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, type) VALUES (s2, pupil, pupil, today - 2, 'SICK');
  INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", scopes) VALUES (s2, 'ND hel', repeat('b1', 32), '{attendances.read,absences.read}');
END $$;

-- Lärarens dag (section 160, 20261123090000): the matrix school's teacher
-- has a daily cap of 300 minutes and wishes Fridays free, written here as
-- the owner, with no person signed in, which the cap's trigger lets through.
-- On EVERY run, for the same reason as the närvaro block's decision above:
-- on a database that ran main's fixtures the matrix school's block has
-- already returned. Section 116's probes copy, touch and take this row, as
-- they did the bare one: every profile that writes planering may, and the
-- trigger asks nobody else, since the row is none of theirs.
DO $$
BEGIN
  UPDATE "TeacherWorkRules" w SET "maxTeachingMinutesPerDay" = 300, "preferredFreeDayOfWeek" = 5
    FROM "Users" u
   WHERE u.id = w."userId" AND u."authId" = '00000000-0000-4000-8000-000000000111';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school''s teacher has no work rule to plan';
  END IF;
END $$;

-- The matrix school's skolområden (Skolområden och restid, 20261124090000):
-- two sites, the minutes between them, a room on one. A block of its own,
-- not inside the matrix school's: in production order that block has
-- already run on main and returns at once, and the rows below would never
-- be planted.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "Sites" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "Sites" ("schoolId", name) VALUES (m, 'Roller Norra'), (m, 'Roller Södra');
  INSERT INTO "SiteTravelTimes" ("schoolId", "siteAId", "siteBId", minutes)
  SELECT m, least(a.id, b.id), greatest(a.id, b.id), 10
    FROM "Sites" a, "Sites" b
   WHERE a."schoolId" = m AND b."schoolId" = m AND a.name = 'Roller Norra' AND b.name = 'Roller Södra';
  UPDATE "Rooms" SET "siteId" = (SELECT id FROM "Sites" WHERE "schoolId" = m AND name = 'Roller Norra')
   WHERE "schoolId" = m AND name = 'Roller 1';
END $$;

-- A pupil's day of age (20270402090000), so the role matrix (section 116) has a row of PupilAdultDates to probe. The
-- second pupil: the first files nothing here, and no other section reads the matrix school's leave. Planted on its own and
-- only when missing, like the blocks above.
INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom")
SELECT u.id, u."schoolId", DATE '2030-01-01' FROM "Users" u
 WHERE u."authId" = '00000000-0000-4000-8000-000000000114'
ON CONFLICT ("userId") DO NOTHING;

-- Schemaförslag (20261125090000): Roller i skolan's matrix school gets a finished run with one
-- candidate, so the role matrix (section 116) has a row of each table to probe. A block of its
-- own that asks for the run, not the school: on a database that ran main's fixtures, the
-- school's block has already returned.
DO $$
DECLARE
  m uuid;
  yr uuid;
  run uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "ScheduleCandidateRuns" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO yr FROM "AcademicYears" WHERE "schoolId" = m ORDER BY "createdAt" LIMIT 1;
  INSERT INTO "ScheduleCandidateRuns" ("schoolId", "academicYearId", status, requested, progress, basis, "startedAt", "finishedAt")
  VALUES (m, yr, 'SUCCEEDED', 2, 2, repeat('a', 64), now(), now()) RETURNING id INTO run;
  INSERT INTO "ScheduleCandidates" ("runId", "schoolId", ordinal, variant, "solverStatus", lessons)
  VALUES (run, m, 1, 'CLOSE', 'OPTIMAL', '[]');
END $$;

-- Lektionslogg (20261203090000), sections 230–235: a school where each way
-- of standing to a lesson has a person — its own teacher on the lesson (A),
-- its substitute (B), a colleague on none (C), the absent teacher a cover
-- decision was made for (D), and a teacher the grundschema puts on the
-- lesson's master but the published lesson does not have (E): in a school
-- that publishes through a draft, a draft nobody has published — and every
-- other role, with logs and notes planted as the owner; and another school
-- with a log and a note nothing here may reach.
-- Each lesson carries its name in "note", so a section finds it as staff.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  subj uuid;
  subj2 uuid;
  k uuid;
  k2 uuid;
  tg uuid;
  k9 uuid;
  a uuid;
  b uuid;
  c uuid;
  d uuid;
  e uuid;
  f uuid;
  p1 uuid;
  p2 uuid;
  g1 uuid;
  g2 uuid;
  m2 uuid;
  l1 uuid;
  l2 uuid;
  l3 uuid;
  l4 uuid;
  l9 uuid;
  abs uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-lektionslogg-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Lektionslogg', 'rls-lektionslogg-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Lektionslogg i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'Logg ämne', 'RLSLL', now()) RETURNING id INTO subj;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'LL7A', 7, now()) RETURNING id INTO k;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'LL7B', 7, now()) RETURNING id INTO k2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'LL Spanska', 7, 'TEACHING_GROUP', now()) RETURNING id INTO tg;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'lektionslogg-admin@example.invalid', 'Logg', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001300', true, now()),
    (s1, 'lektionslogg-lasare@example.invalid', 'Logg', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-000000001308', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-a@example.invalid', 'Logg', 'Ägare', 'TEACHER', '00000000-0000-4000-8000-000000001301', true, now()) RETURNING id INTO a;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-b@example.invalid', 'Logg', 'Vikarie', 'TEACHER', '00000000-0000-4000-8000-000000001302', true, now()) RETURNING id INTO b;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-c@example.invalid', 'Logg', 'Kollega', 'TEACHER', '00000000-0000-4000-8000-000000001303', true, now()) RETURNING id INTO c;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-d@example.invalid', 'Logg', 'Frånvarande', 'TEACHER', '00000000-0000-4000-8000-000000001309', true, now()) RETURNING id INTO d;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-e@example.invalid', 'Logg', 'Grundschema', 'TEACHER', '00000000-0000-4000-8000-000000001310', true, now()) RETURNING id INTO e;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-f@example.invalid', 'Logg', 'Medlärare', 'TEACHER', '00000000-0000-4000-8000-000000001312', true, now()) RETURNING id INTO f;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'lektionslogg-p1@example.invalid', 'Logg', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-000000001304', true, k, now()) RETURNING id INTO p1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'lektionslogg-p2@example.invalid', 'Logg', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-000000001306', true, k2, now()) RETURNING id INTO p2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-g1@example.invalid', 'Logg', 'Vårdnadshavare Ett', 'GUARDIAN', '00000000-0000-4000-8000-000000001305', true, now()) RETURNING id INTO g1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lektionslogg-g2@example.invalid', 'Logg', 'Vårdnadshavare Två', 'GUARDIAN', '00000000-0000-4000-8000-000000001307', true, now()) RETURNING id INTO g2;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, g1, p1), (s1, g2, p2);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, tg, p1);

  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (s1, y, subj, k2, e, 2, '09:00', '10:00', now()) RETURNING id INTO m2;
  -- L1: 7A's, A its teacher, F its co-teacher (ASSISTANT) and B its substitute.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, subj, k, current_date + 1, (current_date + 1) + time '07:00', (current_date + 1) + time '08:00', 'LL-1', now()) RETURNING id INTO l1;
  -- L2: 7B's, of a master lesson the grundschema gives E; the published lesson has only B, its substitute.
  INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, m2, subj, k2, current_date + 2, (current_date + 2) + time '07:00', (current_date + 2) + time '08:00', 'LL-2', now()) RETURNING id INTO l2;
  -- L3: 7B's, covered by B for D's absence (a cover decision names D).
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, subj, k2, current_date + 3, (current_date + 3) + time '07:00', (current_date + 3) + time '08:00', 'LL-3', now()) RETURNING id INTO l3;
  -- L4: the teaching group's (P1 is in it), A its teacher.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, subj, tg, current_date + 4, (current_date + 4) + time '07:00', (current_date + 4) + time '08:00', 'LL-4', now()) RETURNING id INTO l4;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES
    (s1, l1, a, 'LEAD'), (s1, l1, f, 'ASSISTANT'), (s1, l1, b, 'SUBSTITUTE'), (s1, l2, b, 'SUBSTITUTE'), (s1, l3, b, 'SUBSTITUTE'),
    (s1, l4, a, 'LEAD');
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
  VALUES (s1, d, (current_date + 3) + time '00:00', (current_date + 4) + time '00:00') RETURNING id INTO abs;
  INSERT INTO "TeacherAbsenceCovers" ("schoolId", "absenceId", "calendarLessonId", "absentTeacherId", decision, "substituteId", "removedTeachers")
  VALUES (s1, abs, l3, d, 'SUBSTITUTE', b, jsonb_build_array(jsonb_build_object('teacherId', d, 'role', 'LEAD')));

  -- Written by the owner, so the trigger keeps the writer it is given.
  INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic, homework, "writtenById") VALUES
    (s1, l1, 'LL ett', 'Läxa ett', a),
    (s1, l2, 'LL två', NULL, e),
    (s1, l4, NULL, 'Läxa fyra', a);
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body, "writtenById") VALUES
    (s1, l1, 'LL notis ett', a),
    (s1, l2, 'LL notis två', e),
    (s1, l3, 'LL notis tre', d);

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Lektionslogg annan', 'rls-lektionslogg-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Annan i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y2;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s2, 'Annat ämne', 'RLSLA', now()) RETURNING id INTO subj2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'Annan 7A', 7, now()) RETURNING id INTO k9;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'lektionslogg-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001311', true, now());
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s2, subj2, k9, current_date + 1, (current_date + 1) + time '07:00', (current_date + 1) + time '08:00', 'LL-9', now()) RETURNING id INTO l9;
  -- And one with nothing on it: a key to it from this school is the composite key's to refuse.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s2, subj2, k9, current_date + 2, (current_date + 2) + time '07:00', (current_date + 2) + time '08:00', 'LL-9b', now());
  INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic) VALUES (s2, l9, 'LL annan');
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body) VALUES (s2, l9, 'LL annan notis');
END $$;

-- The matrix school's lesson log and note (Lektionslogg, 20261203090000): the log so the
-- role matrix (section 116) has a row to probe, the note so section 232 can show that no
-- administrator of any profile reads it. A block of its own: on a database that ran main's
-- fixtures, the school's block has already returned.
DO $$
DECLARE
  m uuid;
  cl uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "LessonLogs" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO cl FROM "CalendarLessons" WHERE "schoolId" = m AND date = '2030-09-02';
  INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic, homework) VALUES (m, cl, 'Roller ämne', 'Roller läxa');
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body) VALUES (m, cl, 'Roller notis');
END $$;

-- Kommande (20270419090000): the matrix school has one task and a limit of its own, so the role matrix (section 116) has rows to probe.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "ComingTasks" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "ComingTasks" ("schoolId", "academicYearId", "studentGroupId", "subjectId", kind, title, "dueDate")
  SELECT g."schoolId", g."academicYearId", g.id, s.id, 'EXAM', 'Roller prov', '2030-09-09'
    FROM "StudentGroups" g JOIN "Subjects" s ON s."schoolId" = g."schoolId"
   WHERE g."schoolId" = m
   ORDER BY g.name, s.name
   LIMIT 1;
  INSERT INTO "ComingTaskSettings" ("schoolId", "weeklyLimit") VALUES (m, 2);
END $$;

-- Vårdnadshavaren ser barnets frånvaro (20270424090000): the school's switch,
-- in the matrix school, for section 116.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NOT NULL THEN
    INSERT INTO "GuardianAttendanceSettings" ("schoolId", "shares") VALUES (m, false) ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- Skolans telefon och e-post (20270501090000): the matrix school's row, for section 116.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NOT NULL THEN
    INSERT INTO "SchoolContacts" ("schoolId", "phone") VALUES (m, '010-123 45 67') ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- Matsedeln (20270510090000): the matrix school has one day, so the role matrix (section 116) has a row of SchoolMenuDays.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NOT NULL THEN
    INSERT INTO "SchoolMenuDays" ("schoolId", "date", "text") VALUES (m, CURRENT_DATE, 'Fisk och potatis') ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- Klassbyten och avslut med datum (20270508090000): the matrix school has one waiting end, so the role matrix (section
-- 116) has a row of PupilChanges to probe. An end, which a change of class leaves.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "PupilChanges" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "PupilChanges" ("schoolId", "studentId", kind, date)
  SELECT u."schoolId", u.id, 'END', DATE '2030-06-07' FROM "Users" u WHERE u."authId" = '00000000-0000-4000-8000-000000000114';
END $$;

-- Flera skolor per inloggning (20261204090000): logins with a row in more
-- than one school, for sections 240-244. A login with no school named
-- resolves to the row that took the login first ("loginSince", which the
-- trigger stamps as each row is inserted here, in this list's order), so
-- "older" below is the row inserted first. A row takes a login another row
-- holds only with app.login_join naming it (the gateway's invitation), which
-- the owner sets here row by row.
--
--   …0240  FULL at school A (older), LASARE in rls-roller-school
--   …0241  LASARE at school A (older), FULL in rls-roller-school
--   …0242  a deactivated admin at school A (older), a teacher in rls-roller-school
--   …0243  a guardian at school A (older) and in rls-roller-school, a child at each
--   …0244  a teacher at school A (older) and at school B (rls-fixture-school,
--          whose staff must sign in with the school account)
--   …0245  a deactivated teacher at school A (older), a teacher at school B
--   …0246  a teacher at school A (older) and in rls-roller-school, whose row
--          there was created before school A's but took the login after it
--   …0247  a teacher at school A (older), a deactivated teacher at school B
--   …0248  a pupil at school A (older) and in rls-roller-school, in a class
--          at each
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  b uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school');
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
  row_id uuid;
  rec record;
BEGIN
  IF EXISTS (SELECT 1 FROM "Users" WHERE "authId" = 'fe000000-0000-4000-8000-000000000240') THEN
    RETURN;
  END IF;
  IF a IS NULL OR b IS NULL OR m IS NULL THEN
    RAISE EXCEPTION 'flera skolor: schools A, B and rls-roller-school must exist first';
  END IF;

  FOR rec IN
    SELECT * FROM (VALUES
      ('fe000000-0000-4000-8000-000000000240'::uuid, a, 'SCHOOL_ADMIN'::"UserRole", 'FULL'::"AdminProfile",   true,  timestamptz '2026-01-01', 'flera-m1-a'),
      ('fe000000-0000-4000-8000-000000000240'::uuid, m, 'SCHOOL_ADMIN',             'LASARE',                 true,  timestamptz '2026-02-01', 'flera-m1-m'),
      ('fe000000-0000-4000-8000-000000000241'::uuid, a, 'SCHOOL_ADMIN',             'LASARE',                 true,  timestamptz '2026-01-01', 'flera-m2-a'),
      ('fe000000-0000-4000-8000-000000000241'::uuid, m, 'SCHOOL_ADMIN',             'FULL',                   true,  timestamptz '2026-02-01', 'flera-m2-m'),
      ('fe000000-0000-4000-8000-000000000242'::uuid, a, 'SCHOOL_ADMIN',             'FULL',                   false, timestamptz '2026-01-01', 'flera-m3-a'),
      ('fe000000-0000-4000-8000-000000000242'::uuid, m, 'TEACHER',                  NULL,                     true,  timestamptz '2026-02-01', 'flera-m3-m'),
      ('fe000000-0000-4000-8000-000000000243'::uuid, a, 'GUARDIAN',                 NULL,                     true,  timestamptz '2026-01-01', 'flera-g-a'),
      ('fe000000-0000-4000-8000-000000000243'::uuid, m, 'GUARDIAN',                 NULL,                     true,  timestamptz '2026-02-01', 'flera-g-m'),
      ('fe000000-0000-4000-8000-000000000244'::uuid, a, 'TEACHER',                  NULL,                     true,  timestamptz '2026-01-01', 'flera-t-a'),
      ('fe000000-0000-4000-8000-000000000244'::uuid, b, 'TEACHER',                  NULL,                     true,  timestamptz '2026-02-01', 'flera-t-b'),
      ('fe000000-0000-4000-8000-000000000245'::uuid, a, 'TEACHER',                  NULL,                     false, timestamptz '2026-01-01', 'flera-u-a'),
      ('fe000000-0000-4000-8000-000000000245'::uuid, b, 'TEACHER',                  NULL,                     true,  timestamptz '2026-02-01', 'flera-u-b'),
      ('fe000000-0000-4000-8000-000000000246'::uuid, a, 'TEACHER',                  NULL,                     true,  timestamptz '2026-03-01', 'flera-l-a'),
      ('fe000000-0000-4000-8000-000000000246'::uuid, m, 'TEACHER',                  NULL,                     true,  timestamptz '2025-01-01', 'flera-l-m'),
      ('fe000000-0000-4000-8000-000000000247'::uuid, a, 'TEACHER',                  NULL,                     true,  timestamptz '2026-01-01', 'flera-v-a'),
      ('fe000000-0000-4000-8000-000000000247'::uuid, b, 'TEACHER',                  NULL,                     false, timestamptz '2026-02-01', 'flera-v-b'),
      ('fe000000-0000-4000-8000-000000000248'::uuid, a, 'STUDENT',                  NULL,                     true,  timestamptz '2026-01-01', 'flera-p-a'),
      ('fe000000-0000-4000-8000-000000000248'::uuid, m, 'STUDENT',                  NULL,                     true,  timestamptz '2026-02-01', 'flera-p-m')
    ) v(auth_id, school, role, profile, active, created, label)
  LOOP
    -- Random, except school A's pupil: the max uuid sorts after every other
    -- pupil there. Section 30b links the lowest-id pupil that is not the
    -- fixture guardian's child to that guardian as an SS12000 link, and 30g
    -- unlinks the guardian's lowest-id child expecting a MANUAL one. A random
    -- id for this pupil sorted below the guardian's child one run in eighty-one
    -- and 30g then unlinked the SS12000 link and found no MANUAL history row.
    row_id := CASE WHEN rec.label = 'flera-p-a'
                   THEN 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid
                   ELSE gen_random_uuid() END;
    PERFORM set_config('app.login_join', row_id::text, true);
    INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "adminProfile", "authId",
                         "isActive", "invitedAt", "createdAt", "updatedAt")
    VALUES (row_id, rec.school, rec.label || '@example.invalid', 'Flera', rec.label, rec.role, rec.profile,
            rec.auth_id, true, rec.created, rec.created, now());
    IF NOT rec.active THEN
      UPDATE "Users" SET "isActive" = false WHERE id = row_id;
    END IF;
  END LOOP;
  PERFORM set_config('app.login_join', '', true);

  -- The pupil's classes: a class at A that one of A's pupils is in, and the
  -- roller school's pupil's (…0112), so that current_user_group_id has a
  -- different answer at each school.
  UPDATE "Users" SET "studentGroupId" = (
      SELECT g.id FROM "StudentGroups" g
       WHERE g."schoolId" = a AND EXISTS (SELECT 1 FROM "Users" p WHERE p."studentGroupId" = g.id)
       ORDER BY g.name, g.id LIMIT 1)
   WHERE "authId" = 'fe000000-0000-4000-8000-000000000248' AND "schoolId" = a;
  UPDATE "Users" SET "studentGroupId" = coalesce(
      (SELECT "studentGroupId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000112'),
      (SELECT g.id FROM "StudentGroups" g WHERE g."schoolId" = m ORDER BY g.name, g.id LIMIT 1))
   WHERE "authId" = 'fe000000-0000-4000-8000-000000000248' AND "schoolId" = m;

  -- The guardian's children: school A's first active pupil, and the
  -- roller school's pupil (…0112).
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT a, g.id, (SELECT id FROM "Users" WHERE "schoolId" = a AND role = 'STUDENT' AND "isActive" ORDER BY "authId" LIMIT 1)
    FROM "Users" g WHERE g."authId" = 'fe000000-0000-4000-8000-000000000243' AND g."schoolId" = a;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT m, g.id, (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000112')
    FROM "Users" g WHERE g."authId" = 'fe000000-0000-4000-8000-000000000243' AND g."schoolId" = m;
END $$;

-- Delade lektioner (20261205090000), sections 205–207: a school whose
-- matematik 9A has three lessons, one of them Bo's, and every role; the
-- roller school's post (section 116's matrix) gets a share too, so the matrix
-- has a row to probe and this school's admin a foreign share to not see.
-- Blocks of their own, each asking for what it plants: on a database that ran
-- main's fixtures, the roller school's block has already returned.
DO $$
DECLARE
  m uuid;
  post uuid;
  other uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "TeachingRequirementShares" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  -- The school's one post (section 110 counts it), given a second lesson to share.
  SELECT id INTO post FROM "TeachingRequirements" WHERE "schoolId" = m ORDER BY "createdAt" LIMIT 1;
  UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 2 WHERE id = post;
  -- The full administrator teaches the share: a small school's rektor often does.
  SELECT id INTO other FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt")
  VALUES (m, post, other, 1, 60, now());
END $$;

DO $$
DECLARE
  s1 uuid;
  yr uuid;
  subj uuid;
  klass uuid;
  anna uuid;
  bo uuid;
  cilla uuid;
  pupil uuid;
  post uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-delade-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS Delade', 'rls-delade-school', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Delade 2030/31', '2030-08-15', '2031-06-15', true, now()) RETURNING id INTO yr;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'Delade matematik', 'DLMA', now()) RETURNING id INTO subj;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, yr, 'DL9A', 9, now()) RETURNING id INTO klass;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES
    (s1, 'delade-admin@example.invalid', 'Delade', 'Admin',      'SCHOOL_ADMIN', 'FULL',       '00000000-0000-4000-8000-000000002051', true, now()),
    (s1, 'delade-exp@example.invalid',   'Delade', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-000000002052', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'delade-anna@example.invalid', 'Anna', 'Delade', 'TEACHER', '00000000-0000-4000-8000-000000002053', true, now())
  RETURNING id INTO anna;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'delade-bo@example.invalid', 'Bo', 'Delade', 'TEACHER', '00000000-0000-4000-8000-000000002054', true, now())
  RETURNING id INTO bo;
  -- Cilla teaches nothing yet: the teacher sections 206–207 give a share to and delete.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'delade-cilla@example.invalid', 'Cilla', 'Delade', 'TEACHER', '00000000-0000-4000-8000-000000002055', true, now())
  RETURNING id INTO cilla;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'delade-pupil@example.invalid', 'Delade', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000002056', true, klass, now())
  RETURNING id INTO pupil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'delade-guardian@example.invalid', 'Delade', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000002057', true, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, id, pupil FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000002057';
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
  VALUES (s1, yr, subj, klass, anna, 3, 60, now()) RETURNING id INTO post;
  INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt")
  VALUES (s1, post, bo, 1, 60, now());
END $$;

-- Rastvaktsschema (20261207090000), sections 200–203: a school with a site,
-- two rastvaktsområden, two teachers with passes and every role; and another
-- school with an area and a pass of its own that nothing here may reach.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  klass uuid;
  pupil uuid;
  guardian uuid;
  anna uuid;
  bo uuid;
  other uuid;
  site uuid;
  garden uuid;
  hall uuid;
  away uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-rastvakt-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Rastvakt', 'rls-rastvakt-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Rastvakt 2058/59', DATE '2058-08-15', DATE '2059-06-13', true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'RV1A', 1, now()) RETURNING id INTO klass;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'rastvakt-admin@example.invalid', 'Rastvakt', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000002020', true, now()),
    (s1, 'rastvakt-exp@example.invalid', 'Rastvakt', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-000000002024', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'rastvakt-anna@example.invalid', 'Rastvakt', 'Anna', 'TEACHER', '00000000-0000-4000-8000-000000002021', true, now())
  RETURNING id INTO anna;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'rastvakt-bo@example.invalid', 'Rastvakt', 'Bo', 'TEACHER', '00000000-0000-4000-8000-000000002026', true, now())
  RETURNING id INTO bo;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'rastvakt-pupil@example.invalid', 'Rastvakt', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000002022', true, klass, now())
  RETURNING id INTO pupil;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'rastvakt-guardian@example.invalid', 'Rastvakt', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000002023', true, now())
  RETURNING id INTO guardian;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, guardian, pupil);
  INSERT INTO "Sites" ("schoolId", name) VALUES (s1, 'RV Norra') RETURNING id INTO site;
  INSERT INTO "SupervisionAreas" ("schoolId", name, "siteId", "minGradeLevel", "maxGradeLevel")
  VALUES (s1, 'RV Skolgården', site, 0, 3) RETURNING id INTO garden;
  INSERT INTO "SupervisionAreas" ("schoolId", name, "duringRasts", "duringLunch", "guardsNeeded", "countsAsTeaching")
  VALUES (s1, 'RV Matsalen', false, true, 2, true) RETURNING id INTO hall;
  -- Anna on the yard every Monday and in the autumn's Tuesdays (dated on
  -- the weekday, its first and last, as the table holds a pass's dates);
  -- Bo in the hall.
  INSERT INTO "SupervisionShifts" ("schoolId", "academicYearId", "areaId", "userId", "dayOfWeek", "startTime", "endTime", "validFrom", "validTo") VALUES
    (s1, y, garden, anna, 1, '10:00', '10:20', NULL, NULL),
    (s1, y, garden, anna, 2, '10:00', '10:20', DATE '2058-09-03', DATE '2058-12-17'),
    (s1, y, hall, bo, 1, '11:00', '11:30', NULL, NULL);

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Rastvakt annan', 'rls-rastvakt-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Annan 2058/59', DATE '2058-08-15', DATE '2059-06-13', true, now()) RETURNING id INTO y2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'rastvakt-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000002025', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'rastvakt-annan-teacher@example.invalid', 'Annan', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000002027', true, now())
  RETURNING id INTO other;
  INSERT INTO "SupervisionAreas" ("schoolId", name) VALUES (s2, 'Annan gård') RETURNING id INTO away;
  INSERT INTO "SupervisionShifts" ("schoolId", "academicYearId", "areaId", "userId", "dayOfWeek", "startTime", "endTime")
  VALUES (s2, y2, away, other, 1, '10:00', '10:20');
END $$;

-- The matrix school's rastvaktsschema (Rastvaktsschema, 20261207090000): an
-- area and a pass of its teacher, so section 116 has a row of each to probe.
-- A block of its own, for the reason the skolområden's is.
DO $$
DECLARE
  m uuid;
  yr uuid;
  teacher uuid;
  area uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "SupervisionAreas" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO yr FROM "AcademicYears" WHERE "schoolId" = m ORDER BY "createdAt" LIMIT 1;
  SELECT id INTO teacher FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000111';
  INSERT INTO "SupervisionAreas" ("schoolId", name) VALUES (m, 'Roller gården') RETURNING id INTO area;
  INSERT INTO "SupervisionShifts" ("schoolId", "academicYearId", "areaId", "userId", "dayOfWeek", "startTime", "endTime")
  VALUES (m, yr, area, teacher, 1, '10:00', '10:20');
END $$;

-- Rastvakt i vardagen (20261210090000), sections 210–213: Anna is away
-- Monday 2 September 2058 and Bo takes her Monday pass on the yard; Bo is
-- away Monday 9 September and his pass in the hall is left without a
-- vikarie; the other school's teacher is away on the 2nd and their pass is
-- left without one. And the matrix school's teacher is away on Monday the
-- 9th (2030) and their pass on Roller gården is left without one, so section 116
-- has a row to probe. A block of its own: it plants into schools the blocks above made.
--
-- THE DATES OF THE TWO RASTVAKT SCHOOLS AND OF SECTIONS 200–213 ARE 2058/59, NOT 2030/31 (the review of the RLS suite from 2030, rm 2026-12-10 ~06:35). Section 213
-- asks whether a pass decided "still ahead" falls outside an absence ended early, and a pass is ahead by the database's clock (now()): with the pass on Monday 2 September
-- 2030 the section failed from that day, 12:00 UTC, in whatever the suite did after it. 28 years on is the same date on the same weekday (28 years are 1 461 whole weeks,
-- 7 leap days among them), the same ISO weeks and the same side of the summer-time switch, so nothing else in the sections moved; it is the nearest year that is. The next
-- time is 2058-09-02: src/rls-suite-dates.spec.ts says so three years before the earliest of the dates (the school year's start, 2058-08-15), in a unit test, and only for these
-- two schools and sections 200–213 (the suite's other fixed dates are not bombs before 2058: the suite was run at moved clocks to see).
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  anna uuid;
  bo uuid;
  other uuid;
  pass uuid;
  hall_pass uuid;
  other_pass uuid;
  garden uuid;
  hall uuid;
  away uuid;
  a uuid;
  b uuid;
  o uuid;
  m uuid;
  m_teacher uuid;
  m_pass uuid;
  m_area uuid;
  m_absence uuid;
BEGIN
  SELECT id INTO s1 FROM "Schools" WHERE slug = 'rls-rastvakt-school';
  IF s1 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "SupervisionCovers" WHERE "schoolId" = s1) THEN
    SELECT id INTO s2 FROM "Schools" WHERE slug = 'rls-rastvakt-annan';
    SELECT id INTO anna FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000002021';
    SELECT id INTO bo FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000002026';
    SELECT id INTO other FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000002027';
    SELECT id, "areaId" INTO pass, garden FROM "SupervisionShifts" WHERE "userId" = anna AND "dayOfWeek" = 1;
    SELECT id, "areaId" INTO hall_pass, hall FROM "SupervisionShifts" WHERE "userId" = bo;
    SELECT id, "areaId" INTO other_pass, away FROM "SupervisionShifts" WHERE "userId" = other;
    INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
    VALUES (s1, anna, timestamptz '2058-09-01 22:00 UTC', timestamptz '2058-09-02 22:00 UTC') RETURNING id INTO a;
    INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
    VALUES (s1, bo, timestamptz '2058-09-08 22:00 UTC', timestamptz '2058-09-09 22:00 UTC') RETURNING id INTO b;
    INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
    VALUES (s2, other, timestamptz '2058-09-01 22:00 UTC', timestamptz '2058-09-02 22:00 UTC') RETURNING id INTO o;
    INSERT INTO "SupervisionCovers" ("schoolId", "shiftId", date, "areaId", "startsAt", "endsAt", "absenceId", "absentTeacherId", decision, "substituteId") VALUES
      (s1, pass, DATE '2058-09-02', garden, timestamptz '2058-09-02 08:00 UTC', timestamptz '2058-09-02 08:20 UTC', a, anna, 'SUBSTITUTE', bo),
      (s1, hall_pass, DATE '2058-09-09', hall, timestamptz '2058-09-09 09:00 UTC', timestamptz '2058-09-09 09:30 UTC', b, bo, 'NO_COVER', NULL),
      (s2, other_pass, DATE '2058-09-02', away, timestamptz '2058-09-02 08:00 UTC', timestamptz '2058-09-02 08:20 UTC', o, other, 'NO_COVER', NULL);
  END IF;

  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "SupervisionCovers" WHERE "schoolId" = m) THEN
    SELECT id, "userId", "areaId" INTO m_pass, m_teacher, m_area FROM "SupervisionShifts" WHERE "schoolId" = m ORDER BY "createdAt", id LIMIT 1;
    IF m_pass IS NOT NULL THEN
      -- The 9th: the matrix's own absence fixture holds the 2nd.
      INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
      VALUES (m, m_teacher, timestamptz '2030-09-08 22:00 UTC', timestamptz '2030-09-09 22:00 UTC') RETURNING id INTO m_absence;
      INSERT INTO "SupervisionCovers" ("schoolId", "shiftId", date, "areaId", "startsAt", "endsAt", "absenceId", "absentTeacherId", decision)
      VALUES (m, m_pass, DATE '2030-09-09', m_area, timestamptz '2030-09-09 08:00 UTC', timestamptz '2030-09-09 08:20 UTC', m_absence, m_teacher, 'NO_COVER');
    END IF;
  END IF;
END $$;
-- En elev i en tillagd undervisningsgrupp (20261208090000), sections 250–251:
-- 7B's svenska with the teaching group SvA7 joined to it (TG-1), a 7A pupil
-- in SvA7 (P1), a 7A pupil in no group (P2), a 7B pupil (P3), and each one's
-- guardian; 7B's other lessons — one with nothing joined (TG-2), one with
-- another teaching group joined that P1 is not in (TG-3); and another school
-- with its own SvA7 joined to its own lesson (TG-9) and a pupil in it (Q).
-- TG-1 and TG-9 carry a log. Each lesson carries its name in "note".
-- Neither key of StudentGroupMembers nor of CalendarLessonGroups is composite
-- with "schoolId", so the other school also holds two rows that point here
-- (20260822120000 tells how a request could write them): Q in this school's
-- SvA7, and TG-2 with Q's SvA7 joined; and this school holds one naming Q, in
-- its Spanska. And a guardian here (G4) stands in SvA7 by a catalogue error.
-- Last läsår (y0): 6B's lesson TG-0 with SvA6 joined and a log, and a 7A
-- pupil (P5) still in SvA6, as the rollover leaves a membership, with their
-- guardian (G5); a deactivated 7A pupil in SvA7 (P6); and three logins with
-- a row at each school, this school's taking the login first: a pupil here
-- and a teacher there (M1), a pupil at both (M2), a guardian here standing in
-- SvA7 and a pupil there (M3), the other school's pupil rows in its SvA7.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  subj uuid;
  subj2 uuid;
  k7a uuid;
  k7b uuid;
  sva uuid;
  spa uuid;
  k9 uuid;
  sva9 uuid;
  t uuid;
  p1 uuid;
  p2 uuid;
  p3 uuid;
  g1 uuid;
  g2 uuid;
  g3 uuid;
  g4 uuid;
  q uuid;
  l1 uuid;
  l2 uuid;
  l3 uuid;
  l9 uuid;
  y0 uuid;
  k6b uuid;
  sva6 uuid;
  l0 uuid;
  p5 uuid;
  g5 uuid;
  p6 uuid;
  row_id uuid;
  rec record;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-tillagd-grupp-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Tillagd grupp', 'rls-tillagd-grupp-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Tillagd grupp i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'Svenska', 'RLSTG', now()) RETURNING id INTO subj;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'TG7A', 7, now()) RETURNING id INTO k7a;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'TG7B', 7, now()) RETURNING id INTO k7b;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'TG SvA7', 7, 'TEACHING_GROUP', now()) RETURNING id INTO sva;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'TG Spanska', 7, 'TEACHING_GROUP', now()) RETURNING id INTO spa;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s1, 'tillagd-admin@example.invalid', 'Tillagd', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001400', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'tillagd-larare@example.invalid', 'Tillagd', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000001401', true, now()) RETURNING id INTO t;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'tillagd-p1@example.invalid', 'Tillagd', 'Elev SvA', 'STUDENT', '00000000-0000-4000-8000-000000001402', true, k7a, now()) RETURNING id INTO p1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'tillagd-p2@example.invalid', 'Tillagd', 'Elev 7A', 'STUDENT', '00000000-0000-4000-8000-000000001403', true, k7a, now()) RETURNING id INTO p2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'tillagd-p3@example.invalid', 'Tillagd', 'Elev 7B', 'STUDENT', '00000000-0000-4000-8000-000000001404', true, k7b, now()) RETURNING id INTO p3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'tillagd-g1@example.invalid', 'Tillagd', 'Vårdnadshavare SvA', 'GUARDIAN', '00000000-0000-4000-8000-000000001405', true, now()) RETURNING id INTO g1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'tillagd-g2@example.invalid', 'Tillagd', 'Vårdnadshavare 7A', 'GUARDIAN', '00000000-0000-4000-8000-000000001406', true, now()) RETURNING id INTO g2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'tillagd-g3@example.invalid', 'Tillagd', 'Vårdnadshavare 7B', 'GUARDIAN', '00000000-0000-4000-8000-000000001407', true, now()) RETURNING id INTO g3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'tillagd-g4@example.invalid', 'Tillagd', 'Vårdnadshavare i SvA', 'GUARDIAN', '00000000-0000-4000-8000-000000001410', true, now()) RETURNING id INTO g4;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, g1, p1), (s1, g2, p2), (s1, g3, p3);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, sva, p1), (s1, sva, g4);

  -- TG-1: 7B's svenska, SvA7 joined.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, subj, k7b, current_date + 1, (current_date + 1) + time '08:00', (current_date + 1) + time '09:00', 'TG-1', now()) RETURNING id INTO l1;
  -- TG-2: 7B's, nothing joined.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, subj, k7b, current_date + 2, (current_date + 2) + time '08:00', (current_date + 2) + time '09:00', 'TG-2', now()) RETURNING id INTO l2;
  -- TG-3: 7B's, Spanska joined (P1 is not in it).
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, subj, k7b, current_date + 3, (current_date + 3) + time '08:00', (current_date + 3) + time '09:00', 'TG-3', now()) RETURNING id INTO l3;
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (s1, l1, sva), (s1, l3, spa);
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES
    (s1, l1, t, 'LEAD'), (s1, l2, t, 'LEAD'), (s1, l3, t, 'LEAD');
  -- Written by the owner, so the trigger keeps the writer it is given.
  INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic, homework, "writtenById")
  VALUES (s1, l1, 'TG ett', 'TG läxa ett', t);

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Tillagd grupp annan', 'rls-tillagd-grupp-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Annan i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y2;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s2, 'Annan svenska', 'RLSTGA', now()) RETURNING id INTO subj2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'Annan TG7B', 7, now()) RETURNING id INTO k9;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s2, y2, 'Annan TG SvA7', 7, 'TEACHING_GROUP', now()) RETURNING id INTO sva9;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'tillagd-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001409', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'tillagd-annan-q@example.invalid', 'Annan', 'Elev SvA', 'STUDENT', '00000000-0000-4000-8000-000000001408', true, now()) RETURNING id INTO q;
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s2, sva9, q);
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s2, subj2, k9, current_date + 1, (current_date + 1) + time '08:00', (current_date + 1) + time '09:00', 'TG-9', now()) RETURNING id INTO l9;
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (s2, l9, sva9);
  INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic) VALUES (s2, l9, 'TG annan');
  -- Until 20270115090000 this block also planted three rows that point across
  -- the schools (the other school's pupil in this school's group, the other
  -- school's group on this school's lesson, and this school's row naming the
  -- other school's pupil), to prove that no arm counts a row by what it names.
  -- The keys are now composite, the database refuses such a row, and section 330
  -- proves that it does.

  -- Last läsår.
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Tillagd grupp i fjol', current_date - 400, current_date - 31, false, now()) RETURNING id INTO y0;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y0, 'TG6B', 6, now()) RETURNING id INTO k6b;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y0, 'TG SvA6', 6, 'TEACHING_GROUP', now()) RETURNING id INTO sva6;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, subj, k6b, current_date - 100, (current_date - 100) + time '08:00', (current_date - 100) + time '09:00', 'TG-0', now()) RETURNING id INTO l0;
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (s1, l0, sva6);
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s1, l0, t, 'LEAD');
  INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic, "writtenById") VALUES (s1, l0, 'TG noll', t);
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'tillagd-p5@example.invalid', 'Tillagd', 'Elev SvA6', 'STUDENT', '00000000-0000-4000-8000-000000001411', true, k7a, now()) RETURNING id INTO p5;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'tillagd-g5@example.invalid', 'Tillagd', 'Vårdnadshavare SvA6', 'GUARDIAN', '00000000-0000-4000-8000-000000001412', true, now()) RETURNING id INTO g5;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, g5, p5);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, sva6, p5);

  -- A deactivated pupil in SvA7.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'tillagd-p6@example.invalid', 'Tillagd', 'Elev slutat', 'STUDENT', '00000000-0000-4000-8000-000000001413', true, k7a, now()) RETURNING id INTO p6;
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, sva, p6);
  UPDATE "Users" SET "isActive" = false WHERE id = p6;

  -- Logins with a row at each school, as the Flera skolor fixture makes them
  -- (app.login_join names each row): this school's row first.
  FOR rec IN
    SELECT * FROM (VALUES
      ('00000000-0000-4000-8000-000000001414'::uuid, s1, 'STUDENT'::"UserRole", k7a,  sva,  'tillagd-m1-a'),
      ('00000000-0000-4000-8000-000000001414'::uuid, s2, 'TEACHER',             NULL, NULL, 'tillagd-m1-b'),
      ('00000000-0000-4000-8000-000000001415'::uuid, s1, 'STUDENT',             k7a,  sva,  'tillagd-m2-a'),
      ('00000000-0000-4000-8000-000000001415'::uuid, s2, 'STUDENT',             NULL, sva9, 'tillagd-m2-b'),
      ('00000000-0000-4000-8000-000000001416'::uuid, s1, 'GUARDIAN',            NULL, sva,  'tillagd-m3-a'),
      ('00000000-0000-4000-8000-000000001416'::uuid, s2, 'STUDENT',             NULL, sva9, 'tillagd-m3-b')
    ) v(auth_id, school, role, class_id, member_of, label)
  LOOP
    row_id := gen_random_uuid();
    PERFORM set_config('app.login_join', row_id::text, true);
    INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "invitedAt", "updatedAt")
    VALUES (row_id, rec.school, rec.label || '@example.invalid', 'Tillagd', rec.label, rec.role, rec.auth_id, true, rec.class_id, now(), now());
    IF rec.member_of IS NOT NULL THEN
      INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (rec.school, rec.member_of, row_id);
    END IF;
  END LOOP;
  PERFORM set_config('app.login_join', '', true);
END $$;

-- Ersättande grupper (20261211090000), sections 270–274. SvA7 replaces
-- Svenska. 7A: P1 (in SvA7) and P2 (in no replacing group), both placed in
-- the half 7A:1; 7B: P3 (in SvA7). G1 is P1's guardian, G2 P2's, and G12
-- both twins'. The lessons, named in "note":
--   EG-1 7A's svenska            EG-2 7A's matematik
--   EG-3 SvA7's SvA              EG-4 7B's svenska, SvA7 added
--   EG-5 7A's svenska naming P1  EG-6 7B's svenska, 7A added
--   EG-7 7A:1's svenska          EG-8 7A:1's matematik
--   EG-10 7A's engelska           EG-11 SvA7's svenska (its own lesson in the subject)
--   EG-12 7B's svenska, the half 7A:1 added
-- Last läsår (ended): EG Sv6n (a nivågrupp in svenska) and EG SvA6, which
-- replaced Svenska then; P2 is still a member of both, as the rollover leaves
-- a membership, and P3 of SvA6. EG-0 is Sv6n's svenska of that year: P2 is
-- off it (SvA6 replaced it then), and SvA6 takes P2 and P3 off nothing of
-- this year's.
-- P1 is also in EnS7, which replaces Engelska: a pupil in two replacing
-- groups leaves each one's subject only (EG-4 carries SvA7, not EnS7, and
-- stays theirs). EG-1 carries a log; the teacher leads every lesson. Another school has its
-- own SvA7 replacing its svenska, and a login (M) has a pupil row at each:
-- here in 7A and in no replacing group, there in that school's SvA7.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  sv uuid;
  sva uuid;
  ma uuid;
  en uuid;
  rens uuid;
  y0 uuid;
  r6 uuid;
  n6 uuid;
  sv2 uuid;
  k7a uuid;
  k7b uuid;
  half uuid;
  r7 uuid;
  k2 uuid;
  r2 uuid;
  rtom uuid;
  rstod uuid;
  k6a uuid;
  p5 uuid;
  p6 uuid;
  rfd uuid;
  t uuid;
  p1 uuid;
  p2 uuid;
  p3 uuid;
  g1 uuid;
  g2 uuid;
  g12 uuid;
  l uuid;
  rec record;
  row_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-ersattande-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Ersättande', 'rls-ersattande-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Ersättande i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'EG Svenska', 'RLSEGSV', now()) RETURNING id INTO sv;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'EG SvA', 'RLSEGSVA', now()) RETURNING id INTO sva;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'EG Matematik', 'RLSEGMA', now()) RETURNING id INTO ma;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'EG Engelska', 'RLSEGEN', now()) RETURNING id INTO en;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'EG7A', 7, now()) RETURNING id INTO k7a;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'EG7B', 7, now()) RETURNING id INTO k7b;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "halfOfId", "updatedAt")
  VALUES (s1, y, 'EG7A:1', 7, 'TEACHING_GROUP', k7a, now()) RETURNING id INTO half;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "replacesSubjectId", "updatedAt")
  VALUES (s1, y, 'EG SvA7', 7, 'TEACHING_GROUP', sv, now()) RETURNING id INTO r7;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "replacesSubjectId", "updatedAt")
  VALUES (s1, y, 'EG EnS7', 7, 'TEACHING_GROUP', en, now()) RETURNING id INTO rens;
  -- A second group replacing svenska, for P3, who is also in SvA7: P3 keeps
  -- the lessons that carry either (SvA7's own EG-11, 7B's EG-4 with SvA7).
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "replacesSubjectId", "updatedAt")
  VALUES (s1, y, 'EG SvA7 stöd', 7, 'TEACHING_GROUP', sv, now()) RETURNING id INTO rstod;
  -- Svenska fördjupning, a teaching group (not a half) that P1 is placed in:
  -- P1 keeps its svenska (EG-13), SvA7 or not.
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'EG Sv7 fördjupning', 7, 'TEACHING_GROUP', now()) RETURNING id INTO rfd;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s1, 'eg-admin@example.invalid', 'EG', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001500', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'eg-larare@example.invalid', 'EG', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-000000001501', true, now()) RETURNING id INTO t;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'eg-p1@example.invalid', 'EG', 'Elev SvA', 'STUDENT', '00000000-0000-4000-8000-000000001502', true, k7a, now()) RETURNING id INTO p1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'eg-p2@example.invalid', 'EG', 'Elev 7A', 'STUDENT', '00000000-0000-4000-8000-000000001503', true, k7a, now()) RETURNING id INTO p2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'eg-p3@example.invalid', 'EG', 'Elev 7B SvA', 'STUDENT', '00000000-0000-4000-8000-000000001504', true, k7b, now()) RETURNING id INTO p3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'eg-g1@example.invalid', 'EG', 'Vårdnadshavare SvA', 'GUARDIAN', '00000000-0000-4000-8000-000000001505', true, now()) RETURNING id INTO g1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'eg-g2@example.invalid', 'EG', 'Vårdnadshavare 7A', 'GUARDIAN', '00000000-0000-4000-8000-000000001506', true, now()) RETURNING id INTO g2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'eg-g12@example.invalid', 'EG', 'Vårdnadshavare tvillingar', 'GUARDIAN', '00000000-0000-4000-8000-000000001507', true, now()) RETURNING id INTO g12;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s1, g1, p1), (s1, g2, p2), (s1, g12, p1), (s1, g12, p2);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES
    (s1, r7, p1), (s1, r7, p3), (s1, half, p1), (s1, half, p2), (s1, rens, p1), (s1, rstod, p3), (s1, rfd, p1);

  FOR rec IN SELECT * FROM (VALUES
    ('EG-1', sv,  k7a,  NULL::uuid, NULL::uuid, 1),
    ('EG-2', ma,  k7a,  NULL,       NULL,       1),
    ('EG-3', sva, r7,   NULL,       NULL,       2),
    ('EG-4', sv,  k7b,  r7,         NULL,       2),
    ('EG-5', sv,  k7a,  NULL,       p1,         3),
    ('EG-6', sv,  k7b,  k7a,        NULL,       3),
    ('EG-7', sv,  half, NULL,       NULL,       4),
    ('EG-8', ma,  half, NULL,       NULL,       4),
    ('EG-10', en, k7a,  NULL,       NULL,       5),
    ('EG-11', sv, r7,   NULL,       NULL,       5),
    ('EG-12', sv, k7b,  half,       NULL,       6),
    ('EG-13', sv, rfd,  NULL,       NULL,       6),
    ('EG-14', sv, k7a,  rens,       NULL,       6)
  ) v(note, subject, grp, extra, named, day_offset) LOOP
    INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
    VALUES (s1, rec.subject, rec.grp, current_date + rec.day_offset,
            (current_date + rec.day_offset) + time '08:00', (current_date + rec.day_offset) + time '09:00', rec.note, now())
    RETURNING id INTO l;
    IF rec.extra IS NOT NULL THEN
      INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (s1, l, rec.extra);
    END IF;
    IF rec.named IS NOT NULL THEN
      INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES (s1, l, rec.named);
    END IF;
    INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s1, l, t, 'LEAD');
    IF rec.note = 'EG-1' THEN
      INSERT INTO "LessonLogs" ("schoolId", "calendarLessonId", topic, homework, "writtenById")
      VALUES (s1, l, 'EG ett', 'EG läxa ett', t);
    END IF;
  END LOOP;

  -- Last läsår.
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Ersättande i fjol', current_date - 400, current_date - 31, false, now()) RETURNING id INTO y0;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "replacesSubjectId", "updatedAt")
  VALUES (s1, y0, 'EG SvA6', 6, 'TEACHING_GROUP', sv, now()) RETURNING id INTO r6;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y0, 'EG Sv6n', 6, 'TEACHING_GROUP', now()) RETURNING id INTO n6;
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, r6, p2), (s1, n6, p2), (s1, r6, p3);
  -- EG-15 is this year's 7B svenska with last year's SvA6 added: SvA6 keeps
  -- nobody on a lesson of another läsår, so P3 (in SvA6 then, SvA7 now)
  -- leaves it, and P2 (in SvA6 then, in no replacing group now) reads it.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, sv, k7b, current_date + 6, (current_date + 6) + time '10:00', (current_date + 6) + time '11:00', 'EG-15', now())
  RETURNING id INTO l;
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (s1, l, r6);
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s1, l, t, 'LEAD');
  -- P5's home row names EG Sv7 fördjupning, a teaching group (the API's
  -- user update allowed it before 20261211090000's release refused it), and
  -- P5 is in SvA7. Not a member of the fördjupning, P5 is not placed in it,
  -- and leaves its svenska (EG-13) as every reader says.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'eg-p5@example.invalid', 'EG', 'Elev hemma i en undervisningsgrupp', 'STUDENT', '00000000-0000-4000-8000-000000001510', true, rfd, now())
  RETURNING id INTO p5;
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, r7, p5);
  -- P6 has left the school: deactivated, at home in 7A and in SvA7.
  -- Reactivated, P6 rejoins every exception of 7A's svenska (Elevlistan i
  -- uppföljningen, RLS 286n).
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'eg-p6@example.invalid', 'EG', 'Elev inaktiv SvA', 'STUDENT', '00000000-0000-4000-8000-000000001511', false, k7a, now()) RETURNING id INTO p6;
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, r7, p6);
  -- EG-0 is last year's class's svenska, with Sv6n added: P2 reaches it
  -- through Sv6n, and last year's SvA6 takes P2 off it (a teaching group
  -- added to a lesson keeps nobody on; only the lesson's own one does).
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y0, 'EG6A', 6, now()) RETURNING id INTO k6a;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s1, sv, k6a, current_date - 100, (current_date - 100) + time '08:00', (current_date - 100) + time '09:00', 'EG-0', now())
  RETURNING id INTO l;
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (s1, l, n6);
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s1, l, t, 'LEAD');

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Ersättande annan', 'rls-ersattande-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Ersättande annan i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y2;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s2, 'EG annan svenska', 'RLSEGSV2', now()) RETURNING id INTO sv2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'EG annan 7A', 7, now()) RETURNING id INTO k2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "replacesSubjectId", "updatedAt")
  VALUES (s2, y2, 'EG annan SvA7', 7, 'TEACHING_GROUP', sv2, now()) RETURNING id INTO r2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'eg-annan-admin@example.invalid', 'EG annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-000000001508', true, now());
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s2, sv2, k2, current_date + 1, (current_date + 1) + time '08:00', (current_date + 1) + time '09:00', 'EG-9', now());

  -- A group that replaces svenska, has no lessons and, since 20270115090000, no
  -- member of the other school either: the other school's administrator could
  -- once write a row naming this group and P2 (its insert arm checked the row's
  -- school alone and the keys were not composite), and the fixture planted one
  -- to prove that the helper and the calendar feed (both DEFINER, past the
  -- member arms) did not read it. The database refuses that row now (section 330).
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "replacesSubjectId", "updatedAt")
  VALUES (s1, y, 'EG SvA7 tom', 7, 'TEACHING_GROUP', sv, now()) RETURNING id INTO rtom;

  -- M: a pupil here in 7A, and there in 7A and that school's SvA7.
  FOR rec IN SELECT * FROM (VALUES
    (s1, k7a, NULL::uuid, 'eg-m-a'),
    (s2, k2,  r2,         'eg-m-b')
  ) v(school, class_id, member_of, label) LOOP
    row_id := gen_random_uuid();
    PERFORM set_config('app.login_join', row_id::text, true);
    INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "invitedAt", "updatedAt")
    VALUES (row_id, rec.school, rec.label || '@example.invalid', 'EG', rec.label, 'STUDENT',
            '00000000-0000-4000-8000-000000001509', true, rec.class_id, now(), now());
    IF rec.member_of IS NOT NULL THEN
      INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (rec.school, rec.member_of, row_id);
    END IF;
  END LOOP;
  PERFORM set_config('app.login_join', '', true);
END $$;

-- Huvudman (20261212090000), sections 260–268. Huvudmannen H ("RLS Kommun")
-- owns school A (the seed's), rls-roller-school and rls-huvudman-c, whose
-- staff must sign in with the school account; it has asked for school B
-- (rls-fixture-school) and rls-huvudman-d, which has a decider of its own.
-- H2 ("RLS Annan huvudman") owns nothing and has asked for the roller
-- school, which H owns: a state the functions never make (an answer deletes
-- every question, and an owned school cannot be asked for), planted so that
-- section 116's matrix reads a question in the roller school and section 265
-- has a yes to refuse. Logins, sorting last by authId:
--
--   …0260  P, planerare in H, no row anywhere
--   …0261  K, kommunadministratör in H, no row anywhere
--   …0262  X, a deactivated planerare in H
--   …0263  Q, planerare in H2
--   …0264  L, planerare in H, and a teacher with a row of their own at A
--   …0265  G, planerare in H, with a deactivated guardian row in the roller
--          school (no active row there: H's reader there)
--   …0266  rls-huvudman-d's full administrator (its decider), no member
--   …0267  rls-huvudman-d's schemaläggare, no member
--   …0268  K2, kommunadministratör in H2
--   …0269  rls-huvudman-c's full administrator (its decider), no member
--
-- Keys: H's live key (sh_ + 48 × 'a'), H's revoked key, H2's live key.
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  b uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school');
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
  c uuid;
  d uuid;
  h uuid;
  h2 uuid;
  k uuid;
  k2 uuid;
  row_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Huvudmen" WHERE "organisationNumber" = '2121000001') THEN
    RETURN;
  END IF;
  IF a IS NULL OR b IS NULL OR m IS NULL THEN
    RAISE EXCEPTION 'huvudman: schools A, B and rls-roller-school must exist first';
  END IF;

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('RLS Huvudman C', 'rls-huvudman-c', 'Europe/Stockholm', now())
  RETURNING id INTO c;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('RLS Huvudman D', 'rls-huvudman-d', 'Europe/Stockholm', now())
  RETURNING id INTO d;
  INSERT INTO "SchoolSignInMethods" ("schoolId", provider, domains, "entraTenantId", "ssoOnlyForStaff", "updatedAt")
  VALUES (c, 'azure', ARRAY['rls-huvudman-c.example'], '7b0c2a9e-3c1d-4e5f-8a6b-0c1d2e3f4a5d', true, now());

  INSERT INTO "Huvudmen" (name, "organisationNumber", "municipalityCode") VALUES ('RLS Kommun', '2121000001', '9901')
  RETURNING id INTO h;
  INSERT INTO "Huvudmen" (name, "organisationNumber") VALUES ('RLS Annan huvudman', '2121000002')
  RETURNING id INTO h2;

  INSERT INTO "HuvudmanMembers" ("huvudmanId", "authId", email, "firstName", "lastName", role, "isActive", "invitedAt")
  VALUES (h,  'fe000000-0000-4000-8000-000000000260', 'hm-p@example.invalid',  'Huvudman', 'Planerare',      'PLANERARE',           true,  now()),
         (h,  'fe000000-0000-4000-8000-000000000261', 'hm-k@example.invalid',  'Huvudman', 'Kommunadmin',    'KOMMUNADMINISTRATOR', true,  now()),
         (h,  'fe000000-0000-4000-8000-000000000262', 'hm-x@example.invalid',  'Huvudman', 'Avaktiverad',    'PLANERARE',           false, now()),
         (h2, 'fe000000-0000-4000-8000-000000000263', 'hm-q@example.invalid',  'Annan',    'Planerare',      'PLANERARE',           true,  now()),
         (h,  'fe000000-0000-4000-8000-000000000264', 'hm-l@example.invalid',  'Huvudman', 'Lärare',         'PLANERARE',           true,  now()),
         (h,  'fe000000-0000-4000-8000-000000000265', 'hm-g@example.invalid',  'Huvudman', 'Vårdnadshavare', 'PLANERARE',           true,  now()),
         (h2, 'fe000000-0000-4000-8000-000000000268', 'hm-k2@example.invalid', 'Annan',    'Kommunadmin',    'KOMMUNADMINISTRATOR', true,  now()),
         (h,  NULL,                                   'hm-new@example.invalid', 'Huvudman', 'Inbjuds',       'PLANERARE',           true,  NULL);
  SELECT id INTO k FROM "HuvudmanMembers" WHERE "authId" = 'fe000000-0000-4000-8000-000000000261';
  SELECT id INTO k2 FROM "HuvudmanMembers" WHERE "authId" = 'fe000000-0000-4000-8000-000000000268';

  -- L's own teacher row at A, G's deactivated guardian row in the roller
  -- school, and D's two administrators.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "invitedAt", "updatedAt")
  VALUES (a, 'hm-l-a@example.invalid', 'Huvudman', 'Lärare', 'TEACHER', 'fe000000-0000-4000-8000-000000000264', true, now(), now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "invitedAt", "updatedAt")
  VALUES (m, 'hm-g-m@example.invalid', 'Huvudman', 'Vårdnadshavare', 'GUARDIAN', 'fe000000-0000-4000-8000-000000000265', true, now(), now())
  RETURNING id INTO row_id;
  UPDATE "Users" SET "isActive" = false WHERE id = row_id;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "invitedAt", "updatedAt")
  VALUES (d, 'hm-d-full@example.invalid',  'Skola D', 'Rektor',        'SCHOOL_ADMIN', 'FULL',          'fe000000-0000-4000-8000-000000000266', true, now(), now()),
         (d, 'hm-d-schema@example.invalid', 'Skola D', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', 'fe000000-0000-4000-8000-000000000267', true, now(), now()),
         (c, 'hm-c-full@example.invalid',  'Skola C', 'Rektor',        'SCHOOL_ADMIN', 'FULL',          'fe000000-0000-4000-8000-000000000269', true, now(), now());

  INSERT INTO "HuvudmanSchools" ("schoolId", "huvudmanId", "requestedById")
  VALUES (a, h, k), (m, h, k), (c, h, k);
  INSERT INTO "HuvudmanSchoolRequests" ("huvudmanId", "schoolId", "requestedById")
  VALUES (h, b, k), (h, d, k), (h2, m, k2);
  INSERT INTO "HuvudmanSchoolEvents" ("huvudmanId", "schoolId", kind, "byMemberId")
  VALUES (h, a, 'REQUESTED', k), (h, m, 'REQUESTED', k), (h, c, 'REQUESTED', k),
         (h, b, 'REQUESTED', k), (h, d, 'REQUESTED', k), (h2, m, 'REQUESTED', k2);
  INSERT INTO "HuvudmanSchoolEvents" ("huvudmanId", "schoolId", kind, "byUserId")
  VALUES (h, a, 'JOINED', NULL), (h, m, 'JOINED', (SELECT id FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105')),
         (h, c, 'JOINED', NULL);

  INSERT INTO "HuvudmanApiKeys" ("huvudmanId", name, "keyHash", scopes, "createdById")
  VALUES (h,  'RLS H nyckel',          encode(sha256(convert_to('sh_' || repeat('a', 48), 'UTF8')), 'hex'),
          ARRAY['organisations.read', 'persons.read', 'groups.read'], k),
         (h,  'RLS H återkallad',      encode(sha256(convert_to('sh_' || repeat('b', 48), 'UTF8')), 'hex'),
          ARRAY['persons.read'], k),
         (h2, 'RLS H2 nyckel',         encode(sha256(convert_to('sh_' || repeat('c', 48), 'UTF8')), 'hex'),
          ARRAY['persons.read'], k2);
  UPDATE "HuvudmanApiKeys" SET "revokedAt" = now() WHERE name = 'RLS H återkallad';
END $$;

-- Delade lokaler och lärare (20261217090000), sections 275–279. Huvudmannen
-- H owns school A (the seed's), rls-roller-school (M) and rls-huvudman-c (C);
-- B (rls-fixture-school) and rls-huvudman-d (D) have only H's question.
-- Logins, each row joining the login as the gateway's invitation does:
--
--   …2750 T  a teacher at A (older), at M and at C: shared at all three,
--            each school's row marked towards the other two. A plans T (a
--            timplanspost) and has a lesson of T's, Mon 08:00–09:00. M has
--            four: Tue 10:00–11:00 every week, Thu 13:00–14:00 odd weeks
--            2030-09-02..2030-12-20, a parked Wed 09:00–10:00, and Fri
--            08:00–09:00 as co-teacher beside M's teacher (…0111).
--   …2751 U  a teacher at A and at D (not H's): not shared.
--   …2752 V  a teacher at A and a guardian at M: not shared.
--   …2753 W  a teacher at A and a deactivated teacher at M: not shared.
--   …2755 Z  a guardian at A and a teacher at M: not shared.
--   …2756 Q  a deactivated teacher at A and a teacher at M: not shared.
--            U, V, W, Z and Q are marked both ways, so that each rule alone
--            keeps them apart.
--   …2757 K  a teacher at A and at M, marked by A towards M and not by M.
--   …2758 L  a teacher at A and at M, marked by M towards A and not by A.
--   …2759 N  a teacher at A, at M and at C, marked by A towards M, by M
--            towards C and by C towards A: no pair has both marks.
--            A plans U, V, W, Z, Q, K, L and N, and each has a lesson at
--            the other school (V's planted on the guardian row and Z's at A
--            on the guardian row, which no API writes), so that each rule
--            alone keeps that lesson from A.
--   …2754 Y  a teacher at A that A plans nothing for, and at M with a lesson
--            Mon 09:00–10:00: shared, and none of M's times A's to read.
--   …2760 P  a teacher at A and at M, shared, whom A plans only through a
--            teacher's share of a timplanspost of somebody else's, with a
--            lesson at M Wed 08:00–09:00.
--
-- Restid A–M 15 minutes, set by M (so section 116's matrix has M's row).
-- Salslån: M's room "Roller hall" for A, whose own room for it is "Roller
-- hall (lånad)": APPROVED Tue 10:00–11:30 and PENDING Wed 13:00–14:00, both
-- 2030-08-19..2031-06-13.
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
  c uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-huvudman-c');
  d uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-huvudman-d');
  rec record;
  row_id uuid;
  a_year uuid;
  a_subj uuid;
  a_grp uuid;
  m_year uuid;
  m_subj uuid;
  m_grp uuid;
  m_teacher uuid;
  hall uuid;
  local_hall uuid;
  m_admin uuid;
  a_admin uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Users" WHERE "authId" = 'fe000000-0000-4000-8000-000000002750') THEN
    RETURN;
  END IF;
  IF a IS NULL OR m IS NULL OR c IS NULL OR d IS NULL
     OR NOT EXISTS (SELECT 1 FROM "HuvudmanSchools" WHERE "schoolId" = m) THEN
    RAISE EXCEPTION 'delade: the huvudman''s fixtures must exist first';
  END IF;

  FOR rec IN
    SELECT * FROM (VALUES
      ('fe000000-0000-4000-8000-000000002750'::uuid, a, 'TEACHER'::"UserRole", true,  timestamptz '2026-01-01', 'delade-t-a'),
      ('fe000000-0000-4000-8000-000000002750'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-t-m'),
      ('fe000000-0000-4000-8000-000000002750'::uuid, c, 'TEACHER',             true,  timestamptz '2026-03-01', 'delade-t-c'),
      ('fe000000-0000-4000-8000-000000002751'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-u-a'),
      ('fe000000-0000-4000-8000-000000002751'::uuid, d, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-u-d'),
      ('fe000000-0000-4000-8000-000000002752'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-v-a'),
      ('fe000000-0000-4000-8000-000000002752'::uuid, m, 'GUARDIAN',            true,  timestamptz '2026-02-01', 'delade-v-m'),
      ('fe000000-0000-4000-8000-000000002753'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-w-a'),
      ('fe000000-0000-4000-8000-000000002753'::uuid, m, 'TEACHER',             false, timestamptz '2026-02-01', 'delade-w-m'),
      ('fe000000-0000-4000-8000-000000002754'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-y-a'),
      ('fe000000-0000-4000-8000-000000002754'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-y-m'),
      ('fe000000-0000-4000-8000-000000002755'::uuid, a, 'GUARDIAN',            true,  timestamptz '2026-01-01', 'delade-z-a'),
      ('fe000000-0000-4000-8000-000000002755'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-z-m'),
      ('fe000000-0000-4000-8000-000000002756'::uuid, a, 'TEACHER',             false, timestamptz '2026-01-01', 'delade-q-a'),
      ('fe000000-0000-4000-8000-000000002756'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-q-m'),
      ('fe000000-0000-4000-8000-000000002757'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-k-a'),
      ('fe000000-0000-4000-8000-000000002757'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-k-m'),
      ('fe000000-0000-4000-8000-000000002758'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-l-a'),
      ('fe000000-0000-4000-8000-000000002758'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-l-m'),
      ('fe000000-0000-4000-8000-000000002759'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-n-a'),
      ('fe000000-0000-4000-8000-000000002759'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-n-m'),
      ('fe000000-0000-4000-8000-000000002759'::uuid, c, 'TEACHER',             true,  timestamptz '2026-03-01', 'delade-n-c'),
      ('fe000000-0000-4000-8000-000000002760'::uuid, a, 'TEACHER',             true,  timestamptz '2026-01-01', 'delade-p-a'),
      ('fe000000-0000-4000-8000-000000002760'::uuid, m, 'TEACHER',             true,  timestamptz '2026-02-01', 'delade-p-m')
    ) v(auth_id, school, role, active, created, label)
  LOOP
    row_id := gen_random_uuid();
    PERFORM set_config('app.login_join', row_id::text, true);
    INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId",
                         "isActive", "invitedAt", "createdAt", "updatedAt")
    VALUES (row_id, rec.school, rec.label || '@example.invalid', 'Delade', rec.label, rec.role,
            rec.auth_id, true, rec.created, rec.created, now());
    IF NOT rec.active THEN
      UPDATE "Users" SET "isActive" = false WHERE id = row_id;
    END IF;
  END LOOP;
  PERFORM set_config('app.login_join', '', true);

  -- The marks: each school's word about its own row towards another.
  INSERT INTO "SharedTeacherMarks" ("schoolId", "teacherId", "withSchoolId")
  SELECT u."schoolId", u.id, v.towards
    FROM (VALUES
      ('fe000000-0000-4000-8000-000000002750'::uuid, a, m), ('fe000000-0000-4000-8000-000000002750'::uuid, a, c),
      ('fe000000-0000-4000-8000-000000002750'::uuid, m, a), ('fe000000-0000-4000-8000-000000002750'::uuid, m, c),
      ('fe000000-0000-4000-8000-000000002750'::uuid, c, a), ('fe000000-0000-4000-8000-000000002750'::uuid, c, m),
      ('fe000000-0000-4000-8000-000000002751'::uuid, a, d), ('fe000000-0000-4000-8000-000000002751'::uuid, d, a),
      ('fe000000-0000-4000-8000-000000002752'::uuid, a, m), ('fe000000-0000-4000-8000-000000002752'::uuid, m, a),
      ('fe000000-0000-4000-8000-000000002753'::uuid, a, m), ('fe000000-0000-4000-8000-000000002753'::uuid, m, a),
      ('fe000000-0000-4000-8000-000000002754'::uuid, a, m), ('fe000000-0000-4000-8000-000000002754'::uuid, m, a),
      ('fe000000-0000-4000-8000-000000002755'::uuid, a, m), ('fe000000-0000-4000-8000-000000002755'::uuid, m, a),
      ('fe000000-0000-4000-8000-000000002756'::uuid, a, m), ('fe000000-0000-4000-8000-000000002756'::uuid, m, a),
      ('fe000000-0000-4000-8000-000000002757'::uuid, a, m),
      ('fe000000-0000-4000-8000-000000002758'::uuid, m, a),
      ('fe000000-0000-4000-8000-000000002759'::uuid, a, m), ('fe000000-0000-4000-8000-000000002759'::uuid, m, c),
      ('fe000000-0000-4000-8000-000000002759'::uuid, c, a),
      ('fe000000-0000-4000-8000-000000002760'::uuid, a, m), ('fe000000-0000-4000-8000-000000002760'::uuid, m, a)
    ) v(auth_id, school, towards)
    JOIN "Users" u ON u."authId" = v.auth_id AND u."schoolId" = v.school;

  SELECT id INTO a_year FROM "AcademicYears" WHERE "schoolId" = a ORDER BY "startDate" LIMIT 1;
  -- A subject of its own, so that the post below is the only one of its kind.
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (a, 'Delade ämne', 'RLSD', now()) RETURNING id INTO a_subj;
  SELECT id INTO a_grp FROM "StudentGroups" WHERE "schoolId" = a AND "academicYearId" = a_year ORDER BY name LIMIT 1;
  SELECT id INTO m_year FROM "AcademicYears" WHERE "schoolId" = m AND name = 'Roller 2030/31';
  SELECT id INTO m_subj FROM "Subjects" WHERE "schoolId" = m AND code = 'RLSR';
  SELECT id INTO m_grp FROM "StudentGroups" WHERE "schoolId" = m AND name = 'Roller 7A';
  SELECT id INTO m_teacher FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000111';
  IF a_year IS NULL OR a_subj IS NULL OR a_grp IS NULL OR m_year IS NULL OR m_subj IS NULL OR m_grp IS NULL OR m_teacher IS NULL THEN
    RAISE EXCEPTION 'delade: school A''s or the roller school''s year, subject, group or teacher is missing';
  END IF;

  -- A plans T: a timplanspost and a lesson.
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "updatedAt")
  SELECT a, a_year, a_subj, a_grp, u.id, 1, now() FROM "Users" u WHERE u."authId" = 'fe000000-0000-4000-8000-000000002750' AND u."schoolId" = a;
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  SELECT a, a_year, a_subj, a_grp, u.id, 1, '08:00', '09:00', now() FROM "Users" u WHERE u."authId" = 'fe000000-0000-4000-8000-000000002750' AND u."schoolId" = a;

  -- A plans U, V, W, Z (on the guardian row), Q, K, L and N too.
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  SELECT a, a_year, a_subj, a_grp, u.id, v.dow, v.st, v.st + interval '1 hour', now()
    FROM (VALUES ('fe000000-0000-4000-8000-000000002751'::uuid, 4, time '14:00'), ('fe000000-0000-4000-8000-000000002752'::uuid, 3, time '14:00'),
                 ('fe000000-0000-4000-8000-000000002753'::uuid, 2, time '14:00'), ('fe000000-0000-4000-8000-000000002755'::uuid, 5, time '14:00'),
                 ('fe000000-0000-4000-8000-000000002756'::uuid, 1, time '14:00'), ('fe000000-0000-4000-8000-000000002757'::uuid, 1, time '15:00'),
                 ('fe000000-0000-4000-8000-000000002758'::uuid, 2, time '15:00'), ('fe000000-0000-4000-8000-000000002759'::uuid, 3, time '15:00')) v(auth_id, dow, st)
    JOIN "Users" u ON u."authId" = v.auth_id AND u."schoolId" = a;
  -- A plans P only through a teacher's share of a post nobody teaches.
  WITH post AS (
    INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "updatedAt")
    SELECT a, a_year, a_subj, g.id, 2, now()
      FROM "StudentGroups" g WHERE g."schoolId" = a AND g."academicYearId" = a_year AND g.id <> a_grp ORDER BY g.name LIMIT 1
    RETURNING id, "minutesPerLesson")
  INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt")
  SELECT a, post.id, u.id, 1, post."minutesPerLesson", now()
    FROM post JOIN "Users" u ON u."authId" = 'fe000000-0000-4000-8000-000000002760' AND u."schoolId" = a;

  -- U's lesson at D, in a year of D's own.
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (d, 'Delade D 2030/31', '2030-08-15', '2031-06-15', true, now()) RETURNING id INTO row_id;
  WITH s AS (INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (d, 'Delade D ämne', 'RLSDD', now()) RETURNING id),
       g AS (INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
             VALUES (d, row_id, 'Delade D 7A', 7, now()) RETURNING id)
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  SELECT d, row_id, s.id, g.id, u.id, 2, '12:00', '13:00', now()
    FROM s, g, "Users" u WHERE u."authId" = 'fe000000-0000-4000-8000-000000002751' AND u."schoolId" = d;

  -- M's lessons of T, of Y, of W (deactivated), on V's guardian row, and of
  -- Z, Q, K, L, N and P.
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId",
                               "dayOfWeek", "startTime", "endTime", recurrence, "startDate", "endDate", "isParked", "updatedAt")
  SELECT m, m_year, m_subj, m_grp, CASE WHEN v.co THEN m_teacher ELSE u.id END, CASE WHEN v.co THEN u.id END,
         v.dow, v.st, v.en, v.rec::"LessonRecurrence", v.sd, v.ed, v.parked, now()
    FROM (VALUES
      ('fe000000-0000-4000-8000-000000002750'::uuid, 2, time '10:00', time '11:00', 'ALL_WEEKS', NULL::date, NULL::date, false, false),
      ('fe000000-0000-4000-8000-000000002750'::uuid, 4, time '13:00', time '14:00', 'ODD_WEEKS', date '2030-09-02', date '2030-12-20', false, false),
      ('fe000000-0000-4000-8000-000000002750'::uuid, 3, time '09:00', time '10:00', 'ALL_WEEKS', NULL, NULL, true, false),
      ('fe000000-0000-4000-8000-000000002750'::uuid, 5, time '08:00', time '09:00', 'ALL_WEEKS', NULL, NULL, false, true),
      -- Monday 16:00: the class of M's other fixture lessons has a lesson at 09:00, and a class is held once at a time (the trigger of 20270331090000).
      ('fe000000-0000-4000-8000-000000002754'::uuid, 1, time '16:00', time '17:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002753'::uuid, 1, time '11:00', time '12:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002752'::uuid, 1, time '13:00', time '14:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002755'::uuid, 2, time '13:00', time '14:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002756'::uuid, 2, time '14:00', time '15:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002757'::uuid, 2, time '15:00', time '16:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002758'::uuid, 4, time '08:00', time '09:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002759'::uuid, 4, time '09:00', time '10:00', 'ALL_WEEKS', NULL, NULL, false, false),
      ('fe000000-0000-4000-8000-000000002760'::uuid, 3, time '08:00', time '09:00', 'ALL_WEEKS', NULL, NULL, false, false)
    ) v(auth_id, dow, st, en, rec, sd, ed, parked, co)
    JOIN "Users" u ON u."authId" = v.auth_id AND u."schoolId" = m;

  -- Restid A–M, set by M.
  INSERT INTO "SchoolTravelTimes" ("schoolAId", "schoolBId", minutes, "setBySchoolId")
  VALUES (least(a, m), greatest(a, m), 15, m);

  -- Salslån: M's hall for A.
  SELECT id INTO m_admin FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  SELECT id INTO a_admin FROM "Users" WHERE "schoolId" = a AND role = 'SCHOOL_ADMIN' AND "isActive" ORDER BY "createdAt", id LIMIT 1;
  INSERT INTO "Rooms" ("schoolId", name, capacity, "updatedAt") VALUES (m, 'Roller hall', 60, now()) RETURNING id INTO hall;
  INSERT INTO "Rooms" ("schoolId", name, capacity, "updatedAt") VALUES (a, 'Roller hall (lånad)', 60, now()) RETURNING id INTO local_hall;
  INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime",
                           "startDate", "endDate", status, note, "requestedById", "decidedById", "decidedAt")
  VALUES (m, hall, a, local_hall, 2, '10:00', '11:30', '2030-08-19', '2031-06-13', 'APPROVED', 'Idrott åk 7', a_admin, m_admin, now()),
         (m, hall, a, local_hall, 3, '13:00', '14:00', '2030-08-19', '2031-06-13', 'PENDING', NULL, a_admin, NULL, NULL);
END $$;

-- Vikariefrågan (20270102091000), the matrix school's rows: one open request
-- for the lesson its decision is on, to its teacher (unanswered), and the
-- teacher's confirmation, so the role matrix (section 116) has a row of each
-- of the four tables to probe. A block of its own, planted once.
DO $$
DECLARE
  m uuid;
  admin uuid; teacher uuid; cl uuid; absence uuid; req uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "CoverRequests" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT c."calendarLessonId", c."absenceId", c."absentTeacherId" INTO cl, absence, teacher
    FROM "TeacherAbsenceCovers" c WHERE c."schoolId" = m ORDER BY c."calendarLessonId" LIMIT 1;
  SELECT id INTO admin FROM "Users" WHERE "schoolId" = m AND role = 'SCHOOL_ADMIN' ORDER BY "authId" LIMIT 1;
  IF cl IS NULL OR admin IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school has no decision or no administrator for a cover request';
  END IF;
  INSERT INTO "CoverRequests" ("schoolId", "requestedByUserId", "expiresAt")
  VALUES (m, admin, now() + interval '10 years') RETURNING id INTO req;
  INSERT INTO "CoverRequestLessons" ("schoolId", "requestId", "absenceId", "calendarLessonId") VALUES (m, req, absence, cl);
  INSERT INTO "CoverRequestRecipients" ("schoolId", "requestId", "userId") VALUES (m, req, teacher);
  INSERT INTO "CoverConfirmations" ("schoolId", "absenceId", "calendarLessonId", "userId") VALUES (m, absence, cl, teacher);
END $$;

-- Vikariefrågan (20270102091000), for section 319 (gallring). The läslogg
-- school has decided to keep vikarieförfrågningar 12 months (two days ago);
-- it has a request that ended 13 months ago (due), one that ended 11 months
-- ago (not due), an OPEN one and a confirmation 13 months old. All planted
-- once, as the owner: 13 and 11 months against 12 do not age past the
-- cutoff between two runs. Nothing is planted in the gallring school or the
-- second school: sections 83 and 28 count their absences.
DO $$
DECLARE
  l uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-laslogg-school');
  admin uuid; t122 uuid; t126 uuid; lesson uuid; absence uuid; absence2 uuid; absence3 uuid;
  r_old uuid := 'c0000000-0000-4000-8000-0000000d4001';
  r_new uuid := 'c0000000-0000-4000-8000-0000000d4002';
  r_open uuid := 'c0000000-0000-4000-8000-0000000d4003';
  -- Still OPEN, though its time ran out 13 months ago: the job that ends it was off.
  r_stale uuid := 'c0000000-0000-4000-8000-0000000d4004';
BEGIN
  IF l IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the läslogg school is missing for the cover requests';
  END IF;
  IF EXISTS (SELECT 1 FROM "CoverRequests" WHERE id = r_old) THEN
    RETURN;
  END IF;
  SELECT id INTO admin FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000121';
  SELECT id INTO t122 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000122';
  SELECT id INTO t126 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000126';
  SELECT id INTO lesson FROM "CalendarLessons" WHERE "schoolId" = l ORDER BY id LIMIT 1;
  IF admin IS NULL OR t122 IS NULL OR t126 IS NULL OR lesson IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the läslogg school lacks the people or the lesson for the cover requests';
  END IF;

  -- The absences are long past (and withdrawn), so they overlap no other the suite plants.
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", status, "withdrawnAt", "createdAt", "updatedAt")
  VALUES (l, t126, now() - interval '14 months', now() - interval '14 months' + interval '1 day', 'WITHDRAWN', now() - interval '14 months', now() - interval '14 months', now())
  RETURNING id INTO absence;
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", status, "withdrawnAt", "createdAt", "updatedAt")
  VALUES (l, t126, now() - interval '15 months', now() - interval '15 months' + interval '1 day', 'WITHDRAWN', now() - interval '15 months', now() - interval '15 months', now())
  RETURNING id INTO absence2;
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", status, "withdrawnAt", "createdAt", "updatedAt")
  VALUES (l, t126, now() - interval '16 months', now() - interval '16 months' + interval '1 day', 'WITHDRAWN', now() - interval '16 months', now() - interval '16 months', now())
  RETURNING id INTO absence3;

  INSERT INTO "CoverRequests" (id, "schoolId", "requestedByUserId", status, "createdAt", "expiresAt", "closedAt")
  VALUES (r_old, l, admin, 'EXPIRED', now() - interval '13 months' - interval '1 hour', now() - interval '13 months', now() - interval '13 months'),
         (r_new, l, admin, 'EXPIRED', now() - interval '11 months' - interval '1 hour', now() - interval '11 months', now() - interval '11 months');
  INSERT INTO "CoverRequests" (id, "schoolId", "requestedByUserId", status, "createdAt", "expiresAt")
  VALUES (r_open, l, admin, 'OPEN', now() - interval '1 hour', now() + interval '10 years'),
         (r_stale, l, admin, 'OPEN', now() - interval '13 months' - interval '1 hour', now() - interval '13 months');
  INSERT INTO "CoverRequestLessons" ("schoolId", "requestId", "absenceId", "calendarLessonId", open)
  VALUES (l, r_old, absence, lesson, false), (l, r_new, absence, lesson, false), (l, r_open, absence2, lesson, true),
         (l, r_stale, absence3, lesson, true);
  INSERT INTO "CoverRequestRecipients" ("schoolId", "requestId", "userId")
  VALUES (l, r_old, t122), (l, r_new, t122), (l, r_open, t122), (l, r_stale, t122);

  -- A confirmation 13 months old needs the decision it confirms.
  INSERT INTO "TeacherAbsenceCovers" ("schoolId", "absenceId", "calendarLessonId", "absentTeacherId", decision, "removedTeachers", "substituteId", "decidedAt")
  VALUES (l, absence, lesson, t126, 'SUBSTITUTE', jsonb_build_array(jsonb_build_object('teacherId', t126, 'role', 'LEAD')), t122, now() - interval '13 months');
  INSERT INTO "CoverConfirmations" ("schoolId", "absenceId", "calendarLessonId", "userId", "confirmedAt")
  VALUES (l, absence, lesson, t122, now() - interval '13 months');

  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (l, 'COVER_REQUESTS', 'PURGE_AFTER', 12, 'DHP 9.1', admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
END $$;

-- Frånvarobevakning (20261231090100), sections 305-309: a school of its own, so
-- the counting is proved over lessons the sections plant themselves (relative to
-- today, inside their own transactions) and the people never age.
--
--   …d10000000001  FULL                       …d10000000006  M1, mentor of 7A
--   …d10000000002  REKTOR                     …d10000000007  M2, mentor of 7B
--   …d10000000003  EXPEDITION                 …d10000000008  T3, no class
--   …d10000000004  SCHEMALAGGARE              …d10000000009  T4, deactivated, once mentor of 7A
--   …d10000000005  LASARE
--   …d10000000011  P1 (7A)   …d10000000012  P2 (7A)   …d10000000013  P3 (7B)
--   …d10000000014  P4 (7B)   …d10000000015  P5 (7A), deactivated
--   …d10000000021  G1 (P1)   …d10000000022  G2 (P2 and P3)   …d10000000023  G3 (P4)
--   …d10000000031  the other school's admin, …32 its pupil, …33 its guardian, …34 its teacher
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  ka uuid;
  kb uuid;
  k2 uuid;
  u uuid;
  p2 uuid;
  p3 uuid;
  m1 uuid;
  m2 uuid;
  t4 uuid;
  g2 uuid;
  po uuid;
  go_ uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-franvarobevakning-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Frånvarobevakning', 'rls-franvarobevakning-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Bevakning', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'FB7A', 7, now()) RETURNING id INTO ka;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'FB7B', 7, now()) RETURNING id INTO kb;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'fb-full@example.invalid', 'Bevakning', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-d10000000001', true, now()),
    (s1, 'fb-rektor@example.invalid', 'Bevakning', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', '00000000-0000-4000-8000-d10000000002', true, now()),
    (s1, 'fb-expedition@example.invalid', 'Bevakning', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-d10000000003', true, now()),
    (s1, 'fb-schemalaggare@example.invalid', 'Bevakning', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', '00000000-0000-4000-8000-d10000000004', true, now()),
    (s1, 'fb-lasare@example.invalid', 'Bevakning', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-d10000000005', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'fb-m1@example.invalid', 'Bevakning', 'Mentor A', 'TEACHER', '00000000-0000-4000-8000-d10000000006', true, now()) RETURNING id INTO m1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'fb-m2@example.invalid', 'Bevakning', 'Mentor B', 'TEACHER', '00000000-0000-4000-8000-d10000000007', true, now()) RETURNING id INTO m2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'fb-t3@example.invalid', 'Bevakning', 'Utan klass', 'TEACHER', '00000000-0000-4000-8000-d10000000008', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'fb-t4@example.invalid', 'Bevakning', 'Slutat mentor', 'TEACHER', '00000000-0000-4000-8000-d10000000009', false, now()) RETURNING id INTO t4;
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt") VALUES
    (s1, m1, y, 'MENTORSKAP', 'Mentor 7A', 60, ka, now()),
    (s1, m2, y, 'MENTORSKAP', 'Mentor 7B', 60, kb, now()),
    (s1, t4, y, 'MENTORSKAP', 'Mentor 7A (slutat)', 60, ka, now());

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'fb-p1@example.invalid', 'Bevakning', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-d10000000011', true, ka, now()) RETURNING id INTO u;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'fb-p2@example.invalid', 'Bevakning', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-d10000000012', true, ka, now()) RETURNING id INTO p2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'fb-p3@example.invalid', 'Bevakning', 'Elev Tre', 'STUDENT', '00000000-0000-4000-8000-d10000000013', true, kb, now()) RETURNING id INTO p3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'fb-p4@example.invalid', 'Bevakning', 'Elev Fyra', 'STUDENT', '00000000-0000-4000-8000-d10000000014', true, kb, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'fb-p5@example.invalid', 'Bevakning', 'Elev Fem', 'STUDENT', '00000000-0000-4000-8000-d10000000015', false, ka, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'fb-g1@example.invalid', 'Bevakning', 'Vårdnadshavare Ett', 'GUARDIAN', '00000000-0000-4000-8000-d10000000021', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'fb-g2@example.invalid', 'Bevakning', 'Vårdnadshavare Två', 'GUARDIAN', '00000000-0000-4000-8000-d10000000022', true, now()) RETURNING id INTO g2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'fb-g3@example.invalid', 'Bevakning', 'Vårdnadshavare Tre', 'GUARDIAN', '00000000-0000-4000-8000-d10000000023', true, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, g."id", p."id"
    FROM (VALUES ('fb-g1@example.invalid', 'fb-p1@example.invalid'),
                 ('fb-g2@example.invalid', 'fb-p2@example.invalid'),
                 ('fb-g2@example.invalid', 'fb-p3@example.invalid'),
                 ('fb-g3@example.invalid', 'fb-p4@example.invalid')) AS v(guardian, pupil)
    JOIN "Users" g ON g."schoolId" = s1 AND g."email" = v.guardian
    JOIN "Users" p ON p."schoolId" = s1 AND p."email" = v.pupil;

  -- The other school: its own admin, class, pupil, guardian and mentor, so a
  -- finding there can be shown to reach nobody here.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Frånvarobevakning annan', 'rls-franvarobevakning-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Bevakning annan', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'FB9A', 9, now()) RETURNING id INTO k2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'fb-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-d10000000031', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s2, 'fb-annan-p@example.invalid', 'Annan', 'Elev', 'STUDENT', '00000000-0000-4000-8000-d10000000032', true, k2, now()) RETURNING id INTO po;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'fb-annan-g@example.invalid', 'Annan', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-d10000000033', true, now()) RETURNING id INTO go_;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'fb-annan-m@example.invalid', 'Annan', 'Mentor', 'TEACHER', '00000000-0000-4000-8000-d10000000034', true, now()) RETURNING id INTO m1;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s2, go_, po);
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
  VALUES (s2, m1, y2, 'MENTORSKAP', 'Mentor 9A', 60, k2, now());
END $$;

-- The matrix school's rows for Frånvarobevakning (20261231090100), so the role
-- matrix (section 116) has a row of each table to probe. Written by the owner:
-- no role has a write arm on the findings or the ledger.
DO $$
DECLARE
  m uuid;
  pupil uuid;
  lim uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "AbsenceWatchSettings" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO pupil FROM "Users" WHERE "schoolId" = m AND role = 'STUDENT' ORDER BY "createdAt", id LIMIT 1;
  INSERT INTO "AbsenceWatchSettings" ("schoolId", enabled) VALUES (m, true);
  INSERT INTO "AbsenceWatchLimits" ("schoolId", "recipientGroup", kind, basis, percent, "windowDays")
  VALUES (m, 'MENTOR', 'SHARE', 'INVALID', 10, 14) RETURNING id INTO lim;
  IF pupil IS NOT NULL THEN
    INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays",
                                        "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
    VALUES (m, pupil, lim, 'MENTOR', 'SHARE', 'INVALID', 10, 14, '2030-09-05', '2030-09-06', 120, 600);
  END IF;
  INSERT INTO "AbsenceWatchDigests" ("schoolId", "recipientGroup", "periodStart", "periodEnd", recipients, pupils)
  VALUES (m, 'MENTOR', '2030-09-02', '2030-09-08', 1, 1);
END $$;

-- Skyddad identitet (20270107090000), sections 340-344: a school of its own,
-- with its marks planted once, as the owner.
--
--   …e50000000001  FULL                       …e50000000006  T1, teacher, marked by hand
--   …e50000000002  REKTOR                     …e50000000007  T2, teacher
--   …e50000000003  EXPEDITION                 …e50000000011  P1 (SK7A), marked by the sync
--   …e50000000004  SCHEMALAGGARE              …e50000000012  P2 (SK7A)
--   …e50000000005  LASARE                     …e50000000013  P3, departed two years ago, marked by the sync
--   …e50000000021  G1 (P1)   …e50000000022  G2 (P2), marked by hand
--   …e50000000031  the other school's FULL, …32 its pupil, marked by hand
--
-- The school has decided to pseudonymise departed people after 12 months
-- (two days ago), so section 343 can run gallring on P3.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  k uuid;
  admin uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-skyddad-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Skyddad identitet', 'rls-skyddad-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Skyddad', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'SK7A', 7, now()) RETURNING id INTO k;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'sk-full@example.invalid', 'Skyddad', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-e50000000001', true, now()),
    (s1, 'sk-rektor@example.invalid', 'Skyddad', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', '00000000-0000-4000-8000-e50000000002', true, now()),
    (s1, 'sk-expedition@example.invalid', 'Skyddad', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-e50000000003', true, now()),
    (s1, 'sk-schemalaggare@example.invalid', 'Skyddad', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', '00000000-0000-4000-8000-e50000000004', true, now()),
    (s1, 'sk-lasare@example.invalid', 'Skyddad', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-e50000000005', true, now());
  SELECT id INTO admin FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-e50000000001';
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (s1, 'sk-t1@example.invalid', 'Skyddad', 'Lärare Ett', 'TEACHER', '00000000-0000-4000-8000-e50000000006', true, now()),
    (s1, 'sk-t2@example.invalid', 'Skyddad', 'Lärare Två', 'TEACHER', '00000000-0000-4000-8000-e50000000007', true, now()),
    (s1, 'sk-g1@example.invalid', 'Skyddad', 'Vårdnadshavare Ett', 'GUARDIAN', '00000000-0000-4000-8000-e50000000021', true, now()),
    (s1, 'sk-g2@example.invalid', 'Skyddad', 'Vårdnadshavare Två', 'GUARDIAN', '00000000-0000-4000-8000-e50000000022', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (s1, 'sk-p1@example.invalid', 'Skyddad', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-e50000000011', true, k, now()),
    (s1, 'sk-p2@example.invalid', 'Skyddad', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-e50000000012', true, k, now()),
    (s1, 'sk-p3@example.invalid', 'Skyddad', 'Elev Slutad', 'STUDENT', '00000000-0000-4000-8000-e50000000013', true, k, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, g."id", p."id"
    FROM (VALUES ('sk-g1@example.invalid', 'sk-p1@example.invalid'),
                 ('sk-g2@example.invalid', 'sk-p2@example.invalid')) AS v(guardian, pupil)
    JOIN "Users" g ON g."schoolId" = s1 AND g."email" = v.guardian
    JOIN "Users" p ON p."schoolId" = s1 AND p."email" = v.pupil;

  -- P3 left two years ago.
  UPDATE "Users" SET "isActive" = false, "updatedAt" = now() WHERE "schoolId" = s1 AND email = 'sk-p3@example.invalid';
  ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update";
  UPDATE "Users" SET "deactivatedAt" = now() - interval '2 years' WHERE "schoolId" = s1 AND email = 'sk-p3@example.invalid';
  ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update";
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (s1, 'DEPARTED_PEOPLE', 'PURGE_AFTER', 12, NULL, admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";

  -- P1's mark from the register carries its kind (20270111090000), as the
  -- sync writes it; P3's, written before the school kept it, has none.
  INSERT INTO "PersonProtections" ("userId", "schoolId", source, kind)
  SELECT u."id", s1, v.source::"PersonProtectionSource",
         CASE WHEN v.email = 'sk-p1@example.invalid' THEN 'SEKRETESSMARKERING'::"PersonProtectionKind" END
    FROM (VALUES ('sk-t1@example.invalid', 'MANUAL'), ('sk-p1@example.invalid', 'SS12000'),
                 ('sk-p3@example.invalid', 'SS12000'), ('sk-g2@example.invalid', 'MANUAL')) AS v(email, source)
    JOIN "Users" u ON u."schoolId" = s1 AND u."email" = v.email;

  -- The other school: an administrator and a marked pupil.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Skyddad annan', 'rls-skyddad-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'sk-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-e50000000031', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'sk-annan-p@example.invalid', 'Annan', 'Elev', 'STUDENT', '00000000-0000-4000-8000-e50000000032', true, now());
  INSERT INTO "PersonProtections" ("userId", "schoolId", source)
  SELECT id, s2, 'MANUAL' FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-e50000000032';
END $$;

-- The rest of the skyddad school, for the files (test/skyddad-identitet.e2e-spec.ts):
-- an unmarked family (P4, linked to the register, and G3), a teaching group
-- of P1, P2 and P4, a subject, the two teachers' posts, behörigheter,
-- uppdrag and tjänster. Planted on its own, once.
--
--   …e50000000014  P4 (SK7A), ss12000Id e5000000-0000-4000-8000-000000000014
--   …e50000000023  G3 (P4)
DO $$
DECLARE
  s1 uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-skyddad-school');
  y uuid;
  k uuid;
  tg uuid;
  subj uuid;
  t1 uuid;
  t2 uuid;
  p4 uuid;
BEGIN
  IF s1 IS NULL OR EXISTS (SELECT 1 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-e50000000014') THEN
    RETURN;
  END IF;
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = s1 AND "isActive";
  SELECT id INTO k FROM "StudentGroups" WHERE "schoolId" = s1 AND name = 'SK7A';
  SELECT id INTO t1 FROM "Users" WHERE "schoolId" = s1 AND email = 'sk-t1@example.invalid';
  SELECT id INTO t2 FROM "Users" WHERE "schoolId" = s1 AND email = 'sk-t2@example.invalid';
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'sk-p4@example.invalid', 'Synkad', 'Elev Fyra', 'STUDENT', '00000000-0000-4000-8000-e50000000014', true, k, now())
  RETURNING id INTO p4;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'sk-g3@example.invalid', 'Synkad', 'Vårdnadshavare Tre', 'GUARDIAN', '00000000-0000-4000-8000-e50000000023', true, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, id, p4 FROM "Users" WHERE "schoolId" = s1 AND email = 'sk-g3@example.invalid';
  -- The register's id, written as the school's administrator, the only writer the guard allows.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-e50000000001')::text, true);
  UPDATE "Users" SET "ss12000Id" = 'e5000000-0000-4000-8000-000000000014' WHERE id = p4;
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'Skyddad matematik', 'SKMA', now()) RETURNING id INTO subj;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt")
  VALUES (s1, y, 'SKMA7', 'TEACHING_GROUP', now()) RETURNING id INTO tg;
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId")
  SELECT s1, tg, id FROM "Users" WHERE "schoolId" = s1 AND email IN ('sk-p1@example.invalid', 'sk-p2@example.invalid', 'sk-p4@example.invalid');
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES
    (s1, y, subj, tg, t1, 3, 60, now()),
    (s1, y, subj, k, t2, 2, 60, now());
  INSERT INTO "TeacherSubjectQualifications" ("schoolId", "userId", "subjectId", "minGradeLevel", "maxGradeLevel", kind, "updatedAt") VALUES
    (s1, t1, subj, 7, 9, 'LEGITIMATION', now()),
    (s1, t2, subj, 7, 9, 'LEGITIMATION', now());
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt") VALUES
    (s1, t1, y, 'ANNAT', 'Skyddad uppgift', 60, now()),
    (s1, t2, y, 'ANNAT', 'Synlig uppgift', 60, now());
  INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", signature, "updatedAt") VALUES
    (s1, t1, y, 100, 'SKY', now()),
    (s1, t2, y, 100, 'SYN', now());
END $$;

-- The skyddad school's history (20270107090000, section 343): the school has
-- decided to keep change logs 12 months (two days ago), and one event of its
-- marks is 13 months old (due) beside the fresh ones the marks above wrote.
-- Planted once, as the owner, past the history's guard.
DO $$
DECLARE
  s1 uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-skyddad-school');
  p2 uuid;
  admin uuid;
BEGIN
  IF s1 IS NULL OR EXISTS (SELECT 1 FROM "PersonProtectionEvents" WHERE "schoolId" = s1 AND "at" < now() - interval '1 year') THEN
    RETURN;
  END IF;
  SELECT id INTO p2 FROM "Users" WHERE "schoolId" = s1 AND email = 'sk-p2@example.invalid';
  SELECT id INTO admin FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-e50000000001';
  ALTER TABLE "PersonProtectionEvents" DISABLE TRIGGER "PersonProtectionEvents_written_by_trigger";
  INSERT INTO "PersonProtectionEvents" ("schoolId", "userId", action, source, "actorId", "at")
  VALUES (s1, p2, 'REMOVED', 'MANUAL', admin, now() - interval '13 months');
  ALTER TABLE "PersonProtectionEvents" ENABLE TRIGGER "PersonProtectionEvents_written_by_trigger";
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (s1, 'CHANGE_LOGS', 'PURGE_AFTER', 12, NULL, admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
END $$;

-- The matrix school's mark (20270107090000), so the role matrix (section 116)
-- has a row of PersonProtections to probe: its second pupil, the register's
-- mark, since an update (the register's kind, 20270111090000) reaches no other.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "PersonProtections" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "PersonProtections" ("userId", "schoolId", source)
  SELECT id, m, 'SS12000' FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000114';
END $$;

-- The matrix school's whole-school export (20270114090000), so the role matrix
-- (section 116) has a row of SchoolExports and a piece to probe. A READY file
-- is fetchable for a while, so the row is planted afresh each run (a reused
-- database would otherwise find it expired and the pieces unreadable).
DO $$
DECLARE
  m uuid;
  admin uuid;
  e uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL THEN
    RETURN;
  END IF;
  SELECT id INTO admin FROM "Users" WHERE "schoolId" = m AND role = 'SCHOOL_ADMIN' AND "adminProfile" = 'FULL' ORDER BY email LIMIT 1;
  DELETE FROM "SchoolExports" WHERE "schoolId" = m;
  INSERT INTO "SchoolExports" ("schoolId", "requestedById", status, "requestedAt", "startedAt", "heartbeatAt", "finishedAt", "expiresAt",
                               attempts, "byteSize", "chunkCount", sha256, files, "heldOut", "readAbout")
  VALUES (m, admin, 'READY', now() - interval '1 hour', now() - interval '1 hour', now() - interval '59 minutes', now() - interval '58 minutes',
          now() + interval '71 hours', 1, 5, 1, repeat('0', 64), '[]'::jsonb, '{"people":0,"links":0}'::jsonb, '{}'::jsonb)
  RETURNING id INTO e;
  INSERT INTO "SchoolExportChunks" ("exportId", seq, "schoolId", bytes) VALUES (e, 0, m, '\x0102030405'::bytea);
END $$;

-- Krisläge (20270113091000), the matrix school's rows: the settings, one open
-- exercise whose lists are not sealed (so the role matrix, section 116, can
-- copy a row into each of the lists the way an administrator writes them in
-- the transaction that starts an alarm), its call, the school's teacher on it,
-- the school's pupil and one mark. A block of its own, planted once.
DO $$
DECLARE
  m uuid;
  teacher uuid; pupil uuid; cl uuid; al uuid; call uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "CrisisAlarms" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO teacher FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000111';
  SELECT id INTO pupil FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000112';
  SELECT id INTO cl FROM "CalendarLessons" WHERE "schoolId" = m ORDER BY id LIMIT 1;
  IF teacher IS NULL OR pupil IS NULL OR cl IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school has no teacher, pupil or lesson for a crisis alarm';
  END IF;
  INSERT INTO "CrisisSettings" ("schoolId") VALUES (m);
  INSERT INTO "CrisisAlarms" ("schoolId", kind, mode) VALUES (m, 'EVACUATION', 'DRILL') RETURNING id INTO al;
  INSERT INTO "CrisisCalls" ("schoolId", "alarmId", "calendarLessonId", basis, "groupName", "subjectName", "lessonStartsAt", "lessonEndsAt")
  VALUES (m, al, cl, 'LESSON', 'Roller 7A', 'Matematik', now(), now() + interval '1 hour') RETURNING id INTO call;
  INSERT INTO "CrisisCallTeachers" ("schoolId", "callId", "teacherId") VALUES (m, call, teacher);
  INSERT INTO "CrisisPupils" ("schoolId", "alarmId", "callId", "studentId") VALUES (m, al, call, pupil);
  INSERT INTO "CrisisReports" (id, "schoolId", "alarmId", "callId", "studentId", state, at, "byUserId")
  VALUES ('c0000000-0000-4000-8000-0000000f2001', m, al, call, pupil, 'FOUND', now(), teacher);
END $$;

-- Krisläge, for section 354 (gallring). The läslogg school keeps exercises 6
-- months and real alarms 24 (decided two days ago in the fixtures). It has an
-- exercise that ended 7 months ago (due) and one that ended 5 (not due), a real
-- alarm that ended 25 months ago (due) and one that ended 23 (not due), each
-- with a call, a teacher, a pupil and a mark, so the purge's cascade has
-- something to remove. (The exercise still OPEN that began 8 months ago is the
-- next block's.) All planted once, as the owner: months against months do not
-- age past the cutoff between two runs. The marks of an alarm over for more
-- than an hour are refused by the stamp, so the trigger is off while they are
-- planted.
DO $$
DECLARE
  l uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-laslogg-school');
  admin uuid; t122 uuid; p123 uuid; lesson uuid;
  a record;
  al uuid; call uuid;
BEGIN
  IF l IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the läslogg school is missing for the crisis alarms';
  END IF;
  IF EXISTS (SELECT 1 FROM "CrisisAlarms" WHERE id = 'c0000000-0000-4000-8000-0000000f2101') THEN
    RETURN;
  END IF;
  SELECT id INTO admin FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000121';
  SELECT id INTO t122 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000122';
  SELECT id INTO p123 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000123';
  SELECT id INTO lesson FROM "CalendarLessons" WHERE "schoolId" = l ORDER BY id LIMIT 1;
  IF admin IS NULL OR t122 IS NULL OR p123 IS NULL OR lesson IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the läslogg school lacks the people or the lesson for the crisis alarms';
  END IF;
  ALTER TABLE "CrisisReports" DISABLE TRIGGER "CrisisReports_a_stamped";
  FOR a IN SELECT * FROM (VALUES
      ('c0000000-0000-4000-8000-0000000f2101'::uuid, 'DRILL'::"CrisisAlarmMode", interval '7 months', interval '7 months' - interval '20 minutes'),
      ('c0000000-0000-4000-8000-0000000f2102'::uuid, 'DRILL'::"CrisisAlarmMode", interval '5 months', interval '5 months' - interval '20 minutes'),
      ('c0000000-0000-4000-8000-0000000f2104'::uuid, 'LIVE'::"CrisisAlarmMode", interval '25 months', interval '25 months' - interval '40 minutes'),
      ('c0000000-0000-4000-8000-0000000f2105'::uuid, 'LIVE'::"CrisisAlarmMode", interval '23 months', interval '23 months' - interval '40 minutes')
    ) v(id, mode, started, ended)
  LOOP
    INSERT INTO "CrisisAlarms" (id, "schoolId", kind, mode, "startedAt", "startedByUserId", "endedAt", "endedByUserId", "listsSealedAt")
    VALUES (a.id, l, 'EVACUATION', a.mode, now() - a.started, admin,
            CASE WHEN a.ended IS NULL THEN NULL ELSE now() - a.ended END,
            CASE WHEN a.ended IS NULL THEN NULL ELSE admin END,
            now() - a.started)
    RETURNING id INTO al;
    INSERT INTO "CrisisCalls" ("schoolId", "alarmId", "calendarLessonId", basis, "groupName", "subjectName", "lessonStartsAt", "lessonEndsAt")
    VALUES (l, al, lesson, 'LESSON', 'Läslogg 7A', 'Svenska', now() - a.started, now() - a.started + interval '1 hour')
    RETURNING id INTO call;
    INSERT INTO "CrisisCallTeachers" ("schoolId", "callId", "teacherId") VALUES (l, call, t122);
    INSERT INTO "CrisisPupils" ("schoolId", "alarmId", "callId", "studentId") VALUES (l, al, call, p123);
    INSERT INTO "CrisisReports" (id, "schoolId", "alarmId", "callId", "studentId", state, at, "byUserId")
    VALUES (gen_random_uuid(), l, al, call, p123, 'FOUND', now() - a.started + interval '5 minutes', t122);
  END LOOP;
  ALTER TABLE "CrisisReports" ENABLE TRIGGER "CrisisReports_a_stamped";
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (l, 'CRISIS_DRILLS', 'PURGE_AFTER', 6, 'DHP 9.2', admin, now() - interval '2 days'),
         (l, 'CRISIS_ALARMS', 'PURGE_AFTER', 24, 'DHP 9.3', admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
END $$;

-- Krisläge, for section 354: the läslogg school's exercise that is still OPEN
-- though it began 8 months ago (never due for gallring: the job ends it first,
-- and a night purges it only once it has ended). Planted on every run, as the
-- owner, because the job (app.crisis_settle) ends every school's old open
-- alarm, the adapter probe's pass included, and a suite that finds it ended
-- would be testing the order it ran in.
DO $$
DECLARE
  l uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-laslogg-school');
  admin uuid; t122 uuid; p123 uuid; lesson uuid; al uuid := 'c0000000-0000-4000-8000-0000000f2103'; call uuid;
BEGIN
  IF l IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the läslogg school is missing for the open crisis alarm';
  END IF;
  SELECT id INTO admin FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000121';
  SELECT id INTO t122 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000122';
  SELECT id INTO p123 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000123';
  SELECT id INTO lesson FROM "CalendarLessons" WHERE "schoolId" = l ORDER BY id LIMIT 1;
  IF admin IS NULL OR t122 IS NULL OR p123 IS NULL OR lesson IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the läslogg school lacks the people or the lesson for the open crisis alarm';
  END IF;
  DELETE FROM "CrisisAlarms" WHERE id = al;
  INSERT INTO "CrisisAlarms" (id, "schoolId", kind, mode, "startedAt", "startedByUserId", "listsSealedAt")
  VALUES (al, l, 'EVACUATION', 'DRILL', now() - interval '8 months', admin, now() - interval '8 months');
  INSERT INTO "CrisisCalls" ("schoolId", "alarmId", "calendarLessonId", basis, "groupName", "subjectName", "lessonStartsAt", "lessonEndsAt")
  VALUES (l, al, lesson, 'LESSON', 'Läslogg 7A', 'Svenska', now() - interval '8 months', now() - interval '8 months' + interval '1 hour')
  RETURNING id INTO call;
  INSERT INTO "CrisisCallTeachers" ("schoolId", "callId", "teacherId") VALUES (l, call, t122);
  INSERT INTO "CrisisPupils" ("schoolId", "alarmId", "callId", "studentId") VALUES (l, al, call, p123);
  INSERT INTO "CrisisReports" (id, "schoolId", "alarmId", "callId", "studentId", state, at, "byUserId")
  VALUES (gen_random_uuid(), l, al, call, p123, 'FOUND', now() - interval '8 months' + interval '5 minutes', t122);
END $$;

-- Krisläge, for sections 351-354: in the primary school an exercise that ended
-- three hours ago (so a teacher on it reads and marks nothing any more), with a
-- call for the school's first teacher by authId and its first pupil. Planted on
-- every run, as the owner: a row that stays "three hours ago" only for the
-- suite that planted it would age no further out of the hour, but a stale
-- copy from another day would be a different alarm than the sections count.
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  admin uuid; t1 uuid; p1 uuid; al uuid := 'c0000000-0000-4000-8000-0000000f2201'; call uuid;
BEGIN
  SELECT id INTO admin FROM "Users" WHERE "schoolId" = a AND role = 'SCHOOL_ADMIN' AND "isActive" AND "authId" IS NOT NULL ORDER BY "authId" LIMIT 1;
  SELECT id INTO t1 FROM "Users" WHERE "schoolId" = a AND role = 'TEACHER' AND "isActive" ORDER BY "authId" LIMIT 1;
  SELECT id INTO p1 FROM "Users" WHERE "schoolId" = a AND role = 'STUDENT' AND "isActive" ORDER BY "authId" LIMIT 1;
  IF admin IS NULL OR t1 IS NULL OR p1 IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the primary school lacks an administrator, a teacher or a pupil for the crisis alarm';
  END IF;
  DELETE FROM "CrisisAlarms" WHERE id = al;
  INSERT INTO "CrisisAlarms" (id, "schoolId", kind, mode, "startedAt", "startedByUserId", "endedAt", "endedByUserId", "listsSealedAt")
  VALUES (al, a, 'EVACUATION', 'DRILL', now() - interval '4 hours', admin, now() - interval '3 hours', admin, now() - interval '4 hours');
  INSERT INTO "CrisisCalls" ("schoolId", "alarmId", basis, "groupName", "subjectName", "lessonStartsAt", "lessonEndsAt")
  VALUES (a, al, 'LESSON', 'Gammal 7A', 'Historia', now() - interval '4 hours', now() - interval '3 hours') RETURNING id INTO call;
  INSERT INTO "CrisisCallTeachers" ("schoolId", "callId", "teacherId") VALUES (a, call, t1);
  INSERT INTO "CrisisPupils" ("schoolId", "alarmId", "callId", "studentId") VALUES (a, al, call, p1);
END $$;

-- Rapporteringsgrad (20270112090100), sections 345-349: a school of its own, so
-- the counting is proved over lessons the sections plant themselves, on fixed
-- past days inside their own transactions, and the people never age.
--
--   …f20000000001  FULL                       …f20000000006  T1, teacher
--   …f20000000002  REKTOR                     …f20000000007  T2, teacher (the substitute)
--   …f20000000003  EXPEDITION                 …f20000000008  T3, teacher with no lessons
--   …f20000000004  SCHEMALAGGARE              …f20000000009  T4, deactivated teacher
--   …f20000000005  LASARE
--   …f20000000011  P1 (RG7A)   …f20000000012  P2 (RG7A)   …f20000000021  G1 (P1)
--   …f20000000031  the other school's admin, …32 its teacher
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  k uuid;
  k2 uuid;
  kb uuid;
  kc uuid;
  kd uuid;
  ke uuid;
  kf uuid;
  p4 uuid;
  u uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Rapporteringsgrad', 'rls-rapporteringsgrad-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Rapportering', '2026-01-01', '2026-12-31', true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'RG7A', 7, now()) RETURNING id INTO k;
  -- The groups a lesson's roster is read from. RG7A is the class with two active pupils; RG7B has nobody;
  -- RG7C's only pupil was deactivated before the class held a day; RG7D is a teaching group whose roster is its
  -- members alone (one active pupil); RG7E is one whose only member is a teacher; RG7F is one whose only member
  -- is a pupil who has since been deactivated.
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'RG7B', 7, now()) RETURNING id INTO kb;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'RG7C', 7, now()) RETURNING id INTO kc;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'RG7D', 7, 'TEACHING_GROUP', now()) RETURNING id INTO kd;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'RG7E', 7, 'TEACHING_GROUP', now()) RETURNING id INTO ke;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'RG7F', 7, 'TEACHING_GROUP', now()) RETURNING id INTO kf;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'Rapportering', 'RGSUBJ', now());

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'rg-full@example.invalid', 'Rapportering', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f20000000001', true, now()),
    (s1, 'rg-rektor@example.invalid', 'Rapportering', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', '00000000-0000-4000-8000-f20000000002', true, now()),
    (s1, 'rg-expedition@example.invalid', 'Rapportering', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-f20000000003', true, now()),
    (s1, 'rg-schemalaggare@example.invalid', 'Rapportering', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', '00000000-0000-4000-8000-f20000000004', true, now()),
    (s1, 'rg-lasare@example.invalid', 'Rapportering', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-f20000000005', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (s1, 'rg-t1@example.invalid', 'Rapportering', 'Lärare Ett', 'TEACHER', '00000000-0000-4000-8000-f20000000006', true, now()),
    (s1, 'rg-t2@example.invalid', 'Rapportering', 'Lärare Två', 'TEACHER', '00000000-0000-4000-8000-f20000000007', true, now()),
    (s1, 'rg-t3@example.invalid', 'Rapportering', 'Lärare Tre', 'TEACHER', '00000000-0000-4000-8000-f20000000008', true, now()),
    (s1, 'rg-t4@example.invalid', 'Rapportering', 'Lärare Fyra', 'TEACHER', '00000000-0000-4000-8000-f20000000009', false, now()),
    (s1, 'rg-t5@example.invalid', 'Rapportering', 'Lärare Fem', 'TEACHER', '00000000-0000-4000-8000-f20000000010', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (s1, 'rg-p1@example.invalid', 'Rapportering', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-f20000000011', true, k, now()),
    (s1, 'rg-p2@example.invalid', 'Rapportering', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-f20000000012', true, k, now()),
    (s1, 'rg-p3@example.invalid', 'Rapportering', 'Elev Tre', 'STUDENT', '00000000-0000-4000-8000-f20000000013', false, kc, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'rg-p4@example.invalid', 'Rapportering', 'Elev Fyra', 'STUDENT', '00000000-0000-4000-8000-f20000000014', true, now())
  RETURNING id INTO p4;
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, kd, p4);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId")
  SELECT s1, ke, "id" FROM "Users" WHERE "schoolId" = s1 AND "email" = 'rg-t1@example.invalid';
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId")
  SELECT s1, kf, "id" FROM "Users" WHERE "schoolId" = s1 AND "email" = 'rg-p3@example.invalid';
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'rg-g1@example.invalid', 'Rapportering', 'Vårdnadshavare Ett', 'GUARDIAN', '00000000-0000-4000-8000-f20000000021', true, now()) RETURNING id INTO u;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, u, p."id" FROM "Users" p WHERE p."schoolId" = s1 AND p."email" = 'rg-p1@example.invalid';

  -- The other school: its own admin and teacher, so a day there can be shown to reach nobody here.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Rapporteringsgrad annan', 'rls-rapporteringsgrad-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Rapportering annan', '2026-01-01', '2026-12-31', true, now()) RETURNING id INTO y2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'RG9A', 9, now()) RETURNING id INTO k2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'rg-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f20000000031', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'rg-annan-t@example.invalid', 'Annan', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-f20000000032', true, now());
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", "day", held, reported)
  SELECT s2, "id", '2026-09-15', 4, 3 FROM "Users" WHERE "schoolId" = s2 AND "email" = 'rg-annan-t@example.invalid';
END $$;

-- Gallring's memory of a login that stuck (20270330090000): a row for the deactivated teacher of the Rapporteringsgrad school and one for the other school's
-- teacher, so the policy (a school's administrators read their own school's) can be shown to admit one and to refuse every other reader; and one for a teacher
-- of the matrix school, so the role matrix (section 116) has a row of the table to probe.
DO $$
BEGIN
  INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn")
  SELECT u."id", u."schoolId", 2, current_date
    FROM "Users" u WHERE u."email" IN ('rg-t4@example.invalid', 'rg-annan-t@example.invalid')
  ON CONFLICT ("userId") DO NOTHING;
  INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn")
  SELECT t."id", t."schoolId", 2, current_date
    FROM (SELECT u."id", u."schoolId" FROM "Users" u JOIN "Schools" sc ON sc."id" = u."schoolId"
           WHERE sc."slug" = 'rls-roller-school' AND u."role" = 'TEACHER' ORDER BY u."createdAt", u."id" LIMIT 1) t
  ON CONFLICT ("userId") DO NOTHING;
END $$;

-- The matrix school's rows for Rapporteringsgrad (20270112090100), so the role
-- matrix (section 116) has a row of each table to probe. Written by the owner:
-- no role has a write arm on the days or the week's ledger, and the reminders'
-- ledger has no arm at all.
DO $$
DECLARE
  m uuid;
  t uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "ReportingSettings" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO t FROM "Users" WHERE "schoolId" = m AND role = 'TEACHER' ORDER BY "createdAt", id LIMIT 1;
  INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "rektorDigest", "openAfterDays") VALUES (m, true, true, 3);
  IF t IS NOT NULL THEN
    INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", "day", held, reported) VALUES (m, t, '2030-09-05', 4, 3);
    INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (m, t, gen_random_uuid(), '2030-09-05');
  END IF;
  INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported)
  VALUES (m, '2030-09-02', '2030-09-08', 1, 1, 4, 3);
END $$;

-- Nycklar mellan skolbundna tabeller (20270115090000), sections 330-334. Two
-- schools of their own, rls-tenantkey-a and rls-tenantkey-b, each with the same
-- rows: an administrator, a teacher (and a second), a pupil (and a second), a
-- guardian, a class and a teaching group (and a second), a year (and a second),
-- a room type, a room, a subject, a master lesson, a lesson, a room rule and a
-- leave request (and a second of each, for the keys' same-school control), and
-- one row in each table whose key the sections re-point: the other school's
-- row is what the first school's is pointed at. Ids are made, not drawn
-- (7e<school><entity>-0000-4000-8000-000000000000, the logins
-- 00000000-0000-4000-8000-7e<school><entity>), so the sections name them
-- without a lookup; the entity numbers are in the sections' helper.
CREATE OR REPLACE FUNCTION pg_temp.tk_id(s int, n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('7e' || lpad(s::text, 2, '0') || lpad(to_hex(n), 4, '0') || '-0000-4000-8000-000000000000')::uuid
$$;
CREATE OR REPLACE FUNCTION pg_temp.tk_auth(s int, n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-7e' || lpad((s * 100 + n)::text, 10, '0'))::uuid
$$;

DO $$
DECLARE
  s int;
  sid uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-tenantkey-a') THEN RETURN; END IF;
  FOR s IN 1..2 LOOP
    sid := pg_temp.tk_id(s, 1);
    INSERT INTO "Schools" (id, name, slug, timezone, "updatedAt")
    VALUES (sid, 'RLS Nycklar ' || s, CASE s WHEN 1 THEN 'rls-tenantkey-a' ELSE 'rls-tenantkey-b' END, 'Europe/Stockholm', now());
    INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
      (pg_temp.tk_id(s, 2),  sid, 'tk-admin-' || s || '@example.invalid',    'Admin',    'TK' || s, 'SCHOOL_ADMIN', 'FULL', pg_temp.tk_auth(s, 2),  true, now()),
      (pg_temp.tk_id(s, 3),  sid, 'tk-teacher-' || s || '@example.invalid',  'Teacher',  'TK' || s, 'TEACHER',      NULL,   pg_temp.tk_auth(s, 3),  true, now()),
      (pg_temp.tk_id(s, 5),  sid, 'tk-guardian-' || s || '@example.invalid', 'Guardian', 'TK' || s, 'GUARDIAN',     NULL,   pg_temp.tk_auth(s, 5),  true, now()),
      (pg_temp.tk_id(s, 16), sid, 'tk-teacher2-' || s || '@example.invalid', 'Teacher2', 'TK' || s, 'TEACHER',      NULL,   pg_temp.tk_auth(s, 16), true, now());
    INSERT INTO "AcademicYears" (id, "schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES
      (pg_temp.tk_id(s, 8),  sid, '2026/27', '2026-08-17', '2027-06-11', true,  'NIOARIG', now()),
      (pg_temp.tk_id(s, 18), sid, '2025/26', '2025-08-18', '2026-06-12', false, 'NIOARIG', now());
    INSERT INTO "StudentGroups" (id, "schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES
      (pg_temp.tk_id(s, 6),  sid, pg_temp.tk_id(s, 8), 'TK7' || s,  'CLASS',          7, now()),
      (pg_temp.tk_id(s, 7),  sid, pg_temp.tk_id(s, 8), 'TKG' || s,  'TEACHING_GROUP', 7, now()),
      (pg_temp.tk_id(s, 26), sid, pg_temp.tk_id(s, 8), 'TKH' || s,  'TEACHING_GROUP', 7, now());
    INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
      (pg_temp.tk_id(s, 4),  sid, 'tk-student-' || s || '@example.invalid',  'Student',  'TK' || s, 'STUDENT', pg_temp.tk_auth(s, 4),  true, pg_temp.tk_id(s, 6), now()),
      (pg_temp.tk_id(s, 17), sid, 'tk-student2-' || s || '@example.invalid', 'Student2', 'TK' || s, 'STUDENT', pg_temp.tk_auth(s, 17), true, pg_temp.tk_id(s, 6), now());
    INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (sid, pg_temp.tk_id(s, 5), pg_temp.tk_id(s, 4));
    INSERT INTO "RoomTypes" (id, "schoolId", name, "updatedAt") VALUES
      (pg_temp.tk_id(s, 9),  sid, 'Sal ' || s,  now()),
      (pg_temp.tk_id(s, 19), sid, 'Sal2 ' || s, now());
    INSERT INTO "Rooms" (id, "schoolId", name, "roomTypeId", "updatedAt") VALUES
      (pg_temp.tk_id(s, 10), sid, 'TKR' || s,  pg_temp.tk_id(s, 9), now()),
      (pg_temp.tk_id(s, 20), sid, 'TKR2' || s, pg_temp.tk_id(s, 9), now());
    INSERT INTO "Subjects" (id, "schoolId", name, code, "requiredRoomTypeId", "updatedAt") VALUES
      (pg_temp.tk_id(s, 11), sid, 'TK ämne ' || s,  'TK' || s,  pg_temp.tk_id(s, 9), now()),
      (pg_temp.tk_id(s, 21), sid, 'TK ämne2 ' || s, 'TKB' || s, pg_temp.tk_id(s, 9), now());
    INSERT INTO "MasterLessons" (id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES
      (pg_temp.tk_id(s, 12), sid, pg_temp.tk_id(s, 8), pg_temp.tk_id(s, 11), pg_temp.tk_id(s, 6), pg_temp.tk_id(s, 3), pg_temp.tk_id(s, 10), 2, '09:00', '09:50', now()),
      (pg_temp.tk_id(s, 22), sid, pg_temp.tk_id(s, 8), pg_temp.tk_id(s, 11), pg_temp.tk_id(s, 6), pg_temp.tk_id(s, 16), pg_temp.tk_id(s, 20), 3, '09:00', '09:50', now());
    INSERT INTO "CalendarLessons" (id, "schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", "updatedAt") VALUES
      (pg_temp.tk_id(s, 13), sid, pg_temp.tk_id(s, 12), pg_temp.tk_id(s, 11), pg_temp.tk_id(s, 6), pg_temp.tk_id(s, 10), '2026-09-15', '2026-09-15 09:00+02', '2026-09-15 09:50+02', now()),
      (pg_temp.tk_id(s, 23), sid, pg_temp.tk_id(s, 22), pg_temp.tk_id(s, 11), pg_temp.tk_id(s, 6), pg_temp.tk_id(s, 20), '2026-09-16', '2026-09-16 09:00+02', '2026-09-16 09:50+02', now());
    INSERT INTO "RoomPreferences" (id, "schoolId", "subjectId", "roomTypeId", "updatedAt") VALUES
      (pg_temp.tk_id(s, 14), sid, pg_temp.tk_id(s, 11), pg_temp.tk_id(s, 9),  now()),
      (pg_temp.tk_id(s, 24), sid, pg_temp.tk_id(s, 21), pg_temp.tk_id(s, 19), now());
    INSERT INTO "LeaveRequests" (id, "schoolId", "studentId", "requestedById", "startDate", "endDate", reason, "referredAt") VALUES
      (pg_temp.tk_id(s, 15), sid, pg_temp.tk_id(s, 4), pg_temp.tk_id(s, 5), '2026-09-16', '2026-09-17', 'tk', now()),
      (pg_temp.tk_id(s, 25), sid, pg_temp.tk_id(s, 4), pg_temp.tk_id(s, 5), '2026-09-18', '2026-09-19', 'tk2', now());
    INSERT INTO "LeaveRequestNotices" ("leaveRequestId", "userId", "schoolId") VALUES (pg_temp.tk_id(s, 15), pg_temp.tk_id(s, 3), sid);
    -- The rows the sections re-point (one for each key they name).
    INSERT INTO "StudentGroupMembers" (id, "schoolId", "studentGroupId", "studentId") VALUES (pg_temp.tk_id(s, 32), sid, pg_temp.tk_id(s, 7), pg_temp.tk_id(s, 4));
    INSERT INTO "MasterLessonGroups" (id, "schoolId", "masterLessonId", "studentGroupId") VALUES (pg_temp.tk_id(s, 33), sid, pg_temp.tk_id(s, 12), pg_temp.tk_id(s, 7));
    INSERT INTO "MasterLessonStudents" (id, "schoolId", "masterLessonId", "studentId") VALUES (pg_temp.tk_id(s, 34), sid, pg_temp.tk_id(s, 12), pg_temp.tk_id(s, 4));
    INSERT INTO "CalendarLessonGroups" (id, "schoolId", "calendarLessonId", "studentGroupId") VALUES (pg_temp.tk_id(s, 35), sid, pg_temp.tk_id(s, 13), pg_temp.tk_id(s, 7));
    INSERT INTO "CalendarLessonStudents" (id, "schoolId", "calendarLessonId", "studentId") VALUES (pg_temp.tk_id(s, 36), sid, pg_temp.tk_id(s, 13), pg_temp.tk_id(s, 4));
    INSERT INTO "CalendarLessonTeachers" (id, "schoolId", "calendarLessonId", "teacherId") VALUES (pg_temp.tk_id(s, 37), sid, pg_temp.tk_id(s, 13), pg_temp.tk_id(s, 3));
    INSERT INTO "AttendanceRecords" (id, "schoolId", "calendarLessonId", "studentId", "recordedById", "updatedAt")
    VALUES (pg_temp.tk_id(s, 38), sid, pg_temp.tk_id(s, 13), pg_temp.tk_id(s, 4), pg_temp.tk_id(s, 3), now());
    INSERT INTO "AvailabilityConstraints" (id, "schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", "updatedAt")
    VALUES (pg_temp.tk_id(s, 57), sid, 'TEACHER', pg_temp.tk_id(s, 3), 3, '08:00', '09:00', now());
    INSERT INTO "AvailabilityConstraints" (id, "schoolId", "resourceType", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt")
    VALUES (pg_temp.tk_id(s, 58), sid, 'ROOM', pg_temp.tk_id(s, 10), 3, '08:00', '09:00', now());
    INSERT INTO "AvailabilityConstraints" (id, "schoolId", "resourceType", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt")
    VALUES (pg_temp.tk_id(s, 59), sid, 'STUDENT_GROUP', pg_temp.tk_id(s, 6), 3, '08:00', '09:00', now());
    INSERT INTO "AbsenceReports" (id, "schoolId", "studentId", "reportedById", date) VALUES (pg_temp.tk_id(s, 60), sid, pg_temp.tk_id(s, 4), pg_temp.tk_id(s, 5), '2026-09-15');
    INSERT INTO "Notifications" (id, "schoolId", "userId", type) VALUES (pg_temp.tk_id(s, 61), sid, pg_temp.tk_id(s, 3), 'SCHEDULE_CHANGED');
    -- The two schools' bookings are on different days: a room is held once, and the control
    -- moves a booking to a room of its own school.
    INSERT INTO "RoomBookings" (id, "schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", "updatedAt")
    VALUES (pg_temp.tk_id(s, 62), sid, pg_temp.tk_id(s, 10), pg_temp.tk_id(s, 3), 'tk', ('2026-09-2' || s || ' 10:00+02')::timestamptz, ('2026-09-2' || s || ' 11:00+02')::timestamptz, now());
    INSERT INTO "RoomPreferenceRooms" (id, "schoolId", "preferenceId", "roomId") VALUES (pg_temp.tk_id(s, 63), sid, pg_temp.tk_id(s, 14), pg_temp.tk_id(s, 10));
  END LOOP;
END $$;

-- The matrix school's decision for Skolans dag (20270116090000), so the role
-- matrix (section 116) has a row to probe. The school that section 366 starts
-- from has none, and says so.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "SchoolDaySettings" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "SchoolDaySettings" ("schoolId", "teacherView") VALUES (m, 'ROOMS');
END $$;

-- The fixed cleanings (20270403090000, P3b). The matrix school has decided to run them, so the role matrix (section 116) has a row to probe; the school that
-- sections 570-571 start from has no decision, and says so. The reporting school has decided to run them too: its section (348o) asserts that the ledger of
-- reminders is cleared after 60 days, which a school with no decision does until 2027-01-01 and not after, and a test must not change its answer with the date.
DO $$
DECLARE
  m uuid;
BEGIN
  FOR m IN SELECT id FROM "Schools" WHERE slug IN ('rls-roller-school', 'rls-rapporteringsgrad-school') LOOP
    INSERT INTO "FixedCleaningSettings" ("schoolId", "runs") VALUES (m, true) ON CONFLICT ("schoolId") DO NOTHING;
  END LOOP;
END $$;

-- The matrix school's skoldel and its cost of an hour (20270130090000), so the
-- role matrix (section 116) has rows to probe. The school that sections
-- 435-438 start from has none, and says so.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "SchoolParts" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "SchoolParts" ("schoolId", name, account, "gradeFrom", "gradeTo") VALUES (m, 'Högstadiet', '4030', 7, 9);
  INSERT INTO "StaffCostRates" ("schoolId", category, "hourlyCost") VALUES (m, 'TEACHER', 420.00);
END $$;

-- Kvittens (20270117091000), sections 370-374: a school of its own, with its
-- people planted once, as the owner. The requests themselves are the sections'.
--
--   …f40000000001  FULL                       …f40000000006  M1, teacher, mentor of KV7A
--   …f40000000003  EXPEDITION                 …f40000000007  M2, teacher, mentor of KV7B
--   …f40000000005  LASARE                     …f40000000008  T3, teacher, mentors nobody
--   …f40000000011  P1 (KV7A)   …f40000000012  P2 (KV7A)   …f40000000013  P3 (KV7B)
--   …f40000000014  P4 (KV7A), marked as having a protected identity
--   …f40000000015  P5 (KV7B), no guardian
--   …f40000000021  G1 (P1 and P2)  …f40000000022  G2 (P1)  …f40000000023  G3 (P3)
--   …f40000000024  G4 (P4)
--   …f40000000031  the other school's FULL, …32 its pupil, …33 its guardian, …34 its mentor
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  ka uuid;
  kb uuid;
  k2 uuid;
  m1 uuid;
  m2 uuid;
  po uuid;
  go_ uuid;
  p4 uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-kvittens-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Kvittens', 'rls-kvittens-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Kvittens', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'KV7A', 7, now()) RETURNING id INTO ka;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'KV7B', 7, now()) RETURNING id INTO kb;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'kv-full@example.invalid', 'Kvittens', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f40000000001', true, now()),
    (s1, 'kv-expedition@example.invalid', 'Kvittens', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-f40000000003', true, now()),
    (s1, 'kv-lasare@example.invalid', 'Kvittens', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-f40000000005', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kv-m1@example.invalid', 'Kvittens', 'Mentor A', 'TEACHER', '00000000-0000-4000-8000-f40000000006', true, now()) RETURNING id INTO m1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kv-m2@example.invalid', 'Kvittens', 'Mentor B', 'TEACHER', '00000000-0000-4000-8000-f40000000007', true, now()) RETURNING id INTO m2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kv-t3@example.invalid', 'Kvittens', 'Utan klass', 'TEACHER', '00000000-0000-4000-8000-f40000000008', true, now());
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt") VALUES
    (s1, m1, y, 'MENTORSKAP', 'Mentor 7A', 60, ka, now()),
    (s1, m2, y, 'MENTORSKAP', 'Mentor 7B', 60, kb, now());

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (s1, 'kv-p1@example.invalid', 'Kvittens', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-f40000000011', true, ka, now()),
    (s1, 'kv-p2@example.invalid', 'Kvittens', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-f40000000012', true, ka, now()),
    (s1, 'kv-p3@example.invalid', 'Kvittens', 'Elev Tre', 'STUDENT', '00000000-0000-4000-8000-f40000000013', true, kb, now()),
    (s1, 'kv-p4@example.invalid', 'Kvittens', 'Elev Fyra', 'STUDENT', '00000000-0000-4000-8000-f40000000014', true, ka, now()),
    (s1, 'kv-p5@example.invalid', 'Kvittens', 'Elev Fem', 'STUDENT', '00000000-0000-4000-8000-f40000000015', true, kb, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (s1, 'kv-g1@example.invalid', 'Kvittens', 'Vårdnadshavare Ett', 'GUARDIAN', '00000000-0000-4000-8000-f40000000021', true, now()),
    (s1, 'kv-g2@example.invalid', 'Kvittens', 'Vårdnadshavare Två', 'GUARDIAN', '00000000-0000-4000-8000-f40000000022', true, now()),
    (s1, 'kv-g3@example.invalid', 'Kvittens', 'Vårdnadshavare Tre', 'GUARDIAN', '00000000-0000-4000-8000-f40000000023', true, now()),
    (s1, 'kv-g4@example.invalid', 'Kvittens', 'Vårdnadshavare Fyra', 'GUARDIAN', '00000000-0000-4000-8000-f40000000024', true, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, g."id", p."id"
    FROM (VALUES ('kv-g1@example.invalid', 'kv-p1@example.invalid'),
                 ('kv-g1@example.invalid', 'kv-p2@example.invalid'),
                 ('kv-g2@example.invalid', 'kv-p1@example.invalid'),
                 ('kv-g3@example.invalid', 'kv-p3@example.invalid'),
                 ('kv-g4@example.invalid', 'kv-p4@example.invalid')) AS v(guardian, pupil)
    JOIN "Users" g ON g."schoolId" = s1 AND g."email" = v.guardian
    JOIN "Users" p ON p."schoolId" = s1 AND p."email" = v.pupil;
  SELECT id INTO p4 FROM "Users" WHERE "schoolId" = s1 AND email = 'kv-p4@example.invalid';
  INSERT INTO "PersonProtections" ("userId", "schoolId", source) VALUES (p4, s1, 'MANUAL');

  -- The other school: its own admin, class, pupil, guardian and mentor.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Kvittens annan', 'rls-kvittens-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Kvittens annan', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'KV9A', 9, now()) RETURNING id INTO k2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'kv-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f40000000031', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s2, 'kv-annan-p@example.invalid', 'Annan', 'Elev', 'STUDENT', '00000000-0000-4000-8000-f40000000032', true, k2, now()) RETURNING id INTO po;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'kv-annan-g@example.invalid', 'Annan', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-f40000000033', true, now()) RETURNING id INTO go_;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'kv-annan-m@example.invalid', 'Annan', 'Mentor', 'TEACHER', '00000000-0000-4000-8000-f40000000034', true, now()) RETURNING id INTO m1;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s2, go_, po);
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
  VALUES (s2, m1, y2, 'MENTORSKAP', 'Mentor 9A', 60, k2, now());
END $$;

-- The matrix school's rows for Kvittens (20270117091000), so the role matrix
-- (section 116) has a row of each table to probe: the switch on, one request by
-- the school's full administrator about its first pupil, and the receipt for the
-- pupil's guardian (unconfirmed and unreminded, as an insert must be). Written
-- by the owner, once.
DO $$
DECLARE
  m uuid;
  author uuid;
  pupil uuid;
  guardian uuid;
  req uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "AckSettings" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO author FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  SELECT id INTO pupil FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000112';
  SELECT id INTO guardian FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000113';
  IF author IS NULL OR pupil IS NULL OR guardian IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks the administrator, pupil or guardian for a kvittens request';
  END IF;
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (m, true, 2);
  -- Made three days ago, so that it counts for nothing in the hour and the day the limits look at (the tests
  -- write requests as the same people). Its reminder time was fixed by the stamp when the fixtures ran, two
  -- days on, which is the day of a run that follows them.
  INSERT INTO "AckRequests" ("schoolId", "authorId", title, body, rule, "createdAt")
  VALUES (m, author, 'Utflykt på torsdag', 'Vi åker kl. 8.', 'ANY', now() - interval '3 days') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId", "createdAt") VALUES (req, m, pupil, guardian, now() - interval '3 days');
  -- Section 241 compares the guardian who has a login at two schools, choosing this one, with this
  -- school's own guardian "who has the same child": so the request asks that guardian about the pupil too.
  FOR guardian IN
    SELECT u."id" FROM "Users" u JOIN "GuardianStudents" gs ON gs."guardianId" = u."id" AND gs."studentId" = pupil
     WHERE u."schoolId" = m AND u."authId" = 'fe000000-0000-4000-8000-000000000243'
  LOOP
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId", "createdAt") VALUES (req, m, pupil, guardian, now() - interval '3 days');
  END LOOP;
END $$;

-- Frånvarostatistik över tid (20270121090000), sections 390-394. One school with three
-- läsår (absolute dates, so that the months below are the same every day the suite runs;
-- the last läsår runs to 2096 so that "today" is always inside it, as the mentor
-- definition needs), a cohort that follows its class 6A -> 7A -> 8A, a second class 8B
-- and a tiny one 8C (three pupils), three months of lessons and marks (September 2024,
-- 2025 and 2026), a week in August 2026 in which only three of 8B's six pupils were
-- marked, one lesson cancelled with every pupil marked absent, a day nobody reported, and
-- a pupil the school has marked as having a protected identity. The enrolments and the
-- lessons are planted with the triggers held off (session_replication_role): the history
-- is written by a trigger and guarded against every other writer.
--
--   logins  …d60000000001 full, …02 rektor, …03 expedition, …05 läsare, …61 the huvudman's planner
--           …06 mentor of 8A (m1), …07 mentor of 8B (m2), …08 a teacher without a class (t3)
--           …d60000001N the pupils (p1..p9 in 8A, p11..p16 in 8B, p21..p23 in 8C)
--           …d60000000041 p1's guardian; …51 the other school's administrator
--
-- The cohort (p1..p9) is in 6A until 2025-08-01, in 7A until 2026-08-01, and in 8A after.
-- p1 is absent: Wednesday 09:00 in September 2024, Thursday 10:00 in 2025, Monday 08:00 in
-- 2026 (four a month, 200 minutes). p2 is excused on 2026-09-03 and -04 (six lessons,
-- 300 minutes). p3 is late on every Friday 08:00 (four a month). p4 has no mark on the
-- 10:00 lessons of 2026. p9 (marked) is absent on 2026-09-02 (150 minutes). p11 is absent
-- on Tuesday 09:00 in 2026-09. Nobody was marked on 2026-09-24, and 8A's 08:00 lesson of
-- 2026-09-10 is cancelled with everyone marked absent (which counts for nothing).
DO $$
DECLARE
  s uuid; s2 uuid;
  y1 uuid; y2 uuid; y3 uuid; z uuid;
  c1 uuid; c2 uuid; c3 uuid; d3 uuid; e3 uuid; k2 uuid;
  m1 uuid; m2 uuid; t3 uuid;
  i int;
  u uuid;
  h uuid; km uuid;
  d date; hh int;
  l uuid;
  subj uuid;
  ma uuid; sv uuid; idr uuid;
  cls record;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-franvarostatistik-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Frånvarostatistik', 'rls-franvarostatistik-school', 'Europe/Stockholm', now()) RETURNING id INTO s;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s, 'FS 24/25', '2024-08-01', '2025-07-31', false, now()) RETURNING id INTO y1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "predecessorId", "updatedAt")
  VALUES (s, 'FS 25/26', '2025-08-01', '2026-07-31', false, y1, now()) RETURNING id INTO y2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "predecessorId", "updatedAt")
  VALUES (s, 'FS 26/27', '2026-08-01', '2096-07-31', true, y2, now()) RETURNING id INTO y3;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y1, 'FS6A', 6, now()) RETURNING id INTO c1;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "predecessorId", "updatedAt") VALUES (s, y2, 'FS7A', 7, c1, now()) RETURNING id INTO c2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "predecessorId", "updatedAt") VALUES (s, y3, 'FS8A', 8, c2, now()) RETURNING id INTO c3;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y3, 'FS8B', 8, now()) RETURNING id INTO d3;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y3, 'FS8C', 8, now()) RETURNING id INTO e3;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s, 'Matematik', 'FSMA', now()) RETURNING id INTO ma;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s, 'Svenska', 'FSSV', now()) RETURNING id INTO sv;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s, 'Idrott', 'FSID', now()) RETURNING id INTO idr;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s, 'fs-full@example.invalid', 'Statistik', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-d60000000001', true, now()),
    (s, 'fs-rektor@example.invalid', 'Statistik', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', '00000000-0000-4000-8000-d60000000002', true, now()),
    (s, 'fs-expedition@example.invalid', 'Statistik', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-d60000000003', true, now()),
    (s, 'fs-lasare@example.invalid', 'Statistik', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-d60000000005', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'fs-m1@example.invalid', 'Statistik', 'Mentor A', 'TEACHER', '00000000-0000-4000-8000-d60000000006', true, now()) RETURNING id INTO m1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'fs-m2@example.invalid', 'Statistik', 'Mentor B', 'TEACHER', '00000000-0000-4000-8000-d60000000007', true, now()) RETURNING id INTO m2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'fs-t3@example.invalid', 'Statistik', 'Utan klass', 'TEACHER', '00000000-0000-4000-8000-d60000000008', true, now()) RETURNING id INTO t3;
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt") VALUES
    (s, m1, y3, 'MENTORSKAP', 'Mentor 8A', 60, c3, now()),
    (s, m2, y3, 'MENTORSKAP', 'Mentor 8B', 60, d3, now());

  -- The pupils, in no class yet: the history below puts them in their classes.
  FOREACH i IN ARRAY ARRAY[1,2,3,4,5,6,7,8,9, 11,12,13,14,15,16, 21,22,23] LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (s, 'fs-p' || i || '@example.invalid', 'Elev', 'Statistik' || lpad(i::text, 2, '0'), 'STUDENT',
            ('00000000-0000-4000-8000-d6000000' || lpad((10 + i)::text, 4, '0'))::uuid, true, now());
  END LOOP;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'fs-g1@example.invalid', 'Statistik', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-d60000000041', true, now()) RETURNING id INTO u;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s, u, p."id" FROM "Users" p WHERE p."schoolId" = s AND p."email" = 'fs-p1@example.invalid';
  -- p9 has a protected identity.
  INSERT INTO "PersonProtections" ("userId", "schoolId", source)
  SELECT p."id", s, 'MANUAL' FROM "Users" p WHERE p."schoolId" = s AND p."email" = 'fs-p9@example.invalid';

  -- The history and the lessons, with the triggers held off.
  SET session_replication_role = replica;
  FOR cls IN SELECT "id", "email" FROM "Users" WHERE "schoolId" = s AND role = 'STUDENT' LOOP
    IF cls.email ~ '^fs-p[1-9]@' THEN
      INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom", "validTo") VALUES
        (s, cls.id, y1, c1, 6, '2024-08-01', '2025-08-01'),
        (s, cls.id, y2, c2, 7, '2025-08-01', '2026-08-01'),
        (s, cls.id, y3, c3, 8, '2026-08-01', NULL);
      UPDATE "Users" SET "studentGroupId" = c3 WHERE id = cls.id;
    ELSIF cls.email ~ '^fs-p1[1-6]@' THEN
      INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom", "validTo")
      VALUES (s, cls.id, y3, d3, 8, '2026-08-01', NULL);
      UPDATE "Users" SET "studentGroupId" = d3 WHERE id = cls.id;
    ELSE
      INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom", "validTo")
      VALUES (s, cls.id, y3, e3, 8, '2026-08-01', NULL);
      UPDATE "Users" SET "studentGroupId" = e3 WHERE id = cls.id;
    END IF;
  END LOOP;

  -- Every weekday of the three Septembers, three lessons a day (08:00, 09:00, 10:00; 50 minutes), for the cohort's
  -- class of the year; and in 2026 for 8B and 8C as well. A week of August 2026 for 8B alone.
  FOR d IN SELECT g::date FROM generate_series('2024-09-01'::date, '2026-09-30'::date, interval '1 day') g
            WHERE extract(isodow FROM g) < 6
              AND (to_char(g, 'YYYY-MM') IN ('2024-09', '2025-09', '2026-09')
                   OR g BETWEEN '2026-08-24' AND '2026-08-28') LOOP
    FOR hh IN 8..10 LOOP
      subj := CASE hh WHEN 8 THEN ma WHEN 9 THEN sv ELSE idr END;
      IF to_char(d, 'YYYY-MM') = '2024-09' THEN
        z := c1;
      ELSIF to_char(d, 'YYYY-MM') = '2025-09' THEN
        z := c2;
      ELSE
        z := c3;
      END IF;
      IF d NOT BETWEEN '2026-08-24' AND '2026-08-28' THEN
        INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
        VALUES (s, subj, z, d, (d + make_time(hh, 0, 0)) AT TIME ZONE 'Europe/Stockholm',
                (d + make_time(hh, 0, 0)) AT TIME ZONE 'Europe/Stockholm' + interval '50 minutes',
                CASE WHEN d = '2026-09-10' AND hh = 8 THEN 'CANCELLED' ELSE 'SCHEDULED' END::"LessonStatus", now())
        RETURNING id INTO l;
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, m1, 'LEAD');
      END IF;
      IF d >= '2026-08-01' THEN
        INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
        VALUES (s, subj, d3, d, (d + make_time(hh, 0, 0)) AT TIME ZONE 'Europe/Stockholm',
                (d + make_time(hh, 0, 0)) AT TIME ZONE 'Europe/Stockholm' + interval '50 minutes', 'SCHEDULED', now())
        RETURNING id INTO l;
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, m2, 'LEAD');
        IF d >= '2026-09-01' THEN
          INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
          VALUES (s, subj, e3, d, (d + make_time(hh, 0, 0)) AT TIME ZONE 'Europe/Stockholm',
                  (d + make_time(hh, 0, 0)) AT TIME ZONE 'Europe/Stockholm' + interval '50 minutes', 'SCHEDULED', now())
          RETURNING id INTO l;
          INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, t3, 'LEAD');
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  -- The marks: a pupil of the lesson's class on the lesson's day, as described at the top. Nobody on 2026-09-24
  -- (nor 8C, 8B's other days of August, or the marks 8B's last three pupils never got).
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt")
  SELECT cl."schoolId", cl."id", e."studentId",
         (CASE
            WHEN cl."status" = 'CANCELLED' THEN 'ABSENT'
            WHEN u."email" = 'fs-p1@example.invalid' AND to_char(cl."date", 'YYYY-MM') = '2024-09' AND extract(isodow FROM cl."date") = 3 AND extract(hour FROM cl."startsAt" AT TIME ZONE 'Europe/Stockholm') = 9 THEN 'ABSENT'
            WHEN u."email" = 'fs-p1@example.invalid' AND to_char(cl."date", 'YYYY-MM') = '2025-09' AND extract(isodow FROM cl."date") = 4 AND extract(hour FROM cl."startsAt" AT TIME ZONE 'Europe/Stockholm') = 10 THEN 'ABSENT'
            WHEN u."email" = 'fs-p1@example.invalid' AND to_char(cl."date", 'YYYY-MM') = '2026-09' AND extract(isodow FROM cl."date") = 1 AND extract(hour FROM cl."startsAt" AT TIME ZONE 'Europe/Stockholm') = 8 THEN 'ABSENT'
            WHEN u."email" = 'fs-p2@example.invalid' AND cl."date" IN ('2026-09-03', '2026-09-04') THEN 'EXCUSED'
            WHEN u."email" = 'fs-p3@example.invalid' AND extract(isodow FROM cl."date") = 5 AND extract(hour FROM cl."startsAt" AT TIME ZONE 'Europe/Stockholm') = 8 THEN 'LATE'
            WHEN u."email" = 'fs-p9@example.invalid' AND cl."date" = '2026-09-02' THEN 'ABSENT'
            WHEN u."email" = 'fs-p11@example.invalid' AND to_char(cl."date", 'YYYY-MM') = '2026-09' AND extract(isodow FROM cl."date") = 2 AND extract(hour FROM cl."startsAt" AT TIME ZONE 'Europe/Stockholm') = 9 THEN 'ABSENT'
            ELSE 'PRESENT'
          END)::"AttendanceStatus", now()
    FROM "CalendarLessons" cl
    JOIN "StudentEnrollments" e ON e."schoolId" = cl."schoolId" AND e."studentGroupId" = cl."studentGroupId"
     AND e."validFrom" <= cl."date" AND (e."validTo" IS NULL OR cl."date" < e."validTo")
    JOIN "Users" u ON u."id" = e."studentId"
   WHERE cl."schoolId" = s
     AND cl."date" <> '2026-09-24'
     AND NOT (u."email" = 'fs-p4@example.invalid' AND extract(hour FROM cl."startsAt" AT TIME ZONE 'Europe/Stockholm') = 10 AND cl."date" >= '2026-08-01')
     AND NOT (cl."date" BETWEEN '2026-08-24' AND '2026-08-28' AND u."email" !~ '^fs-p1[1-3]@');
  SET session_replication_role = origin;

  -- The months, counted as the nightly job counts them (the sections read the stored sums). Every month of the
  -- three läsår, up to yesterday: the months with no lesson are rows of nothing, which the doors leave out.
  FOR d IN SELECT g::date FROM generate_series('2024-08-01'::date, date_trunc('month', current_date - 1)::date, interval '1 month') g LOOP
    PERFORM app.absence_stats_month(s, d, current_date - 1);
  END LOOP;

  -- The other school: an administrator and a class, so that nothing here reaches it.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Frånvarostatistik annan', 'rls-franvarostatistik-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'FS annan', '2026-08-01', '2096-07-31', true, now()) RETURNING id INTO y1;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s2, y1, 'FS9A', 9, now()) RETURNING id INTO k2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'fs-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-d60000000051', true, now());

  -- A huvudman of its own that owns the school, and its planner, who reads the school as the läsare
  -- (…d60000000061). Its own, so that the sections about the existing huvudman count what they counted.
  INSERT INTO "Huvudmen" (name, "organisationNumber") VALUES ('RLS Frånvarostatistik huvudman', '2121000090') RETURNING id INTO h;
  INSERT INTO "HuvudmanMembers" ("huvudmanId", "authId", email, "firstName", "lastName", role, "isActive", "invitedAt")
  VALUES (h, '00000000-0000-4000-8000-d60000000061', 'fs-hm@example.invalid', 'Statistik', 'Planerare', 'PLANERARE', true, now())
  RETURNING id INTO km;
  INSERT INTO "HuvudmanSchools" ("schoolId", "huvudmanId", "requestedById") VALUES (s, h, km);
  INSERT INTO "HuvudmanSchoolEvents" ("huvudmanId", "schoolId", kind, "byMemberId") VALUES (h, s, 'REQUESTED', km);
  INSERT INTO "HuvudmanSchoolEvents" ("huvudmanId", "schoolId", kind, "byUserId") VALUES (h, s, 'JOINED', NULL);
END $$;

-- Elevens lektion för dagen (D7, 20270122091000), sections 395-399: a school of
-- its own, with its people and its lessons planted once, as the owner. The
-- moves themselves are the sections'. The lessons are tomorrow's (a move is
-- made for today or later), at the school's clock. Every id is made, not drawn
-- (people d7000000-0000-4000-8000-b000000000NN, the logins
-- 00000000-0000-4000-8000-d7000000NN00 with the same NN), so the sections name
-- people and lessons without a lookup: the unprivileged role reads no school
-- before a principal is set.
--
--   school …0000c1, the other school …0000c2   people (…b0000000NN, the login …d7000000NN00):
--   NN 01  FULL                                 NN 06  T1, teacher of X (D77A)
--   NN 03  EXPEDITION                           NN 07  T2, teacher of Y, C and E (D77B)
--   NN 05  LASARE                               NN 08  M, teacher, mentor of D77A, teaches nothing
--   NN 09  T4, teaches Z and nothing else, mentors nobody
--   NN 11  P1 (D77A)   NN 12  P2 (D77A)   NN 13  P3 (D77B)
--   NN 21  G1 (P1)     NN 22  G2 (P3)
--   NN 31  the other school's FULL, 32 its pupil, 34 its teacher
--
--   lessons …000000000aNN, tomorrow:
--     a01 X  D77A Matematik 09:00-10:00, T1       a02 Y  D77B Engelska 09:00-10:00, T2
--     a03 Z  D77B Svenska   09:30-10:30, T4       a04 W  D77A Svenska   11:00-12:00, T1 (not parallel to X)
--     a05 C  D77B Engelska  09:00-10:00, T2, CANCELLED (MANUAL)
--     a06 E  D77B Engelska  09:00-10:00, T2, CANCELLED (EVENT: replaced by an activity)
--     a07 the other school's lesson, 09:00-10:00 (a pupil of the first school is never moved to it)
DO $$
DECLARE
  s1 uuid := 'd7000000-0000-4000-8000-0000000000c1';
  s2 uuid := 'd7000000-0000-4000-8000-0000000000c2';
  y uuid;
  y2 uuid;
  ka uuid;
  kb uuid;
  k2 uuid;
  mat uuid;
  eng uuid;
  sve uuid;
  sub2 uuid;
  tomorrow date;
  clock text := 'Europe/Stockholm';
  -- A person's id and login by number.
  pid text := 'd7000000-0000-4000-8000-b000000000';
  lid text := '00000000-0000-4000-8000-d7000000';
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-d7-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (id, name, slug, timezone, "updatedAt")
  VALUES (s1, 'RLS Elevens lektion', 'rls-d7-school', clock, now());
  tomorrow := (now() AT TIME ZONE clock)::date + 1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'D7', tomorrow - 700, tomorrow + 700, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'D77A', 7, now()) RETURNING id INTO ka;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'D77B', 7, now()) RETURNING id INTO kb;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (s1, 'D7 Matematik', now()) RETURNING id INTO mat;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (s1, 'D7 Engelska', now()) RETURNING id INTO eng;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (s1, 'D7 Svenska', now()) RETURNING id INTO sve;

  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    ((pid || '01')::uuid, s1, 'd7-full@example.invalid', 'D7', 'Full', 'SCHOOL_ADMIN', 'FULL', (lid || '0100')::uuid, true, now()),
    ((pid || '03')::uuid, s1, 'd7-expedition@example.invalid', 'D7', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', (lid || '0300')::uuid, true, now()),
    ((pid || '05')::uuid, s1, 'd7-lasare@example.invalid', 'D7', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', (lid || '0500')::uuid, true, now());
  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    ((pid || '06')::uuid, s1, 'd7-t1@example.invalid', 'D7', 'Lärare Ett', 'TEACHER', (lid || '0600')::uuid, true, now()),
    ((pid || '07')::uuid, s1, 'd7-t2@example.invalid', 'D7', 'Lärare Två', 'TEACHER', (lid || '0700')::uuid, true, now()),
    ((pid || '08')::uuid, s1, 'd7-m@example.invalid', 'D7', 'Mentor', 'TEACHER', (lid || '0800')::uuid, true, now()),
    ((pid || '09')::uuid, s1, 'd7-t4@example.invalid', 'D7', 'Lärare Fyra', 'TEACHER', (lid || '0900')::uuid, true, now());
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
  VALUES (s1, (pid || '08')::uuid, y, 'MENTORSKAP', 'Mentor D77A', 60, ka, now());

  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    ((pid || '11')::uuid, s1, 'd7-p1@example.invalid', 'D7', 'Elev Ett', 'STUDENT', (lid || '1100')::uuid, true, ka, now()),
    ((pid || '12')::uuid, s1, 'd7-p2@example.invalid', 'D7', 'Elev Två', 'STUDENT', (lid || '1200')::uuid, true, ka, now()),
    ((pid || '13')::uuid, s1, 'd7-p3@example.invalid', 'D7', 'Elev Tre', 'STUDENT', (lid || '1300')::uuid, true, kb, now());
  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    ((pid || '21')::uuid, s1, 'd7-g1@example.invalid', 'D7', 'Vårdnadshavare Ett', 'GUARDIAN', (lid || '2100')::uuid, true, now()),
    ((pid || '22')::uuid, s1, 'd7-g2@example.invalid', 'D7', 'Vårdnadshavare Två', 'GUARDIAN', (lid || '2200')::uuid, true, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES
    (s1, (pid || '21')::uuid, (pid || '11')::uuid),
    (s1, (pid || '22')::uuid, (pid || '13')::uuid);

  INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "cancelCause", "updatedAt") VALUES
    ('d7000000-0000-4000-8000-000000000a01', s1, mat, ka, tomorrow, (tomorrow + time '09:00') AT TIME ZONE clock, (tomorrow + time '10:00') AT TIME ZONE clock, 'SCHEDULED', NULL, now()),
    ('d7000000-0000-4000-8000-000000000a02', s1, eng, kb, tomorrow, (tomorrow + time '09:00') AT TIME ZONE clock, (tomorrow + time '10:00') AT TIME ZONE clock, 'SCHEDULED', NULL, now()),
    ('d7000000-0000-4000-8000-000000000a03', s1, sve, kb, tomorrow, (tomorrow + time '09:30') AT TIME ZONE clock, (tomorrow + time '10:30') AT TIME ZONE clock, 'SCHEDULED', NULL, now()),
    ('d7000000-0000-4000-8000-000000000a04', s1, sve, ka, tomorrow, (tomorrow + time '11:00') AT TIME ZONE clock, (tomorrow + time '12:00') AT TIME ZONE clock, 'SCHEDULED', NULL, now()),
    ('d7000000-0000-4000-8000-000000000a05', s1, eng, kb, tomorrow, (tomorrow + time '09:00') AT TIME ZONE clock, (tomorrow + time '10:00') AT TIME ZONE clock, 'CANCELLED', 'MANUAL', now()),
    ('d7000000-0000-4000-8000-000000000a06', s1, eng, kb, tomorrow, (tomorrow + time '09:00') AT TIME ZONE clock, (tomorrow + time '10:00') AT TIME ZONE clock, 'CANCELLED', 'EVENT', now());
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId") VALUES
    (s1, 'd7000000-0000-4000-8000-000000000a01', (pid || '06')::uuid),
    (s1, 'd7000000-0000-4000-8000-000000000a02', (pid || '07')::uuid),
    (s1, 'd7000000-0000-4000-8000-000000000a03', (pid || '09')::uuid),
    (s1, 'd7000000-0000-4000-8000-000000000a04', (pid || '06')::uuid),
    (s1, 'd7000000-0000-4000-8000-000000000a05', (pid || '07')::uuid),
    (s1, 'd7000000-0000-4000-8000-000000000a06', (pid || '07')::uuid);

  -- The other school: its own admin, class, pupil, teacher and a lesson at the same hour.
  INSERT INTO "Schools" (id, name, slug, timezone, "updatedAt")
  VALUES (s2, 'RLS Elevens lektion annan', 'rls-d7-annan', clock, now());
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'D7 annan', tomorrow - 700, tomorrow + 700, true, now()) RETURNING id INTO y2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'D79A', 9, now()) RETURNING id INTO k2;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (s2, 'D7 annan Matematik', now()) RETURNING id INTO sub2;
  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES ((pid || '31')::uuid, s2, 'd7-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', (lid || '3100')::uuid, true, now());
  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES ((pid || '32')::uuid, s2, 'd7-annan-p@example.invalid', 'Annan', 'Elev', 'STUDENT', (lid || '3200')::uuid, true, k2, now());
  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES ((pid || '34')::uuid, s2, 'd7-annan-t@example.invalid', 'Annan', 'Lärare', 'TEACHER', (lid || '3400')::uuid, true, now());
  INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES ('d7000000-0000-4000-8000-000000000a07', s2, sub2, k2, tomorrow, (tomorrow + time '09:00') AT TIME ZONE clock, (tomorrow + time '10:00') AT TIME ZONE clock, 'SCHEDULED', now());
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId")
  VALUES (s2, 'd7000000-0000-4000-8000-000000000a07', (pid || '34')::uuid);
END $$;

-- The matrix school's row for Elevens lektion för dagen (20270122091000), so the
-- role matrix (section 116) has a row to probe: a pupil moved, in 2030, between
-- two parallel lessons of the pupil's class. Written by the owner, once; the
-- arrival is the target's named pupil, as the door writes it.
DO $$
DECLARE
  m uuid;
  pupil uuid;
  grp uuid;
  subj uuid;
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  mv uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "LessonPupilMoves" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id, "studentGroupId" INTO pupil, grp FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000112';
  SELECT id INTO subj FROM "Subjects" WHERE "schoolId" = m ORDER BY "createdAt", id LIMIT 1;
  IF pupil IS NULL OR grp IS NULL OR subj IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks the pupil, class or subject for a pupil''s move';
  END IF;
  INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt") VALUES
    (a, m, subj, grp, '2030-10-01', '2030-10-01 09:00+02', '2030-10-01 10:00+02', now()),
    (b, m, subj, grp, '2030-10-01', '2030-10-01 09:00+02', '2030-10-01 10:00+02', now());
  INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (m, pupil, a, b) RETURNING id INTO mv;
  INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "moveId") VALUES (m, b, pupil, mv);
END $$;

-- Måltidskollen (D8, 20270123090000), sections 400-404: a school with a kitchen.
-- Two classes eat on D = today + 3 (MD7A and MD7B, 10:30-11:00 in the school's time) and MD7A again on the day
-- after; the cut-off is 08:30 and the letter is on. MD7A has four pupils (one has left), MD7B two. On D:
-- p1 is reported absent for the day the evening before (counted off), p2 for the day at 09:00 on D (after the
-- cut-off: shown, not counted off), p3 from 10:45 to 12:00 (does not cover the sitting: eats), q1 from 08:00 to
-- 11:00 (covers it: counted off), and p4, who has left, has an old report (not a pupil to count). MD7B has a
-- replacement lesson over lunch (a schemabrytande aktivitet) and a teacher with a pedagogisk lunch at 10:45-11:15
-- on D's weekday. The pupils' and the teacher's e-mail addresses are only the fixtures' own.
DO $$
DECLARE
  s1 uuid; s2 uuid; y uuid; y2 uuid; ga uuid; gb uuid; subj uuid; batch uuid; act uuid; les uuid; t1 uuid; con uuid; duty uuid;
  p1 uuid; p2 uuid; p3 uuid; p4 uuid; q1 uuid; adm uuid;
  d date := current_date + 3;
  tz text := 'Europe/Stockholm';
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-maltidskollen-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Måltidskollen', 'rls-maltidskollen-school', tz, now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Måltidskollen', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'MD7A', 7, now()) RETURNING id INTO ga;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'MD7B', 7, now()) RETURNING id INTO gb;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'md-full@example.invalid', 'Måltid', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f80000000001', true, now()),
    (s1, 'md-rektor@example.invalid', 'Måltid', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', '00000000-0000-4000-8000-f80000000002', true, now()),
    (s1, 'md-schemalaggare@example.invalid', 'Måltid', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', '00000000-0000-4000-8000-f80000000003', true, now()),
    (s1, 'md-expedition@example.invalid', 'Måltid', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-f80000000004', true, now()),
    (s1, 'md-lasare@example.invalid', 'Måltid', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-f80000000005', true, now());
  SELECT id INTO adm FROM "Users" WHERE "schoolId" = s1 AND email = 'md-expedition@example.invalid';
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'md-t1@example.invalid', 'Måltid', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-f80000000006', true, now()) RETURNING id INTO t1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'md-guardian@example.invalid', 'Måltid', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-f80000000007', true, now());

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'md-p1@example.invalid', 'Måltid', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-f80000000011', true, ga, now()) RETURNING id INTO p1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'md-p2@example.invalid', 'Måltid', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-f80000000012', true, ga, now()) RETURNING id INTO p2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'md-p3@example.invalid', 'Måltid', 'Elev Tre', 'STUDENT', '00000000-0000-4000-8000-f80000000013', true, ga, now()) RETURNING id INTO p3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'md-p5@example.invalid', 'Måltid', 'Elev Fem', 'STUDENT', '00000000-0000-4000-8000-f80000000015', true, ga, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "deactivatedAt", "studentGroupId", "updatedAt")
  VALUES (s1, 'md-p4@example.invalid', 'Måltid', 'Elev Fyra', 'STUDENT', '00000000-0000-4000-8000-f80000000014', false, now(), ga, now()) RETURNING id INTO p4;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'md-q1@example.invalid', 'Måltid', 'Elev Sex', 'STUDENT', '00000000-0000-4000-8000-f80000000016', true, gb, now()) RETURNING id INTO q1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'md-q2@example.invalid', 'Måltid', 'Elev Sju', 'STUDENT', '00000000-0000-4000-8000-f80000000017', true, gb, now());

  INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt") VALUES
    (s1, ga, d, (d + time '10:30') AT TIME ZONE tz, (d + time '11:00') AT TIME ZONE tz, now()),
    (s1, gb, d, (d + time '10:30') AT TIME ZONE tz, (d + time '11:00') AT TIME ZONE tz, now()),
    (s1, ga, d + 1, ((d + 1) + time '10:30') AT TIME ZONE tz, ((d + 1) + time '11:00') AT TIME ZONE tz, now());
  INSERT INTO "KitchenSettings" ("schoolId", "cutoffTime", "letterEnabled", "kitchenEmail")
  VALUES (s1, '08:30', true, 'kok@example.invalid');

  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, "startTime", "endTime", "createdAt") VALUES
    (s1, p1, adm, d, NULL, NULL, ((d - 1) + time '19:00') AT TIME ZONE tz),
    (s1, p2, adm, d, NULL, NULL, (d + time '09:00') AT TIME ZONE tz),
    (s1, p3, adm, d, '10:45', '12:00', ((d - 1) + time '19:00') AT TIME ZONE tz),
    (s1, p4, adm, d, NULL, NULL, ((d - 1) + time '19:00') AT TIME ZONE tz),
    (s1, q1, adm, d, '08:00', '11:00', ((d - 1) + time '19:00') AT TIME ZONE tz);

  -- The replacement lesson of an activity over MD7B's lunch.
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (s1, 'Friluftsdag', now()) RETURNING id INTO subj;
  INSERT INTO "CancellationBatches" ("schoolId", "academicYearId", name, cause, "fromDate", "toDate", scope, "groupIds")
  VALUES (s1, y, 'Friluftsdag', 'EVENT', d, d, 'GROUPS', ARRAY[gb]) RETURNING id INTO batch;
  INSERT INTO "ScheduleActivities" ("schoolId", "academicYearId", "batchId", "replacementSubjectId")
  VALUES (s1, y, batch, subj) RETURNING id INTO act;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES (s1, subj, gb, d, (d + time '08:30') AT TIME ZONE tz, (d + time '14:30') AT TIME ZONE tz, 'SCHEDULED', now()) RETURNING id INTO les;
  INSERT INTO "ScheduleActivityLessons" ("activityId", "calendarLessonId", "studentGroupId", date, "schoolId")
  VALUES (act, les, gb, d, s1);

  -- A pedagogisk lunch with a fixed time on D's weekday.
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt")
  VALUES (s1, t1, y, 'PEDAGOGISK_LUNCH', 'Lunch', 30, now()) RETURNING id INTO duty;
  INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, "updatedAt")
  VALUES (s1, 'TEACHER', t1, extract(isodow FROM d)::integer, '10:45', '11:15', 'UNAVAILABLE', now()) RETURNING id INTO con;
  INSERT INTO "TeacherDutySlots" ("schoolId", "teacherDutyId", "availabilityConstraintId") VALUES (s1, duty, con);

  -- The other school: its own administrator, class, pupils and a sitting on the same day, an address and the
  -- letter off (it is not written to).
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Måltidskollen annan', 'rls-maltidskollen-annan', tz, now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Måltidskollen annan', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s2, y2, 'MD9A', 9, now()) RETURNING id INTO ga;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'md-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f80000000031', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s2, 'md-annan-p@example.invalid', 'Annan', 'Elev', 'STUDENT', '00000000-0000-4000-8000-f80000000032', true, ga, now());
  INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (s2, ga, d, (d + time '11:30') AT TIME ZONE tz, (d + time '12:00') AT TIME ZONE tz, now());
  INSERT INTO "KitchenSettings" ("schoolId", "cutoffTime", "letterEnabled", "kitchenEmail")
  VALUES (s2, '09:00', false, 'annan@example.invalid');
END $$;

-- The matrix school's row for Måltidskollen (20270123090000), so the role matrix (section 116) has a row of the
-- table to probe: a cut-off and an address, the letter off. Written by the owner, once.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "KitchenSettings" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "KitchenSettings" ("schoolId", "cutoffTime", "letterEnabled", "kitchenEmail") VALUES (m, '08:30', false, 'kok@example.invalid');
END $$;

-- Klasslärarens schema (20270128090000), sections 425-429: a school of its own, with its
-- people, classes and lessons planted once, as the owner. The changes themselves are the sections'.
--
--   …a50000000001  FULL       …02  REKTOR     …03  EXPEDITION   …04  SCHEMALAGGARE   …05  LASARE
--   …a50000000006  K1, teacher, klasslärare of KL4A (appointed by …04)
--   …a50000000007  K2, teacher, klasslärare of KL4B (appointed by …04)
--   …a50000000008  T3, teacher, no appointment; teaches KL4A's music
--   …a50000000009  K3, teacher, klasslärare of KL4C, appointed by …03 (the expedition: the appointment lapses)
--   …a5000000000a  K4, teacher, klasslärare of KL4D, shared with the other school
--   …a50000000011  P1 (KL4A)   …12  P2 (KL4A, also in the replacing group SvA)   …13  P3 (KL4B)
--   …a50000000031  the other school's FULL, …32 its teacher
--
-- KL4A's lessons, all K1's unless said (S: Mon 08:30 matte, 09:45 svenska, 11:00 idrott; Tue 09:00 musik T3;
-- Wed 09:00 engelska with KL4B, 10:00 parked matte; Thu 09:00 slöjd in a block, 10:00 matte in a lent room,
-- 11:00 engelska; Fri 08:30 matte; and slöjd for KL4A-h1 Tue 10:00). Open to the klasslärare: Monday to Thursday
-- 08:00-12:00 for every class, and Friday 08:00-10:00 for KL4B alone.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  y2 uuid;
  ca uuid; cb uuid; cc uuid; cd uuid; ha uuid; sva uuid;
  k1 uuid; k2 uuid; t3 uuid; k3 uuid; k4 uuid; adm_full uuid; adm_sched uuid; adm_exp uuid; p1 uuid; p2 uuid; p3 uuid;
  ma uuid; sv uuid; mu uuid; en uuid; sl uuid; idr uuid; nat uuid;
  r1 uuid; r2 uuid; r3 uuid; r4 uuid; r_other uuid;
  blk uuid; req uuid;
  m_ma uuid; m_ma_fri uuid; m_sv uuid; m_id uuid; m_en uuid; m_sl uuid;
  other_admin uuid; other_teacher uuid;
  d_mon date;
  d_thu date;
  c uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-klasslarare-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Klasslärare', 'rls-klasslarare-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Klasslärare', current_date - 300, current_date + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s1, y, 'KL4A', 4, now()) RETURNING id INTO ca;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s1, y, 'KL4B', 4, now()) RETURNING id INTO cb;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s1, y, 'KL4C', 4, now()) RETURNING id INTO cc;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s1, y, 'KL4D', 4, now()) RETURNING id INTO cd;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "halfOfId", "updatedAt")
  VALUES (s1, y, 'KL4A-h1', 4, 'TEACHING_GROUP', ca, now()) RETURNING id INTO ha;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt")
  VALUES (s1, y, 'KL SvA4', 4, 'TEACHING_GROUP', now()) RETURNING id INTO sva;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'kl-full@example.invalid', 'Klasslärare', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-a50000000001', true, now()),
    (s1, 'kl-rektor@example.invalid', 'Klasslärare', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', '00000000-0000-4000-8000-a50000000002', true, now()),
    (s1, 'kl-expedition@example.invalid', 'Klasslärare', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-a50000000003', true, now()),
    (s1, 'kl-schema@example.invalid', 'Klasslärare', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', '00000000-0000-4000-8000-a50000000004', true, now()),
    (s1, 'kl-lasare@example.invalid', 'Klasslärare', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-a50000000005', true, now());
  SELECT id INTO adm_full FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-a50000000001';
  SELECT id INTO adm_exp FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-a50000000003';
  SELECT id INTO adm_sched FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-a50000000004';
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kl-k1@example.invalid', 'Klasslärare', 'K1', 'TEACHER', '00000000-0000-4000-8000-a50000000006', true, now()) RETURNING id INTO k1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kl-k2@example.invalid', 'Klasslärare', 'K2', 'TEACHER', '00000000-0000-4000-8000-a50000000007', true, now()) RETURNING id INTO k2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kl-t3@example.invalid', 'Klasslärare', 'T3', 'TEACHER', '00000000-0000-4000-8000-a50000000008', true, now()) RETURNING id INTO t3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kl-k3@example.invalid', 'Klasslärare', 'K3', 'TEACHER', '00000000-0000-4000-8000-a50000000009', true, now()) RETURNING id INTO k3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'kl-k4@example.invalid', 'Klasslärare', 'K4', 'TEACHER', '00000000-0000-4000-8000-a5000000000a', true, now()) RETURNING id INTO k4;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (s1, 'kl-p1@example.invalid', 'Klasslärare', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-a50000000011', true, ca, now()),
    (s1, 'kl-p2@example.invalid', 'Klasslärare', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-a50000000012', true, ca, now()),
    (s1, 'kl-p3@example.invalid', 'Klasslärare', 'Elev Tre', 'STUDENT', '00000000-0000-4000-8000-a50000000013', true, cb, now());
  SELECT id INTO p2 FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-a50000000012';
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, sva, p2);

  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'KL Matematik', 'KLMA', now()) RETURNING id INTO ma;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'KL Svenska', 'KLSV', now()) RETURNING id INTO sv;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'KL Musik', 'KLMU', now()) RETURNING id INTO mu;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'KL Engelska', 'KLEN', now()) RETURNING id INTO en;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'KL Slöjd', 'KLSL', now()) RETURNING id INTO sl;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'KL Idrott', 'KLID', now()) RETURNING id INTO idr;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'KL NO', 'KLNO', now()) RETURNING id INTO nat;
  -- SvA4 takes the pupils it has out of svenska.
  UPDATE "StudentGroups" SET "replacesSubjectId" = sv WHERE id = sva;

  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'KL Sal 1', now()) RETURNING id INTO r1;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'KL Sal 2', now()) RETURNING id INTO r2;
  INSERT INTO "Rooms" ("schoolId", name, "requiresApproval", "updatedAt") VALUES (s1, 'KL Aula (kräver godkännande)', true, now()) RETURNING id INTO r3;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'KL Hall (utlånad)', now()) RETURNING id INTO r4;

  -- The other school, which borrows the hall and shares K4.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Klasslärare annan', 'rls-klasslarare-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Klasslärare annan', current_date - 300, current_date + 300, true, now()) RETURNING id INTO y2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'kl-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-a50000000031', true, now()) RETURNING id INTO other_admin;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'kl-annan-teacher@example.invalid', 'Annan', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-a50000000032', true, now()) RETURNING id INTO other_teacher;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s2, 'KL Annan sal', now()) RETURNING id INTO r_other;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s2, y2, 'KL9A', 9, now());
  INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime",
                           "startDate", "endDate", status, note, "requestedById", "decidedById", "decidedAt")
  VALUES (s1, r4, s2, r_other, 4, '10:00', '11:00', current_date - 100, current_date + 200, 'APPROVED', 'Idrott', other_admin, adm_full, now());
  INSERT INTO "SharedTeacherMarks" ("schoolId", "teacherId", "withSchoolId") VALUES (s1, k4, s2);

  -- The appointments. K3's was made by the expedition, who does not write Schemaläggning.
  INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId") VALUES
    (s1, y, ca, k1, adm_sched), (s1, y, cb, k2, adm_sched), (s1, y, cc, k3, adm_exp), (s1, y, cd, k4, adm_sched);
  -- Open: Monday to Thursday 08:00-12:00 for every class; Friday 08:00-10:00 for KL4B alone.
  INSERT INTO "ClassTeacherOpenTimes" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime")
  SELECT s1, y, NULL, d, '08:00', '12:00' FROM generate_series(1, 4) d;
  INSERT INTO "ClassTeacherOpenTimes" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime")
  VALUES (s1, y, cb, 5, '08:00', '10:00');

  -- The grundschema.
  INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES (s1, y, 'KL block', now()) RETURNING id INTO blk;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "blockId", "updatedAt")
  VALUES (s1, y, sl, ca, k1, 1, blk, now());
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "updatedAt")
  VALUES (s1, y, idr, ca, k1, 2, now()) RETURNING id INTO req;
  INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt") VALUES (s1, req, t3, 1, 60, now());
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isParked", "updatedAt") VALUES
    (s1, y, ma,  ca, k1, r1, 1, '08:30', '09:30', false, now()),
    (s1, y, sv,  ca, k1, r1, 1, '09:45', '10:45', false, now()),
    (s1, y, idr, ca, k1, r1, 1, '11:00', '12:00', false, now()),
    (s1, y, mu,  ca, t3, r2, 2, '09:00', '10:00', false, now()),
    (s1, y, en,  ca, k1, r1, 3, '09:00', '10:00', false, now()),
    (s1, y, ma,  ca, k1, r1, 3, '10:00', '11:00', true,  now()),
    (s1, y, sl,  ca, k1, r1, 4, '09:00', '10:00', false, now()),
    (s1, y, ma,  ca, k1, r4, 4, '10:00', '11:00', false, now()),
    (s1, y, en,  ca, k1, r1, 4, '11:00', '11:30', false, now()),
    (s1, y, ma,  ca, k1, r1, 5, '08:30', '09:30', false, now()),
    (s1, y, sl,  ha, k1, r1, 2, '10:00', '11:00', false, now()),
    -- NO is read by the whole class on Tuesday and by its half on Wednesday: the whole class's lesson is half of a pair.
    (s1, y, nat, ca, k1, r2, 2, '11:00', '12:00', false, now()),
    (s1, y, nat, ha, k1, r2, 3, '11:00', '12:00', false, now()),
    (s1, y, ma,  cb, k2, r2, 1, '08:30', '09:30', false, now()),
    (s1, y, ma,  cb, k2, r2, 5, '08:30', '09:30', false, now()),
    (s1, y, ma,  cc, k3, r1, 2, '08:30', '09:30', false, now()),
    (s1, y, ma,  cd, k4, r1, 2, '11:00', '12:00', false, now());
  SELECT id INTO m_en FROM "MasterLessons" WHERE "schoolId" = s1 AND "studentGroupId" = ca AND "dayOfWeek" = 3 AND "startTime" = '09:00';
  INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES (s1, m_en, cb);

  -- Dated lessons: next Monday at least a week ahead, and the Thursday after it.
  d_mon := current_date + 7 + ((8 - extract(isodow FROM current_date + 7)::integer) % 7);
  d_thu := d_mon + 3;
  FOR c IN SELECT id FROM "MasterLessons" WHERE "schoolId" = s1 AND "dayOfWeek" IN (1, 4) AND NOT "isParked" LOOP
    INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", "updatedAt")
    SELECT m."schoolId", m.id, m."subjectId", m."studentGroupId", m."roomId",
           CASE m."dayOfWeek" WHEN 1 THEN d_mon ELSE d_thu END,
           (CASE m."dayOfWeek" WHEN 1 THEN d_mon ELSE d_thu END + m."startTime") AT TIME ZONE 'Europe/Stockholm',
           (CASE m."dayOfWeek" WHEN 1 THEN d_mon ELSE d_thu END + m."endTime") AT TIME ZONE 'Europe/Stockholm',
           now()
      FROM "MasterLessons" m WHERE m.id = c;
  END LOOP;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role)
  SELECT cl."schoolId", cl.id, m."teacherId", 'LEAD'
    FROM "CalendarLessons" cl JOIN "MasterLessons" m ON m.id = cl."masterLessonId"
   WHERE cl."schoolId" = s1 AND m."teacherId" IS NOT NULL;
  -- One lesson already past (yesterday), K1's matte.
  INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", "updatedAt")
  SELECT m."schoolId", m.id, m."subjectId", m."studentGroupId", m."roomId", current_date - 1,
         ((current_date - 1) + '08:30'::time) AT TIME ZONE 'Europe/Stockholm', ((current_date - 1) + '09:30'::time) AT TIME ZONE 'Europe/Stockholm', now()
    FROM "MasterLessons" m WHERE m."schoolId" = s1 AND m."studentGroupId" = ca AND m."dayOfWeek" = 1 AND m."startTime" = '08:30';
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role)
  SELECT cl."schoolId", cl.id, k1, 'LEAD' FROM "CalendarLessons" cl WHERE cl."schoolId" = s1 AND cl.date = current_date - 1;
END $$;

-- The same school's rooms in every state a room loan can be in (section 428, app.class_teacher_room_is_lent_in):
-- one asked for and not decided, one that was approved and then revoked (it has ended), one approved whose last
-- day has gone by, and one this school borrows from the other (the borrower's side of the same function). The
-- hall of the block above is the approved one, lent out. Planted apart from that block, and once, so that a
-- database that already holds the school gets them too. A loan is written by the owner here: no role holds a
-- policy that inserts one.
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  adm_full uuid;
  other_admin uuid;
  rp uuid; re uuid; ru uuid; rl uuid;
  o_u uuid; o_b uuid;
BEGIN
  SELECT id INTO s1 FROM "Schools" WHERE slug = 'rls-klasslarare-school';
  SELECT id INTO s2 FROM "Schools" WHERE slug = 'rls-klasslarare-annan';
  IF s1 IS NULL OR s2 IS NULL OR EXISTS (SELECT 1 FROM "Rooms" WHERE "schoolId" = s1 AND name = 'KL Sal P (förfrågad)') THEN
    RETURN;
  END IF;
  SELECT id INTO adm_full FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-a50000000001';
  SELECT id INTO other_admin FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-a50000000031';
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'KL Sal P (förfrågad)', now()) RETURNING id INTO rp;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'KL Sal E (återkallad)', now()) RETURNING id INTO re;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'KL Sal U (utgången)', now()) RETURNING id INTO ru;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'KL Sal L (inlånad)', now()) RETURNING id INTO rl;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s2, 'KL Annan sal U', now()) RETURNING id INTO o_u;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s2, 'KL Annan sal B', now()) RETURNING id INTO o_b;
  -- Asked for, not decided: the room is spoken for.
  INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomName", "dayOfWeek", "startTime", "endTime",
                           "startDate", "endDate", status, note, "requestedById")
  VALUES (s1, rp, s2, 'Hallen P', 2, '10:00', '11:00', current_date, current_date + 100, 'PENDING', 'Förfrågan', other_admin);
  -- Approved and then revoked: it has ended, and the room is the school's again.
  INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomName", "dayOfWeek", "startTime", "endTime",
                           "startDate", "endDate", status, note, "requestedById", "decidedById", "decidedAt", "endedAt")
  VALUES (s1, re, s2, 'Hallen E', 2, '10:00', '11:00', current_date - 30, current_date + 100, 'REVOKED', 'Återkallad', other_admin, adm_full,
          now() - interval '20 days', now() - interval '1 day');
  -- Approved, and its last day was ten days ago.
  INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime",
                           "startDate", "endDate", status, note, "requestedById", "decidedById", "decidedAt")
  VALUES (s1, ru, s2, o_u, 2, '10:00', '11:00', current_date - 120, current_date - 10, 'APPROVED', 'Utgången', other_admin, adm_full,
          now() - interval '110 days');
  -- Approved, and lent TO this school: its own room stands for the other school's.
  INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime",
                           "startDate", "endDate", status, note, "requestedById", "decidedById", "decidedAt")
  VALUES (s2, o_b, s1, rl, 3, '10:00', '11:00', current_date - 10, current_date + 200, 'APPROVED', 'Inlånad', adm_full, other_admin, now());
END $$;

-- The other school's lessons (section 428): a template lesson and a dated one for its class, so that the klasslärare's
-- frame can be asked about a lesson of another school and answer that it is not there. Planted apart and once, as above.
DO $$
DECLARE
  s2 uuid;
  y2 uuid;
  c9 uuid;
  sub uuid;
  m uuid;
BEGIN
  SELECT id INTO s2 FROM "Schools" WHERE slug = 'rls-klasslarare-annan';
  IF s2 IS NULL OR EXISTS (SELECT 1 FROM "Subjects" WHERE "schoolId" = s2 AND code = 'KLXX') THEN
    RETURN;
  END IF;
  SELECT g.id, g."academicYearId" INTO c9, y2 FROM "StudentGroups" g WHERE g."schoolId" = s2 AND g.name = 'KL9A';
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s2, 'KL Annan ämne', 'KLXX', now()) RETURNING id INTO sub;
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "isParked", "updatedAt")
  VALUES (s2, y2, sub, c9, 2, '08:30', '09:30', false, now()) RETURNING id INTO m;
  INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (s2, m, sub, c9, current_date + 20, ((current_date + 20) + '08:30'::time) AT TIME ZONE 'Europe/Stockholm',
          ((current_date + 20) + '09:30'::time) AT TIME ZONE 'Europe/Stockholm', now());
END $$;

-- The matrix school's rows for Klasslärarens schema (20270128090000), so the role matrix (section 116)
-- has a row of each table to probe: its teacher is klasslärare of its class, one span is open, the
-- school's option is set, and a draft waits to cancel a lesson of the class. Written by the owner, once.
DO $$
DECLARE
  m uuid;
  yr uuid;
  grp uuid;
  teacher uuid;
  admin_full uuid;
  lesson uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "ClassTeacherSettings" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO teacher FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000111';
  SELECT id INTO admin_full FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  SELECT g.id, g."academicYearId" INTO grp, yr FROM "StudentGroups" g WHERE g."schoolId" = m AND g.name = 'Roller 7A';
  IF teacher IS NULL OR admin_full IS NULL OR grp IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks the teacher, administrator or class for a klasslärare appointment';
  END IF;
  INSERT INTO "ClassTeacherSettings" ("schoolId", "selfPublish") VALUES (m, false);
  INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId", "appointedByUserId")
  VALUES (m, yr, grp, teacher, admin_full);
  INSERT INTO "ClassTeacherOpenTimes" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime")
  VALUES (m, yr, NULL, 2, '08:00', '12:00');
  SELECT id INTO lesson FROM "CalendarLessons" WHERE "schoolId" = m ORDER BY "startsAt", id LIMIT 1;
  IF lesson IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school has no calendar lesson for a klasslärare draft';
  END IF;
  INSERT INTO "ClassTeacherChanges" ("schoolId", "academicYearId", "studentGroupId", "authorId", kind, "calendarLessonId", "baseVersion", "baseSnapshot")
  VALUES (m, yr, grp, teacher, 'OCCASION_CANCEL', lesson, 'fixture', '{}');
END $$;

-- Checklistor (F5, 20270129091000), sections 430-434. A school with the people the tests
-- need: pupils in two classes and one teaching group, and a teacher in each relation to them
-- (teaches, co-teaches with a named pupil, mentors, teaches a parked lesson only, teaches a
-- class of a year that is not active, has nothing to do with any of them). The tests find
-- everybody by e-mail address (cl-*@example.invalid). The auth ids are f5000000NNNN.
--
--   pupils    p1 C7A + TG1         p2 C7A          p3 C7B         p4 C7A, protected identity
--             p5 C7B + TG1         p6 C7B, has left                p7 C6A (last year's class)
--   teachers  t1 teaches TG1 (L1) and a parked lesson of C7B   t2 mentors C7A (p1 p2 p4)
--             t3 teaches C7B (L3)                              t4 co-teaches L1, p7 named on it
--             t5 teaches C6A of the inactive year               t6 nothing
--   guardians g1 (p1 p2)  g2 (p1)  g3 (p3)  g4 (p4)
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  yo uuid;
  y2 uuid;
  ca uuid;
  cb uuid;
  c6 uuid;
  tg uuid;
  c9 uuid;
  subj uuid;
  t1 uuid;
  t2 uuid;
  t3 uuid;
  t4 uuid;
  t5 uuid;
  t6 uuid;
  p1 uuid;
  p2 uuid;
  p3 uuid;
  p4 uuid;
  p5 uuid;
  p6 uuid;
  p7 uuid;
  l1 uuid;
  po uuid;
  tr uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-checklistor-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Checklistor', 'rls-checklistor-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Checklistor', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Checklistor förra året', current_date - 2000, current_date - 1000, false, now()) RETURNING id INTO yo;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s1, y, 'CL7A', 7, now()) RETURNING id INTO ca;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s1, y, 'CL7B', 7, now()) RETURNING id INTO cb;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s1, yo, 'CL6A', 6, now()) RETURNING id INTO c6;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'CLSLJ1', 'TEACHING_GROUP', 7, now()) RETURNING id INTO tg;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'Checklistor slöjd', 'CLS', now()) RETURNING id INTO subj;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'cl-full@example.invalid', 'Checklistor', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f50000000001', true, now()),
    (s1, 'cl-expedition@example.invalid', 'Checklistor', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-f50000000003', true, now()),
    (s1, 'cl-lasare@example.invalid', 'Checklistor', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-f50000000005', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'cl-t1@example.invalid', 'Checklistor', 'Slöjdläraren', 'TEACHER', '00000000-0000-4000-8000-f50000000006', true, now()) RETURNING id INTO t1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'cl-t2@example.invalid', 'Checklistor', 'Mentorn', 'TEACHER', '00000000-0000-4000-8000-f50000000007', true, now()) RETURNING id INTO t2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'cl-t3@example.invalid', 'Checklistor', 'Klassläraren B', 'TEACHER', '00000000-0000-4000-8000-f50000000008', true, now()) RETURNING id INTO t3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'cl-t4@example.invalid', 'Checklistor', 'Medläraren', 'TEACHER', '00000000-0000-4000-8000-f50000000009', true, now()) RETURNING id INTO t4;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'cl-t5@example.invalid', 'Checklistor', 'Förra årets', 'TEACHER', '00000000-0000-4000-8000-f5000000000a', true, now()) RETURNING id INTO t5;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'cl-t6@example.invalid', 'Checklistor', 'Utan elever', 'TEACHER', '00000000-0000-4000-8000-f5000000000b', true, now()) RETURNING id INTO t6;
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
  VALUES (s1, t2, y, 'MENTORSKAP', 'Mentor 7A', 60, ca, now());

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES
    (s1, 'cl-p1@example.invalid', 'Checklistor', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-f50000000011', true, ca, now()),
    (s1, 'cl-p2@example.invalid', 'Checklistor', 'Elev Två', 'STUDENT', '00000000-0000-4000-8000-f50000000012', true, ca, now()),
    (s1, 'cl-p3@example.invalid', 'Checklistor', 'Elev Tre', 'STUDENT', '00000000-0000-4000-8000-f50000000013', true, cb, now()),
    (s1, 'cl-p4@example.invalid', 'Checklistor', 'Elev Fyra', 'STUDENT', '00000000-0000-4000-8000-f50000000014', true, ca, now()),
    (s1, 'cl-p5@example.invalid', 'Checklistor', 'Elev Fem', 'STUDENT', '00000000-0000-4000-8000-f50000000015', true, cb, now()),
    (s1, 'cl-p6@example.invalid', 'Checklistor', 'Elev Sex', 'STUDENT', '00000000-0000-4000-8000-f50000000016', true, cb, now()),
    (s1, 'cl-p7@example.invalid', 'Checklistor', 'Elev Sju', 'STUDENT', '00000000-0000-4000-8000-f50000000017', true, c6, now());
  SELECT id INTO p1 FROM "Users" WHERE "schoolId" = s1 AND email = 'cl-p1@example.invalid';
  SELECT id INTO p2 FROM "Users" WHERE "schoolId" = s1 AND email = 'cl-p2@example.invalid';
  SELECT id INTO p3 FROM "Users" WHERE "schoolId" = s1 AND email = 'cl-p3@example.invalid';
  SELECT id INTO p4 FROM "Users" WHERE "schoolId" = s1 AND email = 'cl-p4@example.invalid';
  SELECT id INTO p5 FROM "Users" WHERE "schoolId" = s1 AND email = 'cl-p5@example.invalid';
  SELECT id INTO p6 FROM "Users" WHERE "schoolId" = s1 AND email = 'cl-p6@example.invalid';
  SELECT id INTO p7 FROM "Users" WHERE "schoolId" = s1 AND email = 'cl-p7@example.invalid';
  ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update";
  UPDATE "Users" SET "isActive" = false, "deactivatedAt" = now() - interval '400 days' WHERE id = p6;
  ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update";
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (s1, tg, p1), (s1, tg, p5);
  INSERT INTO "PersonProtections" ("userId", "schoolId", source) VALUES (p4, s1, 'MANUAL');

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (s1, 'cl-g1@example.invalid', 'Checklistor', 'Vårdnadshavare Ett', 'GUARDIAN', '00000000-0000-4000-8000-f50000000021', true, now()),
    (s1, 'cl-g2@example.invalid', 'Checklistor', 'Vårdnadshavare Två', 'GUARDIAN', '00000000-0000-4000-8000-f50000000022', true, now()),
    (s1, 'cl-g3@example.invalid', 'Checklistor', 'Vårdnadshavare Tre', 'GUARDIAN', '00000000-0000-4000-8000-f50000000023', true, now()),
    (s1, 'cl-g4@example.invalid', 'Checklistor', 'Vårdnadshavare Fyra', 'GUARDIAN', '00000000-0000-4000-8000-f50000000024', true, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, g."id", p."id"
    FROM (VALUES ('cl-g1@example.invalid', 'cl-p1@example.invalid'),
                 ('cl-g1@example.invalid', 'cl-p2@example.invalid'),
                 ('cl-g2@example.invalid', 'cl-p1@example.invalid'),
                 ('cl-g3@example.invalid', 'cl-p3@example.invalid'),
                 ('cl-g4@example.invalid', 'cl-p4@example.invalid')) AS v(guardian, pupil)
    JOIN "Users" g ON g."schoolId" = s1 AND g."email" = v.guardian
    JOIN "Users" p ON p."schoolId" = s1 AND p."email" = v.pupil;

  -- Lessons. L1: the teaching group, t1 teaches and t4 co-teaches, p7 is named on it. A parked lesson of
  -- 7B is t1's and occupies nothing. L3: 7B's, t3 teaches. L6: 6A's of the year that is not active, t5.
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (s1, y, subj, tg, t1, t4, 1, '08:00', '09:00', now()) RETURNING id INTO l1;
  INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES (s1, l1, p7);
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isParked", "updatedAt")
  VALUES (s1, y, subj, cb, t1, 2, '08:00', '09:00', true, now());
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (s1, y, subj, cb, t3, 3, '08:00', '09:00', now());
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (s1, yo, subj, c6, t5, 4, '08:00', '09:00', now());

  -- The other school: its own administrator, teacher, class, pupil and guardian.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Checklistor annan', 'rls-checklistor-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s2, 'Checklistor annan', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s2, y2, 'CL9A', 9, now()) RETURNING id INTO c9;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s2, 'cl-annan-admin@example.invalid', 'Annan', 'Admin', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f50000000031', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s2, 'cl-annan-p@example.invalid', 'Annan', 'Elev', 'STUDENT', '00000000-0000-4000-8000-f50000000032', true, c9, now()) RETURNING id INTO po;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s2, 'cl-annan-t@example.invalid', 'Annan', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-f50000000034', true, now()) RETURNING id INTO tr;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s2, 'Annan slöjd', 'ASL', now()) RETURNING id INTO subj;
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  VALUES (s2, y2, subj, c9, tr, 1, '08:00', '09:00', now());
END $$;

-- The matrix school's rows for Checklistor (20270129091000), so the role matrix (section 116) has a row
-- of each table to probe: a template, a proof of the school's first pupil, a consent list for the
-- pupil's class with one answer, and a Kvittens request of the rule ALL, unanswered, that asks for it.
-- Written by the owner, once.
DO $$
DECLARE
  m uuid;
  author uuid;
  pupil uuid;
  guardian uuid;
  klass uuid;
  tpl uuid;
  lst uuid;
  req uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "InstructionTemplates" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO author FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  SELECT id, "studentGroupId" INTO pupil, klass FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000112';
  SELECT id INTO guardian FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000113';
  IF author IS NULL OR pupil IS NULL OR guardian IS NULL OR klass IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks the administrator, pupil, guardian or class for a checklist';
  END IF;
  INSERT INTO "InstructionTemplates" ("schoolId", title, description)
  VALUES (m, 'Cirkelsågen', 'Skydd, nödstopp och arbetsställning.') RETURNING id INTO tpl;
  INSERT INTO "InstructionProofs" ("schoolId", "templateId", "studentId", "instructedOn", "instructorId", "recordedById")
  VALUES (m, tpl, pupil, current_date - 3, author, author);
  INSERT INTO "ConsentLists" ("schoolId", "studentGroupId", title, body, "createdById")
  VALUES (m, klass, 'Fotografering', 'Jag samtycker till att mitt barn fotograferas i skolans verksamhet.', author) RETURNING id INTO lst;
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn", "recordedById")
  VALUES (m, lst, pupil, 'GRANTED', current_date - 2, author);
  INSERT INTO "AckRequests" ("schoolId", "authorId", title, body, rule, "createdAt")
  VALUES (m, author, 'Samtycke: Fotografering', 'Jag samtycker.', 'ALL', now() - interval '3 days') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId", "createdAt") VALUES (req, m, pupil, guardian, now() - interval '3 days');
  -- Section 241 compares the guardian who has a login at two schools, choosing this one, with this school's own
  -- guardian "who has the same child": so the request asks that guardian about the pupil too (as Kvittens' does).
  FOR guardian IN
    SELECT u."id" FROM "Users" u JOIN "GuardianStudents" gs ON gs."guardianId" = u."id" AND gs."studentId" = pupil
     WHERE u."schoolId" = m AND u."authId" = 'fe000000-0000-4000-8000-000000000243'
  LOOP
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId", "createdAt") VALUES (req, m, pupil, guardian, now() - interval '3 days');
  END LOOP;
  -- The request is three days old on purpose, and the guard refuses a link to a question that is more than ten minutes old (20270329090000),
  -- which no route does: the fixture writes the link as the owner, with the guard off for the one row.
  ALTER TABLE "ConsentAsks" DISABLE TRIGGER "ConsentAsks_guard";
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, m, lst);
  ALTER TABLE "ConsentAsks" ENABLE TRIGGER "ConsentAsks_guard";
END $$;

-- Lokal (20270204091000), sections 440-444: a school of its own, with its people and
-- the room, the pupil group and the subject a lesson needs, planted once as the owner.
-- The resources, the series and the lessons themselves are the sections'.
--
--   …f90000000001  FULL         …f90000000004  EXPEDITION     …f90000000006  T1, teacher
--   …f90000000002  REKTOR       …f90000000005  LASARE         …f90000000007  T2, teacher
--   …f90000000003  SCHEMALAGGARE  …f90000000011  a pupil     …f90000000021  the pupil's guardian
--   …f90000000031  the other school's FULL     …f90000000032  its teacher
DO $$
DECLARE
  s1 uuid;
  s2 uuid;
  y uuid;
  g uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-lokal-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Lokal', 'rls-lokal-school', 'Europe/Stockholm', now()) RETURNING id INTO s1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s1, 'Lokal', current_date - 700, current_date + 700, true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (s1, y, 'LK7A', 7, now()) RETURNING id INTO g;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s1, 'Idrott och hälsa', 'LKID', now());
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s1, 'Idrottshallen', now()), (s1, 'Klassrum 12', now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s1, 'lk-full@example.invalid', 'Lokal', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f90000000001', true, now()),
    (s1, 'lk-rektor@example.invalid', 'Lokal', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', '00000000-0000-4000-8000-f90000000002', true, now()),
    (s1, 'lk-schemalaggare@example.invalid', 'Lokal', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', '00000000-0000-4000-8000-f90000000003', true, now()),
    (s1, 'lk-expedition@example.invalid', 'Lokal', 'Expedition', 'SCHOOL_ADMIN', 'EXPEDITION', '00000000-0000-4000-8000-f90000000004', true, now()),
    (s1, 'lk-lasare@example.invalid', 'Lokal', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-f90000000005', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (s1, 'lk-t1@example.invalid', 'Lokal', 'Lärare Ett', 'TEACHER', '00000000-0000-4000-8000-f90000000006', true, now()),
    (s1, 'lk-t2@example.invalid', 'Lokal', 'Lärare Två', 'TEACHER', '00000000-0000-4000-8000-f90000000007', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s1, 'lk-p1@example.invalid', 'Lokal', 'Elev Ett', 'STUDENT', '00000000-0000-4000-8000-f90000000011', true, g, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s1, 'lk-g1@example.invalid', 'Lokal', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-f90000000021', true, now());
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  SELECT s1, gu."id", pu."id" FROM "Users" gu, "Users" pu
   WHERE gu."schoolId" = s1 AND gu.email = 'lk-g1@example.invalid' AND pu."schoolId" = s1 AND pu.email = 'lk-p1@example.invalid';

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt")
  VALUES ('RLS Lokal annan', 'rls-lokal-annan', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s2, 'Annans hall', now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (s2, 'lk-annan-full@example.invalid', 'Annan', 'Full', 'SCHOOL_ADMIN', 'FULL', '00000000-0000-4000-8000-f90000000031', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES
    (s2, 'lk-annan-t@example.invalid', 'Annan', 'Lärare', 'TEACHER', '00000000-0000-4000-8000-f90000000032', true, now());
END $$;

-- The matrix school's rows for Lokal (20270204091000), so the role matrix (section
-- 116) has a row of each table to probe: a kind and a resource, a booking of it, and a
-- series of external bookings with one day in the school's first room. Written once, by the owner.
DO $$
DECLARE
  m uuid;
  admin_ uuid;
  room_ uuid;
  rtype uuid;
  res uuid;
  series uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "ResourceTypes" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO admin_ FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  SELECT id INTO room_ FROM "Rooms" WHERE "schoolId" = m ORDER BY name LIMIT 1;
  IF admin_ IS NULL OR room_ IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks the administrator or the room for the Lokal rows';
  END IF;
  INSERT INTO "ResourceTypes" ("schoolId", name) VALUES (m, 'Surfplattor') RETURNING id INTO rtype;
  INSERT INTO "Resources" ("schoolId", "resourceTypeId", name, quantity) VALUES (m, rtype, 'Klassuppsättning surfplattor', 30) RETURNING id INTO res;
  INSERT INTO "ResourceBookings" ("schoolId", "resourceId", "bookedById", title, quantity, "startsAt", "endsAt")
  VALUES (m, res, admin_, 'Matteprov', 10, now() + interval '400 days', now() + interval '400 days 1 hour');
  -- Cancelled, so that the matrix can delete it (an administrator removes a series that is over or cancelled).
  INSERT INTO "ExternalBookings" ("schoolId", "roomId", organisation, "contactName", "contactPhone", weekdays, "startDate", "endDate", "startTime", "endTime", "registeredById", "cancelledAt")
  VALUES (m, room_, 'Exempelby innebandy', 'Kim Kontakt', '070-0000000', ARRAY[2]::smallint[], current_date + 400, current_date + 410, '18:00', '20:00', admin_, now()) RETURNING id INTO series;
  INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", "updatedAt", "externalBookingId")
  VALUES (m, room_, admin_, 'Extern bokning', (current_date + 405)::timestamp AT TIME ZONE 'Europe/Stockholm' + interval '18 hours', (current_date + 405)::timestamp AT TIME ZONE 'Europe/Stockholm' + interval '20 hours', now(), series);
END $$;

-- The matrix school's row for Ledighetspolicyn (20270205091000), so the role matrix
-- (section 116) has a row of LeavePolicies to copy. All three choices are off, as a school
-- with no row has them: the matrix school's other tests file leave requests, and a policy
-- that asked for consent or a minimum would change what they meet. Written once, by the owner.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "LeavePolicies" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "LeavePolicies" ("schoolId") VALUES (m);
END $$;

-- The matrix school's row for Förlagda poster (20270207090000), so the role matrix (section 116) has a
-- row of the table to probe. A post of its own, in a subject of its own: the school's other post carries
-- a share (the Delade lektioner block above), and a post with shares cannot have a förläggning (SHARES),
-- and no section changes this one. One lesson of 60 minutes on Tuesday at 10:00 in the school's room.
-- Written by the owner, once.
DO $$
DECLARE
  m uuid;
  yr uuid;
  grp uuid;
  room uuid;
  subj uuid;
  post uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  -- Guarded by the subject this block creates, not by the placement: a probe
  -- or a hand that removed the placement leaves the subject behind, and a
  -- second insert of it would stop the fixtures on Subjects_schoolId_code_key
  -- (review of #293, LÅG-5).
  IF m IS NULL OR EXISTS (SELECT 1 FROM "Subjects" WHERE "schoolId" = m AND code = 'RLSF') THEN
    RETURN;
  END IF;
  SELECT id INTO yr FROM "AcademicYears" WHERE "schoolId" = m AND "isActive";
  SELECT id INTO grp FROM "StudentGroups" WHERE "schoolId" = m AND name = 'Roller 7A';
  SELECT id INTO room FROM "Rooms" WHERE "schoolId" = m AND name = 'Roller 1';
  IF yr IS NULL OR grp IS NULL OR room IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks the year, class or room for a förläggning';
  END IF;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (m, 'Roller förlagd', 'RLSF', now()) RETURNING id INTO subj;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
  VALUES (m, yr, subj, grp, 1, 60, now()) RETURNING id INTO post;
  INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", "minutes", "roomId", "updatedAt")
  VALUES (m, post, 2, '10:00', 60, room, now());
END $$;

-- The matrix school's rows for Ett block kan förläggas (20270218090000), so the role matrix (section 116) has a row of
-- each of the two tables to probe. A block of its own ('Roller förlagt block', not the empty 'Roller block' above, which
-- other sections may fill) with two posts of their own subjects, one lesson of 60 minutes each: a placement on Thursday at
-- 13:00 (a block's lesson, every week) and a room row for the first post only (the second post's room is the engine's
-- choice). Written by the owner, once, and guarded by the subject it creates, as the block above.
DO $$
DECLARE
  m uuid;
  yr uuid;
  grp uuid;
  room uuid;
  blk uuid;
  subj_a uuid;
  subj_b uuid;
  post_a uuid;
  placement uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "Subjects" WHERE "schoolId" = m AND code = 'RLSBA') THEN
    RETURN;
  END IF;
  SELECT id INTO yr FROM "AcademicYears" WHERE "schoolId" = m AND "isActive";
  SELECT id INTO grp FROM "StudentGroups" WHERE "schoolId" = m AND name = 'Roller 7A';
  SELECT id INTO room FROM "Rooms" WHERE "schoolId" = m AND name = 'Roller 1';
  IF yr IS NULL OR grp IS NULL OR room IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks the year, class or room for a block''s förläggning';
  END IF;
  INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES (m, yr, 'Roller förlagt block', now()) RETURNING id INTO blk;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (m, 'Roller blockpost A', 'RLSBA', now()) RETURNING id INTO subj_a;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (m, 'Roller blockpost B', 'RLSBB', now()) RETURNING id INTO subj_b;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "blockId", "updatedAt")
  VALUES (m, yr, subj_a, grp, 1, 60, blk, now()) RETURNING id INTO post_a;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "blockId", "updatedAt")
  VALUES (m, yr, subj_b, grp, 1, 60, blk, now());
  INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt")
  VALUES (m, blk, yr, 4, '13:00', 60, now()) RETURNING id INTO placement;
  INSERT INTO "TeachingBlockPlacementRooms" ("schoolId", "placementId", "requirementId", "roomId", "updatedAt")
  VALUES (m, placement, post_a, room, now());
END $$;

-- En administratör som undervisar, del 3 (20270216090000, sections 505–509): a school of its own, so that no post is added
-- to the matrix school (section 110 counts its posts). Five administrators who can be marked (one of each profile, one
-- of them with HR-läs), a läsare who cannot, two teachers and a pupil. Every administrator and the first teacher has a
-- post for the active year (a mark needs one; the sections mark inside their own transactions), a period of it, working-
-- time rules, an unavailability, a duty with a blocked time, and an absence; and every one of them stands on a lesson of
-- their own with a note to the substitute and attendance on it. Beside them: a lesson of the previous year's group (the
-- läsår a post does not cover), a lesson where an administrator is only the substitute, one nobody of them stands on, and
-- a lesson an administrator is the absent teacher of (a cover decision names them). Planted on its own, once.
DO $$
DECLARE
  s uuid;
  y1 uuid;
  y2 uuid;
  subj uuid;
  g1 uuid;
  g2 uuid;
  pupil uuid;
  t1 uuid;
  t2 uuid;
  reason uuid;
  adm uuid[] := '{}';
  who uuid;
  i int;
  l uuid;
  lt uuid;
  lsub uuid;
  lnone uuid;
  lcov uuid;
  ly2 uuid;
  abs uuid;
  duty uuid;
  ac uuid;
  d int := 1;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-armar-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('RLS Armar', 'rls-armar-school', 'Europe/Stockholm', now()) RETURNING id INTO s;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s, 'Armar i år', current_date - 30, current_date + 300, true, now()) RETURNING id INTO y1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s, 'Armar förra året', current_date - 400, current_date - 60, false, now()) RETURNING id INTO y2;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s, 'Armar ämne', 'RLSAR', now()) RETURNING id INTO subj;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y1, 'AR7A', 7, now()) RETURNING id INTO g1;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y2, 'AR6A', 6, now()) RETURNING id INTO g2;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "hrRead", "authId", "isActive", "updatedAt") VALUES
    (s, 'armar-rektor@example.invalid',   'Armar', 'Rektor',        'SCHOOL_ADMIN', 'REKTOR',        false, '00000000-0000-4000-8000-000000005001', true, now()),
    (s, 'armar-full@example.invalid',     'Armar', 'Full',          'SCHOOL_ADMIN', 'FULL',          false, '00000000-0000-4000-8000-000000005002', true, now()),
    (s, 'armar-schema@example.invalid',   'Armar', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', false, '00000000-0000-4000-8000-000000005003', true, now()),
    (s, 'armar-exp@example.invalid',      'Armar', 'Expedition',    'SCHOOL_ADMIN', 'EXPEDITION',    false, '00000000-0000-4000-8000-000000005004', true, now()),
    (s, 'armar-schema-hr@example.invalid','Armar', 'Schema HR',     'SCHOOL_ADMIN', 'SCHEMALAGGARE', true,  '00000000-0000-4000-8000-000000005005', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s, 'armar-lasare@example.invalid', 'Armar', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-000000005006', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'armar-t1@example.invalid', 'Armar', 'Lärare Ett', 'TEACHER', '00000000-0000-4000-8000-000000005010', true, now()) RETURNING id INTO t1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'armar-t2@example.invalid', 'Armar', 'Lärare Två', 'TEACHER', '00000000-0000-4000-8000-000000005011', true, now()) RETURNING id INTO t2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
  VALUES (s, 'armar-pupil@example.invalid', 'Armar', 'Elev', 'STUDENT', '00000000-0000-4000-8000-000000005020', true, g1, now()) RETURNING id INTO pupil;

  SELECT array_agg(u.id ORDER BY u."authId") INTO adm FROM "Users" u
   WHERE u."schoolId" = s AND u."authId" IN ('00000000-0000-4000-8000-000000005001', '00000000-0000-4000-8000-000000005002',
         '00000000-0000-4000-8000-000000005003', '00000000-0000-4000-8000-000000005004', '00000000-0000-4000-8000-000000005005');
  INSERT INTO "TeacherAbsenceReasons" ("schoolId", builtin) VALUES (s, 'SICK') RETURNING id INTO reason;
  -- Teachers may report their own absence here (the teacher's absence arms ask the switch).
  INSERT INTO "CoverSettings" ("schoolId", "teacherSelfReport", "updatedAt") VALUES (s, true, now());

  -- The post, a period of it, working-time rules, an unavailability, a duty with its blocked time and an absence, for the first
  -- teacher and for each of the five administrators; the second teacher has a post only.
  FOREACH who IN ARRAY (adm || t1) LOOP
    INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt") VALUES (s, who, y1, 50, now());
    INSERT INTO "TeacherEmploymentPeriods" ("schoolId", "employmentId", "userId", "academicYearId", "validFrom", "employmentPercent", "updatedAt")
    SELECT e."schoolId", e.id, e."userId", e."academicYearId", y."startDate" + 14, 40, now()
      FROM "TeacherEmployments" e JOIN "AcademicYears" y ON y.id = e."academicYearId" WHERE e."schoolId" = s AND e."userId" = who;
    INSERT INTO "TeacherWorkRules" ("schoolId", "userId", "updatedAt") VALUES (s, who, now());
    INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", "updatedAt")
    VALUES (s, 'TEACHER', who, 1, '08:00', '09:00', now());
    INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "updatedAt")
    VALUES (s, who, y1, 'RASTVAKT', 'Armar rastvakt', 30, now()) RETURNING id INTO duty;
    INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", "updatedAt")
    VALUES (s, 'TEACHER', who, 2, '12:00', '12:30', now()) RETURNING id INTO ac;
    INSERT INTO "TeacherDutySlots" ("schoolId", "teacherDutyId", "availabilityConstraintId") VALUES (s, duty, ac);
    INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "reasonId", "createdByUserId", "updatedAt")
    VALUES (s, who, (current_date + 20) + time '00:00', (current_date + 21) + time '00:00', reason, who, now());
  END LOOP;
  INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt") VALUES (s, t2, y1, 60, now());

  -- Lessons: each person's own (LEAD) with a note and the pupil's attendance, then the four odd ones. Different days, so that
  -- no two lessons of a group overlap.
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s, subj, g1, current_date + d, (current_date + d) + time '07:00', (current_date + d) + time '08:00', 'AR-T', now()) RETURNING id INTO lt;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, lt, t1, 'LEAD');
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body, "writtenById") VALUES (s, lt, 'AR notis T', t1);
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (s, lt, pupil, 'PRESENT', now());
  FOR i IN 1 .. 5 LOOP
    d := d + 1;
    INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
    VALUES (s, subj, g1, current_date + d, (current_date + d) + time '07:00', (current_date + d) + time '08:00', 'AR-' || i, now()) RETURNING id INTO l;
    INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, adm[i], 'LEAD');
    INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body, "writtenById") VALUES (s, l, 'AR notis ' || i, t1);
    INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (s, l, pupil, 'PRESENT', now());
  END LOOP;
  -- The previous year's group: the second administrator stands on it, and has a post only for this year.
  d := d + 1;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s, subj, g2, current_date + d, (current_date + d) + time '07:00', (current_date + d) + time '08:00', 'AR-Y2', now()) RETURNING id INTO ly2;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, ly2, adm[2], 'LEAD');
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body, "writtenById") VALUES (s, ly2, 'AR notis Y2', t1);
  -- The third administrator is only the substitute of one (written by the owner: nothing at the database forbids it).
  d := d + 1;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s, subj, g1, current_date + d, (current_date + d) + time '07:00', (current_date + d) + time '08:00', 'AR-SUB', now()) RETURNING id INTO lsub;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, lsub, adm[3], 'SUBSTITUTE');
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body, "writtenById") VALUES (s, lsub, 'AR notis SUB', t1);
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (s, lsub, pupil, 'PRESENT', now());
  -- Nobody of the administrators stands on this one.
  d := d + 1;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s, subj, g1, current_date + d, (current_date + d) + time '07:00', (current_date + d) + time '08:00', 'AR-NONE', now()) RETURNING id INTO lnone;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, lnone, t2, 'LEAD');
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body, "writtenById") VALUES (s, lnone, 'AR notis NONE', t2);
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (s, lnone, pupil, 'PRESENT', now());
  -- The fourth administrator is absent, and the cover decision on the lesson names them (their own row was taken off it).
  d := d + 1;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", note, "updatedAt")
  VALUES (s, subj, g1, current_date + d, (current_date + d) + time '07:00', (current_date + d) + time '08:00', 'AR-COV', now()) RETURNING id INTO lcov;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, lcov, t2, 'SUBSTITUTE');
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "updatedAt")
  VALUES (s, adm[4], (current_date + d) + time '00:00', (current_date + d + 1) + time '00:00', now()) RETURNING id INTO abs;
  INSERT INTO "TeacherAbsenceCovers" ("schoolId", "absenceId", "calendarLessonId", "absentTeacherId", decision, "substituteId", "removedTeachers")
  VALUES (s, abs, lcov, adm[4], 'SUBSTITUTE', t2, jsonb_build_array(jsonb_build_object('teacherId', adm[4], 'role', 'LEAD')));
  INSERT INTO "LessonSubstituteNotes" ("schoolId", "calendarLessonId", body, "writtenById") VALUES (s, lcov, 'AR notis COV', adm[4]);
END $$;

-- ---------------------------------------------------------------------------
-- Krisläge, mentor och rapporteringsgrad för en markerad administratör (20270219090000; RLS sections 510-514).
--
-- A school of its own (RLS sections 110 and 509 count the others): the four administrators who can be marked (…6001 rektor, …6002
-- full, …6003 schemaläggare, …6004 expedition), a läsare who cannot (…6006), three teachers (…6010, …6011, …6012) and five pupils
-- in four classes (LA7A: …6021, …6022; LA7B: …6023; LA7C: …6024; LA7D: …6025), each with an enrolment (written by a trigger). The four administrators and
-- the first two teachers have a post for the active year (a mark needs one). Mentors (MENTORSKAP): rektor and teacher 1 have LA7A,
-- full and teacher 2 LA7B, schemaläggare LA7C, expedition LA7D. Each of the four administrators and the two teachers stood on one
-- lesson of LA7A that is over and whose register is not saved (the reporting rate counts them once they teach); teacher 1 on a
-- second whose register is saved. The school delegates leave of up to 3 school days to the mentor, and two requests are pending
-- (the pupil of LA7A, the pupil of LA7B). Krisläge: only FULL and REKTOR may start an alarm here (the school narrowed the list),
-- which is the case the mark is for. Planted on its own, once; the alarms are made in the sections.
--
-- Every date here counts from the school's own day, (now() AT TIME ZONE Schools.timezone)::date, not from current_date. The pupils' enrolments are
-- written from that day (app.student_enrollments_follow_the_class), and the functions the sections ask (the mentor, the open lessons) count in it
-- too. Between 22:00 or 23:00 and midnight UTC the school is already on the next day: a pupil is not yet in the class on the UTC date, and a
-- lesson planted three days before the UTC date lies four days back for the school (the Database job went red that way on 2026-11-16 at 23:36 UTC).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  s uuid;
  y uuid;
  subj uuid;
  gr uuid[] := '{}';
  g uuid;
  adm uuid[] := '{}';
  who uuid;
  t1 uuid;
  t2 uuid;
  pup uuid;
  pupils uuid[] := '{}';
  l uuid;
  i int;
  today date;
  monday date;
BEGIN
  IF EXISTS (SELECT 1 FROM "Schools" WHERE slug = 'rls-larm-school') THEN
    RETURN;
  END IF;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('RLS Larm', 'rls-larm-school', 'Europe/Stockholm', now()) RETURNING id INTO s;
  -- The school's own day, as the enrolment trigger counts it; the Monday after it opens the next calendar week there.
  SELECT (now() AT TIME ZONE sc.timezone)::date INTO today FROM "Schools" sc WHERE sc.id = s;
  monday := (date_trunc('week', today::timestamp) + interval '7 days')::date;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s, 'Larm i år', today - 60, today + 300, true, now()) RETURNING id INTO y;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s, 'Larm ämne', 'RLSLA', now()) RETURNING id INTO subj;
  FOREACH i IN ARRAY ARRAY[1, 2, 3, 4] LOOP
    INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
    VALUES (s, y, 'LA7' || chr(64 + i), 7, now()) RETURNING id INTO g;
    gr := gr || g;
  END LOOP;

  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "hrRead", "authId", "isActive", "updatedAt") VALUES
    (s, 'larm-rektor@example.invalid',  'Larm', 'Rektor',        'SCHOOL_ADMIN', 'REKTOR',        false, '00000000-0000-4000-8000-000000006001', true, now()),
    (s, 'larm-full@example.invalid',    'Larm', 'Full',          'SCHOOL_ADMIN', 'FULL',          false, '00000000-0000-4000-8000-000000006002', true, now()),
    (s, 'larm-schema@example.invalid',  'Larm', 'Schemaläggare', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', false, '00000000-0000-4000-8000-000000006003', true, now()),
    (s, 'larm-exp@example.invalid',     'Larm', 'Expedition',    'SCHOOL_ADMIN', 'EXPEDITION',    false, '00000000-0000-4000-8000-000000006004', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s, 'larm-lasare@example.invalid', 'Larm', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', '00000000-0000-4000-8000-000000006006', true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'larm-t1@example.invalid', 'Larm', 'Lärare Ett', 'TEACHER', '00000000-0000-4000-8000-000000006010', true, now()) RETURNING id INTO t1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'larm-t2@example.invalid', 'Larm', 'Lärare Två', 'TEACHER', '00000000-0000-4000-8000-000000006011', true, now()) RETURNING id INTO t2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'larm-t3@example.invalid', 'Larm', 'Lärare Tre', 'TEACHER', '00000000-0000-4000-8000-000000006012', true, now());
  SELECT array_agg(u.id ORDER BY u."authId") INTO adm FROM "Users" u
   WHERE u."schoolId" = s AND u."authId" IN ('00000000-0000-4000-8000-000000006001', '00000000-0000-4000-8000-000000006002',
         '00000000-0000-4000-8000-000000006003', '00000000-0000-4000-8000-000000006004');

  -- Five pupils in four classes (a trigger writes each one's enrolment).
  FOR i IN 1 .. 5 LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
    VALUES (s, 'larm-p' || i || '@example.invalid', 'Larm', 'Elev ' || i, 'STUDENT', ('00000000-0000-4000-8000-0000000060' || (20 + i))::uuid, true,
            gr[CASE i WHEN 2 THEN 1 WHEN 3 THEN 2 WHEN 4 THEN 3 WHEN 5 THEN 4 ELSE 1 END], now()) RETURNING id INTO pup;
    pupils := pupils || pup;
  END LOOP;

  -- The posts, the mentors and the lessons.
  FOREACH who IN ARRAY (adm || t1 || t2) LOOP
    INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt") VALUES (s, who, y, 50, now());
  END LOOP;
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt") VALUES
    (s, adm[1], y, 'MENTORSKAP', 'Larm mentor 7A rektor', 60, gr[1], now()),
    (s, t1,     y, 'MENTORSKAP', 'Larm mentor 7A lärare', 60, gr[1], now()),
    (s, adm[2], y, 'MENTORSKAP', 'Larm mentor 7B full', 60, gr[2], now()),
    (s, t2,     y, 'MENTORSKAP', 'Larm mentor 7B lärare', 60, gr[2], now()),
    (s, adm[3], y, 'MENTORSKAP', 'Larm mentor 7C schema', 60, gr[3], now()),
    (s, adm[4], y, 'MENTORSKAP', 'Larm mentor 7D exp', 60, gr[4], now());
  FOR i IN 1 .. 6 LOOP
    INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, note, "updatedAt")
    VALUES (s, subj, gr[1], today - (2 + i), (today - (2 + i)) + time '08:00', (today - (2 + i)) + time '09:00', 'SCHEDULED', 'LA-' || i, now()) RETURNING id INTO l;
    INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, (adm || t1 || t2)[i], 'LEAD');
  END LOOP;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, note, "updatedAt")
  VALUES (s, subj, gr[1], today - 9, (today - 9) + time '08:00', (today - 9) + time '09:00', 'SCHEDULED', 'LA-T1-OK', now()) RETURNING id INTO l;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, t1, 'LEAD');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (s, l, pupils[1], 'PRESENT', now());

  -- Leave: the school lets the mentor decide up to three school days, and two requests wait (next Monday and Tuesday).
  INSERT INTO "LeaveDelegationDecisions" ("schoolId", "mentorMaxSchoolDays", reference) VALUES (s, 3, 'Larm');
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (s, pupils[1], pupils[1], monday, monday + 1, 'Larm ledighet A'), (s, pupils[3], pupils[3], monday, monday + 1, 'Larm ledighet B');

  -- Krisläge: the school narrowed who may start an alarm to full and rektor.
  INSERT INTO "CrisisSettings" ("schoolId", "startProfiles", "updatedAt") VALUES (s, ARRAY['FULL', 'REKTOR']::"AdminProfile"[], now());
END $$;

-- The matrix school's release for Släppt för motorn (20270226090000), so the role matrix (section 116) has a row of the table
-- to probe: the school's first post, released by its full administrator. Written by the owner, once, and guarded by the row
-- itself.
DO $$
DECLARE
  m uuid;
  post uuid;
  who uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "TeachingRequirementReleases" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO post FROM "TeachingRequirements" WHERE "schoolId" = m ORDER BY "createdAt", id LIMIT 1;
  SELECT id INTO who FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000105';
  IF post IS NULL OR who IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks a post or its full administrator for a release';
  END IF;
  INSERT INTO "TeachingRequirementReleases" ("requirementId", "schoolId", "releasedById") VALUES (post, m, who);
END $$;

-- The matrix school's finished search for Lärarval F3 (20270227090000), so the role matrix (section 116) has a row of
-- StaffingSearchRuns to probe: one run of the school's first year, SUCCEEDED and finished a moment ago (an active row would hold
-- the year's one place; a finished one is kept a day). Written by the owner, once, and guarded by the row itself.
DO $$
DECLARE
  m uuid;
  y uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "StaffingSearchRuns" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = m ORDER BY "isActive" DESC, "startDate" LIMIT 1;
  IF y IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks a year for a search';
  END IF;
  INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", status, "stopReason", "staffingBasis", "weekBasis", "finishedAt")
  VALUES (m, y, 'SUCCEEDED', 'LOCAL_OPTIMUM', repeat('a', 64), repeat('b', 64), now());
END $$;

-- The matrix school's finished run of Lägg ett första schema (F1b, 20270411090000), so the role matrix (section 116) has a row of FirstScheduleRuns to probe: one run of
-- the school's first year, SUCCEEDED and finished a moment ago (an active row would hold the year's one place). Written by the owner, once, and guarded by the row itself.
DO $$
DECLARE
  m uuid;
  y uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "FirstScheduleRuns" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = m ORDER BY "isActive" DESC, "startDate" LIMIT 1;
  IF y IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks a year for a run of a first schedule';
  END IF;
  INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId", status, "stopReason", "finishedAt") VALUES (m, y, 'SUCCEEDED', 'DONE', now());
END $$;

-- The matrix school's assessment of a teacher for Omfattning enligt förordningen (20270306090000), so the role matrix (section 116)
-- has a row of AssignmentScopeAssessments to probe: the school's first teacher, in its first year, at 600 hours. Written by the owner,
-- once (the trigger leaves "decidedById" empty where no principal writes), and guarded by the row itself.
DO $$
DECLARE
  m uuid;
  y uuid;
  teacher uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "AssignmentScopeAssessments" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = m ORDER BY "isActive" DESC, "startDate" LIMIT 1;
  SELECT id INTO teacher FROM "Users" WHERE "schoolId" = m AND role = 'TEACHER' ORDER BY "createdAt", id LIMIT 1;
  IF y IS NULL OR teacher IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks a year or a teacher for an assessment';
  END IF;
  INSERT INTO "AssignmentScopeAssessments" ("schoolId", "userId", "academicYearId", "teachingLevelHours", "updatedAt")
  VALUES (m, teacher, y, 600, now());
END $$;

-- The matrix school's row for the optimization profile (20270314090000), so that the role matrix (section 116) has a row of the table to
-- probe: the defaults, written by the owner, once. A school with no row is the defaults too; section 601 makes the other school's.
DO $$
DECLARE
  m uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "OptimizationProfiles" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  INSERT INTO "OptimizationProfiles" ("schoolId") VALUES (m);
END $$;

-- The matrix school's handover (V2b1, 20270413090000), so the role matrix (section 116) has a row of each of its four tables to probe: one run, DONE, on the school's first
-- post. The before-state is the post's own teacher and share, so that nothing that counts the load sees a difference. Written by the owner, once.
DO $$
DECLARE
  m uuid;
  y uuid;
  post uuid;
  who uuid;
  h uuid;
  hp uuid;
BEGIN
  SELECT id INTO m FROM "Schools" WHERE slug = 'rls-roller-school';
  IF m IS NULL OR EXISTS (SELECT 1 FROM "TeacherHandovers" WHERE "schoolId" = m) THEN
    RETURN;
  END IF;
  SELECT r.id, r."academicYearId", r."teacherId" INTO post, y, who FROM "TeachingRequirements" r WHERE r."schoolId" = m AND r."teacherId" IS NOT NULL ORDER BY r."createdAt", r.id LIMIT 1;
  IF post IS NULL THEN
    RAISE EXCEPTION 'rls-fixtures: the matrix school lacks a post with a teacher for a handover';
  END IF;
  INSERT INTO "TeacherHandovers" ("schoolId", "academicYearId", "fromDate", status, "finishedAt") VALUES (m, y, '2030-11-04', 'DONE', now()) RETURNING id INTO h;
  INSERT INTO "TeacherHandoverPosts" ("schoolId", "handoverId", "requirementId", "fromDate", "beforeTeacherId") VALUES (m, h, post, '2030-11-04', who) RETURNING id INTO hp;
  INSERT INTO "TeacherHandoverPostShares" ("schoolId", "handoverPostId", "teacherId", lessons, minutes) VALUES (m, hp, who, 1, 60);
  INSERT INTO "TeacherHandoverItems" ("schoolId", "handoverId", kind, "refId") VALUES (m, h, 'POST', post);
END $$;

-- The policy tests run as the unprivileged role, which by design cannot see
-- any school until a principal is set — so it cannot discover these ids for
-- itself. The runner reads them here (as owner) and passes them in with -v.
\pset tuples_only on
\pset format unaligned
SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1;
