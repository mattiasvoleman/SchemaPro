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

/** A row stands for one part, its own dates, unless the parts are said. */
const row = (userId: string, dayOfWeek: number, rest: Partial<Proposal["shifts"][number]> = {}): Proposal["shifts"][number] => ({
  parts: [{ from: rest.from ?? "2027-01-04", to: rest.to ?? "2027-06-07" }],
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
/** A second pass with dates of its own: what names a row by them must name the right one. */
const SPRING = row("bo", 2, { minutesBefore: 0, from: "2027-03-02", to: "2027-06-08", validFrom: "2027-03-02" });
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

  it("says what was left of the uppdrag, and who has no time left in it", async () => {
    server.get.mockResolvedValue({ basis: "UPPDRAG", shifts: [row("anna", 1, { ramLeft: 40 })], unfilled: [{ ...PROPOSAL.unfilled[0]!, reasons: { RAM: 2 } }] });
    render(<Harness />);
    const box = await dialog();
    await within(box).findByRole("list", { name: "Föreslagna pass" });
    expect(box).toHaveTextContent("40 min kvar av uppdraget före passet");
    expect(box).toHaveTextContent("Av de tillfrågade: 2 har inte tid kvar i uppdraget då.");
    expect(box).toHaveTextContent("Bara lärare med uppdraget Rastvakt föreslås, först den med mest kvar av uppdragets tid. Ingen får mer rastvakt i veckan än uppdraget säger.");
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

  it("says a refused batch with its pass by weekday, time, area and dates, and asks for the proposal again", async () => {
    server.get.mockResolvedValue({ ...PROPOSAL, shifts: [row("anna", 1), SPRING] });
    server.post.mockRejectedValueOnce(
      new ApiError(409, "Läraren…", "SUPERVISION_PROPOSAL_STALE", { row: 2, area: "Skolgården", day: 2, start: "10:00", end: "10:20", reason: "LESSON" }),
    );
    const user = userEvent.setup();
    render(<Harness />);
    const box = await dialog();
    await user.click(await within(box).findByRole("button", { name: "Skapa 2 pass" }));
    expect(await within(box).findByRole("alert")).toHaveTextContent(
      "Inget pass skapades. tisdag 10:00–10:20, Skolgården, 2027-03-02 – 2027-06-08: passet går inte längre – en lektion ligger i vägen. Förslaget är hämtat på nytt.",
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

  it("drops the line about a refused batch when the dialog is closed", async () => {
    server.post.mockRejectedValueOnce(new ApiError(409, "Luckan…", "SUPERVISION_GAP_FILLED", { row: 1, area: "Skolgården", day: 1, start: "10:00", end: "10:20" }));
    const user = userEvent.setup();
    render(<Harness />);
    const box = await dialog();
    await user.click(await within(box).findByRole("button", { name: "Skapa 2 pass" }));
    expect(await within(box).findByRole("alert")).toHaveTextContent("måndag 10:00–10:20, Skolgården, 2027-01-04 – 2027-06-07: luckan har ändrats eller fyllts sedan förslaget hämtades.");
    await user.click(within(box).getByRole("button", { name: "Avbryt" }));
    await user.click(screen.getByRole("button", { name: "öppna" }));
    const again = await dialog();
    await within(again).findByRole("list", { name: "Föreslagna pass" });
    expect(within(again).queryByRole("alert")).not.toBeInTheDocument();
  });

  /** A break that wants two: both rows are one stretch. */
  const TWO = { basis: "ALL_TEACHERS" as const, shifts: [row("anna", 1), row("bo", 1)], unfilled: [] };
  const box = (name: RegExp) => screen.findByRole("checkbox", { name });
  const reopen = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "öppna" }));
  };

  it("takes out one row for one pass when the break is cut and somebody else has the later part", async () => {
    const autumn = row("anna", 1, { to: "2027-02-22" });
    const spring = row("bo", 1, { from: "2027-03-01", validFrom: "2027-03-01" });
    server.get.mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1)] }).mockResolvedValue({ ...TWO, shifts: [autumn, spring] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Anna Lind/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    expect(await box(/Bo Ek/)).toBeChecked();
    expect(await box(/Anna Lind/)).not.toBeChecked();
  });

  it("takes out the pass of one rast, not the same teacher’s pass on another", async () => {
    server.get.mockResolvedValue({ ...TWO, shifts: [row("anna", 1), row("anna", 2)] });
    const user = userEvent.setup();
    render(<Harness />);
    const both = () => screen.findAllByRole("checkbox", { name: /Anna Lind/ });
    await user.click((await both())[0]!);
    expect((await both())[0]).not.toBeChecked();
    expect((await both())[1]).toBeChecked();
  });

  it("keeps both parts of a pass taken out when another row is clicked afterwards", async () => {
    const whole = [row("anna", 1), row("bo", 2)];
    // Neither part ends where the whole did.
    const parts = [row("anna", 1, { to: "2027-02-22" }), row("anna", 1, { from: "2027-03-01", validFrom: "2027-03-01", to: "2027-05-31" }), row("bo", 2)];
    server.get.mockResolvedValueOnce({ ...TWO, shifts: whole }).mockResolvedValue({ ...TWO, shifts: parts });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Anna Lind/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    await user.click(await box(/Bo Ek/));
    for (const part of await screen.findAllByRole("checkbox", { name: /Anna Lind/ })) expect(part).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Skapa 0 pass" })).toBeDisabled();
  });

  it("says the dates of a gap nobody can take, which part of the läsår it is", async () => {
    const part = PROPOSAL.unfilled[0]!;
    server.get.mockResolvedValue({ ...PROPOSAL, unfilled: [{ ...part, to: "2027-02-24" }, { ...part, from: "2027-03-03" }] });
    render(<Harness />);
    const text = await dialog();
    await within(text).findByRole("list", { name: "Föreslagna pass" });
    expect(text).toHaveTextContent("2027-01-06 – 2027-02-24");
    expect(text).toHaveTextContent("2027-03-03 – 2027-06-09");
  });

  it("keeps a pass taken out of a stretch taken out after the other was created", async () => {
    server.get.mockResolvedValueOnce(TWO).mockResolvedValue({ ...TWO, shifts: [row("bo", 1)] });
    server.post.mockResolvedValueOnce({ shifts: [created("new-1", "anna", 1)] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Bo Ek/));
    await user.click(screen.getByRole("button", { name: "Skapa ett pass" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await reopen(user);
    expect(await box(/Bo Ek/)).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Skapa 0 pass" })).toBeDisabled();
  });

  it("takes out as many of a stretch as were taken out: the same teacher's, else from the bottom", async () => {
    // Somebody filled a place by hand and Bo's row is gone: one was taken out, so one stays out.
    server.get.mockResolvedValueOnce(TWO).mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1)] })
      // Somebody else is proposed above Bo: Bo's own stays out, not the bottom one.
      .mockResolvedValue({ ...TWO, shifts: [row("bo", 1), row("cia", 1)] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Bo Ek/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    expect(await box(/Anna Lind/)).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    // The same teacher first: Bo again.
    expect(await box(/Bo Ek/)).not.toBeChecked();
    expect(await box(/cia/)).toBeChecked();
  });

  it("keeps a pass taken out when its stretch is cut in two or ends elsewhere, and gives the tick back part by part", async () => {
    const autumn = { to: "2027-03-29", validTo: "2027-03-29" };
    const spring = { from: "2027-04-05", validFrom: "2027-04-05" };
    server.get
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1), row("bo", 1)] })
      // The break is two parts now, the later one ending where the whole one did.
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1, autumn), row("bo", 1, autumn), row("anna", 1, spring)] })
      // Only the autumn is short of anybody, and it ends a week earlier.
      .mockResolvedValue({ ...TWO, shifts: [row("anna", 1, { to: "2027-03-22", validTo: "2027-03-22" })] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Anna Lind/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    const parts = async () => within(await dialog()).findAllByRole("checkbox", { name: /Anna Lind/ });
    expect((await parts()).map((part) => (part as HTMLInputElement).checked)).toEqual([false, false]);
    expect(await box(/Bo Ek/)).toBeChecked();
    // The tick of one part is that part's alone, the earlier one's and the later one's.
    const ticks = async () => (await parts()).map((part) => (part as HTMLInputElement).checked);
    await user.click((await parts())[0]!);
    expect(await ticks()).toEqual([true, false]);
    await user.click((await parts())[0]!);
    await user.click((await parts())[1]!);
    expect(await ticks()).toEqual([false, true]);
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    expect(await box(/Anna Lind/)).not.toBeChecked();
  });

  it("keeps what was taken out of a stretch with fewer rows now, when a row of another is ticked", async () => {
    const cia = row("cia", 2);
    server.get
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1), row("bo", 1), cia] })
      // A place of Monday's is filled by hand for now: one row shows of the two taken out.
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1), cia] })
      .mockResolvedValue({ ...TWO, shifts: [row("anna", 1), row("dan", 1), cia] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Anna Lind/));
    await user.click(await box(/Bo Ek/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    await user.click(await box(/cia/));
    await user.click(await box(/cia/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    expect(await box(/Anna Lind/)).not.toBeChecked();
    expect(await box(/dan/)).not.toBeChecked();
    expect(await box(/cia/)).toBeChecked();
  });

  it("puts the tick back on the row clicked, whichever was taken out", async () => {
    server.get.mockResolvedValue(TWO);
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Anna Lind/));
    await user.click(await box(/Bo Ek/));
    await user.click(await box(/Anna Lind/));
    expect(await box(/Anna Lind/)).toBeChecked();
    expect(await box(/Bo Ek/)).not.toBeChecked();
    await user.click(await box(/Bo Ek/));
    expect(screen.getByRole("button", { name: "Skapa 2 pass" })).toBeEnabled();
  });

  /** The autumn, the spring after it, and a row joined of the two. */
  const AUTUMN = { to: "2027-03-15", validTo: "2027-03-15" };
  const LATER = { from: "2027-03-22", validFrom: "2027-03-22" };
  const JOINED = { parts: [{ from: "2027-01-04", to: "2027-03-15" }, { from: "2027-03-22", to: "2027-06-07" }] };

  it("keeps a joined row unticked that holds what was taken out, and gives the tick to all its parts", async () => {
    server.get
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1, AUTUMN), row("bo", 1, LATER)] })
      // The autumn is proposed for the spring's teacher too: one row of two parts.
      .mockResolvedValueOnce({ ...TWO, shifts: [row("bo", 1, JOINED)] })
      .mockResolvedValue({ ...TWO, shifts: [row("anna", 1, AUTUMN), row("bo", 1, LATER)] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Anna Lind/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    await waitFor(() => expect(server.get).toHaveBeenCalledTimes(2));
    expect(await box(/Bo Ek/)).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Skapa 0 pass" })).toBeDisabled();
    await user.click(await box(/Bo Ek/));
    expect(await box(/Bo Ek/)).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    expect(await box(/Anna Lind/)).toBeChecked();
    expect(await box(/Bo Ek/)).toBeChecked();
  });

  it("takes every part of a joined row out with one click, and puts every part back with one", async () => {
    const one = { ...TWO, shifts: [row("anna", 1, JOINED)] };
    const two = { ...TWO, shifts: [row("anna", 1, AUTUMN), row("anna", 1, LATER)] };
    server.get.mockResolvedValueOnce(one).mockResolvedValueOnce(two).mockResolvedValueOnce(one).mockResolvedValue(two);
    const user = userEvent.setup();
    render(<Harness />);
    const boxes = async () => within(await dialog()).findAllByRole("checkbox");
    const ticks = async () => (await boxes()).map((part) => (part as HTMLInputElement).checked);
    const again = async () => {
      await user.click(screen.getByRole("button", { name: "Avbryt" }));
      await reopen(user);
    };
    await user.click(await box(/Anna Lind/));
    await again();
    expect(await ticks()).toEqual([false, false]);
    // The autumn back: the spring is still out, so the joined row is too.
    await user.click((await boxes())[0]!);
    await again();
    expect(await ticks()).toEqual([false]);
    await user.click(await box(/Anna Lind/));
    await again();
    expect(await ticks()).toEqual([true, true]);
  });

  it("takes out as many joined rows as were taken out where another teacher is proposed, and sends a row without its parts", async () => {
    server.get
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1, JOINED), row("bo", 2, JOINED)] })
      .mockResolvedValue({ ...TWO, shifts: [row("cia", 1, JOINED), row("bo", 2, JOINED)] });
    server.post.mockResolvedValueOnce({ shifts: [created("new-1", "bo", 2)] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Anna Lind/));
    await user.click(screen.getByRole("button", { name: "Avbryt" }));
    await reopen(user);
    expect(await box(/cia/)).not.toBeChecked();
    expect(await box(/Bo Ek/)).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Skapa ett pass" }));
    expect(server.post.mock.calls[0]![1].shifts).toEqual([
      { areaId: "garden", userId: "bo", dayOfWeek: 2, startTime: "10:00", endTime: "10:20", validFrom: "2027-01-04", validTo: null },
    ]);
  });

  it("ticks only the row clicked where a joined row stands above it", async () => {
    server.get.mockResolvedValue({ ...TWO, shifts: [row("anna", 1, JOINED), row("bo", 1), row("cia", 1)] });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await box(/Bo Ek/));
    await user.click(await box(/cia/));
    expect(await box(/Anna Lind/)).toBeChecked();
    expect(await box(/Bo Ek/)).not.toBeChecked();
    expect(await box(/cia/)).not.toBeChecked();
  });

  it("keeps what a joined row was unticked for, part by part, when another row is clicked and the joined row is cut again", async () => {
    const FEB = { to: "2027-02-15", validTo: "2027-02-15" };
    const REST = { from: "2027-02-22", validFrom: "2027-02-22" };
    server.get
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1, AUTUMN), row("cia", 2)] })
      .mockResolvedValueOnce({ ...TWO, shifts: [row("anna", 1, { parts: [{ from: "2027-01-04", to: "2027-02-15" }, { from: "2027-02-22", to: "2027-06-07" }] }), row("cia", 2)] })
      .mockResolvedValue({ ...TWO, shifts: [row("anna", 1, FEB), row("anna", 1, REST), row("cia", 2)] });
    const user = userEvent.setup();
    render(<Harness />);
    const again = async () => {
      await user.click(screen.getByRole("button", { name: "Avbryt" }));
      await reopen(user);
    };
    await user.click(await box(/Anna Lind/));
    await again();
    await user.click(await box(/cia/));
    await again();
    const ticks = within(await dialog()).getAllByRole("checkbox").map((part) => (part as HTMLInputElement).checked);
    expect(ticks).toEqual([false, false, false]);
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
    server.get.mockResolvedValue({ ...PROPOSAL, shifts: [row("anna", 1), SPRING] });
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
    expect(notice).toHaveTextContent("tisdag 10:00–10:20, Skolgården, 2027-03-02 – 2027-06-08: Bo Ek – har ett beslut på vikarietavlan");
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
