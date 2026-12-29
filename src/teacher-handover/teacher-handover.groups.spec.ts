import { groupsOf, type GroupLesson, type GroupPost } from './teacher-handover.groups';

const post = (id: string, group: string, subject: string): GroupPost => ({ id, studentGroupId: group, subjectId: subject });
const lesson = (id: string, group: string, subject: string, extra: string[] = []): GroupLesson => ({ id, studentGroupId: group, subjectId: subject, extraGroupIds: extra });

describe('the groups of a handover', () => {
  it('puts a post together with the lessons of its class and subject', () => {
    expect(groupsOf([post('p1', '7a', 'ma')], [lesson('l1', '7a', 'ma'), lesson('l2', '7a', 'ma')])).toEqual([{ posts: ['p1'], lessons: ['l1', 'l2'] }]);
  });

  it('keeps a post with no lesson, and a lesson of no post, each for itself', () => {
    expect(groupsOf([post('p1', '7a', 'ma'), post('p2', '7b', 'ma')], [lesson('l1', '8a', 'bi')])).toEqual([
      { posts: ['p1'], lessons: [] },
      { posts: ['p2'], lessons: [] },
      { posts: [], lessons: ['l1'] },
    ]);
  });

  it('ties two posts together through a lesson two classes share, and through every lesson of either', () => {
    const groups = groupsOf(
      [post('p1', '7a', 'ma'), post('p2', '7b', 'ma'), post('p3', '7c', 'ma')],
      [lesson('l1', '7a', 'ma'), lesson('l2', '7a', 'ma', ['7b']), lesson('l3', '7b', 'ma')],
    );
    expect(groups).toEqual([
      { posts: ['p1', 'p2'], lessons: ['l1', 'l2', 'l3'] },
      { posts: ['p3'], lessons: [] },
    ]);
  });

  it('takes a lesson shared from the other side too: the extra class’s post is the lesson’s', () => {
    expect(groupsOf([post('p2', '7b', 'ma')], [lesson('l1', '7a', 'ma', ['7b'])])).toEqual([{ posts: ['p2'], lessons: ['l1'] }]);
  });

  it('keeps the same subject of another class apart, and another subject of the same class', () => {
    expect(groupsOf([post('p1', '7a', 'ma'), post('p2', '7a', 'no')], [lesson('l1', '7a', 'no'), lesson('l2', '7b', 'ma')])).toEqual([
      { posts: ['p1'], lessons: [] },
      { posts: ['p2'], lessons: ['l1'] },
      { posts: [], lessons: ['l2'] },
    ]);
  });

  it('puts the two posts of one class and subject (a term each) in one step', () => {
    expect(groupsOf([post('ht', '7a', 'ma'), post('vt', '7a', 'ma')], [])).toEqual([{ posts: ['ht', 'vt'], lessons: [] }]);
  });

  it('gives the same groups in the same order for the same choice', () => {
    const posts = [post('p1', '7a', 'ma'), post('p2', '7b', 'no')];
    const lessons = [lesson('l1', '7b', 'no'), lesson('l2', '7a', 'ma'), lesson('l3', '9z', 'sv')];
    expect(groupsOf(posts, lessons)).toEqual(groupsOf(posts, lessons));
    expect(groupsOf(posts, lessons).map((group) => group.posts[0] ?? group.lessons[0])).toEqual(['p1', 'p2', 'l3']);
  });
});
