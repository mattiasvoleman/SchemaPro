import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { AREA_KEY } from '../auth/decorators/area.decorator';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../database/prisma.service';
import { SaveSchoolMenuDto, SchoolMenuQueryDto } from './dto/school-menu.dto';
import { MENU_LINES_MAX, MENU_TEXT_MAX, menuText } from './menu-text';
import { SchoolMenuController } from './school-menu.controller';
import { MENU_KEPT_DAYS, SchoolMenuService } from './school-menu.service';

const SCHOOL = '11111111-1111-4111-8111-111111111111';
const user: AuthenticatedUser = { authId: '33333333-3333-4333-8333-333333333333', userId: '22222222-2222-4222-8222-222222222222', schoolId: SCHOOL, role: Role.SCHOOL_ADMIN, channel: 'WEB' };

const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
const paths = (errors: ValidationError[], prefix = ''): string[] =>
  errors.flatMap((error) => {
    const path = `${prefix}${error.property}`;
    return [...(error.constraints ? [path] : []), ...paths(error.children ?? [], `${path}.`)];
  });
const read = async (body: unknown) => {
  const dto = plainToInstance(SaveSchoolMenuDto, body);
  return { dto, wrong: paths(await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).sort() };
};
const one = (day: object) => ({ days: [{ date: '2027-01-11', ...day }] });

describe('menuText', () => {
  it.each([
    ['Fisk och potatis', 'Fisk och potatis'],
    ['  Fisk och potatis  \r\n\r\n Vegetariskt:\tlinsgryta \n', 'Fisk och potatis\nVegetariskt: linsgryta'],
    ['Soppa\u2028Bröd\rFrukt', 'Soppa\nBröd\nFrukt'],
    ['\u{1F355}', '\u{1F355}'],
    ['', null],
    [' \n\t\n ', null],
    ['\u200B\uFEFF', null],
  ])('reads %p as %p', (written, kept) => {
    expect(menuText(written)).toBe(kept);
  });

  it('leaves what is no text for the validator', () => {
    expect([menuText(null), menuText(undefined), menuText(7)]).toEqual([null, undefined, 7]);
  });
});

describe('SaveSchoolMenuDto', () => {
  it('takes days with a text, a removal and what the page had read', async () => {
    const { dto, wrong } = await read({ days: [{ date: '2027-01-11', text: ' Soppa \n', previous: 'Gröt\r\n' }, { date: '2027-01-12', text: null, previous: null }, { date: '2027-01-13', text: '  ' }] });
    expect(wrong).toEqual([]);
    expect(dto.days.map((day) => ({ ...day }))).toEqual([
      { date: '2027-01-11', text: 'Soppa', previous: 'Gröt' },
      { date: '2027-01-12', text: null, previous: null },
      { date: '2027-01-13', text: null },
    ]);
  });

  it('takes the longest text on the most lines', async () => {
    const lines = Array.from({ length: MENU_LINES_MAX }, () => 'a').join('\n');
    expect((await read(one({ text: lines }))).wrong).toEqual([]);
    expect((await read(one({ text: 'å'.repeat(MENU_TEXT_MAX) }))).wrong).toEqual([]);
  });

  it.each([
    ['a text left out', {}],
    ['a text that is a number', { text: 7 }],
    ['a text too long', { text: 'a'.repeat(MENU_TEXT_MAX + 1) }],
    ['a line too many', { text: Array.from({ length: MENU_LINES_MAX + 1 }, () => 'a').join('\n') }],
    ['a control character', { text: 'Soppa\u0007' }],
    ['a C1 control character', { text: 'Soppa\u0090' }],
  ])('refuses %s', async (_what, day) => {
    expect((await read(one(day))).wrong).toEqual(['days.0.text']);
  });

  it.each(['2027-02-30', '2027-1-11', '11/1', '2027-01-11T00:00:00Z'])('refuses the date %p', async (date) => {
    expect((await read({ days: [{ date, text: 'Soppa' }] })).wrong).toEqual(['days.0.date']);
  });

  it('refuses no days, too many, a day twice and a field it does not know', async () => {
    expect((await read({ days: [] })).wrong).toEqual(['days']);
    const many = Array.from({ length: 61 }, (_, i) => ({ date: new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), text: 'Soppa' }));
    expect((await read({ days: many })).wrong).toEqual(['days']);
    expect((await read({ days: many.slice(0, 60) })).wrong).toEqual([]);
    expect((await read({ days: [many[0], many[0]] })).wrong).toEqual(['days']);
    expect((await read(one({ text: 'Soppa', pupil: 'x' }))).wrong).toEqual(['days.0.pupil']);
  });

  it('holds the same limits as the database', () => {
    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20270510090000_skolans_matsedel/migration.sql'), 'utf8');
    expect(sql).toContain(`char_length("text") <= ${MENU_TEXT_MAX}\n`);
    expect(sql).toContain(`cardinality(string_to_array("text", chr(10))) <= ${MENU_LINES_MAX}\n`);
  });
});

describe('SchoolMenuQueryDto', () => {
  it('takes two dates that exist', async () => {
    expect(paths(await validate(plainToInstance(SchoolMenuQueryDto, { from: '2027-01-11', to: '2027-01-15' })))).toEqual([]);
    expect(paths(await validate(plainToInstance(SchoolMenuQueryDto, { from: '2027-02-30', to: 'fredag' }))).sort()).toEqual(['from', 'to']);
  });
});

it('is read by everybody at the school and written by an administrator with Drift', () => {
  const { read: get, save: put } = SchoolMenuController.prototype;
  expect(Reflect.getMetadata(ROLES_KEY, get)).toEqual([Role.SCHOOL_ADMIN, Role.TEACHER, Role.STUDENT, Role.GUARDIAN]);
  expect(Reflect.getMetadata(ROLES_KEY, put)).toEqual([Role.SCHOOL_ADMIN]);
  expect([Reflect.getMetadata(AREA_KEY, get), Reflect.getMetadata(AREA_KEY, put)]).toEqual([undefined, { kind: 'area', areas: ['DRIFT'] }]);
});

describe('SchoolMenuService', () => {
  const service = (rows: Array<{ date: string; text: string }> = []) => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      schoolMenuDay: {
        findMany: jest.fn().mockResolvedValue(rows.map((row) => ({ date: at(row.date), text: row.text }))),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const withRls = jest.fn((_user: AuthenticatedUser, run: (client: typeof tx) => unknown) => run(tx));
    return { tx, withRls, menu: new SchoolMenuService({ withRls } as unknown as PrismaService) };
  };

  // A save refuses a day older than the school keeps, so these are read on the day their dates are written for.
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2027-01-11T12:00:00Z')));
  afterEach(() => jest.useRealTimers());

  it('answers with the days of the school in the range, in order', async () => {
    const { menu, tx, withRls } = service([{ date: '2027-01-11', text: 'Soppa' }]);
    await expect(menu.read({ from: '2027-01-11', to: '2027-02-21' }, user)).resolves.toEqual({ days: [{ date: '2027-01-11', text: 'Soppa' }] });
    expect(withRls.mock.calls[0]![0]).toBe(user);
    expect(tx.schoolMenuDay.findMany).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, date: { gte: at('2027-01-11'), lte: at('2027-02-21') } },
      select: { date: true, text: true },
      orderBy: { date: 'asc' },
    });
  });

  it.each([
    ['2027-01-12', '2027-01-11', 'DATE_RANGE_ORDER'],
    ['2027-01-11', '2027-02-22', 'RANGE_TOO_LONG'],
  ])('refuses %s to %s', async (from, to, code) => {
    const { menu, tx } = service();
    await expect(menu.read({ from, to }, user)).rejects.toMatchObject({ response: { code } });
    expect(tx.schoolMenuDay.findMany).not.toHaveBeenCalled();
  });

  it('writes the days that differ and no other, and removes the ones sent as null', async () => {
    const { menu, tx } = service([
      { date: '2027-01-11', text: 'Soppa' },
      { date: '2027-01-12', text: 'Gröt' },
      { date: '2027-01-13', text: 'Fisk' },
    ]);
    const saved = await menu.save(
      {
        days: [
          { date: '2027-01-11', text: 'Soppa' },
          { date: '2027-01-12', text: 'Pannkakor' },
          { date: '2027-01-13', text: null },
          { date: '2027-01-14', text: 'Köttbullar' },
          { date: '2027-01-15', text: null },
        ],
      },
      user,
    );
    expect(saved).toEqual({ changed: [] });
    expect(tx.schoolMenuDay.deleteMany).toHaveBeenLastCalledWith({ where: { schoolId: SCHOOL, date: { in: [at('2027-01-13')] } } });
    expect(tx.schoolMenuDay.createMany).toHaveBeenCalledWith({ data: [{ schoolId: SCHOOL, date: at('2027-01-14'), text: 'Köttbullar' }] });
    expect(tx.schoolMenuDay.update.mock.calls.map(([call]) => [call.where, call.data])).toEqual([[{ schoolId_date: { schoolId: SCHOOL, date: at('2027-01-12') } }, { text: 'Pannkakor' }]]);
  });

  it('writes nothing when the same save comes again, and calls it nobody else’s change', async () => {
    const { menu, tx } = service([{ date: '2027-01-11', text: 'Soppa' }]);
    await expect(menu.save({ days: [{ date: '2027-01-11', text: 'Soppa', previous: 'Gröt' }, { date: '2027-01-12', text: null, previous: 'Fisk' }] }, user)).resolves.toEqual({ changed: [] });
    expect(tx.schoolMenuDay.createMany).not.toHaveBeenCalled();
    expect(tx.schoolMenuDay.update).not.toHaveBeenCalled();
    expect(tx.schoolMenuDay.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('writes what is sent and names the days somebody else had changed since they were read', async () => {
    const { menu, tx } = service([
      { date: '2027-01-11', text: 'Annans soppa' },
      { date: '2027-01-12', text: 'Gröt' },
      { date: '2027-01-14', text: 'Annans fisk' },
    ]);
    const saved = await menu.save(
      {
        days: [
          { date: '2027-01-14', text: null, previous: 'Fisk' },
          { date: '2027-01-11', text: 'Soppa', previous: 'Gammal soppa' },
          { date: '2027-01-12', text: 'Pannkakor', previous: 'Gröt' },
          { date: '2027-01-13', text: 'Köttbullar', previous: 'Borttagen sedan dess' },
          { date: '2027-01-15', text: 'Pasta' },
        ],
      },
      user,
    );
    expect(saved).toEqual({ changed: ['2027-01-11', '2027-01-13', '2027-01-14'] });
    expect(tx.schoolMenuDay.update).toHaveBeenCalledTimes(2);
  });

  it('reads a single day', async () => {
    const { menu, tx } = service();
    await expect(menu.read({ from: '2027-01-11', to: '2027-01-11' }, user)).resolves.toEqual({ days: [] });
    expect(tx.schoolMenuDay.findMany).toHaveBeenCalledTimes(1);
  });

  it('takes no day older than it keeps, and writes nothing of a save that names one', async () => {
    const { menu, tx, withRls } = service();
    const back = (days: number) => new Date(at('2027-01-11').getTime() - days * 86_400_000).toISOString().slice(0, 10);
    await expect(menu.save({ days: [{ date: '2027-01-11', text: 'Soppa' }, { date: back(MENU_KEPT_DAYS + 1), text: 'Gröt' }] }, user)).rejects.toMatchObject({
      response: { code: 'RANGE_TOO_LONG', params: { max: MENU_KEPT_DAYS } },
    });
    expect(withRls).not.toHaveBeenCalled();
    await expect(menu.save({ days: [{ date: back(MENU_KEPT_DAYS), text: 'Gröt' }] }, user)).resolves.toEqual({ changed: [] });
    expect(tx.schoolMenuDay.createMany).toHaveBeenCalledTimes(1);
  });

  it('holds the school’s menu while it saves and removes what is older than it keeps', async () => {
    const { menu, tx } = service();
    await menu.save({ days: [{ date: '2027-01-11', text: 'Soppa' }] }, user);
    expect(tx.$executeRaw.mock.calls[0]![0].values).toEqual([`SchoolMenu:${SCHOOL}`]);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.schoolMenuDay.findMany.mock.invocationCallOrder[0]!);
    const oldest = new Date(at('2027-01-11').getTime() - MENU_KEPT_DAYS * 86_400_000);
    expect(tx.schoolMenuDay.deleteMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, date: { lt: oldest } } });
  });
});
