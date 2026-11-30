import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/lib/api";
import {
  asksAtOnce,
  clockOf,
  isAsked,
  isShift,
  lockedByMoveOf,
  lockPlan,
  lockUnits,
  MASS_EDIT_CAPS,
  MASS_EDIT_MAX_LOCK_UNITS,
  parkableOf,
  parkPlan,
  refusedOf,
  roomPlan,
  shiftPlan,
  teacherPlan,
  useMassEdit,
  wholeBlock,
  type MassEditAnswer,
  type MassEditLesson,
} from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...actual, api: { post: vi.fn() } };
});

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson => ({
  id,
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 2,
  startTime: "08:00:00",
  endTime: "09:00:00",
  isLocked: false,
  isParked: false,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

describe("shiftPlan: the patches of a shift, computed by the page", () => {
  it("moves each lesson by the same days and minutes, keeps its length, and says what the page saw of the fields it sets", () => {
    const { items, outside } = shiftPlan([lesson("a"), lesson("b", { dayOfWeek: 4, startTime: "10:30:00", endTime: "11:15:00" })], { days: 1, minutes: 15 });
    expect(outside).toEqual([]);
    expect(items).toEqual([
      { lessonId: "a", patch: { dayOfWeek: 3, startTime: "08:15", endTime: "09:15", expected: { dayOfWeek: 2, startTime: "08:00", endTime: "09:00" } } },
      { lessonId: "b", patch: { dayOfWeek: 5, startTime: "10:45", endTime: "11:30", expected: { dayOfWeek: 4, startTime: "10:30", endTime: "11:15" } } },
    ]);
  });

  it("sends only what changes: a shift of minutes leaves the day out, a shift of days leaves the clock out (a patch of fields that are the same would be a request of nothing)", () => {
    expect(shiftPlan([lesson("a")], { days: 0, minutes: -30 }).items[0]!.patch).toEqual({ startTime: "07:30", endTime: "08:30", expected: { startTime: "08:00", endTime: "09:00" } });
    expect(shiftPlan([lesson("a")], { days: -1, minutes: 0 }).items[0]!.patch).toEqual({ dayOfWeek: 1, expected: { dayOfWeek: 2 } });
  });

  it("leaves a lesson the shift takes out of the week or the day out of the request, and says which, in the order of the selection", () => {
    const monday = lesson("mon", { dayOfWeek: 1 });
    const friday = lesson("fri", { dayOfWeek: 5 });
    const early = lesson("early", { startTime: "00:10:00", endTime: "01:00:00" });
    const late = lesson("late", { startTime: "22:30:00", endTime: "23:50:00" });
    expect(shiftPlan([monday, friday], { days: -1, minutes: 0 }).outside.map((entry) => entry.id)).toEqual(["mon"]);
    expect(shiftPlan([monday, friday], { days: 1, minutes: 0 }).outside.map((entry) => entry.id)).toEqual(["fri"]);
    expect(shiftPlan([early, late], { days: 0, minutes: -15 }).outside.map((entry) => entry.id)).toEqual(["early"]);
    // 24:00 is no clock the gateway reads: the end of a lesson that would stand there is outside the day, at 24:00 itself and after it.
    expect(shiftPlan([late], { days: 0, minutes: 10 }).outside.map((entry) => entry.id)).toEqual(["late"]);
    expect(shiftPlan([late], { days: 0, minutes: 15 }).outside.map((entry) => entry.id)).toEqual(["late"]);
    expect(shiftPlan([late], { days: 0, minutes: 9 }).items).toHaveLength(1);
  });

  it("takes a lesson that is moved to start at 00:00 sharp, and one that ends at 23:59 (the two edges of the day that are inside) (g553)", () => {
    const early = lesson("early", { startTime: "00:15:00", endTime: "01:00:00" });
    const late = lesson("late", { startTime: "22:30:00", endTime: "23:44:00" });
    expect(shiftPlan([early], { days: 0, minutes: -15 }).items[0]!.patch).toMatchObject({ startTime: "00:00", endTime: "00:45" });
    expect(shiftPlan([late], { days: 0, minutes: 15 }).items[0]!.patch).toMatchObject({ startTime: "22:45", endTime: "23:59" });
  });

  it("agrees with an oracle of its own on every shift of a day and of the whole day's minutes, for a week of five and of seven days, lessons at the edges of the day included (g553)", () => {
    const lessons = [lesson("a", { dayOfWeek: 1, startTime: "00:00", endTime: "00:45" }), lesson("b", { dayOfWeek: 5, startTime: "23:15", endTime: "23:59" }), lesson("c", { dayOfWeek: 7, startTime: "08:05", endTime: "09:50" })];
    const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
    for (const lastDay of [5, 7]) {
      for (const days of [-1, 0, 1]) {
        for (let minutes = -1440; minutes <= 1440; minutes += 3) {
          const { items, outside } = shiftPlan(lessons, { days, minutes }, lastDay);
          const inside = lessons.filter((entry) => {
            const day = entry.dayOfWeek + days;
            return day >= 1 && day <= lastDay && minutesOf(entry.startTime) + minutes >= 0 && minutesOf(entry.endTime) + minutes <= 23 * 60 + 59;
          });
          expect(items.map((item) => item.lessonId)).toEqual(inside.map((entry) => entry.id));
          expect(outside.map((entry) => entry.id)).toEqual(lessons.filter((entry) => !inside.includes(entry)).map((entry) => entry.id));
        }
      }
    }
  });

  it("reaches the weekend only when the week does (lastDay)", () => {
    const friday = lesson("fri", { dayOfWeek: 5 });
    expect(shiftPlan([friday], { days: 1, minutes: 0 }, 5).items).toEqual([]);
    expect(shiftPlan([friday], { days: 1, minutes: 0 }, 7).items[0]!.patch.dayOfWeek).toBe(6);
  });

  it("is a request of no lesson when nothing is marked, and isShift says whether a shift moves anything", () => {
    expect(shiftPlan([], { days: 1, minutes: 0 })).toEqual({ items: [], outside: [] });
    expect(isShift({ days: 0, minutes: 0 })).toBe(false);
    expect(isShift({ days: 0, minutes: -5 })).toBe(true);
    expect(isShift({ days: 1, minutes: 0 })).toBe(true);
  });

  it("writes a clock with two digits", () => {
    expect(clockOf(7 * 60 + 5)).toBe("07:05");
    expect(clockOf(18 * 60)).toBe("18:00");
  });

  it("takes as many lessons of each kind as the gateway does (a lesson costs what its published lessons cost: 38 statements to move, 29 for a room, 33 for a teacher)", () => {
    expect(MASS_EDIT_CAPS).toEqual({ shift: 12, room: 16, teacher: 14, park: 14 });
  });
});

describe("what PARK sets aside, counted from the lessons of a question (a dry run answers parked: 0)", () => {
  const refused = (over: Partial<MassEditLesson>): MassEditLesson => ({ lessonId: "x", status: "REFUSED", code: "MASTER_LESSON_REFUSED", ...over });
  it("counts the lessons the judge refused for a clash, and neither a ring, nor a card, nor a lesson somebody changed or a förläggning's", () => {
    const lessons: MassEditLesson[] = [
      { lessonId: "went", status: "APPLIED" },
      refused({ lessonId: "clash" }),
      refused({ lessonId: "ring", ring: true }),
      refused({ lessonId: "card", card: true }),
      refused({ lessonId: "changed", code: "LESSON_CHANGED" }),
      refused({ lessonId: "placed", code: "LESSON_IS_PLACED" }),
      refused({ lessonId: "gone", status: "PARKED" }),
    ];
    expect(parkableOf(lessons)).toBe(1);
    expect(refusedOf({ lessons } as MassEditAnswer).map((entry) => entry.lessonId)).toEqual(["clash", "ring", "card", "changed", "placed"]);
  });
});

describe("the plans of Byt sal, Byt lärare, Parkera, Lås and Lås upp: what each marked lesson is changed to, and which stand as asked already", () => {
  it("gives a lesson the room, and leaves out one that is in it already (a patch of what is the same is a request of nothing), each expecting the room the page saw", () => {
    const plan = roomPlan([lesson("a", { roomId: "r1" }), lesson("b", { roomId: "r2" }), lesson("c", { roomId: null })], "r2");
    expect(plan.items).toEqual([
      { lessonId: "a", patch: { roomId: "r2", expected: { roomId: "r1" } } },
      { lessonId: "c", patch: { roomId: "r2", expected: { roomId: null } } },
    ]);
    expect(plan.same.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("takes the room off with null, and says what was there", () => {
    const plan = roomPlan([lesson("a", { roomId: "r1" }), lesson("b", { roomId: null })], null);
    expect(plan.items).toEqual([{ lessonId: "a", patch: { roomId: null, expected: { roomId: "r1" } } }]);
    expect(plan.same.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("gives a lesson the teacher, and leaves the co-teacher as it is, and one that has the teacher already is not sent", () => {
    const marked = [lesson("a", { teacherId: "anna" }), lesson("b", { teacherId: "bo", coTeacherId: "cy" })];
    const plan = teacherPlan(marked, "anna");
    expect(plan.items).toEqual([{ lessonId: "b", patch: { teacherId: "anna", expected: { teacherId: "bo" } } }]);
    expect(plan.items[0]!.patch).not.toHaveProperty("coTeacherId");
    expect(plan.same.map((entry) => entry.id)).toEqual(["a"]);
  });

  it("sets aside the lessons that stand on the board and not the ones on the tray, each expecting that it stood there", () => {
    const plan = parkPlan([lesson("a"), lesson("b", { isParked: true })]);
    expect(plan.items).toEqual([{ lessonId: "a", patch: { isParked: true, expected: { isParked: false } } }]);
    expect(plan.same.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("locks the lessons that are not locked and takes the lock off the ones that are, and sends none of the lessons whose lock is as asked (a lock a colleague set stays whoever's undo it is)", () => {
    const marked = [lesson("free"), lesson("locked", { isLocked: true })];
    expect(lockPlan(marked, true).items).toEqual([{ lessonId: "free", patch: { isLocked: true, propagate: false, expected: { isLocked: false } } }]);
    expect(lockPlan(marked, true).same.map((entry) => entry.id)).toEqual(["locked"]);
    expect(lockPlan(marked, false).items).toEqual([{ lessonId: "locked", patch: { isLocked: false, propagate: false, expected: { isLocked: true } } }]);
    expect(lockPlan(marked, false).same.map((entry) => entry.id)).toEqual(["free"]);
  });

  it("says which kinds are asked about first (a place, a room or a teacher can clash) and which go to a card's whole block (the locks)", () => {
    expect((["shift", "room", "teacher", "park", "lock", "unlock"] as const).filter(isAsked)).toEqual(["shift", "room", "teacher", "park"]);
    // Parkera has nothing to choose first, so it asks as the dialog opens.
    expect((["shift", "room", "teacher", "park", "lock", "unlock"] as const).filter(asksAtOnce)).toEqual(["park"]);
    expect((["shift", "room", "teacher", "park", "lock", "unlock"] as const).filter(wholeBlock)).toEqual(["lock", "unlock"]);
  });
});

describe("what a request that changes the lock alone costs, in the gateway's units", () => {
  it("counts a lesson as one, and an unlock of a lesson with an exemption on purpose as two (its undo says the exemption again and asks the judge)", () => {
    const marked = [lesson("a", { isLocked: true }), lesson("b", { isLocked: true, exemptFrom: ["FRAME"] }), lesson("c")];
    expect(lockUnits(marked, false)).toBe(3);
    // A lock that is on already is not sent, and costs nothing: locking takes no exemption away, so the lesson with one counts one.
    expect(lockUnits(marked, true)).toBe(1);
    expect(lockUnits([], true)).toBe(0);
  });

  it("holds the cap the gateway holds, as the bar counts before it opens the dialog: 22 plain lessons fit, and 11 with an exemption fit and 12 do not", () => {
    expect(MASS_EDIT_MAX_LOCK_UNITS).toBe(22);
    const plain = Array.from({ length: 22 }, (_, index) => lesson(`p${index}`, { isLocked: true }));
    expect(lockUnits(plain, false)).toBe(MASS_EDIT_MAX_LOCK_UNITS);
    const exempt = (count: number) => Array.from({ length: count }, (_, index) => lesson(`e${index}`, { isLocked: true, exemptFrom: ["FRAME"] }));
    expect(lockUnits(exempt(11), false)).toBe(22);
    expect(lockUnits(exempt(12), false)).toBe(24);
  });
});

describe("what an answer says of the lessons it went for", () => {
  it("names the lessons the gateway locked because it moved them, and no lesson that was locked already or that the request locked", () => {
    const lessons: MassEditLesson[] = [
      { lessonId: "moved", status: "APPLIED", lockedByMove: true },
      { lessonId: "was-locked", status: "APPLIED" },
      { lessonId: "refused", status: "REFUSED", code: "MASTER_LESSON_REFUSED" },
    ];
    expect(lockedByMoveOf({ lessons })).toEqual(["moved"]);
  });

});

describe("useMassEdit", () => {
  const answer = (over: Partial<MassEditAnswer>): MassEditAnswer => ({ dryRun: false, onClash: "CANCEL", versionId: "v1", going: 1, clashing: 0, parked: 0, told: 0, lessons: [], undo: [], ...over });
  const harness = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return { invalidate, ...renderHook(() => useMassEdit(), { wrapper }) };
  };
  beforeEach(() => vi.mocked(api.post).mockReset());

  it("posts the body to the gateway's route and reads the lists again after a write", async () => {
    vi.mocked(api.post).mockResolvedValue(answer({}));
    const { result, invalidate } = harness();
    await result.current.mutateAsync({ items: [{ lessonId: "a", patch: { isLocked: true } }] });
    expect(api.post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk", { items: [{ lessonId: "a", patch: { isLocked: true } }] });
    await waitFor(() => expect(invalidate.mock.calls.map((call) => (call[0] as { queryKey: string[] }).queryKey[0])).toEqual(["masterLessons", "scheduleVersions", "calendarLessons", "teacherLessons", "dayLessons", "teacherAbsenceLessons", "lesson"]));
  });

  it("does not read anything again after a question, which writes nothing that stays, nor after a write that changed no lesson (no version was kept)", async () => {
    const { result, invalidate } = harness();
    vi.mocked(api.post).mockResolvedValue(answer({ dryRun: true, versionId: null }));
    await result.current.mutateAsync({ items: [{ lessonId: "a", patch: { isLocked: true } }], dryRun: true });
    vi.mocked(api.post).mockResolvedValue(answer({ going: 0, clashing: 1, versionId: null }));
    await result.current.mutateAsync({ items: [{ lessonId: "a", patch: { isLocked: true } }], onClash: "PARK" });
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("useMassEdit: a write that got no answer (g553)", () => {
  const harness = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return { spy, wrapper };
  };
  const item = { lessonId: "a", patch: { dayOfWeek: 3 } };

  it("reads the lists again when a write is lost to the network or a 5xx, since the gateway may have written it", async () => {
    for (const failure of [new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE"), new ApiError(504, "Gateway Timeout")]) {
      const { spy, wrapper } = harness();
      vi.mocked(api.post).mockRejectedValueOnce(failure);
      const { result } = renderHook(() => useMassEdit(), { wrapper });
      await expect(result.current.mutateAsync({ items: [item] })).rejects.toBe(failure);
      await waitFor(() => expect(spy).toHaveBeenCalled());
    }
  });

  it("does not, for a question (it writes nothing) or an answer that says nothing was written (a 409)", async () => {
    const { spy, wrapper } = harness();
    const { result } = renderHook(() => useMassEdit(), { wrapper });
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE"));
    await expect(result.current.mutateAsync({ items: [item], dryRun: true })).rejects.toBeDefined();
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, "1 av 2 lektioner går och 1 krockar.", "MASS_EDIT_HAS_CLASHES"));
    await expect(result.current.mutateAsync({ items: [item] })).rejects.toBeDefined();
    expect(spy).not.toHaveBeenCalled();
  });
});
