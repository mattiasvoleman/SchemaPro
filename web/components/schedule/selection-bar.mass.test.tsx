import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MASS_EDIT_CAPS, MASS_EDIT_MAX_LOCK_UNITS } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import type { HistoryEntry, ScheduleHistory } from "@/lib/use-schedule-history";
import { SelectionBar } from "./selection-bar";

/**
 * E5b: the buttons Byt sal, Byt lärare, Parkera, Lås and Lås upp in the selection's bar (Flytta's are selection-bar.shift.test.tsx). Each opens the one dialog for its kind, with the
 * marked lessons (a card's whole block for the locks), and is off, with the reason, for more lessons than the gateway takes; the locks go lesson by lesson, as before, for more than that.
 * The page's undo history is cleared by a shift (the lessons moved under it) and by no other kind.
 */

vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const dialog = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock("./mass-edit-dialog", () => ({
  MassEditDialog: (props: Record<string, unknown>) => {
    dialog.props = props;
    return <div data-testid="mass-dialog" data-open={String(props["open"])} data-kind={String(props["kind"])} />;
  },
}));

const lesson = (id: string, overrides: Partial<MasterLesson> = {}): MasterLesson => ({
  id,
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 2,
  startTime: "08:00:00",
  endTime: "09:00:00",
  isLocked: false,
  isParked: false,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
  ...overrides,
});
const many = (count: number, over: Partial<MasterLesson> = {}) => Array.from({ length: count }, (_, index) => lesson(`l${index}`, over));

function draw(marked: MasterLesson[], whole: MasterLesson[] = marked) {
  const clear = vi.fn();
  const pushed: HistoryEntry[] = [];
  const view = render(
    <SelectionBar
      shown
      selectedLessons={(block) => (block ? whole : marked)}
      deleteLesson={{ mutateAsync: vi.fn() } as never}
      createLesson={{ mutateAsync: vi.fn() } as never}
      history={{ push: (entry: HistoryEntry) => void pushed.push(entry), clear } as unknown as ScheduleHistory}
      showError={vi.fn()}
      onClear={vi.fn()}
      deleteIcon={null}
    />,
  );
  return { clear, pushed, unmount: () => view.unmount() };
}

beforeEach(() => {
  dialog.props = null;
});

describe("the buttons of the kinds that are one request", () => {
  it.each([
    ["Byt sal", "room"],
    ["Byt lärare", "teacher"],
    ["Parkera", "park"],
    ["Lås", "lock"],
    ["Lås upp", "unlock"],
    ["Flytta", "shift"],
  ])("%s opens the dialog for %s, with the marked lessons, and nothing is fetched before it is pressed", async (name, kind) => {
    draw([lesson("a"), lesson("b")]);
    expect(screen.queryByTestId("mass-dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name }));
    const shown = await screen.findByTestId("mass-dialog");
    expect(shown).toHaveAttribute("data-kind", kind);
    expect(shown).toHaveAttribute("data-open", "true");
    expect((dialog.props!["lessons"] as MasterLesson[]).map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("gives Lås and Lås upp the whole block of a card, which can be more lessons than are marked, and the other kinds the marked ones", async () => {
    const marked = [lesson("card")];
    const whole = [lesson("card"), lesson("half"), lesson("other")];
    draw(marked, whole);
    fireEvent.click(screen.getByRole("button", { name: "Lås" }));
    await screen.findByTestId("mass-dialog");
    expect((dialog.props!["lessons"] as MasterLesson[]).map((entry) => entry.id)).toEqual(["card", "half", "other"]);
    fireEvent.click(screen.getByRole("button", { name: "Parkera" }));
    await vi.waitFor(() => expect(dialog.props!["kind"]).toBe("park"));
    expect((dialog.props!["lessons"] as MasterLesson[]).map((entry) => entry.id)).toEqual(["card"]);
  });

  it("is on for as many lessons as each kind takes: a lesson costs what its published lessons cost, and the gateway holds each kind to its own number", () => {
    draw(many(MASS_EDIT_CAPS.teacher));
    for (const name of ["Flytta", "Byt sal", "Byt lärare", "Parkera", "Lås", "Lås upp"]) expect(screen.getByRole("button", { name })).toBeEnabled();
    expect(screen.queryByText(/gäller högst/)).not.toBeInTheDocument();
  });

  it("is off, kind by kind, for one more lesson than the kind takes, with the reason in text that stays on the bar and that each button points to (a title is a pointer's); the kinds that take the same share a sentence", () => {
    draw(many(MASS_EDIT_CAPS.teacher + 1));
    const teacher = screen.getByText(`Byt lärare gäller högst ${MASS_EDIT_CAPS.teacher} lektioner åt gången. Rensa några först.`);
    expect(teacher).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "Byt lärare" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Byt lärare" })).toHaveAccessibleDescription(teacher.textContent!);
    expect(screen.getByRole("button", { name: "Byt lärare" })).not.toHaveAttribute("title");
    // The others take more: they are on, and say nothing.
    for (const name of ["Flytta", "Byt sal", "Parkera", "Lås", "Lås upp"]) expect(screen.getByRole("button", { name })).toBeEnabled();
  });

  it("says one sentence for the kinds that take the same number, and one for the others, when the marked lessons are more than several kinds take", () => {
    draw(many(MASS_EDIT_CAPS.shift + 1));
    // 17: Byt lärare takes 8, Flytta and Parkera 16, and Byt sal 18.
    const both = screen.getByText(`Flytta och Parkera gäller högst ${MASS_EDIT_CAPS.shift} lektioner åt gången. Rensa några först.`);
    const teacher = screen.getByText(`Byt lärare gäller högst ${MASS_EDIT_CAPS.teacher} lektioner åt gången. Rensa några först.`);
    for (const name of ["Flytta", "Parkera"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
      expect(screen.getByRole("button", { name })).toHaveAccessibleDescription(both.textContent!);
    }
    expect(screen.getByRole("button", { name: "Byt lärare" })).toHaveAccessibleDescription(teacher.textContent!);
    expect(screen.getByRole("button", { name: "Byt sal" })).toBeEnabled();
    // Lås and Lås upp count in units: 17 lessons are 17 of the 70.
    expect(screen.getByRole("button", { name: "Lås" })).toBeEnabled();
  });

  it("holds Lås and Lås upp to the units of the gateway, over the card's whole block: 70 plain lessons fit and 71 do not, and says how many it is", () => {
    const view = draw(many(1), many(MASS_EDIT_MAX_LOCK_UNITS));
    expect(screen.getByRole("button", { name: "Lås" })).toBeEnabled();
    view.unmount();
    draw(many(1), many(MASS_EDIT_MAX_LOCK_UNITS + 1));
    const hint = screen.getByText(/^Låset ändras för högst 70 enheter åt gången, och det här är 71: 71 lektioner med korten hela block/);
    expect(screen.getByRole("button", { name: "Lås" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Lås" })).toHaveAccessibleDescription(hint.textContent!);
    // None of them is locked, so Lås upp has nothing to send and costs nothing: the dialog says so. The other buttons are on: one lesson is marked.
    expect(screen.getByRole("button", { name: "Lås upp" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Parkera" })).toBeEnabled();
  });

  it("counts a lesson with an exemption on purpose as two when the lock is taken off, and as one when it is put on: 36 of them cannot be unlocked and can be locked (the undo of an unlock says the exemption again)", () => {
    const exempt = many(36, { isLocked: true, exemptFrom: ["FRAME"] });
    draw(exempt);
    expect(screen.getByRole("button", { name: "Lås upp" })).toBeDisabled();
    expect(screen.getByText(/och det här är 72: 36 lektioner/)).toBeInTheDocument();
    // They are locked already, so Lås has nothing to send and costs nothing.
    expect(screen.getByRole("button", { name: "Lås" })).toBeEnabled();
  });

  it("is given the school's week by the page, and the number of lessons marked, for the dialog", async () => {
    draw([lesson("card")], [lesson("card"), lesson("half")]);
    fireEvent.click(screen.getByRole("button", { name: "Lås" }));
    await screen.findByTestId("mass-dialog");
    expect(dialog.props!["markedCount"]).toBe(1);
    expect((dialog.props!["lessons"] as MasterLesson[]).map((entry) => entry.id)).toEqual(["card", "half"]);
  });

  it("opens the dialog for a lock, and goes lesson by lesson nowhere: the old road is gone, and a lock is one request or none", async () => {
    const { pushed } = draw(many(MASS_EDIT_CAPS.teacher));
    fireEvent.click(screen.getByRole("button", { name: "Lås" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-kind", "lock");
    expect(pushed).toEqual([]);
  });

  it("shuts the dialog of a kind that is judged when the marked lessons grow past what that kind takes while it is open (Byt lärare takes fewer than Flytta)", async () => {
    let marked = many(MASS_EDIT_CAPS.teacher);
    const bar = () => (
      <SelectionBar
        shown
        selectedLessons={() => marked}
        deleteLesson={{} as never}
        createLesson={{} as never}
        history={{ push: vi.fn(), clear: vi.fn() } as unknown as ScheduleHistory}
        showError={vi.fn()}
        onClear={vi.fn()}
        deleteIcon={null}
      />
    );
    const view = render(bar());
    fireEvent.click(screen.getByRole("button", { name: "Byt lärare" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    // One more than a change of teacher takes, which a shift takes: the dialog of the teacher is shut, and does not open again when the selection is small again.
    marked = many(MASS_EDIT_CAPS.teacher + 1);
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
    marked = many(MASS_EDIT_CAPS.teacher);
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
  });

  it("shuts the dialog of a lock when the block of the marked lessons grows past what a request holds while it is open", async () => {
    let block = many(10);
    const bar = () => (
      <SelectionBar
        shown
        selectedLessons={(whole) => (whole ? block : many(1))}
        deleteLesson={{} as never}
        createLesson={{} as never}
        history={{ push: vi.fn(), clear: vi.fn() } as unknown as ScheduleHistory}
        showError={vi.fn()}
        onClear={vi.fn()}
        deleteIcon={null}
      />
    );
    const view = render(bar());
    fireEvent.click(screen.getByRole("button", { name: "Lås" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    block = many(MASS_EDIT_MAX_LOCK_UNITS + 1);
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
    // And it does not open again by itself when the block is small again.
    block = many(10);
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
  });
});

describe("what a write does to the page's undo list", () => {
  it.each([["Flytta", true], ["Byt sal", false], ["Byt lärare", false], ["Parkera", false], ["Lås", false], ["Lås upp", false]] as const)(
    "%s: the list is cleared when the lessons moved under it, and by no other kind",
    async (name, clears) => {
      const { clear } = draw([lesson("a")]);
      fireEvent.click(screen.getByRole("button", { name }));
      await screen.findByTestId("mass-dialog");
      (dialog.props!["onApplied"] as () => void)();
      expect(clear).toHaveBeenCalledTimes(clears ? 1 : 0);
    },
  );
});
