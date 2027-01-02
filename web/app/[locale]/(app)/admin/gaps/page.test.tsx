import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GapsPage from "./page";
import { Profiler } from "react";
import svMessages from "@/messages/sv.json";
import type { AvailabilityConstraint, LessonRecurrence, MasterLesson } from "@/lib/types";
import { boundsOf } from "@/lib/__fixtures__/date-bounds";

/**
 * The three open questions, wired to real data.
 *
 * lib/gaps.ts and lib/conflicts.ts are NOT mocked here. The interesting
 * failures on this page are wiring failures — a schedule searched without its
 * group-conflict map, a lunch setting never passed on, a teaching group counted
 * as a body that sits idle — and every one of those survives a mocked engine.
 * So the fixture below is a small but real week, and the assertions are the
 * strings a reader actually gets.
 *
 * WHAT jsdom CANNOT SEE, and how it was checked instead:
 *
 *   Touch targets. jsdom computes no layout, so "44px" is unobservable. What is
 *   asserted is the token that produces it (h-11 / min-h-11) on every control,
 *   the same way app-shell.test.tsx asserts min-w-0. The 2.75rem those tokens
 *   resolve to is Tailwind's own scale, not a guess.
 *
 *   Contrast. Also unobservable, and worse than that: no assertion in this file
 *   can ever contradict a ratio written in it, because jsdom resolves no CSS
 *   variables. An earlier version of this docblock therefore carried a false
 *   inventory for a whole review cycle — it enumerated the page's own JSX and
 *   missed what the shared components paint. The numbers now live in page.tsx's
 *   docblock, computed from the tokens in app/globals.css; the short version is
 *   AAA for every piece of text and AA (6.18 light / 5.12 dark) for the two
 *   filled submit buttons, which are the product's brand colour and not one
 *   page's to change.
 *
 *   What IS asserted below is the half jsdom can see: the class tokens that
 *   decide those ratios. `text-foreground` on the column headers instead of
 *   TableHead's muted default, one visible border on every boxed control
 *   instead of the shared edges (`border-input-strong` on fields, the
 *   near-invisible `border-input` on the outline button), and
 *   `ring-offset-background` on every focus ring. Those three are exactly
 *   where the claim was silently lost.
 *
 *   Reading order in a real screen reader. Not verified in a browser: the route
 *   sits behind a Supabase session and no seeded instance was available. What
 *   is verified below is the structure it depends on — named regions, a named
 *   table, real <label> associations, live regions that exist before they fill,
 *   keyboard operation of every control, and where focus lands when a control
 *   destroys itself.
 */

const state = vi.hoisted(() => ({
  // undefined models a week never read: the first request failed.
  lessons: [] as unknown[] | undefined,
  /** The last read of the lessons failed (a first read, or a refetch over a week in hand). */
  lessonsFailed: false,
  people: [] as unknown[],
  isLoading: false,
  constraints: [] as unknown[],
  // undefined models the query in flight, which is a different fact from an
  // empty roster and must reach the page as one.
  memberships: [] as unknown[] | undefined,
  // Same distinction as memberships: undefined is the query in flight, [] is a
  // school that has entered no ramtider. The page must pass the two on as they
  // are, not collapse them.
  frameTimes: [] as unknown[] | undefined,
  // Stateful because the ORDER the queries resolve in is itself a case: a
  // group's year span is derived from groups AND memberships, so groups
  // landing last changes the spans without changing the roster.
  groups: null as unknown[] | null,
  lunch: null as unknown,
  // The timplan, for the minutes the pupils are occupied outside a lesson.
  // Empty is the ordinary school; undefined models the query in flight, which
  // must not read as "nobody changes for anything".
  requirements: [] as unknown[] | undefined,
}));

/**
 * The year asked about is the timetable's choice (lib/planning-year.ts). By
 * default this year's, with no next year to plan, so the choice itself draws
 * nothing; the ladder tests below take the year away or hold the years back.
 */
const THIS_YEAR = { id: "y-1", name: "2026/27", startDate: "2026-08-17", endDate: "2027-06-11", isActive: true, predecessorId: null };
const years = vi.hoisted(() => ({
  year: null as unknown,
  active: null as unknown,
  /** Next year and the gateway's overlay for it: null unless a row plans next year. */
  successor: null as unknown,
  rosters: null as unknown,
  rostersFailed: false,
  isLoading: false,
  isError: false,
}));

vi.mock("@/lib/planning-year", () => ({
  usePlanningYear: () => ({
    year: years.year,
    active: years.active,
    successor: years.successor,
    choose: () => {},
    rosters: years.rosters,
    rostersFailed: years.rostersFailed,
  }),
}));

vi.mock("@/lib/queries", () => ({
  // Read by the page's state ladder only; the year comes from usePlanningYear.
  useAcademicYears: () => ({ isLoading: years.isLoading, isError: years.isError }),
  useMasterLessons: () => ({
    data: state.lessons,
    isLoading: state.isLoading,
    isError: state.lessonsFailed,
  }),
  useConstraints: () => ({ data: state.constraints }),
  useGroups: () => ({ data: state.groups ?? GROUPS }),
  usePeople: () => ({ data: state.people }),
  useRooms: () => ({ data: ROOMS }),
  useGroupMemberships: () => ({ data: state.memberships }),
  useFrameTimes: () => ({ data: state.frameTimes }),
  useLunchSettings: () => ({ data: state.lunch }),
  useRequirements: () => ({ data: state.requirements }),
}));

// The empty state's way out and the "Nästa steg" link are next-intl's Link,
// which pulls in the Next router; a plain anchor answers every question here.
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}));

// Namespace-aware key echo. The namespace is part of the assertion on purpose:
// this page deliberately reads the three parity labels out of `timetable` and
// the weekday names out of `days` rather than translating either a second time.
vi.mock("@/components/ui/date-field", async (importOriginal) => (await import("@/lib/__fixtures__/date-bounds")).dateFieldWithBounds(importOriginal));
vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations:
    (namespace: string) => (key: string, values?: Record<string, unknown>) =>
      values
        ? `${namespace}.${key}(${Object.values(values).join("|")})`
        : `${namespace}.${key}`,
}));

// ---------------------------------------------------------------------------
// A small but real week.
//
//          Wed (3)                                        Thu (4)         Fri (5)
//   7A     08–09        10:20–11:20        13–14
//   8B     08–09 09–10                                                    10–11 odd
//   9C                       10:30–11  11:30–12:30
//   Ma71                                             09–10  11:30–12:30
//
//   Karin  7A's two morning lessons
//   Per    both 8B lessons, both 9C lessons, 7A's afternoon               8B's Friday
//   Ola    Ma71 only
//   Ada    nothing at all, and deactivated
//
// Lunch is 11:00–12:30 with thirty minutes to eat.
//
// 7A is two pupils, Sara and Elin, and only Sara is enrolled in Ma71 — which
// is what makes 7A busy on Thursday without a lesson of its own, and what
// makes its Thursday hole one pupil of two rather than the whole class. 8B is
// Nils alone; 9C has no roster at all, which is the case a school that has not
// entered its pupils yet is in.
// ---------------------------------------------------------------------------

const GROUPS = [
  { id: "g-7a", academicYearId: "y-1", name: "7A", kind: "CLASS", gradeLevel: 7 },
  { id: "g-8b", academicYearId: "y-1", name: "8B", kind: "CLASS", gradeLevel: 8 },
  { id: "g-9c", academicYearId: "y-1", name: "9C", kind: "CLASS", gradeLevel: 9 },
  {
    id: "g-ma71",
    academicYearId: "y-1",
    name: "Ma71",
    kind: "TEACHING_GROUP",
    gradeLevel: null,
  },
];

const person = (
  id: string,
  firstName: string,
  lastName: string,
  role: "TEACHER" | "STUDENT" | "SCHOOL_ADMIN",
  extra: { isActive?: boolean; studentGroupId?: string | null; teaches?: boolean } = {},
) => ({
  id,
  role,
  firstName,
  lastName,
  email: `${id}@skola.se`,
  phone: null,
  isActive: extra.isActive ?? true,
  invitedAt: null,
  studentGroupId: extra.studentGroupId ?? null,
  teaches: extra.teaches,
});

const PEOPLE = [
  person("t-karin", "Karin", "Ek", "TEACHER"),
  person("t-per", "Per", "Nord", "TEACHER"),
  person("t-ola", "Ola", "Sund", "TEACHER"),
  person("t-ada", "Ada", "Lind", "TEACHER", { isActive: false }),
  person("s-1", "Sara", "Alm", "STUDENT", { studentGroupId: "g-7a" }),
  person("s-3", "Elin", "Vik", "STUDENT", { studentGroupId: "g-7a" }),
  person("s-2", "Nils", "Berg", "STUDENT", { studentGroupId: "g-8b" }),
];

const room = (id: string, name: string) => ({
  id,
  name,
  code: null,
  capacity: 30,
  roomTypeId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  requiresApproval: false,
});

const ROOMS = [room("r-a12", "A12"), room("r-b03", "B03")];

function lesson(
  id: string,
  studentGroupId: string,
  teacherId: string,
  roomId: string,
  dayOfWeek: number,
  startTime: string,
  endTime: string,
  recurrence: LessonRecurrence = "ALL_WEEKS",
): MasterLesson {
  return {
    id,
    academicYearId: "y-1",
    isParked: false,
    subjectId: "sub-1",
    studentGroupId,
    teacherId,
    coTeacherId: null,
    roomId,
    dayOfWeek,
    startTime: `${startTime}:00`,
    endTime: `${endTime}:00`,
    isLocked: false,
    recurrence,
    startDate: null,
    endDate: null,
    extraGroupIds: [],
    studentIds: [],
  };
}

const WEEK: MasterLesson[] = [
  lesson("l1", "g-7a", "t-karin", "r-a12", 3, "08:00", "09:00"),
  lesson("l2", "g-7a", "t-karin", "r-a12", 3, "10:20", "11:20"),
  lesson("l3", "g-7a", "t-per", "r-b03", 3, "13:00", "14:00"),
  lesson("l4", "g-8b", "t-per", "r-b03", 3, "08:00", "09:00"),
  lesson("l5", "g-8b", "t-per", "r-b03", 3, "09:00", "10:00"),
  lesson("l6", "g-9c", "t-per", "r-b03", 3, "10:30", "11:00"),
  lesson("l7", "g-9c", "t-per", "r-b03", 3, "11:30", "12:30"),
  lesson("l8", "g-ma71", "t-ola", "r-a12", 4, "09:00", "10:00"),
  lesson("l9", "g-ma71", "t-ola", "r-a12", 4, "11:30", "12:30"),
  lesson("l10", "g-8b", "t-per", "r-b03", 5, "10:00", "11:00", "ODD_WEEKS"),
];

const LUNCH = {
  id: "lunch-1",
  lunchEnabled: true,
  lunchStartTime: "11:00:00",
  lunchEndTime: "12:30:00",
  lunchMinutes: 30,
  diningSeats: null,
  maxLessonsPerDayPerGroup: null,
};

/**
 * A timplanspost for the week's only subject, carrying the pupils' own minutes
 * on either side of the lesson — the row an idrott gets.
 *
 * Every lesson in the fixture reads sub-1, so one row reaches both of a class's
 * lessons; that is the same pair (class, subject) the API and the grid key
 * buffers on and not a simplification of it.
 */
const requirement = (
  studentGroupId: string,
  minutesBefore: number,
  minutesAfter: number,
) => ({
  id: `req-${studentGroupId}`,
  academicYearId: "y-1",
  subjectId: "sub-1",
  studentGroupId,
  teacherId: null,
  coTeacherId: null,
  lessonsPerWeek: 2,
  minutesPerLesson: 60,
  minutesBefore,
  minutesAfter,
  recurrence: "ALL_WEEKS" as const,
  startDate: null,
  endDate: null,
});

const unavailable = (
  userId: string,
  dayOfWeek: number,
  startTime: string,
  endTime: string,
): AvailabilityConstraint => ({
  id: `c-${userId}-${dayOfWeek}`,
  resourceType: "TEACHER",
  userId,
  roomId: null,
  studentGroupId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek,
  date: null,
  startTime: `${startTime}:00`,
  endTime: `${endTime}:00`,
  type: "UNAVAILABLE",
  reason: "Möte",
});

beforeEach(() => {
  state.lessons = WEEK;
  state.lessonsFailed = false;
  state.people = PEOPLE;
  state.isLoading = false;
  state.constraints = [];
  state.memberships = [{ studentId: "s-1", studentGroupId: "g-ma71" }];
  state.frameTimes = [];
  state.groups = null;
  state.lunch = LUNCH;
  state.requirements = [];
  years.year = THIS_YEAR;
  years.active = THIS_YEAR;
  years.successor = null;
  years.rosters = null;
  years.rostersFailed = false;
  years.isLoading = false;
  years.isError = false;
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const region = (name: string) => screen.getByRole("region", { name });

/** Every result row of a section, as "cell | cell | cell". */
const rowsOf = (name: string) =>
  within(region(name))
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      Array.from(row.querySelectorAll("td"))
        .map((cell) => cell.textContent)
        .join(" | "),
    );

const onDay = (name: string, day: number) =>
  rowsOf(name).filter((row) => row.startsWith(`days.${day}`));

const statusOf = (name: string) => within(region(name)).getByRole("status");

const check = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getByRole("checkbox", { name }));

const searchFree = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(
    within(region("gaps.freeTitle")).getByRole("button", { name: "gaps.freeSearch" }),
  );

const searchWho = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(
    within(region("gaps.whoTitle")).getByRole("button", { name: "gaps.whoSearch" }),
  );

/**
 * `<input type="time">` is one of the controls user-event drives by typing
 * segments, which jsdom models only partially; the value change is what this
 * page reads, so it is set directly. Keyboard operation is covered on its own
 * further down.
 */
const setTime = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const pick = async (
  user: ReturnType<typeof userEvent.setup>,
  trigger: string,
  option: string,
) => {
  await user.click(screen.getByRole("combobox", { name: trigger }));
  await user.click(await screen.findByRole("option", { name: option }));
};

// ---------------------------------------------------------------------------
// 1. Ledig tid
// ---------------------------------------------------------------------------

/** The day the stub of the planning time sends the page when it is clicked. */
const sends = vi.hoisted(() => ({ day: "2027-07-21" }));
vi.mock("./planning-time", async () => {
  const { useState } = await import("react");
  return {
    default: function Stub(props: { year: { id: string }; teachers: unknown[]; lessons: unknown[]; lunch: unknown; constraints: unknown[]; day?: string; onDay?: (day: string) => void; shared?: boolean }) {
      // The year it was mounted for: the real part holds its date and version in state.
      const [mountedFor] = useState(props.year.id);
      return (
        <p onClick={() => props.onDay?.(sends.day)} data-day={props.day ?? "none"} data-shared={props.shared} data-testid="planning-time" data-mounted-for={mountedFor} data-closed={props.constraints.length}>{`${props.year.id} ${props.teachers.length} ${props.lessons.length} ${props.lunch === null ? "no-lunch" : "lunch"}`}</p>
      );
    },
  };
});

describe("Gaps page — planning time (G3)", () => {
  it("draws the table only when it is asked for, from what the page has read", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);
    expect(screen.queryByTestId("planning-time")).toBeNull();
    await user.click(screen.getByRole("button", { name: "gaps.planning.show" }));
    const drawn = await screen.findByTestId("planning-time");
    // The button is gone: the focus is on the part it opened, not on the body.
    expect(document.activeElement).toContainElement(drawn);
    expect(document.activeElement).not.toBe(document.body);
    // The year, every active teacher, the year's lessons and the school's lunch.
    expect(drawn.textContent).toMatch(/^\S+ [1-9]\d* [1-9]\d* lunch$/);
  });

  it("passes the closed times on", async () => {
    state.constraints = [unavailable("t-karin", 3, "14:00", "17:00")];
    const user = userEvent.setup();
    render(<GapsPage />);
    await user.click(screen.getByRole("button", { name: "gaps.planning.show" }));
    expect((await screen.findByTestId("planning-time")).getAttribute("data-closed")).toBe("1");
  });
});

describe("Gaps page — planning time when the year changes (G3)", () => {
  it("starts over for the other year, so that no date or version of the first is read against it", async () => {
    const user = userEvent.setup();
    const view = render(<GapsPage />);
    await user.click(screen.getByRole("button", { name: "gaps.planning.show" }));
    const first = await screen.findByTestId("planning-time");
    expect(first.getAttribute("data-mounted-for")).toBe(THIS_YEAR.id);
    years.year = { ...THIS_YEAR, id: "y-2" };
    view.rerender(<GapsPage />);
    expect((await screen.findByTestId("planning-time")).getAttribute("data-mounted-for")).toBe("y-2");
  });
});

describe("Gaps page — free time", () => {
  it("answers with whole windows, in day and time order", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "7A");
    await searchFree(user);

    // Maximal windows, not fifteen-minute offsets: 7A is taught 08–09,
    // 10:20–11:20 and 13–14 on Wednesday, so the room it has is these three.
    expect(onDay("gaps.freeTitle", 3)).toEqual([
      "days.3 | 09:00–10:20 | gaps.durationHours(1|20) | timetable.recurrenceAll",
      "days.3 | 11:20–13:00 | gaps.durationHours(1|40) | timetable.recurrenceAll",
      "days.3 | 14:00–17:00 | gaps.durationHoursOnly(3) | timetable.recurrenceAll",
    ]);
  });

  it("announces the count in a live region that exists before it fills", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    // Mounted empty: a live region inserted together with its text is not
    // announced by most screen readers, only a change inside an existing one.
    const status = statusOf("gaps.freeTitle");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe("");

    await check(user, "7A");
    await searchFree(user);

    expect(statusOf("gaps.freeTitle")).toHaveTextContent("gaps.freeCount(9|7A)");
  });

  it("narrows the answer when a second body is added", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "7A");
    await searchFree(user);
    expect(onDay("gaps.freeTitle", 3)).toContain(
      "days.3 | 09:00–10:20 | gaps.durationHours(1|20) | timetable.recurrenceAll",
    );

    // B03 is taught in until 10:00, so 09:00–10:20 collapses to twenty minutes
    // and falls below the hour asked for. The afternoon survives, which is how
    // we know the search still ran.
    await check(user, "B03");
    await searchFree(user);
    expect(onDay("gaps.freeTitle", 3)).toEqual([
      "days.3 | 14:00–17:00 | gaps.durationHoursOnly(3) | timetable.recurrenceAll",
    ]);
  });

  it("offers an every-other-week window as one, beside the weekly ones", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "8B");
    await searchFree(user);

    // 8B's Friday lesson runs odd weeks only. The whole day is free on even
    // weeks — a real answer — while the hours around the lesson are free every
    // week. Presenting the first as ordinary free time would mislead.
    expect(onDay("gaps.freeTitle", 5)).toEqual([
      "days.5 | 08:00–10:00 | gaps.durationHoursOnly(2) | timetable.recurrenceAll",
      "days.5 | 08:00–17:00 | gaps.durationHoursOnly(9) | timetable.recurrenceEven",
      "days.5 | 11:00–17:00 | gaps.durationHoursOnly(6) | timetable.recurrenceAll",
    ]);
  });

  it("names the results table after the bodies it answers about", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "7A");
    await searchFree(user);

    // The <caption> is the table's only accessible name. Without it a screen
    // reader landing here by table navigation hears "table, 4 columns" and
    // nothing about whose free time it is looking at.
    expect(
      within(region("gaps.freeTitle")).getByRole("table", {
        name: "gaps.freeCaption(7A)",
      }),
    ).toBeTruthy();

    await check(user, "B03");
    await searchFree(user);
    expect(
      within(region("gaps.freeTitle")).getByRole("table", {
        name: "gaps.freeCaption(7A, B03)",
      }),
    ).toBeTruthy();
  });

  it("keeps the weekdays when the school also teaches on a Saturday", async () => {
    const user = userEvent.setup();
    // The searched days are Mon–Fri widened by the days that carry lessons,
    // not replaced by them: a Saturday school must not lose its Mondays, and a
    // school with an empty Monday still wants Monday offered as free.
    state.lessons = [...WEEK, lesson("sat", "g-8b", "t-per", "r-b03", 6, "09:00", "10:00")];
    render(<GapsPage />);

    await check(user, "8B");
    await searchFree(user);

    expect(onDay("gaps.freeTitle", 6)).toEqual([
      "days.6 | 08:00–09:00 | gaps.durationHoursOnly(1) | timetable.recurrenceAll",
      "days.6 | 10:00–17:00 | gaps.durationHoursOnly(7) | timetable.recurrenceAll",
    ]);
    expect(onDay("gaps.freeTitle", 1)).toEqual([
      "days.1 | 08:00–17:00 | gaps.durationHoursOnly(9) | timetable.recurrenceAll",
    ]);
  });

  it("counts a weekly unavailability as occupied time", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "Karin Ek");
    await searchFree(user);
    expect(onDay("gaps.freeTitle", 3)).toContain(
      "days.3 | 11:20–17:00 | gaps.durationHours(5|40) | timetable.recurrenceAll",
    );

    cleanup();
    state.constraints = [unavailable("t-karin", 3, "14:00", "17:00")];
    render(<GapsPage />);
    await check(user, "Karin Ek");
    await searchFree(user);

    // A standing Wednesday meeting closes the afternoon exactly as a lesson
    // would; the morning hole it does not touch is unchanged.
    expect(onDay("gaps.freeTitle", 3)).toEqual([
      "days.3 | 09:00–10:20 | gaps.durationHours(1|20) | timetable.recurrenceAll",
      "days.3 | 11:20–14:00 | gaps.durationHours(2|40) | timetable.recurrenceAll",
    ]);
  });

  it("closes time for a year rule, on a group that has no year of its own", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "Ma71");
    await searchFree(user);
    const before = onDay("gaps.freeTitle", 4);

    cleanup();
    // A GRADE_LEVEL rule names no row at all — no userId, no studentGroupId —
    // so it reaches Ma71 only through the years its members bring: Sara is a
    // 7A pupil, so Ma71 is a year-7 group even though its own gradeLevel is
    // null. Without buildGradeSpans on this page the rule matches nothing and
    // the search offers Thursday afternoon to a year that may not be there.
    state.constraints = [
      {
        id: "c-year-7",
        resourceType: "GRADE_LEVEL",
        userId: null,
        roomId: null,
        studentGroupId: null,
        minGradeLevel: 7,
        maxGradeLevel: 7,
        dayOfWeek: 4,
        date: null,
        startTime: "14:00:00",
        endTime: "17:00:00",
        type: "UNAVAILABLE",
        reason: "Ramtid",
      } as AvailabilityConstraint,
    ];
    render(<GapsPage />);
    await check(user, "Ma71");
    await searchFree(user);

    expect(onDay("gaps.freeTitle", 4)).not.toEqual(before);
    expect(onDay("gaps.freeTitle", 4).join("\n")).not.toMatch(/–1[5-7]:00/);
  });

  it("does not take a pupil who has left for a pupil two groups share (g512 L-3)", async () => {
    const user = userEvent.setup();
    // Ma71 and En71 share only s-4, who has left: her rows stay in both groups, and the judge and the generator read active pupils alone.
    state.groups = [...GROUPS, { id: "g-en71", academicYearId: "y-1", name: "En71", kind: "TEACHING_GROUP", gradeLevel: null }];
    state.people = [...PEOPLE, person("s-4", "Liv", "Sten", "STUDENT", { isActive: false, studentGroupId: "g-7a" })];
    state.memberships = [
      { studentId: "s-4", studentGroupId: "g-ma71" },
      { studentId: "s-4", studentGroupId: "g-en71" },
    ];
    state.lessons = [...WEEK, lesson("l11", "g-en71", "t-ola", "r-b03", 2, "09:00", "10:00")];
    render(<GapsPage />);

    await check(user, "Ma71");
    await searchFree(user);

    // Tuesday is whole for Ma71: En71's lesson is nobody's in Ma71.
    expect(onDay("gaps.freeTitle", 2)).toEqual(["days.2 | 08:00–17:00 | gaps.durationHoursOnly(9) | timetable.recurrenceAll"]);
  });

  it("stops offering time a ramtid has closed", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "8B");
    await searchFree(user);
    const openDay = onDay("gaps.freeTitle", 4).join(" ");
    expect(openDay).toContain("17:00");

    cleanup();
    // 8B is a year-8 class, so a 7-9 frame reaches it through its own
    // gradeLevel — no membership needed, unlike the Ma71 case above.
    state.frameTimes = [
      {
        id: "ram-1",
        minGradeLevel: 7,
        maxGradeLevel: 9,
        dayOfWeek: null,
        startTime: "08:00:00",
        endTime: "15:00:00",
      },
    ];
    render(<GapsPage />);
    await check(user, "8B");
    await searchFree(user);

    const framedDay = onDay("gaps.freeTitle", 4).join(" ");
    expect(framedDay).not.toContain("17:00");
    expect(framedDay).toContain("15:00");
  });

  it("picks up ramtider that arrive after the first render", async () => {
    /*
     * The real sequence, not the convenient one. Every other test here renders
     * with the fixture already in place, so the schedule memo is built once and
     * never has to notice anything — a dependency array missing frameTimes
     * passes all of them. On a real page the query resolves a moment after
     * mount, and a memo that does not name it goes on answering with the
     * frameless week it was built from.
     *
     * rerender, not a second render: a fresh mount would rebuild the memo from
     * scratch and prove nothing.
     */
    const user = userEvent.setup();
    const { rerender } = render(<GapsPage />);

    await check(user, "8B");
    await searchFree(user);
    expect(onDay("gaps.freeTitle", 4).join(" ")).toContain("17:00");

    state.frameTimes = [
      {
        id: "ram-1",
        minGradeLevel: 7,
        maxGradeLevel: 9,
        dayOfWeek: null,
        startTime: "08:00:00",
        endTime: "15:00:00",
      },
    ];
    rerender(<GapsPage />);
    await searchFree(user);

    expect(onDay("gaps.freeTitle", 4).join(" ")).not.toContain("17:00");
  });

  it("picks up year spans that change when the groups arrive", async () => {
    /*
     * A group's years come from groups AND memberships, and the schedule memo
     * lists both the roster and the derived spans. Only the spans cover this
     * ordering: groups resolving last moves a span without touching the
     * roster, and a memo that named memberships alone would keep the frameless
     * answer it was built from.
     */
    const user = userEvent.setup();
    // 8B without its gradeLevel: nothing for a 7-9 frame to match.
    state.groups = GROUPS.map((group) =>
      group.id === "g-8b" ? { ...group, gradeLevel: null } : group,
    );
    state.frameTimes = [
      {
        id: "ram-1",
        minGradeLevel: 7,
        maxGradeLevel: 9,
        dayOfWeek: null,
        startTime: "08:00:00",
        endTime: "15:00:00",
      },
    ];
    const { rerender } = render(<GapsPage />);

    await check(user, "8B");
    await searchFree(user);
    expect(onDay("gaps.freeTitle", 4).join(" ")).toContain("17:00");

    state.groups = GROUPS;
    rerender(<GapsPage />);
    await searchFree(user);

    expect(onDay("gaps.freeTitle", 4).join(" ")).not.toContain("17:00");
  });

  /*
   * A tioårig läsår (SFS 2025:729). Ramtider and weekly årskursregler are
   * school-wide and stated in NIOARIG (grade-numbering.ts), and a TIOARIG
   * läsår's classes are one higher than the same children in it: its 10B is
   * the 9 a "7–9" frame binds, as the solver payload sends it. The page reads
   * the year it searches off usePlanningYear, so the year here carries the
   * numbering and 8B is renamed into what that year calls it.
   *
   * Read raw, 10 is outside 7–9 and the search offers Thursday afternoon to
   * a class the frame sends home at 15:00. A nine-year läsår's 10B is
   * specialskolans åk 10 and stays outside — the contrast rows below.
   */
  describe("in a tioårig läsår", () => {
    const FRAME_7_9 = {
      id: "ram-1",
      minGradeLevel: 7,
      maxGradeLevel: 9,
      dayOfWeek: null,
      startTime: "08:00:00",
      endTime: "15:00:00",
    };
    /** A weekly year rule for 7–9, Thursday afternoon: no row named, a span instead. */
    const RULE_7_9 = {
      id: "c-years-7-9",
      resourceType: "GRADE_LEVEL",
      userId: null,
      roomId: null,
      studentGroupId: null,
      minGradeLevel: 7,
      maxGradeLevel: 9,
      dayOfWeek: 4,
      date: null,
      startTime: "14:00:00",
      endTime: "17:00:00",
      type: "UNAVAILABLE",
      reason: "Ramtid",
    } as AvailabilityConstraint;
    const TIOARIG_YEAR = { ...THIS_YEAR, name: "2028/29", gradeNumbering: "TIOARIG" };

    /** 8B as a year calls it: 10B in the year above, same pupils and lessons. */
    const tenB = () => {
      state.groups = GROUPS.map((group) =>
        group.id === "g-8b" ? { ...group, name: "10B", gradeLevel: 10 } : group,
      );
    };

    const thursdayOf = async (name: string) => {
      const user = userEvent.setup();
      render(<GapsPage />);
      await check(user, name);
      await searchFree(user);
      return onDay("gaps.freeTitle", 4).join(" ");
    };

    it("stops offering 10B the time a 7–9 ramtid has closed, as the 9 it is in NIOARIG", async () => {
      years.year = TIOARIG_YEAR;
      tenB();
      state.frameTimes = [FRAME_7_9];

      const framedDay = await thursdayOf("10B");
      expect(framedDay).not.toContain("17:00");
      expect(framedDay).toContain("15:00");
    });

    it("closes 10B's time for a weekly 7–9 year rule", async () => {
      years.year = TIOARIG_YEAR;
      tenB();
      state.constraints = [RULE_7_9];

      const ruledDay = await thursdayOf("10B");
      expect(ruledDay).not.toMatch(/–1[5-7]:00/);
      expect(ruledDay).toContain("14:00");
    });

    it("leaves a tioårig 7A, the NIOARIG 6, outside the same frame", async () => {
      // The other end of the shift: 7A's pupils are the ones a 4–6 rule was
      // written for, and a 7–9 frame does not send them home.
      years.year = TIOARIG_YEAR;
      state.frameTimes = [FRAME_7_9];

      expect(await thursdayOf("7A")).toContain("17:00");

      // The same 7A in a nine-year läsår is inside 7–9, and sent home at 15:00.
      cleanup();
      years.year = THIS_YEAR;
      const nineYear = await thursdayOf("7A");
      expect(nineYear).not.toContain("17:00");
      expect(nineYear).toContain("15:00");
    });

    it("leaves a nine-year läsår's 10B outside both, numbered or not", async () => {
      tenB();
      state.frameTimes = [FRAME_7_9];
      state.constraints = [RULE_7_9];

      // No numbering on the year: a row read before the column, NIOARIG.
      expect(await thursdayOf("10B")).toContain("17:00");

      cleanup();
      years.year = { ...THIS_YEAR, gradeNumbering: "NIOARIG" };
      expect(await thursdayOf("10B")).toContain("17:00");
    });

    /*
     * Next year planned before its activation, tioårig while this year is
     * not. The spans are built from the shown year's groups only, as the
     * gateway builds them (room-eligibility.ts gradeSpanOf): a pupil the
     * activation does not move keeps this year's 8B as home class, and that
     * class is no årskurs of next year's. Read with every group the school
     * has, 8B's 8 would come out of the tioårig translation as 7 and frame
     * Ma2 by a class it does not hold.
     */
    describe("next year, before its activation", () => {
      const NEXT_YEAR = {
        id: "y-2",
        name: "2028/29",
        isActive: false,
        predecessorId: "y-1",
        gradeNumbering: "TIOARIG",
      };
      const rostersMoving = (homeClasses: { studentId: string; studentGroupId: string }[]) => ({
        academicYearId: "y-2",
        basis: "PROJECTED",
        homeClasses,
        counts: { moved: homeClasses.length, graduates: 0, unplaced: 0 },
        membershipsOutOfDate: { missing: 0, stale: 0 },
      });

      beforeEach(() => {
        years.year = NEXT_YEAR;
        years.successor = NEXT_YEAR;
        state.groups = [
          ...GROUPS,
          // This year's 8B a year on: the NIOARIG 9 age band, numbered 10.
          { id: "g2-10b", academicYearId: "y-2", name: "10B", kind: "CLASS", gradeLevel: 10 },
          // Nils's maths group, carried at the rollover: no year of its own.
          { id: "g2-ma", academicYearId: "y-2", name: "Ma2", kind: "TEACHING_GROUP", gradeLevel: null },
        ];
        state.memberships = [{ studentId: "s-2", studentGroupId: "g2-ma" }];
        state.lessons = [
          { ...lesson("n1", "g2-10b", "t-per", "r-b03", 3, "08:00", "09:00"), academicYearId: "y-2" },
        ];
        state.frameTimes = [FRAME_7_9];
      });

      it("frames Ma2 by the 10B its pupil moves into, and never by this year's 8B", async () => {
        // 8B not yet linked to 10B: the activation moves nobody, so Nils's
        // home class is this year's 8B and Ma2 has no year to be framed by.
        years.rosters = rostersMoving([]);
        expect(await thursdayOf("Ma2")).toContain("17:00");

        cleanup();
        // Linked: the gateway projects Nils into 10B, the 9 a "7–9" frame binds.
        years.rosters = rostersMoving([{ studentId: "s-2", studentGroupId: "g2-10b" }]);
        const framedDay = await thursdayOf("Ma2");
        expect(framedDay).not.toContain("17:00");
        expect(framedDay).toContain("15:00");
      });
    });
  });

  it("refuses to answer a question about nobody, and clears back to it", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await searchFree(user);

    // Every hour of every day would read as a result. It is not one.
    expect(statusOf("gaps.freeTitle")).toHaveTextContent("gaps.freeNobody");
    expect(within(region("gaps.freeTitle")).queryByRole("table")).toBeNull();

    await check(user, "7A");
    await searchFree(user);
    expect(within(region("gaps.freeTitle")).getByRole("table")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "gaps.freeClear" }));
    expect(screen.getByRole("checkbox", { name: "7A" })).not.toBeChecked();
    expect(within(region("gaps.freeTitle")).queryByRole("table")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 2. Håltimmar
// ---------------------------------------------------------------------------

const reportHeadings = () =>
  within(region("gaps.idleTitle")).getAllByRole("heading", { level: 3 });

const reportNames = () => reportHeadings().map((heading) => heading.textContent);

const reportFor = (name: string) =>
  reportHeadings()
    .find((heading) => heading.textContent?.startsWith(name))
    ?.closest("article") as HTMLElement;

/**
 * Eleven reports: seven more teachers, each with the same Thursday hole, to
 * push the list past the ten it shows. Their group is not a class, so only the
 * teachers gain a report.
 */
const elevenReports = () => {
  state.lessons = [
    ...WEEK,
    ...Array.from({ length: 7 }, (_, index) => [
      lesson(`x${index}a`, "g-none", `t-x${index}`, "r-a12", 4, "09:00", "10:00"),
      lesson(`x${index}b`, "g-none", `t-x${index}`, "r-a12", 4, "11:30", "12:30"),
    ]).flat(),
  ];
  state.people = [
    ...PEOPLE,
    ...Array.from({ length: 7 }, (_, index) =>
      person(`t-x${index}`, "Vikarie", `${index}`, "TEACHER"),
    ),
  ];
};

describe("Gaps page — idle gaps", () => {
  it("ranks by the heaviest week and leaves out whoever has none", () => {
    render(<GapsPage />);

    // 8B is taught 08–09 and 09–10 back to back: two lessons and no hole
    // between them, so it is not in the list at all. 7A is, three times over.
    expect(reportNames()).toEqual([
      "7Agaps.kindGroup",
      "Karin Ekgaps.kindTeacher",
      "Ola Sundgaps.kindTeacher",
      "Per Nordgaps.kindTeacher",
    ]);
    expect(statusOf("gaps.idleTitle")).toHaveTextContent("gaps.idleCount(4)");
  });

  it("takes an administrator who teaches (Users.teaches) as a teacher with gaps of her own, and not one who does not", () => {
    state.lessons = [
      ...WEEK,
      lesson("m1", "g-none", "a-maja", "r-a12", 4, "09:00", "10:00"),
      lesson("m2", "g-none", "a-maja", "r-a12", 4, "11:30", "12:30"),
      lesson("r1", "g-none", "a-rolf", "r-a12", 4, "09:00", "10:00"),
      lesson("r2", "g-none", "a-rolf", "r-a12", 4, "11:30", "12:30"),
    ];
    state.people = [
      ...PEOPLE,
      person("a-maja", "Maja", "Mark", "SCHOOL_ADMIN", { teaches: true }),
      person("a-rolf", "Rolf", "Rektor", "SCHOOL_ADMIN"),
    ];
    render(<GapsPage />);
    expect(reportNames()).toContain("Maja Markgaps.kindTeacher");
    expect(reportNames().join(" ")).not.toContain("Rolf Rektor");
  });

  it("names each gap in words: day, clock time, how many pupils, and how long it feels", () => {
    render(<GapsPage />);

    const lines = within(reportFor("7A"))
      .getAllByRole("listitem")
      .map((item) => item.textContent);

    // Colour is never the only carrier. "lång" and "medellång" are words in the
    // line itself, which is what a screen reader reads out.
    //
    // The pupil counts are the difference between a row you can act on and a
    // row you cannot. Wednesday is the whole of 7A waiting; Thursday is Sara
    // alone, idle because the other half of her class is in Ma71 — the same
    // wall clock, two entirely different problems, and only the count tells
    // them apart.
    expect(lines).toEqual([
      "days.3 09:00–10:20 · gaps.durationHours(1|20) · gaps.idleStudents(2|2) · gaps.lengthLong",
      "days.3 11:20–13:00 · gaps.durationHours(1|40) · gaps.idleStudents(2|2) · gaps.idleLunch(gaps.durationMinutes(30)) · gaps.lengthMedium",
      "days.4 10:00–11:30 · gaps.durationHours(1|30) · gaps.idleStudents(1|2) · gaps.idleLunch(gaps.durationMinutes(30)) · gaps.lengthMedium",
    ]);

    // And the twin: a teacher is one person, not a roster, so no count is
    // printed for one — "1 av 1 lärare ledig" would be a sentence about
    // nothing.
    const perLine = within(reportFor("Per Nord")).getAllByRole("listitem")[0].textContent;
    expect(perLine).toContain("gaps.lengthShort");
    expect(perLine).not.toContain("gaps.idleStudents");
  });

  it("credits lunch instead of thresholding it", () => {
    // 9C's only hole is 11:00–11:30, which is lunch and nothing else, so it is
    // not a håltimme and 9C is absent. Switch lunch off and the same hole is
    // thirty idle minutes — the twin that gives the absence its meaning.
    render(<GapsPage />);
    expect(reportNames()).not.toContain("9Cgaps.kindGroup");

    cleanup();
    state.lunch = { ...LUNCH, lunchEnabled: false };
    render(<GapsPage />);

    expect(reportNames()).toContain("9Cgaps.kindGroup");
    expect(within(reportFor("9C")).getByRole("listitem")).toHaveTextContent(
      "days.3 11:00–11:30 · gaps.durationMinutes(30) · gaps.lengthShort",
    );
  });

  it("sums the heaviest week rather than the year, and names the longest hole", () => {
    render(<GapsPage />);

    // 80 + 70 + 60 idle minutes, of which the 80 is the worst single hole.
    expect(reportFor("7A")).toHaveTextContent(
      "gaps.idleSummary(gaps.durationHours(3|30)|gaps.durationHours(1|20))",
    );
  });

  it("reports classes and teachers, never a teaching group or a room", () => {
    render(<GapsPage />);

    // Ma71 has a 90-minute hole on Thursday and would rank if it were asked
    // about — but its pupils are already counted inside 7A, whose Thursday gap
    // exists at all only because Sara is enrolled in Ma71. Counting both would
    // rank a school's own duplicates above its worst days.
    expect(reportNames()).not.toContain("Ma71gaps.kindGroup");
    expect(reportNames().join()).not.toContain("A12");
    expect(reportFor("7A")).toHaveTextContent("days.4 10:00–11:30");
  });

  it("hides the tail behind one button rather than rendering ninety reports", async () => {
    const user = userEvent.setup();
    elevenReports();

    render(<GapsPage />);
    expect(reportNames()).toHaveLength(10);

    await user.click(screen.getByRole("button", { name: "gaps.idleShowAll(11)" }));
    expect(reportNames()).toHaveLength(11);
  });

  it("hands focus to the first uncovered report and says the list grew", async () => {
    const user = userEvent.setup();
    elevenReports();
    render(<GapsPage />);

    const button = screen.getByRole("button", { name: "gaps.idleShowAll(11)" });
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(statusOf("gaps.idleTitle")).toHaveTextContent("gaps.idleShowingSome(10)");

    await user.click(button);

    // The button's own click makes the condition that renders it false, so it
    // unmounts underneath the caret. With nowhere to send focus it lands on
    // <body> and a keyboard reader is returned to the top of the document —
    // three sections above the list they just expanded. And the count in the
    // live region is 11 both before and after, so a screen-reader user is told
    // nothing at all unless the second sentence changes.
    expect(document.activeElement).toBe(reportHeadings()[10]);
    expect(statusOf("gaps.idleTitle")).toHaveTextContent("gaps.idleShowingAll(11)");
  });

  it("labels an every-other-week hole as one, beside the weekly holes", () => {
    // 8B is taught Friday 08–09 and 11–12 every week, and 10–11 on odd weeks
    // only. So odd weeks have a one-hour hole 09–10, and even weeks have a
    // two-hour hole 09–11 that odd weeks do not: the same day, two different
    // schedules, and only one of them carries a parity.
    state.lessons = [
      ...WEEK,
      lesson("f1", "g-8b", "t-per", "r-b03", 5, "08:00", "09:00"),
      lesson("f2", "g-8b", "t-per", "r-b03", 5, "11:00", "12:00"),
    ];
    render(<GapsPage />);

    const lines = within(reportFor("8B"))
      .getAllByRole("listitem")
      .map((item) => item.textContent);

    expect(lines).toEqual([
      "days.5 09:00–10:00 · gaps.durationHoursOnly(1) · gaps.idleStudents(1|1) · timetable.recurrenceOdd · gaps.lengthMedium",
      "days.5 09:00–11:00 · gaps.durationHoursOnly(2) · gaps.idleStudents(1|1) · timetable.recurrenceEven · gaps.lengthLong",
    ]);

    // The twin that gives the label its meaning: 7A's Wednesday hole is the
    // same hole in every week, so it carries no parity and must not grow one.
    // Without this line "label every gap ODD_WEEKS" would pass the assertion
    // above.
    expect(within(reportFor("7A")).getAllByRole("listitem")[0].textContent).toBe(
      "days.3 09:00–10:20 · gaps.durationHours(1|20) · gaps.idleStudents(2|2) · gaps.lengthLong",
    );
  });

  it("filters to classes only", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await pick(user, "gaps.idleScope", "gaps.idleScopeGroups");

    expect(reportNames()).toEqual(["7Agaps.kindGroup"]);
    expect(statusOf("gaps.idleTitle")).toHaveTextContent("gaps.idleCount(1)");
  });

  describe("the pupils' ombyte and dusch", () => {
    /*
     * The wiring this section exists to protect: the page must load the timplan
     * and hand its minutes to the engine.
     *
     * Without them the report points at a hole the timetable editor will not let
     * a lesson into — the class is in the omklädningsrummet, the grid refuses
     * the drag (lib/conflicts.ts, pupilsOverlap), and the report says nothing
     * about why. 9C is the class the case is built on: lunch off, its only hole
     * is 11:00–11:30 between two of its own lessons.
     */
    const lunchOff = () => {
      state.lunch = { ...LUNCH, lunchEnabled: false };
    };

    it("stops reporting a hole the class spends showering", () => {
      lunchOff();
      render(<GapsPage />);

      // The baseline: no timplan minutes, and the hole is a håltimme.
      expect(reportNames()).toContain("9Cgaps.kindGroup");

      cleanup();
      // 30 minutes of dusch after the 10:30–11:00 lesson reaches 11:30, which
      // is when the next one starts.
      state.requirements = [requirement("g-9c", 0, 30)];
      render(<GapsPage />);

      expect(reportNames()).not.toContain("9Cgaps.kindGroup");
    });

    it("leaves the teacher of that same lesson exactly as idle as before", () => {
      // Per teaches both of 9C's lessons and is free the minute the first one
      // ends — he does not shower with the class. His 11:00–11:30 hole is real
      // and must survive a rule written about the pupils.
      lunchOff();
      state.requirements = [requirement("g-9c", 0, 30)];
      render(<GapsPage />);

      expect(
        within(reportFor("Per Nord"))
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toContain("days.3 11:00–11:30 · gaps.durationMinutes(30) · gaps.lengthShort");
    });

    it("still reports an ordinary hole the minutes do not reach", () => {
      // 7A's Wednesday morning: 08–09, then 10:20. Ten minutes of ombyte and
      // twenty of dusch shorten the hole from 80 minutes to 50 and leave it a
      // håltimme — the report gets shorter, not quieter. The label follows the
      // waiting time as it always does, so the row moves from lång to
      // medellång: the class really is waiting less.
      state.requirements = [requirement("g-7a", 10, 20)];
      render(<GapsPage />);

      expect(within(reportFor("7A")).getAllByRole("listitem")[0].textContent).toBe(
        "days.3 09:20–10:10 · gaps.durationMinutes(50) · gaps.idleStudents(2|2) · gaps.lengthMedium",
      );
    });

    it("says on the page that the extra time is counted, but only when it exists", () => {
      // A sentence about a rule no school has set is one more line to read past
      // on a page that already asks three questions. Once the rule exists the
      // report is quietly not reporting holes an admin can see on the grid, and
      // saying nothing about that reads as a missing row.
      render(<GapsPage />);
      expect(screen.queryByText("gaps.idlePupilTime")).toBeNull();

      cleanup();
      state.requirements = [requirement("g-7a", 10, 20)];
      render(<GapsPage />);
      expect(screen.getByText("gaps.idlePupilTime")).toBeTruthy();
    });

    it("does not read a timplan still in flight as a school with no extra time", () => {
      // `undefined` is the query in flight, and the page must pass it on as
      // that: an empty map would report 9C's hole for as long as the request
      // takes, and an admin who clicks it gets a refusal from the grid.
      lunchOff();
      state.requirements = undefined;
      render(<GapsPage />);

      // The rest of the report still stands — the page is not held back on the
      // timplan, it simply applies no minutes it has not been given.
      expect(reportHeadings().length).toBeGreaterThan(0);
      expect(screen.queryByText("gaps.idlePupilTime")).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Vem är ledig då?
// ---------------------------------------------------------------------------

const freeListOf = (heading: string) =>
  within(
    within(region("gaps.whoTitle"))
      .getByRole("heading", { name: heading })
      .closest("div") as HTMLElement,
  )
    .queryAllByRole("listitem")
    .map((item) => item.textContent);

/*
 * ONE WEEK AT A TIME. A läsår cut into periods has lessons that never share a week. Laid on top of each other, a lesson of one period fills a hole of another.
 */
describe("Gaps page — håltimmar of one week", () => {
  // A spring course on Wednesday morning, over the hole 7A and Karin Ek have the rest of the year.
  const SPRING: MasterLesson = { ...lesson("sp", "g-7a", "t-karin", "r-a12", 3, "09:00", "10:20"), startDate: "2027-01-11", endDate: "2027-06-11" };
  const first = (name: string) => within(reportFor(name)).getAllByRole("listitem")[0]!.textContent;

  afterEach(() => vi.useRealTimers());

  const figure = () => screen.getByTestId("generator-pupil-minutes").textContent;
  const inWeek = (day: Date) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(day);
  };
  const choose = (day: string) => fireEvent.change(screen.getByLabelText("gaps.week.label"), { target: { value: day } });

  it("does not let a lesson of another part of the year fill a håltimme", () => {
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
    render(<GapsPage />);
    expect(first("7A")).toContain("days.3 09:00–10:20");
    expect(first("Karin Ek")).toContain("days.3 09:00–10:20");
    // The week has lessons of odd or even weeks: the figure is their average, and the list keeps them apart.
    expect(figure()).toContain("gaps.week.generatorNoteParity(38)");
    expect(screen.getByText(/gaps\.week\.hint\(38\|yes\)/)).toBeInTheDocument();
    expect(statusOf("gaps.idleTitle")).toHaveTextContent("gaps.week.inAnswer(38)");
  });

  it("says nothing of odd and even weeks where the chosen week has no such lesson", () => {
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK.filter((entry) => (entry.recurrence ?? "ALL_WEEKS") === "ALL_WEEKS"), SPRING];
    render(<GapsPage />);
    expect(figure()).toContain("gaps.week.generatorNote(38)");
    expect(screen.getByText(/gaps\.week\.hint\(38\|no\)/)).toBeInTheDocument();
  });

  it("counts the lessons of the week that is chosen, and says which week", () => {
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
    render(<GapsPage />);
    const autumn = figure()!.split(" ")[0];
    choose("2027-01-20");
    expect(screen.getByText(/gaps\.week\.hint\(3\|/)).toBeInTheDocument();
    // The week is part of what is said of the list, and describes the field.
    expect(statusOf("gaps.idleTitle")).toHaveTextContent("gaps.week.inAnswer(3)");
    expect(screen.getByLabelText("gaps.week.label")).toHaveAccessibleDescription("gaps.week.number(3)");
    expect(boundsOf(screen.getByLabelText("gaps.week.label"))).toEqual(["2026-08-17", "2027-06-11"]);
    expect(screen.getByLabelText("gaps.week.label")).toHaveClass("h-11");
    // An emptied box is no other week: the field keeps its day.
    choose("");
    fireEvent.blur(screen.getByLabelText("gaps.week.label"));
    expect(screen.getByLabelText("gaps.week.label")).toHaveValue("2027-01-20");
    // The spring course is on: the hole after 7A's first lesson is gone, and the generator's figure with it.
    expect(first("7A")).not.toContain("09:00–10:20");
    expect(figure()!.split(" ")[0]).not.toBe(autumn);
  });

  it("judges each weekday on its own date, so a course that ends on a Tuesday is gone on the Wednesday", () => {
    inWeek(new Date(2027, 0, 11, 12));
    state.lessons = [...WEEK, { ...SPRING, startDate: "2026-08-17", endDate: "2027-01-12" }];
    render(<GapsPage />);
    expect(first("7A")).toContain("days.3 09:00–10:20");
  });

  it("starts at the first whole week of a year that does not hold today", () => {
    inWeek(new Date(2026, 6, 1, 12));
    state.lessons = [...WEEK, SPRING];
    render(<GapsPage />);
    expect(screen.getByLabelText("gaps.week.label")).toHaveValue("2026-08-17");
  });

  it("counts nothing of a day outside the year, keeps it in the field, and does not call that no håltimmar", async () => {
    const user = userEvent.setup();
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
    render(<GapsPage />);
    choose("2027-07-21");
    const field = screen.getByLabelText("gaps.week.label");
    expect(field).toHaveValue("2027-07-21");
    expect(field).toHaveAccessibleDescription("gaps.planning.outsideYear");
    // Seen at the list, and said by one live region alone: the field's.
    const saying = () => screen.getAllByRole("status").filter((status) => status.textContent?.includes("gaps.planning.outsideYear"));
    const seen = (title: string) => within(region(title)).getByText("gaps.planning.outsideYear");
    expect(statusOf("gaps.idleTitle")).toBeEmptyDOMElement();
    expect(seen("gaps.idleTitle")).toBeInTheDocument();
    expect(within(region("gaps.idleTitle")).queryByRole("article")).toBeNull();
    expect(screen.getByTestId("generator-pupil-minutes")).not.toBeVisible();
    expect(screen.queryByText(/gaps\.week\.hint/)).toBeNull();
    // No week to number: the boxes say the chosen one.
    expect(screen.getAllByRole("checkbox", { name: "gaps.week.onlyChosen" })).toHaveLength(2);

    // The searches of the whole year still answer; those asked of this week do not.
    const who = () => within(region("gaps.whoTitle"));
    await user.click(who().getByRole("button", { name: "gaps.whoSearch" }));
    expect(statusOf("gaps.whoTitle")).toHaveTextContent("gaps.whoCount");
    await user.click(who().getByRole("checkbox", { name: /gaps\.week\.only/ }));
    await user.click(who().getByRole("button", { name: "gaps.whoSearch" }));
    expect(statusOf("gaps.whoTitle")).toBeEmptyDOMElement();
    expect(seen("gaps.whoTitle")).toBeInTheDocument();
    expect(who().queryByText("Karin Ek")).toBeNull();
    // No week, so no parity of it to show.
    expect(who().queryByText(/gaps\.week\.parity/)).toBeNull();

    const free = () => within(region("gaps.freeTitle"));
    await user.click(free().getByRole("checkbox", { name: "Karin Ek" }));
    await user.click(free().getByRole("checkbox", { name: /gaps\.week\.only/ }));
    await user.click(free().getByRole("button", { name: "gaps.freeSearch" }));
    expect(statusOf("gaps.freeTitle")).toBeEmptyDOMElement();
    expect(seen("gaps.freeTitle")).toBeInTheDocument();
    expect(free().queryByRole("table")).toBeNull();
    expect(saying()).toHaveLength(1);
  });

  it("shows the chosen week's parity in the weeks field, which is then no choice", async () => {
    const user = userEvent.setup();
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
    render(<GapsPage />);
    const who = () => within(region("gaps.whoTitle"));
    const weeks = () => who().getByRole("combobox", { name: "gaps.whoWeeks" });
    await pick(user, "gaps.whoWeeks", "timetable.recurrenceOdd");
    const box = who().getByRole("checkbox", { name: "gaps.week.only(38)" });
    await user.click(box);
    // Week 38 is even.
    expect(weeks()).toBeDisabled();
    expect(weeks()).toHaveTextContent("timetable.recurrenceEven");
    expect(box).toHaveAccessibleDescription("gaps.week.parityEven(38)");
    choose("2026-09-23");
    expect(weeks()).toHaveTextContent("timetable.recurrenceOdd");
    expect(who().getByText("gaps.week.parityOdd(39)")).toBeInTheDocument();
    // The box off again: the choice made before is back.
    choose("2026-09-16");
    await user.click(who().getByRole("checkbox", { name: "gaps.week.only(38)" }));
    expect(weeks()).toBeEnabled();
    expect(weeks()).toHaveTextContent("timetable.recurrenceOdd");
    expect(who().queryByText(/gaps\.week\.parity/)).toBeNull();
  });

  it("starts at the other year's own week when the year is changed", () => {
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
    const view = render(<GapsPage />);
    choose("2027-01-20");
    years.year = { ...THIS_YEAR, id: "y-2", startDate: "2027-08-16", endDate: "2028-06-09" };
    view.rerender(<GapsPage />);
    expect(screen.getByLabelText("gaps.week.label")).toHaveValue("2027-08-16");
    // And back: the day picked before the change is not kept for later.
    years.year = THIS_YEAR;
    view.rerender(<GapsPage />);
    expect(screen.getByLabelText("gaps.week.label")).toHaveValue("2026-09-16");
  });

  it("draws no choice where no lesson has a date", () => {
    render(<GapsPage />);
    expect(screen.queryByLabelText("gaps.week.label")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /gaps\.week\.only/ })).toBeNull();
    expect(figure()).not.toContain("gaps.week");
  });

  it("asks who is free of the whole year, and of the chosen week when the box is ticked", async () => {
    const user = userEvent.setup();
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
    render(<GapsPage />);
    const who = () => within(region("gaps.whoTitle"));
    // Wednesday 09:00-10:00, where only the spring course has 7A and Karin.
    fireEvent.change(who().getByLabelText("gaps.whoStart"), { target: { value: "09:15" } });
    fireEvent.change(who().getByLabelText("gaps.whoEnd"), { target: { value: "09:45" } });
    await user.click(who().getByRole("button", { name: "gaps.whoSearch" }));
    expect(who().queryByText("Karin Ek")).toBeNull();
    expect(statusOf("gaps.whoTitle")).not.toHaveTextContent("gaps.week.inAnswer");

    await user.click(who().getByRole("checkbox", { name: "gaps.week.only(38)" }));
    await user.click(who().getByRole("button", { name: "gaps.whoSearch" }));
    expect(who().getByText("Karin Ek")).toBeInTheDocument();
    expect(statusOf("gaps.whoTitle")).toHaveTextContent("gaps.week.inAnswer(38)");
  });

  it("looks for free time in the whole year, and in the chosen week when the box is ticked", async () => {
    const user = userEvent.setup();
    inWeek(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
    render(<GapsPage />);
    const free = () => within(region("gaps.freeTitle"));
    await user.click(free().getByRole("checkbox", { name: "Karin Ek" }));
    const wednesday = () =>
      within(free().getByRole("table"))
        .getAllByRole("row")
        .map((row) => row.textContent ?? "")
        .filter((text) => text.startsWith("days.3"))
        .join(" ");
    await user.click(free().getByRole("button", { name: "gaps.freeSearch" }));
    expect(wednesday()).not.toContain("09:00");

    await user.click(free().getByRole("checkbox", { name: "gaps.week.only(38)" }));
    await user.click(free().getByRole("button", { name: "gaps.freeSearch" }));
    expect(wednesday()).toContain("09:00");
    expect(statusOf("gaps.freeTitle")).toHaveTextContent("gaps.week.inAnswer(38)");
  });
});

/*
 * RÖDA på 98269d9f8: "Bara vecka 38" tar hänsyn till datumen men inte till udda och jämna veckor. Vecka 38 är jämn.
 */
describe("Gaps page — one week is odd or even (g906)", () => {
  const SPRING: MasterLesson = { ...lesson("sp", "g-9c", "t-ola", "r-a12", 5, "14:00", "15:00"), startDate: "2027-01-11", endDate: "2027-06-11" };
  const EVEN_MON = lesson("ev", "g-7a", "t-karin", "r-a12", 1, "10:00", "11:00", "EVEN_WEEKS");
  const ODD_TUE = lesson("od", "g-7a", "t-karin", "r-a12", 2, "10:00", "11:00", "ODD_WEEKS");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 16, 12));
    state.lessons = [SPRING, EVEN_MON, ODD_TUE];
  });
  afterEach(() => vi.useRealTimers());

  it("offers no free window that the chosen week has a lesson in", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);
    await check(user, "Karin Ek");
    await user.click(within(region("gaps.freeTitle")).getByRole("checkbox", { name: /gaps\.week\.only/ }));
    await searchFree(user);
    const monday = within(region("gaps.freeTitle"))
      .getAllByRole("row")
      .map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))
      .filter((cells) => cells[0] === "days.1")
      .map((cells) => cells[1]);
    expect(monday).toEqual(["08:00–10:00", "11:00–17:00"]);
  });

  const ask = async (day: number, weeks: string | null) => {
    const user = userEvent.setup();
    render(<GapsPage />);
    await pick(user, "gaps.whoDay", `days.${day}`);
    if (weeks) await pick(user, "gaps.whoWeeks", weeks);
    setTime("gaps.whoStart", "10:00");
    setTime("gaps.whoEnd", "11:00");
    await user.click(within(region("gaps.whoTitle")).getByRole("checkbox", { name: /gaps\.week\.only/ }));
    await searchWho(user);
    return within(region("gaps.whoTitle")).queryByText("Karin Ek");
  };

  it("names the teacher whose lesson goes the other week", async () => {
    expect(await ask(2, null)).not.toBeNull();
  });

  it("does not name the teacher who has a lesson that week, whatever the weeks select says", async () => {
    expect(await ask(1, "timetable.recurrenceOdd")).toBeNull();
  });
});

/*
 * RÖDA på 767fddb6e: första inläsningen räknar hela året som "vecka 0", och en veckas lediga tider märks "Varje vecka".
 */
describe("Gaps page — what the first read and a one-week answer say (g906, second round)", () => {
  const SPRING: MasterLesson = { ...lesson("sp", "g-7a", "t-karin", "r-a12", 3, "09:00", "10:20"), startDate: "2027-01-11", endDate: "2027-06-11" };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 16, 12));
  });
  afterEach(() => vi.useRealTimers());

  it("shows no count and no week number before those of the chosen week", () => {
    state.lessons = undefined;
    state.isLoading = true;
    const view = render(<GapsPage />);
    state.lessons = [...WEEK, SPRING];
    state.isLoading = false;
    const said: string[] = [];
    const watch = new MutationObserver(() => {});
    watch.observe(document.body, { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
    view.rerender(<GapsPage />);
    for (const record of watch.takeRecords()) {
      if (record.oldValue) said.push(record.oldValue);
      record.removedNodes.forEach((node) => said.push(node.textContent ?? ""));
    }
    watch.disconnect();
    said.push(document.body.textContent ?? "");
    expect(said.join(" ")).not.toContain("gaps.week.inAnswer(0)");
  });

  it("does not mark a time of one week's answer as free every week", async () => {
    // Karin teaches Monday at ten every odd week: week 38 is even, and Monday is free that week alone.
    state.lessons = [SPRING, lesson("od", "g-7a", "t-karin", "r-a12", 1, "10:00", "11:00", "ODD_WEEKS")];
    const user = userEvent.setup();
    render(<GapsPage />);
    await check(user, "Karin Ek");
    await user.click(within(region("gaps.freeTitle")).getByRole("checkbox", { name: /gaps\.week\.only/ }));
    await searchFree(user);
    expect(within(region("gaps.freeTitle")).getByRole("table")).not.toHaveTextContent("timetable.recurrenceAll");
  });
});

/*
 * O-LÅG-1 (g906, second round): of one week, a weekday outside the läsår is no free day.
 */
describe("Gaps page — one week at the läsår's edge (g906)", () => {
  // Spring only, so that the year has dated lessons and week 34 none of them.
  const SPRING: MasterLesson = { ...lesson("sp", "g-7a", "t-karin", "r-a12", 3, "09:00", "10:20"), startDate: "2027-01-11", endDate: "2027-06-11" };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 7, 20, 12));
    state.lessons = [...WEEK, SPRING];
  });
  afterEach(() => vi.useRealTimers());

  const freeDays = () => new Set(rowsOf("gaps.freeTitle").map((row) => row.slice(0, 6)));
  const box = (title: string) => within(region(title)).getByRole("checkbox", { name: /gaps\.week\.only/ });

  it("offers no free time on a day before the läsår starts, and lists nobody as free then", async () => {
    // A Wednesday: Monday and Tuesday of week 34 are no days of the year.
    years.year = { ...THIS_YEAR, startDate: "2026-08-19" };
    const user = userEvent.setup();
    render(<GapsPage />);
    await check(user, "Karin Ek");
    await searchFree(user);
    expect([...freeDays()].sort()).toEqual(["days.1", "days.2", "days.3", "days.4", "days.5"]);
    await user.click(box("gaps.freeTitle"));
    await searchFree(user);
    expect([...freeDays()].sort()).toEqual(["days.3", "days.4", "days.5"]);

    await pick(user, "gaps.whoDay", "days.2");
    await user.click(box("gaps.whoTitle"));
    await searchWho(user);
    expect(statusOf("gaps.whoTitle")).toHaveTextContent("gaps.week.dayOutside(days.2|34)");
    expect(within(region("gaps.whoTitle")).queryByRole("heading", { name: /gaps\.whoTeachers/ })).toBeNull();
    // A day of the year in the same week is asked as usual.
    await pick(user, "gaps.whoDay", "days.3");
    await searchWho(user);
    expect(statusOf("gaps.whoTitle")).toHaveTextContent("gaps.whoCount");
    // And the whole year names them on the Tuesday.
    await user.click(box("gaps.whoTitle"));
    await pick(user, "gaps.whoDay", "days.2");
    await searchWho(user);
    expect(statusOf("gaps.whoTitle")).toHaveTextContent("gaps.whoCount");
  });

  it("does not call a week with no weekday in the läsår a week with no free time", async () => {
    // The year starts on a Saturday, and that Saturday is the day chosen.
    years.year = { ...THIS_YEAR, startDate: "2026-08-15" };
    const user = userEvent.setup();
    render(<GapsPage />);
    fireEvent.change(screen.getByLabelText("gaps.week.label"), { target: { value: "2026-08-15" } });
    await check(user, "Karin Ek");
    await user.click(box("gaps.freeTitle"));
    await searchFree(user);
    expect(statusOf("gaps.freeTitle")).toHaveTextContent("gaps.week.noDays(33)");
    expect(within(region("gaps.freeTitle")).queryByRole("table")).toBeNull();
  });

  it("asks no week once no lesson has a date, though the box was ticked while one had", async () => {
    const user = userEvent.setup();
    const view = render(<GapsPage />);
    await user.click(box("gaps.freeTitle"));
    await user.click(box("gaps.whoTitle"));
    // As at a change to a year without dated lessons: the boxes are gone, and what they held is not asked.
    state.lessons = WEEK;
    view.rerender(<GapsPage />);
    await check(user, "Karin Ek");
    await searchFree(user);
    expect(within(region("gaps.freeTitle")).getByRole("table")).not.toHaveTextContent("gaps.week.only");
    // The weeks asked about are the ones chosen: 8B's Friday lesson runs odd weeks only.
    await pick(user, "gaps.whoDay", "days.5");
    await pick(user, "gaps.whoWeeks", "timetable.recurrenceEven");
    await searchWho(user);
    expect(freeListOf("gaps.whoGroups(4)")).toContain("8B");
    expect(statusOf("gaps.whoTitle")).not.toHaveTextContent("gaps.week");
  });
});

describe("Gaps page — who is free then", () => {
  it("answers with the ones who are free and without the ones who are not", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    setTime("gaps.whoStart", "09:00");
    setTime("gaps.whoEnd", "10:00");
    await searchWho(user);

    // 8B is in a lesson for exactly that hour; 7A has its håltimme then. B03
    // holds the 8B lesson, A12 is empty between 7A's two.
    expect(freeListOf("gaps.whoGroups(3)")).toEqual(["7A", "9C", "Ma71"]);
    expect(freeListOf("gaps.whoTeachers(2)")).toEqual(["Karin Ek", "Ola Sund"]);
    expect(freeListOf("gaps.whoRooms(1)")).toEqual(["A12"]);
    expect(statusOf("gaps.whoTitle")).toHaveTextContent(
      "gaps.whoCount(3|2|1|days.3|09:00|10:00)",
    );
  });

  it("never offers a teacher who has left the school", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    setTime("gaps.whoStart", "09:00");
    setTime("gaps.whoEnd", "10:00");
    await searchWho(user);

    // Ada teaches nothing at all, so she is free by every measure the engine
    // has — being deactivated is the only reason she must not be offered.
    expect(freeListOf("gaps.whoTeachers(2)")).toContain("Karin Ek");
    expect(freeListOf("gaps.whoTeachers(2)")).not.toContain("Ada Lind");
  });

  it("reads the week parity the question is asked about", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await pick(user, "gaps.whoDay", "days.5");
    await searchWho(user);
    expect(freeListOf("gaps.whoGroups(3)")).not.toContain("8B");

    // The same slot on even weeks: 8B's Friday lesson runs odd weeks only.
    await pick(user, "gaps.whoWeeks", "timetable.recurrenceEven");
    await searchWho(user);
    expect(freeListOf("gaps.whoGroups(4)")).toContain("8B");
  });

  it("counts an elective booked on one pupil as busying that pupil's class", async () => {
    const user = userEvent.setup();
    // Sara's home class is 7A. This lesson names no class of its own, only her
    // — the shape an elective takes when it is enrolled pupil by pupil rather
    // than as a teaching group. 7A is nonetheless in it, because she is.
    state.lessons = [
      ...WEEK,
      { ...lesson("l11", "g-none", "t-ola", "r-a12", 2, "09:00", "10:00"), studentIds: ["s-1"] },
    ];
    render(<GapsPage />);

    await pick(user, "gaps.whoDay", "days.2");
    setTime("gaps.whoStart", "09:00");
    setTime("gaps.whoEnd", "10:00");
    await searchWho(user);
    expect(freeListOf("gaps.whoGroups(3)")).not.toContain("7A");

    // The hour after, nothing holds her, and 7A is offered again — which is
    // how we know the absence above is the booking and not a broken query.
    setTime("gaps.whoStart", "10:00");
    setTime("gaps.whoEnd", "11:00");
    await searchWho(user);
    expect(freeListOf("gaps.whoGroups(4)")).toContain("7A");
  });

  it("refuses a backwards interval instead of answering it with everybody", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    setTime("gaps.whoEnd", "09:00");
    await searchWho(user);

    // A backwards interval overlaps nothing, so the engine would call every
    // class, teacher and room free — an answer shaped exactly like a result.
    expect(statusOf("gaps.whoTitle")).toHaveTextContent("gaps.whoInvalid");
    expect(within(region("gaps.whoTitle")).queryByRole("listitem")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Shape of the page itself
// ---------------------------------------------------------------------------

describe("Gaps page — structure and operation", () => {
  /**
   * The one thing the key-echo mock above cannot see.
   *
   * Every other assertion in this file reads `gaps.whoCount(3|2|1|…)` and never
   * parses the message body, so a count interpolated bare into a plural
   * sentence — "1 salar är lediga", "1 valda" — is invisible here and shows up
   * only in a live region a screen reader reads out loud. next-intl is
   * un-mocked for this one test and the real sv.json is formatted.
   */
  it("counts in Swedish, at one as well as at three", async () => {
    const { createTranslator } =
      await vi.importActual<typeof import("next-intl")>("next-intl");
    const sv = createTranslator({
      locale: "sv",
      messages: svMessages,
      namespace: "gaps",
    });
    const at = (count: number) =>
      sv("whoCount", {
        groups: count,
        teachers: count,
        rooms: count,
        day: "Onsdag",
        start: "09:00",
        end: "10:00",
      });

    expect(at(1)).toBe("1 klass, 1 lärare och 1 sal är lediga Onsdag 09:00–10:00");
    expect(at(3)).toBe("3 klasser, 3 lärare och 3 salar är lediga Onsdag 09:00–10:00");
    expect(sv("freeSelected", { count: 1 })).toBe("1 vald");
    expect(sv("freeSelected", { count: 3 })).toBe("3 valda");
  });

  it("says there is nothing to search when no schedule has been laid", () => {
    state.lessons = [];
    render(<GapsPage />);

    expect(screen.getByText("gaps.empty")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "gaps.freeTitle" })).toBeNull();
  });

  /*
   * The state ladder above the empty state. With no year the lessons query is
   * never asked, so it reads as loaded and empty — and the page used to tell a
   * school whose years had not arrived yet, or that had none active, that no
   * schedule was laid.
   */
  it("waits for the years rather than calling the week empty", () => {
    years.isLoading = true;
    years.year = null;
    years.active = null;
    state.lessons = [];
    const { container } = render(<GapsPage />);

    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText("gaps.empty")).toBeNull();
    expect(screen.queryByText("gaps.noYearTitle")).toBeNull();
  });

  it("sends a school with no active year to the Läsår page", () => {
    years.year = null;
    years.active = null;
    state.lessons = [];
    render(<GapsPage />);

    expect(screen.getByRole("heading", { level: 2, name: "gaps.noYearTitle" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "gaps.noYearAction" }).getAttribute("href")).toBe(
      "/admin/years",
    );
    expect(screen.queryByText("gaps.empty")).toBeNull();
  });

  it("answers nothing when next year's class lists did not come", () => {
    // Its håltimmar would otherwise be counted on this year's classes.
    years.rostersFailed = true;
    render(<GapsPage />);

    expect(screen.getByText("gaps.loadFailed")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "gaps.idleTitle" })).toBeNull();
  });

  it("answers nothing when the week was never read", () => {
    state.lessons = undefined;
    state.lessonsFailed = true;
    render(<GapsPage />);

    expect(screen.getByRole("heading", { level: 2, name: "gaps.loadFailed" })).toBeTruthy();
    expect(screen.queryByText("gaps.empty")).toBeNull();
    expect(screen.queryByRole("region", { name: "gaps.freeTitle" })).toBeNull();
  });

  it("keeps answering from the week it has read when a refetch fails, and says so above it", () => {
    // Every query here is invalidated by edits elsewhere; a background read
    // that fails must not take away a page that has the whole school in hand.
    state.lessonsFailed = true;
    render(<GapsPage />);

    const notice = screen.getByRole("alert");
    expect(within(notice).getByText("gaps.loadFailed")).toBeTruthy();
    expect(within(notice).getByText("common.refetchFailedHint")).toBeTruthy();
    expect(screen.getByRole("region", { name: "gaps.freeTitle" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: "gaps.loadFailed" })).toBeNull();
  });

  it("labels every control with a label, not a placeholder", () => {
    render(<GapsPage />);

    for (const label of [
      "gaps.freeLength",
      "gaps.idleMinimum",
      "gaps.idleScope",
      "gaps.whoDay",
      "gaps.whoStart",
      "gaps.whoEnd",
      "gaps.whoWeeks",
    ]) {
      expect(screen.getByLabelText(label), label).toBeTruthy();
    }
    // The three pickers are named by their <legend>, which is what makes a
    // screen reader say "Klasser och grupper, group" before reading the boxes.
    expect(screen.getByRole("group", { name: "gaps.freeGroups" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Karin Ek" })).toBeTruthy();
  });

  it("is operable from the keyboard alone", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    const box = screen.getByRole("checkbox", { name: "7A" });
    box.focus();
    await user.keyboard(" ");
    expect(box).toBeChecked();

    const search = within(region("gaps.freeTitle")).getByRole("button", {
      name: "gaps.freeSearch",
    });
    search.focus();
    await user.keyboard("{Enter}");

    expect(onDay("gaps.freeTitle", 3)).toContain(
      "days.3 | 09:00–10:20 | gaps.durationHours(1|20) | timetable.recurrenceAll",
    );
  });

  it("writes its column headers in the token that clears AAA", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);

    await check(user, "7A");
    await searchFree(user);

    // TableHead's own base class is text-muted-foreground — 4.83:1 light and
    // 6.54:1 dark, AA and short of the 7:1 this page holds to. The page passes
    // text-foreground (18.69 / 16.36) and tailwind-merge drops the muted one.
    const headers = within(region("gaps.freeTitle")).getAllByRole("columnheader");
    expect(headers).toHaveLength(4);
    for (const header of headers) {
      expect(header.className, header.textContent ?? "").toContain("text-foreground");
      expect(header.className, header.textContent ?? "").not.toContain(
        "text-muted-foreground",
      );
    }
  });

  it("gives every boxed control an edge, and every focus ring a page-coloured offset", () => {
    const { container } = render(<GapsPage />);

    // A select trigger, a time field and an outline button are boxes. The
    // shared field edge, border-input-strong, measures 3.49 / 3.80 against the
    // page, and the outline button's hairline border-input 1.27 / 1.40 — under
    // SC 1.4.11's 3:1 — so this page draws its own on all three at 4.83 / 6.54.
    for (const name of ["gaps.whoStart", "gaps.whoEnd"]) {
      expect(screen.getByLabelText(name).className, name).toContain(
        "border-muted-foreground",
      );
    }
    for (const name of ["gaps.freeLength", "gaps.idleScope", "gaps.whoDay"]) {
      expect(screen.getByRole("combobox", { name }).className, name).toContain(
        "border-muted-foreground",
      );
    }
    expect(screen.getByRole("button", { name: "gaps.freeClear" }).className).toContain(
      "border-muted-foreground",
    );

    // The filled submit button is the exception, and must stay one: its own
    // fill is 6.18 / 5.12 against the page, so the shape reads without a
    // border, and adding one would only make the AA button look AAA.
    const submit = screen.getByRole("button", { name: "gaps.freeSearch" });
    expect(submit.className).toContain("bg-primary");
    expect(submit.className).not.toContain("border-muted-foreground");

    // Every ring offset resolves to the page colour. Tailwind's default is a
    // hard-coded #fff, which in dark mode is a white halo on a near-black page.
    const ringed = Array.from(
      container.querySelectorAll<HTMLElement>('[class*="ring-offset-2"]'),
    );
    expect(ringed.length).toBeGreaterThan(5);
    for (const element of ringed) {
      expect(element.className, element.outerHTML.slice(0, 120)).toContain(
        "ring-offset-background",
      );
    }
  });

  it("gives every control a 44px target", () => {
    // jsdom computes no layout; the Tailwind token that resolves to 2.75rem is
    // what can be asserted. For a checkbox the target is the row it sits in —
    // the whole label toggles — so that is what carries the token.
    const { container } = render(<GapsPage />);

    const controls = Array.from(
      container.querySelectorAll<HTMLElement>("button, input"),
    ).filter((element) => element.getAttribute("aria-hidden") !== "true");

    expect(controls.length).toBeGreaterThan(5);
    for (const control of controls) {
      const target =
        control instanceof HTMLInputElement && control.type === "checkbox"
          ? control.closest("label")
          : control;
      expect(target?.className, control.outerHTML.slice(0, 120)).toMatch(
        /(^|\s)(min-)?h-11(\s|$)/,
      );
    }
  });

  describe("while the roster is still loading", () => {
    it("falls back to the whole-group reading instead of reporting nobody idle", async () => {
      // An empty array is a complete roster that holds nobody, and the library
      // reads it as one — it switches to the per-pupil count and finds no
      // pupils, so every class reports no håltimmar. `undefined` means "no
      // roster known", which is the coarser but safe answer.
      state.memberships = undefined;

      render(<GapsPage />);

      // The section still reports its gaps — it simply cannot say how many
      // pupils sit through them.
      expect(reportHeadings().length).toBeGreaterThan(0);
      expect(screen.queryByText(/idleStudents/)).toBeNull();
    });
  });
});

/*
 * Elevernas håltimmar: the number the generator is held to, under the list.
 *
 * The week above with its lunch (11:00–12:30, 30 minutes): Sara and Elin of 7A
 * wait 80 minutes on Wednesday morning and 70 after lunch, 300 between them;
 * Sara, in Ma71, waits 60 more on Thursday once lunch is taken off. Nils has
 * no hole and 9C no roster. 360 pupil-minutes over three pupils: 120 each.
 */
describe("the generator's number", () => {
  it("states the pupils' håltimmar the generator counts, and that Generera does not hold to them yet", () => {
    render(<GapsPage />);

    expect(screen.getByTestId("generator-pupil-minutes").textContent).toBe(
      "gaps.generatorFigure(360|120) gaps.generatorFigureOff",
    );
  });

  it("counts nothing with a parked lesson: it is on the tray, not on the schedule", async () => {
    // In the middle of 7A's and Karin's hole on Wednesday, and one with a date on a Saturday morning.
    state.lessons = [
      ...WEEK,
      { ...lesson("p1", "g-7a", "t-karin", "r-a12", 3, "09:00", "10:20"), isParked: true },
      { ...lesson("p2", "g-7a", "t-karin", "r-a12", 6, "07:00", "08:00"), isParked: true, startDate: "2026-08-17" },
    ];
    const user = userEvent.setup();
    render(<GapsPage />);

    expect(screen.getByTestId("generator-pupil-minutes").textContent).toBe("gaps.generatorFigure(360|120) gaps.generatorFigureOff");
    expect(reportNames()).toHaveLength(4);
    // No lesson on the schedule has a date, so there is no week to choose.
    expect(screen.queryByLabelText("gaps.week.label")).not.toBeInTheDocument();
    await check(user, "7A");
    await searchFree(user);
    expect(onDay("gaps.freeTitle", 3)[0]).toBe("days.3 | 09:00–10:20 | gaps.durationHours(1|20) | timetable.recurrenceAll");
    expect(onDay("gaps.freeTitle", 6)).toEqual([]);
  });

  it("says Generera holds to them once the school's Skolregler turn it on", () => {
    state.lunch = { ...LUNCH, generatorKeepsPupilGapsDown: true };
    render(<GapsPage />);

    expect(screen.getByTestId("generator-pupil-minutes").textContent).toBe(
      "gaps.generatorFigure(360|120) gaps.generatorFigureOn",
    );
  });

  it("counts a hole under the list's minimum but over the generator's", () => {
    // Nils's 8B gets 10:30–11:00 on Wednesday: a 30-minute hole at 10:00.
    state.lessons = [...WEEK, lesson("l11", "g-8b", "t-ola", "r-a12", 3, "10:30", "11:00")];
    render(<GapsPage />);

    expect(screen.getByTestId("generator-pupil-minutes").textContent).toBe(
      "gaps.generatorFigure(390|130) gaps.generatorFigureOff",
    );
  });

  it("keeps the generator's minimum when the list is asked for longer holes", async () => {
    // The list at an hour: Nils's half-hour drops out of it, and not out of
    // the number the generator is held to.
    state.lessons = [...WEEK, lesson("l11", "g-8b", "t-ola", "r-a12", 3, "10:30", "11:00")];
    const user = userEvent.setup();
    render(<GapsPage />);

    await user.click(screen.getByRole("combobox", { name: "gaps.idleMinimum" }));
    await user.click(screen.getByRole("option", { name: "gaps.durationHoursOnly(1)" }));

    expect(screen.getByTestId("generator-pupil-minutes").textContent).toBe(
      "gaps.generatorFigure(390|130) gaps.generatorFigureOff",
    );
  });

  it("reads in Swedish as a sentence with its numbers", async () => {
    const { createTranslator } = await vi.importActual<typeof import("next-intl")>("next-intl");
    const sv = createTranslator({ locale: "sv", messages: svMessages, namespace: "gaps" });

    expect(sv("generatorFigure", { minutes: 12400, perPupil: 41.3 })).toMatch(
      /^Generatorns siffra: 12\s400 elevminuter håltid på en vanlig vecka, 41,3 minuter per elev\./,
    );
  });
});

describe("Gaps page — the chosen week, what the first tests leave open (g906)", () => {
  const SPRING: MasterLesson = { ...lesson("sp", "g-7a", "t-karin", "r-a12", 3, "09:00", "10:20"), startDate: "2027-01-11", endDate: "2027-06-11" };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 16, 12));
    state.lessons = [...WEEK, SPRING];
  });
  afterEach(() => vi.useRealTimers());
  const choose = (day: string) => fireEvent.change(screen.getByLabelText("gaps.week.label"), { target: { value: day } });

  it("keeps answering the whole-year search for free time outside the year, with no week on the answer", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);
    choose("2027-07-21");
    await check(user, "Karin Ek");
    await searchFree(user);
    expect(statusOf("gaps.freeTitle")).toHaveTextContent("gaps.freeCount");
    expect(statusOf("gaps.freeTitle")).not.toHaveTextContent("gaps.week.inAnswer");
  });

  it("goes back to the ten heaviest when another week is chosen", async () => {
    elevenReports();
    state.lessons = [...(state.lessons as MasterLesson[]), { ...SPRING, studentGroupId: "g-9c" }];
    const user = userEvent.setup();
    render(<GapsPage />);
    await user.click(screen.getByRole("button", { name: /gaps\.idleShowAll/ }));
    choose("2026-09-23");
    expect(screen.getByRole("button", { name: /gaps\.idleShowAll/ })).toBeInTheDocument();
  });

  it("counts the generator's figure on the chosen week also when the list asks for longer holes", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);
    const figure = () => screen.getByTestId("generator-pupil-minutes").textContent;
    // Week 38: the spring course is not on, so the week's figure is not the whole year's.
    const week = figure();
    await pick(user, "gaps.idleMinimum", "gaps.durationHoursOnly(1)");
    expect(figure()).toBe(week);
  });

  it.each([
    ["only a first day", { startDate: "2027-01-11", endDate: null }],
    ["only a last day", { startDate: null, endDate: "2027-01-08" }],
  ])("draws the choice for a lesson with %s", (_, dates) => {
    state.lessons = [...WEEK, { ...SPRING, ...dates }];
    render(<GapsPage />);
    expect(screen.getByLabelText("gaps.week.label")).toBeInTheDocument();
  });

  it("starts the list over when the week is chosen at the planning time", async () => {
    elevenReports();
    state.lessons = [...(state.lessons as MasterLesson[]), { ...SPRING, studentGroupId: "g-9c" }];
    const user = userEvent.setup();
    render(<GapsPage />);
    await user.click(screen.getByRole("button", { name: /gaps\.idleShowAll/ }));
    await user.click(screen.getByRole("button", { name: "gaps.planning.show" }));
    const drawn = await screen.findByTestId("planning-time");
    // Another week of the year, chosen there and not in the page's own field.
    sends.day = "2026-09-23";
    try {
      await user.click(drawn);
    } finally {
      sends.day = "2027-07-21";
    }
    expect(screen.getByLabelText("gaps.week.label")).toHaveValue("2026-09-23");
    expect(screen.getByRole("button", { name: /gaps\.idleShowAll/ })).toBeInTheDocument();
  });

  it("leaves the list as it stands when no lesson has a date and the planning time chooses a day", async () => {
    elevenReports();
    const user = userEvent.setup();
    render(<GapsPage />);
    await user.click(screen.getByRole("button", { name: "gaps.idleShowAll(11)" }));
    await user.click(screen.getByRole("button", { name: "gaps.planning.show" }));
    await user.click(await screen.findByTestId("planning-time"));
    expect(reportNames()).toHaveLength(11);
  });

  it("gives the planning time the same day, and takes the day it sends back", async () => {
    const user = userEvent.setup();
    render(<GapsPage />);
    choose("2027-01-20");
    await user.click(screen.getByRole("button", { name: "gaps.planning.show" }));
    const drawn = await screen.findByTestId("planning-time");
    expect(drawn.getAttribute("data-day")).toBe("2027-01-20");
    await user.click(drawn);
    expect(screen.getByLabelText("gaps.week.label")).toHaveValue("2027-07-21");
    expect(screen.getByLabelText("gaps.week.label")).toHaveAccessibleDescription("gaps.planning.outsideYear");
    expect(drawn).toHaveAttribute("data-shared", "true");
  });

  it("does not call a day outside the year anything where no lesson has a date", async () => {
    state.lessons = WEEK;
    const user = userEvent.setup();
    render(<GapsPage />);
    await user.click(screen.getByRole("button", { name: "gaps.planning.show" }));
    await user.click(await screen.findByTestId("planning-time"));
    expect(statusOf("gaps.idleTitle")).toHaveTextContent("gaps.idleCount(4)");
  });
});

describe("Gaps page — odd and even words, focus and the number on the list (g906, second round)", () => {
  const SPRING: MasterLesson = { ...lesson("sp", "g-7a", "t-karin", "r-a12", 3, "09:00", "10:20"), startDate: "2027-01-11", endDate: "2027-06-11" };
  const EVERY = WEEK.filter((entry) => entry.recurrence === "ALL_WEEKS");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 16, 12));
  });
  afterEach(() => vi.useRealTimers());
  const choose = (day: string) => fireEvent.change(screen.getByLabelText("gaps.week.label"), { target: { value: day } });

  it("asks the chosen week, not the whole year, whether it has odd or even lessons", () => {
    state.lessons = [...EVERY, SPRING, { ...SPRING, id: "sp-odd", dayOfWeek: 4, recurrence: "ODD_WEEKS" }];
    render(<GapsPage />);
    expect(screen.getByTestId("generator-pupil-minutes").textContent).toContain("gaps.week.generatorNote(38)");
  });

  it("counts a week of even lessons alone as one with odd or even weeks", () => {
    state.lessons = [...EVERY, SPRING, lesson("even", "g-8b", "t-per", "r-b03", 5, "13:00", "14:00", "EVEN_WEEKS")];
    render(<GapsPage />);
    expect(screen.getByTestId("generator-pupil-minutes").textContent).toContain("gaps.week.generatorNoteParity(38)");
  });

  it("puts focus on the first report uncovered also after another week", async () => {
    elevenReports();
    state.lessons = [...(state.lessons as MasterLesson[]), { ...SPRING, studentGroupId: "g-9c" }];
    const user = userEvent.setup();
    render(<GapsPage />);
    await user.click(screen.getByRole("button", { name: /gaps\.idleShowAll/ }));
    choose("2026-09-23");
    await user.click(screen.getByRole("button", { name: /gaps\.idleShowAll/ }));
    expect(document.activeElement?.tagName).toBe("H3");
  });

  it("never says one week's count with another week's number, commit by commit", () => {
    state.lessons = [...WEEK, SPRING];
    const seen: string[] = [];
    const record = () => {
      const region = screen.queryByRole("region", { name: "gaps.idleTitle" });
      const status = region?.querySelector('[role="status"]')?.textContent ?? "";
      seen.push(`${status} / ${screen.queryByTestId("generator-pupil-minutes")?.textContent ?? ""}`);
    };
    render(
      <Profiler id="gaps" onRender={record}>
        <GapsPage />
      </Profiler>,
    );
    seen.length = 0;
    choose("2027-01-20");
    const autumn = (line: string) => line.includes("idleCount(4) gaps.week.inAnswer(38)") && line.includes("generatorNoteParity(38)");
    const spring = (line: string) => line.includes("idleCount(3) gaps.week.inAnswer(3)") && line.includes("generatorNoteParity(3)");
    expect(seen.filter((line) => !autumn(line) && !spring(line))).toEqual([]);
  });
});
