import { ROOM_KIND_MISMATCH, ROOM_LOCKED_BY_RULE, ROOM_TOO_SMALL, ROOM_WARNING_CODE, ROOM_YEARS_NOT_ALLOWED, roomWarning } from './room-warning';
import type { RoomRefusal } from '../board-tray/lay-room';

const refusal = (reason: RoomRefusal['reason'], over: Partial<RoomRefusal> = {}): RoomRefusal => ({
  reason,
  room: { id: 'r1', name: 'Sal 12', capacity: 24, roomTypeId: 'klass', minGradeLevel: null, maxGradeLevel: null },
  subjectName: 'Idrott',
  groupName: '7A',
  requiredRoomTypeId: 'gym',
  size: 30,
  minGradeLevel: 7,
  maxGradeLevel: 7,
  ...over,
});

describe('a hand edit that gives a lesson a room the generator would not use is told, by the reason (E18c, g771 M1)', () => {
  it('TYPE: names the post, the room and the kind the subject demands, and no person', () => {
    expect(roomWarning(refusal('TYPE'), 'Gymnastiksal')).toEqual({ code: ROOM_KIND_MISMATCH, params: { requirement: 'Idrott för 7A', room: 'Sal 12', kind: 'Gymnastiksal' } });
  });

  it('SEATS: names the seats of the room and the headcount of the class', () => {
    expect(roomWarning(refusal('SEATS'), null)).toEqual({ code: ROOM_TOO_SMALL, params: { requirement: 'Idrott för 7A', room: 'Sal 12', seats: 24, size: 30 } });
  });

  it('YEARS: names the years the room is for and the years the lesson is for', () => {
    const warning = roomWarning(refusal('YEARS', { room: { id: 'r1', name: 'Sal 12', capacity: null, roomTypeId: null, minGradeLevel: 7, maxGradeLevel: 9 }, minGradeLevel: 4, maxGradeLevel: 6 }), null);
    expect(warning).toEqual({ code: ROOM_YEARS_NOT_ALLOWED, params: { requirement: 'Idrott för 7A', room: 'Sal 12', roomYears: '7–9', lessonYears: '4–6' } });
  });

  it('YEARS: a room that leaves one end open runs to the end of the scale, and one year is said as one', () => {
    const open = roomWarning(refusal('YEARS', { room: { id: 'r1', name: 'Sal 12', capacity: null, roomTypeId: null, minGradeLevel: null, maxGradeLevel: 6 }, minGradeLevel: 8, maxGradeLevel: 8 }), null);
    expect((open.params as { roomYears: string; lessonYears: string }).roomYears).toBe('0–6');
    expect((open.params as { roomYears: string; lessonYears: string }).lessonYears).toBe('8');
    const openAbove = roomWarning(refusal('YEARS', { room: { id: 'r1', name: 'Sal 12', capacity: null, roomTypeId: null, minGradeLevel: 8, maxGradeLevel: null }, minGradeLevel: 4, maxGradeLevel: 6 }), null);
    expect((openAbove.params as { roomYears: string }).roomYears).toBe('8–9');
  });

  it('LOCK: names the post and the room only', () => {
    expect(roomWarning(refusal('LOCK'), null)).toEqual({ code: ROOM_LOCKED_BY_RULE, params: { requirement: 'Idrott för 7A', room: 'Sal 12' } });
  });

  it('names the subject alone for a group with no name, and a room of no kind or a kind with no name still says the sentence', () => {
    expect(roomWarning(refusal('LOCK', { groupName: null }), null).params.requirement).toBe('Idrott');
    expect((roomWarning(refusal('TYPE'), null).params as { kind: string }).kind).toBe('');
    expect(roomWarning(refusal('TYPE', { room: { id: 'r1', name: 'Sal 12', capacity: null, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null } }), null).code).toBe(ROOM_KIND_MISMATCH);
    expect(roomWarning(refusal('SEATS', { room: { id: 'r1', name: 'Sal 12', capacity: null, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null } }), null).code).toBe(ROOM_TOO_SMALL);
  });

  it('has a code for every reason a refusal has', () => {
    expect(ROOM_WARNING_CODE).toEqual({ TYPE: ROOM_KIND_MISMATCH, SEATS: ROOM_TOO_SMALL, YEARS: ROOM_YEARS_NOT_ALLOWED, LOCK: ROOM_LOCKED_BY_RULE });
  });
});
