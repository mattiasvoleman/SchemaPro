import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { createTranslator } from "use-intl/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import sv from "@/messages/sv.json";
import { ProposalPanel, type Proposal } from "./proposal-panel";

/**
 * Föreslå rastvakter: the dialog shows what the gateway proposed, writes only
 * the ticked rows and only on the button that says how many, shows a refusal
 * with its row and asks again, and Ångra takes back what was made and says
 * which passes stayed. The sentences are the catalogue's own, so a value the
 * page forgot to hand a sentence would show here.
 */

const server = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: server }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as "supervision" }),
}));

const row = (userId: string, dayOfWeek: number, rest: Partial<Proposal["shifts"][number]> = {}): Proposal["shifts"][number] => ({
  areaId: "garden",
  userId,
  dayOfWeek,
  startTime: "10:00",
  endTime: "10:20",
  validFrom: "2027-01-04",
  validTo: null,
  from: "2027-01-04",
  to: "2027-06-07",
  minutesBefore: 20,
  ramLeft: null,
  ...rest,
});
const PROPOSAL: Proposal = {
  basis: "ALL_TEACHERS",
  shifts: [row("anna", 1), row("bo", 2, { minutesBefore: 0 })],
  unfilled: [
    {
      areaId: "garden",
      dayOfWeek: 3,
      startTime: "10:00",
      endTime: "10:20",
      from: "2027-01-06",
      to: "2027-06-09",
      missing: 1,
      reasons: { LESSON: 2, AWAY: 1 },
    },
  ],
};
const created = (id: string, userId: string, dayOfWeek: number) => ({
  id,
  academicYearId: "year-1",
  areaId: "garden",
  userId,
  dayOfWeek,
  startTime: "10:00",
  endTime: "10:20",
  validFrom: "2027-01-04",
  validTo: null,
  note: null,
  inactiveFrom: null,
  lessonClashes: [],
});

const NAMES: Record<string, string> = { anna: "Anna Lind", bo: "Bo Ek" };

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <button type="button" onClick={() => setOpen(true)}>
        öppna
      </button>
      <ProposalPanel
        yearId="year-1"
        open={open}
        onOpenChange={setOpen}
        nameOf={(id) => NAMES[id] ?? id}
        areaName={() => "Skolgården"}
        dayName={(day) => ["", "måndag", "tisdag", "onsdag"][day] ?? ""}
      />
    </QueryClientProvider>
  );
}

const dialog = () => screen.findByRole("dialog");

describe("ProposalPanel", () => {
  beforeEach(() => {
    server.get.mockReset().mockResolvedValue(PROPOSAL);
    server.post.mockReset();
    toasts.success.mockReset();
    toasts.error.mockReset();
  });

  it("shows who and why, and the gaps nobody can take with what stopped them", async () => {
    render(<Harness />);
    const box = await dialog();
    const list = await within(box).findByRole("list", { name: "Föreslagna pass" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "måndag 10:00–10:20, Skolgården: Anna Lind2027-01-04 – 2027-06-07 · 20 min rastvakt i veckan före passet",
      "tisdag 10:00–10:20, Skolgården: Bo Ek2027-01-04 – 2027-06-07 · 0 min rastvakt i veckan före passet",
    ]);
    expect(box).toHaveTextContent("Ingen lärare har uppdraget Rastvakt");
    expect(box).toHaveTextContent("onsdag 10:00–10:20, Skolgården: en vakt saknas. Av de tillfrågade: 2 har lektion, 1 är borta de flesta av dagarna.");
    expect(server.get).toHaveBeenCalledWith("/api/v1/supervision-proposal?academicYearId=year-1");
    expect(server.post).not.toHaveBeenCalled();
  });

  it("says what was left of the uppdrag, and that a filled one is filled", async () => {
    server.get.mockResolvedValue({ basis: "UPPDRAG", shifts: [row("anna", 1, { ramLeft: 40 }), row("bo", 2, { ramLeft: -5 })], unfilled: [] });
    render(<Harness />);
    const box = await dialog();
    await within(box).findByRole("list", { name: "Föreslagna pass" });
    expect(box).toHaveTextContent("40 min kvar av uppdraget före passet");
    expect(box).toHaveTextContent("uppdragets tid är redan fylld");
    expect(box).toHaveTextContent("Bara lärare med uppdraget Rastvakt föreslås");
  });

  it("creates only the ticked rows, closes, and keeps Ångra on the page with the focus", async () => {
    server.post.mockResolvedValueOnce({ shifts: [created("new-1", "anna", 1)] });
    const user = userEvent.setup();
    render(<Harness />);
    const box = await dialog();
    await user.click(await within(box).findByRole("checkbox", { name: /Bo Ek/ }));
    await user.click(within(box).getByRole("button", { name: "Skapa ett pass" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(server.post).toHaveBeenCalledWith("/api/v1/supervision-shifts/batch", {
      academicYearId: "year-1",
      shifts: [{ areaId: "garden", userId: "anna", dayOfWeek: 1, startTime: "10:00", endTime: "10:20", validFrom: "2027-01-04", validTo: null }],
    });
    expect(screen.getByRole("status")).toHaveTextContent("Ett rastvaktspass skapades.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Ångra" })).toHaveFocus());
  });

  it("disables the button when every row is unticked", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const box = await dialog();
    await user.click(await within(box).findByRole("checkbox", { name: /Anna Lind/ }));
    await user.click(within(box).getByRole("checkbox", { name: /Bo Ek/ }));
    expect(within(box).getByRole("button", { name: "Skapa 0 pass" })).toBeDisabled();
  });

  it("says a refused batch with its row and reason, and asks for the proposal again", async () => {
    server.post.mockRejectedValueOnce(
      new ApiError(409, "Rad 2…", "SUPERVISION_PROPOSAL_STALE", { row: 2, area: "Skolgården", start: "10:00", end: "10:20", reason: "LESSON" }),
    );
    const user = userEvent.setup();
    render(<Harness />);
    const box = await dialog();
    await user.click(await within(box).findByRole("button", { name: "Skapa 2 pass" }));
    expect(await within(box).findByRole("alert")).toHaveTextContent(
      "Inget pass skapades. Rad 2 (Skolgården 10:00–10:20) går inte längre: en lektion ligger i vägen. Förslaget är hämtat på nytt.",
    );
    await waitFor(() => expect(server.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps what was unticked after a refused batch, also where another teacher is proposed for it", async () => {
    server.get.mockResolvedValueOnce(PROPOSAL).mockResolvedValue({ ...PROPOSAL, shifts: [row("anna", 1), row("cia", 2)] });
    server.post
      .mockRejectedValueOnce(new ApiError(409, "Rad 1…", "SUPERVISION_PROPOSAL_STALE", { row: 1, area: "Skolgården", start: "10:00", end: "10:20", reason: "LESSON" }))
      .mockResolvedValueOnce({ shifts: [created("new-1", "anna", 1)] });
    const user = userEvent.setup();
    render(<Harness />);
    const box = await dialog();
    await user.click(await within(box).findByRole("checkbox", { name: /Bo Ek/ }));
    await user.click(within(box).getByRole("button", { name: "Skapa ett pass" }));
    expect(await within(box).findByRole("checkbox", { name: /cia/ })).not.toBeChecked();
    await waitFor(() => expect(within(box).getByRole("button", { name: "Skapa ett pass" })).toBeEnabled());
    await user.click(within(box).getByRole("button", { name: "Skapa ett pass" }));
    expect(server.post.mock.calls[1]![1].shifts.map((shift: { userId: string }) => shift.userId)).toEqual(["anna"]);
  });

  it("creates 300 at a time and says so", async () => {
    // Two places in each stretch: the keys tell them apart.
    const many = Array.from({ length: 302 }, (_, index) => row(`t${index}`, 1, { startTime: `${String(Math.floor(index / 2)).padStart(4, "0")}` }));
    server.get.mockResolvedValue({ basis: "ALL_TEACHERS", shifts: many, unfilled: [] });
    server.post.mockResolvedValueOnce({ shifts: [created("new-1", "anna", 1)] });
    const user = userEvent.setup();
    render(<Harness />);
    const box = await dialog();
    expect(await within(box).findByText("De första 300 passen skapas. Öppna förslaget igen för resten.")).toBeInTheDocument();
    await user.click(within(box).getByRole("button", { name: "Skapa 300 pass" }));
    const sent = server.post.mock.calls[0]![1].shifts as { userId: string }[];
    expect([sent.length, sent[0]!.userId, sent[299]!.userId]).toEqual([300, "t0", "t299"]);
  });

  it("takes back what it made, sends each pass as it was made, and names the ones that stayed", async () => {
    server.post
      .mockResolvedValueOnce({ shifts: [created("new-1", "anna", 1), created("new-2", "bo", 2)] })
      .mockResolvedValueOnce({ removed: ["new-1"], kept: [{ id: "new-2", reason: "HAS_COVER" }] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await within(await dialog()).findByRole("button", { name: "Skapa 2 pass" }));
    await user.click(await screen.findByRole("button", { name: "Ångra" }));
    expect(server.post).toHaveBeenLastCalledWith("/api/v1/supervision-shifts/batch/undo", {
      shifts: [
        { id: "new-1", areaId: "garden", userId: "anna", dayOfWeek: 1, startTime: "10:00", endTime: "10:20", validFrom: "2027-01-04", validTo: null },
        { id: "new-2", areaId: "garden", userId: "bo", dayOfWeek: 2, startTime: "10:00", endTime: "10:20", validFrom: "2027-01-04", validTo: null },
      ],
    });
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("Ett pass togs bort.");
    expect(notice).toHaveTextContent("Ett pass står kvar:");
    expect(notice).toHaveTextContent("tisdag 10:00–10:20, Skolgården: Bo Ek – har ett beslut på vikarietavlan");
    expect(screen.queryByRole("button", { name: "Ångra" })).not.toBeInTheDocument();
  });

  it("says a failed proposal rather than an empty one", async () => {
    server.get.mockRejectedValue(new ApiError(503, "nej"));
    render(<Harness />);
    const box = await dialog();
    expect(await within(box).findByText("Förslaget kunde inte hämtas.")).toBeInTheDocument();
    expect(within(box).getByRole("button", { name: "Skapa 0 pass" })).toBeDisabled();
  });
});
