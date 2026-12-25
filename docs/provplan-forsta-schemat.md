# Provplan: en människa lägger en årskurs och en hel skola på brädet

Det här är planen för det prov som ingen maskin kan göra åt oss (Q3 i omgång 18): **en schemaläggare, vid ett riktigt bräde, lägger en årskurs (del A, i demoskolan) och en hel skola (del B, i Provskolan) med handbokens 3.9**, och en person med skärmläsare gör samma sak med VoiceOver och NVDA. Mätningarna i driftboken (DEPLOYMENT §35) säger vad *Lägg det som går* lägger och hur snabbt, men inte vad som är kvar för en människa efteråt, eller hur lång tid det tar att lägga det för hand. Det är det här provet som svarar, och en skärmläsare är den enda som kan säga om brädet går att använda utan syn.

Planen lovar ingenting om hur det går. Demoskolans vecka är påhittad och liten (86 lektioner), och talen som kommer ut är inte en skolas tal: de är ett första, mänskligt mått att lägga bredvid de uppmätta (DEPLOYMENT §35.11–35.13).

**Demoskolan prövar flödet i det lilla, och bara det.** Veckan har 86 brickor, så dialogen går inte i omgångar (de kommer först över 160 brickor), *Får flytta*-kedjan har ingenting att flytta (mätt: veckan är full) och det som blir över är en handfull brickor som ramtiden gjort omöjliga med flit. Det en schemaläggare ser här är vägen genom dialogen, hur brädet säger att något inte går, och hur en skärmläsare möter det. **Omgångar, *Får flytta* och en riktig rest kräver en skola i verklig storlek.** Den finns: `npm run db:seed-provskola` (M12) lägger corpusveckan (724 lektioner, 30 klasser i årskurs 4–9, påhittade namn) som en egen skola, **Provskolan**, bredvid demoskolan och utan att ändra demoskolans rader, och **del B av den här planen körs i den** (1.5 och avsnitt 3). Del A prövar vägen genom dialogen i demoskolan. Inget i protokollet får innehålla namnet på en skola, en kommun eller en person; se avsnitt 5.

**Vem gör vad.** Den som driftar Rastra förbereder demoskolan (avsnitt 1). En schemaläggare, som inte har byggt Rastra, gör avsnitt 2–3. Skärmläsartestet (avsnitt 4) görs av en person med en riktig skärmläsare, helst inte samma person. Resultatet skrivs i protokollet (avsnitt 5) och går till den som äger planeringen av Rastra, som lägger det bredvid M12:s mätning.

## 1. Förberedelser

### 1.1 Miljö

Gör provet i **provmiljön**, som beskrivs i [provmiljo.md](provmiljo.md): hela Rastra på en dator, med demoskolan (del A), Provskolan (del B) och en inloggning för schemaläggaren (profilen schemaläggare, handbokens 2.2) i var och en, startad med ett kommando:

```bash
npm run provmiljo -- up
```

Kommandot skriver adressen och lösenorden. Det behövs ingen Supabase-användare att göra för hand och ingen databas att sätta upp, och miljön är aldrig produktionen och har inga riktiga uppgifter. Det som behövs på datorn (Docker, Supabase CLI, Node) och hur den stängs står i provmiljo.md.

*I en annan testmiljö* (en egen Supabase och ett eget gateway, aldrig produktion) ska webben, gatewayen, motorn och en databas finnas, och ett konto med profilen schemaläggare eller full administratör för demoskolan. Konton läggs upp enligt DEPLOYMENT §7; en person som är inbjuden med en egen adress hindrar en återställning (§37), så använd kontot som seeden gör och länka inloggningen till det (§7). Resten av planen säger *i provmiljön* där det är något annat än i en annan testmiljö.

### 1.2 Det demoskolan har, och det den inte har

Demoskolan (`prisma/demo-school.ts`, påhittade personer) har:

- ett aktivt läsår, åtta ämnen, sju salar, åtta lärare och åttio elever;
- fyra klasser, **7A, 7B, 8A och 8B**, med tjugo elever var, och en nivågrupp, **Ma71**, med åtta elever från 7A och åtta från 7B (extra matematik, två lektioner i veckan);
- **tjugoen lektioner i veckan för varje klass** (åtta poster: MA 4, SV 4, EN 3, NO 3, SO 3, IDH 2, MU 1 och SL 1, den sista på 90 minuter), och Ma71:s två. Det är **86 brickor** att lägga: 44 i årskurs 7 (7A 21, 7B 21 och Ma71 2) och 42 i årskurs 8. Ma71 har ingen årskurs av egen i databasen, men räknas till årskurs 7 eftersom medlemmarna går där (dialogen visar *Årskurs 7 (44 kvar)*);
- lunchinställningar och några tillgänglighetsregler för lärare.

Den har **inte** en ramtid, en rast, en lokal timplan, en tjänst för någon lärare, ett grundschema (inga lektioner på brädet) eller en inloggning för någon person. Utan ramtid lägger brädet i skolans standarddag, och *Vad kom in* säger *2 årskurser med klasser saknar ramtid* under *Ger ett sämre schema*; det går att köra, men veckan blir inte som en skolas.

**Demoskolan lägger sig själv, om ramtiden är rymlig.** Mätt mot demoskolan som seeden gör den (en egen databas, main `dfabe5546`, förslaget och *Ta in* genom gatewayens tjänster): med ramtiden 08:00–15:30, och med 08:00–14:00, lägger *Lägg det som går* alla 44 brickor i årskurs 7 och sedan alla 21 i 8A. **Ingenting blir över**, så det finns ingen lista *Blev över* att läsa (A7) och inget att lägga för hand (C). Hela skolans 86 brickor läggs också i ett enda förslag, utan ramtider. Provet har därför en trång ramtid med flit, i 1.3.

**Ett förslag är en omgång bara när brickorna är fler än 160.** Dialogen talar om *omgångar*, *Föreslå omgång 1 av …*, *Omgång 1: lade X av Y*, *Ångra omgång 1* och *Föreslå det som blev över* först när det som ska läggas är fler än 160 brickor (`FILL_MAX_BRICKS`; `fill-dialog.tsx`, `inRounds`). Demoskolans hela vecka är 86, så den möter dem aldrig: den ser knappen **Föreslå**, svaret *Lade X av Y. Ingenting annat flyttades.* och, efter **Ta in i schemat**, en ruta som säger *Lade och låste N lektioner* med en knapp **Ångra**. Del A och B är skrivna efter det.

### 1.3 Gör demoskolan till startläget

**I provmiljön**, den som driftar, före varje prov:

```bash
npm run provmiljo -- startlage
```

Det ställer både demoskolan och Provskolan i startläget (inga lektioner, ramtider eller raster, och inloggningarna kvar med samma lösenord) och loggar ut den som är inloggad i webben: logga in igen som schemaläggare i demoskolan.

*I en annan testmiljö*, den som driftar, med tabellägarens uppkoppling (`DIRECT_URL`):

```bash
npm run db:reset-demo
npm run db:reset-demo -- --yes
```

Det första visar vad en återställning skulle göra, och om den får göras; det andra gör den (DEPLOYMENT §37). Återställningen vägrar en skola med en person utanför demons adresser, och säger då hur många, aldrig vilka.

Sedan, som en människa i webben, **i den här ordningen** (handbokens 3.7, steg 6 och 7, och 4.5):

1. **Grunddata › Vad kom in.** Skriv upp raderna som står som *Stoppar Generera* (förväntat: inga) och *Ger ett sämre schema* (förväntat: ett kort om ramtid, som säger *2 årskurser med klasser saknar ramtid*; handbokens tabell i 3.7 kallar det *Ramtid saknas för en årskurs*). Kort på tredje nivån om raster, rastvakt, timplan, tjänst och strömbrytare ska också finnas, och är väntade. Stoppar något Generera, rätta det innan provet börjar.
2. **Planering › Ramtider:** lägg in en ramtid för årskurs 7 och en för årskurs 8, måndag till fredag, **08:00–13:00**, utan *Marginal mellan lektioner*. Det är en trång vecka med flit. Med en rymlig ramtid (08:00–15:30, eller 08:00–14:00) lägger påfyllningen allt i årskurs 7 och 8A och ingenting blir över, så delarna *Blev över* (A7) och C har inget att visa. Varje klass har 1 290 minuter lektioner i veckan (20 lektioner på 60 och en på 90), och 08:00–13:00 rymmer 1 250 när klassens lunch (30 minuter) och förmiddagsrasten (20) är dragna: minst en lektion för varje klass går inte att lägga, vad någon än gör. Det är det provet får mäta, och det som provet säger om *Blev över*, *Möjliga tider* och *Gör plats* är därför ett prov på hur brädet säger *det går inte*, inte på hur snabbt en människa löser det.
3. **Planering › Raster:** lägg in en förmiddagsrast 09:30–09:50 för årskurs 7–8 (4.5). Utan raster ligger lektionerna dikt mot varandra, och det är inte det en schemaläggare ser i en skola.
4. Öppna **Schemaläggning › Grundschema**. Brädet ska vara tomt, med knappen **Att lägga 86** och texten *0 av 86 lektioner lagda*. Står där ett annat tal, stanna och skriv upp det: demoskolan är då inte i startläget.
5. **Förkontroll, som inte skriver något.** Tryck **Lägg det som går**, välj **En årskurs** och **Årskurs 7**, tryck **Föreslå** och läs svaret, och tryck sedan **Kasta**. Förväntat med ramtiden ovan (mätt tre gånger, med nya id:n varje gång): *Lade 38 av 44. Ingenting annat flyttades.* och under **Blev över** *6 fick ingen ledig tid med det som ligger.* Står där *Lade 44 av 44*, och ingen **Blev över**, är ramtiden för rymlig: smalna den (08:00–13:00 gav talen ovan), återställ demoskolan och börja om. Talen kan skilja något om koden har ändrats sedan dess; det som ska stämma är att **något** blir över.

Före provet, som tabellägare (läser bara; i provmiljön `docker exec -i supabase_db_rastra-provmiljo psql -U postgres`), går det att se att startläget är det väntade:

```sql
SELECT g."name", count(r."id") AS poster, sum(r."lessonsPerWeek") AS lektioner
  FROM "StudentGroups" g
  JOIN "TeachingRequirements" r ON r."studentGroupId" = g."id"
 WHERE g."schoolId" = (SELECT "id" FROM "Schools" WHERE "slug" = 'demo-skola')
 GROUP BY g."name" ORDER BY g."name";
-- 7A 8 21, 7B 8 21, 8A 8 21, 8B 8 21, Ma71 1 2
SELECT count(*) AS lektioner_pa_bradet FROM "MasterLessons"
 WHERE "schoolId" = (SELECT "id" FROM "Schools" WHERE "slug" = 'demo-skola');
-- 0
```

### 1.4 Det schemaläggaren får veta, och inte veta

Schemaläggaren får handbokens **3.9, *Ditt första schema***, och **5.3, *Din första timme på brädet***, att läsa före provet, och ingenting annat om hur det ska gå. Hen får veta att provet inte mäter henne: det mäter vägen. Hen får avbryta när som helst, och ska göra det efter **sextio minuter** från första tryck, vad som än är kvar.

Är skolan i *Direkt* och har en publicerad period ställer Rastra en fråga före den första ändring som flyttar eller tar bort publicerade lektioner (DEPLOYMENT §42); i utkastläge ställs den inte. Demoskolan är inte publicerad, så frågan ska inte komma; kommer den ändå, svara **Avbryt** och skriv upp det.

### 1.5 Provskolan, startläget för del B

**I provmiljön** gör `up` Provskolan och `startlage` gör om den; ingenting mer behövs (inloggningen i nästa stycke finns också). *I en annan testmiljö*, den som driftar, med tabellägarens uppkoppling (`DIRECT_URL`):

```bash
npm run db:seed-provskola -- --reset --group-years
```

Det tar några sekunder och gör Provskolan (slug `provskolan`, alla personer på `provskolan.example.com`, ingen inloggning) bredvid demoskolan. Skriptet rör inte demoskolans rader och vägrar en databas som har en person på en riktig adress. `--group-years` ger undervisningsgrupperna ett eget värde i fältet Årskurs. Dialogen räknar en grupps årskurs ur medlemmarnas klasser, så flaggan ändrar inte längre hur mycket som läggs (omkring 94 % med och utan, DEPLOYMENT §35.15); kör med den, som förut.

Skolan har 30 klasser i årskurs 4–9 och 724 lektioner att lägga (**Att lägga 724**), en ramtid 08:15–16:00 med fem minuters växling mellan lektioner, lunch 10:30–13:00 och en stängd eftermiddag för varje lärare. **Inget ligger på brädet**, och ingen ramtid eller rast ska läggas in: skolan är som den är.

**Öppna den i webben.** I provmiljön: logga in som `schemalaggare@provskolan.example.com`; lösenordet skrivs av `up` och av `npm run provmiljo -- status`. *I en annan testmiljö*: Provskolans administratör, `admin@provskolan.example.com`, har ingen inloggning. Skapa en Supabase-användare (en som inte redan hör till demoskolan: en inloggning går in i en andra skola bara genom skolans egen inbjudan, DEPLOYMENT §37) och länka raden som tabellägaren (DEPLOYMENT §7: `"authId"` är den enda länken, och ett fel id ger *No active user profile is linked to this account.*):

```sql
UPDATE "Users" SET "authId" = '<Supabase-användarens id>', "invitedAt" = now(), "updatedAt" = now()
 WHERE "schoolId" = (SELECT "id" FROM "Schools" WHERE "slug" = 'provskolan') AND "role" = 'SCHOOL_ADMIN';
```

Logga in som administratören och öppna **Schemaläggning › Grundschema**. En återställning (`--reset`) tar bort länken tillsammans med raden: länka igen. Gör inte det här i produktion.

## 2. Del A: en årskurs med receptet

Receptet är handbokens 3.9, *Ett utgångsläge på brädet: lägg det som går*, med en årskurs i stället för hela skolan. Använd en klocka som visar sekunder. Skriv i tabellen i avsnitt 5.1 för varje rad.

| Steg | Gör | Skriv upp |
| :-- | :-- | :-- |
| A1 | Öppna **Schemaläggning › Grundschema**. Tryck **Lägg det som går**. | Tiden när dialogen öppnades |
| A2 | Välj **En årskurs** och **Årskurs 7**. | Vad dialogen säger om antalet (*Årskurs 7 (44 kvar)*; Ma71 räknas dit, se 1.2). Dialogen säger inget om omgångar: de kommer först över 160 brickor |
| A3 | Tryck **Föreslå**. Vänta (*Letar tider…*). | Hur lång tid förslaget tog (handbokens uppskattning: högst 20 sekunder; demoskolans tog en halv sekund i gatewayen); texten *Lade X av Y. Ingenting annat flyttades.* med båda talen (förväntat 38 av 44) |
| A4 | Läs svaret: vad som läggs (*Visa de N lagda*), och under **Blev över** vad som inte går och varför. | Hur lång tid det tog att läsa, vad du förstod att göra av det, och antalet på varje rad under **Blev över** (förväntat: *6 fick ingen ledig tid med det som ligger.*) |
| A5 | Tryck **Ta in i schemat**. | Hur lång tid det tog tills dialogen stängdes och en ruta sade *Lade och låste N lektioner …*, och N. Rutan har en knapp **Ångra**: tryck inte på den |
| A6 | Läs knappen **Att lägga** och texten *X av 86 lektioner lagda*. | Båda talen. Antalet lagda är det Rastra lade; **Att lägga** är det som är kvar av hela skolan |
| A7 | Öppna **Att lägga** (listan). Läs hur brickorna som blev över i årskurs 7 sägs (ämne, klass, lärare, *ingen ledig tid*). | Antalet som blev över i årskurs 7, och hur många som säger *ingen ledig tid* |
| A8 | Öppna **Lägg det som går** igen, välj **En årskurs** 7, bocka **Får lektioner som redan ligger flyttas?** och tryck **Föreslå**. Tryck **Kasta**. | Tiden; hur många som lades (förväntat: inga, och inga flyttade: veckan är full, mätt), och om du hade väntat dig fler |

Alla tider i A3 och A5 är **väntan**, inte arbete. I demoskolan är de några sekunder: de säger inget om en skola med hundratals brickor (DEPLOYMENT §35). Skriv upp också när du kände att du inte visste vad du skulle göra härnäst, och vad som fick dig att gå vidare.

## 3. Del B: hela skolan, omgångarna och det som blev över, i Provskolan

Provskolan (1.5) i startläget. Receptet är handbokens 3.9 med **Hela skolan**. Det här är det demoskolan inte kan visa: dialogen går i omgångar, och det blir en riktig rest. Skriv i tabellen i avsnitt 5.1 för varje rad. Talen som står som förväntade är **intervall** ur DEPLOYMENT §35.15 (körningarna skiljer några procentenheter, eftersom skolans id:n slumpas), och tiderna där är tjänsternas och inget mått på en människa.

### 3.1 Hela skolan i omgångar

| Steg | Gör | Skriv upp |
| :-- | :-- | :-- |
| B1 | Tryck **Lägg det som går**, välj **Hela skolan**. | Vad dialogen säger om antalet brickor och omgångar (förväntat: 724 brickor, **sex omgångar**, årskurs 9 först) |
| B2 | Tryck **Föreslå omgång 1 av …**. Vänta. | Hur lång tid förslaget tog; *Omgång 1: lade X av Y* (omgång 1 är årskurs 9, 126 brickor: förväntat 100–120 lagda); vad som sägs om det som inte lades |
| B3 | Tryck **Ta in i schemat**. Gör B2 och B3 för varje omgång, till den sista. | Hur lång tid varje *Ta in* tog, X av Y för varje omgång, och när dialogen säger att alla omgångar är gjorda. Tryck inte **Ångra omgång** |
| B4 | Läs **Att lägga** och texten *X av 724 lektioner lagda*. | Båda talen (förväntat omkring 94 % lagda: 678–688, sedan klassernas och gruppernas årskurs är satt) |
| B5 | Tryck **Föreslå det som blev över** en gång. Kasta förslaget om det inte lägger något. | Hur många brickor förslaget lade, och tiden. Allt som omgångarna lagt är **låst**, så ett nytt förslag har inget nytt att pröva: skriv upp vad du ser |
| B6 | Läs listan **Blev över**, per årskurs. | Hur många som blev över i varje årskurs, och hur många som säger *ingen ledig tid* och *ingen ledig sal* (förväntat 36–46 allt som allt, de flesta i årskurs 8 och 9 och några i årskurs 4; mest *ingen ledig tid*) |

### 3.2 Kedjan, med omgångarna olåsta

Det som lagts med brickor är låst, och en kedja flyttar aldrig en låst lektion. Dialogen säger det under varje bricka där bara låsta lektioner håller tiden, och har en knapp för det.

| Steg | Gör | Skriv upp |
| :-- | :-- | :-- |
| B7 | Under en bricka som blev över står *I vägen:* och meningen *Inget av det här går att lägga med lektionerna låsta*. Tryck knappen under meningen (**Lås upp omgången**), som lämnar omgångarnas lektioner till motorn och slår på **Får lektioner som redan ligger flyttas?**. | Vad dialogen sa om lektionerna i vägen, och om du förstod vad knappen gör |
| B8 | Tryck **Föreslå det som blev över** igen och läs svaret: vad som läggs och vilka lektioner som flyttas. Tryck **Ta in i schemat**. | Tiden; hur många som lades och hur många lektioner som flyttades (mätt i en körning: omkring en tredjedel av det som blev över lades, 13 av 39 med 22 flyttade; inget exakt förväntat), och om du förstod att något flyttades |

### 3.3 Det som blev över, för hand

Nu är det mesta av skolan lagt och resten ligger under **Att lägga**. Finns inget kvar har något gått annorlunda än i §35.15: skriv upp det, och stanna. Lägg det för hand, i den ordning du själv väljer, med det handboken ger dig: **Möjliga tider** (var en bricka kan stå), **Gör plats** på en upptagen tid (5.3), och att flytta en lektion du själv ser står i vägen. Räkna inte med att allt går: en del är **omöjligt** att lägga för hand, och då är provet att brädet säger det på ett sätt som går att förstå.

| Steg | Gör | Skriv upp |
| :-- | :-- | :-- |
| C1 | Välj en bricka under **Att lägga** som blev över i B. Starta klockan. | Vilken bricka (ämne och klass, inga namn), och varför den blev över enligt listan |
| C2 | Lägg den: dra den till en tid som **Möjliga tider** visar, eller använd **Gör plats** (med skärmläsare: välj brickan och lägg den med tangentbordet, S12). | Hur lång tid det tog; antalet handlingar (drag, klick, tangenttryck räknas inte, men ett steg som ångras gör det); om brädet nekade en flytt, och med vilket skäl |
| C3 | Upprepa C1–C2 för brickor ur det som blev över, tills **tjugo** är lagda **eller** tills sextio minuter har gått sedan B1. | En rad per bricka, i den ordning du tog dem. Blev någon **omöjlig** att lägga för hand: vilken, och vad stod i vägen |
| C4 | Tryck **Kontrollera veckan** på Generera-sidan, eller läs *Visa vilka* bredvid antalet konflikter. | Antalet konflikter, och om någon uppstod av det du gjorde för hand |
| C5 | Spara en version (5.5) med namnet *provplan*. Publicera **inte**. | Att versionen finns |

Det som provet ger är tre tal: **tid för varje förslag och för varje *Ta in*** (A3, A5, B2, B3), **vad som blev över** (A7, B6) och **tid för resten för hand** (C3, per bricka och i summa), tillsammans med orden schemaläggaren använde om det som var svårt.

## 4. Skärmläsartest av brädet, listan och dialogerna

Det automatiska provet ger redan mycket: axe granskar sidan, och tillgänglighetsträdet för **Grundschema** är sparat (`web/e2e/aria-baselines/admin-schema.yml`). Det som en människa ska avgöra är om det skärmläsaren **säger** går att förstå, om ordningen känns rimlig och om uppgiften går att slutföra. Förberedelser, kombinationer av skärmläsare och webbläsare, vanliga kommandon och hur protokollet fylls i står i [skarmlasartest.md](skarmlasartest.md): gör som där, med **minst två** av kombinationerna (NVDA med Firefox eller Chrome på Windows, VoiceOver med Safari på macOS), och spela in skärmen med ljud.

Gör **hela avsnitt 2 (i demoskolan, 1.3) och 3 (i Provskolan, 1.5)** med skärmläsaren, med tangentbordet, och med skolorna i startläget. Det är en annan person och en annan körning än den vid brädet. Stanna efter sextio minuter, som där.

**Det som är sparat som ett träd, och det som inte är det.** Brädets namn nedan är hämtade ur det sparade trädet (och ändras bara med det). Dialogerna för *Lägg det som går* och *Gör plats* har sparade träd (`web/e2e/aria-baselines/dialog-lagg-det-som-gar.yml`, `dialog-lagg-det-som-gar-forslag.yml`, `dialog-gor-plats.yml`), men varken de eller listan *Blev över* har provats med en skärmläsare av någon, så för dem står inga ord i kolumnen *Ska höra*: skriv ner vad som sägs, ordagrant, och bedöm mot de tre sakerna under tabellen.

| Steg | Gör | Ska höra |
| :-- | :-- | :-- |
| S1 | Öppna Grundschema och lista rubriker och landmärken | Rubrik nivå 1 "Grundschema", landmärket huvudinnehåll |
| S2 | Gå till knapparna ovanför brädet | Knapparna "Lägg till lektion", "Versioner", "Fler åtgärder", "Publicera till kalender", (i utkastläge) "Utkast: N ändringar ej publicerade", "Ångra" och "Gör om" (de två sista avstängda när inget kan ångras), "Grupper", "Lärare" och "Salar" med sitt val, och väljarna (kombinationsrutorna) "Vy" och "Färg" |
| S3 | Gå till **Att lägga** | Knapp "Att lägga" följd av antalet, och texten "X av Y lektioner lagda" bredvid; sedan knapparna "Lägg det som går", "Veckor" och "Lektionstid" |
| S4 | Tryck Retur på **Att lägga** (listan med brickorna) | *Skriv ner:* vad som öppnas, var fokus hamnar, hur varje bricka läses (ämne, klass? tid? skäl?), och om listan går att ta sig igenom med tangentbordet |
| S5 | Gå till **Lägg det som går** och tryck Retur | *Skriv ner:* rollen "dialog" och dess namn, var fokus hamnar, och om en användare utan syn kan veta att en dialog har öppnats |
| S6 | Välj **En årskurs** och årskurs 7 | *Skriv ner:* hur valet och dess läge sägs (valt, inte valt), och om antalet brickor (*Årskurs 7 (44 kvar)*) sägs när det ändras |
| S7 | Tryck **Föreslå** och vänta | *Skriv ner:* om väntan sägs (att något pågår), när den slutar, och hur resultatet sägs; **om resultatet aldrig sägs och bara syns, är det en avvikelse** |
| S8 | Tryck **Ta in i schemat** | *Skriv ner:* hur det sägs att lektionerna är lagda (rutan *Lade och låste N lektioner …*, som försvinner efter en stund), och vad fokus gör |
| S9 | Dialogen stängs av **Ta in i schemat** (S8). Gör S5–S7 en gång till och tryck **Kasta** | Fokus går tillbaka till knappen **Lägg det som går**, i båda fallen. Skriv ner om den gör det, och annars var den hamnar. Skriv också ner hur **Blev över** (A4) sägs, och rutans knapp **Ångra** (tryck inte på den) |
| S10 | Gå in i brädet och till en lektion | Knapp med dag, tid, ämne, klass, lärare och sal i namnet, i formen "Måndag 08:10–09:10, Svenska 7A · <lärare> Sal 101" (formen är den sparade; innehållet är demoskolans) |
| S11 | Tryck Mellanslag på en lektion, flytta med pilarna, tryck Retur | Raden under veckan läses upp efter varje tangent och säger vad som hände (skarmlasartest.md 1.3) |
| S12 | Tryck Mellanslag på en bricka ur **Att lägga**, eller välj den, och sök en tid med **Möjliga tider** | *Skriv ner:* om det går att veta var brickan **kan** stå utan att se brädet, och hur det sägs |
| S13 | Släpp en lektion på en upptagen tid, så att **Gör plats** erbjuds | *Skriv ner:* hur erbjudandet sägs, vad som flyttas, och om valet går att göra och ångra |

**Tre saker att bedöma för varje steg där det står *skriv ner*.** Hörs **rollen** (knapp, dialog, flik), **namnet** och **tillståndet** (valt, avstängt, antal)? Är **ordningen** den du väntar dig, och flyttar **fokus** dit du väntar dig, också när en dialog stängs? **Går uppgiften att slutföra** utan att se skärmen? Skriv också upp det manuset inte frågar efter: ett meddelande som aldrig sägs, något som läses två gånger, ett fokus som hoppar till sidans början.

## 5. Protokollet

Fyll i **en tabell per körning** (en schemaläggare, en körning med skärmläsare, en med VoiceOver och en med NVDA). Spara protokollen och inspelningarna **utanför kodförrådet**, som är publikt, där huvudmannen sparar sitt tillgänglighetsarbete. Det som kommer tillbaka till Rastra är **talen och orden**: inga skolnamn, kommunnamn, personnamn, bilder av skärmen med riktiga uppgifter, eller namn på någon som deltog.

### 5.1 Tidsraderna

| Rad | Start | Slut | Sekunder | Väntan eller arbete | Brickor föreslagna | lagda | Kvar att lägga | Anm. |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| A3 Föreslå, årskurs 7 | | | | väntan | | | | |
| A5 Ta in, årskurs 7 | | | | väntan | | | | |
| A8 Föreslå igen med *Får flytta*, årskurs 7 | | | | väntan | | | | |
| B2 Föreslå, omgång 1 (en rad för varje omgång) | | | | väntan | | | | |
| B3 Ta in, omgång 1 (en rad för varje omgång) | | | | väntan | | | | |
| B5 Föreslå det som blev över | | | | väntan | | | | |
| B8 Föreslå det som blev över med omgångarna upplåsta | | | | väntan | | | | |
| B8 Ta in | | | | väntan | | | | |
| C3 Resten för hand, bricka 1 | | | | arbete | | | | |
| C3 Resten för hand, bricka 2 | | | | arbete | | | | |
| C3 … en rad för varje bricka | | | | arbete | | | | |
| C3 Summa, resten för hand | | | | arbete | | | | |
| Hela provet, från A1 | | | | | | | | |

### 5.2 Det som ska sägas med ord

- Vad blev över i A och i B, och varför, enligt listan (A7, B6)? Stämde det med det du såg när du lade det för hand?
- Vilken bricka var svårast, och vad gjorde den svår? Fanns en bricka som inte gick att lägga för hand, och i så fall vad stod i vägen?
- Förstod du svaren i dialogen (A4)? Vad hade du velat att den sa?
- Var det något du letade efter i handboken (3.9 eller 5.3) som inte stod där, eller som stod fel?
- Skärmläsning: för varje steg S4–S9 och S12–S13, vad sades, och vad saknades (avsnitt 4)?

### 5.3 Det som ändras om provet visar något

Provet ändrar ingenting av sig självt. Det som visas går till den som planerar Rastra, som lägger det mot det uppmätta: tiderna och talen mot DEPLOYMENT §35.11–35.13, orden mot handbokens 3.9 och 5.3, och det skärmläsaren inte sa mot ett sparat träd för dialogerna (som idag saknas).
