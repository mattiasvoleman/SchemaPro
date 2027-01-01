/**
 * Salväljaren (E3) och en sal som flera lektioner får dela: the room chooser against the judge, as the API role under RLS.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-salvaljare-delade-salar.ts
 *
 * The prune does not count pupils in a room the school lets several lessons share (the judge does), so a room whose seats are taken was
 * called free and ranked among the rooms a lesson can have, and refused by the judge when it was chosen. The chooser asks the judge of such
 * rooms. A room it calls free is never one the judge refuses for the room, and the one it cannot seat is named with the lesson that sits in it.
 * It works in a school of its own and drops it.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { WhatFitsService } from '../../src/calendar/what-fits.service';
import { PrismaService } from '../../src/database/prisma.service';

const SLUG = 'probe-salvaljare-delade-salar';

async function main() {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const masters = new MasterLessonsService(api, { notifyMasterTimetableChanged: () => undefined } as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
  const fitting = new WhatFitsService(api, new PossibleTimesService(api, masters));
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  try {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
    const school = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
    const year = (await one<{ id: string }>(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'p', '2026-08-15', '2027-06-11', true, 'NIOARIG', now()) RETURNING id`, [school])).id;
    const person = async (label: string, role: string, group: string | null = null, profile: string | null = null) => {
      const authId = randomUUID();
      const row = await one<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "adminProfile", "studentGroupId", "updatedAt") VALUES ($1, $2, $3, 'Probe', $4, $5, true, $6, $7, now()) RETURNING id`,
        [school, `${SLUG}-${label}@example.invalid`, label, role, authId, profile, group],
      );
      return { id: row.id, authId };
    };
    const klass = async (name: string) => {
      const id = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now()) RETURNING id`, [school, year, name])).id;
      for (let pupil = 0; pupil < 4; pupil++) await person(`${name}-p${pupil}`, 'STUDENT', id);
      return id;
    };
    const [a, b] = [await klass('7A'), await klass('7B')];
    const [t1, t2] = [await person('T1', 'TEACHER'), await person('T2', 'TEACHER')];
    const subject = (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Ma', now()) RETURNING id`, [school])).id;
    const room = async (name: string, capacity: number, shared: boolean) => (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "canBeShared", "updatedAt") VALUES ($1, $2, $3, $4, now()) RETURNING id`, [school, name, capacity, shared])).id;
    const [shared, plain] = [await room('Delad 6', 6, true), await room('Vanlig 30', 30, false)];
    const lesson = async (group: string, teacher: string, roomId: string, day: number) =>
      (await one<{ id: string }>(`INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "isParked", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, '09:00', '10:00', false, false, 'ALL_WEEKS', false, now()) RETURNING id`, [school, year, subject, group, teacher, roomId, day])).id;
    await lesson(a, t1.id, shared, 2); // seven A: four pupils in a room of six seats
    const moved = await lesson(b, t2.id, plain, 4); // seven B: four more would be eight
    await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "placementSharedMode", "updatedAt") VALUES ($1, false, '11:00', '13:00', 30, 'SOFT'::"PlacementRuleMode", now()) ON CONFLICT ("schoolId") DO UPDATE SET "placementSharedMode" = EXCLUDED."placementSharedMode"`, [school]);
    const admin = await person('admin', 'SCHOOL_ADMIN', null, 'SCHEMALAGGARE');
    const caller = { authId: admin.authId, userId: admin.id, schoolId: school, role: Role.SCHOOL_ADMIN, adminProfile: 'SCHEMALAGGARE', channel: 'WEB', hrRead: false } as unknown as AuthenticatedUser;

    const chosen = await fitting.roomChoices({ lessonId: moved, dayOfWeek: 2, startTime: '09:00' }, caller);
    for (const row of chosen.rooms) {
      const verdict = await masters.judgeMoves({ moves: [{ lessonId: moved, dayOfWeek: 2, startTime: '09:00', endTime: '10:00', roomId: row.roomId }] }, caller);
      const refusedForTheRoom = verdict.moves[0]!.refusals.some((refusal) => refusal.reason === 'ROOM');
      if (row.state === 'FREE') assert.ok(!refusedForTheRoom, `${row.name}: the chooser says free (rank ${row.rank}) and the judge refuses the room`);
    }
    const full = chosen.rooms.find((row) => row.roomId === shared)!;
    assert.equal(full.state, 'BUSY', 'the room whose six seats the seven A holds is busy for seven B');
    assert.equal(full.rank, null, 'and it is not ranked among the rooms the lesson can have');
    assert.equal(full.occupant?.className, '7A');
    assert.equal(chosen.rooms[0]!.roomId, plain, 'the room that is free comes first');
    console.log('  ok  salväljaren: a shared room with no seats left is busy and unranked, as the judge says');

    // E19 (g765): Vad kan ligga här with a room in mind, against the chooser, and the shared room. A brick of seven B (four pupils, teacher T2) asked at Tuesday 09:00, where seven A's four pupils hold four of
    // the shared room's six seats.
    const probeBrick = { academicYearId: year, studentGroupId: b, subjectId: subject, minutes: 60, teacherId: t2.id };
    const fitsAt = async () => (await fitting.whatFits({ academicYearId: year, dayOfWeek: 2, startTime: '09:00', candidates: [{ brick: probeBrick }] }, caller)).answers[0]!;
    // a. The plain room is free: it is given, and nothing is said to be lacking.
    const given = await fitsAt();
    assert.deepEqual([given.answer, given.lessons![0]!.roomId, given.roomless, given.sharedRoom], ['FREE', plain, undefined, undefined], 'the free room is given');
    // b. Another class holds the plain room then, and the shared room is the only one the prune calls free (the judge counts the seats): the brick is not said to have no free room.
    const third = await klass('7C');
    const t3 = await person('T3', 'TEACHER');
    const holder = await lesson(third, t3.id, plain, 2);
    const onlyShared = await fitsAt();
    assert.deepEqual([onlyShared.answer, onlyShared.lessons![0]!.roomId, onlyShared.roomless, onlyShared.sharedRoom], ['FREE', null, undefined, true], 'only a shared room is free as far as the prune can say: none is given, and none is said to be lacking');
    // c. The shared room is not shared: it is held too, and no room is free. The answer says so, and the chooser has no free room either.
    await owner.query(`UPDATE "Rooms" SET "canBeShared" = false WHERE id = $1`, [shared]);
    const noneFree = await fitsAt();
    assert.deepEqual([noneFree.answer, noneFree.lessons![0]!.roomId, noneFree.roomless, noneFree.sharedRoom], ['FREE', null, true, undefined], 'no room is free: the brick is said to have none');
    const chooserAt = await fitting.roomChoices({ brick: probeBrick, dayOfWeek: 2, startTime: '09:00' }, caller);
    assert.equal(chooserAt.rooms.filter((row) => row.state === 'FREE').length, 0, 'the chooser has no free room at the time where the answer says there is none');
    // The judge refuses the plain room that is held then, as the chooser says.
    const judged = await masters.judgeMoves({ moves: [{ lessonId: moved, dayOfWeek: 2, startTime: '09:00', endTime: '10:00', roomId: plain }] }, caller);
    assert.ok(judged.moves[0]!.refusals.some((refusal) => refusal.reason === 'ROOM'), 'the judge refuses the room that the chooser calls busy');
    await owner.query(`UPDATE "Rooms" SET "canBeShared" = true WHERE id = $1`, [shared]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [holder]);
    console.log('  ok  vad kan ligga här: a free room is given, only a shared room is not said to be none, and no free room is said to be none, as the chooser and the judge say');

    // The school's LOCK rule for the subject is the other half of the generator's rule (g524 M-1): a free room with seats enough, in a lesson of a subject the school
    // has locked to other rooms, is not a room the lesson may have. Ma is locked to 'Vanlig 30'; 'Annan 30' is free and as big, and says it is locked out.
    const other = await room('Annan 30', 30, false);
    const rule = await one<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "updatedAt") VALUES ($1, $2, 'LOCK', now()) RETURNING id`, [school, subject]);
    await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [school, rule.id, plain]);
    const bound = new Map((await fitting.roomChoices({ lessonId: moved, dayOfWeek: 2, startTime: '09:00' }, caller)).rooms.map((row) => [row.roomId, row]));
    assert.deepEqual([bound.get(plain)!.rank, bound.get(plain)!.allowed, bound.get(plain)!.lockedOut], [1, true, false], 'the room the rule names is ranked first');
    assert.deepEqual(
      [bound.get(other)!.state, bound.get(other)!.rank, bound.get(other)!.allowed, bound.get(other)!.lockedOut, bound.get(other)!.tooSmall, bound.get(other)!.typeOk],
      ['FREE', null, false, true, false, true],
      'the free room of the same size is not ranked, and says the rule is why',
    );
    assert.equal(bound.get(other)!.lockLeavesNone, false, 'the rule leaves a room the lesson may have');
    console.log('  ok  salväljaren: a room the subject\'s LOCK rule leaves out is free, unranked and says it is locked out');

    // A rule that leaves no room at all (g528 L-4): Fysik is locked to a room of two seats, and the class has four pupils. Every room is outside the rule, and it is not
    // "locked to other rooms", since there are none: the chooser says the rule has no room that will do.
    const fysik = (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Fy', now()) RETURNING id`, [school])).id;
    const tiny = await room('Liten 2', 2, false);
    const second = await one<{ id: string }>(`INSERT INTO "RoomPreferences" ("schoolId", "subjectId", kind, "updatedAt") VALUES ($1, $2, 'LOCK', now()) RETURNING id`, [school, fysik]);
    await owner.query(`INSERT INTO "RoomPreferenceRooms" ("schoolId", "preferenceId", "roomId") VALUES ($1, $2, $3)`, [school, second.id, tiny]);
    const fysikLesson = (await one<{ id: string }>(`INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "isParked", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 5, '09:00', '10:00', false, false, 'ALL_WEEKS', false, now()) RETURNING id`, [school, year, fysik, a, t1.id, plain])).id;
    const none = (await fitting.roomChoices({ lessonId: fysikLesson, dayOfWeek: 3, startTime: '09:00' }, caller)).rooms;
    assert.ok(none.length >= 4 && none.every((row) => row.lockLeavesNone && row.rank === null && !row.allowed), 'every room says the rule leaves no room, and none is ranked');
    assert.deepEqual(none.filter((row) => !row.lockedOut).map((row) => row.roomId), [tiny], 'the rooms outside the rule say so; the room the rule names is too small');
    console.log('  ok  salväljaren: a rule that leaves no room at all says so on every room');
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
    await owner.end();
    await api.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
