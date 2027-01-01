import { createHash } from 'node:crypto';
import { readBlockCards } from '../board-fill/read-block-cards';
import type { RunWrite } from '../board-fill/run-options';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { LessonRecurrence } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { MasterLessonsService, type CreateMasterLessonResult, type MasterLessonResult, type UpdateMasterLessonResult } from '../calendar/master-lessons.service';
import type { TaughtChange } from '../calendar/teacher-notices';
import type { RoomLockRule } from '../calendar/room-locks';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { lockCoversDemand } from '../optimization/locked-coverage';
import { lockWeekRules, lockYearForGrundschemaEdit } from '../optimization/regeneration-lock';
import { gradeSpanOf, loadRosters } from '../optimization/room-eligibility';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { REQUIREMENT_PLACEMENTS_STALE } from '../requirement-placements/placement-refusal';
import { lockPostForShares } from '../resources/requirement-shares';
import { rostersOfYear, type RosterBasis } from '../year-rollover/projected-rosters';
import type { LayBrickDto } from './dto/lay-brick.dto';
import { layRoomRefusal, roomNotAllowed } from './lay-room';
import { attendanceOf, readOwnOfLessons, type OwnOfLesson } from './own-of-lesson';
import { ConflictReads } from '../calendar/conflict-reads';
import { readRowsOfYear } from '../calendar/lunch-break-reads';
import { unwrittenRowsOf, type TrayPlaced } from './unwritten-rows';
import { boardPostOf, boardPostShape, coveringLocksOf, type BoardPartView, type BoardPost, type BoardPostView, type KeptForCount } from '../requirement-placements/placement-board';
import { loadBlocksOfYear } from '../requirement-placements/block-placement-judge';
import { BOARD_KEPT_SELECT, BOARD_POST_SELECT, VIEW_SELECT, countedPostsOf, keptForCountOf } from '../requirement-placements/requirement-placements.service';
import { ACADEMIC_YEAR_NOT_FOUND, TEACHING_POST_NOT_FOUND } from '../common/problems';
import { lessonsOfHalves } from '../common/halves';
import { classesAnswered, isSharedInto, lessonsByPost, postKey } from '../common/lesson-posts';
import { lessonRefusedConflict } from '../calendar/lesson-refusal';
import { broughtParams, logDaysRefusal, weekRulesBroughtByWrite } from '../swaps/week-rules-of-a-write';
import { readHandoverHistory } from '../teacher-handover/handover-history.read';

/*
 * ATT LÄGGA (E4): the grundschema's tray. One BRICK for each lesson a timplanspost has left, counted as Generera counts it, with one exception: a lesson that was cut from a week and has a half
 * on the tray is ONE lesson left but a brick for each half it takes to complete the post's weeks (halvesOnTheTray), so a tray can hold more bricks than `tally.left` and a class's `left` say.
 *
 * The count is demandLeftOf's (optimization/post-demand.ts), through the one function the week of förläggningar draws its posts with
 * (boardPostOf), so the figure on the board is the figure Generera sends, with one difference that is the point of a board: what is
 * already on the grundschema answers a lesson, the lessons Generera laid and nobody has locked as well as the ones it keeps. Generera counts only the ones it keeps: the free
 * ones it laid are not in its count and are replaced when its answer is written (g473 L-7). The board shows them standing, and a lesson that stands is not one to lay. A förläggning answers a lesson
 * as it does for Generera, and a lesson on the tray (parkeringen) answers none: it occupies nothing.
 *
 * NO PERSON IS NAMED. A brick says whose it is by id, as the post does; the page resolves names from the lists it already reads.
 */

/** One lesson still to lay. */
export interface TrayBrick {
  /** The timplanspost, and which of its lessons of this teacher and length this is (1..) among those still to lay. */
  postId: string;
  nth: number;
  /**
   * The picture this brick's part (the post's lessons of this teacher and length) was read in: the same on every brick of the part, another
   * the moment a lesson of the part is laid, put on the tray or taken away, or the post asks another number of lessons (a lesson moved in time does not change it). A write that lays a brick names it and is refused (409)
   * when it is not the part's now, so that two administrators who read the same picture do not both lay its last brick. The key to keep
   * a brick by on the page is `partKey` and `nth` together: two lengths of one post have the same `nth`.
   */
  partKey: string;
  /**
   * A lesson on the tray is a brick, namely itself (samordnarens beslut, g473 L-3): laying it moves the lesson back, and no new lesson is made.
   * The id of that lesson, or null for a brick that is no lesson yet. The parked lessons the tray names are those of the post's own kind
   * (the same class, subject, teacher and length) and no more than the part has lessons left: any other stays on the parking of the page.
   */
  lessonId: string | null;
  studentGroupId: string;
  subjectId: string;
  /** Whose lesson: the huvudlärare, or a share's teacher; null for a lesson nobody teaches. */
  teacherId: string | null;
  /** The medlärare, who is in the room for every lesson of the post: a question about where the brick can stand (E3's brick) asks for it. */
  coTeacherId: string | null;
  minutes: number;
  /** The weeks the post runs, which a new lesson inherits. A brick that is a half of a lesson cut from a week (`lessonId` set, halvesOnTheTray) has the half's own dates; its `recurrence` is the post's. */
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
  /** A post in a parallel block is laid with its block: the members share this id. */
  blockId: string | null;
  /** The card the fill lays it in (E7c, board-fill/block-cards.ts): the bricks of one block with the same number are taken together, and a block is laid whole. Absent: the fill cannot lay it as a card. */
  card?: number;
  /** Why the brick cannot be laid on its own, or null. */
  cannotPlace: 'BLOCK' | 'NO_TEACHER' | null;
  /**
   * How many times the server judges free for the brick, the hardest bricks first (E3's question). Null until the question exists: the
   * order of the tray is then the longest lessons first.
   */
  possibleTimes: number | null;
}

/**
 * A lesson on the tray that answers another class's post too (samläsning). It is ONE brick, under the class it is filed under, so that nothing lays it twice; here it counts for the other class as well,
 * whose post asks one brick fewer of its own.
 */
export interface TrayWaiting {
  postId: string;
  studentGroupId: string;
  subjectId: string;
  /** The class the lesson is filed under, where its brick is. */
  underGroupId: string;
  lessonId: string;
  minutes: number;
}

export interface BoardTrayResponse {
  academicYearId: string;
  /** The bricks of the class asked for, or of the year; the longest lessons first, in a fixed order. */
  bricks: TrayBrick[];
  /** The lessons on the tray that count for another class than their own, for the class asked for or for all. Absent when there is none. */
  waiting?: TrayWaiting[];
  /** The förläggningar no lesson stands for (unwritten-rows.ts): the year's, whichever class was asked for, as the board draws them in every view. The route's answer alone; absent when there is none. */
  placed?: TrayPlaced[];
  /** The year's, whichever class the bricks are of: the head's number ("771 av 809 lektioner lagda"). */
  tally: {
    /** The lessons the year's posts ask for. */
    lessons: number;
    /** Answered by a lesson that stands on the grundschema, locked or free. */
    laid: number;
    /** Answered by a förläggning, which Generera writes (E4b writes it by hand). */
    placedByRow: number;
    /**
     * Still to lay: the lessons the posts are short of, counted as Generera counts them, a lesson on the tray that another class counts too (`waiting`) once. The bricks are as many, except that a lesson
     * cut in halves with halves on the tray has a brick for each half it takes (two or three).
     */
    left: number;
  };
  /**
   * For each class with a post, the bricks it has left: the number beside the class in the picker. `gradeSpan` is the years the group's pupils are in, by the rule Lägg det som går asks a year by
   * (bricksAsked in board-fill.service.ts: a teaching group has no year of its own, its members' classes have). Only a read that asks for it (`withGrades`) gives it.
   */
  groups: Array<{ studentGroupId: string; left: number; gradeSpan?: { min: number; max: number } | null }>;
}

/** Ids sort by their characters, whatever the locale. */
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const minutesOfTime = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();

/** The problem `code` of a brick that cannot be laid on its own (a post in a block is laid with the block; a lesson nobody teaches is given a teacher first). */
export const BOARD_BRICK_CANNOT_BE_LAID = 'BOARD_BRICK_CANNOT_BE_LAID';

/** What laying a brick answers: the lesson it made (or the parked lesson it moved back), and whether it stands without a room. */
export interface LayBrickResult {
  lesson: CreateMasterLessonResult | UpdateMasterLessonResult;
  /** "Utan sal": the lesson is laid, locked, and has no room. */
  noRoom: boolean;
}

const clockOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

@Injectable()
export class BoardTrayService {
  private readonly logger = new Logger(BoardTrayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
  ) {}

  /** The year's tray, every administrator's read, with the bricks of one class when `groupId` is given, and each group's years when `withGrades` asks for them. */
  async trayOfYear(academicYearId: string, groupId: string | undefined, user: AuthenticatedUser, { withGrades = false }: { withGrades?: boolean } = {}): Promise<BoardTrayResponse> {
    return this.prisma.withRls(user, async (tx) => {
      const tray = await this.trayIn(tx, academicYearId, groupId, { withPlaced: true });
      return withGrades ? { ...tray, groups: await this.withGradeSpans(tx, user, academicYearId, tray.groups) } : tray;
    });
  }

  /**
   * The years each group's pupils are in, read as the fill reads them: through the year's class lists, a teaching group's from its members' home classes. A year two steps ahead has no class lists to
   * count yet (R6's 409): the tray is not refused for it and says no years, as the week of förläggningar does without them.
   */
  private async withGradeSpans(tx: PrismaClient, user: AuthenticatedUser, academicYearId: string, groups: BoardTrayResponse['groups']): Promise<BoardTrayResponse['groups']> {
    if (groups.length === 0) return groups;
    let basis: RosterBasis;
    try {
      basis = await rostersOfYear(tx, user, academicYearId);
    } catch (error) {
      if (error instanceof ConflictException) return groups;
      throw error;
    }
    const rows = await tx.studentGroup.findMany({ where: { academicYearId }, select: { id: true, gradeLevel: true, halfOfId: true } });
    const rosters = await loadRosters(tx, basis, groups.map((group) => group.studentGroupId), rows);
    return groups.map((group) => ({ ...group, gradeSpan: gradeSpanOf(rosters, [group.studentGroupId]) }));
  }

  /**
   * LAY A BRICK (E4): the part's brick becomes a locked lesson of the post, or the parked lesson that is the brick is moved back and locked.
   *
   * One transaction, and the write is made on top of the picture the reader read: the part is read again under the post's lock, and a request
   * whose `partKey` is not the part's now is refused with 409 REQUIREMENT_PLACEMENTS_STALE (the code the week of förläggningar answers the same
   * way) and nothing is written, so that two administrators who read the same brick do not both lay it. The locks are taken in the order every
   * writer of the grundschema takes them: the mode and the year first, then the post.
   *
   * The lesson is the school's (handgjord) and locked, so Generera keeps it and counts it for the post. It is laid through the hand edit's own
   * write (createIn and updateIn), so it is judged as every other hand edit is (the one judge), logged, announced and warned about as one.
   *
   * DIREKT (P5, beslut 8; g490 M-5). A parked lesson laid back moves its calendar rows as any drag does (parking leaves them standing), and it asks the school's
   * question through the write it is made with: updateIn is MasterLessonsService.update, which calls requireDirectReachAnswered after propagateTemplateChange,
   * in this transaction, with propagatedLessons + removedCalendarLessons, so 409 DIRECT_REACH_UNANSWERED rolls the whole lay back. A brick that is no lesson yet
   * (createIn) reaches nobody: its calendar rows come with the next generation of the calendar. A second call here, with the same number in the same
   * transaction, could never answer differently, so there is none; probe-direkt-fragan.ts (i) holds it against a real database, and a lay that left the
   * hand edit's write would have to ask the question itself.
   */
  async lay(dto: LayBrickDto, user: AuthenticatedUser, run?: RunWrite): Promise<LayBrickResult> {
    // As a swap's (swaps.service.ts apply): a run's brick refused at a teacher's days has read the post, and the transaction that read it is rolled back.
    const shutByDays = new Set<string>();
    try {
      return await this.layAlone(dto, user, shutByDays, run);
    } catch (error) {
      await logDaysRefusal(this.prisma, user, shutByDays, this.logger);
      throw error;
    }
  }

  private layAlone(dto: LayBrickDto, user: AuthenticatedUser, shutByDays: Set<string>, run?: RunWrite): Promise<LayBrickResult> {
    return this.prisma.withRls(user, async (tx) => {
      await run?.enter?.(tx);
      // A run's Lägg (F1: the brick Gör plats found a free place for, with nothing to move) is the machine's choice, and takes no class's lunch break, as its other writes.
      const result = await this.layIn(tx, dto, user, run !== undefined);
      // The machine's brick makes no post's or teacher's week worse (week-rules.ts); a person's own lay is told of it, not refused.
      if (run !== undefined) {
        const worse = await weekRulesBroughtByWrite(tx, user, dto.academicYearId, [result.lesson], new Map());
        if (worse !== null) {
          if (worse.code === 'TEACHER_DAYS') shutByDays.add(worse.teacherId);
          throw lessonRefusedConflict([{ verdict: { refusals: [{ reason: worse.code, params: broughtParams(worse) }] } }]);
        }
      }
      await run?.record(tx, { laid: [result.lesson.id], moved: [] });
      return result;
    });
  }

  /**
   * `lay` inside a transaction the caller holds, with every check and lock `lay` makes and nothing else: the swap that makes room for a brick (E5a,
   * `forBrick`) writes its moves and lays the brick in ONE transaction, so that a lay refused for a stale part, a room that does not fit or Direkt's
   * question takes the moves back with it and nobody is left with a timetable moved for a brick that was not laid (g514 L-7). `proposal`: the place is the swap's proposal
   * (Gör plats), not the person's own choice.
   */
  async layIn(tx: PrismaClient, dto: LayBrickDto, user: AuthenticatedUser, proposal = false, taught?: TaughtChange[]): Promise<LayBrickResult> {
    const year = await tx.academicYear.findUnique({ where: { id: dto.academicYearId }, select: { id: true } });
    if (!year) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
    const post = await tx.teachingRequirement.findUnique({ where: { id: dto.postId }, select: { academicYearId: true } });
    if (!post || post.academicYearId !== dto.academicYearId) throw new NotFoundException({ message: 'Timplansposten finns inte i läsåret.', code: TEACHING_POST_NOT_FOUND });
    await enterGrundschemaWrite(tx, requireSchoolId(user));
    await lockYearForGrundschemaEdit(tx, dto.academicYearId);
    // A proposal's brick takes its turn with the swaps (L2b, lockWeekRules): after the year's lock and before the post.
    if (proposal) await lockWeekRules(tx, { academicYearId: dto.academicYearId });
    await lockPostForShares(tx, dto.postId);

    const bricks = (await this.trayIn(tx, dto.academicYearId, undefined)).bricks.filter(
      (brick) => brick.postId === dto.postId && brick.minutes === dto.minutes && brick.teacherId === (dto.teacherId ?? null),
    );
    // The part's bricks differ in their dates when halves on the tray are among them (halvesOnTheTray). A lesson on the tray that is laid back keeps its own, and every brick says the same of the
    // rest; a brick that is no lesson yet takes the post's, so it is the one that is asked for, not the first of the part.
    const brick = (dto.lessonId === undefined ? bricks.find((entry) => entry.lessonId === null) : undefined) ?? bricks[0];
    if (!brick || brick.partKey !== dto.partKey) throw staleConflict(dto.postId);
    // Every brick of the part is a lesson on the tray (a brick is that lesson, namely itself): a request that names none of them asks for a new
    // lesson beside the parked one, which would stay on the tray while the post counts the new one. The picture the request read is not the part's
    // way of being laid now; it names the lesson (`lessonId` of the brick) or it is stale.
    if (dto.lessonId === undefined && bricks.every((entry) => entry.lessonId !== null)) throw staleConflict(dto.postId);
    if (brick.cannotPlace !== null) {
      throw new ConflictException({
        message:
          brick.cannotPlace === 'BLOCK'
            ? 'Lektionen ligger i ett parallellt block och läggs med blocket.'
            : 'Lektionen har ingen lärare och kan inte läggas förrän posten har en.',
        code: BOARD_BRICK_CANNOT_BE_LAID,
        params: { requirementId: dto.postId, reason: brick.cannotPlace },
      });
    }
    return this.writeBrick(
      tx,
      brick,
      {
        academicYearId: dto.academicYearId,
        postId: dto.postId,
        dayOfWeek: dto.dayOfWeek,
        startTime: dto.startTime,
        roomId: dto.roomId ?? null,
        lessonId: dto.lessonId,
        exempt: dto.exempt,
        ownLessonIds: new Set(bricks.flatMap((entry) => (entry.lessonId === null ? [] : [entry.lessonId]))),
        ...(proposal ? { proposal: true } : {}),
        ...(taught ? { taught } : {}),
      },
      user,
    );
  }

  /**
   * THE WRITE OF A LAID BRICK, which lay and the fill's Ta in (board-fill) share: the room the generator would not take is refused, and the brick becomes a
   * locked lesson through the hand edit's own write (updateIn for the lesson on the tray, createIn for a brick that is no lesson yet), so it is judged,
   * logged, announced and asked about in Direkt as every other hand edit is. The caller has taken the locks and read the brick under them.
   */
  async writeBrick(
    tx: PrismaClient,
    brick: TrayBrick,
    at: {
      academicYearId: string;
      postId: string;
      dayOfWeek: number;
      startTime: string;
      roomId: string | null;
      lessonId?: string;
      exempt?: LayBrickDto['exempt'];
      /** The lessons on the tray that are bricks of this part: the lesson named must be one of them. */
      ownLessonIds: ReadonlySet<string>;
      /** The school's LOCK rules for rooms when the caller has read them for many lessons (Ta in); a single lay reads them itself. */
      roomLocks?: readonly RoomLockRule[];
      /** The lesson on the tray's own other classes and named pupils, when the caller has read them for many lessons (Ta in); a single lay reads them itself. */
      own?: OwnOfLesson;
      /**
       * A caller that writes many lessons in one transaction (Ta in) gives a list: a lesson laid back from the tray whose published lessons moved is put on it, and the
       * caller tells every person once for all of them (MasterLessonsService.tellOnce), as Flera på en gång does. Left out, the notice is written lesson by lesson.
       */
      told?: MasterLessonResult[];
      /** The place is the machine's (Ta in, Gör plats): the write takes no class's lunch break (lunch-break.ts). Left out, it is the person's own lay, which is told. */
      proposal?: boolean;
      /** The caller counts "Max lektioner per dag" over the finished week itself (a Ta in that moves lessons). */
      capByCaller?: boolean;
      /** The caller tells the lessons' teachers itself, once for all it writes (LessonWriteOptions.taughtByCaller). */
      taught?: TaughtChange[];
    },
    user: AuthenticatedUser,
  ): Promise<LayBrickResult> {
    const asked = {
      ...(at.proposal === true ? { proposal: true, ...(at.capByCaller === true ? { capByCaller: true } : {}) } : {}),
      ...(at.taught ? { taughtByCaller: at.taught } : {}),
    };
    const options = Object.keys(asked).length > 0 ? asked : undefined;
    const roomId = at.roomId;
    // A room the generator would not put the lesson in is refused as such, and "Utan sal" (no room) is the way to lay the brick all the same.
    // The room is asked the needs the proposal chose it for: a brick that is a lesson on the tray brings its other classes and its named pupils (g528 L-3).
    // Only a lesson that is one of the part's own is read: a lessonId of any other lesson is stale (below), and its pupils are no business of this room.
    const own = roomId === null || at.lessonId === undefined || !at.ownLessonIds.has(at.lessonId) ? at.own : (at.own ?? (await readOwnOfLessons(tx, [at.lessonId])).get(at.lessonId));
    const refusedRoom =
      roomId === null ? null : await layRoomRefusal(tx, user, { academicYearId: at.academicYearId, studentGroupId: brick.studentGroupId, subjectId: brick.subjectId, roomId, ...attendanceOf(brick.studentGroupId, own) }, at.roomLocks);
    if (refusedRoom !== null) throw roomNotAllowed(roomId!, refusedRoom, undefined, 409);
    const endTime = clockOf(Number(at.startTime.slice(0, 2)) * 60 + Number(at.startTime.slice(3, 5)) + brick.minutes);
    if (at.lessonId !== undefined) {
      // The brick that is a lesson on the tray: only one of the part's own (the tray names them, and no other), moved back where it was put.
      if (!at.ownLessonIds.has(at.lessonId)) throw staleConflict(at.postId);
      const lesson = await this.masters.updateIn(
        tx,
        at.lessonId,
        { isParked: false, dayOfWeek: at.dayOfWeek, startTime: at.startTime, endTime, roomId, isLocked: true, exempt: at.exempt },
        user,
        at.told,
        options,
      );
      return { lesson, noRoom: roomId === null };
    }
    const lesson = await this.masters.createIn(
      tx,
      {
        academicYearId: at.academicYearId,
        subjectId: brick.subjectId,
        studentGroupId: brick.studentGroupId,
        teacherId: brick.teacherId,
        coTeacherId: brick.coTeacherId,
        roomId,
        dayOfWeek: at.dayOfWeek,
        startTime: at.startTime,
        endTime,
        isLocked: true,
        recurrence: brick.recurrence,
        startDate: brick.startDate,
        endDate: brick.endDate,
        exempt: at.exempt,
      },
      user,
      options,
    );
    return { lesson, noRoom: roomId === null };
  }

  /** The year's tray read inside a transaction the caller holds (the fill's propose and apply read it under their own locks). */
  async trayIn(tx: PrismaClient, academicYearId: string, groupId: string | undefined, { withPlaced = false }: { withPlaced?: boolean } = {}): Promise<BoardTrayResponse> {
    const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { id: true, schoolId: true } });
    if (!year) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
    const [posts, rows, lessons, aside, blocks] = await Promise.all([
      tx.teachingRequirement.findMany({ where: { academicYearId }, select: BOARD_POST_SELECT, orderBy: { id: 'asc' } }),
      tx.teachingRequirementPlacement.findMany({ where: { requirement: { academicYearId } }, select: VIEW_SELECT }),
      // Every lesson standing on the grundschema: the locked and the free (not a lesson on the tray, and not one Generera wrote from a
      // förläggning, which is that förläggning's row and is counted there).
      tx.masterLesson.findMany({ where: { academicYearId, isParked: false, fromPlacement: false }, select: BOARD_KEPT_SELECT }),
      // What stands aside from that count: the lessons on the tray (parkeringen: bricks themselves) and the lessons Generera wrote from a
      // förläggning (counted by their rows, unless the row has gone: g473 L-4). One read for the two.
      tx.masterLesson.findMany({
        where: { academicYearId, OR: [{ isParked: true, fromPlacement: false }, { isParked: false, fromPlacement: true }] },
        select: { ...BOARD_KEPT_SELECT, isParked: true, fromPlacement: true },
      }),
      // The blocks with a lesson placed: a placed lesson of a block answers one lesson of each member.
      loadBlocksOfYear(tx, academicYearId, { onlyPlaced: true }),
    ]);
    // Överlämningen: the count reads a half before its date as the successor's place (handover-history.ts). A lesson laid back keeps its own teacher.
    const history = await readHandoverHistory(tx, posts);
    const seen = <T extends Parameters<typeof history.seenAsNow>[0]>(lesson: T, studentGroupId: string): T => history.seenAsNow(lesson, studentGroupId);
    const standing = lessons.map(keptForCountOf);
    // The rows' slots only: the lessons are counted below, when the ones the rows do not account for are known.
    const { slotsOf } = countedPostsOf(posts, rows, new Map(), blocks);
    // A lesson Generera wrote from a förläggning is answered by its row (or its block's lesson). When the row has been taken away the lesson stays
    // until the next Generera (preserved-lessons.ts), and then it answers a lesson itself: the ones no slot of the post's class and subject
    // accounts for, time by time, are counted as standing lessons.
    const slotLeft = new Map<string, number>();
    for (const post of posts) {
      for (const slot of slotsOf.get(post.id) ?? []) {
        const key = `${post.studentGroupId}|${post.subjectId}|${slot.dayOfWeek}|${slot.startMinutes}|${slot.minutes}`;
        slotLeft.set(key, (slotLeft.get(key) ?? 0) + 1);
      }
    }
    const orphans: Array<typeof aside[number] & { minutes: number }> = [];
    const slotOfWritten = (lesson: typeof aside[number] & { minutes: number }): string =>
      `${lesson.studentGroupId}|${lesson.subjectId}|${lesson.dayOfWeek}|${minutesOfTime(lesson.startTime)}|${lesson.minutes}`;
    // Two halves are one förläggning's lesson (a handover cuts it at its date): a chain takes one slot, and is counted as standing whole.
    for (const chain of lessonsOfHalves(aside.filter((lesson) => lesson.fromPlacement).map(keptForCountOf), (lesson) => `${slotOfWritten(lesson)}|${lesson.recurrence}`)) {
      const key = slotOfWritten(chain[0]!);
      const accounted = slotLeft.get(key) ?? 0;
      if (accounted > 0) slotLeft.set(key, accounted - 1);
      else orphans.push(...chain);
    }
    // A lesson written from a förläggning answers its own class's post by its row. Opened to a second class since, it answers that class's post by itself.
    const counted = new Set(orphans.map((lesson) => lesson.id));
    const opened = aside.filter((lesson) => lesson.fromPlacement && lesson.extraGroups.length > 0 && !counted.has(lesson.id)).map(keptForCountOf);
    const openedIds = new Set(opened.map((lesson) => lesson.id));
    const covering = lessonsByPost([...standing, ...orphans, ...opened], seen, (lesson) =>
      openedIds.has(lesson.id) ? classesAnswered(lesson).slice(1) : classesAnswered(lesson),
    );
    const locksByPost = new Map(posts.map((post) => [post.id, coveringLocksOf(boardPostShape(post), covering.get(postKey(post.studentGroupId, post.subjectId)) ?? [])]));
    const views = posts.map((post) => boardPostOf(boardPostShape(post), locksByPost.get(post.id) ?? [], slotsOf.get(post.id) ?? [], ''));
    // The lessons on the tray, by their kind: a part takes at most as many of them as it has lessons left.
    const parked = history.allAsNow(aside.filter((lesson) => lesson.isParked).map(keptForCountOf)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // The halves on the tray that, laid back beside the halves that stand, complete a post's weeks: by post and part, in rounds of the halves one lesson is made of.
    const halvesOf = halvesOnTheTray(
      posts.map(boardPostShape),
      views,
      slotsOf,
      covering,
      parked,
      groupId,
    );

    const shapeOf = (view: BoardPostView): BoardPost => boardPostShape(posts.find((entry) => entry.id === view.id)!);
    /** The bricks of one part of one post: its own parked lessons, the halves, and new ones for the rest less what the post waits for. */
    const bricksOfPart = (view: BoardPostView, part: BoardPartView, shared: ReadonlyArray<{ lessonId: string }>): TrayBrick[] => {
      // Of the post's own kind, and one that answers the post when it stands: the weeks it runs enclose the post's (lockCoversDemand, as the count
      // reads a standing lesson). A parked lesson of every week beside a post of odd weeks is laid back as itself and answers nothing of the post,
      // so the post would show the same brick again after the lay.
      const shape = shapeOf(view);
      const own = wholeParkedOf(parked, view, part, shape);
      const taken = own.slice(0, part.left);
      // A half cut from a lesson and set aside beside the halves that stand: laid back it completes the post's weeks, so it is the brick, with its own weeks, and no new
      // lesson for the whole of them is asked for (halvesOnTheTray).
      const rounds = halvesOf.get(view.id)?.get(partOf(part)) ?? [];
      const halves = rounds.flat();
      const partKey = createHash('sha256')
        .update(JSON.stringify([view.id, part.teacherId, part.minutes, part.count, part.locked, part.placed, part.left, taken.map((lesson) => lesson.id), ...(halves.length > 0 ? [halves.map((lesson) => lesson.id)] : []), ...(shared.length > 0 ? [{ waiting: shared.map((entry) => entry.lessonId) }] : [])]))
        .digest('hex')
        .slice(0, 16);
      const bricks: TrayBrick[] = [];
      const brickOf = (nth: number, lesson: (KeptForCount & { id: string }) | undefined, ownWeeks: boolean): TrayBrick => ({
        postId: view.id,
        nth,
        partKey,
        lessonId: lesson?.id ?? null,
        studentGroupId: view.studentGroupId,
        subjectId: view.subjectId,
        teacherId: part.teacherId,
        coTeacherId: view.coTeacherId,
        minutes: part.minutes,
        // A half is of the post's own parity (halvesOnTheTray): what it has of its own are its dates.
        recurrence: view.recurrence,
        startDate: ownWeeks && lesson ? dayOf(lesson.startDate) : view.startDate,
        endDate: ownWeeks && lesson ? dayOf(lesson.endDate) : view.endDate,
        blockId: view.cannotPlace === 'BLOCK' ? (posts.find((post) => post.id === view.id)?.blockId ?? null) : null,
        cannotPlace: view.cannotPlace ?? part.cannotPlace,
        possibleTimes: null,
      });
      let nth = 0;
      for (const lesson of taken) bricks.push(brickOf((nth += 1), lesson, false));
      for (const lesson of halves) bricks.push(brickOf((nth += 1), lesson, true));
      for (let more = part.left - taken.length - rounds.length - shared.length; more > 0; more -= 1) bricks.push(brickOf((nth += 1), undefined, false));
      return bricks;
    };

    // Samläsning: a lesson on the tray that is a brick under its own class counts for its other classes' posts too, which then ask one brick fewer of their own.
    const sharedRows = new Map(aside.filter((lesson) => lesson.isParked && lesson.extraGroups.length > 0).map((lesson) => [lesson.id, lesson]));
    // The lesson each part offers as its brick. Only such a lesson: one that no post has a lesson left for stands on the parking of the page, and is nobody's brick.
    const offeredBy = views.flatMap((view) => view.parts.flatMap((part) => wholeParkedOf(parked, view, part, shapeOf(view)).slice(0, part.left).map((lesson) => ({ view, part, id: lesson.id }))));
    // Another class waits for it only if a button can lay it: not a shared post's lesson with no teacher, and a block's only as one of the block's cards (which lay it with the block's
    // other posts). Else it would wait for ever, so it asks its own brick.
    const inCards = new Set<string | null>();
    if (offeredBy.some((entry) => entry.view.cannotPlace === 'BLOCK' && sharedRows.has(entry.id))) {
      const ofBlocks = views.filter((view) => view.cannotPlace === 'BLOCK').flatMap((view) => view.parts.flatMap((part) => bricksOfPart(view, part, [])));
      for (const card of await readBlockCards(tx, academicYearId, ofBlocks)) for (const brick of card.bricks) inCards.add(brick.lessonId);
    }
    const waiting = waitingFor(
      posts.map(boardPostShape),
      views,
      slotsOf,
      covering,
      parked,
      // As each post reads the lesson: a post that has changed teacher reads the half before the date as its successor's.
      (lessonId, studentGroupId) => keptForCountOf(seen(sharedRows.get(lessonId)!, studentGroupId)),
      new Set(offeredBy.filter((entry) => (entry.view.cannotPlace === null && entry.part.cannotPlace === null) || inCards.has(entry.id)).map((entry) => entry.id)),
      halvesOf,
    );

    const tally = { lessons: 0, laid: 0, placedByRow: 0, left: 0 };
    const leftOfGroup = new Map<string, number>();
    const bricks: TrayBrick[] = [];
    for (const view of views) {
      leftOfGroup.set(view.studentGroupId, leftOfGroup.get(view.studentGroupId) ?? 0);
      for (const part of view.parts) {
        tally.lessons += part.count;
        tally.laid += part.locked;
        tally.placedByRow += part.placed;
        const shared = waiting.filter((entry) => entry.postId === view.id && entry.part === partOf(part));
        tally.left += part.left - shared.length;
        leftOfGroup.set(view.studentGroupId, (leftOfGroup.get(view.studentGroupId) ?? 0) + part.left);
        if (groupId !== undefined && view.studentGroupId !== groupId) continue;
        bricks.push(...bricksOfPart(view, part, shared));
      }
    }
    // The longest lessons first, then in a fixed order, so that a brick keeps its place from one read to the next.
    bricks.sort((a, b) => b.minutes - a.minutes || order(a.postId, b.postId) || order(a.teacherId ?? '', b.teacherId ?? '') || a.nth - b.nth);
    // The year's blocks the fill can lay, marked on their bricks (E7c). A class's tray holds only that class's, which is never a whole block of several.
    if (groupId === undefined) {
      const cards = await readBlockCards(tx, academicYearId, bricks);
      cards.forEach((card, at) => card.bricks.forEach((brick) => (brick.card = at)));
    }
    const listed = waiting.filter((entry) => groupId === undefined || entry.studentGroupId === groupId).map(({ part: _part, ...entry }) => entry);
    // The cards of the förläggningar no lesson stands for: one statement more, and only in a year that has a förläggning (the two reads above found none otherwise).
    let placed: TrayPlaced[] = [];
    if (withPlaced && (rows.length > 0 || blocks.length > 0)) {
      const written = aside
        .filter((lesson) => lesson.fromPlacement && !lesson.isParked)
        .map((lesson) => ({ ...lesson, startMinutes: minutesOfTime(lesson.startTime), endMinutes: minutesOfTime(lesson.endTime) }));
      placed = unwrittenRowsOf(await readRowsOfYear(tx, { academicYearId, schoolId: year.schoolId }, new ConflictReads()), written);
    }
    return {
      academicYearId,
      bricks,
      ...(listed.length > 0 ? { waiting: listed } : {}),
      ...(placed.length > 0 ? { placed } : {}),
      tally,
      groups: [...leftOfGroup].map(([studentGroupId, left]) => ({ studentGroupId, left })).sort((a, b) => order(a.studentGroupId, b.studentGroupId)),
    };
  }
}

/** A lesson on the tray as the count reads it, with its id. */
type ParkedLesson = KeptForCount & { id: string };

const dayOf = (date: Date | null): string | null => (date ? date.toISOString().slice(0, 10) : null);
/** A part of a post by what tells its lessons apart: whose and how long. */
const partOf = (part: Pick<BoardPartView, 'teacherId' | 'minutes'>): string => `${part.teacherId ?? ''}|${part.minutes}`;

/** The parked lessons of the part's own kind that, laid back, answer the post alone: the weeks they run enclose the post's (lockCoversDemand). */
function wholeParkedOf(parked: readonly ParkedLesson[], view: Pick<BoardPostView, 'studentGroupId' | 'subjectId'>, part: Pick<BoardPartView, 'teacherId' | 'minutes'>, shape: BoardPost): ParkedLesson[] {
  return parked.filter(
    (lesson) =>
      lesson.studentGroupId === view.studentGroupId && lesson.subjectId === view.subjectId && lesson.teacherId === part.teacherId && lesson.minutes === part.minutes && lockCoversDemand(lesson, shape),
  );
}

/**
 * Whether Generera keeps a lesson that stands (preserved-lessons.ts: hand-made, locked and not written from a förläggning, or opened to a second class; named pupils are not read here, so a free
 * lesson with them counts as thrown away, which is the cautious side). The rows the tray reads carry the columns; a row that lacks them is read as kept.
 */
const keptByGenerera = (lesson: KeptForCount): boolean => {
  const row = lesson as KeptForCount & { isGenerated?: boolean; isLocked?: boolean; fromPlacement?: boolean; extraGroups?: readonly unknown[] };
  return row.isGenerated !== true || (row.isLocked === true && row.fromPlacement !== true) || (row.extraGroups?.length ?? 0) > 0;
};

/** The most halves of one lesson that are looked for, and the most parked halves of one part that are tried together (a post is cut a few times, not a dozen). */
const MOST_HALVES_OF_A_LESSON = 3;
const MOST_PARKED_HALVES_TRIED = 8;

/** Every way to take `size` of the list, in the order of the list. */
function* combinationsOf<T>(list: readonly T[], size: number, from = 0): Generator<T[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let at = from; at <= list.length - size; at += 1) for (const rest of combinationsOf(list, size - 1, at + 1)) yield [list[at]!, ...rest];
}

/**
 * THE HALVES ON THE TRAY (E6-2b). A lesson cut from a week is two lessons that are one (coveringLessons): the post is answered while the halves between them run its weeks. Set
 * one of them aside (the tray) and the post is short of a lesson again, and the tray said "a lesson for the whole of the post's weeks", a new lesson beside the half that stands
 * and the one that is set aside. The half that is set aside is the lesson to lay: it completes the weeks, with its own, and nothing else is asked for.
 *
 * For each part of each post that still has a lesson left after the parked lessons that answer it alone (a whole one, `wholeParkedOf`), the halves on the tray of the part's own
 * kind (the class, subject, teacher, length and parity) are tried, the fewest that make one more lesson of the post answered: the post is counted again as Generera counts it
 * (boardPostOf over the lessons that stand and those halves) and must be one lesson less short in this part. The smallest set that does is the part's next round of halves, and
 * the search goes on from there for the next lesson left. Halves that complete nothing (a gap beside them: a week with no lesson is not answered) stay on the parking of the page.
 * Pure: what the tray reads is what it is given. Returns, by post and then by part, each round's halves in the order of their weeks.
 */
export function halvesOnTheTray(
  shapes: readonly BoardPost[],
  views: readonly BoardPostView[],
  slotsOf: ReadonlyMap<string, Parameters<typeof boardPostOf>[2]>,
  covering: ReadonlyMap<string, readonly KeptForCount[]>,
  parked: readonly ParkedLesson[],
  groupId: string | undefined,
): Map<string, Map<string, ParkedLesson[][]>> {
  const found = new Map<string, Map<string, ParkedLesson[][]>>();
  if (parked.length === 0) return found;
  const leftIn = (view: BoardPostView): number => view.parts.reduce((sum, part) => sum + part.left, 0);
  const partLeft = (view: BoardPostView, part: BoardPartView): number => view.parts.find((entry) => partOf(entry) === partOf(part))?.left ?? 0;
  const runsAWeek = (lesson: KeptForCount): boolean => !(lesson.startDate && lesson.endDate && lesson.endDate < lesson.startDate);
  const order = (a: ParkedLesson, b: ParkedLesson): number =>
    (a.startDate?.getTime() ?? -Infinity) - (b.startDate?.getTime() ?? -Infinity) || (a.endDate?.getTime() ?? Infinity) - (b.endDate?.getTime() ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  views.forEach((first, at) => {
    const shape = shapes[at]!;
    if (first.cannotPlace === 'BLOCK' || (groupId !== undefined && first.studentGroupId !== groupId)) return;
    // The chain is judged as Generera will read it once the half is laid: it keeps what is hand-made, locked or opened to a class, counts only that, and writes over the free lessons it wrote (it does not count them). A half that
    // completes its weeks only beside a free lesson of Generera's is no brick: laid back (locked), the tray would call the post answered and the next Generera would ask the engine for a whole lesson
    // again, beside the half. Such a half stays on the parking of the page and the brick is a new lesson, as before.
    const answering = covering.get(postKey(shape.studentGroupId, shape.subjectId)) ?? [];
    let standing: readonly KeptForCount[] = answering.filter(keptByGenerera);
    let current = standing.length === answering.length ? first : boardPostOf(shape, coveringLocksOf(shape, standing), slotsOf.get(first.id) ?? [], '');
    const used = new Set<string>();
    for (const part of first.parts) {
      let want = part.left - Math.min(part.left, wholeParkedOf(parked, first, part, shape).length);
      if (want <= 0) continue;
      const tryable = parked
        .filter(
          (lesson) =>
            lesson.studentGroupId === first.studentGroupId &&
            lesson.subjectId === first.subjectId &&
            lesson.teacherId === part.teacherId &&
            lesson.minutes === part.minutes &&
            lesson.recurrence === shape.recurrence &&
            !lockCoversDemand(lesson, shape) &&
            runsAWeek(lesson) &&
            !used.has(lesson.id),
        )
        .sort(order)
        .slice(0, MOST_PARKED_HALVES_TRIED);
      while (want > 0 && tryable.length > 0) {
        let round: { halves: ParkedLesson[]; view: BoardPostView } | null = null;
        for (let size = 1; size <= Math.min(MOST_HALVES_OF_A_LESSON, tryable.length) && round === null; size += 1) {
          for (const halves of combinationsOf(tryable, size)) {
            const view = boardPostOf(shape, coveringLocksOf(shape, [...standing, ...halves]), slotsOf.get(first.id) ?? [], '');
            if (leftIn(view) === leftIn(current) - 1 && partLeft(view, part) === partLeft(current, part) - 1) {
              round = { halves, view };
              break;
            }
          }
        }
        if (round === null) break;
        for (const half of round.halves) {
          used.add(half.id);
          tryable.splice(tryable.indexOf(half), 1);
        }
        standing = [...standing, ...round.halves];
        current = round.view;
        want -= 1;
        const byPart = found.get(first.id) ?? new Map<string, ParkedLesson[][]>();
        byPart.set(partOf(part), [...(byPart.get(partOf(part)) ?? []), [...round.halves].sort(order)]);
        found.set(first.id, byPart);
      }
    }
  });
  return found;
}

/**
 * THE LESSONS ON THE TRAY THAT COUNT FOR ANOTHER CLASS (samläsning). For each post of an extra class of such a lesson: laid back, would the lesson answer one of the lessons the post still lacks? Counted
 * as the tray counts, over the lessons that answer the post now and those already set against it. It takes the place of a brick of the post's own only, never of a lesson that is itself a brick there.
 */
function waitingFor(
  shapes: readonly BoardPost[],
  views: readonly BoardPostView[],
  slotsOf: ReadonlyMap<string, Parameters<typeof boardPostOf>[2]>,
  covering: ReadonlyMap<string, readonly KeptForCount[]>,
  parked: ReadonlyArray<KeptForCount & { id: string }>,
  seenFor: (lessonId: string, studentGroupId: string) => KeptForCount,
  offered: ReadonlySet<string>,
  halvesOf: ReadonlyMap<string, ReadonlyMap<string, readonly (readonly ParkedLesson[])[]>>,
): Array<TrayWaiting & { part: string }> {
  const found: Array<TrayWaiting & { part: string }> = [];
  const leftIn = (view: BoardPostView): number => view.parts.reduce((sum, part) => sum + part.left, 0);
  views.forEach((view, at) => {
    const shape = shapes[at]!;
    if (view.cannotPlace === 'BLOCK') return;
    const candidates = parked
      .filter((lesson) => offered.has(lesson.id) && lesson.subjectId === view.subjectId && isSharedInto(lesson, view) && classesAnswered(lesson).includes(view.studentGroupId))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (candidates.length === 0) return;
    // Counted on top of what stands AND of the lessons on the tray that are bricks of this post already: the shared one takes only what those leave.
    const own = view.parts.flatMap((part) => [...wholeParkedOf(parked, view, part, shape).slice(0, part.left), ...(halvesOf.get(view.id)?.get(partOf(part)) ?? []).flat()]);
    let standing: readonly KeptForCount[] = [...(covering.get(postKey(shape.studentGroupId, shape.subjectId)) ?? []), ...own];
    let current = own.length === 0 ? view : boardPostOf(shape, coveringLocksOf(shape, standing), slotsOf.get(view.id) ?? [], '');
    for (const lesson of candidates) {
      const asSeen = seenFor(lesson.id, view.studentGroupId);
      const next = boardPostOf(shape, coveringLocksOf(shape, [...standing, asSeen]), slotsOf.get(view.id) ?? [], '');
      if (leftIn(next) !== leftIn(current) - 1) continue;
      const part = current.parts.find((entry) => (next.parts.find((other) => partOf(other) === partOf(entry))?.left ?? 0) === entry.left - 1);
      if (!part) continue;
      found.push({ postId: view.id, studentGroupId: view.studentGroupId, subjectId: view.subjectId, underGroupId: lesson.studentGroupId, lessonId: lesson.id, minutes: lesson.minutes, part: partOf(part) });
      standing = [...standing, asSeen];
      current = next;
    }
  });
  return found;
}

/** The 409 of a lay made on top of a part somebody has changed since: the week of förläggningars code, said for the post's bricks. */
function staleConflict(requirementId: string): ConflictException {
  return new ConflictException({
    message: 'Postens brickor har ändrats sedan du läste dem. Läs om dem och försök igen.',
    code: REQUIREMENT_PLACEMENTS_STALE,
    params: { requirementId },
  });
}
