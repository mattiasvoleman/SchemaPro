import { lessonEmail, substituteWeeks, type WeekLessonNamed } from './lesson-notices';

/** 08:00 on Tuesday 13 October in Stockholm (CEST), and 08:00 on Monday 26 October (CET). */
const SUMMER = new Date('2026-10-13T06:00:00.000Z');
const WINTER = new Date('2026-10-26T07:00:00.000Z');
const TZ = 'Europe/Stockholm';

describe('lessonEmail', () => {
  it('says each notice in Swedish, with the subject and the time on the school’s clock', () => {
    const lesson = { subjectName: 'Matematik', startsAt: SUMMER };
    const see = '\n\nSe schemat i Rastra Schema.';
    expect(lessonEmail('LESSON_CANCELLED', lesson, TZ)).toEqual({
      subject: 'Inställd lektion: Matematik tis 13 okt 08:00',
      body: `Matematik tis 13 okt 08:00 är inställd.${see}`,
    });
    expect(lessonEmail('LESSON_CANCELLED', lesson, TZ, 'Brandövning')).toEqual({
      subject: 'Inställd lektion: Matematik tis 13 okt 08:00',
      body: `Matematik tis 13 okt 08:00 är inställd. Anledning: Brandövning${see}`,
    });
    expect(lessonEmail('LESSON_SUBSTITUTE', lesson, TZ)).toEqual({
      subject: 'Vikarie: Matematik tis 13 okt 08:00',
      body: `Matematik tis 13 okt 08:00 har en vikarie.${see}`,
    });
    expect(lessonEmail('LESSON_ROOM_CHANGED', lesson, TZ)).toEqual({
      subject: 'Ny sal: Matematik tis 13 okt 08:00',
      body: `Matematik tis 13 okt 08:00 har flyttat till en annan sal.${see}`,
    });
    expect(lessonEmail('LESSON_REINSTATED', lesson, TZ)).toEqual({
      subject: 'Lektionen blir av: Matematik tis 13 okt 08:00',
      body: `Matematik tis 13 okt 08:00 blir av som planerat.${see}`,
    });
    expect(lessonEmail('LESSON_SUPERVISED_STUDY', lesson, TZ)).toEqual({
      subject: 'Självstudier: Matematik tis 13 okt 08:00',
      body: `Matematik tis 13 okt 08:00 blir självstudier under tillsyn.${see}`,
    });
  });

  it('keeps the school’s 08:00 across the change to winter time, where a UTC instant moves an hour', () => {
    expect(lessonEmail('LESSON_CANCELLED', { subjectName: 'Bild', startsAt: WINTER }, TZ).subject).toBe(
      'Inställd lektion: Bild mån 26 okt 08:00',
    );
    // Another school's clock is its own.
    expect(lessonEmail('LESSON_CANCELLED', { subjectName: 'Bild', startsAt: WINTER }, 'Europe/Helsinki').subject).toBe(
      'Inställd lektion: Bild mån 26 okt 09:00',
    );
  });

  it('names no group, room or person, and no reason unless the cancellation gave one', () => {
    const text = JSON.stringify(
      (['LESSON_CANCELLED', 'LESSON_SUBSTITUTE', 'LESSON_ROOM_CHANGED', 'LESSON_REINSTATED', 'LESSON_SUPERVISED_STUDY'] as const).map(
        (type) => lessonEmail(type, { subjectName: 'Matematik', startsAt: SUMMER }, TZ),
      ),
    );
    expect(text).not.toMatch(/Anledning|Reason|T06:00|UTC/);
  });
});

/** One notice for a week's lessons with a vikarie (G5c): to whom, what it says, and what is then left to say one lesson at a time. */

const lesson = (id: string, startsAt: string, name: string): WeekLessonNamed => ({ id, schoolId: 'school', startsAt: new Date(startsAt), subject: { name } });

const monday = lesson('l1', '2027-01-11T07:00:00.000Z', 'Matematik');
const wednesday = lesson('l2', '2027-01-13T09:00:00.000Z', 'Engelska');
const nextWeek = lesson('l3', '2027-01-18T07:00:00.000Z', 'Svenska');

const told = [
  { lesson: wednesday, recipients: ['pupil', 'guardian'] },
  { lesson: monday, recipients: ['pupil', 'guardian', 'teacher'] },
  { lesson: nextWeek, recipients: ['pupil'] },
];

describe('substituteWeeks', () => {
  it('tells who has two or more lessons of a week once, with the number and a line for each in day order', () => {
    const { notices, taken } = substituteWeeks({ told, named: new Map(), timezone: TZ, idempotencyKey: 'key' });
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice!.userIds).toEqual(['pupil', 'guardian']);
    expect(notice!.type).toBe('LESSON_SUBSTITUTE');
    expect(notice!.meta).toEqual({
      subjectName: 'Matematik',
      startsAt: '2027-01-11T07:00:00.000Z',
      lessonCount: 2,
      week: 2,
      lessons: [
        { subjectName: 'Matematik', startsAt: '2027-01-11T07:00:00.000Z' },
        { subjectName: 'Engelska', startsAt: '2027-01-13T09:00:00.000Z' },
      ],
    });
    expect(notice!.email!.subject).toBe('Vikarie vecka 2: 2 lektioner');
    expect(notice!.email!.body).toBe('2 lektioner har vikarie vecka 2:\n\nMatematik mån 11 jan 08:00\nEngelska ons 13 jan 10:00\n\nSe schemat i Rastra Schema.');
    expect(notice!.idempotencyKey).toBe('key:WEEK:2027-01-11:CLASS');
    // Left to their lesson's own notice: the teacher of one lesson only, and the pupil's lesson of the next week.
    expect([...taken].sort()).toEqual(['guardian:l1', 'guardian:l2', 'pupil:l1', 'pupil:l2']);
  });

  it('is nothing when nobody has two lessons of one week', () => {
    const { notices, taken } = substituteWeeks({ told: [told[1]!, told[2]!], named: new Map(), timezone: TZ, idempotencyKey: 'key' });
    expect(notices).toEqual([]);
    expect(taken.size).toBe(0);
  });

  const named = new Map([['guardian', [{ id: 'ada', name: 'Ada' }, { id: 'bo', name: 'Bo' }]]]);
  const lines = '2 lektioner har vikarie vecka 2:\n\nMatematik mån 11 jan 08:00\nEngelska ons 13 jan 10:00';
  const see = '\n\nSe schemat i Rastra Schema.';
  const ofChildren = [
    { lesson: monday, recipients: ['ada', 'guardian'] },
    { lesson: wednesday, recipients: ['ada', 'bo', 'guardian'] },
  ];

  it('names no child in the e-mail: lessons that are not about the same children end with the schedule showing which', () => {
    const { notices } = substituteWeeks({ told: ofChildren, named, timezone: TZ, idempotencyKey: 'key' });
    const guardians = notices.find((notice) => notice.userIds.includes('guardian'))!;
    // In place of the usual last line, never beside it.
    expect(guardians.email!.body).toBe(`${lines}\n\nSchemat i Rastra Schema visar vilket barn varje lektion gäller.`);
    // The names are for Rastra: before the notice, from the row's `children`.
    expect(guardians.children!.get('guardian')!.map((child) => child.id)).toEqual(['ada', 'bo']);
    // The child's own notice is about the child alone.
    expect(notices.find((notice) => notice.userIds.includes('ada'))!.email!.body).toBe(`${lines}${see}`);
  });

  it('ends as usual when every lesson is about the same children', () => {
    const both = [monday, wednesday].map((one) => ({ lesson: one, recipients: ['ada', 'bo', 'guardian'] }));
    const { notices } = substituteWeeks({ told: both, named, timezone: TZ, idempotencyKey: 'key' });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.email!.body).toBe(`${lines}${see}`);
    expect(notices[0]!.children!.get('guardian')!).toHaveLength(2);
  });

  it('names before the notice only the children whose lessons it holds', () => {
    const ofOne = [monday, wednesday].map((one) => ({ lesson: one, recipients: ['ada', 'guardian'] }));
    const { notices } = substituteWeeks({ told: ofOne, named, timezone: TZ, idempotencyKey: 'key' });
    expect(notices[0]!.children!.get('guardian')!.map((child) => child.id)).toEqual(['ada']);
    expect(notices[0]!.email!.body).toBe(`${lines}${see}`);
  });

  it('never writes a child’s name in the subject or the body of an e-mail', () => {
    const { notices } = substituteWeeks({ told: ofChildren, named, timezone: TZ, idempotencyKey: 'key' });
    expect(notices.length).toBeGreaterThan(0);
    for (const notice of notices) expect(`${notice.email!.subject}\n${notice.email!.body}`).not.toMatch(/\bAda\b|\bBo\b/);
  });

  it('keeps apart people who are told of different lessons', () => {
    const third = lesson('l4', '2027-01-14T07:00:00.000Z', 'Biologi');
    const { notices } = substituteWeeks({
      told: [
        { lesson: monday, recipients: ['a', 'b'] },
        { lesson: wednesday, recipients: ['a', 'b'] },
        { lesson: third, recipients: ['b'] },
      ],
      named: new Map(),
      timezone: TZ,
      idempotencyKey: 'key',
    });
    expect(notices.map((notice) => [notice.userIds, notice.meta['lessonCount']])).toEqual([
      [['a'], 2],
      [['b'], 3],
    ]);
    expect(notices[1]!.email!.body.split('\n\n')[1]!.split('\n')).toEqual(['Matematik mån 11 jan 08:00', 'Engelska ons 13 jan 10:00', 'Biologi tors 14 jan 08:00']);
  });
});
