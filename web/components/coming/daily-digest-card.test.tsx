import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import { DailyDigestCard } from "./daily-digest-card";

/** The school's daily summary: the box shows what the school has, and saving keeps the weekly limit as it is. */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), put: vi.fn() } };
});
const get = api.get as unknown as Mock;
const put = api.put as unknown as Mock;
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const profile = { adminProfile: "FULL" };
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile }), useReadOnly: () => false }));

function renderCard() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <DailyDigestCard />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const box = () => screen.findByRole("checkbox", { name: sv.coming.digestField });

beforeEach(() => {
  vi.clearAllMocks();
  profile.adminProfile = "FULL";
  get.mockResolvedValue({ weeklyLimit: 3, dailyDigest: false });
  put.mockResolvedValue({ weeklyLimit: 3, dailyDigest: true });
});

describe("the daily summary", () => {
  it("is turned on by ticking and saving, with the weekly limit kept", async () => {
    const user = userEvent.setup();
    renderCard();
    expect(await box()).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Spara" })).toBeDisabled();
    await user.click(await box());
    await user.click(screen.getByRole("button", { name: "Spara" }));
    expect(put).toHaveBeenCalledWith("/api/v1/coming/settings", { weeklyLimit: 3, dailyDigest: true });
    expect(get).toHaveBeenCalledWith("/api/v1/coming/settings");
  });

  it("shows a school that has it on, and saves turning it off", async () => {
    get.mockResolvedValue({ weeklyLimit: null, dailyDigest: true });
    const user = userEvent.setup();
    renderCard();
    expect(await box()).toBeChecked();
    await user.click(await box());
    await user.click(screen.getByRole("button", { name: "Spara" }));
    expect(put).toHaveBeenCalledWith("/api/v1/coming/settings", { weeklyLimit: null, dailyDigest: false });
  });

  it("shows nothing until the school's answer is here: a box that says off would be saved as off", () => {
    get.mockReturnValue(new Promise(() => {}));
    renderCard();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows nothing where the gateway does not answer the setting yet", async () => {
    get.mockResolvedValue({ weeklyLimit: 3 });
    renderCard();
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("lets no one but those who decide change it", async () => {
    profile.adminProfile = "SCHEMALAGGARE";
    renderCard();
    expect(await box()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Spara" })).toBeDisabled();
  });
});
