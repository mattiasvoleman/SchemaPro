import type { PrismaClient } from '@prisma/client';
import { keptTeachersJson, keptTeachersOf } from '../calendar/lesson-teacher-rows';
import { followReleasedPasses, forgetPersonInPasses, passesHeldByVikaries, rememberLessonTeachers } from './held-passes';
import { publishedTemplates } from './published-templates';
import { keptOffRows } from '../cover/cover-decisions';

jest.mock('./published-templates', () => ({ ...jest.requireActual<object>('./published-templates'), publishedTemplates: jest.fn(), originTemplates: jest.fn().mockResolvedValue(new Map()) }));
jest.mock('../cover/cover-decisions', () => ({ keptOffRows: jest.fn() }));

const templates = publishedTemplates as jest.Mock;
const keptOff = keptOffRows as jest.Mock;

type Sql = { sql: string; values: unknown[] };
const tx = (...answers: unknown[][]) => {
  const queried: Sql[] = [];
  const written: Sql[] = [];
  const client = {
    $queryRaw: jest.fn(async (statement: Sql) => {
      queried.push(statement);
      return answers.shift() ?? [];
    }),
    $executeRaw: jest.fn(async (statement: Sql) => {
      written.push(statement);
      return 1;
    }),
  };
  return { client: client as unknown as PrismaClient, queried, written };
};
const row = (id: string, over: Record<string, unknown> = {}) => ({ id, schoolId: 's', date: new Date('2096-08-13'), masterLessonId: `m-${id}`, academicYearId: 'y', kept: null, open: true, ...over });
const lesson = (teacherId: string | null, coTeacherId: string | null = null) => ({ teacherId, coTeacherId });

beforeEach(() => {
  jest.clearAllMocks();
  keptOff.mockResolvedValue(new Map());
});

describe('what a pass keeps of its lesson’s teachers', () => {
  it('is the lead and the one beside, nobody beside themselves', () => {
    expect(JSON.parse(keptTeachersJson(lesson('a', 'b')))).toEqual({ lead: 'a', co: 'b' });
    expect(JSON.parse(keptTeachersJson(lesson('a', 'a')))).toEqual({ lead: 'a', co: null });
    expect(JSON.parse(keptTeachersJson(lesson(null)))).toEqual({ lead: null, co: null });
  });

  it('reads back as a lesson’s pair, and nothing else as one', () => {
    expect(keptTeachersOf({ lead: 'a', co: null })).toEqual(lesson('a'));
    expect(keptTeachersOf({ lead: 4 })).toEqual(lesson(null));
    for (const other of [null, undefined, 'a', ['a']]) expect(keptTeachersOf(other)).toBeNull();
  });
});

describe('rememberLessonTeachers', () => {
  it('asks nothing for no passes', async () => {
    const none = tx();
    await rememberLessonTeachers(none.client, []);
    expect(none.queried).toEqual([]);
  });

  it('is one statement in a school in Direkt: the passes are read and keep their lesson’s teachers in it', async () => {
    const world = tx([]);
    await rememberLessonTeachers(world.client, ['1', '2']);
    expect(world.queried).toHaveLength(1);
    expect(world.queried[0]!.sql).toContain('UPDATE "CalendarLessons"');
    expect(world.queried[0]!.sql).toContain('"updatedAt"');
    expect(world.written).toEqual([]);
    expect(templates).not.toHaveBeenCalled();
  });

  it('reads the passes of a school in utkast from the published snapshot, and keeps them in one statement, nothing for a pass that is no lesson’s', async () => {
    const world = tx([row('1'), row('2'), row('3', { academicYearId: 'z' })]);
    templates.mockImplementation(async (_tx, _school, year: string) => new Map(year === 'y' ? [['1', lesson('a', 'b')], ['2', null]] : [['3', lesson('c')]]));
    await rememberLessonTeachers(world.client, ['1', '2', '3']);
    expect(world.written).toHaveLength(1);
    expect(world.written[0]!.values).toEqual(expect.arrayContaining([['1', '2', '3'], ['{"lead":"a","co":"b"}', null, '{"lead":"c","co":null}']]));
    expect(world.written[0]!.sql).toContain('"updatedAt"');
  });
});

describe('followReleasedPasses', () => {
  const assigned = (...of: Array<[string, string, string]>) => of.map(([calendarLessonId, teacherId, role]) => ({ calendarLessonId, teacherId, role }));

  it('follows from what was kept and empties it, and says which passes had one and which it wrote', async () => {
    const world = tx(
      [row('1', { kept: { lead: 'a', co: null } }), row('2', { kept: { lead: 'a', co: null } })],
      assigned(['1', 'a', 'LEAD'], ['2', 'w', 'LEAD']),
    );
    templates.mockResolvedValue(new Map([['1', lesson('c')], ['2', lesson('c')]]));
    const released = await followReleasedPasses(world.client, ['1', '2']);
    expect([...released.followed]).toEqual(['1', '2']);
    // The second pass has another lead given for its day: it stays.
    expect([...released.rewritten]).toEqual(['1']);
    const sql = world.written.map((statement) => statement.sql);
    expect(sql.filter((text) => text.includes('DELETE FROM "CalendarLessonTeachers"'))).toHaveLength(1);
    expect(sql.filter((text) => text.includes('INSERT INTO "CalendarLessonTeachers"'))).toHaveLength(1);
    expect(sql.at(-1)).toContain('"teachersWhenLeft" = NULL');
  });

  it('says of those it put on a pass only who was not on it already', async () => {
    const world = tx([row('1', { kept: { lead: 'a', co: null } })], assigned(['1', 'a', 'LEAD']));
    templates.mockResolvedValue(new Map([['1', lesson('c', 'a')]]));
    const released = await followReleasedPasses(world.client, ['1']);
    expect(released.arrived.get('1')).toEqual(['c']);
  });

  it('leaves the teachers of a pass that has begun or has a register, and forgets what it kept all the same', async () => {
    const world = tx([row('1', { kept: { lead: 'a', co: null }, open: false })], assigned(['1', 'a', 'LEAD']));
    templates.mockResolvedValue(new Map([['1', lesson('c')]]));
    const released = await followReleasedPasses(world.client, ['1']);
    expect([...released.rewritten]).toEqual([]);
    expect(world.written).toHaveLength(1);
    expect(world.written[0]!.sql).toContain('"teachersWhenLeft" = NULL');
  });

  it('leaves the teachers of a pass on a date its lesson does not run on, and forgets what it kept all the same', async () => {
    const world = tx([row('1', { kept: { lead: 'a', co: null } }), row('2', { kept: { lead: 'a', co: null } })], assigned(['1', 'a', 'LEAD'], ['2', 'a', 'LEAD']));
    templates.mockResolvedValue(
      new Map([
        ['1', { ...lesson('c'), startDate: new Date('2096-08-14'), endDate: null }],
        ['2', { ...lesson('c'), startDate: null, endDate: new Date('2096-08-12') }],
      ]),
    );
    const released = await followReleasedPasses(world.client, ['1', '2']);
    expect([...released.followed]).toEqual(['1', '2']);
    expect([...released.rewritten]).toEqual([]);
    expect(world.written).toHaveLength(1);
    expect(world.written[0]!.sql).toContain('"teachersWhenLeft" = NULL');
  });

  it('keeps off whom a day’s decision keeps off', async () => {
    keptOff.mockResolvedValue(new Map([['1', new Set(['c'])]]));
    const world = tx([row('1', { kept: { lead: 'a', co: null } })], []);
    templates.mockResolvedValue(new Map([['1', lesson('c')]]));
    await followReleasedPasses(world.client, ['1']);
    expect(world.written.map((statement) => statement.sql).join()).not.toContain('INSERT');
  });

  it('does nothing when nothing was kept', async () => {
    const world = tx();
    expect([...(await followReleasedPasses(world.client, ['1'])).followed]).toEqual([]);
    expect(world.written).toEqual([]);
  });
});

describe('a person who is deleted', () => {
  it('is taken out of what the passes keep in one statement, and not at all for nobody', async () => {
    const world = tx();
    await forgetPersonInPasses(world.client, 's', []);
    expect(world.written).toEqual([]);
    await forgetPersonInPasses(world.client, 's', ['a']);
    expect(world.written).toHaveLength(1);
    expect(world.written[0]!.values).toEqual(expect.arrayContaining([['a'], 's']));
  });

  it('releases the passes they held as vikarie, asked for before the deletion', async () => {
    const world = tx([{ id: '1' }]);
    expect(await passesHeldByVikaries(world.client, 's', [])).toEqual([]);
    expect(await passesHeldByVikaries(world.client, 's', ['a'])).toEqual(['1']);
    expect(world.queried).toHaveLength(1);
    // The school is named, so that the passes of no other are read on the way.
    expect(world.queried[0]!.values).toEqual(expect.arrayContaining(['s', ['a']]));
  });
});
