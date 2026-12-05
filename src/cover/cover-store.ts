import type { AssignStore } from '../calendar/assign-store';

/** An absence as the board judges a pair by it: the period, never the reason. */
export interface PairAbsence {
  id: string;
  userId: string;
  startsAt: Date;
  endsAt: Date;
  status: 'ACTIVE' | 'WITHDRAWN';
}

/** An open question on a pair, with everybody still to answer it but the one put in. */
export interface OpenQuestion {
  request: {
    id: string;
    lessons: Array<{ calendarLessonId: string }>;
    recipients: Array<{ userId: string }>;
  };
}

/** What the board reads of one (absence, lesson) pair before it decides it (assign-store.ts says why this is an interface). */
export interface PairReads {
  absence(absenceId: string): Promise<PairAbsence | null>;
  lesson: AssignStore['lesson'];
  decisionsOn: AssignStore['decisionsOn'];
  /** Of these people, those with an ACTIVE absence overlapping the lesson. */
  absentAmong(userIds: readonly string[], lesson: { startsAt: Date; endsAt: Date }): Promise<Set<string>>;
  openQuestions(absenceId: string, lessonId: string, substituteId: string): Promise<OpenQuestion[]>;
}

/** The board's decision of a vikarie, read and written: the assignment's store and the pair's reads. */
export type CoverStore = AssignStore & PairReads;
