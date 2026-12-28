import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { readBoardFacts } from '../swaps/board-rules';
import { CURRENT, rostersOfYear, type RosterBasis } from '../year-rollover/projected-rosters';
import { rastBlocksOf } from './board-rasts';
import { ConflictReads } from './conflict-reads';
import { dayCapBrought, dayCapOf, LESSON_ON_RAST, readCapDays, type DayRuleWarning } from './day-rules-judge';
import { gradeNumberingOf, SCHOOL_WEEKDAYS } from './lesson-judge';
import { type DayEntry, readsOfTransaction, readStandingDays } from './lunch-break-reads';
import type { RastRow } from './rasts-for-span';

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
  /** The minutes of the rast that a lesson of the group lies on. */
  minutes: Set<number>;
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

  const takenIn = (week: Week): Map<string, Taken> => {
    const taken = new Map<string, Taken>();
    for (const [day, entries] of week) {
      const blocksOf = new Map<string, ReturnType<typeof rastBlocksOf>>();
      for (const entry of entries) {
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
            if (from >= to) continue;
            const key = `${groupId}|${day}|${block.name}|${block.from}`;
            const held = taken.get(key) ?? { groupId, day, rast: block.name, from: block.from, to: block.to, minutes: new Set<number>() };
            for (let minute = from; minute < to; minute += 1) held.minutes.add(minute);
            taken.set(key, held);
          }
        }
      }
    }
    return taken;
  };

  const had = takenIn(before);
  const brought = [...takenIn(after)].filter(([key, now]) => [...now.minutes].some((minute) => !had.get(key)?.minutes.has(minute))).map(([, now]) => now);
  if (brought.length === 0) return [];
  const named = await tx.studentGroup.findMany({ where: { id: { in: [...new Set(brought.map((taken) => taken.groupId))] } }, select: { id: true, name: true } });
  const names = new Map(named.map((group) => [group.id, group.name]));
  return brought
    .map((taken) => ({ className: names.get(taken.groupId) ?? '', day: taken.day, rast: taken.rast, start: taken.from, end: taken.to }))
    .sort((a, b) => a.day - b.day || a.className.localeCompare(b.className, 'sv') || a.start.localeCompare(b.start))
    .map((params) => ({ code: LESSON_ON_RAST, params }));
}
