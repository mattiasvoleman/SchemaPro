import type { PrismaClient } from '@prisma/client';
import { roomAllowed } from '../calendar/possible-times';
import { lockedRoomsOf, roomLockRulesOf, type RoomLockRule } from '../calendar/room-locks';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { loadRosters, roomNeedsOf } from '../optimization/room-eligibility';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { batchOf } from '../calendar/write-batch';

/** The problem `code` of a lay in a room the generator would not put the lesson in. The page offers "Utan sal" (no `roomId`) instead. */
export const BOARD_ROOM_NOT_ALLOWED = 'BOARD_ROOM_NOT_ALLOWED';

/**
 * Why the generator would not use the room: fewer seats than the pupils, another kind than the subject needs, years the room is fenced from, or the school's
 * LOCK rules for the subject (and these years) naming other rooms ("åk 4:s matte är i Optimisten 4"). The first three are `roomAllowed`'s, in the order it
 * fails them; LOCK is the other half of the generator's rule (calendar/room-locks.ts) and is said only of a room `roomAllowed` lets through.
 */
export type LayRoomReason = 'SEATS' | 'TYPE' | 'YEARS' | 'LOCK';

/**
 * Whether the generator's own rule for a room (calendar/possible-times.ts roomAllowed, the engine's `_room_allowed` and `_grade_allowed`) lets a lesson of
 * this class and subject stand in this room, with the same needs the generator and the room optimisation read (roomNeedsOf over the year's basis). A lay
 * is the brick's one write, and its roadmap row (E4 Klart e) says the lesson is laid in a room the generator would approve, or as "Utan sal": the judge
 * refuses a room that is taken or shut, and nothing else asks about seats, kind, years or the school's LOCK rules. null when the room is allowed (or is not a
 * room of the school, which the write's foreign key answers as it does for every hand edit).
 *
 * `locks` are the school's LOCK rules when the caller has read them already: a Ta in of many lessons reads them once and not once for every lesson.
 */
export async function layRoomRefusal(
  tx: PrismaClient,
  user: AuthenticatedUser,
  brick: { academicYearId: string; studentGroupId: string; subjectId: string; roomId: string; extraGroupIds?: readonly string[]; studentIds?: readonly string[] },
  locks?: readonly RoomLockRule[],
): Promise<LayRoomReason | null> {
  // The pupils the room has to hold: the lesson's class, and when the brick is a lesson on the tray its other classes and the pupils named on it, which is what the
  // proposal chose the room for (own-of-lesson.ts). A wider span of years reaches fewer of the school's LOCK rules, so asking for the main class alone could refuse a
  // room the proposal had chosen (g528 L-3).
  const groupIds = [brick.studentGroupId, ...(brick.extraGroupIds ?? [])];
  const namedIds = [...(brick.studentIds ?? [])];
  // A Ta in lays a hundred bricks in one transaction, and the year, the room, the subject, the groups of the year and the pupils of the classes are the same answer for each of
  // them (write-batch.ts): read once. A single lay has no batch and reads as it always did.
  const batch = batchOf(tx);
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => (batch ? batch.once(key, read) : read());
  const [year, room, subject, groups] = await Promise.all([
    once(`layYear|${brick.academicYearId}`, () => tx.academicYear.findUnique({ where: { id: brick.academicYearId }, select: { id: true, schoolId: true, isActive: true, predecessorId: true, gradeNumbering: true } })),
    once(`layRoom|${brick.roomId}`, () => tx.room.findUnique({ where: { id: brick.roomId }, select: { id: true, name: true, capacity: true, roomTypeId: true, minGradeLevel: true, maxGradeLevel: true, building: true } })),
    once(`laySubject|${brick.subjectId}`, () => tx.subject.findUnique({ where: { id: brick.subjectId }, select: { requiredRoomTypeId: true } })),
    once(`layGroups|${brick.academicYearId}`, () => tx.studentGroup.findMany({ where: { academicYearId: brick.academicYearId }, select: { id: true, gradeLevel: true, halfOfId: true } })),
  ]);
  if (!year || !room) return null;
  const basis = await once(`rosters|${year.id}`, () => rostersOfYear(tx, user, year.id, year));
  const rosters = await once(`layRosters|${year.id}|${[...groupIds].sort().join(',')}|${[...namedIds].sort().join(',')}`, () => loadRosters(tx, basis, groupIds, groups, namedIds));
  const needs = roomNeedsOf(rosters, { groupIds, studentIds: namedIds }, { requiredRoomTypeId: subject?.requiredRoomTypeId ?? null }, year.gradeNumbering ?? 'NIOARIG');
  if (!roomAllowed(room, needs)) {
    if (room.capacity !== null && room.capacity < needs.studentGroupSize) return 'SEATS';
    if (needs.requiredRoomTypeId !== null && room.roomTypeId !== needs.requiredRoomTypeId) return 'TYPE';
    return 'YEARS';
  }
  // The rooms the school's LOCK rules leave this subject and these years: the generator puts the lesson in none but those. Asked of the one room, which is
  // enough for a rule that names rooms and for one that names a type (the room's own type is what the rule is asked of).
  const rules = locks ?? (await roomLockRulesOf(tx, year.schoolId));
  const locked = rules.length === 0 ? null : lockedRoomsOf(rules, [room], brick.subjectId, needs);
  return locked !== null && !locked.has(room.id) ? 'LOCK' : null;
}
