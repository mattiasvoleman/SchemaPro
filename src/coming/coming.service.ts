import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { profileWrites } from '../auth/admin-areas';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  COMING_DATE_INVALID,
  COMING_DATE_OUTSIDE_YEAR,
  COMING_DATE_PAST,
  COMING_DELETE_TOO_LATE,
  COMING_DETAILS_TOO_LONG,
  COMING_RANGE_INVALID,
  COMING_TASK_NOT_FOUND,
  COMING_TASK_NOT_YOURS,
  COMING_TASK_STALE,
  COMING_TITLE_INVALID,
  STUDENT_GROUP_NOT_FOUND,
  SUBJECT_NOT_FOUND,
} from '../common/problems';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { asDay, dayDate, isoWeekOf, localDateOf, schoolTimezone, shiftDay } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { isRealDay } from '../family/family-schedule.service';
import { assertRange } from '../lesson-log/lesson-log.service';
import { COMING_MAX_DAYS, laidExams, schoolToday } from './coming-reads';
import { comingWarning, weeklyLimit, type ComingWarning } from './coming-warning';
import {
  COMING_DETAILS_MAX,
  COMING_TITLE_MAX,
  type ComingKind,
  type ComingListQueryDto,
  type ComingWarningQueryDto,
  type CreateComingTaskDto,
  type PutComingSettingsDto,
  type UpdateComingTaskDto,
} from './dto/coming.dto';

/**
 * KOMMANDE PROV OCH INLÄMNINGAR (20270419090000), the staff's side.
 *
 * A test or a hand-in is kept by group, subject and date (ComingTasks), not by calendar lesson. Homework is not written here: it is the lesson log's text, with a date when the teacher says one
 * (LessonLogs.homeworkDueDate), and is listed beside the tasks. Laid exams are read through app.coming_exams. The pupils and guardians have their own door (family/family-coming.service.ts).
 *
 * Who may write is the database's: app.writes_coming_task(group, subject) for a teacher and an administrator who teaches, DRIFT for an administrator. This service asks first only to answer a
 * 403 that says why. A task is removed only the school day it was made (a mistake); after that the pupils may have planned around it, and it is called off instead.
 *
 * A write answers with the warning (coming-warning.ts) and whether the group lacks a lesson in the subject that day; neither stops anything, and nobody is told that a task was written.
 * Nothing here names a pupil, and nothing is written to the läslogg.
 */

export type ComingItemType = 'EXAM' | 'HAND_IN' | 'HOMEWORK' | 'PLANNED_EXAM';

export interface StaffComingItem {
  type: ComingItemType;
  /** The task's, the lesson's (homework) or the exam's. */
  id: string;
  date: string;
  groupIds: string[];
  groups: string[];
  subjectId: string;
  subject: string;
  subjectColor: string | null;
  /** A task's title or an exam's name; null for homework, whose text is `details`. */
  title: string | null;
  details: string | null;
  /** A laid exam's clock; null for the rest. */
  start: string | null;
  end: string | null;
  cancelled: boolean;
  /** A task the caller may change. */
  mayEdit: boolean;
  /** A task the caller may change and that was made today: it may still be removed. */
  mayRemove: boolean;
  /** Who wrote it last; null for an exam, and when that person is gone. */
  writtenBy: string | null;
  /** A task's, to send back as `basis`. */
  updatedAt: string | null;
}

export interface StaffComing {
  today: string;
  from: string;
  to: string;
  weeklyLimit: number | null;
  items: StaffComingItem[];
}

export interface ComingTaskView {
  id: string;
  groupId: string;
  subjectId: string;
  kind: ComingKind;
  title: string;
  details: string | null;
  dueDate: string;
  cancelled: boolean;
  writtenBy: string | null;
  updatedAt: string;
}

export interface ComingAdvice {
  warning: ComingWarning | null;
  /** The calendar reaches that week and the group has no lesson in the subject that day. */
  noLesson: boolean;
  /** The exams laid in the schedule for the group in the subject that day. A task about the same one would be listed and counted twice; nothing is merged. */
  plannedExams: { name: string; start: string; end: string }[];
}

export interface ComingTaskAnswer extends ComingAdvice {
  task: ComingTaskView;
}

/** The days a list reaches when the request names no end. */
const DEFAULT_DAYS = 28;

const PERSON = { select: { firstName: true, lastName: true } } as const;
const TASK_SELECT = {
  id: true,
  academicYearId: true,
  studentGroupId: true,
  subjectId: true,
  kind: true,
  title: true,
  details: true,
  dueDate: true,
  cancelledAt: true,
  createdAt: true,
  updatedAt: true,
  updatedBy: PERSON,
} satisfies Prisma.ComingTaskSelect;
type TaskRow = Prisma.ComingTaskGetPayload<{ select: typeof TASK_SELECT }>;

const nameOf = (person: { firstName: string; lastName: string } | null | undefined): string | null =>
  person ? `${person.firstName} ${person.lastName}`.trim() : null;

const trimmed = (value: string): string => value.replace(/\r\n?/g, '\n').replace(/^[ \t\n]+|[ \t\n]+$/g, '');

/** Characters, as char_length counts them: a code point each. */
const length = (value: string): number => [...value].length;

function titleOf(value: string): string {
  const title = trimmed(value);
  if (title === '' || /[\r\n]/.test(title) || length(title) > COMING_TITLE_MAX) {
    throw new BadRequestException({ message: `title: en rad, 1–${COMING_TITLE_MAX} tecken.`, code: COMING_TITLE_INVALID, params: { max: COMING_TITLE_MAX } });
  }
  return title;
}

function detailsOf(value: string | null | undefined): string | null {
  const details = value === null || value === undefined ? '' : trimmed(value);
  if (length(details) > COMING_DETAILS_MAX) {
    throw new BadRequestException({ message: `details: högst ${COMING_DETAILS_MAX} tecken.`, code: COMING_DETAILS_TOO_LONG, params: { max: COMING_DETAILS_MAX } });
  }
  return details === '' ? null : details;
}

function assertRealDay(value: string): void {
  if (!isRealDay(value)) throw new BadRequestException({ message: 'Ett datum som finns, ÅÅÅÅ-MM-DD.', code: COMING_DATE_INVALID });
}

const taskNotFound = () => new NotFoundException({ message: 'Uppgiften finns inte.', code: COMING_TASK_NOT_FOUND });

@Injectable()
export class ComingService {
  constructor(private readonly prisma: PrismaService) {}

  /** GET /coming: tasks, dated homework and laid exams of a range, of the school or of one group and its halves. */
  async list(query: ComingListQueryDto, user: AuthenticatedUser): Promise<StaffComing> {
    // No user id is asked for: the huvudman's reader has none and reads what a läsare reads (20261212090000).
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const timezone = await schoolTimezone(tx, schoolId);
      const today = await schoolToday(tx, timezone);
      const from = query.from ?? today;
      if (query.from !== undefined) assertRealDay(query.from);
      const to = query.to ?? shiftDay(from, DEFAULT_DAYS - 1);
      assertRange(from, to, COMING_MAX_DAYS, COMING_RANGE_INVALID);
      const dates = { gte: dayDate(from), lte: dayDate(to) };

      let groupIds: string[] | undefined;
      if (query.groupId !== undefined) {
        const groups = await tx.studentGroup.findMany({
          where: { schoolId, OR: [{ id: query.groupId }, { halfOfId: query.groupId }] },
          select: { id: true },
        });
        if (groups.length === 0) throw new NotFoundException({ message: 'Gruppen finns inte.', code: STUDENT_GROUP_NOT_FOUND });
        groupIds = groups.map((group) => group.id);
      }

      const tasks =
        (await tx.comingTask.findMany({
          where: { schoolId, dueDate: dates, ...(groupIds ? { studentGroupId: { in: groupIds } } : {}) },
          select: { ...TASK_SELECT, subject: { select: { name: true, color: true } }, studentGroup: { select: { name: true } } },
        })) ?? [];
      const logs =
        (await tx.lessonLog.findMany({
          where: {
            schoolId,
            homeworkDueDate: dates,
            ...(groupIds
              ? { calendarLesson: { OR: [{ studentGroupId: { in: groupIds } }, { extraGroups: { some: { studentGroupId: { in: groupIds } } } }] } }
              : {}),
          },
          select: {
            calendarLessonId: true,
            homework: true,
            homeworkDueDate: true,
            writtenBy: PERSON,
            calendarLesson: {
              select: {
                subjectId: true,
                studentGroupId: true,
                subject: { select: { name: true, color: true } },
                studentGroup: { select: { name: true } },
                extraGroups: { select: { studentGroupId: true, studentGroup: { select: { name: true } } } },
              },
            },
          },
        })) ?? [];
      const exams = (await laidExams(tx, from, to)).filter((exam) => !groupIds || exam.groupIds.some((id) => groupIds.includes(id)));

      const examGroups =
        exams.length === 0
          ? []
          : ((await tx.studentGroup.findMany({
              where: { id: { in: [...new Set(exams.flatMap((exam) => exam.groupIds))] } },
              select: { id: true, name: true },
            })) ?? []);
      const examSubjects =
        exams.length === 0
          ? []
          : ((await tx.subject.findMany({
              where: { id: { in: [...new Set(exams.map((exam) => exam.subjectId))] } },
              select: { id: true, name: true, color: true },
            })) ?? []);
      const groupName = new Map(examGroups.map((group) => [group.id, group.name]));
      const subjectOf = new Map(examSubjects.map((subject) => [subject.id, subject]));
      const mayEdit = await this.writes(tx, user, tasks);
      const inSwedish = new Intl.Collator('sv', { numeric: true }).compare;

      const items: StaffComingItem[] = [
        ...tasks.map((task) => ({
          type: task.kind as ComingKind,
          id: task.id,
          date: asDay(task.dueDate),
          groupIds: [task.studentGroupId],
          groups: [task.studentGroup.name],
          subjectId: task.subjectId,
          subject: task.subject.name,
          subjectColor: task.subject.color ?? null,
          title: task.title,
          details: task.details,
          start: null,
          end: null,
          cancelled: task.cancelledAt !== null,
          mayEdit: mayEdit(task.studentGroupId, task.subjectId),
          mayRemove: mayEdit(task.studentGroupId, task.subjectId) && localDateOf(task.createdAt, timezone) === today,
          writtenBy: nameOf(task.updatedBy),
          updatedAt: task.updatedAt.toISOString(),
        })),
        ...logs.map((log) => ({
          type: 'HOMEWORK' as const,
          id: log.calendarLessonId,
          date: asDay(log.homeworkDueDate!),
          groupIds: [log.calendarLesson.studentGroupId, ...log.calendarLesson.extraGroups.map((row) => row.studentGroupId)],
          groups: [log.calendarLesson.studentGroup.name, ...log.calendarLesson.extraGroups.map((row) => row.studentGroup.name)],
          subjectId: log.calendarLesson.subjectId,
          subject: log.calendarLesson.subject.name,
          subjectColor: log.calendarLesson.subject.color ?? null,
          title: null,
          details: log.homework,
          start: null,
          end: null,
          cancelled: false,
          mayEdit: false,
          mayRemove: false,
          writtenBy: nameOf(log.writtenBy),
          updatedAt: null,
        })),
        ...exams.map((exam) => ({
          type: 'PLANNED_EXAM' as const,
          id: exam.examId,
          date: exam.date,
          groupIds: exam.groupIds,
          groups: exam.groupIds.map((id) => groupName.get(id) ?? '').sort(inSwedish),
          subjectId: exam.subjectId,
          subject: subjectOf.get(exam.subjectId)?.name ?? '',
          subjectColor: subjectOf.get(exam.subjectId)?.color ?? null,
          title: exam.name,
          details: null,
          start: exam.start,
          end: exam.end,
          cancelled: false,
          mayEdit: false,
          mayRemove: false,
          writtenBy: null,
          updatedAt: null,
        })),
      ].sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          (a.start ?? '').localeCompare(b.start ?? '') ||
          inSwedish(a.groups[0] ?? '', b.groups[0] ?? '') ||
          inSwedish(a.subject, b.subject) ||
          inSwedish(a.title ?? '', b.title ?? '') ||
          a.id.localeCompare(b.id),
      );
      return { today, from, to, weeklyLimit: await weeklyLimit(tx, schoolId), items };
    });
  }

  /** GET /coming/warning: what a task of this group, subject and day would be told, before it is saved. */
  async advise(query: ComingWarningQueryDto, user: AuthenticatedUser): Promise<ComingAdvice> {
    const schoolId = requireSchoolId(user);
    assertRealDay(query.date);
    return this.prisma.withRls(user, async (tx) => {
      await this.groupAndSubject(tx, schoolId, query.groupId, query.subjectId);
      return this.advice(tx, schoolId, query.groupId, query.subjectId, query.date, query.taskId);
    });
  }

  async create(dto: CreateComingTaskDto, user: AuthenticatedUser): Promise<ComingTaskAnswer> {
    const schoolId = requireSchoolId(user);
    requireUserId(user);
    const title = titleOf(dto.title);
    const details = detailsOf(dto.details);
    assertRealDay(dto.dueDate);
    return this.prisma.withRls(user, async (tx) => {
      const group = await this.groupAndSubject(tx, schoolId, dto.groupId, dto.subjectId);
      await this.assertWrites(tx, user, dto.groupId, dto.subjectId);
      await this.assertDue(tx, schoolId, group.academicYearId, dto.dueDate);
      const row = await tx.comingTask.create({
        data: {
          schoolId,
          academicYearId: group.academicYearId,
          studentGroupId: dto.groupId,
          subjectId: dto.subjectId,
          kind: dto.kind,
          title,
          details,
          dueDate: dayDate(dto.dueDate),
        },
        select: TASK_SELECT,
      });
      return this.answer(tx, schoolId, row);
    });
  }

  async update(id: string, dto: UpdateComingTaskDto, user: AuthenticatedUser): Promise<ComingTaskAnswer> {
    const schoolId = requireSchoolId(user);
    requireUserId(user);
    const title = dto.title === undefined ? undefined : titleOf(dto.title);
    const details = dto.details === undefined ? undefined : detailsOf(dto.details);
    if (dto.dueDate !== undefined) assertRealDay(dto.dueDate);
    return this.prisma.withRls(user, async (tx) => {
      // One writer of a task at a time: the basis check and the write are then one step.
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ComingTask:${id}`}, 0))`);
      const row = await tx.comingTask.findFirst({ where: { id, schoolId }, select: TASK_SELECT });
      if (!row) throw taskNotFound();
      await this.assertWrites(tx, user, row.studentGroupId, row.subjectId);
      if (typeof dto.basis === 'string' && row.updatedAt.getTime() !== Date.parse(dto.basis)) {
        throw new ConflictException({ message: 'Någon annan har ändrat uppgiften sedan du öppnade den.', code: COMING_TASK_STALE });
      }
      const moved = dto.dueDate !== undefined && dto.dueDate !== asDay(row.dueDate);
      if (moved) await this.assertDue(tx, schoolId, row.academicYearId, dto.dueDate!);
      const cancelledAt = dto.cancelled === undefined ? undefined : dto.cancelled ? (row.cancelledAt ?? new Date()) : null;
      const updated = await tx.comingTask.update({
        where: { id },
        data: {
          ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(details !== undefined ? { details } : {}),
          ...(moved ? { dueDate: dayDate(dto.dueDate!) } : {}),
          ...(cancelledAt !== undefined ? { cancelledAt } : {}),
        },
        select: TASK_SELECT,
      });
      return this.answer(tx, schoolId, updated);
    });
  }

  async remove(id: string, user: AuthenticatedUser): Promise<void> {
    const schoolId = requireSchoolId(user);
    requireUserId(user);
    await this.prisma.withRls(user, async (tx) => {
      const row = await tx.comingTask.findFirst({ where: { id, schoolId }, select: TASK_SELECT });
      if (!row) throw taskNotFound();
      await this.assertWrites(tx, user, row.studentGroupId, row.subjectId);
      const timezone = await schoolTimezone(tx, schoolId);
      if (localDateOf(row.createdAt, timezone) !== (await schoolToday(tx, timezone))) {
        throw new ConflictException({
          message: 'En uppgift tas bara bort samma dag som den lades in. Markera den som utgången i stället.',
          code: COMING_DELETE_TOO_LATE,
        });
      }
      await tx.comingTask.delete({ where: { id } });
    });
  }

  async settings(user: AuthenticatedUser): Promise<{ weeklyLimit: number | null }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => ({ weeklyLimit: await weeklyLimit(tx, schoolId) }));
  }

  async saveSettings(dto: PutComingSettingsDto, user: AuthenticatedUser): Promise<{ weeklyLimit: number | null }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      await tx.comingTaskSettings.upsert({
        where: { schoolId },
        create: { schoolId, weeklyLimit: dto.weeklyLimit },
        update: { weeklyLimit: dto.weeklyLimit },
      });
      return { weeklyLimit: dto.weeklyLimit };
    });
  }

  /**
   * Which of these (group, subject) pairs the caller writes. An administrator who writes DRIFT writes all; a teacher, and an administrator who teaches, what app.coming_pairs_written answers,
   * asked once for all the pairs.
   */
  private async writes(
    tx: PrismaClient,
    user: AuthenticatedUser,
    rows: readonly { studentGroupId: string; subjectId: string }[],
  ): Promise<(groupId: string, subjectId: string) => boolean> {
    if (user.role === Role.SCHOOL_ADMIN && profileWrites(user.adminProfile, 'DRIFT')) return () => true;
    const pairs = [...new Map(rows.map((row) => [`${row.studentGroupId} ${row.subjectId}`, row])).values()];
    if (pairs.length === 0) return () => false;
    const groups = pairs.map((pair) => pair.studentGroupId);
    const subjects = pairs.map((pair) => pair.subjectId);
    const answers =
      (await tx.$queryRaw<{ groupId: string; subjectId: string }[]>(Prisma.sql`
        SELECT "groupId"::text AS "groupId", "subjectId"::text AS "subjectId"
          FROM app.coming_pairs_written(${groups}::uuid[], ${subjects}::uuid[])`)) ?? [];
    const may = new Set(answers.map((answer) => `${answer.groupId} ${answer.subjectId}`));
    return (groupId, subjectId) => may.has(`${groupId} ${subjectId}`);
  }

  private async assertWrites(tx: PrismaClient, user: AuthenticatedUser, studentGroupId: string, subjectId: string): Promise<void> {
    const may = await this.writes(tx, user, [{ studentGroupId, subjectId }]);
    if (!may(studentGroupId, subjectId)) {
      throw new ForbiddenException({
        message: 'Prov och inlämningar läggs in av den som undervisar gruppen i ämnet, av klassläraren eller av en administratör.',
        code: COMING_TASK_NOT_YOURS,
      });
    }
  }

  private async groupAndSubject(tx: PrismaClient, schoolId: string, groupId: string, subjectId: string): Promise<{ academicYearId: string }> {
    const group = await tx.studentGroup.findFirst({ where: { id: groupId, schoolId }, select: { academicYearId: true } });
    if (!group) throw new NotFoundException({ message: 'Gruppen finns inte.', code: STUDENT_GROUP_NOT_FOUND });
    const subject = await tx.subject.findFirst({ where: { id: subjectId, schoolId }, select: { id: true } });
    if (!subject) throw new NotFoundException({ message: 'Ämnet finns inte.', code: SUBJECT_NOT_FOUND });
    return group;
  }

  /** A new or moved date lies within the group's läsår and is not before today. */
  private async assertDue(tx: PrismaClient, schoolId: string, academicYearId: string, date: string): Promise<void> {
    const year = await tx.academicYear.findFirst({ where: { id: academicYearId, schoolId }, select: { startDate: true, endDate: true } });
    if (year) {
      const start = asDay(year.startDate);
      const end = asDay(year.endDate);
      if (date < start || date > end) {
        throw new BadRequestException({
          message: `Datumet ska ligga inom läsåret, ${start} till ${end}.`,
          code: COMING_DATE_OUTSIDE_YEAR,
          params: { start, end },
        });
      }
    }
    const today = await schoolToday(tx, await schoolTimezone(tx, schoolId));
    if (date < today) {
      throw new BadRequestException({ message: `Datumet kan inte vara före i dag, ${today}.`, code: COMING_DATE_PAST, params: { today } });
    }
  }

  private async advice(
    tx: PrismaClient,
    schoolId: string,
    groupId: string,
    subjectId: string,
    date: string,
    taskId?: string,
  ): Promise<ComingAdvice> {
    const groupIds = await this.relatedGroups(tx, schoolId, groupId);
    const warning = await comingWarning(tx, { schoolId, groupId, subjectId, date, ...(taskId ? { taskId } : {}) });
    const exams = await laidExams(tx, date, date);
    return {
      warning,
      noLesson: await this.noLesson(tx, schoolId, groupIds, subjectId, date),
      plannedExams: exams
        .filter((exam) => exam.subjectId === subjectId && exam.groupIds.some((id) => groupIds.includes(id)))
        .map(({ name, start, end }) => ({ name, start, end })),
    };
  }

  /** The group, its class when it is a half, and its halves: whose lessons and exams its pupils sit. */
  private async relatedGroups(tx: PrismaClient, schoolId: string, groupId: string): Promise<string[]> {
    const own = await tx.studentGroup.findFirst({ where: { id: groupId, schoolId }, select: { halfOfId: true } });
    const related = await tx.studentGroup.findMany({
      where: { schoolId, OR: [{ id: groupId }, { halfOfId: groupId }, ...(own?.halfOfId ? [{ id: own.halfOfId }] : [])] },
      select: { id: true },
    });
    return related.map((group) => group.id);
  }

  /** The related groups' lessons of that week. A week with none at all says nothing: the calendar is not published that far. */
  private async noLesson(tx: PrismaClient, schoolId: string, ids: string[], subjectId: string, date: string): Promise<boolean> {
    const week = isoWeekOf(date);
    const lessons = await tx.calendarLesson.findMany({
      where: {
        schoolId,
        date: { gte: dayDate(week.from), lte: dayDate(week.to) },
        status: { not: 'CANCELLED' },
        OR: [{ studentGroupId: { in: ids } }, { extraGroups: { some: { studentGroupId: { in: ids } } } }],
      },
      select: { date: true, subjectId: true },
    });
    if (lessons.length === 0) return false;
    return !lessons.some((lesson) => lesson.subjectId === subjectId && asDay(lesson.date) === date);
  }

  private async answer(tx: PrismaClient, schoolId: string, row: TaskRow): Promise<ComingTaskAnswer> {
    const date = asDay(row.dueDate);
    const advice =
      row.cancelledAt === null
        ? await this.advice(tx, schoolId, row.studentGroupId, row.subjectId, date, row.id)
        : { warning: null, noLesson: false, plannedExams: [] };
    return {
      task: {
        id: row.id,
        groupId: row.studentGroupId,
        subjectId: row.subjectId,
        kind: row.kind as ComingKind,
        title: row.title,
        details: row.details,
        dueDate: date,
        cancelled: row.cancelledAt !== null,
        writtenBy: nameOf(row.updatedBy),
        updatedAt: row.updatedAt.toISOString(),
      },
      ...advice,
    };
  }
}
