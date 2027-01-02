import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { mergeRemoved, type DecisionRow, type writeDecision } from './cover-decisions';

/**
 * The decisions of a write that decides many lessons at once (day-apply-store.ts, board-store.ts): read once, written here so that a later decision sees the earlier ones as it
 * did when each was written on its own, and written to the database at the end as sets.
 */
export interface DecisionBook {
  /** The decisions on these lessons, oldest first (the undo order), each a copy. */
  on(lessonIds: readonly string[]): DecisionRow[];
  /** writeDecision's (cover-decisions.ts). Answers the pair it wrote. */
  write(args: Parameters<typeof writeDecision>[1]): { absenceId: string; calendarLessonId: string };
  /** The vikarie of a decision changed and nothing else. Answers the pair it wrote. */
  retarget(decisionId: string, substituteId: string): { absenceId: string; calendarLessonId: string };
  /** The decision taken away (Ångra). */
  remove(decisionId: string): void;
  flush(tx: PrismaClient): Promise<void>;
}

interface DecisionState extends DecisionRow {
  decidedByUserId?: string | null;
  schoolId: string;
  /** 'NEW': inserted by the flush; 'WRITTEN': every column set again; 'RETARGETED': the vikarie alone. */
  write?: 'NEW' | 'WRITTEN' | 'RETARGETED';
}

export function decisionBook(schoolId: string, rows: readonly DecisionRow[]): DecisionBook {
  const decisions: DecisionState[] = rows.map((row) => ({ ...row, schoolId }));
  // Each decision's time later than the one before it ON THE SAME LESSON, as one write after another gave them: Ångra takes a lesson's newest first, and only a lesson's own
  // decisions are compared. One counter for the whole day put the 200th decision of an apply 199 ms ahead of the clock; one per lesson keeps it a millisecond or two (g614 L-5).
  const lastOn = new Map<string, number>();
  const stamp = (lessonId: string): Date => {
    const at = Math.max(Date.now(), (lastOn.get(lessonId) ?? 0) + 1);
    lastOn.set(lessonId, at);
    return new Date(at);
  };

  const removed = new Set<string>();

  const byId = (id: string): DecisionState => {
    const row = decisions.find((candidate) => candidate.id === id);
    if (!row) throw new Error('A write of many decisions writes the decisions it has read.');
    return row;
  };

  return {
    on: (lessonIds) => {
      const wanted = new Set(lessonIds);
      return decisions
        .filter((row) => wanted.has(row.calendarLessonId) && !removed.has(row.id))
        .sort((a, b) => a.decidedAt.getTime() - b.decidedAt.getTime() || (a.id < b.id ? -1 : 1))
        .map((row) => ({ ...row, removedTeachers: [...row.removedTeachers] }));
    },
    write: (args) => {
      const removedTeachers = mergeRemoved(args.existing?.removedTeachers ?? [], args.removed);
      const previousNote = args.decision === 'SUPERVISED_STUDY' ? (args.previousNote ?? null) : null;
      let row: DecisionState;
      if (args.existing) {
        row = byId(args.existing.id);
        Object.assign(row, { decision: args.decision, removedTeachers, substituteId: args.substituteId, previousNote, decidedByUserId: args.decidedByUserId, decidedAt: stamp(args.lessonId) });
        if (row.write !== 'NEW') row.write = 'WRITTEN';
      } else {
        row = {
          id: randomUUID(),
          schoolId: args.schoolId,
          absenceId: args.absenceId,
          calendarLessonId: args.lessonId,
          absentTeacherId: args.absentTeacherId,
          removedTeachers,
          decision: args.decision,
          substituteId: args.substituteId,
          previousNote,
          decidedByUserId: args.decidedByUserId,
          decidedAt: stamp(args.lessonId),
          write: 'NEW',
        };
        decisions.push(row);
      }
      return { absenceId: row.absenceId, calendarLessonId: row.calendarLessonId };
    },
    retarget: (decisionId, substituteId) => {
      const row = byId(decisionId);
      row.substituteId = substituteId;
      row.write ??= 'RETARGETED';
      return { absenceId: row.absenceId, calendarLessonId: row.calendarLessonId };
    },
    remove: (decisionId) => {
      removed.add(byId(decisionId).id);
    },
    flush: async (tx) => {
      // Rows in the order of their lesson and then their pair, so that the key locks of the inserts are taken in the same order each time.
      const ordered = [...decisions].sort((a, b) => (a.calendarLessonId + a.absenceId < b.calendarLessonId + b.absenceId ? -1 : 1));
      const made = ordered.filter((row) => row.write === 'NEW');
      if (made.length > 0) {
        await tx.teacherAbsenceCover.createMany({
          data: made.map((row) => ({
            id: row.id,
            schoolId: row.schoolId,
            absenceId: row.absenceId,
            calendarLessonId: row.calendarLessonId,
            absentTeacherId: row.absentTeacherId,
            decision: row.decision,
            removedTeachers: row.removedTeachers as unknown as Prisma.InputJsonValue,
            substituteId: row.substituteId,
            previousNote: row.previousNote,
            decidedByUserId: row.decidedByUserId ?? null,
            decidedAt: row.decidedAt,
          })),
        });
      }
      const written = ordered.filter((row) => row.write === 'WRITTEN');
      if (written.length > 0) {
        const count = await tx.$executeRaw`
          UPDATE "TeacherAbsenceCovers" AS c
             SET "decision" = v."decision"::"CoverDecisionKind", "removedTeachers" = v."removed"::jsonb, "substituteId" = v."substituteId",
                 "previousNote" = v."previousNote", "decidedByUserId" = v."decidedByUserId", "decidedAt" = v."decidedAt"
            FROM unnest(
                   ${written.map((row) => row.id)}::uuid[], ${written.map((row) => row.decision)}::text[],
                   ${written.map((row) => JSON.stringify(row.removedTeachers))}::text[], ${written.map((row) => row.substituteId)}::uuid[],
                   ${written.map((row) => row.previousNote)}::text[], ${written.map((row) => row.decidedByUserId ?? null)}::uuid[],
                   ${written.map((row) => row.decidedAt.toISOString())}::timestamptz[]
                 ) AS v("id", "decision", "removed", "substituteId", "previousNote", "decidedByUserId", "decidedAt")
           WHERE c."id" = v."id"`;
        if (count !== written.length) throw gone();
      }
      const retargeted = ordered.filter((row) => row.write === 'RETARGETED');
      if (retargeted.length > 0) {
        const count = await tx.$executeRaw`
          UPDATE "TeacherAbsenceCovers" AS c SET "substituteId" = v."substituteId"
            FROM unnest(${retargeted.map((row) => row.id)}::uuid[], ${retargeted.map((row) => row.substituteId)}::uuid[]) AS v("id", "substituteId")
           WHERE c."id" = v."id"`;
        if (count !== retargeted.length) throw gone();
      }
      // Last, as one undo: the vikarie of the other decisions is set again before this one goes.
      if (removed.size > 0) {
        const { count } = await tx.teacherAbsenceCover.deleteMany({ where: { id: { in: [...removed].sort() } } });
        if (count !== removed.size) throw gone();
      }
    },
  };
}

/** What Prisma's `update` says of a row that is not there any more (a decision removed under this write, by its absence). */
export const gone = () =>
  new Prisma.PrismaClientKnownRequestError('An operation failed because it depends on one or more records that were required but not found.', {
    code: 'P2025',
    clientVersion: Prisma.prismaVersion.client,
  });
