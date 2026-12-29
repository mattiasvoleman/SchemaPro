import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { moveRowsByDays } from '../publication/split-band';
import { withoutNestedLoops } from './lesson-audience';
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

/** The end of each lesson set in one statement (a lesson's end is its first half's end once the halves that follow are joined to it); a lesson that is not there is a restore that did less than it meant to. */
async function setEnds(tx: PrismaClient, ends: ReadonlyArray<{ id: string; endDate: string | null }>): Promise<void> {
  const written = await tx.$executeRaw(Prisma.sql`
    UPDATE "MasterLessons" m SET "endDate" = v."endDate", "updatedAt" = ${new Date().toISOString()}::timestamptz
      FROM unnest(${ends.map((end) => end.id)}::uuid[], ${ends.map((end) => end.endDate)}::date[]) AS v("id", "endDate")
     WHERE m."id" = v."id"
  `);
  if (written !== ends.length) throw new Error(`A restore joined ${written} of ${ends.length} lessons.`);
}

/** The lessons cut from a half that goes cut from the first instead, in one statement for every run: not a lesson that goes itself and never the first from itself (the table forbids it). */
async function moveBands(tx: PrismaClient, laters: ReadonlyArray<{ id: string; first: string }>): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    UPDATE "MasterLessons" m SET "splitOfId" = v."first", "updatedAt" = ${new Date().toISOString()}::timestamptz
      FROM unnest(${laters.map((half) => half.id)}::uuid[], ${laters.map((half) => half.first)}::uuid[]) AS v("later", "first")
     WHERE m."splitOfId" = v."later" AND m."id" <> v."first" AND NOT (m."id" = ANY(${laters.map((half) => half.id)}::uuid[]))
  `);
}

/**
 * The year's lessons as they stand after a run is joined, for the pairing and the omsnitt that read them: the halves that went are gone, the first takes the last one's end, and the lessons cut from a half that
 * went are cut from the first (the table does the same: the statement that moves them, and for the first itself, a band to a half that went, the deletion lets go of it: SET NULL). A band to the lesson itself is
 * none (the table forbids it, and the list must not hold one: g659b F8).
 */
export function afterJoin(result: readonly YearTemplate[], first: YearTemplate, later: readonly string[], endDate: string | null): YearTemplate[] {
  return result
    .filter((lesson) => !later.includes(lesson.id))
    .map((lesson) => {
      const band = lesson.splitOfId && later.includes(lesson.splitOfId) ? { splitOfId: lesson.id === first.id ? null : first.id } : {};
      return lesson.id === first.id ? { ...lesson, ...band, endDate } : { ...lesson, ...band };
    });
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
  const runs = runsTheVersionHolds(current, restored);
  if (runs.length === 0) return { current: [...current], joined: 0 };
  await keepExemptions(tx);
  // ONE STATEMENT FOR EVERY RUN (g659 F6): a restore that joins a lesson for each class sent five statements for each, and a year of a thousand such lessons 45 s of the 60 a restore has.
  const laters = runs.flatMap((run) => run.slice(1).map((half) => ({ id: half.id, first: run[0]!.id })));
  const later = laters.map((half) => half.id);
  await tx.$queryRaw(Prisma.sql`SELECT c."id" FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(${later}::uuid[]) ORDER BY c."id" FOR UPDATE OF c`);
  // The API's clock, as every raw write of a row stamps it: the calendar feed's version and each event's SEQUENCE are read from it.
  // WITHOUT NESTED LOOPS (g661): under row security the planner takes the school's rows for one and joins them to the array with a nested loop, a comparison of every row of the school with every half
  // that goes (43 million for 1 000 lessons, 8 s), whatever the statistics say; a hash join reads each once (lesson-audience.ts, as split-band.ts does for the same statement).
  await withoutNestedLoops(tx, () =>
    tx.$executeRaw(
      Prisma.sql`UPDATE "CalendarLessons" c SET "masterLessonId" = v."first", "updatedAt" = ${new Date()}::timestamptz
                   FROM unnest(${later}::uuid[], ${laters.map((half) => half.first)}::uuid[]) AS v("later", "first") WHERE c."masterLessonId" = v."later"`,
    ),
  );
  await setEnds(tx, runs.map((run) => ({ id: run[0]!.id, endDate: run[run.length - 1]!.endDate })));
  // The halves cut from a half that goes are halves of the first, in the table and in the list the pairing and the omsnitt read (joinBandedHalves does the same): the table lets go of them when
  // the half is deleted (SET NULL), and a list that still names the deleted half breaks the chain after it in two (g659: a part the version holds as one, then a part that crosses).
  // Only when a lesson of the year is cut from a half that goes (the list is the year's lessons as they stand under the lock): without one the statement matches nothing, and a restore that joins a lesson per class asks for a statement of nothing.
  const firstOf = new Map(laters.map((half) => [half.id, half.first]));
  if (current.some((lesson) => lesson.splitOfId && firstOf.has(lesson.splitOfId) && !firstOf.has(lesson.id) && lesson.id !== firstOf.get(lesson.splitOfId))) await moveBands(tx, laters);
  await tx.masterLesson.deleteMany({ where: { id: { in: later } } });
  let result = [...current];
  for (const run of runs) result = afterJoin(result, run[0]!, run.slice(1).map((half) => half.id), run[run.length - 1]!.endDate);
  return { current: result, joined: later.length };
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
 * teachers where nobody holds the lesson for a day, as for any lesson the version holds in another place) and then given to the first; the first, and every row it has, goes through the pairing that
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

/** Halves of a lesson as the band names them: the lesson and the lessons cut from it, and from those, at any depth. `children` is the band of the year, by the lesson each was cut from. */
function bandedFamily(first: YearTemplate, children: ReadonlyMap<string, readonly YearTemplate[]>): YearTemplate[] {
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
 * The year's lessons as chains of halves, each from its first half: a lesson, and the lessons cut from it (the band) that follow on from it day by day and are halves of it (the same class, subject,
 * audience and parity), in the order the lessons begin. A lesson that is parked is no part of any. A lesson that was never cut is a chain of one.
 */
function yearChains(current: readonly YearTemplate[]): YearTemplate[][] {
  const children = new Map<string, YearTemplate[]>();
  for (const lesson of current) if (lesson.splitOfId) children.set(lesson.splitOfId, [...(children.get(lesson.splitOfId) ?? []), lesson]);
  const used = new Set<string>();
  const chains: YearTemplate[][] = [];
  const ordered = [...current].filter((lesson) => !lesson.isParked).sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? '') || (a.id < b.id ? -1 : 1));
  for (const first of ordered) {
    if (used.has(first.id)) continue;
    used.add(first.id);
    const family = bandedFamily(first, children).filter((half) => !used.has(half.id) && !half.isParked && lessonKey(half) === lessonKey(first) && half.recurrence === first.recurrence);
    const chain = [first];
    for (;;) {
      const end = chain[chain.length - 1]!.endDate;
      if (!end) break;
      const next = family.find((half) => !chain.includes(half) && half.startDate === dayAfter(end));
      if (!next) break;
      chain.push(next);
      used.add(next.id);
    }
    chains.push(chain);
  }
  return chains;
}

/** The version's lessons as chains of halves, by its band (versionChains), and each of its other lessons that is not parked as a chain of one. */
function versionUnits(restored: readonly VersionTemplate[]): VersionTemplate[][] {
  const chains = versionChains(restored);
  const inChain = new Set(chains.flat());
  return [...chains, ...restored.filter((template) => !template.isParked && !inChain.has(template)).map((template) => [template])];
}

/** A chain of halves' whole: the class and subject, the audience, the parity, and the weeks from the first half's first day to the last half's last day. */
const chainKey = (chain: readonly TemplateFields[]): string => wholeKey({ ...chain[0]!, endDate: chain[chain.length - 1]!.endDate });

/** Where a lesson stands in the week: the weekday and the hours. */
const placeOf = (half: TemplateFields): string => `${half.dayOfWeek}|${half.startTime}|${half.endTime}`;
/** Whether two halves have any week in common (a half without a start begins with the year, one without an end runs to its end). */
const overlaps = (a: TemplateFields, b: TemplateFields): boolean => (a.startDate ?? '') <= (b.endDate ?? '9999-12-31') && (b.startDate ?? '') <= (a.endDate ?? '9999-12-31');

/**
 * THE YEAR'S LESSONS AND THE VERSION'S, TWO BY TWO (g655). A class with three hours of a subject, one on each of three days, has three lessons with the same whole (class, subject, audience, parity, weeks) and
 * the whole tells them apart by nothing. Which of the year's chains was which of the version's was decided by the order of the ids (the first one asked took the only whole there was): the lesson that crossed
 * was left as it was, and a lesson the version holds as it is was put together and cut again, with a new id for its later half. Here every chain of the year is matched with one chain of the version, in the
 * order the pairing itself matches lessons (likeness: where the first halves stand, then the rest, then how far apart the hours are), the best pair first and each chain once. The version's chains that the year
 * has as they are are in the match too, so that they take their own and no other chain takes them. Only chains of the same whole are matched: a lesson that runs for other weeks is another lesson, and a chain
 * with no chain left of its whole is matched with none and is left to the pairing, as before.
 */
export function pairChains(current: readonly YearTemplate[], restored: readonly VersionTemplate[]): Array<{ year: YearTemplate[]; version: VersionTemplate[]; alone: boolean }> {
  const wholes = new Map<string, { years: YearTemplate[][]; versions: VersionTemplate[][] }>();
  const group = (key: string) => wholes.get(key) ?? wholes.set(key, { years: [], versions: [] }).get(key)!;
  for (const chain of yearChains(current)) group(chainKey(chain)).years.push(chain);
  for (const chain of versionUnits(restored)) group(chainKey(chain)).versions.push(chain);
  const pairs: Array<{ year: YearTemplate[]; version: VersionTemplate[]; alone: boolean }> = [];
  for (const { years, versions } of wholes.values()) {
    if (years.length === 0 || versions.length === 0) continue;
    // Every pair of the group with how alike the first halves are, how many halves of the two chains stand at the same place over some weeks they share, and how many halves from the first have the same weeks in both (the same cuts), best first; the ids break a tie nothing else does.
    const scored = years.flatMap((year, y) =>
      versions.map((version, v) => {
        let same = 0;
        while (same < year.length && same < version.length && year[same]!.startDate === version[same]!.startDate && year[same]!.endDate === version[same]!.endDate) same += 1;
        // How many halves of the two chains stand at the same place over some weeks they share: where the first halves are as alike as can be (lessons that all stood on other weekdays than the version\'s, at the hour they did),
        // the later halves tell which chain is which, and not an id.
        let agree = 0;
        for (const half of year) for (const other of version) if (overlaps(half, other) && placeOf(half) === placeOf(other)) agree += 1;
        return { y, v, like: likeness(year[0]!, version[0]!), same, agree };
      }),
    );
    const idOf = (chain: readonly VersionTemplate[]): string => chain[0]!.versionId ?? '';
    scored.sort(
      (a, b) =>
        b.like.place - a.like.place ||
        b.like.rest - a.like.rest ||
        a.like.gap - b.like.gap ||
        b.agree - a.agree ||
        b.same - a.same ||
        (years[a.y]![0]!.id < years[b.y]![0]!.id ? -1 : years[a.y]![0]!.id > years[b.y]![0]!.id ? 1 : 0) ||
        (idOf(versions[a.v]!) < idOf(versions[b.v]!) ? -1 : idOf(versions[a.v]!) > idOf(versions[b.v]!) ? 1 : 0),
    );
    const yearTaken = new Set<number>();
    const versionTaken = new Set<number>();
    for (const { y, v } of scored) {
      if (yearTaken.has(y) || versionTaken.has(v)) continue;
      yearTaken.add(y);
      versionTaken.add(v);
      // `alone`: the only chain of its whole on both sides, so that the pairing would have found its lesson without the match as well.
      pairs.push({ year: years[y]!, version: versions[v]!, alone: years.length === 1 && versions.length === 1 });
    }
  }
  return pairs;
}

/**
 * A chain of the year and the chain of the version it is matched with, cut into parts between the cuts they have in common: each part has the same weeks in both, and in each part the year's halves and the
 * version's are two ways to cut the same weeks. A part that is one half in each needs nothing.
 */
function segmentsOf(year: YearTemplate[], version: VersionTemplate[]): Array<{ year: YearTemplate[]; version: VersionTemplate[] }> {
  const versionCuts = new Set(version.slice(1).map((half) => half.startDate));
  const common = new Set(year.slice(1).map((half) => half.startDate).filter((date) => versionCuts.has(date)));
  const split = <T extends TemplateFields>(chain: T[]): T[][] => {
    const parts: T[][] = [[]];
    chain.forEach((half, index) => {
      if (index > 0 && common.has(half.startDate)) parts.push([]);
      parts[parts.length - 1]!.push(half);
    });
    return parts;
  };
  const years = split(year);
  const versions = split(version);
  return years.map((part, index) => ({ year: part, version: versions[index]! }));
}

/**
 * What a restore does with the halves of the year, part by part (segmentsOf) of each chain that is matched with a chain of the version (pairChains): `asOne` joins the year's halves of a part that the version holds as
 * one lesson, `crossing` joins the year's halves of a part that both cut, but in other places (the omsnitt: they are cut again after, as the version cuts them), and `cut` cuts a lesson of the year that the version
 * holds in halves. The three are the three kinds of part there is: the version has one half, the year has one half, or both have more.
 */
function planOf(current: readonly YearTemplate[], saved: readonly VersionTemplate[], options: { keepPlace?: boolean } = {}): { asOne: BandedRun[]; crossing: BandedRun[]; cuts: CutRun[] } {
  const plan = { asOne: [] as BandedRun[], crossing: [] as BandedRun[], cuts: [] as CutRun[] };
  const pairs = pairChains(current, saved);
  for (const { year, version, alone } of pairs) {
    for (const part of segmentsOf(year, version)) {
      const [first, ...later] = part.year;
      if (part.version.length === 1 && part.year.length === 1) continue;
      // UTKAST (g655), FOR A CROSSING PART: the join touches no row there. The publication that carries the draft gives the rows of a half that goes (a lesson the restore deletes) to the lesson that has the
      // same content, the same weekday and hours, and takes the rest (with the vikarie and the notes on them): E4-E6 of the review, a lesson whose later half stood at another weekday or hour, lost 4-5 days
      // of hand work and had 49-57 problems against main's 2 and 23-26. A crossing part where NO half that goes has the place of a half of the version that has some of its weeks (`adopted` below) is left to the
      // pairing, which writes the place in place and moves the rows, as before. (The first half stays: its rows are moved by the publication as a lesson that is written over, and given to the half of the version that has
      // their date.) NOT FOR A CHAIN THAT HAS COMPANY: with more than one chain of the whole on either side the pairing is what could not tell them apart, and leaving the part to it is the confusion this match is for
      // (g661: measured over 120 random worlds in Utkast with the exemption, 335-348 in damage, hand-work days taken by the publication 92, and without it 351-357 and 82: fewer days of hand work taken, which the publication
      // warns of (PUB_DAY_OPS_LOST), but more rows on a wrong lesson (+24) and duplicates (+11), which nothing warns of; 10 of the 120 worlds systematically worse, one of them from 0 to 11). NOT FOR THE HALVES THE VERSION HOLDS AS ONE:
      // there the probe that holds Utkast to Direkt row for row (probe-dela-lektion-utkast, (dq)) fails when the part is left, and passes when it is joined.
      // ADOPTED = the publication gives the rows of at least one half that goes to a half of the version (the same weekday and hours over some of the weeks they share). Joining loses the rows of the weeks
      // where no half of the version has the place; leaving the part to the pairing loses the rows of the weeks between the two cuts whatever their place, so it is better only when nothing would be
      // adopted at all (g659: measured over 120 random worlds in Utkast, hand work and rows on a wrong lesson 634 for main, 453 for 'every half that goes', 329 for 'some half that goes').
      const adopted = later.some((half) => part.version.some((other) => overlaps(half, other) && placeOf(half) === placeOf(other)));
      if (part.version.length === 1) {
        plan.asOne.push({ first: first!, later, whole: fieldsOf(part.version[0]!, part.version[0]!.endDate) });
      } else if (part.year.length === 1) {
        plan.cuts.push({ lesson: first!, halves: part.version });
      } else {
        if (options.keepPlace && alone && !adopted) continue;
        plan.crossing.push({ first: first!, later, whole: fieldsOf(first!, part.year[part.year.length - 1]!.endDate) });
      }
    }
  }
  // The lessons that no chain is matched with are found by the whole they make, as before (a version from before the band, a part of a chain that the version holds as a lesson of its own).
  const pairedYear = new Set(pairs.flatMap((pair) => pair.year.map((half) => half.id)));
  const pairedVersion = new Set<VersionTemplate>(pairs.flatMap((pair) => pair.version));
  const leftYear = current.filter((lesson) => !pairedYear.has(lesson.id));
  const leftVersion = saved.filter((template) => !pairedVersion.has(template));
  plan.asOne.push(...bandedRunsByWhole(leftYear, leftVersion));
  plan.cuts.push(...cutRunsByWhole(leftYear, leftVersion));
  return plan;
}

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

/**
 * THE LESSONS THAT NO CHAIN OF THE VERSION IS MATCHED WITH (pairChains). The runs of halves, by the band, that the version holds as ONE lesson, found by the whole each makes: from each lesson, the longest run of the
 * lessons cut from it that follow on from it day by day, whose whole the version has and the year has no other lesson that holds it. It is how the halves of a version that holds the lesson in other parts than the
 * year's chain (a version from before the band, or one that holds a part of the chain as a lesson) are found. A lesson that is parked, or has another class, subject, audience or parity than the first, is no half
 * of it. Each lesson of the version answers for one run.
 */
function bandedRunsByWhole(current: readonly YearTemplate[], restored: readonly TemplateFields[]): BandedRun[] {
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
  const children = new Map<string, YearTemplate[]>();
  for (const lesson of current) if (lesson.splitOfId) children.set(lesson.splitOfId, [...(children.get(lesson.splitOfId) ?? []), lesson]);
  const used = new Set<string>();
  const runs: BandedRun[] = [];
  const ordered = [...current].sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? '') || (a.id < b.id ? -1 : 1));
  for (const first of ordered) {
    if (used.has(first.id) || first.isParked) continue;
    const family = bandedFamily(first, children).filter(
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

/**
 * THE LESSONS THAT NO CHAIN OF THE YEAR IS MATCHED WITH (pairChains). The lessons of the year that the version holds in halves, found by the whole the halves make: from each lesson of the version that others were cut
 * from, the longest runs of the lessons cut from it (at any depth) that follow on day by day, whose whole the year has as ONE lesson that no lesson of the version is the same as. A lesson that is parked, or has another
 * class, subject, audience or parity than the first of the run, is no half of it. Each lesson of the year is cut for one run. The year's lesson is the one the first half is most like.
 */
function cutRunsByWhole(current: readonly YearTemplate[], restored: readonly VersionTemplate[]): CutRun[] {
  const chains = versionChains(restored);
  if (chains.length === 0) return [];
  // The lessons of the year that are the same as a lesson of the version are that lesson's: they are not cut for another.
  const left = new Map<string, number>();
  for (const template of restored) left.set(templateKey(template), (left.get(templateKey(template)) ?? 0) + 1);
  // The lessons that are not, by their whole (the class, subject, audience and parity and the weeks): a school of hundreds of cut lessons asks for each of them without reading the rest.
  const free = new Map<string, YearTemplate[]>();
  for (const lesson of [...current].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const count = left.get(templateKey(lesson)) ?? 0;
    if (count > 0) left.set(templateKey(lesson), count - 1);
    else if (!lesson.isParked) {
      const key = wholeKey(lesson);
      const list = free.get(key);
      if (list) list.push(lesson);
      else free.set(key, [lesson]);
    }
  }
  const runs: CutRun[] = [];
  for (const chain of chains) {
    let at = 0;
    while (at < chain.length - 1) {
      let taken = 1;
      for (let end = chain.length - 1; end > at; end -= 1) {
        const whole = wholeKey({ ...chain[at]!, endDate: chain[end]!.endDate });
        const candidates = free.get(whole) ?? [];
        if (candidates.length === 0) continue;
        const lesson = candidates.reduce((best, candidate) => {
          const mine = likeness(chain[at]!, candidate);
          const theirs = likeness(chain[at]!, best);
          return mine.place > theirs.place || (mine.place === theirs.place && (mine.rest > theirs.rest || (mine.rest === theirs.rest && mine.gap < theirs.gap))) ? candidate : best;
        });
        candidates.splice(candidates.indexOf(lesson), 1);
        runs.push({ lesson, halves: chain.slice(at, end + 1) });
        taken = end - at + 1;
        break;
      }
      at += taken;
    }
  }
  return runs;
}

/**
 * The runs of halves, by the band, that the version holds as ONE lesson: the year's halves, along its chains, of the weeks one lesson of the version has. A lesson that is parked, or has another class, subject,
 * audience or parity than the first of a chain, is no half of it. Each chain of the year is matched with one chain of the version (pairChains), and each lesson of the version answers for one run.
 */
export function bandedRunsTheVersionHolds(current: readonly YearTemplate[], restored: readonly TemplateFields[]): BandedRun[] {
  return planOf(current, restored).asOne;
}

/** The fields of a template and nothing else: the id, the band and the version's own id are not what a lesson is. */
function fieldsOf(template: TemplateFields, endDate: string | null): TemplateFields {
  return {
    subjectId: template.subjectId,
    studentGroupId: template.studentGroupId,
    teacherId: template.teacherId,
    coTeacherId: template.coTeacherId,
    roomId: template.roomId,
    dayOfWeek: template.dayOfWeek,
    startTime: template.startTime,
    endTime: template.endTime,
    isParked: template.isParked,
    recurrence: template.recurrence,
    startDate: template.startDate,
    endDate,
    extraGroupIds: template.extraGroupIds,
    studentIds: template.studentIds,
  };
}

/*
 * OMSNITT (g642 F2). The year has a lesson in halves, cut at one date, and the version holds the same lesson in halves cut at another (the version was cut in week 10 and the year in week 20, or
 * in two and in three). Neither join above finds it (the version does not hold the lesson as one) and the cut below does not either (the year does not have it as one): the pairing wrote the
 * halves' weeks in place and the rows of the weeks between the two cuts were left outside their lesson's weeks and taken, with the vikarie and the notes on them.
 *
 * So the year's halves are joined first, as for a version that holds the lesson as one, and cut after in the version's halves (cutBandedHalves, which gives each half the rows of its own days, with
 * their ids, vikarie and notes): the rows change lesson between the year's halves by the two steps that already carry rows, and no new path for them is made. The lesson the halves make together is the
 * whole the version's chain makes (its first half's first day to its last half's last day), found in the year by the band as any other. Not for a chain the year already has in the version's halves (a
 * lesson for the weeks of each half: the pairing writes what else differs, in place, and the lessons keep their ids), not when one cut is only the other with more cuts (the lessons that are cut more are
 * put together or cut by the steps that already do it, and keep their ids), and not without a band in the version. The halves that are the same from the first stay as they are: it is the rest that is recut.
 */

/**
 * The runs of the year's halves, by the band, that make the whole a chain of the version's halves makes, and whose cut is not the version's: they are joined (joinBandedHalves) and cut again
 * after (cutRunsTheVersionHolds). The run's `whole` is the first half as it is with the whole's weeks, so that the rows of the later halves are moved to the place of the lesson they go to, which
 * is the first half's; the version's own places are written by the pairing that follows the cut.
 */
export function recutRunsTheVersionHolds(current: readonly YearTemplate[], restored: readonly VersionTemplate[], options: { keepPlace?: boolean } = {}): BandedRun[] {
  return planOf(current, restored, options).crossing;
}

/**
 * Every run of the year's halves that a restore joins before the pairing: the halves the version holds as one lesson (bandedRunsTheVersionHolds) and the halves of the parts that both cut, in other places, and are
 * cut again after (recutRunsTheVersionHolds, g642 F2). One matching of the year's chains and the version's decides both (pairChains), so that a lesson of one class and subject is the version's lesson it is most like
 * whatever the order of the ids.
 */
export function runsToJoin(current: readonly YearTemplate[], saved: readonly VersionTemplate[], options: { keepPlace?: boolean } = {}): BandedRun[] {
  const plan = planOf(current, saved, options);
  return [...plan.asOne, ...plan.crossing];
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
): Promise<{ current: YearTemplate[]; joined: number; moves: { moved: number; removed: number; reached: string[]; leftOpen: number }; reachedBy: Array<{ id: string } & TemplateFields> }> {
  const moves = { moved: 0, removed: 0, reached: [] as string[], leftOpen: 0 };
  const reachedBy: Array<{ id: string } & TemplateFields> = [];
  if (runs.length === 0) return { current: [...current], joined: 0, moves, reachedBy };
  await keepExemptions(tx);
  // ONE STATEMENT FOR EVERY RUN (g659 F6): a restore that joins a lesson for each class sent six statements for each, and 1 000 crossing lessons took 32 s of the 60 a restore has.
  const laters = runs.flatMap((run) => run.later.map((half) => ({ id: half.id, first: run.first.id })));
  const later = laters.map((half) => half.id);
  if (context) {
    const moving = runs.flatMap((run) => run.later.filter((half) => sameLesson(half) !== sameLesson(run.whole)).map((half) => ({ run, half })));
    const done = await moveRows(
      tx,
      moving.map(({ run, half }) => ({ from: half, to: { id: half.id, ...run.whole } })),
      context,
    );
    moves.moved += done.moved;
    moves.removed += done.removed;
    moves.leftOpen += done.leftOpen;
    moves.reached.push(...done.reached);
    // The lesson told of is the one the halves have become, as the lesson that is restored.
    for (const run of runs) if (moving.some((entry) => entry.run === run && done.reached.includes(entry.half.id))) reachedBy.push({ id: run.first.id, ...run.whole });
    // FOR NO KEY UPDATE, as the publication's band holds the rows it moves (moveBandRows): the update that follows writes no key, and a register saved on one of these rows
    // (FOR KEY SHARE) is let past by it; held FOR UPDATE it waits out the restore, up to its 60 s (g634 F4).
    await tx.$queryRaw(Prisma.sql`SELECT c."id" FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(${later}::uuid[]) ORDER BY c."id" FOR NO KEY UPDATE OF c`);
    await withoutNestedLoops(tx, () =>
      tx.$executeRaw(
        Prisma.sql`UPDATE "CalendarLessons" c SET "masterLessonId" = v."first", "updatedAt" = ${new Date()}::timestamptz
                     FROM unnest(${later}::uuid[], ${laters.map((half) => half.first)}::uuid[]) AS v("later", "first") WHERE c."masterLessonId" = v."later"`,
      ),
    );
  }
  await moveBands(tx, laters);
  await setEnds(tx, runs.map((run) => ({ id: run.first.id, endDate: run.later[run.later.length - 1]!.endDate })));
  await tx.masterLesson.deleteMany({ where: { id: { in: later } } });
  let result = [...current];
  for (const run of runs) result = afterJoin(result, run.first, run.later.map((half) => half.id), run.later[run.later.length - 1]!.endDate);
  return { current: result, joined: later.length, moves, reachedBy };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A lesson the year has whole and the version holds in halves (E6-2b, del 3)
// ---------------------------------------------------------------------------------------------------------------------------------

/*
 * DET OMVÄNDA. Ovanför slås halvor som året har ihop när versionen håller lektionen hel. Här är det tvärtom: versionen sparades EFTER en delning och håller halvorna (A och B, B delad från A, bandet
 * i versionen: VersionLesson.splitOfId), men året har lektionen hel (delningen har slagits ihop eller återställts bort sedan dess). Parningen hade givit hela lektionens rader till EN av halvorna, den
 * av dem som liknar den mest, och det är den som står först när de är lika i allt utom veckorna: antingen A (som kortas, och dess rader efter A:s nya slut tas, med vikarie och anteckning) eller B
 * (som är lektionen i årets tabell och kortas från början: raderna före B:s början tas). Den andra halvan görs ny och läggs ut på nytt. Det är dataförlust för varje rad med handarbete efter snittet.
 *
 * Så görs det i stället: lektionen delas FÖRE parningen, som en delning gör det. Den första halvan är lektionen (id:t står kvar och den kortas till halvans slut), varje senare halva är en kopia av den
 * med sina veckor och ett band till halvan den delades från, och i Direkt flyttas lektionens rader i halvans dagar till kopian med sina id:n (relink, som delningen gör: den sista halvan tar också allt
 * som ligger efter). Parningen som följer ser halvorna som lektioner som versionen har, lika i allt utom det som skiljer dem åt (en lärare, en sal, en dag) och som den skriver över på plats och flyttar
 * raderna för, som för vilken annan lektion som helst. I Utkast rörs ingen rad: den publicering som antar utkastet följer bandet och flyttar raderna (split-band.ts).
 *
 * Bara när året har EN lektion som är hela versionens (klass, ämne, deltagare, paritet och veckor från första halvans början till sista halvans slut) och ingen annan lektion av versionen är den lika.
 * En del av en kedja (A, B och C där året har A och B+C hela) delas på samma sätt. En version utan band (sparad före E6-2b, eller av ett läge där ingen lektion är delad) rörs inte.
 */

/** A lesson of the version as the cut reads it: its template, the id it had in the year the version was saved from, and the lesson it was cut from (VersionLesson.id, splitOfId). */
export type VersionTemplate = TemplateFields & { versionId?: string | null; splitOfVersionId?: string | null };

/** A lesson of the year and the halves the version holds it as: the first of them is the lesson itself. */
export interface CutRun {
  lesson: YearTemplate;
  halves: VersionTemplate[];
}

const byVersionId = (a: VersionTemplate, b: VersionTemplate): number => ((a.versionId ?? '') < (b.versionId ?? '') ? -1 : (a.versionId ?? '') > (b.versionId ?? '') ? 1 : 0);

/**
 * The chains of halves that a version carries by its band: from each lesson of the version that others were cut from (a root: it was cut from none that the version holds), the lessons cut from it
 * at any depth that are alike (the class, subject, audience and parity) and follow on from it day by day, the root first. A lesson that is parked is no half. A version without a band has none.
 */
function versionChains(restored: readonly VersionTemplate[]): VersionTemplate[][] {
  const known = new Map(restored.flatMap((template) => (template.versionId ? [[template.versionId, template] as const] : [])));
  const children = new Map<string, VersionTemplate[]>();
  for (const template of restored) {
    const original = template.splitOfVersionId;
    if (original && original !== template.versionId && known.has(original)) children.set(original, [...(children.get(original) ?? []), template]);
  }
  if (children.size === 0) return [];
  const chains: VersionTemplate[][] = [];
  const roots = restored.filter((template) => template.versionId && children.has(template.versionId) && !(template.splitOfVersionId && known.has(template.splitOfVersionId)) && !template.isParked).sort(byVersionId);
  for (const root of roots) {
    const family: VersionTemplate[] = [];
    const seen = new Set<string>([root.versionId!]);
    const queue = [root.versionId!];
    while (queue.length > 0) {
      for (const child of children.get(queue.shift()!) ?? []) {
        if (seen.has(child.versionId!)) continue;
        seen.add(child.versionId!);
        family.push(child);
        queue.push(child.versionId!);
      }
    }
    const alike = family.filter((half) => !half.isParked && lessonKey(half) === lessonKey(root) && half.recurrence === root.recurrence);
    const chain = [root];
    for (;;) {
      const end = chain[chain.length - 1]!.endDate;
      if (!end) break;
      const next = alike.find((half) => !chain.includes(half) && half.startDate === dayAfter(end));
      if (!next) break;
      chain.push(next);
    }
    chains.push(chain);
  }
  return chains;
}

/**
 * The lessons of the year that the version holds in halves, found by the band the version carries: in each part (segmentsOf) of a chain of the year that is matched with a chain of the version (pairChains) where the
 * year has ONE lesson and the version has more, the lesson is cut in the version's halves. A lesson that is parked, or has another class, subject, audience or parity than the first of a chain, is no half of it. Each
 * lesson of the year is cut for one run. The year's lesson is the one the first half is most like.
 */
export function cutRunsTheVersionHolds(current: readonly YearTemplate[], restored: readonly VersionTemplate[]): CutRun[] {
  return planOf(current, restored).cuts;
}

/** What a restore holds of a lesson besides its template (the lock, the owner, the förläggning, the exemptions), as a lesson that is cut hands it to its halves. */
export interface LessonOwnership {
  id: string;
  isLocked: boolean;
  isGenerated: boolean;
  fromPlacement: boolean;
  exemptFrom: string[];
}

/**
 * Cuts each lesson of the runs into the halves the version holds it as (see above): the lesson is shortened to the first half's end, each later half is made as a copy with its weeks and the band
 * to the half it was cut from (all in one statement, with the extra classes and the named pupils in one each), and, with `rows` (Direkt: the calendar is the published one), the lesson's rows
 * in each later half's days are given to it in one statement, held first in id order (moveRowsByDays). The caller holds the year's lessons (lockYearLessons). A later half is what the lesson is
 * but for its weeks: the place the version gives it is written by the pairing that follows. Returns the year's lessons as they stand after, and the lock, owner, förläggning and exemptions of the
 * halves made (they are the lesson's: the version's are written over them where they differ).
 */
export async function cutBandedHalves(
  tx: PrismaClient,
  current: readonly YearTemplate[],
  runs: readonly CutRun[],
  options: { rows: boolean; now: Date },
): Promise<{ current: YearTemplate[]; cut: number; made: LessonOwnership[] }> {
  if (runs.length === 0) return { current: [...current], cut: 0, made: [] };
  await keepExemptions(tx);
  const originals = await tx.masterLesson.findMany({
    where: { id: { in: runs.map((run) => run.lesson.id) } },
    select: {
      id: true,
      schoolId: true,
      academicYearId: true,
      subjectId: true,
      studentGroupId: true,
      teacherId: true,
      coTeacherId: true,
      roomId: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      isLocked: true,
      isParked: true,
      isGenerated: true,
      exemptFrom: true,
      recurrence: true,
      extraGroups: { select: { studentGroupId: true } },
      participants: { select: { studentId: true } },
    },
  });
  const rowOf = new Map(originals.map((row) => [row.id, row]));
  const shortened = new Map<string, string | null>();
  const halves: Array<{ id: string; of: string; band: string; weeks: VersionTemplate; row: (typeof originals)[number] }> = [];
  const moves: Array<{ donorId: string; takerId: string; from: string; to: string }> = [];
  for (const run of runs) {
    const row = rowOf.get(run.lesson.id);
    if (!row) throw new Error(`The lesson ${run.lesson.id} to cut is not in the year.`);
    shortened.set(run.lesson.id, run.halves[0]!.endDate);
    const yearIdOf = new Map<string, string>(run.halves[0]!.versionId ? [[run.halves[0]!.versionId, run.lesson.id]] : []);
    run.halves.slice(1).forEach((weeks, index, later) => {
      const id = randomUUID();
      if (weeks.versionId) yearIdOf.set(weeks.versionId, id);
      // The band the version saved, through what the lessons of the run are now; a half cut from a lesson the run does not hold is cut from the lesson itself.
      const band = (weeks.splitOfVersionId ? yearIdOf.get(weeks.splitOfVersionId) : undefined) ?? run.lesson.id;
      halves.push({ id, of: run.lesson.id, band, weeks, row });
      // The rows follow their own date; the last half also takes what lies after its last day, as the last part of a cut does (lesson-split.service.ts).
      moves.push({ donorId: run.lesson.id, takerId: id, from: weeks.startDate!, to: index === later.length - 1 ? '9999-12-31' : weeks.endDate! });
    });
  }
  // The lesson is shortened first and the halves are made after: no moment has two lessons of the class for the same weeks.
  const lessonIds = [...shortened.keys()];
  const written = await tx.$executeRaw(Prisma.sql`
    UPDATE "MasterLessons" m SET "endDate" = v."endDate", "updatedAt" = ${new Date().toISOString()}::timestamptz
      FROM unnest(${lessonIds}::uuid[], ${lessonIds.map((id) => shortened.get(id) ?? null)}::date[]) AS v("id", "endDate")
     WHERE m."id" = v."id"
  `);
  if (written !== lessonIds.length) throw new Error(`A restore cut ${written} of ${lessonIds.length} lessons.`);
  await tx.masterLesson.createMany({
    data: halves.map(({ id, band, weeks, row }) => ({
      id,
      schoolId: row.schoolId,
      academicYearId: row.academicYearId,
      subjectId: row.subjectId,
      studentGroupId: row.studentGroupId,
      teacherId: row.teacherId,
      coTeacherId: row.coTeacherId,
      roomId: row.roomId,
      dayOfWeek: row.dayOfWeek,
      startTime: row.startTime,
      endTime: row.endTime,
      isLocked: row.isLocked,
      isParked: row.isParked,
      isGenerated: row.isGenerated,
      // A lesson a förläggning wrote is written again by it; the half is a lesson of its own, as the copy of a cut is.
      fromPlacement: false,
      exemptFrom: row.exemptFrom,
      splitOfId: band,
      recurrence: row.recurrence,
      startDate: weeks.startDate ? new Date(`${weeks.startDate}T00:00:00.000Z`) : null,
      endDate: weeks.endDate ? new Date(`${weeks.endDate}T00:00:00.000Z`) : null,
    })),
  });
  const groups = halves.flatMap(({ id, row }) => row.extraGroups.map((entry) => ({ schoolId: row.schoolId, masterLessonId: id, studentGroupId: entry.studentGroupId })));
  if (groups.length > 0) await tx.masterLessonGroup.createMany({ data: groups });
  const pupils = halves.flatMap(({ id, row }) => row.participants.map((entry) => ({ schoolId: row.schoolId, masterLessonId: id, studentId: entry.studentId })));
  if (pupils.length > 0) await tx.masterLessonStudent.createMany({ data: pupils });
  if (options.rows) await moveRowsByDays(tx, moves, options.now);
  const result = current.map((lesson) => (shortened.has(lesson.id) ? { ...lesson, endDate: shortened.get(lesson.id) ?? null } : lesson));
  const lessonOf = new Map(current.map((lesson) => [lesson.id, lesson]));
  for (const { id, of, band, weeks } of halves) result.push({ ...lessonOf.get(of)!, id, splitOfId: band, startDate: weeks.startDate, endDate: weeks.endDate });
  return {
    current: result,
    cut: halves.length,
    made: halves.map(({ id, row }) => ({ id, isLocked: row.isLocked, isGenerated: row.isGenerated, fromPlacement: false, exemptFrom: row.exemptFrom })),
  };
}
