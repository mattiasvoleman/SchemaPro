import { HttpException, HttpStatus, Logger } from '@nestjs/common';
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

/**
 * The request: the prepared week with the school's saved rules, the posts and the rooms in the order of the school's own ids. The payload's ids are new on every request and the database keeps no
 * order, and the engine's choices follow the order it is sent (which lessons a step frees, which free room a lesson gets).
 */
export function layWhatFitsRequest(prepared: PreparedSchedule): LayRequest {
  const inSchoolOrder = <T extends { id: string }>(rows: readonly T[], anonMap: ReadonlyMap<string, string>): T[] => {
    const real = reversed(anonMap);
    return [...rows].sort((a, b) => (real.get(a.id) ?? a.id).localeCompare(real.get(b.id) ?? b.id));
  };
  return {
    ...prepared.payload,
    requirements: inSchoolOrder(prepared.payload.requirements, prepared.anonMaps.requirementAnonMap),
    rooms: inSchoolOrder(prepared.payload.rooms, prepared.anonMaps.roomAnonMap),
    ...(prepared.storedRules ? { rules: prepared.storedRules } : {}),
    search: { ...LAY_WHAT_FITS_SEARCH },
    deadlineSeconds: deadlineSecondsOf(LAY_WHAT_FITS_WAIT_MS),
  };
}

function notOfThisWeek(what: string): HttpException {
  logger.error(`Lay what fits: the engine's answer is not one to this week (${what}).`);
  return new HttpException({ message: 'The AI engine returned an error.', code: ENGINE_UNAVAILABLE_CODE }, HttpStatus.BAD_GATEWAY);
}

/** The answer in the school's ids, with the mirrored posts' lessons written as Generera writes them. */
export function layWhatFitsAnswer(prepared: PreparedSchedule, response: AiEngineLayResponse): LayWhatFitsAnswer {
  if (typeof response?.approved !== 'boolean') throw notOfThisWeek('approved');
  if (!response.approved) return { approved: false, codes: response.codes ?? [], steps: response.rounds };
  if (!LAY_ENDED.includes(response.ended)) throw notOfThisWeek('ended');
  if (!Array.isArray(response.lessons) || !Array.isArray(response.leftOut)) throw notOfThisWeek('lessons');

  const { requirementAnonMap, roomAnonMap } = prepared.anonMaps;
  const resolved = resolveLessons(response.lessons, requirementAnonMap, roomAnonMap, prepared.splitLessons);
  const lessons = mirrorLessons(resolved, prepared.mirrors).map((lesson) => {
    const { requirementId, roomId } = lesson;
    if (requirementId === null || roomId === null) throw notOfThisWeek('a lesson of no post or no room');
    return { ...lesson, requirementId, roomId };
  });
  const realRequirement = reversed(requirementAnonMap);
  const leftOut = response.leftOut.map((left) => {
    const requirementId = realRequirement.get(left.requirementId);
    if (requirementId === undefined) throw notOfThisWeek('a post left out that was not sent');
    return { requirementId, lessons: left.lessons };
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
