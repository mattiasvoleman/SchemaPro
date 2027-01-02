import { isFeasible, type CoverTarget, type PersonDay, type PersonLesson } from './cover-rules';
import { proposeDay, type ProposalDeps, type ProposalLesson } from './day-proposal';

const H = 3_600_000;
const D = '2026-10-14';
const MIDNIGHT = Date.UTC(2026, 9, 14);
const t = (hours: number) => MIDNIGHT + hours * H;

const person = (userId: string, overrides: Partial<PersonDay> = {}): PersonDay => ({
  userId,
  isActiveTeacher: true,
  lessons: [],
  closures: [],
  preferredFree: [],
  bookings: [],
  absences: [],
  lunch: null,
  minDailyRestMinutes: null,
  pool: { member: false, hasEmployment: false, windows: [] },
  ...overrides,
});

const busy = (id: string, from: number, to: number): PersonLesson => ({
  id,
  date: D,
  start: t(from),
  end: t(to),
  status: 'SCHEDULED',
  studentGroupId: 'g',
  subjectId: 's',
});

const lesson = (id: string, from: number, to: number, candidates: string[]): ProposalLesson => ({
  lessonId: id,
  absenceId: `abs-${id}`,
  studentGroupId: 'g7',
  target: { id, date: D, start: t(from), end: t(to), teacherIds: ['absent'] },
  candidates,
});

/** Base scores per (lesson, person); every pick already given costs `perPick`. */
function deps(people: PersonDay[], scores: Record<string, Record<string, number>>, perPick = 0): ProposalDeps {
  const byId = new Map(people.map((p) => [p.userId, p]));
  return {
    day: (userId) => byId.get(userId),
    score: (entry, userId, picked) => ({
      score: (scores[entry.lessonId]?.[userId] ?? 0) - perPick * picked.length,
      reasons: [],
      week: picked.length,
    }),
  };
}

/** The same lesson, of another group: no förtur runs between it and the rest. */
const ofAnother = (entry: ProposalLesson): ProposalLesson => ({ ...entry, studentGroupId: `g-${entry.lessonId}` });

const assignment = (proposal: ReturnType<typeof proposeDay>) =>
  Object.fromEntries(proposal.items.map((item) => [item.lessonId, item.userId]));

describe('förtur for who has the group’s other lessons', () => {
  const people = [person('A'), person('B'), person('C')];
  /** `held` is how many of the group g7's lessons each has outside the proposal; `levels` the behörighet, `tiers` 1 for a pool used last. */
  const holding = (
    scores: Record<string, Record<string, number>>,
    held: Record<string, number>,
    levels: Record<string, number> = {},
    tiers: Record<string, number> = {},
    who: PersonDay[] = people,
  ): ProposalDeps => {
    const ranked = deps(who, scores);
    return {
      ...ranked,
      held: (studentGroupId, userId) => (studentGroupId === 'g7' ? Array.from({ length: held[userId] ?? 0 }, (_, i) => `w${i}`) : []),
      score: (entry, userId, picked) => ({ ...ranked.score(entry, userId, picked), level: levels[userId] ?? 0, tier: tiers[userId] ?? 0 }),
    };
  };
  const one = [lesson('L1', 8, 9, ['A', 'B', 'C'])];
  const scores = { L1: { A: 50, B: 10, C: 5 } };

  it('goes before a higher score, and says so first on the row', () => {
    expect(assignment(proposeDay(one, holding(scores, {})))).toEqual({ L1: 'A' });
    const proposal = proposeDay(one, holding(scores, { B: 2 }));
    expect(assignment(proposal)).toEqual({ L1: 'B' });
    expect(proposal.items[0]!.reasons).toEqual([{ code: 'HAS_GROUP_LESSONS', params: { count: 2 }, points: 0 }]);
    expect(proposal.items[0]!.score).toBe(10);
  });

  it('does not go before a better behörighet for the lesson, and does before an equal one', () => {
    expect(assignment(proposeDay(one, holding(scores, { B: 1 }, { A: 30, B: 15 })))).toEqual({ L1: 'A' });
    expect(assignment(proposeDay(one, holding(scores, { B: 1 }, { A: 30, B: 30 })))).toEqual({ L1: 'B' });
    // Somebody else's better one is enough: C is the best there is, and B holds.
    expect(assignment(proposeDay(one, holding(scores, { B: 1 }, { C: 40 })))).toEqual({ L1: 'A' });
  });

  it('never moves a pool the school uses last ahead of a colleague, nor is held back by one', () => {
    expect(assignment(proposeDay(one, holding(scores, { B: 3 }, {}, { B: 1 })))).toEqual({ L1: 'A' });
    // C is a pool vikarie with the best behörighet, ranked after everybody: B's förtur stands.
    expect(assignment(proposeDay(one, holding(scores, { B: 1 }, { C: 40 }, { C: 1 })))).toEqual({ L1: 'B' });
  });

  it('is the one with the most of them, and by the ranking between equals', () => {
    expect(assignment(proposeDay(one, holding(scores, { B: 1, C: 2 })))).toEqual({ L1: 'C' });
    expect(assignment(proposeDay(one, holding(scores, { B: 2, C: 2 })))).toEqual({ L1: 'B' });
  });

  it('is nobody who cannot take the lesson', () => {
    const busyB = [person('A'), person('B', { lessons: [busy('own', 8, 9)] }), person('C')];
    expect(assignment(proposeDay(one, holding(scores, { B: 5 }, {}, {}, busyB)))).toEqual({ L1: 'A' });
  });

  it('counts the picks of the same proposal, of the same group alone', () => {
    const two = [lesson('L1', 8, 9, ['A', 'B']), lesson('L2', 9, 10, ['A', 'B'])];
    const later = { L1: { A: 50, B: 10 }, L2: { A: 10, B: 50 } };
    const proposal = proposeDay(two, holding(later, {}));
    expect(assignment(proposal)).toEqual({ L1: 'A', L2: 'A' });
    // Each row counts the other one, never itself.
    expect(proposal.items.map((item) => item.reasons[0]?.params)).toEqual([{ count: 1 }, { count: 1 }]);
    const others = [two[0]!, { ...two[1]!, studentGroupId: 'g8' }];
    const apart = proposeDay(others, holding(later, {}));
    expect(assignment(apart)).toEqual({ L1: 'A', L2: 'B' });
    expect(apart.items.flatMap((item) => item.reasons)).toEqual([]);
  });

  it('applies among the pool too when nobody but the pool can take the lesson', () => {
    expect(assignment(proposeDay(one, holding(scores, { B: 1 }, {}, { A: 1, B: 1, C: 1 })))).toEqual({ L1: 'B' });
  });

  it('is not given to who has asked to be free then, would go over their target, may be out with their class or is not there in time: they stand where the score puts them', () => {
    for (const code of ['PREFERS_FREE', 'FREE_DAY_WISH', 'OVER_TARGET', 'AT_EVENT', 'TRAVEL_TOO_SHORT'] as const) {
      const base = holding(scores, { B: 2, C: 1 });
      const saying: ProposalDeps = {
        ...base,
        score: (entry, userId, picked) => ({ ...base.score(entry, userId, picked), reasons: userId === 'B' ? [{ code, params: {}, points: -10 }] : [] }),
      };
      // C has the group's lessons too and is asked for; B, who has more of them, is not.
      expect(assignment(proposeDay(one, saying))).toEqual({ L1: 'C' });
      const alone: ProposalDeps = { ...saying, held: (_, userId) => (userId === 'B' ? ['w0', 'w1'] : []) };
      expect(assignment(proposeDay(one, alone))).toEqual({ L1: 'A' });
      // By score all the same: the row says what it must, and the count after it.
      const byScore = proposeDay([lesson('L1', 8, 9, ['B'])], alone);
      expect(byScore.items[0]!.reasons.map((reason) => reason.code)).toEqual([code, 'HAS_GROUP_LESSONS']);
    }
  });

  it('never counts the lesson itself among them', () => {
    const base = holding(scores, {});
    const itself: ProposalDeps = { ...base, held: (_, userId) => (userId === 'B' ? ['L1'] : []) };
    const proposal = proposeDay(one, itself);
    expect(assignment(proposal)).toEqual({ L1: 'A' });
    expect(proposal.items[0]!.reasons).toEqual([]);
  });

  it('asks for a lesson that step 4 moves in the same order: the förtur, then the ranking, not the id', () => {
    // L1 is the group's. A has two of its lessons and C one. L3 can only be taken by A, E or F, and E and F are needed elsewhere: A goes to L3, and L1 to C.
    const lessons = [
      lesson('L1', 8, 9, ['A', 'B', 'C']),
      ofAnother(lesson('L3', 8, 9, ['A', 'E', 'F'])),
      ofAnother(lesson('L4', 8, 9, ['E'])),
      ofAnother(lesson('L5', 8, 9, ['F'])),
    ];
    const who = ['A', 'B', 'C', 'E', 'F'].map((id) => person(id));
    const proposal = proposeDay(lessons, holding({ L1: { A: 50, B: 30, C: 20 } }, { A: 2, C: 1 }, {}, {}, who));
    expect(assignment(proposal)).toEqual({ L1: 'C', L3: 'A', L4: 'E', L5: 'F' });
    // Without anybody who has the group, the ranking's next.
    expect(assignment(proposeDay(lessons, holding({ L1: { A: 50, B: 20, C: 30 } }, {}, {}, {}, who)))).toMatchObject({ L1: 'C', L3: 'A' });
  });
});

describe('Fördela veckan: a week’s groups are counted ahead', () => {
  /** What the week counter was asked to count ahead, per lesson and person, as the order was decided. A score with anything counted ahead says so among its reasons. */
  const run = (later?: ProposalDeps['later']) => {
    const people = [person('A'), person('B'), person('C')];
    const ranked = deps(people, { L1: { A: 9 }, L2: { A: 9 }, L3: { A: 9 } });
    const asked: Record<string, number> = {};
    const proposal = proposeDay(
      [
        // Nobody can take the first, so it is passed over before the others are given out.
        { ...lesson('L0', 7, 8, []), studentGroupId: 'g8' },
        lesson('L1', 8, 9, ['A', 'B', 'C']),
        { ...lesson('L2', 9, 10, ['A', 'B', 'C']), studentGroupId: 'g8' },
        lesson('L3', 10, 11, ['A', 'B', 'C']),
      ],
      {
        ...ranked,
        // C stands on a lesson of g8 outside the proposal.
        held: (studentGroupId, userId) => (studentGroupId === 'g8' && userId === 'C' ? ['w0'] : []),
        later,
        score: (entry, userId, picked, ahead) => {
          if (ahead !== undefined) asked[`${entry.lessonId} ${userId}`] = ahead;
          return { ...ranked.score(entry, userId, picked), reasons: ahead ? [{ code: 'COUNTER_WEEK' as const, params: { count: ahead }, points: 0 }] : [] };
        },
      },
    );
    return { proposal, asked };
  };
  const row = (lessonId: string, studentGroupId: string) => ({ lessonId, studentGroupId });

  it('counts the rows still to give out, today’s and the later days’, of the groups somebody already has, the lesson at hand not among them', () => {
    const { proposal, asked } = run([row('R1', 'g7'), row('R2', 'g7'), row('R3', 'g8')]);
    expect(assignment(proposal)).toEqual({ L1: 'A', L2: 'C', L3: 'A' });
    expect(asked).toEqual({
      'L0 A': undefined,
      'L1 A': 0,
      'L1 B': 0,
      // L2 and R3; the row passed over is not to come.
      'L1 C': 2,
      // L3, R1 and R2.
      'L2 A': 3,
      'L2 B': 0,
      'L2 C': 1,
      'L3 A': 2,
      'L3 B': 0,
      'L3 C': 1,
    });
    // A row’s own reasons count nothing ahead.
    expect(proposal.items.flatMap((item) => item.reasons).filter((reason) => reason.code === 'COUNTER_WEEK')).toEqual([]);
  });

  it('does not count the other absent teacher’s row of the lesson at hand: nobody can take both', () => {
    const asked: Record<string, number> = {};
    const ranked = deps([person('A'), person('B')], { L1: { A: 9 } });
    const first = lesson('L1', 8, 9, ['A', 'B']);
    proposeDay([first, { ...first, absenceId: 'abs-other' }], {
      ...ranked,
      held: (_, userId) => (userId === 'B' ? ['w0'] : []),
      later: [],
      score: (entry, userId, picked, ahead) => {
        if (ahead !== undefined && entry.absenceId === 'abs-L1') asked[userId] = ahead;
        return ranked.score(entry, userId, picked);
      },
    });
    expect(asked).toEqual({ A: 0, B: 0 });
  });

  /** What was counted ahead for each person when `lessonId` was ranked. */
  const aheadAt = (lessonId: string, lessons: ProposalLesson[], extra: Partial<ProposalDeps>) => {
    const asked: Record<string, number> = {};
    const ranked = deps([person('A'), person('B')], {});
    proposeDay(lessons, {
      ...ranked,
      ...extra,
      score: (entry, userId, picked, ahead) => {
        if (ahead !== undefined && entry.lessonId === lessonId) asked[userId] = ahead;
        return ranked.score(entry, userId, picked);
      },
    });
    return asked;
  };

  it('F1: a lesson to come with two absent teachers is one lesson for whoever has the group', () => {
    expect(
      aheadAt('L1', [lesson('L1', 8, 9, ['A', 'B'])], {
        held: (studentGroupId, userId) => (studentGroupId === 'g8' && userId === 'A' ? ['w0'] : []),
        later: [row('C', 'g8'), row('C', 'g8')],
      }),
    ).toEqual({ A: 1, B: 0 });
  });

  it('F2: a lesson the person already stands on, its other teacher’s row still open, is not to come for them', () => {
    expect(
      aheadAt('L1', [lesson('L1', 8, 9, ['A', 'B'])], {
        held: (studentGroupId, userId) => (studentGroupId === 'g8' && userId === 'A' ? ['C'] : []),
        later: [row('C', 'g8')],
      }),
    ).toEqual({ A: 0, B: 0 });
  });

  it('F5: in step 4 the lesson being rescued is not to come for who takes the moved one', () => {
    const lessons = [
      { ...lesson('L1', 8, 9, ['A', 'B', 'C']), studentGroupId: 'g-1' },
      { ...lesson('L3', 8, 9, ['A', 'E', 'F']), studentGroupId: 'g-3' },
      { ...lesson('L4', 8, 9, ['E']), studentGroupId: 'g-4' },
      { ...lesson('L5', 8, 9, ['F']), studentGroupId: 'g-5' },
    ];
    // B has L3’s group already. B is 2 points ahead of C for L1; one more counted vikariepass puts B behind.
    const ranked = deps(['A', 'B', 'C', 'E', 'F'].map((id) => person(id)), { L1: { A: 50, B: 12, C: 10 } }, 5);
    const proposal = proposeDay(lessons, {
      ...ranked,
      held: (studentGroupId, userId) => (studentGroupId === 'g-3' && userId === 'B' ? ['w0'] : []),
      later: [],
      score: (entry, userId, picked, ahead = 0) => {
        const scored = ranked.score(entry, userId, picked);
        return { ...scored, score: scored.score - 5 * ahead };
      },
    });
    expect(assignment(proposal)).toMatchObject({ L3: 'A', L1: 'B' });
  });

  /** A is behörig and B allowed, both free: 7a at 08 and 8b at 09 on the Monday, 7a again four more days. Every counted cover costs five points. */
  const behorig = (levels: Record<string, number>, base: Record<string, number>) => {
    const ranked = deps([person('A'), person('B')], {});
    return proposeDay([lesson('L1', 8, 9, ['A', 'B']), { ...lesson('L2', 9, 10, ['A', 'B']), studentGroupId: 'g8' }], {
      ...ranked,
      later: ['R1', 'R2', 'R3', 'R4'].map((id) => row(id, 'g7')),
      score: (_, userId, picked, ahead = 0) => ({ score: base[userId]! - 5 * (picked.length + ahead), reasons: [], week: picked.length + ahead, level: levels[userId] }),
    });
  };

  it('never gives a lesson to a lesser behörighet than would have had it without the lessons to come', () => {
    expect(assignment(behorig({ A: 30, B: 15 }, { A: 30, B: 15 }))).toEqual({ L1: 'A', L2: 'A' });
    // Between two of the same behörighet the lessons to come decide, as they do for a better one behind.
    expect(assignment(behorig({ A: 30, B: 30 }, { A: 30, B: 15 }))).toEqual({ L1: 'A', L2: 'B' });
    expect(assignment(behorig({ A: 15, B: 30 }, { A: 30, B: 15 }))).toEqual({ L1: 'A', L2: 'B' });
  });

  it('holds that in step 4 too, among those who can take the moved lesson', () => {
    // L3 can only be taken by A, E or F, and E and F are needed elsewhere: A goes there, and L1 to somebody else. B has A’s behörighet, C a lesser one.
    const lessons = [
      { ...lesson('L1', 8, 9, ['A', 'B', 'C']), studentGroupId: 'g-1' },
      { ...lesson('L3', 8, 9, ['A', 'E', 'F']), studentGroupId: 'g-3' },
      { ...lesson('L4', 8, 9, ['E']), studentGroupId: 'g-4' },
      { ...lesson('L5', 8, 9, ['F']), studentGroupId: 'g-5' },
    ];
    const level: Record<string, number> = { A: 30, B: 30, C: 15 };
    const ranked = deps(['A', 'B', 'C', 'E', 'F'].map((id) => person(id)), { L1: { A: 50, B: 12, C: 10 } });
    const proposal = proposeDay(lessons, {
      ...ranked,
      // B has a group with four lessons to come, so that the counting ahead would put B behind C.
      held: (studentGroupId, userId) => (studentGroupId === 'g-9' && userId === 'B' ? ['w0'] : []),
      later: ['R1', 'R2', 'R3', 'R4'].map((id) => row(id, 'g-9')),
      score: (entry, userId, picked, ahead = 0) => {
        const scored = ranked.score(entry, userId, picked);
        return { ...scored, score: scored.score - 5 * ahead, level: level[userId] };
      },
    });
    expect(assignment(proposal)).toMatchObject({ L3: 'A', L1: 'B' });
  });

  it('finds who would have had it with nothing counted ahead by their real week, not by the counted one', () => {
    const ranked = deps([person('A'), person('B')], {});
    // Equal on score and covers as they stand, so A comes first by id; A has 7a’s lesson of the Monday before and four to come.
    const proposal = proposeDay([{ ...lesson('L1', 8, 9, ['A', 'B']), studentGroupId: 'g8' }], {
      ...ranked,
      held: (studentGroupId, userId) => (studentGroupId === 'g7' && userId === 'A' ? ['w0'] : []),
      later: ['R1', 'R2', 'R3', 'R4'].map((id) => row(id, 'g7')),
      score: (_, userId, __, ahead = 0) => ({ score: 10 - 5 * ahead, reasons: [], week: ahead, level: userId === 'A' ? 30 : 15 }),
    });
    expect(assignment(proposal)).toEqual({ L1: 'A' });
  });

  it('does not pass who has no wish, target, activity or walk against them for somebody who has one, whatever is to come', () => {
    for (const code of ['PREFERS_FREE', 'FREE_DAY_WISH', 'OVER_TARGET', 'AT_EVENT', 'TRAVEL_TOO_SHORT'] as const) {
      const ranked = deps([person('A'), person('B')], {});
      // Equal on score as they stand, so A comes first by id; A has 7a’s lesson of the Monday before and four to come.
      const about = (withIt: string[]) =>
        proposeDay([{ ...lesson('L1', 8, 9, ['A', 'B']), studentGroupId: 'g8' }], {
          ...ranked,
          held: (studentGroupId, userId) => (studentGroupId === 'g7' && userId === 'A' ? ['w0'] : []),
          later: ['R1', 'R2', 'R3', 'R4'].map((id) => row(id, 'g7')),
          score: (_, userId, __, ahead = 0) => ({ score: 10 - 5 * ahead, reasons: withIt.includes(userId) ? [{ code, params: {}, points: -10 }] : [], week: ahead }),
        });
      expect(assignment(about(['B']))).toEqual({ L1: 'A' });
      // Where the first has one too, the lessons to come decide.
      expect(assignment(about(['A', 'B']))).toEqual({ L1: 'B' });
    }
  });

  it('counts nothing ahead for a day alone', () => {
    const { asked } = run();
    expect(Object.values(asked)).toEqual(Object.values(asked).map(() => 0));
  });
});

describe('Fördela veckan: the picks of the days before', () => {
  const EVE = '2026-10-13';
  /** A lesson they were given yesterday evening, 20:00–21:00. */
  const evening: PersonLesson = { ...busy('eve', -4, -3), date: EVE };
  const carried = (people: PersonDay[], scores: Record<string, Record<string, number>>, given: Record<string, PersonLesson[]>, perPick = 0): ProposalDeps => ({
    ...deps(people, scores, perPick),
    already: (userId) => given[userId] ?? [],
  });

  it('counts them in the rest over the night: whoever was given last evening does not get this morning', () => {
    // 21:00 to 07:00 is ten hours, and eleven are needed.
    const rested = person('A', { minDailyRestMinutes: 11 * 60 });
    const lessons = [lesson('L1', 7, 8, ['A', 'B'])];
    const scores = { L1: { A: 50, B: 10 } };
    expect(assignment(proposeDay(lessons, deps([rested, person('B')], scores)))).toEqual({ L1: 'A' });
    expect(assignment(proposeDay(lessons, carried([rested, person('B')], scores, { A: [evening] })))).toEqual({ L1: 'B' });
  });

  it('counts them in the teaching days of the week', () => {
    const oneDay = person('A', { maxTeachingDaysPerWeek: 1, weekTeachingDates: [] });
    const lessons = [lesson('L1', 9, 10, ['A', 'B'])];
    const scores = { L1: { A: 50, B: 10 } };
    expect(assignment(proposeDay(lessons, deps([oneDay, person('B')], scores)))).toEqual({ L1: 'A' });
    expect(assignment(proposeDay(lessons, carried([oneDay, person('B')], scores, { A: [evening] })))).toEqual({ L1: 'B' });
  });

  it('hands them to the score, so that who was given something yesterday ranks behind an equal', () => {
    const lessons = [lesson('L1', 9, 10, ['A', 'B'])];
    const scores = { L1: { A: 50, B: 50 } };
    expect(assignment(proposeDay(lessons, deps([person('A'), person('B')], scores, 5)))).toEqual({ L1: 'A' });
    expect(assignment(proposeDay(lessons, carried([person('A'), person('B')], scores, { A: [evening] }, 5)))).toEqual({ L1: 'B' });
  });

  it('counts who could take a lesson with them, so the lesson they leave one person for is decided first', () => {
    // A teaches 14:00–15:00 by what they were given before: L2 has B alone, and L1, which starts earlier, still has two.
    const afternoon = busy('given', 14, 15);
    const order: string[] = [];
    const base = carried([person('A'), person('B'), person('C')], {}, { A: [afternoon] });
    const proposal = proposeDay([lesson('L1', 9, 10, ['B', 'C']), ofAnother(lesson('L2', 14, 15, ['A', 'B']))], {
      ...base,
      score: (entry, userId, picked) => {
        order.push(entry.lessonId);
        return base.score(entry, userId, picked);
      },
    });
    expect(order[0]).toBe('L2');
    // Of the two for L1, C: B has one pick now.
    expect(assignment(proposal)).toEqual({ L1: 'C', L2: 'B' });
  });

  it('is not moved by the swap, which still sees it', () => {
    // C and E get the lessons only they can take, so L2 finds nobody. The swap would move A from L1 to B and give A L2, but A was given 14:00–15:00 before.
    const given = busy('given', 14, 15);
    const lessons = [
      lesson('L1', 9, 10, ['A', 'B']),
      lesson('L2', 14.5, 15.5, ['A', 'C', 'E']),
      lesson('L3', 14.5, 15.5, ['C']),
      lesson('L4', 14.5, 15.5, ['E']),
    ];
    const people = ['A', 'B', 'C', 'E'].map((id) => person(id));
    const proposal = proposeDay(lessons, carried(people, { L1: { A: 90, B: 10 } }, { A: [given] }));
    expect(assignment(proposal)).toEqual({ L1: 'A', L3: 'C', L4: 'E' });
    expect(proposal.unassigned.map((item) => item.lessonId)).toEqual(['L2']);
  });
});

describe('Fördela dagen (greedy proposal)', () => {
  it('most constrained first: the lesson only A can take gets A, though A scores higher elsewhere', () => {
    const people = [person('A'), person('B')];
    // L1 first by start; naive order would give L1 to A and leave L2 empty.
    const lessons = [lesson('L1', 9, 10, ['A', 'B']), lesson('L2', 9.5, 10.5, ['A'])];
    const proposal = proposeDay(lessons, deps(people, { L1: { A: 50, B: 10 }, L2: { A: 10 } }));
    expect(assignment(proposal)).toEqual({ L1: 'B', L2: 'A' });
    expect(proposal.unassigned).toEqual([]);
  });

  it('re-checks lunch against the evolving day: a second lesson that would take A’s lunch goes to B', () => {
    const lunchA = person('A', { lunch: { minutes: 30, window: { start: t(11), end: t(13) } } });
    const lessons = [lesson('L1', 11, 12, ['A', 'B']), lesson('L2', 12, 12.75, ['A', 'B'])];
    const proposal = proposeDay(lessons, deps([lunchA, person('B')], { L1: { A: 50, B: 10 }, L2: { A: 50, B: 10 } }));
    expect(assignment(proposal)).toEqual({ L1: 'A', L2: 'B' });
  });

  it('re-checks the daily cap against the evolving day: a second lesson that would take A over it goes to B', () => {
    const capped = person('A', { dailyCapMinutes: 90 });
    const lessons = [lesson('L1', 9, 10, ['A', 'B']), lesson('L2', 11, 12, ['A', 'B'])];
    const proposal = proposeDay(lessons, deps([capped, person('B')], { L1: { A: 50, B: 10 }, L2: { A: 50, B: 10 } }));
    expect(assignment(proposal)).toEqual({ L1: 'A', L2: 'B' });
  });

  it('re-checks the stretch of teaching against the evolving day: a second lesson in a row that A may not teach goes to B', () => {
    const limited = person('A', { maxConsecutiveTeachingMinutes: 90, consecutiveBreakMinutes: 30 });
    const scores = { L1: { A: 50, B: 10 }, L2: { A: 50, B: 10 } };
    // 09:00–10:00 and 10:00–11:00 are two hours in a row, over the 90 minutes.
    const back = [lesson('L1', 9, 10, ['A', 'B']), lesson('L2', 10, 11, ['A', 'B'])];
    expect(assignment(proposeDay(back, deps([limited, person('B')], scores)))).toEqual({ L1: 'A', L2: 'B' });
    // With half an hour free between them they are two stretches, and A takes both.
    const apart = [lesson('L1', 9, 10, ['A', 'B']), lesson('L2', 10.5, 11.5, ['A', 'B'])];
    expect(assignment(proposeDay(apart, deps([limited, person('B')], scores)))).toEqual({ L1: 'A', L2: 'A' });
  });

  it('two lessons on a date a part-timer does not teach yet are one day: a post with room for it takes both', () => {
    const partTime = person('A', { maxTeachingDaysPerWeek: 2, weekTeachingDates: ['2026-10-12'] });
    const lessons = [lesson('L1', 9, 10, ['A', 'B']), lesson('L2', 11, 12, ['A', 'B'])];
    const proposal = proposeDay(lessons, deps([partTime, person('B')], { L1: { A: 50, B: 10 }, L2: { A: 50, B: 10 } }));
    expect(assignment(proposal)).toEqual({ L1: 'A', L2: 'A' });
    // A post already at its limit takes neither.
    const full = person('A', { maxTeachingDaysPerWeek: 1, weekTeachingDates: ['2026-10-12'] });
    expect(assignment(proposeDay(lessons, deps([full, person('B')], { L1: { A: 50, B: 10 }, L2: { A: 50, B: 10 } })))).toEqual({
      L1: 'B',
      L2: 'B',
    });
  });

  it('the counter moves with each pick: A’s second cover scores below B', () => {
    const lessons = [lesson('L1', 8, 9, ['A', 'B']), ofAnother(lesson('L2', 10, 11, ['A', 'B']))];
    const proposal = proposeDay(lessons, deps([person('A'), person('B')], { L1: { A: 20, B: 18 }, L2: { A: 20, B: 18 } }, 5));
    expect(assignment(proposal)).toEqual({ L1: 'A', L2: 'B' });
  });

  it('repairs with one augmenting swap when a lesson is left with nobody', () => {
    const people = [person('A'), person('B'), person('D'), person('E')];
    const lessons = [lesson('L1', 8, 9, ['A', 'B']), lesson('L2', 8, 9, ['D', 'E']), lesson('L3', 8, 9, ['A', 'D'])];
    const proposal = proposeDay(
      lessons,
      deps(people, { L1: { A: 50, B: 10 }, L2: { D: 50, E: 10 }, L3: { A: 50, D: 50 } }),
    );
    expect(assignment(proposal)).toEqual({ L1: 'B', L2: 'D', L3: 'A' });
    expect(proposal.unassigned).toEqual([]);
  });

  it('names why a lesson stayed open', () => {
    const people = [person('A'), person('B', { lessons: [busy('own', 8, 9)] })];
    const lessons = [lesson('L1', 8, 9, ['A']), lesson('L2', 8, 9, ['A']), lesson('L3', 8, 9, ['B'])];
    const proposal = proposeDay(lessons, deps(people, { L1: { A: 5 }, L2: { A: 5 } }));
    expect(proposal.unassigned).toEqual([
      { lessonId: 'L2', absenceId: 'abs-L2', why: 'CONSUMED' },
      { lessonId: 'L3', absenceId: 'abs-L3', why: 'NO_FEASIBLE_CANDIDATE' },
    ]);
  });

  it('is deterministic: the same day is the same proposal, whatever the input order', () => {
    const people = [person('A'), person('B'), person('C')];
    const lessons = [lesson('L1', 8, 9, ['A', 'B', 'C']), lesson('L2', 8, 9, ['C', 'B', 'A']), lesson('L3', 9, 10, ['B', 'A'])];
    const one = proposeDay(lessons, deps(people, {}));
    const two = proposeDay([...lessons].reverse(), deps([...people].reverse(), {}));
    expect(two).toEqual(one);
  });

  it('a pool the school uses last is proposed only where no colleague can take the lesson, whatever its score', () => {
    const people = [person('A'), person('P')];
    const lessons = [lesson('L1', 9, 10, ['A', 'P']), lesson('L2', 9, 10, ['A', 'P'])];
    const base = deps(people, { L1: { A: -30, P: -15 }, L2: { A: -30, P: -15 } });
    const proposal = proposeDay(lessons, {
      ...base,
      score: (entry, userId, picked) => ({ ...base.score(entry, userId, picked), tier: userId === 'P' ? 1 : 0 }),
    });
    // A takes the first; the second overlaps it, so only then the pool.
    expect(assignment(proposal)).toEqual({ L1: 'A', L2: 'P' });
  });

  describe('two pairs of one lesson (a co-taught lesson whose two teachers are both away)', () => {
    const pair = (id: string, absenceId: string, from: number, to: number, candidates: string[]): ProposalLesson => ({
      lessonId: id,
      absenceId,
      studentGroupId: 'g7',
      target: { id, date: D, start: t(from), end: t(to), teacherIds: ['A', 'B'] },
      candidates,
    });

    it('names a different person for each pair, never one person twice on the lesson', () => {
      const lessons = [pair('L', 'absA', 10, 11, ['C1', 'C2', 'C3']), pair('L', 'absB', 10, 11, ['C1', 'C2', 'C3'])];
      const proposal = proposeDay(lessons, deps([person('C1'), person('C2'), person('C3')], { L: { C1: 50, C2: 40, C3: 10 } }, 6));
      expect(proposal.items.map((item) => [item.lessonId, item.absenceId, item.userId])).toEqual([
        ['L', 'absA', 'C1'],
        ['L', 'absB', 'C2'],
      ]);
      expect(proposal.unassigned).toEqual([]);
    });

    it('with an overlapping lesson and two free people, both are used and nobody is named twice', () => {
      const lessons = [
        pair('L', 'absA', 10, 11, ['C1', 'C2']),
        pair('L', 'absB', 10, 11, ['C1', 'C2']),
        lesson('M', 10, 11, ['C1', 'C2']),
      ];
      const proposal = proposeDay(lessons, deps([person('C1'), person('C2')], { L: { C1: 50, C2: 49 }, M: { C1: 1, C2: 1 } }, 6));
      const users = proposal.items.map((item) => item.userId);
      expect(new Set(users).size).toBe(users.length);
      expect(users.sort()).toEqual(['C1', 'C2']);
      expect(proposal.unassigned).toHaveLength(1);
    });

    it('a lone candidate takes one pair; the other is CONSUMED, not given to them again', () => {
      const lessons = [pair('L', 'absA', 10, 11, ['C1']), pair('L', 'absB', 10, 11, ['C1'])];
      const proposal = proposeDay(lessons, deps([person('C1')], { L: { C1: 5 } }));
      expect(proposal.items.map((item) => [item.absenceId, item.userId])).toEqual([['absA', 'C1']]);
      expect(proposal.unassigned).toEqual([{ lessonId: 'L', absenceId: 'absB', why: 'CONSUMED' }]);
    });
  });

  describe('property: 200 seeded random days', () => {
    /** mulberry32 — a fixed seed per day, so a failure names its day. */
    const rng = (seed: number) => () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };

    /** Every item feasible against the day with the OTHER items of the subset applied. */
    function holds(people: Map<string, PersonDay>, lessons: Map<string, CoverTarget>, items: { lessonId: string; userId: string }[]): boolean {
      return items.every((item) => {
        // One person on two pairs of one lesson is never a valid proposal.
        if (items.some((other) => other !== item && other.userId === item.userId && other.lessonId === item.lessonId)) return false;
        const others = items
          .filter((other) => other.userId === item.userId && other.lessonId !== item.lessonId)
          .map((other) => {
            const target = lessons.get(other.lessonId)!;
            return { id: target.id, date: target.date, start: target.start, end: target.end, status: 'SCHEDULED' as const, studentGroupId: '', subjectId: '' };
          });
        return isFeasible(people.get(item.userId)!, lessons.get(item.lessonId)!, others);
      });
    }

    it.each(Array.from({ length: 200 }, (_, seed) => [seed]))('day %i: the proposal and every subset of it pass the hard rules', (seed) => {
      const random = rng(seed + 1);
      const ids = Array.from({ length: 3 + Math.floor(random() * 6) }, (_, i) => `P${i}`);
      const people = ids.map((id) => {
        const own: PersonLesson[] = [];
        for (let k = 0; k < Math.floor(random() * 4); k++) {
          const start = 8 + Math.floor(random() * 16) / 2;
          own.push(busy(`${id}-own-${k}`, start, start + 0.5 + Math.floor(random() * 3) / 2));
        }
        return person(id, {
          lessons: own,
          lunch: random() < 0.5 ? { minutes: 30, window: { start: t(11), end: t(13) } } : null,
          absences: random() < 0.15 ? [{ start: t(8), end: t(12) }] : [],
          bookings: random() < 0.2 ? [{ start: t(13), end: t(14) }] : [],
        });
      });
      // Lärarens dag, from a stream of its own (the days above are
      // unchanged): a cap of one to three and a half hours, and a deltid of
      // one to four days over a stored week that holds D or not and some of
      // the other weekdays, so a cap binds on the evolving day, and a limit
      // binds on some people and leaves room on others.
      const rules = rng(seed + 20_002);
      const otherDates = ['2026-10-12', '2026-10-13', '2026-10-15', '2026-10-16'];
      for (const p of people) {
        if (rules() < 0.4) p.dailyCapMinutes = 60 + 30 * Math.floor(rules() * 6);
        if (rules() < 0.4) {
          p.maxTeachingDaysPerWeek = 1 + Math.floor(rules() * 4);
          p.weekTeachingDates = [...(rules() < 0.3 ? [D] : []), ...otherDates.filter(() => rules() < 0.5)];
        }
      }
      // Sammanhängande undervisning, from a stream of its own as well: one to
      // three hours in a row and a break of five to sixty minutes, so a stretch
      // binds on the evolving day (the rule fires on the cover's own stretch,
      // which every pick given earlier can lengthen or join, and which taking a
      // pick away can only shorten).
      const stretches = rng(seed + 30_003);
      for (const p of people) {
        if (stretches() < 0.4) {
          p.maxConsecutiveTeachingMinutes = 60 + 30 * Math.floor(stretches() * 5);
          p.consecutiveBreakMinutes = 5 * (1 + Math.floor(stretches() * 12));
        }
      }
      const lessons = Array.from({ length: 2 + Math.floor(random() * 9) }, (_, i) => {
        const start = 8 + Math.floor(random() * 16) / 2;
        const candidates = ids.filter(() => random() < 0.7);
        return lesson(`L${String(i).padStart(2, '0')}`, start, start + 0.5 + Math.floor(random() * 3) / 2, candidates);
      });
      const scores: Record<string, Record<string, number>> = {};
      for (const entry of lessons) scores[entry.lessonId] = Object.fromEntries(ids.map((id) => [id, Math.floor(random() * 60)]));
      // Some lessons are co-taught with both teachers away: a second pair of
      // the same lesson (its own stream, so the days above are unchanged).
      const twin = rng(seed + 10_001);
      for (const entry of [...lessons]) {
        if (twin() < 0.3) lessons.push({ ...entry, absenceId: `${entry.absenceId}-2` });
      }

      const proposal = proposeDay(lessons, deps(people, scores, 5));
      const byPerson = new Map(people.map((p) => [p.userId, p]));
      const byLesson = new Map(lessons.map((entry) => [entry.lessonId, entry.target]));
      const items = proposal.items.map(({ lessonId, userId }) => ({ lessonId, userId }));

      // Every pair is either proposed or named, once.
      const pairKey = (entry: { lessonId: string; absenceId: string }) => `${entry.lessonId}:${entry.absenceId}`;
      expect([...proposal.items.map(pairKey), ...proposal.unassigned.map(pairKey)].sort()).toEqual(lessons.map(pairKey).sort());
      // Every subset: all of them for a small day, 64 random ones otherwise.
      const masks =
        items.length <= 8
          ? Array.from({ length: 1 << items.length }, (_, mask) => mask)
          : Array.from({ length: 64 }, () => Math.floor(random() * (1 << items.length)));
      for (const mask of [...masks, (1 << items.length) - 1]) {
        const subset = items.filter((_, index) => (mask >> index) & 1);
        expect({ seed, mask, holds: holds(byPerson, byLesson, subset) }).toEqual({ seed, mask, holds: true });
      }
    });
  });
});
