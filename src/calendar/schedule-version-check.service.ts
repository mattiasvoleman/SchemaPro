import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { LessonRecurrence } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { createBreather } from '../common/breather';
import { PrismaService } from '../database/prisma.service';
import { readSharedMode, readSharedSeats } from '../common/shared-rooms.reader';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { ConflictReads } from './conflict-reads';
import { exemptionsOf } from './lesson-exemption';
import { judgeLessons, type JudgeItem, type LessonRefusal, type LessonRefusalParams, type LessonRefusalReason } from './lesson-judge';
import { lessonRefusalText } from './lesson-refusal';
import { MasterLessonsService, type DayLesson } from './master-lessons.service';
import { publishModeOf } from '../publication/publish-mode';
import { restoreTakesCalendarRows, type VersionLesson } from './schedule-versions.service';
import { SCHEDULE_VERSION_NOT_FOUND, VERSION_SNAPSHOT_INVALID } from '../common/problems';

/*
 * WHAT A RESTORE WOULD BREAK, SAID BEFORE IT IS ASKED FOR (R1, g480 L-3).
 *
 * A restore replaces the year's grundschema with a saved version and asks it nothing: the version was a timetable once, and the school's ramtider, the
 * class's lunch, the weekly unavailability and the pupils' changeover may have moved since, or the version is a file's (Spara som schema att utgå från,
 * which asks no clash rule either). The database refuses a lesson that stands twice at once (a teacher, a room or a class: D1, ML409) and writes nothing; the
 * rest was silent, and the reader found it on the board afterwards.
 *
 * This asks the version's lessons what a hand edit asks a lesson, with the one judge (lesson-judge.ts), as the week the restore would leave: every lesson of
 * the year is out of the way (`excludeIds`, the restore replaces them all) and the version's other lessons of the lesson's day stand beside it (`alongside`),
 * as a block's card or Flera på en gång is asked. It reads and writes nothing, and takes no lock: a restore asks again under its own.
 *
 * WHAT IT SAYS. Every reason the judge gives except the three D1 refuses by itself (TEACHER, ROOM, GROUP: the restore stops and the database names the other
 * lesson). A lesson set aside on the tray occupies nothing and is not asked. A lesson the version holds as an exemption on purpose (`exemptFrom`) is asked as
 * its exemption says, so that what the school let stand is not said again. A lesson is named by its subject and class, its day and its time, never a person.
 *
 * NO NEW RULE. The answers are the judge's own, with its own sentences (lessonRefusalText).
 */

/** The rules the database refuses at commit (D1): the restore stops with the other lesson named, so they are not a warning. */
const REFUSED_BY_THE_DATABASE: readonly LessonRefusalReason[] = ['TEACHER', 'ROOM', 'GROUP'];

/** The most lessons named in an answer: the count is the whole of it, the list is what a dialog can show. */
export const RESTORE_CHECK_LISTED = 40;

/**
 * The most lessons a version may have for the check to be made: the time grows more than linearly with the lessons (each is asked beside the others of its day: 2 240 lessons took
 * 2.4 to 6.5 s, and a few thousand more run past the 15 s a transaction is given, when the web would show nothing), and the number of statements is constant (80 to 106). Over it the check
 * is refused by name, and the restore itself, which asks nothing of it, is as before: no school of 80 classes is near it, and a version bigger than that says so and is restored all the same.
 */
export const RESTORE_CHECK_MAX_LESSONS = 2_500;
/** The code of a check that was not made because the version is bigger than that. */
export const RESTORE_CHECK_TOO_MANY = 'RESTORE_CHECK_TOO_MANY';

export interface RestoreBreak {
  subjectName: string;
  groupName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  /**
   * Every reason the judge finds for the lesson: its name and its flat params (the other lesson by class, subject, day and clock), which the web words in the reader's
   * language as it words a refusal of a drag, and the gateway's own Swedish sentence for a web that has no words for the reason.
   */
  reasons: Array<{ reason: LessonRefusalReason; params: LessonRefusalParams; text: string }>;
}

export interface RestoreCheck {
  versionId: string;
  versionName: string;
  /** The lessons asked: those of the version that are on the grid (a lesson on the tray occupies nothing). */
  asked: number;
  /** The lessons that break at least one rule. */
  breaking: number;
  /** For each rule, how many of the lessons break it (a lesson that breaks two is counted under both). */
  byReason: Partial<Record<LessonRefusalReason, number>>;
  /** The first `RESTORE_CHECK_LISTED` of them, by weekday and start. */
  listed: RestoreBreak[];
  truncated: boolean;
  /** The school publishes directly and the restore would take published lessons off the calendar (schedule-versions.service.ts, restoreTakesCalendarRows). */
  takesCalendarLessons: boolean;
}

/** Midnight-UTC of a date a snapshot spells `YYYY-MM-DD` (or as a full timestamp: the slice keeps both readable, as the restore does). */
const dateOf = (value: string | null | undefined): Date | null => (value ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : null);

const minutesOf = (clock: string): number => {
  const match = /^(\d{1,2}):(\d{2})/.exec(clock);
  if (!match) throw new BadRequestException({ message: `Version snapshot contains an invalid time: "${clock}".`, code: VERSION_SNAPSHOT_INVALID });
  return Number(match[1]) * 60 + Number(match[2]);
};

const clockDate = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, 0, minutes));
const clockText = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const RECURRENCES: readonly string[] = ['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'];

/** The name a version's lesson has beside the others while it is asked: a uuid (the judge reads the lessons a clash names by id) that no lesson of the database has. */
const versionLessonId = (index: number): string => `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;

/** A version's lesson as the judge asks it: its place, its people and its weeks. */
interface AskedLesson {
  lesson: VersionLesson;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
}

/** A lesson the machine laid and nobody has taken over, as the version holds it: unlocked, generated, and with nothing that Generera keeps a lesson for (another class, named pupils, a window of its own). */
const machinesOwn = (row: AskedLesson): boolean =>
  row.lesson.isGenerated === true &&
  row.lesson.isLocked === false &&
  (row.lesson.extraGroupIds ?? []).length === 0 &&
  (row.lesson.studentIds ?? []).length === 0 &&
  row.recurrence === 'ALL_WEEKS' &&
  row.startDate === null &&
  row.endDate === null;

@Injectable()
export class ScheduleVersionCheckService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
  ) {}

  async restoreCheck(versionId: string, user: AuthenticatedUser): Promise<RestoreCheck> {
    return this.prisma.withRls(user, async (tx) => {
      const version = await tx.scheduleVersion.findUnique({
        where: { id: versionId },
        select: { id: true, schoolId: true, academicYearId: true, name: true, lessons: true, createdAt: true },
      });
      if (!version) throw new NotFoundException({ message: 'Schedule version not found.', code: SCHEDULE_VERSION_NOT_FOUND });
      const lessons = version.lessons as unknown as VersionLesson[];
      if (!Array.isArray(lessons)) throw new BadRequestException({ message: 'Version snapshot is malformed.', code: VERSION_SNAPSHOT_INVALID });

      // As the restore reads it, before anything is asked: a damaged snapshot is refused here as it is there.
      const asked: AskedLesson[] = lessons
        .filter((lesson) => lesson.isParked !== true)
        .map((lesson) => {
          if (!Number.isInteger(lesson.dayOfWeek) || lesson.dayOfWeek < 1 || lesson.dayOfWeek > 7) {
            throw new BadRequestException({ message: `Version snapshot contains an invalid weekday: "${String(lesson.dayOfWeek)}".`, code: VERSION_SNAPSHOT_INVALID });
          }
          if (lesson.recurrence !== undefined && !RECURRENCES.includes(lesson.recurrence)) {
            throw new BadRequestException({ message: `Version snapshot contains an invalid recurrence: "${String(lesson.recurrence)}".`, code: VERSION_SNAPSHOT_INVALID });
          }
          return {
            lesson,
            dayOfWeek: lesson.dayOfWeek,
            startMinutes: minutesOf(lesson.startTime),
            endMinutes: minutesOf(lesson.endTime),
            recurrence: lesson.recurrence ?? 'ALL_WEEKS',
            startDate: dateOf(lesson.startDate),
            endDate: dateOf(lesson.endDate),
          };
        });

      // Before anything is read for them: a check that would not finish is said, with the two numbers, and not waited for.
      if (asked.length > RESTORE_CHECK_MAX_LESSONS) {
        throw new BadRequestException({
          message: `Versionen har ${asked.length} lektioner, och kontrollen före en återställning görs för högst ${RESTORE_CHECK_MAX_LESSONS}. Återställningen går ändå.`,
          code: RESTORE_CHECK_TOO_MANY,
          params: { lessons: asked.length, max: RESTORE_CHECK_MAX_LESSONS },
        });
      }

      const [subjects, groups, currentIds, basis] = await Promise.all([
        tx.subject.findMany({ where: { id: { in: [...new Set(asked.map((row) => row.lesson.subjectId))] } }, select: { id: true, name: true } }),
        tx.studentGroup.findMany({ where: { id: { in: [...new Set(asked.map((row) => row.lesson.studentGroupId))] } }, select: { id: true, name: true } }),
        // The restore replaces every lesson of the year, so none of them stands where the version's lessons are asked.
        tx.masterLesson.findMany({ where: { academicYearId: version.academicYearId }, select: { id: true } }),
        rostersOfYear(tx, user, version.academicYearId),
      ]);
      const subjectName = new Map(subjects.map((subject) => [subject.id, subject.name]));
      const groupName = new Map(groups.map((group) => [group.id, group.name]));
      const excludeIds = currentIds.map((row) => row.id);

      // The lessons as they would stand, by weekday: each is asked beside the others of its own day.
      const landing = (row: AskedLesson, index: number): DayLesson => ({
        // An id that is a uuid and no lesson's: the judge asks the database for the lessons a clash names, and the lessons of a version are in no table.
        id: versionLessonId(index),
        teacherId: row.lesson.teacherId,
        coTeacherId: row.lesson.coTeacherId ?? null,
        roomId: row.lesson.roomId,
        studentGroupId: row.lesson.studentGroupId,
        subjectId: row.lesson.subjectId,
        startTime: clockDate(row.startMinutes),
        endTime: clockDate(row.endMinutes),
        recurrence: row.recurrence,
        startDate: row.startDate,
        endDate: row.endDate,
        subject: { name: subjectName.get(row.lesson.subjectId) ?? '' },
        studentGroup: { name: groupName.get(row.lesson.studentGroupId) ?? '' },
        extraGroups: (row.lesson.extraGroupIds ?? []).map((studentGroupId) => ({ studentGroupId })),
        participants: (row.lesson.studentIds ?? []).map((studentId) => ({ studentId })),
      });
      const landings = asked.map(landing);
      const byDay = new Map<number, number[]>();
      asked.forEach((row, index) => byDay.set(row.dayOfWeek, [...(byDay.get(row.dayOfWeek) ?? []), index]));

      const items: JudgeItem[] = asked.map((row, index) => ({
        // Stored nowhere yet as far as the judge is concerned: a lesson is not its own neighbour, and `alongside` leaves it out by its place in the list.
        lesson: { id: null, studentGroupId: row.lesson.studentGroupId, subjectId: row.lesson.subjectId },
        candidate: {
          dayOfWeek: row.dayOfWeek,
          startMinutes: row.startMinutes,
          endMinutes: row.endMinutes,
          teacherId: row.lesson.teacherId,
          coTeacherId: row.lesson.coTeacherId ?? null,
          roomId: row.lesson.roomId,
          extraGroupIds: [...new Set(row.lesson.extraGroupIds ?? [])].filter((groupId) => groupId !== row.lesson.studentGroupId),
          studentIds: row.lesson.studentIds ?? [],
          recurrence: row.recurrence,
          startDate: row.startDate,
          endDate: row.endDate,
        },
        stands: null,
        // A lesson the machine laid and nobody has locked is no lock to the engine, so the class's break is not asked of where it lies (the judge's `loose`, as for an unlock): it is what Generera lays
        // again, and the sentence that "Generera does not lay the week again" would be untrue of it. Only a lesson that is the machine's all through: no other class, no named pupils, no window of its own.
        ...(machinesOwn(row) ? { loose: true as const } : {}),
        // The rules the school let this lesson stand against on purpose, as the version holds them.
        exempt: exemptionsOf(row.lesson.exemptFrom),
        excludeIds,
        alongside: (byDay.get(row.dayOfWeek) ?? []).filter((other) => other !== index).map((other) => landings[other]!),
      }));

      const verdicts = await judgeLessons(
        tx,
        this.masters,
        { academicYearId: version.academicYearId, schoolId: version.schoolId, basis },
        items,
        // Answered from memory, one lesson after the other: without the pause the whole version is one stretch of the event loop.
        { reads: new ConflictReads(), breathe: createBreather() },
      );

      // What the database does NOT refuse among the three it is said to (D1 compares overlapping times of a class, a teacher and a room that holds one lesson at a time):
      // a room the school lets hold several lessons at once (shared, with seats, the rule on) is counted by the application and by no trigger, so a ROOM reason about one is a warning.
      const sharedMode = await readSharedMode(tx, { schoolId: version.schoolId });
      const sharedRooms = await readSharedSeats(tx, sharedMode, [...new Set(asked.flatMap((row) => (row.lesson.roomId ? [row.lesson.roomId] : [])))]);
      const refusedByTheDatabase = (refusal: LessonRefusal, row: AskedLesson): boolean =>
        REFUSED_BY_THE_DATABASE.includes(refusal.reason) &&
        // The pupils' ombyte and dusch between two lessons of one class that share no minute: the judge says GROUP (`pupilTime`), the trigger reads overlapping times only.
        refusal.params['pupilTime'] === undefined &&
        !(refusal.reason === 'ROOM' && row.lesson.roomId !== null && sharedRooms.has(row.lesson.roomId));

      // The class's break is a question about a class and a weekday, and the judge answers it for every lesson of the weekday (it asks the classes of all the lessons beside it): said once, on a lesson of
      // that class where the version has one, so that one class without a break is not a hundred lessons that break.
      const lunchHolder = new Map<string, number>();
      verdicts.forEach((verdict, index) => {
        for (const refusal of verdict.refusals) {
          if (refusal.reason !== 'LUNCH') continue;
          const key = JSON.stringify(refusal.params);
          const own = (at: number): boolean => groupName.get(asked[at]!.lesson.studentGroupId) === refusal.params['className'];
          const held = lunchHolder.get(key);
          if (held === undefined || (own(index) && !own(held))) lunchHolder.set(key, index);
        }
      });

      const byReason: Partial<Record<LessonRefusalReason, number>> = {};
      const breaking: Array<{ row: AskedLesson; reasons: RestoreBreak['reasons'] }> = [];
      verdicts.forEach((verdict, index) => {
        const reasons = verdict.refusals.filter(
          (refusal) => !refusedByTheDatabase(refusal, asked[index]!) && (refusal.reason !== 'LUNCH' || lunchHolder.get(JSON.stringify(refusal.params)) === index),
        );
        if (reasons.length === 0) return;
        for (const reason of new Set(reasons.map((refusal) => refusal.reason))) byReason[reason] = (byReason[reason] ?? 0) + 1;
        breaking.push({ row: asked[index]!, reasons: reasons.map((refusal) => ({ reason: refusal.reason, params: refusal.params, text: lessonRefusalText(refusal) })) });
      });
      breaking.sort((a, b) => a.row.dayOfWeek - b.row.dayOfWeek || a.row.startMinutes - b.row.startMinutes);

      const takesCalendarLessons =
        (await publishModeOf(tx, version.schoolId)) === 'DIRECT' &&
        (await restoreTakesCalendarRows(tx, { academicYearId: version.academicYearId, createdAt: version.createdAt, lessons }, new Date()));

      return {
        versionId: version.id,
        versionName: version.name,
        asked: asked.length,
        breaking: breaking.length,
        byReason,
        listed: breaking.slice(0, RESTORE_CHECK_LISTED).map(({ row, reasons }) => ({
          subjectName: subjectName.get(row.lesson.subjectId) ?? '',
          groupName: groupName.get(row.lesson.studentGroupId) ?? '',
          dayOfWeek: row.dayOfWeek,
          startTime: clockText(row.startMinutes),
          endTime: clockText(row.endMinutes),
          reasons,
        })),
        truncated: breaking.length > RESTORE_CHECK_LISTED,
        takesCalendarLessons,
      };
    });
  }
}
