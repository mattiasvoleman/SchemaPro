import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import { writeRowsOneByOne } from '../../test/utils/requirement-write-calls';
import { lockingRead, rawSql, transactionsOf, type LockedTable } from '../../test/utils/locking-read';
import { givenStaffingWorld, type StaffingWorld } from '../../test/utils/staffing-world';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { Prisma } from '@prisma/client';
import type {
  ImportRequirementRowDto,
  ImportRequirementsDto,
  ImportTeacherDutyRowDto,
  ImportTeacherRowDto,
} from './dto/import.dto';
import type { UninvitedOutcome, UninvitedPerson, UsersService } from '../users/users.service';
import { ImportService } from './import.service';
import * as breather from '../common/breather';

/**
 * A row as Prisma returns it: only the fields the query selected. The shared
 * mock resolves whatever a spec stubs, whole, so a field the service stopped
 * selecting would still reach its output here and be undefined in production.
 */
const asSelected = (row: unknown, select?: Record<string, unknown>): unknown => {
  if (!select || row === null || typeof row !== 'object') return row;
  if (Array.isArray(row)) return row.map((item) => asSelected(item, select));
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, wanted]) => Boolean(wanted))
      .map(([field, wanted]) => [
        field,
        asSelected(
          (row as Record<string, unknown>)[field],
          (wanted as { select?: Record<string, unknown> }).select,
        ),
      ]),
  );
};

/** Stubs a lookup whose rows come back as the query selected them. */
const arrangeRows = (lookup: jest.Mock, rows: unknown) =>
  lookup.mockImplementation((args?: { select?: Record<string, unknown> }) =>
    Promise.resolve(asSelected(rows, args?.select)),
  );

const YEAR_ID = '99999999-9999-4999-8999-999999999999';
const GROUP_7A = '66666666-6666-4666-8666-666666666666';
const schoolless = () => testUser({ schoolId: undefined });
const STUDENT_ID = 'aaaaaaa1-0000-4000-8000-000000000001';

describe('ImportService', () => {
  let service: ImportService;
  let tx: TxMock;
  let prisma: PrismaMock;
  let users: { create: jest.Mock; update: jest.Mock; createUninvitedMany: jest.Mock };

  /**
   * The file's people are written by `UsersService.createUninvitedMany` (E5a). Here it is the old way, a `create` for each person, so that the tests below, which say what each
   * row is told, keep saying it through `users.create`: the real statement is proved in users.service.spec.ts and by the oracle probe (probe-import-personer). A Conflict is KNOWN,
   * a refusal is REFUSED with its error, as the service answers them.
   */
  const oneByOne = async (people: readonly UninvitedPerson[], user: unknown): Promise<UninvitedOutcome[]> => {
    const outcomes: UninvitedOutcome[] = [];
    for (const person of people) {
      try {
        await users.create(
          { role: person.role, firstName: person.firstName, lastName: person.lastName, email: person.email, phone: person.phone, studentGroupId: person.studentGroupId, sendInvitation: false },
          user,
        );
        outcomes.push({ outcome: 'CREATED' });
      } catch (error) {
        outcomes.push(error instanceof ConflictException ? { outcome: 'KNOWN' } : { outcome: 'REFUSED', error });
      }
    }
    return outcomes;
  };

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    users = {
      create: jest.fn().mockResolvedValue({ id: 'created' }),
      update: jest.fn().mockResolvedValue({ id: 'updated' }),
      createUninvitedMany: jest.fn(oneByOne),
    };
    service = new ImportService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
    );
  });

  describe('importTeachers', () => {
    it('creates each row through UsersService so invite semantics never fork', async () => {
      const report = await service.importTeachers(
        {
          rows: [
            { firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' },
            { firstName: 'Bo', lastName: 'Alm', email: 'bo@example.com' },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 2, skipped: 0, errors: [] });
      expect(users.create).toHaveBeenCalledTimes(2);
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          role: 'TEACHER',
          email: 'karin@example.com',
          studentGroupId: undefined,
          // Uploading a roster is preparation, often weeks before term. It
          // contacts nobody; inviting is a separate decision.
          sendInvitation: false,
        }),
        expect.objectContaining({ userId: testUser().userId }),
      );
    });

    it('counts an already-registered email as skipped — re-upload is idempotent', async () => {
      users.create
        .mockRejectedValueOnce(new ConflictException('exists'))
        .mockResolvedValueOnce({ id: 'ok' });

      const report = await service.importTeachers(
        {
          rows: [
            { firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' },
            { firstName: 'Bo', lastName: 'Alm', email: 'bo@example.com' },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 1, errors: [] });
    });

    it('reports a failing row with its 1-based number and keeps going', async () => {
      users.create
        .mockRejectedValueOnce(new ServiceUnavailableException('invite down'))
        .mockResolvedValueOnce({ id: 'ok' });

      const report = await service.importTeachers(
        {
          rows: [
            { firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' },
            { firstName: 'Bo', lastName: 'Alm', email: 'bo@example.com' },
          ],
        },
        testUser(),
      );

      expect(report.created).toBe(1);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('invite down') },
      ]);
    });

    it('skips an email duplicated within the file without a second invite', async () => {
      const report = await service.importTeachers(
        {
          rows: [
            { firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' },
            { firstName: 'K', lastName: 'E', email: 'KARIN@example.com' },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 1, errors: [] });
      expect(users.create).toHaveBeenCalledTimes(1);
    });

    it('trims the whitespace a spreadsheet leaves around names and addresses', async () => {
      await service.importTeachers(
        {
          rows: [
            { firstName: ' Karin ', lastName: 'Ek\t', email: ' karin@example.com ' },
          ],
        },
        testUser(),
      );

      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          firstName: 'Karin',
          lastName: 'Ek',
          email: 'karin@example.com',
        }),
        expect.anything(),
      );
    });
  });

  describe('importStudents', () => {
    beforeEach(() => {
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: '7A' }]);
    });

    // Personer utan e-postadress (20270310090000): a pupil the school has no address for is in the register, known by name and class.
    describe('a pupil with no address', () => {
      const held = (rows: Array<{ id: string; firstName: string; lastName: string; studentGroupId: string | null }>) =>
        tx.user.findMany.mockResolvedValue(rows);
      const upload = (rows: Array<Record<string, unknown>>) =>
        service.importStudents({ academicYearId: YEAR_ID, rows } as never, testUser());

      it('is made with no address, in their class, uninvited, and the report says so with a warning per pupil', async () => {
        held([]);

        const report = await upload([
          { firstName: 'Alma', lastName: 'Berg', className: '7A' },
          { firstName: 'Bo', lastName: 'Ek', email: null, className: '7a' },
        ]);

        expect(report.created).toBe(2);
        expect(users.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ role: 'STUDENT', email: null, studentGroupId: GROUP_7A, sendInvitation: false }), expect.anything());
        expect(users.create).toHaveBeenNthCalledWith(2, expect.objectContaining({ email: null }), expect.anything());
        expect(report.warnings).toEqual([
          { row: 1, code: 'IMPORT_STUDENT_WITHOUT_ADDRESS', params: {}, message: expect.stringContaining('utan e-postadress') },
          { row: 2, code: 'IMPORT_STUDENT_WITHOUT_ADDRESS', params: {}, message: expect.stringContaining('utan e-postadress') },
        ]);
      });

      it('names the file\u2019s own row in the warning also when a row before it was taken out (a class that does not exist), not its place among the rows that were written', async () => {
        held([]);

        const report = await upload([
          { firstName: 'Utan', lastName: 'Klass', email: 'x@example.com', className: 'Finns inte' },
          { firstName: 'Alma', lastName: 'Berg', className: '7A' },
        ]);

        expect(report.created).toBe(1);
        expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('finns inte') }]);
        expect(report.warnings).toEqual([{ row: 2, code: 'IMPORT_STUDENT_WITHOUT_ADDRESS', params: {}, message: expect.stringContaining('utan e-postadress') }]);
      });

      it('is skipped as known when a pupil of that name in that class has none already: a second upload makes nobody twice', async () => {
        held([{ id: 'p1', firstName: 'ALMA', lastName: ' berg', studentGroupId: GROUP_7A }]);

        const report = await upload([{ firstName: 'Alma', lastName: 'Berg', className: '7A' }]);

        expect(report).toEqual({ created: 0, skipped: 1, errors: [] });
        expect(users.create).not.toHaveBeenCalled();
      });

      it('is a new pupil in another class, and a new pupil with no class: the class is part of what they are known by', async () => {
        held([{ id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A }]);

        const report = await upload([
          { firstName: 'Alma', lastName: 'Berg' },
          { firstName: 'Alma', lastName: 'Berg', className: '7A' },
        ]);

        expect(report.created).toBe(1);
        expect(report.skipped).toBe(1);
        expect(users.create).toHaveBeenCalledWith(expect.objectContaining({ email: null, studentGroupId: undefined }), expect.anything());
      });

      it('says so when two rows of the file are the same name in the same class with no address: they cannot be told apart', async () => {
        held([]);

        const report = await upload([
          { firstName: 'Alma', lastName: 'Berg', className: '7A' },
          { firstName: 'Alma', lastName: 'Berg', className: '7A' },
        ]);

        expect(report.created).toBe(1);
        expect(report.errors).toEqual([{ row: 2, message: expect.stringContaining('går inte att skilja åt') }]);
      });

      it('is given the address by a later upload that has it: the one pupil of that name in that class, updated and not made again', async () => {
        held([{ id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A }]);

        const report = await upload([{ firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' }]);

        expect(report).toEqual({ created: 0, skipped: 0, updated: 1, errors: [] });
        expect(users.update).toHaveBeenCalledWith('p1', { email: 'alma@example.com' }, expect.anything());
        expect(users.create).not.toHaveBeenCalled();
      });

      it('is not given an address when two pupils of that name in that class have none: nobody is picked for them', async () => {
        held([
          { id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A },
          { id: 'p2', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A },
        ]);

        const report = await upload([{ firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' }]);

        expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('flera elever') }]);
        expect(users.update).not.toHaveBeenCalled();
        expect(users.create).not.toHaveBeenCalled();
      });

      it('is not given an address when the file has that name on two rows: a second pupil of that name is in the file, and the one the school has could be either (g732 F2)', async () => {
        held([{ id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A }]);

        const report = await upload([
          { firstName: 'Alma', lastName: 'Berg', email: 'alma1@example.com', className: '7A' },
          { firstName: 'Alma', lastName: 'Berg', email: 'alma2@example.com', className: '7A' },
        ]);

        // The sentence is about the FILE's rows, and does not speak of "flera elever" when the register has one pupil of the name (g750 F7).
        expect(report.errors).toEqual([
          { row: 1, message: 'Alma Berg står på flera rader i filen med olika adresser (eller en utan), och en elev med det namnet i klassen saknar e-postadress, så adressen kan inte läggas på rätt. Lägg adressen under Personer.' },
          { row: 2, message: 'Alma Berg står på flera rader i filen med olika adresser (eller en utan), och en elev med det namnet i klassen saknar e-postadress, så adressen kan inte läggas på rätt. Lägg adressen under Personer.' },
        ]);
        expect(users.update).not.toHaveBeenCalled();
        // The second row is not made either: a pupil made beside the one with no address would be the same two pupils again.
        expect(users.create).not.toHaveBeenCalled();
      });

      it('is given the address when the file has the same row twice: one pupil, the address once, and the second row is the file repeating itself (g750 F7)', async () => {
        held([{ id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A }]);

        const report = await upload([
          { firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' },
          { firstName: 'Alma', lastName: 'Berg', email: 'ALMA@example.com', className: '7A' },
        ]);

        expect(report).toEqual({ created: 0, skipped: 1, updated: 1, errors: [] });
        expect(users.update).toHaveBeenCalledTimes(1);
        expect(users.update).toHaveBeenCalledWith('p1', { email: 'alma@example.com' }, expect.anything());
      });

      it('says "flera elever" only when the register has more than one pupil of the name with no address, and says the file\'s rows when the file has a row with no address beside one with', async () => {
        held([
          { id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A },
          { id: 'p2', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A },
        ]);
        const register = await upload([{ firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' }]);
        expect(register.errors[0]!.message).toBe('Det finns flera elever som heter Alma Berg i klassen och saknar e-postadress, så adressen kan inte läggas på rätt. Lägg adressen under Personer.');

        held([{ id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A }]);
        const file = await upload([
          { firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' },
          { firstName: 'Alma', lastName: 'Berg', className: '7A' },
        ]);
        expect(file.errors[0]!.message).toContain('står på flera rader i filen');
        expect(users.update).not.toHaveBeenCalled();
      });

      it('reads only the pupils who are at the school as the ones a row may give an address: one who has left is nobody the file means (g732 F2)', async () => {
        held([]);

        await upload([{ firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' }]);

        expect(tx.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { role: 'STUDENT', email: null, isActive: true } }));
        // ... and a new pupil of that name is made, not an address given to somebody who has gone.
        expect(users.create).toHaveBeenCalledWith(expect.objectContaining({ email: 'alma@example.com' }), expect.anything());
      });

      it('is skipped, not made twice, when the address the file gives is a pupil\'s already', async () => {
        held([{ id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A }]);
        users.update.mockRejectedValueOnce(new ConflictException('taken'));

        const report = await upload([{ firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' }]);

        expect(report).toEqual({ created: 0, skipped: 1, errors: [] });
      });

      it('tells a pupil whose address the database refused by a plain sentence, and logs its class and code only: no message, no path, no person (g433-L-1, g676-677 M-1)', async () => {
        const warn = jest.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
        held([{ id: 'p1', firstName: 'Alma', lastName: 'Berg', studentGroupId: GROUP_7A }]);
        users.update.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError(
            'Invalid `prisma.user.update()` invocation in\n/app/dist/src/users/users.service.js:812:44\n\n  data: { email: "alma@example.com" }\n\nRaw query failed. Code: `CL422`.',
            { code: 'P2010', clientVersion: Prisma.prismaVersion.client },
          ),
        );

        const report = await upload([{ firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7A' }]);

        expect(report.errors).toEqual([{ row: 1, message: 'Raden kunde inte importeras.' }]);
        const logged = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('CSV import row failed'));
        expect(logged).toEqual(['CSV import row failed [role=STUDENT, row=1, PrismaClientKnownRequestError P2010]']);
        warn.mockRestore();
      });

      it('leaves a row with an address, and no pupil of that name without one, to the register as before', async () => {
        held([]);

        const report = await upload([{ firstName: 'Alma', lastName: 'Berg', email: ' alma@example.com ', className: '7A' }]);

        expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
        expect(users.create).toHaveBeenCalledWith(expect.objectContaining({ email: 'alma@example.com' }), expect.anything());
        expect(users.update).not.toHaveBeenCalled();
      });
    });

    it('resolves the class by name (trimmed, case-insensitive) and assigns it', async () => {
      const report = await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [
            {
              firstName: 'Alma',
              lastName: 'Berg',
              email: 'alma@example.com',
              className: '  7a ',
            },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'STUDENT', studentGroupId: GROUP_7A }),
        expect.anything(),
      );
    });

    it('flags an unknown class with the row number and imports the valid rows', async () => {
      const report = await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [
            {
              firstName: 'Alma',
              lastName: 'Berg',
              email: 'alma@example.com',
              className: '7X',
            },
            {
              firstName: 'Nils',
              lastName: 'Ahl',
              email: 'nils@example.com',
              className: '7A',
            },
          ],
        },
        testUser(),
      );

      expect(report.created).toBe(1);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('"7X"') },
      ]);
      expect(users.create).toHaveBeenCalledTimes(1);
    });

    it('creates a pupil without a class when the klass cell is empty, as the register allows', async () => {
      // The people page exports a pupil not yet placed in a class with an
      // empty klass cell; that row must come back as the same pupil.
      const report = await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [
            { firstName: 'Östen', lastName: 'Åberg', email: 'osten@example.com', className: null },
            { firstName: 'Ida', lastName: 'Ek', email: 'ida@example.com', className: '  ' },
            { firstName: 'Nils', lastName: 'Ahl', email: 'nils@example.com' },
          ],
        },
        testUser(),
      );

      // Each said, since the import cannot place them later: a second upload
      // skips them as known.
      expect(report).toEqual({
        created: 3,
        skipped: 0,
        errors: [],
        warnings: [1, 2, 3].map((row) => ({
          row,
          code: 'IMPORT_STUDENT_WITHOUT_CLASS',
          params: {},
          message: 'Eleven skapades utan klass. Ge eleven en klass under Personer.',
        })),
      });
      for (const call of users.create.mock.calls) {
        expect(call[0]).toEqual(expect.objectContaining({ role: 'STUDENT', studentGroupId: undefined }));
      }
    });

    it('still refuses a class that is named and missing, saying the cell may be left empty', async () => {
      const report = await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [{ firstName: 'Alma', lastName: 'Berg', email: 'alma@example.com', className: '7X' }],
        },
        testUser(),
      );

      expect(report.errors).toEqual([
        {
          row: 1,
          message: 'Klassen "7X" finns inte för det valda läsåret. Importera klasserna först, eller lämna kolumnen klass tom.',
        },
      ]);
      expect(users.create).not.toHaveBeenCalled();
    });
  });

  describe('importGroups', () => {
    it('creates missing groups and skips existing ones by normalized name', async () => {
      arrangeRows(tx.studentGroup.findMany, [{ name: '7A' }]);
      arrangeRows(tx.studentGroup.create, {});

      const report = await service.importGroups(
        {
          academicYearId: YEAR_ID,
          rows: [
            { name: '7a' }, // exists (case-insensitive)
            { name: '7B', gradeLevel: 7 },
            { name: '7B' }, // duplicate within the file
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 2, errors: [] });
      expect(tx.studentGroup.create).toHaveBeenCalledTimes(1);
      expect(tx.studentGroup.create).toHaveBeenCalledWith({
        data: {
          schoolId: testUser().schoolId,
          academicYearId: YEAR_ID,
          name: '7B',
          kind: 'CLASS',
          gradeLevel: 7,
        },
        select: expect.anything(),
      });
      // Only this läsår's classes count as taken: last year's 7B does not make
      // this year's a duplicate.
      expect(tx.studentGroup.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { academicYearId: YEAR_ID } }),
      );
    });

    describe('the typ, halvklass_av and ersatter_amne columns', () => {
      /** Every create answers what it wrote, with an id named after the group. */
      const echoCreates = () =>
        tx.studentGroup.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: `id-${String(data.name)}`, name: data.name, kind: data.kind, gradeLevel: data.gradeLevel }),
        );
      const created = () =>
        tx.studentGroup.create.mock.calls.map(([args]: [{ data: Record<string, unknown> }]) => args.data);

      /** The year's groups for the year's read, `halves` for the read of the named classes' halves. */
      const arrangeGroups = (groups: unknown[], halves: unknown[] = []) =>
        tx.studentGroup.findMany.mockImplementation((args?: { where?: { halfOfId?: unknown }; select?: Record<string, unknown> }) =>
          Promise.resolve(asSelected(args?.where?.halfOfId ? halves : groups, args?.select)),
        );
      const GROUP_LOCK = /^SELECT 1 FROM "StudentGroups" g WHERE g\."id" = ANY\(\?::uuid\[\]\) ORDER BY g\."id" FOR NO KEY UPDATE$/;
      const sqlOf = (call: unknown[]) => rawSql(call).replace(/\s+/g, ' ').trim();

      it('makes a teaching group, and the two halves of a class the file names AFTER them, in the class’s årskurs', async () => {
        arrangeGroups([]);
        echoCreates();

        const report = await service.importGroups(
          {
            academicYearId: YEAR_ID,
            rows: [
              { name: '7B:1', kind: 'TEACHING_GROUP', halfOf: '7b' },
              { name: '7B:2', kind: 'TEACHING_GROUP', halfOf: '7B' },
              { name: '7B', gradeLevel: 7 },
              { name: 'Sv-stöd 7', kind: 'TEACHING_GROUP', gradeLevel: 7 },
            ],
          },
          testUser(),
        );

        expect(report).toEqual({ created: 4, skipped: 0, errors: [] });
        expect(created()).toEqual([
          expect.objectContaining({ name: '7B', kind: 'CLASS', gradeLevel: 7 }),
          expect.objectContaining({ name: 'Sv-stöd 7', kind: 'TEACHING_GROUP', gradeLevel: 7 }),
          { schoolId: testUser().schoolId, academicYearId: YEAR_ID, name: '7B:1', kind: 'TEACHING_GROUP', gradeLevel: 7, halfOfId: 'id-7B' },
          { schoolId: testUser().schoolId, academicYearId: YEAR_ID, name: '7B:2', kind: 'TEACHING_GROUP', gradeLevel: 7, halfOfId: 'id-7B' },
        ]);
      });

      it('splits a class the year already has, holding the people lock and then the class before any insert', async () => {
        arrangeGroups([{ id: GROUP_7A, name: '7A', kind: 'CLASS', gradeLevel: 7 }]);
        echoCreates();

        const report = await service.importGroups(
          {
            academicYearId: YEAR_ID,
            rows: [
              { name: '7A:1', kind: 'TEACHING_GROUP', halfOf: '7A', gradeLevel: 7 },
              { name: '7A:2', kind: 'TEACHING_GROUP', halfOf: '7A', gradeLevel: 7 },
            ],
          },
          testUser(),
        );

        expect(report).toEqual({ created: 2, skipped: 0, errors: [] });
        expect(created().map((data) => data.halfOfId)).toEqual([GROUP_7A, GROUP_7A]);
        // Step 1, then step 2 in id order (src/common/lock-order.ts), both
        // before the first half's insert wakes the trigger that holds the class.
        const [people, lock] = tx.$executeRaw.mock.calls;
        expect(sqlOf(people!)).toBe('SELECT pg_advisory_xact_lock_shared(hashtextextended(?, 0))');
        expect(sqlOf(lock!)).toMatch(GROUP_LOCK);
        expect((lock![0] as Prisma.Sql).values).toEqual([[GROUP_7A]]);
        const [peopleAt, lockAt] = tx.$executeRaw.mock.invocationCallOrder;
        expect(peopleAt!).toBeLessThan(lockAt!);
        expect(lockAt!).toBeLessThan(tx.studentGroup.create.mock.invocationCallOrder[0]!);
      });

      it('takes no lock for a file without halves', async () => {
        arrangeGroups([]);
        echoCreates();

        await service.importGroups({ academicYearId: YEAR_ID, rows: [{ name: '7A', gradeLevel: 7 }] }, testUser());

        expect(tx.$executeRaw).not.toHaveBeenCalled();
      });

      it('refuses a half of a class that is split already, naming its halves, as "Dela klassen" does', async () => {
        arrangeGroups(
          [{ id: GROUP_7A, name: '7A', kind: 'CLASS', gradeLevel: 7 }],
          [
            { name: '7A:1', halfOfId: GROUP_7A },
            { name: '7A:2', halfOfId: GROUP_7A },
          ],
        );
        echoCreates();

        const report = await service.importGroups(
          {
            academicYearId: YEAR_ID,
            rows: [
              { name: '7A grupp 1', kind: 'TEACHING_GROUP', halfOf: '7A' },
              { name: '7A grupp 2', kind: 'TEACHING_GROUP', halfOf: '7A' },
            ],
          },
          testUser(),
        );

        expect(report.created).toBe(0);
        expect(report.errors).toEqual([1, 2].map((row) => ({
          row,
          message: 'halvklass_av: klassen "7A" är redan delad i 7A:1 och 7A:2. En klass delas en gång, i två halvor.',
        })));
      });

      it('takes the one half an export writes for a class whose other half was deleted (granskning-260-r2, N2)', async () => {
        // The rows lib/csv.ts maps from classesToCsv for a 7B left with only
        // 7B:2 (web/lib/csv-roundtrip.test.ts writes and reads the same file).
        arrangeGroups([]);
        echoCreates();

        const report = await service.importGroups(
          {
            academicYearId: YEAR_ID,
            rows: [
              { name: '7B', gradeLevel: 7, kind: 'CLASS' },
              { name: '7B:2', gradeLevel: 7, kind: 'TEACHING_GROUP', halfOf: '7B' },
            ],
            rowNumbers: [2, 3],
          },
          testUser(),
        );

        expect(report).toEqual({ created: 2, skipped: 0, errors: [] });
        expect(created().map((data) => [data.name, data.halfOfId ?? null])).toEqual([
          ['7B', null],
          ['7B:2', 'id-7B'],
        ]);
      });
    });
  });

  describe('importSubjects', () => {
    const rows = (overrides: Record<string, unknown>[] = [{}]) =>
      overrides.map((override) => ({ name: 'Matematik', ...override })) as never;

    it('creates a subject, resolving the room type by name', async () => {
      arrangeRows(tx.subject.findMany, []);
      arrangeRows(tx.roomType.findMany, [
        { id: 'rt-slojd', name: 'Trä- och metallslöjd' },
      ]);
      tx.subject.create.mockResolvedValue({ id: 'sub-1' });

      const report = await service.importSubjects(
        { rows: rows([{ name: 'Slöjd', code: 'SL', color: '#4f46e5', roomType: 'trä- och metallslöjd' }]) },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
      expect(tx.subject.create).toHaveBeenCalledWith({
        data: {
          schoolId: testUser().schoolId,
          name: 'Slöjd',
          code: 'SL',
          color: '#4f46e5',
          // Matched case-insensitively: a school types the name as it reads,
          // not as it was stored.
          requiredRoomTypeId: 'rt-slojd',
          // A file without the timplan columns: outside the national timplan,
          // and undervisning — today's behaviour.
          nationalCode: null,
          countsTowardTimplan: true,
        },
      });
    });

    describe('the national code', () => {
      it('writes a known code, read once from the reference table, folded to the table’s case', async () => {
        arrangeRows(tx.subject.findMany, []);
        arrangeRows(tx.roomType.findMany, []);
        arrangeRows(tx.nationalSubject.findMany, [{ code: 'SL' }, { code: 'MA' }]);
        tx.subject.create.mockResolvedValue({ id: 'sub-1' });

        const report = await service.importSubjects(
          { rows: rows([{ name: 'Slöjd', nationalCode: ' sl ' }, { name: 'Matte', nationalCode: 'MA' }]) },
          testUser(),
        );

        expect(report).toEqual({ created: 2, skipped: 0, errors: [] });
        expect(tx.nationalSubject.findMany).toHaveBeenCalledTimes(1);
        expect(tx.subject.create).toHaveBeenNthCalledWith(1, {
          data: expect.objectContaining({ nationalCode: 'SL' }),
        });
        expect(tx.subject.create).toHaveBeenNthCalledWith(2, {
          data: expect.objectContaining({ nationalCode: 'MA' }),
        });
      });

      it('fails the row on an unknown code instead of creating the subject unmapped', async () => {
        // A subject created without the mapping it was given is left out of
        // every timplan sum, and the coverage page's warning is a longer way
        // back to the typo than a row error naming it.
        arrangeRows(tx.subject.findMany, []);
        arrangeRows(tx.roomType.findMany, []);
        arrangeRows(tx.nationalSubject.findMany, [{ code: 'MA' }]);

        const report = await service.importSubjects(
          { rows: rows([{ name: 'Matte', nationalCode: 'MATTE' }]) },
          testUser(),
        );

        expect(report.created).toBe(0);
        expect(tx.subject.create).not.toHaveBeenCalled();
        expect(report.errors).toEqual([
          { row: 1, message: expect.stringMatching(/nationalCode.*"MATTE"/) },
        ]);
      });

      it('reads an empty or blank cell as no mapping', async () => {
        arrangeRows(tx.subject.findMany, []);
        arrangeRows(tx.roomType.findMany, []);
        arrangeRows(tx.nationalSubject.findMany, []);
        tx.subject.create.mockResolvedValue({ id: 'sub-1' });

        const report = await service.importSubjects(
          { rows: rows([{ name: 'Mentorstid', nationalCode: '  ' }, { name: 'Resurs', nationalCode: null }]) },
          testUser(),
        );

        expect(report).toEqual({ created: 2, skipped: 0, errors: [] });
        for (const call of tx.subject.create.mock.calls) {
          const { data } = call[0] as { data: { nationalCode: string | null } };
          expect(data.nationalCode).toBeNull();
        }
      });

      it('writes countsTowardTimplan as given, and true for an empty cell', async () => {
        arrangeRows(tx.subject.findMany, []);
        arrangeRows(tx.roomType.findMany, []);
        tx.subject.create.mockResolvedValue({ id: 'sub-1' });

        await service.importSubjects(
          {
            rows: rows([
              { name: 'Resurs', countsTowardTimplan: false },
              { name: 'Bild', countsTowardTimplan: null },
              { name: 'Musik' },
            ]),
          },
          testUser(),
        );

        const flags = tx.subject.create.mock.calls.map(
          (call) => (call[0] as { data: { countsTowardTimplan: boolean } }).data.countsTowardTimplan,
        );
        expect(flags).toEqual([false, true, true]);
      });
    });

    it('accepts a subject with no room-type requirement at all', async () => {
      arrangeRows(tx.subject.findMany, []);
      arrangeRows(tx.roomType.findMany, []);
      tx.subject.create.mockResolvedValue({ id: 'sub-1' });

      await service.importSubjects({ rows: rows([{ roomType: '' }]) }, testUser());

      const { data } = tx.subject.create.mock.calls[0][0] as {
        data: { requiredRoomTypeId: string | null };
      };
      expect(data.requiredRoomTypeId).toBeNull();
    });

    it('reads a room-type cell of nothing but spaces as no requirement, not as an unknown type', async () => {
      arrangeRows(tx.subject.findMany, []);
      arrangeRows(tx.roomType.findMany, [
        { id: 'rt-slojd', name: 'Trä- och metallslöjd' },
      ]);
      tx.subject.create.mockResolvedValue({ id: 'sub-1' });

      const report = await service.importSubjects(
        { rows: rows([{ roomType: '   ' }]) },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
      expect(tx.subject.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ requiredRoomTypeId: null }),
      });
    });

    it('stores the name, code and colour without the whitespace around them', async () => {
      arrangeRows(tx.subject.findMany, []);
      arrangeRows(tx.roomType.findMany, []);
      tx.subject.create.mockResolvedValue({ id: 'sub-1' });

      await service.importSubjects(
        { rows: rows([{ name: ' Slöjd ', code: ' SL ', color: ' #4f46e5 ' }]) },
        testUser(),
      );

      expect(tx.subject.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ name: 'Slöjd', code: 'SL', color: '#4f46e5' }),
      });
    });

    it('fails the row on an unknown room type instead of dropping the requirement', async () => {
      // Creating the subject anyway would leave it schedulable in any room,
      // which surfaces much later as slöjden in an ordinary classroom.
      arrangeRows(tx.subject.findMany, []);
      arrangeRows(tx.roomType.findMany, []);

      const report = await service.importSubjects(
        { rows: rows([{ name: 'Slöjd', roomType: 'Slöjdsal' }]) },
        testUser(),
      );

      expect(report.created).toBe(0);
      expect(tx.subject.create).not.toHaveBeenCalled();
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('Slöjdsal') },
      ]);
    });

    it('skips a subject that already exists, so a re-upload is a no-op', async () => {
      arrangeRows(tx.subject.findMany, [{ name: 'Matematik' }]);
      arrangeRows(tx.roomType.findMany, []);

      const report = await service.importSubjects(
        { rows: rows([{ name: ' matematik ' }]) },
        testUser(),
      );

      expect(report).toEqual({ created: 0, skipped: 1, errors: [] });
      expect(tx.subject.create).not.toHaveBeenCalled();
    });

    it('collapses names that differ only by case or whitespace within one file', async () => {
      arrangeRows(tx.subject.findMany, []);
      arrangeRows(tx.roomType.findMany, []);
      tx.subject.create.mockResolvedValue({ id: 'sub-1' });

      const report = await service.importSubjects(
        { rows: rows([{ name: 'Biologi' }, { name: ' biologi ' }]) },
        testUser(),
      );

      expect(report).toMatchObject({ created: 1, skipped: 1 });
      expect(tx.subject.create).toHaveBeenCalledTimes(1);
    });

    it('stores empty code and colour as null rather than empty strings', async () => {
      arrangeRows(tx.subject.findMany, []);
      arrangeRows(tx.roomType.findMany, []);
      tx.subject.create.mockResolvedValue({ id: 'sub-1' });

      await service.importSubjects({ rows: rows([{ code: '  ', color: '' }]) }, testUser());

      const { data } = tx.subject.create.mock.calls[0][0] as {
        data: { code: string | null; color: string | null };
      };
      expect(data).toMatchObject({ code: null, color: null });
    });

    it('403s a principal with no school before reading anything', async () => {
      await expect(
        service.importSubjects({ rows: rows() }, schoolless()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  describe('importRooms', () => {
    it('creates the rooms the school lacks, by name, resolving the room type by name', async () => {
      arrangeRows(tx.room.findMany, [{ name: 'Sal A1' }]);
      arrangeRows(tx.roomType.findMany, [{ id: 'rt-slojd', name: 'Trä- och metallslöjd' }]);
      tx.room.create.mockResolvedValue({});

      const report = await service.importRooms(
        {
          rows: [
            { name: ' sal a1 ' }, // exists, case- and space-insensitive
            {
              name: 'Slöjdsal',
              code: 'SL1',
              roomType: 'trä- och metallslöjd',
              capacity: 16,
              minGradeLevel: 4,
              maxGradeLevel: 9,
              building: '  Hus B ',
              floor: -1,
            },
            { name: 'Slöjdsal' }, // duplicated within the file
            { name: 'Aula', code: '', building: '   ' },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 2, skipped: 2, errors: [] });
      expect(tx.room.create.mock.calls.map(([args]: [{ data: unknown }]) => args.data)).toEqual([
        {
          schoolId: testUser().schoolId,
          name: 'Slöjdsal',
          code: 'SL1',
          capacity: 16,
          roomTypeId: 'rt-slojd',
          minGradeLevel: 4,
          maxGradeLevel: 9,
          building: 'Hus B',
          floor: -1,
        },
        {
          schoolId: testUser().schoolId,
          name: 'Aula',
          code: null,
          capacity: null,
          roomTypeId: null,
          minGradeLevel: null,
          maxGradeLevel: null,
          building: null,
          floor: null,
        },
      ]);
    });

    it('refuses a row with an unknown room type or a span that runs backwards, naming the column', async () => {
      arrangeRows(tx.room.findMany, []);
      arrangeRows(tx.roomType.findMany, []);
      tx.room.create.mockResolvedValue({});

      const report = await service.importRooms(
        {
          rows: [
            { name: 'Labb', roomType: 'Laborationssal' },
            { name: 'Sal 9', minGradeLevel: 9, maxGradeLevel: 7 },
            { name: 'Sal 1' },
          ],
          rowNumbers: [2, 3, 5],
        },
        testUser(),
      );

      expect(report).toEqual({
        created: 1,
        skipped: 0,
        errors: [
          { row: 2, message: 'salstyp: "Laborationssal" finns inte. Lägg till salstypen under Salar, eller importera salstyperna först.' },
          { row: 3, message: 'lagsta_arskurs (9) är högre än hogsta_arskurs (7).' },
        ],
      });
    });
  });

  describe('importRoomTypes', () => {
    it('creates missing types and skips existing ones by normalized name', async () => {
      arrangeRows(tx.roomType.findMany, [{ name: 'Klassrum' }]);
      tx.roomType.create.mockResolvedValue({});

      const report = await service.importRoomTypes(
        {
          rows: [
            { name: ' klassrum ' }, // exists, case- and space-insensitive
            { name: 'Hemkunskapssal' },
            { name: 'Hemkunskapssal' }, // duplicated within the file
            { name: 'Trä- och metallslöjd' },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 2, skipped: 2, errors: [] });
      expect(tx.roomType.create).toHaveBeenCalledTimes(2);
      expect(tx.roomType.create).toHaveBeenCalledWith({
        data: { schoolId: testUser().schoolId, name: 'Hemkunskapssal' },
      });
    });

    it('does not scope the lookup to an academic year', async () => {
      // Room types belong to the school: a slöjdsal outlives any single
      // läsår. Scoping the existence check to a year would re-create every
      // type each August.
      arrangeRows(tx.roomType.findMany, []);
      tx.roomType.create.mockResolvedValue({});

      await service.importRoomTypes({ rows: [{ name: 'Textilslöjd' }] }, testUser());

      expect(tx.roomType.findMany).toHaveBeenCalledWith({
        select: { name: true },
      });
    });

    it('stamps the tenant from the principal, never from the row', async () => {
      arrangeRows(tx.roomType.findMany, []);
      tx.roomType.create.mockResolvedValue({});

      await service.importRoomTypes(
        { rows: [{ name: 'Bildsal', schoolId: 'someone-elses' } as never] },
        testUser(),
      );

      expect(tx.roomType.create).toHaveBeenCalledWith({
        data: { schoolId: testUser().schoolId, name: 'Bildsal' },
      });
    });

    it('stores the name without the whitespace around it', async () => {
      arrangeRows(tx.roomType.findMany, []);
      tx.roomType.create.mockResolvedValue({});

      await service.importRoomTypes({ rows: [{ name: '  Bildsal ' }] }, testUser());

      expect(tx.roomType.create).toHaveBeenCalledWith({
        data: { schoolId: testUser().schoolId, name: 'Bildsal' },
      });
    });

    it('rejects a school-less principal before any DB call', async () => {
      await expect(
        service.importRoomTypes({ rows: [{ name: 'Musiksal' }] }, schoolless()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  describe('importMemberships', () => {
    beforeEach(() => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com' },
      ]);
      arrangeRows(tx.studentGroup.findMany, []);
      arrangeRows(tx.studentGroup.create, { id: 'g-new' });
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });
    });

    it('creates the teaching group on the fly and adds the member', async () => {
      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [{ groupName: 'Ma71', email: 'alma@example.com' }],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
      expect(tx.studentGroup.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: 'Ma71', schoolId: testUser().schoolId }),
        }),
      );
      expect(tx.studentGroupMember.createMany).toHaveBeenCalledWith({
        data: [
          {
            schoolId: testUser().schoolId,
            studentGroupId: 'g-new',
            studentId: STUDENT_ID,
          },
        ],
        skipDuplicates: true,
      });
    });

    // E3b: a pupil whose start is planned is in no teaching group of the active läsår before the day.
    it.each([
      ['refuses the row of a pupil who has not started, naming the day', { id: YEAR_ID }, 0],
      ['adds them to a group of another läsår', null, 1],
    ])('%s', async (_name, activeYear, created) => {
      // Half an hour past midnight in Sweden: the 16th there, which is the day a start must not be before.
      jest.useFakeTimers({ now: new Date('2027-01-15T23:30:00Z'), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
      tx.user.findMany.mockResolvedValue([{ id: STUDENT_ID, email: 'alma@example.com', studentGroupId: null }]);
      tx.pupilChange.findMany.mockResolvedValue([{ studentId: STUDENT_ID, date: new Date('2027-02-01T00:00:00Z') }]);
      tx.academicYear.findFirst.mockResolvedValue(activeYear);

      const report = await service.importMemberships(
        { academicYearId: YEAR_ID, rows: [{ groupName: 'Ma71', email: 'alma@example.com' }] },
        testUser(),
      );
      jest.useRealTimers();

      expect(report.created).toBe(created);
      expect(report.errors).toEqual(
        created === 0
          ? [{ row: 1, message: 'Eleven med e-postadressen "alma@example.com" börjar den 2027-02-01 och läggs i undervisningsgrupper från den dagen.' }]
          : [],
      );
      expect(tx.studentGroupMember.createMany).toHaveBeenCalledTimes(created);
      expect(tx.pupilChange.findMany).toHaveBeenCalledWith({
        where: {
          schoolId: testUser().schoolId,
          studentId: { in: [STUDENT_ID] },
          kind: 'START',
          doneAt: null,
          refusedAt: null,
          studentGroupId: { not: null },
          date: { gte: new Date('2027-01-16T00:00:00Z') },
        },
        select: { studentId: true, date: true },
      });
      expect(tx.academicYear.findFirst).toHaveBeenCalledWith({ where: { id: YEAR_ID, schoolId: testUser().schoolId, isActive: true }, select: { id: true } });
    });

    it('creates the group as a teaching group of the posted läsår, its name trimmed', async () => {
      // A group a membership file names cuts across home classes by
      // definition; that is what the file exists to say.
      await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [{ groupName: ' Ma71 ', email: 'alma@example.com' }],
        },
        testUser(),
      );

      expect(tx.studentGroup.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { academicYearId: YEAR_ID } }),
      );
      expect(tx.studentGroup.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            schoolId: testUser().schoolId,
            academicYearId: YEAR_ID,
            name: 'Ma71',
            kind: 'TEACHING_GROUP',
            gradeLevel: null,
          },
        }),
      );
    });

    it('reuses one group for many rows instead of creating duplicates', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com' },
        { id: 'aaaaaaa2-0000-4000-8000-000000000002', email: 'nils@example.com' },
      ]);
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 2 });

      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [
            { groupName: 'Ma71', email: 'alma@example.com' },
            { groupName: 'ma71', email: 'nils@example.com' },
          ],
        },
        testUser(),
      );

      expect(report.created).toBe(2);
      expect(tx.studentGroup.create).toHaveBeenCalledTimes(1);
    });

    it('flags an unknown student email and continues with the rest', async () => {
      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [
            { groupName: 'Ma71', email: 'ghost@example.com' },
            { groupName: 'Ma71', email: 'alma@example.com' },
          ],
        },
        testUser(),
      );

      expect(report.created).toBe(1);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('ghost@example.com') },
      ]);
    });

    it('reports skipDuplicates leftovers as skipped — idempotent re-upload', async () => {
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 0 });

      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [{ groupName: 'Ma71', email: 'alma@example.com' }],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 0, skipped: 1, errors: [] });
    });
  });

  // -------------------------------------------------------------------------
  // Adversarial coverage: tenancy, RLS subject, row numbering, failure modes
  // and report arithmetic. Tests below document CURRENT behaviour; the ones
  // below assert the tenant contract shared by every import method: 403
  // stated invariants and exist so any fix must consciously update them.
  // -------------------------------------------------------------------------

  describe('tenant honesty (schoolId only ever from the principal)', () => {

    it('importGroups rejects a school-less principal before any DB call', async () => {
      await expect(
        service.importGroups(
          { academicYearId: YEAR_ID, rows: [{ name: '7A' }] },
          schoolless(),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
      expect(tx.studentGroup.create).not.toHaveBeenCalled();
    });

    it('importMemberships rejects a school-less principal before any DB call', async () => {
      await expect(
        service.importMemberships(
          {
            academicYearId: YEAR_ID,
            rows: [{ groupName: 'Ma71', email: 'alma@example.com' }],
          },
          schoolless(),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(tx.studentGroupMember.createMany).not.toHaveBeenCalled();
    });

    it('importTeachers rejects a school-less principal up front, before any invite', async () => {
      await expect(
        service.importTeachers(
          {
            rows: [
              { firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' },
            ],
          },
          schoolless(),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(users.create).not.toHaveBeenCalled();
    });


    it('importGroups stamps the principal schoolId even when a row smuggles one', async () => {
      arrangeRows(tx.studentGroup.findMany, []);
      arrangeRows(tx.studentGroup.create, {});

      await service.importGroups(
        {
          academicYearId: YEAR_ID,
          // Extra properties survive JSON parsing; whitelist-validation aside,
          // the service itself must never read a tenant id off a row.
          rows: [{ name: '7C', schoolId: 'evil-school' } as never],
        },
        testUser(),
      );

      expect(tx.studentGroup.create).toHaveBeenCalledWith({
        data: {
          schoolId: testUser().schoolId,
          academicYearId: YEAR_ID,
          name: '7C',
          kind: 'CLASS',
          gradeLevel: null,
        },
        select: expect.anything(),
      });
    });

    it('importMemberships stamps every membership and on-the-fly group with the principal schoolId', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com' },
      ]);
      arrangeRows(tx.studentGroup.findMany, []);
      arrangeRows(tx.studentGroup.create, { id: 'g-new' });
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });

      await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [
            {
              groupName: 'Ma71',
              email: 'alma@example.com',
              schoolId: 'evil-school',
            } as never,
          ],
        },
        testUser(),
      );

      expect(tx.studentGroup.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ schoolId: testUser().schoolId }),
        }),
      );
      expect(tx.studentGroupMember.createMany).toHaveBeenCalledWith({
        data: [
          {
            schoolId: testUser().schoolId,
            studentGroupId: 'g-new',
            studentId: STUDENT_ID,
          },
        ],
        skipDuplicates: true,
      });
    });
  });

  describe('RLS wrapper subject', () => {
    it('importStudents hands the caller — not a substitute — to withRls', async () => {
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: '7A' }]);
      const user = testUser();

      await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [
            {
              firstName: 'Alma',
              lastName: 'Berg',
              email: 'alma@example.com',
              className: '7A',
            },
          ],
        },
        user,
      );

      expect(prisma.withRls).toHaveBeenCalledTimes(1);
      expect(prisma.withRls.mock.calls[0][0]).toBe(user);
    });

    it('importGroups runs its whole body under withRls with the caller as subject', async () => {
      arrangeRows(tx.studentGroup.findMany, []);
      arrangeRows(tx.studentGroup.create, {});
      const user = testUser();

      await service.importGroups(
        { academicYearId: YEAR_ID, rows: [{ name: '7B' }] },
        user,
      );

      expect(prisma.withRls).toHaveBeenCalledTimes(1);
      expect(prisma.withRls.mock.calls[0][0]).toBe(user);
    });

    it('importMemberships runs its whole body under withRls with the caller as subject', async () => {
      tx.user.findMany.mockResolvedValue([]);
      arrangeRows(tx.studentGroup.findMany, []);
      const user = testUser();

      await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [{ groupName: 'Ma71', email: 'ghost@example.com' }],
        },
        user,
      );

      expect(prisma.withRls).toHaveBeenCalledTimes(1);
      expect(prisma.withRls.mock.calls[0][0]).toBe(user);
    });

    it('importTeachers never touches prisma directly — each row goes through UsersService with the caller', async () => {
      const user = testUser();

      await service.importTeachers(
        {
          rows: [{ firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' }],
        },
        user,
      );

      // Delegation is the RLS story here: UsersService.create opens its own
      // withRls per row; the import service itself must not bypass it.
      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(users.create.mock.calls[0][1]).toBe(user);
    });
  });

  describe('a file of people is written in batches (E5a), not a transaction for each row', () => {
    const teacher = (n: number) => ({ firstName: `Lärare${n}`, lastName: `Efternamn${n}`, email: `larare${n}@example.com` });
    const teachersFile = (count: number) => ({ rows: Array.from({ length: count }, (_, n) => teacher(n)) });
    /** A database for the batch write: it keeps the ids it was given, and a test says which of them a failed batch wrote. */
    const given: string[] = [];
    const answersWith = (outcomes: (person: UninvitedPerson, index: number) => UninvitedOutcome) => async (people: readonly UninvitedPerson[]) => {
      given.push(...people.map((person) => person.id));
      return people.map(outcomes);
    };

    beforeEach(() => {
      given.length = 0;
    });

    it('writes a file of 1 200 teachers with three calls (500, 500, 200) and not one create for each row', async () => {
      users.createUninvitedMany.mockImplementation(answersWith(() => ({ outcome: 'CREATED' })));

      const report = await service.importTeachers(teachersFile(1200), testUser());

      expect(report).toEqual({ created: 1200, skipped: 0, errors: [] });
      expect(users.createUninvitedMany.mock.calls.map((call) => (call[0] as unknown[]).length)).toEqual([500, 500, 200]);
      expect(users.create).not.toHaveBeenCalled();
    });

    it('gives each person what `create` would: the trimmed names, the address, no class for a teacher, and the caller', async () => {
      const user = testUser();
      await service.importTeachers({ rows: [{ firstName: ' Karin ', lastName: ' Ek ', email: ' karin@example.com ', phone: ' 070-1 ' }, { firstName: 'Bo', lastName: 'Alm', email: 'bo@example.com' }] }, user);

      expect(users.createUninvitedMany).toHaveBeenCalledTimes(1);
      const [people, caller] = users.createUninvitedMany.mock.calls[0] as [UninvitedPerson[], unknown];
      expect(caller).toBe(user);
      expect(people).toEqual([
        { id: expect.stringMatching(/^[0-9a-f-]{36}$/), role: 'TEACHER', firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com', phone: '070-1' },
        { id: expect.stringMatching(/^[0-9a-f-]{36}$/), role: 'TEACHER', firstName: 'Bo', lastName: 'Alm', email: 'bo@example.com', phone: null },
      ]);
      expect(new Set(people.map((person) => person.id)).size).toBe(2);
      expect(people[0]).not.toHaveProperty('studentGroupId');
    });

    it('tells each row what it was told when it was written one at a time: KNOWN is skipped, a refusal an error, and a Conflict is skipped', async () => {
      users.createUninvitedMany.mockImplementation(
        answersWith((_, index) =>
          index === 1 ? { outcome: 'KNOWN' } : index === 2 ? { outcome: 'REFUSED', error: new BadRequestException('Klassen finns inte') } : index === 3 ? { outcome: 'REFUSED', error: new ConflictException('exists') } : { outcome: 'CREATED' },
        ),
      );

      const report = await service.importTeachers(teachersFile(5), testUser());

      expect(report).toEqual({ created: 2, skipped: 2, errors: [{ row: 3, message: 'Klassen finns inte' }] });
    });

    it('puts an error of the write in the place of its row among the errors of the judging, as the report read when each row was written at once (before the callers sort it by line)', async () => {
      users.createUninvitedMany.mockImplementation(
        answersWith((person) => (person.firstName === 'Lärare0' || person.firstName === 'Lärare3' ? { outcome: 'REFUSED', error: new BadRequestException(`nej ${person.firstName}`) } : { outcome: 'CREATED' })),
      );

      // Row 2 and row 5 are refused before anything is written (no address), rows 1 and 4 when it is written. importPeople's own report, not the one a public method sorts.
      const report = await (service as unknown as { importPeople: (rows: unknown[], role: 'TEACHER', user: unknown) => Promise<{ created: number; errors: Array<{ row: number; message: string }> }> }).importPeople(
        [teacher(0), { firstName: 'Utan', lastName: 'Adress', email: '' }, teacher(2), teacher(3), { firstName: 'Också', lastName: 'Utan', email: '' }, teacher(5)],
        'TEACHER',
        testUser(),
      );

      expect(report.errors.map((error) => error.row)).toEqual([1, 2, 4, 5]);
      expect(report.errors[0]).toEqual({ row: 1, message: 'nej Lärare0' });
      expect(report.errors[2]).toEqual({ row: 4, message: 'nej Lärare3' });
      expect(report.created).toBe(2);
    });

    describe('when a batch fails', () => {
      const failing = (written: (id: string) => boolean) => {
        users.createUninvitedMany.mockImplementation(async (people: readonly UninvitedPerson[]) => {
          given.push(...people.map((person) => person.id));
          throw new Error('connection terminated');
        });
        // The read-back of the ids: what a COMMIT whose answer was lost left in the table.
        tx.user.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => args.where.id.in.filter(written).map((id) => ({ id })));
      };

      it('writes the rows one at a time when nothing was written, each with its own answer', async () => {
        failing(() => false);
        users.create.mockResolvedValueOnce({ id: 'a' }).mockRejectedValueOnce(new ServiceUnavailableException('invite down')).mockRejectedValueOnce(new ConflictException('exists')).mockResolvedValueOnce({ id: 'd' });

        const report = await service.importTeachers(teachersFile(4), testUser());

        expect(report).toEqual({ created: 2, skipped: 1, errors: [{ row: 2, message: 'invite down' }] });
        expect(users.create).toHaveBeenCalledTimes(4);
        // With the caller and no invitation, as the whole file was written before, and with the id the batch gave the person: the primary key decides, whenever a COMMIT that was still running ends.
        expect(users.create).toHaveBeenCalledWith(expect.objectContaining({ role: 'TEACHER', email: 'larare0@example.com', sendInvitation: false }), expect.anything(), { id: given[0] });
        expect(users.create.mock.calls.map((call) => (call[2] as { id: string }).id)).toEqual(given);
      });

      it('does not write a person twice when the batch committed and its answer was lost: the ids that are there are created, and create is not called for them', async () => {
        failing(() => true);

        const report = await service.importTeachers(teachersFile(3), testUser());

        expect(report).toEqual({ created: 3, skipped: 0, errors: [] });
        expect(users.create).not.toHaveBeenCalled();
        expect(tx.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: given } } }));
      });

      it('asks for the ids up to three times: a read that fails twice and answers the third time decides, and nobody is written again', async () => {
        failing(() => true);
        const reads: Array<(args: { where: { id: { in: string[] } } }) => Promise<Array<{ id: string }>>> = [
          async () => Promise.reject(new Error('connection terminated')),
          async () => Promise.reject(new Error('connection terminated')),
          async (args) => args.where.id.in.map((id) => ({ id })),
        ];
        tx.user.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => reads.shift()!(args));

        const report = await service.importTeachers(teachersFile(3), testUser());

        expect(report).toEqual({ created: 3, skipped: 0, errors: [] });
        expect(users.create).not.toHaveBeenCalled();
        expect(tx.user.findMany).toHaveBeenCalledTimes(3);
      });

      it('writes only the rest one at a time when some of the batch is there', async () => {
        failing((id) => given.indexOf(id) < 2);

        const report = await service.importTeachers(teachersFile(4), testUser());

        expect(report).toEqual({ created: 4, skipped: 0, errors: [] });
        expect(users.create.mock.calls.map((call) => (call[0] as { email: string }).email)).toEqual(['larare2@example.com', 'larare3@example.com']);
      });

      it('does not lose the answer of a batch that did not fail: only the failing part is written row by row', async () => {
        let calls = 0;
        users.createUninvitedMany.mockImplementation(async (people: readonly UninvitedPerson[]) => {
          calls += 1;
          if (calls === 2) throw new Error('deadlock detected');
          return people.map((): UninvitedOutcome => ({ outcome: 'CREATED' }));
        });

        const report = await service.importTeachers(teachersFile(1100), testUser());

        expect(report.created).toBe(1100);
        expect(users.create).toHaveBeenCalledTimes(500);
      });

      it('writes the whole part row by row when the ids cannot be read back either, and a person who was written is then already registered, never written twice', async () => {
        failing(() => true);
        tx.user.findMany.mockRejectedValue(new Error('connection terminated'));
        users.create.mockRejectedValue(new ConflictException('exists'));

        const report = await service.importTeachers(teachersFile(2), testUser());

        expect(report).toEqual({ created: 0, skipped: 2, errors: [] });
        expect(users.create).toHaveBeenCalledTimes(2);
      });

      /** A school with a pupil with no address and one with an address, a batch that failed, and a read of the ids that answers as `reads` says (call by call). */
      const pupilsAfterAFailedBatch = async (reads: Array<unknown[] | Error>) => {
        failing(() => true);
        tx.user.findMany.mockReset();
        // The first read is the file's own read of the pupils with no address; the rest are the read-backs.
        tx.user.findMany.mockResolvedValueOnce([]);
        for (const read of reads) read instanceof Error ? tx.user.findMany.mockRejectedValueOnce(read) : tx.user.findMany.mockResolvedValueOnce(read);
        arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: '7A' }]);
        return service.importStudents(
          {
            academicYearId: YEAR_ID,
            rows: [
              { firstName: 'Utan', lastName: 'Adress', className: '7A' },
              { firstName: 'Med', lastName: 'Adress', email: 'med@example.com', className: '7A' },
            ],
          },
          testUser(),
        );
      };

      it('writes a pupil with no address again with the id the batch gave, so that a COMMIT that is still running makes it a Conflict and the pupil is created ONCE: the read of the ids that comes after the Conflict says it is there', async () => {
        users.create.mockRejectedValue(new ConflictException('exists'));
        // The read-back right after the failure sees nothing (the COMMIT has not ended); after the Conflict (the write waited for it) both ids are there.
        const report = await pupilsAfterAFailedBatch([[], [{ id: 'x' }], [{ id: 'y' }]]);
        const ids = (users.create.mock.calls as Array<[unknown, unknown, { id: string }]>).map((call) => call[2].id);
        tx.user.findMany.mockReset();

        expect(users.create).toHaveBeenCalledTimes(2);
        expect(new Set(ids).size).toBe(2);
        expect(ids).toEqual(given);
        expect(report.errors).toEqual([]);
      });

      it('says a Conflict whose id is not there after it is a school that already held the key, and is skipped as before', async () => {
        users.create.mockRejectedValue(new ConflictException('exists'));
        const report = await pupilsAfterAFailedBatch([[], [], []]);

        expect(report.created).toBe(0);
        expect(report.skipped).toBe(2);
        expect(report.errors).toEqual([]);
      });

      it('writes a pupil with no address again when the ids cannot be read back, and a Conflict is then its own batch (no address, no other key), while an address that is held is a skip', async () => {
        const down = new Error('connection terminated');
        users.create.mockRejectedValue(new ConflictException('exists'));
        const report = await pupilsAfterAFailedBatch([down, down, down, down, down, down, down, down]);

        expect(users.create).toHaveBeenCalledTimes(2);
        expect(report.created).toBe(1);
        expect(report.skipped).toBe(1);
        expect(report.errors).toEqual([]);
      });

      it('says it is not known whether a pupil with no address was saved only when the ids cannot be read back and the write fails for another reason than a Conflict', async () => {
        const warn = jest.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
        const down = new Error('connection terminated');
        users.create.mockRejectedValue(down);
        const report = await pupilsAfterAFailedBatch([down, down, down]);

        expect(report.created).toBe(0);
        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('okänt om raden sparades') },
          // The driver's own words do not reach the school (g433-L-1): the plain sentence does.
          { row: 2, message: 'Raden kunde inte importeras.' },
        ]);
        // The log says "unreadable" of the row that was not known (our own sentence, no error to name), and the class of the error of the other; no person in either (g677 L-1).
        const logged = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('CSV import row failed'));
        expect(logged).toEqual(['CSV import row failed [role=STUDENT, row=1, unreadable]', 'CSV import row failed [role=STUDENT, row=2, Error]']);
        warn.mockRestore();
      });

      it('tells a row the database refused by a plain sentence, and logs its class and code: no message, no path, no person (g433-L-1, g601-L-1)', async () => {
        const warn = jest.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
        // What Prisma says of a refusal by a trigger: the frame of the call, a path in the image, and the values it was given.
        const raw = new Prisma.PrismaClientKnownRequestError(
          'Invalid `prisma.user.create()` invocation in\n/app/dist/src/users/users.service.js:812:44\n\n  data: { email: "alma.berg@skola.example", firstName: "Alma" }\n\nRaw query failed. Code: `CL422`.',
          { code: 'P2010', clientVersion: 'test' },
        );
        users.create.mockRejectedValue(raw);
        // The ids can be read back (nothing is there), so each pupil is written again by itself and the database refuses each with `raw`.
        const report = await pupilsAfterAFailedBatch([[], [], []]);

        expect(report.errors).toHaveLength(2);
        for (const error of report.errors) {
          expect(error.message).toBe('Raden kunde inte importeras.');
          expect(error.message).not.toMatch(/prisma|invocation|\/app\/|skola\.example|Alma/i);
        }
        const logged = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('CSV import row failed'));
        expect(logged.length).toBeGreaterThan(0);
        for (const line of logged) {
          expect(line).toMatch(/^CSV import row failed \[role=STUDENT, row=\d+, PrismaClientKnownRequestError P2010\]$/);
        }
        warn.mockRestore();
      });

      it('says that a batch failed with the number of rows and the kind of the error, and no person', async () => {
        const warn = jest.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
        failing(() => false);

        await service.importTeachers(teachersFile(2), testUser());

        const said = warn.mock.calls.map((call) => String(call[0])).find((line) => line.startsWith('CSV import batch failed'));
        expect(said).toBe('CSV import batch failed, written row by row [rows=2, error=Error]');
        warn.mockRestore();
      });
    });
  });

  describe('importStudents: row numbering and the single class fetch', () => {
    beforeEach(() => {
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: '7A' }]);
    });

    it('keeps ORIGINAL file row numbers when unresolved rows were filtered out before importPeople', async () => {
      // Rows 1 and 3 have unknown classes and are filtered out before
      // importPeople runs. Row 4 (the SECOND surviving row) then fails.
      // Renumbering-after-filtering would report it as row 2.
      users.create
        .mockResolvedValueOnce({ id: 'u-row2' })
        .mockRejectedValueOnce(new ServiceUnavailableException('invite down'))
        .mockResolvedValueOnce({ id: 'u-row5' });

      const report = await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [
            { firstName: 'A', lastName: 'A', email: 'a@example.com', className: '7X' },
            { firstName: 'B', lastName: 'B', email: 'b@example.com', className: '7A' },
            { firstName: 'C', lastName: 'C', email: 'c@example.com', className: '7Y' },
            { firstName: 'D', lastName: 'D', email: 'd@example.com', className: '7A' },
            { firstName: 'E', lastName: 'E', email: 'e@example.com', className: '7A' },
          ],
        },
        testUser(),
      );

      expect(report.created).toBe(2);
      expect(report.skipped).toBe(0);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('"7X"') },
        { row: 3, message: expect.stringContaining('"7Y"') },
        { row: 4, message: expect.stringContaining('invite down') },
      ]);
    });

    it('fetches the class map ONCE for the whole file, not per row', async () => {
      await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [
            { firstName: 'A', lastName: 'A', email: 'a@example.com', className: '7A' },
            { firstName: 'B', lastName: 'B', email: 'b@example.com', className: '7A' },
            { firstName: 'C', lastName: 'C', email: 'c@example.com', className: '7a' },
          ],
        },
        testUser(),
      );

      expect(tx.studentGroup.findMany).toHaveBeenCalledTimes(1);
      expect(tx.studentGroup.findMany).toHaveBeenCalledWith({
        where: { academicYearId: YEAR_ID },
        select: { id: true, name: true },
      });
      expect(prisma.withRls).toHaveBeenCalledTimes(1);
    });

    it('a row with BOTH a duplicated email and an unknown class gets exactly one report entry — the class error wins', async () => {
      const report = await service.importStudents(
        {
          academicYearId: YEAR_ID,
          rows: [
            {
              firstName: 'Alma',
              lastName: 'Berg',
              email: 'alma@example.com',
              className: '7A',
            },
            {
              // Same email (case-varied) AND an unknown class: the row is
              // filtered out as unresolved before duplicate detection ever
              // sees it, so it lands in errors — not in skipped — and only once.
              firstName: 'Alma',
              lastName: 'Berg',
              email: 'ALMA@example.com',
              className: '7X',
            },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({
        created: 1,
        skipped: 0,
        errors: [{ row: 2, message: expect.stringContaining('"7X"') }],
      });
      expect(users.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('importPeople failure handling (via importTeachers)', () => {
    it('a non-Error rejection from UsersService is reported with the fallback message, not thrown', async () => {
      users.create
        .mockRejectedValueOnce('kaboom — a bare string, not an Error')
        .mockResolvedValueOnce({ id: 'ok' });

      const report = await service.importTeachers(
        {
          rows: [
            { firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' },
            { firstName: 'Bo', lastName: 'Alm', email: 'bo@example.com' },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({
        created: 1,
        skipped: 0,
        errors: [{ row: 1, message: 'Raden kunde inte importeras.' }],
      });
      // The run continued past the poisoned row.
      expect(users.create).toHaveBeenCalledTimes(2);
    });

    it('a ConflictException after several successes keeps the earlier creates counted', async () => {
      users.create
        .mockResolvedValueOnce({ id: 'u1' })
        .mockResolvedValueOnce({ id: 'u2' })
        .mockRejectedValueOnce(new ConflictException('exists'));

      const report = await service.importTeachers(
        {
          rows: [
            { firstName: 'A', lastName: 'A', email: 'a@example.com' },
            { firstName: 'B', lastName: 'B', email: 'b@example.com' },
            { firstName: 'C', lastName: 'C', email: 'c@example.com' },
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 2, skipped: 1, errors: [] });
    });
  });

  describe('importGroups: name collapsing', () => {
    it('names differing only by surrounding whitespace collapse to a single trimmed create', async () => {
      arrangeRows(tx.studentGroup.findMany, []);
      arrangeRows(tx.studentGroup.create, {});

      const report = await service.importGroups(
        {
          academicYearId: YEAR_ID,
          rows: [{ name: '  7B ' }, { name: '7B' }],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 1, errors: [] });
      expect(tx.studentGroup.create).toHaveBeenCalledTimes(1);
      expect(tx.studentGroup.create).toHaveBeenCalledWith({
        data: {
          schoolId: testUser().schoolId,
          academicYearId: YEAR_ID,
          name: '7B', // trimmed before persisting
          kind: 'CLASS',
          gradeLevel: null,
        },
        select: expect.anything(),
      });
    });
  });

  describe('importMemberships: a half of a class (Halvklasser)', () => {
    const HALF_1 = '7a000001-0000-4000-8000-000000000001';
    const HALF_2 = '7a000002-0000-4000-8000-000000000002';
    const BO = 'aaaaaaa2-0000-4000-8000-000000000002';
    const EVA = 'aaaaaaa3-0000-4000-8000-000000000003';
    const CLASS_7B = '77777777-7777-4777-8777-777777777777';
    const arrangeHalves = (placed: { studentId: string; studentGroupId: string; halfOfId: string }[] = []) => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com', studentGroupId: GROUP_7A },
        { id: BO, email: 'bo@example.com', studentGroupId: GROUP_7A },
        { id: EVA, email: 'eva@example.com', studentGroupId: CLASS_7B },
      ]);
      arrangeRows(tx.studentGroup.findMany, [
        { id: GROUP_7A, name: '7A', halfOfId: null, predecessorId: null },
        { id: CLASS_7B, name: '7B', halfOfId: null, predecessorId: null },
        { id: HALF_1, name: '7A:1', halfOfId: GROUP_7A, predecessorId: null },
        { id: HALF_2, name: '7A:2', halfOfId: GROUP_7A, predecessorId: null },
      ]);
      tx.studentGroupMember.findMany.mockResolvedValue(placed);
      tx.studentGroupMember.createMany.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
    };
    const rows = (...pairs: [string, string][]) => ({
      academicYearId: YEAR_ID,
      rows: pairs.map(([groupName, email]) => ({ groupName, email })),
    });

    it('places the class’s pupils, and says by row who is of another class or in the other half already', async () => {
      arrangeHalves([{ studentId: BO, studentGroupId: HALF_2, halfOfId: GROUP_7A }]);

      const report = await service.importMemberships(
        rows(
          ['7A:1', 'alma@example.com'],
          ['7A:2', 'alma@example.com'],
          ['7A:1', 'bo@example.com'],
          ['7A:1', 'eva@example.com'],
        ),
        testUser(),
      );

      expect(report.errors).toEqual([
        { row: 2, message: 'Eleven med e-postadressen "alma@example.com" är redan placerad i 7A:1.' },
        { row: 3, message: 'Eleven med e-postadressen "bo@example.com" är redan placerad i 7A:2.' },
        { row: 4, message: 'Eleven med e-postadressen "eva@example.com" går inte i 7A och kan inte placeras i 7A:1.' },
      ]);
      expect(tx.studentGroupMember.createMany).toHaveBeenCalledWith({
        data: [{ schoolId: testUser().schoolId, studentGroupId: HALF_1, studentId: STUDENT_ID }],
        skipDuplicates: true,
      });
      expect(tx.studentGroupMember.findMany).toHaveBeenCalledWith({
        where: { studentId: { in: [STUDENT_ID, BO, EVA] }, halfOfId: { not: null } },
        select: { studentId: true, studentGroupId: true, halfOfId: true },
      });
    });

    it('asks nothing of placements in a year with no halves', async () => {
      tx.user.findMany.mockResolvedValue([{ id: STUDENT_ID, email: 'alma@example.com', studentGroupId: GROUP_7A }]);
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: 'Ma71', halfOfId: null, predecessorId: null }]);
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });

      await service.importMemberships(rows(['Ma71', 'alma@example.com']), testUser());

      expect(tx.studentGroupMember.findMany).not.toHaveBeenCalled();
    });

    describe('the school’s people lock, shared, and the pupils in id order (src/common/lock-order.ts)', () => {
      const PEOPLE_LOCK = 'SELECT pg_advisory_xact_lock_shared(hashtextextended(?, 0))';
      const HOLD_PUPILS = 'SELECT 1 FROM "Users" WHERE "id" = ANY(?::uuid[]) ORDER BY "id" FOR SHARE';
      /** The pupil holds sent with $queryRaw, in order. */
      const pupilHolds = () => tx.$queryRaw.mock.calls.filter((call) => /FOR SHARE/.test(rawSql(call)));
      const turns = async () => {
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
      };

      it('takes the lock first, before it reads a pupil or a group', async () => {
        arrangeHalves();

        await service.importMemberships(rows(['7A:1', 'alma@example.com']), testUser());

        const [first] = tx.$executeRaw.mock.calls;
        expect(rawSql(first)).toBe(PEOPLE_LOCK);
        expect((first[0] as { values: unknown[] }).values).toEqual([`Users:${testUser().schoolId}`]);
        expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.user.findMany.mock.invocationCallOrder[0]);
        expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.studentGroup.findMany.mock.invocationCallOrder[0]);
      });

      it('waits for the lock to be granted before it reads anything', async () => {
        arrangeHalves();
        let grant!: () => void;
        tx.$executeRaw.mockImplementationOnce(() => new Promise((resolve) => (grant = () => resolve(0))));

        const running = service.importMemberships(rows(['7A:1', 'alma@example.com']), testUser());
        await turns();
        expect(tx.user.findMany).not.toHaveBeenCalled();
        grant();
        await running;

        expect(tx.user.findMany).toHaveBeenCalled();
      });

      it('takes it for a file that names no one it can place, too', async () => {
        await service.importMemberships(rows(['Ma71', 'ghost@example.com']), testUser());

        expect(rawSql(tx.$executeRaw.mock.calls[0])).toBe(PEOPLE_LOCK);
        expect(tx.studentGroupMember.createMany).not.toHaveBeenCalled();
      });

      it('holds the pupils placed in a half FOR SHARE, once, in id order whatever the order of the file, before the members are inserted', async () => {
        arrangeHalves();

        await service.importMemberships(
          rows(['7A:1', 'bo@example.com'], ['7A:2', 'alma@example.com'], ['7A:1', 'eva@example.com']),
          testUser(),
        );

        // Eva is of another class: she is told so by row, and not held.
        expect(pupilHolds().map((call) => [rawSql(call), call.slice(1)])).toEqual([[HOLD_PUPILS, [[STUDENT_ID, BO]]]]);
        const [hold] = tx.$queryRaw.mock.invocationCallOrder.filter((_, index) => /FOR SHARE/.test(rawSql(tx.$queryRaw.mock.calls[index])));
        expect(hold).toBeLessThan(tx.studentGroupMember.createMany.mock.invocationCallOrder[0]);
      });

      it('holds no pupil of a group that is no half: the member trigger does not wake', async () => {
        tx.user.findMany.mockResolvedValue([{ id: STUDENT_ID, email: 'alma@example.com', studentGroupId: GROUP_7A }]);
        arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: 'Ma71', halfOfId: null, predecessorId: null }]);
        tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });

        await service.importMemberships(rows(['Ma71', 'alma@example.com']), testUser());

        expect(tx.studentGroupMember.createMany).toHaveBeenCalledTimes(1);
        expect(pupilHolds()).toEqual([]);
      });
    });
  });

  describe('importMemberships: matching and side effects', () => {
    it('matches a row email in UPPER case against a lower-case stored student', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com' },
      ]);
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: 'Ma71' }]);
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });

      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [{ groupName: 'Ma71', email: 'ALMA@EXAMPLE.COM' }],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
      // The needle sent to the DB is lower-cased, deduplicated and matched
      // case-insensitively at the query itself.
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: {
          role: 'STUDENT',
          isActive: true,
          email: expect.objectContaining({
            in: ['alma@example.com'],
            mode: 'insensitive',
          }),
        },
        // The class too, for a row placing the pupil in a half (Halvklasser).
        select: { id: true, email: true, studentGroupId: true },
      });
    });

    it('matches emails case-insensitively both in memory AND at the SQL filter', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'ALMA@EXAMPLE.COM' },
      ]);
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: 'Ma71' }]);
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });

      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [{ groupName: 'Ma71', email: 'alma@example.com' }],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
      // The query itself must be case-insensitive; the in-memory map cannot
      // compensate for a case-sensitive SQL gate against real data.
      const where = tx.user.findMany.mock.calls[0][0].where;
      expect(where.email).toMatchObject({
        in: ['alma@example.com'],
        mode: 'insensitive',
      });
    });

    it('a row whose student is missing does NOT create its group as a side effect', async () => {
      tx.user.findMany.mockResolvedValue([]);
      arrangeRows(tx.studentGroup.findMany, []);

      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [{ groupName: 'Ma99', email: 'ghost@example.com' }],
        },
        testUser(),
      );

      expect(report).toEqual({
        created: 0,
        skipped: 0,
        errors: [{ row: 1, message: expect.stringContaining('ghost@example.com') }],
      });
      expect(tx.studentGroup.create).not.toHaveBeenCalled();
      expect(tx.studentGroupMember.createMany).not.toHaveBeenCalled();
    });

    it('the group IS created when another valid row names it — the valid row, not the failed one, triggers the create', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com' },
      ]);
      arrangeRows(tx.studentGroup.findMany, []);
      arrangeRows(tx.studentGroup.create, { id: 'g-new' });
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });

      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [
            { groupName: 'Ma99', email: 'ghost@example.com' }, // fails first…
            { groupName: 'Ma99', email: 'alma@example.com' }, // …then this creates Ma99
          ],
        },
        testUser(),
      );

      expect(report).toEqual({
        created: 1,
        skipped: 0,
        errors: [{ row: 1, message: expect.stringContaining('ghost@example.com') }],
      });
      expect(tx.studentGroup.create).toHaveBeenCalledTimes(1);
      // Only the resolved student became a member.
      expect(tx.studentGroupMember.createMany).toHaveBeenCalledWith({
        data: [
          {
            schoolId: testUser().schoolId,
            studentGroupId: 'g-new',
            studentId: STUDENT_ID,
          },
        ],
        skipDuplicates: true,
      });
    });

    it('created + skipped follows the createMany count when skipDuplicates collapses in-file duplicates', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com' },
      ]);
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: 'Ma71' }]);
      // Two identical (group, student) pairs reach createMany; the second is
      // dropped by skipDuplicates, so the DB reports count 1.
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 1 });

      const report = await service.importMemberships(
        {
          academicYearId: YEAR_ID,
          rows: [
            { groupName: 'Ma71', email: 'alma@example.com' },
            { groupName: 'ma71', email: 'ALMA@example.com' }, // same pair, case-varied
          ],
        },
        testUser(),
      );

      expect(tx.studentGroupMember.createMany.mock.calls[0][0].data).toHaveLength(2);
      expect(report).toEqual({ created: 1, skipped: 1, errors: [] });
    });
  });

  describe('report arithmetic: created + skipped + errors accounts for every input row', () => {
    it('importTeachers on a mixed fixture (success, conflict, non-Error failure, in-file duplicate)', async () => {
      users.create
        .mockResolvedValueOnce({ id: 'u1' })
        .mockRejectedValueOnce(new ConflictException('exists'))
        .mockRejectedValueOnce('not-an-error');

      const rows = [
        { firstName: 'A', lastName: 'A', email: 'a@example.com' },
        { firstName: 'B', lastName: 'B', email: 'b@example.com' },
        { firstName: 'C', lastName: 'C', email: 'c@example.com' },
        { firstName: 'A2', lastName: 'A2', email: 'A@example.com' }, // dup of row 1
      ];
      const report = await service.importTeachers({ rows }, testUser());

      expect(report.created).toBe(1);
      expect(report.skipped).toBe(2);
      expect(report.errors).toEqual([
        { row: 3, message: 'Raden kunde inte importeras.' },
      ]);
      expect(report.created + report.skipped + report.errors.length).toBe(rows.length);
    });

    it('importStudents on a mixed fixture (unknown class, success, conflict)', async () => {
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: '7A' }]);
      users.create
        .mockResolvedValueOnce({ id: 'u1' })
        .mockRejectedValueOnce(new ConflictException('exists'));

      const rows = [
        { firstName: 'A', lastName: 'A', email: 'a@example.com', className: '9Z' },
        { firstName: 'B', lastName: 'B', email: 'b@example.com', className: '7A' },
        { firstName: 'C', lastName: 'C', email: 'c@example.com', className: '7A' },
      ];
      const report = await service.importStudents(
        { academicYearId: YEAR_ID, rows },
        testUser(),
      );

      expect(report.created).toBe(1);
      expect(report.skipped).toBe(1);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('"9Z"') },
      ]);
      expect(report.created + report.skipped + report.errors.length).toBe(rows.length);
    });

    it('importGroups on a mixed fixture (existing, new, duplicate, whitespace duplicate)', async () => {
      arrangeRows(tx.studentGroup.findMany, [{ name: '7A' }]);
      arrangeRows(tx.studentGroup.create, {});

      const rows = [
        { name: '7a' }, // exists
        { name: '7B' }, // new
        { name: '7B' }, // in-file duplicate
        { name: ' 7b ' }, // whitespace/case duplicate
      ];
      const report = await service.importGroups(
        { academicYearId: YEAR_ID, rows },
        testUser(),
      );

      expect(report).toEqual({ created: 1, skipped: 3, errors: [] });
      expect(report.created + report.skipped + report.errors.length).toBe(rows.length);
    });

    it('importMemberships on a mixed fixture (missing student, new pair, duplicate pair, second student)', async () => {
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, email: 'alma@example.com' },
        { id: 'aaaaaaa2-0000-4000-8000-000000000002', email: 'nils@example.com' },
      ]);
      arrangeRows(tx.studentGroup.findMany, []);
      arrangeRows(tx.studentGroup.create, { id: 'g-new' });
      // 3 pairs reach createMany; one is an exact duplicate → DB creates 2.
      tx.studentGroupMember.createMany.mockResolvedValue({ count: 2 });

      const rows = [
        { groupName: 'Ma71', email: 'ghost@example.com' }, // error
        { groupName: 'Ma71', email: 'alma@example.com' }, // created
        { groupName: 'ma71', email: 'ALMA@EXAMPLE.COM' }, // duplicate pair → skipped
        { groupName: 'Ma71', email: 'nils@example.com' }, // created
      ];
      const report = await service.importMemberships(
        { academicYearId: YEAR_ID, rows },
        testUser(),
      );

      expect(report.created).toBe(2);
      expect(report.skipped).toBe(1);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('ghost@example.com') },
      ]);
      expect(report.created + report.skipped + report.errors.length).toBe(rows.length);

      // The email needles were deduplicated before the query.
      expect(
        tx.user.findMany.mock.calls[0][0].where.email.in,
      ).toEqual(['ghost@example.com', 'alma@example.com', 'nils@example.com']);
      // One group create serves all four rows.
      expect(tx.studentGroup.create).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * The timplan import — the only kind that updates rather than only creating.
   * Everything below is about the two halves of that: resolving a human-written
   * row against the school's own catalogue, and deciding whether the row is new,
   * changed, or already exactly what is stored.
   */
  describe('importTeachers with a post in the file', () => {
    const KARIN = 'ccccccc1-0000-4000-8000-000000000001';
    const BO = 'ccccccc2-0000-4000-8000-000000000002';
    const ACTIVE_YEAR = { id: YEAR_ID, name: '2026/2027' };

    const row = (overrides: Partial<ImportTeacherRowDto> = {}): ImportTeacherRowDto => ({
      firstName: 'Karin',
      lastName: 'Ek',
      email: 'karin@example.com',
      employmentPercent: 80,
      ...overrides,
    });

    /**
     * The staff the school already has, by email. The first read (before the
     * people half) sees exactly these; the second read, per post, also finds
     * whoever the people half has just created, as the table would. A test
     * about an address that is NOT staff pins findFirst to null itself.
     */
    const staff = (people: { id: string; email: string }[]) => {
      tx.user.findMany.mockResolvedValue(people);
      tx.user.findFirst.mockImplementation((query: { where: { email: { equals: string } } }) =>
        Promise.resolve(
          people.find((person) => person.email === query.where.email.equals) ?? {
            id: `created:${query.where.email.equals}`,
          },
        ),
      );
    };

    beforeEach(() => {
      tx.academicYear.findFirst.mockResolvedValue(ACTIVE_YEAR);
      tx.teacherEmployment.findMany.mockResolvedValue([]);
      tx.teacherEmployment.findUnique.mockResolvedValue(null);
      tx.teacherEmployment.create.mockResolvedValue({});
      tx.teacherEmployment.update.mockResolvedValue({});
      staff([]);
    });

    it('leaves a three-column file exactly as it was: no year read, no post written, no updated count', async () => {
      const report = await service.importTeachers(
        { rows: [{ firstName: 'Karin', lastName: 'Ek', email: 'karin@example.com' }] },
        testUser(),
      );
      expect(report).toEqual({ created: 1, skipped: 0, errors: [] });
      expect(tx.academicYear.findFirst).not.toHaveBeenCalled();
      expect(tx.teacherEmployment.create).not.toHaveBeenCalled();
    });

    it('creates the person and their post for the active year, defaults filled in', async () => {
      // Created by the people half, so the second read finds them.
      tx.user.findFirst.mockResolvedValue({ id: KARIN });

      const report = await service.importTeachers(
        { rows: [row({ signature: ' KE ', reductionPercent: 20 })] },
        testUser(),
      );

      expect(report).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] });
      expect(tx.academicYear.findFirst).toHaveBeenCalledWith({
        where: { isActive: true },
        select: { id: true, name: true },
      });
      expect(tx.teacherEmployment.create).toHaveBeenCalledWith({
        data: {
          schoolId: testUser().schoolId,
          userId: KARIN,
          academicYearId: YEAR_ID,
          employmentPercent: 80,
          reductionPercent: 20,
          contractKind: 'FERIE',
          signature: 'KE',
        },
      });
    });

    it('moves an existing person from skipped to updated when the file changes their post', async () => {
      staff([{ id: KARIN, email: 'karin@example.com' }]);
      users.create.mockRejectedValue(new ConflictException('exists'));
      tx.teacherEmployment.findUnique.mockResolvedValue({
        employmentPercent: new Prisma.Decimal('100.000'),
        reductionPercent: new Prisma.Decimal('0.000'),
        contractKind: 'FERIE',
        signature: 'KE',
      });

      const report = await service.importTeachers({ rows: [row({ signature: 'KE' })] }, testUser());

      expect(report).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] });
      expect(tx.teacherEmployment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { employmentPercent: 80, reductionPercent: 0, contractKind: 'FERIE', signature: 'KE' },
        }),
      );
    });

    it('keeps an existing person skipped when the file states the post as it already is', async () => {
      staff([{ id: KARIN, email: 'karin@example.com' }]);
      users.create.mockRejectedValue(new ConflictException('exists'));
      tx.teacherEmployment.findUnique.mockResolvedValue({
        employmentPercent: new Prisma.Decimal('80.000'),
        reductionPercent: new Prisma.Decimal('0.000'),
        contractKind: 'FERIE',
        signature: null,
      });

      const report = await service.importTeachers({ rows: [row()] }, testUser());

      expect(report).toEqual({ created: 0, updated: 0, skipped: 1, errors: [] });
      expect(tx.teacherEmployment.update).not.toHaveBeenCalled();
      expect(tx.teacherEmployment.create).not.toHaveBeenCalled();
    });

    it('writes the post for an existing person with none, counting the row as updated', async () => {
      staff([{ id: KARIN, email: 'karin@example.com' }]);
      users.create.mockRejectedValue(new ConflictException('exists'));

      const report = await service.importTeachers({ rows: [row()] }, testUser());

      expect(report).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] });
      expect(tx.teacherEmployment.create).toHaveBeenCalled();
    });

    it('refuses a nedsättning outside the post before creating the person', async () => {
      const report = await service.importTeachers(
        { rows: [row({ reductionPercent: 90 }), row({ email: 'bo@example.com' })] },
        testUser(),
      );

      expect(report.errors).toEqual([{ row: 1, message: expect.stringMatching(/90 %.*80 %/) }]);
      expect(report.created).toBe(1);
      expect(users.create).toHaveBeenCalledTimes(1);
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'bo@example.com' }),
        expect.anything(),
      );
    });

    it('refuses a signature or an avtalsform with no tjänstgöringsgrad', async () => {
      const report = await service.importTeachers(
        { rows: [row({ employmentPercent: null, signature: 'KE' })] },
        testUser(),
      );
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('ingen tjänstgöringsgrad') },
      ]);
      expect(users.create).not.toHaveBeenCalled();
    });

    it('refuses every post row when no year is active, and imports the plain rows', async () => {
      tx.academicYear.findFirst.mockResolvedValue(null);

      const report = await service.importTeachers(
        {
          rows: [
            row(),
            { firstName: 'Bo', lastName: 'Alm', email: 'bo@example.com' },
          ],
        },
        testUser(),
      );

      expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('Inget läsår är aktivt') }]);
      expect(report.created).toBe(1);
      expect(tx.teacherEmployment.create).not.toHaveBeenCalled();
    });

    it('refuses a signature another teacher holds this year, and one repeated in the file for someone else', async () => {
      staff([{ id: BO, email: 'bo@example.com' }]);
      tx.teacherEmployment.findMany.mockResolvedValue([{ userId: BO, signature: 'XY' }]);

      const report = await service.importTeachers(
        {
          rows: [
            row({ signature: 'XY' }), // Bo's
            row({ email: 'cilla@example.com', signature: 'ZZ' }),
            row({ email: 'dan@example.com', signature: 'ZZ' }), // Cilla's, two rows up
            row({ email: 'bo@example.com', firstName: 'Bo', signature: 'XY' }), // Bo keeping his own
          ],
        },
        testUser(),
      );

      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('"XY" används redan av en annan lärare läsåret 2026/2027') },
        { row: 3, message: expect.stringContaining('står redan på rad 2') },
      ]);
      expect(users.create).toHaveBeenCalledTimes(2);
      expect(report.created + report.skipped + (report.updated ?? 0) + report.errors.length).toBe(4);
    });

    it('reports a race on the signature index on the row, with the person standing', async () => {
      tx.user.findFirst.mockResolvedValue({ id: KARIN });
      tx.teacherEmployment.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: Prisma.prismaVersion.client,
        }),
      );

      const report = await service.importTeachers({ rows: [row({ signature: 'KE' })] }, testUser());

      expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('"KE" används redan') }]);
      expect(report.created).toBe(0);
      expect(report.created + report.skipped + (report.updated ?? 0) + report.errors.length).toBe(1);
    });

    it('tells a post the database refused (and not by a duplicate signature) by our own sentence: no message, path, query or value of Prisma’s (g433-L-1, g676-677 M-1)', async () => {
      tx.user.findFirst.mockResolvedValue({ id: KARIN });
      tx.teacherEmployment.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Invalid `prisma.teacherEmployment.create()` invocation in\n/app/dist/src/import/import.service.js:664:30\n\n  data: { signature: "KE", note: "karin@example.com" }\n\nRaw query failed. Code: `CL422`.',
          { code: 'P2010', clientVersion: Prisma.prismaVersion.client },
        ),
      );

      const report = await service.importTeachers({ rows: [row({ signature: 'KE' })] }, testUser());

      expect(report.errors).toEqual([{ row: 1, message: 'Tjänsten kunde inte sparas. Kontrollera uppgifterna i raden och läs in den igen.' }]);
      expect(report.errors[0]!.message).not.toMatch(/prisma|invocation|\/app\/|karin@example|CL422/i);
    });

    it('refuses a post for an address that is a pupil’s', async () => {
      // The people half skipped the row as a conflict; the staff read finds
      // no teacher or admin behind the address.
      users.create.mockRejectedValue(new ConflictException('exists'));
      tx.user.findFirst.mockResolvedValue(null);

      const report = await service.importTeachers({ rows: [row()] }, testUser());

      expect(report).toEqual({
        created: 0,
        updated: 0,
        skipped: 0,
        errors: [{ row: 1, message: expect.stringContaining('tillhör ingen lärare') }],
      });
    });

    it('writes the post once for an email duplicated in the file', async () => {
      tx.user.findFirst.mockResolvedValue({ id: KARIN });

      const report = await service.importTeachers(
        { rows: [row(), row({ email: 'KARIN@example.com', employmentPercent: 50 })] },
        testUser(),
      );

      expect(report).toEqual({ created: 1, updated: 0, skipped: 1, errors: [] });
      expect(tx.teacherEmployment.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('importTimplan', () => {
    const PLAN = 'abababab-0000-4000-8000-000000000001';
    const SUBJ_MA = 'bbbbbbb1-0000-4000-8000-000000000001';
    const SUBJ_SV = 'bbbbbbb2-0000-4000-8000-000000000002';
    const draft = { id: PLAN, name: 'Grundskolan 2024', status: 'DRAFT' };

    const row = (overrides: Record<string, unknown> = {}) => ({
      subject: 'MA',
      gradeLevel: 4,
      minutesPerWeek: 180,
      ...overrides,
    });

    beforeEach(() => {
      arrangeRows(tx.localTimplan.findUnique, draft);
      tx.localTimplan.update.mockResolvedValue({});
      arrangeRows(tx.subject.findMany, [
        { id: SUBJ_MA, name: 'Matematik', code: 'MA' },
        { id: SUBJ_SV, name: 'Svenska', code: 'SV' },
      ]);
      arrangeRows(tx.localTimplanEntry.findMany, [
        { id: 'e-ma-4', subjectId: SUBJ_MA, gradeLevel: 4, minutesPerWeek: 180, note: 'skolans val' },
        { id: 'e-sv-4', subjectId: SUBJ_SV, gradeLevel: 4, minutesPerWeek: 240, note: null },
      ]);
      tx.localTimplanEntry.create.mockResolvedValue({});
      tx.localTimplanEntry.update.mockResolvedValue({});
    });

    it('creates a new cell, updates a changed one and skips one stated as stored', async () => {
      const report = await service.importTimplan(
        {
          localTimplanId: PLAN,
          rows: [
            row(),
            row({ subject: 'Svenska', minutesPerWeek: 200 }),
            row({ subject: 'matematik', gradeLevel: 0, minutesPerWeek: 60 }),
          ],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 1, updated: 1, skipped: 1, errors: [] });
      expect(tx.localTimplanEntry.create).toHaveBeenCalledWith({
        data: {
          schoolId: testUser().schoolId,
          localTimplanId: PLAN,
          subjectId: SUBJ_MA,
          gradeLevel: 0,
          minutesPerWeek: 60,
          note: null,
        },
      });
      // No note column in the file: the stored notes are left alone.
      expect(tx.localTimplanEntry.update).toHaveBeenCalledWith({
        where: { id: 'e-sv-4' },
        data: { minutesPerWeek: 200 },
      });
    });

    it('refuses a file that would grow the plan past the 400 cells the grid can save, and writes nothing', async () => {
      // An import only adds and updates, so two files of 300 and 150 cells
      // left a draft of 450 that PUT /entries (max 400) could never save again.
      const stored = Array.from({ length: 399 }, (_, i) => ({
        id: `e-${i}`,
        subjectId: `stored-${i}`,
        gradeLevel: 4,
        minutesPerWeek: 60,
        note: null,
      }));
      arrangeRows(tx.localTimplanEntry.findMany, stored);

      const error = await service
        .importTimplan(
          {
            localTimplanId: PLAN,
            rows: [row({ gradeLevel: 1 }), row({ gradeLevel: 2 })],
          },
          testUser(),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).message).toContain('401');
      expect(tx.localTimplanEntry.create).not.toHaveBeenCalled();
      expect(tx.localTimplanEntry.update).not.toHaveBeenCalled();

      // Updating a stored cell adds none, so a file at the cap still goes in.
      arrangeRows(tx.localTimplanEntry.findMany, [
        ...stored,
        { id: 'e-ma-4', subjectId: SUBJ_MA, gradeLevel: 4, minutesPerWeek: 180, note: null },
      ]);
      await expect(
        service.importTimplan({ localTimplanId: PLAN, rows: [row({ minutesPerWeek: 200 })] }, testUser()),
      ).resolves.toMatchObject({ created: 0, updated: 1 });
    });

    it('is idempotent: the same file uploaded twice reports nothing created or updated', async () => {
      const file = { localTimplanId: PLAN, rows: [row(), row({ subject: 'SV', minutesPerWeek: 240 })] };

      await expect(service.importTimplan(file, testUser())).resolves.toEqual({
        created: 0,
        updated: 0,
        skipped: 2,
        errors: [],
      });
      expect(tx.localTimplanEntry.create).not.toHaveBeenCalled();
      expect(tx.localTimplanEntry.update).not.toHaveBeenCalled();
    });

    it('writes the note only from a file that has the column, an empty cell clearing it', async () => {
      const report = await service.importTimplan(
        {
          localTimplanId: PLAN,
          columns: ['subject', 'gradeLevel', 'minutesPerWeek', 'note'],
          rows: [row({ note: '  ' }), row({ subject: 'SV', minutesPerWeek: 240, note: 'SvA-grupp ingår' })],
        },
        testUser(),
      );

      expect(report).toEqual({ created: 0, updated: 2, skipped: 0, errors: [] });
      expect(tx.localTimplanEntry.update).toHaveBeenCalledWith({
        where: { id: 'e-ma-4' },
        data: { minutesPerWeek: 180, note: null },
      });
      expect(tx.localTimplanEntry.update).toHaveBeenCalledWith({
        where: { id: 'e-sv-4' },
        data: { minutesPerWeek: 240, note: 'SvA-grupp ingår' },
      });
    });

    it('fails the row of an unknown subject and of a repeated cell, and imports the rest', async () => {
      const report = await service.importTimplan(
        {
          localTimplanId: PLAN,
          rows: [
            row({ subject: 'Fysik' }),
            row({ gradeLevel: 5 }),
            row({ subject: 'Matematik', gradeLevel: 5, minutesPerWeek: 120 }),
          ],
        },
        testUser(),
      );

      expect(report.created).toBe(1);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('Ämnet "Fysik" finns inte') },
        { row: 3, message: expect.stringContaining('Samma ämne och årskurs står redan på rad 2') },
      ]);
    });

    it('names the file’s rows, from rowNumbers, in `row` and in the sentence about the earlier row', async () => {
      // The browser posts each row's line in the file (the header is line 1,
      // an empty line counts), so the report names the line in Excel.
      const report = await service.importTimplan(
        {
          localTimplanId: PLAN,
          rows: [
            row({ subject: 'Fysik' }),
            row({ gradeLevel: 5 }),
            row({ subject: 'Matematik', gradeLevel: 5, minutesPerWeek: 120 }),
          ],
          rowNumbers: [2, 4, 7],
        },
        testUser(),
      );

      expect(report.errors).toEqual([
        { row: 2, message: expect.stringContaining('Ämnet "Fysik" finns inte') },
        { row: 7, message: expect.stringContaining('Samma ämne och årskurs står redan på rad 4') },
      ]);
    });

    it('refuses rowNumbers that are not one per row, before reading anything', async () => {
      await expect(
        service.importTimplan({ localTimplanId: PLAN, rows: [row({}), row({ gradeLevel: 5 })], rowNumbers: [2] }, testUser()),
      ).rejects.toThrow(new BadRequestException('rowNumbers: ett radnummer per rad i rows.'));
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it('touches the plan before writing a cell — the entries have no timestamps of their own', async () => {
      await service.importTimplan({ localTimplanId: PLAN, rows: [row({ gradeLevel: 6 })] }, testUser());

      expect(tx.localTimplan.update).toHaveBeenCalledWith({
        where: { id: PLAN },
        data: { updatedAt: expect.any(Date) },
      });
      expect(tx.localTimplan.update.mock.invocationCallOrder[0]).toBeLessThan(
        tx.localTimplanEntry.create.mock.invocationCallOrder[0]!,
      );
    });

    it('409s a decided plan, naming it, before a single row is read', async () => {
      arrangeRows(tx.localTimplan.findUnique, { ...draft, status: 'DECIDED' });

      const error = await service
        .importTimplan({ localTimplanId: PLAN, rows: [row()] }, testUser())
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'TIMPLAN_IS_DECIDED',
        message: expect.stringContaining('"Grundskolan 2024" är beslutad'),
      });
      expect(tx.localTimplan.update).not.toHaveBeenCalled();
      expect(tx.subject.findMany).not.toHaveBeenCalled();
    });

    it('turns the trigger’s refusal — decided between the read and the touch — into the same 409', async () => {
      const message = 'TIMPLAN_IS_DECIDED: lokal timplan "Grundskolan 2024" är beslutad och kan inte ändras; öppna den igen som ett nytt utkast';
      tx.localTimplan.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Database error', {
          code: 'P2039',
          clientVersion: Prisma.prismaVersion.client,
          meta: { driverAdapterError: { cause: { originalCode: 'TP409', originalMessage: message } } },
        }),
      );

      await expect(
        service.importTimplan({ localTimplanId: PLAN, rows: [row()] }, testUser()),
      ).rejects.toMatchObject({ response: { code: 'TIMPLAN_IS_DECIDED' } });
    });

    it('404s a plan RLS hides', async () => {
      arrangeRows(tx.localTimplan.findUnique, null);

      await expect(
        service.importTimplan({ localTimplanId: PLAN, rows: [row()] }, testUser()),
      ).rejects.toThrow('Den lokala timplanen finns inte.');
    });
  });

  describe('importTeacherQualifications', () => {
    const KARIN = 'ccccccc1-0000-4000-8000-000000000001';
    const SUBJ_MA = 'bbbbbbb1-0000-4000-8000-000000000001';
    const SUBJ_SV = 'bbbbbbb2-0000-4000-8000-000000000002';

    const row = (overrides: Record<string, unknown> = {}) => ({
      teacherEmail: 'karin@example.com',
      subject: 'MA',
      minGrade: 7,
      maxGrade: 9,
      kind: 'LEGITIMATION' as const,
      ...overrides,
    });

    beforeEach(() => {
      tx.user.findMany.mockResolvedValue([{ id: KARIN, email: 'karin@example.com' }]);
      arrangeRows(tx.subject.findMany, [
        { id: SUBJ_MA, name: 'Matematik', code: 'MA' },
        { id: SUBJ_SV, name: 'Svenska', code: 'SV' },
      ]);
      arrangeRows(tx.teacherSubjectQualification.findMany, []);
      tx.teacherSubjectQualification.create.mockResolvedValue({});
      tx.teacherSubjectQualification.update.mockResolvedValue({});
    });

    it('creates a row per teacher and subject, stamped with the caller’s school', async () => {
      const report = await service.importTeacherQualifications(
        { rows: [row(), row({ subject: 'Svenska', kind: 'BEHORIG', minGrade: 4, maxGrade: 6 })] },
        testUser(),
      );

      expect(report).toEqual({ created: 2, updated: 0, skipped: 0, errors: [] });
      expect(tx.teacherSubjectQualification.create).toHaveBeenCalledWith({
        data: {
          schoolId: testUser().schoolId,
          userId: KARIN,
          subjectId: SUBJ_SV,
          minGradeLevel: 4,
          maxGradeLevel: 6,
          kind: 'BEHORIG',
        },
      });
      expect(tx.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ email: { in: ['karin@example.com'], mode: 'insensitive' } }),
        }),
      );
    });

    it('skips an unchanged row and updates a changed span or kind, touching no other column', async () => {
      arrangeRows(tx.teacherSubjectQualification.findMany, [
        { id: 'q-ma', userId: KARIN, subjectId: SUBJ_MA, minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION' },
        { id: 'q-sv', userId: KARIN, subjectId: SUBJ_SV, minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION' },
      ]);

      const report = await service.importTeacherQualifications(
        { rows: [row(), row({ subject: 'SV', minGrade: 4 })] },
        testUser(),
      );

      expect(report).toEqual({ created: 0, updated: 1, skipped: 1, errors: [] });
      expect(tx.teacherSubjectQualification.update).toHaveBeenCalledWith({
        where: { id: 'q-sv' },
        data: { minGradeLevel: 4, maxGradeLevel: 9, kind: 'LEGITIMATION' },
      });
    });

    it('reports an unknown teacher, an unknown subject, a reversed span and an in-file duplicate, and keeps going', async () => {
      const report = await service.importTeacherQualifications(
        {
          rows: [
            row({ teacherEmail: 'nobody@example.com' }),
            row({ subject: 'Fysik' }),
            row({ minGrade: 9, maxGrade: 7 }),
            row(),
            row({ kind: 'BEHORIG' }), // same teacher and subject as row 4
          ],
        },
        testUser(),
      );

      expect(report.created).toBe(1);
      expect(report.errors).toEqual([
        { row: 1, message: expect.stringContaining('nobody@example.com') },
        { row: 2, message: expect.stringContaining('"Fysik" finns inte') },
        { row: 3, message: expect.stringMatching(/\(7\).*\(9\)/) },
        { row: 5, message: expect.stringContaining('rad 4') },
      ]);
      expect(report.created + report.skipped + (report.updated ?? 0) + report.errors.length).toBe(5);
    });

    it('rejects a school-less principal before reading anything', async () => {
      await expect(
        service.importTeacherQualifications({ rows: [row()] }, schoolless()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  describe('importRequirements', () => {
    const GROUP_7B = '66666666-6666-4666-8666-666666666667';
    const SUBJ_MA = 'bbbbbbb1-0000-4000-8000-000000000001';
    const SUBJ_SV = 'bbbbbbb2-0000-4000-8000-000000000002';
    const TEACHER_ID = 'ccccccc1-0000-4000-8000-000000000001';
    const CO_TEACHER_ID = 'ccccccc2-0000-4000-8000-000000000002';
    const YEAR_START = new Date('2026-08-17T00:00:00.000Z');
    const YEAR_END = new Date('2027-06-11T00:00:00.000Z');

    /**
     * AcademicYears as the upload's read of the year has to name it: FOR SHARE,
     * the lock a year PATCH moving the bounds waits on.
     */
    const YEARS: LockedTable = {
      name: 'AcademicYears',
      columns: [
        'id', 'schoolId', 'name', 'startDate', 'endDate', 'isActive', 'createdAt',
        'updatedAt',
      ],
      lock: 'FOR SHARE',
    };
    /** The years the read of the bounds can find. */
    let years: Record<string, unknown>[];
    /** The read of the year's bounds. */
    let queryRaw: jest.Mock;

    /** A valid row; each test overrides only the column it is about. */
    const row = (
      overrides: Partial<ImportRequirementRowDto> = {},
    ): ImportRequirementRowDto => ({
      groupName: '7A',
      subject: 'MA',
      lessonsPerWeek: 3,
      minutesPerLesson: 60,
      teacherEmail: null,
      coTeacherEmail: null,
      recurrence: 'ALL_WEEKS',
      startDate: null,
      endDate: null,
      ...overrides,
    });

    /**
     * Every optional column, which is what the template ships and therefore
     * what most files carry. A test about a file that LACKS a column calls
     * `runWithColumns` instead and says which ones it had — the distinction is
     * load-bearing, because a column the file never had must not be written.
     */
    const ALL_COLUMNS = [
      'minutesBefore',
      'minutesAfter',
      'teacherEmail',
      'coTeacherEmail',
      'teacherLoadPercent',
      'coTeacherLoadPercent',
      'recurrence',
      'startDate',
      'endDate',
    ] as const;

    const runWithColumns = (
      columns: ImportRequirementsDto['columns'],
      ...rows: ImportRequirementRowDto[]
    ) =>
      service.importRequirements(
        { academicYearId: YEAR_ID, columns, rows },
        testUser(),
      );

    const run = (...rows: ImportRequirementRowDto[]) =>
      runWithColumns([...ALL_COLUMNS], ...rows);

    /** What the file says, stored: the shape `existing` rows are compared to. */
    const stored = (overrides: Record<string, unknown> = {}) => ({
      id: 'req-1',
      studentGroupId: GROUP_7A,
      subjectId: SUBJ_MA,
      teacherId: null,
      coTeacherId: null,
      lessonsPerWeek: 3,
      minutesPerLesson: 60,
      // A stored row always has both, never null: the columns are NOT NULL with
      // a default of 0. A fixture that left them out would read as `undefined`
      // through the select and make every unchanged row look changed.
      minutesBefore: 0,
      minutesAfter: 0,
      // NOT NULL DEFAULT 100, like the buffers' 0.
      teacherLoadPercent: 100,
      coTeacherLoadPercent: 100,
      // NOT NULL DEFAULT '{}': a uniform row, as the database answers it.
      lessonLengths: [],
      recurrence: 'ALL_WEEKS',
      startDate: null,
      endDate: null,
      ...overrides,
    });

    beforeEach(() => {
      arrangeRows(tx.studentGroup.findMany, [
        { id: GROUP_7A, name: '7A' },
        { id: GROUP_7B, name: '7B' },
      ]);
      arrangeRows(tx.subject.findMany, [
        { id: SUBJ_MA, name: 'Matematik', code: 'MA' },
        { id: SUBJ_SV, name: 'Svenska', code: 'SV' },
      ]);
      tx.user.findMany.mockResolvedValue([
        { id: TEACHER_ID, email: 'karin@example.com' },
        { id: CO_TEACHER_ID, email: 'bo@example.com' },
      ]);
      arrangeRows(tx.teachingRequirement.findMany, []);
      tx.teachingRequirement.create.mockResolvedValue({});
      tx.teachingRequirement.update.mockResolvedValue({});
      writeRowsOneByOne(tx);
      years = [
        {
          id: YEAR_ID,
          schoolId: testUser().schoolId,
          name: '2026/2027',
          isActive: true,
          startDate: YEAR_START,
          endDate: YEAR_END,
        },
      ];
      // The auto-vivifying mock would hand back a model proxy for `$queryRaw`,
      // and a proxy is not callable. It answers as the table would, from the
      // years above, and throws on a read that takes another lock or none.
      queryRaw = jest.fn((...call: unknown[]) =>
        Promise.resolve(lockingRead(YEARS, years, call)),
      );
      Object.assign(tx, { $queryRaw: queryRaw });
    });

    it('refuses the whole file while a handover of the year is going, before any post is read or written', async () => {
      tx.teacherHandover.count.mockResolvedValue(1);

      await expect(run(row())).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_ACTIVE' } });

      expect(tx.teachingRequirement.findMany).not.toHaveBeenCalled();
      expect(tx.teachingRequirement.createMany).not.toHaveBeenCalled();
    });

    it('gives the loop back between rows, once for each, so that a long count lets other requests in', async () => {
      const breathe = jest.fn(async () => undefined);
      const made = jest.spyOn(breather, 'createBreather').mockReturnValue(breathe);
      try {
        await run(row(), row({ groupName: '7B' }), row({ groupName: 'finns inte' }));
      } finally {
        made.mockRestore();
      }
      expect(breathe).toHaveBeenCalledTimes(3);
    });

    describe('how the rows are written', () => {
      // 30 groups and 3 subjects: 90 rows for a file; the first 30 of them are stored already (and changed by the file).
      const GROUPS = Array.from({ length: 30 }, (_, n) => ({ id: `group-${n}`, name: `G${n}` }));
      const SUBJECTS = [
        { id: SUBJ_MA, name: 'Matematik', code: 'MA' },
        { id: SUBJ_SV, name: 'Svenska', code: 'SV' },
        { id: 'subj-en', name: 'Engelska', code: 'EN' },
      ];
      const file = GROUPS.flatMap((group) => SUBJECTS.map((subject) => row({ groupName: group.name, subject: subject.code, lessonsPerWeek: 4 })));
      const updateStatements = () =>
        tx.$executeRaw.mock.calls.filter(([statement]) => !Array.isArray(statement) && (statement as { sql: string }).sql.includes('UPDATE "TeachingRequirements"'));

      it('writes ninety rows as one INSERT and one UPDATE: the number of statements does not depend on the number of rows', async () => {
        arrangeRows(tx.studentGroup.findMany, GROUPS);
        arrangeRows(tx.subject.findMany, SUBJECTS);
        arrangeRows(
          tx.teachingRequirement.findMany,
          GROUPS.slice(0, 10).flatMap((group) => SUBJECTS.map((subject, n) => stored({ id: `req-${group.id}-${n}`, studentGroupId: group.id, subjectId: subject.id }))),
        );

        const report = await run(...file);

        expect(report).toMatchObject({ created: 60, updated: 30, errors: [] });
        expect(tx.teachingRequirement.createMany).toHaveBeenCalledTimes(1);
        expect(updateStatements()).toHaveLength(1);
        // The model's own one-row calls are not used: a row costs no statement of its own (the shim below calls them from the set statements).
        expect(tx.teachingRequirement.create).toHaveBeenCalledTimes(60);
      });

      it('counts a created row for the rows after it under the id it was given, which the write then carries', async () => {
        arrangeRows(tx.studentGroup.findMany, GROUPS);
        arrangeRows(tx.subject.findMany, SUBJECTS);
        await run(row({ groupName: 'G0', subject: 'MA' }), row({ groupName: 'G1', subject: 'MA' }));
        const written = tx.teachingRequirement.createMany.mock.calls[0]![0].data as Array<{ id: string }>;
        expect(written).toHaveLength(2);
        expect(new Set(written.map((entry) => entry.id)).size).toBe(2);
        expect(written.every((entry) => /^[0-9a-f-]{36}$/.test(entry.id))).toBe(true);
      });

      it('writes the rows after the last row is judged, so that a row error stops nothing that was written and nothing is written for it', async () => {
        arrangeRows(tx.studentGroup.findMany, GROUPS);
        arrangeRows(tx.subject.findMany, SUBJECTS);
        const report = await run(row({ groupName: 'G0', subject: 'MA' }), row({ groupName: 'ghost', subject: 'MA' }), row({ groupName: 'G1', subject: 'MA' }));
        expect(report.errors).toEqual([{ row: 2, message: expect.stringContaining('ghost') }]);
        expect(tx.teachingRequirement.createMany.mock.calls[0]![0].data.map((entry: { studentGroupId: string }) => entry.studentGroupId)).toEqual(['group-0', 'group-1']);
      });
    });

    describe('a parallel block\'s rows', () => {
      const BLOCK = 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
      const members = () => [
        stored({ id: 'req-1', studentGroupId: GROUP_7A, blockId: BLOCK }),
        stored({ id: 'req-2', studentGroupId: GROUP_7B, blockId: BLOCK }),
      ];
      const shape = { lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null };

      beforeEach(() => {
        arrangeRows(tx.teachingRequirement.findMany, members());
        tx.teachingRequirement.updateMany.mockResolvedValue({ count: 2 });
        tx.teachingBlock.findMany.mockResolvedValue([{ id: BLOCK, name: 'Språkval åk 7', sameTimesAsBlockId: null }]);
      });

      it('changes every member in one statement when the file changes them alike, then the rest row by row', async () => {
        const report = await run(
          row({ groupName: '7A', lessonsPerWeek: 2, minutesPerLesson: 80 }),
          row({ groupName: '7B', lessonsPerWeek: 2, minutesPerLesson: 80 }),
        );

        expect(report).toEqual({ created: 0, updated: 2, skipped: 0, errors: [], warnings: [] });
        expect(tx.teachingRequirement.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.teachingRequirement.updateMany).toHaveBeenCalledWith({
          where: { id: { in: ['req-1', 'req-2'] } },
          data: shape,
        });
        // The other columns of each row, which the block trigger never reads.
        for (const id of ['req-1', 'req-2']) {
          const call = tx.teachingRequirement.update.mock.calls.find(
            ([args]) => (args as { where: { id: string } }).where.id === id,
          )![0] as { data: Record<string, unknown> };
          expect(Object.keys(call.data).sort()).toEqual(
            ['coTeacherId', 'coTeacherLoadPercent', 'minutesAfter', 'minutesBefore', 'teacherId', 'teacherLoadPercent'],
          );
        }
        expect(tx.teachingRequirement.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
          tx.teachingRequirement.update.mock.invocationCallOrder[0]!,
        );
      });

      it('writes nothing of a block the file leaves divided, and names the block on each of its rows', async () => {
        const report = await run(
          row({ groupName: '7A', lessonsPerWeek: 2, minutesPerLesson: 80 }),
          row({ groupName: '7B', subject: 'SV' }),
        );

        expect(report.errors).toEqual([
          {
            row: 1,
            message: expect.stringMatching(/^Raden ligger i blocket "Språkval åk 7", vars timplansposter läggs på samma tider/),
          },
        ]);
        expect(tx.teachingRequirement.updateMany).not.toHaveBeenCalled();
        expect(
          tx.teachingRequirement.update.mock.calls.some(([args]) => (args as { where: { id: string } }).where.id === 'req-1'),
        ).toBe(false);
        // The rest of the file proceeds: 7B's Svenska is a create.
        expect(report.created).toBe(1);
      });

      it('writes a member whose lessons and weeks the file leaves as they are as it always did', async () => {
        const report = await run(row({ groupName: '7A', teacherEmail: 'karin@example.com' }));

        expect(report.updated).toBe(1);
        expect(tx.teachingRequirement.updateMany).not.toHaveBeenCalled();
        expect(tx.teachingRequirement.update).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: 'req-1' }, data: expect.objectContaining({ teacherId: TEACHER_ID, lessonsPerWeek: 3 }) }),
        );
      });

      it('answers a TB409 the database meets anyway as the 409 naming the block, not a 500', async () => {
        tx.teachingRequirement.updateMany.mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('Database error', {
            code: 'P2039',
            clientVersion: Prisma.prismaVersion.client,
            meta: {
              driverAdapterError: {
                cause: {
                  originalCode: 'TB409',
                  originalMessage: 'BLOCK_MEMBERS_DIFFER: timplansposterna i blocket "Språkval åk 7" har inte samma lektioner och veckor',
                  detail: `teachingBlockId=${BLOCK} requirementId=req-1 otherRequirementId=req-2`,
                },
              },
            },
          }),
        );

        const error = await run(
          row({ groupName: '7A', lessonsPerWeek: 2, minutesPerLesson: 80 }),
          row({ groupName: '7B', lessonsPerWeek: 2, minutesPerLesson: 80 }),
        ).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        expect(((error as ConflictException).getResponse() as { code: string }).code).toBe('BLOCK_MEMBERS_DIFFER');
      });
    });

    describe('a block on another block\'s times (Dela i halvklass, ett ämne)', () => {
      // Matematik read in turn, say: 7A in the first period (block HT), 7B in
      // the second (block VT, on HT's times), one post each.
      const HT = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
      const VT = 'b3b3b3b3-b3b3-4b3b-8b3b-b3b3b3b3b3b3';
      const halves = (vt: Record<string, unknown> = {}) => [
        stored({ id: 'req-1', studentGroupId: GROUP_7A, blockId: HT }),
        stored({ id: 'req-2', studentGroupId: GROUP_7B, blockId: VT, ...vt }),
      ];
      const lessons = { lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [] };
      const shapeWith = (overrides: Record<string, unknown> = {}) => ({
        ...lessons,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        ...overrides,
      });
      const statements = () =>
        tx.teachingRequirement.updateMany.mock.calls.map(([args]) => args as { where: unknown; data: unknown });

      beforeEach(() => {
        arrangeRows(tx.teachingRequirement.findMany, halves());
        tx.teachingRequirement.updateMany.mockResolvedValue({ count: 1 });
        tx.teachingBlock.findMany.mockResolvedValue([
          { id: HT, name: 'Matematik 7 HT', sameTimesAsBlockId: null },
          { id: VT, name: 'Matematik 7 VT', sameTimesAsBlockId: HT },
        ]);
      });

      it("writes both halves' lessons in one statement first, then each block's shape", async () => {
        const report = await run(
          row({ groupName: '7A', lessonsPerWeek: 2, minutesPerLesson: 80 }),
          row({ groupName: '7B', lessonsPerWeek: 2, minutesPerLesson: 80 }),
        );

        expect(report).toEqual({ created: 0, updated: 2, skipped: 0, errors: [], warnings: [] });
        // The trigger compares a post whose lessons change with the other
        // block's as its statement leaves them: one statement for the pair.
        expect(statements()).toEqual([
          { where: { id: { in: ['req-1', 'req-2'] } }, data: lessons },
          { where: { id: { in: ['req-1'] } }, data: shapeWith() },
          { where: { id: { in: ['req-2'] } }, data: shapeWith() },
        ]);
      });

      it("refuses, on its row and naming both blocks, a file that changes one half's lessons alone", async () => {
        const report = await run(row({ groupName: '7A', lessonsPerWeek: 2, minutesPerLesson: 80 }));

        expect(report.errors).toEqual([
          {
            row: 1,
            message:
              'Raden ligger i blocket "Matematik 7 HT", som läggs på samma tider som blocket "Matematik 7 VT", och ' +
              'båda blockens poster måste ha samma antal lektioner och samma längder. Ändra båda blockens rader ' +
              'likadant i filen, eller ändra lektionerna med Ändra lektioner under Block på Timplansposter.',
          },
        ]);
        expect(report.updated).toBe(0);
        expect(tx.teachingRequirement.updateMany).not.toHaveBeenCalled();
      });

      it("tells a row of the other half that changes only its weeks which row keeps it from being written", async () => {
        // The autumn's lessons and the spring's weeks: the spring's row is
        // right alone, and is refused only because the pair would differ.
        const report = await run(
          row({ groupName: '7A', lessonsPerWeek: 2, minutesPerLesson: 80 }),
          row({ groupName: '7B', endDate: '2027-01-15' }),
        );

        expect(report.errors).toEqual([
          {
            row: 1,
            message: expect.stringMatching(
              /^Raden ligger i blocket "Matematik 7 HT", som läggs på samma tider som blocket "Matematik 7 VT", och /,
            ),
          },
          {
            row: 2,
            message:
              'Raden ligger i blocket "Matematik 7 VT" och ändrar inte dess lektioner, men skrivs inte: rad 1 ändrar ' +
              'lektionerna i blocket "Matematik 7 HT", som läggs på samma tider, och båda blockens poster måste ha ' +
              'samma antal lektioner och samma längder. Rätta den raden, eller ändra lektionerna med Ändra lektioner ' +
              'under Block på Timplansposter, så skrivs också den här.',
          },
        ]);
        expect(report.updated).toBe(0);
        expect(tx.teachingRequirement.updateMany).not.toHaveBeenCalled();
      });

      it("writes one half's lessons alone when they become the other half's", async () => {
        // A pair that drifted apart before 20261213090000, put back by the file.
        arrangeRows(tx.teachingRequirement.findMany, halves(lessons));

        const report = await run(row({ groupName: '7A', lessonsPerWeek: 2, minutesPerLesson: 80 }));

        expect(report.errors).toEqual([]);
        expect(statements()).toEqual([
          { where: { id: { in: ['req-1'] } }, data: lessons },
          { where: { id: { in: ['req-1'] } }, data: shapeWith() },
        ]);
      });

      it("changes one half's weeks alone as a block on its own does: the periods differ by design", async () => {
        const report = await run(row({ groupName: '7A', endDate: '2027-01-15' }));

        expect(report.errors).toEqual([]);
        expect(statements()).toEqual([
          {
            where: { id: { in: ['req-1'] } },
            data: shapeWith({ lessonsPerWeek: 3, minutesPerLesson: 60, endDate: new Date('2027-01-15T00:00:00.000Z') }),
          },
        ]);
      });
    });

    describe('a teacher named by signature (Kolumnmappning, X2)', () => {
      /** The year's employments: Karin signs KA, Bo signs bo (the case differs from how a file may write it). */
      // The first read of the table is the signature lookup; the staffing checks read it again (to lock the posts),
      // and what they read is not a list of signatures, so only the first call is given the rows.
      const employments = (...rows: { userId: string; signature: string }[]) => {
        tx.teacherEmployment.findMany.mockReset();
        tx.teacherEmployment.findMany.mockResolvedValue([]).mockResolvedValueOnce(rows);
      };
      const SIGNED = ['teacherEmail', 'teacherSignature', 'coTeacherEmail', 'coTeacherSignature'] as const;
      const bySignature = (...rows: ImportRequirementRowDto[]) => runWithColumns([...SIGNED], ...rows);

      beforeEach(() => {
        employments({ userId: TEACHER_ID, signature: 'KA' }, { userId: CO_TEACHER_ID, signature: 'bo' });
      });

      it('writes the teacher and the co-teacher the signatures name, found without regard to case and spaces', async () => {
        const report = await bySignature(row({ teacherSignature: ' ka ', coTeacherSignature: 'BO' }));

        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.teachingRequirement.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ teacherId: TEACHER_ID, coTeacherId: CO_TEACHER_ID }),
        });
        // The year of the file, and only a signature that is held (the unique index is per year).
        expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID, signature: { not: null } },
          select: { userId: true, signature: true },
        });
      });

      it('finds a signature with an accented letter whichever way it is written, in the file and on the post (NFC and NFD)', async () => {
        // A UTF-8 file from some programs writes Å as A and a combining ring; the schedule exchange composes before it compares.
        employments({ userId: TEACHER_ID, signature: 'ÅSÖ'.normalize('NFC') }, { userId: CO_TEACHER_ID, signature: 'ÄÖE'.normalize('NFD') });
        const report = await bySignature(row({ teacherSignature: 'ÅSÖ'.normalize('NFD'), coTeacherSignature: 'ÄÖE'.normalize('NFC') }));

        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.teachingRequirement.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ teacherId: TEACHER_ID, coTeacherId: CO_TEACHER_ID }),
        });
      });

      it('asks whether the person is an active teacher as the e-mail path asks, and refuses one who is not', async () => {
        tx.user.findMany.mockResolvedValue([{ id: CO_TEACHER_ID }]);
        const report = await bySignature(row({ teacherSignature: 'KA' }));

        expect(report.created).toBe(0);
        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('Ingen aktiv lärare med signaturen "KA" det valda läsåret') },
        ]);
        expect(tx.user.findMany).toHaveBeenCalledWith({
          where: { AND: [{ OR: [{ role: 'TEACHER' }, { role: 'SCHOOL_ADMIN', teaches: true }] }, { isActive: true, id: { in: [TEACHER_ID] } }] },
          select: { id: true },
        });
      });

      it('names the co-teacher in the sentence for a signature nobody holds, and goes on with the other rows', async () => {
        const report = await bySignature(row({ coTeacherSignature: 'ZZ' }), row({ groupName: '7B', teacherSignature: 'KA' }));

        expect(report.created).toBe(1);
        expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('signaturen "ZZ" (medlärare) det valda läsåret') }]);
      });

      it('refuses a signature two teachers hold in spellings that differ only in case, and gives it to neither', async () => {
        employments({ userId: TEACHER_ID, signature: 'KA' }, { userId: CO_TEACHER_ID, signature: 'ka' });
        const report = await bySignature(row({ teacherSignature: 'Ka' }));

        expect(report.created).toBe(0);
        expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('hör till mer än en lärare') }]);
      });

      it('does not count a person who is no longer active when it asks which teachers share a signature', async () => {
        employments({ userId: TEACHER_ID, signature: 'KA' }, { userId: CO_TEACHER_ID, signature: 'ka' });
        tx.user.findMany.mockResolvedValue([{ id: TEACHER_ID }]);
        const report = await bySignature(row({ teacherSignature: 'KA' }));

        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.teachingRequirement.create).toHaveBeenCalledWith({ data: expect.objectContaining({ teacherId: TEACHER_ID }) });
      });

      it('refuses a row that names a teacher both ways, and says which of the two it is', async () => {
        const report = await bySignature(
          row({ teacherEmail: 'karin@example.com', teacherSignature: 'KA' }),
          row({ groupName: '7B', coTeacherEmail: 'bo@example.com', coTeacherSignature: 'bo' }),
        );

        expect(report.created).toBe(0);
        expect(report.errors).toEqual([
          { row: 1, message: 'Raden anger läraren både med e-postadress och med signatur. Ange en av dem.' },
          { row: 2, message: 'Raden anger medläraren både med e-postadress och med signatur. Ange en av dem.' },
        ]);
      });

      it('lets a file with both columns name one teacher by e-mail and another by signature, row by row', async () => {
        const report = await bySignature(row({ teacherEmail: 'karin@example.com' }), row({ groupName: '7B', teacherSignature: 'bo' }));

        expect(report).toMatchObject({ created: 2, errors: [] });
        expect(tx.teachingRequirement.create.mock.calls.map((call) => call[0].data.teacherId)).toEqual([TEACHER_ID, CO_TEACHER_ID]);
      });

      it('reads an empty cell in a signature column as no teacher, the way an empty e-mail cell is', async () => {
        // No signature is held in the file, so the first read of the table is the staffing checks' and the lookup is not made.
        employments();
        arrangeRows(tx.teachingRequirement.findMany, [{ ...stored({ teacherId: TEACHER_ID }) }]);
        const report = await runWithColumns(['teacherSignature'], row({ teacherSignature: null }));

        expect(report).toMatchObject({ updated: 1, errors: [] });
        expect(tx.teachingRequirement.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ teacherId: null }) }),
        );
      });

      it('writes the co-teacher alone when the file has only the co-teacher\'s signature column, and leaves the lead teacher', async () => {
        employments({ userId: TEACHER_ID, signature: 'KA' }, { userId: CO_TEACHER_ID, signature: 'bo' });
        arrangeRows(tx.teachingRequirement.findMany, [stored({ teacherId: TEACHER_ID })]);
        const report = await runWithColumns(['coTeacherSignature'], row({ coTeacherSignature: 'BO' }));

        expect(report).toMatchObject({ updated: 1, errors: [] });
        const data = tx.teachingRequirement.update.mock.calls[0]![0].data;
        expect(data).toMatchObject({ coTeacherId: CO_TEACHER_ID });
        expect(data).not.toHaveProperty('teacherId');
      });

      it('leaves the teachers of a file with neither column alone, as it always has, and asks nobody', async () => {
        employments();
        arrangeRows(tx.teachingRequirement.findMany, [stored({ teacherId: TEACHER_ID })]);
        const report = await runWithColumns([], row({ lessonsPerWeek: 4 }));

        expect(report).toMatchObject({ updated: 1, errors: [] });
        expect(tx.teachingRequirement.update.mock.calls[0]![0].data).not.toHaveProperty('teacherId');
        // Only the staffing checks read the table (to lock the stored teacher's post), never to look a signature up.
        for (const [args] of tx.teacherEmployment.findMany.mock.calls) {
          expect(args).not.toHaveProperty('where.signature');
        }
      });

      it('counts a teacher found by signature among those whose posts the staffing checks lock', async () => {
        await bySignature(row({ teacherSignature: 'KA' }));

        expect(tx.teachingRequirement.create).toHaveBeenCalledTimes(1);
        expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID, userId: { in: [TEACHER_ID] } },
          select: { id: true },
        });
      });
    });

    /*
     * Släppt för motorn: a teacher chosen by file is the school's choice, which takes the post's release back (engine-release-handover.ts),
     * in the transaction of the upload and with one log row for the posts. A post whose lead the file leaves alone keeps its release, and a
     * row that is not written (a block member held back) takes nothing back.
     */
    describe('släppt för motorn', () => {
      const BO = CO_TEACHER_ID;
      /** The upload's two reads of the posts: the year's stored rows first, and then the leads as the upload left them. */
      const givenPosts = (before: Record<string, unknown>[], after: Record<string, unknown>[]) => {
        tx.teachingRequirement.findMany.mockImplementation((args?: { where?: { id?: unknown } }) =>
          Promise.resolve(args?.where?.id !== undefined ? after.map((p) => ({ id: p['id'], teacherId: p['teacherId'] })) : before),
        );
      };
      const givenReleased = (...ids: string[]) =>
        tx.teachingRequirementRelease.findMany.mockResolvedValue(ids.map((requirementId) => ({ requirementId })));

      it('takes the release back for a post the file gives another teacher, and logs it', async () => {
        const before = [stored({ teacherId: TEACHER_ID })];
        givenPosts(before, [{ id: 'req-1', teacherId: BO }]);
        givenReleased('req-1');

        const report = await run(row({ teacherEmail: 'bo@example.com' }));

        expect(report).toMatchObject({ updated: 1, errors: [] });
        expect(tx.teachingRequirementRelease.deleteMany).toHaveBeenCalledWith({ where: { requirementId: { in: ['req-1'] } } });
        expect(tx.scheduleChangeLog.create).toHaveBeenCalledTimes(1);
        expect(tx.scheduleChangeLog.create.mock.calls[0]![0]).toMatchObject({
          data: {
            academicYearId: YEAR_ID,
            // Who uploaded the file: the log row says whose choice it was.
            actorId: testUser().userId,
            after: { kind: 'ENGINE_RELEASE', released: false, requirementIds: ['req-1'], because: 'TEACHER_CHANGED_BY_HAND' },
          },
        });
      });

      it('takes it back when the file empties the teacher cell: the school has chosen nobody', async () => {
        givenPosts([stored({ teacherId: TEACHER_ID })], [{ id: 'req-1', teacherId: null }]);
        givenReleased('req-1');
        await run(row({ teacherEmail: null }));
        expect(tx.teachingRequirementRelease.deleteMany).toHaveBeenCalledTimes(1);
      });

      it('leaves the release of a post whose teacher the file names as it already is', async () => {
        givenPosts([stored({ teacherId: TEACHER_ID })], [{ id: 'req-1', teacherId: TEACHER_ID }]);
        givenReleased('req-1');
        const report = await run(row({ teacherEmail: 'karin@example.com', lessonsPerWeek: 4 }));
        expect(report).toMatchObject({ updated: 1 });
        expect(tx.teachingRequirementRelease.findMany).not.toHaveBeenCalled();
        expect(tx.teachingRequirementRelease.deleteMany).not.toHaveBeenCalled();
      });

      it('leaves it for a file with no teacher column, which leaves the teachers alone', async () => {
        givenPosts([stored({ teacherId: TEACHER_ID })], [{ id: 'req-1', teacherId: TEACHER_ID }]);
        givenReleased('req-1');
        await runWithColumns([], row({ lessonsPerWeek: 4 }));
        expect(tx.teachingRequirementRelease.findMany).not.toHaveBeenCalled();
        expect(tx.teachingRequirementRelease.deleteMany).not.toHaveBeenCalled();
      });

      it('takes back only the posts that were released, one log row for all of them, and none for a post the file creates', async () => {
        const before = [stored({ id: 'req-1', teacherId: TEACHER_ID }), stored({ id: 'req-2', studentGroupId: GROUP_7B, teacherId: TEACHER_ID })];
        givenPosts(before, [{ id: 'req-1', teacherId: BO }, { id: 'req-2', teacherId: BO }]);
        givenReleased('req-2');
        const report = await run(
          row({ teacherEmail: 'bo@example.com' }),
          row({ groupName: '7B', teacherEmail: 'bo@example.com' }),
          row({ groupName: '7A', subject: 'SV', teacherEmail: 'bo@example.com' }),
        );
        expect(report).toMatchObject({ updated: 2, created: 1 });
        expect(tx.teachingRequirementRelease.deleteMany).toHaveBeenCalledWith({ where: { requirementId: { in: ['req-2'] } } });
        expect(tx.scheduleChangeLog.create).toHaveBeenCalledTimes(1);
      });

      it('takes nothing back for a row that is not written: a refused file changes nothing', async () => {
        // The lead is the same after the upload as before, whatever the file asked: the row never reached the table.
        givenPosts([stored({ teacherId: TEACHER_ID })], [{ id: 'req-1', teacherId: TEACHER_ID }]);
        givenReleased('req-1');
        await run(row({ teacherEmail: 'bo@example.com' }));
        expect(tx.teachingRequirementRelease.deleteMany).not.toHaveBeenCalled();
        expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();
      });
    });

    describe('resolution', () => {
      it('creates a requirement from a row with no counterpart, stamped with the school of the caller and the posted year', async () => {
        const report = await run(
          row({ teacherEmail: 'karin@example.com', coTeacherEmail: 'bo@example.com' }),
        );

        expect(report).toEqual({ created: 1, updated: 0, skipped: 0, errors: [], warnings: [] });
        expect(tx.teachingRequirement.create).toHaveBeenCalledWith({
          data: {
            schoolId: testUser().schoolId,
            academicYearId: YEAR_ID,
            studentGroupId: GROUP_7A,
            subjectId: SUBJ_MA,
            teacherId: TEACHER_ID,
            coTeacherId: CO_TEACHER_ID,
            // Empty cells in the two percentage columns: the whole row each.
            teacherLoadPercent: 100,
            coTeacherLoadPercent: 100,
            lessonsPerWeek: 3,
            minutesPerLesson: 60,
            minutesBefore: 0,
            minutesAfter: 0,
            recurrence: 'ALL_WEEKS',
            startDate: null,
            endDate: null,
          },
        });
        // Compared against this läsår's timplan only: last year's 7A/MA is not
        // the row this file updates.
        expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { academicYearId: YEAR_ID } }),
        );
      });

      it('matches the subject by CODE or by NAME, either one case-insensitively', async () => {
        const report = await run(
          row({ subject: '  ma ' }),
          row({ subject: 'svenska' }),
        );

        expect(report).toMatchObject({ created: 2, errors: [] });
        const subjectIds = tx.teachingRequirement.create.mock.calls.map(
          (call) => call[0].data.subjectId,
        );
        expect(subjectIds).toEqual([SUBJ_MA, SUBJ_SV]);
      });

      it('resolves the group by name, trimmed and case-insensitively', async () => {
        await run(row({ groupName: ' 7b ' }));

        expect(tx.teachingRequirement.create.mock.calls[0][0].data.studentGroupId).toBe(
          GROUP_7B,
        );
        expect(tx.studentGroup.findMany).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID },
          select: { id: true, name: true },
        });
      });

      it('an unknown group is a ROW error and does not create the group — unlike a membership file, a timplan only points at groups', async () => {
        const report = await run(row({ groupName: '7X' }), row({ groupName: '7A' }));

        expect(report).toEqual({
          created: 1,
          updated: 0,
          skipped: 0,
          errors: [{ row: 1, message: expect.stringContaining('"7X"') }],
          warnings: [],
        });
        expect(tx.studentGroup.create).not.toHaveBeenCalled();
        expect(tx.teachingRequirement.create).toHaveBeenCalledTimes(1);
      });

      it('an unknown subject is a row error and the surrounding rows still import', async () => {
        const report = await run(row({ subject: 'Fysik' }), row({ subject: 'SV' }));

        expect(report.created).toBe(1);
        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('"Fysik"') },
        ]);
      });

      it('a string that hits one subject by CODE and another by NAME is ambiguous, and the error names both', async () => {
        // A real collision: "MU" is the code of Musik and the name a school
        // gave its "MU"-project subject. Picking either one silently would put
        // a whole subject's lessons somewhere nobody asked for.
        arrangeRows(tx.subject.findMany, [
          { id: SUBJ_MA, name: 'Musik', code: 'MU' },
          { id: SUBJ_SV, name: 'MU', code: 'MUPROJ' },
        ]);

        const report = await run(row({ subject: 'mu' }));

        expect(report.created).toBe(0);
        expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
        const [error] = report.errors;
        expect(error!.row).toBe(1);
        expect(error!.message).toContain('Musik');
        expect(error!.message).toContain('MUPROJ');
      });

      it('names both candidates of an ambiguous subject, with a code only where one exists', async () => {
        arrangeRows(tx.subject.findMany, [
          { id: SUBJ_MA, name: 'Biologi', code: 'BI' },
          { id: SUBJ_SV, name: 'BI', code: null },
        ]);

        const report = await run(row({ subject: 'bi' }));

        expect(report.errors).toEqual([
          {
            row: 1,
            message:
              'Ämnet "bi" är tvetydigt: det matchar "Biologi" (kod BI) och "BI". ' +
              'Skriv något som bara passar ett av dem.',
          },
        ]);
      });

      it('an unknown teacher email is a row error naming the address', async () => {
        const report = await run(row({ teacherEmail: 'ghost@example.com' }));

        expect(report).toEqual({
          created: 0,
          updated: 0,
          skipped: 0,
          errors: [{ row: 1, message: expect.stringContaining('ghost@example.com') }],
          warnings: [],
        });
        expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
      });

      it('one person as both lead and co-teacher is a row error, in the file or against the stored row', async () => {
        const inFile = await run(
          row({ teacherEmail: 'karin@example.com', coTeacherEmail: 'KARIN@example.com' }),
        );
        expect(inFile.errors).toEqual([
          { row: 1, message: expect.stringContaining('samma person') },
        ]);
        expect(tx.teachingRequirement.create).not.toHaveBeenCalled();

        // A file with only the medlärare column, naming the row's stored lead.
        arrangeRows(tx.teachingRequirement.findMany, [stored({ teacherId: TEACHER_ID })]);
        const againstStored = await runWithColumns(
          ['coTeacherEmail'],
          row({ coTeacherEmail: 'karin@example.com' }),
        );
        expect(againstStored.errors).toEqual([
          { row: 1, message: expect.stringContaining('samma person') },
        ]);
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      it('delade lektioner: a row the stored shares no longer fit is a row error naming the dialog, and nothing is written', async () => {
        const BO = '55555555-5555-4555-8555-555555555555';
        // 7A Ma, 3 × 60, Karin's (TEACHER_ID) with one of Bo's. The file, which
        // has no column for shares, gives the row one lesson: Karin keeps none.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ teacherId: TEACHER_ID, shares: [{ teacherId: BO, lessons: 1, minutes: 60 }] }),
        ]);
        const report = await run(row({ teacherEmail: 'karin@example.com', lessonsPerWeek: 1 }));
        expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('delade mellan lärare') }]);
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      describe('delade lektioner with förlagda lektioner (placement-teachers.ts)', () => {
        const SHARER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
        const placement = (id: string, teacherId: string, dayOfWeek: number) => ({
          id,
          requirementId: 'req-1',
          teacherId,
          dayOfWeek,
          startTime: new Date('1970-01-01T10:00:00.000Z'),
          minutes: 60,
          recurrence: 'ALL_WEEKS',
        });
        const sharedPost = () =>
          stored({ teacherId: CO_TEACHER_ID, shares: [{ teacherId: SHARER, lessons: 1, minutes: 60 }] });

        it('hands the old lead’s förläggning to the lead the file names, after the row, and has the database judge it', async () => {
          arrangeRows(tx.teachingRequirement.findMany, [sharedPost()]);
          tx.teachingRequirementPlacement.findMany.mockResolvedValue([placement('p-1', CO_TEACHER_ID, 2), placement('p-2', SHARER, 4)]);
          tx.teachingRequirementPlacement.updateMany.mockResolvedValue({ count: 1 });

          const report = await run(row({ teacherEmail: 'karin@example.com' }));

          expect(report).toMatchObject({ updated: 1, errors: [] });
          expect(tx.teachingRequirementPlacement.updateMany).toHaveBeenCalledWith({
            where: { id: { in: ['p-1'] } },
            data: { teacherId: TEACHER_ID },
          });
          const update = tx.teachingRequirement.update.mock.invocationCallOrder[0]!;
          const moved = tx.teachingRequirementPlacement.updateMany.mock.invocationCallOrder[0]!;
          expect(moved).toBeGreaterThan(update);
          // The row's UPDATE is a set statement now (a Prisma.Sql); the database's judgement is a tagged template.
          const statements = tx.$executeRaw.mock.calls.map((call: unknown[]) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : (call[0] as { sql: string }).sql));
          expect(statements.some((sql: string) => sql.startsWith('SET CONSTRAINTS') && sql.endsWith('IMMEDIATE'))).toBe(true);
        });

        it('hands the förläggningar of EVERY row of the file on, in one move per new lead, after the rows are written', async () => {
          // Two posts of the file change lead; each has a förläggning of the old lead. The moves are collected over the whole file
          // (toMove), so a file that changes many posts moves every one of them: one dropped is a refusal at the database's judgement.
          arrangeRows(tx.teachingRequirement.findMany, [
            sharedPost(),
            stored({ id: 'req-2', studentGroupId: GROUP_7B, teacherId: CO_TEACHER_ID, shares: [{ teacherId: SHARER, lessons: 1, minutes: 60 }] }),
          ]);
          tx.teachingRequirementPlacement.findMany.mockResolvedValue([
            placement('p-1', CO_TEACHER_ID, 2),
            placement('p-2', SHARER, 4),
            { ...placement('p-3', CO_TEACHER_ID, 3), requirementId: 'req-2' },
            { ...placement('p-4', SHARER, 5), requirementId: 'req-2' },
          ]);
          tx.teachingRequirementPlacement.updateMany.mockResolvedValue({ count: 2 });

          const report = await run(row({ teacherEmail: 'karin@example.com' }), row({ groupName: '7B', teacherEmail: 'karin@example.com' }));

          expect(report).toMatchObject({ updated: 2, errors: [] });
          expect(tx.teachingRequirementPlacement.updateMany).toHaveBeenCalledTimes(1);
          expect(tx.teachingRequirementPlacement.updateMany).toHaveBeenCalledWith({
            where: { id: { in: ['p-1', 'p-3'] } },
            data: { teacherId: TEACHER_ID },
          });
        });

        it('is a row error naming the förläggning when the row leaves the lead fewer lessons than are placed, and writes nothing', async () => {
          arrangeRows(tx.teachingRequirement.findMany, [sharedPost()]);
          tx.teachingRequirementPlacement.findMany.mockResolvedValue([placement('p-1', CO_TEACHER_ID, 2), placement('p-2', CO_TEACHER_ID, 3)]);

          const report = await run(row({ teacherEmail: 'bo@example.com', lessonsPerWeek: 2 }));

          expect(report.errors).toEqual([{ row: 1, message: expect.stringMatching(/^Förläggningen onsdag 10:00–11:00 måste ändras först\./) }]);
          expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
          expect(tx.teachingRequirementPlacement.updateMany).not.toHaveBeenCalled();
        });

        it('reads no förläggning for a year whose posts share nothing', async () => {
          arrangeRows(tx.teachingRequirement.findMany, [stored({ teacherId: CO_TEACHER_ID })]);
          await run(row({ teacherEmail: 'karin@example.com' }));
          expect(tx.teachingRequirementPlacement.findMany).not.toHaveBeenCalled();
        });
      });

      it('an unknown CO-teacher email is a row error that says which column it was', async () => {
        const report = await run(
          row({ teacherEmail: 'karin@example.com', coTeacherEmail: 'ghost@example.com' }),
        );

        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('medlärare') },
        ]);
        expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
      });

      it('asks the database for teachers case-insensitively — the map alone cannot save a mixed-case stored address', async () => {
        tx.user.findMany.mockResolvedValue([
          { id: TEACHER_ID, email: 'Karin@Example.com' },
        ]);

        const report = await run(row({ teacherEmail: 'KARIN@EXAMPLE.COM' }));

        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.user.findMany).toHaveBeenCalledWith({
          where: {
            // A teacher, or an administrator who teaches (Users.teaches): the file names a post's teacher by e-mail.
            OR: [{ role: 'TEACHER' }, { role: 'SCHOOL_ADMIN', teaches: true }],
            isActive: true,
            email: expect.objectContaining({
              in: ['karin@example.com'],
              mode: 'insensitive',
            }),
          },
          select: { id: true, email: true },
        });
      });

      it('finds an administrator who teaches as the post’s teacher, and says "ingen aktiv lärare" only for the rest', async () => {
        // The database answers what the where asks: a teaching administrator is in the answer because the where names them.
        tx.user.findMany.mockResolvedValue([{ id: TEACHER_ID, email: 'rektor@example.com' }]);
        const report = await run(row({ teacherEmail: 'rektor@example.com' }));
        expect(report).toMatchObject({ created: 1, errors: [] });
        const where = (tx.user.findMany.mock.calls.at(-1)![0] as { where: { OR: unknown[] } }).where;
        expect(where.OR).toContainEqual({ role: 'SCHOOL_ADMIN', teaches: true });
      });

      it('resolves teacher and co-teacher addresses written with spaces around them', async () => {
        const report = await run(
          row({ teacherEmail: ' karin@example.com ', coTeacherEmail: 'bo@example.com  ' }),
        );

        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.teachingRequirement.create.mock.calls[0][0].data).toMatchObject({
          teacherId: TEACHER_ID,
          coTeacherId: CO_TEACHER_ID,
        });
      });

      it('a file with no teacher columns at all asks for no teachers and leaves the requirement unassigned', async () => {
        const report = await run(row(), row({ subject: 'SV' }));

        expect(report).toMatchObject({ created: 2, errors: [] });
        expect(tx.user.findMany).not.toHaveBeenCalled();
        expect(tx.teachingRequirement.create.mock.calls[0][0].data).toMatchObject({
          teacherId: null,
          coTeacherId: null,
        });
      });
    });

    describe('the period', () => {
      it('a date outside the läsår fails THAT row, with its number — one typo must not cost the other rows', async () => {
        const report = await run(
          row({ startDate: '2027-08-01' }), // next year entirely
          row({ subject: 'SV', startDate: '2026-09-01', endDate: '2026-12-20' }),
        );

        expect(report.created).toBe(1);
        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('2027-08-01') },
        ]);
        expect(report.errors[0]!.message).toContain('2026-08-17');
      });

      it('an end date before the start date is a row error', async () => {
        const report = await run(
          row({ startDate: '2026-12-20', endDate: '2026-09-01' }),
        );

        expect(report.created).toBe(0);
        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('2026-09-01') },
        ]);
      });

      it('does not read the academic year at all when no row states a period', async () => {
        await run(row(), row({ subject: 'SV' }));

        // Nor lock it: an upload that dates nothing cannot strand anything, so
        // it has no reason to hold up a year PATCH for its whole run.
        expect(queryRaw).not.toHaveBeenCalled();
      });

      it('says nothing about a year the caller cannot see, and lets the foreign key refuse the row', async () => {
        // Under RLS a year belonging to another school reads as null. Answering
        // "outside its year" would confirm that it exists; the composite
        // foreign key on the insert is what refuses it. Same silence as
        // TeachingRequirementsService.assertPeriodFitsYear.
        years = [];

        const report = await run(row({ startDate: '2027-08-01' }));

        expect(report.errors).toEqual([]);
        expect(report.created).toBe(1);
      });

      it('says which date falls outside which läsår, in dates a school reads', async () => {
        // A row stating only a start date is checked as well.
        const report = await run(row({ startDate: '2027-08-01' }));

        expect(report.errors).toEqual([
          {
            row: 1,
            message: 'Startdatumet (2027-08-01) ligger utanför läsåret (2026-08-17–2027-06-11).',
          },
        ]);
        expect(queryRaw.mock.calls.map((call) => call.slice(1))).toEqual([[YEAR_ID]]);
      });

      it('checks a dated row against the year even when the other rows state no period', async () => {
        const report = await run(row(), row({ subject: 'SV', endDate: '2027-07-01' }));

        expect(report.created).toBe(1);
        expect(report.errors).toEqual([
          { row: 2, message: expect.stringContaining('2027-07-01') },
        ]);
      });

      it('accepts a period that spans the läsår exactly, first day to last', async () => {
        const report = await run(row({ startDate: '2026-08-17', endDate: '2027-06-11' }));

        expect(report).toMatchObject({ created: 1, errors: [] });
      });

      it('refuses a start date the day before the läsår begins', async () => {
        const report = await run(row({ startDate: '2026-08-16' }));

        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('2026-08-16') },
        ]);
      });

      it('accepts a period of a single day', async () => {
        const report = await run(row({ startDate: '2026-10-05', endDate: '2026-10-05' }));

        expect(report).toMatchObject({ created: 1, errors: [] });
      });

      // Every dated row is measured against bounds read once, before the first
      // write. A year PATCH counts only committed periods, so one committing
      // between that read and the upload's commit counts none of these rows and
      // strands them. FOR SHARE is what the PATCH's FOR NO KEY UPDATE waits on,
      // and it holds only while the transaction that took it is open: the one
      // that writes every row.
      it('reads the year FOR SHARE once, before the first write, in the transaction that writes every row', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored({ subjectId: SUBJ_SV })]);
        const ranIn = transactionsOf(prisma);
        const readIn = ranIn(queryRaw);
        const createdIn = ranIn(tx.teachingRequirement.create);
        const updatedIn = ranIn(tx.teachingRequirement.update);

        const report = await run(
          row({ startDate: '2026-09-01' }),
          row({ subject: 'SV', endDate: '2027-01-15' }),
        );

        expect(report).toEqual({ created: 1, updated: 1, skipped: 0, errors: [], warnings: [] });
        expect(readIn).toEqual([expect.stringMatching(/^withRls#\d+$/)]);
        expect(createdIn).toEqual(readIn);
        expect(updatedIn).toEqual(readIn);
        const [call] = queryRaw.mock.calls;
        expect(rawSql(call)).toMatch(
          /SELECT "startDate", "endDate"\s+FROM "AcademicYears"\s+WHERE "id" = \?::uuid\s+FOR SHARE/,
        );
        expect(call.slice(1)).toEqual([YEAR_ID]);
        expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
          tx.teachingRequirement.create.mock.invocationCallOrder[0],
        );
      });
    });

    describe('duplicates inside the file', () => {
      it('flags the second row for a group and subject, naming the number of the first', async () => {
        const report = await run(
          row({ subject: 'MA' }),
          row({ subject: 'SV' }),
          row({ subject: 'Matematik' }), // same pair as row 1, written by name
        );

        expect(report.created).toBe(2);
        expect(report.errors).toEqual([
          { row: 3, message: expect.stringContaining('rad 1') },
        ]);
        expect(tx.teachingRequirement.create).toHaveBeenCalledTimes(2);
      });

      it('a first row that failed on its teacher still claims the pair — the duplicate is a defect in the file either way', async () => {
        const report = await run(
          row({ teacherEmail: 'ghost@example.com' }),
          row(),
        );

        expect(report.created).toBe(0);
        expect(report.errors).toEqual([
          { row: 1, message: expect.stringContaining('ghost@example.com') },
          { row: 2, message: expect.stringContaining('rad 1') },
        ]);
      });
    });

    describe('created / updated / skipped', () => {
      it('an existing row the file changes is UPDATED, by id and with every column the row states', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored()]);

        const report = await run(
          row({ lessonsPerWeek: 4, teacherEmail: 'karin@example.com' }),
        );

        expect(report).toEqual({ created: 0, updated: 1, skipped: 0, errors: [], warnings: [] });
        expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
        expect(tx.teachingRequirement.update).toHaveBeenCalledWith({
          where: { id: 'req-1' },
          data: {
            teacherId: TEACHER_ID,
            coTeacherId: null,
            teacherLoadPercent: 100,
            coTeacherLoadPercent: 100,
            lessonsPerWeek: 4,
            minutesPerLesson: 60,
            minutesBefore: 0,
            minutesAfter: 0,
            recurrence: 'ALL_WEEKS',
            startDate: null,
            endDate: null,
          },
        });
      });

      it('an identical row is SKIPPED, not counted as an update — the number is what tells a school the upload did something', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ teacherId: TEACHER_ID }),
        ]);

        const report = await run(row({ teacherEmail: 'karin@example.com' }));

        expect(report).toEqual({ created: 0, updated: 0, skipped: 1, errors: [], warnings: [] });
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      it('an unchanged PERIOD is compared by day, not by Date identity — Prisma hands back a fresh object per read', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({
            startDate: new Date('2026-09-01T00:00:00.000Z'),
            endDate: new Date('2026-12-20T00:00:00.000Z'),
          }),
        ]);

        const report = await run(
          row({ startDate: '2026-09-01', endDate: '2026-12-20' }),
        );

        expect(report).toEqual({ created: 0, updated: 0, skipped: 1, errors: [], warnings: [] });
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      it('a moved end date alone is enough to count as an update', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ endDate: new Date('2026-12-20T00:00:00.000Z') }),
        ]);

        const report = await run(row({ endDate: '2027-01-15' }));

        expect(report).toMatchObject({ updated: 1, skipped: 0 });
      });

      it('a cleared column clears the stored value — within a row the file is what is true', async () => {
        // Otherwise a teacher or a period entered by mistake could never be
        // taken back by editing the file, only in the UI, and re-uploading an
        // edited timplan would be half a mechanism.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({
            teacherId: TEACHER_ID,
            startDate: new Date('2026-09-01T00:00:00.000Z'),
          }),
        ]);

        const report = await run(row({ teacherEmail: null, startDate: null }));

        expect(report).toMatchObject({ updated: 1 });
        expect(tx.teachingRequirement.update.mock.calls[0][0].data).toMatchObject({
          teacherId: null,
          startDate: null,
        });
      });

      /*
       * A COLUMN THE FILE NEVER HAD is a different silence from an empty cell,
       * and the one above is the only one the file gets to be authoritative
       * about.
       *
       * A school's own spreadsheet is usually just the four required columns —
       * the teachers and the terms were set in the app, not in Excel. Uploading
       * it to correct a lesson count used to strip the teacher, the co-teacher
       * and the whole period off every requirement it matched, and report
       * `updated` with no errors. Nothing on any screen said so.
       *
       * The rows cannot carry the distinction: the ValidationPipe runs
       * class-transformer, which materialises every declared property, so a row
       * posted without `teacherEmail` arrives here holding `undefined` under
       * that very key. The file's column set travels separately, and these
       * tests are what hold the two silences apart.
       */
      it('leaves the teacher alone when the file had no teacher columns', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ teacherId: TEACHER_ID, coTeacherId: CO_TEACHER_ID }),
        ]);

        const report = await runWithColumns(
          [],
          row({ lessonsPerWeek: 4, teacherEmail: null, coTeacherEmail: null }),
        );

        expect(report).toMatchObject({ updated: 1 });
        const { data } = tx.teachingRequirement.update.mock.calls[0][0];
        expect(data).toEqual({ lessonsPerWeek: 4, minutesPerLesson: 60 });
      });

      it('leaves an alternating course alternating when the file had no veckor column', async () => {
        // "Slöjd udda veckor" becoming "slöjd every week" doubles the subject's
        // hours and the next generation packs twice the lessons — from an
        // upload that only meant to change a number in another column.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ recurrence: 'ODD_WEEKS' }),
        ]);

        const report = await runWithColumns([], row({ lessonsPerWeek: 4 }));

        expect(report).toMatchObject({ updated: 1 });
        expect(tx.teachingRequirement.update.mock.calls[0][0].data).not.toHaveProperty(
          'recurrence',
        );
      });

      it('leaves a half-term period standing when the file had no date columns', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({
            startDate: new Date('2027-01-11T00:00:00.000Z'),
            endDate: new Date('2027-06-11T00:00:00.000Z'),
          }),
        ]);

        const report = await runWithColumns(
          ['teacherEmail', 'coTeacherEmail', 'recurrence'],
          row({ lessonsPerWeek: 4 }),
        );

        const { data } = tx.teachingRequirement.update.mock.calls[0][0];
        expect(data).not.toHaveProperty('startDate');
        expect(data).not.toHaveProperty('endDate');
        expect(report).toMatchObject({ updated: 1 });
      });

      it('counts a four-column file that changes nothing as skipped, not updated', async () => {
        // The count is what a school reads to decide whether the upload did
        // what they meant. Comparing fields the upload will not write would
        // report "updated" for a file that altered nothing.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({
            teacherId: TEACHER_ID,
            recurrence: 'EVEN_WEEKS',
            endDate: new Date('2027-06-11T00:00:00.000Z'),
          }),
        ]);

        const report = await runWithColumns([], row());

        expect(report).toMatchObject({ created: 0, updated: 0, skipped: 1 });
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      it('reads a missing columns key as "change nothing else"', async () => {
        // The recoverable direction. A caller that forgets the key writes too
        // little, which is visible and fixable by uploading the full file; the
        // other reading empties five fields across a läsår.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ teacherId: TEACHER_ID }),
        ]);

        const report = await service.importRequirements(
          { academicYearId: YEAR_ID, rows: [row({ lessonsPerWeek: 4 })] },
          testUser(),
        );

        expect(report).toMatchObject({ updated: 1 });
        expect(tx.teachingRequirement.update.mock.calls[0][0].data).toEqual({
          lessonsPerWeek: 4,
          minutesPerLesson: 60,
        });
      });

      /*
       * Every field the comparison claims to look at, one at a time.
       *
       * The suite pinned two of seven: five of them could be struck out of
       * `requirementIsUnchanged` and stay green, which turns "0 updated" — the
       * number a school reads to decide whether the upload did what they meant
       * — into a number that means nothing.
       */
      it.each([
        ['teacher', { teacherId: TEACHER_ID }, { teacherEmail: null }],
        ['co-teacher', { coTeacherId: CO_TEACHER_ID }, { coTeacherEmail: null }],
        ['lesson count', { lessonsPerWeek: 5 }, { lessonsPerWeek: 3 }],
        ['lesson length', { minutesPerLesson: 45 }, { minutesPerLesson: 60 }],
        ['recurrence', { recurrence: 'ODD_WEEKS' }, { recurrence: 'ALL_WEEKS' }],
        [
          'start date',
          { startDate: new Date('2026-09-01T00:00:00.000Z') },
          { startDate: null },
        ],
        [
          'end date',
          { endDate: new Date('2027-03-27T00:00:00.000Z') },
          { endDate: null },
        ],
      ])(
        'a differing %s alone is enough to count as an update',
        async (_field, storedOverride, rowOverride) => {
          arrangeRows(tx.teachingRequirement.findMany, [
            stored(storedOverride),
          ]);

          const report = await run(row(rowOverride as Partial<ImportRequirementRowDto>));

          expect(report).toMatchObject({ updated: 1, skipped: 0 });
          expect(tx.teachingRequirement.update).toHaveBeenCalledTimes(1);
        },
      );

      it('counts an untouched re-upload of the full file as skipped', async () => {
        // The other half: with every field equal, nothing may be written. A
        // comparison that always returns false would pass the seven above.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({
            teacherId: TEACHER_ID,
            coTeacherId: CO_TEACHER_ID,
            recurrence: 'ODD_WEEKS',
            startDate: new Date('2026-09-01T00:00:00.000Z'),
            endDate: new Date('2027-03-27T00:00:00.000Z'),
          }),
        ]);

        const report = await run(
          row({
            teacherEmail: 'karin@example.com',
            coTeacherEmail: 'bo@example.com',
            recurrence: 'ODD_WEEKS',
            startDate: '2026-09-01',
            endDate: '2027-03-27',
          }),
        );

        expect(report).toMatchObject({ created: 0, updated: 0, skipped: 1 });
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      it('never deletes: a requirement absent from the file is left standing and counted nowhere', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored(),
          stored({ id: 'req-2', subjectId: SUBJ_SV, lessonsPerWeek: 5 }),
        ]);

        const report = await run(row({ lessonsPerWeek: 4 }));

        expect(report).toEqual({ created: 0, updated: 1, skipped: 0, errors: [], warnings: [] });
        expect(tx.teachingRequirement.delete).not.toHaveBeenCalled();
        expect(tx.teachingRequirement.deleteMany).not.toHaveBeenCalled();
        expect(tx.teachingRequirement.update).toHaveBeenCalledTimes(1);
      });

      it('created + updated + skipped + errors accounts for every input row', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored(), // 7A/MA, unchanged by row 1
          stored({ id: 'req-2', subjectId: SUBJ_SV, lessonsPerWeek: 5 }), // changed by row 2
        ]);

        const rows = [
          row(), // skipped: identical
          row({ subject: 'Svenska', lessonsPerWeek: 4 }), // updated
          row({ groupName: '7B', subject: 'SV' }), // created
          row({ groupName: '9Z' }), // error: unknown group
          row({ subject: 'MA' }), // error: duplicate of row 1
        ];
        const report = await service.importRequirements(
          { academicYearId: YEAR_ID, rows },
          testUser(),
        );

        expect(report.created).toBe(1);
        expect(report.updated).toBe(1);
        expect(report.skipped).toBe(1);
        expect(report.errors.map((error) => error.row)).toEqual([4, 5]);
        expect(
          report.created +
            report.updated! +
            report.skipped +
            report.errors.length,
        ).toBe(rows.length);
      });
    });

    /*
     * Ombyte och dusch through the file.
     *
     * The two columns are the CSV round trip's own half of the pupil buffer, and
     * they meet both silences the block above is about: a file that HAS the
     * columns and leaves a cell blank says 0, and a file that never had them says
     * nothing at all. The first is what makes an ombyte removable by editing the
     * spreadsheet; the second is what keeps a four-column file from sending a
     * class to matematik straight out of duschen.
     */
    describe('ombyte och dusch (minutesBefore / minutesAfter)', () => {
      it('writes both buffers from a file that carries the columns', async () => {
        const report = await run(row({ minutesBefore: 10, minutesAfter: 20 }));

        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.teachingRequirement.create.mock.calls[0][0].data).toMatchObject({
          minutesBefore: 10,
          minutesAfter: 20,
        });
      });

      it('writes 0 on a create even when the file has neither column', async () => {
        // The schema defaults both to 0, so this is belt and braces on purpose:
        // the row the import creates is the row the method describes, and an
        // omitted column must not leave the two numbers to be inferred.
        const report = await runWithColumns([], row());

        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.teachingRequirement.create.mock.calls[0][0].data).toMatchObject({
          minutesBefore: 0,
          minutesAfter: 0,
        });
      });

      it('reads an EMPTY cell in a column the file has as 0, and clears a stored buffer with it', async () => {
        // Otherwise an ombyte entered by mistake could only be taken back in the
        // app, and re-uploading a corrected timplan would be half a mechanism —
        // the same argument the teacher and the period columns already make.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ minutesBefore: 10, minutesAfter: 20 }),
        ]);

        // The browser spells an empty cell as an omitted key or a null; both
        // arrive here as "no number in a column that exists".
        const report = await run(row({ minutesBefore: undefined, minutesAfter: null }));

        expect(report).toMatchObject({ updated: 1, errors: [] });
        expect(tx.teachingRequirement.update.mock.calls[0][0].data).toMatchObject({
          minutesBefore: 0,
          minutesAfter: 0,
        });
      });

      it('leaves a stored ombyte standing when the file had no ombyte columns', async () => {
        // The silent loss this guard exists for: a school sets 20 minutes of
        // dusch on idrotten in the app, then uploads its own four-column
        // spreadsheet to fix one lesson count. Zeroing the buffer here would put
        // the class in its next lesson while it is still in omklädningsrummet,
        // under a report that says "updated" and lists no errors.
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ minutesBefore: 10, minutesAfter: 20 }),
        ]);

        const report = await runWithColumns([], row({ lessonsPerWeek: 4 }));

        expect(report).toMatchObject({ updated: 1 });
        const { data } = tx.teachingRequirement.update.mock.calls[0][0];
        expect(data).toEqual({ lessonsPerWeek: 4, minutesPerLesson: 60 });
      });

      it.each<[string, Partial<ImportRequirementRowDto>]>([
        ['ombyte before', { minutesBefore: 10 }],
        ['dusch after', { minutesAfter: 20 }],
      ])('a differing %s alone is enough to count as an update', async (_case, patch) => {
        arrangeRows(tx.teachingRequirement.findMany, [stored()]);

        const report = await run(row(patch));

        expect(report).toMatchObject({ created: 0, updated: 1, skipped: 0 });
      });

      it('an unchanged buffer is SKIPPED — a re-upload of an idrottstimplan reports 0 updated', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [
          stored({ minutesBefore: 10, minutesAfter: 20 }),
        ]);

        const report = await run(row({ minutesBefore: 10, minutesAfter: 20 }));

        expect(report).toMatchObject({ created: 0, updated: 0, skipped: 1, errors: [] });
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      it('reads the stored buffers, or every unchanged row would look changed', async () => {
        // The select is what makes the comparison possible at all: a column the
        // query does not ask for comes back undefined, which never equals the
        // 0 the file states.
        await run(row());

        expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            select: expect.objectContaining({ minutesBefore: true, minutesAfter: true }),
          }),
        );
      });
    });

    describe('vad varje lärare belastas med (teacherLoadPercent / coTeacherLoadPercent)', () => {
      it('writes both percentages from a file that carries the columns', async () => {
        const report = await run(
          row({ teacherEmail: 'karin@example.com', coTeacherEmail: 'bo@example.com', teacherLoadPercent: 200, coTeacherLoadPercent: 0 }),
        );
        expect(report).toMatchObject({ created: 1, errors: [] });
        expect(tx.teachingRequirement.create.mock.calls[0][0].data).toMatchObject({
          teacherLoadPercent: 200,
          coTeacherLoadPercent: 0,
        });
      });

      it('writes 100 on a create when the file has neither column', async () => {
        await runWithColumns([], row());
        expect(tx.teachingRequirement.create.mock.calls[0][0].data).toMatchObject({
          teacherLoadPercent: 100,
          coTeacherLoadPercent: 100,
        });
      });

      it('reads an EMPTY cell in a column the file has as 100, and restores a stored 50 with it', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored({ coTeacherLoadPercent: 50 })]);
        const report = await run(row({ coTeacherLoadPercent: null }));
        expect(report).toMatchObject({ updated: 1, errors: [] });
        expect(tx.teachingRequirement.update.mock.calls[0][0].data).toMatchObject({
          teacherLoadPercent: 100,
          coTeacherLoadPercent: 100,
        });
      });

      it('leaves a stored percentage standing when the file had no such column', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored({ coTeacherLoadPercent: 50 })]);
        const report = await runWithColumns([], row({ lessonsPerWeek: 4 }));
        expect(report).toMatchObject({ updated: 1 });
        expect(tx.teachingRequirement.update.mock.calls[0][0].data).toEqual({ lessonsPerWeek: 4, minutesPerLesson: 60 });
      });

      it('counts a changed percentage alone as an update, and an unchanged one as skipped', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored({ teacherLoadPercent: 50 })]);
        await expect(run(row({ teacherLoadPercent: 75 }))).resolves.toMatchObject({ updated: 1, skipped: 0 });
        tx.teachingRequirement.update.mockClear();
        await expect(run(row({ teacherLoadPercent: 50 }))).resolves.toMatchObject({ updated: 0, skipped: 1 });
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
      });

      it('reads the stored percentages, or every unchanged row would look changed', async () => {
        await run(row());
        expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            select: expect.objectContaining({ teacherLoadPercent: true, coTeacherLoadPercent: true }),
          }),
        );
      });
    });

    it('403s a principal with no school before touching the database', async () => {
      await expect(
        service.importRequirements({ academicYearId: YEAR_ID, rows: [row()] }, schoolless()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    /*
     * The staffing policy per row. WARN saves the row and lists the finding;
     * REFUSE makes the row an error and the rest of the file proceeds; the rows
     * are judged in file order with the earlier ones counted.
     */
    describe('lektionslängder (lessonLengths)', () => {
      const SPLIT = { lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] };
      const WITH_LENGTHS = [...ALL_COLUMNS, 'lessonLengths'] as ImportRequirementsDto['columns'];
      const updated = () => tx.teachingRequirement.update.mock.calls[0]?.[0] as { data: Record<string, unknown> } | undefined;

      it('an old file repeating a split row’s count and longest keeps the split, and is SKIPPED', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored(SPLIT)]);

        const report = await run(row({ lessonsPerWeek: 2, minutesPerLesson: 80 }));

        expect(report).toMatchObject({ updated: 0, skipped: 1, errors: [] });
      });

      it('an old file changing another column of a split row writes the same scalars and no list', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored(SPLIT)]);

        const report = await run(row({ lessonsPerWeek: 2, minutesPerLesson: 80, teacherEmail: 'karin@example.com' }));

        expect(report).toMatchObject({ updated: 1 });
        expect(updated()!.data).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 80, teacherId: TEACHER_ID });
        expect(updated()!.data).not.toHaveProperty('lessonLengths');
      });

      it('an old file stating other figures on a split row makes it uniform, clearing the list with them', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored(SPLIT)]);

        await run(row({ lessonsPerWeek: 3, minutesPerLesson: 60 }));

        expect(updated()!.data).toMatchObject({ lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [] });
      });

      it('a filled cell is the row: a uniform row becomes 1 × 80 + 1 × 40', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored()]);

        const report = await runWithColumns(WITH_LENGTHS, row({ ...SPLIT, lessonLengths: [40, 80] }));

        expect(report).toMatchObject({ updated: 1, errors: [] });
        expect(updated()!.data).toMatchObject(SPLIT);
      });

      it('the same list as stored is SKIPPED', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored(SPLIT)]);

        const report = await runWithColumns(WITH_LENGTHS, row(SPLIT));

        expect(report).toMatchObject({ updated: 0, skipped: 1 });
      });

      it('an empty cell in a file with the column makes a split row uniform as the row says', async () => {
        arrangeRows(tx.teachingRequirement.findMany, [stored(SPLIT)]);

        await runWithColumns(WITH_LENGTHS, row({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [] }));

        expect(updated()!.data).toMatchObject({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [] });
      });

      it('creates a split row with its list, and a uniform one from an old file without the key', async () => {
        await runWithColumns(WITH_LENGTHS, row({ ...SPLIT, groupName: '7A' }));
        await run(row({ groupName: '7B' }));

        const [split, uniform] = tx.teachingRequirement.create.mock.calls.map(
          ([call]) => (call as { data: Record<string, unknown> }).data,
        );
        expect(split).toMatchObject(SPLIT);
        expect(uniform).toMatchObject({ lessonsPerWeek: 3, minutesPerLesson: 60 });
        expect(uniform).not.toHaveProperty('lessonLengths');
      });

      it.each<[string, Partial<ImportRequirementRowDto>, RegExp]>([
        ['figures that contradict the cell', { lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [80, 40] },
          /^lektionslangder är 2 lektioner med längsta 80 minuter, men raden säger 3 × 60\./],
        ['a fourth different length', { lessonsPerWeek: 4, minutesPerLesson: 90, lessonLengths: [90, 80, 60, 40] },
          /^lektionslangder: högst tre olika lektionslängder/],
        ['a length between slots', { lessonsPerWeek: 2, minutesPerLesson: 60, lessonLengths: [60, 42] },
          /Lektionslängden 42 minuter i lektionslangder .* Närmast är 40 eller 45 minuter\./],
      ])('a row error, and nothing written, for %s', async (_case, overrides, message) => {
        arrangeRows(tx.teachingRequirement.findMany, [stored()]);

        const report = await runWithColumns(WITH_LENGTHS, row(overrides));

        expect(report.errors).toEqual([{ row: 1, message: expect.stringMatching(message) }]);
        expect(tx.teachingRequirement.update).not.toHaveBeenCalled();
        expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
      });
    });

    describe('the staffing policy, per row', () => {
      const POST_KARIN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
      const POST_BO = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

      const arrange = (world: StaffingWorld = {}) =>
        givenStaffingWorld(
          tx,
          {
            groups: [
              { id: GROUP_7A, name: '7A', gradeLevel: 7 },
              { id: GROUP_7B, name: '7B', gradeLevel: 7 },
            ],
            subjects: [
              { id: SUBJ_MA, name: 'Matematik', code: 'MA' },
              { id: SUBJ_SV, name: 'Svenska', code: 'SV' },
            ],
            employments: [
              { id: POST_KARIN, userId: TEACHER_ID },
              { id: POST_BO, userId: CO_TEACHER_ID },
            ],
            qualifications: [
              { userId: TEACHER_ID, subjectId: SUBJ_MA, minGradeLevel: 7, maxGradeLevel: 9 },
              { userId: TEACHER_ID, subjectId: SUBJ_SV, minGradeLevel: 7, maxGradeLevel: 9 },
            ],
            ...world,
          },
          (...call) => Promise.resolve(lockingRead(YEARS, years, call)),
        );

      it('WARN: saves the row and lists the finding with its code, params and Swedish', async () => {
        arrange();

        const report = await run(row({ teacherEmail: 'bo@example.com' }));

        expect(report.created).toBe(1);
        expect(report.errors).toEqual([]);
        expect(report.warnings).toEqual([
          {
            row: 1,
            code: 'STAFF_TEACHER_NOT_QUALIFIED',
            params: { role: 'TEACHER', subject: 'Matematik', grades: '7' },
            message: 'Läraren saknar behörighet i Matematik för åk 7.',
          },
        ]);
      });

      it('REFUSE: the row is an error, nothing is written for it, and the rest of the file proceeds', async () => {
        arrange({ policy: { qualificationMode: 'REFUSE' } });

        const report = await run(
          row({ teacherEmail: 'bo@example.com' }),
          row({ groupName: '7B', teacherEmail: 'karin@example.com' }),
        );

        expect(report).toMatchObject({
          created: 1,
          errors: [{ row: 1, message: 'Läraren saknar behörighet i Matematik för åk 7.' }],
          warnings: [],
        });
        expect(tx.teachingRequirement.create).toHaveBeenCalledTimes(1);
        expect(tx.teachingRequirement.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ studentGroupId: GROUP_7B, teacherId: TEACHER_ID }),
        });
      });

      it('counts the earlier rows of the file: the row that takes the teacher past the limit is the one refused', async () => {
        arrange({ policy: { overAllocationMode: 'REFUSE' } });
        tx.teachingRequirement.create.mockImplementation(({ data }: { data: { studentGroupId: string; subjectId: string } }) =>
          Promise.resolve({ id: `created-${data.studentGroupId}-${data.subjectId}` }),
        );

        // 4 × 120 = 480 a row against Karin's 1 000 (limit 1 100): 480, 960,
        // then 1 440 on the third.
        const report = await run(
          row({ lessonsPerWeek: 4, minutesPerLesson: 120, teacherEmail: 'karin@example.com' }),
          row({ subject: 'SV', lessonsPerWeek: 4, minutesPerLesson: 120, teacherEmail: 'karin@example.com' }),
          row({ groupName: '7B', lessonsPerWeek: 4, minutesPerLesson: 120, teacherEmail: 'karin@example.com' }),
        );

        expect(report.created).toBe(2);
        expect(report.errors).toEqual([
          {
            row: 3,
            message:
              'Läraren skulle få 1440 min/v mot riktmärket 1000 min/v (gränsen är 1100 min/v med 10 % tolerans).',
          },
        ]);
      });

      it('charges a split row its lengths: 2 × 120 + 2 × 60 is 360, not 480', async () => {
        arrange({ policy: { overAllocationMode: 'REFUSE' } });
        tx.teachingRequirement.create.mockImplementation(({ data }: { data: { studentGroupId: string; subjectId: string } }) =>
          Promise.resolve({ id: `created-${data.studentGroupId}-${data.subjectId}` }),
        );
        const split = { lessonsPerWeek: 4, minutesPerLesson: 120, lessonLengths: [120, 120, 60, 60], teacherEmail: 'karin@example.com' };

        // Read as 4 × 120 each row is 480 and the third is refused at 1 440;
        // read by their lengths each is 360, 1 080 in all, inside the 1 100.
        const report = await runWithColumns(
          [...ALL_COLUMNS, 'lessonLengths'],
          row({ ...split }),
          row({ ...split, subject: 'SV' }),
          row({ ...split, groupName: '7B' }),
        );

        expect(report).toMatchObject({ created: 3, errors: [] });
      });

      it('locks, once and before the year is read, the posts of every teacher a row can end up with', async () => {
        const handle = arrange({
          requirements: [
            // Stored, Bo's: the file raises its lessons without naming a
            // teacher, which still adds to Bo's load.
            {
              id: 'req-1',
              subjectId: SUBJ_SV,
              studentGroupId: GROUP_7A,
              teacherId: CO_TEACHER_ID,
              coTeacherId: null,
              lessonsPerWeek: 3,
              minutesPerLesson: 60,
            },
          ],
          // Bo's behörighet is not the question here.
          policy: { qualificationMode: 'OFF' },
        });
        tx.user.findMany.mockResolvedValue([]);

        const report = await runWithColumns(
          ['recurrence'],
          row({ subject: 'SV', lessonsPerWeek: 5 }),
        );

        expect(report.updated).toBe(1);
        expect(handle.locked).toEqual([[POST_BO]]);
        expect(handle.order.indexOf('lock')).toBeLessThan(handle.order.indexOf('year'));
      });

      it('a file naming no teacher and touching no staffed row asks nothing', async () => {
        const handle = arrange({ policy: { overAllocationMode: 'REFUSE', qualificationMode: 'REFUSE' } });
        tx.user.findMany.mockResolvedValue([]);

        const report = await run(row());

        expect(report).toMatchObject({ created: 1, errors: [], warnings: [] });
        expect(handle.locked).toEqual([]);
        expect(tx.staffingPolicy.findUnique).not.toHaveBeenCalled();
      });

      it('OFF: no row is judged, whatever it assigns', async () => {
        arrange({ policy: { qualificationMode: 'OFF', overAllocationMode: 'OFF' } });

        const report = await run(
          row({ lessonsPerWeek: 20, minutesPerLesson: 120, teacherEmail: 'bo@example.com' }),
        );

        expect(report).toMatchObject({ created: 1, errors: [], warnings: [] });
        expect(tx.academicYear.findUnique).not.toHaveBeenCalled();
      });
    });
  });

  describe('importTeacherDuties', () => {
    const KARIN = 'ccccccc1-0000-4000-8000-000000000001';
    const BO = 'ccccccc2-0000-4000-8000-000000000002';
    const SUBJ_MA = 'bbbbbbb1-0000-4000-8000-000000000001';
    const ALL = ['teacherEmail', 'kind', 'label', 'minutesPerWeek', 'countsAsTeaching', 'subject', 'groupName', 'note'] as const;

    /** Users as the upload re-reads its teachers: by id list, FOR NO KEY UPDATE. */
    let lockedRoles: Record<string, string>;
    let queryRaw: jest.Mock;

    const row = (overrides: Partial<ImportTeacherDutyRowDto> = {}): ImportTeacherDutyRowDto => ({
      teacherEmail: 'karin@example.com',
      kind: 'MENTORSKAP',
      label: 'Mentor 7A',
      minutesPerWeek: 60,
      countsAsTeaching: null,
      subject: null,
      groupName: '7A',
      note: null,
      ...overrides,
    });
    const stored = (overrides: Record<string, unknown> = {}) => ({
      id: 'duty-1',
      userId: KARIN,
      kind: 'MENTORSKAP',
      label: 'Mentor 7A',
      minutesPerWeek: 60,
      countsAsTeaching: false,
      subjectId: null,
      studentGroupId: GROUP_7A,
      note: null,
      ...overrides,
    });
    const run = (rows: ImportTeacherDutyRowDto[], columns: readonly string[] = ALL) =>
      service.importTeacherDuties(
        { academicYearId: YEAR_ID, columns: [...columns] as never, rows },
        testUser(),
      );

    beforeEach(() => {
      tx.user.findMany.mockResolvedValue([
        { id: KARIN, email: 'karin@example.com' },
        { id: BO, email: 'Bo@Example.com' },
      ]);
      lockedRoles = { [KARIN]: 'TEACHER', [BO]: 'SCHOOL_ADMIN' };
      queryRaw = jest.fn((...call: unknown[]) => {
        const sql = rawSql(call).replace(/\s+/g, ' ').trim();
        // The year's bounds, FOR SHARE, for a file with Från and Till.
        if (sql === 'SELECT "startDate", "endDate" FROM "AcademicYears" WHERE "id" = ?::uuid FOR SHARE') {
          return Promise.resolve(
            call[1] === YEAR_ID
              ? [{ startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') }]
              : [],
          );
        }
        if (sql !== 'SELECT "id", "role" FROM "Users" WHERE "id" = ANY(?::uuid[]) FOR NO KEY UPDATE') {
          throw new Error(`unexpected raw read: ${sql}`);
        }
        const ids = call[1] as string[];
        return Promise.resolve(ids.filter((id) => id in lockedRoles).map((id) => ({ id, role: lockedRoles[id] })));
      });
      Object.assign(tx, { $queryRaw: queryRaw });
      arrangeRows(tx.subject.findMany, [{ id: SUBJ_MA, name: 'Matematik', code: 'MA' }]);
      arrangeRows(tx.studentGroup.findMany, [{ id: GROUP_7A, name: '7A' }]);
      arrangeRows(tx.teacherDuty.findMany, []);
      tx.teacherDuty.create.mockResolvedValue({});
      tx.teacherDuty.update.mockResolvedValue({});
    });

    it('creates an uppdrag per row, stamped with the caller’s school and the dialog’s year, never with a slot', async () => {
      const report = await run([
        row(),
        row({ teacherEmail: 'bo@example.com', kind: 'AMNESANSVAR', label: 'Ämnesansvar Ma', subject: 'MA', groupName: null, minutesPerWeek: 40, countsAsTeaching: true, note: ' Halvår ' }),
      ]);
      expect(report).toEqual({ created: 2, updated: 0, skipped: 0, errors: [] });
      expect(tx.teacherDuty.create).toHaveBeenNthCalledWith(1, {
        data: {
          schoolId: testUser().schoolId,
          userId: KARIN,
          academicYearId: YEAR_ID,
          kind: 'MENTORSKAP',
          label: 'Mentor 7A',
          minutesPerWeek: 60,
          countsAsTeaching: false,
          subjectId: null,
          studentGroupId: GROUP_7A,
          validFrom: null,
          validTo: null,
          note: null,
        },
      });
      expect(tx.teacherDuty.create.mock.calls[1][0].data).toMatchObject({
        userId: BO,
        subjectId: SUBJ_MA,
        studentGroupId: null,
        countsAsTeaching: true,
        note: 'Halvår',
      });
      expect(tx.teacherDuty.create.mock.calls[0][0].data).not.toHaveProperty('blockedConstraintId');
      expect(tx.availabilityConstraint.create).not.toHaveBeenCalled();
    });

    it('re-reads the teachers under the role PATCH’s lock, and drops one who stopped being staff', async () => {
      lockedRoles = { [KARIN]: 'STUDENT', [BO]: 'TEACHER' };
      const report = await run([row()]);
      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(queryRaw.mock.calls[0][1]).toEqual([KARIN, BO]);
      expect(report.errors).toEqual([
        { row: 1, message: 'Ingen aktiv lärare med e-postadressen "karin@example.com". Importera lärarna först.' },
      ]);
      expect(tx.teacherDuty.create).not.toHaveBeenCalled();
    });

    it('is idempotent: the same file again is all skipped, matched on teacher, kind and label case-folded', async () => {
      arrangeRows(tx.teacherDuty.findMany, [stored({ label: 'mentor 7a ' })]);
      const report = await run([row()]);
      expect(report).toEqual({ created: 0, updated: 0, skipped: 1, errors: [] });
      expect(tx.teacherDuty.update).not.toHaveBeenCalled();
    });

    it('updates the figures a file changes and nothing it has no column for', async () => {
      arrangeRows(tx.teacherDuty.findMany, [stored({ note: 'satt i appen', countsAsTeaching: true })]);
      const report = await run([row({ minutesPerWeek: 90 })], ['teacherEmail', 'kind', 'label', 'minutesPerWeek']);
      expect(report).toMatchObject({ updated: 1, skipped: 0 });
      expect(tx.teacherDuty.update).toHaveBeenCalledWith({ where: { id: 'duty-1' }, data: { minutesPerWeek: 90 } });
    });

    it('reads an empty cell in a column the file has as none, and clears with it', async () => {
      arrangeRows(tx.teacherDuty.findMany, [stored({ note: 'gammal', countsAsTeaching: true })]);
      const report = await run([row({ note: '  ', countsAsTeaching: null })]);
      expect(report).toMatchObject({ updated: 1 });
      expect(tx.teacherDuty.update.mock.calls[0][0].data).toMatchObject({ note: null, countsAsTeaching: false });
    });

    it.each<[string, Partial<ImportTeacherDutyRowDto>, string]>([
      ['an unknown teacher', { teacherEmail: 'okand@example.com' }, 'Ingen aktiv lärare med e-postadressen "okand@example.com"'],
      ['an unknown subject', { subject: 'Fysik' }, 'Ämnet "Fysik" finns inte'],
      ['an unknown group', { groupName: '9Z' }, 'Gruppen "9Z" finns inte för det valda läsåret'],
    ])('reports %s as a row error and imports the rest', async (_case, patch, message) => {
      const report = await run([row(patch), row({ label: 'Mentor 7A bis' })]);
      expect(report.created).toBe(1);
      expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining(message) }]);
    });

    it('refuses a second row for the same uppdrag in the file, naming the first', async () => {
      const report = await run([row(), row({ label: ' MENTOR 7a', minutesPerWeek: 30 })]);
      expect(report.created).toBe(1);
      expect(report.errors).toEqual([{ row: 2, message: expect.stringContaining('rad 1') }]);
    });

    it('refuses to guess between two stored uppdrag with the same identity', async () => {
      arrangeRows(tx.teacherDuty.findMany, [stored(), stored({ id: 'duty-2' })]);
      const report = await run([row({ minutesPerWeek: 90 })]);
      expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('redan 2 uppdrag') }]);
      expect(tx.teacherDuty.update).not.toHaveBeenCalled();
    });

    describe('Från and Till (20261017090000)', () => {
      const DATED = [...ALL, 'validFrom', 'validTo'] as const;
      const yearReads = () =>
        queryRaw.mock.calls.filter((call) => rawSql(call).includes('"AcademicYears"')).length;

      it('writes the dates of a file that has the columns, measured against the year read FOR SHARE once', async () => {
        const report = await run(
          [row({ validTo: '2026-12-18' }), row({ teacherEmail: 'bo@example.com', validFrom: '2027-01-07', validTo: null })],
          DATED,
        );
        expect(report).toEqual({ created: 2, updated: 0, skipped: 0, errors: [] });
        expect(yearReads()).toBe(1);
        expect(tx.teacherDuty.create.mock.calls[0][0].data).toMatchObject({
          validFrom: null,
          validTo: new Date('2026-12-18T00:00:00.000Z'),
        });
        expect(tx.teacherDuty.create.mock.calls[1][0].data).toMatchObject({
          userId: BO,
          validFrom: new Date('2027-01-07T00:00:00.000Z'),
          validTo: null,
        });
      });

      it.each<[string, Partial<ImportTeacherDutyRowDto>, string]>([
        ['Till before Från', { validFrom: '2027-01-07', validTo: '2026-12-18' }, 'ligger före startdatumet'],
        ['a Från before the year', { validFrom: '2026-08-01' }, 'Startdatumet (2026-08-01) ligger utanför läsåret (2026-08-17–2027-06-11)'],
        ['a Till after the year', { validTo: '2027-06-30' }, 'Slutdatumet (2027-06-30) ligger utanför läsåret'],
      ])('reports %s as a row error and imports the rest', async (_case, patch, message) => {
        const report = await run([row(patch), row({ label: 'Mentor 7A bis' })], DATED);
        expect(report.created).toBe(1);
        expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining(message) }]);
      });

      it('measures a file with only Till against the Från the row already has', async () => {
        arrangeRows(tx.teacherDuty.findMany, [stored({ validFrom: new Date('2027-01-07T00:00:00.000Z'), validTo: null })]);
        const report = await run([row({ validTo: '2026-12-18' })], [...ALL, 'validTo']);
        expect(report.errors).toEqual([{ row: 1, message: expect.stringContaining('ligger före startdatumet') }]);
        expect(tx.teacherDuty.update).not.toHaveBeenCalled();
      });

      it('skips a dated row the file states as stored: the same day is the same date, whatever Date object holds it', async () => {
        arrangeRows(tx.teacherDuty.findMany, [stored({ validFrom: null, validTo: new Date('2026-12-18T00:00:00.000Z') })]);
        const report = await run([row({ validTo: '2026-12-18' })], DATED);
        expect(report).toEqual({ created: 0, updated: 0, skipped: 1, errors: [] });
      });

      it('clears the dates with empty cells in the columns, and leaves them alone in a file without them', async () => {
        arrangeRows(tx.teacherDuty.findMany, [stored({ validFrom: new Date('2027-01-07T00:00:00.000Z'), validTo: null })]);
        expect(await run([row({ validFrom: null, validTo: null })], DATED)).toMatchObject({ updated: 1 });
        expect(tx.teacherDuty.update.mock.calls[0][0].data).toMatchObject({ validFrom: null, validTo: null });
        tx.teacherDuty.update.mockClear();
        queryRaw.mockClear();
        expect(await run([row()])).toMatchObject({ skipped: 1 });
        expect(tx.teacherDuty.update).not.toHaveBeenCalled();
        expect(yearReads()).toBe(0);
      });
    });

    it('reads no lock at all for a file naming nobody it knows', async () => {
      tx.user.findMany.mockResolvedValue([]);
      const report = await run([row()]);
      expect(queryRaw).not.toHaveBeenCalled();
      expect(report.errors).toHaveLength(1);
    });

    describe('the leave requests a MENTORSKAP gives (Mentorns ledighetsbeslut)', () => {
      const TELL = 'app.leave_requests_tell_new_mentors()';
      const MENTOR_NOTICE = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
      const LEAVE_ID = '88888888-8888-4888-8888-888888888888';
      let deliver: jest.Mock;

      beforeEach(() => {
        deliver = jest.fn();
        service = new ImportService(
          prisma as unknown as PrismaService,
          users as unknown as UsersService,
          { deliver } as unknown as NotificationsService,
        );
        const locking = queryRaw.getMockImplementation()!;
        queryRaw.mockImplementation((...call: unknown[]) =>
          rawSql(call).includes(TELL)
            ? Promise.resolve([
                { notificationId: MENTOR_NOTICE, userId: KARIN, email: null, meta: { leaveRequestId: LEAVE_ID, schoolDays: 2 } },
              ])
            : locking(...call),
        );
      });

      const toldMentors = () => queryRaw.mock.calls.filter((call) => rawSql(call).includes(TELL));
      const toldAt = () => queryRaw.mock.invocationCallOrder[queryRaw.mock.calls.findIndex((call) => rawSql(call).includes(TELL))]!;

      it('tells the mentors once for the whole file, after its last write, in the upload’s transaction', async () => {
        const report = await run([
          row(),
          row({ teacherEmail: 'bo@example.com', label: 'Mentor 7A bis' }),
          row({ kind: 'RASTVAKT', label: 'Rastvakt', groupName: null }),
        ]);
        expect(report.created).toBe(3);
        expect(toldMentors()).toHaveLength(1);
        expect(prisma.withRls).toHaveBeenCalledTimes(1);
        expect(toldAt()).toBeGreaterThan(Math.max(...tx.teacherDuty.create.mock.invocationCallOrder));
        expect(deliver).toHaveBeenCalledWith(
          tx,
          expect.objectContaining({ type: 'LEAVE_REQUESTED', recipients: [{ userId: KARIN, notificationId: MENTOR_NOTICE }] }),
        );
      });

      it('tells them after a MENTORSKAP the file changes', async () => {
        arrangeRows(tx.teacherDuty.findMany, [stored()]);
        expect(await run([row({ minutesPerWeek: 90 })])).toMatchObject({ updated: 1 });
        expect(toldMentors()).toHaveLength(1);
        expect(toldAt()).toBeGreaterThan(tx.teacherDuty.update.mock.invocationCallOrder[0]!);
      });

      it('asks nothing of a file that writes no MENTORSKAP: another kind, a MENTORSKAP as stored, or one in error', async () => {
        await run([row({ kind: 'RASTVAKT', label: 'Rastvakt', groupName: null })]);
        arrangeRows(tx.teacherDuty.findMany, [stored()]);
        expect(await run([row()])).toMatchObject({ skipped: 1 });
        expect((await run([row({ label: 'Mentor 9Z', groupName: '9Z' })])).errors).toHaveLength(1);
        expect(toldMentors()).toEqual([]);
        expect(deliver).not.toHaveBeenCalled();
      });
    });

    it('403s a principal with no school before touching the database', async () => {
      await expect(
        service.importTeacherDuties({ academicYearId: YEAR_ID, rows: [row()] }, schoolless()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });
});

/**
 * Roller i skolan: a teacher file that states a post writes tjänst %, which
 * is rektor's or a full administrator's. The expedition, who writes the
 * roster, imports the people alone, and a file with posts is refused whole.
 */
describe('ImportService, guardians', () => {
  const SCHOOL = testUser().schoolId!;
  const PEOPLE_LOCK = 'SELECT pg_advisory_xact_lock_shared(hashtextextended(?, 0))';
  const HOLD_PUPILS = 'SELECT 1 FROM "Users" WHERE "id" = ANY(?::uuid[]) ORDER BY "id" FOR SHARE';
  // In id order: ALMA < BO < GUN < ID_OF_NEW.
  const ALMA = 'aaaaaaa1-0000-4000-8000-000000000001';
  const BO = 'aaaaaaa2-0000-4000-8000-000000000002';
  const GUN = 'bbbbbbb1-0000-4000-8000-000000000003';
  const NEW_GUARDIAN = 'ccccccc1-0000-4000-8000-000000000004';
  const NEW_GUARDIAN_2 = 'ccccccc2-0000-4000-8000-000000000005';

  let tx: TxMock;
  let prisma: PrismaMock;
  let users: { create: jest.Mock };
  let service: ImportService;

  const row = (email: string, studentEmail: string, extra: Record<string, unknown> = {}) => ({
    firstName: 'Gun',
    lastName: 'Ek',
    email,
    phone: null,
    studentEmail,
    ...extra,
  });
  const alma = { id: ALMA, email: 'alma@example.com', role: 'STUDENT', isActive: true };
  const bo = { id: BO, email: 'bo@example.com', role: 'STUDENT', isActive: true };
  const gun = { id: GUN, email: 'Gun@Example.com', role: 'GUARDIAN', isActive: true };

  /**
   * The people the address lookup finds, and which of the held ones are still
   * active when they are read again under the lock.
   */
  const arrange = (found: unknown[], stillActive?: string[]) => {
    tx.user.findMany.mockImplementation((args: { where: { id?: unknown } }) =>
      Promise.resolve(
        args.where.id === undefined
          ? found
          : (stillActive ?? (found as { id: string }[]).map((person) => person.id)).map((id) => ({
              id,
              role: (found as { id: string; role: string }[]).find((person) => person.id === id)?.role,
            })),
      ),
    );
    tx.user.createManyAndReturn.mockImplementation((args: { data: { email: string }[] }) =>
      Promise.resolve(args.data.map((person, index) => ({ id: [NEW_GUARDIAN, NEW_GUARDIAN_2][index], email: person.email }))),
    );
    tx.guardianStudent.createMany.mockImplementation((args: { data: unknown[] }) =>
      Promise.resolve({ count: args.data.length }),
    );
  };
  const rowsOf = (...rows: ReturnType<typeof row>[]) => ({ rows });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    users = { create: jest.fn() };
    service = new ImportService(prisma as unknown as PrismaService, users as unknown as UsersService);
  });

  it('does not link a guardian whose role moved between the judgement and the hold', async () => {
    tx.user.findMany.mockImplementation((args: { where: { id?: unknown } }) =>
      Promise.resolve(args.where.id === undefined ? [alma, gun] : [{ id: ALMA, role: 'STUDENT' }, { id: GUN, role: 'TEACHER' }]),
    );

    const report = await service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser());

    expect(report.errors).toEqual([{ row: 1, message: 'Vårdnadshavaren fick en annan roll medan filen lästes in. Läs in filen igen.' }]);
    expect(tx.guardianStudent.createMany).not.toHaveBeenCalled();
  });

  it('makes a guardian the school does not have, uninvited, and links them to the pupil', async () => {
    arrange([alma]);

    const report = await service.importGuardians(
      rowsOf(row('gun@example.com', 'alma@example.com', { firstName: ' Gun ', phone: ' 070-123 45 67 ' })),
      testUser(),
    );

    expect(report).toEqual({ created: 1, skipped: 0, linked: 1, errors: [] });
    const [{ data, skipDuplicates }] = tx.user.createManyAndReturn.mock.calls[0] as [
      { data: Record<string, unknown>[]; skipDuplicates: boolean },
    ];
    expect(skipDuplicates).toBe(true);
    expect(data).toEqual([
      {
        schoolId: SCHOOL,
        authId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
        // Nobody is contacted: the placeholder login matches no identity.
        invitedAt: null,
        role: 'GUARDIAN',
        firstName: 'Gun',
        lastName: 'Ek',
        email: 'gun@example.com',
        phone: '070-123 45 67',
      },
    ]);
    // Through the transaction that holds the lock, not UsersService.create (a transaction of its own).
    expect(users.create).not.toHaveBeenCalled();
    expect(tx.guardianStudent.createMany).toHaveBeenCalledWith({
      data: [{ schoolId: SCHOOL, guardianId: NEW_GUARDIAN, studentId: ALMA, origin: 'MANUAL' }],
      skipDuplicates: true,
    });
  });

  it('gives a guardian who exists only the link: found without regard to case, and never written over', async () => {
    arrange([alma, gun]);

    const report = await service.importGuardians(
      rowsOf(row('GUN@example.COM', 'ALMA@example.com', { firstName: 'Another', lastName: 'Name', phone: '1' })),
      testUser(),
    );

    expect(report).toEqual({ created: 0, skipped: 0, linked: 1, errors: [] });
    expect(tx.user.createManyAndReturn).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.user.updateMany).not.toHaveBeenCalled();
    expect(tx.guardianStudent.createMany).toHaveBeenCalledWith({
      data: [{ schoolId: SCHOOL, guardianId: GUN, studentId: ALMA, origin: 'MANUAL' }],
      skipDuplicates: true,
    });
    // The addresses are looked up at the query, lower-cased, whatever their case.
    expect(tx.user.findMany.mock.calls[0]![0]).toEqual({
      where: { email: { in: ['gun@example.com', 'alma@example.com'], mode: 'insensitive' } },
      select: { id: true, email: true, role: true, isActive: true },
    });
  });

  it('says "finns redan" for a link that is there and for a pair that stands twice in the file', async () => {
    arrange([alma, bo, gun]);
    tx.guardianStudent.createMany.mockResolvedValue({ count: 1 });

    const report = await service.importGuardians(
      rowsOf(
        row('gun@example.com', 'alma@example.com'),
        row('gun@example.com', 'bo@example.com'),
        row('gun@example.com', 'bo@example.com'),
      ),
      testUser(),
    );

    // Three rows, two distinct pairs, one of which the database already held.
    const [{ data }] = tx.guardianStudent.createMany.mock.calls[0] as [{ data: unknown[] }];
    expect(data).toHaveLength(2);
    expect(report).toEqual({ created: 0, skipped: 2, linked: 1, errors: [] });
  });

  it('makes a guardian of two pupils once, from the first row, and links both', async () => {
    arrange([alma, bo]);

    const report = await service.importGuardians(
      rowsOf(
        row('gun@example.com', 'alma@example.com', { firstName: 'Gun' }),
        row('gun@example.com', 'bo@example.com', { firstName: 'Gunilla' }),
      ),
      testUser(),
    );

    expect(report).toEqual({ created: 1, skipped: 0, linked: 2, errors: [] });
    const [{ data }] = tx.user.createManyAndReturn.mock.calls[0] as [{ data: { firstName: string }[] }];
    expect(data).toHaveLength(1);
    expect(data[0]!.firstName).toBe('Gun');
    expect(tx.guardianStudent.createMany.mock.calls[0]![0].data).toEqual([
      expect.objectContaining({ guardianId: NEW_GUARDIAN, studentId: ALMA }),
      expect.objectContaining({ guardianId: NEW_GUARDIAN, studentId: BO }),
    ]);
  });

  describe('a row that cannot be written is an error naming the column, and writes nothing, not even a guardian', () => {
    const run = async (found: unknown[], file: ReturnType<typeof row>) => {
      arrange(found);
      const report = await service.importGuardians(rowsOf(file), testUser());
      expect(tx.user.createManyAndReturn).not.toHaveBeenCalled();
      expect(tx.guardianStudent.createMany).not.toHaveBeenCalled();
      expect(report).toMatchObject({ created: 0, skipped: 0, linked: 0 });
      return report.errors;
    };

    it('a pupil the school does not have', async () => {
      expect(await run([], row('gun@example.com', 'ghost@example.com'))).toEqual([
        {
          row: 1,
          message:
            'Kolumnen "elev_epost": ingen elev har e-postadressen "ghost@example.com". Eleven måste finnas i skolan och vara aktiv. Importera eleverna först, eller rätta adressen.',
        },
      ]);
    });

    it('a pupil who is not active', async () => {
      expect(await run([{ ...alma, isActive: false }], row('gun@example.com', 'alma@example.com'))).toEqual([
        {
          row: 1,
          message:
            'Kolumnen "elev_epost": eleven med e-postadressen "alma@example.com" är inte aktiv. Aktivera personen under Personer, eller ta bort raden.',
        },
      ]);
    });

    it('a pupil address that is a teacher’s, with whose it is', async () => {
      const errors = await run([{ ...alma, role: 'TEACHER' }], row('gun@example.com', 'alma@example.com'));
      expect(errors[0]!.message).toBe(
        'Kolumnen "elev_epost": "alma@example.com" tillhör en lärare, inte en elev. Skriv elevens egen e-postadress.',
      );
    });

    it('an address two people share, for the pupil as for the guardian', async () => {
      const errors = await run([alma, { ...alma, id: BO, email: 'ALMA@example.com' }], row('gun@example.com', 'alma@example.com'));
      expect(errors[0]!.message).toContain('Kolumnen "elev_epost": e-postadressen "alma@example.com" finns på mer än en person i skolan');
      arrange([alma, gun, { ...gun, id: NEW_GUARDIAN, email: 'GUN@example.com' }]);
      const report = await service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser());
      expect(report.errors[0]!.message).toContain('Kolumnen "epost": e-postadressen "gun@example.com" finns på mer än en person');
    });

    it('a guardian address that is a pupil’s or a teacher’s: one role in the school', async () => {
      const errors = await run([alma, { ...bo, role: 'TEACHER' }], row('bo@example.com', 'alma@example.com'));
      expect(errors[0]!.message).toBe(
        'Kolumnen "epost": "bo@example.com" tillhör en lärare, inte en vårdnadshavare. En person har en roll i skolan, så vårdnadshavaren behöver en egen adress.',
      );
    });

    it('a guardian who is not active: the file reactivates nobody', async () => {
      const errors = await run([alma, { ...gun, isActive: false }], row('gun@example.com', 'alma@example.com'));
      expect(errors[0]!.message).toBe(
        'Kolumnen "epost": vårdnadshavaren med e-postadressen "gun@example.com" är inte aktiv. Aktivera personen under Personer, eller ta bort raden.',
      );
    });
  });

  it('writes the rows that can be written and names the others by the line they have in the file', async () => {
    arrange([alma]);

    const report = await service.importGuardians(
      {
        rowNumbers: [2, 3, 7],
        rows: [row('gun@example.com', 'alma@example.com'), row('x@example.com', 'ghost@example.com'), row('y@example.com', 'nobody@example.com')],
      },
      testUser(),
    );

    expect(report).toMatchObject({ created: 1, linked: 1 });
    expect(report.errors.map((error) => error.row)).toEqual([3, 7]);
    expect(tx.user.createManyAndReturn.mock.calls[0]![0].data).toHaveLength(1);
  });

  it('refuses a rowNumbers list of another length', async () => {
    await expect(service.importGuardians({ rowNumbers: [2], rows: [row('a@b.se', 'c@d.se'), row('e@f.se', 'g@h.se')] }, testUser())).rejects.toThrow(
      'rowNumbers: ett radnummer per rad i rows.',
    );
  });

  describe('the school’s people lock, shared, and the pupils in id order (src/common/lock-order.ts)', () => {
    /** The pupil holds sent with $queryRaw, in order. */
    const holds = () => tx.$queryRaw.mock.calls.filter((call) => /FOR SHARE/.test(rawSql(call)));

    it('takes the lock first, before it reads anybody', async () => {
      arrange([alma]);

      await service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser());

      const [first] = tx.$executeRaw.mock.calls;
      expect(rawSql(first)).toBe(PEOPLE_LOCK);
      expect((first[0] as { values: unknown[] }).values).toEqual([`Users:${SCHOOL}`]);
      expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.user.findMany.mock.invocationCallOrder[0]!);
    });

    it('waits for the lock to be granted before it reads anything', async () => {
      arrange([alma]);
      let grant!: () => void;
      tx.$executeRaw.mockImplementationOnce(() => new Promise((resolve) => (grant = () => resolve(0))));

      const running = service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser());
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(tx.user.findMany).not.toHaveBeenCalled();
      grant();
      await running;

      expect(tx.user.findMany).toHaveBeenCalled();
    });

    it('holds the pupils and the guardians that exist once, in id order whatever the order of the file, before it writes', async () => {
      arrange([bo, alma, gun]);

      await service.importGuardians(
        rowsOf(row('gun@example.com', 'bo@example.com'), row('gun@example.com', 'alma@example.com')),
        testUser(),
      );

      expect(holds().map((call) => [rawSql(call), call.slice(1)])).toEqual([[HOLD_PUPILS, [[ALMA, BO, GUN]]]]);
      const hold = tx.$queryRaw.mock.invocationCallOrder[0]!;
      expect(hold).toBeLessThan(tx.guardianStudent.createMany.mock.invocationCallOrder[0]!);
    });

    it('holds them before the guardians it makes are inserted', async () => {
      arrange([alma]);

      await service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser());

      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.user.createManyAndReturn.mock.invocationCallOrder[0]!);
    });

    it('takes the lock for a file where no row can be written, and holds nobody', async () => {
      arrange([]);

      await service.importGuardians(rowsOf(row('gun@example.com', 'ghost@example.com')), testUser());

      expect(rawSql(tx.$executeRaw.mock.calls[0])).toBe(PEOPLE_LOCK);
      expect(holds()).toEqual([]);
    });

    it('reads the held people again: a pupil deactivated since the first read is not linked, and its guardian is not made', async () => {
      arrange([alma, bo], [BO]);

      const report = await service.importGuardians(
        rowsOf(row('gun@example.com', 'alma@example.com'), row('ida@example.com', 'bo@example.com')),
        testUser(),
      );

      expect(report).toMatchObject({ created: 1, linked: 1 });
      expect(report.errors).toEqual([
        {
          row: 1,
          message: 'Eleven eller vårdnadshavaren ändrades medan filen lästes in och är inte längre aktiv. Läs in filen igen.',
        },
      ]);
      expect(tx.user.createManyAndReturn.mock.calls[0]![0].data).toEqual([expect.objectContaining({ email: 'ida@example.com' })]);
      expect(tx.guardianStudent.createMany.mock.calls[0]![0].data).toEqual([
        expect.objectContaining({ studentId: BO }),
      ]);
    });

    it('reads a guardian who is no longer active the same way', async () => {
      arrange([alma, gun], [ALMA]);

      const report = await service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser());

      expect(report.errors).toHaveLength(1);
      expect(tx.guardianStudent.createMany).not.toHaveBeenCalled();
    });
  });

  it('names a guardian another writer got the address for first, instead of linking nobody', async () => {
    arrange([alma]);
    tx.user.createManyAndReturn.mockResolvedValue([]);

    const report = await service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser());

    expect(report).toMatchObject({ created: 0, linked: 0, skipped: 0 });
    expect(report.errors[0]!.message).toContain('Kolumnen "epost": vårdnadshavaren med e-postadressen "gun@example.com" kunde inte skapas');
    expect(tx.guardianStudent.createMany).not.toHaveBeenCalled();
  });

  it('accounts for every row: linked + skipped + errors', async () => {
    arrange([alma, bo, gun]);
    tx.guardianStudent.createMany.mockResolvedValue({ count: 2 });
    const file = [
      row('gun@example.com', 'alma@example.com'), // a link, new
      row('gun@example.com', 'bo@example.com'), // a link, new
      row('gun@example.com', 'bo@example.com'), // the same pair again
      row('gun@example.com', 'ghost@example.com'), // an error
    ];

    const report = await service.importGuardians(rowsOf(...file), testUser());

    expect((report.linked ?? 0) + report.skipped + report.errors.length).toBe(file.length);
  });

  it('answers a conflict the database finds as a 409, not a 500', async () => {
    arrange([alma]);
    tx.guardianStudent.createMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'x' }),
    );

    await expect(service.importGuardians(rowsOf(row('gun@example.com', 'alma@example.com')), testUser())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('403s a principal without a school before it touches the database', async () => {
    await expect(service.importGuardians(rowsOf(row('a@b.se', 'c@d.se')), schoolless())).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.withRls).not.toHaveBeenCalled();
  });
});

describe('ImportService, teachers with posts', () => {
  const withRls = jest.fn();
  const users = { create: jest.fn() };
  const service = new ImportService(
    { withRls } as unknown as PrismaService,
    users as unknown as UsersService,
  );
  const expedition = testUser({ adminProfile: 'EXPEDITION' });

  it('refuses the file before anybody is added', async () => {
    await expect(
      service.importTeachers(
        { rows: [{ firstName: 'A', lastName: 'B', email: 'a@b.se', employmentPercent: 80 }] } as never,
        expedition,
      ),
    ).rejects.toMatchObject({ status: 403, response: { code: 'DECISION_NOT_YOURS' } });
    expect(users.create).not.toHaveBeenCalled();
    expect(withRls).not.toHaveBeenCalled();
  });
});
