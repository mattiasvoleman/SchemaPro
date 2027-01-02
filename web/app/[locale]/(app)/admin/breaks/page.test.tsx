import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import BreaksPage from "./page";

// Radix needs these in jsdom to open a Select or a Dialog — environment, not
// behaviour under test.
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
 * What this file is actually guarding.
 *
 * Saving a lov DELETES published calendar lessons. The endpoint answers with
 * how many, and the whole point of this page is that the number is said out
 * loud rather than left to be discovered by a teacher standing in an empty
 * classroom. Every failure mode of that is silent: a count read off the request
 * instead of the response, a notice rendered only when it is non-zero, a live
 * region mounted together with its text so no screen reader announces it, a
 * sentence that scrolls away with the toast. So the assertions read the exact
 * string the region holds, and never that "something was rendered".
 *
 * The other half is what gets SENT. The grade span is all-or-nothing at the
 * database, and half of it is refused — so a form that sends `minGradeLevel`
 * without its partner, or sends both when the admin chose the whole school,
 * fails in a way that only shows up against a real API.
 */

const year = {
  id: "y1",
  name: "2026/2027",
  isActive: true,
  startDate: "2026-08-17",
  endDate: "2027-06-11",
};

const NEXT_YEAR = {
  id: "y2",
  name: "2027/2028",
  isActive: false,
  startDate: "2027-08-16",
  endDate: "2028-06-09",
};

interface BreakFixture {
  id: string;
  academicYearId: string;
  name: string;
  kind: "HOLIDAY" | "STAFF_DAY";
  startDate: string;
  endDate: string;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
}

/**
 * A real Swedish läsår's opening pair, and the two shapes the list has to tell
 * apart: a multi-day school-wide lov, and a one-day studiedag narrowed to the
 * lower years. In the order the query returns them, earliest first.
 */
const HOSTLOV: BreakFixture = {
  id: "b-host",
  academicYearId: "y1",
  name: "Höstlov",
  kind: "HOLIDAY",
  startDate: "2026-10-26",
  endDate: "2026-10-30",
  minGradeLevel: null,
  maxGradeLevel: null,
};

const STUDIEDAG: BreakFixture = {
  id: "b-studie",
  academicYearId: "y1",
  name: "Studiedag",
  kind: "STAFF_DAY",
  startDate: "2027-01-08",
  endDate: "2027-01-08",
  minGradeLevel: 0,
  maxGradeLevel: 6,
};

interface QueryState<T> {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
}

const loaded = <T,>(data: T): QueryState<T> => ({
  data,
  isLoading: false,
  isError: false,
});
const pending = <T,>(): QueryState<T> => ({
  data: undefined,
  isLoading: true,
  isError: false,
});
/**
 * A query that has GIVEN UP — data-less and NOT loading, because `isLoading` is
 * `isPending && isFetching` and an errored query is neither. Indistinguishable
 * from an empty answer to anything reading `data`, which is exactly why the
 * page needs a second gate and this needs to be its own fixture.
 */
const failed = <T,>(): QueryState<T> => ({
  data: undefined,
  isLoading: false,
  isError: true,
});
/** What useSchoolBreaks is while no läsår has been picked. */
const disabled = <T,>(): QueryState<T> => ({
  data: undefined,
  isLoading: false,
  isError: false,
});

/**
 * The third row exists to make the ordering test able to fail.
 *
 * With only Höstlov and Studiedag the two orders agree — H before S by name
 * and by date — so re-sorting the list alphabetically passed the ordering
 * assertion unnoticed. Found by mutation. Påsklov falls after Studiedag in the
 * calendar and before it in the alphabet, so the two orders now disagree and
 * only one of them is right.
 */
const PASKLOV: BreakFixture = {
  id: "b-pask",
  academicYearId: "y1",
  name: "Påsklov",
  kind: "HOLIDAY",
  startDate: "2027-03-29",
  endDate: "2027-04-05",
  minGradeLevel: null,
  maxGradeLevel: null,
};

const SUBJECTS = [
  { id: "s-idh", name: "Idrott och hälsa", countsTowardTimplan: true },
  { id: "s-ma", name: "Matematik", countsTowardTimplan: true },
  { id: "s-me", name: "Mentorstid", countsTowardTimplan: false },
];
const GROUPS = [
  { id: "g-7a", name: "7A", academicYearId: "y1", kind: "CLASS", gradeLevel: 7 },
  { id: "g-old", name: "6A", academicYearId: "y0", kind: "CLASS", gradeLevel: 6 },
];
/** A friluftsdag inside höstlovet for åk 7–9, and a temadag on an ordinary Friday for 7A. */
const FRILUFTSDAG = {
  id: "c-fril",
  academicYearId: "y1",
  date: "2026-10-27",
  minutes: 300,
  subjectId: "s-idh",
  studentGroupId: null,
  minGradeLevel: 7,
  maxGradeLevel: 9,
  name: "Friluftsdag",
  note: "Rektor 2026-09-01",
};
const TEMADAG = {
  id: "c-tema",
  academicYearId: "y1",
  date: "2026-10-02",
  minutes: 120,
  subjectId: null,
  studentGroupId: "g-7a",
  minGradeLevel: null,
  maxGradeLevel: null,
  name: "Temadag",
  note: null,
};

const freshState = () => ({
  years: loaded([year]),
  breaks: loaded([HOSTLOV, STUDIEDAG, PASKLOV]),
});

let state = freshState();

/**
 * Hoisted, so a test can read what was SENT and decide what the server ANSWERS.
 * The answer is the whole subject of half this file — the removed-lesson count
 * exists nowhere else.
 */
const { createMock, updateMock, removeMock, previewMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  updateMock: vi.fn(),
  removeMock: vi.fn(),
  previewMock: vi.fn(),
}));

/** The year's credits (tillgodoräknad tid) and their three writes. */
const credits = vi.hoisted(() => ({
  // undefined is a list never read (with failed, the first read failed).
  rows: [] as unknown[] | undefined,
  /** The last read of the decisions failed (a first read, or a refetch over rows in hand). */
  failed: false,
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/timplan-credit-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/timplan-credit-queries")>()),
  useTimplanCredits: () => ({ data: credits.rows, isLoading: false, isError: credits.failed }),
  useTimplanCreditActions: () => ({
    create: { mutateAsync: credits.create, isPending: false },
    update: { mutateAsync: credits.update, isPending: false },
    remove: { mutateAsync: credits.remove, isPending: false },
  }),
}));

vi.mock("@/lib/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queries")>()),
  useAcademicYears: () => state.years,
  useSubjects: () => loaded(SUBJECTS),
  useGroups: () => loaded(GROUPS),
  useSchoolBreaks: () => state.breaks,
  useSchoolBreakActions: () => ({
    create: { mutateAsync: createMock, isPending: false },
    update: { mutateAsync: updateMock, isPending: false },
    remove: { mutateAsync: removeMock, isPending: false },
    preview: { mutateAsync: previewMock, isPending: false },
  }),
}));

/** The calendar dialog's two hooks: the count it asks for before a save, and the save itself. */
const calendar = vi.hoisted(() => ({ apply: vi.fn() }));
vi.mock("@/lib/school-calendar-queries", () => ({
  useSchoolCalendarCount: () => ({
    data: { dryRun: true, created: 8, updated: 0, unchanged: 0, removedCalendarLessons: 3, items: [] },
    isPending: false,
    isError: false,
  }),
  useApplySchoolCalendar: () => ({ mutateAsync: calendar.apply, isPending: false }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The link to Avbokning; next-intl's navigation pulls in the Next router.
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
/** A credit dialog whose chunk did not arrive: what the page's boundary catches. */
const dialogLoad = vi.hoisted(() => ({ fails: false }));
vi.mock("@/components/timplan/credit-dialog", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/components/timplan/credit-dialog")>();
  return {
    CreditDialog: (props: Parameters<typeof real.CreditDialog>[0]) => {
      if (dialogLoad.fails) throw new Error("Loading chunk failed");
      return <real.CreditDialog {...props} />;
    },
  };
});

vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations: () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join("|")})` : key;
    return t;
  },
}));

/** The live region, which is mounted from the first render whether or not it holds anything. */
const notice = () => screen.getByRole("status");

const rowFor = (name: string) => screen.getByText(name).closest("tr")!;
const cellsOf = (row: HTMLElement) =>
  [...row.querySelectorAll("td")].map((cell) => cell.textContent);

/** What the endpoint answers with — the row it wrote, plus the damage. */
const savedAs = (fixture: BreakFixture, removedCalendarLessons: number) => ({
  ...fixture,
  removedCalendarLessons,
});

const openCreate = async () => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "addBreak" }));
  return user;
};

const fillDates = (from: string, to: string) => {
  fireEvent.change(screen.getByLabelText("startDate"), { target: { value: from } });
  fireEvent.change(screen.getByLabelText("endDate"), { target: { value: to } });
};

beforeEach(() => {
  state = freshState();
  credits.rows = [];
  credits.failed = false;
  credits.create.mockReset().mockResolvedValue(FRILUFTSDAG);
  credits.update.mockReset().mockResolvedValue(FRILUFTSDAG);
  credits.remove.mockReset().mockResolvedValue(undefined);
  createMock.mockReset().mockResolvedValue(savedAs(HOSTLOV, 0));
  updateMock.mockReset().mockResolvedValue(savedAs(HOSTLOV, 0));
  removeMock.mockReset().mockResolvedValue(undefined);
  // Nothing on the calendar to take or give back: the save goes straight through.
  previewMock.mockReset().mockResolvedValue({ removedCalendarLessons: 0 });
});

describe("Lovlistan", () => {
  it("shows each lov with its name, kind, dates and year span", () => {
    // Every cell, in order, against literals. A list that renders the right
    // number of rows with the wrong columns in them is the failure this page
    // can have without looking broken: dates and årskurser are the two fields
    // that decide which lessons get deleted.
    render(<BreaksPage />);

    expect(cellsOf(rowFor("Höstlov")).slice(0, 4)).toEqual([
      "Höstlov",
      "kindHoliday",
      "2026-10-26 – 2026-10-30",
      "gradeAll",
    ]);
    expect(cellsOf(rowFor("Studiedag")).slice(0, 4)).toEqual([
      "Studiedag",
      "kindStaffDay",
      // A single day, printed once. "2027-01-08 – 2027-01-08" is not wrong so
      // much as it is a sentence nobody would write, and it reads as a range
      // whose ends someone got wrong.
      "2027-01-08",
      "gradeRange(0|6)",
    ]);
  });

  it("keeps the order the query gave, earliest first", () => {
    // The query orders by startDate and so does the API; a third opinion here
    // would be a third place for it to drift. What is pinned is that the page
    // does not re-order at all — sorting by name would put Höstlov after
    // Studiedag and make a calendar read as a glossary.
    render(<BreaksPage />);

    const names = within(screen.getByRole("table"))
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("td")?.textContent);
    expect(names).toEqual(["Höstlov", "Studiedag", "Påsklov"]);
  });

  it("names both row actions after the lov they act on", () => {
    // Icon-only controls in a column of six. "Redigera" repeated six times
    // names nothing, and the one that deletes is the one worth being sure
    // about.
    render(<BreaksPage />);

    expect(screen.getByRole("button", { name: "editNamed(Höstlov)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "deleteNamed(Studiedag)" })).toBeTruthy();
  });

  it("names the table for a reader who arrives inside it", () => {
    // Table navigation lands in the grid, past the paragraph that says what
    // these rows do to the calendar.
    const { container } = render(<BreaksPage />);

    expect(container.querySelector("table > caption")?.textContent).toBe("tableCaption");
  });
});

describe("Vad som sägs när lektioner försvinner", () => {
  it("mounts the live region before there is anything to announce", () => {
    // A region added to the DOM together with its text is not announced by
    // most screen readers — the region has to already be there for the change
    // to be a change. So an implementation that renders the whole block only
    // when `notice` is set says nothing to the reader who most needs it, while
    // looking perfect on screen.
    render(<BreaksPage />);

    expect(notice().getAttribute("aria-live")).toBe("polite");
    expect(notice().getAttribute("aria-atomic")).toBe("true");
    expect(notice().textContent).toBe("");
  });

  it("says how many published lessons a new lov threw away", async () => {
    // The sentence this page exists for. 42 is the server's count, from the
    // response and from nowhere else — the client cannot compute it, because
    // the protection rules (future, still SCHEDULED, no attendance recorded)
    // are applied inside the write's own transaction.
    createMock.mockResolvedValue(savedAs({ ...HOSTLOV, name: "Sportlov" }, 42));
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(notice().textContent).toBe("removedLessons(Sportlov|42)");
  });

  it("names the extra and moved-in lessons among them, under the count", async () => {
    createMock.mockResolvedValue({
      ...savedAs({ ...HOSTLOV, name: "Sportlov" }, 3),
      removedExtraOrMovedLessons: [{ date: "2027-02-23", startTime: "08:00", subjectName: "Matematik", groupName: "8A", kind: "EXTRA" }],
    });
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    const panel = notice().parentElement!;
    expect(within(panel).getByText("title(1)")).toBeInTheDocument();
    expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
    // Beside the region, not in it: the region is atomic, and would read every row.
    expect(within(notice()).queryByRole("listitem")).toBeNull();
  });

  it("says so when a lov removed nothing, rather than going quiet", async () => {
    // Silence would be ambiguous exactly where it must not be: an admin who
    // saved a sportlov and heard nothing cannot tell "no lessons were
    // published for that week" from "the deletion happened and nobody
    // mentioned it".
    createMock.mockResolvedValue(savedAs({ ...HOSTLOV, name: "Sportlov" }, 0));
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(notice().textContent).toBe("removedNone(Sportlov)");
  });

  it("reports what a MOVE removed too, not only a create", async () => {
    // A move is a create all over again as far as the calendar is concerned —
    // the service purges on every update, deliberately — so an update that
    // reported nothing would be the same silent deletion by a different route.
    updateMock.mockResolvedValue(savedAs({ ...HOSTLOV, name: "Höstlov" }, 7));
    render(<BreaksPage />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "editNamed(Höstlov)" }));
    fillDates("2026-11-02", "2026-11-06");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(notice().textContent).toBe("removedLessons(Höstlov|7)");
  });

  it("drops the notice when the year picker moves", async () => {
    // It describes a write against the year it was made in. Left up, "42
    // lektioner togs bort" would sit above a different läsår's list and read
    // as a claim about that one.
    state.years = loaded([year, NEXT_YEAR]);
    createMock.mockResolvedValue(savedAs({ ...HOSTLOV, name: "Sportlov" }, 42));
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(notice().textContent).toBe("removedLessons(Sportlov|42)");

    await user.click(screen.getByRole("combobox", { name: "yearLabel" }));
    await user.click(screen.getByRole("option", { name: "2027/2028" }));

    expect(notice().textContent).toBe("");
  });

  it("warns before the save, where the half that cannot be undone still matters", async () => {
    // Narrowing a lov does not restore the lessons the wider version deleted —
    // they were rows, not a view. Afterwards is too late to say so.
    render(<BreaksPage />);
    await openCreate();

    const dialog = screen.getByRole("dialog");
    const warning = within(dialog).getByText("deletesWarning");
    // The dialog's own description, so it is heard as the dialog opens.
    expect(dialog.getAttribute("aria-describedby")).toBe(warning.id);
  });

  it("paints the notice in no colour this page cannot hold to its contrast", async () => {
    // The sentence carries the alarm. text-destructive measures under the
    // 4.5 this page holds its icons to on every tint the shared notice offers.
    createMock.mockResolvedValue(savedAs({ ...HOSTLOV, name: "Sportlov" }, 42));
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    const box = notice().closest("[data-tone]")!.parentElement!;
    expect(box.innerHTML).not.toContain("destructive");
    expect(box.className).not.toContain("sr-only");
  });

  it("says on the delete confirm what the removal is about", async () => {
    // Not tCommon("deleteConfirmBody") — "åtgärden kan inte ångras" is true of
    // the row and silent about the part that matters.
    render(<BreaksPage />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "deleteNamed(Höstlov)" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("deleteBody")).toBeTruthy();
    expect(within(dialog).queryByText("deleteConfirmBody")).toBeNull();
  });

  it("clears the notice when a lov is deleted, since deleting restores nothing", async () => {
    // The panel says what a SAVE removed. Leaving it up beside a list the row
    // has just left would read as if taking the lov away had undone it.
    createMock.mockResolvedValue(savedAs({ ...HOSTLOV, name: "Sportlov" }, 42));
    render(<BreaksPage />);
    const user = await openCreate();
    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    await user.click(screen.getByRole("button", { name: "deleteNamed(Höstlov)" }));
    await user.click(screen.getByRole("button", { name: "delete" }));

    expect(removeMock).toHaveBeenCalledWith({ id: "b-host" });
    expect(notice().textContent).toBe("");
  });
});

/** A preview with something on the calendar to take, give back and tell of. */
const PREVIEW = {
  removedCalendarLessons: 12,
  lessonsWithSubstitute: 2,
  restoredLessons: 30,
  notRestored: [{ reason: "NOT_PUBLISHED", from: "2027-03-01", to: "2027-03-02" }],
  notified: 88,
};

describe("Vad som sägs innan något sparas", () => {
  const fillIn = async () => {
    const user = await openCreate();
    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));
    return user;
  };

  it("reads the preview of the very change, and shows it before anything is written", async () => {
    previewMock.mockResolvedValue(PREVIEW);
    render(<BreaksPage />);
    await fillIn();

    expect(previewMock).toHaveBeenCalledWith({
      academicYearId: "y1",
      breaks: [{ name: "Sportlov", kind: "HOLIDAY", startDate: "2027-02-22", endDate: "2027-02-26", minGradeLevel: null, maxGradeLevel: null }],
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("removedPreview(12)");
    expect(dialog.textContent).toContain("substitutes(2)");
    expect(dialog.textContent).toContain("restoredPreview(30)");
    expect(dialog.textContent).toContain("notRestored.NOT_PUBLISHED(1 mars–2 mars)");
    expect(createMock).not.toHaveBeenCalled();
    // Both choices are on until turned off.
    expect((within(dialog).getByLabelText("fill") as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText("notify(88)") as HTMLInputElement).checked).toBe(true);
  });

  it("puts the sentences in a region that was there with the form, so that they are read out, and leaves focus on the button", async () => {
    previewMock.mockResolvedValue({ ...PREVIEW, removedExtraOrMovedLessons: [{ date: "2027-02-23", startTime: "08:00", subjectName: "Matematik", groupName: "8A", kind: "EXTRA" }] });
    render(<BreaksPage />);
    const user = await openCreate();
    const region = within(screen.getByRole("dialog")).getByRole("status");
    expect(region.textContent).toBe("");
    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(region.isConnected).toBe(true);
    expect(region.textContent).toContain("removedPreview(12)");
    // The rows stand beside the region, which says only that they are there.
    expect(region.textContent).toContain("listed(1)");
    expect(region.textContent).not.toContain("Matematik");
    expect(screen.getByRole("dialog").textContent).toContain("Matematik");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "save" }));
  });

  it("sends nothing about the choices left on, and only an off", async () => {
    previewMock.mockResolvedValue(PREVIEW);
    render(<BreaksPage />);
    let user = await fillIn();
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(createMock).toHaveBeenCalledWith({ academicYearId: "y1", name: "Sportlov", kind: "HOLIDAY", startDate: "2027-02-22", endDate: "2027-02-26", minGradeLevel: null, maxGradeLevel: null });

    createMock.mockClear();
    user = await fillIn();
    await user.click(screen.getByLabelText("fill"));
    await user.click(screen.getByLabelText("notify(88)"));
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ fill: false, notify: false }));
  });

  it("goes back to the form from the preview, and reads it again on the next save", async () => {
    previewMock.mockResolvedValue(PREVIEW);
    render(<BreaksPage />);
    const user = await fillIn();
    await user.click(screen.getByRole("button", { name: "effects.back" }));
    expect(screen.getByLabelText("name")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("saves at once from a gateway that has no preview", async () => {
    previewMock.mockRejectedValue(new ApiError(404, "Cannot POST"));
    render(<BreaksPage />);
    await fillIn();
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("does not save when the preview is refused, and says why", async () => {
    previewMock.mockRejectedValue(new ApiError(409, "Conflict"));
    render(<BreaksPage />);
    await fillIn();
    expect(createMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it("says what removing gives back before the lov goes, and what it did after", async () => {
    previewMock.mockResolvedValue(PREVIEW);
    removeMock.mockResolvedValue({ removedCalendarLessons: 0, restoredLessons: 30, notified: 88 });
    render(<BreaksPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "deleteNamed(Höstlov)" }));

    expect(previewMock).toHaveBeenCalledWith({ academicYearId: "y1", breaks: [], removeIds: ["b-host"] });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain("restoredPreview(30)"));
    await user.click(within(dialog).getByLabelText("fill"));
    await user.click(screen.getByRole("button", { name: "delete" }));

    expect(removeMock).toHaveBeenCalledWith({ id: "b-host", fill: false });
    const said = screen.getByRole("status").textContent ?? "";
    expect(said).toContain("effects.removedBreak(Höstlov)");
    expect(said).toContain("restored(30)");
    expect(said).toContain("notified(88)");
    expect(said).not.toContain("substitutes");
  });

  it("does not say anyone was told when the notices could not be written", async () => {
    previewMock.mockResolvedValue(PREVIEW);
    removeMock.mockResolvedValue({ removedCalendarLessons: 0, restoredLessons: 30, notified: 88, notificationsFailed: true });
    render(<BreaksPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "deleteNamed(Höstlov)" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain("restoredPreview(30)"));
    await user.click(screen.getByRole("button", { name: "delete" }));

    const said = screen.getByRole("status").textContent ?? "";
    expect(said).toContain("notificationsFailed");
    expect(said).not.toContain("notified(88)");
  });

  const extra = { date: "2027-02-23", startTime: "08:00", subjectName: "Matematik", groupName: "8A", kind: "EXTRA" };

  it("keeps the rows of lessons out of what is read aloud, and says there that they are listed", async () => {
    const lists = { removedExtraOrMovedLessons: [extra], removedLoggedLessons: [{ ...extra, kind: "LOG" }] };
    previewMock.mockResolvedValue({ ...PREVIEW, ...lists });
    removeMock.mockResolvedValue({ removedCalendarLessons: 2, ...lists });
    render(<BreaksPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "deleteNamed(Höstlov)" }));

    const dialog = await screen.findByRole("dialog");
    const asked = within(dialog).getByRole("status");
    await waitFor(() => expect(asked.textContent).toContain("listed(1)"));
    expect(asked.textContent).toContain("listedLogged(1)");
    expect(within(asked).queryByRole("listitem")).toBeNull();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "delete" }));
    const after = screen.getByRole("status");
    expect(after.textContent).toContain("effects.removedBreak(Höstlov)");
    expect(after.textContent).not.toContain("listed");
    expect(within(after).queryByRole("listitem")).toBeNull();
    expect(within(after.parentElement!).getAllByRole("listitem")).toHaveLength(2);
  });

  it("describes the confirm view by its sentences and not by its rows", async () => {
    previewMock.mockResolvedValue({ ...PREVIEW, removedExtraOrMovedLessons: [extra] });
    render(<BreaksPage />);
    await fillIn();
    const dialog = screen.getByRole("dialog");
    const described = document.getElementById(dialog.getAttribute("aria-describedby")!)!;
    expect(described.textContent).toContain("removedPreview(12)");
    expect(described.textContent).toContain("listed(1)");
    expect(within(described).queryByRole("listitem")).toBeNull();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
  });

  it("holds the delete until the preview has answered, and lets go when there is none", async () => {
    let answer: (value: unknown) => void = () => {};
    previewMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<BreaksPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "deleteNamed(Höstlov)" }));
    const confirm = screen.getByRole("button", { name: "delete" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    answer({ removedCalendarLessons: 0 });
    await waitFor(() => expect(confirm.disabled).toBe(false));
  });
});

describe("Vad formuläret skickar", () => {
  it("sends a school-wide lov with both year bounds as null", async () => {
    // All or nothing: the table CHECKs the pair and the service refuses half of
    // it. Omitting them would leave the field alone on an update — which for a
    // lov that WAS narrowed means it silently stays narrowed.
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0][0]).toEqual({
      academicYearId: "y1",
      name: "Sportlov",
      kind: "HOLIDAY",
      startDate: "2027-02-22",
      endDate: "2027-02-26",
      minGradeLevel: null,
      maxGradeLevel: null,
    });
  });

  it("trims the name before sending it", async () => {
    // The table CHECKs that the name is non-empty once trimmed, and a
    // constraint violation leaves as a 500 that names a constraint. " Sportlov "
    // would also be stored with its padding and then sort and print with it.
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "  Sportlov  " } });
    fillDates("2027-02-22", "2027-02-26");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect((createMock.mock.calls[0][0] as { name: string }).name).toBe("Sportlov");
  });

  it("sends a narrowed lov with both bounds as numbers", async () => {
    // Numbers, not the strings the selects hold: `@IsInt()` refuses "0", and
    // "0" is förskoleklass — a real year this app stores, and the one a falsy
    // check would drop.
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Prao" } });
    fillDates("2027-03-01", "2027-03-05");
    await user.click(screen.getByRole("combobox", { name: "scope" }));
    await user.click(screen.getByRole("option", { name: "scopeGrades" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.minGradeLevel).toBe(0);
    expect(sent.maxGradeLevel).toBe(6);
  });

  it("keeps the year span ordered as the admin picks it", async () => {
    // Picking a lower bound above the upper one is never what anybody meant,
    // and refusing it afterwards is a worse conversation than not letting it
    // happen. Same rule admin/constraints follows.
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Prao" } });
    fillDates("2027-03-01", "2027-03-05");
    await user.click(screen.getByRole("combobox", { name: "scope" }));
    await user.click(screen.getByRole("option", { name: "scopeGrades" }));
    await user.click(screen.getByRole("combobox", { name: "gradeFromLabel" }));
    await user.click(screen.getByRole("option", { name: "grade(9)" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.minGradeLevel).toBe(9);
    expect(sent.maxGradeLevel).toBe(9);
  });

  it("keeps the span ordered when the UPPER bound is dragged below the lower", async () => {
    // The other direction, which nothing covered. Raising the lower bound
    // pushed the upper one along; lowering the upper bound has to pull the
    // lower one back, or an inverted span reaches the API and is refused by a
    // DB CHECK as a 500 naming a constraint.
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Prao" } });
    fillDates("2027-03-01", "2027-03-05");
    await user.click(screen.getByRole("combobox", { name: "scope" }));
    await user.click(screen.getByRole("option", { name: "scopeGrades" }));
    // Take the lower bound up to 9 first, then bring the upper bound down to 4.
    await user.click(screen.getByRole("combobox", { name: "gradeFromLabel" }));
    await user.click(screen.getByRole("option", { name: "grade(9)" }));
    await user.click(screen.getByRole("combobox", { name: "gradeToLabel" }));
    await user.click(screen.getByRole("option", { name: "grade(4)" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.minGradeLevel).toBe(4);
    expect(sent.maxGradeLevel).toBe(4);
  });

  it("keeps the year hint at this page's contrast, not the field's muted default", async () => {
    /*
     * Not something the form sends, but it lives beside the span it explains.
     * The span is components/ui/grade-span-field now, whose hint is
     * text-muted-foreground: AA, and short of the 7:1 this page holds all of its
     * small print to. The page hands its own class back through hintClassName,
     * and nothing would notice if that stopped reaching the paragraph.
     */
    render(<BreaksPage />);
    const user = await openCreate();

    await user.click(screen.getByRole("combobox", { name: "scope" }));
    await user.click(screen.getByRole("option", { name: "scopeGrades" }));

    const hint = screen.getByText("gradeHint");
    expect(hint.className).toContain("text-foreground");
    expect(hint.className).not.toContain("text-muted-foreground");
  });

  it("edits in place, without offering to move the lov to another läsår", async () => {
    // `academicYearId` is absent from the update DTO on purpose: moving a lov
    // to another year is not an edit, it is a different lov, and allowing it
    // would let the range escape the year it was validated against by changing
    // the other side.
    render(<BreaksPage />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "editNamed(Studiedag)" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.id).toBe("b-studie");
    expect(Object.hasOwn(sent, "academicYearId")).toBe(false);
    // Opened on the row's own values, span included — an edit dialog that
    // silently resets the span to the default would widen a studiedag from
    // åk 0-6 to the whole school on a rename.
    expect(sent.minGradeLevel).toBe(0);
    expect(sent.maxGradeLevel).toBe(6);
    expect(sent.startDate).toBe("2027-01-08");
    expect(sent.endDate).toBe("2027-01-08");
    expect(sent.kind).toBe("STAFF_DAY");
  });

  it("lets a narrowed lov be widened back to the whole school", async () => {
    // The other direction, and the one the explicit nulls exist for. Without
    // it a studiedag entered for åk 0-6 can never be corrected.
    render(<BreaksPage />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "editNamed(Studiedag)" }));
    await user.click(screen.getByRole("combobox", { name: "scope" }));
    await user.click(screen.getByRole("option", { name: "scopeSchool" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    const sent = updateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.minGradeLevel).toBeNull();
    expect(sent.maxGradeLevel).toBeNull();
    // Null, not absent: the DTO reads `undefined` as "leave it alone", so an
    // omitted field would make the narrowing permanent.
    expect(Object.hasOwn(sent, "minGradeLevel")).toBe(true);
  });

  it.each([
    ["a name that is only spaces", () => ({ name: "   ", from: "2027-02-22", to: "2027-02-26" })],
    ["no dates at all", () => ({ name: "Sportlov", from: "", to: "" })],
    // Refused here rather than by the API because the answer is instant and
    // the range is never what anybody meant. Whether the dates fall inside the
    // läsår is deliberately NOT checked here — that rule lives on the server,
    // and a copy is the one that goes stale.
    ["a range that runs backwards", () => ({ name: "Sportlov", from: "2027-02-26", to: "2027-02-22" })],
  ])("will not send %s", async (_which, build) => {
    const { name, from, to } = build();
    render(<BreaksPage />);
    const user = await openCreate();

    fireEvent.change(screen.getByLabelText("name"), { target: { value: name } });
    fillDates(from, to);

    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(createMock).not.toHaveBeenCalled();
  });

  it("does send once the form holds a range it can defend", () => {
    // The other half. Without it the three above are satisfied by a button
    // that is disabled always, which would be its own bug.
    render(<BreaksPage />);
    fireEvent.click(screen.getByRole("button", { name: "addBreak" }));

    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Sportlov" } });
    fillDates("2027-02-22", "2027-02-26");

    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
  });

  it("will not offer a day outside the läsår in the calendar", async () => {
    /*
     * An affordance, not a check: the API is still the only place that knows
     * which year the id names, and it still refuses. But offering a day that
     * is going to be rejected is a worse conversation than not offering it.
     *
     * Asserted on the calendar rather than on `min`/`max` attributes. The field
     * is no longer `<input type="date">` — it could not be, because no browser
     * shows week numbers in its own picker — so the bounds live where the days
     * are drawn.
     */
    const user = userEvent.setup();
    render(<BreaksPage />);
    fireEvent.click(screen.getByRole("button", { name: "addBreak" }));

    fireEvent.change(screen.getByLabelText("startDate"), {
      target: { value: "2026-08-19" },
    });
    // Each field's calendar button now names the field it belongs to, so two
    // date pickers in one dialog can be told apart by a screen reader.
    await user.click(screen.getByRole("button", { name: "openCalendarFor(startDate)" }));

    // The läsår opens 2026-08-17, so the 16th is the day before it starts. The
    // days carry their whole date as their name — "16" alone said nothing about
    // which month the arrows had wandered into.
    expect(screen.getByRole("button", { name: "16 augusti 2026" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "19 augusti 2026" })).toBeEnabled();
  });
});

describe("Lovlistan medan den inte vet", () => {
  it("shows a skeleton rather than an empty list while the lov are in flight", () => {
    // An empty list is a claim: "this school has no lov". An admin who
    // believes it enters them all a second time.
    state.breaks = pending();
    render(<BreaksPage />);

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("emptyTitle")).toBeNull();
    expect(document.querySelector(".animate-pulse")).not.toBeNull();
  });

  it("says the fetch failed rather than showing an empty list", () => {
    // The harder of the two: a loading gate closes on its own and this does
    // not. `isLoading` is `isPending && isFetching`, so an errored query falls
    // straight through a loading check into the empty state.
    state.breaks = failed();
    render(<BreaksPage />);

    expect(screen.getByText("loadFailed")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("emptyTitle")).toBeNull();
  });

  it("keeps the lov it has read when a refetch fails, and says so above them", () => {
    // Every save invalidates the list; a background read that fails must not
    // take the rows away from an admin working on them.
    state.breaks = { ...state.breaks, isError: true };
    render(<BreaksPage />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("loadFailed");
    expect(alert).toHaveTextContent("refetchFailedHint");
    expect(rowFor("Höstlov")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: "loadFailed" })).toBeNull();
  });

  it("does not tell a school to create a läsår while the list is still loading", () => {
    state.years = pending();
    state.breaks = disabled();
    render(<BreaksPage />);

    expect(screen.queryByText("noYear")).toBeNull();
    expect(document.querySelector(".animate-pulse")).not.toBeNull();
  });

  it("says it once the läsår list has answered and held nothing", () => {
    // The other half of the same gate: a loading check that swallows the real
    // empty state trades a false claim for a skeleton that never resolves.
    state.years = loaded([]);
    state.breaks = disabled();
    render(<BreaksPage />);

    expect(screen.getByText("noYear")).toBeTruthy();
    expect(document.querySelector(".animate-pulse")).toBeNull();
    // And there is nothing to add a lov to — only the way to where a year is made.
    expect(screen.getByRole("button", { name: "addBreak" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "toYears" }).getAttribute("href")).toBe("/admin/years");
  });

  it("says what an empty list MEANS for the timplan", () => {
    // "Inget här ännu" alone is neutral, and this state is not: with no lov
    // entered, the timplan counts every calendar week as taught and reads
    // 8-10 weeks high across a Swedish läsår. The page has the only chance to
    // say so.
    state.breaks = loaded([]);
    render(<BreaksPage />);

    // A title that says what is missing, not the generic "Inget här ännu".
    expect(screen.getByText("emptyTitle")).toBeTruthy();
    const meaning = screen.getByText("empty");
    // And the half that matters at this page's 7:1, not EmptyState's muted default.
    expect(meaning.className).toContain("text-foreground");
    expect(meaning.className).not.toContain("text-muted-foreground");
  });
});

describe("Tillgodoräknad tid", () => {
  it("lists the year's decisions by date, with subject and scope in words", () => {
    credits.rows = [FRILUFTSDAG, TEMADAG];
    render(<BreaksPage />);
    const section = screen.getByRole("region", { name: "credits.title" });
    const rows = within(section).getAllByRole("row").slice(1);
    expect(rows.map((row) => [...row.querySelectorAll("td")].slice(0, 6).map((cell) => cell.textContent))).toEqual([
      ["2026-10-02", "Temadag", "120", "credits.subjectNoneShort", "7A", ""],
      ["2026-10-27", "Friluftsdag", "300", "Idrott och hälsa", "gradeRange(7|9)", "Rektor 2026-09-01"],
    ]);
  });

  it("says the decisions could not be read rather than that there are none", () => {
    credits.rows = undefined;
    credits.failed = true;
    render(<BreaksPage />);
    const section = screen.getByRole("region", { name: "credits.title" });
    expect(within(section).getByRole("alert")).toHaveTextContent("credits.loadFailed");
    expect(within(section).queryByText("credits.empty")).toBeNull();
  });

  it("keeps the decisions it has read when a refetch fails, and says so above them", () => {
    credits.rows = [FRILUFTSDAG];
    credits.failed = true;
    render(<BreaksPage />);
    const section = screen.getByRole("region", { name: "credits.title" });
    const alert = within(section).getByRole("alert");
    expect(alert).toHaveTextContent("credits.refetchFailed");
    expect(alert).toHaveTextContent("refetchFailedHint");
    expect(within(section).getByText("Friluftsdag")).toBeTruthy();
  });

  it("says under a lov what its day counts as, and nothing under the others", () => {
    credits.rows = [FRILUFTSDAG, TEMADAG];
    render(<BreaksPage />);
    expect(rowFor("Höstlov")).toHaveTextContent("credits.countsAs(300|Idrott och hälsa|gradeRange(7|9))");
    expect(rowFor("Påsklov")).not.toHaveTextContent("credits.countsAs");
  });

  it("says a credit without a subject under its lov in a sentence's words, not the dialog's choice", () => {
    credits.rows = [{ ...TEMADAG, id: "c-lov", date: "2026-10-28", studentGroupId: null }];
    render(<BreaksPage />);
    expect(rowFor("Höstlov")).toHaveTextContent("credits.countsAs(120|credits.subjectNoneInline|");
    expect(rowFor("Höstlov")).not.toHaveTextContent("credits.subjectNone|");
  });

  it("warns that lessons count too when the lov that day does not close the credit's whole scope", async () => {
    // Studiedagen closes åk 0–6 only. A whole-school credit on it reaches åk
    // 7–9, who had lessons that day: said before the save.
    const user = userEvent.setup();
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "credits.addForDayNamed(Studiedag)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("date")).toHaveValue("2027-01-08");
    expect(within(dialog).getByText("overlapHint")).toBeInTheDocument();
  });

  it("greets a dialog opened on a lov's day with no error, and ties a field's problem to that field", async () => {
    const user = userEvent.setup();
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "credits.addForDayNamed(Höstlov)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/^errors\./)).not.toBeInTheDocument();
    const minutes = within(dialog).getByLabelText("minutes");
    fireEvent.change(minutes, { target: { value: "0" } });
    expect(minutes).toHaveAttribute("aria-invalid", "true");
    const ids = (minutes.getAttribute("aria-describedby") ?? "").split(" ");
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual(["minutesHint", "errors.minutes"]);
  });

  it("says a dialog that did not load in a toast, keeps the page, and loads it afresh on the next open", async () => {
    const { toast } = await import("sonner");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    dialogLoad.fails = true;
    try {
      const user = userEvent.setup();
      render(<BreaksPage />);
      await user.click(screen.getByRole("button", { name: "credits.add" }));
      // The chunk's own English error never reaches the admin: the toast says
      // in the product's words that nothing changed and to try again.
      expect(toast.error).toHaveBeenCalledWith("formLoadFailed");
      expect(toast.error).not.toHaveBeenCalledWith("Loading chunk failed");
      expect(screen.getByRole("region", { name: "credits.title" })).toBeInTheDocument();
      dialogLoad.fails = false;
      await user.click(screen.getByRole("button", { name: "credits.add" }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    } finally {
      dialogLoad.fails = false;
      quiet.mockRestore();
    }
  });

  it("says an empty list plainly, and still offers to add a decision", () => {
    render(<BreaksPage />);
    const section = screen.getByRole("region", { name: "credits.title" });
    expect(within(section).getByText("credits.empty")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "credits.add" })).toBeInTheDocument();
  });

  it("opens the dialog on a lov's day from the lov's own row, named and dated", async () => {
    const user = userEvent.setup();
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "credits.addForDayNamed(Höstlov)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("name")).toHaveValue("Höstlov");
    expect(within(dialog).getByLabelText("date")).toHaveValue("2026-10-26");
    // Inside a lov: no lessons that day to count twice.
    expect(within(dialog).queryByText("overlapHint")).not.toBeInTheDocument();
  });

  it("refuses to send what the table would refuse, and says why", async () => {
    const user = userEvent.setup();
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "credits.add" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("name"), { target: { value: "\t\u00a0" } });
    fireEvent.change(within(dialog).getByLabelText("date"), { target: { value: "2026-10-02" } });
    fireEvent.change(within(dialog).getByLabelText("minutes"), { target: { value: "601" } });
    expect(within(dialog).getByText("errors.nameBlank")).toBeInTheDocument();
    expect(within(dialog).getByText("errors.minutes")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "save" })).toBeDisabled();
    // An ordinary Friday: lessons held that day count as well, said before the save.
    expect(within(dialog).getByText("overlapHint")).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("name"), { target: { value: "x".repeat(81) } });
    expect(within(dialog).getByText("errors.nameLong")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("date"), { target: { value: "2027-06-14" } });
    expect(within(dialog).getByText("errors.dateOutsideYear")).toBeInTheDocument();
  });

  it("sends the whole scope triple and a trimmed name, and shows the server's own refusal", async () => {
    credits.create.mockRejectedValueOnce(new Error("studentGroupId: gruppen hör till ett annat läsår."));
    const user = userEvent.setup();
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "credits.add" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("name"), { target: { value: "  Friluftsdag " } });
    fireEvent.change(within(dialog).getByLabelText("date"), { target: { value: "2026-10-27" } });
    fireEvent.change(within(dialog).getByLabelText("minutes"), { target: { value: "300" } });
    await user.click(within(dialog).getByRole("button", { name: "save" }));
    expect(credits.create).toHaveBeenCalledWith({
      academicYearId: "y1",
      name: "Friluftsdag",
      date: "2026-10-27",
      minutes: 300,
      subjectId: null,
      studentGroupId: null,
      minGradeLevel: null,
      maxGradeLevel: null,
      note: null,
    });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("studentGroupId: gruppen hör till ett annat läsår.");
  });

  it("edits a decision in place, sending its id and the scope it now has", async () => {
    credits.rows = [FRILUFTSDAG];
    const user = userEvent.setup();
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Friluftsdag)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("minutes")).toHaveValue("300");
    fireEvent.change(within(dialog).getByLabelText("minutes"), { target: { value: "240" } });
    await user.click(within(dialog).getByRole("button", { name: "save" }));
    expect(credits.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c-fril", minutes: 240, minGradeLevel: 7, maxGradeLevel: 9, studentGroupId: null }),
    );
  });

  it("says on the delete confirm that the time stops counting, and deletes on confirm", async () => {
    credits.rows = [TEMADAG];
    const user = userEvent.setup();
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "deleteNamed(Temadag)" }));
    const confirm = await screen.findByRole("dialog");
    expect(within(confirm).getByText("credits.deleteBody")).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "delete" }));
    expect(credits.remove).toHaveBeenCalledWith("c-tema");
  });
});

describe("Lov och tillgodoräknad tid under Läsbehörighet", () => {
  // The (app) layout's readOnlyStyle hides [data-writes~="AREA"] from a
  // profile that does not write AREA. A lov writes planering and the
  // calendar's drift (school-breaks.controller.ts @Area('PLANERING',
  // 'DRIFT')); a credit is drift's (timplan-credits.controller.ts @Area).
  const writes = (element: HTMLElement) => element.closest("[data-writes]")?.getAttribute("data-writes");

  it("marks a lov's writes with both areas and a credit's with drift", () => {
    credits.rows = [FRILUFTSDAG];
    render(<BreaksPage />);
    expect(writes(screen.getByRole("button", { name: "addBreak" }))).toBe("PLANERING DRIFT");
    expect(writes(screen.getByRole("button", { name: "editNamed(Höstlov)" }))).toBe("PLANERING DRIFT");
    expect(writes(screen.getByRole("button", { name: "deleteNamed(Höstlov)" }))).toBe("PLANERING DRIFT");
    expect(writes(screen.getByRole("button", { name: "credits.addForDayNamed(Höstlov)" }))).toBe("DRIFT");
    expect(writes(screen.getByRole("button", { name: "credits.add" }))).toBe("DRIFT");
    expect(writes(screen.getByRole("button", { name: "editNamed(Friluftsdag)" }))).toBe("DRIFT");
    expect(writes(screen.getByRole("button", { name: "deleteNamed(Friluftsdag)" }))).toBe("DRIFT");
    expect(writes(screen.getByRole("combobox", { name: "yearLabel" }))).toBeUndefined();
  });
});

describe("Skolans kalender", () => {
  beforeEach(() => {
    state = freshState();
    calendar.apply.mockReset();
  });

  it("is offered beside Lägg till lov, and opens the dialog for the year on the page", async () => {
    const user = userEvent.setup();
    render(<BreaksPage />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "calendar.open" }));
    // The chunk is fetched on this first open.
    const dialog = await screen.findByRole("dialog", {}, { timeout: 10_000 });
    expect(within(dialog).getByText("title")).toBeInTheDocument();
    // The year the page shows, by name, in the description.
    expect(within(dialog).getByText("description(2026/2027)")).toBeInTheDocument();
  }, 20_000);

  it("is what a year with no lov is offered, in the place of the empty list", () => {
    state = { ...freshState(), breaks: loaded<BreakFixture[]>([]) };
    render(<BreaksPage />);
    // One in the header, one where the list would be.
    expect(screen.getAllByRole("button", { name: "calendar.open" })).toHaveLength(2);
  });

  it("says in the live region how many lov were made and moved and how many lessons that took, from the answer", async () => {
    const user = userEvent.setup();
    calendar.apply.mockResolvedValue({ dryRun: false, created: 6, updated: 1, unchanged: 1, removedCalendarLessons: 42, items: [] });
    render(<BreaksPage />);
    await user.click(screen.getByRole("button", { name: "calendar.open" }));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 10_000 });
    await user.click(await within(dialog).findByRole("button", { name: /^save/ }));
    await waitFor(() => expect(notice()).toHaveTextContent("calendar.savedNotice(6|1|42)"));
  }, 20_000);
});
