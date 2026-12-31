import { randomUUID } from 'node:crypto';
import { ConflictException, HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { BoardFillService, type FillProposal } from '../board-fill/board-fill.service';
import { FILL_MAX_MOVED } from '../board-fill/dto/fill.dto';
import { FillReleaseService } from '../board-fill/fill-release.service';
import { spanOfGroup } from '../board-fill/fill-rounds';
import type { RunWrite, RunWritten } from '../board-fill/run-options';
import { BoardTrayService, type TrayBrick } from '../board-tray/board-tray.service';
import type { FillBlockedTime } from '../board-fill/fill-blockers';
import { grundschemaDigests, type GrundschemaDigests } from '../calendar/grundschema-state';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { WhatFitsService } from '../calendar/what-fits.service';
import { LESSON_NOT_FOUND } from '../common/problems';
import { requireSchoolId } from '../common/utils/request-context';
import type { FirstScheduleConfig } from '../config/configuration';
import { PrismaService } from '../database/prisma.service';
import { errorName } from '../jobs/job-runner';
import { askLayWhatFits, type LaidLesson } from '../optimization/lay-what-fits';
import { OptimizationProxyService } from '../optimization/optimization-proxy.service';
import { lockYearForRegeneration, SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { abandonedAt } from '../optimization/generate-runs';
import { pinnedRowsOf, writtenFromPins } from '../optimization/placed-lessons';
import { enterGrundschemaWrite, PUBLISH_IN_PROGRESS } from '../publication/publish-mode';
import { SwapsService, type SwapProposalView } from '../swaps/swaps.service';
import type { EnginePiece } from './first-schedule.engine';
import { recoverOf, refusalCodeOf } from './first-schedule.recover';
import { FIRST_SCHEDULE_GENERATE_RUNNING } from './first-schedule.codes';
import type { BoardView, EngineDoors, FirstScheduleDoors, MakeRoomAnswer, RoomlessLesson, StepAt, StepWritten } from './first-schedule.steps';

/** The run's own time for a proposal: it is a job and no web request waits for it. The web's 20 s is not touched (M10, f1-steg0). */
export const JOB_PROPOSAL_MS = 60_000;
/** The lease a sign of life gives: well over the longest step (a *Ta in* of a whole round took 30 s at 20 ms a statement). */
export const FIRST_SCHEDULE_LEASE_SECONDS = 180;
/** A room written to one lesson: a hand edit's work, under the year's lock. */
export const GIVE_ROOM_TIMEOUT_MS = 60_000;
/** The time *Lägg det som går*'s proposal of the whole tray has, which the engine's answer is held against (M15 B). One that runs out of it says nothing. */
export const ENGINE_FILL_MS = 180_000;
/** How often the run looks for a stop while the engine searches: the call is then hung up, which stops the search. */
export const ENGINE_STOP_POLL_MS = 500;

/** What *Ta in* is told: the fill's proposal is one, and so are the engine's lessons keyed to the tray. */
type TakenIn = Pick<FillProposal, 'basis' | 'moved'> & {
  placed: ReadonlyArray<Pick<FillProposal['placed'][number], 'key' | 'dayOfWeek' | 'startMinutes' | 'roomId'>>;
};

/** What a run carries from step to step. The row is what survives the process; this is what the steps between two writes of it need. */
export interface RunState {
  runId: string;
  attempt: number;
  user: AuthenticatedUser;
  academicYearId: string;
  versionId: string;
  mayMoveStanding: boolean;
  /** grundschemaState as the run left the year: another value before a write is somebody else's writing. */
  boardState: string;
  /** The lessons that are the run's own, each with the digest of its row as the run left it. A row that is another is the school's from then on. */
  own: Map<string, string>;
  /** The lessons the run may not move (RunSearch.frozen). Refreshed at every write, in the same set. */
  frozen: Set<string>;
  moved: number;
  /** As the tray last said: for the row's progress. */
  laid: number;
  lessons: number;
}

/** What the outside tells the run: stop (the school), or the run is no longer this process's. */
export interface RunControl {
  stopping: boolean;
  lost: boolean;
  interrupted: boolean;
}

/** A write found that the row is not this attempt's any more (given up, shut down, continued by another): the write is taken back with it. */
export class RunGone extends Error {
  constructor() {
    super('The run is no longer this attempt');
  }
}

/** The lessons the run may not move, from what stands: all but its own that are as it left them; none when the school said it may move what stood. */
export function frozenOf(state: Pick<RunState, 'mayMoveStanding' | 'own' | 'frozen'>, now: GrundschemaDigests): void {
  for (const [id, digest] of state.own) if (now.lessons.get(id)?.digest !== digest) state.own.delete(id);
  state.frozen.clear();
  if (state.mayMoveStanding) return;
  for (const id of now.lessons.keys()) if (!state.own.has(id)) state.frozen.add(id);
}

/** Whether a lesson the write did not name is another than before it, or a new one stands: somebody else wrote while the write went (a writer that takes no lock on the year). */
export function strangersBeside(before: GrundschemaDigests, after: GrundschemaDigests, written: RunWritten): boolean {
  const named = new Set([...written.laid, ...written.moved, ...(written.roomed ?? [])]);
  for (const [id, lesson] of before.lessons) if (!named.has(id) && after.lessons.get(id)?.digest !== lesson.digest) return true;
  for (const id of after.lessons.keys()) if (!before.lessons.has(id) && !named.has(id)) return true;
  return false;
}

/**
 * A publication (or a preview of one) holds the school's lock for as long as it takes, up to the 120 s of a statement, and a write waits only 5 s for it: it is waited
 * out here, a stop read between the tries. One that outlasts every try is a CHANGED board like any other (recoverOf): nothing was written.
 */
export const PUBLICATION_TRIES = 30;
export const PUBLICATION_PAUSE_MS = 1_000;
export async function waitedOutPublication<T>(write: () => Promise<T>, stopAsked: () => boolean, pauseMs: number = PUBLICATION_PAUSE_MS): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await write();
    } catch (error) {
      if (tries >= PUBLICATION_TRIES || refusalCodeOf(error) !== PUBLISH_IN_PROGRESS || stopAsked()) throw error;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}

/** What one write left, kept aside until its transaction has committed. */
interface Pending {
  boardState: string;
  own: Map<string, string>;
  moved: number;
}

/**
 * THE DOORS OF A RUN (first-schedule.steps.ts), over the board's own services: a proposal and *Ta in* (BoardFillService), *Gör plats* (SwapsService), *Lägg*
 * (BoardTrayService), the field's room (WhatFitsService), a lesson's room (MasterLessonsService) and the hand-over (FillReleaseService). Everything runs as the administrator
 * who pressed, under row-level security.
 *
 * EVERY WRITE IS ONE TRANSACTION: the lessons, the hand-over of what the run laid to the engine, the flags of what it moved, and the run's row. The row is written LAST,
 * conditioned on the attempt and on the run being active: a run given up, shut down or continued meanwhile takes the whole write back. The row is not held before that, so a
 * stop and a sign of life never wait for a long *Ta in*.
 */
@Injectable()
export class FirstScheduleWriter {
  private readonly logger = new Logger(FirstScheduleWriter.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tray: BoardTrayService,
    private readonly fill: BoardFillService,
    private readonly swaps: SwapsService,
    private readonly whatFits: WhatFitsService,
    private readonly release: FillReleaseService,
    private readonly masters: MasterLessonsService,
    private readonly proxy: OptimizationProxyService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** The doors of one run. `control` is read between steps; `state` is updated as writes commit. */
  doorsFor(state: RunState, control: RunControl): FirstScheduleDoors {
    const groups = new Map<string, { name: string; gradeLevel: number | null; own: number | null }>();
    const search = () => ({ frozen: state.frozen, budgetMs: JOB_PROPOSAL_MS });
    const stopAsked = () => control.stopping || control.lost || control.interrupted;
    // M15 B: off unless the service is told otherwise (FIRST_SCHEDULE_ENGINE), and only for a run that has written nothing. A continued run that has lessons of its own goes on by the board's steps.
    const engine = this.config?.get<FirstScheduleConfig>('firstSchedule')?.engine === true && state.own.size === 0 ? this.engineDoors(state, stopAsked) : null;
    return {
      ...(engine ? { engine } : {}),
      read: () => this.read(state, groups),
      propose: (bricks, mayMove) =>
        this.fill.propose(
          {
            academicYearId: state.academicYearId,
            scope: 'BRICKS',
            bricks: bricks.map(({ postId, teacherId, minutes, nth }) => ({ postId, teacherId, minutes, nth })),
            ...(mayMove ? { mayMove: { max: FILL_MAX_MOVED } } : {}),
          },
          state.user,
          search(),
        ),
      take: (proposal) => waitedOutPublication(() => this.take(state, proposal), stopAsked),
      makeRoom: (brick, time) => this.makeRoom(state, brick, time),
      writeRoom: (brick, proposal) => waitedOutPublication(() => this.writeRoom(state, brick, proposal), stopAsked),
      roomless: () => this.roomless(state),
      giveRoom: (lesson) => waitedOutPublication(() => this.giveRoom(state, lesson, stopAsked), stopAsked),
      recover: recoverOf,
      leaveRooms: (failure) => this.leaveRooms(state, failure),
      stopAsked,
      step: (at) => this.step(state, control, at),
      now: () => Date.now(),
    };
  }

  private async read(state: RunState, groups: Map<string, { name: string; gradeLevel: number | null; own: number | null }>): Promise<BoardView> {
    const tray = await this.tray.trayOfYear(state.academicYearId, undefined, state.user, { withGrades: true });
    const unknown = tray.groups.filter((group) => !groups.has(group.studentGroupId));
    if (unknown.length > 0) {
      const rows = await this.prisma.withRls(state.user, (tx) =>
        tx.studentGroup.findMany({ where: { id: { in: unknown.map((group) => group.studentGroupId) } }, select: { id: true, name: true, gradeLevel: true } }),
      );
      for (const row of rows) groups.set(row.id, { name: row.name, gradeLevel: null, own: row.gradeLevel });
    }
    const view = new Map<string, { name: string; gradeLevel: number | null }>();
    for (const group of tray.groups) {
      const known = groups.get(group.studentGroupId);
      view.set(group.studentGroupId, { name: known?.name ?? '', gradeLevel: spanOfGroup(group.gradeSpan, known?.own)?.max ?? null });
    }
    state.laid = tray.tally.laid;
    state.lessons = tray.tally.lessons;
    return { bricks: tray.bricks, lessons: tray.tally.lessons, laid: tray.tally.laid, groups: view };
  }

  /** The doors of the engine's step (first-schedule.engine.ts). */
  private engineDoors(state: RunState, stopAsked: () => boolean): EngineDoors {
    return {
      ask: () => this.askEngine(state, stopAsked),
      fillCount: () => this.fillCount(state, stopAsked),
      take: (pieces) => waitedOutPublication(() => this.takeEngine(state, pieces), stopAsked),
      setAside: ({ engine, fill }) =>
        this.logger.warn(`First schedule went on without the engine [runId=${state.runId}, ${fill === null ? `NOT_COUNTED, engine=${engine}` : `FEWER, engine=${engine}, fill=${fill}`}]`),
      written: ({ offered, laid, refused, left }) =>
        this.logger.log(`First schedule wrote the engine's answer [runId=${state.runId}, offered=${offered}, laid=${laid}, refused=${refused}, left=${left}]`),
      leave: (failure) => this.leaveEngine(state, failure),
    };
  }

  /**
   * The week as Generera would send it, with every lesson that stands held where it stands, so that each post asks for what is left (a lesson written from a förläggning is sent from the
   * förläggning). Nothing of the question ends a run: a week the gateway or the engine refuses, an engine that is not reached and an answer the engine does not accept are logged by their code.
   */
  private async askEngine(state: RunState, stopAsked: () => boolean): Promise<LaidLesson[] | null> {
    const without = (reason: string): null => {
      this.logger.warn(`First schedule went on without the engine [runId=${state.runId}, ${reason}]`);
      return null;
    };
    try {
      const prepared = await this.prisma.withRls(state.user, async (tx) => {
        const standing = await tx.masterLesson.findMany({ where: { academicYearId: state.academicYearId, isParked: false, fromPlacement: false }, select: { id: true } });
        return this.proxy.prepareSchedule(tx, state.academicYearId, state.user, { requestId: randomUUID(), alsoKeepLessonIds: standing.map((row) => row.id) });
      });
      if (!prepared.ready) return without(prepared.refusalCode);
      if (stopAsked()) return null;
      const hangUp = new AbortController();
      const watch = setInterval(() => {
        if (stopAsked()) hangUp.abort();
      }, ENGINE_STOP_POLL_MS);
      try {
        const answer = await askLayWhatFits(this.proxy, prepared, { signal: hangUp.signal });
        if (!answer.approved) return without(`NOT_APPROVED ${answer.codes.join(',')}`);
        // A förläggning with no room is sent as a pinned lesson and comes back among the post's lessons. It is the förläggning's, which the tray asks no brick for: as Generera's write does,
        // take it out. An answer that lacks one is an answer to another question, and nothing of it is used.
        const { rest, missing } = writtenFromPins(pinnedRowsOf(prepared.placedRows), answer.lessons);
        return missing.length > 0 ? without(`PINNED_MISSING, pinned=${missing.length}`) : rest;
      } finally {
        clearInterval(watch);
      }
    } catch (failure) {
      // Stopped by the school, or the run is no longer this process's: nothing went wrong.
      if (stopAsked()) return null;
      return without(refusalCodeOf(failure) ?? errorName(failure));
    }
  }

  /** How many bricks *Lägg det som går*'s proposal of the whole tray lays, moving nothing that stands. Null when its time ran out on some, it could not be made, or the school said stop. */
  private async fillCount(state: RunState, stopAsked: () => boolean): Promise<number | null> {
    try {
      const proposal = await this.fill.propose({ academicYearId: state.academicYearId, scope: 'SCHOOL' }, state.user, { frozen: state.frozen, budgetMs: ENGINE_FILL_MS, countOnly: true, stopAsked });
      return proposal.truncated ? null : proposal.placed.length;
    } catch (failure) {
      // Stopped by the school, or the run is no longer this process's: nothing went wrong.
      if (stopAsked()) return null;
      this.logger.warn(`First schedule could not count the fill's proposal [runId=${state.runId}, ${refusalCodeOf(failure) ?? errorName(failure)}]`);
      return null;
    }
  }

  /** *Ta in* of the engine's lessons, as the fill's are taken in: the judge is asked about each, on the board as it stands now. */
  private async takeEngine(state: RunState, pieces: readonly EnginePiece[]): Promise<StepWritten> {
    const basis = await this.prisma.withRls(state.user, async (tx) => this.fill.basisOf(tx, state.academicYearId, await this.tray.trayIn(tx, state.academicYearId, undefined)));
    return this.take(state, { basis, placed: pieces, moved: [] });
  }

  private leaveEngine(state: RunState, failure: unknown): boolean {
    if (failure instanceof RunGone || failure instanceof HttpException) return false;
    this.logger.warn(`First schedule left the engine's answer [runId=${state.runId}, ${errorName(failure)}]`);
    return true;
  }

  private async take(state: RunState, proposal: TakenIn): Promise<StepWritten> {
    const { write, commit } = this.writeOf(state);
    const applied = await this.fill.apply(
      {
        academicYearId: state.academicYearId,
        basis: proposal.basis,
        items: proposal.placed.map((entry) => {
          const moves = proposal.moved.filter((move) => move.forBrick === entry.key);
          return {
            key: entry.key,
            dayOfWeek: entry.dayOfWeek,
            startTime: clockOf(entry.startMinutes),
            roomId: entry.roomId,
            ...(moves.length > 0
              ? {
                  moves: moves.map((move) => ({
                    lessonId: move.lessonId,
                    dayOfWeek: move.to.dayOfWeek,
                    startTime: clockOf(move.to.startMinutes),
                    ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}),
                  })),
                }
              : {}),
          };
        }),
      },
      state.user,
      write,
    );
    commit();
    return { laid: applied.laid.length, moved: applied.moved.length };
  }

  /** *Gör plats* as the lay form asks it: the room the field shows (the best free one at the time) goes with the brick, and the other rooms may be used. */
  private async makeRoom(state: RunState, brick: TrayBrick, time: FillBlockedTime): Promise<MakeRoomAnswer> {
    const startTime = clockOf(time.startMinutes);
    const choices = await this.whatFits.roomChoices({ brick: subjectOf(state.academicYearId, brick), dayOfWeek: time.dayOfWeek, startTime }, state.user);
    const roomId = choices.rooms.find((room) => room.state === 'FREE' && room.rank === 1)?.roomId ?? null;
    const answer = await this.swaps.suggest(
      {
        brick: { ...subjectOf(state.academicYearId, brick), ...(roomId !== null ? { roomId } : {}) },
        limit: 8,
        makeRoom: { dayOfWeek: time.dayOfWeek, startTime, otherRooms: true },
      },
      state.user,
      { frozen: state.frozen },
    );
    const room = answer.makeRoom;
    // A frozen lesson holds a time as a locked one does (swap-units.ts), but the school has a box for it: none of the lessons in the way is locked.
    const onlyStanding = room?.stuck === 'LOCKED_IN_THE_WAY' && room.blockers.every((blocker) => blocker.lockedLessonIds.length === 0);
    const stuck = onlyStanding ? 'STANDING_IN_THE_WAY' : room?.stuck;
    return { proposal: answer.proposals[0] ?? null, ...(stuck ? { stuck } : {}) };
  }

  private async writeRoom(state: RunState, brick: TrayBrick, proposal: SwapProposalView): Promise<StepWritten> {
    const lay = proposal.lay!;
    const body = {
      academicYearId: state.academicYearId,
      postId: brick.postId,
      teacherId: brick.teacherId,
      minutes: brick.minutes,
      partKey: brick.partKey,
      ...(brick.lessonId !== null ? { lessonId: brick.lessonId } : {}),
      dayOfWeek: lay.slot.dayOfWeek,
      startTime: clockOf(lay.slot.startMinutes),
      roomId: lay.roomId,
    };
    const { write, commit } = this.writeOf(state);
    if (proposal.moves.length === 0) {
      // Nothing stands in the way: Tillämpa takes at least one move, so the brick is laid as a person lays it on a free time.
      await this.tray.lay(body, state.user, write);
    } else {
      const slot = (value: { dayOfWeek: number; startMinutes: number; endMinutes: number }) => ({ dayOfWeek: value.dayOfWeek, startTime: clockOf(value.startMinutes), endTime: clockOf(value.endMinutes) });
      await this.swaps.apply(
        {
          forBrick: true,
          moves: proposal.moves.map((move) => ({ lessonId: move.lessonId, from: slot(move.from), to: slot(move.to), ...(move.room ? { room: { from: move.room.from, to: move.room.to } } : {}) })),
          lay: body,
        },
        state.user,
        write,
      );
    }
    commit();
    return { laid: 1, moved: proposal.moves.length };
  }

  private async roomless(state: RunState): Promise<RoomlessLesson[]> {
    if (state.own.size === 0) return [];
    const rows = await this.prisma.withRls(state.user, (tx) =>
      tx.masterLesson.findMany({
        where: { id: { in: [...state.own.keys()] }, roomId: null, isParked: false },
        select: { id: true, dayOfWeek: true, startTime: true },
        orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      }),
    );
    return rows.map((row) => ({ lessonId: row.id, dayOfWeek: row.dayOfWeek, startMinutes: row.startTime.getUTCHours() * 60 + row.startTime.getUTCMinutes() }));
  }

  /**
   * The room the lesson's own field shows first (*Välj sal*: free at the time, allowed by the subject's and the salsregler's rules, the best fit), written as a person writes it,
   * and judged as a machine's proposal. Chosen outside the write and judged inside it: a room taken meanwhile is refused.
   */
  private async giveRoom(state: RunState, lesson: RoomlessLesson, stopAsked: () => boolean): Promise<boolean> {
    const question = { lessonId: lesson.lessonId, dayOfWeek: lesson.dayOfWeek, startTime: clockOf(lesson.startMinutes) };
    const choices = await this.whatFits.roomChoices(question, state.user).catch((error: unknown) => {
      // Taken away since the run read its own: nothing to give a room to, and no reason to end the run.
      if (refusalCodeOf(error) === LESSON_NOT_FOUND) return null;
      throw error;
    });
    const roomId = choices?.rooms.find((room) => room.state === 'FREE' && room.rank === 1)?.roomId;
    // A stop that came while the field was asked writes nothing, as between every other question of the run and its write.
    if (roomId === undefined || stopAsked()) return false;
    const { write, commit } = this.writeOf(state);
    const given = await this.prisma.withRls(
      state.user,
      async (tx) => {
        await write.enter!(tx);
        // Entering reads what stands: a lesson somebody has written since is the school's.
        if (!state.own.has(lesson.lessonId)) return false;
        await this.masters.updateIn(tx, lesson.lessonId, { roomId }, state.user, undefined, { proposal: true });
        await write.record(tx, { laid: [], moved: [], roomed: [lesson.lessonId] });
        return true;
      },
      { timeoutMs: GIVE_ROOM_TIMEOUT_MS },
    );
    commit();
    return given;
  }

  /**
   * A failure of the last step that no answer of the services stands behind (a transaction that timed out, a lost connection) leaves the rooms and is logged. A refusal still ends
   * the run with its code, and so does a run that is no longer this attempt's.
   */
  private leaveRooms(state: RunState, failure: unknown): boolean {
    if (failure instanceof RunGone || failure instanceof HttpException) return false;
    this.logger.warn(`First schedule left the rooms [runId=${state.runId}, ${errorName(failure)}]`);
    return true;
  }

  /** The row's progress, and a sign of life; reads the school's stop off the row. A row that is not this attempt's any more ends the run. */
  private async step(state: RunState, control: RunControl, at: StepAt): Promise<void> {
    const rows = await this.prisma.withRls(state.user, (tx) =>
      tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`
        UPDATE "FirstScheduleRuns"
           SET "phase" = ${at.phase}, "pass" = ${at.pass}, "round" = ${at.round}, "rounds" = ${at.rounds}, "roundGrade" = ${at.grade},
               "total" = ${state.lessons}, "laid" = ${state.laid}, "moved" = ${state.moved},
               "heartbeatAt" = now(), "leaseUntil" = now() + make_interval(secs => ${FIRST_SCHEDULE_LEASE_SECONDS})
         WHERE "id" = ${state.runId}::uuid AND "attempt" = ${state.attempt} AND "status" IN ('RUNNING', 'STOPPING')
        RETURNING "status"::text AS "status"`),
    );
    if (rows.length === 0) control.lost = true;
    else if (rows[0]!.status === 'STOPPING') control.stopping = true;
  }

  /** The hooks of one write (RunWrite), and what commits them to the run's state once the write's transaction has committed. */
  writeOf(state: RunState): { write: RunWrite; commit: () => void } {
    let before: GrundschemaDigests | null = null;
    let pending: Pending | null = null;
    const write: RunWrite = {
      frozen: state.frozen,
      budgetMs: JOB_PROPOSAL_MS,
      versionId: state.versionId,
      enter: async (tx) => {
        before = await this.enter(state, tx);
      },
      record: async (tx, written) => {
        // Every door calls `enter` before its first write; a door that did not would leave the run unable to say what stood.
        if (before === null) throw new Error('A run\u2019s write was recorded that was never entered');
        pending = await this.record(state, tx, before, written);
      },
    };
    const commit = () => {
      if (pending === null) return;
      state.boardState = pending.boardState;
      state.own = pending.own;
      state.moved += pending.moved;
      pending = null;
    };
    return { write, commit };
  }

  /**
   * Under the year's lock EXCLUSIVE, before the door takes its own (a share of the same lock is the holder's own): what stands now. Nobody else writes the year's lessons
   * through the board until the write has committed, and what somebody wrote since the last one is read here.
   */
  private async enter(state: RunState, tx: PrismaClient): Promise<GrundschemaDigests> {
    // The school's publication lock first, the year's after it: the order every writer takes them in (a door that has entered already holds it, and this is its share again).
    await enterGrundschemaWrite(tx, requireSchoolId(state.user));
    await lockYearForRegeneration(tx, state.academicYearId, SCHEDULE_BUSY);
    const jobs = await tx.optimizationJob.findMany({ where: { academicYearId: state.academicYearId, status: { in: ['PENDING', 'RUNNING'] } }, select: { status: true, leaseUntil: true, createdAt: true } });
    if (jobs.some((job) => abandonedAt(job, new Date()) === null)) {
      throw new ConflictException({ message: 'Generera pågår för läsåret.', code: FIRST_SCHEDULE_GENERATE_RUNNING });
    }
    const now = await grundschemaDigests(tx, state.academicYearId);
    frozenOf(state, now);
    return now;
  }

  /** Inside the write, after its last lesson: the flags, the hand-over, what the year holds now, and the row. */
  private async record(state: RunState, tx: PrismaClient, before: GrundschemaDigests, written: RunWritten): Promise<Pending> {
    const schoolId = requireSchoolId(state.user);
    // A lesson the write laid that stood before it is one taken back from the tray: the school's own, as a moved one is. Only what the write made is the run's to hand over.
    const made = written.laid.filter((id) => !before.lessons.has(id));
    // What was there keeps the lock and the owner it had before the write (read above, in this transaction): a move and a lay both lock, and a run locks and unlocks nothing of the school's.
    const mode = await enterGrundschemaWrite(tx, schoolId);
    await this.masters.putFlagsBackIn(tx, schoolId, state.academicYearId, before.lessons, new Set(made), state.user, mode);
    // What the run made is the engine's to move, as a person's *Lås upp omgången* leaves it, so that a run cut off between two writes leaves no lock the school did not set. None of it has another
    // class, a named pupil or an exemption, so the hand-over keeps none of it.
    if (made.length > 0) await this.release.handOverIn(tx, state.academicYearId, made, state.user);

    const after = await grundschemaDigests(tx, state.academicYearId);
    const others = before.state !== state.boardState || strangersBeside(before, after, written);
    const own = new Map(state.own);
    for (const id of written.laid) {
      const lesson = after.lessons.get(id);
      if (lesson) own.set(id, lesson.digest);
    }
    for (const id of [...written.moved, ...(written.roomed ?? [])]) {
      const lesson = after.lessons.get(id);
      if (lesson && own.has(id)) own.set(id, lesson.digest);
    }
    const changed = await tx.$executeRaw(Prisma.sql`
      UPDATE "FirstScheduleRuns"
         SET "boardState" = ${after.state}, "ownLessons" = ${JSON.stringify(Object.fromEntries(own))}::jsonb,
             "othersWroteAt" = CASE WHEN ${others} THEN coalesce("othersWroteAt", now()) ELSE "othersWroteAt" END,
             "moved" = "moved" + ${written.moved.length},
             "heartbeatAt" = now(), "leaseUntil" = now() + make_interval(secs => ${FIRST_SCHEDULE_LEASE_SECONDS})
       WHERE "id" = ${state.runId}::uuid AND "attempt" = ${state.attempt} AND "status" IN ('RUNNING', 'STOPPING')`);
    if (changed !== 1) throw new RunGone();
    return { boardState: after.state, own, moved: written.moved.length };
  }
}

const clockOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The brick as a question about a time asks of it (the lay form's own). */
function subjectOf(academicYearId: string, brick: TrayBrick) {
  return {
    academicYearId,
    studentGroupId: brick.studentGroupId,
    subjectId: brick.subjectId,
    minutes: brick.minutes,
    ...(brick.teacherId !== null ? { teacherId: brick.teacherId } : {}),
    ...(brick.coTeacherId !== null ? { coTeacherId: brick.coTeacherId } : {}),
    recurrence: brick.recurrence,
    ...(brick.startDate !== null ? { startDate: brick.startDate } : {}),
    ...(brick.endDate !== null ? { endDate: brick.endDate } : {}),
  };
}
