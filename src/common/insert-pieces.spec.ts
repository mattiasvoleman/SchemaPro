import { INSERT_PIECE_ROWS, insertInPieces, piecesOf } from './insert-pieces';

const rows = (count: number): number[] => Array.from({ length: count }, (_, n) => n);

describe('a bulk insert written in pieces', () => {
  it('is the one call it always was up to INSERT_PIECE_ROWS rows, and one more for each further piece', () => {
    expect(piecesOf(rows(1)).map((piece) => piece.length)).toEqual([1]);
    expect(piecesOf(rows(INSERT_PIECE_ROWS)).map((piece) => piece.length)).toEqual([INSERT_PIECE_ROWS]);
    expect(piecesOf(rows(INSERT_PIECE_ROWS + 1)).map((piece) => piece.length)).toEqual([INSERT_PIECE_ROWS, 1]);
    expect(piecesOf(rows(7 * INSERT_PIECE_ROWS + 26)).map((piece) => piece.length)).toEqual([...Array<number>(7).fill(INSERT_PIECE_ROWS), 26]);
  });

  it('keeps every row once and in order', () => {
    expect(piecesOf(rows(1776)).flat()).toEqual(rows(1776));
  });

  it('writes nothing for no rows', async () => {
    const write = jest.fn(async () => 0);
    expect(piecesOf([])).toEqual([]);
    await expect(insertInPieces([], write)).resolves.toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });

  it('writes one piece at a time, each after the one before has answered, and returns what each answered', async () => {
    const events: string[] = [];
    const answers = await insertInPieces(rows(2 * INSERT_PIECE_ROWS + 3), async (piece) => {
      events.push(`sent ${piece[0]}`);
      await new Promise((resolve) => setImmediate(resolve));
      events.push(`answered ${piece[0]}`);
      return piece.length;
    });
    expect(answers).toEqual([INSERT_PIECE_ROWS, INSERT_PIECE_ROWS, 3]);
    const firsts = [0, INSERT_PIECE_ROWS, 2 * INSERT_PIECE_ROWS];
    expect(events).toEqual(firsts.flatMap((first) => [`sent ${first}`, `answered ${first}`]));
  });

  it('stops at the piece the database refuses', async () => {
    const write = jest.fn(async (piece: number[]) => {
      if (piece[0] === INSERT_PIECE_ROWS) throw new Error('refused');
      return piece.length;
    });
    await expect(insertInPieces(rows(3 * INSERT_PIECE_ROWS), write)).rejects.toThrow('refused');
    expect(write).toHaveBeenCalledTimes(2);
  });

  describe('rows a trigger judges together', () => {
    interface Post {
      n: number;
      block?: string;
    }
    const post = (n: number, block?: string): Post => ({ n, ...(block ? { block } : {}) });
    const blockOf = (row: Post): string | undefined => row.block;
    const shape = (pieces: Post[][]): number[][] => pieces.map((piece) => piece.map((row) => row.n));

    it('stay in one piece, where the first of them stands, however far apart they come', () => {
      const given = [post(0), post(1, 'a'), post(2), post(3), post(4, 'a'), post(5)];
      expect(shape(piecesOf(given, blockOf, 3))).toEqual([[0, 1, 4], [2, 3, 5]]);
    });

    it('move to the next piece together when the one at hand has no room for them all', () => {
      const given = [post(0), post(1), post(2, 'a'), post(3, 'a'), post(4)];
      expect(shape(piecesOf(given, blockOf, 3))).toEqual([[0, 1], [2, 3, 4]]);
    });

    it('are a piece of their own when they are more than a piece holds', () => {
      const given = [post(0), ...[1, 2, 3, 4, 5].map((n) => post(n, 'a')), post(6)];
      expect(shape(piecesOf(given, blockOf, 3))).toEqual([[0], [1, 2, 3, 4, 5], [6]]);
      // First among the rows, they are still the first piece, with no empty one before it.
      expect(shape(piecesOf(given.slice(1), blockOf, 3))).toEqual([[1, 2, 3, 4, 5], [6]]);
    });

    it('of two names are two groups, and a row with none is bound to nothing', () => {
      const given = [post(0, 'a'), post(1, 'b'), post(2), post(3, 'a'), post(4, 'b')];
      expect(shape(piecesOf(given, blockOf, 2))).toEqual([[0, 3], [1, 4], [2]]);
    });
  });
});
