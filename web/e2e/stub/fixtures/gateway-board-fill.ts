import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";
import { GROUPS, MASTER_LESSONS, ROOMS, SUBJECTS, TEACHERS } from "./world";

/**
 * Lägg det som går (E7a), as the gateway answers it (src/board-fill/), for the browser suite of the board: POST /board-fill/propose and /apply.
 *
 * The tray is the fixture school's (gateway-board-tray.ts): two bricks. A proposal for the class or the school lays the one that can be laid
 * (Engelska for 7B, on Tuesday at 09:00 in the first room) and leaves the one nobody teaches, as the gateway does it. An apply answers what the
 * gateway answers and writes nothing: the stub's world is one for every spec, and a write that changed it would change the next spec's. What the
 * gateway chooses and judges is held to the real one by scripts/test/probe-lagg-det-som-gar.ts.
 */

const PARKED = MASTER_LESSONS.find((lesson) => lesson.isParked)!;
const POST_A = "00000000-0000-4000-8000-0000000000a1";
const POST_B = "00000000-0000-4000-8000-0000000000a2";
const BASIS = "0123456789abcdef0123456789abcdef";

function propose(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  const body = (context.body ?? {}) as { academicYearId?: string; scope?: string; studentGroupId?: string };
  const english = { key: `${POST_A}|${TEACHERS.anna.id}|60|1`, postId: POST_A, studentGroupId: GROUPS.g7B.id, subjectId: SUBJECTS.en.id, teacherId: TEACHERS.anna.id, minutes: 60, lessonId: null };
  const nobodys = { key: `${POST_B}|-|80|1`, postId: POST_B, studentGroupId: PARKED.studentGroupId, subjectId: PARKED.subjectId, teacherId: null, minutes: 80, lessonId: PARKED.id };
  const wantsEnglish = body.scope !== "CLASS" || body.studentGroupId === GROUPS.g7B.id;
  const wantsParked = body.scope !== "CLASS" || body.studentGroupId === PARKED.studentGroupId;
  return {
    academicYearId: body.academicYearId ?? PARKED.academicYearId,
    answeredBy: "FILL",
    basis: BASIS,
    asked: Number(wantsEnglish) + Number(wantsParked),
    placed: wantsEnglish
      ? [{ ...english, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: ROOMS.r101.id, noRoom: false, freeStarts: 12, rank: 1, costs: [] }]
      : [],
    left: wantsParked ? [{ ...nobodys, reason: "NO_TEACHER" }] : [],
    moved: [],
    truncated: false,
    stats: { elapsedMs: 40, worldMs: 10, probeMs: 20, costMs: 5, judgeMs: 5, worlds: 2 },
  };
}

function apply(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  const body = (context.body ?? {}) as { academicYearId?: string; items?: Array<{ key: string }> };
  return {
    academicYearId: body.academicYearId ?? PARKED.academicYearId,
    versionId: "00000000-0000-4000-8000-0000000000c1",
    // What the Ta in left the year as, which a round's Ångra sends back: without it the dialog offers none.
    after: "e".repeat(32),
    laid: (body.items ?? []).map((item, index) => ({ key: item.key, lessonId: `00000000-0000-4000-8000-0000000000d${index}`, created: true, noRoom: false })),
  };
}

/**
 * Fråga motorn (E7b): POST /board-fill/ask-engine. A question about the whole school is answered as the engine answers it when it lays what was asked, with two lessons that stand
 * kept as locks in the question (`stats.fixed`); one about class 8A is answered as the gateway answers a week whose kept lessons would take the class's only lunch break, with a 409
 * and the flat values the page says it by. The answer is the shape the real one has (src/board-fill/ask-engine.service.ts); what the engine lays and what the gateway counts is held
 * to the real ones by scripts/test/probe-fraga-motorn.ts, probe-fraga-motorn-varldar.ts and probe-fraga-motorn-lunch.ts.
 */
function askEngine(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  const body = (context.body ?? {}) as { academicYearId?: string; scope?: string; studentGroupId?: string };
  if (body.scope === "CLASS" && body.studentGroupId === PARKED.studentGroupId) {
    return new Reply(409, {
      status: 409,
      message: "Att hålla lektionerna stilla lämnar klass 8A utan lunchrast.",
      code: "BOARD_FILL_ASK_CANNOT_HOLD",
      params: { reason: "LUNCH", className: "8A", dayOfWeek: 1, lessons: 2, classes: 1, named: "Matematik 8A 12:00–12:30; Svenska 8A 12:30–13:00" },
    });
  }
  const english = { key: `${POST_A}|${TEACHERS.anna.id}|60|1`, postId: POST_A, studentGroupId: GROUPS.g7B.id, subjectId: SUBJECTS.en.id, teacherId: TEACHERS.anna.id, minutes: 60, lessonId: null };
  const nobodys = { key: `${POST_B}|-|80|1`, postId: POST_B, studentGroupId: PARKED.studentGroupId, subjectId: PARKED.subjectId, teacherId: null, minutes: 80, lessonId: PARKED.id };
  return {
    academicYearId: body.academicYearId ?? PARKED.academicYearId,
    answeredBy: "ENGINE",
    outcome: "LAID",
    status: "OPTIMAL",
    basis: BASIS,
    asked: 2,
    placed: [{ ...english, dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: ROOMS.r101.id, noRoom: false, freeStarts: 12, rank: 1, costs: [] }],
    left: [{ ...nobodys, reason: "NO_TEACHER" }],
    refused: [],
    notAsked: [],
    blockers: [],
    conflicts: [],
    holding: [],
    moved: [],
    stats: { elapsedMs: 900, engineMs: 700, held: 120, fixed: 2, fixedBy: { NO_POST: 1, NOT_STARTABLE: 1 } },
  };
}

/** "Lås upp omgången": every lesson named is handed over, none was the engine's already and none is kept. */
function release(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  const body = (context.body ?? {}) as { academicYearId?: string; lessonIds?: string[] };
  return {
    academicYearId: body.academicYearId ?? PARKED.academicYearId,
    versionId: "00000000-0000-4000-8000-0000000000c2",
    released: body.lessonIds?.length ?? 0,
    already: 0,
    kept: [],
    after: "f".repeat(32),
  };
}

export const boardFillRoutes: GatewayRoute[] = [
  route("POST", "/api/v1/board-fill/propose", propose),
  route("POST", "/api/v1/board-fill/apply", apply),
  route("POST", "/api/v1/board-fill/release", release),
  route("POST", "/api/v1/board-fill/ask-engine", askEngine),
  // Avbryt names the question it lets go of (g747): 204 whether the gateway found one or not.
  route("DELETE", "/api/v1/board-fill/ask-engine/:askId", () => undefined),
];
