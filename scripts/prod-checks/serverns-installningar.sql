-- Serverns inställningar som CI:s databas ska likna, PRODUKTION (g593 L-3).
-- docker-compose.yml startar provdatabasen med `-c jit=off` och säger i en kommentar att produktionen kör med JIT av: en fråga vars UPPSKATTADE kostnad passerar jit_above_cost kompileras
-- annars varje gång den körs, 30 till 200 ms för radsäkerheten på lektionstabellen, och CI:s prober håller tidsgränser mot den databasen. Inget i repot kan säga om produktionen
-- verkligen kör så; den här raden kan.
-- Bara läsning: en SELECT per rad, kolumnerna check, got, expected, ok. Kör som ägaren: psql -X -tA -F '|' -v ON_ERROR_STOP=1 -f <fil>  (valfritt med PGOPTIONS='-c default_transaction_read_only=on').
-- Förväntat: varje rad slutar på |t. Är raden röd är det kommentaren i docker-compose.yml som är fel (eller produktionen som har ändrats): stanna och läs got.
SELECT 'S01 jit (docker-compose.yml: "Production runs with JIT off")' AS check, current_setting('jit') AS got, 'off' AS expected, current_setting('jit') = 'off' AS ok;
