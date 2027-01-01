import { describe, expect, it } from "vitest";
import type { AvailabilityConstraint } from "@/lib/types";
import { planningWeek, type PlanningDuty, type PlanningInputs, type PlanningLesson, type PlanningShift, type TeacherWeek } from "./planning-time";

// 2027-01-04 is the Monday of ISO week 1 (odd), 2027-01-11 of week 2 (even).
const ODD = "2027-01-04";
const EVEN = "2027-01-11";

const lesson = (startTime: string, endTime: string, over: Partial<PlanningLesson> = {}): PlanningLesson => ({
  teacherId: "t",
  coTeacherId: null,
  dayOfWeek: 1,
  startTime,
  endTime,
  startDate: null,
  endDate: null,
  recurrence: "ALL_WEEKS",
  isParked: false,
  ...over,
});
const shift = (startTime: string, endTime: string, over: Partial<PlanningShift> = {}): PlanningShift => ({
  userId: "t",
  dayOfWeek: 1,
  startTime,
  endTime,
  validFrom: null,
  validTo: null,
  inactiveFrom: null,
  ...over,
});
const closed = (startTime: string, endTime: string, over: Partial<AvailabilityConstraint> = {}): AvailabilityConstraint => ({
  id: "c",
  resourceType: "TEACHER",
  userId: "t",
  roomId: null,
  studentGroupId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek: 1,
  date: null,
  startTime,
  endTime,
  type: "UNAVAILABLE",
  reason: null,
  ...over,
});

/** An uppdrag with one fixed time, Monday unless said. */
const duty = (startTime: string, endTime: string, over: Partial<PlanningDuty> = {}, dayOfWeek = 1): PlanningDuty => ({
  userId: "t",
  slots: [{ dayOfWeek, startTime, endTime }],
  validFrom: null,
  validTo: null,
  ...over,
});

const LUNCH = { startMinutes: 11 * 60, endMinutes: 12 * 60 + 30, minutes: 30 };
const run = (over: Partial<PlanningInputs>): TeacherWeek[] => planningWeek({ lessons: [], shifts: [], duties: [], constraints: [], lunch: null, monday: ODD, teacherIds: ["t"], ...over });
const monday = (over: Partial<PlanningInputs>) => run(over)[0]!.days[0]!;

describe("planningWeek: which lessons are of the week", () => {
  it("takes the week's parity from its number", () => {
    const lessons = [lesson("08:00", "09:00", { recurrence: "ODD_WEEKS" }), lesson("10:00", "11:00", { recurrence: "EVEN_WEEKS" }), lesson("14:00", "15:00")];
    expect(monday({ lessons }).longestBlock).toBe(5 * 60);
    expect(monday({ lessons, monday: EVEN }).longestBlock).toBe(3 * 60);
  });

  it("leaves out a lesson of another part of the year, and one that is parked", () => {
    const lessons = [
      lesson("08:00", "09:00"),
      lesson("10:00", "11:00", { endDate: "2027-01-03" }),
      lesson("11:00", "12:00", { startDate: "2027-01-05T00:00:00.000Z" }),
      lesson("12:00", "13:00", { isParked: true }),
      lesson("14:00", "15:00", { startDate: "2027-01-04", endDate: "2027-01-04" }),
    ];
    expect(monday({ lessons }).longestBlock).toBe(5 * 60);
  });

  it("counts the second teacher's lesson and the rastvakt that is on that week, and no one who was not asked for", () => {
    const lessons = [lesson("08:00", "09:00", { teacherId: "other", coTeacherId: "t" })];
    const shifts = [shift("10:00", "10:20"), shift("11:00", "11:20", { validTo: "2027-01-03" }), shift("12:00", "12:20", { validFrom: "2027-01-11" }), shift("13:00", "13:20", { inactiveFrom: "2027-01-04" })];
    const result = run({ lessons, shifts });
    expect(result).toEqual([{ teacherId: "t", days: [{ day: 1, longestBlock: 60, shortHoles: 0, longestStretch: 60 }], shortHoles: 0, daysOverLimit: 0 }]);
  });

  it("counts an uppdrag's time on the dates it runs, as work that bounds the day and carries the stretch", () => {
    const lessons = [lesson("10:00", "13:00")];
    // Mentorstid before and arbetslagsmöte after, each within half an hour of the lessons: 07:30-15:30 with no rast.
    const duties = [duty("07:30", "09:45"), duty("13:10", "15:30")];
    expect(run({ lessons, duties })[0]).toMatchObject({ daysOverLimit: 1, days: [{ day: 1, longestBlock: 15, shortHoles: 1, longestStretch: 8 * 60 }] });
    // Not yet started, and already over: only the lessons.
    const outside = [duty("07:30", "09:45", { validFrom: "2027-01-05" }), duty("13:10", "15:30", { validTo: "2027-01-03" })];
    expect(monday({ lessons, duties: outside })).toMatchObject({ longestBlock: 0, longestStretch: 3 * 60 });
    // Its first and its last date are both of it.
    expect(monday({ lessons, duties: [duty("14:00", "15:00", { validFrom: "2027-01-04", validTo: "2027-01-04" })] }).longestBlock).toBe(60);
    // A day with nothing but the uppdrag is a day of work; another's uppdrag is not.
    expect(run({ duties: [duty("15:00", "17:00", {}, 2)] })[0]!.days).toEqual([{ day: 2, longestBlock: 0, shortHoles: 0, longestStretch: 2 * 60 }]);
    expect(run({ duties: [duty("15:00", "17:00", { userId: "other" })] })).toEqual([]);
  });

  it("reads an uppdrag that is over as the closed time it still holds", () => {
    const lessons = [lesson("09:00", "10:00"), lesson("13:00", "14:00")];
    const constraints = [closed("11:00", "12:00")];
    expect(monday({ lessons, constraints, duties: [duty("11:00", "12:00", { validTo: "2027-01-03" })] })).toMatchObject({ longestBlock: 60, longestStretch: 60 });
  });

  it("counts nothing on a date outside the school year", () => {
    const lessons = [lesson("08:00", "09:00"), lesson("08:00", "09:00", { dayOfWeek: 3 })];
    const shifts = [shift("10:00", "10:20")];
    const duties = [duty("13:00", "14:00")];
    expect(run({ lessons, shifts, duties, within: { from: "2027-01-11", to: "2027-06-11" } })).toEqual([]);
    // A year that starts on the Tuesday: Monday is not of it, Wednesday is.
    expect(run({ lessons, shifts, duties, within: { from: "2027-01-05", to: "2027-06-11" } })[0]!.days.map((day) => day.day)).toEqual([3]);
  });

  it("leaves out a teacher with nothing that week", () => {
    expect(run({ lessons: [lesson("08:00", "09:00")], teacherIds: ["nobody"] })).toEqual([]);
    expect(run({ lessons: [lesson("08:00", "09:00", { recurrence: "EVEN_WEEKS" })] })).toEqual([]);
  });
});

describe("planningWeek: the numbers", () => {
  it("lets a closed time fill a hole and never bound the day", () => {
    const lessons = [lesson("09:00", "10:00"), lesson("13:00", "14:00")];
    expect(monday({ lessons, constraints: [closed("07:00", "09:00"), closed("11:00", "12:00"), closed("14:00", "18:00")] }).longestBlock).toBe(60);
    for (const other of [closed("11:00", "12:00", { date: "2027-01-04" }), closed("11:00", "12:00", { type: "PREFERRED_FREE" }), closed("11:00", "12:00", { userId: "other" }), closed("11:00", "12:00", { dayOfWeek: 2 })]) {
      expect(monday({ lessons, constraints: [other] }).longestBlock).toBe(3 * 60);
    }
    expect(monday({ lessons, constraints: [closed("11:00", "12:00", { dayOfWeek: null })] }).longestBlock).toBe(60);
  });

  it("takes the meal where it spoils least, not off the length of the hole", () => {
    // 10:00-13:00 free, lunch 30 minutes between 11:00 and 12:30: eaten 12:00-12:30, two hours stay whole.
    expect(monday({ lessons: [lesson("09:00", "10:00"), lesson("13:00", "14:00")], lunch: LUNCH }).longestBlock).toBe(120);
  });

  it("eats in the hole that keeps the long block whole", () => {
    const lessons = [lesson("08:00", "09:00"), lesson("11:00", "11:30"), lesson("12:00", "13:00")];
    expect(monday({ lessons, lunch: LUNCH })).toMatchObject({ longestBlock: 120, shortHoles: 0 });
  });

  it("takes a meal that fits in no hole from what the window has, as the håltimmar do", () => {
    expect(monday({ lessons: [lesson("08:00", "11:00"), lesson("11:20", "14:00")], lunch: LUNCH })).toMatchObject({ longestBlock: 0, shortHoles: 0 });
    expect(monday({ lessons: [lesson("08:00", "11:00"), lesson("11:20", "12:00"), lesson("12:20", "14:00")], lunch: LUNCH })).toMatchObject({ longestBlock: 10, shortHoles: 0 });
  });

  it("counts a short hole from fifteen minutes up to half an hour, as the håltimmar read it", () => {
    const lessons = [lesson("08:00", "09:00"), lesson("09:14", "10:00"), lesson("10:15", "11:00"), lesson("12:00", "13:00"), lesson("13:29", "14:00"), lesson("14:30", "15:00")];
    // 14 and 30 minutes are no short holes; 15 and 29 are. The hour at 11:00 is lunch and half an hour more.
    expect(monday({ lessons, lunch: LUNCH }).shortHoles).toBe(2);
  });

  it("breaks the stretch at half an hour and not at twenty-nine minutes, and says a day over five hours", () => {
    const over = run({ lessons: [lesson("08:00", "11:00"), lesson("11:29", "14:00")] })[0]!;
    expect(over.days[0]!.longestStretch).toBe(6 * 60);
    expect(over.daysOverLimit).toBe(1);
    const broken = run({ lessons: [lesson("08:00", "11:00"), lesson("11:30", "14:00")] })[0]!;
    expect(broken.days[0]!.longestStretch).toBe(3 * 60);
    expect(broken.daysOverLimit).toBe(0);
    expect(run({ lessons: [lesson("08:00", "13:00")] })[0]!.daysOverLimit).toBe(0);
  });

  it("says over five hours from the first minute over, and counts a Saturday and a Sunday", () => {
    expect(run({ lessons: [lesson("08:00", "13:01")] })[0]!.daysOverLimit).toBe(1);
    const weekend = run({ lessons: [lesson("08:00", "09:00", { dayOfWeek: 6 })], duties: [duty("10:00", "11:00", {}, 7)] })[0]!;
    expect(weekend.days.map((day) => day.day)).toEqual([6, 7]);
  });

  it("does not read a closed time as work when it looks for the rast", () => {
    const lessons = [lesson("08:00", "11:00"), lesson("12:00", "14:00")];
    expect(monday({ lessons, constraints: [closed("11:00", "12:00")] }).longestStretch).toBe(3 * 60);
  });
});

/*
 * THE ORACLE: the same numbers counted minute by minute, in arrays of the day. It shares no code with the function but the ISO parity it is given.
 */
function oracle(inputs: PlanningInputs): TeacherWeek[] {
  const dates = [4, 5, 6, 7, 8, 9, 10].map((date) => new Date(Date.UTC(2027, 0, date + (inputs.monday === EVEN ? 7 : 0))).toISOString().slice(0, 10));
  const odd = inputs.monday === ODD;
  const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const mark = (into: boolean[], entry: { startTime: string; endTime: string }) => {
    for (let at = minute(entry.startTime); at < minute(entry.endTime); at += 1) into[at] = true;
  };
  const runs = (flags: boolean[], from: number, to: number) => {
    const found: Array<[number, number]> = [];
    for (let at = from; at < to; at += 1) {
      if (!flags[at]) continue;
      const last = found[found.length - 1];
      if (last && last[1] === at) last[1] = at + 1;
      else found.push([at, at + 1]);
    }
    return found;
  };
  const longestOf = (flags: boolean[], from: number, to: number) => Math.max(0, ...runs(flags, from, to).map(([start, end]) => end - start));

  return inputs.teacherIds.flatMap((teacherId) => {
    const days = [1, 2, 3, 4, 5, 6, 7].flatMap((day) => {
      const on = dates[day - 1]!;
      const work = Array<boolean>(1440).fill(false);
      const shut = Array<boolean>(1440).fill(false);
      for (const entry of inputs.lessons) {
        const weeks = entry.recurrence ?? "ALL_WEEKS";
        const runsNow = !entry.isParked && entry.dayOfWeek === day && (weeks === "ALL_WEEKS" || weeks === (odd ? "ODD_WEEKS" : "EVEN_WEEKS"));
        const inPeriod = (entry.startDate ?? on).slice(0, 10) <= on && (entry.endDate ?? on).slice(0, 10) >= on;
        if (runsNow && inPeriod && (entry.teacherId === teacherId || entry.coTeacherId === teacherId)) mark(work, entry);
      }
      for (const entry of inputs.shifts) {
        const valid = (entry.validFrom ?? on) <= on && (entry.validTo ?? on) >= on && (entry.inactiveFrom === null || on < entry.inactiveFrom);
        if (entry.userId === teacherId && entry.dayOfWeek === day && valid) mark(work, entry);
      }
      for (const uppdrag of inputs.duties) {
        const running = (uppdrag.validFrom ?? on) <= on && (uppdrag.validTo ?? on) >= on;
        for (const slot of uppdrag.slots) if (running && uppdrag.userId === teacherId && slot.dayOfWeek === day) mark(work, slot);
      }
      for (const rule of inputs.constraints) {
        const weekly = rule.type === "UNAVAILABLE" && rule.resourceType === "TEACHER" && rule.date === null;
        if (weekly && rule.userId === teacherId && (rule.dayOfWeek ?? day) === day) mark(shut, rule);
      }
      const first = work.indexOf(true);
      if (first < 0) return [];
      const last = work.lastIndexOf(true) + 1;
      const free = work.map((busy, at) => at >= first && at < last && !busy && !shut[at]);

      const lunch = inputs.lunch;
      let longestBlock = longestOf(free, first, last);
      if (lunch && lunch.minutes > 0) {
        const eaten: number[] = [];
        for (let meal = lunch.startMinutes; meal + lunch.minutes <= lunch.endMinutes; meal += 1) {
          if (!free.slice(meal, meal + lunch.minutes).every(Boolean)) continue;
          eaten.push(longestOf(free.map((open, at) => open && (at < meal || at >= meal + lunch.minutes)), first, last));
        }
        if (eaten.length > 0) longestBlock = Math.max(...eaten);
      }

      // What is left of each hole when the meal is taken minute by minute, in clock order.
      let left = lunch?.minutes ?? 0;
      const idle = runs(free, first, last).map(([start, end]) => {
        let minutes = 0;
        for (let at = start; at < end; at += 1) {
          if (left > 0 && lunch && at >= lunch.startMinutes && at < lunch.endMinutes) left -= 1;
          else minutes += 1;
        }
        return minutes;
      });
      const shortHoles = idle.filter((minutes) => minutes >= 15 && minutes < 30).length;
      const whole = lunch && lunch.minutes > 0 && runs(free, Math.max(first, lunch.startMinutes), Math.min(last, lunch.endMinutes)).some(([start, end]) => end - start >= lunch.minutes);
      if (lunch && lunch.minutes > 0 && !whole) longestBlock = Math.max(0, ...idle);

      const stretches: Array<[number, number]> = [];
      for (const [start, end] of runs(work, first, last)) {
        const previous = stretches[stretches.length - 1];
        if (previous && start - previous[1] < 30) previous[1] = end;
        else stretches.push([start, end]);
      }
      return [{ day, longestBlock, shortHoles, longestStretch: Math.max(...stretches.map(([start, end]) => end - start)) }];
    });
    if (days.length === 0) return [];
    return [{ teacherId, days, shortHoles: days.reduce((sum, day) => sum + day.shortHoles, 0), daysOverLimit: days.filter((day) => day.longestStretch > 300).length }];
  });
}

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function weekOf(seed: number): PlanningInputs {
  const next = random(seed);
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  const clock = (at: number) => `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
  const times = (longest: number) => {
    const start = 7 * 60 + 5 * Math.floor(next() * 96);
    return { startTime: clock(start), endTime: clock(start + 5 * (1 + Math.floor(next() * (longest / 5)))) };
  };
  const many = <T,>(most: number, make: () => T) => Array.from({ length: Math.floor(next() * most) }, make);
  const days = [1, 1, 1, 1, 2];
  const teachers = ["t", "u"];
  const dates = [null, null, null, "2027-01-03", "2027-01-05", "2027-01-11", "2027-01-13"];
  const window = 10 * 60 + 5 * Math.floor(next() * 96);
  return {
    monday: pick([ODD, EVEN]),
    teacherIds: teachers,
    lunch: next() < 0.2 ? null : { startMinutes: window, endMinutes: window + pick([45, 60, 90, 150]), minutes: pick([0, 20, 30, 45]) },
    lessons: many(20, () => ({
      ...lesson("08:00", "09:00"),
      ...times(next() < 0.08 ? 300 : 105),
      teacherId: pick([...teachers, null]),
      coTeacherId: pick([...teachers, null, null, null]),
      dayOfWeek: pick(days),
      startDate: pick(dates),
      endDate: pick(dates),
      recurrence: pick(["ALL_WEEKS", "ALL_WEEKS", "ODD_WEEKS", "EVEN_WEEKS"] as const),
      isParked: next() < 0.1,
    })),
    shifts: many(5, () => ({ ...shift("09:00", "09:20"), ...times(30), userId: pick(teachers), dayOfWeek: pick(days), validFrom: pick(dates), validTo: pick(dates), inactiveFrom: pick([null, null, null, "2027-01-05"]) })),
    duties: many(4, () => ({ userId: pick(teachers), validFrom: pick(dates), validTo: pick(dates), slots: many(3, () => ({ ...times(60), dayOfWeek: pick(days) })) })),
    constraints: many(4, () => ({ ...closed("09:00", "10:00"), ...times(180), userId: pick(teachers), dayOfWeek: pick([...days, null]), date: pick([null, null, null, "2027-01-04"]), type: pick(["UNAVAILABLE", "UNAVAILABLE", "PREFERRED_FREE"] as const) })),
  };
}

describe("planningWeek against the oracle", () => {
  it("counts what the minute-by-minute count counts, over two thousand seeded weeks", () => {
    let days = 0;
    let meals = 0;
    let shortHoles = 0;
    let over = 0;
    for (let seed = 1; seed <= 2000; seed += 1) {
      const inputs = weekOf(seed);
      const expected = oracle(inputs);
      expect({ seed, result: planningWeek(inputs) }).toEqual({ seed, result: expected });
      for (const teacher of expected) {
        days += teacher.days.length;
        shortHoles += teacher.shortHoles;
        over += teacher.daysOverLimit;
        if (inputs.lunch && inputs.lunch.minutes > 0) meals += teacher.days.filter((day) => day.longestBlock > 0).length;
      }
    }
    // The weeks must reach every number, or the agreement says nothing.
    expect(days).toBeGreaterThan(3000);
    expect(meals).toBeGreaterThan(500);
    expect(shortHoles).toBeGreaterThan(200);
    expect(over).toBeGreaterThan(20);
  });
});
