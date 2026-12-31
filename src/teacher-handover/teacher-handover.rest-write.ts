import { Prisma, type PrismaClient, type TeacherAssignmentRole } from '@prisma/client';
import { lockExamApply } from '../exams/exam-planner.service';
import { profileWrites } from '../auth/admin-areas';
import { todayInZone } from '../common/utils/time';
import { schoolTimezone } from '../cover/cover-context';
import { lockTeachers } from '../cover/cover-decisions';
import { tellNewMentors } from '../family/leave-notices';
import { syncReplacementsInTransaction } from '../publication/activity-replacements';
import { dutySlotConstraintData, sortSlots, type DutySlot } from '../staffing/duty-slot';
import { lockStaffRow } from '../staffing/staff-lock';
import { lockSchedule, lockShiftsForUpdate } from '../supervision/supervision.service';
import { datedAction, dayBefore, shiftChange } from './handover-plan';
import {
  APPOINTER_AREAS,
  coverClashDate,
  dutyPrint,
  passesMeet,
  busyToTakeBack,
  readExamFacts,
  readSubstituteCovers,
  shiftPrint,
  type HandoverRest,
} from './teacher-handover.rest';
import type { HandoverRun, ItemWrite } from './teacher-handover.run';
import type { StepDeps } from './teacher-handover.step';

/*
 * THE LAST STEP FORWARD AND ITS WAY BACK for uppdrag, rastvaktspass, klasslärarskap and tentamensvakter (V2c2): one transaction each, under the run's year locks. The items
 * name the thing and how it stood, never a person: the two people are the run's. Undo puts a thing back only where it stands as the step left it.
 */

const asDay = (value: Date): string => value.toISOString().slice(0, 10);
const asDayOrNull = (value: Date | null): string | null => (value === null ? null : asDay(value));
const asDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const addDays = (day: string, days: number): string => asDay(new Date(asDate(day).getTime() + days * 86_400_000));
const clock = (value: Date): string => value.toISOString().slice(11, 16);

const DUTY_SLOTS = { slots: { select: { availabilityConstraint: { select: { dayOfWeek: true, startTime: true, endTime: true } } } } } as const;

const slotsOf = (duty: { slots: ReadonlyArray<{ availabilityConstraint: { dayOfWeek: number | null; startTime: Date; endTime: Date } }> }): DutySlot[] =>
  duty.slots.map(({ availabilityConstraint: at }) => ({ dayOfWeek: at.dayOfWeek!, startTime: clock(at.startTime), endTime: clock(at.endTime) }));

/** The times of a duty are constraints of its holder: taking the links takes the constraints (TeacherDutySlots_take_their_block), and new ones are the new holder's. */
async function dropSlots(tx: PrismaClient, teacherDutyId: string): Promise<void> {
  await tx.teacherDutySlot.deleteMany({ where: { teacherDutyId } });
}

async function addSlots(tx: PrismaClient, schoolId: string, teacherDutyId: string, userId: string, slots: readonly DutySlot[]): Promise<void> {
  if (slots.length === 0) return;
  const constraintIds: string[] = [];
  for (const slot of sortSlots(slots)) {
    const constraint = await tx.availabilityConstraint.create({ data: dutySlotConstraintData(schoolId, userId, slot), select: { id: true } });
    constraintIds.push(constraint.id);
  }
  await tx.teacherDutySlot.createMany({ data: constraintIds.map((availabilityConstraintId) => ({ schoolId, teacherDutyId, availabilityConstraintId })) });
}

const left = (kind: 'DUTY_LEFT' | 'SHIFT_LEFT' | 'CLASS_LEFT' | 'EXAM_LEFT' | 'UNDO_LEFT', refId: string, reason: string, g: number): ItemWrite => ({ kind, refId, wrote: { g }, reason });

/**
 * The locks of the writers by hand, in their order: the board's per teacher, the year's rota and its passes, the person. Taken after the step's own (enterStep), before any row is read
 * for writing.
 */
async function lockRest(tx: PrismaClient, run: HandoverRun, shiftIds: readonly string[], personId: string): Promise<void> {
  await lockTeachers(tx, [run.fromId, run.toId]);
  if (shiftIds.length > 0) {
    await lockSchedule(tx, run.academicYearId);
    for (const id of [...shiftIds].sort()) await lockShiftsForUpdate(tx, { id });
  }
  await lockStaffRow(tx, personId, 'uppdrag');
}

export async function writeRest(tx: PrismaClient, deps: StepDeps, run: HandoverRun, g: number, items: ItemWrite[]): Promise<void> {
  const rest = run.selection.rest!;
  const timezone = await schoolTimezone(tx, run.schoolId);
  const today = asDay(todayInZone(timezone));
  const year = await tx.academicYear.findUniqueOrThrow({ where: { id: run.academicYearId }, select: { startDate: true, endDate: true } });
  const dates = { startDate: asDay(year.startDate), endDate: asDay(year.endDate) };
  await lockRest(tx, run, rest.shifts, run.toId);
  await writeDuties(tx, deps, run, g, rest.duties, dates, items);
  await writeShifts(tx, run, g, rest.shifts, dates, timezone, items);
  await writeClasses(tx, run, g, rest.classes, today, items);
  await writeExams(tx, run, g, rest.exams, timezone, items);
}

async function writeDuties(tx: PrismaClient, deps: StepDeps, run: HandoverRun, g: number, ids: HandoverRest['duties'], dates: { startDate: string }, items: ItemWrite[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.$queryRaw`SELECT "id" FROM "TeacherDuties" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
  const rows = await tx.teacherDuty.findMany({ where: { id: { in: ids }, academicYearId: run.academicYearId }, include: DUTY_SLOTS });
  let mentors = false;
  for (const id of ids) {
    const duty = rows.find((row) => row.id === id);
    if (!duty || duty.userId !== run.fromId) {
      items.push(left('DUTY_LEFT', id, 'NOT_THE_LEAVING_TEACHER', g));
      continue;
    }
    const action = datedAction(asDayOrNull(duty.validFrom), asDayOrNull(duty.validTo), run.fromDate, dates.startDate);
    if (action === 'ENDED') continue;
    const slots = slotsOf(duty);
    if (action === 'MOVE') {
      await dropSlots(tx, id);
      await tx.teacherDuty.update({ where: { id }, data: { userId: run.toId } });
      await addSlots(tx, run.schoolId, id, run.toId, slots);
      items.push({ kind: 'DUTY', refId: id, wrote: { g, f: dutyPrint(duty) } });
    } else {
      // The leaving teacher's ends the day before, the successor's begins on the date: the same times for both, each for its own days.
      const until = asDate(dayBefore(run.fromDate));
      await tx.teacherDuty.update({ where: { id }, data: { validTo: until } });
      const created = await tx.teacherDuty.create({
        data: {
          schoolId: run.schoolId,
          userId: run.toId,
          academicYearId: run.academicYearId,
          kind: duty.kind,
          label: duty.label,
          minutesPerWeek: duty.minutesPerWeek,
          countsAsTeaching: duty.countsAsTeaching,
          subjectId: duty.subjectId,
          studentGroupId: duty.studentGroupId,
          note: duty.note,
          validFrom: asDate(run.fromDate),
          validTo: duty.validTo,
        },
        select: { id: true },
      });
      await addSlots(tx, run.schoolId, created.id, run.toId, slots);
      items.push({
        kind: 'DUTY',
        refId: id,
        newRefId: created.id,
        wrote: { g, to: asDayOrNull(duty.validTo), f: dutyPrint({ ...duty, validTo: until }), f2: dutyPrint({ ...duty, validFrom: asDate(run.fromDate) }) },
      });
    }
    mentors ||= duty.kind === 'MENTORSKAP';
  }
  if (mentors) await tellNewMentors(deps.notifications, tx, run.schoolId);
}

/** The passes of the year that the two teachers have, and the decisions that stand on the leaving teacher's: what every pass moved or put back is asked. */
async function readShifts(tx: PrismaClient, run: HandoverRun) {
  return tx.supervisionShift.findMany({ where: { academicYearId: run.academicYearId, userId: { in: [run.fromId, run.toId] } } });
}

async function writeShifts(
  tx: PrismaClient,
  run: HandoverRun,
  g: number,
  ids: HandoverRest['shifts'],
  dates: { startDate: string; endDate: string },
  timezone: string,
  items: ItemWrite[],
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await readShifts(tx, run);
  const theirs = rows.filter((row) => row.userId === run.toId);
  const covers = await readSubstituteCovers(tx, run.toId);
  const decisions = await tx.supervisionCover.findMany({ where: { shiftId: { in: ids }, endsAt: { gt: new Date() } }, select: { shiftId: true, date: true } });
  for (const id of ids) {
    const shift = rows.find((row) => row.id === id);
    if (!shift || shift.userId !== run.fromId) {
      items.push(left('SHIFT_LEFT', id, 'NOT_THE_LEAVING_TEACHER', g));
      continue;
    }
    const change = shiftChange(asDayOrNull(shift.validFrom), asDayOrNull(shift.validTo), run.fromDate, dates, shift.dayOfWeek);
    if (change.action === 'ENDED') continue;
    const first = change.changesFrom!;
    const last = asDayOrNull(shift.validTo) ?? dates.endDate;
    // In Pröva's order (teacher-handover.service.ts): a decision of the board first, the successor's own, then the successor's rota.
    const reason =
      decisions.some((row) => row.shiftId === id && asDay(row.date) >= first) || coverClashDate(shift, first, last, covers, timezone) !== null
        ? 'BOARD_DECISION'
        : theirs.some((other) => passesMeet({ ...shift, from: first, to: asDayOrNull(shift.validTo) }, other))
          ? 'SUPERVISION'
          : null;
    if (reason !== null) {
      items.push(left('SHIFT_LEFT', id, reason, g));
      continue;
    }
    if (change.action === 'MOVE') {
      await tx.supervisionShift.update({ where: { id }, data: { userId: run.toId } });
      items.push({ kind: 'SHIFT', refId: id, wrote: { g, f: shiftPrint(shift) } });
    } else {
      // A pass is dated by its weekday: the old one ends on its last pass before the first that changes hands.
      const until = asDate(addDays(first, -7));
      await tx.supervisionShift.update({ where: { id }, data: { validTo: until } });
      const created = await tx.supervisionShift.create({
        data: {
          schoolId: run.schoolId,
          academicYearId: run.academicYearId,
          areaId: shift.areaId,
          userId: run.toId,
          dayOfWeek: shift.dayOfWeek,
          startTime: shift.startTime,
          endTime: shift.endTime,
          validFrom: asDate(first),
          validTo: shift.validTo,
          note: shift.note,
        },
        select: { id: true },
      });
      items.push({
        kind: 'SHIFT',
        refId: id,
        newRefId: created.id,
        wrote: { g, to: asDayOrNull(shift.validTo), f: shiftPrint({ ...shift, validTo: until }), f2: shiftPrint({ ...shift, validFrom: asDate(first) }) },
      });
    }
  }
}

/**
 * A klasslärare is appointed, not dated: the successor is appointed now, by the one who presses; the leaving teacher is taken off only when the date is today or has passed. A successor who
 * already is the class's klasslärare is left as they are (appointing again would change whom the appointment runs as).
 */
async function writeClasses(tx: PrismaClient, run: HandoverRun, g: number, ids: HandoverRest['classes'], today: string, items: ItemWrite[]): Promise<void> {
  if (ids.length === 0) return;
  const successor = await tx.user.findUniqueOrThrow({ where: { id: run.toId }, select: { role: true } });
  const rows = await tx.classTeacherAppointment.findMany({ where: { studentGroupId: { in: ids }, userId: { in: [run.fromId, run.toId] } }, select: { id: true, studentGroupId: true, userId: true, updatedAt: true } });
  const canRun = APPOINTER_AREAS.every((area) => profileWrites(run.user.adminProfile, area));
  for (const groupId of ids) {
    const mine = rows.find((row) => row.studentGroupId === groupId && row.userId === run.fromId);
    if (!mine) {
      items.push(left('CLASS_LEFT', groupId, 'NOT_THE_LEAVING_TEACHER', g));
      continue;
    }
    if (successor.role !== 'TEACHER') {
      items.push(left('CLASS_LEFT', groupId, 'SUCCESSOR_NOT_CLASS_TEACHER', g));
      continue;
    }
    const already = rows.some((row) => row.studentGroupId === groupId && row.userId === run.toId);
    if (!already && !canRun) {
      items.push(left('CLASS_LEFT', groupId, 'APPOINTER_CANNOT_RUN', g));
      continue;
    }
    const wrote: Record<string, string | number | boolean> = { g };
    if (!already) {
      // Somebody may appoint the successor on the klasslärare page while this step runs: then they are klasslärare already, and the step goes on.
      const [created] = await tx.classTeacherAppointment.createManyAndReturn({
        data: [{ schoolId: run.schoolId, academicYearId: run.academicYearId, studentGroupId: groupId, userId: run.toId, appointedByUserId: run.user.userId ?? null }],
        skipDuplicates: true,
        select: { updatedAt: true },
      });
      if (created) wrote.add = created.updatedAt.toISOString();
    }
    if (run.fromDate <= today) {
      await tx.classTeacherAppointment.deleteMany({ where: { id: mine.id } });
      wrote.rem = true;
      if (mine.updatedAt) wrote.was = mine.updatedAt.toISOString();
    }
    if (wrote.add !== undefined || wrote.rem !== undefined) items.push({ kind: 'CLASS', refId: groupId, wrote });
  }
}

async function writeExams(tx: PrismaClient, run: HandoverRun, g: number, ids: HandoverRest['exams'], timezone: string, items: ItemWrite[]): Promise<void> {
  if (ids.length === 0) return;
  // The planner asks who is free and then writes under this lock: without it, it can name the successor for a sitting at the hour of one given here. Before the exam rows:
  // the planner holds it while it writes one.
  await lockExamApply(tx, run.academicYearId);
  await tx.$queryRaw`SELECT "id" FROM "Exams" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
  const facts = await readExamFacts(tx, { schoolId: run.schoolId, academicYearId: run.academicYearId, fromId: run.fromId, toId: run.toId, fromDate: run.fromDate, timezone });
  for (const examId of ids) {
    const fact = facts.find((candidate) => candidate.examId === examId);
    if (!fact) {
      items.push(left('EXAM_LEFT', examId, 'NOT_THE_LEAVING_TEACHER', g));
      continue;
    }
    if (fact.status === 'ENDED') continue;
    if (fact.status === 'LEFT') {
      items.push(left('EXAM_LEFT', examId, fact.blocked!, g));
      continue;
    }
    const groups = await swapInvigilator(tx, run.schoolId, examId, fact.roomId, run.fromId, run.toId);
    items.push({ kind: 'EXAM', refId: examId, wrote: { g, room: fact.roomId, t: groups } });
  }
}

/** A group of the exam's activity whose responsible teachers were changed: the role the one who left had, and the role the one who took over had already, if any. */
type Swapped = [groupId: string, role: TeacherAssignmentRole, had: TeacherAssignmentRole | null];

/** The exam's activity, when it stands: its responsible teachers are the invigilators of the rooms each class sits in, and the replacement lessons follow them. */
async function activityOf(tx: PrismaClient, examId: string): Promise<{ id: string; batchId: string } | null> {
  const exam = await tx.exam.findUnique({ where: { id: examId }, select: { activity: { select: { id: true, batchId: true, removedAt: true } } } });
  return exam?.activity && exam.activity.removedAt === null ? exam.activity : null;
}

async function setInvigilator(tx: PrismaClient, schoolId: string, examId: string, roomId: string, outId: string, inId: string): Promise<void> {
  await tx.examInvigilator.deleteMany({ where: { examId, roomId, teacherId: outId } });
  await tx.examInvigilator.create({ data: { examId, roomId, teacherId: inId, schoolId } });
}

async function swapInvigilator(tx: PrismaClient, schoolId: string, examId: string, roomId: string, outId: string, inId: string): Promise<Swapped[]> {
  await setInvigilator(tx, schoolId, examId, roomId, outId, inId);
  const activity = await activityOf(tx, examId);
  if (!activity) return [];
  const rows = await tx.scheduleActivityTeacher.findMany({ where: { activityId: activity.id, teacherId: { in: [outId, inId] } } });
  const swapped: Swapped[] = [];
  for (const row of rows.filter((candidate) => candidate.teacherId === outId)) {
    const there = rows.find((candidate) => candidate.teacherId === inId && candidate.studentGroupId === row.studentGroupId);
    const key = { activityId: activity.id, studentGroupId: row.studentGroupId };
    await tx.scheduleActivityTeacher.deleteMany({ where: { ...key, teacherId: outId } });
    if (!there) await tx.scheduleActivityTeacher.create({ data: { ...key, schoolId, teacherId: inId, role: row.role } });
    // The lead goes along: a class has one, and the successor takes it over from the one leaving.
    else if (row.role === 'LEAD') await tx.scheduleActivityTeacher.updateMany({ where: { ...key, teacherId: inId }, data: { role: 'LEAD' } });
    swapped.push([row.studentGroupId, row.role, there?.role ?? null]);
  }
  await syncReplacementsInTransaction(tx, schoolId, activity.batchId);
  return swapped;
}

async function swapBack(tx: PrismaClient, schoolId: string, examId: string, roomId: string, fromId: string, toId: string, groups: readonly Swapped[]): Promise<void> {
  await setInvigilator(tx, schoolId, examId, roomId, toId, fromId);
  const activity = await activityOf(tx, examId);
  if (!activity) return;
  for (const [studentGroupId, role, had] of groups) {
    const key = { activityId: activity.id, studentGroupId };
    if (had === null) await tx.scheduleActivityTeacher.deleteMany({ where: { ...key, teacherId: toId } });
    else await tx.scheduleActivityTeacher.updateMany({ where: { ...key, teacherId: toId }, data: { role: had } });
    await tx.scheduleActivityTeacher.createMany({ data: [{ ...key, schoolId, teacherId: fromId, role }], skipDuplicates: true });
  }
  await syncReplacementsInTransaction(tx, schoolId, activity.batchId);
}

/** The step's way back. Each thing is put back only where it stands as the step left it; what somebody has changed since stays, and is said. */
export async function undoRest(tx: PrismaClient, deps: StepDeps, run: HandoverRun, g: number, items: ItemWrite[]): Promise<void> {
  const written = (
    await tx.teacherHandoverItem.findMany({
      where: { handoverId: run.runId, kind: { in: ['DUTY', 'SHIFT', 'CLASS', 'EXAM'] } },
      select: { kind: true, refId: true, newRefId: true, wrote: true },
      orderBy: [{ kind: 'asc' }, { refId: 'asc' }],
    })
  ).map((item) => ({ ...item, wrote: item.wrote as { g?: number; u?: boolean; f?: string; f2?: string; to?: string | null; add?: string; rem?: boolean; was?: string; room?: string; t?: Swapped[] } }));
  const mine = written.filter((item) => item.wrote.g === g && item.wrote.u !== true);
  const of = (kind: string) => mine.filter((item) => item.kind === kind);
  const timezone = await schoolTimezone(tx, run.schoolId);
  const year = await tx.academicYear.findUniqueOrThrow({ where: { id: run.academicYearId }, select: { endDate: true } });
  await lockRest(tx, run, of('SHIFT').flatMap((item) => [item.refId, ...(item.newRefId === null ? [] : [item.newRefId])]), run.fromId);

  let mentors = false;
  for (const item of of('DUTY')) {
    const rows = await tx.teacherDuty.findMany({ where: { id: { in: [item.refId, ...(item.newRefId === null ? [] : [item.newRefId])] } }, include: DUTY_SLOTS });
    const old = rows.find((row) => row.id === item.refId);
    const added = rows.find((row) => row.id === item.newRefId);
    const holder = item.newRefId === null ? run.toId : run.fromId;
    const stands = old !== undefined && old.userId === holder && dutyPrint(old) === item.wrote.f && (item.newRefId === null || (added !== undefined && added.userId === run.toId && dutyPrint(added) === item.wrote.f2));
    if (!stands) {
      items.push(left('UNDO_LEFT', item.refId, 'ROW_CHANGED', g));
      continue;
    }
    if (item.newRefId === null) {
      await dropSlots(tx, old.id);
      await tx.teacherDuty.update({ where: { id: old.id }, data: { userId: run.fromId } });
      await addSlots(tx, run.schoolId, old.id, run.fromId, slotsOf(old));
    } else {
      await dropSlots(tx, added!.id);
      await tx.teacherDuty.delete({ where: { id: added!.id } });
      await tx.teacherDuty.update({ where: { id: old.id }, data: { validTo: item.wrote.to ? asDate(item.wrote.to) : null } });
    }
    mentors ||= old.kind === 'MENTORSKAP';
  }
  if (mentors) await tellNewMentors(deps.notifications, tx, run.schoolId);

  if (of('SHIFT').length > 0) {
    const covers = await readSubstituteCovers(tx, run.fromId);
    const yearEnd = asDay(year.endDate);
    for (const item of of('SHIFT')) {
      const rows = await readShifts(tx, run);
      const old = rows.find((row) => row.id === item.refId);
      const added = rows.find((row) => row.id === item.newRefId);
      const holder = item.newRefId === null ? run.toId : run.fromId;
      const stands = old !== undefined && old.userId === holder && shiftPrint(old) === item.wrote.f && (item.newRefId === null || (added !== undefined && added.userId === run.toId && shiftPrint(added) === item.wrote.f2));
      if (!stands) {
        items.push(left('UNDO_LEFT', item.refId, 'ROW_CHANGED', g));
        continue;
      }
      // What the leaving teacher gets back: the whole pass, or the part of it the successor's row holds.
      const back = item.newRefId === null ? old : added!;
      const to = item.newRefId === null ? asDayOrNull(old.validTo) : (item.wrote.to ?? null);
      const from = asDayOrNull(back.validFrom);
      // A decision the board has made on the successor's pass is about them: it has to be undone on the board first. A row that would be deleted keeps any decision it has.
      const decided = await tx.supervisionCover.count({ where: { shiftId: back.id, ...(item.newRefId === null ? { endsAt: { gt: new Date() } } : {}) } });
      const meets = rows.some((other) => other.userId === run.fromId && other.id !== old.id && passesMeet({ ...back, from, to }, other));
      const reason = decided > 0 ? 'BOARD_DECISION' : meets ? 'SUPERVISION' : coverClashDate(back, from ?? run.fromDate, to ?? yearEnd, covers, timezone) !== null ? 'BOARD_DECISION' : null;
      if (reason !== null) {
        items.push(left('UNDO_LEFT', item.refId, reason, g));
        continue;
      }
      if (item.newRefId === null) {
        await tx.supervisionShift.update({ where: { id: old.id }, data: { userId: run.fromId } });
      } else {
        await tx.supervisionShift.delete({ where: { id: added!.id } });
        await tx.supervisionShift.update({ where: { id: old.id }, data: { validTo: to === null ? null : asDate(to) } });
      }
    }
  }

  for (const item of of('CLASS')) {
    const rows = await tx.classTeacherAppointment.findMany({ where: { studentGroupId: item.refId }, select: { id: true, userId: true, updatedAt: true } });
    const theirs = rows.find((row) => row.userId === run.toId);
    let leftBecause: 'CANNOT_APPOINT' | 'ROW_CHANGED' | 'CLASS_WOULD_HAVE_NONE' | null = null;
    let others = rows.filter((row) => row.userId !== run.toId).length;
    if (item.wrote.rem && !rows.some((row) => row.userId === run.fromId)) {
      // The same questions the database asks of an appointment (class_teacher_appointment_guard), so that a no is said and does not stop the undo.
      const [person, group] = await Promise.all([
        tx.user.findUnique({ where: { id: run.fromId }, select: { role: true, isActive: true } }),
        tx.studentGroup.findUnique({ where: { id: item.refId }, select: { kind: true, halfOfId: true } }),
      ]);
      if (!person?.isActive || person.role !== 'TEACHER' || group?.kind !== 'CLASS' || group.halfOfId !== null) {
        leftBecause = 'CANNOT_APPOINT';
      } else {
        const given = await tx.classTeacherAppointment.create({
          data: { schoolId: run.schoolId, academicYearId: run.academicYearId, studentGroupId: item.refId, userId: run.fromId, appointedByUserId: run.user.userId ?? null },
          select: { updatedAt: true },
        });
        others += 1;
        // A run before this one may have made the appointment given back here: it is the same one to its own Ångra, not one somebody has made again.
        if (item.wrote.was !== undefined) {
          await tx.$executeRaw(Prisma.sql`
            UPDATE "TeacherHandoverItems" SET "wrote" = jsonb_set("wrote", '{add}', to_jsonb(${given.updatedAt.toISOString()}::text))
             WHERE "schoolId" = ${run.schoolId}::uuid AND "kind" = 'CLASS' AND "refId" = ${item.refId}::uuid AND "handoverId" <> ${run.runId}::uuid AND "wrote" ->> 'add' = ${item.wrote.was}`);
        }
      }
    }
    // Only an appointment the run made itself, that nobody has made again since, and never the class's last one.
    if (item.wrote.add !== undefined && theirs) {
      if (theirs.updatedAt.toISOString() !== item.wrote.add) leftBecause ??= 'ROW_CHANGED';
      else if (others === 0) leftBecause ??= 'CLASS_WOULD_HAVE_NONE';
      else await tx.classTeacherAppointment.deleteMany({ where: { id: theirs.id } });
    }
    if (leftBecause !== null) items.push(left('UNDO_LEFT', item.refId, leftBecause, g));
  }

  const exams = of('EXAM').map((item) => item.refId);
  if (exams.length > 0) {
    // As in writeExams: the planner can else name the leaving teacher, between the question and the swap, for a sitting at the hour of a vakt given back here.
    await lockExamApply(tx, run.academicYearId);
    await tx.$queryRaw`SELECT "id" FROM "Exams" WHERE "id" = ANY(${exams}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;
  }
  const busy = exams.length === 0 ? new Map<string, unknown>() : await busyToTakeBack(tx, { schoolId: run.schoolId, academicYearId: run.academicYearId, holderId: run.toId, toId: run.fromId, fromDate: run.fromDate, timezone, examIds: exams });
  for (const item of of('EXAM')) {
    const room = item.wrote.room!;
    const theirs = await tx.examInvigilator.findMany({ where: { examId: item.refId, teacherId: { in: [run.fromId, run.toId] } }, select: { teacherId: true, roomId: true } });
    const stands = theirs.length === 1 && theirs[0]!.teacherId === run.toId && theirs[0]!.roomId === room;
    if (!stands) {
      items.push(left('UNDO_LEFT', item.refId, 'ROW_CHANGED', g));
      continue;
    }
    if (busy.has(item.refId)) {
      items.push(left('UNDO_LEFT', item.refId, 'LEAVING_BUSY', g));
      continue;
    }
    await swapBack(tx, run.schoolId, item.refId, room, run.fromId, run.toId, item.wrote.t ?? []);
  }
}
