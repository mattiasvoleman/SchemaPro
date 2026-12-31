import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * SKRIV IN FÖRLÄGGNINGARNA, the web's types held to the gateway's source (E4b). The web's WriteInAnswer, WriteInNotWritten and WriteInReason (lib/placement-write-in.ts) say what the gateway answers
 * (src/requirement-placements/placement-write-in.service.ts PlacementWriteInResult and placement-write-in.ts NotWrittenRow, NotWrittenReason): a field the gateway renames or a reason it adds
 * falls here until the web has it, as the sentence that says each reason would otherwise be missing.
 */

const ROOT = join(__dirname, "..", "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const SERVICE = read("src/requirement-placements/placement-write-in.service.ts");
const PLAN = read("src/requirement-placements/placement-write-in.ts");
const WEB = read("web/lib/placement-write-in.ts");
const DIALOG = read("web/components/placements/write-in-dialog.tsx");

/** The members (names, optional or not) of an exported interface, read from the source text. */
function membersOf(source: string, name: string): string[] {
  const start = source.indexOf(`export interface ${name} {`);
  if (start < 0) throw new Error(`${name} is not in the source`);
  const body = source.slice(start, source.indexOf("\n}\n", start));
  return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((match) => match[1]!).sort();
}

describe("the web's types for Skriv in förläggningarna, against the gateway's", () => {
  it("answers the fields the gateway answers, a preview and a write alike", () => {
    expect(membersOf(WEB, "WriteInAnswer")).toEqual(membersOf(SERVICE, "PlacementWriteInResult"));
  });

  it("names a left förläggning by the fields the gateway names it by", () => {
    expect(membersOf(WEB, "WriteInNotWritten")).toEqual(membersOf(PLAN, "NotWrittenRow"));
  });

  it("knows each reason a förläggning is left, and no other", () => {
    const reasons = (source: string, name: string): string[] =>
      [...(new RegExp(`export type ${name} =([^;]*);`).exec(source)?.[1] ?? "").matchAll(/'(\w+)'|"(\w+)"/g)].map((match) => match[1] ?? match[2]!).sort();
    expect(reasons(WEB, "WriteInReason")).toEqual(reasons(PLAN, "NotWrittenReason"));
    expect(reasons(WEB, "WriteInReason")).toEqual(["BLOCK", "NO_ROOM", "PARKED", "REFUSED"]);
  });

  it("has a sentence for each of the four rooms the generator does not take (RoomRefusalReason), and the dialog tells them apart by the same four", () => {
    const quoted = (text: string): string[] => [...text.matchAll(/["'](\w+)["']/g)].map((match) => match[1]!).sort();
    const gateway = quoted(/export type RoomRefusalReason =([^;]*);/.exec(PLAN)?.[1] ?? "");
    const dialog = quoted(/const ROOM_REASONS = \[([^\]]*)\]/.exec(DIALOG)?.[1] ?? "");
    expect(gateway).toEqual(["LOCK", "SEATS", "TYPE", "YEARS"]);
    expect(dialog).toEqual(gateway);
    expect(Object.keys(sv.writeIn.roomNotAllowed).sort()).toEqual([...gateway, "OTHER"].sort());
  });

  it("counts a Generera job as running for as long as the gateway does, on the route that lists the year's jobs", () => {
    expect(read("src/optimization/schedule-candidates.service.ts")).toContain("export const GENERATE_JOB_WINDOW_MS = 15 * 60 * 1000;");
    expect(WEB).toContain("export const GENERATE_RUNNING_MS = 15 * 60 * 1000;");
    expect(read("src/optimization/optimization.controller.ts")).toMatch(/@Get\('jobs'\)\s+listJobs\(\s+@Query\('academicYearId'/);
    expect(WEB).toContain("/api/v1/optimization/jobs?academicYearId=");
  });

  it("asks the paths the gateway has: a GET with the year in the query and a POST with it in the body, on one route", () => {
    const controller = read("src/requirement-placements/placement-write-in.controller.ts");
    expect(controller).toContain("@Controller('api/v1/placement-write-in')");
    expect(controller).toMatch(/@Get\(\)\s+preview\(@Query\('academicYearId'/);
    expect(controller).toMatch(/@Post\(\)\s+write\(@Body\(\) dto: WriteInPlacementsDto/);
    expect(WEB).toContain("/api/v1/placement-write-in?academicYearId=");
    expect(WEB).toContain('api.post<WriteInAnswer>("/api/v1/placement-write-in", { academicYearId })');
  });
});
