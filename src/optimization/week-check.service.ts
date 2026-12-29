import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import type {
  AiEngineConflictAnalysis,
  AiEngineScheduleRequest,
} from './interfaces/ai-engine-payload.interface';
import {
  WEEK_CHECK_SKIPPED,
  WEEK_CHECK_VERDICTS,
  type AiEngineWeekCheckResponse,
  type AiEngineWeekCheckYear,
  type OwnTeacherView,
  type WeekCheckSkipped,
  type WeekCheckView,
  type WeekCheckYear,
} from './interfaces/week-check.interface';
import { OptimizationProxyService, type AnonMaps } from './optimization-proxy.service';
import { conflictView, storedOf } from './stored-conflicts';
import { ACADEMIC_YEAR_NOT_FOUND } from '../common/problems';
import { ENGINE_UNAVAILABLE_CODE } from './run-failure';

/** The engine's quick checks on a week (optimization-engine/app/api/v1/week_check.py). */
export const WEEK_CHECK_PATH = '/api/v1/check-week';

/**
 * This call's whole wait for the engine. The check is the one thing the
 * engine answers in seconds, so it is not given Generera's minutes
 * (AI_ENGINE_TIMEOUT_MS): a check that has not answered in this long is
 * failing the one thing it is for, and the run beside it is not held for it.
 */
export const WEEK_CHECK_TIMEOUT_MS = 30_000;

/** The gateway's code for an engine that does not know the route yet. */
export const ENGINE_LACKS_WEEK_CHECK = 'ENGINE_LACKS_WEEK_CHECK';

/**
 * An engine older than Kontrollera veckan answers 404: the route is not there
 * (the request is the one Generera sends, so an older engine accepts it and
 * simply does not know where it was sent). The deploy order the contract
 * allows (the engine ships with the API, from the same merge) leaves minutes
 * in which a school meets one, and what it should read is that the function is
 * coming, not "The AI engine returned an error."
 */
export function engineLacksWeekCheck(): HttpException {
  return new HttpException(
    {
      message:
        'Schemamotorn är äldre än API:t och kan inte kontrollera veckan ännu. Försök igen om några minuter.',
      code: ENGINE_LACKS_WEEK_CHECK,
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/**
 * KONTROLLERA VECKAN: ask the engine what it can say about a week without
 * searching for a timetable, in seconds.
 *
 * THE WEEK IS BUILT BY GENERERA'S OWN FETCH (OptimizationProxyService.
 * prepareSchedule, the step a schemaförslag run shares), not a copy of it: the
 * request the engine is asked is the one a Generera would send, with the posts
 * put in the order of the school's own ids (see `check`), so the check says about
 * a week what a run would be told about it, with the same staffing pre-flight
 * and the same block judgement in front.
 *
 * WRITES NOTHING, and holds nothing: no job row, no lock, no transaction open
 * across the engine call (which is made outside it, as Generera's is). What
 * the fetch reads of a person's data (a post's days) it logs to the Läslogg as
 * Generera's does.
 *
 * AN `OK` IS NOT "A TIMETABLE EXISTS". The engine can prove a week impossible
 * and say that it is tight, never that it is possible; `skipped` says what did
 * not run.
 */
@Injectable()
export class WeekCheckService {
  private readonly logger = new Logger(WeekCheckService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly proxy: OptimizationProxyService,
  ) {}

  async check(academicYearId: string, user: AuthenticatedUser): Promise<WeekCheckView> {
    const requestId = randomUUID();
    const started = Date.now();
    this.logger.log(`Week check requested [requestId=${requestId}, academicYearId=${academicYearId}]`);

    const prepared = await this.prisma.withRls(user, async (tx) => {
      // A year the school has not got is a 404, as the other proposals say it
      // (room-optimization, staffing-proposal). The fetch reads such a year as
      // a week with nothing in it (rostersOfYear takes it for the current
      // one), and the check would answer 200 OK for an id that is no year of
      // this school: another school's, whose row RLS hides, answers as a
      // year that never existed.
      const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { id: true } });
      if (!year) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
      return this.proxy.prepareSchedule(tx, academicYearId, user, { requestId });
    });

    if (!prepared.ready) {
      // Two blocks on the same times that no longer fit together: the refusal
      // Generera throws, as its own 400 with the sentence's code and values.
      if (prepared.error) throw prepared.error;
      // A post without a teacher, or a block partly locked: Generera answers
      // these itself, before the engine is woken, and so does the check.
      this.logger.log(
        `Week check answered by the gateway's own pre-flight (${prepared.refusalCode}) [requestId=${requestId}]`,
      );
      return {
        verdict: 'IMPOSSIBLE',
        years: [],
        // Already realised: it is the answer triggerScheduling returns as it stands.
        conflicts: this.view(prepared.refusal.conflicts ?? null),
        skipped: [],
        elapsedMs: Date.now() - started,
        checkedBy: 'GATEWAY',
      };
    }

    // What the run would lay in full beside lessons it does not count: said with the engine's answer and without it.
    const beside = {
      ...(prepared.besidePosts.length > 0 ? { besidePosts: prepared.besidePosts } : {}),
      ...(prepared.overPosts.length > 0 ? { overPosts: prepared.overPosts } : {}),
      ...(prepared.otherTeacherPosts.length > 0 ? { otherTeacherPosts: prepared.otherTeacherPosts } : {}),
      // And which posts change teacher ahead: a run lays the weeks before the date with the teacher from it.
      ...(prepared.handovers.length > 0 ? { handovers: prepared.handovers } : {}),
    };

    // Every post hand-placed: Generera skips the engine and so does this. A
    // week with nothing to place has nothing to say.
    if (prepared.payload.requirements.length === 0) {
      return {
        verdict: 'OK',
        years: [],
        conflicts: null,
        skipped: ['ENGINE'],
        ...beside,
        elapsedMs: Date.now() - started,
        checkedBy: 'GATEWAY',
      };
    }

    // The school's saved lunch rules, as a Generera without rules of its own.
    // The posts in the order of the school's own ids: the payload's ids are new on every request and the database keeps no order, and the engine's list of
    // where a teacher of their own is needed is chosen in the order it is sent. The same school is then told the same posts.
    const realByAnon = new Map([...(prepared.anonMaps.requirementAnonMap ?? [])].map(([real, anon]) => [anon, real]));
    const payload: AiEngineScheduleRequest = {
      ...prepared.payload,
      requirements: [...prepared.payload.requirements].sort((a, b) => (realByAnon.get(a.id) ?? '').localeCompare(realByAnon.get(b.id) ?? '')),
      ...(prepared.storedRules ? { rules: prepared.storedRules } : {}),
    };

    let response: AiEngineWeekCheckResponse;
    try {
      response = await this.proxy.callAiEngine<AiEngineWeekCheckResponse>(
        WEEK_CHECK_PATH,
        payload,
        prepared.anonMaps,
        { timeoutMs: WEEK_CHECK_TIMEOUT_MS },
      );
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === HttpStatus.NOT_FOUND) {
        this.logger.warn(`AI engine predates the week check; ${WEEK_CHECK_PATH} answered 404.`);
        throw engineLacksWeekCheck();
      }
      throw error;
    }

    // A newer engine's verdict is one this gateway cannot say. Said as the
    // engine's failure rather than passed on to a screen with no sentence for it.
    if (!WEEK_CHECK_VERDICTS.includes(response.verdict)) {
      this.logger.error(`Week check: the engine answered a verdict this gateway does not know (${String(response.verdict)}).`);
      throw new HttpException({ message: 'The AI engine returned an error.', code: ENGINE_UNAVAILABLE_CODE }, HttpStatus.BAD_GATEWAY);
    }

    const view: WeekCheckView = {
      verdict: response.verdict,
      years: (response.years ?? []).map((year) => ({ ...yearOf(year), ...this.ownTeacherOf(year, prepared.anonMaps) })),
      conflicts: this.view(this.proxy.realiseConflicts(response.conflicts, prepared.anonMaps)),
      // Only what the web has a sentence for: a name a newer engine adds is
      // not a missing translation on a school's screen.
      skipped: (response.skipped ?? []).filter((name): name is WeekCheckSkipped =>
        (WEEK_CHECK_SKIPPED as readonly string[]).includes(name),
      ),
      ...beside,
      elapsedMs: Number.isFinite(response.elapsedMs) ? response.elapsedMs : Date.now() - started,
      checkedBy: 'ENGINE',
    };
    this.logger.log(
      `Week check complete [requestId=${requestId}, verdict=${view.verdict}, years=${view.years.length}, ` +
        `skipped=${view.skipped.join(',')}, ms=${Date.now() - started}]`,
    );
    return view;
  }

  /**
   * The year's shared teachers as the school's posts, field by field: the engine's ids are turned back into the posts' own ids and names, and an entry the maps
   * cannot name is left out. An empty list for a year with nothing shared, and no field at all from an engine that says nothing of it (one from before T1),
   * so that the web can tell "nobody shares" from "not asked".
   */
  private ownTeacherOf(year: AiEngineWeekCheckYear, maps: AnonMaps): { ownTeacher?: OwnTeacherView } {
    const shared = year.sharedTeachers;
    if (shared === undefined) return {};
    if (shared.length === 0) return { ownTeacher: { needed: 0, teachers: [] } };
    const needing = new Set(year.ownTeacherNeeded ?? []);
    const across = new Set(year.sharedAcrossYears ?? []);
    const within = new Set(year.sharedInYear ?? []);
    const posts = this.proxy.postsOf(shared.flat(), maps);
    const teachers = shared
      .map((ids) => ({
        posts: ids.flatMap((anon) => {
          const post = posts.get(anon);
          return post ? [{ ...post, needsOwn: needing.has(anon), sameYear: within.has(anon), otherYear: across.has(anon) }] : [];
        }),
      }))
      // A teacher who, among the posts the school can be told of, stands on one and no other year says nothing.
      .filter((teacher) => teacher.posts.length > 1 || teacher.posts.some((post) => post.otherYear));
    const needed = new Set(teachers.flatMap((teacher) => teacher.posts.filter((post) => post.needsOwn).map((post) => post.id))).size;
    return { ownTeacher: { needed, teachers } };
  }

  /**
   * An analysis as a reader is shown it, field by field: never spread, so a
   * field kept for the server (the ids, the teachers a days-bearing sentence
   * is about) cannot leave beside one that may. conflictView is the whitelist a
   * run's rows are read through.
   */
  private view(analysis: AiEngineConflictAnalysis | null): WeekCheckView['conflicts'] {
    if (!analysis) return null;
    return {
      summary: analysis.summary,
      summaryCode: analysis.summaryCode,
      summaryParams: analysis.summaryParams ?? {},
      conflicts: analysis.conflicts.map((detail) => conflictView(storedOf(detail))),
    };
  }
}

/** A figure of minutes the engine gave, or 0 for an engine that gives none (before M13) and for anything that is not a whole number of minutes. */
function wholeMinutes(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

function yearOf(year: WeekCheckYear): WeekCheckYear {
  return {
    year: year.year ?? null,
    demandMinutes: year.demandMinutes,
    capacityMinutes: year.capacityMinutes,
    percent: year.percent,
    over: year.over === true,
    freeMinutes: wholeMinutes(year.freeMinutes),
    widenMinutes: wholeMinutes(year.widenMinutes),
    shortMinutes: wholeMinutes(year.shortMinutes),
  };
}
