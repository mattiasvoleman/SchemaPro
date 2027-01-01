import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import { canonicalJson } from './candidate-basis';
import { deadlineSecondsOf } from './engine-timing';
import type {
  AiEngineLesson,
  AiEngineScheduleRequest,
  SearchOptions,
} from './interfaces/ai-engine-payload.interface';
import {
  resolveLessons,
  type OptimizationProxyService,
  type PreparedSchedule,
} from './optimization-proxy.service';
import { ENGINE_UNAVAILABLE_CODE } from './run-failure';
import { mirrorLessons } from './same-times';

/*
 * LAY WHAT FITS (M15 B): the engine is asked to lay as many of a week's lessons as go (optimization-engine/app/api/v1/lay_what_fits.py, DEPLOYMENT §35.27). The week is the one Generera builds
 * (OptimizationProxyService.prepareSchedule), where what already stands is sent as fixed lessons. It reads and writes nothing itself.
 */

export const LAY_WHAT_FITS_PATH = '/api/v1/lay-what-fits';

/** How the engine is asked to search: its clock in seconds, its workers and the seed, all said. */
export const LAY_WHAT_FITS_SEARCH = { maxSeconds: 180, workers: 8, seed: 0 } satisfies SearchOptions;

/** This call's whole wait: the run's clock, what the engine keeps around it (30 s) and the road. */
export const LAY_WHAT_FITS_WAIT_MS = 220_000;

/** Why a search ended. Only ALL_LAID and ROUNDS say that what is left out found no place. */
export const LAY_ENDED = ['ALL_LAID', 'ROUNDS', 'CLOCK', 'STOPPED'] as const;
export type LayEnded = (typeof LAY_ENDED)[number];

/** app/schemas/lay_what_fits.py */
export interface AiEngineLayResponse {
  requestId: string;
  approved: boolean;
  lessons: AiEngineLesson[];
  leftOut: { requirementId: string; lessons: number }[];
  codes: string[];
  rounds: number;
  phases: number;
  ended: LayEnded;
  elapsedMs: number;
}

/** A lesson the engine laid, in the school's own ids. The engine lays none without a room. */
export interface LaidLesson {
  requirementId: string;
  roomId: string;
  dayOfWeek: AiEngineLesson['dayOfWeek'];
  startTime: string;
  endTime: string;
  teacherId?: string | null;
}

/**
 * The engine's answer. Only an approved one has lessons, and only of an approved one does `ended` say anything: one the engine did not accept with every lesson pinned leaves all of them out,
 * however its search ended.
 */
export type LayWhatFitsAnswer =
  | { approved: true; lessons: LaidLesson[]; leftOut: { requirementId: string; lessons: number }[]; ended: LayEnded; steps: number }
  | { approved: false; codes: string[]; steps: number };

type LayRequest = AiEngineScheduleRequest & { deadlineSeconds: number };

const logger = new Logger('LayWhatFits');

function reversed(map: ReadonlyMap<string, string>): Map<string, string> {
  return new Map([...map].map(([realId, anonId]) => [anonId, realId]));
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Lists of a row that are sets: the ids in them have no order of their own. A list whose places mean something (periods, lesson lengths and their teachers, pins) is not among them. */
const ID_SETS = new Set(['extraGroupIds', 'pupilGroupIds', 'roomIds', 'groupIds', 'fixedLessonIds']);

/**
 * THE SCHOOL'S OWN ORDER. The payload's ids are new on every request and the database keeps no order, and the engine's choices follow the order it is sent (which lessons a step frees, which
 * free room a lesson gets). The posts and the rooms go by the school's ids; every other list, and every set of ids inside a row, by what it says once its ids are turned back. Two equal
 * questions are then the same request but for the ids.
 */
function inSchoolOrder(prepared: PreparedSchedule): PreparedSchedule['payload'] {
  const real = new Map<string, string>();
  for (const map of prepared.idMaps) for (const [realId, anonId] of map) real.set(anonId, realId);
  const realOf = (id: string): string => real.get(id) ?? id;
  const named = (value: unknown): unknown => {
    if (typeof value === 'string') return realOf(value);
    if (Array.isArray(value)) return value.map(named);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, named(entry)]));
  };
  const sorted = <T>(rows: readonly T[]): T[] =>
    rows
      .map((row) => [canonicalJson(named(row)), row] as const)
      .sort(([a], [b]) => byText(a, b))
      .map(([, row]) => row);
  const byId = <T extends { id: string }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => byText(realOf(a.id), realOf(b.id)));
  const setsSorted = <T>(row: T): T =>
    Object.fromEntries(
      Object.entries(row as Record<string, unknown>).map(([key, value]) => [
        key,
        ID_SETS.has(key) && Array.isArray(value) ? [...(value as string[])].sort((a, b) => byText(realOf(a), realOf(b))) : value,
      ]),
    ) as T;
  const rows = <T>(list: readonly T[] | undefined): T[] => sorted((list ?? []).map(setsSorted));

  const { payload } = prepared;
  const listed = <Key extends keyof typeof payload>(key: Key) =>
    Array.isArray(payload[key]) ? { [key]: rows(payload[key] as unknown[]) } : {};
  return {
    ...payload,
    requirements: byId(payload.requirements),
    rooms: byId(payload.rooms),
    ...listed('constraints'),
    ...listed('frameTimes'),
    ...listed('lunchServings'),
    ...listed('lunchPlacements'),
    ...listed('rasts'),
    ...listed('roomPreferences'),
    ...listed('teacherWorkRules'),
    ...listed('teacherDayLimits'),
    ...listed('fixedLessons'),
    ...listed('groups'),
    ...listed('previousLessons'),
    ...listed('startLessons'),
    ...listed('siteTravelTimes'),
    // A pair says the same either way round.
    ...(payload.groupConflicts
      ? { groupConflicts: sorted(payload.groupConflicts.map((pair) => [...pair].sort((a, b) => byText(realOf(a), realOf(b))) as [string, string])) }
      : {}),
    ...(payload.pupilGaps ? { pupilGaps: { ...payload.pupilGaps, cohorts: rows(payload.pupilGaps.cohorts), ...(payload.pupilGaps.fixedMargins ? { fixedMargins: rows(payload.pupilGaps.fixedMargins) } : {}) } } : {}),
    ...(payload.placements ? { placements: { lessons: rows(payload.placements.lessons), requirements: byId(payload.placements.requirements) } } : {}),
    ...(payload.placementRules?.subjectEdges
      ? { placementRules: { ...payload.placementRules, subjectEdges: { ...payload.placementRules.subjectEdges, subjects: rows(payload.placementRules.subjectEdges.subjects) } } }
      : {}),
  } as PreparedSchedule['payload'];
}

/** The request: the prepared week in the school's own order, with the school's saved rules. */
export function layWhatFitsRequest(prepared: PreparedSchedule): LayRequest {
  return {
    ...inSchoolOrder(prepared),
    ...(prepared.storedRules ? { rules: prepared.storedRules } : {}),
    search: { ...LAY_WHAT_FITS_SEARCH },
    deadlineSeconds: deadlineSecondsOf(LAY_WHAT_FITS_WAIT_MS),
  };
}

function notOfThisWeek(what: string): HttpException {
  logger.error(`Lay what fits: the engine's answer is not one to this week (${what}).`);
  return new HttpException({ message: 'The AI engine returned an error.', code: ENGINE_UNAVAILABLE_CODE }, HttpStatus.BAD_GATEWAY);
}

/**
 * The answer is one to the demand that was sent: every post's lessons laid and left out are together what it asked for, no lesson and no post twice, no count below nothing. An answer
 * that is not says nothing about this week.
 */
function checkDemand(prepared: PreparedSchedule, response: AiEngineLayResponse): void {
  const left = new Map<string, number>();
  for (const entry of response.leftOut) {
    if (left.has(entry.requirementId) || !Number.isInteger(entry.lessons) || entry.lessons < 0) throw notOfThisWeek('a count of what was left out');
    left.set(entry.requirementId, entry.lessons);
  }
  const laid = new Map<string, number>();
  const times = new Set<string>();
  for (const lesson of response.lessons) {
    const id = lesson.requirementId as string;
    const time = `${id}|${lesson.dayOfWeek}|${lesson.startTime}`;
    if (times.has(time)) throw notOfThisWeek('one lesson twice');
    times.add(time);
    laid.set(id, (laid.get(id) ?? 0) + 1);
  }
  const sent = new Map(prepared.payload.requirements.map((requirement) => [requirement.id, requirement.lessonsPerWeek]));
  if ([...laid.keys(), ...left.keys()].some((id) => !sent.has(id))) throw notOfThisWeek('a post that was not sent');
  if ([...sent].some(([id, lessons]) => (laid.get(id) ?? 0) + (left.get(id) ?? 0) !== lessons)) throw notOfThisWeek('not the lessons that were asked for');
}

/** The answer in the school's ids, with the mirrored posts' lessons written as Generera writes them. */
export function layWhatFitsAnswer(prepared: PreparedSchedule, response: AiEngineLayResponse): LayWhatFitsAnswer {
  if (typeof response?.approved !== 'boolean') throw notOfThisWeek('approved');
  if (!response.approved) return { approved: false, codes: response.codes ?? [], steps: response.rounds };
  if (!LAY_ENDED.includes(response.ended)) throw notOfThisWeek('ended');
  if (!Array.isArray(response.lessons) || !Array.isArray(response.leftOut)) throw notOfThisWeek('lessons');
  checkDemand(prepared, response);

  const { requirementAnonMap, roomAnonMap } = prepared.anonMaps;
  const resolved = resolveLessons(response.lessons, requirementAnonMap, roomAnonMap, prepared.splitLessons);
  const lessons = mirrorLessons(resolved, prepared.mirrors).map((lesson) => {
    const { requirementId, roomId } = lesson;
    if (requirementId === null || roomId === null) throw notOfThisWeek('a lesson of no post or no room');
    return { ...lesson, requirementId, roomId };
  });
  const realRequirement = reversed(requirementAnonMap);
  const leftOut = response.leftOut.flatMap((left) => {
    const requirementId = realRequirement.get(left.requirementId);
    if (requirementId === undefined) throw notOfThisWeek('a post left out that was not sent');
    // A post written on this one's times is short by the same lessons.
    const followers = prepared.mirrors.filter((mirror) => mirror.leaderId === requirementId).map((mirror) => mirror.followerId);
    return [requirementId, ...followers].map((id) => ({ requirementId: id, lessons: left.lessons }));
  });
  return { approved: true, lessons, leftOut, ended: response.ended, steps: response.rounds };
}

/**
 * Ask the engine. `signal` aborts the call when whoever it is made for says stop: the connection is closed, which the engine reads and stops its search by. A refusal, an engine that does not have the
 * route and one that cannot be reached are thrown as every engine call throws them (callAiEngine).
 */
export async function askLayWhatFits(
  proxy: Pick<OptimizationProxyService, 'callAiEngine'>,
  prepared: PreparedSchedule,
  options: { signal?: AbortSignal } = {},
): Promise<LayWhatFitsAnswer> {
  if (prepared.payload.requirements.length === 0) return { approved: true, lessons: [], leftOut: [], ended: 'ALL_LAID', steps: 0 };
  const started = Date.now();
  const response = await proxy.callAiEngine<AiEngineLayResponse>(LAY_WHAT_FITS_PATH, layWhatFitsRequest(prepared), prepared.anonMaps, {
    timeoutMs: LAY_WHAT_FITS_WAIT_MS,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const answer = layWhatFitsAnswer(prepared, response);
  logger.log(
    `Lay what fits answered [requestId=${prepared.requestId}, approved=${answer.approved}, steps=${answer.steps}, ` +
      (answer.approved ? `ended=${answer.ended}, lessons=${answer.lessons.length}, ` : `codes=${answer.codes.join(',')}, `) +
      `ms=${Date.now() - started}]`,
  );
  return answer;
}
