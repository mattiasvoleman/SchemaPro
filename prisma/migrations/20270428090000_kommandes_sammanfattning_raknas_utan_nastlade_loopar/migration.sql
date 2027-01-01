-- Kommandes dagliga sammanfattning räknas utan nästlade loopar.
--
-- app.coming_digest jämför en hel skolas poster med elevernas grupper genom mellanled som databasen inte har någon statistik
-- över. Saknar också tabellerna färsk statistik räknar den med en rad i varje led och går igenom leden mot varandra, rad för rad.
-- Jobbet ger körningen 9 sekunder. Uppmätt på en skola med 1 000 elever och 2 160 poster, varav 500 ändrade: 0,2 sekunder med statistik,
-- och avbruten vid 9 utan.
--
-- Utan nästlade loopar tar den 0,2 sekunder i båda fallen, och lika lite med 49 000 lektioner i skolans kalender. Inställningen
-- gäller bara medan funktionen kör. Svaret är detsamma.
--
-- jit = off följer med: databasen lägger tio miljarder i påslag på de få slingor den inte kan byta ut (leden LATERAL), och en databas
-- med JIT kompilerar då funktionen vid varje körning (uppmätt: 1,3 sekunder i stället för 5 millisekunder för en skola med 5 elever).
--
-- Den som ersätter funktionen (CREATE OR REPLACE) skriver med båda inställningarna: det som inte upprepas försvinner. Provet cm-k
-- i scripts/test/probe-kommande-sammanfattning.ts faller annars.
--
-- Inga rader ändras och inget lås tas på någon tabell. Ordningen mot API:t spelar ingen roll.

ALTER FUNCTION app.coming_digest(uuid, date) SET enable_nestloop = off;
ALTER FUNCTION app.coming_digest(uuid, date) SET jit = off;
