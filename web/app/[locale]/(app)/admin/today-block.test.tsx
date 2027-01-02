import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import { TodayBlock, type TodayView } from "./today-block";

/**
 * *I dag* on the start page: a row for what waits, a figure for each count with the page where it is acted on. A row with
 * nothing is left out, a part that could not be read is "—" and never 0, and today and the next school day are two figures,
 * never a sum.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn() } };
});
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: { children: ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const get = api.get as unknown as Mock;

const NOTHING: TodayView = {
  date: "2026-10-16",
  cover: { today: { lessons: 0, passes: 0 }, next: { date: "2026-10-19", lessons: 0, passes: 0 } },
  attendance: 0,
  leave: { admin: 0, mentor: 0 },
  bookings: { rooms: 0, resources: 0 },
  invitations: { staff: 0, guardians: 0, students: 0 },
};

function renderBlock(view: Partial<TodayView> | Error, locale: "sv" | "en" = "sv") {
  get.mockImplementation(async (path: string) => {
    if (path !== "/api/v1/today") throw new Error(`unexpected ${path}`);
    if (view instanceof Error) throw view;
    return { ...NOTHING, ...view };
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en} timeZone="Europe/Stockholm">
        <TodayBlock />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const rows = () => screen.getAllByRole("listitem");
const row = (label: string) => screen.getByText(label).closest("li") as HTMLElement;
const links = (label: string) => within(row(label)).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);

const dayLabel = (locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date("2026-10-19T00:00:00Z"));

beforeEach(() => {
  get.mockReset();
});

describe("I dag", () => {
  it("says in one sentence that nothing waits, when every count is 0", async () => {
    renderBlock({});
    expect(await screen.findByText(sv.dashboard.todayNothing)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("keeps today and the next school day as two figures, each to the board for its date, and never a sum", async () => {
    renderBlock({ cover: { today: { lessons: 3, passes: 0 }, next: { date: "2026-10-19", lessons: 2, passes: 1 } } });

    expect(await screen.findByText(sv.dashboard.todayLessons)).toBeInTheDocument();
    expect(links(sv.dashboard.todayLessons)).toEqual([
      ["3 i dag", "/admin/cover?date=2026-10-16"],
      [`2 på ${dayLabel("sv")}`, "/admin/cover?date=2026-10-19"],
    ]);
    // A count of 0 beside one that is not is said.
    expect(links(sv.dashboard.todayPasses)).toEqual([
      ["0 i dag", "/admin/cover?date=2026-10-16"],
      [`1 på ${dayLabel("sv")}`, "/admin/cover?date=2026-10-19"],
    ]);
    expect(rows()).toHaveLength(2);
    expect(screen.queryByText("5")).not.toBeInTheDocument();
    // Each link says what it counts.
    expect(screen.getByRole("link", { name: `${sv.dashboard.todayLessons}: 3 i dag` })).toBeInTheDocument();
  });

  it("shows today alone when no later day is laid", async () => {
    renderBlock({ cover: { today: { lessons: 1, passes: 0 }, next: null } });
    expect(await screen.findByText(sv.dashboard.todayLessons)).toBeInTheDocument();
    expect(links(sv.dashboard.todayLessons)).toEqual([["1 i dag", "/admin/cover?date=2026-10-16"]]);
    expect(rows()).toHaveLength(1);
  });

  it("links the lessons without a register to the day's lessons, filtered to them", async () => {
    renderBlock({ attendance: 4 });
    expect(await screen.findByText(sv.dashboard.todayAttendance)).toBeInTheDocument();
    expect(links(sv.dashboard.todayAttendance)).toEqual([["4 i dag", "/admin/lessons?date=2026-10-16&filter=unreported"]]);
    expect(rows()).toHaveLength(1);
  });

  it("gives leave, bookings and invitations a row each, with only the counts that are not 0", async () => {
    renderBlock({
      leave: { admin: 2, mentor: 0 },
      bookings: { rooms: 1, resources: 3 },
      invitations: { staff: 0, guardians: 230, students: 1 },
    });

    expect(await screen.findByText(sv.dashboard.todayLeave)).toBeInTheDocument();
    expect(links(sv.dashboard.todayLeave)).toEqual([["2 på rektor", "/admin/leave"]]);
    expect(links(sv.dashboard.todayBookings)).toEqual([
      ["1 sal", "/admin/room-bookings"],
      ["3 resurser", "/admin/room-bookings"],
    ]);
    expect(links(sv.dashboard.todayInvitations)).toEqual([
      ["230 vårdnadshavare", "/admin/people"],
      ["1 elev", "/admin/people"],
    ]);
    expect(rows()).toHaveLength(3);
  });

  it("counts the pupils reported absent, with the list of them, and has no row for none", async () => {
    const { unmount } = renderBlock({ absences: 12 });
    expect(await screen.findByText(sv.dashboard.todayAbsences)).toBeInTheDocument();
    expect(links(sv.dashboard.todayAbsences)).toEqual([["12 elever", "/admin/absence-reports"]]);
    unmount();

    renderBlock({ absences: 0 });
    expect(await screen.findByText(sv.dashboard.todayNothing)).toBeInTheDocument();
    expect(screen.queryByText(sv.dashboard.todayAbsences)).not.toBeInTheDocument();
  });

  it("says — where the reported absences could not be read", async () => {
    renderBlock({ absences: null });
    expect(await screen.findByText(sv.dashboard.todayAbsences)).toBeInTheDocument();
    expect(within(row(sv.dashboard.todayAbsences)).getByText("—")).toBeInTheDocument();
  });

  it("says how many leave requests wait for a guardian, apart from rektor's and the mentors'", async () => {
    renderBlock({ leave: { admin: 1, mentor: 0, consent: 2 } });
    expect(await screen.findByText(sv.dashboard.todayLeave)).toBeInTheDocument();
    expect(links(sv.dashboard.todayLeave)).toEqual([
      ["1 på rektor", "/admin/leave"],
      ["2 på vårdnadshavare", "/admin/leave"],
    ]);
  });

  it("has no invitations row for a profile the gateway leaves it out for", async () => {
    renderBlock({ leave: { admin: 0, mentor: 1 }, invitations: undefined });
    expect(await screen.findByText(sv.dashboard.todayLeave)).toBeInTheDocument();
    expect(links(sv.dashboard.todayLeave)).toEqual([["1 på mentor", "/admin/leave"]]);
    expect(screen.queryByText(sv.dashboard.todayInvitations)).not.toBeInTheDocument();
  });

  it("shows — for a part that could not be read, never 0, and does not say that nothing waits", async () => {
    renderBlock({ cover: null, attendance: null, leave: null, bookings: null, invitations: null });

    expect(await screen.findByText(sv.dashboard.todayLeave)).toBeInTheDocument();
    expect(rows()).toHaveLength(5);
    for (const label of [sv.dashboard.todayLessons, sv.dashboard.todayAttendance, sv.dashboard.todayLeave, sv.dashboard.todayBookings, sv.dashboard.todayInvitations]) {
      expect(row(label)).toHaveTextContent("—");
      expect(row(label)).toHaveTextContent(sv.dashboard.todayUnknown);
      expect(within(row(label)).queryByRole("link")).not.toBeInTheDocument();
    }
    expect(screen.queryByText(sv.dashboard.todayNothing)).not.toBeInTheDocument();
  });

  it("says that the whole could not be read when the gateway does not answer", async () => {
    renderBlock(new Error("HTTP 503"));
    expect(await screen.findByText(sv.dashboard.todayFailed)).toBeInTheDocument();
    expect(screen.queryByText(sv.dashboard.todayNothing)).not.toBeInTheDocument();
  });

  it("asks again when the tab comes back, though the app's other questions are not asked again for half a minute or on focus", async () => {
    get.mockResolvedValue(NOTHING);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } })}>
        <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
          <TodayBlock />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(sv.dashboard.todayNothing)).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
    try {
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it("claims nothing while the answer is still coming", () => {
    get.mockImplementation(() => new Promise(() => undefined));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
          <TodayBlock />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("heading", { name: sv.dashboard.todayTitle })).toBeInTheDocument();
    expect(screen.queryByText(sv.dashboard.todayNothing)).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("is said in English too", async () => {
    renderBlock({ cover: { today: { lessons: 2, passes: 0 }, next: { date: "2026-10-19", lessons: 0, passes: 0 } } }, "en");
    expect(await screen.findByText(en.dashboard.todayLessons)).toBeInTheDocument();
    expect(links(en.dashboard.todayLessons)).toEqual([
      ["2 today", "/admin/cover?date=2026-10-16"],
      [`0 on ${dayLabel("en")}`, "/admin/cover?date=2026-10-19"],
    ]);
  });

  it("names the date the gateway gave, also in a browser west of UTC", async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    try {
      renderBlock({ cover: { today: { lessons: 1, passes: 0 }, next: { date: "2026-10-19", lessons: 2, passes: 0 } } });
      expect(await screen.findByRole("link", { name: /19 okt/ })).toHaveAttribute("href", "/admin/cover?date=2026-10-19");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("says — for the lessons without a register when the API is older than the page and does not send the figure", async () => {
    renderBlock({ attendance: undefined as never });
    expect(await screen.findByText(sv.dashboard.todayAttendance)).toBeInTheDocument();
    expect(within(row(sv.dashboard.todayAttendance)).getByText("—")).toBeInTheDocument();
    expect(screen.queryByText(sv.dashboard.todayNothing)).not.toBeInTheDocument();
  });
});
