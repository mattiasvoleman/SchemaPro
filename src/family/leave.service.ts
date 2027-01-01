import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { leaveSqlStateOf, tooLateDaysOf } from './leave-errors';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Role } from '../auth/enums/role.enum';
import { parseUtcDate, toDateString } from '../calendar/publish-days';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { LeaveRequestsQueryDto } from './dto/family-reads.dto';
import {
  LEAVE_REQUEST_MAX_DAYS,
  type AnswerLeaveConsentDto,
  type CreateLeaveRequestDto,
  type DecideLeaveRequestDto,
  type RecordLeaveDelegationDto,
  type RecordLeavePolicyDto,
} from './dto/family.dto';
import { assertMayActForStudent, pupilIsOfAge, schoolIdOfActivePupil } from './family-access';
import { consentNoticeEntries, deliverConsentNotices, deliverLeaveNotices, tellNewMentors, type ConsentNoticeRow, type LeaveNoticeRow } from './leave-notices';
import { readSchoolDayBasis, schoolDaysOf } from './school-days';
import { LEAVE_PUPIL_INACTIVE, LEAVE_REQUEST_NOT_FOUND } from '../common/problems';

/** What every absence an approved leave writes says (decisions of 20261015090000 and 20261023091000). */
export const APPROVED_LEAVE_NOTE = 'Approved leave';

export const LEAVE_REQUEST_DECIDED = 'LEAVE_REQUEST_DECIDED';
export const LEAVE_REQUEST_TOO_LONG = 'LEAVE_REQUEST_TOO_LONG';
export const LEAVE_REQUEST_ENDS_BEFORE_START = 'LEAVE_REQUEST_ENDS_BEFORE_START';
/** Ledighetspolicy (20270205091000): the school's choices, in the codes the families' pages word. */
export const LEAVE_REQUEST_TOO_LATE = 'LEAVE_REQUEST_TOO_LATE';
export const LEAVE_CONTACT_REQUIRED = 'LEAVE_CONTACT_REQUIRED';
export const LEAVE_CONTACT_INCOMPLETE = 'LEAVE_CONTACT_INCOMPLETE';
/** The request waits for every guardian's consent and cannot be decided yet. */
export const LEAVE_AWAITING_CONSENT = 'LEAVE_AWAITING_CONSENT';
export const LEAVE_CONSENT_NOT_A_GUARDIAN = 'LEAVE_CONSENT_NOT_A_GUARDIAN';
export const LEAVE_CONSENT_NOT_FOUND = 'LEAVE_CONSENT_NOT_FOUND';
/** The request was decided, or ended by a guardian's no, before this answer. */
export const LEAVE_CONSENT_REQUEST_ENDED = 'LEAVE_CONSENT_REQUEST_ENDED';
export const LEAVE_CONSENT_CUSTODY_ENDED = 'LEAVE_CONSENT_CUSTODY_ENDED';
/** The guardian answered the other way before: an answer is final. */
export const LEAVE_CONSENT_ANSWERED = 'LEAVE_CONSENT_ANSWERED';
/** A pupil files their own leave only from the day they are of age (K6b, PupilAdultDates). */
export const LEAVE_PUPIL_NOT_OF_AGE = 'LEAVE_PUPIL_NOT_OF_AGE';
/** A guardian files no leave for a pupil of age: the pupil does. */
export const LEAVE_PUPIL_IS_OF_AGE = 'LEAVE_PUPIL_IS_OF_AGE';
/** Only the person who filed a request takes it back (K6); anyone else asks the school. */
export const LEAVE_WITHDRAW_NOT_YOURS = 'LEAVE_WITHDRAW_NOT_YOURS';

/** The most requests one list answers with, newest first. */
export const LEAVE_LIST_LIMIT = 200;

/** Rektor's delegation decisions shown in the history. */
const DELEGATION_HISTORY = 20;

/** The school's leave policy (Ledighetspolicy): off, off and none, until an administrator who decides says otherwise. */
export interface LeavePolicyView {
  /** Every guardian with active custody must consent before the request goes to a decision. */
  requireAllGuardians: boolean;
  /** Fewest calendar days from the filing day to the first day of leave; null: none. */
  minDaysAhead: number | null;
  /** What a later request meets: the form refuses it, or the decider is told. */
  shortNotice: 'REFUSE' | 'FLAG';
  /** A temporary contact during the leave: not asked, asked, or required. */
  contact: 'OFF' | 'OPTIONAL' | 'REQUIRED';
}

/** Where a request stands with the guardians' consent (app.leave_consent_facts). */
export interface LeaveConsentView {
  /** The school asked every guardian when the request was filed. */
  required: boolean;
  /** NOT_REQUIRED, WAITING (someone who can still answer has not), GIVEN, or REFUSED (a no ended the request). */
  state: 'NOT_REQUIRED' | 'WAITING' | 'GIVEN' | 'REFUSED';
  /** The calling guardian's own part: NOT_ASKED for anyone else, and for the guardian who applied. */
  mine: 'NOT_ASKED' | 'WAITING' | 'GIVEN' | 'REFUSED' | 'ENDED';
  /** How many guardians were asked, have consented and still wait: for staff who read the request, never who. Null for a family. */
  asked: number | null;
  given: number | null;
  waiting: number | null;
}

/** The temporary contact, as the person who may read the request reads it. */
export interface LeaveContactView {
  name: string;
  phone: string;
  relation: string;
}

/** What a guardian's answer to a request for consent came to. */
export interface LeaveConsentAnswered {
  id: string;
  answer: 'GIVEN' | 'REFUSED';
  /** Where the request stands with the guardians' consent afterwards, as the guardian may know it. */
  state: LeaveConsentView['state'];
}

export interface LeaveDelegationView {
  /** The mentor decides a request of at most this many skoldagar; null is no delegation. */
  mentorMaxSchoolDays: number | null;
  reference: string | null;
  decidedAt: string;
  decidedBy: string | null;
}

/**
 * One request of GET /api/v1/leave-requests. The first fields are the row as
 * the families' clients have read it since the read went through the
 * gateway (Läslogg): /guardian and the app take an array of exactly these,
 * so what this adds is only ever added. Then the names, read as the caller
 * may read them, and the facts rektor and the mentor decide on.
 */
export interface LeaveRequestView {
  id: string;
  studentId: string;
  /** Null on a request that names no requester. */
  requestedById: string | null;
  startDate: string;
  endDate: string;
  /** The family's words. RLS gives them to the family, the admin and the deciding mentor only. */
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'GUARDIAN_DECLINED' | 'WITHDRAWN';
  decidedById: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  /** The role the decision was made in; null before it, and for decisions older than the roles. */
  decidedAs: 'MENTOR' | 'ADMIN' | null;
  student: { id: string; name: string; className: string | null };
  /** Null when row security hides the person from the caller, as for every name below. */
  requestedBy: string | null;
  decidedByName: string | null;
  referral: { by: string | null; at: string } | null;
  /** Filed closer to its first day than the school's minimum (the school chose to let it in and flag it). */
  shortNotice: boolean;
  /** The temporary contact during the leave, if the school asked for one and the family gave it. Read as the request is. */
  contact: LeaveContactView | null;
  consent: LeaveConsentView;
  /** The request's skoldagar (app.leave_request_facts); null in a family's list, which has no facts. */
  schoolDays: number | null;
  /** Who decides it now: the mentors when the delegation covers it, else the admin. Null once decided, and for a family. */
  decides: 'MENTOR' | 'ADMIN' | null;
  /** Staff's waiting request whose decision no one is told of in Rastra: the decider is to tell the home, or the pupil of age. */
  decisionNoticeReachesNobody: boolean;
  /** With the one above: the pupil is of age, so it is the pupil the decider tells. False wherever somebody is told. */
  decisionNoticePupilOfAge: boolean;
  /** The pupil's mentors on the request's dates, whoever decides. */
  mentors: Array<{ id: string; name: string }>;
  /** The mentors who may decide it now; empty when the admin does. */
  decidingMentors: Array<{ id: string; name: string }>;
  /**
   * The läsår of its first day and the pupil's other leave in it, for
   * whoever weighs it: rektor on every request, the mentor on a request they
   * are to decide. Null outside every läsår, on a mentor's decided request,
   * and for a family.
   */
  year: {
    name: string;
    startDate: string;
    endDate: string;
    approvedDays: number;
    approvedRequests: number;
    pendingRequests: number;
  } | null;
}

/** A row of app.leave_consent_facts (20270205091000). */
interface ConsentFactRow {
  requestId: string;
  required: boolean;
  state: LeaveConsentView['state'];
  asked: number | null;
  given: number | null;
  waiting: number | null;
  mine: LeaveConsentView['mine'];
}

/** A row of app.leave_request_facts (20261023091000). */
interface FactRow {
  requestId: string;
  schoolDays: number;
  mentorLimit: number | null;
  mentorIds: string[];
  decidingMentorIds: string[];
  yearName: string | null;
  yearStart: Date | null;
  yearEnd: Date | null;
  /** Null, with the läsår, on a request the caller does not weigh (20261101090000). */
  yearApprovedDays: number | null;
  yearApprovedRequests: number | null;
  yearPendingRequests: number | null;
}

const nameOf = (person: { firstName: string; lastName: string } | null | undefined): string | null =>
  person ? `${person.firstName} ${person.lastName}` : null;

/**
 * Of the waiting requests given, those whose decision nobody is told of, each with whether its pupil is of age.
 * app.leave_decision_recipient holds the rule, and answers the school's staff alone: for anybody else every id given comes
 * back, none of them as of age.
 */
export async function requestsNobodyIsToldOf(tx: PrismaClient, ids: string[]): Promise<Map<string, boolean>> {
  const rows = await tx.$queryRaw<Array<{ id: string; ofAge: boolean | null }>>`SELECT r."id", app.leave_untold_pupil_of_age(r."id") AS "ofAge" FROM unnest(${ids}::uuid[]) AS r("id") WHERE app.leave_decision_recipient(r."id") IS NULL`;
  return new Map(rows.map((row) => [row.id, row.ofAge === true]));
}

/**
 * A request's consent as the view tells it. The facts answer for every row the caller reads; a row
 * without them (decided in between) is told from the row itself, and a request that asked for consent
 * is then told as waiting, which no one acts on.
 */
function consentView(
  row: { consentRequired: boolean; status: string },
  fact: ConsentFactRow | undefined,
): LeaveConsentView {
  if (fact) return { required: fact.required, state: fact.state, mine: fact.mine, asked: fact.asked, given: fact.given, waiting: fact.waiting };
  const state = !row.consentRequired ? 'NOT_REQUIRED' : row.status === 'GUARDIAN_DECLINED' ? 'REFUSED' : 'WAITING';
  return { required: row.consentRequired, state, mine: 'NOT_ASKED', asked: null, given: null, waiting: null };
}

function awaitingConsent(): ConflictException {
  return new ConflictException({ message: 'The leave request waits for every guardian\'s consent.', code: LEAVE_AWAITING_CONSENT });
}

function alreadyDecided(): ConflictException {
  return new ConflictException({ message: 'Leave request is already decided.', code: LEAVE_REQUEST_DECIDED });
}

/** The three contact fields as the database wants them: trimmed, and null for an empty one. */
function contactOf(dto: { contactName?: string; contactPhone?: string; contactRelation?: string }): {
  name: string | null;
  phone: string | null;
  relation: string | null;
} {
  const clean = (value: string | undefined): string | null => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  };
  return { name: clean(dto.contactName), phone: clean(dto.contactPhone), relation: clean(dto.contactRelation) };
}

/** The 400 a filing is refused with when it breaks the school's policy, by the code app.leave_filing_check gave. */
function filingRefusal(code: string, days: number | null): BadRequestException {
  switch (code) {
    case LEAVE_REQUEST_TOO_LATE:
      return new BadRequestException({
        message: `The school asks for a leave request at least ${days ?? 0} days before the first day.`,
        code,
        params: { days: days ?? 0 },
      });
    case LEAVE_CONTACT_REQUIRED:
      return new BadRequestException({ message: 'The school asks for a temporary contact during the leave.', code });
    default:
      return new BadRequestException({ message: 'A temporary contact needs a name, a telephone number and a relation.', code: LEAVE_CONTACT_INCOMPLETE });
  }
}

/** The same refusal read from the SQLSTATE a trigger raised; null for any other state. */
function refusalOfState(state: string | null, days: number | null): BadRequestException | null {
  switch (state) {
    case 'LV413':
      return filingRefusal(LEAVE_REQUEST_TOO_LATE, days);
    case 'LV414':
      return filingRefusal(LEAVE_CONTACT_REQUIRED, null);
    case 'LV415':
      return filingRefusal(LEAVE_CONTACT_INCOMPLETE, null);
    default:
      return null;
  }
}

/**
 * A pupil files for themselves from the day they are of age, and a guardian only until then. The database's arms ask the same
 * rule (leave_requests_student_insert, leave_requests_guardian_insert): said here as a 403 with a code, not as their 42501.
 */
async function assertWhoseLeaveItIs(tx: PrismaClient, user: AuthenticatedUser, studentId: string): Promise<void> {
  if (user.role !== Role.STUDENT && user.role !== Role.GUARDIAN) return;
  const ofAge = await pupilIsOfAge(tx, studentId);
  if (user.role === Role.STUDENT && !ofAge) {
    throw new ForbiddenException({ message: 'Only a pupil of age files their own leave request.', code: LEAVE_PUPIL_NOT_OF_AGE });
  }
  if (user.role === Role.GUARDIAN && ofAge) {
    throw new ForbiddenException({ message: 'The pupil is of age and applies for their own leave.', code: LEAVE_PUPIL_IS_OF_AGE });
  }
}

const DAY_MS = 86_400_000;

/** Days from `from` to `to`, both yyyy-mm-dd. */
const daysBetween = (from: string, to: string): number => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;

/**
 * Leave requests (ledighetsansökan): filing, the decision, passing a request
 * on to rektor, the inboxes, and rektor's delegation (Mentorns
 * ledighetsbeslut, 20261023091000).
 *
 * WHO DECIDES. Rektor (SCHOOL_ADMIN) decides every request, as before. When
 * the school has recorded a delegation, the pupil's mentor decides a request
 * of at most that many skoldagar too: a TEACHER holding MENTORSKAP on the
 * pupil's class on the request's dates. The database says who that is, in
 * one place (app.leave_deciding_mentors), and the arms that let a mentor read
 * and decide are the API's alone, so a teacher's own Supabase session decides
 * nothing. This service never second-guesses the arms: a request a mentor
 * may not decide is one their transaction does not find (404).
 *
 * THE FIRST DECISION WINS. A decision is a conditional UPDATE of a PENDING
 * row; a second mentor, a second admin, or a decision racing a referral
 * finds none and is answered 409.
 *
 * WHAT AN APPROVAL WRITES. One full-day AbsenceReport per skoldag of the
 * request (school-days.ts, the TypeScript twin of app.leave_school_days): no
 * absence on a weekend, a lov or a studiedag, where there was none to report.
 */
@Injectable()
export class LeaveService {
  private readonly logger = new Logger(LeaveService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------------
  // Filing
  // ---------------------------------------------------------------------

  /**
   * A guardian files for a child who is not of age, a pupil of age for themselves (K6b), an
   * admin for anyone; at most LEAVE_REQUEST_MAX_DAYS days, and never ending before it
   * starts (LeaveRequests_a_year_at_most holds every other path to the same
   * bound). Both are a 400 with a code, which the family's page words in its
   * own language. When the request is the
   * mentor's to decide, the database tells the mentors (LEAVE_REQUESTED) from
   * the row itself, by a trigger, and app.leave_request_notices hands back
   * what it wrote with the mentors' addresses: the filer may neither write a
   * teacher's notification nor read a teacher's address. The e-mail and push
   * follow the commit.
   */
  async createLeaveRequest(dto: CreateLeaveRequestDto, user: AuthenticatedUser) {
    const requestedById = requireUserId(user);
    if (dto.endDate < dto.startDate) {
      throw new BadRequestException({ message: 'endDate must not be before startDate.', code: LEAVE_REQUEST_ENDS_BEFORE_START });
    }
    if (daysBetween(dto.startDate, dto.endDate) >= LEAVE_REQUEST_MAX_DAYS) {
      throw new BadRequestException({
        message: `A leave request covers at most ${LEAVE_REQUEST_MAX_DAYS} days.`,
        code: LEAVE_REQUEST_TOO_LONG,
        params: { days: LEAVE_REQUEST_MAX_DAYS },
      });
    }
    const contact = contactOf(dto);
    try {
      return await this.prisma.withRls(user, async (tx) => {
        await assertMayActForStudent(tx, dto.studentId, user);
        await assertWhoseLeaveItIs(tx, user, dto.studentId);
        const schoolId = await schoolIdOfActivePupil(tx, dto.studentId);

        // The school's policy, answered in the families' own words. The database holds the same
        // rules on every path (LeaveRequests_policy) and stamps what the request met.
        const [refusal] = await tx.$queryRaw<Array<{ code: string; days: number | null }>>`
          SELECT "code", "days" FROM app.leave_filing_check(${dto.startDate}::date, ${contact.name}::text, ${contact.phone}::text, ${contact.relation}::text)`;
        if (refusal) throw filingRefusal(refusal.code, refusal.days);

        const request = await tx.leaveRequest.create({
          data: {
            schoolId,
            studentId: dto.studentId,
            requestedById,
            startDate: parseUtcDate(dto.startDate),
            endDate: parseUtcDate(dto.endDate),
            reason: dto.reason,
            contactName: contact.name,
            contactPhone: contact.phone,
            contactRelation: contact.relation,
          },
          select: { id: true, studentId: true, status: true, consentRequired: true, shortNotice: true },
        });

        const told = await tx.$queryRaw<LeaveNoticeRow[]>`
          SELECT "notificationId", "userId", "email", "meta" FROM app.leave_request_notices(${request.id}::uuid)`;
        deliverLeaveNotices(this.notifications, tx, schoolId, told);
        // The guardians the school asked to consent: the database wrote their notices from the row.
        const asked = await tx.$queryRaw<ConsentNoticeRow[]>`
          SELECT "notificationId", "userId", "email", "type", "meta", "schoolId" FROM app.leave_consent_notices(${request.id}::uuid)`;
        deliverConsentNotices(this.notifications, tx, asked);

        this.logger.log(
          `Leave requested [request=${request.id}, mentorsTold=${told.length}, guardiansAsked=${asked.length}, shortNotice=${request.shortNotice}]`,
        );
        return request;
      });
    } catch (error) {
      // A race with the policy (changed, or a day turned over) between the check and the write.
      const refused = refusalOfState(leaveSqlStateOf(error), tooLateDaysOf(error));
      if (refused) throw refused;
      throw error;
    }
  }

  // ---------------------------------------------------------------------
  // Deciding
  // ---------------------------------------------------------------------

  /**
   * The admin's decision, or the deciding mentor's (a TEACHER, whose
   * transaction finds the request only when it is theirs to decide).
   * Recorded with the role it was made in. Approval writes the absence of
   * each skoldag. The notice goes to whom app.leave_decision_recipient names;
   * where that is nobody, the answer says so.
   */
  async decideLeaveRequest(id: string, dto: DecideLeaveRequestDto, user: AuthenticatedUser) {
    const asMentor = user.role === Role.TEACHER;
    const decidedAs = asMentor ? 'MENTOR' : 'ADMIN';
    // A mentor's decision names the mentor (leave_requests_mentor_update).
    const decidedById = asMentor ? requireUserId(user) : (user.userId ?? null);
    try {
      return await this.decide(id, dto, user, { asMentor, decidedAs, decidedById });
    } catch (error) {
      // A decision racing the last guardian's no, or a custody that came back: the database holds the line.
      const state = leaveSqlStateOf(error);
      if (state === 'LV412') throw awaitingConsent();
      if (state === 'LV409') throw alreadyDecided();
      throw error;
    }
  }

  private async decide(
    id: string,
    dto: DecideLeaveRequestDto,
    user: AuthenticatedUser,
    who: { asMentor: boolean; decidedAs: 'MENTOR' | 'ADMIN'; decidedById: string | null },
  ) {
    const { asMentor, decidedAs, decidedById } = who;
    return this.prisma.withRls(user, async (tx) => {
      const request = await tx.leaveRequest.findUnique({
        where: { id },
        select: {
          id: true,
          schoolId: true,
          studentId: true,
          startDate: true,
          endDate: true,
          status: true,
          consentRequired: true,
          student: { select: { firstName: true, lastName: true, isActive: true } },
        },
      });
      if (!request) throw await this.missing(tx, id, asMentor);
      if (request.status !== 'PENDING') throw alreadyDecided();
      // Granting writes absence, and a pupil who has left has none: such a request is rejected or taken back, never granted.
      if (dto.status === 'APPROVED' && !request.student.isActive) {
        throw new ConflictException({ message: 'The pupil is no longer at the school. The request can be rejected but not granted.', code: LEAVE_PUPIL_INACTIVE });
      }
      // The school asked every guardian to consent: a request is granted when they have (a custody that ended holds
      // nobody up). The database refuses an approval before it (LV412). A rejection grants nothing and is not held back,
      // so a guardian who never answers cannot keep a request waiting for ever (the review of #292, MEDEL-1).
      if (request.consentRequired && dto.status === 'APPROVED') {
        const [consent] = await tx.$queryRaw<Array<{ met: boolean }>>`SELECT app.leave_consent_met(${id}::uuid) AS "met"`;
        if (!consent?.met) throw awaitingConsent();
      }

      const { count } = await tx.leaveRequest.updateMany({
        where: { id, status: 'PENDING', ...(asMentor ? { referredAt: null } : {}) },
        data: {
          status: dto.status,
          decidedById,
          decidedAs,
          decidedAt: new Date(),
          decisionNote: dto.note ?? null,
        },
      });
      if (count === 0) throw alreadyDecided();

      const from = toDateString(request.startDate);
      const to = toDateString(request.endDate);
      let absenceDays = 0;
      if (dto.status === 'APPROVED') {
        // The reports below are filed in the decider's name, and their
        // reporter column is required: a principal without a userId may
        // reject a request but not approve one. The throw rolls the decision
        // back.
        const reportedById = requireUserId(user);
        const basis = await readSchoolDayBasis(tx, request.schoolId, request.studentId, from, to);
        const days = schoolDaysOf(basis, from, to);
        if (days.length > 0) {
          // createMany: a TEACHER reads no AbsenceReports row (20261015120000),
          // and an INSERT … RETURNING would ask the SELECT arms.
          await tx.absenceReport.createMany({
            data: days.map((day) => ({
              schoolId: request.schoolId,
              studentId: request.studentId,
              reportedById,
              date: parseUtcDate(day),
              type: 'OTHER' as const,
              note: APPROVED_LEAVE_NOTE,
              // What SS12000 emits as "Beviljad ledighet" (20261114090000);
              // the note is free text a guardian may write too.
              grantedLeave: true,
            })),
          });
        }
        absenceDays = days.length;
      }

      const studentName = `${request.student.firstName} ${request.student.lastName}`;
      const range = `${from} – ${to}`;
      const approved = dto.status === 'APPROVED';
      // app.leave_decision_recipient says who is told: whoever applied, while they are the pupil's guardian, or the pupil once of age (K6b; an
      // administrator keeps the notice of one they registered). Nobody where it says so, and then the answer says whom the school is to tell.
      const [recipient] = await tx.$queryRaw<
        Array<{ userId: string | null; ofAge: boolean | null }>
      >`SELECT app.leave_decision_recipient(x."id") AS "userId", app.leave_untold_pupil_of_age(x."id") AS "ofAge" FROM (SELECT ${id}::uuid AS "id") x`;
      await this.notifications.notifyUsers(tx, {
        schoolId: request.schoolId,
        userIds: recipient?.userId ? [recipient.userId] : [],
        type: 'LEAVE_DECIDED',
        meta: {
          leaveRequestId: id,
          status: dto.status,
          studentName,
          startDate: from,
          endDate: to,
          note: dto.note ?? null,
          decidedAs,
        },
        email: {
          subject: `Leave request ${approved ? 'approved' : 'rejected'} / Ledighetsansökan ${approved ? 'beviljad' : 'avslagen'}`,
          body:
            `Leave request for ${studentName} (${range}) was ${dto.status.toLowerCase()}${asMentor ? ' by the mentor' : ''}.` +
            (dto.note ? `\nNote: ${dto.note}` : '') +
            `\n\nLedighetsansökan för ${studentName} (${range}) ${approved ? 'beviljades' : 'avslogs'}${asMentor ? ' av mentorn' : ''}.`,
        },
      });

      this.logger.log(
        `Leave request decided [request=${id}, status=${dto.status}, as=${decidedAs}, absenceDays=${absenceDays}]`,
      );
      return {
        id,
        status: dto.status,
        decidedAs,
        absenceDays,
        decisionNoticeReachesNobody: !recipient?.userId,
        decisionNoticePupilOfAge: recipient?.ofAge === true,
      };
    });
  }

  /**
   * The person who filed a request takes it back while it waits (K6): a guardian, a pupil, or the administrator who filed it for a
   * family. Only the one who filed it (another guardian of the child reads the request and cannot take it back, a mentor does not read
   * it), and the pupil it is about from the day they are of age (also one a guardian filed before that day), and only before a decision: a request that is decided, ended by a guardian's no, or taken back already is a 409 the page words
   * as "already decided", and the family asks the school to undo a granted one. Taking back a request that is already taken back is
   * no news. The database does it (app.leave_request_withdraw): the status, the moment, and the notices that asked somebody something
   * are read, so a mentor's bell and a guardian's request for consent do not wait for a request that is gone. Nobody is told.
   */
  async withdrawLeaveRequest(id: string, user: AuthenticatedUser): Promise<{ id: string; status: 'WITHDRAWN' }> {
    const me = requireUserId(user);
    return this.prisma.withRls(user, async (tx) => {
      const request = await tx.leaveRequest.findUnique({ where: { id }, select: { requestedById: true, studentId: true, status: true } });
      if (!request) throw new NotFoundException({ message: 'Leave request not found.', code: LEAVE_REQUEST_NOT_FOUND });
      if (request.requestedById !== me && !(user.role === Role.STUDENT && request.studentId === me && (await pupilIsOfAge(tx, me)))) {
        throw new ForbiddenException({ message: 'Only whoever filed a leave request, or the pupil of age it is about, takes it back.', code: LEAVE_WITHDRAW_NOT_YOURS });
      }
      if (request.status === 'WITHDRAWN') return { id, status: 'WITHDRAWN' as const };
      if (request.status !== 'PENDING') throw alreadyDecided();
      const [row] = await tx.$queryRaw<Array<{ withdrawn: boolean }>>`SELECT app.leave_request_withdraw(${id}::uuid) AS "withdrawn"`;
      if (!row?.withdrawn) {
        // Somebody else's write won the race between the read and the write. When it was the same person's own (a double submit, or a
        // retry that crossed the first call), the first one's commit is visible now (READ COMMITTED) and this is no news, as the second of
        // two calls in a row is; when it was a decision, the request is decided.
        const now = await tx.leaveRequest.findUnique({ where: { id }, select: { status: true } });
        if (now?.status === 'WITHDRAWN') return { id, status: 'WITHDRAWN' as const };
        // Still waiting, and the door said no to the person who filed it: their custody has ended (20270404090000). A guardian whose pupil is
        // inactive keeps the link and so still reads the row, which the select arm would hide at once for a link that is gone; it is the same 404.
        if (now?.status === 'PENDING') throw new NotFoundException({ message: 'Leave request not found.', code: LEAVE_REQUEST_NOT_FOUND });
        throw alreadyDecided();
      }
      this.logger.log(`Leave request taken back [request=${id}]`);
      return { id, status: 'WITHDRAWN' as const };
    });
  }

  /**
   * The deciding mentor passes a pending request on to rektor
   * (app.leave_request_refer). It is the admin's from then on, and the mentor
   * reads it no more.
   */
  async referLeaveRequest(id: string, user: AuthenticatedUser) {
    requireUserId(user);
    return this.prisma.withRls(user, async (tx) => {
      const request = await tx.leaveRequest.findUnique({ where: { id }, select: { status: true } });
      if (!request) throw await this.missing(tx, id, true);
      if (request.status !== 'PENDING') throw alreadyDecided();
      const [row] = await tx.$queryRaw<Array<{ referred: boolean }>>`
        SELECT app.leave_request_refer(${id}::uuid) AS "referred"`;
      if (!row?.referred) throw alreadyDecided();
      this.logger.log(`Leave request passed on to rektor [request=${id}]`);
      return { id, referred: true };
    });
  }

  /**
   * What a request the caller's transaction does not find is: for the
   * pupil's mentor, one that was theirs and is no longer (decided by a
   * co-mentor or rektor, passed on, or moved out of the delegation), which is
   * a 409 like any lost race (app.leave_request_taken says only that); for
   * everybody else, a 404.
   */
  private async missing(tx: PrismaClient, id: string, asMentor: boolean): Promise<Error> {
    if (asMentor) {
      const [row] = await tx.$queryRaw<Array<{ taken: boolean }>>`SELECT app.leave_request_taken(${id}::uuid) AS "taken"`;
      if (row?.taken) return alreadyDecided();
    }
    return new NotFoundException({ message: 'Leave request not found.', code: LEAVE_REQUEST_NOT_FOUND });
  }

  // ---------------------------------------------------------------------
  // The inboxes
  // ---------------------------------------------------------------------

  /**
   * GET /api/v1/leave-requests, for everybody who may read leave: rektor's
   * /admin/leave, the mentor's /teacher/ledighet, and the family's own lists
   * on /guardian and in the app. RLS decides which requests come back: a
   * guardian's children's, a pupil's own, every request of the school for
   * the admin, and for a TEACHER the pending requests theirs to decide and
   * the ones they decided. Rektor's delegation is GET /leave-delegation's.
   *
   * For the admin and the mentor each comes with its facts
   * (app.leave_request_facts): skoldagar, who decides it now, the pupil's
   * mentors, and the pupil's leave so far in the läsår, which only the
   * decider weighs: rektor on every request, the mentor on the pending ones
   * (a mentor's decided request has none, since the pupil may no longer be
   * theirs). A family's list has none.
   *
   * Every read is recorded in the read log (Läslogg): a mentor's as
   * LEAVE_REASON_AS_MENTOR, everybody else's as LEAVE_REQUESTS, about the
   * pupils whose requests were answered, and as PEOPLE about whoever else the
   * answer names. Names are read as the caller may read them: a person row
   * security hides is named by nobody (null), never an error.
   */
  async listLeaveRequests(query: LeaveRequestsQueryDto, user: AuthenticatedUser): Promise<LeaveRequestView[]> {
    const schoolId = requireSchoolId(user);
    const staff = user.role === Role.SCHOOL_ADMIN || user.role === Role.TEACHER;
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.leaveRequest.findMany({
        where: { schoolId, ...(query.status ? { status: query.status } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: LEAVE_LIST_LIMIT,
        select: {
          id: true,
          studentId: true,
          requestedById: true,
          startDate: true,
          endDate: true,
          reason: true,
          status: true,
          createdAt: true,
          decidedById: true,
          decidedAt: true,
          decisionNote: true,
          decidedAs: true,
          referredAt: true,
          referredById: true,
          consentRequired: true,
          shortNotice: true,
          contactName: true,
          contactPhone: true,
          contactRelation: true,
        },
      });
      const facts =
        staff && rows.length > 0
          ? await tx.$queryRaw<FactRow[]>`SELECT * FROM app.leave_request_facts(${rows.map((row) => row.id)}::uuid[])`
          : [];
      const factsById = new Map(facts.map((fact) => [fact.requestId, fact]));
      // The guardians' consent, as the caller may know it: for everybody who reads the request.
      const consents =
        rows.length > 0
          ? await tx.$queryRaw<ConsentFactRow[]>`SELECT * FROM app.leave_consent_facts(${rows.map((row) => row.id)}::uuid[])`
          : [];
      const consentById = new Map(consents.map((fact) => [fact.requestId, fact]));

      // The facts answer for exactly the rows the arms give (RLS 99a); a
      // staff row without them was decided or passed on in between.
      const answered = staff ? rows.filter((row) => factsById.has(row.id)) : rows;
      const named = new Set<string>();
      for (const row of answered) {
        named.add(row.studentId);
        if (row.requestedById) named.add(row.requestedById);
        if (row.decidedById) named.add(row.decidedById);
        if (row.referredById) named.add(row.referredById);
      }
      for (const fact of facts) for (const id of fact.mentorIds) named.add(id);
      const people =
        named.size === 0
          ? []
          : await tx.user.findMany({
              where: { id: { in: [...named] } },
              select: { id: true, firstName: true, lastName: true, studentGroup: { select: { name: true } } },
            });
      const byId = new Map(people.map((person) => [person.id, person]));
      const nameOfId = (id: string | null) => (id ? nameOf(byId.get(id)) : null);
      const mentorsOf = (ids: readonly string[]) => ids.map((id) => ({ id, name: nameOfId(id) ?? '—' }));

      // Said before the decision, to the staff: of the requests that still wait, the ones whose decision reaches nobody.
      const waiting = staff ? answered.filter((row) => row.status === 'PENDING').map((row) => row.id) : [];
      const untold = waiting.length === 0 ? new Map<string, boolean>() : await requestsNobodyIsToldOf(tx, waiting);

      const requests: LeaveRequestView[] = answered.map((row) => {
        const fact = factsById.get(row.id);
        const pending = row.status === 'PENDING';
        return {
          id: row.id,
          studentId: row.studentId,
          requestedById: row.requestedById,
          startDate: toDateString(row.startDate),
          endDate: toDateString(row.endDate),
          reason: row.reason,
          status: row.status,
          decidedById: row.decidedById,
          decidedAt: row.decidedAt?.toISOString() ?? null,
          decisionNote: row.decisionNote,
          createdAt: row.createdAt.toISOString(),
          decidedAs: row.decidedAs,
          student: {
            id: row.studentId,
            name: nameOfId(row.studentId) ?? '—',
            className: byId.get(row.studentId)?.studentGroup?.name ?? null,
          },
          shortNotice: row.shortNotice,
          contact:
            row.contactName && row.contactPhone && row.contactRelation
              ? { name: row.contactName, phone: row.contactPhone, relation: row.contactRelation }
              : null,
          consent: consentView(row, consentById.get(row.id)),
          requestedBy: nameOfId(row.requestedById),
          decidedByName: nameOfId(row.decidedById),
          referral: row.referredAt ? { by: nameOfId(row.referredById), at: row.referredAt.toISOString() } : null,
          schoolDays: fact ? fact.schoolDays : null,
          decides: fact && pending ? (fact.decidingMentorIds.length > 0 ? 'MENTOR' : 'ADMIN') : null,
          decisionNoticeReachesNobody: untold.has(row.id),
          decisionNoticePupilOfAge: untold.get(row.id) === true,
          mentors: fact ? mentorsOf(fact.mentorIds) : [],
          decidingMentors: fact ? mentorsOf(fact.decidingMentorIds) : [],
          year:
            fact?.yearName &&
            fact.yearStart &&
            fact.yearEnd &&
            fact.yearApprovedDays !== null &&
            fact.yearApprovedRequests !== null &&
            fact.yearPendingRequests !== null
              ? {
                  name: fact.yearName,
                  startDate: toDateString(fact.yearStart),
                  endDate: toDateString(fact.yearEnd),
                  approvedDays: fact.yearApprovedDays,
                  approvedRequests: fact.yearApprovedRequests,
                  pendingRequests: fact.yearPendingRequests,
                }
              : null,
        };
      });

      const pupils = answered.map((row) => row.studentId);
      await recordRead(tx, user.role === Role.TEACHER ? 'LEAVE_REASON_AS_MENTOR' : 'LEAVE_REQUESTS', pupils, user.channel);
      await recordRead(tx, 'PEOPLE', [...named].filter((id) => !pupils.includes(id) && byId.has(id)), user.channel);

      return requests;
    });
  }

  // ---------------------------------------------------------------------
  // Every guardian's consent (Ledighetspolicy, 20270205091000)
  // ---------------------------------------------------------------------

  /**
   * A guardian's answer to a request for consent. The answer is final and the database's
   * (app.leave_consent_answer): a yes that completes the consent tells the mentors who decide
   * the request, a no ends it and tells whoever applied, without saying who. The e-mail and the
   * push follow the commit. Repeating an answer changes nothing; the other answer is a 409.
   */
  async answerConsent(id: string, dto: AnswerLeaveConsentDto, user: AuthenticatedUser): Promise<LeaveConsentAnswered> {
    requireSchoolId(user);
    try {
      return await this.prisma.withRls(user, async (tx) => {
        const told = await tx.$queryRaw<ConsentNoticeRow[]>`
          SELECT "notificationId", "userId", "email", "type", "meta", "schoolId" FROM app.leave_consent_answer(${id}::uuid, ${dto.consent})`;
        deliverConsentNotices(this.notifications, tx, told);
        const [fact] = await tx.$queryRaw<ConsentFactRow[]>`SELECT * FROM app.leave_consent_facts(${[id]}::uuid[])`;
        this.logger.log(`Leave consent answered [request=${id}, consent=${dto.consent}, told=${told.length}]`);
        return { id, answer: dto.consent ? 'GIVEN' : 'REFUSED', state: fact?.state ?? (dto.consent ? 'WAITING' : 'REFUSED') };
      });
    } catch (error) {
      switch (leaveSqlStateOf(error)) {
        case 'LV403':
          throw new ForbiddenException({ message: 'Only a guardian answers a request for consent.', code: LEAVE_CONSENT_NOT_A_GUARDIAN });
        case 'LV404':
          throw new NotFoundException({ message: 'No request for your consent was found.', code: LEAVE_CONSENT_NOT_FOUND });
        case 'LV409':
          throw new ConflictException({ message: 'The leave request is already decided or ended.', code: LEAVE_CONSENT_REQUEST_ENDED });
        case 'LV410':
          throw new ConflictException({ message: 'You are no longer a guardian of the child in the request.', code: LEAVE_CONSENT_CUSTODY_ENDED });
        case 'LV411':
          throw new ConflictException({ message: 'You have already answered, and an answer is final.', code: LEAVE_CONSENT_ANSWERED });
        default:
          throw error;
      }
    }
  }

  /**
   * One pass of the job: a reminder to each guardian who has not answered two days after the
   * request was filed, and the mentors' notices for a request a custody that ended made clear. The
   * database writes them and hands them back with the addresses (app.leave_consent_pass), which
   * answers nothing to a logged-in caller; the delivery follows the commit.
   */
  async consentPass(limit = 200): Promise<{ notices: number; reminded: number }> {
    const rows = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<ConsentNoticeRow[]>`
        SELECT "notificationId", "userId", "email", "type", "meta", "schoolId" FROM app.leave_consent_pass(${limit}::integer)`,
    );
    // The delivery door's transaction has no outbox to wait for: what it wrote is handed over once it has committed.
    this.notifications.deliverCommitted(consentNoticeEntries(rows));
    return { notices: rows.length, reminded: rows.filter((row) => row.type === 'LEAVE_CONSENT_REMINDER').length };
  }

  // ---------------------------------------------------------------------
  // The school's policy
  // ---------------------------------------------------------------------

  /** The school's leave policy, for the form and the settings page: always one, all off for a school that chose nothing. */
  async getPolicy(user: AuthenticatedUser): Promise<LeavePolicyView> {
    requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => this.readPolicy(tx));
  }

  /** An administrator who decides records the school's policy, all of it; in force for the requests filed from now on. */
  async setPolicy(dto: RecordLeavePolicyDto, user: AuthenticatedUser): Promise<LeavePolicyView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const data = {
        requireAllGuardians: dto.requireAllGuardians,
        minDaysAhead: dto.minDaysAhead,
        shortNotice: dto.shortNotice,
        contact: dto.contact,
      };
      await tx.leavePolicy.upsert({ where: { schoolId }, create: { schoolId, ...data }, update: data });
      this.logger.log(
        `Leave policy recorded [consent=${dto.requireAllGuardians}, minDaysAhead=${dto.minDaysAhead ?? 'none'}, shortNotice=${dto.shortNotice}, contact=${dto.contact}]`,
      );
      return this.readPolicy(tx);
    });
  }

  private async readPolicy(tx: PrismaClient): Promise<LeavePolicyView> {
    const [row] = await tx.$queryRaw<LeavePolicyView[]>`
      SELECT "requireAllGuardians", "minDaysAhead", "shortNotice", "contact" FROM app.leave_policy()`;
    return row ?? { requireAllGuardians: false, minDaysAhead: null, shortNotice: 'REFUSE', contact: 'OFF' };
  }

  // ---------------------------------------------------------------------
  // Rektor's delegation
  // ---------------------------------------------------------------------

  /** The delegation in force and the latest decisions before it, for the school's staff. */
  async getDelegation(
    user: AuthenticatedUser,
  ): Promise<{ current: LeaveDelegationView | null; history: LeaveDelegationView[] }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.leaveDelegationDecision.findMany({
        where: { schoolId },
        orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
        take: DELEGATION_HISTORY,
        select: { mentorMaxSchoolDays: true, reference: true, decidedAt: true, decidedById: true },
      });
      const names = await this.namesOf(tx, rows.flatMap((row) => (row.decidedById ? [row.decidedById] : [])));
      const views = rows.map((row) => this.delegationView(row, names));
      return { current: views[0] ?? null, history: views };
    });
  }

  /**
   * Rektor records a delegation: the mentor decides a request of at most N
   * skoldagar (1..10), or none (null). A new decision, never an edit; the
   * database stamps who and when. In force at once: pending requests move to
   * or from the mentors with it, and the mentors they move to are told
   * (LEAVE_REQUESTED), once each, as if the request had just been filed.
   */
  async recordDelegation(dto: RecordLeaveDelegationDto, user: AuthenticatedUser): Promise<LeaveDelegationView> {
    const schoolId = requireSchoolId(user);
    requireUserId(user);
    const reference = dto.reference?.trim() || null;
    return this.prisma.withRls(user, async (tx) => {
      const row = await tx.leaveDelegationDecision.create({
        data: { schoolId, mentorMaxSchoolDays: dto.mentorMaxSchoolDays, reference },
        select: { mentorMaxSchoolDays: true, reference: true, decidedAt: true, decidedById: true },
      });
      const told = await tellNewMentors(this.notifications, tx, schoolId);
      this.logger.log(`Leave delegation recorded [mentorMaxSchoolDays=${row.mentorMaxSchoolDays ?? 'none'}, mentorsTold=${told}]`);
      return this.delegationView(row, await this.namesOf(tx, row.decidedById ? [row.decidedById] : []));
    });
  }

  private delegationView(
    row: { mentorMaxSchoolDays: number | null; reference: string | null; decidedAt: Date; decidedById: string | null },
    names: ReadonlyMap<string, string>,
  ): LeaveDelegationView {
    return {
      mentorMaxSchoolDays: row.mentorMaxSchoolDays,
      reference: row.reference,
      decidedAt: row.decidedAt.toISOString(),
      decidedBy: row.decidedById ? (names.get(row.decidedById) ?? null) : null,
    };
  }

  private async namesOf(tx: PrismaClient, ids: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const people = await tx.user.findMany({ where: { id: { in: unique } }, select: { id: true, firstName: true, lastName: true } });
    return new Map(people.map((p) => [p.id, nameOf(p)!]));
  }
}
