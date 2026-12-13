import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ROLLOVER_GROUP_IS_LINKED,
  ROLLOVER_LINK_IS_FIXED,
  ROLLOVER_LINK_MISMATCH,
  A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS,
  TEACHES_NEEDS_A_POST,
  TEACHER_DUTY_BLOCK_IS_THE_ADMINS,
  TEACHER_DUTY_BLOCK_MISMATCH,
  TIMPLAN_IN_USE,
  TIMPLAN_IS_DECIDED,
  NAMED_CHECKS,
  WRITE_CONFLICT,
  areaRefusal,
  blockPlacementsConflict,
  blockPlacementsRefusal,
  classHalfConflict,
  driverAdapterCode,
  decidedTimplanConflict,
  decidedTimplanRefusal,
  enrolmentClassKeyRefusal,
  isTimplanInUseRefusal,
  listNames,
  rawKeyRefusal,
  requirementPlacementsConflict,
  requirementPlacementsRefusal,
  rethrowPrismaError,
  rolloverLinkRefusal,
  teacherDutyBlockRefusal,
  teachesRefusal,
  teachesRefusalException,
  teachingBlockRefusal,
  timplanInUseConflict,
} from './prisma-errors';

/** How Prisma 7.10 rejects a failed COMMIT: the adapter's error, the driver's fields under cause. */
const commitError = (originalCode: string, kind: string): Error =>
  Object.assign(new Error(kind), {
    name: 'DriverAdapterError',
    cause: { originalCode, originalMessage: 'deadlock detected', kind },
  });

const knownError = (code: string): Prisma.PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError(`Simulated ${code}`, {
    code,
    clientVersion: Prisma.prismaVersion.client,
  });

describe('rethrowPrismaError', () => {
  it('maps P2025 (record not found) to 404', () => {
    // Under RLS a write against another tenant's row also surfaces as P2025,
    // so 404 is the intended answer for both cases.
    expect(() => rethrowPrismaError(knownError('P2025'))).toThrow(
      NotFoundException,
    );
    // The sentence is what the caller reads as the problem's detail.
    expect(() => rethrowPrismaError(knownError('P2025'))).toThrow(
      'The requested record does not exist.',
    );
  });

  it('maps P2002 (unique constraint) to 409', () => {
    expect(() => rethrowPrismaError(knownError('P2002'))).toThrow(
      ConflictException,
    );
  });

  it('maps P2003 (foreign key constraint) to 409', () => {
    expect(() => rethrowPrismaError(knownError('P2003'))).toThrow(
      ConflictException,
    );
  });

  it('distinguishes the two conflict messages', () => {
    expect(() => rethrowPrismaError(knownError('P2002'))).toThrow(
      'A record with these values already exists.',
    );
    expect(() => rethrowPrismaError(knownError('P2003'))).toThrow(
      'The operation references a record that does not exist.',
    );
  });

  it('rethrows an unmapped Prisma error code unchanged', () => {
    const error = knownError('P2010');
    expect(() => rethrowPrismaError(error)).toThrow(error);
  });

  describe('a raw statement’s key refusal (E9, g558 L-4)', () => {
    /** How the adapter reports a refusal of `$executeRaw`: P2010, the SQLSTATE and the kind under meta.driverAdapterError.cause (measured against PostgreSQL 17). */
    const raw = (originalCode: string, kind: string): Prisma.PrismaClientKnownRequestError =>
      new Prisma.PrismaClientKnownRequestError(`Raw query failed. Code: \`${originalCode}\`.`, {
        code: 'P2010',
        clientVersion: Prisma.prismaVersion.client,
        meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { originalCode, originalMessage: 'refused', kind, constraint: { index: 'some_key' } } } },
      });

    it('answers a unique key (23505) as P2002 is answered: 409 and the same sentence', () => {
      expect(rawKeyRefusal(raw('23505', 'UniqueConstraintViolation'))).toBe('UNIQUE');
      expect(() => rethrowPrismaError(raw('23505', 'UniqueConstraintViolation'))).toThrow(ConflictException);
      expect(() => rethrowPrismaError(raw('23505', 'UniqueConstraintViolation'))).toThrow('A record with these values already exists.');
    });

    it('answers a foreign key (23503) as P2003 is answered: 409 and the same sentence', () => {
      expect(rawKeyRefusal(raw('23503', 'ForeignKeyConstraintViolation'))).toBe('FOREIGN_KEY');
      expect(() => rethrowPrismaError(raw('23503', 'ForeignKeyConstraintViolation'))).toThrow(ConflictException);
      expect(() => rethrowPrismaError(raw('23503', 'ForeignKeyConstraintViolation'))).toThrow('The operation references a record that does not exist.');
    });

    it('leaves every other raw refusal as it was, and a deadlock its own answer', () => {
      for (const code of ['23502', '23514', '23P01', '42P01']) {
        const error = raw(code, 'postgres');
        expect(rawKeyRefusal(error)).toBeNull();
        expect(() => rethrowPrismaError(error)).toThrow(error);
      }
      expect(() => rethrowPrismaError(raw('40P01', 'TransactionWriteConflict'))).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: WRITE_CONFLICT }) }));
    });

    it('reads only P2010: the SQLSTATE of a model call’s error is its own business (P2002, P2003)', () => {
      const modelCall = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: Prisma.prismaVersion.client,
        meta: { driverAdapterError: { cause: { originalCode: '23505' } } },
      });
      expect(rawKeyRefusal(modelCall)).toBeNull();
      expect(rawKeyRefusal(new Error('Code: `23505`'))).toBeNull();
    });
  });

  it('maps only Prisma’s own errors, not another error carrying the same code', () => {
    // Anything can have a `code`. Only a PrismaClientKnownRequestError is
    // Prisma saying that a record is missing.
    const lookalike = Object.assign(new Error('from somewhere else'), {
      code: 'P2025',
    });
    expect(() => rethrowPrismaError(lookalike)).toThrow(lookalike);
  });

  it('rethrows a non-Prisma error unchanged', () => {
    const error = new TypeError('boom');
    expect(() => rethrowPrismaError(error)).toThrow(error);
  });

  it('rethrows non-Error values unchanged', () => {
    expect(() => rethrowPrismaError('plain string')).toThrow('plain string');
  });
});

/**
 * The decided-plan triggers' refusal exactly as @prisma/adapter-pg 7.10 hands
 * it over — copied from a subject delete measured against PostgreSQL 16 on the
 * throwaway compose database, meta and rendered message both.
 */
const PLAN_ID = '83156d11-df1b-4265-b05c-ac94bafe6428';
const triggerRefusal = (
  planName = 'RLS Fixture Beslutad',
  options: { meta?: boolean } = {},
): Prisma.PrismaClientKnownRequestError => {
  const message = `TIMPLAN_IS_DECIDED: lokal timplan "${planName}" är beslutad och dess poster kan inte ändras`;
  return new Prisma.PrismaClientKnownRequestError(
    `\nInvalid \`tx.subject.delete()\` invocation:\n\nDatabase error. Code: \`TP409\`. Message: \`${message}\``,
    {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta:
        options.meta === false
          ? { modelName: 'Subject' }
          : {
              modelName: 'Subject',
              driverAdapterError: {
                name: 'DriverAdapterError',
                cause: {
                  originalCode: 'TP409',
                  originalMessage: message,
                  kind: 'postgres',
                  code: 'TP409',
                  severity: 'ERROR',
                  message,
                  detail: `localTimplanId=${PLAN_ID}`,
                },
              },
            },
    },
  );
};

describe('decidedTimplanRefusal', () => {
  it('reads the plan’s name and id off the driver cause the adapter carries', () => {
    expect(decidedTimplanRefusal(triggerRefusal())).toEqual({
      planName: 'RLS Fixture Beslutad',
      planId: PLAN_ID,
    });
  });

  it('keeps a quote inside the plan’s name', () => {
    expect(decidedTimplanRefusal(triggerRefusal('Timplan "F–9" 2024'))?.planName).toBe(
      'Timplan "F–9" 2024',
    );
  });

  it('still recognises the refusal from the rendered message when the meta is gone', () => {
    expect(decidedTimplanRefusal(triggerRefusal('Grundskolan', { meta: false }))).toEqual({
      planName: 'Grundskolan',
      planId: null,
    });
  });

  it('is not fooled by another database error, nor by a lookalike', () => {
    expect(decidedTimplanRefusal(knownError('P2039'))).toBeNull();
    expect(decidedTimplanRefusal(knownError('P2003'))).toBeNull();
    expect(
      decidedTimplanRefusal(Object.assign(new Error('Code: `TP409`'), { code: 'P2039' })),
    ).toBeNull();
    expect(decidedTimplanRefusal(undefined)).toBeNull();
  });
});

describe('rethrowPrismaError and a decided timplan', () => {
  it('turns the trigger’s refusal into the 409 the services answer, never a 500', () => {
    let thrown: unknown;
    try {
      rethrowPrismaError(triggerRefusal('Grundskolan 2024'));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toEqual({
      code: TIMPLAN_IS_DECIDED,
      message:
        'Den lokala timplanen "Grundskolan 2024" är beslutad och kan inte ändras. Öppna den igen som ett nytt utkast för att göra ändringar.',
    });
  });

  it('names one, several or no plans in Swedish', () => {
    expect(listNames(['A', 'B', 'C'])).toBe('"A", "B" och "C"');
    expect((decidedTimplanConflict(['A', 'B']).getResponse() as { message: string }).message).toBe(
      'De lokala timplanerna "A" och "B" är beslutade och kan inte ändras. Öppna dem igen som nya utkast för att göra ändringar.',
    );
    expect((decidedTimplanConflict([]).getResponse() as { message: string }).message).toMatch(
      /^Den lokala timplanen är beslutad/,
    );
  });
});

/** A driver error under P2039, as the adapter carries one it has no code for. */
const driverError = (originalCode: string, originalMessage: string) =>
  new Prisma.PrismaClientKnownRequestError(
    `Database error. Code: \`${originalCode}\`. Message: \`${originalMessage}\``,
    {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta: { driverAdapterError: { cause: { originalCode, originalMessage, kind: 'postgres' } } },
    },
  );

describe('rethrowPrismaError and a concurrent write', () => {
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown;
    }
    return undefined;
  };

  it('answers a deadlock (P2034) with a 409 that says to try again, not a 500', () => {
    // A timplan save and a subject delete in one draft deadlocked before the
    // subjects service locked the plan first; whatever still deadlocks is a retry.
    const thrown = answer(knownError('P2034'));
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      code: WRITE_CONFLICT,
      message: expect.stringContaining('Försök igen.'),
    });
  });

  it('reads 40P01 and 40001 under a P2039 the same way', () => {
    for (const code of ['40P01', '40001']) {
      expect(answer(driverError(code, 'deadlock detected'))).toBeInstanceOf(ConflictException);
    }
  });

  it('answers a COMMIT the database aborted the same way, though Prisma rejects it with the adapter\'s own error', () => {
    // Measured in the adapter probe (el-h, through withRls): a membership's
    // events move at its COMMIT (20261215090000), and a deadlock there
    // arrives as a DriverAdapterError with no code and no meta.
    for (const code of ['40P01', '40001']) {
      const thrown = answer(commitError(code, 'TransactionWriteConflict'));
      expect(thrown).toBeInstanceOf(ConflictException);
      expect((thrown as ConflictException).getResponse()).toMatchObject({ code: WRITE_CONFLICT });
    }
    // A lock timeout at the commit is no write conflict: it is rethrown as it came.
    const timeout = commitError('55P03', 'postgres');
    expect(answer(timeout)).toBe(timeout);
    expect(driverAdapterCode(timeout)).toBe('55P03');
    expect(driverAdapterCode(knownError('P2034'))).toBeUndefined();
    expect(driverAdapterCode(new Error('DriverAdapterError'))).toBeUndefined();
  });
});

describe('rethrowPrismaError and a lokal timplan CHECK', () => {
  it('answers a timplan CHECK the DTO let through with a 400 naming the field', () => {
    let thrown: unknown;
    try {
      rethrowPrismaError(
        driverError(
          '23514',
          'new row for relation "LocalTimplans" violates check constraint "LocalTimplans_name_is_sane"',
        ),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).message).toMatch(/^name: /);
  });

  it('leaves another table’s CHECK as it was', () => {
    const other = driverError(
      '23514',
      'new row for relation "Lessons" violates check constraint "Lessons_time_is_sane"',
    );
    expect(() => rethrowPrismaError(other)).toThrow(other);
  });
});

describe('rethrowPrismaError and a tjänstefördelning CHECK', () => {
  it.each([
    ['TeachingRequirements', 'TeachingRequirements_teacher_load_percent_is_sane', 'teacherLoadPercent'],
    ['TeachingRequirements', 'TeachingRequirements_co_teacher_load_percent_is_sane', 'coTeacherLoadPercent'],
    ['TeacherDuties', 'TeacherDuties_label_is_sane', 'label'],
    ['TeacherDuties', 'TeacherDuties_minutesPerWeek_is_sane', 'minutesPerWeek'],
    ['TeacherDuties', 'TeacherDuties_note_is_sane', 'note'],
    ['TeachingRequirements', 'TeachingRequirements_lesson_lengths_are_canonical', 'lessonLengths'],
    ['TeacherEmployments', 'TeacherEmployments_maxTeachingDaysPerWeek_check', 'maxTeachingDaysPerWeek'],
    // Sammanhängande undervisning (20261218090000) sits on the post, beside the days.
    ['TeacherEmployments', 'TeacherEmployments_maxConsecutiveTeachingMinutes_check', 'maxConsecutiveTeachingMinutes'],
    ['TeacherEmployments', 'TeacherEmployments_consecutiveBreakMinutes_check', 'consecutiveBreakMinutes'],
    ['TeacherEmployments', 'TeacherEmployments_consecutive_is_a_pair_check', 'maxConsecutiveTeachingMinutes'],
    ['TeacherWorkRules', 'TeacherWorkRules_maxTeachingMinutesPerDay_check', 'maxTeachingMinutesPerDay'],
    ['TeacherWorkRules', 'TeacherWorkRules_preferredFreeDayOfWeek_check', 'preferredFreeDayOfWeek'],
  ])('answers %s’s %s with a 400 naming %s', (table, constraint, field) => {
    let thrown: unknown;
    try {
      rethrowPrismaError(
        driverError('23514', `new row for relation "${table}" violates check constraint "${constraint}"`),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).message.startsWith(`${field}: `)).toBe(true);
  });
});

describe('rethrowPrismaError and a kolumnmall CHECK', () => {
  // Every CHECK of 20270223090000 that a field names: the DTO and the service refuse these first.
  it.each([
    ['ImportMappingTemplates_placements_check', 'placements'],
    ['ImportMappingTemplates_name_check', 'name'],
    ['ImportMappingTemplates_headerRow_check', 'headerRow'],
    ['ImportMappingTemplates_kind_check', 'kind'],
  ])('answers %s with a 400 naming %s', (constraint, field) => {
    let thrown: unknown;
    try {
      rethrowPrismaError(
        driverError('23514', `new row for relation "ImportMappingTemplates" violates check constraint "${constraint}"`),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).message.startsWith(`${field}: `)).toBe(true);
  });
});

describe('rethrowPrismaError and a rastvaktsschema CHECK', () => {
  // Every CHECK of 20261207090000, each with the field its 400 names: the
  // service and the DTOs refuse these first, so a row only meets the CHECK
  // when a caller got past them.
  it.each([
    ['SupervisionAreas', 'SupervisionAreas_name_named', 'name'],
    ['SupervisionAreas', 'SupervisionAreas_grade_span', 'minGradeLevel'],
    ['SupervisionAreas', 'SupervisionAreas_guards_range', 'guardsNeeded'],
    ['SupervisionShifts', 'SupervisionShifts_day_is_iso', 'dayOfWeek'],
    ['SupervisionShifts', 'SupervisionShifts_window_is_ordered', 'endTime'],
    ['SupervisionShifts', 'SupervisionShifts_within_the_day', 'endTime'],
    ['SupervisionShifts', 'SupervisionShifts_whole_minutes', 'startTime'],
    ['SupervisionShifts', 'SupervisionShifts_dates_are_ordered', 'validTo'],
    ['SupervisionShifts', 'SupervisionShifts_dates_on_the_weekday', 'validFrom'],
    ['SupervisionShifts', 'SupervisionShifts_note_is_short', 'note'],
  ])('answers %s’s %s with a 400 naming %s', (table, constraint, field) => {
    let thrown: unknown;
    try {
      rethrowPrismaError(
        driverError('23514', `new row for relation "${table}" violates check constraint "${constraint}"`),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).message.startsWith(`${field}: `)).toBe(true);
  });
});

/**
 * The slot-link triggers' refusal as the adapter carries it: P2039, the
 * driver's fields under meta, DETAIL with the two ids. The shape is the one
 * scripts/test/prisma-adapter-probe.ts measures for (o).
 */
const DUTY_ID = '0b4c43a4-6f0e-4b8e-9f63-0d3d2b2a7c11';
const CONSTRAINT_ID = '9d1f3d9e-3c3a-4a55-8c41-7a6b8f0e2d22';
const dutyRefusal = (code: 'TD409' | 'TD403', options: { meta?: boolean } = {}) => {
  const message =
    code === 'TD409'
      ? 'TEACHER_DUTY_BLOCK_MISMATCH: tiden är blockerad av ett uppdrag och förblir en återkommande otillgänglighet för uppdragets lärare'
      : 'TEACHER_DUTY_BLOCK_IS_THE_ADMINS: tiden är blockerad av ett uppdrag och ändras genom uppdraget';
  return new Prisma.PrismaClientKnownRequestError(
    `Database error. Code: \`${code}\`. Message: \`${message}\``,
    {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta:
        options.meta === false
          ? { modelName: 'AvailabilityConstraint' }
          : {
              modelName: 'AvailabilityConstraint',
              driverAdapterError: {
                name: 'DriverAdapterError',
                cause: {
                  originalCode: code,
                  originalMessage: message,
                  kind: 'postgres',
                  detail: `teacherDutyId=${DUTY_ID} availabilityConstraintId=${CONSTRAINT_ID}`,
                },
              },
            },
    },
  );
};

describe('rethrowPrismaError and a duty’s slot link', () => {
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown;
    }
    return undefined;
  };

  it('reads the two ids off the driver cause, and the code alone when the meta is gone', () => {
    expect(teacherDutyBlockRefusal(dutyRefusal('TD409'))).toEqual({
      sqlState: 'TD409',
      teacherDutyId: DUTY_ID,
      availabilityConstraintId: CONSTRAINT_ID,
    });
    expect(teacherDutyBlockRefusal(dutyRefusal('TD403', { meta: false }))).toEqual({
      sqlState: 'TD403',
      teacherDutyId: null,
      availabilityConstraintId: null,
    });
  });

  it('answers TD409 with a 409 TEACHER_DUTY_BLOCK_MISMATCH and TD403 with a 403', () => {
    const conflict = answer(dutyRefusal('TD409'));
    expect(conflict).toBeInstanceOf(ConflictException);
    expect((conflict as ConflictException).getResponse()).toMatchObject({ code: TEACHER_DUTY_BLOCK_MISMATCH });
    const forbidden = answer(dutyRefusal('TD403'));
    expect(forbidden).toBeInstanceOf(ForbiddenException);
    expect((forbidden as ForbiddenException).getResponse()).toMatchObject({
      code: TEACHER_DUTY_BLOCK_IS_THE_ADMINS,
    });
  });

  it('is not fooled by another database error, nor by a lookalike', () => {
    expect(teacherDutyBlockRefusal(knownError('P2039'))).toBeNull();
    expect(teacherDutyBlockRefusal(driverError('TP409', 'TIMPLAN_IS_DECIDED'))).toBeNull();
    expect(teacherDutyBlockRefusal(Object.assign(new Error('Code: `TD409`'), { code: 'P2039' }))).toBeNull();
  });
});

/**
 * The plan key's refusal as @prisma/adapter-pg delivered it against
 * PostgreSQL 16 (migration 20261007130000): P2003, the constraint under
 * cause.constraint.index, and the driver's message telling which side failed.
 */
const yearKeyViolation = (
  side: 'delete' | 'write',
  options: { meta?: boolean; constraint?: string } = {},
): Prisma.PrismaClientKnownRequestError => {
  const constraint = options.constraint ?? 'AcademicYearTimplans_localTimplanId_schoolId_fkey';
  const modelName = side === 'delete' ? 'LocalTimplan' : 'AcademicYearTimplan';
  const originalMessage =
    side === 'delete'
      ? `update or delete on table "LocalTimplans" violates foreign key constraint "${constraint}" on table "AcademicYearTimplans"`
      : `insert or update on table "AcademicYearTimplans" violates foreign key constraint "${constraint}"`;
  return new Prisma.PrismaClientKnownRequestError(
    `Foreign key constraint violated on the constraint: \`${constraint}\``,
    {
      code: 'P2003',
      clientVersion: Prisma.prismaVersion.client,
      meta:
        options.meta === false
          ? { modelName }
          : {
              modelName,
              driverAdapterError: {
                name: 'DriverAdapterError',
                cause: {
                  originalCode: '23503',
                  originalMessage,
                  kind: 'ForeignKeyConstraintViolation',
                  constraint: { index: constraint },
                },
              },
            },
    },
  );
};

describe('rethrowPrismaError and a plan a läsår follows', () => {
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown;
    }
    return undefined;
  };

  it('recognises the plan key refusing a delete, from the cause and from the model alone', () => {
    expect(isTimplanInUseRefusal(yearKeyViolation('delete'))).toBe(true);
    expect(isTimplanInUseRefusal(yearKeyViolation('delete', { meta: false }))).toBe(true);
  });

  it('leaves the same key refusing an attachment to a missing plan to the generic 409', () => {
    // The other direction of the one constraint: the plan does not exist, so
    // it is not "in use", and saying so would send the admin looking for years.
    expect(isTimplanInUseRefusal(yearKeyViolation('write'))).toBe(false);
    expect(isTimplanInUseRefusal(yearKeyViolation('write', { meta: false }))).toBe(false);
    const thrown = answer(yearKeyViolation('write'));
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).message).toBe(
      'The operation references a record that does not exist.',
    );
  });

  it('is not fooled by another key, another code, or a plain error', () => {
    expect(
      isTimplanInUseRefusal(yearKeyViolation('delete', { constraint: 'Rooms_roomTypeId_fkey' })),
    ).toBe(false);
    expect(isTimplanInUseRefusal(knownError('P2003'))).toBe(false);
    expect(isTimplanInUseRefusal(knownError('P2039'))).toBe(false);
    expect(isTimplanInUseRefusal(new Error('AcademicYearTimplans_localTimplanId_schoolId_fkey'))).toBe(false);
  });

  it('answers the refused delete with 409 TIMPLAN_IN_USE, never a 500 or the generic sentence', () => {
    const thrown = answer(yearKeyViolation('delete'));
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({ code: TIMPLAN_IN_USE });
    expect((thrown as ConflictException).message).toMatch(/^Den lokala timplanen följs av minst ett läsår/);
  });

  it('names one or several years in Swedish when the caller knows them', () => {
    expect(timplanInUseConflict(['2026/27']).message).toBe(
      'Den lokala timplanen följs av läsåret "2026/27" och kan inte tas bort. ' +
        'Välj en annan timplan för de årskurserna under läsårets "Timplan per årskurs" först.',
    );
    expect(timplanInUseConflict(['2025/26', '2026/27']).message).toMatch(
      /^Den lokala timplanen följs av läsåren "2025\/26" och "2026\/27" och kan inte tas bort\./,
    );
  });

  it('answers the attachment gradeLevel CHECK with a 400 naming the field', () => {
    const thrown = answer(
      driverError(
        '23514',
        'new row for relation "AcademicYearTimplans" violates check constraint "AcademicYearTimplans_gradeLevel_is_sane"',
      ),
    );
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).message).toMatch(/^gradeLevel: /);
  });
});

/**
 * The läsårsrullning link triggers' refusal as @prisma/adapter-pg delivers it:
 * P2039 with the driver's SQLSTATE, message and DETAIL under the cause.
 */
const GROUP_ID = '5a0c1e7e-2b7d-4c3a-9e51-3f2a8d6b1c33';
const linkRefusal = (message: string, options: { meta?: boolean } = {}) =>
  new Prisma.PrismaClientKnownRequestError(
    `Database error. Code: \`LR409\`. Message: \`${message}\``,
    {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta:
        options.meta === false
          ? { modelName: 'StudentGroup' }
          : {
              modelName: 'StudentGroup',
              driverAdapterError: {
                name: 'DriverAdapterError',
                cause: {
                  originalCode: 'LR409',
                  originalMessage: message,
                  kind: 'postgres',
                  detail: `studentGroupId=${GROUP_ID}`,
                },
              },
            },
    },
  );

describe('rethrowPrismaError and a läsårsrullning link', () => {
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown;
    }
    return undefined;
  };

  it.each([
    [ROLLOVER_LINK_IS_FIXED, 'ROLLOVER_LINK_IS_FIXED: en grupps föregångare sätts när läsåret rullas vidare'],
    [ROLLOVER_LINK_MISMATCH, 'ROLLOVER_LINK_MISMATCH: en grupps föregångare ligger i läsåret före gruppens eget läsår'],
    [ROLLOVER_GROUP_IS_LINKED, 'ROLLOVER_GROUP_IS_LINKED: en grupp som är kopplad flyttas inte till ett annat läsår'],
  ])('answers the %s token with a 409 of that code', (code, message) => {
    const conflict = answer(linkRefusal(message));
    expect(conflict).toBeInstanceOf(ConflictException);
    expect((conflict as ConflictException).getResponse()).toMatchObject({ code });
    expect(rolloverLinkRefusal(linkRefusal(message))).toEqual({
      reason: code,
      academicYearId: null,
      studentGroupId: GROUP_ID,
    });
  });

  it('reads the reason off the rendered message when the driver cause is gone', () => {
    expect(
      rolloverLinkRefusal(linkRefusal('ROLLOVER_GROUP_IS_LINKED: flyttas inte', { meta: false })),
    ).toEqual({ reason: ROLLOVER_GROUP_IS_LINKED, academicYearId: null, studentGroupId: null });
  });

  it('is still a 409 when no reason can be read', () => {
    const conflict = answer(linkRefusal('något annat', { meta: false }));
    expect(conflict).toBeInstanceOf(ConflictException);
    expect((conflict as ConflictException).getResponse()).toMatchObject({ code: ROLLOVER_LINK_IS_FIXED });
  });

  it('is not fooled by another trigger, another database error, nor a lookalike', () => {
    expect(rolloverLinkRefusal(knownError('P2039'))).toBeNull();
    expect(rolloverLinkRefusal(driverError('TD409', 'TEACHER_DUTY_BLOCK_MISMATCH'))).toBeNull();
    expect(rolloverLinkRefusal(dutyRefusal('TD409'))).toBeNull();
    expect(rolloverLinkRefusal(Object.assign(new Error('Code: `LR409`'), { code: 'P2039' }))).toBeNull();
    expect(answer(dutyRefusal('TD409'))).toBeInstanceOf(ConflictException);
    expect(((answer(dutyRefusal('TD409')) as ConflictException).getResponse() as { code: string }).code).toBe(
      'TEACHER_DUTY_BLOCK_MISMATCH',
    );
  });
});

describe('rethrowPrismaError and a parallel block (TB409)', () => {
  const BLOCK = 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
  const OTHER_BLOCK = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
  const POST = 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1';
  const OTHER_POST = 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2';
  const refusal = (originalMessage: string, detail: string) =>
    new Prisma.PrismaClientKnownRequestError(`Database error. Code: \`TB409\`. Message: \`${originalMessage}\``, {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta: { driverAdapterError: { cause: { originalCode: 'TB409', originalMessage, detail, kind: 'postgres' } } },
    });
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown as ConflictException;
    }
    throw new Error('not rethrown');
  };
  // 20261024090000's refusal, and 20261213090000's for a post whose new
  // lessons leave the block on its times.
  const members = refusal(
    'BLOCK_MEMBERS_DIFFER: timplansposterna i blocket "Språkval åk 7" har inte samma lektioner och veckor',
    `teachingBlockId=${BLOCK} requirementId=${POST} otherRequirementId=${OTHER_POST}`,
  );
  const sameTimes = refusal(
    'BLOCK_MEMBERS_DIFFER: timplansposten i blocket "Hemkunskap 6A VT" har inte samma lektioner som posterna i blocket ' +
      '"Hemkunskap 6A HT", som läggs på samma tider',
    `teachingBlockId=${BLOCK} requirementId=${POST} otherRequirementId=${OTHER_POST} sameTimesBlockId=${OTHER_BLOCK}`,
  );

  it('reads a block of its own as it always did, with no block on its times', () => {
    expect(teachingBlockRefusal(members)).toEqual({
      blockName: 'Språkval åk 7',
      teachingBlockId: BLOCK,
      requirementId: POST,
      otherRequirementId: OTHER_POST,
      sameTimesBlockId: null,
      sameTimesBlockName: null,
    });
    const conflict = answer(members);
    expect(conflict).toBeInstanceOf(ConflictException);
    expect(conflict.getResponse()).toEqual({
      message: expect.stringMatching(/^Timplansposterna i blocket "Språkval åk 7" läggs på samma tider och måste ha samma antal lektioner, samma längder och samma veckor\./),
      code: 'BLOCK_MEMBERS_DIFFER',
      teachingBlockId: BLOCK,
    });
  });

  it('names both blocks of a post held to the block on its times, and asks only for the lessons', () => {
    // The post's own block first, as the reader before 20261213090000 reads it.
    expect(teachingBlockRefusal(sameTimes)).toEqual({
      blockName: 'Hemkunskap 6A VT',
      teachingBlockId: BLOCK,
      requirementId: POST,
      otherRequirementId: OTHER_POST,
      sameTimesBlockId: OTHER_BLOCK,
      sameTimesBlockName: 'Hemkunskap 6A HT',
    });
    const conflict = answer(sameTimes);
    expect(conflict).toBeInstanceOf(ConflictException);
    expect(conflict.getResponse()).toEqual({
      message:
        'Timplansposten i blocket "Hemkunskap 6A VT" läggs på samma tider som blocket "Hemkunskap 6A HT" och måste ' +
        'ha samma antal lektioner och samma längder som dess poster. Ändra lektionerna med Ändra lektioner under ' +
        'Block på Timplansposter, som ändrar båda blocken.',
      code: 'BLOCK_MEMBERS_DIFFER',
      teachingBlockId: BLOCK,
      sameTimesBlockId: OTHER_BLOCK,
    });
    expect((conflict.getResponse() as { message: string }).message).not.toContain('veckor');
  });

  it('still names the block on its times as another block when its name cannot be read', () => {
    const unnamed = refusal(
      'BLOCK_MEMBERS_DIFFER: något annat',
      `teachingBlockId=${BLOCK} requirementId=${POST} otherRequirementId=${OTHER_POST} sameTimesBlockId=${OTHER_BLOCK}`,
    );
    expect((answer(unnamed).getResponse() as { message: string }).message).toMatch(
      /^Timplansposten i ett block läggs på samma tider som ett annat block/,
    );
  });
});

describe('rethrowPrismaError and the class history’s keys (timplan P4)', () => {
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown;
    }
    return undefined;
  };
  /** A 23503 as @prisma/adapter-pg reports it (measured: the probe's (u5)). */
  const keyRefusal = (constraint: string, message: string, modelName: string, withCause = true) =>
    new Prisma.PrismaClientKnownRequestError(`Foreign key constraint violated on the constraint: \`${constraint}\``, {
      code: 'P2003',
      clientVersion: Prisma.prismaVersion.client,
      meta: withCause
        ? { modelName, driverAdapterError: { cause: { originalCode: '23503', originalMessage: message, constraint: { index: constraint } } } }
        : { modelName },
    });

  it('answers a pupil placed in another school’s class with a 400 naming the field', () => {
    for (const key of ['StudentEnrollments_academicYearId_schoolId_fkey', 'StudentEnrollments_studentGroupId_academicYearId_schoolId_fkey']) {
      const error = keyRefusal(key, `insert or update on table "StudentEnrollments" violates foreign key constraint "${key}"`, 'User');
      expect(enrolmentClassKeyRefusal(error)).toBe('NOT_THE_SCHOOLS');
      const thrown = answer(error);
      expect(thrown).toBeInstanceOf(BadRequestException);
      expect((thrown as BadRequestException).message).toMatch(/^studentGroupId: /);
    }
  });

  it('answers a class id that is not the school’s — another school’s or none — with the same 400, cause or no cause', () => {
    const key = 'Users_studentGroupId_fkey';
    for (const error of [
      keyRefusal(key, `insert or update on table "Users" violates foreign key constraint "${key}"`, 'User'),
      keyRefusal(key, '', 'User', false),
    ]) {
      expect(enrolmentClassKeyRefusal(error)).toBe('NOT_THE_SCHOOLS');
      const thrown = answer(error);
      expect(thrown).toBeInstanceOf(BadRequestException);
      expect((thrown as BadRequestException).message).toBe('studentGroupId: klassen finns inte i skolan.');
    }
    // A class deleted under a pupil is SET NULL, never refused; any other side of the key is not this answer.
    expect(
      enrolmentClassKeyRefusal(keyRefusal(key, `update or delete on table "StudentGroups" violates foreign key constraint "${key}" on table "Users"`, 'StudentGroup')),
    ).toBeNull();
  });

  it('answers a class with history moved to another year with 409 STUDENT_GROUP_HAS_ENROLMENT_HISTORY, cause or no cause', () => {
    const key = 'StudentEnrollments_studentGroupId_academicYearId_schoolId_fkey';
    for (const error of [
      keyRefusal(key, `update or delete on table "StudentGroups" violates foreign key constraint "${key}" on table "StudentEnrollments"`, 'StudentGroup'),
      keyRefusal(key, '', 'StudentGroup', false),
    ]) {
      expect(enrolmentClassKeyRefusal(error)).toBe('CLASS_MOVED');
      const thrown = answer(error);
      expect(thrown).toBeInstanceOf(ConflictException);
      expect((thrown as ConflictException).getResponse()).toMatchObject({ code: 'STUDENT_GROUP_HAS_ENROLMENT_HISTORY' });
    }
  });

  it('leaves every other key to the generic answer', () => {
    const other = keyRefusal('TimplanCredits_subjectId_schoolId_fkey', 'insert or update on table "TimplanCredits"', 'TimplanCredit');
    expect(enrolmentClassKeyRefusal(other)).toBeNull();
    expect(enrolmentClassKeyRefusal(knownError('P2025'))).toBeNull();
  });
});

/**
 * Roller i skolan: the database's own refusal of an administrator's write
 * the profile does not hold. A trigger answers AR403 with a token and a
 * Swedish sentence; an area-checked arm answers row security's 42501.
 */
describe('areaRefusal', () => {
  const decision =
    'ADMINISTRATOR_IS_A_DECISION: bara rektor eller en fullständig administratör ändrar en administratör, en roll eller HR-läs';
  const roster = 'USER_WRITE_IS_THE_ROSTERS: utan personal flyttar en administratör bara en elev mellan klasser';
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown;
    }
    return undefined;
  };

  it('reads a decision and a roster refusal from the driver, with their sentence', () => {
    expect(areaRefusal(driverError('AR403', decision))).toEqual({
      code: 'DECISION_NOT_YOURS',
      message: 'bara rektor eller en fullständig administratör ändrar en administratör, en roll eller HR-läs',
    });
    expect(areaRefusal(driverError('AR403', roster))).toEqual({
      code: 'AREA_NOT_YOURS',
      message: 'utan personal flyttar en administratör bara en elev mellan klasser',
    });
  });

  it('reads the rendered message when the driver fields are missing', () => {
    const rendered = new Prisma.PrismaClientKnownRequestError(
      `Database error. Code: \`AR403\`. Message: \`${decision}\``,
      { code: 'P2039', clientVersion: Prisma.prismaVersion.client },
    );
    expect(areaRefusal(rendered)).toMatchObject({ code: 'DECISION_NOT_YOURS' });
  });

  it("answers row security's refusal of a WITH CHECK as a 403, not a 500", () => {
    const refused = driverError('42501', 'new row violates row-level security policy for table "Rooms"');
    expect(areaRefusal(refused)).toEqual({ code: 'AREA_NOT_YOURS', message: 'Din roll får inte göra den här ändringen.' });
    const thrown = answer(refused);
    expect(thrown).toBeInstanceOf(ForbiddenException);
    expect((thrown as ForbiddenException).getResponse()).toMatchObject({ code: 'AREA_NOT_YOURS' });
  });

  it('leaves a missing grant, another code and a lookalike alone', () => {
    expect(areaRefusal(driverError('42501', 'permission denied for table "Rooms"'))).toBeNull();
    expect(areaRefusal(driverError('SS403', 'SS12000_SECRET_REFUSED: bara skolans administratör'))).toBeNull();
    expect(areaRefusal(knownError('P2039'))).toBeNull();
    expect(areaRefusal(Object.assign(new Error('Code: `AR403`'), { code: 'P2039' }))).toBeNull();
  });
});

/**
 * Förlagda poster's triggers as @prisma/adapter-pg hands them over: SQLSTATE
 * FP409 (a class PostgreSQL does not define, so P2039 with the driver's
 * fields under the cause), the rule as the message's first word, DETAIL
 * `requirementId=<uuid> reason=<RULE>`.
 */
const REQUIREMENT_ID = '5b0c1f4e-9f3a-4c21-8a53-0d7a8b7d1c11';
const placementRefusal = (
  reason: string,
  options: { meta?: boolean; code?: string } = {},
): Prisma.PrismaClientKnownRequestError => {
  const code = options.code ?? 'FP409';
  const message = `${reason}: udda och jämna veckor av samma längd måste förläggas i par`;
  return new Prisma.PrismaClientKnownRequestError(
    `\nInvalid \`tx.teachingRequirementPlacement.createMany()\` invocation:\n\nDatabase error. Code: \`${code}\`. Message: \`${message}\``,
    {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta:
        options.meta === false
          ? { modelName: 'TeachingRequirementPlacement' }
          : {
              modelName: 'TeachingRequirementPlacement',
              driverAdapterError: {
                name: 'DriverAdapterError',
                cause: {
                  originalCode: code,
                  originalMessage: message,
                  kind: 'postgres',
                  detail: `requirementId=${REQUIREMENT_ID} reason=${reason}`,
                },
              },
            },
    },
  );
};

describe('requirementPlacementsRefusal', () => {
  it.each(['LENGTH', 'COUNT', 'WEEKS', 'PAIRS', 'BLOCK', 'POST', 'NO_TEACHER', 'TEACHER', 'TEACHER_LENGTH', 'TEACHER_PAIRS', 'TEACHER_COUNT'])('reads %s and the post off the driver cause', (reason) => {
    expect(requirementPlacementsRefusal(placementRefusal(reason))).toEqual({ requirementId: REQUIREMENT_ID, reason });
  });

  it('knows SHARES no more: 20270208090000 took it away, and a stray one is this refusal without a rule', () => {
    expect(requirementPlacementsRefusal(placementRefusal('SHARES'))).toEqual({ requirementId: REQUIREMENT_ID, reason: null });
  });

  it('reads the rules per teacher off a failed COMMIT too (the deferred trigger), the raw adapter error Prisma 7.10 throws', () => {
    const atCommit = Object.assign(new Error('TEACHER: en förlagd lektion anger en lärare'), {
      name: 'DriverAdapterError',
      cause: {
        originalCode: 'FP409',
        originalMessage: 'TEACHER: en förlagd lektion anger en lärare som inte har någon av postens lektioner',
        kind: 'postgres',
        detail: `requirementId=${REQUIREMENT_ID} reason=TEACHER`,
      },
    });
    expect(requirementPlacementsRefusal(atCommit)).toEqual({ requirementId: REQUIREMENT_ID, reason: 'TEACHER' });
    const another = Object.assign(new Error('x'), { name: 'DriverAdapterError', cause: { originalCode: '40P01' } });
    expect(requirementPlacementsRefusal(another)).toBeNull();
  });

  it('still recognises the refusal from the rendered message when the meta is gone, with the rule from its first word', () => {
    expect(requirementPlacementsRefusal(placementRefusal('PAIRS', { meta: false }))).toEqual({
      requirementId: null,
      reason: 'PAIRS',
    });
  });

  it('knows a refusal whose rule the gateway has no sentence for (ISOLATION) as this refusal, with no reason', () => {
    expect(requirementPlacementsRefusal(placementRefusal('ISOLATION'))).toEqual({ requirementId: REQUIREMENT_ID, reason: null });
  });

  it('is not fooled by the decided-plan trigger\'s TP409, another database error or a lookalike', () => {
    expect(requirementPlacementsRefusal(triggerRefusal())).toBeNull();
    expect(requirementPlacementsRefusal(placementRefusal('PAIRS', { code: 'TP409' }))).toBeNull();
    expect(requirementPlacementsRefusal(knownError('P2039'))).toBeNull();
    expect(requirementPlacementsRefusal(Object.assign(new Error('Code: `FP409`'), { code: 'P2039' }))).toBeNull();
    expect(requirementPlacementsRefusal(undefined)).toBeNull();
  });

  it('is left alone by the decided-plan reader, as that one is by this', () => {
    expect(decidedTimplanRefusal(placementRefusal('PAIRS'))).toBeNull();
    expect(requirementPlacementsRefusal(triggerRefusal())).toBeNull();
  });
});

describe('requirementPlacementsConflict', () => {
  it.each(['LENGTH', 'COUNT', 'WEEKS', 'PAIRS', 'BLOCK', 'POST', 'NO_TEACHER', 'TEACHER', 'TEACHER_LENGTH', 'TEACHER_PAIRS', 'TEACHER_COUNT'] as const)(
    'says %s in a sentence and puts the rule in params, where the filter forwards it',
    (reason) => {
      const conflict = requirementPlacementsConflict(reason);
      expect(conflict.getStatus()).toBe(409);
      const body = conflict.getResponse() as { message: string; code: string; params: unknown; reason: string };
      expect(body.code).toBe('REQUIREMENT_PLACEMENTS_DO_NOT_FIT');
      expect(body.params).toEqual({ reason });
      expect(body.reason).toBe(reason);
      expect(body.message.length).toBeGreaterThan(20);
    },
  );

  it('names the förläggning a change has to wait for by weekday, clock and weeks, and the row of a PUT by its index', () => {
    const named = requirementPlacementsConflict('TEACHER', {
      placement: { dayOfWeek: 2, start: '10:00', end: '11:00', recurrence: 'ODD_WEEKS' },
    }).getResponse() as { message: string; params: unknown };
    expect(named.params).toEqual({ reason: 'TEACHER', day: 2, start: '10:00', end: '11:00', weeks: 'ODD_WEEKS' });
    expect(named.message).toMatch(/^Förläggningen tisdag 10:00–11:00 måste ändras först\. /);
    const indexed = requirementPlacementsConflict('NO_TEACHER', { index: 3 }).getResponse() as { params: unknown };
    expect(indexed.params).toEqual({ reason: 'NO_TEACHER', index: 3 });
  });

  it('answers an unnamed rule with the code and a general sentence, no params', () => {
    const body = requirementPlacementsConflict(null).getResponse() as Record<string, unknown>;
    expect(body['code']).toBe('REQUIREMENT_PLACEMENTS_DO_NOT_FIT');
    expect(body['params']).toBeUndefined();
  });
});

describe('rethrowPrismaError and Förlagda poster', () => {
  const thrown = (error: unknown): unknown => {
    try {
      rethrowPrismaError(error);
    } catch (caught) {
      return caught;
    }
    return undefined;
  };

  it('turns the trigger\'s refusal into the 409 naming the rule, from whichever writer met it', () => {
    const conflict = thrown(placementRefusal('TEACHER_LENGTH')) as ConflictException;
    expect(conflict).toBeInstanceOf(ConflictException);
    // With the post DETAIL names, flat in params (review of #298, LÅG-8).
    expect((conflict.getResponse() as { params: unknown }).params).toEqual({ reason: 'TEACHER_LENGTH', requirementId: REQUIREMENT_ID });
    expect(conflict.getResponse()).toMatchObject({ code: 'REQUIREMENT_PLACEMENTS_DO_NOT_FIT' });
  });

  it('names no post when the refusal does not (no DETAIL id, the rendered message only): params carry the rule and no requirementId (review of #298, LÅG-4)', () => {
    const conflict = thrown(placementRefusal('PAIRS', { meta: false })) as ConflictException;
    const params = (conflict.getResponse() as { params: Record<string, unknown> }).params;
    expect(params).toEqual({ reason: 'PAIRS' });
    expect(params).not.toHaveProperty('requirementId');
    // And a rule the gateway has no sentence for, with no id, has no params at all.
    const isolation = thrown(placementRefusal('ISOLATION', { meta: false })) as ConflictException;
    expect((isolation.getResponse() as { params?: unknown }).params).toBeUndefined();
  });

  it('keeps the decided plan\'s TP409 a decided plan', () => {
    const conflict = thrown(triggerRefusal('Grundskolan 2024')) as ConflictException;
    expect(conflict.getResponse()).toMatchObject({ code: TIMPLAN_IS_DECIDED });
  });
});

/**
 * Administratör som lärare (Users.teaches, 20270212090000): the two triggers' own SQLSTATEs, as
 * @prisma/adapter-pg hands them over, in the three shapes provat in the adapter probe (ar-i): a model call
 * (P2039), $queryRaw / $executeRaw (P2010) and a failed COMMIT (the adapter's DriverAdapterError).
 */
describe('teachesRefusal', () => {
  const PERSON = '7d2f6a1c-3e8b-4d4f-85a9-c7e1d2b3a4c5';
  const YEAR = '0c1f4e5b-3a9f-4c21-8a53-0d7a8b7d1c11';
  const MESSAGES = {
    TE409: 'TEACHES_NEEDS_A_POST: en administratör som undervisar har en tjänst för ett läsår, skapa tjänsten först',
    TE410: 'A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS: en administratör som undervisar behåller sin sista tjänst, ta bort markeringen först',
  } as const;
  const DETAILS = { TE409: `userId=${PERSON}`, TE410: `userId=${PERSON} academicYearId=${YEAR}` } as const;

  /** A model call: P2039, the SQLSTATE under the cause. */
  const model = (state: 'TE409' | 'TE410', options: { meta?: boolean } = {}) =>
    new Prisma.PrismaClientKnownRequestError(`Database error. Code: \`${state}\`. Message: \`${MESSAGES[state]}\``, {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta:
        options.meta === false
          ? { modelName: 'User' }
          : {
              modelName: 'User',
              driverAdapterError: { cause: { originalCode: state, originalMessage: MESSAGES[state], kind: 'postgres', detail: DETAILS[state] } },
            },
    });
  /** $queryRaw / $executeRaw: P2010 ("Raw query failed"), the same cause. */
  const raw = (state: 'TE409' | 'TE410') =>
    new Prisma.PrismaClientKnownRequestError(`Raw query failed. Code: \`${state}\`. Message: \`${MESSAGES[state]}\``, {
      code: 'P2010',
      clientVersion: Prisma.prismaVersion.client,
      meta: { driverAdapterError: { cause: { originalCode: state, originalMessage: MESSAGES[state], kind: 'postgres', detail: DETAILS[state] } } },
    });
  /** A failed COMMIT: Prisma 7.10 rejects with the adapter's own error, the driver's fields under cause. */
  const atCommit = (state: 'TE409' | 'TE410') =>
    Object.assign(new Error('DriverAdapterError'), {
      name: 'DriverAdapterError',
      cause: { originalCode: state, originalMessage: MESSAGES[state], kind: 'postgres', detail: DETAILS[state] },
    });
  const answer = (error: unknown) => {
    try {
      rethrowPrismaError(error);
    } catch (thrown) {
      return thrown;
    }
    return undefined;
  };

  it.each([
    ['a model call (P2039)', model],
    ['a raw statement (P2010)', raw],
    ['a failed COMMIT', atCommit],
  ])('reads TE409 and TE410 as themselves from %s, with the person and the year', (_shape, make) => {
    expect(teachesRefusal(make('TE409'))).toEqual({ code: TEACHES_NEEDS_A_POST, userId: PERSON, academicYearId: null });
    expect(teachesRefusal(make('TE410'))).toEqual({ code: A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS, userId: PERSON, academicYearId: YEAR });
  });

  it('still reads the refusal from the rendered message when the cause is gone, with nobody named: a model call and a raw statement alike', () => {
    expect(teachesRefusal(model('TE409', { meta: false }))).toEqual({ code: TEACHES_NEEDS_A_POST, userId: null, academicYearId: null });
    expect(teachesRefusal(model('TE410', { meta: false }))).toEqual({ code: A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS, userId: null, academicYearId: null });
    // $executeRaw's P2010 renders the same "Code:" in its message ("Raw query failed. Code: `TE409`. Message: …").
    for (const [state, code] of [['TE409', TEACHES_NEEDS_A_POST], ['TE410', A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS]] as const) {
      const bare = new Prisma.PrismaClientKnownRequestError(`Raw query failed. Code: \`${state}\`. Message: \`${MESSAGES[state]}\``, {
        code: 'P2010',
        clientVersion: Prisma.prismaVersion.client,
        meta: { code: state, message: MESSAGES[state] },
      });
      expect(teachesRefusal(bare)).toEqual({ code, userId: null, academicYearId: null });
    }
  });

  it('reads the refusal from the cause first: a message that carries no "Code:" at all still names it, and who', () => {
    // The primary path (meta.driverAdapterError.cause.originalCode); the rendered message above is only the fallback, so a release
    // that words its message differently must not lose the refusal, and nothing in the test above would notice if this line went.
    for (const [state, code, who] of [
      ['TE409', TEACHES_NEEDS_A_POST, { userId: PERSON, academicYearId: null }],
      ['TE410', A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS, { userId: PERSON, academicYearId: YEAR }],
    ] as const) {
      for (const prismaCode of ['P2039', 'P2010']) {
        const worded = new Prisma.PrismaClientKnownRequestError('The adapter reported an error that the message does not number.', {
          code: prismaCode,
          clientVersion: Prisma.prismaVersion.client,
          meta: { driverAdapterError: { cause: { originalCode: state, originalMessage: MESSAGES[state], kind: 'postgres', detail: DETAILS[state] } } },
        });
        expect(teachesRefusal(worded)).toEqual({ code, ...who });
      }
    }
  });

  it.each([
    ['a model call (P2039)', model],
    ['a raw statement (P2010)', raw],
    ['a failed COMMIT', atCommit],
  ])('is a 409 with its own code and flat params through rethrowPrismaError, from %s: never a 500', (_shape, make) => {
    for (const [state, code, params] of [
      ['TE409', TEACHES_NEEDS_A_POST, { userId: PERSON }],
      ['TE410', A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS, { userId: PERSON, academicYearId: YEAR }],
    ] as const) {
      const thrown = answer(make(state));
      expect(thrown).toBeInstanceOf(ConflictException);
      const body = (thrown as ConflictException).getResponse() as { code: string; message: string; params: Record<string, unknown> };
      expect(body.code).toBe(code);
      expect(body.params).toEqual(params);
      // Flat scalars only: a nested value would never reach the client.
      for (const value of Object.values(body.params)) expect(typeof value).toBe('string');
      expect(body.message).toMatch(/markera|markeringen/);
    }
  });

  it('names nobody in the 409 when the refusal did not say who', () => {
    const body = (teachesRefusalException({ code: TEACHES_NEEDS_A_POST, userId: null, academicYearId: null }).getResponse() as Record<string, unknown>);
    expect(body).not.toHaveProperty('params');
  });

  it('is not any other refusal: another trigger’s code, a lock timeout and a plain error are left as they came', () => {
    expect(teachesRefusal(driverError('AR403', 'x'))).toBeNull();
    expect(teachesRefusal(driverError('TE400', 'x'))).toBeNull();
    expect(teachesRefusal(commitError('55P03', 'postgres'))).toBeNull();
    expect(teachesRefusal(new Error('Code: `TE409`'))).toBeNull();
    expect(teachesRefusal(knownError('P2025'))).toBeNull();
    const timeout = commitError('55P03', 'postgres');
    expect(answer(timeout)).toBe(timeout);
  });

  // The two refusals and a deadlock arrive the same three ways, and only the deadlock is a "try again".
  it('keeps a deadlock a write conflict in the three shapes the refusals use, and the refusals no write conflict', () => {
    for (const code of ['40P01', '40001']) {
      for (const error of [driverError(code, 'deadlock detected'), commitError(code, 'TransactionWriteConflict'), knownError('P2034')]) {
        expect((answer(error) as ConflictException).getResponse()).toMatchObject({ code: WRITE_CONFLICT });
      }
    }
    expect((answer(model('TE410')) as ConflictException).getResponse()).not.toMatchObject({ code: WRITE_CONFLICT });
  });
});

/**
 * Förlagda block's triggers (migration 20270218090000) as @prisma/adapter-pg hands them over: SQLSTATE BP409, the rule as the
 * message's first word, DETAIL `blockId=<uuid> reason=<RULE>`.
 */
const BLOCK_ID = '7d2f6c9a-1b44-4f0e-9c58-3a1e5d0b2e77';
const blockPlacementError = (
  reason: string,
  options: { meta?: boolean; code?: string } = {},
): Prisma.PrismaClientKnownRequestError => {
  const code = options.code ?? 'BP409';
  const message = `${reason}: en förlagd lektion har en längd som blockets poster inte har`;
  return new Prisma.PrismaClientKnownRequestError(
    `\nInvalid \`tx.teachingBlockPlacement.createMany()\` invocation:\n\nDatabase error. Code: \`${code}\`. Message: \`${message}\``,
    {
      code: 'P2039',
      clientVersion: Prisma.prismaVersion.client,
      meta:
        options.meta === false
          ? { modelName: 'TeachingBlockPlacement' }
          : {
              modelName: 'TeachingBlockPlacement',
              driverAdapterError: {
                name: 'DriverAdapterError',
                cause: { originalCode: code, originalMessage: message, kind: 'postgres', detail: `blockId=${BLOCK_ID} reason=${reason}` },
              },
            },
    },
  );
};

describe('blockPlacementsRefusal', () => {
  it.each(['FOLLOWER', 'EMPTY', 'SHARES', 'LENGTH', 'WEEKS', 'COUNT', 'MEMBER'])('reads %s and the block off the driver cause', (reason) => {
    expect(blockPlacementsRefusal(blockPlacementError(reason))).toEqual({ blockId: BLOCK_ID, reason });
  });

  it('reads the rule off the rendered message when the meta is gone, with no block', () => {
    expect(blockPlacementsRefusal(blockPlacementError('COUNT', { meta: false }))).toEqual({ blockId: null, reason: 'COUNT' });
  });

  it('knows a refusal whose rule the gateway has no sentence for (ISOLATION) as this refusal, with no reason', () => {
    expect(blockPlacementsRefusal(blockPlacementError('ISOLATION'))).toEqual({ blockId: BLOCK_ID, reason: null });
  });

  it('reads the raw adapter error a failed COMMIT would be', () => {
    const atCommit = Object.assign(new Error('LENGTH'), {
      name: 'DriverAdapterError',
      cause: { originalCode: 'BP409', originalMessage: 'LENGTH: x', kind: 'postgres', detail: `blockId=${BLOCK_ID} reason=LENGTH` },
    });
    expect(blockPlacementsRefusal(atCommit)).toEqual({ blockId: BLOCK_ID, reason: 'LENGTH' });
  });

  it('is not fooled by the post\'s FP409, the decided plan\'s TP409, another database error or a lookalike', () => {
    expect(blockPlacementsRefusal(blockPlacementError('LENGTH', { code: 'FP409' }))).toBeNull();
    expect(blockPlacementsRefusal(blockPlacementError('LENGTH', { code: 'TP409' }))).toBeNull();
    expect(blockPlacementsRefusal(knownError('P2039'))).toBeNull();
    expect(blockPlacementsRefusal(Object.assign(new Error('Code: `BP409`'), { code: 'P2039' }))).toBeNull();
    expect(blockPlacementsRefusal(undefined)).toBeNull();
  });

  it('is left alone by the post\'s reader, as that one is by this', () => {
    expect(requirementPlacementsRefusal(blockPlacementError('LENGTH'))).toBeNull();
    expect(blockPlacementsRefusal(placementRefusal('LENGTH'))).toBeNull();
    expect(decidedTimplanRefusal(blockPlacementError('LENGTH'))).toBeNull();
  });
});

describe('blockPlacementsConflict', () => {
  it.each(['FOLLOWER', 'EMPTY', 'SHARES', 'LENGTH', 'WEEKS', 'COUNT', 'MEMBER'] as const)(
    'says %s in a sentence and puts the rule in params, where the filter forwards it',
    (reason) => {
      const conflict = blockPlacementsConflict(reason, { index: 2, blockId: BLOCK_ID });
      expect(conflict.getStatus()).toBe(409);
      const body = conflict.getResponse() as { message: string; code: string; reason: string; params: Record<string, unknown> };
      expect(body.code).toBe('BLOCK_PLACEMENTS_DO_NOT_FIT');
      expect(body.reason).toBe(reason);
      expect(body.params).toEqual({ reason, index: 2, blockId: BLOCK_ID });
      expect(body.message.length).toBeGreaterThan(20);
    },
  );

  it('answers a reason it has no sentence for with the plain one and no params', () => {
    const body = blockPlacementsConflict(null).getResponse() as { code: string; params?: unknown };
    expect(body.code).toBe('BLOCK_PLACEMENTS_DO_NOT_FIT');
    expect(body.params).toBeUndefined();
  });

  it('is what rethrowPrismaError makes of the trigger\'s refusal, naming the block, and the post\'s refusal stays the post\'s', () => {
    try {
      rethrowPrismaError(blockPlacementError('COUNT'));
      throw new Error('did not throw');
    } catch (error) {
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'BLOCK_PLACEMENTS_DO_NOT_FIT',
        params: { reason: 'COUNT', blockId: BLOCK_ID },
      });
    }
    try {
      rethrowPrismaError(placementRefusal('COUNT'));
      throw new Error('did not throw');
    } catch (error) {
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'REQUIREMENT_PLACEMENTS_DO_NOT_FIT' });
    }
  });
});

describe('classHalfConflict', () => {
  it('says that a half class must be in the same school year as its class, as the web says it (g452 L-6)', () => {
    const conflict = classHalfConflict('HALF_IN_OTHER_YEAR');
    expect(conflict.getResponse()).toMatchObject({ code: 'HALF_IN_OTHER_YEAR', message: 'En halvklass måste ligga i samma läsår som sin klass.' });
  });
});

/**
 * Every CHECK of NAMED_CHECKS is held by a code of its own, chosen by hand by what the bound says (K2d): a client and a test can name the refusal
 * without its words, and renaming a constraint does not rename what a client holds.
 */
describe('rethrowPrismaError and the codes of the named CHECKs', () => {
  const PINNED: ReadonlyArray<readonly [string, string]> = [
    ['LocalTimplans_name_is_sane', 'LOCAL_TIMPLAN_NAME_INVALID'],
    ['LocalTimplans_planningWeeks_is_sane', 'PLANNING_WEEKS_OUT_OF_RANGE'],
    ['LocalTimplans_decisionNote_is_sane', 'TIMPLAN_DECISION_NOTE_INVALID'],
    ['LocalTimplans_gradeSpan_is_a_pair', 'LOCAL_TIMPLAN_GRADE_SPAN_HALF'],
    ['LocalTimplans_gradeSpan_is_sane', 'LOCAL_TIMPLAN_GRADE_SPAN_INVALID'],
    ['LocalTimplanEntries_gradeLevel_is_sane', 'TIMPLAN_ENTRY_GRADE_OUT_OF_RANGE'],
    ['LocalTimplanEntries_minutesPerWeek_is_sane', 'TIMPLAN_ENTRY_MINUTES_OUT_OF_RANGE'],
    ['LocalTimplanEntries_note_is_sane', 'TIMPLAN_ENTRY_NOTE_TOO_LONG'],
    ['AcademicYearTimplans_gradeLevel_is_sane', 'YEAR_TIMPLAN_GRADE_OUT_OF_RANGE'],
    ['AbsenceWatchLimits_a_kind_has_its_figures', 'ABSENCE_WATCH_FIGURES'],
    ['ReportingSettings_open_after_days_is_sane', 'OPEN_AFTER_DAYS_OUT_OF_RANGE'],
    ['AcademicYears_tioarig_from_2028', 'TIOARIG_YEAR_TOO_EARLY'],
    ['TeachingRequirements_teacher_load_percent_is_sane', 'TEACHER_LOAD_PERCENT_OUT_OF_RANGE'],
    ['TeachingRequirements_co_teacher_load_percent_is_sane', 'CO_TEACHER_LOAD_PERCENT_OUT_OF_RANGE'],
    ['TeacherEmployments_firstTeacherPercent_check', 'FIRST_TEACHER_PERCENT_OUT_OF_RANGE'],
    ['TeacherEmployments_lecturerPercent_check', 'LECTURER_PERCENT_OUT_OF_RANGE'],
    ['TeacherEmployments_career_share_check', 'CAREER_SHARE_TOTAL'],
    ['TeacherEmployments_maxTeachingDaysPerWeek_check', 'TEACHING_DAYS_OUT_OF_RANGE'],
    ['TeacherEmployments_maxConsecutiveTeachingMinutes_check', 'CONSECUTIVE_LIMIT_OUT_OF_RANGE'],
    ['TeacherEmployments_consecutiveBreakMinutes_check', 'CONSECUTIVE_BREAK_OUT_OF_RANGE'],
    ['TeacherEmployments_consecutive_is_a_pair_check', 'CONSECUTIVE_RULE_HALF'],
    ['TeacherEmployments_payrollNumber_check', 'PAYROLL_NUMBER_INVALID'],
    ['TeacherWorkRules_maxTeachingMinutesPerDay_check', 'DAY_CEILING_OUT_OF_RANGE'],
    ['TeacherWorkRules_preferredFreeDayOfWeek_check', 'FREE_DAY_OUT_OF_RANGE'],
    ['TeacherDuties_label_is_sane', 'DUTY_LABEL_INVALID'],
    ['TeacherDuties_minutesPerWeek_is_sane', 'DUTY_MINUTES_OUT_OF_RANGE'],
    ['TeacherDuties_note_is_sane', 'DUTY_NOTE_TOO_LONG'],
    ['TimplanCredits_minutes_is_sane', 'CREDIT_MINUTES_OUT_OF_RANGE'],
    ['TimplanCredits_grade_span_is_whole', 'CREDIT_GRADE_SPAN_HALF'],
    ['TimplanCredits_grade_span_is_ordered', 'CREDIT_GRADE_SPAN_INVALID'],
    ['TimplanCredits_scope_is_one', 'CREDIT_SCOPE_BOTH'],
    ['TimplanCredits_name_is_sane', 'CREDIT_NAME_INVALID'],
    ['TimplanCredits_note_is_sane', 'CREDIT_NOTE_INVALID'],
    ['TeachingBlocks_name_is_sane', 'TEACHING_BLOCK_NAME_INVALID'],
    ['SupervisionAreas_name_named', 'SUPERVISION_AREA_NAME_INVALID'],
    ['SupervisionAreas_grade_span', 'SUPERVISION_GRADE_SPAN_INVALID'],
    ['SupervisionAreas_guards_range', 'SUPERVISION_GUARDS_OUT_OF_RANGE'],
    ['SupervisionShifts_day_is_iso', 'SUPERVISION_DAY_INVALID'],
    ['SupervisionShifts_window_is_ordered', 'SUPERVISION_WINDOW_REVERSED'],
    ['SupervisionShifts_within_the_day', 'SUPERVISION_OUT_OF_DAY'],
    ['SupervisionShifts_whole_minutes', 'SUPERVISION_SHIFT_NOT_WHOLE_MINUTES'],
    ['SupervisionShifts_dates_are_ordered', 'SUPERVISION_DATES_REVERSED'],
    ['SupervisionShifts_dates_on_the_weekday', 'SUPERVISION_DATES_OFF_WEEKDAY'],
    ['SupervisionShifts_note_is_short', 'SUPERVISION_NOTE_TOO_LONG'],
    ['StudentGroups_only_a_teaching_group_replaces', 'REPLACES_SUBJECT_NOT_TEACHING_GROUP'],
    ['TeachingRequirements_lesson_lengths_are_canonical', 'LESSON_LENGTHS_NOT_CANONICAL'],
    ['ImportMappingTemplates_placements_check', 'MAPPING_TEMPLATE_TOO_LARGE'],
    ['ImportMappingTemplates_name_check', 'MAPPING_TEMPLATE_NAME_INVALID'],
    ['ImportMappingTemplates_headerRow_check', 'MAPPING_TEMPLATE_HEADER_ROW_INVALID'],
    ['ImportMappingTemplates_kind_check', 'MAPPING_TEMPLATE_KIND_UNKNOWN'],
  ];

  it('holds every row of the table, and no other', () => {
    expect(PINNED.map(([constraint]) => constraint).sort()).toEqual(Object.keys(NAMED_CHECKS).sort());
  });

  it('gives no two CHECKs one code', () => {
    const codes = PINNED.map(([, code]) => code);
    expect(codes.filter((code, at) => codes.indexOf(code) !== at)).toEqual([]);
  });

  it.each(PINNED)('answers %s with a 400 of its sentence and %s', (constraint, code) => {
    let thrown: unknown;
    try {
      rethrowPrismaError(driverError('23514', `new row for relation "X" violates check constraint "${constraint}"`));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).getResponse()).toEqual({ message: NAMED_CHECKS[constraint]!.message, code });
  });
});
