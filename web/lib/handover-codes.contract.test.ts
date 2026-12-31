import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "next-intl";
import { beforeAll, describe, expect, it } from "vitest";
import { engineMessage, type MessageLookup } from "@/lib/engine-message";
import type { ProblemLookup } from "@/lib/api-error-text";
import { loadProblemCodes } from "@/lib/problem-code-loader";
import { problemSentence } from "@/lib/problem-sentences";
import { LEFT_REASONS, NOTE_CODES } from "@/lib/teacher-handover";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * Every code Pröva and a handover's run can answer with has a sentence in both languages, out of the catalogue the page reads: engineMessages for the tjänst's and the
 * behörighet's (STAFF_*), common.codes for the gateway's, teacherHandover for the notes, the clashes and what a run leaves. The codes are read from the gateway's sources
 * as text, so a new one has to be given its sentence here before it reaches a school as a code or in English.
 */

const gateway = join(__dirname, "..", "..", "src");
const source = (path: string) => readFileSync(join(gateway, path), "utf8");
const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]!))];

const checks = source("staffing/staffing-checks.ts");
const codes = source("teacher-handover/teacher-handover.codes.ts");
const service = source("teacher-handover/teacher-handover.service.ts");
const step = source("teacher-handover/teacher-handover.step.ts");
const undo = source("teacher-handover/teacher-handover.undo.ts");
const run = source("teacher-handover/teacher-handover.run.ts");
const restWrite = source("teacher-handover/teacher-handover.rest-write.ts");

/** The findings about a teacher: all the STAFF_ codes but Generera's own, which is about posts with no teacher. */
const FINDINGS = all(checks, /export const STAFF_\w+ = '(STAFF_\w+)' as const;/g).filter((code) => code !== "STAFF_UNSTAFFED_REQUIREMENTS");
/** What a check gives with each finding. A new finding has to be written down here. */
const GIVEN: Record<string, Record<string, string | number>> = {
  STAFF_TEACHER_NOT_QUALIFIED: { role: "LEAD", subject: "Matematik", grades: "7" },
  STAFF_TEACHER_OVER_TARGET: { role: "LEAD", minutes: 1200, target: 1080, limit: 1134, tolerance: 5 },
  STAFF_TEACHER_OVER_TARGET_IN_PERIOD: { role: "LEAD", minutes: 1200, target: 1080, limit: 1134, tolerance: 5, from: "2027-01-11", to: "2027-06-11" },
  STAFF_TEACHER_OVER_TARGET_HIDDEN: { role: "LEAD", tolerance: 5 },
  STAFF_TEACHER_OVER_SCOPE: { role: "LEAD", hours: "1122,5", limit: "1100" },
  STAFF_TEACHER_OVER_SCOPE_HIDDEN: { role: "LEAD" },
};

const WITHOUT_FIGURES = new Map(
  [...checks.match(/STAFF_WITHOUT_FIGURES[^=]*= \{([\s\S]*?)\};/)![1]!.matchAll(/\[(\w+)\]: (\w+),/g)].map((match) => [match[1]!, match[2]!]),
);
const ROW_PARAMS = new Set(all(codes.match(/ROW_PARAMS: ReadonlySet<string> = new Set\(\[([^\]]+)\]\)/)![1]!, /'(\w+)'/g));
/** The row keeps a finding without its figures, and only the values of ROW_PARAMS. */
const kept = (params: Record<string, string | number>) => Object.fromEntries(Object.entries(params).filter(([name]) => ROW_PARAMS.has(name)));
/** The codes the job itself and a refused step put on a row, with what the row then holds. */
const ON_A_ROW: Array<[string, Record<string, string | number>]> = [
  ...all(codes, /export const (TEACHER_HANDOVER_\w+) = /g).map((code): [string, Record<string, string | number>] => [code, {}]),
  ...all(step + undo + run, /new StepRefused\((TEACHER_HANDOVER_\w+)/g).map((code): [string, Record<string, string | number>] => [code, { who: "TO" }]),
];

const NOTES = all(service.slice(service.indexOf("export type HandoverNoteCode"), service.indexOf("export interface HandoverChange")), /^\s*\| '([A-Z_]+)'/gm);
const CLASHES = all(service.match(/export interface HandoverConflict \{\s*kind: ([^;]+);/)![1]!, /'([A-Z_]+)'/g);
// The last step's: said as they are written, or named in a variable first.
const REST = [...all(restWrite, /\bleft\([^\n]*?, '([A-Z_]+)', g\)/g), ...all(restWrite, /(?:leftBecause|reason)(?: \?\?=| =)[^;\n]*?'([A-Z_]{4,})'/g)];
const LEFT = [...new Set([...all(step, /reason: '([A-Z_]+)'/g), ...all(undo, /\bleft\([^\n]*?, '([A-Z_]+)', g\)/g), ...REST, ...CLASHES])];

describe.each([
  ["sv", sv],
  ["en", en],
] as const)("Överlämningens koder i ord (%s)", (locale, messages) => {
  const engine = createTranslator({ locale, messages, namespace: "engineMessages", onError: () => undefined }) as unknown as MessageLookup;
  const common = createTranslator({ locale, messages, namespace: "common", onError: () => undefined }) as unknown as ProblemLookup;
  const own = messages.teacherHandover as unknown as Record<"note" | "conflict" | "reason", Record<string, string>>;
  beforeAll(async () => {
    await loadProblemCodes();
  });

  it("reads codes from the sources", () => {
    expect(FINDINGS.length).toBeGreaterThanOrEqual(6);
    expect(ON_A_ROW.map(([code]) => code)).toEqual(expect.arrayContaining(["TEACHER_HANDOVER_ABANDONED", "TEACHER_HANDOVER_INTERRUPTED", "TEACHER_HANDOVER_FAILED", "TEACHER_HANDOVER_PERSON_GONE", "TEACHER_HANDOVER_OTHER_YEAR"]));
    expect(NOTES.length).toBeGreaterThanOrEqual(18);
    expect(CLASHES.length).toBeGreaterThanOrEqual(9);
    expect(LEFT).toEqual(expect.arrayContaining(["POST_GONE", "SUCCESSOR_BUSY", "HALVES_DIFFER", "LEAVING_BUSY", "CLASS_WOULD_HAVE_NONE", "CANNOT_APPOINT", "BOARD_DECISION"]));
  });

  it.each(FINDINGS)("says Pröva's finding %s", (code) => {
    expect(GIVEN[code], `write down what the check gives with ${code}`).toBeDefined();
    expect(engineMessage(engine, { code, message: "NO SENTENCE", params: GIVEN[code] })).not.toBe("NO SENTENCE");
  });

  it.each(FINDINGS)("says a step refused for %s, with what the row keeps of it", (code) => {
    const stored = WITHOUT_FIGURES.get(code) ?? code;
    expect(engineMessage(engine, { code: stored, message: "NO SENTENCE", params: kept(GIVEN[code] ?? {}) })).not.toBe("NO SENTENCE");
  });

  it.each(ON_A_ROW)("says a run that ended on %s", (code, params) => {
    expect(problemSentence(code, params, common)).toEqual(expect.any(String));
    expect(problemSentence(code, params, common)).not.toContain("codes.");
  });

  it.each(NOTES)("says the note %s, which the page knows", (code) => {
    expect(NOTE_CODES as readonly string[]).toContain(code);
    expect(own.note[code]).toEqual(expect.any(String));
  });

  it.each(CLASHES)("says the clash %s", (kind) => {
    expect(own.conflict[kind]).toEqual(expect.any(String));
  });

  it.each(LEFT)("says why something was left: %s", (reason) => {
    expect(LEFT_REASONS as readonly string[]).toContain(reason);
    expect(own.reason[reason]).toEqual(expect.any(String));
  });
});
