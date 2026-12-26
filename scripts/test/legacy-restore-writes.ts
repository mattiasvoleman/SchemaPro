/**
 * ScheduleVersionsService.writeVersionLessons as it was before E9 wrote the lessons with set statements: one `update` for each lesson that differs and one `create` for each
 * that only the version has. Kept as it was, as the oracle of scripts/test/probe-aterstall-skrivningar.ts, which runs the restore with this in the service's place and compares.
 * placeChanges, masterLessonData, templateOfRow and parseDateOrNull are the copies it was written against.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { exemptionsOf, keepExemptions } from '../../src/calendar/lesson-exemption';
import { ownershipChanges, type TemplateFields, type TemplatePairing } from '../../src/calendar/restore-calendar';
import type { VersionLesson } from '../../src/calendar/schedule-versions.service';

type RestoreRow = Omit<VersionLesson, 'startTime' | 'endTime'> & { startTime: Date; endTime: Date };

export async function writeVersionLessonsLegacy(
  tx: PrismaClient,
  version: { id: string; schoolId: string; academicYearId: string },
  rows: ReadonlyArray<RestoreRow>,
  pairing: TemplatePairing,
  held: {
    ownershipOf: ReadonlyMap<string, { id: string; isLocked: boolean; isGenerated: boolean; fromPlacement: boolean; exemptFrom: string[] }>;
    currentOf: ReadonlyMap<string, TemplateFields>;
  },
): Promise<{ kept: number; moved: number; made: number; madeIds: string[] }> {
  const done = { kept: 0, moved: 0, made: 0 };
  // What the service now asks of a writer too: the lessons it made.
  const madeIds: string[] = [];
  let exemptionsKept = false;
  for (const [index, lesson] of rows.entries()) {
    const match = pairing.from[index];
    if (match === null || match === undefined) {
      madeIds.push((await tx.masterLesson.create({ data: masterLessonData(version, lesson) })).id);
      done.made += 1;
      continue;
    }
    if (match.exact) done.kept += 1;
    else done.moved += 1;
    const data = {
      ...(match.exact ? {} : placeChanges(held.currentOf.get(match.id)!, lesson)),
      ...ownershipChanges(held.ownershipOf.get(match.id)!, lesson),
    };
    if (Object.keys(data).length === 0) continue;
    if (!exemptionsKept) {
      await keepExemptions(tx);
      exemptionsKept = true;
    }
    await tx.masterLesson.update({ where: { id: match.id }, data });
  }
  return { ...done, madeIds };
}

/**
 * What a lesson the version holds in another place takes from the version: the columns of its template (the place, the people, the weeks and the tray) that
 * differ from the lesson the draft has, and none of the others. lessonKey, which paired the two, holds the subject, the class, the other classes and the
 * named pupils equal, so there is nothing to write for them. The lock, the owner, the förläggning and the exemptions are ownershipChanges'.
 */
function placeChanges(current: TemplateFields, wanted: RestoreRow): Prisma.MasterLessonUncheckedUpdateInput {
  const next = templateOfRow(wanted);
  return {
    ...(current.teacherId !== next.teacherId ? { teacherId: next.teacherId } : {}),
    ...(current.coTeacherId !== next.coTeacherId ? { coTeacherId: next.coTeacherId } : {}),
    ...(current.roomId !== next.roomId ? { roomId: next.roomId } : {}),
    ...(current.dayOfWeek !== next.dayOfWeek ? { dayOfWeek: next.dayOfWeek } : {}),
    ...(current.startTime !== next.startTime ? { startTime: wanted.startTime } : {}),
    ...(current.endTime !== next.endTime ? { endTime: wanted.endTime } : {}),
    ...(current.isParked !== next.isParked ? { isParked: next.isParked } : {}),
    ...(current.recurrence !== next.recurrence ? { recurrence: next.recurrence } : {}),
    ...(current.startDate !== next.startDate ? { startDate: parseDateOrNull(next.startDate) } : {}),
    ...(current.endDate !== next.endDate ? { endDate: parseDateOrNull(next.endDate) } : {}),
  };
}

/** One restored lesson as the table takes it. */
function masterLessonData(
  version: { schoolId: string; academicYearId: string },
  lesson: RestoreRow,
): Prisma.MasterLessonUncheckedCreateInput {
  return {
    schoolId: version.schoolId,
    academicYearId: version.academicYearId,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId ?? null,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: lesson.startTime,
    endTime: lesson.endTime,
    isLocked: lesson.isLocked,
    // See VersionLesson.isGenerated for why an absent key is false.
    isGenerated: lesson.isGenerated ?? false,
    // See VersionLesson.fromPlacement.
    fromPlacement: lesson.fromPlacement ?? false,
    // See VersionLesson.isParked for why an absent key is false.
    isParked: lesson.isParked ?? false,
    // See VersionLesson.exemptFrom: only the names the table knows (its CHECK), the way a row is written.
    ...(exemptionsOf(lesson.exemptFrom).length > 0 ? { exemptFrom: exemptionsOf(lesson.exemptFrom) } : {}),
    recurrence: lesson.recurrence ?? 'ALL_WEEKS',
    startDate: parseDateOrNull(lesson.startDate),
    endDate: parseDateOrNull(lesson.endDate),
    extraGroups: {
      create: (lesson.extraGroupIds ?? []).map((studentGroupId) => ({
        studentGroupId,
      })),
    },
    participants: {
      create: (lesson.studentIds ?? []).map((studentId) => ({
        studentId,
      })),
    },
  };
}

/** A restored lesson as restore-calendar.ts compares it with a lesson the year holds: absent keys read the way the restore reads them. */
function templateOfRow(lesson: RestoreRow): TemplateFields {
  return {
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId ?? null,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: toHHMM(lesson.startTime),
    endTime: toHHMM(lesson.endTime),
    isParked: lesson.isParked ?? false,
    recurrence: lesson.recurrence ?? 'ALL_WEEKS',
    startDate: toDateStringOrNull(parseDateOrNull(lesson.startDate)),
    endDate: toDateStringOrNull(parseDateOrNull(lesson.endDate)),
    extraGroupIds: lesson.extraGroupIds ?? [],
    studentIds: lesson.studentIds ?? [],
  };
}

/**
 * `YYYY-MM-DD` back to the midnight-UTC value a `@db.Date` column holds.
 *
 * The slice keeps a full ISO timestamp readable too: the blob is the only
 * copy of a snapshot, so restoring must not turn on how a date was spelled.
 */
function parseDateOrNull(value: string | null | undefined): Date | null {
  if (!value) return null;
  return new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
}

function toHHMM(time: Date): string {
  const h = time.getUTCHours().toString().padStart(2, '0');
  const m = time.getUTCMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
}

function toDateStringOrNull(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}
