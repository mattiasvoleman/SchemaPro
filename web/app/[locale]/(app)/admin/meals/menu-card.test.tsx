import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { MenuCard } from "./menu-card";

/**
 * Matsedel, the administrator's card on /admin/meals, through the gateway's route and the real messages: a key
 * missing from sv.json or en.json throws here instead of printing its path.
 *
 * What this guards: the week opens on the next with school; only what was changed is sent, with what the page had
 * read; a pasted text is shown split by day before anything is saved, with what it replaces, what has no school
 * and what disagrees with itself left unticked; nothing typed is lost to a refused save; and whoever may not
 * write the menu reads it.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));

const school = vi.hoisted(() => ({ readOnly: false, adminProfile: "FULL" as string | null, breaks: [] as unknown[] }));
vi.mock("@/components/profile-context", () => ({
  useReadOnly: () => school.readOnly,
  useProfile: () => ({ profile: { adminProfile: school.adminProfile } }),
}));
vi.mock("@/lib/queries", () => ({
  useActiveYear: () => ({ activeYear: { id: "y" }, isLoading: false }),
  useSchoolBreaks: () => ({ data: school.breaks, isLoading: false }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// A host running many sessions takes seconds over a test that types.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

const stored = new Map<string, string>();

function renderCard(locale: "sv" | "en" = "sv") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en} timeZone="Europe/Stockholm">
      <QueryClientProvider client={client}>
        <MenuCard />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const box = (name: string) => screen.findByRole("textbox", { name });
const save = () => screen.getByRole("button", { name: "Spara" });
const sent = () => api.put.mock.calls.at(-1)![1] as { days: unknown[] };

beforeEach(() => {
  // Friday 8 January 2027: the next week with school begins on the 11th.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-08T12:00:00"));
  stored.clear();
  school.readOnly = false;
  school.adminProfile = "FULL";
  school.breaks = [];
  api.get.mockReset();
  api.put.mockReset();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  api.get.mockImplementation((path: string) => {
    const query = new URLSearchParams(path.split("?")[1]);
    const days = [...stored].filter(([date]) => date >= query.get("from")! && date <= query.get("to")!).map(([date, text]) => ({ date, text }));
    return Promise.resolve({ days });
  });
  api.put.mockResolvedValue({ changed: [] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the week's fields", () => {
  it("opens on the next week with school and saves only what was changed, with what it had read", async () => {
    stored.set("2027-01-12", "Soppa");
    const user = userEvent.setup();
    renderCard();
    expect(await box("Tisdag 12 januari")).toHaveValue("Soppa");
    expect(screen.getByText("Vecka 2 · 11 januari–15 januari")).toBeInTheDocument();
    expect(screen.getByText("Skriv bara rätterna. Inga namn och inget om någons kost.")).toBeInTheDocument();
    expect(save()).toBeDisabled();

    await user.type(await box("Måndag 11 januari"), "Fisk{Enter}{Enter}Ris ");
    await user.clear(await box("Tisdag 12 januari"));
    await user.click(save());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0]![0]).toBe("/api/v1/menu");
    expect(sent().days).toEqual([
      { date: "2027-01-11", text: "Fisk\nRis", previous: null },
      { date: "2027-01-12", text: null, previous: "Soppa" },
    ]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Matsedeln sparades."));
    await waitFor(() => expect(save()).toBeDisabled());
  });

  it("passes over a week of lov", async () => {
    school.breaks = [{ startDate: "2027-01-11", endDate: "2027-01-15", minGradeLevel: null, maxGradeLevel: null }];
    renderCard();
    expect(await box("Måndag 18 januari")).toBeInTheDocument();
  });

  it("keeps what is typed when the save is refused, and names the days somebody else had changed", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.type(await box("Måndag 11 januari"), "Fisk");
    api.put.mockRejectedValueOnce(new Error("boom"));
    await user.click(save());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(await box("Måndag 11 januari")).toHaveValue("Fisk");

    api.put.mockResolvedValueOnce({ changed: ["2027-01-11"] });
    await user.click(save());
    expect(await screen.findByText("Din text gäller nu för måndag 11 januari.")).toBeInTheDocument();
  });

  it("does not send a text the gateway would refuse", async () => {
    renderCard();
    fireEvent.change(await box("Måndag 11 januari"), { target: { value: "a\n".repeat(13) } });
    expect(screen.getByText("Högst 12 rader.")).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it("is read, not written, by a läsare", async () => {
    stored.set("2027-01-11", "Fisk");
    school.readOnly = true;
    renderCard();
    expect(await box("Måndag 11 januari")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Spara" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Klistra in en matsedel" })).not.toBeInTheDocument();
    expect(screen.getByText("Bara den som sköter driften kan ändra matsedeln.")).toBeInTheDocument();
  });

  it("is said when it cannot be read", async () => {
    api.get.mockRejectedValue(new Error("boom"));
    renderCard();
    expect(await screen.findByText("Matsedeln kunde inte hämtas", {}, { timeout: 5_000 })).toBeInTheDocument();
  });
});

describe("a pasted menu", () => {
  const paste = async (text: string) => {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Klistra in en matsedel" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Matsedeln" }), { target: { value: text } });
    await user.click(screen.getByRole("button", { name: "Dela upp per dag" }));
    return user;
  };

  it("is shown split by day before anything is saved, and saves the ticked days", async () => {
    stored.set("2027-01-11", "Gammal rätt");
    school.breaks = [{ startDate: "2027-01-13", endDate: "2027-01-13", minGradeLevel: null, maxGradeLevel: null }];
    renderCard();
    const user = await paste("Köket hälsar\nMåndag: Fisk\nTisdag 14/1: Soppa\nOnsdag: Pasta");

    expect(await box("Måndag 11 januari")).toHaveValue("Fisk");
    expect(api.put).not.toHaveBeenCalled();
    expect(screen.getByText("Köket hälsar")).toBeInTheDocument();
    const row = (day: string) => screen.getByRole("checkbox", { name: `Spara ${day[0]!.toLowerCase()}${day.slice(1)}` }).closest("li")!;
    expect(within(row("Måndag 11 januari")).getByText("Ersätter befintlig text")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Spara måndag 11 januari" })).toBeChecked();
    // Wednesday the 13th is a studiedag; the 14th is a Thursday, whatever the line says.
    expect(within(row("Onsdag 13 januari")).getByText("Ingen skola")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Spara onsdag 13 januari" })).not.toBeChecked();
    expect(within(row("Torsdag 14 januari")).getByText("Det står tisdag, men 14 januari är en torsdag.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Spara torsdag 14 januari" })).not.toBeChecked();

    await user.click(screen.getByRole("checkbox", { name: "Spara onsdag 13 januari" }));
    await user.click(save());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(sent().days).toEqual([
      { date: "2027-01-11", text: "Fisk", previous: "Gammal rätt" },
      { date: "2027-01-13", text: "Pasta", previous: null },
    ]);
    // Saved: back to the week's fields.
    await waitFor(() => expect(screen.queryByRole("checkbox")).not.toBeInTheDocument());
  });

  it("stays when the save is refused", async () => {
    renderCard();
    const user = await paste("Måndag: Fisk");
    api.put.mockRejectedValueOnce(new Error("boom"));
    await user.click(await screen.findByRole("button", { name: "Spara" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(await box("Måndag 11 januari")).toHaveValue("Fisk");
  });

  it("says when there is no day in it", async () => {
    renderCard();
    await paste("Fisk och potatis");
    expect(await screen.findByText("Hittade inga dagar. Börja varje dag med en veckodag eller ett datum.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Matsedeln" })).toHaveValue("Fisk och potatis");
  });

  it("speaks English where the page does", async () => {
    renderCard("en");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Paste a menu" }));
    fireEvent.change(screen.getByRole("textbox", { name: "The menu" }), { target: { value: "Tuesday 14/1: Soup" } });
    await user.click(screen.getByRole("button", { name: "Split into days" }));
    expect(await screen.findByText("It says Tuesday, but January 14 is a Thursday.")).toBeInTheDocument();
  });
});
