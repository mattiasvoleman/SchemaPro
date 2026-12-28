import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useTimetableView } from "./use-timetable-view";

const lesson = (id: string, startTime: string, endTime: string, recurrence: "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS" = "ALL_WEEKS") => ({
  id,
  studentGroupId: "7A",
  extraGroupIds: [],
  studentIds: [],
  subjectId: "ma",
  teacherId: null,
  coTeacherId: null,
  extraTeacherIds: [],
  roomId: null,
  dayOfWeek: 1,
  startTime,
  endTime,
  recurrence,
  startDate: null,
  endDate: null,
  isParked: false,
  isLocked: false,
});

type Inputs = Parameters<typeof useTimetableView>[0];

/** The hook over one class's Monday, with the maximum at two and nothing else of the school. */
const view = (inWeek?: Inputs["inWeek"]) =>
  renderHook(() =>
    useTimetableView({
      lunchSettings: { maxLessonsPerDayPerGroup: 2 },
      lunchSittings: [],
      rasts: [],
      lessons: [lesson("a", "08:00:00", "09:00:00"), lesson("b", "09:00:00", "10:00:00"), lesson("c", "10:00:00", "11:00:00", "EVEN_WEEKS")],
      rooms: [],
      groups: [],
      yearGroups: [],
      gradeSpanOf: new Map(),
      rosterIndex: { membersByGroup: new Map() },
      groupById: new Map(),
      pupilBuffers: new Map(),
      subjectById: new Map(),
      teacherById: new Map(),
      roomById: new Map(),
      conflictMap: new Map(),
      exemptionMap: new Map(),
      exemptionStanding: new Map(),
      remoteEditors: new Map(),
      validateChange: () => null,
      teachers: [],
      t: (key: string, values?: Record<string, unknown>) => `${key} ${JSON.stringify(values ?? {})}`,
      locale: "sv",
      tLunch: (key: string) => key,
      onlyGroup: null,
      groupFilters: [],
      teacherFilters: [],
      roomFilters: [],
      blockKit: null,
      groupBy: "none",
      colour: "subject",
      inWeek,
    } as unknown as Inputs),
  ).result.current;

describe("useTimetableView, the notes of a class's days", () => {
  it("says a day past the maximum when every week is shown", () => {
    expect(view().dayNotesFor("7A").get(1)).toBe('dayOverCap {"count":3,"cap":2}');
  });

  it("counts only the lessons of the week the board shows", () => {
    // An odd week: the even weeks' lesson is not on the board, and the day holds two.
    const odd = view((shown) => (shown as unknown as { id: string }).id !== "c");
    expect(odd.dayNotesFor("7A").get(1)).toBeUndefined();
  });
});
