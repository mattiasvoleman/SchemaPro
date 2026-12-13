import { BadRequestException, Injectable } from '@nestjs/common';
import type { TeachingRequirement } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { requireSchoolId } from '../common/utils/request-context';
import { rethrowPrismaError } from '../common/utils/prisma-errors';
import { parseDateString } from '../common/utils/time';
import { readYearBoundsForShare } from './academic-year-bounds';
import {
  SAME_TEACHER_TWICE,
  enforceRequirementWrite,
  sameTeacherTwice,
  touchesStaffing,
} from '../staffing/staffing-enforcement';
import type { StaffingWarning } from '../staffing/staffing-checks';
import { readsHr } from '../staffing/hr-visibility';
import { isMixed } from '../common/lesson-lengths';
import { sharesProblem, type LessonShare, type SharedRow } from '../common/lesson-shares';
import { carryPlacementTeachers, type PostTeachersChange } from '../requirement-placements/placement-teachers';
import { takeBackReleasesAfterHandChange } from '../staffing/engine-release-handover';
import {
  SHARE_SELECT,
  clearShares,
  insertShares,
  lockPostForShares,
  judgedShares,
  sharesOfRequest,
  sharesOfYear,
  sharesRefusal,
  type RequirementShareResponse,
} from './requirement-shares';
import {
  CREATE_DEFAULT_SHAPE,
  assertLessonLengthFitsTheGrid,
  mergeLessonShape,
  touchesLessonShape,
} from './lesson-shape-merge';
import type {
  CreateTeachingRequirementDto,
  UpdateTeachingRequirementDto,
} from './dto/teaching-requirement.dto';
import { DATE_OUTSIDE_ACADEMIC_YEAR, OWN_DISTRIBUTION_REQUIRED, REQUEST_NOT_VALID } from '../common/problems';
import { TEACHER_TWICE_ON_POST } from '../common/kept-sentences';

/**
 * A requirement as the API states it: the two DATE columns as the plain
 * YYYY-MM-DD they are, not as the instant JSON.stringify makes of a `Date`.
 *
 * WHY THE SHAPE IS FIXED HERE AND NOT IN THE CLIENT. The same field reached
 * the web app in two formats. Reading the table through Supabase gives
 * "2027-01-11", because PostgREST renders a DATE as a date; the POST/PATCH
 * response from this service gave "2027-01-11T00:00:00.000Z", because Prisma
 * hands back a `Date` and Nest serializes it as an instant. Two formats for
 * one field, decided by which door the value came through.
 *
 * The midnight instant is not just longer, it is made up: a DATE column has no
 * time of day and no zone, so the Z is a fact nobody stored. Any client that
 * renders it locally reads the previous day west of Greenwich.
 *
 * Normalised on the server rather than in web/lib/queries.ts for two reasons.
 * The instant is invented HERE, so this is where it can stop existing — a
 * client-side normaliser leaves every other consumer (the mobile app, an
 * integration key holder, curl) with the divergence intact. And the web fix
 * would have been a no-op that looked like a fix: useCrudMutations discards
 * the response body and refetches from Supabase, so today's cache never holds
 * an instant at all. The bug is not that the client mishandles the instant; it
 * is that trusting the type (web/lib/types.ts: "YYYY-MM-DD") would break the
 * moment anyone read the response — lib/teaching-hours.ts compares these
 * strings against the year's bounds and parses them with `new Date(v +
 * "T00:00:00")`, which an instant turns into Invalid Date and a whole year of
 * hours into 0 h, and an `<input type="date">` refilled from one shows empty.
 */
export type TeachingRequirementResponse = Omit<
  TeachingRequirement,
  'startDate' | 'endDate' | 'lessonLengths'
> & {
  startDate: string | null;
  endDate: string | null;
  /**
   * Present only on a split row (1 × 80 + 1 × 40 is [80, 40]); a uniform row
   * is answered without the key, byte for byte as before the column existed.
   */
  lessonLengths?: number[];
};

/**
 * A create or PATCH answered back, with what the staffing policy's WARN mode
 * had to say about it: STAFF_TEACHER_NOT_QUALIFIED / STAFF_TEACHER_OVER_TARGET
 * with their params, empty when nothing was found or nothing was asked. A
 * REFUSE never reaches here — it is the 409 the write answered instead.
 */
export type StaffedRequirementResponse = TeachingRequirementResponse & {
  /**
   * Delade lektioner: the row's shares as the write left them, longest
   * first. Present only on a shared row; a row nobody shares is answered
   * without the key, byte for byte as before the table existed.
   */
  shares?: LessonShare[];
  warnings: StaffingWarning[];
};

/** A stored row as the API states it; see TeachingRequirementsService.toResponse. */
export function requirementResponse(row: TeachingRequirement): TeachingRequirementResponse {
  // A uniform row leaves without the list, so every response a school that
  // never splits receives is the one it received before the column existed.
  const { lessonLengths, ...rest } = row;
  return {
    ...rest,
    ...(isMixed(row) ? { lessonLengths } : {}),
    startDate: row.startDate ? row.startDate.toISOString().slice(0, 10) : null,
    endDate: row.endDate ? row.endDate.toISOString().slice(0, 10) : null,
  };
}

@Injectable()
export class TeachingRequirementsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The five referenced ids go in as they arrived, and no ownership check
   * happens here on purpose: the database refuses a reference to another
   * school. `TeachingRequirements` names its year, subject, group and both
   * teachers through composite (id, schoolId) foreign keys, so a row whose
   * `schoolId` is the caller's cannot name anything that is not
   * (20260822130000). RLS could not have done this — PostgreSQL runs
   * referential-integrity checks as the referenced table's owner with row
   * security off, so a foreign key to a row the caller cannot even SELECT
   * still validates.
   *
   * A refused reference surfaces as P2003, which `rethrowPrismaError` maps to
   * "references a record that does not exist" — the same answer the caller
   * would get for an id that never existed, which is what a foreign id is as
   * far as their tenant is concerned.
   *
   * A stated period does read the year first, but only to measure the dates
   * against it (`assertPeriodFitsYear`) — never to decide whether the id was
   * the caller's to name. That answer is still the database's alone. The read
   * takes FOR SHARE on the year, held until the period commits, so a year PATCH
   * cannot narrow the bounds past it in between — see readYearBoundsForShare.
   */
  async create(
    dto: CreateTeachingRequirementDto,
    user: AuthenticatedUser,
  ): Promise<StaffedRequirementResponse> {
    // Needs nothing from the database, so it answers before one is opened.
    this.assertLessonLengthFitsTheGrid(dto.minutesPerLesson);
    for (const minutes of dto.lessonLengths ?? []) this.assertLessonLengthFitsTheGrid(minutes);
    // The row's lessons, over the columns' own defaults: a list makes the
    // scalars, scalars beside it must agree (a coded 400 otherwise).
    const { shape } = mergeLessonShape(CREATE_DEFAULT_SHAPE, dto);
    const schoolId = requireSchoolId(user);
    const startDate = dto.startDate ? parseDateString(dto.startDate) : null;
    const endDate = dto.endDate ? parseDateString(dto.endDate) : null;
    try {
      return await this.prisma.withRls(user, async (tx) => {
        // Only a stated period is worth a round trip. A requirement without one
        // runs the whole year by definition, so there is nothing the year's
        // bounds could contradict.
        if (startDate || endDate) {
          const year = await readYearBoundsForShare(tx, dto.academicYearId);
          this.assertPeriodFitsYear(year, startDate, endDate);
        }

        // The figures the row is written with, defaults filled in ONCE, so
        // the staffing check below judges exactly what the insert writes. It
        // used to be handed the raw DTO: a null that reached it read as 0
        // minutes while the insert wrote `?? 1` lessons or `?? 100` %, and a
        // REFUSE passed a row that put the teacher over.
        const charged = {
          teacherId: dto.teacherId ?? null,
          coTeacherId: dto.coTeacherId ?? null,
          // Stated, like the buffers below, so the row answered back is the
          // row the request described rather than what the default filled in.
          teacherLoadPercent: dto.teacherLoadPercent ?? 100,
          coTeacherLoadPercent: dto.coTeacherLoadPercent ?? 100,
          lessonsPerWeek: shape.lessonsPerWeek,
          minutesPerLesson: shape.minutesPerLesson,
          lessonLengths: shape.lessonLengths,
          recurrence: dto.recurrence ?? 'ALL_WEEKS',
        } as const;
        if (sameTeacherTwice(charged.teacherId, charged.coTeacherId)) {
          throw new BadRequestException({ message: SAME_TEACHER_TWICE, code: TEACHER_TWICE_ON_POST });
        }
        // Delade lektioner: judged against the row as it is about to be
        // written, before anything is (requirement-shares.ts).
        const shares =
          dto.shares !== undefined ? judgedShares(charged, sharesOfRequest(charged, dto.shares)) : [];

        // The staffing policy's two questions, asked of the row as it is about
        // to be written and before it is — see staffing-enforcement.ts. A
        // REFUSE throws here and nothing is written.
        const warnings = await enforceRequirementWrite(tx, {
          viewer: user,
          showsPeriods: readsHr(user),
          schoolId,
          academicYearId: dto.academicYearId,
          requirementId: null,
          subjectId: dto.subjectId,
          studentGroupId: dto.studentGroupId,
          before: null,
          patch: {
            ...charged,
            ...(shares.length > 0 ? { shares } : {}),
            startDate: dto.startDate || null,
            endDate: dto.endDate || null,
          },
        });

        const created = await tx.teachingRequirement.create({
          data: {
            schoolId,
            academicYearId: dto.academicYearId,
            subjectId: dto.subjectId,
            studentGroupId: dto.studentGroupId,
            teacherId: charged.teacherId,
            coTeacherId: charged.coTeacherId,
            teacherLoadPercent: charged.teacherLoadPercent,
            coTeacherLoadPercent: charged.coTeacherLoadPercent,
            lessonsPerWeek: charged.lessonsPerWeek,
            minutesPerLesson: charged.minutesPerLesson,
            // Only a split row names the list; a uniform one leaves it to the
            // column's '{}', so its INSERT is the one it always was.
            ...(isMixed(charged) ? { lessonLengths: charged.lessonLengths } : {}),
            // The pupil buffers, stated here rather than left to the column
            // default for the same reason every other figure above is: the
            // created row is answered back to the caller, and a field the
            // insert omitted comes back from the database rather than from the
            // request. Zero is the school that has not asked for ombyte.
            minutesBefore: dto.minutesBefore ?? 0,
            minutesAfter: dto.minutesAfter ?? 0,
            // Ämnesfördelning: the subject's unless the row says otherwise.
            ...this.distributionWrite(dto, false),
            recurrence: charged.recurrence,
            startDate,
            endDate,
          },
        });
        // After the row, so the trigger finds it (requirement-shares.ts).
        await insertShares(tx, schoolId, created.id, shares);
        return { ...this.toResponse(created), ...(shares.length > 0 ? { shares } : {}), warnings };
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  async update(
    id: string,
    dto: UpdateTeachingRequirementDto,
    user: AuthenticatedUser,
  ): Promise<StaffedRequirementResponse> {
    const startDate = dto.startDate ? parseDateString(dto.startDate) : null;
    const endDate = dto.endDate ? parseDateString(dto.endDate) : null;
    try {
      return await this.prisma.withRls(user, async (tx) => {
        // Needs nothing from the database, so it runs before anything is read
        // — and outside the period's condition, or a PATCH carrying only
        // `minutesPerLesson`, which is the ordinary edit, would skip it.
        this.assertLessonLengthFitsTheGrid(dto.minutesPerLesson);
        for (const minutes of dto.lessonLengths ?? []) this.assertLessonLengthFitsTheGrid(minutes);

        // The period is checked as it will END UP, not as it arrived. A PATCH
        // carrying only `endDate` still has to be measured against the
        // `startDate` already on the row, or half a period escapes the year
        // simply by being moved one field at a time.
        if (dto.startDate !== undefined || dto.endDate !== undefined) {
          const existing = await tx.teachingRequirement.findUnique({
            where: { id },
            select: { academicYearId: true, startDate: true, endDate: true },
          });
          // Nothing to measure against, and nothing to say about it: the
          // update below answers an unknown or foreign id with the 404 it has
          // always answered with.
          if (existing) {
            // The year in a read of its own, locked, for the reason create()
            // gives. The id needs no lock: no PATCH moves a requirement to
            // another year.
            this.assertPeriodFitsYear(
              await readYearBoundsForShare(tx, existing.academicYearId),
              dto.startDate !== undefined ? startDate : existing.startDate,
              dto.endDate !== undefined ? endDate : existing.endDate,
            );
          }
        }

        // The staffing policy's two questions, asked only of a PATCH that can
        // change who teaches the row or what it charges them, and of the row as
        // it will end up. The stored row is read for its year and its teachers;
        // a row RLS hides is left to the update below, which answers 404.
        //
        // The same read carries the row's lesson shape, which a PATCH naming
        // any length field is merged over (lesson-shape-merge.ts): every
        // length field is a staffing field, so no second read is needed. It
        // takes no lock — the import locks Users, then posts, then writes
        // requirements, and a row lock here would invert that order. Two
        // PATCHes racing on one row are last-writer-wins, as for every other
        // field, and the CHECK refuses (23514, a 400) any interleaving that
        // would store a list contradicting its scalars.
        let warnings: StaffingWarning[] = [];
        // The shares this PATCH replaces the stored ones with; null leaves them.
        let sharesWrite: LessonShare[] | null = null;
        // The stored ones, when the staffing read below has them in hand.
        let storedShares: LessonShare[] | null = null;
        // Förlagda poster on a shared post: the post's teachers as stored and as
        // this PATCH leaves them, which its förläggningar follow or refuse
        // (placement-teachers.ts). Null when the PATCH touches no staffing field.
        let teachersChange: PostTeachersChange | null = null;
        // The lead the row has now, when the staffing read has it in hand: a PATCH that leaves it another one is the school choosing a
        // teacher, which takes the post's release back (engine-release-handover.ts). Undefined when nothing was read.
        let leadBefore: string | null | undefined;
        let lengthWrite: Record<string, unknown> = {
          ...(dto.lessonsPerWeek !== undefined ? { lessonsPerWeek: dto.lessonsPerWeek } : {}),
          ...(dto.minutesPerLesson !== undefined ? { minutesPerLesson: dto.minutesPerLesson } : {}),
        };
        if (touchesStaffing(dto)) {
          const stored = await tx.teachingRequirement.findUnique({
            where: { id },
            select: {
              academicYearId: true,
              subjectId: true,
              studentGroupId: true,
              teacherId: true,
              coTeacherId: true,
              lessonsPerWeek: true,
              minutesPerLesson: true,
              lessonLengths: true,
              recurrence: true,
              blockId: true,
              shares: SHARE_SELECT,
            },
          });
          // The shape as the row will end up, and the fields that put it
          // there. A row the read cannot see is merged over nothing: the
          // UPDATE below answers it 404 whatever it carries.
          const resolved = touchesLessonShape(dto)
            ? mergeLessonShape(
                stored ?? {
                  lessonsPerWeek: dto.lessonsPerWeek ?? CREATE_DEFAULT_SHAPE.lessonsPerWeek,
                  minutesPerLesson: dto.minutesPerLesson ?? CREATE_DEFAULT_SHAPE.minutesPerLesson,
                },
                dto,
              )
            : null;
          if (resolved) lengthWrite = resolved.write;
          if (stored) {
            leadBefore = stored.teacherId;
            storedShares = stored.shares ?? [];
            // Delade lektioner, against the row as it will end up: its lead,
            // its medlärare and its lessons after this PATCH. Shares sent are
            // the whole new list; without them the stored ones must still fit
            // — a PATCH taking a lesson away, or making a share's teacher the
            // lead, hears which rule here rather than from the trigger.
            const rowAfter: SharedRow = {
              teacherId: dto.teacherId !== undefined ? dto.teacherId : stored.teacherId,
              coTeacherId: dto.coTeacherId !== undefined ? dto.coTeacherId : stored.coTeacherId,
              ...(resolved
                ? resolved.shape
                : {
                    lessonsPerWeek: stored.lessonsPerWeek,
                    minutesPerLesson: stored.minutesPerLesson,
                    lessonLengths: stored.lessonLengths,
                  }),
            };
            if (dto.shares !== undefined) {
              sharesWrite = judgedShares(rowAfter, sharesOfRequest(rowAfter, dto.shares));
            } else if ((stored.shares ?? []).length > 0) {
              const problem = sharesProblem(rowAfter, stored.shares);
              if (problem !== null) throw sharesRefusal(problem);
            }
            teachersChange = {
              requirementId: id,
              before: {
                teacherId: stored.teacherId,
                lessonsPerWeek: stored.lessonsPerWeek,
                minutesPerLesson: stored.minutesPerLesson,
                lessonLengths: stored.lessonLengths,
                recurrence: stored.recurrence,
                blockId: stored.blockId,
                shares: stored.shares ?? [],
              },
              after: {
                ...rowAfter,
                recurrence: dto.recurrence ?? stored.recurrence,
                blockId: stored.blockId,
                shares: sharesWrite ?? stored.shares ?? [],
              },
            };
            // As the row will end up: a PATCH naming only the co-teacher is
            // measured against the lead already on the row.
            if (
              sameTeacherTwice(
                dto.teacherId !== undefined ? dto.teacherId : stored.teacherId,
                dto.coTeacherId !== undefined ? dto.coTeacherId : stored.coTeacherId,
              )
            ) {
              throw new BadRequestException({ message: SAME_TEACHER_TWICE, code: TEACHER_TWICE_ON_POST });
            }
            warnings = await enforceRequirementWrite(tx, {
              viewer: user,
              showsPeriods: readsHr(user),
              schoolId: requireSchoolId(user),
              academicYearId: stored.academicYearId,
              requirementId: id,
              subjectId: stored.subjectId,
              studentGroupId: stored.studentGroupId,
              before: {
                teacherId: stored.teacherId,
                coTeacherId: stored.coTeacherId,
                shareTeacherIds: (stored.shares ?? []).map((share) => share.teacherId),
              },
              patch: {
                teacherId: dto.teacherId,
                coTeacherId: dto.coTeacherId,
                ...(sharesWrite !== null ? { shares: sharesWrite } : {}),
                // The resolved shape, all three together, so the judge
                // charges exactly what the UPDATE leaves on the row.
                ...(resolved ? resolved.shape : {}),
                teacherLoadPercent: dto.teacherLoadPercent,
                coTeacherLoadPercent: dto.coTeacherLoadPercent,
                recurrence: dto.recurrence,
                ...(dto.startDate !== undefined ? { startDate: dto.startDate || null } : {}),
                ...(dto.endDate !== undefined ? { endDate: dto.endDate || null } : {}),
              },
            });
          }
        }

        // Ämnesfördelning. The row's own flag decides whether numbers may be
        // written at all, so a PATCH that sends numbers without the flag reads
        // it first; the dialog always sends the three together.
        let storedOwn: boolean | null = null;
        if (
          dto.ownDistribution === undefined &&
          (dto.maxLessonsPerDay != null || dto.minDaysBetween != null)
        ) {
          const stored = await tx.teachingRequirement.findUnique({
            where: { id },
            select: { ownDistribution: true },
          });
          storedOwn = stored?.ownDistribution ?? null;
        }
        const distribution = this.distributionWrite(dto, storedOwn);

        // The stored shares go first, the new ones after the row: each
        // statement then meets a pair the trigger accepts (requirement-shares.ts).
        // The row is locked first, at the point in the order the UPDATE below
        // would take it anyway: two PATCHes replacing one row's shares queue,
        // and the second deletes what the first wrote rather than the list it
        // read — never the union of both.
        if (sharesWrite !== null) {
          await lockPostForShares(tx, id);
          await clearShares(tx, id);
        }
        const updated = await tx.teachingRequirement.update({
          where: { id },
          data: {
            ...(dto.teacherId !== undefined ? { teacherId: dto.teacherId } : {}),
            ...(dto.coTeacherId !== undefined
              ? { coTeacherId: dto.coTeacherId }
              : {}),
            ...(dto.teacherLoadPercent !== undefined
              ? { teacherLoadPercent: dto.teacherLoadPercent }
              : {}),
            ...(dto.coTeacherLoadPercent !== undefined
              ? { coTeacherLoadPercent: dto.coTeacherLoadPercent }
              : {}),
            // The length fields resolveLessonShape chose: the scalars sent
            // on a uniform row, as before; nothing on a split row the scalars
            // left as it was; all three when a list was sent or a split row
            // becomes uniform.
            ...lengthWrite,
            ...(dto.minutesBefore !== undefined
              ? { minutesBefore: dto.minutesBefore }
              : {}),
            ...(dto.minutesAfter !== undefined
              ? { minutesAfter: dto.minutesAfter }
              : {}),
            ...distribution,
            ...(dto.recurrence !== undefined
              ? { recurrence: dto.recurrence }
              : {}),
            ...(dto.startDate !== undefined ? { startDate } : {}),
            ...(dto.endDate !== undefined ? { endDate } : {}),
          },
        });
        if (sharesWrite !== null) await insertShares(tx, updated.schoolId, id, sharesWrite);
        // A teacher chosen by hand is the school's choice: a release of the post, made before it, goes (släppt för motorn). The lead only,
        // and only when it changed: a save of the lessons that sends the lead it already has leaves the release alone.
        if (leadBefore !== undefined && dto.teacherId !== undefined && updated.teacherId !== leadBefore) {
          await takeBackReleasesAfterHandChange(tx, {
            schoolId: updated.schoolId,
            academicYearId: updated.academicYearId,
            actorId: user.userId ?? null,
            requirementIds: [id],
          });
        }
        // Förlagda poster on a shared post: after the post and its shares, so
        // the database judges the förläggningar on the post as this PATCH
        // leaves it. Nothing is read for a post that shares nothing.
        if (teachersChange !== null) await carryPlacementTeachers(tx, [teachersChange]);
        // The shares in hand: the ones written, else the ones the staffing
        // read found. A PATCH that touches no staffing field reads none, and
        // answers without the key rather than with a statement of its own
        // (the active year's write path is pinned, projected-rosters.budget).
        const shares = sharesWrite ?? storedShares ?? [];
        return { ...this.toResponse(updated), ...(shares.length > 0 ? { shares } : {}), warnings };
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  /**
   * Delade lektioner: every share of the year's timplansposter, for the
   * Timplansposter dialog and Tjänstefördelning. Planning data like the rows
   * themselves (TeachingRequirements is every staff member's to read), so no
   * Läslogg; through the gateway only, as the table's grants say.
   */
  async listShares(academicYearId: string, user: AuthenticatedUser): Promise<RequirementShareResponse[]> {
    return this.prisma.withRls(user, (tx) => sharesOfYear(tx, academicYearId));
  }

  async remove(id: string, user: AuthenticatedUser): Promise<void> {
    try {
      await this.prisma.withRls(user, (tx) =>
        tx.teachingRequirement.delete({ where: { id } }),
      );
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  /**
   * The ämnesfördelning columns a write leaves on the row.
   *
   * `storedOwn` is the row's flag as it stands: false on a create, the stored
   * value when a PATCH sends numbers without the flag, null when it does not
   * matter. A row that follows its subject carries no numbers (the CHECK
   * _distribution_is_own_or_absent), so switching the flag off clears both,
   * and a number sent to such a row is answered here, naming the fields,
   * rather than by the CHECK as a bare 400 about a constraint.
   */
  private distributionWrite(
    dto: CreateTeachingRequirementDto | UpdateTeachingRequirementDto,
    storedOwn: boolean | null,
  ): Record<string, unknown> {
    const own = dto.ownDistribution ?? storedOwn;
    if (own === false && (dto.maxLessonsPerDay != null || dto.minDaysBetween != null)) {
      throw new BadRequestException({
        message:
          'maxLessonsPerDay och minDaysBetween hör till en timplanspost med egen fördelning: ' +
          'skicka ownDistribution: true med dem, eller ändra ämnets regel.',
        code: OWN_DISTRIBUTION_REQUIRED,
      });
    }
    if (own === false) {
      // A create states the whole row, as it does every other figure; a
      // PATCH switching back to the subject clears what the row carried.
      return { ownDistribution: false, maxLessonsPerDay: null, minDaysBetween: null };
    }
    return {
      ...(dto.ownDistribution !== undefined ? { ownDistribution: dto.ownDistribution } : {}),
      ...(dto.maxLessonsPerDay !== undefined ? { maxLessonsPerDay: dto.maxLessonsPerDay } : {}),
      ...(dto.minDaysBetween !== undefined ? { minDaysBetween: dto.minDaysBetween } : {}),
    };
  }

  /**
   * The row as the API states it — see TeachingRequirementResponse above for
   * why the two dates leave here as strings.
   *
   * `toISOString().slice(0, 10)` rather than a locale format: Prisma reads a
   * DATE column as midnight UTC, so the first ten characters are the stored
   * date itself, whatever the server's timezone. A local formatter would print
   * the previous day for any server west of Greenwich — the exact error this
   * whole change exists to remove, reintroduced one layer down.
   */
  private toResponse(row: TeachingRequirement): TeachingRequirementResponse {
    return requirementResponse(row);
  }

  /**
   * The two things the columns cannot say for themselves.
   *
   * The ordering is a CHECK on the table already, but a CHECK violation
   * arrives as a raw constraint error and leaves as a 500 — true, useless, and
   * not the caller's fault. It is repeated here so the answer names the field.
   *
   * Containment could not have been a CHECK at all: the year's bounds live in
   * another table and a CHECK cannot follow a foreign key, which is why the
   * migration declines to try and points here instead. Without it "vårterminen"
   * can be entered as a window in the wrong year entirely — the row saves, the
   * requirement generates nothing, and the timplan looks complete while the
   * subject is never read.
   *
   * `year` is null when the lookup found nothing, which under RLS means the
   * year is not the caller's. That is deliberately silent: the insert behind
   * this is about to be refused by the same composite foreign key that refuses
   * every other id here (see create()), and answering "outside its year" about
   * a year the caller cannot see would confirm that it exists.
   */
  /**
   * A lesson length the solver can actually lay on its grid.
   *
   * `@Min(15) @Max(240)` on the DTO says the number is plausible; it does not
   * say the engine can express it. The engine turns minutes into whole slots
   * and refuses a remainder, so a 40-minute lesson on the old 15-minute grid
   * was accepted here, stored, and then blew up as an unhandled ValueError the
   * first time somebody pressed "generera" — one service away from the field
   * that caused it, and reported as a 500.
   *
   * The grid is five minutes now, which admits 40 and 50. This guard is for
   * what is left: 37, 41, anything typed by hand that lands between slots. It
   * belongs here rather than only in the DTO because the message should name
   * the nearest lengths that work, and a decorator cannot.
   */
  private assertLessonLengthFitsTheGrid(minutes: number | undefined): void {
    assertLessonLengthFitsTheGrid(minutes);
  }

  private assertPeriodFitsYear(
    year: { startDate: Date; endDate: Date } | null,
    startDate: Date | null,
    endDate: Date | null,
  ): void {
    if (startDate && endDate && endDate < startDate) {
      throw new BadRequestException({ message: 'endDate must not be before startDate.', code: REQUEST_NOT_VALID, params: { reason: 'ENDDATE_MUST_NOT_BE_BEFORE' } });
    }
    if (!year) return;

    const asDate = (value: Date): string => value.toISOString().slice(0, 10);
    for (const [field, value] of [
      ['startDate', startDate],
      ['endDate', endDate],
    ] as const) {
      if (value && (value < year.startDate || value > year.endDate)) {
        throw new BadRequestException({
          message:
            `${field} must fall inside the academic year ` +
            `(${asDate(year.startDate)} to ${asDate(year.endDate)}).`,
          code: DATE_OUTSIDE_ACADEMIC_YEAR,
          params: { field, start: asDate(year.startDate), end: asDate(year.endDate) },
        });
      }
    }
  }
}
