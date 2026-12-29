import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HandbookSectionLink } from "./handbook-section-link";

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, unknown>) => `${key}(${Object.values(values ?? {}).join("|")})`,
}));

afterEach(cleanup);

describe("a card's link into the handbook", () => {
  // The cards' own tests run in Swedish, the default, where a lost language would not show.
  it("keeps the page's language in the address", () => {
    render(<HandbookSectionLink section={{ anchor: "s39", number: "3.9" }} />);
    expect(screen.getByRole("link", { name: "openSection(3.9)" })).toHaveAttribute("href", "/en/handbok/anvandare#s39");
  });
});
