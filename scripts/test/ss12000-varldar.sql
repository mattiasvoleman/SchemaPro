-- SS12000:s spår, slumpade världar (E9, g571): kallas av scripts/test/probe-ss12000-varldar.ts. Världarna byggs och körs med en egen slumpgenerator och id:n som bara hänger av världens nummer, så att samma
-- värld kan köras mot de gamla triggerfunktionerna och de nya och spåren jämföras: varje rad i Ss12000EntityVersions och Ss12000Tombstones med rangen av sin transaktion (xid), vad varje skrivning
-- ändrade och en hash av tabellernas innehåll efter varje skrivning. Transaktionerna COMMITTAS (flushen vid commit körs) eller rullas tillbaka, och enstaka skrivningar rullas tillbaka till en sparpunkt.
-- g571: own differential harness for app.ss12000_v_lessons / app.ss12000_v_lesson_parts.
-- Deterministic worlds (own LCG, md5 ids) are built and run in a database with the OLD functions and in one with the NEW; each world's
-- whole SS12000 trace (Ss12000EntityVersions + Ss12000Tombstones of the world's schools, with the ranks of createdAt, modifiedAt and xid, so ordering and
-- "which transaction wrote it" are compared, plus the log of every operation's row count or error) is hashed into ss12000_h.dump. Transactions are COMMITTED
-- (the deferred flush at commit runs) or rolled back; single operations are sometimes rolled back to a savepoint.
CREATE SCHEMA IF NOT EXISTS ss12000_h;
CREATE TABLE IF NOT EXISTS ss12000_h.dump (w int PRIMARY KEY, md5 text, txt text, md5ts text, txtts text);

CREATE OR REPLACE FUNCTION ss12000_h.rnd(n int) RETURNS int LANGUAGE plpgsql AS $$
DECLARE s bigint;
BEGIN
  s := (current_setting('ss12000_h.s')::bigint * 1103515245 + 12345) % 2147483648;
  PERFORM set_config('ss12000_h.s', s::text, false);
  RETURN ((s / 65536) % n)::int;
END $$;

CREATE OR REPLACE FUNCTION ss12000_h.id(kind text, w int, n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('ss12000_h:' || w || ':' || kind || ':' || n)::uuid $$;

CREATE OR REPLACE FUNCTION ss12000_h.build(w int) RETURNS uuid[] LANGUAGE plpgsql AS $$
DECLARE s uuid; y uuid; py uuid; fy uuid; sc int; nsch int := 2 + ss12000_h.rnd(2); res uuid[] := '{}'; mode text; has_active boolean; g int; m int; j int; ga uuid[]; sub uuid; rm uuid; tch uuid; nm int;
BEGIN
  FOR sc IN 1..nsch LOOP
    s := ss12000_h.id('school', w, sc);
    mode := CASE WHEN sc = 2 THEN 'DIRECT' WHEN ss12000_h.rnd(3) = 0 THEN 'DIRECT' ELSE 'DRAFT' END;
    has_active := NOT (sc = 3 AND ss12000_h.rnd(2) = 0);
    res := res || s;
    INSERT INTO "Schools"(id, name, slug, timezone, "updatedAt") VALUES (s, 'h' || w || '-' || sc, 'h-' || w || '-' || sc, 'Europe/Stockholm', now());
    y := ss12000_h.id('year', w, sc); py := ss12000_h.id('pyear', w, sc); fy := ss12000_h.id('fyear', w, sc);
    INSERT INTO "AcademicYears"(id, "schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES
      (y, s, 'y', '2096-08-13', '2097-06-11', has_active, 'NIOARIG', now()),
      (py, s, 'p', '2095-08-13', '2096-06-11', false, 'NIOARIG', now()),
      (fy, s, 'f', '2097-08-13', '2098-06-11', false, 'NIOARIG', now());
    INSERT INTO "PublicationSettings"("schoolId", "publishMode", "updatedAt") VALUES (s, mode::"PublishMode", now());
    ga := '{}';
    FOR g IN 1..6 LOOP
      INSERT INTO "StudentGroups"(id, "schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
      VALUES (ss12000_h.id('g', w, sc * 10 + g), s, CASE WHEN g <= 3 THEN y WHEN g <= 5 THEN py ELSE fy END, 'K' || g, 'CLASS', 5, now());
      ga := ga || ss12000_h.id('g', w, sc * 10 + g);
    END LOOP;
    FOR g IN 1..2 LOOP
      INSERT INTO "Subjects"(id, "schoolId", name, "updatedAt") VALUES (ss12000_h.id('sub', w, sc * 10 + g), s, 'S' || g, now());
      INSERT INTO "Rooms"(id, "schoolId", name, "updatedAt") VALUES (ss12000_h.id('room', w, sc * 10 + g), s, 'R' || g, now());
    END LOOP;
    FOR g IN 1..4 LOOP
      INSERT INTO "Users"(id, "schoolId", "authId", role, "firstName", "lastName", email, "updatedAt")
      VALUES (ss12000_h.id('t', w, sc * 10 + g), s, ss12000_h.id('ta', w, sc * 10 + g), 'TEACHER', 'T' || g, 'H', 't' || g || '-' || w || '-' || sc || '@ss12000_h.example.com', now());
    END LOOP;
    FOR g IN 1..6 LOOP
      INSERT INTO "Users"(id, "schoolId", "authId", role, "firstName", "lastName", email, "updatedAt", "studentGroupId")
      VALUES (ss12000_h.id('p', w, sc * 10 + g), s, ss12000_h.id('pa', w, sc * 10 + g), 'STUDENT', 'P' || g, 'H', 'p' || g || '-' || w || '-' || sc || '@ss12000_h.example.com', now(), ss12000_h.id('g', w, sc * 10 + 1));
    END LOOP;
    nm := 5 + ss12000_h.rnd(6);
    FOR m IN 1..nm LOOP
      INSERT INTO "MasterLessons"(id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt")
      VALUES (ss12000_h.id('m', w, sc * 100 + m), s, y, ss12000_h.id('sub', w, sc * 10 + 1 + m % 2), ss12000_h.id('g', w, sc * 10 + 1 + m % 3), ss12000_h.id('t', w, sc * 10 + 1 + m % 4),
              CASE WHEN m % 3 = 0 THEN NULL ELSE ss12000_h.id('room', w, sc * 10 + 1 + m % 2) END, 1 + m % 5, make_time(8 + m % 6, 0, 0), make_time(9 + m % 6, 0, 0), m % 2 = 0, now());
      IF m % 4 = 0 THEN
        INSERT INTO "MasterLessonGroups"(id, "schoolId", "masterLessonId", "studentGroupId") VALUES (md5('mlg' || w || s::text || m)::uuid, s, ss12000_h.id('m', w, sc * 100 + m), ss12000_h.id('g', w, sc * 10 + 1 + (m + 1) % 3));
      END IF;
      FOR j IN 1..(2 + ss12000_h.rnd(2)) LOOP
        INSERT INTO "CalendarLessons"(id, "schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "updatedAt")
        VALUES (ss12000_h.id('c', w, sc * 10000 + m * 10 + j), s, ss12000_h.id('m', w, sc * 100 + m), ss12000_h.id('sub', w, sc * 10 + 1 + m % 2), ss12000_h.id('g', w, sc * 10 + 1 + m % 3),
                CASE WHEN j = 2 THEN ss12000_h.id('room', w, sc * 10 + 1) END, '2096-09-01'::date + j * 7, ('2096-09-01'::date + j * 7 + time '08:00') AT TIME ZONE 'Europe/Stockholm',
                ('2096-09-01'::date + j * 7 + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now());
        INSERT INTO "CalendarLessonTeachers"(id, "schoolId", "calendarLessonId", "teacherId", role) VALUES (md5('clt' || w || s::text || m || j)::uuid, s, ss12000_h.id('c', w, sc * 10000 + m * 10 + j), ss12000_h.id('t', w, sc * 10 + 1 + m % 4), 'LEAD');
      END LOOP;
    END LOOP;
    -- ad hoc lessons: groups of the active, the past and the future year
    FOR g IN 1..(5 + ss12000_h.rnd(5)) LOOP
      INSERT INTO "CalendarLessons"(id, "schoolId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "updatedAt")
      VALUES (ss12000_h.id('a', w, sc * 1000 + g), s, ss12000_h.id('sub', w, sc * 10 + 1 + g % 2), ga[1 + g % 6], CASE WHEN g % 3 = 0 THEN ss12000_h.id('room', w, sc * 10 + 1) END,
              '2096-10-01'::date + g, ('2096-10-01'::date + g + time '08:00') AT TIME ZONE 'Europe/Stockholm', ('2096-10-01'::date + g + time '09:00') AT TIME ZONE 'Europe/Stockholm',
              (ARRAY['SCHEDULED', 'SCHEDULED', 'CANCELLED', 'COMPLETED'])[1 + g % 4]::"LessonStatus", now());
      INSERT INTO "CalendarLessonTeachers"(id, "schoolId", "calendarLessonId", "teacherId", role) VALUES (md5('cla' || w || s::text || g)::uuid, s, ss12000_h.id('a', w, sc * 1000 + g), ss12000_h.id('t', w, sc * 10 + 1 + g % 4), 'LEAD');
      IF g % 2 = 0 THEN
        INSERT INTO "CalendarLessonGroups"(id, "schoolId", "calendarLessonId", "studentGroupId") VALUES (md5('clg' || w || s::text || g)::uuid, s, ss12000_h.id('a', w, sc * 1000 + g), ga[1 + (g + 1) % 6]) ON CONFLICT DO NOTHING;
      END IF;
      IF g % 3 = 0 THEN
        INSERT INTO "CalendarLessonStudents"(id, "schoolId", "calendarLessonId", "studentId") VALUES (md5('cls' || w || s::text || g)::uuid, s, ss12000_h.id('a', w, sc * 1000 + g), ss12000_h.id('p', w, sc * 10 + 1 + g % 6)) ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
    -- (g577+: the other trigger functions) a staffing policy, an employment per teacher, a school unit; the DIRECT school shares attendance, with a register of some lessons and some absences
    INSERT INTO "StaffingPolicies"(id, "schoolId", "updatedAt") VALUES (md5('sp' || w || s::text)::uuid, s, now());
    INSERT INTO "SchoolUnits"(id, "schoolId", name, code, "updatedAt") VALUES (md5('su' || w || s::text)::uuid, s, 'U' || sc, lpad(sc::text, 8, '0'), now());
    FOR g IN 1..4 LOOP
      INSERT INTO "TeacherEmployments"(id, "schoolId", "userId", "academicYearId", "employmentPercent", signature, "updatedAt")
      VALUES (md5('te' || w || s::text || g)::uuid, s, ss12000_h.id('t', w, sc * 10 + g), y, 50 + g * 10, 'S' || g, now());
    END LOOP;
    IF sc = 2 THEN
      INSERT INTO "AttendanceSharingDecisions"(id, "schoolId", shares, "decidedAt") VALUES (md5('asd' || w || s::text)::uuid, s, true, now() - interval '1 day');
    END IF;
    FOR g IN 1..4 LOOP
      INSERT INTO "AttendanceRecords"(id, "schoolId", "calendarLessonId", "studentId", "updatedAt")
      VALUES (md5('ar' || w || s::text || g)::uuid, s, ss12000_h.id('a', w, sc * 1000 + g), ss12000_h.id('p', w, sc * 10 + 1 + g % 6), now());
    END LOOP;
    FOR g IN 1..2 LOOP
      INSERT INTO "AbsenceReports"(id, "schoolId", "studentId", "reportedById", date) VALUES (md5('abs' || w || s::text || g)::uuid, s, ss12000_h.id('p', w, sc * 10 + g), ss12000_h.id('t', w, sc * 10 + 1), ('2096-10-0' || g)::date);
    END LOOP;
    -- orphans of an old year
    FOR g IN 1..4 LOOP
      INSERT INTO "CalendarLessons"(id, "schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
      VALUES (ss12000_h.id('o', w, sc * 1000 + g), s, ss12000_h.id('sub', w, sc * 10 + 1), ga[1 + g % 6], '2095-01-01'::date + g, ('2095-01-01'::date + g + time '08:00') AT TIME ZONE 'Europe/Stockholm',
              ('2095-01-01'::date + g + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'COMPLETED', now());
    END LOOP;
    -- a publication that has not settled: some ad hoc lessons recorded as removed
    PERFORM set_config('app.recording_pending_removals', 'on', true);
    INSERT INTO "PublicationPendingRemovals"("calendarLessonId", "schoolId", "academicYearId", "masterLessonId", reconcilable)
    SELECT c.id, c."schoolId", y, md5('gone' || c.id::text)::uuid, true FROM "CalendarLessons" c
     WHERE c."schoolId" = s AND c."masterLessonId" IS NULL AND ascii(substr(md5(c.id::text || current_setting('ss12000_h.s')), 1, 1)) % 3 = 0;
    PERFORM set_config('app.recording_pending_removals', 'off', true);
  END LOOP;
  RETURN res;
END $$;

-- a deterministic pick of ids: `tbl`.`col` of the schools, with a condition, k of them
CREATE OR REPLACE FUNCTION ss12000_h.pick(tbl text, col text, schools uuid[], cond text, k int) RETURNS uuid[] LANGUAGE plpgsql AS $$
DECLARE r uuid[]; seed text := current_setting('ss12000_h.s');
BEGIN
  EXECUTE format('SELECT coalesce(array_agg(x), ''{}'') FROM (SELECT %I x FROM %I WHERE "schoolId" = ANY(%L) AND (%s) ORDER BY md5(%I::text || %L) LIMIT %s) q', col, tbl, schools, cond, col, seed, k) INTO r;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION ss12000_h.op(w int, schools uuid[], kind int) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint; ids uuid[]; ids2 uuid[]; seed text := current_setting('ss12000_h.s'); k int := 1 + ss12000_h.rnd(6); flag int := ss12000_h.rnd(2);
BEGIN
  CASE kind
  WHEN 0 THEN
    ids := ss12000_h.pick('MasterLessons', 'id', schools, 'true', k);
    DELETE FROM "MasterLessons" WHERE id = ANY(ids);
  WHEN 1 THEN
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k + 2);
    UPDATE "CalendarLessons" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE id = ANY(ids);
  WHEN 2 THEN
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, '"masterLessonId" IS NOT NULL', k);
    UPDATE "CalendarLessons" SET "masterLessonId" = NULL WHERE id = ANY(ids);
  WHEN 3 THEN
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, '"masterLessonId" IS NULL', k);
    UPDATE "CalendarLessons" c SET "masterLessonId" = (SELECT m.id FROM "MasterLessons" m WHERE m."schoolId" = c."schoolId" ORDER BY md5(m.id::text || seed) LIMIT 1) WHERE c.id = ANY(ids);
  WHEN 4 THEN
    INSERT INTO "CalendarLessons"(id, "schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "updatedAt")
    SELECT md5(seed || s::text || g)::uuid, s,
           CASE WHEN g % 3 = 0 THEN (SELECT m.id FROM "MasterLessons" m WHERE m."schoolId" = s ORDER BY md5(m.id::text || seed) LIMIT 1) END,
           (SELECT x.id FROM "Subjects" x WHERE x."schoolId" = s ORDER BY md5(x.id::text || seed) LIMIT 1),
           (SELECT x.id FROM "StudentGroups" x WHERE x."schoolId" = s ORDER BY md5(x.id::text || seed || g) LIMIT 1),
           CASE WHEN g % 2 = 0 THEN (SELECT x.id FROM "Rooms" x WHERE x."schoolId" = s ORDER BY md5(x.id::text || seed) LIMIT 1) END,
           '2096-12-01', '2096-12-01 07:00+00', '2096-12-01 08:00+00', 'SCHEDULED', now()
      FROM unnest(schools) s, generate_series(1, k) g;
  WHEN 5 THEN
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    DELETE FROM "CalendarLessons" WHERE id = ANY(ids);
  WHEN 6 THEN
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    INSERT INTO "CalendarLessonGroups"(id, "schoolId", "calendarLessonId", "studentGroupId")
    SELECT md5('g' || c.id::text || seed)::uuid, c."schoolId", c.id, (SELECT x.id FROM "StudentGroups" x WHERE x."schoolId" = c."schoolId" ORDER BY md5(x.id::text || c.id::text || seed) LIMIT 1) FROM "CalendarLessons" c WHERE c.id = ANY(ids) ON CONFLICT DO NOTHING;
  WHEN 7 THEN
    ids := ss12000_h.pick('CalendarLessonGroups', 'id', schools, 'true', k);
    IF ss12000_h.rnd(2) = 0 THEN DELETE FROM "CalendarLessonGroups" WHERE id = ANY(ids);
    ELSE UPDATE "CalendarLessonGroups" g SET "studentGroupId" = (SELECT x.id FROM "StudentGroups" x WHERE x."schoolId" = g."schoolId" ORDER BY md5(x.id::text || g.id::text || seed) LIMIT 1) WHERE g.id = ANY(ids);
    END IF;
  WHEN 8 THEN -- several teacher rows for the same lesson in one statement (duplicates in the trigger's id list)
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    INSERT INTO "CalendarLessonTeachers"(id, "schoolId", "calendarLessonId", "teacherId", role)
    SELECT md5('t' || c.id::text || t.id::text || seed)::uuid, c."schoolId", c.id, t.id, 'ASSISTANT' FROM "CalendarLessons" c CROSS JOIN LATERAL (SELECT x.id FROM "Users" x WHERE x."schoolId" = c."schoolId" AND x.role = 'TEACHER' ORDER BY md5(x.id::text || c.id::text || seed) LIMIT 3) t WHERE c.id = ANY(ids) ON CONFLICT DO NOTHING;
  WHEN 9 THEN
    ids := ss12000_h.pick('CalendarLessonTeachers', 'id', schools, 'true', k);
    IF ss12000_h.rnd(2) = 0 THEN DELETE FROM "CalendarLessonTeachers" WHERE id = ANY(ids);
    ELSE UPDATE "CalendarLessonTeachers" SET role = 'SUBSTITUTE' WHERE id = ANY(ids);
    END IF;
  WHEN 10 THEN
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    INSERT INTO "CalendarLessonStudents"(id, "schoolId", "calendarLessonId", "studentId")
    SELECT md5('s' || c.id::text || seed)::uuid, c."schoolId", c.id, (SELECT x.id FROM "Users" x WHERE x."schoolId" = c."schoolId" AND x.role = 'STUDENT' ORDER BY md5(x.id::text || c.id::text || seed) LIMIT 1) FROM "CalendarLessons" c WHERE c.id = ANY(ids) ON CONFLICT DO NOTHING;
  WHEN 11 THEN
    ids := ss12000_h.pick('CalendarLessonStudents', 'id', schools, 'true', k);
    DELETE FROM "CalendarLessonStudents" WHERE id = ANY(ids);
  WHEN 12 THEN -- release recorded removals
    ids := ss12000_h.pick('PublicationPendingRemovals', 'calendarLessonId', schools, 'true', k);
    DELETE FROM "PublicationPendingRemovals" WHERE "calendarLessonId" = ANY(ids);
  WHEN 13 THEN -- record removals directly (the trigger's own way)
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    PERFORM set_config('app.recording_pending_removals', 'on', true);
    INSERT INTO "PublicationPendingRemovals"("calendarLessonId", "schoolId", "academicYearId", "masterLessonId", reconcilable)
    SELECT c.id, c."schoolId", (SELECT y.id FROM "AcademicYears" y WHERE y."schoolId" = c."schoolId" ORDER BY y.id LIMIT 1), md5(c.id::text || seed)::uuid, c.id::text > seed FROM "CalendarLessons" c WHERE c.id = ANY(ids) ON CONFLICT DO NOTHING;
    PERFORM set_config('app.recording_pending_removals', 'off', true);
  WHEN 14 THEN -- other columns: room, subject, status, group; and no-ops (note, same values)
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k + 1);
    CASE ss12000_h.rnd(6)
      WHEN 0 THEN UPDATE "CalendarLessons" SET "roomId" = NULL WHERE id = ANY(ids);
      WHEN 1 THEN UPDATE "CalendarLessons" c SET "roomId" = (SELECT x.id FROM "Rooms" x WHERE x."schoolId" = c."schoolId" ORDER BY md5(x.id::text || c.id::text || seed) LIMIT 1) WHERE c.id = ANY(ids);
      WHEN 2 THEN UPDATE "CalendarLessons" SET status = 'CANCELLED' WHERE id = ANY(ids);
      WHEN 3 THEN UPDATE "CalendarLessons" c SET "studentGroupId" = (SELECT x.id FROM "StudentGroups" x WHERE x."schoolId" = c."schoolId" ORDER BY md5(x.id::text || c.id::text || seed) LIMIT 1) WHERE c.id = ANY(ids);
      WHEN 4 THEN UPDATE "CalendarLessons" SET note = 'x' WHERE id = ANY(ids);
      ELSE UPDATE "CalendarLessons" SET "masterLessonId" = "masterLessonId", "startsAt" = "startsAt" WHERE id = ANY(ids);
    END CASE;
  WHEN 15 THEN -- cascades: a class, a room, a subject, a teacher (the pick is made first: a volatile call in the WHERE would be asked again for every row)
    CASE ss12000_h.rnd(4)
      WHEN 0 THEN ids := ss12000_h.pick('StudentGroups', 'id', schools, 'true', 1); DELETE FROM "StudentGroups" WHERE id = ids[1];
      WHEN 1 THEN ids := ss12000_h.pick('Rooms', 'id', schools, 'true', 1); DELETE FROM "Rooms" WHERE id = ids[1];
      WHEN 2 THEN ids := ss12000_h.pick('Subjects', 'id', schools, 'true', 1); DELETE FROM "Subjects" WHERE id = ids[1];
      ELSE ids := ss12000_h.pick('Users', 'id', schools, 'role = ''TEACHER''', 1); DELETE FROM "Users" WHERE id = ids[1];
    END CASE;
  WHEN 16 THEN -- the same lesson id several times in one statement, and an upsert (INSERT and UPDATE triggers in one statement)
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    INSERT INTO "CalendarLessons"(id, "schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "updatedAt")
    SELECT c.id, c."schoolId", CASE WHEN flag = 0 THEN NULL ELSE c."masterLessonId" END, c."subjectId", c."studentGroupId", c."roomId", c.date, c."startsAt" + interval '2 hours', c."endsAt" + interval '2 hours', c.status, now()
      FROM "CalendarLessons" c WHERE c.id = ANY(ids)
    UNION ALL
    SELECT md5(seed || s::text || 'u')::uuid, s, NULL, (SELECT x.id FROM "Subjects" x WHERE x."schoolId" = s ORDER BY x.id LIMIT 1), (SELECT x.id FROM "StudentGroups" x WHERE x."schoolId" = s ORDER BY x.id LIMIT 1), NULL, '2096-12-02', '2096-12-02 07:00+00', '2096-12-02 08:00+00', 'SCHEDULED', now() FROM unnest(schools) s
    ON CONFLICT (id) DO UPDATE SET "startsAt" = EXCLUDED."startsAt", "endsAt" = EXCLUDED."endsAt", "masterLessonId" = EXCLUDED."masterLessonId";
  WHEN 17 THEN -- one statement that deletes and updates (data-modifying CTEs)
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    ids2 := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k + 1);
    IF coalesce(current_setting('ss12000_h.old17', true), '') = '1' THEN
      WITH d AS (DELETE FROM "CalendarLessons" WHERE id = ANY(ids) RETURNING 1), u AS (UPDATE "CalendarLessons" SET "endsAt" = "endsAt" + interval '30 minutes' WHERE id = ANY(ids2) RETURNING 1)
      SELECT 1;
    ELSE
      WITH d AS (DELETE FROM "CalendarLessons" WHERE id = ANY(ids) RETURNING 1), u AS (UPDATE "CalendarLessons" SET "endsAt" = "endsAt" + interval '30 minutes' WHERE id = ANY(ids2) RETURNING 1)
      SELECT 1 INTO n;
    END IF;
  WHEN 18 THEN -- an empty set (statement triggers fire with empty transition tables)
    UPDATE "CalendarLessons" SET "startsAt" = "startsAt" WHERE id = ANY('{}'::uuid[]);
    DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = ANY('{}'::uuid[]);
    DELETE FROM "PublicationPendingRemovals" WHERE "calendarLessonId" = ANY('{}'::uuid[]);
  WHEN 19 THEN -- truncate: refused for the record table. Never a table whose TRUNCATE is not refused: the worlds are committed, and it takes every school's rows.
    TRUNCATE "PublicationPendingRemovals";
  WHEN 20 THEN -- the active year changes
    ids := ss12000_h.pick('AcademicYears', 'id', schools, '"isActive"', 1);
    UPDATE "AcademicYears" SET "isActive" = false WHERE id = ANY(ids);
    UPDATE "AcademicYears" y SET "isActive" = true WHERE y.id = (SELECT x.id FROM "AcademicYears" x WHERE x."schoolId" = (SELECT s FROM unnest(schools) s ORDER BY md5(s::text || seed) LIMIT 1) AND NOT x."isActive" ORDER BY md5(x.id::text || seed) LIMIT 1);
  WHEN 21 THEN -- masters: move, regroup (masters' own triggers feed the same Activity ids)
    ids := ss12000_h.pick('MasterLessons', 'id', schools, 'true', k);
    UPDATE "MasterLessons" SET "dayOfWeek" = 1 + ("dayOfWeek" % 5) WHERE id = ANY(ids);
  WHEN 22 THEN -- a recorded removal changes its flag (the record's UPDATE trigger)
    ids := ss12000_h.pick('PublicationPendingRemovals', 'calendarLessonId', schools, 'true', k);
    PERFORM set_config('app.recording_pending_removals', 'on', true);
    UPDATE "PublicationPendingRemovals" SET reconcilable = NOT reconcilable WHERE "calendarLessonId" = ANY(ids);
    PERFORM set_config('app.recording_pending_removals', 'off', true);
  WHEN 23 THEN -- a class moves to another year of its school (its lessons' Activity depends on the year)
    ids := ss12000_h.pick('StudentGroups', 'id', schools, 'true', 1);
    UPDATE "StudentGroups" g SET "academicYearId" = (SELECT y.id FROM "AcademicYears" y WHERE y."schoolId" = g."schoolId" AND y.id <> g."academicYearId" ORDER BY md5(y.id::text || seed) LIMIT 1) WHERE g.id = ids[1];
  WHEN 24 THEN -- persons: a name, an address, whether they are active, an outside id, a class (users, attendance_pupils, split_users)
    ids := ss12000_h.pick('Users', 'id', schools, 'true', k);
    CASE ss12000_h.rnd(6)
      WHEN 0 THEN UPDATE "Users" SET "firstName" = "firstName" || 'x' WHERE id = ANY(ids);
      WHEN 1 THEN UPDATE "Users" SET email = 'n' || left(md5(id::text || seed), 6) || '@ss12000_h.example.com' WHERE id = ANY(ids);
      WHEN 2 THEN UPDATE "Users" SET "isActive" = NOT "isActive" WHERE id = ANY(ids);
      WHEN 3 THEN UPDATE "Users" SET "ss12000Id" = CASE WHEN "ss12000Id" IS NULL THEN md5('ssu' || id::text || seed)::uuid END WHERE id = ANY(ids);
      WHEN 4 THEN UPDATE "Users" u SET "studentGroupId" = (SELECT x.id FROM "StudentGroups" x WHERE x."schoolId" = u."schoolId" ORDER BY md5(x.id::text || u.id::text || seed) LIMIT 1) WHERE u.id = ANY(ids) AND u.role = 'STUDENT';
      ELSE UPDATE "Users" SET "lastName" = "lastName" WHERE id = ANY(ids);
    END CASE;
  WHEN 25 THEN -- classes: a name, a grade, an outside id (groups, group_grades)
    ids := ss12000_h.pick('StudentGroups', 'id', schools, 'true', k);
    CASE ss12000_h.rnd(4)
      WHEN 0 THEN UPDATE "StudentGroups" SET name = name || 'x' WHERE id = ANY(ids);
      WHEN 1 THEN UPDATE "StudentGroups" SET "gradeLevel" = "gradeLevel" + 1 WHERE id = ANY(ids);
      WHEN 2 THEN UPDATE "StudentGroups" SET "ss12000Id" = CASE WHEN "ss12000Id" IS NULL THEN md5('ssg' || id::text || seed)::uuid END WHERE id = ANY(ids);
      ELSE UPDATE "StudentGroups" SET kind = kind WHERE id = ANY(ids);
    END CASE;
  WHEN 26 THEN -- rooms and subjects
    ids := ss12000_h.pick('Rooms', 'id', schools, 'true', k);
    IF flag = 0 THEN UPDATE "Rooms" SET name = name || 'x', capacity = coalesce(capacity, 0) + 1 WHERE id = ANY(ids);
    ELSE
      ids2 := ss12000_h.pick('Subjects', 'id', schools, 'true', k);
      UPDATE "Subjects" SET name = name || 'y', "countsTowardTimplan" = NOT "countsTowardTimplan" WHERE id = ANY(ids2);
    END IF;
  WHEN 27 THEN -- schools: a name, a time zone (schools, absence_timezone)
    ids := ss12000_h.pick('Schools', 'id', schools, 'true', 1);
    IF flag = 0 THEN UPDATE "Schools" SET name = name || 'z' WHERE id = ANY(schools) AND id = ids[1];
    ELSE UPDATE "Schools" SET timezone = CASE WHEN timezone = 'Europe/Oslo' THEN 'Europe/Stockholm' ELSE 'Europe/Oslo' END WHERE id = ANY(schools) AND id = ids[1];
    END IF;
  WHEN 28 THEN -- years: the start date, the end date, who is active (years, attendance_years, split_years)
    ids := ss12000_h.pick('AcademicYears', 'id', schools, 'true', 1);
    CASE ss12000_h.rnd(3)
      WHEN 0 THEN UPDATE "AcademicYears" SET "startDate" = "startDate" - 3 WHERE id = ANY(ids);
      WHEN 1 THEN UPDATE "AcademicYears" SET "endDate" = "endDate" + 3 WHERE id = ANY(ids);
      ELSE UPDATE "AcademicYears" SET "isActive" = "isActive" WHERE id = ANY(ids);
    END CASE;
  WHEN 29 THEN -- masters: what the activity is (masters)
    ids := ss12000_h.pick('MasterLessons', 'id', schools, 'true', k);
    CASE ss12000_h.rnd(4)
      WHEN 0 THEN UPDATE "MasterLessons" SET "isParked" = NOT "isParked" WHERE id = ANY(ids);
      WHEN 1 THEN UPDATE "MasterLessons" SET "teacherId" = NULL WHERE id = ANY(ids);
      WHEN 2 THEN UPDATE "MasterLessons" m SET "subjectId" = (SELECT x.id FROM "Subjects" x WHERE x."schoolId" = m."schoolId" ORDER BY md5(x.id::text || m.id::text || seed) LIMIT 1) WHERE m.id = ANY(ids);
      ELSE UPDATE "MasterLessons" SET "endDate" = '2097-05-01' WHERE id = ANY(ids);
    END CASE;
  WHEN 30 THEN -- employments and the staffing policy (employments, split_employments, staffing_policies, split_policies)
    ids := ss12000_h.pick('TeacherEmployments', 'id', schools, 'true', k);
    CASE ss12000_h.rnd(4)
      WHEN 0 THEN UPDATE "TeacherEmployments" SET signature = coalesce(signature, '') || 'x' WHERE id = ANY(ids);
      WHEN 1 THEN UPDATE "TeacherEmployments" SET "employmentPercent" = "employmentPercent" - 5 WHERE id = ANY(ids);
      WHEN 2 THEN UPDATE "StaffingPolicies" SET "shareEmploymentWithIntegrations" = NOT "shareEmploymentWithIntegrations" WHERE "schoolId" = ANY(schools);
      ELSE UPDATE "StaffingPolicies" SET "fullTimeAnnualHours" = coalesce("fullTimeAnnualHours", 1700) + 10 WHERE "schoolId" = ANY(schools);
    END CASE;
  WHEN 31 THEN -- publish mode (publication_settings)
    UPDATE "PublicationSettings" SET "publishMode" = CASE WHEN "publishMode" = 'DIRECT' THEN 'DRAFT'::"PublishMode" ELSE 'DIRECT'::"PublishMode" END WHERE "schoolId" = (SELECT s FROM unnest(schools) s ORDER BY md5(s::text || seed) LIMIT 1);
  WHEN 32 THEN -- the register (attendance): a new row, another status, a removal, a lesson moved (attendance_lessons moves its lessons)
    ids := ss12000_h.pick('CalendarLessons', 'id', schools, 'true', k);
    CASE ss12000_h.rnd(4)
      WHEN 0 THEN INSERT INTO "AttendanceRecords"(id, "schoolId", "calendarLessonId", "studentId", "updatedAt")
                  SELECT md5('ar' || c.id::text || seed)::uuid, c."schoolId", c.id, (SELECT x.id FROM "Users" x WHERE x."schoolId" = c."schoolId" AND x.role = 'STUDENT' ORDER BY md5(x.id::text || c.id::text || seed) LIMIT 1), now()
                    FROM "CalendarLessons" c WHERE c.id = ANY(ids) ON CONFLICT DO NOTHING;
      WHEN 1 THEN
        ids2 := ss12000_h.pick('AttendanceRecords', 'id', schools, 'true', k);
        UPDATE "AttendanceRecords" SET note = coalesce(note, '') || 'x', status = CASE WHEN status = 'PRESENT' THEN 'ABSENT'::"AttendanceStatus" ELSE 'PRESENT'::"AttendanceStatus" END WHERE id = ANY(ids2);
      WHEN 2 THEN
        ids2 := ss12000_h.pick('AttendanceRecords', 'id', schools, 'true', k);
        DELETE FROM "AttendanceRecords" WHERE id = ANY(ids2);
      ELSE UPDATE "CalendarLessons" SET "endsAt" = "endsAt" + interval '5 minutes' WHERE id = ANY(ids);
    END CASE;
  WHEN 33 THEN -- absence reports (absences)
    ids := ss12000_h.pick('AbsenceReports', 'id', schools, 'true', k);
    CASE ss12000_h.rnd(3)
      WHEN 0 THEN UPDATE "AbsenceReports" SET "grantedLeave" = NOT coalesce("grantedLeave", false) WHERE id = ANY(ids);
      WHEN 1 THEN UPDATE "AbsenceReports" SET date = date + 1 WHERE id = ANY(ids);
      ELSE DELETE FROM "AbsenceReports" WHERE id = ANY(ids);
    END CASE;
  WHEN 34 THEN -- the school's unit and its source of outside data (school_units, sources)
    CASE ss12000_h.rnd(3)
      WHEN 0 THEN UPDATE "SchoolUnits" SET name = name || 'u', "gradeFrom" = 0, "gradeTo" = 3 + (length(name) % 3) WHERE "schoolId" = ANY(schools);
      WHEN 1 THEN INSERT INTO "Ss12000Sources"(id, "schoolId", name, "baseUrl", "authKind", "updatedAt")
                  SELECT md5('src' || s::text)::uuid, s, 'src', 'https://example.invalid', 'BEARER_TOKEN', now() FROM unnest(schools) s ON CONFLICT DO NOTHING;
      ELSE UPDATE "Ss12000Sources" SET "organisationIds" = ARRAY[md5(id::text || seed)::uuid], "schoolUnitCodes" = ARRAY['K' || left(md5(seed), 3)] WHERE "schoolId" = ANY(schools);
    END CASE;
  ELSE
    NULL;
  END CASE;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN kind || ':' || n;
END $$;

CREATE OR REPLACE PROCEDURE ss12000_h.run_world(w int, base int, ops_n int DEFAULT 8)
LANGUAGE plpgsql AS $$
DECLARE schools uuid[]; t int; i int; nops int; trace text[] := '{}'; touched text; state text; txtts text; r text; kind int; txt text;
BEGIN
  PERFORM set_config('ss12000_h.s', (base * 7919 + w * 104729 + 12345)::text, false);
  schools := ss12000_h.build(w);
  COMMIT;
  FOR t IN 1..(2 + ss12000_h.rnd(4)) LOOP
    nops := 1 + ss12000_h.rnd(4);
    FOR i IN 1..nops LOOP
      kind := ss12000_h.rnd(CASE WHEN current_setting('ss12000_h.wide', true) = '1' THEN 35 ELSE 24 END);
      BEGIN
        r := ss12000_h.op(w, schools, kind);
        IF ss12000_h.rnd(12) = 0 THEN RAISE EXCEPTION 'ss12000_h_savepoint_rollback'; END IF;
        SELECT count(*) || ':' || left(md5(coalesce(string_agg(q.resource || q.e::text, ',' ORDER BY q.resource, q.e), '')), 8) INTO touched FROM (
          SELECT resource, "entityId" e FROM "Ss12000EntityVersions" WHERE "schoolId" = ANY(schools) AND xid = pg_current_xact_id()
          UNION ALL SELECT 'T' || resource, "emittedId" FROM "Ss12000Tombstones" WHERE "schoolId" = ANY(schools) AND xid = pg_current_xact_id()) q;
        SELECT left(md5(coalesce((SELECT string_agg(id::text || coalesce("masterLessonId"::text, '-') || "studentGroupId"::text || coalesce("roomId"::text, '-') || "startsAt"::text || status::text, ',' ORDER BY id) FROM "CalendarLessons" WHERE "schoolId" = ANY(schools)), '') ||
                    coalesce((SELECT string_agg(id::text || "calendarLessonId"::text || role::text, ',' ORDER BY id) FROM "CalendarLessonTeachers" WHERE "schoolId" = ANY(schools)), '') ||
                    coalesce((SELECT string_agg(id::text || "calendarLessonId"::text || "studentGroupId"::text, ',' ORDER BY id) FROM "CalendarLessonGroups" WHERE "schoolId" = ANY(schools)), '') ||
                    coalesce((SELECT string_agg(id::text || "calendarLessonId"::text, ',' ORDER BY id) FROM "CalendarLessonStudents" WHERE "schoolId" = ANY(schools)), '') ||
                    coalesce((SELECT string_agg("calendarLessonId"::text, ',' ORDER BY "calendarLessonId") FROM "PublicationPendingRemovals" WHERE "schoolId" = ANY(schools)), '') ||
                    coalesce((SELECT string_agg(id::text || "dayOfWeek", ',' ORDER BY id) FROM "MasterLessons" WHERE "schoolId" = ANY(schools)), '')), 6) INTO state;
        trace := trace || (t || '.' || i || ' ' || r || ' state ' || state || ' touched ' || touched);
      EXCEPTION WHEN OTHERS THEN
        trace := trace || (t || '.' || i || ' k' || kind || ' ERR ' || SQLSTATE || ' ' || left(SQLERRM, 160));
      END;
    END LOOP;
    IF ss12000_h.rnd(8) = 0 THEN ROLLBACK; trace := trace || (t || ' ROLLBACK');
    ELSE COMMIT; trace := trace || (t || ' COMMIT'); END IF;
  END LOOP;
  -- the trace: every version and tombstone of the world's schools, ids and ranks (never clock values or xids)
  WITH v AS (
    SELECT 'V' k, "schoolId" s, resource, "entityId" e, "createdAt" ca, "modifiedAt" ma, xid::text::bigint x FROM "Ss12000EntityVersions" WHERE "schoolId" = ANY(schools)
    UNION ALL
    SELECT 'T', "schoolId", resource, "emittedId", "removedAt", "removedAt", xid::text::bigint FROM "Ss12000Tombstones" WHERE "schoolId" = ANY(schools)
  ), rk AS (
    SELECT k, array_position(schools, s) si, resource, e,
           dense_rank() OVER (ORDER BY ca) rca, dense_rank() OVER (ORDER BY ma) rma, dense_rank() OVER (ORDER BY x) rx FROM v
  )
  SELECT string_agg(k || ' ' || si || ' ' || resource || ' ' || e || ' ' || rx, E'\n' ORDER BY k, si, resource, e),
         string_agg(k || ' ' || si || ' ' || resource || ' ' || e || ' ' || rca || ' ' || rma || ' ' || rx, E'\n' ORDER BY k, si, resource, e) INTO txt, txtts FROM rk;
  txt := array_to_string(trace, E'\n') || E'\n--\n' || coalesce(txt, '');
  txtts := array_to_string(trace, E'\n') || E'\n--\n' || coalesce(txtts, '');
  DELETE FROM ss12000_h.dump WHERE ss12000_h.dump.w = run_world.w;
  INSERT INTO ss12000_h.dump VALUES (w, md5(txt), txt, md5(txtts), txtts);
  DELETE FROM "Schools" WHERE id = ANY(schools);
  COMMIT;
END $$;
