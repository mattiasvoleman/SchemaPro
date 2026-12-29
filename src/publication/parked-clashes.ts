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
  timezone: string;
  now: Date;
}

/** One statement: the parked lessons' planned rows ahead, each with every row of its day that meets it in time, itself included. */
export const readMeetingRows = (tx: PrismaClient, range: ParkedClashRange): Promise<MeetingRow[]> =>
  tx.$queryRaw<MeetingRow[]>(Prisma.sql`
    WITH parked AS (
      SELECT c.id, c."date", c."startsAt", c."endsAt"
      FROM "CalendarLessons" c
      JOIN "MasterLessons" m ON m.id = c."masterLessonId"
      WHERE m."academicYearId" = ${range.academicYearId}::uuid AND m."isParked" AND c.status <> 'CANCELLED'
        AND c."date" BETWEEN ${range.from}::date AND ${range.to}::date AND c."startsAt" > ${range.now}
    )
    SELECT p.id::text AS "parkedRowId", o.id::text AS id, o."date"::text AS date, o."masterLessonId"::text AS "masterId", coalesce(m."isParked", false) AS parked,
      to_char(o."startsAt" AT TIME ZONE ${range.timezone}, 'HH24:MI') AS "startTime", to_char(o."endsAt" AT TIME ZONE ${range.timezone}, 'HH24:MI') AS "endTime",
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

/**
 * PUB_PARKED_CLASHES. One line for each pair of lessons, way of clashing, weekday and time, with the number of days and the first of them; two parked lessons that meet are one pair.
 * A year with no parked lesson is not asked (publications.service.ts).
 */
export async function parkedClashFinding(tx: PrismaClient, user: AuthenticatedUser, range: ParkedClashRange): Promise<GateFinding> {
  const rows = await readMeetingRows(tx, range);
  const clusters = clustersOf(rows);
  if (clusters.length === 0) return { code: 'PUB_PARKED_CLASHES', count: 0 };
  const people = await clashPeopleOf(tx, user, range.academicYearId, clusters.flatMap((cluster) => cluster.rows));
  const found = new Map<string, { kind: YearClashKind; parked: MeetingRow; other: MeetingRow; weekday: number; dates: Set<string> }>();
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
  const entries = [...found.values()].map(({ kind, parked, other, weekday, dates }) => {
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
