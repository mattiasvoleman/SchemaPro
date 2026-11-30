// Ctrl+Z while a dialog is open (g587): the schedule behind a MODAL dialog cannot be reached, and an undo of it is an undo of something the person cannot see. Since an undo waits
// for the writes under way, it is also something the dialog itself may be waiting on (the question of Ta bort flera is asked inside its write). Byt plats and Ta in are not modal
// (modal={false}): the board is worked in beside them, and Ctrl+Z goes on being its own there. The dialogs here are the app's own, so that the mark is the one it draws.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import sv from "@/messages/sv.json";
import { useHistoryKeyboard, type HistoryEntry, type ScheduleHistory } from "./use-schedule-history";

const entry = { label: "step", undo: async () => {}, redo: async () => {} } as HistoryEntry;

function Board({ history, dialog }: { history: Pick<ScheduleHistory, "undo" | "redo">; dialog?: { open: boolean; modal: boolean } }) {
  useHistoryKeyboard(history);
  return (
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <button>Kortet</button>
      {dialog ? (
        <Dialog open={dialog.open} modal={dialog.modal}>
          <DialogContent>
            <DialogTitle>Fråga</DialogTitle>
            <DialogDescription>En fråga</DialogDescription>
            <button>Ja</button>
          </DialogContent>
        </Dialog>
      ) : null}
    </NextIntlClientProvider>
  );
}

const draw = (dialog?: { open: boolean; modal: boolean }) => {
  const history = { undo: vi.fn(async () => entry), redo: vi.fn(async () => entry) };
  const view = render(<Board history={history} dialog={dialog} />);
  return { history, again: (next?: { open: boolean; modal: boolean }) => view.rerender(<Board history={history} dialog={next} />) };
};
const pressAll = async () => {
  const user = userEvent.setup();
  await user.keyboard("{Control>}z{/Control}");
  await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  await user.keyboard("{Control>}y{/Control}");
};

describe("Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y while a dialog is open", () => {
  it("are no undo and no redo of the schedule behind a modal dialog, wherever the focus is", async () => {
    const { history } = draw({ open: true, modal: true });
    screen.getByRole("button", { name: "Ja" }).focus();
    await pressAll();
    (document.activeElement as HTMLElement).blur();
    await pressAll();
    expect(history.undo).not.toHaveBeenCalled();
    expect(history.redo).not.toHaveBeenCalled();
  });

  it("are the board's beside a dialog that is not modal (Byt plats, Ta in), also with the focus in it", async () => {
    const { history } = draw({ open: true, modal: false });
    screen.getByRole("button", { name: "Kortet" }).focus();
    await pressAll();
    expect(history.undo).toHaveBeenCalledTimes(1);
    expect(history.redo).toHaveBeenCalledTimes(2);
    screen.getByRole("button", { name: "Ja" }).focus();
    await pressAll();
    expect(history.undo).toHaveBeenCalledTimes(2);
    expect(history.redo).toHaveBeenCalledTimes(4);
  });

  it("are the board's again once the modal dialog has closed", async () => {
    const { history, again } = draw({ open: true, modal: true });
    await pressAll();
    expect(history.undo).not.toHaveBeenCalled();
    again({ open: false, modal: true });
    await pressAll();
    expect(history.undo).toHaveBeenCalledTimes(1);
    expect(history.redo).toHaveBeenCalledTimes(2);
  });

  it("are the board's again while the overlay of a dialog that has closed animates away (it is still in the page, with another state)", async () => {
    const { history } = draw();
    const overlay = document.createElement("div");
    overlay.setAttribute("data-modal-overlay", "");
    overlay.dataset.state = "closed";
    document.body.append(overlay);
    await pressAll();
    expect(history.undo).toHaveBeenCalledTimes(1);
    expect(history.redo).toHaveBeenCalledTimes(2);
    overlay.dataset.state = "open";
    await pressAll();
    overlay.remove();
    expect(history.undo).toHaveBeenCalledTimes(1);
  });

  it("are no undo of the schedule behind what says it is modal in another way (the phone's menu)", async () => {
    const { history } = draw();
    const menu = document.createElement("div");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-modal", "true");
    document.body.append(menu);
    await pressAll();
    menu.remove();
    expect(history.undo).not.toHaveBeenCalled();
    await pressAll();
    expect(history.undo).toHaveBeenCalledTimes(1);
  });
});
