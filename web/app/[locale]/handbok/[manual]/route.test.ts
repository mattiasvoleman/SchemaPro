import { describe, expect, it } from "vitest";
import { GET, dynamic, dynamicParams, generateStaticParams } from "./route";

/** The handbook's route: made at build time from docs/manual, for the three handbooks in both languages and for no other address. */
describe("GET /[locale]/handbok/[manual]", () => {
  it("is static, and has no page it was not built with", () => {
    expect(dynamic).toBe("force-static");
    expect(dynamicParams).toBe(false);
    expect(generateStaticParams().map(({ locale, manual }) => `${locale}/${manual}`)).toEqual([
      "sv/anvandare",
      "sv/larare",
      "sv/vardnadshavare",
      "en/anvandare",
      "en/larare",
      "en/vardnadshavare",
    ]);
  });

  it.each([
    ["anvandare", "Användarmanual"],
    ["larare", "Lärarmanual"],
    ["vardnadshavare", "vårdnadshavare"],
  ])("serves %s as a Swedish HTML page", async (manual, words) => {
    const response = await GET(new Request("https://web.example/"), { params: Promise.resolve({ manual }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const page = await response.text();
    expect(page).toContain('<html lang="sv">');
    expect(page).toContain(words);
    expect(page).not.toContain("<!--STYLES-->");
  });
});
