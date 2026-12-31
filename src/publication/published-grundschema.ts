import { insertInPieces } from '../common/insert-pieces';
import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { Role } from '../auth/enums/role.enum';
import { todayInZone } from '../common/utils/time';
import { exemptionsOf } from '../calendar/lesson-exemption';
import { effectiveSegments, type PublicationRange, type ValiditySegment } from './publication-validity';
import { publishModeOf } from './publish-mode';

/**
 * THE PUBLISHED GRUNDSCHEMA, for every reader that must not see a draft.
 *
 * In DIRECT the master lessons ARE what is published, and every reader reads
 * them as it always has. In DRAFT they are the admin's draft: RLS shows a
 * TEACHER, a pupil, a guardian and the SS12000 service none of them
 * (20261011100000), and the readers that answer about the grundschema itself —
 * the teacher's figure endpoints, the family statements, /activities — read
 * the snapshot the last publish took instead (PublishedLessons,
 * 20261011090000), in the shape of the master-lesson select they always made.
 */

/** A snapshot row in the master-lesson select's shape: a superset of every reader's select. */
export interface PublishedMaster {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  isParked: boolean;
  isLocked: boolean;
  isGenerated: boolean;
  /**
   * Förlagda poster: Generera wrote it from a förläggning (MasterLesson.
   * fromPlacement). Carried through the snapshot so a discarded draft puts a
   * placed lesson back as the placed lesson it was, not as an ordinary lock
   * beside its förläggning (review of #293, MEDEL-2). Absent reads false.
   */
  fromPlacement?: boolean;
  /**
   * Undantag med flit: the rules of the board the lesson stands against on purpose, by name. Carried through the snapshot so that a discarded
   * draft puts the lesson back as the exemption it was published as, and a publish says how many there are. Absent is none.
   */
  exemptFrom?: string[];
  /**
   * E6-2b: the lesson this one was split from (MasterLesson.splitOfId). A publication follows it to a lesson of the snapshot it carries from, while the snapshot lacks this one
   * (split-band.ts). Absent reads null.
   */
  splitOfId?: string | null;
  /**
   * S2b: what a lesson on the tray may keep of its calendar when the next publication takes the rest (tray-rows.ts). The draft's only (readDraftMasters): a
   * snapshot has none.
   */
  trayRows?: Prisma.JsonValue;
  extraGroups: { studentGroupId: string }[];
  participants: { studentId: string }[];
  subject: { id: string; name: string };
  /** `halfOfId` is read of the draft only (readDraftMasters), for pending-rows.ts: the class a half class is a half of. No snapshot, comparison or fingerprint reads it. */
  studentGroup: { id: string; name: string; halfOfId?: string | null };
}

const asDay = (value: Date): string => value.toISOString().slice(0, 10);

/**
 * The publications of a year that carry a snapshot, as validity ranges.
 *
 * Asked of app.publication_snapshot_ranges (20261011131000), not of the
 * table: a TEACHER reads no row of the publication log — its gates name the
 * draft and, under a staffing REFUSE, colleagues' findings — only these four
 * columns of the snapshot publications. The admin and the SS12000 service
 * ask the same function, so there is one rule for what a range is.
 */
export async function snapshotRanges(tx: PrismaClient, academicYearId: string): Promise<PublicationRange[]> {
  const rows = await tx.$queryRaw<{ id: string; publishedAt: Date; validFrom: Date; validTo: Date }[]>(
    Prisma.sql`SELECT "id", "publishedAt", "validFrom", "validTo" FROM app.publication_snapshot_ranges(${academicYearId}::uuid)`,
  );
  return rows.map((row) => ({
    id: row.id,
    publishedAt: row.publishedAt,
    validFrom: asDay(row.validFrom),
    validTo: asDay(row.validTo),
  }));
}

/**
 * The snapshot a reader of "the grundschema" is shown: the one valid today,
 * else the nearest one ahead, else the last one before — a teacher looking at
 * next term's figures in June reads what has been published for it.
 */
export function snapshotFor(segments: readonly ValiditySegment[], today: string): string | null {
  const now = segments.find((segment) => segment.from <= today && today <= segment.to);
  if (now) return now.publicationId;
  const ahead = segments.find((segment) => segment.from > today);
  if (ahead) return ahead.publicationId;
  return segments.length > 0 ? segments[segments.length - 1]!.publicationId : null;
}

/**
 * A snapshot's rows in the master-lesson shape, with every reference that no
 * longer exists mapped the way the live foreign key would have acted in
 * DIRECT: a deleted subject or group drops the row (CASCADE), a deleted
 * teacher, co-teacher or room becomes null (SET NULL), and extra groups and
 * named pupils keep only those that still exist. Sorted by id, as every
 * reader orders its own read.
 */
export async function readPublishedMasters(tx: PrismaClient, publicationId: string): Promise<PublishedMaster[]> {
  const rows = await tx.publishedLesson.findMany({
    where: { publicationId },
    orderBy: { masterLessonId: 'asc' },
  });
  if (rows.length === 0) return [];
  const ids = (pick: (row: (typeof rows)[number]) => (string | null)[]) => [
    ...new Set(rows.flatMap(pick).filter((id): id is string => id !== null)),
  ];
  const subjects = new Map(
    (
      await tx.subject.findMany({ where: { id: { in: ids((row) => [row.subjectId]) } }, select: { id: true, name: true } })
    ).map((row) => [row.id, row]),
  );
  const groups = new Map(
    (
      await tx.studentGroup.findMany({
        where: { id: { in: ids((row) => [row.studentGroupId, ...row.extraGroupIds]) } },
        select: { id: true, name: true },
      })
    ).map((row) => [row.id, row]),
  );
  const rooms = new Set(
    (await tx.room.findMany({ where: { id: { in: ids((row) => [row.roomId]) } }, select: { id: true } })).map((row) => row.id),
  );
  const people = new Set(
    (
      await tx.user.findMany({
        where: { id: { in: ids((row) => [row.teacherId, row.coTeacherId, ...row.studentIds]) } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );
  const out: PublishedMaster[] = [];
  for (const row of rows) {
    const subject = subjects.get(row.subjectId);
    const group = groups.get(row.studentGroupId);
    if (!subject || !group) continue;
    out.push({
      id: row.masterLessonId,
      academicYearId: row.academicYearId,
      subjectId: row.subjectId,
      studentGroupId: row.studentGroupId,
      teacherId: row.teacherId && people.has(row.teacherId) ? row.teacherId : null,
      coTeacherId: row.coTeacherId && people.has(row.coTeacherId) ? row.coTeacherId : null,
      roomId: row.roomId && rooms.has(row.roomId) ? row.roomId : null,
      dayOfWeek: row.dayOfWeek,
      startTime: row.startTime,
      endTime: row.endTime,
      recurrence: row.recurrence,
      startDate: row.startDate,
      endDate: row.endDate,
      isParked: row.isParked,
      isLocked: row.isLocked,
      isGenerated: row.isGenerated,
      fromPlacement: row.fromPlacement,
      exemptFrom: row.exemptFrom,
      splitOfId: row.splitOfId,
      extraGroups: row.extraGroupIds.filter((id) => groups.has(id)).sort().map((studentGroupId) => ({ studentGroupId })),
      participants: row.studentIds.filter((id) => people.has(id)).sort().map((studentId) => ({ studentId })),
      subject: { id: subject.id, name: subject.name },
      studentGroup: { id: group.id, name: group.name },
    });
  }
  return out;
}

/** Where a reader's grundschema came from: the masters, or a publication's snapshot. */
export type GrundschemaSource = { kind: 'LIVE' } | { kind: 'PUBLISHED'; publicationId: string | null };

export interface GrundschemaViewer {
  /** null for the SS12000 service principal. */
  role: Role | string | null;
  schoolId: string;
}

/**
 * The year's grundschema for a reader that must not see a draft.
 *
 * `live` is the reader's own master-lesson query, unchanged. For a
 * non-admin it runs FIRST: in DIRECT it returns the rows (RLS's predicate is
 * true) and nothing more is asked — the same statements as before. Only when
 * it finds nothing is the mode asked; in DRAFT the snapshot is read instead.
 * The admin reads the masters, the draft, except where `forFamilies` says the
 * answer goes to pupils and guardians (the stage statements), which read the
 * published grundschema whoever asks.
 */
export async function readGrundschema<T>(
  tx: PrismaClient,
  viewer: GrundschemaViewer,
  academicYearId: string,
  live: () => Promise<T[]>,
  options: { forFamilies?: boolean; timezone?: string } = {},
): Promise<{ rows: T[]; source: GrundschemaSource }> {
  const admin = viewer.role === Role.SCHOOL_ADMIN;
  if (admin && !options.forFamilies) return { rows: await live(), source: { kind: 'LIVE' } };
  if (!admin) {
    const rows = await live();
    if (rows.length > 0) return { rows, source: { kind: 'LIVE' } };
  }
  if ((await publishModeOf(tx, viewer.schoolId)) === 'DIRECT') {
    return { rows: admin ? await live() : [], source: { kind: 'LIVE' } };
  }
  const timezone =
    options.timezone ??
    (await tx.school.findUnique({ where: { id: viewer.schoolId }, select: { timezone: true } }))?.timezone ??
    'Europe/Stockholm';
  const today = asDay(todayInZone(timezone));
  const publicationId = snapshotFor(effectiveSegments(await snapshotRanges(tx, academicYearId)), today);
  const rows = publicationId === null ? [] : await readPublishedMasters(tx, publicationId);
  return { rows: rows as unknown as T[], source: { kind: 'PUBLISHED', publicationId } };
}

/** The fields a publish compares a master with its published row on (isParked is not one: parking moves nothing). */
export interface SlotFields {
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  roomId: string | null;
  teacherId: string | null;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
}

const time = (value: Date): string => value.toISOString().slice(11, 16);
const dayOrNull = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

export function slotChanged(before: SlotFields, after: SlotFields): boolean {
  return (
    before.dayOfWeek !== after.dayOfWeek ||
    time(before.startTime) !== time(after.startTime) ||
    time(before.endTime) !== time(after.endTime) ||
    before.roomId !== after.roomId ||
    before.teacherId !== after.teacherId ||
    before.recurrence !== after.recurrence ||
    dayOrNull(before.startDate) !== dayOrNull(after.startDate) ||
    dayOrNull(before.endDate) !== dayOrNull(after.endDate)
  );
}

/** Everything a snapshot holds, for "is the draft the published grundschema?". */
export function lessonDiffers(
  before: SlotFields & { coTeacherId: string | null; isParked: boolean; subjectId: string; studentGroupId: string; exemptFrom?: readonly string[]; extraGroups: { studentGroupId: string }[]; participants: { studentId: string }[] },
  after: SlotFields & { coTeacherId: string | null; isParked: boolean; subjectId: string; studentGroupId: string; exemptFrom?: readonly string[]; extraGroups: { studentGroupId: string }[]; participants: { studentId: string }[] },
): boolean {
  const ids = (list: { studentGroupId?: string; studentId?: string }[]) =>
    list.map((entry) => entry.studentGroupId ?? entry.studentId).sort().join(',');
  return (
    slotChanged(before, after) ||
    before.coTeacherId !== after.coTeacherId ||
    before.isParked !== after.isParked ||
    before.subjectId !== after.subjectId ||
    before.studentGroupId !== after.studentGroupId ||
    // An exemption given or taken back is a change of the draft although nothing moves: a discard would put it back.
    exemptionsOf(before.exemptFrom).join(',') !== exemptionsOf(after.exemptFrom).join(',') ||
    ids(before.extraGroups) !== ids(after.extraGroups) ||
    ids(before.participants) !== ids(after.participants)
  );
}

/** The year's masters in the PublishedMaster shape (the admin's draft). */
export function readDraftMasters(tx: PrismaClient, academicYearId: string): Promise<PublishedMaster[]> {
  return tx.masterLesson.findMany({
    where: { academicYearId },
    select: {
      id: true,
      academicYearId: true,
      subjectId: true,
      studentGroupId: true,
      teacherId: true,
      coTeacherId: true,
      roomId: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      recurrence: true,
      startDate: true,
      endDate: true,
      isParked: true,
      isLocked: true,
      isGenerated: true,
      fromPlacement: true,
      exemptFrom: true,
      splitOfId: true,
      trayRows: true,
      extraGroups: { select: { studentGroupId: true }, orderBy: { studentGroupId: 'asc' } },
      participants: { select: { studentId: true }, orderBy: { studentId: 'asc' } },
      subject: { select: { id: true, name: true } },
      studentGroup: { select: { id: true, name: true, halfOfId: true } },
    },
    orderBy: { id: 'asc' },
  });
}

/** Writes the masters as a publication's snapshot. */
export async function snapshotMasters(
  tx: PrismaClient,
  publication: { id: string; schoolId: string; academicYearId: string },
  masters: readonly PublishedMaster[],
): Promise<number> {
  if (masters.length === 0) return 0;
  const data: Prisma.PublishedLessonCreateManyInput[] = masters.map((master) => ({
    schoolId: publication.schoolId,
    publicationId: publication.id,
    academicYearId: publication.academicYearId,
    masterLessonId: master.id,
    subjectId: master.subjectId,
    studentGroupId: master.studentGroupId,
    teacherId: master.teacherId,
    coTeacherId: master.coTeacherId,
    roomId: master.roomId,
    dayOfWeek: master.dayOfWeek,
    startTime: master.startTime,
    endTime: master.endTime,
    isLocked: master.isLocked,
    isGenerated: master.isGenerated,
    fromPlacement: master.fromPlacement ?? false,
    ...(exemptionsOf(master.exemptFrom).length > 0 ? { exemptFrom: exemptionsOf(master.exemptFrom) } : {}),
    splitOfId: master.splitOfId ?? null,
    isParked: master.isParked,
    recurrence: master.recurrence,
    startDate: master.startDate,
    endDate: master.endDate,
    extraGroupIds: master.extraGroups.map((entry) => entry.studentGroupId),
    studentIds: master.participants.map((entry) => entry.studentId),
  }));
  // Written in pieces (common/insert-pieces.ts): the whole year's lessons in one createMany held the loop 0.4 s for a school of 2 000 pupils.
  const written = await insertInPieces(data, (piece) => tx.publishedLesson.createMany({ data: piece }));
  return written.reduce((sum, { count }) => sum + count, 0);
}

/**
 * Writes the year's lunch sittings as a publication's snapshot
 * (PublishedLunchSittings, 20261011130000): in DRAFT they are part of the
 * draft, and a refill must restore the meals that were published.
 *
 * With the weeks each holds (20270209090000): a class that eats at another
 * time in the spring has two rows for a weekday, and the snapshot keeps both
 * with their dates, so a refill lays each week's meal and not the last row's.
 */
export async function snapshotSittings(
  tx: PrismaClient,
  publication: { id: string; schoolId: string; academicYearId: string },
): Promise<number> {
  const sittings = await tx.lunchSitting.findMany({
    where: { academicYearId: publication.academicYearId },
    select: { studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true, startDate: true, endDate: true },
    orderBy: [{ studentGroupId: 'asc' }, { dayOfWeek: 'asc' }, { startDate: { sort: 'asc', nulls: 'first' } }],
  });
  if (sittings.length === 0) return 0;
  const data = sittings.map((sitting) => ({
    schoolId: publication.schoolId,
    publicationId: publication.id,
    academicYearId: publication.academicYearId,
    ...sitting,
  }));
  const written = await insertInPieces(data, (piece) => tx.publishedLunchSitting.createMany({ data: piece }));
  return written.reduce((sum, { count }) => sum + count, 0);
}

/** A publication's meals, a row whose group is gone dropped (the live CASCADE). */
export async function readPublishedSittings(
  tx: PrismaClient,
  publicationId: string,
): Promise<
  Array<{
    studentGroupId: string;
    dayOfWeek: number;
    startTime: Date;
    endTime: Date;
    startDate: Date | null;
    endDate: Date | null;
  }>
> {
  const rows = await tx.publishedLunchSitting.findMany({
    where: { publicationId },
    select: { studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true, startDate: true, endDate: true },
    orderBy: [{ studentGroupId: 'asc' }, { dayOfWeek: 'asc' }, { startDate: { sort: 'asc', nulls: 'first' } }],
  });
  if (rows.length === 0) return [];
  const groups = new Set(
    (
      await tx.studentGroup.findMany({
        where: { id: { in: [...new Set(rows.map((row) => row.studentGroupId))] } },
        select: { id: true },
      })
    ).map((group) => group.id),
  );
  return rows.filter((row) => groups.has(row.studentGroupId));
}
