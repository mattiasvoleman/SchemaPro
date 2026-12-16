import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { roomAllowed, type RoomFact } from '../calendar/possible-times';
import { lockedRoomsOf, roomLockRulesOf, type RoomLockRule } from '../calendar/room-locks';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { loadRosters, roomNeedsOf, type RoomNeeds } from '../optimization/room-eligibility';
import type { GradeNumbering } from '../common/grade-numbering';
import type { RosterBasis } from '../year-rollover/projected-rosters';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { batchOf } from '../calendar/write-batch';
import { memoOf } from '../calendar/read-memo';

/** The problem `code` of a lay in a room the generator would not put the lesson in. The page offers "Utan sal" (no `roomId`) instead. */
export const BOARD_ROOM_NOT_ALLOWED = 'BOARD_ROOM_NOT_ALLOWED';

/**
 * Why the generator would not use the room: fewer seats than the pupils, another kind than the subject needs, years the room is fenced from, or the school's
 * LOCK rules for the subject (and these years) naming other rooms ("åk 4:s matte är i Optimisten 4"). The first three are `roomAllowed`'s, in the order it
 * fails them; LOCK is the other half of the generator's rule (calendar/room-locks.ts) and is said only of a room `roomAllowed` lets through.
 */
export type LayRoomReason = 'SEATS' | 'TYPE' | 'YEARS' | 'LOCK';

/**
 * The refusal of a room the generator would not use, as a request is answered when it names one (a lay, 409, as a brick laid in it is; a moved lesson's room in a Ta in or a swap, 400, as
 * a request that is not the proposal's): the code and the room and the reason, flat.
 */
export function roomNotAllowed(roomId: string, reason: LayRoomReason, lessonId?: string, status: 400 | 409 = 400): BadRequestException | ConflictException {
  const body = {
    // A lay is told its way out (the page offers "Utan sal"); a moved lesson has none, and a request that names such a room is no one's to advise: it is not the proposal's.
    message:
      status === 409
        ? 'Salen passar inte lektionen (platser, typ, årskurser eller skolans låsta salar för ämnet): välj en annan sal eller lägg den utan sal.'
        : 'Salen passar inte lektionen (platser, typ, årskurser eller skolans låsta salar för ämnet).',
    code: BOARD_ROOM_NOT_ALLOWED,
    params: { roomId, reason, ...(lessonId !== undefined ? { lessonId } : {}) },
  };
  return status === 409 ? new ConflictException(body) : new BadRequestException(body);
}

/** What a room was refused for, with the figures a sentence needs: the reason, the room, and what it was asked to hold. */
export interface RoomRefusal {
  reason: LayRoomReason;
  room: { id: string; name: string; capacity: number | null; roomTypeId: string | null; minGradeLevel: number | null; maxGradeLevel: number | null };
  /** The subject's name and the main class's, as a post is called ("Idrott för 7A"); the subject's kind of room, when it demands one. */
  subjectName: string;
  groupName: string | null;
  requiredRoomTypeId: string | null;
  /** What the room has to hold: the headcount and the years (in NIOARIG, as a room's span is stated). */
  size: number;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
}

/**
 * What a caller has read already and need not be read again: the year and its rosters basis (a hand edit has read both for the judge; they are given together, since the basis is made
 * from the year's flags), and the school's LOCK rules.
 */
export interface RoomRefusalKnown {
  year?: { id: string; schoolId: string; gradeNumbering: GradeNumbering | null };
  basis?: RosterBasis;
  locks?: readonly RoomLockRule[];
}

/**
 * Whether the generator's own rule for a room (calendar/possible-times.ts roomAllowed, the engine's `_room_allowed` and `_grade_allowed`) lets a lesson of
 * this class and subject stand in this room, with the same needs the generator and the room optimisation read (roomNeedsOf over the year's basis). A lay
 * is the brick's one write, and its roadmap row (E4 Klart e) says the lesson is laid in a room the generator would approve, or as "Utan sal": the judge
 * refuses a room that is taken or shut, and nothing else asks about seats, kind, years or the school's LOCK rules. null when the room is allowed (or is not a
 * room of the school, which the write's foreign key answers as it does for every hand edit).
 *
 * `known` is what the caller has read already: a Ta in of many lessons reads the LOCK rules once and not once for every lesson, and a hand edit has read the year and
 * the rosters for the judge.
 */
export async function roomRefusalOf(tx: PrismaClient, user: AuthenticatedUser, brick: RoomBrick, known: RoomRefusalKnown = {}): Promise<RoomRefusal | null> {
  // The pupils the room has to hold: the lesson's class, and when the brick is a lesson on the tray its other classes and the pupils named on it, which is what the
  // proposal chose the room for (own-of-lesson.ts). A wider span of years reaches fewer of the school's LOCK rules, so asking for the main class alone could refuse a
  // room the proposal had chosen (g528 L-3).
  const groupIds = [brick.studentGroupId, ...(brick.extraGroupIds ?? [])];
  const namedIds = [...(brick.studentIds ?? [])];
  // A Ta in lays a hundred bricks in one transaction, and the year, the room, the subject, the groups of the year and the pupils of the classes are the same answer for each of
  // them (write-batch.ts): read once. A transaction that asks of many lessons without a batch (Flera på en gång) says so with `readMemo` (read-memo.ts). A single lay has neither
  // and reads as it always did.
  const batch = batchOf(tx);
  const memo = batch ? null : memoOf(tx);
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => (batch ? batch.once(key, read) : memo ? memo.once(key, read) : read());
  const readYear = () => once(`layYear|${brick.academicYearId}`, () => tx.academicYear.findUnique({ where: { id: brick.academicYearId }, select: { id: true, schoolId: true, isActive: true, predecessorId: true, gradeNumbering: true } }));
  const given = known.year && known.basis ? { year: known.year, basis: known.basis } : null;
  const [year, room, subject, groups] = await Promise.all([
    given ? Promise.resolve(given.year) : readYear(),
    once(`layRoom|${brick.roomId}`, () => tx.room.findUnique({ where: { id: brick.roomId }, select: { id: true, name: true, capacity: true, roomTypeId: true, minGradeLevel: true, maxGradeLevel: true, building: true } })),
    once(`laySubject|${brick.subjectId}`, () => tx.subject.findUnique({ where: { id: brick.subjectId }, select: { name: true, requiredRoomTypeId: true } })),
    once(`layGroups|${brick.academicYearId}`, () => tx.studentGroup.findMany({ where: { academicYearId: brick.academicYearId }, select: { id: true, name: true, gradeLevel: true, halfOfId: true } })),
  ]);
  if (!year || !room) return null;
  // Not given, the year is the row read above, which has the flags the basis is made from.
  const basis = given ? given.basis : await once(`rosters|${year.id}`, () => rostersOfYear(tx, user, year.id, year as { isActive: boolean; predecessorId: string | null }));
  const rosters = await once(`layRosters|${year.id}|${[...groupIds].sort().join(',')}|${[...namedIds].sort().join(',')}`, () => loadRosters(tx, basis, groupIds, groups, namedIds));
  const needs = roomNeedsOf(rosters, { groupIds, studentIds: namedIds }, { requiredRoomTypeId: subject?.requiredRoomTypeId ?? null }, year.gradeNumbering ?? 'NIOARIG');
  const refusal = (reason: LayRoomReason): RoomRefusal => ({
    reason,
    room: { id: room.id, name: room.name, capacity: room.capacity, roomTypeId: room.roomTypeId, minGradeLevel: room.minGradeLevel, maxGradeLevel: room.maxGradeLevel },
    subjectName: subject?.name ?? '',
    groupName: groups.find((group) => group.id === brick.studentGroupId)?.name ?? null,
    requiredRoomTypeId: needs.requiredRoomTypeId,
    size: needs.studentGroupSize,
    minGradeLevel: needs.minGradeLevel,
    maxGradeLevel: needs.maxGradeLevel,
  });
  // The seats, the kind and the years are `roomAllowed`'s and need no more than the room and the needs; the school's LOCK rules are read only when they are the question.
  const reason = roomReasonOf(room, needs, [], brick.subjectId);
  if (reason !== null) return refusal(reason);
  const rules = known.locks ?? (await once(`layLocks|${year.schoolId}`, () => roomLockRulesOf(tx, year.schoolId)));
  const locked = roomReasonOf(room, needs, rules, brick.subjectId);
  return locked !== null ? refusal(locked) : null;
}

/**
 * Why the generator would not put a lesson of this subject and these needs in this room, or null when it would: the seats, the kind and the years (`roomAllowed`'s, in the order it
 * fails them) and then the school's LOCK rules for the subject and the years (calendar/room-locks.ts), which the rest of the generator's rule is the other half of. Pure: a caller
 * that asks of many lessons reads the room, the needs and the rules once (the import of a schedule file counts the lessons it would write in a room that fails).
 */
export function roomReasonOf(room: RoomFact, needs: RoomNeeds, rules: readonly RoomLockRule[], subjectId: string): LayRoomReason | null {
  if (!roomAllowed(room, needs)) {
    if (room.capacity !== null && room.capacity < needs.studentGroupSize) return 'SEATS';
    if (needs.requiredRoomTypeId !== null && room.roomTypeId !== needs.requiredRoomTypeId) return 'TYPE';
    return 'YEARS';
  }
  // The rooms the school's LOCK rules leave this subject and these years: the generator puts the lesson in none but those. Asked of the one room, which is
  // enough for a rule that names rooms and for one that names a type (the room's own type is what the rule is asked of).
  const locked = rules.length === 0 ? null : lockedRoomsOf(rules, [room], subjectId, needs);
  return locked !== null && !locked.has(room.id) ? 'LOCK' : null;
}

/** What a room is asked of: the lesson's post, its other classes and the pupils named on it. */
export type RoomBrick = { academicYearId: string; studentGroupId: string; subjectId: string; roomId: string; extraGroupIds?: readonly string[]; studentIds?: readonly string[] };

/** The rooms a lay found allowed in a transaction, by what was asked (`roomWasAllowed`). */
const ALLOWED = new WeakMap<object, Set<string>>();
const askedKey = (brick: RoomBrick): string =>
  [brick.academicYearId, brick.studentGroupId, brick.subjectId, brick.roomId, [...(brick.extraGroupIds ?? [])].sort().join(','), [...(brick.studentIds ?? [])].sort().join(',')].join('|');

/**
 * Whether a lay in this transaction has asked this very question and found the room allowed: the write a lay opens warns of a room the generator would not use, and a room that the
 * lay has just let through is not one, so the warning reads nothing (g771 L7). Nothing else records or asks it, so a hand edit finds nothing here and reads as it always did.
 */
export function roomWasAllowed(tx: object, brick: RoomBrick): boolean {
  return ALLOWED.get(tx)?.has(askedKey(brick)) ?? false;
}

/** Why the generator would not use the room (`roomRefusalOf`), or null when it would. A lay says only the reason. */
export async function layRoomRefusal(tx: PrismaClient, user: AuthenticatedUser, brick: RoomBrick, locks?: readonly RoomLockRule[]): Promise<LayRoomReason | null> {
  const refusal = await roomRefusalOf(tx, user, brick, locks ? { locks } : {});
  if (refusal === null) (ALLOWED.get(tx) ?? ALLOWED.set(tx, new Set()).get(tx)!).add(askedKey(brick));
  return refusal?.reason ?? null;
}
