import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { TeacherLoad, TeacherLoadReport } from "@/lib/teacher-load";
import { StaffingMatrix } from "./staffing-matrix";

const reader = vi.hoisted(() => ({ locale: "sv" }));
vi.mock("next-intl", () => ({
  useLocale: () => reader.locale,
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join("|")})` : key,
}));

const teacher = (overrides: Partial<TeacherLoad>): TeacherLoad => ({
  userId: "t-anna",
  employment: {
    userId: "t-anna",
    employmentPercent: 80,
    reductionPercent: 0,
    contractKind: "FERIE",
    teachingTargetMinutesPerWeek: null,
    signature: "ANN",
  },
  targetMinutesPerWeek: 865,
  assignedMinutesPerWeek: 900,
  peakMinutesPerWeek: 960,
  dutyMinutesPerWeek: 0,
  countedDutyMinutesPerWeek: 0,
  countedMinutesPerWeek: 900,
  balanceMinutesPerWeek: -35,
  percentOfTarget: 104,
  status: "OK",
  requirementCount: 2,
  dutyCount: 0,
  subjects: [
    {
      subjectId: "s-ma",
      subjectName: "Matematik",
      minutesPerWeek: 600,
      shareOfTeaching: 0.6667,
      percentOfEmployment: 53.3,
      percentOfFullTime: 55.6,
    },
    {
      subjectId: "s-no",
      subjectName: "Naturorientering",
      minutesPerWeek: 300,
      shareOfTeaching: 0.3333,
      percentOfEmployment: 26.7,
      percentOfFullTime: 27.8,
    },
  ],
  assignments: [],
  annual: {
    assignedHoursPerYear: 600,
    regulatedHoursPerYear: 1088,
    workDaysPerYear: 194,
    contractKind: "FERIE",
    annualHours: null,
    unregulatedHoursPerYear: null,
    semesterHoursPerWeek: null,
    dutyHoursPerYear: 0,
    teachingWeeksPerYear: 38,
    percentOfRegulated: null,
  },
  ...overrides,
});

/** As the gateway sorts them: OVER first, then UNDER, OK, NO_TARGET. */
const report: TeacherLoadReport = {
  loadModel: "MINUTES",
  teachers: [
    teacher({
      userId: "t-bo",
      status: "OVER",
      assignedMinutesPerWeek: 1200,
      peakMinutesPerWeek: 1200,
      targetMinutesPerWeek: 1080,
      balanceMinutesPerWeek: -120,
      percentOfTarget: 111.1,
      subjects: [
        {
          subjectId: "s-no",
          subjectName: "Naturorientering",
          minutesPerWeek: 1200,
          shareOfTeaching: 1,
          percentOfEmployment: 100,
          percentOfFullTime: 111.1,
        },
      ],
    }),
    teacher({ userId: "t-anna" }),
    teacher({
      userId: "t-cilla",
      status: "NO_TARGET",
      employment: null,
      targetMinutesPerWeek: null,
      balanceMinutesPerWeek: null,
      percentOfTarget: null,
      assignedMinutesPerWeek: 180,
      peakMinutesPerWeek: 180,
      subjects: [
        {
          subjectId: "s-ma",
          subjectName: "Matematik",
          minutesPerWeek: 180,
          shareOfTeaching: 1,
          percentOfEmployment: null,
          percentOfFullTime: 16.7,
        },
      ],
    }),
  ],
  unstaffedRequirements: [],
  unqualifiedAssignments: [],
  qualificationsRecorded: false,
  subjectBottlenecks: [],
  bottlenecksComputed: false,
  totals: { teacherMinutesPerWeek: 2280, lessonMinutesPerWeek: 2280, dutyMinutesPerWeek: 0 },
};

const subjects = [
  { id: "s-no", name: "Naturorientering", code: "NO", color: null },
  { id: "s-ma", name: "Matematik", code: "MA", color: "#123456" },
  { id: "s-sv", name: "Svenska", code: "SV", color: null },
];

const requirements = [
  { subjectId: "s-ma", studentGroupId: "g-7a", teacherId: "t-anna", coTeacherId: null },
  { subjectId: "s-ma", studentGroupId: "g-7b", teacherId: "t-anna", coTeacherId: null },
  { subjectId: "s-no", studentGroupId: "g-7a", teacherId: "t-bo", coTeacherId: "t-anna" },
];

const names: Record<string, string> = { "t-anna": "Anna Ek", "t-bo": "Bo Alm", "t-cilla": "Cilla Öst" };
const groups: Record<string, string> = { "g-7a": "7A", "g-7b": "7B" };

const renderMatrix = (
  props: Partial<React.ComponentProps<typeof StaffingMatrix>> = {},
) => {
  const onOpenTeacher = vi.fn();
  render(
    <StaffingMatrix
      report={report}
      subjects={subjects}
      requirements={requirements}
      groupName={(id) => groups[id] ?? "—"}
      teacherName={(id) => names[id] ?? id}
      week="standard"
      unit="minutes"
      onOpenTeacher={onOpenTeacher}
      {...props}
    />,
  );
  return { onOpenTeacher };
};

const rowNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getByRole("rowheader").textContent);

describe("StaffingMatrix", () => {
  it("names the teaching column räknad tid under the Faktor model, and only then", () => {
    renderMatrix();
    expect(screen.getByRole("columnheader", { name: "teachingHeader" })).toBeInTheDocument();
    cleanup();
    renderMatrix({ report: { ...report, loadModel: "FACTOR" } });
    expect(screen.getByRole("columnheader", { name: "teachingHeaderFactor" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "teachingHeader" })).not.toBeInTheDocument();
    cleanup();
    renderMatrix({ report: { ...report, loadModel: "FACTOR" }, week: "peak" });
    expect(screen.getByRole("columnheader", { name: "teachingPeakHeaderFactor" })).toBeInTheDocument();
  });

  it("keeps the report's order — OVER first — and names each row's status", () => {
    renderMatrix();
    expect(rowNames()).toEqual(["Bo AlmstatusOVER", "Anna EkstatusOK", "Cilla ÖststatusNO_TARGET"]);
  });

  it("marks the teachers over the ordinance's highest level beside their status, and nobody else (SFS 2026:1487 3 §)", () => {
    renderMatrix({ overScope: new Set(["t-anna"]) });
    expect(rowNames()).toEqual(["Bo AlmstatusOVER", "Anna EkstatusOKscopeOverBadge", "Cilla ÖststatusNO_TARGET"]);
    // The status is the school's riktmärke and is the report's, untouched by the mark.
    expect(within(screen.getByText("Anna Ek").closest("tr")!).getByText("scopeOverBadge")).toHaveAttribute("title", "scopeOverBadgeTitle");
    cleanup();
    renderMatrix();
    expect(screen.queryByText("scopeOverBadge")).not.toBeInTheDocument();
  });

  it("says of a teacher over only the level the rektor set that it is that level, and never that it is the ordinance's", () => {
    renderMatrix({ overScope: new Set(["t-anna", "t-bo"]), overOrdinance: new Set(["t-bo"]) });
    const anna = within(screen.getByText("Anna Ek").closest("tr")!);
    expect(anna.getByText("scopeOverOwnBadge")).toHaveAttribute("title", "scopeOverOwnBadgeTitle");
    expect(anna.queryByText("scopeOverBadge")).not.toBeInTheDocument();
    const bo = within(screen.getByText("Bo Alm").closest("tr")!);
    expect(bo.getByText("scopeOverBadge")).toHaveAttribute("title", "scopeOverBadgeTitle");
    expect(bo.queryByText("scopeOverOwnBadge")).not.toBeInTheDocument();
  });

  it("keeps the mark out of the row's button, whose aria-label is its whole name for a screen reader", () => {
    renderMatrix({ overScope: new Set(["t-anna"]) });
    const row = screen.getByText("Anna Ek").closest("tr")!;
    // "Visa Anna Ek" names the button and a button's children are presentational: a mark inside it is seen and never heard.
    expect(within(row).getByRole("button", { name: "openDrawer(Anna Ek)" })).toBeInTheDocument();
    expect(within(row).getByText("scopeOverBadge").closest("button")).toBeNull();
  });

  it("shows only taught subjects as columns, by code, and minutes in the cells", () => {
    renderMatrix();
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers.slice(1, 3)).toEqual(["MA", "NO"]);
    expect(headers).not.toContain("SV");

    const anna = screen.getByText("Anna Ek").closest("tr")!;
    const cells = within(anna).getAllByRole("cell");
    expect(cells[0]?.textContent).toBe("600");
    expect(cells[1]?.textContent).toBe("300");
    // Tjänst, mål, undervisning, uppdrag, saldo
    expect(cells.slice(2, 7).map((cell) => cell.textContent)).toEqual(["80", "865", "900", "—", "-35"]);
  });

  it("names the groups behind a cell in its tooltip", () => {
    renderMatrix();
    const anna = screen.getByText("Anna Ek").closest("tr")!;
    const ma = within(anna).getAllByRole("cell")[0]!;
    expect(ma).toHaveAttribute(
      "title",
      "cellLabel(Anna Ek|Matematik|600) · cellGroups(7A, 7B)",
    );
    // Co-teaching counts: Anna is co-teacher on 7A NO.
    expect(within(anna).getAllByRole("cell")[1]).toHaveAttribute(
      "title",
      "cellLabel(Anna Ek|Naturorientering|300) · cellGroups(7A)",
    );
  });

  it("writes the percent view with the reader's decimal mark: a point on an English page", () => {
    reader.locale = "en";
    try {
      renderMatrix({ unit: "percent" });
      const anna = screen.getByRole("row", { name: /Anna Ek/ });
      expect(within(anna).getAllByRole("cell")[0]?.textContent).toBe("53.3 %");
    } finally {
      reader.locale = "sv";
    }
  });

  it("switches the cells to percent of employment, and leaves a teacher without a post empty", () => {
    renderMatrix({ unit: "percent" });
    const anna = screen.getByText("Anna Ek").closest("tr")!;
    expect(within(anna).getAllByRole("cell")[0]?.textContent).toBe("53,3 %");
    const cilla = screen.getByText("Cilla Öst").closest("tr")!;
    expect(within(cilla).getAllByRole("cell")[0]?.textContent).toBe("—");
    expect(within(cilla).getAllByRole("cell")[2]?.textContent).toBe("noPost");
  });

  it("switches the teaching column to the peak week, header and figure alike", () => {
    renderMatrix({ week: "peak" });
    expect(screen.getByRole("columnheader", { name: "teachingPeakHeader" })).toBeInTheDocument();
    const anna = screen.getByText("Anna Ek").closest("tr")!;
    expect(within(anna).getAllByRole("cell")[4]?.textContent).toBe("960");
    // The bar follows the week too: 960 of 865 is over.
    expect(within(anna).getByText("barLabel(111)")).toBeInTheDocument();
  });

  it("labels every bar, including the one with no target", () => {
    renderMatrix();
    expect(screen.getByText("barLabel(111,1)")).toBeInTheDocument();
    expect(screen.getByText("barLabel(104)")).toBeInTheDocument();
    expect(screen.getByText("barNoTarget")).toBeInTheDocument();
  });

  it("shows the uppdrag minutes beside the teaching, and says how many of them count", () => {
    renderMatrix({
      report: {
        ...report,
        teachers: [
          teacher({
            dutyMinutesPerWeek: 150,
            countedDutyMinutesPerWeek: 60,
            countedMinutesPerWeek: 960,
            balanceMinutesPerWeek: -95,
            dutyCount: 2,
          }),
        ],
      },
    });
    expect(screen.getByRole("columnheader", { name: "dutyHeader" })).toBeInTheDocument();
    const anna = screen.getByText("Anna Ek").closest("tr")!;
    const duty = within(anna).getAllByRole("cell")[5]!;
    expect(duty.textContent).toBe("150 (dutyCellCounted(60))");
    expect(duty).toHaveAttribute("title", "dutyCellCounted(60)");
    // The saldo reads the counted minutes (900 + 60) against 865.
    expect(within(anna).getAllByRole("cell")[6]?.textContent).toBe("-95");
  });

  it("shows the uppdrag's own toppvecka in the peak week, header and figure, so a dated uppdrag is not averaged away", () => {
    renderMatrix({
      week: "peak",
      report: {
        ...report,
        teachers: [
          teacher({
            // Mentor from January (90) and a counted resurstid until jul (60).
            dutyMinutesPerWeek: 70,
            countedDutyMinutesPerWeek: 29,
            dutyPeakMinutesPerWeek: 90,
            countedDutyPeakMinutesPerWeek: 60,
            countedMinutesPerWeek: 929,
            balanceMinutesPerWeek: -64,
            dutyCount: 2,
          }),
        ],
      },
    });
    expect(screen.getByRole("columnheader", { name: "dutyPeakHeader" })).toBeInTheDocument();
    const anna = screen.getByText("Anna Ek").closest("tr")!;
    const duty = within(anna).getAllByRole("cell")[5]!;
    expect(duty.textContent).toBe("90 (dutyCellCounted(60))");
    expect(duty).toHaveAttribute("title", "dutyCellCounted(60)");
    // The bar: 960 teaching + 60 counted uppdrag against 865.
    expect(within(anna).getByText("barLabel(117,9)")).toBeInTheDocument();
  });

  it("marks a post that changes during the year with its periods, and names each stretch's status for a screen reader", () => {
    const stretch = (from: string, to: string, kind: "BASE" | "PERIOD", status: TeacherLoad["status"]) => ({
      from,
      to,
      kind,
      effectiveFrom: from,
      effectiveTo: to,
      employmentPercent: kind === "BASE" ? 100 : 80,
      reductionPercent: 0,
      ownTargetMinutesPerWeek: null,
      targetMinutesPerWeek: kind === "BASE" ? 1080 : 865,
      teachingWeeks: 10,
      countedMinutesPerWeek: 1000,
      balanceMinutesPerWeek: kind === "BASE" ? 80 : -135,
      percentOfTarget: null,
      status,
    });
    renderMatrix({
      report: {
        ...report,
        teachers: [
          teacher({
            status: "OVER",
            periods: [stretch("2026-08-17", "2026-10-31", "BASE", "OK"), stretch("2026-11-01", "2027-06-11", "PERIOD", "OVER")],
          }),
          teacher({ userId: "t-bo" }),
        ],
      },
    });
    const anna = screen.getByText("Anna Ek").closest("tr")!;
    expect(within(anna).getByText("periodsBadge(1)")).toBeInTheDocument();
    expect(
      within(anna).getByText("periodStatusLine(2026-08-17|2026-10-31|statusOK); periodStatusLine(2026-11-01|2027-06-11|statusOVER)", {
        exact: false,
      }),
    ).toBeInTheDocument();
    // A post without periods carries no mark.
    const bo = screen.getByText("Bo Alm").closest("tr")!;
    expect(within(bo).queryByText(/periodsBadge/)).toBeNull();
    // Tjänst %: 100 in the autumn, 80 from November, each step in the cell itself.
    expect(within(anna).getByText("100 → 80")).toBeInTheDocument();
    expect(within(anna).getByText("periodPercentSteps(100 % → 80 %)")).toBeInTheDocument();
    expect(within(bo).getByText("80")).toBeInTheDocument();
    // The mark is a Badge, which is a div: no paragraph may hold it (g447 L-2). jsdom keeps what React made, so it is seen here; React's own warning is not an error.
    expect(document.querySelector("p div")).toBeNull();
  });

  it("gives a stretch with no taught week no status, and a period over the whole year its own grad", () => {
    const stretch = (overrides: Partial<NonNullable<TeacherLoad["periods"]>[number]>) => ({
      from: "2026-08-17",
      to: "2026-12-20",
      kind: "BASE" as const,
      effectiveFrom: "2026-08-17",
      effectiveTo: "2026-12-20",
      employmentPercent: 100,
      reductionPercent: 0,
      ownTargetMinutesPerWeek: null,
      targetMinutesPerWeek: 1080,
      teachingWeeks: 18,
      countedMinutesPerWeek: 1000,
      balanceMinutesPerWeek: 80,
      percentOfTarget: null,
      status: "OK" as const,
      ...overrides,
    });
    renderMatrix({
      report: {
        ...report,
        teachers: [
          teacher({
            periods: [
              stretch({}),
              // Jullov: whole weeks, none taught; its 0 minutes are no "under mål".
              stretch({ from: "2026-12-21", to: "2027-01-10", kind: "PERIOD", effectiveFrom: "2026-12-21", teachingWeeks: 0, countedMinutesPerWeek: 0, status: "UNDER" }),
              // A period that holds no Monday at all.
              stretch({ from: "2027-01-12", to: "2027-01-15", kind: "PERIOD", effectiveFrom: null, effectiveTo: null, teachingWeeks: 0, status: "UNDER" }),
            ],
          }),
          // A period over the whole year: the grad is the period's, not the base row's 80.
          teacher({
            userId: "t-bo",
            periods: [stretch({ to: "2027-06-11", kind: "PERIOD", employmentPercent: 60, effectiveTo: "2027-06-11" })],
          }),
        ],
      },
    });
    const anna = screen.getByText("Anna Ek").closest("tr")!;
    const summary = within(anna).getByText(/periodStatusLine\(2026-12-21/).textContent!;
    expect(summary).toContain("periodStatusLine(2026-12-21|2027-01-10|periodNoTeachingWeek)");
    expect(summary).toContain("periodStatusLine(2027-01-12|2027-01-15|periodNoWeek)");
    expect(summary).not.toContain("statusUNDER");
    const bo = screen.getByText("Bo Alm").closest("tr")!;
    expect(within(bo).getByText("60")).toBeInTheDocument();
    expect(within(bo).queryByText("80")).toBeNull();
  });

  it("opens the teacher on the row's name", async () => {
    const user = userEvent.setup();
    const { onOpenTeacher } = renderMatrix();
    await user.click(screen.getByRole("button", { name: "openDrawer(Bo Alm)" }));
    expect(onOpenTeacher).toHaveBeenCalledWith("t-bo");
  });
});
