# Provmiljön: Rastra på den egna datorn, för provet av första schemat

Det här är miljön där [provplanen](provplan-forsta-schemat.md) körs: en schemaläggare lägger en årskurs i demoskolan (del A) och en hel skola i Provskolan (del B), och en person med skärmläsare gör samma sak. Miljön är hela Rastra på **en dator**, med demoskolan, Provskolan och en inloggning för schemaläggaren i var och en, startad med **ett kommando** och stängd med ett till. Den som provar behöver inte oss, ingen Supabase-användare att göra för hand och ingen databas att sätta upp. **Vem gör vad:** avsnitt 1–2 (installera, starta) kräver att någon som kan använda en terminal gör iordning datorn en gång; den som provar i webben behöver bara avsnitt 3–5.

**Vad den är, och inte är.**
- Allt är påhittat: skolorna, personerna och deras adresser (`example.com`, som ingen brevlåda finns bakom). Rastra skickar ingenting härifrån: varken mejl, push eller data till en tjänst utanför, och verktygen körs utan användningsstatistik (`DO_NOT_TRACK`, `NEXT_TELEMETRY_DISABLED`). Det som går ut är Dockers hämtning av avbilder och Supabase CLI:s sökning efter en ny version, som de brukar. Webben (3000) och motorn (8000) lyssnar bara på datorns egen adress. **Gatewayen (4000) och Supabase (54421, 54422) gör det inte:** Node och Docker öppnar dem på alla datorns nätverk, så andra på samma nätverk når dem så länge miljön går, och både databasens lösenord och Supabases lokala nycklar är de kända standardvärdena. Det är påhittad data, men kör inte miljön på ett öppet nätverk (ett kafé, ett gästnät) utan stäng av nätverket under provet, eller sätt på datorns brandvägg.
- Den är **aldrig produktionen**: skriptet läser databasens adress ur den lokala Supabase och ur inget annat, och kan inte peka på en annan databas.
- Inga bakgrundsjobb går (gallring, nattjobb, synk, rapportering): inget i miljön ändras av sig självt. Det som provet visar är det en människa gör.
- Det går inte att få ett nytt lösenord med mejl (*Glömt lösenordet?*) eller att bjuda in någon: det skulle kräva en brevlåda. Lösenorden står i `status` (nedan).

## 1. Det som behövs på datorn

| Vad | Varför | Kontroll |
| :-- | :-- | :-- |
| **Docker**, igång (Docker Desktop, eller en motor som svarar) | Supabase (databasen, inloggningen) och motorn körs i containrar | `docker info` |
| **Supabase CLI** | startar den lokala Supabase | `supabase --version` (`brew install supabase/tap/supabase`, eller [supabase.com/docs/guides/local-development/cli/getting-started](https://supabase.com/docs/guides/local-development/cli/getting-started)). **Provad med 2.115.0.** En nyare version (det finns 3.x) är inte provad och kan kräva en ändrad `config.toml` eller svara annorlunda på `supabase status`: stannar `up` på Supabase, säg vilken version du har |
| **Node 24 eller senare**, med npm. Helst 24.22 eller senare: äldre versioner av 24 kan krascha någon enstaka gång (SIGSEGV i skräpsamlaren) | gatewayen, webben och skripten | `node --version` |
| Rastras kod, med paketen hämtade | | `npm ci` och `npm ci --prefix web`, en gång, i repots rot |

Plats: avbilderna är omkring 2,7 GB (Supabases databas 1,8 GB, motorn 0,6 GB, resten omkring 0,3 GB). Portar som måste vara lediga: 3000 (webben), 4000 (gatewayen), 8000 (motorn) och 54421–54422 (Supabase; inte Supabases egna 54321–54329, så en egen `supabase start` krockar inte). **Provad på macOS.** På Windows: kör allt i WSL 2 med Docker Desktop.

## 2. Starta

I repots rot (mappen där filen `package.json` ligger; i Terminal: `cd` och mappens sökväg):

```bash
npm run provmiljo -- up
```

Det gör, i den här ordningen (och säger det medan det går): startar Supabase; gör API-rollen (DEPLOYMENT §3); kör Rastras migreringar; gör demoskolan och Provskolan om de saknas; gör en inloggning för schemaläggaren i var och en; bygger och startar motorn (Docker), gatewayen och webben. Sist skriver det var man loggar in:

```
Webben:  http://localhost:3000  (öppna den här, på samma dator)
Logga in som schemaläggare, i den skola du ska prova:
  Demo Skola  schemalaggare@demo-skola.example.com   lösenord …
  Provskolan  schemalaggare@provskolan.example.com   lösenord …
```

**Hur lång tid det tar.** Mätt på den dator där det skrevs, med Docker-avbilderna redan hämtade: 76 sekunder från en tom databas, och 12 sekunder när miljön redan är gjord (`up` igen) eller 37 när den är stoppad med `down`. **Första gången** hämtar Docker avbilderna och bygger motorn; den tiden beror på nätet och är inte mätt.

`up` kan köras igen när som helst: det som redan finns lämnas, det som inte körs startas, motorn, gatewayen och webben startas om. Har koden ändrats sedan sist byggs gatewayen om av sig själv. Webben byggs om bara när adresserna den bygger in ändras, och motorn bara om avbilden saknas: efter en ändring i webbens eller motorns kod bygger `up --bygg` om allt.

## 3. Logga in och prova

Öppna `http://localhost:3000` i en webbläsare **på samma dator**, och logga in som schemaläggare i den skola provet gäller. Personen är en schemaläggare (handbokens 2.2): hen skriver Planering, Schemaläggning, Publicering och Drift, och kan alltså göra allt i planen. Hen läser inte tjänst % och nedsättning och beslutar inte om dataskydd, och inget av det hör till provet.

Lösenorden skapas första gången och sparas i `.provmiljo/inloggningar.json` (utanför git, bara läsbar för dig). De skrivs ut av `up` och av:

```bash
npm run provmiljo -- status
```

som också säger vad som körs och vad som inte gör det.

- **Del A** (en årskurs, avsnitt 2 i planen) görs i **Demo Skola**.
- **Del B** (hela skolan, avsnitt 3) görs i **Provskolan**.
- Skärmläsartestet (avsnitt 4) gör båda, med samma två inloggningar.

## 4. Startläget före varje prov

Planen börjar i ett bestämt läge: inget på brädet, och för demoskolan ingen ramtid och ingen rast (planens 1.3 lägger in dem **som en människa i webben**, eftersom det är en del av vad som provas). Det första `up` ger det läget. **Före varje nytt prov, för varje ny person som provar:**

```bash
npm run provmiljo -- startlage
```

Det gör om båda skolorna från början (demoskolans återställning, `npm run db:reset-demo -- --yes`, och Provskolans, `npm run db:seed-provskola -- --reset --group-years`), lägger tillbaka inloggningarna (med samma lösenord). **Den som är inloggad i webben loggas ut:** logga in igen. Allt som lagts på brädet, alla ramtider och raster och alla sparade versioner är borta. Det tar några sekunder.

Sedan gör schemaläggaren planens 1.3, steg 1–5 (**Vad kom in**, ramtiderna 08:00–13:00, rasten 09:30–09:50 och förkontrollen) i webben, som planen säger. Provskolan behöver ingen sådan förberedelse: den har sin ramtid, sin lunch och sina stängda eftermiddagar från början (1.5).

## 5. Under provet

- **Kör inte `npm run dev:web` eller `npm run start:dev`** i samma mapp medan miljön går: de skriver till samma `web/.next` och `dist` som miljöns webb och gateway, och en av dem slutar fungera.
- **Gör inget i terminalen** medan en människa provar, och stäng inte webbläsaren om du inte ska: webben och gatewayen är processer i bakgrunden som lever tills du säger `down`.
- Hänger något: ladda om sidan. Hjälper inte det: `npm run provmiljo -- status` säger vad som inte körs, och `npm run provmiljo -- up` startar det. Loggarna ligger i `.provmiljo/loggar/` (`api.log`, `web.log`, och byggloggarna).
- **Tiderna i planen är tjänsternas på den här datorn**, med de andra program som går på den. En dator med mycket annat igång ger längre tider än en på egen hand; skriv upp det om den inte var ensam. De är inget mått på en skolas, där gatewayen och motorn står på egna maskiner (DEPLOYMENT §35).
- Motorn har en minut på sig för en lösning här (produktionens är nio). *Lägg det som går* använder den inte, men *Fråga motorn* och *Generera* gör det.

## 6. Stänga

```bash
npm run provmiljo -- down            # stänger allt; databasen och inloggningarna finns kvar till nästa up
npm run provmiljo -- down --rensa    # stänger allt och raderar databasen, inloggningarna och det som sparats
```

`down --rensa` raderar bara miljöns **egna** volymer, vid namn: de som Docker listar med Supabase-projektet `rastra-provmiljo` som etikett och som heter `supabase_<tjänst>_rastra-provmiljo` (hos oss `supabase_db_rastra-provmiljo`). Står något annat i listan raderas ingenting. Andra lokala Supabase på datorn, med egna projekt-id och volymer, rörs aldrig, och skriptet vägrar köra under något annat projekt-id än `rastra-provmiljo` (det står i `scripts/provmiljo/supabase/config.toml`; en `SUPABASE_*` i skalet når inte Supabase CLI, och en `.env` i Supabase-mappen gör att skriptet vägrar köra, eftersom CLI:n annars låter dem gå före filen). **Motorns avbild** (`rastra-provmiljo-solver`) lämnas kvar, så att nästa `up` inte bygger om den; vill du ha bort den: `docker rmi rastra-provmiljo-solver`.

## 7. När något inte går

| Det som sägs | Det beror på | Gör |
| :-- | :-- | :-- |
| *Det här saknas på datorn: …* | något under 1 saknas | gör det som står, kör om |
| *Porten används av något annat: 3000 (webben) …* | en annan körning eller ett annat program har porten | stäng det; en egen körning av miljön stängs med `down` |
| `all predefined address pools have been fully subnetted` (av Supabase) | Docker har slut på nätverksadresser, eftersom många gamla projekt har kvar sina nätverk | ta bort ett nätverk du **vet** att ingen använder, vid namn (`docker network ls`, sedan `docker network rm <namn>`), eller utvidga Dockers `default-address-pools` i dess inställningar, och kör om. Kör **inget** kommando som städar allt i Docker: det rör också andra projekts nätverk och volymer |
| *Gatewayen/Webben gick inte att bygga* | koden går inte att bygga | läs bygglogg i `.provmiljo/loggar/`; är det paketen: `npm ci` och `npm ci --prefix web` |
| *Migreringarna gick inte att köra* efter ett avbrutet första `up` | en migrering stannade mitt i | `down --rensa` och `up` igen: databasen är påhittad och görs om på en minut |
| webben laddar inte, eller en sida visar ett fel | gatewayen, webben eller Supabase körs inte (efter `down`, eller en omstart av datorn) | `status`, sedan `up`; logga in på nytt |

## 8. Hur den är byggd

För den som ska ändra den:

- `scripts/provmiljo/provmiljo.ts` (`npm run provmiljo`) gör allt ovan. Det som är beslut och inte fönsterhantering (portar, nycklar, miljön för gatewayen och webben, inloggningarna, lösenorden) ligger i `src/operator/provmiljo.ts`, med `provmiljo.spec.ts`.
- Supabase är CLI:ns lokala stack med bara det Rastra använder: databasen, inloggningen (med Rastras egen krok `sign_in.custom_access_token_hook`, som lägger skolan i åtkomstbeviset) och PostgREST, som webben talar med. Konfigurationen är `scripts/provmiljo/supabase/config.toml`; Supabase körs på 54421–54422 och låter ingen göra ett eget konto: kontona gör skriptet.
- **Eget projekt-id, och inget annat.** Före varje kommando läser skriptet `project_id` ur `config.toml` och vägrar om det inte är exakt `rastra-provmiljo`: en dator kan ha någons egna lokala Supabase (med egna volymer), och att starta, stoppa eller radera under deras id vore att röra deras databas. Skriptet kör inga globala städkommandon i Docker, och tar bara bort det det själv gjort, vid namn: motorns container (`rastra-provmiljo-solver`) och projektets volymer. Supabase CLI körs från Supabase-mappen, utan någon `SUPABASE_*` i miljön och med `--project-id`: CLI:n låter `SUPABASE_PROJECT_ID` och en `.env` gå före `project_id` i `config.toml`, som vakten läser.
- Migreringarna är Prismas och körs som tabellägaren (`postgres`); gatewayen går som `app_authenticated` (DEPLOYMENT §3), så radsäkerheten gäller som i produktion.
- Webben byggs för produktion (`next build`, `next start`), inte i utvecklarläge: det är den en människa med skärmläsare ska möta, utan utvecklarens ruta och ändringsvakt. De adresser den bygger in (Supabase, gatewayen) sparas, och ett ändrat värde bygger om den.
- Inloggningen är en riktig Supabase-användare med lösenord, och en person i skolan med profilen schemaläggare vars `authId` är användarens id: den enda länken (DEPLOYMENT §7). Demoskolans egen administratör (`admin@…`) och Provskolans får ingen inloggning.
- Gatewayens `*_BACKGROUND`-strömbrytare står alla på `off` (`BACKGROUND_SWITCHES`); en ny sådan som läggs till i `src/config/env.validation.ts` fäller specen tills den står med.
