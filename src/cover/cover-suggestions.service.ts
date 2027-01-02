import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type CoverPoolPreference, type PrismaClient, type TeacherQualificationKind } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { rawKeyRefusal } from '../common/utils/prisma-errors';
import { requireSchoolId } from '../common/utils/request-context';
import { isoWeekday } from '../calendar/publish-days';
import { PrismaService } from '../database/prisma.service';
import { enterGrundschemaWrite } from '../publication/publish-mode';
import { dayOf, dutyRunsOn } from '../staffing/duty-dates';
import { changesDuringYear, postOfWeek } from '../staffing/employment-periods';
import { readsHr } from '../staffing/hr-visibility';
import { readHeldQualifications } from '../staffing/qualification-inheritance';
import { attendanceSpan, batchedQualificationSource, type QualificationSource } from '../staffing/staffing-enforcement';
import { toNioarigSpan, type GradeNumbering } from '../common/grade-numbering';
import { gradesParam } from '../staffing/staffing-checks';
import { targetMinutesPerWeek, yearTargetMinutesPerWeek, type LoadEmployment, type LoadPolicy } from '../staffing/teacher-load';
import { pairsStatement, toBoardItem, type BoardItem, type PairRow } from './cover-board';
import {
  asDay,
  dayBounds,
  dayDate,
  HOLDING,
  isoWeekOf,
  localDateOf,
  readCounter,
  readPersonDays,
  readWeekMinutes,
  schoolTimezone,
  strongestOn,
  termOf,
  type CounterRow,
  type DayRead,
  type QualificationRow,
} from './cover-context';
import { lockAbsent, lockCoverDay, lockLessonsTogether, lockTeachersTogether } from './cover-decisions';
import { rethrowCoverError } from './cover-errors';
import { loadDayStore } from './day-apply-store';
import { readSiteMap, travelBreaches, type PlacedLesson, type SiteMap } from '../common/site-travel';
import { compareRanked, poolTier, QUALIFICATION_POINTS, rankCandidate, type RankReason } from './cover-rank';
import {
  hardFindings,
  holdsTime,
  maskFindings,
  overlaps,
  prefersFree,
  toldFromPost,
  type CoverTarget,
  type PersonLesson,
  type RuleFinding,
} from './cover-rules';
import { COVER_RANGE, CoverService, emptyEffects, merge, naming, notAffected, unsaid, type NoticeReport } from './cover.service';
import { proposeDay, withGroupCount, type DayProposal, type ProposalDeps, type ProposalLesson } from './day-proposal';
import { addHeld, asWritten, countedAsWritten, datesFrom, heldBy, WEEK_PROPOSAL_CAP, type Held, type Taken, type WeekProposal } from './week-proposal';
import type { ApplyDto, ApplyWeekDto } from './dto/cover.dto';
import { LESSON_NOT_FOUND } from '../common/problems';

export const COVER_PROPOSAL_STALE = 'COVER_PROPOSAL_STALE';

/** A week's proposal reads a day at a time: as long as the preview of "Vikarie till markerade" is given. */
const WEEK_PROPOSAL_MS = 30_000;

export interface Candidate {
  userId: string;
  kind: 'STAFF' | 'POOL';
  score: number;
  qualificationKind: TeacherQualificationKind | null;
  reasons: RankReason[];
  counter: { weekLessons: number; termLessons: number };
  load: { weekMinutes: number; targetMinutes: number | null };
}

export interface CandidatesResponse {
  lessonId: string;
  candidates: Candidate[];
  /** Who was left out and by which hard rule; ABSENT says only that they are away. */
  excluded: { userId: string; codes: RuleFinding[] }[];
}

export interface LessonInfo {
  id: string;
  schoolId: string;
  date: string;
  startsAt: Date;
  endsAt: Date;
  subjectId: string;
  studentGroupId: string;
  extraGroupIds: string[];
  studentIds: string[];
  teacherIds: string[];
  roomId: string | null;
}

interface YearInfo {
  id: string;
  isActive: boolean;
  predecessorId: string | null;
  startDate: string;
  endDate: string;
  gradeNumbering: GradeNumbering;
}

/** Everything the ranking reads for a day's lessons, read once. */
interface RankContext {
  year: YearInfo | null;
  qualifications: QualificationRow[];
  spanOf: Map<string, { min: number; max: number } | null>;
  requirements: { teacherId: string | null; coTeacherId: string | null; studentGroupId: string; subjectId: string }[];
  mentors: { userId: string; studentGroupId: string | null }[];
  policy: { fullTimeTeachingMinutesPerWeek: number | null; overAllocationTolerancePercent: number };
  poolPreference: CoverPoolPreference;
  counter: Map<string, CounterRow>;
  weekMinutes: Map<string, number>;
  subjectName: Map<string, string>;
  groupName: Map<string, string>;
  /**
   * For a reader who may not see when and how a post changes (Roller i
   * skolan, readsHr): the year's target of each post that changes during the
   * year, which such a post is judged and stated by. Null for every other
   * reader, who is told the period in force that week.
   */
  yearTargets: Map<string, number | null> | null;
  /** The school's sites and the minutes between them (site-travel.ts); empty with no figure. */
  sites: SiteMap;
}

/**
 * SUGGESTIONS (cover-rules.ts filters, cover-rank.ts ranks) for one lesson,
 * "Fördela dagen" (day-proposal.ts) with its apply, and "Fördela veckan"
 * (week-proposal.ts), which is the same a day at a time. Admin only. Every
 * candidate is judged by the same rules; nothing here reads a reason.
 */
@Injectable()
export class CoverSuggestionsService {
  private readonly logger = new Logger(CoverSuggestionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cover: CoverService,
  ) {}

  async candidates(lessonId: string, user: AuthenticatedUser): Promise<CandidatesResponse> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const [lesson] = await this.readLessons(tx, [lessonId]);
      if (!lesson) throw new NotFoundException({ message: 'Lesson not found.', code: LESSON_NOT_FOUND });
      const timezone = await schoolTimezone(tx, schoolId);
      const year = await this.yearOf(tx, lesson.studentGroupId);
      const read = await readPersonDays(tx, {
        schoolId,
        date: lesson.date,
        timezone,
        academicYearId: year?.id ?? null,
        withPeriods: true,
        otherSchool: true,
      });
      const context = await this.rankContext(tx, user, schoolId, [lesson], lesson.date, year, read.employments);
      const target = targetOf(lesson);
      const candidates: Candidate[] = [];
      const excluded: CandidatesResponse['excluded'] = [];
      // Whom the post's deltid in days or limit for teaching in a row leaves
      // out: the verdict is a term of their post whether its figures are
      // shown or not (cover-rules.ts).
      const byPost: string[] = [];
      const showsHr = readsHr(user);
      for (const [userId, day] of [...read.days].sort(([a], [b]) => a.localeCompare(b))) {
        const findings = hardFindings(day, target);
        if (findings.length > 0) {
          excluded.push({ userId, codes: maskFindings(findings, showsHr) });
          if (toldFromPost(findings)) byPost.push(userId);
          continue;
        }
        candidates.push(this.candidateOf(lesson, userId, read, context, []));
      }
      const ranked = (c: Candidate) => ({ ...c, tier: poolTier(c.kind, context.poolPreference), counter: { week: c.counter.weekLessons } });
      candidates.sort((a, b) => compareRanked(ranked(a), ranked(b)));
      // Each candidate's week against their tjänst and their cover counter
      // (EMPLOYMENT), and whom their post's deltid in days or limit for
      // teaching in a row leaves out (EMPLOYMENT too, to a reader shown the
      // figures or not: "the post stops here" is the post's), and who is left
      // out as away (STAFF_ABSENCES, the code without the reason). The other
      // exclusions are the timetable's, the work rule's (which every member of
      // staff reads, the cap among them) and the pool's, not logged
      // (src/access-log/access-log.ts).
      await recordRead(tx, 'EMPLOYMENT', [...candidates.map((candidate) => candidate.userId), ...byPost], user.channel);
      await recordRead(
        tx,
        'STAFF_ABSENCES',
        excluded.filter((entry) => entry.codes.some((finding) => finding.code === 'ABSENT')).map((entry) => entry.userId),
        user.channel,
      );
      return { lessonId, candidates, excluded };
    });
  }

  /** The proposal for every open lesson of a day; writes nothing but its läslogg row. */
  async proposal(
    date: string,
    excludeUserIds: readonly string[],
    user: AuthenticatedUser,
  ): Promise<DayProposal & { date: string; basis: string }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const timezone = await schoolTimezone(tx, schoolId);
      const proposal = await this.propose(tx, user, schoolId, date, timezone, excludeUserIds);
      // Each proposed substitute's reasons carry their cover counter and their
      // week against their tjänst, as the candidates' do (EMPLOYMENT). The
      // absences are ids only: who is away is the board's, which records it.
      await recordRead(tx, 'EMPLOYMENT', proposal.items.map((item) => item.userId), user.channel);
      return { date, ...proposal, basis: await basisOf(tx, schoolId, date, timezone) };
    });
  }

  /**
   * The reviewed proposal, applied in ONE transaction: the day's lock, the
   * basis recomputed (409 COVER_PROPOSAL_STALE if anything it was built on
   * moved), every item re-checked against the hard rules with the earlier
   * items applied, then each decided as a board decision, read once for all
   * of them and written as sets (day-apply-store.ts), so that a day of two
   * hundred lessons is a fixed number of statements beside its notices.
   *
   * A press again after an answer that was lost finds the day moved by its own
   * decisions. Behind the same locks as the write, when EVERY item is already a
   * vikarie's decision of this person on that absence and lesson, it is
   * answered as done (`applied: 0`, `alreadyApplied`), not as stale.
   */
  async apply(date: string, dto: ApplyDto, user: AuthenticatedUser): Promise<{ applied: number; alreadyApplied?: number } & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const lessonIds = dto.items.map((item) => item.lessonId);
    const userIds = dto.items.map((item) => item.userId);
    const outcome = await this.cover.write(user, async (tx) => {
      await enterGrundschemaWrite(tx, schoolId);
      await lockCoverDay(tx, schoolId, date);
      const timezone = await schoolTimezone(tx, schoolId);
      const stale = (await basisOf(tx, schoolId, date, timezone)) !== dto.basis;
      await lockAbsent(tx, lessonIds, dto.items.map((item) => item.absenceId), userIds);
      await lockLessonsTogether(tx, lessonIds);
      await lockTeachersTogether(tx, userIds);
      if (stale) {
        if (await alreadyDecided(tx, dto.items, user.userId ?? null)) return { effects: emptyEffects(), already: dto.items.length };
        throw proposalStale();
      }

      const lessons = new Map((await this.readLessons(tx, lessonIds)).map((lesson) => [lesson.id, lesson]));
      const year = lessons.size > 0 ? await this.yearOf(tx, [...lessons.values()][0]!.studentGroupId) : null;
      const read = await readPersonDays(tx, {
        schoolId,
        date,
        timezone,
        academicYearId: year?.id ?? null,
        userIds: dto.items.map((item) => item.userId),
        otherSchool: true,
      });
      const given = new Map<string, PersonLesson[]>();
      for (const item of dto.items) {
        const lesson = lessons.get(item.lessonId);
        if (!lesson || lesson.date !== date) throw proposalStale(item.lessonId);
        takeRow(item, targetOf(lesson), read, given, () => proposalStale(item.lessonId));
      }

      const effects = await this.decideAll(tx, user, { schoolId, timezone, items: dto.items, lessons, reads: new Map([[date, read]]), yearId: year?.id ?? null });
      return { effects, already: 0 };
    }).catch((error: unknown) => this.nameWhatIsGone(error, dto, user));
    if (outcome.already > 0) {
      this.logger.log(`Cover day had been applied [date=${date}, items=${outcome.already}]`);
      return { applied: 0, alreadyApplied: outcome.already };
    }
    const report = await this.cover.afterCommit(user, outcome.effects);
    this.logger.log(`Cover day applied [date=${date}, items=${dto.items.length}]`);
    return { applied: dto.items.length, ...unsaid(report) };
  }

  /**
   * "Fördela veckan": the day's proposal for each day from today to Sunday, in
   * date order, each as though the days before had been written
   * (week-proposal.ts). A row with a question still out is left to whoever was
   * asked and listed apart, and they count as busy at its time: a yes would be
   * refused if the week had given them something else then. Writes nothing but
   * its läslogg row.
   */
  async weekProposal(date: string, excludeUserIds: readonly string[], user: AuthenticatedUser): Promise<WeekProposal> {
    const schoolId = requireSchoolId(user);
    const week = isoWeekOf(date);
    return this.prisma.withRls(
      user,
      async (tx) => {
        const timezone = await schoolTimezone(tx, schoolId);
        const now = this.cover.now();
        const answer: WeekProposal = { ...week, rows: 0, cap: WEEK_PROPOSAL_CAP, basis: [], items: [], unassigned: [], asked: [] };
        // A day that is over has nothing left to cover.
        const dates = datesFrom(week, localDateOf(now, timezone));
        if (dates.length === 0) return answer;
        const open = await this.openPairs(tx, schoolId, dates[0]!, week.to, timezone);
        const questions = await openQuestions(tx, open.map((item) => item.lessonId), now);
        const questionOf = (item: BoardItem) => questions.get(`${item.lessonId}:${item.absenceId}`);
        answer.asked = open
          .flatMap((item) => {
            const userIds = questionOf(item);
            return userIds ? [{ date: item.date, lessonId: item.lessonId, absenceId: item.absenceId, userIds }] : [];
          })
          .sort((a, b) => a.date.localeCompare(b.date) || a.lessonId.localeCompare(b.lessonId) || a.absenceId.localeCompare(b.absenceId));
        const free = open.filter((item) => !questionOf(item));
        answer.rows = free.length;
        if (free.length === 0 || free.length > WEEK_PROPOSAL_CAP) return answer;
        for (const day of dates) answer.basis.push({ date: day, basis: await basisOf(tx, schoolId, day, timezone) });

        const askedIds = answer.asked.map((entry) => entry.lessonId);
        const lessons = new Map(
          (await this.readLessons(tx, [...free.map((item) => item.lessonId), ...askedIds])).map((lesson) => [lesson.id, lesson]),
        );
        const busy = busyWithQuestions(answer.asked, lessons);
        // Every lesson's attendance from one read of the year's rosters, not one per lesson.
        const spans = batchedQualificationSource(
          tx,
          schoolId,
          [...lessons.values()].map((lesson) => ({
            subjectId: lesson.subjectId,
            groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
            studentIds: lesson.studentIds,
          })),
        );
        const excluded = new Set(excludeUserIds);
        const held = await this.readHeld(tx, schoolId, date, timezone);
        const reads = new Map<string, DayRead>();
        const picks = new Map<string, PersonLesson[]>();
        const taken: Taken[] = [];
        for (const day of [...new Set(free.map((item) => item.date))].sort()) {
          const theirs = free.filter((item) => item.date === day);
          const dayLessons = theirs.flatMap((item) => lessons.get(item.lessonId) ?? []);
          if (dayLessons.length === 0) continue;
          const year = await this.yearOf(tx, dayLessons[0]!.studentGroupId);
          reads.set(day, await readPersonDays(tx, { schoolId, date: day, timezone, academicYearId: year?.id ?? null, withPeriods: true, otherSchool: true }));
          const read = asWritten(reads, day, taken);
          const context = await this.rankContext(tx, user, schoolId, dayLessons, day, year, read.employments, spans);
          const counted = { ...context, ...countedAsWritten(context, taken, day, year) };
          const proposal = this.proposeFrom(theirs, lessons, read, counted, excluded, picks, held, busy, this.rowsAfter(free, lessons, day));
          for (const item of proposal.items) {
            const lesson = lessons.get(item.lessonId)!;
            const pair = theirs.find((row) => row.lessonId === item.lessonId && row.absenceId === item.absenceId)!;
            picks.set(item.userId, [...(picks.get(item.userId) ?? []), pickOf(targetOf(lesson))]);
            taken.push(takenBy(pair, lesson));
            addHeld(held, lesson.studentGroupId, item.userId, item.lessonId);
          }
          answer.items.push(...proposal.items.map((item) => ({ ...item, date: day })));
          answer.unassigned.push(...proposal.unassigned.map((item) => ({ ...item, date: day })));
        }
        // A row's count is what the school sees when every row is applied, later days' picks included.
        answer.items = answer.items.map((item) => {
          const theirs = new Set(held.get(lessons.get(item.lessonId)!.studentGroupId)?.get(item.userId));
          theirs.delete(item.lessonId);
          return { ...item, reasons: withGroupCount(item.reasons, theirs.size) };
        });
        await recordRead(tx, 'EMPLOYMENT', answer.items.map((item) => item.userId), user.channel);
        return answer;
      },
      { timeoutMs: WEEK_PROPOSAL_MS },
    );
  }

  /**
   * The week's reviewed proposal in ONE transaction, as the day's: every day
   * it looked at is locked, in date order, and the basis of each day with a
   * ticked row recomputed. One of those moved and nothing is written (409
   * COVER_PROPOSAL_STALE with `date`); a day nothing is written on refuses
   * nothing, and every row is tried by the rules whatever day it is. So is a
   * row a question has gone out about since (`date`), and a row that no longer
   * goes, alone or with an earlier day's, is named (`lessonId`, `date`). A press
   * again whose every row is already decided is answered as done.
   */
  async applyWeek(date: string, dto: ApplyWeekDto, user: AuthenticatedUser): Promise<{ applied: number; alreadyApplied?: number } & Partial<NoticeReport>> {
    const schoolId = requireSchoolId(user);
    const week = isoWeekOf(date);
    const claimed = [...dto.basis].sort((a, b) => a.date.localeCompare(b.date));
    if (new Set(claimed.map((day) => day.date)).size !== claimed.length || claimed.some((day) => day.date < week.from || day.date > week.to)) {
      throw new BadRequestException({ message: 'basis: en rad per dag i veckan.', code: COVER_RANGE });
    }
    const lessonIds = dto.items.map((item) => item.lessonId);
    const userIds = dto.items.map((item) => item.userId);
    const outcome = await this.cover.write(user, async (tx) => {
      await enterGrundschemaWrite(tx, schoolId);
      for (const day of claimed) await lockCoverDay(tx, schoolId, day.date);
      const timezone = await schoolTimezone(tx, schoolId);
      const ticked = new Set(
        ((await tx.calendarLesson.findMany({ where: { id: { in: lessonIds } }, select: { date: true } })) ?? []).map((row) => asDay(row.date)),
      );
      let moved: string | undefined;
      for (const day of claimed) {
        if (ticked.has(day.date) && (await basisOf(tx, schoolId, day.date, timezone)) !== day.basis) {
          moved = day.date;
          break;
        }
      }
      await lockAbsent(tx, lessonIds, dto.items.map((item) => item.absenceId), userIds);
      await lockLessonsTogether(tx, lessonIds);
      await lockTeachersTogether(tx, userIds);
      if (moved) {
        if (await alreadyDecided(tx, dto.items, user.userId ?? null)) return { effects: emptyEffects(), already: dto.items.length };
        throw proposalStale(undefined, moved);
      }

      const lessons = new Map((await this.readLessons(tx, lessonIds)).map((lesson) => [lesson.id, lesson]));
      const covered = new Set(claimed.map((day) => day.date));
      for (const item of dto.items) {
        if (!covered.has(lessons.get(item.lessonId)?.date ?? '')) throw proposalStale(item.lessonId);
      }
      // In the order the days are lived, so that of two rows that do not go together the later one is named.
      const items = [...dto.items].sort((a, b) => {
        const key = (item: (typeof dto.items)[number]) => `${lessons.get(item.lessonId)!.startsAt.toISOString()} ${item.lessonId} ${item.absenceId}`;
        return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
      });
      // A question sent since the proposal: whoever was asked may yet say yes, and the write would close it without a word.
      const questions = await openQuestions(tx, lessonIds, this.cover.now());
      const questioned = items.find((item) => questions.has(`${item.lessonId}:${item.absenceId}`));
      if (questioned) throw proposalStale(undefined, lessons.get(questioned.lessonId)!.date);
      const absent = new Map(
        (
          (await tx.teacherAbsence.findMany({
            where: { id: { in: [...new Set(items.map((item) => item.absenceId))] } },
            select: { id: true, userId: true },
          })) ?? []
        ).map((row) => [row.id, row.userId]),
      );
      const reads = new Map<string, DayRead>();
      const given = new Map<string, PersonLesson[]>();
      const taken: Taken[] = [];
      let yearId: string | null = null;
      for (const day of [...new Set(items.map((item) => lessons.get(item.lessonId)!.date))]) {
        const theirs = items.filter((item) => lessons.get(item.lessonId)!.date === day);
        const year = await this.yearOf(tx, lessons.get(theirs[0]!.lessonId)!.studentGroupId);
        yearId ??= year?.id ?? null;
        reads.set(day, await readPersonDays(tx, { schoolId, date: day, timezone, academicYearId: year?.id ?? null, userIds, otherSchool: true }));
        const read = asWritten(reads, day, taken);
        for (const item of theirs) {
          takeRow(item, targetOf(lessons.get(item.lessonId)!), read, given, () => proposalStale(item.lessonId, day));
        }
        for (const item of theirs) {
          const userId = absent.get(item.absenceId);
          const lesson = lessons.get(item.lessonId)!;
          if (userId) taken.push({ userId, lessonId: lesson.id, date: day, minutes: 0, asSubstitute: false });
        }
      }

      const effects = await this.decideAll(tx, user, { schoolId, timezone, items, lessons, reads, yearId });
      return { effects, already: 0 };
    }).catch((error: unknown) => this.nameWhatIsGone(error, dto, user));
    if (outcome.already > 0) {
      this.logger.log(`Cover week had been applied [from=${week.from}, items=${outcome.already}]`);
      return { applied: 0, alreadyApplied: outcome.already };
    }
    const report = await this.cover.afterCommit(user, outcome.effects);
    this.logger.log(`Cover week applied [from=${week.from}, items=${dto.items.length}]`);
    return { applied: dto.items.length, ...unsaid(report) };
  }

  /**
   * The rows of an apply, each decided as a board decision, read once for all
   * of them and written as sets (day-apply-store.ts), with their notices.
   */
  private async decideAll(
    tx: PrismaClient,
    user: AuthenticatedUser,
    input: {
      schoolId: string;
      timezone: string;
      items: ApplyDto['items'];
      lessons: ReadonlyMap<string, LessonInfo>;
      reads: ReadonlyMap<string, DayRead>;
      yearId: string | null;
    },
  ) {
    const { schoolId, timezone, items, lessons, reads, yearId } = input;
    const day = await loadDayStore(tx, { schoolId, timezone, user, items, days: reads, yearId });
    // Fördela dagen and Fördela veckan: each person is told once for the week, not once for each lesson.
    const all = { ...emptyEffects(), byWeek: true };
    for (const item of items) {
      try {
        merge(
          all,
          await this.cover.decideInTransaction(
            tx,
            { lessonId: item.lessonId, absenceId: item.absenceId, kind: 'SUBSTITUTE', substituteId: item.userId, expected: 'OPEN' },
            user,
            day.store,
          ),
        );
      } catch (error) {
        throw naming(error, item.lessonId);
      }
    }
    try {
      await day.flush();
    } catch (error) {
      // A reference to a row that is gone (a person or a lesson removed while the day was decided; an absence's removal waits for this write since lockAbsent) aborts the
      // transaction, so nothing can be read to name the lesson in it: the refusal is carried out and named after the rollback, below (g614 L-1).
      throw isKeyRefusal(error) ? new DayKeyRefused(error) : error;
    }
    await this.cover.tellWithin(tx, user, all);
    // Last before the commit: what has been withdrawn by now refuses the apply (everything above is rolled back).
    await refuseWithdrawn(tx, items, lessons, day.hadDecision);
    return all;
  }

  /**
   * What a reference to a row that is gone says, once the apply is rolled back (g614 L-1): the lesson of the first item whose absence no longer exists, as the
   * item-by-item path names it (404 COVER_NOT_AFFECTED, with the lesson), and not the bare 400 COVER_INVALID a foreign key gives. Any other failure, and a key that is
   * refused for another reason, goes out as the write would have sent it.
   */
  async nameWhatIsGone(error: unknown, dto: { items: ReadonlyArray<{ lessonId: string; absenceId: string }> }, user: AuthenticatedUser): Promise<never> {
    if (!(error instanceof DayKeyRefused)) throw error;
    const ids = [...new Set(dto.items.map((item) => item.absenceId))];
    const found = await this.prisma.withRls(user, (tx) => tx.teacherAbsence.findMany({ where: { id: { in: ids } }, select: { id: true } }));
    const have = new Set((found ?? []).map((row) => row.id));
    const gone = dto.items.find((item) => !have.has(item.absenceId));
    if (gone) throw naming(notAffected(), gone.lessonId);
    return rethrowCoverError(error.refusal);
  }

  // ---------------------------------------------------------------------

  private async propose(
    tx: PrismaClient,
    user: AuthenticatedUser,
    schoolId: string,
    date: string,
    timezone: string,
    excludeUserIds: readonly string[],
  ): Promise<DayProposal> {
    const open = await this.openPairs(tx, schoolId, date, date, timezone);
    if (open.length === 0) return { items: [], unassigned: [] };
    const lessons = new Map((await this.readLessons(tx, open.map((item) => item.lessonId))).map((lesson) => [lesson.id, lesson]));
    const year = await this.yearOf(tx, [...lessons.values()][0]!.studentGroupId);
    const read = await readPersonDays(tx, { schoolId, date, timezone, academicYearId: year?.id ?? null, withPeriods: true, otherSchool: true });
    const context = await this.rankContext(tx, user, schoolId, [...lessons.values()], date, year, read.employments);
    const held = await this.readHeld(tx, schoolId, date, timezone);
    return this.proposeFrom(open, lessons, read, context, new Set(excludeUserIds), new Map(), held, new Map());
  }

  /** The open, not yet held pairs of the dates that a proposal decides. */
  private async openPairs(tx: PrismaClient, schoolId: string, from: string, to: string, timezone: string): Promise<BoardItem[]> {
    const window = { winFrom: dayBounds(from, timezone).start, winTo: dayBounds(to, timezone).end };
    const rows = (await tx.$queryRaw<PairRow[]>(pairsStatement({ schoolId, kind: 'window', from, to, ...window }))) ?? [];
    const now = this.cover.now();
    return coveredTogether(rows.map((row) => toBoardItem(row, now)).filter((item) => item.status === 'OPEN' && !item.passed));
  }

  /**
   * Who stands as vikarie on which of each group's lessons in the week of `date` (the förtur, day-proposal.ts): the rows the cover counter counts, also one put
   * on a lesson from the calendar with no absence behind it.
   */
  private async readHeld(tx: PrismaClient, schoolId: string, date: string, timezone: string): Promise<Held> {
    const week = isoWeekOf(date);
    const rows =
      (await tx.calendarLessonTeacher.findMany({
        where: { role: 'SUBSTITUTE', calendarLesson: { schoolId, status: { in: HOLDING }, date: { gte: dayDate(week.from), lte: dayDate(week.to) } } },
        select: { teacherId: true, calendarLesson: { select: { id: true, studentGroupId: true, startsAt: true, endsAt: true } } },
      })) ?? [];
    if (rows.length === 0) return new Map();
    const away =
      (await tx.teacherAbsence.findMany({
        where: {
          schoolId,
          status: 'ACTIVE',
          userId: { in: [...new Set(rows.map((row) => row.teacherId))] },
          startsAt: { lt: dayBounds(week.to, timezone).end },
          endsAt: { gt: dayBounds(week.from, timezone).start },
        },
        select: { userId: true, startsAt: true, endsAt: true },
      })) ?? [];
    return heldBy(rows, away);
  }

  /** The rows of a week's proposal on the days after `day`, which its ranking counts ahead (day-proposal.ts). */
  private rowsAfter(free: readonly BoardItem[], lessons: ReadonlyMap<string, LessonInfo>, day: string): ProposalDeps['later'] {
    return free.flatMap((item) => {
      const lesson = item.date > day ? lessons.get(item.lessonId) : undefined;
      return lesson ? [{ lessonId: lesson.id, studentGroupId: lesson.studentGroupId }] : [];
    });
  }

  /** One day's proposal from what was read for it; `already` are the picks of the days before (none for a day alone), `later` a week's rows after it. */
  private proposeFrom(
    open: readonly BoardItem[],
    lessons: ReadonlyMap<string, LessonInfo>,
    read: DayRead,
    context: RankContext,
    excluded: ReadonlySet<string>,
    already: ReadonlyMap<string, readonly PersonLesson[]>,
    held: Held,
    busy: ReadonlyMap<string, readonly PersonLesson[]>,
    later?: ProposalDeps['later'],
  ): DayProposal {
    const candidates = [...read.days.keys()].filter((id) => !excluded.has(id)).sort();
    const proposalLessons: ProposalLesson[] = open.flatMap((item) => {
      const lesson = lessons.get(item.lessonId);
      return lesson
        ? [{ lessonId: lesson.id, absenceId: item.absenceId, studentGroupId: lesson.studentGroupId, target: targetOf(lesson), candidates }]
        : [];
    });
    return proposeDay(proposalLessons, {
      day: (userId) => read.days.get(userId),
      already: (userId) => already.get(userId) ?? [],
      busy: (userId) => busy.get(userId) ?? [],
      held: (studentGroupId, userId) => held.get(studentGroupId)?.get(userId) ?? [],
      later,
      score: (entry, userId, picked, ahead) => {
        const lesson = lessons.get(entry.lessonId)!;
        const candidate = this.candidateOf(lesson, userId, read, context, picked, ahead);
        return {
          score: candidate.score,
          reasons: candidate.reasons,
          week: candidate.counter.weekLessons,
          tier: poolTier(candidate.kind, context.poolPreference),
          level: candidate.qualificationKind ? QUALIFICATION_POINTS[candidate.qualificationKind] : 0,
        };
      },
    });
  }

  private candidateOf(
    lesson: LessonInfo,
    userId: string,
    read: DayRead,
    context: RankContext,
    picked: readonly PersonLesson[],
    /** Lessons still to come that the week counter counts as well (a week's proposal). */
    ahead = 0,
  ): Candidate {
    const day = read.days.get(userId)!;
    const target = targetOf(lesson);
    const span = context.spanOf.get(lesson.id) ?? null;
    // Judged in NIOARIG, as behörigheter are stated (grade-numbering.ts); the
    // reason still names the årskurser the lesson's year uses (`span`).
    const qualification = strongestOn(
      context.qualifications,
      userId,
      lesson.subjectId,
      toNioarigSpan(span, context.year?.gradeNumbering ?? 'NIOARIG'),
      dayDate(lesson.date),
    );
    const groups = new Set([lesson.studentGroupId, ...lesson.extraGroupIds]);
    const theirs = context.requirements.filter((row) => row.teacherId === userId || row.coTeacherId === userId);
    const lessonMinutes = Math.round((lesson.endsAt.getTime() - lesson.startsAt.getTime()) / 60_000);
    const dayLessons = [...day.lessons, ...picked].filter(
      (row) => holdsTime(row) && row.date === lesson.date && row.id !== lesson.id,
    );
    // Their own lesson then, cancelled: free and in the building — unless
    // it was cancelled for an activity, which they may be out with.
    const cancelledThen = day.lessons.filter(
      (row) => row.status === 'CANCELLED' && row.date === lesson.date && overlaps(row, target),
    );
    const released = cancelledThen.find((row) => row.cancelCause !== 'EVENT');
    const atEvent = cancelledThen.find((row) => row.cancelCause === 'EVENT');
    // The post the lesson's week is judged by: a period in force then, else
    // the post itself (postOfWeek, the load report's own week rule). For a
    // reader who may not see how a post changes, a changing post's year
    // target instead, as the load report states it: the period of the week
    // would give back when the post changes and its level then. (A post is
    // read only with its year, so every post with a period in force is in
    // yearTargets.)
    const post = read.employments.get(userId) ?? null;
    const employment = post ? postOfWeek(post, lesson.date, context.year) : null;
    const target_ = context.yearTargets?.has(userId)
      ? context.yearTargets.get(userId)!
      : targetMinutesPerWeek(employment, loadPolicyOf(context.policy));
    const counted = context.counter.get(userId);
    const pickedMinutes = picked.reduce((sum, row) => sum + (row.end - row.start) / 60_000, 0);
    const kind: 'STAFF' | 'POOL' = day.pool.member && !day.pool.hasEmployment ? 'POOL' : 'STAFF';
    // A pick on an earlier day of a week's proposal can lie in the term before.
    const term = termOf(lesson.date, context.year);
    const weekLessons = (counted?.weekLessons ?? 0) + picked.length + ahead;
    const termLessons = (counted?.termLessons ?? 0) + picked.filter((row) => row.date >= term.from && row.date <= term.to).length;
    const weekMinutes = Math.round((context.weekMinutes.get(userId) ?? 0) + pickedMinutes);
    const ranked = rankCandidate({
      userId,
      kind,
      qualification,
      teachesSubject: theirs.some((row) => row.subjectId === lesson.subjectId),
      teachesGroupSubject: theirs.some((row) => row.subjectId === lesson.subjectId && groups.has(row.studentGroupId)),
      teachesGroup: theirs.some((row) => groups.has(row.studentGroupId)),
      mentor: context.mentors.some((row) => row.userId === userId && row.studentGroupId !== null && groups.has(row.studentGroupId)),
      lesson: { start: target.start, end: target.end, minutes: lessonMinutes },
      dayLessons,
      releasedGroup: released ? (context.groupName.get(released.studentGroupId) ?? '') : null,
      eventGroup: atEvent ? (context.groupName.get(atEvent.studentGroupId) ?? '') : null,
      counter: { week: weekLessons, term: termLessons },
      load: { weekMinutes, target: target_, tolerancePercent: context.policy.overAllocationTolerancePercent },
      poolPreference: context.poolPreference,
      prefersFree: prefersFree(day, target),
      wishesFreeDay: day.preferredFreeDay === isoWeekday(lesson.date),
      // The walks the cover leaves too little time for, between the lesson
      // and the candidate's own before and after it that day (a pick of the
      // day's proposal among them). A reason, never a filter.
      travel: travelBreaches(context.sites, placed(target), dayLessons.map(placed)).map((breach) => ({
        from: context.sites.nameOf.get(breach.walk.fromSite) ?? '',
        to: context.sites.nameOf.get(breach.walk.toSite) ?? '',
        minutes: breach.walk.minutes,
        gap: breach.gap,
      })),
      names: {
        subject: context.subjectName.get(lesson.subjectId) ?? '',
        group: context.groupName.get(lesson.studentGroupId) ?? '',
        grades: span ? gradesParam(span) : null,
      },
    });
    return {
      userId,
      kind,
      score: ranked.score,
      qualificationKind: qualification,
      reasons: ranked.reasons,
      counter: { weekLessons, termLessons },
      load: { weekMinutes, targetMinutes: target_ },
    };
  }

  private async rankContext(
    tx: PrismaClient,
    user: AuthenticatedUser,
    schoolId: string,
    lessons: LessonInfo[],
    date: string,
    year: YearInfo | null,
    employments: ReadonlyMap<string, LoadEmployment>,
    /** The attendance of many lessons read once (a week's proposal); a day reads each lesson's as it always has. */
    spans?: QualificationSource,
  ): Promise<RankContext> {
    const subjectIds = [...new Set(lessons.map((lesson) => lesson.subjectId))];
    const groupIds = [...new Set(lessons.flatMap((lesson) => [lesson.studentGroupId, ...lesson.extraGroupIds]))];
    // With the derived rows of a lesson's subject that uses another's
    // behörighet (qualification-inheritance.ts): "SO WS" ranks the SO teachers.
    const qualifications: QualificationRow[] = await readHeldQualifications(tx, { subjectIds });
    const spanOf = new Map<string, { min: number; max: number } | null>();
    if (year && qualifications.length > 0) {
      for (const lesson of lessons) {
        const attendance = {
          academicYearId: year.id,
          groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
          studentIds: lesson.studentIds,
          rosters: { viewer: user, known: year },
        };
        spanOf.set(lesson.id, spans ? await spans.span(attendance) : await attendanceSpan(tx, attendance));
      }
    }
    const requirements = year
      ? ((await tx.teachingRequirement.findMany({
          where: { academicYearId: year.id },
          select: { teacherId: true, coTeacherId: true, studentGroupId: true, subjectId: true },
        })) ?? [])
      : [];
    // The class's mentor ON THE DAY: a mentorship that ends at the jullov
    // names nobody in March (duty-dates.ts).
    const mentors = year
      ? ((await tx.teacherDuty.findMany({
          where: { academicYearId: year.id, kind: 'MENTORSKAP', studentGroupId: { in: groupIds } },
          select: { userId: true, studentGroupId: true, validFrom: true, validTo: true },
        })) ?? [])
          .filter((duty) =>
            dutyRunsOn({ validFrom: dayOf(duty.validFrom ?? null), validTo: dayOf(duty.validTo ?? null) }, date),
          )
          .map((duty) => ({ userId: duty.userId, studentGroupId: duty.studentGroupId }))
      : [];
    const policy = await tx.staffingPolicy.findUnique({
      where: { schoolId },
      select: { fullTimeTeachingMinutesPerWeek: true, overAllocationTolerancePercent: true },
    });
    const shownPolicy = {
      fullTimeTeachingMinutesPerWeek: policy?.fullTimeTeachingMinutesPerWeek ?? null,
      overAllocationTolerancePercent: policy?.overAllocationTolerancePercent ?? 10,
    };
    const yearTargets = readsHr(user) ? null : await readYearTargets(tx, year, employments, loadPolicyOf(shownPolicy));
    const settings = await tx.coverSettings.findUnique({ where: { schoolId }, select: { poolPreference: true } });
    const counter = await readCounter(tx, schoolId, date, year, this.cover.now());
    const weekMinutes = await readWeekMinutes(tx, schoolId, date);
    const sites = await readSiteMap(tx, schoolId);
    const [subjects, groups] = await Promise.all([
      tx.subject.findMany({ where: { id: { in: subjectIds } }, select: { id: true, name: true } }),
      tx.studentGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true } }),
    ]);
    // A released lesson's class may be any class of the day.
    const releasedGroups = await tx.studentGroup.findMany({
      where: { calendarLessons: { some: { schoolId, date: dayDate(date), status: 'CANCELLED' } }, id: { notIn: groupIds } },
      select: { id: true, name: true },
    });
    return {
      year,
      qualifications,
      spanOf,
      requirements,
      mentors,
      policy: shownPolicy,
      poolPreference: settings?.poolPreference ?? 'NEUTRAL',
      counter,
      weekMinutes,
      subjectName: new Map((subjects ?? []).map((row) => [row.id, row.name])),
      groupName: new Map([...(groups ?? []), ...(releasedGroups ?? [])].map((row) => [row.id, row.name])),
      yearTargets,
      sites,
    };
  }

  async readLessons(tx: PrismaClient, ids: readonly string[]): Promise<LessonInfo[]> {
    if (ids.length === 0) return [];
    const rows =
      (await tx.calendarLesson.findMany({
        where: { id: { in: [...new Set(ids)] } },
        select: {
          id: true,
          schoolId: true,
          date: true,
          startsAt: true,
          endsAt: true,
          subjectId: true,
          studentGroupId: true,
          roomId: true,
          teachers: { select: { teacherId: true } },
          extraGroups: { select: { studentGroupId: true } },
          participants: { select: { studentId: true } },
        },
      })) ?? [];
    return rows.map((row) => ({
      id: row.id,
      schoolId: row.schoolId,
      date: asDay(row.date),
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      subjectId: row.subjectId,
      studentGroupId: row.studentGroupId,
      extraGroupIds: (row.extraGroups ?? []).map((entry) => entry.studentGroupId),
      studentIds: (row.participants ?? []).map((entry) => entry.studentId),
      teacherIds: (row.teachers ?? []).map((entry) => entry.teacherId),
      roomId: row.roomId ?? null,
    }));
  }

  /** The läsår of a class, with its flags (for the roster basis) and its dates (for the term). */
  async yearOf(tx: PrismaClient, studentGroupId: string): Promise<YearInfo | null> {
    const year = await tx.academicYear.findFirst({
      where: { studentGroups: { some: { id: studentGroupId } } },
      select: { id: true, isActive: true, predecessorId: true, startDate: true, endDate: true, gradeNumbering: true },
    });
    return year
      ? {
          id: year.id,
          isActive: year.isActive,
          predecessorId: year.predecessorId,
          startDate: asDay(year.startDate),
          endDate: asDay(year.endDate),
          gradeNumbering: year.gradeNumbering ?? 'NIOARIG',
        }
      : null;
  }
}

export function targetOf(lesson: LessonInfo): CoverTarget {
  return {
    id: lesson.id,
    date: lesson.date,
    start: lesson.startsAt.getTime(),
    end: lesson.endsAt.getTime(),
    teacherIds: lesson.teacherIds,
    roomId: lesson.roomId,
  };
}

export function pickOf(target: CoverTarget): PersonLesson {
  return {
    id: target.id,
    date: target.date,
    start: target.start,
    end: target.end,
    status: 'SCHEDULED',
    studentGroupId: '',
    subjectId: '',
    roomId: target.roomId ?? null,
  };
}

/** A lesson on the day as the walk between sites reads it: whole minutes (site-travel.ts). */
const placed = (row: { id: string; start: number; end: number; roomId?: string | null }): PlacedLesson => ({
  id: row.id,
  start: Math.round(row.start / 60_000),
  end: Math.round(row.end / 60_000),
  roomId: row.roomId ?? null,
});

/** A key the day's writes were refused for (23503, P2003): carried out of the transaction, which it aborts, to be named after the rollback. */
export class DayKeyRefused extends Error {
  constructor(readonly refusal: unknown) {
    super('The day\'s writes were refused by a key.');
  }
}

export function isKeyRefusal(error: unknown): boolean {
  return (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') || rawKeyRefusal(error) === 'FOREIGN_KEY';
}

/**
 * The absences again, after the writes: one withdrawn, or moved off the lesson, while the day was decided refuses the apply, as reading each item's
 * absence as it was decided did for the items still to come (the first such item in the proposal's order is named). A pair that had a decision when the
 * day was read is let through whatever the absence's time now is, as the board lets it be decided again (CoverService.readPair). It does not close the
 * whole race: a withdrawal that reads the absence's decisions before this commits and commits after it leaves them, as before; closing that needs a lock
 * the two do not share today.
 */
export async function refuseWithdrawn(
  tx: PrismaClient,
  items: ApplyDto['items'],
  lessons: ReadonlyMap<string, { startsAt: Date; endsAt: Date }>,
  hadDecision: (absenceId: string, lessonId: string) => boolean,
): Promise<void> {
  const live = new Map(
    (
      (await tx.teacherAbsence.findMany({
        where: { id: { in: [...new Set(items.map((item) => item.absenceId))] }, status: 'ACTIVE' },
        select: { id: true, startsAt: true, endsAt: true },
      })) ?? []
    ).map((row) => [row.id, row]),
  );
  const gone = items.find((item) => {
    const absence = live.get(item.absenceId);
    if (!absence) return true;
    const lesson = lessons.get(item.lessonId);
    return lesson !== undefined && !hadDecision(item.absenceId, item.lessonId) && !(absence.startsAt < lesson.endsAt && absence.endsAt > lesson.startsAt);
  });
  if (gone) throw naming(notAffected(), gone.lessonId);
}

/**
 * Whether every item is already a vikarie's decision of `userId`: that absence and lesson, given to THAT vikarie. A decision is found by
 * the three together: an item that names another person for a pair that is decided is not done (nobody put that person in).
 */
export async function alreadyDecided(
  tx: PrismaClient,
  items: ApplyDto['items'],
  userId: string | null,
): Promise<boolean> {
  if (items.length === 0) return false;
  const rows =
    (await tx.teacherAbsenceCover.findMany({
      where: {
        decision: 'SUBSTITUTE',
        decidedByUserId: userId,
        OR: items.map((item) => ({ absenceId: item.absenceId, calendarLessonId: item.lessonId, substituteId: item.userId })),
      },
      select: { absenceId: true, calendarLessonId: true, substituteId: true },
    })) ?? [];
  const found = new Set(rows.map((row) => `${row.absenceId}:${row.calendarLessonId}:${row.substituteId}`));
  return items.every((item) => found.has(`${item.absenceId}:${item.lessonId}:${item.userId}`));
}

export function proposalStale(lessonId?: string, date?: string): ConflictException {
  const params = { ...(lessonId ? { lessonId } : {}), ...(date ? { date } : {}) };
  return new ConflictException({
    message: 'Dagen har ändrats sedan förslaget gjordes. Gör ett nytt förslag.',
    code: COVER_PROPOSAL_STALE,
    ...(lessonId || date ? { params } : {}),
  });
}

/**
 * One row of an apply, checked again against the person's day with the rows
 * before it, and added to what they have been given. `refuse` says how a row
 * that no longer goes is named.
 */
function takeRow(
  item: ApplyDto['items'][number],
  target: CoverTarget,
  read: DayRead,
  given: Map<string, PersonLesson[]>,
  refuse: () => Error,
): void {
  const day = read.days.get(item.userId);
  if (!day) throw refuse();
  const earlier = given.get(item.userId) ?? [];
  // The rules skip the lesson's own id when they look for an overlap, so one
  // person on two pairs of one lesson is refused here.
  if (earlier.some((pick) => pick.id === target.id)) throw refuse();
  // The cap and the deltid in days are judged here as everything else: the
  // person's week read again under their lock, the earlier rows as picks. A
  // lesson put in on another day of the week since a day's proposal moves no
  // basis (basisOf hashes the day); it lands here.
  if (hardFindings(day, target, earlier).length > 0) throw refuse();
  given.set(item.userId, [...earlier, pickOf(target)]);
}

/** The lesson an accepted row takes from the absent teacher of its pair (week-proposal.ts). */
function takenBy(pair: BoardItem, lesson: LessonInfo): Taken {
  return {
    userId: pair.absentTeacherId,
    lessonId: lesson.id,
    date: lesson.date,
    minutes: Math.round((lesson.endsAt.getTime() - lesson.startsAt.getTime()) / 60_000),
    asSubstitute: pair.absentRole === 'SUBSTITUTE',
  };
}

/** The lessons each person is asked about and has not answered, once each: what they are busy with in a week's proposal. */
function busyWithQuestions(asked: WeekProposal['asked'], lessons: ReadonlyMap<string, LessonInfo>): Map<string, PersonLesson[]> {
  const busy = new Map<string, Map<string, PersonLesson>>();
  for (const entry of asked) {
    const lesson = lessons.get(entry.lessonId);
    if (!lesson) continue;
    for (const userId of entry.userIds) busy.set(userId, (busy.get(userId) ?? new Map()).set(lesson.id, pickOf(targetOf(lesson))));
  }
  return new Map([...busy].map(([userId, theirs]) => [userId, [...theirs.values()]]));
}

/** The pairs of these lessons with a question somebody has still not answered, by `lessonId:absenceId`: who is asked. */
async function openQuestions(tx: PrismaClient, lessonIds: readonly string[], now: Date): Promise<Map<string, string[]>> {
  const questions = new Map<string, string[]>();
  if (lessonIds.length === 0) return questions;
  const lines =
    (await tx.coverRequestLesson.findMany({
      where: { open: true, calendarLessonId: { in: [...new Set(lessonIds)] }, request: { status: 'OPEN', expiresAt: { gt: now } } },
      select: {
        absenceId: true,
        calendarLessonId: true,
        request: { select: { recipients: { where: { answer: 'PENDING' }, select: { userId: true } } } },
      },
    })) ?? [];
  for (const line of lines) {
    const userIds = line.request.recipients.map((recipient) => recipient.userId).sort();
    // A question everybody has said no to asks nobody: its row is distributed with the rest.
    if (userIds.length > 0) questions.set(`${line.calendarLessonId}:${line.absenceId}`, userIds);
  }
  return questions;
}

/**
 * The proposal's basis: sha256 over the canonical JSON of what it was built
 * on — the day's lessons with their teachers, the ACTIVE absences overlapping
 * the day (periods only), the day's PENDING/APPROVED bookings and the day's
 * decisions. Apply recomputes it under the day's lock (the Fas 4 pattern).
 */
export async function basisOf(tx: PrismaClient, schoolId: string, date: string, timezone: string): Promise<string> {
  const bounds = dayBounds(date, timezone);
  const lessons =
    (await tx.calendarLesson.findMany({
      where: { schoolId, date: dayDate(date) },
      select: { id: true, startsAt: true, endsAt: true, status: true, teachers: { select: { teacherId: true, role: true } } },
      orderBy: { id: 'asc' },
    })) ?? [];
  const absences =
    (await tx.teacherAbsence.findMany({
      where: { status: 'ACTIVE', startsAt: { lt: bounds.end }, endsAt: { gt: bounds.start } },
      select: { id: true, userId: true, startsAt: true, endsAt: true },
      orderBy: { id: 'asc' },
    })) ?? [];
  const bookings =
    (await tx.roomBooking.findMany({
      // externalBookingId: null — the basis counts the people a booking makes busy, and a day of an external hire makes nobody busy (Lokal).
      where: { status: { in: ['PENDING', 'APPROVED'] }, externalBookingId: null, startsAt: { lt: bounds.end }, endsAt: { gt: bounds.start } },
      select: { id: true, bookedById: true, startsAt: true, endsAt: true, status: true },
      orderBy: { id: 'asc' },
    })) ?? [];
  const decisions =
    (await tx.teacherAbsenceCover.findMany({
      where: { calendarLessonId: { in: lessons.map((lesson) => lesson.id) } },
      select: { id: true, absenceId: true, calendarLessonId: true, decision: true, substituteId: true },
      orderBy: { id: 'asc' },
    })) ?? [];
  const canonical = {
    lessons: lessons.map((lesson) => ({
      id: lesson.id,
      startsAt: lesson.startsAt.toISOString(),
      endsAt: lesson.endsAt.toISOString(),
      status: lesson.status,
      teachers: [...(lesson.teachers ?? [])]
        .map((t) => `${t.teacherId}:${t.role}`)
        .sort(),
    })),
    absences: absences.map((a) => [a.id, a.userId, a.startsAt.toISOString(), a.endsAt.toISOString()]),
    bookings: bookings.map((b) => [b.id, b.bookedById, b.startsAt.toISOString(), b.endsAt.toISOString(), b.status]),
    decisions: decisions.map((d) => [d.id, d.absenceId, d.calendarLessonId, d.decision, d.substituteId]),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * The open pairs a proposal covers, one decision each — less one case: a
 * substitute who is themself away (their own pair is OPEN) beside the stale
 * SUBSTITUTE decision of the absence they were covering. Covering their pair
 * replaces their row and moves that decision on to the new person
 * (recordAssignment), so the stale pair is covered by the same assignment;
 * proposing it as well would put a second vikarie on the lesson, or meet
 * COVER_STALE once the first item has covered it.
 */
export function coveredTogether<T extends { lessonId: string; absentTeacherId: string; decision: string | null; decisionStale: boolean; teachers: { teacherId: string; role: string }[] }>(
  open: readonly T[],
): T[] {
  return open.filter(
    (item) =>
      !(
        item.decisionStale &&
        item.decision === 'SUBSTITUTE' &&
        open.some(
          (other) =>
            other !== item &&
            other.lessonId === item.lessonId &&
            item.teachers.some((t) => t.teacherId === other.absentTeacherId && t.role === 'SUBSTITUTE'),
        )
      ),
  );
}

/** The load policy a candidate's target is read with: the school's two figures, the rest as the ranking has always read them. */
function loadPolicyOf(policy: RankContext['policy']): LoadPolicy {
  return {
    fullTimeTeachingMinutesPerWeek: policy.fullTimeTeachingMinutesPerWeek,
    overAllocationTolerancePercent: policy.overAllocationTolerancePercent,
    fullTimeRegulatedHoursPerYear: 1360,
    workDaysPerYear: 194,
    qualificationMode: 'WARN',
  };
}

/**
 * The year's target of each post that changes during the year, as the load
 * report states it (yearTargetMinutesPerWeek, its stretches weighted by
 * their teaching weeks over the year's breaks): what a reader without
 * HR-läs is told and judged by. No statement when no post changes.
 */
async function readYearTargets(
  tx: PrismaClient,
  year: YearInfo | null,
  employments: ReadonlyMap<string, LoadEmployment>,
  policy: LoadPolicy,
): Promise<Map<string, number | null>> {
  const targets = new Map<string, number | null>();
  if (!year) return targets;
  const bounds = { startDate: year.startDate, endDate: year.endDate };
  const changing = [...employments].filter(([, post]) => changesDuringYear(post, bounds));
  if (changing.length === 0) return targets;
  const breaks =
    (await tx.schoolBreak.findMany({
      where: { academicYearId: year.id },
      select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true },
    })) ?? [];
  const input = {
    year: bounds,
    closures: breaks.map((row) => ({
      startDate: asDay(row.startDate),
      endDate: asDay(row.endDate),
      minGradeLevel: row.minGradeLevel,
      maxGradeLevel: row.maxGradeLevel,
    })),
    requirements: [],
    duties: [],
    policy,
  };
  for (const [userId, post] of changing) targets.set(userId, yearTargetMinutesPerWeek(input, post));
  return targets;
}
