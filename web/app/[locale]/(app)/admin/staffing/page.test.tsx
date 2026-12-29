import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { TeacherLoadReport } from "@/lib/teacher-load";
import StaffingPage from "./page";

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
 * Mounts the real page over a mocked report, for the three things only the
 * page decides: the KPI strip, the empty-riktmärke notice, and that the two
 * toggles reach the matrix. The matrix's own rendering is covered in
 * components/staffing/staffing-matrix.test.tsx.
 */

const year = { id: "y1", name: "2026/2027", isActive: true, startDate: "2026-08-17", endDate: "2027-06-11" };
/** Last year, and this year as rolled from it (staffing Fas 5). */
const lastYear = { id: "y0", name: "2025/2026", isActive: false, startDate: "2025-08-18", endDate: "2026-06-12", predecessorId: null };
const rolledYear = { ...year, predecessorId: "y0" };

const report: TeacherLoadReport & { academicYearId: string; horizon: "planned"; year: typeof year } = {
  academicYearId: "y1",
  horizon: "planned",
  year,
  loadModel: "MINUTES",
  teachers: [
    {
      userId: "t-bo",
      employment: {
        userId: "t-bo",
        employmentPercent: 100,
        reductionPercent: 0,
        contractKind: "FERIE",
        teachingTargetMinutesPerWeek: null,
        signature: "BO",
      },
      targetMinutesPerWeek: 1080,
      assignedMinutesPerWeek: 1200,
      peakMinutesPerWeek: 1260,
      dutyMinutesPerWeek: 0,
      countedDutyMinutesPerWeek: 0,
      countedMinutesPerWeek: 1200,
      balanceMinutesPerWeek: -120,
      percentOfTarget: 111.1,
      status: "OVER",
      requirementCount: 1,
      dutyCount: 0,
      subjects: [
        {
          subjectId: "s-ma",
          subjectName: "Matematik",
          minutesPerWeek: 1200,
          shareOfTeaching: 1,
          percentOfEmployment: 100,
          percentOfFullTime: 111.1,
        },
      ],
      assignments: [],
      annual: {
        assignedHoursPerYear: 800,
        regulatedHoursPerYear: 1360,
        workDaysPerYear: 194,
        contractKind: "FERIE",
        annualHours: null,
        unregulatedHoursPerYear: null,
        semesterHoursPerWeek: null,
        dutyHoursPerYear: 0,
        teachingWeeksPerYear: 38,
        percentOfRegulated: null,
      },
    },
  ],
  unstaffedRequirements: [
    {
      requirementId: "r-1",
      subjectId: "s-no",
      subjectName: "NO",
      studentGroupId: "g-7a",
      groupName: "7A",
      minutesPerWeek: 120,
      teacherMinutesPerWeek: 120,
      gradeSpan: { min: 7, max: 7 },
    },
  ],
  unqualifiedAssignments: [],
  qualificationsRecorded: false,
  subjectBottlenecks: [],
  bottlenecksComputed: false,
  totals: { teacherMinutesPerWeek: 1200, lessonMinutesPerWeek: 1320, dutyMinutesPerWeek: 0 },
};

const state = vi.hoisted(() => ({
  policy: null as unknown,
  report: null as unknown,
  reportLoading: false,
  years: null as unknown as unknown[],
  /** Per year id: the load report, or an Error the read failed with. */
  reports: {} as Record<string, unknown>,
  employments: {} as Record<string, unknown[]>,
  duties: {} as Record<string, unknown[]>,
  assign: null as unknown as (body: unknown) => Promise<unknown>,
}));

vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({ data: state.years, isLoading: false, isError: false }),
  useSubjects: () => ({
    data: [{ id: "s-ma", name: "Matematik", code: "MA", color: null, requiredRoomTypeId: null }],
    isLoading: false,
    isError: false,
  }),
  usePeople: () => ({
    data: [
      { id: "t-bo", role: "TEACHER", firstName: "Bo", lastName: "Alm", email: "bo@s.se", phone: null, isActive: true, invitedAt: null, studentGroupId: null },
      { id: "t-left", role: "TEACHER", firstName: "Gun", lastName: "Gone", email: "gun@s.se", phone: null, isActive: false, invitedAt: null, studentGroupId: null },
    ],
  }),
  useGroups: () => ({ data: [{ id: "g-7a", academicYearId: "y1", name: "7A", kind: "CLASS", gradeLevel: 7 }] }),
  useRequirements: () => ({
    data: [
      {
        id: "r-bo-ma",
        academicYearId: "y1",
        subjectId: "s-ma",
        studentGroupId: "g-7a",
        teacherId: "t-bo",
        coTeacherId: null,
        lessonsPerWeek: 4,
        minutesPerLesson: 60,
      },
    ],
  }),
}));

// Delade lektioner: no share in this school unless a test sets some; the
// grouping by post is the real one.
const shareRows = vi.hoisted(() => ({ current: [] as { requirementId: string; teacherId: string | null; lessons: number; minutes: number }[] }));
vi.mock("@/lib/requirement-shares", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/requirement-shares")>()),
  useRequirementShares: () => ({ data: shareRows.current }),
}));

vi.mock("@/lib/staffing-queries", () => ({
  useStaffingLoad: (yearId: string | null) => {
    const other = yearId !== null && yearId !== "y1" ? state.reports[yearId] : undefined;
    if (other instanceof Error) return { data: undefined, isLoading: false, isError: true, error: other };
    if (other !== undefined) return { data: other, isLoading: false, isError: false };
    return {
      data: state.reportLoading ? undefined : state.report,
      isLoading: state.reportLoading,
      isError: false,
    };
  },
  useStaffingPolicy: () => ({ data: state.policy, isSuccess: true }),
  useSaveStaffingPolicy: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTeacherEmployments: (yearId: string | null) => ({
    data: yearId === null ? undefined : (state.employments[yearId] ?? []),
  }),
  useTeacherQualifications: () => ({ data: [] }),
  useTeacherEmploymentActions: () => ({
    save: { mutateAsync: vi.fn(), isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
    createPeriod: { mutateAsync: vi.fn(), isPending: false },
    updatePeriod: { mutateAsync: vi.fn(), isPending: false },
    removePeriod: { mutateAsync: vi.fn(), isPending: false },
  }),
  useReplaceTeacherQualifications: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTeacherDuties: (yearId: string | null, userId?: string | null) => ({
    data: yearId === null ? undefined : userId ? [] : (state.duties[yearId] ?? []),
    isLoading: false,
    isError: false,
  }),
  useTeacherDutyActions: () => ({
    create: { mutateAsync: vi.fn(), isPending: false },
    update: { mutateAsync: vi.fn(), isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
  }),
  useSuggestTeachers: (requirementId: string) => ({
    isLoading: false,
    isError: false,
    data: {
      requirementId,
      subjectId: "s-no",
      studentGroupId: "g-7a",
      gradeSpan: { min: 7, max: 7 },
      teacherMinutesPerWeek: 120,
      qualificationsRecorded: false,
      candidates: [
        {
          userId: "t-bo",
          qualificationKind: null,
          teachesSubjectAlready: false,
          teachesGroupAlready: true,
          currentlyAssigned: false,
          remainingMinutesPerWeek: -240,
          wouldExceed: true,
          status: "OVER",
        },
      ],
    },
  }),
  useAssignTeacher: () => ({ mutateAsync: (body: unknown) => state.assign(body), isPending: false }),
  useAssignShare: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Staffing Fas 3: the drawer's Historik card reads its own module and the
// school's time zone, and links to the printable uppdragsbeskrivning.
const historyAsked = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/staffing-history-queries", () => ({
  useEmploymentHistory: (...args: unknown[]) => {
    historyAsked.push(args);
    return { data: undefined, isLoading: false, isError: false };
  },
}));
const me = vi.hoisted(() => ({ adminProfile: undefined as string | undefined }));
vi.mock("@/components/profile-context", () => ({
  // The page and the employment card ask who may carry or write a post
  // (Roller i skolan): no adminProfile reads as a full administrator.
  useProfile: () => ({
    profile: { id: "u-admin", ...(me.adminProfile ? { adminProfile: me.adminProfile } : {}) },
    school: { timezone: "Europe/Stockholm" },
  }),
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}));

/*
 * Föreslå bemanning (staffing Fas 4): the dialog's own behaviour is
 * staffing-proposal-dialog.test.tsx's. Here only what the page decides —
 * the button, #propose, and what it hands the dialog.
 */
const proposalProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("./staffing-proposal-dialog", () => ({
  StaffingProposalDialog: (props: Record<string, unknown>) => {
    proposalProps.push(props);
    return props.open ? <div role="dialog" aria-label="proposal" /> : null;
  },
}));

/*
 * Släppta poster: the card's own behaviour is engine-release-card.test.tsx's. Here only what the page decides — where it
 * sits, when it is drawn, and what it is handed.
 */
const releaseProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/components/staffing/engine-release-card", () => ({
  EngineReleaseCard: (props: Record<string, unknown>) => {
    releaseProps.push(props);
    return <section aria-label="released-posts" />;
  },
}));

/*
 * Rektorns bedömning (R1 del G3): the card writes through react-query and is tested on its own (scope-assessment-card.test.tsx). Here only
 * what the page decides: that the drawer draws it from the report's `scope` block, and what it is handed.
 */
const assessmentProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/components/staffing/scope-assessment-card", () => ({
  ScopeAssessmentCard: (props: Record<string, unknown>) => {
    assessmentProps.push(props);
    return <section aria-label="scope-assessment" />;
  },
}));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      `${namespace === "engineMessages" ? "engine:" : ""}${key}${
        values ? `(${Object.values(values).join("|")})` : ""
      }`;
    t.has = () => true;
    return t;
  },
}));

describe("StaffingPage", () => {
  beforeEach(() => {
    releaseProps.length = 0;
    state.policy = null;
    state.report = report;
    state.reportLoading = false;
    state.years = [year];
    state.reports = {};
    state.employments = {};
    state.duties = {};
  });

  it("shows the KPI strip, reading an unchecked school as 'not recorded' rather than zero", () => {
    render(<StaffingPage />);
    const kpiUnstaffed = screen.getByText("kpiUnstaffed").parentElement!;
    expect(within(kpiUnstaffed).getByText("1")).toBeInTheDocument();
    const kpiUnqualified = screen.getByText("kpiUnqualified").parentElement!;
    expect(within(kpiUnqualified).getByText("kpiUnqualifiedNotRecorded")).toBeInTheDocument();
    const kpiOver = screen.getByText("kpiOverTarget").parentElement!;
    expect(within(kpiOver).getByText("1")).toBeInTheDocument();
    // Bottlenecks are unknowable without behörigheter: said, not zeroed.
    const kpiBottlenecks = screen.getByText("kpiBottlenecks").parentElement!;
    expect(within(kpiBottlenecks).getByText("kpiUnqualifiedNotRecorded")).toBeInTheDocument();
    expect(screen.getByText("bottlenecksNotComputed")).toBeInTheDocument();
  });

  it("counts the short subjects in the KPI strip once capacity is known", () => {
    state.report = {
      ...report,
      qualificationsRecorded: true,
      bottlenecksComputed: true,
      subjectBottlenecks: [
        {
          subjectId: "s-no",
          subjectName: "NO",
          unstaffedCount: 1,
          demandedMinutesPerWeek: 120,
          qualifiedRemainingMinutesPerWeek: 0,
          qualifiedTeacherCount: 1,
          qualifiedNoTargetCount: 0,
          short: true,
        },
      ],
    };
    render(<StaffingPage />);
    const kpiBottlenecks = screen.getByText("kpiBottlenecks").parentElement!;
    expect(within(kpiBottlenecks).getByText("1")).toBeInTheDocument();
    expect(screen.getByText("bottleneckShort(120)")).toBeInTheDocument();
  });

  it("scrolls to the panel a link named in its hash once the report has drawn it", () => {
    /*
     * /admin/generate links to /admin/staffing#unstaffed. The page first draws
     * a skeleton, so the target does not exist when Next handles the hash —
     * and Next gives the hash up for good ("a missing hash target is still a
     * handled scroll intent"). The admin landed at the top, the panel below
     * the whole matrix.
     */
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.id);
    };
    window.history.replaceState(null, "", "#unstaffed");
    try {
      state.reportLoading = true;
      const { rerender } = render(<StaffingPage />);
      expect(document.getElementById("unstaffed")).toBeNull();
      state.reportLoading = false;
      rerender(<StaffingPage />);
      expect(scrolled).toHaveBeenCalledWith("unstaffed");
      expect(document.activeElement).toBe(document.getElementById("unstaffed"));
    } finally {
      Element.prototype.scrollIntoView = original;
      window.history.replaceState(null, "", window.location.pathname);
    }
  });

  it("staffs an unstaffed row from the panel and shows WARN's sentence in the panel, naming the row", async () => {
    const user = userEvent.setup();
    const assigned = vi.fn().mockResolvedValue({
      id: "r-1",
      teacherId: "t-bo",
      warnings: [
        {
          code: "STAFF_TEACHER_OVER_TARGET",
          params: { role: "TEACHER", minutes: 1320, target: 1080, limit: 1188, tolerance: 10 },
        },
      ],
    });
    state.assign = assigned;
    render(<StaffingPage />);
    await user.click(screen.getByRole("button", { name: "suggestTeachers" }));
    await user.click(screen.getByRole("button", { name: "suggestAssignNamed(Bo Alm)" }));
    expect(assigned).toHaveBeenCalledWith({ requirementId: "r-1", teacherId: "t-bo" });
    const sentence = await screen.findByText(
      "engine:STAFF_TEACHER_OVER_TARGET(TEACHER|1320|1080|1188|10)",
    );
    const banner = sentence.closest("[aria-live]")!;
    expect(banner).toHaveTextContent("warnedTitle 7A · NO");
    // In the panel the click was made in, which sits below the matrix — not
    // above the matrix, off-screen from the admin after the click.
    expect(document.getElementById("unstaffed")!.contains(banner)).toBe(true);
  });

  it("says no riktmärke is set when the school has no policy, and opens the card on request", async () => {
    const user = userEvent.setup();
    render(<StaffingPage />);
    expect(screen.getByText("noTargetTitle")).toBeInTheDocument();
    expect(document.getElementById("staffing-policy")).toBeNull();
    await user.click(screen.getByRole("button", { name: "noTargetAction" }));
    expect(document.getElementById("staffing-policy")).not.toBeNull();
  });

  it("drops the notice once a riktmärke is saved", () => {
    state.policy = {
      id: "p1",
      fullTimeTeachingMinutesPerWeek: 1080,
      fullTimeRegulatedHoursPerYear: 1360,
      fullTimeAnnualHours: 1767,
      workDaysPerYear: 194,
      semesterHoursPerWeek: 40,
      qualificationMode: "WARN",
      overAllocationMode: "WARN",
      overAllocationTolerancePercent: 10,
      loadModel: "MINUTES",
      unstaffedGeneration: "ALLOW",
    };
    render(<StaffingPage />);
    expect(screen.queryByText("noTargetTitle")).not.toBeInTheDocument();
  });

  it("switches the matrix between standardvecka and toppvecka, and minutes and percent", async () => {
    const user = userEvent.setup();
    render(<StaffingPage />);
    const row = screen.getByText("Bo Alm").closest("tr")!;
    expect(within(row).getAllByRole("cell")[0]?.textContent).toBe("1200");
    expect(screen.getByRole("columnheader", { name: "teachingHeader" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "weekPeak" }));
    expect(screen.getByRole("columnheader", { name: "teachingPeakHeader" })).toBeInTheDocument();
    expect(within(screen.getByText("Bo Alm").closest("tr")!).getAllByRole("cell")[3]?.textContent).toBe("1260");
    expect(screen.getByText("weekHintPeak")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "unitPercent" }));
    expect(within(screen.getByText("Bo Alm").closest("tr")!).getAllByRole("cell")[0]?.textContent).toBe("100 %");
  });

  it("lists the unstaffed rows with a link to the timplan", () => {
    render(<StaffingPage />);
    const row = screen.getByText("unstaffedRow(7A|NO|120)").closest("li")!;
    expect(within(row).getByRole("link", { name: "openRequirements" })).toHaveAttribute(
      "href",
      "/admin/requirements",
    );
  });

  it("opens the drawer for a teacher", async () => {
    const user = userEvent.setup();
    render(<StaffingPage />);
    await user.click(screen.getByRole("button", { name: "openDrawer(Bo Alm)" }));
    // Lazy: the drawer's module is fetched on the first click.
    expect(await screen.findByRole("dialog")).toHaveTextContent("employmentTitle");
    expect(screen.getByRole("dialog")).toHaveTextContent("qualificationsTitle");
    expect(screen.getByRole("dialog")).toHaveTextContent("drawerSubtitle(111,1|1200|1080)");
    // Fas 2: the uppdrag and the rows the teacher carries, each one handable on.
    expect(screen.getByRole("dialog")).toHaveTextContent("dutiesTitle");
    expect(
      within(screen.getByRole("dialog")).getByRole("button", { name: "changeTeacherFor(7A · Matematik)" }),
    ).toBeInTheDocument();
    // Fas 3: årsarbetstid, the printable uppdragsbeskrivning, and a Historik
    // that reads nothing until it is unfolded.
    const dialog = within(screen.getByRole("dialog"));
    // Both cards title themselves "title" under their own namespace here.
    expect(dialog.getAllByRole("heading", { name: "title" })).toHaveLength(2);
    expect(dialog.getByText("captionAdmin")).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "printUppdrag" })).toHaveAttribute(
      "href",
      "/admin/staffing/uppdragsbeskrivning?teacher=t-bo&year=y1",
    );
    // The handover's page is opened for this teacher and for the year the drawer shows, which is not the active one when another is picked.
    expect(dialog.getByRole("link", { name: "handover" })).toHaveAttribute("href", "/admin/staffing/handover?teacher=t-bo&year=y1");
    expect(historyAsked.at(-1)).toEqual(["t-bo", "y1", false]);
  });

  describe("Omfattning enligt förordningen (SFS 2026:1487, R1 del C)", () => {
    // The card and the mark are tested on their own; what only the page decides is whether they are wired: the warning on top,
    // the matrix's mark, and the card in the drawer, each drawn from the report's `scope` block and from nothing else.
    const version = { code: "SFS2026:1487", sfs: "SFS 2026:1487", title: "x", validFrom: "2027-07-01", validTo: null, source: "https://example.invalid/sfs" };
    const bo = (verdict: "OVER_MAX" | "INSIDE") => ({
      userId: "t-bo",
      verdict,
      notJudged: null,
      teachingHours: 731,
      stages: [{ gradeFrom: 7, gradeTo: 9, hours: 731, teachingHoursLow: 500, teachingHoursHigh: 600, planningFloorPercent: 110 }],
      unregulatedHours: 0,
      unknownGradeHours: 0,
      fullTimeHighestHours: 600,
      fullTimeLowestHours: 500,
      highestHours: 650,
      ordinanceHighestHours: 650,
      planningFloorHours: 804.1,
      remainingHours: null,
      planningFits: null,
    });
    const withScope = (verdict: "OVER_MAX" | "INSIDE", overrides: Record<string, unknown> = {}) => {
      state.report = { ...report, scope: { version, yearReason: null, interpretations: [], teachers: [bo(verdict)], ...overrides } };
    };

    it("warns on top, with the count, and marks the teacher in the matrix, when teachers are over the ordinance's highest level", () => {
      withScope("OVER_MAX", { teachers: [bo("OVER_MAX"), { ...bo("OVER_MAX"), userId: "t-ny" }, { ...bo("INSIDE"), userId: "t-inne" }] });
      render(<StaffingPage />);
      expect(screen.getByText("scopeNoticeTitle(2)")).toBeInTheDocument();
      expect(within(screen.getByText("Bo Alm").closest("tr")!).getByText("scopeOverBadge")).toBeInTheDocument();
    });

    it("does not say a teacher over only the level the rektor set is over the ordinance: the warning counts the ordinance's, and the level's has its own", () => {
      withScope("OVER_MAX", {
        teachers: [bo("OVER_MAX"), { ...bo("INSIDE"), userId: "t-ny", verdict: "OVER_OWN" }, { ...bo("INSIDE"), userId: "t-inne" }],
      });
      render(<StaffingPage />);
      expect(screen.getByText("scopeNoticeTitle(1)")).toBeInTheDocument();
      expect(screen.getByText("scopeOwnNoticeTitle(1)")).toBeInTheDocument();
      expect(within(screen.getByText("Bo Alm").closest("tr")!).getByText("scopeOverBadge")).toBeInTheDocument();
    });

    it("says nothing when nobody is over, when the year is one the ordinance does not reach, and from a gateway with no such block", () => {
      withScope("INSIDE");
      const { unmount } = render(<StaffingPage />);
      expect(screen.queryByText(/scopeNoticeTitle/)).not.toBeInTheDocument();
      expect(screen.queryByText("scopeOverBadge")).not.toBeInTheDocument();
      unmount();
      withScope("OVER_MAX", { version: null, yearReason: "NOT_IN_FORCE", teachers: [{ ...bo("INSIDE"), verdict: "NOT_JUDGED" }] });
      const second = render(<StaffingPage />);
      expect(screen.queryByText(/scopeNoticeTitle/)).not.toBeInTheDocument();
      second.unmount();
      state.report = report;
      render(<StaffingPage />);
      expect(screen.queryByText(/scopeNoticeTitle/)).not.toBeInTheDocument();
    });

    it("says once, over the page, why nothing is judged in a year that begins before the ordinance, with the day it holds from (the review of #387, L-8)", () => {
      withScope("INSIDE", { version: null, yearReason: "NOT_IN_FORCE", upcoming: { sfs: "SFS 2026:1487", validFrom: "2027-07-01" }, teachers: [{ ...bo("INSIDE"), verdict: "NOT_JUDGED" }] });
      render(<StaffingPage />);
      expect(screen.getAllByText("scopeYearNotInForce(SFS 2026:1487|1 juli 2027)")).toHaveLength(1);
      expect(screen.queryByText(/scopeNoticeTitle/)).not.toBeInTheDocument();
    });

    it("says it without a day when the gateway names none, and says the ten-year numbering has no levels", () => {
      withScope("INSIDE", { version: null, yearReason: "NOT_IN_FORCE", teachers: [] });
      const { unmount } = render(<StaffingPage />);
      expect(screen.getByText("scopeYearNotInForceNoDate")).toBeInTheDocument();
      unmount();
      withScope("INSIDE", { yearReason: "NUMBERING_NOT_COVERED" });
      render(<StaffingPage />);
      expect(screen.getByText("scopeYearNumbering")).toBeInTheDocument();
    });

    it("says nothing of the year when the ordinance judges it, and from a gateway with no such block", () => {
      withScope("INSIDE");
      const { unmount } = render(<StaffingPage />);
      expect(screen.queryByText(/scopeYear/)).not.toBeInTheDocument();
      unmount();
      state.report = report;
      render(<StaffingPage />);
      expect(screen.queryByText(/scopeYear/)).not.toBeInTheDocument();
    });

    it("draws the card in the teacher's drawer from the same block, and none for a year the ordinance does not reach", async () => {
      const user = userEvent.setup();
      assessmentProps.length = 0;
      const assessment = { levelHours: 600, exceptionKind: null, ownInitiativeOn: null, note: null, decidedAt: "2027-03-05T08:00:00.000Z" };
      withScope("OVER_MAX", { teachers: [{ ...bo("OVER_MAX"), assessment }] });
      const first = render(<StaffingPage />);
      await user.click(screen.getByRole("button", { name: "openDrawer(Bo Alm)" }));
      const dialog = within(await screen.findByRole("dialog", {}, { timeout: 5000 }));
      expect(await dialog.findByText("verdictOverMax(81)")).toBeInTheDocument();
      // The rektor's assessment is drawn under it, handed the teacher, the year, what the block says of them and the span's full-time edge.
      expect(dialog.getByRole("region", { name: "scope-assessment" })).toBeInTheDocument();
      expect(assessmentProps.at(-1)).toMatchObject({
        teacher: expect.objectContaining({ id: "t-bo" }),
        academicYearId: "y1",
        assessment,
        fullTimeHighestHours: 600,
      });
      first.unmount();
      assessmentProps.length = 0;
      withScope("OVER_MAX", { version: null, yearReason: "NOT_IN_FORCE" });
      render(<StaffingPage />);
      await user.click(screen.getByRole("button", { name: "openDrawer(Bo Alm)" }));
      await screen.findByRole("dialog", {}, { timeout: 5000 });
      expect(screen.queryByText("verdictOverMax(81)")).not.toBeInTheDocument();
      // A year the ordinance does not reach has no report to assess against: the card is not drawn there either.
      expect(screen.queryByRole("region", { name: "scope-assessment" })).not.toBeInTheDocument();
    });
  });

  describe("Rektorns bedömning: for the teacher who has no hours yet", () => {
    const version = { code: "SFS2026:1487", sfs: "SFS 2026:1487", title: "x", validFrom: "2027-07-01", validTo: null, source: "https://example.invalid/sfs" };
    // A post and no teaching: the report has the row (NO_TEACHING), and scopeCardOf draws no card for it.
    const idle = {
      userId: "t-bo",
      verdict: "NOT_JUDGED",
      notJudged: "NO_TEACHING",
      teachingHours: 0,
      stages: [],
      unregulatedHours: 0,
      unknownGradeHours: 0,
      fullTimeHighestHours: null,
      fullTimeLowestHours: null,
      highestHours: null,
      ordinanceHighestHours: null,
      planningFloorHours: null,
      remainingHours: null,
      planningFits: null,
    };

    it("draws the card for a teacher with a post and no hours, where a level is wanted before Föreslå bemanning hands any out", async () => {
      const user = userEvent.setup();
      assessmentProps.length = 0;
      state.report = { ...report, scope: { version, yearReason: null, interpretations: [], teachers: [idle] } };
      render(<StaffingPage />);
      await user.click(screen.getByRole("button", { name: "openDrawer(Bo Alm)" }));
      const dialog = within(await screen.findByRole("dialog", {}, { timeout: 5000 }));
      expect(await dialog.findByRole("region", { name: "scope-assessment" })).toBeInTheDocument();
      expect(assessmentProps.at(-1)).toMatchObject({ teacher: expect.objectContaining({ id: "t-bo" }), academicYearId: "y1", assessment: undefined, fullTimeHighestHours: null });
    });

    it("draws none in the ten-year numbering, where the gateway refuses every write", async () => {
      const user = userEvent.setup();
      assessmentProps.length = 0;
      state.report = { ...report, scope: { version, yearReason: "NUMBERING_NOT_COVERED", interpretations: [], teachers: [{ ...idle, teachingHours: 600, notJudged: null, verdict: "INSIDE" }] } };
      render(<StaffingPage />);
      await user.click(screen.getByRole("button", { name: "openDrawer(Bo Alm)" }));
      await screen.findByRole("dialog", {}, { timeout: 5000 });
      expect(screen.queryByRole("region", { name: "scope-assessment" })).not.toBeInTheDocument();
    });
  });

  describe("Föreslå bemanning (staffing Fas 4)", () => {
    beforeEach(() => {
      proposalProps.length = 0;
    });

    it("loads nothing of the dialog until the button is pressed, then hands it the year and the report's targets", async () => {
      const user = userEvent.setup();
      state.policy = { fullTimeTeachingMinutesPerWeek: 1080, qualificationMode: "REFUSE", overAllocationTolerancePercent: 5 };
      render(<StaffingPage />);
      expect(proposalProps).toHaveLength(0);
      await user.click(screen.getByRole("button", { name: "proposal.open" }));
      expect(await screen.findByRole("dialog", { name: "proposal" })).toBeInTheDocument();
      expect(proposalProps.at(-1)).toMatchObject({
        open: true,
        academicYearId: "y1",
        academicYearName: "2026/2027",
        teachersWithTarget: 1,
        teachersTotal: 1,
        qualificationsRecorded: false,
        policy: state.policy,
      });
      const props = proposalProps.at(-1)!;
      expect((props.subjectName as (id: string) => string)("s-ma")).toBe("Matematik");
      expect((props.groupName as (id: string) => string)("g-7a")).toBe("7A");
      expect((props.teacherName as (id: string) => string)("t-bo")).toBe("Bo Alm");
    });

    it("marks the button with the areas of the proposal it asks for (Läsbehörighet)", () => {
      render(<StaffingPage />);
      expect(screen.getByRole("button", { name: "proposal.open" })).toHaveAttribute(
        "data-writes",
        "SCHEMALAGGNING DRIFT",
      );
      // Reading the riktmärke is every administrator's: the card's own Spara is marked, not its toggle.
      expect(screen.getByRole("button", { name: "settings" })).not.toHaveAttribute("data-writes");
    });

    it("opens from /admin/generate's #propose once the report has drawn", async () => {
      window.history.replaceState(null, "", "#propose");
      try {
        state.reportLoading = true;
        const { rerender } = render(<StaffingPage />);
        expect(proposalProps).toHaveLength(0);
        state.reportLoading = false;
        rerender(<StaffingPage />);
        expect(await screen.findByRole("dialog", { name: "proposal" })).toBeInTheDocument();
      } finally {
        window.history.replaceState(null, "", window.location.pathname);
      }
    });

    it("opens for the year /admin/generate plans (?year=), not the active one", async () => {
      // Generate may plan a rolled year not yet activated; its "Föreslå
      // bemanning" opened this page on the ACTIVE year, and an apply there
      // staffed the wrong year's rows.
      state.years = [year, lastYear];
      state.reports = { y0: { ...report, academicYearId: "y0" } };
      window.history.replaceState(null, "", "?year=y0#propose");
      try {
        render(<StaffingPage />);
        expect(await screen.findByRole("dialog", { name: "proposal" })).toBeInTheDocument();
        expect(proposalProps.at(-1)).toMatchObject({ academicYearId: "y0", academicYearName: "2025/2026" });
      } finally {
        window.history.replaceState(null, "", window.location.pathname);
      }
    });

    it("ignores a ?year= the school does not have", async () => {
      window.history.replaceState(null, "", "?year=nope#propose");
      try {
        render(<StaffingPage />);
        expect(await screen.findByRole("dialog", { name: "proposal" })).toBeInTheDocument();
        expect(proposalProps.at(-1)).toMatchObject({ academicYearId: "y1" });
      } finally {
        window.history.replaceState(null, "", window.location.pathname);
      }
    });

    it("stays mounted after it closes, so the applied toast's Ångra still has it", async () => {
      const user = userEvent.setup();
      render(<StaffingPage />);
      await user.click(screen.getByRole("button", { name: "proposal.open" }));
      await screen.findByRole("dialog", { name: "proposal" });
      act(() => (proposalProps.at(-1)!.onOpenChange as (open: boolean) => void)(false));
      expect(screen.queryByRole("dialog", { name: "proposal" })).toBeNull();
      expect(proposalProps.at(-1)).toMatchObject({ open: false });
    });
  });

  describe("Släppta poster", () => {
    it("draws the card after the unstaffed rows and before the bottlenecks, and loads it behind a skeleton", async () => {
      render(<StaffingPage />);
      const card = await screen.findByRole("region", { name: "released-posts" });
      const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(before(document.getElementById("unstaffed")!, card)).toBe(true);
      expect(before(card, document.getElementById("staffing-bottlenecks")!)).toBe(true);
    });

    it("hands it the year, the posts, the groups and the subjects the page holds", async () => {
      render(<StaffingPage />);
      await screen.findByRole("region", { name: "released-posts" });
      const props = releaseProps.at(-1)!;
      expect(props.academicYearId).toBe("y1");
      expect((props.requirements as { id: string }[]).map((row) => row.id)).toEqual(["r-bo-ma"]);
      expect(props.groups).toEqual([{ id: "g-7a", academicYearId: "y1", name: "7A", kind: "CLASS", gradeLevel: 7 }]);
      expect(props.subjects).toEqual([expect.objectContaining({ id: "s-ma", name: "Matematik" })]);
    });

    it("names teachers as the page does, and the person who released a post by their name or by none", async () => {
      render(<StaffingPage />);
      await screen.findByRole("region", { name: "released-posts" });
      const props = releaseProps.at(-1)!;
      expect((props.teacherName as (id: string) => string)("t-bo")).toBe("Bo Alm");
      expect((props.personName as (id: string) => string | null)("t-bo")).toBe("Bo Alm");
      // A person the roster does not hold is not named by their id's head: the card says so in words.
      expect((props.personName as (id: string) => string | null)("u-removed")).toBeNull();
    });

    it("counts a teacher as staff unless their account is switched off, so a post whose teacher has left is open", async () => {
      render(<StaffingPage />);
      await screen.findByRole("region", { name: "released-posts" });
      const activeStaff = releaseProps.at(-1)!.activeStaff as (id: string) => boolean;
      expect(activeStaff("t-bo")).toBe(true);
      expect(activeStaff("t-left")).toBe(false);
      // The roster has not named them (yet): not taken for having left.
      expect(activeStaff("t-unlisted")).toBe(true);
    });

    it("draws it for no year, and not before the report has", () => {
      state.reportLoading = true;
      const { unmount } = render(<StaffingPage />);
      expect(screen.queryByRole("region", { name: "released-posts" })).toBeNull();
      expect(releaseProps).toEqual([]);
      unmount();

      state.reportLoading = false;
      state.years = [];
      render(<StaffingPage />);
      expect(screen.queryByRole("region", { name: "released-posts" })).toBeNull();
    });
  });

  describe("last year (staffing Fas 5)", () => {
    const lastReport = {
      ...report,
      academicYearId: "y0",
      teachers: [
        { ...report.teachers[0]!, countedMinutesPerWeek: 960, employment: { ...report.teachers[0]!.employment!, employmentPercent: 80 } },
        { ...report.teachers[0]!, userId: "t-gone", employment: null, countedMinutesPerWeek: 600 },
      ],
    };

    it("offers no comparison and no carry for a year that was not rolled from another", () => {
      state.employments = { y0: [{ id: "e0", userId: "t-bo" }] };
      render(<StaffingPage />);
      expect(screen.queryByRole("tab", { name: "compare.withLastYear" })).toBeNull();
      expect(screen.queryByText(/carry.noticeTitle/)).toBeNull();
    });

    it("compares per teacher with the predecessor, naming who left, and filters to the changed", async () => {
      const user = userEvent.setup();
      const same = { ...report.teachers[0]!, userId: "t-same" };
      state.years = [rolledYear, lastYear];
      state.report = { ...report, teachers: [...report.teachers, same] };
      state.reports = { y0: { ...lastReport, teachers: [...lastReport.teachers, same] } };
      render(<StaffingPage />);
      await user.click(screen.getByRole("tab", { name: "compare.withLastYear" }));

      const row = (await screen.findByText("Bo Alm")).closest("tr")!;
      expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
        "80 %",
        "100 %(+20 %)",
        "960",
        "1200",
        "+240",
      ]);
      // A teacher with no row this year is a row, said in words.
      const gone = screen.getByText("t-gone").closest("tr")!;
      expect(gone).toHaveTextContent("changeLEFT");
      expect(within(gone).getAllByRole("cell")[3]?.textContent).toBe("—");
      expect(screen.getByText("footnote")).toBeInTheDocument();
      // The matrix's own toggles do not apply here.
      expect(screen.queryByRole("tab", { name: "weekPeak" })).toBeNull();

      expect(screen.getByText("t-same")).toBeInTheDocument();
      await user.click(screen.getByRole("checkbox", { name: "changedOnly" }));
      expect(screen.getByText("Bo Alm")).toBeInTheDocument();
      expect(screen.getByText("t-gone")).toBeInTheDocument();
      expect(screen.queryByText("t-same")).toBeNull();
    });

    it("says why there is no comparison instead of drawing last year as zeros", async () => {
      const user = userEvent.setup();
      state.years = [rolledYear, lastYear];
      state.reports = {
        y0: new ApiError(409, "…", "ROLLOVER_NOT_ACTIVATED"),
      };
      render(<StaffingPage />);
      await user.click(screen.getByRole("tab", { name: "compare.withLastYear" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("notActivated(2025/2026)");
      expect(screen.queryByRole("table")).toBeNull();
    });

    it("offers to carry last year's tjänster only while this year has none and last year has some", () => {
      state.years = [rolledYear, lastYear];
      state.employments = { y0: [{ id: "e0", userId: "t-bo" }] };
      const { unmount } = render(<StaffingPage />);
      expect(screen.getByText("carry.noticeTitle(2025/2026)")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "carry.noticeAction" })).toBeInTheDocument();
      unmount();

      // Started by hand: no nag.
      state.employments = { y0: [{ id: "e0", userId: "t-bo" }], y1: [{ id: "e1", userId: "t-bo" }] };
      const second = render(<StaffingPage />);
      expect(screen.queryByText(/carry.noticeTitle/)).toBeNull();
      second.unmount();

      // Never had any: nothing to offer.
      state.employments = {};
      render(<StaffingPage />);
      expect(screen.queryByText(/carry.noticeTitle/)).toBeNull();
    });

    it("offers the carry only to rektor or a full administrator: it carries tjänster (Roller i skolan)", () => {
      state.years = [rolledYear, lastYear];
      state.employments = { y0: [{ id: "e0", userId: "t-bo" }] };
      me.adminProfile = "SCHEMALAGGARE";
      try {
        render(<StaffingPage />);
        expect(screen.queryByText(/carry.noticeTitle/)).toBeNull();
      } finally {
        me.adminProfile = undefined;
      }
    });

    it("offers the carry to a school that keeps uppdrag but no tjänster, until this year has an uppdrag", () => {
      state.years = [rolledYear, lastYear];
      state.duties = { y0: [{ id: "d0", userId: "t-bo", kind: "APT_KONFERENS", label: "APT" }] };
      const { unmount } = render(<StaffingPage />);
      expect(screen.getByText("carry.noticeTitle(2025/2026)")).toBeInTheDocument();
      unmount();

      // Carried once (or started by hand): an uppdrag here ends the offer, so
      // the page never runs the carry a second time.
      state.duties = { ...state.duties, y1: [{ id: "d1", userId: "t-bo", kind: "APT_KONFERENS", label: "APT" }] };
      render(<StaffingPage />);
      expect(screen.queryByText(/carry.noticeTitle/)).toBeNull();
    });

    it("shows a nedsättning that moved, so a row 'Bara ändrade' keeps has the change on it", async () => {
      const user = userEvent.setup();
      const reduced = (percent: number) => ({
        ...report.teachers[0]!,
        userId: "t-red",
        employment: { ...report.teachers[0]!.employment!, reductionPercent: percent },
      });
      state.years = [rolledYear, lastYear];
      state.report = { ...report, teachers: [reduced(20)] };
      state.reports = { y0: { ...lastReport, teachers: [reduced(0)] } };
      render(<StaffingPage />);
      await user.click(screen.getByRole("tab", { name: "compare.withLastYear" }));
      await user.click(await screen.findByRole("checkbox", { name: "changedOnly" }));
      const row = screen.getByText("t-red").closest("tr")!;
      expect(row).toHaveTextContent("reductionChange(0|20)");
    });
  });
});
