import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MASS_EDIT_CAPS } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import type { ScheduleHistory } from "@/lib/use-schedule-history";
import { SelectionBar } from "./selection-bar";

/**
 * E5b: the button Flytta in the selection's bar. It is for at most as many lessons as the gateway takes, its dialog is fetched at the first press and not before, it
 * is given the marked lessons and the page's own names for them, and when a shift has been made the page's undo history is cleared (the lessons moved under it) and the
 * selection stays (it is the same lessons, and the toast's Ångra puts them back).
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

const dialog = vi.hoisted(() => ({ props: null as null | Record<string, unknown>, fetched: 0 }));
vi.mock("./mass-edit-dialog", () => {
  dialog.fetched += 1;
  return {
    MassEditDialog: (props: Record<string, unknown>) => {
      dialog.props = props;
      return <div data-testid="mass-dialog" data-open={String(props["open"])} />;
    },
  };
});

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

function draw(selected: MasterLesson[], extra: { guard?: <T>(run: () => Promise<T>) => Promise<T>; lessonName?: (lesson: MasterLesson) => string; lastDay?: number } = {}) {
  const clear = vi.fn();
  const onClear = vi.fn();
  render(
    <SelectionBar
      shown
      selectedLessons={() => selected}
      deleteLesson={{ mutateAsync: vi.fn() } as never}
      createLesson={{ mutateAsync: vi.fn() } as never}
      history={{ push: vi.fn(), clear } as unknown as ScheduleHistory}
      showError={vi.fn()}
      onClear={onClear}
      deleteIcon={null}
      {...extra}
    />,
  );
  return { clear, onClear };
}

describe("Flytta in the selection's bar", () => {
  it("is on for as many lessons as the gateway takes and off, with the reason, for one more", () => {
    draw(Array.from({ length: MASS_EDIT_CAPS.shift }, (_, index) => lesson(`l${index}`)));
    expect(screen.getByRole("button", { name: "Flytta" })).toBeEnabled();
  });

  it("is off for more lessons than that, and says how many it takes in text that stays on the bar and that the button points to: a title does not reach a keyboard or a screen reader (g553 L-8)", () => {
    draw(Array.from({ length: MASS_EDIT_CAPS.shift + 1 }, (_, index) => lesson(`l${index}`)));
    const button = screen.getByRole("button", { name: "Flytta" });
    expect(button).toBeDisabled();
    // Flytta and Parkera take the same number, and one sentence says it for both (a lesson costs what its published lessons cost: mass-edit.dto.ts).
    const hint = screen.getByText(`Flytta och Parkera gäller högst ${MASS_EDIT_CAPS.shift} lektioner åt gången. Rensa några först.`);
    expect(button).toHaveAccessibleDescription(hint.textContent!);
    expect(hint).toHaveAttribute("role", "status");
    expect(button).not.toHaveAttribute("title");
  });

  it("fetches nothing until it is pressed, then opens the dialog with the marked lessons, the page's names for them and the page's question around a write", async () => {
    const guard = (async (run: () => Promise<unknown>) => run()) as never;
    const lessonName = (entry: MasterLesson) => `Matematik ${entry.id}`;
    draw([lesson("a"), lesson("b", { dayOfWeek: 3 })], { guard, lessonName });
    expect(screen.queryByTestId("mass-dialog")).not.toBeInTheDocument();
    expect(dialog.fetched).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    expect(dialog.fetched).toBe(1);
    expect((dialog.props!["lessons"] as MasterLesson[]).map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(dialog.props!["guard"]).toBe(guard);
    expect((dialog.props!["lessonName"] as (entry: MasterLesson) => string)(lesson("a"))).toBe("Matematik a");
  });

  it("lets a shift reach as far as the school's week goes, which the page says, and not as far as the marked lessons do (g553 L-9)", async () => {
    draw([lesson("a"), lesson("b", { dayOfWeek: 3 })]);
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    await screen.findByTestId("mass-dialog");
    expect(dialog.props!["lastDay"]).toBe(5);
  });

  it("takes the school's last day from the page: a school with lessons at the weekend has seven, though the marked lessons stand on a Tuesday and a Wednesday", async () => {
    draw([lesson("a"), lesson("b", { dayOfWeek: 3 })], { lastDay: 7 });
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    await screen.findByTestId("mass-dialog");
    expect(dialog.props!["lastDay"]).toBe(7);
  });

  it("does not take the last day from a marked lesson that stands on a Saturday in a school that has no lessons there: the week is the school's", async () => {
    draw([lesson("a"), lesson("b", { dayOfWeek: 6 })]);
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    await screen.findByTestId("mass-dialog");
    expect(dialog.props!["lastDay"]).toBe(5);
  });

  it("clears the page's undo history when lessons were moved, and keeps the selection: it is the same lessons, and Ångra puts them back", async () => {
    const { clear, onClear } = draw([lesson("a")]);
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    await screen.findByTestId("mass-dialog");
    (dialog.props!["onApplied"] as () => void)();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(onClear).not.toHaveBeenCalled();
  });

  it("shows the dialog closed when what is marked has grown past what it takes while it was open (a filter or a colleague's change can change the selection under it)", async () => {
    let marked = [lesson("a")];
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
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    marked = Array.from({ length: MASS_EDIT_CAPS.shift + 1 }, (_, index) => lesson(`l${index}`));
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
  });

  it("stays shut when the selection went past what it takes while it was open, and came back within it (it opened again by itself, as the pair dialog did before it was closed for good) (g553)", async () => {
    let marked = [lesson("a")];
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
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    marked = Array.from({ length: MASS_EDIT_CAPS.shift + 1 }, (_, index) => lesson(`l${index}`));
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
    marked = [lesson("b")];
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
  });

  it("stays shut when every marked lesson went while it was open (a colleague deleted them) and one is marked again (g553)", async () => {
    let marked = [lesson("a")];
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
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    marked = [];
    view.rerender(bar());
    marked = [lesson("c")];
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
  });

  it("closes when the dialog says so", async () => {
    draw([lesson("a")]);
    fireEvent.click(screen.getByRole("button", { name: "Flytta" }));
    await screen.findByTestId("mass-dialog");
    (dialog.props!["onOpenChange"] as (open: boolean) => void)(false);
    await vi.waitFor(() => expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false"));
  });
});
