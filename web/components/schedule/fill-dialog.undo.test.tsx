import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import type { BoardTray } from "@/lib/board-tray";
import type { FillProposal } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { FillDialog, type FillDialogProps } from "./fill-dialog";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * ÅNGRA EFTER TA IN (E7a, granskaren g519 L-9). A Ta in saves a version before it writes, and the toast that says it was taken in offers the way back: that
 * version, restored. The restore is the whole grundschema as the version had it, so the toast says so; it is up for a few seconds only, and it runs from a
 * toast, after the dialog has closed. The version is named for what was asked ("Före påfyllning: 7A"), so that Versioner says what it was a version before.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose, applyFill: apply, undoFill: undo }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn(), loading: vi.fn() } }));

const TRAY: BoardTray = { academicYearId: "y1", bricks: [], tally: { lessons: 40, laid: 37, placedByRow: 0, left: 3 }, groups: [{ studentGroupId: "g1", left: 3 }] };
const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }]]);
const PROPOSAL: FillProposal = {
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: 3,
  placed: [{ key: "k1", postId: "p1", studentGroupId: "g1", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: "l1", dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1", noRoom: false }],
  left: [],
  moved: [],
  truncated: false,
};
/** What the Ta in left the year as: every Ångra sends it back. */
const AFTER = "c".repeat(32);
const APPLIED = { academicYearId: "y1", versionId: "v-before", after: AFTER, laid: [{ key: "k1", lessonId: "l1", created: false, noRoom: false }] };

async function takeIn(
  scope?: RegExp,
  onApplied: () => void = () => undefined,
  names: ReadonlyMap<string, { name: string; gradeLevel?: number | null }> = groups,
  onRestored?: () => void,
  extra: Partial<FillDialogProps> = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv}>
        <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={names} subjectById={subjects} onApplied={onApplied} onRestored={onRestored} {...extra} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("option", { name: names.get("g1")?.name === "7A" ? "7A (3 kvar)" : /3 kvar/ });
  if (scope) fireEvent.click(screen.getByRole("radio", { name: scope }));
  fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
  await screen.findByText(/Lade 1 av 3/);
  fireEvent.click(screen.getByRole("button", { name: "Ta in i schemat" }));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  return client;
}

/** The toast's own button, as sonner would call it. */
const toastAction = () => {
  const options = (toast.success as unknown as { mock: { calls: Array<[string, { action: { label: string; onClick: () => void }; duration: number; description: string }]> } }).mock.calls[0]![1];
  return options;
};

beforeEach(() => {
  propose.mockReset().mockResolvedValue(PROPOSAL);
  apply.mockReset().mockResolvedValue(APPLIED);
  undo.mockReset();
  fetchTray.mockReset().mockResolvedValue(TRAY);
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.message).mockClear();
  vi.mocked(toast.loading).mockReset().mockReturnValue("loading-1");
  vi.mocked(toast.dismiss).mockClear();
  vi.mocked(toast.success).mockReset();
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("the version saved before Ta in", () => {
  it("is named for what was asked: the class, the year or the school", async () => {
    await takeIn();
    expect(apply).toHaveBeenLastCalledWith(PROPOSAL, "Före påfyllning: 7A");
    cleanup();
    apply.mockClear();
    vi.mocked(toast.success).mockClear();
    await takeIn(/^En årskurs$/);
    expect(apply).toHaveBeenLastCalledWith(PROPOSAL, "Före påfyllning: årskurs 7");
    cleanup();
    apply.mockClear();
    vi.mocked(toast.success).mockClear();
    await takeIn(/^Hela skolan/);
    expect(apply).toHaveBeenLastCalledWith(PROPOSAL, "Före påfyllning: hela skolan");
  });

  it("is written in Swedish whatever language the writer reads: it is data a colleague on the other language reads too, and Versioner words it for each reader (g529 L-10)", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en}>
          <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("option", { name: /7A/ });
    fireEvent.click(screen.getByRole("button", { name: /^Propose$/ }));
    await screen.findByText(/Laid 1 of 3/);
    fireEvent.click(screen.getByRole("button", { name: "Take into the schedule" }));
    await waitFor(() => expect(apply).toHaveBeenCalled());
    expect(apply).toHaveBeenLastCalledWith(PROPOSAL, "Före påfyllning: 7A");
    // The messages of the writer's language do not carry the name any more.
    expect(JSON.stringify(en.fillDialog)).not.toMatch(/Before fill/);
  });
});

describe("the version's name when the page cannot say what was asked (g523 L-4)", () => {
  it("is left to the gateway for a class the page has no name for, and not sent as \"Före påfyllning:\" with the colon last", async () => {
    await takeIn(undefined, undefined, new Map());
    expect(apply).toHaveBeenLastCalledWith(PROPOSAL, undefined);
  });
});

describe("the version's name when the class's name has nothing to see (g518 L-7)", () => {
  it.each([
    ["blanks", "   "],
    ["a no-break space", "\u00a0"],
    ["a zero-width space", "\u200b"],
    ["zero-width characters and blanks", " \u200b\u200d\ufeff "],
  ])("is left to the gateway for a class named by %s, and not sent as \"Före påfyllning:\" with nothing after the colon", async (_what, name) => {
    await takeIn(undefined, undefined, new Map([["g1", { name, gradeLevel: 7 }]]));
    expect(apply).toHaveBeenLastCalledWith(PROPOSAL, undefined);
  });

  it("names the version for a class whose name has something to see among the invisible", async () => {
    await takeIn(undefined, undefined, new Map([["g1", { name: "\u200b7A", gradeLevel: 7 }]]));
    expect(apply).toHaveBeenLastCalledWith(PROPOSAL, "Före påfyllning: \u200b7A");
  });
});

describe("the toast of a Ta in", () => {
  it("is one toast at a time: a second Ta in within the 15 seconds dismisses the first toast and its Ångra, which would have taken the second fill with it (g523), and is a toast of its own, with its own 15 seconds (g529)", async () => {
    vi.mocked(toast.success).mockReturnValueOnce("toast-1").mockReturnValueOnce("toast-2");
    await takeIn();
    expect(toast.dismiss).not.toHaveBeenCalled();
    cleanup();
    // The second Ta in, as the page does it a few seconds later.
    fillPreview.set(null);
    await takeIn();
    expect(toast.success).toHaveBeenCalledTimes(2);
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).toHaveBeenCalledWith("toast-1");
    // Not the same id: sonner keeps the remaining time of a toast it replaces, so the second would live what was left of the first's.
    const options = (toast.success as unknown as { mock: { calls: Array<[string, { id?: string }]> } }).mock.calls.map((call) => call[1].id);
    expect(options).toEqual([undefined, undefined]);
  });

  it("offers Ångra for a few seconds, and says what it does: the whole schedule as it was before the fill", async () => {
    await takeIn();
    const options = toastAction();
    expect(options.action.label).toBe("Ångra");
    expect(options.duration).toBe(15_000);
    expect(options.description).toMatch(/hela schemat/);
  });

  it("restores the version saved before, reads the board again, lets the page drop its undo steps, and says the schedule is as it was", async () => {
    undo.mockResolvedValue({ restoredLessons: 120, safetyVersionId: "v-safety" });
    const onApplied = vi.fn();
    const client = await takeIn(undefined, onApplied);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    onApplied.mockClear();
    toastAction().action.onClick();
    await waitFor(() => expect(undo).toHaveBeenCalledWith("v-before", undefined, AFTER));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(vi.mocked(toast.success).mock.calls[1]![0]).toMatch(/Tog tillbaka 1 lektion som påfyllningen lade\. Schemat är som före påfyllningen/);
    // What the Ångra took back is what the Ta in laid, and not the size of the version (120 lessons).
    expect(vi.mocked(toast.success).mock.calls[1]![0]).not.toMatch(/120/);
    expect(onApplied).toHaveBeenCalledTimes(1);
    const keys = invalidate.mock.calls.map((call) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey));
    expect(keys).toEqual(expect.arrayContaining(['["boardTray"]', '["masterLessons"]', '["calendarLessons"]', '["teacherLessons"]', '["scheduleVersions"]']));
  });

  it("tells the page by onRestored and not by onApplied that the schedule was restored: a restore gives every lesson a new id, so a selection of lessons is a selection of nothing", async () => {
    undo.mockResolvedValue({ restoredLessons: 120, safetyVersionId: "v-safety" });
    const onApplied = vi.fn();
    const onRestored = vi.fn();
    await takeIn(undefined, onApplied, groups, onRestored);
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onRestored).not.toHaveBeenCalled();
    onApplied.mockClear();
    toastAction().action.onClick();
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("says how many published lessons the restore took off the calendar, when it took any (Direkt), and nothing of the calendar when it took none", async () => {
    undo.mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety", calendar: { kept: 600, removed: 3, handChanged: 0 } });
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    const [message, options] = vi.mocked(toast.success).mock.calls[1]! as unknown as [string, { description?: string }];
    expect(message).toMatch(/Tog tillbaka 1 lektion som påfyllningen lade/);
    expect(options?.description).toBe("3 publicerade lektioner togs bort ur kalendern.");
    cleanup();
    vi.mocked(toast.success).mockClear();
    undo.mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety", calendar: { kept: 600, removed: 0, handChanged: 0 } });
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect((vi.mocked(toast.success).mock.calls[1]![1] as { description?: string } | undefined)?.description).toBeUndefined();
  });

  it("says how many people were told, besides the published lessons taken off the calendar, when the restore told any (g530 L-5)", async () => {
    undo.mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety", calendar: { kept: 600, removed: 3, handChanged: 0, told: 8 } });
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect((vi.mocked(toast.success).mock.calls[1]![1] as { description?: string }).description).toBe("3 publicerade lektioner togs bort ur kalendern. 8 personer fick besked.");
    cleanup();
    vi.mocked(toast.success).mockClear();
    // A restore that moved rows and took none off, and told one person; and one that told nobody says nothing of it, nor does a gateway from before the notice.
    undo.mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety", calendar: { kept: 600, removed: 0, handChanged: 0, told: 1 } });
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect((vi.mocked(toast.success).mock.calls[1]![1] as { description?: string }).description).toBe("1 person fick besked.");
    cleanup();
    vi.mocked(toast.success).mockClear();
    undo.mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety", calendar: { kept: 600, removed: 0, handChanged: 0, told: 0 } });
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect((vi.mocked(toast.success).mock.calls[1]![1] as { description?: string } | undefined)?.description).toBeUndefined();
  });

  it("says what was done to the calendar before it says how many were told, also when the restore moved the rows and took none (a parked lesson with published rows laid back by the fill)", async () => {
    // What a restore in Direkt answers after a Ta in that laid parked lessons with published rows: the rows move back, none is taken, and the people they reach are told.
    undo.mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety", calendar: { kept: 639, moved: 12, removed: 0, handChanged: 0, told: 3 } });
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect((vi.mocked(toast.success).mock.calls[1]![1] as { description?: string }).description).toBe("12 publicerade lektioner flyttades i kalendern. 3 personer fick besked.");
    cleanup();
    vi.mocked(toast.success).mockClear();
    undo.mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety", calendar: { kept: 600, moved: 1, removed: 2, handChanged: 0, told: 1 } });
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect((vi.mocked(toast.success).mock.calls[1]![1] as { description?: string }).description).toBe("1 publicerad lektion flyttades i kalendern. 2 publicerade lektioner togs bort ur kalendern. 1 person fick besked.");
  });

  describe("a status line while the restore runs (g529 L-9, g536 L-2)", () => {
    // The line is put up when the restore has gone on for half a second: the tests wait that long with real timers.
    const AFTER = 500;
    const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const SLOW = { timeout: 3000 };
    const reachOf = (over: Record<string, unknown>) => ({ academicYearId: "y1", mode: "DIRECT", period: { from: "2026-08-17", to: "2026-12-18" }, acknowledgedAt: "2026-08-01", ask: false, audience: null, ...over });

    it("is up when the restore has gone on for half a second, and taken away when it has answered: the reader pressed a toast that is gone, and a big year takes seconds", async () => {
      let answer!: (value: unknown) => void;
      undo.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      await takeIn();
      toastAction().action.onClick();
      await later(AFTER / 2);
      expect(toast.loading).not.toHaveBeenCalled();
      await waitFor(() => expect(toast.loading).toHaveBeenCalledTimes(1), SLOW);
      expect(toast.dismiss).not.toHaveBeenCalled();
      answer({ restoredLessons: 120, safetyVersionId: "v-safety" });
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
      expect(toast.dismiss).toHaveBeenCalledWith("loading-1");
    });

    it("is not put up for a restore that answers at once, and is not put up after it has answered: it would flash past, or stand for ever", async () => {
      undo.mockResolvedValue({ restoredLessons: 120, safetyVersionId: "v-safety" });
      await takeIn();
      toastAction().action.onClick();
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
      await later(AFTER + 150);
      expect(toast.loading).not.toHaveBeenCalled();
      expect(toast.dismiss).not.toHaveBeenCalled();
    });

    it("is taken away when the restore fails, before the failure is said", async () => {
      undo.mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(new ApiError(409, "busy", "SCHEDULE_BUSY")), AFTER + 150)));
      await takeIn();
      toastAction().action.onClick();
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1), SLOW);
      expect(toast.loading).toHaveBeenCalledTimes(1);
      expect(toast.dismiss).toHaveBeenCalledWith("loading-1");
    });

    it("says \"many published lessons\" when the school publishes in Direkt with a publication that holds, and does not say it otherwise: of a school with none, the line would say what is not so", async () => {
      const said: string[] = [];
      for (const [name, reach] of [
        ["Direkt with a publication", reachOf({})],
        ["Utkast", reachOf({ mode: "DRAFT" })],
        ["Direkt with none", reachOf({ period: null })],
        ["Direkt, but of another year than the dialog's (g536 L-7)", reachOf({ academicYearId: "y2" })],
        ["Direkt of no year", reachOf({ academicYearId: null })],
        ["not read", undefined],
      ] as const) {
        cleanup();
        vi.mocked(toast.success).mockClear();
        vi.mocked(toast.loading).mockClear();
        undo.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ restoredLessons: 120, safetyVersionId: "v-safety" }), AFTER + 150)));
        const client = await takeIn();
        if (reach) client.setQueryData(["directReach"], reach);
        toastAction().action.onClick();
        await waitFor(() => expect(toast.loading).toHaveBeenCalledTimes(1), SLOW);
        said.push(`${name}: ${/många publicerade lektioner/.test(vi.mocked(toast.loading).mock.calls[0]![0] as string) ? "many" : "plain"}`);
        await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
      }
      expect(said).toEqual([
        "Direkt with a publication: many",
        "Utkast: plain",
        "Direkt with none: plain",
        "Direkt, but of another year than the dialog's (g536 L-7): plain",
        "Direkt of no year: plain",
        "not read: plain",
      ]);
    });

    it("counts its half second from when the restore begins, and not from the press: while the school is asked (the reader takes longer than that to read the question) nothing is up, and when the reader says no nothing is ever put up or left standing (g536)", async () => {
      const upWhileAsked: number[] = [];
      let asked = 0;
      let answerNo = false;
      const guard = async <T,>(run: () => Promise<T>): Promise<T> => {
        // The first time is the Ta in, which goes straight through; the later ones are the restore, and the reader takes a while over the question.
        if (++asked === 1) return run();
        await later(AFTER + 200);
        upWhileAsked.push(vi.mocked(toast.loading).mock.calls.length);
        if (answerNo) throw new DirectReachDeclined();
        return run();
      };
      const declined = (error: unknown) => error instanceof DirectReachDeclined;
      // Said yes after the long question: the restore answers at once, so no line is ever put up.
      undo.mockResolvedValue({ restoredLessons: 120, safetyVersionId: "v-safety" });
      await takeIn(undefined, undefined, groups, undefined, { guard: guard as FillDialogProps["guard"], declined });
      toastAction().action.onClick();
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2), SLOW);
      expect(upWhileAsked).toEqual([0]);
      expect(toast.loading).not.toHaveBeenCalled();
      // Said no after it: the restore is never run, and so nothing was put up that nothing would take away.
      cleanup();
      vi.mocked(toast.success).mockClear();
      undo.mockClear();
      asked = 0;
      answerNo = true;
      await takeIn(undefined, undefined, groups, undefined, { guard: guard as FillDialogProps["guard"], declined });
      toastAction().action.onClick();
      await waitFor(() => expect(toast.message).toHaveBeenCalled(), SLOW);
      await later(AFTER);
      expect(undo).not.toHaveBeenCalled();
      expect(upWhileAsked).toEqual([0, 0]);
      expect(toast.loading).not.toHaveBeenCalled();
    });

    it("is not up while a question is asked: not the school's, which `guard` asks before it runs the restore, and not the numbers, which are asked when the restore has answered", async () => {
      const seen: Array<[string, number, number]> = [];
      const guard = async <T,>(run: () => Promise<T>): Promise<T> => {
        seen.push(["the school is asked", vi.mocked(toast.loading).mock.calls.length, vi.mocked(toast.dismiss).mock.calls.length]);
        return run();
      };
      const slowly = <T,>(settle: () => T) => new Promise<T>((resolve, reject) => setTimeout(() => { try { resolve(settle()); } catch (error) { reject(error); } }, AFTER + 150));
      undo
        .mockImplementationOnce(() => slowly(() => { throw new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 12, moved: 3, handChanged: 4 }); }))
        .mockImplementationOnce(() => slowly(() => ({ restoredLessons: 120, safetyVersionId: "v-safety" })));
      const askHandWork = vi.fn(async () => {
        seen.push(["the numbers are asked", vi.mocked(toast.loading).mock.calls.length, vi.mocked(toast.dismiss).mock.calls.length]);
        return true;
      });
      await takeIn(undefined, undefined, groups, undefined, { guard: guard as FillDialogProps["guard"], askHandWork });
      seen.length = 0;
      vi.mocked(toast.loading).mockClear();
      vi.mocked(toast.dismiss).mockClear();
      toastAction().action.onClick();
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2), { timeout: 5000 });
      // The first try: the school asked with no status line up. The numbers asked after it: the line already taken away. The second try: the school asked again with none up.
      expect(seen).toEqual([
        ["the school is asked", 0, 0],
        ["the numbers are asked", 1, 1],
        ["the school is asked", 1, 1],
      ]);
      expect(toast.loading).toHaveBeenCalledTimes(2);
      expect(toast.dismiss).toHaveBeenCalledTimes(2);
    });
  });

  it("still works when the dialog is gone: the toast outlives it", async () => {
    undo.mockResolvedValue({ restoredLessons: 1, safetyVersionId: "v-safety" });
    await takeIn();
    cleanup();
    toastAction().action.onClick();
    await waitFor(() => expect(undo).toHaveBeenCalledWith("v-before", undefined, AFTER));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
  });

  it("restores once however often the button is pressed: sonner keeps the toast and its button for 200 ms after a press (g523)", async () => {
    undo.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ restoredLessons: 1, safetyVersionId: "v-safety" }), 30)));
    await takeIn();
    const { action } = toastAction();
    action.onClick();
    action.onClick();
    action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(undo).toHaveBeenCalledTimes(1);
    // And after it has answered: the same version is not restored again from the same toast.
    action.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("says that another run is rewriting the year when the restore is answered 409 SCHEDULE_BUSY, and leaves the page as it was", async () => {
    undo.mockRejectedValue(new ApiError(409, "busy", "SCHEDULE_BUSY"));
    const onApplied = vi.fn();
    await takeIn(undefined, onApplied);
    onApplied.mockClear();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.error).mock.calls[0]![0]).toMatch(/skrivs om av en annan körning/);
    expect(onApplied).not.toHaveBeenCalled();
  });

  it.each(["RESTORE_LOSES_HAND_WORK", "DIRECT_REACH_UNANSWERED"])(
    "says that Versioner is where it can be done when nothing here can ask the question of Direkt (409 %s, no guard and no one to ask the numbers): the gateway's sentence asks for something to press",
    async (code) => {
      undo.mockRejectedValue(new ApiError(409, "Bekräfta antalet för att fortsätta.", code, { removed: 12, moved: 3, handChanged: 4 }));
      const onApplied = vi.fn();
      await takeIn(undefined, onApplied);
      onApplied.mockClear();
      toastAction().action.onClick();
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
      expect(vi.mocked(toast.error).mock.calls[0]![0]).toMatch(/bara Versioner kan fråga/);
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(onApplied).not.toHaveBeenCalled();
    },
  );

  describe("asks what a restore in Direkt asks (E9), as the Ta in did", () => {
    const WORK = { removed: 12, moved: 3, handChanged: 4 };
    const handWork = () => new ApiError(409, "Bekräfta antalet för att fortsätta.", "RESTORE_LOSES_HAND_WORK", WORK);

    it("runs the restore through the page's guard, the school's question, as the Ta in ran: asked first, and the restore is what it runs", async () => {
      const guard = vi.fn(<T,>(run: () => Promise<T>) => run());
      undo.mockResolvedValue({ restoredLessons: 120, safetyVersionId: "v-safety" });
      await takeIn(undefined, undefined, groups, undefined, { guard: guard as unknown as FillDialogProps["guard"] });
      expect(guard).toHaveBeenCalledTimes(1); // the Ta in
      toastAction().action.onClick();
      await waitFor(() => expect(undo).toHaveBeenCalledWith("v-before", undefined, AFTER));
      expect(guard).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    });

    it("restores nothing and says so when the school's answer is no (Avbryt): the version is still in Versioner", async () => {
      const declined = new DirectReachDeclined();
      const guard = vi.fn(async <T,>(run: () => Promise<T>) => {
        if (guard.mock.calls.length > 1) throw declined;
        return run();
      });
      const onApplied = vi.fn();
      await takeIn(undefined, onApplied, groups, undefined, { guard: guard as unknown as FillDialogProps["guard"], declined: (error) => error instanceof DirectReachDeclined });
      onApplied.mockClear();
      toastAction().action.onClick();
      await waitFor(() => expect(toast.message).toHaveBeenCalledTimes(1));
      expect(vi.mocked(toast.message).mock.calls[0]![0]).toMatch(/Inget återställdes\. Versionen före påfyllningen ligger kvar i Versioner/);
      expect(undo).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(onApplied).not.toHaveBeenCalled();
    });

    it("asks the numbers when the restore would take lessons somebody has worked on, and restores again with the count the gateway named when the reader accepts", async () => {
      undo.mockRejectedValueOnce(handWork()).mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety" });
      const askHandWork = vi.fn().mockResolvedValue(true);
      const onRestored = vi.fn();
      await takeIn(undefined, undefined, groups, onRestored, { askHandWork });
      toastAction().action.onClick();
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
      expect(askHandWork).toHaveBeenCalledTimes(1);
      expect(askHandWork).toHaveBeenCalledWith(WORK);
      expect(undo.mock.calls).toEqual([["v-before", undefined, AFTER], ["v-before", 4, AFTER]]);
      expect(onRestored).toHaveBeenCalledTimes(1);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("restores nothing and says so when the reader does not accept the numbers", async () => {
      undo.mockRejectedValue(handWork());
      const askHandWork = vi.fn().mockResolvedValue(false);
      const onRestored = vi.fn();
      await takeIn(undefined, undefined, groups, onRestored, { askHandWork });
      toastAction().action.onClick();
      await waitFor(() => expect(toast.message).toHaveBeenCalledTimes(1));
      expect(vi.mocked(toast.message).mock.calls[0]![0]).toMatch(/Inget återställdes/);
      expect(undo).toHaveBeenCalledTimes(1);
      expect(onRestored).not.toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    it("runs every attempt of the restore through the page's guard, the first and the one that goes again with the count (g530)", async () => {
      const guard = vi.fn(<T,>(run: () => Promise<T>) => run());
      undo.mockRejectedValueOnce(handWork()).mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety" });
      const askHandWork = vi.fn().mockResolvedValue(true);
      await takeIn(undefined, undefined, groups, undefined, { guard: guard as unknown as FillDialogProps["guard"], askHandWork });
      expect(guard).toHaveBeenCalledTimes(1); // the Ta in
      toastAction().action.onClick();
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
      expect(undo.mock.calls).toEqual([["v-before", undefined, AFTER], ["v-before", 4, AFTER]]);
      expect(guard).toHaveBeenCalledTimes(3);
    });

    it("asks again when the numbers have moved since the reader accepted them, and sends only a count it has had asked", async () => {
      undo.mockRejectedValueOnce(handWork()).mockRejectedValueOnce(new ApiError(409, "again", "RESTORE_LOSES_HAND_WORK", { removed: 13, moved: 3, handChanged: 6 })).mockResolvedValueOnce({ restoredLessons: 120, safetyVersionId: "v-safety" });
      const askHandWork = vi.fn().mockResolvedValue(true);
      await takeIn(undefined, undefined, groups, undefined, { askHandWork });
      toastAction().action.onClick();
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
      expect(askHandWork.mock.calls.map((call) => call[0].handChanged)).toEqual([4, 6]);
      expect(undo.mock.calls).toEqual([["v-before", undefined, AFTER], ["v-before", 4, AFTER], ["v-before", 6, AFTER]]);
    });
  });

  it("says what the gateway said for any other refusal, and does not call a restore that did not happen done", async () => {
    undo.mockRejectedValue(new ApiError(404, "Schedule version not found."));
    await takeIn();
    toastAction().action.onClick();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});

describe("the line that says the proposal is drawn (g529 L-7)", () => {
  it("says it is drawn on the board, and says it is not when the layer did not arrive, and again when a new proposal is asked for", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="sv" messages={sv}>
          <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av 3/);
    expect(screen.getByText("Förslaget är ritat med streckade rutor på brädet.")).toBeInTheDocument();
    // The board's layer did not come (a tab left open over a deploy): the proposal is in the list below and not on the board.
    act(() => fillPreview.failToDraw());
    expect(screen.queryByText("Förslaget är ritat med streckade rutor på brädet.")).toBeNull();
    expect(screen.getByText(/Förslaget kunde inte ritas på brädet/)).toBeInTheDocument();
    // A new proposal is a new try.
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå igen$/ }));
    await waitFor(() => expect(screen.getByText("Förslaget är ritat med streckade rutor på brädet.")).toBeInTheDocument());
  });
});
