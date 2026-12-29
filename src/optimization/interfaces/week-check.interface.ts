import type { AiEngineConflictAnalysis } from './ai-engine-payload.interface';
import type { ConflictView } from '../stored-conflicts';

/*
 * KONTROLLERA VECKAN: the engine's quick checks on a week, before any timetable
 * is searched for (optimization-engine/app/schemas/week_check.py). Mirrored by
 * hand there and in ai-engine-contract.spec.ts; the engine's models forbid
 * extra fields, so a name changed on one side only is a missing key here.
 */

/**
 * `IMPOSSIBLE`: a count or the year's week load PROVES no timetable exists
 * (the analysis is the one Generera would be answered INFEASIBLE with).
 * `TIGHT`: nothing is proved impossible, but a year needs at least 85 % of the
 * time its frames offer. `OK`: neither, which is NOT "a timetable exists".
 */
export type WeekCheckVerdict = 'OK' | 'TIGHT' | 'IMPOSSIBLE';
export const WEEK_CHECK_VERDICTS: readonly WeekCheckVerdict[] = ['OK', 'TIGHT', 'IMPOSSIBLE'];

/**
 * What the check did not run: the lunch stage always, the question whether the
 * förläggningar are why on an impossible week that carries some, a week load
 * whose seconds ran out; and, from the gateway, the engine itself when every
 * post is hand-placed.
 */
export type WeekCheckSkipped = 'LUNCH_STAGE' | 'PLACEMENTS_PROBE' | 'WEEK_LOAD_DEADLINE' | 'ENGINE';
export const WEEK_CHECK_SKIPPED: readonly WeekCheckSkipped[] = [
  'LUNCH_STAGE',
  'PLACEMENTS_PROBE',
  'WEEK_LOAD_DEADLINE',
  'ENGINE',
];

/** One year's least week against what its frames offer. */
export interface WeekCheckYear {
  /** The year, or null for the entries whose years are unknown. */
  year: number | null;
  demandMinutes: number;
  capacityMinutes: number;
  /** Whole percent, rounded down. */
  percent: number;
  /** Proved above the supply: no timetable exists. */
  over: boolean;
  /**
   * The least minutes to take out of the year's week for its bound to fall to the engine's tight threshold (85 %), and the
   * least the frame times would have to offer more for the same; both lower bounds, 0 at the threshold. An engine from
   * before M13 answers none (the view reads them as 0, and a page does not say 0 as a figure).
   */
  freeMinutes?: number;
  widenMinutes?: number;
  /** Only for a year over its supply: how many minutes of the bound have no frame time to stand in. 0 otherwise. */
  shortMinutes?: number;
}

/** A year as the ENGINE answers it: the figures, and where a teacher of their own is needed, by the payload's anonymous entry ids (app/solver/own_teachers.py). */
export interface AiEngineWeekCheckYear extends WeekCheckYear {
  /** Per teacher of a teaching-group entry of the year who has another entry in the same week: the year's entries that teacher is on. */
  sharedTeachers?: string[][];
  /** The teaching-group entries that would need a teacher of their own for none to share one, in any year. */
  ownTeacherNeeded?: string[];
  /** The entries among them whose teacher also has an entry outside the year. */
  sharedAcrossYears?: string[];
  /** The entries among them whose teacher also has another entry of the year in a week they both run. */
  sharedInYear?: string[];
}

/**
 * Where a teacher of their own is needed in a tight year, by the school's own posts: never a teacher's name or id. `needed` is how many of the posts would need
 * another teacher for no teaching-group post of the tight years to share one with any other post; it says nothing about whether the week is then laid.
 */
export interface OwnTeacherView {
  needed: number;
  /** Per shared teacher: the year's posts that teacher is on; `otherYear` when the teacher has a post outside the year too. */
  teachers: Array<{ posts: Array<{ id: string; name: string; needsOwn: boolean; sameYear: boolean; otherYear: boolean }> }>;
}

/** A year as the administrator is shown it. */
export interface WeekCheckYearView extends WeekCheckYear {
  /** Empty `teachers` for a year with nothing shared; absent from an engine that says nothing of it. */
  ownTeacher?: OwnTeacherView;
}

/** POST /api/v1/check-week, as the engine answers it. */
export interface AiEngineWeekCheckResponse {
  requestId: string;
  verdict: WeekCheckVerdict;
  years: AiEngineWeekCheckYear[];
  conflicts?: AiEngineConflictAnalysis | null;
  skipped: string[];
  elapsedMs: number;
}

/** A post with lessons Generera keeps and does not count (lessons-beside-post.ts). The school's own names and times. */
export interface BesidePostView {
  groupName: string;
  subjectName: string;
  /** `className` only on a lesson filed under another class, which the post's class sits too (samläsning). */
  lessons: Array<{ dayOfWeek: number; startTime: string; endTime: string; recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS'; from: string | null; to: string | null; className?: string }>;
}

/** A post whose class gets more lessons than it gives, some of them lessons of another class that the class sits too (samläsning). Information: nothing is refused. */
export interface OverPostView {
  groupName: string;
  subjectName: string;
  /** The lessons that answer the post, and how many it gives. */
  has: number;
  gives: number;
  /** Those of them filed under another class. */
  shared: Array<{ className: string; dayOfWeek: number; startTime: string; endTime: string }>;
}

/**
 * A post that a lesson of another class answers while none of the post's teachers holds it (samläsning): the post's own teacher gets that much less to teach.
 * Information: nothing is refused, and no teacher is named.
 */
export interface OtherTeacherPostView {
  groupName: string;
  subjectName: string;
  /** The shared lessons, under the class each is filed under. */
  lessons: Array<{ className: string; dayOfWeek: number; startTime: string; endTime: string }>;
}

/** A post that changes teacher from a date ahead (an överlämning already made): a run lays the whole year with the teacher it has from then. */
export interface HandoverPostView {
  groupName: string;
  subjectName: string;
  /** 'YYYY-MM-DD'. */
  from: string;
}

/**
 * The answer as the school's administrator is shown it: a whitelist, built
 * field by field. The sentences are the engine's catalogue's (`code` and
 * `params`), realised to the school's own names, and carry no id and nothing a
 * reader's HR-läs would decide (a post's days reach no view of this route).
 */
export interface WeekCheckView {
  verdict: WeekCheckVerdict;
  years: WeekCheckYearView[];
  conflicts: {
    summary: string;
    summaryCode: string;
    summaryParams: Record<string, string | number>;
    conflicts: ConflictView[];
  } | null;
  skipped: WeekCheckSkipped[];
  /**
   * The posts a run would lay in full beside lessons it keeps and does not count, so that the class has more lessons than the post gives in the weeks they share. Absent when there is none,
   * whatever the verdict: the verdict is about whether the week can be laid.
   */
  besidePosts?: BesidePostView[];
  /** The posts whose class gets more lessons than they give, through a lesson of another class. Absent when there is none. */
  overPosts?: OverPostView[];
  /** The posts answered by a shared lesson none of their teachers holds. Absent when there is none. */
  otherTeacherPosts?: OtherTeacherPostView[];
  /** The posts that change teacher after today. Absent when there is none. */
  handovers?: HandoverPostView[];
  elapsedMs: number;
  /** The gateway's own pre-flight answered (a post without a teacher), or the engine did. */
  checkedBy: 'ENGINE' | 'GATEWAY';
}
