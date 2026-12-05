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
