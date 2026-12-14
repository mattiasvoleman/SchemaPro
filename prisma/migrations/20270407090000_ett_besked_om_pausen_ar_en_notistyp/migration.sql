-- Beskedet om pausen av de fasta städningarna är en notistyp (P4, omgång 18).
--
-- De fasta städningarna (20270403090000) är pausade för varje skola som inte har beslutat från 2027-01-01. En administratör som inte vet det tror att
-- städningarna går som förut, och det är fel åt det håll som inte går att ångra: en skola som aldrig öppnar sidan Dataskydd ser aldrig att något har stannat.
-- Därför säger databasen till i inkorgen, en vecka före och när pausen slår på (FIXED_CLEANINGS_PAUSE, skriven av 20270407090100), till rektor och fulla
-- administratörer, de som beslutar. Den här migreringen lägger bara till typen.
--
-- Egen migrering: ett värde som läggs till i en enum kan inte användas i den transaktion som lägger till det (som 20270112090000 och 20270315090000), och
-- 20270407090100 skriver notiser av typen. Inget annat står här, ingen rad skrivs och inget lås tas: ALTER TYPE ... ADD VALUE tar inget lås på någon tabell, så
-- den API-version som körs medan migreringen går märker ingenting. Den känner inte typen och skriver aldrig en notis av den.

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'FIXED_CLEANINGS_PAUSE';
