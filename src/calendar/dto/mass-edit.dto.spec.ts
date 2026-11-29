import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { MASS_EDIT_MAX_ITEMS, MassEditDto } from './mass-edit.dto';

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

  it('takes one to twenty lessons, and refuses none and twenty-one (the cap is a number the page holds too, and is not read from the constant it tests: g553)', async () => {
    expect(MASS_EDIT_MAX_ITEMS).toBe(20);
    await expect(failing({ items: [] })).resolves.toEqual(['items']);
    const many = (count: number) => Array.from({ length: count }, (_, index) => item(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`));
    await expect(failing({ items: many(1) })).resolves.toEqual([]);
    await expect(failing({ items: many(20) })).resolves.toEqual([]);
    await expect(failing({ items: many(21) })).resolves.toEqual(['items']);
    await expect(failing({ items: many(100) })).resolves.toEqual(['items']);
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
});
