-- Kommandes dagliga sammanfattning räknas utan nästlade loopar.
--
-- app.coming_digest jämför en hel skolas poster med elevernas grupper genom mellanled som databasen inte har någon statistik
-- över. Saknar också tabellerna färsk statistik räknar den med en rad i varje led och går igenom leden mot varandra, rad för rad.
-- Jobbet ger körningen 9 sekunder. Uppmätt på en skola med 1 000 elever och 2 160 poster: 0,2 sekunder med statistik, och
-- avbruten vid 9 utan.
--
-- Utan nästlade loopar tar den 0,2 sekunder i båda fallen, och lika lite med 49 000 lektioner i skolans kalender. Inställningen
-- gäller bara medan funktionen kör. Svaret är detsamma.
--
-- Den som ersätter funktionen (CREATE OR REPLACE) skriver med SET enable_nestloop = off: det som inte upprepas försvinner.
-- Provet cm-k i scripts/test/probe-kommande-sammanfattning.ts faller annars.
--
-- Inga rader ändras och inget lås tas på någon tabell. Ordningen mot API:t spelar ingen roll.

ALTER FUNCTION app.coming_digest(uuid, date) SET enable_nestloop = off;
