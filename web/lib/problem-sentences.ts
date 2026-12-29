import type { ProblemLookup } from "@/lib/api-error-text";
import { loadProblemCodes, problemCodeTable } from "@/lib/problem-code-loader";

/*
 * THE SENTENCE OF A CODED REFUSAL, from the table of codes (lib/problem-codes.ts) and the catalogue's `common.codes`. The table is fetched on
 * request (lib/problem-code-loader.ts), so these read it from there: before it has come there is no sentence to give, and the caller shows the
 * gateway's own, as it does for a code the table does not hold.
 */

/** The reasons of a refused hand edit that common.codes.MASTER_LESSON_REFUSED has words for (src/calendar/lesson-judge.ts LessonRefusalReason). */
const REFUSAL_REASONS: ReadonlySet<string> = new Set(["SCHOOL_DAY", "TEACHER", "ROOM", "GROUP", "PUPILS", "AVAILABILITY", "CHANGEOVER", "FRAME", "LUNCH", "GRADE_RULE", "RAST", "DAY_CAP", "RAST_BEFORE", "DISTRIBUTION", "TEACHER_DAY_MINUTES", "TEACHER_DAYS", "TEACHER_LUNCH", "TEACHER_DAILY_REST", "OTHER_SCHOOL", "PLACEMENT"]);
/** What holds the grundschema when a write gives up waiting, as common.codes.SCHEDULE_BUSY has words for it (src/optimization/regeneration-lock.ts ScheduleBusyBy). */
const SCHEDULE_BUSY_BY: ReadonlySet<string> = new Set(["RUN", "LESSON", "EDIT", "OTHER"]);
/** Why an exam's window is refused, as common.codes.EXAM_WINDOW has words for it (src/exams/exam-errors.ts ExamWindowReason). */
const EXAM_WINDOW_REASONS: ReadonlySet<string> = new Set(["DATE", "YEAR", "LENGTH", "INSIDE_YEAR", "FIXED", "START", "LIMITS"]);
/** The ones whose sentence names the other lesson, by class, subject, day and time. */
const NAMES_THE_OTHER_LESSON: ReadonlySet<string> = new Set(["TEACHER", "ROOM", "GROUP", "PUPILS", "CHANGEOVER"]);

/**
 * The sentence for a coded problem, or undefined when there is none to give: the code is not listed, or the sentence takes an
 * argument the gateway did not send (or sent as something other than a string or a number). The translator is only asked for a
 * sentence it can fill, so a missing argument never reaches it and the reader never sees its fallback ("common.codes.X").
 */
export function problemCodeText(error: Error, code: string, t: ProblemLookup): string | undefined {
  const params = (error as Error & { params?: unknown }).params;
  const sentence = problemSentence(code, params, t);
  // A refusal of several lessons at once (a swap's apply, a block's card) says which of them it is about in `requirement` ("Kemi för 8B"):
  // the sentence names only the OTHER lesson, and with no lesson of its own before it would not say which of the moved ones clashes. A calendar of lov
  // refuses one row of its list in `breakName`, the lov's own name, for the same reason: the sentence says what is wrong and not which of the sixty it is.
  const named = typeof params === "object" && params !== null ? (params as Record<string, unknown>) : undefined;
  const member = code === "MASTER_LESSON_REFUSED" ? named?.["requirement"] : named?.["breakName"];
  return sentence !== undefined && typeof member === "string" ? `${member}: ${sentence}` : sentence;
}

/**
 * The same from the code and the params themselves, for a sentence that is not an error's: the reasons the judge's read answers with
 * (POST /master-lessons/judge) are the refusal's own `params`, and are said in the sentence the refusal of a save is.
 */
export function problemSentence(code: string, sent: unknown, t: ProblemLookup): string | undefined {
  const table = problemCodeTable();
  if (!table) {
    // Asked for again: a table that did not come (a dropped connection, a deploy that replaced it) is tried once more, for the next refusal.
    void loadProblemCodes();
    return undefined;
  }
  if (!Object.prototype.hasOwnProperty.call(table, code)) return undefined;
  const values: Record<string, string | number> = {};
  for (const declared of table[code]!) {
    const optional = declared.endsWith("?");
    const name = optional ? declared.slice(0, -1) : declared;
    const value = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>)[name] : undefined;
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) values[name] = value;
    else if (optional) values[name] = "";
    else return undefined;
  }
  // A sentence that chooses on its reason says only the reasons it knows, and the clash of a lesson names the other lesson: a reason this
  // web has no words for (a newer gateway's), or a clash that came without the lesson it is with, falls to the gateway's own sentence
  // and not to the sentence's `other` ("Klassen har redan  med , dag  –.").
  if (code === "MASTER_LESSON_REFUSED") {
    const reason = values["reason"];
    if (typeof reason !== "string" || !REFUSAL_REASONS.has(reason)) return undefined;
    // The day's edge (resource DAY) is the lesson's own margins: there is no other lesson to name.
    if (NAMES_THE_OTHER_LESSON.has(reason) && values["className"] === "" && values["resource"] !== "DAY") return undefined;
    if (reason === "OTHER_SCHOOL" && values["schools"] === "") return undefined;
    // "behöver  minuter" without the minutes is not a sentence.
    if (reason === "CHANGEOVER" && values["minutes"] === "") return undefined;
  }
  // Likewise what holds the grundschema: a value this web has no words for (a newer gateway's) is the gateway's own sentence, which says what it says.
  if (code === "SCHEDULE_BUSY" && !SCHEDULE_BUSY_BY.has(String(values["by"]))) return undefined;
  // And why an exam's window is refused: a reason this web has no words for is the gateway's own sentence, which names the field.
  if (code === "EXAM_WINDOW" && !EXAM_WINDOW_REASONS.has(String(values["reason"]))) return undefined;
  return t(`codes.${code}`, table[code]!.length > 0 ? values : undefined);
}
