import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { loadProblemCodes } from "@/lib/problem-code-loader";
import type { HandoverEarlierRun, HandoverPreviewView, HandoverRunData } from "@/lib/teacher-handover-types";
import { HandoverPreview } from "./handover-preview";
import { HandoverEarlierList, HandoverRunPanel } from "./handover-run";

/* What the page says of the gateway's answers, with the real catalogue: a code with no sentence shows here as the code or as the gateway's English. */

vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

const shown = (node: React.ReactElement) =>
  render(
    <NextIntlClientProvider locale="sv" messages={sv as never} timeZone="Europe/Stockholm">
      {node}
    </NextIntlClientProvider>,
  ).container;

const figure = { minutes: 600, target: 900, status: "UNDER" as const };
const preview = (over: Partial<HandoverPreviewView> = {}): HandoverPreviewView => ({
  hash: "h",
  academicYearId: "y",
  fromDate: "2027-01-11",
  today: "2026-12-28",
  mode: "DIRECT",
  fromTeacher: { id: "from", firstName: "Anna", lastName: "Ek" },
  toTeacher: { id: "to", firstName: "Bo", lastName: "Alm" },
  canRun: true,
  summary: { posts: 1, lessons: 0, lessonsClashing: 0, lessonsGoing: 0, duties: 0, shifts: 0, classes: 0, exams: 0 },
  notes: [],
  posts: [],
  lessons: [],
  duties: [],
  shifts: [],
  classes: [],
  exams: [],
  calendar: { takenOver: 0, becomesOrdinary: 0, otherSubstitute: 0, passed: 0, passedWithAttendance: 0, manual: 0, leavingSubstitutes: 0, cancelled: 0, clashing: 0, busy: 0, staying: 0, busyRows: [] },
  load: { periodsHidden: false, successor: { before: figure, year: figure, fromDate: figure }, leaving: { before: figure, year: figure, fromDate: figure }, yearFindings: [], fromDateFindings: [] },
  ...over,
});

const run = (over: Partial<HandoverRunData> = {}): HandoverRunData => ({
  id: "r", academicYearId: "y", status: "DONE", undoing: false, fromTeacher: { id: "from", name: "Anna Ek" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2027-01-11", total: 4, done: 4,
  written: { posts: 1, lessons: 1, rows: 5, duties: 0, shifts: 0, classes: 0, exams: 0 }, openCount: 0, leftList: "HANDOVER", leftCount: 0, left: [], errorCode: null, error: null, errorParams: null,
  createdAt: "2026-12-28T12:00:00.000Z", finishedAt: "2026-12-28T12:01:00.000Z", undoneAt: null, versionId: null, canContinue: false, canUndo: true, undoRefused: null, undoUntil: null, calendarBehind: false, awaitsPublication: false, mode: "DIRECT", publishedSince: null,
  classesToLeave: [], staying: { duties: 0, shifts: 0, classes: 0, exams: 0 }, ...over,
});

const runPanel = (over: Partial<HandoverRunData>, props: { writable?: boolean; busy?: boolean } = {}) =>
  shown(<HandoverRunPanel run={run(over)} writable={props.writable ?? true} busy={props.busy ?? false} onStop={() => {}} onContinue={() => {}} onUndo={() => {}} onAsked={() => {}} />);
const earlierRun = (over: Partial<HandoverEarlierRun> = {}): HandoverEarlierRun => ({
  id: "old", status: "DONE", undoing: false, fromTeacher: { id: "c", name: "Cia Ord" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2026-10-05", createdAt: "2026-09-30T08:00:00.000Z",
  canContinue: false, canUndo: true, undoRefused: null, undoUntil: null, ...over,
});
const earlierList = (runs: HandoverEarlierRun[], props: { writable?: boolean; running?: boolean; more?: boolean; onContinue?: (id: string) => void; onUndo?: (id: string) => void } = {}) =>
  shown(
    <HandoverEarlierList runs={runs} more={props.more ?? false} writable={props.writable ?? true} busy={false} running={props.running ?? false} onContinue={props.onContinue ?? (() => {})} onUndo={props.onUndo ?? (() => {})} onAsked={() => {}} />,
  );
const previewPanel = (over: Partial<HandoverPreviewView>, checking = false) => shown(<HandoverPreview preview={preview(over)} checking={checking} onPosts={() => {}} onLessons={() => {}} onDuties={null} onShifts={null} onClasses={null} onExams={null} />);

beforeAll(() => loadProblemCodes());
afterEach(cleanup);

describe("Överlämningens ord", () => {
  it("says a tjänst's and a behörighet's finding as a sentence, not as its code", () => {
    const found = previewPanel({
      canRun: false,
      load: { ...preview().load, fromDateFindings: [{ code: "STAFF_TEACHER_OVER_TARGET", mode: "REFUSE", params: { role: "TEACHER", minutes: 1200, target: 900, limit: 990, tolerance: 10 }, requirementIds: [] }] },
    });
    expect(found.textContent).toContain("Läraren skulle få 1200 min/v");
    expect(found.textContent).not.toContain("STAFF_");
  });

  it("says why a step was refused for the tjänst, and where it stopped", () => {
    const panel = runPanel({ status: "FAILED", canContinue: true, errorCode: "STAFF_TEACHER_OVER_TARGET_HIDDEN", error: "The run ended on an error.", errorParams: { role: "TEACHER", tolerance: 10, atGroup: "7A", atSubject: "Svenska" } });
    expect(panel.textContent).toContain("skulle få mer än gränsen");
    expect(panel.textContent).toContain("Den stannade vid Svenska i 7A.");
    expect(panel.textContent).not.toContain("The run ended");
  });

  // The row keeps neither the reason of a refused hand edit nor the figures a new code may need, and a code the page has no sentence for yet is the same case.
  it.each(["MASTER_LESSON_REFUSED", "A_CODE_NOBODY_HAS_WORDED", "STAFF_A_CODE_NOBODY_HAS_WORDED"])("says the run's general sentence in Swedish for %s, and where it stopped", (errorCode) => {
    const text = runPanel({ status: "FAILED", canContinue: true, errorCode, error: "The run ended on an error. What was handed over stands.", errorParams: { atGroup: "7A", atSubject: "Svenska" } }).textContent!;
    expect(text).toContain("Körningen stannade på ett fel. Det som hann skrivas står kvar.");
    expect(text).not.toContain("The run ended on an error");
    expect(text).not.toContain(errorCode);
    expect(text).toContain("7A");
  });

  it.each(["TEACHER_HANDOVER_FAILED", "TEACHER_HANDOVER_ABANDONED", "TEACHER_HANDOVER_INTERRUPTED"])("says %s in Swedish", (errorCode) => {
    const panel = runPanel({ status: "FAILED", canContinue: true, errorCode, error: "The run stopped." });
    expect(panel.textContent).not.toContain("The run");
    expect(panel.textContent).toContain("Det som hann skrivas står kvar.");
  });

  it("says that a cancelled lesson changes teacher, as the job does", () => {
    const panel = previewPanel({ calendar: { ...preview().calendar, cancelled: 9 } });
    expect(panel.textContent).toContain("9 inställda lektioner byter också lärare.");
  });

  it("does not say that nothing goes over when only hand-added rows do", () => {
    const panel = previewPanel({ summary: { ...preview().summary, posts: 0 }, calendar: { ...preview().calendar, manual: 1 } });
    expect(panel.textContent).not.toContain("Inget går över");
    expect(panel.textContent).not.toContain("Inga lektioner i kalendern ändras");
  });

  it("says after an undo that the calendar is behind when the gateway says it is, and only then", () => {
    const undone: Partial<HandoverRunData> = { status: "UNDONE", undoing: true, canUndo: false, leftList: "UNDO", mode: "DRAFT", publishedSince: "DRAFT" };
    runPanel({ ...undone, calendarBehind: true });
    expect(screen.getByText(/Kalendern har kvar efterträdaren/)).toBeInTheDocument();
    cleanup();
    runPanel(undone);
    expect(screen.queryByText(/Kalendern har kvar efterträdaren/)).not.toBeInTheDocument();
  });

  it("tells a fallen undo from a fallen handover", () => {
    const panel = runPanel({ status: "FAILED", undoing: true, canContinue: true, canUndo: true, errorCode: "TEACHER_HANDOVER_FAILED", error: "x" });
    expect(screen.getByText("Ångringen gick inte klart")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fortsätt ångra" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ångra allt" })).not.toBeInTheDocument();
    expect(panel.textContent).not.toContain("Skrivet:");
  });

  it("keeps a tick in reach of the keyboard while the choice is checked again", () => {
    previewPanel({ posts: [{ requirementId: "r1", groupName: "7A", subjectName: "NO", lessonsPerWeek: 2, minutesPerWeek: 120, roles: ["LEAD"], successorRoles: [], placements: 0, selected: true, status: "GOES", findings: [] }] }, true);
    const box = screen.getByRole("checkbox");
    expect(box).not.toBeDisabled();
    expect(box).toHaveAttribute("aria-disabled", "true");
  });

  it("says until when Ångra allt can be chosen, to whoever may choose it", () => {
    const until = "2027-02-05T13:05:00.000Z";
    runPanel({ undoUntil: until });
    expect(screen.getByText(/Ångra allt går att välja till/).textContent).toMatch(/Ångra allt går att välja till 5 feb\.? \d\d:05\./);
    cleanup();
    expect(runPanel({ undoUntil: until }, { writable: false }).textContent).not.toContain("går att välja till");
    cleanup();
    expect(runPanel({ undoUntil: until, canUndo: false }).textContent).not.toContain("går att välja till");
  });

  it("asks for a publication after a run in Utkast that wrote lessons, until there has been one", () => {
    const publish = "Publicera grundschemat så följer kalendern med.";
    expect(runPanel({ mode: "DRAFT" }).textContent).toContain(publish);
    cleanup();
    expect(runPanel({ mode: "DRAFT", publishedSince: "DRAFT" }).textContent).not.toContain(publish);
    cleanup();
    expect(runPanel({ mode: "DIRECT" }).textContent).not.toContain(publish);
  });

  it("asks for one too where the run wrote no lesson and passes still await it, saying that the one who leaves stays until then", () => {
    const stays = "Publicera grundschemat så följer kalendern med. Till dess står den som slutar kvar på passen.";
    const written = { posts: 1, lessons: 0, rows: 0, duties: 0, shifts: 0, classes: 0, exams: 0 };
    expect(runPanel({ mode: "DRAFT", written, awaitsPublication: true }).textContent).toContain(stays);
    cleanup();
    expect(runPanel({ mode: "DRAFT", written }).textContent).not.toContain("Publicera grundschemat");
    cleanup();
    expect(runPanel({ mode: "DRAFT", written, awaitsPublication: true, status: "RUNNING" }).textContent).not.toContain("Publicera grundschemat");
  });

  it("has Stoppa while a run goes, greyed once it is stopping and gone while it is being undone", () => {
    runPanel({ status: "RUNNING", canUndo: false });
    expect(screen.getByRole("button", { name: "Stoppa" })).toBeEnabled();
    cleanup();
    runPanel({ status: "STOPPING", canUndo: false });
    expect(screen.getByRole("button", { name: "Stoppa" })).toBeDisabled();
    cleanup();
    runPanel({ status: "UNDOING", undoing: true, canUndo: false });
    expect(screen.queryByRole("button", { name: "Stoppa" })).not.toBeInTheDocument();
  });

  it("greys the buttons while one of them is being asked", () => {
    runPanel({ status: "STOPPED", canContinue: true }, { busy: true });
    expect(screen.getByRole("button", { name: "Fortsätt" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ångra allt" })).toBeDisabled();
  });

  it("names what is changed by hand until the run is undone, and why it is not to be undone only to who may write", () => {
    const staying = { duties: 2, shifts: 0, classes: 0, exams: 0 };
    expect(runPanel({ staying }).textContent).toContain("Byts för hand:");
    cleanup();
    expect(runPanel({ staying, status: "UNDONE", undoing: true, canUndo: false, leftList: "UNDO" }).textContent).not.toContain("Byts för hand:");
    cleanup();
    const refused = { canUndo: false, undoRefused: { code: "TEACHER_HANDOVER_TAKEN_OVER_LATER", params: { posts: "9C Bild" }, message: "x" } };
    expect(runPanel(refused).textContent).toContain("9C Bild");
    cleanup();
    expect(runPanel(refused, { writable: false }).textContent).not.toContain("9C Bild");
  });

  // A pass the successor is kept off by a decision about an absence is nobody's: it is in neither list, so the page says it by itself, and no longer once the run is put back.
  it("says how many passes the run left with no teacher, and not once it is being put back", () => {
    expect(runPanel({ openCount: 2 }).textContent).toContain("Överlämningen lämnade 2 pass utan lärare, eftersom beslut om frånvaro sade att efterträdaren var borta de dagarna. Vikarietavlan visar hur det står nu.");
    cleanup();
    expect(runPanel({ openCount: 0 }).textContent).not.toContain("utan lärare");
    cleanup();
    expect(runPanel({ openCount: 1, status: "UNDONE", undoing: true, canUndo: false, leftList: "UNDO" }).textContent).not.toContain("utan lärare");
  });

  it("writes a weekday small in the middle of a sentence", () => {
    const panel = runPanel({ leftCount: 1, left: [{ kind: "LESSON_LEFT", reason: "LESSON", subjectName: "Bild", groupName: "9C", date: null, dayOfWeek: 5, startTime: "13:00", generateRefused: false, thing: null, label: null }] });
    expect(panel.textContent).toContain("Bild i 9C, fredag 13:00");
  });

  it("lists the year's earlier runs with who, to whom, from when and where each is", () => {
    const list = earlierList([earlierRun(), earlierRun({ id: "older", status: "STOPPED", canUndo: false, undoRefused: { code: "TEACHER_HANDOVER_TAKEN_OVER_LATER", params: { posts: "9C Bild" }, message: "x" } })], { more: true });
    expect(list.textContent).toContain("Cia Ord → Bo Alm, från 5 oktober");
    expect(list.textContent).toContain("Klart");
    expect(list.textContent).toContain("Stoppad");
    expect(list.textContent).toContain("9C Bild");
    expect(list.textContent).toContain("Bara de 2 senaste visas.");
    expect(screen.getAllByRole("button", { name: "Ångra allt" })).toHaveLength(1);
  });

  it("undoes an earlier run after the question, and says which run the button is of", async () => {
    const onUndo = vi.fn();
    earlierList([earlierRun()], { onUndo });
    const button = screen.getByRole("button", { name: "Ångra allt" });
    expect(button).toHaveAccessibleDescription(/Cia Ord → Bo Alm/);
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra allt" }));
    expect(onUndo).toHaveBeenCalledWith("old");
  });

  it("goes on with an earlier run by one button: Fortsätt where it can be, else Fortsätt ångra", async () => {
    const onContinue = vi.fn();
    earlierList([earlierRun({ status: "STOPPED", canContinue: true, canUndo: false })], { onContinue });
    fireEvent.click(screen.getByRole("button", { name: "Fortsätt" }));
    expect(onContinue).toHaveBeenCalledWith("old");
    cleanup();
    const list = earlierList([earlierRun({ status: "FAILED", undoing: true })]);
    expect(list.textContent).toContain("Ångringen gick inte klart");
    expect(screen.getByRole("button", { name: "Fortsätt ångra" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ångra allt" })).not.toBeInTheDocument();
  });

  it("has no button on an earlier run while another goes, and says why; a reader has none and no word of it", () => {
    const list = earlierList([earlierRun()], { running: true });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(list.textContent).toContain("Vänta tills körningen som går är klar");
    cleanup();
    const read = earlierList([earlierRun()], { writable: false, running: true });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(read.textContent).not.toContain("Vänta tills");
  });
});

describe("Prövningens rader", () => {
  const clash = {
    lessonId: "l", groupName: "9C", subjectName: "Bild", dayOfWeek: 1, startTime: "08:00", endTime: "09:00", recurrence: "ALL_WEEKS" as const, startDate: null, endDate: null, postless: true, roles: ["LEAD" as const], cut: null,
    cutFrom: null, isLocked: false, isPlaced: false, isParked: false, blockName: null, successorAlreadyOn: false, selected: true, status: "CLASH" as const,
    conflicts: [{ kind: "LESSON" as const, subjectName: "Slöjd", groupName: "7B", dayOfWeek: 1, startTime: "08:00", endTime: "08:45" }],
  };

  it("lists a clash only for a lesson that is chosen", () => {
    expect(previewPanel({ lessons: [clash] }).textContent).toContain("har en annan lektion Slöjd, 7B, måndag 08:00–08:45");
    cleanup();
    expect(previewPanel({ lessons: [{ ...clash, selected: false }] }).textContent).not.toContain("har en annan lektion");
  });

  it("sends the other lessons without a post with the one that is ticked", () => {
    const onLessons = vi.fn();
    shown(<HandoverPreview preview={preview({ lessons: [{ ...clash, status: "GOES", conflicts: [] }, { ...clash, lessonId: "m", subjectName: "Musik", status: "GOES", conflicts: [], selected: false }] })} checking={false} onPosts={() => {}} onLessons={onLessons} onDuties={null} onShifts={null} onClasses={null} onExams={null} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Musik/ }));
    expect(onLessons).toHaveBeenCalledWith(["l", "m"]);
  });

  it("takes no tick while the choice is being checked again", () => {
    const onPosts = vi.fn();
    const post = { requirementId: "p", groupName: "7A", subjectName: "Matematik", lessonsPerWeek: 3, minutesPerWeek: 180, roles: ["LEAD" as const], successorRoles: [], placements: 0, selected: true, status: "GOES" as const, findings: [] };
    const show = (checking: boolean) => shown(<HandoverPreview preview={preview({ posts: [post] })} checking={checking} onPosts={onPosts} onLessons={() => {}} onDuties={null} onShifts={null} onClasses={null} onExams={null} />);

    show(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Matematik/ }));
    expect(onPosts).not.toHaveBeenCalled();
    cleanup();
    show(false);
    fireEvent.click(screen.getByRole("checkbox", { name: /Matematik/ }));
    expect(onPosts).toHaveBeenCalledWith([]);
  });

  it("writes a note's date as a date, and shows no note it has no sentence for", () => {
    const panel = previewPanel({ notes: [{ code: "DATE_BEFORE_YEAR", params: { start: "2026-08-19" } }, { code: "SOMETHING_NEW", params: {} }] });
    expect(panel.textContent).toContain("19 augusti");
    expect(panel.textContent).not.toContain("2026-08-19");
    expect(panel.textContent).not.toContain("SOMETHING_NEW");
  });

  it("says that the figure is the year's when the reader may not see how it changes", () => {
    const hidden = "Din behörighet visar inte hur tjänsten ändras";
    expect(previewPanel({ load: { ...preview().load, periodsHidden: true } }).textContent).toContain(hidden);
    cleanup();
    expect(previewPanel({}).textContent).not.toContain(hidden);
  });

  it("lists the rows the successor is busy at, and says which lessons have been taught or are cancelled", () => {
    const panel = previewPanel({ calendar: { ...preview().calendar, busy: 1, busyRows: [{ date: "2027-01-12", startTime: "09:00", endTime: "10:00", groupName: "7A", subjectName: "Svenska", conflicts: [] }], passed: 2, cancelled: 1 } });
    expect(panel.textContent).toContain("09:00–10:00: Svenska i 7A");
    expect(panel.textContent).toContain("2 lektioner har redan hållits");
    expect(panel.textContent).toContain("1 inställd lektion byter också lärare.");
  });
});
