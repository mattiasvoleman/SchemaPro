import type { Prisma, PrismaClient } from '@prisma/client';
import { effectiveSegments } from './publication-validity';
import { snapshotRanges } from './published-grundschema';
import { publishModeOf } from './publish-mode';
import { partDayOf, schoolDayFor } from '../calendar/moved-from';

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
  /** Set where the row stands on a date this lesson does not run on and ANOTHER HALF of it does: the lesson it was cut from, or one cut from it (splitOfId). */
  anotherHalfRunsThen?: boolean;
}

/** Whether a date is one the lesson does not run on: before its first or after its last. */
export const outsideTheLessonsDates = (lesson: { startDate?: Date | null; endDate?: Date | null }, date: Date): boolean =>
  (lesson.startDate != null && date < lesson.startDate) || (lesson.endDate != null && date > lesson.endDate);

/**
 * Whether NO HALF of the row's lesson runs on the date: a class teacher has moved the occasion there. A pass of a lesson that was cut can stand in the weeks of the other half, and that is
 * a date the lesson runs on.
 */
export const outsideTheLesson = (template: SlotTemplate, date: Date): boolean => outsideTheLessonsDates(template, date) && !template.anotherHalfRunsThen;

/** A lesson of the grundschema, or a snapshot's, as the halves of a cut are found among them. */
interface Half {
  id: string;
  splitOfId: string | null;
  startDate: Date | null;
  endDate: Date | null;
  isParked: boolean;
}

/** Whether a half other than `key` among those linked with it (splitOfId, either way) runs on `date`. */
function anotherHalfRuns(lessons: readonly Half[], key: string, date: Date): boolean {
  const linked = new Set([key]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const lesson of lessons) {
      if (!lesson.splitOfId || linked.has(lesson.id) === linked.has(lesson.splitOfId)) continue;
      linked.add(lesson.id).add(lesson.splitOfId);
      grew = true;
    }
  }
  return lessons.some((lesson) => lesson.id !== key && linked.has(lesson.id) && !lesson.isParked && !outsideTheLessonsDates(lesson, date));
}

const HALF_SELECT = { splitOfId: true, startDate: true, endDate: true, isParked: true } as const;

/**
 * Marks the templates whose row stands outside their dates and inside another half's (`anotherHalfRunsThen`). Few rows stand outside (a class teacher's occasion, a moved pass of a cut lesson),
 * and only they are read for. The halves are those of the same subject and class: the grundschema's in DIRECT (no publication), the snapshot's otherwise.
 */
async function markOtherHalves(
  tx: PrismaClient,
  academicYearId: string,
  rows: ReadonlyArray<{ id: string; date: Date }>,
  out: Map<string, SlotTemplate | null>,
  keyOf: (rowId: string) => string | null,
  publicationOf: ReadonlyMap<string, string> | null,
): Promise<void> {
  const read = new Map<string, Half[]>();
  for (const row of rows) {
    const template = out.get(row.id);
    const key = keyOf(row.id);
    if (!template || key === null || !outsideTheLessonsDates(template, row.date)) continue;
    const publicationId = publicationOf?.get(row.id);
    let halves = read.get(`${publicationId}:${key}`);
    if (!halves) {
      if (publicationOf === null) {
        const own = await tx.masterLesson.findUnique({ where: { id: key }, select: { subjectId: true, studentGroupId: true } });
        halves = own ? await tx.masterLesson.findMany({ where: { academicYearId, ...own }, select: { id: true, ...HALF_SELECT } }) : [];
      } else {
        const own = await tx.publishedLesson.findFirst({ where: { publicationId, masterLessonId: key }, select: { subjectId: true, studentGroupId: true } });
        halves = own
          ? (await tx.publishedLesson.findMany({ where: { publicationId, ...own }, select: { masterLessonId: true, ...HALF_SELECT } })).map(({ masterLessonId, ...half }) => ({ id: masterLessonId, ...half }))
          : [];
      }
      read.set(`${publicationId}:${key}`, halves);
    }
    if (anotherHalfRuns(halves, key, row.date)) out.set(row.id, { ...template, anotherHalfRunsThen: true });
  }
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
  const keys = new Map(rows.map((row) => [row.id, keyOf(row)]));
  const keyById = (rowId: string) => keys.get(rowId) ?? null;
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
    await markOtherHalves(tx, academicYearId, rows, out, keyById, null);
    return out;
  }
  const segments = effectiveSegments(await snapshotRanges(tx, academicYearId));
  const bySegment = new Map<string, Map<string, SlotTemplate>>();
  const publicationOf = new Map<string, string>();
  const today = await schoolDayFor(tx, rows);
  for (const row of rows) {
    const date = partDayOf(row, today).toISOString().slice(0, 10);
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
    publicationOf.set(row.id, segment.publicationId);
    out.set(row.id, published.get(key) ?? null);
  }
  // PublishedLessons holds no key to its teachers: written on a pass, or kept by one, the id of somebody who is gone would be refused, or stay.
  const named = [...new Set([...out.values()].flatMap((t) => [t?.teacherId, t?.coTeacherId]).filter((id): id is string => Boolean(id)))];
  if (named.length > 0) {
    const people = new Set((await tx.user.findMany({ where: { id: { in: named } }, select: { id: true } })).map((person) => person.id));
    const stillThere = (id: string | null | undefined) => (id && people.has(id) ? id : null);
    for (const [rowId, template] of out) {
      if (template) out.set(rowId, { ...template, teacherId: stillThere(template.teacherId), coTeacherId: stillThere(template.coTeacherId) });
    }
  }
  await markOtherHalves(tx, academicYearId, rows, out, keyById, publicationOf);
  return out;
}

/**
 * For rows moved from a day that has passed, in Utkast: what their lesson was published with in the part of that day, which such a row may still have (F9, followsFrom). The part a row
 * stands in governs it from then on (partDayOf), but a row left in the old part's teachers or room when the day passed is no decision somebody made for it. The lesson of that part is the
 * row's own, or the one it was cut from (splitOfId) where the part is older than the cut. Empty in Direkt, which has no parts.
 */
export async function originTemplates(
  tx: PrismaClient,
  schoolId: string,
  academicYearId: string,
  rows: ReadonlyArray<{ id: string; movedFromDate?: Date | null; masterLessonId: string | null }>,
): Promise<Map<string, SlotTemplate>> {
  const out = new Map<string, SlotTemplate>();
  const today = await schoolDayFor(tx, rows);
  let ask = rows.flatMap((row) => (row.movedFromDate && row.movedFromDate.toISOString().slice(0, 10) < today ? [{ id: row.id, date: row.movedFromDate, masterLessonId: row.masterLessonId }] : []));
  if (ask.length === 0 || (await publishModeOf(tx, schoolId)) === 'DIRECT') return out;
  // A lesson cut again and again is followed up as far as the part has none of it; no lesson is cut this many times.
  for (let up = 0; ask.length > 0 && up < 8; up += 1) {
    const found = await publishedTemplates(tx, schoolId, academicYearId, ask);
    for (const row of ask) {
      const template = found.get(row.id);
      if (template) out.set(row.id, template);
    }
    const missing = ask.filter((row) => !out.has(row.id) && row.masterLessonId !== null);
    if (missing.length === 0) break;
    const cut = await tx.masterLesson.findMany({ where: { id: { in: missing.map((row) => row.masterLessonId!) }, splitOfId: { not: null } }, select: { id: true, splitOfId: true } });
    const from = new Map(cut.map((lesson) => [lesson.id, lesson.splitOfId!]));
    ask = missing.flatMap((row) => (from.has(row.masterLessonId!) ? [{ ...row, masterLessonId: from.get(row.masterLessonId!)! }] : []));
  }
  return out;
}
