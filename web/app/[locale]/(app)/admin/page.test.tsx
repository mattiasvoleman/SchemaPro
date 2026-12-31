import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import AdminDashboardPage from "./page";

/**
 * The admin dashboard's figures. Pupils, teachers and the week's attendance
 * are counted by the gateway since the läslogg (an admin's PostgREST reads no
 * other person's Users or AttendanceRecords row, so a count there would read
 * 0 for a school of 400), and asked from the browser: from the Next server
 * every admin of every school would share the gateway's one throttle bucket
 * for that address. The tables the läslogg does not cover are still counted
 * by the server through PostgREST. A figure that could not be read is "—" and
 * the notice, never a 0.
 */

type Answer = { data: unknown } | { error: string };

const state = vi.hoisted(() => ({
  people: { data: null } as Answer,
  attendance: { data: null } as Answer,
  /** GET /users/invitation-channel (Första veckan utan operatören). */
  channel: { data: null } as Answer,
  serverError: false,
}));
const from = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => undefined }) }));
vi.mock("@/utils/supabase/server", () => ({ createClient: () => ({ from }) }));
// The reader's profile (Roller i skolan): none read reads as a full administrator.
const me = vi.hoisted(() => ({ adminProfile: undefined as string | undefined }));
vi.mock("@/lib/auth", () => ({
  getSession: async () => ({
    school: { name: "Testskolan" },
    profile: me.adminProfile === undefined ? {} : { adminProfile: me.adminProfile },
  }),
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn() } };
});
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
// *I dag* has its own test (today-block.test.tsx): here only that the page shows it.
vi.mock("./today-block", () => ({ TodayBlock: () => <div data-testid="today-block" /> }));
vi.mock("@/components/layout/page-header", () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "sv",
  getTranslations: async () => (key: string) => (sv.dashboard as Record<string, string>)[key] ?? key,
}));

const get = api.get as unknown as Mock;

/** A PostgREST head count: `.select("id", head)`, perhaps `.eq(...)`, awaited. */
function headCount(count: number) {
  const chain = {
    eq: () => chain,
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(state.serverError ? { count: null, error: { message: "boom" } } : { count, error: null }).then(resolve, reject),
  };
  return { select: () => chain };
}

/** The server's tree, inside the providers the layout gives its client parts. */
async function renderPage() {
  const page = await AdminDashboardPage();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        {page}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const figure = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
const percent = (share: number) =>
  new Intl.NumberFormat("sv", { style: "percent", maximumFractionDigits: 0 }).format(share);
/** Waits for the three gateway reads to have settled: the people, the week's attendance and how an invitation reaches a person. */
const settled = (reads = 3) => waitFor(() => expect(get).toHaveBeenCalledTimes(reads));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-13T10:00:00Z"));
  from.mockReset();
  from.mockImplementation(() => headCount(7));
  get.mockReset();
  get.mockImplementation(async (path: string) => {
    const answer =
      path === "/api/v1/users/counts"
        ? state.people
        : path === "/api/v1/users/invitation-channel"
          ? state.channel
          : path.startsWith("/api/v1/attendance/summary")
            ? state.attendance
            : null;
    if (!answer || "error" in answer) throw new Error(answer ? answer.error : `unexpected ${path}`);
    return answer.data;
  });
  state.people = { data: { byRole: { STUDENT: 412, TEACHER: 38, GUARDIAN: 690, SCHOOL_ADMIN: 2 } } };
  state.attendance = { data: { recorded: 200, present: 180 } };
  state.channel = { data: { configured: true, smtp: "NOT_STATED", perHour: null } };
  state.serverError = false;
  me.adminProfile = undefined;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the admin dashboard's figures", () => {
  it("shows what waits today", async () => {
    await renderPage();
    await settled();
    expect(screen.getByTestId("today-block")).toBeInTheDocument();
  });

  // The session here names no time zone, so the school is read as Swedish: half past midnight on the 14th, the 13th in UTC.
  it("counts today's lessons on the school's own date, not the server's", async () => {
    vi.setSystemTime(new Date("2026-10-13T22:30:00Z"));
    const asked: unknown[][] = [];
    from.mockImplementation(() => {
      const chain = headCount(7).select();
      return { select: () => ({ ...chain, eq: (...args: unknown[]) => (asked.push(args), chain) }) };
    });
    await renderPage();
    await settled();

    expect(asked).toEqual([["date", "2026-10-14"]]);
    expect(get).toHaveBeenCalledWith("/api/v1/attendance/summary?since=2026-10-07");
  });

  it("counts pupils, teachers and the week's attendance through the gateway, from the browser", async () => {
    await renderPage();
    await settled();

    await waitFor(() => expect(figure(sv.dashboard.students)).toBe("412"));
    expect(figure(sv.dashboard.teachers)).toBe("38");
    await waitFor(() => expect(figure(sv.dashboard.attendanceRate)).toBe(percent(0.9)));
    expect(figure(sv.dashboard.groups)).toBe("7");
    expect(get).toHaveBeenCalledWith("/api/v1/users/counts");
    expect(get).toHaveBeenCalledWith("/api/v1/attendance/summary?since=2026-10-06");
    expect(from).not.toHaveBeenCalledWith("Users");
    expect(from).not.toHaveBeenCalledWith("AttendanceRecords");
    expect(screen.queryByText(sv.dashboard.loadFailed)).not.toBeInTheDocument();
  });

  it("shows no people figure, and says so, when the gateway does not answer — never a 0", async () => {
    state.people = { error: "HTTP 503" };
    await renderPage();

    expect(await screen.findByText(sv.dashboard.loadFailed)).toBeInTheDocument();
    expect(figure(sv.dashboard.students)).toBe("—");
    expect(figure(sv.dashboard.teachers)).toBe("—");
    await waitFor(() => expect(figure(sv.dashboard.attendanceRate)).toBe(percent(0.9)));
  });

  it("takes an answer without the role's figure for a failure too", async () => {
    state.people = { data: { byRole: { GUARDIAN: 690 } } };
    await renderPage();

    expect(await screen.findByText(sv.dashboard.loadFailed)).toBeInTheDocument();
    expect(figure(sv.dashboard.students)).toBe("—");
  });

  it("shows no rate for a week without records, and no failure either", async () => {
    state.attendance = { data: { recorded: 0, present: 0 } };
    await renderPage();
    await settled();

    await waitFor(() => expect(figure(sv.dashboard.students)).toBe("412"));
    expect(figure(sv.dashboard.attendanceRate)).toBe("—");
    expect(screen.queryByText(sv.dashboard.loadFailed)).not.toBeInTheDocument();
  });

  it("shows no rate, and says so, when the attendance summary cannot be read", async () => {
    state.attendance = { error: "HTTP 500" };
    await renderPage();

    expect(await screen.findByText(sv.dashboard.loadFailed)).toBeInTheDocument();
    expect(figure(sv.dashboard.attendanceRate)).toBe("—");
    await waitFor(() => expect(figure(sv.dashboard.students)).toBe("412"));
  });

  it("says a PostgREST count failed on the server too, and shows its tile as —", async () => {
    state.serverError = true;
    await renderPage();

    expect(screen.getByText(sv.dashboard.loadFailed)).toBeInTheDocument();
    expect(figure(sv.dashboard.groups)).toBe("—");
  });

  it("shows no notice while the gateway's figures are still coming", async () => {
    get.mockImplementation(() => new Promise(() => undefined));
    await renderPage();

    expect(figure(sv.dashboard.students)).toBe("—");
    expect(screen.queryByText(sv.dashboard.loadFailed)).not.toBeInTheDocument();
  });
});

describe("the admin dashboard's quick actions (Roller i skolan)", () => {
  const tiles = () => screen.getAllByRole("listitem").map((item) => item.querySelector("a")?.getAttribute("href"));

  it("offers the manual's chain to a profile that uses it", async () => {
    await renderPage();
    await settled();
    expect(tiles()).toEqual(["/admin/setup", "/admin/timplan", "/admin/generate", "/admin/timetable"]);
    expect(screen.getByRole("list").tagName).toBe("OL");
  });

  it("offers the läsare what it comes to read, as an unnumbered list (Läsbehörighet)", async () => {
    me.adminProfile = "LASARE";
    await renderPage();
    await settled(2); // a läsare does not invite, and the page does not ask how an invitation reaches a person
    expect(tiles()).toEqual(["/admin/timetable", "/admin/requirements", "/admin/staffing", "/admin/reports"]);
    expect(screen.getByRole("list").tagName).toBe("UL");
  });

  it("offers the expedition the school day's pages instead, none of them closed to it", async () => {
    me.adminProfile = "EXPEDITION";
    await renderPage();
    await settled();
    expect(tiles()).toEqual(["/admin/teacher-absence", "/admin/cover", "/admin/leave", "/admin/people"]);
    // Not steps of one chain: not an ordered list, and no tile numbered.
    expect(screen.getByRole("list").tagName).toBe("UL");
    for (const item of screen.getAllByRole("listitem")) expect(item).not.toHaveTextContent(/\d/);
  });
});

// Första veckan utan operatören: the start page says whether the invitations will arrive, since every invitation and every password reset
// is a mail from Supabase Auth, and Supabase's own sender lets two an hour through.
describe("the start page's word on the invitations", () => {
  it("warns, in words that name what to do, when nobody has said that the project sends through its own SMTP", async () => {
    state.channel = { data: { configured: true, smtp: "NOT_STATED", perHour: null } };
    await renderPage();

    expect(await screen.findByText(sv.dashboard.channelNotStatedTitle)).toBeInTheDocument();
    expect(screen.getByText(/Supabases egen avsändare släpper bara igenom två mejl i timmen/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/api/v1/users/invitation-channel");
  });

  it("says that the project sends through its own SMTP, and at what limit, when the operator has said so", async () => {
    state.channel = { data: { configured: true, smtp: "CUSTOM", perHour: 30 } };
    await renderPage();

    expect(await screen.findByText(sv.dashboard.channelCustomTitle)).toBeInTheDocument();
    expect(screen.getByText(/gränsen är 30 mejl i timmen/)).toBeInTheDocument();
    expect(screen.queryByText(sv.dashboard.channelNotStatedTitle)).not.toBeInTheDocument();
  });

  it("says no word of a limit nobody has stated", async () => {
    state.channel = { data: { configured: true, smtp: "CUSTOM", perHour: null } };
    await renderPage();

    expect(await screen.findByText(sv.dashboard.channelCustom)).toBeInTheDocument();
  });

  it("says that nobody can be invited where the API cannot make a login", async () => {
    state.channel = { data: { configured: false, smtp: "NOT_STATED", perHour: null } };
    await renderPage();

    expect(await screen.findByText(sv.dashboard.channelOffTitle)).toBeInTheDocument();
  });

  it("says nothing when it could not be read: a warning that the gateway was busy would be a false alarm", async () => {
    state.channel = { error: "HTTP 503" };
    await renderPage();
    await settled();

    expect(screen.queryByText(sv.dashboard.channelNotStatedTitle)).not.toBeInTheDocument();
    expect(screen.queryByText(sv.dashboard.channelOffTitle)).not.toBeInTheDocument();
  });

  it("is for the profiles that invite, and not for a läsare, who changes nothing", async () => {
    me.adminProfile = "LASARE";
    await renderPage();
    await waitFor(() => expect(get).toHaveBeenCalledWith("/api/v1/users/counts"));

    expect(screen.queryByText(sv.dashboard.channelNotStatedTitle)).not.toBeInTheDocument();
    expect(get).not.toHaveBeenCalledWith("/api/v1/users/invitation-channel");
  });
});
