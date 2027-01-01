import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { testUser } from '../../test/utils/prisma-mock';
import { AREA_KEY } from '../auth/decorators/area.decorator';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { PlanPupilChangeDto } from './dto/pupil-change.dto';
import { PupilChangeCountsController, PupilChangesController } from './pupil-changes.controller';
import type { PupilChangesService } from './pupil-changes.service';

const PUPIL = '44444444-4444-4444-8444-444444444444';
const CHANGE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLASS = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const admin = testUser();

const failing = async (body: Record<string, unknown>) =>
  (await validate(plainToInstance(PlanPupilChangeDto, body))).map((error) => error.property);

describe('the routes of planned changes', () => {
  it("are the school's administrators', and what they write is Personal's", () => {
    for (const controller of [PupilChangeCountsController, PupilChangesController]) {
      expect(Reflect.getMetadata(ROLES_KEY, controller)).toEqual(['SCHOOL_ADMIN']);
    }
    expect(Reflect.getMetadata(AREA_KEY, PupilChangesController)).toEqual({ kind: 'area', areas: ['PERSONAL'] });
  });

  it('hand the pupil, the change and the asker to the service', async () => {
    const service = { arrivals: jest.fn(), list: jest.fn(), plan: jest.fn(), remove: jest.fn(), applyNow: jest.fn() };
    const routes = new PupilChangesController(service as unknown as PupilChangesService);
    const dto: PlanPupilChangeDto = { kind: 'END', date: '2027-02-01' };
    new PupilChangeCountsController(service as unknown as PupilChangesService).arrivals(admin);
    routes.list(PUPIL, admin);
    routes.plan(PUPIL, dto, admin);
    routes.remove(PUPIL, CHANGE, admin);
    routes.applyNow(PUPIL, CHANGE, admin);
    expect(service.arrivals).toHaveBeenCalledWith(admin);
    expect(service.list).toHaveBeenCalledWith(PUPIL, admin);
    expect(service.plan).toHaveBeenCalledWith(PUPIL, dto, admin);
    expect(service.remove).toHaveBeenCalledWith(PUPIL, CHANGE, admin);
    expect(service.applyNow).toHaveBeenCalledWith(PUPIL, CHANGE, admin);
  });
});

describe('PlanPupilChangeDto', () => {
  it('takes a start or a move with its class, and an end with none', async () => {
    await expect(failing({ kind: 'START', date: '2027-02-01', studentGroupId: CLASS })).resolves.toEqual([]);
    await expect(failing({ kind: 'MOVE', date: '2027-02-01', studentGroupId: CLASS })).resolves.toEqual([]);
    await expect(failing({ kind: 'END', date: '2027-02-01' })).resolves.toEqual([]);
  });

  it.each([
    ['a start with no class', { kind: 'START', date: '2027-02-01' }, ['studentGroupId']],
    ['a kind there is none of', { kind: 'REPEAT', date: '2027-02-01', studentGroupId: '5d0d4f3a-7d58-4a6a-9f2a-9c1b7a6e0001' }, ['kind']],
    ['a move with no class', { kind: 'MOVE', date: '2027-02-01' }, ['studentGroupId']],
    ['a day that is none', { kind: 'END', date: '2027-02-30' }, ['date']],
    ['a day with a time', { kind: 'END', date: '2027-02-01T00:00:00Z' }, ['date']],
  ])('refuses %s', async (_, body, properties) => {
    await expect(failing(body)).resolves.toEqual(properties);
  });
});
