import type { NotificationKind } from './notifications.service';

/**
 * Which notice types a person may choose about, by role, and which of them
 * the school must deliver whatever the person chose.
 *
 * The lists are what each role actually receives today (the recipients of
 * notifyUsers' callers): families the lesson and schedule notices and their
 * own leave decisions; staff the lesson notices, their cover bookings and
 * their room bookings. The lesson notices include the three of Notiser som
 * når fram: an avbokning's digest, a lesson that goes ahead as planned after
 * all, and självstudier — each to the lesson's roster, its guardians and the
 * teachers concerned. A teacher also hears of a leave request that is theirs
 * to decide as the pupil's mentor (LEAVE_REQUESTED, Mentorns ledighetsbeslut);
 * an admin is told of none, as before. TEACHER_ABSENCE_REPORTED (a teacher's own
 * report of an absence, to the school's administrators) is one an administrator may switch
 * off as e-mail: it goes out as a mail that says only that a teacher has reported an
 * absence, never who, when or why, and never as a push (K6, NEVER_PUSHED).
 * A week's or month's count of pupils over the school's absence limits
 * (ABSENCE_WATCH_DIGEST, Frånvarobevakning) goes to a mentor, a rektor or
 * kansli administrator and a guardian, each of whom may switch it off; a pupil
 * never gets one. Staff are booked for an absent rastvakt's pass and told when it is off
 * (SUPERVISION_COVER, SUPERVISION_COVER_WITHDRAWN, Rastvakt i vardagen): both
 * listed, both always sent.
 *
 * Krisläge (F2): an alarm that is going (CRISIS_ALARM) and its end (CRISIS_ENDED)
 * reach all the school's staff whatever they chose, and are offered no switch:
 * a notice a person could turn off would be a teacher who never learnt that the
 * building was being emptied. They say only that, never a pupil, a group or a
 * place. After a real alarm, and only if the school chose to tell them, a
 * guardian is told that it happened and ended (CRISIS_GUARDIAN_AFTER); that one
 * is a choice, and names nobody.
 *
 * Vikariefrågan (D4): a teacher is asked to cover (COVER_REQUESTED) and told
 * when the lesson went to somebody else, the question was taken back or the
 * absence went away (COVER_REQUEST_CLOSED); the administrator who asked is
 * told who said yes (COVER_REQUEST_ACCEPTED) and, in the same type as the
 * colleagues' end of it, that the time ran out with nobody saying yes
 * (COVER_REQUEST_CLOSED, reason UNANSWERED). All three are choices: the in-app
 * row is always written, and a colleague who would rather not be pushed still
 * finds the question in the app.
 *
 * Rapporteringsgrad (D2): a teacher is told when lessons have stood without a
 * saved register longer than the school's limit (LESSON_REPORT_REMINDER), and
 * a rektor or full administrator gets last week's share for the school as a
 * whole (REPORTING_RATE_DIGEST). Both are choices and both only numbers; each
 * goes to one role, so the other role's list does not offer it.
 *
 * Kvittens (F4): a guardian is asked to confirm a message about their child
 * (ACK_REQUESTED) and, once, reminded when they have not (ACK_REMINDER). Both
 * are choices, and a guardian who switches the push and the e-mail off still
 * finds the request in the app: the in-app row is always written. Neither
 * names the child; the title is behind the login.
 *
 * Elevens lektion för dagen (D7): a pupil moved to a parallel lesson for a day
 * is told to the teachers of the two lessons, and to the pupil's guardians when
 * the school has said so (LESSON_PUPIL_MOVED). A choice for both: the in-app
 * row is always written. The push and the e-mail say that a pupil's lesson has
 * changed and when, never who, and never the lesson the pupil left or went to.
 *
 * Lokal (K3): an administrator who writes Drift is told, after a publication, that days of an
 * external booking now stand in a room that has a lesson (EXTERNAL_BOOKING_CLASH). A choice, and
 * only a number: the hirer is not a user, and a notice goes on as e-mail and push, so the name
 * and the contact are on the page behind the login and nowhere else.
 *
 * Ledighetspolicy (K4): when the school asks every guardian to consent to a leave
 * request, a guardian is asked (LEAVE_CONSENT_REQUESTED) and, once, reminded
 * (LEAVE_CONSENT_REMINDER); whoever applied is told when a guardian did not consent
 * (LEAVE_CONSENT_REFUSED). All three are choices for a guardian, and the in-app row
 * is always written. None of them says who applied or who refused.
 *
 * A consent taken back in the app (CONSENT_WITHDRAWN, written by app.consent_from_kvittens): whoever made the list and still
 * sees the pupil, or else the pupil's mentors, is told that there is something to take down. It is in the in-app inbox alone, never a push or an e-mail,
 * and so offers no switch.
 *
 * Fasta städningar (P4): rektor and the full administrators of a school that has not decided about the fixed cleanings are told a week before they are
 * paused (2027-01-01) and when they are (FIXED_CLEANINGS_PAUSE, written by app.fixed_cleanings_notice_at). It is delivered whatever the person chose and is offered
 * no switch, as the alarm is: a notice about a deletion that stops, which an administrator who had switched it off would never hear of. It says which of the two it is
 * and the date, never a figure or a person.
 *
 * Kommande's daily summary (U1): a pupil and their guardians are told, once a day at most and only where the school has turned it on, that something in
 * the pupil's Kommande has changed (COMING_DIGEST, written by app.coming_digest). A choice for both, and it names nothing: no
 * child, subject, date or title. A person gets it as a push where they have a device and as an e-mail where they have none (PUSHED_OR_MAILED).
 */

export const NOTIFICATION_TYPES: readonly NotificationKind[] = [
  'ABSENCE_UNREPORTED',
  'LEAVE_DECIDED',
  'LESSON_CANCELLED',
  'LESSON_SUBSTITUTE',
  'LESSON_ROOM_CHANGED',
  'SCHEDULE_CHANGED',
  'ROOM_BOOKING_DECIDED',
  'TEACHER_ABSENCE_REPORTED',
  'LESSON_COVER_WITHDRAWN',
  'LESSON_REINSTATED',
  'LESSON_SUPERVISED_STUDY',
  'CANCELLATION_DIGEST',
  'LEAVE_REQUESTED',
  'SUPERVISION_COVER',
  'SUPERVISION_COVER_WITHDRAWN',
  'COVER_REQUESTED',
  'COVER_REQUEST_ACCEPTED',
  'COVER_REQUEST_CLOSED',
  'ABSENCE_WATCH_DIGEST',
  'CRISIS_ALARM',
  'CRISIS_ENDED',
  'CRISIS_GUARDIAN_AFTER',
  'LESSON_REPORT_REMINDER',
  'REPORTING_RATE_DIGEST',
  'ACK_REQUESTED',
  'ACK_REMINDER',
  'LESSON_PUPIL_MOVED',
  'EXTERNAL_BOOKING_CLASH',
  'LEAVE_CONSENT_REQUESTED',
  'LEAVE_CONSENT_REMINDER',
  'LEAVE_CONSENT_REFUSED',
  'FIXED_CLEANINGS_PAUSE',
  'COMING_DIGEST',
  'CONSENT_WITHDRAWN',
];

type ChoosingRole = 'GUARDIAN' | 'STUDENT' | 'TEACHER' | 'SCHOOL_ADMIN';

const STAFF: readonly NotificationKind[] = [
  'LESSON_CANCELLED',
  'CANCELLATION_DIGEST',
  'LESSON_REINSTATED',
  'LESSON_SUBSTITUTE',
  'LESSON_SUPERVISED_STUDY',
  'LESSON_COVER_WITHDRAWN',
  'LESSON_ROOM_CHANGED',
  'ROOM_BOOKING_DECIDED',
  'SUPERVISION_COVER',
  'SUPERVISION_COVER_WITHDRAWN',
];

/** What a family hears about the pupil's lessons, in the order the settings list them. */
const LESSONS: readonly NotificationKind[] = [
  'LESSON_CANCELLED',
  'CANCELLATION_DIGEST',
  'LESSON_REINSTATED',
  'LESSON_SUBSTITUTE',
  'LESSON_SUPERVISED_STUDY',
  'LESSON_ROOM_CHANGED',
  'SCHEDULE_CHANGED',
];

export const TYPES_BY_ROLE: Record<ChoosingRole, readonly NotificationKind[]> = {
  GUARDIAN: [...LESSONS, 'LESSON_PUPIL_MOVED', 'LEAVE_DECIDED', 'ABSENCE_UNREPORTED', 'ABSENCE_WATCH_DIGEST', 'CRISIS_GUARDIAN_AFTER', 'ACK_REQUESTED', 'ACK_REMINDER', 'LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER', 'LEAVE_CONSENT_REFUSED', 'COMING_DIGEST'],
  STUDENT: [...LESSONS, 'LEAVE_DECIDED', 'COMING_DIGEST'],
  TEACHER: [...STAFF, 'SCHEDULE_CHANGED', 'LESSON_PUPIL_MOVED', 'LEAVE_REQUESTED', 'ABSENCE_WATCH_DIGEST', 'COVER_REQUESTED', 'COVER_REQUEST_CLOSED', 'LESSON_REPORT_REMINDER'],
  SCHOOL_ADMIN: [...STAFF, 'ABSENCE_WATCH_DIGEST', 'COVER_REQUEST_ACCEPTED', 'COVER_REQUEST_CLOSED', 'REPORTING_RATE_DIGEST', 'EXTERNAL_BOOKING_CLASH', 'TEACHER_ABSENCE_REPORTED'],
};

/**
 * What an administrator who teaches (Users.teaches) is told besides what an administrator is: the teacher's four
 * notices for what the person now is, a mentor (LEAVE_REQUESTED), the one a lesson's register is owed to
 * (LESSON_REPORT_REMINDER) and the lesson's teacher (LESSON_PUPIL_MOVED, SCHEDULE_CHANGED). Each of them is written for a person
 * counted as one (app.leave_mentors, app.reporting_lessons, the lesson's teachers), so the switch must be offered, or
 * a notice the person gets is one they cannot turn off. Not COVER_REQUESTED: a teaching administrator is
 * never asked to cover a colleague (SP409).
 */
const TEACHING_ADMINISTRATOR_TYPES: readonly NotificationKind[] = ['SCHEDULE_CHANGED', 'LESSON_PUPIL_MOVED', 'LEAVE_REQUESTED', 'LESSON_REPORT_REMINDER'];
const TYPES_FOR_A_TEACHING_ADMINISTRATOR: readonly NotificationKind[] = [...TYPES_BY_ROLE.SCHOOL_ADMIN, ...TEACHING_ADMINISTRATOR_TYPES];

/** The types a person may choose among: their role's, and for an administrator who teaches the teacher's four besides. */
export function typesFor(role: ChoosingRole, teaches: boolean | undefined): readonly NotificationKind[] {
  return role === 'SCHOOL_ADMIN' && teaches === true ? TYPES_FOR_A_TEACHING_ADMINISTRATOR : TYPES_BY_ROLE[role];
}

/**
 * Shown to the role as "always sent", and refused if chosen:
 *
 *   * ABSENCE_UNREPORTED for a guardian — Skollagen 7 kap. 19 a §: the
 *     guardians are told the same day (also a CHECK in 20261013100000);
 *   * LESSON_COVER_WITHDRAWN for staff — vikarieplanering relies on the
 *     substitute being told that a booked lesson is off;
 *   * SUPERVISION_COVER and SUPERVISION_COVER_WITHDRAWN for staff — a pass
 *     is the vikarie's own booking, as LESSON_SUBSTITUTE with cover is (always
 *     delivered, below), and a yard nobody knows they watch is what Rastvakt
 *     i vardagen is for. Unlike LESSON_SUBSTITUTE the type carries nothing
 *     else, so its switch can say "always sent".
 */
export const REQUIRED_BY_ROLE: Record<ChoosingRole, ReadonlySet<NotificationKind>> = {
  GUARDIAN: new Set(['ABSENCE_UNREPORTED']),
  STUDENT: new Set(),
  TEACHER: new Set(['LESSON_COVER_WITHDRAWN', 'SUPERVISION_COVER', 'SUPERVISION_COVER_WITHDRAWN']),
  SCHOOL_ADMIN: new Set(['LESSON_COVER_WITHDRAWN', 'SUPERVISION_COVER', 'SUPERVISION_COVER_WITHDRAWN']),
};

/**
 * Whether one notice is delivered whatever its recipients chose: the unreported
 * absence, a substitute's own booking (LESSON_SUBSTITUTE with meta.cover ===
 * true — the type also carries the class's "has a substitute") and its
 * withdrawal, a rastvaktspass booked and withdrawn (20261210090000), and an
 * alarm and its end (Krisläge, 20270113090000), and the notice that the fixed cleanings are paused (P4, 20270407090000).
 */
export function deliveredRegardless(type: NotificationKind, meta: Record<string, unknown>): boolean {
  return (
    type === 'ABSENCE_UNREPORTED' ||
    type === 'CRISIS_ALARM' ||
    type === 'CRISIS_ENDED' ||
    type === 'FIXED_CLEANINGS_PAUSE' ||
    type === 'LESSON_COVER_WITHDRAWN' ||
    type === 'SUPERVISION_COVER' ||
    type === 'SUPERVISION_COVER_WITHDRAWN' ||
    (type === 'LESSON_SUBSTITUTE' && meta['cover'] === true)
  );
}

/**
 * Never pushed: a colleague's absence is HR data, and a push is read on a lock screen. It may go as an e-mail to the school's
 * administrators (K6), which says that an absence has been reported and nothing about it (who, when, why): the names and the dates
 * are behind the login, in the inbox notice. The administrator may switch the e-mail off, like any other type's.
 * A consent taken back (CONSENT_WITHDRAWN) names a pupil and is in the in-app inbox alone.
 */
export const NEVER_PUSHED: ReadonlySet<NotificationKind> = new Set(['TEACHER_ABSENCE_REPORTED', 'CONSENT_WITHDRAWN']);

/**
 * Pushed or mailed, never both to one person: a push to whoever has a device the push goes to, an e-mail to whoever has none. A notice that
 * comes often and says little. With push off in the running system, the e-mail goes to everybody.
 */
export const PUSHED_OR_MAILED: ReadonlySet<NotificationKind> = new Set(['COMING_DIGEST']);

export function isChoosingRole(role: string): role is ChoosingRole {
  return Object.prototype.hasOwnProperty.call(TYPES_BY_ROLE, role);
}
