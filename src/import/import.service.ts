import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { LOCAL_TIMPLAN_MAX_ENTRIES } from '../timplan/dto/local-timplan.dto';
import {
  Prisma,
  type LessonRecurrence,
  type PrismaClient,
  type TeacherContractKind,
} from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { assertAdministratorMay } from '../auth/roles.guard';
import { PrismaService } from '../database/prisma.service';
import { requireSchoolId } from '../common/utils/request-context';
import { holdPupils, holdTheSchoolsPeople, lockGroups } from '../common/lock-order';
import { decidedTimplanConflict, rethrowPrismaError } from '../common/utils/prisma-errors';
import { parseDateString, todayInZone } from '../common/utils/time';
import { readYearBoundsForShare } from '../resources/academic-year-bounds';
import { plannedStartFrom } from '../users/placement';
import {
  CREATE_DEFAULT_SHAPE,
  LESSON_LENGTHS_TOO_MANY_KINDS,
  isLessonShapeProblem,
  resolveLessonShape,
} from '../resources/lesson-shape-merge';
import { canonicalShape, isMixed } from '../common/lesson-lengths';
import { sharesProblem } from '../common/lesson-shares';
import { SLOT_MINUTES, fitsTheGrid } from '../common/solver-grid';
import {
  normalizeNationalCode,
  unknownNationalCodeMessage,
} from '../resources/national-codes';
import { UNINVITED_BATCH, UsersService, type UninvitedOutcome, type UninvitedPerson } from '../users/users.service';
import { tellNewMentors } from '../family/leave-notices';
import { NotificationsService } from '../notifications/notifications.service';
import {
  RequirementImportChecks,
  SAME_TEACHER_TWICE_IN_FILE,
  SHARES_DO_NOT_FIT_IN_FILE,
  sameTeacherTwice,
} from '../staffing/staffing-enforcement';
import { takeBackReleasesAfterHandChange } from '../staffing/engine-release-handover';
import { staffingSentence } from '../staffing/staffing-checks';
import {
  followOfChanges,
  judgePlacementTeachersNow,
  moveTeachers,
  placementFollowSentence,
  placementsOfPosts,
} from '../requirement-placements/placement-teachers';
import { createRequirements, updateRequirements, type CreatedRequirement, type UpdatedRequirement } from './requirement-writes';
import { errorLabel, rowRefusalText } from './row-refusal';
import type {
  ImportGroupsDto,
  ImportGuardiansDto,
  ImportMembershipsDto,
  ImportReport,
  ImportWarning,
  ImportRequirementsDto,
  ImportRoomTypesDto,
  ImportRoomsDto,
  ImportSubjectsDto,
  ImportStudentsDto,
  ImportTeacherDutiesDto,
  ImportTeacherQualificationsDto,
  ImportTeacherRowDto,
  ImportTeachersDto,
  ImportTimplanDto,
} from './dto/import.dto';
import { dutyIdentity } from '../staffing/duty-identity';
import { readsHr } from '../staffing/hr-visibility';
import { teacherWhere, teacherWhereAnd } from '../staffing/teaching-staff';
import { IMPORT_TIMPLAN_TOO_LARGE, LOCAL_TIMPLAN_NOT_FOUND } from '../common/problems';
import { IMPORT_ROW_NUMBERS_MISMATCH } from '../common/kept-sentences';
import { createBreather } from '../common/breather';
import { refuseWhileHandoverRuns } from '../teacher-handover/teacher-handover.running';

/**
 * Everything a timplan row states about a requirement — that is, every column
 * except the two that identify it (group and subject). Named because it is
 * written twice: once as the data of a create or an update, once as the thing
 * an existing row is compared against to decide updated-versus-skipped.
 */
/**
 * What a timplan row is worth writing.
 *
 * The two sizing fields are always written — every file must carry them. The
 * other nine are written only when the FILE had that column, so the type makes
 * them optional and `requirementIsUnchanged` compares only what is there.
 */
type RequirementValues = {
  teacherId?: string | null;
  coTeacherId?: string | null;
  /** What each teacher is charged, 0..200 %; 100 when nobody wrote one. */
  teacherLoadPercent?: number;
  coTeacherLoadPercent?: number;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  /**
   * Lektionslängder, written only when the file had the column or when a
   * stored split becomes uniform ([]): see the shape resolution in the row
   * loop. A file without the column never names it, so a school that never
   * splits writes the rows it always wrote.
   */
  lessonLengths?: number[];
  /** The pupils' ombyte and dusch, outside the lesson; 0 when nobody wrote one. */
  minutesBefore?: number;
  minutesAfter?: number;
  recurrence?: LessonRecurrence;
  startDate?: Date | null;
  endDate?: Date | null;
};

/** A stored row, which always has every field. */
type StoredRequirementValues = Required<RequirementValues>;

/**
 * What a parallel block's members must share (migration 20261024090000): the
 * lessons and the weeks. A row's shape after a write is its stored shape with
 * the write's fields over it.
 */
interface BlockShape {
  lessonsPerWeek: number;
  minutesPerLesson: number;
  lessonLengths: number[];
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
}

const shapeAfter = (
  stored: Pick<StoredRequirementValues, keyof BlockShape>,
  values: Partial<RequirementValues> = {},
): BlockShape => ({
  lessonsPerWeek: values.lessonsPerWeek ?? stored.lessonsPerWeek,
  minutesPerLesson: values.minutesPerLesson ?? stored.minutesPerLesson,
  lessonLengths: values.lessonLengths ?? stored.lessonLengths ?? [],
  recurrence: values.recurrence ?? stored.recurrence,
  startDate: 'startDate' in values ? (values.startDate ?? null) : stored.startDate,
  endDate: 'endDate' in values ? (values.endDate ?? null) : stored.endDate,
});

/** The lessons of a shape: what a block on another's times shares with it (20261213090000). */
const sameLessons = (a: BlockShape, b: BlockShape): boolean =>
  a.lessonsPerWeek === b.lessonsPerWeek &&
  a.minutesPerLesson === b.minutesPerLesson &&
  a.lessonLengths.length === b.lessonLengths.length &&
  a.lessonLengths.every((minutes, i) => minutes === b.lessonLengths[i]);

const sameBlockShape = (a: BlockShape, b: BlockShape): boolean =>
  sameLessons(a, b) &&
  a.recurrence === b.recurrence &&
  (a.startDate?.getTime() ?? null) === (b.startDate?.getTime() ?? null) &&
  (a.endDate?.getTime() ?? null) === (b.endDate?.getTime() ?? null);

/** File rows as a message names them: "rad 3", "raderna 3 och 5", "raderna 2, 3 och 5". */
const swedishRows = (rows: readonly number[]): string =>
  rows.length === 1 ? `rad ${rows[0]}` : `raderna ${rows.slice(0, -1).join(', ')} och ${rows[rows.length - 1]}`;

/** The warning a pupil created without a class carries (importStudents). */
export const STUDENT_WITHOUT_CLASS = 'IMPORT_STUDENT_WITHOUT_CLASS';

/** The warning a pupil created without an e-mail address carries (importStudents; Personer utan e-postadress). */
export const STUDENT_WITHOUT_ADDRESS = 'IMPORT_STUDENT_WITHOUT_ADDRESS';

/** A person of a file that was judged new and waits to be written: the row they came from, the index the report counts them under, and the person as `createUninvitedMany` takes them. */
interface PersonToWrite {
  /** How many errors the judging had given when this row was queued: a refusal at the write goes in after them and before the errors of the rows after it. */
  errorsBefore: number;
  rowNumber: number;
  index: number;
  address: string | null;
  person: UninvitedPerson;
}

/** The two address columns of vardnadshavare.csv, as the template spells them, for the sentences about a cell. */
const GUARDIAN_FILE_GUARDIAN_COLUMN = 'epost';
const GUARDIAN_FILE_PUPIL_COLUMN = 'elev_epost';

/** A person the guardian file names by an address. */
type GuardianFileHolder = { id: string; role: string; isActive: boolean };

const ROLE_WORD: Record<string, string> = {
  STUDENT: 'en elev',
  TEACHER: 'en lärare',
  SCHOOL_ADMIN: 'en administratör',
  GUARDIAN: 'en vårdnadshavare',
};

/**
 * Person ids by address in lower case, for the people who have one. A teacher always does; a pupil or a guardian may have none
 * (Personer utan e-postadress), and a file that names people by address cannot name them.
 */
const idsByAddress = (people: ReadonlyArray<{ id: string; email: string | null }>): Map<string, string> =>
  new Map(people.flatMap((person) => (person.email === null ? [] : [[person.email.toLowerCase(), person.id] as const])));

const noPupilWith = (address: string): string =>
  `Kolumnen "${GUARDIAN_FILE_PUPIL_COLUMN}": ingen elev har e-postadressen "${address}". Eleven måste finnas i skolan och vara aktiv. Importera eleverna först, eller rätta adressen.`;

/**
 * Who a guardian file's address names, judged for the role the column wants:
 * the person, a sentence saying why not, or null when nobody holds it (a
 * guardian the file makes; for a pupil the caller says so). The address is
 * matched without regard to case, so two people can hold it.
 */
function guardianFileHolder(
  held: GuardianFileHolder[] | undefined,
  column: string,
  address: string,
  role: 'STUDENT' | 'GUARDIAN',
): { id: string } | { problem: string } | null {
  if (held === undefined) return null;
  if (held.length > 1) {
    return {
      problem: `Kolumnen "${column}": e-postadressen "${address}" finns på mer än en person i skolan, så det går inte att avgöra vem som avses. Rätta det under Personer.`,
    };
  }
  const person = held[0]!;
  if (person.role !== role) {
    return {
      problem: `Kolumnen "${column}": "${address}" tillhör ${ROLE_WORD[person.role] ?? 'en annan person'}, inte ${ROLE_WORD[role]}. ${
        role === 'STUDENT'
          ? 'Skriv elevens egen e-postadress.'
          : 'En person har en roll i skolan, så vårdnadshavaren behöver en egen adress.'
      }`,
    };
  }
  if (!person.isActive) {
    return {
      problem: `Kolumnen "${column}": ${role === 'STUDENT' ? 'eleven' : 'vårdnadshavaren'} med e-postadressen "${address}" är inte aktiv. Aktivera personen under Personer, eller ta bort raden.`,
    };
  }
  return { id: person.id };
}

/** A row's 1-based position in the posted `rows`, as the row the file has it on. */
type FileRow = (position: number) => number;

/**
 * The file's row numbers when the browser posted them (ImportFileRowsDto),
 * else the position. Every method below counts in positions, as it always
 * did, and says the file's number wherever a row is named: in `row`, by
 * inFileRows at the end, and in a sentence about another row ("står redan på
 * rad 3") through this function, so that both name the line in Excel.
 */
function fileRows(dto: { rows: readonly unknown[]; rowNumbers?: number[] }): FileRow {
  const lines = dto.rowNumbers;
  if (lines === undefined || lines === null) return (position) => position;
  if (lines.length !== dto.rows.length) {
    throw new BadRequestException({ message: 'rowNumbers: ett radnummer per rad i rows.', code: IMPORT_ROW_NUMBERS_MISMATCH });
  }
  return (position) => lines[position - 1] ?? position;
}

/** The report with each row named as the file has it, the errors in file order. */
function inFileRows(report: ImportReport, line: FileRow): ImportReport {
  report.errors = report.errors.map((error) => ({ ...error, row: line(error.row) })).sort((a, b) => a.row - b.row);
  if (report.warnings) report.warnings = report.warnings.map((warning) => ({ ...warning, row: line(warning.row) }));
  return report;
}

/** A stored post as the held rows are judged against it. */
type StoredBlockRow = Pick<StoredRequirementValues, keyof BlockShape> & { id: string; blockId: string | null };

/** A file row that changes a block member's lessons or weeks, held to the end. */
interface HeldBlockRow {
  rowNumber: number;
  current: StoredBlockRow;
  values: RequirementValues;
}

/**
 * The held rows of the file's blocks, judged and written: the requirements
 * import's last step (see importRequirements).
 *
 * Each block's members, as the file leaves them, have one shape, or every held
 * row of the block is a row error naming it and nothing of it is written.
 *
 * A BLOCK ON ANOTHER'S TIMES AND THAT BLOCK ARE ONE UNIT (a term split's two
 * periods, TeachingBlocks."sameTimesAsBlockId"). The trigger holds a post
 * whose lessons change to the other block's posts as its statement leaves
 * them (20261213090000), so a file changing both halves' hemkunskap, written a
 * block at a time, would be refused at the first block — and the refusal is
 * the whole file's 409, not a row's. So when a written row changes its
 * lessons, every post of the unit must have them as the file leaves it, or
 * every held row of the unit that would be written is a row error naming the
 * blocks (a row leaving its own lessons as they are, its weeks changed, is
 * told which rows change them); and the unit's lessons are written in ONE
 * statement, before each block's whole shape (its weeks among it) in one
 * statement per block as before. A unit that changes only weeks writes as a block on its own always
 * did: the weeks of the two periods differ by design.
 */
async function writeHeldBlocks(
  tx: PrismaClient,
  report: ImportReport & { updated: number },
  existing: readonly StoredBlockRow[],
  heldForBlock: ReadonlyMap<string, readonly HeldBlockRow[]>,
  academicYearId: string,
  line: FileRow,
): Promise<void> {
  const blocks = await tx.teachingBlock.findMany({
    where: { academicYearId },
    select: { id: true, name: true, sameTimesAsBlockId: true },
  });
  const nameOf = new Map(blocks.map((block) => [block.id, block.name]));
  const linked = new Map<string, string[]>();
  for (const block of blocks) {
    const other = block.sameTimesAsBlockId;
    if (other === null) continue;
    linked.set(block.id, [...(linked.get(block.id) ?? []), other]);
    linked.set(other, [...(linked.get(other) ?? []), block.id]);
  }
  // Each held block with every block linked to it, in file order.
  const units: string[][] = [];
  const placed = new Set<string>();
  for (const blockId of heldForBlock.keys()) {
    if (placed.has(blockId)) continue;
    const unit = [blockId];
    for (let i = 0; i < unit.length; i += 1) {
      for (const next of linked.get(unit[i]!) ?? []) if (!unit.includes(next)) unit.push(next);
    }
    for (const id of unit) placed.add(id);
    units.push(unit);
  }

  for (const unit of units) {
    // Every post of the unit as the file leaves it; a block the file divides
    // stays as it stands.
    const after = new Map<string, BlockShape>();
    const written: string[] = [];
    for (const blockId of unit) {
      const held = heldForBlock.get(blockId) ?? [];
      const target = new Map(held.map((entry) => [entry.current.id, shapeAfter(entry.current, entry.values)]));
      const rows = existing.filter((row) => row.blockId === blockId);
      const shapes = rows.map((row) => target.get(row.id) ?? shapeAfter(row));
      const whole = shapes.every((shape) => sameBlockShape(shape, shapes[0]!));
      if (held.length > 0 && !whole) {
        for (const entry of held) {
          report.errors.push({
            row: entry.rowNumber,
            message:
              `Raden ligger i blocket "${nameOf.get(blockId) ?? ''}", vars timplansposter läggs på samma tider och ` +
              'måste ha samma antal lektioner, samma längder och samma veckor. Ändra alla blockets rader ' +
              'likadant i filen, eller ändra hela blockets lektioner med Ändra lektioner under Block på Timplansposter.',
          });
        }
      }
      const writes = held.length > 0 && whole;
      rows.forEach((row, index) => after.set(row.id, writes ? shapes[index]! : shapeAfter(row)));
      if (writes) written.push(blockId);
    }

    const writtenRows = written.flatMap((blockId) => heldForBlock.get(blockId) ?? []);
    const changesLessons = (entry: HeldBlockRow) => !sameLessons(after.get(entry.current.id)!, shapeAfter(entry.current));
    if (unit.length > 1 && writtenRows.some(changesLessons)) {
      const posts = existing.filter((row) => row.blockId !== null && unit.includes(row.blockId));
      const lessons = after.get(writtenRows[0]!.current.id)!;
      if (!posts.every((row) => sameLessons(after.get(row.id)!, lessons))) {
        // A row that leaves its lessons as they are (a period's weeks, say)
        // is right on its own and is refused only with the unit; it is told
        // which rows change the lessons, not that it must change its own.
        const changers = writtenRows.filter(changesLessons);
        const changerBlocks = [...new Set(changers.map((entry) => entry.current.blockId!))].map(
          (blockId) => `"${nameOf.get(blockId) ?? ''}"`,
        );
        const changerRows = changers.map((entry) => line(entry.rowNumber));
        for (const entry of writtenRows) {
          const own = entry.current.blockId!;
          if (!changesLessons(entry)) {
            report.errors.push({
              row: entry.rowNumber,
              message:
                `Raden ligger i blocket "${nameOf.get(own) ?? ''}" och ändrar inte dess lektioner, men skrivs inte: ` +
                `${swedishRows(changerRows)} ändrar lektionerna i ${changerBlocks.length === 1 ? 'blocket' : 'blocken'} ` +
                `${changerBlocks.join(', ')}, som läggs på samma tider, och båda blockens poster måste ha samma antal ` +
                `lektioner och samma längder. Rätta ${changerRows.length === 1 ? 'den raden' : 'de raderna'}, eller ` +
                'ändra lektionerna med Ändra lektioner under Block på Timplansposter, så skrivs också den här.',
            });
            continue;
          }
          const others = unit
            .filter((blockId) => blockId !== own)
            .map((blockId) => `"${nameOf.get(blockId) ?? ''}"`)
            .join(', ');
          report.errors.push({
            row: entry.rowNumber,
            message:
              `Raden ligger i blocket "${nameOf.get(own) ?? ''}", som läggs på samma tider som blocket ${others}, ` +
              'och båda blockens poster måste ha samma antal lektioner och samma längder. Ändra båda blockens ' +
              'rader likadant i filen, eller ändra lektionerna med Ändra lektioner under Block på Timplansposter.',
          });
        }
        continue;
      }
      await tx.teachingRequirement.updateMany({
        where: { id: { in: writtenRows.map((entry) => entry.current.id) } },
        data: {
          lessonsPerWeek: lessons.lessonsPerWeek,
          minutesPerLesson: lessons.minutesPerLesson,
          lessonLengths: lessons.lessonLengths,
        },
      });
    }

    // Each block's whole shape in one statement, which the block trigger
    // judges at its end with every member changed; then the rest row by row.
    for (const blockId of written) {
      const held = heldForBlock.get(blockId)!;
      await tx.teachingRequirement.updateMany({
        where: { id: { in: held.map((entry) => entry.current.id) } },
        data: after.get(held[0]!.current.id)!,
      });
      for (const { current, values } of held) {
        const {
          lessonsPerWeek: _lessons,
          minutesPerLesson: _minutes,
          lessonLengths: _lengths,
          recurrence: _recurrence,
          startDate: _start,
          endDate: _end,
          ...rest
        } = values;
        if (Object.keys(rest).length > 0) {
          await tx.teachingRequirement.update({ where: { id: current.id }, data: rest });
        }
        report.updated += 1;
      }
    }
  }
}

/**
 * The first day of each pupil of a membership file whose start is planned, where the file's läsår is the active one: they
 * are put in none of its teaching groups before the day (E3b, student-groups.service; a day that has passed unmade counts
 * as no start). Only a pupil in no class can have a start planned, and those rows are held before the plans are read, as a
 * plan of one holds the pupil's.
 */
async function startsAwaited(
  tx: PrismaClient,
  schoolId: string,
  academicYearId: string,
  students: ReadonlyArray<{ id: string; studentGroupId: string | null }>,
): Promise<Map<string, string>> {
  const classless = students.filter((student) => student.studentGroupId === null).map((student) => student.id);
  if (classless.length === 0) return new Map();
  await holdPupils(tx, classless);
  const waiting = await tx.pupilChange.findMany({
    where: { schoolId, studentId: { in: classless }, ...plannedStartFrom(todayInZone('Europe/Stockholm')) },
    select: { studentId: true, date: true },
  });
  if (waiting.length === 0) return new Map();
  const active = await tx.academicYear.findFirst({ where: { id: academicYearId, schoolId, isActive: true }, select: { id: true } });
  return active ? new Map(waiting.map((row) => [row.studentId, row.date.toISOString().slice(0, 10)])) : new Map();
}

/**
 * CSV import: people, classes, teaching-group memberships and the timplan in
 * bulk.
 *
 * Semantics are ROW-WISE with idempotent re-upload, not all-or-nothing. A
 * school's import file is fixed iteratively — upload, read the report, fix the
 * flagged rows, upload again — so a row that already exists lands in `skipped`
 * (never `errors`), and a failing row never blocks the 400 valid rows around
 * it. All-or-nothing would also be a false promise for people imports: the
 * Supabase invite that precedes each insert is an external side effect no
 * database rollback can undo.
 *
 * People rows reuse UsersService.create wholesale — invite-then-persist,
 * placeholder fallback, the students-only group rule — so import and the
 * one-by-one dialog cannot drift apart.
 *
 * `importRequirements` is the one kind that also UPDATES; the reasoning is on
 * the method.
 */
@Injectable()
export class ImportService {
  private readonly logger = new Logger(ImportService.name);

  /**
   * NotificationsService is optional for the scripts and specs that build
   * this one by hand; without it an uppdrag file tells no mentor of the leave
   * requests its MENTORSKAP gives them (Nest always injects it).
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * Teachers, and — when the file carries the columns — their posts for the
   * active läsår.
   *
   * THE PEOPLE HALF IS WHAT IT WAS: every row goes through UsersService.create,
   * a known email is `skipped`, nobody is emailed. THE POST HALF UPDATES, like
   * the timplan import and for the same reason: tjänstgöringsgrad is a figure a
   * school corrects in the spreadsheet and uploads again, and a create-only
   * second upload would discard every correction under a report saying "0
   * fel". A row whose person already existed and whose post the file changes
   * therefore moves from `skipped` to `updated`; a row whose post the file
   * states as it already is stays `skipped`. created + skipped + updated +
   * errors still accounts for every row.
   *
   * THE ACTIVE YEAR, not a posted one: the staff dialog has no year picker and
   * a staff list is not a year's document — the year is the one the school is
   * planning. No active year is a row error on every row that states a post,
   * and those rows are then NOT imported as people either: a row half written
   * cannot be finished by uploading the same file again, which is the one
   * repair this import promises.
   *
   * The post rows are validated BEFORE anybody is created — nedsättning inside
   * tjänsten, a post stated at all when any of its columns is, the signature
   * free in the year and in the file — so a bad cell never leaves a person
   * behind with no post. The one check that cannot run first is the race on the
   * signature index itself; a P2002 at the write is reported on the row, with
   * the person standing.
   */
  async importTeachers(dto: ImportTeachersDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importTeachersByPosition(dto, user, line), line);
  }

  private async importTeachersByPosition(dto: ImportTeachersDto, user: AuthenticatedUser, line: FileRow): Promise<ImportReport> {
    const schoolId = requireSchoolId(user); // 403 up front, same contract as the sibling methods

    const posts = dto.rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => statesAPost(row));
    if (posts.length === 0) {
      return this.importPeople(
        dto.rows.map((row) => ({ ...row, studentGroupId: undefined })),
        'TEACHER',
        user,
      );
    }

    // A file with tjänst % writes posts: rektor's or a full administrator's
    // (Roller i skolan). Refused whole, before anybody is added, so a file
    // never half-lands as people without their posts.
    assertAdministratorMay(user, { kind: 'decides' });

    const errors: ImportReport['errors'] = [];
    const refused = new Set<number>();
    const refuse = (index: number, message: string) => {
      refused.add(index);
      errors.push({ row: index + 1, message });
    };

    for (const { row, index } of posts) {
      const problem = describePostProblem(row);
      if (problem) refuse(index, problem);
    }

    // What the year and the table already hold, read once before anybody is
    // created. The staff read is also what tells created from skipped below.
    const emails = [...new Set(dto.rows.map((row) => row.email.trim().toLowerCase()))];
    const { year, staffByEmail, signatureOwner } = await this.prisma.withRls(user, async (tx) => {
      const activeYear = await tx.academicYear.findFirst({
        where: { isActive: true },
        select: { id: true, name: true },
      });
      const staff = await tx.user.findMany({
        where: { role: { in: ['TEACHER', 'SCHOOL_ADMIN'] }, email: { in: emails, mode: 'insensitive' } },
        select: { id: true, email: true },
      });
      const held = activeYear
        ? await tx.teacherEmployment.findMany({
            where: { academicYearId: activeYear.id, signature: { not: null } },
            select: { userId: true, signature: true },
          })
        : [];
      return {
        year: activeYear,
        staffByEmail: idsByAddress(staff),
        signatureOwner: new Map(held.map((post) => [post.signature as string, post.userId])),
      };
    });

    if (!year) {
      for (const { index } of posts) {
        if (!refused.has(index)) {
          refuse(
            index,
            'Inget läsår är aktivt. Aktivera ett läsår under Läsår innan tjänster importeras, eller ta bort tjänstekolumnerna.',
          );
        }
      }
    } else {
      // A signature held by somebody else this year, in the table or earlier
      // in the file, is a clash the index would refuse as an unreadable 500.
      const signatureInFile = new Map<string, { email: string; row: number }>();
      for (const { row, index } of posts) {
        if (refused.has(index)) continue;
        const signature = row.signature?.trim();
        if (!signature) continue;
        const email = row.email.trim().toLowerCase();
        const owner = signatureOwner.get(signature);
        if (owner !== undefined && owner !== staffByEmail.get(email)) {
          refuse(
            index,
            `Signaturen "${signature}" används redan av en annan lärare läsåret ${year.name}. Välj en annan signatur.`,
          );
          continue;
        }
        const earlier = signatureInFile.get(signature);
        if (earlier && earlier.email !== email) {
          refuse(
            index,
            `Signaturen "${signature}" står redan på rad ${line(earlier.row)} för en annan lärare. En signatur är unik inom läsåret.`,
          );
          continue;
        }
        signatureInFile.set(signature, { email, row: index + 1 });
      }
    }

    const people = dto.rows
      .map((row, index) => ({ ...row, index, studentGroupId: undefined }))
      .filter((row) => !refused.has(row.index));
    // Which rows the people half CREATED, as opposed to skipped as known. The
    // report's counts cannot say per row, and the post half needs to know
    // which bucket a row sits in to move it.
    const createdRows = new Set<number>();
    const report = await this.importPeople(people, 'TEACHER', user, createdRows);
    report.updated = 0;
    const failedRows = new Set(report.errors.map((error) => error.row - 1));

    // The posts, for the rows that survived both halves. Resolved by email
    // again, because the people half has just created some of them. One
    // transaction per row rather than one for all: a unique violation inside a
    // Postgres transaction aborts it, and a race on one signature must not take
    // the other 300 posts with it.
    const written = new Set<string>();
    for (const { row, index } of posts) {
      if (refused.has(index) || failedRows.has(index)) continue;
      const email = row.email.trim().toLowerCase();
      if (written.has(email)) continue; // the in-file duplicate importPeople skipped
      written.add(email);
      const personCreated = createdRows.has(index);

      try {
        const outcome = await this.prisma.withRls(user, async (tx) => {
          const person = await tx.user.findFirst({
            where: { role: { in: ['TEACHER', 'SCHOOL_ADMIN'] }, email: { in: [email], mode: 'insensitive' } },
            select: { id: true },
          });
          if (!person) return 'missing' as const;
          const key = {
            schoolId_userId_academicYearId: {
              schoolId,
              userId: person.id,
              academicYearId: (year as { id: string }).id,
            },
          };
          const values = postValues(row);
          const current = await tx.teacherEmployment.findUnique({ where: key });
          if (!current) {
            await tx.teacherEmployment.create({
              data: { schoolId, userId: person.id, academicYearId: (year as { id: string }).id, ...values },
            });
            return 'created' as const;
          }
          if (postIsUnchanged(current, values)) return 'unchanged' as const;
          await tx.teacherEmployment.update({ where: key, data: values });
          return 'updated' as const;
        });

        if (outcome === 'missing') {
          // The person was neither found nor created — a SCHOOL_ADMIN with
          // this address would have been skipped by the people half as a
          // conflict and is staff; a STUDENT with it is not. The row leaves
          // whichever count the people half put it in.
          if (personCreated) report.created -= 1;
          else report.skipped -= 1;
          errors.push({
            row: index + 1,
            message: `E-postadressen "${row.email}" tillhör ingen lärare. En tjänst kan bara skrivas för en lärare.`,
          });
        } else if (!personCreated && outcome !== 'unchanged') {
          report.skipped -= 1;
          report.updated += 1;
        }
      } catch (error) {
        if (personCreated) report.created -= 1;
        else report.skipped -= 1;
        errors.push({
          row: index + 1,
          message:
            error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
              ? `Signaturen "${row.signature?.trim() ?? ''}" används redan av en annan lärare läsåret ${(year as { name: string }).name}. Välj en annan signatur.`
              : rowRefusalText(error, 'Tjänsten kunde inte sparas. Kontrollera uppgifterna i raden och läs in den igen.'),
        });
      }
    }

    report.errors = [...report.errors, ...errors].sort((a, b) => a.row - b.row);
    return report;
  }

  /**
   * Behörigheter: one row per teacher and subject, matched by email and by
   * the subject's code or name, with the inclusive årskursspann and the kind.
   *
   * UPDATES a changed span or kind, like the timplan: a behörighetslista is a
   * document a school keeps editing. It never deletes — a teacher left out of
   * the file keeps their rows — and it leaves the columns the file does not
   * carry (validity dates, note) exactly as they are. One row per (teacher,
   * subject) is the table's unique key; a second row in the file for the same
   * pair is a row error naming the first, because Ma 1-6 plus Ma 7-9 is written
   * as 1-9.
   */
  async importTeacherQualifications(dto: ImportTeacherQualificationsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importTeacherQualificationsByPosition(dto, user, line), line);
  }

  private async importTeacherQualificationsByPosition(dto: ImportTeacherQualificationsDto, user: AuthenticatedUser, line: FileRow): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const report: ImportReport & { updated: number } = {
        created: 0,
        updated: 0,
        skipped: 0,
        errors: [],
      };

      const emails = [...new Set(dto.rows.map((row) => row.teacherEmail.trim().toLowerCase()))];
      const staff = await tx.user.findMany({
        where: {
          role: { in: ['TEACHER', 'SCHOOL_ADMIN'] },
          isActive: true,
          email: { in: emails, mode: 'insensitive' },
        },
        select: { id: true, email: true },
      });
      const staffByEmail = idsByAddress(staff);

      const subjects = await tx.subject.findMany({
        select: { id: true, name: true, code: true },
      });

      const existing = await tx.teacherSubjectQualification.findMany({
        select: { id: true, userId: true, subjectId: true, minGradeLevel: true, maxGradeLevel: true, kind: true },
      });
      const existingByKey = new Map(
        existing.map((row) => [`${row.userId}:${row.subjectId}`, row]),
      );

      const seenAtRow = new Map<string, number>();
      for (const [index, row] of dto.rows.entries()) {
        const rowNumber = index + 1;

        const userId = staffByEmail.get(row.teacherEmail.trim().toLowerCase());
        if (!userId) {
          report.errors.push({
            row: rowNumber,
            message: `Ingen aktiv lärare med e-postadressen "${row.teacherEmail.trim()}". Importera lärarna först.`,
          });
          continue;
        }

        const subject = this.resolveSubject(subjects, row.subject);
        if ('message' in subject) {
          report.errors.push({ row: rowNumber, message: subject.message });
          continue;
        }

        if (row.maxGrade < row.minGrade) {
          report.errors.push({
            row: rowNumber,
            message: `Högsta årskurs (${row.maxGrade}) kan inte vara lägre än lägsta (${row.minGrade}). Ett spann skrivs som 7–9, inte 9–7.`,
          });
          continue;
        }

        const key = `${userId}:${subject.id}`;
        const firstRow = seenAtRow.get(key);
        if (firstRow !== undefined) {
          report.errors.push({
            row: rowNumber,
            message: `Samma lärare och ämne står redan på rad ${line(firstRow)}. En lärare har ett årskursspann per ämne — skriv 1–9 i stället för två rader.`,
          });
          continue;
        }
        seenAtRow.set(key, rowNumber);

        const values = { minGradeLevel: row.minGrade, maxGradeLevel: row.maxGrade, kind: row.kind };
        const current = existingByKey.get(key);
        if (!current) {
          await tx.teacherSubjectQualification.create({
            data: { schoolId, userId, subjectId: subject.id, ...values },
          });
          report.created += 1;
          continue;
        }
        if (
          current.minGradeLevel === values.minGradeLevel &&
          current.maxGradeLevel === values.maxGradeLevel &&
          current.kind === values.kind
        ) {
          report.skipped += 1;
          continue;
        }
        await tx.teacherSubjectQualification.update({ where: { id: current.id }, data: values });
        report.updated += 1;
      }

      return report;
    });
  }

  /**
   * Uppdrag in bulk for one läsår: mentorskap, rastvakt, APT per teacher.
   *
   * AN UPPDRAG IS IDENTIFIED BY TEACHER, KIND AND LABEL (the label trimmed and
   * case-folded), because the table has no other key and a school's list has
   * no ids: "Mentor 7B" for Karin is the same uppdrag every time the file is
   * uploaded. A row matching nothing is created; one matching a stored
   * uppdrag that the file states as it is, `skipped`; one the file changes
   * (minutes, counted or not, subject, class, note), `updated` — the
   * behörigheter's reason: an uppdragslista is a document a school keeps
   * editing. Two stored uppdrag with the same identity (possible through the
   * API) make the row ambiguous, and it is a row error naming the count
   * rather than a guess. A second row for the same identity in the file is a
   * row error naming the first. It never deletes, and it never touches a
   * blocked time: an uppdrag's slot is the API's, and an update here leaves
   * the link and the constraint exactly as they are.
   *
   * The optional columns are written only when the FILE had them (the
   * `columns` header, as the requirements import carries it), so uploading a
   * four-column list does not clear a class, a note or the dates set in the
   * app. Within a column the file has, an empty cell means "none" — false for
   * countsAsTeaching, the läsår's own bound for Från and Till, null for the
   * rest. Från and Till are measured against the year's bounds, read FOR
   * SHARE once for the upload, and a row outside the year is a row error, as
   * a requirement's period is.
   *
   * The teachers are read FOR NO KEY UPDATE, the lock a role PATCH takes
   * (staff-lock.ts), in the upload's own transaction — a person demoted to
   * pupil while their file uploads would otherwise end up holding uppdrag the
   * demotion guard counted as zero. One locking read for the whole file, not
   * one per row.
   *
   * A MENTORSKAP row written makes its teacher a mentor of the class, and so
   * may give them the pupils' pending leave requests (Mentorns
   * ledighetsbeslut). Once the rows are written, in the upload's transaction,
   * the mentors it has given a request are told, once each, as
   * TeacherDutiesService does for one uppdrag: one catch-up for the file.
   */
  async importTeacherDuties(dto: ImportTeacherDutiesDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importTeacherDutiesByPosition(dto, user, line), line);
  }

  private async importTeacherDutiesByPosition(dto: ImportTeacherDutiesDto, user: AuthenticatedUser, line: FileRow): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    const writable = new Set(dto.columns ?? []);
    return this.prisma.withRls(user, async (tx) => {
      const report: ImportReport & { updated: number } = {
        created: 0,
        updated: 0,
        skipped: 0,
        errors: [],
      };

      const emails = [...new Set(dto.rows.map((row) => row.teacherEmail.trim().toLowerCase()))];
      const staff = await tx.user.findMany({
        where: {
          role: { in: ['TEACHER', 'SCHOOL_ADMIN'] },
          isActive: true,
          email: { in: emails, mode: 'insensitive' },
        },
        select: { id: true, email: true },
      });
      // Re-read under the role PATCH's lock; whoever stopped being staff in
      // between is not anybody's teacher any more.
      const locked =
        staff.length === 0
          ? []
          : await tx.$queryRaw<{ id: string; role: string }[]>`
              SELECT "id", "role"
              FROM "Users"
              WHERE "id" = ANY(${staff.map((person) => person.id)}::uuid[])
              FOR NO KEY UPDATE
            `;
      const stillStaff = new Set(
        locked
          .filter((person) => person.role === 'TEACHER' || person.role === 'SCHOOL_ADMIN')
          .map((person) => person.id),
      );
      const staffByEmail = idsByAddress(staff.filter((person) => stillStaff.has(person.id)));

      const subjects = await tx.subject.findMany({ select: { id: true, name: true, code: true } });
      const groups = await tx.studentGroup.findMany({
        where: { academicYearId: dto.academicYearId },
        select: { id: true, name: true },
      });
      const groupByName = new Map(groups.map((group) => [this.normalizeName(group.name), group.id]));
      const datedFile = writable.has('validFrom') || writable.has('validTo');
      // FOR SHARE until the upload commits, as importRequirements reads it.
      const year =
        datedFile && dto.rows.some((row) => row.validFrom || row.validTo)
          ? await readYearBoundsForShare(tx, dto.academicYearId)
          : null;

      const existing = await tx.teacherDuty.findMany({
        where: { academicYearId: dto.academicYearId },
        select: {
          id: true,
          userId: true,
          kind: true,
          label: true,
          minutesPerWeek: true,
          countsAsTeaching: true,
          subjectId: true,
          studentGroupId: true,
          validFrom: true,
          validTo: true,
          note: true,
        },
      });
      // The identity the carry of tjänster into a rolled year uses too (duty-identity.ts).
      const identity = dutyIdentity;
      const existingByKey = new Map<string, typeof existing>();
      for (const duty of existing) {
        const key = identity(duty.userId, duty.kind, duty.label);
        existingByKey.set(key, [...(existingByKey.get(key) ?? []), duty]);
      }

      const seenAtRow = new Map<string, number>();
      let mentorshipWritten = false;
      for (const [index, row] of dto.rows.entries()) {
        const rowNumber = index + 1;

        const userId = staffByEmail.get(row.teacherEmail.trim().toLowerCase());
        if (!userId) {
          report.errors.push({
            row: rowNumber,
            message: `Ingen aktiv lärare med e-postadressen "${row.teacherEmail.trim()}". Importera lärarna först.`,
          });
          continue;
        }

        const key = identity(userId, row.kind, row.label);
        const firstRow = seenAtRow.get(key);
        if (firstRow !== undefined) {
          report.errors.push({
            row: rowNumber,
            message: `Samma lärare, typ och benämning står redan på rad ${line(firstRow)}. Ett uppdrag skrivs en gång — ändra minuterna där.`,
          });
          continue;
        }
        seenAtRow.set(key, rowNumber);

        let subjectId: string | null = null;
        const subjectCell = row.subject?.trim();
        if (writable.has('subject') && subjectCell) {
          const subject = this.resolveSubject(subjects, subjectCell);
          if ('message' in subject) {
            report.errors.push({ row: rowNumber, message: subject.message });
            continue;
          }
          subjectId = subject.id;
        }

        let studentGroupId: string | null = null;
        const groupCell = row.groupName?.trim();
        if (writable.has('groupName') && groupCell) {
          studentGroupId = groupByName.get(this.normalizeName(groupCell)) ?? null;
          if (!studentGroupId) {
            report.errors.push({
              row: rowNumber,
              message: `Gruppen "${groupCell}" finns inte för det valda läsåret. Rätta stavningen eller lämna kolumnen tom.`,
            });
            continue;
          }
        }

        // The pair as it will end up: a file with only Till keeps the Från
        // the row already has, once the row is known (below).
        const fromCell = writable.has('validFrom') ? (row.validFrom ? parseDateString(row.validFrom) : null) : undefined;
        const toCell = writable.has('validTo') ? (row.validTo ? parseDateString(row.validTo) : null) : undefined;

        const values = {
          minutesPerWeek: row.minutesPerWeek,
          ...(writable.has('countsAsTeaching') ? { countsAsTeaching: row.countsAsTeaching ?? false } : {}),
          ...(writable.has('subject') ? { subjectId } : {}),
          ...(writable.has('groupName') ? { studentGroupId } : {}),
          ...(fromCell !== undefined ? { validFrom: fromCell } : {}),
          ...(toCell !== undefined ? { validTo: toCell } : {}),
          ...(writable.has('note') ? { note: row.note?.trim() || null } : {}),
        };

        const matches = existingByKey.get(key) ?? [];
        if (matches.length > 1) {
          report.errors.push({
            row: rowNumber,
            message: `Läraren har redan ${matches.length} uppdrag av typen ${row.kind} med benämningen "${row.label.trim()}". Ge dem olika benämningar i appen innan filen laddas upp igen.`,
          });
          continue;
        }
        const current = matches[0];
        if (datedFile) {
          const problem = this.describePeriodProblem(
            year,
            fromCell !== undefined ? fromCell : (current?.validFrom ?? null),
            toCell !== undefined ? toCell : (current?.validTo ?? null),
          );
          if (problem) {
            report.errors.push({ row: rowNumber, message: problem });
            continue;
          }
        }
        if (!current) {
          await tx.teacherDuty.create({
            data: {
              schoolId,
              userId,
              academicYearId: dto.academicYearId,
              kind: row.kind,
              label: row.label.trim(),
              // Stated, so the row created is the row the file describes.
              countsAsTeaching: false,
              subjectId: null,
              studentGroupId: null,
              validFrom: null,
              validTo: null,
              note: null,
              ...values,
            },
          });
          report.created += 1;
          if (row.kind === 'MENTORSKAP') mentorshipWritten = true;
          continue;
        }
        // Dates by timestamp: Prisma hands back a fresh Date per read.
        const same = (a: unknown, b: unknown) =>
          a instanceof Date || b instanceof Date
            ? (a instanceof Date ? a.getTime() : a) === (b instanceof Date ? b.getTime() : b)
            : a === b;
        const unchanged = (Object.keys(values) as (keyof typeof values)[]).every((field) =>
          same(current[field], values[field]),
        );
        if (unchanged) {
          report.skipped += 1;
          continue;
        }
        await tx.teacherDuty.update({ where: { id: current.id }, data: values });
        report.updated += 1;
        if (row.kind === 'MENTORSKAP') mentorshipWritten = true;
      }

      if (mentorshipWritten && this.notifications) await tellNewMentors(this.notifications, tx, schoolId);
      return report;
    });
  }

  async importStudents(dto: ImportStudentsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importStudentsByPosition(dto, user), line);
  }

  private async importStudentsByPosition(dto: ImportStudentsDto, user: AuthenticatedUser): Promise<ImportReport> {
    requireSchoolId(user); // 403 up front, same contract as the sibling methods
    // Resolve class NAMES once, up front. Names are what a school's lists
    // contain; ids never appear in a CSV.
    // The pupils the school has with no address are read in the same transaction (Personer utan e-postadress): they are known by
    // name and class, which importPeople reads them by.
    const [groups, unaddressed] = await this.prisma.withRls(user, (tx) =>
      Promise.all([
        tx.studentGroup.findMany({
          where: { academicYearId: dto.academicYearId },
          select: { id: true, name: true },
        }),
        // Only a pupil who is at the school: one who has left is nobody a file's row means (g732 F2), and a new pupil of the same name would be taken for them.
        tx.user.findMany({
          where: { role: 'STUDENT', email: null, isActive: true },
          select: { id: true, firstName: true, lastName: true, studentGroupId: true },
        }),
      ]),
    );
    const groupByName = new Map(
      groups.map((group) => [this.normalizeName(group.name), group.id]),
    );

    // An empty klass cell is a pupil without a class, as the register allows
    // and the export writes; only a class that is NAMED and missing is an
    // error, since a misspelt class must not land a pupil outside every class.
    const rows = dto.rows.map((row, index) => {
      const className = row.className?.trim() ?? '';
      const groupId = className === '' ? null : groupByName.get(this.normalizeName(className));
      return { ...row, index, studentGroupId: groupId };
    });

    const unresolved = rows.filter((row) => row.studentGroupId === undefined);
    const resolved = rows
      .filter((row) => row.studentGroupId !== undefined)
      .map((row) => ({ ...row, studentGroupId: row.studentGroupId ?? undefined }));

    const created = new Set<number>();
    const addressRows = { given: new Set<number>(), without: new Set<number>() };
    const report = await this.importPeople(resolved, 'STUDENT', user, created, addressRows, unaddressed);
    for (const row of unresolved) {
      report.errors.push({
        row: row.index + 1,
        message: `Klassen "${row.className}" finns inte för det valda läsåret. Importera klasserna först, eller lämna kolumnen klass tom.`,
      });
    }
    report.errors.sort((a, b) => a.row - b.row);
    // Said per pupil the import CREATED without a class: the import cannot
    // give them one later (a second upload skips them as known), so a klass
    // column emptied by mistake has to be seen in this report, not in
    // October. The web counts them into one sentence.
    const classless = resolved.filter((row) => row.studentGroupId === undefined && created.has(row.index));
    // The same for a pupil made with no address (Personer utan e-postadress): in the register and the lists, with no login until an
    // address is given, which a later upload with the address does, to the one pupil of that name in that class.
    const warnings = [
      ...classless.map((row) => ({
        row: row.index + 1,
        code: STUDENT_WITHOUT_CLASS,
        params: {},
        message: 'Eleven skapades utan klass. Ge eleven en klass under Personer.',
      })),
      ...[...addressRows.without].map((index) => ({
        row: index + 1,
        code: STUDENT_WITHOUT_ADDRESS,
        params: {},
        message: 'Eleven skapades utan e-postadress och kan inte bjudas in förrän en adress finns. Eleven syns i listor, närvaro och schema.',
      })),
    ].sort((a, b) => a.row - b.row);
    if (warnings.length > 0) report.warnings = warnings;
    return report;
  }

  /**
   * Vårdnadshavare and their link to a pupil: one row per link, the pupil by
   * e-mail address inside the school, as a membership file names one.
   *
   * A guardian the school does not have is created, uninvited like every
   * person an import makes (invitedAt null, a placeholder login nobody can
   * sign in with): the school invites separately, from Personer. One who
   * exists, by e-mail address and in any spelling of its case, only gets the
   * link: the file never changes a name or a phone number, so a person's
   * updatedAt stays as the school last wrote it (the SS12000 sync reads a
   * newer one as a local edit). A link that is there is "finns redan"
   * (skipped), as is the second row of a pair in one file.
   *
   * THE PUPIL MUST EXIST AND BE ACTIVE, and the address must be a pupil's: a
   * row whose pupil is missing, inactive, someone else's role or ambiguous is
   * an error naming the column, and writes nothing for that row, not even a
   * guardian. A guardian address that is held by an inactive guardian or by
   * another role is an error likewise: the file does not reactivate a person
   * or give one a second role.
   *
   * A SCHOOL WHOSE PEOPLE COME FROM SS12000 gets what a link made by hand on
   * the people page gets, and nothing here needs to know about the source.
   * The link is MANUAL, never SS12000, and the
   * file never writes ss12000Id (a trigger refuses it); a sync matches a
   * guardian this file made to the source's by e-mail address and proposes a
   * LINK, never a second person, and treats a pair that is already linked as
   * linked. It never deletes a link, so one the source does not name stays.
   * The file cannot hold back a pupil with a protected identity, because the
   * school does not store which they are (the sync's mark goes with its run
   * and is never kept on the person); the link on the people page has the
   * same reach. What keeps it from an apply is the lock, the school's people
   * lock shared and first (src/common/lock-order.ts): the apply takes it alone,
   * so one of them runs wholly before the other.
   *
   * After the lock, the pupils and the existing guardians the rows name are
   * held FOR SHARE in id order, in one statement, and read again: what a row
   * was judged by a moment ago may have changed, and what is held cannot
   * until this commits. A pupil deactivated since is not linked, and none is
   * deleted between the judgement and the insert.
   */
  async importGuardians(dto: ImportGuardiansDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importGuardiansByPosition(dto, user), line);
  }

  private async importGuardiansByPosition(dto: ImportGuardiansDto, user: AuthenticatedUser): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    try {
      return await this.prisma.withRls(user, (tx) => this.importGuardianRows(tx, dto, schoolId));
    } catch (error) {
      // A person or a link committing in between is the database's to refuse
      // (409), the rows having been judged above as it judges them.
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
  }

  private async importGuardianRows(tx: PrismaClient, dto: ImportGuardiansDto, schoolId: string): Promise<ImportReport> {
    // Step 1, before any row is read or locked.
    await holdTheSchoolsPeople(tx, schoolId);
    const report: ImportReport = { created: 0, skipped: 0, linked: 0, errors: [] };
    const key = (email: string) => email.trim().toLowerCase();

    // Everyone the file names by address, whatever their role and state: a row
    // about an address that is someone else's must say whose.
    const known = await tx.user.findMany({
      where: {
        email: {
          in: [...new Set(dto.rows.flatMap((row) => [key(row.email), key(row.studentEmail)]))],
          // Matched at the query, as the memberships are: the column stores
          // an address as it was typed at invite time.
          mode: 'insensitive',
        },
      },
      select: { id: true, email: true, role: true, isActive: true },
    });
    const holders = new Map<string, GuardianFileHolder[]>();
    // Found by address, so each has one (a person with none is not matched by the query).
    for (const person of known) holders.set(key(person.email!), [...(holders.get(key(person.email!)) ?? []), person]);

    interface Judged {
      position: number;
      row: ImportGuardiansDto['rows'][number];
      guardianKey: string;
      studentId: string;
      guardianId: string | null;
    }
    const judged: Judged[] = [];
    for (const [index, row] of dto.rows.entries()) {
      const position = index + 1;
      const student = guardianFileHolder(holders.get(key(row.studentEmail)), GUARDIAN_FILE_PUPIL_COLUMN, row.studentEmail.trim(), 'STUDENT');
      if (student === null) {
        report.errors.push({ row: position, message: noPupilWith(row.studentEmail.trim()) });
        continue;
      }
      if ('problem' in student) {
        report.errors.push({ row: position, message: student.problem });
        continue;
      }
      const guardian = guardianFileHolder(holders.get(key(row.email)), GUARDIAN_FILE_GUARDIAN_COLUMN, row.email.trim(), 'GUARDIAN');
      if (guardian !== null && 'problem' in guardian) {
        report.errors.push({ row: position, message: guardian.problem });
        continue;
      }
      judged.push({ position, row, guardianKey: key(row.email), studentId: student.id, guardianId: guardian?.id ?? null });
    }

    // Step 3: the pupils and the guardians already there, held in id order in
    // one statement, then read again: what a row was judged by a moment ago
    // may have changed, and what is held cannot change until this commits.
    const involved = [...new Set(judged.flatMap((entry) => [entry.studentId, ...(entry.guardianId ? [entry.guardianId] : [])]))];
    await holdPupils(tx, involved);
    const held = new Map<string, string>(
      involved.length === 0
        ? []
        : (await tx.user.findMany({ where: { id: { in: involved }, isActive: true }, select: { id: true, role: true } })).map((person) => [person.id, person.role]),
    );
    const standing: Judged[] = [];
    for (const entry of judged) {
      // A change of role waits for the rows held above and they for it: a guardian who has become something else is not linked.
      if (held.has(entry.studentId) && entry.guardianId !== null && held.has(entry.guardianId) && held.get(entry.guardianId) !== 'GUARDIAN') {
        report.errors.push({ row: entry.position, message: 'Vårdnadshavaren fick en annan roll medan filen lästes in. Läs in filen igen.' });
        continue;
      }
      if (!held.has(entry.studentId) || (entry.guardianId !== null && !held.has(entry.guardianId))) {
        report.errors.push({
          row: entry.position,
          message: 'Eleven eller vårdnadshavaren ändrades medan filen lästes in och är inte längre aktiv. Läs in filen igen.',
        });
        continue;
      }
      standing.push(entry);
    }

    // The guardians the file makes: once per address, from its first row.
    const toMake = new Map<string, Judged['row']>();
    for (const entry of standing) {
      if (entry.guardianId === null && !toMake.has(entry.guardianKey)) toMake.set(entry.guardianKey, entry.row);
    }
    const made = new Map<string, string>();
    if (toMake.size > 0) {
      const inserted = await tx.user.createManyAndReturn({
        data: [...toMake.values()].map((row) => ({
          schoolId,
          // A placeholder that matches no login, as UsersService.create gives
          // a person nobody has invited.
          authId: randomUUID(),
          invitedAt: null,
          role: 'GUARDIAN' as const,
          firstName: row.firstName.trim(),
          lastName: row.lastName.trim(),
          email: row.email.trim(),
          phone: row.phone?.trim() || null,
        })),
        skipDuplicates: true,
        select: { id: true, email: true },
      });
      for (const person of inserted) made.set(key(person.email!), person.id);
      report.created = inserted.length;
    }

    const pairs = new Map<string, { schoolId: string; guardianId: string; studentId: string; origin: 'MANUAL' }>();
    let rowsLinkable = 0;
    for (const entry of standing) {
      const guardianId = entry.guardianId ?? made.get(entry.guardianKey);
      if (guardianId === undefined) {
        report.errors.push({
          row: entry.position,
          message: `Kolumnen "${GUARDIAN_FILE_GUARDIAN_COLUMN}": vårdnadshavaren med e-postadressen "${entry.row.email.trim()}" kunde inte skapas, eftersom en annan person hann få adressen. Läs in filen igen.`,
        });
        continue;
      }
      rowsLinkable += 1;
      pairs.set(`${guardianId}|${entry.studentId}`, { schoolId, guardianId, studentId: entry.studentId, origin: 'MANUAL' });
    }
    if (pairs.size > 0) {
      const { count } = await tx.guardianStudent.createMany({ data: [...pairs.values()], skipDuplicates: true });
      report.linked = count;
      // A row whose pair was there before, or stood twice in the file.
      report.skipped = rowsLinkable - count;
    }
    return report;
  }

  /**
   * The läsår's groups: classes, and — when the file has the `typ` column —
   * teaching groups, halves of a class and groups that replace a subject.
   *
   * Create-only, matched by normalized name within the year, like before. A
   * file of only namn and arskurs is the class list it always was.
   *
   * Two passes, so a half may stand before its class in the file: every row
   * that is no half first, then the halves, each resolving its class by name
   * among the year's groups and the ones this file just made. A half is made
   * as "Dela klassen" makes one (splitLockedClass): a teaching group of the
   * class's year, in the class's årskurs unless the row names one, with the
   * class in halfOfId — which the database also holds (HALF_OF_NOT_A_CLASS).
   * A subject to replace is resolved like every kind's ämne, and only a
   * teaching group that is no half may replace one, as the groups page says.
   */
  async importGroups(dto: ImportGroupsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importGroupsByPosition(dto, user), line);
  }

  private async importGroupsByPosition(dto: ImportGroupsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    try {
      return await this.importGroupRows(dto, user, schoolId);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
  }

  private importGroupRows(
    dto: ImportGroupsDto,
    user: AuthenticatedUser,
    schoolId: string,
  ): Promise<ImportReport> {
    return this.prisma.withRls(user, async (tx) => {
      const isHalf = (row: (typeof dto.rows)[number]) => (row.halfOf ?? '').trim() !== '';
      const halves = dto.rows.some(isHalf);
      // A half's insert wakes StudentGroups_half_is_of_a_class, which holds
      // its class FOR SHARE: the file would hold classes in its own order.
      // So, as split does (src/common/lock-order.ts): the school's people
      // lock, then every existing class a half names, in id order, FOR NO
      // KEY UPDATE, which also queues this file behind a "Dela klassen" of
      // the same class and it behind this file.
      if (halves) await holdTheSchoolsPeople(tx, schoolId);
      const existing = await tx.studentGroup.findMany({
        where: { academicYearId: dto.academicYearId },
        select: { id: true, name: true, kind: true, gradeLevel: true },
      });
      const byName = new Map(existing.map((group) => [this.normalizeName(group.name), group]));
      const namedClasses = new Set(
        dto.rows.filter(isHalf).map((row) => byName.get(this.normalizeName(row.halfOf ?? ''))),
      );
      const classIds = [...namedClasses].flatMap((group) => (group?.kind === 'CLASS' ? [group.id] : []));
      await lockGroups(tx, classIds, 'NO KEY UPDATE');
      // The halves those classes have already, under the lock.
      const splitInto = new Map<string, string[]>();
      if (classIds.length > 0) {
        for (const half of await tx.studentGroup.findMany({
          where: { halfOfId: { in: classIds } },
          select: { name: true, halfOfId: true },
          orderBy: { name: 'asc' },
        })) {
          splitInto.set(half.halfOfId!, [...(splitInto.get(half.halfOfId!) ?? []), half.name]);
        }
      }
      const replaces = dto.rows.some((row) => (row.replacesSubject ?? '').trim() !== '');
      const subjects = replaces
        ? await tx.subject.findMany({ select: { id: true, code: true, name: true } })
        : [];

      const report: ImportReport = { created: 0, skipped: 0, errors: [] };
      const ordered = [
        ...[...dto.rows.entries()].filter(([, row]) => !isHalf(row)),
        ...[...dto.rows.entries()].filter(([, row]) => isHalf(row)),
      ];
      for (const [index, row] of ordered) {
        const rowNumber = index + 1;
        const key = this.normalizeName(row.name);
        if (byName.has(key)) {
          report.skipped += 1; // exists already, or duplicated within the file
          continue;
        }
        const kind = row.kind ?? 'CLASS';
        const halfName = (row.halfOf ?? '').trim();
        let halfOfId: string | null = null;
        let gradeLevel = row.gradeLevel ?? null;
        if (halfName !== '') {
          const theClass = byName.get(this.normalizeName(halfName));
          if (!theClass || theClass.kind !== 'CLASS') {
            report.errors.push({
              row: rowNumber,
              message: theClass
                ? `halvklass_av: "${halfName}" är en undervisningsgrupp. En halvklass är en halva av en klass.`
                : `halvklass_av: klassen "${halfName}" finns inte för det valda läsåret. Skriv klassen på en egen rad i filen, eller importera klasserna först.`,
            });
            continue;
          }
          if (kind !== 'TEACHING_GROUP') {
            report.errors.push({
              row: rowNumber,
              message: `typ: en halvklass är en undervisningsgrupp. Skriv "undervisningsgrupp", eller lämna halvklass_av tom.`,
            });
            continue;
          }
          // A class split already gets no more halves, as "Dela klassen"
          // refuses it (CLASS_ALREADY_SPLIT). How many a file gives a class
          // that has none is not judged: a school can delete one half on
          // its own, and the export then writes the one that is left, which
          // must read back (granskning-260-r2, N2).
          const already = splitInto.get(theClass.id);
          if (already) {
            report.errors.push({
              row: rowNumber,
              message: `halvklass_av: klassen "${halfName}" är redan delad i ${already.join(' och ')}. En klass delas en gång, i två halvor.`,
            });
            continue;
          }
          halfOfId = theClass.id;
          gradeLevel ??= theClass.gradeLevel;
        }
        let replacesSubjectId: string | null = null;
        const replacedSubject = (row.replacesSubject ?? '').trim();
        if (replacedSubject !== '') {
          if (kind !== 'TEACHING_GROUP' || halfOfId !== null) {
            report.errors.push({
              row: rowNumber,
              message:
                kind !== 'TEACHING_GROUP'
                  ? 'ersatter_amne: en klass är elevernas hemklass och ersätter inga lektioner. Gör en undervisningsgrupp, eller lämna kolumnen tom.'
                  : 'ersatter_amne: en halvklass är en del av klassen och ersätter inga lektioner. Lämna kolumnen tom.',
            });
            continue;
          }
          const subject = this.resolveSubject(subjects, replacedSubject);
          if ('message' in subject) {
            report.errors.push({ row: rowNumber, message: `ersatter_amne: ${subject.message}` });
            continue;
          }
          replacesSubjectId = subject.id;
        }
        const created = await tx.studentGroup.create({
          data: {
            schoolId,
            academicYearId: dto.academicYearId,
            name: row.name.trim(),
            kind,
            gradeLevel,
            ...(halfOfId ? { halfOfId } : {}),
            ...(replacesSubjectId ? { replacesSubjectId } : {}),
          },
          select: { id: true, name: true, kind: true, gradeLevel: true },
        });
        byName.set(key, created);
        report.created += 1;
      }
      report.errors.sort((a, b) => a.row - b.row);
      return report;
    });
  }

  /**
   * Subjects, matched by normalized name so a re-upload is a no-op.
   *
   * The room-type requirement arrives as a NAME and is resolved against the
   * school's own list. An unknown name fails the row rather than creating the
   * subject without its requirement: a silently dropped requirement leaves the
   * subject schedulable in any room at all, which surfaces much later as
   * slöjden placed in a vanlig klassrum and is far harder to trace back to the
   * import than a line in the report.
   *
   * The national ämneskod gets the same treatment, for the same reason: a
   * subject created without the mapping it was given is left out of every
   * timplan sum, and the coverage page's "ämnen utan nationell kod" warning is
   * a far longer way back to a typo than a row error naming it. Known codes are
   * read once from NationalSubjects (28 rows), inside the transaction, so the
   * check costs one query however many rows the file has.
   */
  async importSubjects(dto: ImportSubjectsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importSubjectsByPosition(dto, user), line);
  }

  private async importSubjectsByPosition(dto: ImportSubjectsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const existing = await tx.subject.findMany({ select: { name: true } });
      const taken = new Set(existing.map((subject) => this.normalizeName(subject.name)));

      const roomTypes = await tx.roomType.findMany({ select: { id: true, name: true } });
      const roomTypeByName = new Map(
        roomTypes.map((type) => [this.normalizeName(type.name), type.id]),
      );

      const nationalSubjects = await tx.nationalSubject.findMany({ select: { code: true } });
      const knownNationalCodes = new Set(nationalSubjects.map((subject) => subject.code));

      const report: ImportReport = { created: 0, skipped: 0, errors: [] };
      for (const [index, row] of dto.rows.entries()) {
        const rowNumber = index + 1;
        const key = this.normalizeName(row.name);
        if (taken.has(key)) {
          report.skipped += 1; // exists already, or duplicated within the file
          continue;
        }

        let requiredRoomTypeId: string | null = null;
        if (row.roomType && row.roomType.trim() !== '') {
          const resolved = roomTypeByName.get(this.normalizeName(row.roomType));
          if (!resolved) {
            report.errors.push({
              row: rowNumber,
              message: `Salstypen "${row.roomType}" finns inte. Lägg till den under Salar, eller lämna kolumnen tom.`,
            });
            continue;
          }
          requiredRoomTypeId = resolved;
        }

        const nationalCode = normalizeNationalCode(row.nationalCode);
        if (nationalCode !== null && !knownNationalCodes.has(nationalCode)) {
          report.errors.push({
            row: rowNumber,
            message: unknownNationalCodeMessage(nationalCode),
          });
          continue;
        }

        taken.add(key);
        await tx.subject.create({
          data: {
            schoolId,
            name: row.name.trim(),
            code: row.code?.trim() || null,
            color: row.color?.trim() || null,
            requiredRoomTypeId,
            nationalCode,
            countsTowardTimplan: row.countsTowardTimplan ?? true,
          },
        });
        report.created += 1;
      }
      return report;
    });
  }

  /**
   * Room types, matched by normalized name so a re-upload is a no-op. Unlike
   * classes these are not scoped to an academic year: a school's slöjdsal
   * outlives any single läsår.
   */
  async importRoomTypes(dto: ImportRoomTypesDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importRoomTypesByPosition(dto, user), line);
  }

  private async importRoomTypesByPosition(dto: ImportRoomTypesDto, user: AuthenticatedUser): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const existing = await tx.roomType.findMany({ select: { name: true } });
      const taken = new Set(existing.map((type) => this.normalizeName(type.name)));

      const report: ImportReport = { created: 0, skipped: 0, errors: [] };
      for (const row of dto.rows) {
        const key = this.normalizeName(row.name);
        if (taken.has(key)) {
          report.skipped += 1; // exists already, or duplicated within the file
          continue;
        }
        taken.add(key);
        await tx.roomType.create({ data: { schoolId, name: row.name.trim() } });
        report.created += 1;
      }
      return report;
    });
  }

  /**
   * Salar, matched by normalized name so a re-upload is a no-op, like the
   * room types and the subjects: a school's rooms are a catalogue, and a
   * room that exists keeps what the Salar page gave it. The room type comes
   * as a NAME and an unknown one fails the row rather than creating a room
   * that any lesson may use — the subjects import's reason. The grade span
   * and the building are held as RoomsService.create holds them.
   */
  async importRooms(dto: ImportRoomsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importRoomsByPosition(dto, user), line);
  }

  private async importRoomsByPosition(dto: ImportRoomsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    try {
      return await this.prisma.withRls(user, async (tx) => {
        const existing = await tx.room.findMany({ select: { name: true } });
        const taken = new Set(existing.map((room) => this.normalizeName(room.name)));
        const roomTypes = await tx.roomType.findMany({ select: { id: true, name: true } });
        const roomTypeByName = new Map(roomTypes.map((type) => [this.normalizeName(type.name), type.id]));

        const report: ImportReport = { created: 0, skipped: 0, errors: [] };
        for (const [index, row] of dto.rows.entries()) {
          const rowNumber = index + 1;
          const key = this.normalizeName(row.name);
          if (taken.has(key)) {
            report.skipped += 1; // exists already, or duplicated within the file
            continue;
          }
          let roomTypeId: string | null = null;
          if (row.roomType && row.roomType.trim() !== '') {
            const resolved = roomTypeByName.get(this.normalizeName(row.roomType));
            if (!resolved) {
              report.errors.push({
                row: rowNumber,
                message: `salstyp: "${row.roomType}" finns inte. Lägg till salstypen under Salar, eller importera salstyperna först.`,
              });
              continue;
            }
            roomTypeId = resolved;
          }
          const min = row.minGradeLevel ?? null;
          const max = row.maxGradeLevel ?? null;
          if (min !== null && max !== null && min > max) {
            report.errors.push({
              row: rowNumber,
              message: `lagsta_arskurs (${min}) är högre än hogsta_arskurs (${max}).`,
            });
            continue;
          }
          taken.add(key);
          await tx.room.create({
            data: {
              schoolId,
              name: row.name.trim(),
              code: row.code?.trim() || null,
              capacity: row.capacity ?? null,
              roomTypeId,
              minGradeLevel: min,
              maxGradeLevel: max,
              // As RoomsService does: trimmed, and a blank is no building.
              building: row.building?.trim() || null,
              floor: row.floor ?? null,
            },
          });
          report.created += 1;
        }
        return report;
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
  }

  async importMemberships(dto: ImportMembershipsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importMembershipsByPosition(dto, user), line);
  }

  private async importMembershipsByPosition(dto: ImportMembershipsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    try {
      return await this.importMembershipRows(dto, user, schoolId);
    } catch (error) {
      // The rows are judged above as the database judges them; a class change
      // committing in between is the database's to refuse (HC409, 409).
      if (error instanceof HttpException) throw error;
      rethrowPrismaError(error);
    }
  }

  private importMembershipRows(
    dto: ImportMembershipsDto,
    user: AuthenticatedUser,
    schoolId: string,
  ): Promise<ImportReport> {
    return this.prisma.withRls(user, async (tx) => {
      // The school's people lock, shared, before any row (src/common/lock-order.ts):
      // each member of a half wakes StudentGroupMembers_in_the_class, which holds
      // the pupil FOR SHARE, row after row, while an SS12000 apply holds every
      // pupil of the school and then the groups.
      await holdTheSchoolsPeople(tx, schoolId);
      const report: ImportReport = { created: 0, skipped: 0, errors: [] };

      // Students by email — the identifier a school's group lists carry.
      const students = await tx.user.findMany({
        where: {
          role: 'STUDENT',
          isActive: true,
          email: {
            in: [...new Set(dto.rows.map((row) => row.email.toLowerCase()))],
            // The column stores emails as typed at invite time; matching must
            // be case-insensitive AT THE QUERY, not only in the in-memory map
            // below — otherwise "Alma@Example.com" in the catalog can never be
            // matched by any CSV row.
            mode: 'insensitive',
          },
        },
        select: { id: true, email: true, studentGroupId: true },
      });
      const studentByEmail = idsByAddress(students);
      const homeOf = new Map(students.map((student) => [student.id, student.studentGroupId]));
      const notStarted = await startsAwaited(tx, schoolId, dto.academicYearId, students);

      // Groups by name; a missing teaching group is created on the fly — the
      // group IS what this file defines, unlike a student class reference.
      const existing = await tx.studentGroup.findMany({
        where: { academicYearId: dto.academicYearId },
        select: { id: true, name: true, halfOfId: true, predecessorId: true },
      });
      const groupByName = new Map(
        existing.map((group) => [this.normalizeName(group.name), group.id]),
      );
      const groupById = new Map(existing.map((group) => [group.id, group]));
      // Halvklasser: where each pupil is placed in a half already, by class,
      // so a row placing them in the class's other half is told so rather than
      // skipped by the one-half index (createMany skips every duplicate).
      const placedIn = new Map<string, string>();
      if (existing.some((group) => group.halfOfId)) {
        const placed = await tx.studentGroupMember.findMany({
          where: { studentId: { in: students.map((student) => student.id) }, halfOfId: { not: null } },
          select: { studentId: true, studentGroupId: true, halfOfId: true },
        });
        for (const row of placed) placedIn.set(`${row.halfOfId}:${row.studentId}`, row.studentGroupId);
      }

      const memberships: { studentGroupId: string; studentId: string }[] = [];
      // The pupils the member trigger will hold: those placed in a half.
      const inHalves = new Set<string>();
      for (const [index, row] of dto.rows.entries()) {
        const studentId = studentByEmail.get(row.email.toLowerCase());
        if (!studentId) {
          report.errors.push({
            row: index + 1,
            message: `Ingen aktiv elev med e-postadressen "${row.email}". Importera eleverna först.`,
          });
          continue;
        }
        const firstDay = notStarted.get(studentId);
        if (firstDay) {
          report.errors.push({
            row: index + 1,
            message: `Eleven med e-postadressen "${row.email}" börjar den ${firstDay} och läggs i undervisningsgrupper från den dagen.`,
          });
          continue;
        }
        const key = this.normalizeName(row.groupName);
        let groupId = groupByName.get(key);
        // A half of a class takes its class's pupils, one half each — the
        // rules the database holds every writer to (20261113090000), said per
        // row with the names in them.
        const half = groupId ? groupById.get(groupId) : undefined;
        const theClass = half?.halfOfId ? groupById.get(half.halfOfId) : undefined;
        if (half && theClass) {
          const home = homeOf.get(studentId) ?? null;
          if (home === null || (home !== theClass.id && home !== theClass.predecessorId)) {
            report.errors.push({
              row: index + 1,
              message: `Eleven med e-postadressen "${row.email}" går inte i ${theClass.name} och kan inte placeras i ${half.name}.`,
            });
            continue;
          }
          const other = placedIn.get(`${theClass.id}:${studentId}`);
          if (other && other !== half.id) {
            report.errors.push({
              row: index + 1,
              message: `Eleven med e-postadressen "${row.email}" är redan placerad i ${groupById.get(other)?.name ?? 'den andra halvan'}.`,
            });
            continue;
          }
          placedIn.set(`${theClass.id}:${studentId}`, half.id);
          inHalves.add(studentId);
        }
        if (!groupId) {
          const created = await tx.studentGroup.create({
            data: {
              schoolId,
              academicYearId: dto.academicYearId,
              name: row.groupName.trim(),
              // A group named by a membership file is a teaching group by
              // definition: the file exists to say which students cut across
              // their home classes to attend it.
              kind: 'TEACHING_GROUP',
              gradeLevel: null,
            },
            select: { id: true },
          });
          groupId = created.id;
          groupByName.set(key, groupId);
        }
        memberships.push({ studentGroupId: groupId, studentId });
      }

      if (memberships.length > 0) {
        // In id order, as every write that holds pupils takes them, and not in
        // the order of the file the trigger would meet them in.
        await holdPupils(tx, inHalves);
        const { count } = await tx.studentGroupMember.createMany({
          data: memberships.map((membership) => ({ schoolId, ...membership })),
          skipDuplicates: true,
        });
        report.created = count;
        report.skipped = memberships.length - count;
      }
      return report;
    });
  }

  /**
   * The timplan: one row per group and subject, saying how many lessons of it
   * are read each week, how long they are, by whom, and over which weeks.
   *
   * THIS KIND UPDATES. Every other import here is create-only, and that is
   * right for them — a class list or a subject catalogue is a set of things
   * that either exist or do not. A timplan is not: it is a document a school
   * iterates on, in the spreadsheet, for weeks. Create-only would have made the
   * second upload of an edited file a complete no-op — every row already
   * existing, every row skipped, the corrections silently discarded and a
   * report that says "0 fel" while nothing changed.
   *
   * IT STILL NEVER DELETES. A row taken OUT of the file is left standing in the
   * timplan: the file is an addition to what the school has, not a claim to be
   * the whole truth of it, and a school that uploads a single-class file to fix
   * one line must not lose the other 300 rows. That asymmetry is not something
   * a report can convey after the fact — it has to be said in the upload dialog
   * before the click (web/components/import/csv-import-dialog.tsx).
   *
   * AND IT DOES NOT REACH ALREADY-GENERATED LESSONS. Requirements are read by
   * the optimizer when a schedule is generated (optimization-proxy.service.ts)
   * and the master lessons it produces carry no link back, so changing a
   * requirement here leaves every existing lesson exactly as it was until the
   * schedule is generated again. Same as editing a requirement in the UI — this
   * import introduces no new surprise, it only makes the existing one reachable
   * 300 rows at a time, which is why the dialog is where it belongs.
   *
   * A PARALLEL BLOCK'S ROWS CHANGE TOGETHER OR NOT AT ALL. The members of a
   * block have the same lessons and weeks, and the database refuses a member
   * that leaves the others (SQLSTATE TB409, 20261024090000). Written row by
   * row, the first member of a block the file changes would be judged against
   * members not yet changed, and no file could ever change a block. So a row
   * that changes a member's lessons or weeks is held until every row has been
   * read, and each block's held rows are written in ONE statement once the
   * block's members, as the file leaves them, agree. When they do not, every
   * held row of that block is a row error naming the block and nothing of it
   * is written; the rest of the file proceeds, as for any other row error.
   * A block on another's times and that block change their lessons together
   * too (20261213090000): both halves' hemkunskap in one file is one
   * statement of lessons, and a file that changes one half's alone is a row
   * error naming both blocks (writeHeldBlocks).
   * The staffing judge has counted a held row in file order like any other,
   * so a refused block can only have made a later row's judgement stricter.
   */
  async importRequirements(dto: ImportRequirementsDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importRequirementsByPosition(dto, user, line), line);
  }

  private async importRequirementsByPosition(dto: ImportRequirementsDto, user: AuthenticatedUser, line: FileRow): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    try {
      return await this.importRequirementRows(dto, user, schoolId, line);
    } catch (error) {
      // TB409 and every other refusal a write meets, mapped as the timplan
      // import maps them: a 409 naming the block, never a bare 500.
      rethrowPrismaError(error);
    }
  }

  private importRequirementRows(
    dto: ImportRequirementsDto,
    user: AuthenticatedUser,
    schoolId: string,
    line: FileRow,
  ): Promise<ImportReport> {
    return this.prisma.withRls(user, async (tx) => {
      // `updated` typed as present rather than optional: it is optional on
      // ImportReport so the six create-only kinds can leave it out, but this
      // method always reports it, including as 0.
      const report: ImportReport & { updated: number; warnings: ImportWarning[] } = {
        created: 0,
        updated: 0,
        skipped: 0,
        errors: [],
        warnings: [],
      };

      /*
       * The optional columns this file actually has, and so the only optional
       * fields it is allowed to write. See the comment where `values` is built
       * for why this cannot be read off the rows.
       *
       * Absent reads as none of them: silence means "change nothing else",
       * which is the recoverable direction. A caller that forgets the key
       * writes too little — visible, and fixable by uploading the full file —
       * where the other reading resets seven fields across a läsår.
       */
      const writable = new Set(dto.columns ?? []);

      const groups = await tx.studentGroup.findMany({
        where: { academicYearId: dto.academicYearId },
        select: { id: true, name: true },
      });
      // The file writes who teaches the year's posts: not between two steps of a handover. A year with classes is one the school can read, and only such a year is
      // claimed; no post is written in one without.
      if (groups.length > 0) await refuseWhileHandoverRuns(tx, dto.academicYearId);
      const groupByName = new Map(
        groups.map((group) => [this.normalizeName(group.name), group.id]),
      );

      // Subjects are not year-scoped; RLS is what confines this to the school.
      const subjects = await tx.subject.findMany({
        select: { id: true, name: true, code: true },
      });

      // Teachers by email, exactly as importMemberships resolves students —
      // read the comment there: `mode: 'insensitive'` has to be on the QUERY,
      // not only on the map below, or a teacher invited as "Karin@skolan.se"
      // is unmatchable by any spelling a CSV can contain.
      const emails = [
        ...new Set(
          dto.rows
            .flatMap((row) => [row.teacherEmail, row.coTeacherEmail])
            .map((email) => email?.trim().toLowerCase())
            .filter((email): email is string => !!email),
        ),
      ];
      const teachers =
        emails.length === 0
          ? []
          : await tx.user.findMany({
              where: {
                // A teaching administrator is found as a teacher is: the file names a post's teacher by e-mail.
                ...teacherWhere(),
                isActive: true,
                email: { in: emails, mode: 'insensitive' },
              },
              select: { id: true, email: true },
            });
      const teacherByEmail = idsByAddress(teachers);

      // Kolumnmappning (X2): a teacher named by lärarsignatur. The signature is unique per school and year (a
      // partial unique index), so it names one teacher of THIS year, found as the schedule exchange finds them:
      // trimmed and without regard to case. Two employments that differ only in case are ambiguous, and a row
      // naming them is refused, never given the first. Whether the person is an active teacher is asked as the
      // e-mail path asks it.
      const signatures = new Set(
        dto.rows
          .flatMap((row) => [row.teacherSignature, row.coTeacherSignature])
          .filter((signature): signature is string => !!signature?.trim())
          .map((signature) => this.normalizeSignature(signature)),
      );
      const teacherBySignature = new Map<string, string | null>();
      if (signatures.size > 0) {
        const employments = await tx.teacherEmployment.findMany({
          where: { academicYearId: dto.academicYearId, signature: { not: null } },
          select: { userId: true, signature: true },
        });
        const named = employments.filter((employment) => signatures.has(this.normalizeSignature(employment.signature ?? '')));
        const active = new Set(
          (
            await tx.user.findMany({
              where: teacherWhereAnd({ isActive: true, id: { in: named.map((employment) => employment.userId) } }),
              select: { id: true },
            })
          ).map((user) => user.id),
        );
        for (const employment of named) {
          if (!active.has(employment.userId)) continue;
          const key = this.normalizeSignature(employment.signature ?? '');
          teacherBySignature.set(key, teacherBySignature.has(key) ? null : employment.userId);
        }
      }

      // Only worth a round trip if some row states a period; a requirement
      // without one runs the whole year by definition and has nothing the
      // year's bounds could contradict. Same reasoning as
      // TeachingRequirementsService.create.
      //
      // Read FOR SHARE, so the lock is held until the whole upload commits.
      // Every dated row below is measured against these bounds, and a year
      // PATCH committing between this read and that commit would count none of
      // the rows, since none has committed, and strand them. The lock makes
      // that PATCH wait for the upload, or the upload for the PATCH — see
      // readYearBoundsForShare.
      const year = dto.rows.some((row) => row.startDate || row.endDate)
        ? await readYearBoundsForShare(tx, dto.academicYearId)
        : null;

      const existing = await tx.teachingRequirement.findMany({
        where: { academicYearId: dto.academicYearId },
        select: {
          id: true,
          studentGroupId: true,
          subjectId: true,
          teacherId: true,
          coTeacherId: true,
          teacherLoadPercent: true,
          coTeacherLoadPercent: true,
          lessonsPerWeek: true,
          minutesPerLesson: true,
          lessonLengths: true,
          minutesBefore: true,
          minutesAfter: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          blockId: true,
          // Delade lektioner: the file has no column for them (yet), so the
          // stored ones stay; a row whose new lessons or teachers they would
          // no longer fit is named below rather than refusing the whole file.
          shares: { select: { teacherId: true, lessons: true, minutes: true } },
        },
      });
      const existingByKey = new Map(
        existing.map((row) => [`${row.studentGroupId}:${row.subjectId}`, row]),
      );
      // Förlagda poster on a shared post (placement-teachers.ts): a row that
      // changes who teaches it must leave each förläggning a teacher. Read once
      // for the file; a year whose posts share nothing reads none.
      const placementsOf = await placementsOfPosts(
        tx,
        existing.filter((row) => (row.shares ?? []).length > 0).map((row) => row.id),
      );
      let placementsMoved = false;

      /*
       * The staffing policy's two questions, per row (staffing-enforcement.ts).
       *
       * Opened once for the file, after locking the posts of every teacher a
       * row can end up with: the ones the file names, and the ones already on
       * a stored row the file touches — a file that only raises Ma 7A from 3 to
       * 4 lessons still adds load to whoever teaches it. The rows are judged in
       * file order with the earlier rows counted, so three rows assigning Anna
       * are judged on the third with the first two in her load.
       *
       * WARN saves the row and lists the finding in `warnings`; REFUSE reports
       * the row as an error and writes nothing for it, and the rest of the file
       * proceeds — the way an unknown teacher has always been one row's error
       * and not the file's.
       */
      const fileKeys = new Set<string>();
      const fileGroupIds = new Set<string>();
      for (const row of dto.rows) {
        const groupId = groupByName.get(this.normalizeName(row.groupName));
        const subject = this.resolveSubject(subjects, row.subject);
        if (!groupId || 'message' in subject) continue;
        fileGroupIds.add(groupId);
        fileKeys.add(`${groupId}:${subject.id}`);
      }
      const touchedTeacherIds = new Set<string>(teacherByEmail.values());
      for (const userId of teacherBySignature.values()) if (userId !== null) touchedTeacherIds.add(userId);
      for (const key of fileKeys) {
        const stored = existingByKey.get(key);
        if (stored?.teacherId) touchedTeacherIds.add(stored.teacherId);
        if (stored?.coTeacherId) touchedTeacherIds.add(stored.coTeacherId);
        // Delade lektioner: a row's percent, weeks or period reach its shares'
        // teachers too, whose posts are then judged and locked like the lead's.
        for (const share of stored?.shares ?? []) {
          if (share.teacherId) touchedTeacherIds.add(share.teacherId);
        }
      }
      const checks = await RequirementImportChecks.open(tx, {
        viewer: user,
        showsPeriods: readsHr(user),
        schoolId,
        academicYearId: dto.academicYearId,
        teacherIds: [...touchedTeacherIds],
        groupIds: [...fileGroupIds],
      });
      const subjectNameById = new Map(subjects.map((subject) => [subject.id, subject.name]));
      const groupNameById = new Map(groups.map((group) => [group.id, group.name]));
      const asDay = (value: Date | null | undefined): string | null | undefined =>
        value === undefined ? undefined : value === null ? null : value.toISOString().slice(0, 10);

      const seenAtRow = new Map<string, number>();
      const toCreate: CreatedRequirement[] = [];
      const toUpdate: UpdatedRequirement[] = [];
      const toMove: { id: string; teacherId: string | null }[] = [];
      /**
       * The posts the file gives another lead than they have, by id, with the lead they had: a teacher chosen by file is the school
       * choosing, which takes the post's release for the engine back (engine-release-handover.ts). Checked against what is written when
       * the upload is done, because a row held for its block may end as an error and write nothing.
       */
      const leadsChanged = new Map<string, string | null>();
      /** Rows that change a block member's lessons or weeks, by block, in file order. */
      const heldForBlock = new Map<
        string,
        { rowNumber: number; current: (typeof existing)[number]; values: RequirementValues }[]
      >();

      // A row's judgement counts every teacher's year, so a whole timplan is one long count (904 rows: 0.1 s): the loop is given back between rows (docs/DEPLOYMENT.md §5.5). Where a load is
      // counted, the judged teachers' tjänster are locked before the year is read, so a write judged against one of them waits for the upload, paused or not.
      const breathe = createBreather();
      for (const [index, row] of dto.rows.entries()) {
        await breathe();
        const rowNumber = index + 1;

        // An unknown group is a ROW ERROR, never a create. importMemberships
        // does create its groups on the fly, and that is right there: the
        // membership file IS the definition of the teaching group, so a name
        // it has never seen is a new group being declared. A timplan is the
        // opposite — it points AT groups that were declared elsewhere, so a
        // name nothing matches is a typo, and answering a typo by silently
        // creating an empty group for the school leaves them a phantom in
        // every group list, weeks of lessons planned for nobody, and no trace
        // of where it came from.
        const studentGroupId = groupByName.get(this.normalizeName(row.groupName));
        if (!studentGroupId) {
          report.errors.push({
            row: rowNumber,
            message: `Gruppen "${row.groupName}" finns inte för det valda läsåret. Importera grupperna först, eller rätta stavningen.`,
          });
          continue;
        }

        const subject = this.resolveSubject(subjects, row.subject);
        if ('message' in subject) {
          report.errors.push({ row: rowNumber, message: subject.message });
          continue;
        }

        // The in-file duplicate is decided here, on the identifying pair and
        // BEFORE the remaining columns are resolved: two rows for the same
        // group and subject are a defect in the file whether or not the first
        // one also had, say, an unknown teacher. Registering only rows that
        // survive every check would let a broken row hide its own duplicate.
        const key = `${studentGroupId}:${subject.id}`;
        const firstRow = seenAtRow.get(key);
        if (firstRow !== undefined) {
          report.errors.push({
            row: rowNumber,
            message: `Samma grupp och ämne står redan på rad ${line(firstRow)}. Ta bort den ena raden — timplanen har en rad per grupp och ämne.`,
          });
          continue;
        }
        seenAtRow.set(key, rowNumber);

        // A teacher is named by e-mail or by signature, never both on one row: two answers to one question are a
        // defect in the file, and neither is the one to trust.
        const teacherEmail = row.teacherEmail?.trim();
        const teacherSignature = row.teacherSignature?.trim();
        const coTeacherEmail = row.coTeacherEmail?.trim();
        const coTeacherSignature = row.coTeacherSignature?.trim();
        if ((teacherEmail && teacherSignature) || (coTeacherEmail && coTeacherSignature)) {
          report.errors.push({
            row: rowNumber,
            message: `Raden anger ${teacherEmail && teacherSignature ? 'läraren' : 'medläraren'} både med e-postadress och med signatur. Ange en av dem.`,
          });
          continue;
        }

        let teacherId: string | null = null;
        if (teacherEmail) {
          teacherId = teacherByEmail.get(teacherEmail.toLowerCase()) ?? null;
          if (!teacherId) {
            report.errors.push({
              row: rowNumber,
              message: `Ingen aktiv lärare med e-postadressen "${teacherEmail}". Importera lärarna först, eller lämna kolumnen tom.`,
            });
            continue;
          }
        } else if (teacherSignature) {
          const found = this.signatureProblem(teacherBySignature, teacherSignature, false);
          if (typeof found === 'string') {
            report.errors.push({ row: rowNumber, message: found });
            continue;
          }
          teacherId = found.userId;
        }

        let coTeacherId: string | null = null;
        if (coTeacherEmail) {
          coTeacherId = teacherByEmail.get(coTeacherEmail.toLowerCase()) ?? null;
          if (!coTeacherId) {
            report.errors.push({
              row: rowNumber,
              message: `Ingen aktiv lärare med e-postadressen "${coTeacherEmail}" (medlärare). Importera lärarna först, eller lämna kolumnen tom.`,
            });
            continue;
          }
        } else if (coTeacherSignature) {
          const found = this.signatureProblem(teacherBySignature, coTeacherSignature, true);
          if (typeof found === 'string') {
            report.errors.push({ row: rowNumber, message: found });
            continue;
          }
          coTeacherId = found.userId;
        }

        // Cannot throw: @IsCalendarDate already refused anything that is not a
        // real YYYY-MM-DD, so this is a parse and not a second validation.
        const startDate = row.startDate ? parseDateString(row.startDate) : null;
        const endDate = row.endDate ? parseDateString(row.endDate) : null;
        const periodProblem = this.describePeriodProblem(year, startDate, endDate);
        if (periodProblem) {
          report.errors.push({ row: rowNumber, message: periodProblem });
          continue;
        }

        /*
         * Two different silences, and they mean opposite things.
         *
         * An EMPTY CELL in a column the file has is authoritative: it means
         * "none". Otherwise a period entered by mistake could never be taken
         * off by editing the file, only by opening the row in the app, and
         * re-uploading an edited timplan would stop being a way to fix
         * anything.
         *
         * A COLUMN THE FILE NEVER HAD is not authoritative about anything. A
         * school's own spreadsheet is usually the four required columns wide —
         * the teachers, the terms and the ombyte were set in the app, not in
         * Excel — and uploading it to correct one lesson count must not strip
         * the teacher off every requirement it touches, nor send a class to
         * matematik straight out of duschen by zeroing an idrott's twenty
         * minutes. That is silent loss across a whole läsår under a report that
         * says "312 updated" and lists no errors.
         *
         * The rows cannot tell the two apart on their own. They omit the key
         * when the column is absent, but the global ValidationPipe runs
         * class-transformer, which materialises every declared property, so the
         * omission is gone before this line runs: `'teacherEmail' in row` is
         * true either way. Measured by instrumenting this loop, not assumed.
         * So the file's column set travels beside the rows, and only what it
         * names is written.
         */
        /*
         * The lesson shape, resolved over the stored row by the one merge the
         * timplanspost's PATCH uses (lesson-shape-merge.ts). A filled
         * lektionslangder cell is the row and its scalars must agree with it;
         * an empty one makes the row uniform; a file without the column keeps
         * a stored split whose scalars it repeats, and makes uniform one whose
         * scalars it changes. The staffing judge below sees this shape, all
         * three fields, so it charges exactly what is written.
         */
        const current = existingByKey.get(key);
        const lessonLengths = writable.has('lessonLengths') ? (row.lessonLengths ?? []) : undefined;
        const offGrid = (lessonLengths ?? []).find((minutes) => !fitsTheGrid(minutes));
        if (offGrid !== undefined) {
          const below = Math.floor(offGrid / SLOT_MINUTES) * SLOT_MINUTES;
          report.errors.push({
            row: rowNumber,
            message:
              `Lektionslängden ${offGrid} minuter i lektionslangder går inte att lägga på schemat, som räknar i hela ` +
              `${SLOT_MINUTES}-minutersintervall. Närmast är ${below} eller ${below + SLOT_MINUTES} minuter.`,
          });
          continue;
        }
        const resolved = resolveLessonShape(current ?? CREATE_DEFAULT_SHAPE, {
          lessonsPerWeek: row.lessonsPerWeek,
          minutesPerLesson: row.minutesPerLesson,
          ...(lessonLengths !== undefined ? { lessonLengths } : {}),
        });
        if (isLessonShapeProblem(resolved)) {
          const listed = canonicalShape(lessonLengths ?? []);
          report.errors.push({
            row: rowNumber,
            message:
              resolved.code === LESSON_LENGTHS_TOO_MANY_KINDS
                ? 'lektionslangder: högst tre olika lektionslängder i en timplanspost.'
                : `lektionslangder är ${listed.lessonsPerWeek} lektioner med längsta ${listed.minutesPerLesson} minuter, ` +
                  `men raden säger ${row.lessonsPerWeek} × ${row.minutesPerLesson}. Rätta en av dem, eller lämna ` +
                  'lektioner och minuter tomma så räknas de ur lektionslangder.',
          });
          continue;
        }
        const { shape } = resolved;
        // A split row that the file makes uniform without the column: the
        // list must be cleared with the scalars, or the CHECK refuses them.
        const clearsSplit =
          lessonLengths === undefined && current !== undefined && isMixed(current) && !isMixed(shape);

        const values: RequirementValues = {
          lessonsPerWeek: shape.lessonsPerWeek,
          minutesPerLesson: shape.minutesPerLesson,
          ...(lessonLengths !== undefined || clearsSplit ? { lessonLengths: shape.lessonLengths } : {}),
          // An empty ombyte cell is a 0, not a silence: the columns are
          // optional on the row so a school need not type two zeroes per line,
          // and within a column the file has, "nothing" is the school saying
          // there is no ombyte. The `?? 0` is therefore the empty cell, and the
          // `writable.has` around it is the missing column — the same two
          // silences the block above separates, for a field whose "none"
          // happens to be a number rather than a null.
          ...(writable.has('minutesBefore')
            ? { minutesBefore: row.minutesBefore ?? 0 }
            : {}),
          ...(writable.has('minutesAfter')
            ? { minutesAfter: row.minutesAfter ?? 0 }
            : {}),
          // A teacher column is the file's whether it names the teacher by e-mail or by signature.
          ...(writable.has('teacherEmail') || writable.has('teacherSignature') ? { teacherId } : {}),
          ...(writable.has('coTeacherEmail') || writable.has('coTeacherSignature') ? { coTeacherId } : {}),
          // The buffers' two silences again, for a figure whose "none" is the
          // whole row: an empty cell is 100, an absent column is untouched.
          ...(writable.has('teacherLoadPercent')
            ? { teacherLoadPercent: row.teacherLoadPercent ?? 100 }
            : {}),
          ...(writable.has('coTeacherLoadPercent')
            ? { coTeacherLoadPercent: row.coTeacherLoadPercent ?? 100 }
            : {}),
          ...(writable.has('recurrence') ? { recurrence: row.recurrence } : {}),
          ...(writable.has('startDate') ? { startDate } : {}),
          ...(writable.has('endDate') ? { endDate } : {}),
        };

        // One person as both teachers, in the file or against the stored half
        // the file leaves untouched: see SAME_TEACHER_TWICE.
        if (
          sameTeacherTwice(
            'teacherId' in values ? values.teacherId : (current?.teacherId ?? null),
            'coTeacherId' in values ? values.coTeacherId : (current?.coTeacherId ?? null),
          )
        ) {
          report.errors.push({ row: rowNumber, message: SAME_TEACHER_TWICE_IN_FILE });
          continue;
        }
        // Delade lektioner: the stored shares against the row as the file
        // leaves it — its lead, its medlärare and its lessons. The trigger
        // (TS409) would otherwise refuse the file's whole transaction.
        if (current && (current.shares ?? []).length > 0) {
          const problem = sharesProblem(
            {
              teacherId: 'teacherId' in values ? (values.teacherId ?? null) : current.teacherId,
              coTeacherId: 'coTeacherId' in values ? (values.coTeacherId ?? null) : current.coTeacherId,
              ...shape,
            },
            current.shares,
          );
          if (problem !== null) {
            report.errors.push({ row: rowNumber, message: SHARES_DO_NOT_FIT_IN_FILE });
            continue;
          }
        }
        // Förlagda poster on a shared post: its förläggningar follow a change
        // of teacher that says where to (one out, one in, the same lessons);
        // anything else is this row's error, naming the förläggning, and the
        // rest of the file proceeds.
        let placementMoves: { id: string; teacherId: string | null }[] = [];
        if (current && placementsOf.has(current.id)) {
          const follow = followOfChanges(
            [
              {
                requirementId: current.id,
                before: {
                  teacherId: current.teacherId,
                  lessonsPerWeek: current.lessonsPerWeek,
                  minutesPerLesson: current.minutesPerLesson,
                  lessonLengths: current.lessonLengths,
                  recurrence: current.recurrence,
                  blockId: current.blockId,
                  shares: current.shares ?? [],
                },
                after: {
                  teacherId: 'teacherId' in values ? (values.teacherId ?? null) : current.teacherId,
                  ...shape,
                  recurrence: values.recurrence ?? current.recurrence,
                  blockId: current.blockId,
                  shares: current.shares ?? [],
                },
              },
            ],
            placementsOf,
          );
          if ('refused' in follow) {
            report.errors.push({ row: rowNumber, message: placementFollowSentence(follow.refused, follow.requirementId) });
            continue;
          }
          placementMoves = follow.moves;
        }
        // An untouched row adds no teacher and no minute: nothing to ask.
        const unchanged = current ? this.requirementIsUnchanged(current, values) : false;
        const judged =
          checks && !unchanged
            ? checks.judge({
                requirementId: current?.id ?? null,
                rowNumber,
                subjectId: subject.id,
                subjectName: subjectNameById.get(subject.id) ?? '',
                studentGroupId,
                groupName: groupNameById.get(studentGroupId) ?? '',
                patch: {
                  teacherId: values.teacherId,
                  coTeacherId: values.coTeacherId,
                  // The resolved shape, all three fields (lesson-shape-merge.ts).
                  lessonsPerWeek: shape.lessonsPerWeek,
                  minutesPerLesson: shape.minutesPerLesson,
                  lessonLengths: shape.lessonLengths,
                  teacherLoadPercent: values.teacherLoadPercent,
                  coTeacherLoadPercent: values.coTeacherLoadPercent,
                  recurrence: values.recurrence,
                  startDate: asDay(values.startDate),
                  endDate: asDay(values.endDate),
                },
              })
            : null;
        if (judged) {
          const refusal = judged.findings.find((finding) => finding.mode === 'REFUSE');
          if (refusal) {
            report.errors.push({ row: rowNumber, message: staffingSentence(refusal) });
            continue;
          }
          for (const { code, params } of judged.findings) {
            report.warnings.push({
              row: rowNumber,
              code,
              params,
              message: staffingSentence({ code, params }),
            });
          }
        }

        if (!current) {
          // Written after the loop, in one INSERT for each piece of the new rows (createRequirements); the id is made here so that the rows after this one are
          // judged with it counted.
          const id = randomUUID();
          toCreate.push({
            id,
            data: {
              schoolId,
              academicYearId: dto.academicYearId,
              studentGroupId,
              subjectId: subject.id,
              // Both buffers stated at 0, and overwritten by `values` when the
              // file had the columns. "Leave it as it was" has nothing to
              // protect on a create — no ombyte anybody entered in the app is
              // standing here to lose — so a file without the columns writes the
              // zeroes rather than leaving the two columns for the schema's
              // default to fill in. The row this method creates is then the row
              // this method describes, which is what the import report claims.
              minutesBefore: 0,
              minutesAfter: 0,
              // Stated for the same reason as the buffers: both teachers
              // charged the whole row unless the file said otherwise.
              teacherLoadPercent: 100,
              coTeacherLoadPercent: 100,
              ...values,
            },
          });
          if (judged) {
            // Counted for the rows after it, under the id it was given.
            checks?.apply({ ...judged.after, id });
          }
          report.created += 1;
          continue;
        }

        // An unchanged row is `skipped`, not `updated`. The count is what the
        // school reads to decide whether the upload did what they meant, so a
        // re-upload of an untouched file has to report 0 updated — an "updated
        // 312" for a file nobody edited makes the number worthless on the one
        // upload where it matters.
        if (unchanged) {
          report.skipped += 1;
          continue;
        }
        if ('teacherId' in values && (values.teacherId ?? null) !== current.teacherId) leadsChanged.set(current.id, current.teacherId);
        if (current.blockId && !sameBlockShape(shapeAfter(current, values), shapeAfter(current))) {
          heldForBlock.set(current.blockId, [
            ...(heldForBlock.get(current.blockId) ?? []),
            { rowNumber, current, values },
          ]);
          if (judged) checks?.apply(judged.after);
          continue;
        }
        // Written after the loop, in one statement for all the rows that set the same columns.
        toUpdate.push({ id: current.id, values });
        if (placementMoves.length > 0) {
          toMove.push(...placementMoves);
          placementsMoved = true;
        }
        if (judged) checks?.apply(judged.after);
        report.updated += 1;
      }

      // The rows the file creates and changes, as set statements: R statements were R round trips to the production database.
      await createRequirements(tx, toCreate);
      await updateRequirements(tx, toUpdate);
      if (toMove.length > 0) await moveTeachers(tx, toMove);

      if (heldForBlock.size > 0) {
        await writeHeldBlocks(tx, report, existing, heldForBlock, dto.academicYearId, line);
      }
      // The database's rules per teacher on the posts as the file leaves them, as a statement (not the COMMIT).
      if (placementsMoved) await judgePlacementTeachersNow(tx);

      // Släppt för motorn: a post the file really gave another lead is the school's choice, and its release goes.
      if (leadsChanged.size > 0) {
        const now = await tx.teachingRequirement.findMany({
          where: { id: { in: [...leadsChanged.keys()] } },
          select: { id: true, teacherId: true },
        });
        await takeBackReleasesAfterHandChange(tx, {
          schoolId,
          academicYearId: dto.academicYearId,
          actorId: user.userId ?? null,
          requirementIds: now.filter((post) => post.teacherId !== leadsChanged.get(post.id)).map((post) => post.id),
        });
      }

      return report;
    });
  }

  /**
   * A lokal timplan from a file: ämne (code or name), årskurs (F or 0..10),
   * minuter per vecka and an optional notering, into a DRAFT plan the dialog
   * chose.
   *
   * UPDATES, like the requirements import and for its reason: a timplan is a
   * document a school edits in a spreadsheet and uploads again, and a
   * create-only second upload would discard every correction under a report
   * saying "0 fel". A cell the file states as it is stored is `skipped`, so a
   * re-upload of an untouched file reports 0 created and 0 updated. It never
   * deletes: a subject left out of the file keeps its rows — emptying a plan
   * is the grid's PUT, said on purpose. A note column the file does not have
   * leaves every stored note alone; an empty cell in one it has clears it.
   *
   * A DECIDED plan refuses the whole upload with 409 TIMPLAN_IS_DECIDED,
   * naming it, before a row is read — a decided plan is a record, and a file
   * is not a way around that. The plan row is touched first, as the entries
   * PUT touches it: the entries have no timestamps, the touch takes the
   * plan's row lock so an upload and a decide cannot interleave, and a plan
   * decided between the read and the touch is refused by the trigger with the
   * same 409.
   */
  async importTimplan(dto: ImportTimplanDto, user: AuthenticatedUser): Promise<ImportReport> {
    const line = fileRows(dto);
    return inFileRows(await this.importTimplanByPosition(dto, user, line), line);
  }

  private async importTimplanByPosition(dto: ImportTimplanDto, user: AuthenticatedUser, line: FileRow): Promise<ImportReport> {
    const schoolId = requireSchoolId(user);
    try {
      return await this.prisma.withRls(user, async (tx) => {
        const report: ImportReport & { updated: number } = {
          created: 0,
          updated: 0,
          skipped: 0,
          errors: [],
        };

        const plan = await tx.localTimplan.findUnique({
          where: { id: dto.localTimplanId },
          select: { id: true, name: true, status: true },
        });
        if (!plan) throw new NotFoundException({ message: 'Den lokala timplanen finns inte.', code: LOCAL_TIMPLAN_NOT_FOUND });
        if (plan.status === 'DECIDED') throw decidedTimplanConflict([plan.name]);
        await tx.localTimplan.update({ where: { id: plan.id }, data: { updatedAt: new Date() } });

        const writesNote = new Set(dto.columns ?? []).has('note');
        const subjects = await tx.subject.findMany({ select: { id: true, name: true, code: true } });
        const existing = await tx.localTimplanEntry.findMany({
          where: { localTimplanId: plan.id },
          select: { id: true, subjectId: true, gradeLevel: true, minutesPerWeek: true, note: true },
        });
        const existingByKey = new Map(existing.map((row) => [`${row.subjectId}:${row.gradeLevel}`, row]));

        // Resolve the whole file first and write after, so a file that would
        // grow the plan past the cap is refused before any cell moves.
        type Write =
          | { kind: 'create'; subjectId: string; gradeLevel: number; minutesPerWeek: number; note: string | null }
          | { kind: 'update'; id: string; data: { minutesPerWeek: number; note?: string | null } };
        const writes: Write[] = [];
        const seenAtRow = new Map<string, number>();
        for (const [index, row] of dto.rows.entries()) {
          const rowNumber = index + 1;

          const subject = this.resolveSubject(subjects, row.subject);
          if ('message' in subject) {
            report.errors.push({ row: rowNumber, message: subject.message });
            continue;
          }

          const key = `${subject.id}:${row.gradeLevel}`;
          const firstRow = seenAtRow.get(key);
          if (firstRow !== undefined) {
            report.errors.push({
              row: rowNumber,
              message: `Samma ämne och årskurs står redan på rad ${line(firstRow)}. Timplanen har en rad per ämne och årskurs — ta bort den ena raden.`,
            });
            continue;
          }
          seenAtRow.set(key, rowNumber);

          const note = row.note?.trim() || null;
          const current = existingByKey.get(key);
          if (!current) {
            writes.push({
              kind: 'create',
              subjectId: subject.id,
              gradeLevel: row.gradeLevel,
              minutesPerWeek: row.minutesPerWeek,
              note: writesNote ? note : null,
            });
            continue;
          }

          const values = {
            minutesPerWeek: row.minutesPerWeek,
            ...(writesNote ? { note } : {}),
          };
          if (
            current.minutesPerWeek === values.minutesPerWeek &&
            (!writesNote || current.note === note)
          ) {
            report.skipped += 1;
            continue;
          }
          writes.push({ kind: 'update', id: current.id, data: values });
        }

        // An import adds and updates and never deletes, so its 400-row cap
        // per FILE did not bound the PLAN: two files of 300 and 150 new cells
        // left a draft of 450, which the grid's wholesale save (PUT /entries,
        // the same 400) then refused for good. The cap is the plan's.
        const after = existing.length + writes.filter((write) => write.kind === 'create').length;
        if (after > LOCAL_TIMPLAN_MAX_ENTRIES) {
          throw new BadRequestException({
            message:
              `Filen skulle ge timplanen "${plan.name}" ${after} poster, och en timplan rymmer högst ` +
              `${LOCAL_TIMPLAN_MAX_ENTRIES}. Inget lästes in. Töm celler i planen eller ta bort rader ur filen.`,
            code: IMPORT_TIMPLAN_TOO_LARGE,
            params: { name: plan.name, after, max: LOCAL_TIMPLAN_MAX_ENTRIES },
          });
        }

        for (const write of writes) {
          if (write.kind === 'create') {
            await tx.localTimplanEntry.create({
              data: {
                schoolId,
                localTimplanId: plan.id,
                subjectId: write.subjectId,
                gradeLevel: write.gradeLevel,
                minutesPerWeek: write.minutesPerWeek,
                note: write.note,
              },
            });
            report.created += 1;
          } else {
            await tx.localTimplanEntry.update({ where: { id: write.id }, data: write.data });
            report.updated += 1;
          }
        }

        return report;
      });
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  // ---------------------------------------------------------------------------

  private async importPeople(
    rows: Array<{
      firstName: string;
      lastName: string;
      /** None only for a pupil (Personer utan e-postadress); the teachers file requires one. */
      email?: string | null;
      phone?: string | null;
      index?: number;
      studentGroupId?: string;
    }>,
    role: 'TEACHER' | 'STUDENT',
    user: AuthenticatedUser,
    /** Filled with the index of every row this call created, for a caller that writes more per row. */
    createdRows?: Set<number>,
    /** Filled with the index of every row that gave a pupil their address, and with every row of a pupil made with none. */
    addressRows?: { given: Set<number>; without: Set<number> },
    /** The pupils the school has with no address, for a students file: what a row without one, or with one now, is known by. */
    held: ReadonlyArray<{ id: string; firstName: string; lastName: string; studentGroupId: string | null }> = [],
  ): Promise<ImportReport> {
    const report: ImportReport = { created: 0, skipped: 0, errors: [] };
    const seenEmails = new Set<string>();

    // A pupil with no address is known by name and class: a second upload skips the pupils the school has with none, and a row that has
    // the address now gives it to the one of that name in that class.
    type Unaddressed = { id: string; first: string; last: string; group: string };
    const nameKey = (first: string, last: string, group: string | undefined): string =>
      `${this.normalizeName(first)}|${this.normalizeName(last)}|${group ?? ''}`;
    const unaddressed = new Map<string, Unaddressed[]>();
    for (const pupil of held) {
      const key = nameKey(pupil.firstName, pupil.lastName, pupil.studentGroupId ?? undefined);
      unaddressed.set(key, [...(unaddressed.get(key) ?? []), { id: pupil.id, first: pupil.firstName, last: pupil.lastName, group: pupil.studentGroupId ?? '' }]);
    }
    const seenWithoutAddress = new Set<string>();
    // The addresses a name in a class stands with in the file, each address once and "no address" as one of them: a name that stands with two addresses is two pupils of the file, and a pupil
    // with no address cannot be told from either (g732 F2). The same row twice (the same address) is one pupil, and is the second row's to say ("finns redan"), not a reason to give nobody an address.
    const addressesOfName = new Map<string, Set<string>>();
    for (const row of rows) {
      const key = nameKey(row.firstName, row.lastName, row.studentGroupId);
      addressesOfName.set(key, (addressesOfName.get(key) ?? new Set<string>()).add(row.email?.trim().toLowerCase() ?? ''));
    }
    const toWrite: PersonToWrite[] = [];

    for (const [position, row] of rows.entries()) {
      const rowNumber = (row.index ?? position) + 1;
      const address = row.email?.trim() ? row.email.trim() : null;
      const known = unaddressed.get(nameKey(row.firstName, row.lastName, row.studentGroupId)) ?? [];

      if (address === null) {
        // No address to know the pupil by: first name, last name and class. A pupil of that name in that class who is there already is
        // the one the file means, as a second upload of an address is; two rows of the file with the same name and class cannot be told
        // from two pupils, and are said so rather than one of them being dropped.
        if (role !== 'STUDENT') {
          report.errors.push({ row: rowNumber, message: 'E-postadress saknas. Bara elever och vårdnadshavare kan läggas upp utan adress.' });
          continue;
        }
        const key = nameKey(row.firstName, row.lastName, row.studentGroupId);
        if (seenWithoutAddress.has(key)) {
          report.errors.push({
            row: rowNumber,
            message: `Flera rader heter ${row.firstName.trim()} ${row.lastName.trim()} i samma klass och har ingen e-postadress, så de går inte att skilja åt. Lägg till eleven under Personer, eller ge raderna en adress.`,
          });
          continue;
        }
        seenWithoutAddress.add(key);
        if (known.length > 0) {
          report.skipped += 1; // already registered — idempotent re-upload
          continue;
        }
      } else {
        const email = address.toLowerCase();
        if (seenEmails.has(email)) {
          report.skipped += 1; // duplicated within the file itself
          continue;
        }
        seenEmails.add(email);
        // The address is new to the school, and a pupil of that name in that class has none: the one the school meant, now with an
        // address. More than one cannot be chosen between, in the register or in the file: a file with that name on two rows with two addresses has a second pupil
        // of that name, and giving the address to the one the school has would put it on whichever of the two the file lists first (g732 F2).
        if (role === 'STUDENT' && known.length > 0) {
          if (known.length > 1) {
            report.errors.push({
              row: rowNumber,
              message: `Det finns flera elever som heter ${row.firstName.trim()} ${row.lastName.trim()} i klassen och saknar e-postadress, så adressen kan inte läggas på rätt. Lägg adressen under Personer.`,
            });
            continue;
          }
          if ((addressesOfName.get(nameKey(row.firstName, row.lastName, row.studentGroupId))?.size ?? 0) > 1) {
            report.errors.push({
              row: rowNumber,
              message: `${row.firstName.trim()} ${row.lastName.trim()} står på flera rader i filen med olika adresser (eller en utan), och en elev med det namnet i klassen saknar e-postadress, så adressen kan inte läggas på rätt. Lägg adressen under Personer.`,
            });
            continue;
          }
          try {
            await this.users.update(known[0]!.id, { email: address }, user);
            report.updated = (report.updated ?? 0) + 1;
            addressRows?.given.add(row.index ?? position);
            unaddressed.delete(nameKey(row.firstName, row.lastName, row.studentGroupId));
          } catch (error) {
            if (error instanceof ConflictException) {
              report.skipped += 1; // the address is held by a pupil already
              continue;
            }
            report.errors.push({ row: rowNumber, message: rowRefusalText(error) });
            this.logger.warn(`CSV import row failed [role=${role}, row=${rowNumber}, ${errorLabel(error)}]`);
          }
          continue;
        }
      }

      // Written when every row is judged, 500 to a transaction (writePeople): the judging above reads nothing a person made earlier in the file (an address twice is
      // skipped above, whoever it was), so what a row is told does not depend on when its person is written.
      toWrite.push({
        errorsBefore: report.errors.length,
        rowNumber,
        index: row.index ?? position,
        address,
        person: {
          id: randomUUID(),
          role,
          firstName: row.firstName.trim(),
          lastName: row.lastName.trim(),
          email: address,
          phone: row.phone?.trim() || null,
          ...(row.studentGroupId !== undefined ? { studentGroupId: row.studentGroupId } : {}),
        },
      });
    }
    await this.writePeople(toWrite, user, report, createdRows, addressRows);
    return report;
  }

  /** Which of these people the table holds, asked up to three times (the connection that failed may be back in a moment): null when it cannot be read. */
  private async readBack(ids: string[], user: AuthenticatedUser): Promise<Set<string> | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      try {
        const rows = await this.prisma.withRls(user, (tx) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } }));
        return new Set(rows.map((row) => row.id));
      } catch {
        // Asked again.
      }
    }
    return null;
  }

  /**
   * The people of a file that were judged new, written as `UsersService.createUninvitedMany` writes them (E5a): one transaction for each 500 rows, the rows in pieces
   * (insert-pieces.ts), and not a transaction and five statements for each row. Each row is told what it was told when it was written one at a time: CREATED is created, KNOWN (the school already held the address)
   * is skipped as already registered, and a refusal is an error with the sentence `create` gave, except a Conflict, which is a skip as before.
   *
   * IF A BATCH FAILS (the database refused a row, or a connection went) nobody is lost or doubled. The batch is rolled back whole, or it committed and the answer was lost, or it is
   * STILL COMMITTING (a COMMIT takes its time after the connection that sent it is gone): reading the table says only what is committed at that moment, so it cannot decide, and a
   * pupil with no address has nothing but the id to be known by. The people that are there are CREATED; the others are written one at a time through `create`, as the whole file was
   * before, so that each row gets its own answer, **and with the id the batch gave them**: the primary key then makes a second write of a person whose batch commits meanwhile wait for it
   * and fail as a Conflict, and a Conflict is told from a school that already held the address by reading the id (the insert waited, so what is committed is what there is). Nobody is
   * written twice, whatever the batch did and whenever it commits.
   */
  private async writePeople(
    toWrite: readonly PersonToWrite[],
    user: AuthenticatedUser,
    report: ImportReport,
    createdRows: Set<number> | undefined,
    addressRows: { given: Set<number>; without: Set<number> } | undefined,
  ): Promise<void> {
    const created = (entry: PersonToWrite) => {
      report.created += 1;
      createdRows?.add(entry.index);
      if (entry.address === null) addressRows?.without.add(entry.index);
    };
    let refusedAtWrite = 0;
    // `sentence` is our own sentence for a row that is not an error to read (see below); every other refusal is told by rowRefusalText, and logged by its class.
    const refused = (entry: PersonToWrite, error: unknown, sentence?: string) => {
      if (error instanceof ConflictException) {
        report.skipped += 1; // already registered
        return;
      }
      const message = sentence ?? rowRefusalText(error);
      // In the place of the row in the file, among the errors of the judging: the report reads in the order it did when each row was written at once.
      report.errors.splice(entry.errorsBefore + refusedAtWrite, 0, { row: entry.rowNumber, message });
      refusedAtWrite += 1;
      this.logger.warn(`CSV import row failed [role=${entry.person.role}, row=${entry.rowNumber}, ${sentence ? 'unreadable' : errorLabel(error)}]`);
    };
    for (let at = 0; at < toWrite.length; at += UNINVITED_BATCH) {
      const part = toWrite.slice(at, at + UNINVITED_BATCH);
      let answers: UninvitedOutcome[] | null = null;
      let left = part;
      // Nobody could read what the batch did: a row that is written again and then fails for another reason than a Conflict is not known to be written or not.
      let unreadable = false;
      try {
        answers = await this.users.createUninvitedMany(part.map((entry) => entry.person), user);
      } catch (error) {
        this.logger.warn(`CSV import batch failed, written row by row [rows=${part.length}, error=${error instanceof Error ? error.name : 'unknown'}]`);
        // A COMMIT whose answer was lost wrote them: the people that are there are created, and the rest are written one at a time (with their ids: see above).
        const there = await this.readBack(part.map((entry) => entry.person.id), user);
        if (there !== null) for (const entry of part) if (there.has(entry.person.id)) created(entry);
        left = part.filter((entry) => !there?.has(entry.person.id));
        unreadable = there === null;
      }
      if (answers !== null) {
        for (const [index, entry] of part.entries()) {
          const answer = answers[index]!;
          if (answer.outcome === 'CREATED') created(entry);
          else if (answer.outcome === 'KNOWN') report.skipped += 1; // already registered
          else refused(entry, answer.error);
        }
        continue;
      }
      for (const entry of left) {
        try {
          await this.users.create(
            {
              role: entry.person.role,
              firstName: entry.person.firstName,
              lastName: entry.person.lastName,
              email: entry.person.email,
              phone: entry.person.phone,
              studentGroupId: entry.person.studentGroupId,
              // An import never emails anybody. Uploading a class list is
              // roster preparation, often weeks before term starts; the school
              // decides separately when those people are invited.
              sendInvitation: false,
            },
            user,
            { id: entry.person.id },
          );
          created(entry);
        } catch (error) {
          if (error instanceof ConflictException) {
            // The id (the batch that is committing, or was) or the address (the school's already). The write has waited for the other transaction to end, so the read is final.
            const there = await this.readBack([entry.person.id], user);
            if (there?.has(entry.person.id) || (there === null && entry.address === null)) {
              created(entry);
              continue;
            }
          } else if (unreadable && entry.address === null) {
            refused(entry, null, 'Det är okänt om raden sparades, för databasen svarade inte. Kontrollera under Personer och läs in filen igen.');
            continue;
          }
          refused(entry, error);
        }
      }
    }
  }

  /**
   * A subject cell matched against both columns a school might have written
   * in it — the code (MA) and the full name (Matematik).
   *
   * The two are searched together rather than code-first-then-name on purpose.
   * A precedence rule would quietly resolve the case where one string is one
   * subject's CODE and a different subject's NAME, and the school would never
   * learn that the timplan row went to the other subject than the one they
   * meant — a whole subject's lessons in the wrong place, discovered in
   * October. Every candidate is collected instead, and more than one is a row
   * error naming them all.
   */
  private resolveSubject(
    subjects: { id: string; name: string; code: string | null }[],
    written: string,
  ): { id: string } | { message: string } {
    const key = this.normalizeName(written);
    const matches = subjects.filter(
      (subject) =>
        this.normalizeName(subject.name) === key ||
        (!!subject.code && this.normalizeName(subject.code) === key),
    );

    if (matches.length === 0) {
      return {
        message: `Ämnet "${written}" finns inte. Ange ämnets kod eller namn precis som under Ämnen, eller importera ämnena först.`,
      };
    }
    if (matches.length > 1) {
      const named = matches
        .map((subject) =>
          subject.code ? `"${subject.name}" (kod ${subject.code})` : `"${subject.name}"`,
        )
        .join(' och ');
      return {
        message: `Ämnet "${written}" är tvetydigt: det matchar ${named}. Skriv något som bara passar ett av dem.`,
      };
    }
    return { id: matches[0]!.id };
  }

  /**
   * The period rules `TeachingRequirementsService.assertPeriodFitsYear`
   * enforces, returned as a message instead of thrown as a 400.
   *
   * Deliberately not a shared helper with that method: the two differ in what
   * a violation COSTS, and that is the whole point here. Through the API one
   * bad period is one rejected request. Through an import it would be one bad
   * cell rejecting a file of 300 rows, so the school fixes a date, re-uploads
   * everything, and finds the next bad date — one round trip per typo.
   *
   * `year` is null either because no row states a period, or because the
   * lookup found nothing, which under RLS means the year is not the caller's.
   * Silent in both cases, for the reason that method gives: the create is
   * about to be refused by the composite foreign key anyway, and answering
   * "outside its year" about a year the caller cannot see would confirm it
   * exists.
   */
  private describePeriodProblem(
    year: { startDate: Date; endDate: Date } | null,
    startDate: Date | null,
    endDate: Date | null,
  ): string | null {
    const asDate = (value: Date): string => value.toISOString().slice(0, 10);

    if (startDate && endDate && endDate < startDate) {
      return `Slutdatumet (${asDate(endDate)}) ligger före startdatumet (${asDate(startDate)}).`;
    }
    if (!year) return null;

    for (const [label, value] of [
      ['Startdatumet', startDate],
      ['Slutdatumet', endDate],
    ] as const) {
      if (value && (value < year.startDate || value > year.endDate)) {
        return (
          `${label} (${asDate(value)}) ligger utanför läsåret ` +
          `(${asDate(year.startDate)}–${asDate(year.endDate)}).`
        );
      }
    }
    return null;
  }

  /**
   * Whether an upload would change an existing requirement at all.
   *
   * Dates by timestamp, not by identity: Prisma hands back a fresh `Date` per
   * read, so `===` on two DATE columns holding the same day is false every
   * time, and every unchanged row would have counted as updated.
   */
  /**
   * Would writing `values` over `current` change anything?
   *
   * Only the fields `values` actually carries are compared. A field the file
   * had no column for is not going to be written, so a difference there is not
   * a change this upload makes — counting it would report "312 updated" for a
   * four-column file that altered nothing, and the count is the one thing a
   * school reads to decide whether the upload did what they meant.
   *
   * Dates compare on their timestamp rather than on identity: Prisma hands back
   * a fresh Date on every read, so `===` would call every unchanged row changed.
   */
  private requirementIsUnchanged(
    current: StoredRequirementValues,
    values: RequirementValues,
  ): boolean {
    const sameDay = (a: Date | null, b: Date | null): boolean =>
      (a === null) === (b === null) && (!a || !b || a.getTime() === b.getTime());

    if (current.lessonsPerWeek !== values.lessonsPerWeek) return false;
    if (current.minutesPerLesson !== values.minutesPerLesson) return false;
    if (values.lessonLengths !== undefined) {
      const stored = current.lessonLengths ?? [];
      const sent = values.lessonLengths;
      if (stored.length !== sent.length || stored.some((minutes, i) => minutes !== sent[i])) return false;
    }
    if ('minutesBefore' in values && current.minutesBefore !== values.minutesBefore) {
      return false;
    }
    if ('minutesAfter' in values && current.minutesAfter !== values.minutesAfter) {
      return false;
    }
    if ('teacherId' in values && current.teacherId !== values.teacherId) {
      return false;
    }
    if ('coTeacherId' in values && current.coTeacherId !== values.coTeacherId) {
      return false;
    }
    if (
      'teacherLoadPercent' in values &&
      current.teacherLoadPercent !== values.teacherLoadPercent
    ) {
      return false;
    }
    if (
      'coTeacherLoadPercent' in values &&
      current.coTeacherLoadPercent !== values.coTeacherLoadPercent
    ) {
      return false;
    }
    if ('recurrence' in values && current.recurrence !== values.recurrence) {
      return false;
    }
    if ('startDate' in values && !sameDay(current.startDate, values.startDate ?? null)) {
      return false;
    }
    if ('endDate' in values && !sameDay(current.endDate, values.endDate ?? null)) {
      return false;
    }
    return true;
  }

  /** Name matching is what humans expect: trimmed and case-insensitive. */
  private normalizeName(name: string): string {
    return name.trim().toLowerCase();
  }

  /**
   * A signature as it is compared: composed (NFC), trimmed, inner spaces collapsed and lower-cased, as the schedule
   * exchange compares one (exchange-plan.ts normalizeName). "ÅSÖ" typed as A + a combining ring looks like the post's
   * and is not the same string until it is composed, and the sentence for the row would then say that nobody holds a
   * signature that is plainly on the screen.
   */
  private normalizeSignature(signature: string): string {
    return signature.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  /**
   * The teacher a signature names this year, or the sentence for a row that names none: no active teacher holds
   * it, or two do (spellings that differ only in case). Kolumnmappning (X2).
   */
  private signatureProblem(
    bySignature: ReadonlyMap<string, string | null>,
    signature: string,
    coTeacher: boolean,
  ): { userId: string } | string {
    const found = bySignature.get(this.normalizeSignature(signature));
    const who = coTeacher ? ' (medlärare)' : '';
    if (found === undefined) {
      return `Ingen aktiv lärare med signaturen "${signature}"${who} det valda läsåret. Lägg in signaturen på lärarens tjänst först, eller lämna kolumnen tom.`;
    }
    if (found === null) {
      return `Signaturen "${signature}"${who} hör till mer än en lärare det valda läsåret (stavningar som bara skiljer i versaler). Rätta signaturerna på tjänsterna först.`;
    }
    return { userId: found };
  }
}

// ---------------------------------------------------------------------------
// The post half of a teachers file.
// ---------------------------------------------------------------------------

/** Whether the row says anything at all about a post. */
function statesAPost(row: ImportTeacherRowDto): boolean {
  return (
    (row.employmentPercent !== undefined && row.employmentPercent !== null) ||
    (row.reductionPercent !== undefined && row.reductionPercent !== null) ||
    (row.contractKind !== undefined && row.contractKind !== null) ||
    (row.signature !== undefined && row.signature !== null && row.signature.trim() !== '')
  );
}

/**
 * The two rules the post columns have among themselves, as a message: a post
 * is stated by its percentage or not at all, and the nedsättning sits inside
 * it (TeacherEmployments_reduction_within_employment, which the table can only
 * say as a 500).
 */
function describePostProblem(row: ImportTeacherRowDto): string | null {
  if (row.employmentPercent === undefined || row.employmentPercent === null) {
    return 'Raden anger nedsättning, avtalsform eller signatur men ingen tjänstgöringsgrad. Fyll i tjänstgöringsgraden eller lämna alla fyra kolumner tomma.';
  }
  const reduction = row.reductionPercent ?? 0;
  if (reduction > row.employmentPercent) {
    return `Nedsättningen (${reduction} %) kan inte vara större än tjänstgöringsgraden (${row.employmentPercent} %).`;
  }
  return null;
}

interface PostValues {
  employmentPercent: number;
  reductionPercent: number;
  contractKind: TeacherContractKind;
  signature: string | null;
}

/** The columns the file carries. The own target and the note are the dialog's. */
function postValues(row: ImportTeacherRowDto): PostValues {
  return {
    employmentPercent: row.employmentPercent as number,
    reductionPercent: row.reductionPercent ?? 0,
    contractKind: row.contractKind ?? 'FERIE',
    signature: row.signature?.trim() || null,
  };
}

/**
 * Whether writing the file's values over the stored post changes anything.
 * Decimals compare as numbers: Prisma hands back a Decimal object, and a
 * Decimal is never `===` to the number the file said.
 */
function postIsUnchanged(
  current: { employmentPercent: unknown; reductionPercent: unknown; contractKind: TeacherContractKind; signature: string | null },
  values: PostValues,
): boolean {
  return (
    Number(current.employmentPercent) === values.employmentPercent &&
    Number(current.reductionPercent) === values.reductionPercent &&
    current.contractKind === values.contractKind &&
    current.signature === values.signature
  );
}
