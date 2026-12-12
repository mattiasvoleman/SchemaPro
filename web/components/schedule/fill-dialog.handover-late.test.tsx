import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
 * LÅS UPP OMGÅNGEN (E13, a): what a Ta in lays is the school's, locked, and Generera holds it fast, which the measurement says the engine cannot do. Handed to the engine it is
 * unlocked and the machine's, and Generera can start from it. The dialog does it two ways: a choice before Ta in (the lessons are handed over as they are laid), and a button on
 * each round that was not (Lås upp omgång N). It is a write of its own after the Ta in: when it fails the lessons stand laid and locked, and the round says so and keeps its button;
 * and the year is changed by it, so the last round's Ångra is held to the year as it leaves it.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
const release = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
// The cap is pinned: these are of how rounds go, with small trays. What the real cap is, fill-dialog.limit.test.tsx and the handbook's test hold.
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), FILL_MAX_BRICKS: 80, proposeFill: propose, applyFill: apply, undoFill: undo, releaseFill: release }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const brick = (group: string, nth: number, over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId: `post-${group}`,
  nth,
  partKey: `part-${group}`,
  lessonId: null,
  studentGroupId: group,
  subjectId: "s1",
  teacherId: "t1",
  coTeacherId: null,
  minutes: 60,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
  ...over,
});
const bricksOf = (group: string, count: number, over: Partial<TrayBrick> = {}) => Array.from({ length: count }, (_, index) => brick(group, index + 1, over));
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

/** A proposal that lays all it was asked (a school asked whole answers with nothing placed). */
const proposalOf = (request: FillRequest): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: request.bricks?.length ?? 1,
  placed: (request.bricks ?? [{ postId: "post-7a", teacherId: "t1", minutes: 60, nth: 1 }]).map((ref) => ({ key: `${ref.postId}.${ref.nth}`, postId: ref.postId, studentGroupId: ref.postId.slice(5), subjectId: "s1", teacherId: ref.teacherId, minutes: ref.minutes, lessonId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: false })),
  left: [],
  moved: [],
  truncated: false,
});

/** What the tray holds: 60 of year 8's and 40 of year 7's, which is more than the 80 a proposal holds. */
let tray: TrayBrick[];
const onClose = vi.fn();
const onApplied = vi.fn();
let versions: number;

function view(over: Partial<FillDialogProps> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillDialog open onClose={onClose} onApplied={onApplied} yearId="y1" revision={1} groupById={groups} subjectById={subjects} {...over} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** What the Ta in of the n:th round left the year as. */
const afterOf = (n: number) => String(n).repeat(32);
/** The Ångra of a round: pressed, and the question about it answered. */
const takeBack = (name: string) => {
  pressed(name);
  pressed("Ja, ångra");
};

const school = async () => {
  fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
};
const pressed = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const asked = (n: number) => propose.mock.calls[n]![0] as FillRequest;
const groupsAsked = (n: number) => [...new Set(asked(n).bricks!.map((ref) => ref.postId.slice(5)))];

beforeEach(() => {
  tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
  versions = 0;
  fetchTray.mockReset().mockImplementation(async () => trayOf(tray));
  propose.mockReset().mockImplementation(async (request: FillRequest) => proposalOf(request));
  // Ta in takes the bricks out of the tray, as the gateway does.
  apply.mockReset().mockImplementation(async (proposal: FillProposal) => {
    const groupsLaid = new Set(proposal.placed.map((entry) => entry.studentGroupId));
    tray = tray.filter((entry) => !groupsLaid.has(entry.studentGroupId));
    versions += 1;
    return { academicYearId: "y1", versionId: `v${versions}`, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
  });
  undo.mockReset().mockResolvedValue({ restoredLessons: 0, safetyVersionId: "s" });
  toast.success.mockReset();
  toast.error.mockReset();
  onClose.mockReset();
  onApplied.mockReset();
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});


/** Proposes the round that is next and takes it in. */
async function fillRound(button: string) {
  pressed(button);
  await screen.findByRole("button", { name: "Ta in i schemat" });
  pressed("Ta in i schemat");
}

/** What the gateway answers a hand-over: how many it handed over, and the state it left the year in. */
const handed = (released: number, over: Record<string, unknown> = {}) => ({ academicYearId: "y1", versionId: "hv", released, already: 0, kept: [], after: "e".repeat(32), ...over });

beforeEach(() => {
  release.mockReset().mockImplementation(async (_year: string, ids: string[]) => handed(ids.length));
});


/*
 * The Ångra of a round puts back the version before that round. A hand-over of an EARLIER round made after the later round was taken is not in that version (round 1's lessons are locked in
 * it), so the later round's Ångra takes the hand-over with it and the dialog may not go on saying that round 1 is handed over. One made before the later round was taken is in the version and stays.
 */
describe("Lås upp omgången: what a later round's Ångra does to the hand-over of an earlier one", () => {
  it("offers the button for round 1 again when round 2's Ångra has put back the version in which round 1 was locked", async () => {
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText("Omgång 1: lade 60 av 60.");
    await fillRound("Föreslå omgång 2 av 2");
    await screen.findByRole("button", { name: "Ångra omgång 2" });
    pressed("Lås upp omgång 1");
    await screen.findByText("Lämnad till motorn.");
    tray = [...bricksOf("7a", 40)];
    pressed("Ångra omgång 2");
    pressed("Ja, ångra");
    await waitFor(() => expect(undo).toHaveBeenCalledWith("v2", undefined, "e".repeat(32)));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Ångra omgång 2" })).toBeNull());
    expect(screen.queryByText("Lämnad till motorn.")).toBeNull();
    expect(screen.getByRole("button", { name: "Lås upp omgång 1" })).toBeEnabled();
  });

  it("keeps round 1 handed over when it was handed over before round 2 was taken, which the version of round 2 holds", async () => {
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText("Omgång 1: lade 60 av 60.");
    pressed("Lås upp omgång 1");
    await screen.findByText("Lämnad till motorn.");
    await fillRound("Föreslå omgång 2 av 2");
    await screen.findByRole("button", { name: "Ångra omgång 2" });
    tray = [...bricksOf("7a", 40)];
    pressed("Ångra omgång 2");
    pressed("Ja, ångra");
    await waitFor(() => expect(undo).toHaveBeenCalledWith("v2", undefined, "2".repeat(32)));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Ångra omgång 2" })).toBeNull());
    expect(screen.getByText("Lämnad till motorn.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lås upp omgång 1" })).toBeNull();
  });
});
