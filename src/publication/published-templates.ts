import type { Prisma, PrismaClient } from '@prisma/client';
import { effectiveSegments } from './publication-validity';
import { snapshotRanges } from './published-grundschema';
import { publishModeOf } from './publish-mode';
import { partDayOf } from '../calendar/moved-from';

/**
 * What a published calendar row runs by: moved here from cancellation-core, so that the pass that is released (held-passes.ts) reads it without that module reading it back.
 */

/** A template as the slot check reads it: the master's, or a snapshot's row. */
export interface SlotTemplate {
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: Prisma.MasterLessonGetPayload<{ select: { recurrence: true } }>['recurrence'];
  startDate: Date | null;
  endDate: Date | null;
  /** DIRECT only: a parked lesson has no slot to carry a lesson to. */
  isParked?: boolean;
  /** DIRECT only: when the master was last written, which tells a template moved after a batch from an exception that was there before it. */
  updatedAt?: Date;
  /**
   * The room the template gives its lessons, which a lesson carried to the template's slot takes with it. A snapshot's names it
   * without a key, so the room may be gone since: a DRAFT reader that writes it asks first.
   */
  roomId?: string | null;
  /** The template's teachers: DIRECT's LEAD goes with a lesson carried to the template's slot, and an undone cover decision asks both. */
  teacherId?: string | null;
  coTeacherId?: string | null;
}

export const SLOT_SELECT = {
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  recurrence: true,
  startDate: true,
  endDate: true,
} as const;

/**
 * For each row, the published template it would run by (partDayOf: a moved
 * row's is that of the day it was moved from, while that day is ahead), or null
 * when its lesson no longer has one. DIRECT: the master itself. DRAFT: the
 * snapshot of the segment that day lies in (publication-validity.ts) — the
 * draft is not what is published. A row whose master was deleted in a draft
 * is keyed on its recorded id (PublicationPendingRemovals), as every
 * published-key reader keys it. A teacher the snapshot names and who has been
 * deleted since is nobody here, as the master's own key makes it
 * (readPublishedMasters).
 */
export async function publishedTemplates(
  tx: PrismaClient,
  schoolId: string,
  academicYearId: string,
  rows: ReadonlyArray<{ id: string; date: Date; movedFromDate?: Date | null; masterLessonId: string | null }>,
): Promise<Map<string, SlotTemplate | null>> {
  const out = new Map<string, SlotTemplate | null>();
  if (rows.length === 0) return out;
  const pending = new Map(
    (
      await tx.publicationPendingRemoval.findMany({
        where: { calendarLessonId: { in: rows.filter((row) => row.masterLessonId === null).map((row) => row.id) } },
        select: { calendarLessonId: true, masterLessonId: true },
      })
    ).map((entry) => [entry.calendarLessonId, entry.masterLessonId]),
  );
  const keyOf = (row: (typeof rows)[number]) => row.masterLessonId ?? pending.get(row.id) ?? null;
  const ids = [...new Set(rows.map(keyOf).filter((id): id is string => id !== null))];
  if ((await publishModeOf(tx, schoolId)) === 'DIRECT') {
    const masters = new Map(
      (await tx.masterLesson.findMany({ where: { id: { in: ids } }, select: { id: true, isParked: true, updatedAt: true, roomId: true, teacherId: true, coTeacherId: true, ...SLOT_SELECT } })).map(
        (master) => [master.id, master],
      ),
    );
    for (const row of rows) {
      const master = masters.get(keyOf(row) ?? '');
      out.set(row.id, master ?? null);
    }
    return out;
  }
  const segments = effectiveSegments(await snapshotRanges(tx, academicYearId));
  const bySegment = new Map<string, Map<string, SlotTemplate>>();
  for (const row of rows) {
    const date = partDayOf(row).toISOString().slice(0, 10);
    const segment = segments.find((entry) => entry.from <= date && date <= entry.to);
    const key = keyOf(row);
    if (!segment || key === null) {
      out.set(row.id, null);
      continue;
    }
    let published = bySegment.get(segment.publicationId);
    if (!published) {
      published = new Map(
        (
          await tx.publishedLesson.findMany({
            where: { publicationId: segment.publicationId, masterLessonId: { in: ids } },
            select: { masterLessonId: true, teacherId: true, coTeacherId: true, roomId: true, ...SLOT_SELECT },
          })
        ).map((lesson) => [lesson.masterLessonId, lesson]),
      );
      bySegment.set(segment.publicationId, published);
    }
    out.set(row.id, published.get(key) ?? null);
  }
  // PublishedLessons holds no key to its teachers: written on a pass, or kept by one, the id of somebody who is gone would be refused, or stay.
  const named = [...new Set([...out.values()].flatMap((t) => [t?.teacherId, t?.coTeacherId]).filter((id): id is string => Boolean(id)))];
  if (named.length === 0) return out;
  const people = new Set((await tx.user.findMany({ where: { id: { in: named } }, select: { id: true } })).map((person) => person.id));
  const stillThere = (id: string | null | undefined) => (id && people.has(id) ? id : null);
  for (const [rowId, template] of out) {
    if (template) out.set(rowId, { ...template, teacherId: stillThere(template.teacherId), coTeacherId: stillThere(template.coTeacherId) });
  }
  return out;
}
