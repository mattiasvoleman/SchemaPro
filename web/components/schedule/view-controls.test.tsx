import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import sv from "@/messages/sv.json";
import { ViewControls } from "./view-controls";
import { ViewControlsNative, ViewControlsSkeleton, type ViewControlsProps } from "./view-controls-plain";

/*
 * The board's three pickers (B1): the Radix ones the page fetches apart from its first load (view-controls.tsx), and what stands in their place (view-controls-plain.tsx):
 * a skeleton of each, in its width, until they arrive, and the same three as native selects if they never do. The page's own tests hold what a choice does there; this holds
 * that the three versions are the same three pickers with the same choices.
 */
afterEach(cleanup);

const props = (over: Partial<ViewControlsProps> = {}): ViewControlsProps => ({
  view: "board",
  onView: vi.fn(),
  showPer: true,
  per: "group",
  onPer: vi.fn(),
  colour: "subject",
  onColour: vi.fn(),
  ...over,
});
const wrap = (node: React.ReactNode) => render(<NextIntlClientProvider locale="sv" messages={sv as never} timeZone="Europe/Stockholm">{node}</NextIntlClientProvider>);

describe("the Radix pickers", () => {
  it("are named as the page names them, and say what is chosen", () => {
    wrap(<ViewControls {...props({ view: "overview", per: "teacher", colour: "room" })} />);
    expect(screen.getByRole("combobox", { name: "Vy" })).toHaveTextContent("Översikt");
    expect(screen.getByRole("combobox", { name: "Per" })).toHaveTextContent("Per lärare");
    expect(screen.getByRole("combobox", { name: "Färg" })).toHaveTextContent("Efter sal");
  });

  it("leave out the per-picker when the view has none", () => {
    wrap(<ViewControls {...props({ showPer: false })} />);
    expect(screen.queryByRole("combobox", { name: "Per" })).toBeNull();
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
  });

  it("hand a choice to the page: the view, the per and the colour", async () => {
    const p = props();
    wrap(<ViewControls {...p} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Vy" }));
    await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Lista" }));
    expect(p.onView).toHaveBeenCalledWith("list");
    await userEvent.click(screen.getByRole("combobox", { name: "Färg" }));
    await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Efter lärare" }));
    expect(p.onColour).toHaveBeenCalledWith("teacher");
    await userEvent.click(screen.getByRole("combobox", { name: "Per" }));
    await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Per sal" }));
    expect(p.onPer).toHaveBeenCalledWith("room");
  });
});

describe("what stands in their place", () => {
  it("is a skeleton of each, no control and nothing a screen reader reads, while the code is on its way", () => {
    const { container } = wrap(<ViewControlsSkeleton showPer />);
    expect(screen.queryAllByRole("combobox")).toEqual([]);
    expect(container.querySelectorAll("[aria-hidden='true']")).toHaveLength(3);
    cleanup();
    const without = wrap(<ViewControlsSkeleton showPer={false} />);
    expect(without.container.querySelectorAll("[aria-hidden='true']")).toHaveLength(2);
  });

  it("stands in the width of each picker in all three versions: the skeleton, the native select and the Radix trigger (review of #714: a width changed in one of three copies moved the toolbar when the pickers came)", () => {
    const widthOf = (element: Element) => /\bw-\d+\b/.exec(element.getAttribute("class") ?? "")?.[0];
    const radix = wrap(<ViewControls {...props()} />);
    const radixWidths = screen.getAllByRole("combobox").map(widthOf);
    radix.unmount();
    const native = wrap(<ViewControlsNative {...props()} />);
    const nativeWidths = screen.getAllByRole("combobox").map(widthOf);
    native.unmount();
    const { container } = wrap(<ViewControlsSkeleton showPer />);
    const skeletonWidths = [...container.querySelectorAll("[aria-hidden='true']")].map(widthOf);
    expect(radixWidths).toEqual(["w-40", "w-32", "w-36"]);
    expect(nativeWidths).toEqual(radixWidths);
    expect(skeletonWidths).toEqual(radixWidths);
  });

  it("is the same three pickers as native selects, with the same names and the same choices, if the code never arrives", async () => {
    const p = props();
    const radix = wrap(<ViewControls {...p} />);
    const radixNames = screen.getAllByRole("combobox").map((box) => box.getAttribute("aria-label"));
    radix.unmount();
    wrap(<ViewControlsNative {...p} />);
    const native = screen.getAllByRole("combobox");
    expect(native.map((box) => box.getAttribute("aria-label"))).toEqual(radixNames);
    expect(within(screen.getByRole("combobox", { name: "Vy" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["Kombinerad vy", "Per resurs", "Översikt", "Lista"]);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Vy" }), "overview");
    expect(p.onView).toHaveBeenCalledWith("overview");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Per" }), "teacher");
    expect(p.onPer).toHaveBeenCalledWith("teacher");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Färg" }), "room");
    expect(p.onColour).toHaveBeenCalledWith("room");
  });
});
