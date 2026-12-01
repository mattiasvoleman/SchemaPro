import type { AnonymousPinnedLesson, AnonymousRequirement } from '../optimization/interfaces/ai-engine-payload.interface';

/*
 * FRÅGA MOTORN (E7b): the week as the question to the engine is asked of it, "can these bricks be laid with everything else where it stands".
 *
 * The payload Generera sends has every post asking for ALL its lessons, the lessons that stand and the ones that are missing alike: Generera lays the week again. The question is
 * the same week with the lessons that stand HELD (`pinnedLessons`, the engine's STAY: a lesson of the post that keeps its rules, its room choice and its place in the post's count,
 * and whose start is fixed; never `fixedLessons`, which is a lock and which the engine refuses outright when it leaves a class no lunch) and with the selected bricks as the places
 * left open. Everything the school asked for beyond the selection is not asked: a brick that is not selected is a place the post does not have, in the question, so that the engine
 * is not asked to lay what the school did not ask about, and its time goes to the bricks it was asked about.
 *
 * WHAT THIS FILE IS. The one pure half, with no database and no engine: the requirements as the question sends them, and what could not be held. The reads that find the lessons that
 * stand, and the wire, are in board-fill.service.ts and optimization-proxy.service.ts.
 *
 * THE PLACES. A requirement's lessons are, to the engine, a list longest first (`lesson_minutes()`), and a pin is one place of the list: `pinnedLessons[k]` is the place of lesson k,
 * null for a lesson the engine lays, and its `endTime` is a check that it is the start plus that lesson's length. A lesson that stands is given a place of ITS length; a brick, a place
 * of the length it has. A place no lesson that stands and no selected brick has is taken out of the list (`lessonsPerWeek` is the list's length). A lesson of a post that cannot be
 * given a place (the week has no lesson of that length left, or the post is one the places of which the engine tells by teacher or by a pin of the school's own: the posts of delade
 * lektioner and the förläggningar) is not held, and a question about a week with such a lesson is not asked: the engine would lay it again, wherever it liked, and the answer would not be
 * to the question that was put (`unheld`).
 */

/** A lesson that stands, as the engine's request names it: the post it is a lesson of, and where. Times are HH:MM:SS. */
export interface HeldLesson {
  requirementId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  /** The room's anonymous id, or null when the lesson has none (the engine then chooses it). */
  roomId: string | null;
}

/** A brick the question is about. */
export interface AskedBrick {
  /** The brick's own name (the tray's postId|teacherId|minutes|nth). */
  key: string;
  requirementId: string;
  minutes: number;
}

export type UnheldReason =
  /** The post has no place of this length left: the week asks the post for other lessons than the ones that stand. */
  | 'NO_PLACE'
  /** The post's places are told apart by teacher (delade lektioner) or by pins of the school's own: a place here cannot be told from another. */
  | 'POST_WITH_OWN_PLACES';

export interface PinPlan {
  /** The requirements as the question sends them: held lessons pinned, selected bricks open, every other place taken out; a post with no place left is out. */
  requirements: AnonymousRequirement[];
  /** The lessons that stand that could not be held. Not empty: the question is not asked. */
  unheld: Array<{ lesson: HeldLesson; reason: UnheldReason }>;
  /** The bricks that could not be given a place. Not empty: they are named in the answer as left over, and the others are asked. */
  unplaceable: Array<{ brick: AskedBrick; reason: UnheldReason }>;
  /** For each brick that was given a place: its post and the place in the post's list, which is how the engine's answer is read. */
  placeOf: Map<string, { requirementId: string; index: number }>;
  /** How many lessons that stand are held, and how many bricks are asked about. */
  held: number;
  asked: number;
}

const clockMinutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const lengthOf = (lesson: { startTime: string; endTime: string }): number => clockMinutes(lesson.endTime) - clockMinutes(lesson.startTime);

/** The lessons of a requirement as the engine counts them: one length each, longest first (`lesson_minutes()`). */
export function lessonMinutesOf(requirement: Pick<AnonymousRequirement, 'lessonsPerWeek' | 'minutesPerLesson' | 'lessonLengths'>): number[] {
  if (requirement.lessonLengths === undefined) return Array.from({ length: requirement.lessonsPerWeek }, () => requirement.minutesPerLesson);
  return [...requirement.lessonLengths].sort((a, b) => b - a);
}

const withSeconds = (clock: string): string => (clock.length === 5 ? `${clock}:00` : clock);

export function pinPlanOf(requirements: readonly AnonymousRequirement[], held: readonly HeldLesson[], asked: readonly AskedBrick[]): PinPlan {
  const heldBy = new Map<string, HeldLesson[]>();
  for (const lesson of held) heldBy.set(lesson.requirementId, [...(heldBy.get(lesson.requirementId) ?? []), lesson]);
  const askedBy = new Map<string, AskedBrick[]>();
  for (const brick of asked) askedBy.set(brick.requirementId, [...(askedBy.get(brick.requirementId) ?? []), brick]);

  const known = new Set(requirements.map((requirement) => requirement.id));
  const plan: PinPlan = { requirements: [], unheld: [], unplaceable: [], placeOf: new Map(), held: 0, asked: 0 };
  // A lesson or a brick of a post the week does not send (a post that is all locked, or that mirrors another's times) has no place to be given.
  for (const lesson of held) if (!known.has(lesson.requirementId)) plan.unheld.push({ lesson, reason: 'NO_PLACE' });
  for (const brick of asked) if (!known.has(brick.requirementId)) plan.unplaceable.push({ brick, reason: 'NO_PLACE' });

  for (const requirement of requirements) {
    const standing = heldBy.get(requirement.id) ?? [];
    const open = askedBy.get(requirement.id) ?? [];
    if (standing.length === 0 && open.length === 0) continue;

    // The places the engine tells apart by something more than the length are not places a lesson can be given by its length.
    if (requirement.lessonTeacherIds !== undefined || requirement.pinnedLessons !== undefined) {
      for (const lesson of standing) plan.unheld.push({ lesson, reason: 'POST_WITH_OWN_PLACES' });
      for (const brick of open) plan.unplaceable.push({ brick, reason: 'POST_WITH_OWN_PLACES' });
      continue;
    }

    const places = lessonMinutesOf(requirement);
    const taken: Array<{ held: HeldLesson } | { brick: AskedBrick } | null> = places.map(() => null);
    const placeOfLength = (minutes: number): number => places.findIndex((length, index) => length === minutes && taken[index] === null);
    for (const lesson of standing) {
      const index = placeOfLength(lengthOf(lesson));
      if (index < 0) plan.unheld.push({ lesson, reason: 'NO_PLACE' });
      else taken[index] = { held: lesson };
    }
    for (const brick of open) {
      const index = placeOfLength(brick.minutes);
      if (index < 0) plan.unplaceable.push({ brick, reason: 'NO_PLACE' });
      else taken[index] = { brick };
    }

    // The list the question sends: the places something stands in or is asked about, in the order they had.
    const kept = taken.flatMap((entry, index) => (entry === null ? [] : [{ entry, minutes: places[index]! }]));
    if (kept.length === 0) continue;
    for (const [position, { entry }] of kept.entries()) {
      if ('brick' in entry) plan.placeOf.set(entry.brick.key, { requirementId: requirement.id, index: position });
    }
    const lengths = kept.map((item) => item.minutes);
    const uniform = lengths.every((length) => length === lengths[0]);
    const pins: Array<AnonymousPinnedLesson | null> = kept.map(({ entry }) =>
      'held' in entry
        ? {
            dayOfWeek: entry.held.dayOfWeek as AnonymousPinnedLesson['dayOfWeek'],
            startTime: withSeconds(entry.held.startTime),
            endTime: withSeconds(entry.held.endTime),
            ...(entry.held.roomId !== null ? { roomId: entry.held.roomId } : {}),
          }
        : null,
    );
    const { lessonLengths: _lengths, pinnedLessons: _pins, ...rest } = requirement;
    plan.requirements.push({
      ...rest,
      lessonsPerWeek: kept.length,
      minutesPerLesson: lengths[0]!,
      ...(uniform ? {} : { lessonLengths: lengths }),
      ...(pins.some((pin) => pin !== null) ? { pinnedLessons: pins } : {}),
    });
    plan.held += kept.filter(({ entry }) => 'held' in entry).length;
    plan.asked += kept.filter(({ entry }) => 'brick' in entry).length;
  }
  // A block is posts that stand at the same times. With one post of it left in the question there is nothing for it to stand at the same times as, and the engine takes a block of
  // one to be a mistake: the post is sent without it.
  const membersOf = new Map<string, number>();
  for (const requirement of plan.requirements) if (requirement.blockId !== undefined) membersOf.set(requirement.blockId, (membersOf.get(requirement.blockId) ?? 0) + 1);
  plan.requirements = plan.requirements.map((requirement) => {
    if (requirement.blockId === undefined || (membersOf.get(requirement.blockId) ?? 0) >= 2) return requirement;
    const { blockId: _block, ...alone } = requirement;
    return alone;
  });
  return plan;
}
