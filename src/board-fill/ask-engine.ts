import type { AiEngineConflictDetail } from '../optimization/interfaces/ai-engine-payload.interface';
import { type AskedBrick, type HeldLesson, type PinPlan } from './ask-pins';

/*
 * FRÅGA MOTORN (E7b): reading the engine's answer, the pure half. The question is asked in ask-pins.ts and the wire is the service's.
 *
 * Three outcomes, and a fourth thing that is not one:
 *   LAID        the engine laid every brick asked about, and the lessons that stand stand where they did (OPTIMAL or FEASIBLE).
 *   IMPOSSIBLE  the engine PROVED that the bricks cannot be laid with the rest where it stands (INFEASIBLE), and names the lessons in the way: the pins its proof meets.
 *   UNDECIDED   the engine ran out of time (TIMEOUT). Nothing is proved either way, and it is never said as "går inte".
 *   (a refusal) the engine's answer did not hold: a lesson that stands is not where it stood, or a brick was given no place. That is a fault of the engine or of the question, and no proposal is made of it.
 */

export const ASK_OUTCOMES = ['LAID', 'IMPOSSIBLE', 'UNDECIDED'] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];

/** A lesson of the engine's answer in the question's own ids (the requirement's anonymous id, the room's real id or null). */
export interface AnswerLesson {
  requirementId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  roomId: string | null;
}

export interface LaidByEngine {
  key: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  roomId: string | null;
}

export interface ReadAnswer {
  /** The bricks the engine laid, one place each. */
  laid: LaidByEngine[];
  /** What did not hold. Not empty: the answer is not a proposal. */
  faults: string[];
}

const clockMinutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const withSeconds = (clock: string): string => (clock.length === 5 ? `${clock}:00` : clock);
const timeKey = (lesson: { dayOfWeek: number; startTime: string; endTime: string }): string => `${lesson.dayOfWeek}|${withSeconds(lesson.startTime)}|${withSeconds(lesson.endTime)}`;

/**
 * The answer as what it says of the bricks. Per post: the lessons that stand are taken out of the engine's lessons (each must be there, once, where it stood: that is "the rest is
 * held", and the engine is held to it here as well as in its model), and what is left is the bricks' places. A brick is given a place of its own length; bricks of one post and one
 * length are told apart by their keys, and the places by day and start, so that the same answer gives the same bricks the same places.
 */
export function readAnswer(plan: PinPlan, bricks: readonly AskedBrick[], answer: readonly AnswerLesson[]): ReadAnswer {
  const faults: string[] = [];
  const laid: LaidByEngine[] = [];
  const byRequirement = new Map<string, AnswerLesson[]>();
  for (const lesson of answer) byRequirement.set(lesson.requirementId, [...(byRequirement.get(lesson.requirementId) ?? []), lesson]);

  const asked = bricks.filter((brick) => plan.placeOf.has(brick.key));
  for (const requirement of plan.requirements) {
    const lessons = [...(byRequirement.get(requirement.id) ?? [])];
    // The lessons that stand, taken out one by one.
    for (const pin of requirement.pinnedLessons ?? []) {
      if (pin === null) continue;
      const at = lessons.findIndex((lesson) => timeKey(lesson) === timeKey(pin));
      if (at < 0) faults.push(`HELD_LESSON_MOVED:${requirement.id}:${timeKey(pin)}`);
      else lessons.splice(at, 1);
    }
    const mine = asked.filter((brick) => plan.placeOf.get(brick.key)!.requirementId === requirement.id).sort((a, b) => a.key.localeCompare(b.key));
    const places = [...lessons].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
    for (const brick of mine) {
      const at = places.findIndex((lesson) => clockMinutes(lesson.endTime) - clockMinutes(lesson.startTime) === brick.minutes);
      if (at < 0) {
        faults.push(`BRICK_WITHOUT_PLACE:${brick.key}`);
        continue;
      }
      const place = places.splice(at, 1)[0]!;
      laid.push({ key: brick.key, dayOfWeek: place.dayOfWeek, startMinutes: clockMinutes(place.startTime), endMinutes: clockMinutes(place.endTime), roomId: place.roomId });
    }
    if (places.length > 0) faults.push(`LESSON_NOT_ASKED:${requirement.id}:${places.length}`);
  }
  for (const [requirementId] of byRequirement) if (!plan.requirements.some((requirement) => requirement.id === requirementId)) faults.push(`REQUIREMENT_NOT_ASKED:${requirementId}`);
  return { laid, faults };
}

/** The codes under which the engine names a pinned lesson it met in a proof (optimization-engine/app/solver/pins.py: Pin.line). */
export const PIN_LINE_CODES: readonly string[] = ['PLACED_LESSON_IN_THE_WAY', 'PLACED_LESSON_IN_THE_WAY_ANY_ROOM'];

/**
 * A lesson that stands, named by the proof: which of the question's held lessons it is. A brick the question holds where a proposal put it (`hold`) is held as a lesson is, and is named
 * by its key: `lessonId` is null and `brickKey` says which.
 */
export interface Blocker {
  lessonId: string | null;
  brickKey?: string;
  requirementId: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
}

/**
 * The lessons the engine's proof names, as the held lessons they are: a line of a pinned lesson says its post, its day and its clock (`where_params`), which is how the lesson is found
 * among those held (by post, day and start; two held lessons of one post never start together, a pin of one place each). A line that names no held lesson is not a blocker and is
 * left to the reader as the engine's own sentence.
 */
export function blockersOf(conflicts: readonly Pick<AiEngineConflictDetail, 'code' | 'params'>[], held: ReadonlyArray<HeldLesson & { lessonId: string | null; brickKey?: string }>): { blockers: Blocker[]; other: number } {
  const blockers: Blocker[] = [];
  let other = 0;
  const seen = new Set<string>();
  for (const line of conflicts) {
    if (!PIN_LINE_CODES.includes(line.code)) {
      other += 1;
      continue;
    }
    const params = (line.params ?? {}) as Record<string, unknown>;
    const requirementId = typeof params['requirement'] === 'string' ? params['requirement'] : null;
    const day = Number(params['day']);
    const start = typeof params['start'] === 'string' ? params['start'] : null;
    const lesson = held.find((entry) => entry.requirementId === requirementId && entry.dayOfWeek === day && start !== null && entry.startTime.slice(0, 5) === start.slice(0, 5));
    const name = lesson ? (lesson.lessonId ?? `brick:${lesson.brickKey ?? ''}`) : null;
    if (!lesson || name === null || seen.has(name)) continue;
    seen.add(name);
    blockers.push({
      lessonId: lesson.lessonId,
      ...(lesson.brickKey !== undefined ? { brickKey: lesson.brickKey } : {}),
      requirementId: lesson.requirementId,
      dayOfWeek: lesson.dayOfWeek,
      startMinutes: clockMinutes(lesson.startTime),
      endMinutes: clockMinutes(lesson.endTime),
    });
  }
  return { blockers, other };
}
