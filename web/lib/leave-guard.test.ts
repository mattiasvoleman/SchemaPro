import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardLeaving } from "./leave-guard";

/**
 * Leaving a page that holds a half of a pair asks first. A link inside the app is asked here (with the page's own words);
 * closing, reloading and typing another address are the browser's question (beforeunload).
 */

let confirm: ReturnType<typeof vi.spyOn>;
let stop: (() => void) | undefined;

beforeEach(() => {
  confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  window.history.replaceState(null, "", "/sv/admin/placements?year=y1");
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const guard = (message = "Lämna sidan?") => {
  stop = guardLeaving(message);
  return stop;
};

/**
 * A link in the document, pressed by a plain left click. What the app would do with the click is what reaches the body: the page's own listener
 * (`reached`) is where the app's navigation would start, and it is stopped there so that jsdom does not try to navigate. `stopped` is whether the
 * guard kept the click from getting that far.
 */
function press(href: string, init: MouseEventInit = {}, attrs: Record<string, string> = {}): { stopped: boolean; reached: number } {
  const link = document.createElement("a");
  link.setAttribute("href", href);
  for (const [name, value] of Object.entries(attrs)) link.setAttribute(name, value);
  const inner = document.createElement("span");
  link.append(inner);
  document.body.append(link);
  const seen = { stopped: false, reached: 0 };
  const app = (event: Event) => {
    seen.reached += 1;
    event.preventDefault();
  };
  document.body.addEventListener("click", app);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  inner.dispatchEvent(event);
  document.body.removeEventListener("click", app);
  seen.stopped = event.defaultPrevented && seen.reached === 0;
  return seen;
}

describe("a link inside the app", () => {
  it("asks, with the page's words, and lets the click through on a yes", () => {
    guard();
    const click = press("/sv/admin/timetable");
    expect(confirm).toHaveBeenCalledWith("Lämna sidan?");
    expect(click).toEqual({ stopped: false, reached: 1 });
  });

  it("stops the click on a no, in the capture phase, so that the app's own listener never sees it", () => {
    confirm.mockReturnValue(false);
    guard();
    // Stopped before the body: the app's own listener never sees the click, so no navigation starts.
    expect(press("/sv/admin/timetable")).toEqual({ stopped: true, reached: 0 });
  });

  it("asks for the same page with another query, which is another place", () => {
    guard();
    press("/sv/admin/placements?year=y2");
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the page itself", "/sv/admin/placements?year=y1", {}, {}],
    ["a link that opens another tab", "/sv/admin/timetable", {}, { target: "_blank" }],
    ["a download", "/sv/file.csv", {}, { download: "" }],
    ["another origin, which is a real unload and the browser asks", "https://example.com/", {}, {}],
    ["a click with Ctrl, which opens another tab", "/sv/admin/timetable", { ctrlKey: true }, {}],
    ["a click with the middle button", "/sv/admin/timetable", { button: 1 }, {}],
  ])("does not ask for %s", (_name, href, init, attrs) => {
    guard();
    const click = press(href, init, attrs);
    expect(confirm).not.toHaveBeenCalled();
    expect(click).toEqual({ stopped: false, reached: 1 });
  });

  it("stops asking when it is stopped (the half is gone), and asks again when a new guard starts", () => {
    const first = guard();
    press("/sv/admin/a");
    expect(confirm).toHaveBeenCalledTimes(1);
    first();
    press("/sv/admin/b");
    expect(confirm).toHaveBeenCalledTimes(1);
    guard();
    press("/sv/admin/c");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("does not ask before it is started", () => {
    press("/sv/admin/timetable");
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("a control that leaves the page without being a link", () => {
  /** A control with `data-leaves`, as the language menu's choices and Logga ut are, pressed on something inside it. */
  function choose(attrs: Record<string, string> = {}, init: MouseEventInit = {}): { reached: number } {
    const control = document.createElement("div");
    control.setAttribute("data-leaves", "");
    for (const [name, value] of Object.entries(attrs)) control.setAttribute(name, value);
    const inner = document.createElement("span");
    control.append(inner);
    document.body.append(control);
    const seen = { reached: 0 };
    const app = () => {
      seen.reached += 1;
    };
    control.addEventListener("click", app);
    inner.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
    control.remove();
    return seen;
  }

  it("asks, with the page's words, and lets the press through on a yes", () => {
    guard();
    expect(choose()).toEqual({ reached: 1 });
    expect(confirm).toHaveBeenCalledWith("Lämna sidan?");
  });

  it("stops the press on a no, before the control hears of it", () => {
    confirm.mockReturnValue(false);
    guard();
    expect(choose()).toEqual({ reached: 0 });
  });

  it("does not ask for the choice already made, and asks for another one of the same menu", () => {
    guard();
    expect(choose({ "aria-checked": "true" })).toEqual({ reached: 1 });
    expect(confirm).not.toHaveBeenCalled();
    choose({ "aria-checked": "false" });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each(["metaKey", "ctrlKey", "shiftKey", "altKey"])("asks also when pressed with %s held: a control opens nothing elsewhere", (key) => {
    confirm.mockReturnValue(false);
    guard();
    expect(choose({}, { [key]: true })).toEqual({ reached: 0 });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks nothing once the guard is stopped", () => {
    guard()();
    expect(choose()).toEqual({ reached: 1 });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("closing, reloading, typing another address", () => {
  it("is the browser's own question: beforeunload is cancelled while the guard stands", () => {
    guard();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("asks nothing once the guard is stopped", () => {
    guard()();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
