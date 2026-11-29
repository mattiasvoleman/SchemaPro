import { teachingWeeks } from '../staffing/teaching-weeks';
import plannedFixture from './__fixtures__/timplan-planned-cases.json';
import { nationalCellOf } from './timplan-coverage';
import {
  computePlannedCoverage,
  nationalTopOf,
  type PlannedCoverageInput,
  type PlannedGroup,
  type PlannedPlan,
  type PlannedRequirement,
  type PlannedSubject,
} from './timplan-planned';

/**
 * Under Stryker the code under test is instrumented: every branch reports coverage for the test that reaches it, and every mutant is a
 * switch the code reads on each pass, which costs several times the CPU of the plain build. A bound held there measures the
 * instrumentation and the runner, not the code (the nightly slice 13 went red on 2026-11-29 at 3.2 s against 1.5 s on a reader nobody
 * had changed), and a mutant that does make the code slow is caught by Stryker's own timeout, which counts as detected. So the bound
 * holds in every ordinary run and not in a mutation run. The instrumented code keeps its counters on `globalThis.__stryker__`.
 */
const UNDER_STRYKER = (globalThis as { __stryker__?: unknown }).__stryker__ !== undefined;

/*
 * The rules of planerat mot timplan, each pinned by a hand-computed number.
 * The shared fixture (timplan-planned.contract.spec.ts) pins the whole
 * document against its own past; these say WHY a figure is what it is.
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const S = {
  MA: id(1),
  SV: id(2),
  SVA: id(3),
  EN: id(4),
  SPA: id(5),
  TY: id(6),
  MENT: id(7),
  SL: id(8),
  TX: id(9),
  TM: id(10),
  SLV: id(11),
  // The ämnesgrupper NO and SO with their children, as NationalSubjects.parentCode has them.
  NO: id(12),
  BI: id(13),
  FY: id(14),
  KE: id(15),
  SO: id(16),
  GE: id(17),
  HI: id(18),
  RE: id(19),
  SH: id(20),
};
const SUBJECTS: PlannedSubject[] = [
  { id: S.MA, name: 'Matematik', nationalCode: 'MA', countsTowardTimplan: true },
  { id: S.SV, name: 'Svenska', nationalCode: 'SV_SVA', countsTowardTimplan: true },
  { id: S.SVA, name: 'Svenska som andraspråk', nationalCode: 'SV_SVA', countsTowardTimplan: true },
  { id: S.EN, name: 'Engelska', nationalCode: 'EN', countsTowardTimplan: true },
  { id: S.SPA, name: 'Spanska', nationalCode: 'M2', countsTowardTimplan: true },
  { id: S.TY, name: 'Tyska', nationalCode: 'M2', countsTowardTimplan: true },
  { id: S.MENT, name: 'Mentorstid', nationalCode: null, countsTowardTimplan: false },
  // The slöjd of a school that divides it: one national subject, three school subjects.
  { id: S.SL, name: 'Slöjd', nationalCode: 'SL', countsTowardTimplan: true },
  { id: S.TX, name: 'Textilslöjd', nationalCode: 'SL', countsTowardTimplan: true },
  { id: S.TM, name: 'Trä- och metallslöjd', nationalCode: 'SL', countsTowardTimplan: true },
  // Another school subject with the code, which the timplan does not count.
  { id: S.SLV, name: 'Slöjdverkstad', nationalCode: 'SL', countsTowardTimplan: false },
];
/** A school that divides NO into Biologi, Fysik and Kemi and SO into its four, and keeps a subject of the group's own code. */
const GROUP_SUBJECTS: PlannedSubject[] = [
  { id: S.NO, name: 'Naturorienterande ämnen', nationalCode: 'NO', countsTowardTimplan: true },
  { id: S.BI, name: 'Biologi', nationalCode: 'BI', parentCode: 'NO', countsTowardTimplan: true },
  { id: S.FY, name: 'Fysik', nationalCode: 'FY', parentCode: 'NO', countsTowardTimplan: true },
  { id: S.KE, name: 'Kemi', nationalCode: 'KE', parentCode: 'NO', countsTowardTimplan: true },
  { id: S.SO, name: 'Samhällsorienterande ämnen', nationalCode: 'SO', countsTowardTimplan: true },
  { id: S.GE, name: 'Geografi', nationalCode: 'GE', parentCode: 'SO', countsTowardTimplan: true },
  { id: S.HI, name: 'Historia', nationalCode: 'HI', parentCode: 'SO', countsTowardTimplan: true },
  { id: S.RE, name: 'Religionskunskap', nationalCode: 'RE', parentCode: 'SO', countsTowardTimplan: true },
  { id: S.SH, name: 'Samhällskunskap', nationalCode: 'SH', parentCode: 'SO', countsTowardTimplan: true },
];
const PLAN = id(100);
const DRAFT = id(101);
const YEAR = { startDate: '2026-08-17', endDate: '2027-06-11' };

const plan = (
  entries: [string, number, number][],
  overrides: Partial<PlannedPlan> = {},
): PlannedPlan => ({
  id: PLAN,
  name: 'Grundskolan 2024',
  status: 'DECIDED',
  entries: entries.map(([subjectId, gradeLevel, minutesPerWeek]) => ({ subjectId, gradeLevel, minutesPerWeek })),
  ...overrides,
});

let serial = 1000;
const group = (name: string, kind: PlannedGroup['kind'] = 'CLASS', gradeLevel: number | null = 7): PlannedGroup => ({
  id: id(serial++),
  name,
  kind,
  gradeLevel,
});
const req = (
  g: PlannedGroup,
  subjectId: string,
  lessonsPerWeek: number,
  minutesPerLesson: number,
  extra: Partial<PlannedRequirement> = {},
): PlannedRequirement => ({
  id: id(serial++),
  studentGroupId: g.id,
  subjectId,
  lessonsPerWeek,
  minutesPerLesson,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  ...extra,
});
const pupil = (home: PlannedGroup | null, groups: PlannedGroup[] = []) => ({
  id: id(serial++),
  homeGroupId: home?.id ?? null,
  groupIds: groups.map((g) => g.id),
});

const input = (over: Partial<PlannedCoverageInput>): PlannedCoverageInput => ({
  year: YEAR,
  closures: [],
  plans: [plan([[S.MA, 7, 180]])],
  attachments: [{ gradeLevel: 7, localTimplanId: PLAN }],
  subjects: SUBJECTS,
  groups: [],
  requirements: [],
  pupils: [],
  includePupils: true,
  ...over,
});

const lineOf = (coverage: ReturnType<typeof computePlannedCoverage>, groupId: string, key: string) =>
  coverage.groups.find((g) => g.studentGroupId === groupId)!.lines.find((l) => l.key === key)!;

describe('computePlannedCoverage', () => {
  describe('a plan read in its lydelse’s numbering (SFS 2025:729)', () => {
    // 9A of 2028/29 is 2026/27's 7A two years on: the old cohort's eighth
    // school year, read on the older plan's row 8 — not its row 9, which no
    // plan of today's numbering has for this cohort.
    const older = plan([[S.MA, 8, 180], [S.MA, 9, 120]], { tioarig: false });
    const nineA = group('9A', 'CLASS', 9);
    const tioarig = (over: Partial<PlannedCoverageInput>) =>
      input({
        year: { startDate: '2028-08-14', endDate: '2029-06-08' },
        gradeNumbering: 'TIOARIG',
        plans: [older],
        attachments: [{ gradeLevel: 9, localTimplanId: PLAN }],
        groups: [nineA],
        requirements: [req(nineA, S.MA, 3, 60)],
        ...over,
      });

    it('reads an older plan one row down in a TIOARIG year', () => {
      expect(lineOf(computePlannedCoverage(tioarig({})), nineA.id, `subject:${S.MA}`).targetMinutesPerWeek).toBe(180);
    });

    it('reads a 2028 plan row for row, and a plan without a numbering in the year’s own', () => {
      const reformed = plan([[S.MA, 8, 180], [S.MA, 9, 120]], { tioarig: true });
      expect(lineOf(computePlannedCoverage(tioarig({ plans: [reformed] })), nineA.id, `subject:${S.MA}`).targetMinutesPerWeek).toBe(120);
      const unsaid = plan([[S.MA, 8, 180], [S.MA, 9, 120]]);
      expect(lineOf(computePlannedCoverage(tioarig({ plans: [unsaid] })), nineA.id, `subject:${S.MA}`).targetMinutesPerWeek).toBe(120);
    });

    it('notices a TIOARIG åk 1 on an older plan with no förskoleklass row as a plan giving it nothing', () => {
      const oneA = group('1A', 'CLASS', 1);
      const coverage = computePlannedCoverage(
        tioarig({ attachments: [{ gradeLevel: 1, localTimplanId: PLAN }], groups: [oneA], requirements: [req(oneA, S.MA, 3, 60)] }),
      );
      expect(coverage.verdicts.map((v) => v.code)).toContain('TIMPLAN_ATTACHED_PLAN_EMPTY');
    });
  });

  describe('the standardvecka', () => {
    it('halves an odd- or even-week row, and adds the two halves back to a whole week', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.MA, 7, 180], [S.EN, 7, 160]])],
          groups: [c],
          requirements: [
            req(c, S.MA, 6, 60, { recurrence: 'ODD_WEEKS' }),
            req(c, S.EN, 2, 80, { recurrence: 'EVEN_WEEKS' }),
            req(c, S.EN, 2, 80, { recurrence: 'ODD_WEEKS' }),
          ],
        }),
      );
      expect(lineOf(coverage, c.id, `subject:${S.MA}`)).toMatchObject({
        plannedMinutesPerWeek: 180,
        status: 'MET',
      });
      expect(lineOf(coverage, c.id, `subject:${S.EN}`)).toMatchObject({
        plannedMinutesPerWeek: 160,
        status: 'MET',
      });
      expect(coverage.verdicts).toEqual([]);
    });

    it('weighs a dated row by its share of the teaching weeks, lov subtracted, for the class’s own årskurs', () => {
      const c = group('2A', 'CLASS', 2);
      const closures = [
        { startDate: '2027-02-15', endDate: '2027-02-19' },
        { startDate: '2027-01-08', endDate: '2027-01-08', minGradeLevel: 1, maxGradeLevel: 3 },
      ];
      const spring = { startDate: '2027-01-04', endDate: '2027-06-11' };
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.MA, 2, 200]])],
          attachments: [{ gradeLevel: 2, localTimplanId: PLAN }],
          closures,
          groups: [c],
          requirements: [req(c, S.MA, 4, 50, spring)],
        }),
      );
      const share =
        teachingWeeks(spring, YEAR, closures, 2) / teachingWeeks({}, YEAR, closures, 2);
      const line = lineOf(coverage, c.id, `subject:${S.MA}`);
      expect(line.plannedMinutesPerWeek).toBe(Math.round(200 * share));
      expect(line.plannedHours).toBe(Math.round((200 * teachingWeeks(spring, YEAR, closures, 2)) / 6) / 10);
      expect(line.targetHours).toBe(Math.round((200 * teachingWeeks({}, YEAR, closures, 2)) / 6) / 10);
      expect(line.status).toBe('UNDER');
      // The studiedag is åk 1–3's: the same row in åk 7 weighs more.
      const c7 = group('7A');
      const seven = computePlannedCoverage(
        input({ closures, groups: [c7], requirements: [req(c7, S.MA, 4, 50, spring)] }),
      );
      expect(lineOf(seven, c7.id, `subject:${S.MA}`).plannedHours).toBeGreaterThan(line.plannedHours);
    });
  });

  describe('the class', () => {
    it('reads 175 planned as 3 × 60 as MET +5, and 240 as OVER: a whole lesson could go', () => {
      const a = group('9A', 'CLASS', 9);
      const b = group('9B', 'CLASS', 9);
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.MA, 9, 175]])],
          attachments: [{ gradeLevel: 9, localTimplanId: PLAN }],
          groups: [a, b],
          requirements: [req(a, S.MA, 3, 60), req(b, S.MA, 4, 60)],
        }),
      );
      expect(lineOf(coverage, a.id, `subject:${S.MA}`)).toMatchObject({
        deltaMinutesPerWeek: 5,
        status: 'MET',
        covered: true,
      });
      expect(lineOf(coverage, b.id, `subject:${S.MA}`)).toMatchObject({
        deltaMinutesPerWeek: 65,
        status: 'OVER',
      });
      expect(coverage.verdicts).toEqual([
        expect.objectContaining({
          code: 'TIMPLAN_GROUP_OVERPLANNED',
          severity: 'notice',
          studentGroupId: b.id,
          params: expect.objectContaining({ surplusMinutesPerWeek: 65, groupName: '9B' }),
        }),
      ]);
    });

    it('measures the surplus against the smallest WEIGHTED lesson: half an odd-week lesson is enough to be OVER', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({
          groups: [c],
          requirements: [req(c, S.MA, 3, 60), req(c, S.MA, 1, 60, { recurrence: 'ODD_WEEKS' })],
        }),
      );
      // 180 + 30: removing the odd-week lesson still meets the target.
      expect(lineOf(coverage, c.id, `subject:${S.MA}`)).toMatchObject({
        plannedMinutesPerWeek: 210,
        status: 'OVER',
      });
    });

    it('says UNPLANNED for nothing, UNDER for too little, with the deficit in minutes', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.MA, 7, 180], [S.EN, 7, 160]])],
          groups: [c],
          requirements: [req(c, S.MA, 2, 60)],
        }),
      );
      expect(coverage.verdicts.map((v) => [v.code, v.params.deficitMinutesPerWeek])).toEqual([
        ['TIMPLAN_GROUP_UNPLANNED', 160],
        ['TIMPLAN_GROUP_UNDERPLANNED', 60],
      ]);
      expect(coverage.groups[0]).toMatchObject({ linesWithTarget: 2, linesCovered: 0 });
    });

    it('leaves mentorstid out of every figure, the class totals included', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.MA, 7, 180], [S.MENT, 7, 20]])],
          groups: [c],
          requirements: [req(c, S.MA, 3, 60), req(c, S.MENT, 1, 20)],
        }),
      );
      expect(coverage.groups[0]).toMatchObject({ plannedMinutesPerWeek: 180, targetMinutesPerWeek: 180 });
      expect(coverage.cells.map((cell) => cell.subjectId)).toEqual([S.MA]);
    });
  });

  describe('alternatives', () => {
    it('meets SV_SVA with Svenska alone, and takes the highest target among the alternatives', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SV, 7, 200], [S.SVA, 7, 260]])],
          groups: [c],
          requirements: [req(c, S.SV, 4, 65)],
        }),
      );
      const line = lineOf(coverage, c.id, 'alt:SV_SVA');
      expect(line).toMatchObject({
        subjectIds: [S.SV, S.SVA],
        targetMinutesPerWeek: 260,
        plannedMinutesPerWeek: 260,
        status: 'MET',
      });
      // Both cells shown, the line's status on each: SvA's 0 / 260 is not red.
      expect(coverage.cells.filter((cell) => cell.alternativeCode === 'SV_SVA')).toEqual([
        expect.objectContaining({ subjectId: S.SV, targetMinutesPerWeek: 200, plannedMinutesPerWeek: 260, status: 'MET' }),
        expect.objectContaining({ subjectId: S.SVA, targetMinutesPerWeek: 260, plannedMinutesPerWeek: 0, status: 'MET' }),
      ]);
      // The class's target total counts the line once, at its highest target.
      expect(coverage.groups[0]!.targetMinutesPerWeek).toBe(260);
    });

    it('judges a class whose språkval is taught in teaching groups through its pupils, and names the one without', () => {
      const c = group('8A', 'CLASS', 8);
      const spanska = group('Spanska 8', 'TEACHING_GROUP', null);
      const tyska = group('Tyska 8', 'TEACHING_GROUP', null);
      const withSpanska = pupil(c, [spanska]);
      const withTyska = pupil(c, [tyska]);
      const without = pupil(c);
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SPA, 8, 90], [S.TY, 8, 90]])],
          attachments: [{ gradeLevel: 8, localTimplanId: PLAN }],
          groups: [c, spanska, tyska],
          requirements: [req(spanska, S.SPA, 3, 30), req(tyska, S.TY, 2, 45)],
          pupils: [withSpanska, withTyska, without],
        }),
      );
      const line = lineOf(coverage, c.id, 'alt:M2');
      expect(line).toMatchObject({
        plannedMinutesPerWeek: 0,
        status: 'PUPILS',
        covered: false,
        teachingGroupIds: [spanska.id, tyska.id],
        pupils: { min: 0, median: 90, max: 90, below: 1 },
      });
      expect(coverage.verdicts).toEqual([
        expect.objectContaining({
          code: 'TIMPLAN_PUPIL_UNDERPLANNED',
          pupilId: without.id,
          alternativeCode: 'M2',
          subjectIds: [S.SPA, S.TY],
          params: expect.objectContaining({ subjectName: 'Spanska / Tyska', deficitMinutesPerWeek: 90 }),
        }),
      ]);
      expect(coverage.pupils!.map((p) => p.pupilId)).toEqual([without.id]);
      expect(coverage.pupilsBelowTarget).toBe(1);
    });

    it('meets the line for a pupil reading SvA in a group on top of the class’s Svenska', () => {
      const c = group('7A');
      const sva = group('SvA 7', 'TEACHING_GROUP', 7);
      const reader = pupil(c, [sva]);
      const other = pupil(c);
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SV, 7, 200], [S.SVA, 7, 200]])],
          groups: [c, sva],
          requirements: [req(c, S.SV, 3, 60), req(sva, S.SVA, 1, 60)],
          pupils: [reader, other],
        }),
      );
      // The class gives 180 of 200; the SvA group lifts its reader to 240.
      expect(lineOf(coverage, c.id, 'alt:SV_SVA')).toMatchObject({ status: 'PUPILS', pupils: { min: 180, max: 240, below: 1 } });
      expect(coverage.verdicts.map((v) => [v.code, v.pupilId])).toEqual([['TIMPLAN_PUPIL_UNDERPLANNED', other.id]]);
      // Svenska and SvA are two subjects: reading both is not double planning.
      expect(coverage.verdicts.some((v) => v.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED')).toBe(false);
    });
  });

  describe('the parts of a national subject', () => {
    const SLOJD_PLAN = (target: number) => plan([[S.SL, 7, target]]);

    it('sums the entries of the parts, where the alternatives take the highest', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SL, 7, 20], [S.TX, 7, 25], [S.TM, 7, 30]])],
          groups: [c],
          requirements: [req(c, S.TX, 1, 60), req(c, S.TM, 1, 15)],
        }),
      );
      const line = lineOf(coverage, c.id, 'national:SL');
      expect(line).toMatchObject({
        alternativeCode: null,
        nationalCode: 'SL',
        subjectIds: [S.SL, S.TX, S.TM],
        targetMinutesPerWeek: 75,
        plannedMinutesPerWeek: 75,
        status: 'MET',
      });
      // The cells keep each subject's own entry and rows, and share the line's status.
      expect(coverage.cells.map((cell) => [cell.subjectId, cell.targetMinutesPerWeek, cell.plannedMinutesPerWeek, cell.nationalCode])).toEqual([
        [S.SL, 20, 0, 'SL'],
        [S.TX, 25, 60, 'SL'],
        [S.TM, 30, 15, 'SL'],
      ]);
      // The class total counts the line once, at the sum.
      expect(coverage.groups[0]!.targetMinutesPerWeek).toBe(75);
      expect(coverage.groups[0]!.linesWithTarget).toBe(1);
    });

    it('reads the rows of a part against an entry on another part', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({ plans: [SLOJD_PLAN(65)], groups: [c], requirements: [req(c, S.TX, 1, 40)] }),
      );
      expect(lineOf(coverage, c.id, 'national:SL')).toMatchObject({
        subjectIds: [S.SL, S.TX],
        targetMinutesPerWeek: 65,
        plannedMinutesPerWeek: 40,
        status: 'UNDER',
      });
      expect(coverage.verdicts.map((verdict) => [verdict.code, verdict.subjectIds, verdict.params.subjectName])).toEqual([
        ['TIMPLAN_GROUP_UNDERPLANNED', [S.SL, S.TX], 'Slöjd / Textilslöjd'],
      ]);
    });

    it('keys the line by the code of the school, the same for every class and pupil', () => {
      const a = group('7A');
      const b = group('7B');
      const coverage = computePlannedCoverage(
        input({
          plans: [SLOJD_PLAN(65)],
          groups: [a, b],
          // 7A has a post in Slöjd alone, 7B in Textilslöjd alone.
          requirements: [req(a, S.SL, 1, 65), req(b, S.TX, 1, 65)],
          pupils: [pupil(a), pupil(b)],
        }),
      );
      expect(coverage.groups.map((g) => g.lines.map((l) => l.key))).toEqual([['national:SL'], ['national:SL']]);
      expect(coverage.groups.map((g) => g.lines[0]!.status)).toEqual(['MET', 'MET']);
    });

    it('leaves a subject whose code no other counted subject carries on its own line, and a subject the timplan does not count out of one', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SL, 7, 65], [S.MA, 7, 180]])],
          // Slöjdverkstad shares SL but does not count: Slöjd is alone on its code.
          subjects: SUBJECTS.filter((s) => s.id !== S.TX && s.id !== S.TM),
          groups: [c],
          requirements: [req(c, S.SL, 1, 65), req(c, S.SLV, 1, 40), req(c, S.MA, 3, 60)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.nationalCode, l.subjectIds])).toEqual([
        [`subject:${S.MA}`, undefined, [S.MA]],
        [`subject:${S.SL}`, undefined, [S.SL]],
      ]);
      expect(coverage.cells.find((cell) => cell.subjectId === S.SL)).not.toHaveProperty('nationalCode');
    });

    it('does not mistake the alternatives for parts: SV_SVA and M2 keep their own kind and the highest target, whichever entry comes first', () => {
      const c = group('7A');
      for (const entries of [[S.SV, S.SVA], [S.SVA, S.SV]]) {
        const coverage = computePlannedCoverage(
          input({
            plans: [plan([[entries[0]!, 7, 260], [entries[1]!, 7, 200]])],
            groups: [c],
            requirements: [req(c, S.SV, 4, 65)],
          }),
        );
        const line = lineOf(coverage, c.id, 'alt:SV_SVA');
        expect(line).toMatchObject({ alternativeCode: 'SV_SVA', targetMinutesPerWeek: 260 });
        expect(line).not.toHaveProperty('nationalCode');
      }
    });

    describe('in the halves of a class', () => {
      // 7A's halves read textil and trä in turn, the class has no slöjd post of its own.
      const AUTUMN = { startDate: null, endDate: '2027-01-03' };
      const SPRING = { startDate: '2027-01-04', endDate: null };
      const setup = (rows: (c: PlannedGroup, h1: PlannedGroup, h2: PlannedGroup) => PlannedRequirement[]) => {
        const c = group('7A');
        const h1: PlannedGroup = { ...group('7A:1', 'TEACHING_GROUP', 7), halfOfId: c.id };
        const h2: PlannedGroup = { ...group('7A:2', 'TEACHING_GROUP', 7), halfOfId: c.id };
        const pupils = [pupil(c, [h1]), pupil(c, [h2])];
        const coverage = computePlannedCoverage(
          input({
            year: { startDate: '2026-08-18', endDate: '2027-06-10' },
            plans: [SLOJD_PLAN(60)],
            groups: [c, h1, h2],
            requirements: rows(c, h1, h2),
            pupils,
          }),
        );
        return { c, h1, h2, pupils, coverage };
      };

      it('counts the halves as carriers of the line and each pupil’s two parts as one: 28 + 32 of 60', () => {
        const { c, h1, h2, coverage } = setup((_c, a, b) => [
          req(a, S.TX, 1, 60, AUTUMN),
          req(a, S.TM, 1, 60, SPRING),
          req(b, S.TM, 1, 60, AUTUMN),
          req(b, S.TX, 1, 60, SPRING),
        ]);
        expect(lineOf(coverage, c.id, 'national:SL')).toMatchObject({
          status: 'PUPILS',
          plannedMinutesPerWeek: 0,
          covered: true,
          teachingGroupIds: [h1.id, h2.id],
          pupils: { min: 60, median: 60, max: 60, below: 0 },
        });
        // Neither pupil reads the same part from two groups, nor two alternatives.
        expect(coverage.verdicts).toEqual([]);
        expect(coverage.pupils).toEqual([]);
      });

      it('lists a pupil who is short on the line on their own, with the part they read as the source', () => {
        const { c, coverage } = setup((_c, a, b) => [
          req(a, S.TX, 1, 60, AUTUMN),
          req(a, S.TM, 1, 60, SPRING),
          req(b, S.TM, 1, 60, AUTUMN),
        ]);
        expect(coverage.pupilsBelowTarget).toBe(1);
        expect(lineOf(coverage, c.id, 'national:SL').pupils).toEqual({ min: 28, median: 44, max: 60, below: 1 });
        expect(coverage.pupils).toEqual([
          expect.objectContaining({
            lines: [
              expect.objectContaining({
                key: 'national:SL',
                nationalCode: 'SL',
                subjectIds: [S.SL, S.TM],
                status: 'UNDER',
                plannedMinutesPerWeek: 28,
                sources: [expect.objectContaining({ subjectId: S.TM, minutesPerWeek: 28 })],
              }),
            ],
          }),
        ]);
      });

      it('still calls the same part from two groups double planned, as a part and not as a line', () => {
        const { coverage } = setup((c, a) => [req(c, S.TM, 1, 30), req(a, S.TM, 1, 30)]);
        const doubles = coverage.verdicts.filter((verdict) => verdict.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED');
        expect(doubles.map((verdict) => [verdict.subjectIds, verdict.alternativeCode])).toEqual([[[S.TM], undefined]]);
      });

      it('does not call two different parts from the class and a half double planned', () => {
        const { coverage } = setup((c, a) => [req(c, S.TX, 1, 30), req(a, S.TM, 1, 30)]);
        expect(coverage.verdicts.filter((verdict) => verdict.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED')).toEqual([]);
      });

      it('keeps the swap of two subjects exempt when the subject the class keeps is a part of a line', () => {
        // 7A keeps trä 2 × 25, the halves read hemkunskap and trä in turn: the
        // class’s trä and the half’s are one planning, as with slöjd itself.
        const c = group('7A');
        const h1: PlannedGroup = { ...group('7A:1', 'TEACHING_GROUP', 7), halfOfId: c.id };
        const h2: PlannedGroup = { ...group('7A:2', 'TEACHING_GROUP', 7), halfOfId: c.id };
        const HKK = id(40);
        const coverage = computePlannedCoverage(
          input({
            plans: [SLOJD_PLAN(65)],
            subjects: [...SUBJECTS, { id: HKK, name: 'Hem- och konsumentkunskap', nationalCode: 'HKK', countsTowardTimplan: true }],
            groups: [c, h1, h2],
            requirements: [
              req(c, S.TM, 2, 25),
              req(h1, HKK, 1, 70, AUTUMN),
              req(h1, S.TM, 1, 70, SPRING),
              req(h2, S.TM, 1, 70, AUTUMN),
              req(h2, HKK, 1, 70, SPRING),
            ],
            pupils: [pupil(c, [h1]), pupil(c, [h2])],
          }),
        );
        expect(coverage.verdicts.filter((verdict) => verdict.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED')).toEqual([]);
        expect(lineOf(coverage, c.id, 'national:SL').pupils!.min).toBeGreaterThanOrEqual(65);
      });
    });
  });

  describe('the children of an ämnesgrupp', () => {
    // Biologi, Fysik and Kemi roll up to NO, Geografi, Historia, Religion and
    // Samhällskunskap to SO, as P1 and Stadium roll them: the line is the
    // group's, whichever of its subjects carries the target or the posts.
    const { NO, BI, FY, KE, SO, GE, HI, RE, SH } = S;
    const withGroups = (over: Partial<PlannedCoverageInput>) =>
      input({ subjects: [...SUBJECTS, ...GROUP_SUBJECTS], ...over });

    it('meets a target on NO with posts on Biologi, Fysik and Kemi, in one line and no NO_TARGET', () => {
      // The review reproduction: target 90 on NO, 30 + 30 + 30 on the children.
      // The line read UNPLANNED 90 of 0 beside three NO_TARGET lines.
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90]])],
          groups: [c],
          requirements: [req(c, BI, 1, 30), req(c, FY, 1, 30), req(c, KE, 1, 30)],
          pupils: [pupil(c)],
        }),
      );
      expect(coverage.groups[0]!.lines).toEqual([
        expect.objectContaining({
          key: 'national:NO',
          alternativeCode: null,
          nationalCode: 'NO',
          subjectIds: [BI, FY, KE, NO],
          targetMinutesPerWeek: 90,
          plannedMinutesPerWeek: 90,
          deltaMinutesPerWeek: 0,
          status: 'MET',
          covered: true,
        }),
      ]);
      expect(coverage.verdicts).toEqual([]);
      // Each cell keeps its own entry and rows, and says which line it is on.
      expect(
        coverage.cells.map((cell) => [cell.subjectId, cell.targetMinutesPerWeek, cell.plannedMinutesPerWeek, cell.nationalCode, cell.status]),
      ).toEqual([
        [BI, null, 30, 'NO', 'MET'],
        [FY, null, 30, 'NO', 'MET'],
        [KE, null, 30, 'NO', 'MET'],
        [NO, 90, 0, 'NO', 'MET'],
      ]);
      expect(coverage.groups[0]!.targetMinutesPerWeek).toBe(90);
      expect(coverage.groups[0]!.linesWithTarget).toBe(1);
    });

    it('meets a target on SO with posts on Geografi, Historia, Religionskunskap and Samhällskunskap, and keeps NO and SO apart', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[SO, 7, 120], [NO, 7, 90]])],
          groups: [c],
          requirements: [
            req(c, GE, 1, 30),
            req(c, HI, 1, 30),
            req(c, RE, 1, 30),
            req(c, SH, 1, 30),
            req(c, BI, 1, 45),
            req(c, KE, 1, 45),
          ],
        }),
      );
      expect(coverage.groups[0]!.lines.map((line) => [line.key, line.targetMinutesPerWeek, line.plannedMinutesPerWeek, line.status])).toEqual([
        ['national:NO', 90, 90, 'MET'],
        ['national:SO', 120, 120, 'MET'],
      ]);
      expect(coverage.verdicts).toEqual([]);
    });

    it('keeps a child the plan names on its own line, as before the roll-up: Kemi asked for and not planned is unplanned', () => {
      // The plan names the children, Biologi 60, Fysik 60, Kemi 60 (P1's own
      // form). A class with Biologi 2 × 60 and Fysik 1 × 60 and no Kemi was
      // 180 of 180 MET when the three were one line.
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[BI, 7, 60], [FY, 7, 60], [KE, 7, 60]])],
          groups: [c],
          requirements: [req(c, BI, 2, 60), req(c, FY, 1, 60)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.nationalCode, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status])).toEqual([
        [`subject:${BI}`, undefined, 60, 120, 'OVER'],
        [`subject:${FY}`, undefined, 60, 60, 'MET'],
        [`subject:${KE}`, undefined, 60, 0, 'UNPLANNED'],
      ]);
      expect(coverage.verdicts.map((verdict) => [verdict.code, verdict.params.subjectName])).toEqual([
        ['TIMPLAN_GROUP_UNPLANNED', 'Kemi'],
        ['TIMPLAN_GROUP_OVERPLANNED', 'Biologi'],
      ]);
      expect(coverage.cells.map((cell) => [cell.subjectId, cell.targetMinutesPerWeek, cell.plannedMinutesPerWeek])).toEqual([
        [BI, 60, 120],
        [FY, 60, 60],
        [KE, 60, 0],
      ]);
      expect(coverage.cells.every((cell) => !('nationalCode' in cell))).toBe(true);
    });

    it('holds a child the plan names to its own entry and the others to the group’s: NO 90 beside Biologi 30', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90], [BI, 7, 30]])],
          groups: [c],
          // Biologi's post is held to Biologi's 30; Fysik and Kemi go to NO's 90.
          requirements: [req(c, BI, 1, 30), req(c, FY, 1, 45), req(c, KE, 1, 45)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.nationalCode, l.subjectIds, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status])).toEqual([
        [`subject:${BI}`, undefined, [BI], 30, 30, 'MET'],
        ['national:NO', 'NO', [FY, KE, NO], 90, 90, 'MET'],
      ]);
      const short = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90], [BI, 7, 30]])],
          groups: [c],
          requirements: [req(c, BI, 3, 30)],
        }),
      );
      expect(short.groups[0]!.lines.map((l) => [l.key, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status])).toEqual([
        [`subject:${BI}`, 30, 90, 'OVER'],
        ['national:NO', 90, 0, 'UNPLANNED'],
      ]);
    });

    it('is the group’s alone when the plan names every child: NO 90 with Biologi, Fysik and Kemi 30 is four lines, as before the roll-up', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90], [BI, 7, 30], [FY, 7, 30], [KE, 7, 30]])],
          groups: [c],
          requirements: [req(c, NO, 1, 90), req(c, BI, 1, 30), req(c, FY, 1, 30)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.nationalCode, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status])).toEqual([
        [`subject:${BI}`, undefined, 30, 30, 'MET'],
        [`subject:${FY}`, undefined, 30, 30, 'MET'],
        [`subject:${KE}`, undefined, 30, 0, 'UNPLANNED'],
        // The group's own subject is alone on its line: it keeps 'subject:<id>'.
        [`subject:${NO}`, undefined, 90, 90, 'MET'],
      ]);
    });

    it('sums two subjects of a child the plan names, as #249 sums two of one code: Biologi and Biologi fördjupning', () => {
      const BIF = id(30);
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[BI, 7, 60]])],
          subjects: [...SUBJECTS, ...GROUP_SUBJECTS, { id: BIF, name: 'Biologi fördjupning', nationalCode: 'BI', parentCode: 'NO', countsTowardTimplan: true }],
          groups: [c],
          requirements: [req(c, BI, 1, 30), req(c, BIF, 1, 30)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.nationalCode, l.subjectIds, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status])).toEqual([
        ['national:BI', 'BI', [BI, BIF], 60, 60, 'MET'],
      ]);
      // Unnamed, the same two are the group's.
      const rolled = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 60]])],
          subjects: [...SUBJECTS, ...GROUP_SUBJECTS, { id: BIF, name: 'Biologi fördjupning', nationalCode: 'BI', parentCode: 'NO', countsTowardTimplan: true }],
          groups: [c],
          requirements: [req(c, BI, 1, 30), req(c, BIF, 1, 30)],
        }),
      );
      expect(rolled.groups[0]!.lines.map((l) => [l.key, l.nationalCode, l.targetMinutesPerWeek, l.plannedMinutesPerWeek])).toEqual([
        ['national:NO', 'NO', 60, 60],
      ]);
    });

    it('reads the same children as the group’s in one årskurs and as their own in another, by what each årskurs’s plan names', () => {
      const a = group('7A');
      const b = group('8A', 'CLASS', 8);
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90], [BI, 8, 60], [FY, 8, 30]])],
          attachments: [
            { gradeLevel: 7, localTimplanId: PLAN },
            { gradeLevel: 8, localTimplanId: PLAN },
          ],
          groups: [a, b],
          requirements: [req(a, BI, 1, 45), req(a, FY, 1, 45), req(b, BI, 1, 60), req(b, FY, 1, 30)],
          pupils: [pupil(a), pupil(b)],
        }),
      );
      expect(coverage.groups.map((g) => g.lines.map((l) => [l.key, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status]))).toEqual([
        [['national:NO', 90, 90, 'MET']],
        [
          [`subject:${BI}`, 60, 60, 'MET'],
          [`subject:${FY}`, 30, 30, 'MET'],
        ],
      ]);
      // The pupils of 8A are read on the same lines as their class.
      expect(coverage.verdicts).toEqual([]);
    });

    it('keys the line on the group’s code when its first subject is a child: no entry on NO, posts on Biologi and Fysik', () => {
      // The line takes its first subject's code if it is not told otherwise:
      // with no entry on NO the children make it, and its code is still NO.
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[S.MA, 7, 100]])],
          groups: [c],
          requirements: [req(c, BI, 1, 30), req(c, FY, 1, 30)],
        }),
      );
      expect(lineOf(coverage, c.id, 'national:NO')).toMatchObject({
        nationalCode: 'NO',
        subjectIds: [BI, FY],
        targetMinutesPerWeek: null,
        status: 'NO_TARGET',
      });
      expect(coverage.cells.filter((cell) => cell.subjectId !== S.MA).map((cell) => cell.nationalCode)).toEqual(['NO', 'NO']);
    });

    it('names a child by an entry of one minute, the least there is', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90], [KE, 7, 1]])],
          groups: [c],
          requirements: [req(c, BI, 1, 45), req(c, FY, 1, 45)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status])).toEqual([
        ['national:NO', 90, 90, 'MET'],
        [`subject:${KE}`, 1, 0, 'UNPLANNED'],
      ]);
    });

    it('does not read an entry of no minutes as naming the child', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90], [KE, 7, 0]])],
          groups: [c],
          requirements: [req(c, BI, 1, 45), req(c, FY, 1, 45)],
        }),
      );
      expect(lineOf(coverage, c.id, 'national:NO')).toMatchObject({ subjectIds: [BI, FY, KE, NO], targetMinutesPerWeek: 90, plannedMinutesPerWeek: 90, status: 'MET' });
    });

    it('does not judge a child’s minimum under a plan that states the group alone: Kemi with no post is on a line met by Biologi and Fysik', () => {
      // P1 holds each child to the minimum its lydelse prints; this module
      // compares the posts with the plan's line.
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 90]])],
          groups: [c],
          requirements: [req(c, BI, 1, 60), req(c, FY, 1, 30)],
          pupils: [pupil(c)],
        }),
      );
      expect(lineOf(coverage, c.id, 'national:NO')).toMatchObject({ plannedMinutesPerWeek: 90, status: 'MET' });
      expect(coverage.verdicts).toEqual([]);
      expect(coverage.pupilsBelowTarget).toBe(0);
    });

    it('keeps a child on its own line when no other counted subject rolls up to the same group', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[BI, 7, 45]])],
          // Biologi is the only subject of NO the school has.
          subjects: [...SUBJECTS, GROUP_SUBJECTS.find((subject) => subject.id === BI)!],
          groups: [c],
          requirements: [req(c, BI, 1, 45)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.nationalCode, l.subjectIds])).toEqual([
        [`subject:${BI}`, undefined, [BI]],
      ]);
      expect(coverage.cells[0]).not.toHaveProperty('nationalCode');
    });

    it('puts a child and a subject of the group’s own code on one line, so a school with both reads one NO', () => {
      // Åk 4 teaches NO as one subject, åk 8 its children: the key is the same.
      const a = group('4A', 'CLASS', 4);
      const b = group('8A', 'CLASS', 8);
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 4, 60], [NO, 8, 90]])],
          attachments: [
            { gradeLevel: 4, localTimplanId: PLAN },
            { gradeLevel: 8, localTimplanId: PLAN },
          ],
          groups: [a, b],
          requirements: [req(a, NO, 1, 60), req(b, BI, 3, 30)],
        }),
      );
      expect(coverage.groups.map((g) => g.lines.map((l) => [l.key, l.targetMinutesPerWeek, l.plannedMinutesPerWeek, l.status]))).toEqual([
        [['national:NO', 60, 60, 'MET']],
        [['national:NO', 90, 90, 'MET']],
      ]);
    });

    it('leaves a group out of the line when the timplan does not count its subject, and the children alone share nothing', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[BI, 7, 45]])],
          subjects: [
            { ...GROUP_SUBJECTS[0]!, countsTowardTimplan: false },
            GROUP_SUBJECTS.find((subject) => subject.id === BI)!,
          ],
          groups: [c],
          requirements: [req(c, BI, 1, 45), req(c, NO, 1, 45)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.subjectIds])).toEqual([[`subject:${BI}`, [BI]]]);
    });

    it('is not an alternative, and takes nothing from SV_SVA or M2', () => {
      const c = group('7A');
      const coverage = computePlannedCoverage(
        withGroups({
          plans: [plan([[NO, 7, 60], [S.SV, 7, 200], [S.SVA, 7, 200]])],
          groups: [c],
          requirements: [req(c, BI, 1, 30), req(c, FY, 1, 30), req(c, S.SV, 4, 50)],
        }),
      );
      expect(coverage.groups[0]!.lines.map((l) => [l.key, l.alternativeCode, l.nationalCode, l.targetMinutesPerWeek])).toEqual([
        ['national:NO', null, 'NO', 60],
        ['alt:SV_SVA', 'SV_SVA', undefined, 200],
      ]);
    });

    describe('the pupil', () => {
      it('adds the children a pupil reads from the class and a teaching group, and does not call it double planning', () => {
        const c = group('7A');
        const g = group('Fysik 7', 'TEACHING_GROUP', null);
        const coverage = computePlannedCoverage(
          withGroups({
            plans: [plan([[NO, 7, 90]])],
            groups: [c, g],
            requirements: [req(c, BI, 1, 30), req(c, KE, 1, 30), req(g, FY, 1, 30)],
            pupils: [pupil(c, [g]), pupil(c)],
          }),
        );
        // The pupil in the group reads 90 of 90; the other 60 of 90.
        expect(lineOf(coverage, c.id, 'national:NO').pupils).toEqual({ min: 60, median: 75, max: 90, below: 1 });
        expect(coverage.verdicts.filter((verdict) => verdict.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED')).toEqual([]);
      });

      it('still calls the same child from two groups double planned, as a subject and not as the line', () => {
        const c = group('7A');
        const g = group('Biologi 7', 'TEACHING_GROUP', null);
        const coverage = computePlannedCoverage(
          withGroups({
            plans: [plan([[NO, 7, 60]])],
            groups: [c, g],
            requirements: [req(c, BI, 1, 30), req(c, KE, 1, 30), req(g, BI, 1, 30)],
            pupils: [pupil(c, [g])],
          }),
        );
        const doubles = coverage.verdicts.filter((verdict) => verdict.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED');
        expect(doubles.map((verdict) => [verdict.subjectIds, verdict.alternativeCode])).toEqual([[[BI], undefined]]);
      });

      it('lists a pupil short on the line on their own, on the group’s line with the group as nationalCode', () => {
        // The class plans nothing of NO; two groups carry it, Biologi 90 for one
        // pupil and Fysik 60 for the other: the class is read through its
        // pupils, and the second is 60 of 90 on their own.
        const c = group('7A');
        const bi = group('Biologi 7', 'TEACHING_GROUP', null);
        const fy = group('Fysik 7', 'TEACHING_GROUP', null);
        const coverage = computePlannedCoverage(
          withGroups({
            plans: [plan([[NO, 7, 90]])],
            groups: [c, bi, fy],
            requirements: [req(bi, BI, 1, 90), req(fy, FY, 1, 60)],
            pupils: [pupil(c, [bi]), pupil(c, [fy])],
          }),
        );
        expect(lineOf(coverage, c.id, 'national:NO')).toMatchObject({
          status: 'PUPILS',
          teachingGroupIds: [bi.id, fy.id],
          pupils: { min: 60, max: 90, below: 1 },
        });
        expect(coverage.pupils).toEqual([
          expect.objectContaining({
            lines: [
              expect.objectContaining({
                key: 'national:NO',
                nationalCode: 'NO',
                status: 'UNDER',
                plannedMinutesPerWeek: 60,
                sources: [expect.objectContaining({ subjectId: FY, minutesPerWeek: 60 })],
              }),
            ],
          }),
        ]);
      });
    });

    describe('under a plan that names the children', () => {
      it('lets teaching groups carry a named child’s own line: Kemi 60 read by every pupil from a group is PUPILS, not unplanned', () => {
        const c = group('7A');
        const kemi = group('Kemi 7', 'TEACHING_GROUP', null);
        const coverage = computePlannedCoverage(
          withGroups({
            plans: [plan([[KE, 7, 60]])],
            groups: [c, kemi],
            requirements: [req(kemi, KE, 1, 60)],
            pupils: [pupil(c, [kemi]), pupil(c, [kemi])],
          }),
        );
        expect(lineOf(coverage, c.id, `subject:${KE}`)).toMatchObject({
          status: 'PUPILS',
          teachingGroupIds: [kemi.id],
          pupils: { min: 60, max: 60, below: 0 },
        });
        expect(coverage.verdicts).toEqual([]);
      });

      it('lists an ersättande grupp’s pupil short on the child’s line on their own, the class’s Kemi taken off them', () => {
        // The plan names Kemi 60; 7A gives Kemi 1 × 30, so the class is UNDER
        // and says so. 7A-val replaces Kemi (its pupil reads matematik there):
        // that pupil's 0 of 60 is their own finding and listed, where the other
        // pupil's 30 of 60 is the class's and only counted.
        const c = group('7A');
        const val = { ...group('7A-val', 'TEACHING_GROUP', null), replacesSubjectId: KE };
        const coverage = computePlannedCoverage(
          withGroups({
            plans: [plan([[KE, 7, 60]])],
            groups: [c, val],
            requirements: [req(c, KE, 1, 30), req(val, S.MA, 1, 30)],
            pupils: [pupil(c, [val]), pupil(c)],
          }),
        );
        expect(lineOf(coverage, c.id, `subject:${KE}`)).toMatchObject({ status: 'UNDER', pupils: { min: 0, max: 30, below: 2 } });
        expect(coverage.pupilsBelowTarget).toBe(2);
        expect(coverage.pupils).toEqual([
          expect.objectContaining({
            lines: [expect.objectContaining({ key: `subject:${KE}`, status: 'UNDER', plannedMinutesPerWeek: 0 })],
          }),
        ]);
        expect(coverage.verdicts.map((verdict) => [verdict.code, verdict.subjectIds])).toEqual([
          ['TIMPLAN_GROUP_UNDERPLANNED', [KE]],
          ['TIMPLAN_PUPIL_UNDERPLANNED', [KE]],
        ]);
      });
    });

    describe('the top code', () => {
      const STATUTE: [string, string | null][] = [
        ['NO', null],
        ['BI', 'NO'],
        ['FY', 'NO'],
        ['KE', 'NO'],
        ['SO', null],
        ['GE', 'SO'],
        ['HI', 'SO'],
        ['RE', 'SO'],
        ['SH', 'SO'],
        ['MA', null],
        ['SL', null],
        ['SV_SVA', null],
        ['M2', null],
      ];

      it('is the one P1 and Stadium roll a code up to (nationalCellOf)', () => {
        const parentOf = new Map(STATUTE);
        for (const [code, parentCode] of STATUTE) {
          expect(nationalTopOf({ nationalCode: code, parentCode })).toBe(nationalCellOf(code, 'HOG', parentOf, new Set()).top);
        }
      });

      it('reads a missing parent as none, and a subject outside the national timplan as none', () => {
        expect(nationalTopOf({ nationalCode: 'BI' })).toBe('BI');
        expect(nationalTopOf({ nationalCode: 'BI', parentCode: null })).toBe('BI');
        expect(nationalTopOf({ nationalCode: null, parentCode: 'NO' })).toBeNull();
      });
    });
  });

  describe('a teaching group that reaches a few pupils of a short class', () => {
    // Review reproduction (P2 review, lens regler): one pupil of 25 in an SvA
    // group, or in anpassad idrott, turned the whole class's shortfall into
    // PUPILS — no class verdict, a neutral cell, 24 pupil verdicts for the
    // admin and nothing at all for the teacher.
    it('keeps the class verdict for Svenska 180 of 200 when one pupil of 25 reads SvA in a group', () => {
      const c = group('7A');
      const sva = group('SvA 7', 'TEACHING_GROUP', null);
      const reader = pupil(c, [sva]);
      const rest = Array.from({ length: 24 }, () => pupil(c));
      const world = input({
        plans: [plan([[S.SV, 7, 200], [S.SVA, 7, 200]])],
        groups: [c, sva],
        requirements: [req(c, S.SV, 3, 60), req(sva, S.SVA, 3, 60)],
        pupils: [reader, ...rest],
      });
      const coverage = computePlannedCoverage(world);
      expect(lineOf(coverage, c.id, 'alt:SV_SVA')).toMatchObject({
        status: 'UNDER',
        teachingGroupIds: [sva.id],
        pupils: { below: 24 },
      });
      expect(coverage.verdicts.map((v) => v.code)).toEqual(['TIMPLAN_GROUP_UNDERPLANNED']);
      expect(coverage.pupils).toEqual([]);
      expect(coverage.pupilsBelowTarget).toBe(24);
      expect(coverage.cells.map((cell) => cell.status)).toEqual(['UNDER', 'UNDER']);
      const teacher = computePlannedCoverage({ ...world, includePupils: false });
      expect(teacher.verdicts.map((v) => v.code)).toEqual(['TIMPLAN_GROUP_UNDERPLANNED']);
    });

    it('says UNPLANNED for a class with no Idrott when one pupil of 25 has anpassad idrott in a group', () => {
      const c = group('7A');
      const anpassad = group('Anpassad idrott', 'TEACHING_GROUP', null);
      const IDH = id(8);
      const world = input({
        subjects: [...SUBJECTS, { id: IDH, name: 'Idrott och hälsa', nationalCode: 'IDH', countsTowardTimplan: true }],
        plans: [plan([[IDH, 7, 100]])],
        groups: [c, anpassad],
        requirements: [req(anpassad, IDH, 2, 50)],
        pupils: [pupil(c, [anpassad]), ...Array.from({ length: 24 }, () => pupil(c))],
      });
      const coverage = computePlannedCoverage(world);
      expect(lineOf(coverage, c.id, `subject:${IDH}`)).toMatchObject({
        status: 'UNPLANNED',
        plannedMinutesPerWeek: 0,
        teachingGroupIds: [anpassad.id],
      });
      expect(coverage.verdicts.map((v) => v.code)).toEqual(['TIMPLAN_GROUP_UNPLANNED']);
      expect(coverage.pupils).toEqual([]);
      const teacher = computePlannedCoverage({ ...world, includePupils: false });
      expect(teacher.verdicts.map((v) => v.code)).toEqual(['TIMPLAN_GROUP_UNPLANNED']);
    });

    it('still judges through the pupils when the groups reach half the class or more', () => {
      const c = group('8A', 'CLASS', 8);
      const spanska = group('Spanska 8', 'TEACHING_GROUP', null);
      const pupils = [pupil(c, [spanska]), pupil(c, [spanska]), pupil(c, [spanska]), pupil(c), pupil(c)];
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SPA, 8, 90], [S.TY, 8, 90]])],
          attachments: [{ gradeLevel: 8, localTimplanId: PLAN }],
          groups: [c, spanska],
          requirements: [req(spanska, S.SPA, 3, 30)],
          pupils,
        }),
      );
      expect(lineOf(coverage, c.id, 'alt:M2')).toMatchObject({ status: 'PUPILS', pupils: { below: 2 } });
      expect(coverage.verdicts.map((v) => [v.code, v.pupilId])).toEqual([
        ['TIMPLAN_PUPIL_UNDERPLANNED', pupils[3]!.id],
        ['TIMPLAN_PUPIL_UNDERPLANNED', pupils[4]!.id],
      ].sort((a, b) => (a[1]! < b[1]! ? -1 : 1)));
    });
  });

  describe('the pupil', () => {
    it('flags the same subject from the class and a group, and from two groups, with the groups named', () => {
      const c = group('7A');
      const fordjupning = group('Ma-fördjupning', 'TEACHING_GROUP', 7);
      const niva = group('Ma nivå', 'TEACHING_GROUP', 7);
      const both = pupil(c, [fordjupning]);
      const twoGroups = pupil(group('7B'), []);
      const groups = [c, fordjupning, niva];
      const c7b = { id: twoGroups.homeGroupId!, name: '7B', kind: 'CLASS' as const, gradeLevel: 7 };
      const twoGroupsPupil = { ...twoGroups, groupIds: [fordjupning.id, niva.id] };
      const coverage = computePlannedCoverage(
        input({
          groups: [...groups, c7b],
          requirements: [req(c, S.MA, 3, 60), req(fordjupning, S.MA, 1, 60), req(niva, S.MA, 2, 60)],
          pupils: [both, twoGroupsPupil],
        }),
      );
      const doubles = coverage.verdicts.filter((v) => v.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED');
      expect(doubles.map((v) => [v.pupilId, v.params.groupNames, v.params.plannedMinutesPerWeek])).toEqual([
        [both.id, '7A, Ma-fördjupning', 240],
        [twoGroupsPupil.id, 'Ma nivå, Ma-fördjupning', 180],
      ]);
      // Listed with every source, so the drill-down shows where the minutes come from.
      const listed = coverage.pupils!.find((p) => p.pupilId === both.id)!;
      expect(listed.lines[0]!.sources).toEqual([
        { studentGroupId: c.id, subjectId: S.MA, minutesPerWeek: 180 },
        { studentGroupId: fordjupning.id, subjectId: S.MA, minutesPerWeek: 60 },
      ]);
    });

    // Review reproduction (P2 review, lens regler): alternatives were summed
    // without a check, so a pupil on the roster of two språkval groups read
    // 200 of 100, MET, and nothing said so.
    it('flags a pupil reading two språkval, or Svenska and SvA, in two teaching groups', () => {
      const c = group('8A', 'CLASS', 8);
      const spanska = group('Spanska 8', 'TEACHING_GROUP', null);
      const tyska = group('Tyska 8', 'TEACHING_GROUP', null);
      const svenska = group('Svenska 8 grupp', 'TEACHING_GROUP', null);
      const sva = group('SvA 8', 'TEACHING_GROUP', null);
      const twoLanguages = pupil(c, [spanska, tyska]);
      const both = pupil(c, [svenska, sva]);
      const fine = pupil(c, [spanska, svenska]);
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SPA, 8, 100], [S.TY, 8, 100], [S.SV, 8, 200], [S.SVA, 8, 200]])],
          attachments: [{ gradeLevel: 8, localTimplanId: PLAN }],
          groups: [c, spanska, tyska, svenska, sva],
          requirements: [
            req(spanska, S.SPA, 2, 50),
            req(tyska, S.TY, 2, 50),
            req(svenska, S.SV, 4, 50),
            req(sva, S.SVA, 4, 50),
          ],
          pupils: [twoLanguages, both, fine],
        }),
      );
      const doubles = coverage.verdicts.filter((v) => v.code === 'TIMPLAN_PUPIL_DOUBLE_PLANNED');
      expect(doubles.map((v) => [v.pupilId, v.alternativeCode, v.subjectIds, v.params.groupNames])).toEqual(
        [
          [twoLanguages.id, 'M2', [S.SPA, S.TY], 'Spanska 8, Tyska 8'],
          [both.id, 'SV_SVA', [S.SV, S.SVA], 'SvA 8, Svenska 8 grupp'],
        ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
      );
      const listed = coverage.pupils!.find((p) => p.pupilId === twoLanguages.id)!;
      expect(listed.lines.find((line) => line.key === 'alt:M2')).toMatchObject({
        status: 'MET',
        plannedMinutesPerWeek: 200,
        alternativeSubjectIds: [S.SPA, S.TY],
      });
      expect(coverage.pupils!.some((p) => p.pupilId === fine.id)).toBe(false);
    });

    it('sums a pupil in two teaching groups of different subjects, and keeps quiet when that meets the plan', () => {
      const c = group('8A', 'CLASS', 8);
      const spanska = group('Spanska', 'TEACHING_GROUP', 8);
      const engelska = group('Engelska fördjupning', 'TEACHING_GROUP', 8);
      const p = pupil(c, [spanska, engelska]);
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.SPA, 8, 90], [S.EN, 8, 160]])],
          attachments: [{ gradeLevel: 8, localTimplanId: PLAN }],
          groups: [c, spanska, engelska],
          requirements: [req(spanska, S.SPA, 3, 30), req(c, S.EN, 1, 80), req(engelska, S.EN, 1, 80)],
          pupils: [p],
        }),
      );
      expect(coverage.pupilsBelowTarget).toBe(0);
      expect(coverage.verdicts.map((v) => v.code)).toEqual(['TIMPLAN_PUPIL_DOUBLE_PLANNED']);
      expect(coverage.groups[0]).toMatchObject({ linesWithTarget: 2, linesCovered: 2 });
    });

    it('does not repeat a short class once per pupil: the class verdict says it, the pupils are counted', () => {
      const c = group('7A');
      const pupils = [pupil(c), pupil(c), pupil(c)];
      const coverage = computePlannedCoverage(
        input({ groups: [c], requirements: [req(c, S.MA, 2, 60)], pupils }),
      );
      expect(coverage.verdicts.map((v) => v.code)).toEqual(['TIMPLAN_GROUP_UNDERPLANNED']);
      expect(coverage.pupils).toEqual([]);
      expect(coverage.pupilsBelowTarget).toBe(3);
      expect(coverage.groups[0]!.lines[0]!.pupils).toEqual({ min: 120, median: 120, max: 120, below: 3 });
    });

    it('counts pupils without a class this year, and judges nobody without an årskurs', () => {
      const ungraded = group('Resurs', 'CLASS', null);
      const coverage = computePlannedCoverage(
        input({
          groups: [ungraded],
          requirements: [req(ungraded, S.MA, 3, 60)],
          pupils: [pupil(ungraded), pupil(null), { id: id(9999), homeGroupId: id(8888), groupIds: [] }],
        }),
      );
      expect(coverage.pupilsOutsideClasses).toBe(2);
      expect(coverage.groups[0]).toMatchObject({ gradeLevel: null, localTimplanId: null });
      expect(coverage.groups[0]!.lines[0]!.status).toBe('NO_TARGET');
      expect(coverage.verdicts).toEqual([]);
    });
  });

  describe('the year', () => {
    it('names an årskurs with classes and no plan once, with its classes, and judges none of them', () => {
      const a = group('6A', 'CLASS', 6);
      const b = group('6B', 'CLASS', 6);
      const coverage = computePlannedCoverage(
        input({ groups: [b, a], requirements: [req(a, S.MA, 3, 60)] }),
      );
      expect(coverage.verdicts).toEqual([
        {
          code: 'TIMPLAN_YEAR_GRADE_UNATTACHED',
          severity: 'notice',
          gradeLevel: 6,
          studentGroupIds: [a.id, b.id],
          params: { gradeLevel: 6, groupCount: 2, groupNames: '6A, 6B' },
        },
      ]);
      expect(coverage.groups.map((g) => g.lines.map((l) => l.status))).toEqual([['NO_TARGET'], []]);
    });

    // Review reproduction (P2 review, lens regler): a plan with no entries for
    // the grade it is attached to gave no notice, every line NO_TARGET and a
    // Täckning pill reading 0/0 — the class looked covered.
    it('notices an årskurs attached to a plan that gives it no minutes, naming the plan and the classes', () => {
      const a = group('3A', 'CLASS', 3);
      const b = group('3B', 'CLASS', 3);
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.MA, 7, 180], [S.EN, 3, 0]])],
          attachments: [{ gradeLevel: 3, localTimplanId: PLAN }, { gradeLevel: 4, localTimplanId: PLAN }],
          groups: [b, a],
          requirements: [req(a, S.MA, 3, 60)],
        }),
      );
      expect(coverage.verdicts).toEqual([
        {
          code: 'TIMPLAN_ATTACHED_PLAN_EMPTY',
          severity: 'notice',
          gradeLevel: 3,
          localTimplanId: PLAN,
          studentGroupIds: [a.id, b.id],
          params: { gradeLevel: 3, planName: 'Grundskolan 2024', groupCount: 2, groupNames: '3A, 3B' },
        },
      ]);
      expect(coverage.groups[0]).toMatchObject({ localTimplanId: PLAN, linesWithTarget: 0 });
    });

    // Review reproduction (P2 review, lens data-api): StudentGroups allow åk
    // 0–12, AcademicYearTimplans only 0–11 (åk 11 since 20261126090000, the
    // 2028 specialskola), so a notice for åk 12 would ask the admin to attach
    // a plan the dialog and the API cannot attach.
    it('asks for a plan for åk 11 in a tioårig year only, and never for åk 12, which no year can attach', () => {
      const c = group('11A', 'CLASS', 11);
      const d = group('12A', 'CLASS', 12);
      const of = (gradeNumbering: 'NIOARIG' | 'TIOARIG') =>
        computePlannedCoverage(
          input({ groups: [c, d], requirements: [req(c, S.MA, 3, 60), req(d, S.MA, 3, 60)], gradeNumbering }),
        );
      // Specialskolan's eleventh årskurs exists only in the tioårig numbering.
      expect(of('TIOARIG').verdicts.map((v) => [v.code, v.params.gradeLevel])).toEqual([['TIMPLAN_YEAR_GRADE_UNATTACHED', 11]]);
      expect(of('NIOARIG').verdicts).toEqual([]);
      expect(of('TIOARIG').groups.map((g) => g.localTimplanId)).toEqual([null, null]);
    });

    it('marks a draft plan, and still judges the classes that follow it', () => {
      const c = group('9A', 'CLASS', 9);
      const coverage = computePlannedCoverage(
        input({
          plans: [plan([[S.MA, 9, 180]], { id: DRAFT, name: 'Grundskolan 2027', status: 'DRAFT' })],
          attachments: [
            { gradeLevel: 8, localTimplanId: DRAFT },
            { gradeLevel: 9, localTimplanId: DRAFT },
          ],
          groups: [c],
          requirements: [req(c, S.MA, 2, 60)],
        }),
      );
      expect(coverage.verdicts.map((v) => v.code)).toEqual([
        'TIMPLAN_ATTACHED_DRAFT',
        'TIMPLAN_GROUP_UNDERPLANNED',
      ]);
      expect(coverage.verdicts[0]).toMatchObject({
        localTimplanId: DRAFT,
        gradeLevels: [8, 9],
        params: { planName: 'Grundskolan 2027', gradeLevels: '8, 9' },
      });
      expect(coverage.groups[0]).toMatchObject({ localTimplanId: DRAFT, planStatus: 'DRAFT' });
    });
  });

  describe('the teacher’s read', () => {
    it('carries no pupil figure and no pupil verdict, and the same class coverage', () => {
      const c = group('8A', 'CLASS', 8);
      const spanska = group('Spanska 8', 'TEACHING_GROUP', 8);
      const world = input({
        plans: [plan([[S.SPA, 8, 90]])],
        attachments: [{ gradeLevel: 8, localTimplanId: PLAN }],
        groups: [c, spanska],
        requirements: [req(spanska, S.SPA, 3, 30)],
        pupils: [pupil(c, [spanska]), pupil(c)],
      });
      const admin = computePlannedCoverage(world);
      const teacher = computePlannedCoverage({ ...world, includePupils: false });
      expect(teacher.pupils).toBeNull();
      expect(teacher.pupilsBelowTarget).toBeNull();
      expect(teacher.verdicts).toEqual([]);
      expect(admin.verdicts.map((v) => v.code)).toEqual(['TIMPLAN_PUPIL_UNDERPLANNED']);
      expect(teacher.groups[0]!.lines[0]!.pupils).toBeUndefined();
      expect(teacher.groups[0]).toMatchObject({ linesCovered: 0, linesWithTarget: 1, pupilCount: 2 });
      expect(JSON.stringify(teacher)).not.toContain(world.pupils[0]!.id);
    });
  });

  describe('a 600-pupil school', () => {
    it('is computed well inside the endpoint’s two seconds', () => {
      const subjects: PlannedSubject[] = [...SUBJECTS];
      for (let n = 0; n < 10; n += 1) {
        subjects.push({ id: id(200 + n), name: `Ämne ${n}`, nationalCode: null, countsTowardTimplan: true });
      }
      const entries: [string, number, number][] = [];
      for (const grade of [7, 8, 9]) {
        for (const s of subjects) entries.push([s.id, grade, 120]);
      }
      const groups: PlannedGroup[] = [];
      const requirements: PlannedRequirement[] = [];
      const pupils: ReturnType<typeof pupil>[] = [];
      for (const grade of [7, 8, 9]) {
        const language = [group(`Spanska ${grade}`, 'TEACHING_GROUP', grade), group(`Tyska ${grade}`, 'TEACHING_GROUP', grade)];
        groups.push(...language);
        requirements.push(req(language[0]!, S.SPA, 2, 60), req(language[1]!, S.TY, 2, 60));
        for (let k = 0; k < 8; k += 1) {
          const c = group(`${grade}${'ABCDEFGH'[k]}`, 'CLASS', grade);
          groups.push(c);
          for (const s of subjects) {
            if (s.nationalCode === 'M2' || s.id === S.SVA) continue;
            requirements.push(req(c, s.id, 2, 60, k % 2 ? { recurrence: 'ODD_WEEKS' } : {}));
          }
          for (let p = 0; p < 25; p += 1) pupils.push(pupil(c, [language[p % 2]!]));
        }
      }
      const world = input({
        plans: [plan(entries)],
        attachments: [7, 8, 9].map((gradeLevel) => ({ gradeLevel, localTimplanId: PLAN })),
        closures: [{ startDate: '2026-11-02', endDate: '2026-11-06' }],
        subjects,
        groups,
        requirements,
        pupils,
      });

      const started = performance.now();
      const coverage = computePlannedCoverage(world);
      const elapsed = performance.now() - started;

      expect(pupils).toHaveLength(600);
      expect(coverage.pupilCount).toBe(600);
      expect(coverage.groups).toHaveLength(24);
      expect(elapsed).toBeLessThan(UNDER_STRYKER ? Number.POSITIVE_INFINITY : 2000);
    });
  });

  describe('ersättande grupper (a replacing group)', () => {
    // SvA7 replaces Svenska (common/replacing-groups.ts): its pupils go to
    // SvA7's lessons instead of their class's Svenska. Svenska and SvA are
    // one line (SV_SVA), target 180, so a pupil credited with both read 360.
    const targets = plan([
      [S.SV, 7, 180],
      [S.SVA, 7, 180],
      [S.MA, 7, 180],
    ]);
    const a = group('7A');
    const sva7: PlannedGroup = { ...group('SvA7', 'TEACHING_GROUP', null), replacesSubjectId: S.SV };
    const nivå = group('Sv7 nivå', 'TEACHING_GROUP', null);
    const stöd = group('SvA-stöd 7', 'TEACHING_GROUP', null);
    const alva = pupil(a);
    const bo = pupil(a, [sva7]);
    const cim = pupil(a, [sva7, nivå]);
    const dag = pupil(a, [stöd]);
    const world = input({
      plans: [targets],
      groups: [a, sva7, nivå, stöd],
      requirements: [req(a, S.SV, 3, 60), req(a, S.MA, 3, 60), req(sva7, S.SVA, 3, 60), req(nivå, S.SV, 1, 60), req(stöd, S.SVA, 1, 60)],
      pupils: [alva, bo, cim, dag],
    });
    /** The same school, SvA7 an ordinary teaching group. */
    const ordinary = { ...world, groups: world.groups.map(({ replacesSubjectId: _r, ...g }) => g) };

    it('credits a pupil of SvA7 with its SvA and none of 7A’s Svenska: 180 of 180, where both read 360', () => {
      const both = computePlannedCoverage(ordinary);
      const replaced = computePlannedCoverage(world);
      // As an ordinary group, SvA7's SvA came on top of 7A's Svenska: Bo read
      // 360 and Cim 420 (the nivågrupp too), and Bo's 360 passed as met.
      expect(lineOf(both, a.id, 'alt:SV_SVA').pupils).toEqual({ min: 180, median: 300, max: 420, below: 0 });
      expect(both.verdicts.filter((v) => v.pupilId === bo.id)).toEqual([]);
      // Replacing Svenska, SvA7 is read instead of 7A's: Alva and Bo 180,
      // Cim 240 (SvA7 and the nivågrupp he is placed in), Dag 240 (his
      // support group on top of class Svenska).
      expect(lineOf(replaced, a.id, 'alt:SV_SVA').pupils).toEqual({ min: 180, median: 210, max: 240, below: 0 });
      // Only Cim is listed: placed in the Svenska nivågrupp and in SvA7, he
      // reads both alternatives from two groups, a roster to check.
      expect(replaced.pupils!.map((p) => p.pupilId)).toEqual([cim.id]);
      expect(replaced.verdicts.filter((v) => v.pupilId !== undefined).map((v) => [v.pupilId, v.code])).toEqual([
        [cim.id, 'TIMPLAN_PUPIL_DOUBLE_PLANNED'],
      ]);
    });

    it('takes the pupil off the class’s Svenska, keeps his own groups’: SvA7’s and the nivågrupp he is placed in', () => {
      // Cim is in SvA7 and the nivågrupp. 7A's Svenska does not reach him;
      // the nivågrupp's does, a teaching group he is placed in, and so does
      // SvA7's own Svenska row, SvA7 being its group. Two groups plan him
      // Svenska: a roster to check.
      const short = computePlannedCoverage({
        ...world,
        requirements: [...world.requirements.filter((row) => row.studentGroupId !== sva7.id), req(sva7, S.SVA, 2, 60), req(sva7, S.SV, 1, 30)],
      });
      const cimLine = short.pupils!.find((p) => p.pupilId === cim.id)!.lines[0]!;
      expect(cimLine).toMatchObject({ key: 'alt:SV_SVA', plannedMinutesPerWeek: 210, status: 'MET', doublePlannedSubjectIds: [S.SV] });
      expect(cimLine.sources).toEqual([
        { studentGroupId: nivå.id, subjectId: S.SV, minutesPerWeek: 60 },
        { studentGroupId: sva7.id, subjectId: S.SV, minutesPerWeek: 30 },
        { studentGroupId: sva7.id, subjectId: S.SVA, minutesPerWeek: 120 },
      ]);
      expect(short.verdicts.filter((v) => v.pupilId === cim.id).map((v) => v.code)).toEqual([
        // Svenska from two groups, and SvA7 planning both alternatives itself.
        'TIMPLAN_PUPIL_DOUBLE_PLANNED',
        'TIMPLAN_PUPIL_DOUBLE_PLANNED',
      ]);
      // Bo, in SvA7 alone, reads none of 7A's Svenska.
      const boLine = short.pupils!.find((p) => p.pupilId === bo.id)!.lines[0]!;
      expect(boLine.sources.map((row) => row.studentGroupId)).toEqual([sva7.id, sva7.id]);
    });

    it('names the SvA pupil’s own shortfall even when the class’s Svenska is short too', () => {
      // 7A's Svenska is 2 × 60 (UNDER, the class verdict says it) and SvA7
      // plans 1 × 60. Bo reads SvA7's 60 alone: fixing 7A would not fix him,
      // so his line is his own finding, not hidden behind the class's.
      // Three classmates in no SvA group, so SvA7 reaches a quarter of 7A
      // and the class line is the class's own (UNDER), not "i grupp".
      const short = computePlannedCoverage({
        ...world,
        requirements: [req(a, S.SV, 2, 60), req(a, S.MA, 3, 60), req(sva7, S.SVA, 1, 60)],
        pupils: [alva, bo, pupil(a), pupil(a)],
      });
      expect(short.verdicts.find((v) => v.code === 'TIMPLAN_GROUP_UNDERPLANNED')).toBeDefined();
      expect(short.verdicts.filter((v) => v.pupilId === bo.id).map((v) => v.code)).toEqual(['TIMPLAN_PUPIL_UNDERPLANNED']);
      // Alva is short because the class is: no verdict of her own, as before.
      expect(short.verdicts.filter((v) => v.pupilId === alva.id)).toEqual([]);
    });

    it('leaves the support model alone: an SvA group that replaces nothing stays on top of class Svenska, unflagged', () => {
      const coverage = computePlannedCoverage(world);
      // Dag: 7A's Svenska 180 and SvA-stöd's 60 — met, and not two alternatives.
      expect(coverage.verdicts.filter((v) => v.pupilId === dag.id)).toEqual([]);
      expect(lineOf(coverage, a.id, 'alt:SV_SVA').pupils!.max).toBe(240);
    });

    it('leaves the class’s own lines, cells and verdicts as they are: only what reaches a pupil changes', () => {
      const replaced = computePlannedCoverage({ ...world, includePupils: false });
      const both = computePlannedCoverage({ ...ordinary, includePupils: false });
      expect(replaced.cells).toEqual(both.cells);
      expect(replaced.verdicts).toEqual(both.verdicts);
      expect(replaced.groups.map((g) => g.lines.map((l) => [l.key, l.status, l.plannedMinutesPerWeek, l.teachingGroupIds]))).toEqual(
        both.groups.map((g) => g.lines.map((l) => [l.key, l.status, l.plannedMinutesPerWeek, l.teachingGroupIds])),
      );
    });

    it('gives a school without a replacing group the same answer whether its groups say null or nothing, for every case of the fixture', () => {
      const { cases } = plannedFixture as unknown as { cases: { name: string; input: PlannedCoverageInput }[] };
      const plain = cases.filter((c) => !c.input.groups.some((g) => g.replacesSubjectId));
      expect(plain.length).toBeGreaterThanOrEqual(19);
      for (const { input: given } of plain) {
        const empty = { ...given, groups: given.groups.map((g) => ({ ...g, replacesSubjectId: null })) };
        expect(computePlannedCoverage(empty)).toEqual(computePlannedCoverage(given));
      }
    });
  });
});
