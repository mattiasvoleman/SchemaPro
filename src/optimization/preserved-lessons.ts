import type { Prisma } from '@prisma/client';

/**
 * Master lessons a regeneration leaves alone, expressed once.
 *
 * The first shape is the whole rule: `isGenerated` is false on everything the
 * optimizer did not produce, and nothing else in the timetable is the
 * machine's to replace. The other three are what a human has since done to a
 * lesson the machine did produce — locked it into place, opened it to a second
 * class, filled it with named students — each an intent the solver cannot
 * express and therefore could never put back.
 *
 * Ownership used to be inferred from the row looking untouched: default
 * recurrence and no dates, so nobody has been here, so it is ours. That held
 * only while nothing but a human ever set those columns. A generated lesson
 * now inherits its requirement's window, so "kemi bara på vårterminen"
 * describes the optimizer's own output exactly as well as a handmade lesson —
 * and read as handmade it was preserved, its requirement still counted as
 * unmet, and the next run stacked a second copy on top of it. Every press of
 * generate added another layer. The three window conditions are gone from this
 * list for that reason, and a handmade lesson carrying a window is caught by
 * `isGenerated: false` like every other handmade lesson.
 *
 * FÖRLAGDA POSTER: A LOCK GENERERA WROTE ITSELF IS NOT KEPT. A förläggning on
 * a timplanspost (TeachingRequirementPlacement) reaches the grundschema as a
 * lesson that is locked, generated and marked (`fromPlacement`): locked so
 * that a swap, Optimera salar and the klasslärare leave it where the school
 * placed it, marked so that the next Generera writes it again from the post's
 * förläggningar as they then stand. Kept as a lock, it would stand beside the
 * förläggning sent again — the same lesson twice, and a post with more
 * lessons placed than it has. So the lock arm asks for no mark. A placed
 * lesson somebody has since given a second class or named pupils, or a window
 * (which hands it over, isGenerated false), is kept by that arm as any lesson
 * is; its förläggning is then judged against it at Generera, and a post that
 * has both is refused by name (placement-judge.ts) rather than laid twice.
 * Removing a förläggning reaches the grundschema at the next Generera too:
 * the marked lesson goes with the draft, and nothing pins its lesson.
 *
 * Referenced from every place that must agree exactly: the fetch that
 * forwards these to the engine as immovable placements, the delete that
 * clears the machine-owned remainder, a schemaförslag's counts, and the judge
 * of a förläggning (src/requirement-placements/placement-judge.ts), which
 * holds a placed lesson against the same lessons Generera will keep. One
 * constant, because a lesson that is in one list and not the other is either
 * sent twice or thrown away.
 */
export const PRESERVED_FROM_REGENERATION: Prisma.MasterLessonWhereInput[] = [
  { isGenerated: false },
  { isLocked: true, fromPlacement: false },
  { extraGroups: { some: {} } },
  { participants: { some: {} } },
];

/**
 * The lessons Generera KEEPS and plans around: the preserved ones that occupy
 * the grid (a parked lesson is kept like any hand-made one but occupies
 * nothing, so the engine is not blocked out of an hour nobody is in). The one
 * statement of that read for every reader that must hold the same lessons: the
 * fetch of Generera, its apply's check, the judge of a förläggning, the lessons
 * a post's locks are counted from and the week of förläggningar's "kept" and
 * "left" (review of #315, MEDEL-1: each wrote the three keys out itself, and a
 * reader that dropped an arm saw a different week than the run did).
 */
export function keptMastersWhere(academicYearId: string): Prisma.MasterLessonWhereInput {
  return { academicYearId, isParked: false, OR: PRESERVED_FROM_REGENERATION };
}

/** PRESERVED_FROM_REGENERATION asked of a row that is read already, with the counts of its lists. The two are one rule, held together by preserved-lessons.spec.ts: an arm added there is added here. */
export const keptByGenerera = (row: { isGenerated: boolean; isLocked: boolean; fromPlacement: boolean; _count: { participants: number; extraGroups: number } }): boolean =>
  !row.isGenerated || (row.isLocked && !row.fromPlacement) || row._count.extraGroups > 0 || row._count.participants > 0;

/**
 * The lessons the last Generera laid and nobody has taken over: what the NEXT Generera replaces (the complement of
 * PRESERVED_FROM_REGENERATION), not parked, and not those it wrote from a förläggning, which are the week's cards
 * (`fromPlacement`: a post's rows come back as locked lessons of their own). The week of förläggningar draws them behind
 * its cards when the school asks to see the latest schedule (GET /teaching-requirements/placements/latest). Stated
 * here, next to the arms it is the complement of, so that a fifth arm of PRESERVED_FROM_REGENERATION moves it too.
 */
export function generatedMastersWhere(academicYearId: string): Prisma.MasterLessonWhereInput {
  return { academicYearId, isParked: false, fromPlacement: false, NOT: { OR: PRESERVED_FROM_REGENERATION } };
}
