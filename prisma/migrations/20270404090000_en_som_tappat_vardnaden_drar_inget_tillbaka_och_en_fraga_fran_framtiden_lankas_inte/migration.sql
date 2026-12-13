-- Två försvar på djupet i databasen, båda i en funktionskropp (omgång 17, V2b; uppfoljningar-16 `g500 L-3` och `g676 L-2`).
--
-- 1. DEN SOM TAPPAT VÅRDNADEN DRAR INTE TILLBAKA EN ANSÖKAN (g500 L-3).
--
-- Databasdörren för att dra tillbaka en ledighetsansökan (app.leave_request_withdraw, 20270315090100) frågade om den som ansökte var den som
-- ringde (`requestedById = me`), men inte om hen fortfarande läser ansökan: en vårdnadshavare vars vårdnad har tagit slut (länken till eleven borta,
-- eller någon av dem avaktiverad) kunde dra tillbaka vad hen ansökte medan vårdnaden fanns. Gatewayen skyddar med ett 404 (vårdnadshavarens
-- läsarm ser inte raden längre, så findUnique hittar den inte), och API-rollen skriver bara genom tjänsterna: det är ett försvar på djupet, inget hål i drift.
--
-- Nu frågar dörren, för en vårdnadshavare, samma sak som de andra dörrarna som K6b (20270402090000) lade den frågan i: app.leave_custody_open, länken
-- och båda personerna aktiva (app.ack_receipt_open) och eleven inte myndig. Det sista är det som dörren redan nekade (en vårdnadshavare skriver inte
-- en myndig elevs ledighet, inte heller vad hen själv ansökte); `leave_custody_open` frågar det också, så villkoret ersätter det gamla och
-- det är inget som släpps in. En elev, en lärare och en administratör som ansökte rörs inte: frågan gäller bara vårdnadshavaren.
--
-- 2. EN FRÅGA SOM LIGGER FÖR LÅNGT FRAM LÄNKAS INTE (g676 L-2).
--
-- consent_asks_guard (20270329090000) kräver att en fråga som länkas till en samtyckeslista är ny: skriven högst tio minuter före länkens tid
-- (databasens klocka). Den hade ingen övre gräns, så en fråga daterad ett år fram passerade (`createdAt >= clock_timestamp() - 10 minuter`), och
-- 20270329090000 sa med flit att en API-klocka före databasens inte spelar någon roll. Det var den enda vägen förbi: bara en skrivare som sätter
-- `createdAt` själv kan göra det, och ConsentService.ask skriver frågan med API:ets klocka.
--
-- Nu gäller marginalen åt båda håll: frågan är ny när den skrevs mellan tio minuter före och tio minuter efter länkens tid. Samma tio minuter av
-- samma skäl som före (API:ets och databasens klockor går inte exakt lika, och en klockskillnad i sekunder är det vanliga); en API-klocka som går
-- mer än tio minuter före nekas nu som en som går mer än tio minuter efter, med samma 422 (CONSENT_ASK_NOT_NEW), som syns på en gång och inte
-- som ett samtycke som skrivs fel. En länk som redan finns frågas inte om (nyckeln nekar den, som förut). Avsnitt 432 i RLS-sviten höll en timme fram som
-- ny (`-1 hour`): det är nu nekat, och fäst åt båda håll med en halv minut åt vardera.
--
-- BARA TVÅ FUNKTIONSKROPPAR byts, var och en genom en exakt ersättning av den text som ska bort i den kropp som står i databasen (CREATE OR REPLACE
-- bevarar ägare, GRANT, kommentar och triggrar). Står inte texten där, en gång, stannar migreringen med namnet på funktionen, så att
-- en kropp som ändrats sedan den här skrevs inte skrivs över av en gammal kopia. Ingen tabell låses och inga rader ändras.

DO $$
DECLARE
  def text;
  old_text text;
  new_text text;
  hits integer;
BEGIN
  -- app.leave_request_withdraw: the guardian who still has custody.
  def := pg_get_functiondef('app.leave_request_withdraw(uuid)'::regprocedure);
  old_text := $o$     AND NOT (app.current_user_role() = 'GUARDIAN' AND app.pupil_has_come_of_age(r."studentId", school));$o$;
  new_text := $n$     -- Custody (20270404090000): a guardian who no longer reads the pupil (the link gone, a person inactive, or the pupil of age) takes back nothing,
     -- also what they filed themselves while they did. The gateway's 404 is the same rule; leave_custody_open asks the pupil of age too.
     AND NOT (app.current_user_role() = 'GUARDIAN' AND NOT app.leave_custody_open(me, r."studentId", school));$n$;
  hits := (length(def) - length(replace(def, old_text, ''))) / length(old_text);
  IF hits <> 1 THEN
    RAISE EXCEPTION 'app.leave_request_withdraw har ändrats sedan migreringen skrevs: den text som ska bytas står % gånger, inte en. Inget har ändrats. Läs funktionens nuvarande kropp (pg_get_functiondef) och anpassa migreringen; prisma migrate deploy svarar P3009 tills prisma migrate resolve --rolled-back 20270404090000_en_som_tappat_vardnaden_drar_inget_tillbaka_och_en_fraga_fran_framtiden_lankas_inte har körts', hits;
  END IF;
  EXECUTE replace(def, old_text, new_text);

  -- app.consent_asks_guard: the question is new on both sides of the link's time.
  def := pg_get_functiondef('app.consent_asks_guard()'::regprocedure);
  old_text := $o$q."createdAt" >= clock_timestamp() - interval '10 minutes'$o$;
  new_text := $n$q."createdAt" >= clock_timestamp() - interval '10 minutes'
          -- And not further ahead than that (20270404090000): the question's own time is the API's, and a clock that runs ten minutes fast is refused as one
          -- that runs ten minutes slow is; a question dated a year ahead is no question of this moment (g676 L-2).
          AND q."createdAt" <= clock_timestamp() + interval '10 minutes'$n$;
  hits := (length(def) - length(replace(def, old_text, ''))) / length(old_text);
  IF hits <> 1 THEN
    RAISE EXCEPTION 'app.consent_asks_guard har ändrats sedan migreringen skrevs: den text som ska bytas står % gånger, inte en. Inget har ändrats. Läs funktionens nuvarande kropp (pg_get_functiondef) och anpassa migreringen; prisma migrate deploy svarar P3009 tills prisma migrate resolve --rolled-back 20270404090000_en_som_tappat_vardnaden_drar_inget_tillbaka_och_en_fraga_fran_framtiden_lankas_inte har körts', hits;
  END IF;
  EXECUTE replace(def, old_text, new_text);
END
$$;
