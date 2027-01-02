-- Matsedeln: vad som serveras, dag för dag.
--
-- One row per school and day ("SchoolMenuDays"), none for a day nobody has written. The text is about the food and names nobody, so
-- everybody signed in at the school reads it: a pupil, a guardian, a teacher, an administrator. An administrator with Drift writes and
-- removes it. The database stamps who changed a day and when.
--
-- A table, a trigger function and their rights. Apply it before the code that reads them; the running API reads none of it.

DO $$
DECLARE
  give_up timestamptz := clock_timestamp() + interval '30 seconds';
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOOP
    BEGIN
      LOCK TABLE "Schools", "Users" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF clock_timestamp() > give_up THEN
        RAISE EXCEPTION 'Schools and Users were not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270510090000_skolans_matsedel first)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE TABLE "SchoolMenuDays" (
    "schoolId"    UUID NOT NULL,
    "date"        DATE NOT NULL,
    "text"        TEXT NOT NULL,
    "updatedById" UUID,
    "createdAt"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SchoolMenuDays_pkey" PRIMARY KEY ("schoolId", "date"),
    -- The gateway's rule (src/school-menu/dto): 1 to 1000 characters on at most 12 lines, something to read, and no control
    -- character but the line break.
    CONSTRAINT "SchoolMenuDays_text_is_a_menu" CHECK (
        char_length("text") <= 1000
        AND "text" ~ '[^[:space:]]'
        AND cardinality(string_to_array("text", chr(10))) <= 12
        AND replace("text", chr(10), '') !~ '[[:cntrl:]]'
    )
);

ALTER TABLE "SchoolMenuDays"
    ADD CONSTRAINT "SchoolMenuDays_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SchoolMenuDays"
    ADD CONSTRAINT "SchoolMenuDays_updatedById_schoolId_fkey" FOREIGN KEY ("updatedById", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON UPDATE NO ACTION ON DELETE SET NULL ("updatedById");
CREATE INDEX "SchoolMenuDays_updatedById_schoolId_idx" ON "SchoolMenuDays"("updatedById", "schoolId");

-- Who changed a day, and when: the database's word, whatever a write says of its own. Only the removal of that person empties the
-- column (ON DELETE SET NULL), and the key does that as the table's owner.
CREATE FUNCTION app.school_menu_days_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
BEGIN
  NEW."createdAt" := CASE WHEN TG_OP = 'INSERT' THEN now() ELSE OLD."createdAt" END;
  IF TG_OP = 'INSERT' OR (NEW."date", NEW."text") IS DISTINCT FROM (OLD."date", OLD."text") THEN
    NEW."updatedById" := app.current_user_id();
    NEW."updatedAt" := now();
  ELSE
    NEW."updatedAt" := OLD."updatedAt";
    IF NEW."updatedById" IS NOT NULL OR current_user <> (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = TG_RELID) THEN
      NEW."updatedById" := OLD."updatedById";
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "SchoolMenuDays_stamp"
  BEFORE INSERT OR UPDATE ON "SchoolMenuDays"
  FOR EACH ROW EXECUTE FUNCTION app.school_menu_days_stamp();

ALTER TABLE "SchoolMenuDays" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.school_menu_days_stamp() FROM PUBLIC;
  -- ALL, so that on Postgres 17 MAINTAIN goes too.
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "SchoolMenuDays" FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.school_menu_days_stamp() FROM %I', r);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE POLICY "school_menu_days_member_select" ON "SchoolMenuDays"
        FOR SELECT TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id()));
    CREATE POLICY "school_menu_days_admin_insert" ON "SchoolMenuDays"
        FOR INSERT TO "app_authenticated"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('DRIFT', true)));
    CREATE POLICY "school_menu_days_admin_update" ON "SchoolMenuDays"
        FOR UPDATE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('DRIFT', true)));
    CREATE POLICY "school_menu_days_admin_delete" ON "SchoolMenuDays"
        FOR DELETE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
               AND (select app.current_user_may('DRIFT', true)));
    GRANT SELECT, INSERT, UPDATE, DELETE ON "SchoolMenuDays" TO "app_authenticated";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT ON "SchoolMenuDays" TO "service_role";
  END IF;
END
$$;
