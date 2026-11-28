/**
 * The school's RoomPreference rows of kind LOCK as the gateway reads them (src/calendar/room-locks.ts roomLockRulesOf): the rules first and their rooms in a
 * read of their own, which a specs's transaction stand-in answers from the same rows.
 */
export interface LockRow {
  subjectId: string;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  roomTypeId: string | null;
  rooms: Array<{ roomId: string }>;
}

/** The two answers (the rules, then the rooms they name) for `rows`, to be given to `findMany` of `roomPreference` and of `roomPreferenceRoom`. */
export function lockAnswers(rows: readonly LockRow[]): { rules: Array<Record<string, unknown>>; named: Array<{ preferenceId: string; roomId: string }> } {
  return {
    rules: rows.map(({ rooms: _rooms, ...rule }, index) => ({ id: `lock-${index}`, ...rule })),
    named: rows.flatMap((row, index) => row.rooms.map(({ roomId }) => ({ preferenceId: `lock-${index}`, roomId }))),
  };
}

/** The two tables as a transaction stand-in has them: `{ roomPreference: { findMany }, roomPreferenceRoom: { findMany } }`. */
export function lockTables(rows: readonly LockRow[]) {
  const { rules, named } = lockAnswers(rows);
  return { roomPreference: { findMany: jest.fn(async () => rules) }, roomPreferenceRoom: { findMany: jest.fn(async () => named) } };
}
