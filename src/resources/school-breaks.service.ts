import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma, PrismaClient, SchoolBreak } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { CalendarService } from '../calendar/calendar.service';
import { tellNewMentors } from '../family/leave-notices';
import { gatheredInto, NotificationsService, type NoticeInput } from '../notifications/notifications.service';
import { requireSchoolId } from '../common/utils/request-context';
import { rethrowPrismaError, writeConflict } from '../common/utils/prisma-errors';
import { enterPublication, isLockTimeout, type PublishMode } from '../publication/publish-mode';
import { parseDateString } from '../common/utils/time';
import { readYearBoundsForShare } from './academic-year-bounds';
import {
  closeDays,
  closes,
  countKeptLessons,
  listExtraAndMoved,
  listLogged,
  readTakenLessons,
  type KeptLessons,
  type RemovedLesson,
} from './school-break-closing';
import { familyNotice, tellWithin } from './school-break-notices';
import { fillOpenedDays, openedDays, type NotRestored, type OpenedResult } from './school-break-opening';
import type {
  ApplySchoolCalendarDto,
  CalendarBreakDto,
  CreateSchoolBreakDto,
  PreviewSchoolBreaksDto,
  UpdateSchoolBreakDto,
} from './dto/school-break.dto';
import { DATE_OUTSIDE_ACADEMIC_YEAR, DATE_RANGE_ORDER, REQUEST_NOT_VALID } from '../common/problems';

/**
 * A break as the API states it: the two DATE columns as the plain YYYY-MM-DD
 * they are.
 *
 * The reasoning is teaching-requirements.service.ts's, unchanged — Prisma
 * hands back a `Date` and Nest serializes it as `2027-02-15T00:00:00.000Z`,
 * an instant with a Z nobody stored, which any client rendering it locally
 * reads as the previous day west of Greenwich. Reading the same row through
 * Supabase gives "2027-02-15", so leaving it would mean one field with two
 * formats decided by which door the value came through.
 */
export type SchoolBreakResponse = Omit<SchoolBreak, 'startDate' | 'endDate'> & {
  startDate: string;
  endDate: string;
};

/**
 * What a save did, and what the preview says it would do.
 *
 * `removedCalendarLessons` is the whole reason this endpoint is not a plain
 * CRUD write. Entering a sportlov silently throws away a week of published
 * lessons, and an admin who is not told that has no way to discover it except
 * by scrolling the calendar. The count travels back so the UI can say it
 * outright — "Sportlov sparat. 42 lektioner togs bort ur kalendern." —
 * rather than leaving the deletion to be found later and read as data loss.
 */
export interface SchoolBreakEffects {
  removedCalendarLessons: number;
  /** Of those, the ones the week did not have (added by hand, or moved there): named, since nothing will lay them again. */
  removedExtraOrMovedLessons: RemovedLesson[];
  /** Of those, the ones with a lektionslogg, which goes with its lesson. */
  removedLoggedLessons: RemovedLesson[];
  /** Of those, how many had a vikarie booked, and how many had a pupil moved in for the day. */
  lessonsWithSubstitute: number;
  lessonsWithMovedPupils: number;
  /** Questions to colleagues left with no lesson, and ended. */
  questionsClosed: number;
  /** Lessons that stay on the days closed: begun, cancelled already, or with a register. */
  keptLessons: KeptLessons;
  /** Lessons put back on days opened, and those laid there as inställda (a teacher or room taken, or a bulk avbokning in force). */
  restoredLessons: number;
  restoredCancelled: number;
  /** Days opened and left as they are, and why. */
  notRestored: NotRestored[];
  /** How many people the notice of this save reaches. */
  notified: number;
  /** The notices could not be written: the save stands. */
  notificationsFailed: boolean;
}

export type SchoolBreakWriteResult = SchoolBreakResponse & SchoolBreakEffects;

/** What one row of an applied calendar came to. */
export interface SchoolCalendarItemResult {
  /** The row's place in the list that was sent. */
  index: number;
  /** The lov it made or changed or already was; null for a made one in a dry run. */
  id: string | null;
  action: 'CREATED' | 'UPDATED' | 'UNCHANGED';
  /** Of the lessons taken (or, in a dry run, to be taken), those on this row's days and årskurser: one on two rows is counted in both. */
  removedCalendarLessons: number;
}

/**
 * What applying a calendar answers with: the rows, and the lessons it took
 * out of the published calendar in all, a lesson on two overlapping rows
 * counted once. With `dryRun` nothing was written, and the numbers are what
 * would have been.
 */
export interface SchoolCalendarResult extends Partial<SchoolBreakEffects> {
  dryRun: boolean;
  created: number;
  updated: number;
  unchanged: number;
  removedCalendarLessons: number;
  removedExtraOrMovedLessons: RemovedLesson[];
  items: SchoolCalendarItemResult[];
}

/**
 * A lov closes the pupils' days it covers, so a lov written may bring a
 * pending leave request within the delegation, and its mentor then decides
 * it (app.leave_school_days, Mentorns ledighetsbeslut). A create, and an
 * update of the dates or the årskurser, therefore tell the mentors they give
 * a request, once each, in their own transaction. A delete only opens days
 * again: a request it lengthens goes from a mentor to rektor and gives
 * nobody one.
 */
/** A write that closes or opens days waits for the school's publication lock (ten seconds at most), then takes what is on them and puts back what they gave. */
const WRITE_TIMEOUT_MS = 60_000;

/** What `settle` found: the answer without the notices' fate, and the notices still to be written. */
interface Settled {
  effects: Omit<SchoolBreakEffects, 'notificationsFailed'>;
  notices: NoticeInput[];
  /** The lessons taken, as the calendar's rows count them. */
  taken: Awaited<ReturnType<typeof closeDays>>;
}

/** Thrown inside the preview's transaction to roll it back while carrying its answer out. */
class Previewed extends Error {
  constructor(readonly effects: Settled['effects']) {
    super('preview');
  }
}

/** A calendar row as the writes read it. */
interface WantedRow {
  id: string | null;
  name: string;
  kind: 'HOLIDAY' | 'STAFF_DAY';
  startDate: Date;
  endDate: Date;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
}

/**
 * A row somebody else holds (a recipient's, a lesson's) is waited for this long and no longer by a write that holds the publication lock, which every other
 * grundschema write waits for; the write then answers 409 WRITE_CONFLICT with nothing saved.
 */
const boundLockWaits = (tx: Prisma.TransactionClient): Promise<number> => tx.$executeRaw`SELECT set_config('lock_timeout', '5s', true)`;

/** A lock waited out is a write that lost to another: nothing was saved, and it is tried again. */
function rethrowLovError(error: unknown): never {
  if (isLockTimeout(error)) throw writeConflict();
  return rethrowPrismaError(error);
}

@Injectable()
export class SchoolBreaksService {
  /**
   * NotificationsService is optional for the scripts and specs that build
   * this one by hand; without it a lov tells no mentor of the leave requests
   * it gives them (Nest always injects it).
   */
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    // Nest requires it (no @Optional): without it a lov taken back would fill nothing and say so to nobody. A script that builds the service by hand may leave it out.
    private readonly calendar?: CalendarService,
  ) {}

  /**
   * What the rows as they are now written did to the days: takes what is on
   * the days newly closed (school-break-closing.ts), puts back what the days
   * newly opened held (school-break-opening.ts), and makes the notices. The
   * one road of every write and of the preview, which rolls it back.
   */
  private async settle(
    tx: PrismaClient,
    user: AuthenticatedUser,
    args: { schoolId: string; mode: PublishMode; before: SchoolBreak[]; written: SchoolBreak[]; fill: boolean; notify: boolean; now: Date },
  ): Promise<Settled> {
    const { schoolId, mode, before, written, now } = args;
    const notices: NoticeInput[] = [];
    const tally = { questionsClosed: 0 };
    const actorId = user.userId ?? null;
    const taken = await closeDays(tx, {
      schoolId,
      rows: written,
      before,
      notifications: this.notifications ? gatheredInto(notices) : undefined,
      now,
      tally,
    });
    const keptLessons = await countKeptLessons(tx, schoolId, written, before, now);

    let restored: OpenedResult = { lessons: [], notRestored: [] };
    if (args.fill && this.calendar) {
      const opened = await openedDays(tx, before, (await tx.schoolBreak.findMany()) ?? []);
      restored = await fillOpenedDays(tx, this.calendar, { schoolId, mode, opened, userId: actorId, now });
    }

    let notified = 0;
    if (args.notify && this.notifications) {
      const notice = await familyNotice(tx, this.notifications, { schoolId, actorId, taken, written, laid: restored.lessons, removed: before });
      if (notice) {
        notices.push(notice);
        notified = notice.userIds.length;
      }
    }

    return {
      effects: {
        removedCalendarLessons: taken.length,
        removedExtraOrMovedLessons: await listExtraAndMoved(tx, schoolId, taken),
        removedLoggedLessons: await listLogged(tx, schoolId, taken),
        lessonsWithSubstitute: taken.filter((lesson) => (lesson.teachers ?? []).some((teacher) => teacher.role === 'SUBSTITUTE')).length,
        lessonsWithMovedPupils: taken.filter((lesson) => (lesson.participants ?? []).some((participant) => participant.moveId != null)).length,
        questionsClosed: tally.questionsClosed,
        keptLessons,
        restoredLessons: restored.lessons.filter((lesson) => lesson.status === 'SCHEDULED').length,
        restoredCancelled: restored.lessons.filter((lesson) => lesson.status !== 'SCHEDULED').length,
        notRestored: restored.notRestored,
        notified,
      },
      notices,
      taken,
    };
  }

  /** The save's notices, in the save's transaction (school-break-notices.ts); false when they are still to be written. */
  private tell(tx: PrismaClient, notices: readonly NoticeInput[]): Promise<boolean> {
    return this.notifications ? tellWithin(tx, this.notifications, notices) : Promise.resolve(true);
  }

  /** The notices the save could not write, written once it has committed; true when they were not then either. */
  private async failedToTell(user: AuthenticatedUser, told: boolean, notices: readonly NoticeInput[]): Promise<boolean> {
    if (told) return false;
    try {
      return !(await this.prisma.withRls(user, (tx) => this.tell(tx, notices)));
    } catch {
      return true;
    }
  }

  /**
   * The year's breaks, earliest first.
   *
   * Ordered by date rather than by `createdAt` like its neighbours: a lov list
   * is read as a calendar, and the order they were typed in is meaningless to
   * anyone but the person who typed them. `academicYearId` is a filter, not a
   * tenancy check — RLS confines the read to the caller's school, so a year id
   * from another school simply matches nothing.
   */
  list(
    academicYearId: string,
    user: AuthenticatedUser,
  ): Promise<SchoolBreakResponse[]> {
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.schoolBreak.findMany({
        where: { academicYearId },
        orderBy: [{ startDate: 'asc' }, { name: 'asc' }],
      });
      return rows.map((row) => this.toResponse(row));
    });
  }

  /**
   * The year is read inside the same transaction only to measure the range
   * against it — never to decide whether the id was the caller's to name. That
   * answer stays the database's: `SchoolBreaks` reaches its year through a
   * composite (id, schoolId) foreign key, which is the one check RLS could not
   * have made, because PostgreSQL runs referential integrity as the referenced
   * table's owner with row security off.
   *
   * The read takes FOR SHARE on the year, held until this lov commits, so a
   * year PATCH cannot narrow the bounds past it in between — see
   * readYearBoundsForShare.
   */
  async create(
    dto: CreateSchoolBreakDto,
    user: AuthenticatedUser,
  ): Promise<SchoolBreakWriteResult> {
    const schoolId = requireSchoolId(user);
    const startDate = parseDateString(dto.startDate);
    const endDate = parseDateString(dto.endDate);
    const minGradeLevel = dto.minGradeLevel ?? null;
    const maxGradeLevel = dto.maxGradeLevel ?? null;
    this.assertGradeSpanIsWhole(minGradeLevel, maxGradeLevel);

    try {
      const saved = await this.prisma.withRls(
        user,
        async (tx) => {
          // First, before anything is read: no publication lays a lesson while this takes them (school-break-closing.ts).
          const mode = await enterPublication(tx, schoolId);
          await boundLockWaits(tx);
          const year = await readYearBoundsForShare(tx, dto.academicYearId);
          this.assertRangeFitsYear(year, startDate, endDate);

          const before = (await tx.schoolBreak.findMany()) ?? [];
          const created = await tx.schoolBreak.create({
            data: {
              schoolId,
              academicYearId: dto.academicYearId,
              name: dto.name,
              ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
              startDate,
              endDate,
              minGradeLevel,
              maxGradeLevel,
            },
          });

          const settled = await this.settle(tx, user, {
            schoolId,
            mode,
            before,
            written: [created],
            fill: dto.fill !== false,
            notify: dto.notify !== false,
            now: new Date(),
          });
          if (this.notifications) await tellNewMentors(this.notifications, tx, schoolId);
          return { row: created, settled, told: await this.tell(tx, settled.notices) };
        },
        { timeoutMs: WRITE_TIMEOUT_MS },
      );
      return {
        ...this.toResponse(saved.row),
        ...saved.settled.effects,
        notificationsFailed: await this.failedToTell(user, saved.told, saved.settled.notices),
      };
    } catch (error) {
      rethrowLovError(error);
    }
  }

  /**
   * A whole calendar in one write (Skolans kalender): the red days the year
   * has, a proposal for its lov, a municipality's file, each row a lov to make
   * or, with an `id`, one to move.
   *
   * ONE TRANSACTION, ALL OR NOTHING. A list that stopped at its seventh row
   * would leave a year with half a calendar and an admin who has to find which
   * half; one row outside the läsår refuses all of them, and says which. The
   * year is read FOR SHARE once (readYearBoundsForShare), as create does.
   *
   * A ROW THAT IS ALREADY THERE IS NOT WRITTEN AGAIN. The same name, kind, days
   * and årskurser as a lov of the year (a file read twice, a double click) is
   * `UNCHANGED`, writes nothing and takes no lesson: its lessons went when it
   * was made. Two equal rows in one list are one.
   *
   * THE DAYS ARE CLOSED THE WAY A SINGLE WRITE CLOSES THEM
   * (school-break-closing.ts), after every row is written, against the lov as
   * they stood before the list, so a lesson on two overlapping rows is taken
   * once. `dryRun` reads the same lessons with the same function and writes
   * nothing: what the admin reads before the rows are saved is what the save
   * then answers with, to the lesson.
   *
   * The mentors are told once, as a create tells them (leave-notices.ts).
   */
  async applyCalendar(
    dto: ApplySchoolCalendarDto,
    user: AuthenticatedUser,
  ): Promise<SchoolCalendarResult> {
    const schoolId = requireSchoolId(user);
    const dryRun = dto.dryRun === true;
    const wanted = this.wantedRows(dto.breaks);

    try {
      const done = await this.prisma.withRls(user, async (tx) => {
        // A dry run writes nothing and waits for nobody.
        const mode = dryRun ? null : await enterPublication(tx, schoolId);
        if (!dryRun) await boundLockWaits(tx);
        const year = await this.fitYear(tx, dto.academicYearId, wanted);

        // Every lov of the school as it stood before this list: what is closed already is not taken again.
        const before = (await tx.schoolBreak.findMany()) ?? [];
        const { items, touched, touchedIndex, datesMoved } = await this.writeRows(tx, { schoolId, academicYearId: dto.academicYearId, year, before, wanted, dryRun });

        const now = new Date();
        const settled =
          mode === null
            ? null
            : await this.settle(tx, user, { schoolId, mode, before, written: touched, fill: dto.fill !== false, notify: dto.notify !== false, now });
        const taken = settled ? settled.taken : await readTakenLessons(tx, schoolId, touched, before, now);
        for (const [place, row] of touched.entries()) {
          items[touchedIndex[place]!]!.removedCalendarLessons = taken.filter((lesson) =>
            closes(row, lesson.date, lesson.studentGroup?.gradeLevel),
          ).length;
        }
        if (!dryRun && this.notifications && datesMoved) await tellNewMentors(this.notifications, tx, schoolId);

        const count = (action: SchoolCalendarItemResult['action']) =>
          items.filter((item) => item.action === action).length;
        return {
          result: {
            dryRun,
            created: count('CREATED'),
            updated: count('UPDATED'),
            unchanged: count('UNCHANGED'),
            ...(settled
              ? settled.effects
              : {
                  removedCalendarLessons: taken.length,
                  removedExtraOrMovedLessons: await listExtraAndMoved(tx, schoolId, taken),
                  removedLoggedLessons: await listLogged(tx, schoolId, taken),
                }),
            items,
          },
          notices: settled?.notices ?? [],
          told: settled ? await this.tell(tx, settled.notices) : true,
        };
      }, dryRun ? undefined : { timeoutMs: WRITE_TIMEOUT_MS });
      if (dryRun) return done.result;
      return { ...done.result, notificationsFailed: await this.failedToTell(user, done.told, done.notices) };
    } catch (error) {
      rethrowLovError(error);
    }
  }

  /**
   * What a save would do, without doing it: the same writes and the same
   * `settle`, rolled back. It holds the publication lock while it walks, as a
   * save does, so what it counts is what is there.
   */
  async preview(dto: PreviewSchoolBreaksDto, user: AuthenticatedUser): Promise<SchoolBreakEffects> {
    const schoolId = requireSchoolId(user);
    const wanted = this.wantedRows(dto.breaks);

    try {
      return await this.prisma.withRls(
        user,
        async (tx): Promise<never> => {
          const mode = await enterPublication(tx, schoolId);
          await boundLockWaits(tx);
          const year = await this.fitYear(tx, dto.academicYearId, wanted);
          const before = (await tx.schoolBreak.findMany()) ?? [];
          for (const id of new Set(dto.removeIds ?? [])) {
            if (!before.some((row) => row.id === id && row.academicYearId === dto.academicYearId)) {
              throw new NotFoundException('The requested record does not exist.');
            }
            await tx.schoolBreak.delete({ where: { id } });
          }
          const { touched } = await this.writeRows(tx, { schoolId, academicYearId: dto.academicYearId, year, before, wanted, dryRun: false });
          const settled = await this.settle(tx, user, { schoolId, mode, before, written: touched, fill: true, notify: true, now: new Date() });
          throw new Previewed(settled.effects);
        },
        { timeoutMs: WRITE_TIMEOUT_MS },
      );
    } catch (error) {
      if (error instanceof Previewed) return { ...error.effects, notificationsFailed: false };
      rethrowLovError(error);
    }
  }

  private wantedRows(rows: readonly CalendarBreakDto[]): WantedRow[] {
    const wanted = rows.map((row) => ({
      id: row.id ?? null,
      name: row.name,
      kind: row.kind ?? ('HOLIDAY' as const),
      startDate: parseDateString(row.startDate),
      endDate: parseDateString(row.endDate),
      minGradeLevel: row.minGradeLevel ?? null,
      maxGradeLevel: row.maxGradeLevel ?? null,
    }));
    for (const row of wanted) {
      this.assertGradeSpanIsWhole(row.minGradeLevel, row.maxGradeLevel);
    }
    return wanted;
  }

  /** The läsår read once FOR SHARE, and every row inside it, or the refusal of the first that is not. */
  private async fitYear(tx: PrismaClient, academicYearId: string, wanted: readonly WantedRow[]) {
    const year = await readYearBoundsForShare(tx, academicYearId);
    wanted.forEach((row, index) => {
      try {
        this.assertRangeFitsYear(year, row.startDate, row.endDate);
      } catch (error) {
        // Which row, because a list of sixty with one outside the year is
        // otherwise a refusal to find by eye.
        if (error instanceof BadRequestException) {
          // The inner refusal's code and params go with it, so the page words it in the reader's language, and says which row by its name (K2c: the wrapper used to drop the code).
          const inner = error.getResponse() as { code?: string; params?: Record<string, string | number> };
          throw new BadRequestException({ message: `breaks[${index}]: ${error.message}`, code: inner.code, params: { ...inner.params, breakName: row.name } });
        }
        throw error;
      }
    });
    return year;
  }

  /** The rows of a calendar made or moved (or, in a dry run, only counted): those that change, and what each came to. */
  private async writeRows(
    tx: PrismaClient,
    args: {
      schoolId: string;
      academicYearId: string;
      year: { startDate: Date; endDate: Date } | null;
      before: SchoolBreak[];
      wanted: readonly WantedRow[];
      dryRun: boolean;
    },
  ): Promise<{ items: SchoolCalendarItemResult[]; touched: SchoolBreak[]; touchedIndex: number[]; datesMoved: boolean }> {
    const { schoolId, academicYearId, year, before, wanted, dryRun } = args;
        const stored = before.filter((row) => row.academicYearId === academicYearId);
        const storedById = new Map(stored.map((row) => [row.id, row]));
        const keyOf = (row: {
          name: string;
          kind: string;
          startDate: Date;
          endDate: Date;
          minGradeLevel: number | null;
          maxGradeLevel: number | null;
        }): string =>
          [
            row.name.trim().toLowerCase(),
            row.kind,
            row.startDate.getTime(),
            row.endDate.getTime(),
            row.minGradeLevel,
            row.maxGradeLevel,
          ].join('|');
        const alreadyThere = new Map(stored.map((row) => [keyOf(row), row]));

        const items: SchoolCalendarItemResult[] = [];
        const touched: SchoolBreak[] = [];
        const touchedIndex: number[] = [];
        const madeInThisList = new Map<string, number>();
        let datesMoved = false;
        let yearSeen: boolean | undefined;

        for (const [index, row] of wanted.entries()) {
          if (row.id !== null) {
            const current = storedById.get(row.id);
            // Another school's lov and a missing one answer alike, as update does.
            if (!current) throw new NotFoundException('The requested record does not exist.');
            if (keyOf(current) === keyOf(row)) {
              items.push({ index, id: current.id, action: 'UNCHANGED', removedCalendarLessons: 0 });
              continue;
            }
            const next = dryRun
              ? { ...current, ...row, id: current.id }
              : await tx.schoolBreak.update({
                  where: { id: current.id },
                  data: {
                    name: row.name,
                    kind: row.kind,
                    startDate: row.startDate,
                    endDate: row.endDate,
                    minGradeLevel: row.minGradeLevel,
                    maxGradeLevel: row.maxGradeLevel,
                  },
                });
            datesMoved ||=
              current.startDate.getTime() !== row.startDate.getTime() ||
              current.endDate.getTime() !== row.endDate.getTime() ||
              current.minGradeLevel !== row.minGradeLevel ||
              current.maxGradeLevel !== row.maxGradeLevel;
            touched.push(next as SchoolBreak);
            touchedIndex.push(items.length);
            items.push({ index, id: current.id, action: 'UPDATED', removedCalendarLessons: 0 });
            continue;
          }

          const key = keyOf(row);
          const there = alreadyThere.get(key);
          if (there) {
            items.push({ index, id: there.id, action: 'UNCHANGED', removedCalendarLessons: 0 });
            continue;
          }
          const twin = madeInThisList.get(key);
          if (twin !== undefined) {
            items.push({ index, id: items[twin]!.id, action: 'UNCHANGED', removedCalendarLessons: 0 });
            continue;
          }
          madeInThisList.set(key, items.length);
          datesMoved = true;
          if (dryRun) {
            // A year the caller cannot see (under RLS, a year of another school or none): the write is refused by the composite foreign key, and the dry run answers as the
            // write does, with the same refusal and no more, and not with a count of lessons for a year it never found (g498 L-6). The bounds are read FOR SHARE, which a
            // role that cannot write the year (a teacher) is not given either: it reads the year plainly, once, and a year it can see is counted as before.
            if (year === null) {
              yearSeen ??= (await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { id: true } })) !== null;
              if (!yearSeen) throw new ConflictException('The operation references a record that does not exist.');
            }
            touched.push({ ...row, id: '', schoolId, academicYearId: academicYearId } as unknown as SchoolBreak);
            touchedIndex.push(items.length);
            items.push({ index, id: null, action: 'CREATED', removedCalendarLessons: 0 });
            continue;
          }
          const created = await tx.schoolBreak.create({
            data: {
              schoolId,
              academicYearId: academicYearId,
              name: row.name,
              kind: row.kind,
              startDate: row.startDate,
              endDate: row.endDate,
              minGradeLevel: row.minGradeLevel,
              maxGradeLevel: row.maxGradeLevel,
            },
          });
          touched.push(created);
          touchedIndex.push(items.length);
          items.push({ index, id: created.id, action: 'CREATED', removedCalendarLessons: 0 });
        }

        return { items, touched, touchedIndex, datesMoved };
  }

  /**
   * A move closes the days it newly covers, and no others: a lov takes what lay
   * on a day when the day was closed, and never what is laid there after
   * (school-break-closing.ts), which is laid on purpose (an extra lesson on a
   * lov day). A save that moves nothing, a rename, takes nothing. What must not
   * happen is a publication laying lessons on the days while they are being
   * closed, and the publication lock settles that.
   *
   * What an update cannot do is put lessons BACK. Narrowing a lov from a week
   * to a day, or from the whole school to åk 9, does not restore the lessons
   * the wider version deleted — they were rows, not a view, and nothing
   * remembers what they were. The UI has to say so before it saves a
   * narrowing; the service cannot help it there.
   */
  async update(
    id: string,
    dto: UpdateSchoolBreakDto,
    user: AuthenticatedUser,
  ): Promise<SchoolBreakWriteResult> {
    const startDate =
      dto.startDate !== undefined ? parseDateString(dto.startDate) : undefined;
    const endDate =
      dto.endDate !== undefined ? parseDateString(dto.endDate) : undefined;
    const schoolId = requireSchoolId(user);

    try {
      const saved = await this.prisma.withRls(user, async (tx) => {
        const mode = await enterPublication(tx, schoolId);
        await boundLockWaits(tx);
        // The range is checked as it will END UP, not as it arrived: a PATCH
        // carrying only `endDate` still has to be measured against the
        // `startDate` already on the row, or half a lov escapes its läsår
        // simply by being moved one field at a time.
        const existing = await tx.schoolBreak.findUnique({
          where: { id },
          select: {
            academicYearId: true,
            startDate: true,
            endDate: true,
            minGradeLevel: true,
            maxGradeLevel: true,
          },
        });
        // Nothing to measure against, and nothing to say about it: the update
        // below answers an unknown or cross-tenant id with its own 404.
        if (existing) {
          // The year in a read of its own rather than joined to the break, so
          // the lock falls on the year's row, which is what a year PATCH waits
          // on (readYearBoundsForShare). The id needs no lock: no PATCH moves a
          // lov to another year.
          this.assertRangeFitsYear(
            await readYearBoundsForShare(tx, existing.academicYearId),
            startDate ?? existing.startDate,
            endDate ?? existing.endDate,
          );
          this.assertGradeSpanIsWhole(
            dto.minGradeLevel !== undefined
              ? (dto.minGradeLevel ?? null)
              : existing.minGradeLevel,
            dto.maxGradeLevel !== undefined
              ? (dto.maxGradeLevel ?? null)
              : existing.maxGradeLevel,
          );
        }

        const before = (await tx.schoolBreak.findMany()) ?? [];
        const updated = await tx.schoolBreak.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
            ...(startDate !== undefined ? { startDate } : {}),
            ...(endDate !== undefined ? { endDate } : {}),
            ...(dto.minGradeLevel !== undefined
              ? { minGradeLevel: dto.minGradeLevel }
              : {}),
            ...(dto.maxGradeLevel !== undefined
              ? { maxGradeLevel: dto.maxGradeLevel }
              : {}),
          },
        });

        // The row Prisma hands back, not a merge of dto and `existing`: what is
        // closed is judged by what the table now holds, and one of those two is
        // a reconstruction that can drift from it.
        const settled = await this.settle(tx, user, {
          schoolId,
          mode,
          before,
          written: [updated],
          fill: dto.fill !== false,
          notify: dto.notify !== false,
          now: new Date(),
        });
        const daysMove =
          startDate !== undefined ||
          endDate !== undefined ||
          dto.minGradeLevel !== undefined ||
          dto.maxGradeLevel !== undefined;
        if (this.notifications && daysMove) await tellNewMentors(this.notifications, tx, updated.schoolId);
        return { row: updated, settled, told: await this.tell(tx, settled.notices) };
      }, { timeoutMs: WRITE_TIMEOUT_MS });
      return {
        ...this.toResponse(saved.row),
        ...saved.settled.effects,
        notificationsFailed: await this.failedToTell(user, saved.told, saved.settled.notices),
      };
    } catch (error) {
      rethrowLovError(error);
    }
  }

  /**
   * The lov goes, and the days it alone closed open: they are filled in again
   * where they can be (school-break-opening.ts), in the same save.
   */
  async remove(id: string, user: AuthenticatedUser, options: { fill?: boolean; notify?: boolean } = {}): Promise<SchoolBreakEffects> {
    const schoolId = requireSchoolId(user);
    try {
      const saved = await this.prisma.withRls(
        user,
        async (tx) => {
          const mode = await enterPublication(tx, schoolId);
          await boundLockWaits(tx);
          const before = (await tx.schoolBreak.findMany()) ?? [];
          await tx.schoolBreak.delete({ where: { id } });
          const settled = await this.settle(tx, user, {
            schoolId,
            mode,
            before,
            written: [],
            fill: options.fill !== false,
            notify: options.notify !== false,
            now: new Date(),
          });
          return { settled, told: await this.tell(tx, settled.notices) };
        },
        { timeoutMs: WRITE_TIMEOUT_MS },
      );
      return { ...saved.settled.effects, notificationsFailed: await this.failedToTell(user, saved.told, saved.settled.notices) };
    } catch (error) {
      rethrowLovError(error);
    }
  }

  /**
   * The two things about the range the columns cannot say for themselves.
   *
   * Ordering is a CHECK on the table already, but a CHECK violation arrives as
   * a raw constraint error and leaves as a 500 — true, useless, and not the
   * caller's fault. Repeated here so the answer names the field.
   *
   * Containment could not have been a CHECK at all: the year's bounds live in
   * another table and a CHECK cannot follow a foreign key. Without it a lov
   * can be entered in the wrong läsår entirely — and unlike a mis-dated
   * teaching requirement, which merely generates nothing, this one DELETES.
   * "Sportlov v.9" typed with the previous year still in the date picker would
   * take out a week of lessons in a year the admin was not even looking at.
   *
   * `year` is null when the lookup found nothing, which under RLS means the
   * year is not the caller's. Deliberately silent, exactly as
   * `assertPeriodFitsYear` is: the insert behind this is about to be refused
   * by the composite foreign key anyway, and answering "outside its year"
   * about a year the caller cannot see would confirm that it exists.
   */
  private assertRangeFitsYear(
    year: { startDate: Date; endDate: Date } | null,
    startDate: Date,
    endDate: Date,
  ): void {
    if (endDate < startDate) {
      throw new BadRequestException({ message: 'endDate must not be before startDate.', code: DATE_RANGE_ORDER });
    }
    if (!year) return;

    const asDate = (value: Date): string => value.toISOString().slice(0, 10);
    for (const [field, value] of [
      ['startDate', startDate],
      ['endDate', endDate],
    ] as const) {
      if (value < year.startDate || value > year.endDate) {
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

  /**
   * Both year bounds or neither, and in order.
   *
   * Same two CHECKs as the table, restated for the same reason the ordering
   * above is: a constraint violation is a 500 that names a constraint. Half a
   * span is worth refusing rather than coercing — "from åk 4" with no upper
   * bound could mean 4-9 or it could be a form the admin has not finished, and
   * the two differ by however many classes lose a week of lessons.
   */
  private assertGradeSpanIsWhole(
    minGradeLevel: number | null,
    maxGradeLevel: number | null,
  ): void {
    if ((minGradeLevel === null) !== (maxGradeLevel === null)) {
      throw new BadRequestException(
        { message: 'State both minGradeLevel and maxGradeLevel, or neither.', code: REQUEST_NOT_VALID, params: { reason: 'STATE_BOTH_MINGRADELEVEL_AND_MAXGRADELEV' } },
      );
    }
    if (
      minGradeLevel !== null &&
      maxGradeLevel !== null &&
      minGradeLevel > maxGradeLevel
    ) {
      throw new BadRequestException(
        { message: 'minGradeLevel must not be greater than maxGradeLevel.', code: REQUEST_NOT_VALID, params: { reason: 'MINGRADELEVEL_MUST_NOT_BE_GREATER' } },
      );
    }
  }

  /**
   * `toISOString().slice(0, 10)` rather than a locale format: Prisma reads a
   * DATE column as midnight UTC, so the first ten characters are the stored
   * date itself whatever the server's timezone. A local formatter would print
   * the previous day for any server west of Greenwich — the exact error this
   * shape exists to remove, reintroduced one layer down.
   */
  private toResponse(row: SchoolBreak): SchoolBreakResponse {
    return {
      ...row,
      startDate: row.startDate.toISOString().slice(0, 10),
      endDate: row.endDate.toISOString().slice(0, 10),
    };
  }
}
