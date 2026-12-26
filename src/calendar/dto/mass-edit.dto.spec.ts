import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { capKindOf, capOfKind, isLockOnly, MASS_EDIT_CAPS, MASS_EDIT_MIXED_CAP, MASS_EDIT_MIXED_CO_CAP, MASS_EDIT_MAX_LOCK_ITEMS, MASS_EDIT_MAX_LOCK_UNITS, MASS_EDIT_REQUEST_GUARD, MASS_EDIT_STATEMENT_BUDGET, MASS_DELETE_CAP, MassDeleteDto, MassEditDto, MassRestoreDto, tooManyLessonsSentence } from './mass-edit.dto';

const A = '55555555-5555-4555-8555-555555555555';
const B = '66666666-6666-4666-8666-666666666666';

/** The dotted path of every constraint that failed, however deeply it is nested. */
function paths(errors: ValidationError[], parent = ''): string[] {
  return errors.flatMap((error) => {
    const path = parent ? `${parent}.${error.property}` : error.property;
    return [...(error.constraints ? [path] : []), ...paths(error.children ?? [], path)];
  });
}
const failing = async (value: object) => paths(await validate(plainToInstance(MassEditDto, value)));
const item = (lessonId: string, patch: object = { isLocked: true }) => ({ lessonId, patch });

describe('MassEditDto (E5b)', () => {
  it('takes lessons with what each is changed to, what to do with those that clash, and a question', async () => {
    await expect(failing({ items: [item(A, { dayOfWeek: 3, startTime: '09:00', endTime: '10:00', roomId: B, teacherId: null, isLocked: true, propagate: false, expected: { dayOfWeek: 2 } })], onClash: 'PARK', dryRun: true, versionName: 'Före' })).resolves.toEqual([]);
    await expect(failing({ items: [item(A), item(B)] })).resolves.toEqual([]);
  });

  it('takes one to a hundred lessons, and refuses none and a hundred and one: the validator holds the size of what it looks at, and what a request may hold depends on what it changes, which the service says (the cap of its kind, or 22 units when only the lock is changed)', async () => {
    // The caps are numbers the page holds too and are not read from the constants they test: the measure is in mass-edit.dto.ts, and the web's contract test reads the file.
    expect(MASS_EDIT_CAPS).toEqual({ shift: 12, room: 15, teacher: 14, park: 14 });
    // 13.5 s of the 15 the request may hold the year, less 1.8 s of computing, at 20 ms a statement (17.2 measured).
    expect(MASS_EDIT_STATEMENT_BUDGET).toBe(585);
    expect(MASS_EDIT_MAX_LOCK_UNITS).toBe(22);
    expect(MASS_EDIT_MAX_LOCK_ITEMS).toBe(22);
    await expect(failing({ items: [] })).resolves.toEqual(['items']);
    const many = (count: number) => Array.from({ length: count }, (_, index) => item(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`));
    await expect(failing({ items: many(1) })).resolves.toEqual([]);
    await expect(failing({ items: many(20) })).resolves.toEqual([]);
    await expect(failing({ items: many(22) })).resolves.toEqual([]);
    expect(MASS_EDIT_REQUEST_GUARD).toBe(100);
    await expect(failing({ items: many(23) })).resolves.toEqual([]);
    await expect(failing({ items: many(100) })).resolves.toEqual([]);
    await expect(failing({ items: many(101) })).resolves.toEqual(['items']);
  });

  it('says it in Swedish, with every number, when there are too many lessons: the validator\'s own sentence is English and names no cap, and the filter puts every validation error under one English detail, so the service says it (g553, g563 L-3)', () => {
    expect(tooManyLessonsSentence(26)).toBe('items: högst 15 lektioner åt gången (12 för en flytt, 15 för ett byte av sal, 14 för ett byte av lärare, 14 för en parkering), och högst 22 när bara låset ändras (26 är för många).');
  });

  it('says what a patch costs as: a teacher first, then a lesson set aside or put back, then a day or a clock, then a room, and the lock alone by its own units', () => {
    expect(capKindOf({ teacherId: A })).toBe('teacher');
    expect(capKindOf({ coTeacherId: null })).toBe('teacher');
    expect(capKindOf({ dayOfWeek: 2 })).toBe('shift');
    expect(capKindOf({ startTime: '09:00', endTime: '10:00', isLocked: true, expected: { dayOfWeek: 2 } })).toBe('shift');
    expect(capKindOf({ roomId: B })).toBe('room');
    expect(capKindOf({ roomId: null })).toBe('room');
    expect(capKindOf({ isParked: true })).toBe('park');
    // The undo of a parking says where the lesson stood, and costs as the putting back it is and not as a shift.
    expect(capKindOf({ isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: B, isLocked: false, expected: { isParked: true, isLocked: false } })).toBe('park');
    expect(capKindOf({ isLocked: true, propagate: false })).toBe('lock');
    expect(capKindOf({ isLocked: true, exempt: ['FRAME'], expected: { isLocked: false } })).toBe('lock');
    expect(capKindOf({ propagate: false })).toBe('park');
  });

  it('says a patch that changes more than one thing of a lesson is mixed, and costs more than any of them (g771b F6): a teacher with a room, a move with a room, a parking with a place', () => {
    expect(capKindOf({ teacherId: A, roomId: B })).toBe('mixed');
    expect(capKindOf({ teacherId: A, dayOfWeek: 2, startTime: '09:00', endTime: '10:00' })).toBe('mixed');
    expect(capKindOf({ teacherId: A, roomId: B, dayOfWeek: 2 })).toBe('mixed');
    expect(capKindOf({ dayOfWeek: 2, roomId: B })).toBe('mixed');
    expect(capKindOf({ isParked: true, roomId: B })).toBe('mixed');
    expect(capKindOf({ isParked: true, startTime: '09:00' })).toBe('mixed');
    expect(capKindOf({ teacherId: A, coTeacherId: null })).toBe('teacher');
    expect(capKindOf({ startTime: '09:00', endTime: '10:00', dayOfWeek: 2 })).toBe('shift');
    // The lock is written with the rest and is no part of it, and a lesson put back is no parking: what the undo of one says is measured as the park row is.
    expect(capKindOf({ roomId: B, isLocked: true })).toBe('room');
    expect(capKindOf({ isParked: false, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', roomId: B, isLocked: true })).toBe('park');
    expect(capOfKind('mixed')).toBe(MASS_EDIT_MIXED_CAP);
    expect(capOfKind('room')).toBe(MASS_EDIT_CAPS.room);
    // It is held lower than every kind it is made of, since it costs what both do.
    expect(MASS_EDIT_MIXED_CAP).toBeLessThan(Math.min(...Object.values(MASS_EDIT_CAPS)));
  });

  it('holds a co-teacher changed with a time, a room or a parking to a lower cap still, and a lead and a co-teacher alone to a teacher\'s', () => {
    expect(capKindOf({ teacherId: A, coTeacherId: B })).toBe('teacher');
    expect(capKindOf({ coTeacherId: B, roomId: B })).toBe('mixedCo');
    expect(capKindOf({ teacherId: A, coTeacherId: B, dayOfWeek: 2, roomId: B })).toBe('mixedCo');
    expect(capKindOf({ coTeacherId: null, isParked: true })).toBe('mixedCo');
    expect(capOfKind('mixedCo')).toBe(MASS_EDIT_MIXED_CO_CAP);
    expect(MASS_EDIT_MIXED_CO_CAP).toBeLessThan(MASS_EDIT_MIXED_CAP);
  });

  it('knows a patch that changes the lock and nothing else: the lock, and how and what the page saw (propagate, expected) and the exemption the undo says again', () => {
    expect(isLockOnly({ isLocked: true })).toBe(true);
    expect(isLockOnly({ isLocked: false, propagate: false, expected: { isLocked: true }, exempt: ['FRAME'] })).toBe(true);
    expect(isLockOnly({ isLocked: true, roomId: null })).toBe(false);
    expect(isLockOnly({ isLocked: true, dayOfWeek: 2 })).toBe(false);
    expect(isLockOnly({ isLocked: true, isParked: true })).toBe(false);
    expect(isLockOnly({ propagate: false, expected: { isLocked: true } })).toBe(false);
    // A field the request leaves out (undefined) is no field.
    expect(isLockOnly({ isLocked: true, roomId: undefined })).toBe(true);
  });

  it('takes the three choices for what clashes, and the lessons the question said clash (in capitals too, as lesson ids are)', async () => {
    for (const onClash of ['CANCEL', 'PARK', 'KEEP']) await expect(failing({ items: [item(A)], onClash })).resolves.toEqual([]);
    await expect(failing({ items: [item(A)], onClash: 'SPLIT' })).resolves.toEqual(['onClash']);
    await expect(failing({ items: [item(A)], onClash: 'KEEP', expectedClashing: [B, A.toUpperCase()] })).resolves.toEqual([]);
    await expect(failing({ items: [item(A)], expectedClashing: ['not-an-id'] })).resolves.toEqual(['expectedClashing']);
    await expect(failing({ items: [item(A)], expectedClashing: 'x' })).resolves.toEqual(['expectedClashing']);
    const instance = plainToInstance(MassEditDto, { items: [item(A)], expectedClashing: [A.toUpperCase()] });
    expect(instance.expectedClashing).toEqual([A]);
  });

  it('takes the lessons the question said are set aside, in capitals too (the ids here have letters, so that the lower-casing is seen), as many as the validator looks at, and ids only (g563)', async () => {
    const L = 'abcdefab-abcd-4bcd-8bcd-abcdefabcdef';
    await expect(failing({ items: [item(A)], onClash: 'PARK', expectedParked: [L, B] })).resolves.toEqual([]);
    await expect(failing({ items: [item(A)], onClash: 'PARK', expectedParked: [] })).resolves.toEqual([]);
    expect(plainToInstance(MassEditDto, { items: [item(A)], expectedParked: [L.toUpperCase()] }).expectedParked).toEqual([L]);
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    await expect(failing({ items: [item(A)], expectedParked: ids(MASS_EDIT_REQUEST_GUARD) })).resolves.toEqual([]);
    await expect(failing({ items: [item(A)], expectedParked: ids(MASS_EDIT_REQUEST_GUARD + 1) })).resolves.toEqual(['expectedParked']);
    await expect(failing({ items: [item(A)], expectedParked: ['not-an-id'] })).resolves.toEqual(['expectedParked']);
    await expect(failing({ items: [item(A)], expectedParked: 'x' })).resolves.toEqual(['expectedParked']);
  });

  it('refuses a lesson that is a list or a number, and takes a lesson id in capitals as the one the database prints (g535 L-1)', async () => {
    expect(await failing({ items: [[]] })).toEqual(['items']);
    expect((await failing({ items: [item(A), 7] })).includes('items')).toBe(true);
    const named = plainToInstance(MassEditDto, { items: [item(A.toUpperCase())] });
    expect(await paths(await validate(named))).toEqual([]);
    expect(named.items[0]!.lessonId).toBe(A);
  });

  it('holds each lesson and each field to what a hand edit holds it to', async () => {
    expect(await failing({ items: [item('nope')] })).toEqual(['items.0.lessonId']);
    expect(await failing({ items: [item(A, { dayOfWeek: 8 })] })).toEqual(['items.0.patch.dayOfWeek']);
    expect(await failing({ items: [item(A, { startTime: '9:00', endTime: '10' })] })).toEqual(['items.0.patch.startTime', 'items.0.patch.endTime']);
    expect(await failing({ items: [item(A, { roomId: 'x', teacherId: 'y', coTeacherId: 'z' })] })).toEqual(['items.0.patch.roomId', 'items.0.patch.teacherId', 'items.0.patch.coTeacherId']);
    expect(await failing({ items: [item(A, { isLocked: 'yes', isParked: 1, propagate: 'no' })] })).toEqual(['items.0.patch.isLocked', 'items.0.patch.isParked', 'items.0.patch.propagate']);
    expect(await failing({ items: [{ lessonId: A }] })).toEqual(['items.0.patch']);
  });

  it('takes the two rules a lesson can stand against on purpose, by name, as an undo of a move says them again (g535 M-2)', async () => {
    expect(await failing({ items: [item(A, { exempt: ['FRAME', 'LUNCH'] })] })).toEqual([]);
    expect(await failing({ items: [item(A, { exempt: [] })] })).toEqual([]);
    expect(await failing({ items: [item(A, { exempt: ['TEACHER'] })] })).toEqual(['items.0.patch.exempt']);
    expect(await failing({ items: [item(A, { exempt: 'FRAME' })] })).toEqual(['items.0.patch.exempt']);
  });

  it('takes what the undo of a block card says on a lesson of it, ids as the database prints them, and nothing else (g535 L-7)', async () => {
    const card = (extras: object) => ({ items: [{ ...item(A, { startTime: '08:00', endTime: '09:00' }), card: extras }] });
    expect(await failing(card({ follow: [B], leave: [{ id: A, isGenerated: true }], unlock: [A, B] }))).toEqual([]);
    expect(await failing(card({}))).toEqual([]);
    expect(await failing(card({ follow: ['x'] }))).toEqual(['items.0.card.follow']);
    expect(await failing(card({ unlock: 'x' }))).toEqual(['items.0.card.unlock']);
    expect((await failing(card({ leave: [{ id: 'x', isGenerated: 'yes' }] }))).length).toBeGreaterThan(0);
    expect(await failing(card({ unlock: [] }))).toEqual([]);
    const said = plainToInstance(MassEditDto, card({ follow: [B.toUpperCase()], unlock: [A.toUpperCase()] }));
    expect(await paths(await validate(said))).toEqual([]);
    expect(said.items[0]!.card).toMatchObject({ follow: [B], unlock: [A] });
    // A card said by a list or a number is no card.
    expect(await failing({ items: [{ ...item(A), card: [] }] })).toEqual(['items.0.card']);
  });

  it('takes the ids a card says in capitals as the database prints them, all three lists (the ids here have letters), and holds each list to its size (g545)', async () => {
    const UP = 'ABCDEFAB-CDEF-4BCD-8FAB-CDEFABCDEFAB';
    const card = (extras: object) => ({ items: [{ ...item(A, { startTime: '08:00', endTime: '09:00' }), card: extras }] });
    const said = plainToInstance(MassEditDto, card({ follow: [UP], leave: [{ id: UP, isGenerated: true }], unlock: [UP] }));
    expect(await paths(await validate(said))).toEqual([]);
    expect(said.items[0]!.card).toEqual({ follow: [UP.toLowerCase()], leave: [{ id: UP.toLowerCase(), isGenerated: true }], unlock: [UP.toLowerCase()] });
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    expect(await failing(card({ follow: ids(50), unlock: ids(500), leave: ids(50).map((id) => ({ id, isGenerated: false })) }))).toEqual([]);
    expect(await failing(card({ follow: ids(51) }))).toEqual(['items.0.card.follow']);
    expect(await failing(card({ unlock: ids(501) }))).toEqual(['items.0.card.unlock']);
    expect(await failing(card({ leave: ids(51).map((id) => ({ id, isGenerated: false })) }))).toEqual(['items.0.card.leave']);
  });

  it('takes only the two things to do with a clash, a boolean question and a version name of reasonable length', async () => {
    expect(await failing({ items: [item(A)], onClash: 'DELETE' })).toEqual(['onClash']);
    expect(await failing({ items: [item(A)], dryRun: 'yes' })).toEqual(['dryRun']);
    expect(await failing({ items: [item(A)], versionName: 'x'.repeat(121) })).toEqual(['versionName']);
  });

  it('holds the lessons the question said clash to as many as the validator looks at, and spells them as the database prints them: the ids here have letters, so a missing lower-casing is seen (g563)', async () => {
    const L = 'abcdefab-abcd-4bcd-8bcd-abcdefabcdef';
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    await expect(failing({ items: [item(A)], expectedClashing: ids(MASS_EDIT_REQUEST_GUARD) })).resolves.toEqual([]);
    await expect(failing({ items: [item(A)], expectedClashing: ids(MASS_EDIT_REQUEST_GUARD + 1) })).resolves.toEqual(['expectedClashing']);
    expect(plainToInstance(MassEditDto, { items: [item(A)], expectedClashing: [L.toUpperCase(), L] }).expectedClashing).toEqual([L, L]);
  });
});

describe('Ta bort i mängd and its Ångra (g683 F2)', () => {
  const lesson = { academicYearId: A, subjectId: B, studentGroupId: A, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' };
  const failingOf = async (type: new () => object, value: object) => paths(await validate(plainToInstance(type, value) as object));

  it('takes as many as Parkera', () => {
    expect(MASS_DELETE_CAP).toBe(MASS_EDIT_CAPS.park);
  });

  it('takes lesson ids, one to what the validator looks at', async () => {
    await expect(failingOf(MassDeleteDto, { lessonIds: [A, B] })).resolves.toEqual([]);
    await expect(failingOf(MassDeleteDto, { lessonIds: [] })).resolves.toEqual(['lessonIds']);
    await expect(failingOf(MassDeleteDto, { lessonIds: ['x'] })).resolves.toEqual(['lessonIds']);
    await expect(failingOf(MassDeleteDto, {})).resolves.toEqual(['lessonIds']);
  });

  it('takes the version and the ids to put back, and no lesson field', async () => {
    await expect(failingOf(MassRestoreDto, { versionId: A, lessonIds: [A, B] })).resolves.toEqual([]);
    await expect(failingOf(MassRestoreDto, { lessonIds: [A] })).resolves.toEqual(['versionId']);
    await expect(failingOf(MassRestoreDto, { versionId: A, lessonIds: [] })).resolves.toEqual(['lessonIds']);
    await expect(failingOf(MassRestoreDto, { versionId: A, lessonIds: ['x'] })).resolves.toEqual(['lessonIds']);
  });
});
