import { describe, expect, it, vi } from "vitest";
import { render as renderBare, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

/**
 * Rendered inside the app's own provider and catalogue: the built-in X takes
 * its screen-reader name from common.close, and a test with no provider would
 * prove nothing about which language that name is in.
 */
function render(ui: ReactNode, locale: "sv" | "en" = "sv") {
  return renderBare(ui, {
    wrapper: ({ children }) => (
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en} timeZone="Europe/Stockholm">
        {children}
      </NextIntlClientProvider>
    ),
  });
}

function ExampleDialog(props: { onOpenChange?: (open: boolean) => void }) {
  return (
    <Dialog onOpenChange={props.onOpenChange}>
      <DialogTrigger>Open settings</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Adjust your preferences.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose>Done</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

describe("Dialog", () => {

  it("cannot grow past the window, and scrolls when it would", () => {
    /*
     * Measured in a browser at a 560px window with forty teaching-group pills:
     * without these two classes the box was 655px tall and its top sat at -47,
     * so the TITLE was above the edge — and nothing scrolled, because the box
     * is centred with `top-1/2 -translate-y-1/2` rather than flowing down the
     * page. There was no way back to it. With them the same content measured
     * 528px, entirely inside the window, and scrolled.
     *
     * jsdom computes no layout, so what is checkable here is that the two
     * classes are still on the element. Removing either silently returns the
     * bug for every dialog in the app; nothing else would notice.
     *
     * `dvh` and not `vh`: on a phone `vh` excludes the browser's own chrome, so
     * a 100vh box puts its bottom under the address bar.
     */
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Lägg till lektion</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    const box = screen.getByRole("dialog");
    expect(box.className).toContain("overflow-y-auto");
    // And never sideways. CSS forces overflow-x to `auto` once overflow-y is
    // not `visible`, so without this a footer one button too wide becomes a
    // scrollbar the reader has to operate rather than a wrap they can read.
    expect(box.className).toContain("overflow-x-hidden");
    expect(box.className).toMatch(/max-h-\[calc\(100dvh/);
  });
  it("is closed until the trigger is clicked", async () => {
    const user = userEvent.setup();
    render(<ExampleDialog />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open settings" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("Settings")).toBeInTheDocument();
    expect(screen.getByText("Adjust your preferences.")).toBeInTheDocument();
  });

  it("labels the dialog with its title", async () => {
    const user = userEvent.setup();
    render(<ExampleDialog />);

    await user.click(screen.getByRole("button", { name: "Open settings" }));

    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
  });

  it("closes via the built-in X button and reports it", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<ExampleDialog onOpenChange={onOpenChange} />);

    await user.click(screen.getByRole("button", { name: "Open settings" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    // The X in the corner carries an sr-only label, "Stäng" in Swedish.
    await user.click(screen.getByRole("button", { name: "Stäng" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("names the X in the interface's language, not always in English", async () => {
    // Walk-through 2026-10-07: every dialog's X read "Close" in the Swedish UI.
    const user = userEvent.setup();
    render(<ExampleDialog />);
    await user.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByRole("button", { name: "Stäng" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  });

  it("names the X 'Close' in the English interface", async () => {
    const user = userEvent.setup();
    render(<ExampleDialog />, "en");
    await user.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("closes via a DialogClose child", async () => {
    const user = userEvent.setup();
    render(<ExampleDialog />);

    await user.click(screen.getByRole("button", { name: "Open settings" }));
    await user.click(screen.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<ExampleDialog onOpenChange={onOpenChange} />);

    await user.click(screen.getByRole("button", { name: "Open settings" }));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("supports fully controlled open state", () => {
    const { rerender } = render(
      <Dialog open={false}>
        <DialogContent>
          <DialogTitle>Controlled</DialogTitle>
          <DialogDescription>Body</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Controlled</DialogTitle>
          <DialogDescription>Body</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.getByRole("dialog", { name: "Controlled" })).toBeInTheDocument();
  });
});

/**
 * A dialog opened from state, the way the app opens nearly all of them: a
 * row's Ta bort or a menu item sets `open`, and there is no DialogTrigger for
 * Radix to hand focus back to.
 */
function StateDialog(props: { moveFocusOnClose?: boolean; removeOpener?: boolean }) {
  const [open, setOpen] = useState(false);
  const [openerShown, setOpenerShown] = useState(true);
  const [closedOnce, setClosedOnce] = useState(false);
  const elsewhere = useRef<HTMLButtonElement>(null);
  // A page that sends focus somewhere on purpose once the dialog has closed.
  useEffect(() => {
    if (closedOnce && props.moveFocusOnClose) elsewhere.current?.focus();
  }, [closedOnce, props.moveFocusOnClose]);
  return (
    <>
      {openerShown ? <button onClick={() => setOpen(true)}>Ta bort 7A</button> : null}
      <button ref={elsewhere}>Elsewhere</button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next && props.removeOpener) setOpenerShown(false);
          if (!next) setClosedOnce(true);
        }}
      >
        <DialogContent>
          <DialogTitle>Ta bort 7A?</DialogTitle>
          <DialogDescription>Body</DialogDescription>
          <DialogClose>Avbryt</DialogClose>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("Dialog focus return", () => {
  it("hands focus back to the button that opened it, with no DialogTrigger", async () => {
    // Radix returns focus only to a DialogTrigger; without this a keyboard
    // user who cancels lands on <body>, at the top of the page.
    const user = userEvent.setup();
    render(<StateDialog />);

    await user.click(screen.getByRole("button", { name: "Ta bort 7A" }));
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Avbryt" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Ta bort 7A" })).toHaveFocus());
  });

  it("leaves focus where the page moved it on close", async () => {
    const user = userEvent.setup();
    render(<StateDialog moveFocusOnClose />);

    await user.click(screen.getByRole("button", { name: "Ta bort 7A" }));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });

  it("does not reach for an opener that is gone (the row just deleted)", async () => {
    const user = userEvent.setup();
    render(<StateDialog removeOpener />);

    await user.click(screen.getByRole("button", { name: "Ta bort 7A" }));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(screen.queryByRole("button", { name: "Ta bort 7A" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the opener when its content is drawn anew, a dialog that turns non-modal (a drop's Gör plats)", async () => {
    function Beside() {
      const [open, setOpen] = useState(false);
      const [beside, setBeside] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Flytta
          </button>
          <Dialog open={open} modal={!beside} onOpenChange={setOpen}>
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>Platsen är upptagen</DialogTitle>
              {beside ? <button type="button">Tillbaka</button> : null}
              {beside ? null : (
                <button type="button" onClick={() => setBeside(true)}>
                  Gör plats
                </button>
              )}
            </DialogContent>
          </Dialog>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Beside />);

    await user.click(screen.getByRole("button", { name: "Flytta" }));
    await user.click(screen.getByRole("button", { name: "Gör plats" }));
    expect(screen.getByRole("button", { name: "Tillbaka" })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Flytta" })).toHaveFocus());
  });

  it("still returns focus to its DialogTrigger when it has one", async () => {
    const user = userEvent.setup();
    render(<ExampleDialog />);

    await user.click(screen.getByRole("button", { name: "Open settings" }));
    await user.click(screen.getByRole("button", { name: "Done" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Open settings" })).toHaveFocus());
  });
});
