import type { ReactNode } from "react";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import { engineMessage, type MessageLookup } from "@/lib/engine-message";
import type { StaffingWarning } from "@/lib/types";

/*
 * What a staffing write said back, as sentences.
 *
 * The gateway answers every write that staffs a timplanspost with the policy's
 * verdict in ONE shape, whichever mode produced it: a code from the engine
 * catalogue (optimization-engine/app/messages.py) and the flat params its
 * sentence is written from. WARN puts them in `warnings` beside the saved
 * row; REFUSE puts the first of them in a 409 problem body as `code` and
 * `params`, with the Swedish sentence as `detail`. So both are rendered by
 * the same function the generate page renders the engine's refusals with,
 * from the `engineMessages` namespace, and a reader in English gets English.
 *
 * NEVER A NAME. The params name the subject, the grades and the minutes —
 * the gateway leaves the teacher out on purpose, because a refusal sentence
 * ends up in logs and screenshots. The UI says whom it is about by where the
 * sentence is shown: under the candidate's own row.
 */

/**
 * The codes the staffing policy writes; the generate pre-flight's is the
 * last. A post that changes during the year is refused per period, with the
 * period's dates (src/staffing/staffing-checks.ts), or, to a reader who may
 * not see how it changes, with the verdict alone (..._HIDDEN).
 */
export const STAFFING_CODES = [
  "STAFF_TEACHER_NOT_QUALIFIED",
  "STAFF_TEACHER_OVER_TARGET",
  "STAFF_TEACHER_OVER_TARGET_IN_PERIOD",
  "STAFF_TEACHER_OVER_TARGET_HIDDEN",
  "STAFF_TEACHER_OVER_SCOPE",
  "STAFF_TEACHER_OVER_SCOPE_HIDDEN",
  "STAFF_UNSTAFFED_REQUIREMENTS",
] as const;

const isStaffingCode = (code: string | undefined): code is (typeof STAFFING_CODES)[number] =>
  code !== undefined && (STAFFING_CODES as readonly string[]).includes(code);

/** One WARN finding as a sentence. The code itself is the last-resort fallback. */
export function warningText(t: MessageLookup, warning: StaffingWarning): string {
  return engineMessage(t, { code: warning.code, message: warning.code, params: warning.params });
}

/** A toast says this many sentences of a write's warnings and counts the rest: a restored week can draw one for each class and day. */
export const TOAST_WARNINGS = 3;

/** A sentence of a toast, and whether it carries the explanation of a parked lesson (PARKED_ROWS_MET says it in one of the warnings about each). */
interface Said {
  text: string;
  explains: boolean;
}

/** Each sentence once. Two about a parked lesson that say the same but for the explanation are one, the one that explains. */
function saidOnce(t: MessageLookup, warnings: readonly StaffingWarning[]): Said[] {
  const said = new Map<string, Said>();
  for (const warning of warnings) {
    const parked = warning.code === "PARKED_ROWS_MET";
    const text = warningText(t, warning);
    // An older gateway sends no `explain`, and its every sentence explains (PARAM_DEFAULTS).
    const explains = parked && warning.params.explain !== "no";
    const same = parked ? warningText(t, { ...warning, params: { ...warning.params, explain: "no" } }) : text;
    // A key set again keeps its place in the order.
    if (!said.get(same)?.explains) said.set(same, { text, explains });
  }
  return [...said.values()];
}

/** The first three of a list of sentences, and "och N till" for the rest: for a caller that writes its own sentences (a restored version). */
export function firstSentences(texts: string[], more: (count: number) => string): string[] {
  return texts.length <= TOAST_WARNINGS ? texts : [...texts.slice(0, TOAST_WARNINGS), more(texts.length - TOAST_WARNINGS)];
}

/**
 * The sentences a toast says: each once, three at most, and "och N till" for the rest (`more`, the reader's own words for it).
 * Where the three would hold no explanation and a later sentence has one, the first that has takes the third place: what to do about a
 * parked lesson is never what the cap cuts.
 */
export function warningSentences(t: MessageLookup, more: (count: number) => string, warnings: readonly StaffingWarning[]): string[] {
  const said = saidOnce(t, warnings);
  const shown = said.slice(0, TOAST_WARNINGS);
  const explaining = shown.some((sentence) => sentence.explains) ? undefined : said.find((sentence) => sentence.explains);
  if (explaining) shown[TOAST_WARNINGS - 1] = explaining;
  const rest = said.length - shown.length;
  return [...shown.map((sentence) => sentence.text), ...(rest > 0 ? [more(rest)] : [])];
}

/** The warnings of a write that has no toast of its own to put them in (a step back or forward, a lesson put back). */
export function toastWarnings(t: MessageLookup, more: (count: number) => string, warnings: readonly StaffingWarning[]): void {
  if (warnings.length > 0) toast.warning(warningSentences(t, more, warnings).join(" "), { duration: 12_000 });
}

export interface StaffingRefusal {
  code: (typeof STAFFING_CODES)[number];
  params: Record<string, string | number>;
  /** The gateway's own Swedish sentence, shown when the catalogue lacks the key. */
  message: string;
}

/**
 * The policy's refusal, when `error` is one: a 409 carrying a STAFF_* code.
 * Anything else — a clash, a 403, the network — is null and the caller shows
 * it the way it shows every other failure.
 */
export function staffingRefusal(error: unknown): StaffingRefusal | null {
  if (!(error instanceof ApiError) || error.status !== 409 || !isStaffingCode(error.code)) {
    return null;
  }
  return { code: error.code, params: error.params ?? {}, message: error.message };
}

export function refusalText(t: MessageLookup, refusal: StaffingRefusal): string {
  return engineMessage(t, refusal);
}

/**
 * A save's toast: "saved", or — when the staffing policy warned — the same
 * line as a warning with the policy's sentences under it, held longer than a
 * plain save because it names a behörighet or a limit the admin may want to
 * act on. For the writes that answer 200 with `warnings` and have no notice
 * of their own: the vikarie (never refused, only warned) and a lesson given
 * a new teacher.
 */
export function savedToast(
  t: MessageLookup,
  title: string,
  warnings: StaffingWarning[] | undefined,
  /** Låset vid en flytt (E4): the sentence that says the move locked the lesson, and the button that takes the lock off again. */
  lock?: LockedNote,
  /** Dated lessons the save took out of the calendar: they may carry a vikarie, a log or homework, and the advice to publish again stands as long as a warning does (g565 L-3). */
  removedFromCalendar?: number,
  /** "och N till": given where a write can warn of many classes, and then three sentences are said (warningSentences). */
  more?: (count: number) => string,
  /** En länk dit varningen pekar (förläggningen en lektion lades på), ritad av sidan. Står bredvid upplåsningen när båda finns. */
  link?: ReactNode,
): void {
  const action = lock ? { label: lock.unlock, onClick: lock.onUnlock } : undefined;
  const held = removedFromCalendar ? { duration: 12_000 } : undefined;
  if (!warnings || warnings.length === 0) {
    if (lock) toast.success(title, { description: lock.text, action, duration: held?.duration ?? 8_000 });
    else if (held) toast.success(title, held);
    else toast.success(title);
    return;
  }
  toast.warning(title, {
    description: [...(more ? warningSentences(t, more, warnings) : warnings.map((warning) => warningText(t, warning))), ...(lock ? [lock.text] : [])].join(" "),
    ...(action ? { action, ...(link ? { cancel: link } : {}) } : link ? { action: link } : {}),
    duration: 12_000,
  });
}

/** What a save that locked the lesson says, and how it is taken back (the page's, since the page knows the lesson). */
export interface LockedNote {
  text: string;
  unlock: string;
  onUnlock: () => void;
}
