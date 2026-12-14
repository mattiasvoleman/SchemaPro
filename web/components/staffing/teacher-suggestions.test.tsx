import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import type { TeacherCandidate, TeacherSuggestions as Suggestions } from "@/lib/types";
import { TeacherSuggestions, remainingOf } from "./teacher-suggestions";

const assign = vi.hoisted(() => vi.fn());
const suggestions = vi.hoisted(() => ({
  data: undefined as unknown,
  isLoading: false,
  isError: false,
}));

vi.mock("@/lib/staffing-queries", () => ({
  useSuggestTeachers: () => suggestions,
  useAssignTeacher: () => ({ mutateAsync: assign, isPending: false }),
  useAssignShare: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      `${namespace === "engineMessages" ? "engine:" : ""}${key}${
        values ? `(${Object.values(values).join("|")})` : ""
      }`;
    // The engine catalogue knows the two staffing codes and nothing else; Förlagda poster's
    // catalogue its rules (problem.*).
    t.has = (key: string) =>
      namespace === "requirements.placements" ? key.startsWith("problem.") : key.startsWith("STAFF_");
    return t;
  },
}));

const candidate = (overrides: Partial<TeacherCandidate>): TeacherCandidate => ({
  userId: "t-x",
  qualificationKind: null,
  teachesSubjectAlready: false,
  teachesGroupAlready: false,
  currentlyAssigned: false,
  remainingMinutesPerWeek: null,
  wouldExceed: false,
  status: "NO_TARGET",
  taughtLastYear: false,
  ...overrides,
});

/** As the gateway ranks them: behörighet, then the group, then room left. */
const ranked: Suggestions = {
  requirementId: "r-7a-ma",
  subjectId: "s-ma",
  studentGroupId: "g-7a",
  gradeSpan: { min: 7, max: 7 },
  teacherMinutesPerWeek: 180,
  qualificationsRecorded: true,
  lastYear: null,
  candidates: [
    candidate({
      userId: "t-anna",
      qualificationKind: "LEGITIMATION",
      teachesGroupAlready: true,
      remainingMinutesPerWeek: 120,
      status: "UNDER",
    }),
    candidate({
      userId: "t-bo",
      qualificationKind: "BEHORIG",
      remainingMinutesPerWeek: -150,
      wouldExceed: true,
      status: "OVER",
    }),
    candidate({ userId: "t-cilla" }),
  ],
};

const names: Record<string, string> = { "t-anna": "Anna Ek", "t-bo": "Bo Alm", "t-cilla": "Cilla Öst" };

const renderList = (props: Partial<React.ComponentProps<typeof TeacherSuggestions>> = {}) => {
  const onAssigned = vi.fn();
  render(
    <TeacherSuggestions
      requirementId="r-7a-ma"
      currentTeacherId={null}
      teacherName={(id) => names[id] ?? id}
      onAssigned={onAssigned}
      {...props}
    />,
  );
  return { onAssigned };
};

const item = (name: string) => screen.getByText(name).closest("li")!;

describe("TeacherSuggestions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    suggestions.data = ranked;
    suggestions.isLoading = false;
    suggestions.isError = false;
  });

  it("keeps the gateway's ranking and paints what each candidate brings", () => {
    renderList();
    const list = screen.getByRole("list", { name: "suggestListLabel" });
    expect(within(list).getAllByRole("listitem").map((li) => li.getAttribute("data-candidate"))).toEqual([
      "t-anna",
      "t-bo",
      "t-cilla",
    ]);
    expect(screen.getByText("suggestCharge(180)")).toBeInTheDocument();

    expect(within(item("Anna Ek")).getByText("kindLEGITIMATION")).toBeInTheDocument();
    expect(within(item("Anna Ek")).getByText("suggestTeachesGroup")).toBeInTheDocument();
    // "After this row", in words of its own: the requirements dialog's badge
    // says "kvar" for the teacher's figure TODAY, and the two used to share
    // one string while meaning different numbers.
    expect(within(item("Anna Ek")).getByText("candidateRemainingAfter(120)")).toBeInTheDocument();

    expect(within(item("Bo Alm")).getByText("candidateOverAfter(150)")).toBeInTheDocument();
    expect(within(item("Bo Alm")).getByText("suggestWouldExceed")).toBeInTheDocument();

    // No behörighet at all is said in words, never by colour alone.
    expect(within(item("Cilla Öst")).getByText("candidateUnqualified")).toBeInTheDocument();
    expect(within(item("Cilla Öst")).getByText("candidateNoTarget")).toBeInTheDocument();
  });

  it("assigns in one click, and hands WARN's sentence up with the saved row", async () => {
    const user = userEvent.setup();
    const warning = {
      code: "STAFF_TEACHER_OVER_TARGET",
      params: { role: "TEACHER", minutes: 1230, target: 1080, limit: 1188, tolerance: 10 },
    };
    assign.mockResolvedValue({ id: "r-7a-ma", teacherId: "t-bo", warnings: [warning] });
    const { onAssigned } = renderList();

    await user.click(screen.getByRole("button", { name: "suggestAssignNamed(Bo Alm)" }));

    expect(assign).toHaveBeenCalledWith({ requirementId: "r-7a-ma", teacherId: "t-bo" });
    expect(onAssigned).toHaveBeenCalledWith({ teacherId: "t-bo", warnings: [warning] });
  });

  it("shows REFUSE's 409 as the catalogue sentence under the list, and keeps the list open", async () => {
    const user = userEvent.setup();
    assign.mockRejectedValue(
      new ApiError(409, "Läraren saknar behörighet i Matematik för åk 7.", "STAFF_TEACHER_NOT_QUALIFIED", {
        role: "TEACHER",
        subject: "Matematik",
        grades: "7",
      }),
    );
    const { onAssigned } = renderList();

    await user.click(screen.getByRole("button", { name: "suggestAssignNamed(Cilla Öst)" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("refusedTitle");
    expect(alert).toHaveTextContent("engine:STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Matematik|7)");
    // Never the person: the sentence is the subject and the grades.
    expect(alert).not.toHaveTextContent("Cilla");
    expect(onAssigned).not.toHaveBeenCalled();
    expect(screen.getByRole("list", { name: "suggestListLabel" })).toBeInTheDocument();
  });

  it("names the placement to change first when a change of teacher would leave placed lessons without theirs", async () => {
    const user = userEvent.setup();
    assign.mockRejectedValue(
      new ApiError(409, "Förläggningen tisdag 10:00–11:00 måste ändras först.", "REQUIREMENT_PLACEMENTS_DO_NOT_FIT", {
        reason: "TEACHER",
        day: 2,
        start: "10:00",
        end: "11:00",
        weeks: "ODD_WEEKS",
      }),
    );
    const { onAssigned } = renderList();

    await user.click(screen.getByRole("button", { name: "suggestAssignNamed(Bo Alm)" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("changeFirst(problem.TEACHER|2|10:00|11:00|ODD_WEEKS)"),
    );
    expect(onAssigned).not.toHaveBeenCalled();
    // A refusal of the policy is the list's own, so this one is a toast and not that notice.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("marks the current lead instead of offering them, and can take the row off them", async () => {
    const user = userEvent.setup();
    suggestions.data = {
      ...ranked,
      candidates: [candidate({ userId: "t-anna", currentlyAssigned: true }), ...ranked.candidates.slice(1)],
    };
    assign.mockResolvedValue({ id: "r-7a-ma", teacherId: null, warnings: [] });
    const { onAssigned } = renderList({ currentTeacherId: "t-anna" });

    expect(within(item("Anna Ek")).getByText("suggestCurrent")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "suggestAssignNamed(Anna Ek)" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "suggestUnassign" }));
    expect(assign).toHaveBeenCalledWith({ requirementId: "r-7a-ma", teacherId: null });
    expect(onAssigned).toHaveBeenCalledWith({ teacherId: null, warnings: [] });
  });

  it("marks every assignment as planering's write, the PATCH of the timplanspost (Läsbehörighet)", () => {
    renderList({ currentTeacherId: "t-anna" });
    for (const name of ["Bo Alm", "Cilla Öst"]) {
      expect(screen.getByRole("button", { name: `suggestAssignNamed(${name})` })).toHaveAttribute(
        "data-writes",
        "PLANERING",
      );
    }
    expect(screen.getByRole("button", { name: "suggestUnassign" })).toHaveAttribute("data-writes", "PLANERING");
    // Reading the rest of the list is nobody's write.
    expect(screen.queryByRole("button", { name: /^suggestShow/ })?.hasAttribute("data-writes") ?? false).toBe(false);
  });

  it("shows the first six and the rest on request", async () => {
    const user = userEvent.setup();
    suggestions.data = {
      ...ranked,
      candidates: Array.from({ length: 8 }, (_, index) => candidate({ userId: `t-${index}` })),
    };
    renderList();
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    await user.click(screen.getByRole("button", { name: "suggestShowAll(8)" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
  });

  it("names last year's teacher of the group, with the group and the year, and nobody else", () => {
    // As the gateway ranks it: behörighet, then last year's teacher, then the group.
    suggestions.data = {
      ...ranked,
      lastYear: { groupName: "6A", yearName: "2025/26" },
      candidates: [
        candidate({ userId: "t-bo", qualificationKind: "BEHORIG", taughtLastYear: true }),
        ...ranked.candidates.filter((row) => row.userId !== "t-bo"),
      ],
    };
    renderList();
    const list = screen.getByRole("list", { name: "suggestListLabel" });
    expect(within(list).getAllByRole("listitem").map((li) => li.getAttribute("data-candidate"))).toEqual([
      "t-bo",
      "t-anna",
      "t-cilla",
    ]);
    expect(within(item("Bo Alm")).getByText("suggestLastYearNamed(6A|2025/26)")).toBeInTheDocument();
    expect(within(item("Anna Ek")).queryByText(/suggestLastYear/)).toBeNull();
    expect(within(item("Cilla Öst")).queryByText(/suggestLastYear/)).toBeNull();
  });

  it("still marks last year's teacher when the gateway could not name the group", () => {
    suggestions.data = {
      ...ranked,
      candidates: [candidate({ userId: "t-bo", taughtLastYear: true })],
    };
    renderList();
    expect(within(item("Bo Alm")).getByText("suggestLastYear")).toBeInTheDocument();
  });

  it("says when the school has no behörigheter, so the ranking's basis is visible", () => {
    suggestions.data = { ...ranked, qualificationsRecorded: false };
    renderList();
    expect(screen.getByText(/suggestNoQualifications/)).toBeInTheDocument();
    // And no candidate is painted unqualified for it.
    expect(screen.queryByText("candidateUnqualified")).toBeNull();
  });
});

describe("remainingOf", () => {
  it("reads null as no target, a negative balance as over", () => {
    expect(remainingOf({ remainingMinutesPerWeek: null })).toEqual({ status: "NO_TARGET" });
    expect(remainingOf({ remainingMinutesPerWeek: 0 })).toEqual({ status: "REMAINING", minutes: 0 });
    expect(remainingOf({ remainingMinutesPerWeek: -40 })).toEqual({ status: "OVER", minutes: 40 });
  });
});
