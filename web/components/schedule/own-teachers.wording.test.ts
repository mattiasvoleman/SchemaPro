import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * WHAT THE LIST MAY CLAIM (omgång 20, T1, DEPLOYMENT §35.25). Measured on one week built on a school's form, with guessed teachers: the list carried out laid it in one of
 * three runs. The card says that and no more, and in particular never that carrying the list out gives a schedule.
 */
describe("the list's words", () => {
  it("says that a post for several years may stand under each of them", () => {
    expect(sv.ownTeachers.explain).toContain("En post för flera årskurser kan stå, och räknas, under var och en av dem.");
    expect(en.ownTeachers.explain).toContain("A post for several years may be listed, and counted, under each of them.");
  });

  it("say what was measured and that it is no promise, in both languages", () => {
    expect(sv.ownTeachers.noPromise).toBe(
      "Det räcker inte alltid: i en provmätning på en testvecka fick motorn fram ett schema i en av tre körningar när varje markerad post hade fått en egen lärare. Lärarna måste också finnas.",
    );
    expect(en.ownTeachers.noPromise).toBe(
      "It is not always enough: in a trial on a test week, the engine found a schedule in one of three runs once every marked post had a teacher of its own. The teachers must also exist.",
    );
  });

  it("promise nothing anywhere in the list: no sentence says that the week is then laid", () => {
    for (const [locale, texts] of [["sv", sv.ownTeachers], ["en", en.ownTeachers]] as const) {
      for (const [key, value] of Object.entries(texts)) {
        if (key === "noPromise") continue;
        expect(value, `${locale} ${key}`).not.toMatch(locale === "sv" ? /går att lägga|får ett schema|löser/i : /can be placed|will be laid|gets a schedule|solves/i);
      }
    }
  });
});
