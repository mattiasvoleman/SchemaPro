import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * The watcher of the address (g653 F3): told of every change of the address by the router's own hook, it says so, and not of the first answer it is given.
 */
const search = vi.hoisted(() => ({ current: new URLSearchParams("") }));
vi.mock("next/navigation", () => ({ useSearchParams: () => search.current }));

import { AddressFollowsNavigation } from "./address-follows-navigation";

afterEach(() => {
  search.current = new URLSearchParams("");
});

describe("AddressFollowsNavigation", () => {
  it("says nothing of the first answer, and says each change of the address after it", () => {
    const changed = vi.fn();
    const view = render(<AddressFollowsNavigation onChange={changed} />);
    expect(changed).not.toHaveBeenCalled();
    search.current = new URLSearchParams("color=teacher");
    view.rerender(<AddressFollowsNavigation onChange={changed} />);
    expect(changed).toHaveBeenCalledTimes(1);
    search.current = new URLSearchParams("");
    view.rerender(<AddressFollowsNavigation onChange={changed} />);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("says nothing when the address is the same one the router gave before, which is a draw of the page and no navigation", () => {
    const changed = vi.fn();
    const view = render(<AddressFollowsNavigation onChange={changed} />);
    view.rerender(<AddressFollowsNavigation onChange={changed} />);
    view.rerender(<AddressFollowsNavigation onChange={changed} />);
    expect(changed).not.toHaveBeenCalled();
  });

  it("draws nothing", () => {
    const view = render(<AddressFollowsNavigation onChange={() => undefined} />);
    expect(view.container).toBeEmptyDOMElement();
  });
});
