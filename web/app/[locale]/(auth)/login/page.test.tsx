import { isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { LoginForm } from "./login-form";
import LoginPage from "./page";

vi.mock("next-intl/server", () => ({ getLocale: async () => "sv", getTranslations: async () => (key: string) => key }));

/** What the server hands the form for `?handbok=`: the form goes to `path` with window.location, so it must be one of ours. */
async function handed(handbok: string | string[] | undefined) {
  const find = (node: ReactNode): { handbook?: { name: string; path: string } } | null => {
    if (Array.isArray(node)) return node.map(find).find(Boolean) ?? null;
    if (!isValidElement<{ children?: ReactNode }>(node)) return null;
    return node.type === LoginForm ? (node.props as { handbook?: { name: string; path: string } }) : find(node.props.children);
  };
  return find(await LoginPage({ searchParams: Promise.resolve({ handbok }) }))!.handbook;
}

describe("the sign-in page and ?handbok=", () => {
  it("hands the form one of the three handbooks, in the page's language", async () => {
    expect(await handed("larare")).toEqual({ name: "larare", path: "/sv/handbok/larare" });
  });

  it.each([undefined, "", "//elsewhere.example", "https://elsewhere.example", "admin", ["larare", "anvandare"]])("hands it nothing for %j", async (value) => {
    expect(await handed(value)).toBeUndefined();
  });
});
