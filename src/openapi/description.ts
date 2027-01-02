import { AREA_LABELS, PROFILE_LABELS } from '../auth/admin-areas';
import { EnvironmentVariables } from '../config/env.validation';
import { SCHOOL_HEADER } from '../auth/school-choice';
import { PER_LOGIN as PER_LOGIN_ANALYSIS } from '../analysis/analysis-throttler.guard';
import { PER_LOGIN_RUN_READS } from '../first-schedule/first-schedule-throttler.guard';
import { PER_LOGIN as PER_LOGIN_SCHOOL_DAY } from '../school-day/school-day-throttler.guard';
import { PER_LOGIN_INVITATIONS } from '../users/invitation-throttler.guard';
import { PER_LOGIN as PER_LOGIN_MY_SCHOOLS } from '../users/per-login-throttler.guard';

/**
 * The prose of the OpenAPI document (info.description and the pieces the
 * operations point to). Written in Swedish with the standards' own English
 * words kept (Bearer, JWT, ISO 8601, UUID, the header names), and an English
 * summary at the end for tools and readers who stop at the first language.
 *
 * What can be read from the code is read from it, so that the text and the
 * gateway change together: the administrator profiles and areas from
 * src/auth/admin-areas.ts, the school header from src/auth/school-choice.ts,
 * the default rate limit from the environment schema. The rest is stated here
 * and kept true by a test over the document (test/openapi-document.openapi-spec.ts).
 */

/** The header that names the school, as the clients write it. */
export const SCHOOL_HEADER_NAME = 'X-School-Id';

const profiles = Object.values(PROFILE_LABELS)
  .map((label) => `**${label}**`)
  .join(', ');
const areas = Object.values(AREA_LABELS)
  .map((label) => `**${label}**`)
  .join(', ');
const defaults = new EnvironmentVariables();

/** The routes whose `x-rate-limit` is an address's ceiling (AddressCeiling), and the limit each login has there. */
export const LIMITS_UNDER_A_CEILING: ReadonlyArray<{ path: string; limit: { limit: number; ttl: number } }> = [
  { path: '/api/v1/analysis/', limit: PER_LOGIN_ANALYSIS },
  { path: '/api/v1/first-schedule', limit: PER_LOGIN_RUN_READS },
  { path: '/api/v1/me/schools', limit: PER_LOGIN_MY_SCHOOLS },
  { path: '/api/v1/school-day', limit: PER_LOGIN_SCHOOL_DAY },
  { path: '/api/v1/users/invitations', limit: PER_LOGIN_INVITATIONS },
];
const underACeiling = LIMITS_UNDER_A_CEILING.map(({ path, limit }) => `\`${path}\` ${limit.limit} anrop per ${limit.ttl / 1000} sekunder`).join(', ');

if (SCHOOL_HEADER_NAME.toLowerCase() !== SCHOOL_HEADER) {
  throw new Error(`The documented school header ${SCHOOL_HEADER_NAME} is not the gateway's (${SCHOOL_HEADER}).`);
}

export const API_DESCRIPTION = `
Rastras API för skolans administratörer och för Rastras egna klienter (webben och appen): alla routes under \`/api/v1\`. Beskrivningen är genererad ur gatewayens controllers och DTO-klasser, så att den följer koden; \`docs/api/openapi.json\` i repot är samma dokument.

## Vad som ingår, och vad som inte gör det

- **Ingår:** varje route under \`/api/v1\`.
- **Ingår inte:** SS12000-leverantörerna \`/ss12000/v1\` och \`/ss12000/v2.0\` (de nås med en integrationsnyckel, \`X-API-Key: sp_…\`, och beskrivs i \`docs/integration-api.md\`), de publika routerna under \`/public/v1\` (Schemavisaren, kalenderprenumerationen och inloggningsmetoderna, som nås utan inloggning) och hälsoproberna \`/health\`.

Integrationsnycklar godtas **inte** på \`/api/v1\`.

## Inloggning

Varje anrop bär \`Authorization: Bearer <JWT>\`: den åtkomsttoken som inloggningstjänsten (Supabase) gav personen. Gatewayen verifierar den mot tjänstens publika nycklar och slår upp personens roll hos skolan. Utan giltig token svarar gatewayen 401.

Ett konto kan ha en roll på flera skolor. Skolan anges då med headern \`${SCHOOL_HEADER_NAME}: <skolans UUID>\`; utan den gäller kontots första aktiva roll. Ett skol-id som kontot saknar aktiv roll på ger 403 (\`SCHOOL_NOT_AVAILABLE\`) och ett värde som inte är ett UUID ger 400 (\`SCHOOL_ID_INVALID\`). Valet väljer bara bland kontots egna roller och är ingen behörighet.

Vem som får anropa en route står på varje operation i \`x-roles\`. En administratör har dessutom en profil (${profiles}) som avgör vilka områden hen får ändra (${areas}); en skrivande route anger sina områden i \`x-admin-write\`, och \`decides: true\` betyder att den kräver rektor eller en fullständig administratör. Att läsa är alla administratörers. Databasen håller samma gränser med radnivåsäkerhet (row-level security) under gatewayen, så ett anrop ser bara raderna för den skola det gäller.

## Format

- Datum skrivs \`ÅÅÅÅ-MM-DD\` och tidpunkter som ISO 8601 i UTC (\`2026-09-01T08:15:00.000Z\`). Klockslag inom en skoldag skrivs \`HH:MM\`.
- Id är UUID.
- Förfrågningar och svar är JSON (\`application/json\`), med de undantag som en operation anger. Förfrågningskroppar får vara högst 1 MB.
- Anger en förfrågan ett fält som beskrivningen inte känner, eller ett värde som inte uppfyller fältets regler, svarar gatewayen 400.

## Läsloggen

Varje läsning av personuppgifter skrivs till läsloggen (vem läste vems uppgifter, när och via vilken klient), i samma transaktion som läsningen: kan loggen inte skrivas misslyckas läsningen. Skolans administratör ser loggen under Dataskydd, och \`GET /api/v1/access-log\` är den route som läser den; även den läsningen loggas.

## Hastighetsbegränsning

Gatewayen begränsar anropen per inloggning och route; ett anrop utan inloggning räknas på sin klientadress. Standardvärdet är ${defaults.THROTTLE_LIMIT} anrop per ${defaults.THROTTLE_TTL_SECONDS} sekunder; driftmiljön kan sätta ett annat. Vissa routes har en egen gräns, som står i \`x-rate-limit\` på operationen. Står där \`per: address\` är den ett högt tak för alla på samma adress, och varje inloggning har en lägre gräns: ${underACeiling}. Överskrids en gräns svarar gatewayen 429 med \`Retry-After\`; svaren bär \`X-RateLimit-Limit\`, \`X-RateLimit-Remaining\` och \`X-RateLimit-Reset\`.

## Fel

Alla fel har samma form, \`application/problem+json\` enligt RFC 7807 (schemat \`Problem\`): \`type\`, \`title\`, \`status\`, \`detail\`, \`instance\` (sökvägen) och \`traceId\` (ett id som loggen kan matchas mot), och vid behov \`errors\` (fältvisa valideringsfel), \`code\` (ett maskinläsbart namn att förgrena på) och \`params\` (värdena i kodens mening). Interna detaljer, stackspår och SQL lämnar aldrig gatewayen.

Varje operation listar de fel den kan svara med. 400, 401, 403, 429 och 503 är desamma för varje route bakom vakten. **503** betyder att gatewayen inte kan svara just nu: ingen databasanslutning blev ledig i tid (\`DATABASE_BUSY\`, det enda 503 som bär \`Retry-After\`), eller en tjänst bakom svarar inte, eller en inställning saknas (\`SS12000_SECRETS_NOT_CONFIGURED\`, går inte över av att vänta); \`code\` säger vilket. **404** (det anropet pekar ut finns inte, eller finns inte på den här skolan) och **409** (anropet strider mot hur det står just nu) listas på de operationer där en läsning av källan finner att gatewayens egen kod kan ge dem. Ett fel som bara kastas genom en variabel eller ett gränssnitt hittas inte, så att ett 404 eller 409 saknas på en operation är inget löfte om att den aldrig svarar så; \`code\` säger vilket fel det är och \`params\` bär det som meningen behöver. En del av listningarna på skrivande routes kommer ur den gemensamma felöversättaren (\`rethrowPrismaError\`: en rad som saknas, Prismas P2025, blir 404, och en nyckel som redan finns, P2002, blir 409) och inte ur ett eget kast i just den routen: en route som anropar den listar båda, också när just den skrivningen sällan kan ge dem. Det omvända gäller också: en ändring eller borttagning av en rad som saknas ger 404 genom gatewayens felfilter utan att något kast står på vägen, och det ser läsningen inte; \`DELETE /integration-keys/{id}\` är listad för det med ett undantag, andra kan saknas. Fyra routes svarar 200 med en rapport över raderna (planeringen av prov, importen av elever och av lärare, inbjudningarna) och listar varken 404 eller 409: ett fel på en rad står i rapporten. Därutöver kan varje skrivande route svara 409 \`WRITE_CONFLICT\` när databasen avbryter en ändring för att en annan skrev samtidigt, och 409 när en unik nyckel redan finns; det står inte på varje operation. En rad som tillhör en annan skola svarar 404, aldrig 403.

## Svar

Förfrågningskroppar och frågeparametrar beskrivs ur DTO-klasserna, med deras regler (gränser, format, uppräkningar). Svar beskrivs som JSON-objekt: de är i regel databasens rader eller tjänsternas sammanställningar och har ingen egen klass att läsa ett schema ur. Ett lyckat svar utan \`content\` är ett svar vars innehåll beskrivningen inte säger något om, för att routen saknar typad returtyp (204 är svaret utan innehåll). En route som svarar med en fil (den sätter Content-Disposition eller skriver svaret själv) anges som en fil, \`format: binary\`, och inte som JSON.

## English summary

Rastra's administration API: every route under \`/api/v1\`, generated from the gateway's controllers and DTO classes. Authentication is a Supabase JWT as a Bearer token; the school is chosen with the \`${SCHOOL_HEADER_NAME}\` header when a login has roles at several schools. Dates are ISO 8601, ids are UUIDs, errors are RFC 7807 \`application/problem+json\` (an operation lists the 404 and 409 it can answer, with a \`code\` that says which), and every read of personal data is written to the access log (läslogg). Not covered: the SS12000 providers (\`/ss12000/*\`, integration key), the public routes (\`/public/v1/*\`) and the health probes.
`.trim();

/** The security scheme of the bearer token. */
export const BEARER_DESCRIPTION =
  'Åtkomsttoken (JWT) från inloggningstjänsten, i headern `Authorization: Bearer <token>`. Gäller varje route i dokumentet.';

/** The optional header that names the school. */
export const SCHOOL_PARAMETER_DESCRIPTION =
  'Skolan anropet gäller (skolans UUID), för ett konto med roll på flera skolor. Utan headern gäller kontots första aktiva roll. Ett skol-id kontot saknar aktiv roll på ger 403 `SCHOOL_NOT_AVAILABLE`; ett värde som inte är ett UUID ger 400 `SCHOOL_ID_INVALID`.';
