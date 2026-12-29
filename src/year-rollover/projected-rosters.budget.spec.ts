import type { PrismaService } from '../database/prisma.service';
import { testUser } from '../../test/utils/prisma-mock';
import {
  IDS,
  defaultRolloverRows,
  givenRolloverWorld,
  prismaFor,
  statementsOf,
  type RolloverWorld,
  type Row,
} from '../../test/utils/rollover-world';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { LunchSittingsService } from '../resources/lunch-sittings.service';
import { TeachingRequirementsService } from '../resources/teaching-requirements.service';

/**
 * THE ACTIVE YEAR'S COST, PINNED.
 *
 * The roster basis of the active year is decided from what its readers
 * already read (projected-rosters.ts, R1), so the hot paths of this year's
 * planning ask the database nothing more than they did — and the master
 * lesson's PATCH one statement less, now that the refusal's scan of every
 * läsår is gone. Each list below is the SQL statements one call makes in the
 * active year of rollover-world's school, in order, as statementsOf names
 * them: every recorded read and write, and one more for every relation a
 * call selects, because Prisma 7 loads a selected relation with a query of
 * its own (`› school`). That is what a model-call log alone missed: the
 * year's flags read as a selected `academicYear` relation cost a statement
 * that no fake call showed, on the PATCH and on every meal placed.
 *
 * At f5ff8da the same three calls, run against the same world, made exactly
 * these statements — the PATCH with `academicYear.findMany`, the refusal's
 * scan, after its lesson read — and nothing else. The same paths, plus a
 * substitute assigned and suggested, are counted at pg's own Client.query
 * on Postgres by the adapter probe's case (z).
 */

const admin = testUser();
const clock = (value: string) => new Date(`1970-01-01T${value}:00.000Z`);

function school(arrange: (rows: Record<string, Row[]>) => void = () => undefined) {
  const rows = defaultRolloverRows();
  const lesson = (id: string, studentGroupId: string, dayOfWeek: number, extra: Row = {}): Row => ({
    id,
    schoolId: IDS.school,
    academicYearId: IDS.yearA,
    subjectId: IDS.ma,
    studentGroupId,
    teacherId: null,
    coTeacherId: null,
    roomId: null,
    dayOfWeek,
    startTime: clock('08:00'),
    endTime: clock('09:00'),
    isLocked: false,
    isGenerated: false,
    isParked: false,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    extraGroups: [],
    participants: [],
    subject: { name: 'Matematik' },
    ...extra,
  });
  rows['masterLesson'] = [
    lesson('f5000000-0000-4000-8000-000000000001', IDS.g7a, 1),
    // On Tuesday at the same hour: 9A shares no pupil with 7A, so the drag
    // below reads both rosters and lands.
    lesson('f5000000-0000-4000-8000-000000000002', IDS.g9a, 2),
  ];
  rows['school'] = [{ id: IDS.school, timezone: 'Europe/Stockholm' }];
  rows['staffingPolicy'] = [
    {
      schoolId: IDS.school,
      qualificationMode: 'WARN',
      overAllocationMode: 'WARN',
      overAllocationTolerancePercent: 10,
      fullTimeTeachingMinutesPerWeek: 1080,
      unstaffedGeneration: 'ALLOW',
    },
  ];
  rows['teacherSubjectQualification'] = [
    { userId: IDS.anna, subjectId: IDS.ma, minGradeLevel: 7, maxGradeLevel: 9, kind: 'BEHORIG', validFrom: null, validTo: null },
  ];
  rows['teacherEmployment'] = [];
  rows['lunchSetting'] = [{ schoolId: IDS.school, lunchEnabled: true, lunchMinutes: 30 }];
  arrange(rows);
  const world = givenRolloverWorld(rows, { strict: true });
  return { world, prisma: prismaFor(world) as unknown as PrismaService };
}

/**
 * The school's PrismaService, but a master lesson's create hands back the
 * class and pupil rows it wrote as Postgres does — the world keeps the
 * nested `{ create: [...] }` as it was given, and toResult reads the rows.
 * The call goes to the world unchanged, so it is recorded, and counted, as
 * it was made.
 */
function writingNested(world: RolloverWorld): PrismaService {
  const tx = new Proxy(world.tx as unknown as Record<string, unknown>, {
    get(target, key) {
      const model = Reflect.get(target, key) as object;
      if (key !== 'masterLesson') return model;
      return new Proxy(model, {
        get(inner, method) {
          const call = Reflect.get(inner, method) as (args: Row) => Promise<Row>;
          if (method !== 'create') return call;
          return async (args: Row) => {
            const row = await call(args);
            const written = (field: string) => (row[field] as { create: Row[] }).create;
            return { ...row, extraGroups: written('extraGroups'), participants: written('participants') };
          };
        },
      });
    },
  });
  return prismaFor({ ...world, tx: tx as unknown as RolloverWorld['tx'] }) as unknown as PrismaService;
}

describe('the active year’s statement budget', () => {
  it('a master lesson dragged to another day, with its teacher changed: 47 statements (46 before Brädet håller rasterna, 45 before Klassens lunchrast, 35 before En domare med ord’s board and holds reads, 32 before Veckor utan skoldag’s three reads of the year’s lov, 31 before Behörighet som i ett annat ämne, 30 before Schemaförslag’s edit lock, 29 before Halvklasser’s groups read, 28 before the block’s read, 27 before the ämnesfördelning’s read, 26 before Publicering’s mode read)', async () => {
    const { world, prisma } = school();
    const service = new MasterLessonsService(
      prisma,
      { notifyMasterTimetableChanged: jest.fn() } as unknown as RealtimeService,
      { recipientsForLessons: jest.fn(async () => []), notifyUsers: jest.fn() } as unknown as NotificationsService,
    );
    await service.update('f5000000-0000-4000-8000-000000000001', { dayOfWeek: 2, teacherId: IDS.anna }, admin);
    expect(statementsOf(world.calls)).toEqual([
      // Publicering: app.enter_grundschema_write — the shared publication
      // lock and the school's mode, one statement, first (publish-mode.ts).
      '$queryRaw.$queryRaw',
      'masterLesson.findUnique',
      'masterLesson.findUnique › extraGroups',
      'masterLesson.findUnique › participants',
      // The school, which now also counts whether the lesson's year is one
      // R1 or R2 settles: a `_count` inside this statement, not a relation
      // select of the year after it. And, since Lärarens dag, whether the
      // school has a cap or the year a day limit: two more counts in it.
      'masterLesson.findUnique › school',
      // Schemaförslag: the lesson's year's share of the regeneration lock
      // (app.lock_years_for_grundschema_edit), one statement, before any row
      // is locked — an edit beside an apply answers 409 within 5 s.
      '$executeRaw.$executeRaw',
      'masterLesson.findMany',
      'masterLesson.findMany › subject',
      'masterLesson.findMany › extraGroups',
      'masterLesson.findMany › participants',
      'teachingRequirement.findMany',
      // Växlingstiden (F1, changeover.ts): a lesson of the day stands within an hour, so the clash rule asks the school's ramtider whether a margin holds between them. This school writes
      // none, and the board's facts below take the same rows: no statement more than before, only earlier.
      'frameTime.findMany',
      // Veckor utan skoldag (school-weeks.ts): two lessons share the hour, so the rule asks whether they can meet only
      // in the weeks of a lov — the year's breaks and, this school having some, the year's days and its groups' years.
      // A school with no break pays the first only; a day nothing overlaps on pays none.
      'schoolBreak.findMany',
      'academicYear.findUnique',
      'studentGroup.findMany',
      // rosterOf: which of the groups in play are halves or have halves
      // (Halvklasser, class-halves.ts), one statement; this school has none,
      // so no second read for a half's siblings. Then, CURRENT, the reader's
      // own two reads.
      'studentGroup.findMany',
      'user.findMany',
      'studentGroupMember.findMany',
      'availabilityConstraint.findMany',
      // En domare med ord (lesson-judge.ts): a drag is held to the board's and the other schools' rules a swap and a
      // förläggning are held to. The year's numbering of its stages (a PATCH reads no year row besides), then the
      // board's facts (swaps/board-rules.ts readBoardFacts): the candidate's group, the ramtider, the class's meals,
      // the rules on whole årskurser and the pupils whose years say which stage a group is, then the other schools'
      // holds: the siblings and the loans. Asked only of an edit that moves where the lesson stands (its day, its
      // clock, its weeks, its classes), and for the holds also one that changes its teacher or room: a lock, a note
      // or a lesson edited on the tray asks none of them.
      'academicYear.findUnique',
      'studentGroup.findMany',
      'lunchSitting.findMany',
      'availabilityConstraint.findMany',
      'user.findMany',
      'studentGroupMember.findMany',
      'user.findMany',
      // Klassens lunchrast: the school's lunch rule, one SELECT; this school has none, so the lessons it keeps, the classes and who sits where are not read (lunch-break-reads.ts).
      'lunchSetting.findUnique',
      // Brädet håller rasterna (L2a): the school's rasts, one SELECT; the day's maximum is in the lunch rule's row (day-rules-judge.ts).
      'rast.findMany',
      '$queryRaw.$queryRaw',
      'roomLoan.findMany',
      'staffingPolicy.findUnique',
      'teacherSubjectQualification.findMany',
      // Behörighet som i ett annat ämne: the subjects' pointers, read beside the
      // rows and only because the school has recorded a behörighet
      // (qualification-inheritance.ts).
      'subject.findMany',
      'subject.findUnique',
      'academicYear.findUnique',
      // attendanceSpan, on the basis the PATCH already holds.
      'studentGroup.findMany',
      'user.findMany',
      'studentGroupMember.findMany',
      'user.findMany',
      // Block i schemat: the lesson's parallel block and the other members'
      // lessons, joined in ONE statement — asked because the lesson moved
      // (block-lessons.ts). This school has no block, so the answer is no row.
      '$queryRaw.$queryRaw',
      'masterLesson.update',
      'masterLesson.update › row',
      'masterLesson.update › extraGroups',
      'masterLesson.update › participants',
      'calendarLesson.findMany',
      // Ämnesfördelning: the timplanspost, its subject's default and both
      // names, joined in ONE statement — asked because the lesson moved to
      // another day. The school has no rule, so its week is never read.
      '$queryRaw.$queryRaw',
      // Lärarens dag: no cap and no day limit counted above, so nothing.
      'scheduleChangeLog.create',
    ]);
  });

  it('the same drag where the new teacher has a cap and a day limit: 51 statements, four where a rule is (50 before the förläggningar no lesson stands for were counted, 49 before Brädet håller rasterna, 48 before Klassens lunchrast, 38 before En domare med ord, 35 before Veckor utan skoldag’s three reads of the year’s lov, 34 before Behörighet som i ett annat ämne, 33 before Schemaförslag’s edit lock)', async () => {
    // What a school that sets Lärarens dag pays on a drag: the teachers' caps,
    // their posts' day limits for the lesson's year, and their week — after
    // the ämnesfördelning's read, before the change log. Anna's week holds
    // the one lesson, which breaks neither rule, so no read is recorded.
    const { world, prisma } = school((rows) => {
      rows['teacherWorkRule'] = [
        {
          id: 'f6000000-0000-4000-8000-000000000001',
          schoolId: IDS.school,
          userId: IDS.anna,
          maxTeachingMinutesPerDay: 360,
        },
      ];
      rows['teacherEmployment'] = [
        {
          id: 'f6000000-0000-4000-8000-000000000002',
          schoolId: IDS.school,
          userId: IDS.anna,
          academicYearId: IDS.yearA,
          employmentPercent: 100,
          reductionPercent: 0,
          maxTeachingDaysPerWeek: 5,
        },
      ];
    });
    const service = new MasterLessonsService(
      prisma,
      { notifyMasterTimetableChanged: jest.fn() } as unknown as RealtimeService,
      { recipientsForLessons: jest.fn(async () => []), notifyUsers: jest.fn() } as unknown as NotificationsService,
    );
    const updated = await service.update(
      'f5000000-0000-4000-8000-000000000001',
      { dayOfWeek: 2, teacherId: IDS.anna },
      admin,
    );
    expect(updated.warnings).toEqual([]);
    const statements = statementsOf(world.calls);
    expect(statements).toHaveLength(51);
    expect(statements.slice(-6)).toEqual([
      '$queryRaw.$queryRaw',
      'teacherWorkRule.findMany',
      'teacherEmployment.findMany',
      'masterLesson.findMany',
      // The year's förläggningar with a room (week-placements.ts).
      '$queryRaw.$queryRaw',
      'scheduleChangeLog.create',
    ]);
  });

  it('a master lesson created with a teacher, in a school without a rule: 26 statements, one of them the teacher’s cap (25 before Brädet håller rasterna, 24 before Klassens lunchrast, 15 before En domare med ord’s board and holds reads, 14 before Schemaförslag’s edit lock)', async () => {
    const ROOM = '00000000-0000-4000-8000-0000000000e1';
    // THE ONE STATEMENT A CREATE PAYS FOR LÄRARENS DAG WHERE NO RULE IS SET,
    // pinned because it cannot be carried. A PATCH and a card move count the
    // gate inside the school statement they send anyway (teacherDayCounts);
    // a create reads no row the school's caps can be counted in — the year
    // has no relation to the work rules, and its school selected for the
    // count would be a statement of its own, +1 on every create, teacher or
    // not. So the create asks the named teachers' caps directly, the gate
    // and the rule in one indexed statement, and only when the lesson names
    // a teacher; the posts' day limits ride on the year's read as a `_count`.
    // Counted at Postgres too: the adapter probe's (z), 'POST a lesson with
    // a teacher'.
    const statementsOfCreate = async (teacherId?: string, roomId?: string) => {
      const { world } = school();
      const service = new MasterLessonsService(
        writingNested(world),
        { notifyMasterTimetableChanged: jest.fn() } as unknown as RealtimeService,
        { recipientsForLessons: jest.fn(async () => []), notifyUsers: jest.fn() } as unknown as NotificationsService,
      );
      // Thursday 10:00, where 7A meets nobody: no roster is read.
      const created = await service.create(
        {
          academicYearId: IDS.yearA,
          subjectId: IDS.ma,
          studentGroupId: IDS.g7a,
          ...(teacherId ? { teacherId } : {}),
          ...(roomId ? { roomId } : {}),
          dayOfWeek: 4,
          startTime: '10:00',
          endTime: '11:00',
        },
        admin,
      );
      expect(created.warnings).toEqual([]);
      return statementsOf(world.calls);
    };
    const withoutTeacher = [
      // Publicering's mode read, then the year with its flags and the count
      // of day limits on the named teachers' posts, in one statement.
      '$queryRaw.$queryRaw',
      'academicYear.findUnique',
      // Schemaförslag: the year's share of the regeneration lock, once the
      // year row-level security shows is the caller's (lockYearForGrundschemaEdit).
      '$executeRaw.$executeRaw',
      // The clash scan of the day.
      'masterLesson.findMany',
      'masterLesson.findMany › subject',
      'masterLesson.findMany › extraGroups',
      'masterLesson.findMany › participants',
      'availabilityConstraint.findMany',
      // En domare med ord: the board's facts and the other schools' holds, as on a drag, but the year's numbering
      // rides on the statement that reads the year (a create names no lesson to read it with).
      'studentGroup.findMany',
      'frameTime.findMany',
      'lunchSitting.findMany',
      'availabilityConstraint.findMany',
      'user.findMany',
      'studentGroupMember.findMany',
      'user.findMany',
      // Klassens lunchrast: the school's lunch rule, one SELECT; this school has none, so the lessons it keeps, the classes and who sits where are not read (lunch-break-reads.ts).
      'lunchSetting.findUnique',
      // Brädet håller rasterna (L2a): the school's rasts, one SELECT; the day's maximum is in the lunch rule's row (day-rules-judge.ts).
      'rast.findMany',
      '$queryRaw.$queryRaw',
      'roomLoan.findMany',
      'masterLesson.create',
      'masterLesson.create › row',
      'masterLesson.create › extraGroups',
      'masterLesson.create › participants',
      'scheduleChangeLog.create',
      // Ämnesfördelning: the timplanspost, joined; it has no rule.
      '$queryRaw.$queryRaw',
    ];
    expect(await statementsOfCreate()).toEqual(withoutTeacher);
    // Lärarens dag: the teacher has no cap, so nothing is asked after it.
    expect(await statementsOfCreate(IDS.anna)).toEqual([...withoutTeacher, 'teacherWorkRule.findMany']);
    // Skolområden och restid: a lesson in a room asks whether the school has
    // a travel figure, one indexed statement that ends it where none is
    // (readSiteMap reads the pairs first). A lesson without a room walks
    // nowhere and asks nothing, so the two above are unchanged. A room the generator would not use is told (E18c, g771): a hand that sets a room asks `roomRefusalOf` the room, the subject and
    // the year's groups (the year and the rosters it read for the judge are not read again), and then the pupils and the school's LOCK rules, which this fake school has no room to ask of;
    // a Ta in's writes ask nothing of it (the adapter probe's (fp-o) pins that, and the database probe `probe-salssort` counts a whole one).
    expect(await statementsOfCreate(IDS.anna, ROOM)).toEqual([
      ...withoutTeacher,
      'room.findUnique',
      'subject.findUnique',
      'studentGroup.findMany',
      'teacherWorkRule.findMany',
      'siteTravelTime.findMany',
    ]);
  });

  it('a timplanspost given a teacher under a WARN policy: 20 statements (19 before Släppt för motorn, 18 before Behörighet som i ett annat ämne), and the two its shares are read with', async () => {
    const { world, prisma } = school();
    // r2 is Bo's (who has left): Anna is newly assigned, so behörighet is asked.
    const r2 = world.rows['teachingRequirement']![1]!['id'] as string;
    await new TeachingRequirementsService(prisma).update(r2, { teacherId: IDS.anna }, admin);
    expect(statementsOf(world.calls)).toEqual([
      'teachingRequirement.findUnique',
      // Delade lektioner: the row's stored shares, which a PATCH naming a
      // teacher must still fit (requirement-shares.ts), as a selected relation.
      'teachingRequirement.findUnique › shares',
      'staffingPolicy.findUnique',
      'teacherEmployment.findMany',
      // readLoadInput's year row, which now carries the flags too.
      'academicYear.findUnique',
      'teachingRequirement.findMany',
      'teachingRequirement.findMany › subject',
      'teachingRequirement.findMany › studentGroup',
      // Delade lektioner: every row's shares, which the load counts by teacher.
      'teachingRequirement.findMany › shares',
      'teacherEmployment.findMany',
      'staffingPolicy.findUnique',
      'schoolBreak.findMany',
      'teacherSubjectQualification.findMany',
      // The subjects' pointers (Behörighet som i ett annat ämne), as above.
      'subject.findMany',
      'user.findMany',
      'teacherDuty.findMany',
      'studentGroup.findMany',
      'user.findMany',
      'studentGroupMember.findMany',
      'user.findMany',
      'teachingRequirement.update',
      // Släppt för motorn: a teacher chosen by hand is the school's choice, so the post's release is looked for and taken back. One read
      // when the lead changed (this PATCH), none for a PATCH that leaves it; a post nobody released writes nothing more.
      'teachingRequirementRelease.findMany',
    ]);
  });

  it('a meal placed by hand: 5 statements, the 4 it had and one read of the class’s meals that day', async () => {
    const { world, prisma } = school();
    await new LunchSittingsService(prisma).place(
      { academicYearId: IDS.yearA, studentGroupId: IDS.g7a, dayOfWeek: 1, startTime: '11:00' },
      admin,
    );
    expect(statementsOf(world.calls)).toEqual([
      'lunchSetting.findUnique',
      // The class check, asked of the year with the class as a relation
      // filter, so the year's flags come in the same statement. As
      // `studentGroup.findFirst › academicYear` it was one more.
      'academicYear.findFirst',
      'user.count',
      // Klassens måltid per del av läsåret (20270209090000): a class has one
      // meal on a DATE, which the table's exclusion constraint says, so the
      // placing reads the class's meals of the weekday (one SELECT) and
      // writes after, in place of an upsert on the unique key that is gone.
      'lunchSitting.findMany',
      'lunchSitting.create',
    ]);
  });
});
