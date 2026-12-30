import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/api";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import type { FillProposal, FillRequest } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog, type FillDialogProps } from "./fill-dialog";
import sv from "@/messages/sv.json";

/*
 * LÄGG DET SOM BLEV ÖVER, PASS FÖR PASS (E21): one press runs *Föreslå det som blev över* round after round and pass after pass, taking each round in as Ta in does, until a pass lays
 * nothing. What is held here is the dialog's part of it: which button, what it asks and writes, the history it leaves (each round its own version and Ångra), the sum, and the stops.
 * The order of the passes is lib/fill-passes.test.ts's.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
const release = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), FILL_MAX_BRICKS: 80, proposeFill: propose, applyFill: apply, undoFill: undo, releaseFill: release }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const brick = (group: string, nth: number): TrayBrick => ({
  postId: `post-${group}`, nth, partKey: `part-${group}`, lessonId: null, studentGroupId: group, subjectId: "s1", teacherId: "t1", coTeacherId: null, minutes: 60,
  recurrence: "ALL_WEEKS", startDate: null, endDate: null, blockId: null, cannotPlace: null, possibleTimes: null,
});
const bricksOf = (group: string, count: number) => Array.from({ length: count }, (_, index) => brick(group, index + 1));
const trayOf = (bricks: TrayBrick[]): BoardTray => {
  const left = new Map<string, number>();
  for (const entry of bricks) left.set(entry.studentGroupId, (left.get(entry.studentGroupId) ?? 0) + 1);
  return { academicYearId: "y1", bricks, tally: { lessons: bricks.length, laid: 0, placedByRow: 0, left: bricks.length }, groups: [...left].map(([studentGroupId, count]) => ({ studentGroupId, left: count })) };
};
const groups = new Map([
  ["7a", { name: "7A", gradeLevel: 7 }],
  ["8a", { name: "8A", gradeLevel: 8 }],
]);
const subjects = new Map([["s1", { name: "Matematik" }]]);

/** A proposal that places the first `lay` of the bricks it was asked about. */
const proposalOf = (request: FillRequest, lay: number): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: request.bricks?.length ?? 1,
  placed: (request.bricks ?? []).slice(0, lay).map((ref) => ({ key: `${ref.postId}.${ref.nth}`, postId: ref.postId, studentGroupId: ref.postId.slice(5), subjectId: "s1", teacherId: ref.teacherId, minutes: ref.minutes, lessonId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: false })),
  left: [],
  moved: [],
  truncated: false,
});

let tray: TrayBrick[];
/** How many bricks each question lays, in the order they are asked; none left in it lays nothing. */
let quota: number[];
let versions: number;
const onClose = vi.fn();
const onApplied = vi.fn();

function view(over: Partial<FillDialogProps> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillDialog open onClose={onClose} onApplied={onApplied} yearId="y1" revision={1} groupById={groups} subjectById={subjects} {...over} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
const pressed = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const asked = (n: number) => propose.mock.calls[n]![0] as FillRequest;
const afterOf = (n: number) => String(n).repeat(32);

/** The school in rounds, the first round skipped and the second taken in: what is left over is year 8's 60 bricks. */
async function toLeftOver() {
  fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
  pressed("Föreslå omgång 1 av 2");
  await screen.findByRole("button", { name: "Ta in i schemat" });
  pressed("Hoppa över omgången");
  pressed("Föreslå omgång 2 av 2");
  await screen.findByRole("button", { name: "Ta in i schemat" });
  pressed("Ta in i schemat");
  await screen.findByText("Alla omgångar är gjorda: 40 lektioner lades. 60 brickor ligger kvar.");
  propose.mockClear();
  apply.mockClear();
  quota = [];
  await waitFor(() => expect(screen.getByRole("button", { name: "Lägg det som blev över, pass för pass" })).toBeEnabled());
}

beforeEach(() => {
  tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
  quota = [];
  versions = 0;
  fetchTray.mockReset().mockImplementation(async () => trayOf(tray));
  propose.mockReset().mockImplementation(async (request: FillRequest) => proposalOf(request, request.bricks?.length ?? 0 > 0 ? (quota.length > 0 ? quota.shift()! : (request.bricks?.length ?? 0)) : 0));
  apply.mockReset().mockImplementation(async (proposal: FillProposal) => {
    const keys = new Set(proposal.placed.map((entry) => entry.key));
    tray = tray.filter((entry) => !keys.has(`${entry.postId}.${entry.nth}`));
    versions += 1;
    return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
  });
  undo.mockReset().mockResolvedValue({ restoredLessons: 0, safetyVersionId: "s" });
  release.mockReset().mockResolvedValue({ academicYearId: "y1", versionId: null, released: 0, already: 0, kept: [], after: afterOf(99) });
  toast.success.mockReset();
  toast.error.mockReset();
  toast.warning.mockReset();
  toast.dismiss.mockReset();
  onClose.mockReset();
  onApplied.mockReset();
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("pass on pass in one press", () => {
  it("is offered beside Föreslå det som blev över only when a run has what is left, says what it does, and asks and writes nothing until pressed", async () => {
    view();
    expect(screen.queryByRole("button", { name: "Lägg det som blev över, pass för pass" })).toBeNull();
    await toLeftOver();
    const button = screen.getByRole("button", { name: "Lägg det som blev över, pass för pass" });
    expect(button.getAttribute("data-writes")).toBe("SCHEMALAGGNING DRIFT");
    expect(button).toHaveAccessibleDescription(/tills ett pass inte lägger något \(högst 6 pass\)/);
    expect(button).toHaveAccessibleDescription(/en egen version/);
    expect(propose).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("runs the passes, takes each round in with a version and a name of its own, and says the sum and why it stopped", async () => {
    view();
    await toLeftOver();
    // The second Ta in of the school's left over lays 60 asked as one round of year 8: 25, then 10, then nothing.
    quota = [25, 10, 0];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 35 lektioner i 3 pass \(2 Ta in\)\. Det sista passet lade ingenting/);
    expect(propose).toHaveBeenCalledTimes(3);
    // What is asked is the left over as the tray stands then: 60, then the 35 that were left, then the 25.
    expect(asked(0).bricks).toHaveLength(60);
    expect(asked(1).bricks).toHaveLength(35);
    expect(asked(2).bricks).toHaveLength(25);
    expect(asked(0)).toMatchObject({ academicYearId: "y1", scope: "BRICKS" });
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[0]![1]).toBe("Före påfyllning: årskurs 8, omgång 2");
    // The history lists each round that was taken in, and the last one's Ångra is the one offered.
    expect(screen.getAllByText(/^Det som blev över: lade/)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Ångra det som blev över" })).toBeTruthy();
    // One toast, with the Ångra of the last Ta in, in place of one for each round; the page reads again once.
    expect(toast.success).toHaveBeenLastCalledWith(expect.stringContaining("Lade och låste 35 lektioner i 3 pass, 2 Ta in"), expect.objectContaining({ action: expect.objectContaining({ label: "Ångra" }) }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says what each Ta in of a pass is warned of, also in a round that is otherwise quiet", async () => {
    view();
    await toLeftOver();
    const laid = apply.getMockImplementation()!;
    apply.mockImplementation(async (proposal: FillProposal) => ({
      ...(await laid(proposal)),
      warnings: [{ code: "PARKED_ROWS_MET", params: { kind: "GROUP", lesson: "Idrott · 7A", count: proposal.placed.length, date: "2026-08-17", explain: "yes" } }],
    }));
    quota = [25, 10, 0];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 35 lektioner i 3 pass \(2 Ta in\)/);
    expect(toast.warning.mock.calls.map((call) => String(call[0]))).toEqual([expect.stringContaining("25 dagar"), expect.stringContaining("10 dagar")]);
  });

  it("asks with får flytta and its cap when the reader has chosen it, and hands the rounds over when asked to", async () => {
    view();
    await toLeftOver();
    fireEvent.click(screen.getByRole("checkbox", { name: /Får lektioner som redan ligger flyttas/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Lämna lektionerna till motorn när de är lagda/ }));
    quota = [12, 0];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 12 lektioner i 2 pass \(1 Ta in\)/);
    expect(asked(0).mayMove).toEqual({ max: 5 });
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0]![0]).toBe("y1");
  });

  it("is stopped by Avbryt between the steps: what was taken in stays, and is said", async () => {
    view();
    await toLeftOver();
    quota = [10, 10, 10, 10];
    // The reader says stop while the first write is on its way: it is finished and counted, and nothing more is asked.
    apply.mockImplementationOnce(async (proposal: FillProposal) => {
      // userEvent and not fireEvent: a button in a disabled fieldset cannot be pressed in a browser, and fireEvent does not see that (g769 H1).
      await userEvent.click(screen.getByRole("button", { name: "Avbryt" }));
      const keys = new Set(proposal.placed.map((entry) => entry.key));
      tray = tray.filter((entry) => !keys.has(`${entry.postId}.${entry.nth}`));
      versions += 1;
      return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
    });
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 1 pass \(1 Ta in\)\. Det avbröts\. Det som togs in ligger kvar och kan ångras\./);
    expect(propose).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Ångra det som blev över" })).toBeTruthy();
  });

  it("is stopped by Escape as by Avbryt while a run goes: the dialog stays, and what was taken in stays (g769b L4)", async () => {
    view();
    await toLeftOver();
    quota = [10, 10, 10, 10];
    apply.mockImplementationOnce(async (proposal: FillProposal) => {
      await userEvent.keyboard("{Escape}");
      const keys = new Set(proposal.placed.map((entry) => entry.key));
      tray = tray.filter((entry) => !keys.has(`${entry.postId}.${entry.nth}`));
      versions += 1;
      return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
    });
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 1 pass \(1 Ta in\)\. Det avbröts\./);
    expect(propose).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    // Escape did not close the dialog, which a write was on its way in.
    expect(screen.getByRole("dialog", { name: "Lägg det som går" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("stops at the cap, and says that it was the cap", async () => {
    view();
    await toLeftOver();
    quota = [1, 1, 1, 1, 1, 1, 1, 1];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 6 lektioner i 6 pass \(6 Ta in\)\. Taket på 6 pass är nått/);
    expect(propose).toHaveBeenCalledTimes(6);
  });

  it("goes on without a round the check refused, says how many, and keeps what was taken in", async () => {
    view();
    await toLeftOver();
    // The first pass lays 10 and the second is refused: nothing is written and it is the whole of that pass, so the run ends on it, with what the first laid.
    quota = [10, 10, 10];
    apply.mockImplementationOnce(async (proposal: FillProposal) => {
      const keys = new Set(proposal.placed.map((entry) => entry.key));
      tray = tray.filter((entry) => !keys.has(`${entry.postId}.${entry.nth}`));
      versions += 1;
      return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
    });
    apply.mockRejectedValueOnce(new ApiError(409, "refused", "MASTER_LESSON_REFUSED"));
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 2 pass \(1 Ta in\)\. Kontrollen nekade en omgång, som hoppades över/);
    expect(screen.queryByText(/Det stannade på ett fel/)).toBeNull();
    expect(screen.getByRole("button", { name: "Ångra det som blev över" })).toBeTruthy();
  });

  it("says a write whose answer did not come, keeps what was taken in before it, and leaves the board to be read again", async () => {
    view();
    await toLeftOver();
    quota = [10, 10, 10];
    apply.mockImplementationOnce(async (proposal: FillProposal) => {
      const keys = new Set(proposal.placed.map((entry) => entry.key));
      tray = tray.filter((entry) => !keys.has(`${entry.postId}.${entry.nth}`));
      versions += 1;
      return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
    });
    apply.mockRejectedValueOnce(new ApiError(502, "down"));
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 2 pass \(1 Ta in\)\. Det stannade på ett fel/);
    expect(screen.getByText(/Svaret från servern kom inte fram/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ångra det som blev över" })).toBeTruthy();
  });

  it("takes back the last round from the dialog, and the one before it after that, one at a time", async () => {
    view();
    await toLeftOver();
    quota = [25, 10, 0];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 35 lektioner/);
    pressed("Ångra det som blev över");
    pressed("Ja, ångra");
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
    expect(undo.mock.calls[0]![0]).toBe("v3");
    await waitFor(() => expect(screen.getAllByText(/^Det som blev över: lade/)).toHaveLength(1));
    pressed("Ångra det som blev över");
    pressed("Ja, ångra");
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    expect(undo.mock.calls[1]![0]).toBe("v2");
  });

  it("ends before it asks anything when nothing is left, and is not offered for a single proposal", async () => {
    tray = bricksOf("7a", 30);
    view();
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    expect(screen.queryByRole("button", { name: "Lägg det som blev över, pass för pass" })).toBeNull();
  });
});

/** What an apply that is let through does to the tray, as the mock above does it. */
const applied = async (proposal: FillProposal) => {
  const keys = new Set(proposal.placed.map((entry) => entry.key));
  tray = tray.filter((entry) => !keys.has(`${entry.postId}.${entry.nth}`));
  versions += 1;
  return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
};

describe("pass on pass in one press: Avbryt and the focus (granskning g769)", () => {
  it("has Avbryt outside the fieldset that is disabled while the run goes: it can be pressed and reached by Tab, and it has the focus; the line of how the run ended takes the focus back", async () => {
    view();
    await toLeftOver();
    quota = [10, 10, 0];
    let go: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => (go = resolve));
    apply.mockImplementationOnce(async (proposal: FillProposal) => {
      await hold;
      return applied(proposal);
    });
    pressed("Lägg det som blev över, pass för pass");
    const stop = await screen.findByRole("button", { name: "Avbryt" });
    // A button in a disabled fieldset is disabled (and is not in the tab order); fireEvent.click does not see that, so it is asked for.
    expect(stop.closest("fieldset")).toBeNull();
    expect(stop).toBeEnabled();
    expect(document.activeElement).toBe(stop);
    go();
    const line = await screen.findByText(/Lade 20 lektioner i 3 pass/);
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it("says the sum and why it stopped also when the run laid the last brick (the fieldset is gone then)", async () => {
    view();
    await toLeftOver();
    quota = [60];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 60 lektioner i 1 pass \(1 Ta in\)\. Det finns inget kvar att lägga/);
  });

  it("asks nothing and writes nothing when Avbryt is pressed while the tray of a round is read", async () => {
    view();
    await toLeftOver();
    quota = [10, 10];
    // The reads of a run: the first plans the pass, the second is the tray of round 1, which is held.
    let reads = 0;
    let free: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (free = resolve));
    const base = fetchTray.getMockImplementation()!;
    fetchTray.mockImplementation(async (...args: unknown[]) => {
      reads += 1;
      if (reads === 2) await gate;
      return base(...args);
    });
    pressed("Lägg det som blev över, pass för pass");
    await waitFor(() => expect(reads).toBe(2));
    await userEvent.click(screen.getByRole("button", { name: "Avbryt" }));
    free();
    await screen.findByText(/Det avbröts/);
    expect(propose).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("pass on pass in one press: Ångra puts the run back in the pass of the round (granskning g769)", () => {
  it("counts the round of the line that says which is next from the start of its own pass, however far back the Ångra goes", async () => {
    view();
    // The school in two rounds, both skipped: what is left over is year 8's 60 and year 7's 40, two rounds a pass.
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    pressed("Föreslå omgång 1 av 2");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    pressed("Hoppa över omgången");
    pressed("Föreslå omgång 2 av 2");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    pressed("Hoppa över omgången");
    await waitFor(() => expect(screen.getByRole("button", { name: "Lägg det som blev över, pass för pass" })).toBeEnabled());
    propose.mockClear();
    apply.mockClear();
    quota = [10, 10, 5, 5, 0, 0];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 30 lektioner i 3 pass \(4 Ta in\)/);
    const lineOfNext = () => screen.getByText(/^Det som blev över, omgång \d+ av \d+: /).textContent;
    // Each Ångra takes back the last round, and the line then says the round that was taken back: the second and the first round of the second pass, then of the first.
    for (const [n, expected] of [[1, "omgång 2 av 2"], [2, "omgång 1 av 2"], [3, "omgång 2 av 2"], [4, "omgång 1 av 2"]] as const) {
      pressed("Ångra det som blev över");
      pressed("Ja, ångra");
      await waitFor(() => expect(undo).toHaveBeenCalledTimes(n));
      await waitFor(() => expect(screen.queryAllByText(/^Det som blev över: lade/)).toHaveLength(4 - n));
      expect(lineOfNext()).toContain(expected);
    }
  });
});

describe("pass on pass in one press: what is said (granskning g769)", () => {
  it("says the toast of a run whose rounds were handed over as handed over, and not as locked", async () => {
    view();
    await toLeftOver();
    fireEvent.click(screen.getByRole("checkbox", { name: /Lämna lektionerna till motorn när de är lagda/ }));
    release.mockResolvedValue({ academicYearId: "y1", versionId: null, released: 10, already: 0, kept: [], after: afterOf(99) });
    quota = [10, 0];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 2 pass \(1 Ta in\)/);
    expect(toast.success).toHaveBeenLastCalledWith(expect.stringContaining("och lämnade dem till motorn, olåsta"), expect.anything());
    expect(String(toast.success.mock.calls.at(-1)![0])).not.toContain("låste");
  });

  it("says that the school's no to the question in Direkt stopped the run, and not that there was an error that stands below", async () => {
    class No extends Error {}
    let asked_ = 0;
    const guard = (async (run: () => Promise<unknown>) => {
      asked_ += 1;
      // The first is the Ta in of the round that sets the scene, the second is the first round of the run, and the school says no to the third.
      if (asked_ > 2) throw new No();
      return run();
    }) as unknown as NonNullable<FillDialogProps["guard"]>;
    view({ guard, declined: (failure) => failure instanceof No });
    await toLeftOver();
    quota = [10, 10];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 2 pass \(1 Ta in\)\. Det avbröts\./);
    expect(screen.queryByText(/Det stannade på ett fel/)).toBeNull();
  });

  it("tells where the first refusal came and why, and does not say that what is left is what the fill cannot lay", async () => {
    view();
    await toLeftOver();
    quota = [10, 10, 10];
    apply.mockImplementationOnce(applied);
    apply.mockRejectedValueOnce(new ApiError(409, "refused", "MASTER_LESSON_REFUSED"));
    pressed("Lägg det som blev över, pass för pass");
    const line = await screen.findByText(/Lade 10 lektioner i 2 pass \(1 Ta in\)\. Kontrollen nekade en omgång/);
    expect(line.textContent).toMatch(/Det första nejet kom i pass 2, omgång 1: /);
    expect(line.textContent).not.toMatch(/inte kan lägga/);
    expect(line.textContent).toMatch(/inget bevis för att det inte går/);
  });
});

describe("pass on pass in one press: the dialog gone, and the page's undo steps (granskning g769)", () => {
  it("ends at the step after the write that is on its way when the dialog is gone, and leaves what was taken in with its Ångra on the toast", async () => {
    const page = view();
    await toLeftOver();
    quota = [10, 10, 10, 10];
    let go: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => (go = resolve));
    apply.mockImplementationOnce(async (proposal: FillProposal) => {
      await hold;
      return applied(proposal);
    });
    pressed("Lägg det som blev över, pass för pass");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    page.unmount();
    go();
    await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith(expect.stringContaining("Lade och låste 10 lektioner i 1 pass"), expect.objectContaining({ action: expect.objectContaining({ label: "Ångra" }) })));
    expect(propose).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("lets the page go of its undo steps when the run has taken in, once", async () => {
    view();
    await toLeftOver();
    onApplied.mockClear();
    quota = [10, 0];
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 2 pass/);
    expect(onApplied).toHaveBeenCalledTimes(1);
  });
});

describe("pass on pass in one press: a refusal is said by what it is (g769 M4, L2)", () => {
  it("does not ask a round again that the check refused, in a later pass of the same press, and says the board changing under a round as that and not as the check's no", async () => {
    view();
    await toLeftOver();
    // Pass 1: the round (all of year 8) lays 10 and is taken in. Pass 2: it lays 10, and its write is refused by the check; nothing is written. Pass 3 would ask the same round again: it is not asked.
    quota = [10, 10, 10, 10];
    apply.mockImplementationOnce((proposal: FillProposal) => applied(proposal));
    apply.mockRejectedValueOnce(new ApiError(409, "refused", "MASTER_LESSON_REFUSED"));
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade 10 lektioner i 2 pass \(1 Ta in\)\. Kontrollen nekade en omgång, som hoppades över/);
    expect(propose).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Brädet ändrades/)).toBeNull();
  });

  it("says a changed board as that, and not as the check's no (the unit tests of the run hold that such a round is asked again)", async () => {
    view();
    await toLeftOver();
    quota = [10, 10, 10, 0];
    apply.mockImplementationOnce((proposal: FillProposal) => applied(proposal));
    apply.mockRejectedValueOnce(new ApiError(409, "stale", "BOARD_FILL_STALE"));
    pressed("Lägg det som blev över, pass för pass");
    // The second pass lays nothing (its one write found the board changed), and a pass that lays nothing ends the run.
    await screen.findByText(/Lade 10 lektioner i 2 pass \(1 Ta in\)\. Brädet ändrades under en omgång, som hoppades över/);
    expect(screen.queryByText(/Kontrollen nekade/)).toBeNull();
  });

  it("says a question that failed to answer as what it is, and not as a write that may have been taken in", async () => {
    view();
    await toLeftOver();
    propose.mockRejectedValueOnce(new ApiError(502, "down"));
    pressed("Lägg det som blev över, pass för pass");
    await screen.findByText(/Lade ingen lektion i 1 pass \(ingen Ta in\)\. Det stannade på ett fel/);
    expect(screen.queryByText(/inte säkert att omgången togs in/)).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });
});
