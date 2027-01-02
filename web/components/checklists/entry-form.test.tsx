import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntryForm } from "./entry-form";

/**
 * The day a consent is dated by default is the SCHOOL's day (g447 L-4): the gateway dates it in the school's zone, and a browser elsewhere can be on another day, which the gateway
 * then refuses as a day in the future. 15:30 UTC on the 12th is 00:30 on the 13th in Tokyo.
 */
const school = vi.hoisted(() => ({ current: null as null | { timezone: string } }));
vi.mock("next-intl", () => ({ useLocale: () => "sv", useTranslations: () => (key: string) => key }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ school: school.current }) }));
vi.mock("@/lib/checklists-queries", () => ({ useChecklistActions: () => ({ record: { isPending: false, mutateAsync: vi.fn() } }) }));
vi.mock("./use-checklists-text", () => ({ useChecklistsText: () => ({ t: (key: string) => key, tCommon: (key: string) => key, refusal: () => "" }) }));

const renderForm = () => render(<EntryForm listId="l-1" kind="GRANTED" studentIds={["s-1"]} appNoes={[]} onDone={() => undefined} onCancel={() => undefined} />);
const dayField = () => screen.getByLabelText(/entry\.dateLabel/) as HTMLInputElement;

afterEach(() => {
  vi.useRealTimers();
});

describe("the day a consent is dated by default", () => {
  it.each([
    [{ timezone: "Asia/Tokyo" }, "2026-12-13"],
    [{ timezone: "America/Los_Angeles" }, "2026-12-12"],
  ])("is the school's own day (%j)", (ofSchool, day) => {
    vi.useFakeTimers({ now: new Date("2026-12-12T15:30:00Z"), toFake: ["Date"] });
    school.current = ofSchool;
    renderForm();
    expect(dayField().value).toBe(day);
  });

  // 23:30 UTC on the 12th is 00:30 on the 13th in Stockholm, and still the 12th in this runner's browser.
  it.each([
    ["no school", null],
    ["a zone Intl does not know", { timezone: "Norra/Skolan" }],
  ])("is Stockholm's where there is %s, as the gateway's is", (_why, ofSchool) => {
    vi.useFakeTimers({ now: new Date("2026-12-12T23:30:00Z"), toFake: ["Date"] });
    school.current = ofSchool;
    renderForm();
    expect(dayField().value).toBe("2026-12-13");
  });
});
