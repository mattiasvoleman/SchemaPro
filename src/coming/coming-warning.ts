import type { PrismaClient } from '@prisma/client';
import { rostersOf, type RosterScope } from '../calendar/lesson-roster';
import { dayDate, asDay, isoWeekOf } from '../cover/cover-context';
import { isoWeekLabel } from '../family/family-schedule.service';
import { laidExams } from './coming-reads';
import type { ComingKind } from './dto/coming.dto';

/**
 * THE WARNING (U1): a pupil of the group would have more tests and hand-ins in the week than the school's limit.
 *
 * Counted per pupil: the task in hand, every other task that is not called off and every laid exam of that ISO week, in any of the pupil's groups. Homework is not counted. Who attends a
 * group's test is who attends its lesson in the subject (calendar/lesson-roster.ts), so a pupil in SvA is not counted for the class's svenska. It never stops a write, it names no pupil,
 * and nobody is told of it.
 */

export const DEFAULT_WEEKLY_LIMIT = 3;

export interface ComingWarningItem {
  date: string;
  kind: ComingKind | 'PLANNED_EXAM';
  subject: string;
  group: string;
  title: string;
}

export interface ComingWarning {
  limit: number;
  week: { from: string; to: string; isoWeek: string };
  /** How many pupils of the group would be over the limit. */
  pupils: number;
  /** The most any of them would have, the task in hand included. */
  most: number;
  /** What the week already holds for those pupils. */
  items: ComingWarningItem[];
}

export interface WarningAsk {
  schoolId: string;
  groupId: string;
  subjectId: string;
  date: string;
  /** The task in hand, when it is already a row: it is counted once, as the one in hand. */
  taskId?: string;
}

export async function weeklyLimit(tx: PrismaClient, schoolId: string): Promise<number | null> {
  const row = await tx.comingTaskSettings.findUnique({ where: { schoolId }, select: { weeklyLimit: true } });
  return row ? row.weeklyLimit : DEFAULT_WEEKLY_LIMIT;
}

export async function comingWarning(tx: PrismaClient, ask: WarningAsk): Promise<ComingWarning | null> {
  const limit = await weeklyLimit(tx, ask.schoolId);
  if (limit === null) return null;
  const week = isoWeekOf(ask.date);

  const tasks =
    (await tx.comingTask.findMany({
      where: {
        schoolId: ask.schoolId,
        cancelledAt: null,
        dueDate: { gte: dayDate(week.from), lte: dayDate(week.to) },
        ...(ask.taskId ? { id: { not: ask.taskId } } : {}),
      },
      select: {
        kind: true,
        title: true,
        dueDate: true,
        subjectId: true,
        studentGroupId: true,
        subject: { select: { name: true } },
        studentGroup: { select: { name: true } },
      },
      orderBy: [{ dueDate: 'asc' }, { title: 'asc' }, { id: 'asc' }],
    })) ?? [];
  const exams = await laidExams(tx, week.from, week.to);
  // No pupil can be over the limit with what there is: no roster is read.
  if (tasks.length + exams.length + 1 <= limit) return null;

  const [targets] = await rostersOf(tx, [{ subjectId: ask.subjectId, groupIds: [ask.groupId], participantIds: [] }], { pupils: 'ACTIVE' });
  if (!targets || targets.size === 0) return null;
  const scopes: RosterScope[] = [
    ...tasks.map((task) => ({ subjectId: task.subjectId, groupIds: [task.studentGroupId], participantIds: [] })),
    ...exams.map((exam) => ({ subjectId: exam.subjectId, groupIds: exam.groupIds, participantIds: [] })),
  ];
  const rosters = await rostersOf(tx, scopes, { pupils: 'ACTIVE', among: [...targets] });

  const load = new Map<string, number>([...targets].map((pupil) => [pupil, 1]));
  for (const roster of rosters) for (const pupil of roster) load.set(pupil, (load.get(pupil) ?? 1) + 1);
  const over = [...load].filter(([, count]) => count > limit);
  if (over.length === 0) return null;
  const overIds = new Set(over.map(([pupil]) => pupil));
  const reaches = (index: number) => [...rosters[index]!].some((pupil) => overIds.has(pupil));

  const examGroupIds = [...new Set(exams.flatMap((exam) => exam.groupIds))];
  const examSubjectIds = [...new Set(exams.map((exam) => exam.subjectId))];
  const [groups, subjects] = exams.length
    ? await Promise.all([
        tx.studentGroup.findMany({ where: { id: { in: examGroupIds } }, select: { id: true, name: true } }),
        tx.subject.findMany({ where: { id: { in: examSubjectIds } }, select: { id: true, name: true } }),
      ])
    : [[], []];
  const groupName = new Map((groups ?? []).map((group) => [group.id, group.name]));
  const subjectName = new Map((subjects ?? []).map((subject) => [subject.id, subject.name]));
  const inSwedish = new Intl.Collator('sv', { numeric: true }).compare;

  const items: ComingWarningItem[] = [
    ...tasks.flatMap((task, index) =>
      reaches(index)
        ? [{ date: asDay(task.dueDate), kind: task.kind as ComingKind, subject: task.subject.name, group: task.studentGroup.name, title: task.title }]
        : [],
    ),
    ...exams.flatMap((exam, index) =>
      reaches(tasks.length + index)
        ? [
            {
              date: exam.date,
              kind: 'PLANNED_EXAM' as const,
              subject: subjectName.get(exam.subjectId) ?? '',
              group: exam.groupIds.map((id) => groupName.get(id) ?? '').sort(inSwedish).join(', '),
              title: exam.name,
            },
          ]
        : [],
    ),
  ].sort((a, b) => a.date.localeCompare(b.date) || inSwedish(a.subject, b.subject) || inSwedish(a.title, b.title) || inSwedish(a.group, b.group));

  return {
    limit,
    week: { from: week.from, to: week.to, isoWeek: isoWeekLabel(week.from) },
    pupils: over.length,
    most: Math.max(...over.map(([, count]) => count)),
    items,
  };
}
