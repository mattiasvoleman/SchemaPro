import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import { heldByLocks, type FillBlockedTime, type FillLeft, type FillProposal, type FillRequest } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import type { SwapSuggestion } from "@/lib/swaps";
import sv from "@/messages/sv.json";

/*
 * I VÄGEN, HELA KEDJAN (E19), in the dialog: under each time a left brick is held at there is a button that asks Gör plats for the chain, and says it. (Header of the dialog harness: VAD SOM STÅR I VÄGEN (E15).)
 *
 * VAD SOM STÅR I VÄGEN (E15): each brick that was left says which lessons hold the times the fewest hold, and when only locked lessons of the rounds hold one, the dialog says so and
 * offers "Lås upp omgången", for the chain moves no locked lesson (the coordinator's decision A). Never a silent empty result.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const release = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const swapsPost = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), FILL_MAX_BRICKS: 80, proposeFill: propose, applyFill: apply, releaseFill: release }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { post: swapsPost } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const brick = (group: string, nth: number): TrayBrick => ({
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

const proposalOf = (request: FillRequest, over: Partial<FillProposal> = {}): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: request.bricks?.length ?? 1,
  placed: (request.bricks ?? []).map((ref) => ({ key: `${ref.postId}.${ref.nth}`, postId: ref.postId, studentGroupId: ref.postId.slice(5), subjectId: "s1", teacherId: ref.teacherId, minutes: ref.minutes, lessonId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: false })),
  left: [],
  moved: [],
  truncated: false,
  ...over,
});
/** A brick of 7A left for want of a time, with the lessons that hold Monday 09:00. */
const leftWith = (inTheWay: FillBlockedTime[]): FillLeft => ({ key: "post-7a.1", postId: "post-7a", studentGroupId: "7a", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null, reason: "NO_FREE_START", inTheWay }) as FillLeft;
const at = (by: FillBlockedTime["by"]): FillBlockedTime => ({ dayOfWeek: 1, startMinutes: 540, by });
const holding = (lessonId: string | null, over: Partial<FillBlockedTime["by"][number]> = {}): FillBlockedTime["by"][number] => ({ lessonId, subjectId: "s1", studentGroupId: "8a", what: "TEACHER", locked: true, ...over });

let tray: TrayBrick[];

function view() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillDialog open onClose={vi.fn()} onApplied={vi.fn()} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
const pressed = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

/** Round 1 (year 8, the 60) proposed and taken in, so that its lessons are the dialog's; then round 2 answered with `second`. */
async function roundTwo(second: (request: FillRequest) => FillProposal) {
  view();
  fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
  pressed("Föreslå omgång 1 av 2");
  await screen.findByRole("button", { name: "Ta in i schemat" });
  pressed("Ta in i schemat");
  await screen.findByText("Omgång 1: lade 60 av 60.");
  propose.mockImplementationOnce(async (request: FillRequest) => second(request));
  pressed("Föreslå omgång 2 av 2");
}

beforeEach(() => {
  tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
  fetchTray.mockReset().mockImplementation(async () => trayOf(tray));
  propose.mockReset().mockImplementation(async (request: FillRequest) => proposalOf(request));
  apply.mockReset().mockImplementation(async (proposal: FillProposal) => {
    const laid = new Set(proposal.placed.map((entry) => entry.studentGroupId));
    tray = tray.filter((entry) => !laid.has(entry.studentGroupId));
    return { academicYearId: "y1", versionId: "v1", after: "1".repeat(32), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
  });
  release.mockReset().mockImplementation(async (_year: string, ids: string[]) => ({ academicYearId: "y1", versionId: "hv", released: ids.length, already: 0, kept: [], after: "e".repeat(32) }));
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});


const chain = (): SwapSuggestion => ({
  lessonId: "",
  academicYearId: "y1",
  unit: { lessonIds: [], links: [] },
  selectedLocked: false,
  proposals: [
    {
      id: "c1",
      kind: "MAKE_ROOM",
      moves: [{ lessonId: "l-post-8a.1", from: { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 }, to: { dayOfWeek: 3, startMinutes: 600, endMinutes: 660 } }],
      parallels: [],
      external: [],
      hard: [],
      soft: [],
      lessons: [{ id: "l-post-8a.1", subjectName: "Matematik", groupName: "8A", teacherId: "t1", coTeacherId: null, roomId: null, isLocked: false }],
      removedCalendarLessons: 0,
      levels: { "l-post-8a.1": 1 },
      depth: 1,
      lay: { lessonId: null, subjectName: "Matematik", groupName: "7A", teacherId: "t1", coTeacherId: null, roomId: null, slot: { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 } },
    },
  ],
  makeRoom: { target: { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 }, blockers: [], depth: 1, landingsCut: false },
  stats: { partners: 0, candidates: 0, judged: 0, refused: 0, truncated: false, chainsCut: false, elapsedMs: 2, phasesMs: { read: 0, index: 0, warm: 0, search: 0 } },
});

describe("hela kedjan för det som blev över", () => {
  it("offers the chain for each time a left brick is held at, and says it when asked, for the brick of the tray that the left one is", async () => {
    swapsPost.mockReset().mockResolvedValue(chain());
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("l-post-8a.1", { locked: false })]), { dayOfWeek: 2, startMinutes: 600, by: [holding("l-post-8a.2", { locked: false })] }])] }));
    await screen.findByText(/^I vägen: Måndag 09:00/);
    expect(swapsPost).not.toHaveBeenCalled();
    pressed("Visa kedjan för Måndag 09:00");
    expect(await screen.findByRole("list", { name: "Kedjan som gör plats Måndag 09:00" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Visa kedjan för Tisdag 10:00" })).toBeTruthy();
    expect(swapsPost).toHaveBeenCalledTimes(1);
    const [path, body] = swapsPost.mock.calls[0]!;
    expect(path).toBe("/api/v1/swaps/suggest");
    // The brick the left one is, of the tray: its group, subject, teacher and length.
    expect(body).toMatchObject({ brick: { studentGroupId: "7a", subjectId: "s1", teacherId: "t1", minutes: 60 }, makeRoom: { dayOfWeek: 1, startTime: "09:00", depth: 3 } });
    expect(screen.getByText(/Nivå 1:/)).toBeTruthy();
  });

  it("offers no chain for a brick that has no time held (a rule shuts every time)", async () => {
    await roundTwo((request) => proposalOf(request, { placed: [], left: [{ ...leftWith([]), inTheWay: undefined }] }));
    await screen.findByText(/Matematik 7A/);
    expect(screen.queryByRole("button", { name: /^Visa kedjan/ })).toBeNull();
  });
});
