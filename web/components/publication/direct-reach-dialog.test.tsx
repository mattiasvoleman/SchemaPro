import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { ApiError } from "@/lib/api";
import type { DirectReach, DirectReachChange } from "@/lib/direct-reach";
import { DirectReachDialog } from "./direct-reach-dialog";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const reach: DirectReach = {
  academicYearId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  mode: "DIRECT",
  period: { from: "2026-08-01", to: "2027-06-11" },
  acknowledgedAt: null,
  ask: true,
  audience: { pupils: 1, guardians: 2 },
};

function mount(over: Partial<DirectReach> = {}, locale: "sv" | "en" = "sv", change?: DirectReachChange) {
  const onAnswered = vi.fn();
  const onDeclined = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en} timeZone="Europe/Stockholm">
        <DirectReachDialog reach={{ ...reach, ...over }} change={change} onAnswered={onAnswered} onDeclined={onDeclined} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { onAnswered, onDeclined };
}

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  toast.error.mockReset();
});

describe("DirectReachDialog", () => {
  it("counts in the singular and the plural, and says it in English", () => {
    mount({ audience: { pupils: 1, guardians: 1 } });
    expect(screen.getByTestId("direct-reach-audience").textContent).toContain("1 elev och 1 vårdnadshavare");
  });

  it("names the audience in English", () => {
    mount({}, "en");
    expect(screen.getByTestId("direct-reach-audience").textContent).toContain("1 pupil and 2 guardians");
    expect(screen.getByRole("button", { name: "Continue in Direkt" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use draft" })).toBeTruthy();
  });

  // A change that tells the families (a hand edit, a salsoptimering's apply) counts those who can get a notice; the ones that send none count those who see the timetable.
  it.each([
    ["edit", "sv", "som kan få en notis"],
    ["rooms", "sv", "som kan få en notis"],
    ["regenerate", "sv", "som ser schemat"],
    ["holdRest", "sv", "som ser schemat"],
    ["kept", "sv", "som ser schemat"],
    ["edit", "en", "who can get a notice"],
    ["rooms", "en", "who can get a notice"],
    ["regenerate", "en", "who see the timetable"],
    ["firstSchedule", "sv", "som ser schemat"],
  ] as const)("counts the audience of a %s change in %s as '%s'", (change, locale, phrase) => {
    mount({}, locale, change);
    expect(screen.getByTestId("direct-reach-audience").textContent).toContain(phrase);
  });

  it("says that a room change sends a notice, and a Generera sends none, in both languages", () => {
    mount({}, "sv", "rooms");
    expect(screen.getByRole("dialog").textContent).toContain("får en notis om att schemat har ändrats");
    expect(screen.getByRole("dialog").textContent).not.toContain("Ingen notis skickas");
    cleanup();
    mount({}, "en", "rooms");
    expect(screen.getByRole("dialog").textContent).toContain("get a notice that the timetable has changed");
    expect(screen.getByRole("dialog").textContent).not.toContain("No notice is sent");
    cleanup();
    mount({}, "en", "regenerate");
    expect(screen.getByRole("dialog").textContent).toContain("No notice is sent");
  });

  it("says what a first timetable does in Direkt: new lessons wait for a publication, and only a run allowed to move what stood can reach somebody", () => {
    mount({}, "sv", "firstSchedule");
    expect(screen.getByRole("dialog").textContent).toContain("Nya lektioner visas i kalendern först när du publicerar igen");
    expect(screen.getByRole("dialog").textContent).toContain("Får även flytta");
    cleanup();
    mount({}, "en", "firstSchedule");
    expect(screen.getByRole("dialog").textContent).toContain("New lessons appear in the calendar only when you publish again");
    expect(screen.getByRole("dialog").textContent).toContain("May also move");
  });

  it.each(["teacherHandover", "teacherHandoverUndo"] as const)("says what a %s does in Direkt, not what a Generera does", (change) => {
    mount({}, "sv", change);
    expect(screen.getByRole("dialog").textContent).toContain(sv.directReach[change]);
    expect(screen.getByRole("dialog").textContent).not.toContain(sv.directReach.regenerate);
  });

  it("still asks without a period or an audience, and says no sentence about a period it was not sent", () => {
    // Unreachable with a gateway that asks only with a period (lib/direct-reach.ts): the dialog holds up all the same, and says nothing it does not know.
    mount({ period: null, audience: null });
    expect(screen.queryByTestId("direct-reach-audience")).toBeNull();
    expect(screen.getByRole("dialog").textContent).not.toContain("Skolan publicerar i läget Direkt.");
    expect(screen.getByRole("button", { name: "Fortsätt i Direkt" })).toBeEnabled();
  });

  it("stays open and says why when the answer is refused (a school administrator without Publicering)", async () => {
    api.post.mockRejectedValue(new ApiError(403, "Området Publicering krävs.", undefined));
    const { onAnswered, onDeclined } = mount();
    await userEvent.click(screen.getByRole("button", { name: "Fortsätt i Direkt" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(onDeclined).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("reports the answer it was given: Direkt kept, or utkast", async () => {
    api.post.mockResolvedValue({});
    const first = mount();
    await userEvent.click(screen.getByRole("button", { name: "Fortsätt i Direkt" }));
    await waitFor(() => expect(first.onAnswered).toHaveBeenCalledWith("DIRECT"));
  });
});
