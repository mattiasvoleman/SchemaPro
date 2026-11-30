import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROBLEM_CODES } from "@/lib/problem-codes";

/*
 * The params the web's sentences of the mass edit's refusals read (lib/problem-codes.ts) are the params the gateway sends (src/calendar/mass-edit.service.ts). problem-codes.contract.test.ts looks for a
 * param's name near the line that sends the code, and finds `names` in the variable of that name beside `params: { …, lessons: names }`, so a param renamed in the gateway left every test green and the
 * sentence said "undefined" (g564). This reads the object that is sent with each code of the mass edit and holds every param the web declares to be a key of it.
 */
const SERVICE = readFileSync(join(__dirname, "..", "..", "src", "calendar", "mass-edit.service.ts"), "utf8");

/** The keys of the `params: { … }` object that follows `code: CODE,` in the service (a key is `name:` or a shorthand `name`). */
function sentKeys(code: string): string[] {
  const at = SERVICE.indexOf(`code: ${code},`);
  if (at < 0) return [];
  const object = /params: \{([^}]*)\}/.exec(SERVICE.slice(at, at + 600))?.[1] ?? "";
  return object
    .split(",")
    .map((part) => part.trim().split(":")[0]!.trim())
    .filter((key) => /^[A-Za-z_]\w*$/.test(key));
}

describe("the params of the mass edit's refusals, as the gateway sends them and the web reads them", () => {
  it.each(["MASS_EDIT_ANSWER_CHANGED", "MASS_EDIT_TIMED_OUT", "MASS_EDIT_LESSON_GONE"])("%s: every param the web declares is a key of the object the gateway sends", (code) => {
    const declared = (PROBLEM_CODES[code] ?? []).map((name) => name.replace("?", ""));
    const sent = sentKeys(code);
    expect(sent.length, `no params found for ${code} in mass-edit.service.ts`).toBeGreaterThan(0);
    for (const name of declared) expect(sent, `${code}: the web reads {${name}}, which the gateway does not send`).toContain(name);
  });
});
