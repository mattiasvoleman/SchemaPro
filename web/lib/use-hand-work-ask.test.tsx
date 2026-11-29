import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { HandWork } from "@/lib/board-fill";
import { useHandWorkAsk } from "@/lib/use-hand-work-ask";
import sv from "@/messages/sv.json";

/*
 * The second question of a restore in Direkt (E9, 409 RESTORE_LOSES_HAND_WORK), asked by whoever outlives the dialog the Ångra of a Ta in came from: the numbers are
 * shown, and the answer is the reader's, yes or no, every time.
 */
const WORK: HandWork = { removed: 12, moved: 3, handChanged: 4 };

let ask!: (work: HandWork) => Promise<boolean>;
function Host() {
  const handWork = useHandWorkAsk();
  ask = handWork.ask;
  return <>{handWork.question}</>;
}
const show = () =>
  render(
    <NextIntlClientProvider locale="sv" messages={sv}>
      <Host />
    </NextIntlClientProvider>,
  );

afterEach(cleanup);

describe("useHandWorkAsk", () => {
  it("shows nothing until it is asked, then the numbers, and answers yes when the reader restores all the same", async () => {
    show();
    expect(screen.queryByRole("dialog")).toBeNull();
    let answer!: Promise<boolean>;
    act(() => {
      answer = ask(WORK);
    });
    expect(await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" })).toBeTruthy();
    expect(screen.getByText(/Återställningen tar bort 12 publicerade lektioner\. 4 av dem har/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Återställ ändå" }));
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not say that lessons are taken off when the restore only lets a pupil's move for the day go (removed is 0)", async () => {
    show();
    act(() => {
      void ask({ removed: 0, moved: 4, handChanged: 1 });
    });
    const asked = await screen.findByRole("dialog", { name: "Flyttade elever släpps" });
    expect(asked.textContent).not.toMatch(/tar bort/);
    expect(asked.textContent).toMatch(/1 lektion berörs: elevens flytt släpps/);
  });

  it("answers no when the reader cancels, and when the dialog is closed", async () => {
    show();
    let answer!: Promise<boolean>;
    act(() => {
      answer = ask(WORK);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Avbryt" }));
    await expect(answer).resolves.toBe(false);
    act(() => {
      answer = ask(WORK);
    });
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    await expect(answer).resolves.toBe(false);
  });

  it("lets a question still open go with a no when another is asked: one dialog, and each question gets its own answer", async () => {
    show();
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = ask(WORK);
    });
    await screen.findByRole("dialog");
    act(() => {
      second = ask({ ...WORK, handChanged: 9 });
    });
    await expect(first).resolves.toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Återställ ändå" }));
    await expect(second).resolves.toBe(true);
  });

  it("answers no when the host is gone, at once for a question asked after and for the one still open: nothing can show it, and a restore waiting for it would wait for good (g530)", async () => {
    const view = show();
    let open!: Promise<boolean>;
    act(() => {
      open = ask(WORK);
    });
    await screen.findByRole("dialog");
    view.unmount();
    await expect(open).resolves.toBe(false);
    await expect(ask(WORK)).resolves.toBe(false);
  });
});

describe("useHandWorkAsk: the two kinds of hand work (g531 L-5, g534)", () => {
  it("says the pupil's move for a restore that takes rows off but holds hand work only on rows that stay", async () => {
    show();
    act(() => {
      void ask({ removed: 28, moved: 4, handChanged: 1, lapsed: 1 });
    });
    const asked = await screen.findByRole("dialog", { name: "Flyttade elever släpps" });
    expect(asked.textContent).toMatch(/1 lektion berörs: elevens flytt släpps/);
    expect(asked.textContent).not.toMatch(/av dem har/);
  });

  it("says both, each with its own number, and never the name of a sentence", async () => {
    show();
    act(() => {
      void ask({ removed: 5, moved: 4, handChanged: 5, lapsed: 3 });
    });
    const asked = await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
    expect(asked.textContent).toMatch(/tar bort 5 publicerade lektioner\. 2 av dem har/);
    expect(asked.textContent).toMatch(/på 3 lektioner som blir kvar släpps elevens flytt/);
    expect(asked.textContent).not.toMatch(/timetable\./);
  });
});
