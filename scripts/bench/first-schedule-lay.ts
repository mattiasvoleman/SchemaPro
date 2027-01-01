/**
 * M15: lägger ett FÄRDIGT schema för provskolans vecka genom domaren. Schemat är skrivet någon annanstans (optimization-engine/benchmarks/unplaced.py `--dump`, över samma
 * vecka som `npm run db:seed-provskola` sår), och det här lägger varje lektion genom samma dörr som webbens *Ta in* (`BoardFillService.apply`, under radnivåskyddet som
 * skolans administratör): vad domaren nekar räknas efter kod, och efteråt frågas brädets egen lunchregel om klassdagar utan rast.
 *
 *   DIRECT_URL=<ägaren> DATABASE_URL=<app_authenticated> npm run db:seed-provskola -- --reset
 *   DIRECT_URL=<ägaren> DATABASE_URL=<app_authenticated> node_modules/.bin/ts-node --transpile-only scripts/bench/first-schedule-lay.ts <schema.json> [--week <vecka.json>] [--dump <det lagda.json>]
 *
 * `--dump` skriver det databasen sedan håller, i veckans egna id:n, så att motorns oberoende kontroll kan läsa samma schema (`unplaced.py check`).
 * `--read` lägger ingenting: det skriver bara ut det skolan redan håller (brädets väg genom first-schedule-judge.ts), till samma kontroll. En lektion utan sal skrivs med `roomId: null`.
 * En *Ta in* som nekas skriver ingenting; partiet delas då i två halvor tills de nekade brickorna står ensamma.
 * Skriptet vägrar en skola som seedens skydd inte känner igen som Provskolan, och ett bräde som inte är tomt.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { BoardFillService } from '../../src/board-fill/board-fill.service';
import { keyOf } from '../../src/board-fill/brick-key';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { refusalText } from '../../src/demo-school/demo-guard';
import { classesWithoutBreakAmong } from '../../src/swaps/lunch-break';
import { readSwapData } from '../../src/swaps/swap-snapshot';
import { deleteSeedSchool } from '../../prisma/demo-reset';
import { planProvskola, type WeekDocument } from '../../prisma/provskola';
import { PROVSKOLAN, REPO_WEEK } from '../../prisma/seed-provskola';

interface Entry {
  requirementId: string;
  roomId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

const flag = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const minutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** The most one Ta in writes (fill.dto.ts FILL_MAX_WRITES). */
const CHUNK = 150;

async function main(): Promise<void> {
  const readOnly = process.argv.includes('--read');
  const file = process.argv[2];
  const ownerUrl = process.env['DIRECT_URL'];
  if ((!readOnly && (!file || file.startsWith('--'))) || !ownerUrl || !process.env['DATABASE_URL']) throw new Error('Usage: DIRECT_URL=… DATABASE_URL=… first-schedule-lay.ts <schedule.json> [--week <week.json>] [--dump <out.json>]');
  Logger.overrideLogger(['error']);
  const schedule = readOnly ? [] : (JSON.parse(readFileSync(file!, 'utf8')) as { lessons: Entry[] }).lessons;
  const doc = JSON.parse(readFileSync(flag('week') ?? REPO_WEEK, 'utf8')) as WeekDocument;
  // The names the seed gave the week's rows are the same for every run; the ids are not. So a row of the database is found by its names.
  const plan = planProvskola(doc, PROVSKOLAN);
  const docOf = (rowId: string): string => plan.docIdOf.get(rowId)!;
  const subjectName = new Map(plan.subjects.map((row) => [docOf(row.id), row.name]));
  const groupName = new Map(plan.groups.map((row) => [docOf(row.id), row.name]));
  const teacherName = new Map(plan.teachers.map((row) => [docOf(row.id), row.lastName]));
  const roomName = new Map(plan.rooms.map((row) => [docOf(row.id), row.name]));

  // The guard the seeder has (prisma/demo-reset.ts), asked without writing: the school under the slug must be Provskolan as the seed made it.
  const guard = new PrismaClient({ adapter: createPgAdapter(ownerUrl) });
  try {
    const verdict = await deleteSeedSchool(guard, PROVSKOLAN, { write: false });
    if (verdict.kind === 'ABSENT') throw new Error('There is no provskolan: run npm run db:seed-provskola first.');
    if (verdict.kind === 'REFUSED') throw new Error(refusalText(verdict.refusal, PROVSKOLAN));
  } finally {
    await guard.$disconnect();
  }

  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined } as never;
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => []), notifyUsers: async () => 0, deliverCommitted: async () => undefined } as never;
  const masters = new MasterLessonsService(api, realtime, notifications);
  const tray = new BoardTrayService(api, masters);
  const versions = new ScheduleVersionsService(api, notifications as never);
  const fill = new BoardFillService(api, tray, masters, new PossibleTimesService(api, masters), versions);

  const admin = (await owner.query(`SELECT u.id, u."authId", u."schoolId" FROM "Users" u JOIN "Schools" s ON s.id = u."schoolId" WHERE s.slug = 'provskolan' AND u.role = 'SCHOOL_ADMIN'`)).rows[0];
  if (!admin) throw new Error('There is no provskolan: run npm run db:seed-provskola first.');
  const yearId: string = (await owner.query(`SELECT id FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`, [admin.schoolId])).rows[0].id;
  // Only onto an empty board: the parts are written one after another, so a board that already holds lessons can be left half written when a post runs out of bricks.
  const standing: number = (await owner.query(`SELECT count(*)::int AS n FROM "MasterLessons" WHERE "schoolId" = $1 AND "academicYearId" = $2`, [admin.schoolId, yearId])).rows[0].n;
  if (standing > 0 && !readOnly) throw new Error(`The board is not empty (${standing} lessons): run npm run db:seed-provskola -- --reset first.`);
  const user: AuthenticatedUser = { authId: admin.authId, role: Role.SCHOOL_ADMIN, userId: admin.id, schoolId: admin.schoolId, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false };

  const roomIds = new Map((await owner.query(`SELECT id, name FROM "Rooms" WHERE "schoolId" = $1`, [admin.schoolId])).rows.map((row) => [row.name as string, row.id as string]));
  const posts = (
    await owner.query(
      `SELECT tr.id, s.name AS subject, g.name AS "group", u."lastName" AS teacher, tr."minutesPerLesson" AS minutes, tr."lessonsPerWeek" AS lessons
         FROM "TeachingRequirements" tr
         JOIN "Subjects" s ON s.id = tr."subjectId"
         JOIN "StudentGroups" g ON g.id = tr."studentGroupId"
         LEFT JOIN "Users" u ON u.id = tr."teacherId"
        WHERE tr."schoolId" = $1
        ORDER BY tr.id`,
      [admin.schoolId],
    )
  ).rows as Array<{ id: string; subject: string; group: string; teacher: string | null; minutes: number; lessons: number }>;
  const nameKey = (subject: string, group: string, teacher: string | null, length: number, lessons: number): string => [subject, group, teacher ?? '-', length, lessons].join('|');
  const unclaimed = new Map<string, string[]>();
  for (const post of posts) {
    const key = nameKey(post.subject, post.group, post.teacher, post.minutes, post.lessons);
    unclaimed.set(key, [...(unclaimed.get(key) ?? []), post.id]);
  }
  const postOf = new Map<string, string>(); // the week's requirement -> the school's post
  for (const requirement of doc.request.requirements) {
    const key = nameKey(subjectName.get(requirement.subjectId)!, groupName.get(requirement.studentGroupId)!, requirement.teacherId ? teacherName.get(requirement.teacherId)! : null, requirement.minutesPerLesson, requirement.lessonsPerWeek);
    const id = unclaimed.get(key)?.shift();
    if (!id) throw new Error(`The school has no post for one of the week's (${key}): was it seeded from this week?`);
    postOf.set(requirement.id, id);
  }

  // What is to be laid, by post and length: the brick's key is read anew for each Ta in, since the tray numbers a post's bricks again when one of them is laid.
  const items = schedule.map((entry) => ({
    part: `${postOf.get(entry.requirementId)}|${minutes(entry.endTime) - minutes(entry.startTime)}`,
    dayOfWeek: entry.dayOfWeek,
    startTime: entry.startTime.slice(0, 5),
    roomId: roomIds.get(roomName.get(entry.roomId)!)!,
  }));

  const refused: Record<string, number> = {};
  let laid = 0;
  let noRoom = 0;
  const takeIn = async (part: typeof items): Promise<void> => {
    const { basis, bricks } = await api.withRls(
      user,
      async (tx) => {
        const now = await tray.trayIn(tx, yearId, undefined);
        return { basis: await fill.basisOf(tx, yearId, now), bricks: now.bricks };
      },
      { timeoutMs: 120_000 },
    );
    const free = new Map<string, typeof bricks>();
    for (const brick of [...bricks].sort((a, b) => a.nth - b.nth)) {
      const key = `${brick.postId}|${brick.minutes}`;
      free.set(key, [...(free.get(key) ?? []), brick]);
    }
    const asked = part.map((item) => {
      const brick = free.get(item.part)?.shift();
      if (!brick) throw new Error('The schedule has more lessons of a post than the tray has bricks: was the school reset?');
      return { key: keyOf(brick), dayOfWeek: item.dayOfWeek, startTime: item.startTime, roomId: item.roomId };
    });
    try {
      const applied = await fill.apply({ academicYearId: yearId, basis, items: asked, versionName: 'Före det lagda schemat' } as never, user);
      laid += applied.laid.length;
      noRoom += applied.laid.filter((entry) => entry.noRoom).length;
    } catch (failure) {
      if (part.length === 1) {
        const response = (failure as { response?: { code?: string } }).response;
        const code = response?.code ?? (failure instanceof Error ? failure.constructor.name : 'unknown');
        refused[code] = (refused[code] ?? 0) + 1;
        console.error(`# nekad: ${code}: ${(failure as Error).message.slice(0, 200)}`);
        return;
      }
      const half = Math.ceil(part.length / 2);
      await takeIn(part.slice(0, half));
      await takeIn(part.slice(half));
    }
  };
  for (let at = 0; at < items.length; at += CHUNK) await takeIn(items.slice(at, at + CHUNK));

  // What stands now, read as the board reads it: the lessons, and the class days with no lunch break (every lesson a Ta in laid is locked, so the rule counts them all).
  const withoutBreak = await api.withRls(
    user,
    async (tx) => {
      const data = await readSwapData(tx, user, yearId);
      return classesWithoutBreakAmong(data, data.lessons).length;
    },
    { timeoutMs: 120_000 },
  );
  const stored = (
    await owner.query(
      `SELECT s.name AS subject, g.name AS "group", u."lastName" AS teacher, r.name AS room, ml."dayOfWeek" AS "dayOfWeek",
              to_char(ml."startTime", 'HH24:MI:SS') AS "startTime", to_char(ml."endTime", 'HH24:MI:SS') AS "endTime", ml."isLocked" AS locked
         FROM "MasterLessons" ml
         JOIN "Subjects" s ON s.id = ml."subjectId"
         JOIN "StudentGroups" g ON g.id = ml."studentGroupId"
         LEFT JOIN "Users" u ON u.id = ml."teacherId"
         LEFT JOIN "Rooms" r ON r.id = ml."roomId"
        WHERE ml."schoolId" = $1 AND ml."academicYearId" = $2 AND NOT ml."isParked"
        ORDER BY ml.id`,
      [admin.schoolId, yearId],
    )
  ).rows as Array<{ subject: string; group: string; teacher: string | null; room: string | null; dayOfWeek: number; startTime: string; endTime: string; locked: boolean }>;
  console.log(JSON.stringify({ inSchedule: schedule.length, laid, stored: stored.length, locked: stored.filter((row) => row.locked).length, noRoom, refused, classDaysWithoutBreak: withoutBreak }));

  const out = flag('dump');
  if (out) {
    const roomDoc = new Map([...roomName].map(([docId, name]) => [name, docId]));
    const byKey = new Map<string, string[]>();
    for (const requirement of doc.request.requirements) {
      const key = [subjectName.get(requirement.subjectId), groupName.get(requirement.studentGroupId), requirement.teacherId ? teacherName.get(requirement.teacherId) : '-', requirement.minutesPerLesson].join('|');
      for (let n = 0; n < requirement.lessonsPerWeek; n += 1) byKey.set(key, [...(byKey.get(key) ?? []), requirement.id]);
    }
    const lessons = stored.map((row) => {
      const key = [row.subject, row.group, row.teacher ?? '-', minutes(row.endTime) - minutes(row.startTime)].join('|');
      const requirementId = byKey.get(key)?.shift();
      if (!requirementId) throw new Error(`A lesson of the database has no post in the week (${key}).`);
      return { requirementId, roomId: row.room ? roomDoc.get(row.room) : null, dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime };
    });
    writeFileSync(out, JSON.stringify({ week: doc.name, lessons }));
  }

  await owner.end();
  // The services' pool stays open: the run is over.
  process.exit(0);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
