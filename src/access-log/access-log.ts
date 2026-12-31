import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * Läsloggen (20261026091000): what a read of another person's personal data
 * is recorded as. Each value is a kind of data, not an endpoint; one response
 * that carries two kinds (an SS12000 person with their guardians) is two
 * records.
 *
 *   PEOPLE                   names and contact details
 *   ROSTER                   who is in a group or on a lesson
 *   ATTENDANCE               attendance marks, and the findings made of them:
 *                            the pupils over a limit of Frånvarobevakning
 *                            (20261231090100), read in the view (with PEOPLE,
 *                            for the names) and told to a recipient by a
 *                            digest. A digest cannot call recordRead, which
 *                            takes its reader from the claims of a request: the
 *                            one function that writes the notices
 *                            (app.absence_watch_digest) writes the row, with
 *                            the recipient as reader and channel OTHER, in the
 *                            notices' own transaction
 *   ABSENCE_REPORTS          reported absence, with its type and note
 *   LEAVE_REQUESTS           leave requests, with their reason and decision
 *   LEAVE_REASON_AS_MENTOR   a mentor read a leave request's reason (Skoldagen)
 *   GUARDIANS                who is whose guardian
 *   EMPLOYMENT               tjänst and anställning; and a teacher's reporting
 *                            rate (Rapporteringsgrad, 20270112090100): the
 *                            view at /admin/reporting-rate says how large a
 *                            share of each teacher's held lessons has a saved
 *                            register, which is how each person does their
 *                            post. Written by the service with recordRead
 *                            (with PEOPLE, for the names), about the teachers
 *                            the view lists. A teacher reading their own rate
 *                            (GET /api/v1/reporting-rate/mine) reads no one
 *                            else's data and is not recorded. The lessons without
 *                            a register (GET /api/v1/attendance/missing) are the
 *                            same fact for one day, shown with the teachers'
 *                            names: recorded about the teachers on the listed
 *                            lessons. The start page's count of them names
 *                            nobody
 *   STAFF_ABSENCES           when a member of staff is away, and why; and
 *                            when a substitute can come (their availability,
 *                            the other half of the same fact)
 *   ACCESS_LOG               the log itself, read about a person
 *   SCHEDULE                 one pupil's timetable: the family's week, an
 *                            SS12000 v2 read filtered to the pupil (20261026110000),
 *                            and a guardian's calendar feed of a child
 *                            (Kalenderprenumeration, 20261112091000; below)
 *   TEACHING_TIME            undervisningstid per pupil: timplan coverage and
 *                            the pupil's statement (20261026110000)
 *
 * KVITTENS (20270117091000). A staff member opening a request for a guardian's
 * confirmation (GET /api/v1/acknowledgements/:id) reads who confirmed it and
 * when, for named pupils and their named guardians: PEOPLE for both, GUARDIANS
 * for whose guardian is whose. So is the list of pupils a request can be about
 * (PEOPLE). The list of requests names nobody (a title and counts) and is not
 * recorded. A guardian reading their own requests, and confirming one, reads
 * what the school wrote to them and is not recorded; no route gives a guardian
 * another's confirmation, so there is nothing of another person's to record.
 * No read receipt of an ordinary notice (a leave decision, an unreported
 * absence, an alarm's afterword) is shown to anyone but its recipient by any
 * route or screen: a notice's readAt stays the recipient's, and a staff
 * member's own notices have no receipt at all.
 *
 * CHECKLISTOR (20270129091000). A staff member opening a group's roster of an instruction (GET
 * /api/v1/checklists/templates/:id/roster), a consent list (GET .../consent-lists/:id) or a pupil's card (GET
 * .../students/:id) reads pupils' names and what each has been instructed in or has consented to: PEOPLE, for the
 * pupils named. The lists of templates, groups and consent lists name nobody (a title, a class and counts) and are
 * not recorded. A guardian's consent is given through Kvittens and is read by no one but the staff above.
 *
 * ANALYS OCH PLANERING (20270130090000). The nyckeltal per lärare (GET
 * /api/v1/analysis/key-figures) read each teacher's undervisning and load
 * against their tjänst: EMPLOYMENT for every teacher in the answer, and PEOPLE
 * beside it when the answer states a person's tjänstgöringsgrad, which only a
 * reader of HR data is given. The löneunderlag and its file name people and
 * state each one's time and tjänst: EMPLOYMENT and PEOPLE for everyone in it,
 * written in the read's transaction before the answer leaves. The huvudman's
 * reader is handed the school's figures and the cost basis as aggregates, which
 * name nobody, and is recorded nowhere because nobody's data is read.
 *
 * A GUARDIAN'S CALENDAR FEED. A feed of a child is the family's week again,
 * delivered to the guardian's calendar app instead of their screen, so it is
 * recorded as viewing it is: SCHEDULE, the guardian the reader, about the
 * child. The other guardian may ask who has read about the child, and a
 * calendar that holds the child's week is part of the answer. Not per ask,
 * though: a calendar asks every few minutes, and a row each time would bury
 * every person's read of the child under a machine's. So app.calendar_feed
 * writes one row per feed per school day it answers, channel CALENDAR —
 * "this guardian's calendar had the child's week that day" — in the door's
 * own transaction, as recordRead would. The quarter-hour that keeps a
 * reader's repeated reads to one row leaves those rows out: the guardian
 * opening the week in the app after the calendar's morning fetch is a read
 * of its own, and written. A teacher's feed is the timetable layer (below)
 * and names no pupil; a pupil's is their own; neither is written. Making,
 * listing and revoking a feed read nobody's schedule.
 *
 * A GUARDIAN'S READ OF A CHILD'S ATTENDANCE (20270424090000). GET
 * /api/v1/family/attendance is ATTENDANCE about the child, the guardian the
 * reader, written when the school shows it and the child is not of age, a
 * year with nothing to show included. An answer that says "not shown" or "of
 * age" hands out no mark and is not recorded. The school's own switch
 * (/api/v1/guardian-attendance/settings) reads a count of lessons and names
 * nobody.
 *
 * NOT RECORDED, by decision. Each of these hands out something about other
 * people and was weighed; the reason is why a row would answer nothing:
 *
 *   - the timetable layer: who teaches a lesson and which pupils are named on
 *     it (schedule versions, the calendar, master lessons). The web and the
 *     app read CalendarLessons, MasterLessons and MasterLessonStudents
 *     directly through PostgREST, where every member of staff sees them, so
 *     a row for one gateway copy (GET /schedule-versions/:id, and the check of
 *     a restore beside it, GET /schedule-versions/:id/restore-check, which names
 *     a lesson by subject, class, day and time and no person) would not
 *     answer who saw a pupil's lessons. Recorded where the gateway is the
 *     only way: the family's week (SCHEDULE). The admin's print set (GET
 *     /print/timetables) is this layer too, every class's, teacher's or
 *     room's week by Schemavisaren's whitelist, with no pupil on it; a
 *     printed week of a pupil is the family's week, recorded when it was
 *     read. A hand edit's warning that a teacher now teaches more days than
 *     their post allows (Lärarens dag), or longer in a row than the limit on
 *     their post (Sammanhängande undervisning, 20261218090000: HR data like
 *     the days), is the post's and not this layer's, and is recorded
 *     (EMPLOYMENT) whenever it is given, worded or hidden;
 *   - substitute suggestions (GET /calendar-lessons/:id/substitute-
 *     suggestions) and the rollover preview's cleared teachers and
 *     qualification warnings: teachers with their behörighet, which staff
 *     read directly (TeacherSubjectQualifications), against the timetable.
 *     An absent teacher is left out, not named, and so is one whose post's
 *     deltid in days (Lärarens dag) or limit on teaching in a row
 *     (Sammanhängande undervisning) the lesson would break: the list says
 *     who may be asked, never why another may not. The cover candidates,
 *     which do name the absent and state load, are recorded, and so are the
 *     people their deltid or their limit leaves out there, and a manual pick
 *     the days or the limit warn about (EMPLOYMENT); to a reader without
 *     HR-läs the board says CONSECUTIVE_TEACHING_HIDDEN and
 *     COVER_EXCEEDS_CONSECUTIVE_TEACHING_HIDDEN, no figure, as it says
 *     WORK_DAYS_HIDDEN for the days;
 *   - the cover day proposal's absences, which it gives only by id: who
 *     is away is the board's, which records it. The substitutes it would
 *     book come with their cover counter and their week against their
 *     tjänst, and are recorded (EMPLOYMENT), as the candidates are;
 *   - Skolans dag (GET /api/v1/school-day and .../free, 20270116090000): the
 *     school's lessons by class, teacher and room are the timetable layer
 *     above, which staff read directly. What the answer adds is who is away,
 *     and that IS recorded (STAFF_ABSENCES), about the teachers it names as
 *     absent, whether as a block on the grid or as the reason a teacher is not
 *     free: the cover board's rule. It is told to administrators alone (a
 *     teacher cannot read another's absence, row security), it reads no post
 *     (only whether one exists, for the substitute pool), and an uppdrag's
 *     slot comes with its name and never its note;
 *   - counts and summaries that name nobody (/users/counts, the attendance
 *     summary, the start page's counts (/today), the rollover preview's
 *     pupils, the stage overview without a class);
 *   - a generator run's refusal about a post's deltid in days (Lärarens
 *     dag), read by an administrator without HR-läs: it is worded as
 *     TEACHER_WORK_DAYS_HIDDEN, with no teacher, no post and no figure
 *     (src/optimization/work-days.ts). Read with HR-läs it names the teacher
 *     and the days, read back from the post, and is recorded (EMPLOYMENT), as
 *     the run's own read of the limits it sends the engine is. So is the
 *     run's note about a teacher the generator left over their limit on
 *     teaching in a row (Sammanhängande undervisning, HR data on the post):
 *     stored with the weekday and the length of the longest stretch and the
 *     teacher server-side, never the limit; TEACHER_CONSECUTIVE_TEACHING_
 *     HIDDEN to a reader without HR-läs, and with HR-läs the note with the
 *     limit and the pause read back from the post and the teacher named,
 *     recorded (EMPLOYMENT). The run's own read of the limits it sends the
 *     engine, the days' and the limit on teaching in a row alike, is
 *     recorded (EMPLOYMENT) whoever started it;
 *   - schemaförslag (GET /optimization/candidates, its runs' check and a
 *     candidate's lessons, 20261125090000): a candidate is a grundschema
 *     nobody has applied yet, read only by the school's administrators,
 *     who read the draft MasterLessons it would replace the same way and
 *     have read every version of it (GET /schedule-versions/:id). It holds
 *     ids and aggregates — requirement, room, class and teacher ids, the
 *     slots, the moved and unplaced counts, a refusal's sentences — and no
 *     pupil: the stored lessons, the lunches and the lessons response carry
 *     no studentIds and no participants (schedule-candidates.service.spec.ts).
 *     Nor a post's days: a sentence about them is stored as the hidden one
 *     (TEACHER_WORK_DAYS_HIDDEN, no figure, no post, no teacher) for every
 *     reader, so nothing HR is shown; nor a post's limit on teaching in a
 *     row, whose notes a candidate stores as the one hidden note
 *     (TEACHER_CONSECUTIVE_TEACHING_HIDDEN) for every reader. The names it gives are a teacher's
 *     beside a free-day wish a candidate or the draft breaks
 *     (20261127090000), read when the page is read, as a generator run's
 *     notes name them: the wish is on the work rule every member of staff
 *     reads (below), not on the post; and the travel line's teachers, the
 *     same way (below). What IS recorded is each rebuild of
 *     the fetch reading the posts' day limits and limits on teaching in a
 *     row it sends the engine — the
 *     run, the check before an apply and the apply itself — by the
 *     fetch's own recordRead (EMPLOYMENT), as Generera's is. A row per poll
 *     of the page would record the timetable layer about the people who
 *     already read it;
 *   - the teachers a refusal names on its travel line (Restid i
 *     generatorn, TEACHER_TRAVEL_CANNOT_BE_KEPT), on a generator run and on
 *     a schemaförslag alike: kept on the server only as Users ids
 *     (subjectIds) and named when the page is read, for every reader, as
 *     the free-day wish's teacher is. What the line says of them — lessons
 *     on two skolområden on one day, and the walk between — is the
 *     timetable (MasterLessons, the rooms' sites) and the school's own
 *     travel times, which every member of staff reads directly, and nothing
 *     of a post or a pupil;
 *   - what a school shares with the other schools of its huvudman (Delade
 *     lokaler och lärare, 20261217090000): its marked teachers and the
 *     teachers and administrators it may mark are its own staff, named in
 *     a planning view as on the travel line above; whether the other
 *     school has marked back is a yes or no; a shared teacher's lessons at
 *     the other school are that school's timetable layer, which every
 *     member of staff there reads, handed out by times and weeks alone
 *     (app.shared_teacher_busy: no subject, group, room or pupil), and only
 *     once both schools have marked the teacher; on one date the dated
 *     lessons the teacher is on are counted too, as one set of times with
 *     nothing said of which is which, so a grundschema time says
 *     nothing of an absence, a cancellation or a vikariat at the other
 *     school; a time with no grundschema behind it goes when it is cancelled
 *     (app.shared_teacher_day), and no time of it is shown, only the other
 *     school's name; and a room loan names two schools and a room, never a
 *     person;
 *   - the publication check's timplan coverage (preview and publish): it
 *     judges by both layers and hands out group lines and the verdicts'
 *     sentences, and a pupil verdict's sentence ("En elev i 7A ...") names
 *     no pupil. The teachers a REFUSE staffing check stops on are named,
 *     and recorded (EMPLOYMENT), and so are the teachers whose week goes over
 *     a limit of their post (PUB_TEACHER_DAY): named to a reader with HR-läs
 *     and recorded then, from the history too; said without a name to one
 *     without (publication-gates.ts gatesFor), and nothing is recorded, nor
 *     for a refused publication, whose answer carries the codes alone;
 *   - a write's echo: POST /users answers with the row its caller just
 *     typed. PATCH /users/:id answers with the whole row, fields the caller
 *     did not send among them, so it is recorded (PEOPLE). PUT
 *     /teacher-employments/:userId answers with the post it was sent, the
 *     post's periods, and any of SCB's three it left out and the row kept
 *     (20261111090000), which it was not sent, so a post with periods or a
 *     kept field is recorded (EMPLOYMENT);
 *   - the realtime pushes (src/realtime): a changed lesson's pupil ids to
 *     its teachers, the timetable editor's presence to the admins. Nobody
 *     asks, no transaction is the recipient's, and the ids name no one
 *     without the register, which records its read;
 *   - notification meta (names in an absence or leave notice): a delivery
 *     the school's rules decide, and the Notifications row is its record —
 *     recipient, kind, content and time, kept until gallring;
 *   - an SS12000 sync change about a person not yet in Users (a CREATE):
 *     the log names Users rows only. The run's changes about linked people
 *     are recorded;
 *   - the substitute pool (GET /cover/pool): ids and when each was added,
 *     the school's own list of whom it may call. The pool page names them
 *     through the register, which records its read (PEOPLE), and their
 *     availability is recorded (STAFF_ABSENCES);
 *   - the staff's work rules (GET /teacher-work-rules): lunch window, daily
 *     rest, the daily cap and the wished free day, which colleagues read on
 *     purpose to plan around each other, and which staff read directly
 *     through PostgREST as well. The limit on teaching in a row is NOT on
 *     the work rule: it is the post's, HR data like the days, read through
 *     GET /teacher-employments and recorded there;
 *   - who signed a decision (the leave delegation, retention, attendance
 *     sharing): rektor's or a full administrator's name on the school's own
 *     decision, which is the school's act and not data about the person;
 *   - a lesson's log and its note to the substitute (Lektionslogg,
 *     20261203090000; src/lesson-log). A log is the teacher's text about a
 *     lesson, written for the class to read: no row of it is about a person.
 *     A pupil reads the logs of their own lessons; a guardian reads them
 *     only inside the family's week, which is recorded (SCHEDULE) as before,
 *     so the log adds no read the week does not already record. A note is a
 *     colleague's free text to a colleague about a lesson, and it MAY name a
 *     pupil ("Kalle går ut 10.15"). But no field of it says whom, so there is
 *     no subject to record the read against: a row per pupil the text might
 *     mention would need the text parsed. What bounds it instead is who may
 *     read it at all — the lesson's own teachers and its substitute, and no
 *     administrator, who learns only that one exists
 *     (app.lesson_teacher_role, app.substitute_noted_lessons, RLS 232) —
 *     which is the reach the läslogg would otherwise answer for. Nor is it gallrad
 *     yet: it is no retention kind of 20261021110000, a gap stated in the
 *     manual (6.11). The klassbok is the timetable layer — a class's
 *     lessons, their teachers by name, the topic and the homework, a count
 *     of the class's pupils on another group's lesson — and carries no note
 *     and no pupil, as the print set of the school's weeks does not.
 *
 * Läsbehörighet (20261120100000) checked every read an administrator makes,
 * since a läsare reads everything an administrator does. Recorded since:
 * the teacher suggestions (EMPLOYMENT: each candidate's room is their target
 * less their load), the publication timeline's stored staffing gates
 * (EMPLOYMENT, as the publish recorded them), the teachers hidden from
 * public timetables (PEOPLE: skyddad identitet), the substitutes'
 * availability (STAFF_ABSENCES) and the administrators' profiles and HR-läs
 * (PEOPLE, as the role history records them).
 */
export const ACCESS_KINDS = [
  'PEOPLE',
  'ROSTER',
  'ATTENDANCE',
  'ABSENCE_REPORTS',
  'LEAVE_REQUESTS',
  'LEAVE_REASON_AS_MENTOR',
  'GUARDIANS',
  'EMPLOYMENT',
  'STAFF_ABSENCES',
  'ACCESS_LOG',
  'SCHEDULE',
  'TEACHING_TIME',
] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];

/** Which client a person read through, as the request says it. */
export type AccessChannel = 'WEB' | 'APP' | 'OTHER';

/** The header the app names itself in: `X-SchemaPro-Client: app`. */
export const CLIENT_HEADER = 'x-schemapro-client';

type Headers = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim();

/**
 * The channel a request came through: APP when it says so in
 * X-SchemaPro-Client, WEB when a browser sent it (an Origin header: the web
 * calls the gateway cross-origin, so every request of it carries one), OTHER
 * for anything else (a script with a token). A description for the log's
 * reader, never a permission: any caller can send any header.
 *
 * The web sends nothing new. A custom header from the browser would have to
 * be in the gateway's CORS allowlist before the first web build that sends
 * it, or every preflight fails; the app is no browser and has no preflight.
 */
export function channelOf(headers: Headers | undefined): AccessChannel {
  if (first(headers?.[CLIENT_HEADER])?.toLowerCase() === 'app') return 'APP';
  if (first(headers?.['origin'])) return 'WEB';
  return 'OTHER';
}

/**
 * Records, in the read's own transaction, that the transaction's reader read
 * `kind` about `subjectIds`: app.personal_data_read takes the reader from the
 * claims (withRls) or the integration key (withServicePrincipal), drops the
 * reader's own id and anyone not of the school, and leaves out whoever the
 * same reader already read of that kind in the last 15 minutes.
 *
 * One statement, after the reads it records and before the transaction
 * commits: a log that cannot be written fails the read, so a response is never
 * delivered unrecorded. A read that names nobody sends nothing.
 *
 * `channel` is the person's client (AuthenticatedUser.channel); an
 * integration key's read is INTEGRATION whatever is passed.
 */
export async function recordRead(
  tx: PrismaClient,
  kind: AccessKind,
  subjectIds: Iterable<string | null | undefined>,
  channel?: AccessChannel | null,
): Promise<void> {
  const ids = [...new Set([...subjectIds].filter((id): id is string => typeof id === 'string' && id !== ''))];
  if (ids.length === 0) return;
  await tx.$executeRaw(
    Prisma.sql`SELECT app.personal_data_read(${kind}::"PersonalDataAccessKind",
                                             ${channel ?? null}::"PersonalDataAccessChannel",
                                             ${ids}::uuid[])`,
  );
}
