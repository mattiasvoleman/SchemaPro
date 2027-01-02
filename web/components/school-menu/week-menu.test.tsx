import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import sv from "@/messages/sv.json";
import { DayMenu } from "./day-menu";
import { WeekMenu } from "./week-menu";

/**
 * The menu as it is read, under a week's schedule, through the gateway's route and the real messages.
 *
 * What this guards: each day is read with its weekday, today is marked for the eye and the ear, a weekend day with a text is
 * read, a week without a menu draws nothing, a read that fails is said, and a gateway without the route says nothing.
 */

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));

function renderWith(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  return render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  // Tuesday 12 January 2027.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-12T12:00:00"));
  api.get.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("WeekMenu", () => {
  it("reads the week from its Monday, marks today and reads a weekend day that has a text", async () => {
    api.get.mockResolvedValue({
      days: [
        { date: "2027-01-11", text: "Fisk\nLinsgryta" },
        { date: "2027-01-12", text: "Soppa" },
        { date: "2027-01-16", text: "Gröt" },
      ],
    });
    renderWith(<WeekMenu from="2027-01-11" />);
    expect(await screen.findByRole("heading", { name: "Matsedel" })).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith("/api/v1/menu?from=2027-01-11&to=2027-01-17");
    const [monday, tuesday, saturday] = screen.getAllByRole("listitem");
    expect(monday).toHaveTextContent("Matsedel måndag: Fisk, Linsgryta");
    expect(tuesday).toHaveTextContent("Tisdag (i dag)");
    expect(tuesday).toHaveTextContent("Matsedel tisdag (i dag): Soppa");
    expect(monday).not.toHaveTextContent("i dag");
    expect(saturday).toHaveTextContent("Matsedel lördag: Gröt");
  });

  it("draws nothing for a week without a menu", async () => {
    api.get.mockResolvedValue({ days: [] });
    const { container } = renderWith(<WeekMenu from="2027-01-11" />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("says when the menu cannot be read", async () => {
    api.get.mockRejectedValue(new ApiError(500, "boom"));
    renderWith(<WeekMenu from="2027-01-11" />);
    expect(await screen.findByText("Matsedeln kunde inte hämtas.")).toBeInTheDocument();
  });

  it("says nothing where the gateway has no menu to give", async () => {
    api.get.mockRejectedValue(new ApiError(404, "Not Found"));
    const { container } = renderWith(<WeekMenu from="2027-01-11" />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("DayMenu", () => {
  it("writes Matsedel above the dishes only where nothing else says what they are, and marks the school's words as Swedish", () => {
    const { container, rerender } = renderWith(<DayMenu day="måndag" text={"Fisk\nRis"} />);
    expect(screen.queryByText("Matsedel", { exact: true })).not.toBeInTheDocument();
    expect(container).toHaveTextContent("Matsedel måndag: Fisk, Ris");
    expect([...container.querySelectorAll('[lang="sv"]')].map((line) => line.textContent)).toEqual(["Fisk, ", "Ris"]);
    rerender(
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <DayMenu day="måndag" text="Fisk" named />
      </NextIntlClientProvider>,
    );
    expect(screen.getByText("Matsedel", { exact: true })).toHaveAttribute("aria-hidden", "true");
  });
});
