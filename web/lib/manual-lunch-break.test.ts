import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Klassens lunchrast: kontrollen räknar eleverna), held to what says it: the sentences the page says, which lessons the control counts as locks (the lines of
 * the source that name them), what Lägg ändå does and does not do for the lunch (the lines of the judge and the engine that do it), and what the control does not read. The
 * sentences are the page's own, formatted as the page formats them; the claims about the code are the lines of the code, read as text, because the web cannot import the gateway's
 * files and CI checks the whole repository out (E7a, PR C, the handbook of the lunchsömmen).
 */
const ROOT = join(__dirname, "..", "..");
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), "utf8");
const MANUAL = read("docs", "manual", "anvandarmanual.html").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const SECTION = MANUAL.slice(MANUAL.indexOf("Klassens lunchrast: kontrollen räknar eleverna"), MANUAL.indexOf("Parallella block i grundschemat"));
const PRESERVED = read("src", "optimization", "preserved-lessons.ts");
const READS = read("src", "calendar", "lunch-break-reads.ts");
const JUDGE = read("src", "calendar", "lesson-judge.ts");
const DIALOG = read("web", "components", "schedule", "fill-dialog.tsx");
const ENGINE = read("optimization-engine", "app", "solver", "scheduler_solver.py");
const translateCodes = createTranslator({ locale: "sv", messages: sv, namespace: "common.codes" }) as unknown as (key: string, values: Record<string, string | number>) => string;
// A sentence says `also` only when the school's own hours take part (class-lunch.ts `causes`); the web fills a name the case does not give with 0 (lib/problem-codes.ts).
// `withMinutes` likewise (g462 L-7): the sentence chooses on it for an ombyte clash, and a translator that is not given a name it mentions says nothing. `board` likewise (L1): said only of a
// proposal that takes the break in the week as it stands, and `bothWeeks` only when lessons of the odd and the even weeks are counted together (L1b).
const refused = (key: string, values: Record<string, string | number>): string => translateCodes(key, { also: 0, withMinutes: 0, board: 0, bothWeeks: 0, ...values });
const dialog = createTranslator({ locale: "sv", messages: sv, namespace: "fillDialog" }) as unknown as (key: string, values: Record<string, string | number>) => string;

describe("anvandarmanual 4.2, the warnings of the class's lunch: the sentences (E7a PR 5 and 6)", () => {
  const warnings = createTranslator({ locale: "sv", messages: sv, namespace: "placementWeek.warnings" }) as unknown as (key: string, values: Record<string, string | number>) => string;
  const verdicts = createTranslator({ locale: "sv", messages: sv, namespace: "requirements.placements.verdict" }) as unknown as (key: string, values: Record<string, string | number>) => string;

  it("quotes the sentence of a class whose own hours alone leave it nowhere to eat, as the page says it, and the judge's word on a row laid before the class was closed, as the catalogue says it", () => {
    const sentence = warnings("CLASS_HOURS_LEAVE_NO_LUNCH", { className: "7A", day: "tisdag", windowStart: "11:00", windowEnd: "12:30", minutes: 30, also: "declared" });
    // The manual cuts the figures after the words that matter ("…"): the sentence up to them.
    expect(MANUAL).toContain(sentence.slice(0, sentence.indexOf("lämnar inte") + "lämnar inte".length));
    expect(MANUAL).toContain(verdicts("AVAILABILITY", { resource: "GROUP" }));
  });

  it("quotes the warning of a class whose lessons and own hours take the last start together, with the words the page says", () => {
    const sentence = warnings("CLASS_HAS_NO_LUNCH", { day: "torsdag", windowStart: "10:30", windowEnd: "13:00", minutes: 30, also: "declared" });
    expect(MANUAL).toContain(sentence.slice(0, sentence.indexOf("lämnar inte") + "lämnar inte".length));
  });
});

describe("anvandarmanual 5.3, Klassens lunchrast: the sentences", () => {
  it("has the section, and says it after Lägg ändå and before the parallel blocks", () => {
    expect(SECTION.length).toBeGreaterThan(1000);
    expect(MANUAL.indexOf("Klassens lunchrast: kontrollen räknar eleverna")).toBeGreaterThan(MANUAL.indexOf("Lägg ändå: en lektion som står mot ramtiden eller lunchen med flit"));
  });

  it("points to the section by the word that says where it stands: the fill's chapter comes after it, so \"ovan\" and not \"nedan\" (g567)", () => {
    const section = MANUAL.indexOf("Klassens lunchrast: kontrollen räknar eleverna");
    const reference = MANUAL.indexOf("se Klassens lunchrast ");
    expect(reference).toBeGreaterThan(section);
    expect(MANUAL.slice(reference, reference + 40)).toContain("se Klassens lunchrast ovan)");
  });

  it("quotes the refusal of a class that would have no break, as the page says it, with the figures of the window, and says that Lägg ändå does not help", () => {
    const sentence = refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, merged: 0, cut: 0 });
    expect(sentence).toContain("Generera lägger inte om veckan så länge det är så, också med Lägg ändå");
    expect(SECTION).toContain(sentence);
  });

  it("quotes the refusal of a lesson on a lunch the school placed, and that Lägg ändå does help there", () => {
    const sentence = refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 0, onMeal: 1, className: "7A", day: 1, dated: 0 });
    expect(SECTION).toContain(`(${sentence.replace(/\.$/, "")})`);
    // The judge: a lesson on a hand-placed meal is the one refusal the exemption lets through, and the gateway tells the engine so (FixedLesson.exemptFromLunch).
    expect(read("src", "calendar", "lesson-exemption.ts")).toContain("so that a meal\n * the school placed by hand on it is not refused");
    expect(ENGINE).toContain("is the one thing a meal\n                # placed by hand may lie on");
    expect(SECTION).toContain("släpper Lägg ändå lektionen över lunchen, och Generera godtar det");
  });

  it("quotes what the fill says before the proposal when a class has no break already", () => {
    expect(SECTION).toContain(dialog("noBreakBefore", { classes: "7A" }));
  });
});

describe("anvandarmanual 5.3, Klassens lunchrast: the two questions (L1)", () => {
  const warnings = createTranslator({ locale: "sv", messages: sv, namespace: "engineMessages" }) as unknown as (key: string, values: Record<string, string | number>) => string;
  const figures = { noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, periodMany: 0, also: "", bothWeeks: 0 };

  it("quotes the warning of a person's own change, as the page says it", () => {
    expect(SECTION).toContain(warnings("LUNCH_BREAK_TAKEN", figures));
  });

  it("quotes how the refusal of a proposal ends, when the break is lost only in the week as it stands", () => {
    const sentence = refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", ...figures, merged: 0, cut: 0, board: 1 });
    const ending = sentence.slice(sentence.indexOf("när alla lektioner på brädet räknas"));
    expect(ending).toContain("ett förslag tar aldrig en klass sista rast");
    expect(SECTION).toContain(ending);
  });

  it("says who is refused and who is warned, as the code decides it: a proposal is asked the board's question, a person's own change Generera's", () => {
    expect(SECTION).toContain("Det systemet föreslår (Lägg det som går och dess Ta in, också kedjan och passen, Gör plats, Möjliga tider, Föreslå byten och förslagen om vad som kan ligga på en tid) tar aldrig en klass sista rast i någon av dem");
    expect(SECTION).toContain("Din egen ändring (en flytt, ett byte av två lektioner du själv valt, en bricka du själv lägger, Flera på en gång, och Ångra av ett byte, som lägger tillbaka varje lektion där bytet tog den) nekas när Generera skulle vägra");
    // Taking a swap back is told apart by the log, move by move (g784).
    expect(read("src", "swaps", "swaps.service.ts")).toContain("takesOnlyMovesBack(moves, logs)");
    expect(read("src", "swaps", "swap-lock-history.ts")).toContain("return moves.every((move) => keepsTheTime(move) || lastMoveTakenBack(logs.get(move.lessonId) ?? [], move));");
    // The proposals say they are proposals, and nothing else does.
    expect(read("src", "board-fill", "board-fill.service.ts")).toContain("proposal: true");
    expect(read("src", "calendar", "possible-times.service.ts")).toContain("proposal: true");
    expect(read("src", "swaps", "swaps.service.ts")).toContain("proposal: true");
    expect(read("src", "calendar", "mass-edit.service.ts")).not.toContain("proposal:");
    expect(read("src", "swaps", "lunch-break.ts")).toContain("introducedByProposal(");
  });

  it("says that the publication check counts every lesson and is silent without a lunch", () => {
    expect(SECTION).toContain("Kontrollen inför publicering (5.6) räknar klassdagarna utan rast på alla lektioner som publiceras, låsta eller inte, och nämner klass och veckodag");
    expect(MANUAL).toContain("klasser utan lunchrast en veckodag (räknat på alla lektioner som publiceras, låsta eller inte)");
    const reader = read("src", "publication", "publication-gates.reader.ts");
    expect(reader).toContain("export async function lunchBreakFinding(");
    expect(reader).toContain("if (rule === null) return { code: 'PUB_LUNCH_BREAK', count: 0 };");
  });
});

describe("anvandarmanual 5.3, Klassens lunchrast: what the control counts and what it does not", () => {
  it("counts what Generera keeps as a lock: the arms of PRESERVED_FROM_REGENERATION and a förläggning, each named in the manual", () => {
    for (const arm of ["{ isGenerated: false }", "{ isLocked: true, fromPlacement: false }", "{ extraGroups: { some: {} } }", "{ participants: { some: {} } }"]) expect(PRESERVED, arm).toContain(arm);
    // The judge reads every lesson of the weekday that is not parked and tells the ones Generera keeps by the same rule as the board in memory (lunch-break.ts isKept), and no lesson is kept for having
    // been written from a förläggning: the engine is sent the rows, and the judge reads them (g557 L-1 and L-7, g568 M-5).
    // One weekday at a time for a judgement, and all the days asked in one statement for a change of many lessons (readStandingDays).
    expect(READS).toContain("where: { academicYearId, dayOfWeek: weekday, isParked: false }, select: STANDING");
    expect(READS).toContain("where: { academicYearId, dayOfWeek: { in: [...weekdays] }, isParked: false }, select: { ...STANDING, dayOfWeek: true }");
    expect(READS).toContain("const unkept = sources.flatMap((source) => (lockOf(source) === null ? [standingLockOf(source)] : []));");
    expect(read("src", "swaps", "lunch-break.ts")).toContain("lesson.isLocked || !lesson.isGenerated || lesson.extraGroupIds.length > 0 || lesson.studentIds.length > 0 || lesson.named === true;");
    expect(READS).toContain("readLunchYear(tx, { academicYearId, schoolId }))");
    expect(READS).toContain("yearReads.placements.filter((row) => row.dayOfWeek === weekday)");
    expect(read("src", "swaps", "swap-snapshot.ts")).toContain("readLunchYear(tx, { academicYearId, schoolId })");
    // Every förläggning, with a room or without, and a block's (L2e).
    const rows = read("src", "common", "lunch-year-reads.ts");
    expect(rows).not.toContain('p."roomId" IS NOT NULL');
    expect(rows).toContain('FROM "TeachingBlockPlacements" bp');
    expect(SECTION).toContain("låsta lektioner, handlagda, de med en andra klass eller namngivna elever, och förläggningarna på timplanen, med sal eller utan och också blockens. En förläggning räknas där den står, i postens veckor, vare sig den är inskriven som lektion eller inte");
    expect(SECTION).not.toContain("räknas inte här");
    expect(SECTION).toContain("En lektion som Generera lagt och ingen rört tar ingen rast av Generera, för motorn lägger om den runt de låsta, men den finns i veckan som den står");
  });

  it("reads a lesson with dates in the weeks it holds in, and cuts the läsår by every entry the engine is sent, as the manual says", () => {
    // The judge reads the dated locks of every weekday and the dated posts for the cut (readCut), the lessons of the weekday with their own weeks, and the world in memory the posts' windows.
    expect(READS).toContain("async function readCut(");
    expect(READS).toContain("where: { academicYearId, isParked: false, AND: [dated] },");
    expect(READS).toContain("kept: [...lessons.filter(keptByGenerera).map(entry), ...posts.map(");
    expect(READS).toContain("tx.teachingRequirement.findMany({ where: { academicYearId, AND: [dated] }");
    expect(read("src", "swaps", "lunch-break.ts")).toContain("heldPeriodsOf(periods, mask(index), window?.recurrence)");
    expect(read("src", "swaps", "swap-snapshot.ts")).toContain("window?: { startDate: string | null; endDate: string | null };");
    // The sentence says the part of the läsår, and the cut and the merge say what they are (the web's own words, sv.json).
    const sentence = refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 1, periodFrom: "2026-08-17", periodTo: "2026-12-20", periodMany: 0, merged: 0, cut: 0 });
    expect(sentence).toContain("7A får ingen lunchrast på måndag under 2026-08-17–2026-12-20: lektionen lämnar inte 30 minuter ledigt");
    expect(SECTION).toContain(sentence);
    expect(refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, merged: 0, cut: 1 })).toContain("delningen lämnar inte 30 minuter ledigt");
    expect(refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, merged: 1, cut: 0 })).toContain("sammanslagningen lämnar inte 30 minuter ledigt");
    expect(SECTION).toContain("Meningen säger delningen eller sammanslagningen i stället för lektionen då");
    // A placed meal is the whole läsår's whatever its dates, because that is how the gateway sends it to the engine (g602 M-1): the manual does not list it among what is not asked.
    expect(SECTION).toContain("En lunch du lagt själv räknas alltid som hela läsårets, också när den har datum");
    expect(SECTION).not.toContain("en lunch du lagt själv med datum (den räknas");
    expect(read("src", "optimization", "interfaces", "ai-engine-payload.interface.ts")).toContain("Not sent yet");
    expect(SECTION).toContain("Rasten frågas också när du bara ändrar en lektions datum eller veckor, och när du delar en lektion i två eller tre eller slår ihop dem");
    // What is not asked is said by the manual and by the doc: a lesson wholly in a lov, more than 53 parts, a hand meal with dates, another weekday's break.
    expect(SECTION).toContain("fler än 53 delar av läsåret");
    expect(read("docs", "schedule-editing.md")).toContain("Lektioner med datum (E7a, lunchdomaren och datum)");
    expect(read("src", "optimization", "year-periods.ts")).toContain("export const MAX_PERIODS = 53;");
  });

  it("says what g557's patches made the control do: a lock in place asks the break, a class closed the whole window is not refused, a lock with the lunch exemption is no collision with a placed meal, and the dialog counts the classes it does not name", () => {
    expect(SECTION).toContain("Låser du en lektion som Generera lagt, utan att flytta den, blir den ett lås för motorn från det ögonblicket, och klassens rast frågas därför också då");
    expect(SECTION).toContain("Är låset hela ändringen frågas bara rasten, så en lektion som är dubbelbokad går ändå att låsa");
    // The judge asks the break of a lock in place, and only the break when the lock is the whole change; the world leaves a class closed the whole window out; the arithmetic leaves an exempt lock out of the meal collisions.
    expect(JUDGE).toContain("The lesson becomes a lock where it stands");
    expect(JUDGE).toContain("lockOnly?: boolean;");
    expect(read("src", "common", "class-lunch.ts")).toContain("if (start <= rule.first && end >= windowEnd) return { ...UNNARROWED, exempt: true }");
    expect(read("src", "common", "class-lunch.ts")).toContain("the engine's `_verify_lunch_placements` filters it out");
    expect(SECTION).toContain("får den ingen lunch av motorn den dagen, och kontrollen nekar ingenting för klassen då");
    expect(SECTION).toContain("Ett lås med Lägg ändå för lunchen räknas inte heller som en krock med en lunch du lagt själv");
    expect(SECTION).toContain(`Förslaget nämner de fyra första klasserna och säger sedan ${dialog("noBreakMore", { count: 3 })}`);
    expect(DIALOG).toContain("const NO_BREAK_SHOWN = 4;");
  });

  it("reads a class's own hours, the frame and the servings as the engine does, and names the one thing the control does not read: the seats of a sitting", () => {
    const doc = read("docs", "schedule-editing.md");
    expect(doc).toContain("LUNCH_CAUSES_LEAVE_NO_BREAK");
    expect(doc).toContain("LUNCH_AVAILABILITY_LEAVES_NO_BREAK");
    // What the engine leaves out of lunch on purpose, which the manual says in one sentence and this arithmetic does not read: a year range's row, a dated one, a teacher's or a room's.
    expect(ENGINE).toContain("a GRADE_LEVEL row deliberately does NOT subtract");
    expect(ENGINE).toContain('if constraint.kind != "UNAVAILABLE" or constraint.date is not None:');
    expect(read("src", "common", "lunch-year-reads.ts")).toContain(`c."resourceType" = 'STUDENT_GROUP'`);
    expect(read("src", "common", "lunch-year-reads.ts")).toContain('c."date" IS NULL');
    expect(SECTION).toContain("Klassens egna timmar, ramtiden och sittningarna");
    expect(SECTION).toContain("En markering för en hel årskurs (Åk 7 äter tidig lunch), en med datum och en för läraren eller salen smalnar inte av klassens rast hos motorn, och inte här");
    // The servings are read now, by the engine's own matching (servings.py); what is not read is the seats of a sitting, which no landing changes.
    const servings = read("optimization-engine", "app", "solver", "servings.py");
    expect(servings).toContain("WINDOWS UNION, which is the opposite of what frames do.");
    expect(servings).toContain("A DAY-SPECIFIC ROW REPLACES THE EVERY-DAY ROW");
    expect(read("src", "common", "lunch-year-reads.ts")).toContain('FROM "LunchServings"');
    expect(SECTION).toContain("Platserna i en sittning (hur många som får plats i matsalen) räknar kontrollen inte");
    expect(SECTION).not.toContain("Vad kontrollen inte läser");
    expect(SECTION).not.toContain("Den läser kontrollen inte här: en vecka som Generera nekar för den");
    expect(SECTION).not.toContain("en klass stängda timme i en del av fönstret, en servering eller en ramtid");
  });

  it("quotes the refusal that the class's own hours take part in, as the page says it", () => {
    const frame = refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 2, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, merged: 0, cut: 0, also: "declared" });
    expect(frame).toContain("lektionen och ramtiden lämnar inte 30 minuter ledigt");
    expect(SECTION).toContain(frame);
    expect(refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 2, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, merged: 0, cut: 0, also: "closed" })).toContain("lektionen och klassens stängda timmar lämnar inte");
    expect(refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 2, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, merged: 0, cut: 0, also: "closed_declared" })).toContain("lektionen och klassens stängda timmar och ramtiden lämnar inte");
    const served = (also: string) => refused("MASTER_LESSON_REFUSED", { reason: "LUNCH", noBreak: 1, className: "7A", day: 2, minutes: 30, windowStart: "11:00", windowEnd: "12:30", dated: 0, merged: 0, cut: 0, also });
    expect(served("served")).toContain("lektionen och sittningarna lämnar inte");
    expect(served("closed_served")).toContain("lektionen och klassens stängda timmar och sittningarna lämnar inte");
    expect(served("declared_served")).toContain("lektionen och ramtiden och sittningarna lämnar inte");
    expect(served("closed_declared_served")).toContain("lektionen och klassens stängda timmar, ramtiden och sittningarna lämnar inte");
  });

  it("says that the judge's refusal is the lunch's own reason, so that a school that answers Lägg ändå is asked as it was", () => {
    expect(JUDGE).toContain("noBreak");
    expect(JUDGE).toContain("onMeal");
  });
});
