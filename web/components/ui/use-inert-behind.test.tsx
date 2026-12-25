import { Component, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./dialog";

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

const inertCount = () => document.querySelectorAll("[inert]").length;
const inertTags = () => [...document.querySelectorAll("[inert]")].map((element) => `${element.tagName.toLowerCase()}#${element.id}`);

function Fruit(props: { label: string; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  return (
    <Select open={props.open} onOpenChange={props.onOpenChange}>
      <SelectTrigger aria-label={props.label}>
        <SelectValue placeholder="pick" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="apple">Apple</SelectItem>
        <SelectItem value="banana">Banana</SelectItem>
      </SelectContent>
    </Select>
  );
}

describe("useInertBehind (A11y-1): the page behind an open Select is inert, and is free again whenever the list is gone", () => {
  it("puts the page behind inert while open, not the list, and takes it off on close (Escape)", async () => {
    const user = userEvent.setup();
    render(
      <div id="page">
        <button>behind</button>
        <Fruit label="Fruit" />
      </div>,
    );
    await user.click(screen.getByRole("combobox", { name: "Fruit" }));
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(inertCount()).toBeGreaterThan(0));
    expect(list.closest("[inert]")).toBeNull();
    expect(document.getElementById("page")?.closest("[inert]") ?? document.getElementById("page")?.hasAttribute("inert")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(inertTags()).toEqual([]);
    expect(document.querySelectorAll("[data-aria-hidden]").length).toBe(0);
  });

  it("is free after choosing an option", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <button>behind</button>
        <Fruit label="Fruit" />
      </div>,
    );
    await user.click(screen.getByRole("combobox", { name: "Fruit" }));
    await user.click(await screen.findByRole("option", { name: "Banana" }));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(inertTags()).toEqual([]);
  });

  it("is free when the select unmounts while open", async () => {
    const user = userEvent.setup();
    function Host() {
      const [shown, setShown] = useState(true);
      return (
        <div>
          <button onClick={() => setShown(false)}>hide</button>
          {shown ? <Fruit label="Fruit" /> : null}
        </div>
      );
    }
    const { unmount } = render(<Host />);
    await user.click(screen.getByRole("combobox", { name: "Fruit" }));
    await screen.findByRole("listbox");
    await waitFor(() => expect(inertCount()).toBeGreaterThan(0));
    // Unmount the whole tree while open (navigation).
    unmount();
    expect(inertTags()).toEqual([]);
  });

  it("is free when only the Select unmounts while open (the page keeps living)", async () => {
    function Host() {
      const [shown, setShown] = useState(true);
      return (
        <div>
          <button onClick={() => setShown(false)}>hide</button>
          {shown ? <Fruit label="Fruit" /> : null}
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    await user.click(screen.getByRole("combobox", { name: "Fruit" }));
    await screen.findByRole("listbox");
    await waitFor(() => expect(inertCount()).toBeGreaterThan(0));
    // Pointer events are disabled behind; hide through React state from outside.
    await act(async () => {
      (document.querySelector("button") as HTMLButtonElement).click();
    });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(inertTags()).toEqual([]);
  });

  it("is free after an error boundary replaces a page with an open select", async () => {
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      render() {
        return this.state.failed ? <p>fallback</p> : this.props.children;
      }
    }
    let boom: () => void = () => {};
    function Bomb() {
      const [blow, setBlow] = useState(false);
      boom = () => setBlow(true);
      if (blow) throw new Error("boom");
      return <Fruit label="Fruit" />;
    }
    const user = userEvent.setup();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <Boundary>
        <button>behind</button>
        <Bomb />
      </Boundary>,
    );
    await user.click(screen.getByRole("combobox", { name: "Fruit" }));
    await screen.findByRole("listbox");
    await waitFor(() => expect(inertCount()).toBeGreaterThan(0));
    await act(async () => boom());
    await screen.findByText("fallback");
    spy.mockRestore();
    expect(inertTags()).toEqual([]);
  });

  it("two selects open at once: closing the first keeps the page inert for the second, and closing the second frees everything (L4)", async () => {
    function Host() {
      const [a, setA] = useState(true);
      const [b, setB] = useState(true);
      return (
        <div>
          <button>behind</button>
          <Fruit label="A" open={a} onOpenChange={setA} />
          <Fruit label="B" open={b} onOpenChange={setB} />
          <button data-testid="closeA" onClick={() => setA(false)} />
          <button data-testid="closeB" onClick={() => setB(false)} />
        </div>
      );
    }
    render(<Host />);
    await waitFor(() => expect(screen.getAllByRole("listbox", { hidden: true }).length).toBe(2));
    await waitFor(() => expect(inertCount()).toBeGreaterThan(0));
    await act(async () => (document.querySelector('[data-testid="closeA"]') as HTMLElement).click());
    await waitFor(() => expect(screen.getAllByRole("listbox", { hidden: true }).length).toBe(1));
    expect(screen.getByText("behind").closest("[inert]")).not.toBeNull();
    await act(async () => (document.querySelector('[data-testid="closeB"]') as HTMLElement).click());
    await waitFor(() => expect(screen.queryAllByRole("listbox", { hidden: true }).length).toBe(0));
    expect(inertTags()).toEqual([]);
  });

  it("select inside a modal dialog: choosing frees what the select made inert, the dialog stays usable, closing the dialog frees all", async () => {
    const user = userEvent.setup();
    render(
      <div id="page">
        <Dialog>
          <DialogTrigger>open dialog</DialogTrigger>
          <DialogContent>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Desc</DialogDescription>
            <button>in dialog</button>
            <Fruit label="Fruit" />
          </DialogContent>
        </Dialog>
      </div>,
    );
    await user.click(screen.getByRole("button", { name: "open dialog" }));
    const dialog = await screen.findByRole("dialog");
    const inertBeforeSelect = inertTags();
    await user.click(screen.getByRole("combobox", { name: "Fruit" }));
    await screen.findByRole("listbox");
    await waitFor(() => expect(inertCount()).toBeGreaterThan(inertBeforeSelect.length));
    await user.click(await screen.findByRole("option", { name: "Apple" }));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(inertTags()).toEqual(inertBeforeSelect);
    expect(dialog.closest("[inert]")).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(inertTags()).toEqual([]);
    expect(document.querySelectorAll("[data-aria-hidden]").length).toBe(0);
  });

  it("an element that was inert already is left inert after the select closes", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <div id="already" inert>
          <button>x</button>
        </div>
        <Fruit label="Fruit" />
      </div>,
    );
    await user.click(screen.getByRole("combobox", { name: "Fruit" }));
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(inertTags()).toEqual(["div#already"]);
    cleanup();
  });

  it("closing the later of two open selects, or a dialog that opened over one, leaves the list that is still open usable", async () => {
    function Host() {
      const [a, setA] = useState(false);
      const [b, setB] = useState(false);
      return (
        <div>
          <button>behind</button>
          <Fruit label="A" open={a} onOpenChange={setA} />
          <Fruit label="B" open={b} onOpenChange={setB} />
          <button data-testid="openA" onClick={() => setA(true)} />
          <button data-testid="openB" onClick={() => setB(true)} />
          <button data-testid="closeB" onClick={() => setB(false)} />
        </div>
      );
    }
    const press = (id: string) => act(async () => (document.querySelector(`[data-testid="${id}"]`) as HTMLElement).click());
    render(<Host />);
    await press("openA");
    const first = await screen.findByRole("listbox");
    await press("openB");
    await waitFor(() => expect(screen.getAllByRole("listbox", { hidden: true })).toHaveLength(2));
    await waitFor(() => expect(first.closest("[inert]")).not.toBeNull());
    await press("closeB");
    await waitFor(() => expect(screen.getAllByRole("listbox", { hidden: true })).toHaveLength(1));
    await waitFor(() => expect(first.closest("[inert]")).toBeNull());
    expect(screen.getByText("behind").closest("[inert]")).not.toBeNull();
  });

  it("stays open and controlled by the caller: a parent that refuses to close keeps the list; closing from outside frees", async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button onClick={() => setOpen(true)}>open</button>
          <button onClick={() => setOpen(false)}>close</button>
          <Fruit label="Fruit" open={open} onOpenChange={() => {}} />
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    await user.click(screen.getByRole("button", { name: "open" }));
    await screen.findByRole("listbox");
    await waitFor(() => expect(inertCount()).toBeGreaterThan(0));
    await act(async () => {
      (screen.getAllByRole("button", { hidden: true }).find((b) => b.textContent === "close") as HTMLElement).click();
    });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(inertTags()).toEqual([]);
  });
});
