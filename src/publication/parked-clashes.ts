import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { clashPairs, yearClashes, type YearClashKind } from '../common/year-clashes';
import type { GateFinding } from './publication-gates';
import { clashPeopleOf, KIND_LABEL, WEEKDAY } from './publication-gates.reader';

/*
 * PUB_PARKED_CLASHES: what is laid on the time of a lesson parked by hand.
 *
 * A lesson parked by hand keeps the rows it was published with (calendar/tray-rows.ts). The judge, the database's rule and the materialising read placed lessons only, so the board shows the time as free,
 * and what is laid there gets rows beside the parked lesson's: the class, the teacher or the room twice on the same day, and nothing else says so. The rows themselves are therefore asked, as the
 * publication leaves them (in its transaction, after its writes; a parked lesson that was moved before it was parked has had its rows moved by then): which planned rows of parked lessons, from now and in
 * the days of the publication, meet a row that is not cancelled, by the rule PUB_CLASHES pairs lessons by.
 */

/** One row of the calendar that meets the parked lesson's row `parkedRowId` in time on its day; the parked row is among them. */
export interface MeetingRow {
  parkedRowId: string;
  id: string;
  /** YYYY-MM-DD */
  date: string;
  masterId: string | null;
  /** Whether the row's own lesson is parked. */
  parked: boolean;
  /** The school's clock. */
  startTime: string;
  endTime: string;
  subjectId: string;
  subjectName: string;
  roomId: string | null;
  studentGroupId: string;
  groupName: string;
  extraGroupIds: string[];
  extraGroupNames: string[];
  teacherIds: string[];
  /** The pupils the row names for its own sake; the arrival of a pupil moved for the day is not one. */
  studentIds: string[];
}

export interface ParkedClashRange {
  academicYearId: string;
  /** The publication's days. */
  from: string;
  to: string;
  now: Date;
}

/** One statement: the parked lessons' planned rows ahead, each with every row of its day that meets it in time, itself included. With `among`, only those rows of the others that are these lessons'. */
export const readMeetingRows = (tx: PrismaClient, range: ParkedClashRange, among?: readonly string[]): Promise<MeetingRow[]> =>
  tx.$queryRaw<MeetingRow[]>(Prisma.sql`
    WITH parked AS (
      SELECT c.id, c."date", c."startsAt", c."endsAt", sc.timezone
      FROM "CalendarLessons" c
      JOIN "MasterLessons" m ON m.id = c."masterLessonId"
      JOIN "Schools" sc ON sc.id = c."schoolId"
      WHERE m."academicYearId" = ${range.academicYearId}::uuid AND m."isParked" AND c.status <> 'CANCELLED'
        AND c."date" BETWEEN ${range.from}::date AND ${range.to}::date AND c."startsAt" > ${range.now}
    )
    SELECT p.id::text AS "parkedRowId", o.id::text AS id, o."date"::text AS date, o."masterLessonId"::text AS "masterId", coalesce(m."isParked", false) AS parked,
      to_char(o."startsAt" AT TIME ZONE p.timezone, 'HH24:MI') AS "startTime", to_char(o."endsAt" AT TIME ZONE p.timezone, 'HH24:MI') AS "endTime",
      o."subjectId"::text AS "subjectId", s.name AS "subjectName", o."roomId"::text AS "roomId", o."studentGroupId"::text AS "studentGroupId", g.name AS "groupName",
      ARRAY(SELECT x."studentGroupId"::text FROM "CalendarLessonGroups" x JOIN "StudentGroups" xg ON xg.id = x."studentGroupId" WHERE x."calendarLessonId" = o.id ORDER BY xg.name, xg.id) AS "extraGroupIds",
      ARRAY(SELECT xg.name FROM "CalendarLessonGroups" x JOIN "StudentGroups" xg ON xg.id = x."studentGroupId" WHERE x."calendarLessonId" = o.id ORDER BY xg.name, xg.id) AS "extraGroupNames",
      ARRAY(SELECT t."teacherId"::text FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = o.id ORDER BY t.role, t."teacherId") AS "teacherIds",
      ARRAY(SELECT n."studentId"::text FROM "CalendarLessonStudents" n WHERE n."calendarLessonId" = o.id AND n."moveId" IS NULL ORDER BY n."studentId") AS "studentIds"
    FROM parked p
    JOIN "CalendarLessons" o ON o."date" = p."date" AND o."startsAt" < p."endsAt" AND o."endsAt" > p."startsAt" AND o.status <> 'CANCELLED'
    LEFT JOIN "MasterLessons" m ON m.id = o."masterLessonId"
    JOIN "Subjects" s ON s.id = o."subjectId"
    JOIN "StudentGroups" g ON g.id = o."studentGroupId"
    ${among ? Prisma.sql`WHERE o.id = p.id OR o."masterLessonId" = ANY(${[...among]}::uuid[])` : Prisma.empty}
  `);

/** The lesson of a row, or the row itself where it has none. */
const lessonOf = (row: MeetingRow): string => row.masterId ?? row.id;
const isoWeekday = (date: string): number => new Date(`${date}T00:00:00.000Z`).getUTCDay() || 7;
const clockOf = (row: MeetingRow): string => `${row.startTime}–${row.endTime}`;
const textOf = (row: MeetingRow): string => `${row.subjectName} · ${[row.groupName, ...row.extraGroupNames].join(' + ')}`;

/** One parked row and the others it meets, as far as pairing them goes: the weeks of a term are mostly alike, and are paired once. */
interface Cluster {
  /** The parked row first. */
  rows: MeetingRow[];
  dates: string[];
}

function clustersOf(rows: readonly MeetingRow[]): Cluster[] {
  const byParked = new Map<string, MeetingRow[]>();
  for (const row of rows) {
    const list = byParked.get(row.parkedRowId);
    if (list) list.push(row);
    else byParked.set(row.parkedRowId, [row]);
  }
  const alike = new Map<string, Cluster>();
  for (const list of byParked.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => Number(b.id === b.parkedRowId) - Number(a.id === a.parkedRowId) || lessonOf(a).localeCompare(lessonOf(b)) || a.startTime.localeCompare(b.startTime));
    const key = JSON.stringify([
      isoWeekday(list[0]!.date),
      list.map((row) => [lessonOf(row), row.parked, row.startTime, row.endTime, row.roomId, row.studentGroupId, row.extraGroupIds, row.teacherIds, row.studentIds]),
    ]);
    const cluster = alike.get(key);
    if (cluster) cluster.dates.push(list[0]!.date);
    else alike.set(key, { rows: list, dates: [list[0]!.date] });
  }
  return [...alike.values()];
}

/** A way a parked lesson's row and another meet, over the weeks: the two rows as first seen, and the days. */
interface ParkedPair {
  kind: YearClashKind;
  parked: MeetingRow;
  other: MeetingRow;
  weekday: number;
  dates: Set<string>;
}

/**
 * The pairs among the rows: one for each pair of lessons, way of clashing, weekday and time. Two parked lessons that meet are one pair.
 * The reads of who shares pupils are made only when something meets a parked row.
 */
async function parkedPairs(tx: PrismaClient, user: AuthenticatedUser, academicYearId: string, rows: readonly MeetingRow[]): Promise<ParkedPair[]> {
  const clusters = clustersOf(rows);
  if (clusters.length === 0) return [];
  const people = await clashPeopleOf(tx, user, academicYearId, clusters.flatMap((cluster) => cluster.rows));
  const found = new Map<string, ParkedPair>();
  for (const cluster of clusters) {
    const lessons = cluster.rows.map((row, index) => ({
      id: String(index),
      subjectId: row.subjectId,
      dayOfWeek: 1,
      startTime: row.startTime,
      endTime: row.endTime,
      teacherId: row.teacherIds[0] ?? null,
      coTeacherId: row.teacherIds[1] ?? null,
      roomId: row.roomId,
      studentGroupId: row.studentGroupId,
      extraGroupIds: row.extraGroupIds,
      studentIds: row.studentIds,
    }));
    for (const pair of clashPairs(yearClashes({ lessons, constraints: [], pupilBuffers: [], ...people }))) {
      if (pair.lessonIds.length !== 2 || !pair.lessonIds.includes('0')) continue;
      const parked = cluster.rows[0]!;
      const other = cluster.rows[Number(pair.lessonIds.find((id) => id !== '0'))]!;
      const weekday = isoWeekday(parked.date);
      const sides = [`${lessonOf(parked)} ${clockOf(parked)}`, `${lessonOf(other)} ${clockOf(other)}`];
      if (other.parked) sides.sort();
      const key = JSON.stringify([pair.kind, sides, weekday]);
      const line = found.get(key) ?? { kind: pair.kind, parked, other, weekday, dates: new Set<string>() };
      for (const date of cluster.dates) line.dates.add(date);
      found.set(key, line);
    }
  }
  return [...found.values()];
}

/**
 * PUB_PARKED_CLASHES: one line for each pair, with the number of days and the first of them.
 * A year with no parked lesson is not asked (publications.service.ts).
 */
export async function parkedClashFinding(tx: PrismaClient, user: AuthenticatedUser, range: ParkedClashRange): Promise<GateFinding> {
  const pairs = await parkedPairs(tx, user, range.academicYearId, await readMeetingRows(tx, range));
  const entries = pairs.map(({ kind, parked, other, weekday, dates }) => {
    const sameTime = clockOf(parked) === clockOf(other);
    const side = (row: MeetingRow) => `${row.parked ? 'den parkerade ' : ''}${textOf(row)}${sameTime ? '' : ` ${clockOf(row)}`}`;
    const days = `${dates.size} ${dates.size === 1 ? 'dag' : 'dagar'} fr.o.m. ${[...dates].sort()[0]}`;
    return {
      label: `${KIND_LABEL[kind]}: ${side(other)} och ${side(parked)}, ${WEEKDAY[weekday]}${sameTime ? ` ${clockOf(parked)}` : ''}, ${days}`,
      masterLessonId: parked.masterId!,
      groupId: parked.studentGroupId,
    };
  });
  entries.sort((a, b) => a.label.localeCompare(b.label, 'sv'));
  return { code: 'PUB_PARKED_CLASHES', count: entries.length, entries };
}

/** What a hand move in Direkt is told when the rows it moved now stand on a parked lesson's: the engine catalogue's PARKED_ROWS_MET. */
export interface ParkedRowsWarning {
  code: 'PARKED_ROWS_MET';
  params: { kind: YearClashKind; lesson: string; count: number; date: string };
}

/** A warning of parkedRowsMet, and the first of the moved lessons found on the parked one's time (a change of many lessons says it there). */
export interface ParkedRowsMet {
  movedLessonId: string;
  warning: ParkedRowsWarning;
}

/**
 * The same question of the lessons a hand has just moved, in Direkt, where no publication follows to ask it: one warning for each parked lesson and
 * way of clashing, over all its days. Never a refusal. A caller asks only where the move changed a published row.
 */
export async function parkedRowsMet(tx: PrismaClient, user: AuthenticatedUser, of: { academicYearId: string; movedLessonIds: readonly string[] }): Promise<ParkedRowsMet[]> {
  const range = { academicYearId: of.academicYearId, from: '1900-01-01', to: '9999-12-31', now: new Date() };
  const pairs = await parkedPairs(tx, user, of.academicYearId, await readMeetingRows(tx, range, of.movedLessonIds));
  const byParked = new Map<string, { kind: YearClashKind; parked: MeetingRow; moved: MeetingRow; dates: Set<string> }>();
  for (const { kind, parked, other, dates } of pairs) {
    const key = `${kind} ${lessonOf(parked)}`;
    const line = byParked.get(key) ?? { kind, parked, moved: other, dates: new Set<string>() };
    for (const date of dates) line.dates.add(date);
    byParked.set(key, line);
  }
  return [...byParked.values()]
    .map(({ kind, parked, moved, dates }) => ({ movedLessonId: moved.masterId!, warning: { code: 'PARKED_ROWS_MET' as const, params: { kind, lesson: textOf(parked), count: dates.size, date: [...dates].sort()[0]! } } }))
    .sort((a, b) => a.warning.params.lesson.localeCompare(b.warning.params.lesson, 'sv') || a.warning.params.kind.localeCompare(b.warning.params.kind));
}

/** The warnings alone, for the answer of one move. */
export const parkedRowsWarnings = async (tx: PrismaClient, user: AuthenticatedUser, of: { academicYearId: string; movedLessonIds: readonly string[] }): Promise<ParkedRowsWarning[]> =>
  (await parkedRowsMet(tx, user, of)).map((met) => met.warning);
