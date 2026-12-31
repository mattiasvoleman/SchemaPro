import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HandoverEarlierRun, HandoverPreviewView, HandoverRunData } from "@/lib/teacher-handover-types";
import en from "@/messages/en.json";

/*
 * The table of codes comes after the page (lib/problem-code-loader.ts), and a run's read is a 200 that nothing holds back for it: a sentence said before the table came is
 * the gateway's own, Swedish on an English page. Whatever says one of them while it draws has to draw again when the table comes (useProblemCodes). vitest.setup.ts has the
 * table before the first test, so each test here starts from modules that have not asked for it, and holds it back.
 */

let release = () => {};

beforeEach(() => {
  vi.resetModules();
});

afterEach(async () => {
  cleanup();
  release();
  await vi.dynamicImportSettled();
  vi.doUnmock("@/lib/problem-codes");
});

/** The components and their provider out of one fresh registry, the table held until `release`. One import at a time: two at once can be served the real module. */
async function latePage() {
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.doMock("@/lib/problem-codes", async () => {
    await held;
    return vi.importActual("@/lib/problem-codes");
  });
  const { NextIntlClientProvider } = await import("next-intl");
  const { HandoverRunPanel, HandoverEarlierList } = await import("./handover-run");
  const { HandoverPreview } = await import("./handover-preview");
  const show = (node: React.ReactElement) =>
    render(
      <NextIntlClientProvider locale="en" messages={en as never} timeZone="Europe/Stockholm">
        {node}
      </NextIntlClientProvider>,
    ).container;
  return { HandoverRunPanel, HandoverEarlierList, HandoverPreview, show };
}

const refused = { code: "TEACHER_HANDOVER_TAKEN_OVER_LATER", params: { posts: "7A Matematik" }, message: "Serverns svenska mening." };
const inEnglish = en.common.codes.TEACHER_HANDOVER_TAKEN_OVER_LATER.replace("{posts}", "7A Matematik");

const run = (over: Partial<HandoverRunData> = {}): HandoverRunData => ({
  id: "r", academicYearId: "y", status: "DONE", undoing: false, fromTeacher: { id: "from", name: "Anna Ek" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2027-01-11", total: 4, done: 4,
  written: { posts: 1, lessons: 1, rows: 5, duties: 0, shifts: 0, classes: 0, exams: 0 }, openCount: 0, leftList: "HANDOVER", leftCount: 0, left: [], errorCode: null, error: null, errorParams: null,
  createdAt: "2026-12-28T12:00:00.000Z", finishedAt: "2026-12-28T12:01:00.000Z", undoneAt: null, versionId: null, canContinue: false, canUndo: false, undoRefused: null, undoUntil: null, calendarBehind: false, awaitsPublication: false, mode: "DIRECT", publishedSince: null,
  classesToLeave: [], staying: { duties: 0, shifts: 0, classes: 0, exams: 0 }, ...over,
});

const nothing = () => {};

describe("Överlämningens meningar när kodtabellen kommer efter sidan", () => {
  it("says why the latest run is not put back in the page's language once the table has come", async () => {
    const { HandoverRunPanel, show } = await latePage();
    const panel = show(<HandoverRunPanel run={run({ undoRefused: refused })} writable busy={false} onStop={nothing} onContinue={nothing} onUndo={nothing} onAsked={nothing} />);
    expect(panel.textContent).toContain("Serverns svenska mening.");

    release();
    await waitFor(() => expect(panel.textContent).toContain(inEnglish));
    expect(panel.textContent).not.toContain("Serverns svenska mening.");
  });

  // Without a writer there are no terms of Ångra allt on the panel: the error line is the panel's own.
  it("says why a stopped run stopped, likewise", async () => {
    const { HandoverRunPanel, show } = await latePage();
    const panel = show(
      <HandoverRunPanel
        run={run({ status: "FAILED", errorCode: "TEACHER_HANDOVER_INTERRUPTED", error: "The run's own sentence." })}
        writable={false}
        busy={false}
        onStop={nothing}
        onContinue={nothing}
        onUndo={nothing}
        onAsked={nothing}
      />,
    );
    expect(panel.textContent).toContain("The run's own sentence.");

    release();
    await waitFor(() => expect(panel.textContent).toContain(en.common.codes.TEACHER_HANDOVER_INTERRUPTED));
    expect(panel.textContent).not.toContain("The run's own sentence.");
  });

  it("says why an earlier run is not put back, likewise", async () => {
    const { HandoverEarlierList, show } = await latePage();
    const earlier: HandoverEarlierRun = {
      id: "old", status: "DONE", undoing: false, fromTeacher: { id: "c", name: "Cia Ord" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2026-10-05", createdAt: "2026-09-30T08:00:00.000Z",
      canContinue: false, canUndo: false, undoRefused: refused, undoUntil: null,
    };
    const list = show(<HandoverEarlierList runs={[earlier]} more={false} writable busy={false} running={false} onContinue={nothing} onUndo={nothing} onAsked={nothing} />);
    expect(list.textContent).toContain("Serverns svenska mening.");

    release();
    await waitFor(() => expect(list.textContent).toContain(inEnglish));
    expect(list.textContent).not.toContain("Serverns svenska mening.");
  });

  it("words a post's finding in Pröva, likewise", async () => {
    const { HandoverPreview, show } = await latePage();
    const figure = { minutes: 600, target: 900, status: "UNDER" as const };
    const preview: HandoverPreviewView = {
      hash: "h", academicYearId: "y", fromDate: "2027-01-11", today: "2026-12-28", mode: "DIRECT",
      fromTeacher: { id: "from", firstName: "Anna", lastName: "Ek" }, toTeacher: { id: "to", firstName: "Bo", lastName: "Alm" }, canRun: true,
      summary: { posts: 1, lessons: 0, lessonsClashing: 0, lessonsGoing: 0, duties: 0, shifts: 0, classes: 0, exams: 0 },
      notes: [], lessons: [], duties: [], shifts: [], classes: [], exams: [],
      posts: [{ requirementId: "p", groupName: "7A", subjectName: "Matematik", lessonsPerWeek: 3, minutesPerWeek: 180, roles: ["LEAD"], successorRoles: [], placements: 0, selected: true, status: "GOES", findings: [{ code: "DATABASE_BUSY", params: {}, mode: "WARN" }] }],
      calendar: { takenOver: 0, becomesOrdinary: 0, otherSubstitute: 0, passed: 0, passedWithAttendance: 0, manual: 0, leavingSubstitutes: 0, cancelled: 0, clashing: 0, busy: 0, staying: 0, busyRows: [] },
      load: { periodsHidden: false, successor: { before: figure, year: figure, fromDate: figure }, leaving: { before: figure, year: figure, fromDate: figure }, yearFindings: [], fromDateFindings: [] },
    };
    const panel = show(<HandoverPreview preview={preview} checking={false} onPosts={nothing} onLessons={nothing} onDuties={null} onShifts={null} onClasses={null} onExams={null} />);
    expect(panel.textContent).toContain("DATABASE_BUSY");

    release();
    await waitFor(() => expect(panel.textContent).toContain(en.common.codes.DATABASE_BUSY));
    expect(panel.textContent).not.toContain("DATABASE_BUSY");
  });
});
