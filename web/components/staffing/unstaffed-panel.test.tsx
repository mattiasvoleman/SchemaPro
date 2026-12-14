import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnstaffedRequirement } from "@/lib/teacher-load";
import { UNSTAFFED_ANCHOR, UnstaffedPanel } from "./unstaffed-panel";

const assign = vi.hoisted(() => vi.fn());
const assignShare = vi.hoisted(() => vi.fn());
const asked = vi.hoisted(() => ({ ids: [] as unknown[] }));

vi.mock("@/lib/staffing-queries", () => ({
  useSuggestTeachers: (requirementId: unknown, shareMinutes: unknown = null) => {
    asked.ids.push(shareMinutes === null ? requirementId : `${String(requirementId)}@${String(shareMinutes)}`);
    return {
      isLoading: false,
      isError: false,
      data: {
        requirementId,
        subjectId: "s-ma",
        studentGroupId: "g-7a",
        gradeSpan: null,
        teacherMinutesPerWeek: 180,
        qualificationsRecorded: true,
        candidates: [
          {
            userId: "t-anna",
            qualificationKind: "LEGITIMATION",
            teachesSubjectAlready: true,
            teachesGroupAlready: true,
            currentlyAssigned: false,
            remainingMinutesPerWeek: 120,
            wouldExceed: false,
            status: "UNDER",
          },
        ],
      },
    };
  },
  useAssignTeacher: () => ({ mutateAsync: assign, isPending: false }),
  useAssignShare: () => ({ mutateAsync: assignShare, isPending: false }),
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join("|")})` : key;
    t.has = () => true;
    return t;
  },
}));

const row = (overrides: Partial<UnstaffedRequirement>): UnstaffedRequirement => ({
  requirementId: "r-7a-ma",
  subjectId: "s-ma",
  subjectName: "Matematik",
  studentGroupId: "g-7a",
  groupName: "7A",
  minutesPerWeek: 180,
  teacherMinutesPerWeek: 180,
  gradeSpan: null,
  ...overrides,
});

describe("UnstaffedPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    asked.ids = [];
  });

  it("lists the rows with the minutes they charge a teacher, under the anchor the generate page links to", () => {
    const { container } = render(
      <UnstaffedPanel
        rows={[row({}), row({ requirementId: "r-7b-no", subjectName: "NO", groupName: "7B", teacherMinutesPerWeek: 90 })]}
        teacherName={(id) => id}
        sharesOf={() => []}
      />,
    );
    expect(container.querySelector(`#${UNSTAFFED_ANCHOR}`)).not.toBeNull();
    expect(screen.getByText("unstaffedRow(7A|Matematik|180)")).toBeInTheDocument();
    expect(screen.getByText("unstaffedRow(7B|NO|90)")).toBeInTheDocument();
    // Nothing is ranked until a row asks: forty rows must not cost forty calls.
    expect(asked.ids).toEqual([]);
  });

  it("leaves Föreslå lärare unmarked: the ranking is a reading, and its buttons that staff the row are marked (Läsbehörighet)", () => {
    render(<UnstaffedPanel rows={[row({})]} teacherName={(id) => id} sharesOf={() => []} />);
    expect(screen.getByRole("button", { name: "suggestTeachers" })).not.toHaveAttribute("data-writes");
  });

  it("opens one row's suggestions, assigns in one click, and says WARN in the panel, naming the row, with focus on it", async () => {
    /*
     * The panel sits under the whole matrix. Its WARN used to be handed up to
     * a banner above the matrix — off-screen, without saying which row — and
     * the focused button unmounted with the list, dropping focus to <body>.
     */
    const user = userEvent.setup();
    const warning = {
      code: "STAFF_TEACHER_NOT_QUALIFIED",
      params: { role: "TEACHER", subject: "Matematik", grades: "7" },
    };
    assign.mockResolvedValue({ id: "r-7a-ma", warnings: [warning] });
    const { container } = render(
      <UnstaffedPanel
        rows={[row({}), row({ requirementId: "r-7b-no", groupName: "7B" })]}
        teacherName={(id) => (id === "t-anna" ? "Anna Ek" : id)}
        sharesOf={() => []}
      />,
    );
    const first = screen.getByText("unstaffedRow(7A|Matematik|180)").closest("li")!;
    const toggle = within(first).getByRole("button", { name: "suggestTeachers" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(asked.ids).toContain("r-7a-ma");
    expect(asked.ids).not.toContain("r-7b-no");

    await user.click(within(first).getByRole("button", { name: "suggestAssignNamed(Anna Ek)" }));
    expect(assign).toHaveBeenCalledWith({ requirementId: "r-7a-ma", teacherId: "t-anna" });
    // The list closes; the row itself leaves when the report refetches.
    expect(within(first).queryByRole("list")).toBeNull();

    const panel = container.querySelector(`#${UNSTAFFED_ANCHOR}`)!;
    const notice = within(panel as HTMLElement).getByText(
      "STAFF_TEACHER_NOT_QUALIFIED(TEACHER|Matematik|7)",
    );
    const live = notice.closest("[aria-live]")!;
    // Which row: group · subject, never the teacher.
    expect(live).toHaveTextContent("warnedTitle 7A · Matematik");
    expect(document.activeElement).toBe(live);

    // Dismissed, focus stays in the panel rather than falling to <body>.
    await user.click(within(panel as HTMLElement).getByRole("button", { name: "warnedDismiss" }));
    expect(within(panel as HTMLElement).queryByText("warnedTitle 7A · Matematik")).toBeNull();
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("puts focus back on the panel after an assignment that drew no warning", async () => {
    const user = userEvent.setup();
    assign.mockResolvedValue({ id: "r-7a-ma", warnings: [] });
    const { container } = render(<UnstaffedPanel rows={[row({})]} teacherName={(id) => id} sharesOf={() => []} />);
    await user.click(screen.getByRole("button", { name: "suggestTeachers" }));
    await user.click(screen.getByRole("button", { name: "suggestAssignNamed(t-anna)" }));
    expect(document.activeElement).toBe(container.querySelector(`#${UNSTAFFED_ANCHOR}`));
  });

  it("delade lektioner: a share nobody teaches is a row of its own, ranked for it and given its teacher by writing the shares", async () => {
    const user = userEvent.setup();
    assignShare.mockResolvedValue({ id: "r-7a-ma", warnings: [] });
    const stored = [
      { teacherId: "t-bo", lessons: 1, minutes: 60 },
      { teacherId: null, lessons: 1, minutes: 60 },
    ];
    render(
      <UnstaffedPanel
        rows={[row({}), row({ minutesPerWeek: 60, teacherMinutesPerWeek: 60, share: { lessons: 1, minutes: 60 } })]}
        teacherName={(id) => id}
        sharesOf={(id) => (id === "r-7a-ma" ? stored : [])}
      />,
    );
    // The lead's row and the share's, side by side under one post.
    expect(screen.getByText("unstaffedRow(7A|Matematik|180)")).toBeInTheDocument();
    const share = screen.getByText("unstaffedShareRow(7A|Matematik|1|60|60)").closest("li")!;
    await user.click(within(share).getByRole("button", { name: "suggestTeachers" }));
    expect(asked.ids).toEqual(["r-7a-ma@60"]);

    await user.click(within(share).getByRole("button", { name: "suggestAssignNamed(t-anna)" }));
    // The whole list again, the teacherless share now Anna's; the lead untouched.
    expect(assignShare).toHaveBeenCalledWith({
      requirementId: "r-7a-ma",
      shares: [
        { teacherId: "t-bo", lessons: 1, minutes: 60 },
        { teacherId: "t-anna", lessons: 1, minutes: 60 },
      ],
    });
    expect(assign).not.toHaveBeenCalled();
  });

  it("says when every row has a teacher", () => {
    render(<UnstaffedPanel rows={[]} teacherName={(id) => id} sharesOf={() => []} />);
    expect(screen.getByText("unstaffedEmpty")).toBeInTheDocument();
  });
});
