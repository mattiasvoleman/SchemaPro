import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import TimetablePage from "./page";
import { loadLessonDialogs } from "./timetable-lazy";
import { buildIcs } from "@/lib/ics";
import { exportTimetablePdf } from "@/lib/pdf";
import { ApiError } from "@/lib/api";
import { ProfileProvider } from "@/components/profile-context";
import type { Profile } from "@/lib/types";
import { fillPreview } from "@/lib/fill-store";
import { readerMovedOn } from "@/lib/beside-layout";
import { swapPreview } from "@/lib/swap-store";
import type { SwapProposal } from "@/lib/swaps";
import { paletteColour } from "@/lib/card-palette";

/**
 * Whose week is on screen.
 *
 * The filter asked `lesson.studentGroupId === groupFilter`, a NAME question of
 * data that is a set — so filtering to 4.1 hid the half of 4.1 sitting in 4ma1,
 * while the pupils in that half saw the lesson on their own phones the whole
 * time. lib/lesson-audience.ts is not mocked here: the interesting failure is a
 * WIRING failure — the wrong group passed, the roster never passed, the map
 * rebuilt on the wrong key — and every one of those survives a mocked library.
 */

const state = vi.hoisted(() => ({
  // undefined models a board never read: the first request failed.
  lessons: [] as unknown[] | undefined,
  /** The last read of the lessons failed (a first read, or a refetch over a cached board). */
  lessonsFailed: false,
  // undefined models the query in flight, which is a different fact from an
  // empty roster and must reach the page as one.
  memberships: [] as unknown[] | undefined,
  lunchSettings: null as unknown,
  // undefined models the query in flight; [] is a year the solver has not
  // yet placed a meal for. The notice must tell the two apart.
  sittings: [] as unknown[] | undefined,
  // The saved versions, and the snapshot the dialog fetches for the one being
  // compared.
  versions: [] as unknown[],
  snapshot: null as unknown,
  // Next year's grundschema, which useMasterLessons answers for "y-2".
  nextLessons: [] as unknown[],
  /** The year each year-keyed read was last asked for. */
  askedFor: {} as Record<string, string | null>,
  /** The years themselves still on their way (the page's state ladder). */
  yearsLoading: false,
  /** The year's timplansposter: only their blockId is read here (Block i schemat). */
  requirements: [] as unknown[],
  /** The weekly rows that close an hour (resource availability), as useConstraints reads them. */
  constraints: [] as unknown[],
  frameTimes: [] as unknown[],
  /** GROUPS and PEOPLE unless a row adds to them; null between tests. */
  groups: null as unknown[] | null,
  people: null as unknown[] | null,
  /** ROOMS unless a row brings its own; null between tests. */
  rooms: null as unknown[] | null,
  /** The läsår's lov (SchoolBreaks), for the weeks no lesson is written in. */
  breaks: [] as unknown[],
}));

/*
 * Block i schemat (components/schedule/block-cards.tsx): the year's block
 * names as PostgREST answers them, and the card's own writes, which go to the
 * gateway past the page's mutation hooks.
 */
const blockNames = vi.hoisted(() => ({
  read: vi.fn(async () => ({ data: [{ id: "b-sv", academicYearId: "y-1", name: "Språkval åk 4" }], error: null })),
}));
/**
 * The router's own search of the address, which the page's watcher of navigations reads (address-follows-navigation.tsx): null, as outside a router, until a test says a navigation happened.
 */
const router = vi.hoisted(() => ({ search: null as URLSearchParams | null }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useSearchParams: () => router.search }));

vi.mock("@/utils/supabase/client", () => ({
  createClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ order: blockNames.read }) }) }),
  }),
}));
const blockApi = vi.hoisted(() => ({ patch: vi.fn(), post: vi.fn(), tray: vi.fn() }));
/** Ändra från vecka N (E6-3): the module of its write, which the page fetches with the first of it. */
const splitSave = vi.hoisted(() => ({ saveFrom: vi.fn(async () => undefined), mergeHalves: vi.fn(async () => undefined) }));
vi.mock("./split-save", () => splitSave);
/** Lägg ett första schema's read (lib/first-schedule.ts): no run unless a test says one. */
const firstSchedule = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...real,
    api: {
      ...real.api,
      patch: blockApi.patch,
      post: blockApi.post,
      // Att lägga's tray (lib/board-tray.ts): what the test says it is, and the real client's reads for everything else.
      get: (path: string, ...rest: unknown[]) =>
        path.startsWith("/api/v1/board-tray")
          ? blockApi.tray(path)
          : path.startsWith("/api/v1/first-schedule")
            ? firstSchedule.read(path)
            : (real.api.get as (path: string, ...rest: unknown[]) => Promise<unknown>)(path, ...rest),
    },
  };
});

/**
 * The year choice (lib/planning-year.ts), as a hook with the real one's
 * contract: this year unless next year was picked, and the gateway's rosters
 * only for next year. What the gateway sends is the test's to set; whether
 * the page lays it over its people is what is under test.
 */
const planning = vi.hoisted(() => ({
  active: {
    id: "y-1",
    name: "2026/27",
    isActive: true,
    predecessorId: null as string | null,
    startDate: "2026-08-17",
    endDate: "2027-06-11",
    /** Absent is NIOARIG; the tioårig rast rows set it and put it back. */
    gradeNumbering: undefined as "NIOARIG" | "TIOARIG" | undefined,
  },
  successor: null as null | {
    id: string;
    name: string;
    isActive: boolean;
    predecessorId: string | null;
    startDate: string;
    endDate: string;
    gradeNumbering?: "NIOARIG" | "TIOARIG";
  },
  rosters: null as unknown,
  /** What the page asks the year hook to do after a navigation it did not write (lib/planning-year.ts: put the year back into the address); a spy, since the hook is replaced here. */
  keepInAddress: vi.fn(),
}));

vi.mock("@/lib/planning-year", async () => {
  const { useState } = await import("react");
  return {
    usePlanningYear: () => {
      const [yearId, setYearId] = useState(planning.active.id);
      const year =
        [planning.active, planning.successor].find((entry) => entry?.id === yearId) ??
        planning.active;
      return {
        year,
        active: planning.active,
        successor: planning.successor,
        choose: setYearId,
        keepInAddress: planning.keepInAddress,
        rosters: year.isActive ? null : planning.rosters,
        rostersFailed: false,
      };
    },
  };
});

const noMutation = { mutateAsync: vi.fn().mockResolvedValue({ id: "x" }), isPending: false };

/** The room optimisation's two calls, each a spy a wiring test can steer. */
const roomOptimization = {
  propose: { mutateAsync: vi.fn(), isPending: false },
  apply: { mutateAsync: vi.fn(), isPending: false },
};

/** The three verbs of a meal placed by hand, each a spy a test can read. */
const lunch = {
  create: { mutateAsync: vi.fn(), isPending: false },
  update: { mutateAsync: vi.fn(), isPending: false },
  remove: { mutateAsync: vi.fn(), isPending: false },
};

vi.mock("@/lib/queries", () => ({
  // Read by the page's state ladder only; the year itself comes from the
  // usePlanningYear mock above.
  useAcademicYears: () => ({ isLoading: state.yearsLoading, isError: false }),
  useMasterLessons: (yearId: string | null) => {
    state.askedFor.lessons = yearId;
    return {
      data: yearId === "y-2" ? state.nextLessons : state.lessons,
      isLoading: false,
      isError: state.lessonsFailed,
    };
  },
  useGroups: () => ({ data: state.groups ?? GROUPS }),
  usePeople: () => ({ data: state.people ?? PEOPLE }),
  useRooms: () => ({ data: state.rooms ?? ROOMS }),
  useSubjects: () => ({ data: SUBJECTS }),
  useRequirements: (yearId: string | null) => {
    state.askedFor.requirements = yearId;
    return { data: state.requirements };
  },
  useConstraints: () => ({ data: state.constraints }),
  useGroupMemberships: () => ({ data: state.memberships }),
  useFrameTimes: () => ({ data: state.frameTimes }),
  useLunchSettings: () => ({ data: state.lunchSettings }),
  useLunchSittings: (yearId: string | null) => {
    state.askedFor.sittings = yearId;
    return { data: state.sittings };
  },
  useLunchSittingMutations: () => lunch,
  useRoomPreferences: () => ({ data: [] }),
  useRasts: () => ({ data: RASTS }),
  // Read by the Lektionstid panel once it is opened, and by the page for the weeks no lesson is written in: of one year.
  useSchoolBreaks: (yearId: string | null) => ({ data: yearId === "y-1" ? state.breaks : undefined }),
  useScheduleVersions: () => ({ data: state.versions }),
  useScheduleVersionDetail: (id: string | null) => ({ data: id ? state.snapshot : null }),
  useScheduleVersionActions: () => ({
    save: noMutation,
    restore: noMutation,
    remove: noMutation,
  }),
  // Imported by the room optimisation dialog the page renders.
  useRoomOptimization: () => roomOptimization,
  useCreateMasterLesson: () => noMutation,
  useUpdateMasterLesson: () => noMutation,
  useDeleteMasterLesson: () => noMutation,
}));

/*
 * Publicering (lib/publication-queries.ts) as the gateway would answer: the
 * school's mode, a timeline whose today is Saturday 2026-10-10, the draft's
 * changes in utkastläge, and a dry run whose warnings a row can switch on.
 */
const publication = vi.hoisted(() => ({
  mode: "DIRECT" as "DIRECT" | "DRAFT",
  needsAcknowledgement: false,
  draftPending: false,
  /** The teacher the draft's removed lesson carries; null is a lesson with none. */
  draftTeacher: null as string | null,
  publish: { mutateAsync: vi.fn(), isPending: false },
}));
vi.mock("@/lib/publication-queries", () => ({
  usePublicationSettings: () => ({ data: { publishMode: publication.mode }, isError: false }),
  usePublicationTimeline: (yearId: string | null) => ({
    data: yearId
      ? { academicYearId: yearId, today: "2026-10-10", publications: [], segments: [], validNow: null }
      : undefined,
    isError: false,
  }),
  // Direkt's own figure (G2) is the badge's tests' (publication-badge.test.tsx): here every lesson is in the calendar.
  usePendingLessons: () => ({ data: undefined }),
  useDraftState: (_yearId: string | null, enabled: boolean) => ({
    data: enabled
      ? {
          academicYearId: "y-1",
          publishMode: "DRAFT",
          publicationId: "p-1",
          added: [],
          changed: [
            {
              before: { id: "l-slojd", subjectId: "s-sl", studentGroupId: "g-41", teacherId: null, coTeacherId: null, roomId: null, dayOfWeek: 1, startTime: "11:00", endTime: "12:00", isParked: false },
              after: { id: "l-slojd", subjectId: "s-sl", studentGroupId: "g-41", teacherId: null, coTeacherId: null, roomId: null, dayOfWeek: 2, startTime: "11:00", endTime: "12:00", isParked: false },
            },
          ],
          removed: [{ id: "l-gone", subjectId: "s-sl", studentGroupId: "g-41", teacherId: publication.draftTeacher, coTeacherId: null, roomId: null, dayOfWeek: 3, startTime: "08:00", endTime: "09:00", isParked: false }],
          pendingRemovals: 0,
        }
      : undefined,
  }),
  usePublicationPreview: (range: { academicYearId: string; validFrom: string; validTo: string } | null) => ({
    data: range
      ? {
          ...range,
          publishMode: publication.mode,
          result: { created: 120, cancelled: 2, skipped: 30, fromDate: range.validFrom, toDate: range.validTo },
          gates: publication.needsAcknowledgement
            ? [{ code: "PUB_NO_ROOM", severity: "WARN", count: 1, items: [{ label: "Slöjd · 4.1, mån 11:00" }], params: {} }]
            : [],
          refused: false,
          needsAcknowledgement: publication.needsAcknowledgement,
          digest: "d".repeat(64),
        }
      : undefined,
    isFetching: false,
    isError: false,
  }),
  usePublishTimetable: () => publication.publish,
}));
vi.mock("@/lib/publication-draft-notice", () => ({
  draftPendingFor: vi.fn(async () => publication.draftPending),
}));

vi.mock("@/lib/use-timetable-realtime", () => ({
  useTimetableRealtime: () => ({ peers: [], setEditing: vi.fn() }),
}));
// The question before a change in Direkt that reaches families reads the gateway through react-query, which these tests do not provide. It is
// held on its own (lib/use-direct-reach-ask.test.tsx); here a write is run as it is.
const direct = vi.hoisted(() => ({ ask: <T,>(run: () => Promise<T>) => run(), question: null }));
vi.mock("@/lib/use-direct-reach-ask", () => ({ useDirectReachAsk: () => direct }));
// The page links to the version history; next-intl's navigation helper pulls in
// the Next router, which has no place in a question about who is on screen.
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...rest }: { children: React.ReactNode }) => (
    <a {...rest}>{children}</a>
  ),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/ics", () => ({ buildIcs: vi.fn(), downloadIcs: vi.fn() }));
vi.mock("@/lib/pdf", () => ({ exportTimetablePdf: vi.fn() }));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        values
          ? `${namespace}.${key}(${Object.values(values).join("|")})`
          : `${namespace}.${key}`,
      // engineMessage asks before it renders a code; every key exists here.
      { has: () => true },
    ),
}));

const toasts = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: toasts }));

/*
 * Justera as it really is, unless a row says its chunk did not arrive: then it
 * throws while it renders, which is what lazy() does with a fetch that failed
 * (see "a lesson dialog whose code does not arrive").
 */
/*
 * The sentence of a refusal is fetched with the lesson dialogs' chunk (lib/use-api-error-text.ts, handed that chunk's loader by the two hooks): a card pressed in the tick the page was drawn would be
 * refused in general words, which no reader can do. A test that presses at once waits for the chunk the hook waits for, and one turn more for its state to be set (under a loaded runner the chunk
 * takes longer than the test's first press).
 */
const sentencesCame = () =>
  act(async () => {
    await loadLessonDialogs();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const lessonDialogsLoad = vi.hoisted(() => ({ fail: false }));
vi.mock("@/components/schedule/lesson-edit-dialog", async (importOriginal) => {
  const { createElement } = await import("react");
  const real =
    await importOriginal<typeof import("@/components/schedule/lesson-edit-dialog")>();
  return {
    ...real,
    LessonEditDialog: (props: Parameters<typeof real.LessonEditDialog>[0]) => {
      if (lessonDialogsLoad.fail) throw new Error("Failed to load chunk lesson-dialogs");
      return createElement(real.LessonEditDialog, props);
    },
  };
});

/*
 * The selection's bar as it really is, unless a row says its chunk did not
 * arrive: then it throws while it renders, as lazy() does with a fetch that
 * failed. Every draw is noted, so a row can see that the bar was in hand
 * before anything was selected.
 */
const selectionBarLoad = vi.hoisted(() => ({ fail: false, draws: [] as boolean[] }));
vi.mock("@/components/schedule/selection-bar", async (importOriginal) => {
  const { createElement } = await import("react");
  const real = await importOriginal<typeof import("@/components/schedule/selection-bar")>();
  return {
    ...real,
    SelectionBar: (props: Parameters<typeof real.SelectionBar>[0]) => {
      selectionBarLoad.draws.push(props.shown);
      if (selectionBarLoad.fail) throw new Error("Failed to load chunk lesson-dialogs");
      return createElement(real.SelectionBar, props);
    },
  };
});

/*
 * The code-split pieces (./timetable-lazy.ts) as they really are, except that a row can hand the page a wrapper
 * that rejects: what lazy() holds after a fetch that did not arrive. A mocked module cannot be made to fail a
 * dynamic import() the same way twice (the first fetch of a chunk is the only one a factory can fail), so the
 * failure is put on the wrapper the page reads, and it is taken away by the page's own reset call, as a new
 * wrapper is: the row sees whether the page asks for one where it caught the failure, and draws from it.
 */
const brokenPieces = vi.hoisted(() => ({ dialogs: false, panel: false, bar: false, versions: false, rooms: false, swaps: false, stubborn: false, pickers: false, pickersOnTheWay: false }));
vi.mock("./timetable-lazy", async (importOriginal) => {
  const real = await importOriginal<typeof import("./timetable-lazy")>();
  const { lazy } = await import("react");
  const rejects = () => lazy(() => Promise.reject(new Error("Failed to load chunk")));
  const brokenDialogs = { ...real.lessonDialogs, LessonEditDialog: rejects() };
  const brokenPanel = rejects();
  const brokenBar = rejects();
  const brokenVersions = rejects();
  const brokenRooms = rejects();
  const brokenSwaps = rejects();
  // The toolbar's pickers (B1): a fetch that failed, and one that has not come yet.
  const brokenPickers = rejects();
  const pickersOnTheWay = lazy(() => new Promise<never>(() => undefined));
  return {
    ...real,
    get ViewControls() {
      return brokenPieces.pickers ? brokenPickers : brokenPieces.pickersOnTheWay ? pickersOnTheWay : real.ViewControls;
    },
    get lessonDialogs() {
      return brokenPieces.dialogs ? brokenDialogs : real.lessonDialogs;
    },
    get LessonTimePanel() {
      return brokenPieces.panel ? brokenPanel : real.LessonTimePanel;
    },
    get SelectionBar() {
      return brokenPieces.bar ? brokenBar : real.SelectionBar;
    },
    get VersionsDialog() {
      return brokenPieces.versions ? brokenVersions : real.VersionsDialog;
    },
    get RoomOptimizationDialog() {
      return brokenPieces.rooms ? brokenRooms : real.RoomOptimizationDialog;
    },
    get SwapDialog() {
      return brokenPieces.swaps ? brokenSwaps : real.SwapDialog;
    },
    // `stubborn` is a chunk that keeps failing: a new wrapper fails again.
    resetVersionsDialog() {
      brokenPieces.versions = brokenPieces.stubborn;
      real.resetVersionsDialog();
    },
    resetRoomOptimizationDialog() {
      brokenPieces.rooms = brokenPieces.stubborn;
      real.resetRoomOptimizationDialog();
    },
    resetSwapDialog() {
      brokenPieces.swaps = brokenPieces.stubborn;
      real.resetSwapDialog();
    },
    resetLessonDialogs() {
      brokenPieces.dialogs = false;
      real.resetLessonDialogs();
    },
    resetLessonTimePanel() {
      brokenPieces.panel = false;
      real.resetLessonTimePanel();
    },
    resetSelectionBar() {
      brokenPieces.bar = false;
      real.resetSelectionBar();
    },
  };
});

/*
 * Byten och flyttar asks the gateway through queries this file does not provide a client for, and no row here is about what it says: it is drawn as
 * a dialog that says so, which is all the rows that open it (after a piece did not arrive) ask of it.
 */
vi.mock("@/components/schedule/swap-dialog", async () => {
  const { createElement } = await import("react");
  return {
    SwapDialog: ({ open }: { open: boolean }) => (open ? createElement("div", { role: "dialog" }, "swapDialogStub") : null),
    // Byt and Gör plats (E5a): the list says what it was asked, and nothing else (its own rows are components/schedule/swap-proposals.test.tsx).
    SwapProposals: ({ ask, guard }: { ask: unknown; guard?: unknown }) =>
      createElement("div", { "data-testid": "proposals-stub", "data-ask": JSON.stringify(ask), "data-guard": typeof guard }),
    SwapPairDialog: () => null,
  };
});

/* The two exports as they really are, unless a row says their chunk did not arrive. */
const exportsLoad = vi.hoisted(() => ({ fail: false }));
vi.mock("./timetable-exports", async (importOriginal) => {
  const real = await importOriginal<typeof import("./timetable-exports")>();
  const arrive = () => {
    if (exportsLoad.fail) throw new Error("Failed to load chunk timetable-exports");
  };
  return {
    ...real,
    exportIcs: async (input: Parameters<typeof real.exportIcs>[0]) => {
      arrive();
      return real.exportIcs(input);
    },
    exportPdf: async (input: Parameters<typeof real.exportPdf>[0]) => {
      arrive();
      return real.exportPdf(input);
    },
  };
});

// ---------------------------------------------------------------------------
// One year group, split the way Swedish schools actually split it.
//
//   4.1  Alva, Bo, Cim, Dag        4.2  Eva, Fia
//   4ma1 Alva, Bo, Eva             4ma2 Cim, Dag
//
// Monday: 4ma1 has Matematik, 4ma2 has Matematik, 4.2 has Idrott with 4.1
// invited, and 5.1 has Slöjd that touches nobody in year four.
// ---------------------------------------------------------------------------

const GROUPS = [
  { id: "g-41", academicYearId: "y-1", name: "4.1", kind: "CLASS", gradeLevel: 4 },
  { id: "g-42", academicYearId: "y-1", name: "4.2", kind: "CLASS", gradeLevel: 4 },
  { id: "g-51", academicYearId: "y-1", name: "5.1", kind: "CLASS", gradeLevel: 5 },
  // Outside the 4-6 rast, so the band test has a class the rast does not reach.
  { id: "g-71", academicYearId: "y-1", name: "7.1", kind: "CLASS", gradeLevel: 7 },
  {
    id: "g-ma1",
    academicYearId: "y-1",
    name: "4ma1",
    kind: "TEACHING_GROUP",
    gradeLevel: null,
  },
  {
    id: "g-ma2",
    academicYearId: "y-1",
    name: "4ma2",
    kind: "TEACHING_GROUP",
    gradeLevel: null,
  },
  // Next year's 5.1: this year's 4.1, rolled over and not yet active. Same
  // name as this year's 5.1, no lesson in this schedule.
  { id: "g-next-51", academicYearId: "y-2", name: "5.1", kind: "CLASS", gradeLevel: 5 },
  // Next year's 5.2 (this year's 4.2), and its maths group, carried at the
  // rollover with Alva in it.
  { id: "g-next-52", academicYearId: "y-2", name: "5.2", kind: "CLASS", gradeLevel: 5 },
  {
    id: "g-next-5ma",
    academicYearId: "y-2",
    name: "5ma1",
    kind: "TEACHING_GROUP",
    gradeLevel: null,
  },
];

/** One every-day rast for year four, so the bands have something to draw. */
const RASTS = [
  {
    id: "r-1",
    name: "Förmiddagsrast",
    minGradeLevel: 4,
    maxGradeLevel: 6,
    dayOfWeek: null,
    startTime: "09:40:00",
    endTime: "10:00:00",
  },
];

const SUBJECTS = [
  { id: "s-ma", name: "Matematik", code: "MA", color: null },
  { id: "s-id", name: "Idrott", code: "ID", color: null },
  { id: "s-sl", name: "Slöjd", code: "SL", color: null },
  { id: "s-mu", name: "Musik", code: "MU", color: null },
];

const pupil = (id: string, firstName: string, studentGroupId: string) => ({
  id,
  role: "STUDENT" as const,
  firstName,
  lastName: "Elev",
  email: `${id}@skola.se`,
  phone: null,
  isActive: true,
  invitedAt: null,
  studentGroupId,
});

const PEOPLE = [
  {
    id: "t-1",
    role: "TEACHER" as const,
    firstName: "Karin",
    lastName: "Ek",
    email: "karin@skola.se",
    phone: null,
    isActive: true,
    invitedAt: null,
    studentGroupId: null,
  },
  {
    id: "t-2",
    role: "TEACHER" as const,
    firstName: "Nils",
    lastName: "Berg",
    email: "nils@skola.se",
    phone: null,
    isActive: true,
    invitedAt: null,
    studentGroupId: null,
  },
  pupil("p-alva", "Alva", "g-41"),
  pupil("p-bo", "Bo", "g-41"),
  pupil("p-cim", "Cim", "g-41"),
  pupil("p-dag", "Dag", "g-41"),
  pupil("p-eva", "Eva", "g-42"),
  pupil("p-fia", "Fia", "g-42"),
];

const MEMBERSHIPS = [
  { studentId: "p-alva", studentGroupId: "g-ma1" },
  { studentId: "p-bo", studentGroupId: "g-ma1" },
  { studentId: "p-eva", studentGroupId: "g-ma1" },
  { studentId: "p-cim", studentGroupId: "g-ma2" },
  { studentId: "p-dag", studentGroupId: "g-ma2" },
];

function lesson(
  id: string,
  subjectId: string,
  studentGroupId: string,
  startTime: string,
  overrides: {
    extraGroupIds?: string[];
    studentIds?: string[];
    teacherId?: string;
    roomId?: string;
  } = {},
) {
  return {
    id,
    academicYearId: "y-1",
    subjectId,
    studentGroupId,
    teacherId: overrides.teacherId ?? "t-1",
    coTeacherId: null as string | null,
    roomId: overrides.roomId ?? null,
    dayOfWeek: 1,
    startTime,
    endTime: `${String(Number(startTime.slice(0, 2)) + 1).padStart(2, "0")}:00`,
    isLocked: false,
    isParked: false,
    recurrence: "ALL_WEEKS",
    startDate: null as string | null,
    endDate: null as string | null,
    extraGroupIds: overrides.extraGroupIds ?? [],
    studentIds: overrides.studentIds ?? [],
  };
}

/*
 * Two rooms, so the room filter has something to tell apart. Named so that
 * neither contains a subject name: subjectsOnScreen matches substrings across
 * every button on the page, and a room called "Slöjdsalen" would be counted as
 * the subject Slöjd being on screen.
 */
const ROOMS = [
  { id: "r-sal", name: "A1" },
  { id: "r-verkstad", name: "Verkstaden" },
];

const LESSONS = [
  lesson("l-ma1", "s-ma", "g-ma1", "08:00"),
  // The one lesson that is somebody else's and somewhere: it is what the
  // teacher and room filters are read against.
  lesson("l-ma2", "s-ma", "g-ma2", "09:00", { teacherId: "t-2", roomId: "r-sal" }),
  lesson("l-idrott", "s-id", "g-42", "10:00", { extraGroupIds: ["g-41"] }),
  lesson("l-slojd", "s-sl", "g-51", "11:00"),
  lesson("l-musik", "s-mu", "g-51", "12:00", {
    studentIds: ["p-alva"],
    roomId: "r-verkstad",
  }),
];

/**
 * jsdom computes no layout, so the grid's pointer-to-slot maths would bail out
 * on the zeros getBoundingClientRect returns. Pinned the same way
 * timetable-grid.test.tsx pins it: a 56px time axis and five 100px day columns.
 */
const GRID_RECT = {
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: 556,
  bottom: 528,
  width: 556,
  height: 528,
  toJSON: () => ({}),
} as DOMRect;

const TRAY_RECT = {
  x: 600,
  y: 0,
  top: 0,
  left: 600,
  right: 800,
  bottom: 200,
  width: 200,
  height: 200,
  toJSON: () => ({}),
} as DOMRect;

beforeEach(() => {
  cleanup();
  // What the page shows is in the address (lib/timetable-address.ts), and the address of a jsdom window lasts from one test of a file to the next: each test starts from a page that says nothing.
  window.history.replaceState({}, "", "/");
  // Where a lesson in hand can stand is asked of the gateway (possible-layer.tsx); a test that does not set an answer gets none.
  blockApi.post.mockReset();
  blockApi.post.mockRejectedValue(new Error("the gateway is not asked in this test"));
  blockApi.tray.mockReset();
  blockApi.tray.mockResolvedValue(undefined);
  firstSchedule.read.mockReset();
  firstSchedule.read.mockResolvedValue({ run: null });
  window.localStorage.clear();
  noMutation.mutateAsync.mockClear();
  vi.mocked(buildIcs).mockClear();
  vi.mocked(exportTimetablePdf).mockClear();
  // The tray sits well to the right of the grid's body, so a drop can be
  // outside one and inside the other. jsdom lays nothing out; this is the
  // whole geometry the tests have.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    return this.closest('[data-testid="lesson-tray"]') ? TRAY_RECT : GRID_RECT;
  });
  state.lessons = LESSONS;
  state.lessonsFailed = false;
  state.memberships = MEMBERSHIPS;
  state.lunchSettings = null;
  state.sittings = [];
  state.versions = [];
  state.snapshot = null;
  state.nextLessons = [];
  state.askedFor = {};
  state.yearsLoading = false;
  state.requirements = [];
  state.constraints = [];
  state.frameTimes = [];
  state.groups = null;
  state.people = null;
  state.rooms = null;
  state.breaks = [];
  planning.successor = null;
  planning.rosters = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Drag a lesson card into Tuesday and let go.
 *
 * Sideways rather than down the day on purpose: every lesson in the fixture is
 * Karin's, so any move within Monday lands on her and the grid answers with the
 * suggestion dialog instead — a different question than this one.
 * day = floor((clientX - 56) / 100) + 1, so x=100 is Monday and x=200 Tuesday.
 */
function dragToTuesday(subject: string) {
  const card = screen
    .queryAllByRole("button")
    .find((el) => el.textContent?.includes(subject))!;
  fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });
}

/** Tick options in one of the three pickers. The menu stays open between them. */
async function tick(picker: string, ...names: string[]) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: new RegExp(`^${picker.replace(".", "\\.")}:`) }));
  for (const name of names) {
    await user.click(await screen.findByRole("checkbox", { name }));
  }
  await user.keyboard("{Escape}");
}

const filterTo = (...names: string[]) => tick("timetable.filterGroup", ...names);
const filterToTeacher = (...names: string[]) => tick("timetable.filterTeacher", ...names);
const filterToRoom = (...names: string[]) => tick("timetable.filterRoom", ...names);

/**
 * Pick one of the header's overflow actions: Optimera salar, the two exports
 * and Skriv ut sit behind "Fler åtgärder" since the header was cut to four
 * controls (the design overhaul's header rule), and each runs once the menu
 * has closed.
 */
async function fromMoreMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "timetable.moreActions" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

/** The subjects on screen, which is the whole question this page answers. */
function subjectsOnScreen(): string[] {
  return SUBJECTS.filter((subject) =>
    screen.queryAllByRole("button").some((el) => el.textContent?.includes(subject.name)),
  ).map((subject) => subject.name);
}

/*
 * A lazy() keeps a rejected fetch for good and rethrows it on every later render, so a chunk that did not
 * arrive is tried again only through a NEW wrapper: the page asks timetable-lazy.ts for one
 * (resetLessonDialogs, resetLessonTimePanel, resetSelectionBar) and reads the binding again on its next
 * render. timetable-split.test.ts shows each reset gives a new wrapper; these show the page asks for it where
 * the failure is caught, and draws from the one it is given (brokenPieces, at the top).
 */
/** The keyboard of the board is a chunk the grid fetches when it is editable: waits for it, and for its listeners to be put up. */
async function boardKeysCame() {
  await waitFor(() => expect(document.querySelector("[data-board-status]")).not.toBeNull());
  await act(async () => {});
}

describe("a piece that did not arrive is fetched again through a new wrapper", () => {
  beforeEach(() => {
    toasts.error.mockClear();
  });
  afterEach(() => {
    brokenPieces.dialogs = false;
    brokenPieces.panel = false;
    brokenPieces.bar = false;
    brokenPieces.versions = false;
    brokenPieces.rooms = false;
    brokenPieces.swaps = false;
    brokenPieces.stubborn = false;
    brokenPieces.pickers = false;
    brokenPieces.pickersOnTheWay = false;
    // The panel remembers it is open for the tab.
    try {
      sessionStorage.clear();
    } catch {}
  });

  it("opens Justera on the next press after its wrapper rejected", async () => {
    brokenPieces.dialogs = true;
    render(<TimetablePage />);
    await sentencesCame();
    const openSlojd = () => {
      const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    };

    openSlojd();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Failed to load chunk"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(brokenPieces.dialogs).toBe(false);

    openSlojd();
    expect((await screen.findByRole("dialog")).textContent).toContain("Slöjd · 5.1 · K. Ek");
    // The one failure was said once: the second press drew from the new wrapper and did not meet the first one's.
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it("has Att lägga in the toolbar: the head says how many lessons are laid, the button opens the panel under it, and the panel closes from its own button (E4)", async () => {
    blockApi.tray.mockResolvedValue({
      academicYearId: "y-1",
      bricks: [
        {
          postId: "p-1",
          nth: 1,
          partKey: "0123456789abcdef",
          lessonId: null,
          studentGroupId: "g-51",
          subjectId: "s-sl",
          teacherId: "t-1",
          coTeacherId: null,
          minutes: 60,
          recurrence: "ALL_WEEKS",
          startDate: null,
          endDate: null,
          blockId: null,
          cannotPlace: null,
          possibleTimes: null,
        },
      ],
      tally: { lessons: 10, laid: 7, placedByRow: 0, left: 3 },
      groups: [{ studentGroupId: "g-51", left: 1 }],
    });
    const user = userEvent.setup();
    // The page's own reads are the tests' mocks; Att lägga reads its tray through the query client, which the app provides.
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TimetablePage />
      </QueryClientProvider>,
    );
    // The head arrives with the lesson dialogs' chunk, which is the first of the file's to be asked for when this runs alone.
    const button = await screen.findByRole("button", { name: /boardTray\.button/ }, { timeout: 10_000 });
    expect(await screen.findByText("boardTray.head(7|10)")).toBeInTheDocument();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "boardTray.title" })).toBeNull();

    await user.click(button);
    const region = await screen.findByRole("region", { name: "boardTray.title" });
    expect(button).toHaveAttribute("aria-expanded", "true");
    // The brick is named from what the page already reads: its class, subject and teacher, and nobody's name leaves the gateway for it.
    expect(await within(region).findByText("boardTray.brick(Slöjd|5.1)")).toBeInTheDocument();
    expect(within(region).getByText(/boardTray\.detail\(Karin Ek\|60\)/)).toBeInTheDocument();
    expect(blockApi.tray).toHaveBeenCalledWith("/api/v1/board-tray?academicYearId=y-1");

    await user.click(within(region).getByRole("button", { name: "boardTray.close" }));
    expect(screen.queryByRole("region", { name: "boardTray.title" })).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the Lektionstid panel on the next press after its wrapper rejected, and closes it meanwhile", async () => {
    brokenPieces.panel = true;
    const user = userEvent.setup();
    render(<TimetablePage />);
    const button = screen.getByRole("button", { name: "timetable.lessonTime.button" });

    await user.click(button);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Failed to load chunk"));
    // Closed again by the failure, so the next press is an opening and not a closing.
    await waitFor(() => expect(button).toHaveAttribute("aria-expanded", "false"));
    expect(screen.queryByRole("region", { name: "timetable.lessonTime.region" })).toBeNull();
    expect(brokenPieces.panel).toBe(false);

    await user.click(button);
    expect(await screen.findByRole("region", { name: "timetable.lessonTime.region" })).toBeDefined();
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  // The toolbar's pickers (B1, review of #714): fetched with the lesson dialogs' chunk, and drawn as something else until they come and if they never do. view-controls.test.tsx holds that the
  // three versions are the same pickers; these hold that the page puts each where it belongs (a mutant that leaves out the fallback, or the skeleton, passed every test before).
  it("draws native pickers in place of the Radix ones when their chunk did not arrive, and a choice in them still reaches the page", async () => {
    brokenPieces.pickers = true;
    render(<TimetablePage />);
    const view = await screen.findByRole("combobox", { name: "timetable.viewLabel" });
    expect(view.tagName).toBe("SELECT");
    expect(screen.getByRole("combobox", { name: "timetable.colourLabel" }).tagName).toBe("SELECT");
    expect(screen.queryByRole("combobox", { name: "timetable.viewPerLabel" })).toBeNull();
    await userEvent.selectOptions(view, "overview");
    expect(await screen.findByRole("grid", { name: /overviewLabel/ })).toBeInTheDocument();
    // The per-picker came with the overview, as a native one as well, and it is the page's own state it sets.
    const per = await screen.findByRole("combobox", { name: "timetable.viewPerLabel" });
    expect(per.tagName).toBe("SELECT");
    await userEvent.selectOptions(per, "teacher");
    expect((per as HTMLSelectElement).value).toBe("teacher");
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("draws a skeleton of each picker, in its width, and no combobox, while their chunk is on its way", async () => {
    brokenPieces.pickersOnTheWay = true;
    const { container } = render(<TimetablePage />);
    await waitFor(() => expect(container.querySelectorAll(".animate-pulse.h-9.w-40").length).toBe(1));
    expect(container.querySelectorAll(".animate-pulse.h-9.w-36").length).toBe(1);
    expect(container.querySelectorAll(".animate-pulse.h-9.w-32").length).toBe(0);
    expect(screen.queryByRole("combobox", { name: "timetable.viewLabel" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "timetable.colourLabel" })).toBeNull();
  });

  it("shows the selection's bar at the first selection after its wrapper rejected with nothing selected", async () => {
    brokenPieces.bar = true;
    const { container } = render(<TimetablePage />);
    // Drawn, empty, as soon as the lessons are read: it rejects here, and nobody has lost anything.
    await waitFor(() => expect(brokenPieces.bar).toBe(false));
    expect(toasts.error).not.toHaveBeenCalled();
    expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull();

    // The next selection draws from the new wrapper and shows the bar at once.
    fireEvent.keyDown(container.querySelector('[data-lesson-id="l-slojd"]')!, { key: "Enter", shiftKey: true });
    expect(await screen.findByText("timetable.bulkSelected(1)")).toBeInTheDocument();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  /*
   * Versioner, Optimera salar and Byten och flyttar are fetched on their first press, each in a boundary of its own (g381-L-3). A piece that does
   * not arrive is said, the dialog is closed, the page stands, and the next press fetches through a new wrapper. Before, each stood in a Suspense
   * alone: the failure climbed to the root and Next's own error screen replaced the page.
   */
  describe("a dialog fetched on its first press", () => {
    const pageStands = () => expect(screen.getByRole("button", { name: "timetable.versions" })).toBeInTheDocument();
    const openSlojd = () => {
      const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    };

    it("Versioner: says it did not arrive, leaves the page standing, and opens on the next press", async () => {
      brokenPieces.versions = true;
      const user = userEvent.setup();
      render(<TimetablePage />);

      await user.click(screen.getByRole("button", { name: "timetable.versions" }));
      await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.dialogLoadFailed"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(brokenPieces.versions).toBe(false);
      pageStands();
      expect(subjectsOnScreen()).toContain("Slöjd");

      await user.click(screen.getByRole("button", { name: "timetable.versions" }));
      expect(await screen.findByRole("dialog")).toHaveTextContent("timetable.versionsTitle");
      expect(toasts.error).toHaveBeenCalledTimes(1);
    });

    it("Optimera salar: says it did not arrive, leaves the page standing, and opens on the next press", async () => {
      brokenPieces.rooms = true;
      const user = userEvent.setup();
      render(<TimetablePage />);

      await fromMoreMenu(user, "timetable.optimizeRooms");
      await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.dialogLoadFailed"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(brokenPieces.rooms).toBe(false);
      pageStands();
      expect(subjectsOnScreen()).toContain("Slöjd");

      await fromMoreMenu(user, "timetable.optimizeRooms");
      expect(await screen.findByRole("dialog")).toHaveTextContent("roomOptimization.title");
      expect(toasts.error).toHaveBeenCalledTimes(1);
    });

    it("Byten och flyttar: says it did not arrive, leaves the page standing, and opens on the next press", async () => {
      brokenPieces.swaps = true;
      const user = userEvent.setup();
      render(<TimetablePage />);

      const suggestSwaps = async () => {
        openSlojd();
        await user.click(await screen.findByRole("button", { name: "swaps.openButton" }));
      };
      await suggestSwaps();
      await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.dialogLoadFailed"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(brokenPieces.swaps).toBe(false);
      pageStands();
      expect(subjectsOnScreen()).toContain("Slöjd");

      await suggestSwaps();
      expect(await screen.findByRole("dialog")).toHaveTextContent("swapDialogStub");
      expect(toasts.error).toHaveBeenCalledTimes(1);
    });

    it("does not fetch again behind the school's back when the piece keeps failing: the next attempt waits for a press", async () => {
      brokenPieces.versions = true;
      brokenPieces.stubborn = true;
      const user = userEvent.setup();
      render(<TimetablePage />);

      await user.click(screen.getByRole("button", { name: "timetable.versions" }));
      await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
      // Time for a loop to show itself: nobody presses, so nothing more is said.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(toasts.error).toHaveBeenCalledTimes(1);
      pageStands();

      // A press tries again, and says so again.
      await user.click(screen.getByRole("button", { name: "timetable.versions" }));
      await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(2));
    });

    it("one dialog's failure leaves another, already open, where it is", async () => {
      // Optimera salar is open and fine; Versioner does not arrive. The failure closes Versioner and nothing else.
      brokenPieces.versions = true;
      const user = userEvent.setup();
      render(<TimetablePage />);
      await fromMoreMenu(user, "timetable.optimizeRooms");
      expect(await screen.findByRole("dialog")).toHaveTextContent("roomOptimization.title");

      // The room dialog is modal: the failing press is made past it, as the page does when its own code runs.
      fireEvent.click(screen.getByRole("button", { name: "timetable.versions", hidden: true }));
      await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.dialogLoadFailed"));
      expect(await screen.findByRole("dialog")).toHaveTextContent("roomOptimization.title");
    });
  });
});

describe("an administrator who teaches (Users.teaches) is a teacher of the grid", () => {
  const admin = (id: string, firstName: string, lastName: string, teaches?: boolean) => ({
    id,
    role: "SCHOOL_ADMIN" as const,
    firstName,
    lastName,
    email: `${id}@skola.se`,
    phone: null,
    isActive: true,
    invitedAt: null,
    studentGroupId: null,
    teaches,
  });

  it("offers her in the teacher filter, and not an administrator who does not teach", async () => {
    state.people = [...PEOPLE, admin("a-maja", "Maja", "Mark", true), admin("a-rolf", "Rolf", "Rektor")];
    render(<TimetablePage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^timetable\.filterTeacher:/ }));
    expect(await screen.findByRole("checkbox", { name: "Maja Mark" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Karin Ek" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Rolf Rektor" })).not.toBeInTheDocument();
  });

  it("names a lesson by the administrator who stands on it, also when her mark has been taken off", async () => {
    // The look-up of the name of the person a lesson already carries takes everybody (lib/teaching-staff.ts): the mark is
    // taken off and she stays on her lessons, and a lesson that lost its teacher's name would read as an unassigned one.
    state.people = [...PEOPLE, admin("a-rolf", "Rolf", "Rektor")];
    state.lessons = [lesson("l-slojd", "s-sl", "g-51", "11:00", { teacherId: "a-rolf" })];
    render(<TimetablePage />);
    const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    expect((await screen.findByRole("dialog")).textContent).toContain("Slöjd · 5.1 · R. Rektor");
  });

  describe("in the publish review", () => {
    afterEach(() => {
      publication.mode = "DIRECT";
      publication.draftTeacher = null;
    });

    // The review names the lessons the draft adds, changes and removes, and it names a teacher by looking her up in the
    // list the page hands it. That list is a look-up and not a pick (lib/teaching-staff.ts): a lesson keeps its teacher
    // when the mark is taken off, and its line must not turn into "Slöjd · 4.1 · tis 08:00 · ?".
    it("names the administrator on a removed lesson, also when her mark has been taken off", async () => {
      publication.mode = "DRAFT";
      publication.draftTeacher = "a-rolf";
      state.people = [...PEOPLE, admin("a-rolf", "Rolf", "Rektor")];
      const user = userEvent.setup();
      render(<TimetablePage />);

      await user.click(await screen.findByText("publishing.badgePending(2)"));

      expect(await screen.findByText("Slöjd · 4.1 · days.3 08:00–09:00 · Rolf Rektor")).toBeInTheDocument();
    });

    it("names an administrator whose mark stands, as before", async () => {
      publication.mode = "DRAFT";
      publication.draftTeacher = "a-maja";
      state.people = [...PEOPLE, admin("a-maja", "Maja", "Mark", true)];
      const user = userEvent.setup();
      render(<TimetablePage />);

      await user.click(await screen.findByText("publishing.badgePending(2)"));

      expect(await screen.findByText("Slöjd · 4.1 · days.3 08:00–09:00 · Maja Mark")).toBeInTheDocument();
    });
  });
});

describe("the week of one teacher, or several", () => {
  it("shows only what that teacher takes", async () => {
    render(<TimetablePage />);
    await filterToTeacher("Nils Berg");

    // Nils has the 4ma2 half of maths; everything else is Karin's.
    expect(subjectsOnScreen()).toEqual(["Matematik"]);
  });

  it("shows the union when two teachers are picked", async () => {
    render(<TimetablePage />);
    await filterToTeacher("Nils Berg", "Karin Ek");

    expect(subjectsOnScreen()).toEqual(["Matematik", "Idrott", "Slöjd", "Musik"]);
  });
});

describe("what is in a room, or in several", () => {
  it("shows only the lessons placed in it", async () => {
    render(<TimetablePage />);
    await filterToRoom("Verkstaden");

    expect(subjectsOnScreen()).toEqual(["Musik"]);
  });

  it("shows the union when two rooms are picked", async () => {
    render(<TimetablePage />);
    await filterToRoom("A1", "Verkstaden");

    expect(subjectsOnScreen()).toEqual(["Matematik", "Musik"]);
  });

  it("leaves out a lesson that has no room at all", async () => {
    // "Show me what is in the workshop" cannot honestly include a lesson that
    // is nowhere. Unfiltered they are all there, which is the contrast.
    render(<TimetablePage />);
    expect(subjectsOnScreen()).toContain("Idrott");

    await filterToRoom("A1");
    expect(subjectsOnScreen()).not.toContain("Idrott");
  });
});

describe("the three filters together", () => {
  it("narrows by all of them at once", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    await filterToTeacher("Nils Berg");

    // 4.1's week holds both maths halves; only the 4ma2 one is Nils's.
    expect(subjectsOnScreen()).toEqual(["Matematik"]);

    await filterToRoom("Verkstaden");
    // ...and that one is in A1, not the workshop, so nothing is left.
    expect(subjectsOnScreen()).toEqual([]);
  });
});

describe("the week of one class", () => {
  it("offers the groups of the year on screen only", async () => {
    // Between a rollover and its activation every class name exists twice.
    const user = userEvent.setup();
    render(<TimetablePage />);
    await user.click(screen.getByRole("button", { name: /^timetable\.filterGroup:/ }));
    expect(await screen.findAllByRole("checkbox", { name: "5.1" })).toHaveLength(1);
  });

  it("shows every lesson holding one of the class's pupils", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    // Matematik is filed under 4ma1 and 4ma2, neither of which is named "4.1";
    // Idrott is filed under 4.2. All three are 4.1's week. Slöjd is 5.1's, and
    // Musik reaches Alva individually.
    expect(subjectsOnScreen()).toEqual(["Matematik", "Idrott", "Musik"]);
  });

  it("shows the union when several groups are picked", async () => {
    // A rektor comparing two classes had to choose between one of them and the
    // whole school. Slöjd is 5.1's alone, so it stays out and the pair is not
    // quietly the same as "all".
    render(<TimetablePage />);
    await filterTo("4.1", "5.1");

    const shown = subjectsOnScreen();
    expect(shown).toContain("Matematik");
    expect(shown).toContain("Slöjd");
  });

  it("keeps a lesson out that reaches none of the groups picked", async () => {
    render(<TimetablePage />);
    await filterTo("4.1", "4.2");

    // Slöjd is 5.1's week and 5.1 is not in the selection.
    expect(subjectsOnScreen()).not.toContain("Slöjd");
  });

  it("stops answering the one-class questions when several are picked", async () => {
    /*
     * The rast stripe and the "2/4" badge are about a single class: whose
     * rast, and how much of WHICH class is here. With four classes on the grid
     * neither has an answer, and drawing one anyway would be drawing an answer
     * to a question nobody asked.
     */
    render(<TimetablePage />);
    await filterTo("4.1");
    expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(5);

    await filterTo("5.1");
    expect(screen.queryByText("Förmiddagsrast")).toBeNull();
  });

  it("keeps out a lesson that holds none of the class's pupils", async () => {
    render(<TimetablePage />);
    await filterTo("4.2");
    // 4ma2 is Cim and Dag, both of 4.1 — so 4.2 sees only the 4ma1 half of
    // maths, not both halves.
    expect(screen.queryAllByRole("button").filter((el) =>
      el.textContent?.includes("Matematik"),
    )).toHaveLength(1);
    expect(subjectsOnScreen()).toEqual(["Matematik", "Idrott"]);
  });

  it("leaves the unfiltered view showing everything", () => {
    render(<TimetablePage />);
    expect(subjectsOnScreen()).toEqual(["Matematik", "Idrott", "Slöjd", "Musik"]);
  });

  it("names the other class on a shared lesson instead of counting it", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    // "+1" said another class was in the room without saying which.
    const idrott = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Idrott"));
    expect(idrott?.textContent).toContain("4.2 + 4.1");
    expect(idrott?.textContent).not.toContain("+1");
  });

  it("marks how much of the class a partial lesson holds", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    const maths = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Matematik"));
    // 4ma1 is Alva and Bo of 4.1's four. Drawn as one rectangle it would claim
    // the whole class, the way an every-other-week lesson claims every week.
    expect(maths?.textContent).toContain("2/4");
    // And spelled out for a reader who cannot see the badge.
    expect(maths?.textContent).toContain("timetable.sharePupils(2|4|4.1)");
  });

  it("leaves a lesson the whole class attends unmarked", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    const idrott = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Idrott"));
    // "4/4" on a class's own lesson is noise on the common case.
    expect(idrott?.textContent).not.toContain("4/4");
    expect(idrott?.textContent).not.toContain("timetable.sharePupils");
  });

  it("marks nothing at all in the unfiltered view", () => {
    render(<TimetablePage />);
    // There is no class in view to be a fraction OF.
    expect(document.body.textContent).not.toContain("timetable.sharePupils");
  });

  it("falls back to the named lessons, not a blank grid, while the roster loads", async () => {
    state.memberships = undefined;
    render(<TimetablePage />);
    await filterTo("4.1");
    // Fewer cards, never zero: Idrott names 4.1 outright. Maths arrives when
    // the roster does, so the flicker is fewer→more rather than empty→full.
    expect(subjectsOnScreen()).toEqual(["Idrott"]);
  });
});

describe("moving a lesson that lands on more than one class", () => {
  it("names the classes before the drag takes effect", async () => {
    render(<TimetablePage />);
    // Not filtered to anything: the question is asked of the LESSON. 4ma1 holds
    // Alva and Bo of 4.1 and Eva of 4.2, so this drag moves 4.2's week too.
    dragToTuesday("Matematik");
    // Awaited: the dialog's code is fetched the first time it is needed.
    expect(await screen.findByText("timetable.sharedMoveTitle")).toBeInTheDocument();
    expect(screen.getByText(/timetable.sharedMoveBody\(4\.1, 4\.2\)/)).toBeInTheDocument();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("applies the move once it is confirmed", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    dragToTuesday("Matematik");
    // Läsbehörighet: the confirmation is the move itself.
    expect(await screen.findByRole("button", { name: "timetable.sharedMoveConfirm" })).toHaveAttribute(
      "data-writes",
      "SCHEMALAGGNING DRIFT",
    );
    await user.click(await screen.findByRole("button", { name: "timetable.sharedMoveConfirm" }));
    expect(noMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-ma1" }),
    );
  });

  it("drops the move when it is cancelled", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    dragToTuesday("Matematik");
    await user.click(await screen.findByRole("button", { name: "common.cancel" }));
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    expect(screen.queryByText("timetable.sharedMoveTitle")).toBeNull();
  });

  it("moves a lesson that stays inside one class without asking", () => {
    render(<TimetablePage />);
    // Slöjd is 5.1's alone. Asking here would make the dialog noise, and a
    // dialog that appears on every drag is one nobody reads.
    dragToTuesday("Slöjd");
    expect(screen.queryByText("timetable.sharedMoveTitle")).toBeNull();
    expect(noMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-slojd" }),
    );
  });
});

describe("exporting one class's week", () => {
  /** The lessons handed to the ICS builder, keyed by subject. */
  async function icsFor(className?: string) {
    const user = userEvent.setup();
    render(<TimetablePage />);
    if (className) await filterTo(className);
    await fromMoreMenu(user, "timetable.exportIcs");
    // Awaited: the builder is fetched when the button is pressed, so the call
    // lands a tick after the click rather than during it.
    await waitFor(() => expect(buildIcs).toHaveBeenCalled());
    const [lessons] = vi.mocked(buildIcs).mock.calls[0];
    return lessons;
  }

  it("carries the lessons the class actually attends", async () => {
    const lessons = await icsFor("4.1");
    // The export reads the same widened view the grid does, so a pupil
    // subscribing to 4.1's calendar gets their own maths — which they could
    // already see in the portal but not in the file the school handed out.
    // BOTH maths halves: 4.1's four pupils are split across 4ma1 and 4ma2, so
    // the class's week holds two maths lessons and neither is the whole class.
    expect(lessons.map((l) => l.summary)).toEqual([
      "Matematik — 4ma1",
      "Matematik — 4ma2",
      "Idrott — 4.2 + 4.1",
      "Musik — 5.1",
    ]);
  });

  it("names every class in the room, not only the owner", async () => {
    const lessons = await icsFor("4.1");
    // "Idrott — 4.2" told a 4.1 subscriber nothing about why it was in their
    // calendar at all.
    expect(lessons.find((l) => l.summary.startsWith("Idrott"))?.summary).toBe(
      "Idrott — 4.2 + 4.1",
    );
  });

  it("says how much of the class a partial lesson holds", async () => {
    const lessons = await icsFor("4.1");
    // A calendar entry is one block on a phone whether two pupils or four are
    // in it, and there is no badge to see.
    expect(lessons.find((l) => l.summary.startsWith("Matematik"))?.description)
      .toBe("Karin Ek · timetable.sharePupils(2|4|4.1)");
    expect(lessons.find((l) => l.summary.startsWith("Idrott"))?.description).toBe(
      "Karin Ek",
    );
  });

  it("leaves the unfiltered export without fractions", async () => {
    const lessons = await icsFor();
    expect(lessons).toHaveLength(5);
    expect(
      lessons.every((l) => !l.description?.includes("sharePupils")),
    ).toBe(true);
  });

  it("prints the classes and the fraction in the PDF's group column", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await filterTo("4.1");
    await fromMoreMenu(user, "timetable.exportPdf");
    await waitFor(() => expect(exportTimetablePdf).toHaveBeenCalled());
    const [{ lessons }] = vi.mocked(exportTimetablePdf).mock.calls[0];
    expect(lessons.map((l) => l.group)).toEqual([
      "4ma1 2/4",
      "4ma2 2/4",
      "4.2 + 4.1",
      "5.1 1/4",
    ]);
  });
});

describe("the rasts a class must observe", () => {
  it("draws a band for the class in view", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    // One every-day row for years 4-6, so 4.1 is bound by it on all five days.
    expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(5);
  });

  it("draws nothing for a class the rast does not reach", async () => {
    render(<TimetablePage />);
    // 7.1 is year seven; the rast is written for 4-6. A band drawn here would
    // tell a stage it is free at an hour it is taught.
    await filterTo("7.1");
    expect(screen.queryByText("Förmiddagsrast")).toBeNull();
  });

  it("draws it for another class inside the same span", async () => {
    render(<TimetablePage />);
    await filterTo("5.1");
    // Written for 4-6, and 5.1 is inside it. Matching is by overlap, so a
    // class need not be the span to be bound by it.
    expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(5);
  });

  it("draws nothing before a class is picked", () => {
    render(<TimetablePage />);
    // The default view is every class at once, and a stripe across that grid
    // would claim every stage keeps the same hours — the same reason the lunch
    // bands are hidden there.
    expect(screen.queryByText("Förmiddagsrast")).toBeNull();
  });

  /*
   * A tioårig läsår on screen (SFS 2025:729). A rast is school-wide and stated
   * in NIOARIG (grade-numbering.ts), and a TIOARIG läsår's classes are one
   * higher than the same children in it, so the page reads the class's span
   * in NIOARIG through the shown year's numbering before it asks which rasts
   * bind — the one map frames, year rules and room locks are judged by too.
   * Its 7.1 is the 6 the 4–6 rast was written for; its 4.1 the 3 it never
   * reached.
   */
  describe("in a tioårig läsår", () => {
    afterEach(() => {
      planning.active.gradeNumbering = undefined;
    });

    it("draws the 4–6 rast for 7.1, the NIOARIG 6", async () => {
      planning.active.gradeNumbering = "TIOARIG";
      render(<TimetablePage />);
      await filterTo("7.1");
      expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(5);
    });

    it("draws nothing for 4.1, the NIOARIG 3", async () => {
      planning.active.gradeNumbering = "TIOARIG";
      render(<TimetablePage />);
      await filterTo("4.1");
      expect(screen.queryByText("Förmiddagsrast")).toBeNull();
    });

    it("reads a year numbered NIOARIG as the unnumbered one above", async () => {
      // The first two rows of this describe, with the numbering spelled out.
      planning.active.gradeNumbering = "NIOARIG";
      render(<TimetablePage />);
      await filterTo("7.1");
      expect(screen.queryByText("Förmiddagsrast")).toBeNull();
      cleanup();
      window.history.replaceState({}, "", "/");
      render(<TimetablePage />);
      await filterTo("4.1");
      expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(5);
    });
  });
});

describe("what a new lesson starts out as", () => {
  /** Click the empty part of a day column, which is what opens the dialog. */
  function clickEmptySlot() {
    const column = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!.parentElement as HTMLElement;
    fireEvent.click(column, { clientX: 100, clientY: 400 });
  }

  it("presets the group and the teacher when exactly one of each is picked", async () => {
    render(<TimetablePage />);
    await filterTo("5.1");
    await filterToTeacher("Karin Ek");
    clickEmptySlot();

    // A rektor who has narrowed to one class and one teacher is about to
    // create a lesson for them; asking again would be asking twice. (The
    // dialog's code arrives on that first click: create-lesson-dialog.tsx.)
    expect(
      (await screen.findByRole("combobox", { name: "timetable.addGroup" })).textContent,
    ).toBe("5.1");
    expect(
      screen.getByRole("combobox", { name: "timetable.editTeacher" }).textContent,
    ).toBe("Karin Ek");
  });

  it("presets neither when several are picked", async () => {
    /*
     * With two teachers on screen there is no answer to "whose lesson is
     * this", and guessing one of them would put a name on a lesson the reader
     * never chose. A closed Select shows only its selected item, so the
     * dialog's own text is the whole answer.
     */
    render(<TimetablePage />);
    await filterTo("4.1", "5.1");
    await filterToTeacher("Karin Ek", "Nils Berg");
    clickEmptySlot();

    expect(
      (await screen.findByRole("combobox", { name: "timetable.editTeacher" })).textContent,
    ).toBe("timetable.noTeacher");
    // The group placeholder, not one of the two picked.
    expect(
      screen.getByRole("combobox", { name: "timetable.addGroup" }).textContent,
    ).toBe("timetable.addGroup");
  });
});

describe("the edit dialog", () => {
  it("names the lesson it opened on", async () => {
    // Three maths lessons on a Tuesday all opened on "Justera lektion" and
    // nothing else, and the reader had to remember which one they clicked.
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });

    // Awaited: the dialog's code arrives after the click when it is not yet cached.
    expect((await screen.findByRole("dialog")).textContent).toContain("Slöjd · 5.1 · K. Ek");
  });

  it("can set the lesson aside from there", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });

    await user.click(await screen.findByRole("button", { name: "timetable.park" }));

    expect(noMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-slojd", isParked: true }),
    );
  });
});

describe("a refusal of the one judge, and the krocklista (E1)", () => {
  /*
   * PATCH /master-lessons/:id says no with MASTER_LESSON_REFUSED and the reason's params (src/calendar/lesson-refusal.ts): the toast is the
   * catalogue's sentence in the reader's language, with nothing of "Schemakonflikt" in front, and the page's own count of clashes has a way
   * to the list that says each one.
   */
  beforeEach(() => {
    toasts.error.mockClear();
  });
  afterEach(() => {
    noMutation.mutateAsync.mockReset().mockResolvedValue({ id: "x" });
  });

  it("says a refused save in the catalogue's sentence, with no 'editConflict' in front", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    noMutation.mutateAsync.mockRejectedValue(new ApiError(409, "Tiden ligger på klassens lunch.", "MASTER_LESSON_REFUSED", { reason: "LUNCH", reasons: "LUNCH" }));
    const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    await user.click(await screen.findByRole("button", { name: "common.save" }));

    await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
    const said = toasts.error.mock.calls[0]![0] as string;
    expect(said.startsWith("common.codes.MASTER_LESSON_REFUSED(LUNCH")).toBe(true);
    expect(said).not.toContain("editConflict");
  });

  it("says that more rules said no when the gateway names more than one reason, and not otherwise (E3)", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    // The dialog stays open on a refusal: it is opened once, and Spara is pressed again for each answer.
    let opened = false;
    const refuse = async (reasons: string) => {
      toasts.error.mockClear();
      noMutation.mutateAsync.mockRejectedValue(new ApiError(409, "Tiden ligger på klassens lunch.", "MASTER_LESSON_REFUSED", { reason: "LUNCH", reasons }));
      if (!opened) {
        const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
        fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
        opened = true;
      }
      await user.click(await screen.findByRole("button", { name: "common.save" }));
      await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
      return toasts.error.mock.calls[0]![0] as string;
    };
    expect(await refuse("LUNCH")).not.toContain("moreReasons");
    expect(await refuse("LUNCH,LUNCH")).not.toContain("moreReasons");
    expect(await refuse("LUNCH,FRAME")).toMatch(/ timetable\.moreReasons\(1\)$/);
    expect(await refuse("LUNCH,FRAME,TEACHER")).toMatch(/ timetable\.moreReasons\(2\)$/);
    // The sentence the note follows is ended: the echo has no full stop of its own, and a note is not glued to a sentence without one (g651b L-2).
    expect(await refuse("LUNCH,FRAME")).toMatch(/\)\. timetable\.moreReasons\(1\)$/);
  });

  it("has no way to the list for a week without a clash", async () => {
    render(<TimetablePage />);
    await screen.findAllByRole("button");
    expect(screen.queryByRole("button", { name: "timetable.conflictListOpen" })).toBeNull();
  });

  it("opens the list of what clashes with the press of 'Visa vilka', and the list opens the lesson it names", async () => {
    // Two lessons of the same teacher at the same hour: one clash, seen from both.
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), lesson("l-b", "s-sl", "g-51", "08:00")];
    const user = userEvent.setup();
    render(<TimetablePage />);

    await user.click(await screen.findByRole("button", { name: "timetable.conflictListOpen" }));
    const list = await screen.findByRole("dialog");
    expect(within(list).getByText("timetable.conflictListTitle")).toBeTruthy();
    // One row per lesson, each with the sentence of the refusal for the other lesson it clashes with.
    const buttons = within(list).getAllByRole("button", { name: "timetable.conflictListGo" });
    expect(buttons).toHaveLength(2);
    expect(within(list).getAllByText(/^common\.codes\.MASTER_LESSON_REFUSED\(TEACHER/)).toHaveLength(2);

    await user.click(buttons[0]!);
    // The list closes and Justera lektion opens for the lesson.
    expect(await screen.findByText("timetable.editTitle")).toBeTruthy();
  });

  it("says what a clashing card clashes with in the card's own name and hover, in the sentence the list uses, and says it only once there is a clash", async () => {
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), lesson("l-b", "s-sl", "g-51", "08:00")];
    render(<TimetablePage />);

    // The words come a moment after the picture: a module fetched when something clashes. The card is drawn as clashing at once.
    const words = await waitFor(() => {
      const clashing = [...document.querySelectorAll<HTMLElement>("[data-lesson-id]")].filter((card) => card.textContent?.includes("boardKeys.clash"));
      expect(clashing).toHaveLength(2);
      expect(clashing[0]!.textContent).toMatch(/boardKeys\.clash: common\.codes\.MASTER_LESSON_REFUSED\(TEACHER/);
      return clashing;
    });
    // After what the lesson is, in its name, and on the hover.
    expect(words[0]!.textContent!.indexOf("boardKeys.clash")).toBeGreaterThan(words[0]!.textContent!.indexOf("08:00"));
    expect(words[0]!.getAttribute("title")).toMatch(/boardKeys\.clash: common\.codes\.MASTER_LESSON_REFUSED\(TEACHER/);
  });

  it("says nothing of a clash on a card that does not clash", async () => {
    render(<TimetablePage />);
    await screen.findAllByRole("button");
    expect([...document.querySelectorAll("[data-lesson-id]")].some((card) => card.textContent?.includes("boardKeys.clash"))).toBe(false);
  });

  it("says whose hour a weekly row closes, from the page's own rows: the teacher's, as a refused save says it", async () => {
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00")];
    state.constraints = [
      { id: "c-1", resourceType: "TEACHER", userId: "t-1", roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, date: null, startTime: "07:00", endTime: "12:00", type: "UNAVAILABLE", reason: null },
    ];
    const user = userEvent.setup();
    render(<TimetablePage />);
    await user.click(await screen.findByRole("button", { name: "timetable.conflictListOpen" }));
    const list = await screen.findByRole("dialog");
    // The echo of the catalogue's sentence: reason, schools, resource.
    expect(within(list).getByText(/^common\.codes\.MASTER_LESSON_REFUSED\(AVAILABILITY\|\|TEACHER\|/)).toBeTruthy();
  });
});

describe("a lesson that stands outside the ramtid on purpose (Undantag med flit)", () => {
  // The day of the stage the lessons' classes belong to runs 07:00-09:00; the lesson is at 08:00-09:00 and the other at 10:00-11:00.
  const frame = (minGradeLevel: number, maxGradeLevel: number) => ({ id: "f-1", minGradeLevel, maxGradeLevel, dayOfWeek: null, startTime: "07:00:00", endTime: "09:00:00" });
  const given = (id: string, subjectId: string, groupId: string, startTime: string) => ({ ...lesson(id, subjectId, groupId, startTime), isLocked: true, exemptFrom: ["FRAME"] });

  it("is no conflict: the header counts no conflict for it, says the exemption beside, and the list says it under its own heading", async () => {
    state.frameTimes = [frame(0, 99)];
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), given("l-late", "s-sl", "g-51", "10:00")];
    const user = userEvent.setup();
    render(<TimetablePage />);

    // The lesson at 10:00 is outside the ramtid and the one at 08:00 is not: no conflict is counted, one exemption is.
    expect(await screen.findByText(/timetable\.exemptionCount/)).toBeTruthy();
    expect(screen.queryByText(/timetable\.conflictCount/)).toBeNull();
    await user.click(await screen.findByRole("button", { name: "timetable.conflictListOpen" }));
    const list = await screen.findByRole("dialog");
    expect(within(list).getByRole("heading", { name: "timetable.conflictListExemptionsTitle" })).toBeTruthy();
    expect(within(list).getByText("timetable.conflictExemptFRAME")).toBeTruthy();
    expect(within(list).queryByText(/^common\.codes\.MASTER_LESSON_REFUSED/)).toBeNull();
  });

  it("is marked on its card, in a word and not only a colour, and the words a screen reader is told say what it stands against", async () => {
    state.frameTimes = [frame(0, 99)];
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), given("l-late", "s-sl", "g-51", "10:00")];
    const { container } = render(<TimetablePage />);
    await screen.findByText(/timetable\.exemptionCount/);
    const marks = container.querySelectorAll("[data-lesson-mark]");
    expect(marks).toHaveLength(1);
    expect(marks[0]!.textContent).toContain("timetable.exemptMark");
    // The rule it stands against now, and the lesson's own name before it on the card (the grid reads the mark after the name).
    expect(marks[0]!.textContent).toContain("timetable.exemptMarkLabel(timetable.exemptRuleFRAME)");
  });

  it("says in its words that nothing stands against the exemption when it does not, and is still marked: the lesson keeps it", async () => {
    state.frameTimes = [{ ...frame(0, 99), endTime: "12:00:00" }];
    state.lessons = [given("l-idle", "s-sl", "g-51", "10:00")];
    const { container } = render(<TimetablePage />);
    await screen.findByText(/timetable\.exemptionCount/);
    const mark = container.querySelector("[data-lesson-mark]");
    expect(mark?.textContent).toContain("timetable.exemptMarkIdleLabel(timetable.exemptRuleFRAME)");
  });

  it("names in its words the rules the lesson stands against now, and says of the rest that nothing stands against them: given the ramtid and the class's meal, with the meal laid elsewhere", async () => {
    state.frameTimes = [frame(0, 99)];
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), { ...given("l-late", "s-sl", "g-51", "10:00"), exemptFrom: ["FRAME", "LUNCH"] }];
    const { container } = render(<TimetablePage />);
    await screen.findByText(/timetable\.exemptionCount/);
    const words = container.querySelector("[data-lesson-mark]")?.textContent ?? "";
    // It stands against the ramtid (10:00 is outside 07:00-09:00) and does not stand on any meal: the card says the first of the one and the second of the other.
    expect(words).toContain("timetable.exemptMarkLabel(timetable.exemptRuleFRAME)");
    expect(words).toContain("timetable.exemptMarkIdleLabel(timetable.exemptRuleLUNCH)");
  });

  it("marks no card of a lesson without an exemption", async () => {
    state.frameTimes = [frame(0, 99)];
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), lesson("l-late", "s-sl", "g-51", "10:00")];
    const { container } = render(<TimetablePage />);
    await screen.findByText(/timetable\.conflictCount/);
    expect(container.querySelector("[data-lesson-mark]")).toBeNull();
  });

  it("says both rules, joined, of a lesson that stands against both, and the word on the card is the word and not the sentence", async () => {
    // At 10:00-11:00: outside the ramtid (07:00-09:00) and on the class's meal (10:00-10:30).
    state.frameTimes = [frame(0, 99)];
    state.sittings = [{ id: "s-g-51", studentGroupId: "g-51", dayOfWeek: 1, startTime: "10:00:00", endTime: "10:30:00", headcount: 24, isGenerated: false, startDate: null, endDate: null }];
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), { ...given("l-late", "s-sl", "g-51", "10:00"), exemptFrom: ["FRAME", "LUNCH"] }];
    const { container } = render(<TimetablePage />);
    await screen.findByText(/timetable\.exemptionCount/);
    const mark = container.querySelector("[data-lesson-mark]")!;
    expect(mark.firstChild?.textContent).toBe("timetable.exemptMark");
    expect(mark.textContent).toContain("timetable.exemptMarkLabel(timetable.exemptRuleFRAMEtimetable.exemptAndtimetable.exemptRuleLUNCH)");
  });

  it("counts an exemption nothing stands against too, as the publication does, and opens the list for it", async () => {
    // Given for the ramtid, with the ramtid wide enough now for the lesson at 10:00-11:00: nothing stands there, and the lesson still has it.
    state.frameTimes = [{ ...frame(0, 99), endTime: "12:00:00" }];
    state.lessons = [given("l-idle", "s-sl", "g-51", "10:00")];
    const user = userEvent.setup();
    render(<TimetablePage />);
    expect(await screen.findByText(/timetable\.exemptionCount/)).toBeTruthy();
    expect(screen.queryByText(/timetable\.conflictCount/)).toBeNull();
    await user.click(await screen.findByRole("button", { name: "timetable.conflictListOpen" }));
    const list = await screen.findByRole("dialog");
    expect(within(list).getByRole("heading", { name: "timetable.conflictListExemptionsTitle" })).toBeTruthy();
    expect(within(list).getByText(/timetable\.conflictExemptIdle/)).toBeTruthy();
  });

  it("is a conflict as before for a lesson without the exemption, and the header says conflicts and no exemption", async () => {
    state.frameTimes = [frame(0, 99)];
    state.lessons = [lesson("l-late", "s-sl", "g-51", "10:00")];
    render(<TimetablePage />);
    expect(await screen.findByText(/timetable\.conflictCount/)).toBeTruthy();
    expect(screen.queryByText(/timetable\.exemptionCount/)).toBeNull();
  });
});

describe("Justera lektion for a lesson that has an exemption (Undantag med flit)", () => {
  // The ramtid runs 07:00-09:00 and the lesson stands at 10:00-11:00 with an exemption for it.
  const frame = { id: "f-1", minGradeLevel: 0, maxGradeLevel: 99, dayOfWeek: null, startTime: "07:00:00", endTime: "09:00:00" };
  const openSlojd = async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    return user;
  };
  afterEach(() => {
    noMutation.mutateAsync.mockReset().mockResolvedValue({ id: "x" });
  });

  it("opens with the exemption said, and a save after Ta tillbaka Lägg ändå says exempt: [] so that the gateway takes it back, the lock as the lesson had it", async () => {
    state.frameTimes = [frame];
    state.lessons = [{ ...lesson("l-late", "s-sl", "g-51", "10:00"), isLocked: true, exemptFrom: ["FRAME"] }];
    const user = await openSlojd();

    expect(await screen.findByText(/timetable\.exemptHas/)).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "timetable.exemptTakeBack" }));
    await user.click(await screen.findByRole("button", { name: "common.save" }));

    expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-late", exempt: [], isLocked: true }));
  });

  it("says the exemption it has when a lesson is saved as it stands: the answer is kept", async () => {
    state.frameTimes = [frame];
    state.lessons = [{ ...lesson("l-late", "s-sl", "g-51", "10:00"), isLocked: true, exemptFrom: ["FRAME"] }];
    const user = await openSlojd();
    await user.click(await screen.findByRole("button", { name: "common.save" }));
    expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-late", exempt: ["FRAME"], isLocked: true }));
  });

  it("holds the toast of a save that took dated lessons out of the calendar as long as a warning (g565 L-3)", async () => {
    state.lessons = [lesson("l-late", "s-sl", "g-51", "10:00")];
    const user = await openSlojd();
    noMutation.mutateAsync.mockResolvedValueOnce({ id: "l-late", propagatedLessons: 0, removedCalendarLessons: 2 });
    toasts.success.mockClear();
    await user.click(await screen.findByRole("button", { name: "common.save" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]![1]).toEqual({ duration: 12_000 });
  });

  it("says no word of an exemption for a lesson that has none: the save is the request it always was", async () => {
    state.lessons = [lesson("l-late", "s-sl", "g-51", "10:00")];
    const user = await openSlojd();
    await user.click(await screen.findByRole("button", { name: "common.save" }));
    const sent = noMutation.mutateAsync.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toMatchObject({ id: "l-late" });
    expect("exempt" in sent).toBe(false);
  });
});

describe("the krocklista for a reader (Läsbehörighet)", () => {
  /*
   * The page gives a profile that changes nothing no editor: a click on a card opens none ("gives a reader the grid to read"). The list
   * says what clashes to that profile as well, and must not open Justera lektion from its rows.
   */
  it("says what clashes, and has no way to Justera lektion from its rows", async () => {
    state.lessons = [lesson("l-a", "s-ma", "g-ma1", "08:00"), lesson("l-b", "s-sl", "g-51", "08:00")];
    const user = userEvent.setup();
    render(
      <ProfileProvider profile={{} as Profile} school={null} readOnly>
        <TimetablePage />
      </ProfileProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "timetable.conflictListOpen" }));
    const list = await screen.findByRole("dialog");
    expect(within(list).getAllByText(/^common\.codes\.MASTER_LESSON_REFUSED\(TEACHER/)).toHaveLength(2);
    expect(within(list).queryByRole("button", { name: "timetable.conflictListGo" })).toBeNull();
  });
});

describe("a re-teachered lesson under the staffing policy", () => {
  /*
   * PATCH /master-lessons/:id answers a new teacher with the policy's verdict:
   * WARN as `warnings` beside the saved lesson, REFUSE as a 409 with a STAFF_*
   * code. Both used to vanish here — the warning was never read, and the
   * refusal was toasted as "Schemakonflikt: …" in the gateway's Swedish.
   */
  const NOT_QUALIFIED = {
    code: "STAFF_TEACHER_NOT_QUALIFIED",
    params: { role: "TEACHER", subject: "Slöjd", grades: "5" },
  };
  const saveSlojd = async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    await user.click(await screen.findByRole("button", { name: "common.save" }));
  };

  beforeEach(() => {
    toasts.success.mockClear();
    toasts.error.mockClear();
    toasts.warning.mockClear();
  });
  afterEach(() => {
    noMutation.mutateAsync.mockReset().mockResolvedValue({ id: "x" });
  });

  it("says a WARN out loud: saved, with the policy's sentence", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 2, warnings: [NOT_QUALIFIED] });

    await saveSlojd();

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [title, options] = toasts.warning.mock.calls[0]!;
    expect(title).toBe("timetable.editSaved(2)");
    expect(options.description).toBe("engineMessages.STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Slöjd|5)");
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("says what a save moved along and what it removed as two sentences, as Sätt tillbaka says them (g565)", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3, removedCalendarLessons: 2 });

    await saveSlojd();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]![0]).toBe("timetable.editSaved(3). timetable.editRemoved(2)");
  });

  it("says after the removal how many of the removed rows carried a vikarie, a note or the like (Direkt, g641 L-6)", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3, removedCalendarLessons: 5, removedWithDayWork: 2 });

    await saveSlojd();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    // The mocked translator prints the values it is given: the count, and after a bar the number removed, which the sentence needs to say "2 av dem" and not "Den".
    expect(toasts.success.mock.calls[0]![0]).toBe("timetable.editSaved(3). timetable.editRemoved(5) timetable.editRemovedCarried(2|5)");
  });

  it("says nothing more of what the removed rows carried when none did, or when nothing was removed (g641 L-6)", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3, removedCalendarLessons: 5, removedWithDayWork: 0 });

    await saveSlojd();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]![0]).toBe("timetable.editSaved(3). timetable.editRemoved(5)");
  });

  it("does not say what removed rows carried when no row was removed (g641 L-6)", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3, removedCalendarLessons: 0, removedWithDayWork: 2 });

    await saveSlojd();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]![0]).toBe("timetable.editSaved(3)");
  });

  it("says how many lessons got new participants, as a sentence of its own after what moved and before what was removed, and nothing when none did (g561)", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3, removedCalendarLessons: 2, audienceLessons: 4 });

    await saveSlojd();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]![0]).toBe("timetable.editSaved(3). timetable.putBackAudience(4). timetable.editRemoved(2)");
    toasts.success.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3, audienceLessons: 0 });

    await saveSlojd();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]![0]).toBe("timetable.editSaved(3)");
  });

  it("says a move that locked the lesson in sight, with the button that takes the lock off again (Låset vid en flytt, E4)", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 1, lockedByMove: true });

    await saveSlojd();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    const [title, options] = toasts.success.mock.calls[0]!;
    expect(title).toBe("timetable.editSaved(1)");
    expect(options.description).toBe("timetable.lockedByMove.note(1)");
    expect(options.action.label).toBe("timetable.lockedByMove.unlock");
    // The button is a plain unlock of that lesson: a lock only, which the gateway does not ask the clash rule about.
    noMutation.mutateAsync.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd" });
    options.action.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("timetable.lockedByMove.unlocked(1)"));
    expect(noMutation.mutateAsync).toHaveBeenCalledWith({ id: "l-slojd", isLocked: false });
  });

  it("says the lock beside a warning in the one toast, and says nothing of a lock for a save that locked nothing", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 2, warnings: [NOT_QUALIFIED], lockedByMove: true });
    await saveSlojd();
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [, options] = toasts.warning.mock.calls[0]!;
    expect(options.description).toBe("engineMessages.STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Slöjd|5) timetable.lockedByMove.note(1)");
    expect(options.action.label).toBe("timetable.lockedByMove.unlock");
    cleanup();
    toasts.success.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3 });
    await saveSlojd();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]).toEqual(["timetable.editSaved(3)"]);
  });

  it("links the förläggning an own change laid the lesson on (LESSON_ON_PLACEMENT), alone or beside Lås upp, and on what Lås upp itself says", async () => {
    const ON_PLACEMENT = { code: "LESSON_ON_PLACEMENT", params: { postId: "post-1", day: 2, start: "09:00", academicYearId: "y-next" } };
    const linked = (element: { props: { href: string } }) => new URL(element.props.href, "https://rastra.invalid").searchParams;
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", warnings: [ON_PLACEMENT] });
    await saveSlojd();
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const alone = toasts.warning.mock.calls[0]![1];
    expect(Object.fromEntries(linked(alone.action))).toMatchObject({ post: "post-1", day: "2", start: "09:00" });

    cleanup();
    toasts.warning.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", warnings: [ON_PLACEMENT], lockedByMove: true });
    await saveSlojd();
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const beside = toasts.warning.mock.calls[0]![1];
    expect(beside.action.label).toBe("timetable.lockedByMove.unlock");
    expect(linked(beside.cancel).get("post")).toBe("post-1");

    toasts.warning.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", warnings: [ON_PLACEMENT] });
    beside.action.onClick();
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    expect(linked(toasts.warning.mock.calls[0]![1].action).get("start")).toBe("09:00");
  });

  it("says what the gateway said of Lås upp: a lesson given an exemption since loses it with its lock, and the toast says so beside the unlock (g554)", async () => {
    // Lås upp is a write like any other: the lesson may have been given Lägg ändå in the eight seconds the notice stood, and an exemption rests on the lock.
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 1, lockedByMove: true });
    await saveSlojd();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    const [, options] = toasts.success.mock.calls[0]!;
    toasts.success.mockClear();
    toasts.warning.mockClear();
    noMutation.mutateAsync.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", warnings: [{ code: "EXEMPTION_ENDED", params: { rules: "FRAME" } }] });

    options.action.onClick();

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [title, warned] = toasts.warning.mock.calls[0]!;
    expect(title).toBe("timetable.lockedByMove.unlocked(1)");
    expect(warned.description).toBe("engineMessages.EXEMPTION_ENDED(FRAME)");
    expect(toasts.success).not.toHaveBeenCalled();
    expect(noMutation.mutateAsync).toHaveBeenCalledWith({ id: "l-slojd", isLocked: false });
  });

  it("says an ämnesfördelning breach the same way: saved, with the rule's sentence", async () => {
    // Two idrott on one Monday by hand is allowed and warned about, never a 409.
    const TOO_MANY = {
      code: "DISTRIBUTION_TOO_MANY_ON_DAY",
      params: { requirement: "Slöjd för 5.1", day: 1, count: 2, maxPerDay: 1 },
    };
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 0, warnings: [TOO_MANY] });

    await saveSlojd();

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [title, options] = toasts.warning.mock.calls[0]!;
    expect(title).toBe("timetable.editSaved(0)");
    expect(options.description).toBe("engineMessages.DISTRIBUTION_TOO_MANY_ON_DAY(Slöjd för 5.1|1|2|1)");
  });

  it("says a breach of the teacher's day the same way, the days masked for a reader without HR-läs", async () => {
    // Lärarens dag: the gateway warns, never refuses, and words the days per
    // reader. The page adds no code for it — savedToast renders any code. The
    // lesson is named in the sentence (`requirement`, as a distribution
    // warning names it): on a block card the role alone could be any member's.
    const TOO_LONG = {
      code: "TEACHER_DAY_TOO_LONG",
      params: { role: "LEAD", requirement: "Slöjd för 5.1", day: 1, minutes: 330, cap: 300 },
    };
    const TOO_MANY_HIDDEN = {
      code: "TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN",
      params: { role: "LEAD", requirement: "Slöjd för 5.1" },
    };
    noMutation.mutateAsync.mockResolvedValue({
      id: "l-slojd",
      propagatedLessons: 0,
      warnings: [TOO_LONG, TOO_MANY_HIDDEN],
    });

    await saveSlojd();

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [, options] = toasts.warning.mock.calls[0]!;
    expect(options.description).toBe(
      "engineMessages.TEACHER_DAY_TOO_LONG(LEAD|Slöjd för 5.1|1|330|300) engineMessages.TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN(LEAD|Slöjd för 5.1)",
    );
  });

  it("warns when a hand edit takes a teacher past the limit on teaching in a row, never refuses it", async () => {
    // Sammanhängande undervisning: a warning of the same shape, whichever the
    // school's switch says (the switch is the generator's alone). The page
    // adds no code for it — savedToast renders any code in the catalogue.
    const TOO_LONG_IN_A_ROW = {
      code: "TEACHER_CONSECUTIVE_TOO_LONG",
      params: { role: "LEAD", requirement: "Slöjd för 5.1", day: 1, minutes: 240, max: 180, breakMinutes: 20 },
    };
    noMutation.mutateAsync.mockResolvedValue({
      id: "l-slojd",
      propagatedLessons: 0,
      warnings: [TOO_LONG_IN_A_ROW],
    });

    await saveSlojd();

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [title, options] = toasts.warning.mock.calls[0]!;
    expect(title).toBe("timetable.editSaved(0)");
    expect(options.description).toBe("engineMessages.TEACHER_CONSECUTIVE_TOO_LONG(LEAD|Slöjd för 5.1|1|240|180|20)");
  });

  it("warns a reader without HR-läs of the same breach with the lesson and nothing else", async () => {
    // The limit is set on the teacher's post, so the gateway words the warning
    // per reader as it does the days: no weekday, no figure in the params. The
    // page adds no code for either — savedToast renders whatever it is sent.
    const HIDDEN = {
      code: "TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN",
      params: { role: "LEAD", requirement: "Slöjd för 5.1" },
    };
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 0, warnings: [HIDDEN] });

    await saveSlojd();

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [, options] = toasts.warning.mock.calls[0]!;
    expect(options.description).toBe("engineMessages.TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN(LEAD|Slöjd för 5.1)");
  });

  it("warns about a lesson placed by hand as it is created, too", async () => {
    // Duplicated, so the new lesson's subject and class are filled in.
    const TOO_CLOSE = {
      code: "DISTRIBUTION_DAYS_TOO_CLOSE",
      params: { requirement: "Slöjd för 5.1", firstDay: 1, secondDay: 2, minDaysBetween: 2 },
    };
    noMutation.mutateAsync.mockResolvedValue({ id: "l-copy", warnings: [TOO_CLOSE] });
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    await user.click(await screen.findByRole("button", { name: "timetable.duplicateLesson" }));
    await user.click(await screen.findByRole("button", { name: "timetable.addConfirm" }));

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [title, options] = toasts.warning.mock.calls[0]!;
    expect(title).toBe("timetable.created");
    expect(options.description).toBe("engineMessages.DISTRIBUTION_DAYS_TOO_CLOSE(Slöjd för 5.1|1|2|2)");
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("shows a REFUSE as the policy's sentence, not as a schedule clash", async () => {
    noMutation.mutateAsync.mockRejectedValue(
      new ApiError(409, "Läraren saknar behörighet i Slöjd för åk 5.", NOT_QUALIFIED.code, NOT_QUALIFIED.params),
    );

    await saveSlojd();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
    const [text] = toasts.error.mock.calls[0]!;
    expect(text).toContain("engineMessages.STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Slöjd|5)");
    expect(text).not.toContain("timetable.editConflict");
  });

  // A lesson Generera writes from a förläggning is refused by the editor with a Swedish sentence and a code;
  // it is no clash, so it is not told as one, and an English reader gets it in English.
  it("shows the refusal of a placed lesson as its own sentence, not as a schedule clash", async () => {
    noMutation.mutateAsync.mockRejectedValue(
      new ApiError(409, "Lektionen är förlagd på timplanen och skrivs om därifrån vid varje Generera.", "LESSON_IS_PLACED"),
    );

    await saveSlojd();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
    expect(toasts.error.mock.calls[0]![0]).toBe("timetable.lessonIsPlaced");
  });
});

describe("the edit dialog's width", () => {
  /*
   * jsdom lays nothing out, so "does it scroll sideways" is unobservable here.
   * What is asserted is the three tokens that decide it — the same way
   * gaps/page.test.tsx asserts h-11 for a touch target it cannot measure.
   */
  const openSlojd = async () => {
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    return screen.findByRole("dialog");
  };

  it("keeps the component's own width rather than narrowing it", async () => {
    const dialog = await openSlojd();
    expect(dialog.className).toContain("max-w-lg");
    expect(dialog.className).not.toContain("max-w-md");
  });

  it("lets both button groups wrap onto a second row", async () => {
    await openSlojd();
    for (const name of ["timetable.park", "common.cancel"]) {
      const group = screen.getByRole("button", { name }).parentElement!;
      expect(group.className, name).toContain("flex-wrap");
    }
  });

  it("lets a form cell shrink below its content", async () => {
    // A grid child defaults to min-width:auto and will widen the whole grid
    // to fit a long teacher name rather than let the select ellipsize it.
    const dialog = await openSlojd();
    const grid = dialog.querySelector(".grid-cols-2")!;
    expect(grid.className).toContain("[&>*]:min-w-0");
  });
});

/*
 * The two dialogs whose deepest controls arrive with the dialog's own code:
 * the recurrence fields in the edit dialog and the publish dates. Both
 * dialogs are React.lazy behind a Suspense boundary, and each imports those
 * controls statically, so a loader that never settled would leave no dialog
 * at all — waiting for the controls themselves is what proves the whole body
 * was drawn. The switch sits after the fields in the edit dialog's body.
 */
describe("the controls a dialog fetches when it opens", () => {
  it("finishes drawing the edit dialog", async () => {
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });

    expect(
      await screen.findByRole("combobox", { name: "timetable.recurrenceLabel" }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("switch")).toBeInTheDocument();
  });

  it("finishes drawing the publish dialog", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);

    await user.click(screen.getByRole("button", { name: "timetable.publish" }));

    expect(await screen.findByLabelText("publishing.validFrom")).toBeInTheDocument();
    expect(await screen.findByLabelText("publishing.validTo")).toBeInTheDocument();
  });
});

/*
 * What each lifted dialog DOES, not only that it draws. Justera, Publicera and
 * the placement suggestions live in their own modules now and take their
 * values and callbacks from the page, so a prop wired to the wrong setter or
 * handler would draw a perfectly good dialog that saves nothing. These rows
 * press the buttons and read what reached the API.
 */
describe("the dialogs the page lifts out", () => {
  afterEach(() => {
    noMutation.mutateAsync.mockReset().mockResolvedValue({ id: "x" });
  });

  it("saves what was changed in the edit dialog", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });

    // Two fields written by different controls: the lock is the Switch, the
    // end time an input. Both have to reach the page's draft and back.
    await user.click(await screen.findByRole("switch"));
    fireEvent.change(screen.getByLabelText("timetable.editEnd"), {
      target: { value: "12:30" },
    });
    await user.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "l-slojd",
          isLocked: true,
          startTime: "11:00",
          endTime: "12:30",
        }),
      ),
    );
  });

  it("offers the free times when a drop is refused, and moves the lesson to the one picked", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    // Slöjd onto Monday 08:00, which Matematik (4ma1) holds with the same
    // teacher — the drop "frees the slot a parked lesson remembers" makes
    // with Matematik parked, made here with it in place.
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 260 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 62 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 62 });

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("timetable.suggestTitle");
    const options = Array.from(dialog.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes("–"),
    );
    expect(options.length).toBeGreaterThan(0);
    // Läsbehörighet: each free time picked is a move.
    for (const option of options) expect(option).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    await user.click(options[0]!);

    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ id: "l-slojd" }),
      ),
    );
  });

  describe("the times it offers are the times the drag lets through (post mr-3)", () => {
    /*
     * The search after a refused drop used to be given the clash rule and the weekly rows, and none of the board's own: the class's
     * meal, the stage's ramtid, the year rules, the rooms two classes may share, the weeks of a lov. A time free of every clash could
     * be a time the class eats, and the offer was a time the drag refused when it was picked. It is now asked of the drag's own
     * predicate (validateChange), so the two cannot disagree.
     */
    const dragSlojdOntoMondayEight = async () => {
      render(<TimetablePage />);
      const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 260 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 62 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 62 });
      const dialog = await screen.findByRole("dialog");
      return Array.from(dialog.querySelectorAll("button"))
        .filter((button) => button.textContent?.includes("–"))
        .map((button) => button.textContent!.trim());
    };

    it("does not offer a time on the class's own meal", async () => {
      const before = await dragSlojdOntoMondayEight();
      expect(before.length).toBeGreaterThan(0);
      // The first offer is the nearest free time; the class eats then.
      const [from, to] = before[0]!.match(/\d{2}:\d{2}/g)!;
      cleanup();
      toasts.error.mockClear();
      state.sittings = [
        { id: "s-g-51", studentGroupId: "g-51", dayOfWeek: 1, startTime: `${from}:00`, endTime: `${to}:00`, headcount: 24, isGenerated: false, startDate: null, endDate: null },
      ];

      const after = await dragSlojdOntoMondayEight();

      expect(after.length).toBeGreaterThan(0);
      expect(after).not.toContain(before[0]);
    });

    it("does not offer a time the gateway shuts to the lesson as another school's hour: the page's own check holds no lent room (E3, g503 #503 L-3)", async () => {
      const before = await dragSlojdOntoMondayEight();
      expect(before.length).toBeGreaterThan(0);
      // The first offer is the nearest free time; the gateway says the lesson's room is lent out then, on every day.
      const [from] = before[0]!.match(/\d{2}:\d{2}/g)!;
      const shut = Number(from!.slice(0, 2)) * 60 + Number(from!.slice(3, 5));
      cleanup();
      toasts.error.mockClear();
      blockApi.post.mockImplementation(async (path: string) => {
        if (!path.endsWith("/master-lessons/possible-times")) throw new Error("the gateway is not asked in this test");
        return {
          academicYearId: "y-1",
          subject: { lessonId: "l-slojd", className: "5.1", subjectName: "Slöjd", minutes: 60, lessonIds: ["l-slojd"], isLocked: false, unplaced: false, current: null },
          stepMinutes: 5,
          options: [],
          blockers: {},
          days: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
            dayOfWeek,
            runs: [
              { dayOfWeek, fromMinutes: 420, toMinutes: shut - 5, kind: "FREE" },
              { dayOfWeek, fromMinutes: shut, toMinutes: shut, kind: "CLOSED", code: "OTHER_SCHOOL", params: { schools: "Norra skolan" } },
              { dayOfWeek, fromMinutes: shut + 5, toMinutes: 1080, kind: "FREE" },
            ],
          })),
        };
      });

      const after = await dragSlojdOntoMondayEight();

      expect(after.length).toBeGreaterThan(0);
      expect(after.some((text) => text.includes(from!))).toBe(false);
    });

    it("offers what the page's own check lets through when the gateway cannot be asked", async () => {
      // beforeEach: the gateway is not asked in this test (it rejects). The dialog opens as it did, with the nearest times.
      const offered = await dragSlojdOntoMondayEight();
      expect(offered.length).toBeGreaterThan(0);
    });
  });

  it("searches the week for a free time from Lägg till", async () => {
    // The slot finder's search is awaited from the lesson dialogs' chunk now,
    // not called in the page; its answer has to reach the dialog all the same.
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    // Duplicera fills Lägg till with Slöjd and 5.1, which the search needs.
    await user.click(await screen.findByRole("button", { name: "timetable.duplicateLesson" }));
    await user.click(await screen.findByRole("button", { name: "timetable.slotFinderSearch" }));

    expect(
      await screen.findAllByText(/timetable\.slotFinder(Assigned|Fallback|None)/),
    ).not.toHaveLength(0);
  });

  it("offers no time from Lägg till on the class's own meal: the create would refuse it (E1)", async () => {
    // The slot finder knew the clash rule and the class's own hours and none of the board's, and offered the class's lunch.
    state.requirements = [{ id: "r-sl51", studentGroupId: "g-51", subjectId: "s-sl", teacherId: "t-1", coTeacherId: null, blockId: null }];
    const search = async () => {
      const user = userEvent.setup();
      render(<TimetablePage />);
      const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
      await user.click(await screen.findByRole("button", { name: "timetable.duplicateLesson" }));
      await user.click(await screen.findByRole("button", { name: "timetable.slotFinderSearch" }));
      await screen.findAllByText(/timetable\.slotFinder(Assigned|Fallback|None)/);
      return screen
        .getAllByRole("button")
        .filter((button) => /\d{2}:\d{2}–\d{2}:\d{2}/.test(button.textContent ?? "") && /slotFinder/.test(button.textContent ?? ""))
        .map((button) => button.textContent!);
    };
    const before = await search();
    expect(before.length).toBeGreaterThan(0);
    const [from, to] = before[0]!.match(/\d{2}:\d{2}/g)!;
    const day = Number(/days\.(\d)/.exec(before[0]!)?.[1] ?? "NaN");
    expect(Number.isNaN(day)).toBe(false);
    cleanup();
    toasts.error.mockClear();
    // The class eats in the first time offered.
    state.sittings = [
      { id: "s-g-51", studentGroupId: "g-51", dayOfWeek: day, startTime: `${from}:00`, endTime: `${to}:00`, headcount: 24, isGenerated: false, startDate: null, endDate: null },
    ];

    const after = await search();

    expect(after.length).toBeGreaterThan(0);
    expect(after.some((text) => text.includes(`${from}–${to}`) && text.includes(`days.${day}`))).toBe(false);
  });

  it("publishes the year on screen from the review dialog, from the school's today, with the dry run's digest", async () => {
    publication.publish.mutateAsync.mockReset().mockResolvedValue({ result: { created: 120 } });
    const user = userEvent.setup();
    render(<TimetablePage />);

    await user.click(screen.getByRole("button", { name: "timetable.publish" }));
    expect(await screen.findByText("publishing.previewResult(120|2|30)")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "publishing.publishConfirm" }));

    // Direct mode: from the gateway's today (not the year's first day, which
    // re-created past lessons) to the year's last; no warning to acknowledge.
    await waitFor(() =>
      expect(publication.publish.mutateAsync).toHaveBeenCalledWith({
        academicYearId: "y-1",
        validFrom: "2026-10-10",
        validTo: "2027-06-11",
        expectedDigest: "d".repeat(64),
      }),
    );
  });

  it("names the warnings and publishes only through Publicera ändå", async () => {
    publication.needsAcknowledgement = true;
    publication.publish.mutateAsync.mockReset().mockResolvedValue({ result: { created: 1 } });
    const user = userEvent.setup();
    render(<TimetablePage />);

    await user.click(screen.getByRole("button", { name: "timetable.publish" }));
    expect(await screen.findByText("Slöjd · 4.1, mån 11:00")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "publishing.publishConfirm" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "publishing.publishAnyway" }));

    await waitFor(() =>
      expect(publication.publish.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ acknowledgeWarnings: true, expectedDigest: "d".repeat(64) }),
      ),
    );
    publication.needsAcknowledgement = false;
  });
});

/*
 * The lesson dialogs' chunk arriving late is one thing; not arriving at all is
 * another — a dropped connection, or an old tab after a deploy. Justera,
 * Publicera and the two drag questions used to ship inside the route and could
 * not fail this way. Now their lazy() rethrows the failed fetch while it
 * renders, and with no error boundary on the way up (the app has no error.tsx)
 * Next replaces the whole page with its client-exception screen.
 *
 * lazy() hands a failed fetch to React as an error thrown while the dialog
 * renders; the mock at the top (lessonDialogsLoad) throws the same way from
 * Justera, the one lifted dialog a row can reach with a single press.
 */
/*
 * Utkastläge on the grid: the badge says how much of the grundschema is not
 * published and opens the review with the draft against the published one;
 * an export of an unpublished draft says so. In direct mode — the default —
 * neither appears.
 */
describe("the grid in utkastläge", () => {
  afterEach(() => {
    publication.mode = "DIRECT";
    publication.draftPending = false;
  });

  it("shows no badge in direct mode", async () => {
    render(<TimetablePage />);
    // The lesson dialogs' chunk has arrived once the publish button can open it.
    await screen.findByRole("button", { name: "timetable.publish" });
    await waitFor(() => expect(screen.queryByText(/publishing\.badge/)).toBeNull());
  });

  it("counts the draft's changes and opens the review on them, defaulting to the next Monday", async () => {
    publication.mode = "DRAFT";
    const user = userEvent.setup();
    render(<TimetablePage />);

    await user.click(await screen.findByText("publishing.badgePending(2)"));

    expect(await screen.findByText("publishing.diffSummary(0|1|1)")).toBeInTheDocument();
    // The moved Slöjd, named and said what moved; the removed lesson, named.
    expect(screen.getByText("Slöjd · 4.1 · days.2 11:00–12:00 (publishing.diffField.time)")).toBeInTheDocument();
    expect(screen.getByText("Slöjd · 4.1 · days.3 08:00–09:00")).toBeInTheDocument();
    // Saturday's today: a draft is offered from Monday, so no week is split.
    expect(screen.getByText("publishing.previewResult(120|2|30)")).toBeInTheDocument();
    expect(screen.getByLabelText("publishing.validFrom")).toHaveValue("2026-10-12");
  });

  it("marks a PDF of an unpublished draft", async () => {
    publication.mode = "DRAFT";
    publication.draftPending = true;
    vi.mocked(exportTimetablePdf).mockClear();
    const user = userEvent.setup();
    render(<TimetablePage />);
    await fromMoreMenu(user, "timetable.exportPdf");
    await waitFor(() => expect(exportTimetablePdf).toHaveBeenCalled());
    expect(vi.mocked(exportTimetablePdf).mock.calls[0]![0].subtitle).toBe("2026/27 · timetable.draftExportNotice");
  });
});

describe("a lesson dialog whose code does not arrive", () => {
  afterEach(() => {
    lessonDialogsLoad.fail = false;
  });

  it("says so, keeps the page, and opens the dialog on the next try", async () => {
    lessonDialogsLoad.fail = true;
    toasts.error.mockClear();
    render(<TimetablePage />);
    await sentencesCame();

    const openSlojd = () => {
      const card = screen
        .queryAllByRole("button")
        .find((el) => el.textContent?.includes("Slöjd"))!;
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    };

    openSlojd();
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("Failed to load chunk lesson-dialogs"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "timetable.publish" })).toBeInTheDocument();

    // The connection is back: the same press opens Justera this time.
    lessonDialogsLoad.fail = false;
    openSlojd();
    expect((await screen.findByRole("dialog")).textContent).toContain("Slöjd · 5.1 · K. Ek");
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });
});

/**
 * The answer of the gateway's mass edit (E5b) to a write of `ids`, for the locks the bar sends through the dialog of the one request (as many lessons as it takes; more go lesson by
 * lesson, as before).
 */
const bulkAnswer = (ids: string[]) => ({
  dryRun: false,
  onClash: "CANCEL",
  versionId: "v-1",
  going: ids.length,
  clashing: 0,
  parked: 0,
  told: 0,
  lessons: ids.map((lessonId) => ({ lessonId, status: "APPLIED" })),
  undo: [],
});
/** The ids a write through the dialog was sent for, sorted. */
const bulkIds = () =>
  blockApi.post.mock.calls
    .filter(([path]) => path === "/api/v1/master-lessons/bulk")
    .flatMap(([, body]) => (body as { items: Array<{ lessonId: string }> }).items.map((item) => item.lessonId))
    .sort();

describe("the selection's bar", () => {
  beforeEach(() => {
    selectionBarLoad.draws = [];
    toasts.error.mockClear();
    toasts.success.mockClear();
    noMutation.mutateAsync.mockReset().mockResolvedValue({ id: "x" });
  });
  afterEach(() => {
    selectionBarLoad.fail = false;
  });

  const selectSlojd = (container: HTMLElement) =>
    fireEvent.keyDown(container.querySelector('[data-lesson-id="l-slojd"]')!, {
      key: "Enter",
      shiftKey: true,
    });

  it("is in hand before anything is selected, so the first selection shows it at once", async () => {
    const { container } = render(<TimetablePage />);
    // Drawn, empty, as soon as the lessons are read: its code has arrived.
    await waitFor(() => expect(selectionBarLoad.draws).toContain(false));

    selectSlojd(container);
    // In the same commit as the selection: nothing suspends, nothing waits.
    expect(screen.getByText("timetable.bulkSelected(1)")).toBeInTheDocument();
  });

  it("lets a selection go once when its code does not arrive, and fetches it again at the next one", async () => {
    selectionBarLoad.fail = true;
    const { container } = render(<TimetablePage />);
    // The first fetch fails with nothing selected: nobody lost anything, so
    // nothing is said.
    await waitFor(() => expect(selectionBarLoad.draws.length).toBeGreaterThan(0));
    expect(toasts.error).not.toHaveBeenCalled();

    // The next selection fetches again, fails again, and lets the selection go.
    const drawn = selectionBarLoad.draws.length;
    selectSlojd(container);
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.selectionReleased"));
    expect(selectionBarLoad.draws.length).toBeGreaterThan(drawn);
    expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull();

    // The connection is back: the next selection shows the bar, and the one
    // failure was said once.
    selectionBarLoad.fail = false;
    selectSlojd(container);
    expect(await screen.findByText("timetable.bulkSelected(1)")).toBeInTheDocument();
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it("locks through the dialog of the one request, and undoes and redoes a bulk delete, and lets a deleted selection go", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <TimetablePage />
      </QueryClientProvider>,
    );
    selectSlojd(container);
    await user.click(await screen.findByRole("button", { name: "timetable.bulkLock" }));
    // The lock is one request of one lesson, asked for in the dialog and sent as the same items the dialog listed: only what it changes, expecting the lock the page saw.
    blockApi.post.mockResolvedValueOnce(bulkAnswer(["l-slojd"]));
    await user.click(await screen.findByRole("button", { name: "massEdit.applyAll(lock|1)" }));
    await waitFor(() =>
      expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk", {
        items: [{ lessonId: "l-slojd", patch: { isLocked: true, propagate: false, expected: { isLocked: false } } }],
        onClash: "CANCEL",
      }),
    );
    expect(toasts.success).toHaveBeenCalledWith("massEdit.done(lock|1)", expect.objectContaining({ action: expect.objectContaining({ label: "massEdit.undo" }) }));
    // One lock changes no lesson of the page by hand, and the page's own steps go on from where they were: the lock was not one of them.
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();

    // Ta bort: asked first, then one request; the selection goes with the lessons it named.
    noMutation.mutateAsync.mockClear();
    blockApi.post.mockClear();
    blockApi.post.mockResolvedValueOnce({ deleted: 1, removedCalendarLessons: 0, versionId: "v-1" });
    await user.click(screen.getByRole("button", { name: "timetable.bulkDelete" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "timetable.bulkDelete" }));
    await waitFor(() => expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk/delete", { lessonIds: ["l-slojd"] }));
    await waitFor(() => expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull());
    expect(toasts.success).toHaveBeenCalledWith("timetable.bulkDeleted(1)");
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();

    // Undo puts the lesson back from the version the removal saved, in one request; redo removes it again.
    blockApi.post.mockResolvedValueOnce({ lessonIds: ["l-slojd"] });
    await user.click(screen.getByRole("button", { name: "timetable.undo" }));
    await waitFor(() => expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk/restore", { versionId: "v-1", lessonIds: ["l-slojd"] }));
    blockApi.post.mockClear();
    blockApi.post.mockResolvedValueOnce({ deleted: 1, removedCalendarLessons: 0, versionId: "v-2" });
    await user.click(screen.getByRole("button", { name: "timetable.redo" }));
    await waitFor(() => expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk/delete", { lessonIds: ["l-slojd"] }));
  });
});

describe("an export whose code does not arrive", () => {
  afterEach(() => {
    exportsLoad.fail = false;
  });

  it("says so in a toast and keeps the page", async () => {
    exportsLoad.fail = true;
    toasts.error.mockClear();
    const user = userEvent.setup();
    render(<TimetablePage />);

    await fromMoreMenu(user, "timetable.exportIcs");
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("Failed to load chunk timetable-exports"),
    );
    expect(buildIcs).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "timetable.publish" })).toBeInTheDocument();
  });
});

describe("the tray", () => {
  const parkedSlojd = () =>
    LESSONS.map((l) => (l.id === "l-slojd" ? { ...l, isParked: true } : l));

  it("gives a reader a card that does not point as if it could be pressed or dragged, on the board and in the list", async () => {
    const user = userEvent.setup();
    state.lessons = parkedSlojd();
    render(
      <ProfileProvider profile={{} as Profile} school={null} readOnly>
        <TimetablePage />
      </ProfileProvider>,
    );
    const card = () => screen.getByRole("button", { name: "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)" });
    expect(card().className).toContain("cursor-default");

    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewList" }));
    expect(card().className).toContain("cursor-default");
  });

  it("holds a parked lesson, and the grid does not", () => {
    state.lessons = parkedSlojd();
    render(<TimetablePage />);

    const tray = screen.getByTestId("lesson-tray");
    expect(tray.textContent).toContain("Slöjd · 5.1 · K. Ek");
    // Off the grid entirely — not dimmed, not pinned, gone. Its remembered
    // slot is not a placement.
    const onGrid = screen
      .queryAllByRole("button")
      .filter((el) => el.textContent?.includes("Slöjd") && !tray.contains(el));
    expect(onGrid).toHaveLength(0);
  });

  it("puts a lesson back where it was", async () => {
    const user = userEvent.setup();
    state.lessons = parkedSlojd();
    render(<TimetablePage />);

    await user.click(screen.getByRole("button", { name: "timetable.putBack" }));

    // Only the flag: the server reads the remembered day and time, and checks
    // the slot like any placement — it may since have been taken. It says what the page saw of the flag (E9).
    expect(noMutation.mutateAsync).toHaveBeenCalledWith({ id: "l-slojd", isParked: false, expected: { isParked: true } });
  });

  it("says a lesson put back that the gateway locked in sight, as a move by hand is said, with the button that takes the lock off again (g550 M-2)", async () => {
    const user = userEvent.setup();
    state.lessons = parkedSlojd();
    toasts.success.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 1, lockedByMove: true });
    const view = render(<TimetablePage />);

    await user.click(screen.getByRole("button", { name: "timetable.putBack" }));

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    const [title, options] = toasts.success.mock.calls[0]!;
    // The lesson is back in the timetable (the toast's own words for it), with the published lesson that moved with it said as a drag says it, and the lock beside it: not "saved".
    expect(title).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek) — timetable.putBackCalendar(1)");
    expect(options.description).toBe("timetable.lockedByMove.note(1)");
    expect(options.action.label).toBe("timetable.lockedByMove.unlock");
    // The button is the move's own: a plain unlock of that lesson, which the lessons by then say is back on the board.
    noMutation.mutateAsync.mockClear();
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd" });
    state.lessons = LESSONS;
    view.rerender(<TimetablePage />);
    options.action.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("timetable.lockedByMove.unlocked(1)"));
    expect(noMutation.mutateAsync).toHaveBeenCalledWith({ id: "l-slojd", isLocked: false });
  });

  it("says nothing of a lock for a lesson put back that the gateway did not lock (it was locked already, and is still), and says the warnings it gave, as before", async () => {
    const user = userEvent.setup();
    state.lessons = parkedSlojd();
    toasts.success.mockClear();
    toasts.warning.mockClear();
    const NOT_QUALIFIED = { code: "STAFF_TEACHER_NOT_QUALIFIED", params: { role: "TEACHER", subject: "Slöjd", grades: "5" } };
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 1, warnings: [NOT_QUALIFIED] });
    render(<TimetablePage />);

    await user.click(screen.getByRole("button", { name: "timetable.putBack" }));

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
    const [title, options] = toasts.warning.mock.calls[0]!;
    expect(title).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek) — timetable.putBackCalendar(1)");
    expect(options.description).toBe("engineMessages.STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Slöjd|5)");
    expect(options.action).toBeUndefined();
    expect(toasts.success).not.toHaveBeenCalled();
  });

  /** A test that gives the mutation another answer than the default gives it back afterwards, so that the tests after it find it as it was. */
  const restoringTheAnswer = async (run: () => Promise<void>) => {
    try {
      await run();
    } finally {
      noMutation.mutateAsync.mockReset().mockResolvedValue({ id: "x" });
    }
  };

  it("says the lock of a lesson put back that was published nowhere too: the notice does not depend on how many calendar lessons moved (g554)", () =>
    restoringTheAnswer(async () => {
      // In Utkast, and for a lesson nobody has published, nothing in the calendar moves (propagatedLessons 0): the gateway locked the lesson all the same.
      const user = userEvent.setup();
      state.lessons = parkedSlojd();
      toasts.success.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 0, lockedByMove: true });
      render(<TimetablePage />);

      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));

      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      const [title, options] = toasts.success.mock.calls[0]!;
      expect(title).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek)");
      expect(options.description).toBe("timetable.lockedByMove.note(1)");
      expect(options.action.label).toBe("timetable.lockedByMove.unlock");
      // Eight seconds, as the notice after a move by hand stands: long enough to reach with the keyboard (Alt+T, then Tab), and not the 4 s of a plain "saved".
      expect(options.duration).toBe(8_000);
    }));

  it("says a warning and the lock of a lesson put back in one toast: the warning first, the lock after it, and the button that takes the lock off (g554)", () =>
    restoringTheAnswer(async () => {
      const user = userEvent.setup();
      state.lessons = parkedSlojd();
      toasts.success.mockClear();
      toasts.warning.mockClear();
      const NOT_QUALIFIED = { code: "STAFF_TEACHER_NOT_QUALIFIED", params: { role: "TEACHER", subject: "Slöjd", grades: "5" } };
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 1, warnings: [NOT_QUALIFIED], lockedByMove: true });
      render(<TimetablePage />);

      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));

      await waitFor(() => expect(toasts.warning).toHaveBeenCalledTimes(1));
      const [title, options] = toasts.warning.mock.calls[0]!;
      expect(title).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek) — timetable.putBackCalendar(1)");
      expect(options.description).toBe("engineMessages.STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Slöjd|5) timetable.lockedByMove.note(1)");
      expect(options.action.label).toBe("timetable.lockedByMove.unlock");
      // A warning is held longer, with the lock sentence in it.
      expect(options.duration).toBe(12_000);
      expect(toasts.success).not.toHaveBeenCalled();
    }));

  it("says how many published lessons a put back moved, in the words a drag says it in, and how many it removed, and nothing of the calendar when it moved none (g554 L-4)", () =>
    restoringTheAnswer(async () => {
      const user = userEvent.setup();
      state.lessons = parkedSlojd();
      toasts.success.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 3, removedCalendarLessons: 2 });
      render(<TimetablePage />);

      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));

      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      // Moved with it after a dash, then the removal as a sentence of its own (g565): the two no longer run together.
      expect(toasts.success.mock.calls[0]![0]).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek) — timetable.putBackCalendar(3). timetable.editRemoved(2)");
    }));

  it("says what a put back removed from the calendar even when it moved nothing, and says nothing of the calendar when neither (g554 L-4)", () =>
    restoringTheAnswer(async () => {
      const user = userEvent.setup();
      state.lessons = parkedSlojd();
      toasts.success.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 0, removedCalendarLessons: 1 });
      const view = render(<TimetablePage />);

      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));
      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      // With nothing moved the removal still follows the title with a mark between them (g565).
      expect(toasts.success.mock.calls[0]![0]).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek). timetable.editRemoved(1)");

      view.unmount();
      toasts.success.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 0 });
      render(<TimetablePage />);
      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));
      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      expect(toasts.success.mock.calls[0]![0]).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek)");
    }));

  it("says nothing of the calendar when the answer has no counts, or null ones, as an older gateway answers (g565)", () =>
    restoringTheAnswer(async () => {
      const user = userEvent.setup();
      state.lessons = parkedSlojd();
      toasts.success.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd" });
      const view = render(<TimetablePage />);
      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));
      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      expect(toasts.success.mock.calls[0]![0]).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek)");

      view.unmount();
      toasts.success.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: null, removedCalendarLessons: null });
      render(<TimetablePage />);
      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));
      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      expect(toasts.success.mock.calls[0]![0]).toBe("timetable.putBackDone(Slöjd · 5.1 · K. Ek)");
    }));

  it("says why Lås upp of a lesson put back failed, and not that the lesson was unlocked (g554)", () =>
    restoringTheAnswer(async () => {
      const user = userEvent.setup();
      state.lessons = parkedSlojd();
      toasts.success.mockClear();
      toasts.error.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 1, lockedByMove: true });
      render(<TimetablePage />);
      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));
      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      const [, options] = toasts.success.mock.calls[0]!;
      toasts.success.mockClear();

      // The lesson was taken away, or the connection went, in the eight seconds the notice stood.
      noMutation.mutateAsync.mockRejectedValue(new ApiError(404, "Master lesson not found.", "NOT_FOUND"));
      options.action.onClick();

      await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
      expect(toasts.success).not.toHaveBeenCalled();
    }));

  it("says why a lesson was not put back, and no lock: the refusal is the judge's own, and nothing is said as saved (g554)", () =>
    restoringTheAnswer(async () => {
      const user = userEvent.setup();
      state.lessons = parkedSlojd();
      toasts.success.mockClear();
      toasts.warning.mockClear();
      toasts.error.mockClear();
      noMutation.mutateAsync.mockRejectedValue(new ApiError(409, "Tiden ligger på klassens lunch.", "MASTER_LESSON_REFUSED", { reason: "LUNCH", reasons: "LUNCH" }));
      render(<TimetablePage />);

      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));

      await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
      expect((toasts.error.mock.calls[0]![0] as string).startsWith("common.codes.MASTER_LESSON_REFUSED(LUNCH")).toBe(true);
      expect(toasts.success).not.toHaveBeenCalled();
      expect(toasts.warning).not.toHaveBeenCalled();
    }));

  it("parks a lesson dropped onto it", () => {
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });

    expect(noMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-slojd", isParked: true }),
    );
  });

  it("does nothing with a drop that is off the grid but not on the tray", () => {
    // Letting go over the page header is a fumble, not an instruction.
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 400 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 400 });

    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("places a lesson dragged from it onto the grid", () => {
    state.lessons = parkedSlojd();
    render(<TimetablePage />);
    const handle = screen.getByRole("button", {
      name: "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)",
    });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });

    // Arrives PLACED, on Tuesday, in one call — the server checks the slot.
    expect(noMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-slojd", isParked: false, dayOfWeek: 2 }),
    );
  });

  it("opens a parked lesson on a press, where its day and time are changed without dragging, and parks nothing again", async () => {
    state.lessons = parkedSlojd();
    noMutation.mutateAsync.mockClear();
    render(<TimetablePage />);
    const handle = screen.getByRole("button", { name: "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)" });

    // A press where the card lies, on the tray: down, up on the same spot, and the click the browser then gives. The up was read as a drop on the tray.
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.click(handle, { detail: 1, clientX: 701, clientY: 100 });

    expect(await screen.findByText("timetable.editTitle")).toBeTruthy();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("does not read a card dragged away and let go over itself again as a press", async () => {
    state.lessons = parkedSlojd();
    noMutation.mutateAsync.mockClear();
    render(<TimetablePage />);
    const handle = screen.getByRole("button", { name: "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)" });
    // The click the browser gives after a pointer that went down and up on the card, whatever it did in between.
    const noDialog = () => expect(screen.findByText("timetable.editTitle", {}, { timeout: 300 })).rejects.toThrow();

    // Off the card over the grid, and back.
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerOut(handle, { pointerId: 1, buttons: 1, relatedTarget: document.body });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.click(handle, { detail: 1, clientX: 700, clientY: 100 });
    await noDialog();

    expect(noMutation.mutateAsync).not.toHaveBeenCalled();

    // Let go beside the card, where no click follows. The keyboard's press after it has no pointer to have travelled, and opens it still.
    fireEvent.pointerDown(handle, { pointerId: 3, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerOut(handle, { pointerId: 3, buttons: 1, relatedTarget: document.body });
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 760, clientY: 100 });
    fireEvent.click(handle);
    expect(await screen.findByText("timetable.editTitle")).toBeTruthy();
  });

  it("opens on the next press of a mouse after the card was dragged off and let go beside it", async () => {
    state.lessons = parkedSlojd();
    noMutation.mutateAsync.mockClear();
    render(<TimetablePage />);
    const handle = screen.getByRole("button", { name: "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)" });

    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerOut(handle, { pointerId: 1, buttons: 1, relatedTarget: document.body });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 760, clientY: 100 });

    // A new press starts clean: what the pointer did in the last one is not held against it.
    fireEvent.pointerDown(handle, { pointerId: 2, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 700, clientY: 100 });
    fireEvent.click(handle, { detail: 1, clientX: 700, clientY: 100 });
    expect(await screen.findByText("timetable.editTitle")).toBeTruthy();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("puts a lesson from the tray back at the time picked in the suggestions, locked in sight, when the drop was refused (g554)", async () => {
    /*
     * Dragged from the tray onto Monday 08:00, which Matematik holds with the same teacher: the drop is refused and the free times are offered. The
     * time picked had no word of the tray in it, so the lesson stayed there with a new time to be remembered by, and the page said it was saved.
     */
    const user = userEvent.setup();
    state.lessons = parkedSlojd();
    toasts.success.mockClear();
    // The answer is this test's own, and the next test finds the mutation as it was.
    noMutation.mutateAsync.mockResolvedValueOnce({ id: "l-slojd", propagatedLessons: 1, lockedByMove: true });
    render(<TimetablePage />);
    const handle = screen.getByRole("button", { name: "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)" });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 20 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 20 });
    const dialog = await screen.findByRole("dialog");
    const options = Array.from(dialog.querySelectorAll("button")).filter((button) => button.textContent?.includes("–"));
    expect(options.length).toBeGreaterThan(0);
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();

    await user.click(options[0]!);

    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1));
    expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-slojd", isParked: false, dayOfWeek: 1, startTime: "09:00", endTime: "10:00" }));
    // Put back as a drag from the tray is: the gateway locked the lesson, and the toast says so beside the button that takes it off again.
    const [title, toastOptions] = toasts.success.mock.calls[0]!;
    expect(title).toBe("timetable.editSaved(1)");
    expect(toastOptions.description).toBe("timetable.lockedByMove.note(1)");
    expect(toastOptions.action.label).toBe("timetable.lockedByMove.unlock");
  });

  it("leaves a lesson that is placed alone in the time it was moved to by the suggestions: no word of the tray in the write (g554)", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 260 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 62 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 62 });
    const dialog = await screen.findByRole("dialog");
    await user.click(Array.from(dialog.querySelectorAll("button")).filter((button) => button.textContent?.includes("–"))[0]!);

    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1));
    expect(noMutation.mutateAsync.mock.calls[0]![0]).not.toHaveProperty("isParked");
  });

  it("frees the slot a parked lesson remembers", () => {
    /*
     * The reason the tray exists. Matematik (4ma1) is parked from Monday
     * 08:00; Slöjd is dragged into that hour. With the parked lesson still
     * counted as an occupant — same teacher, same time — the grid would refuse
     * the drop and open the suggestions instead.
     */
    state.lessons = LESSONS.map((l) => (l.id === "l-ma1" ? { ...l, isParked: true } : l));
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    // The card spans y 198–264 (11:00–12:00 at 1.1 px/min). Grabbed near its
    // foot at y 260 (≈11:56, a grab offset of 56 min), the START lands on
    // 08:00 when the pointer lets go at 480 + 56 min → y 62 — INSIDE the grid.
    // A first draft released above the top edge, which is "outside" and quite
    // rightly went to the tray handler instead of the grid.
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 260 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 62 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 62 });

    expect(screen.queryByText("timetable.suggestTitle")).toBeNull();
    expect(noMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-slojd", dayOfWeek: 1, startTime: "08:00" }),
    );
  });

  /*
   * H1: the dialog of a parked lesson LAYS it (the way without a drag, WCAG 2.5.7). A PATCH of a lesson that stays parked moves its published lessons in Direkt,
   * so every write the dialog can make says `isParked`, and it is `false` on the save, whatever was changed.
   */
  describe("the dialog of a parked lesson", () => {
    const CARD = "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)";
    const parked = (over: Record<string, unknown> = {}) => LESSONS.map((l) => (l.id === "l-slojd" ? { ...l, isParked: true, ...over } : l));
    const LAID = { id: "l-slojd", dayOfWeek: 1, startTime: "11:00", endTime: "12:00", roomId: null, teacherId: "t-1", isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null };
    const opened = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole("button", { name: CARD }));
      return within(await screen.findByRole("dialog"));
    };
    /** What the only write said, without what it expected of the lesson. */
    const written = (call = 0) => {
      const { expected: _expected, ...patch } = noMutation.mutateAsync.mock.calls[call]![0] as Record<string, unknown>;
      return patch;
    };
    beforeEach(() => {
      state.lessons = parked();
      toasts.success.mockClear();
      toasts.error.mockClear();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 0 });
    });

    it("lays it with Lägg på schemat, isParked false also with nothing changed, and offers no Spara, Parkera, byten or weeks to change from", async () => {
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      for (const name of ["common.save", "timetable.park", "swaps.openButton"]) expect(dialog.queryByRole("button", { name })).toBeNull();
      expect(dialog.queryByRole("combobox", { name: "timetable.editFrom" })).toBeNull();

      await user.click(dialog.getByRole("button", { name: "timetable.placeLesson" }));

      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1));
      expect(written()).toEqual(LAID);
      expect((noMutation.mutateAsync.mock.calls[0]![0] as { expected: unknown }).expected).toMatchObject({ isParked: true });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("asks the judge of a placement as soon as it opens, and says a refusal of one", async () => {
      blockApi.post.mockImplementation((path: string) =>
        path === "/api/v1/master-lessons/judge"
          ? Promise.resolve({ ok: false, moves: [{ lessonId: "l-slojd", ok: false, refusals: [{ reason: "LUNCH", text: "Lunch.", params: {} }] }] })
          : Promise.reject(new Error("not asked")),
      );
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);

      expect(await dialog.findByText("timetable.judgeRefusedPlace")).toBeInTheDocument();
      expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/judge", { moves: [{ lessonId: "l-slojd", isParked: false }] }, expect.anything());
    });

    it.each([
      ["the room", "timetable.editRoom", "A1", { roomId: "r-sal" }],
      ["the teacher", "timetable.editTeacher", null, { teacherId: "t-2" }],
    ])("sends isParked false when only %s is changed", async (_what, field, option, changed) => {
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      await user.click(dialog.getByRole("combobox", { name: field }));
      const options = await screen.findAllByRole("option");
      const other = PEOPLE.find((person) => person.id === "t-2")!;
      await user.click(options.find((entry) => entry.textContent === (option ?? `${other.firstName} ${other.lastName}`))!);
      await user.click(dialog.getByRole("button", { name: "timetable.placeLesson" }));

      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1));
      expect(written()).toEqual({ ...LAID, ...changed });
    });

    it("locks it when the switch is set, and leaves the lock unsaid when the lesson and the switch are unlocked, as a drag does", async () => {
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      await user.click(dialog.getByRole("switch", { name: "timetable.lockLabel" }));
      await user.click(dialog.getByRole("button", { name: "timetable.placeLesson" }));

      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1));
      expect(written()).toEqual({ ...LAID, isLocked: true });
    });

    it("says the unlock of a lesson that was locked", async () => {
      state.lessons = parked({ isLocked: true });
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      await user.click(dialog.getByRole("switch", { name: "timetable.lockLabel" }));
      await user.click(dialog.getByRole("button", { name: "timetable.placeLesson" }));

      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1));
      expect(written()).toEqual({ ...LAID, isLocked: false });
    });

    it("stays open with the lesson on the tray when the gateway says no", async () => {
      noMutation.mutateAsync.mockRejectedValue(new ApiError(409, "Tiden ligger på klassens lunch.", "MASTER_LESSON_REFUSED", { reason: "LUNCH", reasons: "LUNCH" }));
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      await user.click(dialog.getByRole("button", { name: "timetable.placeLesson" }));

      await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(within(screen.getByTestId("lesson-tray")).getByRole("button", { name: CARD, hidden: true })).toBeInTheDocument();
      expect(toasts.success).not.toHaveBeenCalled();
    });

    it("is taken back to the tray with its old time by Ångra, and laid again by Gör om", async () => {
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      await user.click(dialog.getByRole("button", { name: "timetable.placeLesson" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      await user.click(screen.getByRole("button", { name: "timetable.undo" }));
      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(2));
      expect(written(1)).toMatchObject({ id: "l-slojd", isParked: true, dayOfWeek: 1, startTime: "11:00", endTime: "12:00" });

      await user.click(screen.getByRole("button", { name: "timetable.redo" }));
      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(3));
      expect(written(2)).toMatchObject({ id: "l-slojd", isParked: false });
    });

    it("is removed and put back by the routes that keep it parked, and never by a create that would lay it", async () => {
      blockApi.post.mockImplementation((path: string) => {
        if (path === "/api/v1/master-lessons/bulk/delete") return Promise.resolve({ deleted: 1, removedCalendarLessons: 2, versionId: "v-1" });
        if (path === "/api/v1/master-lessons/bulk/restore") return Promise.resolve({ lessonIds: ["l-slojd"] });
        return Promise.reject(new Error("not asked"));
      });
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      await user.click(dialog.getByRole("button", { name: "timetable.deleteLesson" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk/delete", { lessonIds: ["l-slojd"] });
      expect(toasts.success).toHaveBeenCalledWith("timetable.deleted(2)", expect.anything());

      await user.click(screen.getByRole("button", { name: "timetable.undo" }));
      await waitFor(() => expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk/restore", { versionId: "v-1", lessonIds: ["l-slojd"] }));
      blockApi.post.mockClear();
      await user.click(screen.getByRole("button", { name: "timetable.redo" }));
      await waitFor(() => expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk/delete", { lessonIds: ["l-slojd"] }));
      expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    });

    it("writes nothing to it when it is duplicated", async () => {
      const user = userEvent.setup();
      render(<TimetablePage />);
      const dialog = await opened(user);
      await user.click(dialog.getByRole("button", { name: "timetable.duplicateLesson" }));

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    });

    it("becomes the dialog that lays it when a colleague sets the lesson aside while it is open", async () => {
      state.lessons = LESSONS;
      const user = userEvent.setup();
      const { rerender } = render(<TimetablePage />);
      const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByRole("combobox", { name: "timetable.editFrom" })).toBeInTheDocument();

      state.lessons = parked();
      rerender(<TimetablePage />);
      await user.click(dialog.getByRole("button", { name: "timetable.placeLesson" }));

      // What the page saw when it opened is said too, so that the gateway says somebody else changed the lesson.
      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1));
      expect(written()).toMatchObject({ id: "l-slojd", isParked: false });
      expect((noMutation.mutateAsync.mock.calls[0]![0] as { expected: unknown }).expected).toMatchObject({ isParked: false });
    });

    it("is removed by the route that keeps it parked also when a colleague sets it aside while the dialog is open", async () => {
      blockApi.post.mockImplementation((path: string) =>
        path === "/api/v1/master-lessons/bulk/delete" ? Promise.resolve({ deleted: 1, removedCalendarLessons: 0, versionId: "v-1" }) : Promise.reject(new Error("not asked")),
      );
      state.lessons = LESSONS;
      const user = userEvent.setup();
      const { rerender } = render(<TimetablePage />);
      const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
      const dialog = within(await screen.findByRole("dialog"));

      state.lessons = parked();
      rerender(<TimetablePage />);
      await user.click(dialog.getByRole("button", { name: "timetable.deleteLesson" }));

      // Read as the page has it now: the other way removes it one at a time, and its Ångra would lay it on the board with a create.
      await waitFor(() => expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk/delete", { lessonIds: ["l-slojd"] }));
      expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    });

    it("says the lesson stays on the tray when the lock of an earlier move is taken off after it was set aside again", async () => {
      const user = userEvent.setup();
      noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd", propagatedLessons: 0, lockedByMove: true });
      render(<TimetablePage />);
      await user.click(screen.getByRole("button", { name: "timetable.putBack" }));
      await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
      noMutation.mutateAsync.mockClear();

      // The lessons the mock answers with still have it parked.
      (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();

      await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith({ id: "l-slojd", isLocked: false, isParked: true, expected: { isParked: true } }));
    });

    it("opens for a finger: the pointerleave that comes after it is lifted, with no button, is not a drag off the card", async () => {
      render(<TimetablePage />);
      const handle = screen.getByRole("button", { name: CARD });
      fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });
      fireEvent.pointerOut(handle, { buttons: 0, relatedTarget: document.body });
      fireEvent.click(handle, { detail: 1, clientX: 700, clientY: 100 });

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it.each([
      ["sideways", 712, 100],
      ["downwards", 700, 109],
    ])("opens for a press that trembles %s on the card", async (_how, clientX, clientY) => {
      render(<TimetablePage />);
      const handle = screen.getByRole("button", { name: CARD });
      fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX, clientY });
      fireEvent.pointerUp(window, { pointerId: 1, clientX, clientY });
      fireEvent.click(handle, { detail: 1, clientX, clientY });

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    });
  });
});

describe("comparing a version with the timetable", () => {
  /*
   * A parked lesson occupies nothing; its day and time are only a memory of
   * where it was. The diff keyed lessons on that memory and never read the
   * flag, so a lesson on the tray in the snapshot and back at its remembered
   * hour now came out identical — though restoring the snapshot lifts it off
   * the grid again. And the list named the parked lesson by that hour.
   */
  type Lesson = (typeof LESSONS)[number];

  const VERSION = {
    id: "v-1",
    academicYearId: "y-1",
    name: "Före bytet",
    lessonCount: LESSONS.length,
    createdAt: "2026-09-10T08:00:00.000Z",
  };

  /** A lesson the way the gateway snapshots it: no id, the flag carried. */
  const snapshotOf = (l: Lesson) => ({
    subjectId: l.subjectId,
    studentGroupId: l.studentGroupId,
    teacherId: l.teacherId,
    coTeacherId: l.coTeacherId,
    roomId: l.roomId,
    dayOfWeek: l.dayOfWeek,
    startTime: l.startTime,
    endTime: l.endTime,
    isLocked: l.isLocked,
    isParked: l.isParked,
    recurrence: l.recurrence,
    startDate: l.startDate,
    endDate: l.endDate,
    extraGroupIds: l.extraGroupIds,
    studentIds: l.studentIds,
  });

  /** Set aside, remembering the slot it had — or another one, if given. */
  const onTray = (l: Lesson, remembers: Partial<Lesson> = {}): Lesson => ({
    ...l,
    ...remembers,
    isParked: true,
  });

  const withSlojd = (change: (l: Lesson) => Lesson) =>
    LESSONS.map((l) => (l.id === "l-slojd" ? change(l) : l));

  function saved(lessons: object[]) {
    state.versions = [VERSION];
    state.snapshot = { ...VERSION, lessons };
  }

  async function compare() {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await user.click(screen.getByRole("button", { name: "timetable.versions" }));
    // The dialog's code arrives on that first press (versions-dialog.tsx).
    // Named by the version it compares since the design overhaul, so a list
    // of versions is not a column of identical buttons.
    await user.click(
      await screen.findByRole("button", { name: "timetable.versionCompareNamed(Före bytet)" }),
    );
    return screen.getByText("timetable.diffTitle(Före bytet)").parentElement!;
  }

  // The word a screen reader hears before each entry is not part of the line the eye reads (↔ moved, ~ changed, + added, − removed).
  const lines = (diff: HTMLElement) =>
    [...diff.querySelectorAll("li")].map((li) => li.textContent?.replace(/timetable\.diffKind\.[a-z]+: /, ""));

  it("sees a lesson that was on the tray then and is back at its hour now", async () => {
    saved(withSlojd(onTray).map(snapshotOf));

    const diff = await compare();

    expect(diff.textContent).not.toContain("timetable.diffIdentical");
    // One lesson that moved off the tray, named by the tray and not by the hour it remembers (E9: a move is one line, and not a removed
    // lesson and an added one that read as the same lesson twice).
    expect(lines(diff)).toEqual(["↔ Slöjd · timetable.diffOnTray → days.1 11:00–12:00"]);
  });

  it("sees a lesson that is on the tray now and was placed then", async () => {
    saved(LESSONS.map(snapshotOf));
    state.lessons = withSlojd(onTray);

    const diff = await compare();

    expect(lines(diff)).toEqual(["↔ Slöjd · days.1 11:00–12:00 → timetable.diffOnTray"]);
  });

  it("does not count the hour a parked lesson remembers as a change", async () => {
    // Parked from Monday then; since put back, moved to Wednesday and parked
    // again. Neither hour is a placement, so the timetable is the same.
    saved(withSlojd(onTray).map(snapshotOf));
    state.lessons = withSlojd((l) =>
      onTray(l, { dayOfWeek: 3, startTime: "14:00", endTime: "15:00" }),
    );

    const diff = await compare();

    expect(diff.textContent).toContain("timetable.diffIdentical");
  });

  it("counts two parked lessons of one class and teacher as two", async () => {
    // Without the hour they share a key. Collected into a map, the second one
    // vanished, and taking it off the tray would not show.
    const live = LESSONS.map((l) => (l.id === "l-ma1" ? onTray(l) : l));
    saved([...live, onTray(lesson("l-ma1-b", "s-ma", "g-ma1", "13:00"))].map(snapshotOf));
    state.lessons = live;

    const diff = await compare();

    expect(diff.textContent).toContain("timetable.diffCount.removed(1)");
    expect(diff.textContent).not.toContain("timetable.diffCount.added");
    expect(lines(diff)).toEqual(["− Matematik · 4ma1 · timetable.diffOnTray · K. Ek"]);
  });

  it("reads a snapshot stored before the flag was carried as having nothing parked", async () => {
    // The key is absent, not false. Restore reads it as false as well, so the
    // diff must: read as true, every old snapshot would differ in every lesson.
    saved(
      LESSONS.map(snapshotOf).map((s) => {
        const keyless: Partial<typeof s> = { ...s };
        delete keyless.isParked;
        return keyless;
      }),
    );

    const diff = await compare();

    expect(diff.textContent).toContain("timetable.diffIdentical");
  });

  /*
   * Restore writes the weeks, the date window, the co-teacher, the invited
   * classes and the pupils back, and the key read none of them: a lesson moved
   * to odd weeks, or cut to half a term, made the dialog call the timetable
   * identical to a version that restoring would change. And the line showed
   * neither the teacher nor the room already in the key, so a teacher swap
   * printed as a + and a − that read the same.
   */

  /** The fixture with one lesson changed. */
  const withChanged = (changes: Record<string, Partial<Lesson>>) =>
    LESSONS.map((l) => ({ ...l, ...changes[l.id] }));

  it("sees a lesson that runs odd weeks only now, and says so", async () => {
    saved(LESSONS.map(snapshotOf));
    state.lessons = withChanged({ "l-slojd": { recurrence: "ODD_WEEKS" } });

    const diff = await compare();

    expect(lines(diff)).toEqual(["~ Slöjd · days.1 11:00–12:00 · timetable.diffAspectWeeks: timetable.diffEveryWeek → timetable.badgeOdd"]);
  });

  it("sees a lesson's date window change, and prints the window", async () => {
    // "period" alone would print both Slöjd lines alike.
    saved(
      withChanged({
        "l-ma1": { endDate: "2027-06-01" },
        "l-slojd": { startDate: "2026-08-17" },
      }).map(snapshotOf),
    );
    state.lessons = withChanged({
      "l-slojd": { startDate: "2026-08-17", endDate: "2026-10-30" },
    });

    const diff = await compare();

    expect(lines(diff)).toEqual([
      "~ Matematik · days.1 08:00–09:00 · timetable.diffAspectWeeks: timetable.badgePeriod · timetable.diffUntil(2027-06-01) → timetable.diffEveryWeek",
      "~ Slöjd · days.1 11:00–12:00 · timetable.diffAspectWeeks: timetable.badgePeriod · timetable.diffFrom(2026-08-17) → timetable.badgePeriod · 2026-08-17–2026-10-30",
    ]);
  });

  it("reads a snapshot without the weeks, the window or the co-teacher as restore does", async () => {
    // Every week, the whole year, nobody beside the teacher: what restore
    // writes for a missing key. Read any other way, every snapshot stored
    // before the gateway carried them differs in every lesson.
    saved(
      LESSONS.map(snapshotOf).map((s) => {
        const keyless: Partial<typeof s> = { ...s };
        delete keyless.recurrence;
        delete keyless.startDate;
        delete keyless.endDate;
        delete keyless.coTeacherId;
        return keyless;
      }),
    );

    const diff = await compare();

    expect(diff.textContent).toContain("timetable.diffIdentical");
  });

  it("reads a date spelled as a timestamp as the day restore reads from it", async () => {
    const live = withChanged({ "l-slojd": { endDate: "2026-10-30" } });
    saved(
      live
        .map(snapshotOf)
        .map((s) => (s.endDate ? { ...s, endDate: `${s.endDate}T00:00:00.000Z` } : s)),
    );
    state.lessons = live;

    const diff = await compare();

    expect(diff.textContent).toContain("timetable.diffIdentical");
  });

  it("names the teacher and the room, so a swap does not read as one lesson twice", async () => {
    saved(LESSONS.map(snapshotOf));
    state.lessons = withChanged({
      "l-ma1": { teacherId: "t-2" },
      "l-ma2": { roomId: "r-verkstad" },
    });

    const diff = await compare();

    expect(lines(diff)).toEqual([
      "~ Matematik · days.1 08:00–09:00 · timetable.diffAspectTeacher: K. Ek → N. Berg",
      "~ Matematik · days.1 09:00–10:00 · timetable.diffAspectRoom: A1 → Verkstaden",
    ]);
  });

  it("sees a co-teacher added and a class invited in, and names them", async () => {
    saved(LESSONS.map(snapshotOf));
    state.lessons = withChanged({
      "l-idrott": { extraGroupIds: ["g-41", "g-51"] },
      "l-slojd": { coTeacherId: "t-2" },
    });

    const diff = await compare();

    expect(lines(diff)).toEqual([
      "~ Idrott · days.1 10:00–11:00 · timetable.diffAspectGroups: 4.2 + 4.1 → 4.2 + 4.1 + 5.1",
      "~ Slöjd · days.1 11:00–12:00 · timetable.diffAspectCoTeacher: timetable.diffNobody → N. Berg",
    ]);
  });

  it("names the pupils where one was swapped for another", async () => {
    // Counted, the change would read "1 pupil" on both sides: it is the names that say who came and who went.
    saved(withChanged({ "l-musik": { studentIds: ["p-bo"] } }).map(snapshotOf));

    const diff = await compare();

    expect(lines(diff)).toEqual(["~ Musik · days.1 12:00–13:00 · timetable.diffAspectPupils: +Alva Elev, −Bo Elev"]);
  });

  it("says a lesson with pupils that moved is one lesson that moved, and says nothing of its pupils", async () => {
    saved(LESSONS.map(snapshotOf));
    state.lessons = withChanged({ "l-musik": { startTime: "13:00", endTime: "14:00" } });

    const diff = await compare();

    expect(lines(diff)).toEqual(["↔ Musik · days.1 12:00–13:00 → days.1 13:00–14:00"]);
  });

  it("does not read the order of the classes or the pupils as a change", async () => {
    // Both are sets to restore; the order is whatever the rows came back in.
    saved(
      withChanged({
        "l-idrott": { extraGroupIds: ["g-51", "g-41"] },
        "l-musik": { studentIds: ["p-bo", "p-alva"] },
      }).map(snapshotOf),
    );
    state.lessons = withChanged({
      "l-idrott": { extraGroupIds: ["g-41", "g-51"] },
      "l-musik": { studentIds: ["p-alva", "p-bo"] },
    });

    const diff = await compare();

    expect(diff.textContent).toContain("timetable.diffIdentical");
  });
});

describe("why there is no lunch band", () => {
  const enabled = () => {
    state.lunchSettings = {
      id: "ls-1",
      lunchEnabled: true,
      lunchStartTime: "11:00",
      lunchEndTime: "13:00",
      lunchMinutes: 30,
    };
  };
  const sitting = (studentGroupId: string) => ({
    id: `s-${studentGroupId}`,
    studentGroupId,
    dayOfWeek: 1,
    startTime: "11:40:00",
    endTime: "12:00:00",
    headcount: 24,
  });

  it("says the year has not been generated, and offers to", async () => {
    // Rasts appear the moment they are declared; the meal only after a run.
    // A school that has just declared its rasts reads the missing lunch as a
    // bug unless the grid says which of the two it is.
    enabled();
    state.sittings = [];
    render(<TimetablePage />);
    await filterTo("4.1");

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("timetable.noSittingsYear");
    expect(screen.getByRole("link", { name: "timetable.noSittingsYearLink" })).toHaveAttribute(
      "href",
      "/admin/generate",
    );
  });

  it("names the class when the year has meals but this class has none", async () => {
    enabled();
    state.sittings = [sitting("g-42")];
    render(<TimetablePage />);
    await filterTo("4.1");

    expect(screen.getByRole("status").textContent).toContain(
      "timetable.noSittingsGroup(4.1)",
    );
  });

  it("says nothing when the class has its meal", async () => {
    enabled();
    state.sittings = [sitting("g-41")];
    render(<TimetablePage />);
    await filterTo("4.1");

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByText("lunch.bandLabel")).toHaveLength(1);
  });

  it("says which weeks a meal holds when it holds only some, and nothing when it holds them all", async () => {
    // A class that eats at 11:40 in the autumn and 11:00 from January has a band for each,
    // and the label is what tells them apart (20270209090000).
    enabled();
    state.sittings = [
      { ...sitting("g-41"), startDate: null, endDate: "2026-12-20" },
      { ...sitting("g-41"), id: "s-g-41-spring", startTime: "11:00:00", endTime: "11:20:00", startDate: "2027-01-11", endDate: null },
    ];
    render(<TimetablePage />);
    await filterTo("4.1");

    expect(screen.getAllByText(/^lunch\.bandLabelTo\(.*20/)).toHaveLength(1);
    expect(screen.getAllByText(/^lunch\.bandLabelFrom\(.*11/)).toHaveLength(1);
    expect(screen.queryByText("lunch.bandLabel")).toBeNull();
  });

  it("says nothing of the weeks of a meal that holds the whole läsår, with or without the dates in the row", async () => {
    enabled();
    state.sittings = [{ ...sitting("g-41"), startDate: null, endDate: null }];
    render(<TimetablePage />);
    await filterTo("4.1");

    expect(screen.getAllByText("lunch.bandLabel")).toHaveLength(1);
    expect(screen.queryByText(/bandLabelFrom|bandLabelTo|bandLabelBetween/)).toBeNull();
  });

  it("says nothing while every class is in view", () => {
    // The bands are hidden there on purpose; a notice about their absence
    // would explain a choice, not a gap.
    enabled();
    state.sittings = [];
    render(<TimetablePage />);

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing when lunch is switched off", async () => {
    // Then there is no meal to miss. The publish dialog already carries that
    // warning, at the moment it matters.
    state.lunchSettings = { id: "ls-1", lunchEnabled: false };
    state.sittings = [];
    render(<TimetablePage />);
    await filterTo("4.1");

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing while the sittings are still loading", async () => {
    // undefined is the query in flight, not a year without a meal, and a
    // warning that flashes on every page load teaches people to ignore it.
    enabled();
    state.sittings = undefined;
    render(<TimetablePage />);
    await filterTo("4.1");

    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("placing a lunch by hand", () => {
  /*
   * The school's case: a run refused because locked lessons left 4.1 no lunch
   * gap. The meal has to go somewhere the solver will not put it, and this is
   * the screen where the school can say where.
   */
  beforeEach(() => {
    lunch.create.mutateAsync.mockReset().mockResolvedValue({ id: "placed-1" });
    lunch.update.mutateAsync.mockReset().mockResolvedValue({});
    lunch.remove.mutateAsync.mockReset().mockResolvedValue(undefined);
    state.lunchSettings = {
      id: "ls-1",
      lunchEnabled: true,
      lunchStartTime: "10:30",
      lunchEndTime: "13:00",
      lunchMinutes: 30,
    };
  });
  afterEach(() => vi.restoreAllMocks());

  const meal = (dayOfWeek: number, isGenerated: boolean) => ({
    id: `m-${dayOfWeek}`,
    studentGroupId: "g-41",
    dayOfWeek,
    startTime: "11:40:00",
    endTime: "12:10:00",
    headcount: 24,
    isGenerated,
  });

  it("offers the mode only with one class in view", async () => {
    // A meal belongs to a class. On a grid of several there is no answer to
    // "whose", so there is nothing to place.
    state.sittings = [];
    render(<TimetablePage />);
    expect(screen.queryByRole("button", { name: /^timetable\.placeLunch$/ })).toBeNull();

    await filterTo("4.1");
    expect(screen.getByRole("button", { name: /^timetable\.placeLunch$/ })).toBeTruthy();
  });

  it("offers nothing when the school has no lunch to place", async () => {
    state.lunchSettings = { ...(state.lunchSettings as object), lunchEnabled: false };
    state.sittings = [];
    render(<TimetablePage />);
    await filterTo("4.1");

    expect(screen.queryByRole("button", { name: /^timetable\.placeLunch$/ })).toBeNull();
  });

  it("gives the refused school a way out instead of a loop", async () => {
    // The notice used to link only to the generation screen — the screen that
    // had just refused this school, for exactly this reason.
    state.sittings = [];
    render(<TimetablePage />);
    await filterTo("4.1");

    fireEvent.click(screen.getByRole("button", { name: "timetable.noSittingsPlace" }));

    expect(screen.getByText("timetable.placeLunchHint(30)")).toBeTruthy();
  });

  it("places the class's meal where empty time is clicked, not a lesson", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 556, bottom: 528, width: 556, height: 528,
      toJSON: () => ({}),
    } as DOMRect);
    state.sittings = [];
    const { container } = render(<TimetablePage />);
    await filterTo("4.1");
    fireEvent.click(screen.getByRole("button", { name: /^timetable\.placeLunch$/ }));

    const columns = container.querySelectorAll('div[class="relative border-l"]');
    expect(columns.length).toBeGreaterThan(0);
    fireEvent.click(columns[0], { clientX: 106, clientY: 200 });

    expect(lunch.create.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ academicYearId: "y-1", studentGroupId: "g-41", dayOfWeek: 1 }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves the meal with the keyboard", async () => {
    state.sittings = [meal(1, true)];
    render(<TimetablePage />);
    await filterTo("4.1");

    fireEvent.keyDown(screen.getByRole("button", { name: "timetable.lunchMove" }), {
      key: "ArrowDown",
    });

    expect(lunch.update.mutateAsync).toHaveBeenCalledWith({
      id: "m-1",
      dayOfWeek: 1,
      startTime: "11:55",
    });
  });

  it("will not drop a meal on a day that already has one", async () => {
    // The server would replace the other meal. A drag that silently deleted
    // Tuesday's lunch is the worst thing this gesture could do.
    state.sittings = [meal(1, false), meal(2, false)];
    render(<TimetablePage />);
    await filterTo("4.1");

    const [monday] = screen.getAllByRole("button", { name: "timetable.lunchMove" });
    fireEvent.keyDown(monday, { key: "ArrowRight" });

    expect(lunch.update.mutateAsync).not.toHaveBeenCalled();
  });

  it("removes a meal the school placed, and only one it placed", async () => {
    state.sittings = [meal(1, true)];
    const { unmount } = render(<TimetablePage />);
    await filterTo("4.1");
    expect(screen.queryByRole("button", { name: "timetable.lunchRemove" })).toBeNull();
    unmount();
    window.history.replaceState({}, "", "/");

    state.sittings = [meal(1, false)];
    render(<TimetablePage />);
    await filterTo("4.1");
    fireEvent.click(screen.getByRole("button", { name: "timetable.lunchRemove" }));

    expect(lunch.remove.mutateAsync).toHaveBeenCalledWith("m-1");
  });

  it("marks a meal's writes as schemaläggning's: the grip takes no pointer, the mode and the × are hidden (Läsbehörighet)", async () => {
    state.sittings = [meal(1, false)];
    const { unmount } = render(<TimetablePage />);
    await filterTo("4.1");
    // The grip carries the meal's name, so it stays on screen to read.
    expect(screen.getByRole("button", { name: "timetable.lunchMove" })).toHaveAttribute("data-writes-inert", "SCHEMALAGGNING");
    expect(screen.getByRole("button", { name: "timetable.lunchRemove" })).toHaveAttribute("data-writes", "SCHEMALAGGNING");
    expect(screen.getByRole("button", { name: /^timetable\.placeLunch$/ })).toHaveAttribute("data-writes", "SCHEMALAGGNING");
    unmount();
    window.history.replaceState({}, "", "/");

    state.sittings = [];
    render(<TimetablePage />);
    await filterTo("4.1");
    expect(screen.getByRole("button", { name: "timetable.noSittingsPlace" })).toHaveAttribute("data-writes", "SCHEMALAGGNING");
  });
});

describe("the room optimisation", () => {
  const PROPOSAL = {
    status: "OPTIMAL",
    basis: "b-1",
    changes: [{ lessonId: "l-ma2", fromRoomId: "r-sal", toRoomId: "r-verkstad" }],
    teachers: {
      before: { roomChanges: 1, floorChanges: 0, buildingChanges: 0 },
      after: { roomChanges: 0, floorChanges: 0, buildingChanges: 0 },
    },
    groups: {
      before: { roomChanges: 0, floorChanges: 0, buildingChanges: 0 },
      after: { roomChanges: 0, floorChanges: 0, buildingChanges: 0 },
    },
    missedWishes: { before: 0, after: 0 },
    walkers: [],
    frozenLessonIds: [],
    roomsTotal: 2,
    roomsWithoutFloor: 0,
  };

  beforeEach(() => {
    roomOptimization.propose.mutateAsync.mockReset();
    roomOptimization.apply.mutateAsync.mockReset();
  });

  it("sits in the header's overflow menu, beside the versions, and opens its dialog", async () => {
    // The header holds four controls since the design overhaul; Optimera
    // salar went behind "Fler åtgärder" with the exports and the print, and
    // that menu sits beside Versioner.
    const user = userEvent.setup();
    render(<TimetablePage />);

    expect(screen.getByRole("button", { name: "timetable.moreActions" }).parentElement).toBe(
      screen.getByRole("button", { name: "timetable.versions" }).parentElement,
    );
    await fromMoreMenu(user, "timetable.optimizeRooms");

    // Awaited, not read straight away: the dialog's code is fetched when this
    // button is pressed rather than with the page, so it arrives a tick later.
    expect(await screen.findByRole("dialog")).toHaveTextContent("roomOptimization.title");
  });

  it("is not offered for a grundschema with no lessons", async () => {
    state.lessons = [];
    const user = userEvent.setup();
    render(<TimetablePage />);

    await user.click(screen.getByRole("button", { name: "timetable.moreActions" }));
    expect(await screen.findByRole("menuitem", { name: "timetable.optimizeRooms" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("forgets the page's own undo history once the rooms are rewritten", async () => {
    // A drag made before the optimisation holds the lesson's room as it was.
    // Undoing it afterwards would put one lesson back where the proposal just
    // moved it from — so the history goes, as it does after a version restore.
    roomOptimization.propose.mutateAsync.mockResolvedValueOnce(PROPOSAL);
    roomOptimization.apply.mutateAsync.mockResolvedValueOnce({
      updated: 1,
      basis: "b-2",
      versionId: "v-1",
      calendarUpdated: 0,
    });
    const user = userEvent.setup();
    render(<TimetablePage />);

    dragToTuesday("Slöjd");
    // Named by its own label now, with the shortcut in the tooltip from the
    // catalogue rather than a hard-coded "(Ctrl+Z)".
    const undo = screen.getByRole("button", { name: "timetable.undo" });
    await waitFor(() => expect(undo).toBeEnabled());

    await fromMoreMenu(user, "timetable.optimizeRooms");
    await user.click(await screen.findByRole("button", { name: "roomOptimization.compute" }));
    await user.click(await screen.findByRole("button", { name: "roomOptimization.apply" }));

    expect(roomOptimization.apply.mutateAsync).toHaveBeenCalledWith({
      academicYearId: "y-1",
      basis: "b-1",
      changes: PROPOSAL.changes,
    });
    await waitFor(() => expect(undo).toBeDisabled());
  });

  it("names the people it helped from the page's own teacher list", async () => {
    roomOptimization.propose.mutateAsync.mockResolvedValueOnce({
      ...PROPOSAL,
      walkers: [
        {
          kind: "TEACHER",
          id: "t-2",
          before: PROPOSAL.teachers.before,
          after: PROPOSAL.teachers.after,
        },
      ],
    });
    const user = userEvent.setup();
    render(<TimetablePage />);

    await fromMoreMenu(user, "timetable.optimizeRooms");
    await user.click(await screen.findByRole("button", { name: "roomOptimization.compute" }));

    const list = await screen.findByRole("list", { name: "roomOptimization.mostImproved" });
    expect(list).toHaveTextContent("Nils Berg");
  });

  it("names a person who stands on lessons and is no teacher now, as it names a teacher (her mark was taken off)", async () => {
    state.people = [
      ...PEOPLE,
      { id: "a-rolf", role: "SCHOOL_ADMIN", firstName: "Rolf", lastName: "Rektor", email: "a-rolf@skola.se", phone: null, isActive: true, invitedAt: null, studentGroupId: null },
    ];
    roomOptimization.propose.mutateAsync.mockResolvedValueOnce({
      ...PROPOSAL,
      walkers: [{ kind: "TEACHER", id: "a-rolf", before: PROPOSAL.teachers.before, after: PROPOSAL.teachers.after }],
    });
    const user = userEvent.setup();
    render(<TimetablePage />);

    await fromMoreMenu(user, "timetable.optimizeRooms");
    await user.click(await screen.findByRole("button", { name: "roomOptimization.compute" }));

    const list = await screen.findByRole("list", { name: "roomOptimization.mostImproved" });
    expect(list).toHaveTextContent("Rolf Rektor");
  });
});

/*
 * Delade salar (Placeringsregel 3). Two lessons stand in the hall on Monday at
 * 08:00 with a teacher each: Matematik for g-ma1 (Alva, Bo, Eva) and Slöjd for
 * g-ma2 (Cim, Dag), five pupils in all. Whether the board draws them as a
 * double booking is the school's rule, the room's mark and its capacity. The
 * check is fetched on demand once the rule is on, so each test lets it arrive
 * before it reads the board.
 */
describe("a room the school lets several groups use at once", () => {
  const hall = (overrides: Record<string, unknown> = {}) => ({
    id: "r-hall",
    name: "Hallen",
    capacity: 5,
    canBeShared: true,
    ...overrides,
  });
  const arrange = (mode: string | undefined, room: Record<string, unknown> = hall()) => {
    state.rooms = [room];
    state.lunchSettings = { id: "ls-1", lunchEnabled: false, placementSharedMode: mode };
    state.lessons = [
      lesson("l-hall-ma", "s-ma", "g-ma1", "08:00", { roomId: "r-hall" }),
      lesson("l-hall-sl", "s-sl", "g-ma2", "08:00", { roomId: "r-hall", teacherId: "t-2" }),
    ];
  };
  const ringed = (subject: string) =>
    screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes(subject))
      ?.className.includes("ring-destructive") ?? false;
  /** The page has had the time to fetch the check and lay it on the board. */
  const arrived = () =>
    act(async () => {
      await import("@/lib/shared-rooms-board");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it("draws no clash while the pupils together fit the hall", async () => {
    arrange("HARD");
    render(<TimetablePage />);
    await arrived();
    await waitFor(() => expect(ringed("Matematik")).toBe(false));
    expect(ringed("Slöjd")).toBe(false);
  });

  it("draws the clash when they do not, and when the hall has no capacity to share under", async () => {
    arrange("SOFT", hall({ capacity: 4 }));
    render(<TimetablePage />);
    await arrived();
    expect(ringed("Matematik")).toBe(true);
    expect(ringed("Slöjd")).toBe(true);
    cleanup();
    arrange("SOFT", hall({ capacity: null }));
    render(<TimetablePage />);
    await arrived();
    expect(ringed("Matematik")).toBe(true);
  });

  it("draws the clash as before with the rule off, never written, or the hall not marked", async () => {
    for (const [mode, room] of [
      ["OFF", hall()],
      [undefined, hall()],
      ["HARD", hall({ canBeShared: false })],
    ] as const) {
      cleanup();
      arrange(mode, { ...room });
      render(<TimetablePage />);
      await arrived();
      expect(ringed("Matematik")).toBe(true);
      expect(ringed("Slöjd")).toBe(true);
    }
  });

  it("draws the clash while the class lists are still on their way: no seat is promised on a guess", async () => {
    arrange("HARD");
    state.memberships = undefined;
    render(<TimetablePage />);
    await arrived();
    expect(ringed("Matematik")).toBe(true);
  });
});

/*
 * Next year before its activation. Its classes have no home pupils until
 * then — every pupil in PEOPLE sits in a class of this year — so the grid
 * reads the people with the home class the gateway projects for each pupil the
 * activation moves. That is what lets a clash on next year's grid be drawn
 * before anyone has moved, and redrawn when a class change this year moves a
 * pupil's projected class.
 */
describe("next year's grid, before its activation", () => {
  const NEXT = {
    id: "y-2",
    name: "2027/28",
    isActive: false,
    predecessorId: "y-1",
    startDate: "2027-08-16",
    endDate: "2028-06-09",
  };
  const nextLesson = (id: string, subjectId: string, studentGroupId: string, teacherId: string) => ({
    ...lesson(id, subjectId, studentGroupId, "08:00", { teacherId }),
    academicYearId: "y-2",
  });
  /** What the gateway projects for Alva: the class her class this year rolls into. */
  const rostersWithAlvaIn = (studentGroupId: string) => ({
    academicYearId: "y-2",
    basis: "PROJECTED",
    homeClasses: [{ studentId: "p-alva", studentGroupId }],
    counts: { moved: 1, graduates: 0, unplaced: 0 },
    membershipsOutOfDate: { missing: 0, stale: 0 },
  });

  beforeEach(() => {
    planning.successor = NEXT;
    // Monday 08:00 next year: 5.1 has Slöjd, and 5ma1 — Alva's maths group,
    // carried at the rollover — has Matematik with another teacher.
    state.nextLessons = [
      nextLesson("l-next-slojd", "s-sl", "g-next-51", "t-1"),
      nextLesson("l-next-ma", "s-ma", "g-next-5ma", "t-2"),
    ];
    state.memberships = [...MEMBERSHIPS, { studentId: "p-alva", studentGroupId: "g-next-5ma" }];
  });

  async function showNextYear() {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await user.click(screen.getByRole("button", { name: "planningYear.optionNext(2027/28)" }));
    return user;
  }

  const card = (subject: string) =>
    screen.queryAllByRole("button").find((el) => el.textContent?.includes(subject));
  // The clash ring is the destructive token since the design overhaul (it was
  // a raw ring-red-500/80); the token is what marks a clash now.
  const clashes = (subject: string) => card(subject)?.className.includes("ring-destructive") ?? false;

  it("shows next year's lessons, and every year-keyed read follows the choice", async () => {
    await showNextYear();

    expect(state.askedFor).toEqual({ lessons: "y-2", requirements: "y-2", sittings: "y-2" });
    expect(card("Slöjd")).toBeDefined();
    expect(card("Idrott")).toBeUndefined();
  });

  it("puts the year choice first among the header's actions, now that they are four", async () => {
    // jsdom does no layout, so the width is measured elsewhere. Beside nine
    // buttons the choice once ran past a 1440 px screen and pushed Publicera
    // out of sight, so it had a row of its own. The design overhaul cut the
    // header to Lägg till, Versioner, the overflow menu and Publicera, and the
    // scope selector goes first in the actions as on every page. What this
    // pins is that, and that the exports and the print did not come back.
    render(<TimetablePage />);
    const choice = screen.getByRole("group", { name: "planningYear.label" });
    const actions = screen.getByRole("button", { name: /timetable\.publish/ }).parentElement!;
    expect(actions.firstElementChild).toBe(choice);
    expect(choice.closest("h1")).toBeNull();
    for (const name of ["timetable.optimizeRooms", "timetable.exportIcs", "timetable.exportPdf", "timetable.print"]) {
      expect(within(actions).queryByRole("button", { name })).toBeNull();
    }
  });

  it("offers next year's groups in the filter, and not this year's", async () => {
    const user = await showNextYear();
    await user.click(screen.getByRole("button", { name: /^timetable\.filterGroup:/ }));

    expect(await screen.findByRole("checkbox", { name: "5ma1" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "4.1" })).toBeNull();
  });

  it("draws the clash a class change this year creates on next year's grid", async () => {
    // Alva is in 4.2 this year, so the activation would put her in 5.2: the
    // two Monday lessons share nobody.
    planning.rosters = rostersWithAlvaIn("g-next-52");
    await showNextYear();
    expect(clashes("Slöjd")).toBe(false);
    expect(clashes("Matematik")).toBe(false);
    cleanup();

    // She changes to 4.1 in May; the gateway's projection now puts her in
    // 5.1, which has Slöjd while her maths group has Matematik.
    planning.rosters = rostersWithAlvaIn("g-next-51");
    await showNextYear();
    expect(clashes("Slöjd")).toBe(true);
    expect(clashes("Matematik")).toBe(true);
  });

  it("draws no clash at all without the projection: next year's 5.1 has nobody yet", async () => {
    planning.rosters = null;
    await showNextYear();

    expect(clashes("Slöjd")).toBe(false);
    expect(clashes("Matematik")).toBe(false);
  });

  it("says the class lists are projected, and only for next year", async () => {
    planning.rosters = rostersWithAlvaIn("g-next-51");
    render(<TimetablePage />);
    expect(screen.queryByText(/planningYear\.bannerTitle/)).toBeNull();
    cleanup();

    await showNextYear();
    expect(screen.getByText("planningYear.bannerTitle(2027/28)")).toBeInTheDocument();
  });

  it("drops the group filter picked on this year's grid", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "planningYear.optionNext(2027/28)" }));

    // Both of next year's lessons, not the nothing a filter on this year's
    // 4.1 would leave.
    expect(card("Slöjd")).toBeDefined();
    expect(card("Matematik")).toBeDefined();
  });

  it("adds a lesson to next year, among next year's groups only", async () => {
    const user = await showNextYear();
    await user.click(screen.getByRole("button", { name: "timetable.addLesson" }));
    await user.click(await screen.findByRole("combobox", { name: "timetable.addGroup" }));

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "5.1",
      "5.2",
      "5ma1",
    ]);
  });

  it("offers no choice while there is no next year to plan", () => {
    planning.successor = null;
    render(<TimetablePage />);

    expect(screen.queryByRole("group", { name: "planningYear.label" })).toBeNull();
  });

  /*
   * Next year tioårig while this year is not (SFS 2025:729). A rast is
   * school-wide and stated in NIOARIG (grade-numbering.ts), so a class's span
   * is read through the numbering of the year ON SCREEN — the one thing the
   * two years here do not share. And the spans are built from that year's
   * groups only, as the gateway builds them (room-eligibility.ts
   * gradeSpanOf): a pupil not yet moved has this year's class as home, and
   * that class is no årskurs of next year's.
   */
  describe("when next year is tioårig", () => {
    const TIOARIG_NEXT = {
      ...NEXT,
      name: "2028/29",
      startDate: "2028-08-14",
      endDate: "2029-06-08",
      gradeNumbering: "TIOARIG" as const,
    };
    /** Next year's 7.1: a new cohort, the NIOARIG 6. This year's 7.1 is the NIOARIG 7. */
    const NEXT_71 = { id: "g-next-71", academicYearId: "y-2", name: "7.1", kind: "CLASS", gradeLevel: 7 };

    beforeEach(() => {
      planning.successor = TIOARIG_NEXT;
      state.groups = [...GROUPS, NEXT_71];
    });

    async function showTioarigYear() {
      const user = userEvent.setup();
      render(<TimetablePage />);
      await user.click(screen.getByRole("button", { name: "planningYear.optionNext(2028/29)" }));
    }

    it("draws the 4–6 rast for next year's 7.1, the NIOARIG 6, and still not for this year's", async () => {
      await showTioarigYear();
      await filterTo("7.1");
      expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(5);

      cleanup();
      // This year's 7.1, a nine-year 7, whatever next year is numbered.
      render(<TimetablePage />);
      await filterTo("7.1");
      expect(screen.queryByText("Förmiddagsrast")).toBeNull();
    });

    it("reads next year's 7.1 as the 7 it is when next year is numbered NIOARIG", async () => {
      planning.successor = { ...TIOARIG_NEXT, gradeNumbering: "NIOARIG" };
      await showTioarigYear();
      await filterTo("7.1");
      expect(screen.queryByText("Förmiddagsrast")).toBeNull();
    });

    it("lends 5ma1 no årskurs from this year's classes while the projection is on its way", async () => {
      // Gus sits in this year's 7.1 and in next year's 5ma1. Read with this
      // year's groups, his 7 would come out of the tioårig translation as 6
      // and draw the 4–6 rast for a group next year has placed nobody in.
      state.people = [...PEOPLE, pupil("p-gus", "Gus", "g-71")];
      state.memberships = [
        ...MEMBERSHIPS,
        { studentId: "p-alva", studentGroupId: "g-next-5ma" },
        { studentId: "p-gus", studentGroupId: "g-next-5ma" },
      ];
      planning.rosters = null;
      await showTioarigYear();
      await filterTo("5ma1");
      expect(screen.queryByText("Förmiddagsrast")).toBeNull();

      cleanup();
      // The overlay arrives with Alva in next year's 5.1, the NIOARIG 4; Gus,
      // not moved, still lends nothing.
      planning.rosters = rostersWithAlvaIn("g-next-51");
      await showTioarigYear();
      await filterTo("5ma1");
      expect(screen.getAllByText("Förmiddagsrast")).toHaveLength(5);
    });
  });
});

describe("the state ladder", () => {
  it("waits for the years rather than saying there is no grundschema", () => {
    // With no year the lessons are never asked for, so they read as loaded
    // and empty; the empty state's "generate one" would be a guess.
    state.yearsLoading = true;
    state.lessons = [];
    const { container } = render(<TimetablePage />);

    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText("timetable.emptyTitle")).toBeNull();
  });

  it("offers the generate page when the year has no grundschema", () => {
    state.lessons = [];
    render(<TimetablePage />);

    expect(screen.getByRole("heading", { level: 2, name: "timetable.emptyTitle" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "timetable.emptyAction" }).getAttribute("href")).toBe(
      "/admin/generate",
    );
  });

  /** The panel and the button read the run through the query client, which the app provides. */
  const withClient = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TimetablePage />
      </QueryClientProvider>,
    );

  it("offers a first timetable from the empty board and from the toolbar, which opens the panel under it", async () => {
    state.lessons = [];
    const user = userEvent.setup();
    withClient();

    expect(screen.queryByRole("region", { name: "firstSchedule.title" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "timetable.emptyFirstSchedule" }));
    const panel = await screen.findByRole("region", { name: "firstSchedule.title" });
    expect(await within(panel).findByRole("button", { name: "firstSchedule.start" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "firstSchedule.button" }));
    expect(screen.queryByRole("region", { name: "firstSchedule.title" })).toBeNull();
    expect(firstSchedule.read).toHaveBeenCalledWith(expect.stringContaining("academicYearId=y-1"));
  });

  it("opens the panel for ?first=1, which is Generera's time-out card, and takes the parameter out of the address", async () => {
    window.history.replaceState({}, "", "/sv/admin/timetable?first=1&color=room");
    withClient();

    expect(await screen.findByRole("region", { name: "firstSchedule.title" })).toBeInTheDocument();
    expect(window.location.search).not.toContain("first=");
    expect(window.location.search).toContain("color=room");
  });

  it("shows the class's week, and brings the board into view, from the panel's list of what was not laid", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      firstSchedule.read.mockResolvedValue({
        run: {
          id: "run-1",
          academicYearId: "y-1",
          status: "SUCCEEDED",
          attempt: 1,
          total: 10,
          laid: 9,
          placed: 9,
          moved: 0,
          leftover: [{ postId: "p", studentGroupId: "g-42", subjectId: "s-x", reason: "TIME", count: 1 }],
          startedBy: null,
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          undoneAt: null,
          versionId: "v-1",
          canContinue: false,
          canUndo: false,
          changed: null,
          publishedSince: null,
        },
      });
      window.history.replaceState({}, "", "/sv/admin/timetable?first=1");
      const user = userEvent.setup();
      withClient();

      const panel = await screen.findByRole("region", { name: "firstSchedule.title" }, { timeout: 10_000 });
      await user.click(await within(panel).findByRole("button", { name: "firstSchedule.showGroup(4.2)" }, { timeout: 10_000 }));
      expect(scrolled).toHaveBeenCalledWith({ block: "start" });
      // What came into view is the board, not the panel.
      const shown = scrolled.mock.contexts.at(-1) as Element;
      expect(shown.contains(panel)).toBe(false);
      expect(shown.querySelector("[data-lesson-id], [data-testid]")).not.toBeNull();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("opens Att lägga on the row's brick, with its form, from the panel's list of what was not laid (G1), and shows the whole year again once it has been closed or opened by its own button", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    const brick = { partKey: "0123456789abcdef", lessonId: null, coTeacherId: null, teacherId: "t-1", minutes: 60, recurrence: "ALL_WEEKS", startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null };
    try {
      blockApi.tray.mockResolvedValue({
        academicYearId: "y-1",
        bricks: [
          { ...brick, postId: "p-1", nth: 1, studentGroupId: "g-51", subjectId: "s-sl" },
          { ...brick, postId: "p-2", nth: 1, studentGroupId: "g-42", subjectId: "s-sl" },
        ],
        tally: { lessons: 10, laid: 8, placedByRow: 0, left: 2 },
        groups: [
          { studentGroupId: "g-51", left: 1 },
          { studentGroupId: "g-42", left: 1 },
        ],
      });
      firstSchedule.read.mockResolvedValue({
        run: {
          id: "run-1",
          academicYearId: "y-1",
          status: "SUCCEEDED",
          attempt: 1,
          total: 10,
          laid: 9,
          placed: 9,
          moved: 0,
          leftover: [{ postId: "p-2", studentGroupId: "g-42", subjectId: "s-sl", reason: "NO_FREE_START", count: 1 }],
          startedBy: null,
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          undoneAt: null,
          versionId: "v-1",
          canContinue: false,
          canUndo: false,
          changed: null,
          publishedSince: null,
        },
      });
      window.history.replaceState({}, "", "/sv/admin/timetable?first=1");
      const user = userEvent.setup();
      withClient();

      const panel = await screen.findByRole("region", { name: "firstSchedule.title" }, { timeout: 10_000 });
      await user.click(await within(panel).findByRole("button", { name: /firstSchedule\.next\.openBrickFor/ }, { timeout: 10_000 }));
      const tray = await screen.findByRole("region", { name: "boardTray.title" }, { timeout: 10_000 });
      const open = await within(tray).findByRole("button", { expanded: true }, { timeout: 10_000 });
      expect(open.getAttribute("aria-label")).toContain("4.2");
      await waitFor(() => expect(open).toHaveFocus());
      expect(within(tray).queryByText("boardTray.brick(Slöjd|5.1)")).toBeNull();

      await user.click(within(tray).getByRole("button", { name: "boardTray.close" }));
      await user.click(screen.getByRole("button", { name: /boardTray\.button/ }));
      const again = await screen.findByRole("region", { name: "boardTray.title" });
      expect(await within(again).findByText("boardTray.brick(Slöjd|5.1)")).toBeInTheDocument();
      expect(within(again).queryByRole("button", { expanded: true })).toBeNull();

      // Asked for once more, and this time closed by the button in the toolbar.
      await user.click(within(panel).getByRole("button", { name: /firstSchedule\.next\.openBrickFor/ }));
      await waitFor(() => expect(within(screen.getByRole("region", { name: "boardTray.title" })).getByRole("button", { expanded: true })).toBeInTheDocument());
      await user.click(screen.getByRole("button", { name: /boardTray\.button/ }));
      expect(screen.queryByRole("region", { name: "boardTray.title" })).toBeNull();
      await user.click(screen.getByRole("button", { name: /boardTray\.button/ }));
      const third = await screen.findByRole("region", { name: "boardTray.title" });
      expect(await within(third).findByText("boardTray.brick(Slöjd|5.1)")).toBeInTheDocument();
      expect(within(third).queryByRole("button", { expanded: true })).toBeNull();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("says the board could not be read when the first read fails", () => {
    state.lessons = undefined;
    state.lessonsFailed = true;
    render(<TimetablePage />);

    expect(screen.getByRole("heading", { level: 2, name: "timetable.loadFailed" })).toBeTruthy();
    expect(screen.getByText("timetable.loadFailedHint")).toBeTruthy();
    expect(screen.queryByText("timetable.emptyTitle")).toBeNull();
  });

  it("keeps a board it has read when a refetch fails, and says so above it", () => {
    // A realtime peer invalidates the lessons on every edit; a background
    // read that fails must not unmount the board someone is dragging on.
    const { rerender } = render(<TimetablePage />);
    expect(subjectsOnScreen().length).toBeGreaterThan(0);
    const before = subjectsOnScreen();

    state.lessonsFailed = true;
    rerender(<TimetablePage />);

    expect(subjectsOnScreen()).toEqual(before);
    const notice = screen.getByRole("alert");
    expect(within(notice).getByText("timetable.loadFailed")).toBeTruthy();
    expect(within(notice).getByText("common.refetchFailedHint")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: "timetable.loadFailed" })).toBeNull();
  });
});

/*
 * Förlägg i veckan and what Generera wrote from it (A3): the empty state leads to the week as well as to Generera, a lesson
 * written from a förläggning says so in its text, and it is refused during the drag instead of after the drop (409 LESSON_IS_PLACED).
 * The sentences are the catalogue's; what is held here is which one is said, where, and that nothing is written.
 */
describe("the week of förläggningar, from the grundschema (A3)", () => {
  const card = (subject: string) => screen.queryAllByRole("button").find((el) => el.textContent?.includes(subject));
  const placedSlojd = { ...lesson("l-slojd", "s-sl", "g-51", "11:00"), fromPlacement: true };

  beforeEach(() => {
    toasts.error.mockClear();
  });

  describe("the empty state", () => {
    it("offers the week beside Generera, with the läsår's default address, as a write of Planering's", () => {
      state.lessons = [];
      render(<TimetablePage />);

      const generate = screen.getByRole("link", { name: "timetable.emptyAction" });
      const byHand = screen.getByRole("link", { name: "timetable.emptyAction2" });
      expect(generate).toHaveAttribute("href", "/admin/generate");
      expect(byHand).toHaveAttribute("href", "/admin/placements");
      expect(byHand).toHaveAttribute("data-writes", "PLANERING");
      // Generera is for every administrator who reads the page: its link has no mark.
      expect(generate).not.toHaveAttribute("data-writes");
    });

    it("names the läsår in the link when it is not the active one, as Generera's link does", async () => {
      planning.successor = {
        id: "y-2",
        name: "2027/28",
        isActive: false,
        predecessorId: "y-1",
        startDate: "2027-08-16",
        endDate: "2028-06-09",
      };
      state.lessons = [];
      state.nextLessons = [];
      const user = userEvent.setup();
      render(<TimetablePage />);
      await user.click(screen.getByRole("button", { name: "planningYear.optionNext(2027/28)" }));

      expect(screen.getByRole("link", { name: "timetable.emptyAction2" })).toHaveAttribute("href", "/admin/placements?year=y-2");
      expect(screen.getByRole("link", { name: "timetable.emptyAction" })).toHaveAttribute("href", "/admin/generate?year=y-2");
    });

    it("is not drawn for a grundschema that has lessons", () => {
      render(<TimetablePage />);
      expect(screen.queryByRole("link", { name: "timetable.emptyAction2" })).toBeNull();
    });
  });

  describe("the mark", () => {
    it("says on the card of a lesson written from a förläggning that it is one, and on no other", () => {
      state.lessons = [placedSlojd, lesson("l-ma1", "s-ma", "g-ma1", "08:00")];
      render(<TimetablePage />);

      expect(card("Slöjd")!.textContent).toContain("timetable.placedMark");
      expect(card("Matematik")!.textContent).not.toContain("timetable.placedMark");
    });

    it("reads a lesson from a gateway that does not send the column as one that is not placed", () => {
      render(<TimetablePage />);
      for (const subject of ["Matematik", "Slöjd", "Idrott"]) expect(card(subject)!.textContent).not.toContain("timetable.placedMark");
    });
  });

  describe("moving one", () => {
    it("is refused at the drop with the sentence about where it is changed, and nothing is written", () => {
      state.lessons = [placedSlojd];
      render(<TimetablePage />);

      dragToTuesday("Slöjd");

      expect(toasts.error).toHaveBeenCalledTimes(1);
      expect(toasts.error).toHaveBeenCalledWith("timetable.lessonIsPlaced");
      expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    });

    it("is refused for a lesson that is also locked, as it is written from the förläggning and locked", () => {
      state.lessons = [{ ...placedSlojd, isLocked: true }];
      render(<TimetablePage />);

      dragToTuesday("Slöjd");

      expect(toasts.error).toHaveBeenCalledWith("timetable.lessonIsPlaced");
      expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    });

    it("lets a parked one go back to its own slot, as the server does, and refuses any other from the tray", () => {
      const parkedPlaced = () => [{ ...placedSlojd, isParked: true }];
      // Slöjd is remembered on Monday 11:00–12:00; the pointer lets go over that hour (11:00 is y 198 at 1.1 px a minute from 08:00).
      state.lessons = parkedPlaced();
      const { unmount } = render(<TimetablePage />);
      const handle = () => screen.getByRole("button", { name: "timetable.dragToPlace(Slöjd · 5.1 · K. Ek)" });
      fireEvent.pointerDown(handle(), { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 199 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 199 });
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-slojd", isParked: false, dayOfWeek: 1, startTime: "11:00" }));
      expect(toasts.error).not.toHaveBeenCalledWith("timetable.lessonIsPlaced");
      unmount();

      // Any other place is a move, and a move is refused with the sentence.
      noMutation.mutateAsync.mockClear();
      state.lessons = parkedPlaced();
      render(<TimetablePage />);
      fireEvent.pointerDown(handle(), { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 199 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 199 });
      expect(noMutation.mutateAsync).not.toHaveBeenCalled();
      expect(toasts.error).toHaveBeenCalledWith("timetable.lessonIsPlaced");
    });

    it("moves the other lessons as before, beside it", () => {
      state.lessons = [placedSlojd, lesson("l-ma1", "s-ma", "g-ma1", "08:00")];
      render(<TimetablePage />);

      dragToTuesday("Matematik");

      expect(toasts.error).not.toHaveBeenCalledWith("timetable.lessonIsPlaced");
    });
  });
});

describe("the Lektionstid panel", () => {
  afterEach(() => {
    try {
      sessionStorage.clear();
    } catch {}
  });

  it("is fetched on the first press, shows the year's lines, and closes again", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const button = screen.getByRole("button", { name: "timetable.lessonTime.button" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "timetable.lessonTime.region" })).toBeNull();

    await user.click(button);
    const panel = await screen.findByRole("region", { name: "timetable.lessonTime.region" });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAttribute("aria-controls", panel.id);
    // No posts in this fixture: every subject with lessons is a line without
    // one, and none of them matches.
    expect(panel.textContent).toContain("timetable.lessonTime.summary(0|");
    expect(panel.textContent).toContain("timetable.lessonTime.unplanned(Slöjd|60)");

    await user.click(button);
    expect(screen.queryByRole("region", { name: "timetable.lessonTime.region" })).toBeNull();
  });

  it("is open again after a reload in the same tab", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<TimetablePage />);
    await user.click(screen.getByRole("button", { name: "timetable.lessonTime.button" }));
    await screen.findByRole("region", { name: "timetable.lessonTime.region" });
    unmount();

    render(<TimetablePage />);
    expect(await screen.findByRole("region", { name: "timetable.lessonTime.region" })).toBeDefined();
  });

  it("links to the groups in view on Täckning", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await filterTo("5.1");
    await user.click(screen.getByRole("button", { name: "timetable.lessonTime.button" }));
    const panel = await screen.findByRole("region", { name: "timetable.lessonTime.region" });
    expect(panel.querySelector("a")?.getAttribute("href")).toBe(
      "/admin/timplan/tackning?year=y-1&layer=scheduled&group=g-51",
    );
    // One group in view: every one of its lines, Slöjd and Musik.
    expect(panel.textContent).toContain("timetable.lessonTime.unplanned(Musik|60)");
  });
});

// ---------------------------------------------------------------------------
// Block i schemat: a parallel block on the grid
// ---------------------------------------------------------------------------

describe("a parallel block (Block i schemat)", () => {
  // Språkval åk 4, say: Slöjd för 4ma1 (Karin) and Musik för 4ma2 (Nils), one
  // card on Monday at 13:00. The two groups share no pupil.
  const BLOCK_LESSONS = [
    lesson("l-sv1", "s-sl", "g-ma1", "13:00"),
    lesson("l-sv2", "s-mu", "g-ma2", "13:00", { teacherId: "t-2" }),
  ];

  beforeEach(() => {
    state.lessons = [...LESSONS, ...BLOCK_LESSONS];
    state.requirements = [
      { id: "r-sv1", studentGroupId: "g-ma1", subjectId: "s-sl", blockId: "b-sv" },
      { id: "r-sv2", studentGroupId: "g-ma2", subjectId: "s-mu", blockId: "b-sv" },
    ];
    blockApi.patch.mockReset();
    blockNames.read.mockClear();
    toasts.warning.mockClear();
    toasts.success.mockClear();
    toasts.error.mockClear();
  });

  const card = () => screen.findByRole("button", { name: /Språkval åk 4/ });
  // 4ma1 holds pupils of 4.1 and 4.2, so a move of the card reaches both
  // classes and is asked first, as a shared lesson's drag is.
  const confirmClasses = async () =>
    userEvent.setup().click(await screen.findByRole("button", { name: "timetable.sharedMoveConfirm" }));
  /** Karin teaches 7.1 on Tuesday 13:00: the card's Slöjd cannot go there, its Musik can. */
  const karinOnTuesday = () => {
    state.lessons = [...LESSONS, ...BLOCK_LESSONS, { ...lesson("l-tue", "s-ma", "g-71", "13:00"), dayOfWeek: 2 }];
  };
  /** A period of two weeks in autumn, and the card dragged a little to the right in it. */
  const dragInPeriod = async () => {
    showPage();
    const named = await card();
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: "2026-08-17" } });
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: "2026-08-24" } });
    splitSave.saveFrom.mockClear();
    blockApi.post.mockReset();
    fireEvent.pointerDown(named, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });
  };
  const splitAnswer = (over: Record<string, unknown> = {}) => ({
    lessons: [{ id: "l-sv1-part" }, { id: "l-sv2-part" }],
    propagatedLessons: 4,
    removedCalendarLessons: 0,
    removedWithDayWork: 0,
    warnings: [],
    lockedLessonIds: ["l-sv1", "l-sv2"],
    lockedByMove: true,
    undo: { blockId: "b-sv", marker: "as-answered" },
    ...over,
  });

  it("cuts and moves a block's card in the period, asked about the classes first, says so with the lock, and takes it back and does it again with the answer's own undo", async () => {
    blockApi.patch.mockResolvedValue({});
    await dragInPeriod();
    blockApi.post.mockResolvedValueOnce(splitAnswer());
    await confirmClasses();
    // Said with the Monday it starts and the Friday it ends, and the lock the move put on the block with the button that takes it off.
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("timetable.blocks.savedPeriod(Språkval åk 4|17 aug.|28 aug.)", expect.objectContaining({ description: "timetable.blocks.lockedByMoveNote(2)" })));
    expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/block-card/split", expect.objectContaining({ lessonIds: ["l-sv1", "l-sv2"], from: "2026-08-17", to: "2026-08-24", dayOfWeek: expect.any(Number), startTime: expect.any(String), endTime: expect.any(String) }));
    expect(splitSave.saveFrom).not.toHaveBeenCalled();
    expect(blockApi.patch).not.toHaveBeenCalled();

    blockApi.post.mockResolvedValueOnce({});
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "timetable.undo" }));
    await waitFor(() => expect(blockApi.post).toHaveBeenLastCalledWith("/api/v1/master-lessons/block-card/merge", { blockId: "b-sv", marker: "as-answered" }));
    blockApi.post.mockResolvedValueOnce(splitAnswer({ undo: { marker: "second" } }));
    await user.click(await screen.findByRole("button", { name: "timetable.redo" }));
    await waitFor(() => expect(blockApi.post).toHaveBeenCalledTimes(3));
    expect(blockApi.post.mock.calls[2]![0]).toBe("/api/v1/master-lessons/block-card/split");
  });

  it.each(["BLOCK_CARD_STALE", "BLOCK_SPLIT_CHANGED", "MERGE_NOT_THE_SAME", "SPLIT_NOTHING_FROM", "MASTER_LESSON_REFUSED"])("drops the step when the gateway's no to taking it back is final (%s): the card or a part of it has changed since", async (code) => {
    await dragInPeriod();
    blockApi.post.mockResolvedValueOnce(splitAnswer({ lockedByMove: undefined, lockedLessonIds: [] }));
    await confirmClasses();
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    blockApi.post.mockRejectedValueOnce(new ApiError(409, "Det går inte.", code));
    await userEvent.setup().click(screen.getByRole("button", { name: "timetable.undo" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "timetable.undo" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "timetable.redo" })).toBeDisabled();
  });

  it("keeps the step when taking it back was only not done in time, to be tried again", async () => {
    await dragInPeriod();
    blockApi.post.mockResolvedValueOnce(splitAnswer({ lockedByMove: undefined, lockedLessonIds: [] }));
    await confirmClasses();
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    blockApi.post.mockRejectedValueOnce(new ApiError(409, "Ändringen hann inte.", "BLOCK_SPLIT_TIMED_OUT", { seconds: 15 }));
    await userEvent.setup().click(screen.getByRole("button", { name: "timetable.undo" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "timetable.undo" })).toBeEnabled());
  });

  it("reads the bricks again after the card's cut, which changes how much of each post is laid", async () => {
    const asked = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    try {
      await dragInPeriod();
      blockApi.post.mockResolvedValueOnce(splitAnswer());
      await confirmClasses();
      await waitFor(() => expect(asked).toHaveBeenCalledWith({ queryKey: ["boardTray"] }));
    } finally {
      asked.mockRestore();
    }
  });

  it("judges a card dragged in a period on the screen as its lessons together, and asks the gateway nothing where one of them cannot stand", async () => {
    karinOnTuesday();
    showPage();
    await card();
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: "2026-08-17" } });
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: "2026-08-24" } });
    blockApi.post.mockReset();

    dragToTuesday("Språkval åk 4");

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.blocks.refusedSlot(Språkval åk 4)"));
    expect(blockApi.post).not.toHaveBeenCalled();
  });

  it("says the gateway's refusal of the card's move in the period, and keeps no step to take back", async () => {
    await dragInPeriod();
    blockApi.post.mockRejectedValueOnce(new ApiError(409, "Karin undervisar 7.1 då.", "MASTER_LESSON_REFUSED"));
    await confirmClasses();
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(toasts.success).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "timetable.undo" })).toBeDisabled();
  });

  it("does not cut a block's lesson that is on no card in a period either, and says why (SPLIT_BLOCK)", async () => {
    // Slöjd stands alone and Musik has no lesson placed: there is no card, and the block's other post still makes the cut a refusal.
    state.lessons = [...LESSONS, BLOCK_LESSONS[0]!];
    showPage();
    const alone = () => document.querySelector('[data-lesson-id="l-sv1"]') as HTMLElement;
    await waitFor(() => expect(alone()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: "2026-08-17" } });
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: "2026-08-24" } });
    splitSave.saveFrom.mockClear();
    await waitFor(() => expect(blockNames.read).toHaveBeenCalled());
    fireEvent.pointerDown(alone(), { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });
    // 4ma1 holds pupils of two classes, so the move is asked about first, as a card's is.
    await confirmClasses();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.editFromBlock(Språkval åk 4)"));
    expect(splitSave.saveFrom).not.toHaveBeenCalled();
  });

  it("does not move a block's lesson drawn on its own either, in a period", async () => {
    showPage();
    await card();
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewResources" }));
    await user.click(await screen.findByRole("combobox", { name: "timetable.viewPerLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewByTeacher" }));
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: "2026-08-17" } });
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: "2026-08-24" } });
    splitSave.saveFrom.mockClear();
    // Nils's lane holds his half of the block, as a lesson of its own.
    const own = document.querySelector('[data-lesson-id="l-sv2"]') as HTMLElement;
    expect(own).not.toBeNull();
    fireEvent.pointerDown(own, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.periodNoBlock"));
    expect(blockApi.patch).not.toHaveBeenCalled();
    expect(blockApi.post).not.toHaveBeenCalled();
    expect(splitSave.saveFrom).not.toHaveBeenCalled();
  });

  // The block module reads its names through react-query, as the app does;
  // the page's own reads are the mocks above. `again` draws the page anew,
  // as a refetch after a write does.
  const showPage = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = () => (
      <QueryClientProvider client={client}>
        <TimetablePage />
      </QueryClientProvider>
    );
    const view = render(page());
    return { ...view, again: () => view.rerender(page()) };
  };
  const focusedId = () => document.activeElement?.getAttribute("data-lesson-id");

  it("says in words what a clashing member of the block clashes with, on the block's card, also when it is not the first member", async () => {
    // Nils (the block's Musik, its second lesson) is also teaching 5.1 at the same hour on Monday: the second member clashes, the first does not.
    state.lessons = [...LESSONS, ...BLOCK_LESSONS, lesson("l-nils", "s-ma", "g-51", "13:00", { teacherId: "t-2" })];
    showPage();
    const drawn = await card();
    await waitFor(() => expect(drawn.textContent).toMatch(/boardKeys\.clash: common\.codes\.MASTER_LESSON_REFUSED\(TEACHER/));
    expect(drawn).toHaveAttribute("title", expect.stringMatching(/boardKeys\.clash: common\.codes\.MASTER_LESSON_REFUSED\(TEACHER/));
  });

  it("says nothing of a clash on the card of a block that does not clash", async () => {
    showPage();
    const drawn = await card();
    expect(drawn.textContent).not.toContain("boardKeys.clash");
  });

  it("draws the block as one card naming the block and its members", async () => {
    showPage();

    const drawn = await card();
    expect(drawn.textContent).toContain("4ma1");
    expect(drawn.textContent).toContain("4ma2");
    // The two lessons are inside the card, not beside it: no card of its own
    // reads Musik for 4ma2 (5.1's Musik at 12:00 is another lesson).
    expect(
      screen.queryAllByRole("button").filter((el) => el.textContent?.includes("Musik") && el.textContent.includes("4ma2")),
    ).toEqual([]);
  });

  it("moves the card as one move, with the way back on the undo stack", async () => {
    blockApi.patch.mockResolvedValue({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, warnings: [] });
    showPage();
    await card();

    dragToTuesday("Språkval åk 4");
    // The classes by name, and the block's, before anything moves.
    expect(await screen.findByText("timetable.sharedCardTitle")).toBeInTheDocument();
    expect(screen.getByText("timetable.sharedCardBody(Språkval åk 4|4.1, 4.2)")).toBeInTheDocument();
    expect(blockApi.patch).not.toHaveBeenCalled();
    await confirmClasses();

    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith("/api/v1/master-lessons/block-card", {
        lessonIds: ["l-sv1", "l-sv2"],
        dayOfWeek: 2,
        startTime: "13:00",
        endTime: "14:00",
      }),
    );
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: /timetable\.undo/ }));
    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenLastCalledWith("/api/v1/master-lessons/block-card", {
        lessonIds: ["l-sv1", "l-sv2"],
        dayOfWeek: 1,
        startTime: "13:00",
        endTime: "14:00",
      }),
    );
  });

  it("takes the lock off the block when a card's move is undone, for exactly the lessons the move locked: the block the gateway locks whole is not left locked (Låset vid en flytt, E4)", async () => {
    const answer = (extra: Record<string, unknown> = {}) => ({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, warnings: [], ...extra });
    blockApi.patch.mockResolvedValue(answer({ lockedByMove: true, lockedLessonIds: ["l-sv1", "l-sv2", "l-sv9"] }));
    showPage();
    await card();
    dragToTuesday("Språkval åk 4");
    await screen.findByText("timetable.sharedCardTitle");
    await confirmClasses();
    await waitFor(() => expect(blockApi.patch).toHaveBeenCalledTimes(1));

    // The way back moves the card where it stood (that move locks nothing: the block is locked), and then the block is unlocked, by the lessons the first move locked.
    blockApi.patch.mockClear();
    blockApi.patch.mockResolvedValueOnce(answer({ lockedLessonIds: [] })).mockResolvedValueOnce({ blockId: "b-sv", isLocked: false, lessonIds: ["l-sv1", "l-sv2", "l-sv9"], parked: 0 });
    await userEvent.setup().click(screen.getByRole("button", { name: /timetable\.undo/ }));
    await waitFor(() => expect(blockApi.patch).toHaveBeenCalledTimes(2));
    expect(blockApi.patch.mock.calls[0]![0]).toBe("/api/v1/master-lessons/block-card");
    expect(blockApi.patch.mock.calls[1]).toEqual(["/api/v1/master-lessons/block-lock", { blockId: "b-sv", isLocked: false, lessonIds: ["l-sv1", "l-sv2", "l-sv9"] }]);
  });

  it("asks nothing of the block's lock when an undone card's move locked nothing", async () => {
    blockApi.patch.mockResolvedValue({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, warnings: [], lockedLessonIds: [] });
    showPage();
    await card();
    dragToTuesday("Språkval åk 4");
    await screen.findByText("timetable.sharedCardTitle");
    await confirmClasses();
    await waitFor(() => expect(blockApi.patch).toHaveBeenCalledTimes(1));
    await userEvent.setup().click(screen.getByRole("button", { name: /timetable\.undo/ }));
    await waitFor(() => expect(blockApi.patch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(blockApi.patch.mock.calls.map((call) => call[0])).toEqual(["/api/v1/master-lessons/block-card", "/api/v1/master-lessons/block-card"]);
  });

  it("says a card's move that locked the block, and the button takes exactly those lessons' lock off, as the block (Låset vid en flytt, E4)", async () => {
    toasts.success.mockClear();
    blockApi.patch.mockResolvedValue({
      lessons: [],
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [],
      lockedByMove: true,
      lockedLessonIds: ["l-sv1", "l-sv2", "l-sv9"],
    });
    showPage();
    await card();
    dragToTuesday("Språkval åk 4");
    await screen.findByText("timetable.sharedCardTitle");
    await confirmClasses();

    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    const [, options] = toasts.success.mock.calls[0]!;
    expect(options.description).toBe("timetable.blocks.lockedByMoveNote(3)");
    expect(options.action.label).toBe("timetable.blocks.lockedByMoveUnlock");
    blockApi.patch.mockClear();
    blockApi.patch.mockResolvedValue({ blockId: "b-sv", isLocked: false, lessonIds: ["l-sv1", "l-sv2", "l-sv9"], parked: 0 });
    options.action.onClick();
    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith("/api/v1/master-lessons/block-lock", { blockId: "b-sv", isLocked: false, lessonIds: ["l-sv1", "l-sv2", "l-sv9"] }),
    );
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("timetable.blocks.lockedByMoveUnlocked(3)"));
  });

  it("asks before one member is moved out of its block, and moves only it when told", async () => {
    noMutation.mutateAsync.mockResolvedValueOnce({
      id: "l-sv2",
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [{ code: "BLOCK_SPLIT", params: { block: "Språkval åk 4" } }],
    });
    showPage();
    await card();
    // Nils's week: of the block only his Musik is on screen.
    await filterToTeacher("Nils Berg");

    dragToTuesday("Musik");

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("timetable.blocks.splitTitle(Språkval åk 4)");
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    // Läsbehörighet: both answers are a move, the master lessons' write.
    for (const name of ["timetable.blocks.moveOne", "timetable.blocks.moveBlock"]) {
      expect(within(dialog).getByRole("button", { name })).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    }
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "timetable.blocks.moveOne" }));

    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ id: "l-sv2", dayOfWeek: 2, startTime: "13:00", endTime: "14:00" }),
      ),
    );
    // The save said the block is split, with the way back beside it.
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    const [, options] = toasts.warning.mock.calls.at(-1)! as [string, { action: { label: string; onClick: () => void } }];
    expect(options.action.label).toBe("timetable.blocks.moveBack");
    options.action.onClick();
    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "l-sv2", dayOfWeek: 1, startTime: "13:00", endTime: "14:00" }),
      ),
    );
  });

  it("moves the whole block instead when asked to from the same question", async () => {
    blockApi.patch.mockResolvedValue({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, warnings: [] });
    showPage();
    await card();
    await filterToTeacher("Nils Berg");

    dragToTuesday("Musik");
    const dialog = await screen.findByRole("dialog");
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "timetable.blocks.moveBlock" }));
    await confirmClasses();

    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith(
        "/api/v1/master-lessons/block-card",
        expect.objectContaining({ lessonIds: ["l-sv1", "l-sv2"], dayOfWeek: 2 }),
      ),
    );
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("opens the block's own dialog from the card, and locks the whole block from it", async () => {
    blockApi.patch.mockResolvedValue({ blockId: "b-sv", isLocked: true, lessonIds: ["l-sv1", "l-sv2"] });
    const user = userEvent.setup();
    showPage();

    await user.click(await card());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: /timetable\.blocks\.editMemberNamed\(Slöjd/ })).toBeTruthy();
    // Läsbehörighet: the editor a member opens and the lock are the master lessons' writes.
    expect(within(dialog).getByRole("button", { name: /timetable\.blocks\.editMemberNamed\(Slöjd/ })).toHaveAttribute(
      "data-writes",
      "SCHEMALAGGNING DRIFT",
    );
    expect(within(dialog).getByRole("button", { name: "timetable.blocks.lock" })).toHaveAttribute(
      "data-writes",
      "SCHEMALAGGNING DRIFT",
    );
    await user.click(within(dialog).getByRole("button", { name: "timetable.blocks.lock" }));

    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith("/api/v1/master-lessons/block-lock", { blockId: "b-sv", isLocked: true }),
    );
    expect(toasts.success).toHaveBeenCalledWith("timetable.blocks.locked(Språkval åk 4|2)");
  });

  it("answers L, P and Delete on the block's card by opening its dialog, and says that and not what the key does to a lesson", async () => {
    const user = userEvent.setup();
    showPage();
    const drawn = await card();
    await boardKeysCame();
    const line = () => document.querySelector("[data-board-status]")!.textContent;
    for (const key of ["l", "p", "Delete"]) {
      fireEvent.keyDown(drawn, { key });
      // The block by its name: "Språkval åk 4", and not by the first of the classes it is for ("… 4ma1").
      expect(line(), `after ${key}`).toBe("boardKeys.blockDialog(Språkval åk 4)");
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("button", { name: "timetable.blocks.lock" })).toBeTruthy();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    // Nothing was locked, parked or removed by a key that only opened a dialog.
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    expect(blockApi.patch).not.toHaveBeenCalled();
  });

  it("calls a block's card by the block when it is taken up", async () => {
    showPage();
    const drawn = await card();
    await boardKeysCame();
    fireEvent.keyDown(drawn, { key: " " });
    expect(document.querySelector("[data-board-status]")!.textContent).toBe("boardKeys.pickedUp(Språkval åk 4|days.1|13:00|14:00)");
  });

  it("says with the lock that the block's lessons on the tray were not locked", async () => {
    blockApi.patch.mockResolvedValue({ blockId: "b-sv", isLocked: true, lessonIds: ["l-sv1", "l-sv2"], parked: 1 });
    const user = userEvent.setup();
    showPage();

    await user.click(await card());
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "timetable.blocks.lock" }));

    await waitFor(() =>
      expect(toasts.warning).toHaveBeenCalledWith(
        "timetable.blocks.locked(Språkval åk 4|2)",
        expect.objectContaining({ description: "timetable.blocks.lockedParked(1)" }),
      ),
    );
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("moves the card with the keyboard as a drag does", async () => {
    blockApi.patch.mockResolvedValue({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, warnings: [] });
    showPage();

    // The keyboard of the board (board-keys.tsx): Space takes the card up, an arrow moves the marker, Enter puts it down.
    const drawn = await card();
    await boardKeysCame();
    fireEvent.keyDown(drawn, { key: " " });
    fireEvent.keyDown(drawn, { key: "ArrowRight" });
    fireEvent.keyDown(drawn, { key: "Enter" });
    await confirmClasses();

    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith(
        "/api/v1/master-lessons/block-card",
        expect.objectContaining({ lessonIds: ["l-sv1", "l-sv2"], dayOfWeek: 2, startTime: "13:00" }),
      ),
    );
  });

  it("moves the card from its dialog to a time the gateway says the whole block can stand at, with no drag (E3)", async () => {
    blockApi.patch.mockResolvedValue({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, warnings: [] });
    blockApi.post.mockResolvedValue({
      academicYearId: "y-1",
      subject: { lessonId: "l-sv1", className: "", subjectName: "Språkval", minutes: 60, lessonIds: ["l-sv1", "l-sv2"], isLocked: false, unplaced: false, current: null },
      stepMinutes: 15,
      options: [{ rank: 1, dayOfWeek: 3, startMinutes: 14 * 60, endMinutes: 15 * 60, lessons: [], roomChanged: false, costs: [], wishes: { met: 0, avoided: 0 }, score: 1 }],
      days: [],
      blockers: {},
    });
    const user = userEvent.setup();
    showPage();
    await user.click(await card());
    const dialog = await screen.findByRole("dialog");
    // Closed until opened, and nothing asked of the gateway before.
    expect(blockApi.post).not.toHaveBeenCalled();
    await user.click(within(dialog).getByText("boardPossible.dialog.title"));
    const option = await within(dialog).findByRole("button", { name: /boardPossible\.list\.option\(1\|/ });
    expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/possible-times", expect.objectContaining({ lessonId: expect.stringMatching(/^l-sv/) }), expect.anything());
    await user.click(option);

    await confirmClasses();
    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith(
        "/api/v1/master-lessons/block-card",
        expect.objectContaining({ lessonIds: ["l-sv1", "l-sv2"], dayOfWeek: 3, startTime: "14:00", endTime: "15:00" }),
      ),
    );
  });

  it("names the block under a member standing apart from it", async () => {
    // A second lesson each, at different hours: both stand apart.
    state.lessons = [
      ...LESSONS,
      ...BLOCK_LESSONS,
      lesson("l-sv3", "s-sl", "g-ma1", "14:00"),
      lesson("l-sv4", "s-mu", "g-ma2", "15:00", { teacherId: "t-2" }),
    ];
    showPage();
    await screen.findAllByRole("button", { name: /Språkval åk 4/ });

    expect(
      screen.queryAllByRole("button").filter((el) => el.textContent?.includes("timetable.blocks.apart(Språkval åk 4)")),
    ).toHaveLength(2);
  });

  it("offers no weeks to cut from in the dialog of a member standing apart, and names its block instead (SPLIT_BLOCK)", async () => {
    state.lessons = [...LESSONS, ...BLOCK_LESSONS, lesson("l-sv3", "s-sl", "g-ma1", "15:00")];
    const user = userEvent.setup();
    showPage();
    const apart = (await screen.findAllByRole("button", { name: /Språkval åk 4/ })).find((el) => el.textContent?.includes("timetable.blocks.apart(Språkval åk 4)"))!;
    await user.click(apart);

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("timetable.editFromBlock(Språkval åk 4)")).toBeInTheDocument();
    expect(within(dialog).queryByRole("combobox", { name: "timetable.editFrom" })).toBeNull();
  });

  it("selects a card's lessons with it: counted as lessons, locked as a whole block, deleted as the card", async () => {
    // Slöjd's second lesson stands apart at 15:00: the block's, not the card's.
    state.lessons = [...LESSONS, ...BLOCK_LESSONS, lesson("l-sv3", "s-sl", "g-ma1", "15:00")];
    const user = userEvent.setup();
    showPage();
    // The apart lesson names the block too; the card is the one with 4ma2.
    const drawn = (await screen.findAllByRole("button", { name: /Språkval åk 4/ })).find((el) =>
      el.textContent?.includes("4ma2"),
    )!;

    fireEvent.keyDown(drawn, { key: "Enter", shiftKey: true });
    expect(await screen.findByText("timetable.bulkSelected(2)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "timetable.bulkLock" }));
    // A lock on one card of a block is refused by the next generation: the dialog is given the whole block, and sends it.
    blockApi.post.mockResolvedValueOnce(bulkAnswer(["l-sv1", "l-sv2", "l-sv3"]));
    await user.click(await screen.findByRole("button", { name: "massEdit.applyAll(lock|3)" }));
    await waitFor(() => expect(bulkIds()).toEqual(["l-sv1", "l-sv2", "l-sv3"]));

    blockApi.post.mockClear();
    blockApi.post.mockResolvedValueOnce({ deleted: 2 });
    await user.click(screen.getByRole("button", { name: "timetable.bulkDelete" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "timetable.bulkDelete" }));
    await waitFor(() => expect(blockApi.post).toHaveBeenCalled());
    const [path, body] = blockApi.post.mock.calls[0]! as [string, { lessonIds: string[] }];
    expect(path).toBe("/api/v1/master-lessons/bulk/delete");
    expect([...body.lessonIds].sort()).toEqual(["l-sv1", "l-sv2"]);
  });

  it("drops the selection when the view changes, as a filter does", async () => {
    const user = userEvent.setup();
    showPage();

    fireEvent.keyDown(await card(), { key: "Enter", shiftKey: true });
    expect(await screen.findByText("timetable.bulkSelected(2)")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewResources" }));
    await user.click(await screen.findByRole("combobox", { name: "timetable.viewPerLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewByTeacher" }));

    await waitFor(() => expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull());
  });

  it("names every member on a card a filter shows two of, since the drag moves them all", async () => {
    state.lessons = [...LESSONS, ...BLOCK_LESSONS, lesson("l-sv5", "s-id", "g-71", "13:00", { teacherId: "t-3" })];
    state.requirements = [
      ...state.requirements,
      { id: "r-sv3", studentGroupId: "g-71", subjectId: "s-id", blockId: "b-sv" },
    ];
    showPage();
    await card();

    await filterTo("4ma1", "4ma2");

    expect((await card()).textContent).toContain("7.1");
  });

  it("asks of a card whose lessons reach one class each and two together", async () => {
    // 4ma2's Musik reaches 4.1 only, 4.2's own Slöjd 4.2 only.
    state.lessons = [
      ...LESSONS,
      lesson("l-sva", "s-mu", "g-ma2", "13:00", { teacherId: "t-2" }),
      lesson("l-svb", "s-sl", "g-42", "13:00"),
    ];
    state.requirements = [
      { id: "r-sva", studentGroupId: "g-ma2", subjectId: "s-mu", blockId: "b-sv" },
      { id: "r-svb", studentGroupId: "g-42", subjectId: "s-sl", blockId: "b-sv" },
    ];
    showPage();
    await card();

    dragToTuesday("Språkval åk 4");

    expect(await screen.findByText("timetable.sharedCardBody(Språkval åk 4|4.1, 4.2)")).toBeInTheDocument();
    expect(blockApi.patch).not.toHaveBeenCalled();
  });

  it("names the block under its lessons on the boards per teacher", async () => {
    const user = userEvent.setup();
    showPage();
    await card();

    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewResources" }));
    await user.click(await screen.findByRole("combobox", { name: "timetable.viewPerLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewByTeacher" }));

    // Karin's Slöjd and Nils's Musik, each on its own board, each named.
    await waitFor(() =>
      expect(screen.queryAllByRole("button").filter((el) => el.textContent?.includes("Språkval åk 4"))).toHaveLength(2),
    );
  });

  it("refuses a card dropped where one of its lessons clashes, and says why", async () => {
    karinOnTuesday();
    showPage();
    await card();

    dragToTuesday("Språkval åk 4");

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.blocks.refusedSlot(Språkval åk 4)"));
    expect(blockApi.patch).not.toHaveBeenCalled();
    expect(screen.queryByText("timetable.suggestTitle")).toBeNull();
  });

  it("checks the whole card before the question's move-the-block, though the one lesson fits", async () => {
    karinOnTuesday();
    showPage();
    await card();
    await filterToTeacher("Nils Berg");

    dragToTuesday("Musik");
    const dialog = await screen.findByRole("dialog");
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "timetable.blocks.moveBlock" }));

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.blocks.refusedSlot(Språkval åk 4)"));
    expect(blockApi.patch).not.toHaveBeenCalled();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("asks the classes question of one member moved alone, as of any lesson", async () => {
    showPage();
    await card();
    // 4ma1's Slöjd alone: its pupils are in 4.1 and 4.2.
    await filterTo("4ma1");

    dragToTuesday("Slöjd");
    await userEvent
      .setup()
      .click(within(await screen.findByRole("dialog")).getByRole("button", { name: "timetable.blocks.moveOne" }));
    expect(await screen.findByText("timetable.sharedMoveTitle")).toBeInTheDocument();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
    await confirmClasses();

    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-sv1", dayOfWeek: 2 })),
    );
  });

  it("says a card is not set aside on the tray, and sets nothing aside", async () => {
    showPage();
    const drawn = await card();

    fireEvent.pointerDown(drawn, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.blocks.refusedTray(Språkval åk 4)"));
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("offers the way back when a refused member's suggestion splits the block", async () => {
    noMutation.mutateAsync.mockResolvedValueOnce({
      id: "l-sv2",
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [{ code: "BLOCK_SPLIT", params: { block: "Språkval åk 4" } }],
    });
    const user = userEvent.setup();
    showPage();
    await card();
    await filterToTeacher("Nils Berg");
    // Musik onto Monday 09:00, where Nils has 4ma2's Matematik: refused, so
    // the free times are offered (13:00 is y 330, 09:00 is 240 min earlier).
    const musik = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Musik"))!;
    fireEvent.pointerDown(musik, { pointerId: 1, button: 0, clientX: 100, clientY: 330 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 66 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 66 });

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("timetable.suggestTitle");
    await user.click(Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent?.includes("–"))!);

    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    const [, options] = toasts.warning.mock.calls.at(-1)! as [string, { action?: { label: string } }];
    expect(options.action?.label).toBe("timetable.blocks.moveBack");
  });

  it("offers the way back when a member's own dialog splits the block", async () => {
    noMutation.mutateAsync.mockResolvedValueOnce({
      id: "l-sv1",
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [{ code: "BLOCK_SPLIT", params: { block: "Språkval åk 4" } }],
    });
    const user = userEvent.setup();
    showPage();

    await user.click(await card());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: /timetable\.blocks\.editMemberNamed\(Slöjd/ }),
    );
    await user.click(await screen.findByRole("button", { name: "common.save" }));

    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    const [, options] = toasts.warning.mock.calls.at(-1)! as [string, { action?: { label: string } }];
    expect(options.action?.label).toBe("timetable.blocks.moveBack");
  });

  it("says a split when a lesson of the block is placed from Parkering elsewhere, with the way back", async () => {
    // Musik's second lesson for 4ma2 is parked; it goes to Tuesday, and the
    // gateway says it left its card (BLOCK_SPLIT).
    state.lessons = [...LESSONS, ...BLOCK_LESSONS, { ...lesson("l-sv4", "s-mu", "g-ma2", "15:00", { teacherId: "t-2" }), isParked: true }];
    noMutation.mutateAsync.mockResolvedValueOnce({
      id: "l-sv4",
      isParked: false,
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [{ code: "BLOCK_SPLIT", params: { block: "Språkval åk 4" } }],
    });
    showPage();
    await card();

    const handle = screen.getByRole("button", { name: /timetable\.dragToPlace\(Musik/ });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });

    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-sv4", isParked: false, dayOfWeek: 2 })),
    );
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    const [, options] = toasts.warning.mock.calls.at(-1)! as [string, { action: { label: string; onClick: () => void } }];
    expect(options.action.label).toBe("timetable.blocks.moveBack");
    // Back to the slot it was parked from, beside its card.
    options.action.onClick();
    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "l-sv4", dayOfWeek: 1, startTime: "15:00", endTime: "16:00" }),
      ),
    );
  });

  it("leaves behind on undo what a card move took in where it landed, with the owner it had, after a redo too", async () => {
    const answer = (joined: { id: string; isGenerated: boolean }[]) => ({
      lessons: [],
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [],
      joined,
    });
    blockApi.patch
      .mockResolvedValueOnce(answer([{ id: "l-sv5", isGenerated: false }]))
      .mockResolvedValueOnce(answer([]))
      // The redo lands beside another lesson of the block by then.
      .mockResolvedValueOnce(answer([{ id: "l-sv6", isGenerated: true }]))
      .mockResolvedValueOnce(answer([]));
    const user = userEvent.setup();
    const back = (leave: { id: string; isGenerated: boolean }[]) => ({
      lessonIds: ["l-sv1", "l-sv2"],
      dayOfWeek: 1,
      startTime: "13:00",
      endTime: "14:00",
      leave,
    });
    showPage();
    await card();

    dragToTuesday("Språkval åk 4");
    await confirmClasses();
    await waitFor(() => expect(blockApi.patch).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: /timetable\.undo/ }));
    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenLastCalledWith("/api/v1/master-lessons/block-card", back([{ id: "l-sv5", isGenerated: false }])),
    );

    await user.click(screen.getByRole("button", { name: /timetable\.redo/ }));
    await waitFor(() => expect(blockApi.patch).toHaveBeenCalledTimes(3));
    await user.click(screen.getByRole("button", { name: /timetable\.undo/ }));
    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenLastCalledWith("/api/v1/master-lessons/block-card", back([{ id: "l-sv6", isGenerated: true }])),
    );
  });

  it("offers to lock the block from a card whose own lessons are locked while another lesson of it is not", async () => {
    // The card's two lessons are locked; Slöjd's 15:00 lesson is not.
    state.lessons = [
      ...LESSONS,
      ...BLOCK_LESSONS.map((row) => ({ ...row, isLocked: true })),
      lesson("l-sv3", "s-sl", "g-ma1", "15:00"),
    ];
    blockApi.patch.mockResolvedValue({ blockId: "b-sv", isLocked: true, lessonIds: ["l-sv3"], parked: 0 });
    const user = userEvent.setup();
    showPage();

    const drawn = (await screen.findAllByRole("button", { name: /Språkval åk 4/ })).find((el) =>
      el.textContent?.includes("4ma2"),
    )!;
    await user.click(drawn);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "timetable.blocks.unlock" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "timetable.blocks.lock" }));

    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith("/api/v1/master-lessons/block-lock", { blockId: "b-sv", isLocked: true }),
    );
  });

  it("gives focus back to the card when the lesson editor its dialog opened is closed", async () => {
    const user = userEvent.setup();
    showPage();
    const drawn = await card();

    drawn.focus();
    await user.keyboard("{Enter}");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: /timetable\.blocks\.editMemberNamed\(Slöjd/ }),
    );
    await screen.findByRole("button", { name: "common.save" });
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(focusedId()).toBe("block:l-sv1"));
  });

  it("gives focus back to the lesson when the classes question after the split question is cancelled", async () => {
    const user = userEvent.setup();
    showPage();
    await card();
    // 4ma1's Slöjd alone, dragged by the pointer: nothing of the grid's own
    // keyboard refocus is at work.
    await filterTo("4ma1");

    dragToTuesday("Slöjd");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "timetable.blocks.moveOne" }));
    await screen.findByText("timetable.sharedMoveTitle");
    await user.click(screen.getByRole("button", { name: "common.cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(focusedId()).toBe("l-sv1"));
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("gives focus back to the lesson when the classes question after moving the whole block is cancelled", async () => {
    const user = userEvent.setup();
    showPage();
    await card();
    await filterToTeacher("Nils Berg");

    dragToTuesday("Musik");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "timetable.blocks.moveBlock" }));
    await screen.findByText("timetable.sharedCardTitle");
    await user.click(screen.getByRole("button", { name: "common.cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(focusedId()).toBe("l-sv2"));
    expect(blockApi.patch).not.toHaveBeenCalled();
  });

  it("follows a card moved with the keyboard onto a lesson of its block to the card they make together", async () => {
    // A third member, Idrott för 7.1, split off to Tuesday 13:00 and with the
    // lowest id: the card the move makes is named after it.
    const third = { ...lesson("l-sv0", "s-id", "g-71", "13:00", { teacherId: "t-3" }), dayOfWeek: 2 };
    state.lessons = [...LESSONS, ...BLOCK_LESSONS, third];
    state.requirements = [
      ...state.requirements,
      { id: "r-sv3", studentGroupId: "g-71", subjectId: "s-id", blockId: "b-sv" },
    ];
    blockApi.patch.mockResolvedValue({
      lessons: [],
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      warnings: [],
      joined: [{ id: "l-sv0", isGenerated: false }],
    });
    const view = showPage();
    await screen.findAllByRole("button", { name: /Språkval åk 4/ });
    const drawn = document.querySelector<HTMLElement>('[data-lesson-id="block:l-sv1"]')!;

    drawn.focus();
    await boardKeysCame();
    fireEvent.keyDown(drawn, { key: " " });
    fireEvent.keyDown(drawn, { key: "ArrowRight" });
    fireEvent.keyDown(drawn, { key: "Enter" });
    await confirmClasses();
    await waitFor(() => expect(blockApi.patch).toHaveBeenCalled());
    // The refetch: all three on Tuesday 13:00, one card.
    state.lessons = [...LESSONS, ...BLOCK_LESSONS.map((row) => ({ ...row, dayOfWeek: 2 })), third];
    view.again();

    await waitFor(() => expect(focusedId()).toBe("block:l-sv0"));
  });

  it("follows a card moved with the keyboard in a period to the card its parts make, which has their new ids", async () => {
    const view = showPage();
    await screen.findAllByRole("button", { name: /Språkval åk 4/ });
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: "2026-08-17" } });
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: "2026-08-24" } });
    blockApi.post.mockReset();
    blockApi.post.mockResolvedValue({ lessons: [{ id: "l-new-1" }, { id: "l-new-2" }], propagatedLessons: 0, removedCalendarLessons: 0, removedWithDayWork: 0, warnings: [], lockedLessonIds: [], undo: {} });
    const drawn = document.querySelector<HTMLElement>('[data-lesson-id="block:l-sv1"]')!;

    drawn.focus();
    await boardKeysCame();
    fireEvent.keyDown(drawn, { key: " " });
    fireEvent.keyDown(drawn, { key: "ArrowRight" });
    fireEvent.keyDown(drawn, { key: "Enter" });
    await confirmClasses();
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    // The refetch: the parts of the period, under their own ids, in the weeks shown.
    state.lessons = [...LESSONS, ...BLOCK_LESSONS.map((row, index) => ({ ...row, id: `l-new-${index + 1}`, dayOfWeek: 2 }))];
    view.again();

    await waitFor(() => expect(focusedId()).toBe("block:l-new-1"));
  });

  it("fetches nothing of it for a year whose timplan names no block", async () => {
    state.requirements = [{ id: "r-sv1", studentGroupId: "g-ma1", subjectId: "s-sl", blockId: null }];
    showPage();

    await screen.findAllByRole("button", { name: /Slöjd/ });
    expect(screen.queryByRole("button", { name: /Språkval åk 4/ })).toBeNull();
    expect(blockNames.read).not.toHaveBeenCalled();
  });
});

describe("a post alone in its block on another's times (Dela i halvklass, ett ämne)", () => {
  // Slöjd read in turn, say: 4ma1 in the autumn (block HT), 4ma2 in the
  // spring (block VT, on HT's times), one post each, Monday 13:00 in their
  // own weeks.
  const HALF_LESSONS = [
    { ...lesson("l-ht", "s-sl", "g-ma1", "13:00"), endDate: "2026-12-20" },
    { ...lesson("l-vt", "s-sl", "g-ma2", "13:00", { teacherId: "t-2" }), startDate: "2027-01-08" },
  ];

  beforeEach(() => {
    state.lessons = [...LESSONS, ...HALF_LESSONS];
    state.requirements = [
      { id: "r-ht", studentGroupId: "g-ma1", subjectId: "s-sl", blockId: "b-ht" },
      { id: "r-vt", studentGroupId: "g-ma2", subjectId: "s-sl", blockId: "b-vt" },
    ];
    blockNames.read.mockResolvedValue({
      data: [
        { id: "b-ht", academicYearId: "y-1", name: "Slöjd 4M HT", sameTimesAsBlockId: null },
        { id: "b-vt", academicYearId: "y-1", name: "Slöjd 4M VT", sameTimesAsBlockId: "b-ht" },
      ] as never,
      error: null,
    });
    blockApi.patch.mockReset();
    noMutation.mutateAsync.mockClear();
    toasts.success.mockClear();
  });
  afterEach(() => {
    blockNames.read.mockReset();
    blockNames.read.mockResolvedValue({ data: [{ id: "b-sv", academicYearId: "y-1", name: "Språkval åk 4" }], error: null });
  });

  const showPage = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <TimetablePage />
      </QueryClientProvider>,
    );
  };
  const autumn = () => screen.findByRole("button", { name: /Slöjd 4M HT/ });

  it("draws each half's lesson as a card of its own, named for its block", async () => {
    showPage();

    expect((await autumn()).textContent).toContain("4ma1");
    expect((await screen.findByRole("button", { name: /Slöjd 4M VT/ })).textContent).toContain("4ma2");
  });

  it("opens the card's dialog, which names the other block and locks both from Lås blocket", async () => {
    blockApi.patch.mockResolvedValue({ blockId: "b-ht", isLocked: true, lessonIds: ["l-ht", "l-vt"], parked: 0 });
    const user = userEvent.setup();
    showPage();

    await user.click(await autumn());
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("timetable.blocks.cardBodyLinked(days.1|13:00|14:00|Slöjd 4M VT)");
    await user.click(within(dialog).getByRole("button", { name: "timetable.blocks.lock" }));

    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith("/api/v1/master-lessons/block-lock", { blockId: "b-ht", isLocked: true }),
    );
    expect(toasts.success).toHaveBeenCalledWith("timetable.blocks.locked(Slöjd 4M HT|2)");
  });

  it("moves the card as a card of one lesson, which the gateway moves with the other half's", async () => {
    blockApi.patch.mockResolvedValue({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, warnings: [], followed: ["l-vt"] });
    showPage();
    await autumn();

    dragToTuesday("Slöjd 4M HT");
    // 4ma1 holds pupils of 4.1 and 4.2: asked first, as any card is.
    await userEvent.setup().click(await screen.findByRole("button", { name: "timetable.sharedMoveConfirm" }));

    await waitFor(() =>
      expect(blockApi.patch).toHaveBeenCalledWith("/api/v1/master-lessons/block-card", {
        lessonIds: ["l-ht"],
        dayOfWeek: 2,
        startTime: "13:00",
        endTime: "14:00",
      }),
    );
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("selected and locked from the bar, takes the other half's lessons with it", async () => {
    const user = userEvent.setup();
    showPage();

    fireEvent.keyDown(await autumn(), { key: "Enter", shiftKey: true });
    expect(await screen.findByText("timetable.bulkSelected(1)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "timetable.bulkLock" }));
    blockApi.post.mockResolvedValueOnce(bulkAnswer(["l-ht", "l-vt"]));
    await user.click(await screen.findByRole("button", { name: "massEdit.applyAll(lock|2)" }));

    await waitFor(() => expect(bulkIds()).toEqual(["l-ht", "l-vt"]));
  });
});

describe("what a profile that does not write the grundschema is spared (Läsbehörighet)", () => {
  /*
   * The (app) layout's style rule hides a control marked data-writes and takes
   * the pointer from a part marked data-writes-inert, for each area the
   * profile does not write (components/admin/area-refusal.tsx). jsdom draws
   * no style, so the marks are what is read here.
   */
  it("marks the header's writes with their routes' areas, and what is read beside them with none", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    expect(screen.getByRole("button", { name: "timetable.addLesson" })).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    expect(screen.getByRole("button", { name: "timetable.publish" })).toHaveAttribute("data-writes", "PUBLICERING DRIFT");
    for (const name of ["timetable.undo", "timetable.redo"]) {
      expect(screen.getByRole("button", { name }).closest("[data-writes]")).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    }
    // The hint says how to drag, click and key the writes: it goes with them.
    expect(screen.getByText(/^timetable\.dragHint/)).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    // And it is not on a phone, where nothing is dragged (g470 L-5): hidden below the md breakpoint.
    expect(screen.getByText(/^timetable\.dragHint/).className).toMatch(/\bhidden\b.*\bmd:inline\b/);
    // The versions are a list to read and compare; its own buttons are marked in the dialog.
    expect(screen.getByRole("button", { name: "timetable.versions" }).closest("[data-writes]")).toBeNull();

    await user.click(screen.getByRole("button", { name: "timetable.moreActions" }));
    expect(await screen.findByRole("menuitem", { name: "timetable.optimizeRooms" })).toHaveAttribute(
      "data-writes",
      "SCHEMALAGGNING DRIFT",
    );
    for (const name of ["timetable.exportIcs", "timetable.exportPdf", "timetable.print"]) {
      expect(screen.getByRole("menuitem", { name })).not.toHaveAttribute("data-writes");
    }
  });

  it("keeps the grid's lessons on screen and takes the pointer from its columns: a drag, a click to edit or to add", () => {
    const { container } = render(<TimetablePage />);
    const card = container.querySelector('[data-lesson-id="l-slojd"]')!;
    expect(card).not.toBeNull();
    expect(card.closest("[data-writes]")).toBeNull();
    expect(card.closest("[data-writes-inert]")).toHaveAttribute("data-writes-inert", "SCHEMALAGGNING DRIFT");
  });

  it("gives a reader the grid to read: no column to press, no editor, the hover text kept", () => {
    const { container } = render(
      <ProfileProvider profile={{} as Profile} school={null} readOnly>
        <TimetablePage />
      </ProfileProvider>,
    );
    const card = container.querySelector<HTMLElement>('[data-lesson-id="l-slojd"]')!;
    expect(card.closest("[data-writes-inert]")).toBeNull();
    expect(card).toHaveClass("cursor-default");
    expect(card.getAttribute("title")).toBeTruthy();
    fireEvent.pointerDown(card, { button: 0 });
    fireEvent.pointerUp(card, { button: 0 });
    fireEvent.click(card);
    fireEvent.keyDown(card, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a parked lesson on the tray to read, without its drag or its way back", () => {
    state.lessons = LESSONS.map((l) => (l.id === "l-slojd" ? { ...l, isParked: true } : l));
    render(<TimetablePage />);
    const tray = screen.getByTestId("lesson-tray");
    expect(within(tray).getByRole("button", { name: /^timetable\.dragToPlace/ })).toHaveAttribute(
      "data-writes-inert",
      "SCHEMALAGGNING DRIFT",
    );
    expect(within(tray).getByRole("button", { name: "timetable.putBack" })).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
  });

  it("marks the selection's lock, unlock and delete, and leaves the clearing of it alone", async () => {
    const { container } = render(<TimetablePage />);
    fireEvent.keyDown(container.querySelector('[data-lesson-id="l-slojd"]')!, { key: "Enter", shiftKey: true });
    expect(await screen.findByText(/^timetable\.bulkSelected/)).toBeInTheDocument();
    for (const name of ["timetable.bulkShift", "timetable.bulkRoom", "timetable.bulkTeacher", "timetable.bulkPark", "timetable.bulkLock", "timetable.bulkUnlock", "timetable.bulkDelete"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    }
    expect(screen.getByRole("button", { name: "timetable.bulkClear" })).not.toHaveAttribute("data-writes");
  });
});

describe("two lessons that meet only in the weeks of a lov (lib/closed-weeks.ts)", () => {
  // Matematik to the 10th of January and Slöjd from the 4th, Monday 08:00, one teacher: the jullov (22 December to 9 January)
  // is the only week they share, and no lesson is written in it.
  const jullov = {
    id: "b-jul",
    academicYearId: "y-1",
    name: "Jullov",
    kind: "HOLIDAY",
    startDate: "2026-12-22",
    endDate: "2027-01-09",
    minGradeLevel: null,
    maxGradeLevel: null,
  };
  const arrange = (autumnEnds: string) => {
    state.lessons = [
      { ...lesson("l-ma-ht", "s-ma", "g-41", "08:00"), endDate: autumnEnds },
      { ...lesson("l-sl-vt", "s-sl", "g-42", "08:00"), startDate: "2027-01-04" },
    ];
  };
  const ringed = (subject: string) =>
    screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes(subject))
      ?.className.includes("ring-destructive") ?? false;

  it("draws the clash where the school has no lov, and none where the jullov is the only week they share", async () => {
    arrange("2027-01-10");
    render(<TimetablePage />);
    await waitFor(() => expect(ringed("Matematik")).toBe(true));
    expect(ringed("Slöjd")).toBe(true);
    cleanup();
    state.breaks = [jullov];
    render(<TimetablePage />);
    await waitFor(() => expect(screen.queryAllByRole("button").some((el) => el.textContent?.includes("Matematik"))).toBe(true));
    expect(ringed("Matematik")).toBe(false);
    expect(ringed("Slöjd")).toBe(false);
  });

  it("still draws the clash where they also share a week with school", async () => {
    arrange("2027-01-17");
    state.breaks = [jullov];
    render(<TimetablePage />);
    await waitFor(() => expect(ringed("Matematik")).toBe(true));
    expect(ringed("Slöjd")).toBe(true);
  });
});

/*
 * The keys of the board that WRITE (L, P, Delete), and the tab stop, through the page: board-keys.test.tsx says that the layer asks for
 * a command, and the page's handler is what does it. A mutant of that handler that never unlocks, removes nothing, or is not wired to
 * the grids of Per lärare, Per sal and Per klass passed every other test of the page (the one browser spec locks once and parks once).
 */
describe("the board's keys that write, through the page (E2)", () => {
  const cardOf = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!;

  beforeEach(() => {
    toasts.success.mockClear();
    toasts.error.mockClear();
  });

  it("L locks a lesson and L on a locked one unlocks it, and each is a step that Ångra takes back", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await boardKeysCame();

    fireEvent.keyDown(cardOf("l-ma1"), { key: "l" });
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-ma1", isLocked: true })));
    noMutation.mutateAsync.mockClear();
    await user.click(screen.getByRole("button", { name: "timetable.undo" }));
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-ma1", isLocked: false })));
    cleanup();

    // A lesson that is locked is unlocked by the same key.
    state.lessons = LESSONS.map((entry) => (entry.id === "l-ma1" ? { ...entry, isLocked: true } : entry));
    noMutation.mutateAsync.mockClear();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await boardKeysCame();
    fireEvent.keyDown(cardOf("l-ma1"), { key: "L" });
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-ma1", isLocked: false })));
  });

  it("says on the button, and to who does not see it, that an undo or a redo is under way, from the press until it is done", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await boardKeysCame();
    const undo = screen.getByRole("button", { name: "timetable.undo" });
    const redo = screen.getByRole("button", { name: "timetable.redo" });
    const said = () => undo.parentElement!.querySelector('[aria-live="polite"]')!;
    const spins = (button: HTMLElement) => button.querySelector(".animate-spin") !== null;
    const shows = (undoing: boolean, redoing: boolean, text: string) => {
      expect([undo.getAttribute("aria-busy"), redo.getAttribute("aria-busy")]).toEqual([String(undoing), String(redoing)]);
      expect([spins(undo), spins(redo)]).toEqual([undoing, redoing]);
      expect(said().textContent).toBe(text);
      // The buttons keep their names while they work (a screen reader that has the focus on one is not told it is another button), and the row is read, not seen:
      // text that is not hidden would stand in the toolbar and push the buttons' neighbours.
      expect(undo).toHaveAccessibleName("timetable.undo");
      expect(redo).toHaveAccessibleName("timetable.redo");
      expect(said()).toHaveClass("sr-only");
    };
    shows(false, false, "");

    // The change is under way: that is no undo.
    let answer!: (value: unknown) => void;
    noMutation.mutateAsync.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    fireEvent.keyDown(cardOf("l-ma1"), { key: "l" });
    await waitFor(() => expect(undo).toBeEnabled());
    shows(false, false, "");

    // The undo waits for it, and is not what took the focus from the button.
    await user.click(undo);
    shows(true, false, "timetable.undoing");
    expect(undo).toHaveFocus();
    expect(undo).toBeEnabled();
    await act(async () => answer({ id: "l-ma1" }));
    await waitFor(() => expect(redo).toBeEnabled());
    shows(false, false, "");

    noMutation.mutateAsync.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await user.click(redo);
    shows(false, true, "timetable.redoing");
    await act(async () => answer({ id: "l-ma1" }));
    await waitFor(() => expect(undo).toBeEnabled());
    shows(false, false, "");
  });

  it("P parks the lesson, and says it did", async () => {
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await boardKeysCame();
    fireEvent.keyDown(cardOf("l-ma1"), { key: "p" });
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-ma1", isParked: true })));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith(expect.stringContaining("timetable.parked")));
  });

  it("holds the toast of a delete that took dated lessons out of the calendar as long as a warning (g565 L-3)", async () => {
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await boardKeysCame();

    toasts.success.mockClear();
    noMutation.mutateAsync.mockResolvedValueOnce({ removedCalendarLessons: 3 });
    fireEvent.keyDown(cardOf("l-ma1"), { key: "Delete" });
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(toasts.success.mock.calls[0]).toEqual([expect.stringContaining("timetable.deleted"), { duration: 12_000 }]);
  });

  it("Delete and Backspace remove the lesson, say it, and Ångra makes it again", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await boardKeysCame();

    fireEvent.keyDown(cardOf("l-ma1"), { key: "Delete" });
    // The delete mutation is given the id and nothing else; every other write of the page is given an object.
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith("l-ma1"));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith(expect.stringContaining("timetable.deleted")));
    noMutation.mutateAsync.mockClear();
    await user.click(screen.getByRole("button", { name: "timetable.undo" }));
    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ subjectId: "s-ma", studentGroupId: "g-ma1" })),
    );

    noMutation.mutateAsync.mockClear();
    fireEvent.keyDown(cardOf("l-ma2"), { key: "Backspace" });
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith("l-ma2"));
  });

  it("gives the week one tab stop, and the arrows carry it with the focus", async () => {
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await boardKeysCame();
    const stops = () => [...document.querySelectorAll<HTMLElement>("[data-lesson-id]")].filter((card) => card.tabIndex >= 0);
    expect(stops()).toHaveLength(1);

    const first = stops()[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(stops()).toHaveLength(1);
    expect(document.activeElement).toBe(stops()[0]);
    expect(stops()[0]).not.toBe(first);
  });

  it("is a board in Per lärare as well: a line for each board, and a key on a card in one board writes and speaks in that board alone", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewResources" }));
    await user.click(await screen.findByRole("combobox", { name: "timetable.viewPerLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewByTeacher" }));
    const boards = () => document.querySelectorAll("section[aria-labelledby^='board-']");
    await waitFor(() => expect(boards().length).toBeGreaterThan(1));
    await waitFor(() => expect(document.querySelectorAll("[data-board-status]")).toHaveLength(boards().length));
    await act(async () => {});

    // Anna (t-2) has the one lesson l-ma2: her board's line speaks when it is taken up, and the others' stay silent.
    const mine = cardOf("l-ma2");
    const lineOf = (inside: HTMLElement) => inside.closest("section")!.querySelector("[data-board-status]")!.textContent;
    fireEvent.keyDown(mine, { key: " " });
    expect(lineOf(mine)).toMatch(/^boardKeys\.pickedUp\(/);
    const others = [...document.querySelectorAll("[data-board-status]")].filter((line) => line !== mine.closest("section")!.querySelector("[data-board-status]"));
    expect(others.map((line) => line.textContent)).toEqual(others.map(() => ""));
    fireEvent.keyDown(mine, { key: "Escape" });

    fireEvent.keyDown(mine, { key: "l" });
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-ma2", isLocked: true })));
  });
});

describe("a numbered time the gateway offers in another room (E3)", () => {
  it("lays the lesson there with the room the gateway named, and the write says the room", async () => {
    blockApi.post.mockResolvedValue({
      academicYearId: "y-1",
      subject: { lessonId: "l-slojd", className: "", subjectName: "", minutes: 60, lessonIds: ["l-slojd"], isLocked: false, unplaced: false, current: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 } },
      stepMinutes: 15,
      options: [
        {
          rank: 1,
          dayOfWeek: 2,
          startMinutes: 540,
          endMinutes: 600,
          lessons: [{ lessonId: "l-slojd", roomId: "r-sal", startMinutes: 540, endMinutes: 600 }],
          roomChanged: true,
          costs: [],
          wishes: { met: 0, avoided: 0 },
          score: 1,
        },
      ],
      days: [{ dayOfWeek: 2, runs: [{ dayOfWeek: 2, fromMinutes: 540, toMinutes: 540, kind: "CHANGE" }] }],
      blockers: {},
    });
    render(<TimetablePage />);
    const drawn = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-lesson-id="l-slojd"]');
      expect(found).not.toBeNull();
      return found!;
    });
    drawn.focus();
    await boardKeysCame();
    fireEvent.keyDown(drawn, { key: " " });
    await waitFor(() => expect(document.querySelector('[data-possible-rank="1"]')).not.toBeNull(), { timeout: 3000 });
    expect(blockApi.post).toHaveBeenCalledWith("/api/v1/master-lessons/possible-times", expect.objectContaining({ lessonId: "l-slojd" }), expect.anything());

    fireEvent.keyDown(drawn, { key: "1" });
    fireEvent.keyDown(drawn, { key: "Enter" });
    await waitFor(() =>
      expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-slojd", dayOfWeek: 2, startTime: "09:00", endTime: "10:00", roomId: "r-sal" })),
    );
  });

  it("writes no room for a time the lesson keeps its room in", async () => {
    blockApi.post.mockResolvedValue({
      academicYearId: "y-1",
      subject: { lessonId: "l-slojd", className: "", subjectName: "", minutes: 60, lessonIds: ["l-slojd"], isLocked: false, unplaced: false, current: null },
      stepMinutes: 15,
      options: [{ rank: 1, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, lessons: [{ lessonId: "l-slojd", roomId: null, startMinutes: 540, endMinutes: 600 }], roomChanged: false, costs: [], wishes: { met: 0, avoided: 0 }, score: 1 }],
      days: [{ dayOfWeek: 2, runs: [{ dayOfWeek: 2, fromMinutes: 540, toMinutes: 540, kind: "FREE" }] }],
      blockers: {},
    });
    render(<TimetablePage />);
    const drawn = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-lesson-id="l-slojd"]');
      expect(found).not.toBeNull();
      return found!;
    });
    drawn.focus();
    await boardKeysCame();
    fireEvent.keyDown(drawn, { key: " " });
    await waitFor(() => expect(document.querySelector('[data-possible-rank="1"]')).not.toBeNull(), { timeout: 3000 });
    fireEvent.keyDown(drawn, { key: "1" });
    fireEvent.keyDown(drawn, { key: "Enter" });
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalled());
    expect(noMutation.mutateAsync.mock.calls.at(-1)![0]).not.toHaveProperty("roomId");
  });
});

/*
 * Byt and Gör plats (E5a) at a refused drop. The lists are the gateway's and have their own rows (components/schedule/swap-proposals.test.tsx); what is the
 * page's to get wrong is what it hands the dialog: the lesson and the time it was let go on, the undo history's clearing, the question before Direkt. The
 * list is asked in a dialog that is NOT modal while it is up, so that the board is in reach, and the year choice in the header is in reach too: the list
 * belongs to the year it was asked in (its proposals name that year's lessons by id, and Tillämpa writes them), so a year chosen under it takes it away,
 * as it takes the selection and the undo history.
 */
describe("Byt and Gör plats at a refused drop", () => {
  const NEXT = {
    id: "y-2",
    name: "2027/28",
    isActive: false,
    predecessorId: "y-1",
    startDate: "2027-08-16",
    endDate: "2028-06-09",
  };

  async function refusedDropWithTheListUp(button: string) {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <TimetablePage />
      </QueryClientProvider>,
    );
    // Slöjd onto Monday 08:00, which Matematik holds with the same teacher.
    const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 260 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 62 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 62 });
    await user.click(await screen.findByRole("button", { name: button }));
    const list = await screen.findByTestId("proposals-stub");
    return { user, list };
  }

  it("asks Gör plats for the lesson let go and the day and time it was let go on, and Byt for the same", async () => {
    const { list } = await refusedDropWithTheListUp("swaps.dropOffers.room");
    expect(JSON.parse(list.getAttribute("data-ask")!)).toMatchObject({ kind: "room", lessonId: "l-slojd", target: { dayOfWeek: 1, startMinutes: 480 } });
    expect(list).toHaveAttribute("data-guard", "function");
  });

  it("goes with the year it was asked in", async () => {
    planning.successor = NEXT;
    const { user } = await refusedDropWithTheListUp("swaps.dropOffers.swap");
    await user.click(screen.getByRole("button", { name: "planningYear.optionNext(2027/28)" }));
    await waitFor(() => expect(screen.queryByTestId("proposals-stub")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the proposal of Lägg det som går on the boards of a view (E7a)", () => {
  const brick = (key: string, over: Record<string, unknown>) => ({ key, postId: "p", studentGroupId: "g-41", subjectId: "s-ma", teacherId: "t-1", minutes: 60, lessonId: null, ...over });
  const proposal = {
    academicYearId: "y-1",
    answeredBy: "FILL" as const,
    basis: "a".repeat(32),
    asked: 2,
    placed: [
      { ...brick("k1", {}), dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: true },
      { ...brick("k2", { teacherId: "t-2", studentGroupId: "g-42" }), dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: null, noRoom: true },
    ],
    left: [],
    moved: [],
    truncated: false,
  };

  afterEach(() => fillPreview.set(null));

  it("is drawn on a board with no lessons at all, in place of the card that says there are none", async () => {
    state.lessons = [];
    fillPreview.set({ proposal, labels: new Map([["k1", "Matte 4.1"], ["k2", "Svenska 4.2"]]) });
    render(<TimetablePage />);

    await waitFor(() => expect(document.querySelectorAll("[data-fill-box]")).toHaveLength(2));
    expect(screen.queryByText("timetable.emptyTitle")).toBeNull();
    act(() => fillPreview.set(null));
    expect(await screen.findByRole("heading", { level: 2, name: "timetable.emptyTitle" })).toBeInTheDocument();
  });

  it("is drawn on the board of each teacher it is for and on no other, as on the combined board", async () => {
    fillPreview.set({ proposal, labels: new Map([["k1", "Matte 4.1"], ["k2", "Svenska 4.2"]]) });
    const user = userEvent.setup();
    render(<TimetablePage />);
    await waitFor(() => expect(document.querySelectorAll("[data-fill-box]")).toHaveLength(2));

    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewResources" }));
    await user.click(await screen.findByRole("combobox", { name: "timetable.viewPerLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewByTeacher" }));

    const boardOf = (id: string) => document.getElementById(`board-${id}`)!.closest("section")!;
    await waitFor(() => expect(boardOf("t-1").querySelectorAll("[data-fill-box]")).toHaveLength(1));
    expect(boardOf("t-1").textContent).toContain("Matte 4.1");
    expect(boardOf("t-1").textContent).not.toContain("Svenska 4.2");
    await waitFor(() => expect(boardOf("t-2").querySelectorAll("[data-fill-box]")).toHaveLength(1));
    expect(boardOf("t-2").textContent).toContain("Svenska 4.2");
  });
});

describe("Ta in of Lägg det som går and the page's own undo history (E7a)", () => {
  // The dialog is fetched when its button is pressed. The test waits a second for what is in it, and must not also wait for the files behind it to be transformed.
  beforeAll(async () => {
    await import("@/components/schedule/fill-dialog");
  });
  it("forgets the history once the lessons are written, as after a swap or the room optimisation: a step that holds a laid lesson as it stood would put it back with no word of it", async () => {
    blockApi.tray.mockResolvedValue({ academicYearId: "y-1", bricks: [], tally: { lessons: 10, laid: 8, placedByRow: 0, left: 2 }, groups: [{ studentGroupId: "g-51", left: 2 }] });
    blockApi.post.mockImplementation(async (path: string) =>
      path.endsWith("/board-fill/propose")
        ? {
            academicYearId: "y-1",
            answeredBy: "FILL",
            basis: "a".repeat(32),
            asked: 2,
            placed: [{ key: "k1", postId: "p-1", studentGroupId: "g-51", subjectId: "s-sl", teacherId: "t-1", minutes: 60, lessonId: null, dayOfWeek: 3, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: true }],
            left: [],
            moved: [],
            truncated: false,
          }
        : { academicYearId: "y-1", versionId: "v-1", laid: [{ key: "k1", lessonId: "l-new", created: true, noRoom: true }] },
    );
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TimetablePage />
      </QueryClientProvider>,
    );

    dragToTuesday("Slöjd");
    const undo = screen.getByRole("button", { name: "timetable.undo" });
    await waitFor(() => expect(undo).toBeEnabled());

    await user.click(await screen.findByRole("button", { name: "fillDialog.button" }, { timeout: 10_000 }));
    await user.click(await screen.findByRole("button", { name: "fillDialog.propose" }));
    await user.click(await screen.findByRole("button", { name: "fillDialog.take" }));

    expect(blockApi.post).toHaveBeenCalledWith("/api/v1/board-fill/apply", expect.objectContaining({ basis: "a".repeat(32) }));
    await waitFor(() => expect(undo).toBeDisabled());
  });
});

describe("the view beside the board (E8)", () => {
  const cardOf = (root: HTMLElement | Document, subject: string) =>
    within(root as HTMLElement).queryAllByRole("button").find((el) => el.textContent?.includes(subject))!;
  const besideRegion = () => screen.findByRole("complementary", { name: "timetable.besideLabel" });
  // The page fetches the view and the lesson's dialog when they are first asked for. A test that waits a second for what is in them must not also wait for the files behind them to be transformed.
  beforeAll(async () => {
    await import("@/components/schedule/beside/beside");
    await import("@/components/schedule/lesson-edit-dialog");
  });
  /** Slöjd is 5.1's, and Karin's: its week has a class and a teacher, and no room. */
  async function showSlojdBeside() {
    render(<TimetablePage />);
    const drawn = cardOf(document.body, "Slöjd");
    await boardKeysCame();
    fireEvent.keyDown(drawn, { key: "b" });
    return besideRegion();
  }
  const drag = (card: HTMLElement) => {
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });
  };

  it("notes each ask for the view, so that a module that comes late leaves a reader who has pressed a key since (g652b)", async () => {
    const region = await showSlojdBeside();
    expect(region).toBeInTheDocument();
    expect(readerMovedOn()).toBe(false);
    fireEvent.keyDown(document.body, { key: "x" });
    expect(readerMovedOn()).toBe(true);
    fireEvent.keyDown(cardOf(document.body, "Slöjd"), { key: "b" });
    expect(readerMovedOn()).toBe(false);
  });

  it("takes the page to the view and the focus to its heading for every ask when it stands under the board (B, B on another lesson, the dialog's button), and for none beside it (g652b)", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    const widths = (width: number) =>
      vi.stubGlobal("matchMedia", (query: string) => {
        const min = /min-width: (\d+)px/.exec(query);
        return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
      });
    try {
      widths(1280);
      const user = userEvent.setup();
      const region = await showSlojdBeside();
      const heading = () => within(screen.getByRole("complementary", { name: "timetable.besideLabel" })).getByRole("heading", { level: 2 });
      await waitFor(() => expect(heading()).toHaveFocus());
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(scrolled.mock.contexts[0]).toBe(region);
      // B on another lesson while the view is open: asked for again.
      (document.activeElement as HTMLElement).blur();
      fireEvent.keyDown(cardOf(document.body, "Musik"), { key: "b" });
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2));
      expect(heading()).toHaveFocus();
      // The dialog's button on a third: asked for again, and taken once the dialog has gone.
      (document.activeElement as HTMLElement).blur();
      fireEvent.pointerDown(cardOf(document.body, "Matematik"), { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
      await user.click(await screen.findByRole("button", { name: "timetable.besideShow" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(heading()).toHaveFocus());
      // A lesson that is only ticked is followed, and is no ask.
      fireEvent.keyDown(cardOf(document.body, "Slöjd"), { key: "Enter", shiftKey: true });
      await waitFor(() => expect(heading().textContent).toMatch(/^timetable\.besideTitle\(Slöjd/));
      expect(scrolled).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
      Element.prototype.scrollIntoView = original;
    }
  });

  /** The window's width as the page's `2xl` asks it (1536 px): the view stands under the board below it and beside the board from it. */
  const atWidth = (width: number) =>
    vi.stubGlobal("matchMedia", (query: string) => {
      const min = /min-width: (\d+)px/.exec(query);
      return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
    });
  const headingOfView = () => within(screen.getByRole("complementary", { name: "timetable.besideLabel" })).getByRole("heading", { level: 2 });

  // The page counts the asks and the view says when it has answered one. An ask that came before the page had drawn that answer left the count as it was, and the view heard nothing of it.
  it("answers an ask that comes before the page has drawn the answer to the one before (g652b)", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    // B on another lesson in the very turn in which the view answers: as it takes the focus, after it has said that it has answered.
    const again = (event: Event) => {
      const target = event.target as HTMLElement;
      if (target.tagName !== "H2" || !target.closest("aside")) return;
      document.removeEventListener("focus", again, true);
      target.blur();
      cardOf(document.body, "Musik").dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
    };
    document.addEventListener("focus", again, true);
    try {
      atWidth(1280);
      await showSlojdBeside();
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2));
      expect(headingOfView()).toHaveFocus();
      expect(headingOfView().textContent).toMatch(/^timetable\.besideTitle\(Musik/);
    } finally {
      document.removeEventListener("focus", again, true);
      vi.unstubAllGlobals();
      Element.prototype.scrollIntoView = original;
    }
  });

  it("leaves the page and the focus where they are when B is pressed on a card in the view itself: a reader who follows lessons from the weeks keeps their place (g652b G3)", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      atWidth(1280);
      const region = await showSlojdBeside();
      await waitFor(() => expect(headingOfView()).toHaveFocus());
      expect(scrolled).toHaveBeenCalledTimes(1);
      // The reader is in a week of the view, on a card, and asks for that lesson. Each week of the view has its own keys, which come with the grid.
      await waitFor(() => expect(document.querySelectorAll("[data-board-status]").length).toBeGreaterThan(1));
      await act(async () => {});
      const card = cardOf(region, "Musik");
      card.focus();
      expect(card).toHaveFocus();
      fireEvent.keyDown(card, { key: "b" });
      await waitFor(() => expect(headingOfView().textContent).toMatch(/^timetable\.besideTitle\(Musik/));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(headingOfView()).not.toHaveFocus();
      expect(document.activeElement?.closest("aside")).toBe(screen.getByRole("complementary", { name: "timetable.besideLabel" }));
    } finally {
      vi.unstubAllGlobals();
      Element.prototype.scrollIntoView = original;
    }
  });

  it("does not take the page again for a view that comes back without anyone asking: its lesson gone for a moment and here again (g652b G5)", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    const lessons = state.lessons;
    try {
      atWidth(1280);
      const { rerender } = render(<TimetablePage />);
      await boardKeysCame();
      fireEvent.keyDown(cardOf(document.body, "Slöjd"), { key: "b" });
      await besideRegion();
      await waitFor(() => expect(headingOfView()).toHaveFocus());
      expect(scrolled).toHaveBeenCalledTimes(1);
      // The year's lessons are not here for a moment (the year is changed, or they are read again): the view goes, and the address still names its lesson.
      state.lessons = undefined;
      rerender(<TimetablePage />);
      await waitFor(() => expect(screen.queryByRole("complementary", { name: "timetable.besideLabel" })).toBeNull());
      state.lessons = lessons;
      rerender(<TimetablePage />);
      await besideRegion();
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(headingOfView()).not.toHaveFocus();
    } finally {
      state.lessons = lessons;
      vi.unstubAllGlobals();
      Element.prototype.scrollIntoView = original;
    }
  });

  it("is done with both of two asks that came in one turn: a view that comes back afterwards does not take the page (g652b)", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    const lessons = state.lessons;
    try {
      atWidth(1280);
      const { rerender } = render(<TimetablePage />);
      await boardKeysCame();
      act(() => {
        for (const subject of ["Slöjd", "Musik"]) cardOf(document.body, subject).dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
      });
      await besideRegion();
      await waitFor(() => expect(headingOfView()).toHaveFocus());
      const before = scrolled.mock.calls.length;
      state.lessons = undefined;
      rerender(<TimetablePage />);
      await waitFor(() => expect(screen.queryByRole("complementary", { name: "timetable.besideLabel" })).toBeNull());
      state.lessons = lessons;
      rerender(<TimetablePage />);
      await besideRegion();
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(scrolled).toHaveBeenCalledTimes(before);
      expect(headingOfView()).not.toHaveFocus();
    } finally {
      state.lessons = lessons;
      vi.unstubAllGlobals();
      Element.prototype.scrollIntoView = original;
    }
  });

  it("says what the dialog's button did from 1536 px, where nothing moves: the view is beside the board, in a live region that is there before it speaks (g652b G4)", async () => {
    try {
      atWidth(1536);
      const user = userEvent.setup();
      render(<TimetablePage />);
      await boardKeysCame();
      const said = () => document.querySelector("[data-beside-status]");
      expect(said()).toHaveAttribute("aria-live", "polite");
      expect(said()?.textContent).toBe("");
      fireEvent.pointerDown(cardOf(document.body, "Matematik"), { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
      await user.click(await screen.findByRole("button", { name: "timetable.besideShow" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await besideRegion();
      expect(said()?.textContent).toMatch(/^timetable\.overviewBeside\(.*Matematik.*beside/);
      // Closing the view takes the sentence with it: the next ask is said as new.
      await user.click(within(screen.getByRole("complementary", { name: "timetable.besideLabel" })).getByRole("button", { name: "timetable.besideClose" }));
      expect(said()?.textContent).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says nothing of its own for the dialog's button under the board, where the focus goes to the view's heading and that is read (g652b G4)", async () => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    try {
      atWidth(1280);
      const user = userEvent.setup();
      render(<TimetablePage />);
      await boardKeysCame();
      fireEvent.pointerDown(cardOf(document.body, "Matematik"), { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
      await user.click(await screen.findByRole("button", { name: "timetable.besideShow" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(headingOfView()).toHaveFocus());
      expect(document.querySelector("[data-beside-status]")?.textContent).toBe("");
    } finally {
      vi.unstubAllGlobals();
      Element.prototype.scrollIntoView = original;
    }
  });

  it("shows the weeks of what a lesson concerns when B is pressed on it, its class and its teacher, and none for a room it has not", async () => {
    const region = await showSlojdBeside();
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toMatch(/^timetable\.besideTitle\(Slöjd/);
    const weeks = within(region).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent ?? "");
    expect(weeks).toHaveLength(2);
    expect(weeks[0]).toMatch(/^timetable\.besideGroup\(5\.1\)/);
    expect(weeks[1]).toMatch(/^timetable\.besideTeacher\(/);
    // The class has Slöjd and Musik, and the lesson is still on the board.
    expect(cardOf(region, "Musik")).toBeTruthy();
    expect(cardOf(document.body, "Slöjd")).toBeTruthy();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("is a week of everything of the class, whatever the filters on the board say", async () => {
    render(<TimetablePage />);
    await filterTo("4.1");
    await boardKeysCame();
    // Slöjd is 5.1's and is not on the board now; Idrott is shared by 4.1 and 4.2.
    expect(subjectsOnScreen()).not.toContain("Slöjd");
    fireEvent.keyDown(cardOf(document.body, "Idrott"), { key: "b" });
    const region = await besideRegion();
    expect(within(region).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent ?? "")[0]).toMatch(/^timetable\.besideGroup\(4\.2\)|^timetable\.besideGroup\(4\.1\)/);
    // Karin's week is whole: Slöjd and Matematik are hers and not 4.1's.
    expect(cardOf(region, "Slöjd")).toBeTruthy();
    expect(cardOf(region, "Matematik")).toBeTruthy();
  });

  it("moves a lesson in it by the same write as on the board", async () => {
    // On the board.
    render(<TimetablePage />);
    drag(cardOf(document.body, "Slöjd"));
    expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1);
    const onTheBoard = noMutation.mutateAsync.mock.calls[0]![0];
    cleanup();
    noMutation.mutateAsync.mockClear();
    // Beside it.
    const region = await showSlojdBeside();
    drag(cardOf(region, "Slöjd"));
    expect(noMutation.mutateAsync).toHaveBeenCalledTimes(1);
    expect(noMutation.mutateAsync.mock.calls[0]![0]).toEqual(onTheBoard);
    expect(onTheBoard).toMatchObject({ id: "l-slojd", dayOfWeek: 2 });
  });

  it("is undone in the history the board has, one step", async () => {
    const region = await showSlojdBeside();
    const undo = screen.getByRole("button", { name: "timetable.undo" });
    expect(undo).toBeDisabled();
    drag(cardOf(region, "Slöjd"));
    await waitFor(() => expect(undo).toBeEnabled());
  });

  it("shows the lesson B is pressed on, and not the one that happens to be ticked alone: it follows from the next change on", async () => {
    render(<TimetablePage />);
    await boardKeysCame();
    fireEvent.keyDown(cardOf(document.body, "Musik"), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(cardOf(document.body, "Slöjd"), { key: "b" });
    const region = await besideRegion();
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toMatch(/^timetable\.besideTitle\(Slöjd/);
    // Nothing else changes, so it stays there; ticking another lesson alone is a change.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(within(screen.getByRole("complementary", { name: "timetable.besideLabel" })).getByRole("heading", { level: 2 }).textContent).toMatch(/^timetable\.besideTitle\(Slöjd/);
  });

  it("follows the lesson that is ticked, and the one that is opened", async () => {
    const user = userEvent.setup();
    const region = await showSlojdBeside();
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toMatch(/^timetable\.besideTitle\(Slöjd/);
    fireEvent.keyDown(cardOf(document.body, "Musik"), { key: "Enter", shiftKey: true });
    await waitFor(() => expect(within(screen.getByRole("complementary", { name: "timetable.besideLabel" })).getByRole("heading", { level: 2 }).textContent).toMatch(/^timetable\.besideTitle\(Musik/));
    // Musik has a room, so it has a week for it.
    expect(within(screen.getByRole("complementary", { name: "timetable.besideLabel" })).getAllByRole("heading", { level: 3 })).toHaveLength(3);
    await user.click(cardOf(document.body, "Matematik"));
    await screen.findByRole("dialog");
    // The dialog is modal, so the page behind it is hidden from the tree (and so the view beside the board): its title is read from the page.
    await waitFor(() => expect(document.querySelector('aside[aria-label="timetable.besideLabel"] h2')?.textContent).toMatch(/^timetable\.besideTitle\(Matematik/));
  });

  it("is shown from the lesson's own dialog, which closes, and nothing is written", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const drawn = cardOf(document.body, "Slöjd");
    fireEvent.pointerDown(drawn, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    await user.click(await screen.findByRole("button", { name: "timetable.besideShow" }));
    const region = await besideRegion();
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toMatch(/^timetable\.besideTitle\(Slöjd/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("closes with its button, and the board is as it was", async () => {
    const user = userEvent.setup();
    const region = await showSlojdBeside();
    await user.click(within(region).getByRole("button", { name: "timetable.besideClose" }));
    expect(screen.queryByRole("complementary", { name: "timetable.besideLabel" })).toBeNull();
    expect(cardOf(document.body, "Slöjd")).toBeTruthy();
  });

  it("lets go of a lesson that was ticked in a week beside the board and that the board does not show, when the view is closed, and keeps one that it shows", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await filterTo("4.1");
    await boardKeysCame();
    // Slöjd is 5.1's: it is in Karin's week and not on the board, which is filtered to 4.1.
    expect(subjectsOnScreen()).not.toContain("Slöjd");
    fireEvent.keyDown(cardOf(document.body, "Idrott"), { key: "b" });
    let region = await besideRegion();
    fireEvent.keyDown(cardOf(region, "Slöjd"), { key: "Enter", shiftKey: true });
    expect(await screen.findByText(/timetable\.bulkSelected\(1\)/)).toBeInTheDocument();
    await user.click(within(region).getByRole("button", { name: "timetable.besideClose" }));
    await waitFor(() => expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull());
    // A lesson the board shows is as ticked as it was.
    fireEvent.keyDown(cardOf(document.body, "Idrott"), { key: "b" });
    region = await besideRegion();
    fireEvent.keyDown(cardOf(document.body, "Idrott"), { key: "Enter", shiftKey: true });
    expect(await screen.findByText(/timetable\.bulkSelected\(1\)/)).toBeInTheDocument();
    await user.click(within(region).getByRole("button", { name: "timetable.besideClose" }));
    expect(screen.queryByRole("complementary", { name: "timetable.besideLabel" })).toBeNull();
    expect(screen.getByText(/timetable\.bulkSelected\(1\)/)).toBeInTheDocument();
  });

  it("is not there until a lesson is shown beside the board: nothing is fetched or drawn for it", async () => {
    render(<TimetablePage />);
    await boardKeysCame();
    expect(screen.queryByRole("complementary", { name: "timetable.besideLabel" })).toBeNull();
  });
});

/*
 * A lesson in the view beside the board is written by the board's own paths (E8, the review of #652): the page hands the three weeks the same functions it hands the board, and
 * what holds that is these, one for each of them. A week that was handed a path of its own (a write that skips the question of a move across classes, a check that says yes, a refusal
 * that says nothing, a drop on the tray that parks nothing) would still pass a drag that nothing stands in the way of.
 */
describe("what a lesson does in the view beside the board is what it does on the board (E8)", () => {
  const cardIn = (root: HTMLElement | Document, subject: string) =>
    within(root as HTMLElement).queryAllByRole("button").find((el) => el.textContent?.includes(subject))!;
  const besideOf = async (subject: string) => {
    render(<TimetablePage />);
    await boardKeysCame();
    fireEvent.keyDown(cardIn(document.body, subject), { key: "b" });
    const region = await screen.findByRole("complementary", { name: "timetable.besideLabel" });
    // The keys of the board are a piece the grid fetches: each of the weeks has them a moment after it is drawn.
    await waitFor(() => expect(region.querySelectorAll("[data-board-status]")).toHaveLength(region.querySelectorAll("h3").length));
    await act(async () => {});
    return region;
  };
  const dragFrom = (card: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) => {
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: from.x, clientY: from.y });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: to.x, clientY: to.y });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: to.x, clientY: to.y });
  };

  it("asks what the board asks of a move that lands on more than one class, and writes nothing until it is answered", async () => {
    const region = await besideOf("Matematik");
    dragFrom(cardIn(region, "Matematik"), { x: 100, y: 60 }, { x: 200, y: 60 });
    expect(await screen.findByText("timetable.sharedMoveTitle")).toBeInTheDocument();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it.each([["l"], ["p"], ["Delete"]])("does with %s what the board does: the same writes, in the same order", async (pressed) => {
    render(<TimetablePage />);
    await boardKeysCame();
    fireEvent.keyDown(cardIn(document.body, "Slöjd"), { key: pressed });
    const onTheBoard = noMutation.mutateAsync.mock.calls.map((call) => call[0]);
    expect(onTheBoard.length).toBeGreaterThan(0);
    cleanup();
    noMutation.mutateAsync.mockClear();
    const region = await besideOf("Slöjd");
    fireEvent.keyDown(cardIn(region, "Slöjd"), { key: pressed });
    expect(noMutation.mutateAsync.mock.calls.map((call) => call[0])).toEqual(onTheBoard);
  });

  it("refuses a drop on a time that is taken as the board does, with the nearest free times, and writes nothing", async () => {
    const region = await besideOf("Slöjd");
    // Monday 08:00 is Matematik's, with the same teacher (the board's own test of the same drag: "frees the slot a parked lesson remembers").
    dragFrom(cardIn(region, "Slöjd"), { x: 100, y: 260 }, { x: 100, y: 62 });
    expect(await screen.findByText("timetable.suggestTitle")).toBeInTheDocument();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("parks a lesson that is dropped on the tray, as the board does", async () => {
    const region = await besideOf("Slöjd");
    dragFrom(cardIn(region, "Slöjd"), { x: 100, y: 60 }, { x: 700, y: 100 });
    expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-slojd", isParked: true }));
  });

  it("ticks a lesson with Shift+Enter and opens its dialog on a click, as the board does", async () => {
    const region = await besideOf("Slöjd");
    fireEvent.keyDown(cardIn(region, "Slöjd"), { key: "Enter", shiftKey: true });
    expect(await screen.findByText(/timetable\.bulkSelected\(1\)/)).toBeInTheDocument();
    fireEvent.pointerDown(cardIn(region, "Slöjd"), { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});

/*
 * The view of the week the page opens on (E8): the overview when the combined view would be cut in more lanes than can be read on this screen, and a view the reader has chosen kept.
 * What defaultView says is held in timetable-helpers.test.ts; what is held here is that the page asks it, with the lanes of the lessons that are shown and the width of the screen it is on,
 * and draws what it answers (e2e/timetable-overview.smoke.spec.ts does the same in a browser at the widths themselves).
 */
describe("the view the page opens on (E8)", () => {
  /** A screen this wide: the page and the grid ask `(min-width: …px)` and `(max-width: …px)`. */
  const screenOf = (width: number) =>
    vi.stubGlobal("matchMedia", (query: string) => {
      const min = /min-width: (\d+)px/.exec(query);
      const max = /max-width: (\d+)px/.exec(query);
      return { matches: (min ? width >= Number(min[1]) : true) && (max ? width <= Number(max[1]) : true), media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
    });
  /** Lessons that stand at the same time on a Monday, one for each of these classes: as many lanes as there are classes. */
  const together = (classes: number) => ["g-ma1", "g-ma2", "g-42", "g-51"].slice(0, classes).map((group, index) => lesson(`l-lane${index}`, "s-ma", group, "08:00", { teacherId: `t-lane${index}` }));
  const viewBox = () => screen.getByRole("combobox", { name: "timetable.viewLabel" });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("is the overview from 1024 px when the combined view would need more than three lanes, and a grid of rows", async () => {
    state.lessons = together(4);
    screenOf(1280);
    render(<TimetablePage />);
    expect(await screen.findByRole("grid", { name: /overviewLabel/ })).toBeInTheDocument();
    expect(viewBox()).toHaveTextContent("timetable.viewOverview");
    expect(screen.getByRole("combobox", { name: "timetable.viewPerLabel" })).toBeInTheDocument();
  });

  it("is the board at three lanes from 1024 px, and the overview at three lanes from 768 to 1023 px", async () => {
    state.lessons = together(3);
    screenOf(1024);
    const wide = render(<TimetablePage />);
    expect(await screen.findAllByRole("button", { name: /Matematik/ })).not.toHaveLength(0);
    expect(screen.queryByRole("grid", { name: /overviewLabel/ })).toBeNull();
    expect(viewBox()).toHaveTextContent("timetable.viewCombined");
    wide.unmount();
    screenOf(1023);
    render(<TimetablePage />);
    expect(await screen.findByRole("grid", { name: /overviewLabel/ })).toBeInTheDocument();
  });

  it("is the board under 768 px, whatever the school (the board shows one day there)", async () => {
    state.lessons = together(4);
    screenOf(767);
    // The board shows today's weekday on a phone, and these lessons are on a Monday: the date is a Monday, and only the date is faked (the waits below run on real timers).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 7, 9, 0));
    render(<TimetablePage />);
    expect(await screen.findAllByRole("button", { name: /Matematik/ })).not.toHaveLength(0);
    expect(screen.queryByRole("grid", { name: /overviewLabel/ })).toBeNull();
    expect(viewBox()).toHaveTextContent("timetable.viewCombined");
  });

  it("keeps the view the reader chose, and has no second choice (class, teacher, room) on the board", async () => {
    state.lessons = together(4);
    screenOf(1280);
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    await user.click(viewBox());
    await user.click(await screen.findByRole("option", { name: "timetable.viewCombined" }));
    await waitFor(() => expect(screen.queryByRole("grid", { name: /overviewLabel/ })).toBeNull());
    expect(screen.queryByRole("combobox", { name: "timetable.viewPerLabel" })).toBeNull();
    expect(await screen.findAllByRole("button", { name: /Matematik/ })).not.toHaveLength(0);
  });

  it("clears the lessons that are ticked when the view is changed, and when class, teacher or room is", async () => {
    state.lessons = together(4);
    screenOf(1280);
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    document.querySelector<HTMLElement>("[data-lesson-id][data-r]")!.focus();
    await user.keyboard(" ");
    expect(await screen.findByText(/timetable\.bulkSelected/)).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "timetable.viewPerLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewByTeacher" }));
    await waitFor(() => expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull());
    // and when the view itself is changed
    await user.click(screen.getByRole("combobox", { name: "timetable.viewPerLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewByGroup" }));
    document.querySelector<HTMLElement>("[data-lesson-id][data-r]")!.focus();
    await user.keyboard(" ");
    expect(await screen.findByText(/timetable\.bulkSelected/)).toBeInTheDocument();
    await user.click(viewBox());
    await user.click(await screen.findByRole("option", { name: "timetable.viewCombined" }));
    await waitFor(() => expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull());
  });

  it("shows the lessons the filters let through and no others", async () => {
    state.lessons = together(4);
    screenOf(1280);
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    expect(screen.getAllByRole("rowheader")).toHaveLength(4);
    // One class's week is one lane, so the page opens on the board for it: the reader asks for the overview.
    await filterTo("5.1");
    await user.click(viewBox());
    await user.click(await screen.findByRole("option", { name: "timetable.viewOverview" }));
    await screen.findByRole("grid", { name: /overviewLabel/ });
    expect(screen.getAllByRole("rowheader")).toHaveLength(1);
  });

  it("opens no editor from a block for a reader who may only read, and opens one for an administrator", async () => {
    state.lessons = together(4);
    screenOf(1280);
    const user = userEvent.setup();
    const reader = render(
      <ProfileProvider profile={{} as Profile} school={null} readOnly>
        <TimetablePage />
      </ProfileProvider>,
    );
    await screen.findByRole("grid", { name: /overviewLabel/ });
    await user.click(document.querySelector<HTMLElement>("[data-lesson-id][data-r]")!);
    // The editor is a piece fetched when it is first wanted: what is waited for is the time it takes to arrive, which the administrator's click below shows to be short.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(screen.queryByRole("dialog")).toBeNull();
    reader.unmount();
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    await user.click(document.querySelector<HTMLElement>("[data-lesson-id][data-r]")!);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
  it("shows a reader the weeks beside the board as weeks to read: no keys of the board in them", async () => {
    state.lessons = together(4);
    screenOf(1280);
    render(
      <ProfileProvider profile={{} as Profile} school={null} readOnly>
        <TimetablePage />
      </ProfileProvider>,
    );
    await screen.findByRole("grid", { name: /overviewLabel/ });
    fireEvent.keyDown(document.querySelector<HTMLElement>("[data-lesson-id][data-r]")!, { key: "b" });
    const region = await screen.findByRole("complementary", { name: "timetable.besideLabel" });
    // The keys of the board are a piece the grid fetches once it is editable: what is waited for is the time it takes to arrive.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(region.querySelector("[data-lesson-id]")).not.toBeNull();
    expect(region.querySelector("[data-board-status]")).toBeNull();
  });
});

/*
 * A proposal in view while the overview would be shown (E8, g648 F6), and a parallel block in the overview (g648 F7).
 *
 * The proposals of Byt plats, Gör plats and Lägg det som går are drawn by the board's own layer (components/schedule/board-behind.tsx) and by no other view of the week, and the overview is the
 * page's opening view for most schools: a school that opened on it and asked for a proposal was given one it could not see. The page shows the board while one is in view, and the reader's
 * own view comes back when it is taken in or thrown away; a view the reader chose is not changed by it.
 * A block is one block in the overview, as on the board: a press on one lesson of it is a press on the block.
 */
describe("a proposal in view, and a block, in the overview (E8)", () => {
  const screenOf = (width: number) =>
    vi.stubGlobal("matchMedia", (query: string) => {
      const min = /min-width: (\d+)px/.exec(query);
      const max = /max-width: (\d+)px/.exec(query);
      return { matches: (min ? width >= Number(min[1]) : true) && (max ? width <= Number(max[1]) : true), media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
    });
  /** Lessons at the same time on a Monday, one for each class: as many lanes as there are classes. */
  const together = (classes: number) => ["g-ma1", "g-ma2", "g-42", "g-51"].slice(0, classes).map((group, index) => lesson(`l-lane${index}`, "s-ma", group, "08:00", { teacherId: `t-lane${index}` }));
  const viewBox = () => screen.getByRole("combobox", { name: "timetable.viewLabel" });
  const overview = () => screen.queryByRole("grid", { name: /overviewLabel/ });
  const fillProposal = {
    academicYearId: "y-1",
    answeredBy: "FILL" as const,
    basis: "a".repeat(32),
    asked: 1,
    placed: [{ key: "k1", postId: "p", studentGroupId: "g-41", subjectId: "s-ma", teacherId: "t-1", minutes: 60, lessonId: null, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: true }],
    left: [],
    moved: [],
    truncated: false,
  };
  const swapProposal: SwapProposal = {
    id: "p-1",
    kind: "MAKE_ROOM",
    moves: [{ lessonId: "l-lane0", from: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }, to: { dayOfWeek: 2, startMinutes: 600, endMinutes: 660 } }],
    parallels: [],
    external: [],
    hard: [],
    soft: [],
    lessons: [{ id: "l-lane0", subjectName: "Matematik", groupName: "4ma1", teacherId: null, coTeacherId: null, roomId: null, isLocked: false }],
    removedCalendarLessons: 0,
    levels: { "l-lane0": 0 },
    depth: 0,
  };
  afterEach(() => {
    fillPreview.set(null);
    swapPreview.set(null);
    vi.unstubAllGlobals();
  });

  it("Lägg det som går: the board is shown, and draws the proposal, while it is in view; the overview is back when it is thrown away", async () => {
    state.lessons = together(4);
    screenOf(1280);
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    act(() => fillPreview.set({ proposal: fillProposal, labels: new Map([["k1", "Matte 4.1"]]) }));
    await waitFor(() => expect(overview()).toBeNull());
    await waitFor(() => expect(document.querySelectorAll("[data-fill-box]")).toHaveLength(1));
    expect(viewBox()).toHaveTextContent("timetable.viewCombined");
    act(() => fillPreview.set(null));
    expect(await screen.findByRole("grid", { name: /overviewLabel/ })).toBeInTheDocument();
    expect(viewBox()).toHaveTextContent("timetable.viewOverview");
  });

  it("Byt plats and Gör plats: the same, with the board's layer of the swap", async () => {
    state.lessons = together(4);
    screenOf(1280);
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    act(() => swapPreview.set(swapProposal));
    await waitFor(() => expect(overview()).toBeNull());
    await waitFor(() => expect(document.querySelector("[data-swap-box]")).not.toBeNull());
    expect(viewBox()).toHaveTextContent("timetable.viewCombined");
    act(() => swapPreview.set(null));
    expect(await screen.findByRole("grid", { name: /overviewLabel/ })).toBeInTheDocument();
  });

  it("counts the lanes from lessons that have been read: a read that failed counts none, and the retry that succeeds opens on the overview", async () => {
    state.lessons = undefined;
    state.lessonsFailed = true;
    screenOf(1280);
    const view = render(<TimetablePage />);
    await screen.findAllByText(/timetable\.loadFailed/);
    state.lessons = together(4);
    state.lessonsFailed = false;
    view.rerender(<TimetablePage />);
    expect(await screen.findByRole("grid", { name: /overviewLabel/ })).toBeInTheDocument();
    expect(viewBox()).toHaveTextContent("timetable.viewOverview");
  });

  it("counts the lanes again for another year, and for a teacher filter and a room filter: the lanes are those of what is shown", async () => {
    // Four lessons at one time, the first Karin's and in A1, the others Nils's and in Verkstaden: four lanes, and one for Karin and for A1.
    const four = () =>
      ["g-ma1", "g-ma2", "g-42", "g-51"].map((group, index) => lesson(`l-lane${index}`, "s-ma", group, "08:00", { teacherId: index === 0 ? "t-1" : "t-2", roomId: index === 0 ? "r-sal" : "r-verkstad" }));
    for (const filter of [() => filterToTeacher("Karin Ek"), () => filterToRoom("A1")]) {
      cleanup();
      window.history.replaceState({}, "", "/");
      state.lessons = four();
      screenOf(1280);
      render(<TimetablePage />);
      await screen.findByRole("grid", { name: /overviewLabel/ });
      await filter();
      await waitFor(() => expect(overview()).toBeNull());
      expect(viewBox()).toHaveTextContent("timetable.viewCombined");
    }
    // Next year has one lane: the year is not the week that was counted.
    cleanup();
    window.history.replaceState({}, "", "/");
    state.lessons = together(4);
    planning.successor = { id: "y-2", name: "2027/28", isActive: false, predecessorId: "y-1", startDate: "2027-08-16", endDate: "2028-06-09" };
    state.nextLessons = [{ ...lesson("l-next", "s-ma", "g-ma1", "08:00"), academicYearId: "y-2" }];
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    await userEvent.setup().click(screen.getByRole("button", { name: "planningYear.optionNext(2027/28)" }));
    await waitFor(() => expect(overview()).toBeNull());
    expect(viewBox()).toHaveTextContent("timetable.viewCombined");
  });

  it("does not change the view the reader chose: it comes back as it was, and is what the selector holds once the proposal is gone", async () => {
    state.lessons = together(4);
    screenOf(1280);
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findByRole("grid", { name: /overviewLabel/ });
    // One class's week is one lane (the page opens on the board for it), and the reader asks for the overview.
    await filterTo("5.1");
    await user.click(viewBox());
    await user.click(await screen.findByRole("option", { name: "timetable.viewOverview" }));
    await screen.findByRole("grid", { name: /overviewLabel/ });
    act(() => fillPreview.set({ proposal: fillProposal, labels: new Map([["k1", "Matte 4.1"]]) }));
    await waitFor(() => expect(overview()).toBeNull());
    act(() => fillPreview.set(null));
    expect(await screen.findByRole("grid", { name: /overviewLabel/ })).toBeInTheDocument();
    expect(viewBox()).toHaveTextContent("timetable.viewOverview");
  });

  it("changes nothing for a page that is on the board, or on Per resurs, which has its own layer of Lägg det som går", async () => {
    state.lessons = together(3);
    screenOf(1280);
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    act(() => fillPreview.set({ proposal: fillProposal, labels: new Map([["k1", "Matte 4.1"]]) }));
    await waitFor(() => expect(document.querySelectorAll("[data-fill-box]")).toHaveLength(1));
    expect(overview()).toBeNull();
    await user.click(viewBox());
    await user.click(await screen.findByRole("option", { name: "timetable.viewResources" }));
    await waitFor(() => expect(viewBox()).toHaveTextContent("timetable.viewResources"));
    expect(overview()).toBeNull();
  });

  describe("a parallel block (Block i schemat)", () => {
    // The first two of the four classes' lessons are one block (a card of two on the board): 4 lanes before the blocks have been read and 3 after.
    const blockOfTwo = () => {
      state.lessons = together(4);
      state.requirements = [
        { id: "r-1", studentGroupId: "g-ma1", subjectId: "s-ma", blockId: "b-1" },
        { id: "r-2", studentGroupId: "g-ma2", subjectId: "s-ma", blockId: "b-1" },
      ];
      blockNames.read.mockReset();
      blockNames.read.mockResolvedValue({ data: [{ id: "b-1", academicYearId: "y-1", name: "Språkval åk 4" }], error: null });
    };
    const showPage = () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <QueryClientProvider client={client}>
          <TimetablePage />
        </QueryClientProvider>,
      );
    };
    /** The blocks are read after the lessons and the requirements: the page is waited on until they are in. */
    const blocksRead = async () => {
      await waitFor(() => expect(blockNames.read).toHaveBeenCalled());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
    };

    it("does not turn the page that opened on the overview into the board when the blocks, read after it, make the lanes fewer", async () => {
      blockOfTwo();
      screenOf(1280);
      showPage();
      await screen.findByRole("grid", { name: /overviewLabel/ });
      await blocksRead();
      expect(overview()).not.toBeNull();
      expect(viewBox()).toHaveTextContent("timetable.viewOverview");
    });

    it("counts again for other filters: the school's lanes are the lanes of what is shown", async () => {
      blockOfTwo();
      screenOf(1280);
      showPage();
      await screen.findByRole("grid", { name: /overviewLabel/ });
      await blocksRead();
      await filterTo("5.1");
      await waitFor(() => expect(overview()).toBeNull());
      expect(viewBox()).toHaveTextContent("timetable.viewCombined");
    });

    it("is ticked as one block: Space on one lesson of it ticks the card, every lesson of it is marked, and the bar counts the block's lessons", async () => {
      blockOfTwo();
      screenOf(1280);
      showPage();
      await screen.findByRole("grid", { name: /overviewLabel/ });
      await blocksRead();
      const user = userEvent.setup();
      const bar = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!;
      bar("l-lane1").focus();
      await user.keyboard(" ");
      await waitFor(() => expect(bar("l-lane0").getAttribute("aria-label")).toMatch(/overviewSelected$/));
      expect(bar("l-lane1").getAttribute("aria-label")).toMatch(/overviewSelected$/);
      expect(bar("l-lane2").getAttribute("aria-label")).not.toMatch(/overviewSelected/);
      expect(await screen.findByText(/timetable\.bulkSelected\(2\)/)).toBeInTheDocument();
      // Space again takes the block off, and a lesson that is in no block is ticked alone.
      await user.keyboard(" ");
      await waitFor(() => expect(bar("l-lane0").getAttribute("aria-label")).not.toMatch(/overviewSelected/));
      bar("l-lane2").focus();
      await user.keyboard(" ");
      expect(await screen.findByText(/timetable\.bulkSelected\(1\)/)).toBeInTheDocument();
    });

    it("is a lesson while a filter leaves one lesson of it in view, as on the board: Space ticks it alone, and the count is that lesson's", async () => {
      blockOfTwo();
      screenOf(1280);
      showPage();
      await screen.findByRole("grid", { name: /overviewLabel/ });
      await blocksRead();
      const user = userEvent.setup();
      // 4ma1 shows l-lane0 of the block (its other lesson, l-lane1, is 4ma2's) and a lesson of its own.
      await filterTo("4ma1");
      await user.click(viewBox());
      await user.click(await screen.findByRole("option", { name: "timetable.viewOverview" }));
      await screen.findByRole("grid", { name: /overviewLabel/ });
      expect(document.querySelector('[data-lesson-id="l-lane1"]')).toBeNull();
      document.querySelector<HTMLElement>('[data-lesson-id="l-lane0"]')!.focus();
      await user.keyboard(" ");
      expect(await screen.findByText(/timetable\.bulkSelected\(1\)/)).toBeInTheDocument();
    });

    it("is drawn in the weeks beside the board as the board draws it: one card for a parallel block", async () => {
      blockOfTwo();
      // The two lessons of the block are the same teacher's here, so that one week holds both.
      state.lessons = (state.lessons as ReturnType<typeof together>).map((l) => (l.id === "l-lane1" ? { ...l, teacherId: "t-lane0" } : l));
      screenOf(1280);
      showPage();
      await screen.findByRole("grid", { name: /overviewLabel/ });
      await blocksRead();
      fireEvent.keyDown(document.querySelector<HTMLElement>('[data-lesson-id="l-lane2"]')!, { key: "b" });
      const user = userEvent.setup();
      expect(await screen.findByRole("complementary", { name: "timetable.besideLabel" })).toBeInTheDocument();
      // Not the block's lessons: l-lane2 is in no block. A lesson of the block is followed instead, and the week of its teacher holds the block as one card.
      fireEvent.keyDown(document.querySelector<HTMLElement>('[data-lesson-id="l-lane0"]')!, { key: "b" });
      await waitFor(() => expect(document.querySelector('aside [data-lesson-id="block:l-lane0"]')).not.toBeNull());
      expect(document.querySelector('aside [data-lesson-id="l-lane1"]')).toBeNull();
      expect(user).toBeTruthy();
    });

    it("is opened as one block: a click on one lesson of it opens the block's dialog", async () => {
      blockOfTwo();
      screenOf(1280);
      showPage();
      await screen.findByRole("grid", { name: /overviewLabel/ });
      await blocksRead();
      await userEvent.setup().click(document.querySelector<HTMLElement>('[data-lesson-id="l-lane1"]')!);
      expect(await screen.findByRole("dialog")).toHaveTextContent("Språkval åk 4");
    });
  });
});

/*
 * WHAT THE PAGE SHOWS, AS AN ADDRESS, AND WHAT THE CARDS ARE COLOURED BY (E8 PR 3). A copied address opens the same views (lib/timetable-address.ts holds the shape of it, use-timetable-address.test.tsx the
 * hook): here it is held that the page opens on what it says, writes what the reader chooses back to it, lets go of what the school no longer has, and colours the cards by the mode it names.
 */
describe("the address and the colour of the cards (E8 PR 3)", () => {
  const at = (search: string) => window.history.replaceState({}, "", `/sv/admin/timetable${search}`);
  const viewBox = () => screen.getByRole("combobox", { name: "timetable.viewLabel" });
  const colourBox = () => screen.getByRole("combobox", { name: "timetable.colourLabel" });
  /** The colour a card's left border has, in the form the browser reads it back in. */
  const normalised = (colour: string) => {
    const probe = document.createElement("div");
    probe.style.borderLeftColor = colour;
    return probe.style.borderLeftColor;
  };
  const borderOf = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!.style.borderLeftColor;
  afterEach(() => {
    at("");
    router.search = null;
    vi.unstubAllGlobals();
  });

  it("opens on the view the address names, and what it is per, with the colour it names", async () => {
    at("?view=resources&per=teacher&color=teacher");
    render(<TimetablePage />);
    await waitFor(() => expect(viewBox()).toHaveTextContent("timetable.viewResources"));
    expect(screen.getByRole("combobox", { name: "timetable.viewPerLabel" })).toHaveTextContent("timetable.viewByTeacher");
    expect(colourBox()).toHaveTextContent("timetable.colourTeacher");
  });

  it("opens on the filters the address names, and shows what they let through", async () => {
    at("?teacher=t-2");
    render(<TimetablePage />);
    await waitFor(() => expect(subjectsOnScreen()).toEqual(["Matematik"]));
    // The teacher is t-2's only lesson (l-ma2, 4ma2's matematik): the others are not on the board.
    expect(subjectsOnScreen()).not.toContain("Slöjd");
  });

  it("lets go of a teacher that is no teacher: a pupil's id, which the school has but the teacher filter does not offer, is not kept in the address", async () => {
    state.people = [...PEOPLE, pupil("p-gus", "Gus", "g-71")];
    at("?teacher=p-gus&view=board");
    render(<TimetablePage />);
    await waitFor(() => expect(window.location.search).toBe("?view=board"));
    // Nothing was filtered away by it.
    expect(subjectsOnScreen()).toEqual(expect.arrayContaining(["Matematik", "Slöjd", "Musik"]));
  });

  it("starts over when the menu's row for this page is pressed: the navigation to the route with no parameters is no write of the page's, and the page takes the defaults, so that the address and the page agree (g653 F3)", async () => {
    at("?view=overview&per=teacher&color=teacher");
    planning.keepInAddress.mockClear();
    const view = render(<TimetablePage />);
    await waitFor(() => expect(colourBox()).toHaveTextContent("timetable.colourTeacher"));
    expect(viewBox()).toHaveTextContent("timetable.viewOverview");
    // The year is not asked to go back into an address before there has been a navigation (the first answer of the router is not one).
    expect(planning.keepInAddress).not.toHaveBeenCalled();
    // Next does a soft navigation to the page's own route: the address is empty, the page is not drawn again, and the router's search changes.
    window.history.pushState({}, "", "/sv/admin/timetable");
    router.search = new URLSearchParams("");
    view.rerender(<TimetablePage />);
    await waitFor(() => expect(colourBox()).toHaveTextContent("timetable.colourSubject"));
    expect(viewBox()).not.toHaveTextContent("timetable.viewOverview");
    expect(window.location.search).toBe("");
    // The year the page goes on working on is put back into the address by the hook that owns it (g657 F3): asked once, after the page has taken the address.
    expect(planning.keepInAddress).toHaveBeenCalledTimes(1);
    // A copy of the address now opens what the page shows: the defaults.
    cleanup();
    render(<TimetablePage />);
    await waitFor(() => expect(colourBox()).toHaveTextContent("timetable.colourSubject"));
  });

  it("does not start over for the page's own writes: the router tells the watcher of each, and the choices stay", async () => {
    const user = userEvent.setup();
    const view = render(<TimetablePage />);
    await user.click(await screen.findByRole("combobox", { name: "timetable.colourLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.colourRoom" }));
    await waitFor(() => expect(window.location.search).toBe("?color=room"));
    // The router sees the page's replaceState and says so (a new search object each time it changes).
    router.search = new URLSearchParams("color=room");
    view.rerender(<TimetablePage />);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(colourBox()).toHaveTextContent("timetable.colourRoom");
    expect(window.location.search).toBe("?color=room");
  });

  it("opens the view beside the board on the lesson the address follows, and does not take the page's focus to it", async () => {
    at("?beside=l-slojd");
    render(<TimetablePage />);
    const region = await screen.findByRole("complementary", { name: "timetable.besideLabel" });
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toMatch(/^timetable\.besideTitle\(Slöjd/);
    expect(region.contains(document.activeElement)).toBe(false);
  });

  it("closes the view beside the board when the lesson it follows is removed, and takes the lesson out of the address, so that it does not come back with the year (g652 F11)", async () => {
    at("?beside=l-slojd");
    const view = render(<TimetablePage />);
    await screen.findByRole("complementary", { name: "timetable.besideLabel" });
    state.lessons = (state.lessons ?? []).filter((candidate) => (candidate as { id: string }).id !== "l-slojd");
    view.rerender(<TimetablePage />);
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "timetable.besideLabel" })).toBeNull());
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("writes what the reader chooses to the address, and what they put back to what it was", async () => {
    at("?year=y-1");
    const user = userEvent.setup();
    render(<TimetablePage />);
    await filterTo("5.1");
    await waitFor(() => expect(window.location.search).toBe("?year=y-1&group=g-51"));
    await user.click(colourBox());
    await user.click(await screen.findByRole("option", { name: "timetable.colourRoom" }));
    await waitFor(() => expect(window.location.search).toBe("?year=y-1&group=g-51&color=room"));
    await user.click(viewBox());
    await user.click(await screen.findByRole("option", { name: "timetable.viewOverview" }));
    await waitFor(() => expect(window.location.search).toContain("view=overview"));
    await user.click(colourBox());
    await user.click(await screen.findByRole("option", { name: "timetable.colourSubject" }));
    await waitFor(() => expect(window.location.search).not.toContain("color="));
  });

  it("lets go of a class, a teacher, a room and a lesson that the school does not have, and takes them out of the address", async () => {
    at("?group=g-nobody&teacher=t-nobody&room=r-nobody&beside=l-nobody&view=board");
    render(<TimetablePage />);
    await waitFor(() => expect(window.location.search).toBe("?view=board"));
    expect(screen.queryByRole("complementary", { name: "timetable.besideLabel" })).toBeNull();
    // Nothing was filtered away by them: every subject of the school is on the board.
    expect(subjectsOnScreen()).toEqual(expect.arrayContaining(["Matematik", "Slöjd", "Musik"]));
  });

  it("colours the cards by the teacher or the room in the mode that is chosen, with the colours of the palette, the same for the same teacher", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    const bySubject = [borderOf("l-ma1"), borderOf("l-ma2")];
    await user.click(colourBox());
    await user.click(await screen.findByRole("option", { name: "timetable.colourTeacher" }));
    await waitFor(() => expect(borderOf("l-ma1")).toBe(normalised(paletteColour("t-1"))));
    // l-ma1 and l-slojd are the same teacher's (t-1); l-ma2 is t-2's.
    expect(borderOf("l-slojd")).toBe(normalised(paletteColour("t-1")));
    expect(borderOf("l-ma2")).toBe(normalised(paletteColour("t-2")));
    expect([borderOf("l-ma1"), borderOf("l-ma2")]).not.toEqual(bySubject);
    await user.click(colourBox());
    await user.click(await screen.findByRole("option", { name: "timetable.colourRoom" }));
    await waitFor(() => expect(borderOf("l-ma2")).toBe(normalised(paletteColour("r-sal"))));
    // A lesson with no room has the neutral colour, not a room's.
    expect(borderOf("l-ma1")).not.toBe(normalised(paletteColour("r-sal")));
  });

  it("names in the key only the teachers whose lessons are on screen: a filter takes the others out of it", async () => {
    at("?color=teacher&teacher=t-2");
    render(<TimetablePage />);
    const key = await screen.findByRole("region", { name: "timetable.colourKeyTeacher" });
    expect(within(key).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["N. Berg"]);
  });

  it("says in words which colour is whose, in a key that comes with the first mode that is not the subject's, and has none for the subject's", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findAllByRole("button", { name: /Matematik/ });
    expect(screen.queryByRole("region", { name: /timetable\.colourKey/ })).toBeNull();
    await user.click(colourBox());
    await user.click(await screen.findByRole("option", { name: "timetable.colourTeacher" }));
    const key = await screen.findByRole("region", { name: "timetable.colourKeyTeacher" });
    expect(within(key).getAllByRole("listitem").length).toBeGreaterThanOrEqual(2);
    await user.click(colourBox());
    await user.click(await screen.findByRole("option", { name: "timetable.colourSubject" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /timetable\.colourKey/ })).toBeNull());
  });
});

describe("marking many on the board (E5b)", () => {
  const card = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!;
  const marked = (count: number) => screen.findByText(`timetable.bulkSelected(${count})`);

  it("marks the day's lessons from its name in the header, and unmarks them with the next press", async () => {
    render(<TimetablePage />);
    const monday = await screen.findByRole("button", { name: "boardKeys.dayAll(days.1)" });
    expect(monday).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(monday);
    expect(await marked(LESSONS.length)).toBeInTheDocument();
    expect(monday).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(monday);
    await waitFor(() => expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull());
  });

  it("marks the rest of the day when only some of it is marked, and unmarks only when every lesson of it is (g683)", async () => {
    const { container } = render(<TimetablePage />);
    const monday = await screen.findByRole("button", { name: "boardKeys.dayAll(days.1)" });
    fireEvent.keyDown(card(container, "l-ma1"), { key: "Enter", shiftKey: true });
    expect(await marked(1)).toBeInTheDocument();
    fireEvent.click(monday);
    expect(await marked(LESSONS.length)).toBeInTheDocument();
    fireEvent.click(monday);
    await waitFor(() => expect(screen.queryByText(/timetable\.bulkSelected/)).toBeNull());
  });

  it("marks all the view shows with Ctrl+A on the board, and only what a filter leaves", async () => {
    const { container } = render(<TimetablePage />);
    await screen.findByRole("button", { name: "boardKeys.dayAll(days.1)" });
    // The day's name is drawn in the commit that brings the board's keyboard, and the listener goes up in that commit's effects: a chord
    // pressed in between is nobody's, and no wait for the bar brings it back (the Web job was red on 2026-12-12).
    await boardKeysCame();
    fireEvent.keyDown(card(container, "l-slojd"), { key: "a", ctrlKey: true });
    expect(await marked(LESSONS.length)).toBeInTheDocument();
  });

  it("marks all of every board in the view per resource", async () => {
    const user = userEvent.setup();
    const { container } = render(<TimetablePage />);
    await screen.findByRole("button", { name: "boardKeys.dayAll(days.1)" });
    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewResources" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "boardKeys.dayAll(days.1)" }).length).toBeGreaterThan(1));
    await boardKeysCame();
    fireEvent.keyDown(card(container, "l-slojd"), { key: "a", ctrlKey: true });
    expect(await marked(LESSONS.length)).toBeInTheDocument();
  });

  it("adds the view's other lessons of the marked lessons' subjects", async () => {
    const { container } = render(<TimetablePage />);
    await screen.findByRole("button", { name: "boardKeys.dayAll(days.1)" });
    fireEvent.keyDown(card(container, "l-ma1"), { key: "Enter", shiftKey: true });
    expect(await marked(1)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "timetable.bulkSameSubject" }));
    expect(await marked(2)).toBeInTheDocument();
    // A second press adds nothing and takes nothing away.
    fireEvent.click(screen.getByRole("button", { name: "timetable.bulkSameSubject" }));
    expect(await marked(2)).toBeInTheDocument();
  });

  it("lists the lessons the board shows and no other: a parked lesson is in the tray, not in the list (g683)", async () => {
    state.lessons = LESSONS.map((l) => (l.id === "l-ma1" ? { ...l, isParked: true } : l));
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findByRole("button", { name: "boardKeys.dayAll(days.1)" });
    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewList" }));
    const table = await screen.findByRole("table", { name: "lessonList.caption" });
    // The header row and one row for each lesson that is not parked.
    expect(within(table).getAllByRole("row")).toHaveLength(LESSONS.length);
    fireEvent.click(screen.getByRole("checkbox", { name: `lessonList.markAll(${LESSONS.length - 1})` }));
    expect(await marked(LESSONS.length - 1)).toBeInTheDocument();
  });

  it("shows the view's lessons as a list when that view is chosen, marks them into the same bar, and has no button there for the subject", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await screen.findByRole("button", { name: "boardKeys.dayAll(days.1)" });
    await user.click(screen.getByRole("combobox", { name: "timetable.viewLabel" }));
    await user.click(await screen.findByRole("option", { name: "timetable.viewList" }));
    expect(await screen.findByRole("table", { name: "lessonList.caption" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "timetable.viewPerLabel" })).toBeNull();
    expect(window.location.search).toContain("view=list");
    fireEvent.click(screen.getByRole("checkbox", { name: `lessonList.markAll(${LESSONS.length})` }));
    expect(await marked(LESSONS.length)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "timetable.bulkSameSubject" })).toBeNull();
  });
});

describe("a change from a week (E6-3)", () => {
  it("saves a change from a week through its own write, with the year the page shows, and not through the lesson's PATCH", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 60 });
    const dialog = await screen.findByRole("dialog");

    await user.click(within(dialog).getByRole("combobox", { name: "timetable.editFrom" }));
    await user.click((await screen.findAllByRole("option"))[2]!);
    await user.click(within(dialog).getByRole("button", { name: "common.save" }));

    // The third option is the second week offered: the lesson's first week is the whole lesson and is not offered.
    await waitFor(() => expect(splitSave.saveFrom).toHaveBeenCalledWith(expect.objectContaining({ lesson: expect.objectContaining({ id: "l-slojd" }), from: "2026-08-31" })));
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });
});

describe("the board by week and by period (E6-3)", () => {
  // A music lesson of the spring, and one that Karin holds on Tuesday 11:00 from January: neither runs in the autumn's first weeks.
  const spring = (id: string, dayOfWeek: number, startTime: string) => ({ ...lesson(id, "s-mu", "g-ma2", startTime), dayOfWeek, startDate: "2027-01-11" });
  const cardOf = (id: string) => document.querySelector(`[data-lesson-id="${id}"]`);
  const choose = async (from: string, to?: string) => {
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: from } });
    if (to) fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: to } });
  };

  beforeEach(() => {
    splitSave.saveFrom.mockClear();
    noMutation.mutateAsync.mockClear();
  });

  it("draws what runs in the week chosen, and the rest again when it is put away", async () => {
    state.lessons = [...LESSONS, spring("l-vt", 3, "13:00")];
    render(<TimetablePage />);
    expect(cardOf("l-vt")).not.toBeNull();
    await choose("2026-08-17");
    expect(cardOf("l-vt")).toBeNull();
    expect(cardOf("l-slojd")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: "2027-01-11" } });
    expect(cardOf("l-vt")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: "" } });
    expect(cardOf("l-vt")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    expect(cardOf("l-vt")).not.toBeNull();
    expect(screen.queryByRole("combobox", { name: "placementWeek.weeks.label" })).toBeNull();
  });

  it("moves a lesson dragged in a period for those weeks, judged on those weeks", async () => {
    // The spring's lesson stands where the drag goes: on the period's weeks nothing is in the way.
    state.lessons = [...LESSONS, spring("l-vt", 2, "11:00")];
    render(<TimetablePage />);
    await choose("2026-08-17", "2026-08-24");
    dragToTuesday("Slöjd");
    await waitFor(() => expect(splitSave.saveFrom).toHaveBeenCalledTimes(1));
    expect(splitSave.saveFrom).toHaveBeenCalledWith(
      expect.objectContaining({ lesson: expect.objectContaining({ id: "l-slojd" }), from: "2026-08-17", to: "2026-08-24", patch: expect.objectContaining({ dayOfWeek: 2, startTime: "11:00", endTime: "12:00" }) }),
    );
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("judges a period from its first day: a lesson that ends before it is in nobody's way", async () => {
    // Karin's Tuesday 11:00 in the autumn, over before the period in January.
    state.lessons = [...LESSONS, { ...lesson("l-ht", "s-mu", "g-ma2", "11:00"), dayOfWeek: 2, endDate: "2026-12-18" }];
    render(<TimetablePage />);
    await choose("2027-01-11", "2027-01-18");
    dragToTuesday("Slöjd");
    await waitFor(() => expect(splitSave.saveFrom).toHaveBeenCalledWith(expect.objectContaining({ from: "2027-01-11", to: "2027-01-18" })));
  });

  it("moves it for every week when the week is only looked at", async () => {
    render(<TimetablePage />);
    await choose("2026-08-17");
    dragToTuesday("Slöjd");
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-slojd", dayOfWeek: 2 })));
    expect(splitSave.saveFrom).not.toHaveBeenCalled();
  });

  it("says that P in a period sets the whole lesson aside, for every week (g684 F8)", async () => {
    noMutation.mutateAsync.mockResolvedValue({ id: "l-slojd" });
    toasts.success.mockClear();
    const { container } = render(<TimetablePage />);
    await choose("2026-08-17", "2026-08-24");
    fireEvent.keyDown(container.querySelector('[data-lesson-id="l-slojd"]')!, { key: "p" });
    await waitFor(() => expect(noMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: "l-slojd", isParked: true })));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith(expect.stringMatching(/^timetable\.parkedAll/)));
    expect(splitSave.saveFrom).not.toHaveBeenCalled();
  });

  it("says the day a parked lesson leaves without one before a rast, and nothing else the write says", async () => {
    noMutation.mutateAsync.mockResolvedValue({
      id: "l-slojd",
      warnings: [
        { code: "NO_LESSON_BEFORE_RAST", params: { className: "7A", day: 2, rast: "Rasten" } },
        { code: "BLOCK_SPLIT", params: { block: "Språkval" } },
      ],
    });
    toasts.warning.mockClear();
    const { container } = render(<TimetablePage />);
    await choose("2026-08-17");
    fireEvent.keyDown(container.querySelector('[data-lesson-id="l-slojd"]')!, { key: "p" });
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith(expect.stringMatching(/^timetable\.parked/), expect.anything()));
    const { description } = toasts.warning.mock.calls[0]![1] as { description: string };
    expect(description).toContain("NO_LESSON_BEFORE_RAST");
    expect(description).not.toContain("BLOCK_SPLIT");
  });

  it("says three of the days a parked lesson leaves without one before a rast, and counts the rest", async () => {
    const classes = ["7A", "7B", "7C", "7D", "7E", "8A", "8B", "8C", "9A", "9B"];
    noMutation.mutateAsync.mockResolvedValue({
      id: "l-slojd",
      warnings: classes.map((className) => ({ code: "NO_LESSON_BEFORE_RAST", params: { className, day: 2, rast: "Rasten" } })),
    });
    toasts.warning.mockClear();
    const { container } = render(<TimetablePage />);
    await choose("2026-08-17");
    fireEvent.keyDown(container.querySelector('[data-lesson-id="l-slojd"]')!, { key: "p" });
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith(expect.stringMatching(/^timetable\.parked/), expect.anything()));
    const { description } = toasts.warning.mock.calls[0]![1] as { description: string };
    expect(description.match(/NO_LESSON_BEFORE_RAST/g)).toHaveLength(3);
    expect(description).toContain("common.andMore(7)");
  });

  it("sets nothing aside in a period, and lays nothing in from the tray: the gateway cuts no parked lesson", async () => {
    state.lessons = [...LESSONS, { ...lesson("l-borta", "s-mu", "g-ma2", "14:00"), isParked: true }];
    toasts.error.mockClear();
    const { container } = render(<TimetablePage />);
    await choose("2026-08-17", "2026-08-24");
    const card = screen
      .queryAllByRole("button")
      .find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });
    expect(toasts.error).toHaveBeenCalledWith("timetable.periodNoTray");
    // From the tray onto the board, on the same grid maths: x=200 is Tuesday.
    toasts.error.mockClear();
    const parked = within(container.querySelector('[data-testid="lesson-tray"]') as HTMLElement).getByText(/Musik/);
    fireEvent.pointerDown(parked, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 60 });
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("timetable.periodNoTray"));
    expect(splitSave.saveFrom).not.toHaveBeenCalled();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it("opens no dialog for a parked lesson in a period, and says why once, at the press", async () => {
    state.lessons = [...LESSONS, { ...lesson("l-borta", "s-mu", "g-ma2", "14:00"), isParked: true }];
    toasts.error.mockClear();
    const { container } = render(<TimetablePage />);
    await choose("2026-08-17", "2026-08-24");
    const handle = within(container.querySelector('[data-testid="lesson-tray"]') as HTMLElement).getByRole("button", { name: /^timetable\.dragToPlace/ });
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.click(handle, { detail: 1, clientX: 700, clientY: 100 });

    // Let go on the tray it says nothing (the lesson is there already); the press says it.
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.error).toHaveBeenCalledWith("timetable.periodNoTray");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });
});

describe("a refused drop in a period (E6-3)", () => {
  const choose = async (from: string, to: string) => {
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: from } });
    fireEvent.change(screen.getByLabelText("timetable.weekTo"), { target: { value: to } });
  };

  beforeEach(() => {
    splitSave.saveFrom.mockClear();
    noMutation.mutateAsync.mockClear();
  });

  it("writes a time picked among the suggestions for the period (a cut), and not for the whole lesson", async () => {
    const user = userEvent.setup();
    render(<TimetablePage />);
    await choose("2026-08-17", "2026-08-24");
    // Slöjd onto Monday 08:00, which Matematik holds with the same teacher: refused, and the free times are offered.
    const card = screen.queryAllByRole("button").find((el) => el.textContent?.includes("Slöjd"))!;
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: 100, clientY: 260 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 62 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 62 });
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("timetable.suggestTitle");
    await user.click(Array.from(dialog.querySelectorAll("button")).filter((button) => button.textContent?.includes("–"))[0]!);
    await waitFor(() => expect(splitSave.saveFrom).toHaveBeenCalledTimes(1));
    expect(splitSave.saveFrom).toHaveBeenCalledWith(expect.objectContaining({ lesson: expect.objectContaining({ id: "l-slojd" }), from: "2026-08-17", to: "2026-08-24" }));
    expect(noMutation.mutateAsync).not.toHaveBeenCalled();
  });
});

describe("exporting while a week is shown (E6-3)", () => {
  const exported = async () => {
    const user = userEvent.setup();
    vi.mocked(buildIcs).mockClear();
    const view = render(<TimetablePage />);
    return { user, view };
  };

  it("takes every week of the lessons the filters show, and not the one week alone", async () => {
    // A lesson of the spring: it does not run in the autumn's first week.
    state.lessons = [...LESSONS, { ...lesson("l-vt", "s-mu", "g-ma2", "13:00"), dayOfWeek: 3, startDate: "2027-01-11" }];
    const all = await exported();
    await fromMoreMenu(all.user, "timetable.exportIcs");
    await waitFor(() => expect(buildIcs).toHaveBeenCalled());
    const everyWeek = vi.mocked(buildIcs).mock.calls[0]![0].length;
    all.view.unmount();

    const week = await exported();
    fireEvent.click(screen.getByRole("button", { name: "timetable.weekButton" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "placementWeek.weeks.label" }), { target: { value: "2026-08-17" } });
    expect(document.querySelector('[data-lesson-id="l-vt"]')).toBeNull();
    await fromMoreMenu(week.user, "timetable.exportIcs");
    await waitFor(() => expect(buildIcs).toHaveBeenCalled());
    expect(vi.mocked(buildIcs).mock.calls[0]![0]).toHaveLength(everyWeek);
  });
});
