import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import { downloadCsv } from "@/lib/csv-export";
import RequirementsPage from "./page";
import { ProfileProvider } from "@/components/profile-context";
import type { Profile } from "@/lib/types";

// Radix needs these in jsdom to open a Select or a Dialog — environment, not
// behaviour under test.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/**
 * The matrix has to stay legible while an admin scrolls a hundred groups.
 *
 * jsdom computes no layout, so this cannot prove the header visually sticks —
 * that was checked in a browser against the same structure. What it does pin
 * is the arrangement that makes sticking possible at all: the container is
 * the scrolling element, and the header cells are positioned against it.
 * Reverting either silently returns the bug, and nothing else would notice.
 *
 * The other half of this file is about numbers the page STATES. Every figure
 * here has a failure mode that lands on zero — an index built on the wrong
 * key, a year without bounds, a query that has not answered yet — and a test
 * that accepts "0 h" is a test that passes through all of them. So the hour
 * assertions are exact, derived below from the fixture year, and never a
 * shape match.
 */

const groups = [
  { id: "g-7a", academicYearId: "y1", name: "7A", kind: "CLASS", gradeLevel: 7 },
  { id: "g-ma71", academicYearId: "y1", name: "Ma71", kind: "TEACHING_GROUP", gradeLevel: null },
];

/**
 * As the hook delivers them: sorted by NAME, in Swedish.
 *
 * SO and Slöjd are the pair that exposed the bug, and they are a school's real
 * subjects, not a contrivance: by name Samhällsorientering sorts before Slöjd,
 * so the hook hands over SO then SL — while the header shows codes, and an eye
 * reading codes sees SL before SO. Övrigt is kept for the Swedish collation.
 */
const subjects = [
  { id: "s-bi", name: "Bild", code: "BI", color: "#4f46e5", requiredRoomTypeId: null },
  { id: "s-so", name: "Samhällsorientering", code: "SO", color: "#0ea5e9", requiredRoomTypeId: null },
  { id: "s-sl", name: "Slöjd", code: "SL", color: "#db2777", requiredRoomTypeId: null },
  { id: "s-ov", name: "Övrigt", code: "ÖV", color: "#059669", requiredRoomTypeId: null },
];

/**
 * A läsår with real bounds, because the hours column measures every period
 * against them — a year without dates makes every requirement worth zero and
 * would let a broken calculation pass unnoticed.
 */
const year = {
  id: "y1",
  name: "2026/2027",
  isActive: true,
  startDate: "2026-08-17",
  endDate: "2027-06-11",
};

/**
 * Two requirements for 7A that never share a week: SO runs odd weeks all year,
 * Slöjd runs even weeks. Flat addition calls that four lessons a week; no week
 * of the year holds more than two.
 */
/**
 * Spelled out rather than inferred: from a literal, `startDate: null` infers as
 * the type `null`, and a test that hands the page a real period then fails to
 * compile — which is exactly the fixture a period needs to be tested at all.
 */
interface RequirementFixture {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  /** Lektionslängder: absent or [] on a uniform row, as PostgREST hands it. */
  lessonLengths?: number[];
  /** The pupils' ombyte and dusch, 0 on every subject that needs none. */
  minutesBefore: number;
  minutesAfter: number;
  /** Optional here: a fixture without them is a row at the column default, 100. */
  teacherLoadPercent?: number;
  coTeacherLoadPercent?: number;
  recurrence: "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS";
  startDate: string | null;
  endDate: string | null;
}

const requirements: RequirementFixture[] = [
  {
    id: "r-so",
    academicYearId: "y1",
    subjectId: "s-so",
    studentGroupId: "g-7a",
    teacherId: null,
    coTeacherId: null,
    lessonsPerWeek: 2,
    minutesPerLesson: 60,
    minutesBefore: 0,
    minutesAfter: 0,
    recurrence: "ODD_WEEKS",
    startDate: null,
    endDate: null,
  },
  {
    id: "r-sl",
    academicYearId: "y1",
    subjectId: "s-sl",
    studentGroupId: "g-7a",
    teacherId: null,
    coTeacherId: null,
    lessonsPerWeek: 2,
    minutesPerLesson: 60,
    minutesBefore: 0,
    minutesAfter: 0,
    recurrence: "EVEN_WEEKS",
    startDate: null,
    endDate: null,
  },
];

/**
 * What 7A is worth, worked out here rather than read off the render.
 *
 * 2026-08-17 is a Monday and 2027-06-11 a Friday, so the läsår is 43 whole ISO
 * weeks: 22 odd-numbered and 21 even (the year crosses the 2026/2027 seam,
 * where ISO week 53 sits next to week 1 — two odd weeks running, which is why
 * the split is 22/21 and not 22/22 or 21/21). Two 60-minute lessons a week in
 * each of them:
 *
 *   SO,    odd weeks:  22 * 2 * 60 = 2640 min = 44 h
 *   Slöjd, even weeks: 21 * 2 * 60 = 2520 min = 42 h
 *   7A total                                  = 86 h
 *
 * 86 h is also exactly what ONE all-weeks 2x60 requirement would be worth over
 * the same 43 weeks — the halving this fixture exists to demonstrate. The
 * figure a flat full-year reading would print is 172 h, and the figure every
 * plumbing failure prints is 0 h; the assertions below can tell all three
 * apart, which the old `/^\d+([,.]\d)? h$/` could not.
 */
const SEVEN_A_HOURS = "86 h";
/** School-wide, and 7A is the only group with requirements at all. */
const SCHOOL_HOURS = "86 h";
/** No week of the year holds more than one of the two alternating pairs. */
const PEAK_LESSONS = 2;

/**
 * A lov as the page reads one — lib/teaching-hours.ts's ClosedRange plus the
 * fields the row carries. Spelled out for the same reason RequirementFixture
 * is: from a literal, `minGradeLevel: null` infers as the type `null` and a
 * fixture that then narrows a break to a year span fails to compile.
 */
interface BreakFixture {
  id: string;
  academicYearId: string;
  name: string;
  kind: "HOLIDAY" | "STAFF_DAY";
  startDate: string;
  endDate: string;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
}

/**
 * Höstlovet: Monday 2026-10-26 to Friday 2026-10-30, ISO week 44 — an EVEN
 * week, which is what makes it visible in the fixture above. Slöjd runs even
 * weeks, so it loses one of its 21 to this and is worth 20 * 2 * 60 = 2400 min
 * = 40 h; SO runs odd weeks and is untouched at 44 h. 7A therefore reads 84 h
 * with this lov and 86 h without, and the two are far enough apart that no
 * rounding can confuse them.
 */
const HOSTLOV: BreakFixture = {
  id: "b-host",
  academicYearId: "y1",
  name: "Höstlov",
  kind: "HOLIDAY",
  startDate: "2026-10-26",
  endDate: "2026-10-30",
  minGradeLevel: null,
  maxGradeLevel: null,
};

const SEVEN_A_HOURS_AFTER_HOSTLOV = "84 h";

/** A roster row as the page reads it: role decides the picker, home class the span. */
interface PersonFixture {
  id: string;
  role: "TEACHER" | "STUDENT" | "SCHOOL_ADMIN";
  firstName: string;
  lastName: string;
  email: string;
  isActive: boolean;
  studentGroupId: string | null;
  /** Users.teaches: an administrator who also teaches. */
  teaches?: boolean;
}

/** The slice of the load report the candidate line reads: one balance per teacher. */
interface LoadFixture {
  teachers: { userId: string; balanceMinutesPerWeek: number | null }[];
}

interface QualificationFixture {
  id: string;
  userId: string;
  subjectId: string;
  minGradeLevel: number;
  maxGradeLevel: number;
  kind: "LEGITIMATION" | "BEHORIG" | "TILLATEN";
  validFrom: string | null;
  validTo: string | null;
  note: string | null;
}

interface QueryState<T> {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
}

const loaded = <T,>(data: T): QueryState<T> => ({
  data,
  isLoading: false,
  isError: false,
});
/** A query still in flight: react-query gives no data and isLoading true. */
const pending = <T,>(): QueryState<T> => ({
  data: undefined,
  isLoading: true,
  isError: false,
});
/**
 * A query that has GIVEN UP — the shape retry:1 leaves behind.
 *
 * `isLoading` is `isPending && isFetching`, and an errored query is neither, so
 * this is data-less and not loading: indistinguishable from an answer of zero
 * to everything downstream of `data`. That is the whole reason it needs its own
 * gate, and the reason a test for it cannot be folded into `pending()`.
 */
const failed = <T,>(): QueryState<T> => ({
  data: undefined,
  isLoading: false,
  isError: true,
});
/**
 * A DISABLED query — what useRequirements is while no läsår is selected.
 * react-query v5 computes isLoading as isPending && isFetching, so a disabled
 * query is pending without being loading, and the page must fall through to
 * its empty state rather than wait for an answer that is never coming.
 */
const disabled = <T,>(): QueryState<T> => ({
  data: undefined,
  isLoading: false,
  isError: false,
});

/**
 * Every hook's state in one mutable object, so a single test can put one query
 * back in flight without re-mocking the module. Rebuilt before each test: a
 * leaked `pending()` would leave a later test asserting against a skeleton and
 * reporting it as a rendering bug.
 */
const freshState = () => ({
  years: loaded([year]),
  subjects: loaded(subjects),
  groups: loaded(groups),
  memberships: loaded([] as { studentGroupId: string }[]),
  requirements: loaded(requirements),
  /**
   * No lov by default, so every hour figure above keeps the arithmetic it was
   * derived from. The lov tests set this themselves — and an empty list is the
   * honest reading of "this school has entered none", which is what the page
   * shows when the query has answered and held nothing.
   */
  breaks: loaded([] as BreakFixture[]),
  people: loaded([] as PersonFixture[]),
  /**
   * The two reads the cell dialog's candidate badges hang on. Disabled rather
   * than loaded-empty by default: a page with no läsår asks for no report, and
   * no test above mentions a candidate. The candidate tests set both.
   */
  load: disabled<LoadFixture>(),
  qualifications: loaded([] as QualificationFixture[]),
  /** What the page asked useTeacherQualifications for: the teacher and the options, per render. */
  qualificationAsks: [] as unknown[][],
  /**
   * Set only by the export tests, which are the ones that care WHICH year the
   * page asked for. Left null everywhere else so `useRequirements` keeps
   * answering `state.requirements` regardless of the argument, and none of the
   * tests above have to grow a year they never mention.
   */
  requirementsByYear: null as Record<string, RequirementFixture[]> | null,
  /**
   * GET /academic-years/:id/rosters as the page receives it, and the years it
   * was asked for. Null (nothing to lay over) unless a test plans next year.
   */
  rosters: null as unknown,
  rostersAskedFor: [] as (string | null)[],
  /**
   * Mål mode's two reads: which plan each årskurs follows this year, and
   * those plans with their entries. Nothing reads them until the toggle is
   * pressed; the Mål tests set them.
   */
  yearTimplans: loaded([] as YearTimplanFixture[]),
  planDetails: { data: [] as PlanFixture[] | undefined, isError: false },
  /**
   * The grundschema, for the ämnesfördelning's list of what it already breaks.
   * Read only while the dialog holds a rule; the ämnesfördelning tests set it.
   */
  masterLessons: loaded([] as Record<string, unknown>[]),
  /** Delade lektioner: the year's shares, from the gateway beside the rows. */
  shares: loaded([] as { requirementId: string; teacherId: string | null; lessons: number; minutes: number }[]),
  /** Förlagda poster: the year's placed lessons, from the gateway beside the rows, and the years asked for. */
  placements: loaded([] as PlacementFixture[]),
  placementsAskedFor: [] as (string | null)[],
  /** The keys the page hands the post mutations to read again after a write. */
  mutationKeys: [] as unknown[],
  /** The year's blocks, and the years the page asked for them (null: not asked). */
  blocks: loaded([] as { id: string; academicYearId: string; name: string; sameTimesAsBlockId: string | null }[]),
  blocksAskedFor: [] as (string | null)[],
  /**
   * The national subjects, whose parentCode puts Biologi under NO: Mål mode and
   * Dela i halvklass read the children of a group as its line. None by default,
   * which is a school whose subjects have no group, as before.
   */
  national: loaded({
    versions: [] as unknown[],
    subjects: [] as { code: string; name: string; parentCode: string | null; isGroup: boolean }[],
  }),
});

/** One placed lesson as the gateway answers it (lib/requirement-placements.ts). */
interface PlacementFixture {
  id: string;
  requirementId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  minutes: number;
  roomId: string;
  roomName: string;
  recurrence: "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS";
  teacherId: string | null;
}

interface YearTimplanFixture {
  gradeLevel: number;
  localTimplanId: string;
  planName: string;
  planStatus: "DRAFT" | "DECIDED";
}

interface PlanFixture {
  id: string;
  name: string;
  status: "DRAFT" | "DECIDED";
  entries: { id: string; subjectId: string; gradeLevel: number; minutesPerWeek: number; note: null }[];
}

let state = freshState();

/**
 * Hoisted so a test can read what was SENT. They used to be built fresh inside
 * the factory, which meant every call landed on a function nobody held a
 * reference to — the whole submit path, including the null-versus-omitted
 * distinction the period depends on, ran unobserved.
 */
const refetchSharesMock = vi.hoisted(() => vi.fn());
const { createMock, updateMock, removeMock, importMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  updateMock: vi.fn(),
  removeMock: vi.fn(),
  importMock: vi.fn(),
}));

/**
 * The hooks are replaced; everything else in the module is not.
 *
 * The import dialog this page mounts reads IMPORT_NEEDS_YEAR and
 * IMPORT_UPDATES_ROWS out of the same module, and a hand-written stand-in for
 * those two tables would be a second copy of the decision the page is here to
 * prove — green in this file while the real one says the opposite.
 */
vi.mock("@/lib/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queries")>()),
  useAcademicYears: () => state.years,
  useSubjects: () => state.subjects,
  useNationalTimplans: () => state.national,
  useGroups: () => state.groups,
  usePeople: () => state.people,
  useGroupMemberships: () => state.memberships,
  // Year-aware, so a test can prove the page asked for the year the picker is
  // showing and not merely "some requirements".
  useRequirements: (yearId: string | null) =>
    state.requirementsByYear
      ? loaded(state.requirementsByYear[yearId ?? ""] ?? [])
      : state.requirements,
  useSchoolBreaks: () => state.breaks,
  useMasterLessons: () => state.masterLessons,
  useCrudMutations: (_path: string, keys: unknown[]) => {
    state.mutationKeys = keys;
    return {
      create: { mutateAsync: createMock, isPending: false },
      update: { mutateAsync: updateMock, isPending: false },
      remove: { mutateAsync: removeMock, isPending: false },
    };
  },
  // The dialog's own mutation, which needs a QueryClientProvider this page
  // test does not set up. What it POSTs is csv-import-dialog.test.tsx's
  // subject; here the dialog only has to open.
  useImportCsv: () => ({ mutateAsync: importMock, isPending: false }),
}));

// Next year's förberäknade klasslistor. The overlay itself (withProjectedHomes)
// is the real one; only the request is replaced — and recorded, so a test can
// say which year the page asked about.
vi.mock("@/lib/planning-year", () => ({
  useYearRosters: (year: { id: string } | null, active: { id: string } | null) => {
    const projectable = year !== null && active !== null && year.id !== active.id;
    state.rostersAskedFor.push(projectable ? year.id : null);
    return { data: projectable ? state.rosters : undefined };
  },
}));

// The two staffing reads the teacher picker's badges need, from the module
// the staffing surfaces share. Replaced whole: nothing else in it is mounted
// by this page.
vi.mock("@/lib/staffing-queries", () => ({
  useStaffingLoad: () => state.load,
  useTeacherQualifications: (...ask: unknown[]) => {
    state.qualificationAsks.push(ask);
    return state.qualifications;
  },
}));

// Delade lektioner: the shares read, from its own module; the grouping is real.
vi.mock("@/lib/requirement-shares", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/requirement-shares")>()),
  // react-query's isSuccess, which the page waits on before it offers to split.
  useRequirementShares: () => ({
    ...state.shares,
    isSuccess: !state.shares.isLoading && !state.shares.isError,
    refetch: refetchSharesMock,
  }),
}));

// Förlagda poster: the year's read, from its own module; the grouping and the
// refusal reading are the real ones. Recorded, so a test can say which year.
vi.mock("@/lib/requirement-placements", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/requirement-placements")>()),
  useRequirementPlacements: (yearId: string | null) => {
    state.placementsAskedFor.push(yearId);
    return state.placements;
  },
}));

// Förlägg: the lazily loaded dialog, replaced by a stand-in saying what the
// page handed it. Its own behaviour is placement-dialog.test.tsx's.
vi.mock("@/components/timplan/placement-dialog", () => ({
  PlacementDialog: ({
    open,
    onOpenChange,
    requirement,
    name,
    shares,
    teacherName,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    requirement: { id: string } | null;
    name: string | null;
    shares?: { teacherId: string | null; lessons: number; minutes: number }[];
    teacherName?: (id: string) => string | null;
  }) =>
    open ? (
      // Outside the post's dialog, so outside the pointer-events its modal leaves alone.
      <section aria-label="placement-dialog" style={{ pointerEvents: "auto" }}>
        {`${requirement?.id}: ${name}${
          shares ? ` (shares: ${shares.map((share) => `${teacherName?.(share.teacherId!)} ${share.lessons}x${share.minutes}`).join(", ")})` : ""
        }`}
        <button type="button" onClick={() => onOpenChange(false)}>
          close-placement
        </button>
      </section>
    ) : null,
}));

// Mål mode's reads, from the hooks file the lazily loaded module imports.
vi.mock("@/lib/year-timplan-queries", () => ({
  useYearTimplans: () => state.yearTimplans,
  useLocalTimplanDetails: () => state.planDetails,
}));

// The real requirementsToCsv runs — the file's CONTENTS are what the export
// tests assert. Only the browser download is stubbed.
vi.mock("@/lib/csv-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csv-export")>()),
  downloadCsv: vi.fn(),
}));

// The one read the export makes itself: the marks of a protected identity
// (lib/protected-people.ts), which the file's posts are held to.
const marks = vi.hoisted(() => ({ rows: [] as Array<{ userId: string; source: string }> }));
vi.mock("@/lib/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...real,
    api: {
      ...real.api,
      get: (path: string) =>
        path === "/api/v1/person-protections" ? Promise.resolve(marks.rows) : Promise.reject(new Error(`unexpected read ${path}`)),
    },
  };
});

const mockDownloadCsv = downloadCsv as unknown as Mock;

// Mål mode's Täckning pill links to the coverage page. next-intl's real Link
// cannot load under vitest (next/navigation), so it is a plain anchor here,
// as the staffing page's test has it — passing its other props through, since
// the pill's accessible name is an aria-label.
vi.mock("@/i18n/navigation", () => ({
  Link: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// The dialogs the page opens read the school's saved column templates through react-query; these tests render the page with its own hooks
// mocked and no QueryClient, and ask only what the dialog is handed (the templates have tests of their own: components/import).
vi.mock("@/lib/column-template-queries", () => ({
  useImportTemplates: () => ({ data: [] }),
  useCreateImportTemplate: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateImportTemplate: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteImportTemplate: () => ({ mutate: vi.fn(), isPending: false }),
}));

// The year's blocks, read for the dialog of a post in one; blockPair is the
// real one. Recorded, so a test can say when the page asked.
vi.mock("@/lib/year-blocks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/year-blocks")>()),
  useYearBlocks: (yearId: string | null, enabled: boolean) => {
    state.blocksAskedFor.push(enabled ? yearId : null);
    return state.blocks;
  },
}));

// Parallella block: the lazily loaded module, replaced by a stand-in that says
// what the page handed it. Its own behaviour is teaching-blocks.test.tsx's.
vi.mock("@/components/timplan/teaching-blocks", () => ({
  BlocksHost: ({ academicYearId, requirements }: { academicYearId: string; requirements: unknown[] }) => (
    <section aria-label="blocks-host">{`${academicYearId}: ${requirements.length}`}</section>
  ),
}));

// Dela terminsvis i halvklass: the module fetched on the press, replaced by a
// stand-in saying what the page handed it. Its own behaviour is
// term-halves-dialog.test.tsx's.
vi.mock("@/components/timplan/term-halves-dialog", () => ({
  TermHalvesDialog: ({
    requirement,
    groups,
    subjects,
    year,
    onClose,
  }: {
    requirement: { id: string };
    groups: unknown[];
    subjects: { name: string; parentCode?: string | null }[];
    year: { startDate: string } | null;
    onClose: () => void;
  }) => (
    <section aria-label="term-halves">
      {`${requirement.id}: ${groups.length} groups from ${year?.startDate}`}
      {/* The subjects it was handed that sit under an ämnesgrupp: what the dialog's timplan lines roll up by. */}
      {` ${subjects.filter((subject) => subject.parentCode).map((subject) => `${subject.name}>${subject.parentCode}`).join(",")}`}
      <button type="button" onClick={onClose}>
        close-term-halves
      </button>
    </section>
  ),
}));

vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations: () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join("|")})` : key;
    // lib/engine-message.ts asks `has` before rendering a code; every key
    // "exists" here, so a STAFF_* sentence renders as its code and params.
    t.has = () => true;
    return t;
  },
}));

const matrix = () => screen.getByRole("table");

/** The last cell of a group's row, which is its hours for the läsår. */
const hoursFor = (groupName: string) =>
  screen.getByText(groupName).closest("tr")?.lastElementChild?.textContent;

/** The cell before it: lessons in that group's own heaviest week. */
const peakFor = (groupName: string) =>
  screen.getByText(groupName).closest("tr")?.lastElementChild
    ?.previousElementSibling?.textContent;

beforeEach(() => {
  state = freshState();
  createMock.mockReset().mockResolvedValue(undefined);
  updateMock.mockReset().mockResolvedValue(undefined);
  refetchSharesMock.mockReset().mockResolvedValue(undefined);
  removeMock.mockReset().mockResolvedValue(undefined);
  importMock.mockReset().mockResolvedValue({ created: 0, skipped: 0, errors: [] });
  mockDownloadCsv.mockReset();
  marks.rows = [];
});

describe("Timplan matrix", () => {
  it("orders the columns by the label they actually show", () => {
    // The header shows the CODE while the hook sorts by NAME, and sorting one
    // string while displaying another reads as no order at all — the school's
    // own list came out "EN IDH MA MU NO SO SL SV". Each view is alphabetical
    // in what it shows: names in the dropdowns, codes here.
    render(<RequirementsPage />);

    // Group column first, then the subjects, then the two summary columns —
    // peak week and year hours. Sliced by name rather than by index so adding
    // a third summary column fails the assertion instead of silently eating
    // the last subject.
    const SUMMARY_HEADERS = ["peakHeader", "hoursHeader"];
    const codes = within(matrix())
      .getAllByRole("columnheader")
      .slice(1)
      .map((cell) => cell.textContent?.trim())
      .filter((label) => !SUMMARY_HEADERS.includes(label ?? ""));
    expect(codes).toEqual(["BI", "SL", "SO", "ÖV"]);
  });

  it("keeps every row's cells under the column they belong to", () => {
    // Counting cells is not enough: a header ordered one way and cells another
    // gives the same count and files every lesson under the wrong subject —
    // silently, in the one view a school uses to decide what it teaches. Each
    // cell names its own subject, so the two can be compared position by
    // position.
    render(<RequirementsPage />);

    const order = ["Bild", "Slöjd", "Samhällsorientering", "Övrigt"];
    // The mocked translator joins values in object order: group, then subject.
    const valuesOf = (button: Element) =>
      button.getAttribute("aria-label")?.replace(/^[^(]*\(|\)$/g, "").split("|") ?? [];

    const rowsChecked: (string | undefined)[] = [];
    for (const row of within(matrix()).getAllByRole("row").slice(1)) {
      const buttons = within(row).queryAllByRole("button");
      if (buttons.length === 0) continue; // section heading row
      rowsChecked.push(valuesOf(buttons[0])[0]);
      expect(buttons.map((button) => valuesOf(button)[1])).toEqual(order);
    }
    // The `continue` above is what made this test unfalsifiable: a matrix that
    // rendered no cells at all — an empty state, a skeleton, a broken section
    // split — skipped every row and passed. Name the rows that had to be
    // examined, so "nothing was examined" is a failure and not a pass.
    expect(rowsChecked).toEqual(["7A", "Ma71"]);
  });

  it("renders a column per subject and a row per group", () => {
    render(<RequirementsPage />);

    const headers = within(matrix()).getAllByRole("columnheader");
    expect(headers.map((cell) => cell.textContent?.trim())).toEqual([
      "group",
      "BI",
      "SL",
      "SO",
      "ÖV",
      "peakHeader",
      "hoursHeader",
    ]);

    // The name promises a row per group and the old test never looked at one,
    // so every group row could go missing without this failing. The name lives
    // in its own span; the member count sits beside it in a second one.
    expect(
      within(matrix())
        .getAllByRole("rowheader")
        .map((cell) => cell.querySelector("span")?.textContent),
    ).toEqual(["7A", "Ma71"]);
  });

  it("scrolls inside its own container, which is what sticky resolves against", () => {
    render(<RequirementsPage />);

    // `overflow-x: auto` alone makes the element a scroll container whose
    // vertical extent never scrolls, so a sticky header would never engage.
    const container = matrix().parentElement;
    expect(container?.className).toContain("overflow-auto");
    expect(container?.className).toMatch(/max-h-/);
  });

  it("pins the subject header row to the top of that container", () => {
    render(<RequirementsPage />);

    for (const header of within(matrix()).getAllByRole("columnheader")) {
      expect(header.className).toContain("sticky");
      expect(header.className).toContain("top-0");
    }
  });

  it("keeps the group column pinned to the left as well", () => {
    render(<RequirementsPage />);

    const [corner] = within(matrix()).getAllByRole("columnheader");
    expect(corner?.className).toContain("left-0");

    // The name renders in a span inside the cell; the cell is what sticks. It
    // is a `th scope="row"` rather than a `td`, which is what pairs the hours
    // in the last column with the group they belong to for a screen reader.
    const groupCell = screen.getByText("7A").closest("th");
    expect(groupCell).not.toBeNull();
    expect(groupCell!.getAttribute("scope")).toBe("row");
    expect(groupCell!.className).toContain("sticky");
    expect(groupCell!.className).toContain("left-0");
  });

  it("layers the corner above both header row and group column", () => {
    // Where the two sticky axes meet, one has to win or the corner is painted
    // over by whichever cell scrolls under it.
    render(<RequirementsPage />);

    const [corner, subject] = within(matrix()).getAllByRole("columnheader");
    const zOf = (element: Element | undefined) =>
      Number(/z-(\d+)/.exec(element?.className ?? "")?.[1] ?? 0);

    const groupCell = screen.getByText("7A").closest("th") ?? undefined;
    // A missing z-index reads as 0 and would satisfy every ">" below by being
    // absent, so the group column is asked to have one at all first — dropping
    // it is exactly the regression this test is for.
    expect(zOf(groupCell)).toBeGreaterThan(0);
    expect(zOf(corner)).toBeGreaterThan(zOf(subject));
    expect(zOf(subject)).toBeGreaterThan(zOf(groupCell));
  });

  it("pins the hours column to the right, above the columns scrolling under it", () => {
    // Same argument as the group column on the left: a school with a dozen
    // subjects scrolls this table sideways, and a per-group total you have to
    // scroll away from the row to read is a total nobody checks.
    render(<RequirementsPage />);

    const headers = within(matrix()).getAllByRole("columnheader");
    const hours = headers[headers.length - 1];
    expect(hours.className).toContain("sticky");
    expect(hours.className).toContain("right-0");

    const zOf = (element: Element | undefined) =>
      Number(/z-(\d+)/.exec(element?.className ?? "")?.[1] ?? 0);
    expect(zOf(hours)).toBeGreaterThan(zOf(headers[1]));
  });

  it("gives each group the heaviest week it has itself, not a slice of the school's", () => {
    /*
     * The distinction the column exists for, and the only fixture that can
     * tell the two apart.
     *
     * 7A reads four lessons a week on ODD weeks and nothing on even ones.
     * Ma71 reads five on EVEN weeks plus one every week, so six on even and
     * one on odd. The school's own heaviest week is therefore an EVEN one, at
     * 0 + 6 = 6 — a week in which 7A is not taught at all.
     *
     * So an implementation that finds the school's peak week and reads each
     * group out of THAT week hands 7A a 0. Its real answer is 4, in a week the
     * school is quieter overall. Every group peaks in its own week or the
     * number means nothing.
     */
    state.requirements = loaded([
      { ...requirements[0], id: "r-a", lessonsPerWeek: 4, recurrence: "ODD_WEEKS" },
      {
        ...requirements[1],
        id: "r-b",
        studentGroupId: "g-ma71",
        lessonsPerWeek: 5,
        recurrence: "EVEN_WEEKS",
      },
      {
        ...requirements[1],
        id: "r-c",
        subjectId: "s-bi",
        studentGroupId: "g-ma71",
        lessonsPerWeek: 1,
        recurrence: "ALL_WEEKS",
      },
    ]);

    render(<RequirementsPage />);

    expect(peakFor("7A")).toBe("4");
    expect(peakFor("Ma71")).toBe("6");
    // And the school-wide figure is the even week, where 7A contributes none —
    // which is what makes the two 7A numbers differ at all.
    expect(screen.getByRole("status").textContent).toContain("summary(6|");
  });

  it("counts a group's alternating courses as the weeks they really share", () => {
    // The fixture's own case: SO odd and Slöjd even, two lessons each. A flat
    // sum says four a week; no week holds more than two.
    render(<RequirementsPage />);

    expect(peakFor("7A")).toBe(String(PEAK_LESSONS));
    // A group with no requirements at all is a real zero, not a gap.
    expect(peakFor("Ma71")).toBe("0");
  });

  it("pins the peak column exactly the hours column's width from the edge", () => {
    // Two sticky columns and one offset: `min-w-24`/`max-w-24` on hours and
    // `right-24` here are the same 6rem, and drifting them apart either opens a
    // gap the subjects scroll through or slides one column under the other.
    // jsdom computes no layout — the widths were measured in a browser — so
    // what is checkable here is that the two numbers still agree, and that the
    // width is pinned by min AND max rather than by `w-`, which the browser
    // treats as a suggestion and shrank to the content.
    render(<RequirementsPage />);

    const headers = within(matrix()).getAllByRole("columnheader");
    const hours = headers[headers.length - 1];
    const peak = headers[headers.length - 2];

    const widthOf = (element: Element | undefined) => {
      const className = element?.className ?? "";
      const min = /(?:^|\s)min-w-(\d+)/.exec(className)?.[1];
      const max = /(?:^|\s)max-w-(\d+)/.exec(className)?.[1];
      // Both, and equal: one alone leaves the column free to move in the other
      // direction, and the offset only holds while it cannot move at all.
      expect(min).toBeDefined();
      expect(max).toBe(min);
      return min;
    };
    // The offset holds from `sm` (640 px) only: under it the totals scroll with the table, because beside the pinned
    // group name they left a phone's 286 px a window of 12 px and no post could be opened (e2e/requirement-matrix).
    const offsetOf = (element: Element | undefined) =>
      /(?:^|\s)sm:right-(\d+)/.exec(element?.className ?? "")?.[1];
    const unpinnedSideways = (element: Element | undefined) => !/(?:^|\s)right-\d/.test(element?.className ?? "");

    expect(peak?.className).toContain("sticky");
    expect(offsetOf(hours)).toBe("0");
    expect(offsetOf(peak)).toBe(widthOf(hours));
    expect(unpinnedSideways(hours) && unpinnedSideways(peak)).toBe(true);
    // Same pairing on the body cells, which stick independently of the header
    // and carry their own width — a header pinned to 6rem does not hold a body
    // cell that has drifted back to `w-`, and the column takes the wider of the
    // two. Found by mutation: this assertion checked only the header, and
    // reverting the body cell alone reopened the gap with all 32 tests green.
    const row = screen.getByText("7A").closest("tr");
    const bodyHours = row?.lastElementChild ?? undefined;
    const bodyPeak = row?.lastElementChild?.previousElementSibling ?? undefined;
    expect(offsetOf(bodyHours)).toBe("0");
    expect(widthOf(bodyHours)).toBe(widthOf(hours));
    expect(offsetOf(bodyPeak)).toBe(widthOf(hours));
    expect(unpinnedSideways(bodyHours) && unpinnedSideways(bodyPeak)).toBe(true);
    // Pinned from `sm` as well, not static from `sm` up: the body cells stick sideways only where the header does.
    expect(bodyHours?.className).toContain("sm:sticky");
    expect(bodyPeak?.className).toContain("sm:sticky");
  });

  it("lets the section label span the whole row, totals included", () => {
    // colSpan is written by hand against the column count. One short and the
    // label stops before the summary columns, leaving a gap exactly where the
    // numbers are.
    const { container } = render(<RequirementsPage />);

    const headerCount = within(matrix()).getAllByRole("columnheader").length;
    const spans = [...container.querySelectorAll("td[colspan]")].map((cell) =>
      Number(cell.getAttribute("colspan")),
    );
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) expect(span).toBe(headerCount);
  });

  it("reports the busiest week and the year's teaching, both to the figure", () => {
    // 7A reads SO on odd weeks and Slöjd on even weeks, two lessons each. The
    // old flat sum said four lessons a week; no week of the year holds more
    // than two, and a timplan that claims to need four slots where two will do
    // sends an admin looking for room that was never missing.
    //
    // Asserted whole rather than with `toContain("summary(2|")`: the hours half
    // of the same sentence was unchecked, and 0 h there is the shape every
    // wiring failure takes.
    render(<RequirementsPage />);

    expect(screen.getByRole("status").textContent).toBe(
      `summary(${PEAK_LESSONS}|${SCHOOL_HOURS})`,
    );
  });

  it("gives every group its year total in hours, to the hour", () => {
    // Alternating weeks halve the year, so neither requirement is worth its
    // full-year figure — the point of counting hours here rather than
    // multiplying lessons by 40 in someone's head. See SEVEN_A_HOURS above for
    // the arithmetic.
    //
    // This used to assert /^\d+([,.]\d)? h$/, which "0 h" matches — and 0 h is
    // what a requirementIndex keyed the wrong way, an empty totals map and a
    // läsår without bounds all produce. Every failure mode the test existed to
    // catch passed it. The expected number is worked out from the fixture and
    // compared against instead.
    render(<RequirementsPage />);

    expect(hoursFor("7A")).toBe(SEVEN_A_HOURS);
    // Ma71 has no requirements at all, and an empty row says so as a number.
    // Only meaningful now that 7A's cell is pinned to a non-zero figure: with
    // both cells free to read 0 h, this assertion was the bug's alibi.
    expect(hoursFor("Ma71")).toBe("0 h");
  });

  it("puts each requirement in the cell it belongs to, with the period it runs in", () => {
    // Found by mutation: keying requirementIndex the wrong way round —
    // subject:group instead of group:subject — broke nothing in this file.
    // Every cell simply rendered as empty, the column order still held, the
    // aria-labels still named their subject and the hours column reads a
    // different map entirely. A matrix that has quietly forgotten every
    // requirement the school entered is the worst version of this page there
    // is, and it passed.
    render(<RequirementsPage />);

    // The badge is the only thing on the cell saying this is not a year-long
    // course, so it counts as cell content, not decoration.
    expect(screen.getByLabelText("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)")
        .textContent).toBe(
      "2×60badgeOdd",
    );
    expect(
      screen.getByLabelText("cellLabelPeriod(7A|Slöjd|2|60|badgeEven)").textContent,
    ).toBe("2×60badgeEven");
    // ...and 7A has no Bild, which is a plus icon and no text.
    expect(screen.getByLabelText("cellLabel(7A|Bild)").textContent).toBe("");
  });

  it("takes the läsår's lov off the hours", () => {
    // The figure this page was wrong about until SchoolBreak existed: every
    // hour was counted on whole calendar weeks, lov included, which reads
    // 8-10 weeks high across a Swedish läsår. Höstlovet is a full Mon-Fri week
    // and it is an EVEN one, so Slöjd loses a week and SO does not — 44 + 40
    // rather than 44 + 42.
    state.breaks = loaded([HOSTLOV]);

    render(<RequirementsPage />);

    expect(hoursFor("7A")).toBe(SEVEN_A_HOURS_AFTER_HOSTLOV);
    expect(screen.getByRole("status").textContent).toBe(
      `summary(${PEAK_LESSONS}|${SEVEN_A_HOURS_AFTER_HOSTLOV})`,
    );
  });

  it("does not let a lov drag the busiest week down", () => {
    /*
     * The other half, and the reason peakLessonsPerWeek takes no closures at
     * all: a lov week holds no lessons, so subtracting it from the peak would
     * answer "do these lessons fit in a week" with an average over the weeks
     * they never had to fit in.
     *
     * The requirement is narrowed to the höstlov week and NOTHING else, which
     * is what makes the test able to fail. With the ordinary all-year fixture a
     * closure-aware peak still finds 2 in the other forty-two weeks, so the
     * assertion held whether or not the closures reached the wrong function —
     * it was the shape it was written to catch.
     *
     * 2026-10-26 is the Monday of the lov week and 2026-10-30 the Friday, so
     * the period and the lov are the same five days. The right answer is still
     * PEAK_LESSONS: those lessons had to fit in a week, and whether the week
     * was later declared a lov does not change how full it was.
     */
    state.requirements = loaded([
      { ...requirements[0], recurrence: "ALL_WEEKS", startDate: "2026-10-26", endDate: "2026-10-30" },
    ]);
    state.breaks = loaded([HOSTLOV]);

    render(<RequirementsPage />);

    expect(peakFor("7A")).toBe(String(PEAK_LESSONS));
    // And the hours for that same requirement ARE zero, from the same render,
    // so a closure list handed to neither function cannot pass both.
    expect(hoursFor("7A")).toBe("0 h");
  });

  it("applies a year-narrowed lov to the classes inside the span and to no others", () => {
    /*
     * The reason the closures are applied per group rather than once to a
     * total. Both groups here read the SAME requirement — two 60-minute
     * lessons every week of the year, 43 weeks, 86 h — and the only thing that
     * differs is which of them the lov reaches.
     *
     * 7A is årskurs 7 and inside the span, so it loses the week: 84 h. Ma71 is
     * a teaching group with no årskurs of its own, which puts it inside no
     * span at all (closesForGrade), so its year is untouched: 86 h. An
     * implementation that ignores the span, or that passes a single gradeLevel
     * for the whole page, gives the two rows the same number and fails.
     */
    const everyWeek = {
      ...requirements[0],
      recurrence: "ALL_WEEKS" as const,
      lessonsPerWeek: 2,
      minutesPerLesson: 60,
    };
    state.requirements = loaded([
      { ...everyWeek, id: "r-7a", studentGroupId: "g-7a" },
      { ...everyWeek, id: "r-ma71", subjectId: "s-bi", studentGroupId: "g-ma71" },
    ]);
    state.breaks = loaded([{ ...HOSTLOV, minGradeLevel: 7, maxGradeLevel: 7 }]);

    render(<RequirementsPage />);

    expect(hoursFor("7A")).toBe("84 h");
    expect(hoursFor("Ma71")).toBe("86 h");
  });

  it("paints the empty cell's plus at a contrast that can be seen", () => {
    // Measured from the tokens in app/globals.css, light / dark: the icon was
    // `text-muted-foreground/40`, and lucide inherits currentColor, so what
    // was painted was the 40% blend — 1.70:1 and 2.01:1, under even the 3:1
    // WCAG 2.1 asks of a graphical object. Hover was no better (4.40:1 in
    // light). Undiluted the token is 4.83 / 6.17 and hover on `foreground` is
    // 17.00 / 13.19. jsdom cannot measure a colour, so the class is what is
    // pinned; the ratios live in the page's own file header.
    render(<RequirementsPage />);

    const emptyCell = screen.getByLabelText("cellLabel(Ma71|Bild)");
    expect(emptyCell.className).toContain("text-muted-foreground");
    expect(emptyCell.className).not.toMatch(/text-muted-foreground\/\d/);
    expect(emptyCell.className).toContain("hover:text-foreground");
  });
});

/**
 * A number that is zero because nothing arrived must not be printed like a
 * number that is zero because nothing is taught. The gate used to be
 * `subjectsLoading` alone, and ["subjects"] is not year-scoped — so the usual
 * case was a fully drawn matrix reading "0 h" per group while the requirements
 * were still in flight.
 */
describe("Timplan while its data is still arriving", () => {
  it("shows no figures at all while the requirements are in flight", () => {
    state.requirements = pending();
    render(<RequirementsPage />);

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/\d+ h/)).toBeNull();
    expect(document.querySelector(".animate-pulse")).not.toBeNull();
  });

  it("shows no hours until it knows which weeks are lov", () => {
    /*
     * The subtlest of the gates, and the only one whose failure is not a zero.
     * `closures` is optional in lib/teaching-hours.ts and omitting it silently
     * reproduces the pre-lov calendar-week figure — so a page that draws before
     * the lov arrive prints 86 h under a caveat that promises 84 h, in the same
     * weight as a measurement. There is nothing on screen to tell the two
     * apart, which is why the skeleton has to cover this query too.
     */
    state.breaks = pending();
    render(<RequirementsPage />);

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/\d+ h/)).toBeNull();
    expect(document.querySelector(".animate-pulse")).not.toBeNull();
  });

  it("waits for the groups before it can claim a school has none", () => {
    state.groups = pending();
    render(<RequirementsPage />);

    expect(screen.queryByText("noClassesTitle")).toBeNull();
    expect(document.querySelector(".animate-pulse")).not.toBeNull();
  });

  it("says the year has no classes and sends the reader to Klasser, not to the timplan", () => {
    // The grid is classes × subjects: a year without classes has nothing to
    // fill, and the way on is the page that adds them.
    state.groups = loaded([]);
    render(<RequirementsPage />);

    expect(screen.getByRole("heading", { name: "noClassesTitle" })).toBeInTheDocument();
    expect(screen.getByText("noClasses")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "noClassesAction" })).toHaveAttribute("href", "/admin/groups");
    expect(screen.queryByRole("link", { name: /timplan/i })).toBeNull();
  });

  it("says the school has no subjects and sends the reader to Ämnen", () => {
    state.subjects = loaded([]);
    render(<RequirementsPage />);

    expect(screen.getByRole("heading", { name: "noSubjectsTitle" })).toBeInTheDocument();
    expect(screen.getByText("noSubjects")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "noSubjectsAction" })).toHaveAttribute("href", "/admin/subjects");
  });

  it("waits for the memberships before calling a teaching group empty", () => {
    // "0 elever" renders in destructive red — the page accusing the school of
    // an unschedulable group. An unloaded membership list produces exactly
    // that for every teaching group there is.
    state.memberships = pending();
    render(<RequirementsPage />);

    expect(screen.queryByText("memberCount(0)")).toBeNull();
  });

  it("does not tell a school to create a läsår while the läsår list is loading", () => {
    // "Skapa och aktivera ett läsår först" is a claim about the school's
    // configuration, and it was shown before ["academicYears"] had answered —
    // to admins with three läsår already.
    state.years = pending();
    state.requirements = disabled();
    render(<RequirementsPage />);

    expect(screen.queryByText("noYear")).toBeNull();
    expect(document.querySelector(".animate-pulse")).not.toBeNull();
  });

  /*
   * A query that has GIVEN UP is the other way this page can print a lie, and
   * the harder one: the loading gate closes on its own, this does not.
   *
   * Found by mutation after the loading gate was added — `isLoading` is
   * `isPending && isFetching`, so an errored query is data-less and NOT
   * loading, and it fell straight through the skeleton. The matrix then drew
   * "0 h" on every row and "0 lektioner den tyngsta veckan · 0 h undervisning
   * per läsår" in the header, in the same weight as a measurement, on a school
   * whose network had simply died.
   */
  it.each([
    ["requirements", () => (state.requirements = failed())],
    ["the läsår list", () => (state.years = failed())],
    ["the groups", () => (state.groups = failed())],
    ["the memberships", () => (state.memberships = failed())],
    ["the subjects", () => (state.subjects = failed())],
    // A dead lov query is the one that does not read as zero: it reads as the
    // old overestimate, under a footnote now promising the lov are deducted.
    ["the lov", () => (state.breaks = failed())],
  ])("prints no figure at all when %s could not be fetched", (_which, breakIt) => {
    breakIt();

    render(<RequirementsPage />);

    expect(screen.getByText("loadFailed")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    // The two shapes a zero would have taken.
    expect(screen.queryByText(/^summary\(/)).toBeNull();
    expect(screen.queryByText("0 h")).toBeNull();
  });

  it("does not accuse a school of having no läsår when the list merely failed", () => {
    // The sentence "skapa ett läsår först" is a claim about how the school is
    // set up. A dead request is not evidence for it.
    state.years = failed();

    render(<RequirementsPage />);

    expect(screen.queryByText("noYear")).toBeNull();
    expect(screen.getByText("loadFailed")).toBeTruthy();
  });

  /*
   * What the dialog SENDS, which nothing used to look at.
   *
   * The mutation mocks were built fresh inside the vi.mock factory, so every
   * call landed on a function no test held — the largest block of logic added
   * to this page ran entirely unobserved. It could have sent the period as the
   * empty string, or omitted it, or dropped the recurrence, and all 17 tests
   * stayed green.
   *
   * The empty-string-versus-null distinction is the one worth pinning: the DTO
   * reads `undefined` as "leave it alone" and `null` as "clear it", so an
   * emptied field that arrives as `undefined` makes a period permanent — an
   * admin can enter one and then never take it off.
   */
  const openCell = async (label: string) => {
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(label));
    return user;
  };

  it("sends an untouched period as explicit nulls, keeping the recurrence", async () => {
    render(<RequirementsPage />);
    const user = await openCell("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");

    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledTimes(1);
    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.recurrence).toBe("ODD_WEEKS");
    expect(sent.startDate).toBeNull();
    expect(sent.endDate).toBeNull();
    // Null, not absent: `'startDate' in sent` is the whole distinction, and
    // toBeNull() alone passes on an undefined that was never set.
    expect(Object.hasOwn(sent, "startDate")).toBe(true);
    expect(Object.hasOwn(sent, "endDate")).toBe(true);
  });

  it("sends a period an admin typed, as the dates they typed", async () => {
    render(<RequirementsPage />);
    const user = await openCell("cellLabel(7A|Bild)");

    // The period fields arrive with their own chunk, after the dialog opens.
    fireEvent.change(await screen.findByLabelText("periodFrom"), {
      target: { value: "2027-01-11" },
    });
    fireEvent.change(screen.getByLabelText("periodTo"), {
      target: { value: "2027-06-11" },
    });
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledTimes(1);
    const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.startDate).toBe("2027-01-11");
    expect(sent.endDate).toBe("2027-06-11");
    expect(sent.subjectId).toBe("s-bi");
    expect(sent.studentGroupId).toBe("g-7a");
  });

  it("lets an admin take a period off again", async () => {
    // The case the null mapping exists for. A spring-only course that turns out
    // to run all year has to be able to say so.
    state.requirements = loaded([
      {
        ...requirements[0],
        recurrence: "ALL_WEEKS",
        startDate: "2027-01-11",
        endDate: "2027-06-11",
      },
    ]);
    render(<RequirementsPage />);
    const user = await openCell("cellLabelPeriod(7A|Samhällsorientering|2|60|badgePeriod)");

    expect(((await screen.findByLabelText("periodFrom")) as HTMLInputElement).value).toBe(
      "2027-01-11",
    );
    fireEvent.change(screen.getByLabelText("periodFrom"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("periodTo"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.startDate).toBeNull();
    expect(sent.endDate).toBeNull();
  });

  /*
   * The pupils' own time, which is not the lesson's.
   *
   * The whole design rests on the buffers lying OUTSIDE the teaching: 60
   * minutes with 10 before and 20 after occupies the class for 90 and is still
   * 60 minutes of undervisning. The failure that would look fine on screen is
   * the dialog quietly folding them into minutesPerLesson — every hour figure
   * on the page would then grow, and the timplan would claim teaching the
   * school does not do. So these assert both halves: the buffers arrive, and
   * the lesson length is untouched.
   */
  it("sends the pupils' ombyte and dusch without touching the lesson's length", async () => {
    render(<RequirementsPage />);
    const user = await openCell("cellLabel(7A|Bild)");

    fireEvent.change(screen.getByLabelText("minutesBefore"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("minutesAfter"), { target: { value: "20" } });
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledTimes(1);
    const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.minutesBefore).toBe(10);
    expect(sent.minutesAfter).toBe(20);
    // Numbers, not the strings the form holds: the DTO is @IsInt and a "10"
    // would be a 400 the admin reads as "something went wrong".
    expect(sent.minutesPerLesson).toBe(60);
  });

  it("reads an existing buffer back into the dialog, and lets an admin take it off", async () => {
    // A school that stops showering after idrotten has to be able to say so,
    // and 0 is the only way to say it: the columns are plain integers with a
    // default of 0, so there is no null to clear them with the way a period
    // has one. An omitted key would leave the old 20 standing forever.
    state.requirements = loaded([
      { ...requirements[0], recurrence: "ALL_WEEKS", minutesBefore: 10, minutesAfter: 20 },
    ]);
    render(<RequirementsPage />);
    const user = await openCell("cellLabelSet(7A|Samhällsorientering|2|60)");

    expect((screen.getByLabelText("minutesBefore") as HTMLInputElement).value).toBe("10");
    expect((screen.getByLabelText("minutesAfter") as HTMLInputElement).value).toBe("20");

    fireEvent.change(screen.getByLabelText("minutesBefore"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("minutesAfter"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.minutesBefore).toBe(0);
    expect(sent.minutesAfter).toBe(0);
  });

  it("refuses to save a buffer the database would reject", async () => {
    // `min`/`max` on an <input type="number"> constrain the spinner and
    // nothing else — a typed 90 passes them and comes back as a 400 about a
    // column the admin never named. 0..60 is the CHECK on the column itself.
    render(<RequirementsPage />);
    await openCell("cellLabel(7A|Bild)");

    fireEvent.change(screen.getByLabelText("minutesAfter"), { target: { value: "90" } });
    expect(
      (screen.getByRole("button", { name: "save" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.change(screen.getByLabelText("minutesAfter"), { target: { value: "60" } });
    expect(
      (screen.getByRole("button", { name: "save" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("asks before deleting a post, names it, and deletes only on the confirmation", async () => {
    // The cell dialog's Ta bort used to delete at once; a post is a term of
    // a class's teaching, and the button sits beside Spara.
    render(<RequirementsPage />);
    const user = await openCell("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");
    await user.click(screen.getByRole("button", { name: "delete" }));
    expect(removeMock).not.toHaveBeenCalled();

    const confirm = screen.getByRole("dialog", { name: "deleteTitle(7A · Samhällsorientering)" });
    expect(within(confirm).getByText("deleteBody")).toBeInTheDocument();
    // Avbryt goes back to the post, still open, and nothing is deleted.
    await user.click(within(confirm).getByRole("button", { name: "cancel" }));
    expect(removeMock).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("7A · Samhällsorientering");

    await user.click(screen.getByRole("button", { name: "delete" }));
    await user.click(
      within(screen.getByRole("dialog", { name: /^deleteTitle/ })).getByRole("button", { name: "delete" }),
    );
    expect(removeMock).toHaveBeenCalledWith("r-so");
  });

  it("keeps the hours footnote with the figure it qualifies", () => {
    // A rektor may well put the number in a document. Deleting the caveat
    // leaves a figure that reads more exact than it is, and the
    // aria-describedby is how a screen reader hears the two together at all.
    state.breaks = loaded([HOSTLOV]);
    render(<RequirementsPage />);

    const caveat = screen.getByText("hoursCaveat");
    expect(caveat.id).toBe("requirements-hours-caveat");
    expect(
      screen.getByRole("status").getAttribute("aria-describedby"),
    ).toBe("requirements-hours-caveat");
  });

  it("does not claim the lov are deducted when the school has entered none", () => {
    /*
     * The default state of the feature, and the one the whole change exists to
     * stop lying about. With an empty admin/breaks nothing is deducted, so the
     * figure is the old one — roughly 8-10 weeks high — and the footnote used
     * to promise the deduction underneath it regardless. That is the same
     * silent overstatement the lov model was built to remove, one layer up.
     *
     * Empty is not absent: `loading` and `failed` hold the whole table back, so
     * reaching this text means the list arrived and held nothing.
     */
    state.breaks = loaded([]);
    render(<RequirementsPage />);

    expect(screen.getByText("hoursCaveatNoBreaks").id).toBe(
      "requirements-hours-caveat",
    );
    expect(screen.queryByText("hoursCaveat")).toBeNull();
  });

  it("names the table for a reader who never sees the heading above it", () => {
    // Table navigation lands inside the grid. Without a caption the whole
    // matrix announces as an unnamed table of codes and numbers.
    expect(
      render(<RequirementsPage />).container.querySelector("table > caption"),
    ).toBeTruthy();
  });

  it("still says so once the läsår list has answered and is empty", () => {
    // The other half of the same gate: a loading check that swallows the real
    // empty state trades a false claim for a skeleton that never resolves.
    state.years = loaded([]);
    state.requirements = disabled();
    render(<RequirementsPage />);

    expect(screen.getByText("noYear")).toBeTruthy();
    expect(document.querySelector(".animate-pulse")).toBeNull();
  });
});

/**
 * CSV in and out of the timplan.
 *
 * The export is the half with a way to be quietly wrong: the page holds every
 * year's groups and the picker's own year, and a builder handed the wrong one
 * writes a plausible file for a läsår nobody asked about. So the assertions
 * read the FILE — the real requirementsToCsv runs, only the download is
 * stubbed — rather than checking that a function was called.
 */
const NEXT_YEAR = {
  id: "y2",
  name: "2027/2028",
  isActive: false,
  startDate: "2027-08-16",
  endDate: "2028-06-09",
};

/** A group that exists only in the second läsår, so the two files differ. */
const NEXT_YEAR_GROUP = {
  id: "g-8b",
  academicYearId: "y2",
  name: "8B",
  kind: "CLASS",
  gradeLevel: 8,
};

const NEXT_YEAR_REQUIREMENT: RequirementFixture = {
  ...requirements[0],
  id: "r-next",
  academicYearId: "y2",
  studentGroupId: "g-8b",
  subjectId: "s-bi",
  lessonsPerWeek: 1,
  recurrence: "ALL_WEEKS",
};

/** Puts both läsår on the page, each with a timplan of its own. */
const twoYears = () => {
  state.years = loaded([year, NEXT_YEAR]);
  state.groups = loaded([...groups, NEXT_YEAR_GROUP]);
  state.requirementsByYear = { y1: requirements, y2: [NEXT_YEAR_REQUIREMENT] };
};

const exportButton = () => screen.getByRole("button", { name: "exportButton" });

// Review reproduction (P2 review, lens webb): Skapa timplansposter's
// "Öppna Timplansposter" after generating next year's posts opened the ACTIVE
// year, which shows none of them. The link carries ?year=, read once after
// mount; an id that is no year of the school is ignored.
describe("the ?year= deep link", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("opens the linked läsår rather than the active one", async () => {
    twoYears();
    window.history.replaceState(null, "", "/?year=y2");
    render(<RequirementsPage />);
    expect(await screen.findByText("8B")).toBeInTheDocument();
    expect(screen.queryByText("7A")).not.toBeInTheDocument();
  });

  it("falls back to the active läsår for an id that is no year", async () => {
    twoYears();
    window.history.replaceState(null, "", "/?year=nope");
    render(<RequirementsPage />);
    expect(await screen.findByText("7A")).toBeInTheDocument();
  });

  // Review of #312, LÅG-5: the id stayed in the address and was carried along with the next choice.
  it("takes an id that is no year out of the address, and leaves the rest of it", async () => {
    twoYears();
    window.history.replaceState(null, "", "/?year=nope&other=1");
    render(<RequirementsPage />);
    expect(await screen.findByText("7A")).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe("?other=1"));
  });

  it("leaves a year that exists in the address", async () => {
    twoYears();
    window.history.replaceState(null, "", "/?year=y2");
    render(<RequirementsPage />);
    expect(await screen.findByText("8B")).toBeInTheDocument();
    expect(window.location.search).toBe("?year=y2");
  });

  it("does not judge the address before the läsår list has been read", async () => {
    window.history.replaceState(null, "", "/?year=y2");
    state.years = pending();
    const view = render(<RequirementsPage />);
    expect(window.location.search).toBe("?year=y2");

    twoYears();
    view.rerender(<RequirementsPage />);
    expect(await screen.findByText("8B")).toBeInTheDocument();
    expect(window.location.search).toBe("?year=y2");
  });
});

// Åtgärdsförslag vid vägran: Generera's card of what to change links a spread rule to its post, ?post=<post id>. The post's cell opens once the
// läsår has been read, in the posts this school has for the läsår the page shows; an id that is none of them (another school's, another
// läsår's, a post since removed) opens nothing and says nothing.
describe("the ?post= deep link", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("opens that post's cell, where its rule is", async () => {
    window.history.replaceState(null, "", "/?post=r-so");
    render(<RequirementsPage />);

    expect(await screen.findByRole("dialog")).toHaveTextContent("7A · Samhällsorientering");
  });

  it("writes nothing by itself: the cell shows the stored post, and nothing is created, changed or removed until Spara is pressed", async () => {
    window.history.replaceState(null, "", "/?post=r-so");
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await screen.findByRole("dialog");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(createMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect(removeMock).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(createMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect(removeMock).not.toHaveBeenCalled();
  });

  it("opens it once: a cell that has been closed is not opened again by the page reading the posts again", async () => {
    window.history.replaceState(null, "", "/?post=r-so");
    const user = userEvent.setup();
    const view = render(<RequirementsPage />);
    await screen.findByRole("dialog");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    state.requirements = loaded([...requirements]);
    view.rerender(<RequirementsPage />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is read once in the address too: it is gone from it when the cell opens, the other choices stay, and a reload does not open it again", async () => {
    window.history.replaceState(null, "", "/?post=r-so&subject=s-so");
    const first = render(<RequirementsPage />);
    await screen.findByRole("dialog");

    expect(window.location.search).toBe("?subject=s-so");

    // A reload is a new mount that reads the address as it is now.
    first.unmount();
    render(<RequirementsPage />);
    expect(await screen.findByText("7A")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("takes an id that opens nothing out of the address too, so that it does not stay in it", async () => {
    window.history.replaceState(null, "", "/?post=a-post-of-another-school");
    render(<RequirementsPage />);

    expect(await screen.findByText("7A")).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("opens the cell of the post of the läsår that the link names too", async () => {
    twoYears();
    window.history.replaceState(null, "", "/?year=y2&post=r-next");
    render(<RequirementsPage />);

    expect(await screen.findByRole("dialog")).toHaveTextContent("8B");
  });

  it("opens nothing for an id that is none of this school's posts, and shows no error", async () => {
    window.history.replaceState(null, "", "/?post=a-post-of-another-school");
    render(<RequirementsPage />);

    expect(await screen.findByText("7A")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens nothing for a post of another läsår than the one shown", async () => {
    twoYears();
    window.history.replaceState(null, "", "/?post=r-next");
    render(<RequirementsPage />);

    expect(await screen.findByText("7A")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens nothing before the posts have been read, and then the post's cell once they are", async () => {
    window.history.replaceState(null, "", "/?post=r-so");
    state.requirements = pending();
    const view = render(<RequirementsPage />);
    expect(screen.queryByRole("dialog")).toBeNull();

    state.requirements = loaded(requirements);
    view.rerender(<RequirementsPage />);
    expect(await screen.findByRole("dialog")).toHaveTextContent("7A · Samhällsorientering");
  });

  it("opens the cell when the matrix is drawn, not before the groups and subjects it names have been read", async () => {
    window.history.replaceState(null, "", "/?post=r-so");
    state.groups = pending();
    const view = render(<RequirementsPage />);
    // The posts have been read and the groups have not: a cell opened now would be titled with two empty names.
    expect(screen.queryByRole("dialog")).toBeNull();

    state.groups = loaded(groups);
    view.rerender(<RequirementsPage />);
    expect(await screen.findByRole("dialog")).toHaveTextContent("7A · Samhällsorientering");
  });

  it("opens nothing on a page whose lists could not be read", async () => {
    window.history.replaceState(null, "", "/?post=r-so");
    state.groups = failed();
    render(<RequirementsPage />);

    await expect(screen.findByRole("dialog", {}, { timeout: 250 })).rejects.toThrow();
  });

  it("opens nothing without the parameter", async () => {
    render(<RequirementsPage />);

    expect(await screen.findByText("7A")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Timplan CSV", () => {
  it("has nothing to hand over when the timplan is empty", async () => {
    // Not a disabled-for-the-sake-of-it button: the alternative is a file with
    // a header row and no rows, downloaded without a word of explanation, and
    // an admin who opens that in Excel concludes the export is broken rather
    // than that the year they picked has no timplan.
    state.requirements = loaded([]);
    render(<RequirementsPage />);

    expect(exportButton()).toBeDisabled();

    // And it is the timplan that decides, not the page being empty in general:
    // the groups and subjects are all still there.
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("waits for the staff register before it will write a file", async () => {
    // requirementsToCsv DROPS a row whose teacher the roster cannot name,
    // rather than writing a blank teacher cell — blank means "no teacher" to
    // the importer, and the import updates, so a blank would strip the teacher
    // off a requirement that has one. While `usePeople` is in flight that
    // silently empties the file of every requirement that has a teacher. The
    // page deliberately does not hold the matrix back on people; the wait is
    // paid on this button alone.
    state.people = pending();
    render(<RequirementsPage />);

    expect(exportButton()).toBeDisabled();
    // The matrix itself is not held back — that is the trade being made.
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("exports the timplan of the year the picker is showing", async () => {
    twoYears();
    const user = userEvent.setup();
    render(<RequirementsPage />);

    // The active year first: 7A's two alternating requirements, no 8B.
    await user.click(exportButton());
    // The builder loads at the click: the file follows a moment later.
    await waitFor(() => expect(mockDownloadCsv).toHaveBeenCalledTimes(1));
    const [firstName, firstFile] = mockDownloadCsv.mock.calls[0] as [string, string];
    expect(firstName).toBe("timplansposter.csv");
    expect(firstFile).toContain("7A;SO;2;60;0;0;;;udda;;");
    expect(firstFile).toContain("7A;SL;2;60;0;0;;;jamna;;");
    expect(firstFile).not.toContain("8B");

    // Move the picker to next autumn and ask again. The file has to follow —
    // a builder reading the ACTIVE year, or every requirement the school has,
    // both pass a test that only ever looks at the first download.
    await user.click(screen.getByRole("combobox", { name: "yearLabel" }));
    await user.click(screen.getByRole("option", { name: "2027/2028" }));

    await user.click(exportButton());
    await waitFor(() => expect(mockDownloadCsv).toHaveBeenCalledTimes(2));
    const [, secondFile] = mockDownloadCsv.mock.calls[1] as [string, string];
    expect(secondFile).toContain("8B;BI;1;60;0;0;;;alla;;");
    expect(secondFile).not.toContain("7A");
  });

  it("leaves out a post whose teacher is marked as having a protected identity, whole, and says how many teachers", async () => {
    // Not an empty teacher cell: the importer reads that as "no teacher" and
    // would take the teacher off the post on the way back in.
    state.requirements = loaded([{ ...requirements[0], teacherId: "t-anna" }, requirements[1]]);
    state.people = loaded([
      { id: "t-anna", firstName: "Anna", lastName: "Berg", email: "anna@example.test", role: "TEACHER", isActive: true },
    ] as never);
    marks.rows = [{ userId: "t-anna", source: "MANUAL" }];
    const user = userEvent.setup();
    render(<RequirementsPage />);

    await user.click(exportButton());

    await waitFor(() => expect(mockDownloadCsv).toHaveBeenCalledTimes(1));
    const [, file] = mockDownloadCsv.mock.calls[0] as [string, string];
    expect(file).not.toContain("anna@example.test");
    expect(file.trim().split("\r\n")).toHaveLength(2);
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("heldOut.people"), expect.anything());
  });

  it("says so and downloads nothing when the builder no longer loads", async () => {
    // A deploy since the page opened takes the builder's chunk away: the click
    // answers with the page's error, not with nothing at all.
    vi.doMock("@/lib/requirements-csv-export", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    try {
      const user = userEvent.setup();
      render(<RequirementsPage />);

      await user.click(exportButton());

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("error"));
      expect(mockDownloadCsv).not.toHaveBeenCalled();
    } finally {
      // Vitest applies a doMock or doUnmock at the next import. When two imports overlap, the last one to finish puts this mock back and throws
      // away a doUnmock queued meanwhile, and the tests after this one get the builder that does not load. So nothing may be loading when the
      // mock is taken away, and one import of its own carries that out (and says so here, not in the next test, if it did not).
      await vi.dynamicImportSettled();
      vi.doUnmock("@/lib/requirements-csv-export");
      // Soft: a failure here must not take the place of the one above (an error thrown in a finally replaces the one that was on its way), so that both are said.
      await expect.soft(import("@/lib/requirements-csv-export")).resolves.toHaveProperty("requirementsToCsv");
      // The file's toast is not reset between tests, and later ones assert none.
      (toast.error as Mock).mockClear();
    }
  });

  it("names the year picker, now that it stands among buttons", () => {
    // Its value is the year, so a trigger without a name announces as
    // "2026/2027, combobox" — which of the three controls in that header is
    // anybody's guess. The name is what makes it the year picker.
    render(<RequirementsPage />);

    expect(screen.getByRole("combobox", { name: "yearLabel" })).toBeTruthy();
  });

  it("opens the import dialog, offering the timplan and nothing else", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);

    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "button" }));

    const dialog = await screen.findByRole("dialog");
    // Every other kind has a page of its own, and an import of elever launched
    // from here would land somewhere the admin cannot see the result.
    await user.click(within(dialog).getByRole("combobox", { name: "kindLabel" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "kinds.requirements",
    ]);
  });

  it.each([
    ["people", () => (state.people = pending())],
    ["subjects", () => (state.subjects = pending())],
    ["groups", () => (state.groups = pending())],
    ["requirements", () => (state.requirements = pending())],
  ])("will not export a file while %s is still unknown", (_which, breakIt) => {
    // requirementsToCsv drops any row whose group, subject or teacher it cannot
    // name. A query that has not answered therefore does not produce a smaller
    // file — it produces a plausible one that is missing most of the school,
    // and nothing about it says so afterwards.
    breakIt();

    render(<RequirementsPage />);

    // getByRole, not queryByRole with an if: a lookup that finds nothing has to
    // fail here rather than quietly assert nothing.
    expect(screen.getByRole("button", { name: "exportButton" })).toBeDisabled();
  });

  it("does export once every one of them has answered", () => {
    // The other half. Without it the four above are satisfied by a button that
    // is disabled always, which would be its own bug.
    render(<RequirementsPage />);

    expect(screen.getByRole("button", { name: "exportButton" })).toBeEnabled();
  });

  it("hands the dialog the läsår the page is showing", async () => {
    /*
     * The one place this can regress, and it was unpinned: the whole
     * `academicYearId` prop could be deleted with every other test green.
     *
     * The fixture year is deliberately NOT flagged active here. The page falls
     * back to the first year and draws its matrix; the dialog, left to itself,
     * resolves the ACTIVE year and would find none — so it would tell an admin
     * looking at a full timplan that there is no läsår to import into. With two
     * years and a picker, the same disagreement is quieter and worse: the rows
     * land in a year the admin never opened.
     */
    state.years = loaded([{ ...year, isActive: false }]);
    const user = userEvent.setup();
    render(<RequirementsPage />);

    await user.click(screen.getByRole("button", { name: "button" }));

    const dialog = await screen.findByRole("dialog");
    // This file's translator mock joins values without their keys.
    expect(within(dialog).getByText("importingIntoYear(2026/2027)")).toBeTruthy();
    expect(within(dialog).queryByText("noActiveYear")).toBeNull();
  });

  it("says in the dialog that a row taken out of the file is not taken out of the timplan", async () => {
    // The timplan is the only import that overwrites, which makes it the only
    // one an admin can read as the file REPLACING what was there. Uploading a
    // spreadsheet holding only årskurs 7 removes nothing, and there is no undo
    // to reach for either way.
    const user = userEvent.setup();
    render(<RequirementsPage />);

    await user.click(screen.getByRole("button", { name: "button" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("updatesNotDeletes")).toBeTruthy();
  });
});

/**
 * The behörighet badge and the "kvar" figure beside each candidate.
 *
 * Both are READ, not computed here: the kind comes from the school's
 * qualification rows through the report's own cover rule, and the minutes are
 * the balance the load report already states for that teacher. So the
 * assertions are about which row's facts land beside which name, for THIS
 * cell's subject and group — the failure this guards against is a badge that
 * answers for the wrong subject, or a figure recomputed to a second answer.
 */
/*
 * Lektionslängder. A uniform post must look and save exactly as before — the
 * school that never states a second length sees no change — and a split post
 * (idrott 1 × 80 + 1 × 40) must be shown, named, counted and saved as its
 * lengths, never as count × longest.
 */
describe("Timplan cell dialog: lektionslängder", () => {
  const split = (): RequirementFixture => ({
    ...requirements[0],
    recurrence: "ALL_WEEKS",
    lessonsPerWeek: 2,
    minutesPerLesson: 80,
    lessonLengths: [80, 40],
  });
  const splitLabel =
    "cellLabelLengths(7A|Samhällsorientering|lengthPart(1|80) och lengthPart(1|40))";
  const saveButton = () => screen.getByRole("button", { name: "save" }) as HTMLButtonElement;

  it("shows a split post as its lengths, names each in words, and counts its lessons' minutes", () => {
    state.requirements = loaded([split()]);
    render(<RequirementsPage />);

    const cell = screen.getByLabelText(splitLabel);
    expect(cell).toHaveTextContent("1×80 + 1×40");
    // 43 all-weeks weeks × 120 minutes = 86 h; count × longest would say 114,7.
    expect(hoursFor("7A")).toBe("86 h");
    expect(peakFor("7A")).toBe("2");
  });

  it("keeps a uniform post's cell and save exactly as they were: no list is sent", async () => {
    state.requirements = loaded([{ ...requirements[0], recurrence: "ALL_WEEKS", lessonLengths: [] }]);
    render(<RequirementsPage />);
    const user = userEvent.setup();
    const cell = screen.getByLabelText("cellLabelSet(7A|Samhällsorientering|2|60)");
    expect(cell).toHaveTextContent("2×60");

    await user.click(cell);
    expect(screen.queryByLabelText("lengthMinutes(2)")).toBeNull();
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.lessonsPerWeek).toBe(2);
    expect(sent.minutesPerLesson).toBe(60);
    expect(Object.hasOwn(sent, "lessonLengths")).toBe(false);
  });

  it("adds a second length in one action and saves the canonical list", async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));

    await user.click(screen.getByRole("button", { name: "addLength" }));
    // The new row's minutes take the focus: the one thing still to type.
    expect(screen.getByLabelText("lengthMinutes(2)")).toHaveFocus();
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText("lengthsProblem.INCOMPLETE")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("lengthLessons(1)"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("lengthMinutes(1)"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("lengthMinutes(2)"), { target: { value: "80" } });
    expect(
      screen.getByText("lengthsSummary(2|120|lengthPart(1|80) och lengthPart(1|40))"),
    ).toBeInTheDocument();
    await user.click(saveButton());

    const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
  });

  it("opens a split post as its parts and saves them back unchanged", async () => {
    state.requirements = loaded([split()]);
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(splitLabel));

    expect((screen.getByLabelText("lengthLessons(1)") as HTMLInputElement).value).toBe("1");
    expect((screen.getByLabelText("lengthMinutes(1)") as HTMLInputElement).value).toBe("80");
    expect((screen.getByLabelText("lengthMinutes(2)") as HTMLInputElement).value).toBe("40");
    await user.click(saveButton());

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
  });

  it("makes a split post uniform with an explicit empty list, even at the stored count and longest", async () => {
    state.requirements = loaded([split()]);
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(splitLabel));

    await user.click(screen.getByRole("button", { name: "removeLength(2)" }));
    fireEvent.change(screen.getByLabelText("lessonsPerWeek"), { target: { value: "2" } });
    await user.click(saveButton());

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    // (2, 80) equals the stored scalars: without the [] the gateway's merge
    // would keep the split the admin just removed.
    expect(sent).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [] });
  });

  it("will not save a length off the five-minute grid, and says why", async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
    await user.click(screen.getByRole("button", { name: "addLength" }));
    fireEvent.change(screen.getByLabelText("lengthMinutes(2)"), { target: { value: "42" } });

    expect(screen.getByText("lengthsProblem.OFF_GRID")).toBeInTheDocument();
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("lengthMinutes(2)"), { target: { value: "45" } });
    expect(saveButton().disabled).toBe(false);
  });

  it("offers at most three lengths", async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
    await user.click(screen.getByRole("button", { name: "addLength" }));
    await user.click(screen.getByRole("button", { name: "addLength" }));
    expect(screen.queryByRole("button", { name: "addLength" })).toBeNull();
  });

  it("keeps focus in the dialog when a length is removed: on Lägg till en längd", async () => {
    state.requirements = loaded([split()]);
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(splitLabel));
    await user.click(screen.getByRole("button", { name: "addLength" }));
    // Three lengths: the add button is gone, and comes back with the removal.
    expect(screen.queryByRole("button", { name: "addLength" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "removeLength(3)" }));
    expect(screen.getByRole("button", { name: "addLength" })).toHaveFocus();
    // The keyboard path: the last extra row removed with Enter.
    screen.getByRole("button", { name: "removeLength(2)" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByLabelText("lengthMinutes(2)")).toBeNull();
    expect(screen.getByRole("button", { name: "addLength" })).toHaveFocus();
  });

  it("labels every extra field visibly and lines the rows up under the first pair", async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
    const firstPair = () => (screen.getByLabelText(/^(lessonsPerWeek|lengthLessons\(1\))$/).closest(".grid") as HTMLElement).className;
    // A uniform post: the two columns it always had.
    expect(firstPair()).toContain("grid-cols-2");

    await user.click(screen.getByRole("button", { name: "addLength" }));
    for (const name of ["lengthLessons(2)", "lengthMinutes(2)"]) {
      const input = screen.getByLabelText(name) as HTMLInputElement;
      // A <label> on screen, not an aria-label only a screen reader hears.
      expect([name, input.labels?.length ?? 0, input.getAttribute("aria-label")]).toEqual([name, 1, null]);
    }
    const row = (screen.getByLabelText("lengthLessons(2)").closest(".grid") as HTMLElement).className;
    expect(firstPair()).toBe(row);
  });

  it("announces why save waits from a live region that was there before the row, and ties save to it", async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
    const live = document.getElementById("req-lengths-status");
    expect(live).not.toBeNull();
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveTextContent("");
    // A uniform post's save describes nothing new.
    expect(saveButton()).not.toHaveAttribute("aria-describedby");

    await user.click(screen.getByRole("button", { name: "addLength" }));
    // The same node, now speaking: mounted before, so a screen reader hears it.
    expect(document.getElementById("req-lengths-status")).toBe(live);
    expect(live).toHaveTextContent("lengthsProblem.INCOMPLETE");
    expect(saveButton()).toHaveAttribute("aria-describedby", "req-lengths-status");
  });
});

describe("Timplan cell dialog and the tjänstefördelning policy", () => {
  const openCell = async (label: string) => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(label));
    return user;
  };
  const SO_CELL = "cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)";
  const saveButton = () => screen.getByRole("button", { name: "save" }) as HTMLButtonElement;

  it("keeps the load percentages folded away on a row that counts in full, and sends 100", async () => {
    const user = await openCell(SO_CELL);

    const details = screen.getByText("advanced").closest("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    await user.click(saveButton());

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    // Numbers, always present: the DTO is @IsInt, and the columns have no
    // "leave it alone" value for an omitted key to mean.
    expect(sent.teacherLoadPercent).toBe(100);
    expect(sent.coTeacherLoadPercent).toBe(100);
  });

  it("opens Avancerat on a row that already carries another charge, and sends the edit", async () => {
    state.requirements = loaded([{ ...requirements[0], coTeacherLoadPercent: 50 }]);
    const user = await openCell(SO_CELL);

    expect(screen.getByText("advanced").closest("details")?.open).toBe(true);
    expect((screen.getByLabelText("coTeacherLoadPercent") as HTMLInputElement).value).toBe("50");
    fireEvent.change(screen.getByLabelText("teacherLoadPercent"), { target: { value: "80" } });
    await user.click(saveButton());

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.teacherLoadPercent).toBe(80);
    expect(sent.coTeacherLoadPercent).toBe(50);
  });

  it("will not save a charge outside 0..200, a decimal or an emptied field", async () => {
    await openCell("cellLabel(7A|Bild)");
    const field = screen.getByLabelText("teacherLoadPercent");

    for (const bad of ["250", "-5", "12.5", ""]) {
      fireEvent.change(field, { target: { value: bad } });
      expect(saveButton().disabled).toBe(true);
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText("loadPercentInvalid")).toBeInTheDocument();
    }
    // Both ends of the range are real answers.
    for (const good of ["0", "200"]) {
      fireEvent.change(field, { target: { value: good } });
      expect(saveButton().disabled).toBe(false);
    }
  });

  it("saves a WARN, closes the dialog and keeps the warning above the matrix until dismissed", async () => {
    updateMock.mockResolvedValue({
      ...requirements[0],
      warnings: [
        {
          code: "STAFF_TEACHER_OVER_TARGET",
          params: { role: "TEACHER", minutes: 1200, target: 1000, limit: 1100, tolerance: 10 },
        },
      ],
    });
    const user = await openCell(SO_CELL);
    await user.click(saveButton());

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const banner = screen.getByText("warnedTitle 7A · Samhällsorientering").closest(
      "[role=status]",
    ) as HTMLElement;
    expect(banner).not.toBeNull();

    // Group · subject says which row; the teacher's name is never in it.
    expect(within(banner).getByText("warnedTitle 7A · Samhällsorientering")).toBeInTheDocument();
    expect(
      within(banner).getByText("STAFF_TEACHER_OVER_TARGET(TEACHER|1200|1000|1100|10)"),
    ).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalled();

    await user.click(within(banner).getByRole("button", { name: "warnedDismiss" }));
    expect(screen.queryByText(/warnedTitle/)).not.toBeInTheDocument();
  });

  it("says nothing extra when the save came back with no warnings", async () => {
    updateMock.mockResolvedValue({ ...requirements[0], warnings: [] });
    const user = await openCell(SO_CELL);
    await user.click(saveButton());

    expect(screen.queryByText(/warnedTitle/)).not.toBeInTheDocument();
  });

  it("keeps the dialog open on a REFUSE and names the refusal from the catalogue", async () => {
    createMock.mockRejectedValue(
      new ApiError(409, "Läraren saknar behörighet i Bild för åk 7.", "STAFF_TEACHER_NOT_QUALIFIED", {
        role: "TEACHER",
        subject: "Bild",
        grades: "7",
      }),
    );
    const user = await openCell("cellLabel(7A|Bild)");
    await user.click(saveButton());

    const dialog = screen.getByRole("dialog");
    const alert = within(dialog).getByRole("alert");
    expect(alert).toHaveTextContent("refusedTitle");
    expect(alert).toHaveTextContent("STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Bild|7)");
    // Inline, not a toast: the admin's input is still there to change.
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByText(/warnedTitle/)).not.toBeInTheDocument();
  });

  it("forgets a refusal when another cell is opened", async () => {
    createMock.mockRejectedValueOnce(
      new ApiError(409, "x", "STAFF_TEACHER_OVER_TARGET", { role: "TEACHER" }),
    );
    const user = await openCell("cellLabel(7A|Bild)");
    await user.click(saveButton());
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "cancel" }));
    await user.click(screen.getByLabelText(SO_CELL));
    expect(within(screen.getByRole("dialog")).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("still toasts a 409 that is not the policy's", async () => {
    createMock.mockRejectedValue(new ApiError(409, "Posten finns redan.", "SOMETHING_ELSE"));
    const user = await openCell("cellLabel(7A|Bild)");
    await user.click(saveButton());

    expect(toast.error).toHaveBeenCalledWith("Posten finns redan.");
    expect(within(screen.getByRole("dialog")).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Timplan cell dialog candidates", () => {

  const anna: PersonFixture = {
    id: "t-anna",
    role: "TEACHER",
    firstName: "Anna",
    lastName: "Svensson",
    email: "anna@example.test",
    isActive: true,
    studentGroupId: null,
  };
  const bo: PersonFixture = { ...anna, id: "t-bo", firstName: "Bo", lastName: "Lind", email: "bo@example.test" };
  const cilla: PersonFixture = {
    ...anna,
    id: "t-cilla",
    firstName: "Cilla",
    lastName: "Ek",
    email: "cilla@example.test",
  };
  /** A pupil in 7A: the member whose home class gives Ma71 its grade. */
  const pupil: PersonFixture = {
    id: "p-1",
    role: "STUDENT",
    firstName: "Pelle",
    lastName: "Pupil",
    email: "pelle@example.test",
    isActive: true,
    studentGroupId: "g-7a",
  };

  const qualification = (overrides: Partial<QualificationFixture>): QualificationFixture => ({
    id: "q",
    userId: "t-anna",
    subjectId: "s-so",
    minGradeLevel: 7,
    maxGradeLevel: 9,
    kind: "LEGITIMATION",
    validFrom: null,
    validTo: null,
    note: null,
    ...overrides,
  });

  beforeEach(() => {
    state.people = loaded([anna, bo, cilla, pupil]);
    state.memberships = loaded([{ studentGroupId: "g-ma71", studentId: "p-1" }] as never);
    state.load = loaded({
      teachers: [
        { userId: "t-anna", balanceMinutesPerWeek: 120 },
        { userId: "t-bo", balanceMinutesPerWeek: -30 },
        { userId: "t-cilla", balanceMinutesPerWeek: null },
      ],
    });
    state.qualifications = loaded([
      // Anna: legitimerad i SO för 7–9 — covers 7A.
      qualification({ id: "q-anna-so" }),
      // Bo: behörig i SO men bara 1–6 — does NOT cover 7A.
      qualification({ id: "q-bo-so", userId: "t-bo", kind: "BEHORIG", minGradeLevel: 1, maxGradeLevel: 6 }),
      // Cilla: tillåten i Bild, nothing in SO.
      qualification({ id: "q-cilla-bi", userId: "t-cilla", subjectId: "s-bi", kind: "TILLATEN" }),
    ]);
  });

  const openTeacherPicker = async (cellLabel: string) => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(cellLabel));
    const dialog = screen.getByRole("dialog");
    // The first combobox in the dialog is the teacher's; the co-teacher's and
    // the period's come after it.
    await user.click(within(dialog).getAllByRole("combobox")[0]);
    return user;
  };

  const optionNamed = (name: string) =>
    screen.getAllByRole("option").find((option) => option.textContent?.includes(name));

  it("names each candidate's behörighet for this cell's subject and span, and their minutes left", async () => {
    await openTeacherPicker("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");

    const annaOption = optionNamed("Anna Svensson");
    expect(annaOption?.textContent).toContain("kindLEGITIMATION");
    expect(annaOption?.textContent).toContain("candidateRemaining(120)");

    // Bo's 1–6 does not reach åk 7, so the row counts as unqualified here —
    // and the report has him over his mål.
    const boOption = optionNamed("Bo Lind");
    expect(boOption?.textContent).toContain("candidateUnqualified");
    expect(boOption?.textContent).not.toContain("kindBEHORIG");
    expect(boOption?.textContent).toContain("candidateOver(30)");

    // Cilla has a behörighet, in another subject: unqualified for SO, no mål.
    const cillaOption = optionNamed("Cilla Ek");
    expect(cillaOption?.textContent).toContain("candidateUnqualified");
    expect(cillaOption?.textContent).toContain("candidateNoTarget");

    // The unassigned option carries no badge at all.
    expect(optionNamed("notAssigned")?.textContent).toBe("notAssigned");
  });

  it("answers for the cell's own subject: the same teacher reads differently under Bild", async () => {
    await openTeacherPicker("cellLabel(7A|Bild)");

    expect(optionNamed("Cilla Ek")?.textContent).toContain("kindTILLATEN");
    expect(optionNamed("Anna Svensson")?.textContent).toContain("candidateUnqualified");
  });

  it("asks for the derived rows and badges by them: a subject that takes its behörighet from another counts the source's teachers", async () => {
    // Behörighet som i ett annat ämne. The gateway's rule makes a row held in the source subject count for
    // the subject that uses it, and hands it over with `?inherited=true`, marked viaSubjectId and with the
    // using subject's id. Bo holds "SO" 7–9 elsewhere; for this cell's subject, the derived row says so.
    state.qualifications = loaded([
      qualification({ id: "q-anna-so" }),
      { ...qualification({ id: "q-bo-src:s-so", userId: "t-bo", kind: "BEHORIG", minGradeLevel: 7, maxGradeLevel: 9 }), viaSubjectId: "s-src" } as never,
    ]);

    await openTeacherPicker("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");

    expect(optionNamed("Bo Lind")?.textContent).toContain("kindBEHORIG");
    expect(optionNamed("Bo Lind")?.textContent).not.toContain("candidateUnqualified");
    // The page asked the way a screen that judges must: with the school's list and the derived rows.
    expect(state.qualificationAsks.length).toBeGreaterThan(0);
    expect(state.qualificationAsks.every((ask) => ask[0] === null && JSON.stringify(ask[1]) === '{"inherited":true}')).toBe(true);
  });

  it("gives a teaching group the span of its members' home classes", async () => {
    // Ma71 has no year of its own; its one member sits in 7A, so it is åk 7
    // and Bo's 1–6 still falls short while Anna's 7–9 covers it.
    await openTeacherPicker("cellLabel(Ma71|Samhällsorientering)");

    expect(optionNamed("Anna Svensson")?.textContent).toContain("kindLEGITIMATION");
    expect(optionNamed("Bo Lind")?.textContent).toContain("candidateUnqualified");
  });

  /*
   * Next year before its activation. Ma81 is a teaching group of next year
   * whose one member still has this year's 7A as home class — the activation
   * moves her to next year's 8A, and the gateway's load report already reads
   * her there. Without the overlay Ma81 has no member in any class of its
   * year, so it gets no span and every behörighet in SO covers it: Bo's 1–6
   * would read as fine for an åk 8 group.
   */
  describe("next year, before its activation", () => {
    const nextYear = {
      id: "y2",
      name: "2027/2028",
      isActive: false,
      predecessorId: "y1",
      startDate: "2027-08-16",
      endDate: "2028-06-09",
    };
    beforeEach(() => {
      state.years = loaded([{ ...year, predecessorId: null }, nextYear] as never);
      state.groups = loaded([
        ...groups,
        { id: "g-8a", academicYearId: "y2", name: "8A", kind: "CLASS", gradeLevel: 8 },
        { id: "g-ma81", academicYearId: "y2", name: "Ma81", kind: "TEACHING_GROUP", gradeLevel: null },
      ]);
      state.memberships = loaded([{ studentGroupId: "g-ma81", studentId: "p-1" }] as never);
      state.requirementsByYear = { y1: requirements, y2: [] };
      state.rosters = {
        academicYearId: "y2",
        basis: "PROJECTED",
        homeClasses: [{ studentId: "p-1", studentGroupId: "g-8a" }],
        counts: { moved: 1, graduates: 0, unplaced: 0 },
        membershipsOutOfDate: { missing: 0, stale: 0 },
      };
      window.history.replaceState(null, "", "/?year=y2");
    });
    afterEach(() => window.history.replaceState(null, "", "/"));

    it("gives a teaching group the span of the class its members move into", async () => {
      await openTeacherPicker("cellLabel(Ma81|Samhällsorientering)");

      expect(state.rostersAskedFor).toContain("y2");
      expect(optionNamed("Anna Svensson")?.textContent).toContain("kindLEGITIMATION");
      expect(optionNamed("Bo Lind")?.textContent).toContain("candidateUnqualified");
    });

    it("reads Ma81 as yearless without the overlay — the case the overlay exists for", async () => {
      state.rosters = null;
      await openTeacherPicker("cellLabel(Ma81|Samhällsorientering)");

      expect(optionNamed("Bo Lind")?.textContent).toContain("kindBEHORIG");
    });

    it("asks for no rosters while this year is on screen", () => {
      window.history.replaceState(null, "", "/");
      render(<RequirementsPage />);

      expect(state.rostersAskedFor.every((id) => id === null)).toBe(true);
    });

    /*
     * Next year tioårig while this year is not (SFS 2025:729). A behörighet is
     * stated in NIOARIG, so a cell is judged through the numbering of the year
     * in the picker — the one thing these two years do not share. Both own a
     * "7A": this year's is the NIOARIG 7 Anna's 7–9 covers, next year's a new
     * cohort, the NIOARIG 6 only Bo's 1–6 reaches. Pia's 8B rolls into next
     * year's 10B, the NIOARIG 9, and takes her maths group Ma10 with her.
     */
    describe("when next year is tioårig", () => {
      const tioarigNext = {
        ...nextYear,
        name: "2028/2029",
        startDate: "2028-08-14",
        endDate: "2029-06-08",
        gradeNumbering: "TIOARIG",
      };
      const pia: PersonFixture = {
        ...pupil,
        id: "p-2",
        firstName: "Pia",
        email: "pia@example.test",
        studentGroupId: "g-8b",
      };

      beforeEach(() => {
        state.years = loaded([{ ...year, predecessorId: null }, tioarigNext] as never);
        state.groups = loaded([
          ...groups,
          { id: "g-8b", academicYearId: "y1", name: "8B", kind: "CLASS", gradeLevel: 8 },
          { id: "g-next-7a", academicYearId: "y2", name: "7A", kind: "CLASS", gradeLevel: 7 },
          { id: "g-next-10b", academicYearId: "y2", name: "10B", kind: "CLASS", gradeLevel: 10 },
          { id: "g-ma10", academicYearId: "y2", name: "Ma10", kind: "TEACHING_GROUP", gradeLevel: null },
        ]);
        state.people = loaded([anna, bo, cilla, pupil, pia]);
        state.memberships = loaded([{ studentGroupId: "g-ma10", studentId: "p-2" }] as never);
        state.rosters = {
          academicYearId: "y2",
          basis: "PROJECTED",
          homeClasses: [{ studentId: "p-2", studentGroupId: "g-next-10b" }],
          counts: { moved: 1, graduates: 0, unplaced: 0 },
          membershipsOutOfDate: { missing: 0, stale: 0 },
        };
      });

      it("judges next year's 7A in next year's numbering: Bo's 1–6 reaches it, Anna's 7–9 does not", async () => {
        await openTeacherPicker("cellLabel(7A|Samhällsorientering)");

        expect(optionNamed("Bo Lind")?.textContent).toContain("kindBEHORIG");
        expect(optionNamed("Anna Svensson")?.textContent).toContain("candidateUnqualified");
      });

      it("judges this year's 7A beside it as the nine-year 7 it is", async () => {
        window.history.replaceState(null, "", "/");
        await openTeacherPicker("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");

        expect(optionNamed("Anna Svensson")?.textContent).toContain("kindLEGITIMATION");
        expect(optionNamed("Bo Lind")?.textContent).toContain("candidateUnqualified");
      });

      it("gives Ma10 the span of the 10B its member moves into, read as the NIOARIG 9", async () => {
        // Raw, 10 is past Anna's 7–9; without the overlay Ma10 would be
        // yearless and Bo's 1–6 would cover it too.
        await openTeacherPicker("cellLabel(Ma10|Samhällsorientering)");

        expect(optionNamed("Anna Svensson")?.textContent).toContain("kindLEGITIMATION");
        expect(optionNamed("Bo Lind")?.textContent).toContain("candidateUnqualified");
      });
    });
  });

  /*
   * A tioårig läsår in the picker (SFS 2025:729). A behörighet is stated in
   * NIOARIG for good (grade-numbering.ts), and a TIOARIG läsår's classes are
   * one higher than the same children in it: its 10A is the 9 Anna's 7–9 was
   * written for, and its 7A the 6 that only Bo's 1–6 reaches. The page hands
   * the year's numbering on with its bounds (yearBounds) and the span stays
   * the class's own; the cover rule reads it over. The badge names a kind and
   * never a grade, so nothing here is said in the other numbering.
   */
  describe("in a tioårig läsår", () => {
    const tioarigYear = { ...year, name: "2028/2029", startDate: "2028-08-14", endDate: "2029-06-08" };
    const tenA = { id: "g-10a", academicYearId: "y1", name: "10A", kind: "CLASS", gradeLevel: 10 };

    it("badges 10A by Anna's 7–9 and leaves Bo's 1–6 short of it", async () => {
      state.years = loaded([{ ...tioarigYear, gradeNumbering: "TIOARIG" }] as never);
      state.groups = loaded([...groups, tenA]);
      await openTeacherPicker("cellLabel(10A|Samhällsorientering)");

      expect(optionNamed("Anna Svensson")?.textContent).toContain("kindLEGITIMATION");
      expect(optionNamed("Bo Lind")?.textContent).toContain("candidateUnqualified");
    });

    it("reads 7A as the NIOARIG 6: Bo's 1–6 covers it and Anna's 7–9 does not", async () => {
      state.years = loaded([{ ...tioarigYear, gradeNumbering: "TIOARIG" }] as never);
      await openTeacherPicker("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");

      expect(optionNamed("Bo Lind")?.textContent).toContain("kindBEHORIG");
      expect(optionNamed("Anna Svensson")?.textContent).toContain("candidateUnqualified");
      // The minutes are the report's, whatever the numbering.
      expect(optionNamed("Anna Svensson")?.textContent).toContain("candidateRemaining(120)");
    });

    it("reads Ma71 through its member's 7A the same way", async () => {
      state.years = loaded([{ ...tioarigYear, gradeNumbering: "TIOARIG" }] as never);
      await openTeacherPicker("cellLabel(Ma71|Samhällsorientering)");

      expect(optionNamed("Bo Lind")?.textContent).toContain("kindBEHORIG");
      expect(optionNamed("Anna Svensson")?.textContent).toContain("candidateUnqualified");
    });

    it("leaves a nine-year läsår's 10A, specialskolans åk 10, outside Anna's 7–9", async () => {
      state.years = loaded([{ ...year, gradeNumbering: "NIOARIG" }] as never);
      state.groups = loaded([...groups, tenA]);
      await openTeacherPicker("cellLabel(10A|Samhällsorientering)");

      expect(optionNamed("Anna Svensson")?.textContent).toContain("candidateUnqualified");
      expect(optionNamed("Bo Lind")?.textContent).toContain("candidateUnqualified");
    });
  });

  it("shows no behörighet badge at all for a school that has recorded none, but still the minutes", async () => {
    state.qualifications = loaded([]);
    await openTeacherPicker("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");

    const annaOption = optionNamed("Anna Svensson");
    expect(annaOption?.textContent).not.toContain("kind");
    expect(annaOption?.textContent).not.toContain("candidateUnqualified");
    expect(annaOption?.textContent).toContain("candidateRemaining(120)");
  });

  /*
   * The order, which the admin asked for: names arrive by surname, so
   * "Saknar behörighet" and "Legitimation" alternated and the one legitimerad
   * teacher sat mid-list. Bild in 7A: Bo behörig, Cilla tillåten (the
   * fixture's), Anna nothing — the roster's Anna, Bo, Cilla turned over.
   */
  describe("the order", () => {
    const NAMES = ["Anna Svensson", "Bo Lind", "Cilla Ek"];
    const listed = () =>
      screen.getAllByRole("option").map((option) => NAMES.find((name) => option.textContent?.includes(name)) ?? option.textContent);

    beforeEach(() => {
      state.qualifications = loaded([
        qualification({ id: "q-anna-so" }),
        qualification({ id: "q-bo-bi", userId: "t-bo", subjectId: "s-bi", kind: "BEHORIG" }),
        qualification({ id: "q-cilla-bi", userId: "t-cilla", subjectId: "s-bi", kind: "TILLATEN" }),
      ]);
    });

    it("lists the strongest behörighet for the cell first, as Föreslå lärare ranks it", async () => {
      await openTeacherPicker("cellLabel(7A|Bild)");
      expect(listed()).toEqual(["notAssigned", "Bo Lind", "Cilla Ek", "Anna Svensson"]);
    });

    it("orders by the cell's own subject: under SO it is Anna who comes first", async () => {
      await openTeacherPicker("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");
      expect(listed()).toEqual(["notAssigned", "Anna Svensson", "Bo Lind", "Cilla Ek"]);
    });

    it("keeps the roster's order for a school that has recorded no behörighet", async () => {
      state.qualifications = loaded([]);
      await openTeacherPicker("cellLabel(7A|Bild)");
      expect(listed()).toEqual(["notAssigned", "Anna Svensson", "Bo Lind", "Cilla Ek"]);
    });

    it("is still chosen from the keyboard, and the medlärare's list is the same order without the lärare", async () => {
      render(<RequirementsPage />);
      const user = userEvent.setup();
      await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
      // Radix aria-hides the dialog while a list is open: take both triggers first.
      const lead = screen.getByRole("combobox", { name: "teacher" });
      const co = screen.getByRole("combobox", { name: "coTeacher" });

      // Enter opens on Ej tilldelad; one arrow down is the strongest candidate.
      lead.focus();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("listbox")).toBeInTheDocument();
      await user.keyboard("{ArrowDown}{Enter}");
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(lead).toHaveTextContent("Bo Lind");
      // The trigger repeats the chosen line, badge words and all.
      expect(lead).toHaveTextContent("kindBEHORIG");

      // Typing a name still finds it wherever the order put it: the option's
      // text starts with the name, the badge after it.
      lead.focus();
      await user.keyboard("{Enter}");
      await user.keyboard("Anna");
      await user.keyboard("{Enter}");
      expect(lead).toHaveTextContent("Anna Svensson");

      await user.click(co);
      expect(listed()).toEqual(["notAssigned", "Bo Lind", "Cilla Ek"]);
    });
  });

  it("says the badge is a note and not a gate, in the dialog itself", async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
    expect(within(screen.getByRole("dialog")).getByText("candidateHint")).toBeTruthy();
  });
});

/**
 * Mål mode: the year's lokal timplan laid over the matrix.
 *
 * Its own fixture, all-weeks posts only, so every figure is its face value
 * per standardvecka and the cell texts can be asserted exactly — the
 * standardvecka weight of odd weeks is lib/timplan-planned.ts's and pinned by
 * its contract test. 7A follows a DECIDED plan for åk 7 that asks:
 *
 *   SO    180 min/vecka   planned 3 × 60 = 180   on target
 *   Slöjd  60 min/vecka   planned 1 × 40 =  40   20 under (amber)
 *   Bild   60 min/vecka   no post          =   0   unplanned (red)
 *   Övrigt  —             no post                  no target, the plain plus
 *
 * 7A's total is therefore 220 of 300 min/vecka, and one line of three is on
 * target (the roster is empty, so "covered" is the class's own posts).
 */
describe("Timplansposter in Mål mode", () => {
  const targetRequirements: RequirementFixture[] = [
    { ...requirements[0], id: "r-so", lessonsPerWeek: 3, recurrence: "ALL_WEEKS" },
    { ...requirements[1], id: "r-sl", lessonsPerWeek: 1, minutesPerLesson: 40, recurrence: "ALL_WEEKS" },
  ];
  const plan = (status: "DRAFT" | "DECIDED"): PlanFixture => ({
    id: "p-7",
    name: "Grundskola 2026",
    status,
    entries: [
      { id: "e-so", subjectId: "s-so", gradeLevel: 7, minutesPerWeek: 180, note: null },
      { id: "e-sl", subjectId: "s-sl", gradeLevel: 7, minutesPerWeek: 60, note: null },
      { id: "e-bi", subjectId: "s-bi", gradeLevel: 7, minutesPerWeek: 60, note: null },
    ],
  });
  const attach = (status: "DRAFT" | "DECIDED") => {
    state.yearTimplans = loaded([
      { gradeLevel: 7, localTimplanId: "p-7", planName: "Grundskola 2026", planStatus: status },
    ]);
    state.planDetails = { data: [plan(status)], isError: false };
  };

  const cellOf = (subjectName: string) =>
    within(screen.getByText("7A").closest("tr")!)
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-label")?.includes(`|${subjectName}`))!;

  /** Presses the toggle and waits for the lazily loaded module to paint. */
  const enterTargetMode = async () => {
    await userEvent.click(screen.getByRole("button", { name: "target.toggle" }));
    await screen.findByText("target.legend");
  };

  beforeEach(() => {
    state.requirements = loaded(targetRequirements);
    attach("DECIDED");
  });
  // Ämne writes ?subject=, which the next render would read.
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("is off until pressed, and says so through aria-pressed", async () => {
    render(<RequirementsPage />);
    const toggle = screen.getByRole("button", { name: "target.toggle" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("180 / 180")).not.toBeInTheDocument();
    expect(screen.getByText("3×60")).toBeInTheDocument();

    await enterTargetMode();
    expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  it("paints each class cell planned / target, with the difference under it", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();

    expect(within(cellOf("Samhällsorientering")).getByText("180 / 180")).toBeInTheDocument();
    expect(within(cellOf("Slöjd")).getByText("40 / 60")).toBeInTheDocument();
    expect(within(cellOf("Slöjd")).getByText("−20")).toBeInTheDocument();
    // A cell the plan asks for and nothing plans is no longer a quiet plus.
    expect(within(cellOf("Bild")).getByText("0 / 60")).toBeInTheDocument();
    // No target and no post: still the plus that adds one.
    expect(cellOf("Övrigt").textContent).toBe("");
  });

  // Review reproduction (P2 review, lens webb): Mål mode dropped the
  // recurrence badge, so an odd-weeks 3 × 60 read as an unexplained "90 / 180".
  it("keeps a weighted post's badge under its figures, so 90 / 180 says why", async () => {
    state.requirements = loaded([
      { ...targetRequirements[0]!, recurrence: "ODD_WEEKS" },
      targetRequirements[1]!,
    ]);
    render(<RequirementsPage />);
    await enterTargetMode();
    expect(within(cellOf("Samhällsorientering")).getByText("90 / 180")).toBeInTheDocument();
    expect(within(cellOf("Samhällsorientering")).getByText("badgeOdd")).toBeInTheDocument();
  });

  it("says under in amber and unplanned in red, and says both in words too", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();

    expect(cellOf("Slöjd").className).toContain("bg-warning/15");
    expect(cellOf("Bild").className).toContain("border-destructive");
    expect(cellOf("Samhällsorientering").className).toContain("bg-accent/70");
    // The accessible name keeps what the cell is and adds the verdict.
    expect(cellOf("Slöjd")).toHaveAttribute(
      "aria-label",
      "cellLabelSet(7A|Slöjd|1|40). target.cellUnder(40|60|20|-20)",
    );
    expect(cellOf("Bild")).toHaveAttribute(
      "aria-label",
      "cellLabel(7A|Bild). target.cellUnplanned(0|60|60|-60)",
    );
  });

  it("adds a total column and a classes' total row in min/vecka and hours", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();

    expect(within(matrix()).getByRole("columnheader", { name: "target.totalHeader" })).toBeInTheDocument();
    const row = screen.getByText("7A").closest("tr")!;
    // 220 of 300 per week; over the year's 43 teaching weeks 157,7 of 215 h.
    expect(within(row).getByText("220 / 300")).toBeInTheDocument();
    expect(within(row).getByText("157,7 h / 215 h")).toBeInTheDocument();
    // The year's hours stay the last column, where they were.
    expect(hoursFor("7A")).toBe("157,7 h");

    const totals = within(matrix()).getByRole("rowheader", { name: "target.totalsRow" }).closest("tr")!;
    expect(within(totals).getByText("180 / 180")).toBeInTheDocument();
    expect(within(totals).getByText("0 / 60")).toBeInTheDocument();
    expect(screen.getByText("target.total(220|300|157,7 h|215 h)")).toBeInTheDocument();
  });

  it("under Ämne counts the total column, the classes' row and the line above on the subject's own cells", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await enterTargetMode();
    await user.click(screen.getByRole("combobox", { name: "subjectFilter.label" }));
    await user.click(screen.getByRole("option", { name: "Slöjd" }));

    const row = screen.getByText("7A").closest("tr")!;
    // Slöjd's 1 × 40 against its 60, not 7A's 220 / 300: in the cell and in the total beside it.
    expect(within(row).getAllByText("40 / 60")).toHaveLength(2);
    // 40 min × 43 weeks = 28,7 h of 60 × 43 = 43 h.
    expect(within(row).getByText("28,7 h / 43 h")).toBeInTheDocument();
    expect(within(row).queryByText("220 / 300")).toBeNull();
    expect(hoursFor("7A")).toBe("28,7 h");

    const totals = within(matrix()).getByRole("rowheader", { name: "target.totalsRow" }).closest("tr")!;
    expect(within(totals).getAllByText("40 / 60")).toHaveLength(2);
    expect(screen.getByText("target.totalSubject(Slöjd|40|60|28,7 h|43 h)")).toBeInTheDocument();
    expect(screen.queryByText(/^target\.total\(/)).toBeNull();
  });

  it("under Ämne says a subject the plan gives no minutes has no target, not that no årskurs follows a plan", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await enterTargetMode();
    await user.click(screen.getByRole("combobox", { name: "subjectFilter.label" }));
    await user.click(screen.getByRole("option", { name: "Övrigt" }));

    expect(screen.getByText("target.totalSubjectNoTarget(Övrigt|0|0 h)")).toBeInTheDocument();
    // 7A has no Övrigt post and no cell at all: its total is a dash, as a teaching group's always was.
    await user.click(screen.getByRole("checkbox", { name: "subjectFilter.withoutPosts" }));
    expect(within(screen.getByText("7A").closest("tr")!).getByText("—")).toBeInTheDocument();
  });

  // Review #297, MEDEL-1: Mentorstid read "0 min/vecka planerat … Ingen klass har ett mål"
  // under a header saying 19,4 h.
  it("under Ämne says a subject that is not teaching time has no line in the timplan, not 0 planned", async () => {
    state.subjects = loaded([
      ...subjects,
      { id: "s-mt", name: "Mentorstid", code: "MEN", color: "#64748b", requiredRoomTypeId: null, nationalCode: null, countsTowardTimplan: false },
    ]);
    state.requirements = loaded([
      ...targetRequirements,
      { ...requirements[0]!, id: "r-mt", subjectId: "s-mt", lessonsPerWeek: 1, minutesPerLesson: 30, recurrence: "ALL_WEEKS" },
    ]);
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await enterTargetMode();
    await user.click(screen.getByRole("combobox", { name: "subjectFilter.label" }));
    await user.click(screen.getByRole("option", { name: "Mentorstid" }));

    expect(screen.getByText("target.totalSubjectNotCounted(Mentorstid)")).toBeInTheDocument();
    expect(screen.queryByText(/totalSubjectNoTarget/)).toBeNull();
    // The row keeps its post and its hours; the total column says why it has no figure.
    const row = screen.getByText("7A").closest("tr")!;
    expect(within(row).getByText("1×30")).toBeInTheDocument();
    expect(hoursFor("7A")).toBe("21,5 h");
    expect(within(row).getByText("target.totalNotCounted")).toBeInTheDocument();
    expect(within(row).queryByText("0 / —")).toBeNull();
    const totals = within(matrix()).getByRole("rowheader", { name: "target.totalsRow" }).closest("tr")!;
    expect(within(totals).getByText("target.totalNotCounted")).toBeInTheDocument();
  });

  // Review #297, LÅG-1, and the coordinator's decision: a class with a target
  // and no post was hidden while the classes' row counted its target.
  it("under Ämne shows a class with a target in the subject and no post, so the rows add up to the classes' row", async () => {
    state.groups = loaded([...groups, { id: "g-7b", academicYearId: "y1", name: "7B", kind: "CLASS", gradeLevel: 7 }]);
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await enterTargetMode();
    await user.click(screen.getByRole("combobox", { name: "subjectFilter.label" }));
    await user.click(screen.getByRole("option", { name: "Samhällsorientering" }));

    // 7B has no SO post: its empty cell shows the post that is missing.
    const seven = screen.getByText("7B").closest("tr")!;
    expect(within(seven).getAllByText("0 / 180")).toHaveLength(2);
    expect(within(screen.getByText("7A").closest("tr")!).getAllByText("180 / 180")).toHaveLength(2);
    const totals = within(matrix()).getByRole("rowheader", { name: "target.totalsRow" }).closest("tr")!;
    // 180 + 0 of 180 + 180: the column adds up to its total.
    expect(within(totals).getAllByText("180 / 360")).toHaveLength(2);
    expect(screen.getByText(/^target\.totalSubject\(Samhällsorientering\|180\|360\|/)).toBeInTheDocument();
    // Ma71 has no SO post and no target: not shown.
    expect(screen.queryByText("Ma71")).toBeNull();
    // The column says it is the subject's, and the class's whole coverage is not on its row.
    expect(within(matrix()).getByRole("columnheader", { name: "target.totalHeaderSubject" })).toBeInTheDocument();
    expect(within(seven).queryByRole("link")).toBeNull();

    // Without Mål mode the rule is as before: 7B has no post, so it is not a row.
    await user.click(screen.getByRole("button", { name: "target.toggle" }));
    expect(screen.queryByText("7B")).toBeNull();
  });

  it("gives a class a Täckning pill linking to its coverage, and a teaching group none", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();

    const pill = screen.getByRole("link", { name: "target.pillLabel(7A|1|3)" });
    expect(pill).toHaveTextContent("1/3");
    expect(pill).toHaveAttribute("href", "/admin/timplan/tackning?year=y1&group=g-7a");
    expect(within(screen.getByText("Ma71").closest("tr")!).queryByRole("link")).toBeNull();
  });

  it("leaves a teaching group's cells as they were", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();
    const ma71 = within(screen.getByText("Ma71").closest("tr")!).getAllByRole("button");
    expect(ma71.every((button) => !button.getAttribute("aria-label")?.includes("target."))).toBe(true);
  });

  it("marks a draft plan as not decided, in the notice and on the pill", async () => {
    attach("DRAFT");
    render(<RequirementsPage />);
    await enterTargetMode();

    expect(screen.getByText("target.draft(Grundskola 2026|target.grade(7))")).toBeInTheDocument();
    const pill = screen.getByRole("link", { name: "target.pillLabelDraft(7A|1|3)" });
    expect(pill).toHaveTextContent("target.pillDraft");
  });

  it("says which årskurs follows no plan, and judges nothing against one", async () => {
    state.yearTimplans = loaded([]);
    state.planDetails = { data: [], isError: false };
    render(<RequirementsPage />);
    await enterTargetMode();

    expect(screen.getByText("target.unattached(target.grade(7))")).toBeInTheDocument();
    // No target is the app's one empty glyph, the em dash (design overhaul 2026-10-11).
    expect(within(cellOf("Samhällsorientering")).getByText("180 / —")).toBeInTheDocument();
    expect(screen.getByText("target.pillNoPlan")).toBeInTheDocument();
  });

  it("links the no-plan notice to the Timplan page, where a plan is chosen, rather than naming it", async () => {
    // Webbgenomgången 2026-10-07: "Välj en under Timplan per årskurs på
    // sidan Timplan" was plain text.
    state.yearTimplans = loaded([]);
    state.planDetails = { data: [], isError: false };
    render(<RequirementsPage />);
    await enterTargetMode();

    const notice = screen.getByText("target.unattached(target.grade(7))");
    expect(within(notice).getByRole("link", { name: "target.choosePlan" })).toHaveAttribute("href", "/admin/timplan");
  });

  it("waits for the roster before it judges a class by its pupils", async () => {
    state.people = pending();
    render(<RequirementsPage />);
    await userEvent.click(screen.getByRole("button", { name: "target.toggle" }));

    expect(await screen.findByText("target.loading")).toBeInTheDocument();
    expect(screen.queryByText("180 / 180")).not.toBeInTheDocument();
  });

  it("says the targets could not be read, and paints no cell from half the data", async () => {
    state.planDetails = { data: undefined, isError: true };
    render(<RequirementsPage />);
    await userEvent.click(screen.getByRole("button", { name: "target.toggle" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("target.failed");
    expect(screen.getByText("3×60")).toBeInTheDocument();
  });

  // The children of an ämnesgrupp are one line with it, as the gateway reads
  // them and P1 does: a plan's NO is met by Biologi and Fysik. The page joins
  // the national list's parentCode onto its subjects; without it each child
  // is a line of its own with no entry, and NO reads unplanned.
  describe("with the subjects of an ämnesgrupp", () => {
    const children = [
      { id: "s-bio", name: "Biologi", code: "BIO", color: "#16a34a", requiredRoomTypeId: null, nationalCode: "BI", countsTowardTimplan: true },
      { id: "s-fys", name: "Fysik", code: "FYS", color: "#2563eb", requiredRoomTypeId: null, nationalCode: "FY", countsTowardTimplan: true },
      { id: "s-nog", name: "Naturorienterande ämnen", code: "NOG", color: "#9333ea", requiredRoomTypeId: null, nationalCode: "NO", countsTowardTimplan: true },
    ];
    const national = {
      versions: [] as unknown[],
      subjects: [
        { code: "NO", name: "Naturorienterande ämnen", parentCode: null, isGroup: true },
        { code: "BI", name: "Biologi", parentCode: "NO", isGroup: false },
        { code: "FY", name: "Fysik", parentCode: "NO", isGroup: false },
      ],
    };
    beforeEach(() => {
      state.subjects = loaded([...subjects, ...children]);
      state.requirements = loaded([
        { ...requirements[0]!, id: "r-bio", subjectId: "s-bio", lessonsPerWeek: 1, minutesPerLesson: 45, recurrence: "ALL_WEEKS" },
        { ...requirements[0]!, id: "r-fys", subjectId: "s-fys", lessonsPerWeek: 1, minutesPerLesson: 45, recurrence: "ALL_WEEKS" },
      ]);
      state.planDetails = {
        data: [{ ...plan("DECIDED"), entries: [{ id: "e-nog", subjectId: "s-nog", gradeLevel: 7, minutesPerWeek: 90, note: null }] }],
        isError: false,
      };
    });

    it("meets a target on NO with posts on Biologi and Fysik, each cell saying the line it is on", async () => {
      state.national = loaded(national);
      render(<RequirementsPage />);
      await enterTargetMode();
      // The cells are painted a render after the legend.
      await waitFor(() =>
        expect(cellOf("Biologi")).toHaveAttribute(
          "aria-label",
          "cellLabelSet(7A|Biologi|1|45). target.cellMet(90|90|0|0) target.cellParts(Fysik, Naturorienterande ämnen)",
        ),
      );
      expect(within(cellOf("Biologi")).getByText("45 / —")).toBeInTheDocument();
      expect(within(cellOf("Biologi")).getByText("target.tagParts")).toBeInTheDocument();
      expect(cellOf("Fysik").className).toContain("bg-accent/70");
      expect(within(cellOf("Naturorienterande ämnen")).getByText("0 / 90")).toBeInTheDocument();
    });

    // Review #297, MEDEL-1: under Ämne, Biologi read "45 / —" and "Ingen klass
    // har ett mål i ämnet" beside a cell saying its line, NO, is met.
    it("under Ämne gives a part the line's figures and says which line, with the other parts", async () => {
      state.national = loaded(national);
      const user = userEvent.setup();
      render(<RequirementsPage />);
      await enterTargetMode();
      await waitFor(() => expect(cellOf("Biologi")).toHaveAttribute("aria-label", expect.stringContaining("target.cellMet")));
      await user.click(screen.getByRole("combobox", { name: "subjectFilter.label" }));
      await user.click(screen.getByRole("option", { name: "Biologi" }));

      // The line: Biologi's 45 and Fysik's 45 against NO's 90, over 43 weeks.
      expect(
        screen.getByText(
          "target.subjectLine(Biologi|Fysik, Naturorienterande ämnen|NO) target.lineFigures(90|90|64,5 h|64,5 h)",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/totalSubjectNoTarget/)).toBeNull();
      const row = screen.getByText("7A").closest("tr")!;
      // The cell is Biologi's own 45 with "delar"; the total beside it is the line's, and says so.
      expect(within(cellOf("Biologi")).getByText("45 / —")).toBeInTheDocument();
      expect(within(row).getByText("90 / 90")).toBeInTheDocument();
      expect(within(row).getByText("target.totalLine(NO)")).toBeInTheDocument();
      const totals = within(matrix()).getByRole("rowheader", { name: "target.totalsRow" }).closest("tr")!;
      expect(within(totals).getByText("90 / 90")).toBeInTheDocument();
    });

    // Second review of #297, MEDEL-3: a class whose NO line has its target and
    // no post in any of NO's subjects has no Biologi cell, and was neither a
    // row under Biologi nor in its sum ("90 av 90" beside a school at 90 of 180).
    it("under Ämne shows a class with the line's target and no post on it, and sums the line over both classes", async () => {
      state.national = loaded(national);
      state.groups = loaded([
        ...groups,
        { id: "g-7b", academicYearId: "y1", name: "7B", kind: "CLASS", gradeLevel: 7 },
        // Åk 9 follows no plan: its NO line, from a Fysik post alone, has no target.
        { id: "g-9a", academicYearId: "y1", name: "9A", kind: "CLASS", gradeLevel: 9 },
      ]);
      state.requirements = loaded([
        ...(state.requirements.data ?? []),
        { ...requirements[0]!, id: "r-fys9", studentGroupId: "g-9a", subjectId: "s-fys", lessonsPerWeek: 1, minutesPerLesson: 45, recurrence: "ALL_WEEKS" },
      ]);
      const user = userEvent.setup();
      render(<RequirementsPage />);
      await enterTargetMode();
      await waitFor(() => expect(cellOf("Biologi")).toHaveAttribute("aria-label", expect.stringContaining("target.cellMet")));
      await user.click(screen.getByRole("combobox", { name: "subjectFilter.label" }));
      await user.click(screen.getByRole("option", { name: "Biologi" }));

      // 7B: NO's 90 and nothing planned, shown with its empty cell and the line's figures.
      const seven = screen.getByText("7B").closest("tr")!;
      expect(within(seven).getByText("0 / 90")).toBeInTheDocument();
      expect(within(seven).getByText("target.totalLine(NO)")).toBeInTheDocument();
      // 9A's NO line has no target and it has no Biologi post: not a row, and not in the sum.
      expect(screen.queryByText("9A")).toBeNull();
      expect(screen.getByText("classesSection (sectionShown(2|3))")).toBeInTheDocument();
      // 90 of 90 in 7A and 0 of 90 in 7B: the rows add up to the classes' row and the sentence.
      const totals = within(matrix()).getByRole("rowheader", { name: "target.totalsRow" }).closest("tr")!;
      expect(within(totals).getByText("90 / 180")).toBeInTheDocument();
      expect(
        screen.getByText(
          "target.subjectLine(Biologi|Fysik, Naturorienterande ämnen|NO) target.lineFigures(90|180|64,5 h|129 h)",
        ),
      ).toBeInTheDocument();
      // Second review, LÅG-1: the column's figures are the line's, and its header says which.
      expect(within(matrix()).getByRole("columnheader", { name: "target.totalHeaderLine(NO)" })).toBeInTheDocument();
    });

    it("still reads each as a line of its own while the national list has no group for them", async () => {
      render(<RequirementsPage />);
      await enterTargetMode();

      expect(cellOf("Naturorienterande ämnen")).toHaveAttribute(
        "aria-label",
        expect.stringContaining("target.cellUnplanned(0|90|90|-90)"),
      );
      expect(within(cellOf("Biologi")).queryByText("target.tagParts")).toBeNull();
    });

    it("waits for the national list", async () => {
      state.national = { data: undefined, isLoading: true, isError: false } as unknown as typeof state.national;
      render(<RequirementsPage />);
      await userEvent.click(screen.getByRole("button", { name: "target.toggle" }));
      expect(await screen.findByText("target.loading")).toBeInTheDocument();
    });

    it("leaves the groups out when the national list failed, and paints the cells as before the roll-up", async () => {
      state.national = { data: undefined, isLoading: false, isError: true } as unknown as typeof state.national;
      render(<RequirementsPage />);
      await enterTargetMode();

      // Not held back for ever: the cells are painted, each subject its own line.
      await waitFor(() =>
        expect(cellOf("Naturorienterande ämnen")).toHaveAttribute(
          "aria-label",
          expect.stringContaining("target.cellUnplanned(0|90|90|-90)"),
        ),
      );
      expect(within(cellOf("Biologi")).queryByText("target.tagParts")).toBeNull();
      expect(screen.queryByText("target.loading")).toBeNull();
    });

    it("lets Mål mode through when the list fails after it was asked for, as the retries give up", async () => {
      state.national = { data: undefined, isLoading: true, isError: false } as unknown as typeof state.national;
      const { rerender } = render(<RequirementsPage />);
      await userEvent.click(screen.getByRole("button", { name: "target.toggle" }));
      expect(await screen.findByText("target.loading")).toBeInTheDocument();

      state.national = { data: undefined, isLoading: false, isError: true } as unknown as typeof state.national;
      rerender(<RequirementsPage />);
      await waitFor(() =>
        expect(cellOf("Naturorienterande ämnen")).toHaveAttribute(
          "aria-label",
          expect.stringContaining("target.cellUnplanned(0|90|90|-90)"),
        ),
      );
    });
  });

  it("goes back to the posts when pressed again", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();
    await userEvent.click(screen.getByRole("button", { name: "target.toggle" }));

    expect(screen.queryByText("180 / 180")).not.toBeInTheDocument();
    expect(screen.getByText("3×60")).toBeInTheDocument();
    expect(within(matrix()).queryByRole("columnheader", { name: "target.totalHeader" })).toBeNull();
  });

  it("says in the cell dialog what the timplan asks, and follows the fields", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();
    await userEvent.click(cellOf("Samhällsorientering"));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("target.hintMet(180|target.grade(7)|3 × 60|180|0|0)"),
    ).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("lessonsPerWeek"), { target: { value: "2" } });
    expect(
      within(dialog).getByText("target.hintUnder(180|target.grade(7)|2 × 60|120|60|-60)"),
    ).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("lessonsPerWeek"), { target: { value: "" } });
    expect(within(dialog).getByText("target.hintTarget(180|target.grade(7)|0 × 0|0|0|0)")).toBeInTheDocument();
  });

  it("tells a teaching group's dialog where its pupils are judged", async () => {
    render(<RequirementsPage />);
    await enterTargetMode();
    await userEvent.click(
      within(screen.getByText("Ma71").closest("tr")!).getAllByRole("button")[0]!,
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("target.hintTeachingGroup")).toBeInTheDocument();
  });

  it("has no hint in the dialog outside Mål mode", async () => {
    render(<RequirementsPage />);
    await userEvent.click(cellOf("Samhällsorientering"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/target\.hint/)).toBeNull();
  });
});

describe("Timplan cell dialog: the teacher pickers", () => {
  it("names the teacher and co-teacher pickers by the labels above them", async () => {
    // Both Labels stood beside a Radix trigger without pointing at it, so a
    // screen reader heard "Peter Karlsson" or "Ej tilldelad" and never which
    // of the two teachers it was choosing.
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
    expect(screen.getByRole("combobox", { name: "teacher" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "coTeacher" })).toBeInTheDocument();
  });
});

describe("ämnesfördelning on the timplanspost", () => {
  const openCell = async (label: string) => {
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(label));
    return user;
  };
  /** Bild, with the subject's rule: one a day, not on consecutive days. */
  const ruledBild = () => {
    state.subjects = loaded(
      subjects.map((subject) =>
        subject.id === "s-bi" ? { ...subject, maxLessonsPerDay: 1, minDaysBetween: 2 } : subject,
      ),
    );
  };
  const lesson = (id: string, dayOfWeek: number) => ({
    id,
    academicYearId: "y1",
    subjectId: "s-bi",
    studentGroupId: "g-7a",
    dayOfWeek,
    isParked: false,
    recurrence: "ALL_WEEKS",
    startDate: null,
    endDate: null,
    extraGroupIds: [] as string[],
  });
  const own = () => screen.getByRole("switch", { name: "own" });

  it("a post that follows its subject says which rule, and sends the flag alone", async () => {
    ruledBild();
    render(<RequirementsPage />);
    const user = await openCell("cellLabel(7A|Bild)");

    expect(own()).not.toBeChecked();
    expect(screen.getByText("ownOff(Bild|rulePerDay(1) · ruleNotConsecutive)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.ownDistribution).toBe(false);
    // The numbers would be refused beside a false flag, so they are not sent.
    expect(Object.hasOwn(sent, "maxLessonsPerDay")).toBe(false);
    expect(Object.hasOwn(sent, "minDaysBetween")).toBe(false);
  });

  it("a rule of its own starts from the subject's, and is sent whole", async () => {
    ruledBild();
    render(<RequirementsPage />);
    const user = await openCell("cellLabel(7A|Bild)");

    await user.click(own());
    const perDay = screen.getByLabelText("perDay (optional)");
    expect(perDay).toHaveValue("1");
    expect(screen.getByRole("switch", { name: "notConsecutive" })).toBeChecked();
    await user.clear(perDay);
    await user.type(perDay, "2");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock.mock.calls[0][0]).toMatchObject({
      ownDistribution: true,
      maxLessonsPerDay: 2,
      minDaysBetween: 2,
    });
  });

  it("an own rule of none reads back as none, and is sent as nulls", async () => {
    ruledBild();
    state.requirements = loaded([
      {
        ...requirements[0],
        subjectId: "s-bi",
        recurrence: "ALL_WEEKS",
        ownDistribution: true,
        maxLessonsPerDay: null,
        minDaysBetween: null,
      } as RequirementFixture,
    ]);
    render(<RequirementsPage />);
    const user = await openCell("cellLabelSet(7A|Bild|2|60)");

    expect(own()).toBeChecked();
    expect(screen.getByLabelText("perDay (optional)")).toHaveValue("");
    expect(screen.getByRole("switch", { name: "notConsecutive" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock.mock.calls[0][0]).toMatchObject({
      ownDistribution: true,
      maxLessonsPerDay: null,
      minDaysBetween: null,
    });
  });

  it("lists what the grundschema already breaks under the rule the dialog holds", async () => {
    ruledBild();
    state.masterLessons = loaded([lesson("l-1", 1), lesson("l-2", 1), lesson("l-3", 4)]);
    render(<RequirementsPage />);
    const user = await openCell("cellLabel(7A|Bild)");

    expect(screen.getByText("breachesTitle")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "breachPerDay(cellLabel(Bild|7A)|2|1)",
    ]);

    // Its own rule of two a day and no spacing: Monday's pair is allowed.
    await user.click(own());
    await user.clear(screen.getByLabelText("perDay (optional)"));
    await user.type(screen.getByLabelText("perDay (optional)"), "2");
    await user.click(screen.getByRole("switch", { name: "notConsecutive" }));
    expect(screen.queryByText("breachesTitle")).not.toBeInTheDocument();
  });

  it("refuses a per-day count outside 1..20 and keeps Spara disabled", async () => {
    render(<RequirementsPage />);
    const user = await openCell("cellLabel(7A|Bild)");
    await user.click(own());
    await user.type(screen.getByLabelText("perDay (optional)"), "0");

    expect(screen.getByText("perDayInvalid")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
  });
});

describe("Parallella block on the timplan", () => {
  it("is off until pressed, then shows the year's blocks above the matrix", async () => {
    render(<RequirementsPage />);
    const toggle = screen.getByRole("button", { name: "blocks.toggle" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByLabelText("blocks-host")).not.toBeInTheDocument();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByLabelText("blocks-host")).toHaveTextContent(`y1: ${requirements.length}`);

    await userEvent.click(toggle);
    expect(screen.queryByLabelText("blocks-host")).not.toBeInTheDocument();
  });

  it("says in the cell dialog that a post in a block changes with the block, and only there", async () => {
    state.requirements = loaded(
      requirements.map((requirement) =>
        requirement.id === "r-so" ? { ...requirement, blockId: "b-1" } : requirement,
      ),
    );
    render(<RequirementsPage />);
    const user = userEvent.setup();

    await user.click(screen.getByLabelText(/^cellLabel\w*\(7A\|Samhällsorientering\|/));
    expect(screen.getByRole("dialog")).toHaveTextContent("blocks.memberNotice");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("blocks.memberNoticeLinked");
    await user.keyboard("{Escape}");
    await user.click(screen.getByLabelText(/^cellLabel\w*\(7A\|Slöjd\|/));
    expect(screen.getByRole("dialog")).not.toHaveTextContent("blocks.memberNotice");
  });

  describe("a post in a block on another block's times (Dela i halvklass in turn)", () => {
    // 7A's SO is the spring half's post, alone in its block, which takes the
    // autumn block's times.
    const pairBlocks = [
      { id: "b-ht", academicYearId: "y1", name: "SO 7A HT", sameTimesAsBlockId: null },
      { id: "b-vt", academicYearId: "y1", name: "SO 7A VT", sameTimesAsBlockId: "b-ht" },
    ];
    const inBlock = (blockId: string) =>
      loaded(requirements.map((requirement) => (requirement.id === "r-so" ? { ...requirement, blockId } : requirement)));
    const openSo = async () => {
      render(<RequirementsPage />);
      await userEvent.setup().click(screen.getByLabelText(/^cellLabel\w*\(7A\|Samhällsorientering\|/));
      return screen.getByRole("dialog");
    };
    /** The ordinary block's notice, told apart from the pair's, whose key starts the same. */
    const ORDINARY = /blocks\.memberNotice(?!Linked)/;

    it("says the lessons are both blocks', changed with Ändra lektioner, and does not offer to take the post out", async () => {
      state.requirements = inBlock("b-vt");
      state.blocks = loaded(pairBlocks);

      const dialog = await openSo();

      expect(dialog).toHaveTextContent("blocks.memberNoticeLinked(SO 7A VT|SO 7A HT)");
      expect(dialog).not.toHaveTextContent(ORDINARY);
    });

    it("says so either way round: the first period's post names the block on its times", async () => {
      state.requirements = inBlock("b-ht");
      state.blocks = loaded(pairBlocks);

      expect(await openSo()).toHaveTextContent("blocks.memberNoticeLinked(SO 7A HT|SO 7A VT)");
    });

    it("asks for the year's blocks only once the year has a post in a block", () => {
      render(<RequirementsPage />);
      expect(state.blocksAskedFor.every((year) => year === null)).toBe(true);

      state.blocksAskedFor = [];
      state.requirements = inBlock("b-vt");
      render(<RequirementsPage />);
      expect(state.blocksAskedFor).toContain("y1");
    });

    it("says nothing while the blocks are read, rather than the advice that would part the pair", async () => {
      state.requirements = inBlock("b-vt");
      state.blocks = pending();

      expect(await openSo()).not.toHaveTextContent("blocks.memberNotice");
    });

    it("says what it always said when the blocks cannot be read", async () => {
      state.requirements = inBlock("b-vt");
      state.blocks = failed();

      const dialog = await openSo();

      expect(dialog).toHaveTextContent(ORDINARY);
      expect(dialog).not.toHaveTextContent("blocks.memberNoticeLinked");
    });
  });
});

describe("Timplansposter under Läsbehörighet", () => {
  // The (app) layout's readOnlyStyle hides [data-writes~="PLANERING"] for a
  // profile that does not write planering (teaching-requirements.controller.ts
  // and /import/requirements, @Area('PLANERING')). A post's cell stays a
  // button: its dialog is the post's reading. An empty cell's "+" adds one.
  it("marks Importera, an empty cell and the dialog's Spara and Ta bort, and leaves the modes, a post's cell and Avbryt", async () => {
    render(<RequirementsPage />);
    expect(screen.getByRole("button", { name: "button" })).toHaveAttribute("data-writes", "PLANERING");
    expect(screen.getByRole("button", { name: "blocks.toggle" })).not.toHaveAttribute("data-writes");
    expect(screen.getByRole("button", { name: "target.toggle" })).not.toHaveAttribute("data-writes");
    expect(screen.getByLabelText("cellLabel(7A|Bild)")).toHaveAttribute("data-writes", "PLANERING");
    const cell = screen.getByLabelText("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)");
    expect(cell).not.toHaveAttribute("data-writes-inert");
    expect(cell).not.toHaveAttribute("data-writes");

    await userEvent.click(cell);
    expect(screen.getByRole("button", { name: "save" })).toHaveAttribute("data-writes", "PLANERING");
    expect(screen.getByRole("button", { name: "delete" })).toHaveAttribute("data-writes", "PLANERING");
    expect(screen.getByRole("button", { name: "cancel" })).not.toHaveAttribute("data-writes");
    expect(await screen.findByRole("button", { name: "addLength" })).toHaveAttribute("data-writes", "PLANERING");
    // A writer's fields take what is typed.
    expect(screen.getByLabelText("lessonsPerWeek")).toBeEnabled();
  });

  it("gives a reader a post's fields disabled, by keyboard as by pointer", async () => {
    render(
      <ProfileProvider profile={{} as Profile} school={null} readOnly>
        <RequirementsPage />
      </ProfileProvider>,
    );
    await userEvent.click(screen.getByLabelText("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)"));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByLabelText("lessonsPerWeek")).toBeDisabled();
    expect(dialog.getByLabelText("minutesPerLesson")).toBeDisabled();
    expect(screen.getByRole("dialog").querySelector("fieldset")).toBeDisabled();
    // Avbryt, outside the fields, still closes it.
    expect(dialog.getByRole("button", { name: "cancel" })).toBeEnabled();
  });
});

describe("Dela terminsvis i halvklass", () => {
  const SO_CELL = "cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)";

  it("offers a class's post for the whole year the split, and opens it in place of the post's dialog", async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(SO_CELL));

    const action = screen.getByRole("button", { name: "termHalves.action" });
    // It writes: hidden from a profile that does not write planering.
    expect(action).toHaveAttribute("data-writes", "PLANERING");
    await user.click(action);

    const host = await screen.findByRole("region", { name: "term-halves" });
    expect(host).toHaveTextContent("r-so: 2 groups from 2026-08-17");
    // The post's dialog is closed: the split replaces the post it was opened from.
    expect(screen.queryByRole("button", { name: "save" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "close-term-halves" }));
    expect(screen.queryByRole("region", { name: "term-halves" })).toBeNull();
  });

  it("hands the dialog the subjects with the ämnesgrupp of their national code, which its timplan lines roll up by", async () => {
    state.subjects = loaded([
      ...subjects,
      { id: "s-bio", name: "Biologi", code: "BIO", color: "#16a34a", requiredRoomTypeId: null, nationalCode: "BI", countsTowardTimplan: true },
    ]);
    state.national = loaded({
      versions: [],
      subjects: [
        { code: "NO", name: "Naturorienterande ämnen", parentCode: null, isGroup: true },
        { code: "BI", name: "Biologi", parentCode: "NO", isGroup: false },
      ],
    });
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(SO_CELL));
    await user.click(screen.getByRole("button", { name: "termHalves.action" }));

    expect(await screen.findByRole("region", { name: "term-halves" })).toHaveTextContent("Biologi>NO");
  });

  it.each([
    ["a period of its own", { startDate: "2027-01-11" }],
    ["a block", { blockId: "b-1" }],
  ])("does not offer it for a post with %s", async (_, extra) => {
    state.requirements = loaded(
      requirements.map((row) => (row.id === "r-so" ? ({ ...row, ...extra } as RequirementFixture) : row)),
    );
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/^cellLabelPeriod\(7A\|Samhällsorientering/));

    expect(screen.getByRole("button", { name: "save" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "termHalves.action" })).toBeNull();
  });

  it("does not offer it for a teaching group's post, or for an empty cell", async () => {
    state.requirements = loaded([
      ...requirements,
      { ...requirements[0]!, id: "r-ma", studentGroupId: "g-ma71", recurrence: "ALL_WEEKS" },
    ]);
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/^cellLabel\w*\(Ma71\|Samhällsorientering/));
    expect(screen.queryByRole("button", { name: "termHalves.action" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "cancel" }));

    await user.click(screen.getByLabelText("cellLabel(7A|Bild)"));
    expect(screen.queryByRole("button", { name: "termHalves.action" })).toBeNull();
  });
});

describe("Delade lektioner in the cell dialog", () => {
  const anna: PersonFixture = {
    id: "t-anna",
    role: "TEACHER",
    firstName: "Anna",
    lastName: "Svensson",
    email: "anna@example.test",
    isActive: true,
    studentGroupId: null,
  };
  const bo: PersonFixture = { ...anna, id: "t-bo", firstName: "Bo", lastName: "Lind", email: "bo@example.test" };
  const CELL = "cellLabelSet(7A|Samhällsorientering|3|60)";
  const saveButton = () => screen.getByRole("button", { name: "save" }) as HTMLButtonElement;

  beforeEach(() => {
    state.people = loaded([anna, bo]);
    state.requirements = loaded([
      { ...requirements[0], teacherId: "t-anna", lessonsPerWeek: 3, recurrence: "ALL_WEEKS" },
      ...requirements.slice(1),
    ]);
  });

  const open = async () => {
    render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(CELL));
    return user;
  };

  it("sends no shares for a post nobody shares, and offers to split one of two or more lessons", async () => {
    const user = await open();
    expect(screen.getByRole("button", { name: "shares.open" })).toBeInTheDocument();
    await user.click(saveButton());
    expect(updateMock.mock.calls[0][0]).not.toHaveProperty("shares");
  });

  it("names a post's teacher in its cell also when she is no teacher now: her mark was taken off and the post still carries her", () => {
    const rolf: PersonFixture = { ...anna, id: "a-rolf", role: "SCHOOL_ADMIN", firstName: "Rolf", lastName: "Rektor", email: "rolf@example.test" };
    state.people = loaded([anna, bo, rolf]);
    state.requirements = loaded([{ ...requirements[0], teacherId: "a-rolf", lessonsPerWeek: 3, recurrence: "ALL_WEEKS" }, ...requirements.slice(1)]);
    render(<RequirementsPage />);
    expect(within(screen.getByLabelText(CELL)).getByText(/R\. Rektor/)).toBeInTheDocument();
  });

  it("shows a shared post's extra teachers in its cell, and opens with its shares to save back", async () => {
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    render(<RequirementsPage />);
    expect(within(screen.getByLabelText(CELL)).getByText(/A\. Svensson \+1/)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByLabelText(CELL));
    // The rows' module arrives lazily, under its own namespace
    // (requirements.shares); the summary says each teacher's part.
    expect(await screen.findByText("part(Anna Svensson|2|3|120|67)")).toBeInTheDocument();
    expect(screen.getByText("part(Bo Lind|1|3|60|33)")).toBeInTheDocument();
    await user.click(saveButton());
    // A uniform post's rows name no length: the gateway reads its one.
    expect((updateMock.mock.calls[0][0] as Record<string, unknown>).shares).toEqual([{ teacherId: "t-bo", lessons: 1 }]);
  });

  it("will not save shares that leave the lead no lesson, and says why", async () => {
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    await open();
    const lessons = await screen.findByLabelText("lessons");
    fireEvent.change(lessons, { target: { value: "3" } });
    expect(await screen.findByText("problem.LEAD_KEEPS_NONE")).toBeInTheDocument();
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(lessons, { target: { value: "2" } });
    expect(await screen.findByText("part(Bo Lind|2|3|120|67)")).toBeInTheDocument();
    expect(saveButton().disabled).toBe(false);
  });

  it("will not save a row added without a teacher, and saves it once one is chosen", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "shares.open" }));
    // The new row names nobody: unsaveable, and said why.
    expect(await screen.findByText("problem.NO_TEACHER")).toBeInTheDocument();
    expect(saveButton().disabled).toBe(true);
    // The share row's picker ("teacher"), after the lead's and the medlärare's.
    const pickers = screen.getAllByRole("combobox", { name: "teacher" });
    await user.click(pickers[pickers.length - 1]!);
    await user.click(screen.getByRole("option", { name: /Bo Lind/ }));
    expect(await screen.findByText("part(Bo Lind|1|3|60|33)")).toBeInTheDocument();
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());
    expect((updateMock.mock.calls[0][0] as Record<string, unknown>).shares).toEqual([{ teacherId: "t-bo", lessons: 1 }]);
  });

  it("keeps a share whose teacher was deleted as it was, saved back with no teacher", async () => {
    state.shares = loaded([{ requirementId: "r-so", teacherId: null, lessons: 1, minutes: 60 }]);
    const user = await open();
    expect(await screen.findByText("part(notAssigned|1|3|60|33)")).toBeInTheDocument();
    await user.click(saveButton());
    expect((updateMock.mock.calls[0][0] as Record<string, unknown>).shares).toEqual([{ teacherId: null, lessons: 1 }]);
  });

  it("counts teachers, not rows, in the cell", () => {
    // Bo has two rows of the post's shares, one per length: still one more teacher.
    state.shares = loaded([
      { requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 },
      { requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 40 },
    ]);
    render(<RequirementsPage />);
    expect(within(screen.getByLabelText(CELL)).getByText(/A\. Svensson \+1$/)).toBeInTheDocument();
  });

  it("does not offer to split a post while the shares are still being read", async () => {
    state.shares = { data: undefined, isLoading: true, isError: false } as never;
    await open();
    expect(screen.queryByRole("button", { name: "shares.open" })).not.toBeInTheDocument();
  });

  it("puts shares that arrive after the dialog opened in its rows, and saves them back rather than over them", async () => {
    // The gateway's read lands after the PostgREST rows: the dialog is open
    // before the post's share is known.
    state.shares = { data: undefined, isLoading: true, isError: false } as never;
    const { rerender } = render(<RequirementsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(CELL));
    expect(screen.queryByRole("button", { name: "shares.open" })).not.toBeInTheDocument();

    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    rerender(<RequirementsPage />);
    expect(await screen.findByText("part(Bo Lind|1|3|60|33)")).toBeInTheDocument();
    await user.click(saveButton());
    expect((updateMock.mock.calls[0][0] as Record<string, unknown>).shares).toEqual([{ teacherId: "t-bo", lessons: 1 }]);
  });

  it("waits for the shares to be read back before it closes, so a dialog opened again shows the list just saved", async () => {
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    let readBack: () => void = () => undefined;
    refetchSharesMock.mockImplementation(() => new Promise<void>((resolve) => (readBack = resolve)));
    const user = await open();
    await screen.findByText("part(Bo Lind|1|3|60|33)");
    await user.click(saveButton());
    expect(updateMock).toHaveBeenCalled();
    expect(refetchSharesMock).toHaveBeenCalledTimes(1);
    // Still open while the shares are read.
    expect(screen.getByRole("button", { name: "save" })).toBeInTheDocument();
    readBack();
    await waitFor(() => expect(screen.queryByRole("button", { name: "save" })).toBeNull());
  });

  it("asks nothing back for a save that stated no shares", async () => {
    const user = await open();
    await user.click(saveButton());
    expect(updateMock).toHaveBeenCalled();
    expect(refetchSharesMock).not.toHaveBeenCalled();
  });

  it("says when the shares could not be read, and offers no split that could write over them", async () => {
    state.shares = { data: undefined, isLoading: false, isError: true } as never;
    await open();
    expect(screen.getByText("shares.loadFailed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "shares.open" })).not.toBeInTheDocument();
  });

  it("lists a share's candidates behörighet first, and a stored teacher who has left after them all", async () => {
    // Anna leads; Bo has left and keeps his stored lesson; David is
    // legitimerad in SO for 7–9 and Cilla has nothing.
    const cilla: PersonFixture = { ...anna, id: "t-cilla", firstName: "Cilla", lastName: "Ek", email: "cilla@example.test" };
    const david: PersonFixture = { ...anna, id: "t-david", firstName: "David", lastName: "Öberg", email: "david@example.test" };
    state.people = loaded([anna, { ...bo, isActive: false }, cilla, david]);
    state.qualifications = loaded([
      {
        id: "q-david-so",
        userId: "t-david",
        subjectId: "s-so",
        minGradeLevel: 7,
        maxGradeLevel: 9,
        kind: "LEGITIMATION",
        validFrom: null,
        validTo: null,
        note: null,
      },
    ]);
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    const user = await open();
    await screen.findByText("part(inactiveTeacher(Bo Lind)|1|3|60|33)");

    const pickers = screen.getAllByRole("combobox", { name: "teacher" });
    await user.click(pickers[pickers.length - 1]!);
    const names = ["Anna Svensson", "Cilla Ek", "David Öberg", "inactiveTeacher(Bo Lind)"];
    expect(
      screen.getAllByRole("option").map((option) => names.find((name) => option.textContent?.includes(name)) ?? option.textContent),
    ).toEqual(["notAssigned", "David Öberg", "Cilla Ek", "inactiveTeacher(Bo Lind)"]);
  });

  it("offers an administrator who teaches (Users.teaches) among a share's teachers, and not one who does not", async () => {
    const maja: PersonFixture = { ...anna, id: "a-maja", role: "SCHOOL_ADMIN", teaches: true, firstName: "Maja", lastName: "Mark", email: "maja@example.test" };
    const rolf: PersonFixture = { ...anna, id: "a-rolf", role: "SCHOOL_ADMIN", firstName: "Rolf", lastName: "Rektor", email: "rolf@example.test" };
    state.people = loaded([anna, bo, maja, rolf]);
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    const user = await open();
    await screen.findByText("part(Bo Lind|1|3|60|33)");

    const pickers = screen.getAllByRole("combobox", { name: "teacher" });
    await user.click(pickers[pickers.length - 1]!);
    const offered = screen.getAllByRole("option").map((option) => option.textContent ?? "");
    expect(offered.some((text) => text.includes("Maja Mark"))).toBe(true);
    expect(offered.some((text) => text.includes("Rolf Rektor"))).toBe(false);
  });

  it("names a share's teacher who has left, as inactive, rather than as nobody", async () => {
    state.people = loaded([anna, { ...bo, isActive: false }]);
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    await open();
    expect(await screen.findByText("part(inactiveTeacher(Bo Lind)|1|3|60|33)")).toBeInTheDocument();
  });

  it("says a refused split's rule in the reader's language, not the gateway's Swedish", async () => {
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    updateMock.mockRejectedValue(
      new ApiError(409, "Läraren är redan postens lärare.", "REQUIREMENT_SHARES_DO_NOT_FIT", { reason: "TEACHER_ON_POST" }),
    );
    const user = await open();
    await screen.findByText("part(Bo Lind|1|3|60|33)");
    await user.click(saveButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("shares.problem.TEACHER_ON_POST"));
  });

  it("sends [] when every row is removed, giving the lead every lesson again", async () => {
    state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "remove(Bo Lind)" }));
    await user.click(saveButton());
    expect((updateMock.mock.calls[0][0] as Record<string, unknown>).shares).toEqual([]);
  });
});

/**
 * Förlagda poster on the timplan: the mark on a post that has lessons placed,
 * and the way to place them. The dialog is placement-dialog.test.tsx's, and
 * what the gateway judges is its own; here the page is held to what it marks,
 * what it asks, what it hands the dialog, and what it leaves out of its own
 * code (the page is within a few KB of its bundle budget).
 */
describe("Förlagda poster on the timplan", () => {
  const SO_CELL = /^cellLabelPeriod\(7A\|Samhällsorientering/;
  /** The placed lesson of the odd-weeks post: Tuesday 10:00–11:00 in the pool. */
  const placed = (extra: Partial<PlacementFixture> = {}): PlacementFixture => ({
    id: "pl-1",
    requirementId: "r-so",
    dayOfWeek: 2,
    startTime: "10:00",
    endTime: "11:00",
    minutes: 60,
    roomId: "room-sim",
    roomName: "Simhallen",
    recurrence: "ODD_WEEKS",
    teacherId: null,
    ...extra,
  });
  // The mocked translator echoes: the common key for Tuesday, then the row's values.
  const TUESDAY_ROW = "placements.row(tuesday|10:00|11:00|Simhallen|ODD_WEEKS)";
  const soCell = () => screen.getByRole("button", { name: SO_CELL });

  it("asks for the placed lessons of the year the picker shows", () => {
    render(<RequirementsPage />);

    expect(state.placementsAskedFor).toContain("y1");
    expect(state.placementsAskedFor).not.toContain(null);
  });

  it("marks a post that has a lesson placed, with the row in the tooltip", () => {
    state.placements = loaded([placed()]);
    render(<RequirementsPage />);

    const badge = within(soCell()).getByText("placements.badge").closest("span[title]")!;
    expect(badge).toHaveAttribute("title", TUESDAY_ROW);
    // The post that has none carries no mark.
    expect(within(screen.getByRole("button", { name: /^cellLabelPeriod\(7A\|Slöjd/ })).queryByText("placements.badge")).toBeNull();
  });

  it("says the placement in the cell's name too, because a label replaces what is inside the cell", () => {
    state.placements = loaded([placed()]);
    render(<RequirementsPage />);

    expect(soCell()).toHaveAttribute(
      "aria-label",
      `cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd). placements.badgeNote(${TUESDAY_ROW})`,
    );
  });

  it("says every row of a post in the order the week reads them, one after another", () => {
    state.placements = loaded([
      placed({ id: "pl-2", dayOfWeek: 4, startTime: "13:00", endTime: "14:00", roomName: "Aulan" }),
      placed(),
    ]);
    render(<RequirementsPage />);

    const badge = within(soCell()).getByText("placements.badge").closest("span[title]")!;
    expect(badge).toHaveAttribute(
      "title",
      `${TUESDAY_ROW}; placements.row(thursday|13:00|14:00|Aulan|ODD_WEEKS)`,
    );
  });

  // Review of #312, MEDEL-2: the badge's own tests hand it a name themselves; what they cannot see is that the page does,
  // in the three places it draws a placed row (the tooltip, the cell's name, the dialog's line).
  it("names the teacher of a row on a shared post in the tooltip, in the cell's name and beside the mark in the dialog", async () => {
    state.people = loaded([
      { id: "t-bo", role: "TEACHER", firstName: "Bo", lastName: "Ek", email: "bo@example.test", isActive: true, studentGroupId: null },
    ]);
    state.placements = loaded([placed({ teacherId: "t-bo" })]);
    render(<RequirementsPage />);
    const named = `placements.rowOf(${TUESDAY_ROW}|Bo Ek)`;

    expect(within(soCell()).getByText("placements.badge").closest("span[title]")).toHaveAttribute("title", named);
    expect(soCell().getAttribute("aria-label")).toContain(`placements.badgeNote(${named})`);
    await userEvent.click(soCell());
    expect(within(screen.getByRole("dialog")).getByText(named)).toBeInTheDocument();
  });

  it("marks a post's cell in Mål mode as well", async () => {
    state.requirements = loaded([{ ...requirements[0]!, recurrence: "ALL_WEEKS" }, requirements[1]!]);
    state.yearTimplans = loaded([{ gradeLevel: 7, localTimplanId: "p-7", planName: "Grundskola 2026", planStatus: "DECIDED" }]);
    state.planDetails = {
      data: [
        {
          id: "p-7",
          name: "Grundskola 2026",
          status: "DECIDED",
          entries: [{ id: "e-so", subjectId: "s-so", gradeLevel: 7, minutesPerWeek: 120, note: null }],
        },
      ],
      isError: false,
    };
    state.placements = loaded([placed({ recurrence: "ALL_WEEKS" })]);
    render(<RequirementsPage />);

    await userEvent.click(screen.getByRole("button", { name: "target.toggle" }));
    await screen.findByText("target.legend");

    // A post that runs every week is named by its set label.
    const cell = screen.getByRole("button", { name: /^cellLabelSet\(7A\|Samhällsorientering/ });
    expect(within(cell).getByText("120 / 120")).toBeInTheDocument();
    expect(within(cell).getByText("placements.badge")).toBeInTheDocument();
  });

  it("reads again after a post is changed or removed, because the marks go with it", () => {
    render(<RequirementsPage />);

    expect(state.mutationKeys).toContainEqual(["requirementPlacements", "y1"]);
  });

  it("reads the releases for the engine again after a post is saved: a teacher chosen in the dialog takes the post's release back", () => {
    render(<RequirementsPage />);

    expect(state.mutationKeys).toContainEqual(["engineReleases"]);
  });

  describe("in the post's dialog", () => {
    it("lists where the post's lessons are placed", async () => {
      state.placements = loaded([placed()]);
      render(<RequirementsPage />);
      await userEvent.click(soCell());

      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByText("placements.badge")).toBeInTheDocument();
      expect(dialog.getByText(TUESDAY_ROW)).toBeInTheDocument();
    });

    it("offers Förlägg to a writer of planering, and fetches nothing until it is pressed", async () => {
      render(<RequirementsPage />);
      const user = userEvent.setup();
      await user.click(soCell());

      const action = screen.getByRole("button", { name: "placements.action" });
      // It writes: hidden from a profile that does not write planering.
      expect(action).toHaveAttribute("data-writes", "PLANERING");
      expect(screen.queryByRole("region", { name: "placement-dialog" })).toBeNull();

      await user.click(action);
      expect(await screen.findByRole("region", { name: "placement-dialog" })).toHaveTextContent(
        "r-so: 7A · Samhällsorientering",
      );
    });

    it("opens over the post's dialog and not in place of it, and closes on its own say", async () => {
      render(<RequirementsPage />);
      const user = userEvent.setup();
      await user.click(soCell());
      await user.click(screen.getByRole("button", { name: "placements.action" }));
      await screen.findByRole("region", { name: "placement-dialog" });

      // What was typed in the post's dialog is still there to come back to.
      expect(screen.getByLabelText("lessonsPerWeek")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "close-placement" }));
      expect(screen.queryByRole("region", { name: "placement-dialog" })).toBeNull();
    });

    it("hands the dialog the post's shares and the page's name for each teacher, which it needs to place a shared post", async () => {
      state.people = loaded([
        { id: "t-bo", role: "TEACHER", firstName: "Bo", lastName: "Lind", email: "bo@example.test", isActive: true, studentGroupId: null },
      ]);
      state.shares = loaded([{ requirementId: "r-so", teacherId: "t-bo", lessons: 1, minutes: 60 }]);
      render(<RequirementsPage />);
      const user = userEvent.setup();
      await user.click(soCell());
      await user.click(screen.getByRole("button", { name: "placements.action" }));

      expect(await screen.findByRole("region", { name: "placement-dialog" })).toHaveTextContent(
        "(shares: Bo Lind 1x60)",
      );
    });

    it("hands it no shares for a post that shares nothing", async () => {
      render(<RequirementsPage />);
      const user = userEvent.setup();
      await user.click(soCell());
      await user.click(screen.getByRole("button", { name: "placements.action" }));

      expect(await screen.findByRole("region", { name: "placement-dialog" })).not.toHaveTextContent("shares");
    });

    it("offers nothing to place on a cell with no post", async () => {
      render(<RequirementsPage />);
      await userEvent.click(screen.getByLabelText("cellLabel(7A|Bild)"));

      expect(screen.queryByRole("button", { name: "placements.action" })).toBeNull();
    });
  });

  describe("under Läsbehörighet", () => {
    it("shows the mark and the rows, and no way to place", async () => {
      state.placements = loaded([placed()]);
      render(
        <ProfileProvider profile={{} as Profile} school={null} readOnly>
          <RequirementsPage />
        </ProfileProvider>,
      );

      expect(within(soCell()).getByText("placements.badge")).toBeInTheDocument();
      await userEvent.click(soCell());
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByText(TUESDAY_ROW)).toBeInTheDocument();
      expect(dialog.queryByRole("button", { name: "placements.action" })).toBeNull();
    });
  });

  describe("when a change of the post is refused", () => {
    const edit = async () => {
      render(<RequirementsPage />);
      const user = userEvent.setup();
      await user.click(soCell());
      await user.click(screen.getByRole("button", { name: "save" }));
    };

    it("says why in the reader's language, with the rule", async () => {
      updateMock.mockRejectedValue(
        new ApiError(409, "Förläggningarna passar inte.", "REQUIREMENT_PLACEMENTS_DO_NOT_FIT", { reason: "COUNT" }),
      );
      await edit();

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("placements.editRefused(placements.problem.COUNT)"),
      );
    });

    it("names the placement that has to be changed first when the change was one of teacher", async () => {
      updateMock.mockRejectedValue(
        new ApiError(409, "Förläggningen måste ändras först.", "REQUIREMENT_PLACEMENTS_DO_NOT_FIT", {
          reason: "TEACHER",
          day: 2,
          start: "10:00",
          end: "11:00",
          weeks: "ODD_WEEKS",
        }),
      );
      await edit();

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "placements.changeFirst(placements.problem.TEACHER|2|10:00|11:00|ODD_WEEKS)",
        ),
      );
    });

    it("says the reason alone when the gateway names no placement", async () => {
      updateMock.mockRejectedValue(
        new ApiError(409, "x", "REQUIREMENT_PLACEMENTS_DO_NOT_FIT", { reason: "NO_TEACHER" }),
      );
      await edit();

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("placements.editRefused(placements.problem.NO_TEACHER)"),
      );
    });

    it("says what the gateway said of a 409 it has no sentence for here", async () => {
      updateMock.mockRejectedValue(new ApiError(409, "Något annat.", "SOMETHING_ELSE"));
      await edit();

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Något annat."));
    });
  });

  describe("in the page's own code", () => {
    // The route is within a few KB of its 190 KB budget (scripts/bench/bundle-size.mjs, the
    // Web job's bundle gate), and the gate runs only in CI. The dialog, its sentences and its
    // room list reach the page through lazy() and nothing else; next/dynamic would add its own
    // loader (1.4 KB gzipped).
    const source = Object.values(
      import.meta.glob("./page.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>,
    )[0]!;

    it("fetches the dialog on the first press of Förlägg, with React's lazy()", () => {
      expect(source).toMatch(/lazy\(\(\) =>\s*import\("@\/components\/timplan\/placement-dialog"\)/);
      expect(source).not.toMatch(/^import .*placement-dialog/m);
      expect(source).not.toMatch(/from "next\/dynamic"/);
    });

    it("keeps the dialog's sentences, reads and write out of its chunk: they are needed only once the dialog is open", () => {
      expect(source).not.toMatch(/requirement-placement-text/);
      expect(source).not.toMatch(/requirement-placements-api/);
      // The mark is the page's: a pin and a word.
      expect(source).toMatch(/from "@\/components\/timplan\/placed-badge"/);
    });
  });
});

// Ämne: the matrix narrowed to one subject (lib/requirements-subject-filter.ts
// has the rule's own tests). Here: the page draws what the rule says, the sums
// follow it, the choice lives in the address, and the export does not follow.
describe("Ämne on Timplansposter", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  const pick = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(screen.getByRole("combobox", { name: "subjectFilter.label" }));
    await user.click(screen.getByRole("option", { name }));
  };
  const subjectHeaders = () =>
    within(matrix())
      .getAllByRole("columnheader")
      .slice(1, -2)
      .map((cell) => cell.textContent?.trim());
  const sectionHeadings = () =>
    within(matrix())
      .getAllByRole("cell")
      .filter((cell) => cell.className.includes("uppercase"))
      .map((cell) => cell.textContent?.trim());
  const withoutPosts = () => screen.queryByRole("checkbox", { name: "subjectFilter.withoutPosts" });

  it("is Alla ämnen until a subject is chosen, and the page is as it was", () => {
    render(<RequirementsPage />);
    expect(screen.getByRole("combobox", { name: "subjectFilter.label" })).toHaveTextContent("subjectFilter.all");
    expect(subjectHeaders()).toEqual(["BI", "SL", "SO", "ÖV"]);
    expect(sectionHeadings()).toEqual(["classesSection (1)", "teachingGroupsSection (1)"]);
    expect(withoutPosts()).toBeNull();
    expect(screen.getByRole("columnheader", { name: "hoursHeader" })).toBeInTheDocument();
    expect(screen.getByRole("status").textContent).toBe(`summary(${PEAK_LESSONS}|${SCHOOL_HOURS})`);
  });

  it("draws the subject's column alone and the groups with a post in it, and says how many of the year's", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await pick(user, "Slöjd");

    expect(subjectHeaders()).toEqual(["SL"]);
    // Ma71 has no Slöjd post: its section goes, as an empty one always did.
    expect(sectionHeadings()).toEqual(["classesSection (sectionShown(1|1))"]);
    expect(screen.queryByText("Ma71")).toBeNull();
    expect(screen.getByRole("combobox", { name: "subjectFilter.label" })).toHaveTextContent("Slöjd");
    expect(matrix().querySelector("caption")?.textContent).toContain("tableCaptionSubject(Slöjd)");
  });

  it("counts the row's sums and the school's on the subject's posts alone, and says so", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await pick(user, "Slöjd");

    // Slöjd alone: even weeks, 21 × 2 × 60 = 2520 min = 42 h; 7A's 86 h was SO's 44 h with it.
    expect(hoursFor("7A")).toBe("42 h");
    expect(peakFor("7A")).toBe("2");
    expect(screen.getByRole("status").textContent).toBe("summarySubject(Slöjd|2|42 h)");
    expect(screen.getByRole("columnheader", { name: "peakHeaderSubject" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "hoursHeaderSubject" })).toBeInTheDocument();
    // The footnote on lov and studiedagar still qualifies the figure.
    expect(screen.getByRole("status")).toHaveAttribute("aria-describedby", "requirements-hours-caveat");
    expect(document.getElementById("requirements-hours-caveat")).not.toBeNull();
  });

  // Review #297, MEDEL-2: SO odd weeks and Slöjd even weeks never share a week,
  // so above every post's peak and Slöjd's own were both 2, and a peak counted
  // on every post (mutants P1 and P3) passed. Here they share every week.
  it("counts a row's busiest week and the school's on the subject's posts alone, where subjects share a week", async () => {
    state.requirements = loaded([
      { ...requirements[0]!, id: "r-so", lessonsPerWeek: 2, recurrence: "ALL_WEEKS" },
      { ...requirements[1]!, id: "r-sl", lessonsPerWeek: 1, minutesPerLesson: 40, recurrence: "ALL_WEEKS" },
    ]);
    const user = userEvent.setup();
    render(<RequirementsPage />);
    // Every post: 2 + 1 lessons in every week.
    expect(peakFor("7A")).toBe("3");
    expect(screen.getByRole("status").textContent).toBe("summary(3|114,7 h)");

    await pick(user, "Slöjd");
    // Slöjd's own: 1 × 40 in every one of the 43 weeks, 28,7 h.
    expect(peakFor("7A")).toBe("1");
    expect(hoursFor("7A")).toBe("28,7 h");
    expect(screen.getByRole("status").textContent).toBe("summarySubject(Slöjd|1|28,7 h)");
  });

  it("shows the year's other groups with Visa grupper utan post, which only a chosen subject offers", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await pick(user, "Slöjd");
    expect(withoutPosts()).not.toBeChecked();

    await user.click(withoutPosts()!);
    expect(sectionHeadings()).toEqual(["classesSection (sectionShown(1|1))", "teachingGroupsSection (sectionShown(1|1))"]);
    // A row to add Slöjd on, counted in Slöjd: nothing yet.
    expect(hoursFor("Ma71")).toBe("0 h");
    expect(screen.getByLabelText("cellLabel(Ma71|Slöjd)")).toBeInTheDocument();

    await pick(user, "subjectFilter.all");
    expect(withoutPosts()).toBeNull();
  });

  it("shows a teaching group that replaces the subject, and a half by its own post only", async () => {
    state.groups = loaded([
      ...groups,
      { id: "g-sva", academicYearId: "y1", name: "SvA7", kind: "TEACHING_GROUP", gradeLevel: null, replacesSubjectId: "s-so" },
      { id: "g-7a1", academicYearId: "y1", name: "7A:1", kind: "TEACHING_GROUP", gradeLevel: 7, halfOfId: "g-7a" },
      { id: "g-7a2", academicYearId: "y1", name: "7A:2", kind: "TEACHING_GROUP", gradeLevel: 7, halfOfId: "g-7a" },
    ]);
    state.requirements = loaded([
      ...requirements,
      { ...requirements[1]!, id: "r-sl-half", studentGroupId: "g-7a1", recurrence: "ALL_WEEKS" },
    ]);
    const user = userEvent.setup();
    render(<RequirementsPage />);

    await pick(user, "Samhällsorientering");
    expect(screen.getByText("SvA7")).toBeInTheDocument();
    expect(screen.queryByText("7A:1")).toBeNull();
    // SvA7's lessons are not SO's: it is a row here, and counts nothing.
    expect(hoursFor("SvA7")).toBe("0 h");

    await pick(user, "Slöjd");
    expect(screen.queryByText("SvA7")).toBeNull();
    expect(screen.getByText("7A:1")).toBeInTheDocument();
    expect(screen.queryByText("7A:2")).toBeNull();
    expect(sectionHeadings()).toEqual(["classesSection (sectionShown(1|1))", "teachingGroupsSection (sectionShown(1|4))"]);
  });

  it("opens the dialog of the cell pressed, by its row and its column", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await pick(user, "Samhällsorientering");
    await user.click(screen.getByLabelText("cellLabelPeriod(7A|Samhällsorientering|2|60|badgeOdd)"));
    expect(screen.getByRole("dialog")).toHaveTextContent("7A · Samhällsorientering");
    // Dela i halvklass is offered on the post as before.
    expect(screen.getByRole("button", { name: "termHalves.action" })).toBeInTheDocument();
  });

  it("says plainly when no group is in the subject, and points at the checkbox beside the picker", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await pick(user, "Bild");

    expect(screen.getByRole("heading", { name: "subjectFilter.emptyTitle(Bild)" })).toBeInTheDocument();
    expect(screen.getByText("subjectFilter.empty")).toBeInTheDocument();
    expect(screen.queryByText("7A")).toBeNull();
    // Review #297, LÅG-2: the view's own button took itself away and left
    // focus on the body. It has none now; the checkbox is the next stop after
    // the picker, and stays where it is when the rows come.
    expect(within(matrix()).queryByRole("button")).toBeNull();
    await user.tab();
    expect(withoutPosts()).toHaveFocus();
    await user.keyboard(" ");
    expect(screen.getByText("7A")).toBeInTheDocument();
    expect(screen.getByText("Ma71")).toBeInTheDocument();
    expect(withoutPosts()).toBeChecked();
    expect(withoutPosts()).toHaveFocus();
  });

  it("exports every subject whatever the matrix shows", async () => {
    const user = userEvent.setup();
    render(<RequirementsPage />);
    await pick(user, "Slöjd");
    await user.click(exportButton());

    await waitFor(() => expect(mockDownloadCsv).toHaveBeenCalledTimes(1));
    const [, file] = mockDownloadCsv.mock.calls[0] as [string, string];
    expect(file).toContain("7A;SO;2;60;0;0;;;udda;;");
    expect(file).toContain("7A;SL;2;60;0;0;;;jamna;;");
  });

  describe("in the address", () => {
    it("reads ?subject= as the year is read", async () => {
      window.history.replaceState(null, "", "/?subject=s-sl");
      render(<RequirementsPage />);
      await waitFor(() => expect(subjectHeaders()).toEqual(["SL"]));
    });

    it("reads an id that is no subject of the school as Alla ämnen", async () => {
      window.history.replaceState(null, "", "/?subject=s-gone");
      render(<RequirementsPage />);
      await waitFor(() => expect(screen.getByRole("combobox", { name: "subjectFilter.label" })).toHaveTextContent("subjectFilter.all"));
      expect(subjectHeaders()).toEqual(["BI", "SL", "SO", "ÖV"]);
    });

    it("writes the choice beside ?year=, and takes it out for Alla ämnen", async () => {
      twoYears();
      window.history.replaceState(null, "", "/?year=y1");
      const user = userEvent.setup();
      render(<RequirementsPage />);

      await pick(user, "Bild");
      expect(window.location.search).toBe("?year=y1&subject=s-bi");
      await pick(user, "subjectFilter.all");
      expect(window.location.search).toBe("?year=y1");
    });

    it("keeps the subject when the läsår changes, the subjects being the school's", async () => {
      twoYears();
      const user = userEvent.setup();
      render(<RequirementsPage />);
      await pick(user, "Bild");
      expect(screen.getByRole("heading", { name: "subjectFilter.emptyTitle(Bild)" })).toBeInTheDocument();

      await user.click(screen.getByRole("combobox", { name: "yearLabel" }));
      await user.click(screen.getByRole("option", { name: "2027/2028" }));
      // Next year's 8B reads Bild: 1 × 60 all year, 43 weeks = 43 h.
      expect(subjectHeaders()).toEqual(["BI"]);
      expect(hoursFor("8B")).toBe("43 h");
      // The läsår is in the address too (review of #297, LÅG-3): a reload or a shared link opens on it.
      expect(window.location.search).toBe("?subject=s-bi&year=y2");
    });

    it("writes the läsår to the address when the picker changes, beside the subject and whatever else is there", async () => {
      twoYears();
      window.history.replaceState(null, "", "/?subject=s-bi&other=1");
      const user = userEvent.setup();
      render(<RequirementsPage />);

      await user.click(screen.getByRole("combobox", { name: "yearLabel" }));
      await user.click(screen.getByRole("option", { name: "2027/2028" }));
      expect(window.location.search).toBe("?subject=s-bi&other=1&year=y2");

      await user.click(screen.getByRole("combobox", { name: "yearLabel" }));
      await user.click(screen.getByRole("option", { name: "2026/2027" }));
      expect(window.location.search).toBe("?subject=s-bi&other=1&year=y1");
    });

    it("opens on the läsår the address names after a reload", async () => {
      twoYears();
      const user = userEvent.setup();
      const first = render(<RequirementsPage />);
      await user.click(screen.getByRole("combobox", { name: "yearLabel" }));
      await user.click(screen.getByRole("option", { name: "2027/2028" }));
      first.unmount();

      render(<RequirementsPage />);
      await waitFor(() => expect(screen.getByRole("combobox", { name: "yearLabel" })).toHaveTextContent("2027/2028"));
    });

    // Review of #297, LÅG-3: Visa grupper utan post is gone with Alla ämnen and came back ticked with the next subject.
    it("unticks Visa grupper utan post when Alla ämnen takes the checkbox away, so the next subject opens as its posts", async () => {
      const user = userEvent.setup();
      render(<RequirementsPage />);
      await pick(user, "Slöjd");
      await user.click(withoutPosts()!);
      expect(withoutPosts()).toBeChecked();

      await pick(user, "subjectFilter.all");
      await pick(user, "Bild");

      expect(withoutPosts()).not.toBeChecked();
    });

    it("keeps Visa grupper utan post ticked from one subject to the next, which is a choice the checkbox shows", async () => {
      const user = userEvent.setup();
      render(<RequirementsPage />);
      await pick(user, "Slöjd");
      await user.click(withoutPosts()!);

      await pick(user, "Bild");

      expect(withoutPosts()).toBeChecked();
    });
  });
});
