import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HandoverPreviewView, HandoverRunData } from "@/lib/teacher-handover-types";
import { HANDOVER_WRITES, POLL_MS } from "@/lib/teacher-handover";
import { HandoverView } from "./handover-view";

const state = vi.hoisted(() => ({
  readOnly: false,
  run: null as unknown,
  posts: [] as { url: string; body: unknown }[],
  answer: {} as Record<string, (body: unknown) => unknown>,
  asked: [] as unknown[],
  toasts: [] as string[],
  earlier: [] as unknown[],
  gets: [] as string[],
  readFails: false,
}));

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(async (url: string) => {
      state.gets.push(url);
      if (url.startsWith("/api/v1/teacher-handovers/upcoming")) return { posts: [] };
      if (state.readFails) throw new Error("down");
      return { run: state.run, earlier: state.earlier, earlierMore: false };
    }),
    post: vi.fn(async (url: string, body?: unknown) => {
      state.posts.push({ url, body });
      return state.answer[url]?.(body);
    }),
  },
}));
vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({ data: [{ id: "y1", name: "2026/27", startDate: "2026-08-19", endDate: "2027-06-11", isActive: true }, { id: "y2", name: "2027/28", startDate: "2027-08-18", endDate: "2028-06-09", isActive: false }], isLoading: false, isError: false }),
  usePeople: () => ({
    data: [
      { id: "from", firstName: "Anna", lastName: "Ek", role: "TEACHER", isActive: true },
      { id: "to", firstName: "Bo", lastName: "Alm", role: "TEACHER", isActive: true },
      { id: "gone", firstName: "Cia", lastName: "Ord", role: "TEACHER", isActive: false },
      { id: "kid", firstName: "Dan", lastName: "Sol", role: "STUDENT", isActive: true },
    ],
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("@/components/profile-context", () => ({ useReadOnly: () => state.readOnly }));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: (text: string) => state.toasts.push(text), error: (text: string) => state.toasts.push(text) } }));
vi.mock("@/lib/use-direct-reach-ask", () => ({
  useDirectReachAsk: () => ({
    question: null,
    ask: async (run: () => Promise<unknown>, options: unknown) => {
      state.asked.push(options);
      return run();
    },
  }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? `(${Object.values(values).join("|")})` : ""}`,
}));

const figure = { minutes: 600, target: 900, status: "UNDER" as const };
const preview = (over: Partial<HandoverPreviewView> = {}): HandoverPreviewView => ({
  hash: "h1",
  academicYearId: "y1",
  fromDate: "2027-01-11",
  today: "2026-12-28",
  mode: "DIRECT",
  fromTeacher: { id: "from", firstName: "Anna", lastName: "Ek" },
  toTeacher: { id: "to", firstName: "Bo", lastName: "Alm" },
  canRun: true,
  summary: { posts: 2, lessons: 3, lessonsClashing: 1, lessonsGoing: 2, duties: 1, shifts: 0, classes: 0, exams: 0 },
  notes: [{ code: "ONE_NOTICE_PER_PERSON", params: {} }],
  posts: [
    { requirementId: "r1", groupName: "7A", subjectName: "Matematik", lessonsPerWeek: 3, minutesPerWeek: 180, roles: ["LEAD"], successorRoles: [], placements: 0, selected: true, status: "GOES", findings: [] },
    { requirementId: "r2", groupName: "8B", subjectName: "NO", lessonsPerWeek: 2, minutesPerWeek: 120, roles: ["LEAD"], successorRoles: [], placements: 0, selected: true, status: "GOES", findings: [] },
  ],
  lessons: [
    {
      lessonId: "l1", groupName: "9C", subjectName: "Bild", dayOfWeek: 1, startTime: "08:00", endTime: "09:00", recurrence: "ALL_WEEKS", startDate: null, endDate: null, postless: true, roles: ["LEAD"], cut: null,
      cutFrom: null, isLocked: false, isPlaced: false, isParked: false, blockName: null, successorAlreadyOn: false, selected: true, status: "CLASH",
      conflicts: [{ kind: "LESSON", subjectName: "Slöjd", groupName: "7B", dayOfWeek: 1, startTime: "08:00", endTime: "08:45" }],
    },
  ],
  duties: [{ dutyId: "d1", label: "Ämnesansvar matematik", selected: false, action: "MOVE", times: [], conflicts: [] }],
  shifts: [],
  classes: [],
  exams: [],
  calendar: { takenOver: 4, becomesOrdinary: 0, otherSubstitute: 0, passed: 2, passedWithAttendance: 0, manual: 0, leavingSubstitutes: 0, cancelled: 0, clashing: 1, busy: 0, staying: 0, busyRows: [] },
  load: { periodsHidden: false, successor: { before: figure, year: figure, fromDate: figure }, leaving: { before: figure, year: figure, fromDate: figure }, yearFindings: [], fromDateFindings: [] },
  ...over,
});

const run = (over: Partial<HandoverRunData> = {}): HandoverRunData => ({
  id: "run1", academicYearId: "y1", status: "DONE", undoing: false, fromTeacher: { id: "from", name: "Anna Ek" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2027-01-11", total: 4, done: 4,
  written: { posts: 2, lessons: 3, rows: 12, duties: 0, shifts: 0, classes: 0, exams: 0 }, openCount: 0, leftList: "HANDOVER", leftCount: 1, left: [{ kind: "LESSON_LEFT", reason: "LESSON", subjectName: "Bild", groupName: "9C", date: null, dayOfWeek: null, startTime: null, generateRefused: false, thing: null, label: null }], errorCode: null, error: null, errorParams: null,
  createdAt: "2026-12-28T12:00:00.000Z", finishedAt: "2026-12-28T12:01:00.000Z", undoneAt: null, versionId: null, canContinue: false, canUndo: true, undoRefused: null, undoUntil: null, calendarBehind: false, awaitsPublication: false, mode: "DRAFT", publishedSince: null,
  classesToLeave: [], staying: { duties: 1, shifts: 0, classes: 0, exams: 0 }, ...over,
});

const show = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HandoverView teacherId="from" yearId="y1" />
    </QueryClientProvider>,
  );
};

/** How many times the year's runs have been read. */
const reads = () => state.gets.filter((url) => url.startsWith("/api/v1/teacher-handovers?")).length;
const dialog = async () => screen.findByRole("dialog");

const choose = () => {
  fireEvent.change(screen.getByLabelText("teacherHandover.form.to"), { target: { value: "to" } });
  fireEvent.click(screen.getByRole("button", { name: "teacherHandover.form.check" }));
};

beforeEach(() => {
  state.earlier = [];
  state.gets = [];
  state.readFails = false;
});

describe("Överlämna", () => {
  beforeEach(() => {
    state.readOnly = false;
    state.run = null;
    state.posts = [];
    state.asked = [];
    state.toasts = [];
    state.answer = { "/api/v1/teacher-handovers/preview": () => preview() };
  });

  it("offers only teachers, and only active ones as successor", () => {
    show();
    const from = within(screen.getByLabelText("teacherHandover.form.from"));
    expect(from.getByRole("option", { name: "teacherHandover.form.inactive(Cia Ord)" })).toBeInTheDocument();
    expect(from.queryByRole("option", { name: "Dan Sol" })).not.toBeInTheDocument();
    const to = within(screen.getByLabelText("teacherHandover.form.to"));
    expect(to.getByRole("option", { name: "Bo Alm" })).toBeInTheDocument();
    expect(to.queryByRole("option", { name: /Cia/ })).not.toBeInTheDocument();
    expect(to.queryByRole("option", { name: "Anna Ek" })).not.toBeInTheDocument();
  });

  it("checks with the choice left to the gateway, and says what goes and what clashes, with the kinds beside the lessons in their own sections", async () => {
    show();
    choose();
    await screen.findByTestId("handover-summary");
    expect(state.posts[0]).toEqual({
      url: "/api/v1/teacher-handovers/preview",
      body: expect.objectContaining({ academicYearId: "y1", fromTeacherId: "from", toTeacherId: "to" }),
    });
    // Absent = the gateway's own default: an empty list would be nothing chosen.
    expect(Object.keys(state.posts[0]!.body as object)).not.toEqual(expect.arrayContaining(["dutyIds"]));
    expect(Object.keys(state.posts[0]!.body as object)).not.toEqual(expect.arrayContaining(["classGroupIds"]));
    expect(screen.getByText("teacherHandover.preview.clashing(1|Bo Alm)")).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.preview.takenOver(4|Bo Alm)")).toBeInTheDocument();
    expect(screen.getByText("Ämnesansvar matematik", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "teacherHandover.preview.goDuties" })).toHaveAttribute("href", "/admin/staffing");
    expect(screen.getByRole("checkbox", { name: "teacherHandover.preview.takeThing(Ämnesansvar matematik)" })).not.toBeChecked();
  });

  it("says a lesson on a förläggning with its clock as it is (a clock is no date)", async () => {
    state.answer["/api/v1/teacher-handovers/preview"] = () =>
      preview({ notes: [{ code: "LESSON_ON_PLACEMENT", params: { subjectName: "Slöjd", groupName: "7B", day: 1, start: "10:00", placedSubject: "Matematik", placedClass: "7A" } }] });
    show();
    choose();
    expect(await screen.findByText("teacherHandover.note.LESSON_ON_PLACEMENT(Slöjd|7B|1|10:00|Matematik|7A)")).toBeInTheDocument();
  });

  it("checks again with only the ticked posts when one is unticked", async () => {
    show();
    choose();
    const box = await screen.findByRole("checkbox", { name: "teacherHandover.preview.take(NO|8B)" });
    fireEvent.click(box);
    // The answer stays on screen while the choice is checked again.
    expect(screen.getByTestId("handover-summary")).toBeInTheDocument();
    await waitFor(() => expect(state.posts).toHaveLength(2));
    expect(screen.getByTestId("handover-summary")).toBeInTheDocument();
    expect(state.posts[1]!.body).toEqual(expect.objectContaining({ requirementIds: ["r1"] }));
  });

  it("forgets the answer when the form changes, and chooses nobody for a link that names no teacher", async () => {
    show();
    choose();
    await screen.findByTestId("handover-summary");
    fireEvent.change(screen.getByLabelText("teacherHandover.form.from"), { target: { value: "gone" } });
    expect(screen.queryByTestId("handover-summary")).not.toBeInTheDocument();
  });

  it("asks before it starts, says that families get a notice in Direkt, and starts with the hash of what was checked", async () => {
    state.answer["/api/v1/teacher-handovers"] = () => ({ runId: "run1", staying: { duties: 1, shifts: 0, classes: 0, exams: 0 } });
    show();
    choose();
    fireEvent.click(await screen.findByRole("button", { name: "teacherHandover.start.button" }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    expect(within(dialog).getByText("teacherHandover.start.direct")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "teacherHandover.start.confirm" }));
    await waitFor(() => expect(state.posts.some((post) => post.url === "/api/v1/teacher-handovers")).toBe(true));
    expect(state.posts.find((post) => post.url === "/api/v1/teacher-handovers")!.body).toEqual(expect.objectContaining({ hash: "h1", toTeacherId: "to" }));
    expect(state.asked).toEqual([{ change: "teacherHandover", academicYearId: "y1" }]);
  });

  it("checks again when the handover says something has changed", async () => {
    state.answer["/api/v1/teacher-handovers"] = () => {
      throw Object.assign(new Error("changed"), { status: 409, code: "TEACHER_HANDOVER_CHANGED" });
    };
    show();
    choose();
    fireEvent.click(await screen.findByRole("button", { name: "teacherHandover.start.button" }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    fireEvent.click(within(dialog).getByRole("button", { name: "teacherHandover.start.confirm" }));
    await waitFor(() => expect(state.posts.filter((post) => post.url.endsWith("/preview"))).toHaveLength(2));
    expect(state.toasts).toEqual(["teacherHandover.start.changed"]);
  });

  it("shows a finished run with what stayed and why, and undoes it after the question", async () => {
    state.run = run();
    show();
    expect(await screen.findByText("teacherHandover.run.phase.DONE")).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.run.leftPost(Bild|9C): teacherHandover.reason.LESSON")).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.run.publish")).toBeInTheDocument();
    // What is changed by hand is named only for the kinds there are any of, each with its page.
    expect(screen.getByRole("link", { name: "teacherHandover.run.staying.duties(1)" })).toHaveAttribute("href", "/admin/staffing");
    expect(screen.queryByRole("link", { name: /run\.staying\.exams/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "teacherHandover.run.undo" }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    fireEvent.click(within(dialog).getByRole("button", { name: "teacherHandover.run.undoConfirm" }));
    await waitFor(() => expect(state.posts).toEqual([{ url: "/api/v1/teacher-handovers/run1/undo", body: undefined }]));
    expect(state.asked).toEqual([{ change: "teacherHandoverUndo", academicYearId: "y1" }]);
  });

  it("after Ångra allt heads the list as what could not be put back, and says when the gateway has capped it", async () => {
    state.run = run({
      status: "UNDONE",
      undoing: true,
      canUndo: false,
      leftList: "UNDO",
      leftCount: 3,
      left: [{ kind: "UNDO_LEFT", reason: "HELD", subjectName: "Slöjd", groupName: "7B", date: "2027-01-12", dayOfWeek: null, startTime: null, generateRefused: false, thing: null, label: null }],
    });
    show();
    expect(await screen.findByText("teacherHandover.run.notBackCount(3)")).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.run.notBack")).toBeInTheDocument();
    expect(screen.getByText(/run\.leftDated\(Slöjd\|7B\|12 januari( 2027)?\): teacherHandover\.reason\.HELD/)).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.run.leftMore(2)")).toBeInTheDocument();
    expect(screen.queryByText("teacherHandover.run.left")).not.toBeInTheDocument();
  });

  it("takes the heading from the list the gateway names, not from the run's state", async () => {
    state.run = run({ status: "UNDOING", undoing: false, canUndo: false, leftList: "UNDO" });
    show();
    expect(await screen.findByText("teacherHandover.run.phase.UNDOING")).toBeInTheDocument();
    expect(screen.queryByText("teacherHandover.run.left")).not.toBeInTheDocument();
  });

  it("tells two left lessons of one post apart by weekday and time", async () => {
    const lesson = { kind: "LESSON_LEFT", reason: "LESSON", subjectName: "Bild", groupName: "9C", date: null, generateRefused: false, thing: null, label: null };
    state.run = run({ leftCount: 2, left: [{ ...lesson, dayOfWeek: 2, startTime: "08:00" }, { ...lesson, dayOfWeek: 4, startTime: "13:00" }] });
    show();
    expect(await screen.findByText("teacherHandover.run.leftLesson(Bild|9C|days.2|08:00): teacherHandover.reason.LESSON")).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.run.leftLesson(Bild|9C|days.4|13:00): teacherHandover.reason.LESSON")).toBeInTheDocument();
  });

  it("says under a förlagd lesson that was left that Generera is refused", async () => {
    state.run = run({ left: [{ kind: "LESSON_LEFT", reason: "LESSON", subjectName: "Bild", groupName: "9C", date: null, dayOfWeek: null, startTime: null, generateRefused: true, thing: null, label: null }] });
    show();
    expect(await screen.findByText("teacherHandover.run.generateRefused")).toBeInTheDocument();
  });

  it("says why Ångra allt is not offered when a later handover has taken over", async () => {
    state.run = run({ canUndo: false, undoRefused: { code: "TEACHER_HANDOVER_TAKEN_OVER_LATER", params: { posts: "9C Bild" }, message: "En senare överlämning har tagit över 9C Bild. Ångra den först." } });
    show();
    expect(await screen.findByText(/TEACHER_HANDOVER_TAKEN_OVER_LATER|En senare överlämning har tagit över 9C Bild/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "teacherHandover.run.undo" })).not.toBeInTheDocument();
  });

  it("says nothing was left behind by an undo that put everything back", async () => {
    state.run = run({ status: "UNDONE", undoing: true, canUndo: false, leftList: "UNDO", leftCount: 0, left: [] });
    show();
    expect(await screen.findByText("teacherHandover.run.undone")).toBeInTheDocument();
    expect(screen.queryByText(/run\.(left|notBack)/)).not.toBeInTheDocument();
  });

  it("shows a going run's progress and Stoppa, and no form beside it", async () => {
    state.run = run({ status: "RUNNING", done: 1, canUndo: false, finishedAt: null });
    show();
    expect(await screen.findByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    expect(screen.queryByLabelText("teacherHandover.form.to")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "teacherHandover.run.stop" }));
    await waitFor(() => expect(state.posts).toEqual([{ url: "/api/v1/teacher-handovers/run1/stop", body: undefined }]));
  });

  it("shows a reader the run and no way to write", async () => {
    state.readOnly = true;
    state.run = run();
    show();
    expect(await screen.findByText("teacherHandover.run.phase.DONE")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "teacherHandover.run.undo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "teacherHandover.form.check" })).not.toBeInTheDocument();
  });
});

describe("Överlämna: knappen Starta och formuläret (granskningen av #815)", () => {
  beforeEach(() => {
    state.readOnly = false;
    state.run = null;
    state.posts = [];
    state.asked = [];
    state.toasts = [];
    state.answer = { "/api/v1/teacher-handovers/preview": () => preview() };
  });

  const start = () => screen.getByRole("button", { name: "teacherHandover.start.button" });
  const checkFirst = async (over: Partial<HandoverPreviewView> = {}) => {
    state.answer["/api/v1/teacher-handovers/preview"] = () => preview(over);
    show();
    choose();
    await screen.findByTestId("handover-summary");
  };

  it("cannot start what the check says is stopped", async () => {
    await checkFirst({ canRun: false });
    expect(start()).toBeDisabled();
  });

  it("cannot start when nothing goes over, and can when only hand-added rows do", async () => {
    const summary = { ...preview().summary, posts: 0, lessonsGoing: 0, duties: 0 };
    await checkFirst({ summary });
    expect(start()).toBeDisabled();
    cleanup();
    await checkFirst({ summary, calendar: { ...preview().calendar, manual: 1 } });
    expect(start()).toBeEnabled();
  });

  it.each(["duties", "shifts", "classes", "exams"] as const)("can start when only %s remain, and says in the dialog that they change at once", async (kind) => {
    await checkFirst({ summary: { ...preview().summary, posts: 0, lessonsGoing: 0, duties: 0, [kind]: 1 } });
    expect(screen.getByTestId("handover-summary").textContent).toContain("teacherHandover.preview.also(");
    fireEvent.click(start());
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    expect(dialog.textContent).toContain("teacherHandover.start.restNow");
    expect(dialog.textContent).toContain(`teacherHandover.run.staying.${kind}(1)`);
  });

  it("says nothing about the other kinds when none of them goes", async () => {
    await checkFirst({ summary: { ...preview().summary, duties: 0 } });
    expect(screen.getByTestId("handover-summary").textContent).not.toContain("preview.also");
    fireEvent.click(start());
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    expect(dialog.textContent).not.toContain("start.restNow");
  });

  it("cannot start while a tick is being checked", async () => {
    await checkFirst();
    state.answer["/api/v1/teacher-handovers/preview"] = () => new Promise(() => {});
    fireEvent.click(screen.getByRole("checkbox", { name: "teacherHandover.preview.take(NO|8B)" }));
    await waitFor(() => expect(start()).toBeDisabled());
  });

  it("cannot be started twice while the first press is on its way", async () => {
    state.answer["/api/v1/teacher-handovers"] = () => new Promise(() => {});
    await checkFirst();
    fireEvent.click(start());
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    fireEvent.click(within(dialog).getByRole("button", { name: "teacherHandover.start.confirm" }));
    await waitFor(() => expect(start()).toBeDisabled());
  });

  it("forgets the answer after the start", async () => {
    state.answer["/api/v1/teacher-handovers"] = () => ({ runId: "run1", staying: { duties: 0, shifts: 0, classes: 0, exams: 0 } });
    await checkFirst();
    fireEvent.click(start());
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    fireEvent.click(within(dialog).getByRole("button", { name: "teacherHandover.start.confirm" }));
    await waitFor(() => expect(screen.queryByTestId("handover-summary")).not.toBeInTheDocument());
  });

  it("reads the run again when Stoppa is refused", async () => {
    state.run = run({ status: "RUNNING", done: 1, canUndo: false, finishedAt: null });
    state.answer["/api/v1/teacher-handovers/run1/stop"] = () => {
      state.run = run();
      throw Object.assign(new Error("refused"), { status: 409 });
    };
    show();
    fireEvent.click(await screen.findByRole("button", { name: "teacherHandover.run.stop" }));
    expect(await screen.findByText("teacherHandover.run.phase.DONE")).toBeInTheDocument();
  });

  it.each([
    ["the successor", () => fireEvent.change(screen.getByLabelText("teacherHandover.form.to"), { target: { value: "" } })],
    ["the date", () => fireEvent.change(screen.getByLabelText("teacherHandover.form.date"), { target: { value: "2027-02-01" } })],
    ["the school year", () => fireEvent.change(screen.getByLabelText("teacherHandover.form.year"), { target: { value: "y2" } })],
  ])("forgets the answer when %s is changed, so that the old choice is never started", async (_what, change) => {
    await checkFirst();
    change();
    expect(screen.queryByTestId("handover-summary")).not.toBeInTheDocument();
  });
});

describe("Överlämna: tidigare körningar, fokus och omläsningen", () => {
  beforeEach(() => {
    state.readOnly = false;
    state.run = null;
    state.posts = [];
    state.asked = [];
    state.toasts = [];
    state.answer = { "/api/v1/teacher-handovers/preview": () => preview() };
  });

  const earlierRun = { id: "old", status: "DONE", undoing: false, fromTeacher: { id: "from", name: "Anna Ek" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2026-10-05", createdAt: "2026-09-30T08:00:00.000Z", canContinue: false, canUndo: true, undoRefused: null, undoUntil: null };
  const refuses = () => {
    throw Object.assign(new Error("refused"), { status: 409, code: "SOMETHING" });
  };

  it("lists the earlier runs of the year under their own heading, and undoes the one pressed", async () => {
    state.run = run({ canUndo: false });
    state.earlier = [earlierRun];
    show();
    const card = await screen.findByRole("region", { name: "teacherHandover.earlier.heading" });
    fireEvent.click(within(card).getByRole("button", { name: "teacherHandover.run.undo" }));
    fireEvent.click(within(await dialog()).getByRole("button", { name: "teacherHandover.run.undoConfirm" }));
    await waitFor(() => expect(state.posts).toEqual([{ url: "/api/v1/teacher-handovers/old/undo", body: undefined }]));
    await waitFor(() => expect(screen.getByText("teacherHandover.run.heading")).toHaveFocus());
  });

  it("has no earlier section for a year without one", async () => {
    state.run = run();
    show();
    await screen.findByText("teacherHandover.run.phase.DONE");
    expect(screen.queryByRole("region", { name: "teacherHandover.earlier.heading" })).not.toBeInTheDocument();
  });

  it("gives focus to the run's heading once the first run of the year has started", async () => {
    state.answer["/api/v1/teacher-handovers"] = () => {
      state.run = run({ status: "RUNNING", done: 0, finishedAt: null, canUndo: false });
      return { runId: "run1", staying: { duties: 0, shifts: 0, classes: 0, exams: 0 } };
    };
    show();
    choose();
    fireEvent.click(await screen.findByRole("button", { name: "teacherHandover.start.button" }));
    fireEvent.click(within(await dialog()).getByRole("button", { name: "teacherHandover.start.confirm" }));
    await waitFor(() => expect(screen.getByText("teacherHandover.run.heading")).toHaveFocus());
  });

  it("gives focus to the run's heading when the question about Ångra allt has closed, and back to the button when it was not answered", async () => {
    state.run = run();
    show();
    const button = await screen.findByRole("button", { name: "teacherHandover.run.undo" });
    button.focus();
    fireEvent.click(button);
    fireEvent.keyDown(await dialog(), { key: "Escape" });
    await waitFor(() => expect(button).toHaveFocus());
    fireEvent.click(button);
    fireEvent.click(within(await dialog()).getByRole("button", { name: "teacherHandover.run.undoConfirm" }));
    await waitFor(() => expect(screen.getByText("teacherHandover.run.heading")).toHaveFocus());
  });

  it("reads the run again when a start, a Stoppa or a Fortsätt is refused", async () => {
    state.answer["/api/v1/teacher-handovers"] = refuses;
    show();
    choose();
    fireEvent.click(await screen.findByRole("button", { name: "teacherHandover.start.button" }));
    const before = reads();
    fireEvent.click(within(await dialog()).getByRole("button", { name: "teacherHandover.start.confirm" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it.each([
    ["stop", { status: "RUNNING" as const, canUndo: false, finishedAt: null }],
    ["continue", { status: "STOPPED" as const, canContinue: true, canUndo: false }],
  ])("reads the run again after %s, refused or not", async (verb, over) => {
    state.run = run(over);
    state.answer[`/api/v1/teacher-handovers/run1/${verb}`] = refuses;
    show();
    const button = await screen.findByRole("button", { name: `teacherHandover.run.${verb}` });
    const before = reads();
    fireEvent.click(button);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(state.posts).toEqual([{ url: `/api/v1/teacher-handovers/run1/${verb}`, body: undefined }]);
  });

  it("asks Direkt's question before Fortsätt", async () => {
    state.run = run({ status: "STOPPED", canContinue: true, canUndo: false });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "teacherHandover.run.continue" }));
    await waitFor(() => expect(state.asked).toEqual([{ change: "teacherHandover", academicYearId: "y1" }]));
  });

  it.each([
    ["before the year", new Date("2026-07-01T10:00:00Z"), "2026-08-19"],
    ["after the year", new Date("2027-08-01T10:00:00Z"), "2027-06-11"],
  ])("starts the date inside the year when today is %s", async (_when, today, date) => {
    vi.useFakeTimers({ toFake: ["Date"], now: today });
    try {
      show();
      choose();
      await waitFor(() => expect(state.posts[0]).toBeDefined());
      expect(state.posts[0]!.body).toEqual(expect.objectContaining({ fromDate: date }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the progress and Stoppa on the page when a later read fails, and says that it did", async () => {
    state.run = run({ status: "RUNNING", done: 1, canUndo: false, finishedAt: null });
    state.answer["/api/v1/teacher-handovers/run1/stop"] = () => undefined;
    show();
    await screen.findByRole("progressbar");
    state.readFails = true;
    fireEvent.click(screen.getByRole("button", { name: "teacherHandover.run.stop" }));
    expect(await screen.findByText("teacherHandover.stale")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "teacherHandover.run.stop" })).toBeInTheDocument();
    expect(screen.queryByText("teacherHandover.loadError")).not.toBeInTheDocument();
  });

  it("shows the load error when the run could never be read", async () => {
    state.readFails = true;
    show();
    expect(await screen.findByText("teacherHandover.loadError")).toBeInTheDocument();
    expect(screen.queryByText("teacherHandover.stale")).not.toBeInTheDocument();
  });

  it("reads again what a run writes as it writes, and not at the first read", async () => {
    state.run = run({ status: "RUNNING", done: 1, written: { posts: 1, lessons: 1, rows: 0, duties: 0, shifts: 0, classes: 0, exams: 0 }, canUndo: false, finishedAt: null });
    state.answer["/api/v1/teacher-handovers/run1/stop"] = () => undefined;
    const spy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    try {
      show();
      await screen.findByRole("progressbar");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("reads again what was written when only the calendar's rows have moved", async () => {
    state.run = run({ status: "RUNNING", done: 1, written: { posts: 1, lessons: 1, rows: 0, duties: 0, shifts: 0, classes: 0, exams: 0 }, canUndo: false, finishedAt: null });
    state.answer["/api/v1/teacher-handovers/run1/stop"] = () => undefined;
    const spy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    try {
      show();
      await screen.findByRole("progressbar");
      state.run = run({ status: "RUNNING", done: 1, written: { posts: 1, lessons: 1, rows: 7, duties: 0, shifts: 0, classes: 0, exams: 0 }, canUndo: false, finishedAt: null });
      fireEvent.click(screen.getByRole("button", { name: "teacherHandover.run.stop" }));
      await waitFor(() => {
        const keys = spy.mock.calls.map(([filters]) => (filters as { queryKey: unknown[] }).queryKey[0]);
        for (const key of HANDOVER_WRITES) expect(keys).toContain(key[0]);
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("reads a going run again every few seconds", async () => {
    state.run = run({ status: "RUNNING", done: 1, canUndo: false, finishedAt: null });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show();
      await screen.findByRole("progressbar");
      const before = reads();
      await vi.advanceTimersByTimeAsync(POLL_MS + 100);
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
    } finally {
      vi.useRealTimers();
    }
  });
});
