import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger } from '@nestjs/common';
import type { CoverDecisionKind, PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { CoverWarning } from '../calendar/calendar-lessons.service';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import type { StaffingWarning } from '../staffing/staffing-checks';
import { ROLLOVER_NOT_ACTIVATED } from '../year-rollover/projected-rosters';
import type { CoverStatus } from './cover-board';
import { isoWeekOf, readCounter, readPersonDays, schoolTimezone, type CounterRow, type DayRead } from './cover-context';
import { lockAbsent, lockCoverDay, lockLessonsTogether, lockTeachersTogether } from './cover-decisions';
import { hardFindings, toldFromPost, type PersonLesson } from './cover-rules';
import type { CoverStore } from './cover-store';
import {
  alreadyDecided,
  basisOf,
  coveredTogether,
  CoverSuggestionsService,
  DayKeyRefused,
  isKeyRefusal,
  pickOf,
  proposalStale,
  refuseWithdrawn,
  targetOf,
  type LessonInfo,
} from './cover-suggestions.service';
import { COVER_RANGE, CoverService, emptyEffects, merge, naming, unsaid, type PairState } from './cover.service';
import { loadDayStore } from './day-apply-store';
import type { CoverApplyResponse, SubstituteApplyDto, SubstitutePreviewDto } from './dto/cover.dto';

/** A warning the person had not ticked through: nothing is written, and the list is counted again. */
export const COVER_NEW_WARNING = 'COVER_NEW_WARNING';

/** What an assignment refuses, as hardFindings names it: a person who breaks none of these can take the row, warned or not. */
const REFUSING = new Set(['INACTIVE', 'ON_LESSON', 'ABSENT', 'BUSY_LESSON']);

/** A read of a week's rows, for the preview: its transaction does what the write's does, without the writes. */
const PREVIEW_MS = 30_000;

export interface SubstituteRowCurrent {
  status: CoverStatus;
  decision: CoverDecisionKind | null;
  substituteId: string | null;
  /** The decision no longer holds (its vikarie is away). */
  stale: boolean;
  /** Colleagues asked and not answered (an open request on the pair). */
  asked: number;
}

export interface SubstituteRowView {
  lessonId: string;
  absenceId: string;
  /** Whether the row is ticked in this answer: the ones before it count for the ones after. */
  take: boolean;
  verdict: 'OK' | 'WARNING' | 'REFUSED' | 'DECIDED' | 'FOLLOWS';
  /** What putting the substitute on this row, after the ticked ones before it, would be warned about. */
  warnings: Array<StaffingWarning | CoverWarning>;
  /** Those warnings with their values, as one string. The write sends it back for a ticked row and answers COVER_NEW_WARNING if it no longer holds. */
  fingerprint: string;
  /** FOLLOWS: the absence of the row of the same lesson this one goes with, the away vikarie's own (coveredTogether). */
  follows: string | null;
  refusal: { code: string } | null;
  /** What the row has today, if anything: a decision or an open request. */
  current: SubstituteRowCurrent | null;
}

export interface SubstituteCandidate {
  userId: string;
  kind: 'STAFF' | 'POOL';
  /** How many of the rows they can take, each one counted with the ones before it. */
  rows: number;
  /** Of those, without breaking any rule: the rows ticked for them to begin with. */
  clean: number;
  counter: { weekLessons: number; termLessons: number };
}

export interface SubstitutePreview {
  /** Fingerprint of what the answer was built on; the write sends it back. */
  basis: string;
  /** The rows, for the substitute asked about; null while nobody is chosen. */
  rows: SubstituteRowView[] | null;
  /** Who can take at least one row, ordered by clean rows, rows, and the cover counter; null when a substitute was named. */
  candidates: SubstituteCandidate[] | null;
  /** Teachers who can take none of the rows. */
  outOfReach: number;
}

type RowItem = { lessonId: string; absenceId: string };

/** A row as it is today, before anything is tried on it. */
interface RowState<T extends RowItem> {
  item: T;
  current: SubstituteRowCurrent | null;
  refusal: { code: string } | null;
  /** Open and not held: the only rows a decision can be made on. */
  writable: boolean;
  /** The absence of the row this one is decided with; such a row is not writable by itself. */
  follows: string | null;
}

/**
 * VIKARIE TILL MARKERADE: one substitute for several pairs of a week, ticked on the board. The preview writes nothing: it runs the board's own decision
 * (`CoverService.decideInTransaction`) on the day's store (day-apply-store.ts) and never flushes it, so that each row says what the assignment would say
 * to the person after the ticked rows before it. The write runs the same decisions again, refuses a warning nobody ticked through, and writes them all
 * or none.
 *
 * A write reads and writes as sets, like Fördela dagen: its statements grow with the DATES of the rows (up to seven, a week's), not with the rows,
 * beside the notices. The cap on the rows (dto/cover.dto.ts, SUBSTITUTE_ROWS_MAX) says what that comes to.
 */
@Injectable()
export class CoverSubstituteService {
  private readonly logger = new Logger(CoverSubstituteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cover: CoverService,
    private readonly suggestions: CoverSuggestionsService,
  ) {}

  async preview(dto: SubstitutePreviewDto, user: AuthenticatedUser): Promise<SubstitutePreview> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(
      user,
      async (tx) => {
        const timezone = await schoolTimezone(tx, schoolId);
        const lessons = await this.lessonsOf(tx, dto.items);
        const dates = datesOf(lessons, dto.items);
        const ordered = inOrder(dto.items, lessons);
        const first = ordered.map((item) => lessons.get(item.lessonId)).find(Boolean);
        const year = first ? await this.suggestions.yearOf(tx, first.studentGroupId) : null;
        const substituteId = dto.substituteId;
        const reads = await this.readDays(tx, schoolId, dates, timezone, year?.id ?? null, substituteId);
        const day = await loadDayStore(tx, {
          schoolId,
          timezone,
          user,
          items: ordered.map((item) => ({ lessonId: item.lessonId, absenceId: item.absenceId, ...(substituteId ? { userId: substituteId } : {}) })),
          days: reads,
          yearId: year?.id ?? null,
        });
        const states = await this.statesOf(day.store, ordered);
        const basis = await substituteBasis(tx, schoolId, dates, timezone, ordered);
        if (!substituteId) {
          const ranked = await this.rank(tx, user, schoolId, dates, year, reads, lessons, states);
          return { basis, rows: null, ...ranked };
        }
        const rows = await this.evaluate(tx, user, day.store, states, substituteId);
        // The substitute's post and week are read for the answer, as the candidates' are; merged by the log itself. Not for an id that was never tried on a
        // row: a pupil, a former teacher, or no row left to try.
        const tried = states.some((state) => state.writable) && [...reads.values()].some((read) => read.days.get(substituteId)?.isActiveTeacher);
        if (tried) await recordRead(tx, 'EMPLOYMENT', [substituteId], user.channel);
        if (rows.some((row) => row.refusal?.code === 'SUBSTITUTE_IS_ABSENT')) await recordRead(tx, 'STAFF_ABSENCES', [substituteId], user.channel);
        return { basis, rows, candidates: null, outOfReach: 0 };
      },
      { timeoutMs: PREVIEW_MS },
    );
  }

  /** The ticked rows, decided and written in one transaction: all of them, or none and the reason. */
  async apply(dto: SubstituteApplyDto, user: AuthenticatedUser): Promise<CoverApplyResponse> {
    const schoolId = requireSchoolId(user);
    const taken = dto.items.filter((item) => item.take);
    if (taken.length === 0) return { applied: 0 };
    const substituteId = dto.substituteId;
    const outcome = await this.cover
      .write(user, async (tx) => {
        await enterGrundschemaWrite(tx, schoolId);
        const lessons = await this.lessonsOf(tx, dto.items);
        const dates = datesOf(lessons, dto.items);
        const takenDates = datesOf(lessons, taken);
        for (const date of takenDates) await lockCoverDay(tx, schoolId, date);
        const timezone = await schoolTimezone(tx, schoolId);
        const stale = (await substituteBasis(tx, schoolId, dates, timezone, dto.items)) !== dto.basis;
        const lessonIds = [...new Set(taken.map((item) => item.lessonId))];
        await lockAbsent(tx, lessonIds, taken.map((item) => item.absenceId), [substituteId]);
        await lockLessonsTogether(tx, lessonIds);
        await lockTeachersTogether(tx, [substituteId]);
        const put = taken.map((item) => ({ lessonId: item.lessonId, absenceId: item.absenceId, userId: substituteId }));
        if (stale) {
          // A press again after an answer that was lost finds the week moved by its own decisions.
          if (await alreadyDecided(tx, put, user.userId ?? null)) return { effects: emptyEffects(), already: put.length };
          throw proposalStale();
        }

        // The lessons again, under their locks.
        const locked = await this.lessonsOf(tx, taken);
        const ordered = inOrder(taken, locked);
        const gone = ordered.find((item) => !locked.has(item.lessonId));
        if (gone) throw proposalStale(gone.lessonId);
        const year = await this.suggestions.yearOf(tx, locked.get(ordered[0]!.lessonId)!.studentGroupId);
        const reads = await this.readDays(tx, schoolId, takenDates, timezone, year?.id ?? null, substituteId);
        const day = await loadDayStore(tx, {
          schoolId,
          timezone,
          user,
          items: ordered.map((item) => ({ lessonId: item.lessonId, absenceId: item.absenceId, userId: substituteId })),
          days: reads,
          yearId: year?.id ?? null,
        });
        // Vikarie till markerade: each person is told once for the week, not once for each lesson.
        const all = { ...emptyEffects(), byWeek: true };
        for (const item of ordered) {
          let effects;
          try {
            effects = await this.cover.decideInTransaction(
              tx,
              { lessonId: item.lessonId, absenceId: item.absenceId, kind: 'SUBSTITUTE', substituteId, expected: 'OPEN' },
              user,
              day.store,
            );
          } catch (error) {
            throw naming(error, item.lessonId);
          }
          if (warningsFingerprint(effects.warnings) !== item.fingerprint) {
            throw new ConflictException({
              message: 'En lektion har fått en ny varning sedan listan räknades. Inget har sparats.',
              code: COVER_NEW_WARNING,
              params: { lessonId: item.lessonId },
            });
          }
          merge(all, effects);
        }
        try {
          await day.flush();
        } catch (error) {
          // As Fördela dagen's: a reference to a row that is gone aborts the transaction, and is named after the rollback.
          throw isKeyRefusal(error) ? new DayKeyRefused(error) : error;
        }
        await this.cover.tellWithin(tx, user, all);
        // Last before the commit: what has been withdrawn by now refuses the write (everything above is rolled back).
        await refuseWithdrawn(tx, put, locked, day.hadDecision);
        return { effects: all, already: 0 };
      })
      .catch((error: unknown) => this.suggestions.nameWhatIsGone(error, { items: taken }, user));
    if (outcome.already > 0) {
      this.logger.log(`Cover substitute had been applied [items=${outcome.already}]`);
      return { applied: 0, alreadyApplied: outcome.already };
    }
    const report = await this.cover.afterCommit(user, outcome.effects);
    this.logger.log(`Cover substitute applied [items=${taken.length}]`);
    return { applied: taken.length, ...unsaid(report) };
  }

  // ---------------------------------------------------------------------

  private async lessonsOf(tx: PrismaClient, items: readonly RowItem[]): Promise<Map<string, LessonInfo>> {
    return new Map((await this.suggestions.readLessons(tx, items.map((item) => item.lessonId))).map((lesson) => [lesson.id, lesson]));
  }

  /** The substitute's day of each date, or every teacher's while nobody is chosen. */
  private async readDays(
    tx: PrismaClient,
    schoolId: string,
    dates: readonly string[],
    timezone: string,
    academicYearId: string | null,
    substituteId: string | undefined,
  ): Promise<Map<string, DayRead>> {
    const days = new Map<string, DayRead>();
    for (const date of dates) {
      days.set(
        date,
        await readPersonDays(tx, {
          schoolId,
          date,
          timezone,
          academicYearId,
          otherSchool: true,
          // The store reads the absences with the lesson's time; the ranking judges them from the day.
          ...(substituteId ? { userIds: [substituteId], skipAbsences: true } : {}),
        }),
      );
    }
    return days;
  }

  private async statesOf<T extends RowItem>(store: CoverStore, items: readonly T[]): Promise<Array<RowState<T>>> {
    const states: Array<RowState<T>> = [];
    const open: Array<Parameters<typeof coveredTogether>[0][number] & { state: RowState<T> }> = [];
    for (const item of items) {
      let pair: PairState;
      try {
        pair = await this.cover.pairState(store, item.absenceId, item.lessonId);
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        states.push({ item, current: null, refusal: refusalOf(error), writable: false, follows: null });
        continue;
      }
      const questions = await store.openQuestions(item.absenceId, item.lessonId, '');
      const asked = new Set(questions.flatMap((row) => row.request.recipients.map((recipient) => recipient.userId))).size;
      const { derived, decision } = pair;
      const current: SubstituteRowCurrent | null =
        derived.status === 'OPEN' && !decision && asked === 0
          ? null
          : {
              status: derived.status,
              decision: (decision?.decision ?? null) as CoverDecisionKind | null,
              substituteId: decision?.decision === 'SUBSTITUTE' ? decision.substituteId : null,
              stale: derived.decisionStale,
              asked,
            };
      const refusal = derived.passed ? { code: 'COVER_LESSON_HELD' } : null;
      const state: RowState<T> = { item, current, refusal, writable: !refusal && derived.status === 'OPEN', follows: null };
      states.push(state);
      if (state.writable) {
        const teachers = (pair.lesson.teachers ?? []).map((teacher) => ({ teacherId: teacher.teacherId, role: teacher.role ?? 'LEAD' }));
        open.push({ state, lessonId: item.lessonId, absentTeacherId: pair.absence.userId, decision: decision?.decision ?? null, decisionStale: derived.decisionStale, teachers });
      }
    }
    // As Fördela dagen: where a vikarie is away themself and both their row and the row they stood in for are here, theirs is decided and the other goes with it.
    const kept = coveredTogether(open);
    for (const row of open) {
      if (kept.includes(row)) continue;
      const leader = kept.find((other) => other.lessonId === row.lessonId && row.teachers.some((t) => t.teacherId === other.absentTeacherId && t.role === 'SUBSTITUTE'));
      // With no row left to go with, it is decided on its own.
      if (!leader) continue;
      row.state.follows = leader.state.item.absenceId;
      row.state.writable = false;
    }
    return states;
  }

  private async evaluate<T extends RowItem & { take?: boolean; approved?: readonly string[] }>(
    tx: PrismaClient,
    user: AuthenticatedUser,
    store: CoverStore,
    states: ReadonlyArray<RowState<T>>,
    substituteId: string,
  ): Promise<SubstituteRowView[]> {
    const dry = dryStore(store);
    const rows: SubstituteRowView[] = [];
    for (const { item, current, refusal, writable, follows } of states) {
      const row = { lessonId: item.lessonId, absenceId: item.absenceId, current, follows };
      if (!writable) {
        rows.push({ ...row, take: false, verdict: follows ? 'FOLLOWS' : refusal ? 'REFUSED' : 'DECIDED', warnings: [], fingerprint: warningsFingerprint([]), refusal });
        continue;
      }
      const attempt = async (on: CoverStore): Promise<{ warnings: SubstituteRowView['warnings']; refusal: { code: string } | null }> => {
        try {
          const effects = await this.cover.decideInTransaction(
            tx,
            { lessonId: item.lessonId, absenceId: item.absenceId, kind: 'SUBSTITUTE', substituteId, expected: 'OPEN' },
            user,
            on,
          );
          return { warnings: effects.warnings, refusal: null };
        } catch (error) {
          // Every refusal is thrown before the store is written. The year's own (R6: its class lists cannot be counted yet) is no row's, and answers the request.
          if (!(error instanceof HttpException) || refusalOf(error).code === ROLLOVER_NOT_ACTIVATED) throw error;
          return { warnings: [], refusal: refusalOf(error) };
        }
      };
      let take = false;
      let outcome: Awaited<ReturnType<typeof attempt>>;
      if (item.take === true) {
        // Tried dry first: a warning the person did not tick through unticks the row, and the rows after it are counted without it.
        outcome = await attempt(dry);
        if (!outcome.refusal && tickedThrough(outcome.warnings, item.approved ?? [])) {
          outcome = await attempt(store);
          take = !outcome.refusal;
        }
      } else {
        outcome = await attempt(dry);
        // Ticked to begin with: nothing to warn about, and nothing on the row today.
        if (item.take === undefined && !outcome.refusal && outcome.warnings.length === 0 && !current) {
          outcome = await attempt(store);
          take = !outcome.refusal;
        }
      }
      rows.push({
        ...row,
        take,
        verdict: outcome.refusal ? 'REFUSED' : outcome.warnings.length > 0 ? 'WARNING' : 'OK',
        warnings: outcome.warnings,
        fingerprint: warningsFingerprint(outcome.warnings),
        refusal: outcome.refusal,
      });
    }
    return rows;
  }

  /**
   * Who can take how many of the open rows, each counted with the ones before it (a person takes one of two lessons at one time). By the day's rules as the
   * candidates of one lesson are judged; the behörighet and the walk between sites are said row by row once somebody is chosen.
   */
  private async rank(
    tx: PrismaClient,
    user: AuthenticatedUser,
    schoolId: string,
    dates: readonly string[],
    year: { startDate: string; endDate: string } | null,
    reads: ReadonlyMap<string, DayRead>,
    lessons: ReadonlyMap<string, LessonInfo>,
    states: ReadonlyArray<RowState<RowItem>>,
  ): Promise<{ candidates: SubstituteCandidate[]; outOfReach: number }> {
    const open = states.filter((state) => state.writable);
    // The rows that go with a row: taken with it, and counted with it.
    const followers = (row: RowItem) => states.filter((state) => state.follows === row.absenceId && state.item.lessonId === row.lessonId).length;
    if (open.length === 0) return { candidates: [], outOfReach: 0 };
    const counter: Map<string, CounterRow> = await readCounter(tx, schoolId, dates[0]!, year, this.cover.now());
    const people = [...new Set([...reads.values()].flatMap((read) => [...read.days.keys()]))].sort((a, b) => a.localeCompare(b));
    const poolMembers = new Set([...reads.values()].flatMap((read) => [...read.poolMembers]));
    const candidates: SubstituteCandidate[] = [];
    const byPost: string[] = [];
    const away: string[] = [];
    let outOfReach = 0;
    for (const userId of people) {
      const taken: PersonLesson[] = [];
      let following = 0;
      const tidy: PersonLesson[] = [];
      let readPost = false;
      let absent = false;
      for (const { item, current } of open) {
        const lesson = lessons.get(item.lessonId)!;
        const day = reads.get(lesson.date)?.days.get(userId);
        if (!day) continue;
        const target = targetOf(lesson);
        const findings = hardFindings(day, target, taken);
        if (toldFromPost(findings)) readPost = true;
        if (findings.some((finding) => finding.code === 'ABSENT')) absent = true;
        // Two pairs of one lesson: a person holds it once.
        if (!findings.some((finding) => REFUSING.has(finding.code)) && !taken.some((pick) => pick.id === target.id)) {
          taken.push(pickOf(target));
          following += followers(item);
        }
        if (!current && hardFindings(day, target, tidy).length === 0 && !tidy.some((pick) => pick.id === target.id)) tidy.push(pickOf(target));
      }
      if (readPost) byPost.push(userId);
      if (taken.length === 0) {
        outOfReach += 1;
        if (absent) away.push(userId);
        continue;
      }
      const held = counter.get(userId);
      candidates.push({
        userId,
        kind: poolMembers.has(userId) ? 'POOL' : 'STAFF',
        rows: taken.length + following,
        clean: tidy.length,
        counter: { weekLessons: held?.weekLessons ?? 0, termLessons: held?.termLessons ?? 0 },
      });
    }
    candidates.sort(
      (a, b) =>
        b.clean - a.clean ||
        b.rows - a.rows ||
        a.counter.weekLessons - b.counter.weekLessons ||
        a.counter.termLessons - b.counter.termLessons ||
        a.userId.localeCompare(b.userId),
    );
    // As the candidates of one lesson: each listed person's week and counter, and whom the post's limits were judged by, and who is left out as away.
    await recordRead(tx, 'EMPLOYMENT', [...candidates.map((candidate) => candidate.userId), ...byPost], user.channel);
    await recordRead(tx, 'STAFF_ABSENCES', away, user.channel);
    return { candidates, outOfReach };
  }
}

const refusalOf = (error: HttpException): { code: string } => {
  const body = error.getResponse();
  const code = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined;
  return { code: typeof code === 'string' ? code : 'REQUEST_NOT_VALID' };
};

/** The warnings as one string, their values with them and their order not: what a row said when it was shown. */
export function warningsFingerprint(warnings: ReadonlyArray<StaffingWarning | CoverWarning>): string {
  const said = warnings.map((warning) => JSON.stringify([warning.code, Object.entries(warning.params ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))])).sort();
  return createHash('sha256').update(JSON.stringify(said)).digest('hex');
}

/** Each warning uses one of the codes ticked through: a second walk between sites on a row ticked with one is a new warning. */
function tickedThrough(warnings: ReadonlyArray<{ code: string }>, approved: readonly string[]): boolean {
  const left = [...approved];
  return warnings.every((warning) => {
    const at = left.indexOf(warning.code);
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

/** The store's reads with none of its writes: what a row would say without taking it. */
export function dryStore(store: CoverStore): CoverStore {
  return {
    ...store,
    rememberTeachers: async () => undefined,
    removeTeachers: async () => undefined,
    addSubstitute: async () => undefined,
    updateLesson: async (id) => {
      const lesson = await store.lesson(id);
      return { id: lesson.id, status: lesson.status, note: lesson.note };
    },
    writeDecision: async () => undefined,
    retargetDecision: async () => undefined,
  };
}

/** The dates of the rows' lessons, sorted: at most the dates of one ISO week, as the board shows. */
function datesOf(lessons: ReadonlyMap<string, LessonInfo>, items: readonly RowItem[]): string[] {
  const dates = [...new Set(items.flatMap((item) => lessons.get(item.lessonId)?.date ?? []))].sort();
  if (dates.length > 1 && isoWeekOf(dates[0]!).to < dates[dates.length - 1]!) {
    throw new BadRequestException({ message: 'items: en vecka åt gången.', code: COVER_RANGE });
  }
  return dates;
}

/** The rows in the order they are decided: by the lesson's start, then lesson and absence. The preview and the write walk them alike. */
function inOrder<T extends RowItem>(items: readonly T[], lessons: ReadonlyMap<string, LessonInfo>): T[] {
  const key = (item: T) => `${lessons.get(item.lessonId)?.startsAt.toISOString() ?? '~'} ${item.lessonId} ${item.absenceId}`;
  return [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/**
 * The fingerprint of what the rows were judged on: each date's basis as Fördela dagen takes it (lessons and teachers, absences, bookings, decisions),
 * and the open requests on the rows' lessons. A change of the days around them is met by the warnings, which the write compares.
 */
export async function substituteBasis(
  tx: PrismaClient,
  schoolId: string,
  dates: readonly string[],
  timezone: string,
  items: readonly RowItem[],
): Promise<string> {
  const days: string[] = [];
  for (const date of dates) days.push(`${date}:${await basisOf(tx, schoolId, date, timezone)}`);
  const asked =
    (await tx.coverRequestLesson.findMany({
      where: { open: true, calendarLessonId: { in: [...new Set(items.map((item) => item.lessonId))] } },
      select: { absenceId: true, calendarLessonId: true, requestId: true },
    })) ?? [];
  const requests = asked.map((row) => `${row.calendarLessonId}:${row.absenceId}:${row.requestId}`).sort();
  return createHash('sha256').update(JSON.stringify([days, requests])).digest('hex');
}
