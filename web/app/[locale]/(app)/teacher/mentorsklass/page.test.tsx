import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import MentorClassPage from "./page";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, get } };
});
vi.mock("@/components/call-home/call-home-dialog", () => ({
  default: ({ pupil }: { pupil: { firstName: string; lastName: string } }) => <div role="dialog" aria-label={`${pupil.firstName} ${pupil.lastName}`} />,
}));

const renderPage = () =>
  render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MentorClassPage />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );

// In braces: a hook that returns the mock hands vitest a clean-up that calls it.
beforeEach(() => {
  get.mockReset();
});

describe("/teacher/mentorsklass", () => {
  it("lists the mentor's pupils by name and class, asks for no number, and opens Ring hem for the one pressed", async () => {
    get.mockResolvedValue({ pupils: [{ id: "p-1", firstName: "Jamal", lastName: "Sjö", className: "7A" }] });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Ring hem för Jamal Sjö" }));
    expect(screen.getByText("7A")).toBeInTheDocument();
    expect(screen.getByText("1 elev")).toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: "Jamal Sjö" })).toBeInTheDocument();
    expect(get.mock.calls).toEqual([["/api/v1/call-home/mentees"]]);
  });

  it("says so to a teacher who mentors nobody", async () => {
    get.mockResolvedValue({ pupils: [] });
    renderPage();
    expect(await screen.findByText("Du är inte mentor för någon elev i dag.")).toBeInTheDocument();
  });

  it("says that the list could not be loaded", async () => {
    get.mockRejectedValue(new Error("nere"));
    renderPage();
    expect(await screen.findByText("Eleverna kunde inte hämtas")).toBeInTheDocument();
  });
});
