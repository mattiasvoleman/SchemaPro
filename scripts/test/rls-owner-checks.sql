-- ===========================================================================
-- RLS checks that read every row past row security, run as the tables' owner
-- after rls-policies.sql (scripts/test/run-rls-tests.sh).
--
-- rls-policies.sql runs as the API's role, which row security limits to what
-- it may see; the checks here ask what a policy would admit among every row,
-- including the rows a principal cannot see. They run as the owner rather
-- than through a SECURITY DEFINER helper the API's role could call, so the
-- test database holds no function that reads past row security for it.
-- ===========================================================================

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- Jobbens dörrar (20270224090000, avsnitt 520–523). Jobbets transaktion har ingen inloggning (withDeliveryService sätter inga
-- claims), och dörrarna nekar nu varje session som har en. Ett avsnitt som planterar rader som en administratör och sedan kör
-- en av dörrarna kör den som jobbet kör den: genom pg_temp.u12_<dörr>, som har samma argument och ger samma svar som dörren
-- men sätter claims (request.jwt.claims och request.jwt.claim.sub) åt sidan medan dörren körs och sätter tillbaka dem efteråt,
-- så avsnittets administratör är kvar. Nekar dörren går undantaget igenom, och den undertransaktion som fångar det (ett
-- BEGIN … EXCEPTION, eller pg_temp-hjälparna som kör en sats och svarar med dess SQLSTATE) rullar också tillbaka claims till
-- det de var. En funktion med SET-klausul vore enklare, men API-rollen får inte skapa en som sätter ett eget värde. Skapas ur
-- katalogen, så ett argument eller en returtyp som ändras följer med.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  d record;
  call text;
BEGIN
  FOR d IN
    SELECT p.proname, pg_get_function_arguments(p.oid) AS args, pg_get_function_result(p.oid) AS res, p.proretset AS is_set,
           (SELECT string_agg('$' || g, ', ' ORDER BY g) FROM generate_series(1, p.pronargs) g) AS pass
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'app'
       AND p.proname = ANY (ARRAY[
             'absence_stats_month', 'absence_stats_plan', 'absence_stats_trim', 'absence_watch_digest', 'absence_watch_digest_due',
             'absence_watch_evaluate', 'absence_watch_schools', 'delivery_opt_outs', 'gallring_begin', 'gallring_claim_person',
             'gallring_departed_due', 'gallring_finish', 'gallring_pseudonymise', 'gallring_purge', 'gallring_schools',
             'job_claim_finished', 'job_claim_nightly', 'job_run_settled', 'job_runs_latest', 'push_due_receipts',
             'push_receipts_settled', 'push_settle', 'push_targets', 'reporting_compute', 'reporting_digest',
             'reporting_digest_due', 'reporting_remind', 'reporting_schools', 'schedule_candidates_sweep',
             'school_export_claim', 'school_export_expire', 'school_export_fail', 'school_export_finish',
             'school_export_heartbeat', 'school_export_put', 'ss12000_due_sources', 'ss12000_housekeeping'])
  LOOP
    call := format('app.%I(%s)', d.proname, coalesce(d.pass, ''));
    EXECUTE format($f$
      CREATE FUNCTION pg_temp.%I(%s) RETURNS %s LANGUAGE plpgsql VOLATILE AS $w$
      DECLARE
        u12_c text := coalesce(current_setting('request.jwt.claims', true), '');
        u12_s text := coalesce(current_setting('request.jwt.claim.sub', true), '');
        %s
      BEGIN
        PERFORM set_config('request.jwt.claims', '', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);
        %s
        PERFORM set_config('request.jwt.claims', u12_c, true);
        PERFORM set_config('request.jwt.claim.sub', u12_s, true);
        %s
      END $w$ $f$,
      'u12_' || d.proname, d.args, d.res,
      CASE WHEN d.is_set OR d.res = 'void' THEN '' ELSE 'u12_r ' || d.res || ';' END,
      CASE WHEN d.is_set THEN 'RETURN QUERY SELECT * FROM ' || call || ';'
           WHEN d.res = 'void' THEN 'PERFORM ' || call || ';'
           ELSE 'u12_r := ' || call || ';' END,
      CASE WHEN d.is_set OR d.res = 'void' THEN '' ELSE 'RETURN u12_r;' END);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Section 263d: huvudmannens läsare skriver ingenting, på ägarsidan
-- (20261212090000).
--
-- Every write policy on public's tables, evaluated over every row of its
-- table as P, K and the roller school's läsare, naming each school through
-- the setting (the gateway's app.chosen_school_id) and through the header
-- (PostgREST's x-school-id, for the policies of the role PostgREST uses):
-- an INSERT's WITH CHECK, an UPDATE's (or its USING where it has none), a
-- DELETE's USING, and both of an ALL policy's. None admits a row, but for
-- K's own work as the huvudman's kommunadministratör: the four policies
-- through which K keeps H's members and keys, which admit K at every school
-- named, as they would with none (they ask for K's membership, not the
-- school). They are named; P and the läsare are admitted by none of them.
-- An UPDATE's USING alone is left out: it chooses the rows the WITH CHECK
-- then refuses, as for the läsare.
--
-- A row a principal may write is one these expressions admit, whichever
-- columns the write gives it, so long as the expression asks the session
-- for who writes. 263a in rls-policies.sql writes through the API's role,
-- which meets only the rows it sees; this sees all of them. As a control,
-- the roller school's full administrator, through the setting, is admitted
-- by many; the counts are printed, with floors.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  who record;
  sc record;
  via text;
  pol record;
  which text;
  ex text;
  n bigint;
  evaluated int := 0;
  admitted_full int := 0;
  wrong text[] := '{}';
  policies int;
  kommunadmin constant text[] := ARRAY['HuvudmanApiKeys.huvudman_api_keys_kommunadmin_insert',
                                       'HuvudmanApiKeys.huvudman_api_keys_kommunadmin_update',
                                       'HuvudmanMembers.huvudman_members_kommunadmin_insert',
                                       'HuvudmanMembers.huvudman_members_kommunadmin_update'];
  ks text[] := '{}';
BEGIN
  SELECT count(*) INTO policies FROM pg_policies WHERE schemaname = 'public' AND cmd <> 'SELECT';
  FOR who IN SELECT * FROM (VALUES ('P', 'fe000000-0000-4000-8000-000000000260'),
                                   ('K', 'fe000000-0000-4000-8000-000000000261'),
                                   ('the läsare', '00000000-0000-4000-8000-000000000115'),
                                   ('FULL', '00000000-0000-4000-8000-000000000105')) v(name, sub) LOOP
    FOR sc IN SELECT id, slug FROM "Schools" ORDER BY slug LOOP
      FOREACH via IN ARRAY ARRAY['setting', 'header'] LOOP
        CONTINUE WHEN who.name = 'FULL' AND (via = 'header' OR sc.slug <> 'rls-roller-school');
        PERFORM set_config('request.jwt.claims', json_build_object('sub', who.sub, 'role', 'authenticated')::text, true),
                set_config('request.jwt.claim.sub', who.sub, true),
                set_config('request.jwt.claim.role', 'authenticated', true),
                set_config('app.chosen_school_id', CASE via WHEN 'setting' THEN sc.id::text ELSE '' END, true),
                set_config('request.headers', CASE via WHEN 'header' THEN json_build_object('x-school-id', sc.id)::text ELSE '' END, true);
        FOR pol IN
          SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies
           WHERE schemaname = 'public' AND cmd <> 'SELECT'
             AND (via = 'setting' OR roles && ARRAY['authenticated', 'public']::name[])
           ORDER BY tablename, policyname
        LOOP
          FOREACH which IN ARRAY CASE pol.cmd WHEN 'INSERT' THEN ARRAY['check'] WHEN 'UPDATE' THEN ARRAY['check']
                                              WHEN 'DELETE' THEN ARRAY['using'] ELSE ARRAY['using', 'check'] END LOOP
            ex := CASE which WHEN 'using' THEN pol.qual ELSE coalesce(pol.with_check, pol.qual) END;
            IF ex IS NULL THEN
              wrong := wrong || format('%s on %s has no %s expression', pol.policyname, pol.tablename, which);
              CONTINUE;
            END IF;
            BEGIN
              EXECUTE format('SELECT count(*) FROM public.%I WHERE (%s)', pol.tablename, ex) INTO n;
            EXCEPTION WHEN OTHERS THEN
              wrong := wrong || format('%s on %s (%s) as %s at %s by %s: %s %s', pol.policyname, pol.tablename, which,
                                       who.name, sc.slug, via, SQLSTATE, SQLERRM);
              CONTINUE;
            END;
            IF who.name = 'FULL' THEN
              admitted_full := admitted_full + (n > 0)::int;
            ELSE
              evaluated := evaluated + 1;
              IF n > 0 AND who.name = 'K' AND pol.tablename || '.' || pol.policyname = ANY (kommunadmin) THEN
                ks := ks || (pol.tablename || '.' || pol.policyname);
              ELSIF n > 0 THEN
                wrong := wrong || format('%s on %s (%s) admits %s rows to %s at %s by %s', pol.policyname, pol.tablename, which,
                                         n, who.name, sc.slug, via);
              END IF;
            END IF;
          END LOOP;
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
  PERFORM set_config(g, '', true)
     FROM unnest(ARRAY['request.jwt.claims', 'request.jwt.claim.sub', 'request.jwt.claim.role', 'app.chosen_school_id', 'request.headers']) g;
  IF policies < 270 THEN
    wrong := wrong || format('only %s write policies (at least 270)', policies);
  END IF;
  IF evaluated < 25000 THEN
    wrong := wrong || format('only %s expressions evaluated (at least 25000)', evaluated);
  END IF;
  IF (SELECT array_agg(DISTINCT k ORDER BY k) FROM unnest(ks) k) IS DISTINCT FROM kommunadmin THEN
    wrong := wrong || format('K''s own work admits K through %s, not %s', (SELECT array_agg(DISTINCT k ORDER BY k) FROM unnest(ks) k), kommunadmin);
  END IF;
  IF admitted_full < 200 THEN
    wrong := wrong || format('the full administrator is admitted by only %s expressions (at least 200): the session reaches no policy', admitted_full);
  END IF;
  IF cardinality(wrong) > 0 THEN
    RAISE EXCEPTION 'huvudman 263d: %', array_to_string(wrong[1:20], '; ');
  END IF;
  RAISE NOTICE 'huvudman 263d: % write policies, % expressions evaluated for P, K and the läsare, none admits a row but K''s own work (% times); the full administrator is admitted by %',
    policies, evaluated, cardinality(ks), admitted_full;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 278i: salslånens tre EXCLUDE-villkor håller också mot en skrivare
-- som inte går genom funktionerna, och en skola som lämnar huvudmannen tar
-- inte bort något (20261217090000).
--
-- The functions refuse a second local room, a local room for two rooms and
-- an approval over an approved loan before the constraints have to; here
-- the owner writes past them, as two requests racing would, and each is
-- refused by its constraint (23P01); an ended loan binds no local room,
-- and an approved loan has its room (23514). Then the roller school leaves
-- H: its loans and the travel to school A stay, unread (section 279a).
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  loan "RoomLoans";
  other_room uuid;
  other_local uuid;
  m uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-roller-school');
  st text;
  wrong text[] := '{}';
BEGIN
  SELECT * INTO loan FROM "RoomLoans" WHERE status = 'APPROVED' LIMIT 1;
  IF loan.id IS NULL THEN
    RAISE EXCEPTION 'delade 278i: the approved loan is missing; fixtures did not run';
  END IF;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (loan."ownerSchoolId", 'Delade 278i ägare', now()) RETURNING id INTO other_room;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (loan."borrowerSchoolId", 'Delade 278i lokal', now()) RETURNING id INTO other_local;

  -- The same room with another local room at the same borrower.
  BEGIN
    INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate")
    VALUES (loan."ownerSchoolId", loan."roomId", loan."borrowerSchoolId", other_local, 5, '08:00', '09:00', loan."startDate", loan."endDate");
    wrong := wrong || 'a second local room for one room'::text;
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  -- The local room standing for another room too.
  BEGIN
    INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate")
    VALUES (loan."ownerSchoolId", other_room, loan."borrowerSchoolId", loan."localRoomId", 5, '08:00', '09:00', loan."startDate", loan."endDate");
    wrong := wrong || 'a local room for two rooms'::text;
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  -- A second approved loan that meets the first, and one that does not.
  BEGIN
    INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime",
                             "startDate", "endDate", status, "decidedAt")
    VALUES (loan."ownerSchoolId", loan."roomId", loan."borrowerSchoolId", loan."localRoomId", loan."dayOfWeek",
            loan."endTime" - interval '1 minute', loan."endTime" + interval '1 hour', loan."endDate", loan."endDate", 'APPROVED', now());
    wrong := wrong || 'two approved loans of a room on one minute and one date'::text;
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime",
                             "startDate", "endDate", status, "decidedAt")
    VALUES (loan."ownerSchoolId", loan."roomId", loan."borrowerSchoolId", loan."localRoomId", loan."dayOfWeek",
            loan."endTime", loan."endTime" + interval '1 hour', loan."startDate", loan."endDate", 'APPROVED', now());
  EXCEPTION WHEN exclusion_violation THEN
    wrong := wrong || 'an approved loan right after another is refused'::text;
  END;

  -- An ended loan binds no local room: a withdrawn loan of the room by
  -- another local room is taken.
  BEGIN
    INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "dayOfWeek", "startTime", "endTime",
                             "startDate", "endDate", status, "endedAt")
    VALUES (loan."ownerSchoolId", loan."roomId", loan."borrowerSchoolId", other_local, 5, '08:00', '09:00',
            loan."startDate", loan."endDate", 'WITHDRAWN', now());
  EXCEPTION WHEN exclusion_violation THEN
    wrong := wrong || 'an ended loan binds its local room'::text;
  END;
  -- An approved loan has its room.
  BEGIN
    INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomName", "dayOfWeek", "startTime", "endTime",
                             "startDate", "endDate", status, "decidedAt")
    VALUES (loan."ownerSchoolId", other_room, loan."borrowerSchoolId", 'Delade 278i namn', 5, '08:00', '09:00',
            loan."startDate", loan."endDate", 'APPROVED', now());
    wrong := wrong || 'an approved loan without its room'::text;
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- The roller school leaves its huvudman; nothing of the sharing goes.
  DELETE FROM "HuvudmanSchools" WHERE "schoolId" = m;
  IF (SELECT count(*) FROM "RoomLoans" WHERE m IN ("ownerSchoolId", "borrowerSchoolId")) < 2
     OR NOT EXISTS (SELECT 1 FROM "SchoolTravelTimes" WHERE m IN ("schoolAId", "schoolBId")) THEN
    wrong := wrong || 'a departure deleted loans or travel'::text;
  END IF;

  IF cardinality(wrong) > 0 THEN
    RAISE EXCEPTION 'delade 278i: %', array_to_string(wrong, '; ');
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 290o: årskurspannet på en beslutad plan, ägarens sida
-- (20261219090000).
--
-- Section 290 of rls-policies.sql runs as a signed-in admin, whose span the
-- trigger stamps with who (the caller) and when (now()). The owner (migrations,
-- the seed, these fixtures) carries no JWT subject: it is not a person, so the
-- trigger does not choose a name for it, and a span it gives a decided plan has
-- to state both stamps itself. The CHECKs that tie a stamp to a decided plan
-- that has a span hold for everyone, which only the owner can reach without the
-- trigger clearing the stamps first.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  school  uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school');
  admin_  uuid;
  stranger uuid;
  b1      uuid;
  plan    uuid;
  drafty  uuid;
  rec     record;
BEGIN
  SELECT id INTO admin_ FROM "Users" WHERE "schoolId" = school AND role = 'SCHOOL_ADMIN' AND "isActive" LIMIT 1;
  SELECT id INTO stranger FROM "Users" WHERE "schoolId" <> school LIMIT 1;
  SELECT id INTO b1 FROM "NationalTimplanVersions" WHERE code = 'SFS2023:945/B1';
  IF school IS NULL OR admin_ IS NULL OR stranger IS NULL OR b1 IS NULL THEN
    RAISE EXCEPTION 'span (owner): the fixture school, its admin, another school''s user or bilaga 1 is missing';
  END IF;

  INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId", "updatedAt")
  VALUES (school, 'RLS-span ägare utkast', 'GRUNDSKOLA', b1, now()) RETURNING id INTO drafty;
  INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId",
                               status, "decidedAt", "decidedByUserId", "decisionNote", "updatedAt")
  VALUES (school, 'RLS-span ägare beslutad', 'GRUNDSKOLA', b1, 'DECIDED', now(), admin_, 'ägarens beslut', now())
  RETURNING id INTO plan;

  -- The owner is no person, so a span with no stamp is not a change the record can attribute.
  BEGIN
    UPDATE "LocalTimplans" SET "gradeFrom" = 4, "gradeTo" = 9 WHERE id = plan;
    RAISE EXCEPTION 'span (owner): a decided plan took a span with no stamp';
  EXCEPTION WHEN SQLSTATE 'TP409' THEN NULL;
  END;
  BEGIN
    UPDATE "LocalTimplans" SET "gradeFrom" = 4, "gradeTo" = 9, "gradeSpanSetAt" = now() WHERE id = plan;
    RAISE EXCEPTION 'span (owner): a stamp with no person was admitted';
  EXCEPTION WHEN SQLSTATE 'TP409' THEN NULL;
  END;
  -- A stamp that names another school's user is a foreign key violation: the key is (id, schoolId).
  BEGIN
    UPDATE "LocalTimplans" SET "gradeFrom" = 4, "gradeTo" = 9, "gradeSpanSetAt" = now(), "gradeSpanSetByUserId" = stranger
     WHERE id = plan;
    RAISE EXCEPTION 'span (owner): another school''s user was named as the setter';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  UPDATE "LocalTimplans"
     SET "gradeFrom" = 4, "gradeTo" = 9, "gradeSpanSetAt" = '2026-11-03 08:00+00', "gradeSpanSetByUserId" = admin_
   WHERE id = plan;
  SELECT "gradeFrom" AS f, "gradeTo" AS t, "gradeSpanSetAt" AS set_at, "gradeSpanSetByUserId" AS set_by INTO rec
    FROM "LocalTimplans" WHERE id = plan;
  IF rec.f <> 4 OR rec.t <> 9 OR rec.set_at <> '2026-11-03 08:00+00'::timestamptz OR rec.set_by <> admin_ THEN
    RAISE EXCEPTION 'span (owner): the stated stamp was not kept as written (%)', rec;
  END IF;
  BEGIN
    UPDATE "LocalTimplans" SET "gradeFrom" = 1, "gradeTo" = 9 WHERE id = plan;
    RAISE EXCEPTION 'span (owner): a span set once was set again';
  EXCEPTION WHEN SQLSTATE 'TP409' THEN NULL;
  END;

  -- The stamp belongs to a decided plan that has a span, whoever writes it,
  -- and is both halves or neither (the trigger lets a draft's row through
  -- untouched for the owner, so the CHECKs are what answer).
  BEGIN
    INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId",
                                 status, "decidedAt", "decidedByUserId", "decisionNote",
                                 "gradeFrom", "gradeTo", "gradeSpanSetAt", "updatedAt")
    VALUES (school, 'RLS-span ägare halv stämpel', 'GRUNDSKOLA', b1, 'DECIDED', now(), admin_, 'x', 4, 9, now(), now());
    RAISE EXCEPTION 'span (owner): a stamp of one half was admitted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE "LocalTimplans" SET "gradeFrom" = 4, "gradeTo" = 9, "gradeSpanSetAt" = now(), "gradeSpanSetByUserId" = admin_
     WHERE id = drafty;
    RAISE EXCEPTION 'span (owner): a draft carries a span stamp';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId",
                                 status, "decidedAt", "decidedByUserId", "decisionNote",
                                 "gradeSpanSetAt", "gradeSpanSetByUserId", "updatedAt")
    VALUES (school, 'RLS-span ägare stämpel utan spann', 'GRUNDSKOLA', b1, 'DECIDED', now(), admin_, 'x', now(), admin_, now());
    RAISE EXCEPTION 'span (owner): a decided plan with no span carries a span stamp';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- A plan born decided, with its span and stamps in one INSERT, is the owner's to plant (the fixtures do).
  INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId",
                               status, "decidedAt", "decidedByUserId", "decisionNote",
                               "gradeFrom", "gradeTo", "gradeSpanSetAt", "gradeSpanSetByUserId", "updatedAt")
  VALUES (school, 'RLS-span ägare född med spann', 'GRUNDSKOLA', b1, 'DECIDED', now(), admin_, 'x', 6, 9, now(), admin_, now());

  -- Last, because the claim stays for the rest of the transaction: a signed-in
  -- writer with no user of the school behind the subject is refused, as the
  -- decision's own guard refuses one, and a setter that does not exist is not
  -- named. (Unreachable through row security, which admits no such writer to
  -- the plan at all; the owner bypasses it, so the guard can be asked here.)
  INSERT INTO "LocalTimplans" ("schoolId", name, "schoolForm", "nationalTimplanVersionId",
                               status, "decidedAt", "decidedByUserId", "decisionNote", "updatedAt")
  VALUES (school, 'RLS-span ägare utan användare', 'GRUNDSKOLA', b1, 'DECIDED', now(), admin_, 'x', now())
  RETURNING id INTO plan;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid())::text, true);
  BEGIN
    UPDATE "LocalTimplans" SET "gradeFrom" = 4, "gradeTo" = 9 WHERE id = plan;
    RAISE EXCEPTION 'span (owner): a subject with no user set a span';
  EXCEPTION WHEN SQLSTATE 'TP403' THEN NULL;
  END;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 291: en borttagen person hittar sina rader i ett index, på
-- ägarsidan (20261220090000).
--
-- Removing a Users or HuvudmanMembers row makes Postgres look, in every table
-- with a foreign key to it, for the rows that name it (to null them, remove
-- them or refuse the removal with). The lookup is an equality on the key's
-- columns, and with no index it reads the table once for each person removed,
-- which is what took the bulk removal of pupils past its time over a school's
-- attendance. So:
--
--   1. the twenty-four indexes the migration adds exist, are valid and have
--      the columns, and for the partial one the predicate, it gives them;
--   2. every foreign key to a person table has an index that serves the
--      lookup: one that starts with the person's column, or whose first
--      columns are the key's own in any order (an equality on each is
--      answered by it whichever comes first), full or partial WHERE the
--      person's column is not NULL (the lookup's equality implies it). A key
--      added later without one fails here, named;
--   3. the planner, asked for the lookup's plan (the statement ri_triggers.c
--      issues, generic, with sequential scans switched off), never answers
--      with a Seq Scan, and, given a copy of PersonalDataAccess that is empty
--      and has only the one partial index (built from the real index's own
--      definition), takes that index for each of its two keys: the proof that
--      a partial index whose predicate the lookup implies is used. The copy,
--      not the live table: with several indexes to choose between, the
--      planner's pick follows the table's statistics (a läslogg of a single
--      actor, a thousand rows or more, is read through another index, and
--      nothing is wrong with either), so a check that the live table's pick is
--      the partial index fails on a development database and proves nothing
--      about the predicate.
--
-- Run as the owner: the policies of the API's role add predicates of their
-- own, and the lookup Postgres makes for a foreign key sees none of them.
-- The count of keys asked has a floor, so a catalogue read that found none
-- cannot pass.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  want record;
  got record;
  fk record;
  line text;
  plan text;
  where_sql text;
  types text;
  nulls text;
  key_cols text;
  person_col text;
  expected_index text;
  probe_def text;
  asked int := 0;
  answered_by_partial int := 0;
  unled text[] := '{}';
  bare text[] := '{}';
  wrong text[] := '{}';
BEGIN
  -- 1. The twenty-four indexes.
  FOR want IN
    SELECT * FROM (VALUES
      ('AttendanceRecords',            'AttendanceRecords_recordedById_idx',                      ARRAY['recordedById'],                 NULL),
      ('AbsenceReports',               'AbsenceReports_reportedById_idx',                         ARRAY['reportedById'],                 NULL),
      ('LeaveRequests',                'LeaveRequests_requestedById_idx',                         ARRAY['requestedById'],                NULL),
      ('LeaveRequests',                'LeaveRequests_decidedById_idx',                           ARRAY['decidedById'],                  NULL),
      ('LeaveRequests',                'LeaveRequests_referredById_idx',                          ARRAY['referredById'],                 NULL),
      ('RoomBookings',                 'RoomBookings_decidedById_idx',                            ARRAY['decidedById'],                  NULL),
      ('DevicePushTokens',             'DevicePushTokens_userId_schoolId_idx',                    ARRAY['userId', 'schoolId'],           NULL),
      ('PersonalDataAccess',           'PersonalDataAccess_huvudmanMemberId_idx',                 ARRAY['huvudmanMemberId'],             '("huvudmanMemberId" IS NOT NULL)'),
      ('AttendanceSharingDecisions',   'AttendanceSharingDecisions_decidedById_schoolId_idx',     ARRAY['decidedById', 'schoolId'],      NULL),
      ('HuvudmanApiKeys',              'HuvudmanApiKeys_createdById_huvudmanId_idx',              ARRAY['createdById', 'huvudmanId'],    NULL),
      ('HuvudmanSchoolEvents',         'HuvudmanSchoolEvents_byMemberId_huvudmanId_idx',          ARRAY['byMemberId', 'huvudmanId'],     NULL),
      ('HuvudmanSchoolEvents',         'HuvudmanSchoolEvents_byUserId_schoolId_idx',              ARRAY['byUserId', 'schoolId'],         NULL),
      ('HuvudmanSchoolRequests',       'HuvudmanSchoolRequests_requestedById_huvudmanId_idx',     ARRAY['requestedById', 'huvudmanId'],  NULL),
      ('HuvudmanSchools',              'HuvudmanSchools_requestedById_huvudmanId_idx',            ARRAY['requestedById', 'huvudmanId'],  NULL),
      ('HuvudmanSchools',              'HuvudmanSchools_acceptedById_schoolId_idx',               ARRAY['acceptedById', 'schoolId'],     NULL),
      ('LeaveDelegationDecisions',     'LeaveDelegationDecisions_decidedById_schoolId_idx',       ARRAY['decidedById', 'schoolId'],      NULL),
      ('LocalTimplans',                'LocalTimplans_decidedByUserId_schoolId_idx',              ARRAY['decidedByUserId', 'schoolId'],  NULL),
      ('LocalTimplans',                'LocalTimplans_gradeSpanSetByUserId_schoolId_idx',         ARRAY['gradeSpanSetByUserId', 'schoolId'], NULL),
      ('MasterLessons',                'MasterLessons_coTeacherId_schoolId_idx',                  ARRAY['coTeacherId', 'schoolId'],      NULL),
      ('RetentionDecisions',           'RetentionDecisions_decidedById_schoolId_idx',             ARRAY['decidedById', 'schoolId'],      NULL),
      ('RoomLoans',                    'RoomLoans_decidedById_ownerSchoolId_idx',                 ARRAY['decidedById', 'ownerSchoolId'], NULL),
      ('RoomLoans',                    'RoomLoans_requestedById_borrowerSchoolId_idx',            ARRAY['requestedById', 'borrowerSchoolId'], NULL),
      ('TeacherDuties',                'TeacherDuties_userId_schoolId_idx',                       ARRAY['userId', 'schoolId'],           NULL),
      ('TeachingRequirements',         'TeachingRequirements_coTeacherId_schoolId_idx',           ARRAY['coTeacherId', 'schoolId'],      NULL)
    ) v(tbl, idx, cols, pred)
  LOOP
    SELECT i.indrelid = to_regclass(format('public.%I', want.tbl)) AS on_table,
           i.indisvalid AND i.indisready AS usable,
           am.amname AS method,
           (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) AS cols,
           pg_get_expr(i.indpred, i.indrelid) AS pred
      INTO got
      FROM pg_class c
      JOIN pg_index i ON i.indexrelid = c.oid
      JOIN pg_am am ON am.oid = c.relam
     WHERE c.oid = to_regclass(format('public.%I', want.idx));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'fk-index: % on % does not exist', want.idx, want.tbl;
    END IF;
    IF NOT (got.on_table AND got.usable AND got.method = 'btree') THEN
      RAISE EXCEPTION 'fk-index: % is not a valid btree index on % (%)', want.idx, want.tbl, got;
    END IF;
    IF got.cols IS DISTINCT FROM want.cols THEN
      RAISE EXCEPTION 'fk-index: % is on % where % was meant', want.idx, got.cols, want.cols;
    END IF;
    IF got.pred IS DISTINCT FROM want.pred THEN
      RAISE EXCEPTION 'fk-index: % has the predicate % where % was meant', want.idx, got.pred, want.pred;
    END IF;
  END LOOP;

  -- 2 and 3. Every key to a person table: an index that leads with the person's
  -- column, and the plan of the lookup.
  PERFORM set_config('plan_cache_mode', 'force_generic_plan', true);
  PERFORM set_config('enable_seqscan', 'off', true);
  FOR fk IN
    SELECT c.conrelid, c.conkey, cl.relname AS tbl,
           (SELECT c.conkey[i]
              FROM generate_subscripts(c.conkey, 1) i
             WHERE (SELECT a.attname FROM pg_attribute a
                     WHERE a.attrelid = c.confrelid AND a.attnum = c.confkey[i]) = 'id') AS person_attnum
      FROM pg_constraint c
      JOIN pg_class cl ON cl.oid = c.conrelid
      JOIN pg_namespace ns ON ns.oid = cl.relnamespace AND ns.nspname = 'public'
     WHERE c.contype = 'f'
       AND c.confrelid IN (to_regclass('public."Users"'), to_regclass('public."HuvudmanMembers"'))
     ORDER BY cl.relname, c.conname
  LOOP
    SELECT string_agg(format('$%s = x.%I', u.ord, a.attname), ' AND ' ORDER BY u.ord),
           string_agg(format_type(a.atttypid, a.atttypmod), ',' ORDER BY u.ord),
           string_agg('NULL', ',' ORDER BY u.ord),
           string_agg(a.attname::text, ',' ORDER BY u.ord),
           max(a.attname::text) FILTER (WHERE a.attnum = fk.person_attnum)
      INTO where_sql, types, nulls, key_cols, person_col
      FROM unnest(fk.conkey) WITH ORDINALITY u(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = u.attnum;
    asked := asked + 1;

    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indrelid = fk.conrelid AND i.indisvalid AND i.indisready AND i.indexprs IS NULL
         AND (i.indpred IS NULL OR pg_get_expr(i.indpred, i.indrelid) = format('(%I IS NOT NULL)', person_col))
         AND ((i.indkey::int2[])[0] = fk.person_attnum
              OR (i.indnkeyatts >= cardinality(fk.conkey)
                  AND (SELECT array_agg(k ORDER BY k) FROM unnest((i.indkey::int2[])[0:cardinality(fk.conkey) - 1]) k)
                    = (SELECT array_agg(k ORDER BY k) FROM unnest(fk.conkey) k)))
    ) THEN
      unled := unled || format('%s(%s)', fk.tbl, key_cols);
    END IF;

    EXECUTE format('PREPARE fk_index_lookup(%s) AS SELECT 1 FROM ONLY %I x WHERE %s FOR KEY SHARE OF x',
                   types, fk.tbl, where_sql);
    plan := '';
    FOR line IN EXECUTE format('EXPLAIN EXECUTE fk_index_lookup(%s)', nulls) LOOP
      plan := plan || line || E'\n';
    END LOOP;
    DEALLOCATE fk_index_lookup;
    IF plan ~ 'Seq Scan' THEN
      bare := bare || format('%s(%s)', fk.tbl, key_cols);
    END IF;

    -- The two partial indexes of the läslogg: the planner must take them, asked
    -- of an empty copy of the table with that one index on it (see 3 above), so
    -- that the answer is the same on every database whatever the table holds.
    expected_index := CASE fk.tbl || '(' || key_cols || ')'
      WHEN 'PersonalDataAccess(huvudmanMemberId)' THEN 'PersonalDataAccess_huvudmanMemberId_idx'
      WHEN 'PersonalDataAccess(actorId,schoolId)' THEN 'PersonalDataAccess_actorId_kind_at_idx'
    END;
    IF expected_index IS NOT NULL THEN
      probe_def := replace(pg_get_indexdef(to_regclass(format('public.%I', expected_index))),
                           ' ON public."PersonalDataAccess" ', ' ON pg_temp.fk_index_probe ');
      IF probe_def IS NULL THEN
        wrong := wrong || format('%s(%s): %s does not exist', fk.tbl, key_cols, expected_index);
      ELSIF probe_def NOT LIKE '% ON pg_temp.fk_index_probe %' THEN
        RAISE EXCEPTION 'fk-index: the definition of % could not be moved to the probe table (%)', expected_index, probe_def;
      ELSE
        EXECUTE 'CREATE TEMP TABLE fk_index_probe (LIKE "PersonalDataAccess")';
        EXECUTE probe_def;
        EXECUTE format('PREPARE fk_index_probe_lookup(%s) AS SELECT 1 FROM ONLY pg_temp.fk_index_probe x WHERE %s FOR KEY SHARE OF x',
                       types, where_sql);
        plan := '';
        FOR line IN EXECUTE format('EXPLAIN EXECUTE fk_index_probe_lookup(%s)', nulls) LOOP
          plan := plan || line || E'\n';
        END LOOP;
        DEALLOCATE fk_index_probe_lookup;
        DROP TABLE pg_temp.fk_index_probe;
        IF position(expected_index IN plan) = 0 OR plan ~ 'Seq Scan' THEN
          wrong := wrong || format('%s(%s) is not answered by %s, alone on an empty copy of the table', fk.tbl, key_cols, expected_index);
        ELSE
          answered_by_partial := answered_by_partial + 1;
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF asked < 60 THEN
    RAISE EXCEPTION 'fk-index: only % keys to a person table were asked, the catalogue holds more than 60', asked;
  END IF;
  IF cardinality(unled) > 0 THEN
    RAISE EXCEPTION 'fk-index: removing a person has no index to find the rows of % with (give each key one: a plain index on its columns, the person''s first)', unled;
  END IF;
  IF cardinality(bare) > 0 THEN
    RAISE EXCEPTION 'fk-index: removing a person reads the whole of % (no index of any kind answers the lookup)', bare;
  END IF;
  IF cardinality(wrong) > 0 THEN
    RAISE EXCEPTION 'fk-index: %', wrong;
  END IF;
  IF answered_by_partial <> 2 THEN
    RAISE EXCEPTION 'fk-index: % of the 2 keys with a partial index were answered by it', answered_by_partial;
  END IF;
  RAISE NOTICE 'fk-index: % keys to a person table asked, each served by an index, none left to a Seq Scan, 2 answered by a partial index', asked;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Sections 305-309 on the owner's side: Frånvarobevakning (20261231090100).
--
-- What rls-policies.sql cannot ask: the findings' own constraints (no role
-- writes the table), the periods a digest is due for (they hang on the date
-- the switch went on, which a trigger stamps), the mentor rule held to the
-- leave decision's, and gallring's reach over the findings.
-- ---------------------------------------------------------------------------

-- The helpers the owner's sections share (temporary, as the ones in rls-policies.sql).
CREATE FUNCTION pg_temp.fbo_refuses(p_sql text, p_constraint text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'frånvarobevakning: accepted: %', p_sql;
EXCEPTION WHEN check_violation OR unique_violation THEN
  IF position(p_constraint IN SQLERRM) = 0 THEN
    RAISE EXCEPTION 'frånvarobevakning: % was refused, but not by %: %', p_sql, p_constraint, SQLERRM;
  END IF;
END $$;
CREATE FUNCTION pg_temp.fbo_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'frånvarobevakning %: got\n%\nwanted\n%', p_label, p_got, p_want;
  END IF;
END $$;

-- 305o: the findings' constraints, the keys and the indexes.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-franvarobevakning-school');
  p1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'fb-p1@example.invalid');
  p2 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'fb-p2@example.invalid');
  lim uuid := gen_random_uuid();
  idx text;
  upd text;
BEGIN
  -- Each of these must be refused, by its constraint.
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
    VALUES (%L, %L, %L, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-09', 60, 600)$f$, school, p1, lim), 'days_are_ordered');
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "clearedOn", "absentMinutes", "recordedMinutes")
    VALUES (%L, %L, %L, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-12', '2026-09-09', 60, 600)$f$, school, p1, lim), 'days_are_ordered');
  -- A share has minutes, none of them above the recorded ones, and no streak.
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
    VALUES (%L, %L, %L, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-10', 601, 600)$f$, school, p1, lim), 'a_kind_has_its_figures');
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
    VALUES (%L, %L, %L, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-10', 0, 0)$f$, school, p1, lim), 'a_kind_has_its_figures');
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes", "streakDays")
    VALUES (%L, %L, %L, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-10', 60, 600, 3)$f$, school, p1, lim), 'a_kind_has_its_figures');
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn")
    VALUES (%L, %L, %L, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-10')$f$, school, p1, lim), 'a_kind_has_its_figures');
  -- A run has its days, at least the limit's, and no minutes.
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, "consecutiveDays", "firstCrossedOn", "lastSeenOn", "streakDays")
    VALUES (%L, %L, %L, 'REKTOR', 'CONSECUTIVE', 'ALL', 3, '2026-09-10', '2026-09-10', 2)$f$, school, p1, lim), 'a_kind_has_its_figures');
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, "consecutiveDays", "firstCrossedOn", "lastSeenOn", "streakDays", "absentMinutes", "recordedMinutes")
    VALUES (%L, %L, %L, 'REKTOR', 'CONSECUTIVE', 'ALL', 3, '2026-09-10', '2026-09-10', 3, 60, 600)$f$, school, p1, lim), 'a_kind_has_its_figures');
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, "consecutiveDays", "firstCrossedOn", "lastSeenOn")
    VALUES (%L, %L, %L, 'REKTOR', 'CONSECUTIVE', 'ALL', 3, '2026-09-10', '2026-09-10')$f$, school, p1, lim), 'a_kind_has_its_figures');

  -- One open finding per limit and pupil; a closed one beside it, and another pupil's, are fine.
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
  VALUES (school, p1, lim, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-10', 60, 600);
  PERFORM pg_temp.fbo_refuses(format($f$INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
    VALUES (%L, %L, %L, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-11', '2026-09-11', 60, 600)$f$, school, p1, lim), 'one_open_key');
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "clearedOn", "absentMinutes", "recordedMinutes")
  VALUES (school, p1, lim, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-08-10', '2026-08-12', '2026-08-13', 60, 600);
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
  VALUES (school, p2, lim, 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-10', 60, 600);

  -- A pupil from another school is not a pupil of this one: the key is (id, school).
  BEGIN
    INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "absentMinutes", "recordedMinutes")
    SELECT school, u.id, gen_random_uuid(), 'MENTOR', 'SHARE', 'ALL', 10, 14, '2026-09-10', '2026-09-10', 60, 600
      FROM "Users" u JOIN "Schools" s ON s.id = u."schoolId" AND s.slug = 'rls-franvarobevakning-annan' WHERE u.role = 'STUDENT';
    RAISE EXCEPTION 'frånvarobevakning 305o: a finding of this school names a pupil of another';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  -- The key to the pupil is the person's removal: it cascades, and an index leads with the pupil.
  SELECT confdeltype::text, confupdtype::text INTO idx, upd
    FROM pg_constraint WHERE conrelid = 'public."AbsenceWatchFindings"'::regclass AND conname = 'AbsenceWatchFindings_studentId_schoolId_fkey';
  IF idx IS DISTINCT FROM 'c' THEN RAISE EXCEPTION 'frånvarobevakning 305o: the pupil key does not cascade (%)', idx; END IF;
  IF NOT EXISTS (
       SELECT 1 FROM pg_index i
        WHERE i.indrelid = 'public."AbsenceWatchFindings"'::regclass
          AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attnum = i.indkey[0]) = 'studentId'
          AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attnum = i.indkey[1]) = 'schoolId') THEN
    RAISE EXCEPTION 'frånvarobevakning 305o: no index leads with the key to the pupil, so removing a person scans the findings';
  END IF;
  -- The limit is no key: a finding outlives it.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AbsenceWatchFindings"'::regclass AND contype = 'f' AND confrelid = 'public."AbsenceWatchLimits"'::regclass) THEN
    RAISE EXCEPTION 'frånvarobevakning 305o: the finding has a key to the limit, which a removed limit would take with it';
  END IF;
  DELETE FROM "Users" WHERE id = p2;
  IF EXISTS (SELECT 1 FROM "AbsenceWatchFindings" WHERE "studentId" = p2) THEN
    RAISE EXCEPTION 'frånvarobevakning 305o: a removed pupil''s finding stayed';
  END IF;
  IF (SELECT count(*) FROM "AbsenceWatchFindings" WHERE "studentId" = p1) <> 2 THEN RAISE EXCEPTION 'frånvarobevakning 305o: another pupil''s findings went'; END IF;

  -- The switch carries a date when it is on (a check the trigger always meets).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AbsenceWatchSettings"'::regclass AND conname = 'AbsenceWatchSettings_on_has_a_date') THEN
    RAISE EXCEPTION 'frånvarobevakning 305o: a switch can be on without a date';
  END IF;
END $$;
ROLLBACK;

-- 308o: which periods are due, to the day. The date the switch went on is the
-- trigger's, so the trigger is held off (session_replication_role) and the
-- owner writes it. Weeks run Monday to Sunday; a month is the last whole one.
BEGIN;
SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-franvarobevakning-school');
  got text;
BEGIN
  INSERT INTO "AbsenceWatchSettings" ("schoolId", enabled, "enabledOn", "mentorCadence", "rektorCadence", "kansliCadence", "guardianCadence")
  VALUES (school, true, '2026-09-10', 'WEEKLY', 'WEEKLY', 'MONTHLY', 'MONTHLY');
  -- Mentors and rektor weekly, kansli and guardians monthly. Kansli has no limit: nothing due for it.
  INSERT INTO "AbsenceWatchLimits" ("schoolId", "recipientGroup", kind, basis, percent, "windowDays") VALUES
    (school, 'MENTOR', 'SHARE', 'INVALID', 10, 14), (school, 'REKTOR', 'SHARE', 'INVALID', 10, 14), (school, 'GUARDIAN', 'SHARE', 'INVALID', 10, 14);

  -- Monday the 14th: the week of the 7th to the 13th, and September for nobody yet (August ended before the switch).
  PERFORM pg_temp.fbo_expect('Monday 09-14', (SELECT string_agg(recipient_group || ' ' || period_start || ' ' || period_end, '; ' ORDER BY recipient_group::text) FROM app.absence_watch_digest_due(school, '2026-09-14')),
    'MENTOR 2026-09-07 2026-09-13; REKTOR 2026-09-07 2026-09-13');
  -- Sunday the 13th: the week is not over, the last whole one ended the 6th, before the switch.
  PERFORM pg_temp.fbo_expect('Sunday 09-13', (SELECT count(*)::text FROM app.absence_watch_digest_due(school, '2026-09-13')), '0');
  -- Tuesday the 15th: still the same week's, until it is written.
  PERFORM pg_temp.fbo_expect('Tuesday 09-15', (SELECT string_agg(recipient_group || ' ' || period_end, '; ' ORDER BY recipient_group::text) FROM app.absence_watch_digest_due(school, '2026-09-15')),
    'MENTOR 2026-09-13; REKTOR 2026-09-13');
  INSERT INTO "AbsenceWatchDigests" ("schoolId", "recipientGroup", "periodStart", "periodEnd", recipients, pupils) VALUES (school, 'MENTOR', '2026-09-07', '2026-09-13', 1, 1);
  PERFORM pg_temp.fbo_expect('written', (SELECT string_agg(recipient_group::text, ';') FROM app.absence_watch_digest_due(school, '2026-09-15')), 'REKTOR');
  PERFORM pg_temp.fbo_expect('next Monday', (SELECT string_agg(recipient_group || ' ' || period_start || ' ' || period_end, '; ' ORDER BY recipient_group::text) FROM app.absence_watch_digest_due(school, '2026-09-21')),
    'MENTOR 2026-09-14 2026-09-20; REKTOR 2026-09-14 2026-09-20');
  -- The month: the first of October asks for September, for the guardians, and the middle of October for the same.
  PERFORM pg_temp.fbo_expect('1 Oct', (SELECT string_agg(recipient_group || ' ' || period_start || ' ' || period_end, '; ' ORDER BY recipient_group::text) FROM app.absence_watch_digest_due(school, '2026-10-01') WHERE recipient_group = 'GUARDIAN'),
    'GUARDIAN 2026-09-01 2026-09-30');
  PERFORM pg_temp.fbo_expect('15 Oct', (SELECT string_agg(recipient_group || ' ' || period_start || ' ' || period_end, '; ') FROM app.absence_watch_digest_due(school, '2026-10-15') WHERE recipient_group = 'GUARDIAN'),
    'GUARDIAN 2026-09-01 2026-09-30');
  -- The last day of the month asks for the month before: the month has not ended.
  PERFORM pg_temp.fbo_expect('30 Sep', (SELECT count(*)::text FROM app.absence_watch_digest_due(school, '2026-09-30') WHERE recipient_group = 'GUARDIAN'), '0');
  -- Kansli has no limit: never due, whatever the day.
  PERFORM pg_temp.fbo_expect('kansli', (SELECT count(*)::text FROM app.absence_watch_digest_due(school, '2026-10-15') WHERE recipient_group = 'KANSLI'), '0');
  -- A limit gives the group a digest.
  INSERT INTO "AbsenceWatchLimits" ("schoolId", "recipientGroup", kind, basis, "consecutiveDays") VALUES (school, 'KANSLI', 'CONSECUTIVE', 'ALL', 3);
  PERFORM pg_temp.fbo_expect('kansli with a limit', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2026-10-15') WHERE recipient_group = 'KANSLI'), '2026-09-01 2026-09-30');
  -- The switch on the 13th, a Sunday: the week of the 7th to the 13th ended that day and is due; on the 14th as well.
  UPDATE "AbsenceWatchSettings" SET "enabledOn" = '2026-09-13';
  DELETE FROM "AbsenceWatchDigests";
  PERFORM pg_temp.fbo_expect('switch on the Sunday', (SELECT count(*)::text FROM app.absence_watch_digest_due(school, '2026-09-14') WHERE recipient_group IN ('MENTOR', 'REKTOR')), '2');
  UPDATE "AbsenceWatchSettings" SET "enabledOn" = '2026-09-14';
  PERFORM pg_temp.fbo_expect('switch on the Monday', (SELECT count(*)::text FROM app.absence_watch_digest_due(school, '2026-09-14')), '0');
  PERFORM pg_temp.fbo_expect('switch on the Monday, a week on', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2026-09-21') WHERE recipient_group = 'MENTOR'), '2026-09-14 2026-09-20');
  -- A week over the new year, and the months over it and over a leap day.
  UPDATE "AbsenceWatchSettings" SET "enabledOn" = '2025-01-01', "guardianCadence" = 'MONTHLY';
  PERFORM pg_temp.fbo_expect('new year week', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2026-01-05') WHERE recipient_group = 'MENTOR'), '2025-12-29 2026-01-04');
  PERFORM pg_temp.fbo_expect('new year month', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2026-01-01') WHERE recipient_group = 'GUARDIAN'), '2025-12-01 2025-12-31');
  PERFORM pg_temp.fbo_expect('february', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2026-03-01') WHERE recipient_group = 'GUARDIAN'), '2026-02-01 2026-02-28');
  PERFORM pg_temp.fbo_expect('leap february', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2028-03-01') WHERE recipient_group = 'GUARDIAN'), '2028-02-01 2028-02-29');
  -- The weeks of the summer-time switches are seven calendar days all the same.
  PERFORM pg_temp.fbo_expect('spring week', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2026-03-30') WHERE recipient_group = 'MENTOR'), '2026-03-23 2026-03-29');
  PERFORM pg_temp.fbo_expect('fall week', (SELECT period_start || ' ' || period_end FROM app.absence_watch_digest_due(school, '2026-10-26') WHERE recipient_group = 'MENTOR'), '2026-10-19 2026-10-25');
  -- Off: nothing is due, and the school is not on the job's list.
  PERFORM pg_temp.fbo_expect('listed', (SELECT count(*)::text FROM app.absence_watch_schools() s WHERE s = school), '1');
  UPDATE "AbsenceWatchSettings" SET enabled = false;
  PERFORM pg_temp.fbo_expect('off', (SELECT count(*)::text FROM app.absence_watch_digest_due(school, '2026-10-15')), '0');
  PERFORM pg_temp.fbo_expect('not listed', (SELECT count(*)::text FROM app.absence_watch_schools() s WHERE s = school), '0');
END $$;
ROLLBACK;

-- 309o: gallring. The findings go with the attendance they are counted from:
-- under ATTENDANCE, by the day they were last seen, in the same batch.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-franvarobevakning-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-franvarobevakning-annan');
  admin uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'fb-full@example.invalid');
  p1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'fb-p1@example.invalid');
  p3 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'fb-p3@example.invalid');
  po uuid := (SELECT id FROM "Users" WHERE "schoolId" = other AND email = 'fb-annan-p@example.invalid');
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  run uuid;
  n integer;
  counts jsonb;
  tbls text[];
BEGIN
  -- Findings last seen at three ages, here and at the school with no decision.
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "clearedOn", "absentMinutes", "recordedMinutes") VALUES
    (school, p1, gen_random_uuid(), 'MENTOR', 'SHARE', 'ALL', 10, 14, today - 900, today - 890, today - 889, 60, 600),
    (school, p3, gen_random_uuid(), 'MENTOR', 'SHARE', 'ALL', 10, 14, today - 400, today - 395, today - 394, 60, 600),
    (school, p1, gen_random_uuid(), 'GUARDIAN', 'SHARE', 'ALL', 10, 14, today - 40, today - 30, NULL, 60, 600),
    (other, po, gen_random_uuid(), 'MENTOR', 'SHARE', 'ALL', 10, 14, today - 900, today - 890, today - 889, 60, 600);
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (school, 'ATTENDANCE', 'PURGE_AFTER', 12, 'AW 309', admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";

  -- What is due, as the one predicate answers it: the two old findings of this school and nothing of the other's.
  SELECT array_agg(DISTINCT d.tbl) INTO tbls FROM app.gallring_due(school, 'ATTENDANCE', today - 365, today) d;
  IF tbls IS DISTINCT FROM ARRAY['AbsenceWatchFindings'] THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: the kinds due are % (the school''s attendance was planted by no one here)', tbls;
  END IF;
  IF (SELECT count(*) FROM app.gallring_due(school, 'ATTENDANCE', today - 365, today) d WHERE d.tbl = 'AbsenceWatchFindings') <> 2 THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: not the two findings last seen before the cutoff are due';
  END IF;
  IF EXISTS (SELECT 1 FROM app.gallring_due(school, 'ABSENCE_REPORTS', today - 365, today) d WHERE d.tbl = 'AbsenceWatchFindings')
     OR EXISTS (SELECT 1 FROM app.gallring_due(school, 'NOTIFICATIONS', today - 365, today) d WHERE d.tbl = 'AbsenceWatchFindings') THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: the findings are due under another kind than ATTENDANCE';
  END IF;
  IF EXISTS (SELECT 1 FROM app.gallring_due(other, 'ATTENDANCE', today - 365, today) d WHERE d.tbl = 'AbsenceWatchFindings'
              AND d.id IN (SELECT id FROM "AbsenceWatchFindings" WHERE "schoolId" = school)) THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: a school''s findings are due under another school''s run';
  END IF;

  -- The night: the old ones go, the one seen thirty days ago stays, the other school's stay.
  run := app.gallring_begin(school, now());
  LOOP
    n := app.gallring_purge(run, 'ATTENDANCE', 1);
    EXIT WHEN n = 0;
  END LOOP;
  PERFORM app.gallring_finish(run, '{}', now());
  IF (SELECT count(*) FROM "AbsenceWatchFindings" WHERE "schoolId" = school) <> 1
     OR NOT EXISTS (SELECT 1 FROM "AbsenceWatchFindings" WHERE "schoolId" = school AND "recipientGroup" = 'GUARDIAN') THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: gallring left % findings of the school, not the one seen 30 days ago', (SELECT count(*) FROM "AbsenceWatchFindings" WHERE "schoolId" = school);
  END IF;
  IF (SELECT count(*) FROM "AbsenceWatchFindings" WHERE "schoolId" = other) <> 1 THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: a school with no decision lost its findings';
  END IF;
  SELECT g.counts INTO counts FROM "GallringRuns" g WHERE g.id = run;
  IF (counts ->> 'ATTENDANCE')::integer <> 2 THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: the run counts % rows under ATTENDANCE, not the two findings', counts ->> 'ATTENDANCE';
  END IF;

  -- The batch is shared with the attendance: with a budget of one the run is not complete until nothing is left.
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "clearedOn", "absentMinutes", "recordedMinutes") VALUES
    (school, p1, gen_random_uuid(), 'MENTOR', 'SHARE', 'ALL', 10, 14, today - 800, today - 790, today - 789, 60, 600),
    (school, p3, gen_random_uuid(), 'MENTOR', 'SHARE', 'ALL', 10, 14, today - 800, today - 790, today - 789, 60, 600);
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'ATTENDANCE', 1) <> 1 THEN RAISE EXCEPTION 'frånvarobevakning 309o: a batch of one took more or less than one finding'; END IF;
  IF (SELECT (complete ->> 'ATTENDANCE')::boolean FROM "GallringRuns" WHERE id = run) THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: a full batch said nothing was left';
  END IF;
  IF app.gallring_purge(run, 'ATTENDANCE', 1) <> 1 OR app.gallring_purge(run, 'ATTENDANCE', 1) <> 0 THEN
    RAISE EXCEPTION 'frånvarobevakning 309o: the second finding was not taken in the next batch';
  END IF;
  PERFORM app.gallring_finish(run, '{}', now());

  -- KEEP stops it at once.
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, reference, "decidedById", "decidedAt")
  VALUES (school, 'ATTENDANCE', 'KEEP', 'AW 309 keep', admin, now() - interval '1 hour');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, percent, "windowDays", "firstCrossedOn", "lastSeenOn", "clearedOn", "absentMinutes", "recordedMinutes")
  VALUES (school, p1, gen_random_uuid(), 'MENTOR', 'SHARE', 'ALL', 10, 14, today - 800, today - 790, today - 789, 60, 600);
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'ATTENDANCE', 100) <> 0 THEN RAISE EXCEPTION 'frånvarobevakning 309o: a school that keeps its attendance lost a finding'; END IF;
  PERFORM app.gallring_finish(run, '{}', now());
END $$;
ROLLBACK;

-- 306o: the mentor rule is the leave decision's, for every pupil of the school: the
-- list a digest is built from and the one question the policy asks give the same mentors.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-franvarobevakning-school');
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  pupil uuid;
  mine uuid[];
  theirs uuid[];
  seen integer := 0;
BEGIN
  FOR pupil IN SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'STUDENT' LOOP
    mine := ARRAY(SELECT mentor_id FROM app.absence_watch_mentees(school, today) WHERE student_id = pupil ORDER BY 1);
    theirs := ARRAY(SELECT DISTINCT m FROM app.leave_mentors(school, pupil, today, today) m ORDER BY 1);
    IF mine IS DISTINCT FROM theirs THEN
      RAISE EXCEPTION 'frånvarobevakning 306o: the mentors of % are % by the digest''s rule and % by the leave decision''s', pupil, mine, theirs;
    END IF;
    seen := seen + cardinality(mine);
  END LOOP;
  IF seen <> 4 THEN RAISE EXCEPTION 'frånvarobevakning 306o: % mentor links in the school, not the four of its active pupils', seen; END IF;
  -- A duty that has ended, or has not begun, mentors nobody; a duty of the other school's year is not this school's.
  UPDATE "TeacherDuties" SET "validTo" = today - 1 WHERE "schoolId" = school AND label = 'Mentor 7A';
  IF EXISTS (SELECT 1 FROM app.absence_watch_mentees(school, today) m JOIN "Users" u ON u.id = m.mentor_id WHERE u.email = 'fb-m1@example.invalid') THEN
    RAISE EXCEPTION 'frånvarobevakning 306o: a duty that ended yesterday still mentors';
  END IF;
  UPDATE "TeacherDuties" SET "validTo" = NULL, "validFrom" = today + 1 WHERE "schoolId" = school AND label = 'Mentor 7A';
  IF EXISTS (SELECT 1 FROM app.absence_watch_mentees(school, today) m JOIN "Users" u ON u.id = m.mentor_id WHERE u.email = 'fb-m1@example.invalid') THEN
    RAISE EXCEPTION 'frånvarobevakning 306o: a duty that begins tomorrow already mentors';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.absence_watch_mentees(school, today + 1) m JOIN "Users" u ON u.id = m.mentor_id WHERE u.email = 'fb-m1@example.invalid') THEN
    RAISE EXCEPTION 'frånvarobevakning 306o: a duty that begins tomorrow does not mentor tomorrow';
  END IF;
  -- The deactivated teacher who once mentored 7A is no mentor.
  IF EXISTS (SELECT 1 FROM app.absence_watch_mentees(school, today) m JOIN "Users" u ON u.id = m.mentor_id WHERE u.email = 'fb-t4@example.invalid') THEN
    RAISE EXCEPTION 'frånvarobevakning 306o: a deactivated teacher mentors';
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Sections 345-349 on the owner's side: Rapporteringsgrad (20270112090100).
--
-- What rls-policies.sql cannot ask: the tables' own constraints (no role
-- writes the days, the ledgers or the dates), the definition's edges that
-- only the owner may call, the reminders over a switch dated back, which weeks
-- are due, and gallring's reach over the days and the reminders.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.rgo_refuses(p_sql text, p_constraint text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'rapporteringsgrad: accepted: %', p_sql;
EXCEPTION WHEN check_violation OR unique_violation OR foreign_key_violation THEN
  IF position(p_constraint IN SQLERRM) = 0 THEN
    RAISE EXCEPTION 'rapporteringsgrad: % was refused, but not by %: %', p_sql, p_constraint, SQLERRM;
  END IF;
END $$;
CREATE FUNCTION pg_temp.rgo_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'rapporteringsgrad %: got\n%\nwanted\n%', p_label, p_got, p_want;
  END IF;
END $$;

-- A lesson of the school, as the policy side's rg_lesson plants it (the owner has no principal to name the school).
CREATE FUNCTION pg_temp.rgo_lesson(p_school uuid, p_day date, p_hour integer, p_teachers uuid[] DEFAULT '{}', p_marks text[] DEFAULT '{}',
                                   p_status "LessonStatus" DEFAULT 'SCHEDULED', p_group text DEFAULT 'RG7A', p_extra text[] DEFAULT '{}')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  l uuid;
  starts timestamptz := (p_day + make_time(p_hour, 0, 0)) AT TIME ZONE 'Europe/Stockholm';
  i integer;
  subj uuid := (SELECT id FROM "Subjects" WHERE "schoolId" = p_school AND code = 'RGSUBJ');
  grp uuid := (SELECT id FROM "StudentGroups" WHERE "schoolId" = p_school AND name = p_group);
  pupils uuid[] := ARRAY(SELECT id FROM "Users" WHERE "schoolId" = p_school AND role = 'STUDENT' ORDER BY email);
BEGIN
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES (p_school, subj, grp, p_day, starts, starts + interval '50 minutes', p_status, now()) RETURNING id INTO l;
  FOR i IN 1..coalesce(cardinality(p_teachers), 0) LOOP
    INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (p_school, l, p_teachers[i], 'LEAD');
  END LOOP;
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId")
  SELECT p_school, l, g."id" FROM "StudentGroups" g WHERE g."schoolId" = p_school AND g."name" = ANY (p_extra);
  FOR i IN 1..coalesce(cardinality(p_marks), 0) LOOP
    INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (p_school, l, pupils[i], p_marks[i]::"AttendanceStatus", now());
  END LOOP;
  RETURN l;
END $$;

-- What the reminders told, as 'xx count/limit', one per teacher, in the order of their addresses.
CREATE FUNCTION pg_temp.rgo_reminded(p_school uuid, p_today date) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(substr(r.email, 4, 2) || ' ' || (r.meta ->> 'count') || '/' || (r.meta ->> 'limitDays'), ', ' ORDER BY r.email), '')
    FROM app.reporting_remind(p_school, p_today) r
$$;

-- 345o: the tables' constraints, the keys, the indexes, the privileges and the functions.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-annan');
  t1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t1@example.invalid');
  t_other uuid := (SELECT id FROM "Users" WHERE "schoolId" = other AND email = 'rg-annan-t@example.invalid');
  lesson uuid := gen_random_uuid();
  leaving uuid;
  bad text;
  fk record;
BEGIN
  -- A day is a held lesson or more, and reported never exceeds held.
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (%L, %L, ''2026-01-05'', 0, 0)', school, t1), 'counts_are_counts');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (%L, %L, ''2026-01-05'', 3, 4)', school, t1), 'counts_are_counts');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (%L, %L, ''2026-01-05'', 3, -1)', school, t1), 'counts_are_counts');
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (school, t1, '2026-01-05', 3, 3), (school, t1, '2026-01-06', 1, 0);
  -- One row per teacher and day.
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (%L, %L, ''2026-01-05'', 1, 1)', school, t1), 'teacherId_schoolId_day_key');
  -- A teacher of another school is no teacher of this one's days, nor of its reminders.
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (%L, %L, ''2026-01-05'', 1, 1)', school, t_other), 'TeacherReportingDays_teacherId_schoolId_fkey');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (%L, %L, %L, ''2026-01-05'')', school, t_other, lesson), 'ReportingReminders_teacherId_schoolId_fkey');
  -- A lesson is reminded of once for a teacher, and another teacher is another reminder.
  INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (school, t1, lesson, '2026-01-05');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (%L, %L, %L, ''2026-01-06'')', school, t1, lesson), 'ReportingReminders_lesson_teacher_key');
  -- The week's ledger: ordered, with counts that are counts, one row per school and week end.
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported) VALUES (%L, ''2026-01-12'', ''2026-01-11'', 1, 1, 1, 1)', school), 'period_is_ordered');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported) VALUES (%L, ''2026-01-05'', ''2026-01-11'', 1, 1, 3, 4)', school), 'counts_are_counts');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported) VALUES (%L, ''2026-01-05'', ''2026-01-11'', -1, 1, 3, 3)', school), 'counts_are_counts');
  INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported) VALUES (school, '2026-01-05', '2026-01-11', 1, 1, 3, 3);
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported) VALUES (%L, ''2026-01-05'', ''2026-01-11'', 1, 1, 3, 3)', school), 'ReportingDigests_pkey');

  -- The settings: a switch that is on has a date, which the trigger writes even for the owner, and the
  -- limit has its range. With the trigger held off an on-switch without a date is the table's refusal.
  DELETE FROM "ReportingSettings" WHERE "schoolId" = school;
  INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "rektorDigest") VALUES (school, true, true);
  IF (SELECT "teacherRemindersOn" FROM "ReportingSettings" WHERE "schoolId" = school) IS DISTINCT FROM (now() AT TIME ZONE 'Europe/Stockholm')::date
     OR (SELECT "rektorDigestOn" FROM "ReportingSettings" WHERE "schoolId" = school) IS DISTINCT FROM (now() AT TIME ZONE 'Europe/Stockholm')::date THEN
    RAISE EXCEPTION 'rapporteringsgrad 345o: a row inserted with both on was not dated at once';
  END IF;
  DELETE FROM "ReportingSettings" WHERE "schoolId" = school;
  SET LOCAL session_replication_role = replica;
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders") VALUES (%L, true)', school), 'on_has_a_date');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingSettings" ("schoolId", "rektorDigest") VALUES (%L, true)', school), 'on_has_a_date');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingSettings" ("schoolId", "openAfterDays") VALUES (%L, 0)', school), 'open_after_days_is_sane');
  PERFORM pg_temp.rgo_refuses(format('INSERT INTO "ReportingSettings" ("schoolId", "openAfterDays") VALUES (%L, 31)', school), 'open_after_days_is_sane');
  SET LOCAL session_replication_role = origin;

  -- Removing a person takes their days and their reminders with them: the keys' indexes serve the cascade.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (school, 'rg-leaving@example.invalid', 'Rapportering', 'Lämnar', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO leaving;
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (school, leaving, '2026-01-05', 2, 1);
  INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (school, leaving, gen_random_uuid(), '2026-01-05');
  DELETE FROM "Users" WHERE id = leaving;
  IF EXISTS (SELECT 1 FROM "TeacherReportingDays" WHERE "teacherId" = leaving) OR EXISTS (SELECT 1 FROM "ReportingReminders" WHERE "teacherId" = leaving) THEN
    RAISE EXCEPTION 'rapporteringsgrad 345o: a removed person left a day or a reminder';
  END IF;

  -- Every foreign key of the three tables has an index that starts with its columns (the FK index audit).
  FOR fk IN
    SELECT c.conname, c.conrelid::regclass::text AS tbl
      FROM pg_constraint c
     WHERE c.contype = 'f' AND c.conrelid::regclass::text IN ('"TeacherReportingDays"', '"ReportingReminders"', '"ReportingDigests"', '"ReportingSettings"')
       AND NOT EXISTS (
             SELECT 1 FROM pg_index i
              WHERE i.indrelid = c.conrelid AND i.indisvalid
                AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey)
  LOOP
    RAISE EXCEPTION 'rapporteringsgrad 345o: % on % has no index that starts with its columns', fk.conname, fk.tbl;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
              WHERE c.relname IN ('TeacherReportingDays', 'ReportingReminders', 'ReportingDigests', 'ReportingSettings') AND NOT i.indisvalid) THEN
    RAISE EXCEPTION 'rapporteringsgrad 345o: an index is invalid';
  END IF;

  -- Row security is on for all four, and the settings keep their trigger.
  SELECT string_agg(c.relname, ', ') INTO bad FROM pg_class c
   WHERE c.relname IN ('TeacherReportingDays', 'ReportingReminders', 'ReportingDigests', 'ReportingSettings') AND NOT c.relrowsecurity;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'rapporteringsgrad 345o: row security is off for %', bad; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ReportingSettings_stamp' AND tgrelid = '"ReportingSettings"'::regclass AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'rapporteringsgrad 345o: the settings'' trigger is missing or off';
  END IF;

  -- The definers pin their search path, and the definition is not a definer at all (it runs as its caller, the owner).
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO bad FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'app' AND p.proname LIKE 'reporting\_%' AND p.proname <> 'reporting_lessons'
     AND (NOT p.prosecdef OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'rapporteringsgrad 345o: not a definer with a pinned search path: %', bad; END IF;
  IF (SELECT prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = 'reporting_lessons') THEN
    RAISE EXCEPTION 'rapporteringsgrad 345o: the definition is a definer, and so hands its rows to whoever may run it';
  END IF;

  -- PostgreSQL 17's MAINTAIN (REINDEX, CLUSTER, VACUUM, LOCK): the owner's alone.
  IF current_setting('server_version_num')::int >= 170000 THEN
    SELECT string_agg(r.rolname || ' on ' || t.t, ', ') INTO bad
      FROM pg_roles r, (VALUES ('TeacherReportingDays'), ('ReportingReminders'), ('ReportingDigests'), ('ReportingSettings')) t(t)
     WHERE r.rolname IN ('authenticated', 'app_authenticated', 'service_role', 'anon')
       AND has_table_privilege(r.rolname, format('public.%I', t.t), 'MAINTAIN');
    IF bad IS NOT NULL THEN RAISE EXCEPTION 'rapporteringsgrad 345o: MAINTAIN is held by %', bad; END IF;
  END IF;
END $$;
ROLLBACK;

-- 346o: the definition's edges that only the owner may ask.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-annan');
  admin uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-full@example.invalid');
  t1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t1@example.invalid');
  t2 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t2@example.invalid');
  t_other uuid := (SELECT id FROM "Users" WHERE "schoolId" = other AND email = 'rg-annan-t@example.invalid');
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  l uuid;
  starts timestamptz;
  cutoff date;
  n integer;
  got text;
BEGIN
  -- A lesson counts when it has ended: at its end, not a second before.
  l := pg_temp.rgo_lesson(school, '2026-09-15', 8, ARRAY[t1]);
  starts := ('2026-09-15 08:00')::timestamp AT TIME ZONE 'Europe/Stockholm';
  PERFORM pg_temp.rgo_expect('346o not ended', (SELECT count(*)::text FROM app.reporting_lessons(school, '2026-09-15', '2026-09-15', starts + interval '49 minutes 59 seconds')), '0');
  PERFORM pg_temp.rgo_expect('346o ended', (SELECT count(*)::text FROM app.reporting_lessons(school, '2026-09-15', '2026-09-15', starts + interval '50 minutes')), '1');
  PERFORM pg_temp.rgo_expect('346o not on the day', (SELECT count(*)::text FROM app.reporting_lessons(school, '2026-09-16', '2026-09-30', now())), '0');
  PERFORM pg_temp.rgo_expect('346o the other school', (SELECT count(*)::text FROM app.reporting_lessons(other, '2026-09-15', '2026-09-15', now())), '0');
  PERFORM pg_temp.rgo_expect('346o what a row says', (SELECT reported::text FROM app.reporting_lessons(school, '2026-09-15', '2026-09-15', now())), 'false');

  -- (A teacher of another school on a lesson of this one, and a row filed under another school's id for a teacher
  -- of this school, were once planted here to prove that the lesson's own school decides; the keys to the lesson
  -- and to the teacher are composite since 20270115090000, the database refuses both rows, and section 330 proves it.)
  PERFORM pg_temp.rgo_expect('346o the lesson', (SELECT string_agg(teacher_id::text, ',' ORDER BY teacher_id) FROM app.reporting_lessons(school, '2026-09-15', '2026-09-15', now())), t1::text);
  PERFORM app.reporting_compute(school, '2026-09-30');
  PERFORM pg_temp.rgo_expect('346o the days', (SELECT string_agg(day || ' ' || reported || '/' || held, ', ') FROM "TeacherReportingDays" WHERE "schoolId" = school), '2026-09-15 0/1');

  -- The window is 90 days up to and including the day asked for: a day inside it with no lesson is removed,
  -- one before it is final and stays as it was.
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES
    (school, t2, '2026-07-02', 5, 5), (school, t2, '2026-07-03', 5, 5);
  PERFORM pg_temp.rgo_expect('346o window', (SELECT written || '/' || removed FROM app.reporting_compute(school, '2026-09-30')), '0/1');
  PERFORM pg_temp.rgo_expect('346o final', (SELECT string_agg(day::text, ',' ORDER BY day) FROM "TeacherReportingDays" WHERE "teacherId" = t2), '2026-07-02');

  -- A school that purges attendance: the count leaves the days before the cutoff of the shortest period it has
  -- chosen as they are, whatever the lessons of those days look like now, and counts the days from the cutoff
  -- on. Without a decision it counts them all again.
  cutoff := (today - interval '2 months')::date;
  -- The days below are read and written for this school only: the other school's fixture holds a day (2026-09-15, rls-fixtures.sql), which
  -- cutoff - 10 meets on 2026-11-25.
  DELETE FROM "TeacherReportingDays" WHERE "schoolId" = school;
  DELETE FROM "CalendarLessons" WHERE "schoolId" = school AND date >= '2026-09-01';
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (school, t1, cutoff - 10, 1, 1);
  PERFORM pg_temp.rgo_lesson(school, cutoff - 10, 8, ARRAY[t1]);       -- its register is long gone
  PERFORM pg_temp.rgo_lesson(school, cutoff + 1, 8, ARRAY[t1]);        -- inside what is kept
  PERFORM pg_temp.rgo_expect('346o without a decision', (SELECT written || '/' || removed FROM app.reporting_compute(school, today - 1)), '2/0');
  PERFORM pg_temp.rgo_expect('346o without a decision, the old day', (SELECT reported || '/' || held FROM "TeacherReportingDays" WHERE "schoolId" = school AND day = cutoff - 10), '0/1');
  UPDATE "TeacherReportingDays" SET held = 1, reported = 1 WHERE "schoolId" = school AND day = cutoff - 10;
  DELETE FROM "TeacherReportingDays" WHERE "schoolId" = school AND day = cutoff + 1;
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (school, 'ATTENDANCE', 'PURGE_AFTER', 2, 'RG 346', admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  PERFORM pg_temp.rgo_expect('346o with a decision', (SELECT written || '/' || removed FROM app.reporting_compute(school, today - 1)), '1/0');
  PERFORM pg_temp.rgo_expect('346o with a decision, the old day', (SELECT reported || '/' || held FROM "TeacherReportingDays" WHERE "schoolId" = school AND day = cutoff - 10), '1/1');
  PERFORM pg_temp.rgo_expect('346o with a decision, the kept day', (SELECT reported || '/' || held FROM "TeacherReportingDays" WHERE "schoolId" = school AND day = cutoff + 1), '0/1');
  -- A day inside the window with no lesson is still removed under the decision.
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (school, t2, cutoff + 5, 2, 2);
  PERFORM pg_temp.rgo_expect('346o with a decision, a day with no lesson', (SELECT written || '/' || removed FROM app.reporting_compute(school, today - 1)), '0/1');
  -- A decision to keep afterwards does not give the marks back: the days before the cutoff stay as they were.
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, reference, "decidedById", "decidedAt")
  VALUES (school, 'ATTENDANCE', 'KEEP', 'RG 346 keep', admin, now() - interval '1 hour');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  PERFORM pg_temp.rgo_expect('346o keep', (SELECT written || '/' || removed FROM app.reporting_compute(school, today - 1)), '0/0');
END $$;
ROLLBACK;

-- 346o, the class as it was. The class history (StudentEnrollments) says who sat in a class on a lesson's day,
-- as the segment [validFrom, validTo) that holds the date, so a lesson of a class that is empty today still has a
-- roster when pupils sat in it then, to the day. The läsårsaktivering moves every pupil to next year's class
-- (Users.studentGroupId) and empties last year's, and a lesson that nobody could mark must not be taken out of
-- days that were already counted because of it. The history is written by a trigger and guarded against every other
-- writer, so the rows are planted with the triggers held off (session_replication_role), and so is the pupils' move.
BEGIN;
SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school');
  yr uuid := (SELECT id FROM "AcademicYears" WHERE "schoolId" = school);
  t1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t1@example.invalid');
  p1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-p1@example.invalid');
  p2 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-p2@example.invalid');
  gb uuid := (SELECT id FROM "StudentGroups" WHERE "schoolId" = school AND name = 'RG7B');
  n integer;
BEGIN
  -- RG7B has nobody today; p1 sat in it from the 17th of August up to, not including, the 20th of September.
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom", "validTo")
  VALUES (school, p1, yr, gb, 7, '2026-08-17', '2026-09-20');
  PERFORM pg_temp.rgo_lesson(school, '2026-08-14', 8, ARRAY[t1], '{}', 'SCHEDULED', 'RG7B');           -- the Friday before: nobody sat there
  PERFORM pg_temp.rgo_lesson(school, '2026-08-17', 8, ARRAY[t1], '{}', 'SCHEDULED', 'RG7B');           -- the first day: they did
  PERFORM pg_temp.rgo_lesson(school, '2026-09-19', 8, ARRAY[t1], '{}', 'SCHEDULED', 'RG7B');           -- the last day: they did
  PERFORM pg_temp.rgo_lesson(school, '2026-09-20', 8, ARRAY[t1], '{}', 'SCHEDULED', 'RG7B');           -- the day the segment ends: not inside it
  PERFORM pg_temp.rgo_expect('346o the class as it was', (SELECT string_agg(day::text, ',' ORDER BY day) FROM app.reporting_lessons(school, '2026-08-01', '2026-09-30', now())), '2026-08-17,2026-09-19');
  -- A class joined to a lesson of another class counts as it was too.
  PERFORM pg_temp.rgo_lesson(school, '2026-09-01', 9, ARRAY[t1], '{}', 'SCHEDULED', 'RG7C', ARRAY['RG7B']);   -- inside
  PERFORM pg_temp.rgo_lesson(school, '2026-09-21', 9, ARRAY[t1], '{}', 'SCHEDULED', 'RG7C', ARRAY['RG7B']);   -- after
  PERFORM pg_temp.rgo_expect('346o a joined class as it was', (SELECT string_agg(day::text, ',' ORDER BY day) FROM app.reporting_lessons(school, '2026-08-01', '2026-09-30', now())), '2026-08-17,2026-09-01,2026-09-19');
  SELECT count(*) INTO n FROM "StudentEnrollments" WHERE "schoolId" = school AND "studentGroupId" = gb;
  IF n <> 1 THEN RAISE EXCEPTION 'rapporteringsgrad 346o: the fixture history of the class is % rows, not 1', n; END IF;
END $$;
ROLLBACK;

-- 346o, the läsårsaktivering: stored days stand still. RG7A's pupils sat in it for the whole year; the activation
-- moves them to a class of the next year and closes their segment at the year's end. The lessons of RG7A, the
-- unregistered one too, are counted as before, and the night writes nothing.
BEGIN;
SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school');
  yr uuid := (SELECT id FROM "AcademicYears" WHERE "schoolId" = school);
  t1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t1@example.invalid');
  gb uuid := (SELECT id FROM "StudentGroups" WHERE "schoolId" = school AND name = 'RG7B');
  ga uuid := (SELECT id FROM "StudentGroups" WHERE "schoolId" = school AND name = 'RG7A');
BEGIN
  -- The pupils' open segments begin on the day the fixtures were made; the year's pupils were there from its start.
  UPDATE "StudentEnrollments" SET "validFrom" = '2026-01-01'
   WHERE "schoolId" = school AND "studentGroupId" = ga AND "validTo" IS NULL;
  PERFORM pg_temp.rgo_lesson(school, '2026-09-15', 8, ARRAY[t1], ARRAY['PRESENT', 'PRESENT']);
  PERFORM pg_temp.rgo_lesson(school, '2026-09-15', 9, ARRAY[t1]);
  PERFORM pg_temp.rgo_lesson(school, '2026-09-16', 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_expect('346o before the activation', (SELECT written || '/' || held || '/' || reported FROM app.reporting_compute(school, '2026-09-30')), '2/3/1');

  -- The activation, as the service does it: the pupils move, and the history follows in the same statements.
  UPDATE "StudentEnrollments" SET "validTo" = '2027-01-01' WHERE "schoolId" = school AND "studentGroupId" = ga AND "validTo" IS NULL;
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom")
  SELECT school, u."id", yr, gb, 8, '2027-01-01' FROM "Users" u WHERE u."schoolId" = school AND u."studentGroupId" = ga;
  UPDATE "Users" SET "studentGroupId" = gb WHERE "schoolId" = school AND "studentGroupId" = ga;
  IF EXISTS (SELECT 1 FROM "Users" WHERE "schoolId" = school AND "studentGroupId" = ga) THEN
    RAISE EXCEPTION 'rapporteringsgrad 346o: the old class still has pupils, so the activation was not simulated';
  END IF;
  PERFORM pg_temp.rgo_expect('346o after the activation', (SELECT written || '/' || removed || '/' || held || '/' || reported FROM app.reporting_compute(school, '2026-09-30')), '0/0/3/1');

  -- Without the history the unregistered lessons would have gone with the pupils: the stored day moves.
  DELETE FROM "StudentEnrollments" WHERE "schoolId" = school AND "studentGroupId" = ga;
  PERFORM pg_temp.rgo_expect('346o without the history', (SELECT written || '/' || removed || '/' || held || '/' || reported FROM app.reporting_compute(school, '2026-09-30')), '1/1/1/1');
END $$;
ROLLBACK;

-- 348o: the reminders over a switch dated back, to the day. The date the switch went on is the trigger's, so
-- the trigger is held off (session_replication_role) and the owner writes it. A lesson is open past the limit
-- when its day is the limit's number of days back or more; the school's day is what is passed in.
BEGIN;
SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school');
  t1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t1@example.invalid');
  t2 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t2@example.invalid');
  t3 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t3@example.invalid');
  t4 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t4@example.invalid');
  got text;
BEGIN
  INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "teacherRemindersOn", "rektorDigest", "rektorDigestOn", "openAfterDays")
  VALUES (school, true, '2026-09-01', true, '2026-09-10', 2);
  PERFORM pg_temp.rgo_lesson(school, '2026-09-14', 8, ARRAY[t1]);                          -- Monday, open
  PERFORM pg_temp.rgo_lesson(school, '2026-09-15', 8, ARRAY[t1]);                          -- Tuesday, open
  PERFORM pg_temp.rgo_lesson(school, '2026-09-16', 8, ARRAY[t1], ARRAY['PRESENT']);        -- Wednesday, saved
  PERFORM pg_temp.rgo_lesson(school, '2026-09-15', 9, ARRAY[t2]);                          -- Tuesday, T2's
  PERFORM pg_temp.rgo_lesson(school, '2026-08-20', 8, ARRAY[t1]);                          -- before the switch went on
  PERFORM pg_temp.rgo_lesson(school, '2026-09-14', 9, ARRAY[t4]);                          -- a teacher who has left
  PERFORM pg_temp.rgo_lesson(school, '2026-09-15', 10, ARRAY[t1], ARRAY[]::text[], 'CANCELLED');
  PERFORM pg_temp.rgo_lesson(school, '2026-09-15', 11, ARRAY[t3]);                         -- T3 is away
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "updatedAt")
  VALUES (school, t3, ('2026-09-15 07:00')::timestamp AT TIME ZONE 'Europe/Stockholm', ('2026-09-15 17:00')::timestamp AT TIME ZONE 'Europe/Stockholm', now());
  PERFORM pg_temp.rgo_lesson(school, '2026-09-17', 8, ARRAY[t1]);                          -- Thursday, open

  -- The weekend: nothing, whatever is open.
  PERFORM pg_temp.rgo_expect('348o Saturday', pg_temp.rgo_reminded(school, '2026-09-19'), '');
  PERFORM pg_temp.rgo_expect('348o Sunday', pg_temp.rgo_reminded(school, '2026-09-20'), '');
  -- Friday 18: lessons up to Wednesday are past the limit of two days. T1 has two (the Monday and the Tuesday),
  -- T2 one; the one before the switch, the cancelled one, the absent teacher's, the departed teacher's and the
  -- saved one are not reminded of, and Thursday's is within the limit.
  PERFORM pg_temp.rgo_expect('348o Friday', pg_temp.rgo_reminded(school, '2026-09-18'), 't1 2/2, t2 1/2');
  IF (SELECT count(*) FROM "ReportingReminders" WHERE "schoolId" = school) <> 3 THEN RAISE EXCEPTION 'rapporteringsgrad 348o: the ledger has % rows, not 3', (SELECT count(*) FROM "ReportingReminders" WHERE "schoolId" = school); END IF;
  IF (SELECT count(*) FROM "Notifications" WHERE "schoolId" = school AND type = 'LESSON_REPORT_REMINDER') <> 2 THEN RAISE EXCEPTION 'rapporteringsgrad 348o: not two notices written'; END IF;
  IF EXISTS (SELECT 1 FROM "Notifications" WHERE "schoolId" = school AND type = 'LESSON_REPORT_REMINDER' AND meta::text ~* '(Rapportering|rg-|@|2026-)') THEN
    RAISE EXCEPTION 'rapporteringsgrad 348o: a reminder names a subject, a class, a person or a day';
  END IF;
  -- Told once: the same day again, and the next, say nothing of them.
  PERFORM pg_temp.rgo_expect('348o again', pg_temp.rgo_reminded(school, '2026-09-18'), '');
  -- Monday 21: Thursday's lesson is past the limit now, and only it.
  PERFORM pg_temp.rgo_expect('348o Monday', pg_temp.rgo_reminded(school, '2026-09-21'), 't1 1/2');
  -- A register saved after the reminder changes nothing; one saved before it spares the reminder.
  PERFORM pg_temp.rgo_lesson(school, '2026-09-18', 8, ARRAY[t1], ARRAY['PRESENT']);
  PERFORM pg_temp.rgo_lesson(school, '2026-09-18', 9, ARRAY[t1]);
  PERFORM pg_temp.rgo_expect('348o Tuesday', pg_temp.rgo_reminded(school, '2026-09-22'), 't1 1/2');
  -- On the limit to the day: a lesson on Monday 21 is within two days on Tuesday 22, past them on Wednesday 23.
  PERFORM pg_temp.rgo_lesson(school, '2026-09-21', 8, ARRAY[t2]);
  PERFORM pg_temp.rgo_expect('348o not yet', pg_temp.rgo_reminded(school, '2026-09-22'), '');
  PERFORM pg_temp.rgo_expect('348o on the limit', pg_temp.rgo_reminded(school, '2026-09-23'), 't2 1/2');
  -- The limit is the school's: five days, and a lesson of the 21st waits until the 26th, a Saturday, and so the 28th.
  UPDATE "ReportingSettings" SET "openAfterDays" = 5;
  PERFORM pg_temp.rgo_lesson(school, '2026-09-22', 8, ARRAY[t2]);
  PERFORM pg_temp.rgo_expect('348o five days, short', pg_temp.rgo_reminded(school, '2026-09-25'), '');
  PERFORM pg_temp.rgo_expect('348o five days, the Saturday', pg_temp.rgo_reminded(school, '2026-09-26'), '');
  PERFORM pg_temp.rgo_expect('348o five days, the Monday', pg_temp.rgo_reminded(school, '2026-09-28'), 't2 1/5');
  UPDATE "ReportingSettings" SET "openAfterDays" = 2;
  -- The ledger keeps a lesson for 60 days: older rows are cleared, and the rest are left.
  INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES
    (school, t1, gen_random_uuid(), '2026-07-20'), (school, t1, gen_random_uuid(), '2026-07-26');
  PERFORM pg_temp.rgo_reminded(school, '2026-09-24');
  got := (SELECT string_agg("lessonDate"::text, ',' ORDER BY "lessonDate") FROM "ReportingReminders" WHERE "lessonDate" < '2026-08-01');
  PERFORM pg_temp.rgo_expect('348o the ledger is cleared', got, '2026-07-26');
  -- Thirty days back and no further: a lesson that stood open longer is let go of, not reminded of in a month.
  DELETE FROM "ReportingReminders" WHERE "schoolId" = school;
  DELETE FROM "Notifications" WHERE "schoolId" = school;
  PERFORM pg_temp.rgo_lesson(school, '2026-10-30', 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_expect('348o a month on', pg_temp.rgo_reminded(school, '2026-11-02'), 't1 1/2');
  -- The switch's own day is the first day reminded of, and the day before it is not.
  DELETE FROM "ReportingReminders" WHERE "schoolId" = school;
  UPDATE "ReportingSettings" SET "teacherRemindersOn" = '2026-09-15';
  PERFORM pg_temp.rgo_expect('348o dated the 15th', pg_temp.rgo_reminded(school, '2026-09-18'), 't1 1/2, t2 1/2');
  DELETE FROM "ReportingReminders" WHERE "schoolId" = school;
  UPDATE "ReportingSettings" SET "teacherRemindersOn" = '2026-09-16';
  PERFORM pg_temp.rgo_expect('348o dated the 16th', pg_temp.rgo_reminded(school, '2026-09-18'), '');
  -- Switched off: nothing, and nothing is written.
  DELETE FROM "ReportingReminders" WHERE "schoolId" = school;
  UPDATE "ReportingSettings" SET "teacherRemindersOn" = '2026-09-01', "teacherReminders" = false;
  PERFORM pg_temp.rgo_expect('348o off', pg_temp.rgo_reminded(school, '2026-09-18'), '');
  IF EXISTS (SELECT 1 FROM "ReportingReminders" WHERE "schoolId" = school) THEN RAISE EXCEPTION 'rapporteringsgrad 348o: a switch that is off wrote a ledger row'; END IF;
  UPDATE "ReportingSettings" SET "teacherReminders" = true;

  -- The switch back over the end of summer time (Sunday 25 October): the limit counts calendar days, so
  -- Friday's lesson is past three days on Monday and Thursday's lesson is too, whatever the Sunday's 25 hours.
  DELETE FROM "ReportingReminders" WHERE "schoolId" = school;
  DELETE FROM "CalendarLessons" WHERE "schoolId" = school AND date >= '2026-09-01';
  UPDATE "ReportingSettings" SET "openAfterDays" = 3, "teacherRemindersOn" = '2026-10-01';
  PERFORM pg_temp.rgo_lesson(school, '2026-10-22', 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_lesson(school, '2026-10-23', 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_lesson(school, '2026-10-24', 8, ARRAY[t2]);
  PERFORM pg_temp.rgo_expect('348o autumn Sunday', pg_temp.rgo_reminded(school, '2026-10-25'), '');
  PERFORM pg_temp.rgo_expect('348o autumn Monday', pg_temp.rgo_reminded(school, '2026-10-26'), 't1 2/3');
  PERFORM pg_temp.rgo_expect('348o autumn Tuesday', pg_temp.rgo_reminded(school, '2026-10-27'), 't2 1/3');
  -- And over the switch to summer time (Sunday 29 March): Thursday and Friday before it, Monday after.
  DELETE FROM "ReportingReminders" WHERE "schoolId" = school;
  DELETE FROM "CalendarLessons" WHERE "schoolId" = school AND date >= '2026-03-01' AND date < '2026-04-30';
  UPDATE "ReportingSettings" SET "teacherRemindersOn" = '2026-03-01';
  PERFORM pg_temp.rgo_lesson(school, '2026-03-26', 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_lesson(school, '2026-03-27', 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_expect('348o spring Monday', pg_temp.rgo_reminded(school, '2026-03-30'), 't1 2/3');

  -- Which weeks are due, to the day. Weeks run Monday to Sunday.
  DELETE FROM "ReportingDigests" WHERE "schoolId" = school;
  PERFORM pg_temp.rgo_expect('348o Monday 09-14', (SELECT period_start || ' ' || period_end FROM app.reporting_digest_due(school, '2026-09-14')), '2026-09-07 2026-09-13');
  PERFORM pg_temp.rgo_expect('348o Sunday 09-13', (SELECT count(*)::text FROM app.reporting_digest_due(school, '2026-09-13')), '0');
  PERFORM pg_temp.rgo_expect('348o Tuesday 09-15', (SELECT period_end::text FROM app.reporting_digest_due(school, '2026-09-15')), '2026-09-13');
  INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported) VALUES (school, '2026-09-07', '2026-09-13', 1, 1, 3, 3);
  PERFORM pg_temp.rgo_expect('348o written', (SELECT count(*)::text FROM app.reporting_digest_due(school, '2026-09-15')), '0');
  PERFORM pg_temp.rgo_expect('348o next Monday', (SELECT period_start || ' ' || period_end FROM app.reporting_digest_due(school, '2026-09-21')), '2026-09-14 2026-09-20');
  -- The switch on a Sunday: the week that ended that day is due on the Monday; on the Monday, the one after.
  DELETE FROM "ReportingDigests" WHERE "schoolId" = school;
  UPDATE "ReportingSettings" SET "rektorDigestOn" = '2026-09-13';
  PERFORM pg_temp.rgo_expect('348o switch on the Sunday', (SELECT count(*)::text FROM app.reporting_digest_due(school, '2026-09-14')), '1');
  UPDATE "ReportingSettings" SET "rektorDigestOn" = '2026-09-14';
  PERFORM pg_temp.rgo_expect('348o switch on the Monday', (SELECT count(*)::text FROM app.reporting_digest_due(school, '2026-09-14')), '0');
  PERFORM pg_temp.rgo_expect('348o switch on the Monday, a week on', (SELECT period_start || ' ' || period_end FROM app.reporting_digest_due(school, '2026-09-21')), '2026-09-14 2026-09-20');
  -- A week over the new year, and the weeks of the summer-time switches are seven calendar days all the same.
  UPDATE "ReportingSettings" SET "rektorDigestOn" = '2025-01-01';
  PERFORM pg_temp.rgo_expect('348o new year', (SELECT period_start || ' ' || period_end FROM app.reporting_digest_due(school, '2026-01-05')), '2025-12-29 2026-01-04');
  PERFORM pg_temp.rgo_expect('348o spring week', (SELECT period_start || ' ' || period_end FROM app.reporting_digest_due(school, '2026-03-30')), '2026-03-23 2026-03-29');
  PERFORM pg_temp.rgo_expect('348o fall week', (SELECT period_start || ' ' || period_end FROM app.reporting_digest_due(school, '2026-10-26')), '2026-10-19 2026-10-25');
  -- Off: nothing is due.
  UPDATE "ReportingSettings" SET "rektorDigest" = false;
  PERFORM pg_temp.rgo_expect('348o off', (SELECT count(*)::text FROM app.reporting_digest_due(school, '2026-10-26')), '0');
  -- The job asks for every school with a lesson in the last 90 days, switches or not.
  DELETE FROM "CalendarLessons" WHERE "schoolId" = school;
  PERFORM pg_temp.rgo_expect('348o not listed without a lesson', (SELECT count(*)::text FROM app.reporting_schools() s WHERE s = school), '0');
  PERFORM pg_temp.rgo_lesson(school, (now() AT TIME ZONE 'Europe/Stockholm')::date - 91, 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_expect('348o not listed with a lesson 91 days back', (SELECT count(*)::text FROM app.reporting_schools() s WHERE s = school), '0');
  PERFORM pg_temp.rgo_lesson(school, (now() AT TIME ZONE 'Europe/Stockholm')::date - 90, 8, ARRAY[t1]);
  PERFORM pg_temp.rgo_expect('348o listed with a lesson 90 days back', (SELECT count(*)::text FROM app.reporting_schools() s WHERE s = school), '1');
END $$;
ROLLBACK;

-- 348o, the weekly notice: only for a whole week that is over, Monday to Sunday in the school's dates. The
-- ledger's row for a week stops the real notice of it, so a week to come, a stretch that is no week, and a
-- school that is not there are refused, and write nothing.
BEGIN;
CREATE FUNCTION pg_temp.rgo_digest_state(p_school uuid, p_start date, p_end date) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.reporting_digest(p_school, p_start, p_end);
  RETURN 'accepted';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $$;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school');
  monday date := (now() AT TIME ZONE 'Europe/Stockholm')::date - (extract(isodow FROM (now() AT TIME ZONE 'Europe/Stockholm')::date)::integer - 1);
  zone text;
  sunday date;
BEGIN
  INSERT INTO "ReportingSettings" ("schoolId", "rektorDigest") VALUES (school, true);
  PERFORM pg_temp.rgo_expect('348o this week', pg_temp.rgo_digest_state(school, monday, monday + 6), 'RR400');
  PERFORM pg_temp.rgo_expect('348o next week', pg_temp.rgo_digest_state(school, monday + 7, monday + 13), 'RR400');
  PERFORM pg_temp.rgo_expect('348o a Tuesday to a Monday', pg_temp.rgo_digest_state(school, monday - 6, monday), 'RR400');
  PERFORM pg_temp.rgo_expect('348o eight days', pg_temp.rgo_digest_state(school, monday - 14, monday - 7), 'RR400');
  PERFORM pg_temp.rgo_expect('348o six days', pg_temp.rgo_digest_state(school, monday - 14, monday - 9), 'RR400');
  PERFORM pg_temp.rgo_expect('348o the end before the start', pg_temp.rgo_digest_state(school, monday - 7, monday - 14), 'RR400');
  PERFORM pg_temp.rgo_expect('348o no start', pg_temp.rgo_digest_state(school, NULL, monday - 1), 'RR400');
  PERFORM pg_temp.rgo_expect('348o no end', pg_temp.rgo_digest_state(school, monday - 7, NULL), 'RR400');
  PERFORM pg_temp.rgo_expect('348o no such school', pg_temp.rgo_digest_state(gen_random_uuid(), monday - 7, monday - 1), 'RR404');
  -- On a Sunday the week that ends today is not over yet, and the day before is. The clock is the database's own,
  -- so a school's timezone finds the Sunday: one of these zones has one whenever it is a Saturday, Sunday or
  -- Monday somewhere in the world (the other days of the week cannot reach the edge, and then nothing is asked).
  FOR zone IN SELECT unnest(ARRAY['Etc/GMT+12', 'Europe/Stockholm', 'Pacific/Kiritimati']) LOOP
    sunday := (clock_timestamp() AT TIME ZONE zone)::date;
    IF extract(isodow FROM sunday) = 7 THEN
      UPDATE "Schools" SET "timezone" = zone WHERE "id" = school;
      PERFORM pg_temp.rgo_expect('348o the Sunday itself, in ' || zone, pg_temp.rgo_digest_state(school, sunday - 6, sunday), 'RR400');
      PERFORM pg_temp.rgo_expect('348o the Sunday before, in ' || zone, pg_temp.rgo_digest_state(school, sunday - 13, sunday - 7), 'accepted');
      DELETE FROM "ReportingDigests" WHERE "schoolId" = school;
      UPDATE "Schools" SET "timezone" = 'Europe/Stockholm' WHERE "id" = school;
      EXIT;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM "ReportingDigests" WHERE "schoolId" = school) THEN
    RAISE EXCEPTION 'rapporteringsgrad 348o: a refused week wrote a ledger row';
  END IF;
  -- The week that is over: accepted, and entered once.
  PERFORM pg_temp.rgo_expect('348o last week', pg_temp.rgo_digest_state(school, monday - 7, monday - 1), 'accepted');
  PERFORM pg_temp.rgo_expect('348o last week, entered', (SELECT "periodStart"::text FROM "ReportingDigests" WHERE "schoolId" = school), (monday - 7)::text);
  PERFORM pg_temp.rgo_expect('348o a week long ago', pg_temp.rgo_digest_state(school, '2026-09-14', '2026-09-20'), 'accepted');
END $$;
ROLLBACK;

-- 349o: gallring. The days and the reminders go with the attendance they are counted from: under ATTENDANCE,
-- by the day they stand for and by the lesson's day, in the same batch.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-rapporteringsgrad-annan');
  admin uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-full@example.invalid');
  t1 uuid := (SELECT id FROM "Users" WHERE "schoolId" = school AND email = 'rg-t1@example.invalid');
  t_other uuid := (SELECT id FROM "Users" WHERE "schoolId" = other AND email = 'rg-annan-t@example.invalid');
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  run uuid;
  n integer;
  counts jsonb;
  tbls text[];
BEGIN
  -- Days and reminders at three ages, here and at the school with no decision (which has its fixture day too).
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES
    (school, t1, today - 900, 3, 2), (school, t1, today - 400, 3, 2), (school, t1, today - 30, 3, 2),
    (other, t_other, today - 900, 3, 2);
  INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES
    (school, t1, gen_random_uuid(), today - 900), (school, t1, gen_random_uuid(), today - 400), (school, t1, gen_random_uuid(), today - 30),
    (other, t_other, gen_random_uuid(), today - 900);
  INSERT INTO "ReportingDigests" ("schoolId", "periodStart", "periodEnd", recipients, teachers, held, reported) VALUES
    (school, today - 910, today - 904, 1, 1, 3, 2);
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (school, 'ATTENDANCE', 'PURGE_AFTER', 12, 'RG 349', admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";

  -- What is due, as the one predicate answers it: the two old days and the two old reminders of this school.
  SELECT array_agg(DISTINCT d.tbl ORDER BY d.tbl) INTO tbls FROM app.gallring_due(school, 'ATTENDANCE', today - 365, today) d;
  IF tbls IS DISTINCT FROM ARRAY['ReportingReminders', 'TeacherReportingDays'] THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: the kinds due are % (the week''s ledger is counts and is not gallring''s)', tbls;
  END IF;
  IF (SELECT count(*) FROM app.gallring_due(school, 'ATTENDANCE', today - 365, today) d WHERE d.tbl = 'TeacherReportingDays') <> 2
     OR (SELECT count(*) FROM app.gallring_due(school, 'ATTENDANCE', today - 365, today) d WHERE d.tbl = 'ReportingReminders') <> 2 THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: not the two days and the two reminders before the cutoff are due';
  END IF;
  IF EXISTS (SELECT 1 FROM app.gallring_due(school, 'ABSENCE_REPORTS', today - 365, today) d WHERE d.tbl IN ('TeacherReportingDays', 'ReportingReminders'))
     OR EXISTS (SELECT 1 FROM app.gallring_due(school, 'NOTIFICATIONS', today - 365, today) d WHERE d.tbl IN ('TeacherReportingDays', 'ReportingReminders'))
     OR EXISTS (SELECT 1 FROM app.gallring_due(school, 'CHANGE_LOGS', today - 365, today) d WHERE d.tbl IN ('TeacherReportingDays', 'ReportingReminders')) THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: the days or the reminders are due under another kind than ATTENDANCE';
  END IF;
  IF EXISTS (SELECT 1 FROM app.gallring_due(other, 'ATTENDANCE', today - 365, today) d
              WHERE d.id IN (SELECT id FROM "TeacherReportingDays" WHERE "schoolId" = school UNION ALL SELECT id FROM "ReportingReminders" WHERE "schoolId" = school)) THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: a school''s days are due under another school''s run';
  END IF;

  -- The night: the old ones go, the one thirty days back stays, the other school's stay, the ledger is not touched.
  run := app.gallring_begin(school, now());
  LOOP
    n := app.gallring_purge(run, 'ATTENDANCE', 1);
    EXIT WHEN n = 0;
  END LOOP;
  PERFORM app.gallring_finish(run, '{}', now());
  IF (SELECT count(*) FROM "TeacherReportingDays" WHERE "schoolId" = school) <> 1 OR (SELECT count(*) FROM "ReportingReminders" WHERE "schoolId" = school) <> 1 THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: gallring left % days and % reminders of the school, not the one of each from 30 days ago',
      (SELECT count(*) FROM "TeacherReportingDays" WHERE "schoolId" = school), (SELECT count(*) FROM "ReportingReminders" WHERE "schoolId" = school);
  END IF;
  IF (SELECT day FROM "TeacherReportingDays" WHERE "schoolId" = school) <> today - 30 OR (SELECT "lessonDate" FROM "ReportingReminders" WHERE "schoolId" = school) <> today - 30 THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: gallring kept the wrong day';
  END IF;
  IF (SELECT count(*) FROM "TeacherReportingDays" WHERE "schoolId" = other) <> 2 OR (SELECT count(*) FROM "ReportingReminders" WHERE "schoolId" = other) <> 1 THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: a school with no decision lost its days or reminders';
  END IF;
  IF (SELECT count(*) FROM "ReportingDigests" WHERE "schoolId" = school) <> 1 THEN RAISE EXCEPTION 'rapporteringsgrad 349o: gallring took the week''s ledger'; END IF;
  SELECT g.counts INTO counts FROM "GallringRuns" g WHERE g.id = run;
  IF (counts ->> 'ATTENDANCE')::integer <> 4 THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: the run counts % rows under ATTENDANCE, not the four', counts ->> 'ATTENDANCE';
  END IF;

  -- The batch is shared with the attendance: with a budget of one the run is not complete until nothing is left.
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (school, t1, today - 800, 1, 1), (school, t1, today - 799, 1, 1);
  INSERT INTO "ReportingReminders" ("schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (school, t1, gen_random_uuid(), today - 800);
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'ATTENDANCE', 1) <> 1 THEN RAISE EXCEPTION 'rapporteringsgrad 349o: a batch of one took more or less than one row'; END IF;
  IF (SELECT (complete ->> 'ATTENDANCE')::boolean FROM "GallringRuns" WHERE id = run) THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: a full batch said nothing was left';
  END IF;
  IF app.gallring_purge(run, 'ATTENDANCE', 1) <> 1 OR app.gallring_purge(run, 'ATTENDANCE', 1) <> 1 OR app.gallring_purge(run, 'ATTENDANCE', 1) <> 0 THEN
    RAISE EXCEPTION 'rapporteringsgrad 349o: the three rows were not taken in the next batches';
  END IF;
  PERFORM app.gallring_finish(run, '{}', now());

  -- KEEP stops it at once.
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, reference, "decidedById", "decidedAt")
  VALUES (school, 'ATTENDANCE', 'KEEP', 'RG 349 keep', admin, now() - interval '1 hour');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "TeacherReportingDays" ("schoolId", "teacherId", day, held, reported) VALUES (school, t1, today - 800, 1, 1);
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'ATTENDANCE', 100) <> 0 THEN RAISE EXCEPTION 'rapporteringsgrad 349o: a school that keeps its attendance lost a day'; END IF;
  PERFORM app.gallring_finish(run, '{}', now());
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Sections 330 and 334 on the owner's side: Nycklar mellan skolbundna tabeller
-- (20270115090000).
--
-- Every foreign key between two tables that both carry "schoolId" is
-- ("x", "schoolId") -> table ("id", "schoolId"), so a row cannot name a row of
-- another school. Sections 331-333 of rls-policies.sql re-point school B's rows
-- at school A's as B's principals; what only the owner can ask is here:
--
--   330   the catalogue, the way section 291 asks it of the person keys. Every
--         foreign key from a table with "schoolId" to another table with it
--         holds the child's "schoolId" against the parent's, except five that
--         something else holds (named, with what holds each): a key added
--         later that does not fails here, named. The guard's own predicate is
--         run over a stand-in pair with a key of each kind and must report the
--         plain one alone. The thirty-eight keys of the migration are what the
--         migration made them (columns, parent, actions, validated), the plain
--         keys they replaced are gone, each key has an index that serves the
--         lookup of a removed parent and the planner never answers it with a
--         Seq Scan, and the database itself, with row security out of the way,
--         refuses a row that names another school's. The guard sees a table's
--         school under any column named <something>SchoolId when it has no
--         "schoolId" of its own (RoomLoans).
--         What a key does when its PARENT is updated is asked of every composite
--         key that holds a school, not only these: section 388.
--         What these keys also hold: the policies' SELECT arms ask the school
--         of the ROW, and the fixtures that once planted a row naming another
--         school's (to tell an arm asking the row's school from one asking the
--         parent's) are gone, since such a row cannot be written. Loosen a key
--         here and that distinction is untested again, not only this section.
--   334   what a removed parent does is what it did: CASCADE removes the row,
--         SET NULL nulls the column and nothing else ("schoolId" stays), RESTRICT
--         refuses. What a parent moved to another school does is nothing: the
--         keys are ON UPDATE NO ACTION, so the move is refused by the key of
--         the row that would have been carried along (it was CASCADE, and a room
--         followed its room type to another school without a word).
--
-- The rows are rls-tenantkey-a's and -b's (fixtures: 7e<school><entity>-…).
-- Run as the owner: the policies of the API's role add predicates of their own
-- (sections 331-333 are theirs), and the referential lookups see none.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.tk_id(s int, n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('7e' || lpad(s::text, 2, '0') || lpad(to_hex(n), 4, '0') || '-0000-4000-8000-000000000000')::uuid
$$;

-- The keys of the migration: the table, the column, the parent, ON DELETE (c, n, r), the row of school B
-- the column is moved on, the row of school A it is pointed at, and the entity of school B the
-- column is moved to for 334 (null: the column's own parent is deleted).
CREATE FUNCTION pg_temp.tk_keys() RETURNS TABLE (child text, col text, parent text, del char, row_n int, victim_n int)
LANGUAGE sql AS $$
  SELECT * FROM (VALUES
    ('AbsenceReports',          'reportedById',       'Users',           'n', 60,  5),
    ('AbsenceReports',          'studentId',          'Users',           'c', 60,  4),
    ('AttendanceRecords',       'calendarLessonId',   'CalendarLessons', 'c', 38, 13),
    ('AttendanceRecords',       'recordedById',       'Users',           'n', 38,  3),
    ('AttendanceRecords',       'studentId',          'Users',           'c', 38,  4),
    ('AvailabilityConstraints', 'roomId',             'Rooms',           'c', 58, 10),
    ('AvailabilityConstraints', 'studentGroupId',     'StudentGroups',   'c', 59,  6),
    ('AvailabilityConstraints', 'userId',             'Users',           'c', 57,  3),
    ('CalendarLessonGroups',    'calendarLessonId',   'CalendarLessons', 'c', 35, 13),
    ('CalendarLessonGroups',    'studentGroupId',     'StudentGroups',   'c', 35,  7),
    ('CalendarLessonStudents',  'calendarLessonId',   'CalendarLessons', 'c', 36, 13),
    ('CalendarLessonStudents',  'studentId',          'Users',           'c', 36,  4),
    ('CalendarLessonTeachers',  'calendarLessonId',   'CalendarLessons', 'c', 37, 13),
    ('CalendarLessonTeachers',  'teacherId',          'Users',           'c', 37,  3),
    ('CalendarLessons',         'masterLessonId',     'MasterLessons',   'n', 13, 12),
    ('CalendarLessons',         'roomId',             'Rooms',           'n', 13, 10),
    ('CalendarLessons',         'studentGroupId',     'StudentGroups',   'c', 13,  6),
    ('CalendarLessons',         'subjectId',          'Subjects',        'c', 13, 11),
    ('LeaveRequests',           'decidedById',        'Users',           'n', 15,  2),
    ('LeaveRequests',           'referredById',       'Users',           'n', 15,  3),
    ('LeaveRequests',           'requestedById',      'Users',           'n', 15,  5),
    ('LeaveRequests',           'studentId',          'Users',           'c', 15,  4),
    ('MasterLessonGroups',      'masterLessonId',     'MasterLessons',   'c', 33, 12),
    ('MasterLessonStudents',    'masterLessonId',     'MasterLessons',   'c', 34, 12),
    ('Notifications',           'userId',             'Users',           'c', 61,  3),
    ('RoomBookings',            'bookedById',         'Users',           'c', 62,  3),
    ('RoomBookings',            'decidedById',        'Users',           'n', 62,  2),
    ('RoomBookings',            'roomId',             'Rooms',           'c', 62, 10),
    ('RoomPreferenceRooms',     'preferenceId',       'RoomPreferences', 'c', 63, 14),
    ('RoomPreferenceRooms',     'roomId',             'Rooms',           'c', 63, 10),
    ('RoomPreferences',         'roomTypeId',         'RoomTypes',       'c', 14,  9),
    ('RoomPreferences',         'subjectId',          'Subjects',        'c', 14, 11),
    ('Rooms',                   'roomTypeId',         'RoomTypes',       'r', 10,  9),
    ('StudentGroupMembers',     'studentGroupId',     'StudentGroups',   'c', 32,  7),
    ('StudentGroupMembers',     'studentId',          'Users',           'c', 32,  4),
    ('StudentGroups',           'academicYearId',     'AcademicYears',   'c',  7,  8),
    ('Subjects',                'requiredRoomTypeId', 'RoomTypes',       'r', 11,  9),
    -- No id of its own (its key is the pair): moved by the pair, in 330 only.
    ('LeaveRequestNotices',     'leaveRequestId',     'LeaveRequests',   'c', 15, 15)
  ) v(child, col, parent, del, row_n, victim_n)
$$;

-- The columns of a table that say which school a row belongs to: "schoolId", or, in a table that has none of
-- that name (RoomLoans: the owner's school and the borrower's), every column named like <something>SchoolId.
CREATE FUNCTION pg_temp.tk_school_cols(p_rel oid) RETURNS int2[] LANGUAGE sql AS $$
  SELECT coalesce(
    (SELECT array_agg(a.attnum) FROM pg_attribute a WHERE a.attrelid = p_rel AND a.attname = 'schoolId' AND NOT a.attisdropped),
    (SELECT array_agg(a.attnum) FROM pg_attribute a WHERE a.attrelid = p_rel AND a.attnum > 0 AND NOT a.attisdropped AND a.attname ~ '[a-z]SchoolId$'))
$$;

-- The guard's predicate, over the foreign keys of one schema's tables: those whose child and parent both
-- carry a school column (above) and that do not hold one of the child's against one of the parent's at some
-- position of the key. Run over "public" for the guard, and over this session's temporary tables for its
-- self-test.
CREATE FUNCTION pg_temp.tk_gaps(p_schema oid) RETURNS TABLE (tbl text, conname text, cols text)
LANGUAGE sql AS $$
  SELECT cl.relname::text, c.conname::text,
         (SELECT string_agg(a.attname, ',' ORDER BY u.ord)
            FROM unnest(c.conkey) WITH ORDINALITY u(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum)
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid AND cl.relnamespace = p_schema
    CROSS JOIN LATERAL (SELECT pg_temp.tk_school_cols(c.conrelid) AS cs, pg_temp.tk_school_cols(c.confrelid) AS ps) s
   WHERE c.contype = 'f'
     AND s.cs IS NOT NULL AND s.ps IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM generate_subscripts(c.conkey, 1) i
                      WHERE c.conkey[i] = ANY (s.cs) AND c.confkey[i] = ANY (s.ps))
$$;

-- ---------------------------------------------------------------------------
-- Section 330, the guard.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  exempt constant text[] := ARRAY[
    'CrisisPupils.CrisisPupils_callId_alarmId_fkey',
    'CrisisReports.CrisisReports_callId_alarmId_fkey',
    'CrisisReports.CrisisReports_callId_studentId_fkey',
    'CrisisReports.CrisisReports_foundInCallId_alarmId_fkey',
    'Users.Users_studentGroupId_fkey'];
  found text[];
  extra text[];
  gone text[];
  asked int;
  unvalid text[];
  chain record;
BEGIN
  SELECT array_agg(g.tbl || '.' || g.conname ORDER BY g.tbl, g.conname) INTO found FROM pg_temp.tk_gaps('public'::regnamespace) g;
  SELECT array_agg(f ORDER BY f) INTO extra FROM unnest(found) f WHERE f <> ALL (exempt);
  SELECT array_agg(e ORDER BY e) INTO gone FROM unnest(exempt) e WHERE e <> ALL (coalesce(found, '{}'));
  IF extra IS NOT NULL THEN
    RAISE EXCEPTION 'tenant keys 330: a key between two tables that carry "schoolId" does not hold them together: % (make it (x, "schoolId") -> parent (id, "schoolId"), the parent having that unique key, as 20270115090000 did for 38 others; or, if something else holds it, name what in this list)', extra;
  END IF;
  IF gone IS NOT NULL THEN
    RAISE EXCEPTION 'tenant keys 330: a key this list says something else holds is gone or has become composite: % (take it off the list)', gone;
  END IF;

  SELECT count(*) INTO asked
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid AND cl.relnamespace = 'public'::regnamespace
   WHERE c.contype = 'f'
     AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'schoolId' AND NOT a.attisdropped)
     AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.confrelid AND a.attname = 'schoolId' AND NOT a.attisdropped);
  IF asked < 200 THEN
    RAISE EXCEPTION 'tenant keys 330: only % keys between tables with "schoolId" were asked, the catalogue holds more than 200', asked;
  END IF;

  -- A key left NOT VALID judges new rows and nothing before them.
  SELECT array_agg(cl.relname || '.' || c.conname ORDER BY cl.relname, c.conname) INTO unvalid
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid AND cl.relnamespace = 'public'::regnamespace
   WHERE c.contype = 'f' AND NOT c.convalidated
     AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'schoolId' AND NOT a.attisdropped);
  IF unvalid IS NOT NULL THEN
    RAISE EXCEPTION 'tenant keys 330: keys that were never validated: % (VALIDATE CONSTRAINT)', unvalid;
  END IF;

  -- What holds each of the five: the Crisis keys, the keys beside them on the same call.
  FOR chain IN SELECT * FROM (VALUES
      ('CrisisPupils',  'CrisisPupils_callId_schoolId_fkey'),
      ('CrisisReports', 'CrisisReports_callId_schoolId_fkey'),
      ('CrisisCalls',   'CrisisCalls_alarmId_schoolId_fkey')) v(tbl, conname)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint c
                    WHERE c.conname = chain.conname AND c.conrelid = to_regclass(format('public.%I', chain.tbl)) AND c.contype = 'f' AND c.convalidated
                      AND (SELECT string_agg(a.attname::text, ',' ORDER BY u.ord) FROM unnest(c.conkey) WITH ORDINALITY u(attnum, ord)
                             JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum) LIKE '%,schoolId') THEN
      RAISE EXCEPTION 'tenant keys 330: %.% is gone, and it is what holds the Crisis keys to one school', chain.tbl, chain.conname;
    END IF;
  END LOOP;
  -- And a pupil's class: the trigger that refuses another school's, in the key's own words.
  IF (SELECT count(*) FROM pg_trigger t
       WHERE t.tgrelid = '"Users"'::regclass AND t.tgname IN ('Users_enrollment_on_insert', 'Users_enrollment_on_update')
         AND t.tgenabled = 'O' AND t.tgfoid = 'app.student_enrollments_follow_the_class'::regproc) <> 2 THEN
    RAISE EXCEPTION 'tenant keys 330: the triggers that hold a pupil''s class to the pupil''s school are not both there and on';
  END IF;
END $$;
ROLLBACK;

-- The guard's own predicate, over stand-ins: the plain keys and the two that hold a school against
-- something else are reported, the composite one is not. A guard that let one through, or reported the
-- composite one, fails here.
BEGIN;
DO $$
DECLARE
  got text[];
BEGIN
  CREATE TEMP TABLE tk_parent (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, UNIQUE (id, "schoolId"));
  CREATE TEMP TABLE tk_plain (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid REFERENCES tk_parent (id));
  CREATE TEMP TABLE tk_composite (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid,
                                  FOREIGN KEY (x, "schoolId") REFERENCES tk_parent (id, "schoolId"));
  -- Both in one table: the composite key does not make the plain one beside it right.
  CREATE TEMP TABLE tk_both (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid REFERENCES tk_parent (id),
                             FOREIGN KEY (x, "schoolId") REFERENCES tk_parent (id, "schoolId"));
  -- The child's school held against a column of the parent's that is not its school.
  CREATE TEMP TABLE tk_parent2 (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, other uuid NOT NULL, UNIQUE (id, other));
  CREATE TEMP TABLE tk_crossed (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid,
                                FOREIGN KEY (x, "schoolId") REFERENCES tk_parent2 (id, other));
  -- The parent's school held against a column of the child's that is not its school.
  CREATE TEMP TABLE tk_wrongcol (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid, y uuid,
                                 FOREIGN KEY (x, y) REFERENCES tk_parent (id, "schoolId"));
  -- A table without the column on either side is none of the guard's business.
  CREATE TEMP TABLE tk_bare (id uuid PRIMARY KEY);
  CREATE TEMP TABLE tk_bare_child (id uuid PRIMARY KEY, x uuid REFERENCES tk_bare (id));
  -- A table whose school is not called "schoolId" (RoomLoans: ownerSchoolId, borrowerSchoolId): a plain key
  -- from it is a gap, a key that holds one of its school columns against the parent's is not.
  CREATE TEMP TABLE tk_loan_plain (id uuid PRIMARY KEY, "ownerSchoolId" uuid NOT NULL, "borrowerSchoolId" uuid NOT NULL, x uuid REFERENCES tk_parent (id));
  CREATE TEMP TABLE tk_loan_owner (id uuid PRIMARY KEY, "ownerSchoolId" uuid NOT NULL, "borrowerSchoolId" uuid NOT NULL, x uuid,
                                   FOREIGN KEY (x, "ownerSchoolId") REFERENCES tk_parent (id, "schoolId"));
  CREATE TEMP TABLE tk_loan_borrower (id uuid PRIMARY KEY, "ownerSchoolId" uuid NOT NULL, "borrowerSchoolId" uuid NOT NULL, x uuid,
                                      FOREIGN KEY (x, "borrowerSchoolId") REFERENCES tk_parent (id, "schoolId"));
  -- The same table the other way round: a school-bound table naming a row of a table whose school is called
  -- <x>SchoolId, plain.
  CREATE TEMP TABLE tk_loaned (id uuid PRIMARY KEY, "ownerSchoolId" uuid NOT NULL, UNIQUE (id, "ownerSchoolId"));
  CREATE TEMP TABLE tk_names_loaned (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid REFERENCES tk_loaned (id));
  SELECT array_agg(g.tbl ORDER BY g.tbl) INTO got FROM pg_temp.tk_gaps(pg_my_temp_schema()) g;
  IF got IS DISTINCT FROM ARRAY['tk_both', 'tk_crossed', 'tk_loan_plain', 'tk_names_loaned', 'tk_plain', 'tk_wrongcol'] THEN
    RAISE EXCEPTION 'tenant keys 330: the guard reported % over the stand-ins, not the keys that do not hold the school alone (tk_both, tk_crossed, tk_loan_plain, tk_names_loaned, tk_plain, tk_wrongcol)', got;
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 330, the thirty-eight keys.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  k record;
  def text;
  want text;
  valid boolean;
  idx text;
  line text;
  plan text;
  types text;
  nulls text;
  where_sql text;
  kname text;
  checked int := 0;
  unled text[] := '{}';
  bare text[] := '{}';
BEGIN
  PERFORM set_config('plan_cache_mode', 'force_generic_plan', true);
  PERFORM set_config('enable_seqscan', 'off', true);
  FOR k IN SELECT * FROM pg_temp.tk_keys() LOOP
    kname := k.child || '_' || k.col || '_schoolId_fkey';
    SELECT pg_get_constraintdef(c.oid), c.convalidated INTO def, valid
      FROM pg_constraint c WHERE c.conname = kname AND c.conrelid = to_regclass(format('public.%I', k.child)) AND c.contype = 'f';
    IF def IS NULL THEN
      RAISE EXCEPTION 'tenant keys 330: % is gone', kname;
    END IF;
    -- ON UPDATE NO ACTION is the default and pg_get_constraintdef does not print it; the catalogue's own
    -- letter is asked as well, so a key that follows its parent to another school (CASCADE, SET NULL) fails here.
    want := format('FOREIGN KEY (%I, "schoolId") REFERENCES %I(id, "schoolId") ON DELETE %s', k.col, k.parent,
                   CASE k.del WHEN 'c' THEN 'CASCADE' WHEN 'r' THEN 'RESTRICT' ELSE format('SET NULL (%I)', k.col) END);
    IF def IS DISTINCT FROM want THEN
      RAISE EXCEPTION E'tenant keys 330: % is\n  %\nnot\n  %', kname, def, want;
    END IF;
    IF (SELECT c.confupdtype FROM pg_constraint c WHERE c.conname = kname AND c.conrelid = to_regclass(format('public.%I', k.child))) <> 'a' THEN
      RAISE EXCEPTION 'tenant keys 330: % follows its parent when the parent is updated (ON UPDATE is not NO ACTION)', kname;
    END IF;
    IF NOT valid THEN
      RAISE EXCEPTION 'tenant keys 330: % was never validated', kname;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conname = k.child || '_' || k.col || '_fkey' AND c.conrelid = to_regclass(format('public.%I', k.child))) THEN
      RAISE EXCEPTION 'tenant keys 330: the plain key %_%_fkey is back beside the composite one', k.child, k.col;
    END IF;

    -- The lookup of a removed parent: an equality on the key's columns. An index that starts with the
    -- column (the school is a filter on the rows it finds), or whose first two columns are the key's
    -- own in either order, serves it; and the planner, asked for the lookup with sequential scans off,
    -- never answers with a Seq Scan.
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indrelid = to_regclass(format('public.%I', k.child)) AND i.indisvalid AND i.indisready AND i.indexprs IS NULL
         AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attnum = (i.indkey::int2[])[0]) = k.col
    ) THEN
      unled := unled || (k.child || '(' || k.col || ')');
    END IF;
    SELECT string_agg(format('$%s = x.%I', u.ord, a.attname), ' AND ' ORDER BY u.ord),
           string_agg(format_type(a.atttypid, a.atttypmod), ',' ORDER BY u.ord),
           string_agg('NULL', ',' ORDER BY u.ord)
      INTO where_sql, types, nulls
      FROM unnest(ARRAY[k.col, 'schoolId']) WITH ORDINALITY u(name, ord)
      JOIN pg_attribute a ON a.attrelid = to_regclass(format('public.%I', k.child)) AND a.attname = u.name;
    EXECUTE format('PREPARE tk_lookup(%s) AS SELECT 1 FROM ONLY %I x WHERE %s FOR KEY SHARE OF x', types, k.child, where_sql);
    plan := '';
    FOR line IN EXECUTE format('EXPLAIN EXECUTE tk_lookup(%s)', nulls) LOOP plan := plan || line || E'\n'; END LOOP;
    DEALLOCATE tk_lookup;
    IF plan ~ 'Seq Scan' THEN bare := bare || (k.child || '(' || k.col || ')'); END IF;
    checked := checked + 1;
  END LOOP;
  IF checked <> 38 THEN RAISE EXCEPTION 'tenant keys 330: % keys checked, 38 expected', checked; END IF;
  IF cardinality(unled) > 0 THEN
    RAISE EXCEPTION 'tenant keys 330: removing a parent has no index to find the rows of % with (give each key one that starts with its column)', unled;
  END IF;
  IF cardinality(bare) > 0 THEN
    RAISE EXCEPTION 'tenant keys 330: removing a parent reads the whole of % (no index of any kind answers the lookup)', bare;
  END IF;

  -- The four parents' key and the four indexes the migration added for the lookups.
  FOR idx IN SELECT unnest(ARRAY['MasterLessons_id_schoolId_key', 'RoomPreferences_id_schoolId_key', 'RoomTypes_id_schoolId_key', 'LeaveRequests_id_schoolId_key']) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass(format('public.%I', idx)) AND i.indisunique AND i.indisvalid AND i.indisready
                      AND (SELECT array_agg(a.attname::text ORDER BY u.ord) FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(attnum, ord)
                             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = u.attnum) = ARRAY['id', 'schoolId']) THEN
      RAISE EXCEPTION 'tenant keys 330: % is not a valid unique key on (id, schoolId)', idx;
    END IF;
  END LOOP;
  FOR idx IN SELECT unnest(ARRAY['CalendarLessons_subjectId_schoolId_idx', 'RoomPreferences_subjectId_schoolId_idx',
                                  'RoomPreferences_roomTypeId_schoolId_idx', 'RoomPreferenceRooms_roomId_schoolId_idx']) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass(format('public.%I', idx)) AND NOT i.indisunique AND i.indisvalid AND i.indisready) THEN
      RAISE EXCEPTION 'tenant keys 330: % is not a valid index', idx;
    END IF;
  END LOOP;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 330, the database itself. School B's rows, re-pointed at school A's with row security out of
-- the way (the owner): every key refuses, by its own name, by UPDATE and by INSERT. A pupil's class is
-- the one the trigger refuses (in the key's words), and the control, a row of B's own, goes through.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  k record;
  snap jsonb;
  got text;
  cname text;
  bad text[] := '{}';
  n int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Schools" WHERE id = pg_temp.tk_id(2, 1) AND slug = 'rls-tenantkey-b') THEN
    RAISE EXCEPTION 'tenant keys 330: the fixture schools are not there; fixtures did not run';
  END IF;
  FOR k IN SELECT * FROM pg_temp.tk_keys() WHERE child <> 'LeaveRequestNotices' LOOP
    -- UPDATE
    BEGIN
      EXECUTE format('UPDATE %I SET %I = $1 WHERE id = $2', k.child, k.col) USING pg_temp.tk_id(1, k.victim_n), pg_temp.tk_id(2, k.row_n);
      got := 'OK';
      RAISE EXCEPTION 'rollback' USING ERRCODE = 'TF999';
    EXCEPTION
      WHEN SQLSTATE 'TF999' THEN NULL;
      WHEN foreign_key_violation THEN GET STACKED DIAGNOSTICS cname = CONSTRAINT_NAME; got := 'fk:' || cname;
      WHEN OTHERS THEN got := 'other:' || SQLSTATE;
    END;
    IF got = 'fk:' || k.child || '_' || k.col || '_schoolId_fkey' OR (got = 'other:LV409' AND k.child = 'LeaveRequests') THEN
      n := n + 1;
    ELSE
      bad := bad || format('%s.%s UPDATE: %s', k.child, k.col, got);
    END IF;
    -- INSERT: the row as it is, removed, and written again with the other school's row in the column.
    BEGIN
      EXECUTE format('SELECT to_jsonb(c) FROM %I c WHERE id = $1', k.child) INTO snap USING pg_temp.tk_id(2, k.row_n);
      EXECUTE format('DELETE FROM %I WHERE id = $1', k.child) USING pg_temp.tk_id(2, k.row_n);
      EXECUTE format('INSERT INTO %1$I SELECT (jsonb_populate_record(NULL::%1$I, $1 || jsonb_build_object(%2$L, $2))).*', k.child, k.col) USING snap, pg_temp.tk_id(1, k.victim_n);
      got := 'OK';
      RAISE EXCEPTION 'rollback' USING ERRCODE = 'TF999';
    EXCEPTION
      WHEN SQLSTATE 'TF999' THEN NULL;
      WHEN foreign_key_violation THEN GET STACKED DIAGNOSTICS cname = CONSTRAINT_NAME; got := 'fk:' || cname;
      WHEN OTHERS THEN got := 'other:' || SQLSTATE;
    END;
    IF got = 'fk:' || k.child || '_' || k.col || '_schoolId_fkey' THEN
      n := n + 1;
    ELSE
      bad := bad || format('%s.%s INSERT: %s', k.child, k.col, got);
    END IF;
  END LOOP;
  -- The notice has no id: its key is the pair, and the pair is moved.
  BEGIN
    UPDATE "LeaveRequestNotices" SET "leaveRequestId" = pg_temp.tk_id(1, 15) WHERE "leaveRequestId" = pg_temp.tk_id(2, 15);
    got := 'OK';
    RAISE EXCEPTION 'rollback' USING ERRCODE = 'TF999';
  EXCEPTION
    WHEN SQLSTATE 'TF999' THEN NULL;
    WHEN foreign_key_violation THEN GET STACKED DIAGNOSTICS cname = CONSTRAINT_NAME; got := 'fk:' || cname;
    WHEN OTHERS THEN got := 'other:' || SQLSTATE;
  END;
  IF got = 'fk:LeaveRequestNotices_leaveRequestId_schoolId_fkey' THEN n := n + 1; ELSE bad := bad || format('LeaveRequestNotices.leaveRequestId UPDATE: %s', got); END IF;
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION E'tenant keys 330: the database took, or refused otherwise than by the key, a row naming another school''s:\n%', array_to_string(bad, E'\n');
  END IF;
  IF n <> 75 THEN
    RAISE EXCEPTION 'tenant keys 330: % refusals by a key or its trigger, 75 expected (37 keys by two paths, less the two leave-request UPDATEs a trigger refuses first, plus the notice)', n;
  END IF;
END $$;
ROLLBACK;

-- A pupil's class is not a key of the migration's kind: the trigger refuses another school's class in the
-- key's own words, and a class of the pupil's school goes through.
BEGIN;
DO $$
DECLARE
  own_class uuid := gen_random_uuid();
  msg text;
BEGIN
  INSERT INTO "StudentGroups" (id, "schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt")
  VALUES (own_class, pg_temp.tk_id(2, 1), pg_temp.tk_id(2, 8), 'TK330 egen klass', 'CLASS', 7, now());
  UPDATE "Users" SET "studentGroupId" = own_class WHERE id = pg_temp.tk_id(2, 17);
  BEGIN
    UPDATE "Users" SET "studentGroupId" = pg_temp.tk_id(1, 6) WHERE id = pg_temp.tk_id(2, 17);
    RAISE EXCEPTION 'tenant keys 330: a pupil was given another school''s class';
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS msg = CONSTRAINT_NAME;
    IF msg IS DISTINCT FROM 'Users_studentGroupId_fkey' THEN RAISE EXCEPTION 'tenant keys 330: the refusal of another school''s class named %', msg; END IF;
  END;
  BEGIN
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
    VALUES (pg_temp.tk_id(2, 1), 'tk330-pupil@example.invalid', 'Tk', 'Pupil', 'STUDENT', gen_random_uuid(), true, pg_temp.tk_id(1, 6), now());
    RAISE EXCEPTION 'tenant keys 330: a pupil was written into another school''s class';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 334: what a removed parent does is what it did.
--
-- Each key's own parent (the row its column names) is removed, as the owner, in a
-- subtransaction that is rolled back: CASCADE removes the row; SET NULL nulls the
-- column and leaves "schoolId" and the rest of the row as they were (the key is
-- on the pair, and only the column is nulled); RESTRICT refuses and the row stays.
-- The two RESTRICT keys are tried one at a time, the other's rows moved off the type.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  k record;
  parent_id uuid;
  school uuid;
  after_col uuid;
  after_school uuid;
  still boolean;
  cname text;
  refused boolean;
  ok int := 0;
BEGIN
  FOR k IN SELECT * FROM pg_temp.tk_keys() WHERE child <> 'LeaveRequestNotices' LOOP
    BEGIN
      EXECUTE format('SELECT %I, "schoolId" FROM %I WHERE id = $1', k.col, k.child) INTO parent_id, school USING pg_temp.tk_id(2, k.row_n);
      IF school IS DISTINCT FROM pg_temp.tk_id(2, 1) THEN
        RAISE EXCEPTION 'tenant keys 334: % of the fixture is not school B''s', k.child;
      END IF;
      IF parent_id IS NULL THEN
        -- A column the fixture leaves empty (who decided, who referred) names school B's counterpart of the row
        -- 331 points at school A.
        parent_id := pg_temp.tk_id(2, k.victim_n);
        EXECUTE format('UPDATE %I SET %I = $1 WHERE id = $2', k.child, k.col) USING parent_id, pg_temp.tk_id(2, k.row_n);
      END IF;
      refused := false;
      -- A room type is held by two RESTRICT keys (a room's and a subject's): each is tried alone, the rows of
      -- the other moved off the type, and the removal of a type for the keys that follow it out first.
      IF k.parent = 'RoomTypes' THEN
        IF k.child <> 'Rooms' THEN UPDATE "Rooms" SET "roomTypeId" = NULL WHERE "schoolId" = school; END IF;
        IF k.child <> 'Subjects' THEN UPDATE "Subjects" SET "requiredRoomTypeId" = NULL WHERE "schoolId" = school; END IF;
      END IF;
      IF k.del = 'r' THEN
        BEGIN
          EXECUTE format('DELETE FROM %I WHERE id = $1', k.parent) USING parent_id;
        EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN
          GET STACKED DIAGNOSTICS cname = CONSTRAINT_NAME;
          refused := true;
          IF cname IS DISTINCT FROM k.child || '_' || k.col || '_schoolId_fkey' THEN
            RAISE EXCEPTION 'tenant keys 334: removing the type was refused by % and not by %', cname, k.child || '_' || k.col || '_schoolId_fkey';
          END IF;
        END;
        IF NOT refused THEN RAISE EXCEPTION 'tenant keys 334: % % did not refuse the removal of its parent', k.child, k.col; END IF;
      ELSE
        EXECUTE format('DELETE FROM %I WHERE id = $1', k.parent) USING parent_id;
        EXECUTE format('SELECT true, %I, "schoolId" FROM %I WHERE id = $1', k.col, k.child) INTO still, after_col, after_school USING pg_temp.tk_id(2, k.row_n);
        IF k.del = 'c' AND still IS NOT NULL THEN
          RAISE EXCEPTION 'tenant keys 334: % % did not follow its parent out', k.child, k.col;
        END IF;
        IF k.del = 'n' AND (still IS NOT TRUE OR after_col IS NOT NULL OR after_school IS DISTINCT FROM school) THEN
          RAISE EXCEPTION 'tenant keys 334: % % was %/% after its parent went, not null with the school kept', k.child, k.col, after_col, after_school;
        END IF;
      END IF;
      ok := ok + 1;
      RAISE EXCEPTION 'rollback' USING ERRCODE = 'TF999';
    EXCEPTION WHEN SQLSTATE 'TF999' THEN NULL;
    END;
  END LOOP;
  IF ok <> 37 THEN RAISE EXCEPTION 'tenant keys 334: % keys of 37 removed their parent', ok; END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 334, the other half: a parent moved to another school is not followed.
--
-- A room type of school B with one room of B's, moved to school A by an UPDATE of its "schoolId" (the owner;
-- no role the API runs as can). ON UPDATE CASCADE would have carried the room along, and the move would have
-- passed in silence, a room in a school that never made it; NO ACTION refuses, and the refusal is the room's
-- key. The room type is a fresh one so that nothing but the room holds it.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  rtype uuid := gen_random_uuid();
  room uuid := gen_random_uuid();
  cname text;
  moved boolean := false;
BEGIN
  INSERT INTO "RoomTypes" (id, "schoolId", name, "updatedAt") VALUES (rtype, pg_temp.tk_id(2, 1), 'TK334 flyttad typ', now());
  INSERT INTO "Rooms" (id, "schoolId", name, "roomTypeId", "updatedAt") VALUES (room, pg_temp.tk_id(2, 1), 'TK334 flyttat rum', rtype, now());
  BEGIN
    UPDATE "RoomTypes" SET "schoolId" = pg_temp.tk_id(1, 1) WHERE id = rtype;
    moved := true;
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS cname = CONSTRAINT_NAME;
  END;
  IF moved THEN
    RAISE EXCEPTION 'tenant keys 334: a room type was moved to another school and its room was %', (SELECT "schoolId" FROM "Rooms" WHERE id = room);
  END IF;
  IF cname IS DISTINCT FROM 'Rooms_roomTypeId_schoolId_fkey' THEN
    RAISE EXCEPTION 'tenant keys 334: moving the room type was refused by % and not by Rooms_roomTypeId_schoolId_fkey', cname;
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Kvittens (F4, 20270117091000), owner checks. What needs the owner: removing a
-- person, a request whose time has been moved, the lock a confirmation takes,
-- and a gallring run.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.kvo_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'kvittens %: got\n%\nwanted\n%', p_label, p_got, p_want;
  END IF;
END $$;
-- A statement the table must refuse, by a fragment of the constraint's name (or the SQLSTATE).
CREATE FUNCTION pg_temp.kvo_refuses(p_sql text, p_fragment text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'kvittens: accepted: %', p_sql;
EXCEPTION WHEN check_violation OR unique_violation OR foreign_key_violation OR not_null_violation THEN
  IF position(p_fragment IN SQLERRM) = 0 AND p_fragment <> SQLSTATE THEN
    RAISE EXCEPTION 'kvittens: % was refused, but not by %: %', p_sql, p_fragment, SQLERRM;
  END IF;
END $$;
-- The school's people by e-mail, and a request written as the owner (no login: the author is given).
CREATE FUNCTION pg_temp.kvo_user(p_email text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM "Users" WHERE email = p_email || '@example.invalid'
$$;
CREATE FUNCTION pg_temp.kvo_request(p_school uuid, p_author uuid, p_title text, p_rule "AckRule", p_pairs text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  req uuid := gen_random_uuid();
  pair text;
BEGIN
  INSERT INTO "AckRequests" (id, "schoolId", "authorId", title, body, rule) VALUES (req, p_school, p_author, p_title, 'Text för ' || p_title, p_rule);
  FOREACH pair IN ARRAY string_to_array(p_pairs, ',') LOOP
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
    VALUES (req, p_school, pg_temp.kvo_user('kv-' || split_part(pair, ':', 1)), pg_temp.kvo_user('kv-' || split_part(pair, ':', 2)));
  END LOOP;
  RETURN req;
END $$;

-- 370o: the constraints, what removing a person takes, and the keys' indexes.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  author uuid;
  req uuid;
  fk record;
BEGIN
  -- An author the owner names is kept, and the name is the person's.
  req := pg_temp.kvo_request(school, full_, 'Ägd', 'ANY', 'p1:g1');
  PERFORM pg_temp.kvo_expect('370o owner''s request keeps its author', (SELECT "authorName" FROM "AckRequests" WHERE id = req), 'Kvittens Full');
  -- Without an author there is no name, and the CHECK says so.
  PERFORM pg_temp.kvo_refuses(format($q$INSERT INTO "AckRequests" ("schoolId", title, body) VALUES (%L, 'T', 'B')$q$, school), 'an_author_has_a_name');
  -- An author of another school is no author of this one's.
  PERFORM pg_temp.kvo_refuses(format($q$INSERT INTO "AckRequests" ("schoolId", "authorId", title, body) VALUES (%L, %L, 'T', 'B')$q$, school, pg_temp.kvo_user('kv-annan-admin')), 'an_author_has_a_name');
  -- A receipt filed under another school than its request's is refused by the composite key.
  PERFORM pg_temp.kvo_refuses(format($q$INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (%L, %L, %L, %L)$q$,
                                     req, (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-annan'), pg_temp.kvo_user('kv-annan-p'), pg_temp.kvo_user('kv-annan-g')), 'AckReceipts_requestId_schoolId_fkey');
  -- A guardian of one school asked about a pupil of another is refused by the keys to Users.
  PERFORM pg_temp.kvo_refuses(format($q$INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (%L, %L, %L, %L)$q$,
                                     req, school, pg_temp.kvo_user('kv-annan-p'), pg_temp.kvo_user('kv-g1')), '_studentId_schoolId_fkey');

  -- Removing the author keeps the request, with the name, and the school.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (school, 'kv-leaving@example.invalid', 'Kvittens', 'Lämnar', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO author;
  req := pg_temp.kvo_request(school, author, 'Lämnarens', 'ANY', 'p1:g1');
  DELETE FROM "Users" WHERE id = author;
  PERFORM pg_temp.kvo_expect('370o a removed author', (SELECT concat_ws('|', "authorId" IS NULL, "schoolId" = school, "authorName") FROM "AckRequests" WHERE id = req), 't|t|Kvittens Lämnar');
  -- Removing a guardian takes their receipts; removing a pupil takes all that ask about the pupil; the request, all under it.
  req := pg_temp.kvo_request(school, full_, 'Tre rader', 'ALL', 'p1:g1,p1:g2,p2:g1');
  DELETE FROM "Users" WHERE id = pg_temp.kvo_user('kv-g2');
  PERFORM pg_temp.kvo_expect('370o a removed guardian', (SELECT count(*)::text FROM "AckReceipts" WHERE "requestId" = req), '2');
  DELETE FROM "Users" WHERE id = pg_temp.kvo_user('kv-p2');
  PERFORM pg_temp.kvo_expect('370o a removed pupil', (SELECT count(*)::text FROM "AckReceipts" WHERE "requestId" = req), '1');
  DELETE FROM "AckRequests" WHERE id = req;
  PERFORM pg_temp.kvo_expect('370o a removed request', (SELECT count(*)::text FROM "AckReceipts" WHERE "requestId" = req), '0');

  -- Every foreign key of the three tables has an index that starts with its columns (the FK index audit).
  FOR fk IN
    SELECT c.conname, c.conrelid::regclass::text AS tbl
      FROM pg_constraint c
     WHERE c.contype = 'f' AND c.conrelid::regclass::text IN ('"AckSettings"', '"AckRequests"', '"AckReceipts"')
       AND NOT EXISTS (
             SELECT 1 FROM pg_index i
              WHERE i.indrelid = c.conrelid AND i.indisvalid
                AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey)
  LOOP
    RAISE EXCEPTION 'kvittens 370o: % on % has no index that starts with its columns', fk.conname, fk.tbl;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid WHERE c.relname IN ('AckSettings', 'AckRequests', 'AckReceipts') AND NOT i.indisvalid) THEN
    RAISE EXCEPTION 'kvittens 370o: an index is invalid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'AckRequests_stamp' AND tgrelid = '"AckRequests"'::regclass AND tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'AckSettings_stamp' AND tgrelid = '"AckSettings"'::regclass AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'kvittens 370o: a stamp is missing or off';
  END IF;

  -- The outcome of a reminder: only a sent one has a time, and only a request with a reminder has an outcome.
  req := pg_temp.kvo_request(school, full_, 'Utfall', 'ANY', 'p1:g1');
  PERFORM pg_temp.kvo_refuses(format($q$UPDATE "AckRequests" SET "reminderSentAt" = now() WHERE id = %L$q$, req), 'only_a_sent_reminder_has_a_time');
  PERFORM pg_temp.kvo_refuses(format($q$UPDATE "AckRequests" SET "reminderOutcome" = 'SENT' WHERE id = %L$q$, req), 'only_a_sent_reminder_has_a_time');
  PERFORM pg_temp.kvo_refuses(format($q$UPDATE "AckRequests" SET "reminderOutcome" = 'STOPPED', "reminderSentAt" = now() WHERE id = %L$q$, req), 'only_a_sent_reminder_has_a_time');
  UPDATE "AckRequests" SET "reminderOutcome" = 'SENT', "reminderSentAt" = now() WHERE id = req;
  UPDATE "AckRequests" SET "reminderOutcome" = 'NOT_NEEDED', "reminderSentAt" = NULL WHERE id = req;
  UPDATE "AckRequests" SET "remindAt" = NULL, "reminderOutcome" = NULL, "reminderSentAt" = NULL WHERE id = req;
  PERFORM pg_temp.kvo_refuses(format($q$UPDATE "AckRequests" SET "reminderOutcome" = 'STOPPED' WHERE id = %L$q$, req), 'a_reminder_was_due');
END $$;
ROLLBACK;

-- 370o: the limits. A person writes ten requests an hour and a school 20 000 receipts a day (KV429, KV428),
-- as a logged-in writer; the owner (this script, a migration) is not counted against and writes as it likes. The
-- claims are set under the owner so the statement runs the triggers as a login would; the policies are the
-- policy suite's (370).
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-annan');
  full_ uuid := pg_temp.kvo_user('kv-full');
  req uuid;
  i integer;
BEGIN
  -- Ten requests made the owner's way, an hour and a half ago, count for nothing when the person is logged in.
  FOR i IN 1..10 LOOP
    req := pg_temp.kvo_request(school, full_, 'Gammal ' || i, 'ANY', 'p1:g1');
    UPDATE "AckRequests" SET "createdAt" = now() - interval '90 minutes' WHERE id = req;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  FOR i IN 1..10 LOOP
    INSERT INTO "AckRequests" ("schoolId", title, body) VALUES (school, 'Ny ' || i, 'B');
  END LOOP;
  BEGIN
    INSERT INTO "AckRequests" ("schoolId", title, body) VALUES (school, 'Elfte', 'B');
    RAISE EXCEPTION 'kvittens 370o: an eleventh request in an hour was written';
  EXCEPTION WHEN SQLSTATE 'KV429' THEN NULL;
  END;
  -- The window moves: when the oldest of the ten is more than an hour old the person writes again.
  UPDATE "AckRequests" SET "createdAt" = now() - interval '61 minutes' WHERE title = 'Ny 1';
  INSERT INTO "AckRequests" ("schoolId", title, body) VALUES (school, 'Efter en timme', 'B');
  -- The limit is per person: a colleague writes on, and so does the person in no other school's count.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000008')::text, true);
  INSERT INTO "AckRequests" ("schoolId", title, body) VALUES (school, 'Kollegan', 'B');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000031')::text, true);
  FOR i IN 1..10 LOOP
    INSERT INTO "AckRequests" ("schoolId", title, body) VALUES (other, 'Annans ' || i, 'B');
  END LOOP;
  -- And the owner is not a person: no claims, no count, any number.
  PERFORM set_config('request.jwt.claims', '', true);
  FOR i IN 1..12 LOOP
    PERFORM pg_temp.kvo_request(school, full_, 'Ägarens ' || i, 'ANY', 'p1:g1');
  END LOOP;
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-annan');
  t3 uuid := pg_temp.kvo_user('kv-t3');
  req uuid;
BEGIN
  -- A school's day: 19 999 receipts the owner's way (1 000 requests, twenty receipts each less one), then a person
  -- asks for one more (the 20 000th, which is allowed) and one more still (refused, with nothing written).
  INSERT INTO "AckRequests" (id, "schoolId", "authorId", title, body)
  SELECT gen_random_uuid(), school, t3, 'Dygn ' || g, 'B' FROM generate_series(1, 1000) g;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  SELECT q.id, school, p.id, gu.id
    FROM (SELECT id FROM "AckRequests" WHERE "schoolId" = school AND title LIKE 'Dygn %') q
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'STUDENT' AND email LIKE 'kv-p_@example.invalid') p
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'GUARDIAN' AND email LIKE 'kv-g_@example.invalid') gu
   LIMIT 19999;
  PERFORM pg_temp.kvo_expect('370o the owner''s day', (SELECT count(*)::text FROM "AckReceipts" WHERE "schoolId" = school AND "createdAt" > now() - interval '24 hours'), '19999');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Dagens', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'));
  BEGIN
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
    VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g2')), (req, school, pg_temp.kvo_user('kv-p3'), pg_temp.kvo_user('kv-g3'));
    RAISE EXCEPTION 'kvittens 370o: a school''s 20 002nd receipt in a day was written';
  EXCEPTION WHEN SQLSTATE 'KV428' THEN NULL;
  END;
  -- The statement was refused whole: neither of its rows is there.
  PERFORM pg_temp.kvo_expect('370o a refused statement writes nothing', (SELECT count(*)::text FROM "AckReceipts" WHERE "requestId" = req), '1');
  -- Another school is another count; and the same school writes again when the day has moved on.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000031')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), other, 'Annans dag', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, other, pg_temp.kvo_user('kv-annan-p'), pg_temp.kvo_user('kv-annan-g'));
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE "AckReceipts" SET "createdAt" = now() - interval '25 hours' WHERE "schoolId" = school AND "requestId" IN (SELECT id FROM "AckRequests" WHERE title LIKE 'Dygn %');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  VALUES ((SELECT id FROM "AckRequests" WHERE title = 'Dagens'), school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g2'));
END $$;
ROLLBACK;

-- 372o: what a confirmation locks on the guardian's links. A link that is removed waits for the
-- confirmation (FOR KEY SHARE) or is gone before it, and the confirmation then refuses (KV410): the
-- row locks of the transaction show as its xmax. The request's own lock (FOR SHARE, against the
-- reminder pass's FOR UPDATE SKIP LOCKED) cannot be read this way, since writing its receipts has
-- key-shared it already: the adapter probe (probe-kvittens.ts) holds a confirmation open on one
-- connection and runs the pass on another.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  req uuid;
  me text := pg_current_xact_id()::xid::text;
  g1 uuid := pg_temp.kvo_user('kv-g1');
BEGIN
  req := pg_temp.kvo_request(school, pg_temp.kvo_user('kv-full'), 'Lås', 'ALL', 'p1:g1,p2:g1');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000021')::text, true);
  IF EXISTS (SELECT 1 FROM "GuardianStudents" WHERE xmax::text = me) THEN
    RAISE EXCEPTION 'kvittens 372o: a link was locked before the confirmation';
  END IF;
  PERFORM app.ack_confirm(req);
  PERFORM pg_temp.kvo_expect('372o the guardian''s links are key-shared',
    (SELECT string_agg((xmax::text = me)::text, ',' ORDER BY "studentId") FROM "GuardianStudents" WHERE "guardianId" = g1), 'true,true');
  IF (SELECT count(*) FROM "GuardianStudents" WHERE xmax::text = me) <> 2 THEN
    RAISE EXCEPTION 'kvittens 372o: a confirmation locked a link that is not the guardian''s, or too few';
  END IF;
END $$;
ROLLBACK;

-- 372o: a confirmation marks the guardian's own notices about the request as read (the request and the
-- reminder: nothing is left to do), and no others: not another request's, not another type's that happens to
-- carry the id, not the other guardian's.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  g1 uuid := pg_temp.kvo_user('kv-g1');
  g2 uuid := pg_temp.kvo_user('kv-g2');
  req uuid;
  other_req uuid;
  first_read timestamptz;
  seen text;
BEGIN
  req := pg_temp.kvo_request(school, full_, 'Läst', 'ANY', 'p1:g1,p1:g2');
  other_req := pg_temp.kvo_request(school, full_, 'Annan', 'ANY', 'p1:g1');
  INSERT INTO "Notifications" ("schoolId", "userId", type, meta) VALUES
    (school, g1, 'ACK_REQUESTED', jsonb_build_object('requestId', req, 'title', 'Läst')),
    (school, g1, 'ACK_REMINDER', jsonb_build_object('requestId', req, 'title', 'Läst')),
    (school, g1, 'ACK_REQUESTED', jsonb_build_object('requestId', other_req, 'title', 'Annan')),
    (school, g1, 'LESSON_CANCELLED', jsonb_build_object('requestId', req)),
    (school, g2, 'ACK_REQUESTED', jsonb_build_object('requestId', req, 'title', 'Läst'));
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000021')::text, true);
  PERFORM app.ack_confirm(req);
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT string_agg((CASE n."userId" WHEN g1 THEN 'g1' ELSE 'g2' END) || ' ' || n.type::text || ' ' || coalesce(n.meta ->> 'title', '-') || ' ' || (n."readAt" IS NOT NULL)::text,
                    E'\n' ORDER BY n."userId" = g1 DESC, n.type::text, n.meta ->> 'title')
    INTO seen FROM "Notifications" n WHERE n."schoolId" = school AND n.type IN ('ACK_REQUESTED', 'ACK_REMINDER', 'LESSON_CANCELLED');
  PERFORM pg_temp.kvo_expect('372o which notices a confirmation reads', seen,
    E'g1 ACK_REMINDER Läst true\ng1 ACK_REQUESTED Annan false\ng1 ACK_REQUESTED Läst true\ng1 LESSON_CANCELLED - false\ng2 ACK_REQUESTED Läst false');
  -- A second tap changes nothing, the time of the reading included.
  SELECT min("readAt") INTO first_read FROM "Notifications" WHERE "userId" = g1 AND type = 'ACK_REMINDER';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000021')::text, true);
  PERFORM app.ack_confirm(req);
  PERFORM set_config('request.jwt.claims', '', true);
  IF (SELECT min("readAt") FROM "Notifications" WHERE "userId" = g1 AND type = 'ACK_REMINDER') IS DISTINCT FROM first_read THEN
    RAISE EXCEPTION 'kvittens 372o: a second tap moved the time a notice was read';
  END IF;
END $$;
ROLLBACK;

-- 373o: the reminder. Which guardians, how many, how each request ends, and never twice. A request is made due
-- by moving its time, which no role may do. The pass is the job's: no claims here, as the delivery's door has none.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-annan');
  full_ uuid := pg_temp.kvo_user('kv-full');
  q1 uuid; q2 uuid; q3 uuid; q4 uuid; q5 uuid; q6 uuid; q7 uuid; q9 uuid; q10 uuid; q11 uuid;
  told text;
  n integer;
  ids uuid[];
  mine uuid[];
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (school, true, 2), (other, true, 2)
    ON CONFLICT ("schoolId") DO UPDATE SET enabled = true, "remindAfterDays" = 2;
  -- Q1  ALL, P1 asks G1 and G2, P2 asks G1: due, nobody has confirmed.
  q1 := pg_temp.kvo_request(school, full_, 'Q1', 'ALL', 'p1:g1,p1:g2,p2:g1');
  -- Q2  ANY, P1 asks G1 and G2: due, G1 has confirmed so the pupil is met, and G2 is reminded all the same:
  --     whether the other guardian has answered is not something a missing reminder may tell.
  q2 := pg_temp.kvo_request(school, full_, 'Q2', 'ANY', 'p1:g1,p1:g2');
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = q2 AND "guardianId" = pg_temp.kvo_user('kv-g1');
  -- Q3  ALL, P1 asks G1 and G2: due, G2 has confirmed, so G1 alone is asked.
  q3 := pg_temp.kvo_request(school, full_, 'Q3', 'ALL', 'p1:g1,p1:g2');
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = q3 AND "guardianId" = pg_temp.kvo_user('kv-g2');
  -- Q4  not yet due (two days off).
  q4 := pg_temp.kvo_request(school, full_, 'Q4', 'ALL', 'p3:g3');
  -- Q5  due 40 days ago: closed without a word.
  q5 := pg_temp.kvo_request(school, full_, 'Q5', 'ALL', 'p3:g3');
  -- Q6  ALL, P4's only guardian has no link any more: nobody to ask.
  q6 := pg_temp.kvo_request(school, full_, 'Q6', 'ALL', 'p4:g4');
  DELETE FROM "GuardianStudents" WHERE "guardianId" = pg_temp.kvo_user('kv-g4') AND "studentId" = pg_temp.kvo_user('kv-p4');
  -- Q7  the other school's, due: told in its own school, to its own guardian.
  q7 := pg_temp.kvo_request(other, pg_temp.kvo_user('kv-annan-admin'), 'Q7', 'ALL', 'annan-p:annan-g');
  -- Q9  due, stopped by its author before the pass: nobody is told.
  q9 := pg_temp.kvo_request(school, full_, 'Q9', 'ANY', 'p3:g3');
  -- Q10 due, everybody has confirmed: nothing to remind.
  q10 := pg_temp.kvo_request(school, full_, 'Q10', 'ANY', 'p3:g3');
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = q10;
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id IN (q1, q2, q3, q6, q7, q9, q10);
  UPDATE "AckRequests" SET "remindAt" = now() - interval '40 days' WHERE id = q5;
  mine := ARRAY[q1, q2, q3, q4, q5, q6, q7, q9, q10];
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  PERFORM pg_temp.kvo_expect('373o stopped before the pass', app.ack_stop_reminder(q9)::text, 'STOPPED');
  PERFORM set_config('request.jwt.claims', '', true);

  -- The queue: what is due and not dealt with, the oldest first, bounded; nothing of Q4 (not yet), Q9 (stopped).
  SELECT array_agg(r.request_id ORDER BY r.ord) INTO ids FROM (SELECT d.request_id, row_number() OVER () AS ord FROM app.ack_remind_queue(100) d) r;
  IF NOT (ids @> ARRAY[q1, q2, q3, q5, q6, q7, q10]) OR q4 = ANY (ids) OR q9 = ANY (ids) THEN
    RAISE EXCEPTION 'kvittens 373o: the queue is not what is due and not dealt with';
  END IF;
  -- Oldest first: Q5 (forty days) before the ones that fell due an hour ago.
  IF array_position(ids, q5) > least(array_position(ids, q1), array_position(ids, q2), array_position(ids, q3), array_position(ids, q6), array_position(ids, q7), array_position(ids, q10)) THEN
    RAISE EXCEPTION 'kvittens 373o: the queue does not begin with the oldest (Q5, forty days)';
  END IF;
  IF (SELECT count(*) FROM app.ack_remind_queue(2)) <> 2 OR (SELECT count(*) FROM app.ack_remind_queue(0)) <> 0 THEN
    RAISE EXCEPTION 'kvittens 373o: the queue does not keep to its bound';
  END IF;

  -- A logged-in caller is handed nothing from either step, and writes nothing, with these due.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000021')::text, true);
  IF EXISTS (SELECT 1 FROM app.ack_remind_queue(100)) OR EXISTS (SELECT 1 FROM app.ack_remind_request(q1)) THEN
    RAISE EXCEPTION 'kvittens 373o: a guardian was handed the queue or a reminder';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  IF EXISTS (SELECT 1 FROM app.ack_remind_queue(100)) OR EXISTS (SELECT 1 FROM app.ack_remind_request(q1)) THEN
    RAISE EXCEPTION 'kvittens 373o: an administrator was handed the queue or a reminder';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  IF (SELECT "reminderOutcome" FROM "AckRequests" WHERE id = q1) IS NOT NULL OR EXISTS (SELECT 1 FROM "Notifications" WHERE type = 'ACK_REMINDER') THEN
    RAISE EXCEPTION 'kvittens 373o: a logged-in caller moved the pass';
  END IF;

  -- The pass, a request at a time: Q1 tells G1 once (two children) and G2; Q2 tells G2; Q3 tells G1; Q7 the other school's guardian.
  SELECT string_agg(r.title || ' ' || substr(u.email, 4, 3) || ' ' || (r.school_id = a."schoolId")::text || ' ' || (r.email = u.email)::text,
                    ', ' ORDER BY r.title, u.email)
    INTO told
    FROM (SELECT d.notification_id, d.user_id, d.school_id, d.email, d.meta ->> 'title' AS title
            FROM unnest(ARRAY[q1, q2, q3, q4, q5, q6, q7, q9, q10]) AS due(request_id), LATERAL app.ack_remind_request(due.request_id) d) r
    JOIN "Users" u ON u.id = r.user_id
    JOIN "AckRequests" a ON a.title = r.title AND a."schoolId" = r.school_id;
  PERFORM pg_temp.kvo_expect('373o who is reminded', told, 'Q1 g1@ true true, Q1 g2@ true true, Q2 g2@ true true, Q3 g1@ true true, Q7 ann true true');
  PERFORM pg_temp.kvo_expect('373o the notices written',
    (SELECT string_agg(n.type::text || ' ' || (n.meta ->> 'title'), ', ' ORDER BY n.meta ->> 'title', n."userId"::text) FROM "Notifications" n WHERE n.type = 'ACK_REMINDER'),
    'ACK_REMINDER Q1, ACK_REMINDER Q1, ACK_REMINDER Q2, ACK_REMINDER Q3, ACK_REMINDER Q7');

  -- Receipts marked: all of Q1's, G2's of Q2, only G1's of Q3, none of Q4, Q5, Q6, Q9, Q10.
  PERFORM pg_temp.kvo_expect('373o receipts reminded',
    (SELECT string_agg(q.title || ':' || (SELECT count(*) FROM "AckReceipts" r WHERE r."requestId" = q.id AND r."remindedAt" IS NOT NULL), ' ' ORDER BY q.title COLLATE "C")
       FROM "AckRequests" q WHERE q.id IN (q1, q2, q3, q4, q5, q6, q7, q9, q10)),
    'Q1:3 Q10:0 Q2:1 Q3:1 Q4:0 Q5:0 Q6:0 Q7:1 Q9:0');
  -- How each ended, and a time only where something was sent.
  PERFORM pg_temp.kvo_expect('373o how the reminders ended',
    (SELECT string_agg(q.title || ':' || coalesce(q."reminderOutcome"::text, '-') || ':' || (q."reminderSentAt" IS NOT NULL)::text, ' ' ORDER BY q.title COLLATE "C")
       FROM "AckRequests" q WHERE q.id IN (q1, q2, q3, q4, q5, q6, q7, q9, q10)),
    'Q1:SENT:true Q10:NOT_NEEDED:false Q2:SENT:true Q3:SENT:true Q4:-:false Q5:LAPSED:false Q6:NOT_NEEDED:false Q7:SENT:true Q9:STOPPED:false');
  -- Never twice: none of these is in the queue again, and the request is not asked again by name.
  SELECT array_agg(d.request_id) INTO ids FROM app.ack_remind_queue(1000) d WHERE d.request_id = ANY (mine);
  IF ids IS NOT NULL THEN RAISE EXCEPTION 'kvittens 373o: a second queue has % of these requests, wanted none', ids; END IF;
  SELECT count(*) INTO n FROM app.ack_remind_request(q1);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 373o: a second pass over Q1 reminded % guardians', n; END IF;
  -- Even a request opened again (which no role may do) asks nobody twice: the receipt remembers, and it ends as needing no one.
  UPDATE "AckRequests" SET "reminderOutcome" = NULL, "reminderSentAt" = NULL WHERE id IN (q1, q3);
  SELECT count(*) INTO n FROM (SELECT * FROM app.ack_remind_request(q1) UNION ALL SELECT * FROM app.ack_remind_request(q3)) x;
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 373o: a request opened again reminded % guardians who had been reminded', n; END IF;
  IF (SELECT string_agg("reminderOutcome"::text, ',') FROM "AckRequests" WHERE id IN (q1, q3)) <> 'NOT_NEEDED,NOT_NEEDED' THEN
    RAISE EXCEPTION 'kvittens 373o: a request opened again did not end as needing no reminder';
  END IF;
  -- Q4 comes due: it is told then, and only then.
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 minute' WHERE id = q4;
  SELECT count(*) INTO n FROM app.ack_remind_request(q4);
  IF n <> 1 THEN RAISE EXCEPTION 'kvittens 373o: Q4 reminded % guardians when it came due', n; END IF;
  -- A request that is not due, one that does not exist and a null are nothing.
  q11 := pg_temp.kvo_request(school, full_, 'Q11', 'ANY', 'p3:g3');
  IF EXISTS (SELECT 1 FROM app.ack_remind_request(q11)) OR EXISTS (SELECT 1 FROM app.ack_remind_request(gen_random_uuid())) OR EXISTS (SELECT 1 FROM app.ack_remind_request(NULL)) THEN
    RAISE EXCEPTION 'kvittens 373o: a request that is not due, or no request, was reminded';
  END IF;
  -- A school with no reminder (NULL days) gets a request with no time and is never told.
  UPDATE "AckSettings" SET "remindAfterDays" = NULL WHERE "schoolId" = school;
  q4 := pg_temp.kvo_request(school, full_, 'Q8', 'ANY', 'p3:g3');
  IF (SELECT "remindAt" FROM "AckRequests" WHERE id = q4) IS NOT NULL THEN RAISE EXCEPTION 'kvittens 373o: a school with no reminder gave a request a time'; END IF;
  IF EXISTS (SELECT 1 FROM app.ack_remind_queue(100) d WHERE d.request_id = q4) OR EXISTS (SELECT 1 FROM app.ack_remind_request(q4)) THEN
    RAISE EXCEPTION 'kvittens 373o: a request with no reminder time was reminded';
  END IF;
END $$;
ROLLBACK;

-- 373o: turning kvittens off stops the reminders of the school's requests whose time comes while it is off, for good:
-- turned on again, the pass does not send what fell due in between (OFF), and a request not yet due is reminded as before.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  due_ uuid; later uuid; n integer;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (school, true, 2)
    ON CONFLICT ("schoolId") DO UPDATE SET enabled = true, "remindAfterDays" = 2;
  due_ := pg_temp.kvo_request(school, full_, 'Av 1', 'ANY', 'p1:g1');
  later := pg_temp.kvo_request(school, full_, 'Av 2', 'ANY', 'p3:g3');
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id = due_;
  UPDATE "AckSettings" SET enabled = false WHERE "schoolId" = school;
  SELECT count(*) INTO n FROM app.ack_remind_request(due_);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 373o: % guardians were reminded in a school that has turned kvittens off', n; END IF;
  PERFORM pg_temp.kvo_expect('373o a reminder that fell due while off', (SELECT "reminderOutcome"::text FROM "AckRequests" WHERE id = due_), 'OFF');
  UPDATE "AckSettings" SET enabled = true WHERE "schoolId" = school;
  SELECT count(*) INTO n FROM app.ack_remind_request(due_);
  IF n <> 0 OR EXISTS (SELECT 1 FROM app.ack_remind_queue(100) d WHERE d.request_id = due_) THEN
    RAISE EXCEPTION 'kvittens 373o: turned on again, the reminder that fell due while off was sent';
  END IF;
  -- The one that came due after it was turned on again is reminded.
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 minute' WHERE id = later;
  SELECT count(*) INTO n FROM app.ack_remind_request(later);
  IF n <> 1 THEN RAISE EXCEPTION 'kvittens 373o: a request that came due with kvittens on reminded % guardians', n; END IF;
END $$;
ROLLBACK;

-- 374o: gallring. A request goes with the school's choice for NOTIFICATIONS, by the day it was
-- made, with the receipts under it, in the same batch as the notices.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-annan');
  admin uuid := pg_temp.kvo_user('kv-full');
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  old1 uuid; old2 uuid; recent uuid; foreign_ uuid;
  run uuid;
  n integer;
  counts jsonb;
  tbls text[];
BEGIN
  old1 := pg_temp.kvo_request(school, admin, 'Gammal 1', 'ALL', 'p1:g1,p1:g2,p2:g1');
  old2 := pg_temp.kvo_request(school, admin, 'Gammal 2', 'ANY', 'p3:g3');
  recent := pg_temp.kvo_request(school, admin, 'Ny', 'ANY', 'p3:g3');
  foreign_ := pg_temp.kvo_request(other, pg_temp.kvo_user('kv-annan-admin'), 'Annans gamla', 'ANY', 'annan-p:annan-g');
  UPDATE "AckRequests" SET "createdAt" = now() - interval '900 days' WHERE id IN (old1, foreign_);
  UPDATE "AckRequests" SET "createdAt" = now() - interval '400 days' WHERE id = old2;
  UPDATE "AckRequests" SET "createdAt" = now() - interval '30 days' WHERE id = recent;
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (school, 'NOTIFICATIONS', 'PURGE_AFTER', 12, 'KV 374', admin, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";

  -- What is due, as the one predicate answers it: the two old requests of this school, under NOTIFICATIONS and nothing else.
  SELECT array_agg(DISTINCT d.tbl) INTO tbls FROM app.gallring_due(school, 'NOTIFICATIONS', today - 365, today) d WHERE d.tbl = 'AckRequests';
  IF tbls IS DISTINCT FROM ARRAY['AckRequests'] THEN RAISE EXCEPTION 'kvittens 374o: the kinds due are %', tbls; END IF;
  IF (SELECT count(*) FROM app.gallring_due(school, 'NOTIFICATIONS', today - 365, today) d WHERE d.tbl = 'AckRequests') <> 2
     OR NOT EXISTS (SELECT 1 FROM app.gallring_due(school, 'NOTIFICATIONS', today - 365, today) d WHERE d.id = old1)
     OR NOT EXISTS (SELECT 1 FROM app.gallring_due(school, 'NOTIFICATIONS', today - 365, today) d WHERE d.id = old2) THEN
    RAISE EXCEPTION 'kvittens 374o: not the two requests made before the cutoff are due';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['ATTENDANCE', 'ABSENCE_REPORTS', 'LEAVE_REQUESTS', 'CHANGE_LOGS', 'ABSENCE_REASONS', 'ACCESS_LOG', 'COVER_REQUESTS']::"RetentionDataType"[]) t
              WHERE EXISTS (SELECT 1 FROM app.gallring_due(school, t, today - 365, today) d WHERE d.tbl = 'AckRequests')) THEN
    RAISE EXCEPTION 'kvittens 374o: the requests are due under another kind than NOTIFICATIONS';
  END IF;
  IF EXISTS (SELECT 1 FROM app.gallring_due(other, 'NOTIFICATIONS', today - 365, today) d WHERE d.id IN (old1, old2)) THEN
    RAISE EXCEPTION 'kvittens 374o: a school''s requests are due under another school''s run';
  END IF;

  -- The night: the two old requests go with their five receipts; the recent one and the other school's stay.
  run := app.gallring_begin(school, now());
  LOOP
    n := app.gallring_purge(run, 'NOTIFICATIONS', 1);
    EXIT WHEN n = 0;
  END LOOP;
  PERFORM app.gallring_finish(run, '{}', now());
  PERFORM pg_temp.kvo_expect('374o what is left',
    (SELECT string_agg(q.title || ':' || (SELECT count(*) FROM "AckReceipts" r WHERE r."requestId" = q.id), ' ' ORDER BY q.title) FROM "AckRequests" q WHERE q.id IN (old1, old2, recent, foreign_)),
    'Annans gamla:1 Ny:1');
  SELECT g.counts INTO counts FROM "GallringRuns" g WHERE g.id = run;
  IF (counts ->> 'NOTIFICATIONS')::integer <> 2 THEN RAISE EXCEPTION 'kvittens 374o: the run counts % under NOTIFICATIONS, not the two requests', counts ->> 'NOTIFICATIONS'; END IF;

  -- The batch is shared with the notices: with a budget of one the run is not complete until nothing is left.
  old1 := pg_temp.kvo_request(school, admin, 'Gammal 3', 'ANY', 'p3:g3');
  old2 := pg_temp.kvo_request(school, admin, 'Gammal 4', 'ANY', 'p3:g3');
  UPDATE "AckRequests" SET "createdAt" = now() - interval '800 days' WHERE id IN (old1, old2);
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'NOTIFICATIONS', 1) <> 1 THEN RAISE EXCEPTION 'kvittens 374o: a batch of one took more or less than one request'; END IF;
  IF (SELECT (complete ->> 'NOTIFICATIONS')::boolean FROM "GallringRuns" WHERE id = run) THEN
    RAISE EXCEPTION 'kvittens 374o: a full batch said nothing was left';
  END IF;
  IF app.gallring_purge(run, 'NOTIFICATIONS', 1) <> 1 OR app.gallring_purge(run, 'NOTIFICATIONS', 1) <> 0 THEN
    RAISE EXCEPTION 'kvittens 374o: the second request was not taken in the next batch';
  END IF;
  PERFORM app.gallring_finish(run, '{}', now());

  -- KEEP stops it at once.
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, reference, "decidedById", "decidedAt")
  VALUES (school, 'NOTIFICATIONS', 'KEEP', 'KV 374 keep', admin, now() - interval '1 hour');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  old1 := pg_temp.kvo_request(school, admin, 'Gammal 5', 'ANY', 'p3:g3');
  UPDATE "AckRequests" SET "createdAt" = now() - interval '800 days' WHERE id = old1;
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'NOTIFICATIONS', 100) <> 0 THEN RAISE EXCEPTION 'kvittens 374o: a school that keeps its notices lost a request'; END IF;
  PERFORM app.gallring_finish(run, '{}', now());
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Kvittens, after the review of F4 (20270119090000), owner checks.
--
--   380o  a reminder that has gone is marked as mailed by the delivery, and by nobody else
--   381o  a sender's share of the school's day (KV427) beside the school's own (KV428)
-- ---------------------------------------------------------------------------

-- 380o: app.ack_reminder_mirrored. The delivery's door sets no claims, and the function answers nothing to a login
-- that resolves to a person. Only a SENT reminder is marked, once; the first time stands.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  sent uuid; unconfirmed uuid; nobody uuid; scheduled uuid; stopped uuid;
  first_time timestamptz;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (school, true, 2)
    ON CONFLICT ("schoolId") DO UPDATE SET enabled = true, "remindAfterDays" = 2;
  -- SENT: due, G1 has not confirmed, so G1 is reminded.
  sent := pg_temp.kvo_request(school, full_, 'Skickad', 'ANY', 'p1:g1');
  -- NOT_NEEDED: due, but everybody has confirmed.
  nobody := pg_temp.kvo_request(school, full_, 'Ingen kvar', 'ANY', 'p3:g3');
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = nobody;
  -- Not yet due, and one that is stopped before the pass.
  scheduled := pg_temp.kvo_request(school, full_, 'Inte än', 'ANY', 'p1:g2');
  stopped := pg_temp.kvo_request(school, full_, 'Stoppad', 'ANY', 'p2:g1');
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id IN (sent, nobody, stopped);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  PERFORM app.ack_stop_reminder(stopped);
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM count(*) FROM app.ack_remind_request(sent);
  PERFORM count(*) FROM app.ack_remind_request(nobody);
  PERFORM pg_temp.kvo_expect('380o the pass', (SELECT string_agg(title || ':' || coalesce("reminderOutcome"::text, '-') || ':' || ("reminderMirroredAt" IS NOT NULL), ' ' ORDER BY title COLLATE "C")
                                                 FROM "AckRequests" WHERE id IN (sent, nobody, scheduled, stopped)),
                             'Ingen kvar:NOT_NEEDED:false Inte än:-:false Skickad:SENT:false Stoppad:STOPPED:false');

  -- A login that resolves to a person marks nothing, whoever they are.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  PERFORM app.ack_reminder_mirrored(sent);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000021')::text, true);
  PERFORM app.ack_reminder_mirrored(sent);
  PERFORM pg_temp.kvo_expect('380o a person marks', (SELECT ("reminderMirroredAt" IS NOT NULL)::text FROM "AckRequests" WHERE id = sent), 'false');

  -- The delivery's door (no claims) marks the SENT reminder, and nothing else.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM app.ack_reminder_mirrored(sent);
  PERFORM app.ack_reminder_mirrored(nobody);
  PERFORM app.ack_reminder_mirrored(scheduled);
  PERFORM app.ack_reminder_mirrored(stopped);
  PERFORM app.ack_reminder_mirrored(gen_random_uuid());
  PERFORM pg_temp.kvo_expect('380o the delivery marks', (SELECT string_agg(title || ':' || ("reminderMirroredAt" IS NOT NULL), ' ' ORDER BY title COLLATE "C") FROM "AckRequests" WHERE id IN (sent, nobody, scheduled, stopped)),
                             'Ingen kvar:false Inte än:false Skickad:true Stoppad:false');
  IF (SELECT "reminderMirroredAt" FROM "AckRequests" WHERE id = sent) < (SELECT "reminderSentAt" FROM "AckRequests" WHERE id = sent) THEN
    RAISE EXCEPTION 'kvittens 380o: the mail went before the notices were written';
  END IF;

  -- Marked once: a second word from the delivery does not move the time.
  first_time := (SELECT "reminderMirroredAt" FROM "AckRequests" WHERE id = sent);
  PERFORM pg_sleep(0.02);
  PERFORM app.ack_reminder_mirrored(sent);
  IF (SELECT "reminderMirroredAt" FROM "AckRequests" WHERE id = sent) IS DISTINCT FROM first_time THEN
    RAISE EXCEPTION 'kvittens 380o: a second mark moved the time';
  END IF;

  -- The table says the same as the function: the column is only on a SENT reminder.
  PERFORM pg_temp.kvo_refuses(format($q$UPDATE "AckRequests" SET "reminderMirroredAt" = now() WHERE id = %L$q$, nobody), 'only_a_sent_reminder_is_mirrored');
  PERFORM pg_temp.kvo_refuses(format($q$UPDATE "AckRequests" SET "reminderMirroredAt" = now() WHERE id = %L$q$, scheduled), 'only_a_sent_reminder_is_mirrored');
  PERFORM pg_temp.kvo_refuses(format($q$UPDATE "AckRequests" SET "reminderOutcome" = 'STOPPED' WHERE id = %L$q$, sent), 'only_a_sent_reminder');
END $$;
ROLLBACK;

-- 381o: the limits' numbers, and a sender's share. The numbers are the function's, and they keep the proportions the
-- share was chosen for: no sender alone, and no two administrators, can use the school's day; an administrator's share
-- holds a whole-school request of the largest school we count on (2 600 pupils, 2.2 guardians: 5 720 receipts); a
-- teacher's holds fifteen requests to a class of sixty (132 receipts each). An unknown kind is an error, never "no limit".
BEGIN;
DO $$
DECLARE
  school_ integer := app.ack_day_limit('SCHOOL');
  admin_ integer := app.ack_day_limit('SCHOOL_ADMIN');
  teacher_ integer := app.ack_day_limit('TEACHER');
BEGIN
  PERFORM pg_temp.kvo_expect('381o the numbers', school_ || '/' || admin_ || '/' || teacher_, '20000/8000/2000');
  IF NOT (2 * admin_ < school_ AND 3 * admin_ >= school_) THEN
    RAISE EXCEPTION 'kvittens 381o: two administrators can use the school''s day, or three cannot';
  END IF;
  IF NOT (admin_ >= 5720 AND teacher_ >= 15 * 132 AND teacher_ < admin_) THEN
    RAISE EXCEPTION 'kvittens 381o: a share is too small for what it was chosen to hold';
  END IF;
  BEGIN
    PERFORM app.ack_day_limit('GUARDIAN');
    RAISE EXCEPTION 'kvittens 381o: an unknown kind has a limit';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'ACK_UNKNOWN_LIMIT%' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK;

-- 381o: a teacher's share. Her requests of the last day count, whoever wrote their rows; the owner (no login) is not
-- counted against and brings her to 1 996 of her 2 000, five hours ago, so the hour's limit is not in play. A request
-- of four receipts (all her own pupils have: P1 with G1 and G2, P2 with G1, P4 with G4) makes the 2 000th, which is
-- allowed; one more is refused whole (KV427) and writes nothing.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  m1 uuid := pg_temp.kvo_user('kv-m1');
  req uuid;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled) VALUES (school, true) ON CONFLICT ("schoolId") DO UPDATE SET enabled = true;
  INSERT INTO "AckRequests" (id, "schoolId", "authorId", title, body, "createdAt")
  SELECT gen_random_uuid(), school, m1, 'Andel ' || g, 'B', now() - interval '5 hours' FROM generate_series(1, 100) g;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  SELECT q.id, school, p.id, gu.id
    FROM (SELECT id FROM "AckRequests" WHERE "schoolId" = school AND title LIKE 'Andel %') q
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'STUDENT' AND email LIKE 'kv-p_@example.invalid') p
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'GUARDIAN' AND email LIKE 'kv-g_@example.invalid') gu
   LIMIT 1996;
  PERFORM pg_temp.kvo_expect('381o the owner''s rows', (SELECT count(*)::text FROM "AckReceipts" r JOIN "AckRequests" q ON q.id = r."requestId" WHERE q."authorId" = m1 AND q.title LIKE 'Andel %'), '1996');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000006')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Den 2 000:e', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1')), (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g2')),
         (req, school, pg_temp.kvo_user('kv-p2'), pg_temp.kvo_user('kv-g1')), (req, school, pg_temp.kvo_user('kv-p4'), pg_temp.kvo_user('kv-g4'));
  PERFORM pg_temp.kvo_expect('381o her day is full', (SELECT count(*)::text FROM "AckReceipts" r JOIN "AckRequests" q ON q.id = r."requestId" WHERE q."authorId" = m1), '2000');

  -- One more, in a request of its own: refused, and the request with it.
  BEGIN
    INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Över andelen', 'B') RETURNING id INTO req;
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'));
    RAISE EXCEPTION 'kvittens 381o: a teacher''s 2 001st receipt in a day was written';
  EXCEPTION WHEN SQLSTATE 'KV427' THEN NULL;
  END;
  PERFORM pg_temp.kvo_expect('381o a refused share writes nothing', (SELECT count(*)::text FROM "AckRequests" WHERE title = 'Över andelen'), '0');

  -- The share is hers: a colleague mentoring the other class, and an administrator, write on; and the school has room.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000007')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Kollegan', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p3'), pg_temp.kvo_user('kv-g3'));
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Administratören', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'));
  -- The share moves with the day: when her requests are more than 24 hours old she writes again.
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE "AckRequests" SET "createdAt" = now() - interval '25 hours' WHERE "authorId" = m1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000006')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Nästa dygn', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'));
END $$;
ROLLBACK;

-- 381o: an administrator's share, 8 000, and the order of the two limits. Her rows brought to 7 995 the owner's way; a
-- request of five (P1 with G1 and G2, P2 with G1, P3 with G3, P4 with G4) is the 8 000th; one more is refused (KV427).
-- Then the school's day is brought past 20 000 with a teacher's rows, and the administrator, over her own share as well,
-- is told it is her share (the sender's first); a mentor with room of her own is told it is the school's (KV428).
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  t3 uuid := pg_temp.kvo_user('kv-t3');
  req uuid;
  got text;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled) VALUES (school, true) ON CONFLICT ("schoolId") DO UPDATE SET enabled = true;
  INSERT INTO "AckRequests" (id, "schoolId", "authorId", title, body, "createdAt")
  SELECT gen_random_uuid(), school, full_, 'Admin ' || g, 'B', now() - interval '5 hours' FROM generate_series(1, 400) g;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  SELECT q.id, school, p.id, gu.id
    FROM (SELECT id FROM "AckRequests" WHERE "schoolId" = school AND title LIKE 'Admin %') q
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'STUDENT' AND email LIKE 'kv-p_@example.invalid') p
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'GUARDIAN' AND email LIKE 'kv-g_@example.invalid') gu
   LIMIT 7995;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Den 8 000:e', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1')), (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g2')),
         (req, school, pg_temp.kvo_user('kv-p2'), pg_temp.kvo_user('kv-g1')), (req, school, pg_temp.kvo_user('kv-p3'), pg_temp.kvo_user('kv-g3')),
         (req, school, pg_temp.kvo_user('kv-p4'), pg_temp.kvo_user('kv-g4'));
  BEGIN
    INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Över andelen', 'B') RETURNING id INTO req;
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'));
    RAISE EXCEPTION 'kvittens 381o: an administrator''s 8 001st receipt in a day was written';
  EXCEPTION WHEN SQLSTATE 'KV427' THEN NULL;
  END;
  PERFORM pg_temp.kvo_expect('381o a refused share writes nothing', (SELECT count(*)::text FROM "AckRequests" WHERE title = 'Över andelen'), '0');

  -- The school's day: 8 000 here, and 12 000 more of a teacher's the owner's way (no login: nothing is counted against
  -- her): the school is at 20 000.
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO "AckRequests" (id, "schoolId", "authorId", title, body, "createdAt")
  SELECT gen_random_uuid(), school, t3, 'Lärare ' || g, 'B', now() - interval '5 hours' FROM generate_series(1, 600) g;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  SELECT q.id, school, p.id, gu.id
    FROM (SELECT id FROM "AckRequests" WHERE "schoolId" = school AND title LIKE 'Lärare %') q
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'STUDENT' AND email LIKE 'kv-p_@example.invalid') p
    CROSS JOIN (SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'GUARDIAN' AND email LIKE 'kv-g_@example.invalid') gu
   LIMIT 12000;
  PERFORM pg_temp.kvo_expect('381o the school''s day', (SELECT count(*)::text FROM "AckReceipts" WHERE "schoolId" = school AND "createdAt" > now() - interval '24 hours'), '20000');

  -- Over both: the administrator is told it is her share. A mentor under her own share is told it is the school's.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  BEGIN
    INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Över båda', 'B') RETURNING id INTO req;
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'));
    RAISE EXCEPTION 'kvittens 381o: a receipt over both limits was written';
  EXCEPTION WHEN SQLSTATE 'KV427' THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000007')::text, true);
  BEGIN
    INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), school, 'Skolans dygn', 'B') RETURNING id INTO req;
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (req, school, pg_temp.kvo_user('kv-p3'), pg_temp.kvo_user('kv-g3'));
    RAISE EXCEPTION 'kvittens 381o: a receipt past the school''s day was written';
  EXCEPTION WHEN SQLSTATE 'KV428' THEN NULL;
  END;
  -- Another school's day is its own.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000031')::text, true);
  INSERT INTO "AckRequests" (id, "schoolId", title, body) VALUES (gen_random_uuid(), (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-annan'), 'Annans dag', 'B') RETURNING id INTO req;
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
  VALUES (req, (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-annan'), pg_temp.kvo_user('kv-annan-p'), pg_temp.kvo_user('kv-annan-g'));

  -- The usage the page shows is these rows: the school at 20 000 of 20 000 and the sender at 8 000 of 8 000.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  SELECT string_agg(u.scope || coalesce(':' || u.author_name, '') || ' ' || u.used || '/' || u.cap, ', ' ORDER BY u.n) INTO got
    FROM app.ack_usage(5) WITH ORDINALITY u(scope, author_id, author_name, used, cap, n);
  PERFORM pg_temp.kvo_expect('381o the usage', got, 'SCHOOL 20000/20000, ME 8000/8000, SENDER:Kvittens Utan klass 12000/2000, SENDER:Kvittens Full 8000/8000');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Sections 385-389 on the owner's side: Ett läsårs lektioner tas bort först
-- (20270120090000), and the composite keys' ON UPDATE (the review of #272).
--
-- A year's removal cascades into its lessons by two routes, and which route runs
-- first is the order of the keys' triggers by name, which a key dropped and added
-- again moves. Run the wrong way round, the lessons lose their master lesson
-- before they go and app.ss12000_v_lessons() files an AdhocActivity tombstone for
-- each of them. A BEFORE DELETE trigger on AcademicYears takes the lessons first,
-- whoever removes the year. It runs as the owner (SECURITY DEFINER); the reasons
-- are in the migration, and what they rest on is tested here.
--
--   385  the trigger and its function in the catalogue: BEFORE DELETE, per row,
--        on, the owner's, a fixed search_path, no EXECUTE for anyone, and the
--        premise of the owner's rights (row security is not forced on the
--        tables it deletes from)
--   386  every door files the same tombstones: a DELETE of the year as the
--        owner, as the API's role and as PostgREST's, for a year that was sent
--        and for the active one (a CalendarEvent for each lesson, an AdhocActivity
--        only for the one that never had a master lesson; among the lessons a
--        cancelled one, one with a teacher, one with an attendance record and one
--        dated before today, which a trigger that chose its lessons would leave
--        to the cascade) and for one that was never sent (none), and nothing else
--        of the school goes
--   387  who reaches it and who does not: a profile that writes PLANERING and
--        not DRIFT (the year goes, and its lessons go first all the same: the
--        service's own DELETE of them deleted nothing for it), a profile that
--        writes DRIFT and not PLANERING, another school's administrator and a
--        teacher (the year stays, the lessons stay), and a year whose removal is
--        refused (the lessons come back)
--   388  a composite key that holds a school does not follow its parent when the
--        parent is updated (ON UPDATE CASCADE): 98 older ones are named, and the
--        list only gets shorter
--   389  the guard of 388 over stand-ins, and over the list
--
-- These run as the owner and set the role of the API and of PostgREST with the
-- claims of a signed-in person, because they read the tombstones, which only the
-- owner reads. The rows are this section's own (ids 7f...), in two schools of its
-- own, and are rolled back.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.ylg_id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('7f' || lpad(to_hex(n), 6, '0') || '-0000-4000-8000-000000000000')::uuid
$$;

-- The number a row of this section was given, from its id.
CREATE FUNCTION pg_temp.ylg_n(p_id uuid) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT ('x' || substr(p_id::text, 3, 6))::bit(24)::int
$$;

CREATE FUNCTION pg_temp.ylg_auth(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-7f' || lpad(n::text, 10, '0'))::uuid
$$;

-- Two schools. School 1 has an active year (10), a year that was sent (11) and one that was never sent
-- (12); a class in each (33, 30, 31) with a master lesson (53, 50, 51). The active year has two lessons, one
-- that keeps its master lesson (67) and one that never had it (68). The sent year has three plain lessons, of
-- which two keep their master lesson and one never had it (60-62), and four more that keep it and that a
-- trigger written to be selective would be tempted to leave to the cascade: one that is CANCELLED (72), one
-- with a teacher (73), one with an attendance record (74) and one dated before today and before the year
-- began (75; 2020, the others are 2097-2099). The unsent year has three (63-65) and a lesson (66) that names
-- the sent year's class as an extra group. Its people: a full administrator (80), a teacher (81), an
-- administrator of the expedition (82), one of the schedulers (84), a pupil (85). School 2 has a year (20),
-- a class (32) with two lessons (70 keyed, 71 not) and a full administrator (83).
--
-- A lesson that keeps its master lesson is what shows a lesson left to the cascade: the master lessons' key
-- runs first and sets "masterLessonId" to NULL on it, and it is filed as an AdhocActivity too. A lesson that
-- never had one is filed as one whichever way it goes, and shows nothing. So every lesson that must not be
-- skipped is keyed (67, 72-75): a trigger that skips the active year, the lessons that have a teacher or an
-- attendance record, the cancelled ones or the past ones leaves them to the cascade, and 386 sees it (the
-- review of #276, M2).
CREATE FUNCTION pg_temp.ylg_world() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  s1 uuid := pg_temp.ylg_id(1);
  s2 uuid := pg_temp.ylg_id(2);
  lesson record;
BEGIN
  INSERT INTO "Schools" (id, name, slug, timezone, "updatedAt") VALUES
    (s1, 'YLG skola 1', 'ylg-1', 'Europe/Stockholm', now()),
    (s2, 'YLG skola 2', 'ylg-2', 'Europe/Stockholm', now());
  INSERT INTO "AcademicYears" (id, "schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES
    (pg_temp.ylg_id(10), s1, 'aktivt',  '2098-08-17', '2099-06-12', true,  'NIOARIG', now()),
    (pg_temp.ylg_id(11), s1, 'förra',   '2097-08-18', '2098-06-12', false, 'NIOARIG', now()),
    (pg_temp.ylg_id(12), s1, 'nästa',   '2099-08-16', '2100-06-12', false, 'NIOARIG', now()),
    (pg_temp.ylg_id(20), s2, 'aktivt',  '2098-08-17', '2099-06-12', true,  'NIOARIG', now());
  INSERT INTO "Subjects" (id, "schoolId", name, code, "updatedAt") VALUES
    (pg_temp.ylg_id(40), s1, 'YLG ämne 1', 'YL1', now()),
    (pg_temp.ylg_id(41), s2, 'YLG ämne 2', 'YL2', now());
  INSERT INTO "StudentGroups" (id, "schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES
    (pg_temp.ylg_id(30), s1, pg_temp.ylg_id(11), 'YLG förra',  'TEACHING_GROUP', 7, now()),
    (pg_temp.ylg_id(31), s1, pg_temp.ylg_id(12), 'YLG nästa',  'TEACHING_GROUP', 7, now()),
    (pg_temp.ylg_id(32), s2, pg_temp.ylg_id(20), 'YLG andra',  'TEACHING_GROUP', 7, now()),
    (pg_temp.ylg_id(33), s1, pg_temp.ylg_id(10), 'YLG aktivt', 'TEACHING_GROUP', 7, now());
  INSERT INTO "MasterLessons" (id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES
    (pg_temp.ylg_id(50), s1, pg_temp.ylg_id(11), pg_temp.ylg_id(40), pg_temp.ylg_id(30), 1, '08:00', '08:50', now()),
    (pg_temp.ylg_id(51), s1, pg_temp.ylg_id(12), pg_temp.ylg_id(40), pg_temp.ylg_id(31), 1, '08:00', '08:50', now()),
    (pg_temp.ylg_id(52), s2, pg_temp.ylg_id(20), pg_temp.ylg_id(41), pg_temp.ylg_id(32), 1, '08:00', '08:50', now()),
    (pg_temp.ylg_id(53), s1, pg_temp.ylg_id(10), pg_temp.ylg_id(40), pg_temp.ylg_id(33), 1, '08:00', '08:50', now());
  FOR lesson IN SELECT * FROM (VALUES
      (60, s1, 50, 40, 30, date '2097-08-25', 'SCHEDULED'), (61, s1, 50, 40, 30, date '2097-09-01', 'SCHEDULED'), (62, s1, NULL, 40, 30, date '2097-09-02', 'SCHEDULED'),
      (63, s1, 51, 40, 31, date '2099-08-23', 'SCHEDULED'), (64, s1, 51, 40, 31, date '2099-08-30', 'SCHEDULED'), (65, s1, NULL, 40, 31, date '2099-09-01', 'SCHEDULED'),
      (66, s1, 51, 40, 31, date '2099-09-06', 'SCHEDULED'),
      (67, s1, 53, 40, 33, date '2098-08-24', 'SCHEDULED'), (68, s1, NULL, 40, 33, date '2098-08-25', 'SCHEDULED'),
      (70, s2, 52, 41, 32, date '2098-08-24', 'SCHEDULED'), (71, s2, NULL, 41, 32, date '2098-08-25', 'SCHEDULED'),
      (72, s1, 50, 40, 30, date '2097-09-08', 'CANCELLED'), (73, s1, 50, 40, 30, date '2097-09-15', 'SCHEDULED'),
      (74, s1, 50, 40, 30, date '2097-09-22', 'SCHEDULED'), (75, s1, 50, 40, 30, date '2020-02-03', 'SCHEDULED')) v(n, school, master, subject, grp, day, state)
  LOOP
    INSERT INTO "CalendarLessons" (id, "schoolId", "masterLessonId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
    VALUES (pg_temp.ylg_id(lesson.n), lesson.school, CASE WHEN lesson.master IS NULL THEN NULL ELSE pg_temp.ylg_id(lesson.master) END,
            pg_temp.ylg_id(lesson.subject), pg_temp.ylg_id(lesson.grp), lesson.day,
            (lesson.day + time '08:00') AT TIME ZONE 'Europe/Stockholm', (lesson.day + time '08:50') AT TIME ZONE 'Europe/Stockholm',
            lesson.state::"LessonStatus", now());
  END LOOP;
  INSERT INTO "CalendarLessonGroups" (id, "schoolId", "calendarLessonId", "studentGroupId")
  VALUES (pg_temp.ylg_id(90), s1, pg_temp.ylg_id(66), pg_temp.ylg_id(30));
  INSERT INTO "Users" (id, "schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES
    (pg_temp.ylg_id(80), s1, 'ylg-full@example.invalid',   'Full',  'Admin',   'SCHOOL_ADMIN', 'FULL',          pg_temp.ylg_auth(80), true, now()),
    (pg_temp.ylg_id(81), s1, 'ylg-lararen@example.invalid', 'Lärare', 'Ett',     'TEACHER',      NULL,            pg_temp.ylg_auth(81), true, now()),
    (pg_temp.ylg_id(82), s1, 'ylg-exp@example.invalid',    'Exp',   'Admin',   'SCHOOL_ADMIN', 'EXPEDITION',    pg_temp.ylg_auth(82), true, now()),
    (pg_temp.ylg_id(84), s1, 'ylg-sched@example.invalid',  'Sched', 'Admin',   'SCHOOL_ADMIN', 'SCHEMALAGGARE', pg_temp.ylg_auth(84), true, now()),
    (pg_temp.ylg_id(85), s1, 'ylg-eleven@example.invalid', 'Elev',  'Ett',     'STUDENT',      NULL,            pg_temp.ylg_auth(85), true, now()),
    (pg_temp.ylg_id(83), s2, 'ylg-full2@example.invalid',  'Full',  'Andra',   'SCHOOL_ADMIN', 'FULL',          pg_temp.ylg_auth(83), true, now());
  -- What hangs on a lesson: a teacher (73) and a pupil's attendance (74), which go with it.
  INSERT INTO "CalendarLessonTeachers" (id, "schoolId", "calendarLessonId", "teacherId")
  VALUES (pg_temp.ylg_id(91), s1, pg_temp.ylg_id(73), pg_temp.ylg_id(81));
  INSERT INTO "AttendanceRecords" (id, "schoolId", "calendarLessonId", "studentId", "updatedAt")
  VALUES (pg_temp.ylg_id(92), s1, pg_temp.ylg_id(74), pg_temp.ylg_id(85), now());
  DELETE FROM "Ss12000Tombstones" WHERE "schoolId" IN (s1, s2);
END $$;

-- The tombstones a school has for the lessons of this section, as '<resource> <numbers>; <resource> <numbers>',
-- the numbers being the lessons' (60-79): '' when there are none.
CREATE FUNCTION pg_temp.ylg_tombs(p_school uuid) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(r.resource || ' ' || r.ids, '; ' ORDER BY r.resource COLLATE "C"), '')
    FROM (SELECT t.resource, string_agg(pg_temp.ylg_n(t."emittedId")::text, ',' ORDER BY pg_temp.ylg_n(t."emittedId")) AS ids
            FROM "Ss12000Tombstones" t
           WHERE t."schoolId" = p_school AND t."emittedId" IN (SELECT pg_temp.ylg_id(n) FROM generate_series(60, 79) n)
           GROUP BY t.resource) r
$$;

-- The numbers of the lessons of this section that are left, among 60-79.
CREATE FUNCTION pg_temp.ylg_lessons() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(pg_temp.ylg_n(l.id)::text, ',' ORDER BY pg_temp.ylg_n(l.id)), '')
    FROM "CalendarLessons" l WHERE l.id IN (SELECT pg_temp.ylg_id(n) FROM generate_series(60, 79) n)
$$;

-- Removes one year by a DELETE of its own, as <p_role> (the owner when null) with the claims of person <p_who>.
-- Answers what the statement did: the number of rows, 'denied' for a missing privilege, or 'error: ...'.
-- Back as the owner.
CREATE FUNCTION pg_temp.ylg_delete_year(p_year int, p_role text, p_who int) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  n bigint;
  -- Everything of pg_temp's is read before the role is set: a role without the privilege to create temporary
  -- objects does not see the schema.
  year_id uuid := pg_temp.ylg_id(p_year);
  claims text := json_build_object('sub', pg_temp.ylg_auth(p_who))::text;
BEGIN
  IF p_role IS NOT NULL THEN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    PERFORM set_config('request.jwt.claims', claims, true);
  END IF;
  BEGIN
    DELETE FROM "AcademicYears" WHERE id = year_id;
    GET DIAGNOSTICS n = ROW_COUNT;
  EXCEPTION
    WHEN insufficient_privilege THEN
      RESET ROLE;
      RETURN 'denied';
    WHEN OTHERS THEN
      RESET ROLE;
      RETURN 'error: ' || SQLERRM;
  END;
  RESET ROLE;
  RETURN n::text;
END $$;

-- One scenario, in a subtransaction that is always rolled back: the world, then <p_prep> (SQL, as the owner),
-- then (when p_probe) what person <p_who> does with a DELETE of lesson 60 on its own, then the DELETE of year
-- <p_year> by person <p_who> as <p_role>. Answers what is left: the statement's answer, whether the year is,
-- the lessons of the section, the tombstones of school 1 and of school 2, and the probe's answer.
CREATE FUNCTION pg_temp.ylg_scenario(p_year int, p_role text, p_who int, p_prep text DEFAULT NULL, p_probe boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  answer text;
  probe text := NULL;
  n bigint;
  result jsonb;
  lesson_60 uuid := pg_temp.ylg_id(60);
  claims text := json_build_object('sub', pg_temp.ylg_auth(p_who))::text;
BEGIN
  BEGIN
    PERFORM pg_temp.ylg_world();
    IF p_prep IS NOT NULL THEN EXECUTE p_prep; END IF;
    IF p_probe THEN
      BEGIN
        EXECUTE format('SET LOCAL ROLE %I', p_role);
        PERFORM set_config('request.jwt.claims', claims, true);
        DELETE FROM "CalendarLessons" WHERE id = lesson_60;
        GET DIAGNOSTICS n = ROW_COUNT;
        probe := n::text;
        RESET ROLE;
        RAISE EXCEPTION 'rollback the probe' USING ERRCODE = 'TF998';
      EXCEPTION WHEN SQLSTATE 'TF998' THEN NULL;
      END;
      RESET ROLE;
    END IF;
    answer := pg_temp.ylg_delete_year(p_year, p_role, p_who);
    result := jsonb_build_object(
      'answer', answer,
      'year', EXISTS (SELECT 1 FROM "AcademicYears" WHERE id = pg_temp.ylg_id(p_year)),
      'lessons', pg_temp.ylg_lessons(),
      'tombs1', pg_temp.ylg_tombs(pg_temp.ylg_id(1)),
      'tombs2', pg_temp.ylg_tombs(pg_temp.ylg_id(2)),
      'probe', probe);
    RAISE EXCEPTION 'rollback' USING ERRCODE = 'TF999';
  EXCEPTION WHEN SQLSTATE 'TF999' THEN NULL;
  END;
  RETURN result;
END $$;

-- ---------------------------------------------------------------------------
-- Section 385: the trigger, in the catalogue.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  t record;
  fn record;
  grantee oid;
  role_ text;
BEGIN
  SELECT * INTO t FROM pg_trigger WHERE tgrelid = '"AcademicYears"'::regclass AND tgname = 'AcademicYears_a_lessons_go_first' AND NOT tgisinternal;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lektioner först 385: AcademicYears has no trigger AcademicYears_a_lessons_go_first';
  END IF;
  -- tgtype: 1 ROW, 2 BEFORE, 8 DELETE, 16 UPDATE, 4 INSERT, 32 TRUNCATE, 64 INSTEAD: BEFORE DELETE for each row, and that alone.
  IF t.tgtype <> 1 + 2 + 8 THEN
    RAISE EXCEPTION 'lektioner först 385: the trigger is not BEFORE DELETE FOR EACH ROW and nothing else (tgtype %)', t.tgtype;
  END IF;
  IF t.tgenabled <> 'O' THEN
    RAISE EXCEPTION 'lektioner först 385: the trigger is not enabled (tgenabled %)', t.tgenabled;
  END IF;
  IF t.tgfoid <> 'app.academic_year_lessons_go_first()'::regprocedure THEN
    RAISE EXCEPTION 'lektioner först 385: the trigger runs % and not app.academic_year_lessons_go_first()', t.tgfoid::regproc;
  END IF;
  IF t.tgattr::text <> '' OR t.tgqual IS NOT NULL THEN
    RAISE EXCEPTION 'lektioner först 385: the trigger has a column list or a WHEN: it would not run for every year';
  END IF;

  SELECT p.prosecdef, p.proconfig, p.proowner, p.proacl, p.prorettype::regtype::text AS ret, p.prolang
    INTO fn FROM pg_proc p WHERE p.oid = 'app.academic_year_lessons_go_first()'::regprocedure;
  IF NOT fn.prosecdef THEN
    RAISE EXCEPTION 'lektioner först 385: the function runs as its caller: a profile that may delete a year and not lessons would delete none (386, 387)';
  END IF;
  -- However the setting is spelled (public, pg_temp / "public", "pg_temp"), it is that one and no other.
  IF fn.proconfig IS NULL OR cardinality(fn.proconfig) <> 1 OR replace(replace(fn.proconfig[1], '"', ''), ' ', '') <> 'search_path=public,pg_temp' THEN
    RAISE EXCEPTION 'lektioner först 385: the function''s settings are %, not a fixed search_path of public, pg_temp', fn.proconfig;
  END IF;
  IF fn.ret <> 'trigger' THEN
    RAISE EXCEPTION 'lektioner först 385: the function returns %', fn.ret;
  END IF;

  -- It runs as the tables' owner, whose rights are the year's own cascade's: the referential actions run as
  -- the owner of the table whose rows they delete, and row security is not forced on an owner.
  IF fn.proowner <> (SELECT relowner FROM pg_class WHERE oid = '"AcademicYears"'::regclass)
     OR fn.proowner <> (SELECT relowner FROM pg_class WHERE oid = '"CalendarLessons"'::regclass)
     OR fn.proowner <> (SELECT relowner FROM pg_class WHERE oid = '"StudentGroups"'::regclass) THEN
    RAISE EXCEPTION 'lektioner först 385: the function is not owned by the owner of AcademicYears, CalendarLessons and StudentGroups';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid IN ('"AcademicYears"'::regclass, '"CalendarLessons"'::regclass, '"StudentGroups"'::regclass) AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'lektioner först 385: row security is forced on a table the trigger deletes from or reads: the owner is no longer outside it, and neither is the year''s cascade';
  END IF;
  -- Nobody holds EXECUTE on it: not PUBLIC, not the roles that are named, nobody but the owner. A trigger
  -- needs none to fire.
  FOR grantee IN SELECT a.grantee FROM aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) a WHERE a.grantee <> fn.proowner LOOP
    RAISE EXCEPTION 'lektioner först 385: EXECUTE on the function is held by %', CASE WHEN grantee = 0 THEN 'PUBLIC' ELSE grantee::regrole::text END;
  END LOOP;
  FOREACH role_ IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_)
       AND has_function_privilege(role_, 'app.academic_year_lessons_go_first()', 'EXECUTE') THEN
      RAISE EXCEPTION 'lektioner först 385: % can execute the function', role_;
    END IF;
  END LOOP;

  -- No other trigger on the year deletes the lessons, or the year would be deleted by two.
  IF EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = '"AcademicYears"'::regclass AND NOT g.tgisinternal AND g.tgname <> t.tgname
               AND g.tgtype & 8 = 8 AND g.tgtype & 2 = 2) THEN
    RAISE EXCEPTION 'lektioner först 385: another BEFORE DELETE trigger on AcademicYears has been added: it may run before the lessons go (it is named AcademicYears_a_..., which sorts first only while it stays alone)';
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 386: every door files the same tombstones.
--
-- A sent year (11): a CalendarEvent for each of its seven lessons (60-62, 72-75) and an AdhocActivity for the
-- one that never had a master lesson (62). Of the seven, four are the kind a trigger that chose its lessons
-- would leave to the cascade, which files an AdhocActivity for each of those too: 72 is CANCELLED, 73 has a
-- teacher, 74 has an attendance record and 75 is dated before today (and before the year began). The active
-- year (10): a CalendarEvent for each of its two lessons (67 keyed, 68 not) and an AdhocActivity for 68; a
-- trigger that left the active year to the cascade files one for 67 as well. A year that was never sent (12):
-- none. The lesson of the unsent year that names the sent year's class as an extra group (66) stays, and
-- school 2 is not touched. The lessons are the rows of the section: 60-68 and 72-75 of school 1, 70-71 of
-- school 2.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  door record;
  r jsonb;
  sent_tombs constant text := 'AdhocActivity 62; CalendarEvent 60,61,62,72,73,74,75';
BEGIN
  FOR door IN SELECT * FROM (VALUES
      ('the owner', NULL::text, 0), ('the API''s role', 'app_authenticated', 80), ('PostgREST''s role', 'authenticated', 80)) v(who, via, person)
  LOOP
    r := pg_temp.ylg_scenario(11, door.via, door.person);
    IF r ->> 'answer' <> '1' OR (r ->> 'year')::boolean THEN
      RAISE EXCEPTION 'lektioner först 386: % did not remove the sent year: %', door.who, r;
    END IF;
    IF r ->> 'tombs1' <> sent_tombs THEN
      RAISE EXCEPTION 'lektioner först 386: % filed [%] for the sent year, not [%] (an AdhocActivity for a lesson that had a master lesson: the cascade ran the master lessons'' key before the classes'', so the lesson was left to it: a cancelled one, one with a teacher or an attendance record, a past one, or all of the year''s)', door.who, r ->> 'tombs1', sent_tombs;
    END IF;
    IF r ->> 'lessons' <> '63,64,65,66,67,68,70,71' THEN
      RAISE EXCEPTION 'lektioner först 386: % left lessons [%] after the sent year went, not [63,64,65,66,67,68,70,71] (its own seven go; the other years'', the one with the extra group included, and school 2''s stay)', door.who, r ->> 'lessons';
    END IF;
    IF r ->> 'tombs2' <> '' THEN
      RAISE EXCEPTION 'lektioner först 386: % filed [%] for school 2 when a year of school 1 went', door.who, r ->> 'tombs2';
    END IF;

    -- The active year is a sent year too (app.ss12000_year_is_emitted): its lessons are filed the same way.
    r := pg_temp.ylg_scenario(10, door.via, door.person);
    IF r ->> 'answer' <> '1' OR (r ->> 'year')::boolean THEN
      RAISE EXCEPTION 'lektioner först 386: % did not remove the active year: %', door.who, r;
    END IF;
    IF r ->> 'tombs1' <> 'AdhocActivity 68; CalendarEvent 67,68' THEN
      RAISE EXCEPTION 'lektioner först 386: % filed [%] for the active year, not [AdhocActivity 68; CalendarEvent 67,68] (an AdhocActivity for the lesson that had a master lesson: the active year was left to the cascade)', door.who, r ->> 'tombs1';
    END IF;
    IF r ->> 'lessons' <> '60,61,62,63,64,65,66,70,71,72,73,74,75' THEN
      RAISE EXCEPTION 'lektioner först 386: % left lessons [%] after the active year went, not [60,61,62,63,64,65,66,70,71,72,73,74,75]', door.who, r ->> 'lessons';
    END IF;
    IF r ->> 'tombs2' <> '' THEN
      RAISE EXCEPTION 'lektioner först 386: % filed [%] for school 2 when the active year of school 1 went', door.who, r ->> 'tombs2';
    END IF;

    r := pg_temp.ylg_scenario(12, door.via, door.person);
    IF r ->> 'answer' <> '1' OR (r ->> 'year')::boolean THEN
      RAISE EXCEPTION 'lektioner först 386: % did not remove the unsent year: %', door.who, r;
    END IF;
    IF r ->> 'tombs1' <> '' THEN
      RAISE EXCEPTION 'lektioner först 386: % filed [%] for the lessons of a year that was never sent, and the flow sends none', door.who, r ->> 'tombs1';
    END IF;
    IF r ->> 'lessons' <> '60,61,62,67,68,70,71,72,73,74,75' THEN
      RAISE EXCEPTION 'lektioner först 386: % left lessons [%] after the unsent year went, not [60,61,62,67,68,70,71,72,73,74,75]', door.who, r ->> 'lessons';
    END IF;
  END LOOP;

  -- What the set is the set of: the lessons removed on their own first, with the trigger out of the way, which
  -- is what the service did since #272. The trigger makes every door file that.
  r := pg_temp.ylg_scenario(11, NULL, 0, 'ALTER TABLE "AcademicYears" DISABLE TRIGGER "AcademicYears_a_lessons_go_first"; DELETE FROM "CalendarLessons" WHERE id IN (SELECT pg_temp.ylg_id(n) FROM unnest(ARRAY[60, 61, 62, 72, 73, 74, 75]) n)');
  IF r ->> 'tombs1' <> sent_tombs THEN
    RAISE EXCEPTION 'lektioner först 386: the lessons removed first, with the trigger out of the way, filed [%], not the set the doors above are held to [%]', r ->> 'tombs1', sent_tombs;
  END IF;
  r := pg_temp.ylg_scenario(10, NULL, 0, 'ALTER TABLE "AcademicYears" DISABLE TRIGGER "AcademicYears_a_lessons_go_first"; DELETE FROM "CalendarLessons" WHERE id IN (SELECT pg_temp.ylg_id(n) FROM unnest(ARRAY[67, 68]) n)');
  IF r ->> 'tombs1' <> 'AdhocActivity 68; CalendarEvent 67,68' THEN
    RAISE EXCEPTION 'lektioner först 386: the active year''s lessons removed first, with the trigger out of the way, filed [%], not the set the doors above are held to [AdhocActivity 68; CalendarEvent 67,68]', r ->> 'tombs1';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Section 387: who reaches the trigger, who does not, and what a refusal does.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  r jsonb;
  via text;
  all_lessons constant text := '60,61,62,63,64,65,66,67,68,70,71,72,73,74,75';
  sent_tombs constant text := 'AdhocActivity 62; CalendarEvent 60,61,62,72,73,74,75';
BEGIN
  -- A profile that writes PLANERING and not DRIFT (none does today: this is the next one). The simulation
  -- must bite: its own DELETE of a lesson deletes nothing, and its DELETE of the year deletes the year, and
  -- the lessons go first all the same.
  FOREACH via IN ARRAY ARRAY['app_authenticated', 'authenticated'] LOOP
    r := pg_temp.ylg_scenario(11, via, 84,
      $q$CREATE OR REPLACE FUNCTION app.admin_profile_writes(p_profile "AdminProfile") RETURNS "AdminArea"[] LANGUAGE sql IMMUTABLE AS
         $f$ SELECT CASE p_profile WHEN 'SCHEMALAGGARE' THEN ARRAY['PLANERING']::"AdminArea"[] ELSE '{}'::"AdminArea"[] END $f$ $q$, true);
    IF r ->> 'probe' IS DISTINCT FROM '0' THEN
      RAISE EXCEPTION 'lektioner först 387: the profile that writes PLANERING only deleted % lesson(s) of its own by a DELETE as %: the simulation does not bite', r ->> 'probe', via;
    END IF;
    IF r ->> 'answer' <> '1' OR (r ->> 'year')::boolean THEN
      RAISE EXCEPTION 'lektioner först 387: a profile that writes PLANERING only did not remove the year as %: %', via, r;
    END IF;
    IF r ->> 'tombs1' <> sent_tombs OR r ->> 'lessons' <> '63,64,65,66,67,68,70,71' THEN
      RAISE EXCEPTION 'lektioner först 387: a profile that writes PLANERING only, as %, filed [%] and left lessons [%]: the lessons did not go first (the cascade ran, as the owner, in the keys'' order)', via, r ->> 'tombs1', r ->> 'lessons';
    END IF;
  END LOOP;

  -- A profile that writes DRIFT and not PLANERING (the expedition) cannot remove the year; a teacher cannot; the
  -- administrator of another school cannot. Nothing is removed and nothing is filed, as either role.
  FOREACH via IN ARRAY ARRAY['app_authenticated', 'authenticated'] LOOP
    r := pg_temp.ylg_scenario(11, via, 82);
    IF r ->> 'answer' <> '0' OR NOT (r ->> 'year')::boolean OR r ->> 'lessons' <> all_lessons OR r ->> 'tombs1' <> '' THEN
      RAISE EXCEPTION 'lektioner först 387: the expedition, as %, removed or filed something: %', via, r;
    END IF;
    r := pg_temp.ylg_scenario(11, via, 83);
    IF r ->> 'answer' <> '0' OR NOT (r ->> 'year')::boolean OR r ->> 'lessons' <> all_lessons OR r ->> 'tombs1' <> '' OR r ->> 'tombs2' <> '' THEN
      RAISE EXCEPTION 'lektioner först 387: the administrator of another school, as %, reached the year or its lessons: %', via, r;
    END IF;
    r := pg_temp.ylg_scenario(11, via, 81);
    IF r ->> 'answer' NOT IN ('0', 'denied') OR NOT (r ->> 'year')::boolean OR r ->> 'lessons' <> all_lessons OR r ->> 'tombs1' <> '' THEN
      RAISE EXCEPTION 'lektioner först 387: a teacher, as %, reached the year or its lessons: %', via, r;
    END IF;
  END LOOP;

  -- A year whose removal is refused takes nothing with it: the lessons are back (one statement, one transaction).
  r := pg_temp.ylg_scenario(11, NULL, 0,
    $q$CREATE FUNCTION app.ylg_refuses() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'ylg refuses'; END $f$;
       CREATE TRIGGER "AcademicYears_z_ylg_refuses" BEFORE DELETE ON "AcademicYears" FOR EACH ROW EXECUTE FUNCTION app.ylg_refuses()$q$);
  IF r ->> 'answer' NOT LIKE 'error: ylg refuses%' OR NOT (r ->> 'year')::boolean OR r ->> 'lessons' <> all_lessons OR r ->> 'tombs1' <> '' THEN
    RAISE EXCEPTION 'lektioner först 387: a removal that was refused took lessons or tombstones with it: %', r;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Section 388: a key that holds a school does not follow its parent.
--
-- Section 330 asks that a key between two tables that carry a school hold the school: (x, "schoolId") ->
-- parent ("id", "schoolId"). It did not ask what the key does when the parent is UPDATEd. ON UPDATE CASCADE
-- carries the child along when a parent's id or school is changed: a parent moved to another school took its
-- rows with it, without a word (tried on 232 parents in the review of #272: with CASCADE three went, a room
-- with its room type; with NO ACTION none moved and each refusal named the key). 20270115090000 made the
-- thirty-eight keys it replaced NO ACTION. The composite keys before them are the ones named below, 98 on the
-- schema of 20270118090000: 93 older, with the five that came with #273 and #274 after #272. They are named
-- because they are, not because they are right; no code path updates an id or a school of any parent, and
-- nothing is carried along that the owner has not asked for. The list only gets shorter: a key that is made
-- NO ACTION (or removed) is taken off it here, and the section fails until it is. A new key that follows its
-- parent fails by name, and adding its name to the list instead fails the list's ceiling (98): raising it is a
-- decision that shows in the diff.
--
-- A key is "one that holds a school" when it has more than one column and one of them is a school column of
-- its table: "schoolId", or in a table without one, a column named like <something>SchoolId (RoomLoans),
-- as section 330 reads a table's school. "Follows its parent" is any ON UPDATE but NO ACTION and RESTRICT.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.tk_follows(p_schema oid) RETURNS TABLE (tbl text, conname text, cols text, on_update text)
LANGUAGE sql AS $$
  SELECT cl.relname::text, c.conname::text,
         (SELECT string_agg(a.attname, ',' ORDER BY u.ord)
            FROM unnest(c.conkey) WITH ORDINALITY u(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum),
         CASE c.confupdtype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid AND cl.relnamespace = p_schema
    CROSS JOIN LATERAL (SELECT pg_temp.tk_school_cols(c.conrelid) AS cs) s
   WHERE c.contype = 'f'
     AND cardinality(c.conkey) > 1
     AND s.cs IS NOT NULL
     AND EXISTS (SELECT 1 FROM unnest(c.conkey) k WHERE k = ANY (s.cs))
     AND c.confupdtype NOT IN ('a', 'r')
$$;

BEGIN;
DO $$
DECLARE
  exempt constant text[] := ARRAY[
    'AcademicYearTimplans.AcademicYearTimplans_academicYearId_schoolId_fkey',
    'AcademicYearTimplans.AcademicYearTimplans_localTimplanId_schoolId_fkey',
    'AckReceipts.AckReceipts_requestId_schoolId_fkey',  -- #273, after #272
    'CalendarFeeds.CalendarFeeds_studentId_schoolId_fkey',
    'CalendarFeeds.CalendarFeeds_userId_schoolId_fkey',
    'CalendarLunches.CalendarLunches_studentGroupId_schoolId_fkey',
    'CalendarRasts.CalendarRasts_studentGroupId_schoolId_fkey',
    'CancellationBatchCredits.CancellationBatchCredits_batchId_schoolId_fkey',
    'CancellationBatchCredits.CancellationBatchCredits_creditId_schoolId_fkey',
    'CancellationBatchLessons.CancellationBatchLessons_batchId_schoolId_fkey',
    'CancellationBatchLessons.CancellationBatchLessons_calendarLessonId_schoolId_fkey',
    'CancellationBatches.CancellationBatches_academicYearId_schoolId_fkey',
    'CoverConfirmations.CoverConfirmations_calendarLessonId_schoolId_fkey',
    'CoverRequestLessons.CoverRequestLessons_calendarLessonId_schoolId_fkey',
    'DevicePushTokens.DevicePushTokens_userId_schoolId_fkey',
    'GuardianStudents.GuardianStudents_guardianId_schoolId_fkey',
    'GuardianStudents.GuardianStudents_studentId_schoolId_fkey',
    'IntegrationKeyWebhookSecrets.IntegrationKeyWebhookSecrets_keyId_schoolId_fkey',
    'LeaveDelegationDecisions.LeaveDelegationDecisions_decidedById_schoolId_fkey',
    'LeaveRequestNotices.LeaveRequestNotices_userId_schoolId_fkey',
    'LocalTimplanEntries.LocalTimplanEntries_localTimplanId_schoolId_fkey',
    'LocalTimplanEntries.LocalTimplanEntries_subjectId_schoolId_fkey',
    'LunchSittings.LunchSittings_academicYearId_schoolId_fkey',
    'LunchSittings.LunchSittings_studentGroupId_schoolId_fkey',
    'MasterLessonGroups.MasterLessonGroups_studentGroupId_schoolId_fkey',
    'MasterLessonStudents.MasterLessonStudents_studentId_schoolId_fkey',
    'MasterLessons.MasterLessons_academicYearId_schoolId_fkey',
    'MasterLessons.MasterLessons_coTeacherId_schoolId_fkey',
    'MasterLessons.MasterLessons_roomId_schoolId_fkey',
    'MasterLessons.MasterLessons_studentGroupId_schoolId_fkey',
    'MasterLessons.MasterLessons_subjectId_schoolId_fkey',
    'MasterLessons.MasterLessons_teacherId_schoolId_fkey',
    'NotificationOptOuts.NotificationOptOuts_userId_schoolId_fkey',
    'PersonalDataAccess.PersonalDataAccess_actorId_schoolId_fkey',
    'PersonalDataAccess.PersonalDataAccess_apiKeyId_schoolId_fkey',
    'PublicTimetableHidden.PublicTimetableHidden_targetGroupId_schoolId_fkey',  -- #274, after #272
    'PublicTimetableHidden.PublicTimetableHidden_targetRoomId_schoolId_fkey',  -- #274, after #272
    'PublicTimetableHidden.PublicTimetableHidden_targetStudentId_schoolId_fkey',  -- #274, after #272
    'PublicTimetableLinks.PublicTimetableLinks_academicYearId_schoolId_fkey',
    'PublicTimetableLinks.PublicTimetableLinks_targetGroupId_schoolId_fkey',
    'PublicTimetableLinks.PublicTimetableLinks_targetRoomId_schoolId_fkey',
    'PublicTimetableLinks.PublicTimetableLinks_targetStudentId_schoolId_fkey',  -- #274, after #272
    'PublicTimetableLinks.PublicTimetableLinks_targetTeacherId_schoolId_fkey',
    'PublicationPendingRemovals.PublicationPendingRemovals_academicYearId_schoolId_fkey',
    'PublicationPendingRemovals.PublicationPendingRemovals_calendarLessonId_schoolId_fkey',
    'PublishedLessons.PublishedLessons_publicationId_academicYearId_schoolId_fkey',
    'PublishedLunchSittings.PublishedLunchSittings_publicationId_academicYearId_schoolId_fk',
    'PushTickets.PushTickets_tokenId_schoolId_fkey',
    'RetentionDecisions.RetentionDecisions_decidedById_schoolId_fkey',
    'ScheduleActivities.ScheduleActivities_academicYearId_schoolId_fkey',
    'ScheduleActivities.ScheduleActivities_batchId_schoolId_fkey',
    'ScheduleActivities.ScheduleActivities_replacementSubjectId_schoolId_fkey',
    'ScheduleActivityLessons.ScheduleActivityLessons_activityId_schoolId_fkey',
    'ScheduleActivityLessons.ScheduleActivityLessons_calendarLessonId_schoolId_fkey',
    'ScheduleActivityTeachers.ScheduleActivityTeachers_activityId_schoolId_fkey',
    'ScheduleCandidateRuns.ScheduleCandidateRuns_academicYearId_schoolId_fkey',
    'ScheduleCandidates.ScheduleCandidates_runId_schoolId_fkey',
    'SchoolBreaks.SchoolBreaks_academicYearId_schoolId_fkey',
    'Ss12000DutyLinks.Ss12000DutyLinks_academicYearId_schoolId_fkey',
    'Ss12000DutyLinks.Ss12000DutyLinks_userId_schoolId_fkey',
    'Ss12000SourceSecrets.Ss12000SourceSecrets_sourceId_schoolId_fkey',
    'Ss12000SubscriptionDeliveries.Ss12000SubscriptionDeliveries_subscription_fkey',
    'Ss12000Subscriptions.Ss12000Subscriptions_keyId_schoolId_fkey',
    'Ss12000SyncChanges.Ss12000SyncChanges_runId_schoolId_fkey',
    'Ss12000SyncRuns.Ss12000SyncRuns_sourceId_schoolId_fkey',
    'StudentEnrollments.StudentEnrollments_academicYearId_schoolId_fkey',
    'StudentEnrollments.StudentEnrollments_studentId_schoolId_fkey',
    'SubstituteAvailabilities.SubstituteAvailabilities_member_fkey',
    'SubstitutePoolMembers.SubstitutePoolMembers_userId_schoolId_fkey',
    'TeacherAbsenceCovers.TeacherAbsenceCovers_calendarLessonId_schoolId_fkey',
    'TeacherAbsences.TeacherAbsences_userId_schoolId_fkey',
    'TeacherDuties.TeacherDuties_academicYearId_schoolId_fkey',
    'TeacherDuties.TeacherDuties_userId_schoolId_fkey',
    'TeacherEmploymentLogs.TeacherEmploymentLogs_academicYearId_schoolId_fkey',
    'TeacherEmploymentLogs.TeacherEmploymentLogs_userId_schoolId_fkey',
    'TeacherEmploymentPeriods.TeacherEmploymentPeriods_employment_fkey',
    'TeacherEmployments.TeacherEmployments_academicYearId_schoolId_fkey',
    'TeacherEmployments.TeacherEmployments_userId_schoolId_fkey',
    'TeacherPublicLabels.TeacherPublicLabels_userId_schoolId_fkey',
    'TeacherSubjectQualifications.TeacherSubjectQualifications_subjectId_schoolId_fkey',
    'TeacherSubjectQualifications.TeacherSubjectQualifications_userId_schoolId_fkey',
    'TeacherWorkRules.TeacherWorkRules_userId_schoolId_fkey',
    'TeachingBlocks.TeachingBlocks_academicYearId_schoolId_fkey',
    'TeachingRequirementShares.TeachingRequirementShares_requirementId_schoolId_fkey',
    'TeachingRequirementShares.TeachingRequirementShares_teacherId_schoolId_fkey',
    'TeachingRequirements.TeachingRequirements_academicYearId_schoolId_fkey',
    'TeachingRequirements.TeachingRequirements_coTeacherId_schoolId_fkey',
    'TeachingRequirements.TeachingRequirements_studentGroupId_schoolId_fkey',
    'TeachingRequirements.TeachingRequirements_subjectId_schoolId_fkey',
    'TeachingRequirements.TeachingRequirements_teacherId_schoolId_fkey',
    'TimetablePublications.TimetablePublications_academicYearId_schoolId_fkey',
    'TimplanCredits.TimplanCredits_academicYearId_schoolId_fkey',
    'TimplanCredits.TimplanCredits_studentGroupId_schoolId_fkey',
    'TimplanCredits.TimplanCredits_subjectId_schoolId_fkey',
    'TimplanStatementPublications.TimplanStatementPublications_academicYearId_schoolId_fkey',
    'TimplanStatements.TimplanStatements_publicationId_academicYearId_asOfDate_schoolI',
    'TimplanStatements.TimplanStatements_studentId_schoolId_fkey',
    'UserRoleChanges.UserRoleChanges_userId_schoolId_fkey'];
  -- The list can only get shorter. It is checked to be exactly the keys that follow their parent (below), so
  -- a new key that follows could be passed by adding its name; the ceiling (max_names) makes that a decision
  -- that shows in the diff, a number raised on purpose with a reason in the change. 98 is what the schema of
  -- 20270118090000 has. When the list gets shorter, lower the ceiling with it, or the next name added fits
  -- under it.
  max_names constant int := 98;
  found text[];
  extra text[];
  gone text[];
  dup text[];
BEGIN
  SELECT array_agg(f.tbl || '.' || f.conname ORDER BY f.tbl || '.' || f.conname COLLATE "C") INTO found FROM pg_temp.tk_follows('public'::regnamespace) f;
  SELECT array_agg(f ORDER BY f COLLATE "C") INTO extra FROM unnest(found) f WHERE f <> ALL (exempt);
  SELECT array_agg(e ORDER BY e COLLATE "C") INTO gone FROM unnest(exempt) e WHERE e <> ALL (coalesce(found, '{}'));
  SELECT array_agg(e ORDER BY e COLLATE "C") INTO dup FROM (SELECT e FROM unnest(exempt) e GROUP BY e HAVING count(*) > 1) d;
  IF extra IS NOT NULL THEN
    RAISE EXCEPTION 'tenant keys 388: a key that holds a school follows its parent when the parent is updated (ON UPDATE is not NO ACTION): % (make it ON UPDATE NO ACTION, as 20270115090000 did for 38 others: a parent moved to another school would carry its rows along without a word)', extra;
  END IF;
  IF gone IS NOT NULL THEN
    RAISE EXCEPTION 'tenant keys 388: a key this list names no longer follows its parent (it is gone, or it is NO ACTION now): % (take it off the list)', gone;
  END IF;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'tenant keys 388: named twice in the list: %', dup;
  END IF;
  IF cardinality(exempt) > max_names THEN
    RAISE EXCEPTION 'tenant keys 388: the list names % keys, more than its ceiling of %: a key that follows its parent was added to the list instead of being made ON UPDATE NO ACTION (if it has to follow, raise max_names in this change and say why)', cardinality(exempt), max_names;
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 389: the guard's predicate, over stand-ins.
--
-- The keys that follow their parent are reported, those that do not are not: NO ACTION and RESTRICT, a key of
-- one column, a key that holds nothing of the child's school, and a table without a school. A guard that let
-- one of the first through, or reported one of the last, fails here.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  got text[];
BEGIN
  CREATE TEMP TABLE tk_up_parent (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, other uuid NOT NULL, UNIQUE (id, "schoolId"), UNIQUE (id, other));
  -- Do not follow.
  CREATE TEMP TABLE tk_up_noaction (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid,
                                    FOREIGN KEY (x, "schoolId") REFERENCES tk_up_parent (id, "schoolId") ON UPDATE NO ACTION);
  CREATE TEMP TABLE tk_up_default (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid,
                                   FOREIGN KEY (x, "schoolId") REFERENCES tk_up_parent (id, "schoolId"));
  CREATE TEMP TABLE tk_up_restrict (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid,
                                    FOREIGN KEY (x, "schoolId") REFERENCES tk_up_parent (id, "schoolId") ON UPDATE RESTRICT);
  CREATE TEMP TABLE tk_up_single (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid REFERENCES tk_up_parent (id) ON UPDATE CASCADE);
  -- A key that holds nothing of the child's school (the parent's school is held by a column that is not the child's).
  CREATE TEMP TABLE tk_up_other (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid, y uuid,
                                 FOREIGN KEY (x, y) REFERENCES tk_up_parent (id, other) ON UPDATE CASCADE);
  -- Tables with no school of their own.
  CREATE TEMP TABLE tk_up_bare_parent (id uuid PRIMARY KEY, y uuid NOT NULL, UNIQUE (id, y));
  CREATE TEMP TABLE tk_up_bare (id uuid PRIMARY KEY, x uuid, y uuid, FOREIGN KEY (x, y) REFERENCES tk_up_bare_parent (id, y) ON UPDATE CASCADE);
  -- Follow.
  CREATE TEMP TABLE tk_up_cascade (id uuid PRIMARY KEY, "schoolId" uuid NOT NULL, x uuid,
                                   FOREIGN KEY (x, "schoolId") REFERENCES tk_up_parent (id, "schoolId") ON UPDATE CASCADE);
  CREATE TEMP TABLE tk_up_setnull (id uuid PRIMARY KEY, "schoolId" uuid, x uuid,
                                   FOREIGN KEY (x, "schoolId") REFERENCES tk_up_parent (id, "schoolId") ON UPDATE SET NULL);
  -- A table whose school is not called "schoolId" (RoomLoans: ownerSchoolId, borrowerSchoolId).
  CREATE TEMP TABLE tk_up_loan_owner (id uuid PRIMARY KEY, "ownerSchoolId" uuid NOT NULL, "borrowerSchoolId" uuid NOT NULL, x uuid,
                                      FOREIGN KEY (x, "ownerSchoolId") REFERENCES tk_up_parent (id, "schoolId") ON UPDATE CASCADE);
  CREATE TEMP TABLE tk_up_loan_noaction (id uuid PRIMARY KEY, "ownerSchoolId" uuid NOT NULL, "borrowerSchoolId" uuid NOT NULL, x uuid,
                                         FOREIGN KEY (x, "borrowerSchoolId") REFERENCES tk_up_parent (id, "schoolId") ON UPDATE NO ACTION);
  SELECT array_agg(f.tbl ORDER BY f.tbl COLLATE "C") INTO got FROM pg_temp.tk_follows(pg_my_temp_schema()) f;
  IF got IS DISTINCT FROM ARRAY['tk_up_cascade', 'tk_up_loan_owner', 'tk_up_setnull'] THEN
    RAISE EXCEPTION 'tenant keys 389: the guard reported % over the stand-ins, not the keys that follow their parent (tk_up_cascade, tk_up_loan_owner, tk_up_setnull)', got;
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Frånvarostatistik över tid (D6, 20270121090000), the owner's side of sections
-- 390-394: what a policy cannot say, and what only the owner may call.
--
--   390o  the table: its columns (not one that names a person), its checks
--         (five pupils behind a group and behind a figure, a month is its first
--         day), its keys (a class of the same school, gone with its class),
--         and its two unique indexes
--   391o  the count, month by month, from hand-made marks: the definition
--         (what a mark of each kind comes to, a cancelled lesson, a late
--         arrival capped at the lesson), the class a pupil sat in on the day,
--         the smallest group, and that a second night changes nothing
--   392o  the nights: the plan, the trim, the guard over a month whose marks
--         may be gone, and the sums that outlive the attendance they were
--         counted from; the lessons of a month are Rapporteringsgradens (once
--         each, a teacher who has left still has hers, and the two lesson
--         functions differ by that one condition and no other)
--   394   the mentor: the pupils and the classes of Frånvarobevakningen's
--         mentor definition are the ones the statistics hand a mentor
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.d6o_expect(p_label text, p_got text, p_expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION E'frånvarostatistik %:\n   got      %\n   expected %', p_label, coalesce(p_got, '<null>'), p_expected;
  END IF;
END $$;

-- A statement that must be refused, with a part of the refusal's text.
CREATE FUNCTION pg_temp.d6o_refuses(p_sql text, p_fragment text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  refused boolean := false;
  msg text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    refused := true;
    msg := SQLERRM || ' [' || SQLSTATE || ']';
  END;
  IF NOT refused THEN
    RAISE EXCEPTION 'frånvarostatistik: % was not refused', p_sql;
  END IF;
  IF msg NOT LIKE '%' || p_fragment || '%' THEN
    RAISE EXCEPTION 'frånvarostatistik: % was refused with [%], not [%]', p_sql, msg, p_fragment;
  END IF;
END $$;

-- A school of its own: a läsår from 2025-08-01 to 2096, class A with p_a pupils and class B with p_b (a1.., b1..;
-- pupil emails d6o-<slug>-<name>), one subject and one teacher. The pupils' history begins on 2025-08-01.
CREATE FUNCTION pg_temp.d6o_school(p_slug text, p_a integer, p_b integer) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  s uuid; y uuid; ga uuid; gb uuid; u uuid; i integer;
BEGIN
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('D6 ' || p_slug, p_slug, 'Europe/Stockholm', now()) RETURNING id INTO s;
  -- The school has decided to run the fixed cleanings (20270403090000): section 392o asserts the trim of the statistics, which a school with no decision does
  -- until 2027-01-01 and not after, and a test must not change its answer with the date.
  INSERT INTO "FixedCleaningSettings" ("schoolId", "runs") VALUES (s, true);
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s, 'D6 ' || p_slug, '2025-08-01', '2096-07-31', true, now()) RETURNING id INTO y;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y, 'A', 7, now()) RETURNING id INTO ga;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y, 'B', 7, now()) RETURNING id INTO gb;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s, 'D6', 'D6', now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'd6o-' || p_slug || '-t@example.invalid', 'D6', 'Lärare', 'TEACHER', gen_random_uuid(), true, now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
  VALUES (s, 'd6o-' || p_slug || '-adm@example.invalid', 'D6', 'Admin', 'SCHOOL_ADMIN', 'FULL', gen_random_uuid(), true, now());
  FOR i IN 1..p_a LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (s, 'd6o-' || p_slug || '-a' || i || '@example.invalid', 'A', 'Elev' || i, 'STUDENT', gen_random_uuid(), true, now()) RETURNING id INTO u;
  END LOOP;
  FOR i IN 1..p_b LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (s, 'd6o-' || p_slug || '-b' || i || '@example.invalid', 'B', 'Elev' || i, 'STUDENT', gen_random_uuid(), true, now()) RETURNING id INTO u;
  END LOOP;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom")
  SELECT s, x."id", y, CASE WHEN x."email" ~ '-a[0-9]+@' THEN ga ELSE gb END, 7, '2025-08-01' FROM "Users" x WHERE x."schoolId" = s AND x."role" = 'STUDENT';
  UPDATE "Users" SET "studentGroupId" = CASE WHEN "email" ~ '-a[0-9]+@' THEN ga ELSE gb END WHERE "schoolId" = s AND "role" = 'STUDENT';
  RETURN s;
END $$;

-- Acts as the scenario school's administrator for the rest of the transaction (the doors read the claims).
CREATE FUNCTION pg_temp.d6o_login(p_school uuid, p_slug text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', (SELECT "authId" FROM "Users" WHERE "schoolId" = p_school AND email = 'd6o-' || p_slug || '-adm@example.invalid'), 'role', 'authenticated')::text, true);
  PERFORM set_config('app.chosen_school_id', '', true);
END $$;

-- A lesson of a class with its marks: p_marks is 'a1=PRESENT,a2=EXCUSED' (the pupil's name, its status). The lesson is
-- p_mins long from p_hour:00, and the teacher of the school is on it.
CREATE FUNCTION pg_temp.d6o_lesson(p_school uuid, p_slug text, p_class text, p_day date, p_hour integer, p_mins integer,
                                   p_status text, p_marks text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  l uuid;
  starts timestamptz := (p_day + make_time(p_hour, 0, 0)) AT TIME ZONE 'Europe/Stockholm';
  m text;
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES (p_school, (SELECT id FROM "Subjects" WHERE "schoolId" = p_school AND code = 'D6'),
          (SELECT id FROM "StudentGroups" WHERE "schoolId" = p_school AND name = p_class), p_day, starts,
          starts + make_interval(mins => p_mins), p_status::"LessonStatus", now()) RETURNING id INTO l;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role)
  VALUES (p_school, l, (SELECT id FROM "Users" WHERE "schoolId" = p_school AND email = 'd6o-' || p_slug || '-t@example.invalid'), 'LEAD');
  IF coalesce(p_marks, '') <> '' THEN
    FOREACH m IN ARRAY string_to_array(p_marks, ',') LOOP
      INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt")
      VALUES (p_school, l, (SELECT id FROM "Users" WHERE "schoolId" = p_school AND email = 'd6o-' || p_slug || '-' || split_part(m, '=', 1) || '@example.invalid'),
              split_part(m, '=', 2)::"AttendanceStatus", now());
    END LOOP;
  END IF;
  RETURN l;
END $$;

-- The stored figures of a school's month, as one line: 'class pupils/registered recorded/valid/absent/late/lateCount held/reported'.
CREATE FUNCTION pg_temp.d6o_rows(p_school uuid, p_month date) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(coalesce(g."name", 'school') || ' ' || a."pupils" || '/' || a."pupilsRegistered" || ' '
                             || coalesce(a."recordedMinutes"::text, '-') || '/' || coalesce(a."validMinutes"::text, '-') || '/' || coalesce(a."absentMinutes"::text, '-')
                             || '/' || coalesce(a."lateMinutes"::text, '-') || '/' || coalesce(a."lateCount"::text, '-')
                             || ' ' || a."lessonsHeld" || '/' || a."lessonsReported", ' | ' ORDER BY coalesce(g."name", '')), '')
    FROM "AbsenceStatsMonths" a LEFT JOIN "StudentGroups" g ON g."id" = a."studentGroupId"
   WHERE a."schoolId" = p_school AND a."month" = p_month
$$;

-- Asks a door of the statistics under a login's claims (ok:<rows> or err:<SQLSTATE>), as the owner may.
CREATE FUNCTION pg_temp.d6o_as(p_sub text, p_q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_sub IS NULL THEN '' ELSE json_build_object('sub', p_sub, 'role', 'authenticated')::text END, true);
  PERFORM set_config('app.chosen_school_id', '', true);
  BEGIN
    EXECUTE 'SELECT count(*) FROM (' || p_q || ') x' INTO n;
    RETURN 'ok:' || n;
  EXCEPTION WHEN OTHERS THEN
    RETURN 'err:' || SQLSTATE;
  END;
END $$;

-- 390o: the table.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-franvarostatistik-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-franvarostatistik-annan');
  c8a uuid := (SELECT id FROM "StudentGroups" WHERE "schoolId" = school AND name = 'FS8A');
  c_other uuid := (SELECT id FROM "StudentGroups" WHERE "schoolId" = other AND name = 'FS9A');
  ins constant text := 'INSERT INTO "AbsenceStatsMonths" ("schoolId", "studentGroupId", "month", "throughDay", "pupils", "pupilsRegistered", "recordedMinutes", "validMinutes", "absentMinutes", "lateMinutes", "lateCount", "lessonsHeld", "lessonsReported") VALUES ';
  fk record;
  cols text;
BEGIN
  -- No column names a person, and no key goes to Users: the sums have no pupil, and a test fails a table that gets one.
  SELECT string_agg(a.attname, ',' ORDER BY a.attnum) INTO cols
    FROM pg_attribute a WHERE a.attrelid = '"AbsenceStatsMonths"'::regclass AND a.attnum > 0 AND NOT a.attisdropped;
  PERFORM pg_temp.d6o_expect('390o the columns', cols,
    'id,schoolId,studentGroupId,month,throughDay,pupils,pupilsRegistered,recordedMinutes,validMinutes,absentMinutes,lateMinutes,lateCount,lessonsHeld,lessonsReported,computedAt');
  PERFORM pg_temp.d6o_expect('390o the keys',
    (SELECT string_agg(c.confrelid::regclass::text || ' ' || c.confdeltype::text || c.confupdtype::text, ', ' ORDER BY c.confrelid::regclass::text COLLATE "C")
       FROM pg_constraint c WHERE c.conrelid = '"AbsenceStatsMonths"'::regclass AND c.contype = 'f'),
    '"Schools" cc, "StudentGroups" ca');
  PERFORM pg_temp.d6o_expect('390o the class key is composite',
    (SELECT array_length(c.conkey, 1)::text FROM pg_constraint c WHERE c.conrelid = '"AbsenceStatsMonths"'::regclass AND c.conname = 'AbsenceStatsMonths_studentGroupId_schoolId_fkey'), '2');

  -- The smallest group is one number in three places.
  PERFORM pg_temp.d6o_expect('390o the group size', app.absence_stats_min_group()::text, '5');
  PERFORM pg_temp.d6o_expect('390o the check says the same',
    (SELECT CASE WHEN pg_get_constraintdef(c.oid) LIKE '%pupils% >= 5%' THEN 'five' ELSE pg_get_constraintdef(c.oid) END
       FROM pg_constraint c WHERE c.conrelid = '"AbsenceStatsMonths"'::regclass AND c.conname = 'AbsenceStatsMonths_a_group_has_five_pupils'), 'five');

  -- A good row, and each way a row is refused (the fixtures' own months out of the way).
  DELETE FROM "AbsenceStatsMonths" WHERE "schoolId" = school;
  EXECUTE ins || format('(%L, NULL, ''2020-03-01'', ''2020-03-31'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school);
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, NULL, ''2020-03-01'', ''2020-03-31'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school), 'AbsenceStatsMonths_school_month_key');
  EXECUTE ins || format('(%L, %L, ''2020-03-01'', ''2020-03-31'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school, c8a);
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-03-01'', ''2020-03-15'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school, c8a), 'AbsenceStatsMonths_class_month_key');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 4, 0, NULL, NULL, NULL, NULL, NULL, 10, 9)', school, c8a), 'a_group_has_five_pupils');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 10, 100, 10, 20, 5, 1, 10, 9)', school, c8a), 'counts_are_counts');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 9, 100, 10, 20, 5, 1, 9, 10)', school, c8a), 'counts_are_counts');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 9, 100, 10, 20, 5, 1, -1, -2)', school, c8a), 'counts_are_counts');
  -- Fewer than five pupils behind the minutes: none may be stored. Five or more: all must be.
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 4, 100, 10, 20, 5, 1, 10, 9)', school, c8a), 'a_figure_has_five_pupils_behind_it');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 4, 0, 0, 0, 0, 0, 10, 9)', school, c8a), 'a_figure_has_five_pupils_behind_it');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 5, NULL, NULL, NULL, NULL, NULL, 10, 9)', school, c8a), 'a_figure_has_five_pupils_behind_it');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 5, 100, 10, 20, NULL, 1, 10, 9)', school, c8a), 'a_figure_has_five_pupils_behind_it');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 5, 100, 50, 40, 20, 1, 10, 9)', school, c8a), 'a_figure_has_five_pupils_behind_it');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 5, 100, -5, 20, 5, 1, 10, 9)', school, c8a), 'a_figure_has_five_pupils_behind_it');
  -- A month is its first day, and the last day counted is in it.
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-02'', ''2020-04-30'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school, c8a), 'a_month_is_its_first_day');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-05-01'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school, c8a), 'a_through_day_is_in_the_month');
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-03-31'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school, c8a), 'a_through_day_is_in_the_month');
  -- The class is the school's own: another school's class cannot carry a row of this one.
  PERFORM pg_temp.d6o_refuses(ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', school, c_other), 'AbsenceStatsMonths_studentGroupId_schoolId_fkey');
  EXECUTE ins || format('(%L, %L, ''2020-04-01'', ''2020-04-30'', 9, 9, 100, 10, 20, 5, 1, 10, 9)', other, c_other);

  -- A school takes its months with it; a class takes its own and the school's stay.
  PERFORM pg_temp.d6o_expect('390o the class before it is gone', (SELECT count(*)::text FROM "AbsenceStatsMonths" WHERE "schoolId" = school), '2');
  DELETE FROM "AbsenceStatsMonths" WHERE "schoolId" = other;
  PERFORM set_config('session_replication_role', 'replica', true);
  DELETE FROM "StudentEnrollments" WHERE "studentGroupId" = c8a;
  DELETE FROM "CalendarLessons" WHERE "studentGroupId" = c8a;
  DELETE FROM "TeacherDuties" WHERE "studentGroupId" = c8a;
  UPDATE "StudentGroups" SET "predecessorId" = NULL WHERE "predecessorId" = c8a;
  PERFORM set_config('session_replication_role', 'origin', true);
  DELETE FROM "StudentGroups" WHERE id = c8a;
  PERFORM pg_temp.d6o_expect('390o a class takes its months and the school keeps its own',
    (SELECT count(*) || '/' || count(*) FILTER (WHERE "studentGroupId" IS NULL) FROM "AbsenceStatsMonths" WHERE "schoolId" = school), '1/1');
END $$;
ROLLBACK;

-- 391o: the count. A school of its own, in February 2026.
--
-- Class A has six pupils (a1..a6), class B four (b1..b4). A's lessons:
--   Mon 2026-02-02 08:00  50 min: a1 PRESENT, a2 EXCUSED, a3 ABSENT, a4 LATE, a5 UNKNOWN, a6 no mark
--   Mon 2026-02-02 09:00  10 min: a1 ABSENT, a4 LATE (15 minutes of a lesson of 10: 10)
--   Mon 2026-02-02 10:00  50 min CANCELLED: everyone ABSENT (counts for nothing)
--   Mon 2026-02-02 11:00  50 min COMPLETED: a1 ABSENT, a2 PRESENT, a5 PRESENT
--   Tue 2026-02-03 08:00  50 min: nobody marked (held, never reported)
-- B's lesson Mon 2026-02-02 09:00 (50 min): b1..b4 PRESENT.
-- So A: recorded 4*50 + 2*10 + 3*50 = 370 (the UNKNOWN is not recorded), valid 50, absent 50 + 10 + 50 = 110,
-- late 15 + 10 = 25 in two marks, five pupils with a mark (a1..a5), four lessons held and three reported. B
-- has four pupils: no row, but its 200 minutes and its lesson are in the school's: ten pupils, nine with
-- a mark, 570 recorded, five lessons held and four reported.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-def', 6, 4);
  feb constant date := '2026-02-01';
  l uuid;
  w text;
BEGIN
  PERFORM pg_temp.d6o_lesson(s, 'd6o-def', 'A', '2026-02-02', 8, 50, 'SCHEDULED', 'a1=PRESENT,a2=EXCUSED,a3=ABSENT,a4=LATE,a5=UNKNOWN');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-def', 'A', '2026-02-02', 9, 10, 'SCHEDULED', 'a1=ABSENT,a4=LATE');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-def', 'A', '2026-02-02', 10, 50, 'CANCELLED', 'a1=ABSENT,a2=ABSENT,a3=ABSENT,a4=ABSENT,a5=ABSENT,a6=ABSENT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-def', 'A', '2026-02-02', 11, 50, 'COMPLETED', 'a1=ABSENT,a2=PRESENT,a5=PRESENT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-def', 'A', '2026-02-03', 8, 50, 'SCHEDULED', NULL);
  PERFORM pg_temp.d6o_lesson(s, 'd6o-def', 'B', '2026-02-02', 9, 50, 'SCHEDULED', 'b1=PRESENT,b2=PRESENT,b3=PRESENT,b4=PRESENT');

  SELECT m.written || '/' || m.removed || '/' || m.classes INTO w FROM app.absence_stats_month(s, feb, '2026-03-01') m;
  PERFORM pg_temp.d6o_expect('391o the first night writes the school and one class', w, '2/0/1');
  PERFORM pg_temp.d6o_expect('391o the month, by hand', pg_temp.d6o_rows(s, feb),
    'school 10/9 570/50/110/25/2 5/4 | A 6/5 370/50/110/25/2 4/3');
  PERFORM pg_temp.d6o_expect('391o the last day counted', (SELECT string_agg(DISTINCT "throughDay"::text, ',') FROM "AbsenceStatsMonths" WHERE "schoolId" = s), '2026-02-28');
  SELECT m.written || '/' || m.removed || '/' || m.classes INTO w FROM app.absence_stats_month(s, feb, '2026-03-01') m;
  PERFORM pg_temp.d6o_expect('391o a second night changes nothing', w, '0/0/1');

  -- The month that is going on counts up to the day asked, and says which.
  SELECT m.written || '/' || m.removed || '/' || m.classes INTO w FROM app.absence_stats_month(s, feb, '2026-02-02') m;
  PERFORM pg_temp.d6o_expect('391o a month counted to its second day rewrites both rows', w, '2/0/1');
  PERFORM pg_temp.d6o_expect('391o the day it counted to', (SELECT string_agg(DISTINCT "throughDay"::text, ',') FROM "AbsenceStatsMonths" WHERE "schoolId" = s), '2026-02-02');
  PERFORM pg_temp.d6o_expect('391o the lesson of the 3rd is not in it', pg_temp.d6o_rows(s, feb),
    'school 10/9 570/50/110/25/2 4/4 | A 6/5 370/50/110/25/2 3/3');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');

  -- One changed mark changes the class and the school, and nothing else is written.
  UPDATE "AttendanceRecords" SET status = 'EXCUSED'
   WHERE "calendarLessonId" = (SELECT id FROM "CalendarLessons" WHERE "schoolId" = s AND date = '2026-02-02' AND extract(hour FROM "startsAt" AT TIME ZONE 'Europe/Stockholm') = 11)
     AND "studentId" = (SELECT id FROM "Users" WHERE "schoolId" = s AND email = 'd6o-d6o-def-a1@example.invalid');
  SELECT m.written || '/' || m.removed || '/' || m.classes INTO w FROM app.absence_stats_month(s, feb, '2026-03-01') m;
  PERFORM pg_temp.d6o_expect('391o a changed mark rewrites the two rows', w, '2/0/1');
  PERFORM pg_temp.d6o_expect('391o and moves 50 minutes from ogiltig to giltig', pg_temp.d6o_rows(s, feb),
    'school 10/9 570/100/60/25/2 5/4 | A 6/5 370/100/60/25/2 4/3');
  UPDATE "AttendanceRecords" SET status = 'ABSENT'
   WHERE "calendarLessonId" = (SELECT id FROM "CalendarLessons" WHERE "schoolId" = s AND date = '2026-02-02' AND extract(hour FROM "startsAt" AT TIME ZONE 'Europe/Stockholm') = 11)
     AND "studentId" = (SELECT id FROM "Users" WHERE "schoolId" = s AND email = 'd6o-d6o-def-a1@example.invalid');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');

  -- A pupil with five marks gone: the class has five pupils and four with a mark, so the minutes go, not the lessons.
  DELETE FROM "AttendanceRecords" WHERE "studentId" = (SELECT id FROM "Users" WHERE "schoolId" = s AND email = 'd6o-d6o-def-a5@example.invalid');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('391o four pupils with a mark: no minute for the class, the lessons stay; the school has eight', pg_temp.d6o_rows(s, feb),
    'school 10/8 520/50/110/25/2 5/4 | A 6/4 -/-/-/-/- 4/3');

  -- A pupil with a mark and no history is in the school's sums and in no class's.
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'd6o-d6o-def-x1@example.invalid', 'X', 'Utan klass', 'STUDENT', gen_random_uuid(), true, now());
  PERFORM pg_temp.d6o_lesson(s, 'd6o-def', 'A', '2026-02-04', 8, 50, 'SCHEDULED', 'x1=ABSENT');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('391o a pupil with no class is in the school and in no class', pg_temp.d6o_rows(s, feb),
    'school 11/9 570/50/160/25/2 6/5 | A 6/4 -/-/-/-/- 5/4');
END $$;
ROLLBACK;

-- 391o: the class a pupil sat in on the day. a1 sits in A until 2026-02-04, then in B (a move that A's history keeps);
-- the activation then empties both classes and the months come out the same. Lessons of A on the 2nd and the 3rd
-- (a1 present, the rest present) and of B on the 4th and the 5th.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-cls', 5, 4);
  feb constant date := '2026-02-01';
  a1 uuid;
  ga uuid;
  gb uuid;
  y uuid;
  before text;
  pa text;
  pb text;
  five constant text := 'a1=PRESENT,a2=PRESENT,a3=PRESENT,a4=PRESENT,a5=PRESENT';
BEGIN
  SELECT id INTO a1 FROM "Users" WHERE "schoolId" = s AND email = 'd6o-d6o-cls-a1@example.invalid';
  SELECT id INTO ga FROM "StudentGroups" WHERE "schoolId" = s AND name = 'A';
  SELECT id INTO gb FROM "StudentGroups" WHERE "schoolId" = s AND name = 'B';
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = s;
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE "StudentEnrollments" SET "validTo" = '2026-02-04' WHERE "studentId" = a1;
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom") VALUES (s, a1, y, gb, 7, '2026-02-04');
  UPDATE "Users" SET "studentGroupId" = gb WHERE id = a1;
  PERFORM pg_temp.d6o_lesson(s, 'd6o-cls', 'A', '2026-02-02', 8, 50, 'SCHEDULED', five);
  PERFORM pg_temp.d6o_lesson(s, 'd6o-cls', 'A', '2026-02-03', 8, 50, 'SCHEDULED', five);
  PERFORM pg_temp.d6o_lesson(s, 'd6o-cls', 'B', '2026-02-04', 8, 50, 'SCHEDULED', 'a1=ABSENT,b1=PRESENT,b2=PRESENT,b3=PRESENT,b4=PRESENT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-cls', 'B', '2026-02-05', 8, 50, 'SCHEDULED', 'a1=ABSENT,b1=PRESENT,b2=PRESENT,b3=PRESENT,b4=PRESENT');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  -- A: five pupils, each marked on both its days (the day a1 left is the day after the last). B: four and a1 = five, a1 absent twice.
  PERFORM pg_temp.d6o_expect('391o the class on the day', pg_temp.d6o_rows(s, feb),
    'school 9/9 1000/0/100/0/0 4/4 | A 5/5 500/0/0/0/0 2/2 | B 5/5 500/0/100/0/0 2/2');
  before := pg_temp.d6o_rows(s, feb);
  -- The patterns read the class by the day as well: A's are the Monday and Tuesday of its five pupils, with a1 only on
  -- the days he sat in it; B's are the Wednesday and Thursday of its four and a1, who is absent on both.
  PERFORM pg_temp.d6o_login(s, 'd6o-cls');
  pa := (SELECT string_agg(key || ' ' || recorded_minutes || '/' || absent_minutes, ' | ' ORDER BY key) FROM app.absence_stats_patterns(ga, NULL, '2026-02-01', '2026-02-28') WHERE dimension = 'WEEKDAY');
  pb := (SELECT string_agg(key || ' ' || recorded_minutes || '/' || absent_minutes, ' | ' ORDER BY key) FROM app.absence_stats_patterns(gb, NULL, '2026-02-01', '2026-02-28') WHERE dimension = 'WEEKDAY');
  PERFORM pg_temp.d6o_expect('391o the patterns of A, by the day', pa, '1 250/0 | 2 250/0');
  PERFORM pg_temp.d6o_expect('391o the patterns of B, by the day', pb, '3 250/50 | 4 250/50');
  -- The pupils of a class add up to the class: a1's rows are the days he sat in each, not every mark of the month.
  PERFORM pg_temp.d6o_expect('391o the pupils of A add up to A’s month',
    (SELECT sum(recorded_minutes) || '/' || sum(absent_minutes) || '/' || count(*) FROM app.absence_stats_class_pupils(ga, '2026-02-01', '2026-02-28')), '500/0/5');
  PERFORM pg_temp.d6o_expect('391o and a1 has his two days in A',
    (SELECT recorded_minutes || '/' || absent_minutes FROM app.absence_stats_class_pupils(ga, '2026-02-01', '2026-02-28') WHERE first_name = 'A' AND last_name = 'Elev1'), '100/0');
  PERFORM pg_temp.d6o_expect('391o the pupils of B add up to B’s month',
    (SELECT sum(recorded_minutes) || '/' || sum(absent_minutes) || '/' || count(*) FROM app.absence_stats_class_pupils(gb, '2026-02-01', '2026-02-28')), '500/100/5');
  PERFORM pg_temp.d6o_expect('391o and a1 has his two days in B, absent on both',
    (SELECT recorded_minutes || '/' || absent_minutes FROM app.absence_stats_class_pupils(gb, '2026-02-01', '2026-02-28') WHERE first_name = 'A' AND last_name = 'Elev1'), '100/100');
  -- The period's first day counts: one lesson, on the 2nd, five pupils.
  PERFORM pg_temp.d6o_expect('391o a period that is the first lesson day only has that day',
    (SELECT sum(recorded_minutes) || '/' || count(*) FROM app.absence_stats_class_pupils(ga, '2026-02-02', '2026-02-02')), '250/5');
  -- The period's last day is the day a1 joined B: he is on the list with that day's lesson.
  PERFORM pg_temp.d6o_expect('391o a period that ends the day a1 joined B has him, with that day',
    (SELECT recorded_minutes || '/' || absent_minutes FROM app.absence_stats_class_pupils(gb, '2026-02-02', '2026-02-04') WHERE first_name = 'A' AND last_name = 'Elev1'), '50/50');
  -- A period that holds only the days before the move shows a1 in A only.
  PERFORM pg_temp.d6o_expect('391o a period of the days before the move: a1 is in A and in no B',
    (SELECT count(*) FROM app.absence_stats_class_pupils(gb, '2026-02-02', '2026-02-03') WHERE first_name = 'A' AND last_name = 'Elev1')::text, '0');
  -- The activation: every pupil moves on and the classes are left empty. The months stand.
  UPDATE "Users" SET "studentGroupId" = NULL WHERE "schoolId" = s AND role = 'STUDENT';
  UPDATE "StudentEnrollments" SET "validTo" = '2026-02-28' WHERE "schoolId" = s AND "validTo" IS NULL;
  PERFORM pg_temp.u12_absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('391o the activation empties the classes and the month is the same', pg_temp.d6o_rows(s, feb), before);
  PERFORM pg_temp.d6o_login(s, 'd6o-cls');
  PERFORM pg_temp.d6o_expect('391o and so are the patterns of A',
    (SELECT string_agg(key || ' ' || recorded_minutes || '/' || absent_minutes, ' | ' ORDER BY key) FROM app.absence_stats_patterns(ga, NULL, '2026-02-01', '2026-02-28') WHERE dimension = 'WEEKDAY'), pa);
  -- And without the history it would not be: the marks would belong to no class.
  DELETE FROM "StudentEnrollments" WHERE "schoolId" = s;
  PERFORM pg_temp.u12_absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('391o with no history the classes have no pupils and no row', pg_temp.d6o_rows(s, feb), 'school 9/9 1000/0/100/0/0 4/4');
END $$;
ROLLBACK;


-- 391o: a class and its predecessor. The five pupils a1..a5 of A move on to N (A's successor) on 2026-01-15; a6 goes to B, whose
-- mentor is somebody else. A had a lesson on 2025-12-01 (a6 present too) and N has one on 2026-02-02. N's pupils are N's own
-- five, with the days of both classes (as N's patterns are): a6 sat in A and never came to N, so she is not on N's list, not
-- for an administrator and not for N's mentor, who could not open her card either. A period that holds only the days in N
-- shows N's day alone.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-lin', 6, 0);
  ga uuid; gb uuid; gn uuid; y uuid; mentor uuid; msub uuid := gen_random_uuid(); a6 uuid; names text; r record; opened int := 0;
  five constant text := 'a1=PRESENT,a2=PRESENT,a3=PRESENT,a4=PRESENT,a5=PRESENT';
BEGIN
  SELECT id INTO ga FROM "StudentGroups" WHERE "schoolId" = s AND name = 'A';
  SELECT id INTO gb FROM "StudentGroups" WHERE "schoolId" = s AND name = 'B';
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = s;
  SELECT id INTO a6 FROM "Users" WHERE "schoolId" = s AND email = 'd6o-d6o-lin-a6@example.invalid';
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "predecessorId", "updatedAt") VALUES (s, y, 'N', 8, ga, now()) RETURNING id INTO gn;
  UPDATE "StudentEnrollments" SET "validTo" = '2026-01-15' WHERE "schoolId" = s AND "studentGroupId" = ga;
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom")
  SELECT s, x."id", y, CASE WHEN x."email" ~ '-a6@' THEN gb ELSE gn END, 8, '2026-01-15' FROM "Users" x WHERE x."schoolId" = s AND x."role" = 'STUDENT';
  UPDATE "Users" SET "studentGroupId" = CASE WHEN "email" ~ '-a6@' THEN gb ELSE gn END WHERE "schoolId" = s AND "role" = 'STUDENT';
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'd6o-d6o-lin-mn@example.invalid', 'M', 'MentorN', 'TEACHER', msub, true, now()) RETURNING id INTO mentor;
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
  VALUES (s, mentor, y, 'MENTORSKAP', 'Mentor N', 60, gn, now());
  PERFORM pg_temp.d6o_lesson(s, 'd6o-lin', 'A', '2025-12-01', 8, 50, 'SCHEDULED', five || ',a6=PRESENT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-lin', 'N', '2026-02-02', 8, 50, 'SCHEDULED', five);
  PERFORM pg_temp.d6o_login(s, 'd6o-lin');
  PERFORM pg_temp.d6o_expect('391o the cohort in N has the days in A and in N',
    (SELECT sum(recorded_minutes) || '/' || count(*) FROM app.absence_stats_class_pupils(gn, '2025-11-01', '2026-02-28')), '500/5');
  PERFORM pg_temp.d6o_expect('391o and the days in N alone, when the period is those',
    (SELECT sum(recorded_minutes) || '/' || count(*) FROM app.absence_stats_class_pupils(gn, '2026-01-20', '2026-02-28')), '250/5');
  PERFORM pg_temp.d6o_expect('391o A itself has its own day, and the successor’s is not its: all six sat in A',
    (SELECT sum(recorded_minutes) || '/' || count(*) FROM app.absence_stats_class_pupils(ga, '2025-11-01', '2026-02-28')), '300/6');
  PERFORM pg_temp.d6o_expect('391o a6 is on A’s list and on no list of N’s',
    (SELECT count(*)::text FROM app.absence_stats_class_pupils(gn, '2025-08-01', '2026-11-06') WHERE last_name = 'Elev6'), '0');
  PERFORM pg_temp.d6o_expect('391o and N’s list is N’s five, by name',
    (SELECT string_agg(last_name, ',' ORDER BY last_name COLLATE "C") FROM app.absence_stats_class_pupils(gn, '2025-08-01', '2026-11-06')), 'Elev1,Elev2,Elev3,Elev4,Elev5');
  -- The mentor of N, asking for a period that reaches back into A (the web’s “Alla” and “Föregående läsår”).
  PERFORM set_config('request.jwt.claims', json_build_object('sub', msub, 'role', 'authenticated')::text, true);
  PERFORM set_config('app.chosen_school_id', '', true);
  SELECT string_agg(last_name || ' ' || recorded_minutes, ',' ORDER BY last_name COLLATE "C") INTO names
    FROM app.absence_stats_class_pupils(gn, '2025-08-01', '2026-11-06');
  PERFORM pg_temp.d6o_expect('391o the mentor of N gets N’s five and nobody who only sat in A', names, 'Elev1 100,Elev2 100,Elev3 100,Elev4 100,Elev5 100');
  -- Every pupil the list names the mentor may open: the list and the card are the same set.
  FOR r IN SELECT student_id FROM app.absence_stats_class_pupils(gn, '2025-08-01', '2026-11-06') LOOP
    IF pg_temp.d6o_as(msub::text, format($q$SELECT * FROM app.absence_stats_pupil_head(%L)$q$, r.student_id)) <> 'ok:1' THEN
      RAISE EXCEPTION 'frånvarostatistik 391o: the mentor of N is listed a pupil whose card she may not open (%)', r.student_id;
    END IF;
    opened := opened + 1;
  END LOOP;
  PERFORM pg_temp.d6o_expect('391o and she opened all five', opened::text, '5');
  PERFORM pg_temp.d6o_expect('391o a6’s card is not hers', pg_temp.d6o_as(msub::text, format($q$SELECT * FROM app.absence_stats_pupil_head(%L)$q$, a6)), 'err:AS403');
  PERFORM pg_temp.d6o_expect('391o and A’s list is not hers', pg_temp.d6o_as(msub::text, format($q$SELECT * FROM app.absence_stats_class_pupils(%L, '2025-08-01', '2026-11-06')$q$, ga)), 'err:AS403');
END $$;
ROLLBACK;

-- 392o: the nights. The plan, the trim, the refusal of a day that is not over, the guard over a month whose
-- marks may be gone, and the sums that outlive the attendance.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-plan', 6, 0);
  months text;
  -- The school's today (its clock is Stockholm's), not the session's: between 23:00 and 24:00 UTC the two dates differ and
  -- the session's current_date is a day that is over for the school.
  school_today constant date := (clock_timestamp() AT TIME ZONE 'Europe/Stockholm')::date;
BEGIN
  -- A lesson in every month of the läsår but November: a month with nothing to count (the summer, a school's gap) is not asked for.
  PERFORM pg_temp.d6o_lesson(s, 'd6o-plan', 'A', t.d, 8, 50, 'SCHEDULED', NULL)
    FROM unnest(ARRAY['2025-08-18', '2025-09-01', '2025-10-06', '2025-12-01', '2026-01-12', '2026-02-02', '2026-03-02']::date[]) AS t(d);
  -- The school's läsår begins 2025-08-01, so for the night of 2026-03-15 the window starts in August 2025; the months of
  -- the last 62 days are January to March, and three older ones are asked for besides, newest first.
  SELECT string_agg(to_char(p.month, 'YYYY-MM'), ' ' ORDER BY ord) INTO months FROM app.absence_stats_plan(s, '2026-03-15') WITH ORDINALITY p(month, ord);
  PERFORM pg_temp.d6o_expect('392o the plan, nothing counted yet, November has no lesson', months, '2026-03 2026-02 2026-01 2025-12 2025-10 2025-09');
  SELECT string_agg(to_char(p.month, 'YYYY-MM'), ' ' ORDER BY ord) INTO months FROM app.absence_stats_plan(s, '2026-03-15', 0) WITH ORDINALITY p(month, ord);
  PERFORM pg_temp.d6o_expect('392o the plan with no backfill', months, '2026-03 2026-02 2026-01');
  SELECT string_agg(to_char(p.month, 'YYYY-MM'), ' ' ORDER BY ord) INTO months FROM app.absence_stats_plan(s, '2026-03-15', 1) WITH ORDINALITY p(month, ord);
  PERFORM pg_temp.d6o_expect('392o the plan with a backfill of one', months, '2026-03 2026-02 2026-01 2025-12');
  PERFORM app.absence_stats_month(s, '2025-12-01', '2026-03-15');
  PERFORM app.absence_stats_month(s, '2025-10-01', '2026-03-15');
  PERFORM app.absence_stats_month(s, '2025-09-01', '2026-03-15');
  SELECT string_agg(to_char(p.month, 'YYYY-MM'), ' ' ORDER BY ord) INTO months FROM app.absence_stats_plan(s, '2026-03-15') WITH ORDINALITY p(month, ord);
  PERFORM pg_temp.d6o_expect('392o the plan the next night', months, '2026-03 2026-02 2026-01 2025-08');
  PERFORM app.absence_stats_month(s, '2025-08-01', '2026-03-15');
  SELECT string_agg(to_char(p.month, 'YYYY-MM'), ' ' ORDER BY ord) INTO months FROM app.absence_stats_plan(s, '2026-03-15') WITH ORDINALITY p(month, ord);
  PERFORM pg_temp.d6o_expect('392o the plan when the läsår is counted: November never was asked for', months, '2026-03 2026-02 2026-01');
  -- A month counted though it has no lesson leaves a row of nothing, which the doors leave out.
  PERFORM app.absence_stats_month(s, '2025-11-01', '2026-03-15');
  PERFORM pg_temp.d6o_expect('392o an empty month asked for leaves a row', pg_temp.d6o_rows(s, '2025-11-01'), 'school 6/0 -/-/-/-/- 0/0');
  -- The first of the months asked for, and the last day a night may count to.
  PERFORM pg_temp.d6o_expect('392o the plan on the 1st of March reaches back to December: 61 days before is the 30th',
    (SELECT string_agg(to_char(p.month, 'YYYY-MM'), ' ' ORDER BY ord) FROM app.absence_stats_plan(s, '2026-03-01', 0) WITH ORDINALITY p(month, ord)), '2026-03 2026-02 2026-01 2025-12');
  PERFORM pg_temp.d6o_expect('392o before the läsår there is nothing to count',
    (SELECT count(*)::text FROM app.absence_stats_plan(s, '2025-08-15')), '1');

  -- The trim: months before the window, and only they.
  INSERT INTO "AbsenceStatsMonths" ("schoolId", "month", "throughDay", pupils, "pupilsRegistered", "lessonsHeld", "lessonsReported")
  VALUES (s, '2024-01-01', '2024-01-31', 9, 0, 0, 0), (s, '2025-07-01', '2025-07-31', 9, 0, 0, 0);
  PERFORM pg_temp.d6o_expect('392o the trim removes the two months before the läsår', app.absence_stats_trim(s, '2026-03-15')::text, '2');
  PERFORM pg_temp.d6o_expect('392o and not the first month of it', (SELECT count(*)::text FROM "AbsenceStatsMonths" WHERE "schoolId" = s AND month = '2025-08-01' AND "studentGroupId" IS NULL), '1');
  PERFORM pg_temp.d6o_expect('392o and a second trim finds nothing', app.absence_stats_trim(s, '2026-03-15')::text, '0');

  -- A day that is not over, a month that is not a month, a school that is not there.
  PERFORM pg_temp.d6o_refuses(format('SELECT * FROM app.absence_stats_plan(%L, %L)', s, school_today), 'ABSENCE_STATS_DAY_IS_NOT_OVER');
  PERFORM pg_temp.d6o_refuses(format('SELECT * FROM app.absence_stats_plan(%L, NULL)', s), 'ABSENCE_STATS_DAY_IS_NOT_OVER');
  PERFORM pg_temp.d6o_refuses(format('SELECT * FROM app.absence_stats_month(%L, ''2026-03-01'', %L)', s, school_today), 'ABSENCE_STATS_DAY_IS_NOT_OVER');
  PERFORM pg_temp.d6o_refuses(format('SELECT * FROM app.absence_stats_month(%L, ''2026-03-01'', %L)', s, school_today + 3), 'ABSENCE_STATS_DAY_IS_NOT_OVER');
  PERFORM pg_temp.d6o_refuses(format('SELECT app.absence_stats_trim(%L, %L)', s, school_today), 'ABSENCE_STATS_DAY_IS_NOT_OVER');
  PERFORM pg_temp.d6o_refuses(format('SELECT * FROM app.absence_stats_month(%L, ''2026-03-02'', ''2026-03-15'')', s), 'ABSENCE_STATS_BAD_MONTH');
  PERFORM pg_temp.d6o_refuses(format('SELECT * FROM app.absence_stats_month(%L, ''2026-04-01'', ''2026-03-15'')', s), 'ABSENCE_STATS_BAD_MONTH');
  PERFORM pg_temp.d6o_refuses(format('SELECT * FROM app.absence_stats_month(%L, NULL, ''2026-03-15'')', s), 'ABSENCE_STATS_BAD_MONTH');
  PERFORM pg_temp.d6o_refuses('SELECT * FROM app.absence_stats_plan(gen_random_uuid(), ''2026-03-15'')', 'ABSENCE_STATS_NO_SCHOOL');
  PERFORM pg_temp.d6o_refuses('SELECT * FROM app.absence_stats_month(gen_random_uuid(), ''2026-03-01'', ''2026-03-15'')', 'ABSENCE_STATS_NO_SCHOOL');
  PERFORM pg_temp.d6o_refuses('SELECT app.absence_stats_trim(gen_random_uuid(), ''2026-03-15'')', 'ABSENCE_STATS_NO_SCHOOL');
END $$;
ROLLBACK;

-- 392o: a school of three pupils has no row at all.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-small', 3, 0);
BEGIN
  PERFORM pg_temp.d6o_lesson(s, 'd6o-small', 'A', '2026-02-02', 8, 50, 'SCHEDULED', 'a1=ABSENT,a2=PRESENT,a3=PRESENT');
  PERFORM pg_temp.d6o_expect('392o a school of three writes nothing', (SELECT written || '/' || removed || '/' || classes FROM app.absence_stats_month(s, '2026-02-01', '2026-03-01')), '0/0/0');
  PERFORM pg_temp.d6o_expect('392o and has no row', (SELECT count(*)::text FROM "AbsenceStatsMonths" WHERE "schoolId" = s), '0');
END $$;
ROLLBACK;

-- 392o: the guard over a month whose marks may be gone. Without a decision to purge the attendance, a month whose
-- marks are gone is counted as nobody having reported (the control); with one, the month is left as it was counted,
-- and a decision to keep it afterwards does not give the marks back.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-ctl', 5, 0);
  g uuid := pg_temp.d6o_school('d6o-grd', 5, 0);
  five constant text := 'a1=PRESENT,a2=ABSENT,a3=PRESENT,a4=PRESENT,a5=PRESENT';
  counted constant text := 'school 5/5 250/0/50/0/0 1/1 | A 5/5 250/0/50/0/0 1/1';
  -- Yesterday by the school's day, as the function counts it: the session's own day is another one around midnight.
  yesterday constant date := (clock_timestamp() AT TIME ZONE 'Europe/Stockholm')::date - 1;
BEGIN
  PERFORM pg_temp.d6o_lesson(s, 'd6o-ctl', 'A', '2026-02-02', 8, 50, 'SCHEDULED', five);
  PERFORM pg_temp.d6o_lesson(g, 'd6o-grd', 'A', '2026-02-02', 8, 50, 'SCHEDULED', five);
  PERFORM app.absence_stats_month(s, '2026-02-01', '2026-03-01');
  PERFORM app.absence_stats_month(g, '2026-02-01', '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o counted, the control school', pg_temp.d6o_rows(s, '2026-02-01'), counted);
  PERFORM pg_temp.d6o_expect('392o counted, the guarded school', pg_temp.d6o_rows(g, '2026-02-01'), counted);

  -- The control: its marks are purged and the month is counted again.
  DELETE FROM "AttendanceRecords" WHERE "schoolId" = s;
  PERFORM app.absence_stats_month(s, '2026-02-01', '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o with no decision the month is counted again, as a month nobody reported', pg_temp.d6o_rows(s, '2026-02-01'),
    'school 5/0 -/-/-/-/- 1/0 | A 5/0 -/-/-/-/- 1/0');

  -- The guarded school has decided to purge after a month (a decision not yet in force counts too: it is a day's notice).
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months) VALUES (g, 'ATTENDANCE', 'PURGE_AFTER', 1);
  DELETE FROM "AttendanceRecords" WHERE "schoolId" = g;
  PERFORM pg_temp.d6o_expect('392o with a decision the month is left as it was', (SELECT m.written || '/' || m.removed || '/' || m.classes FROM app.absence_stats_month(g, '2026-02-01', '2026-03-01') m), '0/0/0');
  PERFORM pg_temp.d6o_expect('392o and its sums are still there', pg_temp.d6o_rows(g, '2026-02-01'), counted);
  PERFORM pg_temp.d6o_expect('392o and the plan does not ask for it', (SELECT count(*)::text FROM app.absence_stats_plan(g, '2026-03-15')), '0');
  -- To keep it later does not bring the marks back.
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision) VALUES (g, 'ATTENDANCE', 'KEEP');
  PERFORM pg_temp.d6o_expect('392o after a decision to keep, the month is still left alone', (SELECT m.written || '/' || m.removed || '/' || m.classes FROM app.absence_stats_month(g, '2026-02-01', '2026-03-01') m), '0/0/0');
  PERFORM pg_temp.d6o_expect('392o and the sums stand', pg_temp.d6o_rows(g, '2026-02-01'), counted);
  -- A month inside the period of the decision is counted as usual: the month of today.
  PERFORM pg_temp.d6o_expect('392o the month of today is counted',
    (SELECT count(*)::text FROM app.absence_stats_plan(g, yesterday) p WHERE p.month = date_trunc('month', yesterday)::date), '1');
END $$;
ROLLBACK;

-- 392o: the sums outlive the attendance. A school purges after a month; the real gallring takes the marks of February
-- 2026 and nothing of the sums, which no kind of gallring lists.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-gal', 5, 0);
  five constant text := 'a1=PRESENT,a2=ABSENT,a3=PRESENT,a4=PRESENT,a5=PRESENT';
  counted constant text := 'school 5/5 250/0/50/0/0 1/1 | A 5/5 250/0/50/0/0 1/1';
  run uuid;
  t "RetentionDataType";
  listed integer := 0;
BEGIN
  PERFORM pg_temp.d6o_lesson(s, 'd6o-gal', 'A', '2026-02-02', 8, 50, 'SCHEDULED', five);
  PERFORM app.absence_stats_month(s, '2026-02-01', '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o counted before the gallring', pg_temp.d6o_rows(s, '2026-02-01'), counted);

  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, "decidedAt") VALUES (s, 'ATTENDANCE', 'PURGE_AFTER', 1, now() - interval '3 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  FOREACH t IN ARRAY enum_range(NULL::"RetentionDataType") LOOP
    SELECT listed + count(*) INTO listed FROM app.gallring_due(s, t, current_date + 1, current_date) d WHERE d.tbl = 'AbsenceStatsMonths';
  END LOOP;
  PERFORM pg_temp.d6o_expect('392o no kind of gallring lists the sums', listed::text, '0');

  run := app.gallring_begin(s, now());
  IF app.gallring_purge(run, 'ATTENDANCE', 1000) < 5 THEN RAISE EXCEPTION 'frånvarostatistik 392o: the gallring took fewer than the five marks'; END IF;
  PERFORM app.gallring_finish(run, '{}', now());
  PERFORM pg_temp.d6o_expect('392o the marks are gone', (SELECT count(*)::text FROM "AttendanceRecords" WHERE "schoolId" = s), '0');
  PERFORM pg_temp.d6o_expect('392o the sums are not', pg_temp.d6o_rows(s, '2026-02-01'), counted);
  -- The nightly job still reads the three läsår: the pupil-level door finds nothing left of the pupil, the sums do.
  PERFORM pg_temp.d6o_expect('392o and the nights leave them', (SELECT m.written || '/' || m.removed FROM app.absence_stats_month(s, '2026-02-01', '2026-03-01') m), '0/0');
END $$;
ROLLBACK;

-- 392o: a Sunday is the seventh weekday (the patterns count the ISO weekday), and the pass is the school's wall clock.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-pat', 5, 0);
BEGIN
  PERFORM pg_temp.d6o_lesson(s, 'd6o-pat', 'A', '2026-02-01', 8, 50, 'SCHEDULED', 'a1=ABSENT,a2=PRESENT,a3=PRESENT,a4=PRESENT,a5=PRESENT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-pat', 'A', '2026-02-02', 23, 50, 'SCHEDULED', 'a1=PRESENT,a2=PRESENT,a3=PRESENT,a4=PRESENT,a5=PRESENT');
  PERFORM pg_temp.d6o_login(s, 'd6o-pat');
  PERFORM pg_temp.d6o_expect('392o the weekdays and the passes',
    (SELECT string_agg(dimension || ' ' || key || ' ' || recorded_minutes || '/' || absent_minutes, ' | ' ORDER BY dimension, key)
       FROM app.absence_stats_patterns((SELECT id FROM "StudentGroups" WHERE "schoolId" = s AND name = 'A'), NULL, '2026-02-01', '2026-02-28') WHERE dimension <> 'SUBJECT'),
    'SLOT 08:00 250/50 | SLOT 23:00 250/0 | WEEKDAY 1 250/0 | WEEKDAY 7 250/50');
  PERFORM pg_temp.d6o_expect('392o and a pupil''s',
    (SELECT string_agg(key || ' ' || recorded_minutes || '/' || absent_minutes, ' | ' ORDER BY key)
       FROM app.absence_stats_patterns(NULL, (SELECT id FROM "Users" WHERE "schoolId" = s AND email = 'd6o-d6o-pat-a1@example.invalid'), '2026-02-01', '2026-02-28') WHERE dimension = 'WEEKDAY'),
    '1 50/0 | 7 50/50');
END $$;
ROLLBACK;

-- 392o: the window is the three latest läsår that have begun, in the plan, the trim and the doors. Years of 2022, 2023,
-- 2024 and 2025 have begun on 2026-03-15 and one of 2026 has not; a row from before the window that the trim has not yet
-- removed is read by nobody.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-win', 5, 0);
  ga uuid;
BEGIN
  SELECT id INTO ga FROM "StudentGroups" WHERE "schoolId" = s AND name = 'A';
  -- The pupils sat in the class from the start of 2022, and there are lessons before the window and in it.
  UPDATE "StudentEnrollments" SET "validFrom" = '2022-01-01' WHERE "schoolId" = s;
  PERFORM pg_temp.d6o_lesson(s, 'd6o-win', 'A', t.d, 8, 50, 'SCHEDULED', NULL)
    FROM unnest(ARRAY['2022-07-04', '2022-09-05', '2022-12-05']::date[]) AS t(d);
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES
    (s, 'W22', '2022-08-01', '2023-07-31', false, now()), (s, 'W23', '2023-08-01', '2024-07-31', false, now()),
    (s, 'W24', '2024-08-01', '2025-07-31', false, now()), (s, 'W27', '2096-08-01', '2097-07-31', false, now());
  PERFORM pg_temp.d6o_expect('392o the window of 2026-03-15 begins with the third latest läsår that has begun', app.absence_stats_window_first(s, '2026-03-15')::text, '2023-08-01');
  PERFORM pg_temp.d6o_expect('392o a year earlier the window is a year earlier', app.absence_stats_window_first(s, '2025-03-15')::text, '2022-08-01');
  PERFORM pg_temp.d6o_expect('392o with only one läsår begun it begins with it', app.absence_stats_window_first(s, '2023-03-15')::text, '2022-08-01');
  PERFORM pg_temp.d6o_expect('392o a school with no läsår has no window', (SELECT app.absence_stats_window_first(gen_random_uuid(), '2026-03-15')::text), NULL);
  -- The night of 2023-03-15: the three months of the last 62 days, and of the older ones those with a lesson inside the window
  -- (2022-09 and 2022-12, not 2022-07, which began before the läsår).
  PERFORM pg_temp.d6o_expect('392o the plan reaches back to the window and no further', (SELECT count(*)::text FROM app.absence_stats_plan(s, '2023-03-15', 100)), '5');
  INSERT INTO "AbsenceStatsMonths" ("schoolId", "studentGroupId", "month", "throughDay", pupils, "pupilsRegistered", "lessonsHeld", "lessonsReported") VALUES
    (s, NULL, '2023-01-01', '2023-01-31', 9, 0, 5, 5), (s, NULL, '2024-09-01', '2024-09-30', 9, 0, 5, 5),
    (s, ga, '2023-01-01', '2023-01-31', 9, 0, 5, 5), (s, ga, '2024-09-01', '2024-09-30', 9, 0, 5, 5);
  PERFORM pg_temp.d6o_login(s, 'd6o-win');
  PERFORM pg_temp.d6o_expect('392o a month before the window is not read in the school''s months', (SELECT string_agg(to_char(month, 'YYYY-MM'), ' ') FROM app.absence_stats_series()), '2024-09');
  PERFORM pg_temp.d6o_expect('392o nor in a class''s', (SELECT string_agg(to_char(month, 'YYYY-MM'), ' ') FROM app.absence_stats_series(ga)), '2024-09');
  PERFORM pg_temp.d6o_expect('392o nor in the classes of a period', (SELECT string_agg(class_name || ' ' || lessons_held, ' ') FROM app.absence_stats_classes('2023-01-01', '2026-03-01')), 'A 5');
END $$;
ROLLBACK;

-- 392o: the lessons are Rapporteringsgradens, once each. Class A has six pupils, B five.
--   L1 A Mon 08:00, one teacher, a mark                       held and reported for A
--   L2 A Mon 09:00, two teachers, no mark                     held once, not reported
--   L3 B Mon 10:00, joined with class A, a mark               held and reported for both
--   L4 a teaching group across classes (G), a mark            the school's, no class's
--   L5 a half of A (H), a mark                                A's
--   L6 A Tue 10:00 cancelled                                  nobody's
-- A: held L1 L2 L3 L5 = 4, reported 3. B: L3 = 1/1. The school: L1-L5 = 5, reported L1 L3 L4 L5 = 4.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-rep', 6, 5);
  y uuid; ga uuid; gb uuid; gg uuid; gh uuid; t2 uuid; l uuid;
BEGIN
  SELECT id INTO y FROM "AcademicYears" WHERE "schoolId" = s;
  SELECT id INTO ga FROM "StudentGroups" WHERE "schoolId" = s AND name = 'A';
  SELECT id INTO gb FROM "StudentGroups" WHERE "schoolId" = s AND name = 'B';
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES (s, y, 'G', 'TEACHING_GROUP', now()) RETURNING id INTO gg;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "halfOfId", "updatedAt") VALUES (s, y, 'H', 'TEACHING_GROUP', ga, now()) RETURNING id INTO gh;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'd6o-d6o-rep-t2@example.invalid', 'D6', 'Lärare2', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO t2;
  PERFORM pg_temp.d6o_lesson(s, 'd6o-rep', 'A', '2026-02-02', 8, 50, 'SCHEDULED', 'a1=PRESENT');
  l := pg_temp.d6o_lesson(s, 'd6o-rep', 'A', '2026-02-02', 9, 50, 'SCHEDULED', NULL);
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, t2, 'ASSISTANT');
  l := pg_temp.d6o_lesson(s, 'd6o-rep', 'B', '2026-02-02', 10, 50, 'SCHEDULED', 'b1=PRESENT');
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (s, l, ga);
  PERFORM pg_temp.d6o_lesson(s, 'd6o-rep', 'G', '2026-02-03', 8, 50, 'SCHEDULED', 'a1=PRESENT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-rep', 'H', '2026-02-03', 9, 50, 'SCHEDULED', 'a2=PRESENT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-rep', 'A', '2026-02-03', 10, 50, 'CANCELLED', 'a1=ABSENT');
  PERFORM app.absence_stats_month(s, '2026-02-01', '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o the lessons, once each', 
    (SELECT string_agg(coalesce(g.name, 'school') || ' ' || a."lessonsHeld" || '/' || a."lessonsReported", ' | ' ORDER BY coalesce(g.name, '')) FROM "AbsenceStatsMonths" a LEFT JOIN "StudentGroups" g ON g.id = a."studentGroupId" WHERE a."schoolId" = s AND a.month = '2026-02-01'),
    'school 5/4 | A 4/3 | B 1/1');
  -- And they are the ones Rapporteringsgraden counts: a lesson once, however many teachers stand on it.
  PERFORM pg_temp.d6o_expect('392o the school’s are D2’s distinct lessons',
    (SELECT count(DISTINCT r.lesson_id) || '/' || count(DISTINCT r.lesson_id) FILTER (WHERE r.reported) FROM app.reporting_lessons(s, '2026-02-01', '2026-02-28', clock_timestamp()) r), '5/4');
END $$;
ROLLBACK;

-- 392o: a teacher who has left still has the lessons she held. Class A has five pupils, and a teacher t and a
-- colleague t2:
--   L1 Mon 2026-02-02 08:00  t, a mark                     held and reported
--   L2 Tue 2026-02-03 08:00  t, no mark                    held, not reported
--   L3 Wed 2026-02-04 08:00  t and t2, a mark              held and reported, once
--   L4 Mon 2026-02-16 08:00  t, a mark                     held and reported while t is a teacher of the school
-- Everyone active: 4 held, 3 reported. Reporting lessons is the live question (who is to report now), so a month that
-- is counted again after t has left must not lose what she held: t leaves on 2026-03-15 and February is the same; t
-- leaves on 2026-02-10 and L4, which no one was left to report, goes while L1-L3 stay; t is back and L4 is again.
-- (Rapporteringsgraden's own function drops the teacher in every one of these, which is its question and not this.)
-- Since 20270210090000 the question is asked of UserDeactivations, every period a person was inactive (the triggers are off in this
-- section, so the periods are written beside the stamp as the trigger would have written them): a lesson counts to her unless it
-- ended strictly inside a period, and she may have come back.
BEGIN;
CREATE FUNCTION pg_temp.av_period(p_user uuid, p_from timestamptz, p_to timestamptz DEFAULT NULL, p_keep boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT p_keep THEN
    DELETE FROM "UserDeactivations" WHERE "userId" = p_user;
  END IF;
  INSERT INTO "UserDeactivations" ("schoolId", "userId", "startsAt", "endsAt", "recordedAt")
  SELECT "schoolId", id, p_from, p_to, greatest(clock_timestamp(), p_from, coalesce(p_to, p_from)) FROM "Users" WHERE id = p_user;
END $$;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('d6o-gone', 5, 0);
  feb constant date := '2026-02-01';
  t uuid;
  t2 uuid;
  l uuid;
  all5 constant text := 'a1=PRESENT,a2=PRESENT,a3=PRESENT,a4=PRESENT,a5=PRESENT';
  whole constant text := 'school 5/5 750/0/50/0/0 4/3 | A 5/5 750/0/50/0/0 4/3';
BEGIN
  SELECT id INTO t FROM "Users" WHERE "schoolId" = s AND email = 'd6o-d6o-gone-t@example.invalid';
  PERFORM pg_temp.d6o_lesson(s, 'd6o-gone', 'A', '2026-02-02', 8, 50, 'SCHEDULED', all5);
  PERFORM pg_temp.d6o_lesson(s, 'd6o-gone', 'A', '2026-02-03', 8, 50, 'SCHEDULED', NULL);
  l := pg_temp.d6o_lesson(s, 'd6o-gone', 'A', '2026-02-04', 8, 50, 'SCHEDULED', 'a1=ABSENT,a2=PRESENT,a3=PRESENT,a4=PRESENT,a5=PRESENT');
  PERFORM set_config('session_replication_role', 'origin', true);
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'd6o-d6o-gone-t2@example.invalid', 'D6', 'Lärare2', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO t2;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, t2, 'ASSISTANT');
  PERFORM pg_temp.d6o_lesson(s, 'd6o-gone', 'A', '2026-02-16', 8, 50, 'SCHEDULED', all5);

  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o everyone active: four held, three reported', pg_temp.d6o_rows(s, feb), whole);

  -- Leaves after the month (deactivatedAt is the instant the trigger would have written; the triggers are off here).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE "Users" SET "isActive" = false, "deactivatedAt" = '2026-03-15 12:00+01' WHERE id = t;
  PERFORM pg_temp.av_period(t, '2026-03-15 12:00+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o a teacher who left after the month: February is what it was', pg_temp.d6o_rows(s, feb), whole);
  PERFORM pg_temp.d6o_expect('392o and the reporting function drops her, which is its question',
    (SELECT count(DISTINCT lesson_id)::text FROM app.reporting_lessons(s, '2026-02-01', '2026-02-28', clock_timestamp())), '1');

  -- Leaves in the middle of it: the lesson after she left has no one left to report it.
  UPDATE "Users" SET "deactivatedAt" = '2026-02-10 12:00+01' WHERE id = t;
  PERFORM pg_temp.av_period(t, '2026-02-10 12:00+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o a teacher who left on the 10th: L1 to L3 stay, L4 goes',
    pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 3/2 | A 5/5 750/0/50/0/0 3/2');
  -- The instant is the lesson's end: a lesson over before she left is hers, one that ends after is not.
  UPDATE "Users" SET "deactivatedAt" = '2026-02-02 08:50+01' WHERE id = t;
  PERFORM pg_temp.av_period(t, '2026-02-02 08:50+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o left the minute L1 ended: L1 is hers, L2 is not, L3 has t2',
    pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 2/2 | A 5/5 750/0/50/0/0 2/2');
  UPDATE "Users" SET "deactivatedAt" = '2026-02-02 08:49+01' WHERE id = t;
  PERFORM pg_temp.av_period(t, '2026-02-02 08:49+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o left a minute before L1 ended: only L3, which t2 held',
    pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 1/1 | A 5/5 750/0/50/0/0 1/1');

  -- Back again (20270210090000, LÅG-1 of the review of #280): what she was away for stays out, what she came back to is hers. She left at
  -- 08:49 on the 2nd, so L1 (over at 08:50) and L2 (over at 08:50 on the 3rd) are inside the leave, L3 has t2 and L4 is on the 16th.
  --   back at the instant L2 was over: L2 is hers (a lesson over at the instant of a return counts), L1 is not:  L2, L3 and L4 held, L3 and L4 reported
  --   back a minute after it: L2 is inside the leave:                                                           L3 and L4 held and reported
  --   back before L4:                                                                                          L3 and L4 held and reported
  --   back after L4 (the 17th), L4 inside the leave, L3 held by t2:                                             L3 alone
  UPDATE "Users" SET "isActive" = true, "deactivatedAt" = NULL WHERE id = t;
  PERFORM pg_temp.av_period(t, '2026-02-02 08:49+01', '2026-02-03 08:50+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o back at the instant L2 was over: L2 counts, L1 does not', pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 3/2 | A 5/5 750/0/50/0/0 3/2');
  PERFORM pg_temp.av_period(t, '2026-02-02 08:49+01', '2026-02-03 08:51+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o back a minute after L2 was over: it is inside the leave', pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 2/2 | A 5/5 750/0/50/0/0 2/2');
  PERFORM pg_temp.av_period(t, '2026-02-02 08:49+01', '2026-02-16 07:00+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o back on the 16th before L4: L4 is hers again', pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 2/2 | A 5/5 750/0/50/0/0 2/2');
  PERFORM pg_temp.av_period(t, '2026-02-02 08:49+01', '2026-02-17 07:00+01');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o back on the 17th: L4 is inside the leave, only L3 which t2 held', pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 1/1 | A 5/5 750/0/50/0/0 1/1');
  -- She left twice: the first leave over by L2 (08:51 on the 3rd), the second from the 4th, which holds L4 and L3 (t2's).
  PERFORM pg_temp.av_period(t, '2026-02-02 08:49+01', '2026-02-03 08:51+01');
  PERFORM pg_temp.av_period(t, '2026-02-04 07:00+01', NULL, true);
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o left twice: L1 and L2 inside the first leave, L4 inside the second, L3 held by t2', pg_temp.d6o_rows(s, feb), 'school 5/5 750/0/50/0/0 1/1 | A 5/5 750/0/50/0/0 1/1');
  -- A person who never left has no period at all: everything is hers, as before 20270210090000.
  UPDATE "Users" SET "isActive" = true, "deactivatedAt" = NULL WHERE id = t;
  DELETE FROM "UserDeactivations" WHERE "userId" = t;
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o a teacher who never left: four held, three reported', pg_temp.d6o_rows(s, feb), whole);

  -- Only a teacher counts: a lesson whose only person is an administrator of the school is nobody's to report.
  l := pg_temp.d6o_lesson(s, 'd6o-gone', 'A', '2026-02-05', 8, 50, 'SCHEDULED', all5);
  DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" = l;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, t2, 'LEAD');
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o a lesson of t2 alone is held and reported', pg_temp.d6o_rows(s, feb),
    'school 5/5 1000/0/50/0/0 5/4 | A 5/5 1000/0/50/0/0 5/4');
  UPDATE "Users" SET role = 'SCHOOL_ADMIN', "adminProfile" = 'FULL' WHERE id = t2;
  PERFORM app.absence_stats_month(s, feb, '2026-03-01');
  PERFORM pg_temp.d6o_expect('392o t2 an administrator: her lesson is no teacher’s, and L3 still has t',
    pg_temp.d6o_rows(s, feb), 'school 5/5 1000/0/50/0/0 4/3 | A 5/5 1000/0/50/0/0 4/3');
END $$;
ROLLBACK;

-- 392o: the two lesson functions are one definition. app.absence_stats_lessons is app.reporting_lessons with the one line
-- about the teacher, and nothing else: whoever rewrites the one (Elevens lektion för dagen adds a condition about a pupil
-- moved off a lesson) has to carry it into the other, or the history's reporting rate is not Rapporteringsgradens.
-- Compared as the catalogue holds them, with the comments cut and the white space collapsed. Since 20270219090000 "a teacher" is
-- app.teaches_like(role, mark): a TEACHER, or a SCHOOL_ADMIN who teaches (Users.teaches); the line is still the only difference.
BEGIN;
CREATE FUNCTION pg_temp.d6o_norm(p_src text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT btrim(regexp_replace(regexp_replace(p_src, '--[^' || chr(10) || ']*', '', 'g'), '\s+', ' ', 'g'))
$f$;
DO $$
DECLARE
  d2 text := pg_temp.d6o_norm((SELECT prosrc FROM pg_proc WHERE oid = 'app.reporting_lessons(uuid, date, date, timestamptz)'::regprocedure));
  d6 text := pg_temp.d6o_norm((SELECT prosrc FROM pg_proc WHERE oid = 'app.absence_stats_lessons(uuid, date, date, timestamptz)'::regprocedure));
  live constant text := E'AND app.teaches_like(u."role", u."teaches") AND u."isActive"';
  gone constant text := E'AND app.teaches_like(u."role", u."teaches") AND NOT EXISTS (SELECT 1 FROM "public"."UserDeactivations" d WHERE d."userId" = u."id" AND d."startsAt" < cl."endsAt" AND (d."endsAt" IS NULL OR cl."endsAt" < d."endsAt"))';
BEGIN
  PERFORM pg_temp.d6o_expect('392o D2 asks who is a teacher now', ((length(d2) - length(replace(d2, live, ''))) / length(live))::text, '1');
  PERFORM pg_temp.d6o_expect('392o the history asks who was active when the lesson was over, from the periods', ((length(d6) - length(replace(d6, gone, ''))) / length(gone))::text, '1');
  PERFORM pg_temp.d6o_expect('392o and not who is a teacher now', ((length(d6) - length(replace(d6, live, ''))) / length(live))::text, '0');
  PERFORM pg_temp.d6o_expect('392o the two bodies are the same but for that line', (replace(d2, live, gone) = d6)::text, 'true');
  PERFORM pg_temp.d6o_expect('392o neither is a definer or has a path of its own (they are inlined into the caller)',
    (SELECT string_agg(p.proname || ':' || p.prosecdef::text || ':' || coalesce(p.proconfig::text, ''), ',' ORDER BY p.proname COLLATE "C")
       FROM pg_proc p WHERE p.oid IN ('app.reporting_lessons(uuid, date, date, timestamptz)'::regprocedure, 'app.absence_stats_lessons(uuid, date, date, timestamptz)'::regprocedure)),
    'absence_stats_lessons:false:,reporting_lessons:false:');
  PERFORM pg_temp.d6o_expect('392o the history’s is the owner’s alone',
    (SELECT string_agg(r || ':' || has_function_privilege(r, 'app.absence_stats_lessons(uuid, date, date, timestamptz)', 'EXECUTE')::text, ',' ORDER BY r COLLATE "C")
       FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated']) r WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)),
    'anon:false,app_authenticated:false,authenticated:false,service_role:false');
  -- The control: the check cuts what it says it cuts (a body that differs in a comment and in white space only is the same).
  PERFORM pg_temp.d6o_expect('392o a comment and the white space are not a difference',
    (pg_temp.d6o_norm(E'SELECT 1   -- one\n  FROM t') = pg_temp.d6o_norm(E'SELECT 1 FROM t'))::text, 'true');
  PERFORM pg_temp.d6o_expect('392o a condition is', (pg_temp.d6o_norm(E'SELECT 1 FROM t WHERE a') = pg_temp.d6o_norm(E'SELECT 1 FROM t WHERE b'))::text, 'false');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 394o: the mentor is the mentor of Frånvarobevakningen. For each
-- teacher, the pupils whose statistics they can open are the pupils
-- app.absence_watch_mentees names for them (less the marked), and the classes
-- they reach are the classes those pupils sit in: one definition, asked
-- twice. A teacher the watch gives no pupil reaches none.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  full_sub constant text := '00000000-0000-4000-8000-d60000000001';
  school uuid;
  today date;
  t record;
  mine uuid[];
  theirs uuid[];
  my_classes uuid[];
  their_classes uuid[];
  c record;
  p record;
  total int := 0;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', full_sub)::text, true);
  school := app.current_school_id();
  today := app.school_today();
  FOR t IN SELECT * FROM (VALUES ('fs-m1@example.invalid', '00000000-0000-4000-8000-d60000000006'),
                                 ('fs-m2@example.invalid', '00000000-0000-4000-8000-d60000000007'),
                                 ('fs-t3@example.invalid', '00000000-0000-4000-8000-d60000000008')) v(email, sub)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', full_sub)::text, true);
    -- What the watch says: the mentor's mentees, today, but not the marked.
    SELECT coalesce(array_agg(mm.student_id ORDER BY mm.student_id), '{}') INTO theirs
      FROM app.absence_watch_mentees(school, today) mm
     WHERE mm.mentor_id = (SELECT id FROM "Users" WHERE "schoolId" = school AND email = t.email)
       AND NOT EXISTS (SELECT 1 FROM "PersonProtections" pp WHERE pp."userId" = mm.student_id AND pp."schoolId" = school);
    SELECT coalesce(array_agg(DISTINCT e."studentGroupId" ORDER BY e."studentGroupId"), '{}') INTO their_classes
      FROM app.absence_watch_mentees(school, today) mm
      JOIN "StudentEnrollments" e ON e."studentId" = mm.student_id AND e."schoolId" = school
       AND e."validFrom" <= today AND (e."validTo" IS NULL OR today < e."validTo")
     WHERE mm.mentor_id = (SELECT id FROM "Users" WHERE "schoolId" = school AND email = t.email);
    -- What the statistics say, asked of every pupil and class of the school.
    mine := '{}';
    my_classes := '{}';
    FOR p IN SELECT id FROM "Users" WHERE "schoolId" = school AND role = 'STUDENT' ORDER BY id LOOP
      total := total + 1;
      IF pg_temp.d6o_as(t.sub, format($q$SELECT * FROM app.absence_stats_pupil_head(%L)$q$, p.id)) = 'ok:1' THEN
        mine := mine || p.id;
      END IF;
    END LOOP;
    FOR c IN SELECT id FROM "StudentGroups" WHERE "schoolId" = school AND name IN ('FS8A', 'FS8B', 'FS8C') ORDER BY id LOOP
      total := total + 1;
      IF pg_temp.d6o_as(t.sub, format($q$SELECT * FROM app.absence_stats_series(%L)$q$, c.id)) LIKE 'ok:%' THEN
        my_classes := my_classes || c.id;
      END IF;
    END LOOP;
    IF mine IS DISTINCT FROM theirs OR my_classes IS DISTINCT FROM their_classes THEN
      RAISE EXCEPTION 'frånvarostatistik 394: % reaches pupils % and classes %, the watch gives pupils % and classes %', t.email, mine, my_classes, theirs, their_classes;
    END IF;
  END LOOP;
  -- And the control: the mentors have pupils (the check is not two empty sets).
  IF (SELECT count(*) FROM app.absence_watch_mentees(school, today)) < 14 THEN
    RAISE EXCEPTION 'frånvarostatistik 394: the watch gives the mentors % pupils, not the fixtures'' 14 (eight and six, p9 among them)', (SELECT count(*) FROM app.absence_watch_mentees(school, today));
  END IF;
  RAISE NOTICE 'frånvarostatistik 394: % calls', total;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 399o: Elevens lektion för dagen (D7, 20270122091000), the owner's
-- side. What no login may call (the readers of the feed and of Schemavisaren,
-- rapporteringsgrad, gallring), what the keys do past row security, what an
-- arrival may be, and that the integrations are told. The doors themselves are
-- written by the sections 395-398 of rls-policies.sql; here the owner takes the
-- claims of the school's full administrator and walks through the same door.
-- Fixtures: rls-d7-school (and rls-d7-annan), with fixed ids.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.d7_as(p_auth text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_auth)::text, true)
$$;
CREATE FUNCTION pg_temp.d7_auth(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT '00000000-0000-4000-8000-d7000000' || lpad(n::text, 2, '0') || '00'
$$;
CREATE FUNCTION pg_temp.d7f(p_name text) RETURNS uuid LANGUAGE sql AS $$
  SELECT CASE p_name
    WHEN 'school' THEN 'd7000000-0000-4000-8000-0000000000c1'
    WHEN 'other' THEN 'd7000000-0000-4000-8000-0000000000c2'
    ELSE ('d7000000-0000-4000-8000-b000000000' || CASE p_name
      WHEN 'full' THEN '01' WHEN 't1' THEN '06' WHEN 't2' THEN '07' WHEN 'p1' THEN '11' WHEN 'p2' THEN '12' WHEN 'p3' THEN '13'
      WHEN 'po' THEN '32' END)::uuid
  END
$$;
CREATE FUNCTION pg_temp.d7_l(n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('d7000000-0000-4000-8000-000000000a' || lpad(n::text, 2, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.d7_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'elevens lektion %: got\n%\nwanted\n%', p_label, p_got, p_want;
  END IF;
END $$;
CREATE FUNCTION pg_temp.d7_refuses(p_sql text, p_state text, p_what text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  got text := 'none';
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    got := SQLSTATE;
  END;
  IF got IS DISTINCT FROM p_state THEN
    RAISE EXCEPTION 'elevens lektion: % should be refused with %, was %', p_what, p_state, got;
  END IF;
END $$;
-- The moves as one text, "pupil:from>to" by the last two digits of their ids.
CREATE FUNCTION pg_temp.d7_moves() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(right(m."studentId"::text, 2) || ':' || right(m."fromLessonId"::text, 2) || '>' || right(m."toLessonId"::text, 2),
                             ', ' ORDER BY m."studentId", m."fromLessonId"), '')
    FROM "LessonPupilMoves" m WHERE m."schoolId" = pg_temp.d7f('school')
$$;
CREATE FUNCTION pg_temp.d7_day1() RETURNS date LANGUAGE sql AS $$
  SELECT date FROM "CalendarLessons" WHERE id = pg_temp.d7_l(1)
$$;
-- A feed or a viewer page as the numbers/subjects of its lessons that are not cancelled.
CREATE FUNCTION pg_temp.d7_feed(p_pupil text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(right(x ->> 'id', 2), ',' ORDER BY x ->> 'id'), '')
    FROM jsonb_array_elements(app.calendar_feed_pupil_lessons(pg_temp.d7f('school'), pg_temp.d7f(p_pupil),
           pg_temp.d7_day1(), pg_temp.d7_day1(), 'Europe/Stockholm', 'SIGNATURE')) x
   WHERE NOT (x ->> 'cancelled')::boolean
$$;
CREATE FUNCTION pg_temp.d7_page(p_pupil text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(l ->> 'subject', ',' ORDER BY l ->> 'start', l ->> 'subject'), '')
    FROM jsonb_array_elements(app.timetable_pupil_days(pg_temp.d7f('school'), pg_temp.d7f(p_pupil),
           pg_temp.d7_day1(), 'Europe/Stockholm', 'SIGNATURE')) d,
         jsonb_array_elements(d -> 'lessons') l
   WHERE NOT (l ->> 'cancelled')::boolean
$$;
CREATE FUNCTION pg_temp.d7_class(p_class text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(l ->> 'subject', ',' ORDER BY l ->> 'start', l ->> 'subject'), '')
    FROM jsonb_array_elements(app.timetable_week_days(pg_temp.d7f('school'), 'GROUP',
           (SELECT id FROM "StudentGroups" WHERE name = p_class AND "schoolId" = pg_temp.d7f('school')),
           pg_temp.d7_day1(), 'Europe/Stockholm', 'SIGNATURE', false, 0)) d,
         jsonb_array_elements(d -> 'lessons') l
   WHERE NOT coalesce((l ->> 'cancelled')::boolean, false)
$$;

-- The calendar feed of a pupil and the viewer's page of the pupil, the week of the class and of the
-- target: the feed leaves the source out and has the target; the class lesson the pupil arrived at
-- is still on the class's page and on its other pupils' pages (an arrival does not make it a lesson
-- for named pupils).
BEGIN;
DO $$
BEGIN
  PERFORM pg_temp.d7_expect('before: the feed of a D77A pupil', pg_temp.d7_feed('p1'), '01,04');
  PERFORM pg_temp.d7_expect('before: the page of a D77B pupil', pg_temp.d7_page('p3'), 'D7 Engelska,D7 Svenska');
  PERFORM pg_temp.d7_expect('before: the page of D77B', pg_temp.d7_class('D77B'), 'D7 Engelska,D7 Svenska');
  PERFORM pg_temp.d7_as(pg_temp.d7_auth(1));
  PERFORM app.lesson_pupil_move(pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(2));
  PERFORM pg_temp.d7_expect('the moved pupil''s feed', pg_temp.d7_feed('p1'), '02,04');
  PERFORM pg_temp.d7_expect('a classmate''s feed', pg_temp.d7_feed('p2'), '01,04');
  PERFORM pg_temp.d7_expect('the target class''s pupil''s feed', pg_temp.d7_feed('p3'), '02,03');
  PERFORM pg_temp.d7_expect('the moved pupil''s page', pg_temp.d7_page('p1'), 'D7 Engelska,D7 Svenska');
  PERFORM pg_temp.d7_expect('the target class''s pupil still has the lesson on their page', pg_temp.d7_page('p3'), 'D7 Engelska,D7 Svenska');
  PERFORM pg_temp.d7_expect('the target class''s own page still has the lesson', pg_temp.d7_class('D77B'), 'D7 Engelska,D7 Svenska');
  PERFORM pg_temp.d7_expect('the source class''s page is the class''s lessons', pg_temp.d7_class('D77A'), 'D7 Matematik,D7 Svenska');
END $$;
ROLLBACK;

-- Rapporteringsgrad: a lesson whose only pupil was a named one who is moved off has no one on its list.
BEGIN;
DO $$
DECLARE
  school uuid := pg_temp.d7f('school');
  stoed uuid;
  lonely uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  cnt text;
BEGIN
  -- A group no one is in, a lesson of it two days back naming p1 alone, and a parallel lesson of D77B.
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  SELECT school, y.id, 'D7 stöd', 7, now() FROM "AcademicYears" y WHERE y."schoolId" = school LIMIT 1 RETURNING id INTO stoed;
  INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  SELECT lonely, school, l."subjectId", stoed, l.date - 2, l."startsAt" - interval '2 days', l."endsAt" - interval '2 days', 'SCHEDULED', now()
    FROM "CalendarLessons" l WHERE l.id = pg_temp.d7_l(1);
  INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  SELECT other, school, l."subjectId", l."studentGroupId", l.date - 2, l."startsAt" - interval '2 days', l."endsAt" - interval '2 days', 'SCHEDULED', now()
    FROM "CalendarLessons" l WHERE l.id = pg_temp.d7_l(2);
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId") VALUES (school, lonely, pg_temp.d7f('t1'));
  INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES (school, lonely, pg_temp.d7f('p1'));
  SELECT count(*)::text INTO cnt FROM app.reporting_lessons(school, (current_date - 5), (current_date + 1), now() + interval '2 days') r WHERE r.lesson_id = lonely;
  PERFORM pg_temp.d7_expect('a lesson naming a pupil is a lesson with a list', cnt, '1');
  -- The move, written past the doors (they refuse the past; the table's trigger does not).
  INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (school, pg_temp.d7f('p1'), lonely, other);
  SELECT count(*)::text INTO cnt FROM app.reporting_lessons(school, (current_date - 5), (current_date + 1), now() + interval '2 days') r WHERE r.lesson_id = lonely;
  PERFORM pg_temp.d7_expect('moved off, nobody is on its list', cnt, '0');
END $$;
ROLLBACK;

-- Gallring: a move is due with the register of the day it took a pupil out of, for ATTENDANCE only, and goes
-- in the night; another school's does not, and a move newer than the limit stays.
BEGIN;
DO $$
DECLARE
  school uuid := pg_temp.d7f('school');
  day date;
  due text;
  run uuid;
  n integer;
  counts jsonb;
BEGIN
  PERFORM pg_temp.d7_as(pg_temp.d7_auth(1));
  PERFORM app.lesson_pupil_move(pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(2));
  PERFORM set_config('request.jwt.claims', '', true);
  day := pg_temp.d7_day1();
  SELECT string_agg(d.tbl, ',') INTO due FROM app.gallring_due(school, 'ATTENDANCE', day, day) d WHERE d.tbl = 'LessonPupilMoves';
  PERFORM pg_temp.d7_expect('not due before the day is past the limit', coalesce(due, 'none'), 'none');
  SELECT string_agg(d.tbl, ',') INTO due FROM app.gallring_due(school, 'ATTENDANCE', day + 1, day + 1) d WHERE d.tbl = 'LessonPupilMoves';
  PERFORM pg_temp.d7_expect('due with the register', coalesce(due, 'none'), 'LessonPupilMoves');
  SELECT string_agg(d.tbl, ',') INTO due FROM app.gallring_due(school, 'ABSENCE_REPORTS', day + 1, day + 1) d WHERE d.tbl = 'LessonPupilMoves';
  PERFORM pg_temp.d7_expect('not another kind''s', coalesce(due, 'none'), 'none');
  SELECT string_agg(d.tbl, ',') INTO due FROM app.gallring_due(pg_temp.d7f('other'), 'ATTENDANCE', day + 1, day + 1) d WHERE d.tbl = 'LessonPupilMoves';
  PERFORM pg_temp.d7_expect('not another school''s', coalesce(due, 'none'), 'none');

  -- The night: the school keeps attendance for 12 months; make the lessons of the move old, and run.
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (school, 'ATTENDANCE', 'PURGE_AFTER', 12, 'D7 398', pg_temp.d7f('full'), now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  UPDATE "CalendarLessons" SET status = 'SCHEDULED' WHERE id = pg_temp.d7_l(1);
  ALTER TABLE "CalendarLessons" DISABLE TRIGGER "CalendarLessons_pupil_moves_lapse";
  UPDATE "CalendarLessons" SET date = date - 900, "startsAt" = "startsAt" - interval '900 days', "endsAt" = "endsAt" - interval '900 days'
   WHERE id IN (pg_temp.d7_l(1), pg_temp.d7_l(2));
  ALTER TABLE "CalendarLessons" ENABLE TRIGGER "CalendarLessons_pupil_moves_lapse";
  run := app.gallring_begin(school, now());
  LOOP
    n := app.gallring_purge(run, 'ATTENDANCE', 1);
    EXIT WHEN n = 0;
  END LOOP;
  PERFORM app.gallring_finish(run, '{}', now());
  PERFORM pg_temp.d7_expect('the night takes the move', pg_temp.d7_moves(), '');
  SELECT g.counts INTO counts FROM "GallringRuns" g WHERE g.id = run;
  IF (counts ->> 'ATTENDANCE')::integer < 1 THEN
    RAISE EXCEPTION 'elevens lektion 399o: the run counts % under ATTENDANCE, not the move', counts ->> 'ATTENDANCE';
  END IF;
  PERFORM pg_temp.d7_expect('... and the arrival is not the gallring''s to take (it goes with the move by its key)',
    (SELECT count(*)::text FROM "CalendarLessonStudents" WHERE "studentId" = pg_temp.d7f('p1')), '0');
END $$;
ROLLBACK;

-- A pupil removed takes the move and its arrival; a lesson removed takes the move and the other lesson's arrival.
BEGIN;
DO $$
BEGIN
  PERFORM pg_temp.d7_as(pg_temp.d7_auth(1));
  PERFORM app.lesson_pupil_move(pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(2));
  PERFORM app.lesson_pupil_move(pg_temp.d7f('p2'), pg_temp.d7_l(1), pg_temp.d7_l(3));
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM "Users" WHERE id = pg_temp.d7f('p1');
  PERFORM pg_temp.d7_expect('a removed pupil takes the move', pg_temp.d7_moves(), '12:01>03');
  PERFORM pg_temp.d7_expect('... and the arrival', (SELECT count(*)::text FROM "CalendarLessonStudents" WHERE "calendarLessonId" = pg_temp.d7_l(2)), '0');
  DELETE FROM "CalendarLessons" WHERE id = pg_temp.d7_l(3);
  PERFORM pg_temp.d7_expect('a removed lesson takes the move', pg_temp.d7_moves(), '');
  PERFORM pg_temp.d7_expect('... and the pupil is where the class is', (SELECT count(*)::text FROM "CalendarLessonStudents" WHERE "studentId" = pg_temp.d7f('p2')), '0');
END $$;
ROLLBACK;

-- An arrival is the move's: its lesson and its pupil are the move's, and one deleted by itself takes the move.
BEGIN;
DO $$
DECLARE
  mv uuid;
BEGIN
  PERFORM pg_temp.d7_as(pg_temp.d7_auth(1));
  PERFORM app.lesson_pupil_move(pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(2));
  PERFORM set_config('request.jwt.claims', '', true);
  mv := (SELECT id FROM "LessonPupilMoves" WHERE "schoolId" = pg_temp.d7f('school'));
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "moveId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7_l(3), pg_temp.d7f('p2'), mv), 'LM409', 'an arrival of another lesson and pupil than the move''s');
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "moveId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7_l(3), pg_temp.d7f('p2'), gen_random_uuid()), 'LM409', 'an arrival of a move that is not there');
  PERFORM pg_temp.d7_refuses(format('UPDATE "CalendarLessonStudents" SET "calendarLessonId" = %L WHERE "moveId" = %L', pg_temp.d7_l(3), mv), 'LM409', 'an arrival moved to another lesson');
  -- A named pupil without a move is as before.
  INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES (pg_temp.d7f('school'), pg_temp.d7_l(3), pg_temp.d7f('p2'));
  DELETE FROM "CalendarLessonStudents" WHERE "moveId" = mv;
  PERFORM pg_temp.d7_expect('an arrival taken away by itself takes the move', pg_temp.d7_moves(), '');
END $$;
ROLLBACK;

-- A move across two schools is refused by the keys, whoever writes it; so is a lesson moved onto itself, and two
-- lessons that do not overlap, written past the doors.
BEGIN;
DO $$
BEGIN
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(7)), 'LM404', 'a target of another school');
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7f('po'), pg_temp.d7_l(1), pg_temp.d7_l(2)), 'LM404', 'a pupil of another school');
  -- The trigger is the first line; the keys are the second, and hold with the trigger away.
  ALTER TABLE "LessonPupilMoves" DISABLE TRIGGER "LessonPupilMoves_are_parallel";
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(7)), '23503', 'a target of another school, past the trigger');
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7f('po'), pg_temp.d7_l(1), pg_temp.d7_l(2)), '23503', 'a pupil of another school, past the trigger');
  ALTER TABLE "LessonPupilMoves" ENABLE TRIGGER "LessonPupilMoves_are_parallel";
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(1)), '23514', 'a lesson moved onto itself');
  PERFORM pg_temp.d7_refuses(format('INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (%L, %L, %L, %L)',
    pg_temp.d7f('school'), pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(4)), 'LM412', 'two lessons that do not overlap, written past the door');
END $$;
ROLLBACK;

-- The integrations are told of both lessons by a move (one call, so that a move one way and a move the other
-- take the version rows in one order): each lesson's CalendarEvent version is written in this transaction.
BEGIN;
DO $$
DECLARE
  mv uuid;
  school uuid := pg_temp.d7f('school');
BEGIN
  IF NOT app.ss12000_year_is_emitted((SELECT "academicYearId" FROM "StudentGroups" WHERE name = 'D77A' AND "schoolId" = school)) THEN
    RAISE EXCEPTION 'elevens lektion 399o: the fixture year is not emitted, so the versions cannot be checked';
  END IF;
  PERFORM pg_temp.d7_expect('before: no version written in this transaction',
    (SELECT count(*)::text FROM "Ss12000EntityVersions" WHERE resource = 'CalendarEvent' AND "entityId" IN (pg_temp.d7_l(1), pg_temp.d7_l(2)) AND xid = pg_current_xact_id()), '0');
  PERFORM pg_temp.d7_as(pg_temp.d7_auth(1));
  mv := app.lesson_pupil_move(pg_temp.d7f('p1'), pg_temp.d7_l(1), pg_temp.d7_l(2));
  PERFORM pg_temp.d7_expect('a move tells the integrations of both lessons',
    (SELECT count(*)::text FROM "Ss12000EntityVersions" WHERE resource = 'CalendarEvent' AND "entityId" IN (pg_temp.d7_l(1), pg_temp.d7_l(2)) AND xid = pg_current_xact_id()), '2');
  PERFORM pg_temp.d7_expect('... and not a third', (SELECT count(*)::text FROM "Ss12000EntityVersions" WHERE resource = 'CalendarEvent' AND "entityId" = pg_temp.d7_l(3) AND xid = pg_current_xact_id()), '0');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 429o: Klasslärarens schema (G5, 20270128090000), the owner's side.
-- Two rules the database keeps in two places, and the function that asks the
-- second place only if the first is gone: the rows the tables forbid are written
-- here with their guard taken away (inside a transaction that is rolled back),
-- so that the function's own test is the only thing between the row and the
-- answer. Without this a loosened function passes every section, because no row
-- the tables allow can tell it from the original. Fixtures: rls-klasslarare-school.
--
--   * a room loan that has ended is not a loan: app.class_teacher_room_is_lent_in
--     asks for endedAt IS NULL as well as for the status, and the table's CHECK
--     (an ended loan says when, and only a WITHDRAWN or REVOKED one has ended)
--     keeps a PENDING or APPROVED loan from having ended;
--   * a klasslärare belongs to a home class, not to the half of one: the guard
--     of the appointments asks for halfOfId IS NULL as well as for the kind, and
--     the trigger of the groups (HC409) keeps a class from being the half of one.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  school uuid;
  room uuid;
  class uuid;
  teacher uuid;
  half uuid;
  year uuid;
  got text := 'none';
BEGIN
  SELECT id INTO school FROM "Schools" WHERE slug = 'rls-klasslarare-school';
  SELECT id INTO room FROM "Rooms" WHERE "schoolId" = school AND name = 'KL Sal U (utgången)';
  SELECT id, "academicYearId" INTO class, year FROM "StudentGroups" WHERE "schoolId" = school AND name = 'KL4A';
  SELECT id INTO teacher FROM "Users" WHERE "schoolId" = school AND email = 'kl-t3@example.invalid';
  IF school IS NULL OR room IS NULL OR class IS NULL OR teacher IS NULL THEN
    RAISE EXCEPTION 'klasslärare 429o: the fixtures did not run (school %, room %, class %, teacher %)', school, room, class, teacher;
  END IF;

  -- A room loan that has ended. The fixture's loan was approved and its last day has gone by: not lent, by its dates.
  IF app.class_teacher_room_is_lent_in(school, room) THEN
    RAISE EXCEPTION 'klasslärare 429o: the room whose loan has run out is lent';
  END IF;
  -- Take the CHECK away and let the loan run on for ten days with the moment it was ended written on it: by its status and its
  -- dates alone the room would be lent; it is not, because the loan has ended.
  ALTER TABLE "RoomLoans" DROP CONSTRAINT "RoomLoans_an_ended_loan_says_when";
  UPDATE "RoomLoans" SET "endDate" = current_date + 10, "endedAt" = now() WHERE "roomId" = room AND "ownerSchoolId" = school;
  IF NOT FOUND THEN RAISE EXCEPTION 'klasslärare 429o: the fixture has no loan of the room'; END IF;
  IF app.class_teacher_room_is_lent_in(school, room) THEN
    RAISE EXCEPTION 'klasslärare 429o: a loan that has ended (endedAt written) lends the room';
  END IF;
  -- The control: without the moment it ended, the same row lends it. The stand-in bites, and the function reads the column.
  UPDATE "RoomLoans" SET "endedAt" = NULL WHERE "roomId" = room AND "ownerSchoolId" = school;
  IF NOT app.class_teacher_room_is_lent_in(school, room) THEN
    RAISE EXCEPTION 'klasslärare 429o: the approved loan with no end does not lend the room';
  END IF;

  -- A half of a class that is itself a class (kind CLASS with a halfOfId): the trigger of the groups refuses it, so it is
  -- written past the trigger.
  BEGIN
    INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "halfOfId", "updatedAt")
    VALUES (school, year, 'KL4A-klass', 4, 'CLASS', class, now());
  EXCEPTION WHEN OTHERS THEN
    got := SQLSTATE;
  END;
  IF got IS DISTINCT FROM 'HC409' THEN
    RAISE EXCEPTION 'klasslärare 429o: a class that is the half of one was %, not refused with HC409', got;
  END IF;
  ALTER TABLE "StudentGroups" DISABLE TRIGGER "StudentGroups_half_is_of_a_class";
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "halfOfId", "updatedAt")
  VALUES (school, year, 'KL4A-klass', 4, 'CLASS', class, now()) RETURNING id INTO half;
  -- A teacher of the school, a group of the right kind, and still no appointment: it is the half of a class.
  got := 'none';
  BEGIN
    INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId") VALUES (school, year, half, teacher);
  EXCEPTION WHEN OTHERS THEN
    got := SQLSTATE;
  END;
  IF got IS DISTINCT FROM 'CT400' THEN
    RAISE EXCEPTION 'klasslärare 429o: appointing a klasslärare of the half of a class was %, not refused with CT400', got;
  END IF;
  -- The control: the same teacher, appointed to the class itself.
  INSERT INTO "ClassTeacherAppointments" ("schoolId", "academicYearId", "studentGroupId", "userId") VALUES (school, year, class, teacher);
END $$;
ROLLBACK;


-- ---------------------------------------------------------------------------
-- Checklistor (F5, 20270129091000), section 434: the owner's side. What needs the owner: removing a person, a class, a
-- subject and a request; the keys across schools; the keys' indexes; and a gallring run.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.clo_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'checklistor %: got\n%\nwanted\n%', p_label, p_got, p_want;
  END IF;
END $$;
-- A statement the tables must refuse, by a fragment of the constraint's name (or the SQLSTATE).
CREATE FUNCTION pg_temp.clo_refuses(p_sql text, p_fragment text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'checklistor: accepted: %', p_sql;
EXCEPTION WHEN check_violation OR unique_violation OR foreign_key_violation OR not_null_violation OR SQLSTATE 'CL422' OR SQLSTATE 'CL409' THEN
  IF position(p_fragment IN SQLERRM) = 0 AND p_fragment <> SQLSTATE THEN
    RAISE EXCEPTION 'checklistor: % was refused, but not by %: %', p_sql, p_fragment, SQLERRM;
  END IF;
END $$;
CREATE FUNCTION pg_temp.clo_user(p_email text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM "Users" WHERE email = 'cl-' || p_email || '@example.invalid'
$$;
-- A request of the rule ALL, as the owner writes it, with a receipt for each pair 'p1:g1,p1:g2'.
CREATE FUNCTION pg_temp.clo_request(p_school uuid, p_author uuid, p_title text, p_pairs text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  req uuid := gen_random_uuid();
  pair text;
BEGIN
  INSERT INTO "AckRequests" (id, "schoolId", "authorId", title, body, rule) VALUES (req, p_school, p_author, p_title, 'Text för ' || p_title, 'ALL');
  FOREACH pair IN ARRAY string_to_array(p_pairs, ',') LOOP
    INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId")
    VALUES (req, p_school, pg_temp.clo_user(split_part(pair, ':', 1)), pg_temp.clo_user(split_part(pair, ':', 2)));
  END LOOP;
  RETURN req;
END $$;

-- 434a: the keys across schools, what removing a person, a class, a subject and a request takes, and the keys' indexes.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-checklistor-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-checklistor-annan');
  full_ uuid := pg_temp.clo_user('full');
  c7a uuid := (SELECT id FROM "StudentGroups" WHERE name = 'CL7A');
  cx uuid;
  subj uuid := (SELECT id FROM "Subjects" WHERE code = 'CLS');
  tpl uuid := gen_random_uuid();
  tpl_o uuid := gen_random_uuid();
  lst uuid := gen_random_uuid();
  lst_x uuid := gen_random_uuid();
  lst_o uuid := gen_random_uuid();
  req uuid;
  fk record;
BEGIN
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt")
  VALUES (school, (SELECT "academicYearId" FROM "StudentGroups" WHERE id = c7a), 'CLX', 7, now()) RETURNING id INTO cx;
  INSERT INTO "InstructionTemplates" (id, "schoolId", "subjectId", title) VALUES (tpl, school, subj, 'Cirkelsågen');
  INSERT INTO "InstructionTemplates" (id, "schoolId", title) VALUES (tpl_o, other, 'Annans mall');
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body, "createdById") VALUES (lst, school, c7a, 'Fotografering', 'Text', pg_temp.clo_user('t1'));
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body, "createdById") VALUES (lst_x, school, cx, 'Fotografering', 'Text', pg_temp.clo_user('t3'));
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body) VALUES (lst_o, other, (SELECT id FROM "StudentGroups" WHERE name = 'CL9A'), 'Annan lista', 'Text');

  -- A key across schools is refused by the composite key, whatever the stamp lets by.
  PERFORM pg_temp.clo_refuses(format($q$INSERT INTO "InstructionProofs" ("schoolId", "templateId", "studentId", "instructedOn") VALUES (%L, %L, %L, current_date)$q$,
                                     other, tpl, pg_temp.clo_user('annan-p')), 'InstructionProofs_templateId_schoolId_fkey');
  PERFORM pg_temp.clo_refuses(format($q$INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES (%L, %L, %L, 'GRANTED', current_date)$q$,
                                     other, lst, pg_temp.clo_user('annan-p')), 'ConsentEntries_listId_schoolId_fkey');
  PERFORM pg_temp.clo_refuses(format($q$INSERT INTO "InstructionProofs" ("schoolId", "templateId", "studentId", "instructedOn") VALUES (%L, %L, %L, current_date)$q$,
                                     school, tpl, pg_temp.clo_user('annan-p')), 'CL422');
  -- A class of another school is no class of a list's school, and neither is a subject.
  PERFORM pg_temp.clo_refuses(format($q$INSERT INTO "ConsentLists" ("schoolId", "studentGroupId", title, body) VALUES (%L, %L, 'Fel klass', 'Text')$q$,
                                     school, (SELECT id FROM "StudentGroups" WHERE name = 'CL9A')), 'CL422');
  PERFORM pg_temp.clo_refuses(format($q$INSERT INTO "InstructionTemplates" ("schoolId", "subjectId", title) VALUES (%L, %L, 'Fel ämne')$q$,
                                     school, (SELECT id FROM "Subjects" WHERE code = 'ASL')), 'InstructionTemplates_subjectId_schoolId_fkey');
  -- An instructor of another school is no instructor.
  PERFORM pg_temp.clo_refuses(format($q$INSERT INTO "InstructionProofs" ("schoolId", "templateId", "studentId", "instructedOn", "instructorId") VALUES (%L, %L, %L, current_date, %L)$q$,
                                     school, tpl, pg_temp.clo_user('p1'), pg_temp.clo_user('annan-t')), 'CL422');

  -- What a person who is removed takes, and what stays. A teacher who gave instruction and wrote ticks and answers:
  -- the rows stay without them. A pupil: all that is about the pupil goes.
  INSERT INTO "InstructionProofs" ("schoolId", "templateId", "studentId", "instructedOn", "instructorId", "recordedById")
  VALUES (school, tpl, pg_temp.clo_user('p1'), current_date - 5, pg_temp.clo_user('t1'), pg_temp.clo_user('t1'));
  INSERT INTO "InstructionProofs" ("schoolId", "templateId", "studentId", "instructedOn", "instructorId", "recordedById")
  VALUES (school, tpl, pg_temp.clo_user('p5'), current_date - 5, pg_temp.clo_user('t1'), pg_temp.clo_user('t1'));
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn", "recordedById") VALUES
    (school, lst, pg_temp.clo_user('p1'), 'GRANTED', current_date - 1, pg_temp.clo_user('t1')),
    (school, lst_x, pg_temp.clo_user('p5'), 'GRANTED', current_date - 1, pg_temp.clo_user('t1'));
  UPDATE "InstructionProofs" SET "voidedAt" = now(), "voidedById" = pg_temp.clo_user('t1'), "voidReason" = 'Test' WHERE "studentId" = pg_temp.clo_user('p5');
  DELETE FROM "Users" WHERE id = pg_temp.clo_user('t1');
  PERFORM pg_temp.clo_expect('434a a removed teacher', (SELECT concat_ws('|', count(*), count("instructorId"), count("recordedById"), count("voidedById"), count("voidedAt")) FROM "InstructionProofs" WHERE "templateId" = tpl), '2|0|0|0|1');
  PERFORM pg_temp.clo_expect('434a a removed teacher''s answers', (SELECT count(*)::text FROM "ConsentEntries" WHERE "schoolId" = school) || '|' || (SELECT count("recordedById")::text FROM "ConsentEntries" WHERE "schoolId" = school), '2|0');
  PERFORM pg_temp.clo_expect('434a a removed teacher''s list', (SELECT count(*)::text FROM "ConsentLists" WHERE "schoolId" = school AND "createdById" IS NULL), '1');
  DELETE FROM "Users" WHERE id = pg_temp.clo_user('p5');
  PERFORM pg_temp.clo_expect('434a a removed pupil', (SELECT count(*)::text FROM "InstructionProofs" WHERE "templateId" = tpl) || '|' || (SELECT count(*)::text FROM "ConsentEntries" WHERE "schoolId" = school), '1|1');
  -- A removed class leaves its list, with the name it had.
  DELETE FROM "StudentGroups" WHERE id = cx;
  PERFORM pg_temp.clo_expect('434a a removed class', (SELECT concat_ws('|', "studentGroupId" IS NULL, "schoolId" = school, "groupName") FROM "ConsentLists" WHERE id = lst_x), 't|t|CLX');
  -- A removed subject leaves its template, without a subject.
  DELETE FROM "Subjects" WHERE id = subj;
  PERFORM pg_temp.clo_expect('434a a removed subject', (SELECT concat_ws('|', "subjectId" IS NULL, "schoolId" = school, active) FROM "InstructionTemplates" WHERE id = tpl), 't|t|t');
  -- A template with proofs is not removed; one without is (the owner's, since no role has DELETE).
  PERFORM pg_temp.clo_refuses(format($q$DELETE FROM "InstructionTemplates" WHERE id = %L$q$, tpl), 'InstructionProofs_templateId_schoolId_fkey');
  DELETE FROM "InstructionTemplates" WHERE id = tpl_o;
  -- A removed request takes its link and leaves the answers it wrote.
  req := pg_temp.clo_request(school, full_, 'Samtycke: Fotografering', 'p2:g1');
  -- Its time is this database's clock when it is written, whatever the writer says (an hour ahead here, as an API whose clock is ahead would say it) and
  -- not the start of the transaction: the answers it is compared with are stamped by the same clock in the same way (20270320090000).
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId", "createdAt") VALUES (req, school, lst, now() + interval '1 hour');
  PERFORM pg_temp.clo_expect('434a a link''s time is the clock of this database when it is written',
    (SELECT concat_ws('|', "createdAt" > now(), "createdAt" <= clock_timestamp()) FROM "ConsentAsks" WHERE "ackRequestId" = req), 't|t');
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = req;
  PERFORM pg_temp.clo_expect('434a the bridge, as the owner updates', (SELECT count(*)::text FROM "ConsentEntries" WHERE "ackRequestId" = req), '1');
  DELETE FROM "AckRequests" WHERE id = req;
  PERFORM pg_temp.clo_expect('434a a removed request', (SELECT count(*)::text FROM "ConsentAsks" WHERE "ackRequestId" = req) || '|' || (SELECT count(*)::text FROM "ConsentEntries" WHERE "listId" = lst), '0|2');

  -- Every foreign key of the five tables has an index that starts with its columns (the FK index audit).
  FOR fk IN
    SELECT c.conname, c.conrelid::regclass::text AS tbl
      FROM pg_constraint c
     WHERE c.contype = 'f' AND c.conrelid::regclass::text IN ('"InstructionTemplates"', '"InstructionProofs"', '"ConsentLists"', '"ConsentEntries"', '"ConsentAsks"')
       AND NOT EXISTS (
             SELECT 1 FROM pg_index i
              WHERE i.indrelid = c.conrelid AND i.indisvalid
                AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey)
  LOOP
    RAISE EXCEPTION 'checklistor 434a: % on % has no index that starts with its columns', fk.conname, fk.tbl;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
              WHERE c.relname IN ('InstructionTemplates', 'InstructionProofs', 'ConsentLists', 'ConsentEntries', 'ConsentAsks') AND NOT i.indisvalid) THEN
    RAISE EXCEPTION 'checklistor 434a: an index is invalid';
  END IF;
END $$;
ROLLBACK;

-- 434c: the list's lock (20270320090000, and every answer of staff since 20270514091000). An answer that staff write takes it before it is stamped, and
-- an answer of a guardian on a request linked to the list takes it too, so that one of them reads the other's row (the adapter probe's cl holds
-- two real transactions against each other; this is the lock itself, from one session).
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-checklistor-school');
  full_ uuid := pg_temp.clo_user('full');
  c7a uuid := (SELECT id FROM "StudentGroups" WHERE name = 'CL7A');
  lst1 uuid := gen_random_uuid();
  lst2 uuid := gen_random_uuid();
  lst3 uuid := gen_random_uuid();
  lst4 uuid := gen_random_uuid();
  req uuid;
BEGIN
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body) VALUES
    (lst1, school, c7a, 'Låsprov 1', 'Text'), (lst2, school, c7a, 'Låsprov 2', 'Text'), (lst3, school, c7a, 'Låsprov 3', 'Text'), (lst4, school, c7a, 'Låsprov 4', 'Text');
  -- The lock comes before anything the stamp reads or stamps: a withdrawal that is stamped and then waits for a confirmation that is writing its answer
  -- would be earlier than the answer it commits after.
  PERFORM pg_temp.clo_expect('434c the stamp of an answer takes the list''s lock before it reads the list and before it stamps',
    (SELECT concat_ws('|', position('consent-list:' IN p.prosrc) > 0, position('consent-list:' IN p.prosrc) < position('FOR SHARE' IN p.prosrc),
                      position('consent-list:' IN p.prosrc) < position('clock_timestamp()' IN p.prosrc))
       FROM pg_proc p WHERE p.oid = 'app.consent_entries_stamp()'::regprocedure), 't|t|t');
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES (school, lst2, pg_temp.clo_user('p1'), 'GRANTED', current_date);
  PERFORM pg_temp.clo_expect('434c a yes takes the list''s lock',
    (SELECT count(*)::text FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
        AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('consent-list:' || lst2::text, 0)), '1');
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES (school, lst1, pg_temp.clo_user('p1'), 'WITHDRAWN', current_date);
  PERFORM pg_temp.clo_expect('434c a withdrawal takes the list''s lock',
    (SELECT count(*)::text FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
        AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('consent-list:' || lst1::text, 0)), '1');
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES (school, lst4, pg_temp.clo_user('p1'), 'DECLINED', current_date);
  PERFORM pg_temp.clo_expect('434c a no takes the list''s lock',
    (SELECT count(*)::text FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
        AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('consent-list:' || lst4::text, 0)), '1');
  -- The last confirmation of a request linked to the list takes it, after the request's own.
  req := pg_temp.clo_request(school, full_, 'Samtycke: Låsprov 3', 'p2:g1');
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, lst3);
  PERFORM pg_temp.clo_expect('434c nothing is locked before the confirmation',
    (SELECT count(*)::text FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
        AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('consent-list:' || lst3::text, 0)), '0');
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = req;
  PERFORM pg_temp.clo_expect('434c a confirmation of a request linked to the list takes the list''s lock',
    (SELECT count(*)::text FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
        AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('consent-list:' || lst3::text, 0)), '1');
  PERFORM pg_temp.clo_expect('434c and the request''s own, as before',
    (SELECT count(*)::text FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
        AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('consent-ask:' || req::text, 0)), '1');
  -- A withdrawal stamped at the very instant of the link stands: which came first cannot be told, and the page does not open a request made at the very
  -- instant of the latest answer. The owner writes the tie (no login stamps the answer), and the last confirmation then writes nothing.
  req := pg_temp.clo_request(school, full_, 'Samtycke: Låsprov 4', 'p2:g1');
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, lst4);
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn", "recordedAt")
  VALUES (school, lst4, pg_temp.clo_user('p2'), 'WITHDRAWN', current_date, (SELECT "createdAt" FROM "ConsentAsks" WHERE "ackRequestId" = req));
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = req;
  PERFORM pg_temp.clo_expect('434c a withdrawal stamped at the very instant of the request''s link stands',
    (SELECT count(*)::text FROM "ConsentEntries" WHERE "ackRequestId" = req), '0');
END $$;
ROLLBACK;

-- 434b: gallring. The proofs and answers of a pupil who has left go when the school's period for CHECKLISTS has passed since;
-- a pupil who is still at the school has none due, however long the period; a list goes when it is old and empty. Nothing is
-- due under another kind, nothing under no decision, and the other school's rows stay.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-checklistor-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-checklistor-annan');
  full_ uuid := pg_temp.clo_user('full');
  c7a uuid := (SELECT id FROM "StudentGroups" WHERE name = 'CL7A');
  tpl uuid := gen_random_uuid();
  tpl_o uuid := gen_random_uuid();
  lst uuid := gen_random_uuid();
  lst_old_empty uuid := gen_random_uuid();
  lst_new_empty uuid := gen_random_uuid();
  lst_o uuid := gen_random_uuid();
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  p1 uuid := pg_temp.clo_user('p1');
  p2 uuid := pg_temp.clo_user('p2');
  p3 uuid := pg_temp.clo_user('p3');
  run uuid;
  n integer;
  total integer := 0;
  counts jsonb;
  pr_p1 uuid;
  pe_p1 uuid;
BEGIN
  INSERT INTO "InstructionTemplates" (id, "schoolId", title) VALUES (tpl, school, 'Gallring');
  INSERT INTO "InstructionTemplates" (id, "schoolId", title) VALUES (tpl_o, other, 'Annans');
  -- p1 left 400 days ago, p2 left 100 days ago, p3 is at the school. Each has a proof and an answer.
  INSERT INTO "InstructionProofs" ("schoolId", "templateId", "studentId", "instructedOn") VALUES
    (school, tpl, p1, current_date - 500), (school, tpl, p2, current_date - 500), (school, tpl, p3, current_date - 500),
    (other, tpl_o, pg_temp.clo_user('annan-p'), current_date - 500);
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body, "createdAt") VALUES (lst, school, c7a, 'Foto', 'Text', now() - interval '900 days');
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body, "createdAt") VALUES (lst_old_empty, school, c7a, 'Gammal tom', 'Text', now() - interval '900 days');
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body) VALUES (lst_new_empty, school, c7a, 'Ny tom', 'Text');
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body, "createdAt")
  VALUES (lst_o, other, (SELECT id FROM "StudentGroups" WHERE name = 'CL9A'), 'Annans gamla', 'Text', now() - interval '900 days');
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES
    (school, lst, p1, 'GRANTED', current_date - 500), (school, lst, p2, 'GRANTED', current_date - 500), (school, lst, p3, 'GRANTED', current_date - 500);
  ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update";
  UPDATE "Users" SET "isActive" = false, "deactivatedAt" = now() - interval '400 days' WHERE id = p1;
  UPDATE "Users" SET "isActive" = false, "deactivatedAt" = now() - interval '100 days' WHERE id = p2;
  UPDATE "Users" SET "isActive" = false, "deactivatedAt" = now() - interval '400 days' WHERE id = pg_temp.clo_user('annan-p');
  ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update";
  SELECT id INTO pr_p1 FROM "InstructionProofs" WHERE "studentId" = p1;
  SELECT id INTO pe_p1 FROM "ConsentEntries" WHERE "studentId" = p1;

  -- What is due, as the one predicate answers it, a year after: p1's proof and answer, and the old empty list, nothing of p2 (who
  -- left too recently), p3 (still at the school) or the other school. The answer is named as the proof is, so that it is p1's
  -- answer that is due and not p2's (a comparison turned the wrong way in the answers' branch left the old text as it was; review
  -- of #288, round 2, MEDEL-4).
  PERFORM pg_temp.clo_expect('434b due',
    (SELECT string_agg(d.tbl || ':' || (CASE WHEN d.id IN (pr_p1, pe_p1) THEN 'p1' ELSE '' END), ' ' ORDER BY d.tbl) FROM app.gallring_due(school, 'CHECKLISTS', today - 365, today) d),
    'ConsentEntries:p1 ConsentLists: InstructionProofs:p1');
  PERFORM pg_temp.clo_expect('434b due, the old empty list only',
    (SELECT string_agg(d.id::text, ' ') FROM app.gallring_due(school, 'CHECKLISTS', today - 365, today) d WHERE d.tbl = 'ConsentLists'), lst_old_empty::text);
  -- A pupil who is at the school has none due, however far on the cutoff is; neither has the list with their answer.
  PERFORM pg_temp.clo_expect('434b a pupil at the school is never due',
    (SELECT count(*)::text FROM app.gallring_due(school, 'CHECKLISTS', today + 10000, today) d
      WHERE d.id IN (SELECT id FROM "InstructionProofs" WHERE "studentId" = p3) OR d.id IN (SELECT id FROM "ConsentEntries" WHERE "studentId" = p3)), '0');
  PERFORM pg_temp.clo_expect('434b a list with an answer of a pupil at the school stays',
    (SELECT count(*)::text FROM app.gallring_due(school, 'CHECKLISTS', today + 10000, today) d WHERE d.id = lst), '0');
  -- Nothing under another kind, and nothing of the other school under this school's.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['ATTENDANCE', 'ABSENCE_REPORTS', 'LEAVE_REQUESTS', 'NOTIFICATIONS', 'CHANGE_LOGS', 'ABSENCE_REASONS', 'ACCESS_LOG', 'COVER_REQUESTS',
                                         'CRISIS_DRILLS', 'CRISIS_ALARMS', 'DEPARTED_PEOPLE']::"RetentionDataType"[]) t
              WHERE EXISTS (SELECT 1 FROM app.gallring_due(school, t, today - 365, today) d WHERE d.tbl IN ('InstructionProofs', 'ConsentEntries', 'ConsentLists'))) THEN
    RAISE EXCEPTION 'checklistor 434b: a checklist row is due under another kind than CHECKLISTS';
  END IF;
  IF EXISTS (SELECT 1 FROM app.gallring_due(school, 'CHECKLISTS', today - 365, today) d WHERE d.id IN (SELECT id FROM "InstructionProofs" WHERE "schoolId" = other UNION SELECT lst_o)) THEN
    RAISE EXCEPTION 'checklistor 434b: the other school''s rows are due under this school''s run';
  END IF;

  -- No decision: nothing goes. A decision of twelve months: the run takes p1's proof and answer and the old empty list, in batches of one.
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'CHECKLISTS', 100) <> 0 THEN RAISE EXCEPTION 'checklistor 434b: a school with no decision lost a row'; END IF;
  PERFORM app.gallring_finish(run, '{}', now());
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (school, 'CHECKLISTS', 'PURGE_AFTER', 12, 'CL 434', full_, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'CHECKLISTS', 1) <> 1 THEN RAISE EXCEPTION 'checklistor 434b: a batch of one took more or less than one row'; END IF;
  IF (SELECT (complete ->> 'CHECKLISTS')::boolean FROM "GallringRuns" WHERE id = run) THEN RAISE EXCEPTION 'checklistor 434b: a full batch said nothing was left'; END IF;
  LOOP
    n := app.gallring_purge(run, 'CHECKLISTS', 1);
    EXIT WHEN n = 0;
    total := total + n;
  END LOOP;
  PERFORM app.gallring_finish(run, '{}', now());
  IF total <> 2 THEN RAISE EXCEPTION 'checklistor 434b: the batches after the first took % more rows, not two', total; END IF;
  PERFORM pg_temp.clo_expect('434b what is left',
    (SELECT concat_ws('|', (SELECT count(*) FROM "InstructionProofs" WHERE "schoolId" = school), (SELECT count(*) FROM "ConsentEntries" WHERE "schoolId" = school),
                      (SELECT string_agg(title, ',' ORDER BY title) FROM "ConsentLists" WHERE "schoolId" = school))),
    '2|2|Foto,Ny tom');
  -- ... and whose: p1's proof and answer went, p2's and p3's stay (p2 left too recently, p3 is at the school).
  PERFORM pg_temp.clo_expect('434b whose proofs and answers are left',
    'proofs ' || coalesce((SELECT string_agg(x.l, ',' ORDER BY x.l)
                             FROM (SELECT CASE "studentId" WHEN p1 THEN 'p1' WHEN p2 THEN 'p2' WHEN p3 THEN 'p3' END AS l FROM "InstructionProofs" WHERE "schoolId" = school) x), '')
      || ' answers ' || coalesce((SELECT string_agg(x.l, ',' ORDER BY x.l)
                                    FROM (SELECT CASE "studentId" WHEN p1 THEN 'p1' WHEN p2 THEN 'p2' WHEN p3 THEN 'p3' END AS l FROM "ConsentEntries" WHERE "schoolId" = school) x), ''),
    'proofs p2,p3 answers p2,p3');
  SELECT g.counts INTO counts FROM "GallringRuns" g WHERE g.id = run;
  IF (counts ->> 'CHECKLISTS')::integer <> 3 THEN RAISE EXCEPTION 'checklistor 434b: the run counts % under CHECKLISTS, not three (the proof, the answer and the old list)', counts ->> 'CHECKLISTS'; END IF;
  PERFORM pg_temp.clo_expect('434b the other school is left alone',
    (SELECT count(*)::text FROM "InstructionProofs" WHERE "schoolId" = other) || '|' || (SELECT count(*)::text FROM "ConsentLists" WHERE "schoolId" = other), '1|1');
  -- KEEP stops it at once.
  ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update";
  UPDATE "Users" SET "isActive" = false, "deactivatedAt" = now() - interval '400 days' WHERE id = p3;
  ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update";
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, reference, "decidedById", "decidedAt")
  VALUES (school, 'CHECKLISTS', 'KEEP', 'CL 434 keep', full_, now() - interval '1 hour');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'CHECKLISTS', 100) <> 0 THEN RAISE EXCEPTION 'checklistor 434b: a school that keeps its checklists lost a row'; END IF;
  PERFORM app.gallring_finish(run, '{}', now());

  -- A pupil who comes back is not due: the school reactivates p2 (last, since a reactivation queues a deferred event on Users that
  -- stops the next ALTER TABLE), and nothing of p2 is due however far on the cutoff is.
  UPDATE "Users" SET "isActive" = true WHERE id = p2;
  PERFORM pg_temp.clo_expect('434b a pupil who is back',
    (SELECT count(*)::text FROM app.gallring_due(school, 'CHECKLISTS', today + 10000, today) d
      WHERE d.id IN (SELECT id FROM "InstructionProofs" WHERE "studentId" = p2 UNION SELECT id FROM "ConsentEntries" WHERE "studentId" = p2)), '0');
END $$;
ROLLBACK;


-- ---------------------------------------------------------------------------
-- Kvittens, after the independent review of #277 (20270202090000), owner checks.
--
--   450o  the delivery's three doors (the list, the pass, the mark) answer nothing to any login, a person or not
--   451o  the sender rows of the usage are read under Drift
--   452o  the day's window in the usage: the school's rows, one's own and the senders'
--   453o  a removed sender's share, and the mark leaves the time the reminder went alone
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.kq_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'kvittens %: got\n%\nwanted\n%', p_label, p_got, p_want;
  END IF;
END $$;
-- The usage as one text for a caller, in the order the function answers (claims set for this transaction).
-- 434d: what the answer of Kvittens is made of, in four ways a mutation of app.consent_from_kvittens went unnoticed (granskning #574).
--  (1) a withdrawal on ANOTHER list of the pupil does not stand against this list's request, (2) a second confirmation that makes the
--  pupil "met" again (a guardian whose custody had ended is linked again) writes no second answer and does not fail, (3) the answer is dated
--  by the school's day and not UTC's, in two zones that cannot both share a date with UTC at any instant.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-checklistor-school');
  full_ uuid := pg_temp.clo_user('full');
  c7a uuid := (SELECT id FROM "StudentGroups" WHERE name = 'CL7A');
  other_list uuid := gen_random_uuid();
  this_list uuid := gen_random_uuid();
  zone_list uuid;
  req uuid;
  zone text;
  day date;
BEGIN
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body) VALUES
    (other_list, school, c7a, 'Dagsprov 1', 'Text'), (this_list, school, c7a, 'Dagsprov 2', 'Text');

  -- (1) The request of this list is made, then the pupil's consent on ANOTHER list is taken back (a later time, written by the owner), and the one
  -- guardian of p2 confirms: p2 has a withdrawal after the request, but on another list, which says nothing about this one.
  req := pg_temp.clo_request(school, full_, 'Samtycke: Dagsprov 2', 'p2:g1');
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, this_list);
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn", "recordedAt")
  VALUES (school, other_list, pg_temp.clo_user('p2'), 'WITHDRAWN', current_date, clock_timestamp());
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = req;
  PERFORM pg_temp.clo_expect('434d a withdrawal on another list does not stand against this list''s request',
    (SELECT count(*)::text FROM "ConsentEntries" WHERE "ackRequestId" = req AND "listId" = this_list), '1');
  DELETE FROM "AckRequests" WHERE id = req;

  -- (2) p1 has two guardians; the second one's custody has ended (the link is gone), so the first one's confirmation makes p1 met and writes
  -- the answer; the second guardian is linked again and confirms: p1 is met once more for the same request, and the answer exists already.
  req := pg_temp.clo_request(school, full_, 'Samtycke: Dagsprov 2 igen', 'p1:g1,p1:g2');
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, other_list);
  DELETE FROM "GuardianStudents" WHERE "guardianId" = pg_temp.clo_user('g2') AND "studentId" = pg_temp.clo_user('p1');
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = req AND "guardianId" = pg_temp.clo_user('g1');
  PERFORM pg_temp.clo_expect('434d the first confirmation, with the other guardian''s custody ended, is the answer',
    (SELECT count(*)::text FROM "ConsentEntries" WHERE "ackRequestId" = req), '1');
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (school, pg_temp.clo_user('g2'), pg_temp.clo_user('p1'));
  UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = req AND "guardianId" = pg_temp.clo_user('g2');
  PERFORM pg_temp.clo_expect('434d a pupil who is met again writes no second answer and the confirmation does not fail',
    (SELECT count(*)::text FROM "ConsentEntries" WHERE "ackRequestId" = req), '1');
  DELETE FROM "AckRequests" WHERE id = req;

  -- (3) The day of the answer is the school's: one of the two zones is on another date than UTC at any instant (UTC+14 from 10:00 UTC, UTC-11 until 11:00).
  FOREACH zone IN ARRAY ARRAY['Pacific/Kiritimati', 'Pacific/Pago_Pago'] LOOP
    UPDATE "Schools" SET "timezone" = zone WHERE id = school;
    -- A list of its own: a yes on a list where the pupil already stands with a consent writes no second row (20270514091000).
    zone_list := gen_random_uuid();
    INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body) VALUES (zone_list, school, c7a, 'Dagsprov ' || zone, 'Text');
    req := pg_temp.clo_request(school, full_, 'Samtycke: Dag ' || zone, 'p2:g1');
    INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, zone_list);
    UPDATE "AckReceipts" SET "ackedAt" = now() WHERE "requestId" = req;
    SELECT e."givenOn" INTO day FROM "ConsentEntries" e WHERE e."ackRequestId" = req;
    PERFORM pg_temp.clo_expect('434d the day of an answer of Kvittens is the school''s (' || zone || ')',
      day::text, ((clock_timestamp() AT TIME ZONE zone)::date)::text);
    DELETE FROM "AckRequests" WHERE id = req;
  END LOOP;
END $$;
ROLLBACK;

CREATE FUNCTION pg_temp.kq_usage(p_auth text, p_senders integer DEFAULT 5) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  seen text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_auth)::text, true);
  SELECT coalesce(string_agg(u.scope || coalesce(':' || u.author_name, '') || ' ' || u.used || '/' || u.cap, ', ' ORDER BY u.n), '')
    INTO seen
    FROM app.ack_usage(p_senders) WITH ORDINALITY u(scope, author_id, author_name, used, cap, n);
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN seen;
END $$;

-- 450o: app.ack_remind_queue, app.ack_remind_request and app.ack_reminder_mirrored are the delivery's doors, and the
-- delivery sets no claims. A session with any claims gets nothing from them, and that includes a login that is no person:
-- the huvudman's reader (a läsare of the school it chose, with no Users row there, so app.current_user_id() is NULL) is
-- the one a guard on the person row let through, and the list is the door that handed it every school's due requests.
-- A subject setting alone (the older claim style, which Supabase's auth.uid() also reads) is a login too. The same
-- functions then do their work for the door, so none of this passes because they do nothing at all. (The guard's text and
-- the doors' behaviour under every setting without a due row are 450's.)
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  full_ uuid := pg_temp.kvo_user('kv-full');
  waits uuid;        -- a SENT reminder that waits for the delivery's mark
  by_reader uuid;    -- a due request each of the three logins asks the pass to take
  by_sub uuid;
  by_person uuid;
  asked uuid[];
  n bigint;
  notices bigint;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (school, true, 2)
    ON CONFLICT ("schoolId") DO UPDATE SET enabled = true, "remindAfterDays" = 2;
  waits := pg_temp.kvo_request(school, full_, 'Väntar på märket', 'ANY', 'p1:g1');
  by_reader := pg_temp.kvo_request(school, full_, 'Läsarens', 'ANY', 'p1:g1');
  by_sub := pg_temp.kvo_request(school, full_, 'Subjektets', 'ANY', 'p2:g1');
  by_person := pg_temp.kvo_request(school, full_, 'Personens', 'ANY', 'p3:g3');
  asked := ARRAY[by_reader, by_sub, by_person];
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id = ANY (asked || waits);

  -- The delivery's door (no claims; the empty string is what a pooled connection reads after a login's transaction)
  -- is handed the four due requests by the list, and takes the first one: SENT, and not yet marked.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SELECT count(*) INTO n FROM app.ack_remind_queue(1000) q WHERE q.request_id = ANY (asked || waits);
  IF n <> 4 THEN RAISE EXCEPTION 'kvittens 450o: the door''s list holds % of the four due requests, not 4', n; END IF;
  SELECT count(*) INTO n FROM app.ack_remind_request(waits);
  IF n <> 1 THEN RAISE EXCEPTION 'kvittens 450o: the door wrote % notices for the first request, not 1', n; END IF;
  PERFORM pg_temp.kq_expect('450o the first reminder is SENT and not marked',
                            (SELECT "reminderOutcome"::text || ':' || ("reminderMirroredAt" IS NOT NULL) FROM "AckRequests" WHERE id = waits), 'SENT:false');
  notices := (SELECT count(*) FROM "Notifications" WHERE "schoolId" = school AND "type"::text = 'ACK_REMINDER');

  -- The huvudman's reader at the roller school: a login with no person there.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', 'fe000000-0000-4000-8000-000000000260')::text, true);
  PERFORM set_config('app.chosen_school_id', roller::text, true);
  IF app.current_user_id() IS NOT NULL OR app.current_user_role() IS DISTINCT FROM 'SCHOOL_ADMIN' OR app.current_school_id() IS DISTINCT FROM roller THEN
    RAISE EXCEPTION 'kvittens 450o: P is not the reader at the roller school (school %, person %, role %)', app.current_school_id(), app.current_user_id(), app.current_user_role();
  END IF;
  SELECT count(*) INTO n FROM app.ack_remind_queue(1000);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 450o: a login with no person was handed the list of % due requests, of every school', n; END IF;
  SELECT count(*) INTO n FROM app.ack_remind_request(by_reader);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 450o: a login with no person was handed % notices to deliver', n; END IF;
  PERFORM app.ack_reminder_mirrored(waits);
  PERFORM set_config('app.chosen_school_id', '', true);

  -- A subject setting alone: no claims JSON, the older style. On this database auth.uid() does not read it, so no person
  -- resolves, which is what makes it tell a guard on the person row from a guard on any login.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-f40000000001', true);
  SELECT count(*) INTO n FROM app.ack_remind_queue(1000);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 450o: a session with only a subject setting was handed the list of % due requests', n; END IF;
  SELECT count(*) INTO n FROM app.ack_remind_request(by_sub);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 450o: a session with only a subject setting was handed % notices to deliver', n; END IF;
  PERFORM app.ack_reminder_mirrored(waits);
  PERFORM set_config('request.jwt.claim.sub', '', true);

  -- A person.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-f40000000001')::text, true);
  IF app.current_user_id() IS DISTINCT FROM full_ THEN RAISE EXCEPTION 'kvittens 450o: the person is not Full'; END IF;
  SELECT count(*) INTO n FROM app.ack_remind_queue(1000);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 450o: a person was handed the list of % due requests', n; END IF;
  SELECT count(*) INTO n FROM app.ack_remind_request(by_person);
  IF n <> 0 THEN RAISE EXCEPTION 'kvittens 450o: a person was handed % notices to deliver', n; END IF;
  PERFORM app.ack_reminder_mirrored(waits);
  PERFORM set_config('request.jwt.claims', '', true);

  -- Nothing was written by any of the three: no outcome, no notice, no guardian marked as reminded, no mark.
  PERFORM pg_temp.kq_expect('450o nothing reminded by a login',
                            (SELECT string_agg(coalesce("reminderOutcome"::text, '-'), ',' ORDER BY title COLLATE "C") FROM "AckRequests" WHERE id = ANY (asked)), '-,-,-');
  PERFORM pg_temp.kq_expect('450o no notice written by a login',
                            ((SELECT count(*) FROM "Notifications" WHERE "schoolId" = school AND "type"::text = 'ACK_REMINDER') - notices)::text, '0');
  PERFORM pg_temp.kq_expect('450o no guardian marked reminded by a login',
                            (SELECT count(*)::text FROM "AckReceipts" WHERE "requestId" = ANY (asked) AND "remindedAt" IS NOT NULL), '0');
  PERFORM pg_temp.kq_expect('450o nothing marked mailed by a login',
                            (SELECT ("reminderMirroredAt" IS NOT NULL)::text FROM "AckRequests" WHERE id = waits), 'false');

  -- The door does all of it: the three requests are taken (they were due and waiting, so they are not skipped for some
  -- other reason) and the SENT reminder is marked.
  SELECT count(*) INTO n FROM app.ack_remind_request(by_reader);
  SELECT n + count(*) INTO n FROM app.ack_remind_request(by_sub);
  SELECT n + count(*) INTO n FROM app.ack_remind_request(by_person);
  IF n <> 3 THEN RAISE EXCEPTION 'kvittens 450o: the door wrote % notices for the three requests, not 3', n; END IF;
  PERFORM app.ack_reminder_mirrored(waits);
  PERFORM pg_temp.kq_expect('450o the door takes the requests',
                            (SELECT string_agg(coalesce("reminderOutcome"::text, '-'), ',' ORDER BY title COLLATE "C") FROM "AckRequests" WHERE id = ANY (asked)), 'SENT,SENT,SENT');
  PERFORM pg_temp.kq_expect('450o the door marks', (SELECT ("reminderMirroredAt" IS NOT NULL)::text FROM "AckRequests" WHERE id = waits), 'true');
  PERFORM pg_temp.kq_expect('450o the list no longer holds what the door took',
                            (SELECT count(*)::text FROM app.ack_remind_queue(1000) q WHERE q.request_id = ANY (asked || waits)), '0');
END $$;
ROLLBACK;

-- 451o: the sender rows of the usage name people, so they are read under Drift (a gate on the function and not only on
-- the route). Every profile of today reads Drift, so the real function shows them to every administrator and the gate
-- decides nothing yet; the first profile without it would, and there is no such profile to ask. A stand-in for
-- app.current_user_may that says no to a read of Drift, made inside this transaction and rolled back with it, is that
-- profile: the school and one's own share are shown, no sender is.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  the_md5 text := md5((SELECT prosrc FROM pg_proc WHERE oid = 'app.current_user_may("AdminArea", boolean)'::regprocedure));
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled) VALUES (school, true) ON CONFLICT ("schoolId") DO UPDATE SET enabled = true;
  PERFORM pg_temp.kvo_request(school, full_, 'Drift-grinden', 'ANY', 'p1:g1');
  PERFORM pg_temp.kq_expect('451o an administrator who reads Drift is told the senders',
                            pg_temp.kq_usage('00000000-0000-4000-8000-f40000000001'), 'SCHOOL 1/20000, ME 1/8000, SENDER:Kvittens Full 1/8000');

  CREATE OR REPLACE FUNCTION app.current_user_may(p_area "AdminArea", p_write boolean) RETURNS boolean LANGUAGE sql STABLE AS $f$
    SELECT NOT (p_area = 'DRIFT' AND NOT coalesce(p_write, true))
  $f$;
  IF md5((SELECT prosrc FROM pg_proc WHERE oid = 'app.current_user_may("AdminArea", boolean)'::regprocedure)) = the_md5 THEN
    RAISE EXCEPTION 'kvittens 451o: the stand-in for the Drift gate was not made';
  END IF;
  PERFORM pg_temp.kq_expect('451o an administrator who may not read Drift is told no sender, and still the school and their own share',
                            pg_temp.kq_usage('00000000-0000-4000-8000-f40000000001'), 'SCHOOL 1/20000, ME 1/8000');
END $$;
ROLLBACK;

-- 452o: the day is the last 24 hours, in all three of the usage's counts. A request with its receipts made 24 hours and
-- ten minutes ago is no part of it, one made 23 hours and fifty minutes ago is. (The limits count the same window:
-- 381o moves a request across it and watches the limit open.)
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  old_req uuid := gen_random_uuid();
  new_req uuid := gen_random_uuid();
  long_ago constant timestamptz := now() - interval '24 hours 10 minutes';
  lately constant timestamptz := now() - interval '23 hours 50 minutes';
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled) VALUES (school, true) ON CONFLICT ("schoolId") DO UPDATE SET enabled = true;
  INSERT INTO "AckRequests" (id, "schoolId", "authorId", title, body, "createdAt")
  VALUES (old_req, school, full_, 'Över ett dygn', 'B', long_ago), (new_req, school, full_, 'Strax under ett dygn', 'B', lately);
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId", "createdAt")
  VALUES (old_req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'), long_ago),
         (old_req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g2'), long_ago),
         (new_req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g1'), lately),
         (new_req, school, pg_temp.kvo_user('kv-p1'), pg_temp.kvo_user('kv-g2'), lately),
         (new_req, school, pg_temp.kvo_user('kv-p2'), pg_temp.kvo_user('kv-g1'), lately);
  PERFORM pg_temp.kvo_expect('452o the rows are there', (SELECT count(*)::text FROM "AckReceipts" WHERE "schoolId" = school), '5');
  PERFORM pg_temp.kq_expect('452o only the last 24 hours are counted: the school, one''s own share and the sender',
                            pg_temp.kq_usage('00000000-0000-4000-8000-f40000000001'), 'SCHOOL 3/20000, ME 3/8000, SENDER:Kvittens Full 3/8000');
END $$;
ROLLBACK;

-- 453o: a sender whose Users row is gone (a teacher removed after she asked) has no role to look up, and is read with the
-- stricter share, a teacher's 2 000, never an administrator's 8 000: the name stays, the person does not. And the mark
-- that the delivery makes moves nothing else: the time the reminder went is the pass's and stays what it was, with the
-- mark after it.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  full_ uuid := pg_temp.kvo_user('kv-full');
  gone uuid;
  waits uuid;
  went timestamptz;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (school, true, 2)
    ON CONFLICT ("schoolId") DO UPDATE SET enabled = true, "remindAfterDays" = 2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (school, 'kv-borta@example.invalid', 'Kvittens', 'Borta', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO gone;
  PERFORM pg_temp.kvo_request(school, gone, 'Borttagens', 'ANY', 'p1:g1');
  DELETE FROM "Users" WHERE id = gone;
  PERFORM pg_temp.kq_expect('453o a removed sender is read with the teacher''s share',
                            pg_temp.kq_usage('00000000-0000-4000-8000-f40000000001'), 'SCHOOL 1/20000, ME 0/8000, SENDER:Kvittens Borta 1/2000');

  waits := pg_temp.kvo_request(school, full_, 'Går och märks', 'ANY', 'p1:g1');
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id = waits;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM count(*) FROM app.ack_remind_request(waits);
  went := (SELECT "reminderSentAt" FROM "AckRequests" WHERE id = waits);
  IF went IS NULL THEN RAISE EXCEPTION 'kvittens 453o: the request was not sent'; END IF;
  PERFORM pg_sleep(0.02);
  PERFORM app.ack_reminder_mirrored(waits);
  PERFORM pg_temp.kq_expect('453o the mark leaves the time the reminder went alone',
                            (SELECT "reminderSentAt" = went FROM "AckRequests" WHERE id = waits)::text, 'true');
  PERFORM pg_temp.kq_expect('453o the mark is after the time the reminder went',
                            (SELECT ("reminderMirroredAt" > "reminderSentAt")::text FROM "AckRequests" WHERE id = waits), 'true');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Lokal (K3, 20270204091000), section 444b-d, on the owner's side: what gallring does with a series of external bookings and its
-- days, what the removal of the person who registered one leaves, and what a delete of a school takes. 440-443 and 444a are
-- rls-policies.sql's.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.k3_owner_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION E'lokal %: got\n%\nwanted\n%', p_label, p_got, p_want; END IF;
END $$;

-- 444b: gallring. A series that has ended, or been cancelled, longer ago than the school's period goes with its days (and only
-- then); a series that runs never does, however long the period; nothing is due under another kind; the other school's stay.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-lokal-school');
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-lokal-annan');
  full_ uuid := (SELECT id FROM "Users" WHERE email = 'lk-full@example.invalid');
  full_o uuid := (SELECT id FROM "Users" WHERE email = 'lk-annan-full@example.invalid');
  hall uuid := (SELECT id FROM "Rooms" WHERE "schoolId" = school AND name = 'Idrottshallen');
  hall_o uuid := (SELECT id FROM "Rooms" WHERE "schoolId" = other);
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  old_ended uuid; old_cancelled uuid; recent uuid; running uuid; theirs uuid;
  run uuid;
  n integer;
  total integer := 0;
  counts jsonb;
  src text;
BEGIN
  -- Four series of the school: over for 500 days, cancelled 500 days ago (its last day only 165 days past), over for 100 days, running.
  -- Each has one day; the old ones' days are past.
  INSERT INTO "ExternalBookings" ("schoolId", "roomId", organisation, "contactName", "contactPhone", weekdays, "startDate", "endDate", "startTime", "endTime", "registeredById")
  VALUES (school, hall, 'Gammal', 'A', '070', ARRAY[2]::smallint[], today - 600, today - 500, '18:00', '20:00', full_) RETURNING id INTO old_ended;
  INSERT INTO "ExternalBookings" ("schoolId", "roomId", organisation, "contactName", "contactPhone", weekdays, "startDate", "endDate", "startTime", "endTime", "registeredById", "cancelledAt")
  VALUES (school, hall, 'Avbokad', 'B', '070', ARRAY[2]::smallint[], today - 560, today - 165, '18:00', '20:00', full_, now() - interval '500 days') RETURNING id INTO old_cancelled;
  INSERT INTO "ExternalBookings" ("schoolId", "roomId", organisation, "contactName", "contactPhone", weekdays, "startDate", "endDate", "startTime", "endTime", "registeredById")
  VALUES (school, hall, 'Nyss slut', 'C', '070', ARRAY[2]::smallint[], today - 200, today - 100, '18:00', '20:00', full_) RETURNING id INTO recent;
  INSERT INTO "ExternalBookings" ("schoolId", "roomId", organisation, "contactName", "contactPhone", weekdays, "startDate", "endDate", "startTime", "endTime", "registeredById")
  VALUES (school, hall, 'Pågår', 'D', '070', ARRAY[2]::smallint[], today - 10, today + 60, '18:00', '20:00', full_) RETURNING id INTO running;
  INSERT INTO "ExternalBookings" ("schoolId", "roomId", organisation, "contactName", "contactPhone", weekdays, "startDate", "endDate", "startTime", "endTime", "registeredById")
  VALUES (other, hall_o, 'Annans gamla', 'E', '070', ARRAY[2]::smallint[], today - 600, today - 500, '18:00', '20:00', full_o) RETURNING id INTO theirs;
  INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", "updatedAt", "externalBookingId")
  SELECT x."schoolId", x."roomId", x."registeredById", 'Extern bokning', (x."endDate" - 3 + time '18:00')::timestamp AT TIME ZONE 'Europe/Stockholm', (x."endDate" - 3 + time '20:00')::timestamp AT TIME ZONE 'Europe/Stockholm', now(), x.id
    FROM "ExternalBookings" x WHERE x.id IN (old_ended, old_cancelled, recent, running, theirs);
  -- A booking of the school's own that gallring must not touch.
  INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", "updatedAt")
  VALUES (school, hall, full_, 'Egen', now() - interval '600 days', now() - interval '600 days' + interval '1 hour', now());

  -- What is due a year on, by the one predicate: the two old series, not the one that ended 100 days ago, not the running one,
  -- not the other school's; and nothing of it under any other kind.
  PERFORM pg_temp.k3_owner_expect('444b due',
    (SELECT string_agg(d.id::text, ' ' ORDER BY d.id::text) FROM app.gallring_due(school, 'EXTERNAL_BOOKINGS', today - 365, today) d WHERE d.tbl = 'ExternalBookings'),
    (SELECT string_agg(i::text, ' ' ORDER BY i::text) FROM unnest(ARRAY[old_ended, old_cancelled]) i));
  PERFORM pg_temp.k3_owner_expect('444b nothing is due of anything else',
    (SELECT count(*)::text FROM app.gallring_due(school, 'EXTERNAL_BOOKINGS', today - 365, today) d WHERE d.tbl <> 'ExternalBookings'), '0');
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['ATTENDANCE', 'ABSENCE_REPORTS', 'LEAVE_REQUESTS', 'NOTIFICATIONS', 'CHANGE_LOGS', 'ABSENCE_REASONS', 'ACCESS_LOG', 'COVER_REQUESTS',
                                         'CRISIS_DRILLS', 'CRISIS_ALARMS', 'CHECKLISTS', 'DEPARTED_PEOPLE']::"RetentionDataType"[]) t
              WHERE EXISTS (SELECT 1 FROM app.gallring_due(school, t, today - 365, today) d WHERE d.tbl = 'ExternalBookings')) THEN
    RAISE EXCEPTION 'lokal 444b: a series is due under another kind than EXTERNAL_BOOKINGS';
  END IF;
  -- A running series is never due, however far on the cutoff is, until it has ended.
  PERFORM pg_temp.k3_owner_expect('444b a running series is not due',
    (SELECT count(*)::text FROM app.gallring_due(school, 'EXTERNAL_BOOKINGS', today + 30, today) d WHERE d.id = running), '0');
  PERFORM pg_temp.k3_owner_expect('444b a series of the other school is not due under this school''s run',
    (SELECT count(*)::text FROM app.gallring_due(school, 'EXTERNAL_BOOKINGS', today - 365, today) d WHERE d.id = theirs), '0');

  -- No decision: nothing goes. A decision of twelve months: the run takes the two series, one at a time, with their days.
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'EXTERNAL_BOOKINGS', 100) <> 0 THEN RAISE EXCEPTION 'lokal 444b: a school with no decision lost a series'; END IF;
  PERFORM app.gallring_finish(run, '{}', now());
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (school, 'EXTERNAL_BOOKINGS', 'PURGE_AFTER', 12, 'LK 444', full_, now() - interval '2 days');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  run := app.gallring_begin(school, now());
  IF app.gallring_purge(run, 'EXTERNAL_BOOKINGS', 1) <> 1 THEN RAISE EXCEPTION 'lokal 444b: a batch of one took more or less than one series'; END IF;
  LOOP
    n := app.gallring_purge(run, 'EXTERNAL_BOOKINGS', 1);
    EXIT WHEN n = 0;
    total := total + n;
  END LOOP;
  PERFORM app.gallring_finish(run, '{}', now());
  IF total <> 1 THEN RAISE EXCEPTION 'lokal 444b: the batches after the first took % more series, not one', total; END IF;
  SELECT g.counts INTO counts FROM "GallringRuns" g WHERE g.id = run;
  IF (counts ->> 'EXTERNAL_BOOKINGS')::integer <> 2 THEN RAISE EXCEPTION 'lokal 444b: the run counts % under EXTERNAL_BOOKINGS, not two series', counts ->> 'EXTERNAL_BOOKINGS'; END IF;
  PERFORM pg_temp.k3_owner_expect('444b what is left of the school',
    (SELECT string_agg(organisation, ',' ORDER BY organisation) FROM "ExternalBookings" WHERE "schoolId" = school), 'Nyss slut,Pågår');
  PERFORM pg_temp.k3_owner_expect('444b the days went with their series, and the school''s own booking stayed',
    (SELECT string_agg(coalesce(x.organisation, title), ',' ORDER BY coalesce(x.organisation, title))
       FROM "RoomBookings" b LEFT JOIN "ExternalBookings" x ON x.id = b."externalBookingId" WHERE b."schoolId" = school),
    'Egen,Nyss slut,Pågår');
  PERFORM pg_temp.k3_owner_expect('444b the other school was left alone',
    (SELECT count(*)::text FROM "ExternalBookings" WHERE "schoolId" = other) || '/' || (SELECT count(*)::text FROM "RoomBookings" WHERE "schoolId" = other), '1/1');

  -- The branch is there in the source (and the others are kept: RLS sections 350 and 374 and src/gallring/gallring-branches.spec.ts say which).
  SELECT prosrc INTO src FROM pg_proc WHERE oid = 'app.gallring_due(uuid, "RetentionDataType", date, date)'::regprocedure;
  IF src NOT LIKE '%''ExternalBookings''%' OR src NOT LIKE '%EXTERNAL_BOOKINGS%' THEN RAISE EXCEPTION 'lokal 444b: gallring_due has no branch for the external bookings'; END IF;
  SELECT prosrc INTO src FROM pg_proc WHERE oid = 'app.gallring_purge(uuid, "RetentionDataType", integer)'::regprocedure;
  IF src NOT LIKE '%WHEN ''EXTERNAL_BOOKINGS'' THEN%' OR src NOT LIKE '%gallring_take(''ExternalBookings'', ''DELETE''%' THEN RAISE EXCEPTION 'lokal 444b: gallring_purge has no branch for the external bookings'; END IF;
END $$;
ROLLBACK;

-- 444c: a person who registered a series is removed. The series stays, with nobody as its registrar; the days they booked go with
-- them (the key from a booking to its booker is CASCADE, as every booking's), which is why the gateway refuses the removal of a
-- person whose series still runs; the person's other bookings of a resource go too, and a decision they made stays, unlinked.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-lokal-school');
  hall uuid := (SELECT id FROM "Rooms" WHERE "schoolId" = school AND name = 'Idrottshallen');
  gone uuid;
  decider uuid;
  rtype uuid; res uuid; series uuid; mine uuid; decided uuid;
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
BEGIN
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (school, 'lk-borta@example.invalid', 'Lokal', 'Borta', 'SCHOOL_ADMIN', gen_random_uuid(), true, now()) RETURNING id INTO gone;
  decider := (SELECT id FROM "Users" WHERE email = 'lk-t2@example.invalid');
  INSERT INTO "ResourceTypes" ("schoolId", name) VALUES (school, 'Borttagningens') RETURNING id INTO rtype;
  INSERT INTO "Resources" ("schoolId", "resourceTypeId", name, quantity) VALUES (school, rtype, 'Borttagningens resurs', 10) RETURNING id INTO res;
  INSERT INTO "ExternalBookings" ("schoolId", "roomId", organisation, "contactName", "contactEmail", weekdays, "startDate", "endDate", "startTime", "endTime", "registeredById")
  VALUES (school, hall, 'Registrerad av den borttagne', 'F', 'f@example.invalid', ARRAY[2]::smallint[], today + 300, today + 330, '18:00', '20:00', gone) RETURNING id INTO series;
  INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", "updatedAt", "externalBookingId")
  VALUES (school, hall, gone, 'Extern bokning', ((today + 305) + time '18:00')::timestamp AT TIME ZONE 'Europe/Stockholm', ((today + 305) + time '20:00')::timestamp AT TIME ZONE 'Europe/Stockholm', now(), series);
  INSERT INTO "ResourceBookings" ("schoolId", "resourceId", "bookedById", title, quantity, "startsAt", "endsAt")
  VALUES (school, res, gone, 'Den borttagnes', 1, now() + interval '300 days', now() + interval '300 days 1 hour') RETURNING id INTO mine;
  INSERT INTO "ResourceBookings" ("schoolId", "resourceId", "bookedById", title, quantity, status, "decidedById", "decidedAt", "startsAt", "endsAt")
  VALUES (school, res, decider, 'Beslutad av den borttagne', 1, 'APPROVED', gone, now(), now() + interval '301 days', now() + interval '301 days 1 hour') RETURNING id INTO decided;

  DELETE FROM "Users" WHERE id = gone;
  PERFORM pg_temp.k3_owner_expect('444c the series stays, with nobody as registrar',
    (SELECT concat_ws('|', count(*), count("registeredById")) FROM "ExternalBookings" WHERE id = series), '1|0');
  PERFORM pg_temp.k3_owner_expect('444c the days they booked went with them', (SELECT count(*)::text FROM "RoomBookings" WHERE "externalBookingId" = series), '0');
  PERFORM pg_temp.k3_owner_expect('444c their other bookings went too', (SELECT count(*)::text FROM "ResourceBookings" WHERE id = mine), '0');
  PERFORM pg_temp.k3_owner_expect('444c a decision they made stays, unlinked',
    (SELECT concat_ws('|', count(*), count("decidedById")) FROM "ResourceBookings" WHERE id = decided), '1|0');
END $$;
ROLLBACK;

-- 444d: the removal of a school takes everything of Lokal (the keys from the four tables to Schools are CASCADE), and a resource or
-- a room that has a series is not deleted from under it, nor a kind that has a resource (restrict), by anyone.
BEGIN;
DO $$
DECLARE
  school uuid;
  hall uuid;
  rtype uuid; res uuid; series uuid;
BEGIN
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('RLS Lokal tillfällig', 'rls-lokal-tillfallig', 'Europe/Stockholm', now()) RETURNING id INTO school;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (school, 'Tillfälliga hallen', now()) RETURNING id INTO hall;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (school, 'lk-tillf@example.invalid', 'Lokal', 'Tillfällig', 'SCHOOL_ADMIN', gen_random_uuid(), true, now());
  INSERT INTO "ResourceTypes" ("schoolId", name) VALUES (school, 'Slag') RETURNING id INTO rtype;
  INSERT INTO "Resources" ("schoolId", "resourceTypeId", name) VALUES (school, rtype, 'Resurs') RETURNING id INTO res;
  INSERT INTO "ExternalBookings" ("schoolId", "resourceId", "resourceQuantity", organisation, "contactName", "contactPhone", weekdays, "startDate", "endDate", "startTime", "endTime")
  VALUES (school, res, 1, 'Förening', 'G', '070', ARRAY[3]::smallint[], current_date + 10, current_date + 20, '18:00', '19:00') RETURNING id INTO series;
  BEGIN
    DELETE FROM "Resources" WHERE id = res;
    RAISE EXCEPTION 'lokal 444d: a resource that is let out was deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM "ResourceTypes" WHERE id = rtype;
    RAISE EXCEPTION 'lokal 444d: a kind with a resource was deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  DELETE FROM "Schools" WHERE id = school;
  PERFORM pg_temp.k3_owner_expect('444d nothing of the school is left',
    (SELECT concat_ws('/', (SELECT count(*) FROM "ResourceTypes" WHERE "schoolId" = school), (SELECT count(*) FROM "Resources" WHERE "schoolId" = school),
                      (SELECT count(*) FROM "ExternalBookings" WHERE "schoolId" = school), (SELECT count(*) FROM "ResourceBookings" WHERE "schoolId" = school))), '0/0/0/0');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Ledighetspolicy (K4, 20270205091000), the owner's side: sections 445o-449o. The checks a
-- policy cannot make (a table's own CHECKs and the gate, for a writer with no login), and
-- the job's pass, whose logic needs requests made in the past. Fixtures: rls-kvittens-school.
--
--   445o  what the tables hold whoever writes them
--   448o  the pass: one reminder, to a guardian who can still answer, two days after the
--         request; the mentors of a request a custody that ended made clear, once
--   449o  gone with the request and with the person
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.k4o_user(p_email text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM "Users" WHERE email = p_email || '@example.invalid'
$$;
CREATE FUNCTION pg_temp.k4o_refuses(p_sql text, p_state text, p_what text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  got text := 'none';
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    got := SQLSTATE;
  END;
  IF got IS DISTINCT FROM p_state THEN
    RAISE EXCEPTION 'ledighetspolicy: % should be refused with %, was %', p_what, p_state, got;
  END IF;
END $$;
-- A request made by `by`, `age` ago, from `from` days ahead for one day; the owner writes it, so nothing is stamped
-- and nothing is refused, and the trigger that asks the guardians reads the row as written.
CREATE FUNCTION pg_temp.k4o_request(p_pupil text, p_by text, p_age interval, p_from integer, p_consent boolean) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  req uuid := gen_random_uuid();
BEGIN
  INSERT INTO "LeaveRequests" (id, "schoolId", "studentId", "requestedById", "startDate", "endDate", reason, "consentRequired", "createdAt")
  VALUES (req, (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school'), pg_temp.k4o_user(p_pupil), pg_temp.k4o_user(p_by),
          current_date + p_from, current_date + p_from, 'Resa', p_consent, now() - p_age);
  RETURN req;
END $$;
-- Who has what, as text: the recipients' short names, sorted, of the notices of a type.
CREATE FUNCTION pg_temp.k4o_rows(p_rows text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  got text;
BEGIN
  EXECUTE p_rows INTO got;
  RETURN coalesce(got, '');
END $$;

-- 445o: what the tables hold whoever writes them.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  req uuid;
  other uuid;
BEGIN
  IF school IS NULL THEN RAISE EXCEPTION 'ledighetspolicy 445o: the fixtures did not run'; END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  req := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '0', 10, false);
  -- The contact is all three or none, whoever writes it: the CHECKs, not the trigger, which a writer with no login passes.
  PERFORM pg_temp.k4o_refuses(format($q$UPDATE "LeaveRequests" SET "contactName" = 'Farmor' WHERE id = %L$q$, req), 'LV409', 'a contact written on a request already filed');
  PERFORM pg_temp.k4o_refuses(format($q$INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason, "contactName")
    VALUES (%L, %L, %L, current_date, current_date, 'Resa', 'Farmor')$q$, school, pg_temp.k4o_user('kv-p1'), pg_temp.k4o_user('kv-g1')), '23514', 'a name alone, written with no trigger in the way');
  PERFORM pg_temp.k4o_refuses(format($q$INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason, "contactName", "contactPhone", "contactRelation")
    VALUES (%L, %L, %L, current_date, current_date, 'Resa', 'Farmor', '123', 'Farmor')$q$, school, pg_temp.k4o_user('kv-p1'), pg_temp.k4o_user('kv-g1')), '23514', 'a telephone number of three characters, written with no trigger in the way');
  -- A stopped request is a consent request whose no ended it, with no decider.
  PERFORM pg_temp.k4o_refuses(format($q$INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason, status)
    VALUES (%L, %L, %L, current_date, current_date, 'Resa', 'GUARDIAN_DECLINED')$q$, school, pg_temp.k4o_user('kv-p1'), pg_temp.k4o_user('kv-g1')), '23514', 'a stopped request the school never asked consent for');
  PERFORM pg_temp.k4o_refuses(format($q$INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason, status, "consentRequired", "decidedById")
    VALUES (%L, %L, %L, current_date, current_date, 'Resa', 'GUARDIAN_DECLINED', true, %L)$q$, school, pg_temp.k4o_user('kv-p1'), pg_temp.k4o_user('kv-g1'), pg_temp.k4o_user('kv-full')), '23514', 'a stopped request with a decider');
  -- The gate holds for the owner too: a stop needs a guardian's no, and a decision needs the consent.
  req := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '0', 10, true);
  PERFORM pg_temp.k4o_refuses(format($q$UPDATE "LeaveRequests" SET status = 'GUARDIAN_DECLINED', "decidedAt" = now() WHERE id = %L$q$, req), 'LV416', 'a stop with no no');
  PERFORM pg_temp.k4o_refuses(format($q$UPDATE "LeaveRequests" SET status = 'APPROVED', "decidedAt" = now() WHERE id = %L$q$, req), 'LV412', 'an approval before the consent');
  -- A rejection grants nothing and is not held back (the review of #292, MEDEL-1).
  other := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '0', 11, true);
  UPDATE "LeaveRequests" SET status = 'REJECTED', "decidedAt" = now() WHERE id = other;
  IF (SELECT status FROM "LeaveRequests" WHERE id = other) <> 'REJECTED' THEN RAISE EXCEPTION 'ledighetspolicy 445o: a request that waits for consent could not be rejected'; END IF;
  UPDATE "LeaveConsents" SET consented = false, "answeredAt" = now() WHERE "leaveRequestId" = req;
  IF NOT FOUND THEN RAISE EXCEPTION 'ledighetspolicy 445o: the trigger asked nobody for a request that needs consent'; END IF;
  -- A no is not a yes: the consent is not there, and the stop is now allowed.
  PERFORM pg_temp.k4o_refuses(format($q$UPDATE "LeaveRequests" SET status = 'APPROVED', "decidedAt" = now() WHERE id = %L$q$, req), 'LV412', 'an approval after a no');
  UPDATE "LeaveRequests" SET status = 'GUARDIAN_DECLINED', "decidedAt" = now() WHERE id = req;
  IF app.leave_consent_met_raw(req, school) THEN RAISE EXCEPTION 'ledighetspolicy 445o: a request a guardian refused has its consent'; END IF;
END $$;
ROLLBACK;

-- 448o: the pass.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  due uuid;
  early uuid;
  past uuid;
  answered uuid;
  gone uuid;
  rejected uuid;
  held uuid;
  clear uuid;
  rows_ text;
BEGIN
  IF school IS NULL THEN RAISE EXCEPTION 'ledighetspolicy 448o: the fixtures did not run'; END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  -- Three days old and G2 has not answered: due. One day old: not yet. The leave over: no point. G2 answered: nothing to ask.
  due := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '3 days', 10, true);
  early := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '1 day', 11, true);
  past := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '3 days', -5, true);
  answered := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '3 days', 12, true);
  UPDATE "LeaveConsents" SET consented = true, "answeredAt" = now() WHERE "leaveRequestId" = answered;
  -- A custody that has ended: the guardian of P3 is no longer linked, so nobody can be reminded.
  gone := pg_temp.k4o_request('kv-p3', 'kv-full', interval '3 days', 13, true);
  DELETE FROM "GuardianStudents" WHERE "guardianId" = pg_temp.k4o_user('kv-g3') AND "studentId" = pg_temp.k4o_user('kv-p3');
  -- A request rektor rejected while it waited is not reminded: the wait is over.
  rejected := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '3 days', 16, true);
  UPDATE "LeaveRequests" SET status = 'REJECTED', "decidedAt" = now() WHERE id = rejected;
  -- The pass is the delivery door's, which sets no claims. A login of any kind is not it, also one with no person row (the
  -- huvudman's reader, a municipal administrator): the guard asks the claims, not the person (the review of #292, LÅG-1).
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid())::text, true);
  IF (SELECT count(*) FROM app.leave_consent_pass()) <> 0 THEN RAISE EXCEPTION 'ledighetspolicy 448o: the pass answered a login with no person row'; END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  IF (SELECT count(*) FROM app.leave_consent_pass()) <> 0 THEN RAISE EXCEPTION 'ledighetspolicy 448o: the pass answered a login set the older way'; END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);

  IF (SELECT count(*) FROM "LeaveConsents" WHERE "leaveRequestId" IN (due, early, past, answered, gone)) <> 5 THEN
    RAISE EXCEPTION 'ledighetspolicy 448o: the trigger did not ask the guardians of the five requests';
  END IF;
  -- (Kept in a table first: a statement does not see the rows its own function wrote.)
  CREATE TEMP TABLE k4o_pass ON COMMIT DROP AS SELECT * FROM app.leave_consent_pass();
  SELECT string_agg(n.type::text || ' ' || split_part(u.email, '@', 1) || ' ' || (n.meta ->> 'leaveRequestId' = due::text)::text || ' ' || coalesce(split_part(p.email, '@', 1), '-'), ', ' ORDER BY u.email)
    INTO rows_
    FROM k4o_pass p
    JOIN "Notifications" n ON n.id = p."notificationId"
    JOIN "Users" u ON u.id = p."userId";
  IF rows_ IS DISTINCT FROM 'LEAVE_CONSENT_REMINDER kv-g2 true kv-g2' THEN
    RAISE EXCEPTION 'ledighetspolicy 448o: the first pass wrote %, not one reminder to G2 for the request that is due', rows_;
  END IF;
  IF (SELECT count(*) FROM "LeaveConsents" WHERE "remindedAt" IS NOT NULL) <> 1 THEN RAISE EXCEPTION 'ledighetspolicy 448o: the pass marked a guardian that was not reminded'; END IF;
  -- Once: a second pass writes nothing. The reminder says what the first notice does, and nothing of who applied.
  IF (SELECT count(*) FROM app.leave_consent_pass()) <> 0 THEN RAISE EXCEPTION 'ledighetspolicy 448o: the second pass reminded again'; END IF;
  IF (SELECT meta::text FROM "Notifications" WHERE type = 'LEAVE_CONSENT_REMINDER' AND "userId" = pg_temp.k4o_user('kv-g2')) LIKE '%' || pg_temp.k4o_user('kv-g1')::text || '%' THEN
    RAISE EXCEPTION 'ledighetspolicy 448o: the reminder says who applied';
  END IF;
  -- Two days is the line: a request 47 hours old waits, one 49 hours old is reminded.
  early := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '47 hours', 14, true);
  IF (SELECT count(*) FROM app.leave_consent_pass() p WHERE p.type = 'LEAVE_CONSENT_REMINDER') <> 0 THEN RAISE EXCEPTION 'ledighetspolicy 448o: a request of 47 hours was reminded'; END IF;
  early := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '49 hours', 15, true);
  IF (SELECT count(*) FROM app.leave_consent_pass() p WHERE p.type = 'LEAVE_CONSENT_REMINDER') <> 1 THEN RAISE EXCEPTION 'ledighetspolicy 448o: a request of 49 hours was not reminded'; END IF;
  -- A limit of none is a pass that does nothing.
  UPDATE "LeaveConsents" SET "remindedAt" = NULL WHERE "leaveRequestId" = due;
  IF (SELECT count(*) FROM app.leave_consent_pass(0)) <> 0 THEN RAISE EXCEPTION 'ledighetspolicy 448o: a pass with a limit of none wrote a reminder'; END IF;
  -- A decided request is not reminded: the guardian's no ended it.
  UPDATE "LeaveConsents" SET consented = false, "answeredAt" = now() WHERE "leaveRequestId" = due;
  UPDATE "LeaveRequests" SET status = 'GUARDIAN_DECLINED', "decidedAt" = now() WHERE id = due;
  UPDATE "LeaveConsents" SET consented = NULL, "answeredAt" = NULL WHERE "leaveRequestId" = due;
  IF (SELECT count(*) FROM app.leave_consent_pass()) <> 0 THEN RAISE EXCEPTION 'ledighetspolicy 448o: a request that has ended was reminded'; END IF;

  -- THE MENTORS. A request a custody that ended made clear is told to the mentor who decides it, once. Rektor delegates five days;
  -- M1 mentors KV7A, where P1 is, and M2 KV7B, where P3 and P5 are.
  INSERT INTO "LeaveDelegationDecisions" ("schoolId", "mentorMaxSchoolDays") VALUES (school, 5);
  held := pg_temp.k4o_request('kv-p1', 'kv-full', interval '0', 30, true);
  clear := pg_temp.k4o_request('kv-p5', 'kv-full', interval '0', 31, true);
  -- A pupil nobody can answer for has the consent at the filing, so the filing's own trigger tells the mentor.
  IF (SELECT count(*) FROM "LeaveRequestNotices" WHERE "leaveRequestId" = clear AND "userId" = pg_temp.k4o_user('kv-m2')) <> 1 THEN
    RAISE EXCEPTION 'ledighetspolicy 448o: the mentor of a pupil nobody answers for is not told at the filing';
  END IF;
  SELECT string_agg(split_part(u.email, '@', 1) || ' ' || (p.meta ->> 'leaveRequestId')::uuid::text, ', ' ORDER BY p.meta ->> 'leaveRequestId')
    INTO rows_
    FROM app.leave_consent_pass() p JOIN "Users" u ON u.id = p."userId" WHERE p.type = 'LEAVE_REQUESTED';
  IF rows_ IS NOT NULL AND rows_ LIKE '%' || held::text || '%' THEN RAISE EXCEPTION 'ledighetspolicy 448o: the pass told a mentor of a request that waits: %', rows_; END IF;
  IF (SELECT count(*) FROM "LeaveRequestNotices" WHERE "leaveRequestId" = held) <> 0 THEN RAISE EXCEPTION 'ledighetspolicy 448o: a mentor is marked told of a request that waits'; END IF;
  -- The guardian left: the request is clear, and the next pass tells the mentor, once.
  DELETE FROM "GuardianStudents" WHERE "guardianId" = pg_temp.k4o_user('kv-g1') AND "studentId" = pg_temp.k4o_user('kv-p1');
  DELETE FROM "GuardianStudents" WHERE "guardianId" = pg_temp.k4o_user('kv-g2') AND "studentId" = pg_temp.k4o_user('kv-p1');
  SELECT string_agg(split_part(u.email, '@', 1), ', ') INTO rows_
    FROM app.leave_consent_pass() p JOIN "Users" u ON u.id = p."userId" WHERE p.type = 'LEAVE_REQUESTED' AND p.meta ->> 'leaveRequestId' = held::text;
  IF rows_ IS DISTINCT FROM 'kv-m1' THEN RAISE EXCEPTION 'ledighetspolicy 448o: the pass told % of the released request, not M1', rows_; END IF;
  IF (SELECT count(*) FROM app.leave_consent_pass() p WHERE p.type = 'LEAVE_REQUESTED' AND p.meta ->> 'leaveRequestId' = held::text) <> 0 THEN
    RAISE EXCEPTION 'ledighetspolicy 448o: the pass told the mentor twice';
  END IF;
  IF (SELECT count(*) FROM "LeaveRequestNotices" WHERE "leaveRequestId" = held AND "userId" = pg_temp.k4o_user('kv-m1')) <> 1 THEN RAISE EXCEPTION 'ledighetspolicy 448o: the mentor is not marked told'; END IF;
  -- The answer of the last guardian tells the mentor in its own transaction, so the pass has nothing left for it.
  IF (SELECT count(*) FROM "Notifications" WHERE type = 'LEAVE_REQUESTED' AND meta ->> 'leaveRequestId' = held::text) <> 1 THEN RAISE EXCEPTION 'ledighetspolicy 448o: not exactly one notice for the mentor'; END IF;
END $$;
ROLLBACK;

-- 449o: gone with the request and with the person.
BEGIN;
DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  a uuid;
  b uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  a := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '0', 10, true);
  b := pg_temp.k4o_request('kv-p1', 'kv-g1', interval '0', 11, true);
  -- The request goes (gallring deletes a request whole): its answers go with it, the other request's do not.
  DELETE FROM "LeaveRequests" WHERE id = a;
  IF EXISTS (SELECT 1 FROM "LeaveConsents" WHERE "leaveRequestId" = a) THEN RAISE EXCEPTION 'ledighetspolicy 449o: the answers outlived their request'; END IF;
  IF (SELECT count(*) FROM "LeaveConsents" WHERE "leaveRequestId" = b) <> 1 THEN RAISE EXCEPTION 'ledighetspolicy 449o: the other request lost its answers'; END IF;
  -- The guardian goes: the row about them goes, the request stays, and holds nothing up for want of them.
  DELETE FROM "Users" WHERE id = pg_temp.k4o_user('kv-g2');
  IF EXISTS (SELECT 1 FROM "LeaveConsents" WHERE "leaveRequestId" = b) THEN RAISE EXCEPTION 'ledighetspolicy 449o: the answers outlived the guardian'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "LeaveRequests" WHERE id = b) THEN RAISE EXCEPTION 'ledighetspolicy 449o: the request went with the guardian who was asked'; END IF;
  IF NOT app.leave_consent_met_raw(b, school) THEN RAISE EXCEPTION 'ledighetspolicy 449o: a request nobody is left to answer has no consent'; END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 474o: the row lock the two functions take on the post (20270208090000, the owner's side of section 474).
--
-- ONE WRITER OF A POST AT A TIME: the immediate function and the deferred function each take the post's row FOR NO KEY
-- UPDATE (not FOR UPDATE: the placement's own key holds KEY SHARE on the same row and the two do not conflict) before
-- they read the rows, and the deferred one before it asks whether the post has any förläggning at all, because a share's
-- DELETE holds no lock on its post and a förläggning another transaction committed meanwhile would be missing from an
-- unlocked read. A section that rolls back has no second connection to wait for the lock, so it is read where it lands:
-- xmax of the post's row, which is this transaction's id once the transaction has locked the row and zero while nothing has.
-- That reading is only clean if nothing else in the transaction locked the row, and the foreign keys do (a KEY SHARE on
-- the post for every row that names it), so the owner plants the rows with session_replication_role = replica (no
-- key checks, no triggers: the rows are as a writer's COMMIT left them) and sets it back to origin before the statement
-- under test. Owner-only, as every block of this file (the role is a superuser in the suite's database). The lock's mode
-- is read with pgrowlocks where the database has it (the extension is created inside the transaction and goes with it):
-- "For No Key Update", never "For Update", which the placement's key would wait for.
--   post P1  two rows (nobody's, the post shares nothing): one row DELETEd, which only the immediate function sees;
--   post P2  a share and a row: the share DELETEd, which only the deferred function sees, when the rules are asked for;
--   post P3  a share and no row at all: the deferred function takes the lock before it finds that there is nothing to fit.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  school constant uuid := gen_random_uuid();
  room constant uuid := gen_random_uuid();
  teacher constant uuid := gen_random_uuid();
  other constant uuid := gen_random_uuid();
  p1 constant uuid := gen_random_uuid();
  p2 constant uuid := gen_random_uuid();
  p3 constant uuid := gen_random_uuid();
  mine constant xid := pg_current_xact_id()::xid;
  modes text;
  have_rowlocks boolean := EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pgrowlocks');
BEGIN
  IF have_rowlocks THEN
    EXECUTE 'CREATE EXTENSION IF NOT EXISTS pgrowlocks';
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "TeachingRequirements" (id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
  SELECT x, school, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), teacher, 3, 60, now() FROM unnest(ARRAY[p1, p2, p3]) x;
  INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt")
  SELECT school, x, other, 1, 60, now() FROM unnest(ARRAY[p2, p3]) x;
  INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", recurrence, "teacherId", "updatedAt")
  VALUES (school, p1, 1, '08:00', 60, room, 'ALL_WEEKS', NULL, now()), (school, p1, 2, '08:00', 60, room, 'ALL_WEEKS', NULL, now()),
         (school, p2, 1, '08:00', 60, room, 'ALL_WEEKS', NULL, now());
  PERFORM set_config('session_replication_role', 'origin', true);
  IF current_setting('session_replication_role') <> 'origin' THEN RAISE EXCEPTION 'delade 474o: the role did not go back to origin'; END IF;

  -- Nothing has locked any of the three yet.
  IF (SELECT count(*) FROM "TeachingRequirements" WHERE id IN (p1, p2, p3) AND xmax::text = '0') <> 3 THEN
    RAISE EXCEPTION 'delade 474o: planting with the keys off left a lock on a post (the reading below would prove nothing)';
  END IF;

  -- The immediate function: a row of P1 removed, and only P1 is locked.
  DELETE FROM "TeachingRequirementPlacements" WHERE "requirementId" = p1 AND "dayOfWeek" = 2;
  IF (SELECT xmax FROM "TeachingRequirements" WHERE id = p1) IS DISTINCT FROM mine THEN
    RAISE EXCEPTION 'delade 474o: the immediate function did not lock the post it judged (xmax %, this transaction %)', (SELECT xmax FROM "TeachingRequirements" WHERE id = p1), mine;
  END IF;
  IF (SELECT count(*) FROM "TeachingRequirements" WHERE id IN (p2, p3) AND xmax::text = '0') <> 2 THEN
    RAISE EXCEPTION 'delade 474o: the immediate function locked a post it was not asked about';
  END IF;

  -- The deferred function: a share's DELETE holds no lock on its post by itself, and the rules asked for take it.
  DELETE FROM "TeachingRequirementShares" WHERE "requirementId" = p2;
  IF (SELECT xmax::text FROM "TeachingRequirements" WHERE id = p2) <> '0' THEN
    RAISE EXCEPTION 'delade 474o: a share''s DELETE locked its post by itself, before the rules were asked for';
  END IF;
  SET CONSTRAINTS "TeachingRequirementShares_placement_teachers_fit" IMMEDIATE;
  IF (SELECT xmax FROM "TeachingRequirements" WHERE id = p2) IS DISTINCT FROM mine THEN
    RAISE EXCEPTION 'delade 474o: the deferred function did not lock the post it judged (xmax %, this transaction %)', (SELECT xmax FROM "TeachingRequirements" WHERE id = p2), mine;
  END IF;
  -- A post with no förläggning at all: the lock comes before the question of whether there is anything to fit.
  IF (SELECT xmax::text FROM "TeachingRequirements" WHERE id = p3) <> '0' THEN
    RAISE EXCEPTION 'delade 474o: P3 was locked before its share was removed';
  END IF;
  SET CONSTRAINTS "TeachingRequirementShares_placement_teachers_fit" DEFERRED;
  DELETE FROM "TeachingRequirementShares" WHERE "requirementId" = p3;
  SET CONSTRAINTS "TeachingRequirementShares_placement_teachers_fit" IMMEDIATE;
  IF (SELECT xmax FROM "TeachingRequirements" WHERE id = p3) IS DISTINCT FROM mine THEN
    RAISE EXCEPTION 'delade 474o: the deferred function did not lock a post with no förläggning before finding that there is nothing to fit';
  END IF;

  -- The mode, where pgrowlocks is available: FOR NO KEY UPDATE on all three.
  IF have_rowlocks THEN
    SELECT string_agg(DISTINCT m, ',') INTO modes
      FROM pgrowlocks('"TeachingRequirements"') r, unnest(r.modes) m WHERE r.locker = mine::text::xid;
    IF modes IS DISTINCT FROM 'For No Key Update' THEN
      RAISE EXCEPTION 'delade 474o: the post rows are locked in mode "%", not "For No Key Update" (FOR UPDATE would wait for the placements'' own key)', modes;
    END IF;
  END IF;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 474o (second part): a removal is judged for its teacher's pairs of its length, and for nothing else.
--
-- A row removed can break nothing but the pairing of its own teacher's rows of its own length, and must not be refused for another
-- row that did not fit before it (a state the owner can leave, or an older writer: the rows below are planted with the keys and
-- triggers off, as a COMMIT left them). A section that goes through the API's role cannot show it: every state it makes is judged
-- as a whole by the events of the statements that made it. Three posts, each with a row that does not fit and one that is removed:
--   P4  a post that shares nothing, a row naming a teacher (TEACHER) and a row naming nobody, which is removed;
--   P5  a post of A's lessons of 60 and 40 and Z's of 60, A's lone odd row of 60 (not a pair) and A's row of 40, which is removed.
-- Each removal passes the rules asked for. (The immediate function judges a removal for the pairs of the removed row's length across
-- the whole post, as 20270207090000 does, so a row of the same length that does not pair is its refusal and not this one's; the
-- removal the deferred function alone refuses, A's odd row and B's even row together, is section 471's.)
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  school constant uuid := gen_random_uuid();
  room constant uuid := gen_random_uuid();
  a constant uuid := gen_random_uuid();
  z constant uuid := gen_random_uuid();
  p4 constant uuid := gen_random_uuid();
  p5 constant uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "TeachingRequirements" (id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "lessonLengths", "updatedAt") VALUES
    (p4, school, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), a, 3, 60, '{}', now()),
    (p5, school, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), a, 3, 60, '{60,60,40}', now());
  INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt") VALUES (school, p5, z, 1, 60, now());
  INSERT INTO "TeachingRequirementPlacements" (id, "schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", recurrence, "teacherId", "updatedAt") VALUES
    ('00000000-0000-4000-8000-0000000d4041', school, p4, 1, '08:00', 60, room, 'ALL_WEEKS', z, now()),
    ('00000000-0000-4000-8000-0000000d4042', school, p4, 2, '08:00', 60, room, 'ALL_WEEKS', NULL, now()),
    ('00000000-0000-4000-8000-0000000d4051', school, p5, 1, '08:00', 60, room, 'ODD_WEEKS', a, now()),
    ('00000000-0000-4000-8000-0000000d4052', school, p5, 2, '08:00', 40, room, 'ALL_WEEKS', a, now());
  PERFORM set_config('session_replication_role', 'origin', true);

  -- The rows that do not fit are judged when a row of theirs is written; a removal of another row is not refused for them.
  -- P4's removed row names nobody and P5's is a row of 40: neither is a half of anything.
  DELETE FROM "TeachingRequirementPlacements" WHERE id = '00000000-0000-4000-8000-0000000d4042';
  SET CONSTRAINTS "TeachingRequirementPlacements_teachers_fit" IMMEDIATE;
  SET CONSTRAINTS "TeachingRequirementPlacements_teachers_fit" DEFERRED;
  DELETE FROM "TeachingRequirementPlacements" WHERE id = '00000000-0000-4000-8000-0000000d4052';
  SET CONSTRAINTS "TeachingRequirementPlacements_teachers_fit" IMMEDIATE;
  SET CONSTRAINTS "TeachingRequirementPlacements_teachers_fit" DEFERRED;
  IF (SELECT count(*) FROM "TeachingRequirementPlacements" WHERE "requirementId" IN (p4, p5)) <> 2 THEN
    RAISE EXCEPTION 'delade 474o: the removals did not leave the two rows that do not fit';
  END IF;
END $$;
ROLLBACK;

-- ===========================================================================
-- Sections 475, 476, 477 and 479: a class's meal holds weeks (20270209090000).
--
-- LunchSittings and PublishedLunchSittings carry "startDate" and "endDate" (a Monday and a Sunday, NULL for the läsår's
-- own bound), and a class has at most one meal on a date: an EXCLUDE constraint in place of each unique key. Run as the
-- owner, with the foreign keys off where a section plants rows of its own (session_replication_role = replica does not
-- turn off a CHECK or an exclusion constraint, which is what these ask); 479 plants a school of its own with the keys on.
-- Section 478 in rls-policies.sql is the same tables through the API's role.
--
-- Recorded when the migration was written, not asserted (a later rewrite of a policy must not trip a catalogue check):
-- md5 of the policies' lines (name:cmd:qual|with_check, one per policy, in name order, COLLATE "C"; prod-fore.sql has the query) was 27f3fa162033c9f0984a0e5916c16f13 on
-- LunchSittings and 3373900a51afa39bdfefdc1ac3c8580e on PublishedLunchSittings before the migration and after it.
-- Migration sha256: see the PR.
-- ===========================================================================

CREATE FUNCTION pg_temp.mt_tick() RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('mt.checks', (coalesce(nullif(current_setting('mt.checks', true), ''), '0')::integer + 1)::text, true);
$f$;
CREATE FUNCTION pg_temp.mt_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.mt_tick();
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'mt %: got\n%\nwanted\n%', p_label, p_got, p_want USING ERRCODE = 'P0001';
  END IF;
END $f$;
CREATE FUNCTION pg_temp.mt_true(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.mt_tick();
  IF p_cond IS NOT TRUE THEN
    RAISE EXCEPTION 'mt %: not true', p_label USING ERRCODE = 'P0001';
  END IF;
END $f$;
-- The statements in order, taken back whatever the answer: 'ok', or the SQLSTATE and the constraint that refused.
CREATE FUNCTION pg_temp.mt_try(VARIADIC p_stmts text[]) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  st text; con text; s text;
BEGIN
  BEGIN
    FOREACH s IN ARRAY p_stmts LOOP EXECUTE s; END LOOP;
    RAISE EXCEPTION 'taken back' USING ERRCODE = 'MT999';
  EXCEPTION
    WHEN SQLSTATE 'MT999' THEN RETURN 'ok';
    WHEN OTHERS THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, con = CONSTRAINT_NAME;
  END;
  RETURN st || coalesce(' ' || nullif(con, ''), '');
END $f$;
CREATE FUNCTION pg_temp.mt_case(p_label text, p_want text, VARIADIC p_stmts text[]) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.mt_expect(p_label, pg_temp.mt_try(VARIADIC p_stmts), p_want);
$f$;
-- A live meal of the plant's: class, weekday, the weeks (NULL for the läsår's bound) and, apart, the year.
CREATE FUNCTION pg_temp.mt_sit(p_group uuid, p_day integer, p_from text, p_to text, p_year uuid DEFAULT '00000000-0000-4000-8000-0000000e0001') RETURNS text LANGUAGE sql AS $f$
  SELECT format($q$INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate", "updatedAt")
                   VALUES ('00000000-0000-4000-8000-0000000e0000', %L, %L, %s, '11:00', '11:30', %L, %L, now())$q$, p_year, p_group, p_day, p_from, p_to)
$f$;
-- A published meal, in the publication p_pub.
CREATE FUNCTION pg_temp.mt_pub(p_pub uuid, p_group uuid, p_day integer, p_from text, p_to text) RETURNS text LANGUAGE sql AS $f$
  SELECT format($q$INSERT INTO "PublishedLunchSittings" ("schoolId", "publicationId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate")
                   VALUES ('00000000-0000-4000-8000-0000000e0000', %L, '00000000-0000-4000-8000-0000000e0001', %L, %s, '11:00', '11:30', %L, %L)$q$, p_pub, p_group, p_day, p_from, p_to)
$f$;

-- ---------------------------------------------------------------------------
-- Section 475: the catalogue as 20270209090000 wrote it.
-- Nothing is planted. The two columns (a date, nullable, no default), the three CHECKs of the weeks, the EXCLUDE constraint
-- and what is gone with it (the unique key, the unique index), the keys and the policies and the grants as they were, and
-- that no policy reads a date: a row's weeks decide nothing about who sees it.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  t text;
  tbl regclass;
  col text;
  got text;
  r text;
  ck text;
BEGIN
  FOREACH t IN ARRAY ARRAY['LunchSittings', 'PublishedLunchSittings'] LOOP
    tbl := format('public.%I', t)::regclass;
    FOREACH col IN ARRAY ARRAY['startDate', 'endDate'] LOOP
      SELECT format('%s %s %s', format_type(a.atttypid, a.atttypmod), CASE WHEN a.attnotnull THEN 'NN' ELSE 'N' END, coalesce(pg_get_expr(d.adbin, d.adrelid), '-'))
        INTO got FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE a.attrelid = tbl AND a.attname = col AND NOT a.attisdropped;
      PERFORM pg_temp.mt_expect(format('475 %s.%s', t, col), got, 'date N -');
    END LOOP;

    -- The three CHECKs, one fact each, validated.
    FOREACH ck IN ARRAY ARRAY['weeks_are_ordered', 'weeks_start_on_a_monday', 'weeks_end_on_a_sunday'] LOOP
      PERFORM pg_temp.mt_expect(format('475 %s_%s', t, ck),
        (SELECT format('%s %s', c.contype, CASE WHEN c.convalidated THEN 'validated' ELSE 'NOT VALID' END) FROM pg_constraint c WHERE c.conrelid = tbl AND c.conname = t || '_' || ck),
        'c validated');
    END LOOP;
    -- The clock's own CHECKs are untouched (the new names are not theirs).
    PERFORM pg_temp.mt_true('475 ' || t || ' keeps its clock check',
      EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = tbl AND c.contype = 'c'
                 AND c.conname = CASE t WHEN 'LunchSittings' THEN 'LunchSittings_window_is_ordered' ELSE 'PublishedLunchSittings_times_are_ordered' END));

    -- The EXCLUDE constraint: a class has one meal on a date. Its scope is the year (the live table) or the publication (the snapshot).
    SELECT pg_get_constraintdef(c.oid) INTO got FROM pg_constraint c WHERE c.conrelid = tbl AND c.conname = t || '_one_meal_at_a_time' AND c.contype = 'x';
    PERFORM pg_temp.mt_expect('475 ' || t || ' one meal at a time', got,
      format('EXCLUDE USING gist ("%s" WITH =, "studentGroupId" WITH =, "dayOfWeek" WITH =, daterange("startDate", "endDate", ''[]''::text) WITH &&)',
             CASE t WHEN 'LunchSittings' THEN 'academicYearId' ELSE 'publicationId' END));
    SELECT format('%s %s %s', i.indisunique::text, i.indisvalid::text, i.indisready::text)
      INTO got FROM pg_constraint c JOIN pg_index i ON i.indexrelid = c.conindid WHERE c.conrelid = tbl AND c.conname = t || '_one_meal_at_a_time';
    PERFORM pg_temp.mt_expect('475 ' || t || ' the constraint''s index is whole', got, 'false true true');

    -- What is gone: the key that said one row per class and weekday, in either form. Nothing unique is left but the id.
    PERFORM pg_temp.mt_expect('475 ' || t || ' has no unique constraint but its key',
      (SELECT coalesce(string_agg(c.conname, ',' ORDER BY c.conname COLLATE "C"), '-') FROM pg_constraint c WHERE c.conrelid = tbl AND c.contype = 'u'), '-');
    PERFORM pg_temp.mt_expect('475 ' || t || ' has no unique index but its key',
      (SELECT coalesce(string_agg(i.indexrelid::regclass::text, ',' ORDER BY i.indexrelid::regclass::text COLLATE "C"), '-') FROM pg_index i WHERE i.indrelid = tbl AND i.indisunique AND NOT i.indisprimary), '-');

    -- RLS is on, and no policy of the table names a date.
    PERFORM pg_temp.mt_true('475 ' || t || ' has row security on', (SELECT relrowsecurity FROM pg_class WHERE oid = tbl));
    PERFORM pg_temp.mt_expect('475 ' || t || ' no policy reads a date',
      (SELECT count(*) FROM pg_policy WHERE polrelid = tbl AND (coalesce(pg_get_expr(polqual, polrelid), '') || coalesce(pg_get_expr(polwithcheck, polrelid), '')) ~ '(startDate|endDate)')::text, '0');
  END LOOP;

  -- The policies as they were (names and commands), and the keys.
  PERFORM pg_temp.mt_expect('475 LunchSittings policies',
    (SELECT string_agg(polname || ':' || polcmd::text, ',' ORDER BY polname COLLATE "C") FROM pg_policy WHERE polrelid = '"LunchSittings"'::regclass),
    'lunch_sittings_admin_delete:d,lunch_sittings_admin_insert:a,lunch_sittings_admin_select:r,lunch_sittings_admin_update:w,lunch_sittings_guardian_select:r,lunch_sittings_staff_select:r,lunch_sittings_student_select:r');
  PERFORM pg_temp.mt_expect('475 PublishedLunchSittings policies',
    (SELECT string_agg(polname || ':' || polcmd::text, ',' ORDER BY polname COLLATE "C") FROM pg_policy WHERE polrelid = '"PublishedLunchSittings"'::regclass),
    'published_lunch_sittings_admin_insert:a,published_lunch_sittings_admin_select:r');
  PERFORM pg_temp.mt_expect('475 LunchSittings keys',
    (SELECT string_agg(c.conname || ':' || c.confdeltype::text || c.confupdtype::text, ',' ORDER BY c.conname COLLATE "C") FROM pg_constraint c WHERE c.conrelid = '"LunchSittings"'::regclass AND c.contype = 'f'),
    'LunchSittings_academicYearId_schoolId_fkey:cc,LunchSittings_schoolId_fkey:cc,LunchSittings_studentGroupId_schoolId_fkey:cc');
  PERFORM pg_temp.mt_expect('475 PublishedLunchSittings keys',
    (SELECT string_agg(c.conname || ':' || c.confdeltype::text || c.confupdtype::text, ',' ORDER BY c.conname COLLATE "C") FROM pg_constraint c WHERE c.conrelid = '"PublishedLunchSittings"'::regclass AND c.contype = 'f'),
    'PublishedLunchSittings_publicationId_academicYearId_schoolId_fk:cc,PublishedLunchSittings_schoolId_fkey:cc');

  -- The grants, per role, as they were: the live table is the admin's to write, the snapshot is append-only, the service key reads.
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_authenticated'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);
    SELECT coalesce(string_agg(p, ',' ORDER BY p COLLATE "C"), '-') INTO got
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p WHERE has_table_privilege(r, 'public."LunchSittings"', p);
    PERFORM pg_temp.mt_expect('475 ' || r || ' on LunchSittings', got,
      CASE r WHEN 'anon' THEN '-' WHEN 'service_role' THEN 'SELECT' ELSE 'DELETE,INSERT,SELECT,UPDATE' END);
    SELECT coalesce(string_agg(p, ',' ORDER BY p COLLATE "C"), '-') INTO got
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p WHERE has_table_privilege(r, 'public."PublishedLunchSittings"', p);
    PERFORM pg_temp.mt_expect('475 ' || r || ' on PublishedLunchSittings', got,
      CASE r WHEN 'anon' THEN '-' WHEN 'service_role' THEN 'SELECT' ELSE 'INSERT,SELECT' END);
    -- Postgres 17 only (the privilege does not exist on 16): nobody holds MAINTAIN on either.
    IF current_setting('server_version_num')::integer >= 170000 THEN
      PERFORM pg_temp.mt_true('475 ' || r || ' holds no MAINTAIN on the meals',
        NOT has_table_privilege(r, 'public."LunchSittings"', 'MAINTAIN') AND NOT has_table_privilege(r, 'public."PublishedLunchSittings"', 'MAINTAIN'));
    END IF;
  END LOOP;
  RAISE NOTICE 'mt 475: % checks', current_setting('mt.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 476: a class has one meal on a date (LunchSittings).
-- Planted with the keys off (replica): the school, the year and the classes are not rows. The answers are SQLSTATE and the
-- constraint's own name, each case taken back. Years: the läsår 2026-08-17 .. 2027-06-11 reads in weeks.
--   23P01 LunchSittings_one_meal_at_a_time     two meals of one class, weekday and year that hold a day together
--   23514 LunchSittings_weeks_start_on_a_monday / _end_on_a_sunday / _are_ordered   the window is whole weeks
-- ---------------------------------------------------------------------------

BEGIN;
SELECT set_config('session_replication_role', 'replica', true);
DO $$
DECLARE
  ga constant uuid := '00000000-0000-4000-8000-0000000e0011';
  gb constant uuid := '00000000-0000-4000-8000-0000000e0012';
  other_year constant uuid := '00000000-0000-4000-8000-0000000e0002';
  clash constant text := '23P01 LunchSittings_one_meal_at_a_time';
  n integer;
  d date;
BEGIN
  -- The whole läsår is the one meal, as the unique key said.
  PERFORM pg_temp.mt_case('476 a meal with no dates', 'ok', pg_temp.mt_sit(ga, 1, NULL, NULL));
  PERFORM pg_temp.mt_case('476 two meals with no dates', clash, pg_temp.mt_sit(ga, 1, NULL, NULL), pg_temp.mt_sit(ga, 1, NULL, NULL));
  PERFORM pg_temp.mt_case('476 a meal of some weeks beside the whole läsår', clash, pg_temp.mt_sit(ga, 1, NULL, NULL), pg_temp.mt_sit(ga, 1, '2026-08-17', '2026-08-23'));
  PERFORM pg_temp.mt_case('476 the whole läsår beside a meal of some weeks', clash, pg_temp.mt_sit(ga, 1, '2026-08-17', '2026-08-23'), pg_temp.mt_sit(ga, 1, NULL, NULL));
  PERFORM pg_temp.mt_case('476 a meal that runs to the läsår''s end beside one that runs from its start, and they meet', clash,
    pg_temp.mt_sit(ga, 1, NULL, '2026-12-20'), pg_temp.mt_sit(ga, 1, '2026-12-14', NULL));

  -- Two parts of the year do not meet, whether or not a bound is the läsår's.
  PERFORM pg_temp.mt_case('476 the autumn and the spring', 'ok', pg_temp.mt_sit(ga, 1, NULL, '2026-12-20'), pg_temp.mt_sit(ga, 1, '2027-01-11', NULL));
  PERFORM pg_temp.mt_case('476 the autumn and the very next Monday', 'ok', pg_temp.mt_sit(ga, 1, NULL, '2026-12-20'), pg_temp.mt_sit(ga, 1, '2026-12-21', NULL));
  PERFORM pg_temp.mt_case('476 the autumn and its own last week again', clash, pg_temp.mt_sit(ga, 1, NULL, '2026-12-20'), pg_temp.mt_sit(ga, 1, '2026-12-14', '2026-12-20'));
  PERFORM pg_temp.mt_case('476 a week that two meals share', clash, pg_temp.mt_sit(ga, 1, '2026-08-17', '2026-12-20'), pg_temp.mt_sit(ga, 1, '2026-12-14', '2027-01-17'));
  PERFORM pg_temp.mt_case('476 one week twice', clash, pg_temp.mt_sit(ga, 1, '2026-10-05', '2026-10-11'), pg_temp.mt_sit(ga, 1, '2026-10-05', '2026-10-11'));
  PERFORM pg_temp.mt_case('476 two weeks in a row', 'ok', pg_temp.mt_sit(ga, 1, '2026-10-05', '2026-10-11'), pg_temp.mt_sit(ga, 1, '2026-10-12', '2026-10-18'));
  PERFORM pg_temp.mt_case('476 a gap of a week between two meals is no meal there, and no conflict', 'ok',
    pg_temp.mt_sit(ga, 1, '2026-10-05', '2026-10-11'), pg_temp.mt_sit(ga, 1, '2026-10-19', '2026-10-25'));

  -- Another class, another weekday, another year hold their own meal.
  PERFORM pg_temp.mt_case('476 another class', 'ok', pg_temp.mt_sit(ga, 1, NULL, NULL), pg_temp.mt_sit(gb, 1, NULL, NULL));
  PERFORM pg_temp.mt_case('476 another weekday', 'ok', pg_temp.mt_sit(ga, 1, NULL, NULL), pg_temp.mt_sit(ga, 2, NULL, NULL));
  PERFORM pg_temp.mt_case('476 another läsår', 'ok', pg_temp.mt_sit(ga, 1, NULL, NULL), pg_temp.mt_sit(ga, 1, NULL, NULL, other_year));

  -- A whole läsår in single weeks: 53 rows of one class and weekday, every one its own Monday to Sunday.
  FOR n IN 0..52 LOOP
    d := date '2026-08-17' + 7 * n;
    INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate", "updatedAt")
    VALUES ('00000000-0000-4000-8000-0000000e0000', '00000000-0000-4000-8000-0000000e0001', gb, 3, '11:00', '11:30', d, d + 6, now());
  END LOOP;
  PERFORM pg_temp.mt_expect('476 53 weeks of one class and weekday', (SELECT count(*) FROM "LunchSittings" WHERE "studentGroupId" = gb AND "dayOfWeek" = 3)::text, '53');
  PERFORM pg_temp.mt_case('476 and a whole läsår over them is refused', clash, pg_temp.mt_sit(gb, 3, NULL, NULL));
  PERFORM pg_temp.mt_case('476 as is any single day of them', clash, pg_temp.mt_sit(gb, 3, '2027-03-01', '2027-03-07'));

  -- The window is whole weeks.
  PERFORM pg_temp.mt_case('476 a Monday to a Sunday', 'ok', pg_temp.mt_sit(ga, 1, '2026-08-17', '2026-08-23'));
  PERFORM pg_temp.mt_case('476 a window that starts on a Tuesday', '23514 LunchSittings_weeks_start_on_a_monday', pg_temp.mt_sit(ga, 1, '2026-08-18', '2026-08-23'));
  PERFORM pg_temp.mt_case('476 a window that starts on a Sunday (the läsår''s Saturday start is NULL, not a date)', '23514 LunchSittings_weeks_start_on_a_monday', pg_temp.mt_sit(ga, 1, '2026-08-16', '2026-08-23'));
  PERFORM pg_temp.mt_case('476 a window that ends on a Saturday', '23514 LunchSittings_weeks_end_on_a_sunday', pg_temp.mt_sit(ga, 1, '2026-08-17', '2026-08-22'));
  PERFORM pg_temp.mt_case('476 a window that ends on a Monday', '23514 LunchSittings_weeks_end_on_a_sunday', pg_temp.mt_sit(ga, 1, NULL, '2026-08-24'));
  PERFORM pg_temp.mt_case('476 a window that ends before it starts', '23514 LunchSittings_weeks_are_ordered', pg_temp.mt_sit(ga, 1, '2026-08-24', '2026-08-23'));
  PERFORM pg_temp.mt_case('476 one bound alone: a Monday', 'ok', pg_temp.mt_sit(ga, 1, '2026-08-24', NULL));
  PERFORM pg_temp.mt_case('476 one bound alone: a Sunday', 'ok', pg_temp.mt_sit(ga, 1, NULL, '2026-08-23'));

  -- A row moved into a conflict is refused too, by its UPDATE.
  PERFORM pg_temp.mt_case('476 an update that makes the autumn reach the spring', clash,
    pg_temp.mt_sit(ga, 1, NULL, '2026-12-20'), pg_temp.mt_sit(ga, 1, '2027-01-11', NULL),
    $q$UPDATE "LunchSittings" SET "endDate" = '2027-01-17' WHERE "studentGroupId" = '00000000-0000-4000-8000-0000000e0011' AND "endDate" = '2026-12-20'$q$);
  PERFORM pg_temp.mt_case('476 an update that moves a meal to the weekday another holds', clash,
    pg_temp.mt_sit(ga, 1, NULL, NULL), pg_temp.mt_sit(ga, 2, NULL, NULL),
    $q$UPDATE "LunchSittings" SET "dayOfWeek" = 2 WHERE "studentGroupId" = '00000000-0000-4000-8000-0000000e0011' AND "dayOfWeek" = 1$q$);
  PERFORM pg_temp.mt_case('476 an update of the time alone is no conflict', 'ok',
    pg_temp.mt_sit(ga, 1, NULL, '2026-12-20'), pg_temp.mt_sit(ga, 1, '2027-01-11', NULL),
    $q$UPDATE "LunchSittings" SET "startTime" = '11:30', "endTime" = '12:00'$q$);

  -- What the table said before still holds.
  PERFORM pg_temp.mt_case('476 a weekday 8', '23514 LunchSittings_day_is_iso',
    $q$INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ('00000000-0000-4000-8000-0000000e0000', '00000000-0000-4000-8000-0000000e0001', '00000000-0000-4000-8000-0000000e0011', 8, '11:00', '11:30', now())$q$);
  PERFORM pg_temp.mt_case('476 a meal that ends before it starts', '23514 LunchSittings_window_is_ordered',
    $q$INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ('00000000-0000-4000-8000-0000000e0000', '00000000-0000-4000-8000-0000000e0001', '00000000-0000-4000-8000-0000000e0011', 1, '11:30', '11:00', now())$q$);
  RAISE NOTICE 'mt 476: % checks', current_setting('mt.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 477: the snapshot's meals (PublishedLunchSittings): the same, per publication.
-- A publication's meals of one class and weekday hold different weeks or are refused; another publication's are its own.
-- The snapshot stays append-only: nothing here is an UPDATE or a DELETE for the API's role (section 478 asks it).
-- ---------------------------------------------------------------------------

BEGIN;
SELECT set_config('session_replication_role', 'replica', true);
DO $$
DECLARE
  ga constant uuid := '00000000-0000-4000-8000-0000000e0011';
  p1 constant uuid := '00000000-0000-4000-8000-0000000e0021';
  p2 constant uuid := '00000000-0000-4000-8000-0000000e0022';
  clash constant text := '23P01 PublishedLunchSittings_one_meal_at_a_time';
BEGIN
  PERFORM pg_temp.mt_case('477 a meal with no dates', 'ok', pg_temp.mt_pub(p1, ga, 1, NULL, NULL));
  PERFORM pg_temp.mt_case('477 two meals with no dates', clash, pg_temp.mt_pub(p1, ga, 1, NULL, NULL), pg_temp.mt_pub(p1, ga, 1, NULL, NULL));
  PERFORM pg_temp.mt_case('477 a meal of some weeks beside the whole läsår', clash, pg_temp.mt_pub(p1, ga, 1, NULL, NULL), pg_temp.mt_pub(p1, ga, 1, '2026-08-17', '2026-08-23'));
  PERFORM pg_temp.mt_case('477 the autumn and the spring', 'ok', pg_temp.mt_pub(p1, ga, 1, NULL, '2026-12-20'), pg_temp.mt_pub(p1, ga, 1, '2027-01-11', NULL));
  PERFORM pg_temp.mt_case('477 two meals that share a week', clash, pg_temp.mt_pub(p1, ga, 1, '2026-08-17', '2026-12-20'), pg_temp.mt_pub(p1, ga, 1, '2026-12-14', '2027-01-17'));
  PERFORM pg_temp.mt_case('477 another publication has its own', 'ok', pg_temp.mt_pub(p1, ga, 1, NULL, NULL), pg_temp.mt_pub(p2, ga, 1, NULL, NULL));
  PERFORM pg_temp.mt_case('477 another weekday', 'ok', pg_temp.mt_pub(p1, ga, 1, NULL, NULL), pg_temp.mt_pub(p1, ga, 2, NULL, NULL));
  PERFORM pg_temp.mt_case('477 a window that starts on a Tuesday', '23514 PublishedLunchSittings_weeks_start_on_a_monday', pg_temp.mt_pub(p1, ga, 1, '2026-08-18', '2026-08-23'));
  PERFORM pg_temp.mt_case('477 a window that ends on a Saturday', '23514 PublishedLunchSittings_weeks_end_on_a_sunday', pg_temp.mt_pub(p1, ga, 1, '2026-08-17', '2026-08-22'));
  PERFORM pg_temp.mt_case('477 a window that ends before it starts', '23514 PublishedLunchSittings_weeks_are_ordered', pg_temp.mt_pub(p1, ga, 1, '2026-08-24', '2026-08-23'));
  PERFORM pg_temp.mt_case('477 a weekday 8', '23514 PublishedLunchSittings_day_is_a_weekday',
    $q$INSERT INTO "PublishedLunchSittings" ("schoolId", "publicationId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime")
       VALUES ('00000000-0000-4000-8000-0000000e0000', '00000000-0000-4000-8000-0000000e0021', '00000000-0000-4000-8000-0000000e0001', '00000000-0000-4000-8000-0000000e0011', 8, '11:00', '11:30')$q$);
  RAISE NOTICE 'mt 477: % checks', current_setting('mt.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 479: the keys, with real rows. A school of its own (the keys on): a meal goes with its class, with its läsår, with its
-- school, and a published meal with its publication, dated or not; a class cannot be given a meal in another school's name.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  s uuid; s2 uuid; y uuid; y2 uuid; ga uuid; gb uuid; pub uuid;
  got text;
BEGIN
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('MT 479', 'mt-479-a', 'Europe/Stockholm', now()) RETURNING id INTO s;
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('MT 479 annan', 'mt-479-b', 'Europe/Stockholm', now()) RETURNING id INTO s2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (s, 'MT', '2026-08-15', '2027-06-11', true, now()) RETURNING id INTO y;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (s2, 'MT', '2026-08-15', '2027-06-11', true, now()) RETURNING id INTO y2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y, 'A', 7, now()) RETURNING id INTO ga;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, y, 'B', 7, now()) RETURNING id INTO gb;
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo", "lessonCount")
  VALUES (s, y, 'BASELINE', 'PUBLISHED', 'DRAFT', '2026-08-15', '2027-06-11', 0) RETURNING id INTO pub;

  INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate", "updatedAt") VALUES
    (s, y, ga, 1, '11:00', '11:30', NULL, '2026-12-20', now()),
    (s, y, ga, 1, '11:30', '12:00', '2027-01-11', NULL, now()),
    (s, y, gb, 1, '11:00', '11:30', NULL, NULL, now());
  INSERT INTO "PublishedLunchSittings" ("schoolId", "publicationId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate") VALUES
    (s, pub, y, ga, 1, '11:00', '11:30', NULL, '2026-12-20'),
    (s, pub, y, ga, 1, '11:30', '12:00', '2027-01-11', NULL);

  -- A class of the school's, and a year of another school's, cannot be named by a meal of this school.
  PERFORM pg_temp.mt_case('479 a meal for a year of another school', '23503 LunchSittings_academicYearId_schoolId_fkey',
    format($q$INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES (%L, %L, %L, 2, '11:00', '11:30', now())$q$, s, y2, ga));
  PERFORM pg_temp.mt_case('479 a meal for a class of another school', '23503 LunchSittings_studentGroupId_schoolId_fkey',
    format($q$INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES (%L, %L, %L, 2, '11:00', '11:30', now())$q$, s2, y2, ga));

  -- A class that goes takes its meals, both of them.
  DELETE FROM "StudentGroups" WHERE id = ga;
  PERFORM pg_temp.mt_expect('479 the meals of a class that is removed', (SELECT count(*) FROM "LunchSittings" WHERE "studentGroupId" = ga)::text, '0');
  PERFORM pg_temp.mt_expect('479 and the other class''s stay', (SELECT count(*) FROM "LunchSittings" WHERE "studentGroupId" = gb)::text, '1');
  -- The snapshot has no key to the class (a reader drops a meal whose class is gone): its meals stay until the publication goes.
  PERFORM pg_temp.mt_expect('479 a published meal has no key to the class', (SELECT count(*) FROM "PublishedLunchSittings" WHERE "publicationId" = pub)::text, '2');
  -- A publication that goes takes its meals.
  DELETE FROM "TimetablePublications" WHERE id = pub;
  PERFORM pg_temp.mt_expect('479 the meals of a publication that is removed', (SELECT count(*) FROM "PublishedLunchSittings" WHERE "academicYearId" = y)::text, '0');
  -- A läsår that goes takes the rest, and a school its years.
  DELETE FROM "AcademicYears" WHERE id = y;
  PERFORM pg_temp.mt_expect('479 the meals of a läsår that is removed', (SELECT count(*) FROM "LunchSittings" WHERE "academicYearId" = y)::text, '0');
  RAISE NOTICE 'mt 479: % checks', current_setting('mt.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- En avaktiverad person minns sina perioder (20270210090000), the owner's side of sections 480-484 (rls-policies.sql). The sections
-- there go through the API's role and the trigger; these look at the whole of what the fixtures and the sections before them have left,
-- run the migration's own statement for what it carried over, and remove a school. (392o above is the function D6 reads the periods
-- through.)
--
--   480o  the whole database: every inactive person has exactly one open period and nobody else has one
--   481o  what the migration carried over, as its own INSERT writes it: an open period from each inactive person's date, none for a person
--         who is active, and one recorded no earlier than its start even where a stamp is ahead of the clock
--   482o  a school removed takes the periods of its people (and the person's key does not follow a school id)
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.avo_expect(p_label text, p_got text, p_expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION E'avaktivering %:\n   got      %\n   expected %', p_label, coalesce(p_got, '<null>'), p_expected;
  END IF;
END $$;

-- 480o: the invariant the trigger keeps and Users_deactivations_are_kept's own comment states. A person planted by the fixtures with the
-- triggers off would break it, so this is also what tells a fixture that forgot the period. Offenders are named by e-mail.
DO $$
DECLARE
  offenders text;
BEGIN
  SELECT string_agg(u.email || ' (' || CASE WHEN u."isActive" THEN 'active with ' ELSE 'inactive with ' END || n || ' open)', ', ' ORDER BY u.email COLLATE "C")
    INTO offenders
    FROM "Users" u
    CROSS JOIN LATERAL (SELECT count(*) AS n FROM "UserDeactivations" d WHERE d."userId" = u.id AND d."endsAt" IS NULL) c
   WHERE n <> CASE WHEN u."isActive" THEN 0 ELSE 1 END;
  PERFORM pg_temp.avo_expect('480o every inactive person has exactly one open period, nobody active has one', offenders, NULL);
  PERFORM pg_temp.avo_expect('480o no period names a person of another school than its own',
    (SELECT count(*)::text FROM "UserDeactivations" d JOIN "Users" u ON u.id = d."userId" WHERE u."schoolId" <> d."schoolId"), '0');
  PERFORM pg_temp.avo_expect('480o and there are periods to have looked at', (SELECT (count(*) > 0)::text FROM "UserDeactivations"), 'true');
END $$;

-- 481o: what the migration carried over. Its INSERT, verbatim (src/users/user-deactivations-migration.spec.ts holds the two texts equal),
-- run over the school's own people with the table emptied: an open period from each inactive person's date, recorded no earlier than it
-- starts (a stamp the clock has not reached would otherwise break the CHECK and the whole migration), and none for an active person.
BEGIN;
DO $$
DECLARE
  ahead uuid;
  old_one uuid;
  active_one uuid;
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  SELECT id INTO active_one FROM "Users" WHERE "isActive" AND role = 'TEACHER' ORDER BY id LIMIT 1;
  SELECT id INTO old_one FROM "Users" WHERE NOT "isActive" ORDER BY id LIMIT 1;
  SELECT id INTO ahead FROM "Users" WHERE NOT "isActive" AND id <> old_one ORDER BY id LIMIT 1;
  UPDATE "Users" SET "deactivatedAt" = '2024-05-02 09:00+02' WHERE id = old_one;
  UPDATE "Users" SET "deactivatedAt" = clock_timestamp() + interval '2 days' WHERE id = ahead;
  DELETE FROM "UserDeactivations";

  INSERT INTO "UserDeactivations" ("schoolId", "userId", "startsAt", "recordedAt")
  SELECT u."schoolId", u."id", u."deactivatedAt", greatest(clock_timestamp(), u."deactivatedAt")
    FROM "Users" u
   WHERE NOT u."isActive" AND u."deactivatedAt" IS NOT NULL;

  PERFORM pg_temp.avo_expect('481o one open period for each inactive person, none for anybody else',
    (SELECT count(*)::text FROM "UserDeactivations" WHERE "endsAt" IS NULL), (SELECT count(*)::text FROM "Users" WHERE NOT "isActive"));
  PERFORM pg_temp.avo_expect('481o nothing for an active person', (SELECT count(*)::text FROM "UserDeactivations" WHERE "userId" = active_one), '0');
  PERFORM pg_temp.avo_expect('481o every period starts at its person''s own date',
    (SELECT count(*)::text FROM "UserDeactivations" d JOIN "Users" u ON u.id = d."userId" WHERE d."startsAt" IS DISTINCT FROM u."deactivatedAt"), '0');
  PERFORM pg_temp.avo_expect('481o the old one starts when it did', (SELECT "startsAt"::text FROM "UserDeactivations" WHERE "userId" = old_one), ('2024-05-02 09:00+02'::timestamptz)::text);
  PERFORM pg_temp.avo_expect('481o one whose date is ahead of the clock is recorded at that date and not before it',
    (SELECT ("recordedAt" >= "startsAt")::text FROM "UserDeactivations" WHERE "userId" = ahead), 'true');
  PERFORM pg_temp.avo_expect('481o and it is not changed by the CHECKs', (SELECT count(*)::text FROM "UserDeactivations" WHERE "startsAt" > "recordedAt"), '0');
END $$;
ROLLBACK;

-- 482o: a school removed takes the periods of its people. Built with the triggers on, as a school really is: the teacher is made
-- inactive, active and inactive again (three rows' worth of history, two periods), and the school goes.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.d6o_school('av-gone', 1, 0);
  t uuid;
BEGIN
  SELECT id INTO t FROM "Users" WHERE "schoolId" = s AND email = 'd6o-av-gone-t@example.invalid';
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE "Users" SET "isActive" = false WHERE id = t;
  UPDATE "Users" SET "isActive" = true WHERE id = t;
  UPDATE "Users" SET "isActive" = false WHERE id = t;
  PERFORM pg_temp.avo_expect('482o the school''s teacher has two periods, the second open',
    (SELECT string_agg(CASE WHEN "endsAt" IS NULL THEN 'open' ELSE 'closed' END, ',' ORDER BY "startsAt", id) FROM "UserDeactivations" WHERE "userId" = t), 'closed,open');
  DELETE FROM "Schools" WHERE id = s;
  PERFORM pg_temp.avo_expect('482o the school is gone with its periods', (SELECT count(*)::text FROM "UserDeactivations" WHERE "schoolId" = s OR "userId" = t), '0');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Sections 490o and 492o on the owner's side: Users.teaches (20270212090000).
--
-- 490o: the CHECK on its own. Through the API's role the CHECK is unreachable: the profile trigger zeroes the mark on a row
-- that cannot carry it, so no statement reaches the constraint (section 491). The owner turns the triggers off for the
-- statement (session_replication_role = replica; CHECKs still hold) and asks the constraint alone: the mark is admitted on
-- an administrator of each of the four profiles that write and on nobody else, a läsare and a teacher, a pupil and a
-- guardian included, whether the row is inserted, marked, given the profile or given the role. Then the triggers are on again
-- and the owner, who decides nothing and is no person, is held to the post as everybody is (TE409, TE410) and to the zeroing.
--
-- 492o: a school's deletion, in both orders its cascade can take. Users and TeacherEmployments both reference Schools, and
-- which of them the cascade reaches first is the order their foreign keys were made in, which a restored dump does not keep.
-- A marked person's last post is deleted in the statement that deletes the school, with the person still there: the delete
-- is not refused, because the school it would ask for is gone. The second order is made here by making Users' key to Schools
-- again (DDL, rolled back). A person's own deletion takes their posts; a year's deletion that takes the last post is refused.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pg_temp.tlo_try(stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n bigint; cn text;
BEGIN
  EXECUTE stmt;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN 'ok ' || n;
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS cn = CONSTRAINT_NAME;
  RETURN SQLSTATE || CASE WHEN coalesce(cn, '') <> '' THEN ':' || cn ELSE '' END;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.tlo_expect(label text, got text, want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION 'tl %: got %, wanted %', label, coalesce(got, '(null)'), want;
  END IF;
END $f$;

-- A school with a year and one person of each kind; the people are returned by email in the school's own list.
CREATE OR REPLACE FUNCTION pg_temp.tlo_school(tag text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE s uuid; yr uuid;
BEGIN
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('tl ' || tag, 'tl-' || tag, now()) RETURNING id INTO s;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s, 'tl ' || tag || ' 2030/31', '2030-08-15', '2031-06-15', true, now()) RETURNING id INTO yr;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "updatedAt")
  SELECT s, tag || '-' || lower(p) || '@example.invalid', 'Tl', p, 'SCHOOL_ADMIN', p::"AdminProfile", gen_random_uuid(), now()
    FROM unnest(ARRAY['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION', 'LASARE']) p;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt")
  SELECT s, tag || '-' || lower(r) || '@example.invalid', 'Tl', r, r::"UserRole", gen_random_uuid(), now()
    FROM unnest(ARRAY['TEACHER', 'STUDENT', 'GUARDIAN']) r;
  RETURN s;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.tlo_user(s uuid, tag text, who text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM "Users" WHERE "schoolId" = s AND email = tag || '-' || lower(who) || '@example.invalid'
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tlo_post(s uuid, u uuid, yr uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tlo_try(format($q$INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt")
                                   VALUES (%L, %L, %L, 50, now())$q$, s, u, yr))
$f$;

BEGIN;
DO $$
DECLARE
  tag constant text := '490o';
  s uuid := pg_temp.tlo_school(tag);
  who text;
  u uuid;
  yr uuid;
BEGIN
  yr := (SELECT id FROM "AcademicYears" WHERE "schoolId" = s);

  -- 490o-a. The CHECK alone, through each kind of row (the triggers are off for the statement).
  PERFORM set_config('session_replication_role', 'replica', true);
  FOREACH who IN ARRAY ARRAY['FULL', 'REKTOR', 'SCHEMALAGGARE', 'EXPEDITION'] LOOP
    PERFORM pg_temp.tlo_expect('490o-a the mark on ' || who,
      pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, pg_temp.tlo_user(s, tag, who))), 'ok 1');
  END LOOP;
  FOREACH who IN ARRAY ARRAY['LASARE', 'TEACHER', 'STUDENT', 'GUARDIAN'] LOOP
    PERFORM pg_temp.tlo_expect('490o-a the mark on ' || who,
      pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, pg_temp.tlo_user(s, tag, who))),
      '23514:Users_teaches_is_a_teaching_administrators');
  END LOOP;
  -- A marked administrator given the profile of a läsare, and the role of a teacher, in a statement of its own.
  u := pg_temp.tlo_user(s, tag, 'FULL');
  PERFORM pg_temp.tlo_expect('490o-a a marked full administratör made a läsare',
    pg_temp.tlo_try(format($q$UPDATE "Users" SET "adminProfile" = 'LASARE' WHERE id = %L$q$, u)), '23514:Users_teaches_is_a_teaching_administrators');
  PERFORM pg_temp.tlo_expect('490o-a a marked full administratör made a teacher',
    pg_temp.tlo_try(format($q$UPDATE "Users" SET role = 'TEACHER', "adminProfile" = NULL WHERE id = %L$q$, u)), '23514:Users_teaches_is_a_teaching_administrators');
  PERFORM pg_temp.tlo_expect('490o-a made another profile that writes: still marked',
    pg_temp.tlo_try(format($q$UPDATE "Users" SET "adminProfile" = 'EXPEDITION' WHERE id = %L$q$, u)), 'ok 1');
  -- Rows written marked.
  PERFORM pg_temp.tlo_expect('490o-a a teacher inserted marked', pg_temp.tlo_try(format($q$INSERT INTO "Users"
      ("schoolId", email, "firstName", "lastName", role, teaches, "authId", "updatedAt")
      VALUES (%L, 'tl-490o-ny-larare@example.invalid', 'Tl', 'Ny', 'TEACHER', true, gen_random_uuid(), now())$q$, s)),
    '23514:Users_teaches_is_a_teaching_administrators');
  PERFORM pg_temp.tlo_expect('490o-a a läsare inserted marked', pg_temp.tlo_try(format($q$INSERT INTO "Users"
      ("schoolId", email, "firstName", "lastName", role, "adminProfile", teaches, "authId", "updatedAt")
      VALUES (%L, 'tl-490o-ny-lasare@example.invalid', 'Tl', 'Ny', 'SCHOOL_ADMIN', 'LASARE', true, gen_random_uuid(), now())$q$, s)),
    '23514:Users_teaches_is_a_teaching_administrators');
  PERFORM pg_temp.tlo_expect('490o-a an administratör of a profile that writes inserted marked', pg_temp.tlo_try(format($q$INSERT INTO "Users"
      ("schoolId", email, "firstName", "lastName", role, "adminProfile", teaches, "authId", "updatedAt")
      VALUES (%L, 'tl-490o-ny-admin@example.invalid', 'Tl', 'Ny', 'SCHOOL_ADMIN', 'REKTOR', true, gen_random_uuid(), now())$q$, s)), 'ok 1');
  PERFORM set_config('session_replication_role', 'origin', true);

  -- 490o-b. The triggers on, the owner no person: the zeroing and the post bind the owner as they bind everybody.
  UPDATE "Users" SET teaches = false WHERE "schoolId" = s;
  PERFORM pg_temp.tlo_expect('490o-b the owner marks a teacher: zeroed',
    pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, pg_temp.tlo_user(s, tag, 'TEACHER'))), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b ...and not marked', (SELECT teaches::text FROM "Users" WHERE id = pg_temp.tlo_user(s, tag, 'TEACHER')), 'false');
  PERFORM pg_temp.tlo_expect('490o-b the owner marks a läsare: zeroed',
    pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, pg_temp.tlo_user(s, tag, 'LASARE'))), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b ...and not marked', (SELECT teaches::text FROM "Users" WHERE id = pg_temp.tlo_user(s, tag, 'LASARE')), 'false');
  u := pg_temp.tlo_user(s, tag, 'REKTOR');
  PERFORM pg_temp.tlo_expect('490o-b the owner marks an administratör without a post: TE409',
    pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, u)), 'TE409');
  PERFORM pg_temp.tlo_expect('490o-b a post', pg_temp.tlo_post(s, u, yr), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b marked', pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, u)), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b the last post stays', pg_temp.tlo_try(format($q$DELETE FROM "TeacherEmployments" WHERE "userId" = %L$q$, u)), 'TE410');
  -- Two posts in two years: one goes.
  PERFORM pg_temp.tlo_expect('490o-b a second year', pg_temp.tlo_try(format($q$INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
      VALUES (%L, 'tl 490o 2031/32', '2031-08-15', '2032-06-15', false, now())$q$, s)), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b a post in it', pg_temp.tlo_post(s, u, (SELECT id FROM "AcademicYears" WHERE "schoolId" = s AND NOT "isActive")), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b the year''s post goes', pg_temp.tlo_try(format($q$DELETE FROM "TeacherEmployments" WHERE "userId" = %L AND "academicYearId" = %L$q$, u, yr)), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b the last year cannot be deleted', pg_temp.tlo_try(format($q$DELETE FROM "AcademicYears" WHERE "schoolId" = %L AND NOT "isActive"$q$, s)), 'TE410');
  -- A mark that stands is not asked for a post again: a write that names it as it is is not refused for its sake, even for a
  -- person whose post the owner took away with the triggers off (the one way to be marked without one).
  PERFORM set_config('session_replication_role', 'replica', true);
  PERFORM pg_temp.tlo_expect('490o-b the owner removes the last post with the triggers off', pg_temp.tlo_try(format($q$DELETE FROM "TeacherEmployments" WHERE "userId" = %L$q$, u)), 'ok 1');
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.tlo_expect('490o-b the mark written as it is is not asked for a post', pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, u)), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b a mark that is new is', pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = false WHERE id = %L$q$, u)), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b ...and cannot come back without a post', pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, u)), 'TE409');
  PERFORM pg_temp.tlo_expect('490o-b a post again', pg_temp.tlo_post(s, u, yr), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b and the mark', pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, u)), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b the mark off', pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = false WHERE id = %L$q$, u)), 'ok 1');
  PERFORM pg_temp.tlo_expect('490o-b and the year goes', pg_temp.tlo_try(format($q$DELETE FROM "AcademicYears" WHERE "schoolId" = %L AND NOT "isActive"$q$, s)), 'ok 1');
END $$;
ROLLBACK;

-- 492o: a school with a marked person and two posts, deleted, in the cascade order its keys happen to have and in the other.
BEGIN;
DO $$
DECLARE
  tag text;
  s uuid;
  u uuid;
  yr uuid;
  yr2 uuid;
  step int;
  r record;
BEGIN
  FOR step IN 1..2 LOOP
    tag := '492o' || step;
    IF step = 2 THEN
      -- Users' key to Schools made again, so its cascade trigger is the newest.
      ALTER TABLE "Users" DROP CONSTRAINT "Users_schoolId_fkey";
      ALTER TABLE "Users" ADD CONSTRAINT "Users_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    -- PostgreSQL fires the two cascade triggers in the order of their NAMES, compared byte by byte ("RI_ConstraintTrigger_a_<oid>"). That
    -- is the order they were made in only while both oids have the same number of digits: a counter that passes 99999 -> 100000 between
    -- them puts the newer one first ("100000" < "99999"), and a key made again would then fire BEFORE the older one, not after it.
    -- So the order a step means is made by name, in both steps, and the counter has no say in it: Users' trigger first in step 1,
    -- TeacherEmployments' first in step 2 (the names are the step's own, so none is taken twice).
    FOR r IN SELECT t.tgname, k.conname = 'Users_schoolId_fkey' AS is_users
               FROM pg_trigger t JOIN pg_constraint k ON k.oid = t.tgconstraint
              WHERE t.tgrelid = '"Schools"'::regclass AND t.tgisinternal AND t.tgtype & 8 = 8 AND k.confdeltype = 'c'
                AND k.conname IN ('Users_schoolId_fkey', 'TeacherEmployments_schoolId_fkey')
    LOOP
      EXECUTE format('ALTER TRIGGER %I ON "Schools" RENAME TO %I', r.tgname,
                     'RI_ConstraintTrigger_a_492o' || step || '_' || CASE WHEN r.is_users = (step = 1) THEN 1 ELSE 2 END);
    END LOOP;
    s := pg_temp.tlo_school(tag);
    yr := (SELECT id FROM "AcademicYears" WHERE "schoolId" = s);
    INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
    VALUES (s, 'tl ' || tag || ' 2031/32', '2031-08-15', '2032-06-15', false, now()) RETURNING id INTO yr2;
    u := pg_temp.tlo_user(s, tag, 'FULL');
    PERFORM pg_temp.tlo_expect('492o a post ' || step, pg_temp.tlo_post(s, u, yr), 'ok 1');
    PERFORM pg_temp.tlo_expect('492o a second post ' || step, pg_temp.tlo_post(s, u, yr2), 'ok 1');
    PERFORM pg_temp.tlo_expect('492o marked ' || step, pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, u)), 'ok 1');
    -- The same person with only their last post: the school still goes.
    PERFORM pg_temp.tlo_expect('492o the first post goes ' || step, pg_temp.tlo_try(format($q$DELETE FROM "TeacherEmployments" WHERE "userId" = %L AND "academicYearId" = %L$q$, u, yr)), 'ok 1');
    PERFORM pg_temp.tlo_expect('492o the cascade order is the one this step means',
      (SELECT string_agg(c.relname, ' < ' ORDER BY t.tgname COLLATE "C")
         FROM pg_trigger t JOIN pg_constraint k ON k.oid = t.tgconstraint JOIN pg_class c ON c.oid = k.conrelid
        WHERE t.tgrelid = '"Schools"'::regclass AND t.tgisinternal AND t.tgtype & 8 = 8 AND k.confdeltype = 'c'
          AND k.conname IN ('Users_schoolId_fkey', 'TeacherEmployments_schoolId_fkey')),
      CASE step WHEN 1 THEN 'Users < TeacherEmployments' ELSE 'TeacherEmployments < Users' END);
    PERFORM pg_temp.tlo_expect('492o the school is deleted with its marked person and their last post ' || step,
      pg_temp.tlo_try(format($q$DELETE FROM "Schools" WHERE id = %L$q$, s)), 'ok 1');
    PERFORM pg_temp.tlo_expect('492o nothing of it is left ' || step,
      (SELECT count(*)::text FROM "Users" WHERE "schoolId" = s) || '/' || (SELECT count(*)::text FROM "TeacherEmployments" WHERE "schoolId" = s), '0/0');
  END LOOP;

  -- A person's own deletion, as the owner: the posts follow, the person is not asked for them.
  tag := '492o3';
  s := pg_temp.tlo_school(tag);
  yr := (SELECT id FROM "AcademicYears" WHERE "schoolId" = s);
  u := pg_temp.tlo_user(s, tag, 'SCHEMALAGGARE');
  PERFORM pg_temp.tlo_expect('492o a post for a person to be deleted', pg_temp.tlo_post(s, u, yr), 'ok 1');
  PERFORM pg_temp.tlo_expect('492o marked', pg_temp.tlo_try(format($q$UPDATE "Users" SET teaches = true WHERE id = %L$q$, u)), 'ok 1');
  PERFORM pg_temp.tlo_expect('492o the person is deleted', pg_temp.tlo_try(format($q$DELETE FROM "Users" WHERE id = %L$q$, u)), 'ok 1');
  PERFORM pg_temp.tlo_expect('492o and their post with them', (SELECT count(*)::text FROM "TeacherEmployments" WHERE "schoolId" = s), '0');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 505o on the owner's side: the teacher's own arms, over EVERY row (20270216090000, the owner's side of 505-509).
--
-- rls-policies.sql meets only the rows the API's role may see. Here every USING and WITH CHECK of the 16 converted arms is evaluated,
-- as their owner and with a person's claims, over every row of its table in the database, every school's, and what it admits is
-- compared with an independent statement of whose a row is (the person's own absence, post, duty, working-time rules,
-- unavailability, the attendance of a lesson they stand on, the note of a lesson they stand on with a post for its läsår):
--   * a marked administrator (the full administratör and the expedition, who also owns a cover decision) is admitted by every arm
--     for some row, and admitted for no row that is not theirs, in any school;
--   * the same two people not marked are admitted by none, and a teacher (the control) by the same arms as before, theirs alone.
-- The independent statement of the note's rule is the migration's, written again from the other side: a lesson of the person's
-- (a row of CalendarLessonTeachers that is not the substitute's, or a cover decision that names them as the absent teacher) whose
-- group's läsår has a post of theirs.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pg_temp.tao_expect(label text, got text, want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION 'ta %: got %, wanted %', label, coalesce(got, '(null)'), want;
  END IF;
END $f$;

BEGIN;
DO $$
DECLARE
  s uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-armar-school');
  who int;
  mk text;
  me uuid;
  pol record;
  ex text;
  which text;
  n bigint;
  foreign_n bigint;
  mine text;
  admitted jsonb := '{}';
  key text;
  arms constant text[] := ARRAY[
    'attendance_teacher_insert', 'attendance_teacher_update', 'availability_teacher_modify',
    'lesson_substitute_notes_teacher_delete', 'lesson_substitute_notes_teacher_insert', 'lesson_substitute_notes_teacher_select', 'lesson_substitute_notes_teacher_update',
    'teacher_absence_covers_own_select', 'teacher_absences_own_insert', 'teacher_absences_own_select', 'teacher_absences_own_update',
    'teacher_duties_teacher_own_select', 'teacher_employment_logs_teacher_own_select', 'teacher_employment_periods_teacher_own_select',
    'teacher_employments_teacher_own_select', 'teacher_work_rules_teacher_own'];
  evaluated int := 0;
BEGIN
  IF s IS NULL THEN RAISE EXCEPTION 'ta 505o: rls-armar-school is missing; fixtures did not run'; END IF;
  -- The owner marks the two (each has a post, from the fixtures) and, for the unmarked pass, does not.
  FOREACH mk IN ARRAY ARRAY['unmarked', 'marked', 'teacher'] LOOP
    IF mk = 'marked' THEN
      PERFORM set_config('request.jwt.claims', '', true);   -- the owner, no person: the writer the guard of the mark lets through
      UPDATE "Users" SET teaches = true WHERE "schoolId" = s AND "authId" IN ('00000000-0000-4000-8000-000000005002', '00000000-0000-4000-8000-000000005004');
      PERFORM pg_temp.tao_expect('505o the two are marked', (SELECT count(*)::text FROM "Users" WHERE "schoolId" = s AND teaches), '2');
    END IF;
    FOREACH who IN ARRAY (CASE WHEN mk = 'teacher' THEN ARRAY[5010] ELSE ARRAY[5002, 5004] END) LOOP
      me := (SELECT id FROM "Users" WHERE "schoolId" = s AND "authId" = ('00000000-0000-4000-8000-00000000' || lpad(who::text, 4, '0'))::uuid);
      PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-00000000' || lpad(who::text, 4, '0'))::text, true);
      FOR pol IN
        SELECT p.tablename::text AS tbl, p.policyname::text AS pol, p.qual, p.with_check FROM pg_policies p
         WHERE p.schemaname = 'public' AND p.policyname = ANY (arms) ORDER BY p.tablename, p.policyname
      LOOP
        mine := CASE pol.tbl
          WHEN 'AttendanceRecords' THEN format($q$EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = "AttendanceRecords"."calendarLessonId" AND t."teacherId" = %L)$q$, me)
          WHEN 'AvailabilityConstraints' THEN format($q$("userId" = %L AND "resourceType" = 'TEACHER')$q$, me)
          WHEN 'TeacherAbsenceCovers' THEN format($q$"absentTeacherId" = %L$q$, me)
          WHEN 'LessonSubstituteNotes' THEN format($q$EXISTS (
              SELECT 1 FROM "CalendarLessons" l
                JOIN "StudentGroups" g ON g."id" = l."studentGroupId" AND g."schoolId" = l."schoolId"
               WHERE l."id" = "LessonSubstituteNotes"."calendarLessonId" AND l."schoolId" = "LessonSubstituteNotes"."schoolId"
                 AND (EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = l."id" AND t."teacherId" = %1$L AND t."role" <> 'SUBSTITUTE')
                      OR EXISTS (SELECT 1 FROM "TeacherAbsenceCovers" c WHERE c."calendarLessonId" = l."id" AND c."absentTeacherId" = %1$L))
                 AND (%2$L = 'teacher' OR EXISTS (SELECT 1 FROM "TeacherEmployments" e WHERE e."userId" = %1$L AND e."academicYearId" = g."academicYearId")))$q$, me, mk)
          ELSE format($q$"userId" = %L$q$, me)
        END;
        FOREACH which IN ARRAY ARRAY['using', 'check'] LOOP
          ex := CASE which WHEN 'using' THEN pol.qual ELSE pol.with_check END;
          CONTINUE WHEN ex IS NULL;
          EXECUTE format('SELECT count(*) FROM %I WHERE (%s)', pol.tbl, ex) INTO n;
          EXECUTE format('SELECT count(*) FROM %I WHERE (%s) AND NOT (%s)', pol.tbl, ex, mine) INTO foreign_n;
          evaluated := evaluated + 1;
          key := who || '/' || mk || '/' || pol.tbl || '.' || pol.pol || '/' || which;
          IF mk = 'unmarked' AND n <> 0 THEN
            RAISE EXCEPTION 'ta 505o: % is admitted by % row(s) without the mark', key, n;
          END IF;
          IF mk <> 'unmarked' AND foreign_n <> 0 THEN
            RAISE EXCEPTION 'ta 505o: % admits % row(s) that are not the person''s own, in any school', key, foreign_n;
          END IF;
          admitted := admitted || jsonb_build_object(key, n);
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
  -- Not vacuous: for every one of the 16 arms and every expression it has, the marked two together are admitted for a row, and so is the teacher.
  FOR pol IN SELECT p.tablename::text AS tbl, p.policyname::text AS pol, p.qual, p.with_check FROM pg_policies p
              WHERE p.schemaname = 'public' AND p.policyname = ANY (arms) LOOP
    FOREACH which IN ARRAY ARRAY['using', 'check'] LOOP
      CONTINUE WHEN (CASE which WHEN 'using' THEN pol.qual ELSE pol.with_check END) IS NULL;
      IF coalesce((admitted ->> ('5002/marked/' || pol.tbl || '.' || pol.pol || '/' || which))::bigint, 0)
         + coalesce((admitted ->> ('5004/marked/' || pol.tbl || '.' || pol.pol || '/' || which))::bigint, 0) = 0 THEN
        RAISE EXCEPTION 'ta 505o: the marked two are admitted for no row by %.% (%), so its test proves nothing', pol.tbl, pol.pol, which;
      END IF;
      IF coalesce((admitted ->> ('5010/teacher/' || pol.tbl || '.' || pol.pol || '/' || which))::bigint, 0) = 0
         AND pol.pol NOT LIKE 'lesson_substitute_notes_teacher_%' AND pol.pol <> 'teacher_absence_covers_own_select' THEN
        RAISE EXCEPTION 'ta 505o: the teacher is admitted for no row by %.% (%)', pol.tbl, pol.pol, which;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'ta 505o: % expressions evaluated over every row of every school: the marked are admitted for their own rows alone, the unmarked for none', evaluated;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Ett block kan förläggas (20270218090000), section 501o: a room row for a post that is NOT a member, which only the owner can plant (the
-- triggers are off for the statement, as 490o does it). The API cannot write such a row: MEMBER refuses it. It can still come to be, harmlessly,
-- when a post leaves at the very moment a room row is written for it by another transaction (the leave function takes no lock, so it does not see the
-- row, which is not yet committed). What it must not do: MEMBER is asked only of a write of the placements or of the room rows, never of a member's
-- change of lessons, a share, the block's link to another block's times, or a move; and what MEMBER does refuse (a write of a placement or a room
-- row while such a row stands) goes away when the rows are replaced, as the gateway's save replaces every row. The helpers have the prefix gbo_.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pg_temp.gbo_try(stmt text, block uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE st text; msg text; det text; cn text; reason text;
BEGIN
  BEGIN
    EXECUTE stmt;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL, cn = CONSTRAINT_NAME;
  END;
  IF st = 'BP409' THEN
    reason := substring(det FROM 'reason=([A-Z_]+)');
    RETURN 'BP409 ' || coalesce(reason, '?')
      || CASE WHEN msg LIKE reason || ': %' THEN '' ELSE ' (the message does not start with the reason)' END
      || CASE WHEN block IS NULL OR det = format('blockId=%s reason=%s', block, reason) THEN '' ELSE ' (DETAIL names another block: ' || det || ')' END;
  ELSIF st = 'TB409' THEN RETURN 'TB409';
  ELSIF coalesce(cn, '') <> '' THEN RETURN st || ' ' || cn;
  END IF;
  RETURN st;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.gbo_expect(label text, got text, want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION E'gbo %: got\n%\nwanted\n%', label, coalesce(got, '(null)'), want;
  END IF;
  PERFORM set_config('gbo.checks', (coalesce(nullif(current_setting('gbo.checks', true), ''), '0')::integer + 1)::text, true);
END $f$;

BEGIN;
DO $$
DECLARE
  s uuid;
  yr uuid;
  grp uuid;
  room uuid;
  blk uuid;
  lead uuid;
  m1 uuid;
  m2 uuid;
  x uuid;
  y uuid;
  p1 uuid;
  k int := 0;
  subj uuid;

  alien constant text := $q$INSERT INTO "TeachingBlockPlacementRooms" ("schoolId", "placementId", "requirementId", "roomId", "updatedAt") VALUES (%L, %L, %L, %L, now())$q$;
BEGIN
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('gbo', 'gbo-501o', now()) RETURNING id INTO s;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (s, 'gbo 2030/31', '2030-08-15', '2031-06-15', true, now()) RETURNING id INTO yr;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (s, yr, 'gbo 7A', 7, now()) RETURNING id INTO grp;
  INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES (s, 'gbo sal', now()) RETURNING id INTO room;
  INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES (s, yr, 'gbo block', now()) RETURNING id INTO blk;
  INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES (s, yr, 'gbo ledare', now()) RETURNING id INTO lead;
  -- Two members of the block, and two posts of the same form that are in no block (x: the post a room row will name; y: a post that joins).
  FOR k IN 1 .. 4 LOOP
    INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (s, 'gbo ' || k, 'GBO' || k, now()) RETURNING id INTO subj;
    INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "blockId", "updatedAt")
    VALUES (s, yr, subj, grp, 2, 60, CASE WHEN k <= 2 THEN blk END, now());
  END LOOP;
  SELECT id INTO m1 FROM "TeachingRequirements" r WHERE r."schoolId" = s AND r."blockId" = blk ORDER BY r.id LIMIT 1;
  SELECT id INTO m2 FROM "TeachingRequirements" r WHERE r."schoolId" = s AND r."blockId" = blk AND r.id <> m1;
  SELECT id INTO x FROM "TeachingRequirements" r WHERE r."schoolId" = s AND r."blockId" IS NULL ORDER BY r.id LIMIT 1;
  SELECT id INTO y FROM "TeachingRequirements" r WHERE r."schoolId" = s AND r."blockId" IS NULL AND r.id <> x;
  INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt") VALUES (s, blk, yr, 1, '08:00', 60, now()) RETURNING id INTO p1;
  PERFORM pg_temp.gbo_expect('501o a room row for a member', pg_temp.gbo_try(format(alien, s, p1, m2, room), blk), 'ok');
  -- A room row for a post that is not a member, planted with the triggers off.
  PERFORM set_config('session_replication_role', 'replica', true);
  PERFORM pg_temp.gbo_expect('501o the alien row is planted', pg_temp.gbo_try(format(alien, s, p1, x, room)), 'ok');
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.gbo_expect('501o the block holds a room row for a member and one for a post that is not', (SELECT count(*) FROM "TeachingBlockPlacementRooms" WHERE "placementId" = p1)::text, '2');

  -- What MEMBER does not judge: a member's lessons, a share, the block's link, a move.
  PERFORM pg_temp.gbo_expect('501o the members'' lessons raised, all in one statement', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 3 WHERE "blockId" = %L', blk), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... and lowered again', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 2 WHERE "blockId" = %L', blk), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... recurrence set to what it is', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET recurrence = recurrence WHERE "blockId" = %L', blk), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o the members'' length changed under the placement is LENGTH, not MEMBER', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "minutesPerLesson" = 45 WHERE "blockId" = %L', blk), blk), 'BP409 LENGTH');
  PERFORM pg_temp.gbo_expect('501o the lessons lowered to one: the one placement fits', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 1 WHERE "blockId" = %L', blk), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... and raised again', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 2 WHERE "blockId" = %L', blk), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o a share for a member is SHARES, not MEMBER',
    pg_temp.gbo_try(format('INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt") VALUES (%L, %L, NULL, 1, 60, now())', s, m1), blk), 'BP409 SHARES');
  PERFORM pg_temp.gbo_expect('501o the block set to follow another block''s times is FOLLOWER, not MEMBER',
    pg_temp.gbo_try(format('UPDATE "TeachingBlocks" SET "sameTimesAsBlockId" = %L WHERE id = %L', lead, blk), blk), 'BP409 FOLLOWER');
  PERFORM pg_temp.gbo_expect('501o a member that is not the room row''s post leaves the block', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "blockId" = NULL WHERE id = %L', m1)), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... its own room rows are none and the other post''s are not touched', (SELECT count(*) FROM "TeachingBlockPlacementRooms" WHERE "placementId" = p1)::text, '2');
  PERFORM pg_temp.gbo_expect('501o a post joins the block', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "blockId" = %L WHERE id = %L', blk, y)), 'ok');
  PERFORM pg_temp.gbo_expect('501o the member whose row it is leaves: only its row goes', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "blockId" = NULL WHERE id = %L', m2)), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... the room row of the post that is not a member stays', (SELECT string_agg("requirementId"::text, ',') FROM "TeachingBlockPlacementRooms" WHERE "placementId" = p1), x::text);
  PERFORM pg_temp.gbo_expect('501o the members are back', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "blockId" = %L WHERE id = %L', blk, m1)), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... and the other', pg_temp.gbo_try(format('UPDATE "TeachingRequirements" SET "blockId" = %L WHERE id = %L', blk, m2)), 'ok');

  -- What MEMBER refuses, while a room row for a post that is not a member stands: a write of the placements or of the room rows.
  PERFORM pg_temp.gbo_expect('501o MEMBER: a second placement', pg_temp.gbo_try(format($q$INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt") VALUES (%L, %L, %L, 2, '08:00', 60, now())$q$, s, blk, yr), blk), 'BP409 MEMBER');
  PERFORM pg_temp.gbo_expect('501o MEMBER: an UPDATE of a placement''s length (to what it is)', pg_temp.gbo_try(format('UPDATE "TeachingBlockPlacements" SET minutes = minutes WHERE id = %L', p1), blk), 'BP409 MEMBER');
  PERFORM pg_temp.gbo_expect('501o a move of a placement to another day is not judged', pg_temp.gbo_try(format('UPDATE "TeachingBlockPlacements" SET "dayOfWeek" = 3 WHERE id = %L', p1), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o MEMBER: a room row for a member is judged on the whole set too', pg_temp.gbo_try(format(alien, s, p1, m1, room), blk), 'BP409 MEMBER');
  -- DELETE is never judged, and replacing the rows (the gateway's save) leaves a block that takes its writes again.
  PERFORM pg_temp.gbo_expect('501o the room row for the post that is not a member is deleted', pg_temp.gbo_try(format('DELETE FROM "TeachingBlockPlacementRooms" WHERE "requirementId" = %L', x), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... and a second placement is admitted', pg_temp.gbo_try(format($q$INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt") VALUES (%L, %L, %L, 2, '08:00', 60, now())$q$, s, blk, yr), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... and a room row for a member', pg_temp.gbo_try(format(alien, s, p1, m1, room), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o MEMBER: a room row for a post that is not a member is refused as it always was', pg_temp.gbo_try(format(alien, s, p1, x, room), blk), 'BP409 MEMBER');
  PERFORM pg_temp.gbo_expect('501o MEMBER: and an UPDATE of a room row to such a post', pg_temp.gbo_try(format('UPDATE "TeachingBlockPlacementRooms" SET "requirementId" = %L WHERE "requirementId" = %L', x, m1), blk), 'BP409 MEMBER');
  -- A row planted again, and the block replaced whole: every placement deleted (its room rows with it) and written again.
  PERFORM set_config('session_replication_role', 'replica', true);
  PERFORM pg_temp.gbo_expect('501o the alien row again', pg_temp.gbo_try(format(alien, s, p1, x, room)), 'ok');
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.gbo_expect('501o MEMBER: the set is refused while it stands', pg_temp.gbo_try(format('UPDATE "TeachingBlockPlacements" SET recurrence = recurrence WHERE id = %L', p1), blk), 'BP409 MEMBER');
  PERFORM pg_temp.gbo_expect('501o the block''s placements are replaced: all deleted', pg_temp.gbo_try(format('DELETE FROM "TeachingBlockPlacements" WHERE "blockId" = %L', blk), blk), 'ok');
  PERFORM pg_temp.gbo_expect('501o ... no room row is left', (SELECT count(*) FROM "TeachingBlockPlacementRooms" WHERE "schoolId" = s)::text, '0');
  PERFORM pg_temp.gbo_expect('501o ... and the new set is written', pg_temp.gbo_try(format($q$INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt") VALUES (%L, %L, %L, 4, '09:00', 60, now()), (%L, %L, %L, 5, '09:00', 60, now())$q$, s, blk, yr, s, blk, yr), blk), 'ok');
  RAISE NOTICE 'gbo 501o: % checks', current_setting('gbo.checks');
END $$;
ROLLBACK;

-- ===========================================================================
-- Sections 510o-514o: en administratör som undervisar, del 4 (20270219090000), as the owner.
--
-- What only the owner may call: app.teaches_like (510o), krisläge's window, planted by the owner (511o), the mentor functions that no role has a grant on (512o: leave_mentors,
-- absence_watch_mentees, absence_watch_digest_plan) and the lessons of the reporting rate and of its history, the night's count and the
-- reminder (513o). The sections in rls-policies.sql (510-514) ask the rest as the API's role. The cast is rls-fixtures.sql's 'rls-larm-school'.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 510o: app.teaches_like(role, mark), the row-level twin of app.current_user_teaches() (20270219090000), as the owner (it has no grant).
--
--   510o-a  its truth table, over every role the enum has and every value of the mark: true for a TEACHER whatever the mark says (a teacher
--           has none to ask), true for a SCHOOL_ADMIN whose mark is true, false for every other pair, and false for a NULL;
--   510o-b  it is inlined: in the plan of each of the four invoker functions that ask it (the two lesson functions, the mentor of a pupil and
--           the mentor's pupils) no call to it is left and the test is the one expression over the columns of Users, so a lesson or a mentor
--           costs what it cost before;
--   510o-c  the API's role may not call it, and the owner may.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  r text;
  m text;
  got boolean;
  want boolean;
  checked int := 0;
  plan text;
  fn text;
BEGIN
  FOR r IN SELECT unnest(enum_range(NULL::"UserRole"))::text LOOP
    FOREACH m IN ARRAY ARRAY['true', 'false', 'null'] LOOP
      EXECUTE format('SELECT app.teaches_like(%L::"UserRole", %s::boolean)', r, m) INTO got;
      want := (r = 'TEACHER') OR (r = 'SCHOOL_ADMIN' AND m = 'true');
      IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'tk 510o-a: app.teaches_like(%, %) is %, wanted %', r, m, got, want; END IF;
      checked := checked + 1;
    END LOOP;
  END LOOP;
  IF app.teaches_like(NULL, true) IS DISTINCT FROM false OR app.teaches_like(NULL, NULL) IS DISTINCT FROM false OR app.teaches_like('SCHOOL_ADMIN', NULL) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'tk 510o-a: a NULL is not a no';
  END IF;
  IF checked < 12 THEN RAISE EXCEPTION 'tk 510o-a: the enum has % values of role', checked / 3; END IF;
  RAISE NOTICE 'tk 510o-a: app.teaches_like over % roles and three values of the mark', checked / 3;

  FOREACH fn IN ARRAY ARRAY[
      $q$SELECT * FROM app.reporting_lessons('00000000-0000-4000-8000-000000000001'::uuid, '2026-01-01', '2026-12-31', timestamptz '2026-12-31 00:00+00')$q$,
      $q$SELECT * FROM app.absence_stats_lessons('00000000-0000-4000-8000-000000000001'::uuid, '2026-01-01', '2026-12-31', timestamptz '2026-12-31 00:00+00')$q$,
      $q$SELECT * FROM app.leave_mentors('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid, '2026-01-01', '2026-12-31')$q$,
      $q$SELECT * FROM app.absence_watch_mentees('00000000-0000-4000-8000-000000000001'::uuid, '2026-06-01')$q$] LOOP
    plan := '';
    FOR r IN EXECUTE 'EXPLAIN (VERBOSE, COSTS OFF) ' || fn LOOP plan := plan || r || E'\n'; END LOOP;
    IF plan ~ 'teaches_like' OR plan ~ 'Function Scan' THEN
      RAISE EXCEPTION E'tk 510o-b: a call is left in the plan of %:\n%', left(fn, 60), plan;
    END IF;
    IF plan !~ 'u\.teaches' OR plan !~ 'SCHOOL_ADMIN' THEN
      RAISE EXCEPTION E'tk 510o-b: the plan of % does not ask the role and the mark of Users:\n%', left(fn, 60), plan;
    END IF;
  END LOOP;
  RAISE NOTICE 'tk 510o-b: the four invoker functions are inlined, the test is an expression over Users';
END $$;

DO $$
BEGIN
  BEGIN
    SET LOCAL ROLE app_authenticated;
    PERFORM app.teaches_like('TEACHER', false);
    RESET ROLE;
    RAISE EXCEPTION 'tk 510o-c: the API''s role called app.teaches_like';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  IF app.teaches_like('TEACHER', false) IS NOT TRUE THEN RAISE EXCEPTION 'tk 510o-c: the owner cannot call it'; END IF;
  RAISE NOTICE 'tk 510o-c: only the owner calls app.teaches_like';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 511o: krisläge's window, planted as the owner (20270219090000).
--
-- An alarm's start and end are the database's own clock's (a trigger holds them), so an alarm that ended an hour ago cannot be written through
-- the API's role. The owner plants two, with the triggers put aside for the planting and back for the marks, and the marks are then made through
-- the API's role: marks are taken for an hour after an alarm ends, and not after, by the teacher's three arms and by the administrator's alike.
-- The real alarm ended 66 minutes ago and the exercise 54 minutes ago (six minutes from the edge each way, for a clock under load). A marked
-- schemaläggare who answers for c1 in the real alarm is refused there, own group and "found with me" alike (the second is the arm that asks the
-- window of the group the pupil is found with), and is let in on the exercise, where they have no group; the full administratör is refused in the
-- real alarm and let in on the exercise; a teacher is refused on c1 and let in on cd. The cast is rls-fixtures.sql's 'rls-larm-school'.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pg_temp.tko_expect(label text, got text, want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION E'tk %:\n   got      %\n   expected %', label, coalesce(got, '<null>'), want;
  END IF;
END $f$;

-- Sign in as the larm school's person …6nnn (the owner may set the claims a door reads).
CREATE OR REPLACE FUNCTION pg_temp.tko_claim(n int) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-00000000' || lpad(n::text, 4, '0'))::text, true);
  PERFORM set_config('app.chosen_school_id', '', true);
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_id(n int) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM "Users" WHERE "authId" = ('00000000-0000-4000-8000-00000000' || lpad(n::text, 4, '0'))::uuid
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_who(u uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT right("authId"::text, 4) FROM "Users" WHERE id = u
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_school() RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM "Schools" WHERE slug = 'rls-larm-school'
$f$;

-- Mark (or unmark) …6nnn under the claims of a decider (the full administrator, or the rektor when it is the full administrator that is
-- marked), and say whether the row went. The claims are cleared after.
CREATE OR REPLACE FUNCTION pg_temp.tko_mark(n int, v boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE c bigint;
BEGIN
  PERFORM pg_temp.tko_claim(CASE WHEN n = 6002 THEN 6001 ELSE 6002 END);
  UPDATE "Users" SET teaches = v WHERE id = pg_temp.tko_id(n);
  GET DIAGNOSTICS c = ROW_COUNT;
  PERFORM set_config('request.jwt.claims', '', true);
  IF c <> 1 OR (SELECT teaches FROM "Users" WHERE id = pg_temp.tko_id(n)) IS DISTINCT FROM v THEN
    RAISE EXCEPTION 'tk: the mark of …% was not set to % (% rows)', n, v, c;
  END IF;
END $f$;

-- A statement through the API's role with the signed-in person's claims, as 'ok N' or the SQLSTATE it ended with.
CREATE OR REPLACE FUNCTION pg_temp.tko_try(n int, stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint;
BEGIN
  PERFORM pg_temp.tko_claim(n);
  SET LOCAL ROLE app_authenticated;
  EXECUTE stmt;
  GET DIAGNOSTICS c = ROW_COUNT;
  RESET ROLE;
  RETURN 'ok ' || c;
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN SQLSTATE;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_class(r text) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN r LIKE 'ok %' OR r IN ('23505', '23514', '23P01', '23503') THEN 'admitted' WHEN r IN ('42501', 'KL410') THEN 'refused' ELSE r END
$f$;

BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.tko_school();
  full_ uuid := pg_temp.tko_id(6002);
  t1 uuid := pg_temp.tko_id(6010);
  sched uuid := pg_temp.tko_id(6003);
  pa1 uuid := pg_temp.tko_id(6021);
  pb1 uuid := pg_temp.tko_id(6023);
  pc1 uuid := pg_temp.tko_id(6024);
  l uuid; d uuid; c1 uuid; cn uuid; cd uuid;
  own text; withme text; freefind text;
BEGIN
  IF s IS NULL THEN RAISE EXCEPTION 'tk 511o: rls-larm-school is not there (fixtures?)'; END IF;
  -- Planted with the triggers off (the owner may), put back before anybody marks.
  SET LOCAL session_replication_role = replica;
  INSERT INTO "CrisisAlarms" ("schoolId", kind, mode, "startedAt", "startedByUserId", "endedAt", "endedByUserId", "listsSealedAt")
  VALUES (s, 'EVACUATION', 'LIVE', now() - interval '100 minutes', full_, now() - interval '66 minutes', full_, now() - interval '100 minutes') RETURNING id INTO l;
  INSERT INTO "CrisisAlarms" ("schoolId", kind, mode, "startedAt", "startedByUserId", "endedAt", "endedByUserId", "listsSealedAt")
  VALUES (s, 'LOCKDOWN', 'DRILL', now() - interval '90 minutes', full_, now() - interval '54 minutes', full_, now() - interval '90 minutes') RETURNING id INTO d;
  INSERT INTO "CrisisCalls" ("schoolId", "alarmId", basis, "groupName", "subjectName", "lessonStartsAt", "lessonEndsAt")
  VALUES (s, l, 'LESSON', 'LA7A', 'Matematik', now() - interval '130 minutes', now() - interval '70 minutes') RETURNING id INTO c1;
  INSERT INTO "CrisisCalls" ("schoolId", "alarmId", basis, "groupName", "subjectName", "lessonStartsAt", "lessonEndsAt")
  VALUES (s, l, 'NO_LESSON', 'Ej i lektion just nu', 'Ingen lektion pågår', now() - interval '100 minutes', now() - interval '100 minutes') RETURNING id INTO cn;
  INSERT INTO "CrisisCalls" ("schoolId", "alarmId", basis, "groupName", "subjectName", "lessonStartsAt", "lessonEndsAt")
  VALUES (s, d, 'LESSON', 'Larm övning', 'Matematik', now() - interval '120 minutes', now() - interval '60 minutes') RETURNING id INTO cd;
  INSERT INTO "CrisisCallTeachers" ("schoolId", "callId", "teacherId", role) VALUES (s, c1, t1, 'LEAD'), (s, c1, sched, 'ASSISTANT'), (s, cd, t1, 'LEAD');
  INSERT INTO "CrisisPupils" ("schoolId", "alarmId", "callId", "studentId") VALUES (s, l, c1, pa1), (s, l, cn, pc1), (s, d, cd, pa1), (s, d, cd, pb1);
  SET LOCAL session_replication_role = origin;

  PERFORM pg_temp.tko_mark(6003, true);
  PERFORM pg_temp.tko_claim(6003);
  PERFORM pg_temp.tko_expect('511o 6003 is marked', app.current_user_teaches()::text, 'true');
  own := format($q$INSERT INTO "CrisisReports" (id, "schoolId", "alarmId", "callId", "studentId", state, at) VALUES (gen_random_uuid(), %L, %L, %L, %L, 'FOUND', now())$q$, s, l, c1, pa1);
  withme := format($q$INSERT INTO "CrisisReports" (id, "schoolId", "alarmId", "callId", "foundInCallId", "studentId", state, at) VALUES (gen_random_uuid(), %L, %L, %L, %L, %L, 'FOUND', now())$q$, s, l, cn, c1, pc1);
  freefind := format($q$INSERT INTO "CrisisReports" (id, "schoolId", "alarmId", "callId", "studentId", state, at) VALUES (gen_random_uuid(), %L, %L, %L, %L, 'FOUND', now())$q$, s, d, cd, pb1);

  PERFORM pg_temp.tko_expect('511o marked: own group, 66 minutes after the end', pg_temp.tko_class(pg_temp.tko_try(6003, own)), 'refused');
  PERFORM pg_temp.tko_expect('511o marked: "found with me", 66 minutes after the end', pg_temp.tko_class(pg_temp.tko_try(6003, withme)), 'refused');
  PERFORM pg_temp.tko_expect('511o marked: "found" with no group in the exercise, 54 minutes after the end', pg_temp.tko_class(pg_temp.tko_try(6003, freefind)), 'admitted');
  PERFORM pg_temp.tko_expect('511o full: a mark, 66 minutes after the end (the administrator''s arm holds the window too)', pg_temp.tko_class(pg_temp.tko_try(6002, own)), 'refused');
  PERFORM pg_temp.tko_expect('511o full: a mark, 54 minutes after the end', pg_temp.tko_class(pg_temp.tko_try(6002, freefind)), 'admitted');
  PERFORM pg_temp.tko_expect('511o teacher: own group c1, 66 minutes after the end', pg_temp.tko_class(pg_temp.tko_try(6010, own)), 'refused');
  PERFORM pg_temp.tko_expect('511o teacher: own group cd, 54 minutes after the end', pg_temp.tko_class(pg_temp.tko_try(6010, freefind)), 'admitted');

  -- The same with the table's own triggers aside: the BEFORE trigger of CrisisReports refuses a mark for an alarm that ended more than an hour ago
  -- (KL410) before the policy is asked, so the policies' own window is shown here, with nothing in front of it: 42501 and no other code.
  ALTER TABLE "CrisisReports" DISABLE TRIGGER USER;
  PERFORM pg_temp.tko_expect('511o policy only, marked: own group, 66 minutes', pg_temp.tko_try(6003, own), '42501');
  PERFORM pg_temp.tko_expect('511o policy only, marked: "found with me", 66 minutes', pg_temp.tko_try(6003, withme), '42501');
  PERFORM pg_temp.tko_expect('511o policy only, marked: "found" with no group, 54 minutes', pg_temp.tko_try(6003, freefind), 'ok 1');
  PERFORM pg_temp.tko_expect('511o policy only, full: a mark, 66 minutes', pg_temp.tko_try(6002, own), '42501');
  PERFORM pg_temp.tko_expect('511o policy only, teacher: own group c1, 66 minutes', pg_temp.tko_try(6010, own), '42501');
  PERFORM pg_temp.tko_expect('511o policy only, teacher: own group cd, 54 minutes', pg_temp.tko_try(6010, freefind), 'ok 1');
  -- A teacher's "found with me" inside the window (the arm answers for the group they stand on, six minutes from the edge): the exercise has one group, so
  -- the mark is made on the real alarm's group for a pupil of its own list's neighbour: refused 66 minutes after the end, as above.
  ALTER TABLE "CrisisReports" ENABLE TRIGGER USER;
  RAISE NOTICE 'tk 511o: the window, an hour after the end, for the three arms and the administrator''s';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 512o: mentor, the three functions only the owner may run (20270219090000).
--
-- app.leave_mentors (who is told of a leave request, who is a deciding mentor), app.absence_watch_mentees (the mentor's pupils in
-- Frånvarobevakningen) and app.absence_watch_digest_plan (the recipients of the weekly digest) ask "is this PERSON a mentor" of a ROW,
-- through app.teaches_like(role, mark), and are the owner's alone (the definer functions the API's role runs call them). 512 in
-- rls-policies.sql asks the five definer functions as the signed-in person; here are the three, and what follows from them:
--
--   512o-a  leave_mentors: a marked administrator with a MENTORSKAP duty of the pupil's class is one of its mentors beside the teacher;
--           without the duty, unmarked, or inactive they are not; a marked one of another class is not; the mark taken away puts them
--           out again; the läsare cannot be one;
--   512o-b  absence_watch_mentees: the same pairs, pupil by pupil, for the four profiles that can be marked;
--   512o-c  absence_watch_digest_plan, all four groups: the MENTOR group's recipients are the teachers and the marked mentors, and the
--           other three (REKTOR, KANSLI, GUARDIAN) are as they were before the mark and after it. A marked rektor who mentors is in two
--           plans, the rektor's and the mentor's (a choice, said in the pull request);
--   512o-d  the notice: a person who becomes a mentor while a request waits is told of it by the catch-up the gateway runs when the mark
--           changes (app.leave_tell_mentors), once, and the teacher who was told at the request is not told again.
--
-- The cast is rls-fixtures.sql's 'rls-larm-school', as in 512. Marks are made under the claims of a decider and taken inside the
-- transaction, which is rolled back.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pg_temp.tko_expect(label text, got text, want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION E'tk %:\n   got      %\n   expected %', label, coalesce(got, '<null>'), want;
  END IF;
END $f$;

-- Sign in as the larm school's person …6nnn (the owner may set the claims a door reads).
CREATE OR REPLACE FUNCTION pg_temp.tko_claim(n int) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-00000000' || lpad(n::text, 4, '0'))::text, true);
  PERFORM set_config('app.chosen_school_id', '', true);
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_id(n int) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM "Users" WHERE "authId" = ('00000000-0000-4000-8000-00000000' || lpad(n::text, 4, '0'))::uuid
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_who(u uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT right("authId"::text, 4) FROM "Users" WHERE id = u
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_school() RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM "Schools" WHERE slug = 'rls-larm-school'
$f$;

-- The larm school's own day, (now() AT TIME ZONE Schools.timezone)::date, which is the day its pupils' enrolments are written from and the one
-- the functions asked here count in: not current_date, which is the day before it between 22:00 or 23:00 and midnight UTC. The fixture plants
-- its lessons from the same day (rls-fixtures.sql), so "three days ago" stays three days ago for both.
CREATE OR REPLACE FUNCTION pg_temp.tko_today() RETURNS date LANGUAGE sql AS $f$
  SELECT (sc."createdAt" AT TIME ZONE sc.timezone)::date FROM "Schools" sc WHERE sc.id = pg_temp.tko_school()
$f$;

-- Mark (or unmark) …6nnn under the claims of a decider (the full administrator, or the rektor when it is the full administrator that is
-- marked), and say whether the row went. The claims are cleared after.
CREATE OR REPLACE FUNCTION pg_temp.tko_mark(n int, v boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE c bigint;
BEGIN
  PERFORM pg_temp.tko_claim(CASE WHEN n = 6002 THEN 6001 ELSE 6002 END);
  UPDATE "Users" SET teaches = v WHERE id = pg_temp.tko_id(n);
  GET DIAGNOSTICS c = ROW_COUNT;
  PERFORM set_config('request.jwt.claims', '', true);
  IF c <> 1 OR (SELECT teaches FROM "Users" WHERE id = pg_temp.tko_id(n)) IS DISTINCT FROM v THEN
    RAISE EXCEPTION 'tk: the mark of …% was not set to % (% rows)', n, v, c;
  END IF;
END $f$;

-- The mentors of a pupil (…6nnn) for next Monday and Tuesday, as the last four digits of their logins.
CREATE OR REPLACE FUNCTION pg_temp.tko_mentors(pupil int) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(pg_temp.tko_who(m.id), ',' ORDER BY pg_temp.tko_who(m.id)), '')
    FROM app.leave_mentors(pg_temp.tko_school(), pg_temp.tko_id(pupil),
                           (date_trunc('week', pg_temp.tko_today()) + interval '7 days')::date, (date_trunc('week', pg_temp.tko_today()) + interval '8 days')::date) m(id)
$f$;

-- The pairs 'mentor>pupil' of Frånvarobevakningen today, for the larm school.
CREATE OR REPLACE FUNCTION pg_temp.tko_mentees() RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(pg_temp.tko_who(m.mentor_id) || '>' || pg_temp.tko_who(m.student_id), ',' ORDER BY pg_temp.tko_who(m.mentor_id), pg_temp.tko_who(m.student_id)), '')
    FROM app.absence_watch_mentees(pg_temp.tko_school(), pg_temp.tko_today()) m
$f$;

-- One group's digest plan for the last seven days: 'recipient=open/crossed/pupils', by recipient.
CREATE OR REPLACE FUNCTION pg_temp.tko_plan(grp text) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(pg_temp.tko_who(p.user_id) || '=' || p.open_n || '/' || p.crossed_n || '/' || cardinality(p.student_ids), ',' ORDER BY pg_temp.tko_who(p.user_id)), '')
    FROM app.absence_watch_digest_plan(pg_temp.tko_school(), grp::"AbsenceWatchGroup", pg_temp.tko_today() - 6, pg_temp.tko_today(), pg_temp.tko_today()) p
$f$;

BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.tko_school();
  lim uuid;
  g text;
  p int;
  guardian uuid;
  plan_mentor text;
  plan_rektor text;
  plan_kansli text;
  plan_guardian text;
  req uuid;
  told text;
  n bigint;
BEGIN
  IF s IS NULL THEN RAISE EXCEPTION 'tk 512o: rls-larm-school is not there; fixtures did not run'; END IF;
  PERFORM pg_temp.tko_expect('512o nobody of the school is marked to begin with', (SELECT count(*)::text FROM "Users" WHERE "schoolId" = s AND teaches), '0');

  -- 512o-a. leave_mentors. The teachers of 7A and 7B and the duties are the control; the administrators who hold the other duties are no mentors
  -- of these pupils whatever the mark.
  PERFORM pg_temp.tko_expect('512o-a 7A, unmarked: the teacher only', pg_temp.tko_mentors(6021), '6010');
  PERFORM pg_temp.tko_expect('512o-a 7A, the other pupil', pg_temp.tko_mentors(6022), '6010');
  PERFORM pg_temp.tko_expect('512o-a 7B, unmarked: the teacher only', pg_temp.tko_mentors(6023), '6011');
  PERFORM pg_temp.tko_expect('512o-a 7C, unmarked: nobody (an administrator with the duty is no mentor)', pg_temp.tko_mentors(6024), '');
  PERFORM pg_temp.tko_expect('512o-a 7D, unmarked: nobody', pg_temp.tko_mentors(6025), '');

  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM pg_temp.tko_expect('512o-a 7A, rektor marked: the teacher and the marked mentor', pg_temp.tko_mentors(6021), '6001,6010');
  PERFORM pg_temp.tko_expect('512o-a 7A, both pupils of the class', pg_temp.tko_mentors(6022), '6001,6010');
  PERFORM pg_temp.tko_expect('512o-a 7B is not changed by it', pg_temp.tko_mentors(6023), '6011');
  PERFORM pg_temp.tko_expect('512o-a 7C is not changed by it', pg_temp.tko_mentors(6024), '');

  PERFORM pg_temp.tko_mark(6003, true);
  PERFORM pg_temp.tko_expect('512o-a 7C, schemaläggare marked: the marked mentor', pg_temp.tko_mentors(6024), '6003');
  PERFORM pg_temp.tko_expect('512o-a and nobody else of 7A through it', pg_temp.tko_mentors(6021), '6001,6010');
  PERFORM pg_temp.tko_mark(6002, true);
  PERFORM pg_temp.tko_expect('512o-a 7B, full marked: the teacher and the marked mentor', pg_temp.tko_mentors(6023), '6002,6011');
  PERFORM pg_temp.tko_mark(6004, true);
  PERFORM pg_temp.tko_expect('512o-a 7D, expedition marked: the marked mentor', pg_temp.tko_mentors(6025), '6004');

  -- Marked and with no duty of the class: nothing (the duty of 7C goes, the mark stays).
  DELETE FROM "TeacherDuties" WHERE "userId" = pg_temp.tko_id(6003) AND kind = 'MENTORSKAP';
  PERFORM pg_temp.tko_expect('512o-a marked, with no duty: no mentor', pg_temp.tko_mentors(6024), '');
  PERFORM pg_temp.tko_expect('512o-a and still marked', (SELECT teaches::text FROM "Users" WHERE id = pg_temp.tko_id(6003)), 'true');

  -- Inactive: not a mentor, marked or not (isActive); active again, they are.
  UPDATE "Users" SET "isActive" = false WHERE id = pg_temp.tko_id(6001);
  PERFORM pg_temp.tko_expect('512o-a inactive and marked: still marked', (SELECT teaches::text FROM "Users" WHERE id = pg_temp.tko_id(6001)), 'true');
  PERFORM pg_temp.tko_expect('512o-a inactive and marked: no mentor', pg_temp.tko_mentors(6021), '6010');
  UPDATE "Users" SET "isActive" = true WHERE id = pg_temp.tko_id(6001);
  PERFORM pg_temp.tko_expect('512o-a active again: a mentor again', pg_temp.tko_mentors(6021), '6001,6010');

  -- The mark taken away: out, with the duty still there.
  PERFORM pg_temp.tko_mark(6001, false);
  PERFORM pg_temp.tko_expect('512o-a unmarked again: the teacher only', pg_temp.tko_mentors(6021), '6010');
  PERFORM pg_temp.tko_expect('512o-a and the duty is still there', (SELECT count(*)::text FROM "TeacherDuties" WHERE "userId" = pg_temp.tko_id(6001) AND kind = 'MENTORSKAP'), '1');

  -- The läsare: no duty, and a mark that cannot stand (zeroed): never a mentor of anyone.
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
  SELECT s, pg_temp.tko_id(6006), y.id, 'MENTORSKAP', 'Larm mentor läsare', 60, (SELECT id FROM "StudentGroups" WHERE "schoolId" = s AND name = 'LA7A'), now()
    FROM "AcademicYears" y WHERE y."schoolId" = s AND y."isActive";
  PERFORM pg_temp.tko_claim(6002);
  UPDATE "Users" SET teaches = true WHERE id = pg_temp.tko_id(6006);
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.tko_expect('512o-a the läsare''s mark is zeroed', (SELECT teaches::text FROM "Users" WHERE id = pg_temp.tko_id(6006)), 'false');
  PERFORM pg_temp.tko_expect('512o-a the läsare with a duty is no mentor of 7A', pg_temp.tko_mentors(6021), '6010');
  DELETE FROM "TeacherDuties" WHERE "userId" = pg_temp.tko_id(6006);

  -- 512o-b. absence_watch_mentees: the pairs, for pupils today. Teachers first, then the administrators one mark at a time.
  PERFORM pg_temp.tko_mark(6001, false);
  PERFORM pg_temp.tko_mark(6002, false);
  PERFORM pg_temp.tko_mark(6004, false);
  PERFORM pg_temp.tko_mark(6003, false);
  PERFORM pg_temp.tko_expect('512o-b unmarked: the teachers'' pupils only', pg_temp.tko_mentees(), '6010>6021,6010>6022,6011>6023');
  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM pg_temp.tko_expect('512o-b rektor marked: her two pupils join', pg_temp.tko_mentees(), '6001>6021,6001>6022,6010>6021,6010>6022,6011>6023');
  PERFORM pg_temp.tko_mark(6002, true);
  PERFORM pg_temp.tko_mark(6004, true);
  PERFORM pg_temp.tko_expect('512o-b full and expedition marked as well', pg_temp.tko_mentees(),
    '6001>6021,6001>6022,6002>6023,6004>6025,6010>6021,6010>6022,6011>6023');
  PERFORM pg_temp.tko_mark(6001, false);
  PERFORM pg_temp.tko_expect('512o-b rektor unmarked again: her pupils go', pg_temp.tko_mentees(), '6002>6023,6004>6025,6010>6021,6010>6022,6011>6023');
  UPDATE "Users" SET "isActive" = false WHERE id = pg_temp.tko_id(6004);
  PERFORM pg_temp.tko_expect('512o-b the inactive one is no mentor of 7D', pg_temp.tko_mentees(), '6002>6023,6010>6021,6010>6022,6011>6023');
  UPDATE "Users" SET "isActive" = true WHERE id = pg_temp.tko_id(6004);
  PERFORM pg_temp.tko_expect('512o-b and is one again', pg_temp.tko_mentees(), '6002>6023,6004>6025,6010>6021,6010>6022,6011>6023');
  PERFORM pg_temp.tko_mark(6002, false);
  PERFORM pg_temp.tko_mark(6004, false);

  -- 512o-c. absence_watch_digest_plan. Planted as the owner: one limit for each group, an open finding in each group for the pupil of 7A
  -- (…6021) and the pupil of 7B (…6023), and a guardian of the first. The plan is asked for the last seven days.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (s, 'larm-guardian@example.invalid', 'Larm', 'Vårdnadshavare', 'GUARDIAN', '00000000-0000-4000-8000-000000006030', true, now()) RETURNING id INTO guardian;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (s, guardian, pg_temp.tko_id(6021));
  FOREACH g IN ARRAY ARRAY['MENTOR', 'REKTOR', 'KANSLI', 'GUARDIAN'] LOOP
    INSERT INTO "AbsenceWatchLimits" ("schoolId", "recipientGroup", kind, basis, "consecutiveDays") VALUES (s, g::"AbsenceWatchGroup", 'CONSECUTIVE', 'ALL', 3) RETURNING id INTO lim;
    FOREACH p IN ARRAY ARRAY[6021, 6023] LOOP
      INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, "consecutiveDays", "firstCrossedOn", "lastSeenOn", "streakDays")
      VALUES (s, pg_temp.tko_id(p), lim, g::"AbsenceWatchGroup", 'CONSECUTIVE', 'ALL', 3, pg_temp.tko_today() - 4, pg_temp.tko_today() - 1, 4);
    END LOOP;
  END LOOP;

  PERFORM pg_temp.tko_mark(6001, false);
  plan_mentor := pg_temp.tko_plan('MENTOR');
  plan_rektor := pg_temp.tko_plan('REKTOR');
  plan_kansli := pg_temp.tko_plan('KANSLI');
  plan_guardian := pg_temp.tko_plan('GUARDIAN');
  PERFORM pg_temp.tko_expect('512o-c unmarked: the MENTOR group is the two teachers', plan_mentor, '6010=1/1/1,6011=1/1/1');
  PERFORM pg_temp.tko_expect('512o-c the REKTOR group is rektor and the full administrator, both pupils', plan_rektor, '6001=2/2/2,6002=2/2/2');
  PERFORM pg_temp.tko_expect('512o-c the KANSLI group is the expedition', plan_kansli, '6004=2/2/2');
  PERFORM pg_temp.tko_expect('512o-c the GUARDIAN group is the guardian', plan_guardian, '6030=1/1/1');

  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM pg_temp.tko_expect('512o-c rektor marked: the MENTOR group gains her', pg_temp.tko_plan('MENTOR'), '6001=1/1/1,6010=1/1/1,6011=1/1/1');
  PERFORM pg_temp.tko_expect('512o-c and she is in the REKTOR group too, as before (two digests, the pull request says so)', pg_temp.tko_plan('REKTOR'), plan_rektor);
  PERFORM pg_temp.tko_mark(6002, true);
  PERFORM pg_temp.tko_mark(6003, true);
  PERFORM pg_temp.tko_mark(6004, true);
  PERFORM pg_temp.tko_expect('512o-c all four marked: the MENTOR group has the two marked with a finding (7C and 7D have none) and the teachers',
    pg_temp.tko_plan('MENTOR'), '6001=1/1/1,6002=1/1/1,6010=1/1/1,6011=1/1/1');
  PERFORM pg_temp.tko_expect('512o-c the REKTOR group is as it was', pg_temp.tko_plan('REKTOR'), plan_rektor);
  PERFORM pg_temp.tko_expect('512o-c the KANSLI group is as it was', pg_temp.tko_plan('KANSLI'), plan_kansli);
  PERFORM pg_temp.tko_expect('512o-c the GUARDIAN group is as it was', pg_temp.tko_plan('GUARDIAN'), plan_guardian);
  -- A marked one who does not mentor the pupils with findings is in no plan, and neither is an inactive marked one.
  UPDATE "Users" SET "isActive" = false WHERE id = pg_temp.tko_id(6001);
  PERFORM pg_temp.tko_expect('512o-c inactive: out of the MENTOR group', pg_temp.tko_plan('MENTOR'), '6002=1/1/1,6010=1/1/1,6011=1/1/1');
  PERFORM pg_temp.tko_expect('512o-c and out of the REKTOR group (isActive, as before)', pg_temp.tko_plan('REKTOR'), '6002=2/2/2');
  UPDATE "Users" SET "isActive" = true WHERE id = pg_temp.tko_id(6001);
  PERFORM pg_temp.tko_mark(6001, false);
  PERFORM pg_temp.tko_expect('512o-c rektor unmarked: out of the MENTOR group again', pg_temp.tko_plan('MENTOR'), '6002=1/1/1,6010=1/1/1,6011=1/1/1');
  PERFORM pg_temp.tko_expect('512o-c and still in the REKTOR group', pg_temp.tko_plan('REKTOR'), plan_rektor);
  -- The digest's own isActive guard on the recipient (the line the other three groups share with the mentors): an inactive guardian is no
  -- recipient (the guardian's scope has no check of its own, so this is what holds it), and the plan is as it was for the others.
  UPDATE "Users" SET "isActive" = false WHERE id = guardian;
  PERFORM pg_temp.tko_expect('512o-c an inactive guardian gets no digest', pg_temp.tko_plan('GUARDIAN'), '');
  UPDATE "Users" SET "isActive" = true WHERE id = guardian;
  PERFORM pg_temp.tko_expect('512o-c and an active one does', pg_temp.tko_plan('GUARDIAN'), plan_guardian);

  -- 512o-d. The notice. Both teachers were told of their request when it came (the trigger of the fixture's insert). A person who becomes a
  -- mentor while it waits is told once by the catch-up; nobody is told twice; an administrator with the duty who is not marked is not told.
  req := (SELECT id FROM "LeaveRequests" WHERE "studentId" = pg_temp.tko_id(6021));
  PERFORM pg_temp.tko_mark(6001, false);
  PERFORM pg_temp.tko_mark(6002, false);
  PERFORM pg_temp.tko_mark(6003, false);
  PERFORM pg_temp.tko_mark(6004, false);
  PERFORM pg_temp.tko_expect('512o-d the teacher of 7A was told at the request, and nobody else',
    (SELECT coalesce(string_agg(pg_temp.tko_who(n."userId"), ',' ORDER BY pg_temp.tko_who(n."userId")), '') FROM "LeaveRequestNotices" n WHERE n."leaveRequestId" = req), '6010');
  told := (SELECT coalesce(string_agg(pg_temp.tko_who(t."userId"), ','), '') FROM app.leave_tell_mentors(s, req) t);
  PERFORM pg_temp.tko_expect('512o-d the catch-up tells no one while no one is marked (the teacher was told, the rektor is no mentor)', told, '');
  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM pg_temp.tko_mark(6004, true);
  told := (SELECT coalesce(string_agg(pg_temp.tko_who(t."userId") || ':' || (t.meta ->> 'leaveRequestId' = req::text), ','), '') FROM app.leave_tell_mentors(s, req) t);
  PERFORM pg_temp.tko_expect('512o-d the catch-up tells the marked mentor of the pupil, and only them (not the marked mentor of 7D, not the teacher again)', told, '6001:true');
  SELECT count(*) INTO n FROM "Notifications" nt WHERE nt."userId" = pg_temp.tko_id(6001) AND nt.type = 'LEAVE_REQUESTED';
  PERFORM pg_temp.tko_expect('512o-d and a LEAVE_REQUESTED notification is written to them', n::text, '1');
  told := (SELECT coalesce(string_agg(pg_temp.tko_who(t."userId"), ','), '') FROM app.leave_tell_mentors(s, req) t);
  PERFORM pg_temp.tko_expect('512o-d a second catch-up tells no one', told, '');
  SELECT count(*) INTO n FROM "Notifications" nt WHERE nt."userId" = pg_temp.tko_id(6001) AND nt.type = 'LEAVE_REQUESTED';
  PERFORM pg_temp.tko_expect('512o-d and writes no second notification', n::text, '1');
  RAISE NOTICE 'tk 512o: the three owner functions of the mentor';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 513o: rapporteringsgrad, what only the owner may run (20270219090000).
--
-- app.reporting_lessons (D2: the lessons a person is to report, asked for who is a teacher NOW and active) and app.absence_stats_lessons
-- (the history's: asked for who was active when the lesson was over, from UserDeactivations) are the owner's alone; they are inlined
-- into the definer functions the API's role runs. Both ask app.teaches_like(role, mark) since 20270219090000, and are otherwise one
-- text (392o holds that). 513 in rls-policies.sql runs the open list and the night's count through the API's role; here are the
-- functions themselves and the rest of what stands on them:
--
--   513o-a  the two lesson functions count a marked administrator's lessons, and not an unmarked one's, a läsare's (who cannot be marked)
--           or, for D2, an inactive one's; the history keeps a lesson that was over before the person left; a teacher is unchanged;
--   513o-b  RETROACTIVITY, one named test: a person who is marked today has their last 90 days' lessons counted the first night
--           (app.reporting_compute rewrites 90 days), a lesson older than that is not, and the reminder looks back at most 30 days and
--           not before the day the switch was turned on (the pull request and the handbook say so); the mark taken away removes the days
--           again the night after;
--   513o-c  the reminder: a marked administrator is reminded of an unreported lesson, once, like a teacher; an unmarked one never is;
--   513o-d  the digest: the rektor's sum counts the marked person's lessons as the teacher's, and the marked person is not a recipient
--           unless they already were (rektor and full are; schemaläggare and expedition are not);
--   513o-e  the history's month (app.absence_stats_month): a marked administrator's lessons are held lessons of the month, and not
--           an unmarked one's, and the month asked again follows the mark.
--
-- The cast is rls-fixtures.sql's 'rls-larm-school', as in 512 and 513. Everything is planted and marked inside its own transaction,
-- which is rolled back.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pg_temp.tko_expect(label text, got text, want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION E'tk %:\n   got      %\n   expected %', label, coalesce(got, '<null>'), want;
  END IF;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_claim(n int) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-00000000' || lpad(n::text, 4, '0'))::text, true);
  PERFORM set_config('app.chosen_school_id', '', true);
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_id(n int) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM "Users" WHERE "authId" = ('00000000-0000-4000-8000-00000000' || lpad(n::text, 4, '0'))::uuid
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_who(u uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT right("authId"::text, 4) FROM "Users" WHERE id = u
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_school() RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM "Schools" WHERE slug = 'rls-larm-school'
$f$;

-- The larm school's own day, (now() AT TIME ZONE Schools.timezone)::date, which is the day its pupils' enrolments are written from and the one
-- the functions asked here count in: not current_date, which is the day before it between 22:00 or 23:00 and midnight UTC. The fixture plants
-- its lessons from the same day (rls-fixtures.sql), so "three days ago" stays three days ago for both.
CREATE OR REPLACE FUNCTION pg_temp.tko_today() RETURNS date LANGUAGE sql AS $f$
  SELECT (sc."createdAt" AT TIME ZONE sc.timezone)::date FROM "Schools" sc WHERE sc.id = pg_temp.tko_school()
$f$;

CREATE OR REPLACE FUNCTION pg_temp.tko_mark(n int, v boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE c bigint;
BEGIN
  PERFORM pg_temp.tko_claim(CASE WHEN n = 6002 THEN 6001 ELSE 6002 END);
  UPDATE "Users" SET teaches = v WHERE id = pg_temp.tko_id(n);
  GET DIAGNOSTICS c = ROW_COUNT;
  PERFORM set_config('request.jwt.claims', '', true);
  IF c <> 1 OR (SELECT teaches FROM "Users" WHERE id = pg_temp.tko_id(n)) IS DISTINCT FROM v THEN
    RAISE EXCEPTION 'tk: the mark of …% was not set to % (% rows)', n, v, c;
  END IF;
END $f$;

-- The lessons 'LA-…' of the last thirty days that one of the two lesson functions counts, as 'note=person:o' (open) or ':r' (reported).
CREATE OR REPLACE FUNCTION pg_temp.tko_lessons(which text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  IF which = 'reporting' THEN
    SELECT coalesce(string_agg(cl.note || '=' || pg_temp.tko_who(l.teacher_id) || ':' || CASE WHEN l.reported THEN 'r' ELSE 'o' END, ',' ORDER BY cl.note COLLATE "C"), '')
      INTO r FROM app.reporting_lessons(pg_temp.tko_school(), pg_temp.tko_today() - 30, pg_temp.tko_today(), clock_timestamp()) l
      JOIN "CalendarLessons" cl ON cl.id = l.lesson_id WHERE cl.note LIKE 'LA-%';
  ELSE
    SELECT coalesce(string_agg(cl.note || '=' || pg_temp.tko_who(l.teacher_id) || ':' || CASE WHEN l.reported THEN 'r' ELSE 'o' END, ',' ORDER BY cl.note COLLATE "C"), '')
      INTO r FROM app.absence_stats_lessons(pg_temp.tko_school(), pg_temp.tko_today() - 30, pg_temp.tko_today(), clock_timestamp()) l
      JOIN "CalendarLessons" cl ON cl.id = l.lesson_id WHERE cl.note LIKE 'LA-%';
  END IF;
  RETURN r;
END $f$;

-- A lesson of the first class, held (and over) on p_day, with one teacher, planted as the owner. A school day's own time of day.
CREATE OR REPLACE FUNCTION pg_temp.tko_lesson(p_note text, p_day date, p_hour int, p_teacher int) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE
  l uuid;
  s uuid := pg_temp.tko_school();
  starts timestamptz := (p_day + make_time(p_hour, 0, 0)) AT TIME ZONE 'Europe/Stockholm';
BEGIN
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, note, "updatedAt")
  VALUES (s, (SELECT id FROM "Subjects" WHERE "schoolId" = s AND code = 'RLSLA'), (SELECT id FROM "StudentGroups" WHERE "schoolId" = s AND name = 'LA7A'),
          p_day, starts, starts + interval '50 minutes', 'SCHEDULED', p_note, now()) RETURNING id INTO l;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (s, l, pg_temp.tko_id(p_teacher), 'LEAD');
  RETURN l;
END $f$;

-- The days (as days ago) a person has stored, nearest first.
CREATE OR REPLACE FUNCTION pg_temp.tko_days(n int) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg((pg_temp.tko_today() - d.day)::text, ',' ORDER BY d.day DESC), '') FROM "TeacherReportingDays" d WHERE d."teacherId" = pg_temp.tko_id(n)
$f$;

-- 513o-a. The two lesson functions.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.tko_school();
  base constant text := 'LA-5=6010:o,LA-6=6011:o,LA-T1-OK=6010:r';
  l uuid;
BEGIN
  IF s IS NULL THEN RAISE EXCEPTION 'tk 513o: rls-larm-school is not there; fixtures did not run'; END IF;
  PERFORM pg_temp.tko_expect('513o-a nobody of the school is marked to begin with', (SELECT count(*)::text FROM "Users" WHERE "schoolId" = s AND teaches), '0');
  -- Unmarked: the two functions count the teachers' lessons and nobody else's (the four administrators stand on one each).
  PERFORM pg_temp.tko_expect('513o-a D2, unmarked: the teachers'' lessons only', pg_temp.tko_lessons('reporting'), base);
  PERFORM pg_temp.tko_expect('513o-a the history, unmarked: the same', pg_temp.tko_lessons('history'), base);
  PERFORM pg_temp.tko_expect('513o-a four administrators stand on a lesson each',
    (SELECT count(*)::text FROM "CalendarLessonTeachers" t JOIN "Users" u ON u.id = t."teacherId" WHERE t."schoolId" = s AND u.role = 'SCHOOL_ADMIN'), '4');

  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM pg_temp.tko_expect('513o-a D2, rektor marked: her lesson counts, open', pg_temp.tko_lessons('reporting'), 'LA-1=6001:o,' || base);
  PERFORM pg_temp.tko_expect('513o-a the history: the same', pg_temp.tko_lessons('history'), 'LA-1=6001:o,' || base);
  PERFORM pg_temp.tko_mark(6002, true);
  PERFORM pg_temp.tko_mark(6003, true);
  PERFORM pg_temp.tko_mark(6004, true);
  PERFORM pg_temp.tko_expect('513o-a D2, all four marked', pg_temp.tko_lessons('reporting'),
    'LA-1=6001:o,LA-2=6002:o,LA-3=6003:o,LA-4=6004:o,' || base);
  PERFORM pg_temp.tko_expect('513o-a the history, all four marked', pg_temp.tko_lessons('history'),
    'LA-1=6001:o,LA-2=6002:o,LA-3=6003:o,LA-4=6004:o,' || base);

  -- A saved register makes the marked person's lesson reported, as it makes a teacher's.
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt")
  SELECT s, cl.id, pg_temp.tko_id(6021), 'PRESENT', now() FROM "CalendarLessons" cl WHERE cl.note = 'LA-1' AND cl."schoolId" = s;
  PERFORM pg_temp.tko_expect('513o-a a saved register: reported', pg_temp.tko_lessons('reporting'),
    'LA-1=6001:r,LA-2=6002:o,LA-3=6003:o,LA-4=6004:o,' || base);
  PERFORM pg_temp.tko_expect('513o-a and in the history', pg_temp.tko_lessons('history'),
    'LA-1=6001:r,LA-2=6002:o,LA-3=6003:o,LA-4=6004:o,' || base);

  -- The mark taken away: the lesson is nobody's to report (it stays on the timetable).
  PERFORM pg_temp.tko_mark(6002, false);
  PERFORM pg_temp.tko_expect('513o-a full unmarked: LA-2 is nobody''s', pg_temp.tko_lessons('reporting'),
    'LA-1=6001:r,LA-3=6003:o,LA-4=6004:o,' || base);
  PERFORM pg_temp.tko_expect('513o-a also in the history', pg_temp.tko_lessons('history'),
    'LA-1=6001:r,LA-3=6003:o,LA-4=6004:o,' || base);
  PERFORM pg_temp.tko_expect('513o-a and LA-2 is still on the timetable with her',
    (SELECT count(*)::text FROM "CalendarLessonTeachers" t JOIN "CalendarLessons" cl ON cl.id = t."calendarLessonId" WHERE cl.note = 'LA-2' AND t."teacherId" = pg_temp.tko_id(6002)), '1');

  -- An inactive marked person: D2 asks who is active (isActive), the history who was active when the lesson was over (the periods): a
  -- lesson that was over before they left counts in the history and not in D2.
  UPDATE "Users" SET "isActive" = false WHERE id = pg_temp.tko_id(6003);
  PERFORM pg_temp.tko_expect('513o-a inactive and still marked', (SELECT teaches::text FROM "Users" WHERE id = pg_temp.tko_id(6003)), 'true');
  PERFORM pg_temp.tko_expect('513o-a D2: an inactive marked person''s lesson is not counted', pg_temp.tko_lessons('reporting'),
    'LA-1=6001:r,LA-4=6004:o,' || base);
  PERFORM pg_temp.tko_expect('513o-a the history: a lesson over before they left is still theirs', pg_temp.tko_lessons('history'),
    'LA-1=6001:r,LA-3=6003:o,LA-4=6004:o,' || base);
  UPDATE "Users" SET "isActive" = true WHERE id = pg_temp.tko_id(6003);

  -- A läsare on a lesson: the mark cannot stand, so the lesson is nobody's (and a row that says teaches is zeroed first).
  l := pg_temp.tko_lesson('LA-X', pg_temp.tko_today() - 10, 10, 6006);
  PERFORM pg_temp.tko_claim(6002);
  UPDATE "Users" SET teaches = true WHERE id = pg_temp.tko_id(6006);
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.tko_expect('513o-a the läsare''s mark is zeroed', (SELECT teaches::text FROM "Users" WHERE id = pg_temp.tko_id(6006)), 'false');
  PERFORM pg_temp.tko_expect('513o-a the läsare''s lesson is not counted by D2', (SELECT count(*)::text FROM app.reporting_lessons(s, pg_temp.tko_today() - 30, pg_temp.tko_today(), clock_timestamp()) r WHERE r.lesson_id = l), '0');
  PERFORM pg_temp.tko_expect('513o-a nor by the history', (SELECT count(*)::text FROM app.absence_stats_lessons(s, pg_temp.tko_today() - 30, pg_temp.tko_today(), clock_timestamp()) r WHERE r.lesson_id = l), '0');
  -- A pupil or a guardian listed on a lesson: no, as before.
  UPDATE "CalendarLessonTeachers" SET "teacherId" = pg_temp.tko_id(6021) WHERE "calendarLessonId" = l;
  PERFORM pg_temp.tko_expect('513o-a a pupil on a lesson counts for nobody', (SELECT count(*)::text FROM app.reporting_lessons(s, pg_temp.tko_today() - 30, pg_temp.tko_today(), clock_timestamp()) r WHERE r.lesson_id = l), '0');
  RAISE NOTICE 'tk 513o-a: the two lesson functions';
END $$;
ROLLBACK;

-- 513o-b and 513o-c. RETROACTIVITY, the night's count and the reminder, as one story. The school turned the reminders on sixty days ago (the
-- switch's date is the trigger's, so the row is written with the triggers off); rektor is marked today and has stood on lessons for months.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.tko_school();
  today_ date := pg_temp.tko_today();
  pday date := pg_temp.tko_today() + CASE extract(isodow FROM pg_temp.tko_today()) WHEN 6 THEN 2 WHEN 7 THEN 1 ELSE 0 END;
  r text;
  led int;
BEGIN
  IF s IS NULL THEN RAISE EXCEPTION 'tk 513o: rls-larm-school is not there; fixtures did not run'; END IF;
  -- Rektor's lessons from before today: 3 days ago (the fixture's LA-1), 25, 35, 80 and 95 days ago.
  PERFORM pg_temp.tko_lesson('LA-R25', today_ - 25, 8, 6001);
  PERFORM pg_temp.tko_lesson('LA-R35', today_ - 35, 8, 6001);
  PERFORM pg_temp.tko_lesson('LA-R80', today_ - 80, 8, 6001);
  PERFORM pg_temp.tko_lesson('LA-R95', today_ - 95, 8, 6001);
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "teacherRemindersOn", "rektorDigest", "rektorDigestOn", "updatedAt")
  VALUES (s, true, today_ - 60, false, NULL, now());
  PERFORM set_config('session_replication_role', 'origin', true);

  -- The night before the mark: the teachers' days only.
  PERFORM pg_temp.tko_expect('513o-b unmarked: the night writes the three days of the teachers',
    (SELECT written || '/' || removed || '/' || teachers || '/' || held || '/' || reported FROM app.reporting_compute(s, today_ - 1)), '3/0/2/3/1');
  PERFORM pg_temp.tko_expect('513o-b rektor has no day', pg_temp.tko_days(6001), '');

  -- The first night after the mark: the 90 days up to and including yesterday are rewritten, so the lessons of the last 90 days count as
  -- held (and, with no saved register, as not reported): 3, 25, 35 and 80 days ago. The one 95 days ago is before the window.
  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM pg_temp.tko_expect('513o-b marked: the first night writes her four days',
    (SELECT written || '/' || removed || '/' || teachers || '/' || held || '/' || reported FROM app.reporting_compute(s, today_ - 1)), '4/0/3/7/1');
  PERFORM pg_temp.tko_expect('513o-b they are 3, 25, 35 and 80 days ago (RETROACTIVITY: the mark counts what she taught before it)', pg_temp.tko_days(6001), '3,25,35,80');
  PERFORM pg_temp.tko_expect('513o-b none of them reported (no register saved)',
    (SELECT sum(d.reported)::text FROM "TeacherReportingDays" d WHERE d."teacherId" = pg_temp.tko_id(6001)), '0');
  PERFORM pg_temp.tko_expect('513o-b a second night changes nothing',
    (SELECT written || '/' || removed FROM app.reporting_compute(s, today_ - 1)), '0/0');

  -- 513o-c. The reminder: looks back at most 30 days and not before the switch was turned on (sixty days ago here), and not at a lesson
  -- less than two days old (the limit): the teachers are reminded of their unreported lesson, rektor of two (25 and 3 days ago), once.
  PERFORM pg_temp.tko_expect('513o-c the reminders of the day: the teachers and the marked rektor (two lessons, not the 35 or 80 days old)',
    (SELECT string_agg(pg_temp.tko_who(r.user_id) || '=' || (r.meta ->> 'count') || '/' || (r.meta ->> 'limitDays'), ',' ORDER BY pg_temp.tko_who(r.user_id)) FROM app.reporting_remind(s, pday) r),
    '6001=2/2,6010=1/2,6011=1/2');
  PERFORM pg_temp.tko_expect('513o-c a LESSON_REPORT_REMINDER notification is written to the marked rektor',
    (SELECT count(*)::text FROM "Notifications" n WHERE n."userId" = pg_temp.tko_id(6001) AND n.type = 'LESSON_REPORT_REMINDER'), '1');
  PERFORM pg_temp.tko_expect('513o-c and to nobody who is no teacher and unmarked',
    (SELECT count(*)::text FROM "Notifications" n WHERE n."userId" IN (pg_temp.tko_id(6002), pg_temp.tko_id(6003), pg_temp.tko_id(6004)) AND n.type = 'LESSON_REPORT_REMINDER'), '0');
  PERFORM pg_temp.tko_expect('513o-c the ledger holds one row for each of the four lessons reminded of',
    (SELECT count(*)::text FROM "ReportingReminders" x WHERE x."schoolId" = s), '4');
  PERFORM pg_temp.tko_expect('513o-c a second pass reminds nobody again', (SELECT count(*)::text FROM app.reporting_remind(s, pday)), '0');

  -- The mark taken away: the days go the night after, and the history before the first night is final in the other direction (they were
  -- inside the window, so they are removed).
  PERFORM pg_temp.tko_mark(6001, false);
  PERFORM pg_temp.tko_expect('513o-b unmarked: the next night removes her four days',
    (SELECT written || '/' || removed || '/' || teachers || '/' || held FROM app.reporting_compute(s, today_ - 1)), '0/4/2/3');
  PERFORM pg_temp.tko_expect('513o-b and she has none', pg_temp.tko_days(6001), '');
  RAISE NOTICE 'tk 513o-b/c: retroactivity and the reminder';
END $$;
ROLLBACK;

-- 513o-d. The digest of a week well in the past (so that no lesson of the fixture is in it): teacher 1 held a lesson on its Tuesday and rektor on
-- its Wednesday. The sum of the week counts the marked rektor as a teacher, and the notice goes to rektor and full (the two profiles that
-- receive it), never to a marked schemaläggare or expedition.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.tko_school();
  p_start date := date_trunc('week', pg_temp.tko_today())::date - 28;
  p_end date;
  who text;
BEGIN
  IF s IS NULL THEN RAISE EXCEPTION 'tk 513o: rls-larm-school is not there; fixtures did not run'; END IF;
  p_end := p_start + 6;
  PERFORM pg_temp.tko_lesson('DG-T1', p_start + 1, 8, 6010);
  PERFORM pg_temp.tko_lesson('DG-R', p_start + 2, 8, 6001);
  PERFORM pg_temp.tko_lesson('DG-3', p_start + 3, 8, 6003);
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "teacherRemindersOn", "rektorDigest", "rektorDigestOn", "updatedAt")
  VALUES (s, false, NULL, true, pg_temp.tko_today() - 60, now());
  PERFORM set_config('session_replication_role', 'origin', true);

  PERFORM app.reporting_compute(s, p_end);
  PERFORM pg_temp.tko_expect('513o-d unmarked: only the teacher''s lesson is in the week',
    (SELECT coalesce(sum(d.held), 0) || '/' || count(DISTINCT d."teacherId") FROM "TeacherReportingDays" d WHERE d."schoolId" = s AND d.day BETWEEN p_start AND p_end), '1/1');
  PERFORM pg_temp.tko_expect('513o-d the notice goes to rektor and full, with the teacher''s lesson',
    (SELECT string_agg(pg_temp.tko_who(r.user_id) || '=' || (r.meta ->> 'held') || '/' || (r.meta ->> 'reported') || '/' || (r.meta ->> 'teachers'), ',' ORDER BY pg_temp.tko_who(r.user_id))
       FROM app.reporting_digest(s, p_start, p_end) r), '6001=1/0/1,6002=1/0/1');

  -- The same week again, with rektor and the schemaläggare marked: the sum counts their lessons (a week's ledger row is the first one's,
  -- so it and the notices go and the week is asked for again).
  DELETE FROM "ReportingDigests" WHERE "schoolId" = s;
  DELETE FROM "Notifications" WHERE "schoolId" = s AND type = 'REPORTING_RATE_DIGEST';
  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM pg_temp.tko_mark(6003, true);
  PERFORM pg_temp.tko_expect('513o-d the night after the marks counts their days',
    (SELECT written || '/' || removed || '/' || teachers FROM app.reporting_compute(s, p_end)), '2/0/3');
  PERFORM pg_temp.tko_expect('513o-d the week now has three lessons of three teachers',
    (SELECT sum(d.held) || '/' || count(DISTINCT d."teacherId") FROM "TeacherReportingDays" d WHERE d."schoolId" = s AND d.day BETWEEN p_start AND p_end), '3/3');
  PERFORM pg_temp.tko_expect('513o-d the digest counts them, and goes to the same two (the marked schemaläggare is no recipient, the marked rektor already was)',
    (SELECT string_agg(pg_temp.tko_who(r.user_id) || '=' || (r.meta ->> 'held') || '/' || (r.meta ->> 'reported') || '/' || (r.meta ->> 'teachers'), ',' ORDER BY pg_temp.tko_who(r.user_id))
       FROM app.reporting_digest(s, p_start, p_end) r), '6001=3/0/3,6002=3/0/3');
  PERFORM pg_temp.tko_expect('513o-d the ledger says two recipients', (SELECT string_agg("recipients" || '/' || teachers || '/' || held, ',') FROM "ReportingDigests" WHERE "schoolId" = s), '2/3/3');
  FOREACH who IN ARRAY ARRAY['6003', '6004', '6010'] LOOP
    PERFORM pg_temp.tko_expect('513o-d ' || who || ' is sent no digest',
      (SELECT count(*)::text FROM "Notifications" n WHERE n."userId" = pg_temp.tko_id(who::int) AND n.type = 'REPORTING_RATE_DIGEST'), '0');
  END LOOP;
  RAISE NOTICE 'tk 513o-d: the digest';
END $$;
ROLLBACK;

-- 513o-e. The history's month (D6). A month well in the past, with the pupils' enrolments moved back to the start of the year (a trigger writes
-- them on the day the fixture was made, and the school row of a month asks for five pupils enrolled in it). Teacher 1, rektor and the
-- schemaläggare each held one lesson in it.
BEGIN;
DO $$
DECLARE
  s uuid := pg_temp.tko_school();
  m_first date := date_trunc('month', pg_temp.tko_today() - 40)::date;
  m_last date := (date_trunc('month', pg_temp.tko_today() - 40) + interval '1 month')::date - 1;
  row_ text;
BEGIN
  IF s IS NULL THEN RAISE EXCEPTION 'tk 513o: rls-larm-school is not there; fixtures did not run'; END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE "StudentEnrollments" SET "validFrom" = pg_temp.tko_today() - 120 WHERE "schoolId" = s;
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.tko_lesson('LA-H1', m_first + 9, 8, 6010);
  PERFORM pg_temp.tko_lesson('LA-H2', m_first + 10, 8, 6001);
  PERFORM pg_temp.tko_lesson('LA-H3', m_first + 11, 8, 6003);
  -- A saved register on the rektor's lesson.
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt")
  SELECT s, cl.id, pg_temp.tko_id(6021), 'PRESENT', now() FROM "CalendarLessons" cl WHERE cl.note = 'LA-H2' AND cl."schoolId" = s;

  PERFORM app.absence_stats_month(s, m_first, m_last);
  SELECT a."lessonsHeld" || '/' || a."lessonsReported" INTO row_ FROM "AbsenceStatsMonths" a WHERE a."schoolId" = s AND a."studentGroupId" IS NULL AND a."month" = m_first;
  PERFORM pg_temp.tko_expect('513o-e unmarked: the month holds the teacher''s lesson only', row_, '1/0');

  PERFORM pg_temp.tko_mark(6001, true);
  PERFORM app.absence_stats_month(s, m_first, m_last);
  SELECT a."lessonsHeld" || '/' || a."lessonsReported" INTO row_ FROM "AbsenceStatsMonths" a WHERE a."schoolId" = s AND a."studentGroupId" IS NULL AND a."month" = m_first;
  PERFORM pg_temp.tko_expect('513o-e rektor marked: her lesson is held and reported (a register is saved), the schemaläggare''s is not counted', row_, '2/1');

  PERFORM pg_temp.tko_mark(6003, true);
  PERFORM app.absence_stats_month(s, m_first, m_last);
  SELECT a."lessonsHeld" || '/' || a."lessonsReported" INTO row_ FROM "AbsenceStatsMonths" a WHERE a."schoolId" = s AND a."studentGroupId" IS NULL AND a."month" = m_first;
  PERFORM pg_temp.tko_expect('513o-e both marked: three lessons held, one reported', row_, '3/1');

  -- Asked again after the mark is taken away the same month is counted as it is then (what D6's job asks of an open month; it does not
  -- ask for a month it has stored, which is why a person marked today does not change a closed month of the history).
  PERFORM pg_temp.tko_mark(6003, false);
  PERFORM app.absence_stats_month(s, m_first, m_last);
  SELECT a."lessonsHeld" || '/' || a."lessonsReported" INTO row_ FROM "AbsenceStatsMonths" a WHERE a."schoolId" = s AND a."studentGroupId" IS NULL AND a."month" = m_first;
  PERFORM pg_temp.tko_expect('513o-e the schemaläggare unmarked, the month asked again: hers is gone', row_, '2/1');
  RAISE NOTICE 'tk 513o-e: the history''s month';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Dörrvakten (20270220090000), ägarsidan: 515o–519o. Sektionerna 515–519 i rls-policies.sql håller vaktens text, rättigheterna
-- och svaret under varje inställning utan rader. Här planterar ägaren raderna, så att dörren har något att göra, och visar
-- två saker för var och en av de sex dörrarna: att jobbets dörr (inga claims) gör sitt arbete, och att ingen inloggning gör
-- det, huvudmannens läsare och kommunadministratören lika lite som en person eller en session som bara bär en inställning.
-- Ett svar är dörrens svar, ett lodrätt streck och vad som hände med raderna; en nekning är 'E:<kod>'. Varje scenario körs i
-- en egen rullad transaktion, så att en dörr som stänger en rad inte tar den från nästa inloggning. Allt rullas tillbaka.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.dv_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'dörrvakt %: got\n%\nwanted\n%', p_label, p_got, p_want;
  END IF;
END $f$;

-- Ett anrop som en viss session, i en egen rullad transaktion; svaret är dörrens (eller 'E:<kod>'), och p_effect, om den ges,
-- läses efteråt som ägaren: ' | ' och dess värde.
CREATE FUNCTION pg_temp.dv_scn(p_sql text, p_effect text DEFAULT NULL, p_claims text DEFAULT '', p_sub text DEFAULT '', p_chosen text DEFAULT '',
                               p_sync text DEFAULT '', p_service text DEFAULT '') RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE
  got text;
  eff text := '';
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', p_claims, true);
    PERFORM set_config('request.jwt.claim.sub', p_sub, true);
    PERFORM set_config('app.chosen_school_id', p_chosen, true);
    PERFORM set_config('app.sync_school_id', p_sync, true);
    PERFORM set_config('app.service_school_id', p_service, true);
    BEGIN
      EXECUTE p_sql INTO got;
      got := coalesce(got, 'NULL');
    EXCEPTION WHEN OTHERS THEN
      got := 'E:' || SQLSTATE;
    END;
    IF p_effect IS NOT NULL THEN EXECUTE p_effect INTO eff; END IF;
    RAISE EXCEPTION 'rollback' USING ERRCODE = 'TF999';
  EXCEPTION WHEN SQLSTATE 'TF999' THEN NULL;
  END;
  RETURN got || CASE WHEN p_effect IS NULL THEN '' ELSE ' | ' || eff END;
END $f$;

-- De inloggningar som inte är en person med Users-rad: huvudmannens läsare vid p_roller-skolan, kommunadministratören utan skola
-- och de inställningar en session kan bära (claims som {}, null, bara en roll, ett ensamt subjekt, claims och subjekt). 'blank'
-- är claims av ett enda mellanslag, som app.current_user_id() läser som JSON och därför kastar 22P02 för.
CREATE FUNCTION pg_temp.dv_logins(p_roller text) RETURNS TABLE (label text, claims text, sub text, chosen text, blank boolean)
LANGUAGE sql AS $f$
  SELECT * FROM (VALUES
    ('the huvudman''s reader at the roller school', '{"sub":"fe000000-0000-4000-8000-000000000260","role":"authenticated"}', '', p_roller, false),
    ('the kommunadministratör, no school chosen', '{"sub":"fe000000-0000-4000-8000-000000000261","role":"authenticated"}', '', '', false),
    ('claims {}', '{}', '', '', false),
    ('claims null', 'null', '', '', false),
    ('claims with a role only', '{"role":"authenticated"}', '', '', false),
    ('a lone subject setting', '', 'fe000000-0000-4000-8000-000000000260', '', false),
    ('claims and a subject', '{"sub":"fe000000-0000-4000-8000-000000000260","role":"authenticated"}', 'fe000000-0000-4000-8000-000000000260', '', false),
    ('claims of one space', ' ', '', '', true)
  ) AS v(label, claims, sub, chosen, blank)
$f$;

-- ---------------------------------------------------------------------------
-- 515o: app.cover_requests_settle. En vikarieförfrågan hos primärskolan har gått ut. Jobbets dörr stänger den och svarar med
-- vem som skickade den (authId och profil, för aviseringen). Ingen inloggning stänger den: varje en nekas (CR403) och
-- förfrågan står kvar OPEN.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  me uuid; me_auth text; me_profile text; t1 uuid; t2 uuid;
  l uuid; a uuid; r uuid;
  asks text; sees text; w record;
BEGIN
  SELECT u.id, u."authId"::text, u."adminProfile"::text INTO me, me_auth, me_profile FROM "Users" u
   WHERE u."schoolId" = ps AND u.role = 'SCHOOL_ADMIN' AND u."isActive" AND u."authId" IS NOT NULL
     AND 'DRIFT' = ANY (app.admin_profile_writes(u."adminProfile")) ORDER BY u."authId" LIMIT 1;
  SELECT id INTO t1 FROM "Users" WHERE "schoolId" = ps AND role = 'TEACHER' AND "isActive" ORDER BY "authId" LIMIT 1;
  SELECT id INTO t2 FROM "Users" WHERE "schoolId" = ps AND role = 'TEACHER' AND "isActive" AND id <> t1 ORDER BY "authId" LIMIT 1;
  IF me IS NULL OR t1 IS NULL OR t2 IS NULL OR roller IS NULL THEN RAISE EXCEPTION 'dörrvakt 515o: the fixture people did not resolve'; END IF;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (ps, (SELECT id FROM "Subjects" WHERE "schoolId" = ps ORDER BY id LIMIT 1),
          (SELECT id FROM "StudentGroups" WHERE "schoolId" = ps ORDER BY id LIMIT 1),
          DATE '2097-03-01', timestamptz '2097-03-01 08:00 UTC', timestamptz '2097-03-01 09:00 UTC', now()) RETURNING id INTO l;
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (ps, l, t1, 'LEAD');
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt")
  VALUES (ps, t1, timestamptz '2097-02-28 00:00 UTC', timestamptz '2097-03-05 00:00 UTC') RETURNING id INTO a;
  INSERT INTO "CoverRequests" ("schoolId", "requestedByUserId", "expiresAt") VALUES (ps, me, now() + interval '1 second') RETURNING id INTO r;
  INSERT INTO "CoverRequestLessons" ("schoolId", "requestId", "absenceId", "calendarLessonId") VALUES (ps, r, a, l);
  INSERT INTO "CoverRequestRecipients" ("schoolId", "requestId", "userId") VALUES (ps, r, t2);
  PERFORM pg_sleep(1.3);   -- tiden är ute enligt databasens klocka
  asks := format($q$SELECT count(*)::text || ' ' || coalesce(string_agg(s."outcome" || ':' || (s."senderAuthId" = %L::uuid)::text || ':' || s."senderProfile"::text, ',' ORDER BY s."requestId"), '-') AS a
                      FROM app.cover_requests_settle() s WHERE s."requestId" = %L$q$, me_auth, r);
  sees := format($q$SELECT status::text FROM "CoverRequests" WHERE id = %L$q$, r);

  -- Jobbets dörr: inga claims, eller de tomma strängar en poolad anslutning läser efter någon annans transaktion.
  PERFORM pg_temp.dv_expect('515o the door settles the request and names its sender', pg_temp.dv_scn(asks, sees), '1 EXPIRED:true:' || me_profile || ' | EXPIRED');
  -- Ingen inloggning: förfrågan står kvar, och inga rader ges.
  FOR w IN SELECT * FROM pg_temp.dv_logins(roller::text) LOOP
    PERFORM pg_temp.dv_expect('515o ' || w.label, pg_temp.dv_scn(asks, sees, w.claims, w.sub, w.chosen), 'E:CR403 | OPEN');
  END LOOP;
  PERFORM pg_temp.dv_expect('515o the administrator who sent it', pg_temp.dv_scn(asks, sees, json_build_object('sub', me_auth)::text), 'E:CR403 | OPEN');
  PERFORM pg_temp.dv_expect('515o the administrator who sent it, as a lone subject setting', pg_temp.dv_scn(asks, sees, '', me_auth), 'E:CR403 | OPEN');
  -- Dörren gör hela sitt arbete för jobbet: förfrågan är stängd och står inte kvar i nästa pass.
  PERFORM pg_temp.dv_expect('515o the request is settled by the door and not again',
                            pg_temp.dv_scn(format($q$SELECT x.a || '/' || y.b
                                                      FROM (%s) x,
                                                           LATERAL (SELECT count(*)::text AS b FROM app.cover_requests_settle() s2 WHERE s2."requestId" = %L) y$q$, asks, r), sees),
                            '1 EXPIRED:true:' || me_profile || '/0 | EXPIRED');
  RAISE NOTICE 'dörrvakt 515o: the door settles a request for the job, and no login does';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 516o: app.crisis_settle. Två larm har stått öppna längre än de kan (ett skarpt i 13 timmar, en övning i 4) och ett skarpt har
-- stått i en timme. Jobbets dörr avslutar de två (autoEnded), och svarar med alla skolors antal: det är det som gör att en
-- inloggning inte ska få fråga. Ingen inloggning avslutar något: KL403, och alla tre står öppna.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  led uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-ledighet');
  -- En övning i taget per skola: skolan får vara en som inte har någon öppen (fixturernas egen gamla står hos en annan).
  drill_school uuid := (SELECT s.id FROM "Schools" s WHERE s.id NOT IN (SELECT "schoolId" FROM "CrisisAlarms" WHERE "endedAt" IS NULL AND mode = 'DRILL')
                           ORDER BY s.slug COLLATE "C" LIMIT 1);
  me uuid; me_auth text; rut uuid;
  a1 uuid; a2 uuid; a3 uuid;
  due bigint;
  asks text; sees text; w record;
BEGIN
  SELECT u.id, u."authId"::text INTO me, me_auth FROM "Users" u
   WHERE u."schoolId" = ps AND u.role = 'SCHOOL_ADMIN' AND u."isActive" AND u."authId" IS NOT NULL ORDER BY u."authId" LIMIT 1;
  SELECT id INTO rut FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000950';
  IF me IS NULL OR rut IS NULL OR roller IS NULL OR led IS NULL THEN RAISE EXCEPTION 'dörrvakt 516o: the fixture people did not resolve'; END IF;
  INSERT INTO "CrisisAlarms" ("schoolId", kind, mode, "startedAt", "startedByUserId", "listsSealedAt")
  VALUES (ps, 'EVACUATION', 'LIVE', now() - interval '13 hours', me, now() - interval '13 hours') RETURNING id INTO a1;
  INSERT INTO "CrisisAlarms" ("schoolId", kind, mode, "startedAt", "startedByUserId", "listsSealedAt")
  VALUES (drill_school, 'EVACUATION', 'DRILL', now() - interval '4 hours', NULL, now() - interval '4 hours') RETURNING id INTO a2;
  INSERT INTO "CrisisAlarms" ("schoolId", kind, mode, "startedAt", "startedByUserId", "listsSealedAt")
  VALUES (led, 'EVACUATION', 'LIVE', now() - interval '1 hour', rut, now() - interval '1 hour') RETURNING id INTO a3;
  -- Hur många som står öppna längre än de kan i hela databasen (fixturernas egna gamla larm hör till dem).
  SELECT count(*) INTO due FROM "CrisisAlarms" x
   WHERE x."endedAt" IS NULL AND x."startedAt" < clock_timestamp() - CASE x."mode" WHEN 'LIVE' THEN interval '12 hours' ELSE interval '3 hours' END;
  asks := 'SELECT app.crisis_settle()::text';
  sees := format($q$SELECT string_agg(CASE WHEN x."endedAt" IS NULL THEN 'open' ELSE 'ended' END || CASE WHEN x."autoEnded" THEN '+auto' ELSE '' END, ',' ORDER BY x."startedAt")
                      FROM "CrisisAlarms" x WHERE x.id IN (%L, %L, %L)$q$, a1, a2, a3);

  PERFORM pg_temp.dv_expect('516o the door ends the two that stood too long, and not the third',
                            pg_temp.dv_scn(asks, sees), due || ' | ended+auto,ended+auto,open');
  FOR w IN SELECT * FROM pg_temp.dv_logins(roller::text) LOOP
    PERFORM pg_temp.dv_expect('516o ' || w.label, pg_temp.dv_scn(asks, sees, w.claims, w.sub, w.chosen), 'E:KL403 | open,open,open');
  END LOOP;
  PERFORM pg_temp.dv_expect('516o the administrator', pg_temp.dv_scn(asks, sees, json_build_object('sub', me_auth)::text), 'E:KL403 | open,open,open');
  PERFORM pg_temp.dv_expect('516o the administrator, as a lone subject setting', pg_temp.dv_scn(asks, sees, '', me_auth), 'E:KL403 | open,open,open');
  IF due < 2 THEN RAISE EXCEPTION 'dörrvakt 516o: the door was asked to end % alarms, not at least the two planted', due; END IF;
  RAISE NOTICE 'dörrvakt 516o: the door ends alarms for the job (% in all), and no login does', due;
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 517o: app.leave_requests_tell_new_mentors. Skolan på rls-ledighet delegerar till mentorn först nu, så fixturens tidigare
-- ansökan (Gustavs) är skyldig Cecilia en notis. Dörrarna för det som körs utan inloggning (synkens principal, integrations-
-- nyckelns) och personens egen (skolans lärare) skriver den. Ingen inloggning utan personrad gör det, inte heller bredvid en
-- principalinställning: det var luckan. Svaret är antalet notiser dörren gav, och vad som hände är antalet skrivna för ansökan.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  led uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-ledighet');
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  req uuid; asks text; sees text; w record;
  anna constant text := '00000000-0000-4000-8000-000000000951';
  p text;
BEGIN
  IF led IS NULL OR roller IS NULL THEN RAISE EXCEPTION 'dörrvakt 517o: the fixture schools did not resolve'; END IF;
  INSERT INTO "LeaveDelegationDecisions" ("schoolId", "mentorMaxSchoolDays") VALUES (led, 3);
  SELECT id INTO req FROM "LeaveRequests" WHERE "schoolId" = led AND reason = 'rls fixture tidigare';
  IF req IS NULL THEN RAISE EXCEPTION 'dörrvakt 517o: the fixture''s earlier request is missing'; END IF;
  asks := 'SELECT count(*)::text FROM app.leave_requests_tell_new_mentors()';
  sees := format($q$SELECT count(*)::text FROM "Notifications" WHERE "schoolId" = %L AND type::text = 'LEAVE_REQUESTED' AND meta ->> 'leaveRequestId' = %L$q$, led, req);

  -- De tre dörrar som finns: synkens principal och integrationsnyckelns (inga claims, eller de tomma strängar en poolad
  -- anslutning läser), och personen med Users-rad (skolans lärare).
  PERFORM pg_temp.dv_expect('517o the sync principal tells the mentor', pg_temp.dv_scn(asks, sees, '', '', '', led::text), '1 | 1');
  PERFORM pg_temp.dv_expect('517o the integration key''s principal tells the mentor', pg_temp.dv_scn(asks, sees, '', '', '', '', led::text), '1 | 1');
  PERFORM pg_temp.dv_expect('517o a member of the staff tells the mentor', pg_temp.dv_scn(asks, sees, json_build_object('sub', anna)::text), '1 | 1');
  -- Ingen inloggning utan personrad, med eller utan en principalinställning bredvid.
  FOR w IN SELECT * FROM pg_temp.dv_logins(roller::text) LOOP
    PERFORM pg_temp.dv_expect('517o ' || w.label, pg_temp.dv_scn(asks, sees, w.claims, w.sub, w.chosen),
                              CASE WHEN w.blank THEN 'E:22P02 | 0' ELSE '0 | 0' END);
    PERFORM pg_temp.dv_expect('517o ' || w.label || ', beside the sync principal', pg_temp.dv_scn(asks, sees, w.claims, w.sub, w.chosen, led::text),
                              CASE WHEN w.blank THEN 'E:22P02 | 0' ELSE '0 | 0' END);
    PERFORM pg_temp.dv_expect('517o ' || w.label || ', beside the integration key''s principal', pg_temp.dv_scn(asks, sees, w.claims, w.sub, w.chosen, '', led::text),
                              CASE WHEN w.blank THEN 'E:22P02 | 0' ELSE '0 | 0' END);
  END LOOP;
  -- En person bredvid en principal är ingen av dörrarna (och har aldrig varit det), och de två principalerna tillsammans inte heller.
  PERFORM pg_temp.dv_expect('517o a member of the staff beside the sync principal', pg_temp.dv_scn(asks, sees, json_build_object('sub', anna)::text, '', '', led::text), '0 | 0');
  PERFORM pg_temp.dv_expect('517o both principals at once', pg_temp.dv_scn(asks, sees, '', '', '', led::text, led::text), '0 | 0');
  PERFORM pg_temp.dv_expect('517o no principal and no login', pg_temp.dv_scn(asks, sees), '0 | 0');
  -- Notisen skrivs en gång: dörren som skrev den svarar noll nästa gång.
  p := pg_temp.dv_scn($q$SELECT x.a::text || '/' || y.b::text
                           FROM (SELECT count(*) AS a FROM app.leave_requests_tell_new_mentors()) x,
                                LATERAL (SELECT count(*) AS b FROM app.leave_requests_tell_new_mentors()) y$q$, sees, '', '', '', led::text);
  PERFORM pg_temp.dv_expect('517o the notice is written once', p, '1/0 | 1');
  RAISE NOTICE 'dörrvakt 517o: the principals and a member of the staff tell the mentor, no login without a person does';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 518o: app.ss12000_source_secrets. En källa med en hemlighet hos rls-ledighet. Synkens principal (inga claims) och skolans
-- administratör läser den; ingen annan inloggning gör det, och bredvid synkens inställning nekas varje inloggning (SS403),
-- också en utan personrad. Det var luckan: den släppte in huvudmannens läsare där.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  led uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-ledighet');
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  src uuid; asks text; w record;
  rut constant text := '00000000-0000-4000-8000-000000000950';
  anna constant text := '00000000-0000-4000-8000-000000000951';
BEGIN
  IF led IS NULL OR roller IS NULL THEN RAISE EXCEPTION 'dörrvakt 518o: the fixture schools did not resolve'; END IF;
  INSERT INTO "Ss12000Sources" ("schoolId", name, "baseUrl", "authKind", "tokenUrl", "clientId", "organisationIds")
  VALUES (led, 'dv 518', 'https://api.ist.example/ss12000v2-api/source/SE00100/v2.0', 'OAUTH2_CLIENT_CREDENTIALS',
          'https://skolid.example/connect/token', 'dv518', ARRAY['aaaaaaaa-0000-4000-8000-000000000030']::uuid[]) RETURNING id INTO src;
  INSERT INTO "Ss12000SourceSecrets" ("sourceId", "schoolId", kind, ciphertext, iv, "authTag", "keyId")
  VALUES (src, led, 'CLIENT_SECRET', '\x0102030405'::bytea, decode(repeat('00', 12), 'hex'), decode(repeat('00', 16), 'hex'), 'abcdef0123456789');
  asks := format($q$SELECT count(*)::text FROM app.ss12000_source_secrets(%L)$q$, src);

  -- De två dörrarna: synkens principal utan inloggning, och skolans administratör.
  PERFORM pg_temp.dv_expect('518o the sync principal reads the secret', pg_temp.dv_scn(asks, NULL, '', '', '', led::text), '1');
  PERFORM pg_temp.dv_expect('518o the school''s administrator reads the secret', pg_temp.dv_scn(asks, NULL, json_build_object('sub', rut)::text), '1');
  -- Ingen annan: en lärare på skolan, och varje inloggning utan personrad.
  PERFORM pg_temp.dv_expect('518o a teacher at the school reads nothing', pg_temp.dv_scn(asks, NULL, json_build_object('sub', anna)::text), 'E:SS403');
  FOR w IN SELECT * FROM pg_temp.dv_logins(roller::text) LOOP
    PERFORM pg_temp.dv_expect('518o ' || w.label, pg_temp.dv_scn(asks, NULL, w.claims, w.sub, w.chosen), CASE WHEN w.blank THEN 'E:22P02' ELSE 'E:SS403' END);
    -- Bredvid synkens principal, och bredvid integrationsnyckelns: nekad (blanka claims nekas av vakten, som kommer före JSON-läsningen).
    PERFORM pg_temp.dv_expect('518o ' || w.label || ', beside the sync principal', pg_temp.dv_scn(asks, NULL, w.claims, w.sub, w.chosen, led::text), 'E:SS403');
    PERFORM pg_temp.dv_expect('518o ' || w.label || ', beside the integration key''s principal', pg_temp.dv_scn(asks, NULL, w.claims, w.sub, w.chosen, '', led::text), 'E:SS403');
  END LOOP;
  PERFORM pg_temp.dv_expect('518o the administrator beside the sync principal', pg_temp.dv_scn(asks, NULL, json_build_object('sub', rut)::text, '', '', led::text), 'E:SS403');
  PERFORM pg_temp.dv_expect('518o the integration key''s principal alone', pg_temp.dv_scn(asks, NULL, '', '', '', '', led::text), 'E:SS403');
  PERFORM pg_temp.dv_expect('518o no principal and no login', pg_temp.dv_scn(asks), 'E:SS403');
  RAISE NOTICE 'dörrvakt 518o: the sync principal and the administrator read, no login without a person does';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 519o: app.meal_letter och app.meal_letter_schools. Primärskolan har brevet på (08:30, en köksadress) och en lunch i dag.
-- Jobbets dörr får listan med skolan i och brevet med adressen. Varje inloggning får ingenting: inte huvudmannens läsare, inte
-- skolans administratör och inte en lärare på en annan skola (det var luckan: de fick köksadressen och dagens tal).
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  me_auth text;
  tz text;
  at_ text;
  list_ text; letter_ text; w record;
  anna constant text := '00000000-0000-4000-8000-000000000951';   -- lärare på en annan skola (rls-ledighet)
BEGIN
  SELECT u."authId"::text INTO me_auth FROM "Users" u
   WHERE u."schoolId" = ps AND u.role = 'SCHOOL_ADMIN' AND u."isActive" AND u."authId" IS NOT NULL ORDER BY u."authId" LIMIT 1;
  SELECT "timezone" INTO tz FROM "Schools" WHERE id = ps;
  IF me_auth IS NULL OR roller IS NULL THEN RAISE EXCEPTION 'dörrvakt 519o: the fixture people did not resolve'; END IF;
  INSERT INTO "KitchenSettings" ("schoolId", "cutoffTime", "letterEnabled", "kitchenEmail") VALUES (ps, '08:30', true, 'kok@example.invalid')
    ON CONFLICT ("schoolId") DO UPDATE SET "cutoffTime" = '08:30', "letterEnabled" = true, "kitchenEmail" = 'kok@example.invalid';
  INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  SELECT ps, g.id, current_date, (current_date + time '11:00') AT TIME ZONE tz, (current_date + time '11:30') AT TIME ZONE tz, now()
    FROM "StudentGroups" g WHERE g."schoolId" = ps ORDER BY g.id LIMIT 1;
  at_ := ((current_date + time '08:40') AT TIME ZONE tz)::text;   -- tio minuter efter brytpunkten, i skolans egen tid
  list_ := format($q$SELECT coalesce(bool_or(s.id = %L)::text, 'false') FROM app.meal_letter_schools(%L::timestamptz, 180) s(id)$q$, ps, at_);
  letter_ := format($q$SELECT coalesce(app.meal_letter(%L, current_date) ->> 'email', 'NULL')$q$, ps);

  PERFORM pg_temp.dv_expect('519o the door lists the school whose letter is due', pg_temp.dv_scn(list_), 'true');
  PERFORM pg_temp.dv_expect('519o the door hands over the letter', pg_temp.dv_scn(letter_), 'kok@example.invalid');
  FOR w IN SELECT * FROM pg_temp.dv_logins(roller::text) LOOP
    PERFORM pg_temp.dv_expect('519o the list: ' || w.label, pg_temp.dv_scn(list_, NULL, w.claims, w.sub, w.chosen), 'false');
    PERFORM pg_temp.dv_expect('519o the letter: ' || w.label, pg_temp.dv_scn(letter_, NULL, w.claims, w.sub, w.chosen), 'NULL');
  END LOOP;
  PERFORM pg_temp.dv_expect('519o the list: the school''s administrator', pg_temp.dv_scn(list_, NULL, json_build_object('sub', me_auth)::text), 'false');
  PERFORM pg_temp.dv_expect('519o the letter: the school''s administrator', pg_temp.dv_scn(letter_, NULL, json_build_object('sub', me_auth)::text), 'NULL');
  PERFORM pg_temp.dv_expect('519o the list: a teacher at another school', pg_temp.dv_scn(list_, NULL, json_build_object('sub', anna)::text), 'false');
  PERFORM pg_temp.dv_expect('519o the letter: a teacher at another school', pg_temp.dv_scn(letter_, NULL, json_build_object('sub', anna)::text), 'NULL');
  PERFORM pg_temp.dv_expect('519o the letter: a teacher at another school, as a lone subject setting', pg_temp.dv_scn(letter_, NULL, '', anna), 'NULL');
  RAISE NOTICE 'dörrvakt 519o: the job gets the list and the letter, no login does';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Jobbens övriga dörrar (20270224090000), ägarsidan: 520o–521o. Sektionerna 520–523 i rls-policies.sql håller vaktens text,
-- rättigheterna och svaret under varje inställning utan rader. Här planterar ägaren raderna, så att dörren har något att svara,
-- och visar att jobbets dörr (inga claims) svarar det och att ingen inloggning gör det: de nio LANGUAGE sql-dörrarna svarar
-- inget åt en inloggning, och gallringens dörr nekar (GL403) och skriver ingen körning. Varje scenario körs i en egen rullad
-- transaktion (dv_scn). Allt rullas tillbaka.
-- ---------------------------------------------------------------------------

-- Ett scenario för jobbet, för varje inloggning som inte är en person (dv_logins) och för en person med Users-rad: dörrens svar
-- (och p_effect, om den ges) för jobbet och för alla de andra.
CREATE FUNCTION pg_temp.u12_scn(p_label text, p_roller uuid, p_person text, p_asks text, p_effect text, p_job text, p_login text) RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE
  w record;
BEGIN
  PERFORM pg_temp.dv_expect(p_label || ': the job', pg_temp.dv_scn(p_asks, p_effect), p_job);
  FOR w IN SELECT * FROM pg_temp.dv_logins(p_roller::text) LOOP
    PERFORM pg_temp.dv_expect(p_label || ': ' || w.label, pg_temp.dv_scn(p_asks, p_effect, w.claims, w.sub, w.chosen), p_login);
  END LOOP;
  PERFORM pg_temp.dv_expect(p_label || ': a person', pg_temp.dv_scn(p_asks, p_effect, json_build_object('sub', p_person)::text), p_login);
  PERFORM pg_temp.dv_expect(p_label || ': a person, as a lone subject setting', pg_temp.dv_scn(p_asks, p_effect, '', p_person), p_login);
  -- Synkens och integrationsnyckelns principal ensamma släpps in som jobbet (Dörrvaktens beslut 5, och 521 för de 28 plpgsql-dörrarna):
  -- en sql-dörr vars villkor också nekade dem skulle bryta dem, och inget annat prov frågar de nio efter det.
  PERFORM pg_temp.dv_expect(p_label || ': the sync principal alone', pg_temp.dv_scn(p_asks, p_effect, '', '', '', p_roller::text), p_job);
  PERFORM pg_temp.dv_expect(p_label || ': the integration key''s principal alone', pg_temp.dv_scn(p_asks, p_effect, '', '', '', '', p_roller::text), p_job);
END $f$;

-- ---------------------------------------------------------------------------
-- 520o: de nio sql-dörrarna, och personens. Primärskolan har en push-token, en avanmälan, en bevakning på, en rapporteringsvecka
-- att skicka, en lektion i dag (så att den kommer med på rapporteringslistan), en jobbkörning och ett jobbanspråk; gallringsskolan
-- står på nattlistan. Jobbet får dem; ingen inloggning får något, och jobbanspråket förblir öppet. login_is_held_elsewhere vänder
-- på det: en inloggning får svaret, jobbet inget.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  gs uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-gallring-school');
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  person text;
  u uuid;
BEGIN
  SELECT u2."authId"::text, u2.id INTO person, u FROM "Users" u2
   WHERE u2."schoolId" = ps AND u2.role = 'SCHOOL_ADMIN' AND u2."isActive" AND u2."authId" IS NOT NULL ORDER BY u2."authId" LIMIT 1;
  IF person IS NULL OR roller IS NULL OR gs IS NULL THEN RAISE EXCEPTION 'jobbdörrar 520o: the fixture people did not resolve'; END IF;

  INSERT INTO "DevicePushTokens" ("schoolId", "userId", token, platform) VALUES (ps, u, 'ExponentPushToken[u12-520o]', 'IOS');
  INSERT INTO "NotificationOptOuts" ("userId", "schoolId", type) VALUES (u, ps, 'LESSON_CANCELLED');
  -- The date a switch was turned on is written by a trigger (today), so the weeks due are asked of a day two weeks on.
  INSERT INTO "AbsenceWatchSettings" ("schoolId", enabled) VALUES (ps, true) ON CONFLICT ("schoolId") DO UPDATE SET enabled = true;
  DELETE FROM "AbsenceWatchLimits" WHERE "schoolId" = ps AND "recipientGroup" = 'MENTOR';
  INSERT INTO "AbsenceWatchLimits" ("schoolId", "recipientGroup", kind, basis, percent, "windowDays") VALUES (ps, 'MENTOR', 'SHARE', 'ALL', 10, 14);
  INSERT INTO "ReportingSettings" ("schoolId", "rektorDigest") VALUES (ps, true) ON CONFLICT ("schoolId") DO UPDATE SET "rektorDigest" = true;
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
  VALUES (ps, (SELECT id FROM "Subjects" WHERE "schoolId" = ps ORDER BY id LIMIT 1),
          (SELECT id FROM "StudentGroups" WHERE "schoolId" = ps ORDER BY id LIMIT 1),
          current_date, current_date + time '08:00', current_date + time '09:00', now());
  INSERT INTO "JobRuns" (job, day, "lastStartedAt", "lastFinishedAt") VALUES ('u12-520o', current_date, now(), now());
  INSERT INTO "JobClaims" (job, "schoolId", day, "claimedAt") VALUES ('u12-520o', ps, current_date, now());

  PERFORM pg_temp.u12_scn('520o push_targets', roller, person,
    format($q$SELECT count(*)::text FROM app.push_targets(%L, ARRAY[%L]::uuid[], 'LESSON_CANCELLED', true)$q$, ps, u), NULL, '1', '0');
  PERFORM pg_temp.u12_scn('520o delivery_opt_outs', roller, person,
    format($q$SELECT count(*)::text FROM app.delivery_opt_outs(%L, ARRAY[%L]::uuid[], 'LESSON_CANCELLED')$q$, ps, u), NULL, '1', '0');
  PERFORM pg_temp.u12_scn('520o absence_watch_schools', roller, person,
    format($q$SELECT count(*)::text FROM app.absence_watch_schools() g WHERE g = %L$q$, ps), NULL, '1', '0');
  PERFORM pg_temp.u12_scn('520o absence_watch_digest_due', roller, person,
    format($q$SELECT count(*)::text FROM app.absence_watch_digest_due(%L, current_date + 14) d WHERE d.recipient_group = 'MENTOR'$q$, ps), NULL, '1', '0');
  PERFORM pg_temp.u12_scn('520o gallring_schools', roller, person,
    format($q$SELECT count(*)::text FROM app.gallring_schools() g WHERE g = %L$q$, gs), NULL, '1', '0');
  PERFORM pg_temp.u12_scn('520o reporting_schools', roller, person,
    format($q$SELECT count(*)::text FROM app.reporting_schools() g WHERE g = %L$q$, ps), NULL, '1', '0');
  PERFORM pg_temp.u12_scn('520o reporting_digest_due', roller, person,
    format($q$SELECT count(*)::text FROM app.reporting_digest_due(%L, current_date + 14)$q$, ps), NULL, '1', '0');
  PERFORM pg_temp.u12_scn('520o job_runs_latest', roller, person,
    $q$SELECT count(*)::text FROM app.job_runs_latest() j WHERE j.job = 'u12-520o'$q$, NULL, '1', '0');
  -- A write: the claim is finished for the job and left open for every login (the door answers a row either way).
  PERFORM pg_temp.u12_scn('520o job_claim_finished', roller, person,
    format($q$SELECT count(*)::text FROM (SELECT app.job_claim_finished('u12-520o', %L, current_date, now())) x$q$, ps),
    format($q$SELECT (count(*) FILTER (WHERE "finishedAt" IS NOT NULL))::text FROM "JobClaims" WHERE job = 'u12-520o' AND "schoolId" = %L$q$, ps),
    '1 | 1', '1 | 0');
  -- The person's door: a login is told whether the login is held elsewhere; the job is told nothing.
  PERFORM pg_temp.dv_expect('520o login_is_held_elsewhere: the job',
    pg_temp.dv_scn($q$SELECT coalesce(app.login_is_held_elsewhere('fe000000-0000-4000-8000-000000000240', NULL)::text, 'NULL')$q$), 'NULL');
  PERFORM pg_temp.dv_expect('520o login_is_held_elsewhere: a person',
    pg_temp.dv_scn($q$SELECT coalesce(app.login_is_held_elsewhere('fe000000-0000-4000-8000-000000000240', NULL)::text, 'NULL')$q$, NULL, json_build_object('sub', person)::text), 'true');
  PERFORM pg_temp.dv_expect('520o login_is_held_elsewhere: a lone subject setting',
    pg_temp.dv_scn($q$SELECT coalesce(app.login_is_held_elsewhere('fe000000-0000-4000-8000-000000000240', NULL)::text, 'NULL')$q$, NULL, '', person), 'true');
  PERFORM pg_temp.dv_expect('520o login_is_held_elsewhere: a login that holds nothing, asked about by a login',
    pg_temp.dv_scn($q$SELECT coalesce(app.login_is_held_elsewhere(gen_random_uuid(), NULL)::text, 'NULL')$q$, NULL, '{}'), 'false');
  RAISE NOTICE 'jobbdörrar 520o: the nine sql doors answer the job and no login; the login door answers a login and not the job';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 521o: gallring. Gallringsskolan har avgångna personer som är förfallna. Jobbets dörr öppnar en körning och listar dem (Users.id,
-- authId och om de har ett eget login att radera); ingen inloggning gör det: GL403, och ingen körning skrivs. Och historikens
-- egen vakt (TL403) står kvar bakom dörren: med en körning öppen och en person i sessionen nekas ett DELETE av en tjänsts historik,
-- medan det går utan person. Det var det avsnitt 83 prövade genom dörren förut; dörren stoppar nu personen före historiken.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  gs uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-gallring-school');
  roller uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-000000000115');
  person text;
  runs bigint := (SELECT count(*) FROM "GallringRuns");
  run uuid;
  deleted bigint;
BEGIN
  SELECT u2."authId"::text INTO person FROM "Users" u2
   WHERE u2."schoolId" = ps AND u2.role = 'SCHOOL_ADMIN' AND u2."isActive" AND u2."authId" IS NOT NULL ORDER BY u2."authId" LIMIT 1;
  IF person IS NULL OR roller IS NULL OR gs IS NULL THEN RAISE EXCEPTION 'jobbdörrar 521o: the fixture people did not resolve'; END IF;
  PERFORM pg_temp.u12_scn('521o gallring_begin and the people due', roller, person,
    format($q$SELECT (count(*) > 0)::text FROM app.gallring_departed_due(app.gallring_begin(%L, now()), 5)$q$, gs),
    $q$SELECT count(*)::text FROM "GallringRuns"$q$,
    'true | ' || (runs + 1), 'E:GL403 | ' || runs);

  -- The history's guard behind the door: a run is open, and the session carries a person.
  run := app.gallring_begin(gs, now());
  PERFORM set_config('app.gallring', gs::text, true);   -- what gallring_purge sets for the batch that deletes the history
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-000000000081')::text, true);
  BEGIN
    DELETE FROM "TeacherEmploymentLogs" WHERE "schoolId" = gs;
    RAISE EXCEPTION 'jobbdörrar 521o: a person''s session deleted the tjänst history while a run was open';
  EXCEPTION WHEN SQLSTATE 'TL403' THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM "TeacherEmploymentLogs" WHERE "schoolId" = gs;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  IF deleted < 1 THEN RAISE EXCEPTION 'jobbdörrar 521o: the job''s session, with a run open, deleted nothing (the control)'; END IF;
  PERFORM set_config('app.gallring', '', true);
  RAISE NOTICE 'jobbdörrar 521o: the job opens a run and lists the people due, no login does; the history''s guard stands behind the door';
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Behörighet som i ett annat ämne (20270225090000), section 544o: what only the owner may do or see. The sections 540-544 of
-- rls-policies.sql ran as the API's role under row security; here row security does not stand in the way, so what refuses is the
-- database's own shape and nothing else. The owner makes the subjects of two schools, and:
--   * a pointer across schools is refused by the composite key (23503), for the owner too: the key is the guard row security is not;
--   * the trigger refuses a chain for the owner as it does for the API's role (QS409), and a subject pointed at itself meets the CHECK;
--   * a link planted past the trigger (it is disabled for the planting, in this transaction only) is cleared by a write that holds
--     no lock, and set again by one that holds the school's lock: the trigger is asked only about a write that SETS a link, which
--     is what keeps the lock off every other write to Subjects.
-- ---------------------------------------------------------------------------
BEGIN;
-- The school's advisory lock as this backend holds it: one bigint key, so classid/objid are its halves and objsubid is 1.
CREATE FUNCTION pg_temp.bi_holds(school uuid) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM pg_locks l
   WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1 AND l.granted
     AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('Subjects.qualificationSubjectId:' || school::text, 0)
$f$;
CREATE FUNCTION pg_temp.bi_outcome(stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  state text;
  msg text;
BEGIN
  BEGIN
    EXECUTE stmt;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS state = RETURNED_SQLSTATE, msg = MESSAGE_TEXT;
    RETURN state || '/' || split_part(msg, ':', 1);
  END;
END
$f$;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-skyddad-school');
  os uuid := (SELECT "schoolId" FROM "Users" WHERE "authId" = '00000000-0000-4000-8000-e50000000031');
  a uuid; b uuid; c uuid; foreign_s uuid;
  got text;
  n bigint;
BEGIN
  IF ps IS NULL OR os IS NULL OR ps = os THEN RAISE EXCEPTION 'behörighet som i ämne 544o: the two schools did not resolve'; END IF;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (ps, 'bi o A', now()) RETURNING id INTO a;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (ps, 'bi o B', now()) RETURNING id INTO b;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (ps, 'bi o C', now()) RETURNING id INTO c;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (os, 'bi o annan', now()) RETURNING id INTO foreign_s;

  -- The key, for the owner: another school's subject cannot be a source, on update or on insert.
  got := pg_temp.bi_outcome(format($q$UPDATE "Subjects" SET "qualificationSubjectId" = %L WHERE id = %L$q$, foreign_s, a));
  IF got NOT LIKE '23503/%' THEN RAISE EXCEPTION 'behörighet som i ämne 544o: a pointer across schools, on update: %', got; END IF;
  got := pg_temp.bi_outcome(format($q$INSERT INTO "Subjects" ("schoolId", name, "qualificationSubjectId", "updatedAt") VALUES (%L, 'bi o korsad', %L, now())$q$, ps, foreign_s));
  IF got NOT LIKE '23503/%' THEN RAISE EXCEPTION 'behörighet som i ämne 544o: a pointer across schools, on insert: %', got; END IF;

  -- The trigger, for the owner: one level, and not itself.
  got := pg_temp.bi_outcome(format($q$UPDATE "Subjects" SET "qualificationSubjectId" = %L WHERE id = %L$q$, b, a));
  IF got <> 'ok' THEN RAISE EXCEPTION 'behörighet som i ämne 544o: A -> B: %', got; END IF;
  got := pg_temp.bi_outcome(format($q$UPDATE "Subjects" SET "qualificationSubjectId" = %L WHERE id = %L$q$, c, b));
  IF got <> 'QS409/SUBJECT_QUALIFICATION_IS_INHERITED' THEN RAISE EXCEPTION 'behörighet som i ämne 544o: B -> C while A -> B: %', got; END IF;
  got := pg_temp.bi_outcome(format($q$UPDATE "Subjects" SET "qualificationSubjectId" = %L WHERE id = %L$q$, a, c));
  IF got <> 'QS409/SUBJECT_QUALIFICATION_SOURCE_INHERITS' THEN RAISE EXCEPTION 'behörighet som i ämne 544o: C -> A while A -> B: %', got; END IF;
  got := pg_temp.bi_outcome(format($q$UPDATE "Subjects" SET "qualificationSubjectId" = id WHERE id = %L$q$, c));
  IF got NOT LIKE '23514/%' THEN RAISE EXCEPTION 'behörighet som i ämne 544o: C -> C: %', got; END IF;
  -- A refusal leaves nothing: exactly A -> B stands.
  SELECT count(*) INTO n FROM "Subjects" WHERE id IN (a, b, c) AND "qualificationSubjectId" IS NOT NULL;
  IF n <> 1 THEN RAISE EXCEPTION 'behörighet som i ämne 544o: % pointers stand after the refusals, not A -> B alone', n; END IF;
  RAISE NOTICE 'behörighet som i ämne 544o: the key and the trigger refuse for the owner too';
END $$;
ROLLBACK;

BEGIN;
CREATE FUNCTION pg_temp.bi_holds(school uuid) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM pg_locks l
   WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1 AND l.granted
     AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('Subjects.qualificationSubjectId:' || school::text, 0)
$f$;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-skyddad-school');
  a uuid; b uuid;
  n bigint;
BEGIN
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (ps, 'bi o A', now()) RETURNING id INTO a;
  INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES (ps, 'bi o B', now()) RETURNING id INTO b;
  -- A -> B planted past the trigger, which is disabled for this planting alone (rolled back with the transaction).
  ALTER TABLE "Subjects" DISABLE TRIGGER "Subjects_qualification_is_one_level";
  UPDATE "Subjects" SET "qualificationSubjectId" = b WHERE id = a;
  ALTER TABLE "Subjects" ENABLE TRIGGER "Subjects_qualification_is_one_level";
  IF pg_temp.bi_holds(ps) <> 0 THEN RAISE EXCEPTION 'behörighet som i ämne 544o: the planting past the trigger took the lock'; END IF;

  -- A write that CLEARS a link (this key's own SET NULL is one) is not asked about, and holds no lock.
  UPDATE "Subjects" SET "qualificationSubjectId" = NULL WHERE id = a;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'behörighet som i ämne 544o: the clearing write found % rows', n; END IF;
  IF pg_temp.bi_holds(ps) <> 0 THEN RAISE EXCEPTION 'behörighet som i ämne 544o: a write that clears a link took the school''s lock'; END IF;
  -- And one that sets it holds the lock, to the end of the transaction.
  UPDATE "Subjects" SET "qualificationSubjectId" = b WHERE id = a;
  IF pg_temp.bi_holds(ps) <> 1 THEN RAISE EXCEPTION 'behörighet som i ämne 544o: a write that sets a link did not take the school''s lock'; END IF;
  RAISE NOTICE 'behörighet som i ämne 544o: clearing a link holds no lock, setting one holds the school''s to the end of the transaction';
END $$;
ROLLBACK;


-- ---------------------------------------------------------------------------
-- Section 549: the owner's side of the marking "släppt för motorn" (20270226090000; the API's side is sections 545-548 of
-- rls-policies.sql). What the API's role cannot ask of itself:
--   * every role by name, past the claims: anon and PostgREST's role hold nothing on the table, the service role reads (it
--     bypasses row security, as on the shares and the placements) and writes nothing, the API's role with no principal, or with a
--     teacher's, reads nothing and writes nothing;
--   * a school removed takes its releases (the key to the school is CASCADE);
--   * over every row, the owner's view: no release names another school's post or person.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.sm_try(p_stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  st text;
  msg text;
  con text;
BEGIN
  BEGIN
    EXECUTE p_stmt;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, con = CONSTRAINT_NAME;
  END;
  IF st = '42501' AND msg LIKE '%row-level security%' THEN
    RETURN '42501 rls';
  ELSIF coalesce(con, '') <> '' AND st <> '23502' THEN
    RETURN st || ' ' || con;
  END IF;
  RETURN st;
END $f$;
CREATE FUNCTION pg_temp.sm_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'sm %: got\n%\nwanted\n%', p_label, p_got, p_want USING ERRCODE = 'P0001';
  END IF;
END $f$;
-- The rows a SELECT count answers, as a role, with a person's claims or none: a role that may not read says its SQLSTATE.
CREATE FUNCTION pg_temp.sm_as_role(p_role text, p_sub text, p_stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  out text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_sub IS NULL THEN '' ELSE json_build_object('sub', p_sub)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  out := pg_temp.sm_try(p_stmt);
  RESET ROLE;
  RETURN out;
END $f$;

BEGIN;
DO $$
DECLARE
  school uuid;
  year uuid;
  grp uuid;
  subj uuid;
  post uuid;
  post2 uuid;
  by_user uuid;
  teacher_sub text := '00000000-0000-4000-8000-000000000111';
  admin_sub text := '00000000-0000-4000-8000-000000000105';
  role_name text;
  roller uuid;
  n bigint;
BEGIN
  -- The matrix school and a school of its own for the removal below.
  SELECT id INTO roller FROM "Schools" WHERE slug = 'rls-roller-school';
  IF roller IS NULL THEN RAISE EXCEPTION 'sm 549: the matrix school is missing; the fixtures did not run'; END IF;
  SELECT id, "authId" INTO by_user FROM "Users" WHERE "schoolId" = roller AND "authId" = admin_sub::uuid;
  SELECT id INTO year FROM "AcademicYears" WHERE "schoolId" = roller ORDER BY "isActive" DESC LIMIT 1;
  SELECT id INTO grp FROM "StudentGroups" WHERE "schoolId" = roller AND "academicYearId" = year ORDER BY id LIMIT 1;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (roller, 'sm 549 a', 'SM549A', now()) RETURNING id INTO subj;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "updatedAt") VALUES (roller, year, subj, grp, now()) RETURNING id INTO post;
  INSERT INTO "TeachingRequirementReleases" ("requirementId", "schoolId", "releasedById") VALUES (post, roller, by_user);

  -- Every role by name. The claims are the full administrator's, so a role that reads nothing does so for want of a privilege.
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.sm_expect('549 ' || role_name || ' SELECT', pg_temp.sm_as_role(role_name, admin_sub, $q$SELECT count(*) FROM "TeachingRequirementReleases"$q$), '42501');
    PERFORM pg_temp.sm_expect('549 ' || role_name || ' INSERT', pg_temp.sm_as_role(role_name, admin_sub,
      format($q$INSERT INTO "TeachingRequirementReleases" ("requirementId", "schoolId") VALUES (%L, %L)$q$, gen_random_uuid(), roller)), '42501');
    PERFORM pg_temp.sm_expect('549 ' || role_name || ' DELETE', pg_temp.sm_as_role(role_name, admin_sub, $q$DELETE FROM "TeachingRequirementReleases"$q$), '42501');
    PERFORM pg_temp.sm_expect('549 ' || role_name || ' UPDATE', pg_temp.sm_as_role(role_name, admin_sub, $q$UPDATE "TeachingRequirementReleases" SET "releasedAt" = now()$q$), '42501');
  END LOOP;
  -- The service role: reads (BYPASSRLS, like every table its SELECT stays on), writes nothing.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    PERFORM pg_temp.sm_expect('549 service_role SELECT', pg_temp.sm_as_role('service_role', NULL, $q$SELECT count(*) FROM "TeachingRequirementReleases"$q$), 'ok');
    PERFORM pg_temp.sm_expect('549 service_role INSERT', pg_temp.sm_as_role('service_role', NULL,
      format($q$INSERT INTO "TeachingRequirementReleases" ("requirementId", "schoolId") VALUES (%L, %L)$q$, gen_random_uuid(), roller)), '42501');
    PERFORM pg_temp.sm_expect('549 service_role DELETE', pg_temp.sm_as_role('service_role', NULL, $q$DELETE FROM "TeachingRequirementReleases"$q$), '42501');
    PERFORM pg_temp.sm_expect('549 service_role UPDATE', pg_temp.sm_as_role('service_role', NULL, $q$UPDATE "TeachingRequirementReleases" SET "releasedAt" = now()$q$), '42501');
  END IF;
  -- The API's role with no principal and with a teacher's: it reads the table (a privilege) and the policies show it no row.
  FOREACH role_name IN ARRAY ARRAY['no principal', 'a teacher'] LOOP
    PERFORM set_config('request.jwt.claims', CASE role_name WHEN 'a teacher' THEN json_build_object('sub', teacher_sub)::text ELSE '' END, true);
    SET LOCAL ROLE app_authenticated;
    SELECT count(*) INTO n FROM "TeachingRequirementReleases";
    PERFORM pg_temp.sm_expect('549 the API''s role as ' || role_name || ' reads no row', n::text, '0');
    PERFORM pg_temp.sm_expect('549 the API''s role as ' || role_name || ' INSERT', pg_temp.sm_try(
      format($q$INSERT INTO "TeachingRequirementReleases" ("requirementId", "schoolId") VALUES (%L, %L)$q$, gen_random_uuid(), roller)), '42501 rls');
    PERFORM pg_temp.sm_expect('549 the API''s role as ' || role_name || ' DELETE reaches no row', (SELECT pg_temp.sm_try($q$DELETE FROM "TeachingRequirementReleases"$q$)), 'ok');
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.sm_expect('549 the release is still there after every refusal above',
    (SELECT count(*) FROM "TeachingRequirementReleases" WHERE "requirementId" = post)::text, '1');

  -- ON UPDATE NO ACTION is read from the catalogue (section 545 of rls-policies.sql, confupdtype = 'a'): a person cannot be moved to
  -- another school in a way this key could be asked of, because Users' own guard (AR403) refuses the move first, and a post cannot
  -- be moved either, because its own keys to its year, subject and class refuse it.

  -- A school removed takes its releases: a school of its own, a post, a release that nobody signed.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('sm 549 skola', 'sm-549-skola', 'Europe/Stockholm', now()) RETURNING id INTO school;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'sm 549 år', '2031-08-15', '2032-06-15', true, now()) RETURNING id INTO year;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES (school, year, 'sm 549 7A', 7, now()) RETURNING id INTO grp;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (school, 'sm 549 b', 'SM549B', now()) RETURNING id INTO subj;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "updatedAt") VALUES (school, year, subj, grp, now()) RETURNING id INTO post2;
  INSERT INTO "TeachingRequirementReleases" ("requirementId", "schoolId") VALUES (post2, school);
  PERFORM pg_temp.sm_expect('549 the new school has its release', (SELECT count(*) FROM "TeachingRequirementReleases" WHERE "schoolId" = school)::text, '1');
  DELETE FROM "Schools" WHERE id = school;
  PERFORM pg_temp.sm_expect('549 the school removed took its release', (SELECT count(*) FROM "TeachingRequirementReleases" WHERE "schoolId" = school)::text, '0');
  PERFORM pg_temp.sm_expect('549 ... and not the matrix school''s (this section''s release, and the fixtures'' one planted for section 116)',
    (SELECT count(*) FROM "TeachingRequirementReleases" WHERE "schoolId" = roller)::text, '2');

  -- Over every row, past row security: a release names the post and the person of its own school, and a post of its own year's school.
  PERFORM pg_temp.sm_expect('549 no release names another school''s post',
    (SELECT count(*) FROM "TeachingRequirementReleases" r JOIN "TeachingRequirements" p ON p.id = r."requirementId" WHERE p."schoolId" <> r."schoolId")::text, '0');
  PERFORM pg_temp.sm_expect('549 no release is signed by another school''s person',
    (SELECT count(*) FROM "TeachingRequirementReleases" r JOIN "Users" u ON u.id = r."releasedById" WHERE u."schoolId" <> r."schoolId")::text, '0');
  RAISE NOTICE 'sm 549: the roles by name, the school removed and every row hold';
END $$;
ROLLBACK;


-- ---------------------------------------------------------------------------
-- Section 554: the owner's side of the search table StaffingSearchRuns and its sweep (20270227090000; the API's side is sections
-- 550-553 of rls-policies.sql). What the API's role cannot ask of itself:
--   * every role by name, past the claims: anon and PostgREST's role hold nothing on the table and run nothing, the service role reads
--     (it bypasses row security, as on the other job tables) and writes nothing, the API's role with no principal, or with a teacher's,
--     reads nothing and writes nothing, and may run the sweep only with no login on it;
--   * the keys' ON UPDATE read from the catalogue: the school's CASCADE, the year's NO ACTION (and what the second does: a year that
--     a search names cannot be moved to another school, which the same move of a year with no search shows is the search's key);
--   * a school removed takes its searches, a year removed takes the year's searches and nothing else;
--   * a person removed leaves the search: it has no key to the person (the row lives a day and holds nobody);
--   * over every row, the owner's view: no search names another school's year.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.vo_tick() RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('vo.checks', (coalesce(nullif(current_setting('vo.checks', true), ''), '0')::integer + 1)::text, true);
$f$;
CREATE FUNCTION pg_temp.vo_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.vo_tick();
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'vo %: got\n%\nwanted\n%', p_label, p_got, p_want USING ERRCODE = 'P0001';
  END IF;
END $f$;
-- Runs a statement and says what became of it: ok, a row-security refusal, a missing privilege, or the SQLSTATE with the constraint's name.
CREATE FUNCTION pg_temp.vo_try(p_stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  st text;
  msg text;
  con text;
BEGIN
  BEGIN
    EXECUTE p_stmt;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, con = CONSTRAINT_NAME;
  END;
  IF st = '42501' AND msg LIKE '%row-level security%' THEN
    RETURN '42501 rls';
  ELSIF coalesce(con, '') <> '' AND st <> '23502' THEN
    RETURN st || ' ' || con;
  END IF;
  RETURN st;
END $f$;
-- The rows a statement touched, or what became of it when it was refused (as vo_try says it).
CREATE FUNCTION pg_temp.vo_did(p_stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n bigint;
  st text;
  msg text;
  con text;
BEGIN
  BEGIN
    EXECUTE p_stmt;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, con = CONSTRAINT_NAME;
  END;
  IF st = '42501' AND msg LIKE '%row-level security%' THEN
    RETURN '42501 rls';
  ELSIF coalesce(con, '') <> '' AND st <> '23502' THEN
    RETURN st || ' ' || con;
  END IF;
  RETURN st;
END $f$;
-- A statement as a role, with a person's claims or none: a role that may not run it says its SQLSTATE.
CREATE FUNCTION pg_temp.vo_as_role(p_role text, p_sub text, p_stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  out text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_sub IS NULL THEN '' ELSE json_build_object('sub', p_sub)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  out := pg_temp.vo_try(p_stmt);
  RESET ROLE;
  RETURN out;
END $f$;

BEGIN;
DO $$
DECLARE
  tbl constant regclass := '"StaffingSearchRuns"'::regclass;
  teacher_sub text := '00000000-0000-4000-8000-000000000111';
  admin_sub text := '00000000-0000-4000-8000-000000000105';
  role_name text;
  roller uuid;
  yr uuid;
  by_user uuid;
  run uuid;
  ins text;
  beat constant text := $q$UPDATE "StaffingSearchRuns" SET "heartbeatAt" = now()$q$;
  school uuid;
  y1 uuid;
  y2 uuid;
  y3 uuid;
  u uuid;
  r2 uuid;
  r3 uuid;
  n bigint;
  held bigint;
BEGIN
  -- The matrix school's year, with a running search the owner plants.
  SELECT id INTO roller FROM "Schools" WHERE slug = 'rls-roller-school';
  IF roller IS NULL THEN RAISE EXCEPTION 'vo 554: the matrix school is missing; the fixtures did not run'; END IF;
  SELECT id INTO by_user FROM "Users" WHERE "schoolId" = roller AND "authId" = admin_sub::uuid;
  -- What the database already holds for the sweep is done first (a finished search of the fixtures that has aged past a day, say), so that
  -- the counts below are this section's rows alone. The owner has no login, which is what the door asks of a session.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM app.staffing_search_sweep();
  -- A year of its own, so that the fixtures' search (a finished one, for section 116) is nothing to the place of the one planted here.
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (roller, 'vo 554 matrix', '2071-08-15', '2072-06-10', false, now()) RETURNING id INTO yr;
  SELECT count(*) INTO held FROM "StaffingSearchRuns" WHERE "schoolId" = roller;
  INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis", status, "createdById", "startedAt")
  VALUES (roller, yr, repeat('a', 64), repeat('b', 64), 'RUNNING', by_user, now()) RETURNING id INTO run;
  ins := format($q$INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis") VALUES (%L, %L, %L, %L)$q$, roller, yr, repeat('c', 64), repeat('d', 64));

  -- Every role by name. The claims are the full administrator's, so a role that reads nothing does so for want of a privilege.
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.vo_expect('554 ' || role_name || ' SELECT', pg_temp.vo_as_role(role_name, admin_sub, $q$SELECT count(*) FROM "StaffingSearchRuns"$q$), '42501');
    PERFORM pg_temp.vo_expect('554 ' || role_name || ' INSERT', pg_temp.vo_as_role(role_name, admin_sub, ins), '42501');
    PERFORM pg_temp.vo_expect('554 ' || role_name || ' DELETE', pg_temp.vo_as_role(role_name, admin_sub, $q$DELETE FROM "StaffingSearchRuns"$q$), '42501');
    PERFORM pg_temp.vo_expect('554 ' || role_name || ' UPDATE', pg_temp.vo_as_role(role_name, admin_sub, beat), '42501');
    PERFORM pg_temp.vo_expect('554 ' || role_name || ' row lock', pg_temp.vo_as_role(role_name, admin_sub, $q$SELECT 1 FROM "StaffingSearchRuns" FOR UPDATE$q$), '42501');
    PERFORM pg_temp.vo_expect('554 ' || role_name || ' runs the sweep: no', pg_temp.vo_as_role(role_name, NULL, 'SELECT app.staffing_search_sweep()'), '42501');
  END LOOP;
  -- The service role: reads (BYPASSRLS, like every job table its SELECT stays on), writes nothing, and runs no sweep.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    PERFORM pg_temp.vo_expect('554 service_role SELECT', pg_temp.vo_as_role('service_role', NULL, $q$SELECT count(*) FROM "StaffingSearchRuns"$q$), 'ok');
    PERFORM set_config('request.jwt.claims', '', true);
    SET LOCAL ROLE service_role;
    SELECT count(*) INTO n FROM "StaffingSearchRuns" WHERE id = run;
    RESET ROLE;
    PERFORM pg_temp.vo_expect('554 service_role reads the row past row security, with no principal at all', n::text, '1');
    PERFORM pg_temp.vo_expect('554 service_role INSERT', pg_temp.vo_as_role('service_role', NULL, ins), '42501');
    PERFORM pg_temp.vo_expect('554 service_role DELETE', pg_temp.vo_as_role('service_role', NULL, $q$DELETE FROM "StaffingSearchRuns"$q$), '42501');
    PERFORM pg_temp.vo_expect('554 service_role UPDATE', pg_temp.vo_as_role('service_role', NULL, beat), '42501');
    PERFORM pg_temp.vo_expect('554 service_role row lock', pg_temp.vo_as_role('service_role', NULL, $q$SELECT 1 FROM "StaffingSearchRuns" FOR UPDATE$q$), '42501');
    PERFORM pg_temp.vo_expect('554 service_role runs the sweep: no', pg_temp.vo_as_role('service_role', NULL, 'SELECT app.staffing_search_sweep()'), '42501');
  END IF;
  -- The API's role with no principal and with a teacher's: it reads the table (a privilege) and the policies show it no row.
  FOREACH role_name IN ARRAY ARRAY['no principal', 'a teacher'] LOOP
    PERFORM set_config('request.jwt.claims', CASE role_name WHEN 'a teacher' THEN json_build_object('sub', teacher_sub)::text ELSE '' END, true);
    SET LOCAL ROLE app_authenticated;
    SELECT count(*) INTO n FROM "StaffingSearchRuns";
    PERFORM pg_temp.vo_expect('554 the API''s role as ' || role_name || ' reads no row', n::text, '0');
    PERFORM pg_temp.vo_expect('554 the API''s role as ' || role_name || ' INSERT', pg_temp.vo_try(ins), '42501 rls');
    PERFORM pg_temp.vo_expect('554 the API''s role as ' || role_name || ' DELETE reaches no row', pg_temp.vo_did($q$DELETE FROM "StaffingSearchRuns"$q$), '0');
    PERFORM pg_temp.vo_expect('554 the API''s role as ' || role_name || ' UPDATE reaches no row', pg_temp.vo_did(beat), '0');
    PERFORM pg_temp.vo_expect('554 the API''s role as ' || role_name || ' row lock reaches no row', pg_temp.vo_did($q$SELECT 1 FROM "StaffingSearchRuns" FOR UPDATE$q$), '0');
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.vo_expect('554 the search is still there after every refusal above',
    (SELECT format('%s %s', count(*), min(status::text)) FROM "StaffingSearchRuns" WHERE id = run), '1 RUNNING');
  PERFORM pg_temp.vo_expect('554 ... and nothing else was written or removed in the matrix school', (SELECT count(*) FROM "StaffingSearchRuns" WHERE "schoolId" = roller)::text, (held + 1)::text);
  -- The sweep, as the API's role: with no login it runs (and finds nothing to do: the one search is fresh), with an administrator's claims
  -- on it the door refuses (VO403), and nothing about the role's rights changes that.
  PERFORM pg_temp.vo_expect('554 the API''s role runs the sweep with no login', pg_temp.vo_as_role('app_authenticated', NULL, 'SELECT app.staffing_search_sweep()'), 'ok');
  PERFORM pg_temp.vo_expect('554 the API''s role is refused with a login on it', pg_temp.vo_as_role('app_authenticated', admin_sub, 'SELECT app.staffing_search_sweep()'), 'VO403');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM app.staffing_search_sweep();
  PERFORM pg_temp.vo_expect('554 the sweep, as the owner with no login, called twice, finds nothing to do the second time', (SELECT app.staffing_search_sweep())::text, '0');
  PERFORM pg_temp.vo_expect('554 the fresh search is as it was', (SELECT status::text FROM "StaffingSearchRuns" WHERE id = run), 'RUNNING');

  -- The keys' ON UPDATE as the catalogue holds them (section 550 reads the rest): the school's key CASCADEs, the year's does not.
  PERFORM pg_temp.vo_expect('554 the key to the school is ON UPDATE CASCADE',
    (SELECT confupdtype::text FROM pg_constraint WHERE conrelid = tbl AND conname = 'StaffingSearchRuns_schoolId_fkey'), 'c');
  PERFORM pg_temp.vo_expect('554 the key to the year is ON UPDATE NO ACTION',
    (SELECT confupdtype::text FROM pg_constraint WHERE conrelid = tbl AND conname = 'StaffingSearchRuns_academicYearId_schoolId_fkey'), 'a');

  -- A school of its own with three years, a person, and searches in two of the years.
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('vo 554 skola', 'vo-554-skola', 'Europe/Stockholm', now()) RETURNING id INTO school;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'vo 554 år 1', '2031-08-15', '2032-06-15', true, now()) RETURNING id INTO y1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'vo 554 år 2', '2032-08-15', '2033-06-15', false, now()) RETURNING id INTO y2;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'vo 554 år 3', '2033-08-15', '2034-06-15', false, now()) RETURNING id INTO y3;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt")
  VALUES (school, 'vo-554@example.invalid', 'Vo', 'Lärare', 'TEACHER', gen_random_uuid(), now()) RETURNING id INTO u;
  INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis") VALUES (school, y1, repeat('a', 64), repeat('b', 64));
  INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis", status, "finishedAt") VALUES (school, y1, repeat('a', 64), repeat('b', 64), 'SUCCEEDED', now());
  INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis", status, "finishedAt", "errorCode") VALUES (school, y1, repeat('a', 64), repeat('b', 64), 'FAILED', now(), 'SOME_CODE');
  INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis", status) VALUES (school, y2, repeat('a', 64), repeat('b', 64), 'RUNNING') RETURNING id INTO r2;
  INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis", status, "finishedAt", "createdById")
  VALUES (school, y2, repeat('a', 64), repeat('b', 64), 'CANCELLED', now(), u) RETURNING id INTO r3;
  PERFORM pg_temp.vo_expect('554 the new school holds its five searches', (SELECT count(*) FROM "StaffingSearchRuns" WHERE "schoolId" = school)::text, '5');

  -- NO ACTION on the year's key: a year a search names cannot be moved to another school (the school in the key would no longer match),
  -- and the same move of a year with no search goes through, so it is the search's key that refuses. Rolled back with the rest.
  PERFORM pg_temp.vo_expect('554 a year that a search names cannot be moved to another school',
    pg_temp.vo_try(format($q$UPDATE "AcademicYears" SET "schoolId" = %L WHERE id = %L$q$, roller, y2)), '23503 StaffingSearchRuns_academicYearId_schoolId_fkey');
  PERFORM pg_temp.vo_expect('554 a year no search names can be moved', pg_temp.vo_try(format($q$UPDATE "AcademicYears" SET "schoolId" = %L WHERE id = %L$q$, roller, y3)), 'ok');
  PERFORM pg_temp.vo_expect('554 ... and the searches of the other years stay where they were',
    (SELECT count(*) FROM "StaffingSearchRuns" WHERE "schoolId" = school)::text, '5');

  -- A person removed leaves the search: the row has no key to the person, and keeps the id it was given.
  PERFORM pg_temp.vo_expect('554 the person who asked is removed: the delete goes through', pg_temp.vo_try(format($q$DELETE FROM "Users" WHERE id = %L$q$, u)), 'ok');
  PERFORM pg_temp.vo_expect('554 the person is gone', (SELECT count(*) FROM "Users" WHERE id = u)::text, '0');
  PERFORM pg_temp.vo_expect('554 the search stays, still in its school and year, and still naming the person who is gone',
    (SELECT format('%s %s %s', status, ("academicYearId" = y2)::text, ("createdById" = u)::text) FROM "StaffingSearchRuns" WHERE id = r3), 'CANCELLED true true');
  -- (the third year goes back to its school, so that the removal of the school below finds its years where they were)
  PERFORM pg_temp.vo_expect('554 the third year goes back to its school', pg_temp.vo_try(format($q$UPDATE "AcademicYears" SET "schoolId" = %L WHERE id = %L$q$, school, y3)), 'ok');

  -- A year removed takes the year's searches (all four states, the active one too) and nothing else.
  PERFORM pg_temp.vo_expect('554 the first year is removed', pg_temp.vo_did(format($q$DELETE FROM "AcademicYears" WHERE id = %L$q$, y1)), '1');
  PERFORM pg_temp.vo_expect('554 its three searches went with it', (SELECT count(*) FROM "StaffingSearchRuns" WHERE "academicYearId" = y1)::text, '0');
  PERFORM pg_temp.vo_expect('554 the second year''s two stayed', (SELECT count(*) FROM "StaffingSearchRuns" WHERE "academicYearId" = y2)::text, '2');
  PERFORM pg_temp.vo_expect('554 the school and its second year stayed', (SELECT count(*) FROM "AcademicYears" WHERE id = y2 AND "schoolId" = school)::text, '1');
  PERFORM pg_temp.vo_expect('554 the matrix school''s searches are as they were', (SELECT count(*) FROM "StaffingSearchRuns" WHERE "schoolId" = roller)::text, (held + 1)::text);

  -- A school removed takes its searches, and not the matrix school's.
  PERFORM pg_temp.vo_expect('554 the new school is removed', pg_temp.vo_did(format($q$DELETE FROM "Schools" WHERE id = %L$q$, school)), '1');
  PERFORM pg_temp.vo_expect('554 its searches went with it', (SELECT count(*) FROM "StaffingSearchRuns" WHERE "schoolId" = school OR "academicYearId" = y2)::text, '0');
  PERFORM pg_temp.vo_expect('554 ... and not the matrix school''s', (SELECT count(*) FROM "StaffingSearchRuns" WHERE "schoolId" = roller)::text, (held + 1)::text);

  -- The key to the person is no key at all: a search may name a person who never was (the gateway's own rows name the asker, and the
  -- table does not care).
  PERFORM pg_temp.vo_expect('554 a search naming nobody who exists goes through (there is no key to Users)',
    pg_temp.vo_try(format($q$INSERT INTO "StaffingSearchRuns" ("schoolId", "academicYearId", "staffingBasis", "weekBasis", status, "finishedAt", "createdById")
                             VALUES (%L, %L, %L, %L, 'SUCCEEDED', now(), %L)$q$, roller, yr, repeat('e', 64), repeat('f', 64), gen_random_uuid())), 'ok');

  -- Over every row, past row security: a search names the year of its own school.
  PERFORM pg_temp.vo_expect('554 no search names another school''s year',
    (SELECT count(*) FROM "StaffingSearchRuns" r JOIN "AcademicYears" y ON y.id = r."academicYearId" WHERE y."schoolId" <> r."schoolId")::text, '0');
  PERFORM pg_temp.vo_expect('554 no search names a year that is not there',
    (SELECT count(*) FROM "StaffingSearchRuns" r WHERE NOT EXISTS (SELECT 1 FROM "AcademicYears" y WHERE y.id = r."academicYearId"))::text, '0');
  PERFORM pg_temp.vo_expect('554 no search names a school that is not there',
    (SELECT count(*) FROM "StaffingSearchRuns" r WHERE NOT EXISTS (SELECT 1 FROM "Schools" s WHERE s.id = r."schoolId"))::text, '0');
  RAISE NOTICE 'vo 554: % checks', current_setting('vo.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 564: the owner's side of the ordinance's reference data (20270301090000; the API's side is sections 560-563 of
-- rls-policies.sql). What the API's role cannot ask of itself, because it may not write the tables at all:
--
--   * two lydelser never hold the same day (EXCLUDE), the day before a successor starts is the last of the one before, and a
--     version that another names as its successor cannot be removed;
--   * two bands of one lydelse, school form and numbering never share a grade, so a grade finds at most one band; another
--     numbering or school form may hold the same grades;
--   * the CHECKs: a span that is a span, a floor that is a share, grades that are grades, sections and notes that say something;
--   * a version removed takes its bands with it;
--   * what no API role may do to the tables even with a privilege it holds elsewhere: lock them above ACCESS SHARE (MAINTAIN on
--     17, UPDATE and DELETE on 16 would open it), asked as each role.
--
-- Everything is planted and rolled back; the seeded version and its two bands are read back before and after.
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.ut_tick() RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('ut.checks', (coalesce(nullif(current_setting('ut.checks', true), ''), '0')::integer + 1)::text, true);
$f$;
CREATE FUNCTION pg_temp.ut_expect(p_label text, p_got text, p_want text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.ut_tick();
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION E'ut %: got\n%\nwanted\n%', p_label, p_got, p_want USING ERRCODE = 'P0001';
  END IF;
END $f$;
-- A statement and what became of it: ok, or the SQLSTATE and the constraint's name. A failed statement leaves nothing.
CREATE FUNCTION pg_temp.ut_try(p_stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  st text;
  con text;
BEGIN
  BEGIN
    EXECUTE p_stmt;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, con = CONSTRAINT_NAME;
  END;
  RETURN CASE WHEN coalesce(con, '') <> '' THEN st || ' ' || con ELSE st END;
END $f$;

BEGIN;
DO $$
DECLARE
  v1 uuid;
  r text;
  mode text;
  before_rows text;
BEGIN
  SELECT id INTO v1 FROM "AssignmentScopeVersions" WHERE code = 'SFS2026:1487';
  IF v1 IS NULL THEN RAISE EXCEPTION 'ut 564: the migration''s version is not there'; END IF;
  SELECT string_agg(concat_ws('|', "gradeFrom", "gradeTo", "teachingHoursLow", "teachingHoursHigh", "planningFloorPercent"), ';' ORDER BY "gradeFrom") INTO before_rows
    FROM "AssignmentScopeBands" WHERE "versionId" = v1;
  PERFORM pg_temp.ut_expect('564 the seeded bands, before', before_rows, '1|6|550|650|100;7|9|500|600|110');

  -- Versions: a second lydelse on a day the first holds is refused, the first being open-ended.
  PERFORM pg_temp.ut_expect('564 a lydelse from the day after the first has begun is refused (the first holds for ever)',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", source) VALUES ('UT-A', 'x', 'x', DATE '2030-01-01', 'x')$q$),
    '23P01 AssignmentScopeVersions_validity_does_not_overlap');
  PERFORM pg_temp.ut_expect('564 a lydelse that ends before the first begins is no overlap',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", "validTo", source) VALUES ('UT-OLD', 'x', 'x', DATE '2020-01-01', DATE '2027-06-30', 'x')$q$), 'ok');
  PERFORM pg_temp.ut_expect('564 ... and one day more is',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", "validTo", source) VALUES ('UT-OLD2', 'x', 'x', DATE '2019-01-01', DATE '2027-07-01', 'x')$q$),
    '23P01 AssignmentScopeVersions_validity_does_not_overlap');
  -- A successor: the first is closed, and the next starts the day after. Inclusive end: no day is held twice, none is held by nobody.
  UPDATE "AssignmentScopeVersions" SET "validTo" = DATE '2029-12-31' WHERE id = v1;
  PERFORM pg_temp.ut_expect('564 a successor from the day after the first one''s last day is accepted',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", source) VALUES ('UT-B', 'x', 'x', DATE '2030-01-01', 'x')$q$), 'ok');
  PERFORM pg_temp.ut_expect('564 a successor from the last day itself is refused',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", source) VALUES ('UT-C', 'x', 'x', DATE '2029-12-31', 'x')$q$),
    '23P01 AssignmentScopeVersions_validity_does_not_overlap');
  PERFORM pg_temp.ut_expect('564 a lydelse can name its successor, and the successor must be there',
    pg_temp.ut_try($q$UPDATE "AssignmentScopeVersions" SET "supersededByCode" = 'UT-B' WHERE id = (SELECT id FROM "AssignmentScopeVersions" WHERE code = 'SFS2026:1487')$q$), 'ok');
  PERFORM pg_temp.ut_expect('564 ... a successor that is not there is refused',
    pg_temp.ut_try($q$UPDATE "AssignmentScopeVersions" SET "supersededByCode" = 'UT-NOWHERE' WHERE code = 'SFS2026:1487'$q$),
    '23503 AssignmentScopeVersions_supersededByCode_fkey');
  PERFORM pg_temp.ut_expect('564 ... itself is refused',
    pg_temp.ut_try($q$UPDATE "AssignmentScopeVersions" SET "supersededByCode" = 'UT-B' WHERE code = 'UT-B'$q$),
    '23514 AssignmentScopeVersions_does_not_supersede_itself');
  PERFORM pg_temp.ut_expect('564 a successor cannot be removed while a lydelse names it (RESTRICT)',
    pg_temp.ut_try($q$DELETE FROM "AssignmentScopeVersions" WHERE code = 'UT-B'$q$), '23503 AssignmentScopeVersions_supersededByCode_fkey');
  PERFORM pg_temp.ut_expect('564 a lydelse that ends before it begins is refused',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", "validTo", source) VALUES ('UT-D', 'x', 'x', DATE '2040-02-01', DATE '2040-01-31', 'x')$q$),
    '23514 AssignmentScopeVersions_validity_is_a_range');
  PERFORM pg_temp.ut_expect('564 a code says something',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", source) VALUES ('  ', 'x', 'x', DATE '2050-01-01', 'x')$q$),
    '23514 AssignmentScopeVersions_code_is_not_blank');
  PERFORM pg_temp.ut_expect('564 a code is unique',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", "validTo", source) VALUES ('UT-B', 'x', 'x', DATE '1990-01-01', DATE '1990-01-02', 'x')$q$),
    '23505 AssignmentScopeVersions_code_key');

  -- Bands.
  PERFORM pg_temp.ut_expect('564 a band over a grade another band of the lydelse holds is refused',
    pg_temp.ut_try(format($q$INSERT INTO "AssignmentScopeBands" ("versionId", "schoolForm", "gradeNumbering", "gradeFrom", "gradeTo", "teachingHoursLow", "teachingHoursHigh", "planningFloorPercent", "teachingSection", "planningSection")
                             VALUES (%L, 'GRUNDSKOLA', 'NIOARIG', 6, 8, 500, 600, 100, 'x', 'x')$q$, v1)),
    '23P01 AssignmentScopeBands_grades_do_not_overlap');
  PERFORM pg_temp.ut_expect('564 ... the same grades in the other numbering are no overlap',
    pg_temp.ut_try(format($q$INSERT INTO "AssignmentScopeBands" ("versionId", "schoolForm", "gradeNumbering", "gradeFrom", "gradeTo", "teachingHoursLow", "teachingHoursHigh", "planningFloorPercent", "teachingSection", "planningSection")
                             VALUES (%L, 'GRUNDSKOLA', 'TIOARIG', 1, 6, 550, 650, 100, 'x', 'x')$q$, v1)), 'ok');
  PERFORM pg_temp.ut_expect('564 ... nor in another school form',
    pg_temp.ut_try(format($q$INSERT INTO "AssignmentScopeBands" ("versionId", "schoolForm", "gradeNumbering", "gradeFrom", "gradeTo", "teachingHoursLow", "teachingHoursHigh", "planningFloorPercent", "teachingSection", "planningSection")
                             VALUES (%L, 'SPECIALSKOLA', 'NIOARIG', 1, 7, 550, 650, 100, 'x', 'x')$q$, v1)), 'ok');
  PERFORM pg_temp.ut_expect('564 ... nor in another lydelse',
    pg_temp.ut_try($q$INSERT INTO "AssignmentScopeBands" ("versionId", "schoolForm", "gradeNumbering", "gradeFrom", "gradeTo", "teachingHoursLow", "teachingHoursHigh", "planningFloorPercent", "teachingSection", "planningSection")
                      SELECT id, 'GRUNDSKOLA', 'NIOARIG', 1, 6, 550, 650, 100, 'x', 'x' FROM "AssignmentScopeVersions" WHERE code = 'UT-B'$q$), 'ok');
  PERFORM pg_temp.ut_expect('564 ... and the grades next to a band are free',
    pg_temp.ut_try(format($q$INSERT INTO "AssignmentScopeBands" ("versionId", "schoolForm", "gradeNumbering", "gradeFrom", "gradeTo", "teachingHoursLow", "teachingHoursHigh", "planningFloorPercent", "teachingSection", "planningSection")
                             VALUES (%L, 'GRUNDSKOLA', 'NIOARIG', 10, 10, 500, 600, 110, 'x', 'x')$q$, v1)), 'ok');
  FOR r, mode IN SELECT * FROM (VALUES
      ('a span whose bottom is above its top',      '11, 11, 650, 600, 100, ''x'', ''x'', NULL'),
      ('a span that starts at nothing',             '11, 11, 0, 600, 100, ''x'', ''x'', NULL'),
      ('a span above 2 500 hours',                  '11, 11, 600, 2501, 100, ''x'', ''x'', NULL'),
      ('a planning floor above 300 per cent',       '11, 11, 500, 600, 301, ''x'', ''x'', NULL'),
      ('a planning floor below nothing',            '11, 11, 500, 600, -1, ''x'', ''x'', NULL'),
      ('a grade range upside down',                 '12, 11, 500, 600, 100, ''x'', ''x'', NULL'),
      ('a grade above 12',                          '13, 13, 500, 600, 100, ''x'', ''x'', NULL'),
      ('a grade below 0',                           '-1, 0, 500, 600, 100, ''x'', ''x'', NULL'),
      ('a teaching section that says nothing',      '11, 11, 500, 600, 100, '' '', ''x'', NULL'),
      ('a planning section that says nothing',      '11, 11, 500, 600, 100, ''x'', '''', NULL'),
      ('a note that says nothing',                  '11, 11, 500, 600, 100, ''x'', ''x'', '' ''')
    ) w(a, b) LOOP
    PERFORM pg_temp.ut_expect('564 ' || r || ' is refused',
      split_part(pg_temp.ut_try(format($q$INSERT INTO "AssignmentScopeBands" ("versionId", "schoolForm", "gradeNumbering", "gradeFrom", "gradeTo", "teachingHoursLow", "teachingHoursHigh", "planningFloorPercent", "teachingSection", "planningSection", "note")
                                          VALUES (%L, 'GRUNDSKOLA', 'NIOARIG', %s)$q$, v1, mode)), ' ', 1), '23514');
  END LOOP;

  -- A lydelse removed takes its bands: the seeded lydelse is closed above and now has an open successor naming nobody, so remove the
  -- successor's own first, then the seeded one, and count.
  UPDATE "AssignmentScopeVersions" SET "supersededByCode" = NULL WHERE code = 'SFS2026:1487';
  PERFORM pg_temp.ut_expect('564 the bands of the lydelse that is removed go with it',
    (SELECT count(*) FROM "AssignmentScopeBands" WHERE "versionId" = (SELECT id FROM "AssignmentScopeVersions" WHERE code = 'UT-B'))::text, '1');
  DELETE FROM "AssignmentScopeVersions" WHERE code = 'UT-B';
  PERFORM pg_temp.ut_expect('564 ... all of them', (SELECT count(*) FROM "AssignmentScopeBands" WHERE "versionId" NOT IN (SELECT id FROM "AssignmentScopeVersions"))::text, '0');

  -- A key's code that changes follows to the lydelse naming it (ON UPDATE CASCADE).
  INSERT INTO "AssignmentScopeVersions" (code, sfs, title, "validFrom", "supersededByCode", source) VALUES ('UT-E', 'x', 'x', DATE '2031-01-01', NULL, 'x');
  UPDATE "AssignmentScopeVersions" SET "supersededByCode" = 'UT-E' WHERE code = 'SFS2026:1487';
  UPDATE "AssignmentScopeVersions" SET code = 'UT-E2' WHERE code = 'UT-E';
  PERFORM pg_temp.ut_expect('564 a code that is renamed is followed by the lydelse that names it',
    (SELECT "supersededByCode" FROM "AssignmentScopeVersions" WHERE code = 'SFS2026:1487'), 'UT-E2');
  RAISE NOTICE 'ut 564 (constraints): % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- The seeded rows are as they were: all of the above was rolled back.
DO $$
BEGIN
  PERFORM pg_temp.ut_expect('564 the seeded lydelse is still open-ended and unnamed as a predecessor',
    (SELECT concat_ws('|', code, "validFrom", coalesce("validTo"::text, '-'), coalesce("supersededByCode", '-')) FROM "AssignmentScopeVersions"), 'SFS2026:1487|2027-07-01|-|-');
  PERFORM pg_temp.ut_expect('564 ... with its two bands, and nothing else', (SELECT count(*) FROM "AssignmentScopeBands")::text, '2');
END $$;

-- What no API role may do to the tables, even with a privilege it holds elsewhere: lock them above ACCESS SHARE. A lock that blocks
-- every read of the ordinance, for every school, until it ends, is a denial of service that needs no write.
DO $$
DECLARE
  r text;
  t text;
  m text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'service_role', 'anon'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);
    FOREACH t IN ARRAY ARRAY['AssignmentScopeVersions', 'AssignmentScopeBands'] LOOP
      FOREACH m IN ARRAY ARRAY['ACCESS EXCLUSIVE', 'EXCLUSIVE', 'SHARE ROW EXCLUSIVE', 'SHARE UPDATE EXCLUSIVE', 'SHARE', 'ROW EXCLUSIVE', 'ROW SHARE'] LOOP
        PERFORM pg_temp.ut_expect(format('564 %s locking %s in %s mode', r, t, m),
          (SELECT pg_temp.ut_try(format('SET LOCAL ROLE %I; LOCK TABLE %I IN %s MODE', r, t, m))), '42501');
        RESET ROLE;
      END LOOP;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'ut 564 (locks): % checks', current_setting('ut.checks');
END $$;

-- ---------------------------------------------------------------------------
-- Den utgående kön (H3, 20270309090000), sektion 590o–594o: det bara ägaren kan fråga, eftersom ingen API-roll läser tabellerna.
--
--   590o  katalogen: tabellerna, deras nycklar och CHECKar, och att ingen roll har en rättighet, ett arm eller en funktion som inte ska finnas
--   591o  inläggning: vad en rad får bära, vad en kö på 5 000 svarar och att en okänd skola nekas
--   592o  leasen: ordning och körfält, en claim som inte tas två gånger, en utgången lease som tas upp, en gammal claim som får nej
--   593o  stegen: planen en gång, räknarna framåt, en färdig rad som inte bär en person, en rad som lämnas tillbaka, takten
--   594o  städningen, adresserna och dörrens vakt
--
-- Allt planteras och rullas tillbaka. Raderna läses med ägarens rättigheter; ingen annan roll kan det.
-- ---------------------------------------------------------------------------

-- En rad som en transaktions efterlevnad lägger in, n mottagare.
CREATE FUNCTION pg_temp.h3_put(p_school uuid, p_urgent boolean, p_n integer) RETURNS uuid LANGUAGE sql AS $f$
  SELECT app.outbound_enqueue(p_school, p_urgent,
           jsonb_build_array(jsonb_build_object('type', 'LESSON_CANCELLED', 'meta', '{}'::jsonb, 'n', p_n, 'email', jsonb_build_object('subject', 'S', 'body', 'B'))),
           ARRAY(SELECT gen_random_uuid() FROM generate_series(1, p_n)), ARRAY(SELECT gen_random_uuid() FROM generate_series(1, p_n)))
$f$;
CREATE FUNCTION pg_temp.h3_row(p_id uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws('|', status, coalesce(attempts::text, '-'), "mailDone", "pushDone", "mailsSent", "mailsFailed", "pushSent", "pushFailed",
                   CASE WHEN plan IS NULL THEN 'noplan' ELSE 'plan' END, cardinality("recipientIds"), jsonb_array_length(entries),
                   CASE WHEN "claimedBy" IS NULL THEN 'free' ELSE 'held' END, coalesce(reason, '-'))
    FROM "OutboundNotices" WHERE id = p_id
$f$;

-- 590o ----------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  t text;
  r text;
  fn text;
  bad text;
  priv text;
BEGIN
  FOREACH t IN ARRAY ARRAY['OutboundNotices', 'OutboundPace'] LOOP
    PERFORM pg_temp.ut_expect('590o ' || t || ' has row-level security', (SELECT relrowsecurity::text FROM pg_class WHERE oid = format('public.%I', t)::regclass), 'true');
    PERFORM pg_temp.ut_expect('590o ' || t || ' has no arm at all', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = t), '0');
    FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);
      -- Every privilege a table has, the one PostgreSQL 17 added (MAINTAIN) among them.
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] || CASE WHEN current_setting('server_version_num')::int >= 170000 THEN ARRAY['MAINTAIN'] ELSE ARRAY[]::text[] END LOOP
        PERFORM pg_temp.ut_expect(format('590o %s has no %s on %s', r, priv, t), has_table_privilege(r, format('public.%I', t), priv)::text, 'false');
      END LOOP;
    END LOOP;
    PERFORM pg_temp.ut_expect('590o ' || t || ' is a table for PUBLIC to leave alone', (SELECT count(*)::text FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = t AND grantee = 'PUBLIC'), '0');
  END LOOP;

  -- The twelve doors: definer, a pinned search path, the API's role alone.
  FOREACH fn IN ARRAY ARRAY[
    'app.outbound_enqueue(uuid, boolean, jsonb, uuid[], uuid[])', 'app.outbound_claim(text, boolean, interval)', 'app.outbound_plan(uuid, text, jsonb, interval)',
    'app.outbound_advance(uuid, text, interval, integer, integer, integer, integer, integer, integer)', 'app.outbound_finish(uuid, text, text, text)',
    'app.outbound_release(uuid, text, interval)', 'app.outbound_slot(text, integer)', 'app.outbound_sweep()', 'app.outbound_addresses(uuid, uuid[])',
    'app.outbound_closed_leave_requests(uuid, uuid[])', 'app.outbound_school_name(uuid)', 'app.outbound_hidden_leave_notices(uuid, uuid[])',
    'app.outbound_withheld_absence_notices(uuid, uuid[])'] LOOP
    PERFORM pg_temp.ut_expect('590o ' || fn || ' is a definer with a pinned search path',
      (SELECT concat_ws('|', p.prosecdef, array_to_string(p.proconfig, ',')) FROM pg_proc p WHERE p.oid = fn::regprocedure), 't|search_path=public, pg_temp');
    PERFORM pg_temp.ut_expect('590o ' || fn || ' is the API role''s alone',
      concat_ws('/', has_function_privilege('app_authenticated', fn, 'EXECUTE')::text,
                (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN has_function_privilege('authenticated', fn, 'EXECUTE')::text ELSE 'false' END),
                (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN has_function_privilege('anon', fn, 'EXECUTE')::text ELSE 'false' END),
                (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN has_function_privilege('service_role', fn, 'EXECUTE')::text ELSE 'false' END),
                (SELECT count(*)::text FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = fn::regprocedure AND a.grantee = 0)),
      'true/false/false/false/0');
  END LOOP;

  -- The school's key: a row goes with its school, and a school's id that changes is followed.
  PERFORM pg_temp.ut_expect('590o the key to Schools', (SELECT regexp_replace(pg_get_constraintdef(oid), '\s+', ' ', 'g') FROM pg_constraint WHERE conname = 'OutboundNotices_schoolId_fkey'),
    'FOREIGN KEY ("schoolId") REFERENCES "Schools"(id) ON UPDATE CASCADE ON DELETE CASCADE');
  PERFORM pg_temp.ut_expect('590o the key has an index to answer a school''s removal with', (SELECT count(*)::text FROM pg_indexes WHERE tablename = 'OutboundNotices' AND indexname = 'OutboundNotices_schoolId_idx'), '1');
  PERFORM pg_temp.ut_expect('590o the waiting index is partial', (SELECT (indpred IS NOT NULL)::text FROM pg_index WHERE indexrelid = '"OutboundNotices_waiting_idx"'::regclass), 'true');
  RAISE NOTICE 'ut 590o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 591o ----------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" ORDER BY id LIMIT 1);
  made uuid;
  stmt text;
BEGIN
  made := pg_temp.h3_put(a, false, 3);
  PERFORM pg_temp.ut_expect('591o a row is put in waiting with what it was given', pg_temp.h3_row(made), 'PENDING|0|0|0|0|0|0|0|noplan|3|1|free|-');
  PERFORM pg_temp.ut_expect('591o ... in its school, in the lane it was given, with the database''s clock',
    (SELECT concat_ws('|', "schoolId" = a, urgent, "createdAt" <= clock_timestamp(), "notBefore" <= clock_timestamp()) FROM "OutboundNotices" WHERE id = made), 't|f|t|t');

  -- What it may not carry: recipients that do not match, entries that are no list, nobody at all, too many.
  FOREACH stmt IN ARRAY ARRAY[
    format($q$SELECT app.outbound_enqueue(%L, false, '[{"n":2}]', ARRAY[gen_random_uuid(), gen_random_uuid()], ARRAY[gen_random_uuid()])$q$, a),
    format($q$SELECT app.outbound_enqueue(%L, false, '{"n":1}', ARRAY[gen_random_uuid()], ARRAY[gen_random_uuid()])$q$, a),
    format($q$SELECT app.outbound_enqueue(%L, false, '[]', ARRAY[gen_random_uuid()], ARRAY[gen_random_uuid()])$q$, a),
    format($q$SELECT app.outbound_enqueue(%L, false, '[{"n":0}]', '{}', '{}')$q$, a),
    format($q$SELECT app.outbound_enqueue(%L, false, '[{"n":20001}]', ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 20001)), ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 20001)))$q$, a)
  ] LOOP
    PERFORM pg_temp.ut_expect('591o refused: ' || left(stmt, 80), split_part(pg_temp.ut_try(stmt), ' ', 1), '23514');
  END LOOP;
  PERFORM pg_temp.ut_expect('591o a school that is not one is refused', split_part(pg_temp.ut_try(format($q$SELECT pg_temp.h3_put(%L, false, 1)$q$, gen_random_uuid())), ' ', 1), '23503');
  PERFORM pg_temp.ut_expect('591o 20 000 recipients are not too many', pg_temp.ut_try(format($q$SELECT app.outbound_enqueue(%L, false, '[{"n":20000}]', ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 20000)), ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 20000)))$q$, a)), 'ok');
  RAISE NOTICE 'ut 591o (what a row carries): % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" ORDER BY id LIMIT 1);
BEGIN
  -- A queue of 5 000 waiting rows takes no more, and says so with its own code; one that is finished does not count.
  INSERT INTO "OutboundNotices" ("schoolId", entries, "recipientIds", "notificationIds")
  SELECT a, '[{"n":1}]'::jsonb, ARRAY[gen_random_uuid()], ARRAY[gen_random_uuid()] FROM generate_series(1, 4999);
  PERFORM pg_temp.ut_expect('591o the 5 000th row is taken', pg_temp.ut_try(format($q$SELECT pg_temp.h3_put(%L, false, 1)$q$, a)), 'ok');
  PERFORM pg_temp.ut_expect('591o the 5 001st is refused with the queue''s own code', pg_temp.ut_try(format($q$SELECT pg_temp.h3_put(%L, false, 1)$q$, a)), 'OB429');
  PERFORM pg_temp.ut_expect('591o ... and an alarm is refused too: the queue is one', pg_temp.ut_try(format($q$SELECT pg_temp.h3_put(%L, true, 1)$q$, a)), 'OB429');
  UPDATE "OutboundNotices" SET status = 'DONE', "finishedAt" = clock_timestamp(), entries = '[]', "recipientIds" = '{}', "notificationIds" = '{}'
   WHERE id = (SELECT id FROM "OutboundNotices" LIMIT 1);
  PERFORM pg_temp.ut_expect('591o a finished row makes room', pg_temp.ut_try(format($q$SELECT pg_temp.h3_put(%L, false, 1)$q$, a)), 'ok');
  RAISE NOTICE 'ut 591o (the full queue): % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 592o ----------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" ORDER BY id LIMIT 1);
  o1 uuid; o2 uuid; u1 uuid; later uuid;
  c1 text; c2 text; cu text; stale text; renewed text; tries text; md text; pd text;
BEGIN
  o1 := pg_temp.h3_put(a, false, 1);
  PERFORM pg_sleep(0.01);
  o2 := pg_temp.h3_put(a, false, 1);
  u1 := pg_temp.h3_put(a, true, 1);
  later := pg_temp.h3_put(a, false, 1);
  UPDATE "OutboundNotices" SET "notBefore" = clock_timestamp() + interval '10 minutes' WHERE id = later;

  -- The oldest of the lane first, the alarm in its own lane, a row that waits for its time is not due.
  SELECT notice_id::text, claim INTO STRICT c1, stale FROM app.outbound_claim('test-a', false, interval '2 minutes');
  PERFORM pg_temp.ut_expect('592o the oldest row of the ordinary lane is taken first', c1, o1::text);
  PERFORM pg_temp.ut_expect('592o ... held, tried once, with a lease two minutes long',
    (SELECT concat_ws('|', status, attempts, "claimedBy" = stale, "leaseUntil" > clock_timestamp() + interval '119 seconds', "leaseUntil" <= clock_timestamp() + interval '121 seconds') FROM "OutboundNotices" WHERE id = o1), 'CLAIMED|1|t|t|t');
  PERFORM pg_temp.ut_expect('592o the claim names its consumer', left(stale, 7), 'test-a/');
  SELECT notice_id::text, claim INTO STRICT c2, renewed FROM app.outbound_claim('test-b', false, interval '2 minutes');
  PERFORM pg_temp.ut_expect('592o a second consumer gets the next row, never the one that is held', c2, o2::text);
  PERFORM pg_temp.ut_expect('592o a third finds nothing due (the last waits for its time)', (SELECT count(*)::text FROM app.outbound_claim('test-c', false, interval '2 minutes')), '0');
  SELECT notice_id::text, claim INTO STRICT c2, cu FROM app.outbound_claim('test-u', true, interval '2 minutes');
  PERFORM pg_temp.ut_expect('592o the alarm is the urgent lane''s', c2, u1::text);
  PERFORM pg_temp.ut_expect('592o ... and the urgent lane has no other', (SELECT count(*)::text FROM app.outbound_claim('test-u', true, interval '2 minutes')), '0');
  PERFORM pg_temp.ut_expect('592o a lease is held to what is sensible: ten seconds at least, a quarter of an hour at most',
    (SELECT (extract(epoch FROM "leaseUntil" - clock_timestamp()) BETWEEN 100 AND 120)::text FROM "OutboundNotices" WHERE id = o1), 'true');

  -- Its lease runs out: another takes the row up, with the plan and counters it had, and the first is told no from then on.
  PERFORM pg_temp.ut_expect('592o the first holder plans', app.outbound_plan(o1, stale, '{"from":"x","mail":[],"push":[]}'::jsonb, interval '2 minutes')::text, 'true');
  PERFORM pg_temp.ut_expect('592o ... and advances', app.outbound_advance(o1, stale, interval '2 minutes', 1, 2, 3, 0, 0, 0)::text, 'true');
  UPDATE "OutboundNotices" SET "leaseUntil" = clock_timestamp() - interval '1 second' WHERE id = o1;
  SELECT notice_id::text, claim, plan::text, mail_done::text, push_done::text, attempts::text INTO STRICT c1, renewed, c2, md, pd, tries
    FROM app.outbound_claim('test-c', false, interval '2 minutes');
  PERFORM pg_temp.ut_expect('592o the row whose lease ran out is taken up', c1, o1::text);
  PERFORM pg_temp.ut_expect('592o ... with its plan, its counters and a second try', concat_ws('|', c2, md, pd, tries), '{"from": "x", "mail": [], "push": []}|1|2|2');
  PERFORM pg_temp.ut_expect('592o ... under a new claim', (renewed <> stale)::text, 'true');
  PERFORM pg_temp.ut_expect('592o the old holder is told no: advance', app.outbound_advance(o1, stale, interval '2 minutes', 9, 9, 9, 9, 9, 9)::text, 'false');
  PERFORM pg_temp.ut_expect('592o ... plan', app.outbound_plan(o1, stale, '{}'::jsonb, interval '2 minutes')::text, 'false');
  PERFORM pg_temp.ut_expect('592o ... release', app.outbound_release(o1, stale, interval '0 seconds')::text, 'false');
  PERFORM pg_temp.ut_expect('592o ... finish', app.outbound_finish(o1, stale, 'DONE', NULL)::text, 'false');
  PERFORM pg_temp.ut_expect('592o ... and nothing it tried changed the row', pg_temp.h3_row(o1), 'CLAIMED|2|1|2|3|0|0|0|plan|1|1|held|-');
  PERFORM pg_temp.ut_expect('592o a claim of another row is no claim of this', app.outbound_advance(o1, cu, interval '2 minutes', 9, 9, 9, 9, 9, 9)::text, 'false');
  RAISE NOTICE 'ut 592o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 593o ----------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" ORDER BY id LIMIT 1);
  r uuid; h text; second text;
  s0 integer; s1 integer; s2 integer; p0 integer; big integer;
BEGIN
  r := pg_temp.h3_put(a, false, 2);
  SELECT claim INTO STRICT h FROM app.outbound_claim('test', false, interval '2 minutes');

  -- The plan once.
  PERFORM pg_temp.ut_expect('593o the plan is stored once', app.outbound_plan(r, h, '{"from":"x","mail":[{"e":0,"bcc":["a@example.invalid"]}],"push":[]}'::jsonb, interval '2 minutes')::text, 'true');
  PERFORM pg_temp.ut_expect('593o ... and not again', app.outbound_plan(r, h, '{"from":"y","mail":[],"push":[]}'::jsonb, interval '2 minutes')::text, 'false');
  PERFORM pg_temp.ut_expect('593o ... the first one stays', (SELECT plan ->> 'from' FROM "OutboundNotices" WHERE id = r), 'x');

  -- The counters go forward and never back; the counts add; a negative count adds nothing.
  PERFORM pg_temp.ut_expect('593o advance', app.outbound_advance(r, h, interval '2 minutes', 3, 1, 49, 0, 5, 1)::text, 'true');
  PERFORM pg_temp.ut_expect('593o ... moved', pg_temp.h3_row(r), 'CLAIMED|1|3|1|49|0|5|1|plan|2|1|held|-');
  PERFORM app.outbound_advance(r, h, interval '2 minutes', 1, 0, 1, 2, -5, -7);
  PERFORM pg_temp.ut_expect('593o a counter does not go back, a count only grows', pg_temp.h3_row(r), 'CLAIMED|1|3|1|50|2|5|1|plan|2|1|held|-');
  UPDATE "OutboundNotices" SET "leaseUntil" = clock_timestamp() + interval '5 seconds' WHERE id = r;
  PERFORM app.outbound_advance(r, h, interval '90 seconds', 0, 0, 0, 0, 0, 0);
  PERFORM pg_temp.ut_expect('593o every step renews the lease', (SELECT ("leaseUntil" > clock_timestamp() + interval '80 seconds')::text FROM "OutboundNotices" WHERE id = r), 'true');

  -- Handed back: waiting again after its wait, with the plan and the counters.
  PERFORM pg_temp.ut_expect('593o release', app.outbound_release(r, h, interval '30 seconds')::text, 'true');
  PERFORM pg_temp.ut_expect('593o ... the row waits, free, with its plan', pg_temp.h3_row(r), 'PENDING|1|3|1|50|2|5|1|plan|2|1|free|-');
  PERFORM pg_temp.ut_expect('593o ... after its wait', (SELECT ("notBefore" > clock_timestamp() + interval '25 seconds' AND "notBefore" <= clock_timestamp() + interval '31 seconds')::text FROM "OutboundNotices" WHERE id = r), 'true');
  PERFORM pg_temp.ut_expect('593o ... and is not due before it', (SELECT count(*)::text FROM app.outbound_claim('test', false, interval '2 minutes')), '0');
  UPDATE "OutboundNotices" SET "notBefore" = clock_timestamp() WHERE id = r;
  SELECT claim INTO STRICT second FROM app.outbound_claim('test', false, interval '2 minutes');
  PERFORM pg_temp.ut_expect('593o ... due, it is taken again, a second time', pg_temp.h3_row(r), 'CLAIMED|2|3|1|50|2|5|1|plan|2|1|held|-');
  PERFORM app.outbound_release(r, second, interval '5 hours');
  PERFORM pg_temp.ut_expect('593o a wait is held to an hour', (SELECT ("notBefore" <= clock_timestamp() + interval '61 minutes')::text FROM "OutboundNotices" WHERE id = r), 'true');
  UPDATE "OutboundNotices" SET "notBefore" = clock_timestamp() WHERE id = r;
  SELECT claim INTO STRICT second FROM app.outbound_claim('test', false, interval '2 minutes');

  -- Finished: nothing about a person is left, only the counts.
  PERFORM pg_temp.ut_expect('593o finish', app.outbound_finish(r, second, 'DONE', NULL)::text, 'true');
  PERFORM pg_temp.ut_expect('593o ... the row is a few numbers', pg_temp.h3_row(r), 'DONE|3|3|1|50|2|5|1|noplan|0|0|free|-');
  PERFORM pg_temp.ut_expect('593o ... with a time it ended', (SELECT ("finishedAt" IS NOT NULL AND "leaseUntil" IS NULL AND "claimedBy" IS NULL)::text FROM "OutboundNotices" WHERE id = r), 'true');
  PERFORM pg_temp.ut_expect('593o a finished row is taken by nobody', (SELECT count(*)::text FROM app.outbound_claim('test', false, interval '2 minutes')), '0');
  PERFORM pg_temp.ut_expect('593o ... nor stepped, handed back or finished again',
    concat_ws('/', app.outbound_advance(r, second, interval '2 minutes', 9, 9, 9, 9, 9, 9), app.outbound_release(r, second, interval '0 seconds'), app.outbound_finish(r, second, 'DONE', NULL)), 'f/f/f');
  -- The database itself will not keep a person on a finished row, whatever writes to it.
  PERFORM pg_temp.ut_expect('593o a row cannot be finished with its recipients left',
    split_part(pg_temp.ut_try(format($q$UPDATE "OutboundNotices" SET "recipientIds" = ARRAY[gen_random_uuid()], "notificationIds" = ARRAY[gen_random_uuid()] WHERE id = %L$q$, r)), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('593o ... or its notices', split_part(pg_temp.ut_try(format($q$UPDATE "OutboundNotices" SET entries = '[{"n":1}]' WHERE id = %L$q$, r)), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('593o ... or its plan', split_part(pg_temp.ut_try(format($q$UPDATE "OutboundNotices" SET plan = '{}' WHERE id = %L$q$, r)), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('593o a status that is not one is refused', split_part(pg_temp.ut_try(format($q$UPDATE "OutboundNotices" SET status = 'LOST' WHERE id = %L$q$, r)), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('593o a row cannot be held with no lease', split_part(pg_temp.ut_try(format($q$UPDATE "OutboundNotices" SET "claimedBy" = 'x' WHERE id = %L$q$, pg_temp.h3_put(a, false, 1))), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('593o a reason is for a row that gave up', split_part(pg_temp.ut_try(format($q$UPDATE "OutboundNotices" SET reason = 'STALE' WHERE id = %L$q$, r)), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('593o a count is not negative', split_part(pg_temp.ut_try(format($q$UPDATE "OutboundNotices" SET "mailsSent" = -1 WHERE id = %L$q$, r)), ' ', 1), '23514');

  -- The pace: the first right away, the next a step after it, one channel apart from the other.
  s0 := app.outbound_slot('EMAIL', 500);
  s1 := app.outbound_slot('EMAIL', 500);
  s2 := app.outbound_slot('EMAIL', 500);
  p0 := app.outbound_slot('PUSH', 200);
  PERFORM pg_temp.ut_expect('593o the first mail goes at once', s0::text, '0');
  PERFORM pg_temp.ut_expect('593o the next a step after it', (s1 BETWEEN 400 AND 500)::text, 'true');
  PERFORM pg_temp.ut_expect('593o the one after that two steps after the first', (s2 BETWEEN 900 AND 1000)::text, 'true');
  PERFORM pg_temp.ut_expect('593o a push asks for its own pace, and gets its first at once', p0::text, '0');
  -- A volatile function twice in a BETWEEN is two slots: the answer is read once.
  big := app.outbound_slot('PUSH', 2000000000);
  PERFORM pg_temp.ut_expect('593o the next slot comes a step after the last, and a step is held to ten seconds', (big BETWEEN 150 AND 200)::text, 'true');
  big := app.outbound_slot('PUSH', 0);
  PERFORM pg_temp.ut_expect('593o ... the one after the long step waits ten seconds for it, and no more', (big BETWEEN 9900 AND 10200)::text, 'true');
  big := app.outbound_slot('PUSH', 1);
  PERFORM pg_temp.ut_expect('593o a step of nothing is a millisecond, so the slots still follow one another', (big BETWEEN 10000 AND 10201)::text, 'true');
  PERFORM pg_temp.ut_expect('593o a channel that does not exist has no pace', split_part(pg_temp.ut_try($q$SELECT app.outbound_slot('SMS', 500)$q$), ' ', 1), '23514');
  RAISE NOTICE 'ut 593o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 594o ----------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  a uuid := (SELECT id FROM "Schools" ORDER BY id LIMIT 1);
  b uuid := (SELECT id FROM "Schools" ORDER BY id OFFSET 1 LIMIT 1);
  fresh uuid; old uuid; worn uuid; held uuid; heldold uuid; done8 uuid; done6 uuid; gone text; edge19 uuid; edge29 uuid;
  ua uuid; ub uuid; ui uuid; ue uuid; uo uuid;
BEGIN
  -- The sweep: what has waited 20 hours or been tried 30 times gives up, emptied; what is held by a live lease is not touched; finished rows
  -- live a week.
  fresh := pg_temp.h3_put(a, false, 1);
  old := pg_temp.h3_put(a, false, 1);
  worn := pg_temp.h3_put(a, false, 1);
  held := pg_temp.h3_put(a, false, 1);
  heldold := pg_temp.h3_put(a, false, 1);
  edge19 := pg_temp.h3_put(a, false, 1);
  edge29 := pg_temp.h3_put(a, false, 1);
  UPDATE "OutboundNotices" SET "createdAt" = clock_timestamp() - interval '19 hours' WHERE id = edge19;
  UPDATE "OutboundNotices" SET attempts = 29 WHERE id = edge29;
  UPDATE "OutboundNotices" SET "createdAt" = clock_timestamp() - interval '21 hours' WHERE id = old;
  UPDATE "OutboundNotices" SET attempts = 30 WHERE id = worn;
  UPDATE "OutboundNotices" SET "createdAt" = clock_timestamp() - interval '21 hours', status = 'CLAIMED', "claimedBy" = 'live', "leaseUntil" = clock_timestamp() + interval '1 minute' WHERE id = held;
  UPDATE "OutboundNotices" SET "createdAt" = clock_timestamp() - interval '21 hours', status = 'CLAIMED', "claimedBy" = 'dead', "leaseUntil" = clock_timestamp() - interval '1 minute' WHERE id = heldold;
  INSERT INTO "OutboundNotices" ("schoolId", entries, "recipientIds", "notificationIds", status, "finishedAt") VALUES (a, '[]', '{}', '{}', 'DONE', clock_timestamp() - interval '8 days') RETURNING id INTO done8;
  INSERT INTO "OutboundNotices" ("schoolId", entries, "recipientIds", "notificationIds", status, "finishedAt") VALUES (a, '[]', '{}', '{}', 'DONE', clock_timestamp() - interval '6 days') RETURNING id INTO done6;
  PERFORM pg_temp.ut_expect('594o the sweep gave up three rows and removed one', (SELECT gave_up || '/' || deleted FROM app.outbound_sweep()), '3/1');
  PERFORM pg_temp.ut_expect('594o a young row waits as it did', pg_temp.h3_row(fresh), 'PENDING|0|0|0|0|0|0|0|noplan|1|1|free|-');
  PERFORM pg_temp.ut_expect('594o ... one of 19 hours, under the 20, waits too', pg_temp.h3_row(edge19), 'PENDING|0|0|0|0|0|0|0|noplan|1|1|free|-');
  PERFORM pg_temp.ut_expect('594o ... and one tried 29 times, under the 30', pg_temp.h3_row(edge29), 'PENDING|29|0|0|0|0|0|0|noplan|1|1|free|-');
  PERFORM pg_temp.ut_expect('594o one that waited 21 hours gave up, emptied, for its age', pg_temp.h3_row(old), 'GAVE_UP|0|0|0|0|0|0|0|noplan|0|0|free|STALE');
  PERFORM pg_temp.ut_expect('594o one tried 30 times gave up, for its tries', pg_temp.h3_row(worn), 'GAVE_UP|30|0|0|0|0|0|0|noplan|0|0|free|ATTEMPTS');
  PERFORM pg_temp.ut_expect('594o one held by a live lease is left alone, however old', pg_temp.h3_row(held), 'CLAIMED|0|0|0|0|0|0|0|noplan|1|1|held|-');
  PERFORM pg_temp.ut_expect('594o one whose holder is gone gave up', pg_temp.h3_row(heldold), 'GAVE_UP|0|0|0|0|0|0|0|noplan|0|0|free|STALE');
  PERFORM pg_temp.ut_expect('594o a finished row of eight days is gone', (SELECT count(*)::text FROM "OutboundNotices" WHERE id = done8), '0');
  PERFORM pg_temp.ut_expect('594o ... one of six days is kept', (SELECT count(*)::text FROM "OutboundNotices" WHERE id = done6), '1');
  PERFORM pg_temp.ut_expect('594o a second sweep has nothing to do', (SELECT gave_up || '/' || deleted FROM app.outbound_sweep()), '0/0');

  -- The addresses: active people of the school with something in the box, nobody else's.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt") VALUES (a, 'h3-a@example.invalid', 'H', 'A', 'GUARDIAN', gen_random_uuid(), now()) RETURNING id INTO ua;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt") VALUES (b, 'h3-b@example.invalid', 'H', 'B', 'GUARDIAN', gen_random_uuid(), now()) RETURNING id INTO ub;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "isActive", "authId", "updatedAt") VALUES (a, 'h3-i@example.invalid', 'H', 'I', 'GUARDIAN', false, gen_random_uuid(), now()) RETURNING id INTO ui;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt") VALUES (a, '  ', 'H', 'E', 'GUARDIAN', gen_random_uuid(), now()) RETURNING id INTO ue;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt") VALUES (a, 'h3-o@example.invalid', 'H', 'O', 'GUARDIAN', gen_random_uuid(), now()) RETURNING id INTO uo;
  PERFORM pg_temp.ut_expect('594o the address of an active person of the school, and of nobody else''s, inactive or without one',
    (SELECT string_agg(email, ',' ORDER BY email) FROM app.outbound_addresses(a, ARRAY[ua, ub, ui, ue, uo, gen_random_uuid()])), 'h3-a@example.invalid,h3-o@example.invalid');
  PERFORM pg_temp.ut_expect('594o ... a person who is gone has none', (SELECT count(*)::text FROM app.outbound_addresses(a, ARRAY[gen_random_uuid()])), '0');
  PERFORM pg_temp.ut_expect('594o ... and the other school''s person is the other school''s', (SELECT string_agg(email, ',') FROM app.outbound_addresses(b, ARRAY[ua, ub])), 'h3-b@example.invalid');

  -- The guard: any login at all is refused, by every door, and an empty one is not a login.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-000000000001')::text, true);
  FOREACH gone IN ARRAY ARRAY[
    $q$SELECT app.outbound_enqueue(gen_random_uuid(), false, '[]', '{}', '{}')$q$, $q$SELECT * FROM app.outbound_claim('x', false, interval '1 minute')$q$,
    $q$SELECT app.outbound_plan(gen_random_uuid(), 'x', '{}', interval '1 minute')$q$, $q$SELECT app.outbound_advance(gen_random_uuid(), 'x', interval '1 minute', 0, 0, 0, 0, 0, 0)$q$,
    $q$SELECT app.outbound_finish(gen_random_uuid(), 'x', 'DONE', NULL)$q$, $q$SELECT app.outbound_release(gen_random_uuid(), 'x', interval '1 minute')$q$,
    $q$SELECT app.outbound_slot('EMAIL', 500)$q$, $q$SELECT * FROM app.outbound_sweep()$q$] LOOP
    PERFORM pg_temp.ut_expect('594o refused to a login: ' || left(gone, 40), pg_temp.ut_try(gone), 'OB403');
  END LOOP;
  PERFORM pg_temp.ut_expect('594o ... and the addresses are none to a login', (SELECT count(*)::text FROM app.outbound_addresses(a, ARRAY[ua, uo])), '0');
  -- A subject alone, and claims that are an empty object, are logins too, for every door.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
  FOREACH gone IN ARRAY ARRAY[
    $q$SELECT app.outbound_enqueue(gen_random_uuid(), false, '[]', '{}', '{}')$q$, $q$SELECT * FROM app.outbound_claim('x', false, interval '1 minute')$q$,
    $q$SELECT app.outbound_plan(gen_random_uuid(), 'x', '{}', interval '1 minute')$q$, $q$SELECT app.outbound_advance(gen_random_uuid(), 'x', interval '1 minute', 0, 0, 0, 0, 0, 0)$q$,
    $q$SELECT app.outbound_finish(gen_random_uuid(), 'x', 'DONE', NULL)$q$, $q$SELECT app.outbound_release(gen_random_uuid(), 'x', interval '1 minute')$q$,
    $q$SELECT app.outbound_slot('EMAIL', 500)$q$, $q$SELECT * FROM app.outbound_sweep()$q$] LOOP
    PERFORM pg_temp.ut_expect('594o a lone subject is a login too: ' || left(gone, 40), pg_temp.ut_try(gone), 'OB403');
  END LOOP;
  PERFORM pg_temp.ut_expect('594o ... and its addresses are none', (SELECT count(*)::text FROM app.outbound_addresses(a, ARRAY[ua, uo])), '0');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  FOREACH gone IN ARRAY ARRAY[$q$SELECT * FROM app.outbound_claim('x', false, interval '1 minute')$q$, $q$SELECT app.outbound_finish(gen_random_uuid(), 'x', 'DONE', NULL)$q$, $q$SELECT * FROM app.outbound_sweep()$q$] LOOP
    PERFORM pg_temp.ut_expect('594o claims that are an empty object are a login too: ' || left(gone, 40), pg_temp.ut_try(gone), 'OB403');
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('594o the empty strings a pooled connection reads are none', pg_temp.ut_try($q$SELECT app.outbound_slot('EMAIL', 500)$q$), 'ok');
  RAISE NOTICE 'ut 594o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 595o ----------------------------------------------------------------------
-- Vad kön får veta om en ledighetsansökan (K6b, 20270401090000): vilka av dem den frågar om som inte längre väntar, i skolan
-- den frågar för. En beslutad, en tillbakadragen, en en vårdnadshavares nej avslutat och en som inte finns (eller är en annan
-- skolas) är stängda; bara en som väntar är öppen. Skolans namn är skolans, och ingen för en skola som inte finns.
BEGIN;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school');
  pupil uuid;
  waiting uuid; approved uuid; rejected uuid; declined uuid; withdrawn uuid; nobody uuid := gen_random_uuid();
  asked uuid[];
  got text;
BEGIN
  SELECT id INTO STRICT pupil FROM "Users" WHERE "schoolId" = ps AND role = 'STUDENT' AND "isActive" ORDER BY "createdAt", id LIMIT 1;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  -- Ägarens rader: den vanliga vägen till varje status (beslutet, vårdnadshavarens nej, tillbakadragandet) prövar andra
  -- avsnitt, och här räknas bara vad statusen står på. Vakten tas undan, och allt rullas tillbaka.
  ALTER TABLE "LeaveRequests" DISABLE TRIGGER "LeaveRequests_gate";
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  SELECT ps, pupil, pupil, d, d, 'ut 595o' FROM unnest(ARRAY[date '2033-01-10', date '2033-01-11', date '2033-01-12', date '2033-01-13', date '2033-01-14']) d;
  SELECT id INTO waiting FROM "LeaveRequests" WHERE reason = 'ut 595o' AND "startDate" = date '2033-01-10';
  SELECT id INTO approved FROM "LeaveRequests" WHERE reason = 'ut 595o' AND "startDate" = date '2033-01-11';
  SELECT id INTO rejected FROM "LeaveRequests" WHERE reason = 'ut 595o' AND "startDate" = date '2033-01-12';
  SELECT id INTO declined FROM "LeaveRequests" WHERE reason = 'ut 595o' AND "startDate" = date '2033-01-13';
  SELECT id INTO withdrawn FROM "LeaveRequests" WHERE reason = 'ut 595o' AND "startDate" = date '2033-01-14';
  UPDATE "LeaveRequests" SET status = 'APPROVED', "decidedAt" = now(), "decidedAs" = 'ADMIN' WHERE id = approved;
  UPDATE "LeaveRequests" SET status = 'REJECTED', "decidedAt" = now(), "decidedAs" = 'ADMIN' WHERE id = rejected;
  -- A request a guardian's no ended is one the school asked every guardian to consent to (a CHECK).
  UPDATE "LeaveRequests" SET status = 'GUARDIAN_DECLINED', "decidedAt" = now(), "consentRequired" = true WHERE id = declined;
  UPDATE "LeaveRequests" SET status = 'WITHDRAWN', "decidedAt" = now() WHERE id = withdrawn;
  asked := ARRAY[waiting, approved, rejected, declined, withdrawn, nobody];

  SELECT string_agg(name, ',' ORDER BY name) INTO got
    FROM (SELECT CASE r.request_id WHEN waiting THEN 'waiting' WHEN approved THEN 'approved' WHEN rejected THEN 'rejected'
                                   WHEN declined THEN 'declined' WHEN withdrawn THEN 'withdrawn' WHEN nobody THEN 'nobody' ELSE 'other' END AS name
            FROM app.outbound_closed_leave_requests(ps, asked) r) a;
  PERFORM pg_temp.ut_expect('595o all but the one that waits are closed', got, 'approved,declined,nobody,rejected,withdrawn');
  PERFORM pg_temp.ut_expect('595o in another school none of them waits',
    (SELECT count(*)::text FROM app.outbound_closed_leave_requests(other, asked)), '6');
  PERFORM pg_temp.ut_expect('595o asked about none, none are told',
    (SELECT count(*)::text FROM app.outbound_closed_leave_requests(ps, '{}'::uuid[])), '0');
  PERFORM pg_temp.ut_expect('595o the school is named',
    coalesce(app.outbound_school_name(ps), '-'), (SELECT name FROM "Schools" WHERE id = ps));
  PERFORM pg_temp.ut_expect('595o ... and no school at all has no name', coalesce(app.outbound_school_name(gen_random_uuid()), '-'), '-');
  RAISE NOTICE 'ut 595o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 596o ----------------------------------------------------------------------
-- En myndig elev (K6b, 20270402090000): dagen i PupilAdultDates, vem som läser och skriver den, vad loggen säger, och vems ledigheten är före
-- och efter den dagen. Två egna skolor planteras som ägaren; sedan agerar var och en genom API-rollen med sina egna claims.
-- Allt rullas tillbaka.
--
--   * dagen läses av skolans administratörer och synken och ingen annan: inte av eleven själv, en lärare, en vårdnadshavare, en annan
--     skolas administratör eller PostgRESTs roll; eleven får ja eller nej som ett fält på sin egen rad (ofAge), ingen annan får det;
--   * dagen skrivs av expeditionen, en fullständig administratör och synken; en elev, en lärare, en vårdnadshavare och en annan
--     skolas administratör, en schemaläggare utan PERSONAL, en läsare och en integrationsnyckel nekas;
--   * loggen säger vem och från vad till vad, dagen kräver en elev och försvinner med elevrollen;
--   * dagen före: eleven ansöker inte, vårdnadshavaren ansöker, läser och samtycker, och godkännandet väntar på samtycket;
--   * på dagen: eleven ansöker, vårdnadshavaren läser ingen ansökan (inte heller sin egen eller en äldre), skriver ingen (ansökan,
--     samtycke, tillbakadragande), ser inte frånvaron en beviljad ledighet skrev eller notiserna om ledigheten, samtycket håller
--     inte ansökan, beslutet går till eleven och inget mejl eller push går till vårdnadshavaren;
--   * en väntande ansökan som en vårdnadshavare lämnat får den myndiga eleven dra tillbaka, och ingen före den dagen;
--   * en annan skolas myndiga elev ansöker inte i skolan.
BEGIN;
-- The statement that sets (or, with no day, takes away) a pupil's day, to run as whoever is acting.
CREATE FUNCTION pg_temp.k6b_day(p_pupil uuid, p_school uuid, p_day date) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN p_day IS NULL THEN format('DELETE FROM "PupilAdultDates" WHERE "userId" = %L', p_pupil)
         ELSE format('INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES (%L, %L, %L) '
                     || 'ON CONFLICT ("userId") DO UPDATE SET "adultFrom" = excluded."adultFrom"', p_pupil, p_school, p_day) END
$f$;
DO $$
DECLARE
  a uuid; b uuid;
  admin uuid; planner uuid; expedition uuid; reader uuid; teacher uuid; g1 uuid; g2 uuid; p1 uuid; p2 uuid; admin_b uuid; pupil_b uuid;
  r1 uuid; r2 uuid;
  decided uuid; other uuid; asked uuid; r3 uuid;
  subs jsonb := '{}'::jsonb;
  who text;
  touched bigint;
  stmt text;
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS myndig A', 'rls-myndig-a', now()) RETURNING id INTO a;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS myndig B', 'rls-myndig-b', now()) RETURNING id INTO b;
  FOR who IN SELECT unnest(ARRAY['admin', 'planner', 'expedition', 'reader', 'teacher', 'g1', 'g2', 'p1', 'p2', 'admin_b', 'pupil_b']) LOOP
    subs := subs || jsonb_build_object(who, gen_random_uuid());
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (CASE WHEN who IN ('admin_b', 'pupil_b') THEN b ELSE a END, 'rls-myndig-' || who || '@example.invalid', 'M', who,
            (CASE WHEN who IN ('admin', 'planner', 'expedition', 'reader', 'admin_b') THEN 'SCHOOL_ADMIN' WHEN who = 'teacher' THEN 'TEACHER'
                  WHEN who IN ('g1', 'g2') THEN 'GUARDIAN' ELSE 'STUDENT' END)::"UserRole",
            (CASE who WHEN 'planner' THEN 'SCHEMALAGGARE' WHEN 'expedition' THEN 'EXPEDITION' WHEN 'reader' THEN 'LASARE' END)::"AdminProfile",
            (subs ->> who)::uuid, true, now());
  END LOOP;
  SELECT id INTO admin FROM "Users" WHERE "authId" = (subs ->> 'admin')::uuid;
  SELECT id INTO planner FROM "Users" WHERE "authId" = (subs ->> 'planner')::uuid;
  SELECT id INTO expedition FROM "Users" WHERE "authId" = (subs ->> 'expedition')::uuid;
  SELECT id INTO reader FROM "Users" WHERE "authId" = (subs ->> 'reader')::uuid;
  SELECT id INTO teacher FROM "Users" WHERE "authId" = (subs ->> 'teacher')::uuid;
  SELECT id INTO g1 FROM "Users" WHERE "authId" = (subs ->> 'g1')::uuid;
  SELECT id INTO g2 FROM "Users" WHERE "authId" = (subs ->> 'g2')::uuid;
  SELECT id INTO p1 FROM "Users" WHERE "authId" = (subs ->> 'p1')::uuid;
  SELECT id INTO p2 FROM "Users" WHERE "authId" = (subs ->> 'p2')::uuid;
  SELECT id INTO pupil_b FROM "Users" WHERE "authId" = (subs ->> 'pupil_b')::uuid;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (a, g1, p1), (a, g2, p1);
  INSERT INTO "LeavePolicies" ("schoolId", "requireAllGuardians") VALUES (a, true);
  -- The owner writes: a seed or a correction by hand, with no person and no principal.
  PERFORM pg_temp.ut_expect('596o the owner sets a pupil''s day', pg_temp.ut_try(pg_temp.k6b_day(pupil_b, b, today - 1)), 'ok');
  PERFORM pg_temp.ut_expect('596o ... on a pupil, and no one else',
    pg_temp.ut_try(pg_temp.k6b_day(teacher, a, today)), '23514 PupilAdultDates_only_a_pupil');
  PERFORM pg_temp.ut_expect('596o the rule: from the day on, in Europe/Stockholm',
    concat_ws('/', app.pupil_is_of_age(today - 1)::text, app.pupil_is_of_age(today)::text, app.pupil_is_of_age(today + 1)::text, app.pupil_is_of_age(NULL)::text),
    'true/true/false/false');
  -- The rule at chosen instants, so that it is the Stockholm day and not the UTC day that counts, also in the hours between them: the
  -- last second before the Stockholm midnight, the midnight itself, an hour when UTC is still the day before, both changes of the clock
  -- and 29 February.
  PERFORM pg_temp.ut_expect('596o the rule at chosen instants, in Stockholm and not in UTC',
    (SELECT string_agg(app.pupil_is_of_age_at(v.d::date, v.t::timestamptz)::text, '/' ORDER BY v.n) FROM (VALUES
       (1, '2027-04-02', '2027-04-01T21:59:59Z'), (2, '2027-04-02', '2027-04-01T22:00:00Z'), (3, '2027-04-02', '2027-04-01T23:30:00Z'),
       (4, '2027-02-10', '2027-02-09T22:59:59Z'), (5, '2027-02-10', '2027-02-09T23:00:00Z'),
       (6, '2027-03-28', '2027-03-27T22:59:59Z'), (7, '2027-03-28', '2027-03-27T23:00:00Z'),
       (8, '2027-10-31', '2027-10-30T21:59:59Z'), (9, '2027-10-31', '2027-10-30T22:00:00Z'),
       (10, '2028-02-29', '2028-02-28T22:59:59Z'), (11, '2028-02-29', '2028-02-28T23:00:00Z'),
       (12, NULL, '2027-04-02T00:00:00Z')) AS v(n, d, t)),
    'false/true/true/false/true/false/true/false/true/false/true/false');

  SET LOCAL ROLE app_authenticated;
  PERFORM pg_temp.ut_expect('596o expected to act as app_authenticated', current_user::text, 'app_authenticated');

  -- p2 has a day, so there is a row to read, change and take away.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'expedition')::text, true);
  PERFORM pg_temp.ut_expect('596o the expedition writes a day', pg_temp.ut_try(pg_temp.k6b_day(p2, a, today + 40)), 'ok');
  FOREACH who IN ARRAY ARRAY['p1', 'p2', 'teacher', 'g1', 'admin_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('596o ' || who || ' reads no day, also not their own',
      (SELECT count(*)::text FROM "PupilAdultDates" WHERE "userId" = p2), '0');
    UPDATE "PupilAdultDates" SET "adultFrom" = today WHERE "userId" = p2;
    GET DIAGNOSTICS touched = ROW_COUNT;
    PERFORM pg_temp.ut_expect('596o ' || who || ' changes none', touched::text, '0');
    DELETE FROM "PupilAdultDates" WHERE "userId" = p2;
    GET DIAGNOSTICS touched = ROW_COUNT;
    PERFORM pg_temp.ut_expect('596o ' || who || ' takes none away', touched::text, '0');
    PERFORM pg_temp.ut_expect('596o ' || who || ' writes none', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today)), '42501');
  END LOOP;
  -- A schemaläggare and a läsare read the register and write no day.
  FOREACH who IN ARRAY ARRAY['planner', 'reader'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('596o ' || who || ' reads the day',
      (SELECT "adultFrom"::text FROM "PupilAdultDates" WHERE "userId" = p2), (today + 40)::text);
    PERFORM pg_temp.ut_expect('596o ' || who || ' without PERSONAL writes none', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today)), '42501');
    DELETE FROM "PupilAdultDates" WHERE "userId" = p2;
    GET DIAGNOSTICS touched = ROW_COUNT;
    PERFORM pg_temp.ut_expect('596o ' || who || ' without PERSONAL takes none away', touched::text, '0');
  END LOOP;
  -- PostgREST's role, which the web and the app read with, reaches the table not at all.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.ut_expect('596o PostgREST''s role reads no day, not even an administrator''s',
    pg_temp.ut_try('SELECT count(*) FROM "PupilAdultDates"'), '42501');
  RESET ROLE;
  SET LOCAL ROLE app_authenticated;
  -- An integration key is refused; the register's sync, a principal with no person, reads and writes (the import).
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('app.service_school_id', a::text, true);
  PERFORM pg_temp.ut_expect('596o an integration key reads none', (SELECT count(*)::text FROM "PupilAdultDates"), '0');
  PERFORM pg_temp.ut_expect('596o ... and is refused', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today)), '42501');
  PERFORM set_config('app.service_school_id', '', true);
  PERFORM set_config('app.sync_school_id', a::text, true);
  PERFORM pg_temp.ut_expect('596o the sync reads the days of its school', (SELECT count(*)::text FROM "PupilAdultDates"), '1');
  PERFORM pg_temp.ut_expect('596o ... writes a pupil''s day', pg_temp.ut_try(pg_temp.k6b_day(p2, a, today + 400)), 'ok');
  DELETE FROM "PupilAdultDates" WHERE "userId" = p2;
  GET DIAGNOSTICS touched = ROW_COUNT;
  PERFORM pg_temp.ut_expect('596o ... and takes none away', touched::text, '0');
  PERFORM set_config('app.sync_school_id', '', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'expedition')::text, true);
  PERFORM pg_temp.ut_expect('596o the expedition takes it away', pg_temp.ut_try(pg_temp.k6b_day(p2, a, NULL)), 'ok');

  -- The expedition sets, the administrator moves and takes away: each logged with who.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'expedition')::text, true);
  PERFORM pg_temp.ut_expect('596o the expedition sets the day', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today + 1)), 'ok');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  PERFORM pg_temp.ut_expect('596o a full administrator takes it away', pg_temp.ut_try(pg_temp.k6b_day(p1, a, NULL)), 'ok');
  PERFORM pg_temp.ut_expect('596o ... and sets it again', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today + 1)), 'ok');
  PERFORM pg_temp.ut_expect('596o the log says who, from what to what, and when',
    (SELECT string_agg(concat_ws('|', coalesce("fromAdultFrom"::text, '-'), coalesce("toAdultFrom"::text, '-'), CASE "actorId" WHEN expedition THEN 'expedition' WHEN admin THEN 'admin' ELSE '?' END,
                                 "fromRole", "toRole", ("createdAt" > now() - interval '1 minute')), ';' ORDER BY "createdAt")
       FROM "UserRoleChanges" WHERE "userId" = p1),
    format('-|%1$s|expedition|STUDENT|STUDENT|t;%1$s|-|admin|STUDENT|STUDENT|t;-|%1$s|admin|STUDENT|STUDENT|t', today + 1));
  -- A statement of its own for each: a subquery in the update's own statement would read the log as it stood before it.
  PERFORM pg_temp.ut_expect('596o writing the day it has', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today + 1)), 'ok');
  PERFORM pg_temp.ut_expect('596o ... is no log row', (SELECT count(*)::text FROM "UserRoleChanges" WHERE "userId" = p1), '3');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'p1')::text, true);
  PERFORM pg_temp.ut_expect('596o the pupil reads no log, not even their own', (SELECT count(*)::text FROM "UserRoleChanges" WHERE "userId" = p1), '0');
  -- The pupil's yes or no is a field of their own row, for PostgREST's role; of anybody else's row it says no.
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.ut_expect('596o the day before, the pupil is not of age', (SELECT public."ofAge"(u)::text FROM "Users" u WHERE u.id = p1), 'false');
  RESET ROLE;
  SET LOCAL ROLE app_authenticated;

  -- THE DAY BEFORE (adultFrom is tomorrow): the pupil files nothing, the guardians file, read and consent.
  PERFORM pg_temp.ut_expect('596o the day before, the pupil files nothing', pg_temp.ut_try(format(
    'INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-06'', ''2034-03-06'', ''596o före'')', a, p1, p1)), '42501');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  r1 := gen_random_uuid();
  INSERT INTO "LeaveRequests" (id, "schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (r1, a, p1, g1, '2034-03-07', '2034-03-07', '596o vårdnad');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  r2 := gen_random_uuid();
  INSERT INTO "LeaveRequests" (id, "schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (r2, a, p1, admin, '2034-03-08', '2034-03-08', '596o admin');
  PERFORM pg_temp.ut_expect('596o ... a request waits for the other guardian', pg_temp.ut_try(format(
    'UPDATE "LeaveRequests" SET status = ''APPROVED'', "decidedById" = %L, "decidedAs" = ''ADMIN'', "decidedAt" = now() WHERE id = %L', admin, r1)), 'LV412');
  PERFORM pg_temp.ut_expect('596o ... and the decision would go to who applied', app.leave_decision_recipient(r1)::text, g1::text);
  -- What a granted leave writes, what a guardian reports, and the notices a guardian has: planted by the owner.
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, type, note, "grantedLeave")
  VALUES (a, p1, admin, '2034-03-01', 'OTHER', 'Approved leave', true), (a, p1, g1, '2034-03-02', 'SICK', NULL, false);
  INSERT INTO "Notifications" ("schoolId", "userId", type, meta) VALUES
    (a, g1, 'LEAVE_DECIDED', jsonb_build_object('status', 'APPROVED', 'startDate', '2034-03-07', 'endDate', '2034-03-07')) RETURNING id INTO decided;
  INSERT INTO "Notifications" ("schoolId", "userId", type, meta) VALUES (a, g1, 'LESSON_CANCELLED', '{}') RETURNING id INTO other;
  SELECT id INTO asked FROM "Notifications" WHERE "userId" = g2 AND type = 'LEAVE_CONSENT_REQUESTED' AND meta ->> 'leaveRequestId' = r1::text;
  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  -- Three notices: the decision and the lesson planted, and the request for consent to the administrator's filing.
  PERFORM pg_temp.ut_expect('596o the day before, the guardian reads the requests, the absences and the notices',
    concat_ws('/', (SELECT count(*) FROM "LeaveRequests"), (SELECT count(*) FROM "AbsenceReports"), (SELECT count(*) FROM "Notifications" WHERE "userId" = g1),
              (SELECT count(*) FROM app.leave_consent_facts(ARRAY[r1]))), '2/2/3/1');

  -- A guardian whose link has gone since they were asked is sent no request for consent; one still linked is (the delivery asks).
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM "GuardianStudents" WHERE "guardianId" = g2 AND "studentId" = p1;
  SET LOCAL ROLE app_authenticated;
  PERFORM pg_temp.ut_expect('596o no request for consent goes to a guardian who is no longer the pupil''s',
    (SELECT string_agg(CASE h.notification_id WHEN asked THEN 'gone' ELSE 'linked' END, ',' ORDER BY 1)
       FROM app.outbound_hidden_leave_notices(a, ARRAY[asked,
         (SELECT id FROM "Notifications" WHERE "userId" = g1 AND type = 'LEAVE_CONSENT_REQUESTED' AND meta ->> 'leaveRequestId' = r2::text)]) h), 'gone');
  RESET ROLE;
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (a, g2, p1);
  SET LOCAL ROLE app_authenticated;

  -- ON THE DAY (adultFrom is today): the leave is the pupil's.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  PERFORM pg_temp.ut_expect('596o the day comes', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today)), 'ok');
  -- An old decision names no request: one about a child who is not of age, on the same days as the one of age, is that child's.
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (a, p2, g1, '2034-03-07', '2034-03-07', '596o syskon');
  PERFORM pg_temp.ut_expect('596o an old decision is hidden for the child of age and not for the one who is not',
    concat_ws('/', app.leave_notice_is_hidden(a, g1, 'LEAVE_DECIDED', jsonb_build_object('studentName', 'M p2', 'startDate', '2034-03-07', 'endDate', '2034-03-07'))::text,
              app.leave_notice_is_hidden(a, g1, 'LEAVE_DECIDED', jsonb_build_object('studentName', 'M p1', 'startDate', '2034-03-07', 'endDate', '2034-03-07'))::text,
              app.leave_notice_is_hidden(a, g1, 'LEAVE_DECIDED', jsonb_build_object('startDate', '2034-03-07', 'endDate', '2034-03-07'))::text),
    'false/true/true');
  DELETE FROM "LeaveRequests" WHERE reason = '596o syskon';
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'p1')::text, true);
  PERFORM pg_temp.ut_expect('596o ... the pupil reads yes on their own row', (SELECT public."ofAge"(u)::text FROM "Users" u WHERE u.id = p1), 'true');
  -- That role reads no row but the signed-in person's own. The API's role reads others', and is told no about them.
  RESET ROLE;
  SET LOCAL ROLE app_authenticated;
  FOREACH who IN ARRAY ARRAY['g1', 'teacher', 'admin'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('596o ' || who || ' is told nothing about the pupil''s row', (SELECT public."ofAge"(u)::text FROM "Users" u WHERE u.id = p1), 'false');
  END LOOP;
  -- The gateway's yes or no answers about the asker and the asker's own children alone: nobody else is told even that.
  FOR who IN SELECT unnest(ARRAY['p1', 'g1', 'g2', 'p2', 'teacher', 'admin', 'reader', 'admin_b']) LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('596o leave_pupil_of_age, asked by ' || who, app.leave_pupil_of_age(p1)::text,
      CASE WHEN who IN ('p1', 'g1', 'g2') THEN 'true' ELSE 'false' END);
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('596o on the day, the guardian reads no request and no reported absence, also their own; the leave notice is gone',
    concat_ws('/', (SELECT count(*) FROM "LeaveRequests"), (SELECT count(*) FROM "AbsenceReports"), (SELECT string_agg(type::text, ',') FROM "Notifications" WHERE "userId" = g1),
              (SELECT count(*) FROM app.leave_consent_facts(ARRAY[r1]))), '0/0/LESSON_CANCELLED/0');
  PERFORM pg_temp.ut_expect('596o ... files nothing', pg_temp.ut_try(format(
    'INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-09'', ''2034-03-09'', ''596o sent'')', a, p1, g1)), '42501');
  PERFORM pg_temp.ut_expect('596o ... takes nothing back, also what they filed', app.leave_request_withdraw(r1)::text, 'false');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g2')::text, true);
  PERFORM pg_temp.ut_expect('596o ... and the other guardian consents to nothing', pg_temp.ut_try(format('SELECT count(*) FROM app.leave_consent_answer(%L, false)', r1)), 'LV410');
  PERFORM pg_temp.ut_expect('596o ... nor sees the notice that asked', (SELECT count(*)::text FROM "Notifications" WHERE id = asked), '0');
  -- The same from PostgREST's role, which the web and the app read the inbox with.
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('596o PostgREST''s role reads the inbox without the leave notice',
    (SELECT string_agg(type::text, ',') FROM "Notifications"), 'LESSON_CANCELLED');
  RESET ROLE;
  SET LOCAL ROLE app_authenticated;
  -- The delivery asks as a job, with no login: the guardians' notices about the leave do not go.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('596o no mail or push about it goes to a guardian',
    (SELECT string_agg(CASE h.notification_id WHEN decided THEN 'decided' WHEN asked THEN 'asked' ELSE 'other' END, ',' ORDER BY 1)
       FROM app.outbound_hidden_leave_notices(a, ARRAY[decided, asked, other]) h), 'asked,decided');
  PERFORM pg_temp.ut_expect('596o ... asked about in another school, none', (SELECT count(*)::text FROM app.outbound_hidden_leave_notices(b, ARRAY[decided, asked])), '0');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  PERFORM pg_temp.ut_expect('596o the consent that is missing no longer holds the request', app.leave_consent_met(r1)::text, 'true');
  PERFORM pg_temp.ut_expect('596o what is decided goes to the pupil where a guardian applied, and to the administrator who did',
    concat_ws('/', app.leave_decision_recipient(r1) = p1, app.leave_decision_recipient(r2) = admin), 't/t');
  PERFORM pg_temp.ut_expect('596o ... and it is approved', pg_temp.ut_try(format(
    'UPDATE "LeaveRequests" SET status = ''APPROVED'', "decidedById" = %L, "decidedAs" = ''ADMIN'', "decidedAt" = now() WHERE id = %L', admin, r1)), 'ok');
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (a, p1, admin, '2034-03-13', '2034-03-13', '596o admin myndig');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'p1')::text, true);
  PERFORM pg_temp.ut_expect('596o a pupil of age files for themselves', pg_temp.ut_try(format(
    'INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-14'', ''2034-03-14'', ''596o egen'')', a, p1, p1)), 'ok');
  PERFORM pg_temp.ut_expect('596o ... not for another pupil of the school', pg_temp.ut_try(format(
    'INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-15'', ''2034-03-15'', ''596o annans'')', a, p2, p1)), '42501');
  PERFORM pg_temp.ut_expect('596o ... and reads all their leave, also what a guardian filed',
    (SELECT string_agg(reason || '=' || "consentRequired"::text, ', ' ORDER BY reason) FROM "LeaveRequests"),
    '596o admin=true, 596o admin myndig=false, 596o egen=false, 596o vårdnad=true');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'p2')::text, true);
  PERFORM pg_temp.ut_expect('596o a pupil with no day files nothing', pg_temp.ut_try(format(
    'INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-15'', ''2034-03-15'', ''596o p2'')', a, p2, p2)), '42501');

  -- Another school's pupil of age: in school A neither about themselves nor about a pupil of the school.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'pupil_b')::text, true);
  FOREACH stmt IN ARRAY ARRAY[
    format('INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-16'', ''2034-03-16'', ''596o b om sig'')', a, pupil_b, pupil_b),
    format('INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-16'', ''2034-03-16'', ''596o b om p1'')', a, p1, pupil_b),
    format('INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-16'', ''2034-03-16'', ''596o b som p1'')', a, p1, p1)] LOOP
    PERFORM pg_temp.ut_expect('596o another school''s pupil of age is refused here', pg_temp.ut_try(stmt), '42501');
  END LOOP;
  PERFORM pg_temp.ut_expect('596o ... and files in their own school', pg_temp.ut_try(format(
    'INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, %L, ''2034-03-16'', ''2034-03-16'', ''596o b i b'')', b, pupil_b, pupil_b)), 'ok');

  -- The day moved back to tomorrow: the guardian reads again, so it is the day that decides and nothing was lost.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  PERFORM pg_temp.ut_expect('596o the day is moved', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today + 1)), 'ok');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('596o ... and the guardian reads it all again',
    concat_ws('/', (SELECT count(*) FROM "LeaveRequests"), (SELECT count(*) FROM "AbsenceReports"), (SELECT count(*) FROM "Notifications" WHERE "userId" = g1)), '4/2/3');

  -- A request a guardian filed and that still waits: the pupil's to take back from the day on, and nobody's else.
  r3 := gen_random_uuid();
  INSERT INTO "LeaveRequests" (id, "schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (r3, a, p1, g1, '2034-03-17', '2034-03-17', '596o väntar');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'p1')::text, true);
  PERFORM pg_temp.ut_expect('596o the day before, the pupil takes back no guardian''s request', app.leave_request_withdraw(r3)::text, 'false');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  PERFORM pg_temp.ut_expect('596o the day comes again', pg_temp.ut_try(pg_temp.k6b_day(p1, a, today)), 'ok');
  FOREACH who IN ARRAY ARRAY['p2', 'teacher', 'g1', 'g2', 'admin'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('596o ' || who || ' takes back nothing of it', app.leave_request_withdraw(r3)::text, 'false');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'p1')::text, true);
  PERFORM pg_temp.ut_expect('596o the pupil of age takes back what the guardian filed', app.leave_request_withdraw(r3)::text, 'true');
  PERFORM pg_temp.ut_expect('596o ... and it is taken back', (SELECT status::text FROM "LeaveRequests" WHERE id = r3), 'WITHDRAWN');

  -- The day goes with the pupil's role, and the log says it.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  PERFORM pg_temp.ut_expect('596o a pupil becomes a guardian', pg_temp.ut_try(format('UPDATE "Users" SET role = ''GUARDIAN'' WHERE id = %L', p1)), 'ok');
  PERFORM pg_temp.ut_expect('596o ... and loses the day, which the log says',
    (SELECT count(*)::text FROM "PupilAdultDates" WHERE "userId" = p1) || '/' ||
    (SELECT string_agg(concat_ws('|', "fromRole", "toRole", coalesce("fromAdultFrom"::text, '-'), coalesce("toAdultFrom"::text, '-')), ';' ORDER BY "createdAt")
       FROM (SELECT * FROM "UserRoleChanges" WHERE "userId" = p1 ORDER BY "createdAt" DESC LIMIT 2) last),
    format('0/STUDENT|GUARDIAN|-|-;GUARDIAN|GUARDIAN|%s|-', today));
  PERFORM pg_temp.ut_expect('596o a pupil with a day who is removed takes it along', pg_temp.ut_try(pg_temp.k6b_day(p2, a, today)), 'ok');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM "Users" WHERE id = p2;
  PERFORM pg_temp.ut_expect('596o ... and leaves no day behind', (SELECT count(*)::text FROM "PupilAdultDates" WHERE "userId" = p2), '0');
  SET LOCAL ROLE app_authenticated;
  RESET ROLE;
  PERFORM pg_temp.ut_expect('596o the trigger and the helpers are nobody''s to call',
    (SELECT string_agg(has_function_privilege('app_authenticated', f, 'EXECUTE')::text, ',')
       FROM unnest(ARRAY['app.pupil_adult_dates_are_a_pupils()', 'app.pupil_adult_dates_are_logged()', 'app.users_the_adult_date_follows_the_pupil()',
                         'app.pupil_is_of_age_at(date, timestamptz)', 'app.pupil_is_of_age(date)', 'app.pupil_has_come_of_age(uuid, uuid)', 'app.leave_custody_open(uuid, uuid, uuid)',
                         'app.leave_notice_is_hidden(uuid, uuid, text, jsonb)']) f),
    'false,false,false,false,false,false,false,false');
  PERFORM pg_temp.ut_expect('596o no view and no publication (realtime reads one) carries the days',
    concat_ws('/',
      (SELECT count(*) FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
        WHERE d.classid = 'pg_rewrite'::regclass AND d.refobjid = '"PupilAdultDates"'::regclass AND r.ev_class <> d.refobjid),
      (SELECT count(*) FROM pg_publication_tables WHERE tablename = 'PupilAdultDates'),
      (SELECT count(*) FROM pg_publication WHERE puballtables)),
    '0/0/0');
  PERFORM pg_temp.ut_expect('596o ... PostgREST''s roles may not ask the gateway''s yes or no',
    concat_ws('/', has_function_privilege('authenticated', 'app.leave_pupil_of_age(uuid)', 'EXECUTE'),
              has_function_privilege('anon', 'app.leave_pupil_of_age(uuid)', 'EXECUTE')), 'f/f');
  PERFORM pg_temp.ut_expect('596o ... anon may not ask ofAge', has_function_privilege('anon', 'public."ofAge"("Users")', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.ut_expect('596o ... and no new function is PUBLIC''s',
    (SELECT count(*)::text FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.pronamespace = 'app'::regnamespace AND acl.grantee = 0
        AND p.proname IN ('pupil_adult_dates_are_a_pupils', 'pupil_adult_dates_are_logged', 'users_the_adult_date_follows_the_pupil', 'pupil_is_of_age', 'pupil_is_of_age_at',
                          'pupil_has_come_of_age', 'leave_pupil_of_age', 'current_guardian_adult_child_ids', 'leave_custody_open',
                          'leave_decision_recipient', 'leave_notice_is_hidden', 'current_hidden_leave_notice_ids', 'outbound_hidden_leave_notices')), '0');
  RAISE NOTICE 'ut 596o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 600o ----------------------------------------------------------------------
-- Frågan före en ändring i Direkt som når familjer (20270312090000): app.direct_reach_facts(year_id), som den inloggade skolans
-- administratör kör den. Publiceringar planteras som ägaren (som de skrivs av en publicering); funktionen läser dem förbi områdesarmen.
BEGIN;
DO $$
DECLARE
  -- Two schools by name, as the other sections of this file take theirs: the primary one (the first written, which is not the fixtures' own) and the
  -- fixtures' second. The two with the lowest ids were a draw, and a school the fixtures add with no administrator who signs in would have failed
  -- the first check below in about one run in twenty-four, with nothing to reproduce it by.
  a uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  b uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school');
  ya uuid; yb uuid; admin_a uuid; admin_b uuid;
  tz text; today date;
  p1 uuid; p2 uuid;
  rec record;
BEGIN
  -- A school whose day is not the database's (rolled back with the rest), so that a reader that took the date from the clock's own zone (UTC here)
  -- would hold a publication for the wrong day: UTC+14 is a day ahead of UTC from 10:00, UTC-11 a day behind it until 11:00, so one of them is off at any hour.
  UPDATE "Schools" SET timezone = CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') < 10 THEN 'Pacific/Pago_Pago' ELSE 'Pacific/Kiritimati' END
   WHERE id = a RETURNING timezone INTO tz;
  today := (now() AT TIME ZONE tz)::date;
  PERFORM pg_temp.ut_expect('600o school A''s day is not UTC''s', (today <> (now() AT TIME ZONE 'UTC')::date)::text, 'true');
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
    VALUES (a, '600o a', today - 100, today + 200, false, 'NIOARIG', now()) RETURNING id INTO ya;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
    VALUES (b, '600o b', today - 100, today + 200, false, 'NIOARIG', now()) RETURNING id INTO yb;
  -- An administrator whose login IS the school. The ids are random, and the fixtures plant administrators who are none: two deactivated ones in the seeded
  -- school and two in rls-roller-school whose login stands at another school. Picked by id alone, about one run in forty acted as one of them, as no
  -- school: every "no row" below held for that reason, and the first row asked for was missing (main 39f93e43c, run 46284270192).
  FOR rec IN SELECT "authId" FROM "Users" WHERE "schoolId" = a AND role = 'SCHOOL_ADMIN' AND "isActive" AND "authId" IS NOT NULL ORDER BY id LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', rec."authId")::text, true);
    IF app.current_school_id() = a THEN admin_a := rec."authId"; EXIT; END IF;
  END LOOP;
  FOR rec IN SELECT "authId" FROM "Users" WHERE "schoolId" = b AND role = 'SCHOOL_ADMIN' AND "isActive" AND "authId" IS NOT NULL ORDER BY id LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', rec."authId")::text, true);
    IF app.current_school_id() = b THEN admin_b := rec."authId"; EXIT; END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('600o both schools have an administrator to act as', (admin_a IS NOT NULL AND admin_b IS NOT NULL)::text, 'true');

  -- The catalogue: a definer function with its search_path fixed, run by the API's role and by neither PUBLIC nor PostgREST's roles.
  PERFORM pg_temp.ut_expect('600o the reader is SECURITY DEFINER with a fixed search_path',
    (SELECT (p.prosecdef AND p.proconfig::text LIKE '%search_path=%')::text FROM pg_proc p WHERE p.oid = 'app.direct_reach_facts(uuid)'::regprocedure), 'true');
  PERFORM pg_temp.ut_expect('600o ... the API''s role may run it', has_function_privilege('app_authenticated', 'app.direct_reach_facts(uuid)', 'EXECUTE')::text, 'true');
  PERFORM pg_temp.ut_expect('600o ... PUBLIC may not', has_function_privilege('public', 'app.direct_reach_facts(uuid)', 'EXECUTE')::text, 'false');
  FOR rec IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    PERFORM pg_temp.ut_expect('600o ... nor ' || rec.rolname, has_function_privilege(rec.rolname, 'app.direct_reach_facts(uuid)', 'EXECUTE')::text, 'false');
  END LOOP;
  PERFORM pg_temp.ut_expect('600o the column is nullable with no default: a school never asked has null',
    (SELECT (is_nullable = 'YES' AND column_default IS NULL)::text FROM information_schema.columns
      WHERE table_name = 'PublicationSettings' AND column_name = 'directReachAcknowledgedAt'), 'true');

  -- Logged in as school A's administrator.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', admin_a)::text, true);
  PERFORM pg_temp.ut_expect('600o ... and acts in school A (a person of no school gets no row either)', app.current_school_id()::text, a::text);
  PERFORM pg_temp.ut_expect('600o a year with no publication gives no row', (SELECT count(*)::text FROM app.direct_reach_facts(ya)), '0');

  -- What does not hold: ended yesterday, a refused attempt, a refill of an older publication.
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo")
    VALUES (a, ya, 'PUBLISH', 'PUBLISHED', 'DIRECT', today - 90, today - 1);
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo")
    VALUES (a, ya, 'PUBLISH', 'REFUSED', 'DIRECT', today, today + 100);
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo")
    VALUES (a, ya, 'REFILL', 'PUBLISHED', 'DIRECT', today, today + 100);
  PERFORM pg_temp.ut_expect('600o a publication that ended yesterday, a refusal and a refill hold nothing', (SELECT count(*)::text FROM app.direct_reach_facts(ya)), '0');

  -- One that holds: it ends today, in the school''s own day, which is still a period that has not ended.
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo", "publishedAt")
    VALUES (a, ya, 'LEGACY_PUBLISH', 'PUBLISHED', 'DIRECT', today - 30, today, now() - interval '2 hours') RETURNING id INTO p1;
  PERFORM pg_temp.ut_expect('600o one that ends today holds, and has not been answered',
    (SELECT "validTo"::text || '|' || coalesce("acknowledgedAt"::text, '-') || '|' || answered::text FROM app.direct_reach_facts(ya)), today::text || '|-|false');

  -- The later of two that hold is the one named.
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo", "publishedAt")
    VALUES (a, ya, 'PUBLISH', 'PUBLISHED', 'DIRECT', today + 1, today + 120, now() - interval '1 hour') RETURNING id INTO p2;
  PERFORM pg_temp.ut_expect('600o the later publication is the one named', (SELECT "validTo"::text FROM app.direct_reach_facts(ya)), (today + 120)::text);
  PERFORM pg_temp.ut_expect('600o ... and it is one row', (SELECT count(*)::text FROM app.direct_reach_facts(ya)), '1');

  -- The one published last is named, whatever its dates say: this one runs the shortest and starts the earliest, so a reader that ordered by the end or
  -- the start would name the one before it. Two published in the same instant are told apart by the larger id. A reader with no tie-break names the
  -- one that came first or the one that came last, by its plan, so the pair is planted both ways round, the larger first and then the larger last.
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo", "publishedAt")
    VALUES (a, ya, 'PUBLISH', 'PUBLISHED', 'DIRECT', today - 5, today + 60, now() - interval '30 minutes');
  PERFORM pg_temp.ut_expect('600o ... the one published last, whatever its dates', (SELECT "validTo"::text FROM app.direct_reach_facts(ya)), (today + 60)::text);
  INSERT INTO "TimetablePublications" (id, "schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo", "publishedAt")
    VALUES ('ffffffff-ffff-4fff-8fff-ffffff6000a2', a, ya, 'PUBLISH', 'PUBLISHED', 'DIRECT', today - 5, today + 80, now() - interval '10 minutes'),
           ('00000000-0000-4000-8000-0000000600a1', a, ya, 'PUBLISH', 'PUBLISHED', 'DIRECT', today - 5, today + 70, now() - interval '10 minutes');
  PERFORM pg_temp.ut_expect('600o ... and of two published together, the larger id', (SELECT "validTo"::text FROM app.direct_reach_facts(ya)), (today + 80)::text);
  INSERT INTO "TimetablePublications" (id, "schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo", "publishedAt")
    VALUES ('00000000-0000-4000-8000-0000000600a3', a, ya, 'PUBLISH', 'PUBLISHED', 'DIRECT', today - 5, today + 90, now() - interval '5 minutes'),
           ('ffffffff-ffff-4fff-8fff-ffffff6000a4', a, ya, 'PUBLISH', 'PUBLISHED', 'DIRECT', today - 5, today + 100, now() - interval '5 minutes');
  PERFORM pg_temp.ut_expect('600o ... whichever of the two came first', (SELECT "validTo"::text FROM app.direct_reach_facts(ya)), (today + 100)::text);

  -- The answer: written once, it answers; a switch of mode writes null and the question is new.
  INSERT INTO "PublicationSettings" ("schoolId", "directReachAcknowledgedAt") VALUES (a, now())
    ON CONFLICT ("schoolId") DO UPDATE SET "directReachAcknowledgedAt" = now();
  PERFORM pg_temp.ut_expect('600o an answered school is answered', (SELECT answered::text FROM app.direct_reach_facts(ya)), 'true');
  PERFORM pg_temp.ut_expect('600o ... and the time is the answer''s', (SELECT ("acknowledgedAt" IS NOT NULL)::text FROM app.direct_reach_facts(ya)), 'true');
  UPDATE "PublicationSettings" SET "directReachAcknowledgedAt" = NULL WHERE "schoolId" = a;
  PERFORM pg_temp.ut_expect('600o a switch of mode takes it back', (SELECT answered::text FROM app.direct_reach_facts(ya)), 'false');

  -- Another school's year is another school's, whoever asks.
  PERFORM pg_temp.ut_expect('600o school A''s administrator asking for school B''s year gets no row', (SELECT count(*)::text FROM app.direct_reach_facts(yb)), '0');
  INSERT INTO "TimetablePublications" ("schoolId", "academicYearId", kind, outcome, "publishMode", "validFrom", "validTo")
    VALUES (b, yb, 'PUBLISH', 'PUBLISHED', 'DIRECT', today, today + 100);
  PERFORM pg_temp.ut_expect('600o ... also when B has a publication that holds', (SELECT count(*)::text FROM app.direct_reach_facts(yb)), '0');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', admin_b)::text, true);
  PERFORM pg_temp.ut_expect('600o ... which B''s own administrator is told of', (SELECT count(*)::text FROM app.direct_reach_facts(yb)), '1');
  PERFORM pg_temp.ut_expect('600o ... and B''s administrator asking for school A''s year gets no row', (SELECT count(*)::text FROM app.direct_reach_facts(ya)), '0');
  -- B's answer is not A's.
  INSERT INTO "PublicationSettings" ("schoolId", "directReachAcknowledgedAt") VALUES (b, now())
    ON CONFLICT ("schoolId") DO UPDATE SET "directReachAcknowledgedAt" = now();
  PERFORM pg_temp.ut_expect('600o B has answered', (SELECT answered::text FROM app.direct_reach_facts(yb)), 'true');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', admin_a)::text, true);
  PERFORM pg_temp.ut_expect('600o ... and A has not', (SELECT answered::text FROM app.direct_reach_facts(ya)), 'false');

  -- No login, and an empty claim a pooled connection reads: no school, no row.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('600o with no login there is no school and no row', (SELECT count(*)::text FROM app.direct_reach_facts(ya)), '0');
  RAISE NOTICE 'ut 600o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Ledighetsansökan som familjen drar tillbaka (K6, 20270315090100), avsnitt 602o: det bara ägaren kan fråga. Raderna skrivs som ägaren
-- (utan en inloggad person, så att triggern inte släpper in något annat än funktionen), funktionen körs med den ansökandes claims, och
-- notiserna läses som ägaren, eftersom ingen API-roll läser en annan persons notiser.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  school uuid; guardian uuid; guardian_auth uuid; child uuid; teacher uuid; other_guardian uuid;
  r1 uuid; r2 uuid; r3 uuid;
BEGIN
  SELECT u."schoolId", u.id, u."authId" INTO school, guardian, guardian_auth FROM "Users" u WHERE u."authId" = '00000000-0000-4000-8000-000000000004';
  SELECT gs."studentId" INTO child FROM "GuardianStudents" gs WHERE gs."guardianId" = guardian ORDER BY gs."studentId" LIMIT 1;
  SELECT id INTO teacher FROM "Users" WHERE "schoolId" = school AND role = 'TEACHER' AND "isActive" ORDER BY "authId" LIMIT 1;
  SELECT id INTO other_guardian FROM "Users" WHERE "schoolId" = school AND role = 'GUARDIAN' AND "isActive" AND id <> guardian ORDER BY id LIMIT 1;
  IF child IS NULL OR teacher IS NULL OR other_guardian IS NULL THEN RAISE EXCEPTION 'ut 602o: the fixtures lack a child, a teacher or a second guardian'; END IF;

  -- Two requests of one family, written as the owner (no person: the owner's own writes are not the family's).
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (school, child, guardian, DATE '2096-07-06', DATE '2096-07-07', 'ut602o 1') RETURNING id INTO r1;
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (school, child, guardian, DATE '2096-07-13', DATE '2096-07-14', 'ut602o 2') RETURNING id INTO r2;
  -- What each asked of somebody: a mentor's "new request", a guardian's request for consent and its reminder, and an unrelated notice; one of the second's.
  INSERT INTO "Notifications" ("schoolId", "userId", type, meta) VALUES
    (school, teacher, 'LEAVE_REQUESTED', jsonb_build_object('leaveRequestId', r1)),
    (school, other_guardian, 'LEAVE_CONSENT_REQUESTED', jsonb_build_object('leaveRequestId', r1)),
    (school, other_guardian, 'LEAVE_CONSENT_REMINDER', jsonb_build_object('leaveRequestId', r1)),
    (school, guardian, 'LEAVE_DECIDED', jsonb_build_object('leaveRequestId', r1)),
    (school, teacher, 'LEAVE_REQUESTED', jsonb_build_object('leaveRequestId', r2));
  INSERT INTO "Notifications" ("schoolId", "userId", type, meta, "readAt") VALUES
    (school, teacher, 'LEAVE_REQUESTED', jsonb_build_object('leaveRequestId', r1, 'old', true), TIMESTAMPTZ '2096-01-01 00:00:00+00');
  PERFORM set_config('ut.t602o_school', school::text, true);
  PERFORM set_config('ut.t602o_r1', r1::text, true);
  PERFORM set_config('ut.t602o_r2', r2::text, true);
  PERFORM set_config('ut.t602o_auth', guardian_auth::text, true);
  PERFORM set_config('ut.t602o_other_auth', (SELECT "authId"::text FROM "Users" WHERE id = other_guardian), true);

  -- Without a person the function refuses; with the filer's claims it takes the request back.
  PERFORM pg_temp.ut_expect('602o no person, no taking back (LV403)', pg_temp.ut_try(format($q$SELECT app.leave_request_withdraw(%L)$q$, r1)), 'LV403');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', guardian_auth)::text, true);
  PERFORM pg_temp.ut_expect('602o the filer takes request 1 back', app.leave_request_withdraw(r1)::text, 'true');
  PERFORM set_config('request.jwt.claims', '', true);

  PERFORM pg_temp.ut_expect('602o the request is withdrawn, with a moment, and no decider', (SELECT concat_ws('|', status, "decidedAt" IS NOT NULL, "decidedById" IS NULL, "decidedAs" IS NULL) FROM "LeaveRequests" WHERE id = r1), 'WITHDRAWN|t|t|t');
  PERFORM pg_temp.ut_expect('602o what it asked of anybody is read: the mentor''s and the guardians'' notices of THIS request',
    (SELECT count(*)::text FROM "Notifications" WHERE meta ->> 'leaveRequestId' = r1::text AND type IN ('LEAVE_REQUESTED', 'LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER') AND "readAt" IS NOT NULL), '4');
  PERFORM pg_temp.ut_expect('602o ... the notice that is not a question is left unread (the decision to the family)',
    (SELECT count(*)::text FROM "Notifications" WHERE meta ->> 'leaveRequestId' = r1::text AND type = 'LEAVE_DECIDED' AND "readAt" IS NULL), '1');
  PERFORM pg_temp.ut_expect('602o ... another request''s notice is left unread', (SELECT count(*)::text FROM "Notifications" WHERE meta ->> 'leaveRequestId' = r2::text AND "readAt" IS NULL), '1');
  PERFORM pg_temp.ut_expect('602o ... and one read before keeps the moment it was read', (SELECT "readAt"::text FROM "Notifications" WHERE meta ->> 'old' = 'true'), '2096-01-01 00:00:00+00');

  -- The CHECK, with the trigger out of the way: a withdrawn request has a moment and no decider.
  ALTER TABLE "LeaveRequests" DISABLE TRIGGER "LeaveRequests_gate";
  PERFORM pg_temp.ut_expect('602o a withdrawn request with a decider is refused', split_part(pg_temp.ut_try(format(
    $q$UPDATE "LeaveRequests" SET status = 'WITHDRAWN', "decidedAt" = now(), "decidedById" = %L WHERE id = %L$q$, guardian, r2)), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('602o ... one without a moment', split_part(pg_temp.ut_try(format($q$UPDATE "LeaveRequests" SET status = 'WITHDRAWN' WHERE id = %L$q$, r2)), ' ', 1), '23514');
  PERFORM pg_temp.ut_expect('602o ... one with a role that decided', split_part(pg_temp.ut_try(format(
    $q$UPDATE "LeaveRequests" SET status = 'WITHDRAWN', "decidedAt" = now(), "decidedAs" = 'ADMIN' WHERE id = %L$q$, r2)), ' ', 1), '23514');
  ALTER TABLE "LeaveRequests" ENABLE TRIGGER "LeaveRequests_gate";

  -- The trigger, as the owner with no person: not the filer's, so not withdrawn by a write (LV418), and only a request that waits (LV417).
  PERFORM pg_temp.ut_expect('602o a write with no person does not withdraw (LV418)', pg_temp.ut_try(format($q$UPDATE "LeaveRequests" SET status = 'WITHDRAWN', "decidedAt" = now() WHERE id = %L$q$, r2)), 'LV418');
  UPDATE "LeaveRequests" SET status = 'REJECTED', "decidedAt" = now() WHERE id = r2;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', guardian_auth)::text, true);
  PERFORM pg_temp.ut_expect('602o a request that is rejected is not withdrawn by a write either (LV417)', pg_temp.ut_try(format($q$UPDATE "LeaveRequests" SET status = 'WITHDRAWN', "decidedAt" = now() WHERE id = %L$q$, r2)), 'LV417');
  PERFORM pg_temp.ut_expect('602o ... and the function says no', app.leave_request_withdraw(r2)::text, 'false');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('602o a withdrawn request is decided by nobody (LV409)', pg_temp.ut_try(format($q$UPDATE "LeaveRequests" SET status = 'APPROVED' WHERE id = %L$q$, r1)), 'LV409');
  -- DEPLOYMENT "A family takes back a leave request", Rolling back: the owner's bare UPDATE to the old code's REJECTED is refused too (LV409),
  -- and with the gate out of the way for the statement the request becomes a REJECTED one with no decider and the moment it was taken back.
  PERFORM pg_temp.ut_expect('602o the rollback''s conversion to REJECTED is refused by the gate (LV409)', pg_temp.ut_try(format($q$UPDATE "LeaveRequests" SET "status" = 'REJECTED' WHERE "status" = 'WITHDRAWN' AND id = %L$q$, r1)), 'LV409');
  ALTER TABLE "LeaveRequests" DISABLE TRIGGER "LeaveRequests_gate";
  UPDATE "LeaveRequests" SET "status" = 'REJECTED' WHERE "status" = 'WITHDRAWN' AND id = r1;
  ALTER TABLE "LeaveRequests" ENABLE TRIGGER "LeaveRequests_gate";
  PERFORM pg_temp.ut_expect('602o ... and with the gate out of the way it is converted, with no decider and its moment kept',
    (SELECT concat_ws('|', status, "decidedById" IS NULL, "decidedAs" IS NULL, "decidedAt" IS NOT NULL) FROM "LeaveRequests" WHERE id = r1), 'REJECTED|t|t|t');
  PERFORM pg_temp.ut_expect('602o ... and the gate is on again', (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = '"LeaveRequests"'::regclass AND tgname = 'LeaveRequests_gate'), 'O');

  -- A guardian whose custody has ended takes back nothing, also what they filed while it lasted (g500 L-3, 20270404090000): the rule of custody is the link and both persons
  -- active (app.ack_receipt_open), and the pupil not of age (app.leave_custody_open). Each case is a block of its own that is rolled back, so the guardian is the one they were
  -- in the next. The gateway answers 404 to the same guardian (the select arm does not show the row); this is the database's own door shut.
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (school, child, guardian, DATE '2096-07-20', DATE '2096-07-21', 'ut602o 3') RETURNING id INTO r3;
  BEGIN
    DELETE FROM "GuardianStudents" WHERE "guardianId" = guardian AND "studentId" = child;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', guardian_auth)::text, true);
    PERFORM pg_temp.ut_expect('602o a guardian whose link to the pupil is gone takes nothing back, also what they filed (g500 L-3)', app.leave_request_withdraw(r3)::text, 'false');
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM pg_temp.ut_expect('602o ... and the request waits still', (SELECT status::text FROM "LeaveRequests" WHERE id = r3), 'PENDING');
    RAISE EXCEPTION 'rolled back' USING ERRCODE = 'RB602';
  EXCEPTION WHEN SQLSTATE 'RB602' THEN NULL;
  END;
  BEGIN
    UPDATE "Users" SET "isActive" = false WHERE id = child;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', guardian_auth)::text, true);
    PERFORM pg_temp.ut_expect('602o ... nor does one whose pupil is no longer active (g500 L-3)', app.leave_request_withdraw(r3)::text, 'false');
    PERFORM set_config('request.jwt.claims', '', true);
    RAISE EXCEPTION 'rolled back' USING ERRCODE = 'RB602';
  EXCEPTION WHEN SQLSTATE 'RB602' THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', guardian_auth)::text, true);
  PERFORM pg_temp.ut_expect('602o ... and the same guardian, the link back, takes it back (the rollback restored what the cases took)', app.leave_request_withdraw(r3)::text, 'true');
  PERFORM set_config('request.jwt.claims', '', true);

  -- Rights: the API's role alone.
  PERFORM pg_temp.ut_expect('602o the function is the API role''s alone',
    concat_ws('/', has_function_privilege('app_authenticated', 'app.leave_request_withdraw(uuid)', 'EXECUTE')::text,
      (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN has_function_privilege('authenticated', 'app.leave_request_withdraw(uuid)', 'EXECUTE')::text ELSE 'false' END),
      (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN has_function_privilege('anon', 'app.leave_request_withdraw(uuid)', 'EXECUTE')::text ELSE 'false' END),
      (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN has_function_privilege('service_role', 'app.leave_request_withdraw(uuid)', 'EXECUTE')::text ELSE 'false' END),
      (SELECT count(*)::text FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = 'app.leave_request_withdraw(uuid)'::regprocedure AND a.grantee = 0)),
    'true/false/false/false/0');
  PERFORM pg_temp.ut_expect('602o the function is a definer with a pinned search path',
    (SELECT concat_ws('|', p.prosecdef, array_to_string(p.proconfig, ',')) FROM pg_proc p WHERE p.oid = 'app.leave_request_withdraw(uuid)'::regprocedure), 't|search_path=public, pg_temp');
  RAISE NOTICE 'ut 602o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 604: the owner's side of the indexes under a lesson's teachers, classes and pupils (20270319090000). (603 is the K6-b section of
-- rls-policies.sql: the sections are numbered across both files, and src/rls-section-labels.spec.ts holds every label to one place.)
--
-- Removing a CalendarLessons row makes Postgres look, in each table with a foreign key to it, for the rows that go with it (ON
-- DELETE CASCADE): an equality on the key's two columns, once for each lesson removed. The three tables that hold a lesson's
-- teachers, classes and pupils have a unique index that starts with the lesson's column, and a planner that thinks the table is
-- small (analysed when it was empty: reltuples 5) reads the school's rows through the index on "schoolId" instead, for each lesson.
-- The migration gives each of them an index on ("calendarLessonId", "schoolId"); this keeps them:
--
--   1. the three indexes exist, are valid and ready, full (not partial), without expressions or included columns, not unique, a btree,
--      and have the two columns in the key's order;
--   2. each of the three tables' key to CalendarLessons has an index that starts with both of its columns, so an index dropped
--      by hand, or one a later migration renames, fails here, named.
--
-- Run as the owner (the lookup Postgres makes for a foreign key sees none of the API role's policies). Nothing is written.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  want record;
BEGIN
  FOR want IN
    SELECT * FROM (VALUES
      ('CalendarLessonTeachers', 'CalendarLessonTeachers_calendarLessonId_schoolId_idx'),
      ('CalendarLessonGroups',   'CalendarLessonGroups_calendarLessonId_schoolId_idx'),
      ('CalendarLessonStudents', 'CalendarLessonStudents_calendarLessonId_schoolId_idx')
    ) AS v(tbl, idx)
  LOOP
    PERFORM pg_temp.ut_expect('604 ' || want.idx || ' is a valid, ready, full btree on the two columns and nothing else',
      (SELECT concat_ws('|', i.indisvalid, i.indisready, i.indislive, i.indisunique, i.indpred IS NULL, i.indexprs IS NULL, am.amname, i.indnatts,
                (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                   FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum))
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am am ON am.oid = c.relam
        WHERE i.indrelid = format('%I', want.tbl)::regclass AND c.relname = want.idx),
      't|t|t|f|t|t|btree|2|calendarLessonId,schoolId');
  END LOOP;

  PERFORM pg_temp.ut_expect('604 the key of each of the three tables to CalendarLessons is served by an index that starts with its two columns',
    (SELECT count(*)::text FROM pg_constraint k
      WHERE k.contype = 'f' AND k.confrelid = '"CalendarLessons"'::regclass
        AND k.conrelid IN ('"CalendarLessonTeachers"'::regclass, '"CalendarLessonGroups"'::regclass, '"CalendarLessonStudents"'::regclass)
        AND EXISTS (SELECT 1 FROM pg_index i
                     WHERE i.indrelid = k.conrelid AND i.indpred IS NULL AND i.indisvalid
                       AND ARRAY[i.indkey[0], i.indkey[1]] = k.conkey)),
    '3');
  RAISE NOTICE 'ut 604: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 605: the two functions that analyse the lesson tables inside a transaction (20270322090000, "statistiken i transaktionen", DEPLOYMENT §49).
--
-- API's role has no MAINTAIN on the tables and may not analyse them; the functions run as their owner. A function whose owner does not own a table is answered with a WARNING by
-- ANALYZE and does nothing, with no error, so the ownership is asserted here as the migration asserts it. Held:
--
--   1. both are SECURITY DEFINER, take no argument, return void and have the pinned search path and the 3 s cap on the lock, and nothing else;
--   2. they name the tables this says, each owned by the functions' owner; every other table with a key to a lesson is named here as left out, so a new one is decided about;
--   3. EXECUTE is the API's role's and the owner's: not PUBLIC's, not authenticated's, anon's or service_role's;
--   4. called as the API's role they analyse every table of the lists (pg_class and the time of the last analyze), and the role's own ANALYZE analyses nothing.
--
-- Run as the owner. The rows removed for (4) are rolled back; the statistics an ANALYZE writes are not, so the table is analysed again after the rollback.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  parents constant text[] := ARRAY['CalendarLessons', 'MasterLessons'];
  children constant text[] := ARRAY['AttendanceRecords', 'CalendarLessonGroups', 'CalendarLessonStudents', 'CalendarLessonTeachers', 'LessonLogs', 'LessonSubstituteNotes', 'PublicationPendingRemovals', 'ScheduleActivityLessons'];
  fn record;
  role_ text;
  t text;
  started timestamptz;
  stale int;
  own_analyze_before timestamptz;
  own_analyze_after timestamptz;
  teachers bigint;
BEGIN
  FOR fn IN
    SELECT p.oid, p.proname, p.prosecdef, p.pronargs, p.prorettype::regtype::text AS ret, array_to_string(p.proconfig, ',') AS config, p.proowner, p.proacl, p.prosrc
      FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname IN ('analyze_lesson_parents', 'analyze_lesson_children') ORDER BY p.proname
  LOOP
    PERFORM pg_temp.ut_expect('605 ' || fn.proname || ' is a definer with no argument that answers void, with a pinned search path and a 3 s cap on the lock',
      concat_ws('|', fn.prosecdef, fn.pronargs, fn.ret, fn.config), 't|0|void|search_path=pg_catalog,lock_timeout=3s');
    PERFORM pg_temp.ut_expect('605 ' || fn.proname || ' analyses exactly these tables',
      (SELECT string_agg(m[1], ',' ORDER BY m[1] COLLATE "C") FROM regexp_matches(substring(fn.prosrc from 'ARRAY\[([^\]]*)\]'), '''([A-Za-z]+)''', 'g') AS m),
      array_to_string(CASE fn.proname WHEN 'analyze_lesson_parents' THEN parents ELSE children END, ','));
    PERFORM pg_temp.ut_expect('605 ' || fn.proname || ': its owner owns each table it names',
      (SELECT count(*)::text FROM unnest(CASE fn.proname WHEN 'analyze_lesson_parents' THEN parents ELSE children END) AS u(name)
        WHERE (SELECT c.relowner FROM pg_class c WHERE c.oid = format('public.%I', u.name)::regclass) <> fn.proowner), '0');
    PERFORM pg_temp.ut_expect('605 ' || fn.proname || ' is run by the API''s role and its owner and nobody else (PUBLIC included)',
      (SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' WHEN a.grantee = fn.proowner THEN 'owner' ELSE a.grantee::regrole::text END, ',' ORDER BY a.grantee = fn.proowner DESC, a.grantee)
         FROM aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) a WHERE a.privilege_type = 'EXECUTE'),
      'owner,app_authenticated');
    FOREACH role_ IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_) THEN
        PERFORM pg_temp.ut_expect('605 ' || fn.proname || ' is not run by ' || role_, has_function_privilege(role_, fn.oid, 'EXECUTE')::text, 'false');
      END IF;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.ut_expect('605 both functions are there', (SELECT count(*)::text FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname IN ('analyze_lesson_parents', 'analyze_lesson_children')), '2');

  -- Every table with a key to a lesson (a dated one) is analysed or left out by name. The ones left out grow row by row with a school's days, not by the thousand in one transaction.
  PERFORM pg_temp.ut_expect('605 the tables with a key to a lesson that no function analyses',
    (SELECT string_agg(DISTINCT c.relname, ',' ORDER BY c.relname)
       FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
      WHERE k.contype = 'f' AND k.confrelid = '"CalendarLessons"'::regclass AND NOT c.relname = ANY (parents || children)),
    'CancellationBatchLessons,ClassTeacherChanges,CoverConfirmations,CoverRequestLessons,CrisisCalls,LessonPupilMoves,TeacherAbsenceCovers');

  -- As the API's role: every table of the lists is analysed by the calls.
  started := clock_timestamp();
  SET LOCAL ROLE app_authenticated;
  PERFORM app.analyze_lesson_parents();
  PERFORM app.analyze_lesson_children();
  RESET ROLE;
  PERFORM pg_stat_clear_snapshot();
  SELECT count(*) INTO stale FROM unnest(parents || children) AS u(name)
   WHERE coalesce(pg_stat_get_last_analyze_time(format('public.%I', u.name)::regclass), '-infinity') < started;
  PERFORM pg_temp.ut_expect('605 the calls as the API''s role analysed every table of the two lists', stale::text, '0');

  -- pg_class says what the table holds now, with this transaction's own changes: half the teachers' rows are taken (rolled back), and the call writes the number that is left.
  DELETE FROM "CalendarLessonTeachers" WHERE "calendarLessonId" IN (SELECT "calendarLessonId" FROM "CalendarLessonTeachers" ORDER BY "calendarLessonId" LIMIT (SELECT count(*) / 2 FROM "CalendarLessonTeachers"));
  SELECT count(*) INTO teachers FROM "CalendarLessonTeachers";
  PERFORM pg_temp.ut_expect('605 (the world: there are teachers'' rows on lessons, and some were taken)',
    (teachers > 0 AND (SELECT c.reltuples FROM pg_class c WHERE c.oid = '"CalendarLessonTeachers"'::regclass) <> teachers)::text, 'true');
  SET LOCAL ROLE app_authenticated;
  PERFORM app.analyze_lesson_children();
  RESET ROLE;
  PERFORM pg_temp.ut_expect('605 pg_class holds the number of rows the table has now, within the call''s transaction',
    (SELECT c.reltuples::bigint::text FROM pg_class c WHERE c.oid = '"CalendarLessonTeachers"'::regclass), teachers::text);

  -- Without the function the role analyses nothing: ANALYZE answers a warning and skips the table.
  PERFORM pg_stat_clear_snapshot();
  own_analyze_before := pg_stat_get_last_analyze_time('"CalendarLessons"'::regclass);
  SET LOCAL ROLE app_authenticated;
  EXECUTE 'ANALYZE public."CalendarLessons"';
  RESET ROLE;
  PERFORM pg_stat_clear_snapshot();
  own_analyze_after := pg_stat_get_last_analyze_time('"CalendarLessons"'::regclass);
  PERFORM pg_temp.ut_expect('605 the API''s role''s own ANALYZE of the lessons analyses nothing', (own_analyze_after IS NOT DISTINCT FROM own_analyze_before)::text, 'true');
  RAISE NOTICE 'ut 605: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;
ANALYZE "CalendarLessonTeachers";

-- ---------------------------------------------------------------------------
-- Section 606: the owner's side of the engine's answer kept in a run's row (20270326090000, "Motorns svar sparas", DEPLOYMENT §51). (The API's side is
-- scripts/test/probe-motorns-svar.ts; the sweep's text is held by section 530 of rls-policies.sql, and what it does by this section.)
--
-- OptimizationJobs got two columns, two CHECKs, a trigger that gives a run that ends FAILED a code, and a sweep that keeps what it is told to. No arm and no grant changed. Held:
--
--   1. the columns, null, with no default;
--   2. the CHECKs by what they refuse, with nothing in the way of the rows: an object passes, an array and a string do not, an answer with no time and a time with no answer do not,
--      and the size to the byte (the answer's text, 2 MiB);
--   3. the trigger: the table's only one, BEFORE INSERT OR UPDATE, FOR EACH ROW, enabled, with a WHEN, its function not a definer and with a pinned search path; and what it does: a
--      row that becomes FAILED with no code (null or empty) is given RUN_FAILED_UNCLASSIFIED, a code is kept, another status is left alone, an UPDATE of another column of a coded row
--      changes no code;
--   4. the sweep: a run whose lease ran out with an answer in its row is ENGINE_ANSWER_KEPT and keeps the answer, one without is ENGINE_RUN_ABANDONED as before, an answer older than
--      24 hours is removed and one younger stays, and the number it returns counts the runs it failed and not the answers it removed.
--
-- Run as the owner, with no login (the sweep refuses one). Everything written is rolled back.
-- ---------------------------------------------------------------------------

BEGIN;
DO $$
DECLARE
  sch uuid;
  y1 uuid;
  y2 uuid;
  lapsed_kept uuid;
  lapsed_bare uuid;
  old_answer uuid;
  young_answer uuid;
  coded uuid;
  going uuid;
  got text;
  limit_bytes constant int := 2 * 1024 * 1024;
  failed int;
BEGIN
  PERFORM pg_temp.ut_expect('606 the two columns, both null, with no default',
    (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || CASE WHEN a.attnotnull THEN 'not null' ELSE 'null' END
                       || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), 'no default'), ', ' ORDER BY a.attname)
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = '"OptimizationJobs"'::regclass AND a.attname IN ('answer', 'answerStoredAt') AND NOT a.attisdropped),
    'answer jsonb null no default, answerStoredAt timestamp(6) with time zone null no default');
  PERFORM pg_temp.ut_expect('606 the two checks are there, validated',
    (SELECT string_agg(c.conname || ' ' || c.convalidated::text, ', ' ORDER BY c.conname) FROM pg_constraint c
      WHERE c.conrelid = '"OptimizationJobs"'::regclass AND c.contype = 'c' AND c.conname LIKE 'OptimizationJobs\_answer\_%'),
    'OptimizationJobs_answer_has_its_time true, OptimizationJobs_answer_is_an_object_of_at_most_2_MiB true');

  SELECT id INTO sch FROM "Schools" ORDER BY id LIMIT 1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
    VALUES (sch, 'ut 606 a', '2041-08-15', '2042-06-15', false, now()) RETURNING id INTO y1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
    VALUES (sch, 'ut 606 b', '2043-08-15', '2044-06-15', false, now()) RETURNING id INTO y2;

  -- 2. What the checks refuse.
  PERFORM pg_temp.ut_expect('606 an object with its time passes', pg_temp.ut_try(format($q$INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
      VALUES (%L, %L, 'FAILED', 'ENGINE_ANSWER_KEPT', '{}'::jsonb, now())$q$, sch, y1)), 'ok');
  PERFORM pg_temp.ut_expect('606 an array is refused', pg_temp.ut_try(format($q$INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
      VALUES (%L, %L, 'FAILED', 'ENGINE_ANSWER_KEPT', '[]'::jsonb, now())$q$, sch, y1)), '23514 OptimizationJobs_answer_is_an_object_of_at_most_2_MiB');
  PERFORM pg_temp.ut_expect('606 a string is refused', pg_temp.ut_try(format($q$INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
      VALUES (%L, %L, 'FAILED', 'ENGINE_ANSWER_KEPT', '"x"'::jsonb, now())$q$, sch, y1)), '23514 OptimizationJobs_answer_is_an_object_of_at_most_2_MiB');
  PERFORM pg_temp.ut_expect('606 an answer with no time is refused', pg_temp.ut_try(format($q$INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer)
      VALUES (%L, %L, 'FAILED', 'ENGINE_ANSWER_KEPT', '{}'::jsonb)$q$, sch, y1)), '23514 OptimizationJobs_answer_has_its_time');
  PERFORM pg_temp.ut_expect('606 a time with no answer is refused', pg_temp.ut_try(format($q$INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", "answerStoredAt")
      VALUES (%L, %L, 'FAILED', 'ENGINE_ANSWER_KEPT', now())$q$, sch, y1)), '23514 OptimizationJobs_answer_has_its_time');
  -- jsonb renders {"pad": "xxx"}: eleven characters round the padding.
  PERFORM pg_temp.ut_expect('606 an answer of exactly 2 MiB of text passes', pg_temp.ut_try(format($q$INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
      VALUES (%L, %L, 'FAILED', 'ENGINE_ANSWER_KEPT', jsonb_build_object('pad', repeat('x', %s)), now())$q$, sch, y1, limit_bytes - 11)), 'ok');
  PERFORM pg_temp.ut_expect('606 one byte more is refused', pg_temp.ut_try(format($q$INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
      VALUES (%L, %L, 'FAILED', 'ENGINE_ANSWER_KEPT', jsonb_build_object('pad', repeat('x', %s)), now())$q$, sch, y1, limit_bytes - 10)), '23514 OptimizationJobs_answer_is_an_object_of_at_most_2_MiB');

  -- 3. The trigger.
  PERFORM pg_temp.ut_expect('606 the table has this one trigger of its own and no other',
    (SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = '"OptimizationJobs"'::regclass AND NOT tgisinternal), 'OptimizationJobs_failed_has_a_code');
  PERFORM pg_temp.ut_expect('606 it is a BEFORE INSERT OR UPDATE trigger for each row, enabled, with a WHEN, on the function that gives the code',
    (SELECT concat_ws('|', t.tgtype & 31, t.tgenabled, t.tgfoid::regproc::text, (pg_get_triggerdef(t.oid) LIKE '% WHEN %')::text)
       FROM pg_trigger t WHERE t.tgrelid = '"OptimizationJobs"'::regclass AND t.tgname = 'OptimizationJobs_failed_has_a_code'),
    '23|O|app.optimization_job_failed_has_a_code|true');
  PERFORM pg_temp.ut_expect('606 its function is no definer, returns trigger, has a pinned search path and is in plpgsql',
    (SELECT concat_ws('|', p.prosecdef::text, format_type(p.prorettype, NULL), array_to_string(p.proconfig, ','), l.lanname)
       FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.pronamespace = 'app'::regnamespace AND p.proname = 'optimization_job_failed_has_a_code'),
    'false|trigger|search_path=public, pg_temp|plpgsql');
  coded := (SELECT id FROM "OptimizationJobs" WHERE "academicYearId" = y1 AND "errorCode" = 'ENGINE_ANSWER_KEPT' AND answer = '{}'::jsonb LIMIT 1);
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status) VALUES (sch, y1, 'FAILED') RETURNING "errorCode" INTO got;
  PERFORM pg_temp.ut_expect('606 a FAILED row with no code is given RUN_FAILED_UNCLASSIFIED', got, 'RUN_FAILED_UNCLASSIFIED');
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode") VALUES (sch, y1, 'FAILED', '') RETURNING "errorCode" INTO got;
  PERFORM pg_temp.ut_expect('606 ... and one with an empty code', got, 'RUN_FAILED_UNCLASSIFIED');
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode") VALUES (sch, y1, 'FAILED', 'GENERATE_STALE') RETURNING "errorCode" INTO got;
  PERFORM pg_temp.ut_expect('606 a code is kept', got, 'GENERATE_STALE');
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status) VALUES (sch, y1, 'SUCCEEDED') RETURNING coalesce("errorCode", 'none'), id INTO got, going;
  PERFORM pg_temp.ut_expect('606 another status is left alone', got, 'none');
  UPDATE "OptimizationJobs" SET status = 'FAILED' WHERE id = going RETURNING "errorCode" INTO got;
  PERFORM pg_temp.ut_expect('606 a run that becomes FAILED with no code is given one', got, 'RUN_FAILED_UNCLASSIFIED');
  UPDATE "OptimizationJobs" SET "lessonsGenerated" = 1 WHERE id = coded RETURNING "errorCode" INTO got;
  PERFORM pg_temp.ut_expect('606 an UPDATE of another column of a row that has its code leaves the code', got, 'ENGINE_ANSWER_KEPT');

  -- 4. The sweep.
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "heartbeatAt", "leaseUntil", answer, "answerStoredAt")
    VALUES (sch, y1, 'RUNNING', now() - interval '20 minutes', now() - interval '5 minutes', '{}'::jsonb, now() - interval '1 minute') RETURNING id INTO lapsed_kept;
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "heartbeatAt", "leaseUntil")
    VALUES (sch, y2, 'RUNNING', now() - interval '20 minutes', now() - interval '5 minutes') RETURNING id INTO lapsed_bare;
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
    VALUES (sch, y1, 'FAILED', 'ENGINE_ANSWER_KEPT', '{}'::jsonb, now() - interval '25 hours') RETURNING id INTO old_answer;
  INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
    VALUES (sch, y1, 'FAILED', 'ENGINE_ANSWER_KEPT', '{}'::jsonb, now() - interval '23 hours') RETURNING id INTO young_answer;
  failed := app.optimization_jobs_sweep();
  PERFORM pg_temp.ut_expect('606 the sweep failed at least the two lapsed runs (the count is the runs it failed, not the answers it removed)', (failed >= 2)::text, 'true');
  PERFORM pg_temp.ut_expect('606 a lapsed run with an answer in its row is ENGINE_ANSWER_KEPT and keeps it',
    (SELECT concat_ws('|', status, "errorCode", (answer IS NOT NULL)::text) FROM "OptimizationJobs" WHERE id = lapsed_kept), 'FAILED|ENGINE_ANSWER_KEPT|true');
  PERFORM pg_temp.ut_expect('606 a lapsed run without is ENGINE_RUN_ABANDONED, as before',
    (SELECT concat_ws('|', status, "errorCode", (answer IS NOT NULL)::text) FROM "OptimizationJobs" WHERE id = lapsed_bare), 'FAILED|ENGINE_RUN_ABANDONED|false');
  PERFORM pg_temp.ut_expect('606 an answer older than 24 hours is removed, with its time',
    (SELECT concat_ws('|', (answer IS NOT NULL)::text, ("answerStoredAt" IS NOT NULL)::text) FROM "OptimizationJobs" WHERE id = old_answer), 'false|false');
  PERFORM pg_temp.ut_expect('606 one younger than that stays',
    (SELECT concat_ws('|', (answer IS NOT NULL)::text, ("answerStoredAt" IS NOT NULL)::text) FROM "OptimizationJobs" WHERE id = young_answer), 'true|true');
  RAISE NOTICE 'ut 606: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Gallring 673 (20270330090000): what the nightly gallring remembers of a login that stuck. The table's own constraints and keys: a person of another
-- school is none of this school's, a login is parked exactly when the seventh night has failed, one row for a person, and the row goes with the person.
-- (Who may read or write it, and the two doors that keep it, are rls-policies.sql's; what the doors do is probe-gallring's.)
-- ---------------------------------------------------------------------------
BEGIN;
CREATE FUNCTION pg_temp.glf_refuses(p_sql text, p_constraint text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'gallring 673: accepted: %', p_sql;
EXCEPTION WHEN check_violation OR unique_violation OR foreign_key_violation THEN
  IF position(p_constraint IN SQLERRM) = 0 THEN
    RAISE EXCEPTION 'gallring 673: % was refused, but not by %: %', p_sql, p_constraint, SQLERRM;
  END IF;
END $$;
DO $$
DECLARE
  school uuid;
  other uuid;
  leaving uuid;
  stranger uuid;
BEGIN
  SELECT s.id INTO school FROM "Schools" s ORDER BY s.id LIMIT 1;
  SELECT s.id INTO other FROM "Schools" s WHERE s.id <> school ORDER BY s.id LIMIT 1;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (school, 'glf-leaving@example.invalid', 'Glf', 'Lämnar', 'TEACHER', gen_random_uuid(), false, now()) RETURNING id INTO leaving;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (other, 'glf-stranger@example.invalid', 'Glf', 'Främling', 'TEACHER', gen_random_uuid(), false, now()) RETURNING id INTO stranger;
  -- A person of another school is none of this school's (the key is the pair).
  PERFORM pg_temp.glf_refuses(format('INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn") VALUES (%L, %L, 1, current_date)', stranger, school),
    'GallringLoginFailures_userId_schoolId_fkey');
  -- A failure is a night, and the login is parked exactly when the seventh has failed.
  PERFORM pg_temp.glf_refuses(format('INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn") VALUES (%L, %L, 0, current_date)', leaving, school),
    'GallringLoginFailures_failures_are_nights');
  PERFORM pg_temp.glf_refuses(format('INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn") VALUES (%L, %L, 7, current_date)', leaving, school),
    'GallringLoginFailures_parked_after_seven');
  PERFORM pg_temp.glf_refuses(format('INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn", "parkedOn") VALUES (%L, %L, 6, current_date, current_date)', leaving, school),
    'GallringLoginFailures_parked_after_seven');
  INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn") VALUES (leaving, school, 6, current_date);
  -- One row for a person.
  PERFORM pg_temp.glf_refuses(format('INSERT INTO "GallringLoginFailures" ("userId", "schoolId", failures, "lastFailedOn") VALUES (%L, %L, 1, current_date)', leaving, school),
    'GallringLoginFailures_pkey');
  UPDATE "GallringLoginFailures" SET failures = 7, "parkedOn" = current_date WHERE "userId" = leaving;
  -- The row goes with the person.
  DELETE FROM "Users" WHERE id = leaving;
  IF EXISTS (SELECT 1 FROM "GallringLoginFailures" WHERE "userId" = leaving) THEN
    RAISE EXCEPTION 'gallring 673: the memory of a login outlived the person who was removed';
  END IF;
END $$;
ROLLBACK;

-- 607o ----------------------------------------------------------------------
-- En adress är en person i skolan, i vilket skiftläge den än skrivs (P4, 20270406090000): nyckeln ("schoolId", lower("email")) stöter ut en andra
-- person med samma adress, också vid en ändring, släpper in samma adress i en annan skola (en inloggning kan ha flera) och tillåter hur många personer
-- som helst utan adress. Ägarens rader: gatewayens egen jämförelse (assertAddressIsFree) prövas i users.service.spec.ts, och här vad databasen gör när den inte frågas.
BEGIN;
CREATE FUNCTION pg_temp.ae_refuses(p_sql text, p_what text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'adress 607o: % was not refused', p_what;
EXCEPTION WHEN unique_violation THEN
  IF position('Users_schoolId_lower_email_key' IN SQLERRM) = 0 THEN
    RAISE EXCEPTION 'adress 607o: % was refused, but not by the address key: %', p_what, SQLERRM;
  END IF;
END
$f$;
DO $$
DECLARE
  school uuid;
  other uuid;
  one uuid;
BEGIN
  SELECT s.id INTO school FROM "Schools" s ORDER BY s.id LIMIT 1;
  SELECT s.id INTO other FROM "Schools" s WHERE s.id <> school ORDER BY s.id LIMIT 1;
  PERFORM pg_temp.ut_expect('607o the key is there and is on the lower-cased address',
    (SELECT (pg_get_indexdef(i.indexrelid) LIKE '%UNIQUE%("schoolId", lower(email))%')::text
       FROM pg_index i WHERE i.indexrelid = '"Users_schoolId_lower_email_key"'::regclass), 'true');
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (school, 'ae-Anna@example.invalid', 'Ae', 'Anna', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO one;
  -- Another spelling of the same address, as a new person and as a change to an old one.
  PERFORM pg_temp.ae_refuses(format($q$INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (%L, 'AE-ANNA@example.invalid', 'Ae', 'Två', 'TEACHER', gen_random_uuid(), true, now())$q$, school), 'a second person with the address in capitals');
  PERFORM pg_temp.ae_refuses(format($q$INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (%L, 'ae-anna@example.invalid', 'Ae', 'Tre', 'STUDENT', gen_random_uuid(), true, now())$q$, school), 'a second person with the address in lower case');
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (school, 'ae-bertil@example.invalid', 'Ae', 'Bertil', 'TEACHER', gen_random_uuid(), true, now());
  PERFORM pg_temp.ae_refuses(format($q$UPDATE "Users" SET email = 'Ae-Anna@Example.Invalid' WHERE "schoolId" = %L AND email = 'ae-bertil@example.invalid'$q$, school), 'a change to the address of another person');
  -- The same person may change the case of their own address.
  UPDATE "Users" SET email = 'AE-ANNA@example.invalid' WHERE id = one;
  PERFORM pg_temp.ut_expect('607o a person changes the case of their own address', (SELECT email FROM "Users" WHERE id = one), 'AE-ANNA@example.invalid');
  -- An address in another school is another person: one login may belong to several schools.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (other, 'ae-anna@example.invalid', 'Ae', 'Annan skola', 'TEACHER', gen_random_uuid(), true, now());
  PERFORM pg_temp.ut_expect('607o the address is held in both schools',
    (SELECT count(*)::text FROM "Users" WHERE lower(email) = 'ae-anna@example.invalid'), '2');
  -- A person with no address has nothing to clash with, and any number of them stand in one school.
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    SELECT school, NULL, 'Ae', 'Utan ' || n, 'STUDENT', gen_random_uuid(), true, now() FROM generate_series(1, 3) n;
  PERFORM pg_temp.ut_expect('607o three pupils with no address in one school',
    (SELECT count(*)::text FROM "Users" WHERE "schoolId" = school AND email IS NULL AND "firstName" = 'Ae'), '3');
  RAISE NOTICE 'ut 607o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 608o ----------------------------------------------------------------------
-- Beskedet om pausen av de fasta städningarna (P4, 20270407090000 och 20270407090100): vilken fas en skola är i vid ett ögonblick, skolans egen dag som mått, vem som får beskedet och
-- hur många gånger, och att jobbets dörrar nekar en inloggning. Ägarens sida, som tar ett ögonblick; API-rollens dörrar prövas i rls-policies.sql (608). Allt planteras och rullas tillbaka.
-- Ögonblicken är alltid utskrivna, så att avsnittet inte beror på dagen det körs; bara dörrarna som frågar klockan själva (notify, notice_schools) frågar fasen med samma klocka och
-- väntar sig det den svarar.
BEGIN;
DO $$
DECLARE
  ps uuid := (SELECT id FROM "Schools" WHERE slug <> 'rls-fixture-school' ORDER BY "createdAt" LIMIT 1);
  other uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-fixture-school');
  deciders integer;
  rektor uuid; full_admin uuid; reader uuid; scheduler uuid; gone uuid; late uuid;
  got integer;
  with_address integer;
  moment timestamptz;
  before_day timestamptz := timestamp '2026-12-20 23:59' AT TIME ZONE 'Europe/Stockholm';
  first_ahead timestamptz := timestamp '2026-12-21 00:00' AT TIME ZONE 'Europe/Stockholm';
  last_ahead timestamptz := timestamp '2026-12-31 23:59' AT TIME ZONE 'Europe/Stockholm';
  first_started timestamptz := timestamp '2027-01-04 00:00' AT TIME ZONE 'Europe/Stockholm';
  last_started timestamptz := timestamp '2027-01-15 23:59' AT TIME ZONE 'Europe/Stockholm';
  after_day timestamptz := timestamp '2027-01-16 00:00' AT TIME ZONE 'Europe/Stockholm';
BEGIN
  DELETE FROM "FixedCleaningSettings" WHERE "schoolId" IN (ps, other);
  DELETE FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE';
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);

  -- Fönstren, i skolans egen dag (Stockholm).
  PERFORM pg_temp.ut_expect('608o the day before the first window is no phase', coalesce(app.fixed_cleanings_notice_phase(ps, before_day), '-'), '-');
  PERFORM pg_temp.ut_expect('608o Monday 2026-12-21 is the first day ahead', app.fixed_cleanings_notice_phase(ps, first_ahead), 'AHEAD');
  PERFORM pg_temp.ut_expect('608o 2026-12-31 is still ahead', app.fixed_cleanings_notice_phase(ps, last_ahead), 'AHEAD');
  -- The holiday and the weekend between the two: nothing is said (AHEAD would speak of the first of January as to come, and STARTED waits for the first working day).
  PERFORM pg_temp.ut_expect('608o New Year''s Day is no phase', coalesce(app.fixed_cleanings_notice_phase(ps, timestamp '2027-01-01 00:00' AT TIME ZONE 'Europe/Stockholm'), '-'), '-');
  PERFORM pg_temp.ut_expect('608o the Saturday is no phase', coalesce(app.fixed_cleanings_notice_phase(ps, timestamp '2027-01-02 12:00' AT TIME ZONE 'Europe/Stockholm'), '-'), '-');
  PERFORM pg_temp.ut_expect('608o the Sunday is no phase, to its last minute', coalesce(app.fixed_cleanings_notice_phase(ps, timestamp '2027-01-03 23:59' AT TIME ZONE 'Europe/Stockholm'), '-'), '-');
  PERFORM pg_temp.ut_expect('608o Monday 2027-01-04 is when it has started', app.fixed_cleanings_notice_phase(ps, first_started), 'STARTED');
  PERFORM pg_temp.ut_expect('608o 2027-01-15 is the last day it is told', app.fixed_cleanings_notice_phase(ps, last_started), 'STARTED');
  PERFORM pg_temp.ut_expect('608o 2027-01-16 is no phase', coalesce(app.fixed_cleanings_notice_phase(ps, after_day), '-'), '-');
  -- A school that is not there is read at Stockholm's day, as app.fixed_cleanings_run reads it.
  PERFORM pg_temp.ut_expect('608o a school that does not exist is at Stockholm''s day', app.fixed_cleanings_notice_phase(gen_random_uuid(), first_started), 'STARTED');

  -- The school's own day: 2027-01-03 11:30 UTC is Monday 2027-01-04 00:30 in Auckland and noon on the Sunday in Stockholm.
  moment := timestamp '2027-01-03 11:30' AT TIME ZONE 'UTC';
  PERFORM pg_temp.ut_expect('608o Stockholm has nothing to say at that moment', coalesce(app.fixed_cleanings_notice_phase(ps, moment), '-'), '-');
  UPDATE "Schools" SET "timezone" = 'Pacific/Auckland' WHERE id = ps;
  PERFORM pg_temp.ut_expect('608o Auckland has started at that moment', app.fixed_cleanings_notice_phase(ps, moment), 'STARTED');
  UPDATE "Schools" SET "timezone" = 'America/Los_Angeles' WHERE id = ps;
  PERFORM pg_temp.ut_expect('608o Los Angeles is still on the Sunday at 2027-01-04 05:00 UTC (its 21:00)', coalesce(app.fixed_cleanings_notice_phase(ps, timestamp '2027-01-04 05:00' AT TIME ZONE 'UTC'), '-'), '-');
  UPDATE "Schools" SET "timezone" = 'Europe/Stockholm' WHERE id = ps;

  -- A school whose time zone the database does not know (g750 F4): no phase, no error, and every other school is still asked, with the school counted while the notices can be due.
  UPDATE "Schools" SET "timezone" = 'Mars/Olympus_Mons' WHERE id = other;
  PERFORM pg_temp.ut_expect('608o a time zone that is none gives no phase and no error', coalesce(app.fixed_cleanings_notice_phase(other, first_ahead), '-'), '-');
  PERFORM pg_temp.ut_expect('608o ... and the notice for it writes nothing and fails nothing', (SELECT count(*)::text FROM app.fixed_cleanings_notice_at(other, first_ahead)), '0');
  PERFORM pg_temp.ut_expect('608o ... the list still holds the school that is fine', (ps IN (SELECT school_id FROM app.fixed_cleanings_notice_schools_at(first_ahead) WHERE NOT skipped))::text, 'true');
  PERFORM pg_temp.ut_expect('608o ... and counts the school that is not', (SELECT count(*)::text FROM app.fixed_cleanings_notice_schools_at(first_ahead) WHERE skipped AND school_id = other), '1');
  PERFORM pg_temp.ut_expect('608o ... not as one that is due', (other IN (SELECT school_id FROM app.fixed_cleanings_notice_schools_at(first_ahead) WHERE NOT skipped))::text, 'false');
  PERFORM pg_temp.ut_expect('608o ... and not outside the season, where the list is otherwise empty', (SELECT count(*)::text FROM app.fixed_cleanings_notice_schools_at(timestamp '2026-06-01 12:00' AT TIME ZONE 'UTC') WHERE skipped), '0');
  UPDATE "Schools" SET "timezone" = 'Europe/Stockholm' WHERE id = other;

  -- The schools that are due: this one at a moment inside a window, and not at one outside; a school that has decided is not.
  PERFORM pg_temp.ut_expect('608o the school is due at the first window', (ps IN (SELECT school_id FROM app.fixed_cleanings_notice_schools_at(first_ahead) WHERE NOT skipped))::text, 'true');
  PERFORM pg_temp.ut_expect('608o ... and not after the last', (ps IN (SELECT school_id FROM app.fixed_cleanings_notice_schools_at(after_day)))::text, 'false');
  INSERT INTO "FixedCleaningSettings" ("schoolId", "runs") VALUES (ps, false);
  PERFORM pg_temp.ut_expect('608o a school that has decided (paused) is not due', (ps IN (SELECT school_id FROM app.fixed_cleanings_notice_schools_at(first_started)))::text, 'false');
  PERFORM pg_temp.ut_expect('608o ... and has no phase', coalesce(app.fixed_cleanings_notice_phase(ps, first_started), '-'), '-');
  DELETE FROM "FixedCleaningSettings" WHERE "schoolId" = ps;
  INSERT INTO "FixedCleaningSettings" ("schoolId", "runs") VALUES (ps, true);
  PERFORM pg_temp.ut_expect('608o ... and one that chose to run them has none either', coalesce(app.fixed_cleanings_notice_phase(ps, first_started), '-'), '-');
  PERFORM pg_temp.ut_expect('608o ... and the notice writes nothing for it', (SELECT count(*)::text FROM app.fixed_cleanings_notice_at(ps, first_started)), '0');
  DELETE FROM "FixedCleaningSettings" WHERE "schoolId" = ps;

  -- Who is told: the active administrators who decide (rektor, full), and nobody else.
  SELECT count(*) INTO deciders FROM "Users" u WHERE u."schoolId" = ps AND u.role = 'SCHOOL_ADMIN' AND u."isActive" AND u."adminProfile" IN ('REKTOR', 'FULL');
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (ps, 'pb-rektor@example.invalid', 'Pb', 'Rektor', 'SCHOOL_ADMIN', 'REKTOR', gen_random_uuid(), true, now()) RETURNING id INTO rektor;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (ps, 'pb-full@example.invalid', 'Pb', 'Full', 'SCHOOL_ADMIN', 'FULL', gen_random_uuid(), true, now()) RETURNING id INTO full_admin;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (ps, 'pb-reader@example.invalid', 'Pb', 'Läsare', 'SCHOOL_ADMIN', 'LASARE', gen_random_uuid(), true, now()) RETURNING id INTO reader;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (ps, 'pb-sched@example.invalid', 'Pb', 'Schema', 'SCHOOL_ADMIN', 'SCHEMALAGGARE', gen_random_uuid(), true, now()) RETURNING id INTO scheduler;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (ps, 'pb-gone@example.invalid', 'Pb', 'Slutat', 'SCHOOL_ADMIN', 'FULL', gen_random_uuid(), false, now()) RETURNING id INTO gone;
  deciders := deciders + 2;

  SELECT count(*), count(*) FILTER (WHERE email IS NOT NULL) INTO got, with_address FROM app.fixed_cleanings_notice_at(ps, first_ahead);
  PERFORM pg_temp.ut_expect('608o a week ahead: the notice reaches each rektor and full administrator who is at the school', got::text, deciders::text);
  PERFORM pg_temp.ut_expect('608o ... as one row each, of the phase', (SELECT count(*)::text FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE' AND "schoolId" = ps AND meta ->> 'phase' = 'AHEAD'), deciders::text);
  PERFORM pg_temp.ut_expect('608o ... and to the new rektor and the new full administrator', (SELECT count(*)::text FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE' AND "userId" IN (rektor, full_admin)), '2');
  PERFORM pg_temp.ut_expect('608o ... and to no reader, no schemaläggare, and nobody who has left', (SELECT count(*)::text FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE' AND "userId" IN (reader, scheduler, gone)), '0');
  PERFORM pg_temp.ut_expect('608o ... and to nobody who is not an administrator',
    (SELECT count(*)::text FROM "Notifications" n JOIN "Users" u ON u.id = n."userId" WHERE n."type" = 'FIXED_CLEANINGS_PAUSE' AND u.role <> 'SCHOOL_ADMIN'), '0');
  PERFORM pg_temp.ut_expect('608o the row says the phase and the date and nothing of a person',
    (SELECT meta::text FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE' AND "userId" = rektor), '{"phase": "AHEAD", "pausedFrom": "2027-01-01"}');
  PERFORM pg_temp.ut_expect('608o the rows come back with the address of each, for the mail and the push after the commit', with_address::text, got::text);

  -- Once per person and phase.
  PERFORM pg_temp.ut_expect('608o a second night a week ahead tells nobody twice', (SELECT count(*)::text FROM app.fixed_cleanings_notice_at(ps, last_ahead)), '0');
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (ps, 'pb-late@example.invalid', 'Pb', 'Sen', 'SCHOOL_ADMIN', 'REKTOR', gen_random_uuid(), true, now()) RETURNING id INTO late;
  PERFORM pg_temp.ut_expect('608o a rektor who arrives in the week is told the next night, and only they',
    (SELECT string_agg(user_id::text, ',') FROM app.fixed_cleanings_notice_at(ps, last_ahead)), late::text);
  PERFORM pg_temp.ut_expect('608o the other phase is another notice: when it has started, each is told again',
    (SELECT count(*)::text FROM app.fixed_cleanings_notice_at(ps, first_started)), (deciders + 1)::text);
  PERFORM pg_temp.ut_expect('608o ... and each has one of each', (SELECT count(*)::text FROM (SELECT "userId" FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE' AND "schoolId" = ps GROUP BY "userId" HAVING count(DISTINCT meta ->> 'phase') = 2) d), (deciders + 1)::text);
  PERFORM pg_temp.ut_expect('608o a notice outside the windows is none', (SELECT count(*)::text FROM app.fixed_cleanings_notice_at(ps, after_day)), '0');
  PERFORM pg_temp.ut_expect('608o ... nor before them', (SELECT count(*)::text FROM app.fixed_cleanings_notice_at(ps, before_day)), '0');
  -- The other school is its own: nothing is told of this school's administrators there.
  PERFORM pg_temp.ut_expect('608o the other school''s administrators are told by the other school''s night, not this one''s',
    (SELECT count(*)::text FROM "Notifications" n JOIN "Users" u ON u.id = n."userId" WHERE n."type" = 'FIXED_CLEANINGS_PAUSE' AND u."schoolId" = other), '0');
  PERFORM pg_temp.ut_expect('608o a school that is not there is refused', pg_temp.ut_try(format('SELECT * FROM app.fixed_cleanings_notice_at(%L, now())', gen_random_uuid())), 'FC404');

  -- The job's doors, with the moment of the database's own clock: what they answer is what the phase says now, whatever day it is.
  DELETE FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE';
  PERFORM pg_temp.ut_expect('608o the job''s list holds the school exactly when the phase now says it is due',
    (ps IN (SELECT school_id FROM app.fixed_cleanings_notice_schools() WHERE NOT skipped))::text, (app.fixed_cleanings_notice_phase(ps, clock_timestamp()) IS NOT NULL)::text);
  PERFORM pg_temp.ut_expect('608o the job''s notice writes for the school what the phase now says: one row each, or none',
    (SELECT count(*)::text FROM app.fixed_cleanings_notify(ps)), CASE WHEN app.fixed_cleanings_notice_phase(ps, clock_timestamp()) IS NULL THEN 0 ELSE deciders + 1 END::text);

  -- A session with a login (claims), a person or not, is told nothing and writes nothing.
  DELETE FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE';
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000ff","role":"authenticated"}', true);
  PERFORM pg_temp.ut_expect('608o a login is refused the job''s notice', pg_temp.ut_try(format('SELECT * FROM app.fixed_cleanings_notify(%L)', ps)), 'FC403');
  PERFORM pg_temp.ut_expect('608o ... and the core', pg_temp.ut_try(format('SELECT * FROM app.fixed_cleanings_notice_at(%L, %L)', ps, first_ahead)), 'FC403');
  PERFORM pg_temp.ut_expect('608o ... and is given no school by the job''s list', (SELECT count(*)::text FROM app.fixed_cleanings_notice_schools()), '0');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ff', true);
  PERFORM pg_temp.ut_expect('608o a login that is nobody''s (the sub claim alone) is refused as well', pg_temp.ut_try(format('SELECT * FROM app.fixed_cleanings_notify(%L)', ps)), 'FC403');
  PERFORM pg_temp.ut_expect('608o ... and no row was written', (SELECT count(*)::text FROM "Notifications" WHERE "type" = 'FIXED_CLEANINGS_PAUSE'), '0');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RAISE NOTICE 'ut 608o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 614: the owner's side of the table FirstScheduleRuns and its sweep (20270411090000; the API's side is sections 610-613 of rls-policies.sql). The helpers are
-- section 554's (vo_tick, vo_expect, vo_try, vo_did, vo_as_role). What the API's role cannot ask of itself: every role by name past the claims; a school removed takes
-- its runs, a year removed takes the year's and nothing else; no run names another school's year.
-- ---------------------------------------------------------------------------

BEGIN;
SELECT set_config('vo.checks', '0', true);
DO $$
DECLARE
  tbl constant regclass := '"FirstScheduleRuns"'::regclass;
  teacher_sub text := '00000000-0000-4000-8000-000000000111';
  admin_sub text := '00000000-0000-4000-8000-000000000105';
  role_name text;
  roller uuid;
  yr uuid;
  run uuid;
  ins text;
  stop constant text := $q$UPDATE "FirstScheduleRuns" SET "status" = 'STOPPING'$q$;
  school uuid;
  y1 uuid;
  y2 uuid;
  n bigint;
BEGIN
  SELECT id INTO roller FROM "Schools" WHERE slug = 'rls-roller-school';
  IF roller IS NULL THEN RAISE EXCEPTION 'fs 614: the matrix school is missing; the fixtures did not run'; END IF;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (roller, 'fs 614 matrix', '2071-08-15', '2072-06-10', false, now()) RETURNING id INTO yr;
  INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId", status) VALUES (roller, yr, 'RUNNING') RETURNING id INTO run;
  ins := format($q$INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId", status, "finishedAt") VALUES (%L, %L, 'SUCCEEDED', now())$q$, roller, yr);

  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.vo_expect('614 ' || role_name || ' SELECT', pg_temp.vo_as_role(role_name, admin_sub, $q$SELECT count(*) FROM "FirstScheduleRuns"$q$), '42501');
    PERFORM pg_temp.vo_expect('614 ' || role_name || ' INSERT', pg_temp.vo_as_role(role_name, admin_sub, ins), '42501');
    PERFORM pg_temp.vo_expect('614 ' || role_name || ' UPDATE', pg_temp.vo_as_role(role_name, admin_sub, stop), '42501');
    PERFORM pg_temp.vo_expect('614 ' || role_name || ' DELETE', pg_temp.vo_as_role(role_name, admin_sub, $q$DELETE FROM "FirstScheduleRuns"$q$), '42501');
    PERFORM pg_temp.vo_expect('614 ' || role_name || ' runs the sweep: no', pg_temp.vo_as_role(role_name, NULL, 'SELECT app.first_schedule_sweep()'), '42501');
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    PERFORM pg_temp.vo_expect('614 service_role SELECT', pg_temp.vo_as_role('service_role', NULL, $q$SELECT count(*) FROM "FirstScheduleRuns"$q$), 'ok');
    PERFORM pg_temp.vo_expect('614 service_role INSERT', pg_temp.vo_as_role('service_role', NULL, ins), '42501');
    PERFORM pg_temp.vo_expect('614 service_role UPDATE', pg_temp.vo_as_role('service_role', NULL, stop), '42501');
    PERFORM pg_temp.vo_expect('614 service_role DELETE', pg_temp.vo_as_role('service_role', NULL, $q$DELETE FROM "FirstScheduleRuns"$q$), '42501');
    PERFORM pg_temp.vo_expect('614 service_role runs the sweep: no', pg_temp.vo_as_role('service_role', NULL, 'SELECT app.first_schedule_sweep()'), '42501');
  END IF;
  FOREACH role_name IN ARRAY ARRAY['no principal', 'a teacher'] LOOP
    PERFORM set_config('request.jwt.claims', CASE role_name WHEN 'a teacher' THEN json_build_object('sub', teacher_sub)::text ELSE '' END, true);
    SET LOCAL ROLE app_authenticated;
    SELECT count(*) INTO n FROM "FirstScheduleRuns";
    PERFORM pg_temp.vo_expect('614 the API''s role as ' || role_name || ' reads no row', n::text, '0');
    PERFORM pg_temp.vo_expect('614 the API''s role as ' || role_name || ' INSERT', pg_temp.vo_try(ins), '42501 rls');
    PERFORM pg_temp.vo_expect('614 the API''s role as ' || role_name || ' UPDATE reaches no row', pg_temp.vo_did(stop), '0');
    PERFORM pg_temp.vo_expect('614 the API''s role as ' || role_name || ' DELETE reaches no row', pg_temp.vo_did($q$DELETE FROM "FirstScheduleRuns"$q$), '0');
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.vo_expect('614 the run is still running', (SELECT status::text FROM "FirstScheduleRuns" WHERE id = run), 'RUNNING');
  PERFORM pg_temp.vo_expect('614 the API''s role runs the sweep with no login', pg_temp.vo_as_role('app_authenticated', NULL, 'SELECT app.first_schedule_sweep()'), 'ok');
  PERFORM pg_temp.vo_expect('614 the API''s role is refused with a login on it', pg_temp.vo_as_role('app_authenticated', admin_sub, 'SELECT app.first_schedule_sweep()'), 'FS403');
  PERFORM set_config('request.jwt.claims', '', true);

  PERFORM pg_temp.vo_expect('614 the key to the school is ON UPDATE CASCADE', (SELECT confupdtype::text FROM pg_constraint WHERE conrelid = tbl AND conname = 'FirstScheduleRuns_schoolId_fkey'), 'c');
  PERFORM pg_temp.vo_expect('614 the key to the year is ON UPDATE NO ACTION', (SELECT confupdtype::text FROM pg_constraint WHERE conrelid = tbl AND conname = 'FirstScheduleRuns_academicYearId_schoolId_fkey'), 'a');

  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('fs 614 skola', 'fs-614-skola', 'Europe/Stockholm', now()) RETURNING id INTO school;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'fs 614 år 1', '2031-08-15', '2032-06-15', true, now()) RETURNING id INTO y1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'fs 614 år 2', '2032-08-15', '2033-06-15', false, now()) RETURNING id INTO y2;
  INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId") VALUES (school, y1);
  INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId", status, "finishedAt") VALUES (school, y1, 'STOPPED', now());
  INSERT INTO "FirstScheduleRuns" ("schoolId", "academicYearId") VALUES (school, y2);
  DELETE FROM "AcademicYears" WHERE id = y1;
  PERFORM pg_temp.vo_expect('614 a year removed takes its runs and no other', (SELECT format('%s %s', count(*), count(*) FILTER (WHERE "academicYearId" = y2)) FROM "FirstScheduleRuns" WHERE "schoolId" = school), '1 1');
  DELETE FROM "Schools" WHERE id = school;
  PERFORM pg_temp.vo_expect('614 a school removed takes its runs', (SELECT count(*) FROM "FirstScheduleRuns" WHERE "schoolId" = school)::text, '0');
  PERFORM pg_temp.vo_expect('614 no run names another school''s year',
    (SELECT count(*) FROM "FirstScheduleRuns" r JOIN "AcademicYears" a ON a.id = r."academicYearId" WHERE a."schoolId" <> r."schoolId")::text, '0');
  RAISE NOTICE 'fs 614: % checks', current_setting('vo.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 619: the owner's side of the four tables of a handover and their sweep (20270413090000; the API's side is sections 615-618 of rls-policies.sql). The helpers
-- are section 554's (vo_tick, vo_expect, vo_try, vo_did, vo_as_role). What the API's role cannot ask of itself: every role by name past the claims; a person, a post,
-- a run, a year and a school removed, and what each takes and keeps.
-- ---------------------------------------------------------------------------

BEGIN;
SELECT set_config('vo.checks', '0', true);
DO $$
DECLARE
  tables constant text[] := ARRAY['TeacherHandovers', 'TeacherHandoverPosts', 'TeacherHandoverPostShares', 'TeacherHandoverItems'];
  teacher_sub text := '00000000-0000-4000-8000-000000000111';
  admin_sub text := '00000000-0000-4000-8000-000000000105';
  role_name text;
  t text;
  school uuid;
  y1 uuid;
  y2 uuid;
  subj uuid;
  grp uuid;
  req1 uuid;
  req2 uuid;
  leaver uuid;
  taker uuid;
  co uuid;
  h uuid;
  h2 uuid;
  p uuid;
  n bigint;
  counts text;
BEGIN
  INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('th 619 skola', 'th-619-skola', 'Europe/Stockholm', now()) RETURNING id INTO school;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'th 619 år 1', '2031-08-15', '2032-06-15', true, now()) RETURNING id INTO y1;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (school, 'th 619 år 2', '2032-08-15', '2033-06-15', false, now()) RETURNING id INTO y2;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES (school, 'th-619-a@example.invalid', 'Th', 'A', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO leaver;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES (school, 'th-619-b@example.invalid', 'Th', 'B', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO taker;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES (school, 'th-619-c@example.invalid', 'Th', 'C', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO co;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (school, 'th 619', 'TH619', now()) RETURNING id INTO subj;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (school, y1, 'th 619 7A', now()) RETURNING id INTO grp;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES (school, y1, subj, grp, 2, 60, now()) RETURNING id INTO req1;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (school, y1, 'th 619 7B', now()) RETURNING id INTO grp;
  INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES (school, y1, subj, grp, 2, 60, now()) RETURNING id INTO req2;
  INSERT INTO "TeacherHandovers" ("schoolId", "academicYearId", "fromTeacherId", "toTeacherId", "fromDate", status, "finishedAt") VALUES (school, y1, leaver, taker, '2031-11-03', 'DONE', now()) RETURNING id INTO h;
  INSERT INTO "TeacherHandoverPosts" ("schoolId", "handoverId", "requirementId", "fromDate", "fromTeacherId", "toTeacherId", "beforeTeacherId", "beforeCoTeacherId")
  VALUES (school, h, req1, '2031-11-03', leaver, taker, leaver, co) RETURNING id INTO p;
  INSERT INTO "TeacherHandoverPosts" ("schoolId", "handoverId", "requirementId", "fromDate", "fromTeacherId", "toTeacherId", "beforeTeacherId") VALUES (school, h, req2, '2031-11-03', leaver, taker, leaver);
  INSERT INTO "TeacherHandoverPostShares" ("schoolId", "handoverPostId", "teacherId", lessons, minutes) VALUES (school, p, leaver, 1, 60), (school, p, co, 1, 45);
  INSERT INTO "TeacherHandoverItems" ("schoolId", "handoverId", kind, "refId") VALUES (school, h, 'POST', req1), (school, h, 'POST', req2);
  INSERT INTO "TeacherHandovers" ("schoolId", "academicYearId", "fromDate", status, "finishedAt") VALUES (school, y2, '2032-11-03', 'DONE', now()) RETURNING id INTO h2;

  FOREACH t IN ARRAY tables LOOP
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      PERFORM pg_temp.vo_expect('619 ' || role_name || ' ' || t || ' SELECT', pg_temp.vo_as_role(role_name, admin_sub, format('SELECT count(*) FROM %I', t)), '42501');
      PERFORM pg_temp.vo_expect('619 ' || role_name || ' ' || t || ' INSERT', pg_temp.vo_as_role(role_name, admin_sub, format('INSERT INTO %I ("schoolId") VALUES (%L)', t, school)), '42501');
      PERFORM pg_temp.vo_expect('619 ' || role_name || ' ' || t || ' UPDATE', pg_temp.vo_as_role(role_name, admin_sub, format('UPDATE %I SET "schoolId" = "schoolId"', t)), '42501');
      PERFORM pg_temp.vo_expect('619 ' || role_name || ' ' || t || ' DELETE', pg_temp.vo_as_role(role_name, admin_sub, format('DELETE FROM %I', t)), '42501');
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      PERFORM pg_temp.vo_expect('619 service_role ' || t || ' SELECT', pg_temp.vo_as_role('service_role', NULL, format('SELECT count(*) FROM %I', t)), 'ok');
      PERFORM pg_temp.vo_expect('619 service_role ' || t || ' UPDATE', pg_temp.vo_as_role('service_role', NULL, format('UPDATE %I SET "schoolId" = "schoolId"', t)), '42501');
      PERFORM pg_temp.vo_expect('619 service_role ' || t || ' DELETE', pg_temp.vo_as_role('service_role', NULL, format('DELETE FROM %I', t)), '42501');
    END IF;
    FOREACH role_name IN ARRAY ARRAY['no principal', 'a teacher'] LOOP
      PERFORM set_config('request.jwt.claims', CASE role_name WHEN 'a teacher' THEN json_build_object('sub', teacher_sub)::text ELSE '' END, true);
      SET LOCAL ROLE app_authenticated;
      EXECUTE format('SELECT count(*) FROM %I WHERE "schoolId" = %L', t, school) INTO n;
      PERFORM pg_temp.vo_expect('619 the API''s role as ' || role_name || ' reads no row of this school''s ' || t, n::text, '0');
      PERFORM pg_temp.vo_expect('619 the API''s role as ' || role_name || ' UPDATE reaches no row of ' || t, pg_temp.vo_did(format('UPDATE %I SET "schoolId" = "schoolId" WHERE "schoolId" = %L', t, school)), '0');
      PERFORM pg_temp.vo_expect('619 the API''s role as ' || role_name || ' DELETE reaches no row of ' || t, pg_temp.vo_did(format('DELETE FROM %I WHERE "schoolId" = %L', t, school)), '0');
      RESET ROLE;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    PERFORM pg_temp.vo_expect('619 service_role runs the sweep: no', pg_temp.vo_as_role('service_role', NULL, 'SELECT app.teacher_handover_sweep()'), '42501');
  END IF;
  PERFORM pg_temp.vo_expect('619 anon runs the sweep: no', pg_temp.vo_as_role('anon', NULL, 'SELECT app.teacher_handover_sweep()'), '42501');
  PERFORM pg_temp.vo_expect('619 authenticated runs the sweep: no', pg_temp.vo_as_role('authenticated', NULL, 'SELECT app.teacher_handover_sweep()'), '42501');
  PERFORM pg_temp.vo_expect('619 the API''s role runs the sweep with no login', pg_temp.vo_as_role('app_authenticated', NULL, 'SELECT app.teacher_handover_sweep()'), 'ok');
  PERFORM pg_temp.vo_expect('619 the API''s role is refused with a login on it', pg_temp.vo_as_role('app_authenticated', admin_sub, 'SELECT app.teacher_handover_sweep()'), 'TH403');
  -- The second door (20270414090000), which writes the notices of the runs nobody was left to end.
  FOREACH role_name IN ARRAY ARRAY['service_role', 'anon', 'authenticated'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name);
    PERFORM pg_temp.vo_expect('619 ' || role_name || ' writes the notices: no', pg_temp.vo_as_role(role_name, NULL, 'SELECT count(*) FROM app.teacher_handover_notify()'), '42501');
  END LOOP;
  PERFORM pg_temp.vo_expect('619 the API''s role writes the notices with no login', pg_temp.vo_as_role('app_authenticated', NULL, 'SELECT count(*) FROM app.teacher_handover_notify()'), 'ok');
  PERFORM pg_temp.vo_expect('619 the API''s role is refused the notices with a login on it', pg_temp.vo_as_role('app_authenticated', admin_sub, 'SELECT count(*) FROM app.teacher_handover_notify()'), 'TH403');
  PERFORM set_config('request.jwt.claims', '', true);

  -- A person removed: every key to Users is set NULL and the rows stay.
  DELETE FROM "Users" WHERE id = leaver;
  PERFORM pg_temp.vo_expect('619 the leaver removed: the run keeps its date and its other person',
    (SELECT format('%s %s', ("fromTeacherId" IS NULL)::text, ("toTeacherId" = taker)::text) FROM "TeacherHandovers" WHERE id = h), 'true true');
  PERFORM pg_temp.vo_expect('619 ... its post rows lose who it was before and who left, and keep the rest',
    (SELECT format('%s %s %s', ("beforeTeacherId" IS NULL)::text, ("fromTeacherId" IS NULL)::text, ("beforeCoTeacherId" = co)::text) FROM "TeacherHandoverPosts" WHERE id = p), 'true true true');
  PERFORM pg_temp.vo_expect('619 ... and the share that was theirs is nobody''s, the other''s stays',
    (SELECT format('%s %s', count(*) FILTER (WHERE "teacherId" IS NULL), count(*) FILTER (WHERE "teacherId" = co)) FROM "TeacherHandoverPostShares" WHERE "handoverPostId" = p), '1 1');
  DELETE FROM "Users" WHERE id = co;
  PERFORM pg_temp.vo_expect('619 the co-teacher removed: the post row loses them, the shares are nobody''s',
    (SELECT format('%s %s', ("beforeCoTeacherId" IS NULL)::text, (SELECT count(*) FROM "TeacherHandoverPostShares" s WHERE s."handoverPostId" = p AND s."teacherId" IS NULL)) FROM "TeacherHandoverPosts" WHERE id = p), 'true 2');
  DELETE FROM "Users" WHERE id = taker;
  PERFORM pg_temp.vo_expect('619 the successor removed: nobody on the run', (SELECT ("toTeacherId" IS NULL)::text FROM "TeacherHandovers" WHERE id = h), 'true');

  -- A post removed takes its post row and the row's shares; the run and the items stay (an item names no row).
  DELETE FROM "TeachingRequirements" WHERE id = req1;
  PERFORM pg_temp.vo_expect('619 a post removed takes its post row and its shares, not the other''s, not the run, not the items',
    format('%s %s %s %s', (SELECT count(*) FROM "TeacherHandoverPosts" WHERE "handoverId" = h), (SELECT count(*) FROM "TeacherHandoverPostShares" WHERE "schoolId" = school),
           (SELECT count(*) FROM "TeacherHandovers" WHERE id = h), (SELECT count(*) FROM "TeacherHandoverItems" WHERE "handoverId" = h)), '1 0 1 2');
  -- A run removed takes its post rows and items.
  DELETE FROM "TeacherHandovers" WHERE id = h;
  PERFORM pg_temp.vo_expect('619 a run removed takes its post rows and items', format('%s %s', (SELECT count(*) FROM "TeacherHandoverPosts" WHERE "schoolId" = school), (SELECT count(*) FROM "TeacherHandoverItems" WHERE "schoolId" = school)), '0 0');
  -- A year removed takes its runs and no other; a school removed takes them all.
  INSERT INTO "TeacherHandovers" ("schoolId", "academicYearId", "fromDate", status, "finishedAt") VALUES (school, y1, '2031-12-01', 'DONE', now()) RETURNING id INTO h;
  INSERT INTO "TeacherHandoverPosts" ("schoolId", "handoverId", "requirementId", "fromDate") VALUES (school, h, req2, '2031-12-01');
  DELETE FROM "AcademicYears" WHERE id = y1;
  PERFORM pg_temp.vo_expect('619 a year removed takes its runs and post rows, not another year''s',
    format('%s %s %s', (SELECT count(*) FROM "TeacherHandovers" WHERE "schoolId" = school), (SELECT count(*) FROM "TeacherHandovers" WHERE id = h2), (SELECT count(*) FROM "TeacherHandoverPosts" WHERE "schoolId" = school)), '1 1 0');
  DELETE FROM "Schools" WHERE id = school;
  PERFORM pg_temp.vo_expect('619 a school removed takes its runs', (SELECT count(*) FROM "TeacherHandovers" WHERE "schoolId" = school)::text, '0');
  PERFORM pg_temp.vo_expect('619 no post row names a post of another school',
    (SELECT count(*) FROM "TeacherHandoverPosts" hp JOIN "TeachingRequirements" r ON r.id = hp."requirementId" WHERE r."schoolId" <> hp."schoolId")::text, '0');
  RAISE NOTICE 'th 619: % checks', current_setting('vo.checks');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 29o (20270418090000): the pupil's arm of app.family_lesson_staff and the day of a class change. The class history is the
-- trigger's and it dates a change today, so the segments are planted with the triggers held off. A pupil was in H, then in O,
-- and is back in H: H's lessons are answered on the days a segment of THEIRS names H (validFrom in, validTo out), and on no
-- other, whatever a classmate's history says.
-- ---------------------------------------------------------------------------
BEGIN;
SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  school uuid := gen_random_uuid(); yr uuid := gen_random_uuid(); h uuid := gen_random_uuid(); o uuid := gen_random_uuid();
  p uuid := gen_random_uuid(); mate uuid := gen_random_uuid(); sub uuid := gen_random_uuid(); subj uuid := gen_random_uuid();
  days date[] := ARRAY['2095-03-06', '2095-03-07', '2095-03-13', '2095-03-14']::date[];  -- before D1, D1, before D2, D2
  d date; lid uuid; l uuid[] := '{}'; got text;
BEGIN
  INSERT INTO "Schools" (id, name, slug, "updatedAt") VALUES (school, 'RLS29o', 'rls29o-' || school, now());
  INSERT INTO "AcademicYears" (id, "schoolId", name, "startDate", "endDate", "gradeNumbering", "updatedAt")
  VALUES (yr, school, 'RLS29o', '2094-08-20', '2095-06-10', (enum_range(NULL::"GradeNumbering"))[1], now());
  INSERT INTO "StudentGroups" (id, "schoolId", "academicYearId", name, "updatedAt")
  VALUES (h, school, yr, 'H', now()), (o, school, yr, 'O', now());
  INSERT INTO "Users" (id, "schoolId", "authId", role, "firstName", "lastName", email, "studentGroupId", "updatedAt")
  VALUES (p, school, sub, 'STUDENT', 'P', 'O', p || '@example.invalid', h, now()),
         (mate, school, gen_random_uuid(), 'STUDENT', 'M', 'O', mate || '@example.invalid', h, now());
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "validFrom", "validTo")
  VALUES (school, p, yr, h, '2094-08-20', '2095-03-07'), (school, p, yr, o, '2095-03-07', '2095-03-14'),
         (school, p, yr, h, '2095-03-14', NULL), (school, mate, yr, h, '2094-08-20', NULL);
  FOREACH d IN ARRAY days LOOP
    INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
    VALUES (school, subj, h, d, d + time '08:00', d + time '09:00', now()) RETURNING id INTO lid;
    l := l || lid;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', sub)::text, true);
  IF app.current_user_role() IS DISTINCT FROM 'STUDENT' THEN RAISE EXCEPTION '29o: expected the pupil'; END IF;
  SELECT string_agg(array_position(l, s.lesson_id)::text, ' ' ORDER BY array_position(l, s.lesson_id)) INTO got
    FROM app.family_lesson_staff(l) s;
  IF got IS DISTINCT FROM '1 4' THEN
    RAISE EXCEPTION '29o: around two class changes the pupil is answered %, not the days before the first and from the second', got;
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
END $$;
ROLLBACK;

-- 650o ----------------------------------------------------------------------
-- En myndig elevs frånvaro (20270423090000): vad vårdnadshavarna får. Två egna skolor planteras som ägaren; sedan agerar var och en
-- genom API-rollen och PostgRESTs roll med sina egna claims. Allt rullas tillbaka.
--
--   p1  myndig sedan i går        vårdnadshavare g1 (också p2:s) och g4 (bara p1:s)
--   p2  inget datum, omyndig      vårdnadshavare g1 och g2
--   p3  myndig i morgon           vårdnadshavare g3
--
--   * app.absence_notice_guardians svarar den som rapporterar närvaro med vårdnadshavarna, inga för p1; ingen annan får något svar;
--   * en vårdnadshavares ABSENCE_UNREPORTED om p1 skrivs inte, inte heller en rad som inte nämner någon till den som har en myndig
--     elev; andra typer och andra elevers rader skrivs; PostgRESTs roll nekas raden oavsett ålder;
--   * vårdnadshavaren ser inte p1:s fynd och p1 räknas inte i sammanställningen; skolans egna ser dem;
--   * flyttas dagen fram igen får vårdnadshavarna allt igen.
BEGIN;
-- A statement and how many rows it wrote, or its SQLSTATE.
CREATE FUNCTION pg_temp.o650_wrote(p_stmt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n bigint;
BEGIN
  EXECUTE p_stmt;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n::text;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $f$;
CREATE FUNCTION pg_temp.o650_notice(p_school uuid, p_to uuid, p_type text, p_meta jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.o650_wrote(format('INSERT INTO "Notifications" ("schoolId", "userId", type, meta) VALUES (%L, %L, %L, %L)',
                                   p_school, p_to, p_type, p_meta))
$f$;
DO $$
DECLARE
  a uuid; b uuid;
  subs jsonb := '{}'::jsonb;
  ids jsonb := '{}'::jsonb;
  who text;
  admin uuid; teacher uuid; g1 uuid; g2 uuid; g3 uuid; g4 uuid; p1 uuid; p2 uuid; p3 uuid; gb uuid; pb uuid;
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  -- Whom the function names, as "pupil:guardian" by the names used here.
  named text := $q$SELECT coalesce(string_agg(s.firstname || ':' || g.firstname, ' ' ORDER BY s.firstname, g.firstname), '')
                     FROM app.absence_notice_guardians(%L::uuid[]) n
                     JOIN (SELECT key AS firstname, value::uuid AS id FROM jsonb_each_text(%L::jsonb)) s ON s.id = n.student_id
                     JOIN (SELECT key AS firstname, value::uuid AS id FROM jsonb_each_text(%L::jsonb)) g ON g.id = n.guardian_id$q$;
  all_pupils uuid[];
  got text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 650 A', 'rls-650-a', now()) RETURNING id INTO a;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 650 B', 'rls-650-b', now()) RETURNING id INTO b;
  FOR who IN SELECT unnest(ARRAY['admin', 'teacher', 'g1', 'g2', 'g3', 'g4', 'p1', 'p2', 'p3', 'gb', 'pb']) LOOP
    subs := subs || jsonb_build_object(who, gen_random_uuid());
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (CASE WHEN who IN ('gb', 'pb') THEN b ELSE a END, 'rls-650-' || who || '@example.invalid', 'O', who,
            (CASE WHEN who = 'admin' THEN 'SCHOOL_ADMIN' WHEN who = 'teacher' THEN 'TEACHER'
                  WHEN who LIKE 'g%' THEN 'GUARDIAN' ELSE 'STUDENT' END)::"UserRole",
            (CASE who WHEN 'admin' THEN 'FULL' END)::"AdminProfile",
            (subs ->> who)::uuid, true, now());
    ids := ids || jsonb_build_object(who, (SELECT id FROM "Users" WHERE "authId" = (subs ->> who)::uuid));
  END LOOP;
  admin := ids ->> 'admin'; teacher := ids ->> 'teacher';
  g1 := ids ->> 'g1'; g2 := ids ->> 'g2'; g3 := ids ->> 'g3'; g4 := ids ->> 'g4';
  p1 := ids ->> 'p1'; p2 := ids ->> 'p2'; p3 := ids ->> 'p3'; gb := ids ->> 'gb'; pb := ids ->> 'pb';
  all_pupils := ARRAY[p1, p2, p3, pb];
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId")
  VALUES (a, g1, p1), (a, g1, p2), (a, g2, p2), (a, g3, p3), (a, g4, p1), (b, gb, pb);
  INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES (p1, a, today - 1), (p3, a, today + 1);
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, "consecutiveDays", "streakDays",
                                      "firstCrossedOn", "lastSeenOn")
  SELECT a, v.student, gen_random_uuid(), v.grp::"AbsenceWatchGroup", 'CONSECUTIVE', (enum_range(NULL::"AbsenceWatchBasis"))[1], 5, 5,
         today - 3, today - 1
    FROM (VALUES (p1, 'GUARDIAN'), (p2, 'GUARDIAN'), (p1, 'REKTOR')) AS v(student, grp);

  -- 1. Who is named, and to whom the question is answered.
  SET LOCAL ROLE app_authenticated;
  PERFORM pg_temp.ut_expect('650o expected to act as app_authenticated', current_user::text, 'app_authenticated');
  FOREACH who IN ARRAY ARRAY['teacher', 'admin'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    EXECUTE format(named, all_pupils, ids, ids) INTO got;
    PERFORM pg_temp.ut_expect('650o ' || who || ' is answered no guardian of a pupil of age, and none of another school', got, 'p2:g1 p2:g2 p3:g3');
  END LOOP;
  FOREACH who IN ARRAY ARRAY['g1', 'p2', 'gb'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    EXECUTE format(named, all_pupils, ids, ids) INTO got;
    PERFORM pg_temp.ut_expect('650o ' || who || ' is answered nothing', got, '');
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE format(named, all_pupils, ids, ids) INTO got;
  PERFORM pg_temp.ut_expect('650o no login is answered nothing', got, '');

  -- 2. PostgREST's role writes no such row, whatever the age: the answer says nothing of the day. Other rows are its as before.
  -- Asked BEFORE any notice is written here: plpgsql asks whether a role may run a function once a transaction, when it first
  -- builds the call, and a request of PostgREST's is a transaction of its own.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'teacher')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.ut_expect('650o expected to act as authenticated', current_user::text, 'authenticated');
  PERFORM pg_temp.ut_expect('650o PostgREST''s role: the same refusal for a pupil of age and one who is not',
    concat_ws('/', pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p1)),
                   pg_temp.o650_notice(a, g2, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p2))),
    '42501/42501');
  PERFORM pg_temp.ut_expect('650o ... while it writes another kind', pg_temp.o650_notice(a, g2, 'LESSON_CANCELLED', '{}'), '1');
  PERFORM pg_temp.ut_expect('650o ... and asks neither function',
    concat_ws('/', pg_temp.ut_try(format('SELECT * FROM app.absence_notice_guardians(%L::uuid[])', all_pupils)),
                   pg_temp.ut_try(format('SELECT app.absence_notice_is_withheld(%L, %L, ''{}'')', a, g1))),
    '42501/42501');
  SET LOCAL ROLE app_authenticated;

  -- A signed-in pupil or guardian of the API's role is refused the row whatever the age, so the refusal says nothing of the day either.
  FOREACH who IN ARRAY ARRAY['g1', 'p2'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('650o ' || who || ' is refused the row alike for a pupil of age and one who is not',
      concat_ws('/', pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p1)),
                     pg_temp.o650_notice(a, g2, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p2))),
      '42501/42501');
  END LOOP;

  -- 3. The notice, written by the one who reports.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'teacher')::text, true);
  PERFORM pg_temp.ut_expect('650o a guardian''s notice about a pupil of age is not written',
    pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p1)), '0');
  PERFORM pg_temp.ut_expect('650o ... nor to the guardian of that pupil alone',
    pg_temp.o650_notice(a, g4, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p1)), '0');
  PERFORM pg_temp.ut_expect('650o the same guardian''s notice about a pupil not of age is written',
    pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p2)), '1');
  PERFORM pg_temp.ut_expect('650o ... also with the id in capitals',
    pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', upper(p2::text))), '1');
  PERFORM pg_temp.ut_expect('650o a pupil of age from tomorrow is told of today',
    pg_temp.o650_notice(a, g3, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p3)), '1');
  PERFORM pg_temp.ut_expect('650o a row that names nobody is not written to one who has a pupil of age',
    pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', '{}'), '0');
  PERFORM pg_temp.ut_expect('650o ... nor one that names another''s pupil, or no id at all',
    concat_ws('/', pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p3)),
                   pg_temp.o650_notice(a, g1, 'ABSENCE_UNREPORTED', '{"studentId": "p2"}')),
    '0/0');
  PERFORM pg_temp.ut_expect('650o a row that names nobody is written to one who has no pupil of age',
    pg_temp.o650_notice(a, g2, 'ABSENCE_UNREPORTED', '{}'), '1');
  PERFORM pg_temp.ut_expect('650o another kind of notice about the pupil of age is written as ever',
    pg_temp.o650_notice(a, g1, 'LESSON_CANCELLED', jsonb_build_object('studentId', p1)), '1');

  -- 4. The absence watch.
  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('650o the guardian reads the finding of the pupil not of age alone',
    (SELECT string_agg(("studentId" = p2)::text, ' ') FROM "AbsenceWatchFindings"), 'true');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g4')::text, true);
  PERFORM pg_temp.ut_expect('650o the guardian of the pupil of age alone reads none',
    (SELECT count(*)::text FROM "AbsenceWatchFindings"), '0');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  PERFORM pg_temp.ut_expect('650o the school reads them all', (SELECT count(*)::text FROM "AbsenceWatchFindings"), '3');

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE $q$
    SELECT coalesce(string_agg(g.firstname || ' ' || d.open_n || ' ' || d.student_ids::text, '; ' ORDER BY g.firstname), '')
      FROM app.absence_watch_digest_plan($1, 'GUARDIAN', $2 - 7, $2 - 1, $2) d
      JOIN (SELECT key AS firstname, value::uuid AS id FROM jsonb_each_text($3)) g ON g.id = d.user_id$q$
    INTO got USING a, today, ids;
  PERFORM pg_temp.ut_expect('650o the guardians'' digest counts no pupil of age, and tells nobody who has no other',
    got, format('g1 1 {%s}; g2 1 {%s}', p2, p2));
  PERFORM pg_temp.ut_expect('650o the rektor''s digest counts the pupil of age as ever',
    (SELECT string_agg(open_n::text, ' ') FROM app.absence_watch_digest_plan(a, 'REKTOR', today - 7, today - 1, today)), '1');

  -- 5. The day moved forward again: all of it is the guardians' once more.
  UPDATE "PupilAdultDates" SET "adultFrom" = today + 1 WHERE "userId" = p1;
  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g4')::text, true);
  PERFORM pg_temp.ut_expect('650o before the day the guardian reads the finding', (SELECT count(*)::text FROM "AbsenceWatchFindings"), '1');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'teacher')::text, true);
  PERFORM pg_temp.ut_expect('650o ... and is written the notice',
    pg_temp.o650_notice(a, g4, 'ABSENCE_UNREPORTED', jsonb_build_object('studentId', p1)), '1');
  RESET ROLE;
  RAISE NOTICE 'ut 650o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;


-- ---------------------------------------------------------------------------
-- Section 660: what a guardian reads of a child's attendance, and the school's choice to show it (20270424090000). The owner plants, the roles ask.
--   * with no choice of the school's, or with it off, the function answers nothing; the choice is an administrator's who decides, and is stamped;
--   * the guardian of the child alone is answered: no other guardian, no pupil, no teacher, no administrator, no other school, no login;
--   * a pupil of age is answered nothing, earlier days too; one of age from tomorrow as ever;
--   * a mark is shown wherever it is; a lesson nobody marked only when it was the child's, has ended, had a teacher to mark it, and no other mark
--     on a held lesson covers its time; a cancelled lesson never;
--   * a report says whether it covers the lesson's time; nothing before the school's retention is read;
--   * a teaching group's unmarked lessons only from what proves the pupil was in it, and a class's lessons in a replaced subject only where
--     nothing near says the replacing group (9, whose checks are 661o);
--   * PostgREST's roles and the service role run neither function.
-- ---------------------------------------------------------------------------
BEGIN;
CREATE TEMP TABLE o660_lessons (label text, starts_at timestamptz) ON COMMIT DROP;
GRANT SELECT ON o660_lessons TO PUBLIC;
-- A lesson of 40 minutes, with its teacher when there is one.
CREATE FUNCTION pg_temp.o660_lesson(p_label text, p_school uuid, p_subject uuid, p_group uuid, p_teacher uuid, p_day date, p_starts timestamptz,
                                    p_status text DEFAULT 'SCHEDULED') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE
  made uuid;
BEGIN
  INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
  VALUES (p_school, p_subject, p_group, p_day, p_starts, p_starts + interval '40 minutes', p_status::"LessonStatus", now())
  RETURNING id INTO made;
  IF p_teacher IS NOT NULL THEN
    INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId") VALUES (p_school, made, p_teacher);
  END IF;
  INSERT INTO o660_lessons VALUES (p_label, p_starts);
  RETURN made;
END $f$;
-- What whoever is acting is answered, as "lesson:mark:cover" in the order it comes.
CREATE FUNCTION pg_temp.o660_seen(p_student uuid, p_from date, p_to date) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(concat_ws(':', coalesce(t.label, '?'), coalesce(f.status, '-'), coalesce(f.cover, '-')), ' ' ORDER BY f.starts_at, t.label), '')
    FROM app.guardian_child_attendance(p_student, p_from, p_to) f
    LEFT JOIN o660_lessons t ON t.starts_at = f.starts_at
$f$;
DO $$
DECLARE
  a uuid; b uuid; year uuid;
  subs jsonb := '{}'::jsonb;
  ids jsonb := '{}'::jsonb;
  who text;
  admin uuid; planner uuid; reader uuid; teacher uuid; away uuid; gone uuid; g1 uuid; g2 uuid; p1 uuid; p2 uuid; p3 uuid; gb uuid; pb uuid; admin_b uuid;
  ma uuid; sv uuid; a7 uuid; b7 uuid; t1 uuid; t2 uuid; t3 uuid;
  l uuid; moved uuid; target uuid; move uuid;
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  everything text;
  d int;
  quit uuid; guardian_says text[]; today_says text[]; rate_says text[];
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 660 A', 'rls-660-a', now()) RETURNING id INTO a;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 660 B', 'rls-660-b', now()) RETURNING id INTO b;
  FOR who IN SELECT unnest(ARRAY['admin', 'planner', 'reader', 'teacher', 'away', 'gone', 'g1', 'g2', 'p1', 'p2', 'p3', 'gb', 'pb', 'admin_b']) LOOP
    subs := subs || jsonb_build_object(who, gen_random_uuid());
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (CASE WHEN who IN ('gb', 'pb', 'admin_b') THEN b ELSE a END, 'rls-660-' || who || '@example.invalid', 'O', who,
            (CASE WHEN who IN ('admin', 'planner', 'reader', 'admin_b') THEN 'SCHOOL_ADMIN' WHEN who IN ('teacher', 'away', 'gone') THEN 'TEACHER'
                  WHEN who LIKE 'g_' THEN 'GUARDIAN' ELSE 'STUDENT' END)::"UserRole",
            (CASE who WHEN 'admin' THEN 'FULL' WHEN 'admin_b' THEN 'FULL' WHEN 'planner' THEN 'SCHEMALAGGARE' WHEN 'reader' THEN 'LASARE' END)::"AdminProfile",
            (subs ->> who)::uuid, true, now());
    ids := ids || jsonb_build_object(who, (SELECT id FROM "Users" WHERE "authId" = (subs ->> who)::uuid));
  END LOOP;
  admin := ids ->> 'admin'; planner := ids ->> 'planner'; reader := ids ->> 'reader'; teacher := ids ->> 'teacher';
  away := ids ->> 'away'; gone := ids ->> 'gone'; g1 := ids ->> 'g1'; g2 := ids ->> 'g2';
  p1 := ids ->> 'p1'; p2 := ids ->> 'p2'; p3 := ids ->> 'p3'; gb := ids ->> 'gb'; pb := ids ->> 'pb'; admin_b := ids ->> 'admin_b';
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (a, g1, p1), (a, g1, p2), (a, g1, p3), (a, g2, p2), (b, gb, pb);
  INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES (p2, a, today - 1), (p3, a, today + 1);

  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (a, 'o660', today - 600, today + 200, true, now()) RETURNING id INTO year;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (a, 'o660 matematik', 'O660MA', now()) RETURNING id INTO ma;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (a, 'o660 svenska', 'O660SV', now()) RETURNING id INTO sv;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES (a, year, 'o660 7A', 'CLASS', now()) RETURNING id INTO a7;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES (a, year, 'o660 7B', 'CLASS', now()) RETURNING id INTO b7;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES (a, year, 'o660 T1', 'TEACHING_GROUP', now()) RETURNING id INTO t1;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES (a, year, 'o660 T2', 'TEACHING_GROUP', now()) RETURNING id INTO t2;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "replacesSubjectId", "updatedAt")
  VALUES (a, year, 'o660 T3', 'TEACHING_GROUP', sv, now()) RETURNING id INTO t3;
  -- p1 was in 7B until fifteen days ago and is in 7A since. The history is the database's to write; its guard stands aside for this planting.
  ALTER TABLE "StudentEnrollments" DISABLE TRIGGER "StudentEnrollments_written_by_trigger";
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "validFrom", "validTo", "updatedAt")
  VALUES (a, p1, year, b7, today - 100, today - 15, now()), (a, p1, year, a7, today - 15, NULL, now()),
         (a, p2, year, a7, today - 100, NULL, now()), (a, p3, year, a7, today - 15, NULL, now());
  ALTER TABLE "StudentEnrollments" ENABLE TRIGGER "StudentEnrollments_written_by_trigger";
  -- T1 since thirty days ago; T2's rows were written again today, as a save of the group writes them; T3 long ago.
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt")
  VALUES (a, t1, p1, now() - interval '30 days'), (a, t2, p1, now()), (a, t3, p1, now() - interval '60 days');

  -- Every lesson has a time of its own: day and clock time in the school's zone.
  l := pg_temp.o660_lesson('ancient', a, ma, a7, teacher, today - 400, (today - 400 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'ABSENT', now()), (a, l, p2, 'ABSENT', now());
  PERFORM pg_temp.o660_lesson('t1early', a, ma, t1, teacher, today - 40, (today - 40 + time '07:00') AT TIME ZONE 'Europe/Stockholm');
  PERFORM pg_temp.o660_lesson('t2before', a, ma, t2, teacher, today - 37, (today - 37 + time '07:00') AT TIME ZONE 'Europe/Stockholm');
  l := pg_temp.o660_lesson('t2mark', a, ma, t2, teacher, today - 35, (today - 35 + time '07:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'PRESENT', now());
  PERFORM pg_temp.o660_lesson('t2after', a, ma, t2, teacher, today - 33, (today - 33 + time '07:00') AT TIME ZONE 'Europe/Stockholm');
  PERFORM pg_temp.o660_lesson('t1late', a, ma, t1, teacher, today - 25, (today - 25 + time '07:00') AT TIME ZONE 'Europe/Stockholm');
  PERFORM pg_temp.o660_lesson('old7b', a, ma, b7, teacher, today - 20, (today - 20 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  PERFORM pg_temp.o660_lesson('before7a', a, ma, a7, teacher, today - 20, (today - 20 + time '09:00') AT TIME ZONE 'Europe/Stockholm');
  PERFORM pg_temp.o660_lesson('new7b', a, ma, b7, teacher, today - 12, (today - 12 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  l := pg_temp.o660_lesson('absent', a, ma, a7, teacher, today - 10, (today - 10 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, note, "updatedAt") VALUES (a, l, p1, 'ABSENT', 'o660 secret', now()), (a, l, p3, 'ABSENT', NULL, now());
  -- A register opened and not filled in is no mark: the lesson is as unmarked as with no row, and another class's stays unseen.
  l := pg_temp.o660_lesson('unmarked', a, ma, a7, teacher, today - 9, (today - 9 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'UNKNOWN', now());
  l := pg_temp.o660_lesson('present', a, ma, a7, teacher, today - 8, (today - 8 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'PRESENT', now());
  PERFORM pg_temp.o660_lesson('cancelled', a, ma, a7, teacher, today - 7, (today - 7 + time '08:00') AT TIME ZONE 'Europe/Stockholm', 'CANCELLED');
  l := pg_temp.o660_lesson('cancmarked', a, ma, a7, teacher, today - 7, (today - 7 + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'CANCELLED');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'ABSENT', now());
  -- A mark on a cancelled lesson covers no time: the held lesson beside it is still unmarked.
  PERFORM pg_temp.o660_lesson('undercanc', a, ma, a7, teacher, today - 7, (today - 7 + time '09:20') AT TIME ZONE 'Europe/Stockholm');
  l := pg_temp.o660_lesson('other', a, ma, b7, teacher, today - 6, (today - 6 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'UNKNOWN', now());
  l := pg_temp.o660_lesson('visit', a, ma, b7, teacher, today - 6, (today - 6 + time '09:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'LATE', now());
  l := pg_temp.o660_lesson('named', a, ma, b7, teacher, today - 6, (today - 6 + time '10:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES (a, l, p1);
  PERFORM pg_temp.o660_lesson('noteacher', a, ma, a7, NULL, today - 5, (today - 5 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  PERFORM pg_temp.o660_lesson('away', a, ma, a7, away, today - 5, (today - 5 + time '09:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "updatedAt")
  VALUES (a, away, (today - 5 + time '00:00') AT TIME ZONE 'Europe/Stockholm', (today - 4 + time '00:00') AT TIME ZONE 'Europe/Stockholm', now());
  PERFORM pg_temp.o660_lesson('gone', a, ma, a7, gone, today - 5, (today - 5 + time '10:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "UserDeactivations" ("schoolId", "userId", "startsAt") VALUES (a, gone, (today - 6 + time '00:00') AT TIME ZONE 'Europe/Stockholm');
  moved := pg_temp.o660_lesson('moved', a, ma, a7, teacher, today - 5, (today - 5 + time '11:00') AT TIME ZONE 'Europe/Stockholm');
  target := pg_temp.o660_lesson('target', a, ma, b7, teacher, today - 5, (today - 5 + time '11:10') AT TIME ZONE 'Europe/Stockholm');
  -- Moved for that one time, as the programme does it: the move, and the arrival's row on the lesson moved to.
  INSERT INTO "LessonPupilMoves" ("schoolId", "studentId", "fromLessonId", "toLessonId") VALUES (a, p1, moved, target) RETURNING id INTO move;
  INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "moveId") VALUES (a, target, p1, move);
  PERFORM pg_temp.o660_lesson('overlap', a, ma, a7, teacher, today - 4, (today - 4 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  l := pg_temp.o660_lesson('taken', a, ma, b7, teacher, today - 4, (today - 4 + time '08:30') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'PRESENT', now());
  -- A lesson that is marked as held covers its time as a scheduled one does.
  PERFORM pg_temp.o660_lesson('underdone', a, ma, a7, teacher, today - 4, (today - 4 + time '10:00') AT TIME ZONE 'Europe/Stockholm');
  l := pg_temp.o660_lesson('done', a, ma, b7, teacher, today - 4, (today - 4 + time '10:20') AT TIME ZONE 'Europe/Stockholm', 'COMPLETED');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p1, 'PRESENT', now());
  PERFORM pg_temp.o660_lesson('sv-class', a, sv, a7, teacher, today - 3, (today - 3 + time '08:00') AT TIME ZONE 'Europe/Stockholm');
  PERFORM pg_temp.o660_lesson('sv-group', a, sv, t3, teacher, today - 3, (today - 3 + time '09:00') AT TIME ZONE 'Europe/Stockholm');
  l := pg_temp.o660_lesson('sv-joint', a, sv, a7, teacher, today - 3, (today - 3 + time '10:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (a, l, t3);
  PERFORM pg_temp.o660_lesson('sofar', a, ma, a7, teacher, today, now() - interval '2 hours');
  PERFORM pg_temp.o660_lesson('later', a, ma, a7, teacher, today, now() + interval '1 hour');
  -- A report for the whole day, one with times that meet the lesson, and one with times that do not.
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES (a, p1, g1, today - 9);
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, "startTime", "endTime", "grantedLeave")
  VALUES (a, p1, admin, today - 10, '08:30', '09:00', true), (a, p1, g1, today - 8, '12:00', '13:00', false);

  everything := 'ancient:ABSENT:- t2mark:PRESENT:- t2after:-:- t1late:-:- old7b:-:- absent:ABSENT:LEAVE unmarked:-:REPORTED present:PRESENT:- undercanc:-:- '
             || 'visit:LATE:- named:-:- target:-:- taken:PRESENT:- done:PRESENT:- sv-group:-:- sv-joint:-:- sofar:-:-';

  -- 1. No choice yet: nothing, and the guardian's window says so.
  SET LOCAL ROLE app_authenticated;
  PERFORM pg_temp.ut_expect('660o expected to act as app_authenticated', current_user::text, 'app_authenticated');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('660o with no row the school shows nothing', (SELECT shares::text || '/' || coalesce(kept_from::text, '-') FROM app.guardian_attendance_window()), 'false/-');
  PERFORM pg_temp.ut_expect('660o ... and the read is empty', pg_temp.o660_seen(p1, today - 500, today), '');

  -- 2. The choice: an administrator who decides writes it, and it is stamped with who did.
  FOREACH who IN ARRAY ARRAY['planner', 'reader', 'teacher', 'g1', 'p1', 'admin_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('660o ' || who || ' writes no choice for the school',
      pg_temp.ut_try(format('INSERT INTO "GuardianAttendanceSettings" ("schoolId", shares, "updatedAt") VALUES (%L, true, now())', a)), '42501');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  INSERT INTO "GuardianAttendanceSettings" ("schoolId", shares, "updatedById", "updatedAt") VALUES (a, false, planner, now() - interval '1 year');
  PERFORM pg_temp.ut_expect('660o the row names who wrote it, whatever it was sent with',
    (SELECT concat_ws('/', ("updatedById" = admin)::text, ("updatedAt" > now() - interval '1 minute')::text) FROM "GuardianAttendanceSettings" WHERE "schoolId" = a), 'true/true');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('660o off, the read is empty', pg_temp.o660_seen(p1, today - 500, today), '');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  UPDATE "GuardianAttendanceSettings" SET shares = true, "updatedById" = planner WHERE "schoolId" = a;
  UPDATE "GuardianAttendanceSettings" SET "updatedById" = planner WHERE "schoolId" = a;
  PERFORM pg_temp.ut_expect('660o nor may who switched it be rewritten', (SELECT (shares AND "updatedById" = admin)::text FROM "GuardianAttendanceSettings" WHERE "schoolId" = a), 'true');
  FOREACH who IN ARRAY ARRAY['planner', 'reader'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('660o ' || who || ' reads the choice', (SELECT shares::text FROM "GuardianAttendanceSettings" WHERE "schoolId" = a), 'true');
    PERFORM pg_temp.ut_expect('660o ... and does not switch it',
      pg_temp.ut_try(format('UPDATE "GuardianAttendanceSettings" SET shares = false WHERE "schoolId" = %L', a)), '42501');
  END LOOP;
  FOREACH who IN ARRAY ARRAY['teacher', 'g1', 'p1', 'admin_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('660o ' || who || ' reads no choice of the school''s', (SELECT count(*)::text FROM "GuardianAttendanceSettings" WHERE "schoolId" = a), '0');
  END LOOP;

  -- 3. On: the child's lessons, and no others.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('660o the guardian of the child reads the child''s lessons', pg_temp.o660_seen(p1, today - 500, today), everything);
  PERFORM pg_temp.ut_expect('660o ... between the days asked', pg_temp.o660_seen(p1, today - 10, today - 9), 'absent:ABSENT:LEAVE unmarked:-:REPORTED');
  PERFORM pg_temp.ut_expect('660o a pupil of age is answered nothing, the days before the day too', pg_temp.o660_seen(p2, today - 500, today), '');
  PERFORM pg_temp.ut_expect('660o a pupil of age from tomorrow is answered as ever',
    (pg_temp.o660_seen(p3, today - 10, today - 9) = 'absent:ABSENT:- unmarked:-:-')::text, 'true');
  FOREACH who IN ARRAY ARRAY['g2', 'p1', 'teacher', 'admin', 'gb', 'pb'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('660o ' || who || ' is answered nothing about the child', pg_temp.o660_seen(p1, today - 500, today), '');
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('660o no login is answered nothing', pg_temp.o660_seen(p1, today - 500, today), '');
  PERFORM pg_temp.ut_expect('660o ... and has no window', (SELECT count(*)::text FROM app.guardian_attendance_window()), '0');

  -- 4. The retention the school decided, the shortest it has ever had: nothing before it.
  RESET ROLE;
  ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped";
  INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, reference, "decidedById", "decidedAt")
  VALUES (a, 'ATTENDANCE', 'PURGE_AFTER', 12, 'o660', admin, now() - interval '2 days'),
         (a, 'ATTENDANCE', 'PURGE_AFTER', 24, 'o660', admin, now() - interval '1 day');
  ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped";
  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('660o the window starts where the retention does',
    (SELECT kept_from::text FROM app.guardian_attendance_window()), (today - interval '12 months')::date::text);
  PERFORM pg_temp.ut_expect('660o ... and nothing older is read', pg_temp.o660_seen(p1, today - 500, today), replace(everything, 'ancient:ABSENT:- ', ''));

  -- 5. Switched off again: nothing, at once.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  UPDATE "GuardianAttendanceSettings" SET shares = false WHERE "schoolId" = a;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  PERFORM pg_temp.ut_expect('660o switched off, the read is empty', pg_temp.o660_seen(p1, today - 500, today), '');

  -- 6. PostgREST's roles and the service role run neither function, and only the service role reads the table.
  FOREACH who IN ARRAY ARRAY['authenticated', 'anon', 'service_role'] LOOP
    RESET ROLE;
    EXECUTE format('SET LOCAL ROLE %I', who);
    PERFORM pg_temp.ut_expect('660o ' || who || ' runs neither function',
      concat_ws('/', pg_temp.ut_try(format('SELECT * FROM app.guardian_child_attendance(%L, %L, %L)', p1, today - 1, today)),
                     pg_temp.ut_try('SELECT * FROM app.guardian_attendance_window()')),
      '42501/42501');
    PERFORM pg_temp.ut_expect('660o ' || who || ' on the table',
      concat_ws('/', pg_temp.ut_try('SELECT 1 FROM "GuardianAttendanceSettings"'),
                     pg_temp.ut_try('UPDATE "GuardianAttendanceSettings" SET shares = true')),
      CASE who WHEN 'service_role' THEN 'ok/42501' ELSE '42501/42501' END);
  END LOOP;
  RESET ROLE;

  -- 7. The one who switched it removed: the choice stands, with nobody's name.
  UPDATE "GuardianAttendanceSettings" SET shares = true WHERE "schoolId" = a;
  UPDATE "GuardianAttendanceSettings" SET "updatedById" = NULL WHERE "schoolId" = a;
  PERFORM pg_temp.ut_expect('660o the key''s SET NULL holds', (SELECT concat_ws('/', shares::text, ("updatedById" IS NULL)::text) FROM "GuardianAttendanceSettings" WHERE "schoolId" = a), 'true/true');

  -- 8. The same week beside the staff's two lists: I dag (app.lessons_without_attendance) and Rapporteringsgrad (app.reporting_lessons). Those two ask
  --    about a lesson, the guardian's read about one pupil, and every lesson they differ on is named here with its reason. Added to the week above: a
  --    vikarie in for the teacher, a register saved without the pupil, and a teacher who has left the school since.
  PERFORM set_config('request.jwt.claims', '', true);
  l := pg_temp.o660_lesson('vikarie', a, ma, a7, NULL, today - 5, (today - 5 + time '13:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES (a, l, teacher, 'SUBSTITUTE');
  l := pg_temp.o660_lesson('partly', a, ma, a7, teacher, today - 8, (today - 8 + time '10:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (a, l, p3, 'PRESENT', now());
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (a, 'rls-660-quit@example.invalid', 'O', 'quit', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO quit;
  PERFORM pg_temp.o660_lesson('teacherleft', a, ma, a7, quit, today - 8, (today - 8 + time '11:00') AT TIME ZONE 'Europe/Stockholm');
  INSERT INTO "UserDeactivations" ("schoolId", "userId", "startsAt") VALUES (a, quit, (today - 7 + time '00:00') AT TIME ZONE 'Europe/Stockholm');
  -- Both as the programme leaves a person who has left, with the periods dated back: the trigger that would open one today stands aside.
  ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivations_are_kept";
  UPDATE "Users" SET "isActive" = false WHERE id IN (quit, gone);
  ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivations_are_kept";

  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'g1')::text, true);
  SELECT array_agg(t.label) INTO guardian_says
    FROM app.guardian_child_attendance(p1, today - 9, today - 3) f JOIN o660_lessons t ON t.starts_at = f.starts_at
   WHERE f.status IS NULL;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin')::text, true);
  SELECT array_agg(t.label) INTO today_says
    FROM generate_series(9, 3, -1) AS back(n)
   CROSS JOIN LATERAL app.lessons_without_attendance(today - back.n) x
    JOIN "CalendarLessons" c ON c.id = x.lesson_id
    JOIN o660_lessons t ON t.starts_at = c."startsAt";
  RESET ROLE;
  SELECT array_agg(DISTINCT t.label) INTO rate_says
    FROM app.reporting_lessons(a, today - 9, today - 3, now()) x JOIN o660_lessons t ON t.starts_at = x.starts_at
   WHERE NOT x.reported;

  PERFORM pg_temp.ut_expect('660o I dag and Rapporteringsgrad name the same lessons',
    (SELECT string_agg(v, ' ' ORDER BY v COLLATE "C") FROM unnest(today_says) v),
    (SELECT string_agg(v, ' ' ORDER BY v COLLATE "C") FROM unnest(rate_says) v));
  -- A vikarie's lesson is unreported to all. A teacher away with nobody in ('away'), a lesson with no teacher and a cancelled one are unreported to none.
  PERFORM pg_temp.ut_expect('660o unreported to the guardian and to the staff',
    (SELECT string_agg(v, ' ' ORDER BY v COLLATE "C") FROM (SELECT unnest(guardian_says) INTERSECT SELECT unnest(today_says)) s(v)),
    'named sv-group sv-joint target undercanc unmarked vikarie');
  -- The guardian's alone. 'partly': a register was saved and the pupil is not in it, so the lesson is reported and the pupil is not. 'teacherleft': the
  -- staff's lists ask who is to report and drop a teacher who is inactive today, the guardian's read asks whether a teacher was there then.
  PERFORM pg_temp.ut_expect('660o unreported to the guardian alone',
    (SELECT string_agg(v, ' ' ORDER BY v COLLATE "C") FROM (SELECT unnest(guardian_says) EXCEPT SELECT unnest(today_says)) s(v)),
    'partly teacherleft');
  -- The staff's alone, each a lesson other pupils were to be on. 'moved': the pupil was moved off it for the day (and is on 'target'). 'overlap',
  -- 'underdone': the pupil was marked on another lesson at that time. 'sv-class': the pupil reads the subject in the replacing group instead.
  PERFORM pg_temp.ut_expect('660o unreported to the staff alone',
    (SELECT string_agg(v, ' ' ORDER BY v COLLATE "C") FROM (SELECT unnest(today_says) EXCEPT SELECT unnest(guardian_says)) s(v)),
    'moved overlap sv-class underdone');
  RAISE NOTICE 'ut 660o: % checks', current_setting('ut.checks');
END $$;
-- 9, as 661o. Which lessons are the pupil's, one rule at a time: each case a pupil with a class of their own, in a school of its own.
CREATE FUNCTION pg_temp.o660_group(p_school uuid, p_year uuid, p_name text, p_kind text, p_replaces uuid DEFAULT NULL, p_half uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "replacesSubjectId", "halfOfId", "updatedAt")
  VALUES (p_school, p_year, p_name, p_kind::"StudentGroupKind", p_replaces, p_half, now()) RETURNING id
$f$;
CREATE FUNCTION pg_temp.o660_at(p_back int, p_clock time) RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date - p_back + p_clock) AT TIME ZONE 'Europe/Stockholm'
$f$;
-- A lesson p_back days ago at p_clock, its class or group and any extra one; marked PRESENT for p_marked, naming p_named.
CREATE FUNCTION pg_temp.o660_case(p_label text, p_school uuid, p_subject uuid, p_teacher uuid, p_group uuid, p_back int, p_clock time,
                                  p_marked uuid DEFAULT NULL, p_extra uuid DEFAULT NULL, p_named uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  made uuid;
BEGIN
  made := pg_temp.o660_lesson(p_label, p_school, p_subject, p_group, p_teacher, (now() AT TIME ZONE 'Europe/Stockholm')::date - p_back, pg_temp.o660_at(p_back, p_clock));
  IF p_extra IS NOT NULL THEN
    INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES (p_school, made, p_extra);
  END IF;
  IF p_named IS NOT NULL THEN
    INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES (p_school, made, p_named);
  END IF;
  IF p_marked IS NOT NULL THEN
    INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES (p_school, made, p_marked, 'PRESENT', now());
  END IF;
END $f$;
DO $$
DECLARE
  c uuid; year uuid; ma uuid; sv uuid; teacher uuid; resting uuid; guardian uuid; made uuid; ongoing timestamptz := now() - interval '10 minutes';
  gsub uuid := gen_random_uuid();
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  who text;
  pupils jsonb := '{}'::jsonb;
  classes jsonb := '{}'::jsonb;
  p uuid; k uuid; other uuid; x uuid; y uuid; z uuid; r uuid; h uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 660 C', 'rls-660-c', now()) RETURNING id INTO c;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES (c, 'o660c', today - 200, today + 100, true, now()) RETURNING id INTO year;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (c, 'o660 matematik', 'O660MA', now()) RETURNING id INTO ma;
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (c, 'o660 svenska', 'O660SV', now()) RETURNING id INTO sv;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (c, 'rls-660c-teacher@example.invalid', 'O', 'teacher', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO teacher;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (c, 'rls-660c-resting@example.invalid', 'O', 'resting', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id INTO resting;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
  VALUES (c, 'rls-660c-guardian@example.invalid', 'O', 'guardian', 'GUARDIAN', gsub, true, now()) RETURNING id INTO guardian;
  -- One pupil and one class for each case. The class history is the database's to write; its guard stands aside for this planting.
  ALTER TABLE "StudentEnrollments" DISABLE TRIGGER "StudentEnrollments_written_by_trigger";
  FOREACH who IN ARRAY ARRAY['joint', 'named', 'shared', 'proof', 'left', 'extra', 'change', 'away', 'joins', 'leaves', 'half', 'withdrawn', 'ongoing', 'gone', 'onward', 'beside'] LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (c, 'rls-660c-' || who || '@example.invalid', 'O', who, 'STUDENT', gen_random_uuid(), true, now()) RETURNING id INTO p;
    k := pg_temp.o660_group(c, year, 'o660c ' || who, 'CLASS');
    pupils := pupils || jsonb_build_object(who, p);
    classes := classes || jsonb_build_object(who, k);
    INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (c, guardian, p);
    -- A half of a class takes only pupils whose home the class is; the history that writes is replaced by the planted one.
    IF who = 'half' THEN
      UPDATE "Users" SET "studentGroupId" = k WHERE id = p;
      DELETE FROM "StudentEnrollments" WHERE "studentId" = p;
    END IF;
    INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "validFrom", "validTo", "updatedAt")
    VALUES (c, p, year, k, today - 100, CASE WHEN who = 'change' THEN today - 15 END, now());
  END LOOP;

  -- A lesson of the class's with a teaching group beside it, marked before the pupil joined the group.
  p := pupils ->> 'joint'; k := classes ->> 'joint';
  x := pg_temp.o660_group(c, year, 'o660c joint-f', 'TEACHING_GROUP');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES (c, x, p, now() - interval '5 days');
  PERFORM pg_temp.o660_case('a-joint', c, ma, teacher, k, 30, '16:00', p, x);
  PERFORM pg_temp.o660_case('a-old', c, ma, teacher, x, 20, '16:00');
  PERFORM pg_temp.o660_case('a-new', c, ma, teacher, x, 3, '16:00');

  -- A visit to a teaching group for a day, the pupil named on it, before they joined.
  p := pupils ->> 'named';
  x := pg_temp.o660_group(c, year, 'o660c named-f', 'TEACHING_GROUP');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES (c, x, p, now() - interval '5 days');
  PERFORM pg_temp.o660_case('b-visit', c, ma, teacher, x, 30, '16:10', p, NULL, p);
  PERFORM pg_temp.o660_case('b-old', c, ma, teacher, x, 20, '16:10');
  PERFORM pg_temp.o660_case('b-new', c, ma, teacher, x, 3, '16:10');

  -- Two teaching groups on one lesson: a mark there proves neither of the one the pupil has been in long nor of the one they joined.
  p := pupils ->> 'shared';
  x := pg_temp.o660_group(c, year, 'o660c shared-x', 'TEACHING_GROUP');
  y := pg_temp.o660_group(c, year, 'o660c shared-y', 'TEACHING_GROUP');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt")
  VALUES (c, x, p, now() - interval '50 days'), (c, y, p, now() - interval '5 days');
  PERFORM pg_temp.o660_case('c-x', c, ma, teacher, x, 40, '16:20');
  PERFORM pg_temp.o660_case('c-shared', c, ma, teacher, x, 30, '16:20', p, y);
  PERFORM pg_temp.o660_case('c-y', c, ma, teacher, y, 20, '16:20');

  -- A mark in the group itself reaches back before the member row's day.
  p := pupils ->> 'proof';
  x := pg_temp.o660_group(c, year, 'o660c proof-f', 'TEACHING_GROUP');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES (c, x, p, now() - interval '5 days');
  PERFORM pg_temp.o660_case('d-before', c, ma, teacher, x, 40, '16:30');
  PERFORM pg_temp.o660_case('d-mark', c, ma, teacher, x, 30, '16:30', p);
  PERFORM pg_temp.o660_case('d-after', c, ma, teacher, x, 20, '16:30');

  -- A group the pupil has left: from the first proof to the last, a lesson of another class's with the group beside it too.
  p := pupils ->> 'left';
  x := pg_temp.o660_group(c, year, 'o660c left-f', 'TEACHING_GROUP');
  other := pg_temp.o660_group(c, year, 'o660c left-other', 'CLASS');
  PERFORM pg_temp.o660_case('e-before', c, ma, teacher, x, 70, '16:40');
  PERFORM pg_temp.o660_case('e-first', c, ma, teacher, x, 60, '16:40', p);
  PERFORM pg_temp.o660_case('e-mid', c, ma, teacher, x, 45, '16:40');
  PERFORM pg_temp.o660_case('e-joint', c, ma, teacher, other, 44, '16:40', NULL, x);
  PERFORM pg_temp.o660_case('e-last', c, ma, teacher, x, 30, '16:40', p);
  PERFORM pg_temp.o660_case('e-sameday', c, ma, teacher, x, 30, '17:40');
  PERFORM pg_temp.o660_case('e-after', c, ma, teacher, x, 20, '16:40');

  -- An extra group puts the pupil on another class's lesson: their class, and their teaching group.
  p := pupils ->> 'extra'; k := classes ->> 'extra';
  x := pg_temp.o660_group(c, year, 'o660c extra-f', 'TEACHING_GROUP');
  other := pg_temp.o660_group(c, year, 'o660c extra-other', 'CLASS');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES (c, x, p, now() - interval '50 days');
  PERFORM pg_temp.o660_case('f-class', c, ma, teacher, other, 10, '16:50', NULL, k);
  PERFORM pg_temp.o660_case('f-group', c, ma, teacher, other, 9, '16:50', NULL, x);
  PERFORM pg_temp.o660_case('f-none', c, ma, teacher, other, 8, '16:50');

  -- The day of a change of class is the new class's.
  p := pupils ->> 'change'; k := classes ->> 'change';
  other := pg_temp.o660_group(c, year, 'o660c change-new', 'CLASS');
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "validFrom", "updatedAt")
  VALUES (c, p, year, other, today - 15, now());
  PERFORM pg_temp.o660_case('g-old-before', c, ma, teacher, k, 16, '18:00');
  PERFORM pg_temp.o660_case('g-new-before', c, ma, teacher, other, 16, '18:10');
  PERFORM pg_temp.o660_case('g-old-day', c, ma, teacher, k, 15, '18:20');
  PERFORM pg_temp.o660_case('g-new-day', c, ma, teacher, other, 15, '18:30');

  -- Deactivated for three weeks and back.
  p := pupils ->> 'away'; k := classes ->> 'away';
  INSERT INTO "UserDeactivations" ("schoolId", "userId", "startsAt", "endsAt") VALUES (c, p, pg_temp.o660_at(40, '00:00'), pg_temp.o660_at(20, '00:00'));
  PERFORM pg_temp.o660_case('h-before', c, ma, teacher, k, 50, '17:00');
  PERFORM pg_temp.o660_case('h-away', c, ma, teacher, k, 30, '17:00');
  PERFORM pg_temp.o660_case('h-after', c, ma, teacher, k, 10, '17:00');

  -- Joined a replacing group, whose rows were written twenty days ago.
  p := pupils ->> 'joins'; k := classes ->> 'joins';
  r := pg_temp.o660_group(c, year, 'o660c joins-sva', 'TEACHING_GROUP', sv);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES (c, r, p, now() - interval '20 days');
  PERFORM pg_temp.o660_case('i-c1', c, sv, teacher, k, 50, '17:10', p);
  PERFORM pg_temp.o660_case('i-c2', c, sv, teacher, k, 40, '17:10');
  PERFORM pg_temp.o660_case('i-c3', c, sv, teacher, k, 30, '17:10', p);
  PERFORM pg_temp.o660_case('i-c4', c, sv, teacher, k, 25, '17:10');
  PERFORM pg_temp.o660_case('i-c5', c, sv, teacher, k, 10, '17:10');
  PERFORM pg_temp.o660_case('i-named', c, sv, teacher, k, 9, '17:10', NULL, NULL, p);
  PERFORM pg_temp.o660_case('i-group', c, sv, teacher, r, 8, '17:10');
  PERFORM pg_temp.o660_case('i-joint', c, sv, teacher, k, 7, '17:10', NULL, r);
  PERFORM pg_temp.o660_case('i-ma', c, ma, teacher, k, 6, '17:10');
  -- A mark on a lesson of the class's since they joined changes nothing: today's membership holds for every day from its row's.
  PERFORM pg_temp.o660_case('i-c6', c, sv, teacher, k, 15, '17:10', p);
  PERFORM pg_temp.o660_case('i-c7', c, sv, teacher, k, 12, '17:10');

  -- Left a replacing group: its marks are its proof, the class's marks since are the class's.
  p := pupils ->> 'leaves'; k := classes ->> 'leaves';
  r := pg_temp.o660_group(c, year, 'o660c leaves-sva', 'TEACHING_GROUP', sv);
  PERFORM pg_temp.o660_case('j-r1', c, sv, teacher, r, 60, '17:20', p);
  PERFORM pg_temp.o660_case('j-c0', c, sv, teacher, k, 55, '17:20');
  PERFORM pg_temp.o660_case('j-rmid', c, sv, teacher, r, 50, '17:20');
  PERFORM pg_temp.o660_case('j-k0', c, sv, teacher, k, 46, '17:20', p);
  PERFORM pg_temp.o660_case('j-r2', c, sv, teacher, r, 45, '17:20', p);
  -- The day of a proof counts, at another time than the proof's own lesson.
  PERFORM pg_temp.o660_case('j-same', c, sv, teacher, k, 45, '15:00');
  PERFORM pg_temp.o660_case('j-joint', c, sv, teacher, k, 42, '17:20', NULL, r);
  PERFORM pg_temp.o660_case('j-c1', c, sv, teacher, k, 40, '17:20');
  PERFORM pg_temp.o660_case('j-c2', c, sv, teacher, k, 35, '17:20', p);
  PERFORM pg_temp.o660_case('j-c3', c, sv, teacher, k, 30, '17:20');
  PERFORM pg_temp.o660_case('j-c4', c, sv, teacher, k, 25, '17:20', p);
  PERFORM pg_temp.o660_case('j-c5', c, sv, teacher, k, 10, '17:20');

  -- A mark in a half of the class is the class's.
  p := pupils ->> 'half'; k := classes ->> 'half';
  h := pg_temp.o660_group(c, year, 'o660c half-1', 'TEACHING_GROUP', NULL, k);
  r := pg_temp.o660_group(c, year, 'o660c half-sva', 'TEACHING_GROUP', sv);
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt")
  VALUES (c, h, p, now() - interval '100 days'), (c, r, p, now() - interval '20 days');
  PERFORM pg_temp.o660_case('k-early', c, sv, teacher, k, 50, '17:30');
  PERFORM pg_temp.o660_case('k-half', c, sv, teacher, h, 40, '17:30', p);
  PERFORM pg_temp.o660_case('k-late', c, sv, teacher, k, 30, '17:30');

  -- A teacher's absence that was withdrawn hides nothing.
  k := classes ->> 'withdrawn';
  INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", status, "withdrawnAt", "updatedAt")
  VALUES (c, resting, pg_temp.o660_at(11, '00:00'), pg_temp.o660_at(9, '00:00'), 'WITHDRAWN', now(), now());
  PERFORM pg_temp.o660_case('l-lesson', c, ma, resting, k, 10, '17:50');

  -- A lesson that has started and not ended is not yet unreported.
  k := classes ->> 'ongoing';
  PERFORM pg_temp.o660_case('m-done', c, ma, teacher, k, 5, '17:55');
  made := pg_temp.o660_lesson('m-now', c, ma, k, teacher, today, ongoing);
  -- A group they have left shared a lesson now and then with one that was never theirs: the shared mark proves neither.
  p := pupils ->> 'gone';
  x := pg_temp.o660_group(c, year, 'o660c gone-left', 'TEACHING_GROUP');
  y := pg_temp.o660_group(c, year, 'o660c gone-never', 'TEACHING_GROUP');
  PERFORM pg_temp.o660_case('n-both1', c, ma, teacher, x, 40, '14:00', p, y);
  PERFORM pg_temp.o660_case('n-never', c, ma, teacher, y, 35, '14:00');
  PERFORM pg_temp.o660_case('n-left', c, ma, teacher, x, 33, '14:00');
  PERFORM pg_temp.o660_case('n-both2', c, ma, teacher, x, 30, '14:00', p, y);

  -- Moved from one group to the other, which share a lesson: the shared mark does not take the new group back to before they joined it.
  p := pupils ->> 'onward';
  x := pg_temp.o660_group(c, year, 'o660c onward-old', 'TEACHING_GROUP');
  y := pg_temp.o660_group(c, year, 'o660c onward-new', 'TEACHING_GROUP');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES (c, y, p, now() - interval '5 days');
  PERFORM pg_temp.o660_case('o-old', c, ma, teacher, x, 50, '14:10', p);
  PERFORM pg_temp.o660_case('o-both', c, ma, teacher, x, 40, '14:10', p, y);
  PERFORM pg_temp.o660_case('o-gap', c, ma, teacher, y, 30, '14:10');
  PERFORM pg_temp.o660_case('o-new', c, ma, teacher, y, 3, '14:10');

  -- The other side of it: in one group, with no lesson of the other's of their own (a visit by name is not one), a shared mark still reaches
  -- back for theirs; and a class beside a group is no teaching group.
  p := pupils ->> 'beside';
  x := pg_temp.o660_group(c, year, 'o660c beside-other', 'TEACHING_GROUP');
  y := pg_temp.o660_group(c, year, 'o660c beside-own', 'TEACHING_GROUP');
  z := pg_temp.o660_group(c, year, 'o660c beside-left', 'TEACHING_GROUP');
  other := pg_temp.o660_group(c, year, 'o660c beside-class', 'CLASS');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId", "createdAt") VALUES (c, y, p, now() - interval '5 days');
  PERFORM pg_temp.o660_case('p-c1', c, ma, teacher, other, 60, '14:20', p, z);
  PERFORM pg_temp.o660_case('p-z', c, ma, teacher, z, 57, '14:20');
  PERFORM pg_temp.o660_case('p-c2', c, ma, teacher, other, 55, '14:20', p, z);
  PERFORM pg_temp.o660_case('p-visit', c, ma, teacher, x, 45, '14:20', p, NULL, p);
  PERFORM pg_temp.o660_case('p-both1', c, ma, teacher, y, 40, '14:20', p, x);
  PERFORM pg_temp.o660_case('p-both2', c, ma, teacher, x, 38, '14:20', p, y);
  PERFORM pg_temp.o660_case('p-other', c, ma, teacher, x, 35, '14:20');
  PERFORM pg_temp.o660_case('p-own', c, ma, teacher, y, 30, '14:20');
  ALTER TABLE "StudentEnrollments" ENABLE TRIGGER "StudentEnrollments_written_by_trigger";

  INSERT INTO "GuardianAttendanceSettings" ("schoolId", shares, "updatedAt") VALUES (c, true, now());
  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gsub)::text, true);
  FOR who, x IN
    SELECT v.who, (pupils ->> v.who)::uuid FROM (VALUES ('joint'), ('named'), ('shared'), ('proof'), ('left'), ('extra'), ('change'), ('away'),
                                                        ('joins'), ('leaves'), ('half'), ('withdrawn'), ('ongoing'), ('gone'), ('onward'), ('beside')) AS v(who)
  LOOP
    PERFORM pg_temp.ut_expect('661o rule ' || who, pg_temp.o660_seen(x, today - 100, today), CASE who
      WHEN 'joint' THEN 'a-joint:PRESENT:- a-new:-:-'
      WHEN 'named' THEN 'b-visit:PRESENT:- b-new:-:-'
      WHEN 'shared' THEN 'c-x:-:- c-shared:PRESENT:-'
      WHEN 'proof' THEN 'd-mark:PRESENT:- d-after:-:-'
      WHEN 'left' THEN 'e-first:PRESENT:- e-mid:-:- e-joint:-:- e-last:PRESENT:- e-sameday:-:-'
      WHEN 'extra' THEN 'f-class:-:- f-group:-:-'
      WHEN 'change' THEN 'g-old-before:-:- g-new-day:-:-'
      WHEN 'away' THEN 'h-before:-:- h-after:-:-'
      WHEN 'joins' THEN 'i-c1:PRESENT:- i-c2:-:- i-c3:PRESENT:- i-c6:PRESENT:- i-named:-:- i-group:-:- i-joint:-:- i-ma:-:-'
      WHEN 'leaves' THEN 'j-r1:PRESENT:- j-rmid:-:- j-k0:PRESENT:- j-r2:PRESENT:- j-joint:-:- j-c2:PRESENT:- j-c3:-:- j-c4:PRESENT:- j-c5:-:-'
      WHEN 'half' THEN 'k-early:-:- k-half:PRESENT:-'
      WHEN 'withdrawn' THEN 'l-lesson:-:-'
      WHEN 'ongoing' THEN 'm-done:-:-'
      WHEN 'gone' THEN 'n-both1:PRESENT:- n-both2:PRESENT:-'
      WHEN 'onward' THEN 'o-old:PRESENT:- o-both:PRESENT:- o-new:-:-'
      WHEN 'beside' THEN 'p-c1:PRESENT:- p-z:-:- p-c2:PRESENT:- p-visit:PRESENT:- p-both1:PRESENT:- p-both2:PRESENT:- p-own:-:-'
    END);
  END LOOP;
  RESET ROLE;
  RAISE NOTICE 'ut 661o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 680o ----------------------------------------------------------------------
-- Ett köat besked om frånvaro (20270426090000): vad leveransen får veta strax före utskicket. En egen skola planteras som ägaren,
-- sammanställningarna skrivs av jobbets dörr och frågan ställs som API:ts roll utan inloggning, som leveransen gör. Allt rullas
-- tillbaka.
--
--   p1  blir myndig mitt i provet   vårdnadshavare g1 (också p2:s) och g4 (bara p1:s)
--   p2  inget datum, omyndig        vårdnadshavare g1 och g2
--
--   * vårdnadshavarens sammanställning säger i notisen vilka barn den bygger på, och svaret till leveransen säger det inte;
--   * så länge ingen är myndig hålls inget inne;
--   * därefter hålls inne: det som bara bygger på p1, oanmäld frånvaro om p1 också när kopplingen är borta, och en notis som inte
--     säger vem den gäller till den som har ett myndigt barn; en sammanställning som bygger på både p1 och p2 hålls också inne;
--   * en elev som pseudonymiseras eller raderas försvinner ur det notiserna säger att de bygger på; en annan ändring rör inget.
BEGIN;
DO $$
DECLARE
  a uuid; b uuid;
  who text;
  ids jsonb := '{}'::jsonb;
  admin uuid; g1 uuid; g2 uuid; g4 uuid; p1 uuid; p2 uuid;
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  asked uuid[];
  got text;
  -- The notices held back among those asked about, by the name each was given (meta.tag, or type and recipient).
  held text := $q$SELECT coalesce(string_agg(t.name, ' ' ORDER BY t.name), '')
                    FROM app.outbound_withheld_absence_notices(%L::uuid, %L::uuid[]) h
                    JOIN pg_temp.o680_names t ON t.id = h.notification_id$q$;
  -- Whose digest names which children, by the recipient: '-' where the notice names none at all.
  named text := $q$SELECT string_agg(u."lastName" || ':' || CASE WHEN n.meta ? 'pupilIds' THEN '[' || coalesce(
                     (SELECT string_agg(coalesce(s."lastName", 'borttagen'), ',' ORDER BY s."lastName") FROM jsonb_array_elements_text(n.meta -> 'pupilIds') x(id)
                        LEFT JOIN "Users" s ON s.id = x.id::uuid), '') || ']' ELSE '-' END, ' ' ORDER BY u."lastName")
                     FROM "Notifications" n JOIN "Users" u ON u.id = n."userId"
                    WHERE n."schoolId" = %L::uuid AND n.type = 'ABSENCE_WATCH_DIGEST' AND NOT n.meta ? 'tag'$q$;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  CREATE TEMP TABLE o680_names (id uuid, name text) ON COMMIT DROP;
  GRANT SELECT ON o680_names TO app_authenticated;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 680 A', 'rls-680-a', now()) RETURNING id INTO a;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 680 B', 'rls-680-b', now()) RETURNING id INTO b;
  FOR who IN SELECT unnest(ARRAY['admin', 'g1', 'g2', 'g4', 'p1', 'p2']) LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (a, 'rls-680-' || who || '@example.invalid', 'O', who,
            (CASE WHEN who = 'admin' THEN 'SCHOOL_ADMIN' WHEN who LIKE 'g%' THEN 'GUARDIAN' ELSE 'STUDENT' END)::"UserRole",
            (CASE who WHEN 'admin' THEN 'FULL' END)::"AdminProfile", gen_random_uuid(), true, now());
    ids := ids || jsonb_build_object(who, (SELECT id FROM "Users" WHERE email = 'rls-680-' || who || '@example.invalid'));
  END LOOP;
  admin := ids ->> 'admin'; g1 := ids ->> 'g1'; g2 := ids ->> 'g2'; g4 := ids ->> 'g4'; p1 := ids ->> 'p1'; p2 := ids ->> 'p2';
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (a, g1, p1), (a, g1, p2), (a, g2, p2), (a, g4, p1);
  INSERT INTO "AbsenceWatchSettings" ("schoolId", enabled) VALUES (a, true);
  INSERT INTO "AbsenceWatchFindings" ("schoolId", "studentId", "limitId", "recipientGroup", kind, basis, "consecutiveDays", "streakDays",
                                      "firstCrossedOn", "lastSeenOn")
  SELECT a, v.student, gen_random_uuid(), v.grp::"AbsenceWatchGroup", 'CONSECUTIVE', (enum_range(NULL::"AbsenceWatchBasis"))[1], 5, 5,
         today - 3, today - 1
    FROM (VALUES (p1, 'GUARDIAN'), (p2, 'GUARDIAN'), (p1, 'REKTOR')) AS v(student, grp);

  -- 1. The guardians' digest says which children it rests on; what the job is answered does not, and no other group's notice does.
  SELECT coalesce(string_agg((d.meta ? 'pupilIds')::text, ' '), '') INTO got
    FROM app.absence_watch_digest(a, 'GUARDIAN', today - 7, today - 1, today) d;
  PERFORM pg_temp.ut_expect('680o the job is answered no pupil ids', got, 'false false false');
  PERFORM count(*) FROM app.absence_watch_digest(a, 'REKTOR', today - 7, today - 1, today);
  EXECUTE format(named, a) INTO got;
  PERFORM pg_temp.ut_expect('680o each guardian''s notice names their own children in it, the rektor''s none', got, 'admin:- g1:[p1,p2] g2:[p2] g4:[p1]');
  INSERT INTO o680_names SELECT n.id, 'digest-' || u."lastName" FROM "Notifications" n JOIN "Users" u ON u.id = n."userId" WHERE n."schoolId" = a;

  -- Unreported absences, and notices written before the file: no id in them.
  WITH written AS (
    INSERT INTO "Notifications" ("schoolId", "userId", type, meta)
    VALUES (a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('tag', 'g1-om-p1', 'studentId', p1)),
           (a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('tag', 'g1-om-p2', 'studentId', p2)),
           (a, g4, 'ABSENCE_UNREPORTED', jsonb_build_object('tag', 'g4-om-p1', 'studentId', p1)),
           (a, g1, 'ABSENCE_UNREPORTED', jsonb_build_object('tag', 'g1-utan-namn')),
           (a, g2, 'ABSENCE_UNREPORTED', jsonb_build_object('tag', 'g2-utan-namn')),
           (a, g1, 'ABSENCE_WATCH_DIGEST', jsonb_build_object('tag', 'g1-gammal', 'group', 'GUARDIAN')),
           (a, g2, 'ABSENCE_WATCH_DIGEST', jsonb_build_object('tag', 'g2-gammal', 'group', 'GUARDIAN')),
           (a, g1, 'LESSON_CANCELLED', jsonb_build_object('tag', 'g1-lektion', 'studentId', p1))
    RETURNING id, meta
  )
  INSERT INTO o680_names SELECT id, meta ->> 'tag' FROM written;
  SELECT array_agg(id) INTO asked FROM o680_names;
  PERFORM pg_temp.ut_expect('680o every notice planted was written', cardinality(asked)::text, '12');

  -- 2. Nobody is of age: nothing is held back.
  SET LOCAL ROLE app_authenticated;
  PERFORM pg_temp.ut_expect('680o expected to act as app_authenticated', current_user::text, 'app_authenticated');
  EXECUTE format(held, a, asked) INTO got;
  PERFORM pg_temp.ut_expect('680o nobody of age, nothing held back', got, '');

  -- 3. p1 comes of age today, after everything was written.
  RESET ROLE;
  INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES (p1, a, today);
  SET LOCAL ROLE app_authenticated;
  EXECUTE format(held, a, asked) INTO got;
  PERFORM pg_temp.ut_expect('680o what names the pupil of age or counts it, and what cannot be told apart, is held back',
    got, 'digest-g1 digest-g4 g1-gammal g1-om-p1 g1-utan-namn g4-om-p1');
  EXECUTE format(held, b, asked) INTO got;
  PERFORM pg_temp.ut_expect('680o asked about in another school, none', got, '');

  -- 4. The link goes: the row still names the pupil.
  RESET ROLE;
  DELETE FROM "GuardianStudents" WHERE "guardianId" = g4;
  SET LOCAL ROLE app_authenticated;
  EXECUTE format(held, a, ARRAY(SELECT id FROM o680_names WHERE name = 'g4-om-p1')) INTO got;
  PERFORM pg_temp.ut_expect('680o a former guardian is sent nothing either', got, 'g4-om-p1');
  RESET ROLE;

  -- 5. A pupil is pseudonymised: they leave what the notices say they rest on. Another change of a person touches nothing.
  UPDATE "Users" SET "firstName" = 'Q', "updatedAt" = now() WHERE id = p2;
  EXECUTE format(named, a) INTO got;
  PERFORM pg_temp.ut_expect('680o a change of a name leaves what is named', got, 'admin:- g1:[p1,p2] g2:[p2] g4:[p1]');
  UPDATE "Users" SET "pseudonymisedAt" = now(), "isActive" = false, "updatedAt" = now() WHERE id = p2;
  EXECUTE format(named, a) INTO got;
  PERFORM pg_temp.ut_expect('680o a pseudonymised pupil is named by no notice', got, 'admin:- g1:[p1] g2:[] g4:[p1]');

  -- 6. A pupil is deleted: the same.
  DELETE FROM "Users" WHERE id = p1;
  EXECUTE format(named, a) INTO got;
  PERFORM pg_temp.ut_expect('680o a deleted pupil is named by no notice', got, 'admin:- g1:[] g2:[] g4:[]');

  -- 7. Two pupils in one statement, as a removal of several people and a batch of the gallring do.
  WITH two AS (
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    SELECT a, 'rls-680-' || v.n || '@example.invalid', 'O', v.n, 'STUDENT', gen_random_uuid(), true, now() FROM (VALUES ('p3'), ('p4'), ('p5'), ('p6')) v(n)
    RETURNING id, "lastName" AS n
  )
  UPDATE "Notifications" nt SET meta = jsonb_set(nt.meta, '{pupilIds}',
           (SELECT jsonb_agg(two.id ORDER BY two.n) FROM two WHERE two.n = ANY (CASE WHEN nt."userId" = g1 THEN ARRAY['p3', 'p4'] ELSE ARRAY['p5', 'p6'] END)))
   WHERE nt."schoolId" = a AND nt.type = 'ABSENCE_WATCH_DIGEST' AND NOT nt.meta ? 'tag' AND nt."userId" IN (g1, g2);
  DELETE FROM "Users" WHERE "schoolId" = a AND "lastName" IN ('p3', 'p4');
  UPDATE "Users" SET "pseudonymisedAt" = now(), "isActive" = false, "updatedAt" = now() WHERE "schoolId" = a AND "lastName" IN ('p5', 'p6');
  EXECUTE format(named, a) INTO got;
  PERFORM pg_temp.ut_expect('680o two pupils in one statement both leave what is named', got, 'admin:- g1:[] g2:[] g4:[]');
  RAISE NOTICE 'ut 680o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 700o ----------------------------------------------------------------------
-- En anmälan och en ansökan utan anmälare (20270430090000): vad bara en skrivning utan inloggad person når. Row security keeps
-- the API's role out of it, so it is asked as the owner, in a school of its own that is rolled back.
--
--   * a report and a request without a filer are refused (23502), and so is emptying a report's reporter by hand; a request's
--     requester is fixed (LV409);
--   * no report ends before it starts, neither a new one nor a written one, and the check is validated: emptying the reporter is
--     an UPDATE the check is tried on, so no such row can stand in the way of a removal;
--   * the removal of who filed empties the field, on a decided, a referred and a stopped request too;
--   * another trigger writes no report without a reporter and changes no request's requester;
--   * a request left without a requester is not withdrawn by a write that names no person: NULL IS DISTINCT FROM NULL is false,
--     and the gate must refuse all the same (LV418).
BEGIN;
DO $$
DECLARE
  s uuid;
  g uuid;
  p uuid;
  rep uuid;
  req uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 700', 'rls-700', now()) RETURNING id INTO s;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt")
  VALUES (s, 'rls-700-g@example.invalid', 'O', 'G', 'GUARDIAN', gen_random_uuid(), now()) RETURNING id INTO g;
  INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "updatedAt")
  VALUES (s, 'rls-700-p@example.invalid', 'O', 'P', 'STUDENT', gen_random_uuid(), now()) RETURNING id INTO p;
  INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES (s, p, g, current_date + 10) RETURNING id INTO rep;
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
  VALUES (s, p, g, current_date + 20, current_date + 21, '700o') RETURNING id INTO req;

  PERFORM pg_temp.ut_expect('700o a report without a reporter', pg_temp.ut_try(format(
    'INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES (%L, %L, NULL, current_date + 11)', s, p)), '23502');
  PERFORM pg_temp.ut_expect('700o a request without a requester', pg_temp.ut_try(format(
    'INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason) VALUES (%L, %L, NULL, current_date + 22, current_date + 22, ''700o'')', s, p)), '23502');
  PERFORM pg_temp.ut_expect('700o emptying a report''s reporter by hand', pg_temp.ut_try(format(
    'UPDATE "AbsenceReports" SET "reportedById" = NULL WHERE id = %L', rep)), '23502');
  PERFORM pg_temp.ut_expect('700o emptying a request''s requester by hand', pg_temp.ut_try(format(
    'UPDATE "LeaveRequests" SET "requestedById" = NULL WHERE id = %L', req)), 'LV409');

  PERFORM pg_temp.ut_expect('700o the check on a report''s times is validated',
    (SELECT convalidated::text FROM pg_constraint
      WHERE conrelid = '"AbsenceReports"'::regclass AND conname = 'AbsenceReports_ends_after_it_starts'), 'true');
  PERFORM pg_temp.ut_expect('700o a new report that ends before it starts', pg_temp.ut_try(format(
    'INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date, "startTime", "endTime") VALUES (%L, %L, %L, current_date + 13, ''10:00'', ''09:00'')', s, p, g)), '23514 AbsenceReports_ends_after_it_starts');
  PERFORM pg_temp.ut_expect('700o a written report made to end before it starts', pg_temp.ut_try(format(
    'UPDATE "AbsenceReports" SET "startTime" = ''10:00'', "endTime" = ''09:00'' WHERE id = %L', rep)), '23514 AbsenceReports_ends_after_it_starts');

  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason, status, "decidedAt")
  VALUES (s, p, g, current_date + 30, current_date + 30, '700o', 'REJECTED', now());
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason, "referredAt")
  VALUES (s, p, g, current_date + 32, current_date + 32, '700o', now());
  INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason, status, "consentRequired")
  VALUES (s, p, g, current_date + 34, current_date + 34, '700o', 'GUARDIAN_DECLINED', true);

  DELETE FROM "Users" WHERE id = g;
  PERFORM pg_temp.ut_expect('700o the removal empties a decided, a referred and a stopped request, each left as it stood',
    (SELECT string_agg(concat_ws(' ', status::text, ("referredAt" IS NOT NULL)::text, ("requestedById" IS NULL)::text), ', ' ORDER BY "startDate")
       FROM "LeaveRequests" WHERE "studentId" = p AND "startDate" >= current_date + 30),
    'REJECTED false true, PENDING true true, GUARDIAN_DECLINED false true');
  PERFORM pg_temp.ut_expect('700o the removal empties both',
    (SELECT concat_ws(' ', (SELECT "reportedById" IS NULL FROM "AbsenceReports" WHERE id = rep),
                           (SELECT "requestedById" IS NULL FROM "LeaveRequests" WHERE id = req))), 't t');
  PERFORM pg_temp.ut_expect('700o a write that names no person does not withdraw it', pg_temp.ut_try(format(
    'UPDATE "LeaveRequests" SET status = ''WITHDRAWN'', "decidedAt" = now() WHERE id = %L', req)), 'LV418');

  -- What no trigger does today, asked through one made here (rolled back): the exceptions are for an emptying UPDATE alone.
  PERFORM pg_temp.ut_expect('700o emptying a reporter that is empty already is no change', pg_temp.ut_try(format(
    'UPDATE "AbsenceReports" SET "reportedById" = NULL WHERE id = %L', rep)), 'ok');
  CREATE TEMP TABLE e700o_nest (what text);
  EXECUTE format($f$
    CREATE FUNCTION pg_temp.e700o_nested() RETURNS trigger LANGUAGE plpgsql AS $t$
    BEGIN
      IF NEW.what = 'insert' THEN
        INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES (%L, %L, NULL, current_date + 12);
      ELSE
        UPDATE "LeaveRequests" SET "requestedById" = %L WHERE id = %L;
      END IF;
      RETURN NEW;
    END $t$ $f$, s, p, p, req);
  CREATE TRIGGER e700o_nested AFTER INSERT ON e700o_nest FOR EACH ROW EXECUTE FUNCTION pg_temp.e700o_nested();
  PERFORM pg_temp.ut_expect('700o another trigger writes no report without a reporter',
    pg_temp.ut_try('INSERT INTO e700o_nest VALUES (''insert'')'), '23502');
  PERFORM pg_temp.ut_expect('700o another trigger does not change a request''s requester',
    pg_temp.ut_try('INSERT INTO e700o_nest VALUES (''swap'')'), 'LV409');
  RAISE NOTICE 'ut 700o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 710o ----------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- Section 710: the school's telephone and e-mail (20270501090000). The owner plants, the roles ask.
--   * everybody signed in at the school reads them, and nobody of another school or without a login;
--   * an administrator with Drift writes them, every other administrator and every other role nothing; nobody removes the row;
--   * the row says who changed it and when, whatever it was sent with, and keeps the contact when that person is removed;
--   * the database holds the gateway's rule for a number and an address;
--   * PostgREST's roles reach nothing, and the service role reads alone.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  a uuid; b uuid; c uuid;
  subs jsonb := '{}'::jsonb;
  ids jsonb := '{}'::jsonb;
  who text;
  bad text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 710 A', 'rls-710-a', now()) RETURNING id INTO a;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 710 B', 'rls-710-b', now()) RETURNING id INTO b;
  FOR who IN SELECT unnest(ARRAY['full', 'rektor', 'planner', 'office', 'reader', 'teacher', 'pupil', 'guardian', 'left', 'admin_b', 'pupil_b']) LOOP
    subs := subs || jsonb_build_object(who, gen_random_uuid());
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (CASE WHEN who LIKE '%\_b' THEN b ELSE a END, 'rls-710-' || who || '@example.invalid', 'O', who,
            (CASE who WHEN 'teacher' THEN 'TEACHER' WHEN 'pupil' THEN 'STUDENT' WHEN 'pupil_b' THEN 'STUDENT' WHEN 'left' THEN 'STUDENT'
                      WHEN 'guardian' THEN 'GUARDIAN' ELSE 'SCHOOL_ADMIN' END)::"UserRole",
            (CASE who WHEN 'full' THEN 'FULL' WHEN 'admin_b' THEN 'FULL' WHEN 'rektor' THEN 'REKTOR' WHEN 'planner' THEN 'SCHEMALAGGARE'
                      WHEN 'office' THEN 'EXPEDITION' WHEN 'reader' THEN 'LASARE' END)::"AdminProfile",
            (subs ->> who)::uuid, true, now());
    ids := ids || jsonb_build_object(who, (SELECT id FROM "Users" WHERE "authId" = (subs ->> who)::uuid));
  END LOOP;
  UPDATE "Users" SET "isActive" = false WHERE id = (ids ->> 'left')::uuid;

  SET LOCAL ROLE app_authenticated;
  PERFORM pg_temp.ut_expect('710o expected to act as app_authenticated', current_user::text, 'app_authenticated');

  -- 1. Who writes the first row.
  FOREACH who IN ARRAY ARRAY['reader', 'teacher', 'pupil', 'guardian', 'left', 'admin_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('710o ' || who || ' fills in nothing for the school',
      pg_temp.ut_try(format('INSERT INTO "SchoolContacts" ("schoolId", phone) VALUES (%L, ''010-710 00 00'')', a)), '42501');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'office')::text, true);
  INSERT INTO "SchoolContacts" ("schoolId", "absencePhone", phone, email, "updatedById", "createdAt", "updatedAt")
  VALUES (a, '010-710 00 01', '+46 (0)10 710 00 00', 'skolan@example.com', (ids ->> 'full')::uuid, now() - interval '1 year', now() - interval '1 year');
  PERFORM pg_temp.ut_expect('710o the office fills it in, and the row names who did and when, whatever it was sent with',
    (SELECT concat_ws('/', ("updatedById" = (ids ->> 'office')::uuid)::text, ("updatedAt" = now())::text, ("createdAt" = now())::text) FROM "SchoolContacts" WHERE "schoolId" = a), 'true/true/true');
  PERFORM pg_temp.ut_expect('710o a school has one row',
    pg_temp.ut_try(format('INSERT INTO "SchoolContacts" ("schoolId") VALUES (%L)', a)), '23505 SchoolContacts_pkey');

  -- 2. Who reads it: everybody at the school.
  FOREACH who IN ARRAY ARRAY['full', 'rektor', 'planner', 'office', 'reader', 'teacher', 'pupil', 'guardian'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('710o ' || who || ' reads how the school is reached',
      (SELECT concat_ws(' | ', "absencePhone", phone, email) FROM "SchoolContacts"), '010-710 00 01 | +46 (0)10 710 00 00 | skolan@example.com');
  END LOOP;
  FOREACH who IN ARRAY ARRAY['left', 'admin_b', 'pupil_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('710o ' || who || ' reads nothing of it', (SELECT count(*)::text FROM "SchoolContacts"), '0');
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('710o no login reads nothing', (SELECT count(*)::text FROM "SchoolContacts"), '0');

  -- 3. Who changes it: the profiles with Drift. A change that is none leaves who and when.
  FOREACH who IN ARRAY ARRAY['full', 'rektor', 'planner', 'office'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    UPDATE "SchoolContacts" SET phone = '010-710 00 ' || (20 + length(who)) WHERE "schoolId" = a;
    PERFORM pg_temp.ut_expect('710o ' || who || ' changes it, in their name',
      (SELECT concat_ws('/', phone, ("updatedById" = (ids ->> who)::uuid)::text) FROM "SchoolContacts" WHERE "schoolId" = a), '010-710 00 ' || (20 + length(who)) || '/true');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'full')::text, true);
  UPDATE "SchoolContacts" SET phone = phone, "updatedById" = (ids ->> 'full')::uuid, "updatedAt" = now() + interval '1 year' WHERE "schoolId" = a;
  PERFORM pg_temp.ut_expect('710o a save that changes nothing rewrites neither who nor when',
    (SELECT concat_ws('/', ("updatedById" = (ids ->> 'office')::uuid)::text, ("updatedAt" = now())::text) FROM "SchoolContacts" WHERE "schoolId" = a), 'true/true');
  UPDATE "SchoolContacts" SET "updatedById" = NULL, "createdAt" = '1999-01-01', "updatedAt" = '1999-01-01' WHERE "schoolId" = a;
  PERFORM pg_temp.ut_expect('710o nor does one that says it was nobody, long ago',
    (SELECT concat_ws('/', ("updatedById" = (ids ->> 'office')::uuid)::text, ("createdAt" = now())::text, ("updatedAt" = now())::text) FROM "SchoolContacts" WHERE "schoolId" = a), 'true/true/true');
  FOREACH bad IN ARRAY ARRAY['absencePhone', 'phone', 'email'] LOOP
    who := CASE bad WHEN 'phone' THEN 'rektor' ELSE 'full' END;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    EXECUTE format('UPDATE "SchoolContacts" SET %I = %L, "createdAt" = ''1999-01-01'' WHERE "schoolId" = %L', bad, CASE bad WHEN 'email' THEN 'ny@example.com' ELSE '010-710 11 11' END, a);
    PERFORM pg_temp.ut_expect('710o a change of ' || bad || ' alone is in the name of who made it',
      (SELECT concat_ws('/', ("updatedById" = (ids ->> who)::uuid)::text, ("createdAt" = now())::text) FROM "SchoolContacts" WHERE "schoolId" = a), 'true/true');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'reader')::text, true);
  PERFORM pg_temp.ut_expect('710o the reader changes nothing',
    pg_temp.ut_try(format('UPDATE "SchoolContacts" SET phone = NULL WHERE "schoolId" = %L', a)), '42501');
  FOREACH who IN ARRAY ARRAY['teacher', 'pupil', 'guardian', 'left', 'admin_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('710o ' || who || '''s change meets no row',
      pg_temp.ut_try(format('DO $x$ BEGIN UPDATE "SchoolContacts" SET phone = NULL WHERE "schoolId" = %L; IF FOUND THEN RAISE EXCEPTION ''changed''; END IF; END $x$', a)), 'ok');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'full')::text, true);
  PERFORM pg_temp.ut_expect('710o nor does anybody move it to another school',
    pg_temp.ut_try(format('UPDATE "SchoolContacts" SET "schoolId" = %L WHERE "schoolId" = %L', b, a)), '42501');
  PERFORM pg_temp.ut_expect('710o nor remove it', pg_temp.ut_try(format('DELETE FROM "SchoolContacts" WHERE "schoolId" = %L', a)), '42501');

  -- 4. What a number and an address are. Every field may be empty.
  FOREACH bad IN ARRAY ARRAY['', ' ', '1234', ' 010-710 00 00', '010-710 00 00 ', '(----)', '010-710 00 00 ankn 5', '010' || chr(10) || '7100000', repeat('1', 31)] LOOP
    PERFORM pg_temp.ut_expect(format('710o no number: %L', bad),
      pg_temp.ut_try(format('UPDATE "SchoolContacts" SET phone = %L WHERE "schoolId" = %L', bad, a)), '23514 SchoolContacts_phone_is_a_number');
    PERFORM pg_temp.ut_expect(format('710o no number for absence: %L', bad),
      pg_temp.ut_try(format('UPDATE "SchoolContacts" SET "absencePhone" = %L WHERE "schoolId" = %L', bad, a)), '23514 SchoolContacts_absencePhone_is_a_number');
  END LOOP;
  FOREACH bad IN ARRAY ARRAY['', 'skolan', 'skolan@example', '@example.com', 'a b@example.com', 'a@b@example.com', repeat('a', 243) || '@example.com'] LOOP
    PERFORM pg_temp.ut_expect(format('710o no address: %L', left(bad, 20)),
      pg_temp.ut_try(format('UPDATE "SchoolContacts" SET email = %L WHERE "schoolId" = %L', bad, a)), '23514 SchoolContacts_email_is_an_address');
  END LOOP;
  PERFORM pg_temp.ut_expect('710o the shortest, the longest and the empty',
    concat_ws('/', pg_temp.ut_try(format('UPDATE "SchoolContacts" SET phone = ''11313'' WHERE "schoolId" = %L', a)),
                   pg_temp.ut_try(format('UPDATE "SchoolContacts" SET phone = %L WHERE "schoolId" = %L', repeat('1', 30), a)),
                   pg_temp.ut_try(format('UPDATE "SchoolContacts" SET email = %L WHERE "schoolId" = %L', repeat('a', 242) || '@example.com', a)),
                   pg_temp.ut_try(format('UPDATE "SchoolContacts" SET phone = NULL, "absencePhone" = NULL, email = NULL WHERE "schoolId" = %L', a))), 'ok/ok/ok/ok');

  -- 5. PostgREST's roles reach nothing; the service role reads alone.
  FOREACH who IN ARRAY ARRAY['authenticated', 'anon', 'service_role'] LOOP
    RESET ROLE;
    EXECUTE format('SET LOCAL ROLE %I', who);
    PERFORM pg_temp.ut_expect('710o ' || who || ' on the table',
      concat_ws('/', pg_temp.ut_try('SELECT 1 FROM "SchoolContacts"'), pg_temp.ut_try('UPDATE "SchoolContacts" SET phone = NULL'),
                     pg_temp.ut_try(format('INSERT INTO "SchoolContacts" ("schoolId") VALUES (%L)', b)), pg_temp.ut_try('DELETE FROM "SchoolContacts"')),
      CASE who WHEN 'service_role' THEN 'ok/42501/42501/42501' ELSE '42501/42501/42501/42501' END);
  END LOOP;

  -- 6. Whoever changed it is removed: the contact stands, with nobody's name and its day.
  RESET ROLE;
  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'office')::text, true);
  UPDATE "SchoolContacts" SET phone = '010-710 00 99' WHERE "schoolId" = a;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM "Users" WHERE id = (ids ->> 'office')::uuid;
  PERFORM pg_temp.ut_expect('710o the contact outlives who wrote it',
    (SELECT concat_ws('/', phone, ("updatedById" IS NULL)::text, ("updatedAt" = now())::text) FROM "SchoolContacts" WHERE "schoolId" = a), '010-710 00 99/true/true');
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 710 C', 'rls-710-c', now()) RETURNING id INTO c;
  INSERT INTO "SchoolContacts" ("schoolId", phone) VALUES (c, '010-710 00 03');
  DELETE FROM "Schools" WHERE id = c;
  PERFORM pg_temp.ut_expect('710o and goes with its school', (SELECT count(*)::text FROM "SchoolContacts" WHERE "schoolId" = c), '0');

  RAISE NOTICE 'ut 710o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 730o ----------------------------------------------------------------------
-- En raderad eller pseudonymiserad elevs namn lämnar vårdnadshavarens notiser (20270503090000): meta.children, i alla slags
-- notiser. En egen skola planteras som ägaren och allt rullas tillbaka.
--
--   * en ändring av ett namn rör inget: notisen säger vad som sades;
--   * en elev som pseudonymiseras eller raderas lämnar varje notis som namnger hen, post och allt, och de andra barnens poster
--     står kvar i sin ordning; flera elever i samma sats tas alla;
--   * en notis utan children, eller med något annat än en lista där, rörs inte;
--   * funktionen får ingen kalla på.
BEGIN;
DO $$
DECLARE
  a uuid;
  who text;
  ids jsonb := '{}'::jsonb;
  g1 uuid; g2 uuid; p1 uuid; p2 uuid; p3 uuid; p4 uuid;
  got text;
  -- Each planted notice with the names it says: '-' where it has no children, the value where that is no list.
  said text := $q$SELECT string_agg((n.meta ->> 'tag') || ':' || CASE jsonb_typeof(n.meta -> 'children')
                     WHEN 'array' THEN '[' || coalesce((SELECT string_agg(c.entry ->> 'name', ',' ORDER BY c.at)
                                                          FROM jsonb_array_elements(n.meta -> 'children') WITH ORDINALITY AS c(entry, at)), '') || ']'
                     ELSE coalesce(n.meta ->> 'children', '-') END, ' ' ORDER BY n.meta ->> 'tag')
                   FROM "Notifications" n WHERE n."schoolId" = %L::uuid$q$;
BEGIN
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 730 A', 'rls-730-a', now()) RETURNING id INTO a;
  FOR who IN SELECT unnest(ARRAY['g1', 'g2', 'p1', 'p2', 'p3', 'p4']) LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
    VALUES (a, 'rls-730-' || who || '@example.invalid', 'O', who, (CASE WHEN who LIKE 'g%' THEN 'GUARDIAN' ELSE 'STUDENT' END)::"UserRole",
            gen_random_uuid(), true, now());
    ids := ids || jsonb_build_object(who, (SELECT id FROM "Users" WHERE email = 'rls-730-' || who || '@example.invalid'));
  END LOOP;
  g1 := ids ->> 'g1'; g2 := ids ->> 'g2'; p1 := ids ->> 'p1'; p2 := ids ->> 'p2'; p3 := ids ->> 'p3'; p4 := ids ->> 'p4';
  INSERT INTO "Notifications" ("schoolId", "userId", type, meta) VALUES
    (a, g1, 'LESSON_CANCELLED', jsonb_build_object('tag', 'a-lektion', 'children', jsonb_build_array(
       jsonb_build_object('id', p1, 'name', 'Ett'), jsonb_build_object('id', p2, 'name', 'Tva'), jsonb_build_object('id', p3, 'name', 'Tre')))),
    (a, g1, 'SCHEDULE_CHANGED', jsonb_build_object('tag', 'b-vecka', 'children', jsonb_build_array(jsonb_build_object('id', p2, 'name', 'Tva')))),
    (a, g2, 'CANCELLATION_DIGEST', jsonb_build_object('tag', 'c-avbokning', 'children', jsonb_build_array(
       jsonb_build_object('id', p4, 'name', 'Fyra'), jsonb_build_object('id', p3, 'name', 'Tre')))),
    (a, g1, 'LESSON_CANCELLED', jsonb_build_object('tag', 'd-utan')),
    (a, g1, 'LESSON_CANCELLED', jsonb_build_object('tag', 'e-annat', 'children', 'ingen lista'));

  EXECUTE format(said, a) INTO got;
  PERFORM pg_temp.ut_expect('730o what is planted', got, 'a-lektion:[Ett,Tva,Tre] b-vecka:[Tva] c-avbokning:[Fyra,Tre] d-utan:- e-annat:ingen lista');

  UPDATE "Users" SET "firstName" = 'Q', "updatedAt" = now() WHERE id = p2;
  EXECUTE format(said, a) INTO got;
  PERFORM pg_temp.ut_expect('730o a change of a name leaves what is said', got, 'a-lektion:[Ett,Tva,Tre] b-vecka:[Tva] c-avbokning:[Fyra,Tre] d-utan:- e-annat:ingen lista');

  UPDATE "Users" SET "pseudonymisedAt" = now(), "isActive" = false, "updatedAt" = now() WHERE id = p2;
  EXECUTE format(said, a) INTO got;
  PERFORM pg_temp.ut_expect('730o a pseudonymised pupil leaves every notice', got, 'a-lektion:[Ett,Tre] b-vecka:[] c-avbokning:[Fyra,Tre] d-utan:- e-annat:ingen lista');
  PERFORM pg_temp.ut_expect('730o and the id with the name',
    (SELECT count(*)::text FROM "Notifications" n WHERE n."schoolId" = a AND n.meta::text LIKE '%' || p2 || '%'), '0');

  DELETE FROM "Users" WHERE id = p1;
  EXECUTE format(said, a) INTO got;
  PERFORM pg_temp.ut_expect('730o a deleted pupil leaves every notice', got, 'a-lektion:[Tre] b-vecka:[] c-avbokning:[Fyra,Tre] d-utan:- e-annat:ingen lista');

  DELETE FROM "Users" WHERE id IN (p3, p4);
  EXECUTE format(said, a) INTO got;
  PERFORM pg_temp.ut_expect('730o two pupils in one statement both leave', got, 'a-lektion:[] b-vecka:[] c-avbokning:[] d-utan:- e-annat:ingen lista');

  PERFORM pg_temp.ut_expect('730o the function is nobody''s to call',
    (SELECT coalesce(string_agg(r.rolname, ',' ORDER BY r.rolname), '-') FROM pg_roles r
      WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'app_authenticated')
        AND has_function_privilege(r.rolname, 'app.notices_forget_pupils()', 'EXECUTE')), '-');
  RAISE NOTICE 'ut 730o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 750o ----------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- Section 750: the pupils of the year that is activated get a new Person version (20270507090000). The owner plants and writes.
--   * the pupils placed in the year get one when its flag goes up, all in one statement;
--   * a pupil of the year that was active, and a pupil whose row in the year is closed, get none;
--   * a change of a year's dates gives no pupil one;
--   * the year that stops being given out raises its pupils, whether the statement that takes the flag away sees it or not.
-- ---------------------------------------------------------------------------
BEGIN;
-- The closed row below is planted by hand; the guard comes back with the rollback.
ALTER TABLE "StudentEnrollments" DISABLE TRIGGER "StudentEnrollments_written_by_trigger";
CREATE FUNCTION pg_temp.ylv_count() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF EXISTS (SELECT 1 FROM n WHERE n."resource" = 'Person') THEN
    PERFORM set_config('ut.raises', (coalesce(nullif(current_setting('ut.raises', true), ''), '0')::integer + 1)::text, true);
  END IF;
  RETURN NULL;
END $f$;
CREATE TRIGGER rls750_count AFTER INSERT ON "Ss12000EntityVersions" REFERENCING NEW TABLE AS n FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.ylv_count();
-- The pupils whose Person has been raised since the last look, by name, and in how many statements; then the versions are taken away again.
CREATE FUNCTION pg_temp.ylv_raised(p_school uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  found text;
BEGIN
  SELECT coalesce(string_agg(u."lastName", ',' ORDER BY u."lastName"), '-') INTO found
    FROM "Ss12000EntityVersions" v JOIN "Users" u ON u."id" = v."entityId"
   WHERE v."schoolId" = p_school AND v."resource" = 'Person';
  found := found || ' in ' || coalesce(nullif(current_setting('ut.raises', true), ''), '0');
  PERFORM set_config('app.ss12000_housekeeping', 'on', true);
  DELETE FROM "Ss12000EntityVersions" WHERE "schoolId" = p_school AND "resource" = 'Person';
  PERFORM set_config('app.ss12000_housekeeping', 'off', true);
  PERFORM set_config('ut.raises', '0', true);
  RETURN found;
END $f$;
DO $$
DECLARE
  s uuid; y_now uuid; y_next uuid; c_now uuid; c_next uuid; p_closed uuid;
  who text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 750', 'rls-750', now()) RETURNING id INTO s;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
  VALUES (s, 'RLS 750 now', current_date - 400, current_date - 20, true, now()) RETURNING id INTO y_now;
  INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "predecessorId", "updatedAt")
  VALUES (s, 'RLS 750 next', current_date - 10, current_date + 300, false, y_now, now()) RETURNING id INTO y_next;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (s, y_now, 'RLS 750 7A', now()) RETURNING id INTO c_now;
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES (s, y_next, 'RLS 750 7A', now()) RETURNING id INTO c_next;
  FOREACH who IN ARRAY ARRAY['now', 'newa', 'newb', 'closed', 'none'] LOOP
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "studentGroupId", "updatedAt")
    VALUES (s, 'rls-750-' || who || '@example.invalid', 'E', who, 'STUDENT', gen_random_uuid(),
            CASE who WHEN 'now' THEN c_now WHEN 'newa' THEN c_next WHEN 'newb' THEN c_next END, now());
  END LOOP;
  SELECT id INTO p_closed FROM "Users" WHERE "schoolId" = s AND "lastName" = 'closed';
  INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "validFrom", "validTo", "updatedAt")
  VALUES (s, p_closed, y_next, c_next, current_date - 10, current_date - 5, now());
  PERFORM pg_temp.ylv_raised(s);

  -- The activation, in the gateway's two statements.
  UPDATE "AcademicYears" SET "isActive" = false WHERE "schoolId" = s AND "isActive";
  UPDATE "AcademicYears" SET "isActive" = true WHERE id = y_next;
  PERFORM pg_temp.ut_expect('750o the activation raises the pupils placed in the year, in one statement', pg_temp.ylv_raised(s), 'newa,newb in 1');

  UPDATE "AcademicYears" SET "endDate" = "endDate" + 1 WHERE "schoolId" = s;
  UPDATE "AcademicYears" SET "startDate" = "startDate" - 1 WHERE "schoolId" = s;
  PERFORM pg_temp.ut_expect('750o dates alone raise nobody', pg_temp.ylv_raised(s), '- in 0');

  -- The earlier year again. After the first statement the school has no active year and the later one, which has begun, is still given out.
  UPDATE "AcademicYears" SET "isActive" = false WHERE "schoolId" = s AND "isActive";
  PERFORM pg_temp.ut_expect('750o a begun year is still given out without an active year', pg_temp.ylv_raised(s), '- in 0');
  UPDATE "AcademicYears" SET "isActive" = true WHERE id = y_now;
  PERFORM pg_temp.ut_expect('750o the earlier year activated raises its pupils and those of the years no longer given out',
    pg_temp.ylv_raised(s), 'newa,newb,now in 1');

  -- A year that has not begun, activated early and then switched off: its classes stop being given out at once.
  UPDATE "AcademicYears" SET "isActive" = false WHERE "schoolId" = s AND "isActive";
  UPDATE "AcademicYears" SET "startDate" = current_date + 30 WHERE id = y_next;
  UPDATE "AcademicYears" SET "isActive" = true WHERE id = y_next;
  PERFORM pg_temp.ylv_raised(s);
  UPDATE "AcademicYears" SET "isActive" = false WHERE id = y_next;
  PERFORM pg_temp.ut_expect('750o a year that stops being given out raises its pupils', pg_temp.ylv_raised(s), 'newa,newb in 1');

  RAISE NOTICE 'ut 750o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;

-- 780o ----------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- Section 780: matsedeln (20270510090000). The owner plants, the roles ask.
--   * everybody signed in at the school reads it, the läsare too, and nobody of another school (its teacher included), nobody who
--     has left and nobody without a login;
--   * an administrator with Drift writes, changes and removes a day; every other administrator and every other role nothing;
--   * the row says who changed the text and when, whatever it was sent with, and keeps it when that person is removed;
--   * the database holds the gateway's rule for a text, and one row to a day;
--   * PostgREST's roles reach nothing, and the service role reads alone.
-- ---------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  a uuid; b uuid; c uuid;
  subs jsonb := '{}'::jsonb;
  ids jsonb := '{}'::jsonb;
  who text;
  bad text;
  day date := DATE '2027-01-11';
  readers constant text[] := ARRAY['full', 'rektor', 'planner', 'office', 'reader', 'teacher', 'pupil', 'guardian'];
  strangers constant text[] := ARRAY['left', 'admin_b', 'teacher_b', 'pupil_b'];
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 780 A', 'rls-780-a', now()) RETURNING id INTO a;
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 780 B', 'rls-780-b', now()) RETURNING id INTO b;
  FOR who IN SELECT unnest(readers || strangers) LOOP
    subs := subs || jsonb_build_object(who, gen_random_uuid());
    INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
    VALUES (CASE WHEN who LIKE '%\_b' THEN b ELSE a END, 'rls-780-' || who || '@example.invalid', 'M', who,
            (CASE who WHEN 'teacher' THEN 'TEACHER' WHEN 'teacher_b' THEN 'TEACHER' WHEN 'pupil' THEN 'STUDENT' WHEN 'pupil_b' THEN 'STUDENT'
                      WHEN 'left' THEN 'STUDENT' WHEN 'guardian' THEN 'GUARDIAN' ELSE 'SCHOOL_ADMIN' END)::"UserRole",
            (CASE who WHEN 'full' THEN 'FULL' WHEN 'admin_b' THEN 'FULL' WHEN 'rektor' THEN 'REKTOR' WHEN 'planner' THEN 'SCHEMALAGGARE'
                      WHEN 'office' THEN 'EXPEDITION' WHEN 'reader' THEN 'LASARE' END)::"AdminProfile",
            (subs ->> who)::uuid, true, now());
    ids := ids || jsonb_build_object(who, (SELECT id FROM "Users" WHERE "authId" = (subs ->> who)::uuid));
  END LOOP;
  UPDATE "Users" SET "isActive" = false WHERE id = (ids ->> 'left')::uuid;

  SET LOCAL ROLE app_authenticated;
  PERFORM pg_temp.ut_expect('780o expected to act as app_authenticated', current_user::text, 'app_authenticated');

  -- 1. Who writes a day.
  FOREACH who IN ARRAY ARRAY['reader', 'teacher', 'pupil', 'guardian'] || strangers LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('780o ' || who || ' writes no day for the school',
      pg_temp.ut_try(format('INSERT INTO "SchoolMenuDays" ("schoolId", date, text) VALUES (%L, %L, ''Soppa'')', a, day)), '42501');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'office')::text, true);
  INSERT INTO "SchoolMenuDays" ("schoolId", date, text, "updatedById", "createdAt", "updatedAt")
  VALUES (a, day, 'Fisk och potatis', (ids ->> 'full')::uuid, now() - interval '1 year', now() - interval '1 year');
  PERFORM pg_temp.ut_expect('780o the office writes it, and the row names who did and when, whatever it was sent with',
    (SELECT concat_ws('/', ("updatedById" = (ids ->> 'office')::uuid)::text, ("updatedAt" = now())::text, ("createdAt" = now())::text) FROM "SchoolMenuDays" WHERE "schoolId" = a), 'true/true/true');
  PERFORM pg_temp.ut_expect('780o a day has one text',
    pg_temp.ut_try(format('INSERT INTO "SchoolMenuDays" ("schoolId", date, text) VALUES (%L, %L, ''Soppa'')', a, day)), '23505 SchoolMenuDays_pkey');
  FOREACH who IN ARRAY ARRAY['full', 'rektor', 'planner', 'office'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('780o ' || who || ' writes another day and removes it',
      concat_ws('/', pg_temp.ut_try(format('INSERT INTO "SchoolMenuDays" ("schoolId", date, text) VALUES (%L, %L, ''Soppa'')', a, day + 1)),
                     pg_temp.ut_try(format('DO $x$ BEGIN DELETE FROM "SchoolMenuDays" WHERE "schoolId" = %L AND date = %L; IF NOT FOUND THEN RAISE EXCEPTION ''kept''; END IF; END $x$', a, day + 1))),
      'ok/ok');
  END LOOP;

  -- 2. Who reads it: everybody at the school.
  FOREACH who IN ARRAY readers LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('780o ' || who || ' reads the menu',
      (SELECT string_agg(text, ' | ') FROM "SchoolMenuDays"), 'Fisk och potatis');
  END LOOP;
  FOREACH who IN ARRAY strangers LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('780o ' || who || ' reads nothing of it', (SELECT count(*)::text FROM "SchoolMenuDays" WHERE "schoolId" = a), '0');
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.ut_expect('780o no login reads nothing', (SELECT count(*)::text FROM "SchoolMenuDays"), '0');

  -- 3. Who changes it: the profiles with Drift. A change that is none leaves who and when.
  FOREACH who IN ARRAY ARRAY['full', 'rektor', 'planner', 'office'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    UPDATE "SchoolMenuDays" SET text = 'Soppa ' || who WHERE "schoolId" = a AND date = day;
    PERFORM pg_temp.ut_expect('780o ' || who || ' changes it, in their name',
      (SELECT concat_ws('/', text, ("updatedById" = (ids ->> who)::uuid)::text) FROM "SchoolMenuDays" WHERE "schoolId" = a AND date = day), 'Soppa ' || who || '/true');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'full')::text, true);
  UPDATE "SchoolMenuDays" SET text = text, "updatedById" = (ids ->> 'full')::uuid, "updatedAt" = now() + interval '1 year', "createdAt" = '1999-01-01' WHERE "schoolId" = a AND date = day;
  PERFORM pg_temp.ut_expect('780o a save that changes no text rewrites neither who nor when',
    (SELECT concat_ws('/', ("updatedById" = (ids ->> 'office')::uuid)::text, ("updatedAt" = now())::text, ("createdAt" = now())::text) FROM "SchoolMenuDays" WHERE "schoolId" = a AND date = day), 'true/true/true');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'reader')::text, true);
  PERFORM pg_temp.ut_expect('780o the reader changes nothing',
    pg_temp.ut_try(format('UPDATE "SchoolMenuDays" SET text = ''Gröt'' WHERE "schoolId" = %L', a)), '42501');
  PERFORM pg_temp.ut_expect('780o the reader''s removal meets no row',
    pg_temp.ut_try(format('DO $x$ BEGIN DELETE FROM "SchoolMenuDays" WHERE "schoolId" = %L; IF FOUND THEN RAISE EXCEPTION ''removed''; END IF; END $x$', a)), 'ok');
  FOREACH who IN ARRAY ARRAY['teacher', 'pupil', 'guardian'] || strangers LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> who)::text, true);
    PERFORM pg_temp.ut_expect('780o ' || who || ' changes and removes nothing',
      pg_temp.ut_try(format('DO $x$ DECLARE n bigint; m bigint; BEGIN UPDATE "SchoolMenuDays" SET text = ''Gröt'' WHERE "schoolId" = %L; GET DIAGNOSTICS n = ROW_COUNT; DELETE FROM "SchoolMenuDays" WHERE "schoolId" = %L; GET DIAGNOSTICS m = ROW_COUNT; IF n + m > 0 THEN RAISE EXCEPTION ''written''; END IF; END $x$', a, a)), 'ok');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'full')::text, true);
  PERFORM pg_temp.ut_expect('780o nor does anybody move a day to another school',
    pg_temp.ut_try(format('UPDATE "SchoolMenuDays" SET "schoolId" = %L WHERE "schoolId" = %L', b, a)), '42501');

  -- A statement with no WHERE reads no column, so the select policy is not asked: the write's own arm holds it to the school.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'full')::text, true);
  PERFORM pg_temp.ut_expect('780o nor does a move with no WHERE leave the school',
    pg_temp.ut_try(format('UPDATE "SchoolMenuDays" SET "schoolId" = %L', b)), '42501');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'admin_b')::text, true);
  DELETE FROM "SchoolMenuDays";
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'full')::text, true);
  PERFORM pg_temp.ut_expect('780o another school''s removal of everything leaves ours', (SELECT count(*)::text FROM "SchoolMenuDays" WHERE "schoolId" = a), '1');

  -- 4. What a text is.
  FOREACH bad IN ARRAY ARRAY['', ' ', chr(10), repeat('a', 1001), repeat('a' || chr(10), 12) || 'a', 'a' || chr(9) || 'b', 'a' || chr(13) || chr(10) || 'b'] LOOP
    PERFORM pg_temp.ut_expect(format('780o no menu: %L', left(bad, 20)),
      pg_temp.ut_try(format('UPDATE "SchoolMenuDays" SET text = %L WHERE "schoolId" = %L AND date = %L', bad, a, day)), '23514 SchoolMenuDays_text_is_a_menu');
  END LOOP;
  PERFORM pg_temp.ut_expect('780o the longest, the most lines and an ordinary day',
    concat_ws('/', pg_temp.ut_try(format('UPDATE "SchoolMenuDays" SET text = %L WHERE "schoolId" = %L', repeat('å', 1000), a)),
                   pg_temp.ut_try(format('UPDATE "SchoolMenuDays" SET text = %L WHERE "schoolId" = %L', repeat('a' || chr(10), 11) || 'a', a)),
                   pg_temp.ut_try(format('UPDATE "SchoolMenuDays" SET text = %L WHERE "schoolId" = %L', 'Köttbullar' || chr(10) || 'Vegetariskt: linser', a))), 'ok/ok/ok');

  -- 5. PostgREST's roles reach nothing; the service role reads alone.
  FOREACH who IN ARRAY ARRAY['authenticated', 'anon', 'service_role'] LOOP
    RESET ROLE;
    EXECUTE format('SET LOCAL ROLE %I', who);
    PERFORM pg_temp.ut_expect('780o ' || who || ' on the table',
      concat_ws('/', pg_temp.ut_try('SELECT 1 FROM "SchoolMenuDays"'), pg_temp.ut_try('UPDATE "SchoolMenuDays" SET text = ''x'''),
                     pg_temp.ut_try(format('INSERT INTO "SchoolMenuDays" ("schoolId", date, text) VALUES (%L, %L, ''x'')', b, day)), pg_temp.ut_try('DELETE FROM "SchoolMenuDays"')),
      CASE who WHEN 'service_role' THEN 'ok/42501/42501/42501' ELSE '42501/42501/42501/42501' END);
  END LOOP;

  -- 6. Whoever changed it is removed: the text stands, with nobody's name and its day.
  RESET ROLE;
  SET LOCAL ROLE app_authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', subs ->> 'office')::text, true);
  UPDATE "SchoolMenuDays" SET text = 'Pannkakor' WHERE "schoolId" = a AND date = day;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM "Users" WHERE id = (ids ->> 'office')::uuid;
  PERFORM pg_temp.ut_expect('780o the menu outlives who wrote it',
    (SELECT concat_ws('/', text, ("updatedById" IS NULL)::text, ("updatedAt" = now())::text) FROM "SchoolMenuDays" WHERE "schoolId" = a), 'Pannkakor/true/true');
  INSERT INTO "Schools" (name, slug, "updatedAt") VALUES ('RLS 780 C', 'rls-780-c', now()) RETURNING id INTO c;
  INSERT INTO "SchoolMenuDays" ("schoolId", date, text) VALUES (c, day, 'Soppa');
  DELETE FROM "Schools" WHERE id = c;
  PERFORM pg_temp.ut_expect('780o and goes with its school', (SELECT count(*)::text FROM "SchoolMenuDays" WHERE "schoolId" = c), '0');

  RAISE NOTICE 'ut 780o: % checks', current_setting('ut.checks');
END $$;
ROLLBACK;


-- ---------------------------------------------------------------------------
-- Section 820o, on the owner's side: a guardian's no and the reminder, and who is told of a consent taken back
-- (20270514091000). Fixtures: rls-kvittens-school (370o's helpers). A request is made due by moving its time.
--   p1 has g1 and g2, p2 has g1, p3 has g3, p4 has g4; m1 mentors p1's class, 7A.
-- ---------------------------------------------------------------------------
BEGIN;
-- A consent question on a list of p1's class, written as the owner; the id of the list is kept in app.test_no_list.
CREATE FUNCTION pg_temp.nj_request(p_title text, p_pairs text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  lst uuid := gen_random_uuid();
  req uuid;
BEGIN
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body)
  VALUES (lst, school, (SELECT "studentGroupId" FROM "Users" WHERE id = pg_temp.kvo_user('kv-p1')), p_title, 'Text');
  req := pg_temp.kvo_request(school, pg_temp.kvo_user('kv-full'), p_title, 'ALL', p_pairs);
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, lst);
  PERFORM set_config('app.test_no_list', lst::text, true);
  RETURN req;
END $$;
-- A question about the same list as the one just asked (app.test_no_list).
CREATE FUNCTION pg_temp.nj_again(p_title text, p_pairs text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  req uuid := pg_temp.kvo_request(school, pg_temp.kvo_user('kv-full'), p_title, 'ALL', p_pairs);
BEGIN
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, current_setting('app.test_no_list')::uuid);
  RETURN req;
END $$;
-- Sets the claims of a guardian (g1 .. g4 by their login's end), and takes them away with ''.
CREATE FUNCTION pg_temp.nj_as(p_end text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN p_end = '' THEN '' ELSE json_build_object('sub', '00000000-0000-4000-8000-f400000000' || p_end)::text END, true)
$$;

DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid; c9 uuid; c10 uuid;
  q1 uuid; q2 uuid; said uuid; other uuid; which integer;
  maths uuid;
  lesson uuid;
  taught uuid;
  lst uuid;
  told text;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (school, true, 2)
    ON CONFLICT ("schoolId") DO UPDATE SET enabled = true, "remindAfterDays" = 2;

  -- C1: g1 says no for p1 and p2. g2, p1's other guardian, is not reminded while that no stands; g3 (p3) is.
  c1 := pg_temp.nj_request('C1', 'p1:g1,p1:g2,p2:g1,p3:g3');
  PERFORM pg_temp.nj_as('21');
  PERFORM app.ack_decline(c1);
  -- C2: the staff wrote a no for p4 after the question: nobody is reminded about p4.
  PERFORM pg_temp.nj_as('');
  c2 := pg_temp.nj_request('C2', 'p4:g4');
  -- The owner has no claims, so the trigger leaves the time alone: say it, or the no is older than the question.
  INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn", "recordedAt")
  VALUES (school, current_setting('app.test_no_list')::uuid, pg_temp.kvo_user('kv-p4'), 'DECLINED', current_date, clock_timestamp());
  -- C3: the list is ended.
  c3 := pg_temp.nj_request('C3', 'p3:g3');
  UPDATE "ConsentLists" SET "closedAt" = now() WHERE id = current_setting('app.test_no_list')::uuid;
  -- C4: a consent question nobody has answered; C5: an ordinary message.
  c4 := pg_temp.nj_request('C4', 'p3:g3');
  c5 := pg_temp.kvo_request(school, pg_temp.kvo_user('kv-full'), 'C5', 'ALL', 'p3:g3');
  -- C6: a no changed to a yes before the reminder: the other guardian is reminded as usual.
  c6 := pg_temp.nj_request('C6', 'p1:g1,p1:g2');
  PERFORM pg_temp.nj_as('21');
  PERFORM app.ack_decline(c6);
  PERFORM app.ack_confirm(c6, true);
  PERFORM pg_temp.nj_as('');

  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id IN (c1, c2, c3, c4, c5, c6);
  SELECT string_agg(a.title || ' ' || substr(u.email, 4, 2) || ' ' || coalesce(d.meta ->> 'consent', '-'), ', ' ORDER BY a.title, u.email)
    INTO told
    FROM unnest(ARRAY[c1, c2, c3, c4, c5, c6]) AS due(request_id)
    CROSS JOIN LATERAL app.ack_remind_request(due.request_id) d
    JOIN "Users" u ON u.id = d.user_id
    JOIN "AckRequests" a ON a.id = due.request_id;
  PERFORM pg_temp.kvo_expect('820o who is reminded, and of what', told, 'C1 g3 true, C4 g3 true, C5 g3 -, C6 g2 true');
  -- C2 and C3 are over for good; C1 sent something.
  PERFORM pg_temp.kvo_expect('820o the outcomes', (SELECT string_agg(a.title || ' ' || coalesce(a."reminderOutcome"::text, '-'), ', ' ORDER BY a.title) FROM "AckRequests" a WHERE a.id IN (c1, c2, c3)),
                             'C1 SENT, C2 NOT_NEEDED, C3 NOT_NEEDED');

  -- C9: the only one left to remind waits for a no. The pass writes no outcome; the no is changed, and the next pass reminds once.
  c9 := pg_temp.nj_request('C9', 'p1:g1,p1:g2');
  PERFORM pg_temp.nj_as('21');
  PERFORM app.ack_decline(c9);
  PERFORM pg_temp.nj_as('');
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id = c9;
  PERFORM pg_temp.kvo_expect('820o a pass while a no stands reminds nobody', (SELECT count(*)::text FROM app.ack_remind_request(c9)), '0');
  PERFORM pg_temp.kvo_expect('820o and writes no outcome', (SELECT coalesce("reminderOutcome"::text, '-') FROM "AckRequests" WHERE id = c9), '-');
  PERFORM pg_temp.nj_as('21');
  PERFORM app.ack_confirm(c9, true);
  PERFORM pg_temp.nj_as('');
  SELECT string_agg(substr(u.email, 4, 2), ',' ORDER BY u.email) INTO told
    FROM app.ack_remind_request(c9) d JOIN "Users" u ON u.id = d.user_id;
  PERFORM pg_temp.kvo_expect('820o the other is reminded once the no is changed', told, 'g2');
  PERFORM pg_temp.kvo_expect('820o and once', (SELECT count(*)::text FROM app.ack_remind_request(c9)), '0');
  -- C11: two questions on one list. g1's latest word is a no on one of them, and the pass of the other reminds nobody;
  -- the no taken back, the other guardian is reminded, once. Either question may hold the no.
  FOR which IN 1 .. 2 LOOP
    q1 := pg_temp.nj_request('C11 ' || which, 'p1:g1,p1:g2');
    q2 := pg_temp.nj_again('C11 ' || which || ' igen', 'p1:g1,p1:g2');
    said := CASE which WHEN 1 THEN q2 ELSE q1 END;
    other := CASE which WHEN 1 THEN q1 ELSE q2 END;
    PERFORM pg_temp.nj_as('21');
    PERFORM app.ack_confirm(other);
    PERFORM app.ack_decline(said);
    PERFORM pg_temp.nj_as('');
    UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id = other;
    PERFORM pg_temp.kvo_expect('820o a no on the list''s other question ' || which, (SELECT count(*)::text FROM app.ack_remind_request(other)), '0');
    PERFORM pg_temp.kvo_expect('820o and no outcome ' || which, (SELECT coalesce("reminderOutcome"::text, '-') FROM "AckRequests" WHERE id = other), '-');
    PERFORM pg_temp.nj_as('21');
    PERFORM app.ack_confirm(said, true);
    PERFORM pg_temp.nj_as('');
    SELECT string_agg(substr(u.email, 4, 2), ',' ORDER BY u.email) INTO told
      FROM app.ack_remind_request(other) d JOIN "Users" u ON u.id = d.user_id;
    PERFORM pg_temp.kvo_expect('820o the other guardian once the no is taken back ' || which, told, 'g2');
    PERFORM pg_temp.kvo_expect('820o and only once ' || which, (SELECT count(*)::text FROM app.ack_remind_request(other)), '0');
  END LOOP;

  -- C10: a no on a list that has ended is not waited for.
  c10 := pg_temp.nj_request('C10', 'p1:g1,p1:g2');
  PERFORM pg_temp.nj_as('21');
  PERFORM app.ack_decline(c10);
  PERFORM pg_temp.nj_as('');
  UPDATE "ConsentLists" SET "closedAt" = now() WHERE id = current_setting('app.test_no_list')::uuid;
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id = c10;
  PERFORM count(*) FROM app.ack_remind_request(c10);
  PERFORM pg_temp.kvo_expect('820o an ended list is over', (SELECT "reminderOutcome"::text FROM "AckRequests" WHERE id = c10), 'NOT_NEEDED');

  -- C7: a no of a guardian whose custody has ended settles nothing.
  c7 := pg_temp.nj_request('C7', 'p1:g1,p1:g2');
  PERFORM pg_temp.nj_as('22');
  PERFORM app.ack_decline(c7);
  PERFORM pg_temp.nj_as('');
  DELETE FROM "GuardianStudents" WHERE "guardianId" = pg_temp.kvo_user('kv-g2') AND "studentId" = pg_temp.kvo_user('kv-p1');
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id = c7;
  SELECT string_agg(substr(u.email, 4, 2), ',' ORDER BY u.email) INTO told
    FROM app.ack_remind_request(c7) d JOIN "Users" u ON u.id = d.user_id;
  PERFORM pg_temp.kvo_expect('820o a no of an ended custody', told, 'g1');

  -- A member of the staff with a guardian's link and a row of their own is told of no consent question.
  c8 := pg_temp.nj_request('C8', 'p3:g3');
  INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES (school, pg_temp.kvo_user('kv-full'), pg_temp.kvo_user('kv-p3'));
  INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES (c8, school, pg_temp.kvo_user('kv-p3'), pg_temp.kvo_user('kv-full'));
  PERFORM pg_temp.nj_as('01');
  PERFORM pg_temp.kvo_expect('820o the staff are told of no consent question', (SELECT count(*)::text FROM app.ack_consent_asks() WHERE request_id = c8), '0');
  PERFORM pg_temp.nj_as('23');
  PERFORM pg_temp.kvo_expect('820o and the guardian of the same row is', (SELECT count(*)::text FROM app.ack_consent_asks() WHERE request_id = c8), '1');
  PERFORM pg_temp.nj_as('');

  -- Who is told of a consent taken back: the list's maker when an administrator who writes Drift or a teacher who
  -- teaches or mentors the pupil, else the pupil's mentors of the day, else the administrators who write Drift.
  lst := (SELECT "listId" FROM "ConsentAsks" WHERE "ackRequestId" = c4);
  UPDATE "ConsentLists" SET "createdById" = pg_temp.kvo_user('kv-full') WHERE id = lst;
  CREATE TEMP TABLE nj_pupil ON COMMIT DROP AS SELECT pg_temp.kvo_user('kv-p1') AS id;
  PERFORM pg_temp.kvo_expect('820o the maker', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-full');
  -- A maker who does not see the pupil is not told: a läsare, a teacher of nobody, the mentor of another class.
  FOR told IN SELECT unnest(ARRAY['kv-lasare', 'kv-t3', 'kv-m2']) LOOP
    UPDATE "ConsentLists" SET "createdById" = pg_temp.kvo_user(told) WHERE id = lst;
    PERFORM pg_temp.kvo_expect('820o the mentors when the maker is ' || told, (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m1');
  END LOOP;
  -- The mentor of another class who teaches the pupil's class, then a teaching group the pupil is in, then the pupil by name.
  INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES (school, 'Nejkunskap', 'NJ1', now()) RETURNING id INTO maths;
  INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
  SELECT school, y.id, maths, u."studentGroupId", pg_temp.kvo_user('kv-m2'), 1, '08:00', '09:00', now()
    FROM "AcademicYears" y CROSS JOIN "Users" u WHERE y."schoolId" = school AND y."isActive" AND u.id = pg_temp.kvo_user('kv-p1')
  RETURNING id INTO lesson;
  PERFORM pg_temp.kvo_expect('820o a maker who teaches the class', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m2');
  INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt")
  SELECT school, y.id, 'KVNEJ', 'TEACHING_GROUP', now() FROM "AcademicYears" y WHERE y."schoolId" = school AND y."isActive"
  RETURNING id INTO taught;
  UPDATE "MasterLessons" SET "studentGroupId" = taught WHERE id = lesson;
  PERFORM pg_temp.kvo_expect('820o a maker who teaches a group the pupil is not in', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m1');
  INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES (school, taught, pg_temp.kvo_user('kv-p1'));
  PERFORM pg_temp.kvo_expect('820o and one the pupil is in', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m2');
  DELETE FROM "StudentGroupMembers" WHERE "studentGroupId" = taught;
  INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES (school, lesson, pg_temp.kvo_user('kv-p1'));
  PERFORM pg_temp.kvo_expect('820o and the pupil by name', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m2');
  UPDATE "MasterLessons" SET "isParked" = true WHERE id = lesson;
  PERFORM pg_temp.kvo_expect('820o not by a parked lesson', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m1');
  DELETE FROM "MasterLessons" WHERE id = lesson;
  UPDATE "ConsentLists" SET "createdById" = NULL WHERE id = lst;
  PERFORM pg_temp.kvo_expect('820o the class''s mentors when the maker is gone', (SELECT string_agg(split_part(u.email, '@', 1), ',' ORDER BY u.email) FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m1');
  -- An inactive maker is passed over. A mentorship counts on its dates alone: the former mentor who made the list is not
  -- told, and the mentor of today is.
  UPDATE "ConsentLists" SET "createdById" = pg_temp.kvo_user('kv-full') WHERE id = lst;
  UPDATE "Users" SET "isActive" = false WHERE id = pg_temp.kvo_user('kv-full');
  PERFORM pg_temp.kvo_expect('820o the mentors when the maker is inactive', (SELECT string_agg(split_part(u.email, '@', 1), ',' ORDER BY u.email) FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m1');
  UPDATE "Users" SET "isActive" = true WHERE id = pg_temp.kvo_user('kv-full');
  UPDATE "ConsentLists" SET "createdById" = pg_temp.kvo_user('kv-m1') WHERE id = lst;
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "validFrom", "updatedAt")
  SELECT school, pg_temp.kvo_user('kv-t3'), d."academicYearId", 'MENTORSKAP', 'Mentor 7A', 60, d."studentGroupId", current_date, now()
    FROM "TeacherDuties" d
   WHERE d."schoolId" = school AND d."userId" = pg_temp.kvo_user('kv-m1') AND d.kind = 'MENTORSKAP';
  UPDATE "TeacherDuties" SET "validFrom" = current_date - 30, "validTo" = current_date - 2
   WHERE "schoolId" = school AND "userId" = pg_temp.kvo_user('kv-m1') AND kind = 'MENTORSKAP';
  PERFORM pg_temp.kvo_expect('820o the mentor of today and not the one whose mentorship ended', (SELECT string_agg(split_part(u.email, '@', 1), ',' ORDER BY u.email) FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-t3');
  DELETE FROM "TeacherDuties" WHERE "schoolId" = school AND "userId" = pg_temp.kvo_user('kv-t3') AND kind = 'MENTORSKAP';
  UPDATE "TeacherDuties" SET "validFrom" = NULL, "validTo" = NULL
   WHERE "schoolId" = school AND "userId" = pg_temp.kvo_user('kv-m1') AND kind = 'MENTORSKAP';
  UPDATE "ConsentLists" SET "createdById" = NULL WHERE id = lst;
  -- A mentor is told only when the list is their class's (they can read it), else the administrators who write Drift.
  -- p1 moves from 7A to 7B, whose mentor is m2: the list of 7A has no mentor to tell, one of 7B has m2, and neither a
  -- list of another year's class nor a list whose class is gone has any.
  BEGIN
    SELECT g.id INTO taught FROM "StudentGroups" g JOIN "Users" u ON u."studentGroupId" = g.id WHERE u.id = pg_temp.kvo_user('kv-p3');
    UPDATE "Users" SET "studentGroupId" = taught WHERE id = pg_temp.kvo_user('kv-p1');
    PERFORM pg_temp.kvo_expect('820o the list of the class the pupil left',
      (SELECT bool_and(u.role = 'SCHOOL_ADMIN')::text || ' ' || (count(*) > 0)::text FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'true true');
    INSERT INTO "ConsentLists" ("schoolId", "studentGroupId", title, body) VALUES (school, taught, 'Nya klassen', 'Text') RETURNING id INTO other;
    PERFORM pg_temp.kvo_expect('820o the list of the class the pupil came to', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(other, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m2');
    INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
    VALUES (school, 'Förra läsåret', current_date - 700, current_date - 400, false, now()) RETURNING id INTO said;
    INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES (school, said, 'KV7B', 'CLASS', now()) RETURNING id INTO q1;
    INSERT INTO "ConsentLists" ("schoolId", "studentGroupId", title, body) VALUES (school, q1, 'Förra årets', 'Text') RETURNING id INTO other;
    PERFORM pg_temp.kvo_expect('820o the list of another year''s class',
      (SELECT bool_and(u.role = 'SCHOOL_ADMIN')::text || ' ' || (count(*) > 0)::text FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(other, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'true true');
    -- A list is made for a class, and is left with none when the class is deleted.
    DELETE FROM "StudentGroups" WHERE id = q1;
    PERFORM pg_temp.kvo_expect('820o the list has no class any more', (SELECT ("studentGroupId" IS NULL)::text FROM "ConsentLists" WHERE id = other), 'true');
    PERFORM pg_temp.kvo_expect('820o a list with no class',
      (SELECT bool_and(u.role = 'SCHOOL_ADMIN')::text || ' ' || (count(*) > 0)::text FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(other, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'true true');
    -- Back as before, for what follows.
    UPDATE "Users" SET "studentGroupId" = (SELECT "studentGroupId" FROM "ConsentLists" WHERE id = lst) WHERE id = pg_temp.kvo_user('kv-p1');
    PERFORM pg_temp.kvo_expect('820o and the mentor is told again', (SELECT string_agg(split_part(u.email, '@', 1), ',') FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-m1');
  END;

  -- An administrator is one of the class's mentors only with the mark: the expedition with a duty and no mark is not told.
  INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
  SELECT school, pg_temp.kvo_user(a.login), d."academicYearId", 'MENTORSKAP', 'Mentor 7A', 60, d."studentGroupId", now()
    FROM "TeacherDuties" d CROSS JOIN (VALUES ('kv-full'), ('kv-expedition')) a(login)
   WHERE d."schoolId" = school AND d."userId" = pg_temp.kvo_user('kv-m1') AND d.kind = 'MENTORSKAP';
  -- An administrator who teaches has a post first (TE409).
  INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt")
  SELECT school, pg_temp.kvo_user('kv-full'), y.id, 50, now() FROM "AcademicYears" y WHERE y."schoolId" = school AND y."isActive";
  UPDATE "Users" SET teaches = true WHERE id = pg_temp.kvo_user('kv-full');
  PERFORM pg_temp.kvo_expect('820o an administrator who teaches is a mentor, one who does not is not',
    (SELECT string_agg(split_part(u.email, '@', 1), ',' ORDER BY u.email) FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'kv-full,kv-m1');
  DELETE FROM "TeacherDuties" WHERE "schoolId" = school AND kind = 'MENTORSKAP';
  PERFORM pg_temp.kvo_expect('820o the administrators who write Drift when there is no mentor',
    (SELECT bool_and(u.role = 'SCHOOL_ADMIN')::text || ' ' || (count(*) > 0)::text FROM nj_pupil p CROSS JOIN LATERAL app.consent_list_watchers(lst, school, p.id) w(id) JOIN "Users" u ON u.id = w.id), 'true true');
END $$;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- Section 830o, on the owner's side: a consent question and a pupil of age (20270515090000): the rules only the owner
-- runs, the bridge and the reminder. Fixtures: rls-kvittens-school. p1 has g1 and g2, p2 has g1, p3 has g3.
-- ---------------------------------------------------------------------------
BEGIN;
-- A consent question on a list of p1's class, written as the owner; the id of the list is kept in app.test_ma_list.
CREATE FUNCTION pg_temp.ma_request(p_title text, p_pairs text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  lst uuid := gen_random_uuid();
  req uuid;
BEGIN
  INSERT INTO "ConsentLists" (id, "schoolId", "studentGroupId", title, body)
  VALUES (lst, school, (SELECT "studentGroupId" FROM "Users" WHERE id = pg_temp.kvo_user('kv-p1')), p_title, 'Text');
  req := pg_temp.kvo_request(school, pg_temp.kvo_user('kv-full'), p_title, 'ALL', p_pairs);
  INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (req, school, lst);
  PERFORM set_config('app.test_ma_list', lst::text, true);
  RETURN req;
END $$;

DO $$
DECLARE
  school uuid := (SELECT id FROM "Schools" WHERE slug = 'rls-kvittens-school');
  p1 uuid := pg_temp.kvo_user('kv-p1');
  p2 uuid := pg_temp.kvo_user('kv-p2');
  grown uuid; mixed uuid; siblings uuid; plain uuid;
  lst uuid;
  told text;
BEGIN
  INSERT INTO "AckSettings" ("schoolId", enabled, "remindAfterDays") VALUES (school, true, 2)
    ON CONFLICT ("schoolId") DO UPDATE SET enabled = true, "remindAfterDays" = 2;
  grown := pg_temp.ma_request('M1', 'p1:g2');
  mixed := pg_temp.ma_request('M2', 'p1:g1,p1:g2,p3:g3');
  siblings := pg_temp.ma_request('M3', 'p1:g1,p2:g1');
  lst := current_setting('app.test_ma_list')::uuid;
  plain := pg_temp.kvo_request(school, pg_temp.kvo_user('kv-full'), 'M0', 'ALL', 'p1:g1');
  PERFORM pg_temp.kvo_expect('830o before the day',
    concat_ws(' ', app.consent_question_ended(grown, p1, school), app.consent_ask_of_age(grown, p1, school)), 'f f');

  INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES (p1, school, (now() AT TIME ZONE 'Europe/Stockholm')::date);
  PERFORM pg_temp.kvo_expect('830o a consent question about a pupil of age is over and settled, and no other is',
    concat_ws(' ', app.consent_question_ended(grown, p1, school), app.consent_question_settled(grown, p1, school),
                   app.consent_question_ended(siblings, p2, school), app.consent_ask_of_age(plain, p1, school), app.consent_question_ended(plain, p1, school)),
    't t f f f');
  -- The rule is the table's, whoever writes.
  BEGIN
    INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES (plain, school, lst);
    RAISE EXCEPTION 'kvittens 830o: the owner wrote a consent question about a pupil of age';
  EXCEPTION WHEN SQLSTATE 'CL422' THEN
    IF SQLERRM <> 'CONSENT_PUPIL_OF_AGE' THEN RAISE; END IF;
  END;

  -- The bridge, should a receipt change by another road than ack_decline: nothing is written about the pupil of age.
  UPDATE "AckReceipts" SET "declinedAt" = now() WHERE "requestId" = siblings AND "guardianId" = pg_temp.kvo_user('kv-g1');
  PERFORM pg_temp.kvo_expect('830o the list takes the younger alone',
    (SELECT string_agg(substr(u.email, 4, 2) || '=' || e.kind::text, ' ' ORDER BY u.email) FROM "ConsentEntries" e JOIN "Users" u ON u.id = e."studentId" WHERE e."listId" = lst),
    'p2=DECLINED');

  -- The reminder: a question about the pupil of age alone is not needed; beside another pupil, that one's guardian is reminded.
  UPDATE "AckRequests" SET "remindAt" = now() - interval '1 hour' WHERE id IN (grown, mixed);
  PERFORM pg_temp.kvo_expect('830o nobody is reminded about the pupil of age', (SELECT count(*)::text FROM app.ack_remind_request(grown)), '0');
  PERFORM pg_temp.kvo_expect('830o and the reminder is not needed', (SELECT "reminderOutcome"::text FROM "AckRequests" WHERE id = grown), 'NOT_NEEDED');
  SELECT string_agg(substr(u.email, 4, 2), ',' ORDER BY u.email) INTO told
    FROM app.ack_remind_request(mixed) d JOIN "Users" u ON u.id = d.user_id;
  PERFORM pg_temp.kvo_expect('830o the other pupil''s guardian is reminded', told, 'g3');
END $$;
ROLLBACK;
