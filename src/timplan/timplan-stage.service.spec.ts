import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Role } from '../auth/enums/role.enum';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import fixture from '../common/__fixtures__/timplan-stage-cases.json';
import { computePupilStages, type StageInput } from '../common/timplan-stage';
import * as timplanStage from '../common/timplan-stage';
import type { PrismaService } from '../database/prisma.service';
import * as stageInput from './timplan-stage-input';
import type { StageYearRead } from './timplan-stage-input';
import { describeStageVerdict } from './timplan-stage-messages';
import { TimplanStageService, computeStages, statementRows } from './timplan-stage.service';

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const PUPIL = 'e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1';
const OTHER = 'e2e2e2e2-e2e2-4e2e-8e2e-e2e2e2e2e2e2';
const PUBLICATION = 'f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1';

describe('TimplanStageService', () => {
  let service: TimplanStageService;
  let tx: TxMock;
  let prisma: PrismaMock;

  beforeEach(() => {
    tx = createTxMock();
    (tx as unknown as { $queryRaw: jest.Mock }).$queryRaw = jest.fn().mockResolvedValue([]);
    prisma = createPrismaMock(tx);
    service = new TimplanStageService(prisma as unknown as PrismaService);
  });

  const year = (isActive: boolean) =>
    tx.academicYear.findUnique.mockResolvedValue({
      id: YEAR_ID,
      startDate: new Date('2026-08-17T00:00:00.000Z'),
      endDate: new Date('2027-06-11T00:00:00.000Z'),
      isActive,
      school: { timezone: 'Europe/Stockholm' },
    });

  describe('the Stadium view', () => {
    it('answers a year that is not the active one with isActiveYear false and reads no pupil', async () => {
      year(false);
      const answer = await service.overview({ academicYearId: YEAR_ID }, testUser());
      expect(answer).toMatchObject({ isActiveYear: false, classes: [], pupils: null, cohorts: [] });
      expect(tx.studentEnrollment.findMany).not.toHaveBeenCalled();
    });

    it('404s a year RLS hides', async () => {
      tx.academicYear.findUnique.mockResolvedValue(null);
      await expect(service.overview({ academicYearId: YEAR_ID }, testUser())).rejects.toThrow(NotFoundException);
    });

    it('a school with no class history and no plan answers an empty view, not an error', async () => {
      year(true);
      const answer = await service.overview({ academicYearId: YEAR_ID }, testUser());
      expect(answer).toMatchObject({ isActiveYear: true, classes: [], verdictCounts: [], publication: null });
      // The cohort notice still names the first reformed cohort.
      expect(answer.cohorts.map((row) => row.regime)).toEqual(['REFORMED_2028']);
    });

    /*
     * A tioårig läsår (SFS 2025:729). A year's plan rows and the årskurser a
     * plan is asked for are read in that year's numbering (planRowOfInput,
     * attachableGrade), and the stage walks every year a pupil was enrolled
     * in: each hands its rows over in its own numbering. The tioårig year says
     * so; a nioårig one adds nothing, as before the reform.
     */
    describe('in a tioårig läsår', () => {
      const PREVIOUS_ID = '43434343-4343-4343-8343-434343434343';
      const CLASS_8A = 'c8c8c8c8-c8c8-4c8c-8c8c-c8c8c8c8c8c8';
      const CLASS_10A = 'cacacaca-caca-4aca-8aca-cacacacacaca';
      const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

      let walk: jest.SpyInstance | undefined;
      afterEach(() => walk?.mockRestore());

      it('hands each year’s rows to the walk in that year’s own numbering: the nioårig 8A’s as before, the tioårig 10A’s as tioårig', async () => {
        walk = jest.spyOn(stageInput, 'recordedBlocksOfYear');
        tx.academicYear.findUnique.mockResolvedValue({
          id: YEAR_ID,
          startDate: day('2028-08-21'),
          endDate: day('2029-06-15'),
          isActive: true,
          school: { timezone: 'Europe/Stockholm' },
        });
        const years: Record<string, unknown>[] = [
          { id: PREVIOUS_ID, name: '2027/28', startDate: day('2027-08-16'), endDate: day('2028-06-09'), predecessorId: null, gradeNumbering: 'NIOARIG' },
          { id: YEAR_ID, name: '2028/29', startDate: day('2028-08-21'), endDate: day('2029-06-15'), predecessorId: PREVIOUS_ID, gradeNumbering: 'TIOARIG' },
        ];
        // Projected by its select, as Prisma answers: a select without the
        // numbering reads every year nioårig.
        tx.academicYear.findMany.mockImplementation(async ({ select }: { select: Record<string, boolean> }) =>
          years.map((row) => Object.fromEntries(Object.keys(select).filter((column) => select[column]).map((column) => [column, row[column]]))),
        );
        // The open row, then the history: 8A in the nioårig year and 10A in the
        // tioårig one, the same åldersband a year on (övergångsbestämmelse 4).
        tx.studentEnrollment.findMany
          .mockResolvedValueOnce([{ studentId: PUPIL, studentGroupId: CLASS_10A, gradeLevel: 10 }])
          .mockResolvedValueOnce([
            {
              studentId: PUPIL,
              academicYearId: PREVIOUS_ID,
              studentGroupId: CLASS_8A,
              gradeLevel: 8,
              validFrom: day('2027-08-16'),
              validTo: day('2028-06-10'),
              source: 'RECORDED',
              createdAt: new Date('2027-08-16T06:00:00.000Z'),
            },
            {
              studentId: PUPIL,
              academicYearId: YEAR_ID,
              studentGroupId: CLASS_10A,
              gradeLevel: 10,
              validFrom: day('2028-08-21'),
              validTo: null,
              source: 'RECORDED',
              createdAt: new Date('2028-08-21T06:00:00.000Z'),
            },
          ]);
        const classes = [
          { id: CLASS_8A, name: '8A', kind: 'CLASS', gradeLevel: 8, academicYearId: PREVIOUS_ID },
          { id: CLASS_10A, name: '10A', kind: 'CLASS', gradeLevel: 10, academicYearId: YEAR_ID },
        ];
        tx.studentGroup.findMany.mockImplementation(async ({ where }: { where: { academicYearId: string } }) =>
          classes.filter((group) => group.academicYearId === where.academicYearId).map(({ academicYearId: _year, ...group }) => group),
        );

        await computeStages(tx as unknown as Prisma.TransactionClient, 'school-1', YEAR_ID, new Date('2028-10-02T08:00:00.000Z'), null);

        const reads = walk.mock.calls.map(([read]) => read as StageYearRead);
        expect(reads.map((read) => read.year.id)).toEqual([PREVIOUS_ID, YEAR_ID]);
        expect(reads[0]!.planned).not.toHaveProperty('gradeNumbering');
        expect(reads[1]!.planned).toHaveProperty('gradeNumbering', 'TIOARIG');
        // The classes as each year numbers them: the numbering travels beside
        // them and is applied once, where a plan row is read.
        expect(reads.map((read) => read.planned.groups.map((group) => group.gradeLevel))).toEqual([[8], [10]]);
      });
    });
  });

  describe('publishing the statement', () => {
    it('refuses a year that is not active with 409 TIMPLAN_STAGE_NOT_ACTIVE_YEAR, writing nothing', async () => {
      year(false);
      const error = await service.publish({ academicYearId: YEAR_ID }, testUser()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'TIMPLAN_STAGE_NOT_ACTIVE_YEAR' });
      expect(tx.timplanStatementPublication.create).not.toHaveBeenCalled();
    });

    it('locks the publication, replaces it, and stamps the admin', async () => {
      year(true);
      tx.timplanStatementPublication.create.mockResolvedValue({ id: PUBLICATION, publishedAt: new Date('2026-10-10T08:00:00.000Z') });
      const user = testUser();
      const answer = await service.publish({ academicYearId: YEAR_ID }, user);
      expect(answer).toMatchObject({ academicYearId: YEAR_ID, pupils: 0, rows: 0, publishedByUserId: user.userId });
      expect(tx.timplanStatementPublication.deleteMany).toHaveBeenCalled();
      expect(tx.timplanStatementPublication.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ academicYearId: YEAR_ID, publishedByUserId: user.userId }) }),
      );
      // The row lock comes first.
      expect((tx as unknown as { $queryRaw: jest.Mock }).$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.timplanStatementPublication.deleteMany.mock.invocationCallOrder[0]!,
      );
    });

    it('writes a whole school’s rows, one for each pupil and subject, in pieces of 250 (docs/DEPLOYMENT.md §5.5)', async () => {
      year(true);
      tx.timplanStatementPublication.create.mockResolvedValue({ id: PUBLICATION, publishedAt: new Date('2026-10-10T08:00:00.000Z') });
      const cell = (code: string) => ({ code, nationalHours: 1, plannedHours: 1, outcomeHours: 1, projectedHours: 1, status: 'MET', projectedStatus: 'MET' });
      const stage = {
        current: true, stage: 'MELLAN', versionCode: 'SFS2023:945/B1', distributionPublished: true, grades: [4, 5, 6], complete: true,
        recordedFrom: null, plannedGrades: [], unrecordedGrades: [], unplannedGrades: [], backfilled: false, historyFrom: null, cells: ['MA', 'SV', 'EN'].map(cell),
      };
      const walk = jest
        .spyOn(timplanStage, 'computePupilStages')
        .mockReturnValue({ pupils: Array.from({ length: 100 }, (_, n) => ({ pupilId: `pupil-${n}`, stages: [stage], verdicts: [] })) } as never);

      const answer = await service.publish({ academicYearId: YEAR_ID }, testUser()).finally(() => walk.mockRestore());

      expect(answer).toMatchObject({ pupils: 100, rows: 300 });
      const pieces = tx.timplanStatement.createMany.mock.calls.map((call) => (call[0] as { data: { studentId: string; subjectCode: string }[] }).data);
      expect(pieces.map((piece) => piece.length)).toEqual([250, 50]);
      expect(new Set(pieces.flat().map((row) => `${row.studentId}:${row.subjectCode}`)).size).toBe(300);
    });

    it('answers a racing publish that meets the unique key with 409 TIMPLAN_STAGE_PUBLISH_IN_PROGRESS', async () => {
      year(true);
      tx.timplanStatementPublication.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: Prisma.prismaVersion.client,
          meta: { modelName: 'TimplanStatementPublication', target: 'TimplanStatementPublications_schoolId_key' },
        }),
      );
      const error = await service.publish({ academicYearId: YEAR_ID }, testUser()).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'TIMPLAN_STAGE_PUBLISH_IN_PROGRESS' });
    });

    it('holds only the CURRENT stage of each pupil (data minimisation), with no teacher, group or name', () => {
      const cases = (fixture as unknown as { cases: { name: string; input: StageInput }[] }).cases;
      const one = cases.find((entry) => entry.name.startsWith('1.'))!;
      const rows = statementRows(computePupilStages(one.input));
      expect([...new Set(rows.map((row) => row.stage))].sort()).toEqual(['LAG_MELLAN', 'MELLAN']);
      const seven = cases.find((entry) => entry.name.startsWith('7.'))!;
      expect(statementRows(computePupilStages(seven.input))).toEqual([]); // finished stages: nothing
      expect(Object.keys(rows[0]!).sort()).toEqual([
        'backfilled', 'complete', 'distributionPublished', 'gradesFrom', 'gradesTo', 'historyFrom', 'nationalHours', 'outcomeHours',
        'plannedGrades', 'plannedHours', 'projectedHours', 'projectedStatus', 'recordedFrom', 'stage', 'status',
        'studentId', 'subjectCode', 'unplannedGrades', 'unrecordedGrades', 'versionCode',
      ]);
    });

    it('keeps grades with no history apart from grades no plan carries yet, and carries the day a backfilled history began', () => {
      const cases = (fixture as unknown as { cases: { name: string; input: StageInput }[] }).cases;
      // Case 14's second pupil: åk 4 now, åk 5 planned, åk 6 carried by no plan.
      const rows = statementRows(computePupilStages(cases.find((entry) => entry.name.startsWith('14.'))!.input));
      const unplanned = rows.find((row) => row.stage === 'MELLAN' && row.unplannedGrades.length > 0)!;
      expect(unplanned).toMatchObject({ unrecordedGrades: [], unplannedGrades: [6], complete: false });
      // Case 6: backfilled from the year's start on 10 October.
      const backfilled = statementRows(computePupilStages(cases.find((entry) => entry.name.startsWith('6.'))!.input))[0]!;
      expect(backfilled).toMatchObject({ backfilled: true, historyFrom: new Date('2026-10-10T00:00:00.000Z') });
    });
  });

  describe('the card', () => {
    const row = (stage: string, subjectCode: string) => ({
      academicYearId: YEAR_ID,
      asOfDate: new Date('2026-10-01T00:00:00.000Z'),
      stage,
      subjectCode,
      versionCode: 'SFS2023:945/B1',
      distributionPublished: true,
      gradesFrom: 4,
      gradesTo: 6,
      nationalHours: new Prisma.Decimal(410),
      plannedHours: new Prisma.Decimal(413),
      outcomeHours: new Prisma.Decimal(263),
      projectedHours: new Prisma.Decimal(413),
      status: 'MET',
      projectedStatus: 'MET',
      complete: false,
      recordedFrom: new Date('2026-10-01T00:00:00.000Z'),
      plannedGrades: [6],
      unrecordedGrades: [4],
      unplannedGrades: [],
      backfilled: true,
      historyFrom: new Date('2026-10-10T00:00:00.000Z'),
    });

    it('reads a pupil’s OWN statement whatever studentId was sent, and never the publication row', async () => {
      tx.academicYear.findUnique.mockResolvedValue({ isActive: true });
      tx.timplanStatement.findMany.mockResolvedValue([row('MELLAN', 'MA')]);
      tx.nationalSubject.findMany.mockResolvedValue([{ code: 'MA', name: 'Matematik' }]);
      const pupil = testUser({ role: Role.STUDENT, userId: PUPIL });
      const answer = await service.card({ studentId: OTHER }, pupil);
      expect(tx.timplanStatement.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { studentId: PUPIL } }),
      );
      // The publication row names the publishing admin and counts the pupils; RLS gives a family none.
      expect(tx.timplanStatementPublication.findFirst).not.toHaveBeenCalled();
      expect(tx.academicYear.findUnique).toHaveBeenCalledWith({ where: { id: YEAR_ID }, select: { isActive: true } });
      expect(answer.statement).toMatchObject({
        studentId: PUPIL,
        asOfDate: '2026-10-01',
        stages: [
          {
            stage: 'MELLAN',
            recordedFrom: '2026-10-01',
            complete: false,
            unrecordedGrades: [4],
            unplannedGrades: [],
            historyFrom: '2026-10-10',
            lines: [{ subjectCode: 'MA', subjectName: 'Matematik', nationalHours: 410, outcomeHours: 263, plannedHours: 413 }],
          },
        ],
      });
    });

    it('shows nothing without a publication (or for a pupil whose rows RLS hides), and nothing for last year’s', async () => {
      const guardian = testUser({ role: Role.GUARDIAN });
      tx.timplanStatement.findMany.mockResolvedValue([]);
      await expect(service.card({ studentId: PUPIL }, guardian)).resolves.toEqual({ statement: null });
      expect(tx.academicYear.findUnique).not.toHaveBeenCalled();
      tx.timplanStatement.findMany.mockResolvedValue([row('MELLAN', 'MA')]);
      tx.academicYear.findUnique.mockResolvedValue({ isActive: false });
      await expect(service.card({ studentId: PUPIL }, guardian)).resolves.toEqual({ statement: null });
      // Nothing was shown, so nothing is recorded.
      expect(recordedReads(tx)).toEqual([]);
    });

    it('records the child’s statement as TEACHING_TIME for the guardian who reads it, after its reads', async () => {
      tx.academicYear.findUnique.mockResolvedValue({ isActive: true });
      tx.timplanStatement.findMany.mockResolvedValue([row('MELLAN', 'MA')]);
      tx.nationalSubject.findMany.mockResolvedValue([{ code: 'MA', name: 'Matematik' }]);
      const order: string[] = [];
      tx.nationalSubject.findMany.mockImplementation(async () => {
        order.push('subjects');
        return [{ code: 'MA', name: 'Matematik' }];
      });
      (tx.$executeRaw as jest.Mock).mockImplementation(async () => {
        order.push('log');
        return 1;
      });
      await service.card({ studentId: PUPIL }, testUser({ role: Role.GUARDIAN, channel: 'APP' }));
      expect(recordedReads(tx)).toEqual([{ kind: 'TEACHING_TIME', channel: 'APP', ids: [PUPIL] }]);
      expect(order).toEqual(['subjects', 'log']);
    });

    it('asks a guardian which child', async () => {
      await expect(service.card({}, testUser({ role: Role.GUARDIAN }))).rejects.toThrow(BadRequestException);
    });
  });
});

describe('the stage verdicts in Swedish', () => {
  it('has a sentence for every verdict the fixture reaches, naming no pupil', () => {
    const cases = (fixture as unknown as { cases: { input: StageInput }[] }).cases;
    const names = new Map([['MA', 'Matematik'], ['NO', 'Naturorienterande ämnen'], ['BI', 'Biologi'], ['BL', 'Bild']]);
    for (const entry of cases) {
      for (const pupil of computePupilStages(entry.input).pupils) {
        for (const verdict of pupil.verdicts) {
          const sentence = describeStageVerdict(verdict, names);
          expect(sentence.length).toBeGreaterThan(20);
          expect(sentence).not.toContain(pupil.pupilId);
          expect(sentence).not.toMatch(/undefined|NaN|\bfel\b/);
        }
      }
    }
  });

  it('says a shortfall within the cap may be skolans val, and names the reference data', () => {
    const sentence = describeStageVerdict(
      {
        code: 'TIMPLAN_PUPIL_STAGE_BELOW_NATIONAL',
        severity: 'notice',
        pupilId: PUPIL,
        stage: 'HOG',
        subjectCode: 'BL',
        params: { versionCode: 'SFS2023:945/B1', nationalHours: 100, hours: 90, shortfallHours: 10, withinCap: 1, capPercent: 20 },
      },
      new Map([['BL', 'Bild']]),
    );
    expect(sentence).toBe(
      'En elev har planerat 90 h Bild i högstadiet, 10 h under timplanens 100 h (enligt referensdata, SFS2023:945/B1). Det ryms inom 20 % och kan vara skolans val.',
    );
  });
});
