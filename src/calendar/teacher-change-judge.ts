import type { PrismaClient } from '@prisma/client';
import { isRowId, type PlacementLock } from '../common/placement-locks';
import { batchedQualificationSource, lessonQualificationFindings } from '../staffing/staffing-enforcement';
import type { StaffingFinding, StaffingRole } from '../staffing/staffing-checks';
import type { YearBounds } from '../staffing/teaching-weeks';
import { lessonClashesOf } from '../supervision/lesson-clashes';
import { ConflictReads } from './conflict-reads';
import { availabilityResourceOf, changeoverAlone, corridorOfYear, gradeNumberingOf, holdsOfOtherSchools, lunchRefusalOf, type JudgeWorld, type LessonRefusalParams } from './lesson-judge';
import type { DayLesson, MasterLessonsService, MasterLessonConflict } from './master-lessons.service';
import { readsOfTransaction } from './lunch-break-reads';

/*
 * THE TEACHER'S QUESTIONS (V2a, M2). A change of WHO teaches a lesson asks only what hangs on the teacher: the new teacher's clash (the clash rule's own teacher arm, with the corridor between two
 * lessons), their weekly unavailability, their rastvakt passes, another school's hold on them, and their behörighet. A closed room, a closed class, the class's lunch break, the frame and the day's
 * caps stood before the change and refuse nothing. A lesson that the change makes the school's own may take a class's break on paper: that is told and refuses nothing. Pröva en överlämning asks this, and the write
 * of the handover (V2b) asks the same, so that what Pröva says goes is what is written.
 *
 * The lessons are judged in one order (weekday, start, id) and each that goes is held against the ones after it as the new teacher's: the write that moves them one at a time would refuse the
 * second of two that stand at once, so the answer says the same. Reads; writes nothing.
 */

/** A lesson as it stands now: its teachers and its own weeks. */
export interface TeacherChangeLesson extends DayLesson {
  dayOfWeek: number;
}

export interface TeacherChange {
  lesson: TeacherChangeLesson;
  /** Who teaches it after the change. */
  teacherId: string | null;
  coTeacherId: string | null;
  /** The first day of the part that changes; null when the whole lesson does. */
  from: Date | null;
  /** A parked lesson stands nowhere: only behörighet is asked of it. */
  parked?: boolean;
  /** The change makes the lesson the school's own (it was Generera's and unlocked), which Generera keeps as a lock: the class's break is asked of it, to be told. */
  locks?: boolean;
}

/** The other lesson a clash is with. */
export interface TeacherChangeOther {
  subjectName: string;
  groupName: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: string;
  startDate: Date | null;
  endDate: Date | null;
}

export type TeacherObstacle =
  /** `minutes`: CHANGEOVER, the minutes the school asks between the two. */
  | { kind: 'LESSON' | 'CHANGEOVER'; other: TeacherChangeOther | null; minutes?: number }
  | { kind: 'UNAVAILABLE' }
  | { kind: 'SUPERVISION'; areaName: string; dayOfWeek: number; startTime: Date; endTime: Date; validFrom: Date | null; validTo: Date | null }
  | { kind: 'OTHER_SCHOOL'; schools: string[]; dayOfWeek: number; startTime: string; endTime: string }
  | { kind: 'NOT_QUALIFIED'; params: StaffingFinding['params'] };

export interface TeacherChangeVerdict {
  ok: boolean;
  obstacles: TeacherObstacle[];
  /** The class's break the lock would take on paper, as LUNCH_BREAK_TAKEN says it. */
  lunchTaken?: LessonRefusalParams;
  /** The förläggningar the new teacher already holds then, of a lesson that goes: told, and never an obstacle (Generera refuses while the two stand). */
  onPlacements?: PlacementLock[];
}

/** The rows the new teacher holds among `hits`: a lesson that goes is kept, so no changeover is asked of it against a row with a room (lesson-judge.ts changeoverAlone). */
function rowsOfTeacher(hits: readonly MasterLessonConflict[], rows: ReadonlyMap<string, PlacementLock>): PlacementLock[] {
  const found = new Set<PlacementLock>();
  for (const hit of hits) {
    const row = hit.kind === 'TEACHER' && hit.masterLessonId ? rows.get(hit.masterLessonId) : undefined;
    if (row && !changeoverAlone(hit, row)) found.add(row);
  }
  return [...found];
}

const minutes = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const clockMinutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const day = (value: Date | null): string | null => (value === null ? null : value.toISOString().slice(0, 10));

export async function judgeTeacherChanges(
  tx: PrismaClient,
  masters: Pick<MasterLessonsService, 'findConflicts' | 'readWholeDay'>,
  world: JudgeWorld & { year: YearBounds },
  changes: readonly TeacherChange[],
  options: { forWrite?: boolean } = {},
): Promise<TeacherChangeVerdict[]> {
  const newTeachersOf = ({ teacherId, coTeacherId, lesson }: TeacherChange): string[] =>
    [...new Set([teacherId, coTeacherId])].filter((id): id is string => id !== null && id !== lesson.teacherId && id !== lesson.coTeacherId);
  const assigneesOf = ({ teacherId, coTeacherId, lesson }: TeacherChange): { userId: string; role: StaffingRole }[] => [
    ...(teacherId !== null && teacherId !== lesson.teacherId ? [{ userId: teacherId, role: 'TEACHER' as const }] : []),
    ...(coTeacherId !== null && coTeacherId !== lesson.coTeacherId ? [{ userId: coTeacherId, role: 'CO_TEACHER' as const }] : []),
  ];
  const newTeachers = [...new Set(changes.flatMap(newTeachersOf))];
  const reads = new ConflictReads();
  const corridor = corridorOfYear(tx, world, reads);
  const gradeNumbering = world.gradeNumbering ?? (await gradeNumberingOf(tx, world.academicYearId));
  const holds =
    newTeachers.length === 0
      ? []
      : (await holdsOfOtherSchools(tx, world)).holds.filter((hold) => hold.resourceKind === 'TEACHER' && newTeachers.includes(hold.resourceId));
  const shifts =
    newTeachers.length === 0
      ? []
      : await tx.supervisionShift.findMany({
          where: { academicYearId: world.academicYearId, userId: { in: newTeachers } },
          select: { userId: true, dayOfWeek: true, startTime: true, endTime: true, validFrom: true, validTo: true, area: { select: { name: true } } },
          orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
        });
  const source = batchedQualificationSource(
    tx,
    world.schoolId,
    changes.map(({ lesson }) => ({
      subjectId: lesson.subjectId,
      groupIds: [lesson.studentGroupId, ...lesson.extraGroups.map((entry) => entry.studentGroupId)],
      studentIds: lesson.participants.map((entry) => entry.studentId),
    })),
  );
  // The year's förläggningar, where the caller gives them (Pröva): held beside the lessons, and told of the lessons that go.
  const placed = world.placed && changes.some((change) => !change.parked && newTeachersOf(change).length > 0) ? await world.placed() : undefined;
  const rowById = new Map((placed?.placements ?? []).map((row) => [row.id, row] as const));
  // Each weekday is read once, whole, and every later ask takes its own exclusions from it.
  const placedDays = new Set(changes.filter((change) => !change.parked && newTeachersOf(change).length > 0).map((change) => change.lesson.dayOfWeek));
  for (const weekday of placedDays) await reads.readDayWhole(world.academicYearId, weekday, () => masters.readWholeDay(tx, world.academicYearId, weekday));

  const order = changes
    .map((_, index) => index)
    .sort((a, b) => {
      const left = changes[a]!.lesson;
      const right = changes[b]!.lesson;
      return left.dayOfWeek - right.dayOfWeek || minutes(left.startTime) - minutes(right.startTime) || left.id.localeCompare(right.id);
    });
  const verdicts: TeacherChangeVerdict[] = changes.map(() => ({ ok: true, obstacles: [] }));
  /** The lessons that go, as they will stand. */
  const moved: TeacherChangeLesson[] = [];
  const locked: TeacherChangeLesson[] = [];
  const hitsOf = new Map<number, MasterLessonConflict[]>();
  const lunchReads = readsOfTransaction(tx);

  for (const index of order) {
    const change = changes[index]!;
    const { lesson } = change;
    const verdict = verdicts[index]!;
    const theirs = newTeachersOf(change);
    const startDate = change.from ?? lesson.startDate;

    if (!change.parked && theirs.length > 0) {
      const sameDay = moved.filter((other) => other.dayOfWeek === lesson.dayOfWeek);
      const hits = await masters.findConflicts(
        tx,
        world.basis,
        { id: lesson.id, academicYearId: world.academicYearId, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
        {
          dayOfWeek: lesson.dayOfWeek,
          startMinutes: minutes(lesson.startTime),
          endMinutes: minutes(lesson.endTime),
          teacherId: theirs[0]!,
          coTeacherId: theirs[1] ?? null,
          roomId: null,
          extraGroupIds: [],
          studentIds: [],
          recurrence: lesson.recurrence,
          startDate,
          endDate: lesson.endDate,
        },
        { reads, corridor, excludeIds: sameDay.map((other) => other.id), alongside: sameDay, ...(placed ? { placed } : {}) },
      );
      const mine = hits.filter(
        (hit) => !(hit.masterLessonId && isRowId(hit.masterLessonId)) && (hit.kind === 'TEACHER' || (hit.kind === 'AVAILABILITY' && availabilityResourceOf(hit.message) === 'TEACHER')),
      );
      hitsOf.set(index, mine);
      const held = rowsOfTeacher(hits, rowById);
      if (held.length > 0) verdict.onPlacements = held;
      for (const shift of shifts.filter((row) => theirs.includes(row.userId))) {
        const clashes = lessonClashesOf(
          { userId: shift.userId, dayOfWeek: shift.dayOfWeek, start: minutes(shift.startTime), end: minutes(shift.endTime), validFrom: day(shift.validFrom), validTo: day(shift.validTo) },
          [{ teacherIds: theirs, dayOfWeek: lesson.dayOfWeek, start: minutes(lesson.startTime), end: minutes(lesson.endTime), startDate: day(startDate), endDate: day(lesson.endDate), subject: '', group: '' }],
        );
        if (clashes.length > 0) {
          verdict.obstacles.push({ kind: 'SUPERVISION', areaName: shift.area.name, dayOfWeek: shift.dayOfWeek, startTime: shift.startTime, endTime: shift.endTime, validFrom: shift.validFrom, validTo: shift.validTo });
        }
      }
      for (const hold of holds) {
        if (!theirs.includes(hold.resourceId) || hold.dayOfWeek !== lesson.dayOfWeek) continue;
        if (minutes(lesson.startTime) < clockMinutes(hold.endTime) && clockMinutes(hold.startTime) < minutes(lesson.endTime)) {
          verdict.obstacles.push({ kind: 'OTHER_SCHOOL', schools: hold.schools, dayOfWeek: hold.dayOfWeek, startTime: hold.startTime.slice(0, 5), endTime: hold.endTime.slice(0, 5) });
        }
      }
    }

    const assignees = assigneesOf(change);
    const findings = await lessonQualificationFindings(
      tx,
      {
        schoolId: world.schoolId,
        academicYearId: world.academicYearId,
        subjectId: lesson.subjectId,
        groupIds: [lesson.studentGroupId, ...lesson.extraGroups.map((entry) => entry.studentGroupId)],
        studentIds: lesson.participants.map((entry) => entry.studentId),
        assignees,
        window: world.year,
        gradeNumbering,
        rosters: world.basis,
      },
      source,
    );
    for (const finding of findings) if (finding.mode === 'REFUSE') verdict.obstacles.push({ kind: 'NOT_QUALIFIED', params: finding.params });

    const stays = (hitsOf.get(index)?.length ?? 0) + verdict.obstacles.length > 0;
    verdict.ok = !stays;
    if (stays) {
      delete verdict.onPlacements;
      continue;
    }
    if (!change.parked) moved.push({ ...lesson, teacherId: change.teacherId, coTeacherId: change.coTeacherId, startDate });
    if (!change.locks || change.parked) continue;
    // A lock takes the class's break from the whole lesson, as it stands now, and from the ones locked before it on that weekday.
    const before = locked.filter((other) => other.dayOfWeek === lesson.dayOfWeek);
    const stands = {
      dayOfWeek: lesson.dayOfWeek,
      startMinutes: minutes(lesson.startTime),
      endMinutes: minutes(lesson.endTime),
      teacherId: lesson.teacherId,
      roomId: lesson.roomId,
      recurrence: lesson.recurrence,
      startDate: lesson.startDate,
      endDate: lesson.endDate,
    };
    const answer = await lunchRefusalOf(
      tx,
      world,
      { lesson: { id: lesson.id, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId }, candidate: stands, stands, locks: true, excludeIds: before.map((other) => other.id), alongside: before },
      { reads, lunchReads, forWrite: options.forWrite === true, lockRows: options.forWrite === true ? changes.map((entry) => entry.lesson.id).sort() : [] },
    );
    const taken = answer.refusal?.params ?? answer.taken;
    if (taken) verdict.lunchTaken = taken;
    locked.push(lesson);
  }

  // The lessons the clashes are with, named in one read.
  const otherIds = [...new Set([...hitsOf.values()].flatMap((hits) => hits.flatMap((hit) => (hit.masterLessonId ? [hit.masterLessonId] : []))))];
  const rows =
    otherIds.length === 0
      ? []
      : await tx.masterLesson.findMany({
          where: { id: { in: otherIds } },
          select: { id: true, dayOfWeek: true, startTime: true, endTime: true, recurrence: true, startDate: true, endDate: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } },
        });
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const [index, hits] of hitsOf) {
    const obstacles = hits.map((hit): TeacherObstacle => {
      if (hit.kind === 'AVAILABILITY') return { kind: 'UNAVAILABLE' };
      const row = hit.masterLessonId === undefined ? undefined : byId.get(hit.masterLessonId);
      return {
        kind: hit.corridorMinutes === undefined ? 'LESSON' : 'CHANGEOVER',
        ...(hit.corridorMinutes === undefined ? {} : { minutes: hit.corridorMinutes }),
        other: row
          ? { subjectName: row.subject.name, groupName: row.studentGroup.name, dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime, recurrence: row.recurrence, startDate: row.startDate, endDate: row.endDate }
          : null,
      };
    });
    verdicts[index]!.obstacles.unshift(...obstacles);
  }
  return verdicts;
}

/**
 * The other way round: the förläggningar that go to the new teacher with their posts and that no lesson is written from, held against the lessons the teacher has already and Generera keeps.
 * Asked only of a lesson whose hour is within an hour of one (the widest changeover a school can write), so a handover with none asks nothing.
 */
export async function rowsOnStandingLessons<T extends TeacherChangeLesson>(
  tx: PrismaClient,
  masters: Pick<MasterLessonsService, 'findConflicts' | 'readWholeDay'>,
  world: Pick<JudgeWorld, 'academicYearId' | 'schoolId' | 'basis'>,
  teacherId: string,
  lessons: readonly T[],
  moving: readonly PlacementLock[],
): Promise<Array<{ lesson: T; row: PlacementLock }>> {
  const reads = new ConflictReads();
  const corridor = corridorOfYear(tx, world, reads);
  const out: Array<{ lesson: T; row: PlacementLock }> = [];
  for (const lesson of lessons) {
    const startMinutes = minutes(lesson.startTime);
    const endMinutes = minutes(lesson.endTime);
    const near = moving.filter((row) => row.dayOfWeek === lesson.dayOfWeek && row.startMinutes < endMinutes + 60 && startMinutes < row.endMinutes + 60);
    if (near.length === 0) continue;
    // Each weekday is read once, not once a lesson (conflict-reads.ts readDayWhole).
    await reads.readDayWhole(world.academicYearId, lesson.dayOfWeek, () => masters.readWholeDay(tx, world.academicYearId, lesson.dayOfWeek));
    const hits = await masters.findConflicts(
      tx,
      world.basis,
      { id: lesson.id, academicYearId: world.academicYearId, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
      {
        dayOfWeek: lesson.dayOfWeek,
        startMinutes,
        endMinutes,
        teacherId,
        roomId: null,
        extraGroupIds: [],
        studentIds: [],
        recurrence: lesson.recurrence,
        startDate: lesson.startDate,
        endDate: lesson.endDate,
      },
      { reads, corridor, placed: { placements: near, countedByRow: new Map() } },
    );
    for (const row of rowsOfTeacher(hits, new Map(near.map((entry) => [entry.id, entry])))) out.push({ lesson, row });
  }
  return out;
}
