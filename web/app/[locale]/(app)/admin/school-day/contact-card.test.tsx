import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { SchoolContact } from "@/lib/school-contact";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { ContactCard } from "./contact-card";

/** Skolans telefon och e-post: who changes it, what is sent, and what a wrong number or a refused save says. */

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));
const profile = vi.hoisted(() => ({ readOnly: false, admin: "EXPEDITION" as string | undefined }));
vi.mock("@/components/profile-context", () => ({
  useReadOnly: () => profile.readOnly,
  useProfile: () => ({ profile: { adminProfile: profile.admin } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const SAVED: SchoolContact = { absencePhone: "08-123 45 67", phone: null, email: "expeditionen@skola.example" };

const draw = (locale: "sv" | "en" = "sv") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale={locale} timeZone="Europe/Stockholm" messages={locale === "sv" ? sv : en} onError={(error) => { throw error; }}>
        <ContactCard />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );

const absence = () => screen.findByRole("textbox", { name: /Telefon för frånvaroanmälan/ });
const office = () => screen.getByRole("textbox", { name: /Expeditionens telefon/ });
const email = () => screen.getByRole("textbox", { name: /Skolans e-post/ });
const save = () => screen.queryByRole("button", { name: "Spara kontaktuppgifterna" });

beforeEach(() => {
  vi.clearAllMocks();
  profile.readOnly = false;
  profile.admin = "EXPEDITION";
  api.get.mockResolvedValue(SAVED);
  api.put.mockImplementation((_path: string, body: SchoolContact) => Promise.resolve(body));
});

describe("ContactCard", () => {
  it("shows what is saved, and has nothing to save until something is changed", async () => {
    draw();
    expect(await absence()).toHaveValue("08-123 45 67");
    expect(office()).toHaveValue("");
    expect(email()).toHaveValue("expeditionen@skola.example");
    expect(api.get).toHaveBeenCalledWith("/api/v1/school-contact");
    expect(save()).toBeDisabled();
  });

  it("sends all three, trimmed, and an emptied field as null", async () => {
    const user = userEvent.setup();
    draw();
    await user.clear(await absence());
    await user.type(office(), " +46 (0)8 765 43 21 ");
    await user.click(save()!);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Kontaktuppgifterna är sparade."));
    expect(api.put).toHaveBeenCalledExactlyOnceWith("/api/v1/school-contact", {
      absencePhone: null,
      phone: "+46 (0)8 765 43 21",
      email: "expeditionen@skola.example",
    });
    expect(office()).toHaveValue("+46 (0)8 765 43 21");
    expect(save()).toBeDisabled();
  });

  it("says at the field what is wrong, goes there and sends nothing", async () => {
    const user = userEvent.setup();
    draw();
    await user.type(await absence(), " knapp 2");
    await user.clear(email());
    await user.type(email(), "expeditionen");
    await user.click(save()!);
    expect(await absence()).toHaveAccessibleDescription(/Skriv ett telefonnummer/);
    expect(await absence()).toHaveFocus();
    expect(email()).toHaveAccessibleDescription(/Skriv en e-postadress/);
    expect(api.put).not.toHaveBeenCalled();
    await user.clear(await absence());
    expect(await absence()).not.toHaveAccessibleDescription(/Skriv ett telefonnummer/);
    expect(email()).toHaveAccessibleDescription(/Skriv en e-postadress/);
  });

  it("keeps what was typed when the save is refused", async () => {
    const user = userEvent.setup();
    api.put.mockRejectedValue(new ApiError(503, "Service Unavailable"));
    draw();
    await absence();
    await user.type(office(), "08-765 43 21");
    await user.click(save()!);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(office()).toHaveValue("08-765 43 21");
    expect(save()).toBeEnabled();
  });

  it.each([
    ["LASARE", false],
    ["REKTOR", true],
  ])("is read and not written by a profile without Drift, or while the school is read-only: %s, %s", async (admin, readOnly) => {
    profile.admin = admin;
    profile.readOnly = readOnly;
    draw();
    expect(await absence()).toHaveAttribute("readonly");
    expect(save()).toBeNull();
    expect(screen.getByText("Du kan läsa uppgifterna men inte ändra dem.")).toBeInTheDocument();
  });

  it("says when it cannot be read, and draws no empty form over it", async () => {
    api.get.mockRejectedValue(new ApiError(500, "Internal Server Error"));
    draw("en");
    expect(await screen.findByText("The contact details could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
