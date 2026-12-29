import type { SwapUnit } from './swap-types';

/**
 * A unit that stands at the time Gör plats was asked about, as the answer names it (E20, g768 M1, M2).
 *
 * A unit is a lesson and the ones that stand beside it and go with it (a block, a half class, a replacing group), and the list shows the first member. `isLocked` is whether any member is: it
 * is what stops the search (`LOCKED_IN_THE_WAY`). What the button *Lämna de låsta till motorn* hands over is smaller than the unit, and the answer says which lessons it is:
 *
 *   `lockedLessonIds`      the members that are locked (a lesson from a förläggning is locked here as in every swap: the next Generera puts it back)
 *   `releasableLessonIds`  those of them that *Lås upp* gives to the engine (`releaseKeptReason`): not one a förläggning keeps, one with an exemption, one with another class or named pupils, or one of several that run their post's weeks between them
 *
 * A member that stands beside a locked one and is not locked itself is in neither list: it is not the school's to lose by a button that says "the locked lessons".
 */
export interface SwapBlocker {
  lessonIds: string[];
  subjectName: string;
  groupName: string;
  isLocked: boolean;
  lockedLessonIds: string[];
  releasableLessonIds: string[];
}

export function blockerOf(unit: SwapUnit): SwapBlocker {
  const locked = unit.members.filter((member) => member.isLocked);
  return {
    lessonIds: unit.members.map((member) => member.id),
    subjectName: unit.members[0]!.subjectName,
    groupName: unit.members[0]!.groupName,
    isLocked: unit.locked,
    lockedLessonIds: locked.map((member) => member.id),
    releasableLessonIds: locked.filter((member) => member.releaseKept === undefined).map((member) => member.id),
  };
}
