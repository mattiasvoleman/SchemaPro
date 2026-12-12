import { describe, expect, it } from "vitest";
import fixture from "../../src/common/__fixtures__/year-clashes-cases.json";
import {
  buildGroupConflictMap,
  buildPupilBufferMap,
  detectConflicts,
  type ConflictHit,
} from "./conflicts";
import { buildRosterIndex } from "./lesson-audience";
import { withSharedRooms } from "./shared-rooms-board";
import type { AvailabilityConstraint, MasterLesson } from "./types";

/**
 * The board's clash check against the gateway's publish gate.
 *
 * src/common/year-clashes.ts mirrors detectConflicts' TEACHER, ROOM, GROUP
 * and AVAILABILITY arms so the publish gate PUB_CLASHES counts what this file
 * paints red. Both suites replay the same fixture, generated on the gateway
 * side; here the board's own function is asked, with the inputs it is given
 * on /admin/timetable, and its FRAME, LUNCH and ROOM_LOCK arms left out by
 * not passing their inputs — the gate does not count those (see the module).
 */

interface FixtureCase {
  name: string;
  input: {
    lessons: Array<Record<string, unknown> & { id: string }>;
    constraints: Array<Record<string, unknown>>;
    studentGroupOf: Array<[string, string | null]>;
    memberships: Array<{ studentId: string; studentGroupId: string }>;
    pupilBuffers: Array<{ studentGroupId: string; subjectId: string; minutesBefore: number; minutesAfter: number }>;
    halves?: Array<{ id: string; halfOfId: string }>;
    /** Ersättande grupper: the groups replacing a subject, which the page passes with its groups. */
    replacing?: Array<{ id: string; replacesSubjectId: string }>;
    /** Delade salar: the rooms that may hold several lessons at once, with their seats. */
    sharedRooms?: Array<{ roomId: string; seats: number }>;
    /** The weeks no lesson is written in (jullov): two lessons that meet only there are no clash. */
    closedWeeks?: { from: string; to: string; mondays: string[] };
  };
  clashes: Record<string, ConflictHit[]>;
}

const { cases } = fixture as unknown as { cases: FixtureCase[] };

/** Every group of a case, as the page's useGroups hands them over: with the läsår. */
function groupsOfCase(c: FixtureCase) {
  const special = new Map<string, Record<string, unknown>>();
  for (const half of c.input.halves ?? []) special.set(half.id, { ...half });
  for (const group of c.input.replacing ?? []) special.set(group.id, { ...special.get(group.id), ...group });
  const ids = new Set<string>([
    ...c.input.lessons.flatMap((lesson) => [
      lesson["studentGroupId"] as string,
      ...((lesson["extraGroupIds"] as string[] | undefined) ?? []),
    ]),
    ...special.keys(),
  ]);
  return [...ids].map((id) => ({ id, academicYearId: "y", ...special.get(id) }));
}

/**
 * The relation as the page builds it: the groups that share pupils, and, for a
 * case with shared rooms, the rooms laid on it (lib/shared-rooms-board.ts) from
 * the roster index the page holds. The gate's seats become rooms of that many
 * places under HARD, which reads a room exactly as the gate's seats do.
 */
function relationOf(c: FixtureCase, studentGroupOf: Map<string, string | null>) {
  const groups = groupsOfCase(c);
  const relation = buildGroupConflictMap(studentGroupOf, c.input.memberships, groups);
  if (!c.input.sharedRooms?.length) return relation;
  const rooms = c.input.sharedRooms.map((room) => ({ id: room.roomId, canBeShared: true, capacity: room.seats }));
  return withSharedRooms(relation, rooms, "HARD", buildRosterIndex(studentGroupOf, c.input.memberships, groups));
}

describe("the board paints what the publish gate counts", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const studentGroupOf = new Map(c.input.studentGroupOf);
    const found = detectConflicts(
      c.input.lessons.map((lesson) => ({ academicYearId: "y", isLocked: false, isParked: false, ...lesson })) as unknown as MasterLesson[],
      c.input.constraints.map((row, index) => ({
        id: `c${index}`,
        minGradeLevel: null,
        maxGradeLevel: null,
        reason: null,
        ...row,
      })) as unknown as AvailabilityConstraint[],
      studentGroupOf,
      // The page passes the school's groups, each with its läsår ("y", the
      // lessons'): the halves and the replacing groups among them are what
      // the relation reads, and a lesson's läsår is its own group's.
      relationOf(c, studentGroupOf),
      undefined,
      undefined,
      undefined,
      undefined,
      buildPupilBufferMap(c.input.pupilBuffers),
      c.input.closedWeeks
        ? { from: c.input.closedWeeks.from, to: c.input.closedWeeks.to, mondays: new Set(c.input.closedWeeks.mondays) }
        : undefined,
    );
    // The gate counts clashes and does not say how many minutes the pupils need between two lessons: `pupilMinutes` is the board's own addition, for the sentence of its list
    // (g462 L-7, g711 L3), so it is taken off before the two are compared.
    const withoutMinutes = new Map([...found.entries()].map(([id, hits]) => [id, hits.map(({ pupilMinutes: _minutes, ...hit }) => hit)]));
    expect(Object.fromEntries([...withoutMinutes.entries()].sort(([a], [b]) => (a < b ? -1 : 1)))).toEqual(c.clashes);
  });
});
