/**
 * The rule that a teacher, a room and a class are held once at a time (the triggers of 20270328090000, D1), turned off for a probe whose worlds are random states of the
 * school's tables and not timetables: a lesson parked and put back, a day changed by one, a teacher drawn twice at one hour. Such a probe compares what a reader answers on the
 * same rows before and after a change, and the rows are what they are; it is not about the rule, and the rule has its own probe (probe-dubbelbokning.ts).
 *
 * The triggers are turned off with ALTER TABLE ... DISABLE TRIGGER and on again in a `finally`, so a failing probe leaves them on. It must be run by a connection that owns the
 * tables, and not while another probe runs against the same database (the Database jobs run their probes one at a time).
 */
const TRIGGERS: ReadonlyArray<readonly [table: string, trigger: string]> = [
  ['MasterLessons', 'MasterLessons_a_lesson_is_booked_once'],
  ['MasterLessons', 'MasterLessons_a_lesson_is_booked_once_on_update'],
  ['MasterLessonGroups', 'MasterLessonGroups_a_lesson_is_booked_once'],
];

export async function withoutTheBookingRule<T>(sql: (statement: string) => Promise<unknown>, body: () => Promise<T>): Promise<T> {
  for (const [table, trigger] of TRIGGERS) await sql(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
  try {
    return await body();
  } finally {
    for (const [table, trigger] of TRIGGERS) await sql(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`).catch((error: unknown) => console.error(`could not turn the booking rule on again: ${String(error)}`));
  }
}
