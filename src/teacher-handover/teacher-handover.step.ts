import type { LessonRecurrence, Prisma, PrismaClient } from '@prisma/client';
import { sameSlot, readLessonBlock, type BlockSlot } from '../calendar/block-lessons';
import { LessonSplitService } from '../calendar/lesson-split.service';
import type { LessonWindow, YearDays } from '../calendar/lesson-weeks';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { tellFamilies, type ToldLesson } from '../calendar/restore-calendar';
import { judgeTeacherChanges, type TeacherChange } from '../calendar/teacher-change-judge';
import { keptTeachersOf } from '../calendar/lesson-teacher-rows';
import type { LessonShare } from '../common/lesson-shares';
import { TEACHER_HANDOVER_OTHER_YEAR, TEACHER_HANDOVER_PERSON_GONE } from '../common/problems';
import { todayInZone } from '../common/utils/time';
import { schoolTimezone } from '../cover/cover-context';
import { keptOffRows } from '../cover/cover-decisions';
import { NotificationsService } from '../notifications/notifications.service';
import { lockApplyYearKey } from '../optimization/regeneration-lock';
import { followReleasedPasses, setKeptTeachers } from '../publication/held-passes';
import type { PublishMode } from '../publication/publish-mode';
import { carryPlacementTeachers, type PostTeachersChange } from '../requirement-placements/placement-teachers';
import { clearShares, insertShares, lockPostsForShares, SHARE_SELECT } from '../resources/requirement-shares';
import { readScopeVersions, withScopeAssessments } from '../staffing/assignment-scope-reader';
import { takeBackReleasesAfterHandChange } from '../staffing/engine-release-handover';
import { readsHr } from '../staffing/hr-visibility';
import { readLoadInput } from '../staffing/load-input';
import { scopeModeOf } from '../staffing/staffing-checks';
import { lockEmploymentsOf, readCheckPolicy } from '../staffing/staffing-enforcement';
import { teachesLike } from '../staffing/teaching-staff';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { handoverDutyRow, handoverShiftRow, judgePostsOfHandover, yearDaysReader } from './handover-load';
import { cutOfLesson, handoverPost, postRoles, teachersAfter, twiceOnPost, type LessonCut } from './handover-plan';
import { postKeyOf, postKeysOfLesson, type HandoverGroup } from './teacher-handover.groups';
import { takePlacements } from './teacher-handover.placements';
import {
  classifyDatedRows,
  hasOtherLead,
  rowRolesAfter,
  rowRolesOf,
  sameRoles,
  settleRows,
  writesRow,
  type Booked,
  type RowRoles,
} from './teacher-handover.rows';
import { rowsAwaitingPublication } from './teacher-handover.published';
import { notTheirExamsRow } from './teacher-handover.rest';
import { writeRest } from './teacher-handover.rest-write';
import {
  advance,
  enterStep,
  holdRows,
  placeOf,
  ROW_SELECT,
  StepRefused,
  writeItems,
  writeRowRoles,
  type HandoverRun,
  type ItemWrite,
} from './teacher-handover.run';

/*
 * ONE STEP FORWARD, in one transaction (beslut 1 and 4): a group of posts and the lessons that hang on them, or, last, the dated rows the leaving teacher was put on by
 * hand. Everything is read again under the locks, the same judgement Pröva made is made again, and what the judgement now refuses stops the step with a code and the post
 * it is about; nothing of it is saved. What is no longer the leaving teacher's, or cannot be taken over (a clash), is left and said in the items.
 */

export interface StepDeps {
  lessons: MasterLessonsService;
  splits: LessonSplitService;
  notifications: NotificationsService;
}

export interface StepOutcome {
  /** The pupils and guardians this step told, the earlier ones among them: the caller keeps them once the step has committed. */
  told: Set<string>;
}

/** What a step is remembered by: the step is written when this item stands. The groups first, then the rows put on by hand, then the rest. */
export function stepRef(run: Pick<HandoverRun, 'runId' | 'selection'>, index: number): { kind: 'GROUP' | 'HAND' | 'REST'; refId: string } {
  const group = run.selection.groups[index];
  if (group) return { kind: 'GROUP', refId: group.posts[0] ?? group.lessons[0]! };
  return { kind: run.selection.hand && index === run.selection.groups.length ? 'HAND' : 'REST', refId: run.runId };
}

export async function writeStep(tx: PrismaClient, deps: StepDeps, run: HandoverRun, index: number): Promise<StepOutcome> {
  const mode = await enterStep(tx, run);
  await checkPeople(tx, run);
  const items: ItemWrite[] = [];
  const told = new Set(run.told);
  const group = run.selection.groups[index];
  const ref = stepRef(run, index);
  if (group) await writeGroup(tx, deps, run, index, group, mode, told, items);
  else if (ref.kind === 'HAND') await writeHandRows(tx, run, index, items);
  else await writeRest(tx, deps, run, index, items);
  items.push({ ...ref, wrote: { g: index } });
  await writeItems(tx, run, items);
  await advance(tx, run, 1, 'FORWARD');
  return { told };
}

/** Both teachers still stand: the one who leaves still has the account they had when the attempt began, and the successor is an active teacher. */
async function checkPeople(tx: PrismaClient, run: HandoverRun): Promise<void> {
  const rows = await tx.user.findMany({ where: { id: { in: [run.fromId, run.toId] } }, select: { id: true, role: true, teaches: true, isActive: true } });
  const from = rows.find((row) => row.id === run.fromId);
  const to = rows.find((row) => row.id === run.toId);
  if (!from || (run.fromWasActive && !from.isActive)) throw new StepRefused(TEACHER_HANDOVER_PERSON_GONE, { who: 'FROM' });
  if (!to || !to.isActive || !teachesLike(to)) throw new StepRefused(TEACHER_HANDOVER_PERSON_GONE, { who: 'TO' });
}

const asDay = (value: Date): string => value.toISOString().slice(0, 10);
const asDayOrNull = (value: Date | null): string | null => (value === null ? null : asDay(value));
const asDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const clock = (value: Date): string => value.toISOString().slice(11, 16);

async function readYear(tx: PrismaClient, run: HandoverRun): Promise<{ start: string; end: string; endDate: Date; startDate: Date }> {
  const year = await tx.academicYear.findUniqueOrThrow({ where: { id: run.academicYearId }, select: { startDate: true, endDate: true } });
  return { start: asDay(year.startDate), end: asDay(year.endDate), startDate: year.startDate, endDate: year.endDate };
}

async function writeGroup(
  tx: PrismaClient,
  deps: StepDeps,
  run: HandoverRun,
  g: number,
  group: HandoverGroup,
  mode: PublishMode,
  told: Set<string>,
  items: ItemWrite[],
): Promise<void> {
  const year = await readYear(tx, run);
  const keys = await writeGroupPosts(tx, run, g, group, year, items);
  await writeGroupLessons(tx, deps, run, g, group, keys, mode, year, told, items);
}

// --------------------------------------------------------------------------------------------------------------------- posts

const POST_SELECT = {
  id: true,
  studentGroupId: true,
  subjectId: true,
  teacherId: true,
  coTeacherId: true,
  lessonsPerWeek: true,
  minutesPerLesson: true,
  lessonLengths: true,
  recurrence: true,
  blockId: true,
  endDate: true,
  shares: SHARE_SELECT,
} as const;

interface PostRow {
  id: string;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  lessonLengths: number[];
  recurrence: LessonRecurrence;
  blockId: string | null;
  endDate: Date | null;
  shares: LessonShare[];
}

interface PostKeys {
  going: Set<string>;
  left: Set<string>;
}

/** Why a post of the group is not taken over any more, or null when it is. */
function postStaysBecause(row: PostRow, run: HandoverRun): 'ENDED' | 'NOT_THE_LEAVING_TEACHER' | 'ON_POST' | null {
  if (row.endDate !== null && asDay(row.endDate) < run.fromDate) return 'ENDED';
  if (postRoles(row, run.fromId).length === 0) return 'NOT_THE_LEAVING_TEACHER';
  return twiceOnPost(handoverPost(row, run.fromId, run.toId)) ? 'ON_POST' : null;
}

async function writeGroupPosts(tx: PrismaClient, run: HandoverRun, g: number, group: HandoverGroup, year: { start: string }, items: ItemWrite[]): Promise<PostKeys> {
  const keys: PostKeys = { going: new Set(), left: new Set() };
  if (group.posts.length === 0) return keys;
  // The order every writer of the tjänstefördelning takes them in: the year's apply key, the two tjänster, then the posts' rows.
  await lockApplyYearKey(tx, 'staffing-proposal', run.academicYearId);
  await lockEmploymentsOf(tx, run.academicYearId, [run.fromId, run.toId]);
  await lockPostsForShares(tx, group.posts);
  const rows = (await tx.teachingRequirement.findMany({
    where: { id: { in: [...group.posts] } },
    select: { ...POST_SELECT, academicYearId: true },
    orderBy: { id: 'asc' },
  })) as (PostRow & { academicYearId: string })[];
  // A run takes only its own year's posts: one of another year on the run's row stops the step, and nothing of it is saved.
  if (rows.some((row) => row.academicYearId !== run.academicYearId)) throw new StepRefused(TEACHER_HANDOVER_OTHER_YEAR);
  const found = new Set(rows.map((row) => row.id));
  for (const id of group.posts) if (!found.has(id)) items.push({ kind: 'POST_LEFT', refId: id, wrote: { g }, reason: 'POST_GONE' });
  const going: PostRow[] = [];
  for (const row of rows) {
    const reason = postStaysBecause(row, run);
    if (reason) {
      items.push({ kind: 'POST_LEFT', refId: row.id, wrote: { g }, reason });
      keys.left.add(postKeyOf(row));
      continue;
    }
    going.push(row);
    keys.going.add(postKeyOf(row));
  }
  if (going.length > 0) {
    await judgePosts(tx, run, going, year);
    await changePosts(tx, run, g, going, items);
  }
  return keys;
}

/** The behörighet, the tjänst and the ordinance's span of the posts, asked as Pröva asks them and refused as Pröva refuses them: the step saves nothing. */
async function judgePosts(tx: PrismaClient, run: HandoverRun, going: readonly PostRow[], year: { start: string }): Promise<void> {
  const loadRead = await readLoadInput(tx, run.user, run.academicYearId, run.schoolId);
  if (!loadRead) throw new Error('writeStep: the läsår of a run is gone');
  const showsPeriods = readsHr(run.user);
  const policy = await readCheckPolicy(tx, run.schoolId, showsPeriods);
  const scopeVersions = scopeModeOf(policy) === 'OFF' ? undefined : await readScopeVersions(tx, year.start);
  const input = scopeVersions ? await withScopeAssessments(tx, loadRead.input, scopeVersions, run.academicYearId) : loadRead.input;
  const duties = await tx.teacherDuty.findMany({ where: { academicYearId: run.academicYearId, userId: { in: [run.fromId, run.toId] } } });
  const shifts = await tx.supervisionShift.findMany({
    where: { academicYearId: run.academicYearId, userId: { in: [run.fromId, run.toId] } },
    include: { area: { select: { countsAsTeaching: true } } },
  });
  const inactive = await tx.user.findMany({ where: { id: { in: [run.fromId, run.toId] }, isActive: false, deactivatedAt: { not: null } }, select: { id: true, deactivatedAt: true } });
  const timezone = await schoolTimezone(tx, run.schoolId);
  const ids = new Set(going.map((row) => row.id));
  const { fromDateFindings } = judgePostsOfHandover({
    input,
    fromId: run.fromId,
    toId: run.toId,
    requirementIds: ids,
    duties: duties.map(handoverDutyRow),
    dutyIds: new Set(),
    shifts: shifts.map(handoverShiftRow),
    shiftIds: new Set(),
    inactiveFrom: new Map(inactive.map((row) => [row.id, asDay(todayInZone(timezone, row.deactivatedAt!))])),
    fromDate: run.fromDate,
    yearStart: year.start,
    policy,
    ...(scopeVersions ? { scopeVersions } : {}),
    showsPeriods,
  });
  const refused = fromDateFindings.find((finding) => finding.mode === 'REFUSE');
  if (!refused) return;
  const post = input.requirements.find((row) => refused.requirementIds.includes(row.id));
  throw new StepRefused(refused.code, {
    ...(refused.params as Record<string, string | number> | undefined),
    ...(post ? { atGroup: post.groupName, atSubject: post.subjectName } : {}),
  });
}

const shareKey = (shares: readonly LessonShare[]): string =>
  JSON.stringify(shares.map((share) => `${share.teacherId ?? ''}|${share.minutes}|${share.lessons}`).sort());

const shapeOf = (row: PostRow): PostTeachersChange['before'] => ({
  teacherId: row.teacherId,
  lessonsPerWeek: row.lessonsPerWeek,
  minutesPerLesson: row.minutesPerLesson,
  lessonLengths: row.lessonLengths,
  recurrence: row.recurrence,
  blockId: row.blockId,
  shares: row.shares,
});

/** What the post was is written into the history, then the post is changed: in one transaction, so that the history never names a change that did not happen. */
async function changePosts(tx: PrismaClient, run: HandoverRun, g: number, going: readonly PostRow[], items: ItemWrite[]): Promise<void> {
  const changes: PostTeachersChange[] = [];
  const leadChanged: string[] = [];
  for (const row of going) {
    const next = handoverPost(row, run.fromId, run.toId);
    const record = await tx.teacherHandoverPost.create({
      data: {
        schoolId: run.schoolId,
        handoverId: run.runId,
        requirementId: row.id,
        fromDate: asDate(run.fromDate),
        fromTeacherId: run.fromId,
        toTeacherId: run.toId,
        beforeTeacherId: row.teacherId,
        beforeCoTeacherId: row.coTeacherId,
      },
      select: { id: true },
    });
    if (row.shares.length > 0) {
      await tx.teacherHandoverPostShare.createMany({
        data: row.shares.map((share) => ({ schoolId: run.schoolId, handoverPostId: record.id, teacherId: share.teacherId, lessons: share.lessons, minutes: share.minutes })),
      });
    }
    const rewritten = shareKey(row.shares) !== shareKey(next.shares);
    // The stored shares go first, the new ones after the row: each statement then meets a pair the trigger accepts (requirement-shares.ts).
    if (rewritten) await clearShares(tx, row.id);
    await tx.teachingRequirement.update({ where: { id: row.id }, data: { teacherId: next.teacherId, coTeacherId: next.coTeacherId }, select: { id: true } });
    if (rewritten) await insertShares(tx, run.schoolId, row.id, next.shares);
    if (next.teacherId !== row.teacherId) leadChanged.push(row.id);
    changes.push({ requirementId: row.id, before: shapeOf(row), after: shapeOf(next) });
    items.push({ kind: 'POST', refId: row.id, wrote: { g } });
  }
  await takeBackReleasesAfterHandChange(tx, { schoolId: run.schoolId, academicYearId: run.academicYearId, actorId: run.user.userId ?? null, requirementIds: leadChanged });
  await carryPlacementTeachers(tx, changes);
}

// --------------------------------------------------------------------------------------------------------------------- lessons

const LESSON_SELECT = {
  id: true,
  academicYearId: true,
  teacherId: true,
  coTeacherId: true,
  studentGroupId: true,
  subjectId: true,
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  recurrence: true,
  startDate: true,
  endDate: true,
  isLocked: true,
  isParked: true,
  fromPlacement: true,
  isGenerated: true,
  roomId: true,
  subject: { select: { name: true } },
  studentGroup: { select: { name: true, gradeLevel: true } },
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
} as const;

interface LessonRow {
  id: string;
  academicYearId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  studentGroupId: string;
  subjectId: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  isLocked: boolean;
  isParked: boolean;
  fromPlacement: boolean;
  isGenerated: boolean;
  roomId: string | null;
  subject: { name: string };
  studentGroup: { name: string; gradeLevel: number | null };
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
}

const onIt = (lesson: Pick<LessonRow, 'teacherId' | 'coTeacherId'>, userId: string): boolean => lesson.teacherId === userId || lesson.coTeacherId === userId;

/** The place a person has on a lesson, as the items hold it (no ids: the people are the run's). */
const lessonRole = (lesson: { teacherId: string | null; coTeacherId: string | null }, userId: string): 'LEAD' | 'CO' | null =>
  lesson.teacherId === userId ? 'LEAD' : lesson.coTeacherId === userId ? 'CO' : null;

const slotOf = (lesson: LessonRow): BlockSlot => ({
  dayOfWeek: lesson.dayOfWeek,
  startTime: clock(lesson.startTime),
  endTime: clock(lesson.endTime),
  recurrence: lesson.recurrence,
  startDate: asDayOrNull(lesson.startDate),
  endDate: asDayOrNull(lesson.endDate),
});

/** A lesson Generera laid and nobody has taken over becomes one Generera keeps, as Pröva's judgement took it to (locks). */
const keptByTheWrite = (lesson: LessonRow): boolean =>
  lesson.isGenerated && !lesson.isLocked && !lesson.fromPlacement && lesson.extraGroups.length === 0 && lesson.participants.length === 0;

async function writeGroupLessons(
  tx: PrismaClient,
  deps: StepDeps,
  run: HandoverRun,
  g: number,
  group: HandoverGroup,
  keys: PostKeys,
  mode: PublishMode,
  year: { start: string; end: string; startDate: Date; endDate: Date },
  told: Set<string>,
  items: ItemWrite[],
): Promise<void> {
  const rows = (await tx.masterLesson.findMany({
    where: { academicYearId: run.academicYearId, OR: [{ teacherId: run.fromId }, { coTeacherId: run.fromId }, { id: { in: [...group.lessons] } }] },
    select: LESSON_SELECT,
    orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
  })) as LessonRow[];
  const chosenIds = new Set(group.lessons);
  const lessonKeys = (lesson: LessonRow): string[] =>
    postKeysOfLesson({ id: lesson.id, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId, extraGroupIds: lesson.extraGroups.map((extra) => extra.studentGroupId) });
  // The group's lessons, and any lesson of the leaving teacher's that hangs on a post of the group (laid or cut since the start).
  const mine = rows.filter(
    (lesson) => chosenIds.has(lesson.id) || (onIt(lesson, run.fromId) && lessonKeys(lesson).some((key) => keys.going.has(key) || keys.left.has(key))),
  );
  const found = new Set(rows.map((lesson) => lesson.id));
  for (const id of group.lessons) if (!found.has(id)) items.push({ kind: 'LESSON_LEFT', refId: id, wrote: { g }, reason: 'LESSON_GONE' });
  if (mine.length === 0) return;
  await tx.$queryRaw`SELECT "id" FROM "MasterLessons" WHERE "id" = ANY(${mine.map((lesson) => lesson.id)}::uuid[]) ORDER BY "id" FOR NO KEY UPDATE`;

  const breaks = await tx.schoolBreak.findMany({
    where: { academicYearId: run.academicYearId, startDate: { lte: year.endDate }, endDate: { gte: year.startDate } },
    select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true },
  });
  const daysOf: (grade: number | null) => YearDays = yearDaysReader(breaks, year.start, year.end);

  const moving: { lesson: LessonRow; cut: LessonCut | null }[] = [];
  /** Over before the date: nothing of the lesson changes, but a row of it moved to the date or later goes with the rest. */
  const over: LessonRow[] = [];
  for (const lesson of mine) {
    if (!onIt(lesson, run.fromId)) {
      items.push({ kind: 'LESSON_LEFT', refId: lesson.id, wrote: { g }, reason: 'NOT_THE_LEAVING_TEACHER' });
      continue;
    }
    if (lessonKeys(lesson).some((key) => keys.left.has(key))) {
      items.push({ kind: 'LESSON_LEFT', refId: lesson.id, wrote: { g }, reason: 'POST_LEFT' });
      continue;
    }
    const window: LessonWindow = { recurrence: lesson.recurrence, startDate: asDayOrNull(lesson.startDate), endDate: asDayOrNull(lesson.endDate) };
    // A parked lesson occupies nothing and has no weeks on the board: it changes whole.
    const cut = lesson.isParked ? null : cutOfLesson(window, daysOf(lesson.studentGroup.gradeLevel), run.fromDate, lesson.dayOfWeek);
    if (cut?.kind === 'ENDED') over.push(lesson);
    else moving.push({ lesson, cut });
  }

  const basis = await rostersOfYear(tx, run.user, run.academicYearId);
  const changes = moving.map(
    ({ lesson, cut }): TeacherChange => ({
      lesson,
      ...teachersAfter(lesson, run.fromId, run.toId),
      from: cut?.kind === 'CUT' ? asDate(cut.cutFrom) : null,
      ...(lesson.isParked ? { parked: true } : {}),
      ...(keptByTheWrite(lesson) ? { locks: true } : {}),
    }),
  );
  const verdicts = await judgeTeacherChanges(
    tx,
    deps.lessons,
    { academicYearId: run.academicYearId, schoolId: run.schoolId, basis, year: { startDate: year.start, endDate: year.end } },
    changes,
    { forWrite: true },
  );
  const going = moving.filter(({ lesson }, index) => {
    const verdict = verdicts[index]!;
    if (verdict.ok) return true;
    items.push({ kind: 'LESSON_LEFT', refId: lesson.id, wrote: { g }, reason: verdict.obstacles[0]?.kind ?? 'CLASH' });
    return false;
  });

  // ---------------------------------------------------------------- the cuts, then the change of teacher
  const halves = new Map<string, { id: string; cutFrom: string; wasGenerated: boolean }>();
  // The other lessons of a card that are not cut but must be the school's with it: a card with some lessons Generera's and some not is refused as partly locked.
  const keptBeside = new Set<string>();
  for (const { lesson } of going) {
    if (!keptByTheWrite(lesson)) continue;
    const block = await readLessonBlock(tx, lesson);
    for (const sibling of block ? block.siblings.filter((entry) => sameSlot(entry, slotOf(lesson)) && entry.isGenerated) : []) keptBeside.add(sibling.id);
  }
  // The lessons cut at each week, with whether Generera laid them. Cut together, in statements that do not grow with the card (LessonSplitService.splitManyIn).
  const toCut = new Map<string, Map<string, boolean>>();
  const claimed = new Set<string>();
  /** The card each lesson of a card is on, named by one of its lessons. */
  const cardOf = new Map<string, string>();
  for (const { lesson, cut } of going) {
    if (cut?.kind !== 'CUT' || claimed.has(lesson.id)) continue;
    // A block's card is cut whole: every lesson in the slot is cut at the same week, or the card would no longer be one card.
    const block = await readLessonBlock(tx, lesson);
    const card = block ? block.siblings.filter((sibling) => sameSlot(sibling, slotOf(lesson))) : [];
    if (card.length > 0) for (const id of [lesson.id, ...card.map((sibling) => sibling.id)]) cardOf.set(id, lesson.id);
    let chosen = toCut.get(cut.cutFrom);
    if (!chosen) toCut.set(cut.cutFrom, (chosen = new Map()));
    for (const [id, wasGenerated] of [[lesson.id, lesson.isGenerated] as const, ...card.map((sibling) => [sibling.id, sibling.isGenerated] as const)]) {
      if (claimed.has(id)) continue;
      claimed.add(id);
      chosen.set(id, wasGenerated);
    }
  }
  for (const [cutFrom, chosen] of toCut) {
    const middles = await deps.splits.splitManyIn(tx, [...chosen.keys()], cutFrom, run.user);
    for (const [id, wasGenerated] of chosen) {
      const middle = middles.get(id)!;
      // Nothing before the week for this class (a lov of its årskurs): the lesson is not cut, and is kept whole beside the halves of the others.
      if (middle === id) {
        if (wasGenerated) keptBeside.add(id);
        continue;
      }
      halves.set(id, { id: middle, cutFrom, wasGenerated });
    }
  }
  // A cut lesson that was written from a förläggning is the school's from here: its förläggning goes, or Generera would lay it beside the two halves (teacher-handover.placements.ts).
  // A card's förläggning is one for all its lessons, so one that the cut passed over (a lov of its årskurs) is written from it no more either.
  const cutCards = new Set([...halves.keys()].flatMap((id) => cardOf.get(id) ?? []));
  const passedOver = new Set([...cardOf].filter(([id, card]) => !halves.has(id) && cutCards.has(card)).map(([id]) => id));
  const cutNow =
    halves.size === 0
      ? []
      : await tx.masterLesson.findMany({
          where: { id: { in: [...halves.keys(), ...passedOver] } },
          select: { id: true, studentGroupId: true, subjectId: true, dayOfWeek: true, startTime: true, endTime: true, recurrence: true, roomId: true, teacherId: true, fromPlacement: true, isLocked: true, isGenerated: true },
          orderBy: { id: 'asc' },
        });
  const taken = await takePlacements(tx, run, cutNow);
  // Such a lesson is the school's with the rest of its card, or Generera would refuse the block as partly locked. It is locked, so the siblings' write below does not reach it.
  const unplaced = cutNow.filter((row) => passedOver.has(row.id) && taken.has(row.id));
  if (unplaced.length > 0) await tx.masterLesson.updateMany({ where: { id: { in: unplaced.map((row) => row.id) } }, data: { isGenerated: false } });
  const targetOf = (id: string): string => halves.get(id)?.id ?? id;
  for (const { lesson } of going) {
    const target = targetOf(lesson.id);
    const next = teachersAfter(lesson, run.fromId, run.toId);
    await deps.lessons.updateIn(tx, target, { teacherId: next.teacherId, coTeacherId: next.coTeacherId, propagate: false }, run.user, undefined, { judged: true });
    if (keptByTheWrite(lesson) && !halves.has(lesson.id)) await tx.masterLesson.update({ where: { id: target }, data: { isGenerated: false }, select: { id: true } });
    items.push({
      kind: 'LESSON',
      refId: lesson.id,
      newRefId: halves.get(lesson.id)?.id ?? null,
      wrote: {
        g,
        cut: halves.get(lesson.id)?.cutFrom ?? null,
        gen: lesson.isGenerated,
        lk: lesson.isLocked,
        at: placeOf(lesson),
        b: { from: lessonRole(lesson, run.fromId), to: lessonRole(lesson, run.toId) },
        a: { from: lessonRole(next, run.fromId), to: lessonRole(next, run.toId) },
        ...taken.get(lesson.id),
      },
    });
  }
  const goingIds = new Set(going.map(({ lesson }) => lesson.id));
  // Of the other lessons of a card nothing changes but the owner. A locked one is the school's already; the leaving teacher's own are written above.
  for (const { lesson } of going) keptBeside.delete(lesson.id);
  for (const row of unplaced) {
    keptBeside.delete(row.id);
    if (!goingIds.has(row.id)) items.push({ kind: 'LESSON', refId: row.id, newRefId: null, wrote: { g, cut: null, gen: row.isGenerated, lk: row.isLocked, at: placeOf(row), b: null, a: null, ...taken.get(row.id) } });
  }
  if (keptBeside.size > 0) {
    const where = { id: { in: [...keptBeside] }, isGenerated: true, isLocked: false };
    const beside = await tx.masterLesson.findMany({ where, select: { id: true, dayOfWeek: true, startTime: true, endTime: true, roomId: true, recurrence: true }, orderBy: { id: 'asc' } });
    await tx.masterLesson.updateMany({ where, data: { isGenerated: false } });
    for (const row of beside) items.push({ kind: 'LESSON', refId: row.id, newRefId: null, wrote: { g, cut: null, gen: true, at: placeOf(row), b: null, a: null } });
  }
  for (const [id, half] of halves) {
    if (goingIds.has(id)) continue;
    // A card's sibling only cut: where it stood, so that *Ångra allt* gives the machine's lesson back only where nobody has moved it since.
    const stood = cutNow.find((row) => row.id === id);
    const owner = { gen: half.wasGenerated, lk: stood?.isLocked === true };
    items.push({ kind: 'LESSON', refId: id, newRefId: half.id, wrote: { g, cut: half.cutFrom, ...owner, at: stood ? placeOf(stood) : null, b: null, a: null, ...taken.get(id) } });
  }
  const changed = [...going.map(({ lesson }) => targetOf(lesson.id)), ...goingIds, ...[...halves.values()].map((half) => half.id), ...keptBeside, ...unplaced.map((row) => row.id)];
  if (changed.length > 0) deps.splits.announce(tx, run.schoolId, [...new Set(changed)]);

  // ---------------------------------------------------------------- the dated rows
  // In Utkast the publication writes them, but never the teachers of a row somebody stands in on (teacherFollow): those the job writes itself, or the one who leaves
  // stays beside a colleague's vikarie for good. The families hear of the lesson from the publication.
  const successorLeads = new Map<string, boolean>();
  for (const { lesson } of [...going, ...over.map((lesson) => ({ lesson }))]) {
    const leads = teachersAfter(lesson, run.fromId, run.toId).teacherId === run.toId;
    successorLeads.set(lesson.id, leads);
    const half = halves.get(lesson.id);
    if (half) successorLeads.set(half.id, leads);
  }
  if (successorLeads.size === 0) return;
  const dated = { gte: asDate(run.fromDate), lte: year.endDate };
  // The rows the successor stood on without the leaving teacher before this step wrote any: they are not the handover's doing, and *Ångra allt* leaves them
  // (followRows). A row that had both is one the handover changes, here or at the next publication, and is followed back.
  const stood = await tx.calendarLesson.findMany({ where: { date: dated, masterLessonId: { in: [...successorLeads.keys()] }, teachers: { some: { teacherId: run.toId } }, NOT: { teachers: { some: { teacherId: run.fromId } } } }, select: { id: true } });
  for (const row of stood) items.push({ kind: 'ROW_HAD', refId: row.id, wrote: { g } });
  const stoodInOn: Prisma.CalendarLessonWhereInput = mode === 'DIRECT' ? {} : { teachers: { some: { role: 'SUBSTITUTE' } } };
  const ids = await tx.calendarLesson.findMany({ where: { date: dated, masterLessonId: { in: [...successorLeads.keys()] }, ...stoodInOn }, select: { id: true } });
  const movingIds = new Set(successorLeads.keys());
  const written = await applyRows(tx, run, g, ids.map((row) => row.id), year, { movingIds, leavingIds: movingIds, everything: false, successorLeads }, items);
  if (mode !== 'DIRECT') return;

  const reached = new Set(written.map((row) => row.masterLessonId));
  const toTell = going
    .filter(({ lesson }) => reached.has(targetOf(lesson.id)) || reached.has(lesson.id))
    .map(({ lesson }) => toldLesson(targetOf(lesson.id), lesson));
  await tellFamilies(tx, deps.notifications, run.schoolId, toTell, told);
}

export function toldLesson(id: string, lesson: LessonRow): ToldLesson {
  return {
    id,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    extraGroupIds: lesson.extraGroups.map((extra) => extra.studentGroupId),
    studentIds: lesson.participants.map((participant) => participant.studentId),
    dayOfWeek: lesson.dayOfWeek,
    startTime: clock(lesson.startTime),
    endTime: clock(lesson.endTime),
  };
}

// --------------------------------------------------------------------------------------------------------------------- dated rows

interface WrittenRow {
  id: string;
  masterLessonId: string | null;
  before: RowRoles;
  after: RowRoles;
}

/** The rows held, classified and settled by the rules Pröva counts with (teacher-handover.rows.ts), and written; what stays because the successor is busy is said. */
async function applyRows(
  tx: PrismaClient,
  run: HandoverRun,
  g: number,
  ids: readonly string[],
  year: { endDate: Date },
  choice: { movingIds: ReadonlySet<string>; leavingIds: ReadonlySet<string>; everything: boolean; successorLeads: ReadonlyMap<string, boolean> },
  items: ItemWrite[],
): Promise<WrittenRow[]> {
  if (ids.length === 0) return [];
  await holdRows(tx, ids);
  const rows = await tx.calendarLesson.findMany({ where: { id: { in: [...ids] } }, select: ROW_SELECT, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] });
  // Only a row added by hand goes along without its lesson (the whole tjänst), and in Utkast a row may look so and be the publication's.
  const awaitingIds = choice.everything ? await rowsAwaitingPublication(tx, run, run.fromId, rows) : new Set<string>();
  const { classified } = classifyDatedRows(rows, {
    fromId: run.fromId,
    toId: run.toId,
    now: new Date(),
    movingIds: choice.movingIds,
    leavingIds: choice.leavingIds,
    clashingIds: new Set(),
    everything: choice.everything,
    awaitingIds,
  });
  const theirs: Booked[] = await tx.calendarLesson.findMany({
    where: { schoolId: run.schoolId, date: { gte: asDate(run.fromDate), lte: year.endDate }, status: { in: ['SCHEDULED', 'COMPLETED'] }, teachers: { some: { teacherId: run.toId } } },
    select: { id: true, date: true, startsAt: true, endsAt: true, subjectId: true, studentGroupId: true },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
  });
  const settled = settleRows(classified, theirs, run.toId);
  const planned = settled.going
    .filter((entry) => writesRow(entry, run.fromId, run.toId))
    .map(({ row }) => {
      const before = rowRolesOf(row.teachers, run.fromId, run.toId);
      const after = rowRolesAfter(before, {
        otherLead: hasOtherLead(row.teachers, run.fromId, run.toId),
        successorLeads: row.masterLessonId !== null && choice.successorLeads.get(row.masterLessonId) === true,
      });
      return { row, before, after };
    });
  // A day's decision that took the successor off a row for their own absence keeps them off it (teacherFollow's rule), and the leaving teacher goes as they would.
  // Asked only of the rows the step would put the successor on.
  const keptOff = await keptOffRows(tx, planned.filter((entry) => entry.before.to === null && entry.after.to !== null).map((entry) => entry.row.id));
  const written = planned.flatMap(({ row, before, after: would }): WrittenRow[] => {
    const keptBy = keptOff.get(row.id)?.get(run.toId)?.decision;
    const after = keptBy === undefined ? would : { ...would, to: null };
    // Left with nobody, and not by a decision that nobody should teach it: the pass is open, and the run says how many (it is nobody's, so it is not in what is left).
    const open = keptBy !== undefined && keptBy !== 'SUPERVISED_STUDY' && after.from === null && row.teachers.every((teacher) => teacher.teacherId === run.fromId || teacher.teacherId === run.toId);
    if (open) items.push({ kind: 'CALENDAR_ROW_OPEN', refId: row.id, wrote: { g } });
    return sameRoles(before, after) ? [] : [{ id: row.id, masterLessonId: row.masterLessonId, before, after }];
  });
  await writeRowRoles(tx, run, written.map((row) => ({ id: row.id, roles: row.after })));
  // A vikarie made ordinary leaves the pass released: it follows its lesson from what it kept. A pass that stays locked keeps what it kept moved as the lesson itself is (teachersAfter), or
  // its release would follow from a teacher it no longer has. Where the two stood in it before is what Ångra allt puts back.
  await followReleasedPasses(tx, written.filter((row) => row.before.to === 'SUBSTITUTE' && row.after.to !== 'SUBSTITUTE').map((row) => row.id));
  const keptBefore = new Map(planned.map(({ row }) => [row.id, keptTeachersOf(row.teachersWhenLeft)]));
  const moved = written.flatMap(({ id }) => {
    const before = keptBefore.get(id);
    if (!before) return [];
    const after = teachersAfter(before, run.fromId, run.toId);
    if (after.teacherId === before.teacherId && after.coTeacherId === before.coTeacherId) return [];
    return [{ id, after, k: { from: lessonRole(before, run.fromId), to: lessonRole(before, run.toId) } }];
  });
  await setKeptTeachers(tx, moved.map(({ id, after }) => ({ id, lead: after.teacherId, co: after.coTeacherId })));
  const movedRoles = new Map(moved.map(({ id, k }) => [id, k]));
  for (const row of written) {
    const k = movedRoles.get(row.id);
    items.push({ kind: 'CALENDAR_ROW', refId: row.id, wrote: { g, b: { ...row.before }, a: { ...row.after }, ...(k ? { k } : {}) } });
  }
  for (const { row } of settled.busy) items.push({ kind: 'CALENDAR_ROW_LEFT', refId: row.id, wrote: { g }, reason: 'SUCCESSOR_BUSY' });
  return written;
}

/**
 * The whole tjänst goes: the rows the leaving teacher was added to by hand, of no lesson that is theirs or was handed over, go along. In Utkast too, since no publication
 * writes them; the rows of a lesson that only the draft has taken from them are the publication's, and stay (rowsAwaitingPublication).
 */
async function writeHandRows(tx: PrismaClient, run: HandoverRun, g: number, items: ItemWrite[]): Promise<void> {
  const year = await readYear(tx, run);
  const mine = await tx.masterLesson.findMany({
    where: { academicYearId: run.academicYearId, OR: [{ teacherId: run.fromId }, { coTeacherId: run.fromId }] },
    select: { id: true },
  });
  // The lessons the run has already dealt with, halves included: their rows are theirs.
  const handled = await tx.teacherHandoverItem.findMany({ where: { handoverId: run.runId, kind: 'LESSON' }, select: { refId: true, newRefId: true } });
  const known = new Set([
    ...mine.map((row) => row.id),
    ...run.selection.groups.flatMap((group) => group.lessons),
    ...handled.flatMap((row) => [row.refId, ...(row.newRefId === null ? [] : [row.newRefId])]),
  ]);
  const ids = await tx.calendarLesson.findMany({
    where: {
      schoolId: run.schoolId,
      date: { gte: asDate(run.fromDate), lte: year.endDate },
      teachers: { some: { teacherId: run.fromId } },
      OR: [{ masterLessonId: null }, { masterLessonId: { notIn: [...known] } }],
      // The rows of an exam they invigilate follow its vakter, which the last step changes.
      ...notTheirExamsRow(run.fromId),
    },
    select: { id: true },
  });
  await applyRows(tx, run, g, ids.map((row) => row.id), year, { movingIds: new Set(), leavingIds: known, everything: true, successorLeads: new Map() }, items);
}
