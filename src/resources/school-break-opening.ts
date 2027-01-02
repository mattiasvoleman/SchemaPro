import type { Prisma, PrismaClient, SchoolBreak } from '@prisma/client';
import type { CalendarService } from '../calendar/calendar.service';
import { todayInZone } from '../common/utils/time';
import { asDay, dayDate, shiftDay } from '../cover/cover-context';
import { reapplyActiveBatches } from '../publication/cancellation-batches.service';
import { effectiveSegments, type ValiditySegment } from '../publication/publication-validity';
import { readPublishedMasters, readPublishedSittings, snapshotRanges } from '../publication/published-grundschema';
import type { PublishMode } from '../publication/publish-mode';
import { yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { closes, type ClosedDays } from './school-break-closing';

/*
 * WHAT A LOV GIVES BACK.
 *
 * A lov removed, moved or narrowed opens days: those its old version closed
 * and no lov of the school closes now, each for the classes it closed them for.
 * The same save can fill them in again, with what the school has published
 * (Utkast) or with the grundschema (Direkt), the way "Fyll på" does:
 *
 *   * only a day that has not begun (from tomorrow, on the school's clock);
 *   * only a day that has been published: one no publication reaches has never
 *     held a lesson, and a fill would publish it;
 *   * never in a läsår where a teacher handover runs, as a publication is refused.
 *
 * What was the week's own comes back. What was not does not: a lesson added by
 * hand or moved there, a vikarie, a lektionslogg.
 *
 * WHAT MAKES THIS SAFE: the writer holds the school's publication lock
 * EXCLUSIVELY from its first statement, as for the closing.
 */

/** A running handover is two reasons: what gets the days back after it is "Fyll på" in Utkast and a publication in Direkt. */
export type OpenedReason = 'BEGUN' | 'NOT_PUBLISHED' | 'HANDOVER' | 'HANDOVER_DIRECT';

/** Days that were opened and not filled in, and why. */
export interface NotRestored {
  reason: OpenedReason;
  from: string;
  to: string;
}

/** A lesson the fill laid, as the notices need it. */
export interface LaidLesson {
  date: string;
  subjectId: string;
  studentGroupId: string;
  /** The owning group's årskurs: which lov closed its day. */
  gradeLevel: number | null;
  status: string;
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
  teachers: Array<{ teacherId: string; role: string }>;
}

export interface OpenedResult {
  lessons: LaidLesson[];
  notRestored: NotRestored[];
}

type Row = ClosedDays & Pick<SchoolBreak, 'id'>;

const sameSpan = (a: ClosedDays, b: ClosedDays): boolean =>
  a.startDate.getTime() === b.startDate.getTime() &&
  a.endDate.getTime() === b.endDate.getTime() &&
  a.minGradeLevel === b.minGradeLevel &&
  a.maxGradeLevel === b.maxGradeLevel;

/** Per läsår: the days that are open now and were not, each with the groups it opens them for (sorted). */
export async function openedDays(
  tx: PrismaClient,
  before: readonly Row[],
  after: readonly Row[],
): Promise<Map<string, Map<string, string[]>>> {
  // Only a row that went or changed its days can open one.
  const now = new Map(after.map((row) => [row.id, row]));
  const changed = before.filter((row) => {
    const current = now.get(row.id);
    return !current || !sameSpan(row, current);
  });
  const opened = new Map<string, Map<string, string[]>>();
  if (changed.length === 0) return opened;
  const groups =
    (await tx.studentGroup.findMany({
      where: { academicYearId: { in: [...new Set(changed.map((row) => row.academicYearId))] } },
      select: { id: true, academicYearId: true, gradeLevel: true },
    })) ?? [];
  const found = new Map<string, Map<string, Set<string>>>();
  for (const row of changed) {
    const own = groups.filter((group) => group.academicYearId === row.academicYearId);
    for (let day = asDay(row.startDate); day <= asDay(row.endDate); day = shiftDay(day, 1)) {
      const at = dayDate(day);
      for (const group of own) {
        if (!closes(row, at, group.gradeLevel) || after.some((other) => closes(other, at, group.gradeLevel))) continue;
        const days = found.get(row.academicYearId) ?? new Map<string, Set<string>>();
        found.set(row.academicYearId, days);
        const set = days.get(day) ?? new Set<string>();
        days.set(day, set.add(group.id));
      }
    }
  }
  for (const [yearId, days] of found) {
    opened.set(yearId, new Map([...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, set]) => [day, [...set].sort()])));
  }
  return opened;
}

/** Consecutive days as ranges. */
export function asRanges(days: readonly string[]): Array<{ from: string; to: string }> {
  const ranges: Array<{ from: string; to: string }> = [];
  for (const day of [...days].sort()) {
    const last = ranges[ranges.length - 1];
    if (last && shiftDay(last.to, 1) === day) last.to = day;
    else ranges.push({ from: day, to: day });
  }
  return ranges;
}

interface Run {
  from: string;
  to: string;
  groups: string[];
  /** The publication the days are published by (Utkast); null in Direkt. */
  publicationId: string | null;
}

/** Days that follow one another and open the same groups of the same publication: one walk of the materialiser each. */
function asRuns(days: ReadonlyArray<{ day: string; groups: string[]; publicationId: string | null }>): Run[] {
  const runs: Run[] = [];
  for (const { day, groups, publicationId } of days) {
    const last = runs[runs.length - 1];
    if (last && shiftDay(last.to, 1) === day && last.publicationId === publicationId && last.groups.join() === groups.join()) last.to = day;
    else runs.push({ from: day, to: day, groups, publicationId });
  }
  return runs;
}

/** Which publication a published day is published by; undefined for a day no publication reaches. */
async function publishedOn(tx: PrismaClient, mode: PublishMode, academicYearId: string): Promise<(day: string) => string | null | undefined> {
  if (mode === 'DRAFT') {
    const segments: ValiditySegment[] = effectiveSegments(await snapshotRanges(tx, academicYearId));
    return (day) => segments.find((segment) => segment.from <= day && day <= segment.to)?.publicationId;
  }
  const rows =
    (await tx.timetablePublication.findMany({
      where: { academicYearId, outcome: 'PUBLISHED', kind: { not: 'REFILL' } },
      select: { validFrom: true, validTo: true },
    })) ?? [];
  const ranges = rows.map((row) => ({ from: asDay(row.validFrom), to: asDay(row.validTo) }));
  return (day) => (ranges.some((range) => range.from <= day && day <= range.to) ? null : undefined);
}

const LAID = {
  id: true,
  date: true,
  subjectId: true,
  studentGroupId: true,
  studentGroup: { select: { gradeLevel: true } },
  status: true,
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
  teachers: { select: { teacherId: true, role: true } },
} satisfies Prisma.CalendarLessonSelect;

/**
 * Fills in the opened days (the block above) and answers with the lessons laid
 * and the days left as they are. `fill: false` fills nothing and says nothing
 * about why: it was not asked.
 */
export async function fillOpenedDays(
  tx: PrismaClient,
  calendar: Pick<CalendarService, 'materialise'>,
  args: {
    schoolId: string;
    mode: PublishMode;
    opened: ReadonlyMap<string, ReadonlyMap<string, string[]>>;
    userId: string | null;
    now: Date;
  },
): Promise<OpenedResult> {
  const { schoolId, mode, opened, userId, now } = args;
  const result: OpenedResult = { lessons: [], notRestored: [] };
  for (const [academicYearId, days] of opened) {
    const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { school: { select: { timezone: true } } } });
    if (!year) continue;
    const timezone = year.school.timezone;
    const tomorrow = shiftDay(asDay(todayInZone(timezone, now)), 1);
    const leave = new Map<OpenedReason, string[]>();
    const skip = (reason: OpenedReason, day: string) => leave.set(reason, [...(leave.get(reason) ?? []), day]);
    const ahead = [...days.keys()].filter((day) => (day < tomorrow ? (skip('BEGUN', day), false) : true));

    let fill: Array<{ day: string; groups: string[]; publicationId: string | null }> = [];
    if (ahead.length > 0) {
      if (await yearHasRunningHandover(tx, academicYearId)) {
        ahead.forEach((day) => skip(mode === 'DRAFT' ? 'HANDOVER' : 'HANDOVER_DIRECT', day));
      } else {
        const published = await publishedOn(tx, mode, academicYearId);
        fill = ahead.flatMap((day) => {
          const publicationId = published(day);
          if (publicationId === undefined) {
            skip('NOT_PUBLISHED', day);
            return [];
          }
          return [{ day, groups: days.get(day)!, publicationId }];
        });
      }
    }
    for (const [reason, dates] of leave) result.notRestored.push(...asRanges(dates).map((range) => ({ reason, ...range })));
    if (fill.length === 0) continue;
    // Direkt lays the grundschema, and a läsår with none has nothing to lay (materialise refuses it).
    if (mode !== 'DRAFT' && (await tx.masterLesson.count({ where: { academicYearId, isParked: false } })) === 0) continue;

    const where = {
      schoolId,
      date: { in: fill.map((entry) => dayDate(entry.day)) },
      studentGroupId: { in: [...new Set(fill.flatMap((entry) => entry.groups))] },
    };
    const there = new Set(((await tx.calendarLesson.findMany({ where, select: { id: true } })) ?? []).map((lesson) => lesson.id));

    const counts = { created: 0, cancelled: 0, skipped: 0 };
    const published = new Map<string, { masters: Awaited<ReturnType<typeof readPublishedMasters>>; sittings: Awaited<ReturnType<typeof readPublishedSittings>> }>();
    for (const run of asRuns(fill)) {
      let source = {};
      if (run.publicationId !== null) {
        let snapshot = published.get(run.publicationId);
        if (!snapshot) {
          snapshot = {
            masters: (await readPublishedMasters(tx, run.publicationId)).filter((row) => !row.isParked),
            sittings: await readPublishedSittings(tx, run.publicationId),
          };
          published.set(run.publicationId, snapshot);
        }
        if (snapshot.masters.length === 0) continue;
        source = { templates: snapshot.masters, sittings: snapshot.sittings };
      }
      const laid = await calendar.materialise(
        tx,
        schoolId,
        { academicYearId, fromDate: run.from, toDate: run.to },
        { ...source, notBefore: now, onlyGroups: new Set(run.groups) },
      );
      counts.created += laid.created;
      counts.cancelled += laid.cancelled;
      counts.skipped += laid.skipped;
    }
    // A bulk avbokning or an activity still in force takes what was laid into its days, as for "Fyll på". Asked of
    // each run of opened days: one that lies between two of them has nothing to do with this save.
    const batched: string[] = [];
    for (const range of asRanges(fill.map((entry) => entry.day))) {
      batched.push(...(await reapplyActiveBatches(tx, schoolId, academicYearId, range.from, range.to, timezone)));
    }

    const laid = ((await tx.calendarLesson.findMany({ where, select: LAID })) ?? []).filter((lesson) => !there.has(lesson.id));
    result.lessons.push(
      ...laid.map(({ id: _id, date, studentGroup, ...lesson }) => ({ ...lesson, date: asDay(date), gradeLevel: studentGroup?.gradeLevel ?? null })),
    );
    if (laid.length === 0) continue;
    await tx.timetablePublication.create({
      data: {
        schoolId,
        academicYearId,
        kind: 'REFILL',
        outcome: 'PUBLISHED',
        publishMode: mode,
        validFrom: dayDate(fill[0]!.day),
        validTo: dayDate(fill[fill.length - 1]!.day),
        publishedByUserId: userId,
        created: counts.created,
        cancelled: counts.cancelled + batched.length,
        skipped: counts.skipped,
        gates: [],
      },
      select: { id: true },
    });
  }
  return result;
}
