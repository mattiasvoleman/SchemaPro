import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { parseDateString, parseTimeString, toWallClock, todayInZone, zonedTimeToUtc } from '../common/utils/time';
import { lockTeachersTogether } from '../cover/cover-decisions';
import { schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';
import { readYearBoundsForShare } from '../resources/academic-year-bounds';
import { postOn } from '../staffing/employment-periods';
import { lockStaffRow } from '../staffing/staff-lock';
import { teacherWhere } from '../staffing/teaching-staff';
import type { CreateSupervisionBatchDto, UndoSupervisionBatchDto } from './dto/supervision.dto';
import {
  basisOf,
  cutGap,
  followsOn,
  inRuns,
  proposalSteps,
  ramLeftFor,
  ramRefusal,
  refusalOf,
  sitePair,
  uppdragCuts,
  type AwaySpan,
  type CoverBooking,
  type Engagement,
  type PartOfGap,
  type Proposal,
  type ProposalGap,
  type ProposalInput,
  type ProposalTeacher,
  type RamSpan,
  type Refusal,
} from './supervision-proposal';
import {
  assertDates,
  assertWindow,
  datesOnTheWeekday,
  lockSchedule,
  MAX_SHIFTS_PER_YEAR,
  readRotaSchedule,
  rethrowShiftError,
  shiftView,
  SUPERVISION_SHIFT_LIMIT,
  SUPERVISION_TEACHER_INACTIVE,
  SUPERVISION_YEAR_NOT_FOUND,
  type SupervisionShiftView,
} from './supervision.service';
import { closedFor } from './supervision-coverage';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import { chargedShift, supervisionOfTeachers, type LoadShift } from './supervision-load';

/**
 * FÖRESLÅ RASTVAKTER (G4): the rows behind the proposal, the batch that writes
 * what the administrator kept, and Ångra.
 *
 * The proposal reads and writes nothing. The batch takes the same locks as a
 * pass by hand, in the same order, reads everything again under them and asks
 * each row what the proposal asked it, so a preview that has gone stale is
 * refused with its reason and nothing is written. A row that stands for several
 * parts is asked part by part and written as one pass. Ångra removes only a pass
 * that still stands as it was made and that the vikarietavla has decided
 * nothing about; the others are named.
 */

export const SUPERVISION_GAP_FILLED = 'SUPERVISION_GAP_FILLED';
export const SUPERVISION_PROPOSAL_STALE = 'SUPERVISION_PROPOSAL_STALE';

const asDay = (value: Date) => value.toISOString().slice(0, 10);
const dayOrNull = (value: Date | null) => (value === null ? null : asDay(value));
const minutesOfTime = (value: Date) => value.getUTCHours() * 60 + value.getUTCMinutes();
const minutesOfClock = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (day: string, days: number) => asDay(new Date(parseDateString(day).getTime() + days * DAY_MS));
const isoWeekday = (day: string) => parseDateString(day).getUTCDay() || 7;
const onOrAfter = (day: string, weekday: number) => addDays(day, (weekday - isoWeekday(day) + 7) % 7);

/** A gap as the proposal asks it, with the dates a pass made for it is written with, and which gap it was cut from. */
export interface ServiceGap extends ProposalGap, PartOfGap {
  validFrom: string | null;
  validTo: string | null;
}

export interface ProposedShiftView {
  areaId: string;
  userId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  validFrom: string | null;
  validTo: string | null;
  /** The first and the last date the pass would run on. */
  from: string;
  to: string;
  /** The parts the row stands for, each with its first and last date, in order: one where nothing was joined. */
  parts: { from: string; to: string }[];
  /** Rastvakt minutes a week the teacher has before it, the rows above counted. */
  minutesBefore: number;
  /** Left of the uppdrag's minutes a week before it; null where no teacher has such an uppdrag. */
  ramLeft: number | null;
}

export interface UnfilledGapView {
  areaId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  from: string;
  to: string;
  missing: number;
  reasons: Partial<Record<Refusal, number>>;
}

export interface SupervisionProposalView {
  basis: 'UPPDRAG' | 'ALL_TEACHERS';
  shifts: ProposedShiftView[];
  unfilled: UnfilledGapView[];
}

export interface UndoResult {
  removed: string[];
  kept: { id: string; reason: 'CHANGED' | 'HAS_COVER' }[];
}

interface Basis extends ProposalInput<ServiceGap> {
  /** Every active teacher of the school, also one the proposal does not ask. */
  active: ReadonlySet<string>;
  /** Every area's name, also of one that is short of nobody any more. */
  areaNames: ReadonlyMap<string, string>;
  /** Teachers with an active absence ahead: their absences shaped the answer. */
  absent: string[];
}

/** The instants of [startsAt, endsAt) that fall on `date`, as minutes of the school's day; null when none do. */
function minutesOn(date: string, startsAt: Date, endsAt: Date, timezone: string): { start: number; end: number } | null {
  const midnight = zonedTimeToUtc(date, '00:00', timezone).getTime();
  const next = zonedTimeToUtc(addDays(date, 1), '00:00', timezone).getTime();
  const from = Math.max(startsAt.getTime(), midnight);
  const to = Math.min(endsAt.getTime(), next);
  if (from >= to) return null;
  return { start: Math.floor((from - midnight) / 60000), end: Math.ceil((to - midnight) / 60000) };
}

/** Everything the proposal asks, read once. `now` decides what lies ahead. */
async function readBasis(tx: PrismaClient, schoolId: string, academicYearId: string, now: Date): Promise<Basis> {
  const schedule = await readRotaSchedule(tx, schoolId, academicYearId);
  const { year, areaById, shifts, closures, coverage, lunch } = schedule;
  const timezone = await schoolTimezone(tx, schoolId);
  const today = asDay(todayInZone(timezone, now));
  const ahead = today > year.startDate ? today : year.startDate;

  const uncut: Omit<ServiceGap, 'whole'>[] = [];
  for (const gap of coverage.gaps) {
    const area = areaById.get(gap.areaId)!;
    // A pass made today is for the days ahead: a stretch already begun starts at the next of its weekdays.
    const clamped = ahead > gap.from;
    const from = clamped ? onOrAfter(ahead, gap.dayOfWeek) : gap.from;
    const days: string[] = [];
    for (let day = from; day <= gap.to; day = addDays(day, 7)) if (!closedFor(area, closures, day)) days.push(day);
    if (days.length === 0) continue;
    uncut.push({
      areaId: gap.areaId,
      areaName: area.name,
      siteId: area.siteId,
      dayOfWeek: gap.dayOfWeek,
      start: gap.start,
      end: gap.end,
      from,
      to: gap.to,
      days,
      missing: gap.needed - gap.fewest,
      validFrom: !clamped && gap.fromYearStart ? null : from,
      validTo: gap.toYearEnd ? null : gap.to,
    });
  }

  const people = await tx.user.findMany({
    where: { AND: [teacherWhere(), { schoolId, isActive: true }] },
    select: { id: true, firstName: true, lastName: true },
  });
  const ids = new Set(people.map((row) => row.id));
  const posts = await tx.teacherEmployment.findMany({
    where: { academicYearId },
    select: { id: true, userId: true, employmentPercent: true, reductionPercent: true, teachingTargetMinutesPerWeek: true },
  });
  const periods =
    posts.length > 0
      ? await tx.teacherEmploymentPeriod.findMany({
          where: { academicYearId },
          select: { employmentId: true, validFrom: true, validTo: true, employmentPercent: true, reductionPercent: true, teachingTargetMinutesPerWeek: true },
        })
      : [];
  const percentOf = new Map(
    posts.map((post) => {
      const own = periods
        .filter((period) => period.employmentId === post.id)
        .map((period) => ({
          validFrom: asDay(period.validFrom),
          validTo: dayOrNull(period.validTo),
          employmentPercent: Number(period.employmentPercent),
          reductionPercent: Number(period.reductionPercent),
          teachingTargetMinutesPerWeek: period.teachingTargetMinutesPerWeek,
        }));
      const base = {
        employmentPercent: Number(post.employmentPercent),
        reductionPercent: Number(post.reductionPercent),
        teachingTargetMinutesPerWeek: post.teachingTargetMinutesPerWeek,
        periods: own,
      };
      return [post.userId, postOn(base, ahead < year.endDate ? ahead : year.endDate).employmentPercent];
    }),
  );

  // A vikariepool member without a tjänst takes passes by the day: no weekly pass, unless they hold the uppdrag.
  const pool = new Set((await tx.substitutePoolMember.findMany({ where: { schoolId }, select: { userId: true } })).map((row) => row.userId));
  const posted = new Set(posts.map((post) => post.userId));

  const duties = await tx.teacherDuty.findMany({
    where: { academicYearId },
    select: {
      userId: true,
      kind: true,
      minutesPerWeek: true,
      countsAsTeaching: true,
      validFrom: true,
      validTo: true,
      slots: { select: { availabilityConstraintId: true } },
    },
  });
  const kinded = duties
    .filter((row) => row.kind === 'RASTVAKT')
    .map((row) => ({
      userId: row.userId,
      kind: row.kind,
      minutesPerWeek: row.minutesPerWeek,
      countsAsTeaching: row.countsAsTeaching,
      ...(row.validFrom ? { validFrom: asDay(row.validFrom) } : {}),
      ...(row.validTo ? { validTo: asDay(row.validTo) } : {}),
    }));
  const loadShifts = shifts
    .map((row) =>
      chargedShift(
        {
          userId: row.userId,
          start: minutesOfTime(row.startTime),
          end: minutesOfTime(row.endTime),
          validFrom: dayOrNull(row.validFrom),
          validTo: dayOrNull(row.validTo),
          countsAsTeaching: areaById.get(row.areaId)?.countsAsTeaching ?? false,
        },
        row.inactiveFrom,
        year,
      ),
    )
    .filter((row): row is LoadShift => row !== null);
  const held = new Map(supervisionOfTeachers(kinded, loadShifts, year, closures).map((row) => [row.userId, row.minutesPerWeek]));
  // The uppdrag Rastvakt that run today or later: one that has ended gives no time, and is not having the uppdrag.
  const ramOf = (id: string): RamSpan[] | null => {
    const spans = kinded
      .filter((duty) => duty.userId === id)
      .map((duty) => ({ minutes: duty.minutesPerWeek, from: duty.validFrom ?? year.startDate, to: duty.validTo ?? year.endDate }))
      .filter((span) => span.to >= today);
    return spans.length > 0 ? spans : null;
  };
  const weekly = (id: string) => !pool.has(id) || posted.has(id) || ramOf(id) !== null;
  const teachers: ProposalTeacher[] = people.filter((person) => weekly(person.id)).map((person) => ({
    userId: person.id,
    name: `${person.lastName} ${person.firstName}`,
    percent: percentOf.get(person.id) ?? null,
    ram: ramOf(person.id),
    minutes: held.get(person.id) ?? 0,
  }));

  // Cut where the uppdrag Rastvakt change: each part is a pass of its own, for those who have time then. The batch reads the same and so knows the rows again.
  const cuts = uppdragCuts(teachers, today, year.endDate);
  const gaps: ServiceGap[] = uncut.flatMap((gap, whole) =>
    cutGap(gap, cuts).map((part) => ({
      ...gap,
      ...part,
      whole,
      validFrom: part.from === gap.from ? gap.validFrom : part.from,
      validTo: part.to === gap.to ? gap.validTo : part.to,
    })),
  );

  const engagements: Engagement[] = [];
  const lessons = await tx.masterLesson.findMany({
    where: { academicYearId, isParked: false },
    select: {
      teacherId: true,
      coTeacherId: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      startDate: true,
      endDate: true,
      recurrence: true,
      room: { select: { siteId: true } },
    },
  });
  for (const lesson of lessons) {
    for (const teacherId of new Set([lesson.teacherId, lesson.coTeacherId])) {
      if (teacherId === null || !ids.has(teacherId)) continue;
      engagements.push({
        teacherId,
        kind: 'LESSON',
        dayOfWeek: lesson.dayOfWeek,
        start: minutesOfTime(lesson.startTime),
        end: minutesOfTime(lesson.endTime),
        from: dayOrNull(lesson.startDate) ?? year.startDate,
        to: dayOrNull(lesson.endDate) ?? year.endDate,
        weeks: lesson.recurrence,
        siteId: lesson.room?.siteId ?? null,
      });
    }
  }
  // Every pass, a deactivated teacher's too: only an active teacher is asked, and theirs are whole.
  for (const shift of shifts) {
    engagements.push({
      teacherId: shift.userId,
      kind: 'PASS',
      dayOfWeek: shift.dayOfWeek,
      start: minutesOfTime(shift.startTime),
      end: minutesOfTime(shift.endTime),
      from: dayOrNull(shift.validFrom) ?? year.startDate,
      to: dayOrNull(shift.validTo) ?? year.endDate,
      weeks: 'ALL_WEEKS',
      siteId: areaById.get(shift.areaId)?.siteId ?? null,
    });
  }

  const closed = await tx.availabilityConstraint.findMany({
    // Another year's uppdrag holds no time in this one, as for the generator and the board.
    where: { schoolId, resourceType: 'TEACHER', type: 'UNAVAILABLE', AND: [constraintsOfYear(academicYearId)] },
    select: { id: true, userId: true, dayOfWeek: true, date: true, startTime: true, endTime: true },
  });
  // A duty's fixed time is work while the duty runs, and a closed time the rest of the year.
  const dutyOfSlot = new Map(duties.flatMap((duty) => duty.slots.map((slot) => [slot.availabilityConstraintId, duty] as const)));
  const away: AwaySpan[] = [];
  for (const row of closed) {
    if (row.userId === null || !ids.has(row.userId)) continue;
    const times = { start: minutesOfTime(row.startTime), end: minutesOfTime(row.endTime) };
    // A closed time of one date is an absence that date: it does not close every week of a pass.
    if (row.date !== null) {
      away.push({ teacherId: row.userId, date: asDay(row.date), ...times });
      continue;
    }
    if (row.dayOfWeek === null) continue;
    const duty = dutyOfSlot.get(row.id);
    const from = (duty && dayOrNull(duty.validFrom)) ?? year.startDate;
    const to = (duty && dayOrNull(duty.validTo)) ?? year.endDate;
    const span = { teacherId: row.userId, dayOfWeek: row.dayOfWeek, ...times, weeks: 'ALL_WEEKS' as const, siteId: null };
    if (!duty) {
      engagements.push({ ...span, kind: 'CLOSED', from: year.startDate, to: year.endDate });
      continue;
    }
    engagements.push({ ...span, kind: duty.kind === 'RASTVAKT' ? 'RASTVAKT' : 'DUTY', from, to });
    // The uppdrag Rastvakt's time stops no rast pass outside its dates either: a term's uppdrag would close the other term's.
    if (duty.kind === 'RASTVAKT') continue;
    if (from > year.startDate) engagements.push({ ...span, kind: 'CLOSED', from: year.startDate, to: addDays(from, -1) });
    if (to < year.endDate) engagements.push({ ...span, kind: 'CLOSED', from: addDays(to, 1), to: year.endDate });
  }

  // A shared teacher's time at another school of the huvudman, the walk there and back included: the times and nothing more. Nothing for a school that shares nobody.
  for (const hold of (await readOtherSchoolHolds(tx, academicYearId, schoolId)).holds) {
    if (hold.resourceKind !== 'TEACHER' || !ids.has(hold.resourceId)) continue;
    engagements.push({
      teacherId: hold.resourceId,
      kind: 'ELSEWHERE',
      dayOfWeek: hold.dayOfWeek,
      start: minutesOfClock(hold.startTime),
      end: minutesOfClock(hold.endTime),
      from: year.startDate,
      to: year.endDate,
      weeks: 'ALL_WEEKS',
      siteId: null,
    });
  }

  const covers: CoverBooking[] = (
    await tx.supervisionCover.findMany({
      where: { schoolId, decision: 'SUBSTITUTE', endsAt: { gt: now } },
      select: { substituteId: true, date: true, startsAt: true, endsAt: true },
    })
  ).flatMap((row) => {
    const date = asDay(row.date);
    const span = minutesOn(date, row.startsAt, row.endsAt, timezone);
    return row.substituteId !== null && span ? [{ teacherId: row.substituteId, date, ...span }] : [];
  });

  const wanted = [...new Set(gaps.flatMap((gap) => gap.days))].sort();
  const absences =
    wanted.length === 0
      ? []
      : await tx.teacherAbsence.findMany({
          where: {
            schoolId,
            status: 'ACTIVE',
            endsAt: { gt: zonedTimeToUtc(wanted[0]!, '00:00', timezone) },
            startsAt: { lt: zonedTimeToUtc(addDays(wanted[wanted.length - 1]!, 1), '00:00', timezone) },
          },
          select: { userId: true, startsAt: true, endsAt: true },
        });
  const absent = new Set<string>();
  for (const row of absences) {
    if (!ids.has(row.userId)) continue;
    absent.add(row.userId);
    // Only the dates the absence can touch (a day of margin for the zone): formatting every date for every row held the event loop.
    const [first, last] = [addDays(asDay(row.startsAt), -1), addDays(asDay(row.endsAt), 1)];
    for (const date of wanted) {
      if (date < first || date > last) continue;
      const span = minutesOn(date, row.startsAt, row.endsAt, timezone);
      if (span) away.push({ teacherId: row.userId, date, ...span });
    }
  }

  const ownLunch = new Map(
    (
      await tx.teacherWorkRule.findMany({
        where: { schoolId, lunchMinutes: { not: null }, lunchStartTime: { not: null }, lunchEndTime: { not: null } },
        select: { userId: true, lunchMinutes: true, lunchStartTime: true, lunchEndTime: true },
      })
    ).map((row) => [row.userId, { start: minutesOfTime(row.lunchStartTime!), end: minutesOfTime(row.lunchEndTime!), minutes: row.lunchMinutes! }] as const),
  );
  const pairs = await tx.siteTravelTime.findMany({ where: { schoolId }, select: { siteAId: true, siteBId: true, minutes: true } });
  return {
    gaps,
    teachers,
    active: ids,
    engagements,
    covers,
    away,
    lunch: lunch?.lunchEnabled
      ? { start: minutesOfTime(lunch.lunchStartTime), end: minutesOfTime(lunch.lunchEndTime), minutes: lunch.lunchMinutes }
      : null,
    ownLunch,
    travel: new Map(pairs.map((row) => [sitePair(row.siteAId, row.siteBId), row.minutes])),
    absent: [...absent],
    areaNames: new Map([...areaById].map(([id, area]) => [id, area.name])),
  };
}

/** The proposal, with the event loop let go after each gap: one school's question holds nobody else's back. */
async function propose(basis: ProposalInput<ServiceGap>): Promise<Proposal<ServiceGap>> {
  const steps = proposalSteps(basis);
  let step = steps.next();
  while (!step.done) {
    await new Promise((resolve) => setImmediate(resolve));
    step = steps.next();
  }
  return step.value;
}

/** "måndag 10:00–10:20 i Skolgården": how a refusal names the pass it is about. */
const DAY_WORDS = ['', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'];
const passWords = (area: string, dayOfWeek: number, start: number, end: number) => `${DAY_WORDS[dayOfWeek]} ${clock(start)}–${clock(end)} i ${area}`;

function stale(code: string, message: string, gap: { areaName: string; dayOfWeek: number; start: number; end: number }, row: number, reason?: Refusal) {
  return new ConflictException({
    message,
    code,
    params: { row, area: gap.areaName, day: gap.dayOfWeek, start: clock(gap.start), end: clock(gap.end), ...(reason ? { reason } : {}) },
  });
}

/** The part a row of the batch names, or the parts that follow on each other from its first date to its last; null where there is none. */
function partsOf(gaps: readonly ServiceGap[], row: Pick<ServiceGap, 'areaId' | 'dayOfWeek' | 'start' | 'end' | 'validFrom' | 'validTo'>): ServiceGap[] | null {
  const here = gaps.filter((gap) => gap.areaId === row.areaId && gap.dayOfWeek === row.dayOfWeek && gap.start === row.start && gap.end === row.end);
  for (const first of here.filter((gap) => gap.validFrom === row.validFrom)) {
    const run = [first];
    let last = first;
    while (last.validTo !== row.validTo) {
      const next = here.find((gap) => followsOn(last, gap));
      if (!next) break;
      run.push(next);
      last = next;
    }
    if (last.validTo === row.validTo) return run;
  }
  return null;
}

@Injectable()
export class SupervisionProposalService {
  constructor(private readonly prisma: PrismaService) {}

  async proposal(academicYearId: string, user: AuthenticatedUser, now: Date = new Date()): Promise<SupervisionProposalView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const basis = await readBasis(tx, schoolId, academicYearId, now);
      const result = await propose(basis);
      // Tjänstgöringsgrad and ram decide who is named; an absence ahead decides who is not.
      await recordRead(tx, 'EMPLOYMENT', basis.teachers.map((teacher) => teacher.userId), user.channel);
      await recordRead(tx, 'STAFF_ABSENCES', basis.absent, user.channel);
      // Parts that follow on each other and say the same are one row: the same teacher, or as many missing for the same reasons.
      const passes = inRuns(result.passes, (pass) => pass.gap, (pass) => pass.userId);
      const unfilled = inRuns(
        result.unfilled,
        (left) => left.gap,
        (left) => JSON.stringify([left.missing, Object.entries(left.reasons).sort()]),
      );
      return {
        basis: result.basis,
        shifts: passes.map((run) => {
          const [{ gap, userId, minutesBefore, ramLeft }, last] = [run[0]!, run[run.length - 1]!.gap];
          return {
            areaId: gap.areaId,
            userId,
            dayOfWeek: gap.dayOfWeek,
            startTime: clock(gap.start),
            endTime: clock(gap.end),
            validFrom: gap.validFrom,
            validTo: last.validTo,
            from: gap.from,
            to: last.to,
            parts: run.map(({ gap: part }) => ({ from: part.from, to: part.to })),
            minutesBefore,
            // The least left for any of the parts: the ceiling holds in every week.
            ramLeft: ramLeft === null ? null : Math.min(...run.map((pass) => pass.ramLeft!)),
          };
        }),
        unfilled: unfilled.map((run) => {
          const { gap, missing, reasons } = run[0]!;
          return {
            areaId: gap.areaId,
            dayOfWeek: gap.dayOfWeek,
            startTime: clock(gap.start),
            endTime: clock(gap.end),
            from: gap.from,
            to: run[run.length - 1]!.gap.to,
            missing,
            reasons,
          };
        }),
      };
    });
  }

  async createBatch(dto: CreateSupervisionBatchDto, user: AuthenticatedUser, now: Date = new Date()): Promise<{ shifts: SupervisionShiftView[] }> {
    const schoolId = requireSchoolId(user);
    for (const row of dto.shifts) assertWindow(row.startTime, row.endTime);
    const teacherIds = [...new Set(dto.shifts.map((row) => row.userId))].sort();
    try {
      return await this.prisma.withRls(user, async (tx) => {
        // As a pass by hand takes them: the teachers, the schedule, then each person's row.
        await lockTeachersTogether(tx, teacherIds);
        await lockSchedule(tx, dto.academicYearId);
        for (const userId of teacherIds) await lockStaffRow(tx, userId, 'rastvaktspass');
        const bounds = await readYearBoundsForShare(tx, dto.academicYearId);
        if (!bounds) throw new NotFoundException({ message: 'Läsåret finns inte.', code: SUPERVISION_YEAR_NOT_FOUND });
        if ((await tx.supervisionShift.count({ where: { academicYearId: dto.academicYearId } })) + dto.shifts.length > MAX_SHIFTS_PER_YEAR) {
          throw new ConflictException({ message: `Ett läsår har högst ${MAX_SHIFTS_PER_YEAR} rastvaktspass.`, code: SUPERVISION_SHIFT_LIMIT });
        }

        const basis = await readBasis(tx, schoolId, dto.academicYearId, now);
        const ramOf = new Map(basis.teachers.map((teacher) => [teacher.userId, teacher.ram]));
        const limited = basisOf(basis.teachers) === 'UPPDRAG';
        const left = new Map(basis.gaps.map((gap) => [gap, gap.missing]));
        // What each row is of, and the passes it is when asked: one for each part.
        const asked = dto.shifts.map((row) => {
          const start = minutesOfTime(parseTimeString(row.startTime));
          const end = minutesOfTime(parseTimeString(row.endTime));
          const validFrom = row.validFrom ?? null;
          const validTo = row.validTo ?? null;
          const parts = partsOf(basis.gaps, { areaId: row.areaId, dayOfWeek: row.dayOfWeek, start, end, validFrom, validTo });
          const passes: Engagement[] = (parts ?? []).map((part) => ({
            teacherId: row.userId,
            kind: 'PASS',
            dayOfWeek: row.dayOfWeek,
            start,
            end,
            from: part.from,
            to: part.to,
            weeks: 'ALL_WEEKS',
            siteId: part.siteId,
          }));
          return { row, start, end, validFrom, validTo, parts, passes };
        });
        // Every row is judged before the first is written.
        const writes: Prisma.SupervisionShiftUncheckedCreateInput[] = [];
        for (const [index, { row, start, end, validFrom, validTo, parts }] of asked.entries()) {
          if (!parts || parts.some((part) => left.get(part) === 0)) {
            throw stale(
              SUPERVISION_GAP_FILLED,
              `Luckan ${passWords(basis.areaNames.get(row.areaId) ?? '', row.dayOfWeek, start, end)} har ändrats eller fyllts sedan förslaget hämtades. Inget pass skapades; hämta förslaget på nytt.`,
              { areaName: basis.areaNames.get(row.areaId) ?? '', dayOfWeek: row.dayOfWeek, start, end },
              index + 1,
            );
          }
          if (!basis.active.has(row.userId)) {
            throw new ConflictException({ message: 'Läraren är avaktiverad och kan inte få ett rastvaktspass.', code: SUPERVISION_TEACHER_INACTIVE });
          }
          for (const part of parts) left.set(part, left.get(part)! - 1);
          const typedFrom = validFrom ? parseDateString(validFrom) : null;
          const typedTo = validTo ? parseDateString(validTo) : null;
          assertDates(bounds, typedFrom, typedTo);
          const stored = datesOnTheWeekday(bounds, typedFrom, typedTo, row.dayOfWeek);
          writes.push({
            schoolId,
            academicYearId: dto.academicYearId,
            areaId: row.areaId,
            userId: row.userId,
            dayOfWeek: row.dayOfWeek,
            startTime: parseTimeString(row.startTime),
            endTime: parseTimeString(row.endTime),
            ...stored,
            note: null,
          });
        }
        const judged = asked.flatMap((entry, index) => entry.parts!.map((part, at) => ({ ...entry, index, part, pass: entry.passes[at]! })));
        /** The refusal the parts meet when judged in this order, or null. */
        const judge = (order: typeof judged): ConflictException | null => {
          const held = [...basis.engagements];
          for (const [at, { index, row, start, end, part, pass }] of order.entries()) {
            const own = held.filter((entry) => entry.teacherId === row.userId);
            const onTheDay = (entries: readonly Engagement[]) => entries.filter((entry) => entry.dayOfWeek === row.dayOfWeek);
            let reason = refusalOf(part, row.userId, onTheDay(own), basis);
            // A walk can lead by way of a pass not yet judged, which the proposal had placed before this part: the day as it will be decides.
            if (reason === 'TRAVEL') {
              const later = order.slice(at + 1).flatMap((other) => (other.row.userId === row.userId ? [other.pass] : []));
              reason = refusalOf(part, row.userId, onTheDay([...own, ...later]), basis);
            }
            reason ??= limited ? ramRefusal(part, ramLeftFor(part, ramOf.get(row.userId) ?? [], own)) : null;
            if (reason) {
              return stale(
                SUPERVISION_PROPOSAL_STALE,
                `Läraren kan inte längre ta passet ${passWords(part.areaName, row.dayOfWeek, start, end)}. Inget pass skapades; hämta förslaget på nytt.`,
                part,
                index + 1,
                reason,
              );
            }
            held.push(pass);
          }
          return null;
        };
        const refusal = judge(judged);
        if (refusal) {
          // The rows' order is not the proposal's once a row is several parts, and where an uppdrag changes in the middle of a week the ceiling differs from
          // day to day: then the order the proposal placed the parts in decides.
          const placedAt = new Map<ServiceGap, Map<string, number>>();
          for (const [at, pass] of (await propose(basis)).passes.entries()) {
            placedAt.set(pass.gap, (placedAt.get(pass.gap) ?? new Map<string, number>()).set(pass.userId, at));
          }
          const rank = (entry: (typeof judged)[number]) => placedAt.get(entry.part)?.get(entry.row.userId) ?? Number.MAX_SAFE_INTEGER;
          const again = judge([...judged].sort((a, b) => rank(a) - rank(b) || a.index - b.index));
          // Where the ceiling refused in the rows' order that may be the order's doing: what still stands in the proposal's order is said.
          if (again) throw (refusal.getResponse() as { params?: { reason?: string } }).params?.reason === 'RAM' ? again : refusal;
        }
        const created: SupervisionShiftView[] = [];
        // No lesson clashes to say: a lesson in the way refused its row above.
        for (const data of writes) created.push(shiftView(await tx.supervisionShift.create({ data }), null, []));
        return { shifts: created };
      });
    } catch (error) {
      rethrowShiftError(error);
    }
  }

  async undoBatch(dto: UndoSupervisionBatchDto, user: AuthenticatedUser): Promise<UndoResult> {
    requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const ids = [...new Set(dto.shifts.map((row) => row.id))].sort();
      // A decision being written holds its pass FOR SHARE: wait for it, and see it.
      await tx.$executeRaw(Prisma.sql`SELECT 1 FROM "SupervisionShifts" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR UPDATE`);
      const rows = new Map((await tx.supervisionShift.findMany({ where: { id: { in: ids } } })).map((row) => [row.id, row]));
      const covered = new Set(
        (await tx.supervisionCover.findMany({ where: { shiftId: { in: ids } }, select: { shiftId: true } })).map((row) => row.shiftId),
      );
      const remove: string[] = [];
      const kept: UndoResult['kept'] = [];
      for (const made of dto.shifts) {
        const row = rows.get(made.id);
        if (!row) continue;
        const same =
          row.areaId === made.areaId &&
          row.userId === made.userId &&
          row.dayOfWeek === made.dayOfWeek &&
          toWallClock(row.startTime).slice(0, 5) === made.startTime.slice(0, 5) &&
          toWallClock(row.endTime).slice(0, 5) === made.endTime.slice(0, 5) &&
          dayOrNull(row.validFrom) === (made.validFrom ?? null) &&
          dayOrNull(row.validTo) === (made.validTo ?? null) &&
          row.note === null;
        if (!same) kept.push({ id: row.id, reason: 'CHANGED' });
        else if (covered.has(row.id)) kept.push({ id: row.id, reason: 'HAS_COVER' });
        else if (!remove.includes(row.id)) remove.push(row.id);
      }
      if (remove.length === 0) return { removed: [], kept };
      const { count } = await tx.supervisionShift.deleteMany({ where: { id: { in: remove } } });
      if (count === remove.length) return { removed: remove, kept };
      // Row security leaves what the caller may not delete: only what is gone is said to be removed.
      const left = new Set((await tx.supervisionShift.findMany({ where: { id: { in: remove } }, select: { id: true } })).map((row) => row.id));
      return { removed: remove.filter((id) => !left.has(id)), kept };
    });
  }
}
