import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TeacherSchedulePage from "./page";

/**
 * The teacher's week: a covered lesson says so under its group, and a lesson
 * opens its page (Lektionslogg), where its topic, homework and note to the
 * substitute are kept and its register is one click away.
 */

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn() }),
}));

/** The address's query, and the dates each read of the teacher's lessons asked for. */
const address = vi.hoisted(() => ({ query: "", asked: [] as string[] }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(address.query) }));

/** A Monday: the grid places a lesson by its weekday. */
const MONDAY = "2026-09-07";

vi.mock("@/lib/queries", () => ({
  useTeacherLessons: (_teacher: string, from: string, to: string) => (address.asked.push(`${from} ${to}`), {
    data: [
      {
        id: "l-own",
        subjectId: "s-ma",
        studentGroupId: "g-7a",
        roomId: null,
        date: MONDAY,
        startsAt: `${MONDAY}T08:00:00.000Z`,
        endsAt: `${MONDAY}T09:00:00.000Z`,
        status: "SCHEDULED",
        note: null,
        assignmentRole: "LEAD",
      },
      {
        id: "l-cover",
        subjectId: "s-sv",
        studentGroupId: "g-8b",
        date: MONDAY,
        startsAt: `${MONDAY}T10:00:00.000Z`,
        endsAt: `${MONDAY}T11:00:00.000Z`,
        status: "SCHEDULED",
        note: null,
        assignmentRole: "SUBSTITUTE",
        // Moved for its day, from the Friday before, and into another room.
        roomId: "r-2",
        roomChangedFromId: "r-1",
        movedFromDate: "2026-09-04",
        movedFromStartsAt: "2026-09-04T09:15:00.000Z",
      },
      {
        // Only its room is another for the day.
        id: "l-room",
        subjectId: "s-ma",
        studentGroupId: "g-7a",
        roomId: "r-2",
        roomChangedFromId: "r-1",
        date: "2026-09-08",
        startsAt: "2026-09-08T08:00:00.000Z",
        endsAt: "2026-09-08T09:00:00.000Z",
        status: "SCHEDULED",
        note: null,
        assignmentRole: "LEAD",
      },
      {
        // Moved, given another room and then cancelled: nothing is said of either.
        id: "l-off",
        subjectId: "s-ma",
        studentGroupId: "g-7a",
        roomId: "r-2",
        date: MONDAY,
        startsAt: `${MONDAY}T13:00:00.000Z`,
        endsAt: `${MONDAY}T14:00:00.000Z`,
        status: "CANCELLED",
        note: null,
        assignmentRole: "LEAD",
        roomChangedFromId: "r-1",
        movedFromDate: "2026-09-04",
        movedFromStartsAt: "2026-09-04T09:15:00.000Z",
      },
    ],
    isLoading: false,
    isError: false,
  }),
  useSubjects: () => ({
    data: [
      { id: "s-ma", name: "Matematik", code: "MA", color: null },
      { id: "s-sv", name: "Svenska", code: "SV", color: null },
    ],
  }),
  useGroups: () => ({
    data: [
      { id: "g-7a", academicYearId: "y", name: "7A", kind: "CLASS", gradeLevel: 7 },
      { id: "g-8b", academicYearId: "y", name: "8B", kind: "CLASS", gradeLevel: 8 },
    ],
  }),
  useRooms: () => ({ data: [] }),
  useCalendarRasts: () => ({ data: [] }),
}));

/** The week's rastvaktspass (Rastvakt i vardagen): her own on Monday, one she takes as vikarie, one handed over. */
const passes = vi.hoisted(() => ({
  state: {
    data: undefined as unknown,
    isError: false,
  },
}));
vi.mock("@/lib/supervision-week", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supervision-week")>();
  return { ...actual, useSupervisionWeek: () => passes.state };
});

// The school's menu is its own file with its own test, and lazy.
vi.mock("@/components/school-menu/week-menu", () => ({
  WeekMenu: ({ from }: { from: string }) => <p>week-menu {from}</p>,
}));

vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({
    profile: { id: "t-1", role: "TEACHER", firstName: "Anna", lastName: "Lind" },
    school: null,
  }),
}));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations:
    (namespace: string) => (key: string, values?: Record<string, unknown>) =>
      values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`,
}));

beforeEach(() => {
  cleanup();
  nav.push.mockReset();
  passes.state = {
    data: {
      from: MONDAY,
      to: "2026-09-13",
      passes: [
        {
          kind: "OWN", shiftId: "s-own", date: MONDAY, startsAt: `${MONDAY}T07:00:00.000Z`, endsAt: `${MONDAY}T07:20:00.000Z`,
          areaName: "Skolgården", siteName: "Norra", handover: null,
        },
        {
          kind: "COVER", shiftId: "s-other", date: "2026-09-08", startsAt: "2026-09-08T09:30:00.000Z", endsAt: "2026-09-08T10:00:00.000Z",
          areaName: "Matsalen", siteName: null, handover: null,
        },
        {
          kind: "OWN", shiftId: "s-wed", date: "2026-09-09", startsAt: "2026-09-09T07:00:00.000Z", endsAt: "2026-09-09T07:20:00.000Z",
          areaName: "Skolgården", siteName: "Norra", handover: "SUBSTITUTE",
        },
      ],
    },
    isError: false,
  };
});

describe("the teacher's week", () => {
  it("has the menu of the week it shows under it", async () => {
    render(<TeacherSchedulePage />);
    expect(await screen.findByText(/^week-menu \d{4}-\d{2}-\d{2}$/)).toBeInTheDocument();
  });

  it("says on a moved lesson where it stood, on the cards' own clock, and nothing on one as laid or cancelled", () => {
    render(<TeacherSchedulePage />);
    const moved = document.querySelector<HTMLElement>('[data-lesson-id="l-cover"]')!;
    // The reader's clock, as the card's own hours are (the tests run in UTC): not the school's 11:15.
    expect(moved.textContent).toMatch(/schedule\.mark\.movedFrom\(fre 4 sep\.? 09:15\)/);
    for (const id of ["l-own", "l-off"]) {
      expect(document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!.textContent).not.toContain("schedule.mark");
    }
    const list = screen.getByRole("region", { name: "schedule.mark.changedThisWeek" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Svenska, mån 10:00–11:00\. schedule\.mark\.movedFrom\(fre 4 sep\.? 09:15\)\. schedule\.mark\.newRoom$/),
      "Matematik, tis 08:00–09:00. schedule.mark.newRoom",
    ]);
  });

  it("says a new room in the card's corner, and on its line where the lesson was moved as well", () => {
    render(<TeacherSchedulePage />);
    const card = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!;
    expect(card("l-room").querySelector("[data-lesson-mark]")!.textContent).toContain("schedule.mark.newRoom");
    const both = card("l-cover");
    expect(both.querySelector("[data-lesson-mark]")!.textContent).toContain("schedule.mark.moved");
    expect(both.textContent).toContain("schedule.mark.newRoom · 8B · schedule.substituteMarker");
  });

  it("opens a lesson's page when the lesson is chosen, a covered one too", async () => {
    const user = userEvent.setup();
    render(<TeacherSchedulePage />);
    const own = document.querySelector<HTMLElement>('[data-lesson-id="l-own"]');
    const covered = document.querySelector<HTMLElement>('[data-lesson-id="l-cover"]');
    expect(own).not.toBeNull();
    expect(covered).not.toBeNull();
    await user.click(own!);
    expect(nav.push).toHaveBeenLastCalledWith("/teacher/lektion/l-own");
    await user.click(covered!);
    expect(nav.push).toHaveBeenLastCalledWith("/teacher/lektion/l-cover");
    expect(screen.getAllByText(/schedule\.substituteMarker/).length).toBeGreaterThan(0);
  });

  it("draws the week's rastvaktspass beside the lessons, opens no page for one, and says a vikarie and a handover", async () => {
    const user = userEvent.setup();
    render(<TeacherSchedulePage />);
    const own = document.querySelector<HTMLElement>('[data-lesson-id="pass:OWN:s-own:2026-09-07"]');
    const cover = document.querySelector<HTMLElement>('[data-lesson-id="pass:COVER:s-other:2026-09-08"]');
    const handed = document.querySelector<HTMLElement>('[data-lesson-id="pass:OWN:s-wed:2026-09-09"]');
    expect(own).not.toBeNull();
    expect(cover).not.toBeNull();
    expect(handed).not.toBeNull();
    expect(own!.textContent).toContain("schedule.passTitle");
    expect(own!.textContent).toContain("Skolgården");
    expect(own!.textContent).toContain("Norra");
    // The strip's one line: where to go for a pass taken, who has it for one handed on.
    expect(cover!.textContent).toContain("schedule.passTitle · Matsalen · schedule.passCover");
    expect(handed!.textContent).toContain("schedule.passTitle · schedule.passHandedOver · Skolgården");
    expect(handed!.className).toContain("outline-dashed");
    await user.click(own!);
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("says when the passes could not be read, and keeps the lessons", () => {
    passes.state = { data: undefined, isError: true };
    render(<TeacherSchedulePage />);
    expect(screen.getByText("schedule.passesLoadFailed")).toBeInTheDocument();
    expect(document.querySelector('[data-lesson-id="l-own"]')).not.toBeNull();
  });
});

describe("the week the address names", () => {
  beforeEach(() => {
    address.query = "";
    address.asked.length = 0;
  });

  it("opens the week that day is in, and follows the address when it changes", async () => {
    address.query = "week=2027-03-11";
    const view = render(<TeacherSchedulePage />);
    await vi.waitFor(() => expect(address.asked.at(-1)).toBe("2027-03-08 2027-03-14"));
    address.query = "week=2027-04-06";
    view.rerender(<TeacherSchedulePage />);
    await vi.waitFor(() => expect(address.asked.at(-1)).toBe("2027-04-05 2027-04-11"));
    cleanup();
  });

  it.each(["", "week=nästa", "week=2027-13-45"])("opens this week for the address %j", (query) => {
    address.query = query;
    render(<TeacherSchedulePage />);
    expect(new Set(address.asked).size).toBe(1);
    cleanup();
  });
});
