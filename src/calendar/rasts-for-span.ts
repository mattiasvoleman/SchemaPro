/**
 * Which rasts bind one year on one weekday.
 *
 * The THIRD implementation of this rule, after web/lib/rasts.ts and
 * optimization-engine/app/solver/rasts.py, and each of the three exists for a
 * reason the others cannot serve: the engine subtracts slots, the web page
 * previews a week before anything is generated, and publish dates rows for a
 * pupil to read. What must never differ is the answer, so all three carry the
 * same two rules and the same wording for them.
 *
 *   MATCHING IS OVERLAP. A class is in one year, which is the same test with
 *   min === max; a teaching group's years are a span (board-rasts.ts), and it is
 *   matched whole, as the engine matches a requirement, so that a row of one year
 *   can shadow an every-day row of another inside the span.
 *
 *   A DAY-SPECIFIC ROW SHADOWS ONLY THE EVERY-DAY ROWS IT OVERLAPS. Not all of
 *   them, which is what the lunch servings do — several rasts a day is the
 *   ordinary Swedish week, and replacing all of them would publish a Friday
 *   missing a stage's midday and afternoon breaks.
 */
export interface RastRow {
  name: string;
  minGradeLevel: number;
  maxGradeLevel: number;
  dayOfWeek: number | null;
  startTime: Date;
  endTime: Date;
}

/** Minutes since midnight from a `@db.Time` value Prisma hands back. */
function minutesOf(time: Date): number {
  return time.getUTCHours() * 60 + time.getUTCMinutes();
}

function overlaps(a: RastRow, b: RastRow): boolean {
  return (
    minutesOf(a.startTime) < minutesOf(b.endTime) &&
    minutesOf(b.startTime) < minutesOf(a.endTime)
  );
}

export function rastsForSpan(
  rasts: RastRow[],
  years: number | { min: number; max: number },
  dayOfWeek: number,
): RastRow[] {
  const { min, max } = typeof years === 'number' ? { min: years, max: years } : years;
  const matching = rasts.filter(
    (rast) => max >= rast.minGradeLevel && min <= rast.maxGradeLevel,
  );
  const today = matching.filter((rast) => rast.dayOfWeek === dayOfWeek);
  const everyDay = matching.filter(
    (rast) =>
      rast.dayOfWeek === null &&
      !today.some((specific) => overlaps(rast, specific)),
  );
  return [...today, ...everyDay].sort(
    (a, b) => minutesOf(a.startTime) - minutesOf(b.startTime),
  );
}

/**
 * The rasts a class's day is published with: rastsForSpan, and of several that
 * begin at the same minute the longest. Two stages that overlap (1-3 and 3-6)
 * may each have the 09:30 rast, and the pupil reads one band; the engine keeps
 * both windows free already. CalendarRasts holds one row per class, day and start.
 */
export function publishedRastsFor(rasts: RastRow[], grade: number, dayOfWeek: number): RastRow[] {
  const byStart = new Map<number, RastRow>();
  for (const rast of rastsForSpan(rasts, grade, dayOfWeek)) {
    const start = minutesOf(rast.startTime);
    const held = byStart.get(start);
    if (!held || minutesOf(rast.endTime) > minutesOf(held.endTime)) byStart.set(start, rast);
  }
  return [...byStart.values()];
}
