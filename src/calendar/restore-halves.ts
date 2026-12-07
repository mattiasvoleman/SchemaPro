import { Prisma, type PrismaClient } from '@prisma/client';
import { keepExemptions } from './lesson-exemption';
import { lessonKey, likeness, moveRows, templateKey, type MoveContext, type TemplateFields } from './restore-calendar';

/*
 * HALVOR I EN ÅTERSTÄLLNING (E6-2, g566).
 *
 * En lektion som delats från en vecka (lesson-split.service.ts) är två lektioner i tabellen och en i skolans huvud: samma allt utom veckorna, och fönstren följer på
 * varandra. En version som sparats FÖRE delningen har den som EN lektion. pairTemplates paras ett till ett, så en återställning lät en halva ta över lektionens rader
 * och tog bort den andra: dess kommande rader (med vikarie och anteckningar, som skolan fick frågan om) och dess gamla rader (som blev rader utan lektion, och som
 * en publicering från idag lade ut en gång till för dagens datum). Vilken halva som blev kvar avgjordes av vilken uuid som var lägst: 6 av 10 gånger den ena, 4 av 10
 * den andra, i samma värld.
 *
 * Här slås halvorna ihop FÖRE parningen, som sammanslagningen gör (raderna flyttas till den första, sedan tas de andra bort), men bara när versionen håller exakt den
 * lektion halvorna blir tillsammans: samma allt, och ett fönster som är den första halvans början till den sista halvans slut. Det gäller också en DEL av en kedja: är
 * lektionen delad en gång till efter att versionen sparades (A, B och C, där versionen håller A och B+C) slås B och C ihop och A står kvar. Den längsta delen som
 * versionen håller tas först, och varje lektion i versionen svarar för en del. En halva som versionen håller som den är står kvar, och en version som håller en lektion
 * som skiljer sig från halvorna i något annat rörs inte här och paras som förut.
 */

/** A lesson of the year as a restore reads it. `splitOfId` is the band to the lesson it was cut from (E6-2b), where the year has one. */
export type YearTemplate = TemplateFields & { id: string; splitOfId?: string | null };

const DAY = 86_400_000;
const dayAfter = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + DAY).toISOString().slice(0, 10);
/** The lesson without its weeks: what two halves have in common. */
const sameLesson = (template: TemplateFields): string => templateKey({ ...template, startDate: null, endDate: null });

/** Chains of lessons that are halves of one: equal in everything but the weeks, each beginning the day after the one before it ends. Each chain is listed from its first half. */
export function chainsOfHalves(current: readonly YearTemplate[]): YearTemplate[][] {
  const groups = new Map<string, YearTemplate[]>();
  for (const lesson of current) {
    const key = sameLesson(lesson);
    groups.set(key, [...(groups.get(key) ?? []), lesson]);
  }
  const chains: YearTemplate[][] = [];
  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? '') || (a.id < b.id ? -1 : 1));
    const used = new Set<string>();
    for (const first of ordered) {
      if (used.has(first.id)) continue;
      used.add(first.id);
      const chain = [first];
      for (;;) {
        const end = chain[chain.length - 1]!.endDate;
        if (!end) break;
        const next = ordered.find((other) => !used.has(other.id) && other.startDate === dayAfter(end));
        if (!next) break;
        used.add(next.id);
        chain.push(next);
      }
      if (chain.length > 1) chains.push(chain);
    }
  }
  return chains;
}

/**
 * The parts of the year's chains of halves that the version holds as ONE lesson, each from its first half: along a chain, from each half, the longest run whose whole is
 * in the version. Each lesson of the version answers for one run, and never for one that the year also has a lesson just like (a half the version holds as it is, or a
 * lesson beside the halves that is their whole already): that lesson is what the pairing gives it, and a run joined for it as well would leave one of the two with
 * nothing in the version and take it away with its rows.
 */
export function runsTheVersionHolds(current: readonly YearTemplate[], restored: readonly TemplateFields[]): YearTemplate[][] {
  const left = new Map<string, number>();
  for (const template of restored) left.set(templateKey(template), (left.get(templateKey(template)) ?? 0) + 1);
  for (const lesson of current) {
    const key = templateKey(lesson);
    const count = left.get(key) ?? 0;
    if (count > 0) left.set(key, count - 1);
  }
  const runs: YearTemplate[][] = [];
  for (const chain of chainsOfHalves(current)) {
    let at = 0;
    while (at < chain.length) {
      let taken = 1;
      for (let end = chain.length - 1; end > at; end -= 1) {
        const key = templateKey({ ...chain[at]!, endDate: chain[end]!.endDate });
        if ((left.get(key) ?? 0) === 0) continue;
        left.set(key, left.get(key)! - 1);
        runs.push(chain.slice(at, end + 1));
        taken = end - at + 1;
        break;
      }
      at += taken;
    }
  }
  return runs;
}

/**
 * Joins every run of halves the version holds as one lesson (runsTheVersionHolds): the later halves' rows go to the first (held first, in id order, as a hand edit
 * holds them), the first takes the last one's end, and the later halves are deleted, after their rows have left (a delete would let go of them: SET NULL). The caller holds
 * the year's lessons (lockYearLessons). Returns the year's lessons as they stand after, for the pairing that follows.
 */
export async function joinHalvesTheVersionHolds(
  tx: PrismaClient,
  current: readonly YearTemplate[],
  restored: readonly TemplateFields[],
): Promise<{ current: YearTemplate[]; joined: number }> {
  let result = [...current];
  let joined = 0;
  for (const run of runsTheVersionHolds(current, restored)) {
    const first = run[0]!;
    const last = run[run.length - 1]!;
    const later = run.slice(1).map((half) => half.id);
    await keepExemptions(tx);
    await tx.$queryRaw(
      Prisma.sql`SELECT c."id" FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(${later}::uuid[]) ORDER BY c."id" FOR UPDATE OF c`,
    );
    // The API's clock, as every raw write of a row stamps it: the calendar feed's version and each event's SEQUENCE are read from it.
    await tx.$executeRaw(
      Prisma.sql`UPDATE "CalendarLessons" SET "masterLessonId" = ${first.id}::uuid, "updatedAt" = ${new Date()}::timestamptz WHERE "masterLessonId" = ANY(${later}::uuid[])`,
    );
    await tx.masterLesson.update({
      where: { id: first.id },
      data: { endDate: last.endDate ? new Date(`${last.endDate}T00:00:00.000Z`) : null },
      select: { id: true },
    });
    await tx.masterLesson.deleteMany({ where: { id: { in: later } } });
    result = result.filter((lesson) => !later.includes(lesson.id)).map((lesson) => (lesson.id === first.id ? { ...lesson, endDate: last.endDate } : lesson));
    joined += later.length;
  }
  return { current: result, joined };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Halves that differ (E6-2b, del 2)
// ---------------------------------------------------------------------------------------------------------------------------------

/*
 * HALVOR SOM SKILJER SIG ÅT. The joining above needs halves that are equal in everything but the weeks; a version from before a cut that was followed by a change of the later half
 * (another teacher, room or hour from the cut) does not find them, and the pairing took the half that was most like the lesson and took the rest away with its rows (the vikarie
 * and the notes the school was asked about, and the old rows without a lesson). The band (MasterLesson.splitOfId) says which lessons are halves of one: a lesson, and the lessons
 * cut from it, and those cut from them, that follow on day by day, are halves of one lesson when the version holds exactly the lesson they make together (the same class and
 * subject, the other classes and pupils, the parity, and the first day of the first to the last day of the last).
 *
 * The first half stays. The rows of each later half that differs from the lesson the version holds are moved as that lesson is restored (moveRows: the day, the hour, the room, and the
 * lead teacher where nobody holds the lesson for a day, as for any lesson the version holds in another place) and then given to the first; the first, and every row it has, goes through the pairing that
 * follows as any lesson. A later half that is equal to the lesson apart from the weeks needs no move.
 */

/** Halves of one lesson that a version holds as one, found by the band. */
export interface BandedRun {
  first: YearTemplate;
  later: YearTemplate[];
  /** The lesson the version holds: the whole the halves make together. */
  whole: TemplateFields;
}

/** The lesson without its other classes and pupils' order or weeks: the class and subject, the audience, the parity and the weeks it runs. It has no place (no day, hour, room or teacher). */
const wholeKey = (template: TemplateFields): string => JSON.stringify([lessonKey(template), template.recurrence, template.startDate, template.endDate]);

/**
 * Takes out of `list` the lesson that `like` is most like, in the order the pairing uses (likeness: the place first, then the rest, then how far the hours are). Lessons that make the
 * same whole (two lessons of a class in one subject, for the same pupils and the same weeks: any school has them) are told apart by the place they have, never by the order the version was
 * saved in, which is the order the rows happened to lie in.
 */
function takeMostAlike(list: TemplateFields[], like: TemplateFields): TemplateFields | undefined {
  let best = -1;
  let bestLike: ReturnType<typeof likeness> | null = null;
  list.forEach((candidate, index) => {
    const mine = likeness(like, candidate);
    const better = bestLike === null || mine.place > bestLike.place || (mine.place === bestLike.place && (mine.rest > bestLike.rest || (mine.rest === bestLike.rest && mine.gap < bestLike.gap)));
    if (better) {
      best = index;
      bestLike = mine;
    }
  });
  return best < 0 ? undefined : list.splice(best, 1)[0];
}

/** Halves of a lesson as the band names them: the lesson and the lessons cut from it, and from those, at any depth. */
function bandedFamily(first: YearTemplate, current: readonly YearTemplate[]): YearTemplate[] {
  const children = new Map<string, YearTemplate[]>();
  for (const lesson of current) if (lesson.splitOfId) children.set(lesson.splitOfId, [...(children.get(lesson.splitOfId) ?? []), lesson]);
  const family: YearTemplate[] = [];
  const seen = new Set<string>([first.id]);
  const queue = [first.id];
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      family.push(child);
      queue.push(child.id);
    }
  }
  return family;
}

/**
 * The runs of halves, by the band, that the version holds as ONE lesson: from each lesson, the longest run of the lessons cut from it that follow on from it day by day, whose whole the
 * version has and the year has no other lesson that holds it. A lesson that is parked, or has another class, subject, audience or parity than the first, is no half of it.
 * Each lesson of the version answers for one run.
 */
export function bandedRunsTheVersionHolds(current: readonly YearTemplate[], restored: readonly TemplateFields[]): BandedRun[] {
  const wanted = new Map<string, TemplateFields[]>();
  for (const template of restored) wanted.set(wholeKey(template), [...(wanted.get(wholeKey(template)) ?? []), template]);
  // A lesson the year has that is the whole already holds it: no run is joined for the same lesson of the version. The lesson it holds is the one it is the same as, and, of those that
  // are not, the one it is most like (as the pairing gives it): the first the version happens to list is no better a guess than the last.
  const alone: YearTemplate[] = [];
  for (const lesson of current) {
    const list = wanted.get(wholeKey(lesson));
    const same = list?.findIndex((template) => templateKey(template) === templateKey(lesson)) ?? -1;
    if (list && same >= 0) list.splice(same, 1);
    else if (list && list.length > 0) alone.push(lesson);
  }
  for (const lesson of [...alone].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const list = wanted.get(wholeKey(lesson));
    if (list && list.length > 0) takeMostAlike(list, lesson);
  }
  const used = new Set<string>();
  const runs: BandedRun[] = [];
  const ordered = [...current].sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? '') || (a.id < b.id ? -1 : 1));
  for (const first of ordered) {
    if (used.has(first.id) || first.isParked) continue;
    const family = bandedFamily(first, current).filter(
      (half) => !used.has(half.id) && !half.isParked && lessonKey(half) === lessonKey(first) && half.recurrence === first.recurrence,
    );
    const chain = [first];
    for (;;) {
      const end = chain[chain.length - 1]!.endDate;
      if (!end) break;
      const next = family.find((half) => !chain.includes(half) && half.startDate === dayAfter(end));
      if (!next) break;
      chain.push(next);
    }
    for (let end = chain.length - 1; end >= 1; end -= 1) {
      const candidates = wanted.get(wholeKey({ ...first, endDate: chain[end]!.endDate }));
      const whole = candidates ? takeMostAlike(candidates, first) : undefined;
      if (!whole) continue;
      runs.push({ first, later: chain.slice(1, end + 1), whole });
      for (const half of chain.slice(0, end + 1)) used.add(half.id);
      break;
    }
  }
  return runs;
}

/** The later halves of the runs that differ from the lesson the version holds in more than their weeks: the ones whose rows are moved. */
export function halvesToMove(runs: readonly BandedRun[]): YearTemplate[] {
  return runs.flatMap((run) => run.later.filter((half) => sameLesson(half) !== sameLesson(run.whole)));
}

/**
 * Joins the runs: each later half that differs has its rows moved as the lesson the version holds (`context` given, the calendar is the published one: Direkt), then its rows go to the
 * first half (held first, in id order, stamped with the API's clock), the first takes the last one's end, the halves cut from a half that goes are halves of the first, and the later halves
 * are deleted. Without `context` no row is touched: in Utkast the published rows stay where they are and the publication that follows takes them (the rows of a lesson that is deleted are
 * recorded by the database). The caller holds the year's lessons (lockYearLessons). Returns the year's lessons as they stand after, and what the moves did.
 */
export async function joinBandedHalves(
  tx: PrismaClient,
  current: readonly YearTemplate[],
  runs: readonly BandedRun[],
  context?: MoveContext,
): Promise<{ current: YearTemplate[]; joined: number; moves: { moved: number; removed: number; reached: string[] }; reachedBy: Array<{ id: string } & TemplateFields> }> {
  let result = [...current];
  const moves = { moved: 0, removed: 0, reached: [] as string[] };
  const reachedBy: Array<{ id: string } & TemplateFields> = [];
  let joined = 0;
  for (const run of runs) {
    const { first, whole } = run;
    const last = run.later[run.later.length - 1]!;
    const later = run.later.map((half) => half.id);
    await keepExemptions(tx);
    if (context) {
      const moving = run.later.filter((half) => sameLesson(half) !== sameLesson(whole));
      const done = await moveRows(
        tx,
        moving.map((half) => ({ from: half, to: { id: half.id, ...whole } })),
        context,
      );
      moves.moved += done.moved;
      moves.removed += done.removed;
      moves.reached.push(...done.reached);
      // The lesson told of is the one the halves have become, as the lesson that is restored.
      if (moving.some((half) => done.reached.includes(half.id))) reachedBy.push({ id: first.id, ...whole });
      // FOR NO KEY UPDATE, as the publication's band holds the rows it moves (moveBandRows): the update that follows writes no key, and a register saved on one of these rows
      // (FOR KEY SHARE) is let past by it; held FOR UPDATE it waits out the restore, up to its 60 s (g634 F4).
      await tx.$queryRaw(Prisma.sql`SELECT c."id" FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(${later}::uuid[]) ORDER BY c."id" FOR NO KEY UPDATE OF c`);
      await tx.$executeRaw(
        Prisma.sql`UPDATE "CalendarLessons" SET "masterLessonId" = ${first.id}::uuid, "updatedAt" = ${new Date()}::timestamptz WHERE "masterLessonId" = ANY(${later}::uuid[])`,
      );
    }
    await tx.masterLesson.updateMany({ where: { splitOfId: { in: later }, id: { notIn: [first.id, ...later] } }, data: { splitOfId: first.id } });
    await tx.masterLesson.update({
      where: { id: first.id },
      data: { endDate: last.endDate ? new Date(`${last.endDate}T00:00:00.000Z`) : null },
      select: { id: true },
    });
    await tx.masterLesson.deleteMany({ where: { id: { in: later } } });
    result = result.filter((lesson) => !later.includes(lesson.id)).map((lesson) => (lesson.id === first.id ? { ...lesson, endDate: last.endDate } : lesson));
    joined += later.length;
  }
  return { current: result, joined, moves, reachedBy };
}
