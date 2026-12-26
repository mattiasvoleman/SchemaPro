import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TimetableGrid } from "./timetable-grid";

/*
 * WHAT A DAY HOLDS AGAINST IT, said by the grid under the day's name (L2a; lib/day-flags.ts counts it). On a phone the headings are the buttons that choose a day, so the line is said under
 * them for the day shown.
 */

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string) => key,
}));

const notes = new Map([
  [1, "2 lektioner på rast"],
  [3, "8 lektioner, högst 7"],
]);

const phone = (matches: boolean) => vi.stubGlobal("matchMedia", () => ({ matches, addEventListener: () => undefined, removeEventListener: () => undefined }));

beforeEach(() => phone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the day headings", () => {
  it("say each day's line under its name, and nothing for a day with none", () => {
    render(<TimetableGrid lessons={[]} board dayNotes={notes} />);
    expect(screen.getByText("2 lektioner på rast").parentElement!.textContent).toBe("monday2 lektioner på rast");
    expect(screen.getByText("8 lektioner, högst 7").parentElement!.textContent).toBe("wednesday8 lektioner, högst 7");
  });

  it("say on a phone the line of the day that is shown, and no other day's", () => {
    // A Wednesday: the narrow board opens on today's weekday.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T10:00:00"));
    phone(true);
    render(<TimetableGrid lessons={[]} editable board dayNotes={notes} />);
    expect(screen.getByText("8 lektioner, högst 7")).toBeTruthy();
    expect(screen.queryByText("2 lektioner på rast")).toBeNull();
  });

  it("says nothing without notes", () => {
    render(<TimetableGrid lessons={[]} board />);
    expect(screen.queryByText(/lektioner/)).toBeNull();
  });
});
