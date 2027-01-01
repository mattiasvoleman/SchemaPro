import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { api, ApiError } from "@/lib/api";
import type { OwnAttendanceYear } from "@/lib/own-attendance";
import StudentAttendancePage from "./page";

/** The pupil's own attendance, drawn from the gateway's one answer (GET /api/v1/attendance/mine/year). */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn() } };
});
// No table is read from the browser: a client asked for would throw.
vi.mock("@/utils/supabase/client", () => ({
  createClient: () => {
    throw new Error("the page reads no table itself");
  },
}));
const get = api.get as unknown as Mock;

const NOW = { id: "y1", name: "2026/2027" };
const THEN = { id: "y0", name: "2025/2026" };
const lesson = (subject: string, mark: "ABSENT" | "EXCUSED" | "LATE", start = "08:00", end = "08:45") => ({ start, end, subject, mark, cover: null });

const answer = (over: Partial<OwnAttendanceYear> = {}): OwnAttendanceYear => ({
  year: { ...NOW, from: "2026-08-17", to: "2026-11-03" },
  years: [NOW],
  purgedBefore: null,
  marked: 60,
  attended: 57,
  months: [
    {
      month: "2026-11",
      lessons: 10,
      unreported: 0,
      sums: { excusedMinutes: 0, unexcusedMinutes: 45, lateCount: 1 },
      days: [
        { date: "2026-11-02", sums: { excusedMinutes: 0, unexcusedMinutes: 45, lateCount: 1 }, lessons: [lesson("Matematik", "ABSENT"), lesson("Svenska", "LATE", "09:00", "09:40")] },
      ],
    },
    { month: "2026-10", lessons: 1, unreported: 0, sums: { excusedMinutes: 0, unexcusedMinutes: 0, lateCount: 0 }, days: [] },
  ],
  ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <StudentAttendancePage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const month = (name: string) => screen.getByRole("heading", { level: 2, name }).closest("section")!;

beforeEach(() => vi.resetAllMocks());

describe("/student/attendance", () => {
  it("asks for today's läsår and names nobody", async () => {
    get.mockResolvedValue(answer());
    renderPage();
    expect(await screen.findByText("Läsåret 2026/2027: 17 augusti 2026 – 3 november 2026")).toBeInTheDocument();
    expect(get.mock.calls).toEqual([["/api/v1/attendance/mine/year"]]);
    // One läsår is no choice.
    expect(screen.queryByRole("group", { name: "Välj läsår" })).not.toBeInTheDocument();
  });

  it("says the rate with what it is counted on, and that lessons nobody marked are not in it", async () => {
    get.mockResolvedValue(answer());
    renderPage();
    expect(await screen.findByText("95 %")).toBeInTheDocument();
    expect(screen.getByText("57 av 60 registrerade lektioner")).toBeInTheDocument();
    expect(screen.getByText(/Lektioner utan registrering räknas inte/)).toBeInTheDocument();
    expect(screen.queryByText(/gallrad/)).not.toBeInTheDocument();
  });

  it("shows each month with its sums, what they rest on and the lessons away or late", async () => {
    get.mockResolvedValue(answer());
    renderPage();
    await screen.findByText("95 %");
    const november = month("November 2026");
    // Late is there: one away of ten.
    expect(november).toHaveTextContent("Du var med på 9 av 10 registrerade lektioner.");
    expect(november).toHaveTextContent("Ogiltig frånvaro45 min");
    const day = within(november).getByRole("region", { name: "Måndag 2 november" });
    expect(within(day).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["08:00–08:45MatematikOgiltig frånvaro", "09:00–09:40SvenskaSen ankomst"]);
    const october = month("Oktober 2026");
    expect(october).toHaveTextContent("Du var med på 1 av 1 registrerad lektion.");
    expect(within(october).queryByRole("listitem")).not.toBeInTheDocument();
    // The guardian's words about lessons not reported are not the pupil's: the answer does not know of them.
    expect(document.body).not.toHaveTextContent(/rapporterad/);
  });

  it("shows an earlier läsår when it is chosen, and keeps the choice while it is fetched", async () => {
    const user = userEvent.setup();
    get.mockResolvedValueOnce(answer({ years: [NOW, THEN] }));
    renderPage();
    const choice = await screen.findByRole("group", { name: "Välj läsår" });
    expect(within(choice).getByRole("button", { name: "2026/2027" })).toHaveAttribute("aria-pressed", "true");
    let settle: (value: OwnAttendanceYear) => void = () => undefined;
    get.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
    await user.click(within(choice).getByRole("button", { name: "2025/2026" }));
    expect(get).toHaveBeenLastCalledWith("/api/v1/attendance/mine/year?yearId=y0");
    // Nothing of the one left stands under the other's name.
    expect(screen.queryByText("95 %")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2025/2026" })).toHaveAttribute("aria-pressed", "true");
    settle(answer({ year: { ...THEN, from: "2025-08-18", to: "2026-06-12" }, years: [NOW, THEN], marked: 4, attended: 2, months: [] }));
    expect(await screen.findByText("50 %")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2026/2027" })).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps what is on screen when the läsår already shown is pressed", async () => {
    const user = userEvent.setup();
    get.mockResolvedValue(answer({ years: [NOW, THEN] }));
    renderPage();
    await screen.findByText("95 %");
    await user.click(screen.getByRole("button", { name: "2026/2027" }));
    expect(screen.getByText("95 %")).toBeInTheDocument();
    expect(get.mock.calls).toEqual([["/api/v1/attendance/mine/year"]]);
  });

  it("keeps what was read when it could not be read again, and says that it is the last", async () => {
    get.mockResolvedValueOnce(answer());
    renderPage();
    await screen.findByText("95 %");
    get.mockRejectedValueOnce(new ApiError(0, "offline"));
    window.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText("Din närvaro kunde inte hämtas igen. Det här är det som hämtades senast.")).toBeInTheDocument();
    expect(screen.getByText("95 %")).toBeInTheDocument();
    expect(screen.queryByText("Din närvaro kunde inte hämtas")).not.toBeInTheDocument();
    get.mockResolvedValueOnce(answer({ attended: 30 }));
    window.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText("50 %")).toBeInTheDocument();
    expect(screen.queryByText(/hämtades senast/)).not.toBeInTheDocument();
  });

  it.each([
    [404, undefined],
    [500, "?yearId=y0"],
  ])("tries again after %i: today's läsår when the chosen one is no longer there, the same one otherwise", async (status, query = "") => {
    const user = userEvent.setup();
    get.mockResolvedValueOnce(answer({ years: [NOW, THEN] }));
    renderPage();
    get.mockRejectedValueOnce(new ApiError(status, "no"));
    await user.click(await screen.findByRole("button", { name: "2025/2026" }));
    await screen.findByText("Din närvaro kunde inte hämtas");
    get.mockResolvedValueOnce(answer());
    await user.click(screen.getByRole("button", { name: "Försök igen" }));
    expect(await screen.findByText("95 %")).toBeInTheDocument();
    expect(get).toHaveBeenLastCalledWith(`/api/v1/attendance/mine/year${query}`);
  });

  it("opens the lessons of the newest month alone", async () => {
    const two = answer();
    get.mockResolvedValue({ ...two, months: [two.months[0]!, { ...two.months[0]!, month: "2026-10" }] });
    const { container } = renderPage();
    await screen.findByText("95 %");
    expect([...container.querySelectorAll("details")].map((one) => one.open)).toEqual([true, false]);
    expect(screen.getByText("Sena ankomster räknas inte i minuterna här. Skolan kan räkna dem.")).toBeInTheDocument();
  });

  it("says how far the school has purged, over a läsår with marks and over one with none", async () => {
    get.mockResolvedValue(answer({ purgedBefore: "2025-10-12" }));
    const { unmount } = renderPage();
    expect(await screen.findByText(/före 12 oktober 2025/)).toBeInTheDocument();
    unmount();
    get.mockResolvedValue(answer({ purgedBefore: "2025-10-12", marked: 0, attended: 0, months: [] }));
    renderPage();
    expect(await screen.findByRole("heading", { level: 2, name: "Ingen närvaro registrerad" })).toBeInTheDocument();
    expect(screen.getByText(/före 12 oktober 2025/)).toBeInTheDocument();
    expect(screen.queryByText("Närvarograd")).not.toBeInTheDocument();
  });

  it("says when the school has had no läsår yet", async () => {
    get.mockResolvedValue(answer({ year: null, years: [], marked: 0, attended: 0, months: [] }));
    renderPage();
    expect(await screen.findByRole("heading", { level: 2, name: "Inget läsår att visa" })).toBeInTheDocument();
  });

  it("says when the read failed, and asks again when told to", async () => {
    const user = userEvent.setup();
    get.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(answer());
    renderPage();
    expect(await screen.findByRole("heading", { level: 2, name: "Din närvaro kunde inte hämtas" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Försök igen" }));
    await waitFor(() => expect(screen.getByText("95 %")).toBeInTheDocument());
  });
});
