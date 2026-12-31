import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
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
 * The question of which rows meet a chosen set of rows is asked of the passes moved for their day too (moved-clashes.ts): the statement and the pairing are the same, the chosen rows are not.
 */

/** What a row of the calendar is, as far as pairing and naming it goes. Rows alike are one: the weeks of a term mostly are. */
export interface MeetingRow {
  /** What the row is one day of: its lesson of the grundschema, or the activity's row for its class, or the row itself. */
  lesson: string;
  /** Whether that lesson is parked. */
  parked: boolean;
  /** Whether the row was moved for its date (CalendarLessons.movedFrom*). */
  moved: boolean;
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

/** A line of the statement's answer: two rows alike that meet, one of the rows asked about (`own`) and another, on the days they do; or, where `key` is set, what the rows of that key are. */
export interface MeetingLine {
  key: string | null;
  body: MeetingRow | null;
  ownKey: string | null;
  otherKey: string | null;
  /** Where the other row stands in the own row's room beside at least one more: the keys of all of them, the other's included. A shared room's seats are counted over the company. */
  roomKeys: string[] | null;
  /** 1 for Monday. */
  weekday: number | null;
  /** YYYY-MM-DD, separated by spaces, the earliest first. */
  dates: string | null;
}

export interface ParkedClashRange {
  schoolId: string;
  academicYearId: string;
  /** The publication's days. */
  from: string;
  to: string;
  now: Date;
}

/**
 * The planned rows of the lessons parked by hand, from now and in the days of the publication: the rows PUB_PARKED_CLASHES asks about.
 * They are fetched post by post behind OFFSET 0: with the dates and the clock beside the school's condition the planner intersected the post's index with the school's time index once for
 * every parked lesson, and read all the school's coming lessons that many times over.
 * With `among`, only the parked rows that a row of these lessons meets are asked about. The moved lessons' rows are fetched by their posts alone (OFFSET 0): correlated to the parked row they were
 * looked for once per parked row, through every school's lessons of that day.
 */
const parkedLessonRows = (range: ParkedClashRange, among?: readonly string[]): Prisma.Sql => Prisma.sql`
      SELECT c."schoolId", c.id, c."date", c."startsAt", c."endsAt", sc.timezone
      FROM "MasterLessons" m
      CROSS JOIN LATERAL (
        SELECT l."schoolId", l.id, l."date", l."startsAt", l."endsAt", l.status FROM "CalendarLessons" l WHERE l."schoolId" = ${range.schoolId}::uuid AND l."masterLessonId" = m.id OFFSET 0
      ) c
      JOIN "Schools" sc ON sc.id = c."schoolId"
      WHERE m."academicYearId" = ${range.academicYearId}::uuid AND m."isParked" AND c.status <> 'CANCELLED'
        AND c."date" BETWEEN ${range.from}::date AND ${range.to}::date AND c."startsAt" > ${range.now}
        ${among ? Prisma.sql`AND EXISTS (SELECT 1 FROM (SELECT l."date", l."startsAt", l."endsAt" FROM "CalendarLessons" l WHERE l."masterLessonId" = ANY(${[...among]}::uuid[]) AND l.status <> 'CANCELLED' OFFSET 0) mv
          WHERE mv."date" = c."date" AND mv."startsAt" < c."endsAt" AND mv."endsAt" > c."startsAt")` : Prisma.empty}
  `;

/**
 * One statement: each of the chosen rows (`own`: a school, an id, a day, its clock and the school's timezone) with every row of its day that meets it in time, grouped to one line for each pair of rows alike,
 * with the days gathered. Unlike rows are few beside the days they stand on (a year of 300 parked lessons and 30 classes is hundreds of thousands of meetings), so what a row is comes back once and each
 * pair's days as one string.
 * No step joins one of the statement's own parts to another: the planner takes them for small and loops over one for every line of the other (nine minutes for 50 parked lessons, measured). What belongs to a
 * row is looked up by its key, and what belongs to the chosen row is carried along its partition.
 * With `among`, only the pairs with the rows of these lessons are answered. Every other row at those times is still read: a shared room's seats are counted over all of them.
 * With `withoutSubstitutes`, a row's substitutes are not among its teachers, so that a teacher meets only where they are a substitute on neither of the two rows.
 */
export const readRowMeetings = (tx: PrismaClient, own: Prisma.Sql, { among, withoutSubstitutes }: { among?: readonly string[]; withoutSubstitutes?: boolean } = {}): Promise<MeetingLine[]> =>
  tx.$queryRaw<MeetingLine[]>(Prisma.sql`
    WITH own AS (
${own}
    ),
    met AS (
      SELECT o.id, o."date", o."masterLessonId", o."subjectId", o."studentGroupId", o."roomId", o."startsAt", o."endsAt", o."movedFromDate" IS NOT NULL AS moved, array_agg(p.id) AS "ownIds", min(p.timezone) AS timezone
      FROM own p
      JOIN "CalendarLessons" o ON o."schoolId" = p."schoolId" AND o."date" = p."date" AND o."startsAt" < p."endsAt" AND o."endsAt" > p."startsAt" AND o.status <> 'CANCELLED'
      GROUP BY o.id
    ),
    facts AS (
      SELECT o.id, o."date", o."roomId", o."ownIds", ${among ? Prisma.sql`coalesce(o."masterLessonId" = ANY(${[...among]}::uuid[]), false)` : Prisma.sql`true`} AS asked, jsonb_build_object(
        'lesson', coalesce(o."masterLessonId"::text, 'activity:' || (SELECT a."activityId"::text FROM "ScheduleActivityLessons" a WHERE a."calendarLessonId" = o.id) || ':' || o."studentGroupId"::text, o.id::text),
        'parked', coalesce((SELECT m."isParked" FROM "MasterLessons" m WHERE m.id = o."masterLessonId"), false), 'moved', o.moved,
        'startTime', to_char(o."startsAt" AT TIME ZONE o.timezone, 'HH24:MI'), 'endTime', to_char(o."endsAt" AT TIME ZONE o.timezone, 'HH24:MI'),
        'subjectId', o."subjectId"::text, 'subjectName', (SELECT s.name FROM "Subjects" s WHERE s.id = o."subjectId"), 'roomId', o."roomId"::text,
        'studentGroupId', o."studentGroupId"::text, 'groupName', (SELECT g.name FROM "StudentGroups" g WHERE g.id = o."studentGroupId"),
        'extraGroupIds', ARRAY(SELECT x."studentGroupId"::text FROM "CalendarLessonGroups" x JOIN "StudentGroups" xg ON xg.id = x."studentGroupId" WHERE x."calendarLessonId" = o.id ORDER BY xg.name, xg.id),
        'extraGroupNames', ARRAY(SELECT xg.name FROM "CalendarLessonGroups" x JOIN "StudentGroups" xg ON xg.id = x."studentGroupId" WHERE x."calendarLessonId" = o.id ORDER BY xg.name, xg.id),
        'teacherIds', ARRAY(SELECT t."teacherId"::text FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = o.id ${withoutSubstitutes ? Prisma.sql`AND t."role" <> 'SUBSTITUTE'` : Prisma.empty} ORDER BY t."teacherId"),
        'studentIds', ARRAY(SELECT n."studentId"::text FROM "CalendarLessonStudents" n WHERE n."calendarLessonId" = o.id AND n."moveId" IS NULL ORDER BY n."studentId")
      ) AS body
      FROM met o
    ),
    keyed AS MATERIALIZED (SELECT id, "date", "roomId", "ownIds", asked, md5(body::text) AS key, body FROM facts),
    beside AS (SELECT unnest("ownIds") AS "ownId", id, "date", "roomId", asked, key FROM keyed),
    carried AS (
      SELECT "ownId", id, "date", "roomId", asked, key,
        max(key) FILTER (WHERE id = "ownId") OVER day AS "ownKey",
        max("roomId"::text) FILTER (WHERE id = "ownId") OVER day AS "ownRoom"
      FROM beside
      WINDOW day AS (PARTITION BY "ownId")
    ),
    seated AS (
      SELECT "ownId", id, "date", asked, key, "ownKey", "roomId"::text = "ownRoom" AS "inRoom",
        array_agg(key) FILTER (WHERE id <> "ownId" AND "roomId"::text = "ownRoom") OVER (PARTITION BY "ownId" ORDER BY key ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS company
      FROM carried
    ),
    grouped AS (
      SELECT "ownKey", key AS "otherKey", CASE WHEN "inRoom" AND cardinality(company) > 1 THEN company ELSE '{}'::text[] END AS "roomKeys",
        extract(isodow FROM "date")::int AS weekday, string_agg("date"::text, ' ' ORDER BY "date") AS dates
      FROM seated
      WHERE id <> "ownId" AND asked
      GROUP BY 1, 2, 3, 4
    )
    SELECT NULL::text AS key, NULL::jsonb AS body, "ownKey", "otherKey", "roomKeys", weekday, dates FROM grouped
    UNION ALL
    SELECT key, body, NULL, NULL, NULL, NULL, NULL FROM (SELECT DISTINCT ON (key) key, body FROM keyed ORDER BY key) unlike
    ORDER BY dates, "ownKey", "otherKey"
  `);

/** The statement above asked about the rows of the lessons parked by hand. */
export const readMeetings = (tx: PrismaClient, range: ParkedClashRange, among?: readonly string[]): Promise<MeetingLine[]> => readRowMeetings(tx, parkedLessonRows(range, among), { among });

export const clockOf = (row: MeetingRow): string => `${row.startTime}–${row.endTime}`;
export const textOf = (row: MeetingRow): string => `${row.subjectName} · ${[row.groupName, ...row.extraGroupNames].join(' + ')}`;

/** A way one of the rows asked about and another meet, over the weeks: the two rows as first seen, and the days. */
export interface RowPair {
  kind: YearClashKind;
  own: MeetingRow;
  other: MeetingRow;
  weekday: number;
  dates: Set<string>;
}

/**
 * The pairs in an answer of the statement: one for each pair of lessons, way of clashing, weekday and time. Two of the rows asked about that meet (`isOwn` says which they are) are one pair.
 * The reads of who shares pupils are made only when something meets one of them.
 */
export async function rowPairs(tx: PrismaClient, user: AuthenticatedUser, academicYearId: string, answer: readonly MeetingLine[], isOwn: (row: MeetingRow) => boolean): Promise<RowPair[]> {
  const rows = new Map(answer.flatMap((line) => (line.key === null ? [] : [[line.key, line.body!] as const])));
  const pairs = answer.flatMap((line) =>
    line.key !== null ? [] : [{ ownKey: line.ownKey!, otherKey: line.otherKey!, own: rows.get(line.ownKey!)!, other: rows.get(line.otherKey!)!, roomKeys: line.roomKeys!, weekday: line.weekday!, dates: line.dates! }],
  );
  if (pairs.length === 0) return [];
  const meeting = new Map(pairs.flatMap((pair) => [[pair.ownKey, pair.own], [pair.otherKey, pair.other]] as const));
  const people = await clashPeopleOf(tx, user, academicYearId, [...meeting.values()]);
  // One call for all of them, so that who shares pupils is worked out once: yearClashes compares lessons of one day only, and each pair gets a number of its own as its day, with the company of its room.
  const lessons = pairs.flatMap((pair, at) => {
    const company = [...pair.roomKeys];
    const self = company.indexOf(pair.otherKey);
    if (self >= 0) company.splice(self, 1);
    return [pair.own, pair.other, ...company.map((key) => rows.get(key)!)].map((row, seat) => ({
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
  const found = new Map<string, RowPair>();
  pairs.forEach((pair, at) => {
    const [first, second] = [`${at}:0`, `${at}:1`];
    const kinds = new Set(
      [...(clashes.get(first) ?? []).filter((hit) => hit.otherLessonId === second), ...(clashes.get(second) ?? []).filter((hit) => hit.otherLessonId === first)].map((hit) => hit.kind),
    );
    // A row may hold more than the two teachers a lesson of the grundschema has (an activity, or a substitute beside two): they are compared here, all of them.
    if (pair.own.teacherIds.some((id) => pair.other.teacherIds.includes(id))) kinds.add('TEACHER');
    for (const kind of kinds) {
      const sides = [`${pair.own.lesson} ${clockOf(pair.own)}`, `${pair.other.lesson} ${clockOf(pair.other)}`];
      if (isOwn(pair.other)) sides.sort();
      const key = JSON.stringify([kind, sides, pair.weekday]);
      const line = found.get(key) ?? { kind, own: pair.own, other: pair.other, weekday: pair.weekday, dates: new Set<string>() };
      for (const date of pair.dates.split(' ')) line.dates.add(date);
      found.set(key, line);
    }
  });
  return [...found.values()];
}

/**
 * PUB_PARKED_CLASHES: one line for each pair, with the number of days and the first of them.
 * A year with no parked lesson is not asked (publications.service.ts).
 */
export async function parkedClashFinding(tx: PrismaClient, user: AuthenticatedUser, range: ParkedClashRange): Promise<GateFinding> {
  const answer = await readMeetings(tx, range);
  // Nothing met a parked row: there is no list to answer with, and nobody to read.
  if (answer.every((line) => line.key !== null)) return { code: 'PUB_PARKED_CLASHES', count: 0 };
  const pairs = await rowPairs(tx, user, range.academicYearId, answer, (row) => row.parked);
  const entries = pairs.map(({ kind, own: parked, other, weekday, dates }) => {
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

/** What a hand move in Direkt is told when the rows it moved now stand on a parked lesson's: the engine catalogue's PARKED_ROWS_MET. */
export interface ParkedRowsWarning {
  code: 'PARKED_ROWS_MET';
  /** `explain` is "yes" on the first warning about a parked lesson and "no" on the others: why it is double, and what to do, is said once, and is not lost where a toast says the first three. */
  params: { kind: YearClashKind; lesson: string; count: number; date: string; explain: 'yes' | 'no' };
}

/** A warning of parkedRowsMet, and a moved lesson found on the parked one's time (a change of many lessons says it there). */
export interface ParkedRowsMet {
  movedLessonId: string;
  warning: ParkedRowsWarning;
}

/**
 * The same question of the lessons a hand has just moved, in Direkt, where no publication follows to ask it: one warning for each parked lesson and
 * way of clashing, over all its days. Never a refusal. A caller asks only where the move changed a published row.
 * `rowOf` says in which row of the answer a moved lesson's warning belongs (Flera på en gång): lessons of different rows each get their own, with
 * their own days.
 */
export async function parkedRowsMet(tx: PrismaClient, user: AuthenticatedUser, of: { academicYearId: string; movedLessonIds: readonly string[]; rowOf?: (movedLessonId: string) => number }): Promise<ParkedRowsMet[]> {
  const range = { schoolId: requireSchoolId(user), academicYearId: of.academicYearId, from: '1900-01-01', to: '9999-12-31', now: new Date() };
  const pairs = await rowPairs(tx, user, of.academicYearId, await readMeetings(tx, range, of.movedLessonIds), (row) => row.parked);
  const byParked = new Map<string, { row: number; kind: YearClashKind; parked: MeetingRow; moved: MeetingRow; dates: Set<string> }>();
  for (const { kind, own: parked, other, dates } of pairs) {
    const row = of.rowOf?.(other.lesson) ?? 0;
    const key = `${row} ${kind} ${parked.lesson}`;
    const line = byParked.get(key) ?? { row, kind, parked, moved: other, dates: new Set<string>() };
    for (const date of dates) line.dates.add(date);
    byParked.set(key, line);
  }
  // The warnings about one parked lesson stand together, in the order of the rows: the first of them explains.
  const met = [...byParked.values()].sort(
    (a, b) => textOf(a.parked).localeCompare(textOf(b.parked), 'sv') || a.parked.lesson.localeCompare(b.parked.lesson) || a.row - b.row || a.kind.localeCompare(b.kind),
  );
  return met.map(({ kind, parked, moved, dates }, at) => ({
    movedLessonId: moved.lesson,
    warning: {
      code: 'PARKED_ROWS_MET' as const,
      params: { kind, lesson: textOf(parked), count: dates.size, date: [...dates].sort()[0]!, explain: met[at - 1]?.parked.lesson === parked.lesson ? ('no' as const) : ('yes' as const) },
    },
  }));
}

/** The warnings alone, for the answer of one move. */
export const parkedRowsWarnings = async (tx: PrismaClient, user: AuthenticatedUser, of: { academicYearId: string; movedLessonIds: readonly string[] }): Promise<ParkedRowsWarning[]> =>
  (await parkedRowsMet(tx, user, of)).map((met) => met.warning);
