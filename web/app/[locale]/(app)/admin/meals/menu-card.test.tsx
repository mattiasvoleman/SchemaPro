import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
 * and what disagrees with itself left unticked; nothing typed is lost to a refused save; focus follows what a
 * press opens and no button that goes away or is blocked drops it; and whoever may not write the menu reads it.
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
  render(
    <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en} timeZone="Europe/Stockholm">
      <QueryClientProvider client={client}>
        <MenuCard />
        <a href="/admin/people">Personal</a>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { client };
}

const box = (name: string) => screen.findByRole("textbox", { name });
const save = () => screen.getByRole("button", { name: "Spara" });
const sent = () => api.put.mock.calls.at(-1)![1] as { days: unknown[] };
const blocked = () => expect(save()).toHaveAttribute("aria-disabled", "true");
const button = (name: string) => screen.getByRole("button", { name });

/** Opens the paste box, fills it and asks for the split. */
async function paste(text: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Klistra in en matsedel" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Matsedeln" }), { target: { value: text } });
  await user.click(button("Dela upp per dag"));
  return user;
}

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
    blocked();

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
    await waitFor(() => blocked());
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

  it("does not call what was typed while a save was on its way somebody else's change", async () => {
    const user = userEvent.setup();
    renderCard();
    const monday = await box("Måndag 11 januari");
    await user.type(monday, "Fisk");
    let release: () => void = () => {};
    api.put.mockImplementationOnce(() => {
      stored.set("2027-01-11", "Fisk");
      return new Promise((resolve) => (release = () => resolve({ changed: [] })));
    });
    await user.click(save());
    await user.type(monday, " och ris");
    await act(async () => release());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    await user.click(save());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
    expect(sent().days).toEqual([{ date: "2027-01-11", text: "Fisk och ris", previous: "Fisk" }]);
  });

  it("does not send a text the gateway would refuse", async () => {
    renderCard();
    fireEvent.change(await box("Måndag 11 januari"), { target: { value: "a\n".repeat(13) } });
    expect(screen.getByText("Högst 12 rader.")).toBeInTheDocument();
    blocked();
    fireEvent.click(save());
    expect(api.put).not.toHaveBeenCalled();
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

describe("where focus goes", () => {
  const found = (name: string) => screen.findByRole("heading", { name });

  it("Klistra in en matsedel: to the box it opens", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(await screen.findByRole("button", { name: "Klistra in en matsedel" }));
    expect(screen.getByRole("textbox", { name: "Matsedeln" })).toHaveFocus();
  });

  it("Dela upp per dag: to the preview's heading, which says how many days were found", async () => {
    renderCard();
    await paste("Måndag: Fisk\nTisdag: Soppa");
    expect(await found("2 dagar hittades. Inget är sparat än.")).toHaveFocus();
  });

  it("Dela upp per dag that finds nothing: stays on the button, and the reason is announced", async () => {
    renderCard();
    await paste("Fisk och potatis");
    expect(await screen.findByRole("alert")).toHaveTextContent("Hittade inga dagar.");
    expect(button("Dela upp per dag")).toHaveFocus();
  });

  it("Tillbaka till texten: to the box", async () => {
    renderCard();
    const user = await paste("Måndag: Fisk");
    await found("1 dag hittades. Inget är sparat än.");
    await user.click(button("Tillbaka till texten"));
    expect(screen.getByRole("textbox", { name: "Matsedeln" })).toHaveFocus();
  });

  it("Avbryt: to the button that opens the box", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(await screen.findByRole("button", { name: "Klistra in en matsedel" }));
    await user.click(button("Avbryt"));
    expect(button("Klistra in en matsedel")).toHaveFocus();
  });

  it("Avbryt while the days are being read: opens nothing when they arrive", async () => {
    renderCard();
    await box("Måndag 11 januari");
    let answer: (value: { days: never[] }) => void = () => {};
    api.get.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const user = await paste("Måndag: Fisk");
    await user.click(button("Avbryt"));
    await act(async () => answer({ days: [] }));
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(button("Klistra in en matsedel")).toHaveFocus();
  });

  it("Spara from the preview: stays on Spara, which stays when the preview goes", async () => {
    renderCard();
    const user = await paste("Måndag: Fisk");
    await found("1 dag hittades. Inget är sparat än.");
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole("checkbox")).not.toBeInTheDocument());
    expect(save()).toHaveFocus();
  });

  it("Spara in the week: stays on Spara when there is nothing left to send", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.type(await box("Måndag 11 januari"), "Fisk");
    await user.click(save());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    blocked();
    expect(save()).toHaveFocus();
  });

  it("the week arrows keep focus, and stand still over a preview", async () => {
    const user = userEvent.setup();
    renderCard();
    await box("Måndag 11 januari");
    await user.click(button("Nästa vecka"));
    expect(await box("Måndag 18 januari")).toBeInTheDocument();
    expect(button("Nästa vecka")).toHaveFocus();

    await paste("Måndag: Fisk");
    await found("1 dag hittades. Inget är sparat än.");
    await user.click(button("Nästa vecka"));
    expect(button("Nästa vecka")).toHaveAttribute("aria-disabled", "true");
    expect(button("Nästa vecka")).toHaveFocus();
    expect(screen.getByText("Vecka 3 · 18 januari–22 januari")).toBeInTheDocument();
  });
});

describe("what a pasted day says about itself", () => {
  const row = (day: string) => screen.getByRole("checkbox", { name: `Spara ${day}` }).closest("li")!;

  it("is read out with its field and its box", async () => {
    stored.set("2027-01-11", "Gammal rätt");
    renderCard();
    await paste("Måndag: Fisk\nTisdag 14/1: Soppa");
    const monday = await box("Måndag 11 januari");
    expect(monday).toHaveAccessibleDescription("Ersätter befintlig text");
    expect(screen.getByRole("checkbox", { name: "Spara måndag 11 januari" })).toHaveAccessibleDescription("Ersätter befintlig text");
    const conflict = "Det står tisdag, men 14 januari är en torsdag.";
    expect(screen.getByRole("textbox", { name: "Torsdag 14 januari" })).toHaveAccessibleDescription(conflict);
    expect(screen.getByRole("checkbox", { name: "Spara torsdag 14 januari" })).toHaveAccessibleDescription(conflict);
  });

  it("says that an emptied ticked day is removed, not replaced", async () => {
    stored.set("2027-01-11", "Gammal rätt");
    renderCard();
    const user = await paste("Måndag: Fisk");
    await user.clear(await box("Måndag 11 januari"));
    expect(within(row("måndag 11 januari")).getByText("Dagen tas bort")).toBeInTheDocument();
    expect(screen.queryByText("Ersätter befintlig text")).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Spara måndag 11 januari" }));
    // Unticked it is neither.
    expect(screen.queryByText("Dagen tas bort")).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Spara måndag 11 januari" }));
    await user.click(save());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(sent().days).toEqual([{ date: "2027-01-11", text: null, previous: "Gammal rätt" }]);
  });

  it("leaves a day with no lines unticked, so that a heading alone removes nothing", async () => {
    stored.set("2027-01-11", "Gammal rätt");
    renderCard();
    await paste("Måndag\nTisdag: Soppa");
    expect(await screen.findByRole("checkbox", { name: "Spara måndag 11 januari" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Spara tisdag 12 januari" })).toBeChecked();
  });

  it("counts a weekend as no school, and a lov for some årskurser as school", async () => {
    school.breaks = [{ startDate: "2027-01-12", endDate: "2027-01-12", minGradeLevel: 7, maxGradeLevel: 9 }];
    renderCard();
    await paste("Tisdag: Soppa\nLördag: Gröt");
    expect(await screen.findByRole("checkbox", { name: "Spara tisdag 12 januari" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Spara lördag 16 januari" })).not.toBeChecked();
    expect(within(row("lördag 16 januari")).getByText("Ingen skola")).toBeInTheDocument();
  });

  it("does not let a day older than the school keeps be ticked", async () => {
    renderCard();
    await paste("2025-01-13: Gammal soppa\n2027-01-11: Fisk");
    const old = await screen.findByRole("checkbox", { name: "Spara måndag 13 januari" });
    expect(old).not.toBeChecked();
    expect(old).toBeDisabled();
    expect(old).toHaveAccessibleDescription("Äldre än 400 dagar, så den sparas inte");
    expect(screen.getByRole("checkbox", { name: "Spara måndag 11 januari" })).toBeChecked();
  });

  it("sends at most 60 days at a time", async () => {
    const dates = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2027, 0, 11 + i)))
      .filter((date) => date.getUTCDay() % 6 !== 0)
      .slice(0, 61)
      .map((date) => date.toISOString().slice(0, 10));
    renderCard();
    await paste(dates.map((date) => `${date}: Soppa`).join("\n"));
    expect(await screen.findByText("Högst 60 dagar kan sparas på en gång.")).toBeInTheDocument();
    blocked();
  });
});

describe("what is typed", () => {
  it("is sent with what the day held when the typing began", async () => {
    const user = userEvent.setup();
    const { client } = renderCard();
    await user.type(await box("Måndag 11 januari"), "Fi");
    stored.set("2027-01-11", "Annans soppa");
    await act(async () => client.invalidateQueries());
    await user.type(await box("Måndag 11 januari"), "sk");
    await user.click(save());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(sent().days).toEqual([{ date: "2027-01-11", text: "Fisk", previous: null }]);
  });

  it("is asked about before a link leaves the page, until it is saved", async () => {
    const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    renderCard();
    const link = screen.getByRole("link", { name: "Personal" });
    await box("Måndag 11 januari");
    expect(fireEvent.click(link)).toBe(true);
    expect(asked).not.toHaveBeenCalled();

    await user.type(await box("Måndag 11 januari"), "Fisk");
    expect(fireEvent.click(link)).toBe(false);
    expect(asked).toHaveBeenCalledWith("Det du har skrivit är inte sparat. Lämna sidan ändå?");

    stored.set("2027-01-11", "Fisk");
    await user.click(save());
    await waitFor(() => blocked());
    asked.mockClear();
    expect(fireEvent.click(link)).toBe(true);
    expect(asked).not.toHaveBeenCalled();
    asked.mockRestore();
  });

  it("is asked about while a pasted text waits", async () => {
    const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderCard();
    await paste("Måndag: Fisk");
    await screen.findByRole("checkbox", { name: "Spara måndag 11 januari" });
    expect(fireEvent.click(screen.getByRole("link", { name: "Personal" }))).toBe(false);
    asked.mockRestore();
  });

  it("turns no further back than the school keeps", async () => {
    // 400 days before Friday 8 January 2027 is Thursday 4 December 2025: week 50, of 8 December, is the first whole one.
    const user = userEvent.setup();
    renderCard();
    await box("Måndag 11 januari");
    const back = button("Föregående vecka");
    for (let week = 0; week < 70 && back.getAttribute("aria-disabled") !== "true"; week += 1) fireEvent.click(back);
    expect(screen.getByText("Vecka 50 · 8 december–12 december")).toBeInTheDocument();
    expect(back).toHaveAttribute("aria-disabled", "true");
    await user.click(back);
    expect(screen.getByText("Vecka 50 · 8 december–12 december")).toBeInTheDocument();
  });
});
