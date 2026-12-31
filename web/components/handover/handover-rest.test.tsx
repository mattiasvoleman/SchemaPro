import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import type {
  HandoverClassItem,
  HandoverDutyItem,
  HandoverExamItem,
  HandoverPreviewView,
  HandoverRunData,
  HandoverShiftItem,
} from "@/lib/teacher-handover-types";
import { HandoverPreview, type HandoverPreviewProps } from "./handover-preview";
import { HandoverRunPanel } from "./handover-run";

/* Uppdrag, rastvaktspass, klasslärarskap and prov in Pröva and in the run, with the real catalogues. */

vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

const shown = (node: React.ReactElement, locale: "sv" | "en" = "sv") =>
  render(
    <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never} timeZone="Europe/Stockholm">
      {node}
    </NextIntlClientProvider>,
  ).container;

const duty = (over: Partial<HandoverDutyItem> = {}): HandoverDutyItem => ({ dutyId: "d1", label: "Ämnesansvar", selected: true, action: "MOVE", times: [], conflicts: [], ...over });
const shift = (over: Partial<HandoverShiftItem> = {}): HandoverShiftItem => ({
  shiftId: "s1", areaName: "Skolgården", dayOfWeek: 2, startTime: "09:40", endTime: "10:00", selected: true, action: "MOVE", changesFrom: "2027-01-12", blocked: null, conflicts: [], ...over,
});
const klass = (over: Partial<HandoverClassItem> = {}): HandoverClassItem => ({
  groupId: "g1", groupName: "7A", selected: true, successorAlready: false, successorLapsed: false, blocked: null, adds: true, removes: true, drafts: 0, ...over,
});
const exam = (over: Partial<HandoverExamItem> = {}): HandoverExamItem => ({
  examId: "e1", name: "Nationellt prov", windowFrom: "2027-03-01", windowTo: "2027-03-05", date: "2027-03-02", selected: true, status: "GOES", blocked: null, conflicts: [], ...over,
});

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
  summary: { posts: 0, lessons: 0, lessonsClashing: 0, lessonsGoing: 0, duties: 0, shifts: 0, classes: 0, exams: 0 },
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

const panel = (over: Partial<HandoverPreviewView>, props: Partial<HandoverPreviewProps> = {}, locale: "sv" | "en" = "sv") =>
  shown(
    <HandoverPreview preview={preview(over)} checking={false} onPosts={null} onLessons={null} onDuties={() => {}} onShifts={() => {}} onClasses={() => {}} onExams={() => {}} {...props} />,
    locale,
  );

const section = (name: string) => within(screen.getByRole("group", { name }));
const rows = (name: string) => section(name).getAllByRole("listitem").map((item) => item.textContent);

const run = (over: Partial<HandoverRunData> = {}): HandoverRunData => ({
  id: "r", academicYearId: "y", status: "DONE", undoing: false, fromTeacher: { id: "from", name: "Anna Ek" }, toTeacher: { id: "to", name: "Bo Alm" }, fromDate: "2027-01-11", total: 5, done: 5,
  written: { posts: 0, lessons: 0, rows: 0, duties: 0, shifts: 0, classes: 0, exams: 0 }, openCount: 0, leftList: "HANDOVER", leftCount: 0, left: [], errorCode: null, error: null, errorParams: null,
  createdAt: "2026-12-28T12:00:00.000Z", finishedAt: "2026-12-28T12:01:00.000Z", undoneAt: null, versionId: null, canContinue: false, canUndo: true, undoRefused: null, undoUntil: null, calendarBehind: false, awaitsPublication: false, mode: "DIRECT", publishedSince: null,
  classesToLeave: [], staying: { duties: 0, shifts: 0, classes: 0, exams: 0 }, ...over,
});
const runPanel = (over: Partial<HandoverRunData>, locale: "sv" | "en" = "sv") =>
  shown(<HandoverRunPanel run={run(over)} writable busy={false} onStop={() => {}} onContinue={() => {}} onUndo={() => {}} onAsked={() => {}} />, locale);

afterEach(cleanup);

describe("Uppdrag i Pröva", () => {
  it("says what happens to each: moved, split on the day, ended before it, or left unticked", () => {
    panel({
      duties: [
        duty(),
        duty({ dutyId: "d2", label: "Mentor 7B", action: "SPLIT", times: [{ dayOfWeek: 5, startTime: "14:00", endTime: "14:40" }] }),
        duty({ dutyId: "d3", label: "Vårbal", action: "ENDED", selected: false }),
        duty({ dutyId: "d4", label: "IKT", selected: false }),
      ],
    });
    const [moved, split, ended, left] = rows("Uppdrag");
    expect(moved).toBe("Ämnesansvar: Går över.");
    expect(split).toBe("Mentor 7B: Delas: Anna Ek har det till och med 10 januari 2027, Bo Alm från 11 januari 2027.Fasta tider: fredag 14:00–14:40. Generera räknar dem hela läsåret, också före datumet.");
    expect(ended).toBe("Vårbal: Slutar före datumet och står kvar.");
    expect(left).toBe("IKT: Urbockad, står kvar");
    // A duty that has ended has no box to tick.
    expect(section("Uppdrag").getAllByRole("checkbox")).toHaveLength(3);
    expect(section("Uppdrag").getByRole("link", { name: "Till tjänstefördelningen" })).toHaveAttribute("href", "/admin/staffing");
  });

  it("warns what the successor already has at its times", () => {
    panel({ duties: [duty({ conflicts: [{ kind: "SUPERVISION", dayOfWeek: 1, startTime: "09:40", endTime: "10:00" }] })] });
    expect(rows("Uppdrag")[0]).toBe("Ämnesansvar: Går över.Tänk på: Bo Alm har rastvakt måndag 09:40–10:00.");
  });
});

describe("Rastvaktspass i Pröva", () => {
  it("says from which pass it goes, or why it stays", () => {
    panel({
      shifts: [
        shift(),
        shift({ shiftId: "s2", areaName: "Matsalen", blocked: "BOARD_DECISION" }),
        shift({ shiftId: "s3", areaName: "Biblioteket", blocked: "SUPERVISION" }),
        shift({ shiftId: "s4", areaName: "Hallen", action: "ENDED", selected: false }),
        shift({ shiftId: "s5", areaName: "Parken", selected: false }),
        shift({ shiftId: "s6", areaName: "Torget", changesFrom: null }),
      ],
    });
    expect(rows("Rastvaktspass")).toEqual([
      "Skolgården tisdag 09:40–10:00: Går över från 12 januari 2027.",
      "Matsalen tisdag 09:40–10:00: Står kvar: ett beslut på vikarietavlan står i vägen.",
      "Biblioteket tisdag 09:40–10:00: Står kvar: Bo Alm har rastvakt då.",
      "Hallen tisdag 09:40–10:00: Har inga pass från datumet och står kvar.",
      "Parken tisdag 09:40–10:00: Urbockad, står kvar",
      "Torget tisdag 09:40–10:00: Går över från 11 januari 2027.",
    ]);
  });
});

describe("Klasslärarskap i Pröva", () => {
  const RIGHTS = "Efterträdaren får se klassens grundschema och ändra klassens lektioner inom de öppna tiderna redan vid start.";

  it("says the right the successor has from the start when the date is ahead, ticked or not", () => {
    const ahead = panel({ classes: [klass({ selected: false, adds: false, removes: false })] });
    expect(ahead.textContent).toContain(RIGHTS);
    expect(rows("Klasslärarskap")[0]).toBe("7A: Inte vald: utnämningarna för klassen rörs inte.");
    expect(section("Klasslärarskap").getByRole("checkbox")).not.toBeChecked();
    cleanup();
    expect(panel({ fromDate: "2026-12-28", classes: [klass()] }).textContent).not.toContain(RIGHTS);
  });

  it("says who is appointed and who is taken off, and leaves an appointment that is there already", () => {
    panel({
      fromDate: "2026-12-28",
      classes: [
        klass({ drafts: 1 }),
        klass({ groupId: "g2", groupName: "7B", successorAlready: true, successorLapsed: true, adds: false, removes: false, drafts: 2 }),
      ],
    });
    expect(rows("Klasslärarskap")).toEqual([
      "7A: Bo Alm blir klasslärare för klassen. Anna Ek tas bort som klasslärare.1 utkast för klassen väntar på Anna Ek. Utkast tas inte bort.",
      "7B: Bo Alm är redan klasslärare för klassen, och utnämningen rörs inte. Anna Ek står kvar som klasslärare. Ta bort hen från 28 december 2026 på klasslärarsidan.Den utnämning Bo Alm har gäller inte längre.2 utkast för klassen väntar på Anna Ek. Utkast tas inte bort.",
    ]);
  });

  it("cannot be ticked where the appointment would not apply, and says why", () => {
    const onClasses = vi.fn();
    panel(
      { classes: [klass({ blocked: "APPOINTER_CANNOT_RUN", selected: false, adds: false, removes: false }), klass({ groupId: "g2", groupName: "7B", blocked: "SUCCESSOR_NOT_CLASS_TEACHER" })] },
      { onClasses },
    );
    expect(rows("Klasslärarskap")).toEqual([
      "7A: Står kvar: du får inte skriva Schemaläggning, Drift och Publicering, så utnämningen skulle inte gälla.",
      "7B: Står kvar: en administratör som undervisar kan inte vara klasslärare.",
    ]);
    for (const box of section("Klasslärarskap").getAllByRole("checkbox")) {
      expect(box).toBeDisabled();
      expect(box).not.toBeChecked();
    }
  });
});

describe("Prov i Pröva", () => {
  it("says who watches it, or why it stays", () => {
    panel({
      exams: [
        exam(),
        exam({ examId: "e2", name: "Kemi", blocked: "SUCCESSOR_ALREADY" }),
        exam({ examId: "e3", name: "Fysik", date: null, blocked: "NOT_BOOKED" }),
        exam({ examId: "e4", name: "Biologi", blocked: "SUCCESSOR_BUSY" }),
        exam({ examId: "e5", name: "Engelska", blocked: "SUCCESSOR_CANNOT" }),
        exam({ examId: "e6", name: "Svenska", status: "ENDED", selected: false }),
        exam({ examId: "e7", name: "Franska", selected: false, status: "LEFT" }),
      ],
    });
    expect(rows("Prov")).toEqual([
      "Nationellt prov, 2 mars 2027: Bo Alm blir tentamensvakt.",
      "Kemi, 2 mars 2027: Står kvar: Bo Alm vaktar redan provet.",
      "Fysik, 1 mars 2027–5 mars 2027: Står kvar: provet är inte bokat än och kan läggas före datumet.",
      "Biologi, 2 mars 2027: Står kvar: Bo Alm är upptagen då.",
      "Engelska, 2 mars 2027: Står kvar: Bo Alm kan inte vara tentamensvakt.",
      "Svenska, 2 mars 2027: Skrivs före datumet och står kvar.",
      "Franska, 2 mars 2027: Urbockad, står kvar",
    ]);
  });
});

describe("Kryssrutorna", () => {
  const two = [duty({ selected: false }), duty({ dutyId: "d2", label: "Mentor", selected: true }), duty({ dutyId: "d3", label: "Vårbal", action: "ENDED", selected: false })];

  it("send the whole choice of the kind, the ended rows left out", () => {
    const onDuties = vi.fn();
    panel({ duties: two }, { onDuties });
    fireEvent.click(screen.getByRole("checkbox", { name: "Lämna över Ämnesansvar" }));
    expect(onDuties).toHaveBeenLastCalledWith(["d2", "d1"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Lämna över Mentor" }));
    expect(onDuties).toHaveBeenLastCalledWith([]);
  });

  it("take no tick while the choice is being checked again", () => {
    const onDuties = vi.fn();
    panel({ duties: two }, { onDuties, checking: true });
    const box = screen.getByRole("checkbox", { name: "Lämna över Ämnesansvar" });
    expect(box).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(box);
    expect(onDuties).not.toHaveBeenCalled();
  });

  it("are not drawn for a reader who cannot choose", () => {
    panel({ duties: two, shifts: [shift()], classes: [klass()], exams: [exam()] }, { onDuties: null, onShifts: null, onClasses: null, onExams: null });
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("are the only thing that says nothing goes over when nothing does", () => {
    const nothing = "Inget går över med det här valet.";
    expect(panel({}).textContent).toContain(nothing);
    cleanup();
    expect(panel({ summary: { ...preview().summary, exams: 1 }, exams: [exam()] }).textContent).not.toContain(nothing);
    expect(screen.getByTestId("handover-summary").textContent).toContain("Dessutom går 1 prov över.");
  });
});

describe("Det som står i vägen för en tentamensvakt", () => {
  const busy = (conflicts: HandoverExamItem["conflicts"]) => exam({ status: "LEFT", blocked: "SUCCESSOR_BUSY", conflicts });

  it("is said as what is in the way, a whole day without a clock", () => {
    panel({ exams: [busy([{ kind: "ABSENT", dayOfWeek: 2 }, { kind: "BOOKED", dayOfWeek: 2, startTime: "09:00", endTime: "10:00" }, { kind: "DUTY", label: "Ämnesråd", dayOfWeek: 2, startTime: "09:00", endTime: "10:00" }])] });
    expect(rows("Prov")[0]).toBe(
      "Nationellt prov, 2 mars 2027: Står kvar: Bo Alm är upptagen då.I vägen: Bo Alm är frånvarande; har en egen salsbokning tisdag 09:00–10:00; har ett uppdrag Ämnesråd, tisdag 09:00–10:00.",
    );
  });

  it("is said in English too, and a pool member not declared free", () => {
    panel({ exams: [busy([{ kind: "NOT_DECLARED", dayOfWeek: 2, startTime: "09:00", endTime: "10:00" }])] }, {}, "en");
    expect(rows("Exams")[0]).toContain("In the way: Bo Alm has not declared availability Tuesday 09:00–10:00.");
  });
});

describe("Rutornas beskrivning", () => {
  it("is the row's own words, so the reason is read with the box", () => {
    panel({ classes: [klass({ blocked: "SUCCESSOR_NOT_CLASS_TEACHER", adds: false, removes: false })] });
    expect(screen.getByRole("checkbox", { name: "Lämna över 7A" })).toHaveAccessibleDescription("Står kvar: en administratör som undervisar kan inte vara klasslärare.");
  });

  it("has the right the successor gets from the start when the date is ahead", () => {
    panel({ classes: [klass({ removes: false })] });
    expect(screen.getByRole("checkbox", { name: "Lämna över 7A" })).toHaveAccessibleDescription(/Efterträdaren får se klassens grundschema och ändra klassens lektioner inom de öppna tiderna redan vid start\.$/);
  });
});

describe("Ett svar från ett äldre API", () => {
  // What an API from before these four says of them: no times, no blocked, no adds, no status.
  const old = {
    duties: [{ dutyId: "d1", label: "Ämnesansvar", selected: true, action: "SPLIT", conflicts: [] }],
    shifts: [{ shiftId: "s1", areaName: "Skolgården", dayOfWeek: 2, startTime: "09:40", endTime: "10:00", selected: true, action: "MOVE", changesFrom: "2027-01-12", conflicts: [] }],
    classes: [{ groupId: "g1", groupName: "7A", selected: true, successorAlready: false, blocked: null }],
    exams: [{ examId: "e1", name: "Nationellt prov", windowFrom: "2027-03-01", windowTo: "2027-03-05", selected: true, conflicts: [] }],
  } as unknown as Partial<HandoverPreviewView>;

  it("lists them as staying, with nothing to choose", () => {
    panel(old);
    expect([...rows("Uppdrag"), ...rows("Rastvaktspass"), ...rows("Klasslärarskap"), ...rows("Prov")]).toEqual([
      "Ämnesansvar: Står kvar.",
      "Skolgården tisdag 09:40–10:00: Står kvar.",
      "7A: Står kvar.",
      "Nationellt prov, 1 mars 2027–5 mars 2027: Står kvar.",
    ]);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});

describe("Körningens panel för de andra slagen", () => {
  it("says what was changed beside the lessons, alone or after them", () => {
    const only = runPanel({ written: { ...run().written, duties: 2, exams: 1 } }).textContent!;
    expect(only).toContain("Bytt: 2 uppdrag och 1 prov.");
    expect(only).not.toContain("Skrivet:");
    cleanup();
    const both = runPanel({ written: { ...run().written, posts: 1, classes: 1 } }).textContent!;
    expect(both).toContain("Skrivet: 1 post, 0 lektioner i grundschemat och 0 i kalendern. Bytt: 1 klasslärarskap.");
  });

  it("asks for the leaving teacher to be taken off the classes until it has been done", () => {
    const said = "Anna Ek är kvar som klasslärare för 7A och 7B. Ta bort hen från 11 januari 2027.";
    expect(runPanel({ classesToLeave: ["7A", "7B"] }).textContent).toContain(said);
    expect(screen.getByRole("link", { name: "Till klasslärarna" })).toHaveAttribute("href", "/admin/class-teachers");
    cleanup();
    expect(runPanel({ classesToLeave: ["7A"], status: "RUNNING", canUndo: false }).textContent).not.toContain("är kvar som klasslärare");
    cleanup();
    expect(runPanel({ classesToLeave: ["7A"], status: "UNDONE", undoing: true, canUndo: false, leftList: "UNDO" }).textContent).not.toContain("är kvar som klasslärare");
  });

  it("names what stayed by what it is, with the reason", () => {
    const row = { subjectName: null, groupName: null, date: null, dayOfWeek: null, startTime: null, generateRefused: false };
    const text = runPanel({
      leftCount: 4,
      left: [
        { ...row, kind: "DUTY_LEFT", reason: "ROW_CHANGED", thing: "DUTY", label: "Mentor 7B" },
        { ...row, kind: "SHIFT_LEFT", reason: "BOARD_DECISION", thing: "SHIFT", label: "Skolgården", dayOfWeek: 2, startTime: "09:40" },
        { ...row, kind: "CLASS_LEFT", reason: "APPOINTER_CANNOT_RUN", thing: "CLASS", label: "7A" },
        { ...row, kind: "EXAM_LEFT", reason: "NOT_BOOKED", thing: "EXAM", label: "Kemi" },
      ],
    }).textContent!;
    expect(text).toContain("Uppdraget Mentor 7B: raden har ändrats sedan körningen");
    expect(text).toContain("Passet Skolgården, tisdag 09:40: beslut på vikarietavlan");
    expect(text).toContain("Klasslärarskapet för 7A: utnämningen skulle inte gälla");
    expect(text).toContain("Provet Kemi: provet är inte bokat än");
  });

  it("says nothing of a thing whose name is gone", () => {
    const text = runPanel({ leftCount: 1, left: [{ kind: "DUTY_LEFT", reason: "ROW_CHANGED", thing: "DUTY", label: null, subjectName: null, groupName: null, date: null, dayOfWeek: null, startTime: null, generateRefused: false }] }).textContent!;
    expect(text).not.toContain("Uppdraget");
  });
});

describe("På engelska", () => {
  it("has a sentence for every state of every row, and no key or placeholder left over", () => {
    const text = panel(
      {
        summary: { ...preview().summary, duties: 1, shifts: 1, classes: 1, exams: 1 },
        duties: [duty({ action: "SPLIT", times: [{ dayOfWeek: 1, startTime: "08:00", endTime: "08:30" }] }), duty({ dutyId: "d2", label: "B", action: "ENDED" }), duty({ dutyId: "d3", label: "C" }), duty({ dutyId: "d4", label: "D", selected: false })],
        shifts: [shift(), shift({ shiftId: "s2", blocked: "BOARD_DECISION" }), shift({ shiftId: "s3", blocked: "SUPERVISION" }), shift({ shiftId: "s4", action: "ENDED" })],
        classes: [
          klass({ drafts: 2 }),
          klass({ groupId: "g2", successorAlready: true, successorLapsed: true, removes: false }),
          klass({ groupId: "g3", blocked: "APPOINTER_CANNOT_RUN" }),
          klass({ groupId: "g4", blocked: "SUCCESSOR_NOT_CLASS_TEACHER" }),
        ],
        exams: [
          exam(),
          ...(["SUCCESSOR_ALREADY", "NOT_BOOKED", "SUCCESSOR_BUSY", "SUCCESSOR_CANNOT"] as const).map((blocked, at) => exam({ examId: `e${at + 2}`, blocked })),
          exam({ examId: "e9", status: "ENDED" }),
        ],
      },
      {},
      "en",
    ).textContent!;
    expect(text).toContain("The successor may see the class's master timetable");
    expect(text).toContain("1 duty, 1 supervision shift, 1 class teacher assignment and 1 exam go over as well.");
    expect(text).not.toMatch(/[{}]|teacherHandover\.|preview\./);
  });

  it("says the run's own sentences", () => {
    const row = { subjectName: null, groupName: null, date: null, dayOfWeek: null, startTime: null, generateRefused: false };
    const text = runPanel(
      {
        written: { ...run().written, shifts: 2 },
        classesToLeave: ["7A"],
        leftCount: 2,
        left: [
          { ...row, kind: "CLASS_LEFT", reason: "CANNOT_APPOINT", thing: "CLASS", label: "7B" },
          { ...row, kind: "SHIFT_LEFT", reason: "SUCCESSOR_BUSY", thing: "SHIFT", label: "Yard", dayOfWeek: 2, startTime: "09:40" },
        ],
      },
      "en",
    ).textContent!;
    expect(text).toContain("Changed: 2 supervision shifts.");
    expect(text).toContain("Anna Ek is still a class teacher of 7A.");
    expect(text).toContain("The class teacher assignment of 7B: cannot be appointed again");
    expect(text).toContain("The shift Yard, Tuesday 09:40: the successor is busy then");
    expect(text).not.toMatch(/[{}]|teacherHandover\./);
  });
});
