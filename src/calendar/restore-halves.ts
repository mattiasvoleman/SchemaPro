import { Prisma, type PrismaClient } from '@prisma/client';
import { keepExemptions } from './lesson-exemption';
import { templateKey, type TemplateFields } from './restore-calendar';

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

export type YearTemplate = TemplateFields & { id: string };

const DAY = 86_400_000;
const dayAfter = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + DAY).toISOString().slice(0, 10);
/** The lesson without its weeks: what two halves have in common. */
const sameLesson = (template: TemplateFields): string => templateKey({ ...template, startDate: null, endDate: null });

/** Chains of lessons that are halves of one: equal in everything but the weeks, each beginning the day after the one before it ends. Longest-first by start, each chain from its first half. */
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
