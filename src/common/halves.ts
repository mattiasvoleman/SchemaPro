/*
 * HALVOR AV EN LEKTION. A lesson cut at a week (from a date by hand, or by a handover) is rows in the table that are one lesson on the board: equal in everything the
 * reader tells lessons apart by, each beginning the day after the one before it ends. (restore-halves.ts reads the same rule over a saved version's rows.)
 */

const DAY = 86_400_000;

interface DatedRow {
  id: string;
  startDate?: Date | null;
  endDate?: Date | null;
}

/** The rows gathered into the lessons they are, each from its first half. `sameAs` says what two halves of one lesson have in common; a row that is nobody's half is alone. */
export function lessonsOfHalves<T extends DatedRow>(rows: readonly T[], sameAs: (row: T) => string): T[][] {
  const byKind = new Map<string, T[]>();
  for (const row of rows) byKind.set(sameAs(row), [...(byKind.get(sameAs(row)) ?? []), row]);
  const lessons: T[][] = [];
  for (const kind of byKind.values()) {
    const left = [...kind].sort((a, b) => (a.startDate?.getTime() ?? -Infinity) - (b.startDate?.getTime() ?? -Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    while (left.length > 0) {
      const chain = [left.shift()!];
      for (;;) {
        const end = chain[chain.length - 1]!.endDate;
        const next = end ? left.findIndex((other) => other.startDate?.getTime() === end.getTime() + DAY) : -1;
        if (next < 0) break;
        chain.push(left.splice(next, 1)[0]!);
      }
      lessons.push(chain);
    }
  }
  return lessons;
}
