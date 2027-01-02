import { hasNewRoom, roomChangedAfter } from './room-change';

describe('roomChangedAfter: the room a lesson remembers once it is given another for its day', () => {
  const R1 = 'a0000000-0000-4000-8000-000000000001';
  const R2 = 'a0000000-0000-4000-8000-000000000002';
  const R3 = 'a0000000-0000-4000-8000-000000000003';

  it.each<[string, string | null, string | null, string | null, string | null]>([
    // what, held now, changed from, given, remembered
    ['a first change remembers the room it stood in', R1, null, R2, R1],
    ['a further change keeps the first', R2, R1, R3, R1],
    ['a change back to the first empties it', R3, R1, R1, null],
    ['a change to the room it stands in marks nothing', R1, null, R1, null],
    ['taking the room away remembers it', R1, null, null, R1],
    ['a first room, where it had none, is no change', null, null, R2, null],
    ['a room given again after it was taken away, back to the first', null, R1, R1, null],
    ['a room given after it was taken away keeps the first', null, R1, R2, R1],
  ])('%s', (_what, roomId, roomChangedFromId, to, remembered) => {
    expect(roomChangedAfter({ roomId, roomChangedFromId }, to)).toBe(remembered);
  });

  it('reads the room it is given in any case: an id typed in capitals is the same room', () => {
    expect(roomChangedAfter({ roomId: R3, roomChangedFromId: R1 }, R1.toUpperCase())).toBeNull();
  });
});

describe('hasNewRoom: what the week says', () => {
  it.each<[string, string, string | null, string | null | undefined, boolean]>([
    ['a room changed for the day', 'SCHEDULED', 'r2', 'r1', true],
    ['a held lesson in the changed room', 'COMPLETED', 'r2', 'r1', true],
    ['a cancelled one', 'CANCELLED', 'r2', 'r1', false],
    ['a room taken away', 'SCHEDULED', null, 'r1', false],
    ['nothing changed', 'SCHEDULED', 'r2', null, false],
    ['a row read without the column', 'SCHEDULED', 'r2', undefined, false],
    ['the same room', 'SCHEDULED', 'r1', 'r1', false],
  ])('%s', (_what, status, roomId, roomChangedFromId, said) => {
    expect(hasNewRoom({ status, roomId, roomChangedFromId })).toBe(said);
  });
});
