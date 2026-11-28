import type { PrismaClient } from '@prisma/client';
import type { RoomNeeds } from '../optimization/room-eligibility';
import type { RoomFact } from './possible-times';

/*
 * THE SCHOOL'S ROOM LOCKS (RoomPreference of kind LOCK), the half of the generator's rule for a room that `roomAllowed` leaves out.
 *
 * "The rooms the generator would put this lesson in" is two rules, not one: `roomAllowed` (the seats, the type the subject needs, the years the
 * room is fenced to: calendar/possible-times.ts) AND the school's LOCK rules, which say that a subject's lessons, in some years, may be in these
 * rooms and no others ("åk 4:s matte är i Optimisten 4"; scheduler_solver.py `resolve_room_locks`, folded into `_room_allowed` by `_lock_aware`).
 * The room optimisation keeps to both ("a lesson may only MOVE into a room the generator itself would have placed it in"). A room chosen for a
 * lesson by roomAllowed alone can be a room the generator would never use for it, and what writes it locks the lesson there.
 *
 * EVERY WAY TO A ROOM ASKS BOTH, and asks them here: E3's possible times and room chooser (possible-times.ts, room-choices.ts: `PossibleWorld.lockedRoomsOf`),
 * the swap search's other free room (swaps/swap-rooms.ts), a lay (board-tray/lay-room.ts) and so Ta in, and the fill's own choice of room
 * (board-fill/fill-plan.ts). None of them resolves the rules itself.
 *
 * This is the engine's own resolution, written once more here for the gateway: the locks that reach a lesson are those of its subject whose
 * years CONTAIN the lesson's whole span (a rule with no years reaches every year; a rule with years does not reach a group whose years are
 * unknown); the NARROWEST span wins; equally narrow rules are alternatives and their rooms UNION; a rule names either a room type (every room of
 * it) or rooms. No rule reaches: null, the lesson is not locked to any rooms.
 */

/** One RoomPreference of kind LOCK. */
export interface RoomLockRule {
  subjectId: string;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  roomTypeId: string | null;
  roomIds: readonly string[];
}

/** One more than the widest span there is (0-12), so that a rule without years loses every tie to a rule with some. */
const NO_SPAN = 14;

const widthOf = (rule: RoomLockRule): number => (rule.minGradeLevel === null || rule.maxGradeLevel === null ? NO_SPAN : rule.maxGradeLevel - rule.minGradeLevel + 1);

function reaches(rule: RoomLockRule, needs: Pick<RoomNeeds, 'minGradeLevel' | 'maxGradeLevel'>): boolean {
  if (rule.minGradeLevel === null || rule.maxGradeLevel === null) return true;
  if (needs.minGradeLevel === null || needs.maxGradeLevel === null) return false;
  return needs.minGradeLevel >= rule.minGradeLevel && needs.maxGradeLevel <= rule.maxGradeLevel;
}

/** The only rooms the school's LOCK rules let a lesson of this subject and these years stand in, or null when none reaches it. */
export function lockedRoomsOf(
  rules: readonly RoomLockRule[],
  rooms: readonly Pick<RoomFact, 'id' | 'roomTypeId'>[],
  subjectId: string,
  needs: Pick<RoomNeeds, 'minGradeLevel' | 'maxGradeLevel'>,
): ReadonlySet<string> | null {
  const reaching = rules.filter((rule) => rule.subjectId === subjectId && reaches(rule, needs));
  if (reaching.length === 0) return null;
  const narrowest = Math.min(...reaching.map(widthOf));
  const allowed = new Set<string>();
  for (const rule of reaching) {
    if (widthOf(rule) !== narrowest) continue;
    if (rule.roomTypeId !== null) {
      for (const room of rooms) if (room.roomTypeId === rule.roomTypeId) allowed.add(room.id);
    } else {
      for (const id of rule.roomIds) allowed.add(id);
    }
  }
  return allowed;
}

/**
 * The school's LOCK rules of rooms (RLS keeps it to the school; the rows belong to no year). The rules are read first and their rooms only when there are
 * rules: a relation read through `select` is a statement of its own under Prisma 7 and is sent for an empty set too (as readScopeVersions says), and most schools
 * have no LOCK rule, so a school without one costs ONE statement and one with rules TWO.
 *
 * Callers that ask many lessons read it once and pass the answer on: a Ta in of six hundred lessons reads it once and not six hundred times.
 */
export async function roomLockRulesOf(tx: PrismaClient, schoolId: string): Promise<RoomLockRule[]> {
  const rules = await tx.roomPreference.findMany({ where: { schoolId, kind: 'LOCK' }, select: { id: true, subjectId: true, minGradeLevel: true, maxGradeLevel: true, roomTypeId: true } });
  if (rules.length === 0) return [];
  const named = await tx.roomPreferenceRoom.findMany({ where: { schoolId, preferenceId: { in: rules.map((rule) => rule.id) } }, select: { preferenceId: true, roomId: true } });
  const roomsOf = new Map<string, string[]>();
  for (const entry of named) roomsOf.set(entry.preferenceId, [...(roomsOf.get(entry.preferenceId) ?? []), entry.roomId]);
  return rules.map((rule) => ({ subjectId: rule.subjectId, minGradeLevel: rule.minGradeLevel, maxGradeLevel: rule.maxGradeLevel, roomTypeId: rule.roomTypeId, roomIds: roomsOf.get(rule.id) ?? [] }));
}
