/**
 * Rastra Schema's tillgänglighetsredogörelse, after Digg's model for lagen
 * (2018:1937) om tillgänglighet till digital offentlig service. Since 2027-01-01 Digg and PTS are Digitaliseringsmyndigheten (förordning 2026:1769).
 *
 * The law binds the school's huvudman — a kommun, or the board of a
 * fristående skola — and not Rastra Schema: the huvudman publishes the statement
 * for the service it offers. So who stands behind it and how to reach them
 * are the deployment's to say, from the server's environment (contactFromEnv):
 * ACCESSIBILITY_ORGANISATION, ACCESSIBILITY_EMAIL, ACCESSIBILITY_PHONE and
 * ACCESSIBILITY_RESPONSE_DAYS (docs/DEPLOYMENT.md §6). Until they are set the
 * page says the contact details are missing rather than show Digg's
 * {placeholders} to the public. Nothing here is a real address or number.
 *
 * One text, two places: the page renders statement(contactFromEnv()), and
 * docs/tillganglighetsredogorelse.md is toMarkdown(TEMPLATE) — the same text
 * with Digg's placeholders, as the huvudman's template — which
 * statement.test.ts holds the file to. Change the text here and rewrite the
 * file with `UPDATE_STATEMENT=1 npx vitest run "app/[locale]/tillganglighet"`.
 *
 * It is Swedish on both locales: the law asks for Swedish, and an English
 * translation would be a second document to keep true.
 */

export type Inline = string | { text: string; href: string };

export type Block = { kind: "p"; content: Inline[] } | { kind: "ul"; items: Inline[][] };

export interface Section {
  heading: string;
  level: 2 | 3;
  blocks: Block[];
}

const p = (...content: Inline[]): Block => ({ kind: "p", content });
const ul = (...items: Inline[][]): Block => ({ kind: "ul", items });

/** Digitaliseringsmyndigheten's form for reporting a public body's inaccessible service (Digg's old address sends there). */
export const REPORT_URL =
  "https://digitaliseringsmyndigheten.se/omraden/digital-tillganglighet-och-inkludering/stod-for-att-bli-mer-digital/anmalan-om-bristande-tillganglighet-pa-offentlig-webbplats";

/** When the self-assessment below was made. */
export const ASSESSED = "14 oktober 2026";
/** The statement's own last change: the supervising authority's new name and what was tried of WCAG 2.2, 2027-01-01 (before it, the buttons that a press brings into a page are pressed too, 2026-12-25 (before it, how what opens on a page is tested with the keyboard, and what is not, 2026-12-23; before that, the public page Pseudonymisera en fil, in its scope and in how it is tested, 2026-11-24). */
export const UPDATED = "1 januari 2027";

export const TITLE = "Tillgänglighetsredogörelse för Rastra Schema";

/** Who stands behind the service and how to reach them; null when not set. */
export interface Contact {
  organisation: string | null;
  email: string | null;
  phone: string | null;
  /** Working days to an answer, as written: "5". */
  responseDays: string | null;
}

/** Digg's own placeholders: what docs/ holds, for a huvudman to fill in. */
export const TEMPLATE: Contact = {
  organisation: "{Huvudmannens namn}",
  email: "{e-postadress}",
  phone: "{telefonnummer}",
  responseDays: "{antal}",
};

/** The deployment's contact details, read on the server when the page renders. */
export function contactFromEnv(env: Record<string, string | undefined> = process.env): Contact {
  const read = (name: string) => {
    const value = env[name]?.trim();
    return value ? value : null;
  };
  return {
    organisation: read("ACCESSIBILITY_ORGANISATION"),
    email: read("ACCESSIBILITY_EMAIL"),
    phone: read("ACCESSIBILITY_PHONE"),
    responseDays: read("ACCESSIBILITY_RESPONSE_DAYS"),
  };
}

/** The statement for one deployment's contact details. */
export function statement(contact: Contact): { intro: Block[]; sections: Section[] } {
  const email = contact.email ? { text: contact.email, href: `mailto:${contact.email}` } : null;
  const reachable = contact.email !== null || contact.phone !== null;
  const intro: Block[] = [
    p(
      `${contact.organisation ? `${contact.organisation} står bakom Rastra Schema, skolans` : "Rastra Schema är skolans"} tjänst för schema, närvaro och frånvaro. Vi vill att så många som möjligt ska kunna använda tjänsten. Den här redogörelsen beskriver hur Rastra Schema uppfyller lagen om tillgänglighet till digital offentlig service, vilka tillgänglighetsproblem vi känner till och hur du kan rapportera brister till oss så att vi kan åtgärda dem.`,
    ),
    p(
      "Redogörelsen gäller webbtjänsten Rastra Schema: inloggningen, alla sidor för skolans administratörer, lärare, elever och vårdnadshavare, Schemavisaren, där skolan delar sitt publicerade schema med en länk, och sidan Pseudonymisera en fil, som är öppen för alla utan inloggning och tar bort personuppgifter ur en fil i den egna webbläsaren. Den gäller inte mobilappen, som ännu inte finns i App Store eller Google Play. Appen får en egen redogörelse när den publiceras där.",
    ),
  ];
  const missing = p(
    "Kontaktuppgifterna för tillgänglighetsfrågor är inte inlagda ännu. Till dess kan du kontakta din skola som du brukar, och du kan alltid göra en anmälan till Digitaliseringsmyndigheten (se Tillsyn nedan).",
  );
  const sections: Section[] = [
    {
      heading: "Hur tillgänglig är tjänsten?",
      level: 2,
      blocks: [
        p(
          "Vi är medvetna om att delar av tjänsten inte är helt tillgängliga. Se avsnittet om innehåll som inte är tillgängligt nedan.",
        ),
      ],
    },
    {
      heading: "Vad kan du göra om du inte kan använda delar av tjänsten?",
      level: 3,
      blocks: [
        ...(reachable
          ? [
              p("Om du behöver innehåll från Rastra Schema som inte är tillgängligt för dig kan du kontakta oss:"),
              ul(
                ...[email ? ["E-post: ", email] : null, contact.phone ? [`Telefon: ${contact.phone}`] : null].filter(
                  (item): item is Inline[] => item !== null,
                ),
              ),
              ...(contact.responseDays ? [p(`Vi svarar normalt inom ${contact.responseDays} arbetsdagar.`)] : []),
            ]
          : [missing]),
      ],
    },
    {
      heading: "Rapportera brister i tjänstens tillgänglighet",
      level: 2,
      blocks: [
        email
          ? p(
              "Vi strävar hela tiden efter att förbättra tjänstens tillgänglighet. Om du upptäcker problem som inte beskrivs på den här sidan, eller om du anser att vi inte uppfyller lagens krav, meddela oss så att vi får veta att problemet finns: ",
              email,
              ".",
            )
          : contact.phone
            ? p(
                `Vi strävar hela tiden efter att förbättra tjänstens tillgänglighet. Om du upptäcker problem som inte beskrivs på den här sidan, eller om du anser att vi inte uppfyller lagens krav, meddela oss så att vi får veta att problemet finns: ring ${contact.phone}.`,
              )
            : p(
              "Vi strävar hela tiden efter att förbättra tjänstens tillgänglighet. Om du upptäcker problem som inte beskrivs på den här sidan, eller om du anser att vi inte uppfyller lagens krav, meddela din skola så att problemet blir känt. Kontaktuppgifterna för tillgänglighetsfrågor är inte inlagda ännu.",
            ),
      ],
    },
    {
      heading: "Tillsyn",
      level: 2,
      blocks: [
        p(
          "Digitaliseringsmyndigheten har ansvaret för tillsyn över lagen om tillgänglighet till digital offentlig service. Om du inte är nöjd med hur vi hanterar dina synpunkter kan du ",
          { text: "göra en anmälan till Digitaliseringsmyndigheten", href: REPORT_URL },
          ".",
        ),
      ],
    },
    {
      heading: "Teknisk information om tjänstens tillgänglighet",
      level: 2,
      blocks: [
        p(
          "Rastra Schema är delvis förenlig med lagen om tillgänglighet till digital offentlig service, på grund av de brister som beskrivs nedan. Kraven är nivå AA i WCAG 2.1, som standarden EN 301 549 hänvisar till. Vi har dessutom sett på det som är nytt i WCAG 2.2, se Hur vi har testat tjänsten.",
        ),
      ],
    },
    {
      heading: "Innehåll som inte är tillgängligt",
      level: 2,
      blocks: [p("Det innehåll som beskrivs nedan är på ett eller annat sätt inte helt tillgängligt.")],
    },
    {
      heading: "Bristande förenlighet med lagkraven",
      level: 3,
      blocks: [
        ul(
          [
            "Tjänsten har inte testats av en person som använder skärmläsare. Den automatiska granskningen och ett manus för testet finns, men själva testet med VoiceOver och NVDA återstår. Tills det är gjort kan det finnas brister för den som använder skärmläsare som de automatiska testerna inte hittar (WCAG 1.3.1 Information och relationer, 2.4.3 Fokusordning, 4.1.2 Namn, roll, värde). Det gäller särskilt schemabrädet och det som tillkom där efter bedömningen: listan Att lägga och dialogerna Lägg det som går, Gör plats och Vad kan ligga här, som granskas automatiskt men inte med skärmläsare.",
          ],
          [
            "Schemat som administratören exporterar som PDF är inte taggat, så en skärmläsare kan inte läsa ut dess tabell (WCAG 1.3.1 Information och relationer). Samma schema går att läsa på webben och att exportera som kalenderfil.",
          ],
        ),
      ],
    },
    {
      heading: "Innehåll som inte omfattas av lagen",
      level: 3,
      blocks: [p("Vi känner inte till något innehåll i Rastra Schema som är undantaget från lagen.")],
    },
    {
      heading: "Hur vi har testat tjänsten",
      level: 2,
      blocks: [
        p("Vi har gjort en självskattning (intern testning) av Rastra Schema:"),
        ul(
          [
            "Automatisk granskning med verktyget axe mot WCAG 2.1 nivå A och AA av varje sida i tjänsten: inloggningen, alla sidor för administratörer, lärare, elever och vårdnadshavare (som var och en av rollerna), Schemavisaren, sidan Pseudonymisera en fil (tom, med en fil tillagd och med ett resultat på skärmen) och den här redogörelsen, i dator- och mobilbredd och i ljust och mörkt tema (Schemavisaren har bara det ljusa), och sidorna efter inloggningen dessutom i den engelska versionen, i datorbredd, i båda temana. Granskningen körs vid varje ändring av tjänsten. Den granskar sidorna som de ser ut när de har laddats, och dessutom ett antal dialoger, paneler och menyer öppna, till exempel huvudmenyn på mobil, notismenyn, blockets dialog på brädet och nyckelfliken på Integrationer. Schemabrädet och några av dess dialoger och listor granskas dessutom i särskilda webbläsarprov, mot svar som provet själv ger och inte en skolas uppgifter, i ljust och mörkt tema: listan Att lägga med ett läggformulär öppet, Lägg det som går med ett förslag och i omgångar, Byt plats, Vad kan ligga här, de markerade lektionerna och frågan före Ta bort och dialogen Flytta, och på sina egna sidor dialogen Skriv in förläggningarna (sidan Förlägg i veckan) och dialogen för ett schemaförslag (sidan Schemaförslag). Det är ett automatiskt prov och ingen bedömning.",
          ],
          [
            "Automatisk granskning av det som öppnas på en sida efter inloggningen: alla knappar som syns i sidans huvuddel när sidan har laddats tas med tangentbordet och trycks med Enter. Tar ett sådant tryck direkt fram knappar med andra namn än de som fanns på sidan när den laddades trycks också de, en nivå ned och en av varje namn. Inte tryckta är formulärens skickaknappar, flikar, avstängda knappar, länkar, knapparna inuti det som har öppnats, knappar som kommer fram först efter två tryck, knappar som kommer fram först när sidan har läst in något efter trycket och knappar som finns först när det som öppnades har stängts. Det som öppnas, en dialog, en bekräftelse, en meny eller en lista, ska ha ett namn (utom en lista, som får sitt namn av den kontroll som öppnade den), ta fokus, stängas med Escape och ge fokus tillbaka till knappen som öppnade den, och hålla kvar Tab-tangenten om den är modal. Det prövas först på svenska i ljust tema, det som då öppnades (de trettio första, och tio av dem som framtagna knappar öppnade) prövas om i mörkt tema och på engelska, och alla knappar trycks en gång till i mobilbredd, där det som öppnas också ska rymmas på telefonen. Med det öppet granskar axe högst tjugofem olika per sida och varv, skilda åt efter sort och namn; resten prövas för allt utom det. Ett varv över en sida har fem minuter på sig, och hinns inte alla knappar med fäller provet. Nio dialoger och paneler på schemabrädet och Förlägg i veckan som kräver ett läge för att nås prövas på samma sätt med tangentbordet, på båda språken och i mobilbredd, och har sparad jämförelse av vad hjälpmedel får veta: Lägg det som går (med och utan förslag), Fråga motorn medan frågan pågår, Lägg till lektion med Vad kan ligga här, Flytta, Skriv in förläggningarna, Byt plats, Gör plats och Lås upp omgången. Det är ett automatiskt prov och ingen manuell bedömning, och det ersätter inte ett test med skärmläsare. Dialoger som kräver ett läge utöver de nio och det som öppnas av en länk, en flik eller en formulärknapp prövas inte på det sättet med tangentbordet, och vad en skärmläsare säger prövas inte alls automatiskt.",
          ],
          [
            "Granskning av vad hjälpmedel får veta om de viktigaste sidorna (namn, roller, rubriker och meddelanden), med sparade jämförelser som visar varje ändring. Sidan Pseudonymisera en fil har ingen sådan sparad jämförelse, och inte heller dialogerna och listorna på schemabrädet utom dialogen för ett block och de nio dialoger och paneler som nämns i punkten ovan: sparad jämförelse finns för själva brädet (Grundschema), för blockets dialog och för dessa nio.",
          ],
          ["Tester av tangentbordsanvändning, synligt fokus och kontrast för inloggningen och schemaläggningen."],
          ["Ett manus för testet med skärmläsare, med vad som ska höras i varje steg för de fyra rollerna, och ett för schemabrädet, listan Att lägga och dialogerna Lägg det som går och Gör plats. För de andra dialogerna på brädet finns inget manus än. Själva testen återstår (se ovan)."],
        ),
        p(`Senaste bedömningen gjordes den ${ASSESSED}.`),
        // The review of #430, L-1: the page was added on 2026-11-22 and the date above is of 2026-10-14, so a reader would take it to be in the assessment (statement.test.ts holds the sentence).
        p("Sidan Pseudonymisera en fil lades till efter det datumet och ingår inte i den bedömningen: för den finns bara den automatiska granskningen ovan, och inget test med skärmläsare."),
        // D3 (g773 F4): more than thirty other pages came after the assessment too, and the board's newer parts (Byt plats 2026-11-08, the tray and the fill dialog 2026-11-28, Vad kan ligga här 2026-12-15); said in
        // general words, with no list of pages.
        p("Detsamma gäller övriga sidor och delar av tjänsten som tillkommit efter det datumet, bland dem flera på schemabrädet: de ingår inte i bedömningen, och för dem finns bara den automatiska granskningen ovan, och inget test med skärmläsare."),
        // W3, 2027-01-01: WCAG 2.2 is more than the law asks, so it stands apart from the assessment and claims no conformance. What is only
        // read in the code is said to be that (statement.test.ts holds the three lines to what is tried).
        p("Efter bedömningen har vi dessutom sett på de sex kriterier på nivå A och AA som är nya i WCAG 2.2. Det går utöver lagens krav, och det är ingen bedömning av att tjänsten uppfyller WCAG 2.2."),
        ul(
          ["Automatiskt prövat vid varje ändring: målstorlek (2.5.8), med axe på de sidor och i de lägen som granskningen ovan öppnar, och att ett element med tangentbordsfokus inte döljs helt bakom det fästa sidhuvudet eller en fäst tabellkolumn (2.4.11 Fokus inte skymt), på några sidor och i Chromium."],
          ["Det finns ett känt fel i Safari. En inmatningsruta i en bred tabell kan hamna helt bakom den fästa första kolumnen när den får tangentbordsfokus (2.4.11)."],
          ["Genomgånget i koden men inte prövat av en person: att det som går att dra också går att göra med enkla tryck (2.5.7), att hjälpen ligger på samma plats (3.2.6), att samma uppgift inte behöver skrivas in två gånger i ett och samma flöde (3.3.7) och att inloggningen går att göra utan att minnas eller skriva av något, med lösenordshanterare eller inklistring (3.3.8)."],
          ["Inte prövat: hur något av detta fungerar med skärmläsare, om fokus skyms i öppnade dialoger eller av tillfälliga meddelanden, och mobilappen."],
        ),
        p(`Redogörelsen uppdaterades senast den ${UPDATED}.`),
      ],
    },
  ];
  return { intro, sections };
}


const inline = (part: Inline) => (typeof part === "string" ? part : `[${part.text}](${part.href})`);
const blockToMarkdown = (block: Block) =>
  block.kind === "p"
    ? block.content.map(inline).join("")
    : block.items.map((item) => `- ${item.map(inline).join("")}`).join("\n");

/** The text as Markdown; docs/tillganglighetsredogorelse.md is toMarkdown(TEMPLATE). */
export function toMarkdown(contact: Contact = TEMPLATE): string {
  const { intro, sections } = statement(contact);
  return [
    `# ${TITLE}`,
    ...intro.map(blockToMarkdown),
    ...sections.flatMap((section) => [
      `${"#".repeat(section.level)} ${section.heading}`,
      ...section.blocks.map(blockToMarkdown),
    ]),
  ].join("\n\n") + "\n";
}
