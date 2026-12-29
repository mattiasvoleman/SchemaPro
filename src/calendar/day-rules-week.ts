import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { readBoardFacts } from '../swaps/board-rules';
import { CURRENT, rostersOfYear, type RosterBasis } from '../year-rollover/projected-rosters';
import type { RuledWeek } from '../common/placement-locks';
import { capWeeksFor, capWeeksOfYear, isDatedLesson, runsInCapWeek, type CapWeek } from './board-day-cap';
import { rastBlocksOf } from './board-rasts';
import { ConflictReads } from './conflict-reads';
import { dayCapBrought, dayCapOf, LESSON_ON_RAST, readCapDays, weeksOfChange, type DayRuleWarning } from './day-rules-judge';
import { gradeNumberingOf, SCHOOL_WEEKDAYS } from './lesson-judge';
import { type DayEntry, readsOfTransaction, readStandingDays } from './lunch-break-reads';
import type { RastRow } from './rasts-for-span';
import { readYearSchoolDays } from './school-weeks';

/*
 * RASTERNA OCH DAGSTAKET, OF A WHOLE WEEK: for a write that lays many lessons and asks no judge of them (a restore of a version). The week is read before the
 * write and after it, and what only the second reading has is said (LESSON_ON_RAST, DAY_CAP_PASSED): the write itself is not refused. The rules are the
 * judge's own (board-rasts.ts, board-day-cap.ts, day-rules-judge.ts), read of every lesson on the board and the förläggningar that stand for none
 * (readDayEntries).
 */

export interface WeekRules {
  academicYearId: string;
  schoolId: string;
  rasts: Array<RastRow & { name: string }>;
  cap: number | null;
}

export type Week = ReadonlyMap<number, DayEntry[]>;

/** The school's two rules, or null where it has neither: then no week is read. */
export async function weekRulesOf(tx: PrismaClient, academicYearId: string, schoolId: string): Promise<WeekRules | null> {
  const rasts = await tx.rast.findMany({ where: { schoolId }, select: { name: true, minGradeLevel: true, maxGradeLevel: true, dayOfWeek: true, startTime: true, endTime: true } });
  const cap = await dayCapOf(tx, schoolId, readsOfTransaction(tx));
  return rasts.length === 0 && cap === null ? null : { academicYearId, schoolId, rasts, cap };
}

/** The week as it stands now, read anew: two statements and the läsår's förläggningar, whatever the number of lessons. */
export async function readRuleWeek(tx: PrismaClient, rules: WeekRules): Promise<Week> {
  const reads = new ConflictReads();
  await readStandingDays(tx, reads, rules.academicYearId, SCHOOL_WEEKDAYS);
  return readCapDays(tx, rules, SCHOOL_WEEKDAYS, reads);
}

/** What the week breaks of the two rules after a write and did not before it: a day brought past the cap, and minutes of a class's rast taken that were free. */
export async function dayRulesBrought(tx: PrismaClient, user: AuthenticatedUser, rules: WeekRules, before: Week, after: Week): Promise<DayRuleWarning[]> {
  const onRasts = rules.rasts.length === 0 ? [] : await rastsBrought(tx, user, rules, before, after);
  const pastCap = rules.cap === null ? [] : await dayCapBrought(tx, rules, new ConflictReads(), before, after, rules.cap);
  return [...onRasts, ...pastCap];
}

interface Taken {
  groupId: string;
  day: number;
  rast: string;
  from: string;
  to: string;
}

/** A lesson that lies on a rast of one of its groups, and the minutes of the rast it lies on. */
interface OnRast {
  key: string;
  entry: DayEntry;
  from: number;
  to: number;
  taken: Taken;
}

/** The minutes of each rast that are taken in the week. */
function minutesIn(lying: readonly OnRast[], week: CapWeek): Map<string, Set<number>> {
  const minutes = new Map<string, Set<number>>();
  for (const { key, entry, from, to, taken } of lying) {
    if (!runsInCapWeek(entry, week, taken.day)) continue;
    let held = minutes.get(key);
    if (!held) minutes.set(key, (held = new Set()));
    for (let minute = from; minute < to; minute += 1) held.add(minute);
  }
  return minutes;
}

async function rastsBrought(tx: PrismaClient, user: AuthenticatedUser, rules: WeekRules, before: Week, after: Week): Promise<DayRuleWarning[]> {
  const groupIds = [...new Set([...before.values(), ...after.values()].flatMap((entries) => entries.flatMap((entry) => entry.groupIds)))];
  if (groupIds.length === 0) return [];
  let basis: RosterBasis = CURRENT;
  try {
    basis = await rostersOfYear(tx, user, rules.academicYearId);
  } catch (error) {
    // A year two steps ahead has no roster basis (R6): its classes are read as they stand, as the publication's check does.
    if (!(error instanceof ConflictException)) throw error;
  }
  // A group's years are its own, whatever the weekday asked.
  const { spans } = await readBoardFacts(tx, {
    academicYearId: rules.academicYearId,
    schoolId: rules.schoolId,
    basis,
    gradeNumbering: await gradeNumberingOf(tx, rules.academicYearId),
    groupIds,
    weekday: 1,
  });

  const onRasts = (week: Week, ruled: RuledWeek): OnRast[] => {
    const lying: OnRast[] = [];
    for (const [day, entries] of week) {
      const blocksOf = new Map<string, ReturnType<typeof rastBlocksOf>>();
      for (const entry of entries.filter((one) => !ruled.skips(one.id))) {
        for (const groupId of entry.groupIds) {
          let blocks = blocksOf.get(groupId);
          if (!blocks) {
            const span = spans.get(groupId);
            blocks = span ? rastBlocksOf(rules.rasts, { min: span[0], max: span[1] }, day) : [];
            blocksOf.set(groupId, blocks);
          }
          for (const block of blocks) {
            const from = Math.max(entry.startMinutes, block.start);
            const to = Math.min(entry.endMinutes, block.end);
            if (from < to) lying.push({ key: `${groupId}|${day}|${block.name}|${block.from}`, entry, from, to, taken: { groupId, day, rast: block.name, from: block.from, to: block.to } });
          }
        }
      }
    }
    return lying;
  };
  const found = new Map<string, Taken>();
  let year: Awaited<ReturnType<typeof readYearSchoolDays>> | undefined;
  // Once for each week the rules are held in: a lesson and its förläggning say different things.
  for (const ruled of weeksOfChange(before, after)) {
    const now = onRasts(after, ruled.after);
    if (now.length === 0) continue;
    const had = onRasts(before, ruled.before);

    // Asked one week at a time, as the day cap is: an odd week's lesson on a rast is no reason to say nothing of the even week's, nor the autumn's of the spring's.
    const lessons = [...had, ...now].map((lying) => lying.entry);
    if (year === undefined && lessons.some(isDatedLesson)) year = await readYearSchoolDays(tx, rules.academicYearId);
    for (const week of capWeeksFor(lessons, () => (year ? capWeeksOfYear(year) : null))) {
      const minutesBefore = minutesIn(had, week);
      for (const lying of now) {
        if (found.has(lying.key) || !runsInCapWeek(lying.entry, week, lying.taken.day)) continue;
        const held = minutesBefore.get(lying.key);
        for (let minute = lying.from; minute < lying.to; minute += 1) {
          if (held?.has(minute)) continue;
          found.set(lying.key, lying.taken);
          break;
        }
      }
    }
  }
  const brought = [...found.values()];
  if (brought.length === 0) return [];
  const named = await tx.studentGroup.findMany({ where: { id: { in: [...new Set(brought.map((taken) => taken.groupId))] } }, select: { id: true, name: true } });
  const names = new Map(named.map((group) => [group.id, group.name]));
  return brought
    .map((taken) => ({ className: names.get(taken.groupId) ?? '', day: taken.day, rast: taken.rast, start: taken.from, end: taken.to }))
    .sort((a, b) => a.day - b.day || a.className.localeCompare(b.className, 'sv') || a.start.localeCompare(b.start))
    .map((params) => ({ code: LESSON_ON_RAST, params }));
}
