import { BadRequestException, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { COMING_MAX_DAYS, laidExams, schoolToday } from '../coming/coming-reads';
import type { FamilyComingQueryDto } from '../coming/dto/coming.dto';
import { COMING_DATE_INVALID, COMING_RANGE_INVALID } from '../common/problems';
import { keptByOf, leavesLesson } from '../common/replacing-groups';
import { requireSchoolId } from '../common/utils/request-context';
import { asDay, dayDate, schoolTimezone, shiftDay } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { childFacts, childLessonsAmong, isRealDay, studentNotFound, type ChildFacts } from './family-schedule.service';

/**
 * KOMMANDE, as the family sees it: GET /api/v1/family/coming for a GUARDIAN (their own children), a STUDENT (themselves) and the SCHOOL_ADMIN.
 *
 * One child's tests and hand-ins (ComingTasks), dated homework (LessonLogs) and laid exams (app.coming_exams), from today on. The database bounds what a family reads at all
 * (coming_tasks_family_select, and the function's own filter); this adds the per-child split and, for homework, the same answer the week gives to whose a lesson is
 * (childLessonsAmong). A replaced pupil is not shown the class's work in the subject.
 *
 * A pupil of age: the guardian is answered nothing but `ofAge`, so that the page can say why; the pupil's own page lists it. No teacher and no other pupil is named. Recorded as the week is
 * (SCHEDULE).
 */

/** How far ahead a list reaches when the request names no end. */
export const DEFAULT_DAYS = 56;

export type FamilyComingType = 'EXAM' | 'HAND_IN' | 'HOMEWORK' | 'PLANNED_EXAM';

export interface FamilyComingItem {
  type: FamilyComingType;
  /** The task's, the lesson's (homework) or the exam's. */
  id: string;
  date: string;
  subjectId: string;
  subject: string;
  subjectColor: string | null;
  /** A task's title or an exam's name; null for homework, whose text is `details`. */
  title: string | null;
  details: string | null;
  start: string | null;
  end: string | null;
  /** Utgår: still listed until its date. */
  cancelled: boolean;
}

export interface FamilyComing {
  student: { id: string; firstName: string };
  today: string;
  from: string;
  to: string;
  /** A guardian of a pupil of age: nothing is listed. */
  ofAge: boolean;
  items: FamilyComingItem[];
}

@Injectable()
export class FamilyComingService {
  constructor(private readonly prisma: PrismaService) {}

  async coming(query: FamilyComingQueryDto, user: AuthenticatedUser): Promise<FamilyComing> {
    const schoolId = requireSchoolId(user);
    for (const day of [query.from, query.to]) {
      if (day !== undefined && !isRealDay(day)) {
        throw new BadRequestException({ message: 'Ett datum som finns, ÅÅÅÅ-MM-DD.', code: COMING_DATE_INVALID });
      }
    }
    // A pupil asks about themselves alone: any other id is the same 404 as a stranger's, before anything is read.
    if (user.role === Role.STUDENT && query.studentId !== user.userId) throw studentNotFound();
    return this.prisma.withRls(user, async (tx) => {
      const child = await tx.user.findFirst({
        where: { id: query.studentId, role: 'STUDENT', isActive: true },
        select: { id: true, firstName: true, studentGroupId: true },
      });
      if (!child) throw studentNotFound();

      const today = await schoolToday(tx, await schoolTimezone(tx, schoolId));
      // Kommande looks forward: nothing before today, whatever was asked.
      const from = query.from !== undefined && query.from > today ? query.from : today;
      const to = query.to ?? shiftDay(from, DEFAULT_DAYS - 1);
      if (to >= from && shiftDay(from, COMING_MAX_DAYS - 1) < to) {
        throw new BadRequestException({ message: `Högst ${COMING_MAX_DAYS} dagar åt gången.`, code: COMING_RANGE_INVALID });
      }
      const answer = { student: { id: child.id, firstName: child.firstName }, today, from, to };

      if (user.role === Role.GUARDIAN) {
        const adults = await tx.$queryRaw<{ ids: string[] }[]>`SELECT app.current_guardian_adult_child_ids()::text[] AS "ids"`;
        if (adults?.[0]?.ids.includes(child.id)) return { ...answer, ofAge: true, items: [] };
      }
      if (to < from) return { ...answer, ofAge: false, items: [] };

      const facts = await childFacts(tx, child);
      const items = [
        ...(await this.tasks(tx, schoolId, facts, from, to)),
        ...(await this.homework(tx, schoolId, child.id, facts, from, to)),
        ...(await this.exams(tx, facts, from, to)),
      ];
      const inSwedish = new Intl.Collator('sv', { numeric: true }).compare;
      items.sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          (a.start ?? '').localeCompare(b.start ?? '') ||
          inSwedish(a.subject, b.subject) ||
          inSwedish(a.title ?? '', b.title ?? '') ||
          a.id.localeCompare(b.id),
      );
      await recordRead(tx, 'SCHEDULE', [child.id], user.channel);
      return { ...answer, ofAge: false, items };
    });
  }

  /** Whether the child is replaced out of the work of a group in a subject, by the calendar's rule. */
  private replaced(facts: ChildFacts, subjectId: string, groupIds: string[], academicYearId?: string): boolean {
    const year = academicYearId ?? facts.yearOf.get(groupIds[0]!);
    const keptBy = keptByOf(facts.childGroupById.get(groupIds[0]!));
    return leavesLesson(
      facts.replacements,
      { subjectId, groupIds, ...(year === undefined ? {} : { academicYearId: year }), ...(keptBy === undefined ? {} : { keptBy }) },
      false,
      facts.teaching,
    );
  }

  private async tasks(tx: PrismaClient, schoolId: string, facts: ChildFacts, from: string, to: string): Promise<FamilyComingItem[]> {
    if (facts.groups.length === 0) return [];
    const rows =
      (await tx.comingTask.findMany({
        where: { schoolId, studentGroupId: { in: facts.groups }, dueDate: { gte: dayDate(from), lte: dayDate(to) } },
        select: {
          id: true,
          kind: true,
          title: true,
          details: true,
          dueDate: true,
          cancelledAt: true,
          subjectId: true,
          studentGroupId: true,
          academicYearId: true,
          subject: { select: { name: true, color: true } },
        },
      })) ?? [];
    return rows
      .filter((row) => !this.replaced(facts, row.subjectId, [row.studentGroupId], row.academicYearId))
      .map((row) => ({
        type: row.kind as 'EXAM' | 'HAND_IN',
        id: row.id,
        date: asDay(row.dueDate),
        subjectId: row.subjectId,
        subject: row.subject.name,
        subjectColor: row.subject.color ?? null,
        title: row.title,
        details: row.details,
        start: null,
        end: null,
        cancelled: row.cancelledAt !== null,
      }));
  }

  private async homework(
    tx: PrismaClient,
    schoolId: string,
    childId: string,
    facts: ChildFacts,
    from: string,
    to: string,
  ): Promise<FamilyComingItem[]> {
    const logs =
      (await tx.lessonLog.findMany({
        where: {
          schoolId,
          homeworkDueDate: { gte: dayDate(from), lte: dayDate(to) },
          calendarLesson: {
            OR: [
              ...(facts.groups.length > 0
                ? [{ studentGroupId: { in: facts.groups } }, { extraGroups: { some: { studentGroupId: { in: facts.groups } } } }]
                : []),
              { participants: { some: { studentId: childId } } },
            ],
          },
        },
        select: { calendarLessonId: true, homework: true, homeworkDueDate: true, calendarLesson: { select: { date: true } } },
      })) ?? [];
    if (logs.length === 0) return [];
    // The lessons lie before their homework's date: the class history and the läsår are asked for the days of the lessons themselves.
    const days = logs.map((log) => asDay(log.calendarLesson.date)).sort();
    const { rows } = await childLessonsAmong(tx, schoolId, childId, facts, days[0]!, days.at(-1)!, {
      id: { in: logs.map((log) => log.calendarLessonId) },
    });
    const lessonOf = new Map(rows.map((row) => [row.id, row]));
    return logs.flatMap((log) => {
      const lesson = lessonOf.get(log.calendarLessonId);
      if (!lesson) return [];
      return [
        {
          type: 'HOMEWORK' as const,
          id: lesson.id,
          date: asDay(log.homeworkDueDate!),
          subjectId: lesson.subjectId,
          subject: lesson.subject.name,
          subjectColor: lesson.subject.color ?? null,
          title: null,
          details: log.homework,
          start: null,
          end: null,
          cancelled: false,
        },
      ];
    });
  }

  private async exams(tx: PrismaClient, facts: ChildFacts, from: string, to: string): Promise<FamilyComingItem[]> {
    if (facts.groups.length === 0) return [];
    // The function answers for all the caller's pupils: this child's groups are picked here.
    const mine = (await laidExams(tx, from, to)).filter((exam) =>
      exam.groupIds.some((id) => facts.groups.includes(id) && !this.replaced(facts, exam.subjectId, [id])),
    );
    if (mine.length === 0) return [];
    const subjects =
      (await tx.subject.findMany({
        where: { id: { in: [...new Set(mine.map((exam) => exam.subjectId))] } },
        select: { id: true, name: true, color: true },
      })) ?? [];
    const subjectOf = new Map(subjects.map((subject) => [subject.id, subject]));
    return mine.map((exam) => ({
      type: 'PLANNED_EXAM' as const,
      id: exam.examId,
      date: exam.date,
      subjectId: exam.subjectId,
      subject: subjectOf.get(exam.subjectId)?.name ?? '',
      subjectColor: subjectOf.get(exam.subjectId)?.color ?? null,
      title: exam.name,
      details: null,
      start: exam.start,
      end: exam.end,
      cancelled: false,
    }));
  }
}
