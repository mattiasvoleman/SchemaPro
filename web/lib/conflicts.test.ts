import { describe, expect, it } from "vitest";
import type { AvailabilityConstraint, MasterLesson, TeachingRequirement } from "@/lib/types";
import {
  buildGroupConflictMap,
  buildPupilBufferMap,
  closingConstraints,
  conflictKinds,
  detectConflicts,
  pupilBufferOf,
  teacherIdsOf,
  toPlacement,
  weeksCanOverlap,
  validatePlacement,
  type LunchOf,
  type Meal,
  type Placement,
  type RoomLockCheck,
} from "./conflicts";
// The two free-time searches moved to their own module (see its header); the
// tests below still exercise them against the same placements.
import { findOpenSlots, openSlotsFor, suggestPlacements } from "./placement-search";
import { buildRosterIndex } from "./lesson-audience";
import { withSharedRooms } from "./shared-rooms-board";

// ---------------------------------------------------------------------------
// Factories. Placements default to the SAME slot (Monday 09:00–10:00) so that
// overlap is the baseline and non-overlap must be stated explicitly, but to a
// UNIQUE student group so that no test picks up an accidental GROUP clash.
// ---------------------------------------------------------------------------

let groupSeq = 0;

function makePlacement(overrides: Partial<Placement> = {}): Placement {
  return {
    id: null,
    dayOfWeek: 1,
    startMinutes: 9 * 60,
    endMinutes: 10 * 60,
    teacherId: null,
    roomId: null,
    studentGroupId: `unique-group-${++groupSeq}`,
    ...overrides,
  };
}

function makeConstraint(
  overrides: Partial<AvailabilityConstraint> = {},
): AvailabilityConstraint {
  return {
    id: "c1",
    resourceType: "TEACHER",
    userId: null,
    roomId: null,
    studentGroupId: null,
    minGradeLevel: null,
    maxGradeLevel: null,
    dayOfWeek: 1,
    date: null,
    startTime: "08:00",
    endTime: "17:00",
    type: "UNAVAILABLE",
    reason: null,
    ...overrides,
  };
}

function makeLesson(overrides: Partial<MasterLesson> = {}): MasterLesson {
  return {
    id: "L1",
    academicYearId: "year-1",
    isParked: false,
    subjectId: "subject-1",
    studentGroupId: `unique-group-${++groupSeq}`,
    teacherId: null,
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 1,
    startTime: "09:00",
    endTime: "10:00",
    isLocked: false,
    recurrence: "ALL_WEEKS",
    startDate: null,
    endDate: null,
    extraGroupIds: [],
    studentIds: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// toPlacement
// ---------------------------------------------------------------------------

describe("toPlacement", () => {
  it("converts wall-clock times to minutes and carries every scheduling field", () => {
    const lesson = makeLesson({
      id: "L9",
      dayOfWeek: 4,
      startTime: "08:15",
      endTime: "09:05:30", // seconds are ignored by timeToMinutes
      teacherId: "t1",
      coTeacherId: "t2",
      roomId: "r1",
      studentGroupId: "gA",
      extraGroupIds: ["gB"],
      studentIds: ["s1", "s2"],
    });

    expect(toPlacement(lesson)).toEqual({
      id: "L9",
      dayOfWeek: 4,
      startMinutes: 8 * 60 + 15,
      endMinutes: 9 * 60 + 5,
      teacherId: "t1",
      coTeacherId: "t2",
      roomId: "r1",
      studentGroupId: "gA",
      // Ersättande grupper read it: a replacing group's pupils leave its subject.
      subjectId: "subject-1",
      extraGroupIds: ["gB"],
      studentIds: ["s1", "s2"],
      recurrence: "ALL_WEEKS",
      startDate: null,
      endDate: null,
    });
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — interval semantics (probed through a shared teacher)
// ---------------------------------------------------------------------------

describe("validatePlacement interval semantics", () => {
  const at = (startMinutes: number, endMinutes: number) =>
    makePlacement({ teacherId: "t1", startMinutes, endMinutes });
  const otherAt = (startMinutes: number, endMinutes: number) =>
    makePlacement({ id: "other", teacherId: "t1", startMinutes, endMinutes });

  it("treats back-to-back lessons as conflict-free (half-open intervals)", () => {
    // candidate 09:00–10:00 vs other 10:00–11:00 — shared boundary, no clash
    expect(validatePlacement(at(540, 600), [otherAt(600, 660)], [])).toEqual([]);
    // ...and symmetrically when the other lesson ends where the candidate starts
    expect(validatePlacement(at(540, 600), [otherAt(480, 540)], [])).toEqual([]);
  });

  it("flags a single minute of overlap", () => {
    expect(validatePlacement(at(540, 600), [otherAt(599, 660)], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "other" },
    ]);
  });

  it("flags identical intervals", () => {
    expect(validatePlacement(at(540, 600), [otherAt(540, 600)], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "other" },
    ]);
  });

  it("flags full containment", () => {
    expect(validatePlacement(at(540, 600), [otherAt(555, 585)], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "other" },
    ]);
  });

  it("never conflicts across different days, even at identical times", () => {
    const other = makePlacement({
      id: "other",
      teacherId: "t1",
      dayOfWeek: 2,
      startMinutes: 540,
      endMinutes: 600,
    });
    expect(validatePlacement(at(540, 600), [other], [])).toEqual([]);
  });

  it("treats a zero-duration placement as busy strictly inside an interval but free at its boundaries", () => {
    // inside: 09:30–09:30 within 09:00–10:00
    expect(validatePlacement(at(570, 570), [otherAt(540, 600)], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "other" },
    ]);
    // exactly at the start / end boundary: half-open on both sides
    expect(validatePlacement(at(540, 540), [otherAt(540, 600)], [])).toEqual([]);
    expect(validatePlacement(at(600, 600), [otherAt(540, 600)], [])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — self-exclusion by id
// ---------------------------------------------------------------------------

describe("validatePlacement id handling", () => {
  it("skips the other placement carrying the candidate's own id", () => {
    const candidate = makePlacement({ id: "same", teacherId: "t1" });
    const stale = makePlacement({ id: "same", teacherId: "t1" });
    expect(validatePlacement(candidate, [stale], [])).toEqual([]);
  });

  it("never treats two null ids as the same lesson", () => {
    const candidate = makePlacement({ id: null, teacherId: "t1" });
    const other = makePlacement({ id: null, teacherId: "t1" });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "TEACHER", otherLessonId: undefined },
    ]);
  });

  it("omits otherLessonId when the clashing lesson is unsaved (null id)", () => {
    const candidate = makePlacement({ teacherId: "t1" });
    const other = makePlacement({ id: null, teacherId: "t1" });
    const hits = validatePlacement(candidate, [other], []);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.kind).toBe("TEACHER");
    expect(hits[0]?.otherLessonId).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — teachers
// ---------------------------------------------------------------------------

describe("teacherIdsOf", () => {
  /*
   * Exported for the same reason groupsOf is: the timetable kept its own copy
   * of this one line as `lesson.teacherId === filter`, which hid every lesson a
   * teacher only co-taught and filed a co-teacher-only lesson under "no teacher
   * at all".
   */
  it("names both teachers in the room", () => {
    expect(teacherIdsOf(makePlacement({ teacherId: "t1", coTeacherId: "t2" }))).toEqual([
      "t1",
      "t2",
    ]);
  });

  it("names the primary alone when there is no second", () => {
    expect(teacherIdsOf(makePlacement({ teacherId: "t1" }))).toEqual(["t1"]);
  });

  it("names the co-teacher when there is no primary", () => {
    // The mis-filing case: this lesson has a teacher, so it is not "no teacher".
    expect(
      teacherIdsOf(makePlacement({ teacherId: null, coTeacherId: "t2" })),
    ).toEqual(["t2"]);
  });

  it("is empty only when nobody teaches it", () => {
    expect(
      teacherIdsOf(makePlacement({ teacherId: null, coTeacherId: null })),
    ).toEqual([]);
  });
});

describe("validatePlacement teacher conflicts", () => {
  it("does not conflict when both lessons have no teacher", () => {
    const candidate = makePlacement({ teacherId: null });
    const other = makePlacement({ id: "other", teacherId: null });
    expect(validatePlacement(candidate, [other], [])).toEqual([]);
  });

  it("flags the candidate's co-teacher leading another lesson", () => {
    const candidate = makePlacement({ teacherId: "t1", coTeacherId: "t2" });
    const other = makePlacement({ id: "other", teacherId: "t2" });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "other" },
    ]);
  });

  it("flags two lessons sharing a co-teacher", () => {
    const candidate = makePlacement({ teacherId: "t1", coTeacherId: "shared" });
    const other = makePlacement({
      id: "other",
      teacherId: "t3",
      coTeacherId: "shared",
    });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "other" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — rooms
// ---------------------------------------------------------------------------

describe("validatePlacement room conflicts", () => {
  it("flags two lessons in the same room", () => {
    const candidate = makePlacement({ roomId: "r1" });
    const other = makePlacement({ id: "other", roomId: "r1" });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "ROOM", otherLessonId: "other" },
    ]);
  });

  it("does not conflict when both lessons are roomless", () => {
    const candidate = makePlacement({ roomId: null });
    const other = makePlacement({ id: "other", roomId: null });
    expect(validatePlacement(candidate, [other], [])).toEqual([]);
  });

  it("does not conflict across different rooms", () => {
    const candidate = makePlacement({ roomId: "r1" });
    const other = makePlacement({ id: "other", roomId: "r2" });
    expect(validatePlacement(candidate, [other], [])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — shared rooms (Placeringsregel 3, Delade salar)
// ---------------------------------------------------------------------------

describe("validatePlacement shared rooms (Delade salar)", () => {
  // Twenty pupils in each of 7A, 7B and 7C. The hall holds forty unless a test
  // says otherwise; the rule is HARD unless a test says otherwise.
  const pupilsOf = (group: string) => Array.from({ length: 20 }, (_, index) => `${group}-${index + 1}`);
  const home = new Map<string, string | null>(
    ["7A", "7B", "7C"].flatMap((group) => pupilsOf(group).map((pupil) => [pupil, group] as const)),
  );
  const noRelation = () => buildGroupConflictMap(home, []);
  const hall = (overrides: Partial<{ id: string; canBeShared: boolean; capacity: number | null }> = {}) => ({
    id: "hall",
    canBeShared: true,
    capacity: 40,
    ...overrides,
  });
  /** The relation the page builds once the check has arrived (lib/shared-rooms-board.ts). */
  const relationWith = (
    rooms: Array<ReturnType<typeof hall>>,
    mode: "OFF" | "SOFT" | "HARD" | null = "HARD",
    index = buildRosterIndex(home, []),
  ) => withSharedRooms(noRelation(), rooms, mode, index);
  const inHall = (id: string | null, group: string, overrides: Partial<Placement> = {}) =>
    makePlacement({ id, roomId: "hall", studentGroupId: group, ...overrides });
  const ask = (candidate: Placement, others: Placement[], relation = noRelation()) =>
    validatePlacement(candidate, others, [], home, relation);

  it("shared hall, pupils fit: no clash", () => {
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall()]))).toEqual([]);
  });

  it("shared hall, pupils do not fit: a clash with that lesson", () => {
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall({ capacity: 39 })]))).toEqual([
      { kind: "ROOM", otherLessonId: "b" },
    ]);
  });

  it("soft is held to the same capacity as hard", () => {
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall()], "SOFT"))).toEqual([]);
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall({ capacity: 39 })], "SOFT"))).toEqual([
      { kind: "ROOM", otherLessonId: "b" },
    ]);
  });

  it("a room that is not shared clashes as before", () => {
    const clash = [{ kind: "ROOM", otherLessonId: "b" }];
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")])).toEqual(clash);
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall({ canBeShared: false })]))).toEqual(clash);
    // Another room is the shared one.
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall({ id: "gym" })]))).toEqual(clash);
  });

  it("the rule off or never written: clash as before, and the relation comes back as it was", () => {
    for (const mode of ["OFF", null] as const) {
      const base = noRelation();
      expect(withSharedRooms(base, [hall()], mode, buildRosterIndex(home, []))).toBe(base);
      expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall()], mode))).toEqual([
        { kind: "ROOM", otherLessonId: "b" },
      ]);
    }
  });

  it("a room without a capacity is exclusive: there is no limit to share under", () => {
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], relationWith([hall({ capacity: null })]))).toEqual([
      { kind: "ROOM", otherLessonId: "b" },
    ]);
  });

  it("three lessons whose pairs fit but not all three: a clash with both", () => {
    const relation = relationWith([hall()]);
    const b = inHall("b", "7B");
    const c = inHall("c", "7C");
    expect(ask(inHall(null, "7A"), [b], relation)).toEqual([]);
    expect(ask(inHall(null, "7A"), [c], relation)).toEqual([]);
    expect(ask(inHall(null, "7A"), [b, c], relation)).toEqual([
      { kind: "ROOM", otherLessonId: "b" },
      { kind: "ROOM", otherLessonId: "c" },
    ]);
  });

  it("odd and even weeks share the hall as they always did, and are not counted together", () => {
    const relation = relationWith([hall({ capacity: 20 })]);
    const odd = inHall(null, "7A", { recurrence: "ODD_WEEKS" });
    const even = inHall("b", "7B", { recurrence: "EVEN_WEEKS" });
    expect(ask(odd, [even])).toEqual([]);
    expect(ask(odd, [even], relation)).toEqual([]);
    // An every-week lesson beside the odd-week one still has to fit it.
    const every = inHall("c", "7C", { recurrence: "ALL_WEEKS" });
    expect(ask(odd, [every, even], relation)).toEqual([{ kind: "ROOM", otherLessonId: "c" }]);
  });

  it("counts a pupil named on a lesson, and an extra group, once", () => {
    const relation = relationWith([hall({ capacity: 41 })]);
    // 7A's twenty, 7B's twenty and 7C-1 named on the candidate: forty-one fit forty-one.
    expect(ask(inHall(null, "7A", { studentIds: ["7C-1"] }), [inHall("b", "7B")], relation)).toEqual([]);
    expect(ask(inHall(null, "7A", { studentIds: ["7C-1", "7C-2"] }), [inHall("b", "7B")], relation)).toEqual([
      { kind: "ROOM", otherLessonId: "b" },
    ]);
  });

  it("a lesson whose pupils are unknown keeps the hall exclusive, loading class lists included", () => {
    const relation = relationWith([hall({ capacity: 1000 })]);
    expect(ask(inHall(null, "7A"), [inHall("b", "7X")], relation)).toEqual([{ kind: "ROOM", otherLessonId: "b" }]);
    const loading = relationWith([hall({ capacity: 1000 })], "HARD", buildRosterIndex(undefined, undefined));
    expect(ask(inHall(null, "7A"), [inHall("b", "7B")], loading)).toEqual([{ kind: "ROOM", otherLessonId: "b" }]);
  });

  it("leaves the teacher and the class alone: they still clash in a shared hall", () => {
    const relation = relationWith([hall({ capacity: 1000 })]);
    expect(
      ask(inHall(null, "7A", { teacherId: "t1" }), [inHall("b", "7B", { teacherId: "t1" })], relation),
    ).toEqual([{ kind: "TEACHER", otherLessonId: "b" }]);
    expect(ask(inHall(null, "7A"), [inHall("b", "7A")], relation).map((hit) => hit.kind)).toEqual(["GROUP"]);
  });

  it("keeps the replacing groups of the relation it is laid on", () => {
    const base = noRelation();
    const replacing = { replaced: new Map(), bySubject: new Map(), groupsOfStudent: new Map(), yearOf: new Map(), kept: new Set<string>() };
    base.replacing = replacing;
    const laid = withSharedRooms(base, [hall()], "HARD", buildRosterIndex(home, []));
    expect(laid).not.toBe(base);
    expect(laid.replacing).toBe(replacing);
    expect(laid.get("7A")).toBe(base.get("7A"));
  });

  it("detectConflicts paints a timetable only where the hall is over its seats", () => {
    const long = makeLesson({ id: "long", roomId: "hall", studentGroupId: "7A", startTime: "08:00", endTime: "10:00" });
    const first = makeLesson({ id: "first", roomId: "hall", studentGroupId: "7B", startTime: "08:00", endTime: "09:00" });
    const second = makeLesson({ id: "second", roomId: "hall", studentGroupId: "7C", startTime: "09:00", endTime: "10:00" });
    const paint = (lessons: MasterLesson[], relation = noRelation()) =>
      detectConflicts(lessons, [], home, relation);
    const relation = relationWith([hall()]);
    // Never more than forty at once: the generator's own week, and no clash.
    expect(paint([long, first, second], relation).size).toBe(0);
    // Without the rule the same week is three double bookings.
    expect([...paint([long, first, second]).keys()].sort()).toEqual(["first", "long", "second"]);
    // A third lesson at 08:30-09:30 puts sixty in the hall at 08:30-09:00.
    const third = makeLesson({ id: "third", roomId: "hall", studentGroupId: "7C", startTime: "08:30", endTime: "09:30" });
    expect([...paint([long, first, third], relation).keys()].sort()).toEqual(["first", "long", "third"]);
  });
});

// ---------------------------------------------------------------------------
// closingConstraints — the rows behind the AVAILABILITY hits
// ---------------------------------------------------------------------------

describe("closingConstraints", () => {
  it("is the rows validatePlacement makes an AVAILABILITY hit of, in the order they are given", () => {
    const candidate = makePlacement({ teacherId: "t1", roomId: "r1", studentGroupId: "gA" });
    const rows = [
      makeConstraint({ id: "elsewhere", userId: "t9" }),
      makeConstraint({ id: "room", resourceType: "ROOM", userId: null, roomId: "r1" }),
      makeConstraint({ id: "later", userId: "t1", startTime: "11:00", endTime: "12:00" }),
      makeConstraint({ id: "teacher", userId: "t1" }),
      makeConstraint({ id: "oneOff", userId: "t1", date: "2027-01-12" }),
    ];
    expect(closingConstraints(candidate, rows).map((row) => row.id)).toEqual(["room", "teacher"]);
    expect(validatePlacement(candidate, [], rows)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — groups
// ---------------------------------------------------------------------------

describe("validatePlacement group conflicts", () => {
  it("flags a shared primary group", () => {
    const candidate = makePlacement({ studentGroupId: "gA" });
    const other = makePlacement({ id: "other", studentGroupId: "gA" });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });

  it("flags the candidate's primary group attending the other lesson as an extra group", () => {
    const candidate = makePlacement({ studentGroupId: "gA" });
    const other = makePlacement({ id: "other", extraGroupIds: ["gA"] });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });

  it("flags a group shared through both lessons' extra groups", () => {
    const candidate = makePlacement({ extraGroupIds: ["gShared"] });
    const other = makePlacement({ id: "other", extraGroupIds: ["gShared"] });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — the pupils' own time around a lesson (ombyte, dusch)
//
// The rule that only widens ONE arm, which is the whole of it: the class is in
// the omklädningsrummet, the idrottslärare is not, and the gymnastiksal stands
// empty. So a buffer must create a GROUP clash where the clock shows none, and
// must leave a teacher pair and a room pair in that same gap alone. Both
// directions are tested, because a check that widened everything and a check
// that widened nothing both pass a test that only looks at the pupils.
// ---------------------------------------------------------------------------

describe("validatePlacement pupil buffers", () => {
  /** 09:00–10:00, as every placement here is. Its neighbour starts at 10:00. */
  const nextSlot = (overrides: Partial<Placement> = {}) =>
    makePlacement({ id: "other", startMinutes: 10 * 60, endMinutes: 11 * 60, ...overrides });

  it("flags a pupil clash the buffer alone creates, back to back on the clock", () => {
    // 09:00–10:00 with 20 minutes of dusch reaches 10:20, into a lesson the
    // same class has at 10:00. Nothing overlaps on the clock: the old check
    // reported nothing at all here, and the API now refuses it.
    const candidate = makePlacement({ studentGroupId: "gA", minutesAfter: 20 });
    expect(validatePlacement(candidate, [nextSlot({ studentGroupId: "gA" })], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other", pupilBufferOnly: true, pupilMinutes: 20 },
    ]);
  });

  it("flags it from the OTHER lesson's buffer too", () => {
    // The candidate needs nothing; the 10:00 lesson needs 15 minutes of ombyte
    // first, which reaches back to 09:45 — inside the candidate.
    const candidate = makePlacement({ studentGroupId: "gA" });
    const other = nextSlot({ studentGroupId: "gA", minutesBefore: 15 });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other", pupilBufferOnly: true, pupilMinutes: 15 },
    ]);
  });

  it("adds both sides up: neither buffer closes the gap alone, together they do", () => {
    // A 20-minute gap, 10 minutes of dusch on the first lesson and 10 of ombyte
    // on the second: 09:00–10:00 becomes 09:00–10:10 and 10:20–11:00 becomes
    // 10:10–11:00. Half-open, so 10:10 against 10:10 is still free — which is
    // the boundary the pupil window has to keep, exactly as the clock one does.
    const candidate = makePlacement({ studentGroupId: "gA", minutesAfter: 10 });
    const twentyLater = nextSlot({
      studentGroupId: "gA",
      startMinutes: 10 * 60 + 20,
      minutesBefore: 10,
    });
    expect(validatePlacement(candidate, [twentyLater], [])).toEqual([]);

    // One more minute on either side and the two windows meet.
    expect(
      validatePlacement(makePlacement({ studentGroupId: "gA", minutesAfter: 11 }), [
        twentyLater,
      ], []),
    ).toEqual([{ kind: "GROUP", otherLessonId: "other", pupilBufferOnly: true, pupilMinutes: 21 }]);
    expect(
      validatePlacement(candidate, [{ ...twentyLater, minutesBefore: 11 }], []),
    ).toEqual([{ kind: "GROUP", otherLessonId: "other", pupilBufferOnly: true, pupilMinutes: 21 }]);
  });

  it("leaves the TEACHER arm on the teaching span, buffer or no buffer", () => {
    // The idrottslärare does not shower with the class. Refusing this would
    // cost them the lesson after every idrott they teach.
    const candidate = makePlacement({ teacherId: "t1", minutesAfter: 30 });
    expect(validatePlacement(candidate, [nextSlot({ teacherId: "t1" })], [])).toEqual([]);
    // ...and symmetrically, from the other lesson's ombyte.
    expect(
      validatePlacement(makePlacement({ teacherId: "t1" }), [
        nextSlot({ teacherId: "t1", minutesBefore: 30 }),
      ], []),
    ).toEqual([]);
  });

  it("leaves the ROOM arm on the teaching span, buffer or no buffer", () => {
    // The hall is empty while the children are changing, and it is the scarcest
    // room the school has.
    const candidate = makePlacement({ roomId: "r1", minutesAfter: 30 });
    expect(validatePlacement(candidate, [nextSlot({ roomId: "r1" })], [])).toEqual([]);
    expect(
      validatePlacement(makePlacement({ roomId: "r1" }), [
        nextSlot({ roomId: "r1", minutesBefore: 30 }),
      ], []),
    ).toEqual([]);
  });

  it("reports a real overlap as a plain GROUP clash, without the buffer flag", () => {
    // The flag means "the clocks do not overlap", and it is what turns the
    // refusal into a sentence about ombyte. On a lesson that genuinely sits on
    // top of another it would be a lie the page then tells the admin.
    const candidate = makePlacement({ studentGroupId: "gA", minutesAfter: 20 });
    const overlapping = makePlacement({ id: "other", studentGroupId: "gA" });
    expect(validatePlacement(candidate, [overlapping], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });

  it("refuses nothing extra when the buffer meets a lesson sharing no pupils", () => {
    // makePlacement gives every placement its own group, so this is two
    // unrelated classes back to back — the common case, and the one a check
    // that widened the window without checking the groups would break.
    expect(validatePlacement(makePlacement({ minutesAfter: 45 }), [nextSlot()], [])).toEqual(
      [],
    );
  });

  it("does not let a buffer cross the alternating weeks that keep two lessons apart", () => {
    // Slöjd on odd weeks and idrott on even weeks never share a week, so no
    // amount of dusch on one can reach the other.
    const candidate = makePlacement({
      studentGroupId: "gA",
      recurrence: "ODD_WEEKS",
      minutesAfter: 30,
    });
    expect(
      validatePlacement(candidate, [nextSlot({ studentGroupId: "gA", recurrence: "EVEN_WEEKS" })], []),
    ).toEqual([]);
  });

  it("widens the pupil window for a shared STUDENT as well as a shared group", () => {
    // The individual-participant arm is the same arm: a pupil taking an
    // elective is in the omklädningsrummet on the same minutes their class is.
    const candidate = makePlacement({ studentIds: ["s1"], minutesAfter: 20 });
    expect(
      validatePlacement(candidate, [nextSlot({ studentIds: ["s1"] })], []),
    ).toEqual([{ kind: "GROUP", otherLessonId: "other", pupilBufferOnly: true, pupilMinutes: 20 }]);
  });

  it("leaves the frame, the meal and the constraints on the teaching span", () => {
    /*
     * NOT widened, and stated here so the omission is a decision on the record.
     *
     * A ramtid is the hours a stage may be TAUGHT in, a lunchsittning is when a
     * class eats, and an UNAVAILABLE rule is a window somebody is away in. The
     * API widens none of them either — it widens the lesson-against-lesson
     * pupil arm and nothing else — and inventing it here would make the browser
     * refuse placements the server accepts, which is the one failure this file
     * exists to prevent.
     */
    const candidate = makePlacement({
      studentGroupId: "gA",
      startMinutes: 14 * 60,
      endMinutes: 15 * 60,
      minutesAfter: 30,
    });
    const constraint = makeConstraint({
      resourceType: "STUDENT_GROUP",
      studentGroupId: "gA",
      startTime: "15:00",
      endTime: "16:00",
    });
    expect(validatePlacement(candidate, [], [constraint])).toEqual([]);

    const lunchOf = new Map([
      ["gA:1", { startMinutes: 15 * 60, endMinutes: 15 * 60 + 30 }],
    ]);
    expect(
      validatePlacement(
        candidate,
        [],
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        lunchOf,
      ),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// buildPupilBufferMap / pupilBufferOf / toPlacement with buffers
// ---------------------------------------------------------------------------

describe("buildPupilBufferMap", () => {
  const requirement = (
    studentGroupId: string,
    subjectId: string,
    minutesBefore: number,
    minutesAfter: number,
  ) => ({ studentGroupId, subjectId, minutesBefore, minutesAfter });

  it("keys on the pair a requirement is unique on, and keeps only the rows with a number", () => {
    const map = buildPupilBufferMap([
      requirement("gA", "idh", 10, 20),
      // Every other subject at every school: nothing to wait for, and nothing
      // worth a map entry to look up.
      requirement("gA", "ma", 0, 0),
      requirement("gB", "idh", 0, 15),
    ]);

    expect([...map.keys()].sort()).toEqual(["gA:idh", "gB:idh"]);
    expect(map.get("gA:idh")).toEqual({ minutesBefore: 10, minutesAfter: 20 });
    expect(map.get("gB:idh")).toEqual({ minutesBefore: 0, minutesAfter: 15 });
  });

  it("reads a lesson's buffer off its class, and answers nothing for a lesson that has none", () => {
    const map = buildPupilBufferMap([requirement("gA", "idh", 10, 20)]);

    expect(pupilBufferOf(map, { studentGroupId: "gA", subjectId: "idh" })).toEqual({
      minutesBefore: 10,
      minutesAfter: 20,
    });
    // Same class, other subject; and the same subject for a class that does not
    // read it. Neither is a buffer of 0 — it is no row at all.
    expect(pupilBufferOf(map, { studentGroupId: "gA", subjectId: "ma" })).toBeUndefined();
    expect(pupilBufferOf(map, { studentGroupId: "gB", subjectId: "idh" })).toBeUndefined();
    // A caller with no timplan at all asks nothing of the map.
    expect(pupilBufferOf(undefined, { studentGroupId: "gA", subjectId: "idh" })).toBeUndefined();
  });

  describe("a lesson several classes attend", () => {
    /*
     * The WIDEST of the attending groups' rules, per side.
     *
     * The guest class's pupils change and shower too, and the lesson holds all
     * of them — so the host's own row cannot be the whole answer. The cost is
     * accepted deliberately and asserted below: a guest with a longer rule
     * lengthens the block for the host as well.
     *
     * The gateway reads the same widest. If these two disagree the editor
     * refuses what the API accepts, or offers what it will refuse.
     */
    it("takes the guest class's longer rule over the host's", () => {
      const map = buildPupilBufferMap([
        requirement("gHost", "idh", 5, 10),
        requirement("gGuest", "idh", 15, 30),
      ]);

      expect(
        pupilBufferOf(map, {
          studentGroupId: "gHost",
          extraGroupIds: ["gGuest"],
          subjectId: "idh",
        }),
      ).toEqual({ minutesBefore: 15, minutesAfter: 30 });
    });

    it("takes each side from whichever class is widest on that side", () => {
      // Not "the widest row wins": the two sides are two rules. The host needs
      // the longer ombyte, the guest the longer dusch, and the lesson holds
      // both classes on both sides.
      const map = buildPupilBufferMap([
        requirement("gHost", "idh", 20, 5),
        requirement("gGuest", "idh", 5, 25),
      ]);

      expect(
        pupilBufferOf(map, {
          studentGroupId: "gHost",
          extraGroupIds: ["gGuest"],
          subjectId: "idh",
        }),
      ).toEqual({ minutesBefore: 20, minutesAfter: 25 });
    });

    it("does not let a guest class without a rule shrink the host's block", () => {
      // A guest with no row is not a guest with zeroes. buildPupilBufferMap
      // keeps only the rows carrying a number, so the miss must read as
      // "nothing to say", not as a 0 that a Math.min would win with.
      const map = buildPupilBufferMap([requirement("gHost", "idh", 10, 20)]);

      expect(
        pupilBufferOf(map, {
          studentGroupId: "gHost",
          extraGroupIds: ["gGuestA", "gGuestB"],
          subjectId: "idh",
        }),
      ).toEqual({ minutesBefore: 10, minutesAfter: 20 });
    });

    it("gives the host class the guest's rule when the host has none at all", () => {
      // The visiting class reads idrott; the host class is there for one lesson
      // and has no row of its own. Its pupils still shower.
      const map = buildPupilBufferMap([requirement("gGuest", "idh", 10, 20)]);

      expect(
        pupilBufferOf(map, {
          studentGroupId: "gHost",
          extraGroupIds: ["gGuest"],
          subjectId: "idh",
        }),
      ).toEqual({ minutesBefore: 10, minutesAfter: 20 });
    });

    it("still answers nothing when no attending class has a rule for the subject", () => {
      const map = buildPupilBufferMap([requirement("gA", "idh", 10, 20)]);

      expect(
        pupilBufferOf(map, {
          studentGroupId: "gHost",
          extraGroupIds: ["gGuest"],
          subjectId: "idh",
        }),
      ).toBeUndefined();
      // The same lesson in a subject nobody changes for.
      expect(
        pupilBufferOf(map, {
          studentGroupId: "gA",
          extraGroupIds: ["gGuest"],
          subjectId: "ma",
        }),
      ).toBeUndefined();
    });

    it("blocks the host class for the guest's minutes, all the way to a refusal", () => {
      // The whole point, through the engine rather than the lookup: the guest's
      // 30 minutes of dusch is what makes the host class's own next lesson a
      // clash. Neither class's row alone would have refused it — gHost asks for
      // 10 — and the cost lands on the host, which is the trade the comment on
      // pupilBufferOf argues for.
      const map = buildPupilBufferMap([
        requirement("gHost", "idh", 0, 10),
        requirement("gGuest", "idh", 0, 30),
      ]);
      const lessons = [
        makeLesson({
          id: "L1",
          studentGroupId: "gHost",
          extraGroupIds: ["gGuest"],
          subjectId: "idh",
        }),
        makeLesson({
          id: "L2",
          studentGroupId: "gHost",
          subjectId: "ma",
          startTime: "10:20",
          endTime: "11:20",
        }),
      ];

      // 10 minutes of dusch reaches 10:10 and the next lesson starts at 10:20:
      // the host's own rule leaves this grid clean.
      const hostOnly = buildPupilBufferMap([requirement("gHost", "idh", 0, 10)]);
      expect(
        detectConflicts(
          lessons,
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          hostOnly,
        ).size,
      ).toBe(0);

      const flagged = detectConflicts(
        lessons,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        map,
      );
      expect(flagged.get("L1")).toEqual([
        { kind: "GROUP", otherLessonId: "L2", pupilBufferOnly: true, pupilMinutes: 30 },
      ]);
      expect(flagged.get("L2")).toEqual([
        { kind: "GROUP", otherLessonId: "L1", pupilBufferOnly: true, pupilMinutes: 30 },
      ]);
    });

    it("leaves the guest class's teacher and room on the teaching span", () => {
      // The widest rule widens the PUPIL window and nothing else. The
      // idrottslärare may take the slot after the lesson and the hall stands
      // empty in it, however long the visiting class showers.
      const map = buildPupilBufferMap([requirement("gGuest", "idh", 0, 45)]);
      const lessons = [
        makeLesson({
          id: "L1",
          studentGroupId: "gHost",
          extraGroupIds: ["gGuest"],
          subjectId: "idh",
          teacherId: "t1",
          roomId: "r1",
        }),
        makeLesson({
          id: "L2",
          studentGroupId: "gOther",
          subjectId: "ma",
          teacherId: "t1",
          roomId: "r1",
          startTime: "10:00",
          endTime: "11:00",
        }),
      ];

      expect(
        detectConflicts(
          lessons,
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          map,
        ).size,
      ).toBe(0);
    });
  });

  it("carries the buffer onto the placement, and leaves one without it exactly as it was", () => {
    const lesson = makeLesson({ studentGroupId: "gA", subjectId: "idh" });
    const map = buildPupilBufferMap([requirement("gA", "idh", 10, 20)]);

    expect(toPlacement(lesson, map)).toMatchObject({ minutesBefore: 10, minutesAfter: 20 });
    // Not 0: the fields are absent, which is what keeps a caller that knows
    // nothing about the timplan producing the placement it always produced.
    expect(Object.hasOwn(toPlacement(lesson), "minutesBefore")).toBe(false);
    expect(Object.hasOwn(toPlacement(lesson, new Map()), "minutesAfter")).toBe(false);
  });

  it("is what detectConflicts marks a whole grid with", () => {
    // The grid's own path, which maps lessons to placements itself and so has
    // to be handed the map rather than the placements.
    const lessons = [
      makeLesson({ id: "L1", studentGroupId: "gA", subjectId: "idh" }),
      makeLesson({
        id: "L2",
        studentGroupId: "gA",
        subjectId: "ma",
        startTime: "10:00",
        endTime: "11:00",
      }),
    ];
    const map = buildPupilBufferMap([
      { studentGroupId: "gA", subjectId: "idh", minutesBefore: 0, minutesAfter: 20 },
    ]);

    // Without the map the two lessons are back to back and clean.
    expect(detectConflicts(lessons, []).size).toBe(0);

    const flagged = detectConflicts(
      lessons,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      map,
    );
    expect(flagged.get("L1")).toEqual([
      { kind: "GROUP", otherLessonId: "L2", pupilBufferOnly: true, pupilMinutes: 20 },
    ]);
    // Both ends of the pair are marked, or the grid rings only one of two
    // lessons that are equally in the way of each other.
    expect(flagged.get("L2")).toEqual([
      { kind: "GROUP", otherLessonId: "L1", pupilBufferOnly: true, pupilMinutes: 20 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — individual student participants
// ---------------------------------------------------------------------------

describe("validatePlacement student participants", () => {
  it("flags a student enrolled individually in both lessons (no map needed)", () => {
    const candidate = makePlacement({ studentIds: ["s1"] });
    const other = makePlacement({ id: "other", studentIds: ["s1", "s2"] });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });

  it("flags a candidate participant whose home class attends the other lesson", () => {
    const candidate = makePlacement({ studentIds: ["s1"] });
    const other = makePlacement({ id: "other", studentGroupId: "gHome" });
    const map = new Map<string, string | null>([["s1", "gHome"]]);
    expect(validatePlacement(candidate, [other], [], map)).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });

  it("flags the symmetric case: the other lesson's participant belongs to the candidate's class", () => {
    const candidate = makePlacement({ studentGroupId: "gHome" });
    const other = makePlacement({ id: "other", studentIds: ["s1"] });
    const map = new Map<string, string | null>([["s1", "gHome"]]);
    expect(validatePlacement(candidate, [other], [], map)).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });

  it("cannot detect home-class clashes without the studentGroupOf map", () => {
    const candidate = makePlacement({ studentIds: ["s1"] });
    const other = makePlacement({ id: "other", studentGroupId: "gHome" });
    // Same setup as above, but no map — only direct id intersection is checked.
    expect(validatePlacement(candidate, [other], [])).toEqual([]);
  });

  it("treats a student with no home class (null in the map) as unconstrained by classes", () => {
    const candidate = makePlacement({ studentIds: ["s1"] });
    const other = makePlacement({ id: "other", studentGroupId: "gHome" });
    const map = new Map<string, string | null>([["s1", null]]);
    expect(validatePlacement(candidate, [other], [], map)).toEqual([]);
  });

  it("reports GROUP once when both the class and a student clash with the same lesson", () => {
    // The class-overlap check and the participant check both fire here; one
    // clash with one lesson must still be a single hit so consumers can count
    // raw hits without over-counting.
    const candidate = makePlacement({ studentGroupId: "gA", studentIds: ["s1"] });
    const other = makePlacement({
      id: "other",
      studentGroupId: "gA",
      studentIds: ["s1"],
    });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — multiple kinds and multiple others
// ---------------------------------------------------------------------------

describe("validatePlacement replacing groups (Ersättande grupper)", () => {
  // 7A: Alva (in this year's SvA7) and Bo (in last year's SvA6, a membership
  // the rollover kept). Both groups replaced Svenska in their year.
  const groups = [
    { id: "g7a", academicYearId: "y26" },
    { id: "sva7", academicYearId: "y26", replacesSubjectId: "sv" },
    { id: "sva6", academicYearId: "y25", replacesSubjectId: "sv" },
  ];
  const home = new Map<string, string | null>([["alva", "g7a"], ["bo", "g7a"]]);
  const relation = buildGroupConflictMap(home, [
    { studentId: "alva", studentGroupId: "sva7" },
    { studentId: "bo", studentGroupId: "sva6" },
  ], groups);

  it("lets SvA7 sit beside 7A's svenska and nothing else of 7A's", () => {
    const sva = makePlacement({ id: "sva", studentGroupId: "sva7", subjectId: "sva" });
    expect(validatePlacement(makePlacement({ studentGroupId: "g7a", subjectId: "sv" }), [sva], [], home, relation)).toEqual([]);
    expect(validatePlacement(makePlacement({ studentGroupId: "g7a", subjectId: "ma" }), [sva], [], home, relation)).toEqual([
      { kind: "GROUP", otherLessonId: "sva" },
    ]);
  });

  it("holds a pupil of last year's SvA6, named on another lesson, to this year's svenska of their class", () => {
    const named = makePlacement({ id: "named", studentGroupId: "gOther", subjectId: "ma", studentIds: ["bo"] });
    expect(validatePlacement(makePlacement({ studentGroupId: "g7a", subjectId: "sv" }), [named], [], home, relation)).toEqual([
      { kind: "GROUP", otherLessonId: "named" },
    ]);
    // Alva is at SvA7 instead: named elsewhere, she clashes with nothing of 7A's svenska.
    const alva = makePlacement({ id: "alva", studentGroupId: "gOther", subjectId: "ma", studentIds: ["alva"] });
    expect(validatePlacement(makePlacement({ studentGroupId: "g7a", subjectId: "sv" }), [alva], [], home, relation)).toEqual([]);
  });

  it("keeps a teaching group's own svenska apart from SvA7 when they share a pupil, but not a half's", () => {
    // Sv7n is Svenska fördjupning (a teaching group, not a half), 7A:1 a half
    // of 7A; Alva is in both and in SvA7. Placed in Sv7n, she goes there.
    const withKept = buildGroupConflictMap(
      home,
      [
        { studentId: "alva", studentGroupId: "sva7" },
        { studentId: "alva", studentGroupId: "sv7n" },
        { studentId: "alva", studentGroupId: "half" },
      ],
      [
        ...groups,
        { id: "sv7n", academicYearId: "y26", kind: "TEACHING_GROUP", halfOfId: null },
        { id: "half", academicYearId: "y26", kind: "TEACHING_GROUP", halfOfId: "g7a" },
      ],
    );
    const sva = makePlacement({ id: "sva", studentGroupId: "sva7", subjectId: "sva" });
    expect(validatePlacement(makePlacement({ studentGroupId: "sv7n", subjectId: "sv" }), [sva], [], home, withKept)).toEqual([
      { kind: "GROUP", otherLessonId: "sva" },
    ]);
    expect(validatePlacement(makePlacement({ studentGroupId: "half", subjectId: "sv" }), [sva], [], home, withKept)).toEqual([]);
  });

  it("keeps the lessons of two groups replacing svenska apart when a pupil is in both", () => {
    const both = buildGroupConflictMap(
      home,
      [
        { studentId: "alva", studentGroupId: "sva7" },
        { studentId: "alva", studentGroupId: "sva7s" },
      ],
      [...groups, { id: "sva7s", academicYearId: "y26", replacesSubjectId: "sv", kind: "TEACHING_GROUP", halfOfId: null }],
    );
    const stod = makePlacement({ id: "stod", studentGroupId: "sva7s", subjectId: "sv" });
    expect(validatePlacement(makePlacement({ studentGroupId: "sva7", subjectId: "sv" }), [stod], [], home, both)).toEqual([
      { kind: "GROUP", otherLessonId: "stod" },
    ]);
  });

  it("takes nobody off a lesson whose own group's läsår it does not know", () => {
    // gUnknown is not among the groups the page passed: no läsår, no rule.
    const unknown = buildGroupConflictMap(new Map([["alva", "gUnknown"]]), [{ studentId: "alva", studentGroupId: "sva7" }], groups);
    const sva = makePlacement({ id: "sva", studentGroupId: "sva7", subjectId: "sva" });
    expect(
      validatePlacement(makePlacement({ studentGroupId: "gUnknown", subjectId: "sv" }), [sva], [], new Map([["alva", "gUnknown"]]), unknown),
    ).toEqual([{ kind: "GROUP", otherLessonId: "sva" }]);
  });
});

describe("validatePlacement combined conflicts", () => {
  it("reports every clashing resource kind against one lesson, in TEACHER/ROOM/GROUP order", () => {
    const candidate = makePlacement({
      teacherId: "t1",
      roomId: "r1",
      studentGroupId: "gA",
    });
    const other = makePlacement({
      id: "other",
      teacherId: "t1",
      roomId: "r1",
      studentGroupId: "gA",
    });
    expect(validatePlacement(candidate, [other], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "other" },
      { kind: "ROOM", otherLessonId: "other" },
      { kind: "GROUP", otherLessonId: "other" },
    ]);
  });

  it("accumulates hits across several other lessons", () => {
    const candidate = makePlacement({ teacherId: "t1", roomId: "r1" });
    const teacherClash = makePlacement({ id: "o1", teacherId: "t1" });
    const roomClash = makePlacement({ id: "o2", roomId: "r1" });
    expect(validatePlacement(candidate, [teacherClash, roomClash], [])).toEqual([
      { kind: "TEACHER", otherLessonId: "o1" },
      { kind: "ROOM", otherLessonId: "o2" },
    ]);
  });

  it("returns an empty list against an empty timetable with no constraints", () => {
    expect(validatePlacement(makePlacement({ teacherId: "t1" }), [], [])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — availability constraints
// ---------------------------------------------------------------------------

describe("validatePlacement availability constraints", () => {
  const candidate = () =>
    makePlacement({
      teacherId: "t1",
      roomId: "r1",
      studentGroupId: "gA",
      startMinutes: 540,
      endMinutes: 600,
    });

  it("flags an overlapping weekly UNAVAILABLE teacher constraint, without otherLessonId", () => {
    const hit = validatePlacement(candidate(), [], [
      makeConstraint({ userId: "t1", startTime: "09:30", endTime: "10:30" }),
    ]);
    expect(hit).toEqual([{ kind: "AVAILABILITY" }]);
    expect(hit[0]?.otherLessonId).toBeUndefined();
  });

  it("applies teacher constraints to the co-teacher as well", () => {
    const withCoTeacher = makePlacement({ teacherId: "t1", coTeacherId: "t2" });
    expect(
      validatePlacement(withCoTeacher, [], [makeConstraint({ userId: "t2" })]),
    ).toEqual([{ kind: "AVAILABILITY" }]);
  });

  it("uses half-open overlap: a constraint ending exactly at the lesson start is fine", () => {
    expect(
      validatePlacement(candidate(), [], [
        makeConstraint({ userId: "t1", startTime: "08:00", endTime: "09:00" }),
      ]),
    ).toEqual([]);
  });

  it("ignores PREFERRED_FREE and PREFERRED_BUSY constraints", () => {
    expect(
      validatePlacement(candidate(), [], [
        makeConstraint({ userId: "t1", type: "PREFERRED_FREE" }),
        makeConstraint({ userId: "t1", type: "PREFERRED_BUSY" }),
      ]),
    ).toEqual([]);
  });

  it("ignores one-off dated constraints (they act at publish time)", () => {
    expect(
      validatePlacement(candidate(), [], [
        makeConstraint({ userId: "t1", date: "2026-09-01" }),
      ]),
    ).toEqual([]);
  });

  it("ignores constraints on a different weekday", () => {
    expect(
      validatePlacement(candidate(), [], [
        makeConstraint({ userId: "t1", dayOfWeek: 2 }),
      ]),
    ).toEqual([]);
  });

  it("reads a weekly constraint with no weekday as EVERY day", () => {
    /*
     * This asserted the opposite, with no reason given, and the opposite is
     * what the engine does not do: TimeGrid.window_to_absolute_range expands a
     * null weekday across every teaching day. Reading it as "no day" here meant
     * the two halves of the app disagreed about the same row.
     *
     * Dated one-offs are skipped a few lines earlier, so after that point a
     * null weekday can only mean the recurring every-day case.
     *
     * No such row exists in production and the rules page cannot create one, so
     * this closes a divergence before anybody reaches it rather than fixing a
     * bug anybody has hit.
     */
    expect(
      validatePlacement(candidate(), [], [
        makeConstraint({ userId: "t1", dayOfWeek: null }),
      ]),
    ).toEqual([{ kind: "AVAILABILITY" }]);
  });

  it("still skips a one-off dated constraint, which publish handles", () => {
    // The other shape with a null weekday, and the reason the line above can
    // only mean "every day" by the time it runs.
    expect(
      validatePlacement(candidate(), [], [
        makeConstraint({ userId: "t1", dayOfWeek: null, date: "2027-02-24" }),
      ]),
    ).toEqual([]);
  });

  describe("year rules", () => {
    /*
     * The bug this branch exists for: a GRADE_LEVEL rule names no row — no
     * userId, no roomId, no studentGroupId — so it matched nothing here and was
     * ignored in silence. The solver refused to place åk 4 after 15:00 while
     * this function let the same lesson be dragged there and reported nothing,
     * and the gap search called the slot free.
     */
    const yearRule = (min: number | null, max: number | null) =>
      makeConstraint({
        resourceType: "GRADE_LEVEL",
        userId: null,
        minGradeLevel: min,
        maxGradeLevel: max,
      });

    const spans = (entries: Record<string, { min: number; max: number }>) =>
      new Map(Object.entries(entries));

    it("flags a lesson for a group inside the rule's years", () => {
      expect(
        validatePlacement(candidate(), [], [yearRule(4, 4)], undefined, undefined,
          spans({ gA: { min: 4, max: 4 } })),
      ).toEqual([{ kind: "AVAILABILITY" }]);
    });

    it("leaves a group outside the rule's years alone", () => {
      expect(
        validatePlacement(candidate(), [], [yearRule(4, 4)], undefined, undefined,
          spans({ gA: { min: 7, max: 7 } })),
      ).toEqual([]);
    });

    it("reaches a group that only overlaps the rule", () => {
      // Overlap, not containment: some of its pupils are in åk 6 and they
      // cannot be in two places.
      expect(
        validatePlacement(candidate(), [], [yearRule(4, 6)], undefined, undefined,
          spans({ gA: { min: 6, max: 7 } })),
      ).toEqual([{ kind: "AVAILABILITY" }]);
    });

    it("reaches through an extra group, not only the owning one", () => {
      const shared = { ...candidate(), extraGroupIds: ["g9"] };
      expect(
        validatePlacement(shared, [], [yearRule(9, 9)], undefined, undefined,
          spans({ gA: { min: 4, max: 4 }, g9: { min: 9, max: 9 } })),
      ).toEqual([{ kind: "AVAILABILITY" }]);
    });

    it("does not guess at a group whose year is unknown", () => {
      expect(
        validatePlacement(candidate(), [], [yearRule(4, 4)], undefined, undefined, spans({})),
      ).toEqual([]);
    });

    it("skips year rules entirely when no spans are supplied", () => {
      // What every caller got before this parameter existed. Stated so that a
      // caller which forgets to pass them fails visibly in review rather than
      // quietly reproducing the original bug.
      expect(
        validatePlacement(candidate(), [], [yearRule(4, 4)]),
      ).toEqual([]);
    });
  });

  it("flags a room constraint only for that room", () => {
    const roomConstraint = makeConstraint({
      resourceType: "ROOM",
      roomId: "r1",
      userId: null,
    });
    expect(validatePlacement(candidate(), [], [roomConstraint])).toEqual([
      { kind: "AVAILABILITY" },
    ]);
    const elsewhere = makePlacement({ roomId: "r2" });
    expect(validatePlacement(elsewhere, [], [roomConstraint])).toEqual([]);
  });

  it("never matches a room constraint against a roomless lesson, even with a null constraint room", () => {
    const roomless = makePlacement({ roomId: null });
    expect(
      validatePlacement(roomless, [], [
        makeConstraint({ resourceType: "ROOM", roomId: null }),
      ]),
    ).toEqual([]);
  });

  it("flags a student-group constraint matching an extra group", () => {
    const withExtra = makePlacement({ extraGroupIds: ["gExtra"] });
    expect(
      validatePlacement(withExtra, [], [
        makeConstraint({ resourceType: "STUDENT_GROUP", studentGroupId: "gExtra" }),
      ]),
    ).toEqual([{ kind: "AVAILABILITY" }]);
  });

  it("parses HH:MM:SS constraint times", () => {
    expect(
      validatePlacement(candidate(), [], [
        makeConstraint({
          userId: "t1",
          startTime: "08:00:00",
          endTime: "09:30:00",
        }),
      ]),
    ).toEqual([{ kind: "AVAILABILITY" }]);
  });
});

// ---------------------------------------------------------------------------
// detectConflicts
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// validatePlacement — ramtider
// ---------------------------------------------------------------------------

describe("validatePlacement frame times", () => {
  const frame = (
    min: number,
    max: number,
    start: string,
    end: string,
    dayOfWeek: number | null = null,
  ) => ({
    id: `f-${min}-${max}-${start}`,
    minGradeLevel: min,
    maxGradeLevel: max,
    dayOfWeek,
    startTime: `${start}:00`,
    endTime: `${end}:00`,
  });

  const spans = (entries: Record<string, { min: number; max: number }>) =>
    new Map(Object.entries(entries));

  /** 09:00-10:00 on a Monday, for group gA — the shared fixture's default. */
  const candidate = () => makePlacement({ studentGroupId: "gA" });

  const check = (
    placement: Placement,
    frames: ReturnType<typeof frame>[] | undefined,
    gradeSpanOf = spans({ gA: { min: 4, max: 4 } }),
  ) => validatePlacement(placement, [], [], undefined, undefined, gradeSpanOf, frames);

  it("is silent when no frames were supplied", () => {
    // The state every caller was in before frames existed, and the honest
    // reading of a query still in flight.
    expect(check(candidate(), undefined)).toEqual([]);
  });

  it("is silent when the school has no frames", () => {
    expect(check(candidate(), [])).toEqual([]);
  });

  it("leaves a lesson inside the frame alone", () => {
    expect(check(candidate(), [frame(4, 6, "08:00", "15:00")])).toEqual([]);
  });

  it("flags a lesson after the frame closes", () => {
    const late = makePlacement({
      studentGroupId: "gA",
      startMinutes: 16 * 60,
      endMinutes: 17 * 60,
    });
    expect(check(late, [frame(4, 6, "08:00", "15:00")])).toEqual([{ kind: "FRAME" }]);
  });

  it("flags a lesson before the frame opens", () => {
    const early = makePlacement({
      studentGroupId: "gA",
      startMinutes: 7 * 60,
      endMinutes: 8 * 60,
    });
    expect(check(early, [frame(4, 6, "08:00", "15:00")])).toEqual([{ kind: "FRAME" }]);
  });

  it("reports FRAME as its own kind, not as AVAILABILITY", () => {
    /*
     * The two are fixed differently: a busy teacher is one lesson to move, a
     * closed day may be the frame to change. A grid that said the same sentence
     * for both would send the reader to the wrong screen.
     */
    const late = makePlacement({
      studentGroupId: "gA",
      startMinutes: 16 * 60,
      endMinutes: 17 * 60,
    });
    const hits = check(late, [frame(4, 6, "08:00", "15:00")]);
    expect(hits.map((hit) => hit.kind)).not.toContain("AVAILABILITY");
  });

  it("does not reach a group in another stage", () => {
    const late = makePlacement({
      studentGroupId: "gA",
      startMinutes: 16 * 60,
      endMinutes: 17 * 60,
    });
    expect(check(late, [frame(7, 9, "08:00", "15:00")])).toEqual([]);
  });

  it("reports the double-booking first when a lesson is both", () => {
    // Whichever is listed first is what the grid shows; the booking's fix is
    // the unambiguous one.
    const late = makePlacement({
      id: "L1",
      studentGroupId: "gA",
      teacherId: "t1",
      startMinutes: 16 * 60,
      endMinutes: 17 * 60,
    });
    const other = makePlacement({
      id: "L2",
      studentGroupId: "gB",
      teacherId: "t1",
      startMinutes: 16 * 60,
      endMinutes: 17 * 60,
    });

    const hits = validatePlacement(
      late,
      [other],
      [],
      undefined,
      undefined,
      spans({ gA: { min: 4, max: 4 } }),
      [frame(4, 6, "08:00", "15:00")],
    );

    expect(hits.map((hit) => hit.kind)).toEqual(["TEACHER", "FRAME"]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — the meal
// ---------------------------------------------------------------------------

describe("validatePlacement lunch sittings", () => {
  const spans = (entries: Record<string, { min: number; max: number }>) =>
    new Map(Object.entries(entries));

  /** gA eats 11:30-12:00 on Monday. */
  const lunch = () =>
    new Map([["gA:1", { startMinutes: 11 * 60 + 30, endMinutes: 12 * 60 }]]);

  const at = (start: number, end: number) =>
    makePlacement({ studentGroupId: "gA", startMinutes: start, endMinutes: end });

  const check = (
    placement: Placement,
    lunchOf: ReturnType<typeof lunch> | undefined,
  ) =>
    validatePlacement(
      placement,
      [],
      [],
      undefined,
      undefined,
      spans({ gA: { min: 4, max: 4 } }),
      [],
      lunchOf,
    );

  it("is silent when no sittings were supplied", () => {
    // A band with no validator looks like a rule and behaves like decoration.
    // Absent is the honest reading of a query still in flight.
    expect(check(at(11 * 60 + 30, 12 * 60), undefined)).toEqual([]);
  });

  it("flags a lesson dropped on the class's own meal", () => {
    expect(check(at(11 * 60 + 45, 12 * 60 + 45), lunch())).toEqual([
      { kind: "LUNCH" },
    ]);
  });

  it("leaves a lesson that ends when the meal starts alone", () => {
    expect(check(at(10 * 60 + 30, 11 * 60 + 30), lunch())).toEqual([]);
  });

  it("leaves a lesson that starts when the meal ends alone", () => {
    expect(check(at(12 * 60, 13 * 60), lunch())).toEqual([]);
  });

  it("looks at the lesson's own weekday", () => {
    const tuesday = makePlacement({
      studentGroupId: "gA",
      dayOfWeek: 2,
      startMinutes: 11 * 60 + 45,
      endMinutes: 12 * 60 + 45,
    });
    expect(check(tuesday, lunch())).toEqual([]);
  });

  it("reports LUNCH once for a lesson two classes attend, not twice", () => {
    const shared = makePlacement({
      studentGroupId: "gA",
      extraGroupIds: ["gB"],
      startMinutes: 11 * 60 + 45,
      endMinutes: 12 * 60 + 45,
    });
    const both = new Map([
      ["gA:1", { startMinutes: 11 * 60 + 30, endMinutes: 12 * 60 }],
      ["gB:1", { startMinutes: 11 * 60 + 30, endMinutes: 12 * 60 }],
    ]);

    expect(check(shared, both)).toEqual([{ kind: "LUNCH" }]);
  });

  it("flags the lesson when only the second class is eating", () => {
    const shared = makePlacement({
      studentGroupId: "gA",
      extraGroupIds: ["gB"],
      startMinutes: 11 * 60 + 45,
      endMinutes: 12 * 60 + 45,
    });
    const onlyB = new Map([
      ["gB:1", { startMinutes: 11 * 60 + 30, endMinutes: 12 * 60 }],
    ]);

    expect(check(shared, onlyB)).toEqual([{ kind: "LUNCH" }]);
  });

  it("reports the double-booking before the meal", () => {
    // Whichever is listed first is what the grid shows, and a booking's fix is
    // the unambiguous one.
    const late = makePlacement({
      id: "L1",
      studentGroupId: "gA",
      teacherId: "t1",
      startMinutes: 11 * 60 + 45,
      endMinutes: 12 * 60 + 45,
    });
    const other = makePlacement({
      id: "L2",
      studentGroupId: "gB",
      teacherId: "t1",
      startMinutes: 11 * 60 + 45,
      endMinutes: 12 * 60 + 45,
    });

    const hits = validatePlacement(
      late,
      [other],
      [],
      undefined,
      undefined,
      spans({ gA: { min: 4, max: 4 } }),
      [],
      lunch(),
    );

    expect(hits.map((hit) => hit.kind)).toEqual(["TEACHER", "LUNCH"]);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — the locked room
// ---------------------------------------------------------------------------

describe("validatePlacement room locks", () => {
  /** Forbids every room but "ok". */
  const lock = (): RoomLockCheck => (placement) =>
    placement.roomId !== null && placement.roomId !== "ok";

  const at = (roomId: string | null) => makePlacement({ roomId });

  const check = (placement: Placement, roomLock?: RoomLockCheck) =>
    validatePlacement(
      placement,
      [],
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      roomLock,
    );

  it("is silent when no locks were supplied", () => {
    expect(check(at("wrong"), undefined)).toEqual([]);
  });

  it("flags a lesson in a room its lock forbids", () => {
    expect(check(at("wrong"), lock())).toEqual([{ kind: "ROOM_LOCK" }]);
  });

  it("leaves a lesson in an allowed room alone", () => {
    expect(check(at("ok"), lock())).toEqual([]);
  });

  it("reports the room lock last, after everything about time", () => {
    /*
     * A lock says nothing about WHEN the lesson is — it would be just as true
     * at any other hour — so a reader scanning the list wants the time clashes
     * first.
     */
    const candidate = makePlacement({ id: "L1", teacherId: "t1", roomId: "wrong" });
    const other = makePlacement({ id: "L2", teacherId: "t1", roomId: "elsewhere" });

    const hits = validatePlacement(
      candidate,
      [other],
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      lock(),
    );

    expect(hits.map((hit) => hit.kind)).toEqual(["TEACHER", "ROOM_LOCK"]);
  });
});

describe("detectConflicts", () => {
  it("returns an empty map for an empty timetable", () => {
    expect(detectConflicts([], []).size).toBe(0);
  });

  /*
   * detectConflicts took the spans and dropped them: it never passed them on to
   * validatePlacement. Every year-rule test below it went through
   * validatePlacement directly, so the whole suite stayed green while the
   * timetable page — which calls detectConflicts, not validatePlacement — kept
   * showing åk 4 as unflagged at 16:00.
   */
  it("passes the room locks on to each lesson it checks", () => {
    /*
     * detectConflicts is what the GRID reads; validatePlacement is the drag
     * predicate, which deliberately never gets the locks. So a lock that
     * reaches the one and not the other is invisible in exactly the place the
     * feature exists to be visible — the same hole the year spans had.
     */
    const lesson = makeLesson({ id: "L1", roomId: "wrong" });
    const locked: RoomLockCheck = (placement) => placement.roomId === "wrong";

    expect(
      detectConflicts([lesson], [], undefined, undefined, undefined, undefined, undefined, locked)
        .get("L1"),
    ).toEqual([{ kind: "ROOM_LOCK" }]);
  });

  it("passes the year spans on to each lesson it checks", () => {
    const lesson = makeLesson({ id: "L1", studentGroupId: "gA" });
    const rule = makeConstraint({
      resourceType: "GRADE_LEVEL",
      userId: null,
      minGradeLevel: 4,
      maxGradeLevel: 4,
    });
    const spans = new Map([["gA", { min: 4, max: 4 }]]);

    expect(detectConflicts([lesson], [rule], undefined, undefined, spans).get("L1")).toEqual([
      { kind: "AVAILABILITY" },
    ]);
  });

  it("leaves a year outside the rule alone when the spans are passed on", () => {
    const lesson = makeLesson({ id: "L1", studentGroupId: "gA" });
    const rule = makeConstraint({
      resourceType: "GRADE_LEVEL",
      userId: null,
      minGradeLevel: 4,
      maxGradeLevel: 4,
    });
    const spans = new Map([["gA", { min: 7, max: 9 }]]);

    expect(detectConflicts([lesson], [rule], undefined, undefined, spans).size).toBe(0);
  });

  it("returns an empty map for a clean timetable", () => {
    const monday = makeLesson({ id: "L1", teacherId: "t1" });
    const tuesday = makeLesson({ id: "L2", teacherId: "t1", dayOfWeek: 2 });
    const later = makeLesson({
      id: "L3",
      teacherId: "t1",
      startTime: "10:00",
      endTime: "11:00",
    });
    expect(detectConflicts([monday, tuesday, later], []).size).toBe(0);
  });

  it("flags both sides of a double-booking, each pointing at the other", () => {
    const l1 = makeLesson({ id: "L1", teacherId: "t-shared" });
    const l2 = makeLesson({
      id: "L2",
      teacherId: "t-shared",
      startTime: "09:30",
      endTime: "10:30",
    });
    const map = detectConflicts([l1, l2], []);
    expect(map.size).toBe(2);
    expect(map.get("L1")).toEqual([{ kind: "TEACHER", otherLessonId: "L2" }]);
    expect(map.get("L2")).toEqual([{ kind: "TEACHER", otherLessonId: "L1" }]);
  });

  it("leaves unaffected lessons out of the map", () => {
    const l1 = makeLesson({ id: "L1", roomId: "r1" });
    const l2 = makeLesson({ id: "L2", roomId: "r1" });
    const bystander = makeLesson({ id: "L3", dayOfWeek: 5 });
    const map = detectConflicts([l1, l2, bystander], []);
    expect(map.size).toBe(2);
    expect(map.has("L3")).toBe(false);
  });

  it("includes availability violations keyed by lesson id", () => {
    const l1 = makeLesson({ id: "L1", teacherId: "t1" });
    const map = detectConflicts([l1], [makeConstraint({ userId: "t1" })]);
    expect(map.get("L1")).toEqual([{ kind: "AVAILABILITY" }]);
  });

  it("forwards the studentGroupOf map so participant clashes surface on both lessons", () => {
    const classLesson = makeLesson({ id: "L1", teacherId: "t1", studentGroupId: "gA" });
    const elective = makeLesson({
      id: "L2",
      teacherId: "t2",
      studentGroupId: "gB",
      studentIds: ["s1"],
    });
    // Without the map the timetable looks clean...
    expect(detectConflicts([classLesson, elective], []).size).toBe(0);
    // ...with it, s1's home class (gA) makes both lessons clash.
    const map = detectConflicts(
      [classLesson, elective],
      [],
      new Map([["s1", "gA"]]),
    );
    expect(map.get("L1")).toEqual([{ kind: "GROUP", otherLessonId: "L2" }]);
    expect(map.get("L2")).toEqual([{ kind: "GROUP", otherLessonId: "L1" }]);
  });
});

// ---------------------------------------------------------------------------
// conflictKinds
// ---------------------------------------------------------------------------

describe("conflictKinds", () => {
  it("dedupes kinds preserving first-seen order", () => {
    expect(
      conflictKinds([
        { kind: "TEACHER", otherLessonId: "a" },
        { kind: "GROUP", otherLessonId: "b" },
        { kind: "TEACHER", otherLessonId: "c" },
        { kind: "AVAILABILITY" },
      ]),
    ).toEqual(["TEACHER", "GROUP", "AVAILABILITY"]);
  });

  it("returns an empty list for no hits", () => {
    expect(conflictKinds([])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// suggestPlacements
// ---------------------------------------------------------------------------

describe("suggestPlacements", () => {
  it("ranks same-day free slots by distance from the requested start", () => {
    const candidate = makePlacement({
      id: "move-me",
      dayOfWeek: 2,
      startMinutes: 540,
      endMinutes: 600,
      teacherId: "t1",
    });
    const blocker = makePlacement({
      id: "blocker",
      dayOfWeek: 2,
      startMinutes: 540,
      endMinutes: 600,
      teacherId: "t1",
    });

    expect(
      suggestPlacements(candidate, [blocker], [], { days: [2], limit: 4 }),
    ).toEqual([
      { dayOfWeek: 2, startMinutes: 480, endMinutes: 540, score: 60 },
      { dayOfWeek: 2, startMinutes: 600, endMinutes: 660, score: 60 },
      { dayOfWeek: 2, startMinutes: 615, endMinutes: 675, score: 75 },
      { dayOfWeek: 2, startMinutes: 630, endMinutes: 690, score: 90 },
    ]);
  });

  it("prefers same-day slots and only then walks to adjacent days", () => {
    const candidate = makePlacement({
      id: "move-me",
      dayOfWeek: 2,
      startMinutes: 540,
      endMinutes: 600,
      teacherId: "t1",
    });
    // The teacher is busy for the whole of Tuesday, so every same-day slot
    // conflicts and the nearest neighbours are Monday/Wednesday at 09:00.
    const allDayTuesday = makePlacement({
      id: "blocker",
      dayOfWeek: 2,
      startMinutes: 480,
      endMinutes: 1020,
      teacherId: "t1",
    });

    expect(suggestPlacements(candidate, [allDayTuesday], [])).toEqual([
      { dayOfWeek: 1, startMinutes: 540, endMinutes: 600, score: 1440 },
      { dayOfWeek: 3, startMinutes: 540, endMinutes: 600, score: 1440 },
      { dayOfWeek: 1, startMinutes: 525, endMinutes: 585, score: 1455 },
      { dayOfWeek: 1, startMinutes: 555, endMinutes: 615, score: 1455 },
      { dayOfWeek: 3, startMinutes: 525, endMinutes: 585, score: 1455 },
    ]);
  });

  it("excludes the requested slot itself even when it is conflict-free", () => {
    const candidate = makePlacement({
      id: null,
      dayOfWeek: 3,
      startMinutes: 540,
      endMinutes: 600,
      teacherId: "t1",
    });
    const suggestions = suggestPlacements(candidate, [], []);
    expect(
      suggestions.some((s) => s.dayOfWeek === 3 && s.startMinutes === 540),
    ).toBe(false);
    expect(
      suggestions.map((s) => ({ dayOfWeek: s.dayOfWeek, startMinutes: s.startMinutes, score: s.score })),
    ).toEqual([
      { dayOfWeek: 3, startMinutes: 525, score: 15 },
      { dayOfWeek: 3, startMinutes: 555, score: 15 },
      { dayOfWeek: 3, startMinutes: 510, score: 30 },
      { dayOfWeek: 3, startMinutes: 570, score: 30 },
      { dayOfWeek: 3, startMinutes: 495, score: 45 },
    ]);
  });

  it("ignores the candidate's own saved placement when it appears in others", () => {
    const candidate = makePlacement({
      id: "move-me",
      dayOfWeek: 2,
      startMinutes: 540,
      endMinutes: 600,
      teacherId: "t1",
    });
    const suggestions = suggestPlacements(candidate, [{ ...candidate }], [], {
      days: [2],
      limit: 3,
    });
    // If the id skip failed, every slot overlapping 09:00–10:00 would clash
    // with the candidate's own copy and 525/555 could not be suggested.
    expect(suggestions).toEqual([
      { dayOfWeek: 2, startMinutes: 525, endMinutes: 585, score: 15 },
      { dayOfWeek: 2, startMinutes: 555, endMinutes: 615, score: 15 },
      { dayOfWeek: 2, startMinutes: 510, endMinutes: 570, score: 30 },
    ]);
  });

  it("preserves the lesson duration and fits it inside the day window", () => {
    const candidate = makePlacement({
      id: "move-me",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 600, // 120 minutes
      teacherId: "t1",
    });
    // Window of exactly 120 minutes: only start 480 fits; day 1 at 480 is the
    // requested slot itself, so day 2 is the single suggestion.
    expect(
      suggestPlacements(candidate, [], [], {
        days: [1, 2],
        dayStartMinutes: 480,
        dayEndMinutes: 600,
      }),
    ).toEqual([{ dayOfWeek: 2, startMinutes: 480, endMinutes: 600, score: 1440 }]);
  });

  it("returns nothing when the lesson cannot fit in the day window", () => {
    const tenHours = makePlacement({
      id: "move-me",
      startMinutes: 480,
      endMinutes: 1080, // 600 min > default 08:00–17:00 window
      teacherId: "t1",
    });
    expect(suggestPlacements(tenHours, [], [])).toEqual([]);
  });

  it("skips slots blocked by availability constraints", () => {
    const candidate = makePlacement({
      id: "move-me",
      dayOfWeek: 1,
      startMinutes: 540,
      endMinutes: 600,
      teacherId: "t1",
    });
    const morningOff = makeConstraint({
      userId: "t1",
      startTime: "08:00",
      endTime: "12:00",
    });
    const suggestions = suggestPlacements(candidate, [], [morningOff], {
      days: [1],
    });
    expect(suggestions.map((s) => s.startMinutes)).toEqual([
      720, 735, 750, 765, 780,
    ]);
    expect(suggestions[0]).toEqual({
      dayOfWeek: 1,
      startMinutes: 720,
      endMinutes: 780,
      score: 180,
    });
  });

  it("returns nothing when every slot conflicts", () => {
    const candidate = makePlacement({
      id: "move-me",
      dayOfWeek: 1,
      startMinutes: 540,
      endMinutes: 600,
      teacherId: "t1",
    });
    const allWeekOff = makeConstraint({
      userId: "t1",
      startTime: "08:00",
      endTime: "17:00",
    });
    expect(suggestPlacements(candidate, [], [allWeekOff], { days: [1] })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// findOpenSlots
// ---------------------------------------------------------------------------

describe("findOpenSlots", () => {
  it("offers the earliest slots with the assigned teacher, up to the default limit of 8", () => {
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [],
      constraints: [],
    });
    expect(matches).toHaveLength(8);
    expect(matches[0]).toEqual({
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      teacherId: "t1",
      isFallback: false,
    });
    expect(matches[7]).toEqual({
      dayOfWeek: 1,
      startMinutes: 585,
      endMinutes: 645,
      teacherId: "t1",
      isFallback: false,
    });
    expect(matches.every((m) => m.dayOfWeek === 1 && !m.isFallback)).toBe(true);
  });

  it("treats a slot starting exactly when the class's lesson ends as free (half-open)", () => {
    const busyUntilNine = makePlacement({
      id: "existing",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      studentGroupId: "gA",
    });
    expect(
      findOpenSlots({
        studentGroupIds: ["gA"],
        durationMinutes: 60,
        primaryTeacherIds: ["t1"],
        fallbackTeacherIds: [],
        placements: [busyUntilNine],
        constraints: [],
        days: [1],
        dayStartMinutes: 480,
        dayEndMinutes: 600,
        stepMinutes: 15,
      }),
    ).toEqual([
      {
        dayOfWeek: 1,
        startMinutes: 540,
        endMinutes: 600,
        teacherId: "t1",
        isFallback: false,
      },
    ]);
  });

  it("counts a class still showering after its idrott as busy, but not its teacher", () => {
    /*
     * The same slot the half-open test above calls free, with 20 minutes of
     * dusch on the lesson before it.
     *
     * Without this the page would offer a slot validatePlacement then refuses —
     * and the admin has already accepted it by clicking. The existing lesson's
     * buffer is the half this search can know; the buffer of the lesson being
     * planned is not, because the subject is still being picked.
     *
     * The teacher is deliberately untouched by the same widening, which is why
     * the fallback teacher below is the one the slot comes back with in the
     * second case: t1 is free, the CLASS is not.
     */
    const showeringUntilTwenty = makePlacement({
      id: "existing",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      studentGroupId: "gA",
      teacherId: "t1",
      minutesAfter: 20,
    });
    const search = (placements: Placement[]) =>
      findOpenSlots({
        studentGroupIds: ["gA"],
        durationMinutes: 60,
        primaryTeacherIds: ["t1"],
        fallbackTeacherIds: [],
        placements,
        constraints: [],
        days: [1],
        dayStartMinutes: 480,
        dayEndMinutes: 600,
        stepMinutes: 15,
      });

    // 09:00 is inside the dusch, and 09:00-10:00 is the only slot that fits.
    expect(search([showeringUntilTwenty])).toEqual([]);
    // The same lesson without the buffer leaves it free, which is what pins the
    // refusal above on the buffer and not on the lesson.
    expect(search([{ ...showeringUntilTwenty, minutesAfter: undefined }])).toHaveLength(1);
  });

  it("counts a class attending another lesson as an extra group as busy", () => {
    const jointLesson = makePlacement({
      id: "joint",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      studentGroupId: "gOther",
      extraGroupIds: ["gA"],
    });
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [jointLesson],
      constraints: [],
      days: [1],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    expect(matches.map((m) => m.startMinutes)).toEqual([540]);
  });

  it("offers a fallback teacher only for slots where no primary is free, ranked after all primary matches", () => {
    const primaryBusyMonday = makePlacement({
      id: "busy",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 600,
      teacherId: "t1",
      studentGroupId: "gZ",
    });
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: ["t2"],
      placements: [primaryBusyMonday],
      constraints: [],
      days: [1, 2],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    // Tuesday's primary matches outrank Monday's fallback matches even though
    // Monday comes earlier in the week — assigned-teacher slots always win.
    expect(matches).toEqual([
      { dayOfWeek: 2, startMinutes: 480, endMinutes: 540, teacherId: "t1", isFallback: false },
      { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, teacherId: "t1", isFallback: false },
      { dayOfWeek: 1, startMinutes: 480, endMinutes: 540, teacherId: "t2", isFallback: true },
      { dayOfWeek: 1, startMinutes: 540, endMinutes: 600, teacherId: "t2", isFallback: true },
    ]);
  });

  it("applies the limit across the combined primary + fallback list", () => {
    const primaryBusyMonday = makePlacement({
      id: "busy",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 600,
      teacherId: "t1",
      studentGroupId: "gZ",
    });
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: ["t2"],
      placements: [primaryBusyMonday],
      constraints: [],
      days: [1, 2],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
      limit: 3,
    });
    expect(matches).toHaveLength(3);
    expect(matches[2]).toEqual({
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      teacherId: "t2",
      isFallback: true,
    });
  });

  it("yields no match for a slot where the classes are free but no teacher is", () => {
    const t1Busy = makePlacement({
      id: "b1",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      teacherId: "t1",
    });
    const t2Busy = makePlacement({
      id: "b2",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      teacherId: "t2",
    });
    expect(
      findOpenSlots({
        studentGroupIds: ["gA"],
        durationMinutes: 60,
        primaryTeacherIds: ["t1"],
        fallbackTeacherIds: ["t2"],
        placements: [t1Busy, t2Busy],
        constraints: [],
        days: [1],
        dayStartMinutes: 480,
        dayEndMinutes: 540,
        stepMinutes: 60,
      }),
    ).toEqual([]);
  });

  it("treats a teacher co-teaching another lesson as busy", () => {
    const coTeaching = makePlacement({
      id: "co",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      teacherId: "someone-else",
      coTeacherId: "t1",
    });
    expect(
      findOpenSlots({
        studentGroupIds: ["gA"],
        durationMinutes: 60,
        primaryTeacherIds: ["t1"],
        fallbackTeacherIds: [],
        placements: [coTeaching],
        constraints: [],
        days: [1],
        dayStartMinutes: 480,
        dayEndMinutes: 540,
        stepMinutes: 60,
      }),
    ).toEqual([]);
  });

  it("requires each participant's home class to be free", () => {
    const homeClassBusy = makePlacement({
      id: "homeroom",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      studentGroupId: "gB",
    });
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      participantStudentIds: ["s1"],
      studentGroupOf: new Map([["s1", "gB"]]),
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [homeClassBusy],
      constraints: [],
      days: [1],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    expect(matches.map((m) => m.startMinutes)).toEqual([540]);
  });

  it("excludes slots where a participant is individually booked elsewhere", () => {
    const elective = makePlacement({
      id: "elective",
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      studentIds: ["s1"],
    });
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      participantStudentIds: ["s1"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [elective],
      constraints: [],
      days: [1],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    expect(matches.map((m) => m.startMinutes)).toEqual([540]);
  });

  it("adds no group requirement for a participant with no home class", () => {
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      participantStudentIds: ["s1"],
      studentGroupOf: new Map([["s1", null]]),
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [],
      constraints: [],
      days: [1],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    expect(matches).toHaveLength(2);
  });

  it("excludes slots blocked by a weekly teacher UNAVAILABLE constraint", () => {
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [],
      constraints: [makeConstraint({ userId: "t1", startTime: "08:00", endTime: "09:00" })],
      days: [1],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    expect(matches.map((m) => m.startMinutes)).toEqual([540]);
  });

  it("excludes slots blocked by a weekly student-group UNAVAILABLE constraint", () => {
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [],
      constraints: [
        makeConstraint({
          resourceType: "STUDENT_GROUP",
          studentGroupId: "gA",
          startTime: "08:00",
          endTime: "09:00",
        }),
      ],
      days: [1],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    expect(matches.map((m) => m.startMinutes)).toEqual([540]);
  });

  it("ignores dated and preference constraints", () => {
    const matches = findOpenSlots({
      studentGroupIds: ["gA"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: [],
      placements: [],
      constraints: [
        makeConstraint({ userId: "t1", date: "2026-09-01" }),
        makeConstraint({ userId: "t1", type: "PREFERRED_FREE" }),
      ],
      days: [1],
      dayStartMinutes: 480,
      dayEndMinutes: 600,
      stepMinutes: 60,
    });
    expect(matches).toHaveLength(2);
  });

  it("returns nothing when the duration does not fit the day window", () => {
    expect(
      findOpenSlots({
        studentGroupIds: ["gA"],
        durationMinutes: 200,
        primaryTeacherIds: ["t1"],
        fallbackTeacherIds: [],
        placements: [],
        constraints: [],
        days: [1],
        dayStartMinutes: 480,
        dayEndMinutes: 600,
      }),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// openSlotsFor — Lägg till's slot finder
// ---------------------------------------------------------------------------

describe("openSlotsFor", () => {
  const requirement = (
    studentGroupId: string,
    teacherId: string | null,
    coTeacherId: string | null = null,
    subjectId = "sv",
  ) =>
    ({ id: `r-${studentGroupId}-${subjectId}`, subjectId, studentGroupId, teacherId, coTeacherId }) as TeachingRequirement;
  // Svenska for 7A with 7B along, as Lägg till holds it before any time is set.
  const draft = {
    subjectId: "sv",
    studentGroupId: "gA",
    extraGroupIds: ["gB"],
    studentIds: [] as string[],
    startTime: "",
    endTime: "",
  };
  const context = {
    requirements: [
      requirement("gA", "t1", "t2"),
      // The subject's teacher of another class: offered when t1 and t2 are not free.
      requirement("gC", "t3"),
      // Another subject's teacher of these classes teaches nothing of this lesson.
      requirement("gA", "t9", null, "ma"),
    ],
    lessons: [] as MasterLesson[],
    studentGroupOf: new Map<string, string | null>(),
    placements: [] as Placement[],
    constraints: [] as AvailabilityConstraint[],
  };
  const away = (userId: string, days: number[]) =>
    days.map((dayOfWeek) =>
      makeConstraint({ id: `${userId}-${dayOfWeek}`, userId, dayOfWeek, startTime: "00:00", endTime: "23:59" }),
    );

  it("offers the timplan's teacher of these classes first, for an hour when the dialog holds no times", () => {
    expect(openSlotsFor(draft, context)[0]).toEqual({
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
      teacherId: "t1",
      isFallback: false,
    });
  });

  it("takes the length the window has kept when a field is empty, and never End minus midnight", () => {
    const [kept] = openSlotsFor({ ...draft, endTime: "09:00", lengthMinutes: 40 }, context);
    expect(kept!.endMinutes - kept!.startMinutes).toBe(40);
    const [none] = openSlotsFor({ ...draft, endTime: "09:00" }, context);
    expect(none!.endMinutes - none!.startMinutes).toBe(60);
  });

  it("takes the length the dialog holds", () => {
    const [first] = openSlotsFor({ ...draft, startTime: "10:00", endTime: "11:20" }, context);
    expect(first!.endMinutes - first!.startMinutes).toBe(80);
  });

  it("keeps the extra class free too", () => {
    const busy = makePlacement({ id: "x", dayOfWeek: 1, startMinutes: 480, endMinutes: 540, studentGroupId: "gB" });
    expect(openSlotsFor(draft, { ...context, placements: [busy] })[0]!.startMinutes).toBe(540);
  });

  it("falls back to the subject's other teachers, and searches a weekend only at a school that teaches on one", () => {
    const constraints = [...away("t1", [1, 2, 3, 4, 5, 6, 7]), ...away("t2", [1, 2, 3, 4, 5, 6, 7]), ...away("t3", [1, 2, 3, 4, 5])];
    // t3 is free only at the weekend, and this school teaches none.
    expect(openSlotsFor(draft, { ...context, constraints })).toEqual([]);

    const lessons = [makeLesson({ dayOfWeek: 6 })];
    expect(openSlotsFor(draft, { ...context, constraints, lessons })[0]).toMatchObject({
      dayOfWeek: 6,
      teacherId: "t3",
      isFallback: true,
    });
  });
});

describe("teaching-group conflicts (groups sharing students)", () => {
  const base = {
    id: null,
    dayOfWeek: 1,
    startMinutes: 8 * 60,
    endMinutes: 9 * 60,
    teacherId: "t-1",
    coTeacherId: null,
    roomId: "r-1",
    extraGroupIds: [],
    studentIds: [],
  };
  const class7a: Placement = { ...base, id: "l-7a", studentGroupId: "g-7a" };
  const ma71: Placement = {
    ...base,
    id: "l-ma71",
    studentGroupId: "g-ma71",
    teacherId: "t-2",
    roomId: "r-2",
  };

  it("buildGroupConflictMap pairs a home class with a teaching group via a shared student", () => {
    const relation = buildGroupConflictMap(
      new Map([["s-1", "g-7a"]]),
      [{ studentId: "s-1", studentGroupId: "g-ma71" }],
    );
    expect(relation.get("g-7a")?.has("g-ma71")).toBe(true);
    expect(relation.get("g-ma71")?.has("g-7a")).toBe(true);
  });

  it("flags overlapping lessons for groups that share students", () => {
    const relation = buildGroupConflictMap(
      new Map([["s-1", "g-7a"]]),
      [{ studentId: "s-1", studentGroupId: "g-ma71" }],
    );
    const hits = validatePlacement(ma71, [class7a], [], new Map(), relation);
    expect(hits.map((hit) => hit.kind)).toContain("GROUP");
  });

  it("reports GROUP once when shared students and an individual participant both clash", () => {
    // The shared-students branch and the participant check are separate
    // routes to the same clash: s-2 attends both lessons individually while
    // s-1 ties the two groups together. One lesson, one hit.
    const relation = buildGroupConflictMap(
      new Map([["s-1", "g-7a"]]),
      [{ studentId: "s-1", studentGroupId: "g-ma71" }],
    );
    const hits = validatePlacement(
      { ...ma71, studentIds: ["s-2"] },
      [{ ...class7a, studentIds: ["s-2"] }],
      [],
      new Map(),
      relation,
    );
    expect(hits).toEqual([{ kind: "GROUP", otherLessonId: "l-7a" }]);
  });

  it("does NOT flag the same overlap without shared students", () => {
    // Same two lessons, but the membership rows connect nobody: the groups
    // are disjoint and may run in parallel. This is the non-vacuity twin of
    // the test above — remove the relation and the hit must disappear.
    const relation = buildGroupConflictMap(new Map([["s-1", "g-7a"]]), []);
    const hits = validatePlacement(ma71, [class7a], [], new Map(), relation);
    expect(hits.map((hit) => hit.kind)).not.toContain("GROUP");
  });

  it("ignores non-overlapping lessons even for conflicting groups", () => {
    const relation = buildGroupConflictMap(
      new Map([["s-1", "g-7a"]]),
      [{ studentId: "s-1", studentGroupId: "g-ma71" }],
    );
    const later = { ...ma71, startMinutes: 9 * 60, endMinutes: 10 * 60 };
    const hits = validatePlacement(later, [class7a], [], new Map(), relation);
    expect(hits).toHaveLength(0);
  });

  it("detectConflicts marks both lessons of a conflicting overlapping pair", () => {
    const relation = buildGroupConflictMap(
      new Map([["s-1", "g-7a"]]),
      [{ studentId: "s-1", studentGroupId: "g-ma71" }],
    );
    // detectConflicts takes MasterLesson rows (HH:MM times), not placements.
    const asLesson = (placement: Placement): MasterLesson =>
      ({
        id: placement.id!,
        academicYearId: "y-1",
        subjectId: "subj-1",
        studentGroupId: placement.studentGroupId,
        teacherId: placement.teacherId,
        coTeacherId: null,
        roomId: placement.roomId,
        dayOfWeek: placement.dayOfWeek,
        startTime: "08:00",
        endTime: "09:00",
        isLocked: false,
        extraGroupIds: [],
        studentIds: [],
      }) as unknown as MasterLesson;
    const map = detectConflicts(
      [asLesson(class7a), asLesson(ma71)],
      [],
      new Map(),
      relation,
    );
    expect(map.get("l-7a")).toBeTruthy();
    expect(map.get("l-ma71")).toBeTruthy();
  });

  it("two teaching groups sharing a student conflict with each other", () => {
    // Neither group is anyone's home class: Ma71 vs Sv73 with one common
    // student, connected purely through membership rows.
    const relation = buildGroupConflictMap(new Map(), [
      { studentId: "s-1", studentGroupId: "g-ma71" },
      { studentId: "s-1", studentGroupId: "g-sv73" },
    ]);
    const sv73 = { ...class7a, id: "l-sv73", studentGroupId: "g-sv73" };
    const hits = validatePlacement(ma71, [sv73], [], new Map(), relation);
    expect(hits.map((hit) => hit.kind)).toContain("GROUP");
  });
});

describe("alternating weeks", () => {
  const at = (overrides: Partial<MasterLesson>) =>
    toPlacement(makeLesson({ dayOfWeek: 1, startTime: "09:00", endTime: "10:00", ...overrides }));

  it("lets opposite parities share a slot, room and teacher", () => {
    // Slöjd udda veckor and hemkunskap jämna veckor in the same slot is the
    // whole point of the feature, and the grid must not refuse the drag.
    const slojd = at({ id: "L1", recurrence: "ODD_WEEKS", roomId: "r1", teacherId: "t1" });
    const hemkunskap = at({
      id: "L2",
      recurrence: "EVEN_WEEKS",
      roomId: "r1",
      teacherId: "t1",
      studentGroupId: slojd.studentGroupId,
    });

    expect(validatePlacement(hemkunskap, [slojd], [])).toEqual([]);
  });

  it("still reports a clash when both run the same weeks", () => {
    const first = at({ id: "L1", recurrence: "ODD_WEEKS", roomId: "r1" });
    const second = at({ id: "L2", recurrence: "ODD_WEEKS", roomId: "r1" });

    expect(conflictKinds(validatePlacement(second, [first], []))).toContain(
      "ROOM",
    );
  });

  it("still reports a clash when one of them runs every week", () => {
    const weekly = at({ id: "L1", roomId: "r1" });
    const odd = at({ id: "L2", recurrence: "ODD_WEEKS", roomId: "r1" });

    expect(conflictKinds(validatePlacement(odd, [weekly], []))).toContain(
      "ROOM",
    );
  });

  it("lets two consecutive half-terms share a slot", () => {
    const autumn = at({ id: "L1", roomId: "r1", endDate: "2026-10-30" });
    const winter = at({ id: "L2", roomId: "r1", startDate: "2026-11-02" });

    expect(validatePlacement(winter, [autumn], [])).toEqual([]);
  });

  it("reports a clash when the periods touch", () => {
    const first = at({ id: "L1", roomId: "r1", endDate: "2026-10-30" });
    const second = at({ id: "L2", roomId: "r1", startDate: "2026-10-30" });

    expect(conflictKinds(validatePlacement(second, [first], []))).toContain(
      "ROOM",
    );
  });

  it("agrees with the API rule on every combination", () => {
    // The two implementations must not drift: a lenient grid shows a schedule
    // the API rejects, a strict one refuses a placement the API allows.
    const kinds = ["ALL_WEEKS", "ODD_WEEKS", "EVEN_WEEKS"] as const;
    const expected: Record<string, boolean> = {
      "ALL_WEEKS|ALL_WEEKS": true,
      "ALL_WEEKS|ODD_WEEKS": true,
      "ALL_WEEKS|EVEN_WEEKS": true,
      "ODD_WEEKS|ALL_WEEKS": true,
      "ODD_WEEKS|ODD_WEEKS": true,
      "ODD_WEEKS|EVEN_WEEKS": false,
      "EVEN_WEEKS|ALL_WEEKS": true,
      "EVEN_WEEKS|ODD_WEEKS": false,
      "EVEN_WEEKS|EVEN_WEEKS": true,
    };

    for (const a of kinds) {
      for (const b of kinds) {
        expect(weeksCanOverlap(at({ recurrence: a }), at({ recurrence: b }))).toBe(
          expected[`${a}|${b}`],
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — a class that eats at another time in another part of the läsår
// ---------------------------------------------------------------------------

describe("validatePlacement lunch sittings that hold weeks", () => {
  const spans = new Map([["gA", { min: 4, max: 4 }]]);

  /** gA eats 11:00–11:30 on Mondays of the autumn and 11:30–12:00 on Mondays of the spring. */
  const split = (): LunchOf =>
    new Map<string, readonly Meal[]>([
      [
        "gA:1",
        [
          { startMinutes: 11 * 60, endMinutes: 11 * 60 + 30, startDate: null, endDate: "2026-12-20" },
          { startMinutes: 11 * 60 + 30, endMinutes: 12 * 60, startDate: "2027-01-11", endDate: null },
        ],
      ],
    ]);
  const autumn = { startDate: "2026-08-17", endDate: "2026-12-18" };
  const spring = { startDate: "2027-01-11", endDate: "2027-06-11" };

  const check = (start: number, end: number, window: Partial<Placement>, lunchOf: LunchOf | undefined = split()) =>
    validatePlacement(
      makePlacement({ studentGroupId: "gA", startMinutes: start, endMinutes: end, ...window }),
      [],
      [],
      undefined,
      undefined,
      spans,
      [],
      lunchOf,
    );

  it("holds a lesson of the autumn to the autumn's meal and lets it stand on the spring's", () => {
    expect(check(11 * 60, 11 * 60 + 30, autumn)).toEqual([{ kind: "LUNCH" }]);
    expect(check(11 * 60 + 30, 12 * 60, autumn)).toEqual([]);
  });

  it("holds a lesson of the spring to the spring's meal and lets it stand on the autumn's", () => {
    expect(check(11 * 60, 11 * 60 + 30, spring)).toEqual([]);
    expect(check(11 * 60 + 30, 12 * 60, spring)).toEqual([{ kind: "LUNCH" }]);
  });

  it("holds a lesson of every week to both: the stricter reading", () => {
    expect(check(11 * 60, 11 * 60 + 30, {})).toEqual([{ kind: "LUNCH" }]);
    expect(check(11 * 60 + 30, 12 * 60, { startDate: null, endDate: null })).toEqual([{ kind: "LUNCH" }]);
    expect(check(12 * 60, 13 * 60, {})).toEqual([]);
  });

  it("still takes one meal as an object, as every caller before the dates did", () => {
    const one: LunchOf = new Map([["gA:1", { startMinutes: 11 * 60, endMinutes: 11 * 60 + 30 }]]);
    expect(check(11 * 60, 11 * 60 + 30, autumn, one)).toEqual([{ kind: "LUNCH" }]);
    expect(check(11 * 60, 11 * 60 + 30, spring, one)).toEqual([{ kind: "LUNCH" }]);
  });
});

describe("validatePlacement and the weeks of a lov (lib/closed-weeks.ts)", () => {
  // Jullov 22 December to 9 January: the weeks of 28 December and 4 January have no school day.
  const closedWeeks = { from: "2026-08-17", to: "2027-06-11", mondays: new Set(["2026-12-28", "2027-01-04"]) };
  const autumn = () => makePlacement({ id: "music", teacherId: "t1", roomId: "r1", endDate: "2027-01-10" });
  const spring = () => makePlacement({ id: "slojd", teacherId: "t1", roomId: "r1", startDate: "2027-01-04" });

  it("lets two lessons that meet only in the lov share a slot, a teacher and a room", () => {
    // Without the weeks they clash: the dates overlap from the 4th to the 10th.
    expect(validatePlacement(autumn(), [spring()], []).map((hit) => hit.kind).sort()).toEqual(["ROOM", "TEACHER"]);
    expect(validatePlacement(autumn(), [spring()], [], undefined, undefined, undefined, undefined, undefined, undefined, closedWeeks)).toEqual([]);
  });

  it("still holds two lessons that meet in a week with school to the clash", () => {
    const later = makePlacement({ id: "slojd", teacherId: "t1", roomId: "r1", startDate: "2027-01-04", endDate: null });
    const reaches = makePlacement({ id: "music", teacherId: "t1", roomId: "r1", endDate: "2027-01-17" });
    expect(
      validatePlacement(reaches, [later], [], undefined, undefined, undefined, undefined, undefined, undefined, closedWeeks).map((hit) => hit.kind).sort(),
    ).toEqual(["ROOM", "TEACHER"]);
  });

  it("holds two lessons of a Saturday to the clash: a week is closed Monday to Friday, and the weekend is written", () => {
    const hostlov = { from: "2026-08-17", to: "2027-06-11", mondays: new Set(["2026-10-26"]) };
    const pair = (dayOfWeek: number) => [
      makePlacement({ id: "a", dayOfWeek, teacherId: "t1", roomId: "r1", endDate: "2026-11-01" }),
      makePlacement({ id: "b", dayOfWeek, teacherId: "t1", roomId: "r1", startDate: "2026-10-26" }),
    ];
    const kinds = (dayOfWeek: number) => {
      const [candidate, other] = pair(dayOfWeek);
      return validatePlacement(candidate!, [other!], [], undefined, undefined, undefined, undefined, undefined, undefined, hostlov)
        .map((hit) => hit.kind)
        .sort();
    };
    expect(kinds(3)).toEqual([]);
    expect(kinds(6)).toEqual(["ROOM", "TEACHER"]);
    expect(kinds(7)).toEqual(["ROOM", "TEACHER"]);
  });

  it("paints nothing for such a pair, through the clash map the board draws", () => {
    const lesson = (id: string, group: string, extra: Partial<MasterLesson>) =>
      ({
        id,
        academicYearId: "y",
        dayOfWeek: 1,
        startTime: "09:00:00",
        endTime: "10:00:00",
        teacherId: "t1",
        coTeacherId: null,
        roomId: "r1",
        studentGroupId: group,
        extraGroupIds: [],
        studentIds: [],
        recurrence: "ALL_WEEKS",
        startDate: null,
        endDate: null,
        isLocked: false,
        isParked: false,
        ...extra,
      }) as unknown as MasterLesson;
    const lessons = [lesson("a", "g-a", { endDate: "2027-01-10" }), lesson("b", "g-b", { startDate: "2027-01-04" })];
    expect([...detectConflicts(lessons, []).keys()].sort()).toEqual(["a", "b"]);
    expect(detectConflicts(lessons, [], undefined, undefined, undefined, undefined, undefined, undefined, undefined, closedWeeks).size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// validatePlacement — växlingstiden (F1): the minutes between two lessons
// ---------------------------------------------------------------------------

describe("validatePlacement changeover (växlingstid)", () => {
  const frame = (min: number, max: number, changeoverMinutes: number, dayOfWeek: number | null = null) => ({
    id: `f-${min}-${max}-${changeoverMinutes}`,
    minGradeLevel: min,
    maxGradeLevel: max,
    dayOfWeek,
    startTime: "08:00:00",
    endTime: "17:00:00",
    changeoverMinutes,
  });
  const spans = new Map([
    ["g7", { min: 7, max: 7 }],
    ["h7", { min: 7, max: 7 }],
    ["g2", { min: 2, max: 2 }],
  ]);
  const TEN = [frame(7, 9, 10)];
  /** 09:00–10:00, and the other lesson `gap` minutes after it. */
  const first = (overrides: Partial<Placement> = {}) => makePlacement({ id: "a", studentGroupId: "g7", ...overrides });
  const after = (gap: number, overrides: Partial<Placement> = {}) =>
    makePlacement({ id: "b", studentGroupId: "h7", startMinutes: 10 * 60 + gap, endMinutes: 11 * 60 + gap, ...overrides });
  const ask = (
    candidate: Placement,
    others: Placement[],
    frames = TEN,
    relation?: ReturnType<typeof buildGroupConflictMap>,
  ) => validatePlacement(candidate, others, [], undefined, relation, spans, frames);

  it.each([
    ["TEACHER", { teacherId: "t1" }],
    ["GROUP", { studentGroupId: "g7" }],
  ] as const)("refuses two lessons that touch and share the %s, whichever of the two is asked", (resource, shared) => {
    const a = first(shared);
    const b = after(0, shared);
    expect(ask(a, [b])).toEqual([{ kind: "CHANGEOVER", otherLessonId: "b", resource, minutes: 10 }]);
    expect(ask(b, [a])).toEqual([{ kind: "CHANGEOVER", otherLessonId: "a", resource, minutes: 10 }]);
  });

  it("holds the whole corridor: nine minutes apart is too close, ten is not", () => {
    expect(ask(first({ teacherId: "t1" }), [after(9, { teacherId: "t1" })])).toHaveLength(1);
    expect(ask(first({ teacherId: "t1" }), [after(10, { teacherId: "t1" })])).toEqual([]);
    expect(ask(first({ teacherId: "t1" }), [after(5, { teacherId: "t1" })], [frame(7, 9, 5)])).toEqual([]);
  });

  it("rounds the minutes up to whole slots of five, as the engine does", () => {
    expect(ask(first({ teacherId: "t1" }), [after(9, { teacherId: "t1" })], [frame(7, 9, 7)])).toEqual([
      { kind: "CHANGEOVER", otherLessonId: "b", resource: "TEACHER", minutes: 10 },
    ]);
  });

  it("takes the widest of the frames that touch the group's years, on any weekday", () => {
    const frames = [frame(7, 9, 5), frame(4, 7, 15, 5), frame(1, 3, 30)];
    expect(ask(first({ teacherId: "t1" }), [after(14, { teacherId: "t1" })], frames)).toEqual([
      { kind: "CHANGEOVER", otherLessonId: "b", resource: "TEACHER", minutes: 15 },
    ]);
  });

  it("holds the earlier lesson's own corridor: a stage with none is unaffected, and so is a group with no known years", () => {
    const early = first({ teacherId: "t1", studentGroupId: "g2" });
    const late = after(0, { teacherId: "t1", studentGroupId: "g7" });
    // åk 2 has no corridor: the år 7 lesson may start as it ends, and the corridor of åk 7 is after åk 7's lessons only.
    expect(ask(late, [early])).toEqual([]);
    expect(ask(early, [late])).toEqual([]);
    expect(ask(first({ teacherId: "t1", studentGroupId: "unknown" }), [after(0, { teacherId: "t1" })])).toEqual([]);
  });

  it("says the earlier lesson's minutes where the two stages write different ones, whichever is asked (g681)", () => {
    const frames = [frame(7, 9, 10), frame(1, 3, 5)];
    const early = first({ teacherId: "t1", studentGroupId: "g2" });
    const late = after(0, { teacherId: "t1", studentGroupId: "g7" });
    expect(ask(late, [early], frames)).toEqual([{ kind: "CHANGEOVER", otherLessonId: "a", resource: "TEACHER", minutes: 5 }]);
    expect(ask(early, [late], frames)).toEqual([{ kind: "CHANGEOVER", otherLessonId: "b", resource: "TEACHER", minutes: 5 }]);
  });

  it("is silent with no frames, with frames that write none and with no years to read them by", () => {
    const a = first({ teacherId: "t1" });
    const b = after(0, { teacherId: "t1" });
    expect(validatePlacement(a, [b], [], undefined, undefined, spans)).toEqual([]);
    expect(ask(a, [b], [])).toEqual([]);
    expect(ask(a, [b], [frame(7, 9, 0)])).toEqual([]);
    expect(validatePlacement(a, [b], [], undefined, undefined, undefined, TEN)).toEqual([]);
  });

  it("leaves a clash by the clock the clash it was, with no changeover beside it", () => {
    const shared = { teacherId: "t1", roomId: "r1", studentGroupId: "g7" };
    expect(ask(first(shared), [after(-1, shared)])).toEqual([
      { kind: "TEACHER", otherLessonId: "b" },
      { kind: "ROOM", otherLessonId: "b" },
      { kind: "GROUP", otherLessonId: "b" },
    ]);
  });

  it("adds the corridor to the pupils' ombyte and dusch, and does not take the wider of the two", () => {
    const shower = first({ minutesAfter: 20 });
    const classmate = (gap: number) => after(gap, { studentGroupId: "g7" });
    // Within the buffer: the buffer's own refusal and nothing more.
    expect(ask(shower, [classmate(19)])).toEqual([{ kind: "GROUP", otherLessonId: "b", pupilBufferOnly: true, pupilMinutes: 20 }]);
    // Past the buffer and inside the corridor after it (20 + 10).
    expect(ask(shower, [classmate(29)])).toEqual([{ kind: "CHANGEOVER", otherLessonId: "b", resource: "GROUP", minutes: 10 }]);
    expect(ask(shower, [classmate(30)])).toEqual([]);
    // The ombyte before the later lesson counts the same way.
    expect(ask(first(), [classmate(29)].map((later) => ({ ...later, minutesBefore: 20 })))).toHaveLength(1);
    expect(ask(first(), [classmate(30)].map((later) => ({ ...later, minutesBefore: 20 })))).toEqual([]);
  });

  it("keeps the corridor off the teacher and the room by the lesson alone, as it keeps the buffer off them", () => {
    const sports = first({ teacherId: "t1", minutesAfter: 20 });
    expect(ask(sports, [after(10, { teacherId: "t1" })])).toEqual([]);
    // The pupils' buffers clash and the teacher still has no corridor: both are said.
    expect(ask(sports, [after(5, { teacherId: "t1", studentGroupId: "g7" })])).toEqual([
      { kind: "GROUP", otherLessonId: "b", pupilBufferOnly: true, pupilMinutes: 20 },
      { kind: "CHANGEOVER", otherLessonId: "b", resource: "TEACHER", minutes: 10 },
    ]);
  });

  it("is for pupils the detector already holds to be shared: a teaching group of the class's pupils", () => {
    const relation = buildGroupConflictMap(new Map([["s1", "g7"]]), [{ studentId: "s1", studentGroupId: "h7" }]);
    expect(ask(first(), [after(0)], TEN, relation)).toEqual([{ kind: "CHANGEOVER", otherLessonId: "b", resource: "GROUP", minutes: 10 }]);
    expect(ask(first(), [after(0)])).toEqual([]);
  });

  it("is no clash for lessons whose weeks cannot meet, nor on another day", () => {
    const a = first({ teacherId: "t1", recurrence: "ODD_WEEKS" });
    expect(ask(a, [after(0, { teacherId: "t1", recurrence: "EVEN_WEEKS" })])).toEqual([]);
    expect(ask(a, [after(0, { teacherId: "t1", dayOfWeek: 2 })])).toEqual([]);
  });

  it("asks no corridor of a room, shared or not: the engine pads no room (g681: two lessons back to back in one room are OPTIMAL as pins)", () => {
    const shared = Object.assign(buildGroupConflictMap(new Map(), []), {
      shared: (candidate: Placement) => (candidate.roomId === "hall" ? new Set<Placement>() : undefined),
    });
    expect(ask(first({ roomId: "hall" }), [after(0, { roomId: "hall" })], TEN, shared)).toEqual([]);
    expect(ask(first({ roomId: "r1" }), [after(0, { roomId: "r1" })], TEN, shared)).toEqual([]);
    expect(ask(first({ roomId: "r1" }), [after(0, { roomId: "r1" })])).toEqual([]);
  });

  // The day's edge, as the judge holds it (resource DAY): no ombyte before 08:00, no dusch and marginal after 18:00 (g681 F8).
  it("refuses a margin that crosses the day's edge, naming no other lesson", () => {
    const LONG = [{ ...frame(7, 9, 10), endTime: "18:00:00" }];
    const late = first({ startMinutes: 17 * 60, endMinutes: 18 * 60 });
    expect(ask(late, [], LONG)).toEqual([{ kind: "CHANGEOVER", resource: "DAY", minutes: 10 }]);
    expect(ask(first({ startMinutes: 16 * 60 + 50, endMinutes: 17 * 60 + 50 }), [], LONG)).toEqual([]);
    expect(ask(first({ startMinutes: 8 * 60, endMinutes: 9 * 60, minutesBefore: 7 }), [], [])).toEqual([{ kind: "CHANGEOVER", resource: "DAY", minutes: 10 }]);
    expect(ask(first({ startMinutes: 8 * 60 + 10, endMinutes: 9 * 60, minutesBefore: 7 }), [], [])).toEqual([]);
    expect(ask(first({ startMinutes: 17 * 60, endMinutes: 17 * 60 + 45, minutesAfter: 12 }), [], LONG)).toEqual([{ kind: "CHANGEOVER", resource: "DAY", minutes: 25 }]);
  });

  it("says it after the clashes and the weekly rules, and before the frame", () => {
    const frames = [{ ...frame(7, 9, 10), endTime: "09:30:00" }];
    const hits = validatePlacement(
      first({ teacherId: "t1" }),
      [after(0, { teacherId: "t1" })],
      [makeConstraint({ userId: "t1" })],
      undefined,
      undefined,
      spans,
      frames,
    );
    expect(hits.map((hit) => hit.kind)).toEqual(["AVAILABILITY", "CHANGEOVER", "FRAME"]);
  });

  it("marks both lessons of a pair on the grid", () => {
    const lessons = [
      makeLesson({ id: "a", teacherId: "t1", studentGroupId: "g7", startTime: "09:00", endTime: "10:00" }),
      makeLesson({ id: "b", teacherId: "t1", studentGroupId: "h7", startTime: "10:00", endTime: "11:00" }),
    ];
    const map = detectConflicts(lessons, [], undefined, undefined, spans, TEN);
    expect([...map.keys()].sort()).toEqual(["a", "b"]);
    expect(conflictKinds(map.get("a")!)).toEqual(["CHANGEOVER"]);
  });
});

describe("the slot finder and the teacher's växlingstid", () => {
  it("asks the judge again with the teacher it is about to offer", () => {
    const asked: Array<string | undefined> = [];
    const found = findOpenSlots({
      studentGroupIds: ["g7"],
      durationMinutes: 60,
      primaryTeacherIds: ["t1"],
      fallbackTeacherIds: ["t2"],
      placements: [],
      constraints: [],
      days: [1],
      dayStartMinutes: 8 * 60,
      dayEndMinutes: 9 * 60,
      allows: (slot) => {
        asked.push(slot.teacherId);
        return slot.teacherId !== "t1";
      },
    });
    expect(found).toEqual([{ dayOfWeek: 1, startMinutes: 8 * 60, endMinutes: 9 * 60, teacherId: "t2", isFallback: true }]);
    expect(asked).toEqual([undefined, "t1", "t2"]);
  });
});
