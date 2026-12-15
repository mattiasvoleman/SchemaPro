import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { NextIntlClientProvider } from "next-intl";
import { FillHead, markedBricks } from "./fill-head";
import sv from "@/messages/sv.json";

/*
 * The button of Lägg det som går in the board's toolbar: a writer's, small, and the dialog behind it is fetched when it is pressed.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const dialog = vi.hoisted(() => ({ renders: vi.fn(), mounts: 0, explode: false, last: undefined as undefined | { bricks?: readonly unknown[]; openOn?: string }, asked: undefined as undefined | ((work: { removed: number; moved: number; handChanged: number }) => Promise<boolean>) }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/components/schedule/fill-dialog", () => ({
  FillDialog: (props: { bricks?: readonly unknown[]; openOn?: string; yearId: string; open: boolean; onClose: () => void; onTaking?: (taking: boolean) => void; askHandWork?: (work: { removed: number; moved: number; handChanged: number }) => Promise<boolean> }) => {
    useEffect(() => {
      dialog.mounts += 1;
    }, []);
    dialog.renders(props.yearId);
    dialog.last = { bricks: props.bricks, openOn: props.openOn };
    dialog.asked = props.askHandWork;
    if (dialog.explode) throw new Error("the dialog threw while it drew");
    return (
      <div role="dialog" aria-label="fill">
        <button onClick={props.onClose}>stäng dialogen</button>
        <button onClick={() => props.onTaking?.(true)}>ta in</button>
        <button onClick={() => props.onTaking?.(false)}>klar</button>
      </div>
    );
  },
}));

const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }]]);
const head = (writable: boolean) => (
  <NextIntlClientProvider locale="sv" messages={sv}>
    <FillHead yearId="y1" revision={1} groupById={groups} subjectById={subjects} writable={writable} />
  </NextIntlClientProvider>
);

beforeEach(() => {
  dialog.renders.mockReset();
  dialog.mounts = 0;
  dialog.explode = false;
  toast.error.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FillHead", () => {
  it("is a button for a writer, and nothing for a reader of the grundschema", () => {
    const { container } = render(head(false));
    expect(container.innerHTML).toBe("");
    cleanup();
    render(head(true));
    expect(screen.getByRole("button", { name: "Lägg det som går" }).getAttribute("data-writes")).toBe("SCHEMALAGGNING DRIFT");
  });

  it("fetches the dialog when the button is pressed, hands it the year and the lists the page reads, and closes it again", async () => {
    render(head(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dialog.renders).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    fireEvent.click(await screen.findByRole("button", { name: "stäng dialogen" }));
    expect(dialog.renders).toHaveBeenCalledWith("y1");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says in a toast when the dialog did not arrive or threw while it drew, and the button works again", async () => {
    dialog.explode = true;
    render(head(true));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("Dialogen gick inte att hämta. Försök igen."));
    expect(screen.queryByRole("dialog")).toBeNull();
    dialog.explode = false;
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("asks the second question of a restore in Direkt for the dialog, and is the one that asks it after the dialog is gone: the Ångra of a Ta in runs from a toast", async () => {
    render(head(true));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    fireEvent.click(await screen.findByRole("button", { name: "stäng dialogen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The dialog's own closure, kept by the toast, asks after the dialog has been taken away.
    let answer!: Promise<boolean>;
    act(() => {
      answer = dialog.asked!({ removed: 12, moved: 3, handChanged: 4 });
    });
    expect(await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Återställ ändå" }));
    await expect(answer).resolves.toBe(true);
  });

  it("is asked anew by the tray's button, but not while Ta in is writing (g683 F12)", async () => {
    render(head(true));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    await screen.findByRole("dialog");
    expect(dialog.mounts).toBe(1);
    act(() => markedBricks.ask());
    expect(dialog.mounts).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "ta in" }));
    act(() => markedBricks.ask());
    expect(dialog.mounts).toBe(2);
    // The ask made meanwhile is let go, and the next one is asked as before.
    fireEvent.click(screen.getByRole("button", { name: "klar" }));
    expect(dialog.mounts).toBe(2);
    act(() => markedBricks.ask());
    expect(dialog.mounts).toBe(3);
  });

  it("is asked for the whole school's left over by the toast of a Gör plats, whatever is marked, and for the marked bricks by the tray's button (E20)", async () => {
    const brick = { key: "b1" } as never;
    act(() => markedBricks.set("y1", [brick]));
    render(head(true));
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    await screen.findByRole("dialog");
    expect(dialog.last).toEqual({ bricks: [brick], openOn: undefined });
    // Asked for the left over of another year than the page shows (the toast stands for 15 seconds): let go.
    act(() => markedBricks.askLeftOver("y9"));
    expect(dialog.mounts).toBe(1);
    expect(dialog.last).toEqual({ bricks: [brick], openOn: undefined });
    act(() => markedBricks.askLeftOver("y1"));
    expect(dialog.mounts).toBe(2);
    expect(dialog.last).toEqual({ bricks: [], openOn: "SCHOOL" });
    // The marks the tray makes meanwhile do not turn the dialog back into the marked bricks' question.
    act(() => markedBricks.set("y1", [brick, { key: "b2" } as never]));
    expect(dialog.last).toEqual({ bricks: [], openOn: "SCHOOL" });
    act(() => markedBricks.ask());
    expect(dialog.mounts).toBe(3);
    expect(dialog.last?.bricks).toHaveLength(2);
    expect(dialog.last?.openOn).toBeUndefined();
    act(() => markedBricks.set("", []));
  });
  it("opens on the marked bricks again by the toolbar's button after the toast's question for the whole school has been closed (E20)", async () => {
    const brick = { key: "b1" } as never;
    act(() => markedBricks.set("y1", [brick]));
    render(head(true));
    act(() => markedBricks.askLeftOver("y1"));
    await screen.findByRole("dialog");
    expect(dialog.last).toEqual({ bricks: [], openOn: "SCHOOL" });
    fireEvent.click(screen.getByRole("button", { name: "stäng dialogen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The button of the toolbar is not the toast's question: it opens the dialog as it always has, on what is marked in Att lägga.
    fireEvent.click(screen.getByRole("button", { name: "Lägg det som går" }));
    await screen.findByRole("dialog");
    expect(dialog.last).toEqual({ bricks: [brick], openOn: undefined });
    act(() => markedBricks.set("", []));
  });
});
