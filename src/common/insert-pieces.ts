/**
 * A BULK INSERT WRITTEN IN PIECES (docs/DEPLOYMENT.md §5.5). Prisma builds and encodes a createMany in one synchronous stretch before it sends it, about 0.17 ms a row of a lesson or of a
 * timplanspost, and nothing else of the API is answered meanwhile: the 1 776 lessons of a school of 2 000 pupils held the loop 0.3 s. A breather cannot pause inside one statement. A piece is
 * its own INSERT in the same transaction, and the database's answer to it lets what waits in.
 *
 * The rows are what they were, and up to INSERT_PIECE_ROWS rows it is the one call it always was. Above that there is one statement more for each further piece: a trigger FOR EACH STATEMENT runs
 * once a piece, and the pieces' `@default(now())` stamps, which Prisma writes itself, differ by the milliseconds between them.
 */
export const INSERT_PIECE_ROWS = 250;

/**
 * The rows cut into pieces of at most `size`, in their order.
 *
 * `together` names what a row belongs to, for a trigger that judges those rows as a whole (a block's posts, teaching_block_members_agree): rows of one name stay in one piece, where the first
 * of them stands, and a name with more rows than a piece holds is a piece of its own.
 */
export function piecesOf<Row>(rows: readonly Row[], together?: (row: Row) => string | null | undefined, size: number = INSERT_PIECE_ROWS): Row[][] {
  const units: Row[][] = [];
  const named = new Map<string, Row[]>();
  for (const row of rows) {
    const name = together?.(row);
    const unit = name == null ? undefined : named.get(name);
    if (unit) {
      unit.push(row);
      continue;
    }
    const made = [row];
    units.push(made);
    if (name != null) named.set(name, made);
  }
  const pieces: Row[][] = [];
  let piece: Row[] = [];
  for (const unit of units) {
    if (piece.length > 0 && piece.length + unit.length > size) {
      pieces.push(piece);
      piece = [];
    }
    piece.push(...unit);
  }
  if (piece.length > 0) pieces.push(piece);
  return pieces;
}

/** Writes each piece with `write`, one at a time, and returns what each answered. No rows, no call. */
export async function insertInPieces<Row, Answer>(rows: readonly Row[], write: (piece: Row[]) => Promise<Answer>, together?: (row: Row) => string | null | undefined): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (const piece of piecesOf(rows, together)) answers.push(await write(piece));
  return answers;
}
