import { describe, expect, it } from "vitest";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { buildOverview, type OverviewNames } from "./overview-model";

/*
 * ÖVERSIKTEN (E8): the rows of the teachers are headed and ordered as the school's list of staff is (surname, then given name: lib/sorting.ts sortByPersonName, which the page's teachers and
 * the board of "Per resurs" follow), and two teachers who are "A. Andersson" are two rows that can be told apart.
 */
const lesson = (id: string, teacherId: string, dayOfWeek: number): MasterLesson =>
  ({ id, academicYearId: "y1", subjectId: "ma", studentGroupId: "g7a", teacherId, coTeacherId: null, roomId: "r1", dayOfWeek, startTime: "08:00:00", endTime: "09:00:00", isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [] }) as MasterLesson;
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: 480, endMinutes: 540, title: "Matematik", color: "#2563eb" });
const words = { day: (day: number) => String(day), locked: "låst", clash: "Krock", noTeacher: "Ingen lärare", noRoom: "Ingen sal" };
const staff = { t1: ["Anna", "Svensson"], t2: ["Karin", "Ek"], t3: ["Bo", "Lind"], t4: ["Anders", "Andersson"], t5: ["Anna", "Andersson"] } as const;
const names: OverviewNames = {
  group: () => "7A",
  room: () => "A12",
  teacher: (id) => (id in staff ? `${staff[id as keyof typeof staff][0][0]}. ${staff[id as keyof typeof staff][1]}` : undefined),
  teacherRow: (id) => (id in staff ? `${staff[id as keyof typeof staff][1]}, ${staff[id as keyof typeof staff][0]}` : undefined),
};
const lessons = Object.keys(staff).map((id, index) => lesson(`l${index}`, id, index + 1));

describe("the rows of the teachers", () => {
  it("are in the order of the surnames, then the given names, and say the whole given name", () => {
    const { rows } = buildOverview({ lessons, toGrid, per: "teacher", names, words });
    expect(rows.map((row) => row.label)).toEqual(["Andersson, Anders", "Andersson, Anna", "Ek, Karin", "Lind, Bo", "Svensson, Anna"]);
  });

  it("are two rows for two teachers who are both 'A. Andersson' in a block", () => {
    const { rows } = buildOverview({ lessons: lessons.filter((l) => l.teacherId === "t4" || l.teacherId === "t5"), toGrid, per: "teacher", names, words });
    expect(rows.map((row) => row.key)).toEqual(["t4", "t5"]);
    expect(new Set(rows.map((row) => row.label)).size).toBe(2);
    // the block still says the short name, as the board's card does
    const { rows: classRows } = buildOverview({ lessons: [lessons[3]!], toGrid, per: "group", names, words });
    expect(classRows[0]!.bars[0]!.detail).toContain("A. Andersson");
  });

  it("are headed by the short name where the page gives no other", () => {
    const { teacherRow, ...short } = names;
    void teacherRow;
    const { rows } = buildOverview({ lessons: lessons.slice(0, 2), toGrid, per: "teacher", names: short, words });
    expect(rows.map((row) => row.label)).toEqual(["A. Svensson", "K. Ek"]);
  });
});
