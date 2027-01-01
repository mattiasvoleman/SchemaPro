import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudentRemovalConsequences } from "@/lib/bulk-api";
import type { AcademicYear, Person, StudentGroup } from "@/lib/types";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { PupilDialog, STUDENT_BULK_KEYS, StudentsBulkDialogs, describeStudentRemoval, type PupilMode } from "./students-bulk-dialogs";

// Echo the key and its values, so assertions read against stable text.
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values && Object.keys(values).length > 0 ? `${key}(${Object.values(values).join("|")})` : key,
}));
const planChange = vi.hoisted(() => vi.fn());
const planMoves = vi.hoisted(() => vi.fn());
const waiting = vi.hoisted(() => ({ changes: [] as unknown[], isError: false }));
vi.mock("@/lib/pupil-change-queries", () => ({
  usePupilChanges: () => ({ data: waiting.isError ? undefined : waiting.changes, isError: waiting.isError }),
  usePupilChangeWrites: () => ({ plan: { mutateAsync: planChange, isPending: false }, planMoves: { mutateAsync: planMoves } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const calls = vi.hoisted(() => ({
  base: "",
  keys: [] as unknown,
  remove: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/lib/bulk-api", () => ({
  useBulkActions: (base: string, keys: unknown) => {
    calls.base = base;
    calls.keys = keys;
    return { remove: { mutateAsync: calls.remove }, update: { mutateAsync: calls.update } };
  },
}));

const YEARS = [
  { id: "year-1", name: "2026/2027", isActive: true, endDate: "2100-06-11" },
  { id: "year-2", name: "2027/2028", isActive: false, endDate: "2101-06-11" },
] as AcademicYear[];

const GROUPS = [
  { id: "g-7a", academicYearId: "year-1", name: "7A", kind: "CLASS", gradeLevel: 7 },
  { id: "g-7b", academicYearId: "year-1", name: "7B", kind: "CLASS", gradeLevel: 7 },
  { id: "g-ma71", academicYearId: "year-1", name: "Ma71", kind: "TEACHING_GROUP", gradeLevel: null },
  { id: "g-next-8a", academicYearId: "year-2", name: "8A", kind: "CLASS", gradeLevel: 8 },
] as StudentGroup[];

const pupil = (id: string, firstName: string, studentGroupId: string | null, isActive = true) =>
  ({ id, role: "STUDENT", firstName, lastName: "Berg", email: "", phone: null, isActive, invitedAt: null, studentGroupId }) as Person;

const PEOPLE = [pupil("st-1", "Alma", "g-7a"), pupil("st-2", "Nils", "g-7a"), pupil("st-3", "Ida", "g-7b", false)];

const open = (mode: "edit" | "delete", ids: string[], years: AcademicYear[] = YEARS) => {
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  render(
    <StudentsBulkDialogs
      mode={mode}
      ids={ids}
      people={PEOPLE}
      groups={GROUPS}
      years={years}
      activeYearId="year-1"
      onClose={onClose}
      onDeleted={onDeleted}
    />,
  );
  return { onClose, onDeleted };
};

const choose = async (field: string, option: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: field }));
  await user.click(await screen.findByRole("option", { name: option }));
};

describe("describeStudentRemoval", () => {
  const t = (key: string, values?: Record<string, number>) => (values ? `${key}(${values.count})` : key);
  const none = {
    memberships: 0,
    enrolments: 0,
    guardianLinks: 0,
    absenceReports: 0,
    leaveRequests: 0,
    attendanceMarks: 0,
    lessonParticipations: 0,
    teachingTimeStatements: 0,
    otherRows: 0,
    otherLinks: 0,
    logins: 0,
    fromSource: 0,
  };

  it("says what goes with the pupils, nothing for a count of 0, their accounts always, and that making them inactive keeps it", () => {
    expect(
      describeStudentRemoval(t, { ...none, enrolments: 2, absenceReports: 5, teachingTimeStatements: 1, logins: 1, otherRows: 3, otherLinks: 1, fromSource: 2 }),
    ).toEqual({
      goes: [
        "studentConsequences.enrolments(2)",
        "studentConsequences.absenceReports(5)",
        "studentConsequences.teachingTimeStatements(1)",
        "studentConsequences.logins(1)",
        "studentConsequences.otherRows(3)",
        "studentConsequences.accounts",
      ],
      loses: ["studentConsequences.otherLinks(1)"],
      notes: ["fromSource(2)", "studentConsequences.deactivateInstead"],
      exhaustive: false,
    });
  });

  it("names the pupils' accounts even when nothing else is counted: the list is never all there is", () => {
    expect(describeStudentRemoval(t, none)).toMatchObject({ goes: ["studentConsequences.accounts"], exhaustive: false });
  });

  /*
   * Every kind a pupil's dry run answers has its line in the messages (held
   * by src/common/removal-inventory.spec.ts), and every line there is said
   * when its kind is counted. The two without a count are said always.
   */
  const counted = Object.keys(sv.bulk.studentConsequences).filter((key) => key !== "accounts" && key !== "deactivateInstead");

  it.each([
    ["sv", sv],
    ["en", en],
  ])("has the same lines in %s", (_locale, messages) => {
    expect(Object.keys(messages.bulk.studentConsequences).sort()).toEqual(Object.keys(sv.bulk.studentConsequences).sort());
  });

  it.each(counted)("says %s whenever it is counted", (kind) => {
    const shown = describeStudentRemoval(t, { ...none, [kind]: 2 } as StudentRemovalConsequences);
    expect([...shown.goes, ...shown.loses]).toContain(`studentConsequences.${kind}(2)`);
  });
});

describe("StudentsBulkDialogs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes through the pupils' bulk routes and makes the register stale", () => {
    open("edit", ["st-1"]);
    expect(calls.base).toBe("/api/v1/users/students");
    expect(calls.keys).toBe(STUDENT_BULK_KEYS);
    expect(STUDENT_BULK_KEYS).toEqual(expect.arrayContaining([["people"], ["groupMemberships"], ["lessonRoster"]]));
  });

  it("moves the ticked pupils to a class of the active läsår, and leaves their status alone", async () => {
    calls.update.mockResolvedValue({ applied: true, dryRun: false, done: ["st-1", "st-2"], refused: [] });
    const { onClose } = open("edit", ["st-1", "st-2"]);
    const classes = screen.getByRole("combobox", { name: "studentFields.class" });
    expect(classes).toHaveTextContent("7A");
    await userEvent.setup().click(classes);
    // This year's classes, not next year's 8A or a teaching group.
    const offered = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(offered).toEqual(["studentFields.classNone", "7A", "7B"]);
    await userEvent.setup().click(screen.getByRole("option", { name: "7B" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "saveCount(2)" }));
    expect(calls.update).toHaveBeenCalledWith({ ids: ["st-1", "st-2"], changes: { studentGroupId: "g-7b" }, dryRun: false });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith("saved(2)");
  });

  it("plans the move from a day for all of them when Ett datum is chosen, and asks the count of the plan's own dry run (E3b)", async () => {
    calls.update.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1", "st-2"], refused: [] });
    planMoves.mockImplementation(async (body: { dryRun: boolean }) => ({
      applied: !body.dryRun,
      dryRun: body.dryRun,
      done: ["st-1", "st-2"],
      refused: [],
      consequences: { plannedChanges: 1 },
    }));
    const { onClose } = open("edit", ["st-1", "st-2"]);
    await choose("studentFields.class", "7B");
    expect(screen.getByRole("radio", { name: "now" })).toBeChecked();
    await userEvent.setup().click(screen.getByRole("radio", { name: "onDate" }));
    // With a day asked for nothing is saved without one, and the button says what it will do.
    expect(screen.getByRole("button", { name: "planCount(2)" })).toBeDisabled();
    calls.update.mockClear();
    await userEvent.setup().type(screen.getByRole("textbox", { name: /^classFrom/ }), "2099-03-15");

    expect(await screen.findByText("plannedRemoved(1)")).toBeInTheDocument();
    const move = { ids: ["st-1", "st-2"], studentGroupId: "g-7b", date: "2099-03-15" };
    expect(planMoves).toHaveBeenCalledWith({ ...move, dryRun: true });
    await userEvent.setup().click(screen.getByRole("button", { name: "planCount(2)" }));
    expect(planMoves).toHaveBeenLastCalledWith({ ...move, dryRun: false });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // Nothing is changed now.
    expect(calls.update).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success).mock.calls[0]![0]).toMatch(/^classPlanned\(/);
  });

  it("asks no day for a class of another läsår, no class at all, or a change of status beside it (E3b)", async () => {
    calls.update.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1"], refused: [] });
    open("edit", ["st-1"]);
    await choose("studentFields.class", "studentFields.classNone");
    expect(screen.queryByRole("radio", { name: "onDate" })).toBeNull();
    await choose("studentFields.class", "7B");
    expect(screen.getByRole("radio", { name: "onDate" })).toBeInTheDocument();
    await choose("studentFields.status", "studentFields.inactive");
    expect(screen.getByRole("radio", { name: "onDate" })).toBeDisabled();
    expect(screen.getByText("studentFields.dateWithStatus")).toBeInTheDocument();
  });

  // Pupils of two classes are offered next year's too; a day is only for a class of the läsår that is on.
  it("asks no day for a class of the next läsår", async () => {
    calls.update.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1", "st-3"], refused: [] });
    // Without what follows year-1 the dialog has no next läsår, and offers none of its classes.
    open("edit", ["st-1", "st-3"], [YEARS[0]!, { ...YEARS[1]!, predecessorId: "year-1" }]);
    await userEvent.setup().click(screen.getByRole("combobox", { name: "studentFields.class" }));
    await userEvent.setup().click(await screen.findByRole("option", { name: /8A/ }));
    expect(screen.queryByRole("radio", { name: "onDate" })).toBeNull();
  });

  it("turns the status off while a day is chosen, and drops no day when the class can no longer take one (E3b)", async () => {
    calls.update.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1"], refused: [] });
    planMoves.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1"], refused: [] });
    open("edit", ["st-1"]);
    await choose("studentFields.class", "7B");
    await userEvent.setup().click(screen.getByRole("radio", { name: "onDate" }));
    expect(screen.getByRole("combobox", { name: "studentFields.status" })).toBeDisabled();
    expect(screen.getByText("studentFields.statusWithDate")).toBeInTheDocument();
    await userEvent.setup().type(screen.getByRole("textbox", { name: /^classFrom/ }), "2099-03-15");

    calls.update.mockClear();
    await choose("studentFields.class", "studentFields.classNone");
    // The day is still there, said why it cannot be saved, and nothing is saved or asked about as if it were now.
    expect(screen.getByRole("radio", { name: "onDate" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: /^classFrom/ })).toHaveValue("2099-03-15");
    expect(screen.getByText("studentFields.dateWithoutClass")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "saveCount(1)" })).toBeDisabled();
    expect(calls.update).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("radio", { name: "now" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "saveCount(1)" })).toBeEnabled());
  });

  it("says who keeps a planned change, and that nothing was planned where every one is in the class already (E3b)", async () => {
    planMoves.mockImplementation(async (body: { dryRun: boolean }) => ({
      applied: !body.dryRun,
      dryRun: body.dryRun,
      done: ["st-1", "st-2"],
      refused: [],
      consequences: { alreadyThere: 2, keptChanges: 1 },
    }));
    calls.update.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1", "st-2"], refused: [] });
    const { onClose } = open("edit", ["st-1", "st-2"]);
    await choose("studentFields.class", "7B");
    await userEvent.setup().click(screen.getByRole("radio", { name: "onDate" }));
    await userEvent.setup().type(screen.getByRole("textbox", { name: /^classFrom/ }), "2099-03-15");
    expect(await screen.findByText("plannedKept(1)")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "planCount(2)" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toast.info).toHaveBeenCalledWith("nothingPlanned");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows Olika värden for pupils in different classes and statuses, and makes them inactive", async () => {
    calls.update.mockResolvedValue({ applied: true, dryRun: false, done: ["st-1", "st-3"], refused: [] });
    open("edit", ["st-1", "st-3"]);
    expect(screen.getByRole("combobox", { name: "studentFields.class" })).toHaveTextContent("mixed");
    expect(screen.getByRole("combobox", { name: "studentFields.status" })).toHaveTextContent("mixed");
    await choose("studentFields.status", "studentFields.inactive");
    await userEvent.setup().click(screen.getByRole("button", { name: "saveCount(2)" }));
    expect(calls.update).toHaveBeenCalledWith({ ids: ["st-1", "st-3"], changes: { isActive: false }, dryRun: false });
  });

  it("takes the pupils out of every class with Ingen klass, sent as null", async () => {
    calls.update.mockResolvedValue({ applied: true, dryRun: false, done: ["st-1"], refused: [] });
    open("edit", ["st-1"]);
    await choose("studentFields.class", "studentFields.classNone");
    await userEvent.setup().click(screen.getByRole("button", { name: "saveCount(1)" }));
    expect(calls.update).toHaveBeenCalledWith({ ids: ["st-1"], changes: { studentGroupId: null }, dryRun: false });
  });

  it.each([
    ["a class", "studentFields.class", "7B", { studentGroupId: "g-7b" }],
    ["the status inactive", "studentFields.status", "studentFields.inactive", { isActive: false }],
  ])("says for how many of the ticked a planned change goes with %s, asked of a dry run", async (_what, field, option, changes) => {
    calls.update.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1", "st-2"], refused: [], consequences: { plannedChanges: 2 } });
    open("edit", ["st-1", "st-2"]);
    await choose(field, option);

    expect(await screen.findByText("plannedRemoved(2)")).toBeInTheDocument();
    expect(calls.update).toHaveBeenCalledWith({ ids: ["st-1", "st-2"], changes, dryRun: true });
    expect(calls.update).not.toHaveBeenCalledWith(expect.objectContaining({ dryRun: false }));
  });

  it("says nothing of plans where none goes, asks none for making pupils active, and says when it could not count", async () => {
    calls.update.mockReset().mockResolvedValue({ applied: false, dryRun: true, done: ["st-3"], refused: [] });
    open("edit", ["st-3"]);
    await choose("studentFields.status", "studentFields.active");
    expect(calls.update).not.toHaveBeenCalled();

    await choose("studentFields.class", "7B");
    await waitFor(() => expect(screen.getByRole("button", { name: "saveCount(1)" })).toBeEnabled());
    expect(screen.queryByText(/^plannedRemoved/)).toBeNull();

    calls.update.mockRejectedValue(new Error("down"));
    await choose("studentFields.class", "studentFields.classNone");
    expect(await screen.findByText("plannedUnknown")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "saveCount(1)" })).toBeEnabled();
  });

  it("does not offer to save before the count is said", async () => {
    calls.update.mockReset().mockReturnValue(new Promise(() => undefined));
    open("edit", ["st-1"]);
    await choose("studentFields.class", "7B");

    expect(screen.getByRole("button", { name: "saveCount(1)" })).toBeDisabled();
  });

  it("asks the delete's dry run of the ticked pupils, names them, and says what goes with them", async () => {
    calls.remove.mockResolvedValueOnce({
      applied: false,
      dryRun: true,
      done: ["st-1", "st-2"],
      refused: [],
      consequences: {
        memberships: 1, enrolments: 2, guardianLinks: 3, absenceReports: 0, leaveRequests: 0, attendanceMarks: 40,
        lessonParticipations: 0, teachingTimeStatements: 0, otherRows: 0, otherLinks: 0, logins: 0, fromSource: 0,
      },
    });
    open("delete", ["st-1", "st-2"]);
    expect(await screen.findByText("studentConsequences.attendanceMarks(40)")).toBeInTheDocument();
    expect(screen.getByText("studentConsequences.guardianLinks(3)")).toBeInTheDocument();
    expect(screen.getByText("studentConsequences.deactivateInstead")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "goesTitle(students|2)" })).toHaveTextContent("Alma BergNils Berg");
    expect(calls.remove).toHaveBeenCalledWith({ ids: ["st-1", "st-2"], dryRun: true });
  });
});

describe("one pupil's row", () => {
  const counts = (over: Partial<StudentRemovalConsequences> = {}) =>
    ({
      memberships: 0, enrolments: 0, guardianLinks: 0, absenceReports: 0, leaveRequests: 0, attendanceMarks: 0,
      lessonParticipations: 0, teachingTimeStatements: 0, otherRows: 0, otherLinks: 0, logins: 0, fromSource: 0, ...over,
    }) as StudentRemovalConsequences;
  const one = (mode: PupilMode, person: Person = PEOPLE[0]!) => {
    const onClose = vi.fn();
    const onMode = vi.fn();
    const update = vi.fn().mockResolvedValue(undefined);
    render(
      <PupilDialog mode={mode} person={person} groups={GROUPS} years={YEARS} activeYearId="year-1" update={update} onMode={onMode} onClose={onClose} />,
    );
    return { onClose, onMode, update };
  };
  const dry = (consequences: StudentRemovalConsequences) =>
    calls.remove.mockResolvedValue({ applied: false, dryRun: true, done: ["st-1"], refused: [], consequences });

  beforeEach(() => {
    waiting.changes = [];
    waiting.isError = false;
    calls.remove.mockReset();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  it.each(["attendanceMarks", "absenceReports", "leaveRequests"] as const)(
    "puts Avsluta i stället first for a pupil with %s, and still deletes on the other button",
    async (kind) => {
      dry(counts({ [kind]: 2 }));
      const user = userEvent.setup();
      const { onMode } = one("delete");
      const instead = await screen.findByRole("button", { name: "pupil.endInstead" });
      expect(instead).toHaveFocus();
      expect(screen.getByRole("button", { name: "pupil.deleteAnyway" })).toBeInTheDocument();
      expect(calls.remove).toHaveBeenCalledWith({ ids: ["st-1"], dryRun: true });
      await user.click(instead);
      expect(onMode).toHaveBeenCalledWith("end");
    },
  );

  it("plans the end with a last day at school when Ett datum is chosen (E3a)", async () => {
    const user = userEvent.setup();
    planChange.mockReset().mockResolvedValue([]);
    const { update, onClose } = one("end");
    // Direkt is chosen to begin with, and asks for no day.
    expect(screen.getByRole("radio", { name: "now" })).toBeChecked();
    expect(screen.queryByRole("textbox", { name: /^pupil\.lastDay/ })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "onDate" }));
    expect(screen.getByRole("button", { name: "pupil.endPlan" })).toBeDisabled();
    expect(screen.getByText("dayMissing")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: /^pupil\.lastDay/ }), "2099-03-15");
    await user.click(screen.getByRole("button", { name: "pupil.endPlan" }));
    expect(planChange).toHaveBeenCalledWith({ studentId: "st-1", kind: "END", date: "2099-03-15" });
    expect(update).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    expect(vi.mocked(toast.success).mock.calls[0]![0]).toContain("pupil.endPlanned");
  });

  // What a date field passes on nothing of never stands for now.
  it.each(["2027-06-1", "2027-06-31"])("does not end a pupil now for a last day typed as %s", async (typed) => {
    const user = userEvent.setup();
    planChange.mockReset();
    const { update } = one("end");
    await user.click(screen.getByRole("radio", { name: "onDate" }));
    await user.type(screen.getByRole("textbox", { name: /^pupil\.lastDay/ }), typed);
    await user.click(screen.getByRole("button", { name: "pupil.endPlan" }));

    expect(update).not.toHaveBeenCalled();
    expect(planChange).not.toHaveBeenCalled();
  });

  it.each(["2027-6-11", "11/6 2027"])("plans the end on the day the field reads %s as, and ends nobody now", async (typed) => {
    const user = userEvent.setup();
    planChange.mockReset().mockResolvedValue([]);
    const { update } = one("end");
    await user.click(screen.getByRole("radio", { name: "onDate" }));
    await user.type(screen.getByRole("textbox", { name: /^pupil\.lastDay/ }), typed);
    await user.click(screen.getByRole("button", { name: "pupil.endPlan" }));

    expect(planChange).toHaveBeenCalledWith({ studentId: "st-1", kind: "END", date: "2027-06-11" });
    expect(update).not.toHaveBeenCalled();
  });

  it("says which planned changes an Avsluta takes away: every one at once, and the waiting last day for a new one (E3a)", async () => {
    const user = userEvent.setup();
    waiting.changes = [
      { id: "c-1", kind: "MOVE", date: "2099-03-15", studentGroup: { id: "g-7b", name: "7B" }, refusedCode: null },
      { id: "c-2", kind: "END", date: "2099-06-09", studentGroup: null, refusedCode: null },
    ];
    one("end");
    expect(screen.getByText(/^willRemoveMove\(7B\|/)).toBeInTheDocument();
    expect(screen.getByText(/^willRemoveEnd\(/)).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "onDate" }));

    expect(screen.queryByText(/^willRemoveMove/)).toBeNull();
    expect(screen.getByText(/^willRemoveEnd\(/)).toBeInTheDocument();
  });

  it("says so when what waits could not be read, and ends the pupil all the same (E3a)", async () => {
    const user = userEvent.setup();
    waiting.isError = true;
    const { update } = one("end");
    expect(screen.getByText("willRemoveUnknown")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "pupil.endConfirm" }));
    expect(update).toHaveBeenCalledWith({ id: "st-1", isActive: false });
  });

  it("ends now when Direkt is chosen again after a day was given (E3a)", async () => {
    const user = userEvent.setup();
    planChange.mockReset();
    const { update } = one("end");
    await user.click(screen.getByRole("radio", { name: "onDate" }));
    await user.type(screen.getByRole("textbox", { name: /^pupil\.lastDay/ }), "2099-03-15");
    await user.click(screen.getByRole("radio", { name: "now" }));
    await user.click(screen.getByRole("button", { name: "pupil.endConfirm" }));
    expect(planChange).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ id: "st-1", isActive: false });
  });

  it("asks as for several when the pupil has none of those, or has already left", async () => {
    dry(counts({ guardianLinks: 1, memberships: 1 }));
    one("delete");
    expect(await screen.findByRole("button", { name: "deleteCount(1)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "pupil.endInstead" })).not.toBeInTheDocument();
  });

  it("offers a pupil who has left the delete alone", async () => {
    dry(counts({ attendanceMarks: 4 }));
    one("delete", PEOPLE[2]);
    expect(await screen.findByRole("button", { name: "deleteCount(1)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "pupil.endInstead" })).not.toBeInTheDocument();
    // The bulk dialog's note sends the reader to Redigera's status, which one row's Redigera has not.
    expect(screen.queryByText("studentConsequences.deactivateInstead")).not.toBeInTheDocument();
  });

  it("hands focus back to what opened the delete, also after Avsluta i stället", async () => {
    dry(counts({ attendanceMarks: 1 }));
    const Row = () => {
      const [mode, setMode] = useState<PupilMode | null>(null);
      return (
        <>
          <button type="button" onClick={() => setMode("delete")}>
            row
          </button>
          {mode ? (
            <PupilDialog mode={mode} person={PEOPLE[0]!} groups={GROUPS} years={YEARS} activeYearId="year-1" update={vi.fn()} onMode={setMode} onClose={() => setMode(null)} />
          ) : null}
        </>
      );
    };
    const user = userEvent.setup();
    render(<Row />);
    await user.click(screen.getByRole("button", { name: "row" }));
    await user.click(await screen.findByRole("button", { name: "pupil.endInstead" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "row" })).toHaveFocus());
  });

  it("ends by writing isActive false alone, and says so", async () => {
    const user = userEvent.setup();
    const { update, onClose } = one("end");
    expect(screen.getByRole("dialog", { name: "pupil.endTitle(Alma Berg)" })).toHaveTextContent("pupil.endBody(Alma Berg)");
    await user.click(screen.getByRole("button", { name: "pupil.endConfirm" }));
    expect(update).toHaveBeenCalledWith({ id: "st-1", isActive: false });
    expect(toast.success).toHaveBeenCalledWith("pupil.ended(Alma Berg)");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("stays open and says why when the write is refused", async () => {
    const user = userEvent.setup();
    const { update, onClose } = one("end");
    update.mockRejectedValue(new Error("nej"));
    await user.click(screen.getByRole("button", { name: "pupil.endConfirm" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "pupil.endConfirm" })).toBeEnabled();
  });

  it("enrols again in the class the pupil left, when it is this läsår's", async () => {
    const user = userEvent.setup();
    const { update } = one("return", PEOPLE[2]);
    expect(screen.getByRole("combobox", { name: "studentFields.class" })).toHaveValue("g-7b");
    await user.click(screen.getByRole("button", { name: "pupil.returnConfirm" }));
    expect(update).toHaveBeenCalledWith({ id: "st-3", isActive: true, studentGroupId: "g-7b" });
  });

  it("has the class chosen first when the old one is another läsår's, and offers no class", async () => {
    const user = userEvent.setup();
    const { update } = one("return", pupil("st-4", "Eli", "g-next-8a", false));
    const select = screen.getByRole("combobox", { name: "studentFields.class" });
    expect(select).toHaveValue("");
    expect(screen.getByRole("button", { name: "pupil.returnConfirm" })).toBeDisabled();
    expect([...(select as HTMLSelectElement).options].map((option) => option.value)).toEqual(["", "g-7a", "g-7b", "__none__"]);
    await user.selectOptions(select, "__none__");
    await user.click(screen.getByRole("button", { name: "pupil.returnConfirm" }));
    expect(update).toHaveBeenCalledWith({ id: "st-4", isActive: true, studentGroupId: null });
  });

  it("says under the class what follows from the one chosen", async () => {
    const user = userEvent.setup();
    one("return", pupil("st-4", "Eli", "g-next-8a", false));
    const select = screen.getByRole("combobox", { name: "studentFields.class" });
    // Nothing is chosen yet, so nothing follows.
    expect(screen.queryByText(/pupil\.return(Listed|Halves|NoClasses)/)).not.toBeInTheDocument();
    await user.selectOptions(select, "g-7a");
    expect(select).toHaveAccessibleDescription("pupil.returnListed(Eli Berg) pupil.returnHalves");
    await user.selectOptions(select, "__none__");
    expect(select).toHaveAccessibleDescription("pupil.returnHalves");
  });

  it("offers next year's class too, and says when the pupil starts instead of that they are listed", async () => {
    const user = userEvent.setup();
    const years = [YEARS[0]!, { ...YEARS[1]!, predecessorId: "year-1" }] as AcademicYear[];
    const update = vi.fn().mockResolvedValue(undefined);
    render(
      <PupilDialog mode="return" person={pupil("st-6", "Bo", null, false)} groups={GROUPS} years={years} activeYearId="year-1" update={update} onMode={vi.fn()} onClose={vi.fn()} />,
    );
    const select = screen.getByRole("combobox", { name: "studentFields.class" });
    await user.selectOptions(select, "g-next-8a");
    expect(select).toHaveAccessibleDescription("nextYearClass(2027/2028)");
    await user.click(screen.getByRole("button", { name: "pupil.returnConfirm" }));
    expect(update).toHaveBeenCalledWith({ id: "st-6", isActive: true, studentGroupId: "g-next-8a" });
  });

  it("speaks of the class lists alone for the class the pupil left", () => {
    one("return", PEOPLE[2]);
    expect(screen.getByRole("combobox", { name: "studentFields.class" })).toHaveAccessibleDescription("pupil.returnListed(Ida Berg)");
  });

  it("says why only Ingen klass can be chosen where there is no class", () => {
    render(
      <PupilDialog mode="return" person={pupil("st-5", "Ea", null, false)} groups={[]} years={[]} activeYearId={null} update={vi.fn()} onMode={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByRole("combobox", { name: "studentFields.class" })).toHaveAccessibleDescription("pupil.returnNoClasses");
  });

  it.each([
    ["end", PEOPLE[0]!, "pupil.endConfirm"],
    ["return", PEOPLE[2]!, "pupil.returnConfirm"],
  ] as const)("puts focus on the row's first button after a saved %s, whose own button goes", async (mode, person, confirm) => {
    const Row = () => {
      const [shown, setShown] = useState(false);
      const [gone, setGone] = useState(false);
      return (
        <>
          <div data-person-actions={person.id}>
            <button type="button">edit</button>
            {gone ? null : (
              <button type="button" onClick={() => setShown(true)}>
                action
              </button>
            )}
          </div>
          {shown ? (
            <PupilDialog mode={mode} person={person} groups={GROUPS} years={YEARS} activeYearId="year-1" update={async () => setGone(true)} onMode={vi.fn()} onClose={() => setShown(false)} />
          ) : null}
        </>
      );
    };
    const user = userEvent.setup();
    render(<Row />);
    await user.click(screen.getByRole("button", { name: "action" }));
    await user.click(screen.getByRole("button", { name: confirm }));
    await waitFor(() => expect(screen.getByRole("button", { name: "edit" })).toHaveFocus());
  });
});
