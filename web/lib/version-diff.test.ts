import { describe, expect, it } from "vitest";
import { classOf, countsOf, diffLessons, KIND_ORDER, type DiffEntry, type DiffLesson } from "./version-diff";

/*
 * JÄMFÖRELSEN AV TVÅ SCHEMAN (E9): a lesson that moved is one line that says it moved, a lesson that stands where it stood and has another teacher or room is
 * one that changed, and the rest is added or removed. Snapshots have no lesson ids, so "the same lesson" is what it is: subject, class, teacher, weeks, who else.
 */
const lesson = (over: Partial<DiffLesson> = {}): DiffLesson => ({ subjectId: "ma", studentGroupId: "7a", teacherId: "anna", roomId: "r1", dayOfWeek: 1, startTime: "08:00", endTime: "09:00", ...over });
const kinds = (entries: DiffEntry[]) => entries.map((entry) => entry.kind);

describe("what two schedules do not share", () => {
  it("says nothing of lessons that stand the same on both sides, however the clock and the dates are spelled", () => {
    const grid = [lesson({ startTime: "08:00:00", endTime: "09:00:00", startDate: "2026-09-07" }), lesson({ dayOfWeek: 2 })];
    const version = [lesson({ dayOfWeek: 2 }), lesson({ startDate: "2026-09-07T00:00:00.000Z" })];
    expect(diffLessons(version, grid)).toEqual([]);
  });

  it("shows a lesson that moved as ONE entry that says it moved, and not as one removed and one added", () => {
    const entries = diffLessons([lesson()], [lesson({ dayOfWeek: 3, startTime: "10:00", endTime: "11:00" })]);
    expect(entries).toEqual([{ kind: "moved", from: lesson(), to: lesson({ dayOfWeek: 3, startTime: "10:00", endTime: "11:00" }), room: false }]);
  });

  it("says that the room is another when a lesson that moved changed room as well", () => {
    const [entry] = diffLessons([lesson()], [lesson({ dayOfWeek: 2, roomId: "r2" })]);
    expect(entry).toMatchObject({ kind: "moved", room: true });
  });

  it("reads a lesson put on the tray, and one put back from it, as moved", () => {
    expect(kinds(diffLessons([lesson()], [lesson({ isParked: true })]))).toEqual(["moved"]);
    expect(kinds(diffLessons([lesson({ isParked: true, dayOfWeek: 4 })], [lesson()]))).toEqual(["moved"]);
    // Two parked lessons that remember other hours hold the same timetable.
    expect(diffLessons([lesson({ isParked: true, dayOfWeek: 4 })], [lesson({ isParked: true, dayOfWeek: 5 })])).toEqual([]);
  });

  it("says a lesson that stands where it stood and has another room is changed, with what", () => {
    expect(diffLessons([lesson()], [lesson({ roomId: "r2" })])).toEqual([{ kind: "changed", from: lesson(), to: lesson({ roomId: "r2" }), aspects: ["room"] }]);
  });

  it.each([
    ["teacher", { teacherId: "bo" }],
    ["coTeacher", { coTeacherId: "eva" }],
    ["weeks", { recurrence: "ODD_WEEKS" as const }],
    ["weeks", { startDate: "2026-10-05" }],
    ["groups", { extraGroupIds: ["8a"] }],
    ["pupils", { studentIds: ["p1"] }],
    ["locked", { isLocked: true }],
    ["exempt", { exemptFrom: ["FRAME"] }],
    ["owner", { isGenerated: true }],
    ["placement", { fromPlacement: true }],
  ])("says %s when it is what changed in a lesson that stands where it stood", (aspect, change) => {
    const [entry] = diffLessons([lesson()], [lesson(change)]);
    expect(entry).toMatchObject({ kind: "changed", aspects: [aspect] });
  });

  it("does not call two lessons the same when a restore would lock or unlock one of them, and calls two locked ones the same", () => {
    expect(diffLessons([lesson({ isLocked: true })], [lesson({ isLocked: false })])).toHaveLength(1);
    expect(diffLessons([lesson({ isLocked: true, exemptFrom: ["FRAME", "LUNCH"] })], [lesson({ isLocked: true, exemptFrom: ["LUNCH", "FRAME"] })])).toEqual([]);
    // A snapshot from before the lock was written has no key: not locked.
    expect(diffLessons([lesson()], [lesson({ isLocked: false })])).toEqual([]);
  });

  // g518 L-9: a restore writes who laid a lesson and whether a förläggning wrote it, so two lessons that differ only in those are not the same lesson.
  it("does not call two lessons the same when they differ in who laid them or in a förläggning, and calls two alike ones the same", () => {
    expect(diffLessons([lesson({ isGenerated: true })], [lesson({ isGenerated: false })])).toHaveLength(1);
    expect(diffLessons([lesson({ fromPlacement: true })], [lesson({ fromPlacement: false })])).toHaveLength(1);
    expect(diffLessons([lesson({ isGenerated: true, fromPlacement: true })], [lesson({ isGenerated: true, fromPlacement: true })])).toEqual([]);
    // A snapshot from before the fields has no key: by hand, and not from a förläggning, as a restore reads it.
    expect(diffLessons([lesson()], [lesson({ isGenerated: false, fromPlacement: false })])).toEqual([]);
  });

  it("says each thing that changed, in a fixed order", () => {
    const [entry] = diffLessons([lesson()], [lesson({ teacherId: "bo", roomId: "r9", studentIds: ["p1"] })]);
    expect(entry).toMatchObject({ kind: "changed", aspects: ["teacher", "room", "pupils"] });
  });

  it("calls a lesson only on one side added or removed", () => {
    const added = diffLessons([], [lesson()]);
    const removed = diffLessons([lesson()], []);
    expect(added).toEqual([{ kind: "added", to: lesson() }]);
    expect(removed).toEqual([{ kind: "removed", from: lesson() }]);
    // Another subject or class is another lesson, however it stands.
    expect(kinds(diffLessons([lesson()], [lesson({ subjectId: "sv", dayOfWeek: 2 })]))).toEqual(["removed", "added"]);
    expect(kinds(diffLessons([lesson()], [lesson({ studentGroupId: "7b", dayOfWeek: 2 })]))).toEqual(["removed", "added"]);
  });

  it("counts lessons that are alike: three of them against two is one removed", () => {
    const three = [lesson(), lesson(), lesson()];
    expect(kinds(diffLessons(three, [lesson(), lesson()]))).toEqual(["removed"]);
    expect(kinds(diffLessons([lesson(), lesson()], three))).toEqual(["added"]);
  });

  it("pairs lessons that are alike in order, so that two lessons that both moved are two entries and none is left over", () => {
    const from = [lesson({ dayOfWeek: 1 }), lesson({ dayOfWeek: 2 })];
    const to = [lesson({ dayOfWeek: 3 }), lesson({ dayOfWeek: 4 })];
    const entries = diffLessons(from, to);
    expect(kinds(entries)).toEqual(["moved", "moved"]);
    expect(entries.map((entry) => (entry.kind === "moved" ? [entry.from.dayOfWeek, entry.to.dayOfWeek] : null))).toEqual([[1, 3], [2, 4]]);
  });

  it("gives the same entries whatever order the lessons come in", () => {
    const from = [lesson({ dayOfWeek: 2 }), lesson({ dayOfWeek: 1 }), lesson({ subjectId: "sv" })];
    const to = [lesson({ dayOfWeek: 4 }), lesson({ dayOfWeek: 3 }), lesson({ subjectId: "sv", roomId: "r2" })];
    expect(diffLessons([...from].reverse(), [...to].reverse())).toEqual(diffLessons(from, to));
  });

  it("uses a lesson once: a lesson cannot both move and be changed", () => {
    // Anna's Monday lesson moves to Tuesday; Bo's lesson takes its old place, with the same subject and class.
    const entries = diffLessons([lesson({ dayOfWeek: 1 })], [lesson({ dayOfWeek: 2 }), lesson({ dayOfWeek: 1, teacherId: "bo" })]);
    expect(kinds(entries).sort()).toEqual(["added", "moved"]);
  });

  it("does not call a lesson that moved AND has another teacher one that changed where it stands: it is one removed and one added, so that the move is not hidden", () => {
    // Same class and subject, but another day and another teacher: nothing says it is the same lesson, and "teacher: Anna to Bo" under Tuesday would say nothing of Monday.
    const entries = diffLessons([lesson({ dayOfWeek: 1 })], [lesson({ dayOfWeek: 2, teacherId: "bo" })]);
    expect(kinds(entries)).toEqual(["removed", "added"]);
  });

  it("counts the entries of each kind, and says the class an entry is about on whichever side it stands", () => {
    const entries = diffLessons([lesson(), lesson({ studentGroupId: "8b", subjectId: "sv" })], [lesson({ dayOfWeek: 2 }), lesson({ studentGroupId: "9c", subjectId: "no" })]);
    expect(countsOf(entries)).toEqual({ moved: 1, split: 0, merged: 0, changed: 0, added: 1, removed: 1 });
    expect(entries.map(classOf).sort()).toEqual(["7a", "8b", "9c"]);
  });
});

describe("pairing as many lessons as can be paired", () => {
  it("does not take a lesson's partner from another that has no other: the Monday lesson that got a new teacher stays Monday, and the Tuesday one moved", () => {
    // Monday and Tuesday of one lesson; then Monday with Bo, and Wednesday with Anna. Pairing the Monday lesson with the Wednesday one first said "Monday to
    // Wednesday", left "Tuesday removed" and "Monday with Bo added": a move that did not happen, and a line too many.
    const entries = diffLessons([lesson({ dayOfWeek: 1 }), lesson({ dayOfWeek: 2 })], [lesson({ dayOfWeek: 1, teacherId: "bo" }), lesson({ dayOfWeek: 3 })]);
    expect(entries).toEqual([
      { kind: "moved", from: lesson({ dayOfWeek: 2 }), to: lesson({ dayOfWeek: 3 }), room: false },
      { kind: "changed", from: lesson({ dayOfWeek: 1 }), to: lesson({ dayOfWeek: 1, teacherId: "bo" }), aspects: ["teacher"] },
    ]);
  });

  it("prefers the same lesson in the same place (another room) to the same lesson at another place", () => {
    // Tuesday in R1 is on both sides in some form: with another room on Tuesday, and again on Monday. The lesson that stays is the one that changed room.
    const entries = diffLessons([lesson({ dayOfWeek: 2 })], [lesson({ dayOfWeek: 1 }), lesson({ dayOfWeek: 2, roomId: "r2" })]);
    expect(entries.map((entry) => entry.kind)).toEqual(["changed", "added"]);
    expect(entries[0]).toMatchObject({ aspects: ["room"] });
  });

  it("gives as few entries as any pairing of the lessons could: checked against every pairing on small random schedules", () => {
    let state = 20261128;
    const random = (n: number) => ((state = (state * 1103515245 + 12345) & 0x7fffffff) % n);
    const some = (): DiffLesson =>
      lesson({ subjectId: ["ma", "sv"][random(2)]!, teacherId: ["anna", "bo", null][random(3)] ?? null, roomId: ["r1", "r2"][random(2)]!, dayOfWeek: 1 + random(3), startTime: ["08:00", "09:00"][random(2)]! });
    const what = (l: DiffLesson) => `${l.subjectId}|${l.teacherId}`;
    const place = (l: DiffLesson) => `${l.dayOfWeek}|${l.startTime}`;
    const whole = (l: DiffLesson) => `${what(l)}|${l.roomId}|${place(l)}`;
    const rest = (side: DiffLesson[], other: DiffLesson[]) => {
      const left = new Map<string, number>();
      for (const l of other) left.set(whole(l), (left.get(whole(l)) ?? 0) + 1);
      return side.filter((l) => {
        const n = left.get(whole(l)) ?? 0;
        if (n > 0) left.set(whole(l), n - 1);
        return n === 0;
      });
    };
    // The most pairs any choice of partners gives, where two lessons may be partners when they are the same lesson, or of one subject in one place.
    const mostPairs = (from: DiffLesson[], to: DiffLesson[], at = 0, used = new Set<number>()): number => {
      if (at === from.length) return 0;
      let best = mostPairs(from, to, at + 1, used);
      to.forEach((other, index) => {
        if (used.has(index) || !(what(from[at]!) === what(other) || (from[at]!.subjectId === other.subjectId && place(from[at]!) === place(other)))) return;
        used.add(index);
        best = Math.max(best, 1 + mostPairs(from, to, at + 1, used));
        used.delete(index);
      });
      return best;
    };
    for (let round = 0; round < 400; round++) {
      const a = Array.from({ length: 1 + random(5) }, some);
      const b = Array.from({ length: 1 + random(5) }, some);
      const onlyA = rest(a, b);
      const onlyB = rest(b, a);
      expect(diffLessons(a, b).length, JSON.stringify({ a, b })).toBe(onlyA.length + onlyB.length - mostPairs(onlyA, onlyB));
    }
  });
});

describe("a cut is a cut, and not a lesson shortened and another added (E6-2b del 3: the band a version carries)", () => {
  /** The lesson whole, and the two halves it was cut into at 2026-10-05: the first keeps the lesson's place, the second is cut from it. */
  const whole = (over: Partial<DiffLesson> = {}) => lesson(over);
  const first = (over: Partial<DiffLesson> = {}) => lesson({ id: "a", endDate: "2026-10-04", ...over });
  const second = (over: Partial<DiffLesson> = {}) => lesson({ id: "b", splitOfId: "a", startDate: "2026-10-05", ...over });
  const third = (over: Partial<DiffLesson> = {}) => lesson({ id: "c", splitOfId: "b", startDate: "2026-12-21", ...over });

  it("reads the halves one side has and the other has whole as ONE entry: the lesson cut in two, the first half first", () => {
    expect(diffLessons([whole()], [second(), first()])).toEqual([{ kind: "split", from: whole(), to: [first(), second()] }]);
    expect(kinds(diffLessons([whole()], [first(), second()]))).toEqual(["split"]);
  });

  it("reads the same the other way as the halves put together again", () => {
    expect(diffLessons([first(), second()], [whole()])).toEqual([{ kind: "merged", from: [first(), second()], to: whole() }]);
    expect(diffLessons([second(), first()], [whole()])).toEqual([{ kind: "merged", from: [first(), second()], to: whole() }]);
  });

  it("follows a lesson cut twice, and a half cut from a half, in the order of the weeks whatever order the lessons come in", () => {
    const middle = (over: Partial<DiffLesson> = {}) => second({ endDate: "2026-12-20", ...over });
    expect(diffLessons([whole()], [third(), first(), middle()])).toEqual([{ kind: "split", from: whole(), to: [first(), middle(), third()] }]);
    expect(diffLessons([third(), middle(), first()], [whole()])).toEqual([{ kind: "merged", from: [first(), middle(), third()], to: whole() }]);
    // Both halves cut from the lesson itself, which is what a cut with a period makes.
    expect(diffLessons([whole()], [first(), middle(), third({ splitOfId: "a" })])).toEqual([{ kind: "split", from: whole(), to: [first(), middle(), third({ splitOfId: "a" })] }]);
  });

  it("still folds a cut whose later half has another teacher, room or hour: the halves may differ, and the band says they are halves", () => {
    const entries = diffLessons([whole()], [first(), second({ teacherId: "berit", roomId: "r2", dayOfWeek: 2 })]);
    expect(kinds(entries)).toEqual(["split"]);
  });

  it("leaves a first half with another teacher as a change and a new lesson, whichever way that teacher's id sorts: the pairing offers the whole its halves by what they are, teacher first (granskning av #647)", () => {
    for (const teacherId of ["aaron", "berit"]) {
      expect(kinds(diffLessons([whole()], [first({ teacherId }), second()]))).toEqual(["changed", "added"]);
      expect(kinds(diffLessons([first({ teacherId }), second()], [whole()]))).toEqual(["changed", "removed"]);
    }
  });

  it("tells the halves in the order of their weeks when another teacher on one of them puts them in another order by what they are (granskning av #647)", () => {
    const middle = second({ endDate: "2026-12-20", teacherId: "zed" });
    expect(diffLessons([whole()], [third(), middle, first()])).toEqual([{ kind: "split", from: whole(), to: [first(), middle, third()] }]);
    expect(diffLessons([third(), middle, first()], [whole()])).toEqual([{ kind: "merged", from: [first(), middle, third()], to: whole() }]);
  });

  it("leaves the entries as they were for a version without the band (saved before it was carried), for a lesson that is also changed in another way, and for a lesson cut from one of another class", () => {
    // No ids: a lesson shortened and another added.
    expect(kinds(diffLessons([whole()], [lesson({ endDate: "2026-10-04" }), lesson({ startDate: "2026-10-05" })]))).toEqual(["changed", "added"]);
    // The first half has another teacher as well as other weeks: that is a change and a new lesson, not only a cut.
    expect(kinds(diffLessons([whole()], [first({ teacherId: "berit" }), second()]))).toEqual(["changed", "added"]);
    // A band to a lesson of another class is no half of it.
    expect(kinds(diffLessons([whole()], [first(), second({ studentGroupId: "7b" })]))).toEqual(["changed", "added"]);
    expect(kinds(diffLessons([whole()], [first(), second({ subjectId: "sv" })]))).toEqual(["changed", "added"]);
    // The halves are on both sides, as they are: nothing to say.
    expect(diffLessons([first(), second()], [first(), second()])).toEqual([]);
  });

  it("says nothing of a band across the two sides: an id that is the same on both is followed on one side only", () => {
    // The same ids on both sides, naming different lessons: no band is followed across the sides.
    const older = [lesson({ id: "a", dayOfWeek: 1 }), lesson({ id: "b", splitOfId: "a", dayOfWeek: 1, startDate: "2026-10-05" })];
    const newer = [lesson({ id: "a", dayOfWeek: 3, teacherId: "berit" })];
    expect(kinds(diffLessons(older, newer)).includes("split")).toBe(false);
  });

  it("counts and files the new kinds with the class of the lesson: the whole's class for a cut, in the order moved, split, merged, changed, added, removed", () => {
    const [cut] = diffLessons([whole({ studentGroupId: "7b" })], [first({ studentGroupId: "7b" }), second({ studentGroupId: "7b" })]);
    expect(classOf(cut!)).toBe("7b");
    const [joined] = diffLessons([first({ studentGroupId: "7b" }), second({ studentGroupId: "7b" })], [whole({ studentGroupId: "7b" })]);
    expect(classOf(joined!)).toBe("7b");
    expect(countsOf([cut!, joined!])).toEqual({ moved: 0, split: 1, merged: 1, changed: 0, added: 0, removed: 0 });
    expect(KIND_ORDER).toEqual(["moved", "split", "merged", "changed", "added", "removed"]);
  });
});


describe("a cut is found whichever lesson the pairing would have taken for the whole, and is a cut only when there is nothing else in the weeks to say (granskning av #647)", () => {
  const whole = (over: Partial<DiffLesson> = {}) => lesson(over);
  const first = (over: Partial<DiffLesson> = {}) => lesson({ id: "a", endDate: "2026-10-04", ...over });
  const second = (over: Partial<DiffLesson> = {}) => lesson({ id: "b", splitOfId: "a", startDate: "2026-10-05", ...over });

  it("folds a later half with another teacher whether that teacher's id sorts before the first half's or after it, and the same the other way", () => {
    // The pairing offers the whole its halves in the order of what they are, teacher first: a teacher id that sorts before the first half's puts the later half first.
    for (const teacherId of ["aaron", "0c1d4f7e-b3a2-4c55-9a0e-6d1c2f3b4a59", "anna0", "berit", "f00d0000-0000-4000-8000-000000000000", "zed"]) {
      expect(kinds(diffLessons([whole()], [first(), second({ teacherId })]))).toEqual(["split"]);
      expect(kinds(diffLessons([first(), second({ teacherId })], [whole()]))).toEqual(["merged"]);
    }
  });

  it("folds two cuts of two lessons of one class and subject in the same hour, each half to its own whole, whichever teacher ids they have", () => {
    for (const [one, other] of [["anna", "berit"], ["berit", "anna"]] as const) {
      const wholes = [whole({ teacherId: one }), whole({ teacherId: other, roomId: "r2" })];
      const halves = [
        first({ id: "a1", teacherId: one }),
        second({ id: "b1", splitOfId: "a1", teacherId: one, roomId: "r3" }),
        first({ id: "a2", teacherId: other, roomId: "r2" }),
        second({ id: "b2", splitOfId: "a2", teacherId: other, roomId: "r2" }),
      ];
      const entries = diffLessons(wholes, halves);
      expect(kinds(entries)).toEqual(["split", "split"]);
      for (const entry of entries) {
        if (entry.kind !== "split") continue;
        expect(entry.to.map((half) => half.teacherId)).toEqual([entry.from.teacherId, entry.from.teacherId]);
      }
    }
  });

  it("gives a whole to one cut only: two chains that both fit it are one cut and a lesson that is new", () => {
    const entries = diffLessons([whole()], [first({ id: "a1" }), second({ id: "b1", splitOfId: "a1" }), first({ id: "a2" }), second({ id: "b2", splitOfId: "a2" })]);
    expect(kinds(entries)).toEqual(["split", "added", "added"]);
    expect(entries.flatMap((entry) => (entry.kind === "split" ? [entry.from] : []))).toHaveLength(1);
  });

  it("is no cut when the whole stands at another place than the halves, in another class or in another subject: that is a lesson that moved or is not theirs, and the halves are new", () => {
    expect(kinds(diffLessons([whole({ dayOfWeek: 3 })], [first(), second()]))).toEqual(["removed", "added", "added"]);
    expect(kinds(diffLessons([whole({ studentGroupId: "7b" })], [first(), second()]))).toEqual(["removed", "added", "added"]);
    expect(kinds(diffLessons([whole({ subjectId: "sv" })], [first(), second()]))).toEqual(["removed", "added", "added"]);
    expect(kinds(diffLessons([first(), second()], [whole({ dayOfWeek: 3 })]))).toEqual(["removed", "removed", "added"]);
  });

  it("tells the halves in the order of their weeks when another teacher on one of them puts them in another order by what they are", () => {
    const entries = diffLessons([whole()], [lesson({ id: "c", splitOfId: "a", startDate: "2026-12-21" }), second({ endDate: "2026-12-20", teacherId: "zed" }), first()]);
    expect(entries).toEqual([
      {
        kind: "split",
        from: whole(),
        to: [first(), second({ endDate: "2026-12-20", teacherId: "zed" }), lesson({ id: "c", splitOfId: "a", startDate: "2026-12-21" })],
      },
    ]);
  });

  it("is no cut when a half runs another parity than the whole or than the other half: the weeks are changed as well, and the entries say it", () => {
    expect(kinds(diffLessons([whole()], [first(), second({ recurrence: "EVEN_WEEKS" })]))).toEqual(["changed", "added"]);
    expect(kinds(diffLessons([whole()], [first({ recurrence: "ODD_WEEKS" }), second()]))).toEqual(["changed", "added"]);
    expect(kinds(diffLessons([whole({ recurrence: "ODD_WEEKS" })], [first(), second()]))).toEqual(["changed", "added"]);
    expect(kinds(diffLessons([first(), second({ recurrence: "EVEN_WEEKS" })], [whole()]))).toEqual(["changed", "removed"]);
    // The same parity on all of them is a cut, whatever the parity is.
    expect(kinds(diffLessons([whole({ recurrence: "ODD_WEEKS" })], [first({ recurrence: "ODD_WEEKS" }), second({ recurrence: "ODD_WEEKS" })]))).toEqual(["split"]);
  });

  it("is no cut when the halves do not follow on day by day from the whole's first day to its last: a half that was taken away, a gap, weeks past the whole's end", () => {
    // The third half was taken away: the lesson ends where the second half does.
    expect(kinds(diffLessons([whole()], [first(), second({ endDate: "2026-12-20" })]))).toEqual(["changed", "added"]);
    // A gap of days between the halves.
    expect(kinds(diffLessons([whole()], [first(), second({ startDate: "2026-10-07" })]))).toEqual(["changed", "added"]);
    // The halves run past the whole's last day, and the whole begins before the first half.
    expect(kinds(diffLessons([whole({ endDate: "2026-12-20" })], [first(), second({ endDate: "2027-01-31" })]))).toEqual(["changed", "added"]);
    expect(kinds(diffLessons([whole({ startDate: "2026-08-17" })], [first(), second()]))).toEqual(["changed", "added"]);
    expect(kinds(diffLessons([first(), second({ endDate: "2026-12-20" })], [whole()]))).toEqual(["changed", "removed"]);
    // A cut of a lesson that has weeks of its own on both ends is one.
    expect(kinds(diffLessons([whole({ startDate: "2026-08-17", endDate: "2026-12-20" })], [first({ startDate: "2026-08-17" }), second({ endDate: "2026-12-20" })]))).toEqual(["split"]);
  });

  it("ends on a ring of bands and on a band that leads to itself, and says nothing of lessons it cannot read a cut from", () => {
    const ring = [lesson({ id: "a", splitOfId: "b", endDate: "2026-10-04" }), lesson({ id: "b", splitOfId: "a", startDate: "2026-10-05" })];
    expect(() => diffLessons([whole()], ring)).not.toThrow();
    expect(() => diffLessons(ring, [whole()])).not.toThrow();
    expect(diffLessons([whole()], [lesson({ id: "a", splitOfId: "a", endDate: "2026-10-04" }), second({ splitOfId: "x" })]).map((entry) => entry.kind)).toEqual(["changed", "added"]);
  });
});

describe("halves cut from one lesson that stands the same on both sides, and ids that name the same row on both sides (granskning av #647, andra omgången)", () => {
  const whole = (over: Partial<DiffLesson> = {}) => lesson(over);
  const first = (over: Partial<DiffLesson> = {}) => lesson({ id: "a", endDate: "2026-10-04", ...over });
  /** A cut in three at once (a period) has both later halves cut from the first. */
  const second = (over: Partial<DiffLesson> = {}) => lesson({ id: "b", splitOfId: "a", startDate: "2026-10-05", endDate: "2026-12-20", ...over });
  const third = (over: Partial<DiffLesson> = {}) => lesson({ id: "c", splitOfId: "a", startDate: "2026-12-21", ...over });
  const together = (over: Partial<DiffLesson> = {}) => lesson({ id: "b", splitOfId: "a", startDate: "2026-10-05", ...over });

  it("reads two later halves put together as one merge when the first half stands the same on both sides: both are cut from it, and neither from the other", () => {
    expect(diffLessons([first(), second(), third()], [first(), together()])).toEqual([{ kind: "merged", from: [second(), third()], to: together() }]);
    expect(diffLessons([third(), first(), second()], [together(), first()])).toEqual([{ kind: "merged", from: [second(), third()], to: together() }]);
  });

  it("reads the same two cut apart again as a cut, the other way", () => {
    expect(diffLessons([first(), together()], [first(), second(), third()])).toEqual([{ kind: "split", from: together(), to: [second(), third()] }]);
    expect(diffLessons([together(), first()], [third(), second(), first()])).toEqual([{ kind: "split", from: together(), to: [second(), third()] }]);
  });

  it("tells what the later of the two has of its own, and keeps the first half out of the entry", () => {
    const [entry] = diffLessons([first(), second(), third({ teacherId: "berit" })], [first(), together()]);
    expect(entry).toMatchObject({ kind: "merged", from: [second(), third({ teacherId: "berit" })] });
  });

  it("is no cut when the later halves do not follow on day by day, run another parity, or are cut from two different lessons", () => {
    expect(kinds(diffLessons([first(), second(), third({ startDate: "2026-12-23" })], [first(), together({ endDate: "2027-06-30" })]))).not.toContain("merged");
    expect(kinds(diffLessons([first(), second(), third({ recurrence: "EVEN_WEEKS" })], [first(), together()]))).not.toContain("merged");
    expect(kinds(diffLessons([first(), second(), third({ splitOfId: "z" })], [first(), together()]))).not.toContain("merged");
    // Another class or subject is no half, whatever the band says.
    expect(kinds(diffLessons([first(), second(), third({ studentGroupId: "7b" })], [first(), together()]))).not.toContain("merged");
  });

  it("follows a band on one side only, though both sides name the same rows by the same ids: a lesson cut earlier and cut again", () => {
    // `a` was the first half of an earlier cut at 2026-12-21 (z cut from it); the newer version cuts it again at 2026-10-05. z is the same on both sides and is left out; `a` is on both, a different lesson each time.
    const olderA = lesson({ id: "a", endDate: "2026-12-20" });
    const z = (over: Partial<DiffLesson> = {}) => lesson({ id: "z", splitOfId: "a", startDate: "2026-12-21", ...over });
    const older = [olderA, z()];
    const newer = [first(), second(), z()];
    expect(diffLessons(older, newer)).toEqual([{ kind: "split", from: olderA, to: [first(), second()] }]);
    expect(diffLessons(newer, older)).toEqual([{ kind: "merged", from: [first(), second()], to: olderA }]);
  });
});
