import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { AttendanceMonth, ChildAttendance } from "@/lib/guardian-attendance";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import GuardianAttendancePage from "./page";

/**
 * The guardian's attendance page, through the gateway's routes and the real
 * messages: a key missing from sv.json or en.json, or a plural that does not
 * parse, throws here.
 *
 * What this guards: no line says "no absence" without saying how many lessons
 * are not reported; a month with no sum gets none; every mark is a word; the
 * child switched off, of age or gone is said as such and nothing kept from
 * before stands there; and coming back to the page asks again.
 */

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile: { id: "g-1", role: "GUARDIAN" } }) }));

const ALVA = "00000000-0000-4000-8000-0000000000a1";
const BO = "00000000-0000-4000-8000-0000000000b0";
const GONE = "00000000-0000-4000-8000-0000000000c0";

const CHILDREN = [
  { linkId: "l1", id: ALVA, firstName: "Alva", lastName: "Berg", isActive: true, studentGroupId: null },
  { linkId: "l2", id: BO, firstName: "Bo", lastName: "Berg", isActive: true, studentGroupId: null },
  { linkId: "l3", id: GONE, firstName: "Cy", lastName: "Berg", isActive: false, studentGroupId: null },
];

const OCTOBER: AttendanceMonth = {
  month: "2026-10",
  lessons: 92,
  unreported: 14,
  sums: { excusedMinutes: 80, unexcusedMinutes: 45, lateCount: 2 },
  days: [
    {
      date: "2026-10-12",
      sums: { excusedMinutes: 80, unexcusedMinutes: 45, lateCount: 1 },
      lessons: [
        { start: "08:00", end: "08:45", subject: "Matematik", mark: "ABSENT", cover: null },
        { start: "09:00", end: "09:40", subject: "Svenska", mark: "EXCUSED", cover: "REPORTED" },
        { start: "10:00", end: "10:40", subject: "Engelska", mark: "EXCUSED", cover: "LEAVE" },
        { start: "11:00", end: "11:40", subject: "Bild", mark: "LATE", cover: null },
      ],
    },
  ],
};

/** Half not reported: no sum, and nothing marked. */
const SEPTEMBER: AttendanceMonth = {
  month: "2026-09",
  lessons: 4,
  unreported: 2,
  sums: null,
  days: [
    {
      date: "2026-09-30",
      sums: null,
      lessons: [
        { start: "08:00", end: "08:45", subject: "Musik", mark: "NOT_REPORTED", cover: null },
        { start: "09:00", end: "09:45", subject: "Slöjd", mark: "NOT_REPORTED", cover: null },
      ],
    },
  ],
};

const AUGUST: AttendanceMonth = { month: "2026-08", lessons: 30, unreported: 0, sums: { excusedMinutes: 0, unexcusedMinutes: 0, lateCount: 0 }, days: [] };

const shared = (over: Partial<Extract<ChildAttendance, { state: "SHARED" }>> = {}): ChildAttendance => ({
  state: "SHARED",
  today: "2026-10-20",
  from: "2026-08-17",
  to: "2026-10-20",
  yearName: "2026/2027",
  cutByRetention: false,
  months: [OCTOBER, SEPTEMBER, AUGUST],
  ...over,
});

const state = vi.hoisted(() => ({ children: undefined as unknown, answers: {} as Record<string, unknown>, fail: false }));

function renderPage(locale: "sv" | "en" = "sv") {
  // The app's own defaults that matter here: thirty seconds fresh and no refetch on focus.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={locale === "sv" ? sv : en}
        timeZone="Europe/Stockholm"
        onError={(error) => {
          throw error;
        }}
      >
        <GuardianAttendancePage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const asked = () => api.get.mock.calls.map(([path]) => path as string).filter((path) => path.startsWith("/api/v1/family/attendance"));
const month = (name: string) => screen.getByRole("region", { name });

beforeEach(() => {
  vi.clearAllMocks();
  state.children = CHILDREN;
  state.answers = { [ALVA]: shared(), [BO]: { state: "NOT_SHARED" } };
  state.fail = false;
  api.get.mockImplementation(async (path: string) => {
    if (path === "/api/v1/family/children") return state.children;
    if (path.startsWith("/api/v1/family/attendance?studentId=")) {
      if (state.fail) throw new ApiError(500, "boom");
      return state.answers[path.split("=")[1]!];
    }
    throw new Error(`unexpected read ${path}`);
  });
});

describe("the guardian's attendance page", () => {
  it("shows the first child's year, month by month, with what the figures rest on", async () => {
    renderPage();
    expect(await screen.findByText("Läsåret 2026/2027: 17 augusti 2026 – 20 oktober 2026")).toBeInTheDocument();
    expect(screen.getByText("Här visas de lektioner vi vet hörde till barnet. Äldre lektioner i en undervisningsgrupp kan saknas, och räknas då inte.")).toBeInTheDocument();
    expect(screen.getByText("Sena ankomster räknas inte i minuterna här. Skolan kan räkna dem.")).toBeInTheDocument();
    expect(screen.getByText("Stämmer något inte, kontakta skolan. Det skolan rättar syns här.")).toBeInTheDocument();
    expect(asked()).toEqual([`/api/v1/family/attendance?studentId=${ALVA}`]);

    const october = month("Oktober 2026");
    expect(within(october).getByText("Giltig frånvaro", { selector: "dt" }).nextElementSibling).toHaveTextContent("80 min");
    expect(within(october).getByText("Ogiltig frånvaro", { selector: "dt" }).nextElementSibling).toHaveTextContent("45 min");
    expect(within(october).getByText("Sena ankomster").nextElementSibling).toHaveTextContent("2");
    expect(within(october).getByText("14 av 92 lektioner är inte rapporterade.")).toBeInTheDocument();
    expect(within(october).getByText("Giltig 80 min, ogiltig 45 min")).toBeInTheDocument();

    const day = within(october).getByRole("region", { name: "Måndag 12 oktober" });
    const rows = within(day).getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toEqual([
      "08:00–08:45MatematikOgiltig frånvaro",
      "09:00–09:40SvenskaGiltig frånvaroAnmäld",
      "10:00–10:40EngelskaGiltig frånvaroBeviljad ledighet",
      "11:00–11:40BildSen ankomst",
    ]);
  });

  it("never says no absence without saying how many lessons are not reported, and gives no sum without a basis", async () => {
    renderPage();
    await screen.findByRole("region", { name: "September 2026" });
    const september = month("September 2026");
    expect(
      within(september).getByText("Ingen rapporterad frånvaro. 2 av 4 lektioner är inte rapporterade. Ingen summa visas, eftersom för många lektioner inte är rapporterade."),
    ).toBeInTheDocument();
    expect(september.querySelector("dl")).toBeNull();
    expect(within(september).getAllByText("Inte rapporterad")).toHaveLength(2);
    expect(within(month("Augusti 2026")).getByText("Ingen rapporterad frånvaro. Alla 30 lektioner är rapporterade.")).toBeInTheDocument();
    // The newest month's lessons are open, the older ones folded.
    expect(month("Oktober 2026").querySelector("details")).toHaveProperty("open", true);
    expect(september.querySelector("details")).toHaveProperty("open", false);
    expect(month("Augusti 2026").querySelector("details")).toBeNull();
    // Each month's toggle says which month it unfolds.
    expect(month("Oktober 2026").querySelector("summary")).toHaveTextContent("Visa lektionerna i oktober 2026");
    expect(september.querySelector("summary")).toHaveTextContent("Visa lektionerna i september 2026");
  });

  it("asks for one child at a time, offers no child who has left, and keeps nothing of one child under another", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("region", { name: "Oktober 2026" });
    const picker = screen.getByRole("group", { name: "Välj barn" });
    expect(within(picker).getAllByRole("button").map((button) => button.textContent)).toEqual(["Alva", "Bo"]);

    await user.click(within(picker).getByRole("button", { name: "Bo" }));
    expect(await screen.findByRole("heading", { name: "Skolan visar inte närvaron här" })).toBeInTheDocument();
    expect(screen.getByText("Kontakta skolan om du vill veta hur det har sett ut för Bo.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Oktober 2026" })).toBeNull();
    expect(asked()).toEqual([ALVA, BO].map((id) => `/api/v1/family/attendance?studentId=${id}`));
  });

  it("names two children with the same first name in full in the choice, and only them", async () => {
    state.children = [...CHILDREN, { linkId: "l4", id: "11111111-1111-4111-8111-111111111111", firstName: "Alva", lastName: "Ek", isActive: true, studentGroupId: null }];
    renderPage();
    await screen.findByRole("region", { name: "Oktober 2026" });
    const picker = screen.getByRole("group", { name: "Välj barn" });
    expect(within(picker).getAllByRole("button").map((button) => button.textContent)).toEqual(["Alva Berg", "Bo", "Alva Ek"]);
  });

  it("shows nothing of the child before while the next child's answer is on its way", async () => {
    const user = userEvent.setup();
    let answer: (view: ChildAttendance) => void = () => {};
    state.answers[BO] = new Promise<ChildAttendance>((resolve) => {
      answer = resolve;
    });
    renderPage();
    await screen.findByRole("region", { name: "Oktober 2026" });
    await user.click(screen.getByRole("button", { name: "Bo" }));
    expect(screen.queryByRole("region", { name: "Oktober 2026" })).toBeNull();
    expect(screen.queryByText(/Läsåret 2026\/2027/)).toBeNull();
    await act(async () => answer({ state: "NOT_SHARED" }));
    expect(await screen.findByRole("heading", { name: "Skolan visar inte närvaron här" })).toBeInTheDocument();
  });

  it("does not carry a month unfolded for one child over to another", async () => {
    const user = userEvent.setup();
    state.answers = { [ALVA]: shared(), [BO]: shared() };
    renderPage();
    await screen.findByRole("region", { name: "Oktober 2026" });
    const child = (name: string) => screen.getByRole("button", { name });
    const september = () => month("September 2026").querySelector("details")!;
    // Both children's answers are held, so that going between them draws at once.
    await user.click(child("Bo"));
    await screen.findByRole("region", { name: "September 2026" });
    await user.click(child("Alva"));
    await user.click(september().querySelector("summary")!);
    expect(september().open).toBe(true);
    await user.click(child("Bo"));
    expect(september().open).toBe(false);
  });

  it("says that a child of age is of age, earlier days included", async () => {
    state.answers = { [ALVA]: { state: "OF_AGE" } };
    renderPage();
    expect(await screen.findByRole("heading", { name: "Alva är myndig" })).toBeInTheDocument();
    expect(screen.getByText("Närvaron visas inte längre för vårdnadshavare, inte heller för tidigare dagar.")).toBeInTheDocument();
  });

  it("says when what is older has gone, when there is no year, and when there is no lesson yet", async () => {
    state.answers = { [ALVA]: shared({ cutByRetention: true, from: "2026-09-01" }) };
    const first = renderPage();
    expect(await screen.findByText("Det som är äldre än 1 september 2026 visas inte. Skolan har bestämt hur länge närvaro sparas.")).toBeInTheDocument();
    first.unmount();

    state.answers = { [ALVA]: shared({ from: null, to: null, yearName: null, months: [] }) };
    const second = renderPage();
    expect(await screen.findByRole("heading", { name: "Inget läsår att visa" })).toBeInTheDocument();
    second.unmount();

    state.answers = { [ALVA]: shared({ months: [] }) };
    renderPage();
    expect(await screen.findByRole("heading", { name: "Inga lektioner att visa" })).toBeInTheDocument();
  });

  it("asks again when the page is come back to, and shows a failure instead of what it had", async () => {
    renderPage();
    await screen.findByRole("region", { name: "Oktober 2026" });
    state.fail = true;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByRole("heading", { name: "Närvaron kunde inte hämtas" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Oktober 2026" })).toBeNull();
    await waitFor(() => expect(asked()).toHaveLength(2));
    focusManager.setFocused(undefined);
  });

  it("says when there is no child, and every text is there in English", async () => {
    state.children = [];
    const first = renderPage();
    expect(await screen.findByRole("heading", { name: "Inga barn att visa" })).toBeInTheDocument();
    expect(asked()).toEqual([]);
    first.unmount();

    state.children = CHILDREN;
    renderPage("en");
    expect(await screen.findByText("14 of 92 lessons are not reported.")).toBeInTheDocument();
    expect(screen.getByText("No reported absence. All 30 lessons are reported.")).toBeInTheDocument();
  });

  it("says the whole name in the card too, where two children have the same first name", async () => {
    state.children = [CHILDREN[0], { ...CHILDREN[1]!, firstName: "Alva", lastName: "Dal" }];
    state.answers = { [ALVA]: { state: "NOT_SHARED" } };
    renderPage();
    expect(await screen.findByText("Kontakta skolan om du vill veta hur det har sett ut för Alva Berg.")).toBeInTheDocument();
  });
});
