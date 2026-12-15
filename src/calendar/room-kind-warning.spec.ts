import { ROOM_KIND_MISMATCH, roomKindWarning, type RoomKindFacts } from './room-kind-warning';

const facts = (over: Partial<RoomKindFacts> = {}): RoomKindFacts => ({
  subjectName: 'Idrott',
  groupName: '7A',
  requiredRoomTypeId: 'gym',
  requiredKindName: 'Gymnastiksal',
  roomName: 'Sal 12',
  roomTypeId: 'klass',
  ...over,
});

describe('ROOM_KIND_MISMATCH: a hand edit that gives a lesson a room of another kind than its subject demands (E18c)', () => {
  it('warns, naming the post, the room and the kind, and no person', () => {
    expect(roomKindWarning(facts())).toEqual({ code: ROOM_KIND_MISMATCH, params: { requirement: 'Idrott för 7A', room: 'Sal 12', kind: 'Gymnastiksal' } });
  });

  it('says nothing when the room is of the kind', () => {
    expect(roomKindWarning(facts({ roomTypeId: 'gym', roomName: 'Hallen' }))).toBeNull();
  });

  it('says nothing of a subject that demands no kind, whatever the room is', () => {
    expect(roomKindWarning(facts({ requiredRoomTypeId: null, requiredKindName: null }))).toBeNull();
    expect(roomKindWarning(facts({ requiredRoomTypeId: null, requiredKindName: null, roomTypeId: null }))).toBeNull();
  });

  it('warns of a room that has no kind at all when the subject demands one', () => {
    expect(roomKindWarning(facts({ roomTypeId: null }))?.code).toBe(ROOM_KIND_MISMATCH);
  });

  it('names the subject alone for a group with no name', () => {
    expect(roomKindWarning(facts({ groupName: null }))?.params.requirement).toBe('Idrott');
  });
});
