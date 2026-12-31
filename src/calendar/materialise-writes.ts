import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { analyzeLessonParents, KEY_PLAN_ROWS, renewKeyPlans, withoutBitmapScans } from '../database/plan-hygiene';
import { keptTeachersJson } from './lesson-teacher-rows';

/**
 * UTLÄGGNINGEN SKRIVS I MÄNGD (E9, "utläggningen är nästa tak").
 *
 * CalendarService.materialise lade ut varje rad med en nästlad `create` av sitt eget: raden, dess lärare, dess extra klasser, dess namngivna elever och en läsning av raden
 * (cirka fyra uttalanden), en lunch för varje klass och dag med en `upsert` och en rast för varje klass, dag och rast med en `create`, allt i publiceringens ena transaktion på
 * 120 s. En skola med sex klasser har cirka 6 500 rader (och lika många lärare, 1 300 lunch- och 2 600 rastrader) på ett läsår, och mätt tog det 4 uttalanden för varje rad:
 * första publiceringen i en vanlig skola föll på tiden. Nu beslutas varje rad i minnet, som förr (stängningar, lov, parkerade, redan lagda, lunchens och rastens veckor), och
 * skrivs tillsammans: ett uttalande för raderna, ett för lärarna, ett för de extra klasserna, ett för de namngivna eleverna, ett för lunchen och ett för rasterna, var och
 * ett över `unnest` av arrayer (en parameter för varje array, så ingen bindgräns hur stor skolan än är), i bitar av WRITE_CHUNK rader.
 *
 * Innehållet, ordningen i tabellerna (raderna före det som hänger på dem), triggrarna (SS12000:s versionsuttalanden är statement-triggrar över övergångstabellerna, så de går
 * en gång för varje bit och inte för varje rad) och svaret är de samma. Id:na till raderna skapas här (`randomUUID`), så att det som hänger på dem kan skrivas utan att läsa dem.
 */

/** A set statement over this many rows: long enough to be few (a school of 60 000 rows is six), short enough to be a statement and not a minute. */
export const WRITE_CHUNK = 10_000;

/**
 * THE API'S CLOCK, as the nested `create`s wrote it. Prisma fills `createdAt` (`@default(now())`) and `updatedAt` (`@updatedAt`) from `new Date()` in the API process, at the
 * moment a row is written, and the calendar feed reads them so: a lesson's LAST-MODIFIED and SEQUENCE are its row's `updatedAt` "written on the API's clock by whatever moves or
 * cancels it" (calendar-feed/ics.ts). `now()` in the SQL is the database's clock at the start of the publication's transaction, up to four minutes earlier (a publication in Utkast may run 240 s) and on another host
 * with a clock of its own: a cancellation saved while the publication ran, or one written on an API clock that is ahead of the database's, could then be given an `updatedAt`
 * BEFORE the row it cancels. Every statement therefore carries the time it was built, taken here.
 */
const apiClock = (): string => new Date().toISOString();

export interface LessonInsert {
  masterLessonId: string;
  subjectId: string;
  studentGroupId: string;
  roomId: string | null;
  /** `YYYY-MM-DD`. */
  date: string;
  startsAt: Date;
  endsAt: Date;
  status: 'SCHEDULED' | 'CANCELLED';
  note: string | null;
  cancelCause: 'TEACHER_UNAVAILABLE' | 'ROOM_UNAVAILABLE' | null;
  /** LEAD first, then ASSISTANT: the order the nested create wrote them in. */
  teachers: Array<{ teacherId: string; role: 'LEAD' | 'ASSISTANT' }>;
  extraGroupIds: string[];
  studentIds: string[];
}

/** A row laid CANCELLED on a closure does not follow its lesson from the start: what the lesson's teachers are is kept (held-passes.ts). */
const keptOfRow = (row: { status: 'SCHEDULED' | 'CANCELLED'; teachers: ReadonlyArray<{ teacherId: string; role: 'LEAD' | 'ASSISTANT' }> }): string | null =>
  row.status === 'CANCELLED'
    ? keptTeachersJson({
        teacherId: row.teachers.find((teacher) => teacher.role === 'LEAD')?.teacherId ?? null,
        coTeacherId: row.teachers.find((teacher) => teacher.role === 'ASSISTANT')?.teacherId ?? null,
      })
    : null;

export interface LunchUpsert {
  studentGroupId: string;
  date: string;
  startsAt: Date;
  endsAt: Date;
}

export interface RastInsert {
  studentGroupId: string;
  name: string;
  date: string;
  startsAt: Date;
  endsAt: Date;
}

const chunksOf = <T>(items: readonly T[]): T[][] => {
  const chunks: T[][] = [];
  for (let from = 0; from < items.length; from += WRITE_CHUNK) chunks.push(items.slice(from, from + WRITE_CHUNK));
  return chunks;
};

/** The rows, and then what hangs on them: the lessons, their teachers, their extra classes, their named pupils. */
export async function writeLessons(tx: PrismaClient, schoolId: string, rows: readonly LessonInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const withIds = rows.map((row) => ({ id: randomUUID(), ...row }));
  // A big write meets the state of the planner's knowledge of the tables (plan-hygiene.ts): the plans a connection kept from tables of a page or two are thrown away, and in the
  // state of few rows and many pages the plan is made with bitmap scans off. The parents' own checks (the lesson they are made from, the class, the subject, the room)
  // are against tables that are as big as they will be, so the plans go before the parents; those of what hangs on them go after them, when the table they are checked
  // against is as big as it will be: a plan made before is made against a page or two, and is the one to throw away.
  const big = rows.length >= KEY_PLAN_ROWS;
  const guarded = <T>(run: () => Promise<T>): Promise<T> => (big ? withoutBitmapScans(tx, run) : run());
  if (big) await renewKeyPlans(tx);
  await guarded(async () => {
    for (const chunk of chunksOf(withIds)) {
      const at = apiClock();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "CalendarLessons" ("id", "schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", "date", "startsAt", "endsAt", "status", "note", "cancelCause", "teachersWhenLeft", "createdAt", "updatedAt")
        SELECT v."id", ${schoolId}::uuid, v."masterLessonId", v."subjectId", v."studentGroupId", v."roomId", v."date", v."startsAt", v."endsAt",
               v."status"::"LessonStatus", v."note", v."cancelCause"::"LessonCancelCause", v."kept"::jsonb, ${at}::timestamptz, ${at}::timestamptz
          FROM unnest(
                 ${chunk.map((row) => row.id)}::uuid[], ${chunk.map((row) => row.masterLessonId)}::uuid[], ${chunk.map((row) => row.subjectId)}::uuid[],
                 ${chunk.map((row) => row.studentGroupId)}::uuid[], ${chunk.map((row) => row.roomId)}::uuid[], ${chunk.map((row) => row.date)}::date[],
                 ${chunk.map((row) => row.startsAt.toISOString())}::timestamptz[], ${chunk.map((row) => row.endsAt.toISOString())}::timestamptz[],
                 ${chunk.map((row) => row.status)}::text[], ${chunk.map((row) => row.note)}::text[], ${chunk.map((row) => row.cancelCause)}::text[], ${chunk.map(keptOfRow)}::text[]
               ) AS v("id", "masterLessonId", "subjectId", "studentGroupId", "roomId", "date", "startsAt", "endsAt", "status", "note", "cancelCause", "kept")
      `);
    }
  });
  // The lessons are written: the planner is told what the two parents hold now, so that the checks of what hangs on them are planned against it (plan-hygiene.ts, g580 M-1).
  if (big) await analyzeLessonParents(tx);
  if (big) await renewKeyPlans(tx);
  await guarded(async () => {
    const teachers = withIds.flatMap((row) => row.teachers.map((teacher) => ({ lessonId: row.id, ...teacher })));
    for (const chunk of chunksOf(teachers)) {
      const at = apiClock();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", "role", "createdAt")
        SELECT ${schoolId}::uuid, v."lessonId", v."teacherId", v."role"::"TeacherAssignmentRole", ${at}::timestamptz
          FROM unnest(${chunk.map((row) => row.lessonId)}::uuid[], ${chunk.map((row) => row.teacherId)}::uuid[], ${chunk.map((row) => row.role)}::text[]) AS v("lessonId", "teacherId", "role")
      `);
    }
    const groups = withIds.flatMap((row) => row.extraGroupIds.map((studentGroupId) => ({ lessonId: row.id, studentGroupId })));
    for (const chunk of chunksOf(groups)) {
      const at = apiClock();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "CalendarLessonGroups" ("schoolId", "calendarLessonId", "studentGroupId", "createdAt")
        SELECT ${schoolId}::uuid, v."lessonId", v."studentGroupId", ${at}::timestamptz
          FROM unnest(${chunk.map((row) => row.lessonId)}::uuid[], ${chunk.map((row) => row.studentGroupId)}::uuid[]) AS v("lessonId", "studentGroupId")
      `);
    }
    const pupils = withIds.flatMap((row) => row.studentIds.map((studentId) => ({ lessonId: row.id, studentId })));
    for (const chunk of chunksOf(pupils)) {
      const at = apiClock();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "CalendarLessonStudents" ("schoolId", "calendarLessonId", "studentId", "createdAt")
        SELECT ${schoolId}::uuid, v."lessonId", v."studentId", ${at}::timestamptz
          FROM unnest(${chunk.map((row) => row.lessonId)}::uuid[], ${chunk.map((row) => row.studentId)}::uuid[]) AS v("lessonId", "studentId")
      `);
    }
  });
}

/**
 * A class's meal on a day, REPLACED when it is there (an upsert: the meal's time is the sitting's, and nothing hangs on it). The last of two for one class and day wins, as
 * two upserts one after the other did (the sittings keep two of one class from holding the same day, so it does not happen).
 */
export async function writeLunches(tx: PrismaClient, schoolId: string, rows: readonly LunchUpsert[]): Promise<void> {
  if (rows.length === 0) return;
  const last = new Map<string, LunchUpsert>();
  for (const row of rows) last.set(`${row.studentGroupId}|${row.date}`, row);
  for (const chunk of chunksOf([...last.values()])) {
    const at = apiClock();
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "CalendarLunches" ("schoolId", "studentGroupId", "date", "startsAt", "endsAt", "createdAt", "updatedAt")
      SELECT ${schoolId}::uuid, v."studentGroupId", v."date", v."startsAt", v."endsAt", ${at}::timestamptz, ${at}::timestamptz
        FROM unnest(${chunk.map((row) => row.studentGroupId)}::uuid[], ${chunk.map((row) => row.date)}::date[],
                    ${chunk.map((row) => row.startsAt.toISOString())}::timestamptz[], ${chunk.map((row) => row.endsAt.toISOString())}::timestamptz[])
             AS v("studentGroupId", "date", "startsAt", "endsAt")
      ON CONFLICT ("studentGroupId", "date") DO UPDATE SET "startsAt" = EXCLUDED."startsAt", "endsAt" = EXCLUDED."endsAt", "updatedAt" = EXCLUDED."updatedAt"
    `);
  }
}

/** The rasts of the window (they were cleared before: a rast carries nothing a delete could lose). */
export async function writeRasts(tx: PrismaClient, schoolId: string, rows: readonly RastInsert[]): Promise<void> {
  if (rows.length === 0) return;
  for (const chunk of chunksOf(rows)) {
    const at = apiClock();
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "CalendarRasts" ("schoolId", "studentGroupId", "name", "date", "startsAt", "endsAt", "createdAt", "updatedAt")
      SELECT ${schoolId}::uuid, v."studentGroupId", v."name", v."date", v."startsAt", v."endsAt", ${at}::timestamptz, ${at}::timestamptz
        FROM unnest(${chunk.map((row) => row.studentGroupId)}::uuid[], ${chunk.map((row) => row.name)}::text[], ${chunk.map((row) => row.date)}::date[],
                    ${chunk.map((row) => row.startsAt.toISOString())}::timestamptz[], ${chunk.map((row) => row.endsAt.toISOString())}::timestamptz[])
             AS v("studentGroupId", "name", "date", "startsAt", "endsAt")
    `);
  }
}
