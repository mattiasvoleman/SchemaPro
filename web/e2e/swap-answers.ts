import { KIND, uid } from "./stub/sessions";

/**
 * The gateway's answers to Byt plats and Gör plats, made from the fixture school's own lessons (the stub has no swap search): timetable-swaps.smoke.spec.ts draws them, and
 * surfaces.a11y.spec.ts tries the dialogs they open.
 */

/** Matematik 7A, Monday 09:25–10:25, and Svenska 7B, Monday 10:40–11:40: the two that are marked. */
export const MATH_7A = uid(KIND.masterLesson, 2);
export const SWEDISH_7B = uid(KIND.masterLesson, 9);
/** Svenska 7A, Wednesday 10:40–11:40 (what stands in the way), and Matematik 7A, Wednesday 13:00–14:00 (what is put down on it). */
export const SWEDISH_7A_WED = uid(KIND.masterLesson, 6);
export const MATH_7A_WED = uid(KIND.masterLesson, 7);

const slot = (dayOfWeek: number, startMinutes: number, length = 60) => ({ dayOfWeek, startMinutes, endMinutes: startMinutes + length });
export const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const view = (id: string, subjectName: string, groupName: string, isLocked = false) => ({ id, subjectName, groupName, teacherId: null, coTeacherId: null, roomId: null, isLocked });
const COSTS = (before: number, after: number, moved: number) => [
  { code: "PUPIL_GAPS", unit: "MINUTES", before, after, delta: after - before },
  { code: "TEACHER_GAPS", unit: "MINUTES", before: 0, after: 0, delta: 0 },
  { code: "DISTRIBUTION", unit: "BREACHES", before: 0, after: 0, delta: 0 },
  { code: "TEACHER_DAY", unit: "BREACHES", before: 0, after: 0, delta: 0 },
  { code: "MOVED_LESSONS", unit: "LESSONS", before: 0, after: moved, delta: moved },
];

/** The swap of the two marked lessons: each takes the other's start. */
export const SWAP = {
  id: "swap-1",
  kind: "SWAP",
  moves: [
    { lessonId: MATH_7A, from: slot(1, 565), to: slot(1, 640) },
    { lessonId: SWEDISH_7B, from: slot(1, 640), to: slot(1, 565) },
  ],
  parallels: [],
  external: [],
  hard: ["CLASH", "FRAME", "LUNCH"],
  soft: COSTS(60, 30, 2),
  lessons: [view(MATH_7A, "Matematik", "7A"), view(SWEDISH_7B, "Svenska", "7B")],
  removedCalendarLessons: 0,
};

/** Gör plats for Matematik 7A on Wednesday 10:45: Svenska 7A goes to Friday 08:10, and Matematik takes its place. Two ways. */
export const SAL_101 = uid(KIND.room, 1);
export const SAL_102 = uid(KIND.room, 2);
const ROOM = (id: string, to: ReturnType<typeof slot>, before: number, after: number, room?: { from: string; to: string }) => ({
  id,
  kind: "MAKE_ROOM",
  moves: [
    { lessonId: MATH_7A_WED, from: slot(3, 780), to: slot(3, 645) },
    { lessonId: SWEDISH_7A_WED, from: slot(3, 640), to: to, ...(room ? { room } : {}) },
  ],
  parallels: [],
  external: [],
  hard: ["CLASH", "FRAME", "LUNCH"],
  soft: COSTS(before, after, 2),
  lessons: [view(MATH_7A_WED, "Matematik", "7A"), view(SWEDISH_7A_WED, "Svenska", "7A")],
  removedCalendarLessons: 0,
  levels: { [MATH_7A_WED]: 0, [SWEDISH_7A_WED]: 1 },
  depth: 1,
});
export const ROOM_ANSWER = {
  lessonId: MATH_7A_WED,
  academicYearId: "y1",
  unit: { lessonIds: [MATH_7A_WED], links: [] },
  selectedLocked: false,
  // The second one also gives Svenska 7A another room (Annan ledig sal): its own is held on Tuesday.
  proposals: [ROOM("room-1", slot(5, 490), 60, 30), ROOM("room-2", slot(2, 565), 60, 90, { from: SAL_101, to: SAL_102 })],
  makeRoom: { target: slot(3, 645), blockers: [{ lessonIds: [SWEDISH_7A_WED], subjectName: "Svenska", groupName: "7A", isLocked: false }], depth: 3, landingsCut: false },
  stats: { partners: 14, candidates: 2, judged: 2, refused: 0, truncated: false, chainsCut: false, elapsedMs: 12, phasesMs: { read: 1, index: 1, warm: 1, search: 1 } },
};
