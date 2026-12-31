import type { PrismaClient } from '@prisma/client';
import { readElsewhere, schoolNames, type ElsewhereSpan } from '../common/other-school-day';
import type { PairRow } from './cover-board';
import { schoolTimezone } from './cover-context';
import type { PassBoardItem } from './supervision-board';

/**
 * WHO IS AT ANOTHER SCHOOL OF THE HUVUDMAN THEN: said of a vikarie on the cover board, and of whom an undo put back.
 *
 * NOTHING IS REFUSED HERE. A shared teacher can be booked at both schools for one time (a colleague's yes, two writes at once, a booking made after the vikarie was chosen, an undo that puts the teacher back), and somebody
 * has to see it: a class may stand without a teacher. The other school's name is all that is said of that time, never why it is taken (common/other-school-day.ts).
 *
 * NEVER IN THE WAY. The question is asked in a transaction of its own, after the board is read and after the undo is committed (cover.service.ts): an answer that does not come leaves the board open and the undo done.
 */

/** A teacher who is to be somewhere in this school. */
export interface Standing {
  teacherId: string;
  date: string;
  startsAt: Date;
  endsAt: Date;
  /** The lesson, where an undo put them back on one: a later step of the same write may take them off it again. */
  lessonId?: string;
}

/** A vikarie still to come, and the board's row: a lesson's id, or `passKey`. */
export interface VikarieStanding extends Standing {
  on: string;
}

export interface AlsoElsewhere {
  teacherId: string;
  schools: string;
}

export interface RestoredElsewhere {
  /** Whom the undo put back who is at another school then: the schools' names, at how many of the restored times, and when the first of those starts (`timezone` is the school's, to say it in). */
  restoredElsewhere?: { schools: string; times: number; first: string; timezone: string };
  /** The other school was not asked about every restored day. */
  elsewhereUnchecked?: true;
}

/** The question's own time limit; the database's statement_timeout follows it. */
export const OTHER_SCHOOL_MS = 5_000;

/**
 * The most dates one undo asks about: an absence over a term gives back a hundred. Measured in one statement, against a sibling of 60 classes and with 25 teachers shared: 60 dates 1.7 s, 100 dates 2.6 s. In a database
 * that also held 750 000 lessons of other schools, 60 dates took 3.7 s and 100 took 6.9 s, past the statement's limit of 5 s: the limit on dates keeps the question under it. Times that have ended are dropped first, so
 * the earliest dates left are the nearest ones, and those are the ones asked about.
 */
export const RESTORED_DATES_MAX = 60;

export const passKey = (shiftId: string, date: string): string => `${shiftId}:${date}`;

/** The vikaries of lessons and passes that go ahead and have not ended, each once a row. */
export function vikarieStandings(rows: readonly PairRow[], passes: readonly PassBoardItem[], now: Date): VikarieStanding[] {
  const found = new Map<string, VikarieStanding>();
  for (const row of rows) {
    if (row.lessonStatus === 'CANCELLED' || row.endsAt.getTime() <= now.getTime()) continue;
    for (const teacherId of row.coveringSubstituteIds ?? []) {
      found.set(`${row.lessonId} ${teacherId}`, { on: row.lessonId, teacherId, date: row.date, startsAt: row.startsAt, endsAt: row.endsAt });
    }
  }
  for (const pass of passes) {
    if (pass.status !== 'COVERED' || pass.passed || !pass.runs || !pass.substituteId) continue;
    const on = passKey(pass.shiftId, pass.date);
    found.set(`${on} ${pass.substituteId}`, { on, teacherId: pass.substituteId, date: pass.date, startsAt: new Date(pass.startsAt), endsAt: new Date(pass.endsAt) });
  }
  return [...found.values()];
}

type Elsewhere = Awaited<ReturnType<typeof readElsewhere>>;

/** The times at another school that the standing meets; the walk between the schools is part of each. */
const met = (standing: Standing, elsewhere: Elsewhere): ElsewhereSpan[] =>
  (elsewhere.get(standing.date)?.get(standing.teacherId) ?? []).filter((span) => span.start < standing.endsAt.getTime() && span.end > standing.startsAt.getTime());

/** By the board's row, its vikaries who are at another school then. One statement however many dates. */
export async function askElsewhere(tx: PrismaClient, standings: readonly VikarieStanding[], timezone: string): Promise<Map<string, AlsoElsewhere[]>> {
  const elsewhere = await readElsewhere(tx, [...new Set(standings.map((standing) => standing.date))].sort(), timezone);
  const found = new Map<string, AlsoElsewhere[]>();
  for (const standing of standings) {
    const spans = met(standing, elsewhere);
    if (spans.length === 0) continue;
    found.set(standing.on, [...(found.get(standing.on) ?? []), { teacherId: standing.teacherId, schools: schoolNames(spans) }]);
  }
  return found;
}

/**
 * Of those an undo put back, the ones at another school then. Only times that have not ended at `now` count, and only a teacher the school has marked as shared is asked about: the question costs a day of the other school for
 * every date, and a long absence has many.
 */
export async function askRestored(tx: PrismaClient, schoolId: string, restored: readonly Standing[], now: Date): Promise<RestoredElsewhere> {
  const ahead = restored.filter((standing) => standing.endsAt.getTime() > now.getTime());
  if (ahead.length === 0) return {};
  const marks =
    (await tx.sharedTeacherMark.findMany({
      where: { schoolId, teacherId: { in: [...new Set(ahead.map((standing) => standing.teacherId))] } },
      select: { teacherId: true },
    })) ?? [];
  const shared = new Set(marks.map((mark) => mark.teacherId));
  const asked = ahead.filter((standing) => shared.has(standing.teacherId));
  if (asked.length === 0) return {};
  const dates = [...new Set(asked.map((standing) => standing.date))].sort();
  const nearest = dates.slice(0, RESTORED_DATES_MAX);
  const timezone = await schoolTimezone(tx, schoolId);
  const elsewhere = await readElsewhere(tx, nearest, timezone);
  const hits = asked.map((standing) => ({ standing, spans: met(standing, elsewhere) })).filter((hit) => hit.spans.length > 0);
  const starts = [...new Set(hits.map((hit) => hit.standing.startsAt.getTime()))];
  return {
    ...(hits.length > 0
      ? { restoredElsewhere: { schools: schoolNames(hits.flatMap((hit) => hit.spans)), times: starts.length, first: new Date(Math.min(...starts)).toISOString(), timezone } }
      : {}),
    ...(dates.length > nearest.length ? { elsewhereUnchecked: true as const } : {}),
  };
}
