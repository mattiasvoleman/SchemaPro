import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FamilySchedule } from "@/lib/family-schedule";
import StudentSchedulePage from "./page";

/**
 * The pupil's own week, read from the gateway (GET family/schedule, the pupil's
 * own id) as the app reads it. Which lessons, meals and rasts are the pupil's
 * is the gateway's to say (src/family/family-schedule.service.spec.ts): what is
 * held here is that the page draws that answer and nothing it read itself.
 */

const state = vi.hoisted(() => ({
  answer: undefined as unknown,
  failed: false,
  asked: [] as [string | null, string | null][],
  ofAge: undefined as boolean | undefined,
}));

vi.mock("@/lib/guardian-schedule-queries", () => ({
  useFamilySchedule: (studentId: string | null, week: string | null) => {
    state.asked.push([studentId, week]);
    return { data: state.answer, isError: state.failed };
  },
}));

// The page reads no table itself: a hook of lib/queries it came to ask would not be there.
vi.mock("@/lib/queries", () => ({}));

vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({
    profile: { id: "p-1", role: "STUDENT", firstName: "Alva", lastName: "Elev", studentGroupId: "g-41", ofAge: state.ofAge },
    school: null,
  }),
}));

// Each lazy card is its own file with its own test.
vi.mock("@/components/lesson-log/student-lesson-log", () => ({
  StudentLessonLog: ({ lessons, isError }: { lessons?: { id: string }[]; isError: boolean }) => (
    <p>
      lesson-log {lessons?.map((lesson) => lesson.id).join(",") ?? "none"} {isError ? "failed" : ""}
    </p>
  ),
}));
vi.mock("@/components/student/own-absence", () => ({
  OwnAbsence: ({ pupilId }: { pupilId: string }) => <p>own-absence {pupilId}</p>,
}));
vi.mock("@/components/student/adult-leave", () => ({
  AdultPupilLeave: ({ pupilId }: { pupilId: string }) => <p>own-leave {pupilId}</p>,
}));
vi.mock("@/components/coming/family-coming-card", () => ({
  FamilyComingCard: ({ childList }: { childList: { id: string; name: string }[] }) => (
    <p>coming {childList.map((child) => `${child.id} ${child.name}`).join(",")}</p>
  ),
}));
vi.mock("@/components/teaching-time-card", () => ({
  TeachingTimeCard: ({ studentId }: { studentId: string }) => <p>teaching-time {studentId}</p>,
}));
vi.mock("@/components/school-menu/week-menu", () => ({
  WeekMenu: ({ from }: { from: string }) => <p>week-menu {from}</p>,
}));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations:
    (namespace: string) => (key: string, values?: Record<string, unknown>) =>
      values
        ? `${namespace}.${key}(${Object.values(values).join("|")})`
        : `${namespace}.${key}`,
}));

/** Monday of the week the page opens on. */
const MONDAY = "2026-09-07";

function week(over: Partial<FamilySchedule> = {}): FamilySchedule {
  return {
    student: { id: "p-1", firstName: "Alva" },
    week: { from: MONDAY, to: "2026-09-13", isoWeek: "2026-W37" },
    today: MONDAY,
    bounds: { earliest: "2026-08-10", latest: "2027-06-07" },
    timezone: "Europe/Stockholm",
    lessons: [
      {
        id: "l-1",
        date: MONDAY,
        start: "08:00",
        end: "09:00",
        startsAt: `${MONDAY}T06:00:00.000Z`,
        endsAt: `${MONDAY}T07:00:00.000Z`,
        subjectId: "s-ma",
        subject: "Matematik",
        subjectColor: null,
        room: "B204",
        teachers: ["AB", "CD"],
        status: "SCHEDULED",
        substitute: false,
      },
    ],
    lunches: [{ id: "m-1", date: MONDAY, start: "11:40", end: "12:00" }],
    rasts: [{ id: "r-1", date: MONDAY, start: "09:40", end: "10:00", name: "Förmiddagsrast" }],
    ...over,
  };
}

beforeEach(() => {
  cleanup();
  vi.setSystemTime(new Date(`${MONDAY}T09:00:00.000Z`));
  state.answer = week();
  state.failed = false;
  state.asked = [];
  state.ofAge = undefined;
});

const previous = () => screen.getByRole("button", { name: "schedule.previousWeek" });
const next = () => screen.getByRole("button", { name: "schedule.nextWeek" });

describe("the pupil's week", () => {
  it("asks for the pupil's own week on screen, and draws its lessons, meal and rast", () => {
    render(<StudentSchedulePage />);
    expect(state.asked.at(-1)).toEqual(["p-1", MONDAY]);
    expect(screen.getAllByText("Matematik").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/AB, CD/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("lunch.bandLabel")).toHaveLength(1);
    expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(1);
  });

  it("marks a substituted lesson and names nobody", () => {
    const answer = week();
    state.answer = week({ lessons: [{ ...answer.lessons[0]!, substitute: true, teachers: [] }] });
    render(<StudentSchedulePage />);
    expect(screen.getAllByText(/schedule\.substituteMarker/).length).toBeGreaterThan(0);
  });

  it("says a lesson's marks on its card, and lists its changes under the week", () => {
    const [first] = week().lessons;
    state.answer = week({
      lessons: [{ ...first!, teachers: [], movedHere: true, supervisedStudy: true, movedFrom: { date: "2026-09-04", start: "10:15" } }],
    });
    render(<StudentSchedulePage />);
    const card = document.querySelector<HTMLElement>('[data-lesson-id="l-1"]')!;
    expect(card.querySelector("[data-lesson-mark]")!.textContent).toMatch(/schedule\.mark\.movedFrom\(fre 4 sep\.? 10:15\)/);
    expect(card.textContent).toContain("schedule.mark.otherGroup · schedule.mark.study");
    const list = screen.getByRole("region", { name: "schedule.mark.changedThisWeek" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Matematik, mån 08:00–09:00\. schedule\.mark\.movedFrom\(fre 4 sep\.? 10:15\)\. schedule\.mark\.study\. schedule\.mark\.otherGroup$/),
    ]);
  });

  it.each([
    ["otherGroup", { movedHere: true }],
    ["study", { supervisedStudy: true, teachers: [] as string[] }],
    ["newRoom", { newRoom: true }],
  ])("lists a lesson marked %s though nothing was moved", (word, change) => {
    const [first] = week().lessons;
    state.answer = week({ lessons: [{ ...first!, ...change }] });
    render(<StudentSchedulePage />);
    const list = screen.getByRole("region", { name: "schedule.mark.changedThisWeek" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([`Matematik, mån 08:00–09:00. schedule.mark.${word}`]);
  });

  it("has no list where nothing changed", () => {
    render(<StudentSchedulePage />);
    expect(screen.queryByText("schedule.mark.changedThisWeek")).toBeNull();
  });

  it("still draws a week that holds only a meal, and says when it holds nothing", () => {
    state.answer = week({ lessons: [], rasts: [] });
    const { unmount } = render(<StudentSchedulePage />);
    expect(screen.queryByText("schedule.noLessons")).toBeNull();
    expect(screen.getAllByText("lunch.bandLabel")).toHaveLength(1);
    unmount();
    state.answer = week({ lessons: [], lunches: [], rasts: [] });
    render(<StudentSchedulePage />);
    expect(screen.getByText("schedule.noLessons")).toBeInTheDocument();
  });

  it("draws nothing of the week kept from before while the next is on its way", () => {
    render(<StudentSchedulePage />);
    // The hook still answers last week's: its lessons must not stand in this week's columns.
    fireEvent.click(next());
    expect(state.asked.at(-1)).toEqual(["p-1", "2026-09-14"]);
    expect(screen.queryByText("Matematik")).toBeNull();
    expect(screen.queryByText("schedule.noLessons")).toBeNull();
    expect(screen.queryByText("lunch.bandLabel")).toBeNull();
    expect(screen.getByText("lesson-log none")).toBeInTheDocument();
  });

  it("says when the week could not be read, and keeps the arrows, standing still", () => {
    state.answer = undefined;
    state.failed = true;
    render(<StudentSchedulePage />);
    expect(screen.getByRole("heading", { level: 2, name: "schedule.loadFailed" })).toBeInTheDocument();
    expect(screen.queryByText("schedule.noLessons")).toBeNull();
    // No answer has said how far they go.
    expect(previous()).toHaveAttribute("aria-disabled", "true");
    expect(next()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(previous());
    fireEvent.click(next());
    expect(state.asked.at(-1)).toEqual(["p-1", MONDAY]);
    expect(screen.getByText("lesson-log none failed")).toBeInTheDocument();
  });
});

describe("how far the arrows go", () => {
  it("is not known before the first answer: neither arrow steps", () => {
    state.answer = undefined;
    render(<StudentSchedulePage />);
    expect(previous()).toHaveAttribute("aria-disabled", "true");
    expect(next()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(previous());
    fireEvent.click(next());
    expect(state.asked.at(-1)).toEqual(["p-1", MONDAY]);
  });

  it("is what was last heard when a step's read fails", () => {
    state.answer = week({ bounds: { earliest: "2026-08-31", latest: "2027-06-07" } });
    render(<StudentSchedulePage />);
    // The next read has nothing to show: the step re-renders the page with it.
    state.answer = undefined;
    state.failed = true;
    fireEvent.click(previous());
    expect(screen.getByRole("heading", { level: 2, name: "schedule.loadFailed" })).toBeInTheDocument();
    expect(previous()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(previous());
    expect(state.asked.at(-1)).toEqual(["p-1", "2026-08-31"]);
    expect(next()).not.toHaveAttribute("aria-disabled");
  });

  it("is the gateway's first week: the arrow says so there and a press does nothing", () => {
    state.answer = week({ bounds: { earliest: MONDAY, latest: "2027-06-07" } });
    render(<StudentSchedulePage />);
    expect(previous()).toHaveAttribute("aria-disabled", "true");
    expect(previous()).toBeEnabled();
    fireEvent.click(previous());
    expect(state.asked.at(-1)).toEqual(["p-1", MONDAY]);
    expect(next()).not.toHaveAttribute("aria-disabled");
  });

  it("has the menu of the week on screen under it, also after a step", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByText(`week-menu ${MONDAY}`)).toBeInTheDocument();
    fireEvent.click(previous());
    expect(await screen.findByText("week-menu 2026-08-31")).toBeInTheDocument();
  });

  it("goes back a week where the gateway has one", () => {
    render(<StudentSchedulePage />);
    fireEvent.click(previous());
    expect(state.asked.at(-1)).toEqual(["p-1", "2026-08-31"]);
  });

  it.each([
    ["first", previous, "2026-08-31"],
    ["last", next, "2026-09-14"],
  ])("lets the pupil step onto the %s week", (_name, arrow, monday) => {
    state.answer = week({ bounds: { earliest: "2026-08-31", latest: "2026-09-14" } });
    render(<StudentSchedulePage />);
    fireEvent.click(arrow());
    expect(state.asked.at(-1)).toEqual(["p-1", monday]);
  });

  it("holds the bounds while the next week is on its way", () => {
    state.answer = week({ bounds: { earliest: "2026-08-31", latest: "2027-06-07" } });
    render(<StudentSchedulePage />);
    fireEvent.click(previous());
    expect(previous()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(previous());
    expect(state.asked.at(-1)).toEqual(["p-1", "2026-08-31"]);
  });

  it("stops at the last week of the year", () => {
    state.answer = week({ bounds: { earliest: "2026-08-10", latest: MONDAY } });
    render(<StudentSchedulePage />);
    expect(next()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(next());
    expect(state.asked.at(-1)).toEqual(["p-1", MONDAY]);
  });
});

describe("the cards under the week", () => {
  it("are the pupil's own: ämne och läxa of the week drawn, undervisningstid and what is coming", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByText("lesson-log l-1")).toBeInTheDocument();
    expect(await screen.findByText("teaching-time p-1")).toBeInTheDocument();
    expect(await screen.findByText("coming p-1 Alva")).toBeInTheDocument();
    expect(screen.queryByText("own-leave p-1")).not.toBeInTheDocument();
    expect(screen.queryByText("own-absence p-1")).not.toBeInTheDocument();
  });

  it("offer a pupil the database says is of age their own leave (K6b)", async () => {
    state.ofAge = true;
    render(<StudentSchedulePage />);
    expect(await screen.findByText("own-leave p-1")).toBeInTheDocument();
    // And their own absence report, above it.
    const absence = await screen.findByText("own-absence p-1");
    expect(absence.compareDocumentPosition(screen.getByText("own-leave p-1")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("offer the week on paper", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByRole("button", { name: "printWeek.print" })).toBeEnabled();
  });
});

describe("a pupil who has not started yet", () => {
  beforeEach(() => {
    state.failed = false;
  });

  it("is told the class and its first day, and nothing of it once there is none to come", () => {
    state.answer = week({ upcomingClass: { name: "7A", from: "2027-08-16" } });
    const { unmount } = render(<StudentSchedulePage />);
    expect(screen.getByText("schedule.upcomingClass(7A|16 augusti 2027)")).toBeInTheDocument();
    unmount();
    state.answer = week({ upcomingClass: null });
    render(<StudentSchedulePage />);
    expect(screen.queryByText(/schedule\.upcomingClass/)).toBeNull();
  });

  it("is told of a planned move with what the timetable shows until then, and of a start", () => {
    state.answer = week({ classChange: { kind: "MOVE", date: "2027-03-15", className: "7B", currentClassName: "7A" } });
    const { unmount } = render(<StudentSchedulePage />);
    expect(screen.getByText("schedule.classMove(7B|7A|15 mars 2027)")).toBeInTheDocument();
    unmount();
    state.answer = week({ classChange: { kind: "START", date: "2027-03-15", className: "7B", currentClassName: null } });
    render(<StudentSchedulePage />);
    expect(screen.getByText("schedule.classStart(7B||15 mars 2027)")).toBeInTheDocument();
  });
});

