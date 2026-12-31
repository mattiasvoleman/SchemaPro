import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StudentSchedulePage from "./page";

/**
 * The pupil's own week.
 *
 * There was no test file here at all, which is how two comments claiming "RLS
 * scopes this to the pupil's group" stood over a policy that matched the whole
 * school. The one seam that decides whether a pupil sees their OWN meal was
 * untested at every level — the policy had no assertion in
 * scripts/test/rls-policies.sql either, and now has both.
 */

const state = vi.hoisted(() => ({
  lessons: [] as unknown[],
  lessonsFailed: false,
  lunches: [] as unknown[],
  rasts: [] as unknown[],
  groupId: "g-41" as string | null,
  role: "STUDENT",
  ofAge: undefined as boolean | undefined,
  staff: [] as { id: string; teachers: string[]; substitute: boolean }[],
  staffAsked: [] as [string | null, string | null][],
}));

// The pupil's own week as the school names its staff (GET family/schedule): the hook the lazy
// components/student/week-staff.tsx asks, which runs here as it does on the page.
vi.mock("@/lib/guardian-schedule-queries", () => ({
  useFamilySchedule: (studentId: string | null, week: string | null) => {
    state.staffAsked.push([studentId, week]);
    return { data: STAFF.of(state.staff) };
  },
}));

vi.mock("@/lib/queries", () => ({
  useCalendarLessons: () =>
    state.lessonsFailed
      ? { data: undefined, isLoading: false, isError: true }
      : { data: state.lessons, isLoading: false, isError: false },
  useCalendarLunches: () => ({ data: state.lunches }),
  useCalendarRasts: () => ({ data: state.rasts }),
  useGroups: () => ({ data: GROUPS }),
  useRooms: () => ({ data: [] }),
  useSubjects: () => ({ data: SUBJECTS }),
}));

vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({
    profile: {
      id: "p-1",
      authId: "a-1",
      schoolId: "s-1",
      role: state.role,
      firstName: "Alva",
      lastName: "Elev",
      email: "alva@skola.se",
      studentGroupId: state.groupId,
      ofAge: state.ofAge,
    },
    school: null,
  }),
}));

// The week's ämne och läxa, its own lazy file with its own test
// (components/lesson-log/student-lesson-log.test.tsx).
vi.mock("@/components/lesson-log/student-lesson-log", () => ({
  StudentLessonLog: ({ from, to }: { from: string; to: string }) => <p>lesson-log {from} {to}</p>,
}));
// A pupil of age's own leave, its own lazy file with its own test (components/student/adult-leave.test.tsx).
vi.mock("@/components/student/adult-leave", () => ({
  AdultPupilLeave: ({ pupilId }: { pupilId: string }) => <p>own-leave {pupilId}</p>,
}));
// Kommande, its own lazy file with its own test (components/coming/family-coming-card.test.tsx); it asks the gateway itself.
vi.mock("@/components/coming/family-coming-card", () => ({
  FamilyComingCard: ({ childList }: { childList: { id: string; firstName: string }[] }) => (
    <p>coming {childList.map((child) => `${child.id} ${child.firstName}`).join(",")}</p>
  ),
}));
// The card is its own lazy file with its own test (components/teaching-time-card.test.tsx).
vi.mock("@/components/teaching-time-card", () => ({
  TeachingTimeCard: ({ studentId }: { studentId: string }) => <p>teaching-time {studentId}</p>,
}));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations:
    (namespace: string) => (key: string, values?: Record<string, unknown>) =>
      values
        ? `${namespace}.${key}(${Object.values(values).join("|")})`
        : `${namespace}.${key}`,
}));

// One answer object per list of lessons, as react-query keeps one: a new object each render would loop the effect.
const STAFF = (() => {
  const seen = new WeakMap<object, { lessons: unknown }>();
  return {
    of: (lessons: object) => {
      if (!seen.has(lessons)) seen.set(lessons, { lessons });
      return seen.get(lessons);
    },
  };
})();

const GROUPS = [
  { id: "g-41", academicYearId: "y-1", name: "4.1", kind: "CLASS", gradeLevel: 4 },
  { id: "g-42", academicYearId: "y-1", name: "4.2", kind: "CLASS", gradeLevel: 4 },
];
const SUBJECTS = [{ id: "s-ma", name: "Matematik", code: "MA", color: null }];

/** Monday of a week the component will actually be showing. */
const MONDAY = "2026-09-07";

function lunch(id: string, studentGroupId: string, startsAt: string, endsAt: string) {
  return {
    id,
    studentGroupId,
    date: MONDAY,
    startsAt: `${MONDAY}T${startsAt}:00.000Z`,
    endsAt: `${MONDAY}T${endsAt}:00.000Z`,
  };
}

beforeEach(() => {
  cleanup();
  vi.setSystemTime(new Date(`${MONDAY}T09:00:00.000Z`));
  state.groupId = "g-41";
  state.role = "STUDENT";
  state.ofAge = undefined;
  state.lessonsFailed = false;
  state.staff = [];
  state.staffAsked = [];
  state.lessons = [
    {
      id: "l-1",
      subjectId: "s-ma",
      studentGroupId: "g-41",
      roomId: null,
      date: MONDAY,
      startsAt: `${MONDAY}T08:00:00.000Z`,
      endsAt: `${MONDAY}T09:00:00.000Z`,
      status: "SCHEDULED",
    },
  ];
  state.lunches = [
    lunch("cl-41", "g-41", "11:40", "12:00"),
    lunch("cl-42", "g-42", "12:00", "12:20"),
  ];
  state.rasts = [
    { ...lunch("cr-41", "g-41", "09:40", "10:00"), name: "Förmiddagsrast" },
    { ...lunch("cr-42", "g-42", "09:40", "10:00"), name: "Förmiddagsrast" },
  ];
});

/** Where the single band sits, in pixels from the top of the grid. */
function topOfBand(): string | undefined {
  return (screen.getByText("lunch.bandLabel") as HTMLElement).style.top;
}

/** The band labels on screen, which is the whole question here. */
function bandsOnScreen(): string[] {
  return screen.queryAllByText("lunch.bandLabel").map((el) => el.textContent ?? "");
}

describe("the pupil's meal", () => {
  it("draws one band, the class's own", () => {
    render(<StudentSchedulePage />);
    // Two meals are readable — a guardian legitimately has more than one class
    // in reach — and exactly one of them is this week.
    expect(bandsOnScreen()).toHaveLength(1);
  });

  it("draws the meal at the class's own hour", () => {
    // 4.1 eats 11:40, 4.2 eats 12:00. Rendering the wrong row is not an empty
    // screen, it is a confident wrong answer — so the POSITION is asserted, and
    // asserted as a difference between the two classes rather than against a
    // pixel arithmetic of the test's own, which would only restate the
    // component's formula back to it.
    render(<StudentSchedulePage />);
    const own = topOfBand();
    cleanup();
    state.groupId = "g-42";
    render(<StudentSchedulePage />);
    expect(topOfBand()).not.toBe(own);
  });

  it("draws nothing for a pupil who is in no class", () => {
    state.groupId = null;
    render(<StudentSchedulePage />);
    expect(bandsOnScreen()).toHaveLength(0);
  });
});

describe("a pupil of age's own leave (K6b)", () => {
  it("is offered to a pupil the database says is of age, about that pupil", async () => {
    state.ofAge = true;
    render(<StudentSchedulePage />);
    expect(await screen.findByText("own-leave p-1")).toBeInTheDocument();
  });

  it("is not offered to a pupil who is not, nor to a teacher or administrator who opens the page", () => {
    for (const [role, ofAge] of [["STUDENT", undefined], ["STUDENT", false], ["TEACHER", true], ["SCHOOL_ADMIN", true]] as const) {
      state.role = role;
      state.ofAge = ofAge;
      render(<StudentSchedulePage />);
      expect(screen.queryByText("own-leave p-1")).not.toBeInTheDocument();
      cleanup();
    }
  });
});

describe("a week that holds only a meal", () => {
  it("still draws the week", () => {
    // The grid used to be replaced by "inga lektioner" before bands were passed
    // down, so the one day a pupil most needs an answer for — a day whose only
    // entry is lunch — showed nothing at all.
    state.lessons = [];
    render(<StudentSchedulePage />);
    expect(screen.queryByText("schedule.noLessons")).toBeNull();
    expect(bandsOnScreen()).toHaveLength(1);
  });

  it("says so when the week holds nothing at all", () => {
    state.lessons = [];
    state.lunches = [];
    state.rasts = [];
    render(<StudentSchedulePage />);
    expect(screen.getByText("schedule.noLessons")).toBeInTheDocument();
  });
});

describe("a week that could not be read", () => {
  it("says so, and keeps the arrows to another week", () => {
    // A failed read drawn as "inga lektioner" is a free week that is not one.
    // The meal still arrives, and must not make the failure look like a week
    // with lunch in it either.
    state.lessonsFailed = true;
    render(<StudentSchedulePage />);
    expect(screen.getByRole("heading", { level: 2, name: "schedule.loadFailed" })).toBeInTheDocument();
    expect(screen.getByText("schedule.loadFailedHint")).toBeInTheDocument();
    expect(screen.queryByText("schedule.noLessons")).toBeNull();
    expect(bandsOnScreen()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "schedule.previousWeek" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "schedule.nextWeek" })).toBeEnabled();
  });
});

describe("the pupil's rasts", () => {
  it("draws the class's own break, named by the school", () => {
    render(<StudentSchedulePage />);
    // Two classes' rasts are readable — a guardian has more than one child's
    // class in reach — and one of them is this pupil's.
    expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(1);
  });

  it("names it rather than labelling it 'rast'", () => {
    // "Rast" alone does not distinguish the ten minutes between two lessons
    // from the half hour on the yard, which is why the declaration carries a
    // name at all.
    render(<StudentSchedulePage />);
    expect(screen.queryByText("rasts.bandLabel")).toBeNull();
  });

  it("draws a week that holds only a rast", () => {
    state.lessons = [];
    state.lunches = [];
    render(<StudentSchedulePage />);
    expect(screen.queryByText("schedule.noLessons")).toBeNull();
    expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(1);
  });
});

describe("the pupil's Undervisningstid card", () => {
  it("is the pupil's own, loaded after the week", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByText("teaching-time p-1")).toBeInTheDocument();
  });

  it("is not asked for by anyone else who opens the page", async () => {
    state.role = "TEACHER";
    render(<StudentSchedulePage />);
    await screen.findAllByText("lunch.bandLabel");
    expect(screen.queryByText(/^teaching-time/)).not.toBeInTheDocument();
  });
});

describe("the pupil's Kommande card", () => {
  it("is the pupil's own", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByText("coming p-1 Alva")).toBeInTheDocument();
  });

  it("is not there for anyone else who opens the page", async () => {
    state.role = "TEACHER";
    render(<StudentSchedulePage />);
    expect(screen.queryByText(/^coming /)).not.toBeInTheDocument();
  });
});

describe("the pupil's ämne och läxa (Lektionslogg)", () => {
  it("is the pupil's own, for the week on screen", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByText(/^lesson-log \d{4}-\d{2}-\d{2} \d{4}-\d{2}-\d{2}$/)).toBeInTheDocument();
  });

  it("is not asked for by anyone else who opens the page", async () => {
    state.role = "TEACHER";
    render(<StudentSchedulePage />);
    await screen.findAllByText("lunch.bandLabel");
    expect(screen.queryByText(/^lesson-log/)).not.toBeInTheDocument();
  });
});

describe("the pupil's printed week", () => {
  it("is offered to the pupil", async () => {
    render(<StudentSchedulePage />);
    expect(await screen.findByRole("button", { name: "printWeek.print" })).toBeInTheDocument();
  });

  it("is no one else's to print: a teacher or an admin who opens the page sees no pupil's week", async () => {
    state.role = "TEACHER";
    render(<StudentSchedulePage />);
    await screen.findAllByText("lunch.bandLabel");
    expect(screen.queryByRole("button", { name: "printWeek.print" })).not.toBeInTheDocument();
  });
});

describe("who holds the lesson (GET family/schedule, the pupil's own id)", () => {
  it("names the teachers the school names, beside the group", async () => {
    state.staff = [{ id: "l-1", teachers: ["AB", "CD"], substitute: false }];
    render(<StudentSchedulePage />);
    expect((await screen.findAllByText(/4\.1 · AB, CD/)).length).toBeGreaterThan(0);
    expect(state.staffAsked.at(-1)).toEqual(["p-1", MONDAY]);
  });

  it("marks a substituted lesson and names nobody", async () => {
    state.staff = [{ id: "l-1", teachers: [], substitute: true }];
    render(<StudentSchedulePage />);
    expect((await screen.findAllByText(/4\.1 · schedule\.substituteMarker/)).length).toBeGreaterThan(0);
  });

  it("leaves the lesson as it was where the school names nobody, which is the default", async () => {
    state.staff = [{ id: "l-1", teachers: [], substitute: false }];
    render(<StudentSchedulePage />);
    await vi.waitFor(() => expect(state.staffAsked.length).toBeGreaterThan(0));
    expect(screen.getAllByText("4.1").length).toBeGreaterThan(0);
    expect(screen.queryByText(/4\.1 ·/)).toBeNull();
  });

  it("asks for nobody but a pupil", async () => {
    state.role = "SCHOOL_ADMIN";
    state.staff = [{ id: "l-1", teachers: ["AB"], substitute: false }];
    render(<StudentSchedulePage />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.staffAsked).toEqual([]);
    expect(screen.queryByText(/AB/)).toBeNull();
  });
});
