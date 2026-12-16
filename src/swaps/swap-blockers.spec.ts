import { blockerOf } from './swap-blockers';
import type { SwapLesson, SwapUnit } from './swap-types';

const lesson = (id: string, over: Partial<SwapLesson> = {}): SwapLesson =>
  ({ id, subjectName: 'Moderna språk', groupName: '7 språkval', isLocked: false, isGenerated: true, ...over }) as unknown as SwapLesson;
const unit = (members: SwapLesson[]): SwapUnit => ({ id: members[0]!.id, members, links: [], slot: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }, locked: members.some((member) => member.isLocked) });

describe('what a unit that stands at the time says of its locked lessons (g768 M1, M2)', () => {
  it('names the locked lesson of a block of three and not the two beside it', () => {
    const answer = blockerOf(unit([lesson('b-1'), lesson('b-2', { isLocked: true }), lesson('b-3')]));
    expect(answer).toMatchObject({ lessonIds: ['b-1', 'b-2', 'b-3'], isLocked: true, lockedLessonIds: ['b-2'], releasableLessonIds: ['b-2'] });
  });

  it('says of a lesson that a förläggning, an exemption or another class keeps that it is locked and is not handed over', () => {
    const answer = blockerOf(
      unit([
        lesson('p-1', { isLocked: true, releaseKept: 'FROM_PLACEMENT' }),
        lesson('p-2', { isLocked: true, releaseKept: 'EXEMPT' }),
        lesson('p-3', { isLocked: true, releaseKept: 'OTHERS' }),
        lesson('p-4', { isLocked: true }),
      ]),
    );
    expect(answer.lockedLessonIds).toEqual(['p-1', 'p-2', 'p-3', 'p-4']);
    expect(answer.releasableLessonIds).toEqual(['p-4']);
  });

  it('says nothing of a unit that no lesson locks', () => {
    expect(blockerOf(unit([lesson('a'), lesson('b')]))).toMatchObject({ isLocked: false, lockedLessonIds: [], releasableLessonIds: [] });
  });
});
