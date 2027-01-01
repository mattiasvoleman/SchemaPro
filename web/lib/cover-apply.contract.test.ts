import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * POST /cover/days/:date/apply (Fördela dagen: skriv): the page's answer type has every field the gateway's apply says it answers, `unnotified`
 * among them (NoticeReport through `unsaid`), and the service answers a lost press with `applied: 0` and `alreadyApplied` (E5a, tidsgränserna rad 8).
 */
const ROOT = join(__dirname, "..", "..");
const SERVICE = readFileSync(join(ROOT, "src", "cover", "cover-suggestions.service.ts"), "utf8");
const QUERIES = readFileSync(join(ROOT, "web", "lib", "cover-queries.ts"), "utf8");

const fieldsOf = (body: string): string[] => [...body.matchAll(/(\w+)\??:/g)].map((match) => match[1]!).sort();

describe("the apply of a day's proposal", () => {
  it("answers what the page's type holds", () => {
    const gateway = /async apply\(date: string, dto: ApplyDto, user: AuthenticatedUser\): Promise<\{([^}]*)\} & Partial<NoticeReport>>/.exec(SERVICE);
    expect(gateway, "the gateway's apply signature").not.toBeNull();
    const web = /export interface ApplyDayAnswer \{([^}]*)\}/.exec(QUERIES);
    expect(web, "the web's answer type").not.toBeNull();
    expect(fieldsOf(web![1]!)).toEqual([...fieldsOf(gateway![1]!), "unnotified"].sort());
  });

  it("answers a press after a lost answer as done, and only then", () => {
    expect(SERVICE).toContain("return { applied: 0, alreadyApplied: outcome.already };");
    expect(SERVICE).toContain("if (await alreadyDecided(tx, dto.items, user.userId ?? null))");
  });
});

/*
 * POST /cover/weeks/:date/proposal and /apply (Fördela veckan): the proposal's fields are the gateway's by name, and the week's apply answers what the
 * day's does.
 */
const WEEK = readFileSync(join(ROOT, "src", "cover", "week-proposal.ts"), "utf8");
const TYPES = readFileSync(join(ROOT, "web", "lib", "cover-types.ts"), "utf8");

/** The names of an interface's own fields: the lines indented once. */
const ownFields = (source: string): string[] => {
  const body = /export interface WeekProposal \{\n([\s\S]*?)\n\}/.exec(source);
  expect(body, "the WeekProposal interface").not.toBeNull();
  return [...body![1]!.matchAll(/^ {2}(\w+)\??:/gm)].map((match) => match[1]!).sort();
};

describe("Fördela veckan", () => {
  it("reads the fields the gateway's week proposal has", () => {
    expect(ownFields(TYPES)).toEqual(ownFields(WEEK));
  });

  it("applies with the answer the day's apply has", () => {
    expect(SERVICE).toMatch(
      /async applyWeek\(date: string, dto: ApplyWeekDto, user: AuthenticatedUser\): Promise<\{ applied: number; alreadyApplied\?: number \} & Partial<NoticeReport>>/,
    );
    expect(QUERIES).toContain("api.post<ApplyDayAnswer>(`/api/v1/cover/weeks/${date}/apply`");
  });
});
