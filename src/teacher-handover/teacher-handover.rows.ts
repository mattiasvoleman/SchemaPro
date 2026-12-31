import { classifyRow, type RowClass } from './handover-plan';

/*
 * THE DATED ROWS OF A HANDOVER: which of them change hands, and what is written on each. One rule, read by Pröva (which counts) and by the job (which writes), so that
 * what Pröva says goes is what is written. Pure: the callers read the rows and the successor's own calendar.
 *
 * A ROW FOLLOWS ITS OWN DATE. The rows asked about are those dated on the handover's date or later; an earlier one is nobody's business, wherever its lesson of the
 * grundschema was cut. A row moved to another day or week follows the day it now stands on.
 */

export type RowRole = 'LEAD' | 'ASSISTANT' | 'SUBSTITUTE';

export interface DatedRow {
  id: string;
  date: Date;
  /** The day it was moved from, where it was moved for its date: which publication governs it (partDayOf). */
  movedFromDate?: Date | null;
  startsAt: Date;
  endsAt: Date;
  status: string;
  masterLessonId: string | null;
  subjectId: string;
  studentGroupId: string;
  teachers: ReadonlyArray<{ teacherId: string; role: RowRole }>;
  _count: { attendanceRecords: number };
}

/** A lesson of the successor's: one of their own rows, or one already handed over to them. */
export type Booked = Pick<DatedRow, 'id' | 'date' | 'startsAt' | 'endsAt' | 'subjectId' | 'studentGroupId'>;

export interface RowChoice {
  fromId: string;
  toId: string;
  now: Date;
  /** The lessons of the grundschema that change hands (their halves included): their rows go with them. */
  movingIds: ReadonlySet<string>;
  /** Every lesson of the grundschema the leaving teacher is on: the rows of one that does not move keep what they have. */
  leavingIds: ReadonlySet<string>;
  /** Lessons left because the successor cannot take them: their rows are counted apart. */
  clashingIds: ReadonlySet<string>;
  /** The whole tjänst goes: a row the leaving teacher was added to by hand goes along. */
  everything: boolean;
  /** The rows the next publication moves the leaving teacher off (publicationMoves): it has them, and they keep what they have. */
  awaitingIds: ReadonlySet<string>;
}

export interface Classified<R extends DatedRow = DatedRow> {
  row: R;
  kind: RowClass;
}

export function classifyDatedRows<R extends DatedRow>(
  rows: readonly R[],
  choice: RowChoice,
): { classified: Classified<R>[]; clashing: R[]; passedWithAttendance: number } {
  const classified: Classified<R>[] = [];
  const clashing: R[] = [];
  let passedWithAttendance = 0;
  for (const row of rows) {
    if (row.masterLessonId !== null && choice.clashingIds.has(row.masterLessonId)) {
      clashing.push(row);
      continue;
    }
    // A lesson of the teacher's that is not taken over keeps its rows, and so does a row the publication has.
    const keeps =
      choice.awaitingIds.has(row.id) || (row.masterLessonId !== null && choice.leavingIds.has(row.masterLessonId) && !choice.movingIds.has(row.masterLessonId));
    const hasAttendance = row._count.attendanceRecords > 0;
    const kind = keeps
      ? null
      : classifyRow(
          { startsAt: row.startsAt, masterLessonId: row.masterLessonId, hasAttendance, cancelled: row.status === 'CANCELLED', teachers: row.teachers },
          { fromId: choice.fromId, toId: choice.toId, now: choice.now, lessonsMoved: choice.movingIds, everything: choice.everything },
        );
    classified.push({ row, kind: kind ?? 'UNTOUCHED' });
    if (kind === 'PASSED' && hasAttendance) passedWithAttendance += 1;
  }
  return { classified, clashing, passedWithAttendance };
}

/**
 * UTKAST. Whether the next publication moves the leaving teacher off a row whose lesson the draft no longer gives them (it has another teacher there, or is gone): it
 * does where the lesson as PUBLISHED for the row's own date gives them the very place they hold on it, and no vikarie stands on the row. Such a row is the
 * publication's, not one added by hand. Written with the successor it would keep them for ever, since a publication moves only the teacher the lesson was published
 * with (teacherFollow). A row a vikarie stands on no publication changes, and one where they hold another place than the lesson's was put so by hand.
 */
export const publicationMoves = (
  teachers: DatedRow['teachers'],
  published: { teacherId?: string | null; coTeacherId?: string | null } | null,
  fromId: string,
): boolean =>
  published !== null &&
  !teachers.some((teacher) => teacher.role === 'SUBSTITUTE') &&
  teachers.some((teacher) => teacher.teacherId === fromId && (teacher.role === 'LEAD' ? published.teacherId : published.coTeacherId) === fromId);

/** A row that would put the successor on a lesson they are not on. */
export const joinsSuccessor = ({ row, kind }: Classified, toId: string): boolean =>
  (kind === 'TAKEN_OVER' || kind === 'MANUAL') && !row.teachers.some((teacher) => teacher.teacherId === toId);

/** A row the successor is to hold. */
export const holdsForSuccessor = ({ kind }: Classified): boolean => kind === 'TAKEN_OVER' || kind === 'MANUAL' || kind === 'BECOMES_ORDINARY';

const dayOf = (value: Date): string => value.toISOString().slice(0, 10);

/**
 * Nobody is put on two dated lessons at once: a row that would, stays with the leaving teacher. The rows are taken in the order given, and each that goes joins what the
 * successor has.
 */
export function settleRows<R extends DatedRow>(
  classified: readonly Classified<R>[],
  theirs: readonly Booked[],
  toId: string,
): { going: Classified<R>[]; busy: { row: R; other: Booked }[] } {
  const booked = new Map<string, Booked[]>();
  const book = (row: Booked): void => {
    const list = booked.get(dayOf(row.date));
    if (list) list.push(row);
    else booked.set(dayOf(row.date), [row]);
  };
  for (const row of theirs) book(row);
  const going: Classified<R>[] = [];
  const busy: { row: R; other: Booked }[] = [];
  for (const entry of classified) {
    if (joinsSuccessor(entry, toId)) {
      const { row } = entry;
      const other = booked.get(dayOf(row.date))?.find((held) => held.id !== row.id && held.startsAt < row.endsAt && row.startsAt < held.endsAt);
      if (other) {
        busy.push({ row, other });
        continue;
      }
      book(row);
    }
    going.push(entry);
  }
  return { going, busy };
}

/**
 * The kinds of row the job writes; the rest keep what they have. A row somebody else stands in on is written only where the leaving teacher is on it too, in an ordinary
 * place: then the vikarie is for somebody else (a cancelled row among them).
 */
export const writesRow = ({ row, kind }: Classified, fromId: string, toId: string): boolean =>
  (kind === 'TAKEN_OVER' || kind === 'BECOMES_ORDINARY' || kind === 'MANUAL' || kind === 'CANCELLED') &&
  (row.teachers.some((teacher) => teacher.teacherId === fromId && teacher.role !== 'SUBSTITUTE') ||
    !row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE' && teacher.teacherId !== toId));

/** The two people's places on a row: what the job remembers (no ids, the people are the run's) to put a row back. */
export interface RowRoles {
  from: RowRole | null;
  to: RowRole | null;
}

export function rowRolesOf(teachers: ReadonlyArray<{ teacherId: string; role: RowRole }>, fromId: string, toId: string): RowRoles {
  return {
    from: teachers.find((teacher) => teacher.teacherId === fromId)?.role ?? null,
    to: teachers.find((teacher) => teacher.teacherId === toId)?.role ?? null,
  };
}

/**
 * Where the two stand once the successor has taken the leaving teacher's place. The leaving teacher leaves the row; the successor takes the stronger of the two places,
 * and a vikarie of theirs becomes their ordinary place. A successor who stands in for somebody else on the row (the row has another lead, or the lesson's lead after the
 * handover is not the successor and the leaving teacher was not the lead) stays the vikarie they are: the absent lead still needs one.
 */
export function rowRolesAfter(before: RowRoles, row: { otherLead: boolean; successorLeads: boolean }): RowRoles {
  if (before.to === 'SUBSTITUTE' && (row.otherLead || (!row.successorLeads && before.from !== 'LEAD'))) return { from: null, to: 'SUBSTITUTE' };
  if (before.from === 'LEAD' || before.to === 'LEAD') return { from: null, to: 'LEAD' };
  if (before.from === 'ASSISTANT') return { from: null, to: 'ASSISTANT' };
  if (before.to === 'SUBSTITUTE') return { from: null, to: 'LEAD' };
  return { from: null, to: before.to };
}

export const sameRoles = (a: RowRoles, b: RowRoles): boolean => a.from === b.from && a.to === b.to;

export const hasOtherLead = (teachers: ReadonlyArray<{ teacherId: string; role: RowRole }>, fromId: string, toId: string): boolean =>
  teachers.some((teacher) => teacher.role === 'LEAD' && teacher.teacherId !== fromId && teacher.teacherId !== toId);
