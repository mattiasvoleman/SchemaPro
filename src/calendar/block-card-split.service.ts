import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { outOfTime } from '../common/bulk';
import { isWriteConflict, writeConflict } from '../common/utils/prisma-errors';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { lockYearsOfLessonsForGrundschemaEdit } from '../optimization/regeneration-lock';
import { requireDirectReachAnswered } from '../publication/direct-reach';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { readLessonBlock, sameSlot, type BlockSlot } from './block-lessons';
import { LUNCH_BREAK_TAKEN, oneAClassDay, type LunchWarning } from './lesson-judge';
import { BLOCK_SPLIT_CAP, BLOCK_SPLIT_PERIOD_CAP, type MergeBlockCardDto, type SplitBlockCardDto } from './dto/block-card-split.dto';
import { holdRowsOfLessons } from './hold-lesson-rows';
import { LessonSplitService, type SplitResult } from './lesson-split.service';
import { blockCardStale, MasterLessonsService, notABlockCard, type LessonWarning, type MasterLessonResult, type MoveBlockCardResult } from './master-lessons.service';
import { massEditTimeoutMs } from './mass-edit.service';
import { toDateString } from './publish-days';
import { exemptionsOf } from './lesson-exemption';
import { REQUEST_NOT_VALID } from '../common/problems';

export const BLOCK_SPLIT_TOO_BIG = 'BLOCK_SPLIT_TOO_BIG';
/** The card's lessons were cut into parts that run different weeks: a lov that only some of its classes' årskurser have (SchoolBreaks, minGradeLevel) decides what a cut leaves of each. */
export const BLOCK_SPLIT_WEEKS_DIFFER = 'BLOCK_SPLIT_WEEKS_DIFFER';

/** An Ångra of a split whose parts have been moved or deleted since (or put together already). */
export const BLOCK_SPLIT_CHANGED = 'BLOCK_SPLIT_CHANGED';
export const BLOCK_SPLIT_TIMED_OUT = 'BLOCK_SPLIT_TIMED_OUT';

export interface SplitBlockCardResult {
  /** The parts from the week, as they stand now: the card's and, when a block on the same times moved with it, that card's. */
  lessons: MasterLessonResult[];
  propagatedLessons: number;
  removedCalendarLessons: number;
  removedWithDayWork: number;
  warnings: LessonWarning[];
  /** The lessons the card's move locked (the block whole, as any card move does). */
  lockedLessonIds: string[];
  lockedByMove?: true;
  /** Sent back as it is to `POST block-card/merge`: the Ångra. */
  undo: MergeBlockCardDto;
}

export interface MergeBlockCardResult {
  lessonIds: string[];
  propagatedLessons: number;
  removedCalendarLessons: number;
  /** What the cards' way back was told (a class left without its lunch break, a post's limit): the Ångra is a change like any other. */
  warnings: LessonWarning[];
}

/** Each warning once: the cards of one block are warned alike, and a class's missing break is one statement for each day. */
const oneAWarning = (warnings: readonly LessonWarning[]): LessonWarning[] => {
  const lunch = oneAClassDay(warnings.filter((warning): warning is LunchWarning => warning.code === LUNCH_BREAK_TAKEN));
  const others = new Map(warnings.filter((warning) => warning.code !== LUNCH_BREAK_TAKEN).map((warning) => [JSON.stringify(warning), warning]));
  return [...others.values(), ...lunch];
};

const SELECT = {
  id: true,
  academicYearId: true,
  studentGroupId: true,
  subjectId: true,
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  recurrence: true,
  startDate: true,
  endDate: true,
  isParked: true,
  isGenerated: true,
  exemptFrom: true,
} as const;

interface CardLesson {
  id: string;
  academicYearId: string;
  studentGroupId: string;
  subjectId: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: BlockSlot['recurrence'];
  startDate: Date | null;
  endDate: Date | null;
  isParked: boolean;
  isGenerated: boolean;
  exemptFrom: string[];
}

interface Card {
  blockId: string;
  academicYearId: string;
  origin: BlockSlot;
  lessons: CardLesson[];
  /** The card of the block on this one's times, standing whole at its day and clock (a term's other half, or the other half's alternate weeks): it moves with it. */
  followers: CardLesson[];
}

const clock = (time: Date): string => time.toISOString().slice(11, 16);
const slotOf = (lesson: CardLesson): BlockSlot => ({
  dayOfWeek: lesson.dayOfWeek,
  startTime: clock(lesson.startTime),
  endTime: clock(lesson.endTime),
  recurrence: lesson.recurrence,
  startDate: lesson.startDate ? toDateString(lesson.startDate) : null,
  endDate: lesson.endDate ? toDateString(lesson.endDate) : null,
});

/** A cut with nothing of the lesson from the week (or in the period): a block's other card that does not reach it is left as it is. */
const nothingToCut = (error: unknown): boolean => {
  const body = error instanceof BadRequestException ? (error.getResponse() as { code?: unknown }) : null;
  return body?.code === 'SPLIT_NOTHING_FROM' || body?.code === 'SPLIT_NOTHING_IN_PERIOD';
};

/**
 * Veckor på brädet, blockkortet (E6-5): ett parallellt blocks kort delas från en vecka som helhet, och flytten från veckan skrivs på delarna med kortflyttens egen skrivning, så att blocket står kvar
 * som block i båda delarna. Ångra flyttar tillbaka och slår ihop. Båda är en transaktion: allt eller inget.
 */
@Injectable()
export class BlockCardSplitService {
  private readonly logger = new Logger(BlockCardSplitService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly splits: LessonSplitService,
    private readonly lessons: MasterLessonsService,
  ) {}

  async split(dto: SplitBlockCardDto, user: AuthenticatedUser): Promise<SplitBlockCardResult> {
    return this.inOne(user, (tx) => this.splitIn(tx, dto, user));
  }

  async merge(dto: MergeBlockCardDto, user: AuthenticatedUser): Promise<MergeBlockCardResult> {
    return this.inOne(user, (tx) => this.mergeIn(tx, dto, user));
  }

  /** A card's cuts and moves are many statements: held to the mass edit's time. */
  private async inOne<T>(user: AuthenticatedUser, work: (tx: PrismaClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.withRls(user, work, { timeoutMs: massEditTimeoutMs() });
    } catch (error) {
      if (isWriteConflict(error)) throw writeConflict();
      // The transaction was rolled back when its time ran out: said as the mass change says it, and not as the filter's unnamed 500 (g686 F6).
      if (outOfTime(error) === 'ran out') {
        const seconds = Math.round(massEditTimeoutMs() / 1000);
        throw new ConflictException({
          message: `Ändringen hann inte på ${seconds} sekunder, så ingenting skrevs. Försök igen, eller flytta kortet för alla veckor.`,
          code: BLOCK_SPLIT_TIMED_OUT,
          params: { seconds },
        });
      }
      throw error;
    }
  }

  private async splitIn(tx: PrismaClient, dto: SplitBlockCardDto, user: AuthenticatedUser): Promise<SplitBlockCardResult> {
    const schoolId = requireSchoolId(user);
    const mode = await enterGrundschemaWrite(tx, schoolId);
    // The year, the rows of the block (and of a block on its times), then the weekday's lunch lock: the order a card move takes them in.
    await lockYearsOfLessonsForGrundschemaEdit(tx, dto.lessonIds);
    await this.lessons.holdBlockCard(tx, dto.lessonIds);
    const card = await this.readCard(tx, dto.lessonIds);
    const all = card.lessons.length + card.followers.length;
    // A period cuts every lesson in three and its Ångra puts them together with two merges: it fits fewer lessons in the statement budget than a week alone does.
    const cap = dto.to ? BLOCK_SPLIT_PERIOD_CAP : BLOCK_SPLIT_CAP;
    if (all > cap) {
      throw new BadRequestException({
        message: `Kortet har ${all} lektioner med det andra blockets, och i en period flyttas högst ${cap}. Flytta kortet för alla veckor.`,
        code: BLOCK_SPLIT_TOO_BIG,
        params: { count: all, cap },
      });
    }
    // The published rows of every lesson of the card (and of the card beside it), in id order, before the first cut re-links its own (hold-lesson-rows.ts).
    await holdRowsOfLessons(tx, mode, [...card.lessons, ...card.followers].map((lesson) => lesson.id));

    const week = { from: dto.from, ...(dto.to ? { to: dto.to } : {}) };
    const cutOf = async (lesson: CardLesson) => ({ lesson, cut: await this.splits.splitIn(tx, lesson.id, week, user, true, true) });
    const own: Array<{ lesson: CardLesson; cut: SplitResult }> = [];
    for (const lesson of card.lessons) own.push(await cutOf(lesson));
    const followers: Array<{ lesson: CardLesson; cut: SplitResult }> = [];
    for (const lesson of card.followers) {
      // The lessons of one card run the same weeks, so the other card reaches the week with all of its lessons or with none. The refusal is said before anything is written.
      try {
        followers.push(await cutOf(lesson));
      } catch (error) {
        if (!nothingToCut(error)) throw error;
      }
    }

    // The lessons of one card run the same weeks, so the parts from the week do too. They do not when a lov is only some of the classes' (a årskurs's): one lesson then has nothing before the week to cut
    // off and stands whole, another is cut. The card move would call that a stale card ("reload"), which no reload cures; it is said as what it is, and nothing is written.
    const weeksOf = (parts: Array<{ cut: SplitResult }>) => new Set(parts.map(({ cut }) => `${cut.middle.recurrence}|${cut.middle.startDate}|${cut.middle.endDate}`));
    if (weeksOf(own).size > 1 || weeksOf(followers).size > 1) {
      throw new ConflictException({
        message: 'Kortets klasser har lov olika veckor vid den veckan (en årskurs har lov när en annan har lektion), så lektionerna hade delats olika. Välj en annan vecka, eller flytta kortet för alla veckor.',
        code: BLOCK_SPLIT_WEEKS_DIFFER,
      });
    }

    // The move, written on the parts from the week as the card move writes a card: judged, joined, propagated, logged and the block locked. The school's question in Direkt is asked once, of both cards.
    const reach = { total: 0 };
    const move = (parts: Array<{ cut: SplitResult }>) =>
      this.lessons.moveBlockCardIn(
        tx,
        {
          lessonIds: parts.map((part) => part.cut.middle.id),
          dayOfWeek: dto.dayOfWeek,
          startTime: dto.startTime,
          endTime: dto.endTime,
          follow: [],
          ...(dto.propagate === undefined ? {} : { propagate: dto.propagate }),
        },
        user,
        undefined,
        reach,
      );
    const moved: MoveBlockCardResult[] = [await move(own)];
    if (followers.length > 0) moved.push(await move(followers));
    await requireDirectReachAnswered(tx, { academicYearId: card.academicYearId, mode, reached: reach.total });

    const cut = [...own, ...followers];
    const lockedLessonIds = [...new Set(moved.flatMap((result) => result.lockedLessonIds))];
    this.splits.announce(tx, schoolId, [...new Set(cut.flatMap(({ lesson, cut: parts }) => [lesson.id, parts.middle.id, ...(parts.after ? [parts.after.id] : [])]))]);
    this.logger.log(`Block card split [block=${card.blockId}, lessons=${own.length}, followed=${followers.length}, from=${dto.from}, to=${dto.to ?? ''}]`);
    return {
      lessons: moved.flatMap((result) => result.lessons),
      propagatedLessons: moved.reduce((sum, result) => sum + result.propagatedLessons, 0),
      removedCalendarLessons: moved.reduce((sum, result) => sum + result.removedCalendarLessons, 0),
      removedWithDayWork: moved.reduce((sum, result) => sum + result.removedWithDayWork, 0),
      warnings: moved.flatMap((result) => result.warnings),
      lockedLessonIds,
      ...(lockedLessonIds.length > 0 ? { lockedByMove: true as const } : {}),
      undo: {
        blockId: card.blockId,
        dayOfWeek: card.origin.dayOfWeek,
        startTime: card.origin.startTime,
        endTime: card.origin.endTime,
        moved: { dayOfWeek: dto.dayOfWeek, startTime: dto.startTime, endTime: dto.endTime },
        cards: (followers.length > 0 ? [own, followers] : [own]).map((parts, index) => ({
          lessonIds: parts.map((part) => part.cut.middle.id),
          ...(moved[index]!.joined.length > 0 ? { leave: moved[index]!.joined } : {}),
        })),
        unlock: lockedLessonIds,
        halves: cut.map(({ lesson, cut: parts }) => ({
          keepId: lesson.id,
          partIds: [parts.middle.id, ...(parts.after ? [parts.after.id] : [])].filter((id) => id !== lesson.id),
          isGenerated: lesson.isGenerated,
          exemptFrom: exemptionsOf(lesson.exemptFrom),
        })),
        ...(dto.propagate === undefined ? {} : { propagate: dto.propagate }),
      },
    };
  }

  private async mergeIn(tx: PrismaClient, dto: MergeBlockCardDto, user: AuthenticatedUser): Promise<MergeBlockCardResult> {
    const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
    const parts = dto.cards.flatMap((card) => card.lessonIds);
    const moved = new Set(parts);
    // The lessons put together are the ones that are moved back: a half that names neither is no half of this card.
    if (dto.halves.some((half) => !moved.has(half.keepId) && !half.partIds.some((id) => moved.has(id)))) {
      throw new BadRequestException({ message: 'halves: varje lektion eller dess del ska stå bland korten som flyttas tillbaka.', code: REQUEST_NOT_VALID, params: { reason: 'HALVES_NOT_AMONG_CARDS' } });
    }
    await lockYearsOfLessonsForGrundschemaEdit(tx, parts);
    await this.lessons.holdBlockCard(tx, parts);
    const { academicYearId, unlock } = await this.assertAsSplit(tx, dto, parts);
    // The published rows of every lesson that is moved back or put together, in id order, before the first of them is written (hold-lesson-rows.ts).
    await holdRowsOfLessons(tx, mode, [...parts, ...dto.halves.flatMap((half) => [half.keepId, ...half.partIds])]);

    // Back where the cards stood, judged as a card move: all of them, or the card is stale and nothing is undone.
    const reach = { total: 0 };
    const back: MoveBlockCardResult[] = [];
    for (const card of dto.cards) {
      back.push(
        await this.lessons.moveBlockCardIn(
          tx,
          {
            lessonIds: card.lessonIds,
            dayOfWeek: dto.dayOfWeek,
            startTime: dto.startTime,
            endTime: dto.endTime,
            follow: [],
            ...(card.leave ? { leave: card.leave } : {}),
            ...(dto.propagate === undefined ? {} : { propagate: dto.propagate }),
          },
          user,
          undefined,
          reach,
        ),
      );
    }
    if (unlock.length > 0) await this.lessons.lockBlockIn(tx, { blockId: dto.blockId, isLocked: false, lessonIds: unlock }, user);

    // The owner and the exemptions the lessons had (the cut made them somebody's, and the move ended the exemptions of what it moved), said alike for each half, which a merge requires.
    const alike = new Map<string, { isGenerated: boolean; exemptFrom: string[]; ids: string[] }>();
    for (const half of dto.halves) {
      const key = `${half.isGenerated}|${[...half.exemptFrom].sort().join()}`;
      const entry = alike.get(key) ?? { isGenerated: half.isGenerated, exemptFrom: half.exemptFrom, ids: [] };
      entry.ids.push(half.keepId, ...half.partIds);
      alike.set(key, entry);
    }
    for (const { isGenerated, exemptFrom, ids } of alike.values()) {
      await tx.masterLesson.updateMany({ where: { id: { in: ids } }, data: { isGenerated, exemptFrom } });
    }
    for (const half of dto.halves) {
      for (const partId of half.partIds) await this.splits.mergeIn(tx, { firstId: half.keepId, secondId: partId }, user);
    }
    await requireDirectReachAnswered(tx, { academicYearId, mode, reached: reach.total });
    this.logger.log(`Block card split undone [block=${dto.blockId}, lessons=${dto.halves.length}]`);
    return {
      lessonIds: dto.halves.map((half) => half.keepId),
      propagatedLessons: back.reduce((sum, result) => sum + result.propagatedLessons, 0),
      removedCalendarLessons: back.reduce((sum, result) => sum + result.removedCalendarLessons, 0),
      warnings: oneAWarning(back.flatMap((result) => result.warnings)),
    };
  }

  /**
   * The Ångra's own look, under the rows' locks and before anything is written: every part and every lesson it is put back into is there, and the parts stand where the split put them. A move back
   * would otherwise take away without a word what a colleague did since (g686 F5), and a deleted half would end in a refusal with no code. A lesson the move locked that is gone since (another card's)
   * has no lock to take off.
   */
  private async assertAsSplit(tx: PrismaClient, dto: MergeBlockCardDto, parts: string[]): Promise<{ academicYearId: string; unlock: string[] }> {
    const halves = dto.halves.flatMap((half) => [half.keepId, ...half.partIds]);
    const found = await tx.masterLesson.findMany({
      where: { id: { in: [...new Set([...parts, ...halves, ...dto.unlock])] } },
      select: { id: true, academicYearId: true, dayOfWeek: true, startTime: true, endTime: true },
    });
    const standing = new Map(found.map((row) => [row.id, row]));
    const gone = [...parts, ...halves].some((id) => !standing.has(id));
    const movedSince = parts.some((id) => {
      const row = standing.get(id);
      return row !== undefined && (row.dayOfWeek !== dto.moved.dayOfWeek || clock(row.startTime) !== dto.moved.startTime || clock(row.endTime) !== dto.moved.endTime);
    });
    if (gone || movedSince) {
      throw new ConflictException({
        message: 'Kortets lektioner har ändrats sedan flytten (flyttade, borttagna eller redan ångrade), så Ångra går inte. Ingenting ändrades.',
        code: BLOCK_SPLIT_CHANGED,
      });
    }
    return { academicYearId: standing.get(parts[0]!)!.academicYearId, unlock: dto.unlock.filter((id) => standing.has(id)) };
  }

  /**
   * The card the ids name, held to being one and being whole, as a card move holds it, BEFORE anything is cut: after the cut a lesson that the page did not name would stand with other dates than
   * the parts, and the move would not see that it was left behind.
   */
  private async readCard(tx: PrismaClient, lessonIds: string[]): Promise<Card> {
    const lessons = (await tx.masterLesson.findMany({ where: { id: { in: lessonIds } }, select: SELECT, orderBy: { id: 'asc' } })) as CardLesson[];
    if (lessons.length !== lessonIds.length) throw blockCardStale();
    const leader = lessons[0]!;
    if (lessons.some((lesson) => lesson.academicYearId !== leader.academicYearId)) throw notABlockCard();
    const posts = await tx.teachingRequirement.findMany({
      where: { academicYearId: leader.academicYearId, OR: lessons.map((lesson) => ({ studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId })) },
      select: { studentGroupId: true, subjectId: true, blockId: true },
    });
    const blockOf = new Map(posts.map((post) => [`${post.studentGroupId}:${post.subjectId}`, post.blockId]));
    const keys = lessons.map((lesson) => `${lesson.studentGroupId}:${lesson.subjectId}`);
    const blockId = blockOf.get(keys[0]!) ?? null;
    if (blockId === null || new Set(keys).size !== keys.length || keys.some((key) => blockOf.get(key) !== blockId)) throw notABlockCard();
    const origin = slotOf(leader);
    const block = await readLessonBlock(tx, leader);
    const named = new Set(lessonIds);
    if (lessons.some((lesson) => lesson.isParked || !sameSlot(slotOf(lesson), origin)) || (block?.siblings ?? []).some((sibling) => sameSlot(sibling, origin) && !named.has(sibling.id))) {
      throw blockCardStale();
    }

    // The block on this one's times, or whose times it takes: its card at the same day and clock, whole, goes with it (as a card move takes it).
    const linked = await tx.teachingBlock.findUnique({ where: { id: blockId }, select: { sameTimesAsBlockId: true, sameTimes: { select: { id: true } } } });
    const linkedId = linked?.sameTimesAsBlockId ?? linked?.sameTimes[0]?.id ?? null;
    const linkedPosts = linkedId ? await tx.teachingRequirement.findMany({ where: { blockId: linkedId }, select: { studentGroupId: true, subjectId: true } }) : [];
    const there =
      linkedPosts.length === 0
        ? []
        : ((await tx.masterLesson.findMany({
            where: {
              academicYearId: leader.academicYearId,
              isParked: false,
              dayOfWeek: leader.dayOfWeek,
              startTime: leader.startTime,
              endTime: leader.endTime,
              OR: linkedPosts.map((post) => ({ studentGroupId: post.studentGroupId, subjectId: post.subjectId })),
            },
            select: SELECT,
            orderBy: { id: 'asc' },
          })) as CardLesson[]);
    const whole =
      there.length === linkedPosts.length &&
      new Set(there.map((lesson) => `${lesson.studentGroupId}:${lesson.subjectId}`)).size === linkedPosts.length &&
      there.every((lesson) => sameSlot(slotOf(lesson), slotOf(there[0]!)));
    return { blockId, academicYearId: leader.academicYearId, origin, lessons, followers: whole ? there : [] };
  }
}
