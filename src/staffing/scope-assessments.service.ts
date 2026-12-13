import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { AssignmentScopeAssessment, AssignmentScopeException, Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { recordRead } from '../access-log/access-log';
import { PrismaService } from '../database/prisma.service';
import { requireSchoolId } from '../common/utils/request-context';
import { todayInZone } from '../common/utils/time';
import { rethrowPrismaError } from '../common/utils/prisma-errors';
import { SCOPE_SCHOOL_FORM } from './assignment-scope';
import { readScopeVersions } from './assignment-scope-reader';
import type { UpsertScopeAssessmentDto } from './dto/scope-assessment.dto';
import { mayReadHrOf } from './hr-visibility';
import { lockStaffRow } from './staff-lock';
import { ACADEMIC_YEAR_NOT_FOUND, SCOPE_ABOVE_EDGE, SCOPE_DAY_IN_FUTURE, SCOPE_DAY_OUTSIDE_YEAR } from '../common/problems';
import { SCOPE_ASSESSMENT_EMPTY, SCOPE_DAY_WITHOUT_INITIATIVE, SCOPE_INITIATIVE_WITHOUT_DAY, SCOPE_NOT_IN_FORCE_YEAR, SCOPE_NUMBERING_UNCOVERED } from '../common/kept-sentences';

/**
 * One teacher's assessment for one läsår, as the gateway answers it. `hrHidden` is true when the reader may not read the HR of THIS
 * person (hr-visibility.ts mayReadHrOf): the level, the day and the note are then null, and only the exception kind is left, which is
 * what a warning that was not a refusal has to be able to say.
 */
export interface ScopeAssessmentResponse {
  userId: string;
  academicYearId: string;
  /** The teacher's highest teaching time at full time, hours per läsår; null = none set (the ordinance's edge holds). */
  teachingLevelHours: number | null;
  exceptionKind: AssignmentScopeException | null;
  /** yyyy-mm-dd; set exactly when the exception is OWN_INITIATIVE. */
  ownInitiativeOn: string | null;
  note: string | null;
  /** Set by the database from the session, never by the caller; null when the person was removed. */
  decidedById: string | null;
  decidedAt: string | null;
  hrHidden: boolean;
}

export const SCOPE_EMPTY = 'Bedömningen säger ingenting: ange en egen nivå, ett undantag eller båda. Ta bort bedömningen i stället för att spara den tom.';
export const SCOPE_INITIATIVE_NEEDS_DAY = 'Ett undantag på lärarens eget initiativ (11 § p. 1) anges med dagen läraren tog initiativet.';
export const SCOPE_DAY_NEEDS_INITIATIVE = 'Dagen gäller bara ett undantag på lärarens eget initiativ.';
export const SCOPE_NOT_IN_FORCE = 'Förordningen (SFS 2026:1487) gäller läsår som börjar den 1 juli 2027 eller senare: det här läsåret har ingen omfattning att bedöma.';
export const SCOPE_NUMBERING_NOT_COVERED = 'Förordningen har ännu inga nivåer för det här läsårets årskursnumrering (tioårig grundskola): det finns ingen omfattning att bedöma.';
/** The day a teacher took their own initiative (11 § p. 1) lies in the läsår or at most a year before it: a typo (2072 for 2027) is not a day. */
export const scopeDayOutsideYear = (from: string, to: string): string =>
  `Dagen då läraren tog initiativet ska ligga i läsåret eller högst ett år före det: från ${from} till och med ${to}.`;
/**
 * An exception on the teacher's own initiative (11 § p. 1) is registered AFTER the initiative was taken: the day is the day it was, and a day
 * after the school's today is one that has not come (the review of #413, U-2). Until then the bound was the läsår's last day, so a day
 * that was a month away was kept, and read on the card as something that had happened. `today` is the school's own day.
 */
export const scopeDayInFuture = (today: string): string =>
  `Dagen då läraren tog initiativet kan inte ligga efter i dag (${today}): undantaget registreras när initiativet har tagits.`;
export const scopeAboveEdge = (edge: number): string =>
  `Nivån kan inte vara över förordningens högsta nivå, ${edge} timmar vid heltid (SFS 2026:1487 3 §). Rektorn väljer en nivå inom spannet eller under det.`;

const day = (value: Date): string => value.toISOString().slice(0, 10);

/** The same calendar day a year earlier, as yyyy-mm-dd (UTC: a @db.Date is midnight UTC). */
const yearBefore = (value: Date): string => {
  const earlier = new Date(value.getTime());
  earlier.setUTCFullYear(earlier.getUTCFullYear() - 1);
  return day(earlier);
};

/**
 * The läsår's days and numbering, read FOR SHARE as every other service reads a date-bound value (readYearBoundsForShare): a PATCH of the
 * year that moves its start across a lydelse's day waits for this write, or is waited for, so a level is never judged against a lydelse
 * the year has just left (review of #410, L-6). One statement, with the numbering beside the days.
 */
async function readYearForShare(
  tx: Prisma.TransactionClient,
  academicYearId: string,
): Promise<{ startDate: Date; endDate: Date; gradeNumbering: string } | null> {
  const [year] = await tx.$queryRaw<{ startDate: Date; endDate: Date; gradeNumbering: string }[]>`
    SELECT "startDate", "endDate", "gradeNumbering"
    FROM "AcademicYears"
    WHERE "id" = ${academicYearId}::uuid
    FOR SHARE
  `;
  return year ?? null;
}

export function toScopeAssessmentResponse(row: AssignmentScopeAssessment): ScopeAssessmentResponse {
  return {
    userId: row.userId,
    academicYearId: row.academicYearId,
    teachingLevelHours: row.teachingLevelHours,
    exceptionKind: row.exceptionKind,
    ownInitiativeOn: row.ownInitiativeOn === null ? null : day(row.ownInitiativeOn),
    note: row.note,
    decidedById: row.decidedById,
    decidedAt: row.decidedAt.toISOString(),
    hrHidden: false,
  };
}

/** The same row for a reader who may not read this person's HR: the exception kind stays, everything that is about the person goes. */
export function hideScopeAssessment(row: ScopeAssessmentResponse): ScopeAssessmentResponse {
  return { ...row, teachingLevelHours: null, ownInitiativeOn: null, note: null, decidedById: null, decidedAt: null, hrHidden: true };
}

/**
 * Rektorns bedömning av lärarens omfattning och undantag enligt 11 § (R1, del G).
 *
 * WHO WRITES AND WHO READS are the table's arms and the controller's roles, said twice on purpose (hr-visibility.ts has the reason):
 * the administrators read, whoever decides writes, and a teacher reads their own row through Min tjänst's report and not here.
 *
 * A LEVEL IS HELD TO THE ORDINANCE'S EDGE, read from the lydelse that holds on the year's first day, so that a new lydelse (a row in
 * the reference data) moves the bound without a migration. The edge is the highest upper edge of any band of the lydelse in the year's
 * numbering: a teacher's stage decides which edge is theirs, and a teacher with no teaching yet has none, so the service cannot hold a
 * level to a stage it does not know. The report reads a level above the teacher's own edge as the edge (assignment-scope.ts).
 *
 * THE DAY OF AN OWN INITIATIVE lies in the läsår or at most a year before it, and not after the school's today: it is the day the teacher took
 * the initiative, and nothing is registered before it was taken.
 *
 * A YEAR THE ORDINANCE DOES NOT REACH has nothing to assess. It is refused, so that no level is written that would one day be read
 * against a lydelse it was never judged against: every läsår that begins before 2027-07-01, and the ten-year numbering until the
 * ordinance has bands for it.
 */
@Injectable()
export class ScopeAssessmentsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(academicYearId: string, user: AuthenticatedUser): Promise<ScopeAssessmentResponse[]> {
    requireSchoolId(user);
    const rows = await this.prisma.withRls(user, async (tx) => {
      // A year that is not the school's (or does not exist) is answered as the write answers it, 404, and not as a year without
      // assessments: row security gives such a year no rows, and a page cannot tell "none yet" from "the wrong year" by an empty list
      // (review of #410, L-3).
      const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { id: true } });
      if (!year) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
      const found = await tx.assignmentScopeAssessment.findMany({ where: { academicYearId }, orderBy: { userId: 'asc' } });
      // The level, the day, the note and who decided are about each person in the list: EMPLOYMENT in the läslogg, as the posts' list
      // and the load report write it, in the read's own transaction (the reader's own row is left out by the function). Recorded
      // whether or not the reader may read this person's HR, as the posts' list records it: what was asked is what is logged.
      await recordRead(tx, 'EMPLOYMENT', found.map((row) => row.userId), user.channel);
      return found;
    });
    return rows.map((row) => {
      const response = toScopeAssessmentResponse(row);
      return mayReadHrOf(user, row.userId) ? response : hideScopeAssessment(response);
    });
  }

  /** Write (or rewrite) one teacher's assessment for one year. The whole row is replaced, every time. */
  async upsert(userId: string, academicYearId: string, dto: UpsertScopeAssessmentDto, user: AuthenticatedUser): Promise<ScopeAssessmentResponse> {
    const schoolId = requireSchoolId(user);
    const level = dto.teachingLevelHours ?? null;
    const exceptionKind = dto.exceptionKind ?? null;
    const ownInitiativeOn = dto.ownInitiativeOn ?? null;
    if (level === null && exceptionKind === null) throw new BadRequestException({ message: SCOPE_EMPTY, code: SCOPE_ASSESSMENT_EMPTY });
    if (exceptionKind === 'OWN_INITIATIVE' && ownInitiativeOn === null) throw new BadRequestException({ message: SCOPE_INITIATIVE_NEEDS_DAY, code: SCOPE_INITIATIVE_WITHOUT_DAY });
    if (exceptionKind !== 'OWN_INITIATIVE' && ownInitiativeOn !== null) throw new BadRequestException({ message: SCOPE_DAY_NEEDS_INITIATIVE, code: SCOPE_DAY_WITHOUT_INITIATIVE });
    const data = {
      teachingLevelHours: level,
      exceptionKind,
      ownInitiativeOn: ownInitiativeOn === null ? null : new Date(`${ownInitiativeOn}T00:00:00.000Z`),
      note: dto.note ?? null,
    };

    try {
      return await this.prisma.withRls(user, async (tx) => {
        // The person is a teacher (or a teaching administrator), read under the lock every staffing write takes, so a demotion to
        // pupil cannot interleave with this write.
        await lockStaffRow(tx, userId, 'bedömning');
        const year = await readYearForShare(tx, academicYearId);
        if (!year) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
        const [version] = await readScopeVersions(tx, day(year.startDate));
        if (!version) throw new BadRequestException({ message: SCOPE_NOT_IN_FORCE, code: SCOPE_NOT_IN_FORCE_YEAR });
        const edges = version.bands
          .filter((band) => band.schoolForm === SCOPE_SCHOOL_FORM && band.gradeNumbering === year.gradeNumbering)
          .map((band) => band.teachingHoursHigh);
        if (edges.length === 0) throw new BadRequestException({ message: SCOPE_NUMBERING_NOT_COVERED, code: SCOPE_NUMBERING_UNCOVERED });
        const edge = Math.max(...edges);
        if (level !== null && level > edge) throw new BadRequestException({ message: scopeAboveEdge(edge), code: SCOPE_ABOVE_EDGE, params: { edge } });
        if (ownInitiativeOn !== null) {
          const from = yearBefore(year.startDate);
          const to = day(year.endDate);
          if (ownInitiativeOn < from || ownInitiativeOn > to) throw new BadRequestException({ message: scopeDayOutsideYear(from, to), code: SCOPE_DAY_OUTSIDE_YEAR, params: { from, to } });
          // The school's own day, from its own zone (a rektor who registers at half past midnight on the 2nd is on the 2nd in Sweden and on the
          // 1st in UTC). Asked only when there is a day to ask of, so a level alone costs no read.
          const school = await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } });
          const today = day(todayInZone(school?.timezone ?? 'Europe/Stockholm'));
          if (ownInitiativeOn > today) throw new BadRequestException({ message: scopeDayInFuture(today), code: SCOPE_DAY_IN_FUTURE, params: { today } });
        }
        const saved = await tx.assignmentScopeAssessment.upsert({
          where: { schoolId_userId_academicYearId: { schoolId, userId, academicYearId } },
          create: { schoolId, userId, academicYearId, ...data },
          update: data,
        });
        const answer = toScopeAssessmentResponse(saved);
        // Only one who decides writes, and every decider reads HR; masked all the same, so the answer can never say more than the
        // list would to the same reader.
        return mayReadHrOf(user, userId) ? answer : hideScopeAssessment(answer);
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  /** Take one teacher's assessment for one year away: the ordinance's own edge holds again, and no exception is registered. */
  async remove(userId: string, academicYearId: string, user: AuthenticatedUser): Promise<void> {
    const schoolId = requireSchoolId(user);
    try {
      await this.prisma.withRls(user, (tx) =>
        tx.assignmentScopeAssessment.delete({ where: { schoolId_userId_academicYearId: { schoolId, userId, academicYearId } } }),
      );
    } catch (error) {
      rethrowPrismaError(error);
    }
  }
}
