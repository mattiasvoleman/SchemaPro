import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AREA_KEY } from '../auth/decorators/area.decorator';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../database/prisma.service';
import { SCHOOL_PHONE, SchoolContactDto } from './dto/school-contact.dto';
import { SchoolContactController } from './school-contact.controller';
import { SchoolContactService } from './school-contact.service';

const SCHOOL = '11111111-1111-4111-8111-111111111111';
const user: AuthenticatedUser = { authId: '33333333-3333-4333-8333-333333333333', userId: '22222222-2222-4222-8222-222222222222', schoolId: SCHOOL, role: Role.SCHOOL_ADMIN, channel: 'WEB' };

const read = async (body: unknown) => {
  const dto = plainToInstance(SchoolContactDto, body);
  return { dto, wrong: (await validate(dto)).map((error) => error.property).sort() };
};

describe('SchoolContactDto', () => {
  it('takes the three as they are written, trimmed', async () => {
    const { dto, wrong } = await read({ absencePhone: ' 08-123 45 67 ', phone: '+46 (0)8 123 45 67', email: ' expedition@skolan.example ' });
    expect(wrong).toEqual([]);
    expect({ ...dto }).toEqual({ absencePhone: '08-123 45 67', phone: '+46 (0)8 123 45 67', email: 'expedition@skolan.example' });
  });

  it('reads an empty field as one the school does not show', async () => {
    const { dto, wrong } = await read({ absencePhone: '', phone: '   ', email: null });
    expect(wrong).toEqual([]);
    expect({ ...dto }).toEqual({ absencePhone: null, phone: null, email: null });
  });

  it('refuses a field that is left out, so that an older client wipes nothing', async () => {
    expect((await read({ phone: '08-123 45 67' })).wrong).toEqual(['absencePhone', 'email']);
  });

  it.each(['1234', '08-123 45 67 knapp 2', '()()()', '-08123', '08123-', '0'.repeat(31), 812345, ['08-123 45 67']])('refuses %p as a number', async (phone) => {
    expect((await read({ absencePhone: null, phone, email: null })).wrong).toEqual(['phone']);
  });

  it.each(['expedition', 'a b@skolan.example', 'expedition@skolan', `${'a'.repeat(250)}@skolan.example`, '"a b"@skolan.example', '"a@b"@skolan.example', 'a\u2003b@skolan.example'])('refuses %p as an address', async (email) => {
    expect((await read({ absencePhone: null, phone: null, email })).wrong).toEqual(['email']);
  });

  it('holds the same rule as the database', () => {
    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20270501090000_skolans_telefon_och_epost/migration.sql'), 'utf8');
    const shape = SCHOOL_PHONE.source.replace('(?=.*[0-9])', '');
    for (const column of ['absencePhone', 'phone']) {
      expect(sql).toContain(`CHECK ("${column}" ~ '${shape}' AND "${column}" ~ '[0-9]')`);
    }
  });
});

it('is read by everybody at the school and written by an administrator with Drift', () => {
  const { read: get, save: put } = SchoolContactController.prototype;
  expect(Reflect.getMetadata(ROLES_KEY, get)).toEqual([Role.SCHOOL_ADMIN, Role.TEACHER, Role.STUDENT, Role.GUARDIAN]);
  expect(Reflect.getMetadata(ROLES_KEY, put)).toEqual([Role.SCHOOL_ADMIN]);
  expect([Reflect.getMetadata(AREA_KEY, get), Reflect.getMetadata(AREA_KEY, put)]).toEqual([undefined, { kind: 'area', areas: ['DRIFT'] }]);
});

describe('SchoolContactService', () => {
  const at = (row: object | null) => {
    const tx = { schoolContact: { findUnique: jest.fn().mockResolvedValue(row), upsert: jest.fn().mockResolvedValue({}) } };
    const withRls = jest.fn((_user: AuthenticatedUser, run: (client: typeof tx) => unknown) => run(tx));
    return { tx, withRls, service: new SchoolContactService({ withRls } as unknown as PrismaService) };
  };

  it('answers with nothing filled in for a school without a row', async () => {
    const { service, withRls, tx } = at(null);
    await expect(service.read(user)).resolves.toEqual({ absencePhone: null, phone: null, email: null });
    expect(withRls.mock.calls[0]![0]).toBe(user);
    expect(tx.schoolContact.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { schoolId: SCHOOL } }));
  });

  it('writes all three for the school of whoever asks, and answers with the row as it then is', async () => {
    const kept = { absencePhone: '08-1 23 45', phone: null, email: 'a@skolan.example' };
    const { service, tx } = at(kept);
    await expect(service.save({ ...kept }, user)).resolves.toEqual(kept);
    expect(tx.schoolContact.upsert).toHaveBeenCalledWith({ where: { schoolId: SCHOOL }, create: { schoolId: SCHOOL, ...kept }, update: kept });
  });
});
