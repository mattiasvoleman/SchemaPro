import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { NationalSubject, Subject } from "@/lib/types";
import SubjectsPage from "./page";

/**
 * What this file guards: WHICH NATIONAL CELL A SCHOOL SUBJECT FEEDS, AND
 * WHETHER IT IS TEACHING TIME AT ALL.
 *
 * Every timplan sum downstream filters on these two fields. A dialog that
 * sends the sentinel instead of null, forgets the flag, or opens an edit on
 * "Utanför timplanen" for a mapped subject would look exactly like one that
 * works — and the first symptom would be a coverage page saying matematik is
 * 400 hours short.
 */

const createMock = vi.fn();
const updateMock = vi.fn();

const state = vi.hoisted(() => ({
  subjects: [] as unknown[],
  national: undefined as { subjects: unknown[]; versions: unknown[] } | undefined,
  nationalError: false,
  // The active year's timplan and grundschema, for the ämnesfördelning's list
  // of what the timetable already breaks; read only while the dialog shows it.
  requirements: [] as unknown[],
  lessons: [] as unknown[],
  groups: [] as unknown[],
  yearsRead: [] as Array<string | null>,
}));

vi.mock("@/lib/queries", () => ({
  useSubjects: () => ({ data: state.subjects, isLoading: false }),
  useRoomTypes: () => ({ data: [] }),
  useRoomTypeActions: () => ({ create: { mutateAsync: vi.fn(), isPending: false } }),
  useNationalTimplans: () => ({ data: state.national, isError: state.nationalError }),
  useCrudMutations: () => ({
    create: { mutateAsync: createMock, isPending: false },
    update: { mutateAsync: updateMock, isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
  }),
  useActiveYear: () => ({ activeYear: { id: "y-1", isActive: true } }),
  useRequirements: (yearId: string | null) => {
    state.yearsRead.push(yearId);
    return { data: yearId ? state.requirements : undefined };
  },
  useMasterLessons: (yearId: string | null) => ({ data: yearId ? state.lessons : undefined }),
  useGroups: () => ({ data: state.groups }),
}));

// The CSV buttons bring the import machinery and its own queries; neither has
// anything to do with the mapping.
vi.mock("@/components/import/csv-import-dialog", () => ({ CsvImportDialog: () => null }));
vi.mock("@/components/import/csv-export-button", () => ({ CsvExportButton: () => null }));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join("|")})` : key,
}));

const national = (
  code: string,
  name: string,
  parentCode: string | null = null,
  isGroup = false,
): NationalSubject => ({ code, name, parentCode, isGroup });

/** A slice of the seeded statute, out of order so grouping is what sorts it. */
const NATIONAL: NationalSubject[] = [
  national("KE", "Kemi", "NO"),
  national("MA", "Matematik"),
  national("SO", "Samhällsorienterande ämnen", null, true),
  national("BI", "Biologi", "NO"),
  national("NO", "Naturorienterande ämnen", null, true),
  national("HI", "Historia", "SO"),
  national("BL", "Bild"),
  national("FY", "Fysik", "NO"),
];

const subject = (
  id: string,
  name: string,
  nationalCode: string | null,
  countsTowardTimplan = true,
): Subject => ({
  id,
  name,
  code: null,
  color: null,
  requiredRoomTypeId: null,
  nationalCode,
  countsTowardTimplan,
});

beforeEach(() => {
  createMock.mockReset().mockResolvedValue({});
  updateMock.mockReset().mockResolvedValue({});
  state.subjects = [];
  state.national = { subjects: NATIONAL, versions: [] };
  state.nationalError = false;
  state.requirements = [];
  state.lessons = [];
  state.groups = [];
  state.yearsRead = [];
});

/** The Nationell ämneskod cell of the row naming the subject. */
const nationalCellOf = (name: string) => {
  const row = screen
    .getAllByRole("row")
    .find((candidate) => within(candidate).queryAllByRole("cell")[0]?.textContent === name)!;
  return within(row).getAllByRole("cell")[2]!;
};

const openCreate = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getAllByRole("button", { name: "addSubject" })[0]!);
};

const nationalPicker = () => screen.getByRole("combobox", { name: "nationalCode" });
const teachingSwitch = () => screen.getByRole("switch", { name: "countsTowardTimplan" });

describe("the Nationell ämneskod column", () => {
  it("shows the code as a badge, a dash for a subject outside the timplan", () => {
    state.subjects = [subject("s-1", "Matematik", "MA"), subject("s-2", "Mentorstid", null)];
    render(<SubjectsPage />);

    expect(screen.getByRole("columnheader", { name: "nationalCode" })).toBeInTheDocument();
    expect(nationalCellOf("Matematik")).toHaveTextContent("MA");
    expect(nationalCellOf("Mentorstid")).toHaveTextContent("—");
  });

  it("flags only the subjects that are not teaching time", () => {
    state.subjects = [
      subject("s-1", "Matematik", "MA"),
      subject("s-2", "Mentorstid", null, false),
      subject("s-3", "Resurs", "MA", false),
    ];
    render(<SubjectsPage />);

    expect(nationalCellOf("Matematik")).not.toHaveTextContent("notTeachingTime");
    expect(nationalCellOf("Mentorstid")).toHaveTextContent("notTeachingTime");
    // Mapped AND excluded is a legal pair: the badge says both.
    expect(nationalCellOf("Resurs")).toHaveTextContent("MA");
    expect(nationalCellOf("Resurs")).toHaveTextContent("notTeachingTime");
  });

  it("names the statute's subject on hover, so the code is not the only clue", () => {
    state.subjects = [subject("s-1", "Matte", "MA")];
    render(<SubjectsPage />);

    expect(within(nationalCellOf("Matte")).getByText("MA")).toHaveAttribute("title", "Matematik");
  });
});

describe("the Nationell ämneskod picker", () => {
  it("lists the null option, the flat subjects, and one group per ämnesgrupp with the group pickable", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.click(nationalPicker());

    // Null option first, then the flat subjects in Swedish order.
    const options = await screen.findAllByRole("option");
    expect(options.slice(0, 3).map((option) => option.textContent)).toEqual([
      "nationalCodeNone",
      "Bild (BL)",
      "Matematik (MA)",
    ]);

    // NO: the group itself is an option — lågstadiet maps to it — and then
    // its children, each exactly once.
    const no = screen.getByRole("group", { name: "Naturorienterande ämnen" });
    expect(within(no).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Naturorienterande ämnen (NO)",
      "Biologi (BI)",
      "Fysik (FY)",
      "Kemi (KE)",
    ]);
    const so = screen.getByRole("group", { name: "Samhällsorienterande ämnen" });
    expect(within(so).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Samhällsorienterande ämnen (SO)",
      "Historia (HI)",
    ]);
    expect(screen.getAllByRole("option", { name: "Kemi (KE)" })).toHaveLength(1);
  });

  it("sends null for a new subject left outside the timplan, with the flag on", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);

    expect(nationalPicker()).toHaveTextContent("nationalCodeNone");
    expect(teachingSwitch()).toBeChecked();

    await user.type(screen.getByLabelText("name"), "Mentorstid");
    await user.click(screen.getByRole("button", { name: "save" }));

    // null, not the sentinel and not an absent key: "Utanför timplanen" is a
    // decision the API must hear, and true is what the column defaults to.
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Mentorstid", nationalCode: null, countsTowardTimplan: true }),
    );
  });

  it("sends the chosen code, a child of a group included", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);

    await user.type(screen.getByLabelText("name"), "Kemi");
    await user.click(nationalPicker());
    await user.click(await screen.findByRole("option", { name: "Kemi (KE)" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ nationalCode: "KE" }));
  });

  it("lets the group itself be the code", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);

    await user.type(screen.getByLabelText("name"), "NO");
    await user.click(nationalPicker());
    await user.click(await screen.findByRole("option", { name: "Naturorienterande ämnen (NO)" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ nationalCode: "NO" }));
  });

  it("opens an edit on the subject's own code and flag, and clearing the code sends null", async () => {
    state.subjects = [subject("s-1", "Mentorstid", "MA", false)];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Mentorstid)" }));

    expect(nationalPicker()).toHaveTextContent("Matematik (MA)");
    expect(teachingSwitch()).not.toBeChecked();

    await user.click(nationalPicker());
    await user.click(await screen.findByRole("option", { name: "nationalCodeNone" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-1", nationalCode: null, countsTowardTimplan: false }),
    );
  });

  it("shows the stored code even while the statute list is unavailable, and says so", async () => {
    // The gateway was unreachable: the picker cannot offer the list, but an
    // edit must still show what IS stored rather than an empty field that
    // looks like "outside the timplan".
    state.national = undefined;
    state.nationalError = true;
    state.subjects = [subject("s-1", "Matematik", "MA")];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Matematik)" }));

    expect(nationalPicker()).toHaveTextContent("MA");
    expect(screen.getByText("nationalCodeUnavailable")).toBeInTheDocument();
    expect(screen.queryByText("nationalCodeHint")).not.toBeInTheDocument();

    // Saving without touching the picker keeps the mapping.
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ nationalCode: "MA" }));
  });
});

/*
 * Behörighet som i ett annat ämne ("SO WS" -> "SO"). The field is one pick among the school's other
 * subjects; the gateway refuses a chain or a subject pointed at itself, but the form does not offer
 * either, and says why a source cannot take a pointer of its own.
 */
describe("the Behörighet som i ämnet field", () => {
  const withPointer = (id: string, name: string, source: string | null): Subject => ({
    ...subject(id, name, null),
    qualificationSubjectId: source,
  });
  const sourcePicker = () => screen.getByRole("combobox", { name: /^qualificationSource/ });

  it("starts a new subject on its own behörighet, and sends no pointer when none is chosen", async () => {
    state.subjects = [subject("s-so", "SO", null)];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);

    expect(sourcePicker()).toHaveTextContent("qualificationOwn");
    await user.type(screen.getByLabelText("name"), "Resurs");
    await user.click(screen.getByRole("button", { name: "save" }));

    // Not the sentinel, and no key at all: a save that does not touch the field reaches an API from before it.
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0]![0]).not.toHaveProperty("qualificationSubjectId");
  });

  it("offers the school's other subjects that take their behörighet from none, and sends the chosen one", async () => {
    state.subjects = [subject("s-so", "SO", null), withPointer("s-ws", "SO WS", "s-so"), subject("s-ma", "Matematik", "MA")];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.type(screen.getByLabelText("name"), "SO arbetspass");

    await user.click(sourcePicker());
    // Own behörighet first, then the two that inherit nothing: SO WS inherits, so it is no source (one level).
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(
      expect.arrayContaining(["qualificationOwn", "SO", "Matematik"]),
    );
    expect(screen.queryByRole("option", { name: "SO WS" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "SO" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ name: "SO arbetspass", qualificationSubjectId: "s-so" }));
  });

  it("opens on the stored source, never offers the subject itself, and sends null when it goes back to its own", async () => {
    state.subjects = [subject("s-so", "SO", null), withPointer("s-ws", "SO WS", "s-so")];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(SO WS)" }));

    expect(sourcePicker()).toHaveTextContent("SO");
    expect(sourcePicker()).toBeEnabled();
    await user.click(sourcePicker());
    expect(screen.queryByRole("option", { name: "SO WS" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "qualificationOwn" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: "s-ws", qualificationSubjectId: null }));
  });

  it("sends no pointer on a save that leaves the field as it was", async () => {
    state.subjects = [subject("s-so", "SO", null), withPointer("s-ws", "SO WS", "s-so")];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(SO WS)" }));
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.calls[0]![0]).not.toHaveProperty("qualificationSubjectId");
  });

  it("locks the field of a subject that others take their behörighet from, and names them", async () => {
    state.subjects = [subject("s-so", "SO", null), withPointer("s-ws", "SO WS", "s-so"), withPointer("s-f", "SO fördjupning", "s-so")];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(SO)" }));

    expect(sourcePicker()).toBeDisabled();
    expect(screen.getByText("qualificationSourceLocked(SO WS, SO fördjupning)")).toBeInTheDocument();
    expect(screen.queryByText("qualificationSourceHint")).not.toBeInTheDocument();
  });

  it("says in the table which subject a row takes its behörighet from, and nothing on a row that takes none", () => {
    state.subjects = [subject("s-so", "SO", null), withPointer("s-ws", "SO WS", "s-so")];
    render(<SubjectsPage />);

    const rowOf = (name: string) =>
      screen.getAllByRole("row").find((candidate) => within(candidate).queryAllByRole("cell")[0]?.textContent?.startsWith(name))!;
    expect(within(rowOf("SO WS")).getAllByRole("cell")[0]).toHaveTextContent("qualificationLike(SO)");
    expect(within(rowOf("SO")).getAllByRole("cell")[0]).not.toHaveTextContent("qualificationLike");
  });
});

describe("the Räknas som undervisningstid switch", () => {
  it("is on by default and sends false once turned off", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);

    expect(teachingSwitch()).toBeChecked();
    expect(screen.getByText("countsTowardTimplanHint")).toBeInTheDocument();

    await user.type(screen.getByLabelText("name"), "Resurs");
    await user.click(teachingSwitch());
    expect(teachingSwitch()).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Resurs", countsTowardTimplan: false }),
    );
  });

  it("starts a new subject on true again after editing one that was off", async () => {
    // Form state must not leak from the last edit: a Mentorstid edit followed
    // by "Lägg till ämne" would otherwise quietly create a subject that no
    // timplan sum ever counts.
    state.subjects = [subject("s-1", "Mentorstid", null, false)];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Mentorstid)" }));
    expect(teachingSwitch()).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "cancel" }));

    await openCreate(user);
    expect(teachingSwitch()).toBeChecked();
    expect(nationalPicker()).toHaveTextContent("nationalCodeNone");
  });
});

describe("the dialog's and the rows' accessible names", () => {
  it("names the room-type picker by its label, and each row's buttons by the subject", async () => {
    // Walk-through 2026-10-07: the picker had no name at all, and a screen
    // reader heard "Redigera, Ta bort" twenty times with no subject.
    state.subjects = [subject("s-1", "Matematik", "MA"), subject("s-2", "Bild", "BL")];
    const user = userEvent.setup();
    render(<SubjectsPage />);

    expect(screen.getByRole("button", { name: "editNamed(Matematik)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "deleteNamed(Bild)" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "editNamed(Matematik)" }));
    expect(screen.getByRole("combobox", { name: "requiredRoomType (optional)" })).toBeInTheDocument();
    // The text fields were already named by their labels (input.labels in
    // Chrome); the walk-through's tree printed the placeholder. Held here.
    expect(screen.getByRole("textbox", { name: "name" })).toHaveValue("Matematik");
    expect(screen.getByRole("textbox", { name: "code (optional)" })).toBeInTheDocument();
  });
});

describe("the national code the school's own code already is", () => {
  const coded = (id: string, name: string, code: string): Subject => ({ ...subject(id, name, null), code });

  it("is offered on an unmapped subject whose code is a national one, and never saved unasked", async () => {
    // Local stack and production 2026-10-07: Matematik "MA", Engelska "EN",
    // Svenska "SV" — every national code empty.
    state.subjects = [coded("s-1", "Matematik", "MA")];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Matematik)" }));

    expect(screen.getByRole("button", { name: "nationalCodeSuggestion(MA|Matematik)" })).toBeInTheDocument();
    expect(nationalPicker()).toHaveTextContent("nationalCodeNone");

    await user.click(screen.getByRole("button", { name: "save" }));
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: "s-1", nationalCode: null }));
  });

  it("takes a school's SV or SVA for the one national subject SV_SVA", async () => {
    state.national = {
      subjects: [...NATIONAL, national("SV_SVA", "Svenska eller svenska som andraspråk")],
      versions: [],
    };
    state.subjects = [coded("s-1", "Svenska", "SV"), coded("s-2", "Svenska som andraspråk", "SvA")];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Svenska)" }));
    expect(screen.getByText("nationalCodeSuggestion(SV_SVA|Svenska eller svenska som andraspråk)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "cancel" }));
    await user.click(screen.getByRole("button", { name: "editNamed(Svenska som andraspråk)" }));
    await user.click(screen.getByRole("button", { name: "nationalCodeSuggestion(SV_SVA|Svenska eller svenska som andraspråk)" }));
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: "s-2", nationalCode: "SV_SVA" }));
  });

  it("is taken with one click, and then no longer offered", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.type(screen.getByLabelText("name"), "Bild");
    await user.type(screen.getByRole("textbox", { name: "code (optional)" }), "bl");

    await user.click(screen.getByRole("button", { name: /^nationalCodeSuggestion\(BL\|/ }));
    expect(nationalPicker()).toHaveTextContent("Bild (BL)");
    expect(screen.queryByText(/^nationalCodeSuggestion/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "save" }));
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ code: "bl", nationalCode: "BL" }));
  });

  it("is not offered for a code the statute does not have, or a subject already mapped", async () => {
    state.subjects = [coded("s-1", "Programmering", "PRG"), { ...subject("s-2", "Matte", "MA"), code: "MA" }];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Programmering)" }));
    expect(screen.queryByText(/^nationalCodeSuggestion/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "cancel" }));
    await user.click(screen.getByRole("button", { name: "editNamed(Matte)" }));
    expect(screen.queryByText(/^nationalCodeSuggestion/)).not.toBeInTheDocument();
  });
});

describe("a save the gateway's validation refuses", () => {
  it("draws each sentence at the field that holds the property it names, and forgets it when the dialog is opened again", async () => {
    createMock.mockRejectedValue(
      new ApiError(400, "One or more fields failed validation.", undefined, undefined, ["name must be shorter than or equal to 100 characters", "color must be a string"], "POST"),
    );
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.type(screen.getByLabelText("name"), "Svenska");
    await user.click(screen.getByRole("button", { name: "save" }));

    // The test's translator echoes the key; the name's sentence is validationMaxLength with its limit.
    expect(await screen.findByText("ValidationMaxLength(100).")).toBeInTheDocument();
    expect(screen.getByLabelText("name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("color")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("code (optional)")).not.toHaveAttribute("aria-invalid");

    await user.click(screen.getByRole("button", { name: "cancel" }));
    await openCreate(user);
    expect(screen.queryByText("ValidationMaxLength(100).")).not.toBeInTheDocument();
    expect(screen.getByLabelText("name")).not.toHaveAttribute("aria-invalid");
  });

  it("takes back the sentence at the field the reader changed, and no other: one corrected field is not left marked until the next save, and one not touched stays (g427 L-2)", async () => {
    createMock.mockRejectedValue(
      new ApiError(400, "One or more fields failed validation.", undefined, undefined, ["name must be shorter than or equal to 100 characters", "color must be a string"], "POST"),
    );
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.type(screen.getByLabelText("name"), "Svenska");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("ValidationMaxLength(100).")).toBeInTheDocument();
    expect(screen.getByLabelText("color")).toHaveAttribute("aria-invalid", "true");
    await user.type(screen.getByLabelText("name"), "x");
    expect(screen.queryByText("ValidationMaxLength(100).")).not.toBeInTheDocument();
    expect(screen.getByLabelText("name")).not.toHaveAttribute("aria-invalid");
    // The colour was not touched: it is still refused, and still said.
    expect(screen.getByLabelText("color")).toHaveAttribute("aria-invalid", "true");
  });
});

describe("the Faktor field (staffing Fas 3)", () => {
  it("opens on the stored factor, sends a changed one as a number, and 1 for a new subject", async () => {
    state.subjects = [{ ...subject("s-1", "Slöjd", "SL"), loadFactor: 0.8 }];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Slöjd)" }));
    const factor = screen.getByLabelText("loadFactor");
    expect(factor).toHaveValue("0,8");
    await user.clear(factor);
    await user.type(factor, "0,75");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: "s-1", loadFactor: 0.75 }));

    await openCreate(user);
    expect(screen.getByLabelText("loadFactor")).toHaveValue("1");
    await user.type(screen.getByLabelText("name"), "Bild");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ name: "Bild", loadFactor: 1 }));
  });

  it("refuses a factor outside 0,5..3 on the field and keeps Spara disabled", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.type(screen.getByLabelText("name"), "Svenska");
    const factor = screen.getByLabelText("loadFactor");
    await user.clear(factor);
    await user.type(factor, "4");
    expect(screen.getByText("loadFactorInvalid")).toBeInTheDocument();
    expect(factor).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
  });
});

describe("ämnesfördelning", () => {
  const perDay = () => screen.getByLabelText("perDay (optional)");
  const apart = () => screen.getByRole("switch", { name: "notConsecutive" });
  const lesson = (id: string, dayOfWeek: number, extra: Record<string, unknown> = {}) => ({
    id,
    academicYearId: "y-1",
    subjectId: "s-1",
    studentGroupId: "g-7a",
    dayOfWeek,
    isParked: false,
    recurrence: "ALL_WEEKS",
    startDate: null,
    endDate: null,
    extraGroupIds: [],
    ...extra,
  });

  it("sends no rule for a new subject — rules are off until a school sets them", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.type(screen.getByLabelText("name"), "Idrott");
    expect(perDay()).toHaveValue("");
    expect(apart()).not.toBeChecked();

    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Idrott", maxLessonsPerDay: null, minDaysBetween: null }),
    );
  });

  it("opens on the stored rule and sends it back changed, null clearing a half", async () => {
    state.subjects = [{ ...subject("s-1", "Idrott", "IDH"), maxLessonsPerDay: 1, minDaysBetween: 2 }];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Idrott)" }));
    expect(perDay()).toHaveValue("1");
    expect(apart()).toBeChecked();

    await user.clear(perDay());
    await user.type(perDay(), "2");
    await user.click(apart());
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-1", maxLessonsPerDay: 2, minDaysBetween: null }),
    );
  });

  it("keeps a wider rule written elsewhere rather than narrowing it to consecutive days", async () => {
    state.subjects = [{ ...subject("s-1", "Idrott", "IDH"), minDaysBetween: 3 }];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Idrott)" }));
    expect(apart()).toBeChecked();
    expect(screen.getByText("widerHint(3)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ minDaysBetween: 3 }));
  });

  it("refuses a count outside 1..20 on the field and keeps Spara disabled", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);
    await user.type(screen.getByLabelText("name"), "Idrott");
    for (const typed of ["0", "21", "1,5"]) {
      await user.clear(perDay());
      await user.type(perDay(), typed);
      expect(screen.getByText("perDayInvalid")).toBeInTheDocument();
      expect(perDay()).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    }
  });

  it("counts a lesson read with another class for that class's post too (samläsning)", async () => {
    state.subjects = [subject("s-1", "Idrott", "IDH")];
    state.groups = [{ id: "g-7a", name: "7A" }];
    state.requirements = [{ id: "r-7a", subjectId: "s-1", studentGroupId: "g-7a", ownDistribution: false }];
    // 7A's own lesson, and 8A's on the same Monday that 7A is read with.
    state.lessons = [lesson("l-1", 1), lesson("l-2", 1, { studentGroupId: "g-8a", extraGroupIds: ["g-7a"] })];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Idrott)" }));
    await user.type(perDay(), "1");

    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["breachPerDay(cellLabel(Idrott|7A)|2|1)"]);
  });

  it("lists what the grundschema already breaks under the rule as typed, and reads nothing before", async () => {
    // Two idrott lessons on one Monday for 7A, placed by hand. 8A's row has a
    // rule of its own, so the subject's rule says nothing about it.
    state.subjects = [subject("s-1", "Idrott", "IDH")];
    state.groups = [
      { id: "g-7a", name: "7A" },
      { id: "g-8a", name: "8A" },
    ];
    state.requirements = [
      { id: "r-7a", subjectId: "s-1", studentGroupId: "g-7a", ownDistribution: false },
      { id: "r-8a", subjectId: "s-1", studentGroupId: "g-8a", ownDistribution: true },
    ];
    state.lessons = [
      lesson("l-1", 1),
      lesson("l-2", 1),
      lesson("l-3", 2, { studentGroupId: "g-8a" }),
      lesson("l-4", 2, { studentGroupId: "g-8a" }),
      // On the tray: occupies nothing, breaks nothing.
      lesson("l-5", 3, { isParked: true }),
      lesson("l-6", 3),
    ];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Idrott)" }));
    expect(screen.queryByText("breachesTitle")).not.toBeInTheDocument();
    expect(state.yearsRead).toEqual([]);

    await user.type(perDay(), "1");

    expect(screen.getByText("breachesTitle")).toBeInTheDocument();
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["breachPerDay(cellLabel(Idrott|7A)|2|1)"]);

    await user.click(apart());
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "breachPerDay(cellLabel(Idrott|7A)|2|1)",
    ]);
    // Monday and Wednesday are not consecutive; a Tuesday lesson would be.
    state.lessons = [...state.lessons, lesson("l-7", 2)];
    await user.clear(perDay());
    await user.type(perDay(), "2");
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "breachApart(cellLabel(Idrott|7A)|1|2)",
      "breachApart(cellLabel(Idrott|7A)|2|3)",
    ]);
  });
});

describe("Placeringsregler: Inte första och Inte sista lektionen på dagen", () => {
  const notFirst = () => screen.getByRole("checkbox", { name: "subject.notFirst" });
  const notLast = () => screen.getByRole("checkbox", { name: "subject.notLast" });

  it("offers two unticked boxes with their explanation, and sends neither for a new subject", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);

    expect(notFirst()).not.toBeChecked();
    expect(notLast()).not.toBeChecked();
    // The sentence that says the rule is switched on under Skolregler is the
    // boxes' description, so a screen reader reads it with them.
    expect(screen.getByText("subject.hint")).toHaveAttribute("id", "subject-placement-hint");
    expect(notFirst()).toHaveAccessibleDescription("subject.hint");
    expect(notLast()).toHaveAccessibleDescription("subject.hint");

    await user.type(screen.getByLabelText("name"), "Idrott");
    await user.click(screen.getByRole("button", { name: "save" }));

    // False is what the column holds; leaving the keys out keeps the save
    // working against an API from before the rule (it refuses unknown keys).
    const sent = createMock.mock.calls[0]![0];
    expect(sent).not.toHaveProperty("notFirstInDay");
    expect(sent).not.toHaveProperty("notLastInDay");
  });

  it("sends true for the box that is ticked, and only that one", async () => {
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await openCreate(user);

    await user.type(screen.getByLabelText("name"), "Idrott");
    await user.click(notLast());
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ name: "Idrott", notLastInDay: true }));
    expect(createMock.mock.calls[0]![0]).not.toHaveProperty("notFirstInDay");
  });

  it("opens on the stored markings and sends false for one that is cleared", async () => {
    state.subjects = [{ ...subject("s-1", "Idrott", "IDH"), notFirstInDay: true, notLastInDay: true }];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Idrott)" }));

    expect(notFirst()).toBeChecked();
    expect(notLast()).toBeChecked();

    await user.click(notFirst());
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: "s-1", notFirstInDay: false }));
    expect(updateMock.mock.calls[0]![0]).not.toHaveProperty("notLastInDay");
  });

  it("saves an unrelated edit of a marked subject without touching the markings", async () => {
    state.subjects = [{ ...subject("s-1", "Idrott", "IDH"), notFirstInDay: true }];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Idrott)" }));
    await user.type(screen.getByLabelText("name"), "!");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock.mock.calls[0]![0]).not.toHaveProperty("notFirstInDay");
    expect(updateMock.mock.calls[0]![0]).not.toHaveProperty("notLastInDay");
  });

  it("starts a new subject unticked again after editing a marked one", async () => {
    state.subjects = [{ ...subject("s-1", "Idrott", "IDH"), notFirstInDay: true }];
    const user = userEvent.setup();
    render(<SubjectsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Idrott)" }));
    expect(notFirst()).toBeChecked();
    await user.click(screen.getByRole("button", { name: "cancel" }));

    await openCreate(user);
    expect(notFirst()).not.toBeChecked();
  });
});

describe("Läsbehörighet: the controls that write are marked with planering", () => {
  // The (app) layout's readOnlyStyle hides [data-writes~="PLANERING"] from a
  // profile that does not write it; the subjects controller's @Area.
  const writes = (element: HTMLElement) => element.closest("[data-writes]")?.getAttribute("data-writes");

  it("marks Lägg till, Importera and each row's actions", () => {
    state.subjects = [subject("s-1", "Matematik", "MA")];
    render(<SubjectsPage />);
    expect(screen.getByRole("button", { name: "addSubject" })).toHaveAttribute("data-writes", "PLANERING");
    expect(screen.getByRole("button", { name: "button" })).toHaveAttribute("data-writes", "PLANERING");
    expect(writes(screen.getByRole("button", { name: "editNamed(Matematik)" }))).toBe("PLANERING");
    expect(writes(screen.getByRole("button", { name: "deleteNamed(Matematik)" }))).toBe("PLANERING");
  });

  it("marks the empty state's Lägg till as well as the header's", () => {
    render(<SubjectsPage />);
    const adds = screen.getAllByRole("button", { name: "addSubject" });
    expect(adds).toHaveLength(2);
    for (const add of adds) expect(add).toHaveAttribute("data-writes", "PLANERING");
  });
});
