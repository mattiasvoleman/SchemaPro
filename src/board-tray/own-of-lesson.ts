import type { PrismaClient } from '@prisma/client';

/*
 * WHAT A LESSON ON THE TRAY HAS THAT ITS POST DOES NOT SAY: the lesson's own co-teacher, weeks, other classes and named pupils.
 *
 * A brick that is a parked lesson is laid back as that lesson, and what updateIn keeps of it is judged by the proposal and by the write alike (Lägg det som går:
 * board-fill.service.ts). So is what a room has to hold: the pupils of its other classes and the pupils named on it, and the years they are in. The proposal chooses
 * the room for those needs (calendar/possible-times.service.ts worldOf: `needsOf`), and a lay or a Ta in asks the generator's rule of the room it is given for the
 * SAME needs (lay-room.ts): the school's LOCK rules of rooms reach a lesson whose whole span of years lies inside the rule's, so a wider span reaches fewer rules, and a
 * write that asked for the main class alone was stricter than the proposal that had chosen the room (g528 L-3).
 */
export interface OwnOfLesson {
  id: string;
  coTeacherId: string | null;
  recurrence: string;
  startDate: Date | null;
  endDate: Date | null;
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
}

/** The parked lessons' own parts, by lesson id: three statements for all of them (the lessons, then their classes and their pupils), none when there are none. */
export async function readOwnOfLessons(tx: PrismaClient, lessonIds: readonly string[]): Promise<Map<string, OwnOfLesson>> {
  if (lessonIds.length === 0) return new Map();
  const rows = await tx.masterLesson.findMany({
    where: { id: { in: [...lessonIds] } },
    select: { id: true, coTeacherId: true, recurrence: true, startDate: true, endDate: true, extraGroups: { select: { studentGroupId: true } }, participants: { select: { studentId: true } } },
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/** The classes besides the lesson's own and the pupils named on it, as a room's needs are asked of them. */
export function attendanceOf(mainGroupId: string, own: OwnOfLesson | undefined): { extraGroupIds: string[]; studentIds: string[] } {
  if (!own) return { extraGroupIds: [], studentIds: [] };
  return {
    extraGroupIds: own.extraGroups.map((entry) => entry.studentGroupId).filter((id) => id !== mainGroupId).sort(),
    studentIds: own.participants.map((entry) => entry.studentId).sort(),
  };
}
