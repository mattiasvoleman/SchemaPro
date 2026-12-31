import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { api } from "@/lib/api";
import { WeeklyLimitCard } from "./weekly-limit-card";

/** The school's limit for the warning: an empty field is no limit, never a limit of zero. */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { put: vi.fn() } };
});
const put = api.put as unknown as Mock;
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile: { adminProfile: "FULL" } }), useReadOnly: () => false }));

function renderCard(limit: number | null) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <WeeklyLimitCard limit={limit} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  put.mockResolvedValue({ weeklyLimit: null });
});

describe("the weekly limit", () => {
  it.each([
    ["", null],
    ["4", 4],
  ])("saves what the field says: %j", async (typed, sent) => {
    const user = userEvent.setup();
    renderCard(3);
    const field = screen.getByRole("spinbutton", { name: /^Högst per elev och vecka/ });
    await user.clear(field);
    if (typed !== "") await user.type(field, typed);
    await user.click(screen.getByRole("button", { name: "Spara" }));
    expect(put).toHaveBeenCalledWith("/api/v1/coming/settings", { weeklyLimit: sent });
  });
});
