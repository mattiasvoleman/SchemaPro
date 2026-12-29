import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { checkLocalTimplan, stageGradesFor, type GradeSpan, type TimplanCheck, type TimplanVerdict } from "@/lib/timplan-coverage";
import {
  cellKey,
  entriesFromDraft,
  gridColumns,
  toCoverageVersion,
  verdictHighlight,
  type DraftCells,
} from "@/lib/timplan-view";
import type { Subject } from "@/lib/types";
import { B1, LAW_2028, NATIONAL } from "@/lib/__fixtures__/timplan-statute";
import { TimplanGrid } from "./timplan-grid";

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join("|")})` : key,
}));

const subject = (id: string, name: string, nationalCode: string | null, counts = true): Subject => ({
  id,
  name,
  code: nationalCode,
  color: null,
  requiredRoomTypeId: null,
  nationalCode,
  countsTowardTimplan: counts,
});

const SUBJECTS = [
  subject("s-bl", "Bild", "BL"),
  subject("s-bi", "Biologi", "BI"),
  subject("s-ke", "Kemi", "KE"),
  subject("s-ma", "Matematik", "MA"),
  subject("s-mt", "Mentorstid", null, false),
  subject("s-prog", "Programmering", null),
];

/** See lib/timplan-view.test.ts for what each row reaches at 35.6 weeks. */
const CELLS: Record<string, number> = {
  [cellKey("s-ma", 1)]: 236,
  [cellKey("s-ma", 2)]: 236,
  [cellKey("s-ma", 3)]: 235,
  [cellKey("s-bl", 1)]: 30,
  [cellKey("s-bl", 2)]: 30,
  [cellKey("s-bl", 3)]: 30,
  [cellKey("s-bl", 4)]: 50,
  [cellKey("s-bl", 5)]: 50,
  [cellKey("s-bl", 6)]: 50,
  [cellKey("s-bi", 4)]: 120,
  [cellKey("s-bi", 5)]: 120,
  [cellKey("s-bi", 6)]: 120,
  [cellKey("s-ke", 4)]: 20,
  [cellKey("s-mt", 7)]: 40,
  [cellKey("s-prog", 8)]: 40,
};

const parentOf = new Map(NATIONAL.subjects.map((entry) => [entry.code, entry.parentCode]));

function checkOf(draft: DraftCells, weeksTenths = 356) {
  return checkLocalTimplan({
    planningWeeksTenths: weeksTenths,
    version: toCoverageVersion(B1),
    nationalSubjects: NATIONAL.subjects,
    subjects: SUBJECTS,
    entries: entriesFromDraft(draft, new Map()).entries,
  });
}

/** The grid with its draft held in state, as the page holds it. */
function Harness({
  readOnly = false,
  highlightCode,
  highlightChild,
  notes = new Map(),
}: {
  readOnly?: boolean;
  highlightCode?: string;
  highlightChild?: string;
  notes?: Map<string, string | null>;
}) {
  const [draft, setDraft] = useState<DraftCells>(
    new Map(Object.entries(CELLS).map(([key, minutes]) => [key, String(minutes)])),
  );
  const check = checkOf(draft);
  const verdict = highlightCode
    ? check.verdicts.find(
        (v) => v.code === highlightCode && (highlightChild === undefined || v.childCode === highlightChild),
      )
    : undefined;
  return (
    <TimplanGrid
      subjects={SUBJECTS}
      parentOf={parentOf}
      columns={gridColumns(check.stageGrades)}
      stageGrades={check.stageGrades}
      draft={draft}
      notes={notes}
      check={check}
      weeksTenths={356}
      readOnly={readOnly}
      highlight={verdict ? verdictHighlight(verdict, SUBJECTS, check.stageGrades) : null}
      onCellChange={(key, text) => setDraft((old) => new Map(old).set(key, text))}
    />
  );
}

const row = (subjectId: string) =>
  document.querySelector<HTMLTableRowElement>(`tr[data-subject-id="${subjectId}"]`)!;
const stageCell = (subjectId: string, stage: string) =>
  row(subjectId).querySelector<HTMLTableCellElement>(`td[data-stage="${stage}"]`)!;
const input = (subjectId: string, grade: number) =>
  within(row(subjectId)).getAllByRole("textbox")[grade]! as HTMLInputElement;

describe("TimplanGrid", () => {
  it("has a column per årskurs F–9 with a sum after each stadium", () => {
    render(<Harness />);
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers).toEqual([
      "subjectColumn",
      "gradeColumn(0)", "gradeColumn(1)", "gradeColumn(2)", "gradeColumn(3)", "stageSumColumn(stagesShort.LAG)",
      "gradeColumn(4)", "gradeColumn(5)", "gradeColumn(6)", "stageSumColumn(stagesShort.MELLAN)",
      "gradeColumn(7)", "gradeColumn(8)", "gradeColumn(9)", "stageSumColumn(stagesShort.HOG)",
    ]);
  });

  it("sums a stadium as minutes × 35,6 weeks / 60 beside the national hours", () => {
    render(<Harness />);
    const ma = stageCell("s-ma", "LAG");
    // 236 + 236 + 235 = 707 min/vecka → 419,49 h, half an hour under 420 —
    // shown rounded DOWN, as the check shows a short figure, so 419,4 and the
    // 0,6 h deficit make the 420 a reader sees.
    expect(ma).toHaveTextContent("419,4");
    expect(ma).not.toHaveTextContent("419,5");
    expect(ma).toHaveTextContent("stageCellNational(419,4|420)");
    expect(stageCell("s-bl", "MELLAN")).toHaveTextContent("89");
  });

  it("colours each sum by its national cell's verdict, and says the tone in words too", () => {
    render(<Harness />);
    // Protected subject reduced → red.
    expect(stageCell("s-ma", "LAG")).toHaveAttribute("data-tone", "under");
    expect(stageCell("s-ma", "LAG")).toHaveTextContent("tones.under");
    // 11 % under bild's 60 h, inside the 20 % cap → amber.
    expect(stageCell("s-bl", "LAG")).toHaveAttribute("data-tone", "below");
    // 89 of 80 h → green.
    expect(stageCell("s-bl", "MELLAN")).toHaveAttribute("data-tone", "met");
    // Kemi under its 60 h minimum within NO → red, while Biologi, whose own
    // minimum is met, stays green although it shares the NO cell.
    expect(stageCell("s-ke", "MELLAN")).toHaveAttribute("data-tone", "under");
    expect(stageCell("s-ke", "MELLAN")).toHaveTextContent("stageCellChild(60)");
    expect(stageCell("s-bi", "MELLAN")).toHaveAttribute("data-tone", "met");
    // A subject without a code is skolans val: no colour, a badge instead.
    expect(stageCell("s-prog", "HOG")).toHaveAttribute("data-tone", "none");
    expect(within(row("s-prog")).getByText("skolansValBadge")).toBeInTheDocument();
  });

  it("repaints a sum and its colour as the admin types", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const cell = input("s-ma", 3);
    await user.clear(cell);
    await user.type(cell, "236");
    // 236 × 3 = 708 min/vecka → 420,1 h: the protected cell is met.
    expect(stageCell("s-ma", "LAG")).toHaveTextContent("420,1");
    expect(stageCell("s-ma", "LAG")).toHaveAttribute("data-tone", "met");
  });

  it("keeps the subjects that are not undervisningstid apart, editable but never summed", () => {
    render(<Harness />);
    expect(screen.getByText("notCountedHeading")).toBeInTheDocument();
    const mentorstid = row("s-mt");
    expect(mentorstid.querySelectorAll("td[data-tone]")).toHaveLength(0);
    expect(input("s-mt", 7)).toHaveValue("40");
    // The column sum for åk 7 leaves Mentorstid's 40 out; åk 8 holds
    // Programmering's 40, which counts. Cells after the row header: F 1 2 3
    // Σlåg 4 5 6 Σmellan 7 8 → åk 7 is the tenth, åk 8 the eleventh.
    const sums = document.querySelector("tfoot tr")!.querySelectorAll("td");
    expect(sums[9]).toHaveTextContent(/^0$/);
    expect(sums[10]).toHaveTextContent(/^40$/);
  });

  it("marks a cell that is not 0–1200 whole minutes", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const cell = input("s-bl", 7);
    await user.type(cell, "1300");
    expect(cell).toHaveAttribute("aria-invalid", "true");
  });

  it("is read-only when the plan is decided: no keystroke changes a cell", async () => {
    const user = userEvent.setup();
    render(<Harness readOnly />);
    const cell = input("s-ma", 1);
    expect(cell).toHaveAttribute("readonly");
    expect(cell).toHaveAttribute("aria-readonly", "true");
    await user.type(cell, "9");
    expect(cell).toHaveValue("236");
  });

  // SC 1.4.11, as for every other field (DESIGN.md, The Field Edge Rule): an
  // empty cell is found by its edge, and the hairline border-input measured
  // 1.27:1 on white. A decided plan's cells are figures, not fields.
  it("draws an editable cell's edge in the 3:1 field token, and none when read-only", () => {
    const { unmount } = render(<Harness />);
    expect(input("s-bi", 1)).toHaveClass("border-input-strong");
    expect(input("s-bi", 1)).not.toHaveClass("border-input");
    unmount();
    render(<Harness readOnly />);
    expect(input("s-bi", 1)).toHaveClass("border-transparent");
    expect(input("s-bi", 1)).not.toHaveClass("border-input-strong");
  });

  // Läsbehörighet: the page passes readOnly for a reader, so the cells are
  // read by pointer and keyboard alike, and a note stays on its hover.
  it("keeps a read-only cell's note on its hover and takes no mark", () => {
    render(<Harness readOnly notes={new Map([[cellKey("s-prog", 8), "Skolans val"]])} />);
    expect(input("s-prog", 8)).toHaveAttribute("readonly");
    expect(input("s-prog", 8)).toHaveAttribute("title", "cellNote(Skolans val)");
    expect(input("s-prog", 8)).not.toHaveAttribute("data-writes-inert");
  });

  // A11y-2: the table scrolls in a frame of its own, which is named, and which is positioned: without `relative` the texts for a screen reader in the cells stood outside it and the page
  // scrolled sideways on a phone (e2e/phone-width.smoke.spec.ts measures that). The keyboard reaches the frame while it scrolls, also where no cell takes the focus, and only then. jsdom
  // lays nothing out, so the widths are set by hand.
  it.each([
    [1262, 1262, false],
    [900, 360, true],
  ])("scrolls in a named frame of its own: %i px of table in %i is a tab stop %s", (content, box, stop) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(content);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(box);
    try {
      render(<Harness readOnly />);
      const frame = screen.getByRole("region", { name: "gridRegion" });
      expect(frame.getAttribute("tabindex")).toBe(stop ? "0" : null);
      expect(frame).toHaveClass("relative", "overflow-auto", "rounded-lg", "border", "bg-card");
      expect(within(frame).getByRole("table")).toBeInTheDocument();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("lights the cells and the sum a selected verdict is about, and nothing else", () => {
    render(<Harness highlightCode="TIMPLAN_GROUP_MINIMUM_UNMET" highlightChild="KE" />);
    expect(input("s-ke", 4)).toHaveAttribute("data-highlighted", "true");
    expect(input("s-ke", 7)).not.toHaveAttribute("data-highlighted");
    expect(stageCell("s-ke", "MELLAN")).toHaveAttribute("data-highlighted", "true");
    expect(input("s-bi", 4)).not.toHaveAttribute("data-highlighted");
  });

  it("lights the group's rows for a child the plan has no subject for (fysik)", () => {
    render(<Harness highlightCode="TIMPLAN_GROUP_MINIMUM_UNMET" highlightChild="FY" />);
    expect(input("s-bi", 4)).toHaveAttribute("data-highlighted", "true");
    expect(input("s-ke", 4)).toHaveAttribute("data-highlighted", "true");
    expect(input("s-ma", 4)).not.toHaveAttribute("data-highlighted");
  });

  it("lights the footer for a verdict about the whole plan", () => {
    render(<Harness highlightCode="TIMPLAN_TOTAL_BELOW_GUARANTEE" />);
    expect(document.querySelector("tfoot")).toHaveAttribute("data-highlighted", "true");
    expect(document.querySelectorAll("input[data-highlighted]")).toHaveLength(0);
  });

  it("states the total against the guarantee and the skolans val pool", () => {
    render(<Harness />);
    const footer = document.querySelector("tfoot")!;
    expect(within(footer).getByText(/footerTotalValue\(.*\|6890\)/)).toBeInTheDocument();
    expect(within(footer).getByText(/footerSkolansValValue\(.*\|600\|/)).toBeInTheDocument();
  });

  it("shows a stored note on its cell", () => {
    render(<Harness notes={new Map([[cellKey("s-prog", 8), "Skolans val"]])} />);
    expect(input("s-prog", 8)).toHaveAttribute("title", "cellNote(Skolans val)");
  });

  it("sums a column of alternatives once, at the longest: three språkval languages are not three times the time", () => {
    const languages = [subject("s-es", "Spanska", "M2"), subject("s-de", "Tyska", "M2"), subject("s-fr", "Franska", "M2")];
    const subjects = [...SUBJECTS, ...languages];
    const draft: DraftCells = new Map([
      [cellKey("s-ma", 7), "120"],
      [cellKey("s-es", 7), "60"],
      [cellKey("s-de", 7), "60"],
      [cellKey("s-fr", 7), "45"],
    ]);
    const check = checkLocalTimplan({
      planningWeeksTenths: 356,
      version: toCoverageVersion(B1),
      nationalSubjects: NATIONAL.subjects,
      subjects,
      entries: entriesFromDraft(draft, new Map()).entries,
    });
    render(
      <TimplanGrid
        subjects={subjects}
        parentOf={parentOf}
        columns={gridColumns(check.stageGrades)}
        stageGrades={check.stageGrades}
        draft={draft}
        notes={new Map()}
        check={check}
        weeksTenths={356}
        readOnly={false}
        highlight={null}
        onCellChange={() => {}}
      />,
    );
    const footer = document.querySelector("tfoot tr")!;
    const cells = footer.querySelectorAll("td");
    // F, 1, 2, 3, LAG, 4, 5, 6, MELLAN, then åk 7: 120 + the longest language (60), not 285.
    expect(cells[9]).toHaveTextContent("180");
    // 180 min × 35,6 weeks / 60 = 106,8 h, which is also the check's figure.
    expect(cells[12]).toHaveTextContent("106,8");
    expect(check.cells.find((c) => c.subjectCode === "M2" && c.stage === "HOG")!.plannedHours).toBe(35.6);
    expect(footer).toHaveTextContent("footerColumnSumAlternatives");
  });

  it("calls an uncoded subject skolans val only where the bilaga prints a pool", () => {
    render(<Harness />);
    expect(row("s-prog")).toHaveTextContent("skolansValBadge");
  });
});

describe("TimplanGrid: an empty plan", () => {
  /** The grid over `subjects` and an empty draft, as a school's first plan opens. */
  function renderEmpty(subjects: Subject[]) {
    const check = checkLocalTimplan({
      planningWeeksTenths: 356,
      version: toCoverageVersion(B1),
      nationalSubjects: NATIONAL.subjects,
      subjects,
      entries: [],
    });
    render(
      <TimplanGrid
        subjects={subjects}
        parentOf={parentOf}
        columns={gridColumns(check.stageGrades)}
        stageGrades={check.stageGrades}
        draft={new Map()}
        notes={new Map()}
        check={check}
        weeksTenths={356}
        readOnly={false}
        highlight={null}
        onCellChange={() => {}}
      />,
    );
  }

  it("calls an uncoded subject with no minutes 'no national code', not skolans val", () => {
    // Seen in production: every one of 23 uncoded subjects badged "skolans
    // val" in a plan with no minutes at all — none of that time is pool time.
    renderEmpty([subject("s-ma", "Matematik", null), subject("s-bl", "Bild", "BL")]);
    expect(row("s-ma")).toHaveTextContent("uncodedBadge");
    expect(row("s-ma")).not.toHaveTextContent("skolansValBadge");
    expect(within(row("s-ma")).getByText("uncodedBadge")).toHaveAttribute("title", "uncodedBadgeHint");
  });

  it("says a 2028 lydelse without a published distribution has no subjects to take from, not that 0 h are placed", () => {
    // The 7 424 h row is seeded without entries: every coded minute sits in
    // an extra cell, and "· 0 h lagda" read as if the plan placed nothing.
    const subjects = [subject("s-ma", "Matematik", "MA")];
    const check = checkLocalTimplan({
      planningWeeksTenths: 356,
      version: toCoverageVersion({ ...B1, code: "SFS2025:729", totalHours: 7424, skolansValHours: null, entries: [] }),
      nationalSubjects: NATIONAL.subjects,
      subjects,
      entries: [{ subjectId: "s-ma", gradeLevel: 1, minutesPerWeek: 120 }],
    });
    expect(check.distributionPublished).toBe(false);
    render(
      <TimplanGrid
        subjects={subjects}
        parentOf={parentOf}
        columns={gridColumns(check.stageGrades)}
        stageGrades={check.stageGrades}
        draft={new Map([["s-ma:1", "120"]])}
        notes={new Map()}
        check={check}
        weeksTenths={356}
        readOnly={false}
        highlight={null}
        onCellChange={() => {}}
      />,
    );
    const footer = document.querySelector("tfoot")!;
    expect(within(footer).getByText("footerSkolansValUnpublished")).toBeInTheDocument();
    expect(footer).not.toHaveTextContent("footerSkolansValNone");
    expect(within(footer).getByText(/footerTotalValue\(.*\|7424\)/)).toBeInTheDocument();
  });

  it("says nothing is planned yet instead of a pool figure that reads as a fault", () => {
    // Was "Skolans val 6890 av 600 h tagna", red: true arithmetic for a plan
    // with no minutes, and it looked like an error.
    renderEmpty([subject("s-ma", "Matematik", "MA")]);
    const footer = document.querySelector("tfoot")!;
    expect(within(footer).getByText("footerSkolansValEmpty")).toBeInTheDocument();
    expect(footer).not.toHaveTextContent("footerSkolansValValue");
    // Neutral, not the red of an overspent pool; the total row stays red.
    expect(within(footer).getByText("footerSkolansValEmpty")).toHaveAttribute("data-tone", "none");
  });
});

describe("TimplanGrid: a plan with an årskurs span", () => {
  /** The grid as the page draws it for a plan with `span`: columns and sums from the same check. */
  function renderSpan(span: GradeSpan, cells: Record<string, number>, version = B1) {
    const draft: DraftCells = new Map(Object.entries(cells).map(([key, minutes]) => [key, String(minutes)]));
    const check = checkLocalTimplan({
      planningWeeksTenths: 356,
      version: toCoverageVersion(version),
      nationalSubjects: NATIONAL.subjects,
      subjects: SUBJECTS,
      entries: entriesFromDraft(draft, new Map()).entries,
      gradeSpan: span,
    });
    render(
      <TimplanGrid
        subjects={SUBJECTS}
        parentOf={parentOf}
        columns={gridColumns(check.stageGrades, [], check.gradeSpan ?? null)}
        stageGrades={check.stageGrades}
        draft={draft}
        notes={new Map()}
        check={check}
        weeksTenths={356}
        readOnly={false}
        highlight={null}
        onCellChange={() => {}}
      />,
    );
    return check;
  }
  const headers = () => screen.getAllByRole("columnheader").map((cell) => cell.textContent);

  it("draws the årskurser outside a 4–9 span grey, as förskoleklassen is, and gives the lågstadium no sum", () => {
    renderSpan({ gradeFrom: 4, gradeTo: 9 }, {});
    expect(headers()).toEqual([
      "subjectColumn",
      "gradeColumn(0)", "gradeColumn(1)", "gradeColumn(2)", "gradeColumn(3)",
      "gradeColumn(4)", "gradeColumn(5)", "gradeColumn(6)", "stageSumColumn(stagesShort.MELLAN)",
      "gradeColumn(7)", "gradeColumn(8)", "gradeColumn(9)", "stageSumColumn(stagesShort.HOG)",
    ]);
    const header = (grade: number) => screen.getByText(`gradeColumn(${grade})`).closest("th")!;
    for (const grade of [0, 1, 2, 3]) {
      expect(header(grade)).toHaveClass("bg-muted/40");
      expect(header(grade)).toHaveAttribute("title", "outsideStagesHint");
    }
    for (const grade of [4, 9]) expect(header(grade)).not.toHaveClass("bg-muted/40");
    expect(document.querySelectorAll('td[data-stage="LAG"]')).toHaveLength(0);
  });

  it("keeps the grey cells editable and stores their minutes, counting them in no stage sum", () => {
    renderSpan({ gradeFrom: 4, gradeTo: 9 }, { [cellKey("s-ma", 2)]: 236, [cellKey("s-ma", 4)]: 60 });
    expect(input("s-ma", 2)).not.toHaveAttribute("readonly");
    expect(input("s-ma", 2)).toHaveValue("236");
    // 60 min × 35,6 weeks / 60 = 35,6 h in mellanstadiet; the 236 in åk 2 is in no sum.
    expect(stageCell("s-ma", "MELLAN")).toHaveTextContent("35,6");
    expect(stageCell("s-ma", "HOG")).toHaveTextContent(/^0stageCellNational\(0\|/);
    // The column sum still reads what the column holds.
    const columnSums = document.querySelector("tfoot tr")!.querySelectorAll("td");
    expect(columnSums[2]).toHaveTextContent("236");
  });

  it("says a part-held stadium is a share, in its header and in the cell's national figure", () => {
    const check = renderSpan(
      { gradeFrom: 0, gradeTo: 5 },
      { [cellKey("s-bl", 4)]: 50, [cellKey("s-bl", 5)]: 50, [cellKey("s-bl", 6)]: 50 },
    );
    expect(headers()).toContain("stageSumColumn(stagesShort.MELLAN)stageShareColumn(2|3)");
    // Åk 6 is outside the span: the two held årskurser add to 59,3 h, the third is in no sum.
    expect(stageCell("s-bl", "MELLAN")).toHaveTextContent("59,3");
    const cell = check.cells.find((c) => c.subjectCode === "BL" && c.stage === "MELLAN")!;
    expect(cell.share).toEqual({ held: 2, of: 3 });
    expect(stageCell("s-bl", "MELLAN")).toHaveTextContent(/stageCellShare\(59,3\|53,3\)/);
    // The stadium held whole states no share.
    expect(stageCell("s-bl", "LAG")).toHaveTextContent("stageCellNational");
    expect(headers()).not.toContain("stageSumColumn(stagesShort.LAG)stageShareColumn(3|3)");
  });

  it("tones a share short of its figure amber, never red", () => {
    renderSpan({ gradeFrom: 0, gradeTo: 5 }, { [cellKey("s-ma", 4)]: 100, [cellKey("s-ma", 5)]: 100 });
    expect(stageCell("s-ma", "MELLAN")).toHaveAttribute("data-tone", "below");
  });

  it("calls the guarantee and the pool of a part of the form estimates", () => {
    renderSpan({ gradeFrom: 4, gradeTo: 9 }, { [cellKey("s-ma", 4)]: 100 });
    const footer = document.querySelector("tfoot")!;
    expect(within(footer).getByText(/footerTotalValueEstimated\(.*\|4988\)/)).toBeInTheDocument();
    expect(footer).not.toHaveTextContent(/footerTotalValue\(/);
    expect(within(footer).getByText(/footerSkolansValEstimated\(.*\|434,4\|/)).toBeInTheDocument();
  });

  it("states the figures plainly when the span holds every årskurs of the form: no estimate", () => {
    renderSpan({ gradeFrom: 0, gradeTo: 9 }, { [cellKey("s-ma", 4)]: 100 });
    const footer = document.querySelector("tfoot")!;
    expect(within(footer).getByText(/footerTotalValue\(.*\|6890\)/)).toBeInTheDocument();
    expect(within(footer).getByText(/footerSkolansValValue\(.*\|600\|/)).toBeInTheDocument();
  });

  it("says the guarantee belongs to the whole form, and compares nothing, for a lydelse with no cells", () => {
    renderSpan({ gradeFrom: 5, gradeTo: 10 }, { [cellKey("s-ma", 6)]: 100 }, LAW_2028);
    const footer = document.querySelector("tfoot")!;
    const total = within(footer).getByText(/footerTotalNotJudged\(.*\|7424\)/);
    expect(total).toHaveAttribute("data-tone", "none");
    expect(footer).not.toHaveTextContent("footerTotalValue");
  });
});

describe("TimplanGrid: a total and a pool that only the stadier held in part breach", () => {
  const draft: DraftCells = new Map(Object.entries(CELLS).map(([key, minutes]) => [key, String(minutes)]));

  /** The footer's two toned lines (Totalt, Skolans val) of a check whose two plan-wide verdicts have `severity`. */
  function footerTones(severity: "warning" | "notice") {
    const verdicts: TimplanVerdict[] = [
      { code: "TIMPLAN_TOTAL_BELOW_GUARANTEE", severity, params: { plannedHours: 3007, guaranteedHours: 3471.4, deficitHours: 464.4 } },
      { code: "TIMPLAN_SKOLANS_VAL_OVERSPENT", severity, params: { takenHours: 620, availableHours: 302.3, overspentHours: 317.7 } },
    ];
    const check: TimplanCheck = { ...checkOf(draft), verdicts };
    render(
      <TimplanGrid
        subjects={SUBJECTS}
        parentOf={parentOf}
        columns={gridColumns(check.stageGrades)}
        stageGrades={check.stageGrades}
        draft={draft}
        notes={new Map()}
        check={check}
        weeksTenths={356}
        readOnly={false}
        highlight={null}
        onCellChange={() => {}}
      />,
    );
    return [...document.querySelectorAll("tfoot td[data-tone]")].map((cell) => cell.getAttribute("data-tone"));
  }

  it("paints them red as a warning and yellow as a notice, an estimate never red", () => {
    expect(footerTones("warning")).toEqual(["under", "under"]);
    cleanup();
    expect(footerTones("notice")).toEqual(["below", "below"]);
  });
});
