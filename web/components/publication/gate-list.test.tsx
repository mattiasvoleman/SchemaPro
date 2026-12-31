import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import {
  GATE_CODES,
  GATE_OF_POLICY,
  GATE_POLICY_KEYS,
  type GateCode,
  type GateItem,
} from "@/lib/publication-types";
import { GateList } from "./gate-list";

/**
 * The named checks before a publish, in both languages. The finding
 * PUB_DEVIATIONS (Bästa möjliga schema: rules that gave way in the latest
 * applied timetable) is a code of the gateway's and a column of the school's
 * policy; the web names it in three places that have to agree, and in two
 * languages.
 */

type Messages = Record<string, unknown>;
const publishing = (messages: unknown) => (messages as { publishing: { gates: Messages; policy: Messages } }).publishing;

const gate = (code: GateCode, severity: GateItem["severity"], count: number, labels: string[] = []): GateItem => ({
  code,
  severity,
  count,
  items: labels.map((label) => ({ label })),
  params: {},
});

function renderGates(locale: "sv" | "en", gates: GateItem[]) {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en} timeZone="Europe/Stockholm">
      <GateList gates={gates} />
    </NextIntlClientProvider>,
  );
}

describe("the check PUB_DEVIATIONS", () => {
  it("is a code the web knows, with the policy column the gateway names for it", () => {
    expect(GATE_CODES).toContain("PUB_DEVIATIONS");
    expect(GATE_POLICY_KEYS).toContain("gateDeviations");
    expect(GATE_OF_POLICY.gateDeviations).toBe("PUB_DEVIATIONS");
  });

  it("is said in Swedish as a warning, counted, with the avsteg listed", () => {
    renderGates("sv", [gate("PUB_DEVIATIONS", "WARN", 2, ["Taket på 360 minuter gav vika", "Rumslåset gav vika"])]);

    const text = screen.getByRole("list", { name: "Kontroller" }).textContent ?? "";
    expect(text).toContain("Varnar:");
    expect(text).toContain("2 regler gav vika i det senast tillämpade schemaförslaget (Bästa möjliga schema)");
    const inner = within(screen.getByRole("list", { name: "Kontroller" })).getAllByRole("list")[0]!;
    expect(within(inner).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Taket på 360 minuter gav vika",
      "Rumslåset gav vika",
    ]);
  });

  it("is said in English, in the singular for one", () => {
    renderGates("en", [gate("PUB_DEVIATIONS", "WARN", 1)]);

    const text = screen.getByRole("list", { name: "Checks" }).textContent ?? "";
    expect(text).toContain("1 rule gave way in the latest applied timetable proposal (Best possible timetable)");
    expect(text).toContain("publish anyway");
  });

  it("stops the publish in words when the school chose to refuse on it", () => {
    renderGates("sv", [gate("PUB_DEVIATIONS", "REFUSE", 1)]);
    expect(screen.getByRole("list", { name: "Kontroller" }).textContent).toContain("Stoppar:");
  });
});

describe("the check PUB_LUNCH_BREAK", () => {
  it("is a code the web knows, with the policy column the gateway names for it", () => {
    expect(GATE_CODES).toContain("PUB_LUNCH_BREAK");
    expect(GATE_POLICY_KEYS).toContain("gateLunchBreak");
    expect(GATE_OF_POLICY.gateLunchBreak).toBe("PUB_LUNCH_BREAK");
  });

  it("says the class-days in Swedish and in English, the classes and days listed", () => {
    const swedish = renderGates("sv", [gate("PUB_LUNCH_BREAK", "WARN", 2, ["7A, mån", "8B, tors"])]);
    const text = screen.getByRole("list", { name: "Kontroller" }).textContent ?? "";
    expect(text).toContain("2 klassdagar har ingen lunchrast i schemat som publiceras");
    const inner = within(screen.getByRole("list", { name: "Kontroller" })).getAllByRole("list")[0]!;
    expect(within(inner).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["7A, mån", "8B, tors"]);
    swedish.unmount();

    renderGates("en", [gate("PUB_LUNCH_BREAK", "REFUSE", 1)]);
    expect(screen.getByRole("list", { name: "Checks" }).textContent).toContain("1 class day has no lunch break in the timetable being published");
  });
});

describe("the check PUB_MOVED_CLASHES", () => {
  const moved = (from?: string): GateItem => ({
    code: "PUB_MOVED_CLASHES",
    severity: "WARN",
    count: 1,
    items: [{ label: "Elever dubbelbokade: A och det flyttade passet B", ...(from ? { from, to: from } : {}) }],
    params: {},
  });

  it("is a code the web knows, said counted in both languages", () => {
    const swedish = renderGates("sv", [moved("2027-01-11")]);
    expect(screen.getByRole("list", { name: "Kontroller" }).textContent).toContain("1 dubbelbokning i kalendern med ett flyttat pass");
    swedish.unmount();
    renderGates("en", [moved("2027-01-11")]);
    expect(screen.getByRole("list", { name: "Checks" }).textContent).toContain("1 double booking in the calendar with a moved lesson");
  });

  it("links a line to its first day in the Day planner, in a new tab, named by the line", () => {
    renderGates("sv", [moved("2027-01-11")]);
    const link = screen.getByRole("link", { name: /Öppna dagen i Dagsplaneringen ?\(Elever dubbelbokade: A och det flyttade passet B, öppnas i en ny flik\)/ });
    expect(link.getAttribute("href")).toContain("/admin/lessons?date=2027-01-11");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.queryByRole("link", { name: /Visa klassens vecka/ })).not.toBeInTheDocument();
  });

  it("gives no link to a line without a day, and none to another check whose line has one", () => {
    renderGates("sv", [moved(), { ...gate("PUB_RANGE_GAP", "WARN", 1), items: [{ label: "lucka", from: "2027-01-11", to: "2027-01-15" }] }]);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("a check the page does not know", () => {
  // A newer gateway answering a page that has not been reloaded: next-intl would show the raw key `publishing.gates.PUB_FROM_THE_FUTURE`.
  const unknown = gate("PUB_FROM_THE_FUTURE" as GateCode, "INFO", 3, ["Matematik · 7B"]);

  it("is said in words in Swedish, with its list, and not as the raw key", () => {
    renderGates("sv", [unknown]);
    const text = screen.getByRole("list", { name: "Kontroller" }).textContent ?? "";
    expect(text).toContain("Publiceringen har en anmärkning som den här versionen av sidan inte känner till. Ladda om sidan.");
    expect(text).toContain("Matematik · 7B");
    expect(text).not.toContain("PUB_FROM_THE_FUTURE");
    expect(text).not.toContain("publishing.gates");
  });

  it("is said in words in English", () => {
    renderGates("en", [unknown]);
    const text = screen.getByRole("list", { name: "Checks" }).textContent ?? "";
    expect(text).toContain("does not know. Reload the page.");
    expect(text).not.toContain("PUB_FROM_THE_FUTURE");
  });

  it("leaves the checks it knows as they were, beside it", () => {
    renderGates("sv", [gate("PUB_ROWS_KEPT", "INFO", 1), unknown]);
    const text = screen.getByRole("list", { name: "Kontroller" }).textContent ?? "";
    expect(text).toContain("1 rad står kvar med de elever och klasser den har: den har hänt eller har närvaro");
    expect(text).toContain("Ladda om sidan.");
  });
});

describe.each([
  ["sv", sv],
  ["en", en],
])("the checks in %s", (_, messages) => {
  it("have a sentence for every code the gateway can name", () => {
    const gates = publishing(messages).gates;
    expect(GATE_CODES.filter((code) => typeof gates[code] !== "string")).toEqual([]);
  });

  it("have a heading in the policy for every code a school can set", () => {
    const policy = publishing(messages).policy;
    const settable = GATE_POLICY_KEYS.map((key) => GATE_OF_POLICY[key]);
    expect(settable.filter((code) => typeof policy[code] !== "string")).toEqual([]);
  });
});

describe("the checks PUB_RAST and PUB_DAY_CAP (L2a)", () => {
  const found: GateItem = {
    code: "PUB_RAST",
    severity: "WARN",
    count: 1,
    items: [{ label: "Matematik · 7A, mån 09:00", groupId: "g 1" }],
    params: {},
  };

  it("links each class's lesson to that class's week in the year checked, in a new tab, and says which entry the link is for", () => {
    render(
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <GateList gates={[found]} yearId="y1" />
      </NextIntlClientProvider>,
    );
    const link = screen.getByRole("link", { name: /Visa klassens vecka/ });
    expect(link.getAttribute("href")).toMatch(/\/admin\/timetable\?view=resources&group=g%201&year=y1$/);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.textContent).toContain("Matematik · 7A, mån 09:00, öppnas i en ny flik");
  });

  it("names both codes and draws no link for an entry that is no class's", () => {
    for (const code of ["PUB_RAST", "PUB_DAY_CAP"]) {
      expect(GATE_CODES).toContain(code);
      expect(Object.keys(publishing(sv).gates)).toContain(code);
      expect(Object.keys(publishing(en).gates)).toContain(code);
    }
    renderGates("sv", [gate("PUB_DAY_CAP", "WARN", 1, ["7A, mån: 8 lektioner (högst 7)"])]);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

// "Or publish anyway" is true only of a warning: a school that refuses on the check offers no such thing (g805 F10).
describe.each([
  ["PUB_LUNCH_BREAK", "Flytta en lektion ur lunchtiden", "Move a lesson out of the lunch time"],
  ["PUB_RAST", "Flytta lektionen", "Move the lesson"],
  ["PUB_DAY_CAP", "Flytta en lektion till en annan dag", "Move a lesson to another day"],
] as const)("what %s says to do", (code, swedish, english) => {
  it.each([
    ["sv", "Kontroller", swedish, `${swedish}, eller publicera ändå.`],
    ["en", "Checks", english, `${english}, or publish anyway.`],
  ] as const)("follows the level in %s", (locale, list, alone, anyway) => {
    const warned = renderGates(locale, [gate(code, "WARN", 1)]);
    expect(screen.getByRole("list", { name: list }).textContent).toContain(anyway);
    warned.unmount();

    renderGates(locale, [gate(code, "REFUSE", 1)]);
    const text = screen.getByRole("list", { name: list }).textContent ?? "";
    expect(text).toContain(`${alone}.`);
    expect(text).not.toMatch(/publicera ändå|publish anyway/);
  });
});
