import { asksALessonBefore } from '../calendar/board-rast-before';
import { taughtChange, tellTeachers, type TaughtChange } from '../calendar/teacher-notices';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { LessonRecurrence, Prisma, PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  LESSON_IS_PLACED,
  MasterLessonsService,
  type MasterLessonConflict,
  type MasterLessonResult,
} from '../calendar/master-lessons.service';
import { grundschemaState } from '../calendar/grundschema-state';
import { propagateTemplateChange, type LostDayOperation } from '../calendar/propagate-template';
import { holdRowsOfLessons } from '../calendar/hold-lesson-rows';
import { clashRefusedConflict } from '../calendar/clash-refusal';
import { DAY_CAP_PASSED, dayRuleWarningsOf, LESSON_ON_PLACEMENT, LESSON_ON_RAST, type DayRuleWarning } from '../calendar/day-rules-judge';
import { judgeLessons, lunchParamsOf, lunchWarningsOf, type JudgeItem, type LunchWarning } from '../calendar/lesson-judge';
import { lessonRefusalText } from '../calendar/lesson-refusal';
import { isNewLesson, PossibleTimesService, STORED_LESSON_SELECT } from '../calendar/possible-times.service';
import { freeRoomFor, POSSIBLE_SCORE } from '../calendar/possible-times';
import { exemptionKey, exemptionsOf } from '../calendar/lesson-exemption';
import { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import { requireSchoolId } from '../common/utils/request-context';
import { placedOfData, rowParams } from '../common/placement-locks';
import { isWriteConflict, writeConflict } from '../common/utils/prisma-errors';
import { parseTimeString } from '../common/utils/time';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { requirementName } from '../optimization/optimization-proxy.service';
import { lockWeekRules, lockYearsOfLessonsForGrundschemaEdit } from '../optimization/regeneration-lock';
import { holdLunchDays } from '../calendar/lunch-break-reads';
import { lockPostForShares } from '../resources/requirement-shares';
import { BoardTrayService, type LayBrickResult } from '../board-tray/board-tray.service';
import { layRoomRefusal, roomNotAllowed } from '../board-tray/lay-room';
import { roomLockRulesOf } from '../calendar/room-locks';
import { beginReadMemo } from '../calendar/read-memo';
import { enterGrundschemaWrite, publishModeOf } from '../publication/publish-mode';
import { parkedRowsWarnings, type ParkedRowsWarning } from '../publication/parked-clashes';
import { requireDirectReachAnswered } from '../publication/direct-reach';
import { RealtimeService } from '../realtime/realtime.service';
import type { ApplySwapDto, PairSwapDto, SuggestSwapsDto } from './dto/swaps.dto';
import { SwapContext } from './swap-context';
import { logDaysRefusal, weekRulesBroughtByWrite } from './week-rules-of-a-write';
import { hasDistributionRule } from '../common/subject-distribution';
import { lessonsLeftUnlockedByBlock } from './swap-block-lock';
import { blockerOf, type SwapBlocker } from './swap-blockers';
import { LOG_WALK_ROWS, lockOfSwapTakenBack, takesOnlyMovesBack, unlockOfSwapStays, type LoggedRow } from './swap-lock-history';
import { removedCalendarLessons } from './swap-calendar';
import { dayLessonOf, SwapReads } from './swap-reads';
import { isSwapOfTwo, movesOfUnit, searchMakeRoom } from './swap-make-room';
import { makeRoomWorldOf } from './swap-rooms';
import { lockRoomsOfApply } from './swap-room-lock';
import { proposalId, searchSwaps } from './swap-search';
import { readSwapData, type SwapData } from './swap-snapshot';
import { frozenFor, type RunSearch, type RunWrite } from '../board-fill/run-options';
import type {
  ExternalTouch,
  HardCode,
  ParallelLink,
  SoftCost,
  SwapMove,
  SwapProposal,
  SwapSlot,
} from './swap-types';
import { LESSON_NOT_FOUND, REQUEST_NOT_VALID } from '../common/problems';

export const SWAP_STALE = 'SWAP_STALE';
export const SWAP_SPLITS_PARALLEL = 'SWAP_SPLITS_PARALLEL';
export const SWAP_LOCKED = 'SWAP_LOCKED';
export const SWAP_BREAKS_BOARD_RULE = 'SWAP_BREAKS_BOARD_RULE';

/** The most a search may take before it answers with what it has judged. */
const BUDGET_MS = 1500;
const DEFAULT_LIMIT = 12;
/** Gör plats: units in a proposal (the picked one included), landings tried for each unit that has to go, and sets costed in all. */
const ROOM_MAX_UNITS = 6;
const ROOM_PER_UNIT = 8;
const ROOM_MAX_CANDIDATES = 1200;
const ROOM_DEPTH = 3;
const SCHOOL_DAYS = [1, 2, 3, 4, 5];
const SCHOOL_WEEK_END = 5;

const clockOf = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const toHHMM = (time: Date): string =>
  `${String(time.getUTCHours()).padStart(2, '0')}:${String(time.getUTCMinutes()).padStart(2, '0')}`;
const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const toDateOrNull = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

/** A lesson the page already holds, named for the panel: the label and who is on it. */
export interface SwapLessonView {
  id: string;
  subjectName: string;
  groupName: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  isLocked: boolean;
}

export interface SwapProposalView extends Omit<SwapProposal, 'score'> {
  /** Every lesson the proposal names, once. */
  lessons: SwapLessonView[];
  /** MAKE_ROOM: the level of each lesson that moves, by lesson id: 0 is the picked lesson, 1 what stood in its way, 2 what stood in the way of that. */
  levels?: Record<string, number>;
  /** MAKE_ROOM: the deepest level of the proposal. */
  depth?: number;
  /**
   * MAKE_ROOM for a lesson that stands nowhere (a brick, or a lesson on the tray): where it is laid once the moves have made room. It is
   * not among `moves`, which are the lessons that stand and have to go; the page lays it by the road a lesson is laid by.
   */
  lay?: { lessonId: string | null; subjectName: string; groupName: string; teacherId: string | null; coTeacherId: string | null; roomId: string | null; slot: SwapSlot };
  /**
   * The published calendar lessons applying it would REMOVE instead of move —
   * a lesson the move would carry to a time that has begun — with the vikarie,
   * lesson log and homework on them. Undo puts the master lessons back and not
   * these. Zero in a draft layer, where the calendar is not touched until the
   * draft is published.
   */
  removedCalendarLessons: number;
}

export interface SwapSuggestion {
  lessonId: string;
  academicYearId: string;
  /** What the picked lesson moves with: its own parallel lessons. */
  unit: { lessonIds: string[]; links: ParallelLink[] };
  /** The picked lesson stands in a slot the generation keeps: moving it is the schemaläggare's own say. */
  selectedLocked: boolean;
  proposals: SwapProposalView[];
  /** Why there is nothing to offer when the lesson cannot move at all. */
  /** PLACED: Generera wrote it from a förläggning on its timplanspost, which is where it moves (Förlagda poster). */
  /** EXEMPT (Gör plats): the lesson carries a deliberate exemption, which an automat does not move it out of: the schemaläggare moves it by hand. */
  immovable?: 'PARKED' | 'NOT_PLACED' | 'PLACED' | 'EXEMPT';
  /**
   * Gör plats: what the asked time holds, said whether or not there is a proposal. `stuck` is why nothing could be offered when that is known
   * before a single move is tried: the time is shut by a rule (CLOSED), a lesson the generation keeps stands in the way (LOCKED_IN_THE_WAY),
   * or more lessons stand in the way than a proposal may move (TOO_MANY).
   */
  makeRoom?: {
    target: SwapSlot;
    /**
     * What stands at the time, a unit at a time (a lesson and the ones that stand beside it: a block, a half class, a replacing group). `lessonIds` is every member. `isLocked` is whether any member is:
     * `lockedLessonIds` are the members that are (Gör plats keeps a lesson from a förläggning as locked too), and `releasableLessonIds` the ones among them that *Lås upp* hands to the engine (E20,
     * g768 M1, M2: the button that hands them over names and sends only those, and is not offered for a lesson that a förläggning, an exemption or another class keeps with the school).
     */
    blockers: SwapBlocker[];
    stuck?: 'CLOSED' | 'LOCKED_IN_THE_WAY' | 'TOO_MANY';
    depth: number;
    /** Landings were tried for the units that go among the ones that stand in the way of fewest others, and the rest were not asked. */
    landingsCut: boolean;
  };
  stats: {
    partners: number;
    candidates: number;
    judged: number;
    refused: number;
    /** The time budget or the candidate cap ended the search: there may be more proposals. */
    truncated: boolean;
    /** Chains were tried among the cheapest units on each side only. */
    chainsCut: boolean;
    elapsedMs: number;
    /** Where the time went: the snapshot read, indexing it, warming the roster reads, the search. */
    phasesMs: { read: number; index: number; warm: number; search: number };
  };
}

/** A reason a lesson cannot stand where the other lesson of a swap of two stands: the judge's own, with the sentence it is told in. */
export interface SwapPairRefusal {
  lessonId: string;
  reason: string;
  params: Record<string, string | number>;
  text: string;
}

/** Byt plats: two marked lessons that each take the other's start. */
export interface SwapPair {
  academicYearId: string;
  ok: boolean;
  /** The swap, with what it costs, when both lessons stand where the other stands. */
  proposal?: SwapProposalView;
  /** When they do not: every reason, by lesson, the heaviest first. */
  refusals: SwapPairRefusal[];
  /**
   * There is no swap to judge: a lesson is on the tray (PARKED), written from a förläggning (PLACED), or stands nowhere in the year
   * (NOT_PLACED); the two lessons move as one (SAME_UNIT: a parallel block's, a half's) or already stand at one start (SAME_PLACE).
   */
  immovable?: 'PARKED' | 'PLACED' | 'NOT_PLACED' | 'SAME_UNIT' | 'SAME_PLACE';
  immovableLessonId?: string;
  /** What the swap takes of the week that Generera would not be refused for (a class's lunch break on a day): said before the person chooses it, and the swap goes through. */
  warnings?: Array<LunchWarning | DayRuleWarning>;
}

export interface SwapApplyResult {
  lessons: MasterLessonResult[];
  propagatedLessons: number;
  removedCalendarLessons: number;
  /** Of the removed rows, how many carried what the school had put on that day (a vikarie, a room for the day, a note, a lesson log, a pupil moved there, ...): it goes with the row. */
  removedWithDayWork: number;
  /** The safety version taken before anything moved. */
  versionId: string;
  /** The moves that take it back: send them to the same route. */
  undo: SwapMove[];
  /** `lay`: the lesson the brick became (or the parked lesson that was moved back), written in the same transaction as the moves. */
  laid?: LayBrickResult;
  /**
   * Only with `laid`: what the year's grundschema holds after this write (grundschema-state.ts). The reversed moves alone would land on the laid lesson, so the way back is a
   * restore of `versionId`, asked with this as `expectedState`: refused when somebody has changed the year since.
   */
  after?: string;
  /** A person's own change that takes a class's lunch break of the week as it stands (LUNCH_BREAK_TAKEN), as the pair's preview said it; and a parked lesson's rows that the moved ones now stand on (PARKED_ROWS_MET). */
  warnings?: Array<LunchWarning | DayRuleWarning | ParkedRowsWarning>;
  /**
   * Undantag med flit: a moved lesson that stood against a rule of the board on purpose lost it (MasterLessons_exemption_ends: an exemption is for the
   * time it was given for). `rules` are the names, comma-joined, as on a PATCH's EXEMPTION_ENDED. Empty when no moved lesson had one.
   */
  exemptionsEnded: Array<{ lessonId: string; rules: string }>;
  /**
   * Låset vid en flytt (E4, beslut 2), as a PATCH says it: the swap locked the lessons it moved that were not locked, so that the next Generera does
   * not lay them where they stood. `lockedLessonIds` are those lessons (not one that was locked already); `lockedByMove` is said only when there
   * are any. The undo (the same moves reversed) takes the lock off what the swap locked.
   */
  lockedLessonIds: string[];
  lockedByMove?: true;
}

const WEEKDAY_MAX = 7;

/** A clash `clashesOf` found: the rule's own hit, and what the refusal needs of the lesson it was found for. */
type ClashOf = MasterLessonConflict & { requirement: string; groupIds: string[]; slot: SwapSlot };

/**
 * The förläggningar a person's own change brings a lesson onto (LESSON_ON_PLACEMENT): the swap's preview and apply say them as the judge says a hand edit's, from the board's week held in memory.
 */
function placementsTakenByMoves(context: SwapContext, moves: readonly SwapMove[]): DayRuleWarning[] {
  return moves.flatMap((move) => {
    const lesson = context.lessonById.get(move.lessonId)!;
    const landed = move.room ? { ...lesson, roomId: move.room.to } : lesson;
    return context
      .rowsInTheWay({ lesson: landed, to: move.to }, true)
      .map((found): DayRuleWarning => ({ code: LESSON_ON_PLACEMENT, params: rowParams(found.row, found.resource, found.near, context.data.academicYearId) }));
  });
}

/**
 * A room several lessons share is left to the judge by the prune (rowsInTheWay), so the förläggning that fills it is taken from the judge's verdicts: the warnings of its ROOM, beside the prune's own.
 */
function withSharedRoomRows(pruned: DayRuleWarning[], verdicts: ReadonlyArray<{ dayRules?: DayRuleWarning[] }>): DayRuleWarning[] {
  const key = (warning: DayRuleWarning): string => `${warning.params?.['postId']}|${warning.params?.['day']}|${warning.params?.['start']}`;
  const seen = new Set(pruned.map(key));
  const judged = verdicts.flatMap((verdict) => verdict.dayRules ?? []).filter((warning) => warning.code === LESSON_ON_PLACEMENT && warning.params?.['resource'] === 'ROOM');
  return [...pruned, ...judged.filter((warning) => !seen.has(key(warning)) && (seen.add(key(warning)), true))];
}

/**
 * The rasts a person's own change brings a lesson onto, and the days it brings past "Max lektioner per dag" (LESSON_ON_RAST, DAY_CAP_PASSED): the preview's and the apply's one reading. A proposal
 * that passed lays none (SwapContext.boardRefusal refuses it), so only an own change has anything to say.
 */
function dayRulesTakenByMoves(context: SwapContext, moves: readonly SwapMove[]): DayRuleWarning[] {
  const landings = moves.flatMap((move) => {
    const lesson = context.standingAt(move);
    return lesson ? [{ lesson, to: move.to }] : [];
  });
  const leaving = new Set(moves.map((move) => move.lessonId));
  const rasts = landings.flatMap(({ lesson, to }) =>
    context
      .rastsTakenBy(lesson, to)
      .map(({ groupId, rast }): DayRuleWarning => ({ code: LESSON_ON_RAST, params: { className: context.groupName(groupId), day: to.dayOfWeek, rast: rast.name, start: rast.from, end: rast.to } })),
  );
  const caps = context
    .dayCapPassedBy(landings, leaving)
    .map(({ groupId, dayOfWeek, count, cap }): DayRuleWarning => ({ code: DAY_CAP_PASSED, params: { className: context.groupName(groupId), day: dayOfWeek, count, cap } }));
  return dayRuleWarningsOf([{ dayRules: [...rasts, ...caps] }]);
}

/** What the moves, all landed, take of the classes' lunch breaks: the preview's and the apply's one reading (LUNCH_BREAK_TAKEN). */
function lunchTakenByMoves(context: SwapContext, moves: readonly SwapMove[]): LunchWarning[] {
  const lunch = context.lunchBreakRule;
  return lunch === null ? [] : lunchWarningsOf(context.lunchTakenOnBoard(moves).map((verdict) => ({ lunchTaken: lunchParamsOf(verdict, lunch.rule) })));
}

/** A write of moves (and of the brick they made room for) that a rule the schedule holds refuses. Nothing is written: the throw takes the transaction with it. */
function breaksBoardRule(rule: HardCode): ConflictException {
  return new ConflictException({
    message: 'Bytet skulle lägga en lektion mot en regel som schemat håller. Inget ändrades.',
    code: SWAP_BREAKS_BOARD_RULE,
    // Beside the code and flat, which is all the filter forwards: `rule` at the top of the body never reached a client over HTTP (g557 L-6). It stays there one release, for
    // what reads the exception itself (the specs, the lunch probe's `"rule":"LUNCH"`) and for a web that is deployed before it reads params.
    params: { rule },
    rule,
  });
}

/**
 * Byten och flyttar (G1): swap suggestions and chains of three on the
 * grundschema, and their apply.
 *
 * WHERE THE SEARCH LIVES, AND WHY HERE. The rules a proposal must hold are the
 * hand edit's: findConflicts, the grid's ramtider and meals, the other
 * schools' holds. They are not predicates in the engine — there they are
 * constraints of a model — so asking the engine means rebuilding the school's
 * model for every question, seconds before the first answer, over ids
 * anonymised and realised again. Here the rules are the functions the write
 * path already calls, and every proposal offered has been judged by them as
 * ONE move, the way a block's card is. The engine is untouched: no contract
 * moves, so nothing to deploy beside the API, nothing to switch per school.
 *
 * WHAT IT WRITES. Only through the template's own write path: the lessons'
 * day and clock, the published calendar following (propagateTemplateChange),
 * a change-log row per lesson, a safety version first, the same notice to the
 * classes whose published lessons moved. In a draft layer (DRAFT) it is a
 * draft like any hand edit, and the publish gates read it when it is
 * published.
 */
@Injectable()
export class SwapsService {
  private readonly logger = new Logger(SwapsService.name);
  /**
   * E3's reading of the school for a lesson or a brick (the subject, the context with its closed weeks and shared rooms): Gör plats
   * and Byt plats ask the same questions of the same snapshot, so they ask them of the same code. Made here rather than injected: it
   * holds nothing but the two services it is given, and CalendarModule need not export it for this.
   */
  private readonly possible: PossibleTimesService;
  /**
   * Att lägga's write (E4), for a swap that makes room for a brick and lays it in the same transaction (`lay` of the apply, g514 L-7). Made here for the
   * same reason as `possible`: it holds nothing but the two services it is given, and the constructor's callers (probes and benches among them) need not change.
   */
  private readonly tray: BoardTrayService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly masterLessons: MasterLessonsService,
    private readonly versions: ScheduleVersionsService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
  ) {
    this.possible = new PossibleTimesService(prisma, masterLessons);
    this.tray = new BoardTrayService(prisma, masterLessons);
  }

  // ---------------------------------------------------------------------------
  // Suggest
  // ---------------------------------------------------------------------------

  async suggest(dto: SuggestSwapsDto, user: AuthenticatedUser, run?: RunSearch): Promise<SwapSuggestion> {
    if ((dto.lessonId === undefined) === (dto.brick === undefined)) throw new BadRequestException({ message: 'Name either lessonId or brick, and not both.', code: REQUEST_NOT_VALID, params: { reason: 'LESSON_AND_BRICK' } });
    if (dto.brick !== undefined && dto.makeRoom === undefined) {
      throw new BadRequestException({ message: 'A brick has no place to swap with: ask it with makeRoom.', code: REQUEST_NOT_VALID, params: { reason: 'BRICK_HAS_NO_SWAP' } });
    }
    if (dto.makeRoom !== undefined) return this.suggestRoom(dto, user, run);
    return this.suggestSwaps({ ...dto, lessonId: dto.lessonId! }, user, run);
  }

  /** The swaps and chains of three a lesson can take part in (G1). */
  private async suggestSwaps(dto: SuggestSwapsDto & { lessonId: string }, user: AuthenticatedUser, run?: RunSearch): Promise<SwapSuggestion> {
    const started = Date.now();
    return this.prisma.withRls(user, async (tx) => {
      const picked = await tx.masterLesson.findUnique({
        where: { id: dto.lessonId },
        select: { id: true, academicYearId: true, isParked: true, fromPlacement: true, school: { select: { timezone: true } } },
      });
      if (!picked) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
      const empty = (immovable: SwapSuggestion['immovable']): SwapSuggestion => ({
        lessonId: picked.id,
        academicYearId: picked.academicYearId,
        unit: { lessonIds: [picked.id], links: [] },
        selectedLocked: false,
        proposals: [],
        immovable,
        stats: {
          partners: 0,
          candidates: 0,
          judged: 0,
          refused: 0,
          truncated: false,
          chainsCut: false,
          elapsedMs: Date.now() - started,
          phasesMs: { read: 0, index: 0, warm: 0, search: 0 },
        },
      });
      if (picked.isParked) return empty('PARKED');
      // Förlagda poster: the next Generera writes it again where its
      // förläggning stands, so a swap would be undone without a word (review
      // of #293, LÅG-2). It moves on the timplan, not here.
      if (picked.fromPlacement) return empty('PLACED');

      const read = Date.now();
      const data = frozenFor(await readSwapData(tx, user, picked.academicYearId), run);
      const indexing = Date.now();
      const context = new SwapContext(data);
      const unit = context.unitOf.get(picked.id);
      if (!unit) return empty('NOT_PLACED');
      const reads = new SwapReads(data.lessons);
      const warming = Date.now();
      await reads.warm(tx, data);
      const searching = Date.now();

      const result = await searchSwaps({
        lessonId: picked.id,
        unitOf: context.unitOf,
        mayStand: (candidate, to, vacating) => context.mayStand(candidate, to, vacating),
        soft: (moves) => context.soft.evaluate(moves),
        judge: async (moves) => {
          if (context.boardVerdict(moves) !== null) return false;
          return (await this.clashesOf(tx, data, context, moves, reads)).length === 0;
        },
        limit: dto.limit ?? DEFAULT_LIMIT,
        budgetMs: BUDGET_MS,
      });

      const viewed = result.proposals.map((proposal) => this.viewOf(data, context, proposal));
      // What each would take out of the published calendar, said before it is applied. A draft layer
      // leaves the calendar alone until it is published, so there is nothing to say then.
      const removals =
        viewed.length > 0 && (await publishModeOf(tx, data.schoolId)) !== 'DRAFT'
          ? await removedCalendarLessons(
              tx,
              viewed.map((proposal) => proposal.moves),
              context.lessonById,
              picked.school.timezone,
            )
          : viewed.map(() => 0);
      const proposals = viewed.map((proposal, index) => ({ ...proposal, removedCalendarLessons: removals[index] ?? 0 }));
      // A teacher's day or week counted against a limit of their post is a read of that post.
      if (proposals.length > 0) {
        const teachers = new Set(
          proposals.flatMap((proposal) =>
            proposal.lessons.flatMap((lesson) => [lesson.teacherId, lesson.coTeacherId]).filter((id): id is string => id !== null),
          ),
        );
        await recordRead(tx, 'EMPLOYMENT', [...teachers].filter((id) => data.postLimited.has(id)), user.channel);
      }
      // And one that found nothing because a teacher's days shut it: the empty answer is told from the post too.
      if (proposals.length === 0) await recordRead(tx, 'EMPLOYMENT', context.shutByDays, user.channel);

      const partners = new Set([...context.unitOf.values()].map((candidate) => candidate.id)).size - 1;
      return {
        lessonId: picked.id,
        academicYearId: picked.academicYearId,
        unit: { lessonIds: unit.members.map((member) => member.id), links: unit.links },
        selectedLocked: unit.locked,
        proposals,
        stats: {
          partners,
          candidates: result.candidates,
          judged: result.judged,
          refused: result.refused,
          truncated: result.truncated,
          chainsCut: result.chainsCut,
          elapsedMs: Date.now() - started,
          phasesMs: { read: indexing - read, index: warming - indexing, warm: searching - warming, search: Date.now() - searching },
        },
      };
    });
  }

  private viewOf(
    data: SwapData,
    context: SwapContext,
    proposal: { kind: SwapProposal['kind']; moves: SwapMove[]; parallels: SwapProposal['parallels']; soft: SoftCost[] },
  ): Omit<SwapProposalView, 'removedCalendarLessons'> {
    const lessons = proposal.moves.map((move) => {
      const lesson = context.lessonById.get(move.lessonId)!;
      return {
        id: lesson.id,
        subjectName: lesson.subjectName,
        groupName: lesson.groupName,
        teacherId: lesson.teacherId,
        coTeacherId: lesson.coTeacherId,
        roomId: lesson.roomId,
        isLocked: lesson.isLocked,
      };
    });
    const external: ExternalTouch[] = context.externalTouches(proposal.moves);
    const hard: HardCode[] = ['CLASH'];
    if (data.frames.length > 0) hard.push('FRAME');
    if (data.sittings.length > 0) hard.push('LUNCH');
    if (data.constraints.some((row) => row.resourceType === 'GRADE_LEVEL')) hard.push('GRADE_RULE');
    if ((data.rasts?.length ?? 0) > 0) hard.push('RAST');
    if (asksALessonBefore(data.rasts)) hard.push('RAST_BEFORE');
    if ((data.maxLessonsPerDay ?? null) !== null) hard.push('DAY_CAP');
    if (data.posts.some((post) => hasDistributionRule(post.distribution))) hard.push('DISTRIBUTION');
    // The teachers' rules of this proposal's own lessons: a limit of days is HR data of the post, and the read is logged for these teachers (recordPostReads), no others.
    const theirs = lessons.flatMap((lesson) => [lesson.teacherId, lesson.coTeacherId]).flatMap((id) => (id === null ? [] : (data.teacherRules.get(id) ?? [])));
    if (theirs.some((rule) => rule.maxTeachingMinutesPerDay !== null)) hard.push('TEACHER_DAY_MINUTES');
    if (theirs.some((rule) => rule.maxTeachingDaysPerWeek !== null)) hard.push('TEACHER_DAYS');
    const owed = lessons.flatMap((lesson) => [lesson.teacherId, lesson.coTeacherId]).flatMap((id) => (id === null ? [] : (data.teacherTimes?.get(id) ?? [])));
    if (owed.some((times) => times.lunch !== null)) hard.push('TEACHER_LUNCH');
    if (owed.some((times) => times.restMinutes !== null)) hard.push('TEACHER_DAILY_REST');
    if (data.holds.length > 0) hard.push('OTHER_SCHOOL');
    if (data.placementLocks.length > 0) hard.push('PLACEMENT');
    return {
      id: proposalId(proposal.moves),
      kind: proposal.kind,
      moves: proposal.moves,
      parallels: proposal.parallels,
      external,
      hard,
      soft: proposal.soft,
      lessons,
    };
  }

  // ---------------------------------------------------------------------------
  // Gör plats (E5a): what has to move for a lesson to stand at a time
  // ---------------------------------------------------------------------------

  /**
   * The sets of moves that make room for a lesson (or a brick, or a lesson on the tray) at the asked time: the search is swap-make-room.ts, the
   * order is the swap search's own soft measure (the figures a proposal carries are the figures it is ordered by), and the verdict is E1's judge,
   * asked of each set as ONE move. Nothing is written.
   *
   * A lesson the generation keeps is never moved (the search holds the lock as a wall), and nor is a lesson with an exemption (an exemption is
   * locked as long as it holds, so it is the same wall); the picked lesson itself, when it carries one, is not moved either: moving it would
   * take its exemption away from a proposal nobody asked it of, so it is answered EXEMPT and moved by hand.
   */
  private async suggestRoom(dto: SuggestSwapsDto, user: AuthenticatedUser, run?: RunSearch): Promise<SwapSuggestion> {
    const started = Date.now();
    const ask = dto.makeRoom!;
    return this.prisma.withRls(user, async (tx) => {
      const found = await this.possible.subjectOf(tx, dto);
      const lesson = found.lesson.lesson;
      const unplaced = found.lesson.unplaced;
      const nothing = (immovable?: SwapSuggestion['immovable']): SwapSuggestion => ({
        lessonId: found.view.lessonId ?? '',
        academicYearId: found.academicYearId,
        unit: { lessonIds: found.view.lessonId ? [found.view.lessonId] : [], links: [] },
        selectedLocked: false,
        proposals: [],
        ...(immovable ? { immovable } : {}),
        stats: {
          partners: 0,
          candidates: 0,
          judged: 0,
          refused: 0,
          truncated: false,
          chainsCut: false,
          elapsedMs: Date.now() - started,
          phasesMs: { read: 0, index: 0, warm: 0, search: 0 },
        },
      });
      // A lesson Generera wrote from a förläggning is moved on the timplan.
      if (found.placed) return nothing('PLACED');

      const reading = Date.now();
      // A brick, or a lesson on the tray, is laid by this answer, so its teachers' day rules are read though none of their lessons stands (g567 L-9, g702 F10, g705 R7): a teacher whose lessons are all
      // out is ranked with no day limit otherwise, and the read of the post is never recorded. As Möjliga tider, Vad kan ligga här, the proposal and the question to the engine read them.
      const alsoTeacherIds = unplaced ? [lesson.teacherId, lesson.coTeacherId].filter((id): id is string => id !== null) : [];
      const data = frozenFor(await readSwapData(tx, user, found.academicYearId, alsoTeacherIds.length > 0 ? { alsoTeacherIds } : {}), run);
      const indexing = Date.now();
      const context = await this.possible.contextOf(tx, data, unplaced ? [lesson] : []);
      const unit = context.unitOf.get(lesson.id);
      if (!unit) return nothing('NOT_PLACED');
      if (!unplaced) {
        const exempt = await tx.masterLesson.findMany({ where: { id: { in: unit.members.map((member) => member.id) } }, select: { exemptFrom: true } });
        if (exempt.some((row) => exemptionsOf(row.exemptFrom).length > 0)) return nothing('EXEMPT');
      }
      const reads = new SwapReads(data.lessons);
      const warming = Date.now();
      await reads.warm(tx, data);
      // The school's rooms and what each lesson needs of one (E3's reading of them), for the lesson that has to go to another room: read only
      // when the page asked for it. A page that does not send `otherRooms` gets what it got before the rooms, and reads nothing of them.
      // E19: a brick (or a lesson on the tray) that has no room is given the first free room that the board's order (`roomsByFit`, E18; not the engine's) would choose at the time it is laid, which needs the rooms too, unless the schemaläggare chose
      // *Utan sal* (`keepRoomless`) or the unit is more than one lesson (a block's lessons keep the rooms they have, as `probeAt`'s `single` has it).
      const givesRoom = unplaced && lesson.roomId === null && ask.keepRoomless !== true && unit.members.length === 1;
      const rooms = ask.otherRooms === true || givesRoom ? await this.possible.worldOf(tx, data, context, unplaced ? [...data.lessons, lesson] : data.lessons) : null;
      const roomWorld = ask.otherRooms === true && rooms !== null ? makeRoomWorldOf(rooms, { otherRooms: true }) : makeRoomWorldOf({ context, rooms: [], needsOf: () => null });
      const searching = Date.now();

      const length = unit.slot.endMinutes - unit.slot.startMinutes;
      const at: SwapSlot = { dayOfWeek: ask.dayOfWeek, startMinutes: clockMinutes(ask.startTime), endMinutes: clockMinutes(ask.startTime) + length };
      const unplacedIds = new Set(unplaced ? [lesson.id] : []);
      const depth = ask.depth ?? ROOM_DEPTH;
      const result = await searchMakeRoom({
        picked: unit,
        placed: !unplaced,
        target: { dayOfWeek: at.dayOfWeek, startMinutes: at.startMinutes },
        unitOf: context.unitOf,
        starts: [...new Set(data.lessons.map((placed) => placed.startMinutes))].sort((a, b) => a - b),
        days: SCHOOL_DAYS,
        world: roomWorld,
        // The figures are the swap search's own; a room change is a small cost on top, so that it never beats a better time, only a tie (E3 weighs it alike).
        soft: (moves) => {
          const measured = context.soft.evaluate(moves);
          return { costs: measured.costs, score: measured.score + POSSIBLE_SCORE.ROOM_CHANGE * moves.filter((move) => move.room !== undefined).length };
        },
        judge: (sets) => this.judgeSets(tx, data, context, sets, reads, unplacedIds),
        limit: dto.limit ?? DEFAULT_LIMIT,
        budgetMs: BUDGET_MS,
        depth,
        maxUnits: ROOM_MAX_UNITS,
        perUnit: ROOM_PER_UNIT,
        maxCandidates: ROOM_MAX_CANDIDATES,
      });

      /**
       * The room the brick is laid in (E19): the one the search found for it, or its own, or, when it has none, the first free room that fits at the time it is laid and once the lessons
       * of the proposal have moved (the rooms they leave are free, the rooms they move into are not). None when no room is free then, as it was before; it is then laid with no room.
       */
      const roomOfLay = (proposal: (typeof result.proposals)[number]): string | null => {
        const kept = proposal.moves.find((move) => move.lessonId === lesson.id)?.room?.to ?? lesson.roomId;
        if (kept !== null || !givesRoom || rooms === null) return kept;
        const moving = proposal.moves.filter((move) => !unplacedIds.has(move.lessonId));
        const leaving = new Set(moving.map((move) => move.lessonId));
        const landing = context.landingsOf(unit, at)[0];
        if (landing === undefined) return null;
        const taken = moving.flatMap((move) => {
          const room = move.room?.to ?? context.lessonById.get(move.lessonId)?.roomId ?? null;
          return room === null ? [] : [{ roomId: room, to: move.to }];
        });
        return freeRoomFor(rooms, landing, leaving, leaving, taken)?.id ?? null;
      };
      const viewed = result.proposals.map((proposal) => {
        const standing = proposal.moves.filter((move) => !unplacedIds.has(move.lessonId));
        const view = this.viewOf(data, context, {
          kind: 'MAKE_ROOM',
          moves: standing,
          parallels: proposal.units.flatMap((moving) => moving.links.map((link) => ({ ...link, outcome: 'FOLLOWS' as const }))),
          // A lesson that is laid is not "moved": the count of moved lessons is the lessons that stood.
          soft: unplaced ? proposal.soft.map((cost) => (cost.code === 'MOVED_LESSONS' ? { ...cost, after: cost.after - 1, delta: cost.delta - 1 } : cost)) : proposal.soft,
        });
        return {
          ...view,
          // The name of the whole set, the laid lesson's landing included: two sets that differ only there are two proposals.
          id: proposalId(proposal.moves),
          levels: Object.fromEntries(proposal.units.flatMap((moving) => moving.members.filter((member) => !unplacedIds.has(member.id)).map((member) => [member.id, proposal.levels[moving.id] ?? 0]))),
          depth: proposal.depth,
          ...(unplaced
            ? {
                lay: {
                  lessonId: isNewLesson(lesson.id) ? null : lesson.id,
                  subjectName: lesson.subjectName,
                  groupName: lesson.groupName,
                  teacherId: lesson.teacherId,
                  coTeacherId: lesson.coTeacherId,
                  // The room it is laid in: its own, or the one the search found for it (the brick is the first of the moves, which `standing` leaves out).
                  roomId: roomOfLay(proposal),
                  slot: at,
                },
              }
            : {}),
        };
      });
      // The proposals that lay the brick in a room come before those that lay it with none, each group in the order the search gave (E19: a brick laid with no room is laid "utan sal").
      if (givesRoom) viewed.sort((a, b) => Number(a.lay?.roomId == null) - Number(b.lay?.roomId == null));
      const timezone = viewed.length > 0 ? await this.timezoneOf(tx, data.schoolId) : null;
      const removals =
        timezone !== null && (await publishModeOf(tx, data.schoolId)) !== 'DRAFT'
          ? await removedCalendarLessons(tx, viewed.map((proposal) => proposal.moves), context.lessonById, timezone)
          : viewed.map(() => 0);
      const proposals = viewed.map((proposal, index) => ({ ...proposal, removedCalendarLessons: removals[index] ?? 0 }));
      await this.recordPostReads(tx, data, proposals, user, alsoTeacherIds);
      if (proposals.length === 0) await recordRead(tx, 'EMPLOYMENT', context.shutByDays, user.channel);

      return {
        lessonId: isNewLesson(lesson.id) ? '' : lesson.id,
        academicYearId: found.academicYearId,
        unit: { lessonIds: unplaced && isNewLesson(lesson.id) ? [] : unit.members.map((member) => member.id), links: unit.links },
        selectedLocked: unit.locked,
        proposals,
        makeRoom: {
          target: at,
          blockers: result.blockers.map(blockerOf),
          ...(result.stuck ? { stuck: result.stuck } : {}),
          depth,
          landingsCut: result.landingsCut,
        },
        stats: {
          partners: new Set([...context.unitOf.values()].map((candidate) => candidate.id)).size - 1,
          candidates: result.candidates,
          judged: result.judged,
          refused: result.refused,
          truncated: result.truncated,
          chainsCut: false,
          elapsedMs: Date.now() - started,
          phasesMs: { read: indexing - reading, index: warming - indexing, warm: searching - warming, search: Date.now() - searching },
        },
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Byt plats (E5a): two marked lessons, each taking the other's start
  // ---------------------------------------------------------------------------

  /**
   * Two lessons the schemaläggare marked trade starts: each lesson (with the lessons beside it) goes to the day and clock where the other
   * stands and keeps its own length, so a lesson of an hour and one of three quarters swap when both fit where the other was, and are refused,
   * by the judge's own reasons, when one does not. The two are judged as ONE move (each is gone from where it stood when the other is asked
   * of), by E1's judge. A lesson the generation keeps may be swapped: it is the person's hand, as a PATCH is; the swap locks them, as every
   * hand move does. Nothing is written.
   */
  async pair(dto: PairSwapDto, user: AuthenticatedUser): Promise<SwapPair> {
    if (dto.lessonId === dto.otherLessonId) throw new BadRequestException({ message: 'Name two different lessons.', code: REQUEST_NOT_VALID, params: { reason: 'TWO_LESSONS_NEEDED' } });
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.masterLesson.findMany({ where: { id: { in: [dto.lessonId, dto.otherLessonId] } }, select: STORED_LESSON_SELECT });
      const first = rows.find((row) => row.id === dto.lessonId);
      const second = rows.find((row) => row.id === dto.otherLessonId);
      if (!first || !second) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
      if (first.academicYearId !== second.academicYearId) throw new BadRequestException({ message: 'The lessons are not of one läsår.', code: REQUEST_NOT_VALID, params: { reason: 'LESSONS_OF_TWO_YEARS' } });
      const academicYearId = first.academicYearId;
      const cannot = (immovable: NonNullable<SwapPair['immovable']>, lessonId: string): SwapPair => ({
        academicYearId,
        ok: false,
        refusals: [],
        immovable,
        immovableLessonId: lessonId,
      });
      for (const row of [first, second]) {
        if (row.isParked) return cannot('PARKED', row.id);
        // Generera writes it again where its förläggning stands, so a swap would be undone without a word (see suggestSwaps).
        if (row.fromPlacement) return cannot('PLACED', row.id);
      }
      const data = await readSwapData(tx, user, academicYearId);
      const context = await this.possible.contextOf(tx, data, []);
      const left = context.unitOf.get(first.id);
      const right = context.unitOf.get(second.id);
      if (!left) return cannot('NOT_PLACED', first.id);
      if (!right) return cannot('NOT_PLACED', second.id);
      if (left.id === right.id) return cannot('SAME_UNIT', first.id);
      // Each takes the other's START and keeps its length, so two lessons that begin at one clock of one day (a lesson of an hour and one of three
      // quarters, say) have nothing to trade: the moves would be from each place to itself (g514).
      if (left.slot.dayOfWeek === right.slot.dayOfWeek && left.slot.startMinutes === right.slot.startMinutes) return cannot('SAME_PLACE', first.id);

      const moves = [...movesOfUnit(left, right.slot), ...movesOfUnit(right, left.slot)];
      const reads = new SwapReads(data.lessons);
      await reads.warm(tx, data);
      const verdicts = await judgeLessons(tx, this.masterLessons, this.judgeWorld(data), this.itemsOf(context, moves, new Set()), { reads });
      const refusals = verdicts.flatMap((verdict, index) =>
        verdict.refusals.map((refusal) => ({ lessonId: moves[index]!.lessonId, reason: refusal.reason, params: refusal.params, text: lessonRefusalText(refusal) })),
      );
      if (refusals.length > 0) return { academicYearId, ok: false, refusals };

      const { costs } = context.soft.evaluate(moves);
      const view = this.viewOf(data, context, {
        kind: 'SWAP',
        moves,
        parallels: [left, right].flatMap((moving) => moving.links.map((link) => ({ ...link, outcome: 'FOLLOWS' as const }))),
        soft: costs,
      });
      const removed =
        (await publishModeOf(tx, data.schoolId)) !== 'DRAFT'
          ? await removedCalendarLessons(tx, [moves], context.lessonById, await this.timezoneOf(tx, data.schoolId))
          : [0];
      const proposal = { ...view, removedCalendarLessons: removed[0] ?? 0 };
      await this.recordPostReads(tx, data, [proposal], user);
      // Read as the apply reads it (lunchTakenByMoves): the judge's verdicts name a class and a period once a lesson, and both moves landed can take more than either says (g789 LÅG 5).
      const warnings = [...lunchTakenByMoves(context, moves), ...withSharedRoomRows(placementsTakenByMoves(context, moves), verdicts), ...dayRulesTakenByMoves(context, moves)];
      return { academicYearId, ok: true, proposal, refusals: [], ...(warnings.length > 0 ? { warnings } : {}) };
    });
  }

  private async timezoneOf(tx: PrismaClient, schoolId: string): Promise<string> {
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } });
    return school?.timezone ?? 'Europe/Stockholm';
  }

  /**
   * A teacher's day or week counted against a limit of their post is a read of that post. `laid` is the teachers of a brick or a lesson the answer lays: it is no lesson of
   * the proposals' (they are the lessons that stand and move), and its teacher's day is counted all the same (g705 R7).
   */
  private async recordPostReads(
    tx: PrismaClient,
    data: SwapData,
    proposals: ReadonlyArray<{ lessons: SwapLessonView[] }>,
    user: AuthenticatedUser,
    laid: readonly string[] = [],
  ): Promise<void> {
    if (proposals.length === 0) return;
    const teachers = new Set([
      ...laid,
      ...proposals.flatMap((proposal) => proposal.lessons.flatMap((lesson) => [lesson.teacherId, lesson.coTeacherId]).filter((id): id is string => id !== null)),
    ]);
    await recordRead(tx, 'EMPLOYMENT', [...teachers].filter((id) => data.postLimited.has(id)), user.channel);
  }

  private judgeWorld(data: SwapData) {
    return { academicYearId: data.academicYearId, schoolId: data.schoolId, basis: data.basis, gradeNumbering: data.gradeNumbering, ...placedOfData(data) };
  }

  /**
   * The judge's items for a set of moves asked as ONE move (the card's way): every moving lesson is left out of where it stood and laid, for
   * the others, where it goes. A lesson that stands nowhere (a brick, a lesson on the tray: `unplacedIds`) has no place to "låt stå" from, so
   * every rule is asked of it, and a brick has no id to leave out.
   */
  private itemsOf(context: SwapContext, moves: readonly SwapMove[], unplacedIds: ReadonlySet<string>): JudgeItem[] {
    const dateOf = (value: string | null): Date | null => (value ? new Date(`${value}T00:00:00.000Z`) : null);
    const movingIds = moves.map((move) => move.lessonId).filter((id) => !isNewLesson(id));
    const landed = moves.map((move) => ({ id: move.lessonId, day: move.to.dayOfWeek, row: dayLessonOf(context.standingAt(move)!, move.to) }));
    return moves.map((move) => {
      const lesson = context.lessonById.get(move.lessonId)!;
      // The room it lands in: the one the move gives it (Annan ledig sal), else its own. `stands` below keeps the room it stands in.
      const landsIn = move.room?.to ?? lesson.roomId;
      const weeks = { recurrence: lesson.recurrence, startDate: dateOf(lesson.startDate), endDate: dateOf(lesson.endDate) };
      return {
        lesson: { id: isNewLesson(lesson.id) ? null : lesson.id, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
        candidate: {
          dayOfWeek: move.to.dayOfWeek,
          startMinutes: move.to.startMinutes,
          endMinutes: move.to.endMinutes,
          teacherId: lesson.teacherId,
          coTeacherId: lesson.coTeacherId,
          roomId: landsIn,
          extraGroupIds: lesson.extraGroupIds,
          studentIds: lesson.studentIds,
          ...weeks,
        },
        stands: unplacedIds.has(lesson.id)
          ? null
          : {
              dayOfWeek: lesson.dayOfWeek,
              startMinutes: lesson.startMinutes,
              endMinutes: lesson.endMinutes,
              teacherId: lesson.teacherId,
              coTeacherId: lesson.coTeacherId,
              roomId: lesson.roomId,
              extraGroupIds: lesson.extraGroupIds,
              ...weeks,
            },
        excludeIds: movingIds,
        alongside: landed.filter((other) => other.id !== move.lessonId && other.day === move.to.dayOfWeek).map((other) => other.row),
      };
    });
  }

  /** The judge's verdict on each set of moves, each as ONE move: one call for all the sets, the board's facts read once per weekday. */
  private async judgeSets(
    tx: PrismaClient,
    data: SwapData,
    context: SwapContext,
    sets: ReadonlyArray<readonly SwapMove[]>,
    reads: SwapReads,
    unplacedIds: ReadonlySet<string>,
  ): Promise<boolean[]> {
    // A set that brings a day past "Max lektioner per dag", or makes a post's or a teacher's week worse, is refused from the board's count, with no question to the database: the search prunes no landing by it (swap-rooms.ts).
    const ok = sets.map((moves) => context.wholeMoveHolds(moves));
    const owner: number[] = [];
    const items = sets.flatMap((moves, index) => {
      if (!ok[index]) return [];
      const own = this.itemsOf(context, moves, unplacedIds);
      for (let at = 0; at < own.length; at += 1) owner.push(index);
      return own;
    });
    const verdicts = items.length === 0 ? [] : await judgeLessons(tx, this.masterLessons, this.judgeWorld(data), items, { reads, proposal: true });
    verdicts.forEach((verdict, index) => {
      if (!verdict.ok) ok[owner[index]!] = false;
    });
    return ok;
  }

  // ---------------------------------------------------------------------------
  // The hard rule, asked of the moves as one move
  // ---------------------------------------------------------------------------

  /**
   * The clash rule (findConflicts) asked of every moving lesson, the others
   * left out of where they stood and laid where they go: the card's way
   * (moveBlockCard). Empty: every lesson of the move is clear of the week and
   * of its fellow movers.
   */
  private async clashesOf(
    tx: PrismaClient,
    data: SwapData,
    context: SwapContext,
    moves: readonly SwapMove[],
    reads?: SwapReads,
  ): Promise<ClashOf[]> {
    const movingIds = moves.map((move) => move.lessonId);
    // The movers as they will stand. The rule reads `alongside` as lessons of
    // the candidate's own day (a block's card moves to one day), and these go
    // to several: each is laid only beside the movers that land on its day.
    const placed = moves.map((move) => ({ day: move.to.dayOfWeek, row: dayLessonOf(context.standingAt(move)!, move.to) }));
    for (const move of moves) {
      const lesson = context.lessonById.get(move.lessonId)!;
      const conflicts = await this.masterLessons.findConflicts(
        tx,
        data.basis,
        {
          id: lesson.id,
          academicYearId: data.academicYearId,
          studentGroupId: lesson.studentGroupId,
          subjectId: lesson.subjectId,
        },
        {
          dayOfWeek: move.to.dayOfWeek,
          startMinutes: move.to.startMinutes,
          endMinutes: move.to.endMinutes,
          teacherId: lesson.teacherId,
          coTeacherId: lesson.coTeacherId,
          roomId: move.room?.to ?? lesson.roomId,
          extraGroupIds: lesson.extraGroupIds,
          studentIds: lesson.studentIds,
          recurrence: lesson.recurrence,
          startDate: lesson.startDate ? new Date(`${lesson.startDate}T00:00:00.000Z`) : null,
          endDate: lesson.endDate ? new Date(`${lesson.endDate}T00:00:00.000Z`) : null,
        },
        {
          excludeIds: movingIds,
          alongside: placed.filter((other) => other.day === move.to.dayOfWeek).map((other) => other.row),
          ...(reads ? { reads } : {}),
          // The corridor between two lessons (changeover.ts), by group, as the swap's own snapshot reads it.
          corridor: async () => (groupId: string) => context.corridorOfGroup(groupId),
        },
      );
      if (conflicts.length > 0) {
        const name = requirementName(lesson.subjectName, lesson.groupName);
        return conflicts.map((conflict) => ({
          ...conflict,
          message: `${name}: ${conflict.message}`,
          // What the refusal names the lesson and its place by (lesson-refusal.ts clashRefusedConflict).
          requirement: name,
          groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
          slot: move.to,
        }));
      }
    }
    return [];
  }

  // ---------------------------------------------------------------------------
  // Apply
  // ---------------------------------------------------------------------------

  async apply(dto: ApplySwapDto, user: AuthenticatedUser, run?: RunWrite): Promise<SwapApplyResult> {
    // A brick is laid by a swap that makes room for one, said before anything is read.
    if (dto.lay !== undefined && dto.forBrick !== true) throw new BadRequestException({ message: 'lay: a brick is laid only by a swap that makes room for one (forBrick).', code: REQUEST_NOT_VALID, params: { reason: 'LAY_WITHOUT_BRICK' } });
    if (dto.forBrick !== true && dto.lessonId === undefined) throw new BadRequestException({ message: 'lessonId: name the lesson the schemaläggare picked.', code: REQUEST_NOT_VALID, params: { reason: 'PICKED_MISSING' } });
    // A no that names the limit of days is told from a post read in the transaction the no rolls back: the teachers are kept here and recorded beside it.
    const shutByDays = new Set<string>();
    try {
      return await this.applyIn(dto, user, shutByDays, run);
    } catch (error) {
      await logDaysRefusal(this.prisma, user, shutByDays, this.logger);
      if (isWriteConflict(error)) throw writeConflict();
      throw error;
    }
  }

  private applyIn(dto: ApplySwapDto, user: AuthenticatedUser, shutByDays: Set<string>, run?: RunWrite): Promise<SwapApplyResult> {
    return this.prisma.withRls(user, async (tx) => {
      const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
      // A run (F1) reads what stands before this write, under its own lock on the year (RunWrite.enter).
      await run?.enter?.(tx);
      const ids = [...new Set(dto.moves.map((move) => move.lessonId))].sort();
      if (ids.length !== dto.moves.length) throw new BadRequestException({ message: 'moves: a lesson is named twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
      // The lessons the schemaläggare chose themselves, and so may be locked: the picked one and, for a swap of two marked, the other. With
      // forBrick the moves make room for a lesson that stands nowhere and no lesson of them was chosen: every one is an automat's to move.
      const chosen = dto.forBrick === true ? [] : [dto.lessonId!, ...(dto.alsoPicked ?? [])];
      if (chosen.some((id) => !ids.includes(id))) throw new BadRequestException({ message: 'lessonId: the picked lesson is not among the moves.', code: REQUEST_NOT_VALID, params: { reason: 'PICKED_NOT_IN_MOVES' } });

      // The edit's share of the year's regeneration lock, then the rows held to
      // COMMIT in id order, before anything is read: the slots compared below
      // are the slots written over.
      await lockYearsOfLessonsForGrundschemaEdit(tx, ids);
      // The week rules' turn (L2b, lockWeekRules): after the year's lock and before the post, the rooms and the rows.
      await lockWeekRules(tx, { lessonIds: ids });
      // The brick's post before the lessons' rows: the order Att lägga takes them in (the year, the post, then the lessons it writes), so that a lay
      // beside a swap cannot wait for each other.
      if (dto.lay !== undefined) await lockPostForShares(tx, dto.lay.postId);
      // The rooms this apply puts a lesson in, before any row: a room two applies are both about to give, or that one gives and another lesson keeps on
      // its new time, is held by the first until it commits (g524 L-2, g526 L-1).
      const heldRooms = await lockRoomsOfApply(tx, [...dto.moves.map((move) => move.room?.to), dto.lay?.roomId], ids);
      // The lesson on the tray that a lay puts back (`lay.lessonId`) is held with the moves': the lay writes it AFTER the weekday's lunch lock (holdLunchDays below), and a hand edit of that lesson
      // (Sätt tillbaka) holds its row BEFORE it asks for the lock, so each waited for what the other held (40P01, 19 of 20 rounds when the two meet; g568b). The year, the rows, the weekday.
      const held = dto.lay?.lessonId !== undefined ? [...new Set([...ids, dto.lay.lessonId])].sort() : ids;
      await tx.$queryRaw`
        SELECT 1 FROM "MasterLessons" WHERE "id" = ANY(${held}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
      const rows = await tx.masterLesson.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          academicYearId: true,
          subjectId: true,
          studentGroupId: true,
          teacherId: true,
          coTeacherId: true,
          roomId: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          isLocked: true,
          isParked: true,
          fromPlacement: true,
          exemptFrom: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          extraGroups: { select: { studentGroupId: true } },
          participants: { select: { studentId: true } },
          school: { select: { id: true, timezone: true, _count: { select: { masterLessons: { where: { isParked: true } } } } } },
        },
        orderBy: { id: 'asc' },
      });
      if (rows.length !== ids.length) throw swapStale();
      // The rooms the lessons stood in were read before their rows were locked: a lesson that another writer gave a room in between stands in one that is not held,
      // and the apply that keeps it would race an apply that gives that room (g532). The rows are held now: it asks again, as it does of a lesson that has moved.
      if (heldRooms && rows.some((row) => row.roomId !== null && !heldRooms.has(row.roomId))) throw swapStale();
      // Förlagda poster: never moved by a swap, picked or not (see suggest).
      const placedRows = rows.filter((row) => row.fromPlacement);
      if (placedRows.length > 0) {
        throw new ConflictException({
          message:
            'Bytet skulle flytta en lektion som är förlagd på timplanen; Generera skriver om den därifrån. Ändra förläggningen på timplansposten i stället. Inget ändrades.',
          code: LESSON_IS_PLACED,
          lessonIds: placedRows.map((row) => row.id),
        });
      }
      const leader = rows[0]!;
      if (rows.some((row) => row.academicYearId !== leader.academicYearId)) throw swapStale();
      if (dto.lay !== undefined && dto.lay.academicYearId !== leader.academicYearId) throw new BadRequestException({ message: 'lay: not the läsår of the moves.', code: REQUEST_NOT_VALID, params: { reason: 'LAY_OF_OTHER_YEAR' } });

      // The minutes are the parsed clocks' — the very values written below — so that
      // the clash rule judges the time that is stored.
      const moves: SwapMove[] = dto.moves.map((move) => ({
        lessonId: move.lessonId,
        from: { dayOfWeek: move.from.dayOfWeek, startMinutes: clockMinutes(move.from.startTime), endMinutes: clockMinutes(move.from.endTime) },
        to: { dayOfWeek: move.to.dayOfWeek, startMinutes: clockMinutes(move.to.startTime), endMinutes: clockMinutes(move.to.endTime) },
        ...(move.room ? { room: { from: move.room.from, to: move.room.to } } : {}),
      }));
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const move of moves) {
        const row = byId.get(move.lessonId)!;
        const length = move.from.endMinutes - move.from.startMinutes;
        if (move.to.startMinutes >= move.to.endMinutes || move.to.endMinutes - move.to.startMinutes !== length) {
          throw new BadRequestException({ message: 'moves: a lesson keeps its length.', code: REQUEST_NOT_VALID, params: { reason: 'LENGTH_CHANGED' } });
        }
        if (move.to.dayOfWeek < 1 || move.to.dayOfWeek > WEEKDAY_MAX) throw new BadRequestException({ message: 'moves: no such weekday.', code: REQUEST_NOT_VALID, params: { reason: 'NO_SUCH_WEEKDAY' } });
        // The school week is Monday to Friday: the judge refuses a Saturday (SCHOOL_DAY) on every other road, and a lesson written there is locked by
        // this very write and sent to the engine as a fixed lesson on a day it does not schedule. One move is enough to ask for it (g514 L-4).
        if (move.to.dayOfWeek > SCHOOL_WEEK_END) throw new BadRequestException({ message: 'moves: not a school day (Monday to Friday).', code: REQUEST_NOT_VALID, params: { reason: 'NOT_A_SCHOOL_DAY' } });
        // Where the page saw it, or the proposal is about a timetable that has moved. A room change is seen the same way: the lesson stands in the
        // room the proposal says it leaves.
        if (
          row.isParked ||
          run?.frozen.has(row.id) ||
          row.dayOfWeek !== move.from.dayOfWeek ||
          minutesOf(row.startTime) !== move.from.startMinutes ||
          minutesOf(row.endTime) !== move.from.endMinutes ||
          (move.room !== undefined && row.roomId !== move.room.from)
        ) {
          throw swapStale();
        }
        if (move.room !== undefined && move.room.to === move.room.from) throw new BadRequestException({ message: 'moves: a room change names another room.', code: REQUEST_NOT_VALID, params: { reason: 'ROOM_NOT_CHANGED' } });
      }
      // A room the move gives a lesson is one of this school's (RLS shows the school's rooms and no others).
      const givenRooms = [...new Set(moves.flatMap((move) => (move.room ? [move.room.to] : [])))];
      if (givenRooms.length > 0) {
        const found = await tx.room.findMany({ where: { id: { in: givenRooms } }, select: { id: true } });
        if (found.length !== givenRooms.length) throw new BadRequestException({ message: 'moves: no such room.', code: REQUEST_NOT_VALID, params: { reason: 'NO_SUCH_ROOM' } });
      }
      // A room a move GIVES a lesson is one the generator would put it in, as every room the search chooses is (`roomsByFit`): a request that names another is not the search's, and is
      // refused as a lay in such a room is (BOARD_ROOM_NOT_ALLOWED), whoever wrote it. Nothing is written yet (g771 L3). The year's groups, the pupils and the school's rules are read
      // once for all the moves.
      if (givenRooms.length > 0) {
        beginReadMemo(tx);
        const locks = await roomLockRulesOf(tx, leader.school.id);
        for (const move of moves) {
          if (move.room === undefined) continue;
          const row = byId.get(move.lessonId)!;
          const refused = await layRoomRefusal(
            tx,
            user,
            {
              academicYearId: leader.academicYearId,
              studentGroupId: row.studentGroupId,
              subjectId: row.subjectId,
              roomId: move.room.to,
              extraGroupIds: row.extraGroups.map((entry) => entry.studentGroupId),
              studentIds: row.participants.map((entry) => entry.studentId),
            },
            locks,
          );
          if (refused !== null) throw roomNotAllowed(move.room.to, refused, move.lessonId);
        }
      }

      // The weekdays the lessons land on: their lunch locks before the world is read (a class's one break is asked of that world, and two writes that read it side by side take it
      // together), after the year's lock and the rows held above, in ascending order, as a hand edit takes them (lunch-break-reads.ts holdLunchDays, g568).
      await holdLunchDays(tx, { academicYearId: leader.academicYearId, schoolId: leader.school.id }, [...dto.moves.map((move) => move.to.dayOfWeek), ...(dto.lay ? [dto.lay.dayOfWeek] : [])]);
      const data = await readSwapData(tx, user, leader.academicYearId);
      // A förläggning is held by the week's lov and by the rooms the school shares, as the preview and the search hold it: asked without them, a move they offered is refused here.
      const context = data.placementLocks.length === 0 ? new SwapContext(data) : await this.possible.contextOf(tx, data, []);
      // Ångra: the lock a swap put on a lesson goes with the swap, so a request that takes the last move of a locked lesson back (where that move
      // found it, and that move was what locked it) is let move it and takes the lock off again. The undo is the same moves reversed.
      // One read of the log for the moved lessons: a lesson's lock is taken back by the swap's undo (L-2: a later room or teacher edit does not hide it), and a lesson somebody has unlocked
      // since stays unlocked when the undo takes the swap back (L-1).
      const logs = await this.recentLogs(tx, moves.map((move) => move.lessonId));
      const takenBack = this.locksTakenBack(rows, moves, logs);
      const staysUnlocked = this.unlocksThatStay(rows, moves, logs);
      this.assertWhole(context, chosen, moves, takenBack);
      // A lesson of a parallel block whose other lessons the swap leaves unlocked is not locked (swap-block-lock.ts): Generera refuses a partly locked block.
      const leftUnlocked = lessonsLeftUnlockedByBlock(data, new Set(moves.map((move) => move.lessonId)));

      // A Byt plats of two marked lessons is the person's own change (the pair's preview told them what it takes of the week), and so is a request that only takes moves back (the log says
      // each of its lessons returns to where its last move found it): the week as it was before is no proposal of the system's. Every other set of moves is one, and so is a brick's room.
      // That the two are a swap of each other is asked of the moves themselves: `alsoPicked` alone says nothing (a request names whom it likes).
      const picked = dto.alsoPicked ?? [];
      const own = dto.forBrick !== true && ((picked.length === 1 && isSwapOfTwo(context.unitOf, moves, dto.lessonId!, picked[0]!)) || takesOnlyMovesBack(moves, logs));
      const board = context.boardVerdict(moves, own);
      if (board !== null) {
        if (board === 'TEACHER_DAYS') for (const teacherId of context.shutByDays) shutByDays.add(teacherId);
        throw breaksBoardRule(board);
      }
      // A person's own change that goes through and takes a break of the week as it stands is told so (the pair's preview said it; this is the write's own answer).
      // A shared room filled by a förläggning is the judge's to say: asked only where a move lands in one.
      const sharedLanding = own && data.placementLocks.length > 0 && moves.some((move) => context.isSharedRoom(move.room?.to ?? context.lessonById.get(move.lessonId)!.roomId ?? ''));
      const verdicts = sharedLanding ? await judgeLessons(tx, this.masterLessons, this.judgeWorld(data), this.itemsOf(context, moves, new Set()), {}) : [];
      const warnings: NonNullable<SwapApplyResult['warnings']> = [...lunchTakenByMoves(context, moves), ...(own ? [...withSharedRoomRows(placementsTakenByMoves(context, moves), verdicts), ...dayRulesTakenByMoves(context, moves)] : [])];
      // The write path's own rule, read from the database: the snapshot is the
      // search's, and this is the write.
      const conflicts = await this.clashesOf(tx, data, context, moves);
      if (conflicts.length > 0) {
        // The hand edit's refusal, said by the same code: the clash and the other lesson by class, subject, day and clock.
        throw clashRefusedConflict(conflicts, (lessonId) => {
          const other = context.lessonById.get(lessonId);
          if (!other) return undefined;
          // A lesson that moves with this one stands where it lands.
          const at = moves.find((move) => move.lessonId === lessonId)?.to ?? other;
          return {
            groupIds: new Set([other.studentGroupId, ...other.extraGroupIds]),
            className: other.groupName,
            subjectName: other.subjectName,
            day: 'dayOfWeek' in at ? at.dayOfWeek : other.dayOfWeek,
            start: at.startMinutes,
            end: at.endMinutes,
          };
        });
      }

      // Before the first write, in THIS transaction: a refused apply leaves no
      // version describing a change that never happened.
      // A run (F1) saved one version before its first write, and saves no more.
      const versionId =
        run?.versionId ?? (await this.versions.snapshotInTransaction(tx, leader.academicYearId, dto.versionName?.trim() || 'Före byte', user)).id;

      const results: MasterLessonResult[] = [];
      const exemptionsEnded: Array<{ lessonId: string; rules: string }> = [];
      const lockedLessonIds: string[] = [];
      let propagatedLessons = 0;
      let removedCalendarLessons = 0;
      let removedWithDayWork = 0;
      const notices: Array<{ before: (typeof rows)[number]; after: MasterLessonResult }> = [];
      // The published rows of all the lessons of the swap, in id order, before the first lesson's are written (hold-lesson-rows.ts).
      if (dto.propagate !== false) await holdRowsOfLessons(tx, mode, ids);
      for (const move of moves) {
        const row = byId.get(move.lessonId)!;
        const startTime = parseTimeString(clockOf(move.to.startMinutes));
        const endTime = parseTimeString(clockOf(move.to.endMinutes));
        // Låset vid en flytt (E4, beslut 2): a lesson moved by hand is the school's and is locked (a lesson that was locked stays so), or the next
        // Generera lays it again where it stood. An undo that takes back the move that locked it takes the lock off.
        const locks = !row.isLocked && !leftUnlocked.has(row.id) && !staysUnlocked.has(row.id);
        const unlocks = takenBack.has(row.id);
        const { count } = await tx.masterLesson.updateMany({
          where: {
            id: row.id,
            dayOfWeek: row.dayOfWeek,
            startTime: row.startTime,
            endTime: row.endTime,
            isParked: false,
            ...(move.room ? { roomId: move.room.from } : {}),
          },
          data: {
            dayOfWeek: move.to.dayOfWeek,
            startTime,
            endTime,
            ...(move.room ? { roomId: move.room.to } : {}),
            ...(locks ? { isLocked: true } : unlocks ? { isLocked: false } : {}),
          },
        });
        if (count !== 1) throw swapStale();
        if (locks) lockedLessonIds.push(row.id);
        // The trigger takes an exemption away from a lesson whose day or clock changes: the answer and the log say so.
        const ended = exemptionsOf(row.exemptFrom);
        if (ended.length > 0) exemptionsEnded.push({ lessonId: row.id, rules: ended.join(',') });
        const updated = {
          ...row,
          dayOfWeek: move.to.dayOfWeek,
          startTime,
          endTime,
          ...(move.room ? { roomId: move.room.to } : {}),
          ...(locks ? { isLocked: true } : unlocks ? { isLocked: false } : {}),
        };
        const { moved, removed, lostDayOperations } =
          dto.propagate === false || mode === 'DRAFT'
            ? { moved: 0, removed: 0, lostDayOperations: [] as LostDayOperation[] }
            : await propagateTemplateChange(tx, row, updated, {
                timezone: row.school.timezone,
                schoolId: row.school.id,
                academicYearId: row.academicYearId,
              });
        propagatedLessons += moved;
        removedCalendarLessons += removed;
        removedWithDayWork += lostDayOperations.length;
        const after = resultOf(updated, false);
        await tx.scheduleChangeLog.create({
          data: {
            schoolId: row.school.id,
            academicYearId: row.academicYearId,
            masterLessonId: row.id,
            actorId: user.userId ?? null,
            action: 'UPDATE',
            before: resultOf(row) as unknown as Prisma.InputJsonValue,
            after: after as unknown as Prisma.InputJsonValue,
          },
        });
        results.push(after);
        if (moved > 0 || removed > 0) notices.push({ before: row, after });
      }

      // Direkt: the swap moved published lessons. The first change in a published period is asked of the school before it goes (P5, beslut 8);
      // the throw rolls the whole swap back, the safety version above included, so nothing has moved and no notice has gone.
      await requireDirectReachAnswered(tx, {
        academicYearId: leader.academicYearId,
        mode,
        reached: propagatedLessons + removedCalendarLessons,
      });

      // The brick the moves made room for, laid in this transaction with the checks and the write of Att lägga: refused, it takes the moves with it.
      // Its teachers are told with the moved lessons' teachers, below: one notice each for all that was done.
      const taughtByLaying: TaughtChange[] = [];
      const laid = dto.lay === undefined ? undefined : await this.tray.layIn(tx, dto.lay, user, true, taughtByLaying);
      // The brick is part of the one move: ämnesfördelningen and the teachers' days are asked of the week with the moves and the brick together (boardVerdict above had the moves alone).
      if (laid !== undefined) {
        const stoodAt = new Map(moves.map((move) => [move.lessonId, move.from]));
        const worse = await weekRulesBroughtByWrite(tx, user, leader.academicYearId, [...results, laid.lesson], stoodAt);
        if (worse !== null) {
          if (worse.code === 'TEACHER_DAYS') shutByDays.add(worse.teacherId);
          throw breaksBoardRule(worse.code);
        }
      }

      // As a hand edit: the rows the moves wrote in Direkt may stand on those of a lesson parked by hand, and so may those of a parked lesson the brick put back (the page says this answer's
      // warnings and not the laid lesson's). A run's moves are no one's hand.
      if (run === undefined && mode !== 'DRAFT' && (propagatedLessons > 0 || laid !== undefined) && leader.school._count.masterLessons > 0) {
        const written = [...moves.map((move) => move.lessonId), ...(laid ? [laid.lesson.id] : [])];
        warnings.push(...(await parkedRowsWarnings(tx, user, { academicYearId: leader.academicYearId, movedLessonIds: written })));
      }

      this.logger.log(
        `Swap applied [lessons=${moves.length}, propagated=${propagatedLessons}, removed=${removedCalendarLessons}, version=${versionId}${laid ? ', laid=1' : ''}]`,
      );
      this.announce(tx, leader.school.id, mode, ids);

      // As a hand edit tells a class its published lessons moved: one notice per
      // lesson, to the roster attending it, about its own subject.
      for (const { before, after } of notices) {
        const recipients = await this.notifications.recipientsForLessons(tx, [
          { subjectId: after.subjectId, groupIds: [before.studentGroupId, ...after.extraGroupIds], participantIds: after.studentIds },
        ]);
        await this.notifications.notifyUsers(tx, {
          schoolId: before.school.id,
          userIds: recipients,
          type: 'SCHEDULE_CHANGED',
          children: await this.notifications.childrenToName(tx, recipients),
          meta: {
            subjectName: context.lessonById.get(before.id)?.subjectName ?? '',
            dayOfWeek: after.dayOfWeek,
            startTime: after.startTime,
            endTime: after.endTime,
          },
        });
      }
      // The lessons' teachers (teacher-notices.ts): one notice each for the swap as a whole, where the families get one a lesson.
      await tellTeachers(tx, this.notifications, {
        schoolId: leader.school.id,
        actorId: user.userId,
        changes: [...notices.map(({ before, after }) => taughtChange(after.id, after, [before.teacherId, before.coTeacherId])), ...taughtByLaying],
      });

      await run?.record(tx, { laid: laid ? [laid.lesson.id] : [], moved: moves.map((move) => move.lessonId) });
      // What the year holds after a lay, for its Ångra (F1c). A run has its own.
      const after = laid !== undefined && run === undefined ? await grundschemaState(tx, leader.academicYearId) : undefined;

      return {
        lessons: results,
        propagatedLessons,
        removedCalendarLessons,
        removedWithDayWork,
        versionId,
        undo: moves.map((move) => ({
          lessonId: move.lessonId,
          from: move.to,
          to: move.from,
          ...(move.room ? { room: { from: move.room.to, to: move.room.from } } : {}),
        })),
        exemptionsEnded,
        lockedLessonIds,
        ...(lockedLessonIds.length > 0 ? { lockedByMove: true as const } : {}),
        ...(laid ? { laid } : {}),
        ...(after !== undefined ? { after } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  /**
   * The staff room hears of a DIRECT swap, and a DRAFT one is heard of by the school's admins only: said when the transaction has COMMITTED
   * (PrismaService.onCommit), and with the lessons that moved, as MasterLessonsService.announce says a hand edit (g465 L-3). Said inside it, a
   * collaborator who read the year at once could read it before the commit and find the lessons as they were; said without the ids, the page
   * read the whole year again; and said before a refusal that rolled the swap back, it was said for a swap that never happened. A swap that
   * fails or is retried is not announced for the run that did not commit.
   */
  private announce(tx: PrismaClient, schoolId: string, mode: 'DIRECT' | 'DRAFT', lessonIds: readonly string[]): void {
    const say = () => this.realtime.notifyMasterTimetableChanged(schoolId, mode === 'DRAFT' ? { draft: true, lessonIds } : { lessonIds });
    if (!this.prisma.onCommit(tx, async () => say())) say();
  }

  /**
   * The last rows of the change log of each moved lesson, newest first, in one statement (the walk reads a few rows of a lesson: swap-lock-history.ts). The statement's rows are the
   * newest of all the lessons together, so a lesson edited more often than the others since can use up the rows of the rest: when the statement was cut off, a lesson that got fewer rows
   * than the walk reads is read again on its own, and the walk's depth is the lesson's and not the request's.
   */
  private async recentLogs(tx: PrismaClient, lessonIds: readonly string[]): Promise<Map<string, LoggedRow[]>> {
    const take = LOG_WALK_ROWS * lessonIds.length;
    const select = { masterLessonId: true, action: true, before: true, after: true } as const;
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    const found = await tx.scheduleChangeLog.findMany({ where: { masterLessonId: { in: [...lessonIds] } }, orderBy, take, select });
    const byLesson = new Map<string, LoggedRow[]>();
    for (const row of found) {
      if (row.masterLessonId === null) continue;
      byLesson.set(row.masterLessonId, [...(byLesson.get(row.masterLessonId) ?? []), { action: row.action, before: row.before, after: row.after }]);
    }
    if (found.length === take) {
      for (const lessonId of new Set(lessonIds)) {
        if ((byLesson.get(lessonId)?.length ?? 0) >= LOG_WALK_ROWS) continue;
        const own = await tx.scheduleChangeLog.findMany({ where: { masterLessonId: lessonId }, orderBy, take: LOG_WALK_ROWS, select });
        byLesson.set(lessonId, own.map((row) => ({ action: row.action, before: row.before, after: row.after })));
      }
    }
    return byLesson;
  }

  /**
   * The locked lessons among the moves whose lock this request takes back: the last row of the lesson's log that changed the lock or the place locked it (it was unlocked before and
   * locked after) and the request moves it from where that change put it to where that change found it. Nothing else lifts a lock a swap must keep its hands off: a lesson locked by
   * hand, or one moved since, is not taken back.
   */
  private locksTakenBack(rows: ReadonlyArray<{ id: string; isLocked: boolean }>, moves: readonly SwapMove[], logs: ReadonlyMap<string, LoggedRow[]>): Set<string> {
    const lockedIds = new Set(rows.filter((row) => row.isLocked).map((row) => row.id));
    return new Set(moves.filter((move) => lockedIds.has(move.lessonId) && lockOfSwapTakenBack(logs.get(move.lessonId) ?? [], move)).map((move) => move.lessonId));
  }

  /**
   * The unlocked lessons among the moves that a request which takes a swap back is to leave unlocked: somebody lifted the lock the swap put on them by hand, where they stand, and the
   * request moves them from there to where the swap found them. Moving a lesson locks it (E4), and an undo that locked this one again would undo the hand's decision.
   */
  private unlocksThatStay(rows: ReadonlyArray<{ id: string; isLocked: boolean }>, moves: readonly SwapMove[], logs: ReadonlyMap<string, LoggedRow[]>): Set<string> {
    const unlockedIds = new Set(rows.filter((row) => !row.isLocked).map((row) => row.id));
    return new Set(moves.filter((move) => unlockedIds.has(move.lessonId) && unlockOfSwapStays(logs.get(move.lessonId) ?? [], move)).map((move) => move.lessonId));
  }

  /**
   * The moves are whole: every lesson of every moving unit is among them, the
   * members of a unit land together, and no unit but the picked lesson's is
   * locked. A move set that would split what the school laid together, or move
   * what the generation keeps, is refused by name — never finished on the
   * page's behalf.
   */
  private assertWhole(
    context: SwapContext,
    chosenIds: readonly string[],
    moves: readonly SwapMove[],
    takenBack: ReadonlySet<string> = new Set(),
  ): void {
    const moved = new Map(moves.map((move) => [move.lessonId, move]));
    // The units of the lessons the schemaläggare chose: the only ones that may be locked.
    const chosenUnits = new Set<string>();
    for (const id of chosenIds) {
      const chosenUnit = context.unitOf.get(id);
      if (!chosenUnit) throw swapStale();
      chosenUnits.add(chosenUnit.id);
    }
    for (const move of moves) {
      const unit = context.unitOf.get(move.lessonId);
      if (!unit) throw swapStale();
      // Where the members that ARE named go; the one asked about is among them, so there is one.
      const landing = moved.get(unit.members.find((member) => moved.has(member.id))!.id)!.to;
      const missing = unit.members.filter((member) => !moved.has(member.id));
      const apart = unit.members.filter((member) => {
        const to = moved.get(member.id)?.to;
        return to !== undefined && (to.dayOfWeek !== landing.dayOfWeek || to.startMinutes !== landing.startMinutes);
      });
      if (missing.length > 0 || apart.length > 0) {
        throw new ConflictException({
          message: `Bytet skulle dela upp lektioner som ligger parallellt: ${[...missing, ...apart]
            .map((lesson) => requirementName(lesson.subjectName, lesson.groupName))
            .join(', ')}. Inget ändrades.`,
          code: SWAP_SPLITS_PARALLEL,
          lessonIds: [...missing, ...apart].map((lesson) => lesson.id),
        });
      }
      // A lock the swap this one takes back put there is no lock to keep (takenBack).
      const kept = unit.members.filter((member) => member.isLocked && !takenBack.has(member.id));
      if (kept.length > 0 && !chosenUnits.has(unit.id)) {
        throw new ConflictException({
          message: 'Bytet skulle flytta en låst lektion. Inget ändrades.',
          code: SWAP_LOCKED,
          lessonIds: kept.map((member) => member.id),
        });
      }
    }
  }
}

/**
 * The minutes of a clock as the database will hold it: read from the parsed
 * time, the Date that is written, and not from the string.
 *
 * parseTimeString wraps an hour past 23 into the next day, so "34:00" is
 * stored as 10:00. Counted from the string it is minute 2040 — a time where
 * nothing stands — and the clash rule found no clash for a lesson that was then
 * written on top of another. A clock that does not come out of the parse as it
 * went in ("34:00", "12:60") is refused here, behind the DTO's pattern, for the
 * callers that do not pass through it.
 */
function clockMinutes(value: string): number {
  const minutes = minutesOf(parseTimeString(value));
  if (clockOf(minutes) !== value) throw new BadRequestException({ message: `moves: ${value} is not a clock of the day (HH:MM, 00:00–23:59).`, code: REQUEST_NOT_VALID, params: { reason: 'NOT_A_CLOCK' } });
  return minutes;
}

function swapStale(): ConflictException {
  return new ConflictException({
    message: 'Schemat har ändrats sedan förslaget togs fram. Hämta nya förslag.',
    code: SWAP_STALE,
  });
}

interface RowForResult {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  roomId: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
  isLocked: boolean;
  isParked: boolean;
  /** Undantag med flit; absent on a row built by hand. */
  exemptFrom?: readonly string[];
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
}

/** The change log's and the answer's shape for a lesson: MasterLessonsService's toResult. */
function resultOf(lesson: RowForResult, withExemption = true): MasterLessonResult {
  return {
    id: lesson.id,
    academicYearId: lesson.academicYearId,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: toHHMM(lesson.startTime),
    endTime: toHHMM(lesson.endTime),
    roomId: lesson.roomId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId,
    isLocked: lesson.isLocked,
    isParked: lesson.isParked,
    recurrence: lesson.recurrence,
    startDate: toDateOrNull(lesson.startDate),
    endDate: toDateOrNull(lesson.endDate),
    extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
    studentIds: lesson.participants.map((entry) => entry.studentId),
    // As MasterLessonsService's toResult, only on a lesson that has one: the log's `before` shows what a swap took away. A moved lesson has none after it.
    ...(withExemption ? exemptionKey(lesson.exemptFrom) : {}),
  };
}
