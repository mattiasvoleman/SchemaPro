-- Skolans telefon och e-post, så att "Kontakta skolan" säger hur.
--
-- One row per school ("SchoolContacts"), none until somebody has filled it in: the number absence is reported to, the office's number
-- and the school's address. They are the school's, not a person's, so everybody who is signed in at the school reads them: a pupil, a
-- guardian, a teacher, an administrator. An administrator with Drift writes them. The database stamps who changed them and when.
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
        RAISE EXCEPTION 'Schools and Users were not free in 30 s: nothing is changed, run the migration again (prisma migrate resolve --rolled-back 20270501090000_skolans_telefon_och_epost first)';
      END IF;
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END
$$;

CREATE TABLE "SchoolContacts" (
    "schoolId"     UUID NOT NULL,
    "absencePhone" TEXT,
    "phone"        TEXT,
    "email"        TEXT,
    "updatedById"  UUID,
    "createdAt"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SchoolContacts_pkey" PRIMARY KEY ("schoolId"),
    -- The gateway's rule (src/school-contact/dto): 5 to 30 digits, spaces, + ( ) or -, at least one digit, no space at the ends.
    CONSTRAINT "SchoolContacts_absencePhone_is_a_number" CHECK ("absencePhone" ~ '^[0-9+()][0-9+() -]{3,28}[0-9)]$' AND "absencePhone" ~ '[0-9]'),
    CONSTRAINT "SchoolContacts_phone_is_a_number" CHECK ("phone" ~ '^[0-9+()][0-9+() -]{3,28}[0-9)]$' AND "phone" ~ '[0-9]'),
    CONSTRAINT "SchoolContacts_email_is_an_address" CHECK (char_length("email") <= 254 AND "email" ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
);

ALTER TABLE "SchoolContacts"
    ADD CONSTRAINT "SchoolContacts_schoolId_fkey" FOREIGN KEY ("schoolId")
    REFERENCES "Schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SchoolContacts"
    ADD CONSTRAINT "SchoolContacts_updatedById_schoolId_fkey" FOREIGN KEY ("updatedById", "schoolId")
    REFERENCES "Users"("id", "schoolId") ON UPDATE NO ACTION ON DELETE SET NULL ("updatedById");
CREATE INDEX "SchoolContacts_updatedById_schoolId_idx" ON "SchoolContacts"("updatedById", "schoolId");

-- Who changed them, and when: the database's word, whatever a write says of its own. Only the removal of that person empties the
-- column (ON DELETE SET NULL), and the key does that as the table's owner.
CREATE FUNCTION app.school_contacts_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = "public", "pg_temp" AS $$
BEGIN
  NEW."createdAt" := CASE WHEN TG_OP = 'INSERT' THEN now() ELSE OLD."createdAt" END;
  IF TG_OP = 'INSERT'
     OR (NEW."absencePhone", NEW."phone", NEW."email") IS DISTINCT FROM (OLD."absencePhone", OLD."phone", OLD."email") THEN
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

CREATE TRIGGER "SchoolContacts_stamp"
  BEFORE INSERT OR UPDATE ON "SchoolContacts"
  FOR EACH ROW EXECUTE FUNCTION app.school_contacts_stamp();

ALTER TABLE "SchoolContacts" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION app.school_contacts_stamp() FROM PUBLIC;
  -- ALL, so that on Postgres 17 MAINTAIN goes too.
  FOREACH r IN ARRAY ARRAY['app_authenticated', 'authenticated', 'anon', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "SchoolContacts" FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION app.school_contacts_stamp() FROM %I', r);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE POLICY "school_contacts_member_select" ON "SchoolContacts"
        FOR SELECT TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id()));
    CREATE POLICY "school_contacts_admin_insert" ON "SchoolContacts"
        FOR INSERT TO "app_authenticated"
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('DRIFT', true)));
    CREATE POLICY "school_contacts_admin_update" ON "SchoolContacts"
        FOR UPDATE TO "app_authenticated"
        USING ("schoolId" = (select app.current_school_id())
               AND (select app.current_user_role()) = 'SCHOOL_ADMIN')
        WITH CHECK ("schoolId" = (select app.current_school_id())
                    AND (select app.current_user_role()) = 'SCHOOL_ADMIN'
                    AND (select app.current_user_may('DRIFT', true)));
    GRANT SELECT, INSERT, UPDATE ON "SchoolContacts" TO "app_authenticated";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT ON "SchoolContacts" TO "service_role";
  END IF;
END
$$;
