import { requirementName } from '../common/requirement-name';

/**
 * ROOM_KIND_MISMATCH: a hand edit that gives a lesson a room of another kind than its subject demands (E18c).
 *
 * The judge asks no kind of room, and a hand edit is free to choose one: a schemaläggare may put Idrott in a classroom for a theory lesson on purpose, and a room the
 * school has none of the right kind of is not a reason to leave the lesson without a room. What every road that CHOOSES a room asks (the planner, a lay, a chain, Gör
 * plats: `roomAllowed`) is not asked of a hand, and a hand that does it was told nothing: the room is saved, and the generator's rule is not the question until Generera. It is a WARNING beside the saved lesson, never a refusal, in the shape of the hand
 * edit's other warnings: a code of the engine catalogue (app/messages.py) and flat params that name a lesson and a room and never a person.
 *
 * What the engine does with such a lesson is nothing: a locked lesson is a FixedLesson, which blocks its room whatever the room is (the engine does not ask `_room_allowed`
 * of it), so Generera keeps it where it stands and says nothing; an unlocked one the engine places gets a room of the right kind. The sentence says so.
 */
export const ROOM_KIND_MISMATCH = 'ROOM_KIND_MISMATCH';

export interface RoomKindWarning {
  code: typeof ROOM_KIND_MISMATCH;
  params: {
    /** The lesson's post, as the other warnings call it: "Idrott för 7A". */
    requirement: string;
    /** The room the edit gave it. */
    room: string;
    /** The kind of room the subject demands. */
    kind: string;
  };
}

/** The facts of the room the lesson was given and of the kind its subject demands, as one read has them. */
export interface RoomKindFacts {
  subjectName: string;
  groupName: string | null;
  /** The kind of room the subject demands (`Subject.requiredRoomTypeId`), and what the school calls it. */
  requiredRoomTypeId: string | null;
  requiredKindName: string | null;
  roomName: string;
  roomTypeId: string | null;
}

/** The warning for a lesson in a room, or null when its subject demands no kind or the room is of it. */
export function roomKindWarning(facts: RoomKindFacts): RoomKindWarning | null {
  if (facts.requiredRoomTypeId === null || facts.roomTypeId === facts.requiredRoomTypeId) return null;
  return {
    code: ROOM_KIND_MISMATCH,
    params: { requirement: requirementName(facts.subjectName, facts.groupName), room: facts.roomName, kind: facts.requiredKindName ?? '' },
  };
}
