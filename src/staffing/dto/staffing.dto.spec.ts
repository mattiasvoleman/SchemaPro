// `@Type(() => …)` on the qualification items reads design-time metadata;
// without this the module cannot even be loaded.
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpsertStaffingPolicyDto } from './staffing-policy.dto';
import { UpsertTeacherEmploymentDto } from './teacher-employment.dto';
import { ReplaceTeacherQualificationsDto } from './teacher-qualification.dto';
import { CreateTeacherDutyDto, UpdateTeacherDutyDto } from './teacher-duty.dto';

const SUBJECT_ID = '99999999-9999-4999-8999-999999999999';

/** The properties that failed validation, nested ones as `items.N.field`. */
const failing = async (
  cls: new () => object,
  body: object,
): Promise<string[]> => {
  const errors = await validate(plainToInstance(cls, body));
  const flatten = (
    list: { property: string; children?: unknown[]; constraints?: unknown }[],
    prefix: string,
  ): string[] =>
    list.flatMap((error) => {
      const name = `${prefix}${error.property}`;
      const nested = (error.children ?? []) as typeof list;
      return nested.length > 0 && !error.constraints
        ? flatten(nested, `${name}.`)
        : [name];
    });
  return flatten(errors as never, '');
};

const messagesOf = async (cls: new () => object, body: object): Promise<string> =>
  JSON.stringify(await validate(plainToInstance(cls, body)));

describe('UpsertStaffingPolicyDto mirrors the table CHECKs, bound for bound', () => {
  it('accepts an empty body — every field has a default except the riktmärke', async () => {
    await expect(failing(UpsertStaffingPolicyDto, {})).resolves.toEqual([]);
  });

  it('accepts the Bilaga M frame and the municipal riktmärke', async () => {
    await expect(
      failing(UpsertStaffingPolicyDto, {
        fullTimeTeachingMinutesPerWeek: 1080,
        fullTimeRegulatedHoursPerYear: 1360,
        fullTimeAnnualHours: 1767,
        workDaysPerYear: 194,
        semesterHoursPerWeek: 40.0,
        qualificationMode: 'WARN',
        overAllocationMode: 'REFUSE',
        overAllocationTolerancePercent: 10,
        loadModel: 'MINUTES',
      }),
    ).resolves.toEqual([]);
  });

  it('reads a null riktmärke as no comparison', async () => {
    await expect(
      failing(UpsertStaffingPolicyDto, { fullTimeTeachingMinutesPerWeek: null }),
    ).resolves.toEqual([]);
  });

  it.each([
    ['fullTimeTeachingMinutesPerWeek', 1, 2400],
    ['fullTimeRegulatedHoursPerYear', 1, 2500],
    ['fullTimeAnnualHours', 1, 2500],
    ['workDaysPerYear', 1, 260],
    ['overAllocationTolerancePercent', 0, 50],
  ] as const)('%s accepts %i..%i and refuses the numbers next to them', async (field, min, max) => {
    await expect(failing(UpsertStaffingPolicyDto, { [field]: min })).resolves.toEqual([]);
    await expect(failing(UpsertStaffingPolicyDto, { [field]: max })).resolves.toEqual([]);
    await expect(failing(UpsertStaffingPolicyDto, { [field]: min - 1 })).resolves.toEqual([field]);
    await expect(failing(UpsertStaffingPolicyDto, { [field]: max + 1 })).resolves.toEqual([field]);
    await expect(failing(UpsertStaffingPolicyDto, { [field]: min + 0.5 })).resolves.toEqual([field]);
  });

  it('holds semesterHoursPerWeek to (0, 60] with one decimal', async () => {
    await expect(failing(UpsertStaffingPolicyDto, { semesterHoursPerWeek: 0.1 })).resolves.toEqual([]);
    await expect(failing(UpsertStaffingPolicyDto, { semesterHoursPerWeek: 60 })).resolves.toEqual([]);
    await expect(failing(UpsertStaffingPolicyDto, { semesterHoursPerWeek: 0 })).resolves.toEqual([
      'semesterHoursPerWeek',
    ]);
    await expect(failing(UpsertStaffingPolicyDto, { semesterHoursPerWeek: 60.1 })).resolves.toEqual([
      'semesterHoursPerWeek',
    ]);
    await expect(failing(UpsertStaffingPolicyDto, { semesterHoursPerWeek: 37.75 })).resolves.toEqual([
      'semesterHoursPerWeek',
    ]);
  });

  it('refuses a mode that is not one of the three, and a model that is not one of the two', async () => {
    await expect(failing(UpsertStaffingPolicyDto, { qualificationMode: 'VARNA' })).resolves.toEqual([
      'qualificationMode',
    ]);
    await expect(failing(UpsertStaffingPolicyDto, { overAllocationMode: 'ON' })).resolves.toEqual([
      'overAllocationMode',
    ]);
    await expect(failing(UpsertStaffingPolicyDto, { loadModel: 'HOURS' })).resolves.toEqual([
      'loadModel',
    ]);
  });

  it('takes ALLOW or REFUSE for generation without teachers, and nothing in between', async () => {
    await expect(failing(UpsertStaffingPolicyDto, { unstaffedGeneration: 'ALLOW' })).resolves.toEqual([]);
    await expect(failing(UpsertStaffingPolicyDto, { unstaffedGeneration: 'REFUSE' })).resolves.toEqual([]);
    // WARN is a check mode, not a generation mode.
    await expect(failing(UpsertStaffingPolicyDto, { unstaffedGeneration: 'WARN' })).resolves.toEqual([
      'unstaffedGeneration',
    ]);
  });

  it('takes the integrations switch as a boolean, and nothing else', async () => {
    await expect(failing(UpsertStaffingPolicyDto, { shareEmploymentWithIntegrations: true })).resolves.toEqual([]);
    await expect(failing(UpsertStaffingPolicyDto, { shareEmploymentWithIntegrations: false })).resolves.toEqual([]);
    await expect(failing(UpsertStaffingPolicyDto, { shareEmploymentWithIntegrations: 'ja' })).resolves.toEqual([
      'shareEmploymentWithIntegrations',
    ]);
  });

  it('says why in Swedish, because an admin reads these in the settings card', async () => {
    await expect(
      messagesOf(UpsertStaffingPolicyDto, { fullTimeTeachingMinutesPerWeek: 2401 }),
    ).resolves.toContain('40 timmar');
  });
});

describe('UpsertTeacherEmploymentDto mirrors the table CHECKs, bound for bound', () => {
  it('accepts a full-time post with nothing else said', async () => {
    await expect(
      failing(UpsertTeacherEmploymentDto, { employmentPercent: 100 }),
    ).resolves.toEqual([]);
  });

  it('accepts three decimals and refuses a fourth', async () => {
    await expect(
      failing(UpsertTeacherEmploymentDto, { employmentPercent: 66.667, reductionPercent: 16.667 }),
    ).resolves.toEqual([]);
    await expect(
      failing(UpsertTeacherEmploymentDto, { employmentPercent: 66.6667 }),
    ).resolves.toEqual(['employmentPercent']);
  });

  it('refuses 0 % and over 100 %, and requires the percentage at all', async () => {
    await expect(failing(UpsertTeacherEmploymentDto, { employmentPercent: 0 })).resolves.toEqual([
      'employmentPercent',
    ]);
    await expect(failing(UpsertTeacherEmploymentDto, { employmentPercent: 100.001 })).resolves.toEqual([
      'employmentPercent',
    ]);
    await expect(failing(UpsertTeacherEmploymentDto, {})).resolves.toEqual(['employmentPercent']);
    await expect(failing(UpsertTeacherEmploymentDto, { employmentPercent: '80' })).resolves.toEqual([
      'employmentPercent',
    ]);
  });

  it('holds the nedsättning to [0, 100] here; inside the post is the service’s rule', async () => {
    await expect(
      failing(UpsertTeacherEmploymentDto, { employmentPercent: 80, reductionPercent: 0 }),
    ).resolves.toEqual([]);
    await expect(
      failing(UpsertTeacherEmploymentDto, { employmentPercent: 80, reductionPercent: -0.001 }),
    ).resolves.toEqual(['reductionPercent']);
    // 90 > 80 passes the DTO on purpose: the cross-field refusal names both
    // numbers, and lives where it can see both.
    await expect(
      failing(UpsertTeacherEmploymentDto, { employmentPercent: 80, reductionPercent: 90 }),
    ).resolves.toEqual([]);
  });

  it('holds the own riktmärke to 0..2400 and the signature to 1..8 visible characters', async () => {
    const base = { employmentPercent: 100 };
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, teachingTargetMinutesPerWeek: 0 }),
    ).resolves.toEqual([]);
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, teachingTargetMinutesPerWeek: 2401 }),
    ).resolves.toEqual(['teachingTargetMinutesPerWeek']);
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, teachingTargetMinutesPerWeek: null }),
    ).resolves.toEqual([]);
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, signature: 'ÅÄÖÅÄÖÅÄ' }),
    ).resolves.toEqual([]);
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, signature: 'ABCDEFGHI' }),
    ).resolves.toEqual(['signature']);
    await expect(failing(UpsertTeacherEmploymentDto, { ...base, signature: '' })).resolves.toEqual([
      'signature',
    ]);
    await expect(failing(UpsertTeacherEmploymentDto, { ...base, signature: '   ' })).resolves.toEqual([
      'signature',
    ]);
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, signature: null, note: null }),
    ).resolves.toEqual([]);
  });

  it('refuses a NUL in the note and in the signature: PostgreSQL text cannot hold one (22021), and it reached the caller as a 500 (the review of #410, U-1)', async () => {
    const base = { employmentPercent: 100 };
    await expect(failing(UpsertTeacherEmploymentDto, { ...base, note: 'a\u0000b' })).resolves.toEqual(['note']);
    await expect(failing(UpsertTeacherEmploymentDto, { ...base, signature: 'A\u0000B' })).resolves.toEqual(['signature']);
    // A note's own line breaks and tabs are not the refusal's business, and a signature of the same length without the NUL passes.
    await expect(failing(UpsertTeacherEmploymentDto, { ...base, note: 'rad ett\nrad två\tsist' })).resolves.toEqual([]);
    await expect(failing(UpsertTeacherEmploymentDto, { ...base, signature: 'AB' })).resolves.toEqual([]);
    // The field's own sentence, the way the scope assessment's note says it.
    expect(await messagesOf(UpsertTeacherEmploymentDto, { ...base, note: 'a\u0000b' })).toContain('Anteckningen kan inte innehålla nolltecken (U+0000).');
    expect(await messagesOf(UpsertTeacherEmploymentDto, { ...base, signature: 'A\u0000B' })).toContain('Signaturen kan inte innehålla nolltecken (U+0000).');
  });

  it('caps the note at 500 characters and refuses an unknown contract kind', async () => {
    const base = { employmentPercent: 100 };
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, note: 'x'.repeat(500) }),
    ).resolves.toEqual([]);
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, note: 'x'.repeat(501) }),
    ).resolves.toEqual(['note']);
    await expect(
      failing(UpsertTeacherEmploymentDto, { ...base, contractKind: 'TIMLÄRARE' }),
    ).resolves.toEqual(['contractKind']);
  });

  it('holds deltid in days to the CHECK, 1..6 whole days, null as no limit and absent as stored (20261123090000)', async () => {
    const base = { employmentPercent: 80 };
    for (const days of [1, 6, null]) {
      await expect(failing(UpsertTeacherEmploymentDto, { ...base, maxTeachingDaysPerWeek: days })).resolves.toEqual([]);
    }
    for (const days of [0, 7, 4.5, '4']) {
      await expect(failing(UpsertTeacherEmploymentDto, { ...base, maxTeachingDaysPerWeek: days })).resolves.toEqual([
        'maxTeachingDaysPerWeek',
      ]);
    }
    await expect(messagesOf(UpsertTeacherEmploymentDto, { ...base, maxTeachingDaysPerWeek: 7 })).resolves.toContain(
      'högst 6',
    );
  });

  describe('the limit on teaching in a row mirrors the table CHECKs and stretch.ts, bound for bound (20261218090000)', () => {
    const base = { employmentPercent: 80 };
    const stretch = (limit: unknown, pause: unknown = undefined) => ({
      ...base,
      ...(limit === undefined ? {} : { maxConsecutiveTeachingMinutes: limit }),
      ...(pause === undefined ? {} : { consecutiveBreakMinutes: pause }),
    });

    it('accepts the ends of both ranges, null as no limit, and absent as stored', async () => {
      await expect(failing(UpsertTeacherEmploymentDto, stretch(30, 5))).resolves.toEqual([]);
      await expect(failing(UpsertTeacherEmploymentDto, stretch(480, 120))).resolves.toEqual([]);
      await expect(failing(UpsertTeacherEmploymentDto, stretch(null, null))).resolves.toEqual([]);
      await expect(failing(UpsertTeacherEmploymentDto, base)).resolves.toEqual([]);
    });

    it('refuses a limit under half an hour and one over eight hours, at the number next to each bound', async () => {
      await expect(failing(UpsertTeacherEmploymentDto, stretch(25))).resolves.toEqual(['maxConsecutiveTeachingMinutes']);
      await expect(failing(UpsertTeacherEmploymentDto, stretch(485))).resolves.toEqual(['maxConsecutiveTeachingMinutes']);
      await expect(messagesOf(UpsertTeacherEmploymentDto, stretch(485))).resolves.toContain('högst 480 minuter');
    });

    it('refuses a pause that is no pause and one that is a long recess, at the number next to each bound', async () => {
      await expect(failing(UpsertTeacherEmploymentDto, stretch(undefined, 0))).resolves.toEqual(['consecutiveBreakMinutes']);
      await expect(failing(UpsertTeacherEmploymentDto, stretch(undefined, 125))).resolves.toEqual(['consecutiveBreakMinutes']);
      await expect(messagesOf(UpsertTeacherEmploymentDto, stretch(undefined, 0))).resolves.toContain('lägst 5 minuter');
    });

    it('refuses either off the five-minute grid, and one that is not whole minutes', async () => {
      await expect(failing(UpsertTeacherEmploymentDto, stretch(182))).resolves.toEqual(['maxConsecutiveTeachingMinutes']);
      await expect(failing(UpsertTeacherEmploymentDto, stretch('180'))).resolves.toEqual(['maxConsecutiveTeachingMinutes']);
      await expect(failing(UpsertTeacherEmploymentDto, stretch(undefined, 17))).resolves.toEqual(['consecutiveBreakMinutes']);
      await expect(failing(UpsertTeacherEmploymentDto, stretch(undefined, 12.5))).resolves.toEqual(['consecutiveBreakMinutes']);
    });
  });

  it('says why in Swedish, because an admin reads these in the drawer', async () => {
    await expect(
      messagesOf(UpsertTeacherEmploymentDto, { employmentPercent: 110 }),
    ).resolves.toContain('över 100 %');
  });
});

describe('ReplaceTeacherQualificationsDto', () => {
  const item = (overrides: Record<string, unknown> = {}) => ({
    subjectId: SUBJECT_ID,
    minGradeLevel: 7,
    maxGradeLevel: 9,
    kind: 'LEGITIMATION',
    ...overrides,
  });

  it('accepts an empty list, and a list of plain items', async () => {
    await expect(failing(ReplaceTeacherQualificationsDto, { items: [] })).resolves.toEqual([]);
    await expect(
      failing(ReplaceTeacherQualificationsDto, {
        items: [item(), item({ kind: 'BEHORIG', validFrom: '2026-08-01', validTo: '2027-06-30' })],
      }),
    ).resolves.toEqual([]);
  });

  it('requires the list itself', async () => {
    await expect(failing(ReplaceTeacherQualificationsDto, {})).resolves.toEqual(['items']);
  });

  it('requires a kind — none is presumed', async () => {
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item({ kind: undefined })] }),
    ).resolves.toEqual(['items.0.kind']);
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item({ kind: 'LEGITIMERAD' })] }),
    ).resolves.toEqual(['items.0.kind']);
  });

  it('holds both grades to 0..12', async () => {
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item({ minGradeLevel: 0, maxGradeLevel: 12 })] }),
    ).resolves.toEqual([]);
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item({ minGradeLevel: -1 })] }),
    ).resolves.toEqual(['items.0.minGradeLevel']);
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item({ maxGradeLevel: 13 })] }),
    ).resolves.toEqual(['items.0.maxGradeLevel']);
    // Reversed spans pass the DTO: the service names the two numbers.
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item({ minGradeLevel: 9, maxGradeLevel: 7 })] }),
    ).resolves.toEqual([]);
  });

  it('refuses a date that is shaped right but does not exist', async () => {
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item({ validTo: '2027-02-30' })] }),
    ).resolves.toEqual(['items.0.validTo']);
  });

  it('refuses a subject that is not a uuid, naming the row', async () => {
    await expect(
      failing(ReplaceTeacherQualificationsDto, { items: [item(), item({ subjectId: 'MA' })] }),
    ).resolves.toEqual(['items.1.subjectId']);
  });
});

describe('CreateTeacherDutyDto and UpdateTeacherDutyDto mirror the TeacherDuties CHECKs', () => {
  const USER_ID = '22222222-2222-4222-8222-222222222222';
  const YEAR_ID = '44444444-4444-4444-8444-444444444444';
  const base = { userId: USER_ID, academicYearId: YEAR_ID, kind: 'MENTORSKAP', label: 'Mentor 7B', minutesPerWeek: 60 };

  it('accepts an uppdrag with a weekly slot, a class and a note', async () => {
    await expect(
      failing(CreateTeacherDutyDto, {
        ...base,
        countsAsTeaching: true,
        studentGroupId: SUBJECT_ID,
        subjectId: null,
        blockedSlot: { dayOfWeek: 2, startTime: '10:00', endTime: '10:20' },
        note: 'Halva tiden med 7A',
      }),
    ).resolves.toEqual([]);
  });

  it.each([
    ['minutesPerWeek', 0],
    ['minutesPerWeek', 2401],
    ['minutesPerWeek', 30.5],
    ['label', ''],
    ['label', '   '],
    ['label', 'x'.repeat(81)],
    ['note', 'x'.repeat(501)],
    ['kind', 'KAFFEKOKARE'],
    ['countsAsTeaching', 'ja'],
    ['countsAsTeaching', null],
  ] as const)('refuses %s = %j', async (field, value) => {
    await expect(failing(CreateTeacherDutyDto, { ...base, [field]: value })).resolves.toEqual([field]);
  });

  it('accepts the edges the CHECKs allow: 1 and 2400 minutes, 80 and 500 characters', async () => {
    await expect(
      failing(CreateTeacherDutyDto, { ...base, minutesPerWeek: 1, label: 'x'.repeat(80), note: 'x'.repeat(500) }),
    ).resolves.toEqual([]);
    await expect(failing(CreateTeacherDutyDto, { ...base, minutesPerWeek: 2400 })).resolves.toEqual([]);
  });

  it('counts the label in code points, as char_length does', async () => {
    // 80 "a" + U+FE0F is 160 code points; MaxLength would have passed it.
    await expect(
      failing(CreateTeacherDutyDto, { ...base, label: 'a\uFE0F'.repeat(80) }),
    ).resolves.toEqual(['label']);
  });

  it('checks the slot’s shape, nested', async () => {
    await expect(
      failing(CreateTeacherDutyDto, { ...base, blockedSlot: { dayOfWeek: 8, startTime: '10', endTime: '10:20' } }),
    ).resolves.toEqual(['blockedSlot.dayOfWeek', 'blockedSlot.startTime']);
    await expect(failing(CreateTeacherDutyDto, { ...base, blockedSlot: {} })).resolves.toEqual(['blockedSlot']);
  });

  it('takes no constraint id and no other person in a PATCH', async () => {
    const errors = await validate(
      plainToInstance(UpdateTeacherDutyDto, { blockedConstraintId: SUBJECT_ID, userId: USER_ID }),
      { whitelist: true, forbidNonWhitelisted: true },
    );
    expect(errors.map((error) => error.property).sort()).toEqual(['blockedConstraintId', 'userId']);
  });

  it('reads null on a PATCH as "remove" for the slot, and refuses it on the NOT NULL fields', async () => {
    await expect(
      failing(UpdateTeacherDutyDto, { blockedSlot: null, subjectId: null, studentGroupId: null, note: null }),
    ).resolves.toEqual([]);
    await expect(
      failing(UpdateTeacherDutyDto, { kind: null, label: null, minutesPerWeek: null, countsAsTeaching: null }),
    ).resolves.toEqual(['kind', 'label', 'minutesPerWeek', 'countsAsTeaching']);
    await expect(failing(UpdateTeacherDutyDto, {})).resolves.toEqual([]);
  });

  it('takes several times as `slots`, each checked nested and named by its place, at most fifteen', async () => {
    const time = (dayOfWeek: number) => ({ dayOfWeek, startTime: '10:00', endTime: '10:20' });
    await expect(failing(CreateTeacherDutyDto, { ...base, slots: [time(1), time(3), time(5)] })).resolves.toEqual([]);
    await expect(failing(CreateTeacherDutyDto, { ...base, slots: [] })).resolves.toEqual([]);
    await expect(
      failing(CreateTeacherDutyDto, { ...base, slots: [time(1), { dayOfWeek: 0, startTime: '10:00', endTime: '1020' }] }),
    ).resolves.toEqual(['slots.1.dayOfWeek', 'slots.1.endTime']);
    await expect(failing(CreateTeacherDutyDto, { ...base, slots: time(1) })).resolves.toEqual(['slots']);
    await expect(
      failing(CreateTeacherDutyDto, { ...base, slots: Array.from({ length: 16 }, (_, index) => time((index % 5) + 1)) }),
    ).resolves.toEqual(['slots']);
    await expect(
      failing(UpdateTeacherDutyDto, { slots: Array.from({ length: 15 }, (_, index) => time((index % 5) + 1)) }),
    ).resolves.toEqual([]);
    await expect(messagesOf(CreateTeacherDutyDto, { ...base, slots: Array(16).fill(time(1)) })).resolves.toContain(
      'slots: högst 15 tider per uppdrag.',
    );
  });

  it('takes Från and Till as real dates, null as the year’s own bound, on create and PATCH alike', async () => {
    await expect(failing(CreateTeacherDutyDto, { ...base, validFrom: '2027-01-07', validTo: null })).resolves.toEqual([]);
    await expect(failing(UpdateTeacherDutyDto, { validFrom: null, validTo: '2026-12-18' })).resolves.toEqual([]);
    await expect(
      failing(CreateTeacherDutyDto, { ...base, validFrom: '2027-02-30', validTo: '2027-01-07T00:00:00Z' }),
    ).resolves.toEqual(['validFrom', 'validTo']);
    await expect(messagesOf(UpdateTeacherDutyDto, { validTo: '18/12/2026' })).resolves.toContain(
      'validTo: anges som ett datum som finns, ÅÅÅÅ-MM-DD.',
    );
  });

  it('names the field in Swedish', async () => {
    await expect(messagesOf(CreateTeacherDutyDto, { ...base, minutesPerWeek: 2401 })).resolves.toContain(
      'minutesPerWeek: högst 2400 minuter (40 timmar) per vecka.',
    );
    await expect(messagesOf(CreateTeacherDutyDto, { ...base, label: ' ' })).resolves.toContain(
      'label: kan inte bestå av bara mellanslag.',
    );
  });
});
