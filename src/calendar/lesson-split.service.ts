import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { lockYearForGrundschemaEdit } from '../optimization/regeneration-lock';
import { enterGrundschemaWrite, publishInProgress } from '../publication/publish-mode';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { RealtimeService } from '../realtime/realtime.service';
import { readLessonBlock } from './block-lessons';
import { keepExemptions } from './lesson-exemption';
import { lunchRefusalOfLandings } from './lesson-judge';
import { lessonRefusedConflict } from './lesson-refusal';
import { readsOfTransaction } from './lunch-break-reads';
import {
  mergeWindows,
  splitWindow,
  type LessonWindow,
  type MergeRefusal,
  type SplitRefusal,
  type YearDays,
} from './lesson-weeks';
import { LESSON_SELECT, lessonIsPlaced, MasterLessonsService, type LessonWriteOptions, toResult, type MasterLessonResult, type UpdateMasterLessonResult } from './master-lessons.service';
import { addDays, dayOf, parseDay } from './school-weeks';
import { breakCoversGroup, breakDaysOf, toDateString } from './publish-days';
import type { MergeMasterLessonsDto, SplitMasterLessonDto } from './dto/split-master-lesson.dto';
import type { UpdateMasterLessonDto } from './dto/update-master-lesson.dto';
import { LESSON_NOT_FOUND } from '../common/problems';
import { MERGE_NOT_THE_SAME, SPLIT_BLOCK, SPLIT_PARKED } from '../common/problems';
import { PART_DAY } from './moved-from';

export { MERGE_NOT_THE_SAME, SPLIT_BLOCK, SPLIT_PARKED };

/**
 * DELA EN LEKTION FRÅN EN VECKA, OCH SLÅ IHOP IGEN (E6-2, Veckor på brädet).
 *
 * Att ändra en lektion "från vecka N" är att dela dess fönster (`recurrence`, `startDate`, `endDate`) i två, eller med en period i tre, och låta var och en bära sin
 * ändring. Vad fönstren blir och när två får slås ihop igen är den rena modulen lesson-weeks.ts (E6-1); det här är skrivningen: lektionerna, deras publicerade rader och
 * det som hänger på dem. En delning ändrar ingenting som en familj ser (varje datum hålls av en lektion som förut), så den ställer ingen fråga till skolan och skickar
 * inga besked; ändringen som sedan görs på den del som gäller gör det, med sin dom, sin fråga och sitt besked, och ser en vanlig ändring av en lektion som har sina rader.
 * Den görs i samma transaktion som delningen (`change` i begäran, `changePart` här): det är inte ett eget `PATCH` på `middle.id`, och faller domen faller delningen med den.
 *
 *   - `A` med fönstret `{r, s, e}` delas vid måndagen `D` i `A'` (före `D`, behåller `A`:s id), `B` (från `D`, ny lektion) och, med en period, `C` (efter perioden, ny).
 *   - Inget före `D` (lektionen börjar vid eller efter, eller kör inget före): inget delas av framför, `A` är själv `middle` och `A`:s första dag skrivs aldrig om till `D`.
 *   - Raderna följer sitt EGET datum: från `D` till periodens slut går de till `B`, efter den till `C` (eller till `B` när ingen sista halva finns), före `D` stannar de på `A'`.
 *     Alla, också de som hänt: närvaro och lektionslogg hänger på raden, och rad-id:n ändras inte. Rader på andra dagar än lektionens (en rad som flyttats en dag,
 *     en rad från ett äldre fönster) följer datumet och inte fönstret, så ingen rad lämnas utan lektion.
 *   - Kopian bär allt: ämne, klass, lärare, sal, tid, lås, undantag (`exemptFrom`: tiden är densamma, så undantaget gäller båda halvorna), parkering och deltagarna.
 *
 * I Direkt flyttar delningen raderna själv. I Utkast skriver den bara lektionerna (inga rader rörs: de följer den publicering som bär utkastet), och varje ny halva bär ett BAND till
 * lektionen den delades från (`splitOfId`, E6-2b). Utan bandet såg publiceringen en delning som en lektion som kortats och en ny lektion; med det flyttar den A:s rader för B:s veckor
 * till B (split-band.ts, carryDraft), med rad-id:n och allt som hänger på dem. Bandet sätts i båda lägena: det är också vad en återställning känner igen halvorna på.
 */

/**
 * The code of each no to a cut, written out so that the web and its contract test can hold them by name: a code made with a template string (`SPLIT_${reason}`) is found by no reader
 * of the source, and these had no sentence in the web until g735 (src/common/built-codes.spec.ts refuses a code built that way). The web says NOTHING_FROM and NOTHING_IN_PERIOD.
 * The other four have no sentence, because no page can send what they answer: the pages send the Monday of a week the year has (components/schedule/board-week.tsx and the lesson
 * dialog, lib/placement-weeks.ts weeksOfYear) with a later Monday or none as `to`, and only a hand-made request writes another day.
 */
const SPLIT_CODES: Record<SplitRefusal, string> = {
  FROM_NOT_A_MONDAY: 'SPLIT_FROM_NOT_A_MONDAY',
  FROM_OUTSIDE_YEAR: 'SPLIT_FROM_OUTSIDE_YEAR',
  TO_BEFORE_FROM: 'SPLIT_TO_BEFORE_FROM',
  NOTHING_FROM: 'SPLIT_NOTHING_FROM',
  NOTHING_IN_PERIOD: 'SPLIT_NOTHING_IN_PERIOD',
  INVALID_DATE: 'SPLIT_INVALID_DATE',
};

/** De sex nekandena av delningen, som en mening vardera: det en person kan göra åt det. */
const SPLIT_REFUSALS: Record<SplitRefusal, string> = {
  FROM_NOT_A_MONDAY: 'Delningen görs från en måndag. Välj måndagen i den vecka du vill dela från.',
  FROM_OUTSIDE_YEAR: 'Veckan ligger utanför läsåret.',
  TO_BEFORE_FROM: 'Perioden slutar före den börjar.',
  NOTHING_FROM: 'Lektionen hålls inte från den veckan: den kan redan vara delad där, eller så slutar den före, eller så återstår bara veckor av en annan paritet. Det finns inget att ändra från den veckan.',
  NOTHING_IN_PERIOD: 'Lektionen hålls inte under perioden: den infaller i ett lov eller på veckor av en annan paritet. Välj en period där den hålls.',
  INVALID_DATE: 'Datumet finns inte.',
};

/** The code of each no to a merge, written out so that the web and its contract test can hold them by name. */
const MERGE_CODES: Record<MergeRefusal, string> = { RECURRENCE: 'MERGE_RECURRENCE', OVERLAP: 'MERGE_OVERLAP', GAP: 'MERGE_GAP' };

const MERGE_REFUSALS: Record<MergeRefusal, string> = {
  RECURRENCE: 'De två lektionerna har olika paritet (udda och jämna veckor): det är två lektioner och inte två halvor.',
  OVERLAP: 'De två lektionerna hålls samma vecka, så de är inte två halvor av en lektion: en sammanslagning vore en lektion som hålls en gång mindre. Ändra veckorna så att de inte överlappar, om det är halvor du vill slå ihop.',
  GAP: 'Det finns veckor mellan de två lektionerna som lektionen skulle ha hållits i: en sammanslagning lägger till dem. Ändra veckorna först, om det är det du vill.',
};

export interface SplitResult {
  /** Det som låg före `from` (behåller lektionens id); null när lektionen inte hölls före, och då är det `middle` som är lektionen. */
  before: MasterLessonResult | null;
  /** Det som gäller från `from` (och till periodens slut): den del som får ändringen. En ny lektion, eller lektionen själv när inget låg före. */
  middle: MasterLessonResult;
  /** Det som ligger efter perioden, som förut; null utan period eller när lektionen inte hålls efter den. */
  after: MasterLessonResult | null;
  /** Hur många publicerade rader som flyttades till `middle` (från `from`) och till `after`. */
  movedRows: { middle: number; after: number };
  /** Ändringen som lades på `middle` i samma transaktion (E6-3): det en PATCH av den hade svarat, och `middle` är lektionen som den blev. Utelämnad utan `change`. */
  changed?: UpdateMasterLessonResult;
}

export interface MergeResult {
  /** Den lektion som blev kvar (den som började först), med det sammanslagna fönstret. */
  lesson: MasterLessonResult;
  /** Id:t på lektionen som gick upp i den, och hur många publicerade rader som flyttades över. */
  mergedId: string;
  movedRows: number;
}

export interface MergeCandidate {
  id: string;
  recurrence: LessonWindow['recurrence'];
  startDate: string | null;
  endDate: string | null;
  /** Fönstret efter en sammanslagning med den här. */
  merged: LessonWindow;
}

/** En lektion så som delningen och sammanslagningen läser den: det som skiljer två halvor är bara veckorna. */
interface LessonRow {
  id: string;
  schoolId: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  isLocked: boolean;
  isParked: boolean;
  isGenerated: boolean;
  fromPlacement: boolean;
  exemptFrom: string[];
  /** The lesson this one was cut from (E6-2b), if it was cut from one. */
  splitOfId: string | null;
  recurrence: LessonWindow['recurrence'];
  startDate: Date | null;
  endDate: Date | null;
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
  academicYear: { startDate: Date; endDate: Date };
  studentGroup: { gradeLevel: number | null };
}

const SELECT = {
  ...LESSON_SELECT,
  schoolId: true,
  isGenerated: true,
  fromPlacement: true,
  splitOfId: true,
  academicYear: { select: { startDate: true, endDate: true } },
  studentGroup: { select: { gradeLevel: true } },
} as const;

const dayOrNull = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);
const asDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const windowOf = (lesson: Pick<LessonRow, 'recurrence' | 'startDate' | 'endDate'>): LessonWindow => ({
  recurrence: lesson.recurrence,
  startDate: dayOrNull(lesson.startDate),
  endDate: dayOrNull(lesson.endDate),
});
const sameSet = (a: readonly string[], b: readonly string[]): boolean => new Set(a).size === new Set(b).size && a.every((id) => b.includes(id));

/**
 * A cut and a publication of the same läsår do not run side by side (g566). A publication in Direkt reads the lessons' weeks, lays the rows out, and inserts them: a row
 * hangs on its lesson by a key that is checked FOR KEY SHARE, which a cut's row lock (FOR NO KEY UPDATE) does not conflict with, and a lesson's id does not change in a cut
 * or a merge. A publication that had read the lesson before the cut therefore inserted rows after it: under the first half beyond its new end (two lessons for the class on
 * every date from the cut), or, in a merge, under the half that goes (its rows let go by SET NULL: rows without a lesson, and the same dates laid out again). 20 of 20
 * trials with a publication of the year, 28 duplicated dates for one lesson. A cut that waited for the publication's rows was no better: it timed out after 15 s.
 *
 * The advisory lock a publication of the year holds for its whole transaction (claimYearPublication, publish-mode.ts: pg_try_advisory_xact_lock on this key) is taken
 * here SHARED: two cuts of one year go on beside each other (their row locks keep them apart), and a cut and a publication refuse each other at once, 409
 * PUBLISH_IN_PROGRESS, with nothing written. Tried and never waited for, so it can be no part of a deadlock, whatever order a road takes it and the others in.
 */
export async function claimYearBesidePublication(tx: PrismaClient, schoolId: string, academicYearId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ got: boolean | null }>>(
    Prisma.sql`SELECT pg_try_advisory_xact_lock_shared(hashtextextended('publication-year:' || ${schoolId}::uuid::text || ':' || ${academicYearId}::uuid::text, 0)) AS "got"`,
  );
  if (rows?.[0]?.got === null) throw new Error('claimYearBesidePublication: a school and a läsår are needed to name the lock.');
  if (rows?.[0]?.got === false) throw publishInProgress();
}

/**
 * A cut or a merge made by a job that has asked what the hand edit asks: the handover, which cuts a lesson so that its teacher can change from a date, and puts it back.
 * No class's break is asked, and a lesson from a förläggning is cut like any other.
 */
export interface CutOptions {
  judged?: boolean;
}

@Injectable()
export class LessonSplitService {
  private readonly logger = new Logger(LessonSplitService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly lessons: MasterLessonsService,
  ) {}

  // ---------------------------------------------------------------------
  // Split
  // ---------------------------------------------------------------------

  async split(id: string, dto: SplitMasterLessonDto, user: AuthenticatedUser): Promise<SplitResult> {
    // The weeks are what the cut sets: a change that names them would say two things about the same lesson.
    if (dto.change && [dto.change.recurrence, dto.change.startDate, dto.change.endDate].some((value) => value !== undefined)) {
      throw new BadRequestException({ message: 'En ändring från en vecka kan inte ändra lektionens veckor: de sätts av delningen.', code: 'SPLIT_CHANGE_WINDOW' });
    }
    return this.prisma.withRls(user, (tx) => this.splitIn(tx, id, dto, user));
  }

  /**
   * The cut, in the caller's transaction (a mass change from a week cuts each of its lessons in one: MassEditService). `quiet`: the caller says the cut itself, when it knows the cut stands. `asCard`:
   * the caller cuts every lesson of the block's card (E6-5, BlockCardSplitService), so a lesson of a block is cut like any other.
   */
  async splitIn(tx: PrismaClient, id: string, dto: SplitMasterLessonDto, user: AuthenticatedUser, quiet = false, asCard = false, options?: CutOptions): Promise<SplitResult> {
    const schoolId = requireSchoolId(user);
    const mode = await enterGrundschemaWrite(tx, schoolId);
    const first = await this.read(tx, id);
    if (!first) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
    await claimYearBesidePublication(tx, schoolId, first.academicYearId);
    // The year's share of the regeneration lock, then the lesson's row, then its rows: the order every writer of the grundschema takes them in (update, remove).
    await lockYearForGrundschemaEdit(tx, first.academicYearId);
    const held = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "MasterLessons" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
    if (held.length === 0) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
    // Read again under the lock: the window is what the decision is made from, and somebody may have written it while this waited.
    const lesson = (await this.read(tx, id))!;

    if (lesson.fromPlacement && options?.judged !== true) throw lessonIsPlaced();
    // A lesson on the tray occupies nothing and has no weeks on the board. Cut in two, its halves are no brick of the post (a brick is a lesson that runs all the post's
    // weeks, lockCoversDemand): the tray shows a brick for a lesson that is already made, and the two parked halves are found nowhere (g566).
    if (lesson.isParked) {
      throw new ConflictException({
        message: 'Lektionen står på brickorna och har inga veckor på brädet att dela. Lägg tillbaka den på brädet först, och dela den sedan.',
        code: SPLIT_PARKED,
      });
    }
    const block = asCard ? null : await readLessonBlock(tx, lesson);
    if (block && block.otherPosts > 0) {
      throw new ConflictException({
        message: `Lektionen är med i blocket ${block.name}: ett block delas som helhet, och en halva ensam skulle stå utanför sitt block. Ändra hela blocket, eller dela inte.`,
        code: SPLIT_BLOCK,
        params: { block: block.name },
      });
    }

    const year = await this.yearOf(tx, lesson);
    const result = splitWindow(windowOf(lesson), year, dto.from, dto.to ?? null, lesson.dayOfWeek);
    if (!result.ok) {
      throw new BadRequestException({ message: SPLIT_REFUSALS[result.reason], code: SPLIT_CODES[result.reason] });
    }

    // THE CLASS'S BREAK, asked of the cut (E7a, lunchdomaren och datum): see askTheBreak.
    if (options?.judged !== true) await this.askTheBreak(
      tx,
      user,
      lesson,
      [
        ...(result.before !== null ? [{ id: lesson.id, window: result.before }] : []),
        { id: result.before !== null ? null : lesson.id, window: result.middle },
        ...(result.after !== null ? [{ id: null, window: result.after }] : []),
      ],
      [lesson.id],
      [lesson.id],
      false,
    );
    await keepExemptions(tx);
    const logs: Array<{ id: string; before: MasterLessonResult | null; after: MasterLessonResult }> = [];
    const before = toResult(lesson);

    // The middle: a copy of the lesson from `from` when something stood before it, and the lesson itself when nothing did.
    let middleId = lesson.id;
    let beforeResult: MasterLessonResult | null = null;
    if (result.before !== null) {
      const created = await this.copy(tx, lesson, result.middle);
      middleId = created.id;
      logs.push({ id: created.id, before: null, after: toResult(created) });
      const shortened = await tx.masterLesson.update({
        where: { id: lesson.id },
        data: { endDate: asDate(result.before.endDate!), isGenerated: false },
        select: LESSON_SELECT,
      });
      beforeResult = toResult(shortened);
      logs.push({ id: lesson.id, before, after: beforeResult });
    } else if (result.middle.endDate !== dayOrNull(lesson.endDate) || result.middle.startDate !== dayOrNull(lesson.startDate)) {
      // Nothing before: the lesson is the middle, and only its end can change (a period that cuts it short).
      await tx.masterLesson.update({
        where: { id: lesson.id },
        data: { startDate: result.middle.startDate ? asDate(result.middle.startDate) : null, endDate: result.middle.endDate ? asDate(result.middle.endDate) : null, isGenerated: false },
      });
    }
    let afterId: string | null = null;
    if (result.after !== null) {
      const created = await this.copy(tx, lesson, result.after);
      afterId = created.id;
      logs.push({ id: created.id, before: null, after: toResult(created) });
    }

    // The rows follow their own date (see the header). The period's end is the day before the last half begins.
    const periodEnd = result.after ? dayOf(addDays(parseDay(result.after.startDate!), -1)) : null;
    const movedRows = { middle: 0, after: 0 };
    // In Utkast no row is moved: the rows are what is published, and the publication that carries the draft moves them by the band (split-band.ts).
    if (mode === 'DIRECT' && result.before !== null) {
      movedRows.middle = await this.relink(tx, lesson.id, middleId, { from: dto.from, to: periodEnd });
    }
    if (mode === 'DIRECT' && afterId !== null && periodEnd !== null) {
      movedRows.after = await this.relink(tx, lesson.id, afterId, { from: dayOf(addDays(parseDay(periodEnd), 1)), to: null });
      // When nothing stood before, the middle is the lesson itself and keeps what is left; when something did, the rows of the period went to the copy above.
    }

    const middleRecord = await tx.masterLesson.findUniqueOrThrow({ where: { id: middleId }, select: LESSON_SELECT });
    const afterRecord = afterId ? await tx.masterLesson.findUniqueOrThrow({ where: { id: afterId }, select: LESSON_SELECT }) : null;
    const middleResult = toResult(middleRecord);
    // Nothing before and nothing changed (a cut at a week the lesson already begins in, or lies in): nothing was written, and nothing is said to have been.
    if (result.before === null && (JSON.stringify(before) !== JSON.stringify(middleResult) || afterId !== null)) logs.push({ id: lesson.id, before, after: middleResult });
    for (const entry of logs) {
      await tx.scheduleChangeLog.create({
        data: {
          schoolId: lesson.schoolId,
          academicYearId: lesson.academicYearId,
          masterLessonId: entry.id,
          actorId: user.userId ?? null,
          action: entry.before === null ? 'CREATE' : 'UPDATE',
          before: (entry.before ?? undefined) as Prisma.InputJsonValue | undefined,
          after: entry.after as unknown as Prisma.InputJsonValue,
        },
      });
    }

    this.logger.log(`Master lesson split [lesson=${id}, from=${dto.from}, to=${dto.to ?? ''}, middle=${middleId}, after=${afterId ?? ''}, rows=${movedRows.middle}/${movedRows.after}]`);
    if (!quiet) this.announce(tx, lesson.schoolId, [lesson.id, middleId, ...(afterId ? [afterId] : [])]);
    // THE CHANGE (E6-3), written on the part that applies from `from`, as a PATCH of it in this transaction: judged, asked the school's question in Direkt, propagated and logged by the hand edit's own
    // write, after the rows have followed their dates. A refusal throws, and the whole cut is rolled back with it.
    // A change from a week is a hand change that the next Generera must leave (g684 F3): the part is locked, and somebody's. The lock the change put on is said as a move's is.
    const changed = dto.change ? await this.changePart(tx, middleId, dto.change, lesson.isLocked, user) : undefined;
    return {
      before: result.before !== null ? beforeResult : null,
      middle: changed ?? middleResult,
      after: afterRecord ? toResult(afterRecord) : null,
      movedRows,
      ...(changed ? { changed } : {}),
    };
  }

  /**
   * The change written on the part from the week, as a PATCH of it that locks it (E6-3, g684 F3): judged as a lock too (the class's break). The part is no longer
   * Generera's, also when nothing stood before the week and the part is the lesson itself. `lockedByMove` when the lesson was not locked before. `told` collects the
   * lessons a mass change tells the classes of once (E6-4).
   */
  async changePart(tx: PrismaClient, id: string, change: UpdateMasterLessonDto, wasLocked: boolean, user: AuthenticatedUser, told?: MasterLessonResult[], options?: LessonWriteOptions): Promise<UpdateMasterLessonResult> {
    const written = await this.lessons.updateIn(tx, id, { ...change, isLocked: true }, user, told, options);
    await tx.masterLesson.update({ where: { id }, data: { isGenerated: false }, select: { id: true } });
    return wasLocked ? written : { ...written, lockedByMove: true as const };
  }

  // ---------------------------------------------------------------------
  // Merge
  // ---------------------------------------------------------------------

  async merge(dto: MergeMasterLessonsDto, user: AuthenticatedUser): Promise<MergeResult> {
    return this.prisma.withRls(user, (tx) => this.mergeIn(tx, dto, user));
  }

  /** The merge, in the caller's transaction (the Ångra of a mass change from a week puts each pair back together: MassEditService). */
  async mergeIn(tx: PrismaClient, dto: MergeMasterLessonsDto, user: AuthenticatedUser, options?: CutOptions): Promise<MergeResult> {
    const schoolId = requireSchoolId(user);
    const mode = await enterGrundschemaWrite(tx, schoolId);
    if (dto.firstId === dto.secondId) {
      throw new BadRequestException({ message: 'En lektion slås inte ihop med sig själv.', code: 'MERGE_SAME_LESSON' });
    }
    const probe = await this.read(tx, dto.firstId);
    if (!probe) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
    await claimYearBesidePublication(tx, schoolId, probe.academicYearId);
    await lockYearForGrundschemaEdit(tx, probe.academicYearId);
    // Both rows in id order, as every writer that takes two lessons does.
    const ids = [dto.firstId, dto.secondId].sort();
    const held = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "MasterLessons" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
    if (held.length !== 2) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
    const a = (await this.read(tx, dto.firstId))!;
    const b = (await this.read(tx, dto.secondId))!;

    if (a.academicYearId !== b.academicYearId) {
      throw new BadRequestException({ message: 'De två lektionerna ligger i olika läsår.', code: MERGE_NOT_THE_SAME, params: { field: 'YEAR', second: 'NONE', more: 0, fields: '' } });
    }
    if ((a.fromPlacement || b.fromPlacement) && options?.judged !== true) throw lessonIsPlaced();
    const different = differences(a, b);
    if (different.length > 0) {
      const words = different.map((difference) => DIFFERENCE_WORDS[difference]).join(', ');
      throw new ConflictException({
        message: `De två lektionerna är inte halvor av samma lektion: de skiljer sig i ${words}. Bara veckorna får skilja.`,
        code: MERGE_NOT_THE_SAME,
        // Flat params: the problem filter forwards a code and flat params and drops every other field, so a `fields` list on the body never reached the client. The web
        // says the first two differences in the reader's language and counts the rest (`field`, `second`, `more`); `fields` stays for a client that reads the words.
        params: { field: different[0]!, second: different[1] ?? 'NONE', more: Math.max(different.length - 2, 0), fields: words },
      });
    }

    const year = await this.yearOf(tx, a);
    const merged = mergeWindows(windowOf(a), windowOf(b), year, a.dayOfWeek);
    if (!merged.ok) throw new ConflictException({ message: MERGE_REFUSALS[merged.reason], code: MERGE_CODES[merged.reason] });

    // The one that begins first stays (a split leaves the first half its id, so a cut and a merge give back the lesson one began with); the other goes up in it.
    const [keep, drop] = (windowOf(a).startDate ?? '') <= (windowOf(b).startDate ?? '') ? [a, b] : [b, a];
    // THE CLASS'S BREAK, asked of the merge (E7a, lunchdomaren och datum): see askTheBreak.
    if (options?.judged !== true) await this.askTheBreak(tx, user, keep, [{ id: keep.id, window: merged.window }], [keep.id, drop.id], ids, true);
    await keepExemptions(tx);
    // In Utkast the rows stay where they are: the publication that carries the draft takes the dropped lesson's rows (recorded by the database when it is deleted) into the one that stays,
    // which now has its weeks (pending-rows.ts, adoption).
    const movedRows = mode === 'DIRECT' ? await this.relink(tx, drop.id, keep.id, { from: null, to: null }) : 0;
    // The band follows the lesson that stays: halves cut from the one that goes are halves of the one that stays now, and the one that stays is no half of the one that goes.
    await tx.masterLesson.updateMany({ where: { splitOfId: drop.id, id: { not: keep.id } }, data: { splitOfId: keep.id } });
    const updated = await tx.masterLesson.update({
      where: { id: keep.id },
      data: {
        startDate: merged.window.startDate ? asDate(merged.window.startDate) : null,
        endDate: merged.window.endDate ? asDate(merged.window.endDate) : null,
        ...(keep.splitOfId === drop.id ? { splitOfId: null } : {}),
      },
      select: LESSON_SELECT,
    });
    await tx.masterLesson.delete({ where: { id: drop.id } });
    const after = toResult(updated);
    await tx.scheduleChangeLog.create({
      data: { schoolId: keep.schoolId, academicYearId: keep.academicYearId, masterLessonId: keep.id, actorId: user.userId ?? null, action: 'UPDATE', before: toResult(keep) as unknown as Prisma.InputJsonValue, after: after as unknown as Prisma.InputJsonValue },
    });
    await tx.scheduleChangeLog.create({
      data: { schoolId: drop.schoolId, academicYearId: drop.academicYearId, masterLessonId: drop.id, actorId: user.userId ?? null, action: 'DELETE', before: toResult(drop) as unknown as Prisma.InputJsonValue },
    });

    this.logger.log(`Master lessons merged [keep=${keep.id}, dropped=${drop.id}, rows=${movedRows}]`);
    this.announce(tx, keep.schoolId, [keep.id, drop.id]);
    return { lesson: after, mergedId: drop.id, movedRows };
  }

  /**
   * The lessons this one can be put together with: the same in everything but the weeks, and the weeks follow on from its own. A reading and nothing written: the board
   * offers a merge when a change has made two lessons alike.
   */
  async mergeCandidates(id: string, user: AuthenticatedUser): Promise<MergeCandidate[]> {
    return this.prisma.withRls(user, async (tx) => {
      const lesson = await this.read(tx, id);
      if (!lesson) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
      if (lesson.fromPlacement) return [];
      const siblings = await tx.masterLesson.findMany({
        where: {
          academicYearId: lesson.academicYearId,
          id: { not: id },
          subjectId: lesson.subjectId,
          studentGroupId: lesson.studentGroupId,
          dayOfWeek: lesson.dayOfWeek,
          startTime: lesson.startTime,
          endTime: lesson.endTime,
          fromPlacement: false,
        },
        select: SELECT,
        orderBy: { id: 'asc' },
      });
      const year = await this.yearOf(tx, lesson);
      const candidates: MergeCandidate[] = [];
      for (const other of siblings as LessonRow[]) {
        if (differences(lesson, other).length > 0) continue;
        const merged = mergeWindows(windowOf(lesson), windowOf(other), year, lesson.dayOfWeek);
        if (!merged.ok) continue;
        candidates.push({ id: other.id, ...windowOf(other), merged: merged.window });
      }
      return candidates;
    });
  }

  // ---------------------------------------------------------------------
  // Many lessons at once
  // ---------------------------------------------------------------------

  /**
   * THE CUT OF MANY LESSONS AT ONE WEEK, in statements that do not grow with their number (V2b2, M2): what splitIn(id, { from }) does for each with `quiet`, `asCard` and
   * `judged`, written set by set, so that a block's card of dozens of lessons holds the läsår for seconds and not half a minute. For a job that has asked what the hand
   * edit asks and cuts a card whole: no break and no block is asked, a lesson from a förläggning is cut like any other, and nothing is announced (the caller does).
   * Answers, by lesson id, the lesson that holds from the week: a new one, or the lesson itself when nothing stood before.
   */
  async splitManyIn(tx: PrismaClient, ids: readonly string[], from: string, user: AuthenticatedUser): Promise<Map<string, string>> {
    const schoolId = requireSchoolId(user);
    const mode = await enterGrundschemaWrite(tx, schoolId);
    const lessons = await this.holdMany(tx, schoolId, ids);
    if (lessons.some((lesson) => lesson.isParked)) {
      throw new ConflictException({
        message: 'Lektionen står på brickorna och har inga veckor på brädet att dela. Lägg tillbaka den på brädet först, och dela den sedan.',
        code: SPLIT_PARKED,
      });
    }
    const yearOf = await this.yearsOf(tx, lessons);
    const plans = lessons.map((lesson) => {
      const result = splitWindow(windowOf(lesson), yearOf(lesson), from, null, lesson.dayOfWeek);
      if (!result.ok) throw new BadRequestException({ message: SPLIT_REFUSALS[result.reason], code: SPLIT_CODES[result.reason] });
      const copied = result.before === null ? null : randomUUID();
      // Nothing before the week: the lesson is the middle, and nothing of it is written unless its window says otherwise.
      const moved = result.before === null && (result.middle.startDate !== dayOrNull(lesson.startDate) || result.middle.endDate !== dayOrNull(lesson.endDate));
      return { lesson, result, copied, moved };
    });
    await keepExemptions(tx);

    const copies = plans.filter((plan) => plan.copied !== null);
    if (copies.length > 0) {
      await tx.masterLesson.createMany({ data: copies.map((plan) => ({ id: plan.copied!, ...this.copyData(plan.lesson, plan.result.middle) })) });
      const extraGroups = copies.flatMap((plan) => plan.lesson.extraGroups.map((entry) => ({ schoolId, masterLessonId: plan.copied!, studentGroupId: entry.studentGroupId })));
      if (extraGroups.length > 0) await tx.masterLessonGroup.createMany({ data: extraGroups });
      const participants = copies.flatMap((plan) => plan.lesson.participants.map((entry) => ({ schoolId, masterLessonId: plan.copied!, studentId: entry.studentId })));
      if (participants.length > 0) await tx.masterLessonStudent.createMany({ data: participants });
    }
    // The originals end where the copies begin. One statement for each end, which there are a few of at most: one for each weekday and week the lessons run.
    for (const [end, chosen] of groupBy(copies, (plan) => plan.result.before!.endDate!)) {
      await tx.masterLesson.updateMany({ where: { id: { in: chosen.map((plan) => plan.lesson.id) } }, data: { endDate: asDate(end), isGenerated: false } });
    }
    for (const chosen of groupBy(plans.filter((plan) => plan.moved), (plan) => `${plan.result.middle.startDate}|${plan.result.middle.endDate}`).values()) {
      const { startDate, endDate } = chosen[0]!.result.middle;
      await tx.masterLesson.updateMany({
        where: { id: { in: chosen.map((plan) => plan.lesson.id) } },
        data: { startDate: startDate ? asDate(startDate) : null, endDate: endDate ? asDate(endDate) : null, isGenerated: false },
      });
    }
    if (mode === 'DIRECT') await this.relinkMany(tx, copies.map((plan) => ({ from: plan.lesson.id, to: plan.copied! })), from);

    const written = plans.flatMap((plan) => (plan.copied !== null ? [plan.copied, plan.lesson.id] : plan.moved ? [plan.lesson.id] : []));
    if (written.length > 0) {
      const now = new Map((await tx.masterLesson.findMany({ where: { id: { in: written } }, select: LESSON_SELECT })).map((row) => [row.id, toResult(row)]));
      await this.logMany(
        tx,
        user,
        plans.flatMap((plan) => {
          const change = { lesson: plan.lesson, before: toResult(plan.lesson), after: now.get(plan.lesson.id)! };
          if (plan.copied !== null) return [{ lesson: { ...plan.lesson, id: plan.copied }, before: null, after: now.get(plan.copied)! }, change];
          return plan.moved ? [change] : [];
        }),
      );
    }
    this.logger.log(`Master lessons split [count=${plans.length}, from=${from}, copies=${copies.length}]`);
    return new Map(plans.map((plan) => [plan.lesson.id, plan.copied ?? plan.lesson.id]));
  }

  /**
   * PAIRS OF HALVES PUT BACK TOGETHER, in statements that do not grow with their number (V2b2, M2): what mergeIn does for each pair with `judged`. A pair that mergeIn
   * would refuse (a half gone, halves that differ, weeks that do not follow on) is left as it is and answered; the rest are merged. No lesson may be in two pairs.
   */
  async mergeManyIn(tx: PrismaClient, pairs: ReadonlyArray<{ firstId: string; secondId: string }>, user: AuthenticatedUser): Promise<{ refused: ReadonlySet<string> }> {
    const schoolId = requireSchoolId(user);
    const mode = await enterGrundschemaWrite(tx, schoolId);
    const lessons = new Map((await this.holdMany(tx, schoolId, pairs.flatMap((pair) => [pair.firstId, pair.secondId]), true)).map((lesson) => [lesson.id, lesson]));
    const yearOf = await this.yearsOf(tx, [...lessons.values()]);
    const refused = new Set<string>();
    const plans: { keep: LessonRow; drop: LessonRow; window: LessonWindow }[] = [];
    for (const pair of pairs) {
      const a = lessons.get(pair.firstId);
      const b = lessons.get(pair.secondId);
      const merged = a && b && a.academicYearId === b.academicYearId && differences(a, b).length === 0 ? mergeWindows(windowOf(a), windowOf(b), yearOf(a), a.dayOfWeek) : null;
      if (!merged?.ok) {
        refused.add(pair.secondId);
        continue;
      }
      const [keep, drop] = (windowOf(a!).startDate ?? '') <= (windowOf(b!).startDate ?? '') ? [a!, b!] : [b!, a!];
      plans.push({ keep, drop, window: merged.window });
    }
    if (plans.length === 0) return { refused };

    await keepExemptions(tx);
    if (mode === 'DIRECT') await this.relinkMany(tx, plans.map((plan) => ({ from: plan.drop.id, to: plan.keep.id })), null);
    // The band follows the lesson that stays, as in mergeIn: one statement for all pairs.
    await tx.$executeRaw(Prisma.sql`
      UPDATE "MasterLessons" m SET "splitOfId" = p."keep", "updatedAt" = ${new Date()}::timestamptz
        FROM unnest(${plans.map((plan) => plan.drop.id)}::uuid[], ${plans.map((plan) => plan.keep.id)}::uuid[]) AS p("drop", "keep")
       WHERE m."splitOfId" = p."drop" AND m."id" <> p."keep"
    `);
    for (const chosen of groupBy(plans, (plan) => `${plan.window.startDate}|${plan.window.endDate}|${plan.keep.splitOfId === plan.drop.id}`).values()) {
      const { startDate, endDate } = chosen[0]!.window;
      await tx.masterLesson.updateMany({
        where: { id: { in: chosen.map((plan) => plan.keep.id) } },
        data: {
          startDate: startDate ? asDate(startDate) : null,
          endDate: endDate ? asDate(endDate) : null,
          ...(chosen[0]!.keep.splitOfId === chosen[0]!.drop.id ? { splitOfId: null } : {}),
        },
      });
    }
    const now = new Map((await tx.masterLesson.findMany({ where: { id: { in: plans.map((plan) => plan.keep.id) } }, select: LESSON_SELECT })).map((row) => [row.id, toResult(row)]));
    await tx.masterLesson.deleteMany({ where: { id: { in: plans.map((plan) => plan.drop.id) } } });
    await this.logMany(
      tx,
      user,
      plans.flatMap((plan) => [
        { lesson: plan.keep, before: toResult(plan.keep), after: now.get(plan.keep.id)! },
        { lesson: plan.drop, before: toResult(plan.drop), after: null },
      ]),
    );
    this.logger.log(`Master lessons merged [count=${plans.length}, refused=${refused.size}]`);
    return { refused };
  }

  /**
   * The lessons of a many-lesson write, held as splitIn and mergeIn hold one: the year beside a publication and its share of the regeneration lock, then the rows in id
   * order, and read again under the lock. `some`: a lesson that is gone is left out instead of refusing the write.
   */
  private async holdMany(tx: PrismaClient, schoolId: string, ids: readonly string[], some = false): Promise<LessonRow[]> {
    const wanted = [...new Set(ids)].sort();
    const gone = () => new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
    const first = await tx.masterLesson.findMany({ where: { id: { in: wanted } }, select: { academicYearId: true } });
    for (const academicYearId of [...new Set(first.map((row) => row.academicYearId))].sort()) {
      await claimYearBesidePublication(tx, schoolId, academicYearId);
      await lockYearForGrundschemaEdit(tx, academicYearId);
    }
    const held = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "MasterLessons" WHERE "id" = ANY(${wanted}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
    const lessons = (await tx.masterLesson.findMany({ where: { id: { in: wanted } }, select: SELECT, orderBy: { id: 'asc' } })) as LessonRow[];
    if (!some && (held.length !== wanted.length || lessons.length !== wanted.length)) throw gone();
    return lessons;
  }

  /** yearOf for many lessons, the school's lov read once for each läsår. */
  private async yearsOf(tx: PrismaClient, lessons: readonly LessonRow[]): Promise<(lesson: LessonRow) => YearDays> {
    const byYear = new Map<string, (grade: number | null) => YearDays>();
    for (const lesson of lessons) {
      if (byYear.has(lesson.academicYearId)) continue;
      const start = toDateString(lesson.academicYear.startDate);
      const end = toDateString(lesson.academicYear.endDate);
      const breaks = await tx.schoolBreak.findMany({
        where: { academicYearId: lesson.academicYearId, startDate: { lte: lesson.academicYear.endDate }, endDate: { gte: lesson.academicYear.startDate } },
        select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true },
      });
      const byGrade = new Map<number | null, YearDays>();
      byYear.set(lesson.academicYearId, (grade) => {
        let days = byGrade.get(grade);
        if (!days) {
          const covering = breaks.filter((entry) => breakCoversGroup(entry, grade));
          days = { startDate: start, endDate: end, closed: new Set(breakDaysOf(covering, start, end).keys()) };
          byGrade.set(grade, days);
        }
        return days;
      });
    }
    return (lesson) => byYear.get(lesson.academicYearId)!(lesson.studentGroup.gradeLevel);
  }

  /** relink for many pairs at once: the rows from `from` (null: all of them) of each `from` lesson go to its `to`, held in id order first. */
  private async relinkMany(tx: PrismaClient, pairs: ReadonlyArray<{ from: string; to: string }>, from: string | null): Promise<void> {
    if (pairs.length === 0) return;
    const sources = pairs.map((pair) => pair.from);
    const targets = pairs.map((pair) => pair.to);
    const lower = from ? Prisma.sql`AND ${PART_DAY} >= ${from}::date` : Prisma.empty;
    await tx.$queryRaw(Prisma.sql`SELECT c."id" FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(${sources}::uuid[]) ${lower} ORDER BY c."id" FOR UPDATE OF c`);
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c SET "masterLessonId" = p."to", "updatedAt" = ${new Date()}::timestamptz
        FROM unnest(${sources}::uuid[], ${targets}::uuid[]) AS p("from", "to")
       WHERE c."masterLessonId" = p."from" ${lower}
    `);
  }

  /** The change log of a many-lesson write, the entries in the order one lesson's write would have made them. */
  private async logMany(
    tx: PrismaClient,
    user: AuthenticatedUser,
    entries: ReadonlyArray<{ lesson: Pick<LessonRow, 'id' | 'schoolId' | 'academicYearId'>; before: MasterLessonResult | null; after: MasterLessonResult | null }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const at = Date.now();
    await tx.scheduleChangeLog.createMany({
      data: entries.map((entry, index) => ({
        schoolId: entry.lesson.schoolId,
        academicYearId: entry.lesson.academicYearId,
        masterLessonId: entry.lesson.id,
        actorId: user.userId ?? null,
        action: entry.before === null ? 'CREATE' : entry.after === null ? 'DELETE' : 'UPDATE',
        before: (entry.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (entry.after ?? undefined) as Prisma.InputJsonValue | undefined,
        createdAt: new Date(at + index),
      })),
    });
  }

  // ---------------------------------------------------------------------
  // Reads and writes
  // ---------------------------------------------------------------------

  private read(tx: PrismaClient, id: string): Promise<LessonRow | null> {
    return tx.masterLesson.findUnique({ where: { id }, select: SELECT }) as Promise<LessonRow | null>;
  }

  /**
   * THE CLASS'S BREAK, asked of a cut and of a merge (E7a, lunchdomaren och datum; g568b L-7's relatives). Neither moves a lesson, and both change the weeks it is a lock in: a cut makes the
   * periods the engine reads the läsår in shorter, and a merge longer, and a lock of the odd or the even weeks is held in the periods that have a week of its parity (heldPeriodsOf), so the
   * engine can say of a week after the change what it did not before. Asked of the lessons as they will stand, the one that stands gone from where it stood, and for a lesson the engine
   * keeps where it stands only (a lock, handed over, with classes or pupils named): the others are no lock and take no break. A class that had no break in a week already is not blamed.
   *
   * It cannot be both kept and never refused: a cut that moves nothing in the break's window can still leave a class without a break in a week that had one (a lock of the odd weeks
   * cut so that its first half lies in one even week alone, which the engine reads as held where the whole lesson was not), and the judge never says yes to what Generera refuses (b);
   * the sentence says that it is the cut or the merge that does it (`merged` for a merge).
   */
  private async askTheBreak(
    tx: PrismaClient,
    user: AuthenticatedUser,
    lesson: LessonRow,
    landings: ReadonlyArray<{ id: string | null; window: LessonWindow }>,
    leaving: readonly string[],
    rows: readonly string[],
    merged: boolean,
  ): Promise<void> {
    const keptLock = lesson.isLocked || !lesson.isGenerated || lesson.extraGroups.length > 0 || lesson.participants.length > 0;
    if (!keptLock || lesson.isParked) return;
    const yearRow = await tx.academicYear.findUnique({ where: { id: lesson.academicYearId }, select: { id: true, schoolId: true, isActive: true, predecessorId: true, gradeNumbering: true } });
    const minutes = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
    const groupIds = [lesson.studentGroupId, ...lesson.extraGroups.map((entry) => entry.studentGroupId)];
    // The engine's question and no other: a cut and a merge leave the board's hour and weeks as they were, so they take nothing from the week as it stands.
    const { refusal } = await lunchRefusalOfLandings(
      tx,
      { academicYearId: lesson.academicYearId, schoolId: lesson.schoolId, basis: await rostersOfYear(tx, user, lesson.academicYearId, yearRow ?? undefined) },
      {
        weekday: lesson.dayOfWeek,
        groupIds,
        landings: landings.map((landing) => ({
          id: landing.id,
          groupIds,
          slot: { dayOfWeek: lesson.dayOfWeek, startMinutes: minutes(lesson.startTime), endMinutes: minutes(lesson.endTime) },
          // The weeks as dates: always, a cut and a merge are about them.
          window: { startDate: landing.window.startDate, endDate: landing.window.endDate, recurrence: landing.window.recurrence },
        })),
        leaving: new Set(leaving),
        change: merged ? 'MERGED' : 'CUT',
      },
      { lunchReads: readsOfTransaction(tx), forWrite: true, lockRows: rows },
    );
    if (refusal) {
      throw lessonRefusedConflict([{ verdict: { refusals: [refusal] } }]);
    }
  }

  /** The year's days and the days the lesson's class is off (the school's lov, for the class's årskurs), the two things the module cannot know. */
  private async yearOf(tx: PrismaClient, lesson: LessonRow): Promise<YearDays> {
    const start = toDateString(lesson.academicYear.startDate);
    const end = toDateString(lesson.academicYear.endDate);
    const breaks = await tx.schoolBreak.findMany({
      where: { academicYearId: lesson.academicYearId, startDate: { lte: lesson.academicYear.endDate }, endDate: { gte: lesson.academicYear.startDate } },
      select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true },
    });
    const covering = breaks.filter((entry) => breakCoversGroup(entry, lesson.studentGroup.gradeLevel));
    return { startDate: start, endDate: end, closed: new Set(breakDaysOf(covering, start, end).keys()) };
  }

  /** The columns of a new lesson with the lesson's everything and another window. The classes and pupils named on it are copied beside (copy, splitManyIn). */
  private copyData(lesson: LessonRow, window: LessonWindow) {
    return {
      schoolId: lesson.schoolId,
      academicYearId: lesson.academicYearId,
      subjectId: lesson.subjectId,
      studentGroupId: lesson.studentGroupId,
      teacherId: lesson.teacherId,
      coTeacherId: lesson.coTeacherId,
      roomId: lesson.roomId,
      dayOfWeek: lesson.dayOfWeek,
      startTime: lesson.startTime,
      endTime: lesson.endTime,
      isLocked: lesson.isLocked,
      isParked: lesson.isParked,
      // Never Generera's: a cut writes windows, which the engine cannot plan, so a half it replaced would stand again for the whole year beside the one it kept.
      isGenerated: false,
      fromPlacement: false,
      exemptFrom: lesson.exemptFrom,
      // The band to the lesson it is cut from (E6-2b), whatever the lesson was cut from itself: a publication follows it up to a lesson it has published.
      splitOfId: lesson.id,
      recurrence: window.recurrence,
      startDate: window.startDate ? asDate(window.startDate) : null,
      endDate: window.endDate ? asDate(window.endDate) : null,
    };
  }

  /** A new lesson with the lesson's everything and another window: the half that gets the change, or the part after the period. */
  private async copy(tx: PrismaClient, lesson: LessonRow, window: LessonWindow): Promise<LessonRow> {
    const created = await tx.masterLesson.create({
      data: {
        ...this.copyData(lesson, window),
        extraGroups: { create: lesson.extraGroups.map((entry) => ({ studentGroupId: entry.studentGroupId })) },
        participants: { create: lesson.participants.map((entry) => ({ studentId: entry.studentId })) },
      },
      select: SELECT,
    });
    return created as LessonRow;
  }

  /**
   * Moves the calendar rows of `from` that `[range.from, range.to]` governs (partDayOf; null: no bound) to `to`: all of them, the held ones and the ones with attendance too (they
   * belong to their lesson, and their ids do not change). The rows are held in id order first, as a hand edit holds the rows it writes, so that a register save and a
   * split cannot take them in two orders.
   */
  private async relink(tx: PrismaClient, from: string, to: string, range: { from: string | null; to: string | null }): Promise<number> {
    const lower = range.from ? Prisma.sql`AND ${PART_DAY} >= ${range.from}::date` : Prisma.empty;
    const upper = range.to ? Prisma.sql`AND ${PART_DAY} <= ${range.to}::date` : Prisma.empty;
    await tx.$queryRaw(Prisma.sql`SELECT c."id" FROM "CalendarLessons" c WHERE c."masterLessonId" = ${from}::uuid ${lower} ${upper} ORDER BY c."id" FOR UPDATE OF c`);
    return tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarLessons" c SET "masterLessonId" = ${to}::uuid, "updatedAt" = ${new Date()}::timestamptz
       WHERE c."masterLessonId" = ${from}::uuid ${lower} ${upper}
    `);
  }

  /** The board is told of these lessons when the transaction has committed. */
  announce(tx: PrismaClient, schoolId: string, lessonIds: readonly string[]): void {
    const say = () => this.realtime.notifyMasterTimetableChanged(schoolId, { lessonIds: [...lessonIds] });
    if (!this.prisma.onCommit(tx, async () => say())) say();
  }
}

const groupBy = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const at = key(item);
    const group = groups.get(at);
    if (group) group.push(item);
    else groups.set(at, [item]);
  }
  return groups;
};

/** What two halves of one lesson may not differ in, as the sentence words it (common.codes.MERGE_NOT_THE_SAME says the code). */
type Difference = 'SUBJECT' | 'CLASS' | 'TIME' | 'TEACHER' | 'ROOM' | 'LOCK' | 'PARKED' | 'OWNER' | 'EXEMPT' | 'GROUPS' | 'PUPILS';
const DIFFERENCE_WORDS: Readonly<Record<Difference, string>> = {
  SUBJECT: 'ämne',
  CLASS: 'klass',
  TIME: 'tid',
  TEACHER: 'lärare',
  ROOM: 'sal',
  LOCK: 'lås',
  PARKED: 'parkering',
  OWNER: 'ägare',
  EXEMPT: 'undantag',
  GROUPS: 'extra klasser',
  PUPILS: 'elever',
};

/** What differs between two lessons beyond their weeks: the names of the fields, so that a refusal can say which. */
function differences(a: LessonRow, b: LessonRow): Difference[] {
  const out: Difference[] = [];
  if (a.subjectId !== b.subjectId) out.push('SUBJECT');
  if (a.studentGroupId !== b.studentGroupId) out.push('CLASS');
  if (a.dayOfWeek !== b.dayOfWeek || a.startTime.getTime() !== b.startTime.getTime() || a.endTime.getTime() !== b.endTime.getTime()) out.push('TIME');
  if (a.teacherId !== b.teacherId || a.coTeacherId !== b.coTeacherId) out.push('TEACHER');
  if (a.roomId !== b.roomId) out.push('ROOM');
  if (a.isLocked !== b.isLocked) out.push('LOCK');
  if (a.isParked !== b.isParked) out.push('PARKED');
  if (a.isGenerated !== b.isGenerated) out.push('OWNER');
  if (!sameSet(a.exemptFrom, b.exemptFrom)) out.push('EXEMPT');
  if (!sameSet(a.extraGroups.map((entry) => entry.studentGroupId), b.extraGroups.map((entry) => entry.studentGroupId))) out.push('GROUPS');
  if (!sameSet(a.participants.map((entry) => entry.studentId), b.participants.map((entry) => entry.studentId))) out.push('PUPILS');
  return out;
}
