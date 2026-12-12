-- Serverns inställningar som CI:s databas ska likna, PRODUKTION (g593 L-3).
-- docker-compose.yml startar provdatabasen med `-c jit=off` och säger i en kommentar att produktionen kör med JIT av: en fråga vars UPPSKATTADE kostnad passerar jit_above_cost kompileras
-- annars varje gång den körs, 30 till 200 ms för radsäkerheten på lektionstabellen, och CI:s prober håller tidsgränser mot den databasen. Inget i repot kan säga om produktionen
-- verkligen kör så; den här raden kan.
-- S01 läser värdet i den session som kör filen (ägarens), alltså serverns och databasens grundvärde; om produktionen sätter jit per roll eller databas (ALTER ROLE ... SET, ALTER DATABASE ... SET) ser S01 inte
-- vad API-rollen får. S02 visar de inställningarna: den är bara information (ok är alltid t), läs got.
-- Bara läsning: en SELECT per rad, kolumnerna check, got, expected, ok. Kör som ägaren: psql -X -tA -F '|' -v ON_ERROR_STOP=1 -f <fil>  (valfritt med PGOPTIONS='-c default_transaction_read_only=on').
-- Förväntat: varje rad slutar på |t. Är raden röd är det kommentaren i docker-compose.yml som är fel (eller produktionen som har ändrats): stanna och läs got.
SELECT 'S01 jit (docker-compose.yml: "Production runs with JIT off")' AS check, current_setting('jit') AS got, 'off' AS expected, current_setting('jit') = 'off' AS ok;
SELECT 'S02 jit satt per roll eller databas (information: ok är alltid t)' AS check,
       coalesce((SELECT string_agg(coalesce(r.rolname, '*') || '@' || coalesce(d.datname, '*') || ' ' || s, ', ' ORDER BY r.rolname, d.datname)
                   FROM pg_db_role_setting x
                   LEFT JOIN pg_roles r ON r.oid = x.setrole
                   LEFT JOIN pg_database d ON d.oid = x.setdatabase
                   CROSS JOIN LATERAL unnest(x.setconfig) AS s
                  WHERE s LIKE 'jit=%'), 'inga') AS got,
       'se got' AS expected, true AS ok;
