import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";
import { LUNCH_SITTINGS } from "./school-days";
import { GROUP_LIST, MASTER_LESSONS, ROOM_LIST, SUBJECTS } from "./world";

/**
 * Where a lesson can stand, as the gateway answers it (src/calendar/possible-times.service.ts), for the browser suites of the board (E3):
 * POST /master-lessons/possible-times.
 *
 * It judges the fixture school's own lessons by the clash rule's three arms (a teacher, a room or a class that share a clock) and by the
 * class's meal, as the stub's judge does (gateway-lesson-judge.ts), which is enough to give every shape of answer the board paints: a
 * start that is free, one shut by the lunch, one held by a lesson that is named, and one held by several. The best times are the free
 * ones nearest the lesson's own, so that a spec can say which one is "1" without a ranking of its own. It is a stand-in for the answer's
 * SHAPE; what the gateway's judge says is held to the real judge by scripts/test/probe-mojliga-tider.ts.
 */

interface Brick {
  academicYearId: string;
  studentGroupId: string;
  subjectId: string;
  minutes: number;
  teacherId?: string;
  coTeacherId?: string;
}

interface Body {
  lessonId?: string;
  /** A brick of Att lägga (E4): a lesson that does not exist yet, asked about by what is known of it. */
  brick?: Brick;
  from?: string;
  to?: string;
  stepMinutes?: number;
  limit?: number;
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
const subjectName = (id: string) => Object.values(SUBJECTS).find((subject) => subject.id === id)?.name ?? "";
const className = (id: string) => GROUP_LIST.find((group) => group.id === id)?.name ?? "";

type Answer =
  | { kind: "STANDS" }
  | { kind: "FREE" }
  | { kind: "CLOSED"; code: "LUNCH"; params: Record<string, never> }
  | { kind: "IN_THE_WAY"; blockerId: string }
  | { kind: "CROWDED"; units: number; locked: boolean };

/** The lesson a question is about: one that exists, or a brick, which stands nowhere (Monday morning is only where the stub orders the times from). */
function subjectOf(body: Pick<Body, "lessonId" | "brick">) {
  if (body.brick) {
    const brick = body.brick;
    return {
      id: "brick",
      academicYearId: brick.academicYearId,
      studentGroupId: brick.studentGroupId,
      subjectId: brick.subjectId,
      teacherId: brick.teacherId ?? null,
      coTeacherId: brick.coTeacherId ?? null,
      roomId: null as string | null,
      dayOfWeek: 1,
      startTime: "08:00:00",
      endTime: `${String(Math.floor((480 + brick.minutes) / 60)).padStart(2, "0")}:${String((480 + brick.minutes) % 60).padStart(2, "0")}:00`,
      isLocked: false,
      isParked: true,
      unplaced: true,
    };
  }
  const lesson = MASTER_LESSONS.find((candidate) => candidate.id === body.lessonId);
  return lesson ? { ...lesson, unplaced: false } : null;
}

/** The stub judge's answer for a lesson (or brick) that would start at `start` on `day` and last `length` minutes: the clash rule's three arms and the class's meal. */
function answerFor(lesson: NonNullable<ReturnType<typeof subjectOf>>, length: number, day: number, start: number): Answer {
  const own = { day: lesson.dayOfWeek, start: minutes(lesson.startTime) };
  if (!lesson.unplaced && day === own.day && start === own.start) return { kind: "STANDS" };
  const end = start + length;
  if (LUNCH_SITTINGS.some((sitting) => sitting.studentGroupId === lesson.studentGroupId && sitting.dayOfWeek === day && overlaps(start, end, minutes(sitting.startTime), minutes(sitting.endTime)))) {
    return { kind: "CLOSED", code: "LUNCH", params: {} };
  }
  const holding = MASTER_LESSONS.filter(
    (other) =>
      other.id !== lesson.id &&
      !other.isParked &&
      other.dayOfWeek === day &&
      overlaps(start, end, minutes(other.startTime), minutes(other.endTime)) &&
      (other.studentGroupId === lesson.studentGroupId || (lesson.teacherId !== null && (other.teacherId === lesson.teacherId || other.coTeacherId === lesson.teacherId)) || (lesson.roomId !== null && other.roomId === lesson.roomId)),
  );
  if (holding.length === 0) return { kind: "FREE" };
  if (holding.length === 1 && !holding[0]!.isLocked) return { kind: "IN_THE_WAY", blockerId: holding[0]!.id };
  return { kind: "CROWDED", units: holding.length, locked: holding.some((other) => other.isLocked) };
}

function possibleTimes(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  const body = (context.body ?? {}) as Body;
  const lesson = subjectOf(body);
  if (!lesson) return new Reply(404, { detail: "Master lesson not found." });
  const from = minutes(body.from ?? "07:00");
  const to = minutes(body.to ?? "18:00");
  const step = body.stepMinutes ?? 5;
  const limit = body.limit ?? 12;
  const length = minutes(lesson.endTime) - minutes(lesson.startTime);
  const own = { day: lesson.dayOfWeek, start: minutes(lesson.startTime) };

  const answerAt = (day: number, start: number): Answer => answerFor(lesson, length, day, start);

  const days = [1, 2, 3, 4, 5].map((dayOfWeek) => {
    const runs: Array<Record<string, unknown>> = [];
    let open: { run: Record<string, unknown>; key: string } | null = null;
    for (let start = from; start + length <= to; start += step) {
      const answer = answerAt(dayOfWeek, start);
      const key = JSON.stringify(answer);
      if (open && open.key === key && (open.run["toMinutes"] as number) + step === start) {
        open.run["toMinutes"] = start;
        continue;
      }
      const run: Record<string, unknown> = { dayOfWeek, fromMinutes: start, toMinutes: start, ...answer };
      runs.push(run);
      open = { run, key };
    }
    return { dayOfWeek, runs };
  });

  const free: Array<{ dayOfWeek: number; start: number }> = [];
  for (const { dayOfWeek } of days) {
    for (let start = from; start + length <= to; start += 30) if (answerAt(dayOfWeek, start).kind === "FREE") free.push({ dayOfWeek, start });
  }
  free.sort((a, b) => Math.abs(a.dayOfWeek - own.day) - Math.abs(b.dayOfWeek - own.day) || Math.abs(a.start - own.start) - Math.abs(b.start - own.start) || a.start - b.start);
  const options = free.slice(0, limit).map((time, index) => ({
    rank: index + 1,
    dayOfWeek: time.dayOfWeek,
    startMinutes: time.start,
    endMinutes: time.start + length,
    lessons: [{ lessonId: lesson.id, roomId: lesson.roomId, startMinutes: time.start, endMinutes: time.start + length }],
    roomChanged: false,
    costs: [],
    wishes: { met: 0, avoided: 0 },
    score: index,
  }));

  const blockers: Record<string, unknown> = {};
  for (const { runs } of days) {
    for (const run of runs) {
      const id = run["blockerId"] as string | undefined;
      const other = id ? MASTER_LESSONS.find((candidate) => candidate.id === id) : undefined;
      if (id && other) {
        blockers[id] = { lessonId: id, className: className(other.studentGroupId), subjectName: subjectName(other.subjectId), dayOfWeek: other.dayOfWeek, startMinutes: minutes(other.startTime), endMinutes: minutes(other.endTime), isLocked: other.isLocked };
      }
    }
  }
  return {
    academicYearId: lesson.academicYearId,
    subject: {
      lessonId: lesson.unplaced ? null : lesson.id,
      className: className(lesson.studentGroupId),
      subjectName: subjectName(lesson.subjectId),
      minutes: length,
      lessonIds: lesson.unplaced ? [] : [lesson.id],
      isLocked: lesson.isLocked,
      unplaced: lesson.unplaced,
      current: lesson.unplaced ? null : { dayOfWeek: own.day, startMinutes: own.start, endMinutes: own.start + length },
    },
    stepMinutes: step,
    options,
    days,
    blockers,
    stats: { starts: 0, closed: 0, inTheWay: 0, crowded: 0, judged: 0, refused: 0, free: free.length, truncated: false, elapsedMs: 0, phasesMs: {} },
  };
}

/**
 * The rooms for a lesson laid at a day and clock (POST /master-lessons/room-choices): every room of the fixture school, the free ones
 * first with the lesson's own at the top, then the busy ones naming the lesson that stands in them. The pupils are twenty-five, so that a
 * room with fewer seats is "too small" and the answer has every shape the dialog words.
 */
function roomChoices(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  const body = (context.body ?? {}) as Pick<Body, "lessonId" | "brick"> & { dayOfWeek?: number; startTime?: string };
  const lesson = subjectOf(body);
  if (!lesson) return new Reply(404, { detail: "Master lesson not found." });
  const day = body.dayOfWeek ?? lesson.dayOfWeek;
  const start = minutes(body.startTime ?? lesson.startTime);
  const end = start + (minutes(lesson.endTime) - minutes(lesson.startTime));
  const needed = 25;
  const rows = ROOM_LIST.map((room) => {
    const standing = MASTER_LESSONS.filter((other) => other.id !== lesson.id && !other.isParked && other.roomId === room.id && other.dayOfWeek === day && overlaps(start, end, minutes(other.startTime), minutes(other.endTime)));
    const first = standing[0];
    const tooSmall = room.capacity !== null && room.capacity < needed;
    return {
      roomId: room.id,
      name: room.name,
      capacity: room.capacity,
      needed,
      state: first ? "BUSY" : "FREE",
      tooSmall,
      typeOk: true,
      sameTypeAsOwn: true,
      allowed: !tooSmall,
      lockedOut: false,
      lockLeavesNone: false,
      current: room.id === lesson.roomId,
      shared: false,
      rank: null as number | null,
      occupant: first
        ? { lessonId: first.id, className: className(first.studentGroupId), subjectName: subjectName(first.subjectId), dayOfWeek: first.dayOfWeek, startMinutes: minutes(first.startTime), endMinutes: minutes(first.endTime), isLocked: first.isLocked }
        : null,
      occupants: standing.length,
      closedBy: null,
      closedParams: {},
    };
  });
  const fits = rows.filter((row) => row.state === "FREE" && row.allowed).sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name, "sv"));
  fits.forEach((row, index) => {
    row.rank = index + 1;
  });
  const rooms = [...fits, ...rows.filter((row) => row.state === "FREE" && !row.allowed), ...rows.filter((row) => row.state === "BUSY")];
  return { academicYearId: lesson.academicYearId, lessonId: lesson.unplaced ? null : lesson.id, className: className(lesson.studentGroupId), subjectName: subjectName(lesson.subjectId), dayOfWeek: day, startMinutes: start, endMinutes: end, rooms };
}

/**
 * "Vad kan ligga här?" (POST /master-lessons/what-fits-here): each candidate is judged by the same stub judge as the possible times, at the day and clock asked.
 * The ones that are free fit, best first, with the first room of the fixture school that nobody stands in at that time (a brick has none of its own), and
 * `roomless` when there is none; the rest say what holds the time. A stand-in for the answer's SHAPE (src/calendar/what-fits.service.ts).
 */
function whatFitsHere(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  const body = (context.body ?? {}) as { academicYearId?: string; dayOfWeek?: number; startTime?: string; candidates?: Array<Pick<Body, "lessonId" | "brick">> };
  const day = body.dayOfWeek ?? 1;
  const start = minutes(body.startTime ?? "08:00");
  const blockers: Record<string, unknown> = {};
  const answers = (body.candidates ?? []).map((candidate, index) => {
    const lesson = subjectOf(candidate);
    if (!lesson) return { index, lessonId: null, className: "", subjectName: "", minutes: 0, answer: "UNJUDGED", rank: null };
    const length = minutes(lesson.endTime) - minutes(lesson.startTime);
    const base = { index, lessonId: lesson.unplaced ? null : lesson.id, className: className(lesson.studentGroupId), subjectName: subjectName(lesson.subjectId), minutes: length, rank: null as number | null };
    const answer = answerFor(lesson, length, day, start);
    if (answer.kind === "FREE") {
      const taken = new Set(MASTER_LESSONS.filter((other) => !other.isParked && other.dayOfWeek === day && overlaps(start, start + length, minutes(other.startTime), minutes(other.endTime))).map((other) => other.roomId));
      const room = ROOM_LIST.find((candidateRoom) => !taken.has(candidateRoom.id));
      return { ...base, answer: "FREE", lessons: [{ lessonId: "", roomId: room?.id ?? null, startMinutes: start, endMinutes: start + length }], roomChanged: false, roomless: room === undefined };
    }
    if (answer.kind === "IN_THE_WAY") {
      const other = MASTER_LESSONS.find((entry) => entry.id === answer.blockerId)!;
      blockers[other.id] = { lessonId: other.id, className: className(other.studentGroupId), subjectName: subjectName(other.subjectId), dayOfWeek: other.dayOfWeek, startMinutes: minutes(other.startTime), endMinutes: minutes(other.endTime), isLocked: other.isLocked };
      return { ...base, answer: "IN_THE_WAY", blockerId: other.id };
    }
    if (answer.kind === "CLOSED") return { ...base, answer: "CLOSED", code: answer.code, params: answer.params };
    if (answer.kind === "CROWDED") return { ...base, answer: "CROWDED", units: answer.units, locked: answer.locked };
    return { ...base, answer: "STANDS" };
  });
  const fitting = answers.filter((entry) => entry.answer === "FREE").sort((a, b) => Number((a as { roomless?: boolean }).roomless === true) - Number((b as { roomless?: boolean }).roomless === true) || a.index - b.index);
  fitting.forEach((entry, rank) => {
    entry.rank = rank + 1;
  });
  return { academicYearId: body.academicYearId ?? "", dayOfWeek: day, startMinutes: start, answers, fits: fitting.map((entry) => entry.index), blockers, stats: { candidates: answers.length, judged: fitting.length, refused: 0, truncated: false, elapsedMs: 0 } };
}

export const possibleTimesRoutes: GatewayRoute[] = [
  route("POST", "/api/v1/master-lessons/possible-times", possibleTimes),
  route("POST", "/api/v1/master-lessons/room-choices", roomChoices),
  route("POST", "/api/v1/master-lessons/what-fits-here", whatFitsHere),
];
