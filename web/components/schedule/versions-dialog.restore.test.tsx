import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { ApiError } from "@/lib/api";
import { DIRECT_REACH_UNANSWERED, type DirectReach } from "@/lib/direct-reach";
import { VersionsDialog } from "./versions-dialog";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * Återställa en version i Direkt (E9, g520 M-3, g522 M-4 och M-5): the restore reaches the published lessons, so the dialog asks what a change there asks.
 *
 *   - the school's question (P5), once, by the same hook as the grid's, before the restore is sent, and a no to it is no failure;
 *   - the second question, every time lessons somebody has worked on would go (409 RESTORE_LOSES_HAND_WORK): the numbers, and the restore sent again with the
 *     count only after "Återställ ändå";
 *   - what the restore did to the published lessons, said in the toast;
 *   - the safety version's name in the reader's own language.
 *
 * The real hooks and the real question; only the gateway (api) and the toast are faked.
 */
const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const del = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get, post, delete: del, patch: vi.fn() } }));
vi.mock("sonner", () => ({ toast }));

const VERSIONS = [
  { id: "v-a", name: "Före lovet", createdAt: "2027-03-20T10:00:00Z", lessonCount: 2 },
  { id: "v-s", name: 'Före återställning av "Före lovet"', createdAt: "2027-03-21T10:00:00Z", lessonCount: 2 },
  { id: "v-f", name: "Före påfyllning: 7A", createdAt: "2027-03-22T10:00:00Z", lessonCount: 2 },
  { id: "v-g", name: "Före påfyllning: årskurs 7", createdAt: "2027-03-23T10:00:00Z", lessonCount: 2 },
  // What the restore of "Före påfyllning: 7A" saved of the schedule it replaced: every Ångra of a Ta in leaves one.
  { id: "v-r", name: 'Före återställning av "Före påfyllning: 7A"', createdAt: "2027-03-24T10:00:00Z", lessonCount: 2 },
];
const ASKED: DirectReach = { academicYearId: "y-1", mode: "DIRECT", period: { from: "2026-08-17", to: "2027-06-11" }, acknowledgedAt: null, ask: true, audience: { pupils: 412, guardians: 689 } };
const ANSWERED: DirectReach = { ...ASKED, ask: false, audience: null, acknowledgedAt: "2026-08-18T10:00:00.000Z" };
const RESTORED = { restoredLessons: 2, safetyVersionId: "s-9" };

function gateway(states: DirectReach[], restore: (body: unknown, call: number) => unknown, check?: () => unknown) {
  let read = 0;
  let calls = 0;
  get.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/schedule-versions?")) return VERSIONS;
    // What the restore would break (R1): a gateway that has the route answers it; one that has none (a test that says nothing of it) answers as it did before.
    if (path.endsWith("/restore-check") && check) return check();
    if (path.startsWith("/api/v1/schedule-versions/")) return { ...VERSIONS.find((version) => path.endsWith(version.id)), lessons: [] };
    if (path === "/api/v1/publication-settings/direct-reach") return states[Math.min(read++, states.length - 1)];
    throw new Error(`no route ${path}`);
  });
  post.mockImplementation(async (path: string, body: unknown) => {
    if (path.endsWith("/restore")) return restore(body, ++calls);
    if (path === "/api/v1/publication-settings/direct-reach/acknowledge") return ANSWERED;
    throw new Error(`no route ${path}`);
  });
}
const restores = () => post.mock.calls.filter((call) => String(call[0]).endsWith("/restore")).map((call) => call[1]);

const props = (over: Record<string, unknown> = {}) => ({
  open: true,
  onOpenChange: () => {},
  academicYearId: "y-1",
  lessons: [] as never,
  subjectById: new Map(),
  teacherById: new Map(),
  roomById: new Map(),
  personById: new Map(),
  groupLabel: () => "7A",
  onRestored: vi.fn(),
  showError: vi.fn(),
  ...over,
});

async function renderDialog(over: Record<string, unknown> = {}, locale: "sv" | "en" = "sv", client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const dialog = props(over);
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never} timeZone="Europe/Stockholm">
        <VersionsDialog {...dialog} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  await screen.findByText(locale === "sv" ? "Före lovet" : "Före lovet");
  return dialog;
}

/** Restore "Före lovet" and say yes to the question the dialog itself asks. */
async function pressRestore() {
  await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
  const asked = await screen.findByRole("dialog", { name: "Återställa ”Före lovet”?" });
  await userEvent.click(within(asked).getByRole("button", { name: "Återställ" }));
}

beforeAll(async () => {
  await import("@/components/publication/direct-reach-dialog");
}, 60_000);
beforeEach(() => {
  get.mockReset();
  post.mockReset();
  del.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.warning.mockReset();
});
afterEach(cleanup);

describe("the school's question before a restore in Direkt", () => {
  it("asks the school first, and sends the restore only after Fortsätt i Direkt", async () => {
    gateway([ASKED], () => RESTORED);
    await renderDialog();
    await pressRestore();
    const question = await screen.findByRole("dialog", { name: "Ändringen når familjerna direkt" });
    expect(question).toHaveTextContent(/412 elever/);
    expect(restores()).toEqual([]);

    await userEvent.click(within(question).getByRole("button", { name: "Fortsätt i Direkt" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}]);
  });

  it("sends nothing and says no failure when the school answers Avbryt", async () => {
    gateway([ASKED], () => RESTORED);
    const dialog = await renderDialog();
    await pressRestore();
    const question = await screen.findByRole("dialog", { name: "Ändringen når familjerna direkt" });
    await userEvent.click(within(question).getByRole("button", { name: "Avbryt" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Ändringen når familjerna direkt" })).toBeNull());
    expect(restores()).toEqual([]);
    expect(dialog.showError).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(dialog.onRestored).not.toHaveBeenCalled();
  });

  it("asks when the page's state was stale and the gateway refuses the restore: the question, then the restore again", async () => {
    gateway([ANSWERED, ASKED], (_body, call) => {
      if (call === 1) throw new ApiError(409, "x", DIRECT_REACH_UNANSWERED, { validFrom: "2026-08-17", validTo: "2027-06-11", removed: 0, moved: 4, handChanged: 0 });
      return RESTORED;
    });
    await renderDialog();
    await pressRestore();
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Ändringen når familjerna direkt" })).getByRole("button", { name: "Fortsätt i Direkt" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}, {}]);
  });
});

describe("the second question: lessons somebody has worked on go (g522 M-4)", () => {
  const refuse = (handChanged: number) =>
    new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 28, moved: 3, handChanged });

  it("shows the numbers, also to a school that has answered the first, and sends the restore again with the count only after Återställ ändå", async () => {
    gateway([ANSWERED], (_body, call) => {
      if (call === 1) throw refuse(10);
      return { ...RESTORED, calendar: { kept: 40, moved: 3, removed: 28, handChanged: 10 } };
    });
    const dialog = await renderDialog();
    await pressRestore();

    const asked = await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
    expect(asked).toHaveTextContent("28 publicerade lektioner");
    expect(asked).toHaveTextContent("10 av dem har en vikarie");
    expect(restores()).toEqual([{}]);
    expect(dialog.showError).not.toHaveBeenCalled();
    expect(dialog.onRestored).not.toHaveBeenCalled();

    await userEvent.click(within(asked).getByRole("button", { name: "Återställ ändå" }));
    await waitFor(() => expect(dialog.onRestored).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}, { confirmHandChanged: 10 }]);
    expect(screen.queryByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" })).toBeNull();
  });

  it("sends nothing more when the reader says no to the numbers, and says no failure", async () => {
    gateway([ANSWERED], () => {
      throw refuse(1);
    });
    const dialog = await renderDialog();
    await pressRestore();
    const asked = await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
    expect(asked).toHaveTextContent("1 av dem har en vikarie");
    await userEvent.click(within(asked).getByRole("button", { name: "Avbryt" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" })).toBeNull());
    expect(restores()).toEqual([{}]);
    expect(dialog.showError).not.toHaveBeenCalled();
    expect(dialog.onRestored).not.toHaveBeenCalled();
  });

  it("asks again with the new number when more would go now than the reader was shown", async () => {
    gateway([ANSWERED], (_body, call) => {
      if (call === 1) throw refuse(10);
      if (call === 2) throw refuse(12);
      return RESTORED;
    });
    const dialog = await renderDialog();
    await pressRestore();
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" })).getByRole("button", { name: "Återställ ändå" }));
    const again = await waitFor(() => {
      const found = screen.getByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
      expect(found).toHaveTextContent("12 av dem har en vikarie");
      return found;
    });
    await userEvent.click(within(again).getByRole("button", { name: "Återställ ändå" }));
    await waitFor(() => expect(dialog.onRestored).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}, { confirmHandChanged: 10 }, { confirmHandChanged: 12 }]);
  });

  it("says another refusal through the page's own error, as before", async () => {
    const failure = new ApiError(500, "nej");
    gateway([ANSWERED], () => {
      throw failure;
    });
    const dialog = await renderDialog();
    await pressRestore();
    await waitFor(() => expect(dialog.showError).toHaveBeenCalledWith(failure));
    expect(screen.queryByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" })).toBeNull();
  });
});

describe("what the restore says it did", () => {
  it("tells in the toast how many published lessons were moved and taken off, when it moved or took any", async () => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, moved: 3, removed: 1, handChanged: 0 } }));
    await renderDialog();
    await pressRestore();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lektioner återställdes från versionen", { description: "I kalendern flyttades 3 lektioner och 1 lektion togs bort." });
  });

  // A restore is judged by nobody, so the gateway says which classes the restored week leaves without their lunch break (L1b).
  it("warns, with the sentence after what the calendar did, when the restored week leaves a class without its lunch break", async () => {
    const warnings = [{ code: "LUNCH_BREAK_TAKEN", params: { noBreak: 1, className: "7A", day: 3, minutes: 30, windowStart: "11:00", windowEnd: "12:30" } }];
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, moved: 3, removed: 1, handChanged: 0 }, warnings }));
    await renderDialog();
    await pressRestore();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(toast.warning).toHaveBeenCalledWith("2 lektioner återställdes från versionen", {
      description: expect.stringMatching(/^I kalendern flyttades 3 lektioner och 1 lektion togs bort\. 7A får ingen lunchrast på onsdag/),
      duration: 12_000,
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  // The catalogue's sentence is about the lesson a reader has just laid ("Lektionen ligger på en rast"), and tells of Generera: after a restore no lesson has been named (g816 F7).
  it("names the class and the rast of a lesson the restored week lays on it", async () => {
    const warnings = [{ code: "LESSON_ON_RAST", params: { className: "7A", day: 1, rast: "Förmiddagsrast", start: "09:40", end: "10:00" } }];
    gateway([ANSWERED], () => ({ ...RESTORED, warnings }));
    await renderDialog();
    await pressRestore();
    const list = await screen.findByRole("list", { name: "Det här gäller i schemat efter återställningen:" });
    expect(within(list).getByRole("listitem")).toHaveTextContent(/^7A har en lektion på en rast på måndag: Förmiddagsrast 09:40–10:00\.$/);
    expect((toast.warning.mock.calls[0]![1] as { description: string }).description).toContain("7A har en lektion på en rast på måndag");
  });

  // The toast says three and is gone in twelve seconds: the dialog keeps the whole list until it is closed (g789 LÅG 4).
  it("says three sentences and how many more in the toast, and keeps them all in the dialog until it is closed", async () => {
    const lunch = (className: string) => ({ code: "LUNCH_BREAK_TAKEN", params: { noBreak: 1, className, day: 3, minutes: 30, windowStart: "11:00", windowEnd: "12:30" } });
    gateway([ANSWERED], () => ({ ...RESTORED, warnings: ["7A", "7B", "7C", "7D", "7E"].map(lunch) }));
    const onOpenChange = vi.fn();
    await renderDialog({ onOpenChange });
    expect(screen.queryByRole("list", { name: "Det här gäller i schemat efter återställningen:" })).toBeNull();
    await pressRestore();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    const said = (toast.warning.mock.calls[0]![1] as { description: string }).description;
    expect(said).toContain("7C får ingen lunchrast");
    expect(said).not.toContain("7D får ingen lunchrast");
    expect(said).toContain("och 2 till");

    const list = screen.getByRole("list", { name: "Det här gäller i schemat efter återställningen:" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent!.slice(0, 2))).toEqual(["7A", "7B", "7C", "7D", "7E"]);

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.queryByRole("list", { name: "Det här gäller i schemat efter återställningen:" })).toBeNull());
  });

  // A count of none is not read out, and each count has its own singular (g527: the Swedish toast had neither plural nor zero).
  it.each([
    [{ moved: 3, removed: 0 }, "I kalendern flyttades 3 lektioner."],
    [{ moved: 1, removed: 0 }, "I kalendern flyttades 1 lektion."],
    [{ moved: 0, removed: 2 }, "I kalendern togs 2 lektioner bort."],
    [{ moved: 0, removed: 1 }, "I kalendern togs 1 lektion bort."],
    [{ moved: 1, removed: 2 }, "I kalendern flyttades 1 lektion och 2 lektioner togs bort."],
  ])("says %j in Swedish as one sentence with no count of none: %s", async (counts, said) => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, handChanged: 0, ...counts } }));
    await renderDialog();
    await pressRestore();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lektioner återställdes från versionen", { description: said });
  });

  it.each([
    [{ moved: 3, removed: 1 }, "3 lessons were moved in the calendar and 1 was taken off it."],
    [{ moved: 1, removed: 0 }, "1 lesson was moved in the calendar."],
    [{ moved: 0, removed: 2 }, "2 lessons were taken off the calendar."],
  ])("says %j in English the same way: %s", async (counts, said) => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, handChanged: 0, ...counts } }));
    await renderDialog({}, "en");
    await userEvent.click(screen.getByRole("button", { name: "Restore “Före lovet”" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Restore “Före lovet”?" })).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lessons restored from snapshot", { description: said });
  });

  it("says nothing of the calendar when it did nothing to it, or when there was none to carry", async () => {
    gateway([ANSWERED], (_body, call) => (call === 1 ? { ...RESTORED, calendar: { kept: 40, moved: 0, removed: 0, handChanged: 0 } } : RESTORED));
    await renderDialog();
    await pressRestore();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenLastCalledWith("2 lektioner återställdes från versionen", { description: undefined });
    await pressRestore();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenLastCalledWith("2 lektioner återställdes från versionen", { description: undefined });
  });
});

describe("while the restore is working (g529 L-9)", () => {
  it("says that it is working while the restore is in flight, with the dialog held as it is, and says it no more when it is done", async () => {
    let finish!: (value: unknown) => void;
    gateway([ANSWERED], () => new Promise((resolve) => (finish = resolve)));
    await renderDialog();
    await pressRestore();

    const working = await screen.findByText(/Återställer\. Det kan ta en halv minut/);
    expect(working).toHaveAttribute("role", "status");
    const asked = screen.getByRole("dialog", { name: "Återställa ”Före lovet”?" });
    expect(within(asked).getByRole("button", { name: "Återställ" })).toBeDisabled();
    expect(within(asked).getByRole("button", { name: "Avbryt" })).toBeDisabled();
    // Held in every way out of it, not only by the two buttons: Escape does not leave a restore that is working.
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Återställa ”Före lovet”?" })).toBeInTheDocument();

    finish(RESTORED);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Återställer\. Det kan ta en halv minut/)).toBeNull();
  });

  it("says it again when the same restore goes on after the second question, and not before anything is sent", async () => {
    let finish!: (value: unknown) => void;
    gateway([ANSWERED], (_body, call) => {
      if (call === 1) throw new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 4, moved: 0, handChanged: 2 });
      return new Promise((resolve) => (finish = resolve));
    });
    await renderDialog();
    await pressRestore();
    const asked = await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
    expect(within(asked).queryByRole("status")).toBeNull();

    await userEvent.click(within(asked).getByRole("button", { name: "Återställ ändå" }));
    expect(await within(asked).findByRole("status")).toHaveTextContent(/Återställer\./);

    finish(RESTORED);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  });
});

describe("a restore that takes no lesson but lets a pupil's move for the day go (g527, g531)", () => {
  // The gateway counts a row that moves with its lesson and has lost a pupil's move (the database lets the move go when the two lessons no longer overlap) as hand
  // work that goes. Nothing is taken off the calendar then: removed is 0, and the dialog must not say that the restore takes lessons off.
  it("does not say that lessons are taken off when none are: it says the pupil's move goes, and the count to send back is still the gateway's", async () => {
    gateway([ANSWERED], (_body, call) => {
      if (call === 1) throw new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 0, moved: 4, handChanged: 1 });
      return RESTORED;
    });
    await renderDialog();
    await pressRestore();

    const asked = await screen.findByRole("dialog", { name: "Flyttade elever släpps" });
    expect(asked).not.toHaveTextContent(/tar bort/);
    expect(asked).toHaveTextContent("1 lektion berörs: elevens flytt släpps");

    await userEvent.click(within(asked).getByRole("button", { name: "Återställ ändå" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}, { confirmHandChanged: 1 }]);
  });

  it("says it as before when lessons are taken off (the numbers the reader was shown are the gateway's)", async () => {
    gateway([ANSWERED], () => {
      throw new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 28, moved: 3, handChanged: 10 });
    });
    await renderDialog();
    await pressRestore();
    const asked = await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
    expect(asked).toHaveTextContent("28 publicerade lektioner");
  });
});

// g531 L-5: the gateway now says how many of the hand-worked rows only let go of a pupil's move (`lapsed`, flat, part of `handChanged`); the rest are gone. The dialog says both.
describe("the two kinds of hand work, told apart by `lapsed` (g531 L-5)", () => {
  const refuseWith = (params: Record<string, number>) =>
    gateway([ANSWERED], (_body, call) => {
      if (call === 1) throw new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", params);
      return RESTORED;
    });

  it("says rows taken off as it did, when none of them only lets go of a pupil's move (`lapsed` is 0)", async () => {
    refuseWith({ removed: 28, moved: 3, handChanged: 10, lapsed: 0 });
    await renderDialog();
    await pressRestore();
    const asked = await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
    expect(asked).toHaveTextContent("Återställningen tar bort 28 publicerade lektioner. 10 av dem har en vikarie");
    expect(asked).not.toHaveTextContent(/släpps/);
  });

  it("says only the pupil's move when lessons are taken off but none with hand work on it: 28 go, one lesson that stays lets a move go", async () => {
    refuseWith({ removed: 28, moved: 3, handChanged: 1, lapsed: 1 });
    await renderDialog();
    await pressRestore();
    const asked = await screen.findByRole("dialog", { name: "Flyttade elever släpps" });
    expect(asked).toHaveTextContent("1 lektion berörs: elevens flytt släpps");
    // Nothing is said of 28 lessons "with" a vikarie: none of the 28 has one.
    expect(asked).not.toHaveTextContent(/av dem har/);
    await userEvent.click(within(asked).getByRole("button", { name: "Återställ ändå" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}, { confirmHandChanged: 1 }]);
  });

  it("says both when rows with hand work go and others stay and let a pupil's move go: the numbers are not run together", async () => {
    refuseWith({ removed: 5, moved: 4, handChanged: 5, lapsed: 3 });
    await renderDialog();
    await pressRestore();
    const asked = await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" });
    // Five rows are worked on and a third of them... : 2 are gone (5 − 3), 3 stay and let a move go.
    expect(asked).toHaveTextContent("Återställningen tar bort 5 publicerade lektioner. 2 av dem har en vikarie");
    expect(asked).toHaveTextContent("på 3 lektioner som blir kvar släpps elevens flytt");
    // What is sent back is the whole number the gateway counted.
    await userEvent.click(within(asked).getByRole("button", { name: "Återställ ändå" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}, { confirmHandChanged: 5 }]);
  });

  it("says the mixed case in English too", async () => {
    refuseWith({ removed: 1, moved: 4, handChanged: 2, lapsed: 1 });
    await renderDialog({}, "en");
    await userEvent.click(screen.getByRole("button", { name: "Restore “Före lovet”" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Restore “Före lovet”?" })).getByRole("button", { name: "Restore" }));
    const asked = await screen.findByRole("dialog", { name: "Lessons somebody has worked on are removed" });
    expect(asked).toHaveTextContent("The restore takes 1 published lesson off the calendar. 1 of them has a substitute");
    expect(asked).toHaveTextContent("on 1 lesson that stays the pupil’s move is let go");
  });

  it("reads a gateway from before `lapsed` as it was read: rows taken off say the old text, and no row taken off says the pupil's move", async () => {
    refuseWith({ removed: 28, moved: 3, handChanged: 10 });
    await renderDialog();
    await pressRestore();
    expect(await screen.findByRole("dialog", { name: "Lektioner som någon har arbetat med tas bort" })).toHaveTextContent("10 av dem har en vikarie");
    cleanup();
    post.mockReset();
    refuseWith({ removed: 0, moved: 4, handChanged: 2 });
    await renderDialog();
    await pressRestore();
    expect(await screen.findByRole("dialog", { name: "Flyttade elever släpps" })).toHaveTextContent("2 lektioner berörs");
  });
});

describe("the lessons the restore put on the board that the calendar does not have (g799b)", () => {
  it.each([
    [{ moved: 0, removed: 0, unlaid: 1 }, "1 lektion på brädet finns inte i kalendern än. Publicera för att lägga ut den."],
    [{ moved: 1, removed: 0, told: 2, unlaid: 3 }, "I kalendern flyttades 1 lektion. 2 personer fick besked. 3 lektioner på brädet finns inte i kalendern än. Publicera för att lägga ut dem."],
  ])("says %j: %s", async (counts, said) => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, handChanged: 0, ...counts } }));
    await renderDialog();
    await pressRestore();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lektioner återställdes från versionen", { description: said });
  });

  it("says it in English", async () => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, moved: 0, removed: 0, handChanged: 0, unlaid: 2 } }));
    await renderDialog({}, "en");
    await userEvent.click(screen.getByRole("button", { name: "Restore “Före lovet”" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Restore “Före lovet”?" })).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lessons restored from snapshot", { description: "2 lessons on the board are not in the calendar yet. Publish to lay them out." });
  });
});

describe("how many were told, in the toast (g531 L-4)", () => {
  it.each([
    [{ moved: 3, removed: 1, told: 220 }, "I kalendern flyttades 3 lektioner och 1 lektion togs bort. 220 personer fick besked."],
    [{ moved: 1, removed: 0, told: 1 }, "I kalendern flyttades 1 lektion. 1 person fick besked."],
    // None told: nothing is said of it, whatever else the restore did (a gateway from before the notice leaves it out).
    [{ moved: 1, removed: 0, told: 0 }, "I kalendern flyttades 1 lektion."],
    [{ moved: 1, removed: 0 }, "I kalendern flyttades 1 lektion."],
  ])("says %j: %s", async (counts, said) => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, handChanged: 0, ...counts } }));
    await renderDialog();
    await pressRestore();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lektioner återställdes från versionen", { description: said });
  });

  it("says it in English", async () => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, moved: 2, removed: 0, handChanged: 0, told: 220 } }));
    await renderDialog({}, "en");
    await userEvent.click(screen.getByRole("button", { name: "Restore “Före lovet”" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Restore “Före lovet”?" })).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lessons restored from snapshot", { description: "2 lessons were moved in the calendar. 220 people were told." });
  });

  it("says nothing of people when nothing was moved or taken, even if somebody was told", async () => {
    gateway([ANSWERED], () => ({ ...RESTORED, calendar: { kept: 40, moved: 0, removed: 0, handChanged: 0, told: 5 } }));
    await renderDialog();
    await pressRestore();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("2 lektioner återställdes från versionen", { description: undefined });
  });
});

describe("the safety version of a restore, in the reader's language", () => {
  it("is named in Swedish for a Swedish reader", async () => {
    gateway([ANSWERED], () => RESTORED);
    await renderDialog();
    expect(screen.getByRole("button", { name: "Återställ ”Före återställning av ”Före lovet””" })).toBeTruthy();
    expect(screen.getByText("Före återställning av ”Före lovet”")).toBeTruthy();
  });

  it("is named in English for an English reader, and every other name is as it was written", async () => {
    gateway([ANSWERED], () => RESTORED);
    await renderDialog({}, "en");
    expect(screen.getByText("Before restore of “Före lovet”")).toBeTruthy();
    expect(screen.getByText("Före lovet")).toBeTruthy();
    expect(screen.queryByText(/Före återställning av/)).toBeNull();
  });
});

describe("the version a Ta in of Lägg det som går saved, in the reader's language (g529 L-10)", () => {
  it("is named as it was written for a Swedish reader", async () => {
    gateway([ANSWERED], () => RESTORED);
    await renderDialog();
    expect(screen.getByText("Före påfyllning: 7A")).toBeTruthy();
    expect(screen.getByText("Före påfyllning: årskurs 7")).toBeTruthy();
    expect(screen.getByText("Före återställning av ”Före påfyllning: 7A”")).toBeTruthy();
  });

  it("is named in English for an English reader, whichever language the writer had", async () => {
    gateway([ANSWERED], () => RESTORED);
    await renderDialog({}, "en");
    expect(screen.getByText("Before fill: 7A")).toBeTruthy();
    expect(screen.getByText("Before fill: year 7")).toBeTruthy();
    // And inside the name of the version an Ångra saved of what it replaced.
    expect(screen.getByText("Before restore of “Before fill: 7A”")).toBeTruthy();
    expect(screen.queryByText(/Före påfyllning/)).toBeNull();
  });
});

describe("while the restore is working: the X and a click outside the dialog do not leave it either (g529 L-9)", () => {
  it("keeps the question open when the reader clicks the X or outside it while the restore is in flight", async () => {
    let finish!: (value: unknown) => void;
    gateway([ANSWERED], () => new Promise((resolve) => (finish = resolve)));
    await renderDialog();
    await pressRestore();
    await screen.findByText(/Återställer\. Det kan ta en halv minut/);

    // The X of the dialog is held too (closeDisabled), not only the two buttons of its footer.
    expect(within(screen.getByRole("dialog", { name: "Återställa ”Före lovet”?" })).getByRole("button", { name: "Stäng" })).toBeDisabled();
    // The overlay is what a click outside lands on.
    const overlay = document.querySelector("[data-state='open'].fixed.inset-0") as HTMLElement;
    expect(overlay).not.toBeNull();
    await userEvent.click(overlay);
    expect(screen.getByRole("dialog", { name: "Återställa ”Före lovet”?" })).toBeInTheDocument();

    finish(RESTORED);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  });
});

/*
 * WHAT THE RESTORE WOULD BREAK, SAID IN THE QUESTION (R1, g480 L-3): the gateway asks the version's lessons what a hand edit asks a lesson, and the question says
 * which of them stand against the ramtid, the lunch, the unavailability and the pupils' changeover before the reader presses Återställ. A warning and no stop: the restore
 * goes on, with the body it always had.
 */
const BREAK = (over: Record<string, unknown> = {}) => ({
  subjectName: "Matematik",
  groupName: "7A",
  dayOfWeek: 1,
  startTime: "09:00",
  endTime: "10:00",
  reasons: [{ reason: "FRAME", params: {}, text: "Tiden ligger utanför ramtiden." }],
  ...over,
});
const CHECK = (over: Record<string, unknown> = {}) => ({
  versionId: "v-a",
  versionName: "Före lovet",
  asked: 40,
  breaking: 2,
  byReason: { LUNCH: 1, FRAME: 2 },
  listed: [BREAK(), BREAK({ subjectName: "Svenska", dayOfWeek: 3, startTime: "11:00", endTime: "11:50", reasons: [{ reason: "FRAME", params: {}, text: "x" }, { reason: "NOT_A_RULE_OF_THIS_WEB", params: {}, text: "Regeln finns bara hos tjänsten." }] })],
  truncated: false,
  ...over,
});
const question = () => screen.findByRole("dialog", { name: "Återställa ”Före lovet”?" });

describe("what the restore would break, in the question before it is confirmed (R1)", () => {
  it("says how many lessons stand against the rules, by rule, and names them with the sentence of each reason", async () => {
    gateway([ANSWERED], () => RESTORED, () => CHECK());
    await renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    expect(await within(asked).findByText("2 lektioner av 40 i versionen står mot reglerna")).toBeInTheDocument();
    // Per rule, the ones a school thinks of first first, whatever order the gateway counted them in.
    expect(within(asked).getByText("Per regel: ramtid 2, lunch 1.")).toBeInTheDocument();
    const items = within(asked).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Måndag 09:00–10:00: Matematik 7A");
    expect(items[0]).toHaveTextContent("Tiden ligger utanför ramtiden för klassens stadium");
    // A day and a time, and every reason of the lesson, a reason this web has no words for in the gateway's own.
    expect(items[1]).toHaveTextContent("Onsdag 11:00–11:50: Svenska 7A");
    expect(items[1]).toHaveTextContent("Regeln finns bara hos tjänsten.");
    // It is a warning: the button is there, and the question still says what it said.
    expect(within(asked).getByRole("button", { name: "Återställ" })).toBeEnabled();
    expect(within(asked).getByText(/Hela grundschemat ersätts med versionen/)).toBeInTheDocument();
  });

  it("says it in English to an English reader, from the reason and its params, not from the gateway's Swedish", async () => {
    gateway([ANSWERED], () => RESTORED, () => CHECK({ breaking: 1, byReason: { FRAME: 1 }, listed: [BREAK({ reasons: [{ reason: "FRAME", params: {}, text: "Tiden ligger utanför ramtiden." }] })] }));
    await renderDialog({}, "en");
    await userEvent.click(screen.getByRole("button", { name: "Restore “Före lovet”" }));
    const asked = await screen.findByRole("dialog");
    expect(await within(asked).findByText("Of the version's 40 lessons, 1 breaks the rules")).toBeInTheDocument();
    expect(within(asked).getByText("By rule: frame time 1.")).toBeInTheDocument();
    expect(asked).toHaveTextContent("The time is outside the frame time of the class's stage");
    expect(asked).not.toHaveTextContent("Tiden ligger utanför ramtiden");
  });

  it("says how many more there are when the gateway names the first of them only", async () => {
    gateway([ANSWERED], () => RESTORED, () => CHECK({ breaking: 57, truncated: true, byReason: { FRAME: 57 } }));
    await renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    expect(await within(asked).findByText("57 lektioner av 40 i versionen står mot reglerna")).toBeInTheDocument();
    expect(within(asked).getByText("… och 55 till")).toBeInTheDocument();
  });

  it("says so when none of them does, and says nothing of a break", async () => {
    gateway([ANSWERED], () => RESTORED, () => CHECK({ breaking: 0, byReason: {}, listed: [] }));
    await renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    expect(await within(asked).findByText("Ingen av versionens lektioner står mot ramtid, lunch, tillgänglighet eller elevernas ombyte.")).toBeInTheDocument();
    expect(within(asked).queryByRole("list")).toBeNull();
  });

  it("asks the question as it was when the check does not come, or the gateway has no such route: no warning and no error", async () => {
    for (const check of [
      () => {
        throw new ApiError(404, "Not Found");
      },
      () => {
        throw new ApiError(500, "Internal Server Error");
      },
      () => ({ lessons: [] }),
    ]) {
      cleanup();
      toast.error.mockReset();
      gateway([ANSWERED], () => RESTORED, check);
      await renderDialog();
      await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
      const asked = await question();
      await waitFor(() => expect(get.mock.calls.some((call) => String(call[0]).endsWith("/restore-check"))).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(within(asked).queryByRole("list")).toBeNull();
      expect(within(asked).queryByText(/står mot/)).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
      // The restore goes on as it did.
      await userEvent.click(within(asked).getByRole("button", { name: "Återställ" }));
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      toast.success.mockReset();
    }
  });

  it("asks again each time the question is opened, and sends the restore with the body it always had", async () => {
    gateway([ANSWERED], () => RESTORED, () => CHECK());
    await renderDialog();
    const asks = () => get.mock.calls.filter((call) => String(call[0]).endsWith("/schedule-versions/v-a/restore-check")).length;
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    await within(asked).findByText(/står mot reglerna/);
    expect(asks()).toBe(1);
    await userEvent.click(within(asked).getByRole("button", { name: "Avbryt" }));
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    await within(await question()).findByText(/står mot reglerna/);
    expect(asks()).toBe(2);
    await userEvent.click(within(await question()).getByRole("button", { name: "Återställ" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}]);
  });

  // The app's own client (components/app-providers.tsx) keeps an answer for a while, asks again after a failure and calls an answer fresh for 30 s: the check is a question about the rules
  // as they are now, and none of that suits it. The tests above run with a client that does none of it, so what the hook says for itself is held here, with the app's defaults.
  const appLike = () => new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0, staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: false } } });
  const checksAsked = () => get.mock.calls.filter((call) => String(call[0]).endsWith("/restore-check")).map((call) => String(call[0]));

  it("asks the gateway once when it fails, though the app's client would ask again: a gateway from before the route says 404 and is not asked three times", async () => {
    gateway([ANSWERED], () => RESTORED, () => {
      throw new ApiError(404, "Not Found");
    });
    await renderDialog({}, "sv", appLike());
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    await question();
    await waitFor(() => expect(checksAsked()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(checksAsked()).toHaveLength(1);
  });

  it("asks nothing until a version is asked about, and nothing about no version once the question is closed", async () => {
    gateway([ANSWERED], () => RESTORED, () => CHECK());
    await renderDialog({}, "sv", appLike());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(checksAsked()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    await within(asked).findByText(/står mot reglerna/);
    await userEvent.click(within(asked).getByRole("button", { name: "Avbryt" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(checksAsked()).toEqual(["/api/v1/schedule-versions/v-a/restore-check"]);
  });

  it("says that it is checking while the answer is on its way, and the question can be answered meanwhile", async () => {
    gateway([ANSWERED], () => RESTORED, () => new Promise(() => undefined));
    await renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    expect(await within(asked).findByRole("status")).toHaveTextContent("Kontrollerar versionens lektioner mot ramtid, lunch, tillgänglighet och elevernas ombyte …");
    expect(within(asked).getByRole("button", { name: "Återställ" })).toBeEnabled();
  });

  it("keeps no answer between two openings of the question: the second begins with the check on its way, not with the list of the first", async () => {
    let calls = 0;
    gateway([ANSWERED], () => RESTORED, () => (++calls === 1 ? CHECK() : new Promise(() => undefined)));
    await renderDialog({}, "sv", appLike());
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const first = await question();
    await within(first).findByText("2 lektioner av 40 i versionen står mot reglerna");
    await userEvent.click(within(first).getByRole("button", { name: "Avbryt" }));
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const second = await question();
    expect(await within(second).findByRole("status")).toHaveTextContent("Kontrollerar versionens lektioner");
    expect(within(second).queryByText("2 lektioner av 40 i versionen står mot reglerna")).toBeNull();
    expect(checksAsked()).toHaveLength(2);
  });

  const TAKES = "Återställningen tar bort publicerade lektioner ur kalendern. Tar du tillbaka den kommer de inte tillbaka förrän du publicerar igen, och det som ändrats på enskilda dagar (vikarie, sal, anteckning) kommer inte tillbaka alls.";

  it.each([
    ["no lesson breaks a rule", { breaking: 0, byReason: {}, listed: [] }, "Ingen av versionens lektioner står mot ramtid, lunch, tillgänglighet eller elevernas ombyte."],
    ["lessons break rules", {}, "2 lektioner av 40 i versionen står mot reglerna"],
  ])("says in the question that published lessons go, when the gateway says so and %s", async (_when, over, after) => {
    gateway([ANSWERED], () => RESTORED, () => CHECK({ ...over, takesCalendarLessons: true }));
    await renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    expect(await within(asked).findByText(TAKES)).toBeInTheDocument();
    expect(within(asked).getByText(after)).toBeInTheDocument();
  });

  it.each([["takes no published lesson", { takesCalendarLessons: false }], ["is from before the field", {}]])("says nothing of the calendar in the question when the gateway %s", async (_when, over) => {
    gateway([ANSWERED], () => RESTORED, () => CHECK({ breaking: 0, byReason: {}, listed: [], ...over }));
    await renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    await within(asked).findByText("Ingen av versionens lektioner står mot ramtid, lunch, tillgänglighet eller elevernas ombyte.");
    expect(within(asked).queryByText(TAKES)).toBeNull();
  });

  it("says that the version is too big for the check, with the two numbers, and that the restore goes on all the same (RESTORE_CHECK_TOO_MANY)", async () => {
    gateway([ANSWERED], () => RESTORED, () => {
      throw new ApiError(400, "Versionen har 3100 lektioner.", "RESTORE_CHECK_TOO_MANY", { lessons: 3100, max: 2500 });
    });
    await renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Återställ ”Före lovet”" }));
    const asked = await question();
    expect(await within(asked).findByText("Versionen har 3100 lektioner, och kontrollen före en återställning görs för högst 2500. Återställningen går ändå.")).toBeInTheDocument();
    expect(within(asked).queryByRole("list")).toBeNull();
    await userEvent.click(within(asked).getByRole("button", { name: "Återställ" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(restores()).toEqual([{}]);
  });
});
