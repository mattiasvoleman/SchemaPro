import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  ROLLOVER_REGISTRY,
  ROLLOVER_STEP_ORDER,
  carriedModels,
  skippedModels,
  type Disposition,
} from './rollover-registry';

/**
 * The completeness test: no table that belongs to a läsår is left out of the
 * rollover without somebody having decided so in writing.
 *
 * WHERE THE SET COMES FROM. The runtime DMMF lists relation fields but not
 * which side holds the key — School and AcademicYear list StudentGroup as a
 * relation exactly as StudentGroup lists them — and three year-keyed tables
 * (ScheduleChangeLog, ScheduleVersion, OptimizationJob) carry academicYearId
 * with no relation at all. So the set is the union of
 *
 *  (i)   every model holding a `fields:` relation to AcademicYear or
 *        StudentGroup, parsed from prisma/schema.prisma (the `fields:` side
 *        is the child);
 *  (ii)  every model with a scalar named like *YearId or yearId, from the
 *        DMMF (the case-sensitive /Year\w*Id$/ missed a bare `yearId`);
 *  (iii) every model holding a `fields:` relation to a model the rollover
 *        writes (PROMOTED or COPIED) — a child of a carried row would
 *        otherwise be dropped silently when its parent is copied without it.
 *
 * The registry's keys must cover the set exactly; an entry outside it must
 * be a FOLLOWS whose parent it really is a child of.
 */

const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');

/** child → the models it holds a `fields:` relation to, from schema.prisma. */
function relationParents(): Map<string, Set<string>> {
  const parents = new Map<string, Set<string>>();
  for (const [, model, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    for (const line of body!.split('\n')) {
      const field = /^\s*\w+\s+(\w+)(?:\?|\[\])?\s.*@relation\((.*)\)/.exec(line);
      if (!field || !field[2]!.includes('fields:')) continue;
      const set = parents.get(model!) ?? new Set<string>();
      set.add(field[1]!);
      parents.set(model!, set);
    }
  }
  return parents;
}

const models = Prisma.dmmf.datamodel.models;
type DmmfModel = { name: string; fields: readonly { kind: string; name: string }[] };

/** A scalar that names a läsår: academicYearId, sourceYearId — and a bare yearId. */
const YEAR_KEY = /(?:^y|Y)ear\w*Id$/;
const scalarColumns = (model: string): string[] =>
  models
    .find((candidate) => candidate.name === model)!
    .fields.filter((field) => field.kind === 'scalar' || field.kind === 'enum')
    .map((field) => field.name)
    .sort();

const isCarried = (disposition: Disposition) =>
  disposition.kind === 'ROOT' || disposition.kind === 'PROMOTED' || disposition.kind === 'COPIED';

function yearScopedModels(dmmfModels: readonly DmmfModel[] = models): Set<string> {
  const parents = relationParents();
  const found = new Set<string>();
  for (const [child, of] of parents) {
    if (of.has('AcademicYear') || of.has('StudentGroup')) found.add(child);
  }
  for (const model of dmmfModels) {
    if (model.fields.some((field) => field.kind === 'scalar' && YEAR_KEY.test(field.name))) {
      found.add(model.name);
    }
  }
  // (iii), to a fixed point: a carried model's child is in the set, and so
  // is its child if it is carried in turn.
  let grew = true;
  while (grew) {
    grew = false;
    const carried = [...found, 'AcademicYear'].filter((model) => {
      const disposition = ROLLOVER_REGISTRY[model];
      return disposition !== undefined && isCarried(disposition);
    });
    for (const [child, of] of parents) {
      if (!found.has(child) && carried.some((model) => of.has(model))) {
        found.add(child);
        grew = true;
      }
    }
  }
  found.add('AcademicYear');
  return found;
}

describe('the rollover registry', () => {
  it("carries a post's Löne-id when it has one, as the signature goes on (20270206090000)", () => {
    const post = ROLLOVER_REGISTRY['TeacherEmployment'] as Extract<Disposition, { columns: object }>;
    expect(post.columns['payrollNumber']).toBe('COPY_UNLESS_DEFAULT');
  });

  it('finds the year-scoped tables it is meant to find (the parser still parses)', () => {
    const set = yearScopedModels();
    // One of each source, so a schema reformat that blinds the parser fails here
    // rather than passing with an empty set.
    expect(set.has('TeachingRequirement')).toBe(true); // (i), to AcademicYear
    expect(set.has('User')).toBe(true); // (i), to StudentGroup only
    expect(set.has('ScheduleChangeLog')).toBe(true); // (ii), no relation at all
    expect(set.has('TeacherDuty')).toBe(true);
    expect(set.size).toBeGreaterThanOrEqual(19);
  });

  it('catches a year key with no relation whatever its case: academicYearId, sourceYearId and a bare yearId', () => {
    expect(['academicYearId', 'sourceYearId', 'yearId'].every((name) => YEAR_KEY.test(name))).toBe(true);
    expect(['predecessorId', 'studentGroupId', 'yearly', 'yearIds'].some((name) => YEAR_KEY.test(name))).toBe(false);
    // A future table keyed by a bare `yearId` with no @relation, like
    // ScheduleVersion today: it must land in the set, and so fail completeness.
    const fake = { name: 'FakeYearSnapshot', fields: [{ kind: 'scalar', name: 'id' }, { kind: 'scalar', name: 'yearId' }] };
    expect(yearScopedModels([...models, fake]).has('FakeYearSnapshot')).toBe(true);
  });

  it('classifies every table that belongs to a läsår or a group (completeness)', () => {
    const set = yearScopedModels();
    const unclassified = [...set].filter((model) => ROLLOVER_REGISTRY[model] === undefined).sort();
    // A failure here is a new per-year table nobody has decided about. Add it
    // to ROLLOVER_REGISTRY as PROMOTED/COPIED (with columns and a step) or
    // SKIPPED/FOLLOWS/AT_ACTIVATION with the reason a schemaläggare would ask
    // for. P2's AcademicYearTimplans is PROMOTED by cohort (rollover-timplans.ts).
    expect(unclassified).toEqual([]);
  });

  it('has no entry that is not a year-scoped table, except a FOLLOWS of its real parent', () => {
    const set = yearScopedModels();
    const parents = relationParents();
    for (const [model, disposition] of Object.entries(ROLLOVER_REGISTRY)) {
      if (set.has(model)) continue;
      expect({ model, kind: disposition.kind }).toEqual({ model, kind: 'FOLLOWS' });
      if (disposition.kind !== 'FOLLOWS') continue;
      expect({ model, parentHeld: parents.get(model)?.has(disposition.parent) ?? false }).toEqual({
        model,
        parentHeld: true,
      });
    }
  });

  it('lets a FOLLOWS follow only a table that is itself left behind', () => {
    for (const [model, disposition] of Object.entries(ROLLOVER_REGISTRY)) {
      if (disposition.kind !== 'FOLLOWS') continue;
      const parent = ROLLOVER_REGISTRY[disposition.parent];
      expect({ model, parent: parent?.kind }).toEqual({
        model,
        parent: expect.stringMatching(/^(SKIPPED|FOLLOWS)$/),
      });
    }
  });

  it('gives every decision a reason someone can act on', () => {
    for (const [model, disposition] of Object.entries(ROLLOVER_REGISTRY)) {
      const nonBlank = disposition.reason.replace(/\s/g, '').length;
      expect({ model, enough: nonBlank >= 20 }).toEqual({ model, enough: true });
    }
  });

  it('gives every carried table a step the rollover runs', () => {
    for (const [model, disposition] of Object.entries(ROLLOVER_REGISTRY)) {
      if (!isCarried(disposition)) continue;
      const step = (disposition as { step: string }).step;
      expect({ model, step, known: ROLLOVER_STEP_ORDER.includes(step as never) }).toEqual({
        model,
        step,
        known: true,
      });
    }
    // The year comes first and the groups second: everything after maps a group.
    expect(ROLLOVER_STEP_ORDER.slice(0, 2)).toEqual(['year', 'groups']);
  });

  it('states a rule for every column of every carried table, and only for real columns — for every writer of it', () => {
    for (const [model, disposition] of Object.entries(ROLLOVER_REGISTRY)) {
      if (!isCarried(disposition)) continue;
      const entry = disposition as { columns: Record<string, string>; alsoWrittenBy?: { step: string; columns: Record<string, string> }[] };
      // A failure here is a column added to a table the rollover writes:
      // decide whether the copy keeps, maps, shifts or defaults it.
      expect({ model, columns: Object.keys(entry.columns).sort() }).toEqual({
        model,
        columns: scalarColumns(model),
      });
      // And for the second writer of the table (an uppdrag's slot).
      for (const writer of entry.alsoWrittenBy ?? []) {
        expect({ model, step: writer.step, columns: Object.keys(writer.columns).sort() }).toEqual({
          model,
          step: writer.step,
          columns: scalarColumns(model),
        });
      }
    }
  });

  it('gives every second writer a step the rollover runs, and after the step of the table’s own rows', () => {
    for (const [model, disposition] of Object.entries(ROLLOVER_REGISTRY)) {
      if (!isCarried(disposition)) continue;
      const entry = disposition as { step: string; alsoWrittenBy?: { step: string; rows: string }[] };
      for (const writer of entry.alsoWrittenBy ?? []) {
        expect({ model, step: writer.step, known: ROLLOVER_STEP_ORDER.includes(writer.step as never) }).toEqual({
          model,
          step: writer.step,
          known: true,
        });
        expect({ model, rows: writer.rows.replace(/\s/g, '').length >= 20 }).toEqual({ model, rows: true });
        expect({ model, after: ROLLOVER_STEP_ORDER.indexOf(writer.step as never) > ROLLOVER_STEP_ORDER.indexOf(entry.step as never) }).toEqual({
          model,
          after: true,
        });
      }
    }
    expect(ROLLOVER_REGISTRY['AvailabilityConstraint']).toMatchObject({ alsoWrittenBy: [{ step: 'duties' }] });
  });

  it('says what an optional carry is with its option off, in a reason someone can act on, and counts it', () => {
    const optional = Object.entries(ROLLOVER_REGISTRY).filter(
      ([, disposition]) => isCarried(disposition) && (disposition as { option?: string }).option !== undefined,
    );
    // An uppdrag's times (TeacherDutySlot, 20261017090000) go with it.
    expect(optional.map(([model]) => model).sort()).toEqual(['TeacherDuty', 'TeacherDutySlot', 'TeacherEmployment']);
    for (const [model, disposition] of optional) {
      const whenOff = (disposition as { whenOff?: { reason: string; previewCount: true } }).whenOff;
      expect({ model, enough: (whenOff?.reason.replace(/\s/g, '').length ?? 0) >= 20, counted: whenOff?.previewCount }).toEqual({
        model,
        enough: true,
        counted: true,
      });
    }
  });

  it('lists, with the option off, exactly fa4a3d6’s skipped tables and reasons, and carries exactly its tables', () => {
    // sha256 of JSON.stringify(skippedModels()) at fa4a3d6 (a git archive of
    // it), over every entry that existed then: TimplanCredit (timplan P3) and
    // TeacherEmploymentLog (staffing Fas 3) are the tables added since, and
    // are asserted beside it — skipped, not counted — so fa4a3d6's own list
    // stays pinned byte for byte. The statement tables (timplan P4) likewise,
    // the publication log and its snapshots (Publicering), the SS12000
    // duty links (20261014100000), an uppdrag's times (20261017090000,
    // left behind with the uppdrag and counted, beside it in the list), and a
    // post's periods (20261022120000, left behind, the carried post being the
    // year-start one), Schemaförslag's runs (20261125090000, a week's
    // working material, never a starting point), a lesson's log and its
    // note to the substitute (Lektionslogg, 20261203090000, which stay with
    // the old year's lessons), and the rastvaktsschema (20261207090000, the
    // old year's passes; the areas are the school's), and the sums of a
    // class's months (Frånvarostatistik, 20270121090000, which stay with the
    // old year's classes).
    const skipped = skippedModels();
    // The row for MasterLesson is no longer fa4a3d6's byte for byte: Ett schema som start (omgång 15, M9) made last year's lessons a start for
    // Generera, so its reason no longer says they are not a valid one. It is asserted on its own below, and left out of the pinned list,
    // whose hash is that of main's list at the commit before M9 with the same entry left out: nothing else moved.
    const SAID_SINCE = ['MasterLesson'];
    const added = [
      'TeacherDutySlot',
      'TimplanCredit',
      'TeacherEmploymentPeriod',
      'TeacherEmploymentLog',
      'TimplanStatementPublication',
      'TimplanStatement',
      'TimetablePublication',
      'PublishedLesson',
      'PublishedLunchSitting',
      'CancellationBatch',
      'CancellationBatchLesson',
      'CancellationBatchCredit',
      'ScheduleActivity',
      'ScheduleActivityTeacher',
      'ScheduleActivityLesson',
      'Exam',
      'ExamGroup',
      'ExamSitting',
      'ExamInvigilator',
      'PublicTimetableLink',
      'PublicationPendingRemoval',
      'Ss12000DutyLink',
      'ScheduleCandidateRun',
      'ScheduleCandidate',
      // Lärarval F3 (20270227090000): a search made against the old year's week, kept a day.
      'StaffingSearchRun',
      // Överlämningen (20270413090000): a handover and what a post was before its date stay with the year they changed.
      'TeacherHandover',
      'TeacherHandoverPost',
      'TeacherHandoverPostShare',
      'TeacherHandoverItem',
      'FirstScheduleRun',
      'ComingTask',
      'LessonLog',
      'LessonSubstituteNote',
      'SupervisionShift',
      'AbsenceStatsMonth',
      // Klasslärarens schema (20270128090000): an appointment, its open hours and its drafts stay with the year they were made for.
      'ClassTeacherAppointment',
      'ClassTeacherOpenTime',
      'ClassTeacherChange',
      // Förlagda poster (20270207090000): a post's day, time and room belong to the year they were given against.
      'TeachingRequirementPlacement',
      // Släppt för motorn (20270226090000): the school's yes for this year's posts is not carried to a new year's.
      'TeachingRequirementRelease',
      // Förlagda block (20270218090000): a block's lesson and each member's room for it belong to the year they were given against.
      'TeachingBlockPlacement',
      'TeachingBlockPlacementRoom',
      // Rektorns bedömning (20270306090000): a level in the ordinance's span and an 11 § exception are a decision about one läsår, decided again.
      'AssignmentScopeAssessment',
      // Planerade byten (20270508090000): a change waiting for a day names a class of the year it was made in.
      'PupilChange',
    ];
    expect(
      createHash('sha256')
        .update(JSON.stringify(skipped.filter((entry) => !added.includes(entry.model) && !SAID_SINCE.includes(entry.model))))
        .digest('hex'),
    ).toBe('823ce3160cace6910f18b6808e628320c302feb63d15fa10d2b8ddd6746e8c95');
    expect(skipped.filter((entry) => entry.model === 'MasterLesson')).toEqual([
      {
        model: 'MasterLesson',
        reason:
          'A weekly schedule is generated for the new year’s groups and rooms, so last year’s lessons are not copied as rows, locked ones included. Generera can start from them instead, held where they were under each class’s successor (Utgå från ett schema).',
        counted: true,
      },
    ]);
    expect(skipped.slice(-16)).toEqual([
      expect.objectContaining({ model: 'PublishedLunchSitting', counted: false }),
      expect.objectContaining({ model: 'CancellationBatch', counted: false }),
      expect.objectContaining({ model: 'CancellationBatchLesson', counted: false }),
      expect.objectContaining({ model: 'CancellationBatchCredit', counted: false }),
      expect.objectContaining({ model: 'ScheduleActivity', counted: false }),
      expect.objectContaining({ model: 'ScheduleActivityTeacher', counted: false }),
      expect.objectContaining({ model: 'ScheduleActivityLesson', counted: false }),
      expect.objectContaining({ model: 'Exam', counted: false }),
      expect.objectContaining({ model: 'ExamGroup', counted: false }),
      expect.objectContaining({ model: 'ExamSitting', counted: false }),
      expect.objectContaining({ model: 'ExamInvigilator', counted: false }),
      expect.objectContaining({ model: 'PublicTimetableLink', counted: false }),
      expect.objectContaining({ model: 'PublicationPendingRemoval', counted: false }),
      expect.objectContaining({ model: 'Ss12000DutyLink', counted: false }),
      expect.objectContaining({ model: 'SupervisionShift', counted: false }),
      expect.objectContaining({ model: 'AbsenceStatsMonth', counted: false }),
    ]);
    expect(skipped.filter((entry) => entry.model === 'TeachingRequirementRelease')).toEqual([
      expect.objectContaining({ model: 'TeachingRequirementRelease', counted: false }),
    ]);
    expect(skipped.filter((entry) => entry.model === 'TeachingRequirementPlacement')).toEqual([
      expect.objectContaining({ model: 'TeachingRequirementPlacement', counted: false }),
    ]);
    expect(skipped.filter((entry) => entry.model.startsWith('ClassTeacher'))).toEqual([
      expect.objectContaining({ model: 'ClassTeacherAppointment', counted: false }),
      expect.objectContaining({ model: 'ClassTeacherOpenTime', counted: false }),
      expect.objectContaining({ model: 'ClassTeacherChange', counted: false }),
    ]);
    expect(skippedModels({ carryStaffing: false })).toEqual(skippedModels());
    // fa4a3d6's tables, and the parallel blocks (20261024090000), whose rows
    // fa4a3d6 carried and which a school without blocks never writes.
    expect(carriedModels().map(({ model }) => model)).toEqual([
      'AcademicYear',
      'StudentGroup',
      'StudentGroupMember',
      'TeachingRequirement',
      'TeachingRequirementShare',
      'TeachingBlock',
      'SchoolBreak',
      'AvailabilityConstraint',
      'AcademicYearTimplan',
    ]);
    // With it on: the staffing tables carried, by their own steps, last —
    // an uppdrag's times by the uppdrag's.
    expect(carriedModels({ carryStaffing: true }).slice(-3)).toEqual([
      { model: 'TeacherEmployment', step: 'employments' },
      { model: 'TeacherDuty', step: 'duties' },
      { model: 'TeacherDutySlot', step: 'duties' },
    ]);
    expect(skipped.find((entry) => entry.model === 'TeacherDutySlot')).toEqual(
      expect.objectContaining({ counted: true }),
    );
    expect(skippedModels({ carryStaffing: true }).map((entry) => entry.model)).not.toContain('TeacherDuty');
    expect(ROLLOVER_STEP_ORDER.slice(-2)).toEqual(['employments', 'duties']);
  });
});
