import 'reflect-metadata';
import type { TrayBrick } from '../board-tray/board-tray.service';
import type { LaidLesson } from '../optimization/lay-what-fits';
import { chunksOf, ENGINE_CHUNK, halvesOf, piecesOf, type EnginePiece } from './first-schedule.engine';

const brick = (over: Partial<TrayBrick> = {}): TrayBrick => ({
  postId: 'p1',
  nth: 1,
  partKey: 'k',
  lessonId: null,
  studentGroupId: 'g7',
  subjectId: 's',
  teacherId: 't',
  coTeacherId: null,
  minutes: 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
  ...over,
});

const lesson = (over: Partial<LaidLesson> = {}): LaidLesson => ({ requirementId: 'p1', roomId: 'r1', dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00', ...over });

describe('piecesOf', () => {
  it('gives a lesson the post’s brick of its length, by the lowest number, and each brick once', () => {
    const bricks = [brick({ nth: 2 }), brick(), brick({ nth: 3, minutes: 40 })];
    const pieces = piecesOf([lesson({ startTime: '09:05:00', endTime: '10:05:00', dayOfWeek: 2, roomId: 'r9' }), lesson()], bricks);
    expect(pieces.map((piece) => [piece.key, piece.dayOfWeek, piece.startMinutes, piece.roomId])).toEqual([
      ['p1|t|60|1', 2, 545, 'r9'],
      ['p1|t|60|2', 1, 480, 'r1'],
    ]);
    expect(pieces[0]).toMatchObject({ postId: 'p1', studentGroupId: 'g7', blockId: null });
  });

  it('leaves out a lesson no brick is for: another post, another length, more lessons than bricks', () => {
    expect(piecesOf([lesson({ requirementId: 'p2' })], [brick()])).toEqual([]);
    expect(piecesOf([lesson({ endTime: '08:40:00' })], [brick()])).toEqual([]);
    expect(piecesOf([lesson(), lesson({ dayOfWeek: 2 })], [brick()])).toHaveLength(1);
  });

  it('gives a lesson that names its teacher that teacher’s brick alone, and one that names none any teacher’s', () => {
    const bricks = [brick({ teacherId: 'a' }), brick({ nth: 2, teacherId: 'b' })];
    expect(piecesOf([lesson({ teacherId: 'b' })], bricks).map((piece) => piece.key)).toEqual(['p1|b|60|2']);
    expect(piecesOf([lesson({ teacherId: 'c' })], bricks)).toEqual([]);
    expect(piecesOf([lesson({ teacherId: null })], bricks)).toEqual([]);
    expect(piecesOf([lesson()], bricks).map((piece) => piece.key)).toEqual(['p1|a|60|1']);
  });
});

/** Pieces of `count` lessons of a class, those of a block at one time when `blockId` is given. */
const pieces = (count: number, group: string, over: Partial<EnginePiece> = {}): EnginePiece[] =>
  Array.from({ length: count }, (_, at) => ({
    key: `${group}|${at}`,
    dayOfWeek: 1,
    startMinutes: 480 + at,
    roomId: 'r',
    studentGroupId: group,
    postId: `p-${group}`,
    blockId: null,
    lesson: lesson(),
    ...over,
  }));

const keys = (part: readonly EnginePiece[]) => part.map((piece) => piece.key);
/** A parallel block of two classes at one time: one card. */
const card = (startMinutes: number) => [...pieces(1, 'x', { blockId: 'B', startMinutes }), ...pieces(1, 'y', { blockId: 'B', startMinutes })];

describe('chunksOf', () => {
  it('lays whole classes, in parts of at most what one Ta in lays', () => {
    expect(chunksOf([...pieces(3, 'b'), ...pieces(3, 'a')], 4).map(keys)).toEqual([['a|0', 'a|1', 'a|2'], ['b|0', 'b|1', 'b|2']]);
    expect(chunksOf([...pieces(2, 'c'), ...pieces(2, 'b'), ...pieces(2, 'a')], 4).map(keys)).toEqual([['a|0', 'a|1', 'b|0', 'b|1'], ['c|0', 'c|1']]);
  });

  it('splits only a class of more than a part holds, and puts what follows it where there is room', () => {
    expect(chunksOf([...pieces(5, 'a'), ...pieces(1, 'b')], 2).map(keys)).toEqual([['a|0', 'a|1'], ['a|2', 'a|3'], ['a|4', 'b|0']]);
    expect(chunksOf(pieces(ENGINE_CHUNK + 1, 'a')).map((chunk) => chunk.length)).toEqual([ENGINE_CHUNK, 1]);
    expect(chunksOf([])).toEqual([]);
  });

  it('never splits a block’s card, though its lessons are of two classes', () => {
    const chunks = chunksOf([...pieces(2, 'a'), ...card(600), ...pieces(2, 'z')], 3);
    for (const chunk of chunks) expect([0, 2]).toContain(chunk.filter((piece) => piece.blockId === 'B').length);
    expect(chunks.flat()).toHaveLength(6);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(3);
  });

  it('keeps two times of one block apart', () => {
    expect(chunksOf([...card(600), ...card(700)], 2).map((chunk) => chunk.map((piece) => piece.startMinutes))).toEqual([
      [600, 600],
      [700, 700],
    ]);
  });
});

describe('halvesOf', () => {
  it('halves what was refused, the first half the larger', () => {
    const [first, second] = halvesOf(pieces(3, 'a'))!;
    expect([keys(first), keys(second)]).toEqual([['a|0', 'a|1'], ['a|2']]);
  });

  it('says there is nothing to halve of one lesson or one card', () => {
    expect(halvesOf(pieces(1, 'a'))).toBeNull();
    expect(halvesOf(card(600))).toBeNull();
    expect(halvesOf([...card(600), ...pieces(1, 'a')])!.map(keys)).toEqual([['x|0', 'y|0'], ['a|0']]);
  });
});
