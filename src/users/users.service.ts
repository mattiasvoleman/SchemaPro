import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  HttpStatus,
} from '@nestjs/common';
import { Prisma, type AdminProfile, type PrismaClient, type User, type UserRole } from '@prisma/client';
import { profileDecides } from '../auth/admin-areas';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { recordRead } from '../access-log/access-log';
import { assertAdministratorMay } from '../auth/roles.guard';
import { PrismaService } from '../database/prisma.service';
import { tellNewMentors } from '../family/leave-notices';
import { readWhoLeft, type LeftSchoolYear } from './left-school';
import { NotificationsService } from '../notifications/notifications.service';
import { requireSchoolId } from '../common/utils/request-context';
import { todayInZone, zonedTimeToUtc } from '../common/utils/time';
import { addDays } from '../common/year-rollover';
import { parseUtcDate, toDateString } from '../calendar/publish-days';
import { listNames, rethrowPrismaError } from '../common/utils/prisma-errors';
import { safeParams } from '../common/utils/safe-params';
import { lockTeachers } from '../cover/cover-decisions';
import {
  InvitationRefused,
  SupabaseAdminService,
  UserLookupError,
  type EmailChange,
  type LoginOwner,
} from './supabase-admin.service';
import {
  assertSomeChange,
  bulkTransaction,
  notFound,
  refusalOf,
  runBulk,
  uniqueIds,
  writeAll,
  type BulkDeleteDto,
  type BulkRefusal,
  type BulkResult,
} from '../common/bulk';
import { STUDENT_KEYS, countByKind, grownSince, type StudentKeyKind } from '../common/removal-inventory';
import { holdTheSchoolsPeople, lockGroups } from '../common/lock-order';
import type { BulkUpdateStudentsDto, CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { moveRefusal, PLANNED_START, plannedStartFrom, readPlacementYears, startedBy, yearRefusal } from './placement';
import { insertInPieces } from '../common/insert-pieces';
import { followReleasedPasses, forgetPersonInPasses, passesHeldByVikaries } from '../publication/held-passes';
import { INVITATIONS_NOT_CONFIGURED, INVITATION_EMAIL_FAILED, PERSON_HAS_GUARDIAN_LINKS, PERSON_HAS_STAFF_ROWS, PERSON_RECORDED_TIMPLAN_DECISION, REQUEST_NOT_VALID, STUDENT_GROUP_NOT_FOUND } from '../common/problems';
import { ADMIN_PROFILE_ADMIN_ONLY, HR_READ_ADMIN_ROLES, HR_READ_ROLES, STUDENTS_ONLY_IN_GROUPS } from '../common/kept-sentences';
import { ADDRESS_CHANGED_WHILE_INVITING, ADDRESS_OF_AN_INVITED_PERSON, ADDRESS_REQUIRED, ADULT_DATE_OUT_OF_RANGE, INVITATION_RATE_LIMITED, PERSON_HAS_NO_ADDRESS } from '../common/problems';

export { ADDRESS_CHANGED_WHILE_INVITING, ADDRESS_OF_AN_INVITED_PERSON, ADDRESS_REQUIRED, ADULT_DATE_OUT_OF_RANGE, INVITATION_RATE_LIMITED, PERSON_HAS_NO_ADDRESS };

/** A pseudonymised person (gallring, 20261021110000) cannot be made active again. */
export const USER_IS_PSEUDONYMISED = 'USER_IS_PSEUDONYMISED';

/** A last working day (`leftOn`) names a person who is, or stays, active. */
export const USER_LEFT_ON_NEEDS_INACTIVE = 'USER_LEFT_ON_NEEDS_INACTIVE';
/** A last working day after the school's today. */
export const USER_LEFT_ON_IN_THE_FUTURE = 'USER_LEFT_ON_IN_THE_FUTURE';
/** A last working day before the day the person was last made active again. */
export const USER_LEFT_ON_BEFORE_RETURN = 'USER_LEFT_ON_BEFORE_RETURN';
/** A last working day before the day the person was added to Rastra (a year typed wrong, or no year at all). */
export const USER_LEFT_ON_BEFORE_START = 'USER_LEFT_ON_BEFORE_START';
/** A change that would leave the school with nobody who decides (Roller i skolan). */
export const LAST_DECIDER = 'LAST_DECIDER';
/** A row of a bulk call of the register that is no pupil (Massåtgärder). */
export const NOT_A_STUDENT = 'NOT_A_STUDENT';
/** A pupil of an `onlyStillLeft` call who is no longer one who left and is not ended (D5). */
export const USER_NO_LONGER_LEFT = 'USER_NO_LONGER_LEFT';

/** The profiles HR-läs is given to: rektor and a full administrator read tjänst % anyway. */
const HR_READ_PROFILES: readonly AdminProfile[] = ['SCHEMALAGGARE', 'EXPEDITION', 'LASARE'];

/** What only rektor or a full administrator does (app.current_user_decides). */
const decides = (user: AuthenticatedUser): void => assertAdministratorMay(user, { kind: 'decides' });

/** The problem `code` of a mark set on a person who is no administrator. */
export const TEACHES_NEEDS_AN_ADMINISTRATOR = 'TEACHES_NEEDS_AN_ADMINISTRATOR';
/** The problem `code` of a mark set on a läsare: a läsare changes nothing and so teaches nothing. */
export const A_READER_DOES_NOT_TEACH = 'A_READER_DOES_NOT_TEACH';
/** The problem `code` of a mark set on a teacher: a teacher teaches already. */
export const A_TEACHER_TEACHES_ALREADY = 'A_TEACHER_TEACHES_ALREADY';
/** The problem `code` of a day of age (PupilAdultDates) set on somebody who is no pupil. */
export const ADULT_DATE_NEEDS_A_PUPIL = 'ADULT_DATE_NEEDS_A_PUPIL';
/**
 * The most years back, and ahead, a day of age an administrator sets can lie (g693-L-3). The day takes a pupil's guardians' access to their leave away from that day,
 * and the field is easy to fill with the pupil's date of BIRTH, which is 6 to 20 years back for a pupil of F to 9, or with a year typed wrong. The API took any date
 * that exists (0001-01-01 and 2999-12-31 too). A pupil who came of age up to five years ago is a pupil of 23 at most, and one who comes of age within fifteen is
 * a child of three at least: both are wider than any pupil of F to 9, and neither is a birth date or a typo.
 * Judged on a day that is CHANGED, in the school's own calendar: a day the sync stored, or one set before this limit, is never refused for standing still.
 */
export const ADULT_DATE_YEARS_BACK = 5;
export const ADULT_DATE_YEARS_AHEAD = 15;

/**
 * Whether a person with this role and profile may carry Users.teaches, the
 * mark that an administrator also teaches (migration 20270212090000), judged
 * for a request that sets it. The three refusals are 400s with a code of their
 * own, in the order the database holds them: the person is an administrator,
 * not a läsare (CHECK Users_teaches_is_a_teaching_administrators), and not
 * already a teacher, which is no CHECK but the point of the mark (a teacher
 * teaches by their role, and nothing is written). A person with no post is
 * the database's own refusal, TE409, answered 409 by rethrowPrismaError.
 */
function assertMayTeach(role: UserRole, adminProfile: AdminProfile | null): void {
  if (role === 'TEACHER') {
    throw new BadRequestException({ message: 'En lärare undervisar redan: markeringen gäller en administratör.', code: A_TEACHER_TEACHES_ALREADY });
  }
  if (role !== 'SCHOOL_ADMIN') {
    throw new BadRequestException({ message: 'Bara en administratör markeras som undervisande.', code: TEACHES_NEEDS_AN_ADMINISTRATOR });
  }
  if (adminProfile === 'LASARE') {
    throw new BadRequestException({ message: 'En läsare ändrar ingenting och undervisar därför inte: ge personen en annan profil först.', code: A_READER_DOES_NOT_TEACH });
  }
}

/**
 * The profile and HR-läs a row with `role` is written with: the request's,
 * else what the row had, else FULL for an administrator, as every
 * administrator was before profiles. Nobody else has either. Refuses, as a
 * 400 in Swedish, a profile on somebody who is not an administrator and
 * HR-läs on a profile it means nothing to; the database's trigger would only
 * have dropped them silently.
 */
function profileOf(
  role: UserRole,
  requested: { adminProfile?: AdminProfile; hrRead?: boolean },
  current?: { adminProfile: AdminProfile | null; hrRead: boolean },
): { adminProfile: AdminProfile | null; hrRead: boolean } {
  if (role !== 'SCHOOL_ADMIN') {
    if (requested.adminProfile !== undefined) {
      throw new BadRequestException({ message: 'Bara en administratör har en administratörsprofil.', code: ADMIN_PROFILE_ADMIN_ONLY });
    }
    if (requested.hrRead === true) {
      throw new BadRequestException({ message: 'HR-läs ges en administratör som är schemaläggare, expedition eller läsare.', code: HR_READ_ADMIN_ROLES });
    }
    return { adminProfile: null, hrRead: false };
  }
  const adminProfile = requested.adminProfile ?? current?.adminProfile ?? 'FULL';
  const narrow = HR_READ_PROFILES.includes(adminProfile);
  if (requested.hrRead === true && !narrow) {
    throw new BadRequestException(
      { message: 'HR-läs ges en schemaläggare, en expedition eller en läsare. Rektor och en fullständig administratör läser tjänst % ändå.', code: HR_READ_ROLES },
    );
  }
  const hrRead = narrow ? (requested.hrRead ?? (current?.adminProfile === adminProfile ? current.hrRead : false)) : false;
  return { adminProfile, hrRead };
}

/**
 * Whose post or behörighet may exist: the same two roles staff-lock.ts admits,
 * because a teaching rektor carries SCHOOL_ADMIN and is named on requirements.
 */
const isStaff = (role: UserRole): boolean => role === 'TEACHER' || role === 'SCHOOL_ADMIN';

/** "1 tjänst och 3 behörigheter", naming only what is there. */
function describeStaffingRows(
  employments: number,
  qualifications: number,
  duties: number,
  shifts = 0,
): string {
  const parts: string[] = [];
  if (employments > 0) {
    parts.push(`${employments} ${employments === 1 ? 'tjänst' : 'tjänster'}`);
  }
  if (qualifications > 0) {
    parts.push(`${qualifications} ${qualifications === 1 ? 'behörighet' : 'behörigheter'}`);
  }
  if (duties > 0) {
    // "uppdrag" is its own plural.
    parts.push(`${duties} uppdrag`);
  }
  if (shifts > 0) {
    parts.push(`${shifts} rastvaktspass`);
  }
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} och ${parts[parts.length - 1]}`;
}

/** A person as the administrator's register lists them (GET /api/v1/users). */
export interface PersonView {
  /** A pupil in no class whose first day is planned (a waiting START): the day and the class. */
  start?: { date: string; className: string };
  id: string;
  role: UserRole;
  firstName: string;
  lastName: string;
  /** NULL for a pupil or a guardian the school added without an address: in the lists, with no login (Personer utan e-postadress). */
  email: string | null;
  phone: string | null;
  isActive: boolean;
  studentGroupId: string | null;
  invitedAt: string | null;
  /**
   * An administrator who also teaches (Users.teaches). False for everyone else,
   * and for a teacher, who teaches by their role. As visible as `role` is: the
   * web's person lists (usePeople) read it to count the person among the
   * school's teachers.
   */
  teaches: boolean;
  /** The day a pupil is of age (PupilAdultDates), YYYY-MM-DD, or null: the people page shows and sets it. */
  adultFrom: string | null;
}

/** How many people of each role the school has, active or not. Counts only. */
export interface UserCounts {
  byRole: Record<UserRole, number>;
  /** How many of the school's administrators teach (Users.teaches): a part of byRole.SCHOOL_ADMIN. */
  teachingAdministrators: number;
}

/** Outcome of inviting one person. */
export interface InvitationResult {
  id: string;
  /**
   * False when the address already had an identity — the provider sends no
   * mail in that case, and saying otherwise would be a lie to the admin.
   */
  emailSent: boolean;
  /**
   * True when this invitation gave the person's login the address their row
   * now has. With `emailSent` false nobody told the person: their old
   * address no longer signs in, and the admin is the one to say so.
   */
  loginMoved: boolean;
  /**
   * True when the login is also another school's (Flera skolor per
   * inloggning): the person signs in as before and finds this school in
   * their school switcher. Nothing more about the other school is said.
   */
  sharedLogin: boolean;
}

/** An administrator's profile, HR-läs and whether they teach, as the role chooser reads them. */
export interface AdministratorView {
  id: string;
  adminProfile: AdminProfile;
  hrRead: boolean;
  /** Users.teaches (20270212090000). */
  teaches: boolean;
}

/** One change of a person's role, profile, HR-läs or whether they teach, as /admin/people shows it. */
export interface RoleChangeView {
  id: string;
  fromRole: UserRole | null;
  toRole: UserRole;
  fromProfile: AdminProfile | null;
  toProfile: AdminProfile | null;
  fromHrRead: boolean | null;
  toHrRead: boolean;
  /**
   * Users.teaches before and after (20270212090000). `fromTeaches` is null for
   * the rows that came before the column and for a person's creation, and
   * `toTeaches` is false for every older row: nothing is filled into a log
   * after the fact.
   */
  fromTeaches: boolean | null;
  toTeaches: boolean;
  /** PupilAdultDates.adultFrom before and after (20270402090000), YYYY-MM-DD or null where there is none. */
  fromAdultFrom: string | null;
  toAdultFrom: string | null;
  /** Who made it; null for a migration, the seed, or a writer since removed. */
  actorName: string | null;
  createdAt: string;
}

/** Outcome of a bulk invitation run. */
export interface BulkInvitationReport {
  sent: number;
  alreadyRegistered: number;
  /** People with no address to send to (Personer utan e-postadress): counted, not errors, as they are nobody's failure. */
  noAddress: number;
  /**
   * People skipped because they were invited already, or are being invited this moment by another request: they get no second
   * invitation. A mass invitation taken up again after a stop, a refusal or a closed tab therefore invites nobody twice.
   */
  alreadyInvited: number;
  /** `code` and the flat `params` of the refusal, when it has them: what a client writes the sentence from in its reader's language. */
  errors: { userId: string; message: string; code?: string; params?: Record<string, string | number> }[];
  /**
   * Set when the project's mail limit was spent: the rest of the people were NOT tried, and `notTried` says how many. A refusal that
   * was the same for the next person is a reason to stop, not a failure of each of them.
   */
  stopped?: 'RATE_LIMITED';
  notTried?: number;
}

/**
 * User lifecycle for a school:
 *
 * 1. Admin creates a person. By default NO email is sent: the row gets a
 *    placeholder `authId` that matches no Supabase identity, so the person
 *    exists in the catalog and cannot sign in. A school builds its roster
 *    weeks before term starts, and importing 300 students must not mean
 *    emailing 300 students.
 * 2. When the admin chooses to — at creation with `sendInvitation`, or later
 *    via `invite()` — the Supabase Admin API is called (service-role key,
 *    identity only — no tenant data access), the placeholder is replaced with
 *    the returned `auth.users.id`, and `invitedAt` is stamped. The row is
 *    always written before that call goes out, never after: see `create()`.
 * 3. The person clicks the invite email, sets a password on the web app's
 *    update-password page, and can immediately sign in — RLS resolves their
 *    role and school from the `Users` row.
 * 4. Deactivation (`isActive=false`) is preferred over deletion; hard delete
 *    also removes the Supabase identity.
 */
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);
  /** The people a mass invitation of this process is inviting this moment (inviteMany), by id in lower case. */
  private readonly invitingNow = new Set<string>();

  /**
   * NotificationsService is optional for the scripts and specs that build
   * this one by hand; without it a class move tells no mentor of the leave
   * requests it gives them (Nest always injects it).
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseAdmin: SupabaseAdminService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * The school's people with their contact details: the administrator's
   * register, every picker and the people CSV (the web's usePeople). Read
   * through here rather than PostgREST so it is in the läslogg: one PEOPLE
   * record naming everyone listed, the administrator left out.
   */
  async list(user: AuthenticatedUser): Promise<PersonView[]> {
    requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const people = await tx.user.findMany({
        select: {
          id: true,
          role: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          isActive: true,
          studentGroupId: true,
          invitedAt: true,
          teaches: true,
          // Read by an administrator alone (PupilAdultDates): this route is the administrators'.
          adultDate: { select: { adultFrom: true } },
          // A pupil's planned start, said where the list would say no class (read by an administrator alone, too).
          pupilChanges: { where: PLANNED_START, select: { date: true, studentGroup: { select: { name: true } } } },
        },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      });
      await recordRead(tx, 'PEOPLE', people.map((person) => person.id), user.channel);
      return people.map(({ adultDate, pupilChanges, ...person }) => ({
        ...person,
        // Only where there is one to say.
        ...(person.studentGroupId === null && pupilChanges?.[0]?.studentGroup
          ? { start: { date: toDateString(pupilChanges[0].date), className: pupilChanges[0].studentGroup.name } }
          : {}),
        invitedAt: person.invitedAt ? person.invitedAt.toISOString() : null,
        adultFrom: adultDate ? toDateString(adultDate.adultFrom) : null,
      }));
    });
  }

  /** The dashboard's figures: people per role. Names nobody, so it is not logged. */
  async counts(user: AuthenticatedUser): Promise<UserCounts> {
    requireSchoolId(user);
    // One statement, as it was: the groups split by the mark, and added up again by role. The mark is true only on an
    // administrator (CHECK), so the groups that carry it are the teaching administrators.
    // Next year's intake is not among the school's pupils until its first day (placement.ts).
    const groups = await this.prisma.queryWithRls(user, (db) =>
      db.user.groupBy({ by: ['role', 'teaches'], where: startedBy(new Date()), _count: { _all: true } }),
    );
    const byRole: Record<UserRole, number> = { STUDENT: 0, TEACHER: 0, SCHOOL_ADMIN: 0, GUARDIAN: 0 };
    let teachingAdministrators = 0;
    for (const group of groups) {
      byRole[group.role] += group._count._all;
      if (group.role === 'SCHOOL_ADMIN' && group.teaches) teachingAdministrators += group._count._all;
    }
    return { byRole, teachingAdministrators };
  }

  /**
   * The pupils who left school and are still active (left-school.ts), by läsår, or of `academicYearId` alone: a page
   * that shows one läsår asks for one, and the log names the pupils it was given. Ids, so no name sits in a response;
   * the pupils are recorded as read (ROSTER). The write is the PERSONAL area's, so the read is too: a GET asks no
   * area in the guard.
   */
  async leftSchool(user: AuthenticatedUser, academicYearId?: string): Promise<{ years: LeftSchoolYear[] }> {
    return this.whoHasLeft(user, async (tx, all) => {
      const years = academicYearId === undefined ? all : all.filter((year) => year.academicYearId === academicYearId);
      await recordRead(tx, 'ROSTER', years.flatMap((year) => year.studentIds), user.channel);
      return { years };
    });
  }

  /** {@link leftSchool} as counts, which name nobody: what tells the page that there is anything to open. */
  async leftSchoolCounts(
    user: AuthenticatedUser,
  ): Promise<{ years: { academicYearId: string; name: string; endDate: string; count: number }[] }> {
    return this.whoHasLeft(user, async (_tx, years) => ({
      years: years.map(({ academicYearId, name, endDate, studentIds }) => ({ academicYearId, name, endDate, count: studentIds.length })),
    }));
  }

  private async whoHasLeft<T>(
    user: AuthenticatedUser,
    answer: (tx: PrismaClient, years: LeftSchoolYear[]) => Promise<T>,
  ): Promise<T> {
    assertAdministratorMay(user, { kind: 'area', areas: ['PERSONAL'] });
    const schoolId = requireSchoolId(user);
    try {
      return await this.prisma.withRls(user, async (tx) => {
        const today = todayInZone(await schoolTimezone(tx, schoolId));
        return answer(tx, await readWhoLeft(tx, schoolId, today));
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
  }

  /**
   * `options.id` is for a caller that has already tried to write this very person and does not know whether it was written (the people file's batch whose answer was lost,
   * ImportService.writePeople): the primary key then decides, and a second write of the same id is a Conflict, never a second person, whenever the first transaction commits.
   */
  async create(dto: CreateUserDto, user: AuthenticatedUser, options?: { id?: string }): Promise<User> {
    const schoolId = requireSchoolId(user);

    if (dto.studentGroupId && dto.role !== 'STUDENT') {
      throw new BadRequestException({ message: 'Bara en elev kan läggas i en klass eller grupp.', code: STUDENTS_ONLY_IN_GROUPS });
    }
    // Making somebody an administrator is a decision (Roller i skolan); the
    // database's Users_administrators_are_decided says the same.
    const profile = profileOf(dto.role, dto);
    if (dto.role === 'SCHOOL_ADMIN') {
      decides(user);
    }
    // A pupil or a guardian may be added with no address (Personer utan e-postadress): in the lists, with no login. A teacher or
    // an administrator is somebody the school invites, and the database holds the same (Users_only_a_pupil_or_guardian_has_no_address).
    const email = dto.email ?? null;
    if (email === null) {
      if (!mayHaveNoAddress(dto.role)) throw addressRequired(dto.role);
      if (dto.sendInvitation) throw hasNoAddress();
    }
    // Checked before anything is written: a deployment that cannot send mail
    // must not answer "created and invited" having done only the first half.
    if (dto.sendInvitation && !this.supabaseAdmin.isConfigured) {
      throw new ServiceUnavailableException(
        { message: 'Invitations are not configured for this deployment.', code: INVITATIONS_NOT_CONFIGURED },
      );
    }

    // Adding someone to the catalog is not the same act as contacting them.
    // Only an explicit `sendInvitation` reaches out; otherwise the row keeps
    // the placeholder authId below, which matches no Supabase identity and
    // therefore authenticates nobody.
    //
    // The row is written first even when an invitation was asked for, because
    // the order decides who pays for a failure. Minting the identity first
    // means a rejected insert — a duplicate email is the everyday case — has
    // already put a set-password link in somebody's inbox for an account this
    // school never got, and no transaction can take that back. This way the
    // insert either succeeds or nobody has been contacted.
    let created: User;
    try {
      created = await this.prisma.withRls(user, async (tx) => {
        if (dto.role === 'STUDENT' && dto.studentGroupId) await assertPlaceable(tx, schoolId, dto.studentGroupId, null);
        if (email !== null) await assertAddressIsFree(tx, schoolId, email);
        return tx.user.create({
          data: {
            ...(options?.id ? { id: options.id } : {}),
            schoolId,
            authId: randomUUID(),
            invitedAt: null,
            role: dto.role,
            adminProfile: profile.adminProfile,
            hrRead: profile.hrRead,
            firstName: dto.firstName,
            lastName: dto.lastName,
            email,
            phone: dto.phone ?? null,
            studentGroupId: dto.role === 'STUDENT' ? (dto.studentGroupId ?? null) : null,
          },
        });
      });
    } catch (error) {
      rethrowPrismaError(error);
    }

    if (!dto.sendInvitation) {
      return created;
    }

    let invite: { authId: string; emailSent: boolean };
    try {
      // `sendInvitation` with no address was refused above, so there is one.
      invite = await this.mintIdentity(email!, created.id);
    } catch (error) {
      // The provider refused, so take the row back: "create and invite" keeps
      // its both-or-neither promise, and the admin's retry is then just
      // pressing the button again instead of colliding with a half-made
      // person. If the refusal was really a lost answer to mail that did go
      // out, creating the person again re-adopts that same identity — GoTrue
      // answers 422 for an address it knows — so the delivered link still
      // works.
      await this.discardUninvitedRow(created.id, user);
      throw error;
    }

    const adopted = await this.adoptIdentity(created.id, invite.authId, user, email);
    if (adopted.sharedLogin) await this.supabaseAdmin.markSeveralSchools(invite.authId);
    return adopted.row;
  }

  /**
   * Many people made as `create` makes them with no invitation (sendInvitation false: a catalogue row with a placeholder login nobody can sign in with, invitedAt NULL), in ONE
   * transaction and one statement for each piece of them (insert-pieces.ts): what a file of pupils or teachers does (E5a, the review of the time limits: a transaction and five statements for each row was 42 s
   * for 500 rows at 17 ms). The refusals `create` makes before it writes are made here in the same order and with the same errors: a pupil's class that is not a class (the classes of
   * the whole file asked for in one statement, and answered for each pupil of it), a person with no address who may not be without one. A person whose address (or any other unique key) the school already
   * holds is KNOWN: the statement does not write it (ON CONFLICT DO NOTHING), which is what the Conflict `create` answered was, and the caller says it is already registered. The
   * callers give each person their id, so that they can read which of them a transaction wrote (a COMMIT whose answer was lost). Anything else the database refuses fails the
   * statement, and with it the whole transaction: the caller then writes the people one at a time, through `create`, and gets each person's own answer.
   */
  async createUninvitedMany(people: readonly UninvitedPerson[], user: AuthenticatedUser): Promise<UninvitedOutcome[]> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const refused = new Map<number, unknown>();
      // The classes the pupils name are asked about in ONE statement, for the whole file: a group that is there and is not a class is refused for each pupil of it, as `create` refuses it
      // (a group that is not there is left to the foreign key, as it is there).
      const groupIds = [...new Set(people.filter((person) => person.role === 'STUDENT' && person.studentGroupId).map((person) => person.studentGroupId as string))];
      // One order for the school's groups and people (src/common/lock-order.ts): the people lock, shared, before any row; then the classes the pupils name, held KEY SHARE in id order in one
      // statement, as their foreign keys will hold them. A batch of 500 pupils in several classes took the classes in the order of the pupils' addresses, as the statement's foreign-key checks
      // reached them, against a delete of those classes (bulkRemove holds them FOR UPDATE in id order): each held a class the other waited for (40P01). One person at a time could not do that.
      // And an apply holds the people lock alone and writes the addresses in its own order, against the order of the addresses here.
      if (people.length > 0) await holdTheSchoolsPeople(tx, schoolId);
      await lockGroups(tx, groupIds, 'KEY SHARE');
      const homes = groupIds.length === 0 ? [] : await tx.studentGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, kind: true, academicYearId: true } });
      const notClasses = new Set(homes.filter((group) => group.kind !== 'CLASS').map((group) => group.id));
      const years = homes.length === 0 ? null : await readPlacementYears(tx, schoolId);
      const closed = new Map(homes.flatMap((group) => {
        const refusal = years && yearRefusal(years, group.academicYearId);
        return refusal ? [[group.id, refusal] as const] : [];
      }));
      for (const [index, person] of people.entries()) {
        if (person.studentGroupId && person.role !== 'STUDENT') {
          // This sentence goes out in the school's report of an import (rowRefusalText), so it is in Swedish, as the other refusals of this loop are (g676-677 L-3).
          refused.set(index, new BadRequestException({ message: 'Bara en elev kan läggas i en klass eller grupp.', code: STUDENTS_ONLY_IN_GROUPS }));
          continue;
        }
        if (person.email === null && !mayHaveNoAddress(person.role)) {
          refused.set(index, addressRequired(person.role));
          continue;
        }
        if (person.role === 'STUDENT' && person.studentGroupId) {
          if (notClasses.has(person.studentGroupId)) refused.set(index, homeIsNotAClass());
          else if (closed.has(person.studentGroupId)) refused.set(index, closed.get(person.studentGroupId));
        }
      }
      // An address another person of the school has, in either case, is held (g481-L-4, as `create` asks it): the key of Users compares bytes, so `ANNA@skola.se` is no conflict to the
      // INSERT below, and a person of another role (or of the same file) with `anna@skola.se` would be given a second row for one address. One statement for the whole call, asked of the
      // people the loop above did not refuse. Of two people of the call that differ only in case the first is written and the second is KNOWN, as the second `create` of the old loop was.
      // (Two calls at the same moment can still pass it together: the database has no key that ignores case.)
      const asked = [...new Set(people.filter((person, index) => !refused.has(index) && person.email !== null).map((person) => (person.email as string).toLowerCase()))];
      const held = new Set(
        asked.length === 0
          ? []
          : ((await tx.user.findMany({ where: { schoolId, email: { in: asked, mode: 'insensitive' } }, select: { email: true } })) ?? []).map((row) => (row.email ?? '').toLowerCase()),
      );
      const taken = new Set<number>();
      const seen = new Set<string>();
      for (const [index, person] of people.entries()) {
        if (refused.has(index) || person.email === null) continue;
        const address = person.email.toLowerCase();
        if (held.has(address) || seen.has(address)) taken.add(index);
        else seen.add(address);
      }
      // In the order of the address, whatever the order of the file: two imports that write overlapping people at once take their addresses in one order and so wait for each
      // other in one direction, never in a circle (the unique index holds an address from the row that wrote it until it commits). The order is that of the LOWER-CASED address, since
      // that is what the index holds (Users_schoolId_lower_email_key, 20270406090000): by the raw address `Bob@x` sorts before `anna@x` and `Anna@x` before `bob@x`, so two files that
      // spell the same two addresses in different case would take the two entries in opposite orders and wait for each other in a circle (40P01). The answers are given by id, in the order asked.
      const lowered = (person: UninvitedPerson): string | null => (person.email === null ? null : person.email.toLowerCase());
      const writing = people
        .filter((_, index) => !refused.has(index) && !taken.has(index))
        .sort((a, b) => {
          const x = lowered(a);
          const y = lowered(b);
          return x === y ? (a.id < b.id ? -1 : 1) : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
        });
      const wrote = new Set<string>();
      // Written in pieces (common/insert-pieces.ts): 500 new teachers in one statement held the loop 0.12-0.19 s.
      const written = await insertInPieces(writing, (part) =>
        tx.user.createManyAndReturn({
          data: part.map((person) => ({
            id: person.id,
            schoolId,
            // A placeholder that matches no Supabase identity, as `create` gives a person nobody has invited.
            authId: randomUUID(),
            invitedAt: null,
            role: person.role,
            ...profileOf(person.role, {}),
            firstName: person.firstName,
            lastName: person.lastName,
            email: person.email,
            phone: person.phone,
            studentGroupId: person.role === 'STUDENT' ? (person.studentGroupId ?? null) : null,
          })),
          skipDuplicates: true,
          select: { id: true },
        }),
      );
      for (const rows of written) for (const row of rows) wrote.add(row.id);
      return people.map((person, index): UninvitedOutcome => {
        if (refused.has(index)) return { outcome: 'REFUSED', error: refused.get(index) };
        return wrote.has(person.id) ? { outcome: 'CREATED' } : { outcome: 'KNOWN' };
      });
    });
  }

  /**
   * Sends (or re-sends) the invitation for one person and adopts the identity
   * the provider returns.
   *
   * Replacing `authId` is the point: until now the row held a placeholder, and
   * the person could not sign in. Re-inviting somebody who already has an
   * identity is allowed — the result simply reports that no new email went
   * out, because GoTrue sends none for an address it already knows.
   *
   * A person who was invited before has a login, and the row's address can
   * have changed since (an SS12000 apply, PERSON_EMAIL_CHANGE_INVITED) while
   * the login kept the old one. Inviting the new address as it stands would
   * mint a second login and leave the first holding the old address and any
   * password set on it, held by no row. Gallring and remove() delete only
   * the login a row holds, so it would outlive the school's decision. The
   * login therefore moves to the new address first, keeping its password
   * and linked school accounts. Where the row ends up on another login all
   * the same (another login already had the address), the one it left is
   * deleted.
   *
   * Both only for a login that is the row's own: one this row's invitation
   * created, or, created before invitations recorded that, one somebody has
   * signed in with since the row was last invited (SupabaseAdminService,
   * belongsTo). A row can also hold a login it was given by address, which
   * can be anybody's, and the row's address is the school's to set, through
   * SS12000 too. Such a login is neither moved nor deleted: the invitation
   * goes to the new address as it did before logins moved, and the login the
   * row leaves is logged with the row for an operator. The tag is the row's
   * id as the database spells it (`target.id`), never the request's, which
   * may be in upper case.
   *
   * Once the login has the row's address, moved or already there, the
   * invitation is for that login and is not resolved by address again:
   * inviteUser() reads any refusal as "already registered" and would find
   * this same login, so a send that failed would be reported as a person who
   * needs none. A login that has confirmed an address gets no invitation
   * from GoTrue anyway, and only `invitedAt` is restamped; one that has not
   * gets it again, and a failed send is the same 503 as any other.
   */
  async invite(id: string, user: AuthenticatedUser): Promise<InvitationResult> {
    if (!this.supabaseAdmin.isConfigured) {
      throw new ServiceUnavailableException(
        { message: 'Invitations are not configured for this deployment.', code: INVITATIONS_NOT_CONFIGURED },
      );
    }

    const target = await this.prisma.withRls(user, (tx) =>
      tx.user.findUnique({
        where: { id },
        select: { id: true, email: true, isActive: true, authId: true, invitedAt: true, role: true },
      }),
    );
    if (!target) {
      throw new NotFoundException('The requested record does not exist.');
    }
    // A person with no address has nowhere to be invited: no road gives them a login (Personer utan e-postadress). Said before the
    // inactive person's answer, because an address is what changes this and a reactivation does not.
    if (target.email === null) {
      throw hasNoAddress();
    }
    // An administrator's login is a decider's to hand out: the invitation
    // can move it to the address the row has now.
    if (target.role === 'SCHOOL_ADMIN') {
      decides(user);
    }
    if (!target.isActive) {
      throw new BadRequestException(
        { message: 'Inactive people cannot be invited. Reactivate them first.', code: REQUEST_NOT_VALID, params: { reason: 'INACTIVE_PEOPLE_CANNOT_BE_INVITED' } },
      );
    }

    // Somebody never invited holds a placeholder that is nobody's login.
    // A login another school's row holds too is the person's, not this
    // school's (Flera skolor per inloggning): it is neither moved nor
    // deleted from here, and the invitation goes to the row's address as it
    // did before logins moved.
    const owner: LoginOwner | null =
      target.invitedAt === null ? null : { userId: target.id, since: target.invitedAt };
    const login = owner ? target.authId : null;
    const own = login !== null && !(await this.loginIsHeldElsewhere(login, target.id, user));
    let change: EmailChange | null = null;
    if (login && owner && own) {
      change = await this.moveLogin(login, target.email, owner);
      if (change.outcome === 'unchanged' || change.outcome === 'changed') {
        if (!change.confirmed) {
          await this.resendInvitation(target.email);
        }
        await this.adoptIdentity(id, login, user, target.email);
        return { id, emailSent: !change.confirmed, loginMoved: change.outcome === 'changed', sharedLogin: false };
      }
    }

    const invite = await this.mintIdentity(target.email, target.id);
    const adopted = await this.adoptIdentity(id, invite.authId, user, target.email);
    if (adopted.sharedLogin) await this.supabaseAdmin.markSeveralSchools(invite.authId);

    // The login the row left: the row's own when another login had the
    // address ('taken'), not the row's ('foreign'), or gone ('missing').
    if (login && owner && login !== invite.authId) {
      if (change?.outcome === 'taken') {
        await this.deleteLeftLogin(login, owner);
      } else if (change?.outcome === 'foreign') {
        this.warnLeftForeignLogin(login, owner);
      }
    }

    return { id, emailSent: invite.emailSent, loginMoved: false, sharedLogin: adopted.sharedLogin };
  }

  /**
   * Invites several people, one at a time.
   *
   * Row-wise like the CSV import, and for the same reason: each invitation is
   * an external side effect that no transaction can roll back, so one failure
   * must not discard the ones that already went out. The report names the
   * people who failed rather than the count alone.
   *
   * IT NEVER INVITES A PERSON TWICE (Första veckan utan operatören). A person with an `invitedAt` already is skipped and counted
   * (`alreadyInvited`) unless the caller says `resend`, and so is one that another request is inviting this moment (the Set below,
   * which a retry of a part whose answer was lost meets): the web takes a run up again from the register's own list after a stop or a
   * closed tab, and the part that was running when it stopped may be running still. Whether the person is invited is read AFTER the
   * person is claimed in the Set, and for that person alone: a list read before the part began is stale for everyone another request
   * invites while this one is on its way, and invite() does not refuse such a person (GoTrue sends an unconfirmed user the invitation
   * again), so two runs over the same people, two administrators or a second tab, mailed most of them twice. The claim is released
   * after the row is written (adoptIdentity), so a request that finds the Set empty finds `invitedAt` set.
   *
   * THE PROJECT'S MAIL LIMIT STOPS IT. Supabase answers 429 when the hour's mails are spent, and the next person would be refused the
   * same way: the run stops there (`stopped`, `notTried`) and does not try them, which would only spend the limit's next hour on
   * errors. Everything before it stands.
   */
  async inviteMany(
    ids: string[],
    user: AuthenticatedUser,
    options: { resend?: boolean } = {},
  ): Promise<BulkInvitationReport> {
    const report: BulkInvitationReport = {
      sent: 0,
      alreadyRegistered: 0,
      alreadyInvited: 0,
      noAddress: 0,
      errors: [],
    };

    for (const [index, id] of ids.entries()) {
      const key = id.toLowerCase();
      if (this.invitingNow.has(key)) {
        report.alreadyInvited += 1;
        continue;
      }
      this.invitingNow.add(key);
      try {
        // Read now, under the claim: the person may have been invited since this part began (another request, another tab).
        if (!options.resend && (await this.isInvited(id, user))) {
          report.alreadyInvited += 1;
          continue;
        }
        const result = await this.invite(id, user);
        if (result.emailSent) {
          report.sent += 1;
        } else {
          report.alreadyRegistered += 1;
        }
      } catch (error) {
        if (isCoded(error, PERSON_HAS_NO_ADDRESS)) {
          report.noAddress += 1;
          continue;
        }
        if (isCoded(error, INVITATION_RATE_LIMITED)) {
          report.stopped = 'RATE_LIMITED';
          report.notTried = ids.length - index;
          break;
        }
        report.errors.push({
          userId: id,
          message:
            error instanceof Error
              ? error.message
              : 'Inbjudan kunde inte skickas.',
          ...codedOf(error),
        });
      } finally {
        this.invitingNow.delete(key);
      }
    }

    return report;
  }

  /** Whether the person has been invited (`invitedAt`), as the database says it now. A person who is not found is the invitation's to refuse. */
  private async isInvited(id: string, user: AuthenticatedUser): Promise<boolean> {
    const row = await this.prisma.withRls(user, (tx) =>
      tx.user.findUnique({ where: { id }, select: { invitedAt: true } }),
    );
    return row?.invitedAt != null;
  }

  /**
   * The stored role and group are read under a row lock, in the transaction
   * that writes them.
   *
   * `withRls` runs READ COMMITTED, where a plain read holds nothing still.
   * Against a student with no group, a PATCH making them a teacher and a PATCH
   * putting them in 7B would each pass against the row the other has not
   * changed yet, and together try to store a teacher in 7B. The CHECK
   * Users_only_a_student_has_a_class refuses that row, but only as an unmapped
   * 500 for whichever PATCH writes second. With the lock the second PATCH waits
   * for the first to commit, is judged against what it wrote, and gets the 400.
   *
   * FOR NO KEY UPDATE rather than FOR UPDATE: see the Isolation section of
   * PrismaService. Raw SQL because Prisma has no locking read. Under RLS the
   * lock also needs the UPDATE policy to admit the row, and `users_admin_all`
   * does for the admin the controller already requires, so a user in another
   * school still reads as missing and gets the same 404.
   *
   * The same lock is the other half of src/staffing/staff-lock.ts. A post and a
   * behörighet belong to a member of staff, and the staffing writes read this
   * row FOR NO KEY UPDATE to make sure of it — which only settles the race. A
   * PATCH that makes a teacher a pupil AFTER their post was written would
   * leave a STUDENT holding a tjänstgöringsgrad and a legitimation, and the
   * load report would list a pupil among the teachers. Uppdrag (Fas 2) count
   * the same way: a pupil who is still mentor for 7B would be a row in the
   * matrix, and their rastvakt slot an UNAVAILABLE block on a pupil. So a role change out
   * of staff is refused while such rows exist, by count and in the same
   * transaction, and the sentence names what to remove first. No DB CHECK can
   * say this (cross-table), which is why it is said here.
   */
  async update(id: string, dto: UpdateUserDto, user: AuthenticatedUser): Promise<User> {
    try {
      return await this.prisma.withRls(user, async (tx) => {
        // A move into a class holds the class before the person's row, in
        // the one order of groups and pupils (src/common/lock-order.ts): a
        // bulk delete of the class and the one it leaves holds them first
        // and then empties their pupils.
        if (dto.studentGroupId) {
          await holdTheSchoolsPeople(tx, requireSchoolId(user));
          await lockGroups(tx, [dto.studentGroupId], 'SHARE');
        }
        // Students-only is a rule about the row that results, not about the
        // patch, so the stored values are half the answer: a body naming only
        // a group says nothing about the role, and a body naming only a role
        // leaves any group already there in place. Both doors lead to the same
        // forbidden row, and that row is more than an untidy record —
        // app.current_user_group_id() reads studentGroupId without looking at
        // the role, so a teacher or guardian sitting in a student group is
        // handed the students' read path on that group's lessons.
        const [current] = await tx.$queryRaw<
          Pick<User, 'role' | 'studentGroupId' | 'pseudonymisedAt' | 'adminProfile' | 'hrRead' | 'teaches' | 'isActive' | 'schoolId' | 'email' | 'invitedAt'>[]
        >`
          SELECT "role", "studentGroupId", "pseudonymisedAt", "adminProfile", "hrRead", "teaches", "isActive", "schoolId", "email", "invitedAt"
          FROM "Users"
          WHERE "id" = ${id}::uuid
          FOR NO KEY UPDATE
        `;
        if (!current) {
          throw new NotFoundException('The requested record does not exist.');
        }
        // Gallring replaced the person's name, e-mail and login with a
        // pseudonym (20261021110000), and the row stays inactive
        // (Users_a_pseudonym_stays_inactive). Said here, with the way out,
        // rather than as the constraint.
        if (current.pseudonymisedAt && dto.isActive === true) {
          throw isPseudonymised();
        }
        // Sista arbetsdag (20270210090000), judged before anything is written: the day after it, at the school's
        // midnight, is the instant their time stops counting.
        // `leftOn: null` is no day, as an absent one is (the DTO lets null through, as it does for the phone number
        // and the class, where it clears): an integration that sends every field must be able to deactivate.
        const stopsAt = dto.leftOn == null ? null : await leftOnInstant(tx, current, { isActive: dto.isActive, leftOn: dto.leftOn }, id);
        const role = dto.role ?? current.role;
        // Personer utan e-postadress. An address is set on a person who has none, or corrected on one who was never invited; a
        // person who was invited has a login with the address it has. And the row that results has an address if its role needs one:
        // a pupil with none does not become a teacher, said here with the way out and not as the database's check.
        const addressChanges = dto.email !== undefined && dto.email.toLowerCase() !== (current.email ?? '').toLowerCase();
        if (addressChanges && current.invitedAt !== null) throw addressOfAnInvitedPerson();
        if (addressChanges && dto.email) await assertAddressIsFree(tx, current.schoolId, dto.email, id);
        const address = dto.email ?? current.email;
        if (address === null && !mayHaveNoAddress(role)) throw addressRequired(role);
        // Roller i skolan: an administrator's row, and anybody's role,
        // profile or HR-läs, are rektor's or a full administrator's to
        // change, as Users_administrators_are_decided holds in the database.
        const profile = profileOf(role, dto, current);
        if (
          current.role === 'SCHOOL_ADMIN' ||
          role !== current.role ||
          profile.adminProfile !== current.adminProfile ||
          profile.hrRead !== current.hrRead
        ) {
          decides(user);
        }
        // Users.teaches (20270212090000): the mark that an administrator also teaches. Setting or clearing it is a
        // decision as the profile is (Users_administrators_are_decided holds the same), asked first; then, for a
        // request that sets it, the three things the person must be (an administrator, not a läsare, not a teacher
        // already). The post it rests on is the database's question (TE409, a 409 from rethrowPrismaError). Judged on
        // the row that results, so a PATCH that makes a teacher an administrator and marks them in one step is judged
        // as the administrator it makes. A change of role or profile that leaves the mark with nothing to rest on
        // clears it in the database (Users_a_profile_follows_the_role, logged fromTeaches true, toTeaches false), and
        // the answer below is the row as the database has it afterwards, not what was sent.
        const teachesChanged = dto.teaches !== undefined && dto.teaches !== (current.teaches === true);
        if (teachesChanged) decides(user);
        if (dto.teaches === true) assertMayTeach(role, profile.adminProfile);
        // The day of age (20270402090000): a pupil's, judged on the row that results. The database holds who may write it (an
        // administrator who writes PERSONAL, or the sync), and clears it when the role leaves pupil.
        if (dto.adultFrom && role !== 'STUDENT') {
          throw new BadRequestException({ message: 'Bara en elev har ett datum då hen blir myndig.', code: ADULT_DATE_NEEDS_A_PUPIL });
        }
        // Read only for a request that names it, under the lock on the person's row above.
        const storedDate = dto.adultFrom === undefined ? null : await tx.pupilAdultDate.findUnique({ where: { userId: id }, select: { adultFrom: true } });
        const storedAdultFrom = storedDate ? toDateString(storedDate.adultFrom) : null;
        const adultFromChanged = dto.adultFrom !== undefined && dto.adultFrom !== storedAdultFrom;
        // Asked here too: row security refuses a write, but a removal by somebody who may not would only touch no row.
        if (adultFromChanged) assertAdministratorMay(user, { kind: 'area', areas: ['PERSONAL'] });
        if (adultFromChanged && dto.adultFrom) await assertAdultDateIsPlausible(tx, current.schoolId, dto.adultFrom);
        const stillDecides =
          role === 'SCHOOL_ADMIN' && profileDecides(profile.adminProfile) && (dto.isActive ?? current.isActive);
        if (current.role === 'SCHOOL_ADMIN' && profileDecides(current.adminProfile) && current.isActive && !stillDecides) {
          await keepADecider(tx, current.schoolId, id);
        }
        const studentGroupId =
          dto.studentGroupId !== undefined ? dto.studentGroupId : current.studentGroupId;
        if (studentGroupId && role !== 'STUDENT') {
          throw new BadRequestException({ message: 'Bara en elev kan läggas i en klass eller grupp.', code: STUDENTS_ONLY_IN_GROUPS });
        }
        // Börja igen places the pupil anew, also in the class they left (placement.ts).
        const returning = dto.isActive === true && !current.isActive;
        if (studentGroupId && (returning || studentGroupId !== current.studentGroupId)) {
          await assertPlaceable(tx, current.schoolId, studentGroupId, current);
        }

        if (isStaff(current.role) && !isStaff(role)) {
          const [employments, qualifications, duties, shifts] = await Promise.all([
            tx.teacherEmployment.count({ where: { userId: id } }),
            tx.teacherSubjectQualification.count({ where: { userId: id } }),
            tx.teacherDuty.count({ where: { userId: id } }),
            // Rastvaktspass (20261207090000), the other half of lockStaffRow's
            // 'rastvaktspass': a pupil on the schedule would watch a break.
            tx.supervisionShift.count({ where: { userId: id } }),
          ]);
          if (employments > 0 || qualifications > 0 || duties > 0 || shifts > 0) {
            const underPeople = employments > 0 || qualifications > 0 || duties > 0;
            throw new ConflictException({
              message: `Personen kan inte bli ${role === 'STUDENT' ? 'elev' : 'vårdnadshavare'}: ${describeStaffingRows(employments, qualifications, duties, shifts)} finns registrerade. Ta bort dem under ${[underPeople ? 'Personer' : null, shifts > 0 ? 'Rastvaktsschema' : null].filter(Boolean).join(' och ')} först.`,
              code: PERSON_HAS_STAFF_ROWS,
              params: { role, employments, qualifications, duties, shifts, where: underPeople ? (shifts > 0 ? 'BOTH' : 'PEOPLE') : 'WATCH' },
            });
          }
        }

        // A guardian is linked to children, and a person of another role is not: a change of role away from guardian takes
        // the links with it, and only when the request says so; until then it answers how many there are and writes
        // nothing. They are removed as DELETE /guardian-links/:id removes one, so the database records each and revokes
        // the calendar feed that showed the child. The person's row is held (above), as createLink holds it.
        if (current.role === 'GUARDIAN' && role !== 'GUARDIAN') {
          const links = await tx.guardianStudent.count({ where: { guardianId: id } });
          if (links > 0) {
            if (dto.removeGuardianLinks !== true) {
              throw new ConflictException({
                message: `Personen är vårdnadshavare för ${links === 1 ? 'ett barn' : `${links} barn`}. Rollen kan bara bytas om kopplingarna tas bort.`,
                code: PERSON_HAS_GUARDIAN_LINKS,
                params: { links },
              });
            }
            await tx.guardianStudent.deleteMany({ where: { guardianId: id } });
          }
        }

        const updated = await tx.user.update({
          where: { id },
          data: {
            ...(dto.role !== undefined ? { role: dto.role } : {}),
            ...(profile.adminProfile !== current.adminProfile ? { adminProfile: profile.adminProfile } : {}),
            ...(profile.hrRead !== current.hrRead ? { hrRead: profile.hrRead } : {}),
            // An UPDATE and never an upsert's create half: the BEFORE INSERT trigger judges the proposed row, which
            // has no post (prisma-upsert-checks-the-proposed-row).
            ...(teachesChanged ? { teaches: dto.teaches } : {}),
            ...(dto.firstName !== undefined ? { firstName: dto.firstName } : {}),
            ...(dto.lastName !== undefined ? { lastName: dto.lastName } : {}),
            ...(addressChanges ? { email: dto.email } : {}),
            ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
            ...(dto.studentGroupId !== undefined
              ? { studentGroupId: dto.studentGroupId }
              : {}),
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          },
        });
        // The day of age, after the row: the database asks that it is a pupil's, and takes it away itself when the role leaves.
        if (adultFromChanged) {
          if (dto.adultFrom) {
            const adultFrom = parseUtcDate(dto.adultFrom);
            await tx.pupilAdultDate.upsert({
              where: { userId: id },
              // Set by hand: the register's sync proposes to change it and does not do so by itself.
              create: { userId: id, schoolId: current.schoolId, adultFrom, fromRegister: false },
              update: { adultFrom, fromRegister: false },
            });
          } else {
            await tx.pupilAdultDate.deleteMany({ where: { userId: id } });
          }
        }
        // The open period Users_deactivations_are_kept has just opened (or opened before, for a person who was
        // inactive already) starts at the day's end, and never later than the period was recorded: a last day is not
        // in the future, and a person named for today is counted to the click, as without a date.
        if (stopsAt !== null) await startPeriodAt(tx, id, stopsAt);
        // A pupil's class says who their mentors are, and a teacher's role,
        // isActive and (for an administrator who teaches) the mark say whether
        // they are one (app.leave_mentors): a move, a reactivation, a role
        // change or a mark set may give a mentor a pending leave request they
        // were never told of (Mentorns ledighetsbeslut). One catch-up in this
        // transaction tells them, as the uppdrag's own writes do. Only a value
        // that changes asks: the People page sends role, class and the mark
        // with every save, and a catch-up re-sends a notice gallring has
        // removed for a request still pending.
        const moved =
          (dto.studentGroupId !== undefined && dto.studentGroupId !== current.studentGroupId) ||
          (dto.isActive !== undefined && dto.isActive !== current.isActive) ||
          (dto.role !== undefined && dto.role !== current.role) ||
          teachesChanged;
        if (this.notifications && user.schoolId && moved) {
          await tellNewMentors(this.notifications, tx, user.schoolId);
        }
        // The answer is the whole row, e-mail and phone among them, whatever
        // the body named: a PATCH with an empty body would otherwise read a
        // person unrecorded (PEOPLE). Creating answers with what its caller
        // just typed, and is not recorded.
        await recordRead(tx, 'PEOPLE', [updated.id], user.channel);
        return updated;
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  /**
   * The school's administrators with their profile and HR-läs, for the role
   * chooser on /admin/people. Every administrator reads it.
   */
  async administrators(user: AuthenticatedUser): Promise<AdministratorView[]> {
    requireSchoolId(user);
    const rows = await this.prisma.withRls(user, async (tx) => {
      const found = await tx.user.findMany({
        where: { role: 'SCHOOL_ADMIN' },
        select: { id: true, adminProfile: true, hrRead: true, teaches: true },
        orderBy: { id: 'asc' },
      });
      // Each administrator's profile and HR-läs: what they may change and
      // read, facts about the person, recorded as the role history records
      // them (PEOPLE). The reader's own row is their own.
      await recordRead(tx, 'PEOPLE', found.map((row) => row.id).filter((id) => id !== user.userId), user.channel);
      return found;
    });
    return rows.map((row) => ({ id: row.id, adminProfile: row.adminProfile ?? 'FULL', hrRead: row.hrRead, teaches: row.teaches }));
  }

  /**
   * A person's changes of role, administrator profile and HR-läs, newest
   * first, with the name of whoever made each one (null for a migration or
   * a writer since removed). Every administrator reads it; the table is
   * written by a trigger alone (UserRoleChanges, 20261110090000).
   */
  async roleChanges(id: string, user: AuthenticatedUser): Promise<RoleChangeView[]> {
    return this.prisma.withRls(user, async (tx) => {
      const changes = await tx.userRoleChange.findMany({
        where: { userId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      const actorIds = [...new Set(changes.map((c) => c.actorId).filter((a): a is string => a !== null))];
      const actors = actorIds.length
        ? await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, firstName: true, lastName: true } })
        : [];
      const names = new Map(actors.map((a) => [a.id, `${a.firstName} ${a.lastName}`]));
      // The person's roles and profiles, and who changed them by name: a read
      // of other people's data like the register's (PEOPLE). Nothing to record
      // for a person without history.
      if (changes.length > 0) await recordRead(tx, 'PEOPLE', [id, ...actorIds], user.channel);
      return changes.map((c) => ({
        id: c.id,
        fromRole: c.fromRole,
        toRole: c.toRole,
        fromProfile: c.fromProfile,
        toProfile: c.toProfile,
        fromHrRead: c.fromHrRead,
        toHrRead: c.toHrRead,
        fromTeaches: c.fromTeaches,
        toTeaches: c.toTeaches,
        fromAdultFrom: c.fromAdultFrom ? toDateString(c.fromAdultFrom) : null,
        toAdultFrom: c.toAdultFrom ? toDateString(c.toAdultFrom) : null,
        actorName: c.actorId ? (names.get(c.actorId) ?? null) : null,
        createdAt: c.createdAt.toISOString(),
      }));
    });
  }

  async remove(id: string, user: AuthenticatedUser): Promise<void> {
    let authId: string | null = null;
    try {
      authId = await this.prisma.withRls(user, async (tx) => {
        // The vikarietavla's per-teacher lock before any row lock (the
        // deciders' below): a pass written for this person takes it before
        // their Users row, so taking it after a row lock could wait in a circle.
        await lockTeachers(tx, [id]);
        const target = await tx.user.findUnique({
          where: { id },
          select: { authId: true, invitedAt: true, role: true, adminProfile: true, isActive: true, schoolId: true },
        });
        if (!target) {
          throw new NotFoundException('The requested record does not exist.');
        }
        if (target.role === 'SCHOOL_ADMIN') {
          decides(user);
          if (profileDecides(target.adminProfile) && target.isActive) {
            await keepADecider(tx, target.schoolId, id);
          }
        }
        // A decided lokal timplan names who recorded the decision, and who set
        // its årskurs span after it (20261219090000), and the record keeps both
        // names: LocalTimplans_decidedByUserId_schoolId_fkey and
        // LocalTimplans_gradeSpanSetByUserId_schoolId_fkey are ON DELETE
        // RESTRICT. Asked first so the answer names the plans and the way out,
        // instead of the generic "references a record".
        const decided = await tx.localTimplan.findMany({
          where: { OR: [{ decidedByUserId: id }, { gradeSpanSetByUserId: id }] },
          select: { name: true, decidedByUserId: true, gradeSpanSetByUserId: true },
          orderBy: { name: 'asc' },
        });
        if (decided.length > 0) {
          throw recordedATimplanDecision(
            decided.map((plan) => plan.name),
            decided.some((plan) => plan.gradeSpanSetByUserId === id),
            decided.some((plan) => plan.decidedByUserId === id),
          );
        }
        // Rastvakt i vardagen (20261210090000): a vikarie booked ahead for
        // this person's rastvaktspass. The delete takes the pass, the absence
        // and the decision with it, and the vikarie would stand there unasked;
        // Ångra on the vikarietavla tells them. (The board's per-teacher lock
        // is taken at the top, so a booking made meanwhile is seen here.)
        const booked = await tx.supervisionCover.findFirst({
          where: { absentTeacherId: id, decision: 'SUBSTITUTE', endsAt: { gt: new Date() } },
          select: { date: true },
          orderBy: { date: 'asc' },
        });
        if (booked) {
          throw hasBookedPassCovers(booked.date.toISOString().slice(0, 10));
        }
        // Lokal (20270204091000): the days of an external booking this person registered are bookings in
        // their name, and the key from a booking to its booker is CASCADE like every booking's. A hall let
        // to an association every Tuesday would go free without a word. Refused while a series they
        // registered is still running; the way out is to cancel it, or to have it registered again by a
        // colleague, which is a new series.
        const running = await tx.externalBooking.findFirst({
          where: { registeredById: id, cancelledAt: null, endDate: { gte: todayInZone(await schoolZone(tx)) } },
          select: { endDate: true },
          orderBy: { endDate: 'asc' },
        });
        if (running) throw registeredRunningExternalBookings(running.endDate.toISOString().slice(0, 10));
        // The lessons' teachers that the passes keep (held-passes.ts) are no key: their id leaves them here, and the passes they held as vikarie follow their lessons again.
        const released = await passesHeldByVikaries(tx, target.schoolId, [id]);
        await forgetPersonInPasses(tx, target.schoolId, [id]);
        await tx.user.delete({ where: { id } });
        await followReleasedPasses(tx, released);
        // Somebody who was never contacted has no identity to delete: `authId`
        // is a placeholder uuid written at create time and matching nothing at
        // the provider. Asking it to delete one produced a warning that read
        // like a failure on every removal of an uninvited person, which is most
        // of them while a school is still building its catalog.
        return target.invitedAt === null ? null : target.authId;
      });
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) throw error;
      // A plan decided by this person between the question and the delete.
      const reference = timplanReference(error);
      if (reference) throw recordedATimplanDecision([], reference === 'span', reference === 'decision');
      rethrowPrismaError(error);
    }

    // Best effort: also remove the Supabase identity so the email can be
    // re-invited later. The tenant row is already gone; an orphaned identity
    // grants no data access (RLS finds no Users row). A login another
    // school's row still holds is the person's, and stays (Flera skolor per
    // inloggning); asked after the delete, so any row that holds it counts.
    if (authId && !(await this.loginIsHeldElsewhere(authId, null, user))) {
      try {
        await this.supabaseAdmin.deleteUser(authId);
      } catch {
        this.logger.warn('Failed to delete the Supabase identity for a removed user.');
      }
    }
  }

  /**
   * Massåtgärder: a class or a status (aktiv / inaktiv) set on many pupils at
   * once, all or nothing (src/common/bulk.ts), under update()'s rules for
   * the fields it takes. Pupils only (notAStudent). A pseudonymised pupil is
   * not made active (the same refusal, row by row), the class is a class
   * (asked once), and a move or a status change may give a mentor a leave
   * request (told once, after every row).
   *
   * The rows are read FOR NO KEY UPDATE in id order, as update() reads its
   * one: a role or a class written meanwhile waits, and the rule is judged on
   * what is written. The class they move into is held FOR SHARE before them,
   * in the one order of groups and pupils (src/common/lock-order.ts), so it
   * stays a class of the school until they are in it. A row already in the
   * class and status asked is judged but not written, so it keeps its
   * updatedAt (the SS12000 sync reads a newer one as a local edit) and its
   * class history.
   *
   * Answers ids only, so it reads nobody in the läslogg's sense: update()
   * records its echo of the whole row (PEOPLE), and the register the page
   * reads again afterwards records its own read.
   *
   * A class change or an end takes pupils' planned ones with it (the
   * database's own trigger, 20270508090000). A dry run says for how many:
   * it writes and rolls back, so the count follows that rule and no copy
   * of it.
   *
   * `onlyStillLeft` is for ending those who left (D5): the list they were
   * chosen from may be minutes old, so each is asked again, under the row
   * lock, whether they are still active, in no class and with no start
   * planned. Two administrators with a day each therefore write one day.
   *
   * `leftOn` is the last day at school of every pupil the call ends, as
   * update() takes it for one: refused pupil by pupil where that route refuses
   * it (a dry run too), and written for the whole set in one statement. A
   * pupil already inactive has their date set as the single route sets it.
   */
  async bulkUpdateStudents(
    dto: BulkUpdateStudentsDto,
    user: AuthenticatedUser,
  ): Promise<BulkResult<{ plannedChanges: number; fromRegister?: number }>> {
    assertSomeChange(dto.changes);
    const schoolId = requireSchoolId(user);
    const ids = uniqueIds(dto.ids);
    const { studentGroupId, isActive } = dto.changes;
    const leftOn = dto.changes.leftOn ?? null;
    if (leftOn !== null && isActive !== false) throw leftOnNeedsInactive();
    const dryRun = dto.dryRun === true;
    const data = {
      ...(studentGroupId !== undefined ? { studentGroupId } : {}),
      ...(isActive !== undefined ? { isActive } : {}),
    };
    try {
      return await runBulk(
        bulkTransaction(this.prisma, user),
        dryRun,
        async (tx) => {
          await holdTheSchoolsPeople(tx, schoolId);
          if (studentGroupId) await lockGroups(tx, [studentGroupId], 'SHARE');
          const rows = await tx.$queryRaw<
            Pick<User, 'id' | 'role' | 'studentGroupId' | 'isActive' | 'pseudonymisedAt' | 'ss12000Id'>[]
          >`
            SELECT "id", "role", "studentGroupId", "isActive", "pseudonymisedAt", "ss12000Id"
            FROM "Users"
            WHERE "id" = ANY(${ids}::uuid[])
            ORDER BY "id"
            FOR NO KEY UPDATE
          `;
          const byId = new Map(rows.map((row) => [row.id, row]));
          const refused: BulkRefusal[] = [];
          const judged: typeof rows = [];
          for (const id of ids) {
            const row = byId.get(id);
            if (!row) refused.push(notFound(id));
            else if (row.role !== 'STUDENT') refused.push(notAStudent(id));
            else if (row.pseudonymisedAt && isActive === true) refused.push(refusalOf(id, isPseudonymised())!);
            else judged.push(row);
          }
          const moving = judged.filter(
            (row) =>
              (studentGroupId !== undefined && row.studentGroupId !== studentGroupId) ||
              (isActive !== undefined && row.isActive !== isActive),
          );
          // The pupils the call would move into a class of the next läsår while they are in one this year (placement.ts).
          let held: ReadonlySet<string> = new Set();
          if (studentGroupId && moving.some((row) => row.studentGroupId !== studentGroupId)) {
            // A class the school does not have is the call's 400, as the
            // single route's (the class history's key answers it there), not
            // a refusal of every pupil in turn.
            const home = await tx.studentGroup.findUnique({ where: { id: studentGroupId }, select: { kind: true, academicYearId: true } });
            if (!home) throw new BadRequestException({ message: 'studentGroupId: klassen finns inte i skolan.', code: STUDENT_GROUP_NOT_FOUND });
            if (home.kind !== 'CLASS') throw homeIsNotAClass();
            const years = await readPlacementYears(tx, schoolId);
            const closed = yearRefusal(years, home.academicYearId);
            if (closed) throw closed;
            const arriving = moving.filter((row) => row.studentGroupId !== studentGroupId && row.studentGroupId !== null);
            if (home.academicYearId !== years.activeId && arriving.length > 0) {
              const theirs = await tx.studentGroup.findMany({
                where: { id: { in: [...new Set(arriving.map((row) => row.studentGroupId as string))] } },
                select: { id: true, academicYearId: true },
              });
              const yearOf = new Map(theirs.map((group) => [group.id, group.academicYearId]));
              const kept = arriving.flatMap((row) => {
                const refusal = moveRefusal(years, home.academicYearId, { yearId: yearOf.get(row.studentGroupId as string) ?? null, isActive: row.isActive });
                return refusal ? [refusalOf(row.id, refusal)!] : [];
              });
              refused.push(...kept);
              held = new Set(kept.map((refusal) => refusal.id));
            }
          }
          // A pupil who comes back is asked about the class they keep as about one they are given (placement.ts).
          const staying = moving.filter(
            (row) =>
              isActive === true &&
              !row.isActive &&
              row.studentGroupId !== null &&
              (studentGroupId === undefined || studentGroupId === row.studentGroupId),
          );
          if (staying.length > 0) {
            const theirs = await tx.studentGroup.findMany({
              where: { id: { in: [...new Set(staying.map((row) => row.studentGroupId as string))] } },
              select: { id: true, academicYearId: true },
            });
            const years = await readPlacementYears(tx, schoolId);
            const yearOf = new Map(theirs.map((group) => [group.id, group.academicYearId]));
            const closed = staying.flatMap((row) => {
              const yearId = yearOf.get(row.studentGroupId as string);
              const refusal = yearId === undefined ? null : yearRefusal(years, yearId);
              return refusal ? [refusalOf(row.id, refusal)!] : [];
            });
            refused.push(...closed);
            held = new Set([...held, ...closed.map((refusal) => refusal.id)]);
          }
          if (dto.onlyStillLeft === true) {
            const changed = await noLongerLeft(tx, schoolId, judged);
            refused.push(...changed.map((id) => refusalOf(id, hasLeftNoLonger())!));
            held = new Set([...held, ...changed]);
          }
          let stopsAt: Date | null = null;
          if (leftOn !== null) {
            // A pupil already refused is told why once.
            const judgedDay = await judgeLeftOn(tx, schoolId, leftOn, judged.map((row) => row.id).filter((id) => !held.has(id)));
            stopsAt = judgedDay.stopsAt;
            refused.push(...judgedDay.refused);
            held = new Set([...held, ...judgedDay.refused.map((refusal) => refusal.id)]);
          }
          const writing = moving.map((row) => row.id).filter((id) => !held.has(id));
          const planned =
            dryRun && writing.length > 0
              ? await tx.pupilChange.findMany({ where: { studentId: { in: writing }, doneAt: null }, select: { id: true, studentId: true } })
              : [];
          refused.push(
            ...(await writeAll(
              tx,
              writing,
              (rows) => tx.user.updateMany({ where: { id: { in: rows } }, data }),
              (id) => tx.user.update({ where: { id }, data }),
            )),
          );
          // The periods the update opened (and the ones already open) start at the day named; only when nothing
          // refused, since a day before a return would break the periods' exclusion constraint.
          if (stopsAt !== null && refused.length === 0) {
            await tx.$executeRaw`
              UPDATE "UserDeactivations"
                 SET "startsAt" = LEAST(${stopsAt}::timestamptz, "recordedAt")
               WHERE "userId" = ANY(${judged.map((row) => row.id)}::uuid[]) AND "endsAt" IS NULL
            `;
          }
          if (this.notifications && moving.length > 0 && !dryRun && refused.length === 0) {
            await tellNewMentors(this.notifications, tx, schoolId);
          }
          let lose = 0;
          if (planned.length > 0) {
            const left = await tx.pupilChange.findMany({ where: { id: { in: planned.map((plan) => plan.id) } }, select: { id: true } });
            const kept = new Set(left.map((plan) => plan.id));
            lose = new Set(planned.filter((plan) => !kept.has(plan.id)).map((plan) => plan.studentId)).size;
          }
          const refusedIds = new Set(refused.map((refusal) => refusal.id));
          const done = judged.filter((row) => !refusedIds.has(row.id));
          // For the sentence about the elevregister, where the step that ends graduates has no list of its own.
          const fromRegister = dryRun && dto.onlyStillLeft === true ? done.filter((row) => row.ss12000Id != null).length : 0;
          return {
            done: done.map((row) => row.id),
            refused,
            ...(lose > 0 || fromRegister > 0
              ? { consequences: { plannedChanges: lose, ...(fromRegister > 0 ? { fromRegister } : {}) } }
              : {}),
          };
        },
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
  }

  /**
   * Massåtgärder: many pupils removed at once, all or nothing
   * (src/common/bulk.ts), as remove() removes one: refused where it refuses
   * (a decided timplan names the person, a vikarie is booked for their
   * rastvaktspass — staff's, never a pupil's, but asked of every row as
   * remove() asks), and every row naming them goes with them.
   *
   * THE DRY RUN DELETES NOTHING. It judges the pupils with the real call's
   * checks (judgeStudentRemoval) and counts what goes with them
   * (StudentRemovalConsequences), without a row lock, and commits: the counts
   * are a read of the pupils, recorded in the läslogg. The delete itself
   * removes every mark of every pupil, seconds for 500 pupils over 1.5
   * million marks (half a minute before recordedById had an index,
   * 20261220090000), so a dry run that deleted and rolled back would hold
   * them FOR UPDATE for that long.
   *
   * THE CONFIRMATION BINDS THE COUNTS. The real call carries the dry run's
   * counts back (`expected`) and counts again in its own transaction, after
   * the rows are locked: a kind that grew meanwhile (an absence reported, a
   * guardian linked) refuses the call (`consequencesGrew`), nothing deleted,
   * and the new counts come back as the dry run's do, read and recorded in a
   * transaction of their own, since the refused one is rolled back.
   *
   * The rows are read FOR UPDATE in id order, after the school's people lock
   * (src/common/lock-order.ts): the role is judged on what is deleted, so no
   * row of the call becomes a teacher meanwhile, and two calls over the same
   * pupils queue. remove()'s per-teacher cover lock is not taken: it guards
   * the vikarietavla's passes and absences, and a pupil has none.
   *
   * The logins of the invited go after the commit, as remove()'s does, and
   * after the answer too: a few hundred calls to the identity provider are
   * not held against the request. Each is left when another school's row
   * holds it (Flera skolor per inloggning).
   */
  async bulkRemoveStudents(
    dto: BulkDeleteDto,
    user: AuthenticatedUser,
  ): Promise<BulkResult<StudentRemovalConsequences>> {
    const schoolId = requireSchoolId(user);
    const ids = uniqueIds(dto.ids);
    const transaction = bulkTransaction(this.prisma, user);
    let result: BulkResult<StudentRemovalConsequences>;
    try {
      if (dto.dryRun === true) {
        return await transaction(async (tx) => {
          const rows = await tx.$queryRaw<StudentRemovalRow[]>`
            SELECT "id", "role", "authId", "invitedAt", "ss12000Id"
            FROM "Users"
            WHERE "id" = ANY(${ids}::uuid[])
            ORDER BY "id"
          `;
          const { removable, refused } = await judgeStudentRemoval(tx, ids, rows);
          const done = removable.map((pupil) => pupil.id);
          const consequences = await studentRemovalConsequences(tx, removable);
          if (done.length > 0) await studentRemovalReads(tx, done, user.channel);
          return { applied: false, dryRun: true, done, refused, consequences };
        });
      }
      result = await runBulk<StudentRemovalConsequences>(transaction, false, async (tx) => {
        await holdTheSchoolsPeople(tx, schoolId);
        const rows = await tx.$queryRaw<StudentRemovalRow[]>`
          SELECT "id", "role", "authId", "invitedAt", "ss12000Id"
          FROM "Users"
          WHERE "id" = ANY(${ids}::uuid[])
          ORDER BY "id"
          FOR UPDATE
        `;
        const { removable, refused } = await judgeStudentRemoval(tx, ids, rows);
        if (dto.expected) {
          const consequencesGrew = grownSince(dto.expected, { ...(await studentRemovalConsequences(tx, removable)) });
          if (consequencesGrew.length > 0) {
            return { done: removable.map((pupil) => pupil.id), refused, consequencesGrew };
          }
        }
        // As in `remove`: what the passes keep of a person who had taught before is not left behind.
        await forgetPersonInPasses(tx, schoolId, removable.map((pupil) => pupil.id));
        refused.push(
          ...(await writeAll(
            tx,
            removable.map((pupil) => pupil.id),
            (rows) => tx.user.deleteMany({ where: { id: { in: rows } } }),
            (id) =>
              tx.user.delete({ where: { id } }).catch((error: unknown) => {
                const reference = timplanReference(error);
                if (reference) throw recordedATimplanDecision([], reference === 'span', reference === 'decision');
                throw error;
              }),
          )),
        );
        const logins = removable
          .filter((pupil) => pupil.invitedAt !== null)
          .map((pupil) => pupil.authId);
        if (refused.length === 0 && logins.length > 0) {
          this.prisma.onCommit(tx, () => this.removeLogins(logins, user));
        }
        const refusedIds = new Set(refused.map((refusal) => refusal.id));
        return { done: removable.map((pupil) => pupil.id).filter((id) => !refusedIds.has(id)), refused };
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
    if (!result.consequencesGrew || result.done.length === 0) return result;
    // The new counts are a read of the pupils, and a read is recorded in a
    // transaction that commits: the refused delete's is rolled back, its
    // record with it. Counted after it, of the pupils it would take.
    const consequences = await this.prisma.withRls(user, async (tx) => {
      const pupils = await tx.user.findMany({
        where: { id: { in: result.done } },
        select: { id: true, invitedAt: true, ss12000Id: true },
      });
      const counts = await studentRemovalConsequences(tx, pupils);
      await studentRemovalReads(tx, result.done, user.channel);
      return counts;
    });
    return { ...result, consequences };
  }

  /** The logins a bulk delete left, removed one by one as remove() removes its one; best effort. */
  private async removeLogins(authIds: string[], user: AuthenticatedUser): Promise<void> {
    let failed = 0;
    for (const authId of authIds) {
      if (await this.loginIsHeldElsewhere(authId, null, user)) continue;
      try {
        await this.supabaseAdmin.deleteUser(authId);
      } catch {
        failed += 1;
      }
    }
    if (failed > 0) this.logger.warn(`Failed to delete ${failed} Supabase identities for removed users.`);
  }

  /**
   * Asks the provider for the identity behind an address, minting one for
   * row `id` if needed.
   */
  private async mintIdentity(
    email: string,
    id: string,
  ): Promise<{ authId: string; emailSent: boolean }> {
    try {
      return await this.supabaseAdmin.inviteUser(email, id);
    } catch (error) {
      if (error instanceof InvitationRefused && error.kind === 'RATE_LIMITED') {
        this.logger.warn('Supabase refused an invitation: the project\'s mail limit is spent.'); // no PII in logs
        throw invitationRateLimited();
      }
      this.logger.error('Supabase invite failed.'); // no PII in logs
      throw new ServiceUnavailableException(
        { message: 'Could not send the invitation email. Please try again.', code: INVITATION_EMAIL_FAILED },
      );
    }
  }

  /**
   * Gives a person's login the address their row now has (see invite()).
   *
   * Another login holding that address (`taken`) is not a failure: the
   * invitation then resolves to that login, as it did before logins moved,
   * and invite() deletes the one the row leaves. A login that is gone
   * (`missing`) has nothing to move, and one that is not the row's own
   * (`foreign`) is not moved: the invitation then goes to the new address as
   * it did before.
   */
  private async moveLogin(authId: string, email: string, owner: LoginOwner): Promise<EmailChange> {
    try {
      return await this.supabaseAdmin.changeUserEmail(authId, email, owner);
    } catch {
      this.logger.error('Supabase e-mail change failed.'); // no PII in logs
      throw new ServiceUnavailableException(
        { message: 'Could not send the invitation email. Please try again.', code: INVITATION_EMAIL_FAILED },
      );
    }
  }

  /** Sends the invitation again to a login that has not accepted it. */
  private async resendInvitation(email: string): Promise<void> {
    try {
      await this.supabaseAdmin.resendInvitation(email);
    } catch (error) {
      if (error instanceof InvitationRefused && error.kind === 'RATE_LIMITED') {
        this.logger.warn('Supabase refused an invitation: the project\'s mail limit is spent.'); // no PII in logs
        throw invitationRateLimited();
      }
      this.logger.error('Supabase invite failed.'); // no PII in logs
      throw new ServiceUnavailableException(
        { message: 'Could not send the invitation email. Please try again.', code: INVITATION_EMAIL_FAILED },
      );
    }
  }

  /**
   * Deletes the login a row has just moved off.
   *
   * Not the compensation adoptIdentity() warns against: that would delete the
   * identity a row was about to take. This one the row held until a moment
   * ago, and since `authId` is unique no row holds it now: nothing reaches
   * the school through it. What it still keeps is the old address and any
   * password set on it.
   *
   * Only if it is the row's own: invite() asks only for a login
   * changeUserEmail found to be the row's, and the provider reads it again
   * here. One that is not after all is left and logged as such
   * (warnLeftForeignLogin), and one that cannot be read is left with a line
   * of its own. Whose either is, is the operator's to find out before
   * deleting it.
   *
   * Best effort, as in remove(): the invitation went out and the row is
   * right. The pair logged when the delete itself fails ("was not deleted")
   * is what an operator deletes by hand; both are opaque ids.
   */
  private async deleteLeftLogin(authId: string, owner: LoginOwner): Promise<void> {
    const id = owner.userId;
    try {
      const deletion = await this.supabaseAdmin.deleteOwnedUser(authId, owner);
      if (deletion === 'foreign') this.warnLeftForeignLogin(authId, owner);
    } catch (error) {
      this.logger.warn(
        error instanceof UserLookupError
          ? `The login a re-invited row moved off was left, whose it is not checked [user=${id}] [authId=${authId}]`
          : `The login a re-invited row moved off was not deleted [user=${id}] [authId=${authId}]`,
      );
    }
  }

  /** Logs a login a re-invited row left that is not the row's own. */
  private warnLeftForeignLogin(authId: string, owner: LoginOwner): void {
    this.logger.warn(
      `The login a re-invited row moved off is not the row's own and was left [user=${owner.userId}] [authId=${authId}]`,
    );
  }

  /**
   * Points a row at the identity the provider just handed us.
   *
   * When this write fails the identity stays where it is. Deleting it as
   * compensation would be the wrong instinct twice over: `inviteUser` also
   * answers with identities it did NOT create — an address already known to
   * GoTrue resolves to the existing one, which may well belong to somebody
   * signed in at another school — and even when the identity is ours, the
   * invitation link has already been delivered, so removing it turns a mail
   * the person is holding into a dead end. Left alone, the same link keeps
   * working: a retry re-adopts the identity (GoTrue answers 422 for a known
   * address and SupabaseAdminService looks the id up) and links the row.
   *
   * What we owe instead is a trail. The pair logged below is what reconciles
   * a stranded identity with the row that should be carrying it; both are
   * opaque ids, so nothing about the person reaches the log.
   *
   * The identity may be one another school's row already holds: the person
   * has a login from there (Flera skolor per inloggning). This is the one
   * writer that may give a row such a login. The database refuses every
   * other (trigger Users_a_login_joins_another_school_by_invitation, 23505)
   * unless the transaction names the row in app.login_join, which is set
   * here. `sharedLogin` says whether the login is another row's too.
   *
   * `address` is the one the invitation went to. The row is locked and its address read before the login is put on it: the address of
   * a person who was never invited can be corrected (Personer utan e-postadress), and a correction made while the invitation was on
   * its way would otherwise leave the row with a login minted for the address it replaced, and the mail with whoever owns that one.
   * The correction takes the same lock, so one of them is wholly before the other: the correction after the login is a 409 for an
   * invited person, and the login after the correction is the 409 here.
   */
  private async adoptIdentity(
    id: string,
    authId: string,
    user: AuthenticatedUser,
    address: string | null = null,
  ): Promise<{ row: User; sharedLogin: boolean }> {
    try {
      return await this.prisma.withRls(user, async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.login_join', ${id}, true)`;
        if (address !== null) {
          const [now] = await tx.$queryRaw<Array<{ email: string | null }>>`
            SELECT "email" FROM "Users" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
          // No row is the update's 404 below; a row with another address is the correction that overtook this invitation.
          if (now !== undefined && (now.email ?? '').toLowerCase() !== address.toLowerCase()) throw addressChangedWhileInviting();
        }
        const row = await tx.user.update({
          where: { id },
          data: { authId, invitedAt: new Date() },
        });
        const [held] = await tx.$queryRaw<Array<{ held: boolean }>>`
          SELECT app.login_is_held_elsewhere(${authId}::uuid, ${id}::uuid) AS held`;
        return { row, sharedLogin: held?.held === true };
      });
    } catch (error) {
      this.logger.error(
        `Invitation identity was not linked to its row [user=${id}] [authId=${authId}]`,
      );
      rethrowPrismaError(error);
    }
  }

  /**
   * Whether a row other than `userId` holds the login (app.login_is_held_elsewhere,
   * 20261204090000); with `userId` null, whether any row does. A shared
   * login is the person's: a caller that would delete or move it leaves it
   * instead. Fails safe: a question that cannot be answered counts as held,
   * and a login is left rather than deleted from under another school.
   */
  private async loginIsHeldElsewhere(
    authId: string,
    userId: string | null,
    user: AuthenticatedUser,
  ): Promise<boolean> {
    try {
      const [answer] = await this.prisma.queryWithRls(user, (db) =>
        db.$queryRaw<Array<{ held: boolean }>>`
          SELECT app.login_is_held_elsewhere(${authId}::uuid, ${userId}::uuid) AS held`,
      );
      return answer?.held !== false;
    } catch {
      this.logger.warn(`Could not ask whether a login is shared; it is left [authId=${authId}]`);
      return true;
    }
  }

  /**
   * Drops a row created moments ago for an invitation that never went out.
   *
   * Safe in the way the mirror-image compensation is not: this row is ours, it
   * is seconds old, it carries a placeholder identity and nothing references
   * it yet.
   */
  private async discardUninvitedRow(
    id: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    try {
      await this.prisma.withRls(user, (tx) => tx.user.delete({ where: { id } }));
    } catch {
      // Not worth failing over: a row with a placeholder identity is the
      // ordinary state of somebody a school has added but not yet contacted.
      // The admin still hears about the invitation, which is the real failure.
      this.logger.warn('Could not remove a user row after a failed invitation.');
    }
  }
}

/**
 * The 409 for removing someone a decided timplan names as its decider, or as
 * the one who set its årskurs span after the decision. A decision's who is
 * part of the record; the person is deactivated instead, which keeps the name
 * on the plan and takes every access away.
 */
function recordedATimplanDecision(
  planNames: string[],
  setASpan = false,
  decided = true,
): ConflictException {
  const which =
    planNames.length === 0
      ? 'en beslutad lokal timplan'
      : planNames.length === 1
        ? `den beslutade lokala timplanen ${listNames(planNames)}`
        : `de beslutade lokala timplanerna ${listNames(planNames)}`;
  const what = setASpan
    ? decided
      ? 'beslutet eller årskurspannet för'
      : 'årskurspannet för'
    : 'beslutet om';
  return new ConflictException({
    message:
      `Personen står som den som registrerade ${what} ${which} och kan inte tas bort. ` +
      'Inaktivera kontot i stället; beslutet behåller sitt namn.',
    code: PERSON_RECORDED_TIMPLAN_DECISION,
    params: {
      what: setASpan ? (decided ? 'BOTH' : 'SPAN') : 'DECISION',
      plans: planNames.length === 0 ? 'NONE' : planNames.length === 1 ? 'ONE' : 'MANY',
      names: planNames.map((name) => `"${name}"`).join(', '),
    },
  });
}

/**
 * An address no other person of the school has, in either case (g481-L-4). The key of `Users` is (schoolId, email) and compares bytes, so `Anna@skola.se` and
 * `anna@skola.se` are two rows to it, and a PATCH or a create could give two people one address: the import looks an address up without case (`mode:
 * 'insensitive'`) and then finds two. A mail address is read without case, so the second is refused as the first duplicate is, with the same 409.
 * Asked in the transaction that writes, to say it first and in the school's own sentence; two writes at the same moment can pass it together, and the
 * database's own key (`Users_schoolId_lower_email_key` on (schoolId, lower(email)), 20270406090000, P4) then refuses the second: a unique violation the
 * filter answers as the same 409.
 */
async function assertAddressIsFree(tx: PrismaClient, schoolId: string, email: string, exceptId?: string): Promise<void> {
  const taken = await tx.user.findFirst({
    // `in` and not `equals`: Prisma writes `equals` with mode 'insensitive' as ILIKE, which reads `_` and `%` in the address as wildcards (`anna_berg@x` would find `anna.berg@x`), and `in` as
    // LOWER(email) IN (LOWER($1)), which is what the key (Users_schoolId_lower_email_key) holds and what createUninvitedMany asks.
    where: { schoolId, email: { in: [email], mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw new ConflictException('A record with these values already exists.');
}

/** A day of age within ADULT_DATE_YEARS_BACK and ADULT_DATE_YEARS_AHEAD of today at the school, or a 400 that names the two ends. */
async function assertAdultDateIsPlausible(tx: PrismaClient, schoolId: string, adultFrom: string): Promise<void> {
  const school = await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } });
  const today = todayInZone(school?.timezone ?? 'Europe/Stockholm');
  const around = (years: number): string => {
    const day = new Date(today);
    day.setUTCFullYear(day.getUTCFullYear() + years);
    return day.toISOString().slice(0, 10);
  };
  const earliest = around(-ADULT_DATE_YEARS_BACK);
  const latest = around(ADULT_DATE_YEARS_AHEAD);
  if (adultFrom < earliest || adultFrom > latest) {
    throw new BadRequestException({
      message: `Myndig från ska ligga mellan ${earliest} och ${latest}: dagen eleven fyller 18, inte födelsedagen. En dag som redan har passerat gör eleven myndig direkt.`,
      code: ADULT_DATE_OUT_OF_RANGE,
      params: { earliest, latest },
    });
  }
}

/**
 * The instant a person's time stops counting when their last working day is `dto.leftOn`: the school's midnight
 * after it. Refuses a day that has not happened, a person who is or becomes active, a day before the person was
 * added to Rastra (a last day typed with the wrong year would otherwise take a whole year of payroll from them, and
 * a year 1 is not a date the database can hold), and a day before the person was last made active again (their
 * periods never overlap; the exclusion constraint holds it, this says it first).
 */
async function leftOnInstant(
  tx: PrismaClient,
  current: Pick<User, 'isActive' | 'schoolId'>,
  dto: { isActive: boolean | undefined; leftOn: string },
  id: string,
): Promise<Date> {
  const leftOn = dto.leftOn;
  const staysInactive = dto.isActive === false || (dto.isActive === undefined && !current.isActive);
  if (!staysInactive) throw leftOnNeedsInactive();
  const timezone = await schoolTimezone(tx, current.schoolId);
  assertLeftOnHasBeen(leftOn, timezone);
  const added = await tx.user.findUnique({ where: { id }, select: { createdAt: true } });
  if (added) {
    const first = todayInZone(timezone, added.createdAt).toISOString().slice(0, 10);
    if (leftOn < first) throw leftOnBeforeStart(first);
  }
  const stopsAt = zonedTimeToUtc(addDays(leftOn, 1), '00:00', timezone);
  const returned = await tx.userDeactivation.findFirst({
    where: { userId: id, endsAt: { not: null } },
    orderBy: { endsAt: 'desc' },
    select: { endsAt: true },
  });
  if (returned?.endsAt && stopsAt.getTime() < returned.endsAt.getTime()) {
    throw leftOnBeforeReturn(todayInZone(timezone, returned.endsAt).toISOString().slice(0, 10));
  }
  return stopsAt;
}

const hasLeftNoLonger = (): ConflictException =>
  new ConflictException({
    message: 'Är redan avslutad, har fått en klass eller har en planerad start.',
    code: USER_NO_LONGER_LEFT,
  });

/** Of the pupils judged, those who are no longer active, in no class and with no start still to come (D5). */
async function noLongerLeft(
  tx: PrismaClient,
  schoolId: string,
  judged: readonly { id: string; isActive: boolean; studentGroupId: string | null }[],
): Promise<string[]> {
  const today = todayInZone(await schoolTimezone(tx, schoolId));
  const planned = await tx.pupilChange.findMany({
    where: { studentId: { in: judged.map((row) => row.id) }, ...plannedStartFrom(today) },
    select: { studentId: true },
  });
  const starting = new Set(planned.map((plan) => plan.studentId));
  return judged.filter((row) => !row.isActive || row.studentGroupId !== null || starting.has(row.id)).map((row) => row.id);
}

const leftOnNeedsInactive = (): BadRequestException =>
  new BadRequestException({
    message: 'leftOn: en sista arbetsdag hör till en person som avaktiveras eller redan är avaktiverad.',
    code: USER_LEFT_ON_NEEDS_INACTIVE,
  });

const leftOnBeforeStart = (added: string): BadRequestException =>
  new BadRequestException({
    message: `leftOn: personen lades till i Rastra ${added}, så den sista arbetsdagen kan inte ligga före det.`,
    code: USER_LEFT_ON_BEFORE_START,
    params: { added },
  });

const leftOnBeforeReturn = (returned: string): BadRequestException =>
  new BadRequestException({
    message: `leftOn: personen aktiverades igen ${returned}, så den sista arbetsdagen kan inte ligga före det.`,
    code: USER_LEFT_ON_BEFORE_RETURN,
    params: { returned },
  });

/** The school's own zone, Stockholm when it has none. */
async function schoolTimezone(tx: PrismaClient, schoolId: string): Promise<string> {
  const school = await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } });
  return school?.timezone ?? 'Europe/Stockholm';
}

/** A last day after the school's today is no day yet. */
function assertLeftOnHasBeen(leftOn: string, timezone: string): void {
  const today = todayInZone(timezone).toISOString().slice(0, 10);
  if (leftOn > today) {
    throw new BadRequestException({
      message: `leftOn: den sista arbetsdagen har inte varit (i dag är ${today}). Avaktivera personen när dagen har gått.`,
      code: USER_LEFT_ON_IN_THE_FUTURE,
    });
  }
}

/**
 * leftOnInstant for a set of pupils in two reads: the instant their time stops, and a line for each pupil the single
 * route would refuse the day for (added after it, or made active again after it). A day not yet passed refuses the
 * whole call, since it is the call's and no pupil's.
 */
async function judgeLeftOn(
  tx: PrismaClient,
  schoolId: string,
  leftOn: string,
  ids: string[],
): Promise<{ stopsAt: Date; refused: BulkRefusal[] }> {
  const timezone = await schoolTimezone(tx, schoolId);
  assertLeftOnHasBeen(leftOn, timezone);
  const stopsAt = zonedTimeToUtc(addDays(leftOn, 1), '00:00', timezone);
  const added = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, createdAt: true } });
  const returns = await tx.userDeactivation.findMany({
    where: { userId: { in: ids }, endsAt: { not: null } },
    select: { userId: true, endsAt: true },
  });
  const firstDayOf = new Map(added.map((row) => [row.id, todayInZone(timezone, row.createdAt).toISOString().slice(0, 10)]));
  const returnedAt = new Map<string, Date>();
  for (const row of returns) {
    const latest = returnedAt.get(row.userId);
    if (row.endsAt && (!latest || row.endsAt > latest)) returnedAt.set(row.userId, row.endsAt);
  }
  const refused = ids.flatMap((id) => {
    const first = firstDayOf.get(id);
    const returned = returnedAt.get(id);
    const refusal =
      first !== undefined && leftOn < first
        ? leftOnBeforeStart(first)
        : returned && stopsAt.getTime() < returned.getTime()
          ? leftOnBeforeReturn(todayInZone(timezone, returned).toISOString().slice(0, 10))
          : null;
    return refusal ? [refusalOf(id, refusal)!] : [];
  });
  return { stopsAt, refused };
}

/** The open period of the person starts at `stopsAt`, or when it was recorded if that is earlier. */
async function startPeriodAt(tx: PrismaClient, id: string, stopsAt: Date): Promise<void> {
  const open = await tx.userDeactivation.findFirst({ where: { userId: id, endsAt: null }, select: { recordedAt: true } });
  if (!open) return;
  const startsAt = stopsAt.getTime() < open.recordedAt.getTime() ? stopsAt : open.recordedAt;
  await tx.userDeactivation.updateMany({ where: { userId: id, endsAt: null }, data: { startsAt } });
}

/** Only a pupil or a guardian may have no address (Users_only_a_pupil_or_guardian_has_no_address). */
const mayHaveNoAddress = (role: UserRole): boolean => role === 'STUDENT' || role === 'GUARDIAN';

/** A person `createUninvitedMany` makes: the caller's own id for them, so that the caller can tell which of them the transaction wrote. */
export interface UninvitedPerson {
  id: string;
  role: 'TEACHER' | 'STUDENT';
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  studentGroupId?: string;
}
/** What became of one: written, already there (the address, or another unique key, was the school's), or refused before anything was written, with the error `create` would have thrown. */
export type UninvitedOutcome = { outcome: 'CREATED' } | { outcome: 'KNOWN' } | { outcome: 'REFUSED'; error: unknown };
export const UNINVITED_BATCH = 500;

/** The `code` and flat `params` a refusal carries, for a report's row; nothing for any other error. */
function codedOf(error: unknown): { code?: string; params?: Record<string, string | number> } {
  if (!(error instanceof HttpException)) return {};
  const body = error.getResponse();
  if (typeof body !== 'object' || body === null) return {};
  const { code, params } = body as { code?: unknown; params?: unknown };
  if (typeof code !== 'string') return {};
  const flat = safeParams(params);
  return { code, ...(flat ? { params: flat } : {}) };
}

/** Whether an error is an HttpException carrying this `code`: the bulk invitation counts some refusals and reports the rest. */
function isCoded(error: unknown, code: string): boolean {
  if (!(error instanceof HttpException)) return false;
  const body = error.getResponse();
  return typeof body === 'object' && body !== null && (body as { code?: unknown }).code === code;
}

function addressRequired(role: UserRole): BadRequestException {
  const who = role === 'TEACHER' ? 'En lärare' : role === 'SCHOOL_ADMIN' ? 'En administratör' : 'Personen';
  return new BadRequestException({
    message: `${who} behöver en e-postadress: det är med den som personen bjuds in och loggar in. Bara elever och vårdnadshavare kan läggas upp utan.`,
    code: ADDRESS_REQUIRED,
    params: { role },
  });
}

function invitationRateLimited(): HttpException {
  return new HttpException(
    {
      message:
        'Supabase har inte släppt igenom fler mejl just nu: projektets gräns för mejl i timmen är nådd. Vänta en stund, eller höj gränsen under Authentication → Rate Limits i Supabase, och försök igen. Den som redan fått en inbjudan får ingen ny.',
      code: INVITATION_RATE_LIMITED,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function hasNoAddress(): ConflictException {
  return new ConflictException({
    message:
      'Personen har ingen e-postadress, så det finns ingenstans att skicka inbjudan. Lägg till en adress på personen först. Personen syns i listor, närvaro och schema utan den.',
    code: PERSON_HAS_NO_ADDRESS,
  });
}

function addressChangedWhileInviting(): ConflictException {
  return new ConflictException({
    message:
      'Personens adress ändrades medan inbjudan skickades, så inloggningen sattes inte på personen. Skicka inbjudan igen, till den nya adressen.',
    code: ADDRESS_CHANGED_WHILE_INVITING,
  });
}

function addressOfAnInvitedPerson(): ConflictException {
  return new ConflictException({
    message:
      'Personen är redan inbjuden och har en inloggning med sin adress, så adressen ändras inte härifrån. Ta bort personen och lägg till den igen, eller ändra adressen i skolans personregister om skolan har ett.',
    code: ADDRESS_OF_AN_INVITED_PERSON,
  });
}

/** A pseudonymised person (gallring) stays inactive: update()'s refusal, and the bulk update's per row. */
function isPseudonymised(): ConflictException {
  return new ConflictException({
    message:
      'Personen är pseudonymiserad efter skolans gallringsbeslut och kan inte aktiveras igen. Lägg till personen på nytt.',
    code: USER_IS_PSEUDONYMISED,
  });
}

/**
 * The bulk routes of the register are the pupils' (Massåtgärder). A member
 * of staff carries a post, behörigheter, uppdrag and rastvaktspass, an
 * administrator's row is rektor's to change, and a guardian is linked to
 * pupils: each is changed or removed one at a time, where the row's own
 * refusals are said, and a row of another role in a bulk call is refused.
 */
function notAStudent(id: string): BulkRefusal {
  return {
    id,
    code: NOT_A_STUDENT,
    message: 'Raden är ingen elev. Lärare, administratörer och vårdnadshavare ändras och tas bort en i taget.',
  };
}

/**
 * What goes with a bulk delete of pupils: every key to Users in the
 * catalogue, told for a pupil (STUDENT_KEYS in src/common/removal-inventory.ts).
 * The kinds an administrator needs by name are counted by name; the rest of
 * what an administrator reads is counted in otherRows (goes with them) and
 * otherLinks (stays without them); the pupils' own accounts (notices,
 * settings, devices, calendar feeds), which no administrator reads, are named
 * by the dialog without a number. A delete of one pupil takes the same rows.
 *
 * Each named count is a fact about the pupils in the call, and a call may
 * name one, so a count that reaches the caller records a read of its kind
 * (studentRemovalReads). otherRows and otherLinks are sums over many tables
 * of no one kind, and record none. The logins and the SS12000 link are on
 * the register the page has already read.
 */
export interface StudentRemovalConsequences extends Record<StudentKeyKind, number> {
  /** Invited pupils, whose login is removed too unless another school's row holds it. */
  logins: number;
  /** Pupils linked to the school's SS12000 source, whom its next sync may add again. */
  fromSource: number;
}

/** The läslogg's kinds the named counts are reads of, and what each covers. */
const STUDENT_REMOVAL_READS = [
  'ROSTER', // memberships, class history, the lessons a pupil is named on
  'GUARDIANS', // the guardian links
  'ABSENCE_REPORTS',
  'LEAVE_REQUESTS',
  'ATTENDANCE',
  'TEACHING_TIME', // the pupils' statements of undervisningstid (TimplanStatements)
] as const;

async function studentRemovalConsequences(
  tx: PrismaClient,
  pupils: { id: string; invitedAt: Date | null; ss12000Id: string | null }[],
): Promise<StudentRemovalConsequences> {
  const ids = pupils.map((pupil) => pupil.id);
  return {
    ...(await countByKind(tx, STUDENT_KEYS, ids)),
    logins: pupils.filter((pupil) => pupil.invitedAt !== null).length,
    fromSource: pupils.filter((pupil) => pupil.ss12000Id !== null).length,
  };
}

/** The row a pupil's removal is judged on. */
type StudentRemovalRow = Pick<User, 'id' | 'role' | 'authId' | 'invitedAt' | 'ss12000Id'>;

/**
 * remove()'s refusals, asked of every row at once: not there (or not the
 * caller's), no pupil, a decided timplan names the person, a vikarie is
 * booked for their rastvaktspass. The dry run and the real call judge alike.
 */
async function judgeStudentRemoval(
  tx: PrismaClient,
  ids: readonly string[],
  rows: readonly StudentRemovalRow[],
): Promise<{ removable: StudentRemovalRow[]; refused: BulkRefusal[] }> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const refused: BulkRefusal[] = [];
  const pupils = ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) refused.push(notFound(id));
    else if (row.role !== 'STUDENT') refused.push(notAStudent(id));
    else return [row];
    return [];
  });
  const candidates = pupils.map((pupil) => pupil.id);
  const decided = await tx.localTimplan.findMany({
    where: { OR: [{ decidedByUserId: { in: candidates } }, { gradeSpanSetByUserId: { in: candidates } }] },
    select: { name: true, decidedByUserId: true, gradeSpanSetByUserId: true },
    orderBy: { name: 'asc' },
  });
  const booked = await tx.supervisionCover.findMany({
    where: { absentTeacherId: { in: candidates }, decision: 'SUBSTITUTE', endsAt: { gt: new Date() } },
    select: { absentTeacherId: true, date: true },
    orderBy: { date: 'asc' },
  });
  const removable = pupils.filter((pupil) => {
    const plans = decided.filter(
      (plan) => plan.decidedByUserId === pupil.id || plan.gradeSpanSetByUserId === pupil.id,
    );
    const pass = booked.find((cover) => cover.absentTeacherId === pupil.id);
    const why = plans.length > 0
      ? recordedATimplanDecision(
          plans.map((plan) => plan.name),
          plans.some((plan) => plan.gradeSpanSetByUserId === pupil.id),
          plans.some((plan) => plan.decidedByUserId === pupil.id),
        )
      : pass
        ? hasBookedPassCovers(pass.date.toISOString().slice(0, 10))
        : null;
    if (why) refused.push(refusalOf(pupil.id, why)!);
    return why === null;
  });
  return { removable, refused };
}

/** Records the read the counts are, in a transaction that commits. */
async function studentRemovalReads(
  tx: PrismaClient,
  ids: string[],
  channel: AuthenticatedUser['channel'],
): Promise<void> {
  for (const kind of STUDENT_REMOVAL_READS) await recordRead(tx, kind, ids, channel);
}

/**
 * Undo on the vikarietavla is the one way out that tells the vikarie.
 * Deactivating instead would leave the bookings ahead standing unannounced
 * too (the board then says the pass no longer runs), so it is not offered.
 */
function hasBookedPassCovers(firstDate: string): ConflictException {
  return new ConflictException({
    message:
      `Personens rastvaktspass har en inbokad vikarie framåt, första gången ${firstDate}. ` +
      'Ångra besluten på vikarietavlan först, så att vikarien får veta det.',
    code: 'USER_HAS_BOOKED_PASS_COVERS',
    params: { date: firstDate },
  });
}

/** The school's zone, for "today" in a refusal that compares dates. */
async function schoolZone(tx: PrismaClient): Promise<string> {
  return (await tx.school.findFirst({ select: { timezone: true } }))?.timezone ?? 'Europe/Stockholm';
}

function registeredRunningExternalBookings(lastDate: string): ConflictException {
  return new ConflictException({
    message:
      `Personen har registrerat en extern bokning som pågår till ${lastDate}. ` +
      'Avboka den under Externa bokningar först, eller låt en kollega registrera den på nytt.',
    code: 'EXTERNAL_BOOKINGS_REGISTERED',
    params: { date: lastDate },
  });
}

/**
 * The restrict foreign key from a decided plan to its decider, or to the one who
 * set its årskurs span, as the pg adapter reports it: which of the two refused.
 */
function timplanReference(error: unknown): 'decision' | 'span' | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2003') return null;
  const meta = JSON.stringify(error.meta ?? {});
  if (meta.includes('LocalTimplans_decidedByUserId_schoolId_fkey')) return 'decision';
  if (meta.includes('LocalTimplans_gradeSpanSetByUserId_schoolId_fkey')) return 'span';
  return null;
}

/**
 * Refuses a change that would leave the school with no active rektor or full
 * administrator, who alone can make anybody else one. Every such row is
 * locked first, so two administrators demoting each other at once cannot
 * both pass: the second waits, and then counts the first's change.
 */
async function keepADecider(tx: Prisma.TransactionClient, schoolId: string, leaving: string): Promise<void> {
  const deciders = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Users"
     WHERE "schoolId" = ${schoolId}::uuid AND "role" = 'SCHOOL_ADMIN'
       AND "adminProfile" IN ('FULL', 'REKTOR') AND "isActive"
     ORDER BY "id"
     FOR NO KEY UPDATE
  `;
  if (!deciders.some((row) => row.id !== leaving)) {
    throw new ConflictException({
      message:
        'Skolan behöver minst en aktiv rektor eller fullständig administratör. Ge någon annan den rollen först.',
      code: LAST_DECIDER,
    });
  }
}

export const STUDENT_HOME_GROUP_NOT_A_CLASS = 'STUDENT_HOME_GROUP_NOT_A_CLASS';

/**
 * A pupil's home class (Users.studentGroupId) is a class. A teaching group's
 * pupils are its members (StudentGroupMembers), and the readers say so: the
 * rule of Ersättande grupper keeps a pupil on a teaching group's lessons by
 * membership, and the database's helper, the roster, the family's week and
 * the timplan would otherwise disagree about a pupil whose "home" is a
 * teaching group (20261211090000). And a class of a läsår that takes this
 * pupil (placement.ts). Asked only when the home group is set or changed, so a
 * row written before these checks stays editable.
 *
 * `current` is the person's row before the write, or null for a person who is
 * made by it. Their class's läsår is read only when the answer turns on it.
 *
 * Exported: a planned class change (src/pupil-changes) asks the same.
 */
export async function assertPlaceable(
  tx: PrismaClient,
  schoolId: string,
  groupId: string,
  current: { studentGroupId: string | null; isActive: boolean } | null,
): Promise<void> {
  const group = await tx.studentGroup.findUnique({ where: { id: groupId }, select: { kind: true, academicYearId: true } });
  if (!group) return; // the write's foreign key answers a class the school does not have
  if (group.kind !== 'CLASS') throw homeIsNotAClass();
  const years = await readPlacementYears(tx, schoolId);
  const closed = yearRefusal(years, group.academicYearId);
  if (closed) throw closed;
  if (group.academicYearId === years.activeId || !current?.studentGroupId) return;
  const home = await tx.studentGroup.findUnique({ where: { id: current.studentGroupId }, select: { academicYearId: true } });
  const held = moveRefusal(years, group.academicYearId, { yearId: home?.academicYearId ?? null, isActive: current.isActive });
  if (held) throw held;
}

function homeIsNotAClass(): BadRequestException {
  return new BadRequestException({
    message: "A pupil's home class must be a class. Add the pupil to a teaching group under Medlemmar instead.",
    code: STUDENT_HOME_GROUP_NOT_A_CLASS,
  });
}
