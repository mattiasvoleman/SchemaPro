-- SS12000:s triggrar, paren n/o (E9, SS12000:s triggrar): kallas av scripts/test/probe-ss12000-par.ts.
-- Frågan i en triggerfunktion läser ändringstabellerna `n` och `o` (efter UPDATE: raderna efter och före). Här byggs de som två vanliga tillfälliga tabeller med samma kolumner som tabellen
-- (utan villkor, så att varje kolumn kan vara NULL), fyllda med slumpade men återkommande värden (en liten uppsättning per typ, så att jämförelserna blir både lika och olika), med rader
-- som bara finns i `n` eller bara i `o`, och de två frågorna (den gamla med `n JOIN o`, den nya med paret) körs mot dem och jämförs som mängder (matriserna sorterade: ordningen i
-- `array_agg` hänger på planen och är inte en del av svaret).
CREATE SCHEMA IF NOT EXISTS ss12000_p;

-- a jsonb with every array sorted, recursively
CREATE OR REPLACE FUNCTION ss12000_p.norm(j jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF jsonb_typeof(j) = 'array' THEN
    RETURN coalesce((SELECT jsonb_agg(ss12000_p.norm(e) ORDER BY ss12000_p.norm(e)::text) FROM jsonb_array_elements(j) e), '[]'::jsonb);
  ELSIF jsonb_typeof(j) = 'object' THEN
    RETURN coalesce((SELECT jsonb_object_agg(k, ss12000_p.norm(v)) FROM jsonb_each(j) AS t(k, v)), '{}'::jsonb);
  END IF;
  RETURN j;
END $$;

-- an SQL expression that is a pseudo-random value of the column's type, a function of the hash expression h (text, stable per row and column)
CREATE OR REPLACE FUNCTION ss12000_p.expr(typ oid, typmod int, h text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE t text := format_type(typ, typmod); k text := '(''x'' || substr(md5(' || h || '), 1, 7))::bit(28)::int';
        cat "char"; elem oid;
BEGIN
  SELECT typcategory, typelem INTO cat, elem FROM pg_type WHERE oid = typ;
  IF cat = 'E' THEN
    RETURN format('(CASE WHEN %s %% 7 = 0 THEN NULL ELSE (enum_range(NULL::%s))[1 + (%s %% 3) %% cardinality(enum_range(NULL::%s))] END)', k, t, k, t);
  ELSIF t = 'uuid' THEN
    RETURN format('(CASE WHEN %s %% 9 = 0 THEN NULL ELSE md5(''u'' || (%s %% 5)::text)::uuid END)', k, k);
  ELSIF t IN ('text', 'character varying') OR t LIKE 'character varying(%' OR t LIKE 'character(%' THEN
    RETURN format('(CASE WHEN %s %% 7 = 0 THEN NULL ELSE (ARRAY[''a'', ''b'', ''c'', ''STUDENT''])[1 + %s %% 4] END)', k, k);
  ELSIF t = 'boolean' THEN
    RETURN format('(CASE WHEN %s %% 9 = 0 THEN NULL ELSE %s %% 2 = 0 END)', k, k);
  ELSIF t IN ('integer', 'smallint', 'bigint') THEN
    RETURN format('(CASE WHEN %s %% 7 = 0 THEN NULL ELSE (%s %% 3)::%s END)', k, k, t);
  ELSIF t LIKE 'numeric%' OR t = 'double precision' OR t = 'real' THEN
    RETURN format('(CASE WHEN %s %% 7 = 0 THEN NULL ELSE (%s %% 3)::%s END)', k, k, t);
  ELSIF t = 'date' THEN
    RETURN format('(CASE WHEN %s %% 7 = 0 THEN NULL ELSE (date ''2096-01-01'' + (%s %% 3))::date END)', k, k);
  ELSIF t LIKE 'timestamp%' THEN
    RETURN format('(CASE WHEN %s %% 7 = 0 THEN NULL ELSE (timestamp ''2096-01-01 08:00'' + (%s %% 3) * interval ''1 hour'')::%s END)', k, k, t);
  ELSIF t LIKE 'time%' THEN
    RETURN format('(CASE WHEN %s %% 7 = 0 THEN NULL ELSE make_time(8 + %s %% 3, 0, 0)::%s END)', k, k, t);
  ELSIF t = 'uuid[]' THEN
    RETURN format('(CASE %s %% 5 WHEN 0 THEN NULL WHEN 1 THEN ARRAY[]::uuid[] WHEN 2 THEN ARRAY[md5(''u0'')::uuid] WHEN 3 THEN ARRAY[md5(''u0'')::uuid, md5(''u1'')::uuid] ELSE ARRAY[md5(''u1'')::uuid] END)', k);
  ELSIF t = 'text[]' OR t LIKE 'character varying%[]' THEN
    RETURN format('(CASE %s %% 5 WHEN 0 THEN NULL WHEN 1 THEN ARRAY[]::text[] WHEN 2 THEN ARRAY[''a''] WHEN 3 THEN ARRAY[''a'', ''b''] ELSE ARRAY[''b''] END)::%s', k, t);
  ELSIF cat = 'A' THEN
    RETURN format('(CASE %s %% 3 WHEN 0 THEN NULL WHEN 1 THEN ''{}'' ELSE NULL END)::%s', k, t);
  ELSIF t IN ('jsonb', 'json') THEN
    RETURN format('(CASE WHEN %s %% 3 = 0 THEN NULL ELSE ''{}'' END)::%s', k, t);
  END IF;
  RETURN 'NULL::' || t;
END $$;

-- one trial: `o` has `total` rows, `n` the same ids with each column (but the id) kept with probability keep_pct, some ids missing from `n` (drop_pct) and some `extra` ids only in `n`.
-- Both queries are run and compared; the answer is the number of rows each gave, and whether they are the same set.
CREATE OR REPLACE FUNCTION ss12000_p.trial(tbl text, old_q text, new_q text, total int, keep_pct int, drop_pct int, extra int, seed text)
RETURNS TABLE (same boolean, rows_old int, rows_new int) LANGUAGE plpgsql AS $$
DECLARE c record; sel_o text := ''; sel_n text := ''; cols text := ''; a jsonb; b jsonb; idc text;
BEGIN
  FOR c IN SELECT a.attname, a.atttypid, a.atttypmod FROM pg_attribute a WHERE a.attrelid = format('%I', tbl)::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum LOOP
    cols := cols || format('%I, ', c.attname);
    IF c.attname = 'id' THEN
      sel_o := sel_o || 'md5(' || quote_literal(seed || 'id') || ' || i::text)::uuid AS id, ';
      sel_n := sel_n || 'o.id AS id, ';
    ELSE
      sel_o := sel_o || ss12000_p.expr(c.atttypid, c.atttypmod, quote_literal(seed || 'o' || c.attname) || ' || i::text') || format(' AS %I, ', c.attname);
      sel_n := sel_n || format('(CASE WHEN (''x'' || substr(md5(%L || o.id::text), 1, 5))::bit(20)::int %% 100 < %s THEN o.%I ELSE %s END) AS %I, ',
                 seed || 'keep' || c.attname, keep_pct, c.attname, ss12000_p.expr(c.atttypid, c.atttypmod, quote_literal(seed || 'n' || c.attname) || ' || o.id::text'), c.attname);
    END IF;
  END LOOP;
  cols := rtrim(cols, ', '); sel_o := rtrim(sel_o, ', '); sel_n := rtrim(sel_n, ', ');
  EXECUTE format('CREATE TEMP TABLE o AS SELECT %s FROM generate_series(1, %s) i', sel_o, total);
  -- n: the rows of o (but a share of them gone), changed column by column; and `extra` rows with ids o has not
  EXECUTE format('CREATE TEMP TABLE n AS SELECT %s FROM o WHERE (''x'' || substr(md5(%L || o.id::text), 1, 5))::bit(20)::int %% 100 >= %s', sel_n, seed || 'drop', drop_pct);
  IF extra > 0 THEN
    EXECUTE format('INSERT INTO n (%s) SELECT %s FROM generate_series(1, %s) i', cols, replace(sel_o, 'md5(' || quote_literal(seed || 'id') || ' || i::text)::uuid AS id', 'md5(' || quote_literal(seed || 'extra') || ' || i::text)::uuid AS id'), extra);
  END IF;
  EXECUTE format('SELECT coalesce(jsonb_agg(ss12000_p.norm(to_jsonb(q)) ORDER BY ss12000_p.norm(to_jsonb(q))::text), ''[]'') FROM (%s) q', old_q) INTO a;
  EXECUTE format('SELECT coalesce(jsonb_agg(ss12000_p.norm(to_jsonb(q)) ORDER BY ss12000_p.norm(to_jsonb(q))::text), ''[]'') FROM (%s) q', new_q) INTO b;
  DROP TABLE n; DROP TABLE o;
  RETURN QUERY SELECT a = b, jsonb_array_length(a), jsonb_array_length(b);
END $$;

-- The three functions the pair queries call on the rows' values (a year that is emitted, the active year of a school, a school's publish mode): inside a trial's transaction (rolled back
-- afterwards) they are replaced by functions of the value alone, so that the filters they stand in are true for some rows and false for others, whatever is in the database. Both queries call
-- the same stand-ins.
CREATE OR REPLACE FUNCTION ss12000_p.stubs() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  CREATE OR REPLACE FUNCTION app.ss12000_year_is_emitted(p_year uuid) RETURNS boolean LANGUAGE sql STABLE AS
    'SELECT p_year IS NOT NULL AND (''x'' || substr(md5(p_year::text), 1, 3))::bit(12)::int % 3 <> 0';
  CREATE OR REPLACE FUNCTION app.ss12000_active_year(p_school uuid) RETURNS uuid LANGUAGE sql STABLE AS
    'SELECT md5(''u'' || ((''x'' || substr(md5(p_school::text), 1, 3))::bit(12)::int % 5)::text)::uuid';
  CREATE OR REPLACE FUNCTION app.school_publish_mode(school uuid) RETURNS text LANGUAGE sql STABLE AS
    'SELECT CASE WHEN school IS NOT NULL AND (''x'' || substr(md5(school::text), 1, 3))::bit(12)::int % 3 <> 0 THEN ''DIRECT'' ELSE ''DRAFT'' END';
END $$;
