import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { clientGone } from '../common/utils/client-gone';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { BoardTrayService } from '../board-tray/board-tray.service';
import { OptimizationProxyService } from '../optimization/optimization-proxy.service';
import { generatedMastersWhere } from '../optimization/preserved-lessons';
import { startLessonsOf, type SourceLesson, type StartPost } from '../optimization/start-schedule';
import { conflictView, storedOf } from '../optimization/stored-conflicts';
import type { AiEngineScheduleRequest, AiEngineScheduleResponse, AnonymousRequirement } from '../optimization/interfaces/ai-engine-payload.interface';
import { lunchBreakRuleOfData } from '../swaps/lunch-break';
import { readSwapData, type SwapData } from '../swaps/swap-snapshot';
import { blockersOf, readAnswer, type AnswerLesson, type AskOutcome } from './ask-engine';
import { pinPlanOf, type AskedBrick, type HeldLesson } from './ask-pins';
import { BoardFillService, keyOf, stale, teachersOfBricks, viewOf, type FillBrickView, type FillLeftView, type FillLeftViewReason, type FillPlacedView } from './board-fill.service';
import type { AskEngineDto } from './dto/fill.dto';

/*
 * FRÅGA MOTORN (E7b): the whole selection, laid by the engine with the rest of the week held where it stands.
 *
 * WHAT IT ANSWERS. "Can these bricks be laid, with every other lesson where it stands?": the bricks of the scope, the ones the fill laid and the ones it left alike, as ONE question to
 * the engine, with the lessons that stand HELD (`pinnedLessons`, ask-pins.ts). Three outcomes (ask-engine.ts): LAID, a proposal that has been through the judge as a hand edit is and that
 * Ta in takes in as the fill's own is; IMPOSSIBLE, proved by the engine with the lessons in the way named; UNDECIDED, when the engine ran out of time, which is never said as "går inte".
 *
 * WHAT IT DOES NOT DO. It moves no lesson that stands (the question holds them, and the answer is read to be sure they stayed). It writes nothing, and takes no lock in the database while the
 * engine works: the week is read in one transaction that ends before the engine is called, and the answer is judged in another that checks the grundschema is still the one the question was
 * asked of (`basis`, which Ta in checks again). It is one question at a time for a school, and none while Generera runs: the engine is one machine and a question is as heavy as a run.
 */

/**
 * The most bricks a question is about, those it holds (`hold`) included. Never more than Ta in takes in (FILL_MAX_BRICKS), since what the engine lays and what is held are taken in together; a number
 * of its own, since the engine's twenty seconds and the judge's processor time are measured for no more than this. Over it the page sends the school to Generera with "Håll resten".
 */
export const FILL_ASK_MAX_BRICKS = 80;
/**
 * The time the judge's transaction is given, which is what Ta in's transaction is given in kind (applyTimeoutMs): the judge asks the same hand-edit judge about each brick the engine laid. It was
 * some nine statements for each brick and about fifty besides (scripts/test/probe-fraga-motorn.ts, (fm-i), counted at pg): at the 20 ms a statement takes to the production database and back
 * that is 1.2 s and 0.2 s for each brick, 80 of them 17 s, and the 15 s every `withRls` is given by default ran out between 60 and 70 bricks, after the engine had worked for up to 20 s, and the
 * school got the filter's anonymous 500 for an answer that was laid. Ten seconds and half a second for each brick (50 s for 80) was sized to that. The judge now begins a batch (write-batch.ts,
 * `BoardFillService.judgeLaid`) and reads what no brick can change once for the whole question: 80 bricks are 91 statements, some 2 s at 20 ms, and a question in which every brick is refused
 * (each refusal names the lesson in the way) about 230 and 5 s. The time is not lowered: a limit is not moved by a change that makes a read cheaper, and what the batch is worth for the number of
 * bricks (FILL_ASK_MAX_BRICKS) is for a measurement of the judge's own processor time, which nobody has made.
 */
export const askJudgeTimeoutMs = (bricks: number): number => Math.max(15_000, 10_000 + bricks * 500);
/** The engine's own time for a question, in seconds (SearchOptions.maxSeconds): the answer comes inside it, TIMEOUT when it does not. */
export const FILL_ASK_SECONDS = 20;
/** What the gateway waits for the engine: the search, the proof of an impossible week, and the road. */
export const FILL_ASK_WAIT_MS = 45_000;

export const BOARD_FILL_ASK_TOO_MANY = 'BOARD_FILL_ASK_TOO_MANY';
export const BOARD_FILL_ASK_BUSY = 'BOARD_FILL_ASK_BUSY';
/** How many times the week is read again with the lessons that could not be held as pins kept as locks instead, before the question is said not to settle. */
export const FILL_ASK_KEEP_ROUNDS = 4;

export const BOARD_FILL_ASK_CANNOT_HOLD = 'BOARD_FILL_ASK_CANNOT_HOLD';
export const BOARD_FILL_ASK_WEEK_REFUSED = 'BOARD_FILL_ASK_WEEK_REFUSED';
export const BOARD_FILL_ASK_ENGINE_FAULT = 'BOARD_FILL_ASK_ENGINE_FAULT';

/** A lesson that stands (or a brick held where a proposal put it) that the proof names as in the way: ids only, the page finds the names. */
export interface BlockerView {
  /** The lesson's id, or null for a brick that is held. */
  lessonId: string | null;
  brickKey?: string;
  studentGroupId: string;
  subjectId: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
}

export interface AskEngineAnswer {
  academicYearId: string;
  answeredBy: 'ENGINE';
  outcome: AskOutcome;
  /** What the engine said, as it said it; NOT_ASKED when nothing was put to it (nothing the fill cannot lay was asked, or every brick was a block's or had no teacher). */
  status: AiEngineScheduleResponse['status'] | 'NOT_ASKED';
  /** The grundschema the question was asked of; Ta in gives it back, as for the fill's proposal. */
  basis: string;
  /** How many bricks were asked about. */
  asked: number;
  /** LAID: the bricks the engine laid that the judge let through. Ta in takes these in. */
  placed: FillPlacedView[];
  /** The bricks the tray cannot lay (a block's, a post with no teacher): not asked about. */
  left: FillLeftView[];
  /** LAID: the places the engine laid that the judge refused, per brick, as the judge refused them. Nothing is written for them. */
  refused: Array<{ brick: FillBrickView; refusals: Array<{ reason: string; params: Record<string, unknown> }> }>;
  /** The bricks that could not be given a place in the question (the post's places cannot be told by length). They are left as they were. */
  notAsked: Array<{ brick: FillBrickView; reason: string }>;
  /** IMPOSSIBLE: the lessons that stand that the proof names, which are what is in the way. */
  blockers: BlockerView[];
  /** IMPOSSIBLE: the lines of the proof that are not a lesson that stands, as a refusal of Generera's has them (code and values). */
  conflicts: ReturnType<typeof conflictView>[];
  /** The bricks of the question that were held where a proposal put them (`hold`): they are in neither `placed` nor `left`, and the page takes them in with the proposal they come from. */
  holding: string[];
  /** No lesson that stands was moved, and none is written: said in the answer so that no client has to wonder. */
  moved: [];
  /**
   * `held`: the lessons that stand and are held as a pin of their post. `fixed`: the lessons that stand and are kept as locks instead (the post cannot tell its lessons apart by length:
   * a teacher for each lesson, the school's own pins, no post or no place of that length in the week), and `fixedBy` says why, by reason.
   */
  stats: { elapsedMs: number; engineMs: number; held: number; fixed: number; fixedBy: Record<string, number> };
}

const problem = (status: number, code: string, message: string, params: Record<string, string | number> = {}): HttpException => new HttpException({ message, code, params }, status);

const clockOf = (time: Date): string => `${String(time.getUTCHours()).padStart(2, '0')}:${String(time.getUTCMinutes()).padStart(2, '0')}:${String(time.getUTCSeconds()).padStart(2, '0')}`;
const dayOf = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);
const clockMinutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const clockText = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
const clockOfMinutes = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** How long an Avbryt that overtook its own question is remembered: far past the gap between two requests a page sends at once, and no id is used twice. */
export const CANCEL_AHEAD_MS = 60_000;

/** The question a school has with the engine: whose it is, the id its page gave it (a page before the field gives none), and the one thing that lets go of it, whichever way its caller went. */
interface Question {
  began: number;
  userId: string | undefined;
  askId: string | undefined;
  left: AbortController;
}

/** A lesson that stands, as the question reads it. */
interface StandingRow {
  id: string;
  studentGroupId: string;
  subjectId: string;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: SourceLesson['recurrence'];
  startDate: Date | null;
  endDate: Date | null;
}

/** A question about more bricks than it holds: the same refusal whether the page named them or the scope held them (BOARD_FILL_ASK_TOO_MANY). */
function tooMany(asked: number): HttpException {
  return problem(HttpStatus.BAD_REQUEST, BOARD_FILL_ASK_TOO_MANY, `Det är ${asked} brickor, och en fråga till motorn rymmer högst ${FILL_ASK_MAX_BRICKS}. Fråga om en klass eller en årskurs i taget, eller generera med Håll resten.`, { asked, max: FILL_ASK_MAX_BRICKS });
}

@Injectable()
export class AskEngineService {
  private readonly logger = new Logger(AskEngineService.name);
  /** The schools a question is being asked for: one at a time for a school. */
  private readonly asking = new Map<string, Question>();
  /** Ids an Avbryt named before their question was here, by school and user, with when each is forgotten. */
  private readonly cancelledAhead = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tray: BoardTrayService,
    private readonly fill: BoardFillService,
    private readonly proxy: OptimizationProxyService,
  ) {}

  /**
   * `gone` aborts when the caller goes before the answer (abortsWhenClientGone) and `askId` is the page's own name for the question, by which Avbryt asks for it too (cancel): either lets go of
   * the school's question, and nothing more is asked of the engine for nobody (g711 M1).
   */
  async ask(dto: AskEngineDto, user: AuthenticatedUser, gone?: AbortSignal, askId?: string): Promise<AskEngineAnswer> {
    const schoolId = requireSchoolId(user);
    // More bricks named than a question holds is refused before anything is read, and before the school's one question at a time is taken (g697 L-6). Only a scope that names bricks reads
    // the list (`bricksAsked`; the DTO does not even validate it for another scope).
    if (dto.scope === 'BRICKS' && (dto.bricks?.length ?? 0) > FILL_ASK_MAX_BRICKS) throw tooMany(dto.bricks!.length);
    // The same for a hold: the held bricks are bricks of the question (a key that is not one is another picture than the page read), so more of them than a question holds cannot be asked either, and the
    // DTO lets through twice as many (`FILL_MAX_BRICKS`, what Ta in takes in) as a question rymmer. Refused here, before the tray is read (g700 F3).
    if ((dto.hold?.length ?? 0) > FILL_ASK_MAX_BRICKS) throw tooMany(dto.hold!.length);
    // A caller who has already gone takes no question, and nor does one whose Avbryt got here first.
    if (gone?.aborted || this.wasCancelledAhead(schoolId, user, askId)) throw clientGone();
    if (this.asking.has(schoolId)) throw problem(HttpStatus.CONFLICT, BOARD_FILL_ASK_BUSY, 'En fråga till motorn pågår redan för skolan. Vänta tills den har svarat.', { reason: 'ANOTHER_QUESTION' });
    const mine: Question = { began: Date.now(), userId: user.userId, askId, left: new AbortController() };
    this.asking.set(schoolId, mine);
    // Only the question that holds the school's place gives it up: one that was let go of must not, when it ends, let go of the one asked after it.
    const release = () => {
      if (this.asking.get(schoolId) === mine) this.asking.delete(schoolId);
    };
    // AT ONCE when the caller goes, whatever step the question is at: the next question does not wait for this one to unwind. `by` says which road told: the connection closing, or Avbryt's own call.
    const letGo = () => {
      release();
      this.logger.log(`Fråga motorn avbröts av den som frågade [by=${String(mine.left.signal.reason)}, elapsedMs=${Date.now() - mine.began}]`);
    };
    const closed = () => mine.left.abort('close');
    mine.left.signal.addEventListener('abort', letGo, { once: true });
    gone?.addEventListener('abort', closed, { once: true });
    try {
      return await this.run(dto, user, mine.left.signal);
    } finally {
      // A connection that closes after the answer says nothing about a question that has ended.
      gone?.removeEventListener('abort', closed);
      mine.left.signal.removeEventListener('abort', letGo);
      release();
    }
  }

  /**
   * Avbryt's own call, for a road on which the closed connection does not reach the gateway: lets go of the school's question when it is the one with this id AND this user's. Another's id, another
   * administrator's question and one that has ended are left as they are. An id whose question is not here yet (the call overtook the question) is remembered for a minute.
   */
  cancel(askId: string, user: AuthenticatedUser): void {
    const schoolId = requireSchoolId(user);
    // No user id is no one's: two principals that both lack one must not be taken for the same user (undefined === undefined).
    const userId = requireUserId(user);
    const held = this.asking.get(schoolId);
    if (held !== undefined && held.askId === askId && held.userId === userId) {
      held.left.abort('cancel');
      return;
    }
    const now = Date.now();
    for (const [key, until] of this.cancelledAhead) if (until <= now) this.cancelledAhead.delete(key);
    this.cancelledAhead.set(this.aheadKey(schoolId, user, askId), now + CANCEL_AHEAD_MS);
  }

  private aheadKey(schoolId: string, user: AuthenticatedUser, askId: string): string {
    return `${schoolId}|${user.userId}|${askId}`;
  }

  private wasCancelledAhead(schoolId: string, user: AuthenticatedUser, askId: string | undefined): boolean {
    if (askId === undefined) return false;
    const key = this.aheadKey(schoolId, user, askId);
    const until = this.cancelledAhead.get(key);
    this.cancelledAhead.delete(key);
    return until !== undefined && until > Date.now();
  }

  private async run(dto: AskEngineDto, user: AuthenticatedUser, gone: AbortSignal): Promise<AskEngineAnswer> {
    const began = Date.now();
    const requestId = randomUUID();

    // 1. The week, read once and let go of: no transaction is open while the engine works.
    const read = await this.prisma.withRls(user, async (tx) => {
      const running = await tx.optimizationJob.findFirst({ where: { academicYearId: dto.academicYearId, status: { in: ['PENDING', 'RUNNING'] } }, select: { id: true } });
      if (running) throw problem(HttpStatus.CONFLICT, BOARD_FILL_ASK_BUSY, 'Generera pågår. Vänta tills den är klar och fråga sedan.', { reason: 'GENERATE' });
      const trayOfYear = await this.tray.trayIn(tx, dto.academicYearId, undefined);
      const data = await readSwapData(tx, user, dto.academicYearId, { alsoTeacherIds: teachersOfBricks(trayOfYear.bricks) });
      const asked = this.fill.bricksAsked(dto, trayOfYear, data);
      const bricks = asked.filter((brick) => brick.cannotPlace === null);
      // A brick held where a proposal put it is a brick of the selection: a key the selection has not is another picture than the page read.
      const holdKeys = new Set((dto.hold ?? []).map((entry) => entry.key));
      if (holdKeys.size !== (dto.hold ?? []).length || [...holdKeys].some((key) => !bricks.some((brick) => keyOf(brick) === key))) throw stale();
      // The held bricks count too: Ta in takes in what the engine laid and what was held together (the same count as propose's).
      if (bricks.length > FILL_ASK_MAX_BRICKS) throw tooMany(bricks.length);
      const basis = await this.fill.basisOf(tx, dto.academicYearId, trayOfYear);
      // The places a brick is held at are the places of the proposal that laid it, in the grundschema it was made on: another grundschema is another picture than the page read.
      if (dto.basis !== undefined && holdKeys.size > 0 && dto.basis !== basis) throw stale();
      const left: FillLeftView[] = asked.filter((brick) => brick.cannotPlace !== null).map((brick) => ({ ...viewOf(brick), reason: brick.cannotPlace as FillLeftViewReason }));
      if (bricks.length === 0) return { ready: false as const, basis, asked: asked.length, left };
      const standing = await tx.masterLesson.findMany({
        where: generatedMastersWhere(dto.academicYearId),
        select: { id: true, studentGroupId: true, subjectId: true, roomId: true, dayOfWeek: true, startTime: true, endTime: true, recurrence: true, startDate: true, endDate: true },
      });
      // A brick held where a proposal put it is held as a lesson is, and named by its key when the proof meets it.
      const holding = new Map((dto.hold ?? []).map((entry) => [entry.key, entry]));
      const held = await this.holdTheWeek(tx, dto, user, requestId, bricks, standing, holding, gone);
      this.refuseWhatLeavesNoLunch(data, held.kept);
      return { ready: true as const, basis, asked: asked.length, left, bricks, standing, holding, ...held };
    });
    if (!read.ready) return this.answer(dto.academicYearId, read.basis, read.asked, 'LAID', 'NOT_ASKED', [], read.left, [], [], [], [], 0, began, 0);
    const { prepared, bricks, standing, basis, holding, heldAll, askedBricks, plan, kept } = read;
    const fixed = { count: kept.size, by: read.keptBy };

    const byKey = new Map(bricks.map((brick) => [keyOf(brick), brick]));
    const notAsked = plan.unplaceable.map((entry) => ({ brick: viewOf(byKey.get(entry.brick.key)!), reason: entry.reason }));
    if (plan.asked === 0) return this.answer(dto.academicYearId, basis, read.asked, 'LAID', 'NOT_ASKED', [], read.left, [], notAsked, [], [], heldAll.length, began, 0, [...holding.keys()], fixed);

    // 3. The engine, with no transaction open. Not asked for a caller who has gone meanwhile; one who goes while it works closes the call, and the engine stops its search.
    if (gone.aborted) throw clientGone();
    const payload = this.payloadOf(prepared, plan.requirements);
    const engineBegan = Date.now();
    const response = await this.proxy.callAiEngine<AiEngineScheduleResponse>('/v1/schedule', payload, prepared.anonMaps, { timeoutMs: FILL_ASK_WAIT_MS, signal: gone });
    // An answer to nobody is not judged.
    if (gone.aborted) throw clientGone();
    const engineMs = Date.now() - engineBegan;
    this.logger.log(`Fråga motorn [requestId=${requestId}, asked=${plan.asked}, held=${plan.held}, status=${response.status}, engineMs=${engineMs}]`);

    // "Could not decide" and "proved impossible" are about the week the question was asked of, as a laid answer is: the engine was given up to 45 s, and what it says of a week that has
    // moved since says nothing of the week there is (g570 L-2). A laid answer is held to the same below, by the judge's transaction.
    if (response.status === 'TIMEOUT' || response.status === 'INFEASIBLE') await this.assertUnchanged(user, dto.academicYearId, basis);
    if (response.status === 'TIMEOUT') return this.answer(dto.academicYearId, basis, read.asked, 'UNDECIDED', 'TIMEOUT', [], read.left, [], notAsked, [], [], heldAll.length, began, engineMs, [...holding.keys()], fixed);
    if (response.status === 'INFEASIBLE') {
      const lines = response.conflicts?.conflicts ?? [];
      const named = blockersOf(lines, heldAll).blockers;
      const sourceById = new Map(standing.map((row) => [row.id, row]));
      const blockers: BlockerView[] = named.flatMap((entry) => {
        const lesson = entry.lessonId === null ? null : sourceById.get(entry.lessonId);
        const brick = entry.brickKey === undefined ? null : byKey.get(entry.brickKey);
        const owner = lesson ?? brick;
        if (!owner) return [];
        return [{ lessonId: entry.lessonId, ...(entry.brickKey !== undefined ? { brickKey: entry.brickKey } : {}), studentGroupId: owner.studentGroupId, subjectId: owner.subjectId, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes }];
      });
      const realised = this.proxy.realiseConflicts(response.conflicts, prepared.anonMaps);
      const others = (realised?.conflicts ?? []).filter((detail) => !['PLACED_LESSON_IN_THE_WAY', 'PLACED_LESSON_IN_THE_WAY_ANY_ROOM'].includes(detail.code)).map((detail) => conflictView(storedOf(detail)));
      return this.answer(dto.academicYearId, basis, read.asked, 'IMPOSSIBLE', 'INFEASIBLE', [], read.left, [], notAsked, blockers, others, heldAll.length, began, engineMs, [...holding.keys()], fixed);
    }

    // The answer, read against the question: what stands must stand, and every brick has a place.
    const realRoom = new Map([...prepared.anonMaps.roomAnonMap].map(([real, anon]) => [anon, real]));
    const answerLessons: AnswerLesson[] = response.lessons.map((lesson) => ({ requirementId: lesson.requirementId, dayOfWeek: lesson.dayOfWeek, startTime: lesson.startTime, endTime: lesson.endTime, roomId: lesson.roomId ? (realRoom.get(lesson.roomId) ?? null) : null }));
    const read2 = readAnswer(plan, askedBricks, answerLessons);
    if (read2.faults.length > 0) {
      // The kinds and their numbers, not the bricks' keys: a key is a post's and a teacher's id (g570 L-10).
      const kinds = new Map<string, number>();
      for (const fault of read2.faults) kinds.set(fault.split(':')[0]!, (kinds.get(fault.split(':')[0]!) ?? 0) + 1);
      this.logger.error(`Fråga motorn: the engine's answer does not hold [requestId=${requestId}, faults=${[...kinds].map(([kind, count]) => `${kind}x${count}`).join(' ')}]`);
      throw problem(HttpStatus.BAD_GATEWAY, BOARD_FILL_ASK_ENGINE_FAULT, 'Motorns svar höll inte mot frågan, och ingenting föreslås av det.', { faults: read2.faults.length });
    }

    // 4. The judge, in the world as it stands now: the same as a hand edit's, and the grundschema must be the one the question was asked of.
    const judged = await this.prisma.withRls(
      user,
      async (tx) => {
        const trayNow = await this.tray.trayIn(tx, dto.academicYearId, undefined);
        if ((await this.fill.basisOf(tx, dto.academicYearId, trayNow)) !== basis) throw stale();
        const data = await readSwapData(tx, user, dto.academicYearId, { alsoTeacherIds: teachersOfBricks(trayNow.bricks) });
        const standingBricks = [...holding.values()].map((entry) => {
          const brick = bricks.find((candidate) => keyOf(candidate) === entry.key)!;
          const start = clockMinutes(entry.startTime);
          return { key: entry.key, dayOfWeek: entry.dayOfWeek, startMinutes: start, endMinutes: start + brick.minutes, roomId: entry.roomId ?? null };
        });
        const verdicts = await this.fill.judgeLaid(tx, data, bricks, read2.laid, standingBricks);
        // A brick the limit of days refuses: the answer says so, and that is a read of the teacher's post.
        const shutByDays = verdicts.refused.filter((entry) => entry.refusals.some((refusal) => refusal.reason === 'TEACHER_DAYS')).flatMap((entry) => [entry.brick.teacherId, entry.brick.coTeacherId]);
        if (shutByDays.length > 0) await recordRead(tx, 'EMPLOYMENT', shutByDays.filter((id): id is string => id !== null && data.postLimited.has(id)), user.channel);
        return verdicts;
      },
      { timeoutMs: askJudgeTimeoutMs(read2.laid.length) },
    );
    const refused = judged.refused.map((entry) => ({ brick: viewOf(entry.brick), refusals: entry.refusals }));
    // A held brick the judge's answer could not keep (judgeLaid) is not held: the page takes in what is named as held, and no more.
    const unheld = new Set(judged.refused.map((entry) => keyOf(entry.brick)));
    return this.answer(dto.academicYearId, basis, read.asked, 'LAID', response.status, judged.placed, read.left, refused, notAsked, [], [], heldAll.length, began, engineMs, [...holding.keys()].filter((key) => !unheld.has(key)), fixed);
  }

  /** The grundschema is the one the question was asked of (409 BOARD_FILL_STALE when it is not): read in a transaction of its own, with no lock. */
  private async assertUnchanged(user: AuthenticatedUser, academicYearId: string, basis: string): Promise<void> {
    await this.prisma.withRls(user, async (tx) => {
      const trayNow = await this.tray.trayIn(tx, academicYearId, undefined);
      if ((await this.fill.basisOf(tx, academicYearId, trayNow)) !== basis) throw stale();
    });
  }

  /**
   * The week as the question holds it: every lesson that stands stays, in one of two ways.
   *
   * A post that can tell its lessons apart by length holds them as pins (ask-pins.ts, the engine's STAY): they keep their post's rules and their place in its count. A lesson the post
   * cannot hold that way (the post has a teacher for each lesson or pins of the school's own, the week has no post for it or no place of its length, the weeks it runs do not fit)
   * is KEPT instead: it is told to the engine as a fixed lesson and taken off its post's demand as a hand-made lesson is (`alsoKeepLessonIds`), so that it stays and the engine lays
   * nothing in its place. Kept lessons change what the posts around them ask for, so the week is read again with them kept until nothing more is left over (a few rounds at most).
   *
   * What cannot be held by either road is a proposal's brick that has no place in its post, a week the engine refuses once the lessons are kept (a block that would be partly locked),
   * and a week that does not settle: each is `BOARD_FILL_ASK_CANNOT_HOLD`, named, before the engine is asked.
   */
  private async holdTheWeek(
    tx: PrismaClient,
    dto: AskEngineDto,
    user: AuthenticatedUser,
    requestId: string,
    bricks: ReturnType<BoardFillService['bricksAsked']>,
    standing: StandingRow[],
    holding: Map<string, { key: string; dayOfWeek: number; startTime: string; roomId?: string | null }>,
    gone: AbortSignal,
  ) {
    const kept = new Set<string>();
    const keptBy: Record<string, number> = {};
    for (let round = 1; ; round += 1) {
      // Each round reads the week again: not for a caller who has gone (the next question of the school may be reading it already).
      if (gone.aborted) throw clientGone();
      const prepared = await this.proxy.prepareSchedule(tx, dto.academicYearId, user, { requestId, alsoKeepLessonIds: [...kept] });
      if (!prepared.ready) {
        if (round === 1 && prepared.error) throw prepared.error;
        if (round === 1) throw problem(HttpStatus.CONFLICT, BOARD_FILL_ASK_WEEK_REFUSED, 'Veckan kan inte genereras som den är, och motorn kan inte svara på en fråga om den. Rätta det Generera nekar för först.', { refusal: prepared.refusalCode });
        throw problem(HttpStatus.CONFLICT, BOARD_FILL_ASK_CANNOT_HOLD, `${kept.size} lektioner som står går inte att hålla stilla i en fråga till motorn: veckan nekas när de hålls fast (${prepared.refusalCode}). Generera med Årets grundschema som det är i stället: då får motorn flytta dem.`, {
          reason: 'REFUSED',
          refusal: prepared.refusalCode,
          lessons: kept.size,
          ...(prepared.refusal?.conflicts?.summary ? { detail: prepared.refusal.conflicts.summary.slice(0, 240) } : {}),
        });
      }
      const posts: StartPost[] = prepared.requirementRows.map((row) => ({
        id: row.id,
        subjectId: row.subjectId,
        studentGroupId: row.studentGroupId,
        recurrence: row.recurrence,
        startDate: dayOf(row.startDate),
        endDate: dayOf(row.endDate),
      }));
      const sources: Array<SourceLesson & { id: string; roomId: string | null }> = standing
        .filter((row) => !kept.has(row.id))
        .map((row) => ({
          id: row.id,
          roomId: row.roomId,
          studentGroupId: row.studentGroupId,
          subjectId: row.subjectId,
          dayOfWeek: row.dayOfWeek,
          startTime: clockOf(row.startTime),
          endTime: clockOf(row.endTime),
          recurrence: row.recurrence,
          startDate: dayOf(row.startDate),
          endDate: dayOf(row.endDate),
        }));
      const mapping = startLessonsOf(posts, prepared.anonMaps.requirementAnonMap, prepared.payload.requirements, sources);
      const mappedWith = mapping.mapped as Array<SourceLesson & { id: string; roomId: string | null }>;
      const held: Array<HeldLesson & { lessonId: string }> = mapping.entries.map((entry, index) => ({
        lessonId: mappedWith[index]!.id,
        requirementId: entry.requirementId,
        dayOfWeek: entry.dayOfWeek,
        startTime: entry.startTime,
        endTime: entry.endTime,
        roomId: mappedWith[index]!.roomId === null ? null : (prepared.anonMaps.roomAnonMap.get(mappedWith[index]!.roomId!) ?? null),
      }));
      // The bricks a proposal laid that the question holds where it laid them: held as a lesson is, and named by their key when the proof meets them.
      const heldBricks: Array<HeldLesson & { lessonId: null; brickKey: string }> = bricks.flatMap((brick) => {
        const at = holding.get(keyOf(brick));
        if (!at) return [];
        return [{ lessonId: null, brickKey: keyOf(brick), requirementId: prepared.anonMaps.requirementAnonMap.get(brick.postId) ?? '', dayOfWeek: at.dayOfWeek, startTime: clockText(clockMinutes(at.startTime)), endTime: clockText(clockMinutes(at.startTime) + brick.minutes), roomId: at.roomId ? (prepared.anonMaps.roomAnonMap.get(at.roomId) ?? null) : null }];
      });
      const heldAll = [...held, ...heldBricks];
      const askedBricks: AskedBrick[] = bricks.filter((brick) => !holding.has(keyOf(brick))).map((brick) => ({ key: keyOf(brick), requirementId: prepared.anonMaps.requirementAnonMap.get(brick.postId) ?? '', minutes: brick.minutes }));
      const plan = pinPlanOf(prepared.payload.requirements, heldAll, askedBricks);

      const proposalBricks = plan.unheld.filter((entry) => (entry.lesson as HeldLesson & { lessonId?: string | null }).lessonId === null);
      if (proposalBricks.length > 0) {
        throw problem(HttpStatus.CONFLICT, BOARD_FILL_ASK_CANNOT_HOLD, `${proposalBricks.length} brickor som förslaget lade går inte att hålla stilla i en fråga till motorn: deras poster har inget ställe av den längden kvar. Fråga om dem igen utan förslaget.`, {
          reason: 'PROPOSAL',
          lessons: proposalBricks.length,
        });
      }
      const fresh = new Map<string, string>();
      for (const entry of mapping.unmapped) fresh.set((entry.lesson as SourceLesson & { id: string }).id, entry.reason);
      for (const entry of plan.unheld) fresh.set((entry.lesson as HeldLesson & { lessonId: string }).lessonId, entry.reason);
      // A post with more lessons standing than it asks for has no lesson that is the extra one: keeping one leaves one too many for what the post asks of the rest, and so on down the
      // post. Every lesson of such a post is kept at once, which is where the rounds would end.
      const crowded = new Set(mapping.unmapped.flatMap((entry) => (entry.reason === 'MORE_THAN_ASKED' && entry.requirementId !== undefined ? [entry.requirementId] : [])));
      for (const [index, entry] of mapping.entries.entries()) if (crowded.has(entry.requirementId)) fresh.set(mappedWith[index]!.id, 'MORE_THAN_ASKED');
      this.logger.log(`Fråga motorn: omgång ${round} [requestId=${requestId}, held=${plan.held}, asked=${plan.asked}, kept=${kept.size}, fresh=${[...fresh.values()].join(',') || '-'}]`);
      if (fresh.size === 0) return { prepared, heldAll, askedBricks, plan, kept, keptBy };
      if (round >= FILL_ASK_KEEP_ROUNDS) {
        throw problem(HttpStatus.CONFLICT, BOARD_FILL_ASK_CANNOT_HOLD, `${fresh.size} lektioner som står går inte att hålla stilla i en fråga till motorn, ens när de andra hålls fast. Generera med Håll resten i stället.`, {
          reason: 'DOES_NOT_SETTLE',
          lessons: fresh.size,
          reasons: [...new Set(fresh.values())].join(','),
        });
      }
      for (const [id, reason] of fresh) {
        kept.add(id);
        keptBy[reason] = (keptBy[reason] ?? 0) + 1;
      }
    }
  }

  /**
   * What the lessons the question keeps as locks do to the classes' lunch: the engine refuses a week whose locks leave a class no break (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK) before it
   * searches, which is arithmetic the gateway can do (class-lunch.ts), so a question that cannot be answered is not sent. A class the kept lessons leave without a break is named
   * with its day and the lessons that take it (`CANNOT_HOLD`, reason LUNCH); a class the week already lacked a break in, without them, is the week's own refusal.
   */
  private refuseWhatLeavesNoLunch(data: SwapData, kept: ReadonlySet<string>): void {
    const before = lunchBreakRuleOfData(data);
    if (before === null) return;
    const withKept = lunchBreakRuleOfData({ ...data, lessons: data.lessons.map((lesson) => (kept.has(lesson.id) ? { ...lesson, isLocked: true } : lesson)) });
    const already = new Set(before.standing().map((entry) => `${entry.classId}|${entry.dayOfWeek}`));
    const verdicts = (withKept?.standing() ?? []).filter((entry) => entry.kind === 'NO_BREAK' || entry.kind === 'MEAL_ON_LOCK');
    if (verdicts.length === 0) return;
    const introduced = verdicts.filter((entry) => !already.has(`${entry.classId}|${entry.dayOfWeek}`));
    const day = (dayOfWeek: number): string => ['', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'][dayOfWeek] ?? String(dayOfWeek);
    if (introduced.length === 0) {
      const first = verdicts[0]!;
      throw problem(HttpStatus.CONFLICT, BOARD_FILL_ASK_WEEK_REFUSED, `Veckan kan inte genereras som den är: klass ${first.className} får ingen lunchrast ${day(first.dayOfWeek)}, och motorn kan inte svara på en fråga om den. Rätta det Generera nekar för först.`, {
        refusal: 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK',
        className: first.className,
        dayOfWeek: first.dayOfWeek,
        classes: verdicts.length,
      });
    }
    const first = introduced[0]!;
    const lessonsOfDay = data.lessons.filter((lesson) => kept.has(lesson.id) && lesson.dayOfWeek === first.dayOfWeek);
    const named = lessonsOfDay.slice(0, 4).map((lesson) => `${lesson.subjectName} ${lesson.groupName} ${clockOfMinutes(lesson.startMinutes)}–${clockOfMinutes(lesson.endMinutes)}`);
    throw problem(
      HttpStatus.CONFLICT,
      BOARD_FILL_ASK_CANNOT_HOLD,
      `Att hålla de ${kept.size} lektionerna stilla lämnar klass ${first.className} utan lunchrast ${day(first.dayOfWeek)} (${named.join(', ')}${lessonsOfDay.length > named.length ? ' och fler' : ''}). Generera med Årets grundschema som det är i stället, eller flytta en av dem.`,
      { reason: 'LUNCH', className: first.className, dayOfWeek: first.dayOfWeek, classes: introduced.length, lessons: kept.size, named: named.join('; ') },
    );
  }

  /** The request the question is: the week as Generera sends it, with the posts as ask-pins.ts made them, and nothing else that names a post. */
  private payloadOf(prepared: Extract<Awaited<ReturnType<OptimizationProxyService['prepareSchedule']>>, { ready: true }>, requirements: AnonymousRequirement[]): AiEngineScheduleRequest {
    const { placements: _placements, ...rest } = prepared.payload as AiEngineScheduleRequest & { placements?: unknown };
    return {
      ...rest,
      requestId: randomUUID(),
      requirements,
      // The lessons that stand are held; the engine is not rewarded for keeping them, and a post it was told of that the question does not send has no place in a hint.
      previousLessons: [],
      ...(prepared.storedRules ? { rules: prepared.storedRules } : {}),
      search: { maxSeconds: FILL_ASK_SECONDS },
    };
  }

  private answer(
    academicYearId: string,
    basis: string,
    asked: number,
    outcome: AskOutcome,
    status: AskEngineAnswer['status'],
    placed: FillPlacedView[],
    left: FillLeftView[],
    refused: AskEngineAnswer['refused'],
    notAsked: AskEngineAnswer['notAsked'],
    blockers: BlockerView[],
    conflicts: AskEngineAnswer['conflicts'],
    held: number,
    began: number,
    engineMs: number,
    holding: string[] = [],
    fixed: { count: number; by: Record<string, number> } = { count: 0, by: {} },
  ): AskEngineAnswer {
    return { academicYearId, answeredBy: 'ENGINE', outcome, status, basis, asked, placed, left, refused, notAsked, blockers, conflicts, holding, moved: [], stats: { elapsedMs: Date.now() - began, engineMs, held, fixed: fixed.count, fixedBy: fixed.by } };
  }
}

