import { requirementName } from '../common/requirement-name';
import type { RoomRefusal } from '../board-tray/lay-room';

/**
 * A hand edit that gives a lesson a room the generator would not put it in (E18c, widened by g771 M1): the kind of room the subject demands, the seats the class needs, the years
 * the room is for, and the school's LOCK rules for the subject.
 *
 * The judge asks none of these, and a hand is free to choose the room: a schemaläggare may put Idrott in a classroom for a theory lesson on purpose, a class of thirty in a room
 * for twenty-four for a lesson that needs no chairs, and a room the school has none of the right kind of is not a reason to leave the lesson without a room. What every road that
 * CHOOSES a room asks (the planner, a lay, a chain, Gör plats: `roomAllowed` and the LOCK rules, in `layRoomRefusal`) is not asked of a hand, and a hand that does it was told
 * nothing: the room is saved, and the generator's rule is not the question until Generera. It is a WARNING beside the saved lesson, never a refusal, so it is no part of any
 * other warning's code: one code of the engine catalogue (app/messages.py) for each reason, and flat params that name a lesson and a room and never a person.
 *
 * What the engine does with such a lesson is nothing: a locked lesson is a `FixedLesson`, which blocks its room whatever the room is (the engine asks `_room_allowed` of no fixed
 * lesson), and a lesson the school laid itself, locked or not, is one Generera keeps (`isGenerated` is false: PRESERVED_FROM_REGENERATION), so Generera leaves it where it stands and
 * says nothing. One that is the engine's is given a room the rule allows. And a lesson that stays can make the next Generera impossible: its room is blocked for every other post,
 * and when it is the only room another post can use that post is refused (ROOM_NO_ROOM_OF_TYPE_FOR_REQUIREMENT), naming the other post and not this lesson. The sentences say all of it.
 */
export const ROOM_KIND_MISMATCH = 'ROOM_KIND_MISMATCH';
export const ROOM_TOO_SMALL = 'ROOM_TOO_SMALL';
export const ROOM_YEARS_NOT_ALLOWED = 'ROOM_YEARS_NOT_ALLOWED';
export const ROOM_LOCKED_BY_RULE = 'ROOM_LOCKED_BY_RULE';

/** The codes of the four reasons, by the reason `roomRefusalOf` gives. */
export const ROOM_WARNING_CODE = { TYPE: ROOM_KIND_MISMATCH, SEATS: ROOM_TOO_SMALL, YEARS: ROOM_YEARS_NOT_ALLOWED, LOCK: ROOM_LOCKED_BY_RULE } as const;

export type RoomWarning =
  | { code: typeof ROOM_KIND_MISMATCH; params: { requirement: string; room: string; kind: string } }
  | { code: typeof ROOM_TOO_SMALL; params: { requirement: string; room: string; seats: number; size: number } }
  | { code: typeof ROOM_YEARS_NOT_ALLOWED; params: { requirement: string; room: string; roomYears: string; lessonYears: string } }
  | { code: typeof ROOM_LOCKED_BY_RULE; params: { requirement: string; room: string } };

/** "4" for one year, "4–6" for a span: the years a lesson is for. */
const spanText = (min: number, max: number): string => (min === max ? String(min) : `${min}–${max}`);

/**
 * The warning for a room the generator would not use, from what `roomRefusalOf` found. `kindName` is what the school calls the kind of room the subject demands (read only when the
 * reason is TYPE: the only sentence that names it).
 */
export function roomWarning(refusal: RoomRefusal, kindName: string | null): RoomWarning {
  const requirement = requirementName(refusal.subjectName, refusal.groupName);
  const room = refusal.room.name;
  switch (refusal.reason) {
    case 'TYPE':
      return { code: ROOM_KIND_MISMATCH, params: { requirement, room, kind: kindName ?? '' } };
    case 'SEATS':
      return { code: ROOM_TOO_SMALL, params: { requirement, room, seats: refusal.room.capacity ?? 0, size: refusal.size } };
    case 'YEARS':
      return {
        code: ROOM_YEARS_NOT_ALLOWED,
        params: {
          requirement,
          room,
          // A room's span is stated in NIOARIG, 0 being förskoleklass; an end the room leaves open is the end of the scale.
          roomYears: spanText(refusal.room.minGradeLevel ?? 0, refusal.room.maxGradeLevel ?? 9),
          lessonYears: spanText(refusal.minGradeLevel ?? 0, refusal.maxGradeLevel ?? 9),
        },
      };
    case 'LOCK':
      return { code: ROOM_LOCKED_BY_RULE, params: { requirement, room } };
  }
}
