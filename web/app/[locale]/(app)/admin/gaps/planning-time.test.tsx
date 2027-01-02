import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import PlanningTime, { type PlanningTimeProps } from "./planning-time";
import type { PlanningLesson } from "@/lib/planning-time";
import sv from "@/messages/sv.json";
import { boundsOf } from "@/lib/__fixtures__/date-bounds";

vi.mock("@/components/ui/date-field", async (importOriginal) => (await import("@/lib/__fixtures__/date-bounds")).dateFieldWithBounds(importOriginal));

/* The table of G3: one week per teacher, against a saved version. The counting itself is lib/planning-time.test.ts. */
const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

const lesson = (teacherId: string, startTime: string, endTime: string, over: Partial<PlanningLesson> = {}): PlanningLesson => ({
  teacherId,
  coTeacherId: null,
  dayOfWeek: 1,
  startTime,
  endTime,
  startDate: null,
  endDate: null,
  recurrence: "ALL_WEEKS",
  isParked: false,
  ...over,
});

const LESSONS = [
  lesson("t1", "08:00", "11:00"),
  lesson("t1", "11:20", "14:00"),
  lesson("t2", "09:00", "10:00"),
  lesson("t2", "13:00", "14:00"),
  lesson("t2", "14:00", "15:00", { dayOfWeek: 2, recurrence: "ODD_WEEKS" }),
];
const PROPS: PlanningTimeProps = {
  year: { id: "y1", startDate: "2026-08-15", endDate: "2027-06-11" },
  lessons: LESSONS,
  constraints: [],
  lunch: { startMinutes: 11 * 60, endMinutes: 12 * 60 + 30, minutes: 30 },
  teachers: [
    { id: "t2", label: "Berit Berg" },
    { id: "t1", label: "Anna Alm" },
    { id: "t3", label: "Carl Ceder" },
  ],
};

let rota: () => unknown;
let duties: () => unknown;
let versionLessons: () => unknown;

function mount(over: Partial<PlanningTimeProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv}>
        <PlanningTime {...PROPS} {...over} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

const row = async (name: string) => (await screen.findByRole("rowheader", { name })).closest("tr")!;
const cells = async (name: string) => within(await row(name)).getAllByRole("cell").map((cell) => cell.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2027, 0, 6, 12));
  rota = () => ({ shifts: [] });
  duties = () => [];
  versionLessons = () => [];
  get.mockReset();
  get.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/supervision-rota?academicYearId=y1")) return rota();
    if (url === "/api/v1/teacher-duties?academicYearId=y1") return duties();
    if (url === "/api/v1/schedule-versions?academicYearId=y1") return [{ id: "v1", academicYearId: "y1", name: "Höstens", lessonCount: 2, createdAt: "2026-09-01T10:00:00.000Z" }];
    if (url === "/api/v1/schedule-versions/v1") return { id: "v1", name: "Höstens", lessons: versionLessons() };
    throw new Error(`unexpected ${url}`);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PlanningTime", () => {
  it("lists the teachers who teach that week by name, with each day's longest block, short holes and days with no rast", async () => {
    mount();
    await row("Anna Alm");
    expect(screen.getAllByRole("rowheader").map((header) => header.textContent)).toEqual(["Anna Alm", "Berit Berg"]);
    // Anna: 08-11 and 11.20-14 is six hours with no opening of half an hour, and the 20 minutes are all the lunch there is.
    expect(await cells("Anna Alm")).toEqual(["0 min6 h utan rast", "–", "–", "–", "–", "0", "1"]);
    // Berit: 10-13 free, the meal taken at its end, and the odd-week lesson on Tuesday.
    expect(await cells("Berit Berg")).toEqual(["2 h", "0 min", "–", "–", "–", "0", "0"]);
    expect(screen.getByRole("status")).toHaveTextContent("Vecka 1, udda.");
  });

  it("reads another week when another day is chosen", async () => {
    mount();
    await row("Berit Berg");
    fireEvent.change(screen.getByLabelText(sv.gaps.planning.weekLabel), { target: { value: "2027-01-13" } });
    expect(await cells("Berit Berg")).toEqual(["2 h", "–", "–", "–", "–", "0", "0"]);
    expect(screen.getByRole("status")).toHaveTextContent("Vecka 2, jämn.");
  });

  it("names the table's region by its caption, which is on screen", async () => {
    mount();
    await row("Anna Alm");
    expect(screen.getByRole("region", { name: sv.gaps.planning.tableLabel })).toContainElement(screen.getByRole("table"));
    expect(screen.getByText(sv.gaps.planning.tableLabel).tagName).toBe("CAPTION");
    expect(screen.getByText(sv.gaps.planning.tableLabel)).not.toHaveClass("sr-only");
  });

  it.each(["2027-07-21", "2026-08-14"])("counts nothing on %s, keeps it in the field and says why", async (day) => {
    mount();
    await row("Berit Berg");
    const field = screen.getByLabelText(sv.gaps.planning.weekLabel);
    fireEvent.change(field, { target: { value: day } });
    expect(field).toHaveValue(day);
    expect(screen.getByRole("status")).toHaveTextContent(sv.gaps.planning.outsideYear);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(sv.gaps.planning.none)).toBeNull();
    // An emptied box keeps the day it had.
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(field).toHaveValue(day);
    // Back in the year, it is counted again.
    fireEvent.change(field, { target: { value: "2027-01-13" } });
    expect(await cells("Berit Berg")).toEqual(["2 h", "–", "–", "–", "–", "0", "0"]);
  });

  it("keeps the table when a later read of the passes fails", async () => {
    const { client } = mount();
    await row("Anna Alm");
    rota = () => {
      throw new Error("no");
    };
    await act(() => client.refetchQueries());
    expect(client.getQueryCache().getAll().some((query) => query.state.status === "error")).toBe(true);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that the versions could not be read", async () => {
    const usual = get.getMockImplementation()!;
    get.mockImplementation(async (url: string) => {
      if (url === "/api/v1/schedule-versions?academicYearId=y1") throw new Error("no");
      return usual(url);
    });
    mount();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(sv.gaps.planning.versionsFailed));
  });

  it("starts at the first whole week of a year that does not hold today", async () => {
    vi.setSystemTime(new Date(2026, 6, 1, 12));
    mount();
    expect(screen.getByLabelText(sv.gaps.planning.weekLabel)).toHaveValue("2026-08-17");
    expect(boundsOf(screen.getByLabelText(sv.gaps.planning.weekLabel))).toEqual(["2026-08-15", "2027-06-11"]);
    expect(screen.getByLabelText(sv.gaps.planning.weekLabel)).toHaveClass("h-11");
  });

  it("puts a saved version's figure before today's where they differ, and says what a version does not hold", async () => {
    versionLessons = () => [
      { subjectId: "s", studentGroupId: "g", teacherId: "t1", roomId: null, dayOfWeek: 1, startTime: "08:00", endTime: "11:00", isLocked: false },
      { subjectId: "s", studentGroupId: "g", teacherId: "t1", roomId: null, dayOfWeek: 1, startTime: "12:00", endTime: "14:00", isLocked: false },
    ];
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mount();
    await row("Anna Alm");
    await user.click(screen.getByRole("combobox", { name: sv.gaps.planning.compareLabel }));
    await user.click(await screen.findByRole("option", { name: "Höstens" }));
    // The version: an hour free at 11, of which half is lunch; no day over five hours.
    expect(await screen.findByText(sv.gaps.planning.versionNote)).toBeInTheDocument();
    const anna = await cells("Anna Alm");
    expect(anna[0]).toBe("i versionen 30 min → nu 0 min6 h utan rast");
    expect(anna.slice(5)).toEqual(["0", "i versionen 0 → nu 1"]);
    // Berit is not in the version at all.
    expect((await cells("Berit Berg"))[0]).toBe("i versionen – → nu 2 h");
  });

  it.each(["rastvakt", "uppdrag"])("shows no figure without the %s", async (which) => {
    const fail = () => {
      throw new Error("no");
    };
    if (which === "rastvakt") rota = fail;
    else duties = fail;
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent(sv.gaps.planning.readFailed);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("counts an uppdrag's time as work", async () => {
    // Berit is free 10-13 on Monday: a meeting 11-12 leaves an hour before it, and half an hour after it once the meal is eaten.
    duties = () => [{ id: "d", userId: "t2", validFrom: null, validTo: null, slots: [{ dayOfWeek: 1, startTime: "11:00", endTime: "12:00" }] }];
    mount();
    expect((await cells("Berit Berg"))[0]).toBe("1 h");
    // To Anna it makes the stretch longer, and the ten minutes before it are what the lunch leaves.
    cleanup();
    duties = () => [{ id: "d", userId: "t1", validFrom: null, validTo: null, slots: [{ dayOfWeek: 1, startTime: "14:10", endTime: "15:00" }] }];
    mount();
    expect((await cells("Anna Alm"))[0]).toBe("10 min7 h utan rast");
  });

  it("counts a rastvakt as work that bounds the day", async () => {
    rota = () => ({ shifts: [{ id: "s", userId: "t2", dayOfWeek: 1, startTime: "08:00", endTime: "08:20", validFrom: null, validTo: null, inactiveFrom: null }] });
    mount();
    // The pass at 08.00 opens the day: 08.20-09.00 is a hole of forty minutes beside the two hours after lunch.
    expect((await cells("Berit Berg"))[0]).toBe("2 h");
    expect((await cells("Anna Alm"))[0]).toBe("0 min6 h utan rast");
  });

  it("passes the closed times on, and reads a version's second teacher, its periods and a teacher only it has", async () => {
    versionLessons = () => [
      { subjectId: "s", studentGroupId: "g", teacherId: "t1", coTeacherId: "t3", roomId: null, dayOfWeek: 1, startTime: "08:00", endTime: "09:00", isLocked: false },
      { subjectId: "s", studentGroupId: "g", teacherId: "t3", roomId: null, dayOfWeek: 2, startTime: "08:00", endTime: "09:00", isLocked: false, startDate: "2027-03-01" },
    ];
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const closed = { id: "c", resourceType: "TEACHER" as const, userId: "t2", roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, date: null, startTime: "11:00", endTime: "12:00", type: "UNAVAILABLE" as const, reason: null };
    mount({ constraints: [closed] });
    // Berit's 10-13 is cut by the closed hour.
    expect((await cells("Berit Berg"))[0]).toBe("1 h");
    await user.click(screen.getByRole("combobox", { name: sv.gaps.planning.compareLabel }));
    await user.click(await screen.findByRole("option", { name: "Höstens" }));
    await screen.findByText(sv.gaps.planning.versionNote);
    // Carl has nothing now, and one Monday in the version as its second teacher; the Tuesday lesson had not started that week.
    expect(await cells("Carl Ceder")).toEqual(["i versionen 0 min → nu –", "–", "–", "–", "–", "i versionen 0 → nu –", "i versionen 0 → nu –"]);
  });

  it("says that nobody has anything that week", async () => {
    mount({ lessons: [] });
    expect(await screen.findByText(sv.gaps.planning.none)).toBeInTheDocument();
  });
});

describe("PlanningTime — the day it shares with the page (g906)", () => {
  it("shows the page's day and tells the page the day chosen here", async () => {
    const onDay = vi.fn();
    mount({ day: "2027-01-13", onDay });
    const field = screen.getByLabelText(sv.gaps.planning.weekLabel);
    expect(field).toHaveValue("2027-01-13");
    fireEvent.change(field, { target: { value: "2027-01-20" } });
    expect(onDay).toHaveBeenCalledWith("2027-01-20");
  });

  it("says it is the page's own choice where the page draws the field, and leaves saying a day outside the year to the page", async () => {
    mount({ day: "2027-07-21", shared: true });
    const field = screen.getByLabelText(sv.gaps.planning.weekLabelShared);
    expect(field).toHaveAccessibleDescription(sv.gaps.planning.sameAsTop);
    // Seen, and not said here.
    expect(screen.getByText(sv.gaps.planning.outsideYear)).not.toHaveAttribute("role");
    expect(screen.getByRole("status")).toHaveTextContent("");
  });
});
