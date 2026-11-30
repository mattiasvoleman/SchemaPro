-- The rows that belong to a calendar lesson find it by its own key: the three
-- tables that hold a lesson's teachers, classes and pupils get an index on
-- ("calendarLessonId", "schoolId"), the two columns of the foreign key.
--
-- Removing a CalendarLessons row makes Postgres look, in every table that
-- names it, for the rows that go with it (ON DELETE CASCADE): one equality on
-- the key's two columns, once for each lesson removed. Generera's write in
-- Utkast removes a year's lessons: for 24 classes 600 templates and 26 040
-- lessons, with 26 040 rows of teachers, 2 603 of classes and 4 029 of pupils.
--
-- The three tables already have an index that starts with the lesson's column
-- (the unique one, on (calendarLessonId, teacherId | studentGroupId |
-- studentId)), and a planner that knows the table is big uses it. A planner
-- that thinks the table is small does not: a table analysed when it was
-- empty, or whose rows a publication wrote after its last analyse
-- (reltuples 0 or 5 with pages in the file, which is what a table that
-- publications empty and fill looks like), is a table of a handful of rows to
-- it, and then any index will do; it takes the one on "schoolId" and reads
-- all of the school's rows (26 040 of teachers) for each lesson removed. The
-- lookup is the same and the answer is the same rows; only the way in differs.
--
-- Measured on Postgres 17.11, jit = off, on a host under load: a rolled-back
-- DELETE of 5 000 of a 24-class school's 26 040 lessons, EXPLAIN (ANALYZE)
-- with the time of each foreign key's trigger, in a database where
-- CalendarLessons has reltuples 5:
--
--     no new index                                 11.7 to 16.7 s
--     an index on CalendarLessonTeachers only       8 to 11 s
--     the three indexes of this migration           0.8 to 1.6 s
--     those three and five more (the other tables   the same as the three
--       that name a lesson, see below)
--
-- and again with this migration applied, the three indexes dropped inside the
-- rolled-back transaction for the "before": 9.5 and 12.7 s without them (6.6
-- and 8.3 s of it the teachers' lookups), 1.2 and 0.9 s with them, two pairs
-- in the same database, back to back.
--
-- With fresh statistics (ANALYZE just before) the time is the same with and
-- without the indexes: the planner takes the unique index of its own accord.
-- Where nothing has been analysed (reltuples -1) or the tables were vacuumed
-- empty (relpages 0, reltuples 0) the three indexes cut a removal of 5 000
-- lessons from 6.6 and 7.7 s to 2.3 and 2.5 s (Postgres 17.11, jit = off;
-- the teachers' lookups from 3.1 and 3.5 s to 0.3 and 0.4 s). They do not
-- mend a table analysed nearly empty while it held another school's rows
-- (the teachers' index is then dearer to the planner than the one on
-- "schoolId", whose pages are few, and is not chosen), nor a connection that
-- kept a sequential-scan plan from the time the tables were empty.
--
-- The other tables that name a lesson were measured too and are left as they
-- are. Seven already have an index that starts with the two columns
-- (CancellationBatchLessons, TeacherAbsenceCovers, CoverRequestLessons,
-- CoverConfirmations, CrisisCalls, ClassTeacherChanges) or with the key
-- widened by the school (LessonPupilMoves, for both of its keys). Five
-- answer by an index that holds one row a lesson (a unique or primary key on
-- calendarLessonId alone: LessonLogs, LessonSubstituteNotes,
-- ScheduleActivityLessons, PublicationPendingRemovals) or that has one on it
-- without the school (AttendanceRecords). Where nothing has been analysed
-- they are fast without the pair; in a table analysed nearly empty they go
-- the way the teachers' lookups do (4.5 to 5 s each for 5 000 lessons,
-- AttendanceRecords 11.9 s), and the pair mends AttendanceRecords only. They
-- are not built here. None of the old indexes is dropped by this migration.
--
-- What the indexes cost the writes: inserting a year's rows of the three
-- tables (26 040, 2 603 and 4 029 rows, the foreign key triggers off so that
-- the index alone is measured; four runs each, alternating, host load 62)
-- took, without and with the indexes:
--
--     teachers   0.35 to 0.73 s    0.55 to 1.03 s    (means 0.55 and 0.74 s)
--     classes    0.03 to 0.07 s    0.03 to 0.08 s
--     pupils     0.03 to 0.14 s    0.10 to 0.20 s    (means 0.08 and 0.13 s)
--
-- That is 7 to 14 microseconds a row, within the spread of the runs for the
-- two smaller tables. For that year the three indexes are 1.3 MB, 144 kB and
-- 120 kB built in one go (2.5 MB, 264 kB and 216 kB after the inserts above,
-- which build them page by page). With the foreign keys on, the same teacher
-- inserts took 1.2 to 2.2 ms a row with or without the indexes (three runs
-- each, in the state where CalendarLessons has reltuples 5): the checks of
-- the rows' own foreign keys, which these indexes do not touch.
--
-- Its locks are taken the way the migrations that touch live tables take
-- theirs (20261220090000): NOWAIT and together, so a refusal rolls the
-- subtransaction back with whatever it got and it tries again 50 ms later.
-- The migration never waits while it holds a lock, and no request queues
-- behind it; once it has them all it builds the indexes without waiting for
-- anything a request holds. After 30 s of refusals it stops with nothing
-- done, but Prisma will not run the file again (P3009) until the failed run
-- is marked rolled back, so the message says so: prisma migrate resolve
-- --rolled-back <this migration>, then deploy. lock_timeout bounds any wait
-- nobody foresaw. SHARE is the mode CREATE INDEX takes: it lets reads
-- through and holds writes for the build, which over that year's rows took
-- 29, 6 and 5 ms (45 ms with the lock loop).
--
-- Not CONCURRENTLY: a file with a DO block is applied as one transaction,
-- where CONCURRENTLY is refused (25001), and a build that fails half way
-- leaves an invalid index and a file to resolve by hand (20261114090100). A
-- plain build in one transaction is all or nothing. No IF NOT EXISTS, as no
-- index of this repository has one: an index of one of these names that was
-- not made here is something to look at, and a failure rolls the whole file
-- back.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "CalendarLessonTeachers", "CalendarLessonGroups", "CalendarLessonStudents" IN SHARE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'The tables the indexes are built on were not free at once in 30 s: nothing is changed. Mark this migration rolled back (prisma migrate resolve --rolled-back 20270319090000_barntabellerna_till_kalenderlektionen_far_ett_index_pa_sin_nyckel) and run prisma migrate deploy again';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE INDEX "CalendarLessonTeachers_calendarLessonId_schoolId_idx" ON "CalendarLessonTeachers"("calendarLessonId", "schoolId");

CREATE INDEX "CalendarLessonGroups_calendarLessonId_schoolId_idx" ON "CalendarLessonGroups"("calendarLessonId", "schoolId");

CREATE INDEX "CalendarLessonStudents_calendarLessonId_schoolId_idx" ON "CalendarLessonStudents"("calendarLessonId", "schoolId");
