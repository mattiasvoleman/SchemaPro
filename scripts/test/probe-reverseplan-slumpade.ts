/**
 * The adapter probe's check that reversePlan asks the rooms once for all the lessons it puts back and still answers as it did when it
 * asked them lesson by lesson (two statements for every lesson that had a room, and the shared-room rule one lesson at a time), through
 * the real function on the API's role and real Postgres as CI runs it.
 *
 *   rp-a  WORLDS (500) random worlds, one after another in a school of its own (slug <marker>-reverseplan): a batch of 1-8 cancelled
 *         lessons with templates that mostly run where the lesson stood, some that were moved after the batch (carried to the new day,
 *         or deleted), some in a room of their own and some in none; other lessons in the same rooms that overlap, abut or miss
 *         them, in every status, some with extra groups and named pupils; bookings in every status; the school's shared-room rule
 *         OFF, SOFT or HARD over rooms that are shareable with seats, with seats too few, or not marked; a lesson with attendance
 *         that cannot come back; and half the plans narrowed to some of the batch's lessons, as an activity that changes asks.
 *         Each world is planned by reversePlan and by the oracle below, which is reversePlan as it was before the rooms were asked
 *         once: the same first half (placeCandidates) and then findFirst for the lesson, sharedRoomTakes for a lesson that was found,
 *         and findFirst for the booking, lesson by lesson. The two plans must be equal, to the last array and its order, and the
 *         worlds must have reached every outcome often enough that the comparison is not an empty one.
 *   rp-b  the number of statements reversePlan sends does not depend on how many lessons it puts back: the plan of a world of 2 lessons
 *         and of one of 60, each with a room, both from the same handful of statements.
 *   rp-c  the same in a hall the shared-room rule lets a second class into, where the rule is asked of every lesson.
 *   rp-d  the plan has one order, the lessons' ids, however the database reads the rows: by the index and by a scan of the table (the rows
 *         lie in the order they were written, which is not the ids'). rp-a fell once in a run where the two reads of a world differed.
 *
 * The seed is fixed (PROBE_SEED overrides it), and a world that differs is named by its number and seed.
 */
import { withoutTheBookingRule } from './booking-rule';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { sharedRoomTakes } from '../../src/calendar/shared-room-day';
import type { PrismaService } from '../../src/database/prisma.service';
import {
  BATCH_SELECT,
  creditIdsOf,
  placeCandidates,
  reversePlan,
  type BatchRow,
  type ReverseOptions,
} from '../../src/publication/cancellation-core';
import type { PrismaClient } from '@prisma/client';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const TIMEZONE = 'Europe/Stockholm';
/** The first day of world 0; world w is the w-th day after it (Monday 1 February 2096 is a Wednesday, it does not matter). */
const FIRST_DAY = '2096-02-01';
const YEAR_ONE = ['2096-01-01', '2096-12-31'] as const;
const YEAR_TWO = ['2097-01-01', '2097-12-31'] as const;
const GROUPS_PER_YEAR = 4;
const ROOMS = 6;

export const reversePlanSlug = (marker: string) => `${marker}-reverseplan`;

export async function sweepReversePlanSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [reversePlanSlug(marker)]);
}

/** mulberry32: a small seeded generator, so that a world that differs can be built again. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
const isoWeekday = (day: string): number => ((new Date(`${day}T00:00:00.000Z`).getUTCDay() + 6) % 7) + 1;
const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * reversePlan as it was before the rooms were asked once for all the lessons: the same first half, then, lesson by lesson, the lesson
 * in the room (findFirst), the shared-room rule for a lesson that was found, and the booking (findFirst). Counts how often a lesson that
 * was found was let in by the shared-room rule.
 */
async function oracle(tx: PrismaClient, schoolId: string, row: BatchRow, timezone: string, options: ReverseOptions, stats: { sharedLetIn: number }) {
  const { placed, templateMoved, notReinstatable } = await placeCandidates(tx, schoolId, row, timezone, options);
  const skipped: Array<{ lessonId: string; date: string; roomId: string; by: 'LESSON' | 'BOOKING' }> = [];
  const reinstate: Array<{ id: string; previousNote: string | null }> = [];
  const relocate: unknown[] = [];
  for (const { entry, lesson, moved, startsAt, endsAt, roomId } of placed) {
    if (roomId !== null) {
      const found = await tx.calendarLesson.findFirst({
        where: { id: { not: lesson.id }, roomId, status: 'SCHEDULED', startsAt: { lt: endsAt }, endsAt: { gt: startsAt } },
        select: { id: true },
      });
      const takes = found ? await sharedRoomTakes(tx, schoolId, lesson.id, roomId, startsAt, endsAt) : false;
      if (found && takes) stats.sharedLetIn += 1;
      const other = found && takes ? null : found;
      const booking = other
        ? null
        : await tx.roomBooking.findFirst({
            where: { roomId, status: { in: ['PENDING', 'APPROVED'] }, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } },
            select: { id: true },
          });
      if (other || booking) {
        skipped.push({ lessonId: lesson.id, date: moved?.to ?? lesson.date.toISOString().slice(0, 10), roomId, by: other ? 'LESSON' : 'BOOKING' });
        continue;
      }
    }
    if (moved) {
      relocate.push({
        id: lesson.id,
        previousNote: entry.previousNote,
        from: lesson.date.toISOString().slice(0, 10),
        to: moved.to,
        startsAt,
        endsAt,
        roomId: moved.roomId,
        leadId: moved.leadId,
        coTeacherId: moved.coTeacherId,
      });
    } else {
      reinstate.push({ id: lesson.id, previousNote: entry.previousNote });
    }
  }
  return { reinstate, relocate, skipped, templateMoved, notReinstatable, creditIds: await creditIdsOf(tx, row, timezone, options) };
}

interface Setup {
  schoolId: string;
  admin: AuthenticatedUser;
  adminId: string;
  teacherId: string;
  subjectId: string;
  years: string[];
  /** Per year: its classes and the active pupils of each. */
  groups: Array<Array<{ id: string; pupils: string[] }>>;
  rooms: Array<{ id: string; seats: number | null; shareable: boolean }>;
}

async function setup(owner: Client, marker: string, rng: ReturnType<typeof generator>): Promise<Setup> {
  const slug = reversePlanSlug(marker);
  await sweepReversePlanSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const school = await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [slug, slug, TIMEZONE]);
  const person = (role: string, key: string, groupId: string | null = null, active = true) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, 'Slump', $5, $3::"UserRole", gen_random_uuid(), $6, $4, now()) RETURNING id, "authId"`,
      [school.id, `${slug}-${key}@example.invalid`, role, groupId, key, active],
    );
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const teacher = await person('TEACHER', 'teacher');
  const subject = await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [school.id, `${slug} ämne`]);
  const years: string[] = [];
  const groups: Setup['groups'] = [];
  for (const [index, [from, to]] of [YEAR_ONE, YEAR_TWO].entries()) {
    const year = await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NIOARIG', now()) RETURNING id`,
      [school.id, `${slug} ${index}`, from, to, index === 0],
    );
    years.push(year.id);
    const set: Setup['groups'][number] = [];
    for (let g = 0; g < GROUPS_PER_YEAR; g += 1) {
      const group = await one<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", kind, "updatedAt") VALUES ($1, $2, $3, 7, 'CLASS', now()) RETURNING id`,
        [school.id, year.id, `${slug} ${index}-${g}`],
      );
      const pupils: string[] = [];
      for (let p = 0; p < 5; p += 1) {
        // The last pupil of every class has left: a roster counts the active ones only.
        const active = p < 4;
        const pupil = await person('STUDENT', `p${index}-${g}-${p}`, group.id, active);
        if (active) pupils.push(pupil.id);
      }
      set.push({ id: group.id, pupils });
    }
    groups.push(set);
  }
  const rooms: Setup['rooms'] = [];
  for (let r = 0; r < ROOMS; r += 1) {
    // Room 0 is the school's hall: marked shareable, with seats for every class that can stand in it.
    const seats = r === 0 ? 30 : rng.pick([null, 6, 8, 10, 12, 30] as const);
    const shareable = r === 0 ? true : rng.chance(0.7);
    const room = await one<{ id: string }>(
      `INSERT INTO "Rooms" ("schoolId", name, capacity, "canBeShared", "updatedAt") VALUES ($1, $2, $3, $4, now()) RETURNING id`,
      [school.id, `${slug} sal ${r}`, seats, shareable],
    );
    rooms.push({ id: room.id, seats, shareable });
  }
  await owner.query(
    `INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, false, '11:00', '13:00', 30, now())`,
    [school.id],
  );
  return {
    schoolId: school.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' } as AuthenticatedUser,
    adminId: admin.id,
    teacherId: teacher.id,
    subjectId: subject.id,
    years,
    groups,
    rooms,
  };
}

interface Outcome {
  reinstated: number;
  relocated: number;
  byLesson: number;
  byBooking: number;
  templateMoved: number;
  notReinstatable: number;
  sharedLetIn: number;
  narrowed: number;
}

interface Placed {
  id: string;
  roomId: string | null;
  start: number;
  length: number;
}

/** The world's lessons are a random state of the school's tables: planted with the rule of D1 (20270331090000) off (booking-rule.ts), which is on again when the plans are read. */
const buildWorld = (owner: Client, s: Setup, rng: ReturnType<typeof generator>, w: number, mode: 'OFF' | 'SOFT' | 'HARD'): Promise<{ batchId: string; only: Set<string> | null }> =>
  withoutTheBookingRule((statement) => owner.query(statement), () => buildWorldRows(owner, s, rng, w, mode));

/** One world, written as the owner: returns the batch and, for a narrowed plan, the lessons it is narrowed to. */
async function buildWorldRows(owner: Client, s: Setup, rng: ReturnType<typeof generator>, w: number, mode: 'OFF' | 'SOFT' | 'HARD'): Promise<{ batchId: string; only: Set<string> | null }> {
  const day = addDays(FIRST_DAY, w);
  const yearIndex = w < 250 ? 0 : 1;
  const yearId = s.years[yearIndex]!;
  const groups = s.groups[yearIndex]!;
  const literal = (value: string | null) => (value === null ? 'NULL' : `'${value}'`);
  const stamp = (at: number) => `(('${day}'::date + time '${hhmm(at)}') AT TIME ZONE '${TIMEZONE}')`;
  /** A quarter-hour slot: lessons abut each other exactly as often as they overlap. */
  const slot = () => {
    const start = rng.int(8 * 60, 14 * 60 + 45);
    return { start: start - (start % 15), length: rng.pick([30, 45, 60] as const) };
  };
  const roomOf = (p = 0.12) => (rng.chance(p) ? null : rng.pick(s.rooms).id);
  const batchId = randomUUID();
  const cancelled: Placed[] = [];
  const masters: string[] = [];
  const lessons: string[] = [];
  const links: string[] = [];
  const attendance: string[] = [];
  const newDays: string[] = [];
  // The school's rule for shared rooms is part of the world.
  const statements: string[] = [`UPDATE "LunchSettings" SET "placementSharedMode" = '${mode}' WHERE "schoolId" = '${s.schoolId}'`];
  for (let i = 0, count = rng.int(1, 8); i < count; i += 1) {
    const id = randomUUID();
    const masterId = randomUUID();
    const { start, length } = slot();
    const group = rng.pick(groups);
    const roomId = roomOf();
    // The template: where the lesson stood, or, after the batch, somewhere else (a day, an hour or a room).
    const moved = rng.chance(0.25);
    const shiftDay = moved && rng.chance(0.6) ? rng.pick([-2, -1, 1, 2] as const) : 0;
    const shiftTime = moved && shiftDay === 0 ? rng.pick([-30, 30, 60] as const) : 0;
    const templateRoom = moved && rng.chance(0.5) ? roomOf(0.2) : roomId;
    const dayOfWeek = ((isoWeekday(day) - 1 + shiftDay + 7) % 7) + 1;
    const cause = rng.chance(0.9) ? 'EVENT' : 'MANUAL';
    // A lesson whose template is gone (8%) has no slot to be put back at: its row is deleted.
    const hasMaster = !rng.chance(0.08);
    if (hasMaster) {
      masters.push(
        `('${masterId}', '${s.schoolId}', '${yearId}', '${s.subjectId}', '${group.id}', '${s.teacherId}', ${literal(templateRoom)}, ${dayOfWeek}, '${hhmm(start + shiftTime)}', '${hhmm(start + shiftTime + length)}', now() - interval '${moved ? 0 : 2} days')`,
      );
      // A moved template whose new day already has a row of the lesson (a publication wrote it): the old row is deleted, not carried.
      if (moved && rng.chance(0.3)) {
        const newDay = addDays(day, shiftDay);
        newDays.push(
          `('${randomUUID()}', '${s.schoolId}', '${s.subjectId}', '${group.id}', ${literal(templateRoom)}, '${newDay}', (('${newDay}'::date + time '${hhmm(start + shiftTime)}') AT TIME ZONE '${TIMEZONE}'), (('${newDay}'::date + time '${hhmm(start + shiftTime + length)}') AT TIME ZONE '${TIMEZONE}'), 'SCHEDULED', NULL, '${masterId}', now())`,
        );
      }
    }
    lessons.push(
      `('${id}', '${s.schoolId}', '${s.subjectId}', '${group.id}', ${literal(roomId)}, '${day}', ${stamp(start)}, ${stamp(start + length)}, 'CANCELLED', '${cause}', ${hasMaster ? `'${masterId}'` : 'NULL'}, now())`,
    );
    links.push(`('${batchId}', '${id}', '${s.schoolId}', ${rng.chance(0.3) ? `'anteckning ${i}'` : 'NULL'})`);
    if (rng.chance(0.06) && group.pupils[0]) attendance.push(`('${s.schoolId}', '${id}', '${group.pupils[0]}', 'PRESENT', now())`);
    cancelled.push({ id, roomId, start, length });
  }
  statements.push(
    `INSERT INTO "CancellationBatches" (id, "schoolId", "academicYearId", name, cause, "fromDate", "toDate", scope, "createdAt")
     VALUES ('${batchId}', '${s.schoolId}', '${yearId}', 'slump ${w}', 'EVENT', '${day}', '${day}', 'SCHOOL', now() - interval '1 day')`,
  );
  if (masters.length > 0) {
    statements.push(
      `INSERT INTO "MasterLessons" (id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt")
       VALUES ${masters.join(', ')}`,
    );
  }
  statements.push(
    `INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "cancelCause", "masterLessonId", "updatedAt")
     VALUES ${[...lessons, ...newDays].join(', ')}`,
  );
  statements.push(`INSERT INTO "CancellationBatchLessons" ("batchId", "calendarLessonId", "schoolId", "previousNote") VALUES ${links.join(', ')}`);
  if (attendance.length > 0) {
    statements.push(`INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES ${attendance.join(', ')}`);
  }

  // The neighbours: other lessons, mostly in the cancelled lessons' rooms, in every status, over, beside and clear of them.
  const neighbours: string[] = [];
  const extraGroups: string[] = [];
  const named: string[] = [];
  for (let i = 0, near = rng.int(0, 7); i < near; i += 1) {
    const id = randomUUID();
    const anchor = rng.chance(0.65) ? rng.pick(cancelled) : null;
    const length = rng.pick([30, 45, 60] as const);
    const { start } = anchor
      ? rng.pick([
          { start: anchor.start },
          { start: anchor.start + 15 },
          { start: anchor.start - length },
          { start: anchor.start + anchor.length },
          { start: anchor.start + anchor.length + 15 },
          { start: anchor.start - length - 15 },
        ] as const)
      : slot();
    const roomId = anchor && rng.chance(0.85) ? anchor.roomId : roomOf(0.05);
    const group = rng.pick(groups);
    const status = rng.pick(['SCHEDULED', 'SCHEDULED', 'SCHEDULED', 'SCHEDULED', 'CANCELLED', 'COMPLETED', 'RESCHEDULED'] as const);
    neighbours.push(
      `('${id}', '${s.schoolId}', '${s.subjectId}', '${group.id}', ${literal(roomId)}, '${day}', ${stamp(start)}, ${stamp(start + length)}, '${status}', ${status === 'CANCELLED' ? `'EVENT'` : 'NULL'}, now())`,
    );
    if (rng.chance(0.25)) extraGroups.push(`('${s.schoolId}', '${id}', '${rng.pick(groups).id}')`);
    if (rng.chance(0.25)) {
      for (const pupil of rng.pick(groups).pupils.slice(0, rng.int(1, 2))) named.push(`('${s.schoolId}', '${id}', '${pupil}')`);
    }
  }
  if (neighbours.length > 0) {
    statements.push(
      `INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "cancelCause", "updatedAt")
       VALUES ${neighbours.join(', ')}`,
    );
    if (extraGroups.length > 0) {
      statements.push(`INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId") VALUES ${extraGroups.join(', ')} ON CONFLICT DO NOTHING`);
    }
    if (named.length > 0) {
      statements.push(`INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId") VALUES ${named.join(', ')} ON CONFLICT DO NOTHING`);
    }
  }
  // A room holds one live booking over an hour (an exclusion constraint): a booking that clashes with an earlier one is not written.
  for (let i = 0, n = rng.int(0, 3); i < n; i += 1) {
    const { start, length } = slot();
    const status = rng.pick(['PENDING', 'APPROVED', 'APPROVED', 'REJECTED', 'CANCELLED'] as const);
    statements.push(
      `INSERT INTO "RoomBookings" ("schoolId", "roomId", "bookedById", title, "startsAt", "endsAt", status, "updatedAt")
       VALUES ('${s.schoolId}', '${rng.pick(s.rooms).id}', '${s.adminId}', 'bokning', ${stamp(start)}, ${stamp(start + length)}, '${status}', now()) ON CONFLICT DO NOTHING`,
    );
  }
  // One round trip for the whole world: the statements are literal SQL.
  await owner.query(statements.join(';\n'));
  const only = rng.chance(0.5) && cancelled.length > 1 ? new Set(cancelled.filter(() => rng.chance(0.6)).map((entry) => entry.id)) : null;
  return { batchId, only };
}

/** The world's lessons are a random state of the school's tables: planted with the rule of D1 (20270331090000) off (booking-rule.ts), which is on again when the plans are read. */
const plainWorld = (owner: Client, s: Setup, w: number, count: number, hall = false): Promise<string> =>
  withoutTheBookingRule((statement) => owner.query(statement), () => plainWorldRows(owner, s, w, count, hall));

/** A world of `count` cancelled lessons that all run where they stood, each with a room of its own and nobody beside it. */
async function plainWorldRows(owner: Client, s: Setup, w: number, count: number, hall = false): Promise<string> {
  const day = addDays(FIRST_DAY, w);
  const yearId = s.years[w < 250 ? 0 : 1]!;
  const group = s.groups[w < 250 ? 0 : 1]![0]!;
  const batchId = randomUUID();
  const stamp = (at: number) => `(('${day}'::date + time '${hhmm(at)}') AT TIME ZONE '${TIMEZONE}')`;
  const statements: string[] = [
    `INSERT INTO "CancellationBatches" (id, "schoolId", "academicYearId", name, cause, "fromDate", "toDate", scope, "createdAt")
     VALUES ('${batchId}', '${s.schoolId}', '${yearId}', 'plain ${w}', 'EVENT', '${day}', '${day}', 'SCHOOL', now() - interval '1 day')`,
  ];
  const masters: string[] = [];
  const lessons: string[] = [];
  const links: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = randomUUID();
    const masterId = randomUUID();
    const start = 8 * 60 + (i % 8) * 60;
    // In the hall (hall = true), every lesson has another class's lesson beside it, which the shared-room rule lets in.
    const room = hall ? s.rooms[0]!.id : s.rooms[i % s.rooms.length]!.id;
    if (hall) {
      lessons.push(
        `('${randomUUID()}', '${s.schoolId}', '${s.subjectId}', '${s.groups[w < 250 ? 0 : 1]![1]!.id}', '${room}', '${day}', ${stamp(start)}, ${stamp(start + 45)}, 'SCHEDULED', NULL, NULL, now())`,
      );
    }
    masters.push(
      `('${masterId}', '${s.schoolId}', '${yearId}', '${s.subjectId}', '${group.id}', '${s.teacherId}', '${room}', ${isoWeekday(day)}, '${hhmm(start)}', '${hhmm(start + 45)}', now() - interval '2 days')`,
    );
    lessons.push(
      `('${id}', '${s.schoolId}', '${s.subjectId}', '${group.id}', '${room}', '${day}', ${stamp(start)}, ${stamp(start + 45)}, 'CANCELLED', 'EVENT', '${masterId}', now())`,
    );
    links.push(`('${batchId}', '${id}', '${s.schoolId}')`);
  }
  statements.push(
    `INSERT INTO "MasterLessons" (id, "schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ${masters.join(', ')}`,
    `INSERT INTO "CalendarLessons" (id, "schoolId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, "cancelCause", "masterLessonId", "updatedAt") VALUES ${lessons.join(', ')}`,
    `INSERT INTO "CancellationBatchLessons" ("batchId", "calendarLessonId", "schoolId") VALUES ${links.join(', ')}`,
  );
  await owner.query(statements.join(';\n'));
  return batchId;
}

/** The statements `body` sends to the database, counted where the driver sends them (the ones that open and close the transaction not among them). */
async function statementsOf<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[] }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    if (!/^\s*(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT set_config)/i.test(String(text))) sent.push(String(text).replace(/\s+/g, ' ').slice(0, 90));
    return original.apply(this, args);
  };
  try {
    return { result: await body(), sent };
  } finally {
    prototype.query = original;
  }
}

export async function reversePlanChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  const seed = Number(process.env['PROBE_SEED'] ?? '20261130');
  const worlds = Number(process.env['PROBE_WORLDS'] ?? '500');
  const rng = generator(seed);
  await sweepReversePlanSchool(owner, marker);
  try {
    const s = await setup(owner, marker, rng);
    const total: Outcome = { reinstated: 0, relocated: 0, byLesson: 0, byBooking: 0, templateMoved: 0, notReinstatable: 0, sharedLetIn: 0, narrowed: 0 };

    // What the worlds may not touch: every other school's rows of the tables they write.
    const others = async () =>
      (
        await owner.query<Record<string, string>>(
          `SELECT (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId" <> $1) AS lessons, (SELECT count(*) FROM "RoomBookings" WHERE "schoolId" <> $1) AS bookings,
                  (SELECT count(*) FROM "MasterLessons" WHERE "schoolId" <> $1) AS masters, (SELECT count(*) FROM "CancellationBatches" WHERE "schoolId" <> $1) AS batches,
                  (SELECT md5(string_agg(l::text, ',' ORDER BY "schoolId")) FROM "LunchSettings" l WHERE "schoolId" <> $1) AS settings`,
          [s.schoolId],
        )
      ).rows[0]!;
    const othersBefore = await others();
    await check(`(rp-a) ${worlds} random worlds: the rooms asked once give the plan the rooms asked lesson by lesson gave (seed ${seed})`, async () => {
      for (let w = 0; w < worlds; w += 1) {
        const mode = rng.pick(['OFF', 'SOFT', 'HARD'] as const);
        const { batchId, only } = await buildWorld(owner, s, rng, w, mode);
        const options: ReverseOptions = only ? { only } : {};
        const stats = { sharedLetIn: 0 };
        const [now, then] = await api.withRls(s.admin, async (tx) => {
          const row = await tx.cancellationBatch.findUniqueOrThrow({ where: { id: batchId }, select: BATCH_SELECT });
          // The oracle first, the plan second: both read the same rows and write nothing.
          const before = await oracle(tx, s.schoolId, row, TIMEZONE, options, stats);
          const after = await reversePlan(tx, s.schoolId, row, TIMEZONE, options);
          return [after, before] as const;
        });
        assert.deepEqual(now, then, `world ${w} (seed ${seed}, rule ${mode}${only ? ', narrowed' : ''}) was planned differently`);
        total.reinstated += now.reinstate.length;
        total.relocated += now.relocate.length;
        total.byLesson += now.skipped.filter((entry) => entry.by === 'LESSON').length;
        total.byBooking += now.skipped.filter((entry) => entry.by === 'BOOKING').length;
        total.templateMoved += now.templateMoved.length;
        total.notReinstatable += now.notReinstatable;
        total.sharedLetIn += stats.sharedLetIn;
        total.narrowed += only ? 1 : 0;
      }
      assert.deepEqual(await others(), othersBefore, 'another school moved');
      console.log(`  rp-a reached: ${JSON.stringify(total)}`);
      // The comparison is not empty: every outcome came up, many times (a short run for debugging is not held to it).
      const least = { reinstated: 200, relocated: 30, byLesson: 60, byBooking: 20, templateMoved: 20, notReinstatable: 10, sharedLetIn: 15 } as const;
      if (worlds >= 100) {
        for (const [name, minimum] of Object.entries(least) as Array<[keyof typeof least, number]>) {
          assert.ok(total[name] >= Math.ceil((minimum * worlds) / 500), `the worlds reached ${name} only ${total[name]} times: ${JSON.stringify(total)}`);
        }
      }
    });

    await check('(rp-b) the number of statements does not depend on how many lessons are put back: 2 lessons and 60 lessons, each with a room', async () => {
      const planOf = async (batchId: string) =>
        statementsOf(() =>
          api.withRls(s.admin, async (tx) => {
            const row = await tx.cancellationBatch.findUniqueOrThrow({ where: { id: batchId }, select: BATCH_SELECT });
            return reversePlan(tx, s.schoolId, row, TIMEZONE, {});
          }),
        );
      await owner.query(`UPDATE "LunchSettings" SET "placementSharedMode" = 'HARD' WHERE "schoolId" = $1`, [s.schoolId]);
      const small = await planOf(await plainWorld(owner, s, 600, 2));
      const large = await planOf(await plainWorld(owner, s, 601, 60));
      assert.equal(small.result.reinstate.length, 2);
      assert.equal(large.result.reinstate.length, 60);
      // The batch's own read, the templates, the room tests: the same for both, and few.
      const names = (sent: string[]) => sent.map((text) => text.slice(0, 40));
      assert.equal(large.sent.length, small.sent.length, `2 lessons sent ${JSON.stringify(names(small.sent))}, 60 sent ${JSON.stringify(names(large.sent))}`);
      assert.ok(large.sent.length <= 12, `${large.sent.length} statements for 60 lessons: ${JSON.stringify(names(large.sent))}`);
    });

    await check('(rp-c) in a hall the shared-room rule lets a second class into, 60 lessons are still a handful of statements, and the plan is the old one', async () => {
      await owner.query(`UPDATE "LunchSettings" SET "placementSharedMode" = 'SOFT' WHERE "schoolId" = $1`, [s.schoolId]);
      const batchId = await plainWorld(owner, s, 602, 60, true);
      const asked = <T>(body: (tx: PrismaClient) => Promise<T>) =>
        statementsOf(() =>
          api.withRls(s.admin, async (tx) => body(tx)),
        );
      const stats = { sharedLetIn: 0 };
      const rowOf = (tx: PrismaClient) => tx.cancellationBatch.findUniqueOrThrow({ where: { id: batchId }, select: BATCH_SELECT });
      const before = await asked(async (tx) => oracle(tx, s.schoolId, await rowOf(tx), TIMEZONE, {}, stats));
      const after = await asked(async (tx) => reversePlan(tx, s.schoolId, await rowOf(tx), TIMEZONE, {}));
      assert.deepEqual(after.result, before.result);
      assert.equal(after.result.reinstate.length, 60, JSON.stringify(after.result.skipped.slice(0, 2)));
      assert.equal(stats.sharedLetIn, 60, 'the hall was not shared by the rule: the check asked nothing');
      console.log(`  rp-c: 60 lessons in a shared hall: ${before.sent.length} statements one lesson at a time, ${after.sent.length} asked once`);
      // The same handful for 2 lessons in the hall as for 60.
      const smallBatch = await plainWorld(owner, s, 603, 2, true);
      const small = await statementsOf(() =>
        api.withRls(s.admin, async (tx) => reversePlan(tx, s.schoolId, await tx.cancellationBatch.findUniqueOrThrow({ where: { id: smallBatch }, select: BATCH_SELECT }), TIMEZONE, {})),
      );
      assert.equal(small.result.reinstate.length, 2);
      assert.equal(after.sent.length, small.sent.length, `2 lessons sent ${small.sent.length}, 60 sent ${after.sent.length}`);
      assert.ok(after.sent.length <= 25, `${after.sent.length} statements: ${JSON.stringify(after.sent.map((text) => text.slice(0, 40)))}`);
      assert.ok(before.sent.length > 6 * after.sent.length, `the oracle sent only ${before.sent.length}: the world does not exercise the per-lesson path`);
    });

    await check("(rp-d) the plan has the lessons' own order however the database reads the rows: by the index, and by a scan of the table", async () => {
      const batchId = await plainWorld(owner, s, 604, 40);
      const planWith = (settings: readonly string[]) =>
        api.withRls(s.admin, async (tx) => {
          for (const setting of settings) await tx.$executeRawUnsafe(`SET LOCAL ${setting} = off`);
          const plan = await reversePlan(tx, s.schoolId, await tx.cancellationBatch.findUniqueOrThrow({ where: { id: batchId }, select: BATCH_SELECT }), TIMEZONE, {});
          return plan.reinstate.map((entry) => entry.id);
        });
      const written = (await owner.query<{ id: string }>(`SELECT "calendarLessonId" AS id FROM "CancellationBatchLessons" WHERE "batchId" = $1 ORDER BY ctid`, [batchId])).rows.map((row) => row.id);
      const sorted = [...written].sort();
      assert.notDeepEqual(written, sorted, 'the rows lie in the order of their ids already: the check asks nothing');
      assert.deepEqual(await planWith(['enable_seqscan', 'enable_bitmapscan']), sorted, 'read by the index');
      assert.deepEqual(await planWith(['enable_indexscan', 'enable_indexonlyscan', 'enable_bitmapscan']), sorted, 'read by a scan of the table');
    });
  } finally {
    await sweepReversePlanSchool(owner, marker);
  }
}
