/**
 * HOW LONG THE WRITE OF A REGENERATION MAY TAKE (E9, Genereras sparande i Utkast).
 *
 * The engine's answer is minutes of work, and it is lost if the write that follows does not commit. The write is one transaction (`withRls`, 15 s by default), and in Utkast
 * what it costs depends on the size of the school: every published row of a lesson the write deletes is recorded for the next publication
 * (PublicationPendingRemovals, a trigger per lesson), the foreign key sets the rows' lesson to null, and SS12000's versions of the rows and of their parts are written. Mätt
 * (scripts/test/probe-genereras-sparande.ts, API-rollen, Postgres 17 med jit av, ett läsår på 43 veckor, utan statistik för raderna): 12 klasser 3–5 s, 24 klasser 5–15 s och
 * 60 klasser (1 500 lektioner, 65 100 rader) 16–19 s, med värdens last 35–90 och en tydlig bimodalitet från planerarens val (se PR-texten). Det är 10–17 ms per lektion i
 * normalfallet och 30 ms i det långsamma. Ett fast tak på 15 s går alltså av för en skola med 60 klasser också när allt är i sin ordning, och motorns svar går då förlorat.
 *
 * Gränsen räknas därför från antalet lektioner skrivningen tar bort: 15 s och 150 ms per lektion, så att 150 lektioner (6 klasser) får 37,5 s, 600 (24 klasser) 105 s och 1 500 (60 klasser) 240 s. De 150 ms är
 * två gånger det långsammaste som mättes som API-rollen (g571, Postgres 17, jit av, riktiga skrivningen med motorn utbytt): Direkt för 24 klasser, 34,5 s i databasen och 227 satser (4,5 s vid 20 ms), 39 s för
 * 524 lektioner, 74 ms per lektion; i Utkast var det 14,6 s för samma skola. 60 ms per lektion, som stod här, är två gånger ett fall (30 ms) som är kortare än så. Taket är fem minuter: en skrivning som
 * tar längre är ett fel att åtgärda och inte en tid att vänta ut, och den håller en anslutning hela tiden (och läsårets lås: ett uttalande som pågår avbryts inte när tiden är slut, utan körs färdigt).
 */
export const REGENERATION_WRITE_BASE_MS = 15_000;
export const REGENERATION_WRITE_PER_LESSON_MS = 150;
export const REGENERATION_WRITE_MAX_MS = 300_000;

export function regenerationWriteBudgetMs(lessons: number, baseMs: number = REGENERATION_WRITE_BASE_MS): number {
  const counted = Number.isFinite(lessons) && lessons > 0 ? Math.floor(lessons) : 0;
  return Math.min(Math.max(baseMs, REGENERATION_WRITE_MAX_MS), baseMs + counted * REGENERATION_WRITE_PER_LESSON_MS);
}
