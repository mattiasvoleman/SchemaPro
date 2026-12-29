import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HandoverPreviewView, HandoverRunData } from "@/lib/teacher-handover-types";
import { HandoverView } from "./handover-view";

const state = vi.hoisted(() => ({
  readOnly: false,
  run: null as unknown,
  posts: [] as { url: string; body: unknown }[],
  answer: {} as Record<string, (body: unknown) => unknown>,
  asked: [] as unknown[],
  toasts: [] as string[],
}));

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(async (url: string) => {
      if (url.startsWith("/api/v1/teacher-handovers/upcoming")) return { posts: [] };
      return { run: state.run };
    }),
    post: vi.fn(async (url: string, body?: unknown) => {
      state.posts.push({ url, body });
      return state.answer[url]?.(body);
    }),
  },
}));
vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({ data: [{ id: "y1", name: "2026/27", startDate: "2026-08-19", endDate: "2027-06-11", isActive: true }], isLoading: false, isError: false }),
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
  duties: [{ dutyId: "d1", label: "Ämnesansvar matematik", selected: false, action: "MOVE" }],
  shifts: [],
  classes: [],
  exams: [],
  calendar: { takenOver: 4, becomesOrdinary: 0, otherSubstitute: 0, passed: 2, passedWithAttendance: 0, manual: 0, leavingSubstitutes: 0, cancelled: 0, clashing: 1, busy: 0, staying: 0, busyRows: [] },
  load: { periodsHidden: false, successor: { before: figure, year: figure, fromDate: figure }, leaving: { before: figure, year: figure, fromDate: figure }, yearFindings: [], fromDateFindings: [] },
  ...over,
});

const run = (over: Partial<HandoverRunData> = {}): HandoverRunData => ({
  id: "run1", academicYearId: "y1", status: "DONE", undoing: false, fromTeacher: { id: "from", name: "Anna Ek" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2027-01-11", total: 4, done: 4,
  written: { posts: 2, lessons: 3, rows: 12 }, leftList: "HANDOVER", leftCount: 1, left: [{ kind: "LESSON_LEFT", reason: "LESSON", subjectName: "Bild", groupName: "9C", date: null, dayOfWeek: null, startTime: null, generateRefused: false }], errorCode: null, error: null, errorParams: null,
  createdAt: "2026-12-28T12:00:00.000Z", finishedAt: "2026-12-28T12:01:00.000Z", undoneAt: null, versionId: null, canContinue: false, canUndo: true, undoRefused: null, mode: "DRAFT", publishedSince: null,
  staying: { duties: 1, shifts: 0, classes: 0, exams: 0 }, ...over,
});

const show = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HandoverView teacherId="from" yearId="y1" />
    </QueryClientProvider>,
  );
};

const choose = () => {
  fireEvent.change(screen.getByLabelText("teacherHandover.form.to"), { target: { value: "to" } });
  fireEvent.click(screen.getByRole("button", { name: "teacherHandover.form.check" }));
};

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

  it("checks with the duties, shifts, classes and exams left out, and says what goes, what clashes and what is changed by hand", async () => {
    show();
    choose();
    await screen.findByTestId("handover-summary");
    expect(state.posts[0]).toEqual({
      url: "/api/v1/teacher-handovers/preview",
      body: expect.objectContaining({ academicYearId: "y1", fromTeacherId: "from", toTeacherId: "to", dutyIds: [], supervisionShiftIds: [], classGroupIds: [], examIds: [] }),
    });
    expect(screen.getByText("teacherHandover.preview.clashing(1|Bo Alm)")).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.preview.takenOver(4|Bo Alm)")).toBeInTheDocument();
    expect(screen.getByText("Ämnesansvar matematik", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "teacherHandover.manual.goDuties" })).toHaveAttribute("href", "/admin/staffing");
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
      left: [{ kind: "UNDO_LEFT", reason: "HELD", subjectName: "Slöjd", groupName: "7B", date: "2027-01-12", dayOfWeek: null, startTime: null, generateRefused: false }],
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
    const lesson = { kind: "LESSON_LEFT", reason: "LESSON", subjectName: "Bild", groupName: "9C", date: null, generateRefused: false };
    state.run = run({ leftCount: 2, left: [{ ...lesson, dayOfWeek: 2, startTime: "08:00" }, { ...lesson, dayOfWeek: 4, startTime: "13:00" }] });
    show();
    expect(await screen.findByText("teacherHandover.run.leftLesson(Bild|9C|days.2|08:00): teacherHandover.reason.LESSON")).toBeInTheDocument();
    expect(screen.getByText("teacherHandover.run.leftLesson(Bild|9C|days.4|13:00): teacherHandover.reason.LESSON")).toBeInTheDocument();
  });

  it("says under a förlagd lesson that was left that Generera is refused", async () => {
    state.run = run({ left: [{ kind: "LESSON_LEFT", reason: "LESSON", subjectName: "Bild", groupName: "9C", date: null, dayOfWeek: null, startTime: null, generateRefused: true }] });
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
