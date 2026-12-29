import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { yearClashes, type YearClashKind } from '../common/year-clashes';
import type { GateFinding } from './publication-gates';
import { clashPeopleOf, KIND_LABEL, WEEKDAY } from './publication-gates.reader';

/*
 * PUB_PARKED_CLASHES: what is laid on the time of a lesson parked by hand.
 *
 * A lesson parked by hand keeps the rows it was published with (calendar/tray-rows.ts). The judge, the database's rule and the materialising read placed lessons only, so the board shows the time as free,
 * and what is laid there gets rows beside the parked lesson's: the class, the teacher or the room twice on the same day, and nothing else says so. The rows themselves are therefore asked, as the
 * publication leaves them (in its transaction, after its writes; a parked lesson that was moved before it was parked has had its rows moved by then): which planned rows of parked lessons, from now and in
 * the days of the publication, meet a row that is not cancelled, by the rule PUB_CLASHES pairs lessons by. Changing times are not counted: it is rows that overlap on the clock.
 */

/** What a row of the calendar is, as far as pairing and naming it goes. Rows alike are one: the weeks of a term mostly are. */
export interface MeetingRow {
  /** What the row is one day of: its lesson of the grundschema, or the activity's row for its class, or the row itself. */
  lesson: string;
  /** Whether that lesson is parked. */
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

/** A parked lesson's row and another that meets it in time, on the days they do. */
export interface MeetingPair {
  parkedKey: string;
  otherKey: string;
  parked: MeetingRow;
  other: MeetingRow;
  /** Where the other row stands in the parked row's room beside at least one more: the keys of all of them, the other's included. A shared room's seats are counted over the company. */
  roomKeys: string[];
  /** 1 for Monday. */
  weekday: number;
  /** YYYY-MM-DD, separated by spaces, the earliest first. */
  dates: string;
}

export interface ParkedClashRange {
  academicYearId: string;
  /** The publication's days. */
  from: string;
  to: string;
  timezone: string;
  now: Date;
}

/**
 * One statement: each planned row ahead of a parked lesson with every row of its day that meets it in time, grouped to one line for each pair of rows alike, with the days gathered. Unlike rows are few beside
 * the days they stand on (a year of 300 parked lessons and 30 classes is hundreds of thousands of meetings), so the days come back as one string a line and nothing else is repeated.
 */
export const readMeetingPairs = (tx: PrismaClient, range: ParkedClashRange): Promise<MeetingPair[]> =>
  tx.$queryRaw<MeetingPair[]>(Prisma.sql`
    WITH parked AS (
      SELECT c."schoolId", c.id, c."date", c."startsAt", c."endsAt"
      FROM "CalendarLessons" c
      JOIN "MasterLessons" m ON m.id = c."masterLessonId"
      WHERE m."academicYearId" = ${range.academicYearId}::uuid AND m."isParked" AND c.status <> 'CANCELLED'
        AND c."date" BETWEEN ${range.from}::date AND ${range.to}::date AND c."startsAt" > ${range.now}
    ),
    met AS MATERIALIZED (
      SELECT p.id AS "parkedId", o.id, o."date"
      FROM parked p
      JOIN "CalendarLessons" o ON o."schoolId" = p."schoolId" AND o."date" = p."date" AND o."startsAt" < p."endsAt" AND o."endsAt" > p."startsAt" AND o.status <> 'CANCELLED'
    ),
    facts AS MATERIALIZED (
      SELECT o.id, o."roomId", jsonb_build_object(
        'lesson', coalesce(o."masterLessonId"::text, 'activity:' || a."activityId"::text || ':' || o."studentGroupId"::text, o.id::text),
        'parked', coalesce(m."isParked", false),
        'startTime', to_char(o."startsAt" AT TIME ZONE ${range.timezone}, 'HH24:MI'), 'endTime', to_char(o."endsAt" AT TIME ZONE ${range.timezone}, 'HH24:MI'),
        'subjectId', o."subjectId"::text, 'subjectName', s.name, 'roomId', o."roomId"::text, 'studentGroupId', o."studentGroupId"::text, 'groupName', g.name,
        'extraGroupIds', ARRAY(SELECT x."studentGroupId"::text FROM "CalendarLessonGroups" x JOIN "StudentGroups" xg ON xg.id = x."studentGroupId" WHERE x."calendarLessonId" = o.id ORDER BY xg.name, xg.id),
        'extraGroupNames', ARRAY(SELECT xg.name FROM "CalendarLessonGroups" x JOIN "StudentGroups" xg ON xg.id = x."studentGroupId" WHERE x."calendarLessonId" = o.id ORDER BY xg.name, xg.id),
        'teacherIds', ARRAY(SELECT t."teacherId"::text FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = o.id ORDER BY t."teacherId"),
        'studentIds', ARRAY(SELECT n."studentId"::text FROM "CalendarLessonStudents" n WHERE n."calendarLessonId" = o.id AND n."moveId" IS NULL ORDER BY n."studentId")
      ) AS body
      FROM (SELECT DISTINCT id FROM met) d
      JOIN "CalendarLessons" o ON o.id = d.id
      LEFT JOIN "MasterLessons" m ON m.id = o."masterLessonId"
      LEFT JOIN "ScheduleActivityLessons" a ON a."calendarLessonId" = o.id
      JOIN "Subjects" s ON s.id = o."subjectId"
      JOIN "StudentGroups" g ON g.id = o."studentGroupId"
    ),
    keyed AS MATERIALIZED (SELECT id, "roomId", md5(body::text) AS key, body FROM facts),
    beside AS MATERIALIZED (
      SELECT x."parkedId", x."date", p.key AS "parkedKey", o.key AS "otherKey", coalesce(o."roomId" = p."roomId", false) AS "inRoom"
      FROM met x
      JOIN keyed p ON p.id = x."parkedId"
      JOIN keyed o ON o.id = x.id
      WHERE x.id <> x."parkedId"
    ),
    company AS (SELECT "parkedId", array_agg("otherKey" ORDER BY "otherKey") AS keys FROM beside WHERE "inRoom" GROUP BY "parkedId" HAVING count(*) > 1),
    grouped AS (
      SELECT b."parkedKey", b."otherKey", CASE WHEN b."inRoom" THEN coalesce(c.keys, '{}'::text[]) ELSE '{}'::text[] END AS "roomKeys",
        extract(isodow FROM b."date")::int AS weekday, string_agg(b."date"::text, ' ' ORDER BY b."date") AS dates
      FROM beside b
      LEFT JOIN company c ON c."parkedId" = b."parkedId"
      GROUP BY 1, 2, 3, 4
    ),
    bodies AS (SELECT DISTINCT ON (key) key, body FROM keyed ORDER BY key)
    SELECT g."parkedKey", g."otherKey", p.body AS parked, o.body AS other, g."roomKeys", g.weekday, g.dates
    FROM grouped g
    JOIN bodies p ON p.key = g."parkedKey"
    JOIN bodies o ON o.key = g."otherKey"
    ORDER BY split_part(g.dates, ' ', 1), g."parkedKey", g."otherKey"
  `);

const clockOf = (row: MeetingRow): string => `${row.startTime}–${row.endTime}`;
const textOf = (row: MeetingRow): string => `${row.subjectName} · ${[row.groupName, ...row.extraGroupNames].join(' + ')}`;

/**
 * PUB_PARKED_CLASHES. One line for each pair of lessons, way of clashing, weekday and time, with the number of days and the first of them; two parked lessons that meet are one pair.
 * A year with no parked lesson is not asked (publications.service.ts).
 */
export async function parkedClashFinding(tx: PrismaClient, user: AuthenticatedUser, range: ParkedClashRange): Promise<GateFinding> {
  const pairs = await readMeetingPairs(tx, range);
  if (pairs.length === 0) return { code: 'PUB_PARKED_CLASHES', count: 0 };
  const rows = new Map(pairs.flatMap((pair) => [[pair.parkedKey, pair.parked], [pair.otherKey, pair.other]] as const));
  const people = await clashPeopleOf(tx, user, range.academicYearId, [...rows.values()]);
  // One call for all of them, so that who shares pupils is worked out once: yearClashes compares lessons of one day only, and each pair gets a number of its own as its day, with the company of its room.
  const lessons = pairs.flatMap((pair, at) => {
    const company = [...pair.roomKeys];
    const self = company.indexOf(pair.otherKey);
    if (self >= 0) company.splice(self, 1);
    return [pair.parked, pair.other, ...company.map((key) => rows.get(key)!)].map((row, seat) => ({
      id: `${at}:${seat}`,
      subjectId: row.subjectId,
      dayOfWeek: at + 1,
      startTime: row.startTime,
      endTime: row.endTime,
      teacherId: null,
      roomId: row.roomId,
      studentGroupId: row.studentGroupId,
      extraGroupIds: row.extraGroupIds,
      studentIds: row.studentIds,
    }));
  });
  const clashes = yearClashes({ lessons, constraints: [], pupilBuffers: [], ...people });
  const found = new Map<string, { kind: YearClashKind; parked: MeetingRow; other: MeetingRow; weekday: number; dates: Set<string> }>();
  pairs.forEach((pair, at) => {
    const [first, second] = [`${at}:0`, `${at}:1`];
    const kinds = new Set(
      [...(clashes.get(first) ?? []).filter((hit) => hit.otherLessonId === second), ...(clashes.get(second) ?? []).filter((hit) => hit.otherLessonId === first)].map((hit) => hit.kind),
    );
    // A row may hold more than the two teachers a lesson of the grundschema has (an activity, or a substitute beside two): they are compared here, all of them.
    if (pair.parked.teacherIds.some((id) => pair.other.teacherIds.includes(id))) kinds.add('TEACHER');
    for (const kind of kinds) {
      const sides = [`${pair.parked.lesson} ${clockOf(pair.parked)}`, `${pair.other.lesson} ${clockOf(pair.other)}`];
      if (pair.other.parked) sides.sort();
      const key = JSON.stringify([kind, sides, pair.weekday]);
      const line = found.get(key) ?? { kind, parked: pair.parked, other: pair.other, weekday: pair.weekday, dates: new Set<string>() };
      for (const date of pair.dates.split(' ')) line.dates.add(date);
      found.set(key, line);
    }
  });
  const entries = [...found.values()].map(({ kind, parked, other, weekday, dates }) => {
    const sameTime = clockOf(parked) === clockOf(other);
    const side = (row: MeetingRow) => `${row.parked ? 'den parkerade ' : ''}${textOf(row)}${sameTime ? '' : ` ${clockOf(row)}`}`;
    const days = `${dates.size} ${dates.size === 1 ? 'dag' : 'dagar'} fr.o.m. ${[...dates].sort()[0]}`;
    return {
      label: `${KIND_LABEL[kind]}: ${side(other)} och ${side(parked)}, ${WEEKDAY[weekday]}${sameTime ? ` ${clockOf(parked)}` : ''}, ${days}`,
      masterLessonId: parked.lesson,
      groupId: parked.studentGroupId,
    };
  });
  entries.sort((a, b) => a.label.localeCompare(b.label, 'sv'));
  return { code: 'PUB_PARKED_CLASHES', count: entries.length, entries };
}
