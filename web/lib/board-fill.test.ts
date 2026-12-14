import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { applyFill, askEngine, BOARD_FILL_STALE, cancelAsk, clockOf, FILL_VERSION_NAME_MAX, fillFailureOf, fillFigures, proposalOfAnswer, proposeFill, releaseFill, shownReasonOf, undoFill, type AskAnswer, type FillProposal } from "./board-fill";
import { fillPreview } from "./fill-store";

const post = vi.hoisted(() => vi.fn());
const remove = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { post, delete: remove } }));

const brick = (key: string, over: Record<string, unknown> = {}) => ({ key, postId: "p", studentGroupId: "g", subjectId: "s", teacherId: "t", minutes: 60, lessonId: null, ...over });
const proposal = (over: Partial<FillProposal> = {}): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "a".repeat(32),
  asked: 4,
  placed: [
    { ...brick("p|t|60|1"), dayOfWeek: 2, startMinutes: 545, endMinutes: 605, roomId: "r1", noRoom: false },
    { ...brick("p|t|60|2"), dayOfWeek: 4, startMinutes: 480, endMinutes: 540, roomId: null, noRoom: true },
  ],
  left: [
    { ...brick("p|t|60|3"), reason: "NO_FREE_START" },
    { ...brick("p|t|60|4"), reason: "TIME" },
  ],
  moved: [],
  truncated: true,
  ...over,
});

beforeEach(() => post.mockReset());

describe("proposeFill", () => {
  it("asks the gateway for the scope and hands on the answer, with the abort signal", async () => {
    post.mockResolvedValue(proposal());
    const controller = new AbortController();
    const answer = await proposeFill({ academicYearId: "y1", scope: "CLASS", studentGroupId: "g1" }, controller.signal);
    expect(post).toHaveBeenCalledWith("/api/v1/board-fill/propose", { academicYearId: "y1", scope: "CLASS", studentGroupId: "g1" }, controller.signal);
    expect(answer?.placed).toHaveLength(2);
  });

  it("is no answer for a body that is not the gateway's (a proxy's page, an older gateway)", async () => {
    for (const body of [null, "<html>", {}, { basis: 1, placed: [], left: [] }, { basis: "x", placed: {}, left: [] }]) {
      post.mockResolvedValue(body);
      expect(await proposeFill({ academicYearId: "y1", scope: "SCHOOL" })).toBeNull();
    }
  });
});

describe("applyFill", () => {
  it("takes the proposal in as it was read: its basis and, per lesson, the key, the day, the clock and the room", async () => {
    post.mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [] });
    await applyFill(proposal());
    expect(post).toHaveBeenCalledWith("/api/v1/board-fill/apply", {
      academicYearId: "y1",
      basis: "a".repeat(32),
      items: [
        { key: "p|t|60|1", dayOfWeek: 2, startTime: "09:05", roomId: "r1" },
        { key: "p|t|60|2", dayOfWeek: 4, startTime: "08:00", roomId: null },
      ],
    });
  });
});

describe("applyFill with lessons moved (\"får flytta\")", () => {
  const moved = (over: Record<string, unknown> = {}) => ({
    lessonId: "l9",
    subjectId: "s",
    studentGroupId: "g",
    teacherId: "t2",
    forBrick: "p|t|60|1",
    from: { dayOfWeek: 2, startMinutes: 545, endMinutes: 605, roomId: "r1" },
    to: { dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: "r1" },
    ...over,
  });

  it("sends the lessons moved for a brick with that brick, each to the day and the clock it goes to, and none with a brick that moved nothing", async () => {
    post.mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [] });
    await applyFill(proposal({ moved: [moved()] }));
    const items = (post.mock.calls[0]![1] as { items: Array<Record<string, unknown>> }).items;
    expect(items[0]).toEqual({ key: "p|t|60|1", dayOfWeek: 2, startTime: "09:05", roomId: "r1", moves: [{ lessonId: "l9", dayOfWeek: 3, startTime: "10:00" }] });
    expect(items[1]).not.toHaveProperty("moves");
  });

  it("names the room of a lesson only when the move changes it, and never a room it did not have", async () => {
    post.mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [] });
    await applyFill(proposal({ moved: [moved({ to: { dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: "r2" } }), moved({ lessonId: "l10", from: { dayOfWeek: 2, startMinutes: 545, endMinutes: 605, roomId: null }, to: { dayOfWeek: 3, startMinutes: 720, endMinutes: 780, roomId: null } })] }));
    const moves = (post.mock.calls[0]![1] as { items: Array<{ moves: Array<Record<string, unknown>> }> }).items[0]!.moves;
    expect(moves).toEqual([
      { lessonId: "l9", dayOfWeek: 3, startTime: "10:00", roomId: "r2" },
      { lessonId: "l10", dayOfWeek: 3, startTime: "12:00" },
    ]);
  });

  it("sends the body as it always was for a proposal from a gateway that has no `moved` at all", async () => {
    post.mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [] });
    const old = proposal();
    delete (old as Partial<FillProposal>).moved;
    await applyFill(old);
    for (const item of (post.mock.calls[0]![1] as { items: Array<Record<string, unknown>> }).items) expect(item).not.toHaveProperty("moves");
  });
});

describe("applyFill's version name", () => {
  const sent = () => (post.mock.calls.at(-1) as [string, Record<string, unknown>])[1];

  it("names the version saved before the write when it is given a name, as the gateway takes it: trimmed, and never over its 80 characters", async () => {
    post.mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [] });
    await applyFill(proposal(), "  Före påfyllning: 7A ");
    expect(sent()["versionName"]).toBe("Före påfyllning: 7A");
    await applyFill(proposal(), "x".repeat(200));
    expect(sent()["versionName"]).toBe("x".repeat(FILL_VERSION_NAME_MAX));
    expect(FILL_VERSION_NAME_MAX).toBe(80);
  });

  it("leaves the field out when there is no name, so that the gateway's own stands", async () => {
    post.mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [] });
    await applyFill(proposal());
    expect(sent()).not.toHaveProperty("versionName");
    await applyFill(proposal(), "   ");
    expect(sent()).not.toHaveProperty("versionName");
  });
});

describe("undoFill", () => {
  it("restores the version saved before Ta in, and answers what the restore answers", async () => {
    post.mockResolvedValue({ restoredLessons: 126, safetyVersionId: "safety-1" });
    await expect(undoFill("v-1")).resolves.toEqual({ restoredLessons: 126, safetyVersionId: "safety-1" });
    expect(post).toHaveBeenCalledWith("/api/v1/schedule-versions/v-1/restore", {});
  });

  it("sends what the Ta in left the year as, with the hand-changed count when the question has been answered", async () => {
    post.mockResolvedValue({ restoredLessons: 126, safetyVersionId: "safety-1" });
    await undoFill("v-1", undefined, "a".repeat(32));
    expect(post).toHaveBeenLastCalledWith("/api/v1/schedule-versions/v-1/restore", { expectedState: "a".repeat(32) });
    await undoFill("v-1", 4, "a".repeat(32));
    expect(post).toHaveBeenLastCalledWith("/api/v1/schedule-versions/v-1/restore", { confirmHandChanged: 4, expectedState: "a".repeat(32) });
  });
});

describe("what is said", () => {
  it("writes a minute of the day as a clock", () => {
    expect([clockOf(0), clockOf(485), clockOf(1439)]).toEqual(["00:00", "08:05", "23:59"]);
  });

  it("counts what was laid of what was asked about, and what was left for each reason", () => {
    expect(fillFigures(proposal())).toEqual({ laid: 2, asked: 4, left: 2, byReason: { NO_FREE_START: 1, TIME: 1 } });
  });

  it("names the reason a brick is shown under once, for the count and for the list: a reason it has no word for is OTHER (g715 F8)", () => {
    expect(shownReasonOf({ reason: "NO_ROOM" })).toBe("NO_ROOM");
    expect(shownReasonOf({ reason: "TIME" })).toBe("TIME");
    expect(shownReasonOf({ reason: "TIME", tried: true })).toBe("TIME_TRIED");
    expect(shownReasonOf({ reason: "JUDGE", tried: true })).toBe("JUDGE");
    expect(shownReasonOf({ reason: "SOMETHING_NEWER" })).toBe("OTHER");
  });

  it("counts a brick the time ran out on after it was tried apart from one it ran out before it was begun on, and a TIME of an older gateway with no `tried` as the second (g536 L-6)", () => {
    const base = proposal();
    const withTried = proposal({ left: [...base.left, { ...base.left[1]!, key: "t|t|60|5", tried: true }, { ...base.left[1]!, key: "t|t|60|6", tried: true }, { ...base.left[1]!, key: "t|t|60|7", tried: false }] });
    expect(fillFigures(withTried).byReason).toEqual({ NO_FREE_START: 1, TIME: 2, TIME_TRIED: 2 });
    // Every brick left is counted in some reason, a tried one too.
    expect(fillFigures(withTried).left).toBe(5);
    // `tried` is said of a brick the time ran out on and of no other.
    expect(fillFigures(proposal({ left: [{ ...base.left[0]!, reason: "JUDGE", tried: true }] })).byReason).toEqual({ JUDGE: 1 });
  });

  it("tells a stale proposal and a time the judge now refuses from every other failure", () => {
    expect(fillFailureOf(new ApiError(409, "x", BOARD_FILL_STALE))).toEqual({ kind: "STALE" });
    expect(fillFailureOf(new ApiError(409, "x", "MASTER_LESSON_REFUSED"))).toEqual({ kind: "REFUSED" });
    expect(fillFailureOf(new ApiError(409, "x", "BOARD_ROOM_NOT_ALLOWED"))).toEqual({ kind: "REFUSED" });
    expect(fillFailureOf(new ApiError(500, "x"))).toEqual({ kind: "OTHER" });
    expect(fillFailureOf(new Error("x"))).toEqual({ kind: "OTHER" });
  });
});

describe("the preview store", () => {
  it("holds what the board draws, tells whoever follows it, and lets go of it", () => {
    const seen: Array<unknown> = [];
    const stop = fillPreview.subscribe(() => seen.push(fillPreview.get()?.proposal.asked ?? null));
    fillPreview.set({ proposal: proposal(), labels: new Map() });
    fillPreview.set(null);
    stop();
    fillPreview.set({ proposal: proposal(), labels: new Map() });
    expect(seen).toEqual([4, null]);
    fillPreview.set(null);
    expect(fillPreview.get()).toBeNull();
  });
});

describe("releaseFill (Lås upp omgången, E13; review g715)", () => {
  it("posts the year and the lessons to the route the gateway has, with the version's name cut to what the gateway takes, and hands on the answer", async () => {
    const answer = { academicYearId: "y1", versionId: "v1", released: 2, already: 0, kept: [], after: "a".repeat(32) };
    post.mockResolvedValue(answer);
    const ids = ["l1", "l2"] as const;
    expect(await releaseFill("y1", ids)).toEqual(answer);
    expect(post).toHaveBeenLastCalledWith("/api/v1/board-fill/release", { academicYearId: "y1", lessonIds: ["l1", "l2"] });
    await releaseFill("y1", ids, `  ${"x".repeat(FILL_VERSION_NAME_MAX + 20)}  `);
    expect(post).toHaveBeenLastCalledWith("/api/v1/board-fill/release", { academicYearId: "y1", lessonIds: ["l1", "l2"], versionName: "x".repeat(FILL_VERSION_NAME_MAX) });
    await releaseFill("y1", ids, "   ");
    expect(post).toHaveBeenLastCalledWith("/api/v1/board-fill/release", { academicYearId: "y1", lessonIds: ["l1", "l2"] });
  });
});

describe("askEngine (Fråga motorn, E7b)", () => {
  const answer = (over: Record<string, unknown> = {}) => ({ academicYearId: "y1", answeredBy: "ENGINE", outcome: "LAID", status: "OPTIMAL", basis: "e".repeat(32), asked: 1, placed: [], left: [], refused: [], notAsked: [], blockers: [], conflicts: [], holding: [], stats: { elapsedMs: 1, engineMs: 1, held: 0, fixed: 0, fixedBy: {} }, ...over });

  it("takes the gateway's answer as it is, and sends the question as it was made", async () => {
    post.mockResolvedValue(answer());
    const request = { academicYearId: "y1", scope: "CLASS" as const, studentGroupId: "g1", hold: [{ key: "k", dayOfWeek: 2, startTime: "09:00", roomId: null }], basis: "b".repeat(32) };
    expect(await askEngine(request)).toEqual(answer());
    expect(post).toHaveBeenCalledWith("/api/v1/board-fill/ask-engine", request, undefined);
  });

  it("sends the question's id in the query and not in the body, which a gateway before the field would refuse", async () => {
    post.mockResolvedValue(answer());
    await askEngine({ academicYearId: "y1", scope: "SCHOOL", askId: "0d1e2f3a-4b5c-4d6e-8f70-112233445566" });
    expect(post).toHaveBeenCalledWith("/api/v1/board-fill/ask-engine?askId=0d1e2f3a-4b5c-4d6e-8f70-112233445566", { academicYearId: "y1", scope: "SCHOOL" }, undefined);
  });

  it("reads a body with no lines of the proof as one with an empty list: the dialog is never handed undefined", async () => {
    const { conflicts: _none, ...without } = answer();
    post.mockResolvedValue(without);
    expect(await askEngine({ academicYearId: "y1", scope: "SCHOOL" })).toEqual(answer());
  });

  it("answers null to a body that is not the gateway's: another's answer (the fill's), an outcome it does not know, no basis, no list of places", async () => {
    for (const body of [answer({ answeredBy: "FILL" }), answer({ outcome: "MAYBE" }), answer({ basis: undefined }), answer({ placed: undefined }), null, "<html>"]) {
      post.mockResolvedValue(body);
      expect(await askEngine({ academicYearId: "y1", scope: "SCHOOL" })).toBeNull();
    }
  });
});

describe("cancelAsk (Avbryt's own call, g747)", () => {
  it("lets go of the question by its id, and says nothing when the call fails: a gateway before the route answers 404", async () => {
    remove.mockResolvedValueOnce(undefined);
    await cancelAsk("0d1e2f3a-4b5c-4d6e-8f70-112233445566");
    expect(remove).toHaveBeenCalledWith("/api/v1/board-fill/ask-engine/0d1e2f3a-4b5c-4d6e-8f70-112233445566");
    remove.mockRejectedValueOnce(new Error("HTTP 404"));
    await expect(cancelAsk("x")).resolves.toBeUndefined();
  });
});

describe("proposalOfAnswer", () => {
  const answer = (over: Partial<AskAnswer> = {}): AskAnswer =>
    ({ academicYearId: "y1", answeredBy: "ENGINE", outcome: "LAID", status: "OPTIMAL", basis: "e".repeat(32), asked: 3, placed: [], left: [], refused: [], notAsked: [], blockers: [], conflicts: [], holding: [], stats: { elapsedMs: 1, engineMs: 1, held: 0, fixed: 0, fixedBy: {} }, ...over }) as AskAnswer;

  it("is the bricks the question held and the bricks the engine laid, under the question's own basis, and what the judge refused as the bricks left", () => {
    const held = proposal();
    const made = proposalOfAnswer(
      answer({ holding: ["p|t|60|1"], placed: [{ ...brick("p|t|60|9"), dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: null, noRoom: true } as never], refused: [{ brick: brick("p|t|60|8") as never, refusals: [{ reason: "LUNCH", params: {} }] }] }),
      held,
    );
    expect(made.answeredBy).toBe("ENGINE");
    expect(made.basis).toBe("e".repeat(32));
    expect(made.asked).toBe(3);
    // Only the held brick the question named: the fill's other lesson (p|t|60|2) was not held, and is not a lesson of this proposal.
    expect(made.placed.map((entry) => entry.key)).toEqual(["p|t|60|1", "p|t|60|9"]);
    expect(made.left.map((entry) => [entry.key, entry.reason])).toEqual([["p|t|60|8", "JUDGE"]]);
    expect(made.moved).toEqual([]);
  });
});
