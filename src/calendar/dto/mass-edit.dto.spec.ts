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

  it('takes one to a hundred lessons, and refuses none and a hundred and one', async () => {
    await expect(failing({ items: [] })).resolves.toEqual(['items']);
    const many = (count: number) => Array.from({ length: count }, (_, index) => item(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`));
    await expect(failing({ items: many(MASS_EDIT_MAX_ITEMS) })).resolves.toEqual([]);
    await expect(failing({ items: many(MASS_EDIT_MAX_ITEMS + 1) })).resolves.toEqual(['items']);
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

  it('takes only the two things to do with a clash, a boolean question and a version name of reasonable length', async () => {
    expect(await failing({ items: [item(A)], onClash: 'DELETE' })).toEqual(['onClash']);
    expect(await failing({ items: [item(A)], dryRun: 'yes' })).toEqual(['dryRun']);
    expect(await failing({ items: [item(A)], versionName: 'x'.repeat(121) })).toEqual(['versionName']);
  });
});
