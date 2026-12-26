/**
 * The new year's timplansposter are written in pieces (common/insert-pieces.ts, docs/DEPLOYMENT.md §5.5): every row once, the count over all the pieces, and a share on a post of a later piece
 * written for that post.
 */
import { ROLLOVER_STEPS, type StepContext } from './rollover-apply';

const POSTS = 601;

function world(shareOn: number[] = []) {
  const requirements = Array.from({ length: POSTS }, (_, n) => ({
    sourceRequirementId: `source-${n}`,
    groupKey: `g${n}`,
    subjectId: 'ma',
    teacherId: 't1',
    coTeacherId: null,
    lessonsPerWeek: 2,
    minutesPerLesson: 60,
    minutesBefore: 0,
    minutesAfter: 0,
    teacherLoadPercent: 100,
    coTeacherLoadPercent: 100,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    ...(shareOn.includes(n) ? { shares: [{ teacherId: 't2', lessons: 1, minutes: 60 }] } : {}),
  }));
  const tx = {
    teachingRequirement: {
      createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
      createManyAndReturn: jest.fn(async ({ data }: { data: Array<{ studentGroupId: string; subjectId: string }> }) => data.map((row) => ({ id: `post-of-${row.studentGroupId}`, studentGroupId: row.studentGroupId, subjectId: row.subjectId }))),
    },
    teachingRequirementShare: { createMany: jest.fn(async () => ({ count: 0 })) },
  };
  const context = {
    tx,
    schoolId: 'school',
    targetYearId: 'year',
    groupIdByKey: new Map(requirements.map((row) => [row.groupKey, `id-${row.groupKey}`])),
    blockIdByKey: new Map<string, string>(),
    writes: { requirements },
    counts: { requirements: 0 },
  } as unknown as StepContext;
  return { tx, context };
}

const sizes = (mock: jest.Mock) => mock.mock.calls.map((call) => (call[0] as { data: unknown[] }).data.length);
const groups = (mock: jest.Mock) => mock.mock.calls.flatMap((call) => (call[0] as { data: Array<{ studentGroupId: string }> }).data.map((row) => row.studentGroupId));

describe('the rollover’s timplansposter for a whole school', () => {
  it('are written in pieces of 250, every one once, and counted over all the pieces', async () => {
    const { tx, context } = world();

    await ROLLOVER_STEPS.requirements(context);

    expect(sizes(tx.teachingRequirement.createMany)).toEqual([250, 250, 101]);
    expect(new Set(groups(tx.teachingRequirement.createMany)).size).toBe(POSTS);
    expect(context.counts.requirements).toBe(POSTS);
    expect(tx.teachingRequirementShare.createMany).not.toHaveBeenCalled();
  });

  it('are read back from every piece when a post is shared, so that a share past the first piece is written for its post', async () => {
    const { tx, context } = world([0, 260, 600]);

    await ROLLOVER_STEPS.requirements(context);

    expect(sizes(tx.teachingRequirement.createManyAndReturn)).toEqual([250, 250, 101]);
    expect(context.counts.requirements).toBe(POSTS);
    const shares = (tx.teachingRequirementShare.createMany.mock.calls as unknown as [{ data: Array<{ requirementId: string }> }][])[0]![0].data;
    expect(shares.map((share) => share.requirementId)).toEqual(['post-of-id-g0', 'post-of-id-g260', 'post-of-id-g600']);
  });
});
