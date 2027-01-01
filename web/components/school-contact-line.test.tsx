import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import type { SchoolContact } from "@/lib/school-contact";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { SchoolContactLine } from "./school-contact-line";

/** How the school is reached, as families see it: what is filled in and nothing else. */

vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get: vi.fn() } }));
const get = vi.mocked(api.get);
afterEach(cleanup);

const ALL: SchoolContact = { absencePhone: "010-123 45 67", phone: "+46 (0)10 123 45 00", email: "skolan@example.com" };

async function shown(answer: SchoolContact | Error, messages: typeof sv = sv, locale = "sv") {
  get.mockReset();
  if (answer instanceof Error) get.mockRejectedValue(answer);
  else get.mockResolvedValue(answer);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="Europe/Stockholm">
        <SchoolContactLine />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.isFetching()).toBe(0));
  return screen.queryByRole("region", { name: messages.schoolContact.line.title });
}

const links = () => screen.queryAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);

describe("SchoolContactLine", () => {
  it("names the number for absence, the office and the address, each to dial or write to", async () => {
    const line = await shown(ALL);
    expect(line!.textContent).toBe("Anmäl frånvaro på telefon:010-123 45 67Expeditionen:+46 (0)10 123 45 00Skolans e-post:skolan@example.com");
    expect(links()).toEqual([
      ["010-123 45 67", "tel:0101234567"],
      ["+46 (0)10 123 45 00", "tel:+46101234500"],
      ["skolan@example.com", "mailto:skolan@example.com"],
    ]);
    expect(get.mock.calls.map(([path]) => path)).toEqual(["/api/v1/school-contact"]);
  });

  it("says one number for both once, however it is written", async () => {
    const line = await shown({ absencePhone: "010-123 45 67", phone: "010 1234567", email: null });
    expect(line!.textContent).toBe("Skolans telefon, också för att anmäla frånvaro:010 1234567");
  });

  it.each([
    ["absencePhone", "Anmäl frånvaro på telefon:010-123 45 67"],
    ["phone", "Expeditionen:+46 (0)10 123 45 00"],
    ["email", "Skolans e-post:skolan@example.com"],
  ] as const)("names %s alone when that is all there is", async (field, text) => {
    const line = await shown({ absencePhone: null, phone: null, email: null, [field]: ALL[field] });
    expect(line!.textContent).toBe(text);
  });

  it("draws nothing where nothing is filled in, and nothing when the read fails", async () => {
    expect(await shown({ absencePhone: null, phone: null, email: null })).toBeNull();
    expect(document.body.textContent).toBe("");
    cleanup();
    expect(await shown(new Error("no"))).toBeNull();
    expect(document.body.textContent).toBe("");
  });

  it("writes to the address as it stands, whatever is in it", async () => {
    await shown({ absencePhone: null, phone: null, email: "frånvaro?cc=a&b@skolan.example" });
    expect(links()).toEqual([["frånvaro?cc=a&b@skolan.example", "mailto:fr%C3%A5nvaro%3Fcc%3Da%26b@skolan.example"]]);
  });

  it("speaks English to an English reader", async () => {
    const line = await shown(ALL, en as unknown as typeof sv, "en");
    expect(line!.textContent).toContain("Report absence by telephone:010-123 45 67");
  });
});
