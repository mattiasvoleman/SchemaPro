import type { LessonRecurrence, PrismaClient } from '@prisma/client';
import { blockPlacementsRefusal, requirementPlacementsRefusal, writeConflictState } from '../common/utils/prisma-errors';
import { judgePlacementTeachersNow } from '../requirement-placements/placement-teachers';
import type { PlacementLock } from '../common/placement-locks';

/*
 * A LESSON THAT WAS WRITTEN FROM A FÖRLÄGGNING, AND THAT THE RUN CUTS AT ITS DATE.
 *
 * A förläggning is the school's day, hour and room for one of a post's lessons, and the lesson Generera or *Skriv in det* wrote from it is its own: replaced by the next write.
 * A cut ends that, since the engine plans no windows: both halves are the school's from then on, as every cut lesson is. Left standing, the förläggning would be laid a second
 * time beside the two halves that are kept, and Generera would refuse the whole school for a post asked for more than it has. So the run takes the förläggning away with the
 * cut and marks the halves as written from none; *Ångra allt* lays the förläggning back where the lesson comes out as the run found it. (A school cannot cut such a lesson by
 * hand: *Dela lektion* refuses a placed one. And a new läsår carries no förläggning over.)
 */

export type PlacementRecord = {
  id: string;
  requirementId: string;
  dayOfWeek: number;
  startTime: string;
  minutes: number;
  roomId: string | null;
  recurrence: LessonRecurrence;
  /** Whose row it was, as a role and never an id: a run's items name no person. `LEAD`: the lesson's own teacher, neither of the two. */
  teacher: PlacementTeacher;
};

export type PlacementTeacher = 'FROM' | 'TO' | 'LEAD' | null;

export type BlockPlacementRecord = {
  id: string;
  blockId: string;
  academicYearId: string;
  dayOfWeek: number;
  startTime: string;
  minutes: number;
  recurrence: LessonRecurrence;
  rooms: { id: string; requirementId: string; roomId: string }[];
};

/**
 * A förläggning means the post's teacher at its day and hour, so a placed lesson left with the leaving teacher, while its post goes over, means the successor at a time they
 * do not have: Generera refuses the year (PLACEMENTS_REFUSED_SUMMARY) for as long as the lesson stands. These are the reasons for leaving it that the förläggning is judged
 * by too; a rast duty or a behörighet is not.
 */
export const REFUSES_THE_PLACEMENT_TOO: ReadonlySet<string> = new Set(['LESSON', 'CHANGEOVER', 'UNAVAILABLE', 'OTHER_SCHOOL']);

/** What a lesson's item keeps of the förläggningar the cut took away. */
export type TakenPlacements = {
  fp: true;
  pl?: PlacementRecord[];
  bpl?: BlockPlacementRecord[];
};

export interface CutLessonOfPlacement {
  id: string;
  studentGroupId: string;
  subjectId: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  roomId: string | null;
  teacherId: string | null;
  fromPlacement: boolean;
}

const clock = (value: Date): string => value.toISOString().slice(11, 16);
const timeOf = (hhmm: string): Date => new Date(`1970-01-01T${hhmm}:00.000Z`);
const minutesOf = (value: Date): number => value.getUTCHours() * 60 + value.getUTCMinutes();

/**
 * Takes away the förläggningar the cut lessons were written from. `lessons` are the lessons as they stood before the cut, of which those written from a förläggning are read
 * here; `fromId` and `toId` are the run's two teachers, for a shared post's row, whose teacher the post's change has already moved. Answers by lesson id.
 */
export async function takePlacements(
  tx: PrismaClient,
  run: { academicYearId: string; fromId: string; toId: string },
  lessons: readonly CutLessonOfPlacement[],
): Promise<Map<string, TakenPlacements>> {
  const taken = new Map<string, TakenPlacements>();
  const written = lessons.filter((lesson) => lesson.fromPlacement);
  if (written.length === 0) return taken;
  const whose = (teacherId: string | null): PlacementTeacher => (teacherId === null ? null : teacherId === run.fromId ? 'FROM' : teacherId === run.toId ? 'TO' : 'LEAD');
  const posts = await tx.teachingRequirement.findMany({
    where: { academicYearId: run.academicYearId, OR: written.map((lesson) => ({ studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId })) },
    select: { id: true, studentGroupId: true, subjectId: true, blockId: true },
  });
  const rows = await tx.teachingRequirementPlacement.findMany({
    where: { requirementId: { in: posts.map((post) => post.id) } },
    select: { id: true, requirementId: true, dayOfWeek: true, startTime: true, minutes: true, roomId: true, recurrence: true, teacherId: true },
    orderBy: { id: 'asc' },
  });
  const blockIds = posts.flatMap((post) => (post.blockId === null ? [] : [post.blockId]));
  const blockRows =
    blockIds.length === 0
      ? []
      : await tx.teachingBlockPlacement.findMany({
          where: { academicYearId: run.academicYearId, blockId: { in: blockIds } },
          select: { id: true, blockId: true, academicYearId: true, dayOfWeek: true, startTime: true, minutes: true, recurrence: true, rooms: { select: { id: true, requirementId: true, roomId: true }, orderBy: { id: 'asc' } } },
          orderBy: { id: 'asc' },
        });
  const gone = new Set<string>();
  const blockGone = new Map<string, BlockPlacementRecord>();
  for (const lesson of written) {
    const post = posts.find((row) => row.studentGroupId === lesson.studentGroupId && row.subjectId === lesson.subjectId);
    const record: TakenPlacements = { fp: true };
    const sameSlot = (row: { dayOfWeek: number; startTime: Date; minutes: number; recurrence: LessonRecurrence }): boolean =>
      row.dayOfWeek === lesson.dayOfWeek &&
      clock(row.startTime) === clock(lesson.startTime) &&
      row.minutes === minutesOf(lesson.endTime) - minutesOf(lesson.startTime) &&
      row.recurrence === lesson.recurrence;
    const own = rows.find(
      (row) =>
        !gone.has(row.id) &&
        row.requirementId === post?.id &&
        sameSlot(row) &&
        (row.roomId === null || row.roomId === lesson.roomId) &&
        (row.teacherId === null || row.teacherId === lesson.teacherId || row.teacherId === run.toId),
    );
    if (own) {
      gone.add(own.id);
      record.pl = [
        {
          id: own.id,
          requirementId: own.requirementId,
          dayOfWeek: own.dayOfWeek,
          startTime: clock(own.startTime),
          minutes: own.minutes,
          roomId: own.roomId,
          recurrence: own.recurrence,
          // A shared post's row moved with the post: the lesson had the leaving teacher, and so had its row.
          teacher: whose(own.teacherId === run.toId && lesson.teacherId === run.fromId ? run.fromId : own.teacherId),
        },
      ];
    }
    // A block's card is one förläggning for all its lessons: each of them keeps it, and it is laid back only when they all are.
    const card = blockRows.find((row) => row.blockId === post?.blockId && sameSlot(row));
    if (card) {
      const kept = blockGone.get(card.id) ?? {
        id: card.id,
        blockId: card.blockId,
        academicYearId: card.academicYearId,
        dayOfWeek: card.dayOfWeek,
        startTime: clock(card.startTime),
        minutes: card.minutes,
        recurrence: card.recurrence,
        rooms: card.rooms.map((room) => ({ id: room.id, requirementId: room.requirementId, roomId: room.roomId })),
      };
      blockGone.set(card.id, kept);
      record.bpl = [kept];
    }
    taken.set(lesson.id, record);
  }
  if (gone.size > 0) await tx.teachingRequirementPlacement.deleteMany({ where: { id: { in: [...gone] } } });
  if (blockGone.size > 0) await tx.teachingBlockPlacement.deleteMany({ where: { id: { in: [...blockGone.keys()] } } });
  await tx.masterLesson.updateMany({ where: { id: { in: [...taken.keys()] } }, data: { fromPlacement: false } });
  return taken;
}

/**
 * The rows that takePlacements above takes away when these lessons are cut, of rows read as the clash rule reads them (common/placement-locks.ts): a post's own row in the lesson's slot, and the whole
 * card of a block's. Pröva asks it of the lessons the run would cut, so that nothing is told of a förläggning that will not stand.
 */
export function rowsTakenByCut(rows: readonly PlacementLock[], lessons: readonly CutLessonOfPlacement[], toId: string): ReadonlySet<string> {
  const gone = new Set<string>();
  /** A block's card is one for its members: `row:<card>:<post>`. */
  const cardOf = (row: PlacementLock): string => row.id.slice(0, row.id.lastIndexOf(':'));
  for (const lesson of lessons) {
    const sameSlot = (row: PlacementLock): boolean =>
      row.groupIds.includes(lesson.studentGroupId) &&
      row.subjectId === lesson.subjectId &&
      row.dayOfWeek === lesson.dayOfWeek &&
      row.startMinutes === minutesOf(lesson.startTime) &&
      row.endMinutes === minutesOf(lesson.endTime) &&
      (row.window?.recurrence ?? 'ALL_WEEKS') === lesson.recurrence;
    const own = rows.find(
      (row) =>
        row.blockId === undefined &&
        !gone.has(row.id) &&
        sameSlot(row) &&
        (row.roomId === undefined || row.roomId === lesson.roomId) &&
        (row.teacherId === undefined || row.teacherId === lesson.teacherId || row.teacherId === toId),
    );
    if (own) gone.add(own.id);
    const card = rows.find((row) => row.blockId !== undefined && sameSlot(row));
    if (card) for (const row of rows) if (row.blockId !== undefined && cardOf(row) === cardOf(card)) gone.add(row.id);
  }
  return gone;
}

/** A key that refused the row: there is one in its place already, or what it points at is gone. A check of the row itself, and an exclusion, are the same kind of answer. */
const ROW_REFUSALS: ReadonlySet<string> = new Set(['23505', '23503', '23514', '23P01', 'P2002', 'P2003']);

/**
 * Whether the database said no to the förläggning itself. Anything else (a lock it did not get, a deadlock, a statement out of time, a lost connection) says nothing about
 * the row and is thrown on: the step is tried again, and the förläggning is not lost because the server was busy.
 */
export function refusesThePlacement(error: unknown): boolean {
  if (requirementPlacementsRefusal(error) !== null || blockPlacementsRefusal(error) !== null) return true;
  const state = writeConflictState(error);
  return state !== undefined && ROW_REFUSALS.has(state);
}

/**
 * Lays the förläggningar back. `items` are every lesson of a step that had one taken, with whether that lesson came out as the run found it: it is written from a förläggning
 * again, and a förläggning is laid back once every lesson that kept it has come out so (and, on a shared post, its teacher is on the post again). `leadId` is the teacher the
 * lesson has now. Answers the lessons whose förläggning stays away.
 */
export async function putBackPlacements(
  tx: PrismaClient,
  run: { schoolId: string; fromId: string; toId: string },
  items: ReadonlyArray<{ lessonId: string; taken: TakenPlacements; whole: boolean; generated: boolean; leadId: string | null }>,
): Promise<string[]> {
  const held = new Set<string>();
  const rows = new Map<string, Omit<PlacementRecord, 'teacher'> & { teacherId: string | null }>();
  const cards = new Map<string, BlockPlacementRecord>();
  for (const item of items) {
    for (const { teacher, ...row } of item.taken.pl ?? []) {
      const teacherId = teacher === null ? null : teacher === 'FROM' ? run.fromId : teacher === 'TO' ? run.toId : item.leadId;
      rows.set(row.id, { ...row, teacherId });
    }
    for (const card of item.taken.bpl ?? []) cards.set(card.id, card);
    if (!item.whole) for (const row of [...(item.taken.pl ?? []), ...(item.taken.bpl ?? [])]) held.add(row.id);
  }
  // Generera's again too: a written lesson is locked, so the rule that gives a laid lesson back (which keeps a locked one the school's) does not reach it.
  for (const generated of [true, false]) {
    const ids = items.filter((item) => item.whole && item.generated === generated).map((item) => item.lessonId);
    if (ids.length > 0) await tx.masterLesson.updateMany({ where: { id: { in: ids } }, data: { fromPlacement: true, isGenerated: generated } });
  }
  const teachers = [...rows.values()].filter((row) => !held.has(row.id) && row.teacherId !== null);
  if (teachers.length > 0) {
    const posts = await tx.teachingRequirement.findMany({
      where: { id: { in: teachers.map((row) => row.requirementId) } },
      select: { id: true, teacherId: true, coTeacherId: true, shares: { select: { teacherId: true } } },
    });
    for (const row of teachers) {
      const post = posts.find((entry) => entry.id === row.requirementId);
      if (!post || ![post.teacherId, post.coTeacherId, ...post.shares.map((share) => share.teacherId)].includes(row.teacherId!)) held.add(row.id);
    }
  }
  // The database judges a förläggning against the post as it is now (its lessons, lengths, other förläggningar), which the school may have changed since the run. One it
  // refuses stays away and is said; it must not take the whole step with it, or *Ångra allt* could never be done.
  const lay = async (id: string, write: () => Promise<unknown>): Promise<void> => {
    await tx.$executeRaw`SAVEPOINT handover_placement`;
    try {
      await write();
      await judgePlacementTeachersNow(tx);
    } catch (error) {
      if (!refusesThePlacement(error)) throw error;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT handover_placement`;
      held.add(id);
      return;
    }
    await tx.$executeRaw`RELEASE SAVEPOINT handover_placement`;
  };
  for (const row of rows.values()) {
    if (held.has(row.id)) continue;
    await lay(row.id, () => tx.teachingRequirementPlacement.create({ data: { ...row, schoolId: run.schoolId, startTime: timeOf(row.startTime) }, select: { id: true } }));
  }
  for (const { rooms, ...card } of cards.values()) {
    if (held.has(card.id)) continue;
    await lay(card.id, async () => {
      await tx.teachingBlockPlacement.create({ data: { ...card, schoolId: run.schoolId, startTime: timeOf(card.startTime) }, select: { id: true } });
      if (rooms.length > 0) await tx.teachingBlockPlacementRoom.createMany({ data: rooms.map((room) => ({ ...room, schoolId: run.schoolId, placementId: card.id })) });
    });
  }
  const without = items.filter((item) => [...(item.taken.pl ?? []), ...(item.taken.bpl ?? [])].some((row) => held.has(row.id))).map((item) => item.lessonId);
  // A lesson whose förläggning stayed away is not written from one.
  if (without.length > 0) await tx.masterLesson.updateMany({ where: { id: { in: without } }, data: { fromPlacement: false, isGenerated: false } });
  return without;
}
