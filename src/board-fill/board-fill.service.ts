import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { LessonRecurrence, PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { BLOCK_SPLIT } from '../calendar/block-lessons';
import { judgeLessons, knowYearGroups, type JudgeItem } from '../calendar/lesson-judge';
import { ConflictReads } from '../calendar/conflict-reads';
import { dayCapBrought, dayCapOf, readCapDays } from '../calendar/day-rules-judge';
import { readsOfTransaction, readStandingDays } from '../calendar/lunch-break-reads';
import { MasterLessonsService, type MasterLessonResult } from '../calendar/master-lessons.service';
import { PossibleTimesService } from '../calendar/possible-times.service';
import { roomLockRulesOf } from '../calendar/room-locks';
import { layRoomRefusal, roomNotAllowed } from '../board-tray/lay-room';
import { grundschemaState } from '../calendar/grundschema-state';
import { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import { requireSchoolId } from '../common/utils/request-context';
import { recordRead } from '../access-log/access-log';
import { createBreather, stoppable, type Breathe } from '../common/breather';
import { outOfTime } from '../common/bulk';
import { isWriteConflict, writeConflict } from '../common/utils/prisma-errors';
import { PrismaService } from '../database/prisma.service';
import { gradeSpanOf } from '../optimization/room-eligibility';
import { abandonedAt } from '../optimization/generate-runs';
import { lockYearForRegeneration, scheduleBusyUnnamed } from '../optimization/regeneration-lock';
import { BoardTrayService, type BoardTrayResponse, type TrayBrick } from '../board-tray/board-tray.service';
import { attendanceOf, readOwnOfLessons, type OwnOfLesson } from '../board-tray/own-of-lesson';
import { batchOf, beginBatch, endBatch, type WriteBatch } from '../calendar/write-batch';
import { parkedRowsWarnings, type ParkedRowsWarning } from '../publication/parked-clashes';
import { enterGrundschemaWrite, isLockTimeout } from '../publication/publish-mode';
import { holdRowsOfLessons } from '../calendar/hold-lesson-rows';
import { lockPostsForShares } from '../resources/requirement-shares';
import { asksALessonBefore } from '../calendar/board-rast-before';
import { hasWeekRules } from '../common/week-rules';
import { SwapContext, weekRuleParams, type Landing } from '../swaps/swap-context';
import { weekRulesBroughtByWrite, type WrittenLesson } from '../swaps/week-rules-of-a-write';
import { classesWithoutBreakAmong } from '../swaps/lunch-break';
import { placedOfData } from '../common/placement-locks';
import { readSwapData, type SwapData } from '../swaps/swap-snapshot';
import { frozenFor, type RunSearch, type RunWrite } from './run-options';
import { dayLessonOf } from '../swaps/swap-reads';
import type { SoftCost, SwapLesson, SwapMove, SwapSlot } from '../swaps/swap-types';
import { keyOf } from './brick-key';
import { FILL_MAX_BRICKS, FILL_MAX_MOVED, FILL_MAX_WRITES, type FillApplyDto, type FillBrickRefDto, type FillProposeDto } from './dto/fill.dto';
import { planCards, type FillCard } from './fill-cards';
import { FILL_BLOCKED_BUDGET_MS, rulesThatShut, whatStandsInTheWay, type FillBlockedTime, type FillStoppingRule } from './fill-blockers';
import { fillByMoving, MOVABLE_REASONS, type FillMoved } from './fill-move';
import { FillReads } from './fill-reads';
import { windowOfFrames, type FillBrick, type FillCandidate, type FillLeftReason, type FillPlaced, type FillPlan } from './fill-plan';
import { planSingles, standingOf } from './fill-rast';
import { planUnits } from './fill-units';
import { cardsAmong } from './block-cards';
import { ACADEMIC_YEAR_NOT_FOUND, REQUEST_NOT_VALID } from '../common/problems';
import { BOARD_FILL_TIMED_OUT, BOARD_FILL_TOO_MANY } from '../common/problems';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';

export { BOARD_FILL_TIMED_OUT, BOARD_FILL_TOO_MANY };

/*
 * LÄGG DET SOM GÅR (E7a), THE GATEWAY: a proposal for the bricks of the tray, and "Ta in" that writes it.
 *
 * PROPOSE reads and writes nothing. It lays the bricks asked for one at a time, the one with the fewest free starts first, each on its lowest-cost
 * free start with a room the generator's rule allows (fill-plan.ts), and the judge (judgeLessons, the function POST /judge and every write ask) has
 * the last word on every start it chooses, with the lessons laid so far standing. The answer is a proposal: how many fitted, which did not and why, and
 * a `basis` that names the grundschema it was made on. It never says that something cannot be laid: a brick left over is "not laid by this", and the
 * word "går inte" belongs to the engine alone, when it has proved it (E7b).
 *
 * APPLY ("Ta in") is the only write. One transaction: the school's mode and the year's lock first (as every writer of the grundschema), the posts'
 * locks, the basis compared (409 BOARD_FILL_STALE and nothing written when anything of the year's lessons or posts has changed since the proposal was
 * read), a version saved, and then every lesson written through the tray's own write (BoardTrayService.writeBrick: the hand edit's createIn and
 * updateIn), which judges it again with the lessons before it in the database, logs it and, for a lesson on the tray that is laid back, asks the school's
 * question in Direkt (P5's requireDirectReachAnswered, inside updateIn). A lesson the judge then refuses rolls the whole write back. Each lesson is locked,
 * as a brick laid by hand is.
 *
 * THE ORDER OF THE STEPS. The parallel blocks first, as cards (E7c, fill-cards.ts), then the groups a subject has in a year with pupils from several classes, as units (E14,
 * fill-units.ts: a lesson for each group at one time, the most that can stand together when not all can), and last the bricks no card or unit took, one at a time (fill-plan.ts) with
 * the starts that grow (a lesson laid is a start for the bricks after it). Each step lays around what the one before it laid, and the judge is asked about a card's or a unit's
 * lessons together.
 *
 * NO EXEMPTION. Nothing here gives an exemption: a time that needs one is closed to the fill.
 *
 * "FÅR FLYTTA" (E7a PR 2, fill-move.ts). Nothing that stands is moved unless the schemaläggare says so, with a cap (`mayMove.max`): the bricks the fill left for want of a time
 * or a room are then asked of E5a's Gör plats, which lessons that stand in their way may go to a free place, and what it finds is `moved` in the answer (never a lesson the
 * generation keeps, a chain of two lessons at most, lessons that stand alone). Ta in writes each brick's moves first, through the hand edit's own write (MasterLessonsService.updateIn: judged,
 * logged, locked by the move, announced, the families told in Direkt), and then the brick, in the same transaction and under the same version.
 */

/** The problem `code` of an apply whose proposal is not about the grundschema as it stands now. */
export const BOARD_FILL_STALE = 'BOARD_FILL_STALE';
/** What the proposal is given to be made: after it the bricks not yet begun are left with the reason TIME (decision 8: 20 s). */
export const FILL_BUDGET_MS = 20_000;
/**
 * The longest a Ta in's transaction may live. The caller's request sends nothing until the answer, and the platform's edge closes such a request after 300 s
 * (docs/DEPLOYMENT.md §5.3): a transaction allowed to run past that would commit the lessons for a client that was told 502. 120 s is where the other writers of a
 * whole year stand (publish, a plan of exams); it leaves the answer and the lock's 5 s a wide berth under the edge.
 */
export const FILL_APPLY_CEILING_MS = 120_000;

/**
 * The transaction's time for a Ta in of this many writes (the bricks it lays and the lessons it moves for them): 10 s and 1.4 s a write, and never more than the ceiling. A write is some forty
 * to sixty statements (scripts/bench/ta-in-satser.ts and the probe's (fp-w): 36 for a move, 39 to 41 for a lesson made, 44 to 45 for one put back from the tray, 53 for one put back in
 * Direkt and 57 with a sister school) and a statement takes 17 ms to the production database and back (API log, #569; every limit must hold at 20 ms), with 0.1 to 0.3 s of the computers' own
 * time a write: the dearest of them takes 1.3 s at 20 ms. A second a write, which this was, ran out at 37 to 52 lessons put back in Direkt. FILL_MAX_WRITES keeps a Ta in to what the ceiling holds.
 */
export const applyTimeoutMs = (lessons: number): number => Math.min(FILL_APPLY_CEILING_MS, Math.max(15_000, 10_000 + lessons * 1_400));
/**
 * The code of a Ta in while a Generera of the year goes: its answer is for the grundschema it read, so a Ta in would make its write refuse (GENERATE_STALE) and throw
 * the solve away, minutes of it (g697). As Fråga motorn refuses while one goes.
 */
export const BOARD_FILL_GENERATE_RUNNING = 'BOARD_FILL_GENERATE_RUNNING';

/**
 * What a school is told when Ta in's transaction ran out of its time (Prisma's P2028 or the database's own cancelling). Left alone it reached the page as the
 * filter's anonymous 500 "An unexpected database error occurred.", which says neither that nothing was written nor what to do; and the same proposal asked again
 * runs out the same way. Each lesson is some forty round trips to the database, so what fits in the time depends on how far the database is: fewer at a time fits.
 */
function timedOut(lessons: number): ConflictException {
  const seconds = Math.round(applyTimeoutMs(lessons) / 1000);
  return new ConflictException({
    message: `Ta in hann inte på ${seconds} sekunder, så ingenting skrevs och ingen version sparades. Ta in färre åt gången: en klass eller en årskurs i taget.`,
    code: BOARD_FILL_TIMED_OUT,
    params: { lessons, seconds },
  });
}
/**
 * The id a brick has as a lesson that stands nowhere: a UUID in form and in no table. The judge names a lesson its clash rule meets by reading that lesson's row
 * (namesOf), and the fill's own lessons stand in its reads as they are laid, so a prefixed key such as `fill:<post>|<teacher>|60|1` reached Postgres as a uuid
 * and the whole proposal answered 500 (P2007) whenever the judge met a lesson the prune had not: a school with a group that replaces a subject.
 */
export function fillIdOf(key: string): string {
  const hex = createHash('sha256').update(`fill|${key}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export type FillLeftViewReason = FillLeftReason | 'BLOCK' | 'NO_TEACHER';

/** A brick as the answer names it: ids only, the page resolves the names from the lists it reads. */
export interface FillBrickView {
  key: string;
  postId: string;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  minutes: number;
  /** The lesson on the tray this brick is, or null for a brick that is no lesson yet. */
  lessonId: string | null;
}

export interface FillPlacedView extends FillBrickView {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  roomId: string | null;
  /** "Utan sal": the school has no room the generator would put the lesson in. */
  noRoom: boolean;
  /** How many starts were free for the brick when it was taken, and which of them, best first, it was laid on. */
  freeStarts: number;
  rank: number;
  costs: SoftCost[];
  /** How many lessons that stood were moved to make room for it ("får flytta"): absent for a brick laid in the free. */
  moves?: number;
  /** The parallel block the lesson was laid as part of a card of (E7c): its block's lessons are taken in together or not at all. Absent for a lesson of no block. */
  blockId?: string;
}

export interface FillLeftView extends FillBrickView {
  reason: FillLeftViewReason;
  /**
   * Only with the reason TIME: the brick was tried (the judge was asked about its first starts and refused them) and the time ran out before the rest were asked about, which is
   * not the same as a brick the time ran out before it was begun on. The page says the first of them in other words (g536 L-6).
   */
  tried?: boolean;
  /**
   * With the reason NO_FREE_START: the board rules that shut the times the brick's teacher and classes are free at (fill-blockers.ts, rulesThatShut), the one that shuts most first. Absent
   * when lessons or closed hours hold every time.
   */
  stoppedBy?: FillStoppingRule[];
  /**
   * With a reason a move can help against (NO_FREE_START, NO_ROOM, JUDGE): the times of the week the fewest lessons hold, and what each of them holds (fill-blockers.ts, E15).
   * Absent when a rule shuts every time, or nothing holds any of them.
   */
  inTheWay?: FillBlockedTime[];
}

export interface FillProposal {
  academicYearId: string;
  /** Who answered: the fill, which proves nothing. The engine's answer (E7b) is the other one. */
  answeredBy: 'FILL';
  /** The grundschema the proposal was made on; Ta in gives it back. */
  basis: string;
  /** How many bricks were asked about. */
  asked: number;
  placed: FillPlacedView[];
  left: FillLeftView[];
  /** The lessons the proposal moves to make room for bricks, each with the brick it was moved for. Empty unless the schemaläggare asked for "får flytta", and then at most the cap. */
  moved: FillMoved[];
  /**
   * The classes, among those the bricks asked for reach, that have no lunch break on a weekday already, over the locked lessons the school has (class-lunch.ts): the engine
   * refuses Generera for them whatever this proposal lays. A brick is not held off those classes and days by the rule (a landing is refused only for a break it takes), and
   * the page says so, so that a fill is not silent about a week that cannot be generated.
   */
  classesWithoutBreak?: Array<{ className: string; dayOfWeek: number; also?: string }>;
  /** The time ran out before every brick was begun: the ones not begun are in `left` with the reason TIME. */
  truncated: boolean;
  stats: { elapsedMs: number; worldMs: number; probeMs: number; costMs: number; judgeMs: number; worlds: number };
}

export interface FillApplyResult {
  academicYearId: string;
  /** The version saved before the first write: what "Ångra" goes back to. */
  versionId: string;
  laid: Array<{ key: string; lessonId: string; created: boolean; noRoom: boolean }>;
  /** The lessons that stood and were moved to make room, in the order they were written. */
  moved: string[];
  /** How many people (pupils and guardians) were told, once each, of the lessons whose published lessons moved: the moved lessons and a lesson laid back from the tray. */
  told: number;
  /** The year's grundschema as this Ta in left it: sent back as the restore's `expectedState` by its Ångra. */
  after: string;
  /** In Direkt: what this Ta in's lessons now meet of the rows of a lesson parked by hand (parked-clashes.ts). One list for the request. */
  warnings: ParkedRowsWarning[];
}

/** A Ta in that names more lessons to move than FILL_MAX_MOVED: the dialog's cap (FILL_MAY_MOVE_MAX) is the same 30 and the refusal is for MORE than that, so only a call that does not come from the dialog meets it (g577 L-8). */
export const BOARD_FILL_TOO_MANY_MOVED = 'BOARD_FILL_TOO_MANY_MOVED';

/** The lessons a Ta in writes: the bricks it lays and the lessons it moves for them (each is a hand edit's write, some forty statements), which its time is sized to. */
const writesOf = (dto: FillApplyDto): number => dto.items.reduce((count, item) => count + 1 + (item.moves?.length ?? 0), 0);
const minutesOfDay = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const clockOfMinutes = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const dateOf = (value: string | null): Date | null => (value ? new Date(`${value}T00:00:00.000Z`) : null);
/** The teachers the bricks name, as a world reads their day rules (readSwapData's `alsoTeacherIds`). */
export const teachersOfBricks = (bricks: ReadonlyArray<Pick<TrayBrick, 'teacherId' | 'coTeacherId'>>): string[] =>
  [...new Set(bricks.flatMap((brick) => [brick.teacherId, brick.coTeacherId]).filter((id): id is string => id !== null))];

export { keyOf };

export function viewOf(brick: TrayBrick): FillBrickView {
  return { key: keyOf(brick), postId: brick.postId, studentGroupId: brick.studentGroupId, subjectId: brick.subjectId, teacherId: brick.teacherId, minutes: brick.minutes, lessonId: brick.lessonId };
}

/** A brick as a lesson that stands nowhere, for the world the planner reads. */
export function lessonOfBrick(brick: TrayBrick): SwapLesson {
  return {
    id: fillIdOf(keyOf(brick)),
    subjectId: brick.subjectId,
    subjectName: '',
    studentGroupId: brick.studentGroupId,
    groupName: '',
    teacherId: brick.teacherId,
    coTeacherId: brick.coTeacherId,
    roomId: null,
    dayOfWeek: 1,
    startMinutes: 0,
    endMinutes: brick.minutes,
    recurrence: brick.recurrence as LessonRecurrence,
    startDate: brick.startDate,
    endDate: brick.endDate,
    isLocked: false,
    isGenerated: false,
    extraGroupIds: [],
    studentIds: [],
  };
}

const dayOf = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

/**
 * How the judge is asked about a proposal. "Max lektioner per dag" is counted by the board (SwapContext.dayCapPassedBy: the planners' probe of each lesson, a card's and a unit's too since no two
 * of their lessons share a class, fill-move.ts's count of a whole move and Fråga motorn's own check), which holds the week as the proposal leaves it. The database does not: it has no lesson of the proposal and still has the moved ones where they stood (`capByCaller`).
 */
const OF_A_PROPOSAL = { proposal: true, capByCaller: true } as const;

/** The brick as the lesson it is when it is one: updateIn keeps these of the lesson, so the proposal judges them too. */
export function withOwn(lesson: SwapLesson, own: OwnOfLesson | undefined): SwapLesson {
  if (!own) return lesson;
  return {
    ...lesson,
    coTeacherId: own.coTeacherId,
    recurrence: own.recurrence as LessonRecurrence,
    startDate: dayOf(own.startDate),
    endDate: dayOf(own.endDate),
    ...attendanceOf(lesson.studentGroupId, own),
  };
}

/**
 * The bricks on a day where their class has no lesson before a rast that asks for one, of all that stand in an answer of Fråga motorn, asked of them as Ta in asks what it writes. Taking one
 * away can leave a later stretch of the day without its lesson before, so it is asked again until nothing is lost.
 */
export function unfedAfterARast(data: SwapData, taken: ReadonlyArray<{ brick: TrayBrick; landing: Landing }>): Array<{ brick: TrayBrick; className: string; rast: string }> {
  const context = new SwapContext(data);
  const found: Array<{ brick: TrayBrick; className: string; rast: string }> = [];
  let left = [...taken];
  for (;;) {
    const landings = left.map((entry) => entry.landing);
    const losses = context.rastLosses(landings, new Set(landings.map(({ lesson }) => lesson.id)));
    const broken = left.flatMap((entry) => {
      const { lesson, to } = entry.landing;
      const loss = losses.find(
        (other) => other.dayOfWeek === to.dayOfWeek && to.startMinutes >= other.stretch.after && [lesson.studentGroupId, ...lesson.extraGroupIds].some((id) => context.sharersOf(other.groupId).has(id)),
      );
      return loss ? [{ entry, loss }] : [];
    });
    if (broken.length === 0) return found;
    for (const { entry, loss } of broken) found.push({ brick: entry.brick, className: context.groupName(loss.groupId), rast: loss.rast });
    const gone = new Set(broken.map(({ entry }) => entry));
    left = left.filter((entry) => !gone.has(entry));
  }
}

export function stale(): ConflictException {
  return new ConflictException({
    message: 'Grundschemat har ändrats sedan förslaget gjordes. Läs om det och försök igen. Inget ändrades.',
    code: BOARD_FILL_STALE,
  });
}

/**
 * The same refusal where the finished week is what says no (the last check of Ta in). The year's lock is held from before the basis is compared, so no lesson has changed: a rule, a rast or
 * a class list has, and `params.reason` lets the page say so.
 */
export function staleRules(): ConflictException {
  return new ConflictException({
    message: 'En regel, en rast eller en klasslista har ändrats sedan förslaget gjordes. Läs om det och försök igen. Inget ändrades.',
    code: BOARD_FILL_STALE,
    params: { reason: 'RULES' },
  });
}

@Injectable()
export class BoardFillService {
  /** The time a proposal is given, in milliseconds: a field so that a probe on a loaded host can be given more. */
  budgetMs = FILL_BUDGET_MS;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tray: BoardTrayService,
    private readonly masters: MasterLessonsService,
    private readonly possible: PossibleTimesService,
    private readonly versions: ScheduleVersionsService,
  ) {}

  // ---------------------------------------------------------------------------
  // The proposal.
  // ---------------------------------------------------------------------------

  async propose(dto: FillProposeDto, user: AuthenticatedUser, run?: RunSearch): Promise<FillProposal> {
    return this.prisma.withRls(
      user,
      async (tx) => {
        // What no brick of the proposal can change is read once (write-batch.ts; judgeLaid says why it is safe): the proposal lays nothing in the database, its bricks stand in `FillReads`, and the
        // judge is asked for every start of every brick. The only write of the transaction is the read log of the teachers' employment (`recordRead`), which no fact the batch keeps depends on.
        // A transaction that has a batch already (a Ta in's, which holds the year exclusively) keeps it: beginning another would put the first one out of reach, and ending this one would delete it.
        const own = batchOf(tx) === null;
        const batch = own ? beginBatch(tx, { exclusive: false }) : batchOf(tx)!;
        try {
          return await this.proposeIn(tx, dto, user, batch, run);
        } finally {
          if (own) endBatch(tx);
        }
      },
      { timeoutMs: (run?.budgetMs ?? this.budgetMs) + 30_000 },
    );
  }

  /** The proposal in the transaction it is made in: the way it was, with no batch begun. */
  private async proposeIn(tx: PrismaClient, dto: FillProposeDto, user: AuthenticatedUser, batch?: WriteBatch, run?: RunSearch): Promise<FillProposal> {
    {
      {
        // One for the whole proposal: the API is one process, and every other request of it waits while this one counts (common/breather.ts).
        const breathe = run?.stopAsked ? stoppable(createBreather(), run.stopAsked) : createBreather();
        // The time the proposal is given: a run of F1's own where it asks, the request's else.
        const budget = run?.budgetMs ?? this.budgetMs;
        const trayOfYear = await this.tray.trayIn(tx, dto.academicYearId, undefined);
        // The teachers of the bricks too: a teacher none of whose lessons stands is ranked by his day limit as well (g567 L-9).
        const data = frozenFor(await readSwapData(tx, user, dto.academicYearId, { alsoTeacherIds: teachersOfBricks(trayOfYear.bricks) }), run);
        // The snapshot holds every group of the year: the batch need not read them again.
        if (batch) void knowYearGroups(batch, data.academicYearId, data.groups.map((group) => group.id));
        const asked = this.bricksAsked(dto, trayOfYear, data);
        // The parallel blocks laid as cards (E7c, block-cards.ts): whole ones among what is asked, with nothing of them left for Generera. The rest of the block bricks are left BLOCK.
        const cards = cardsAmong(trayOfYear.bricks, asked);
        const inCards = new Set(cards.flatMap((card) => card.bricks.map(keyOf)));
        const layable = (brick: TrayBrick): boolean => brick.cannotPlace === null || inCards.has(keyOf(brick));
        // Ta in takes in at most FILL_MAX_BRICKS lessons (its DTO and its transaction are sized to it), so a proposal longer than that could never be taken in: a school
        // that fills a year from nothing would be given 700 lessons and refused 400 "items must contain no more than 600 elements" when it said yes.
        const placeable = asked.filter(layable).length;
        if (placeable > FILL_MAX_BRICKS && run?.countOnly !== true) {
          throw new BadRequestException({
            message: `Det är ${placeable} brickor att lägga, och ett förslag rymmer högst ${FILL_MAX_BRICKS}: Ta in skriver allt i ett steg som måste hinna före tidsgränsen. Fyll en klass eller en årskurs i taget.`,
            code: BOARD_FILL_TOO_MANY,
            params: { asked: placeable, max: FILL_MAX_BRICKS, kind: 'BRICKS' },
          });
        }

        const bricks = asked.filter(layable);
        const left: FillLeftView[] = asked.filter((brick) => !layable(brick)).map((brick) => ({ ...viewOf(brick), reason: brick.cannotPlace as FillLeftViewReason }));
        const byKey = new Map(asked.map((brick) => [keyOf(brick), brick]));
        const basis = await this.basisOf(tx, dto.academicYearId, trayOfYear);

        if (bricks.length === 0) return this.answer(dto.academicYearId, basis, asked.length, [], left, [], false, { elapsedMs: 0, worldMs: 0, probeMs: 0, costMs: 0, judgeMs: 0, worlds: 0 });

        // A brick that is a lesson on the tray is that lesson, and the write that takes it in (updateIn) judges it with what it has: its other classes, the pupils
        // named on it and the weeks it runs. The proposal must ask the judge the same, or Ta in refuses (409) what the proposal said fitted.
        const own = await this.ownOfLessons(tx, bricks);
        const fillBricks: FillBrick[] = bricks.map((brick) => ({ key: keyOf(brick), lesson: withOwn(lessonOfBrick(brick), own.get(brick.lessonId ?? '')) }));
        await breathe();
        const facts = await this.possible.worldFactsOf(tx, data);
        const initial = new SwapContext(data, { unplaced: fillBricks.map((brick) => brick.lesson), ...facts });
        await breathe();
        const possible = await this.possible.worldOf(tx, data, initial, fillBricks.map((brick) => brick.lesson));
        const reads = new FillReads(data.lessons);
        await breathe();
        await reads.warm(tx, data);
        const judgeWorld = { academicYearId: data.academicYearId, schoolId: data.schoolId, basis: data.basis, gradeNumbering: data.gradeNumbering, ...placedOfData(data) };

        const world = { data, rooms: possible.rooms, wishes: possible.wishes, needsOf: possible.needsOf, ...(possible.lockedRoomsOf ? { lockedRoomsOf: possible.lockedRoomsOf } : {}), ...facts };
        const window = windowOfFrames(data);
        const proposalStart = Date.now();
        const byBrickKey = new Map(fillBricks.map((brick) => [brick.key, brick]));
        // The blocks first, whole or not at all: they are the hardest to place, and the single bricks are then laid around them.
        const fillCards: FillCard[] = cards.map((card) => ({ blockId: card.blockId, bricks: card.bricks.map((brick) => byBrickKey.get(keyOf(brick))!) }));
        const blocks =
          fillCards.length === 0
            ? { placed: [], left: [], standing: [] as SwapLesson[] }
            : await planCards(world, fillCards, window, {
                stepMinutes: 5,
                starts: 'POINTS',
                budgetMs: budget,
                breathe,
                judge: (card, blockSoFar) => this.judgeCard(tx, judgeWorld, card, blockSoFar, reads, breathe),
                onPlaced: (laid) => laid.forEach((entry) => reads.add(standingOf(entry))),
              });
        const aroundBlocks = blocks.standing.length === 0 ? world : { ...world, data: { ...data, lessons: [...data.lessons, ...blocks.standing] } };
        // The groups a subject has in a year (pupils from several classes) are laid as one unit, a lesson for each group at one time (E14, fill-units.ts); what no unit lays goes on one at a time.
        const withoutBlocks = fillBricks.filter((brick) => !inCards.has(brick.key));
        const units = await planUnits(aroundBlocks, withoutBlocks, window, {
          stepMinutes: 5,
          starts: 'POINTS',
          growStarts: true,
          budgetMs: budget - (fillCards.length === 0 ? 0 : Date.now() - proposalStart),
          breathe,
          judge: (card, blockSoFar) => this.judgeCard(tx, judgeWorld, card, blockSoFar, reads, breathe),
          onPlaced: (laid) => laid.forEach((entry) => reads.add(standingOf(entry))),
        });
        const around = units.standing.length === 0 ? aroundBlocks : { ...aroundBlocks, data: { ...aroundBlocks.data, lessons: [...aroundBlocks.data.lessons, ...units.standing] } };
        const singles = units.singles;
        // Where a rast asks for a lesson before it the bricks are laid first and repaired after (fill-rast.ts); elsewhere this is one call of the planner.
        const planned = await planSingles(around, singles, window, {
          order: 'FEWEST',
          choice: 'KEEP_OPEN',
          stepMinutes: 5,
          starts: 'POINTS',
          growStarts: true,
          // What the blocks and the units took is taken from the single bricks' time; with none left they are left TIME at once.
          budgetMs: budget - (fillCards.length === 0 && units.stats.cards === 0 ? 0 : Date.now() - proposalStart),
          breathe,
          judge: async (candidate) => (await judgeLessons(tx, this.masters, judgeWorld, [this.judgeItemOf(candidate)], { reads, ...OF_A_PROPOSAL, breathe }))[0]!.ok,
          onPlaced: (placed: FillPlaced) => reads.add({ ...placed.brick.lesson, dayOfWeek: placed.dayOfWeek, startMinutes: placed.startMinutes, endMinutes: placed.endMinutes, roomId: placed.roomId, isLocked: true }),
        }, reads);

        // "Får flytta": the bricks the plan left for want of a time or a room, laid by moving the lessons that stand in their way, up to the cap, with what the proposal's time has left.
        let plan: FillPlan = planned;
        let moved: FillMoved[] = [];
        if (dto.mayMove !== undefined) {
          const moving = await fillByMoving(around, window, planned.placed, planned.left, {
            maxMoved: dto.mayMove.max,
            // Ta in writes every lesson of the proposal, the block cards' too, and refuses more than FILL_MAX_WRITES: the move round counts the bricks it laid and the lessons it moves, so the cards (which it
            // never sees) are taken off what it may write, or a proposal of cards, bricks and moves could be one that Ta in answers 400 BOARD_FILL_TOO_MANY.
            maxWrites: FILL_MAX_WRITES - blocks.placed.length - units.placed.length,
            deadline: proposalStart + budget,
            stepMinutes: 5,
            starts: 'POINTS',
            breathe,
            judge: (sets, context, unplacedIds) => this.judgeMoves(tx, judgeWorld, context, sets, reads, unplacedIds, breathe),
            onPlaced: (laidNow, movedNow) => {
              for (const change of movedNow) reads.relocate(change.before, change.after);
              reads.add({ ...laidNow.brick.lesson, dayOfWeek: laidNow.dayOfWeek, startMinutes: laidNow.startMinutes, endMinutes: laidNow.endMinutes, roomId: laidNow.roomId, isLocked: true });
            },
          });
          plan = { ...planned, placed: [...planned.placed, ...moving.placed], left: moving.left };
          moved = moving.moved;
        }

        const placedEntries = [...blocks.placed, ...units.placed, ...plan.placed];
        const leftEntries = [...blocks.left, ...plan.left];
        const placed: FillPlacedView[] = placedEntries.map((entry) => ({
          ...viewOf(byKey.get(entry.brick.key)!),
          ...(inCards.has(entry.brick.key) ? { blockId: byKey.get(entry.brick.key)!.blockId! } : {}),
          dayOfWeek: entry.dayOfWeek,
          startMinutes: entry.startMinutes,
          endMinutes: entry.endMinutes,
          roomId: entry.roomId,
          noRoom: entry.roomId === null,
          freeStarts: entry.freeStarts,
          rank: entry.rank,
          costs: entry.costs,
          ...(entry.moves !== undefined ? { moves: entry.moves } : {}),
        }));
        // What stands in the way of each brick left for want of a time or a room, in the school as the proposal leaves it: what stands (the moved where they were moved) and what was laid.
        const movedTo = new Map(moved.map((entry) => [entry.lessonId, entry.to]));
        const after = [
          ...around.data.lessons.map((lesson) => {
            const to = movedTo.get(lesson.id);
            return to ? { ...lesson, dayOfWeek: to.dayOfWeek, startMinutes: to.startMinutes, endMinutes: to.endMinutes, roomId: to.roomId, isLocked: true, isGenerated: false } : lesson;
          }),
          ...plan.placed.map(standingOf),
        ];
        const proposed = new Set([...blocks.standing, ...units.standing, ...plan.placed.map((entry) => entry.brick.lesson)].map((lesson) => lesson.id));
        // A sentence under a brick, not part of what the proposal lays: it has its own short time after the proposal's, and a fault in it leaves the sentences out and not the proposal.
        let inTheWay = new Map<string, FillBlockedTime[]>();
        let stoppedBy = new Map<string, FillStoppingRule[]>();
        // Only counted: nobody reads why a brick was left, and each of the two questions may take its whole time.
        if (run?.countOnly !== true) try {
          // Each question has its own deadline. The rule that stopped a brick takes tens of milliseconds on a school of 724 bricks, but the search for what stands in the way
          // of them takes the whole of its time on such a school, and Lägg ett första schema makes room by what it finds (Gör plats): none of it is the rules' to use.
          stoppedBy = await rulesThatShut(
            { ...around, data: { ...around.data, lessons: after } },
            window,
            leftEntries.filter((entry) => entry.reason === 'NO_FREE_START').map((entry) => entry.brick),
            { stepMinutes: 5, starts: 'POINTS', deadline: Date.now() + FILL_BLOCKED_BUDGET_MS, breathe },
          );
          inTheWay = await whatStandsInTheWay(
            { ...around, data: { ...around.data, lessons: after } },
            window,
            leftEntries.filter((entry) => MOVABLE_REASONS.has(entry.reason)).map((entry) => entry.brick),
            proposed,
            { stepMinutes: 5, starts: 'POINTS', deadline: Date.now() + FILL_BLOCKED_BUDGET_MS, breathe },
          );
        } catch (error) {
          Logger.warn(`Vad som står i vägen kunde inte läsas för förslaget: ${error instanceof Error ? error.message : String(error)}`, BoardFillService.name);
        }
        for (const entry of leftEntries) {
          const times = inTheWay.get(entry.brick.key);
          const rules = stoppedBy.get(entry.brick.key);
          left.push({ ...viewOf(byKey.get(entry.brick.key)!), reason: entry.reason, ...(entry.reason === 'TIME' && entry.freeStarts >= 0 ? { tried: true } : {}), ...(rules ? { stoppedBy: rules } : {}), ...(times && times.length > 0 ? { inTheWay: times } : {}) });
        }
        // A teacher's day or stretch counted against a limit of their post is a read of that post (HR data): the cost every start was ranked by read it, for each brick
        // that was costed (laid, or tried and refused by the judge), and for each lesson moved (its teacher's day changes as much as the brick's). Möjliga tider, Vad får plats and the swap search
        // record the same read (EMPLOYMENT).
        // A brick the time ran out on in the middle of the second round was costed too (its freeStarts is not -1, which is what a brick that was never begun has).
        // And a brick the limit of days shuts out of every free time (stoppedBy): the answer says so, and that is the post read.
        const costed = [
          ...planned.alsoCosted,
          ...placedEntries.map((entry) => entry.brick),
          ...leftEntries.filter((entry) => entry.reason === 'JUDGE' || (entry.reason === 'TIME' && entry.freeStarts >= 0) || stoppedBy.get(entry.brick.key)?.includes('TEACHER_DAYS') === true).map((entry) => entry.brick),
        ];
        // A lesson that moves is costed with BOTH its teachers (swap-soft.ts: "Teachers: both of a lesson's"), as the swap search records both (swaps.service.ts); FillMoved names the teacher only, so
        // the co-teacher is read from the lesson as the world holds it.
        const coTeacherOf = new Map(data.lessons.map((lesson) => [lesson.id, lesson.coTeacherId]));
        const teachers = [...costed.flatMap((brick) => [brick.lesson.teacherId, brick.lesson.coTeacherId]), ...moved.flatMap((entry) => [entry.teacherId, coTeacherOf.get(entry.lessonId) ?? null])];
        await recordRead(tx, 'EMPLOYMENT', teachers.filter((id): id is string => id !== null && data.postLimited.has(id)), user.channel);
        const answer = this.answer(dto.academicYearId, basis, asked.length, placed, left, moved, leftEntries.some((entry) => entry.reason === 'TIME'), plan.stats);
        return { ...answer, classesWithoutBreak: classesWithoutBreakAmong(data, fillBricks.map((brick) => brick.lesson)) };
      }
    }
  }

  /**
   * The judge's word on a whole card (E7c): each of its lessons is asked with the others of the card, and the block's cards laid before it, standing beside it for the class's
   * lunch rule (`alongside`). That they do not clash with each other the planner has asked already (fill-cards.ts).
   */
  private async judgeCard(
    tx: PrismaClient,
    judgeWorld: { academicYearId: string; schoolId: string; basis: SwapData['basis']; gradeNumbering: SwapData['gradeNumbering'] },
    card: readonly FillCandidate[],
    blockSoFar: readonly FillPlaced[],
    reads: FillReads,
    breathe?: Breathe,
  ): Promise<boolean> {
    const beside = [...blockSoFar, ...card].map((entry) => ({ entry, lesson: { ...entry.brick.lesson, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId } }));
    const items = card.map((candidate) => ({
      ...this.judgeItemOf(candidate),
      alongside: beside.filter((other) => other.entry !== candidate && other.lesson.dayOfWeek === candidate.dayOfWeek).map((other) => dayLessonOf(other.lesson)),
    }));
    return (await judgeLessons(tx, this.masters, judgeWorld, items, { reads, ...OF_A_PROPOSAL, ...(breathe ? { breathe } : {}) })).every((verdict) => verdict.ok);
  }

  /** The lessons on the tray that the bricks asked for are, with what each has of its own. One read, and none when no brick is a lesson. */
  private ownOfLessons(tx: PrismaClient, bricks: readonly TrayBrick[]): Promise<Map<string, OwnOfLesson>> {
    return readOwnOfLessons(tx, bricks.flatMap((brick) => (brick.lessonId === null ? [] : [brick.lessonId])));
  }

  /** The judge's item for a candidate: a lesson that does not exist yet, standing nowhere, with no exemption asked. */
  private judgeItemOf(candidate: FillCandidate): JudgeItem {
    const lesson = candidate.brick.lesson;
    return {
      lesson: { id: null, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
      candidate: {
        dayOfWeek: candidate.dayOfWeek,
        startMinutes: candidate.startMinutes,
        endMinutes: candidate.endMinutes,
        teacherId: lesson.teacherId,
        coTeacherId: lesson.coTeacherId,
        roomId: candidate.roomId,
        extraGroupIds: lesson.extraGroupIds,
        studentIds: lesson.studentIds,
        recurrence: lesson.recurrence,
        startDate: dateOf(lesson.startDate),
        endDate: dateOf(lesson.endDate),
      },
      stands: null,
    };
  }

  /**
   * The judge's items for a set of moves asked as ONE move: each moving lesson is left out of where it stood and laid, for the others, where it goes; the brick, which stands
   * nowhere, has no place to "låt stå" from and every rule is asked of it (as SwapsService.itemsOf does, which is E5a's and not called from here).
   */
  private itemsOfMoves(context: SwapContext, moves: readonly SwapMove[], unplacedIds: ReadonlySet<string>): JudgeItem[] {
    const movingIds = moves.map((move) => move.lessonId).filter((id) => !unplacedIds.has(id));
    const landed = moves.map((move) => ({ id: move.lessonId, day: move.to.dayOfWeek, row: dayLessonOf(context.standingAt(move)!, move.to) }));
    return moves.map((move) => {
      const lesson = context.lessonById.get(move.lessonId)!;
      const landsIn = move.room?.to ?? lesson.roomId;
      const weeks = { recurrence: lesson.recurrence, startDate: dateOf(lesson.startDate), endDate: dateOf(lesson.endDate) };
      return {
        lesson: { id: unplacedIds.has(lesson.id) ? null : lesson.id, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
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

  /** The judge's verdict on each set of moves, each as ONE move: one call for all the sets. */
  private async judgeMoves(
    tx: PrismaClient,
    judgeWorld: { academicYearId: string; schoolId: string; basis: SwapData['basis']; gradeNumbering: SwapData['gradeNumbering'] },
    context: SwapContext,
    sets: ReadonlyArray<readonly SwapMove[]>,
    reads: FillReads,
    unplacedIds: ReadonlySet<string>,
    breathe?: Breathe,
  ): Promise<boolean[]> {
    const owner: number[] = [];
    const items = sets.flatMap((moves, index) => {
      const own = this.itemsOfMoves(context, moves, unplacedIds);
      for (let at = 0; at < own.length; at += 1) owner.push(index);
      return own;
    });
    const verdicts = await judgeLessons(tx, this.masters, judgeWorld, items, { reads, ...OF_A_PROPOSAL, ...(breathe ? { breathe } : {}) });
    const ok = sets.map(() => true);
    verdicts.forEach((verdict, index) => {
      if (!verdict.ok) ok[owner[index]!] = false;
    });
    return ok;
  }

  /**
   * The places the engine laid the bricks at, asked of the judge as a hand edit is (FRÅGA MOTORN, E7b): in the world as it stands now, each brick laid standing for the next, in the order of the
   * keys. The engine's rules are not the judge's (the school's own LOCK rules for rooms, the weeks, the lunch of the pupils' classes, what a hand edit has been taught since), and a place the judge
   * refuses is not proposed: the refusal is returned as the judge gave it, for the page to say as it says a hand edit's, and nothing is written. A brick the engine put in no room has none, as
   * the fill's own "Utan sal".
   *
   * THE JUDGE READS WHAT NO BRICK CAN CHANGE ONCE (write-batch.ts). The question writes nothing: no brick is laid in the database, the bricks laid so far stand in `FillReads`, and the
   * transaction (the caller's `withRls`) holds the tray, the basis, the snapshot and this. So what the judge reads of a weekday that none of that changes (the ramtider, the meals, the rules
   * on årskurser, what a class has closed, the other schools' loans, the year's numbering) is the same for every brick of it, and the judge asks it once per weekday and not once per brick:
   * 786 statements for 80 bricks as it was, 91 with it (scripts/test/probe-fraga-motorn.ts (fm-i)). `exclusive: false` says this transaction does not hold the year's lock exclusively: the flag is read by `createIn` and
   * `updateIn` alone (when it is true they skip the hand edit's shared lock on the year), and neither runs here, nor does anything else in the transaction write what a fact the batch keeps is read from.
   * The batch is ended whatever the judge does, and the transaction keeps nothing of it. scripts/test/probe-judgelaid-orakel.ts holds the answer to the one without a batch.
   */
  async judgeLaid(
    tx: PrismaClient,
    data: SwapData,
    bricks: readonly TrayBrick[],
    laid: ReadonlyArray<{ key: string; dayOfWeek: number; startMinutes: number; endMinutes: number; roomId: string | null }>,
    /** Bricks of a proposal the question holds where they were proposed: they stand, for the judge, as the lessons they would be. */
    standing: ReadonlyArray<{ key: string; dayOfWeek: number; startMinutes: number; endMinutes: number; roomId: string | null }> = [],
  ): Promise<{ placed: FillPlacedView[]; refused: Array<{ brick: TrayBrick; refusals: Array<{ reason: string; params: Record<string, unknown> }> }> }> {
    // A transaction that has a batch already (a Ta in's) keeps it: see propose.
    const own = batchOf(tx) === null;
    const batch = own ? beginBatch(tx, { exclusive: false }) : batchOf(tx)!;
    try {
      return await this.judgeLaidIn(tx, data, bricks, laid, standing, batch);
    } finally {
      if (own) endBatch(tx);
    }
  }

  /** The question in the transaction it is asked in: with `batch` the batch begun for it, and without one the way it was (what the oracle holds the batch to). */
  private async judgeLaidIn(
    tx: PrismaClient,
    data: SwapData,
    bricks: readonly TrayBrick[],
    laid: ReadonlyArray<{ key: string; dayOfWeek: number; startMinutes: number; endMinutes: number; roomId: string | null }>,
    standing: ReadonlyArray<{ key: string; dayOfWeek: number; startMinutes: number; endMinutes: number; roomId: string | null }>,
    batch?: WriteBatch,
  ): Promise<{ placed: FillPlacedView[]; refused: Array<{ brick: TrayBrick; refusals: Array<{ reason: string; params: Record<string, unknown> }> }> }> {
    const byKey = new Map(bricks.map((brick) => [keyOf(brick), brick]));
    // The snapshot holds every group of the year: the batch need not read them again.
    if (batch) void knowYearGroups(batch, data.academicYearId, data.groups.map((group) => group.id));
    const own = await this.ownOfLessons(tx, bricks);
    const reads = new FillReads(data.lessons);
    await reads.warm(tx, data);
    const held: SwapLesson[] = [];
    /** The bricks that stand in the answer, held or let through, each where it stands: what Ta in would write. */
    const taken: Array<{ brick: TrayBrick; landing: Landing }> = [];
    for (const entry of standing) {
      const brick = byKey.get(entry.key);
      if (!brick) continue;
      const lesson = { ...withOwn(lessonOfBrick(brick), own.get(brick.lessonId ?? '')), dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId, isLocked: true, isGenerated: false };
      reads.add(lesson);
      held.push(lesson);
      taken.push({ brick, landing: { lesson, to: { dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes } } });
    }
    // "Max lektioner per dag", ämnesfördelningen, the teachers' days and the lesson a rast asks before it (OF_A_PROPOSAL): the week with the held bricks standing, and each laid one that was
    // let through standing for the next.
    const week = data.maxLessonsPerDay == null && !hasWeekRules(data.posts, data.teacherRules) && !asksALessonBefore(data.rasts) ? null : new SwapContext(held.length === 0 ? data : { ...data, lessons: [...data.lessons, ...held] });
    const accepted: Landing[] = [];
    const judgeWorld = { academicYearId: data.academicYearId, schoolId: data.schoolId, basis: data.basis, gradeNumbering: data.gradeNumbering, ...placedOfData(data) };
    const placed: FillPlacedView[] = [];
    const refused: Array<{ brick: TrayBrick; refusals: Array<{ reason: string; params: Record<string, unknown> }> }> = [];
    // By key, as ever. Where a rast asks for a lesson before it, the earlier time first: a brick after the rast is one the day may not lose its lesson before it by, and is asked with the
    // bricks of the morning already let through.
    const byTime = asksALessonBefore(data.rasts);
    for (const entry of [...laid].sort((a, b) => (byTime ? a.startMinutes - b.startMinutes : 0) || a.key.localeCompare(b.key))) {
      const brick = byKey.get(entry.key)!;
      const lesson = withOwn(lessonOfBrick(brick), own.get(brick.lessonId ?? ''));
      const candidate: FillCandidate = { brick: { key: entry.key, lesson }, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId };
      const verdict = (await judgeLessons(tx, this.masters, judgeWorld, [this.judgeItemOf(candidate)], { reads, ...OF_A_PROPOSAL }))[0]!;
      const to = { dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes };
      const landing: Landing = { lesson: { ...lesson, roomId: entry.roomId }, to };
      // The ones let through before broke no day and no rule, so a day found on this brick's weekday for one of its classes is brought past by this brick, and a week made worse is its doing.
      const gone = new Set([...accepted.map((other) => other.lesson.id), lesson.id]);
      const worse = week?.weekRulesPassedBy([...accepted, landing], gone) ?? null;
      const lost = week?.rastBeforeLost([...accepted, landing], gone) ?? null;
      const full = (week?.dayCapPassedBy([...accepted, landing], gone) ?? []).filter(
        (found) => found.dayOfWeek === to.dayOfWeek && (found.groupId === lesson.studentGroupId || lesson.extraGroupIds.includes(found.groupId)),
      );
      const refusals = [
        ...(verdict.ok ? [] : verdict.refusals.map((refusal) => ({ reason: refusal.reason as string, params: refusal.params as Record<string, unknown> }))),
        ...full.map((found) => ({ reason: 'DAY_CAP', params: { className: week!.groupName(found.groupId), day: found.dayOfWeek, count: found.count, cap: found.cap } as Record<string, unknown> })),
        ...(worse === null ? [] : [{ reason: worse.code, params: weekRuleParams(worse) as Record<string, unknown> }]),
        ...(lost === null ? [] : [{ reason: 'RAST_BEFORE', params: { className: week!.groupName(lost.groupId), rast: lost.rast } as Record<string, unknown> }]),
      ];
      if (refusals.length > 0) {
        refused.push({ brick, refusals });
        continue;
      }
      accepted.push(landing);
      taken.push({ brick, landing });
      reads.add({ ...lesson, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId, isLocked: true, isGenerated: false });
      placed.push({ ...viewOf(brick), dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId, noRoom: entry.roomId === null, freeStarts: 0, rank: 1, costs: [] });
    }
    // A held brick was laid with the engine's bricks in mind: where the judge has refused one before a rast, what stood on it goes too. Without held bricks the order above has asked it.
    const unfed = held.length > 0 && asksALessonBefore(data.rasts) ? unfedAfterARast(data, taken) : [];
    for (const { brick, className, rast } of unfed) refused.push({ brick, refusals: [{ reason: 'RAST_BEFORE', params: { className, rast } }] });
    const gone = new Set(unfed.map(({ brick }) => keyOf(brick)));
    return { placed: placed.filter((entry) => !gone.has(entry.key)), refused };
  }

  private answer(
    academicYearId: string,
    basis: string,
    asked: number,
    placed: FillPlacedView[],
    left: FillLeftView[],
    moved: FillMoved[],
    truncated: boolean,
    stats: FillProposal['stats'],
  ): FillProposal {
    return {
      academicYearId,
      answeredBy: 'FILL',
      basis,
      asked,
      placed,
      left,
      moved,
      truncated,
      stats: { elapsedMs: stats.elapsedMs, worldMs: stats.worldMs, probeMs: stats.probeMs, costMs: stats.costMs, judgeMs: stats.judgeMs, worlds: stats.worlds },
    };
  }

  /** The bricks the request asks for, in the tray's order. A brick named that is no brick of the tray is 409: the page read another picture. Fråga motorn (ask-engine.service.ts) asks for the same. */
  bricksAsked(dto: FillProposeDto, tray: BoardTrayResponse, data: SwapData): TrayBrick[] {
    switch (dto.scope) {
      case 'SCHOOL':
        return tray.bricks;
      case 'CLASS': {
        if (dto.studentGroupId === undefined) throw new BadRequestException({ message: 'studentGroupId: name the class to fill.', code: REQUEST_NOT_VALID, params: { reason: 'CLASS_MISSING' } });
        return tray.bricks.filter((brick) => brick.studentGroupId === dto.studentGroupId);
      }
      case 'GRADE': {
        if (dto.gradeLevel === undefined) throw new BadRequestException({ message: 'gradeLevel: name the year to fill.', code: REQUEST_NOT_VALID, params: { reason: 'YEAR_MISSING' } });
        const inYear = new Map<string, boolean>();
        const grade = dto.gradeLevel;
        return tray.bricks.filter((brick) => {
          let hit = inYear.get(brick.studentGroupId);
          if (hit === undefined) {
            const span = gradeSpanOf(data.rosters, [brick.studentGroupId]);
            hit = span !== null && span.min <= grade && grade <= span.max;
            inYear.set(brick.studentGroupId, hit);
          }
          return hit;
        });
      }
      case 'BRICKS': {
        if (dto.bricks === undefined) throw new BadRequestException({ message: 'bricks: name the bricks to fill.', code: REQUEST_NOT_VALID, params: { reason: 'BRICKS_MISSING' } });
        const wanted = new Set(dto.bricks.map((ref: FillBrickRefDto) => keyOf({ postId: ref.postId, teacherId: ref.teacherId ?? null, minutes: ref.minutes, nth: ref.nth })));
        const found = tray.bricks.filter((brick) => wanted.has(keyOf(brick)));
        if (found.length !== wanted.size) throw stale();
        return found;
      }
    }
  }

  /**
   * What the proposal was made on: the year's lessons and posts as the tray reads them. A lesson written, moved, parked or deleted by anyone changes
   * it (the count and the last change of the year's lessons), and so does a post asked for more or fewer lessons (the tray's keys of every part).
   */
  async basisOf(tx: PrismaClient, academicYearId: string, tray: BoardTrayResponse): Promise<string> {
    const [lessons, posts] = await Promise.all([
      tx.masterLesson.aggregate({ where: { academicYearId }, _count: { _all: true }, _max: { updatedAt: true } }),
      tx.teachingRequirement.aggregate({ where: { academicYearId }, _count: { _all: true }, _max: { updatedAt: true } }),
    ]);
    const parts = [...new Set(tray.bricks.map((brick) => `${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}|${brick.partKey}`))].sort();
    return createHash('sha256')
      .update(JSON.stringify([lessons._count._all, lessons._max.updatedAt?.toISOString() ?? null, posts._count._all, posts._max.updatedAt?.toISOString() ?? null, parts]))
      .digest('hex')
      .slice(0, 32);
  }

  // ---------------------------------------------------------------------------
  // "Ta in".
  // ---------------------------------------------------------------------------

  async apply(dto: FillApplyDto, user: AuthenticatedUser, run?: RunWrite): Promise<FillApplyResult> {
    try {
      return await this.applyIn(dto, user, run);
    } catch (error) {
      if (isWriteConflict(error)) throw writeConflict();
      // The transaction was rolled back when its time ran out, so a second try is as safe as the first (a connection that never came free is the filter's 503 DATABASE_BUSY).
      if (outOfTime(error) === 'ran out') throw timedOut(writesOf(dto));
      // The year's lock's 5 s hold to the COMMIT too, where the rule against a double booking takes the year's lesson lock (ML409): a wait past them ends the transaction with a 55P03 from the commit,
      // which no catch inside the body sees. 409 SCHEDULE_BUSY with nothing written, as a restore answers it (g675 I-3).
      if (isLockTimeout(error)) throw scheduleBusyUnnamed();
      throw error;
    }
  }

  private applyIn(dto: FillApplyDto, user: AuthenticatedUser, run?: RunWrite): Promise<FillApplyResult> {
    // The bricks and the lessons moved for them are writes alike, and the time Ta in is given is sized to at most FILL_MAX_WRITES of them: a request with more is refused before it begins.
    if (writesOf(dto) > FILL_MAX_WRITES) {
      throw new BadRequestException({
        message: `Det är ${writesOf(dto)} skrivningar (brickor och flyttade lektioner), och Ta in rymmer högst ${FILL_MAX_WRITES}: det måste hinna före tidsgränsen. Ta färre åt gången.`,
        code: BOARD_FILL_TOO_MANY,
        params: { asked: writesOf(dto), max: FILL_MAX_WRITES, kind: 'WRITES' },
      });
    }
    const keys = dto.items.map((item) => item.key);
    if (new Set(keys).size !== keys.length) throw new BadRequestException({ message: 'items: a brick is named twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
    // The lessons that stand and are moved first (fill-move.ts): at most the most one Ta in moves, and no lesson twice.
    const moves = dto.items.flatMap((item) => item.moves ?? []);
    if (moves.length > FILL_MAX_MOVED) {
      throw new BadRequestException({
        message: `Ta in flyttar högst ${FILL_MAX_MOVED} lektioner som redan ligger. Ta färre åt gången.`,
        code: BOARD_FILL_TOO_MANY_MOVED,
        params: { max: FILL_MAX_MOVED },
      });
    }
    if (new Set(moves.map((move) => move.lessonId)).size !== moves.length) throw new BadRequestException({ message: 'items: a lesson is moved twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
    return this.prisma.withRls(
      user,
      async (tx) => {
        const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
        // The year is the school's before its lock is taken (the row is read under row-level security, so another school's year is not found): an exclusive lock on a
        // year that is nobody's here would queue the school that owns it behind a stranger's request, and every hand edit of that school behind the queue.
        // With the same statement, whether the year has a lesson parked by hand: its published rows can lie under what is laid here (the warnings at the end).
        const year = await tx.academicYear.findUnique({ where: { id: dto.academicYearId }, select: { id: true, _count: { select: { masterLessons: { where: { isParked: true, schoolId: requireSchoolId(user) } } } } } });
        if (!year) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
        // A run (F1) reads what stands before this write, under the same lock (RunWrite.enter).
        await run?.enter?.(tx);
        // The year's lock EXCLUSIVE, as the three other writers of many lessons take it (Generera's persist, an apply of a candidate, a restore): a hand edit takes it
        // shared and runs beside others, which is right for one lesson and wrong for a Ta in. Two proposals made on the same basis (two administrators filling two
        // classes of one teacher) both pass the basis and the judge when each reads the grundschema without the other's uncommitted lessons, and both commit: a
        // teacher and a room in two places at once, locked. The second Ta in now queues for up to 5 s (409 SCHEDULE_BUSY) and, when it gets the lock, reads the
        // grundschema after the first, so its basis is stale (409 BOARD_FILL_STALE) and nothing is written.
        await lockYearForRegeneration(tx, dto.academicYearId);
        // Asked under the year's lock, which a start of Generera takes shared: no run begins while this one writes, and one that goes is seen. A run whose instance has
        // died holds nothing off (abandonedAt), as it holds off no other start.
        const runs = await tx.optimizationJob.findMany({ where: { academicYearId: dto.academicYearId, status: { in: ['PENDING', 'RUNNING'] } }, select: { status: true, leaseUntil: true, createdAt: true } });
        if (runs.some((run) => abandonedAt(run, new Date()) === null)) {
          throw new ConflictException({ message: 'Generera pågår för läsåret. Ta in när körningen är klar: annars kastas det schema den tar fram.', code: BOARD_FILL_GENERATE_RUNNING });
        }
        // And a handover: between two of its steps the two teachers are still two, so a proposal can put a lesson of each at one time, which the next step must leave on the one leaving.
        if (await yearHasRunningHandover(tx, dto.academicYearId)) throw teacherHandoverRunning();
        // From here to the end of the transaction what no lesson written here can change is read once (write-batch.ts): the hand edit's write is asked for a hundred lessons, and the
        // database is 17 ms away.
        beginBatch(tx, { exclusive: true });
        // The posts' locks in id order, before the tray is read under them: two administrators that lay bricks of one post queue here. One statement for all of them, in id order.
        const postIds = [...new Set(keys.map((key) => key.split('|')[0]!))].sort();
        await lockPostsForShares(tx, postIds);

        const trayOfYear = await this.tray.trayIn(tx, dto.academicYearId, undefined);
        if ((await this.basisOf(tx, dto.academicYearId, trayOfYear)) !== dto.basis) throw stale();
        const byKey = new Map(trayOfYear.bricks.map((brick) => [keyOf(brick), brick]));
        // The blocks among the items (E7c): each whole, as the proposal laid it, or the request is another picture than the tray's. A block that is not (a card cut off, a
        // förläggning added, a lesson of it Generera laid) has no cards here and its bricks are refused as stale.
        const asked = dto.items.flatMap((item) => byKey.get(item.key) ?? []);
        const cards = cardsAmong(trayOfYear.bricks, asked);
        const inCards = new Set(cards.flatMap((card) => card.bricks.map(keyOf)));
        const bricks = dto.items.map((item) => {
          const brick = byKey.get(item.key);
          if (!brick || (brick.cannotPlace !== null && !inCards.has(item.key))) throw stale();
          return brick;
        });
        // A card is one time for all its lessons: a request that scatters one would split the block.
        const timeOf = new Map(dto.items.map((item) => [item.key, `${item.dayOfWeek} ${item.startTime}`]));
        if (cards.some((card) => new Set(card.bricks.map((brick) => timeOf.get(keyOf(brick)))).size !== 1)) throw stale();

        // Before the first write, in THIS transaction: a refused write leaves no version describing a change that never happened.
        // A run (F1) saved one version before its first write, and saves no more.
        const versionId = run?.versionId ?? (await this.versions.snapshotInTransaction(tx, dto.academicYearId, dto.versionName?.trim() || 'Före påfyllning', user)).id;

        // The school's LOCK rules for rooms, read once for every lesson of this Ta in: a room the proposal names is held to them as to the seats and the type
        // (a client can name any room, and a rule can have changed since the proposal was made).
        const roomLocks = dto.items.some((item) => item.roomId || item.moves?.some((move) => move.roomId)) ? await roomLockRulesOf(tx, requireSchoolId(user)) : [];
        // And the other classes and named pupils of the parked lessons among the bricks, which a room has to hold as the proposal chose it for (g528 L-3); none read when no
        // lesson names a room.
        const own = dto.items.some((item) => item.roomId) ? await this.ownOfLessons(tx, bricks) : new Map<string, OwnOfLesson>();
        // A lesson that stands is moved only if the generation does not keep it: not locked, not on the tray, not written from a förläggning and without an exemption, which is
        // what Gör plats's search holds as walls. A lesson that is none of those is not the one the proposal read (a lock or a move changes the basis too), so it is stale.
        const movedRows = new Map<string, { dayOfWeek: number; startTime: Date; endTime: Date }>();
        if (moves.length > 0) {
          const rows = await tx.masterLesson.findMany({
            where: { id: { in: moves.map((move) => move.lessonId) }, academicYearId: dto.academicYearId },
            select: {
              id: true,
              isLocked: true,
              isParked: true,
              fromPlacement: true,
              exemptFrom: true,
              dayOfWeek: true,
              startTime: true,
              endTime: true,
              // The room's own question (below): what the lesson is for, and who sits in it.
              roomId: true,
              studentGroupId: true,
              subjectId: true,
              extraGroups: { select: { studentGroupId: true } },
              participants: { select: { studentId: true } },
            },
          });
          const byId = new Map(rows.map((row) => [row.id, row]));
          for (const move of moves) {
            const row = byId.get(move.lessonId);
            if (!row || row.isLocked || row.isParked || row.fromPlacement || row.exemptFrom.length > 0 || run?.frozen.has(row.id)) throw stale();
            movedRows.set(row.id, { dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime });
          }
          // A room a move GIVES a lesson is one the generator would put it in, as every room this road chooses is (`roomsByFit`): a request that names another is not the proposal's, and is refused
          // as a lay in such a room is (BOARD_ROOM_NOT_ALLOWED), whoever wrote it. Nothing is written yet; the version of this Ta in goes with the transaction. A move that keeps the lesson's
          // room gives it none (g771 L3).
          for (const move of moves) {
            const row = byId.get(move.lessonId)!;
            if (!move.roomId || move.roomId === row.roomId) continue;
            const refused = await layRoomRefusal(
              tx,
              user,
              {
                academicYearId: dto.academicYearId,
                studentGroupId: row.studentGroupId,
                subjectId: row.subjectId,
                roomId: move.roomId,
                extraGroupIds: row.extraGroups.map((entry) => entry.studentGroupId),
                studentIds: row.participants.map((entry) => entry.studentId),
              },
              roomLocks,
            );
            if (refused !== null) throw roomNotAllowed(move.roomId, refused, move.lessonId);
          }
          // The proposal moves only lessons that STAND ALONE: a unit of one, as the move round reads it (fill-move.ts: `members.length === 1 && links.length === 0`, SwapContext.unitOf). A lesson that has
          // another beside it at the same time by a relation the school recorded (the members of a block, the two halves of a class, a group that replaces the subject of the lesson beside it, and
          // the class's lesson of that subject) goes with it in Gör plats and is no business of this write, so a request that names one is not the proposal's: stale, nothing written. It is the
          // unit that decides and not the group of the lesson: a half whose other half has no lesson at its time stands alone and IS moved (a proposal that Ta in refused for it was never takeable),
          // and the class's own lesson beside a replacing group's is in a unit of two and is not (a group of an ordinary class said nothing of it).
          const alone = new SwapContext(await readSwapData(tx, user, dto.academicYearId), {});
          for (const move of moves) {
            const unit = alone.unitOf.get(move.lessonId);
            if (unit !== undefined && (unit.members.length !== 1 || unit.links.length !== 0)) throw stale();
          }
        }
        // The published rows of the lessons that are moved or laid back, in id order, before the first of them is written (hold-lesson-rows.ts).
        await holdRowsOfLessons(tx, mode, [...moves.map((move) => move.lessonId), ...bricks.flatMap((brick) => (brick.lessonId === null ? [] : [brick.lessonId]))]);
        const laid: FillApplyResult['laid'] = [];
        const movedIds: string[] = [];
        // What is asked of the finished week (weekRulesBroughtByWrite): every lesson written, and where the moved ones stood.
        const writes: WrittenLesson[] = [];
        const stoodAt = new Map<string, SwapSlot>();
        // The lessons whose published lessons moved: the families are told once for all of them, and not once for each lesson written (a pupil of both classes of a brick laid with
        // a move got two notices, and a Ta in of twenty moves forty), as a change of many lessons says it (Flera på en gång).
        const told: MasterLessonResult[] = [];
        // "Max lektioner per dag" of a Ta in that moves lessons is asked of the finished week (dayCapBrought) and of no write: the lessons are written one at a time, and one that lands on a day
        // another leaves holds one too many until both are written. A Ta in that moves nothing is counted write by write, as a hand edit.
        const capWorld = { academicYearId: dto.academicYearId, schoolId: requireSchoolId(user) };
        const cap = moves.length > 0 ? await dayCapOf(tx, capWorld.schoolId, readsOfTransaction(tx)) : null;
        const capDays = [...new Set([...moves.map((move) => move.dayOfWeek), ...dto.items.map((item) => item.dayOfWeek)])];
        /** The days' lessons as they stand: all of them in one statement, and the förläggningar in one more. */
        const readDays = async () => {
          const reads = new ConflictReads();
          await readStandingDays(tx, reads, dto.academicYearId, capDays);
          return readCapDays(tx, capWorld, capDays, reads);
        };
        const heldBefore = cap === null ? null : await readDays();
        const counted = cap === null ? {} : ({ capByCaller: true } as const);
        for (const [index, item] of dto.items.entries()) {
          const brick = bricks[index]!;
          // The lessons that stand in the way go first, each through the hand edit's own write (judged, logged, locked by the move, announced, and in Direkt the school's question),
          // to the free place the proposal found for it; the brick is laid where they stood.
          for (const move of item.moves ?? []) {
            const row = movedRows.get(move.lessonId)!;
            const length = minutesOfDay(row.endTime) - minutesOfDay(row.startTime);
            const written = await this.masters.updateIn(
              tx,
              move.lessonId,
              { dayOfWeek: move.dayOfWeek, startTime: move.startTime, endTime: clockOfMinutes(Number(move.startTime.slice(0, 2)) * 60 + Number(move.startTime.slice(3, 5)) + length), isLocked: true, ...(move.roomId ? { roomId: move.roomId } : {}) },
              user,
              told,
              // Ta in is the machine's: what it writes takes no class's lunch break (lunch-break.ts), the tray's own write included.
              { proposal: true, ...counted },
            );
            // The move round moves only lessons that stand alone, so a lesson of a parallel block is never in a proposal; a request that names one is not the proposal's, and the hand edit
            // would split the block with a warning that nobody reads here (g546 L-6). The whole Ta in is stale, and rolls back.
            if (written.warnings.some((warning) => warning.code === BLOCK_SPLIT)) throw stale();
            movedIds.push(move.lessonId);
            writes.push(written);
            stoodAt.set(move.lessonId, { dayOfWeek: row.dayOfWeek, startMinutes: minutesOfDay(row.startTime), endMinutes: minutesOfDay(row.endTime) });
          }
          const ownLessonIds = new Set(trayOfYear.bricks.filter((entry) => entry.postId === brick.postId && entry.teacherId === brick.teacherId && entry.minutes === brick.minutes).flatMap((entry) => (entry.lessonId === null ? [] : [entry.lessonId])));
          const result = await this.tray.writeBrick(
            tx,
            brick,
            { academicYearId: dto.academicYearId, postId: brick.postId, dayOfWeek: item.dayOfWeek, startTime: item.startTime, roomId: item.roomId ?? null, ...(brick.lessonId !== null ? { lessonId: brick.lessonId } : {}), ownLessonIds, roomLocks, told, proposal: true, ...counted, ...(brick.lessonId !== null && own.has(brick.lessonId) ? { own: own.get(brick.lessonId)! } : {}) },
            user,
          );
          laid.push({ key: item.key, lessonId: result.lesson.id, created: brick.lessonId === null, noRoom: result.noRoom });
          writes.push(result.lesson);
        }
        const people = await this.masters.tellOnce(tx, requireSchoolId(user), told, user.userId);
        endBatch(tx);
        // A day past the maximum now was not in the week the proposal read: someone else's lesson, or a maximum lowered since.
        if (cap !== null && (await dayCapBrought(tx, capWorld, new ConflictReads(), heldBefore!, await readDays(), cap)).length > 0) throw staleRules();
        // The same of ämnesfördelningen and the teachers' days: no write is refused for them, and a week made worse now was not so in the week the proposal read.
        if ((await weekRulesBroughtByWrite(tx, user, dto.academicYearId, writes, stoodAt)) !== null) throw staleRules();
        await run?.record(tx, { laid: laid.map((entry) => entry.lessonId), moved: movedIds });
        // As a hand is told (parked-clashes.ts): in Direkt no publication follows, and the board showed a parked lesson's time as free. Asked once for the request, of the lessons whose
        // published rows moved: the ones moved, and the parked ones laid back (a new lesson has no rows until a publication, whose check asks). Not at all where nothing stays
        // parked. A run's passes are no one's hand.
        const rowsMoved = [...movedIds, ...laid.filter((entry) => !entry.created).map((entry) => entry.lessonId)];
        const parkedStill = year._count.masterLessons - bricks.filter((brick) => brick.lessonId !== null).length;
        const warnings = run === undefined && mode !== 'DRAFT' && rowsMoved.length > 0 && parkedStill > 0 ? await parkedRowsWarnings(tx, user, { academicYearId: dto.academicYearId, movedLessonIds: rowsMoved }) : [];
        // What this Ta in left the year as: the Ångra restores the version before it only while the year still holds this (grundschema-state.ts, g689 F1).
        return { academicYearId: dto.academicYearId, versionId, laid, moved: movedIds, told: people, warnings, after: await grundschemaState(tx, dto.academicYearId) };
      },
      { timeoutMs: applyTimeoutMs(writesOf(dto)) },
    );
  }
}

