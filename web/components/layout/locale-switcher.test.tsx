/** The language menu: the page's query goes along, and a page that holds something unsaved is asked about first. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardLeaving } from "@/lib/leave-guard";
import { LocaleSwitcher } from "./locale-switcher";

// Environment shims for Radix in jsdom (pointer capture, scroll) — not
// behaviour under test.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const routerMocks = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("@/i18n/navigation", () => ({
  useRouter: () => routerMocks,
  usePathname: () => "/admin/placements",
}));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

let confirm: ReturnType<typeof vi.spyOn>;
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  window.history.replaceState(null, "", "/sv/admin/placements?year=y1&week=3");
});
afterEach(() => {
  stop?.();
  stop = undefined;
  confirm.mockRestore();
});

const open = async () => {
  const user = userEvent.setup();
  render(<LocaleSwitcher />);
  await user.click(screen.getByRole("button", { name: "common.language" }));
  return user;
};
const choice = (name: string) => screen.getByRole("menuitemcheckbox", { name });

describe("LocaleSwitcher", () => {
  it("takes the page and its query to the other language", async () => {
    const user = await open();
    await user.click(choice("English"));

    expect(routerMocks.replace.mock.calls).toEqual([["/admin/placements?year=y1&week=3", { locale: "en" }]]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("takes a page without a query as it is", async () => {
    window.history.replaceState(null, "", "/sv/admin/placements");
    const user = await open();
    await user.click(choice("English"));

    expect(routerMocks.replace.mock.calls).toEqual([["/admin/placements", { locale: "en" }]]);
  });

  it("hands next-intl an address it puts the prefix before, query and all", async () => {
    const { getPathname } = await vi.importActual<typeof import("@/i18n/navigation")>("@/i18n/navigation");

    expect(getPathname({ href: "/admin/placements?year=y1&week=3", locale: "en" })).toBe("/en/admin/placements?year=y1&week=3");
    expect(getPathname({ href: "/?year=y1", locale: "en" })).toBe("/en?year=y1");
  });

  it.each([
    ["a no", false, 0],
    ["a yes", true, 1],
  ])("asks before leaving something unsaved behind, and does as %s says", async (_answer, yes, times) => {
    confirm.mockReturnValue(yes);
    stop = guardLeaving("Lämna sidan?");
    const user = await open();
    await user.click(choice("English"));

    expect(confirm).toHaveBeenCalledWith("Lämna sidan?");
    expect(routerMocks.replace).toHaveBeenCalledTimes(times);
  });

  it("asks when the language is chosen with the keyboard", async () => {
    confirm.mockReturnValue(false);
    stop = guardLeaving("Lämna sidan?");
    const user = await open();
    choice("English").focus();
    await user.keyboard("{Enter}");

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(routerMocks.replace).not.toHaveBeenCalled();
  });

  it("asks nothing for the language already shown", async () => {
    confirm.mockReturnValue(false);
    stop = guardLeaving("Lämna sidan?");
    const user = await open();
    await user.click(choice("Svenska"));

    expect(confirm).not.toHaveBeenCalled();
  });
});
