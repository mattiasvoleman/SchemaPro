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
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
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

function gateway(states: DirectReach[], restore: (body: unknown, call: number) => unknown) {
  let read = 0;
  let calls = 0;
  get.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/schedule-versions?")) return VERSIONS;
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

async function renderDialog(over: Record<string, unknown> = {}, locale: "sv" | "en" = "sv") {
  const dialog = props(over);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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
    expect(toast.success).toHaveBeenCalledWith("2 lektioner återställdes från versionen", { description: "I kalendern flyttades 3 och 1 togs bort." });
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
