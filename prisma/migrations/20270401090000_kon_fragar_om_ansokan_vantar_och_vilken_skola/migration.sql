-- Kön frågar om ledighetsansökan fortfarande väntar, och vilken skola mejlet gäller (K6b, omgång 16).
--
-- ## Vad som fanns
--
-- Mejlet och pushen om en ledighetsansökan läggs i den utgående kön (H3, 20270309090000) när transaktionen är committad, och
-- skickas därifrån, normalt inom sekunder men efter ett leverantörsfel upp till en timme senare. Köraden bär notisernas typ och
-- meta och inget om vad som hänt med ansökan sedan dess: en vårdnadshavare som drog tillbaka ansökan, eller en rektor som avslog
-- den, hindrade inte att mentorns "väntar på ditt beslut" eller den andra vårdnadshavarens begäran om samtycke gick ut efteråt
-- (granskningen g500, L-4). Mejlet sa inte heller vilken skola ansökan gällde, och en inloggning kan ha en rad per skola
-- (g491, L-2).
--
-- ## Vad det blir
--
-- Två dörrar för leveransen, båda jobbets: SECURITY DEFINER, fastlåst search_path, EXECUTE för app_authenticated ensam, och
-- den första satsen nekar (OB403) en session som har någon inloggning alls, som köns övriga dörrar. Leveransen kallar dem i en
-- transaktion utan principal.
--
--   * app.outbound_closed_leave_requests(p_school, p_requests): vilka av ansökningarna som inte längre väntar (beslutade,
--     tillbakadragna, avslutade av en vårdnadshavares nej, eller borta), i den skolan. Det ansökan är i just då, inte det den var
--     när raden köades. Leveransen frågar när raden planeras och igen före varje paket, och skickar inte det som ber någon om något
--     om en stängd ansökan (mentorns LEAVE_REQUESTED, vårdnadshavarnas LEAVE_CONSENT_REQUESTED och -REMINDER). Det som säger ett
--     utfall (LEAVE_DECIDED, LEAVE_CONSENT_REFUSED) hålls aldrig tillbaka.
--   * app.outbound_school_name(p_school): skolans namn, som leveransen skriver in i ämne och text när raden köas, så att ett
--     omförsök skickar samma mejl under samma idempotensnyckel.
--
-- ## Vad som inte ändras
--
-- Ingen tabell, ingen policy, ingen trigger och ingen annan funktion. Inga lås tas på någon tabell. Köraden bär samma sak som förut;
-- skolans namn står i mejlets text, som raden redan höll, och töms med den.
--
-- ## Under en driftsättning
--
-- Kör migreringen FÖRE API:t mergas. Det gamla API:t känner inte dörrarna och skickar som förut. Det nya, utan migreringen, får
-- 42883: skolans namn läses då inte (mejlet går utan det), och en rad med ledighetsnotiser lämnas tillbaka och försöks igen på
-- köns vanliga väg (högst 30 försök eller 20 timmar) tills dörren finns.

CREATE FUNCTION app.outbound_closed_leave_requests(p_school uuid, p_requests uuid[])
RETURNS TABLE (request_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'OUTBOUND_NOTICES_IS_THE_JOBS' USING ERRCODE = 'OB403';
  END IF;
  RETURN QUERY
  SELECT asked."id"
    FROM unnest(p_requests) AS asked("id")
   WHERE NOT EXISTS (SELECT 1 FROM "LeaveRequests" r
                      WHERE r."id" = asked."id" AND r."schoolId" = p_school AND r."status" = 'PENDING');
END
$$;

CREATE FUNCTION app.outbound_school_name(p_school uuid)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = "public", "pg_temp" AS $$
BEGIN
  IF nullif(current_setting('request.jwt.claims', true), '') IS NOT NULL
     OR nullif(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'OUTBOUND_NOTICES_IS_THE_JOBS' USING ERRCODE = 'OB403';
  END IF;
  RETURN (SELECT s."name" FROM "Schools" s WHERE s."id" = p_school);
END
$$;

COMMENT ON FUNCTION app.outbound_closed_leave_requests(uuid, uuid[]) IS
  'K6b: the leave requests among p_requests that no longer wait for a decision in the school (decided, taken back, ended by a guardian''s no, or gone). The delivery asks before it sends what asks somebody about one. Jobbets dörr: refused (OB403) to a session with any login.';
COMMENT ON FUNCTION app.outbound_school_name(uuid) IS
  'K6b: the school''s name, which the delivery writes into the leave mails. Jobbets dörr: refused (OB403) to a session with any login.';

-- Rättigheter, vaktade som köns övriga dörrar (20270309090000).
DO $$
DECLARE
  fn text;
  r text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app.outbound_closed_leave_requests(uuid, uuid[])', 'app.outbound_school_name(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn, r);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO "app_authenticated"', fn);
    END IF;
  END LOOP;
END
$$;
