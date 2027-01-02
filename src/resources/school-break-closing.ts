import type { Prisma, PrismaClient, SchoolBreak } from '@prisma/client';
import { writeConflict } from '../common/utils/prisma-errors';
import type { NoticeSink } from '../notifications/notifications.service';
import { closedFor } from '../supervision/supervision-coverage';
import { asDay, schoolTimezone } from '../cover/cover-context';
import { timeOfDayInZone, toWallClock } from '../common/utils/time';
import { sendNotices } from '../cover/cover-notices';
import { sendClosed } from '../cover/cover-request-notices';
import { sendPassNotices, type PassNotice } from '../cover/supervision-notices';
import { closureOf, readPassCalendar } from '../cover/supervision-cover-reads';

/*
 * WHAT A LOV TAKES, AND WHEN.
 *
 * A lov takes what lay on a day WHEN THE DAY WAS CLOSED, and never what is
 * laid there after. So a write takes only on the days and årskurser that it
 * newly closes: those its rows cover and no lov of the school covered before
 * the write, the row's own old version among them. A rename takes nothing, and
 * neither does a second lov over a week that is closed already.
 *
 * What goes with a newly closed day, all of it not yet begun:
 *
 *   * the lessons, and with them (ON DELETE CASCADE, the migrations' keys and
 *     not schema.prisma's relations) their cover decisions, cover-request
 *     lines and confirmations. A lesson added by hand or moved there from
 *     another day goes too: it was laid for an ordinary school day, and a lone
 *     lesson on a closed day gets pupils to school. The answer lists them;
 *   * the classes' lunch and rast;
 *   * the rastvaktspass decided for an area that is closed by it.
 *
 * Who is told here: a booked vikarie that the pass is off, a colleague whose
 * question is left with no lesson that it is not needed. The families and the
 * teachers of the lessons are told once for the whole save, closed and opened
 * days together (school-break-notices.ts).
 *
 * WHAT MAKES THIS SAFE AGAINST A PUBLICATION. The writer holds the school's
 * publication lock EXCLUSIVELY from its first statement
 * (publish-mode.ts enterPublication). Every road that lays lessons from the
 * grundschema holds that lock, shared or exclusive, from before it reads the
 * breaks: a publication either committed before this reads, and its lessons are
 * here to be taken, or starts after this committed, and skips the day.
 */

/** The days and årskurser a lov closes, as its row holds them. */
export type ClosedDays = Pick<SchoolBreak, 'academicYearId' | 'startDate' | 'endDate' | 'minGradeLevel' | 'maxGradeLevel'>;

/**
 * A lesson a lov took that taking the lov back will not give again: added by
 * hand or moved there from another day, or one that somebody had written in
 * (a topic or homework in the lektionslogg).
 */
export interface RemovedLesson {
  /** The day and the start on the school's clock: YYYY-MM-DD and HH:MM. */
  date: string;
  startTime: string;
  subjectName: string;
  groupName: string;
  kind: 'EXTRA' | 'MOVED' | 'LOG';
}

/**
 * Whether a row closes the day for a group of this årskurs.
 *
 * A GROUP WITHOUT A YEAR IS NOT COVERED by a lov for some årskurser.
 * `StudentGroup.gradeLevel` is null for a teaching group (a nivågrupp or a
 * språkval whose members are drawn from several classes). The choice is about
 * which direction of error a human can find: a lesson deleted that should have
 * stayed looks exactly like a lesson never scheduled, while one left on a lov
 * day is visible in a calendar the admin is already looking at. The same for
 * `extraGroups`, which are not looked at: a joint lesson is judged by its owning
 * group, so a lesson of åk 8 that åk 9 joins survives a prao for åk 9.
 */
export function closes(row: ClosedDays, date: Date, grade: number | null | undefined): boolean {
  if (date < row.startDate || date > row.endDate) return false;
  // Both or neither (the table CHECKs it); a half-stated span is a lov for the whole school, never one with an open edge.
  if (row.minGradeLevel === null || row.maxGradeLevel === null) return true;
  return grade !== null && grade !== undefined && grade >= row.minGradeLevel && grade <= row.maxGradeLevel;
}

const rangesOf = (rows: readonly ClosedDays[]) => rows.map((row) => ({ date: { gte: row.startDate, lte: row.endDate } }));

/** Closed by one of `rows` and by none of `before`. */
const newly = (rows: readonly ClosedDays[], before: readonly ClosedDays[], date: Date, grade: number | null | undefined): boolean =>
  rows.some((row) => closes(row, date, grade)) && !before.some((row) => closes(row, date, grade));

/**
 * WHAT NO LOV TAKES. THE PROTECTION RULE IS COPIED, NOT INVENTED. Not yet
 * begun, still `SCHEDULED`, no attendance recorded: reconcilableLessons
 * (propagate-template.ts), which master-lessons.service.ts asks when a template
 * is deleted. A lesson that has begun, been cancelled by hand, or had a
 * register taken against it is a record of what happened, and a lov entered in
 * March must not rewrite February.
 *
 * "Has begun" is an instant, `startsAt > now`: a day is the wrong grain. Asked
 * by the school's today, a studiedag entered at 14:00 for today took the 08:00
 * lesson the class had already had, its lektionslogg with it (ON DELETE
 * CASCADE) and its minutes out of the timplan's genomförd tid. A lesson under
 * way is being held and stays with the rest.
 */
const takeable = (now: Date): Prisma.CalendarLessonWhereInput => ({
  status: 'SCHEDULED',
  startsAt: { gt: now },
  attendanceRecords: { none: {} },
});

/** The groups a span of årskurser reads; nothing for the whole school. */
function gradeFilter(row: Pick<ClosedDays, 'minGradeLevel' | 'maxGradeLevel'>): Prisma.CalendarLessonWhereInput {
  if (row.minGradeLevel === null || row.maxGradeLevel === null) return {};
  return { studentGroup: { is: { gradeLevel: { gte: row.minGradeLevel, lte: row.maxGradeLevel } } } };
}

/**
 * The lessons ANY of the rows covers, as one filter: the protection rule once,
 * and the rows' days and årskurser under it. One statement, not one per row: a
 * NOT EXISTS over the attendance register per row took longer than the
 * transaction had, on a school with a term of attendance.
 *
 * `date` bounds it to the lovs' own days, compared against midnight UTC, which
 * is what a DATE column holds, and is the school's local day. No
 * `academicYearId` filter: a lov is a statement about the SCHOOL, and when the
 * building is shut it is shut for every läsår row at once.
 */
function lessonsInsideAny(schoolId: string, rows: readonly ClosedDays[], now: Date): Prisma.CalendarLessonWhereInput {
  const bySpan = new Map<string, { grades: Prisma.CalendarLessonWhereInput; days: Prisma.CalendarLessonWhereInput[] }>();
  for (const row of rows) {
    const key = `${row.minGradeLevel ?? ''}|${row.maxGradeLevel ?? ''}`;
    const entry = bySpan.get(key) ?? { grades: gradeFilter(row), days: [] };
    entry.days.push({ date: { gte: row.startDate, lte: row.endDate } });
    bySpan.set(key, entry);
  }
  return { schoolId, ...takeable(now), OR: [...bySpan.values()].map(({ grades, days }) => ({ ...grades, OR: days })) };
}

/** The lessons a write takes, or, in a dry run, would take: one reading for both. */
export async function readTakenLessons(
  tx: PrismaClient,
  schoolId: string,
  rows: readonly ClosedDays[],
  before: readonly ClosedDays[],
  now: Date,
) {
  if (rows.length === 0) return [];
  const found =
    (await tx.calendarLesson.findMany({
      where: lessonsInsideAny(schoolId, rows, now),
      select: {
        id: true,
        date: true,
        startsAt: true,
        addedAt: true,
        movedFromDate: true,
        subjectId: true,
        studentGroupId: true,
        subject: { select: { name: true } },
        studentGroup: { select: { name: true, gradeLevel: true } },
        teachers: { select: { teacherId: true, role: true } },
        extraGroups: { select: { studentGroupId: true } },
        participants: { select: { studentId: true, moveId: true } },
        lessonLogs: { select: { id: true }, take: 1 },
      },
    })) ?? [];
  // The whole filter again in memory: what another lov closed already is not this write's to take.
  return found.filter((lesson) => !before.some((row) => closes(row, lesson.date, lesson.studentGroup?.gradeLevel)));
}

export type TakenLesson = Awaited<ReturnType<typeof readTakenLessons>>[number];

/** The lessons that stay on the days `rows` newly close, by why: begun, cancelled already, or with a register taken. Asked after the others are gone. */
export interface KeptLessons {
  begun: number;
  cancelled: number;
  registered: number;
}

export async function countKeptLessons(
  tx: PrismaClient,
  schoolId: string,
  rows: readonly ClosedDays[],
  before: readonly ClosedDays[],
  now: Date,
): Promise<KeptLessons> {
  const kept: KeptLessons = { begun: 0, cancelled: 0, registered: 0 };
  if (rows.length === 0) return kept;
  const found =
    (await tx.calendarLesson.findMany({
      where: { schoolId, OR: rangesOf(rows) },
      select: {
        date: true,
        startsAt: true,
        status: true,
        studentGroup: { select: { gradeLevel: true } },
        attendanceRecords: { select: { id: true }, take: 1 },
      },
    })) ?? [];
  for (const lesson of found) {
    if (!newly(rows, before, lesson.date, lesson.studentGroup?.gradeLevel)) continue;
    if (lesson.startsAt <= now) kept.begun++;
    else if ((lesson.attendanceRecords?.length ?? 0) > 0) kept.registered++;
    else if (lesson.status !== 'SCHEDULED') kept.cancelled++;
  }
  return kept;
}

/** Lessons by name on the school's clock, in the order of the calendar. */
async function describeLessons(
  tx: PrismaClient,
  schoolId: string,
  named: ReadonlyArray<{ lesson: TakenLesson; kind: RemovedLesson['kind'] }>,
): Promise<RemovedLesson[]> {
  if (named.length === 0) return [];
  const timezone = await schoolTimezone(tx, schoolId);
  return named
    .map(({ lesson, kind }): RemovedLesson => ({
      date: asDay(lesson.date),
      startTime: toWallClock(timeOfDayInZone(lesson.startsAt, timezone)),
      subjectName: lesson.subject?.name ?? '',
      groupName: lesson.studentGroup?.name ?? '',
      kind,
    }))
    .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`) || a.groupName.localeCompare(b.groupName, 'sv'));
}

/** Of the lessons taken, those the week did not have: added by hand, or moved there from another day. */
export async function listExtraAndMoved(tx: PrismaClient, schoolId: string, lessons: readonly TakenLesson[]): Promise<RemovedLesson[]> {
  const named = lessons.flatMap((lesson) => {
    const moved = lesson.movedFromDate != null && lesson.movedFromDate.getTime() !== lesson.date.getTime();
    return lesson.addedAt != null || moved ? [{ lesson, kind: lesson.addedAt != null ? ('EXTRA' as const) : ('MOVED' as const) }] : [];
  });
  return describeLessons(tx, schoolId, named);
}

/** Of the lessons taken, those somebody had written in: the lektionslogg goes with the lesson (ON DELETE CASCADE). */
export async function listLogged(tx: PrismaClient, schoolId: string, lessons: readonly TakenLesson[]): Promise<RemovedLesson[]> {
  return describeLessons(
    tx,
    schoolId,
    lessons.flatMap((lesson) => ((lesson.lessonLogs?.length ?? 0) > 0 ? [{ lesson, kind: 'LOG' as const }] : [])),
  );
}

/** Ids by pieces: a läsår's calendar is more rows than one statement takes parameters. */
const PIECE = 5000;

/** Deletes the rows read, and refuses the whole write when the database took fewer: a row rule that answers zero rows without a word would leave them on the day. */
async function deleteAll(ids: readonly string[], remove: (piece: string[]) => Promise<{ count: number }>): Promise<void> {
  let count = 0;
  for (let at = 0; at < ids.length; at += PIECE) count += (await remove(ids.slice(at, at + PIECE))).count;
  if (count !== ids.length) throw writeConflict();
}

/** The questions to colleagues that would stand with no lesson: ended, as the job ends an unfounded one, and read for their notice before the lines go. */
async function endQuestionsLeftEmpty(
  tx: PrismaClient,
  lessonIds: readonly string[],
): Promise<Array<{ requestId: string; lessonIds: string[]; recipientIds: string[] }>> {
  if (lessonIds.length === 0) return [];
  const open =
    (await tx.coverRequestLesson.findMany({
      where: { calendarLessonId: { in: [...lessonIds] }, open: true },
      select: { requestId: true },
    })) ?? [];
  if (open.length === 0) return [];
  const requestIds = [...new Set(open.map((line) => line.requestId))];
  const lines =
    (await tx.coverRequestLesson.findMany({
      where: { requestId: { in: requestIds } },
      select: { requestId: true, calendarLessonId: true },
    })) ?? [];
  const taken = new Set(lessonIds);
  const ended: Array<{ requestId: string; lessonIds: string[]; recipientIds: string[] }> = [];
  for (const requestId of requestIds) {
    const own = lines.filter((line) => line.requestId === requestId).map((line) => line.calendarLessonId);
    if (!own.every((id) => taken.has(id))) continue;
    // Only an open question is ended, and only the one who ends it tells of it.
    const { count } = await tx.coverRequest.updateMany({ where: { id: requestId, status: 'OPEN' }, data: { status: 'CLOSED' } });
    if (count !== 1) continue;
    const pending =
      (await tx.coverRequestRecipient.findMany({ where: { requestId, answer: 'PENDING' }, select: { userId: true } })) ?? [];
    ended.push({ requestId, lessonIds: own, recipientIds: pending.map((recipient) => recipient.userId) });
  }
  return ended;
}

/** The decided rastvaktspass on days their area is closed by this write and was not before. Read after the rows are written. */
async function readTakenPasses(
  tx: PrismaClient,
  schoolId: string,
  rows: readonly ClosedDays[],
  before: readonly ClosedDays[],
  timezone: () => Promise<string>,
  now: Date,
) {
  const decided =
    (await tx.supervisionCover.findMany({
      where: { schoolId, startsAt: { gt: now }, OR: rangesOf(rows) },
      select: {
        id: true,
        shiftId: true,
        date: true,
        areaId: true,
        startsAt: true,
        endsAt: true,
        decision: true,
        substituteId: true,
        shift: { select: { academicYearId: true } },
      },
    })) ?? [];
  if (decided.length === 0) return [];
  // The board's own reading of which days an area is closed (closedFor, in NIOARIG, by the lov of the pass's läsår): as it is now, and as it was before this write.
  const calendar = await readPassCalendar(tx, {
    areaIds: decided.map((cover) => cover.areaId),
    yearIds: decided.map((cover) => cover.shift.academicYearId),
    teacherIds: [],
    timezone: await timezone(),
  });
  return decided.filter((cover) => {
    const area = calendar.areas.get(cover.areaId);
    if (!area) return false;
    const yearId = cover.shift.academicYearId;
    const numbering = calendar.years.get(yearId)?.gradeNumbering ?? 'NIOARIG';
    const earlier = before.filter((row) => row.academicYearId === yearId).map((row) => closureOf(row, numbering));
    const day = asDay(cover.date);
    return closedFor(area, calendar.closures.get(yearId) ?? [], day) && !closedFor(area, earlier, day);
  });
}

/**
 * Closes what `rows`, already written, newly close (the block above): reads what
 * is there, tells whom it concerns while the lessons can still be read, and
 * deletes it. `before` is every lov of the school as it stood before the write.
 * The notices are written here and delivered when the transaction has committed.
 */
export async function closeDays(
  tx: PrismaClient,
  args: {
    schoolId: string;
    rows: readonly ClosedDays[];
    before: readonly ClosedDays[];
    notifications?: NoticeSink;
    now: Date;
    /** Counted as the days are closed, for the answer. */
    tally?: { questionsClosed: number };
  },
): Promise<TakenLesson[]> {
  const { schoolId, rows, before, notifications, now, tally } = args;
  if (rows.length === 0) return [];
  let zone: Promise<string> | undefined;
  const timezone = () => (zone ??= schoolTimezone(tx, schoolId));

  const lessons = await readTakenLessons(tx, schoolId, rows, before, now);
  const lessonIds = lessons.map((lesson) => lesson.id);
  const passes = await readTakenPasses(tx, schoolId, rows, before, timezone, now);
  const ended = await endQuestionsLeftEmpty(tx, lessonIds);
  if (tally) tally.questionsClosed += ended.length;

  if (notifications) {
    const withdrawn = lessons.flatMap((lesson) =>
      (lesson.teachers ?? [])
        .filter((teacher) => teacher.role === 'SUBSTITUTE')
        .map((teacher) => ({ kind: 'WITHDRAWN' as const, userId: teacher.teacherId, lessonId: lesson.id })),
    );
    // A lov often takes a whole week of somebody's passes: one notice for the week, as for an Ångra.
    if (withdrawn.length > 0) await sendNotices(notifications, tx, schoolId, await timezone(), withdrawn, undefined, ['WITHDRAWN']);
    const passNotices = passes.flatMap((cover): PassNotice[] =>
      cover.decision === 'SUBSTITUTE' && cover.substituteId
        ? [
            {
              kind: 'WITHDRAWN',
              userId: cover.substituteId,
              shiftId: cover.shiftId,
              date: asDay(cover.date),
              areaId: cover.areaId,
              startsAt: cover.startsAt,
              endsAt: cover.endsAt,
            },
          ]
        : [],
    );
    if (passNotices.length > 0) await sendPassNotices(notifications, tx, schoolId, await timezone(), passNotices);
    for (const question of ended) {
      await sendClosed(notifications, tx, {
        schoolId,
        timezone: await timezone(),
        context: { requestId: question.requestId, lessonIds: question.lessonIds },
        recipientIds: question.recipientIds,
        reason: 'NOT_NEEDED',
      });
    }
  }

  // Held until the delete. A register saved since the lessons were read is committed by the time the lock is had (its insert holds the lesson's key), and the
  // delete, which asks again for no register (takeable), then takes fewer and refuses the write instead of taking the register with its lesson.
  if (lessonIds.length > 0) {
    await tx.$queryRaw`SELECT "id" FROM "CalendarLessons" WHERE "id" = ANY(${lessonIds}::uuid[]) ORDER BY "id" FOR UPDATE`;
  }
  await deleteAll(lessonIds, (piece) => tx.calendarLesson.deleteMany({ where: { id: { in: piece }, ...takeable(now) } }));
  await deleteAll(
    passes.map((cover) => cover.id),
    (piece) => tx.supervisionCover.deleteMany({ where: { id: { in: piece } } }),
  );

  // The classes' lunch and rast: only what has not begun, by the class's årskurs.
  const meals = { where: { schoolId, startsAt: { gt: now }, OR: rangesOf(rows) }, select: { id: true, date: true, studentGroup: { select: { gradeLevel: true } } } };
  const ofNewDays = (found: ReadonlyArray<{ id: string; date: Date; studentGroup: { gradeLevel: number | null } | null }> | undefined) =>
    (found ?? []).filter((row) => newly(rows, before, row.date, row.studentGroup?.gradeLevel)).map((row) => row.id);
  await deleteAll(ofNewDays(await tx.calendarLunch.findMany(meals)), (piece) => tx.calendarLunch.deleteMany({ where: { id: { in: piece } } }));
  await deleteAll(ofNewDays(await tx.calendarRast.findMany(meals)), (piece) => tx.calendarRast.deleteMany({ where: { id: { in: piece } } }));

  return lessons;
}
