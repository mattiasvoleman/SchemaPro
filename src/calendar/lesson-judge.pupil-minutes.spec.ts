import { clashRefusalOf, type NamedLesson } from './lesson-judge';
import type { MasterLessonConflict } from './master-lessons.service';

/*
 * A clash the pupils' ombyte or dusch made alone is told with the minutes the pupils need between the two lessons, flat (g462 L-7): the exception filter forwards
 * only flat params, and the web's sentence says "eleverna behöver 25 minuter mellan lektionerna" from `minutes` and the flag `withMinutes`. Without the figure the
 * sentence said that the class was busy and not for how long, and the school had to read the lesson's timplan to find out.
 */

const other: NamedLesson = { groupIds: new Set(['g1']), className: '7A', subjectName: 'Idrott', day: 1, start: 9 * 60, end: 10 * 60 };
const slot = { startMinutes: 10 * 60 + 5, endMinutes: 11 * 60 };
const groups = new Set(['g1']);

describe('clashRefusalOf: the pupils’ minutes', () => {
  it('sends the minutes flat, with the flag the sentence chooses on, for a clash only the ombyte or dusch made', () => {
    const hit: MasterLessonConflict = { kind: 'GROUP', message: 'Klassen är upptagen med ombyte eller dusch i den här tiden: x.', masterLessonId: 'l1', pupilMinutes: 25 };
    const refusal = clashRefusalOf(hit, other, groups, slot);
    expect(refusal.reason).toBe('GROUP');
    expect(refusal.params).toMatchObject({ pupilTime: 1, minutes: 25, withMinutes: 1 });
  });

  it('sends none when the hit has none (a clash by the clock, or an older answer), so that the sentence is the one it always was', () => {
    const hit: MasterLessonConflict = { kind: 'GROUP', message: 'Klassen är upptagen med ombyte eller dusch i den här tiden: x.', masterLessonId: 'l1' };
    const refusal = clashRefusalOf(hit, other, groups, slot);
    expect(refusal.params).toMatchObject({ pupilTime: 1 });
    expect(refusal.params).not.toHaveProperty('minutes');
    expect(refusal.params).not.toHaveProperty('withMinutes');
  });

  it('does not touch a clash by the clock: the lessons overlap, and the plain rule has no gap to say', () => {
    const hit: MasterLessonConflict = { kind: 'GROUP', message: 'The group already has Idrott in this slot.', masterLessonId: 'l1' };
    const overlapping = { startMinutes: 9 * 60 + 30, endMinutes: 10 * 60 + 30 };
    const refusal = clashRefusalOf(hit, other, groups, overlapping);
    expect(refusal.params).not.toHaveProperty('withMinutes');
    expect(refusal.params).not.toHaveProperty('pupilTime');
  });
});
