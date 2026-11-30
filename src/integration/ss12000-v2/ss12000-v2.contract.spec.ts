import { createPrismaMock, createTxMock } from '../../../test/utils/prisma-mock';
import { allKeys, checkSchema } from '../../../test/utils/s1-contract';
import { lessonNamed, pupilNamed, WITH_SVA } from '../../../test/utils/pupil-list';
import { ABSENCE_TEXT, ALL_V2_SCOPES, ProviderWorld, W } from '../../../test/utils/ss12000-provider-world';
import type { PrismaService } from '../../database/prisma.service';
import { DUTY_PROPERTIES } from '../ss12000-duties';
import { adhocActivityId } from './ids';
import { S1_SCHEMAS, S1_SHA256, S1_VERSION } from './s1-provider.generated';
import type { Scope } from './scopes';
import { Ss12000V2Service, type V2Caller } from './ss12000-v2.service';

/**
 * Every object the v2.0 provider emits, built by the real service from the
 * provider world, walked against S1 (s1-provider.generated.ts, generated
 * from SIS's openapi_ss12000_version2_1_0.yaml): no key S1 does not define,
 * every required key present, enum values valid, uuid/date/date-time/email
 * formats right. Plus the privacy invariants that are properties of the
 * output itself.
 */

const caller = (scopes: readonly string[] = ALL_V2_SCOPES): V2Caller => ({
  schoolId: W.school,
  keyId: W.keyFull,
  scopes: new Set(scopes as Scope[]),
});

function setup() {
  const world = new ProviderWorld();
  const tx = createTxMock();
  world.install(tx);
  const prisma = createPrismaMock(tx);
  const service = new Ss12000V2Service(prisma as unknown as PrismaService);
  return { world, service, prisma };
}

const WINDOW = { 'startTime.onOrAfter': '2026-10-01T00:00:00Z', 'startTime.onOrBefore': '2026-10-31T00:00:00Z' };

describe('S1 transcription', () => {
  it('is generated from the YAML the consumer was written against', () => {
    expect(S1_VERSION).toBe('2.1.0');
    expect(S1_SHA256).toBe('aee9a95a4c5bd25cebaf357d266592f94e9388ae785ee9ac3b58e1992acccd28');
    // S1's own spellings, kept.
    expect(S1_SCHEMAS['DeletedEntities_data']!.properties).toHaveProperty('activitites');
    expect(S1_SCHEMAS['_subscriptions_get_request']!.properties).toHaveProperty('modifiedEntites');
  });

  it('v1 /duties and v2 /duties describe the same Duty', () => {
    expect(Object.keys(S1_SCHEMAS['Duty']!.properties).sort()).toEqual([...DUTY_PROPERTIES].sort());
  });
});

describe('every v2 object is S1-shaped', () => {
  it('lists, with every expand and referenced names', async () => {
    const { service, world } = setup();
    world.attendanceShared = true;
    // A marked pupil, guardian and teacher: securityMarking wherever S1 lets a person carry it.
    world.securityMarkings = [
      { userId: W.p1, kind: 'SKYDDAD_FOLKBOKFORING' },
      { userId: W.g1, kind: 'SEKRETESSMARKERING' },
      { userId: W.t1, kind: 'SEKRETESSMARKERING' },
    ];
    const all = caller();
    // Each call is started where it is awaited: eleven started at once and awaited one by one leave ten rejections nobody has handled
    // when the first rejects, and Node ends the process on one of those.
    const cases: Array<[string, () => Promise<unknown>]> = [
      ['Organisations', () => service.listOrganisations(all, { expandReferenceNames: 'true' })],
      ['PersonsExpanded', () => service.listPersons(all, { expand: ['duties', 'responsibleFor', 'placements', 'ownedPlacements', 'groupMemberships'], expandReferenceNames: 'true' })],
      ['GroupsExpanded', () => service.listGroups(all, { expand: 'assignmentRoles', expandReferenceNames: 'true' })],
      ['Duties', () => service.listDuties(all, { expand: 'person', expandReferenceNames: 'true' })],
      ['Activities', () => service.listActivities(all, { expand: ['groups', 'teachers', 'syllabus'], expandReferenceNames: 'true' })],
      ['CalendarEvents', () => service.listCalendarEvents(all, { ...WINDOW, expand: ['activity', 'attendance'], expandReferenceNames: 'true' })],
      ['Rooms', () => service.listRooms(all, { expandReferenceNames: 'true' })],
      ['Syllabuses', () => service.listSyllabuses(all, {})],
      ['Attendances', () => service.listAttendances(all, { expandReferenceNames: 'true' })],
      ['Absences', () => service.listAbsences(all, { expandReferenceNames: 'true' })],
      ['DeletedEntities', () => service.deletedEntities(all, {})],
    ];
    for (const [schema, call] of cases) {
      const body = await call();
      expect({ schema, violations: checkSchema(body, schema) }).toEqual({ schema, violations: [] });
      expect((body as { data: unknown }).data).toBeTruthy();
    }
  });

  it('items and lookups', async () => {
    const { service, world } = setup();
    world.attendanceShared = true;
    const all = caller();
    expect(checkSchema(await service.getAttendance(all, W.attLate, {}), 'Attendance')).toEqual([]);
    expect(checkSchema(await service.getAbsence(all, W.absGranted, {}), 'Absence')).toEqual([]);
    const attendances = await service.lookupAttendances(all, { students: [W.p1Source] }, {});
    const absences = await service.lookupAbsences(all, { ids: [W.absSick, W.absHours] }, {});
    expect([attendances.length, absences.length]).toEqual([2, 2]);
    for (const item of attendances) expect(checkSchema(item, 'Attendance')).toEqual([]);
    for (const item of absences) expect(checkSchema(item, 'Absence')).toEqual([]);
    expect(checkSchema(await service.getPerson(all, W.p1Source, { expand: 'duties' }), 'PersonExpanded')).toEqual([]);
    expect(checkSchema(await service.getGroup(all, W.c7aSource, {}), 'GroupExpanded')).toEqual([]);
    expect(checkSchema(await service.getActivity(all, W.m1, {}), 'ActivityExpanded')).toEqual([]);
    expect(checkSchema(await service.getCalendarEvent(all, W.l1, {}), 'CalendarEvent')).toEqual([]);
    expect(checkSchema(await service.getRoom(all, W.r1, {}), 'Room')).toEqual([]);
    expect(checkSchema(await service.getSyllabus(all, W.ma, {}), 'Syllabus')).toEqual([]);
    expect(checkSchema(await service.getOrganisation(all, W.org, {}), 'Organisation')).toEqual([]);
    expect(checkSchema(await service.getDuty(all, W.emp1, {}), 'DutyExpanded')).toEqual([]);
    for (const item of await service.lookupCalendarEvents(all, { activities: [W.m1] }, {})) {
      expect(checkSchema(item, 'CalendarEvent')).toEqual([]);
    }
  });
});

describe('what the objects say', () => {
  it('a linked person and group are emitted under the source\'s ids; ids of any uuid version are accepted', async () => {
    const { service } = setup();
    const persons = await service.listPersons(caller(), {});
    const ids = persons.data.map((person) => person.id);
    expect(ids).toContain(W.p1Source);
    expect(ids).not.toContain(W.p1);
    expect((await service.getPerson(caller(), W.p1Source.toUpperCase(), {})).id).toBe(W.p1Source);
    const group = await service.getGroup(caller(), W.c7aSource, {});
    expect(group['displayName']).toBe('7A');
    const p1 = persons.data.find((person) => person.id === W.p1Source)!;
    expect(p1['responsibles']).toEqual([{ person: { id: W.g1 } }]);
  });

  it('an enrolment starts where the pupil\'s unbroken chain starts, not at the last class move', async () => {
    const { service } = setup();
    const p3 = await service.getPerson(caller(), W.p3, {});
    expect(p3['enrolments']).toEqual([{ enroledAt: { id: W.org }, schoolYear: 8, schoolType: 'GR', startDate: '2026-08-17' }]);
  });

  it('a class lists its segments with S1\'s inclusive end, and an open one without', async () => {
    const { service } = setup();
    const group = await service.getGroup(caller(), W.c7aSource, {});
    expect(group['groupMemberships']).toEqual(
      expect.arrayContaining([
        { person: { id: W.p3 }, startDate: '2026-08-17', endDate: '2026-09-20' },
        { person: { id: W.p1Source }, startDate: '2026-08-17' },
      ]),
    );
    // The deactivated pupil is no member of anything emitted.
    expect(JSON.stringify(group)).not.toContain(W.p5);
  });

  it('no future year leaves: its groups and its lessons are not emitted', async () => {
    const { service } = setup();
    const groups = await service.listGroups(caller(), {});
    expect(groups.data.map((group) => group.id)).not.toContain(W.c8aFuture);
    expect(groups.data.map((group) => group.id)).toContain(W.c6a);
    const events = await service.listCalendarEvents(caller(), WINDOW);
    expect(events.data.map((event) => event.id)).not.toContain(W.l4Future);
  });

  it('an ad-hoc lesson\'s Activity has a UUIDv5 of its own, never the event\'s id', async () => {
    const { service } = setup();
    const event = await service.getCalendarEvent(caller(), W.l3Adhoc, {});
    const activityId = (event['activity'] as { id: string }).id;
    expect(activityId).toBe(adhocActivityId(W.l3Adhoc));
    expect(activityId).not.toBe(W.l3Adhoc);
    const activity = await service.getActivity(caller(), activityId, {});
    expect(activity).toMatchObject({ calendarEventsRequired: false, startDate: '2026-10-14', endDate: '2026-10-14' });
  });

  it('teachers are referenced by their Duty: a post\'s id, a link-only teacher\'s source duty id, nobody without either', async () => {
    const { service } = setup();
    const activity = await service.getActivity(caller(), W.m1, {});
    expect(activity['teachers']).toEqual([{ duty: { id: W.emp1 } }, { duty: { id: W.duty2Source } }]);
    const mentorstid = await service.getActivity(caller(), W.m2, {});
    expect(mentorstid['teachers']).toBeUndefined();
    expect(mentorstid['activityType']).toBe('Elevaktivitet');
    // /duties serves the posts only.
    const duties = await service.listDuties(caller(), {});
    expect(duties.data.map((duty) => duty.id)).toEqual([W.emp1]);
  });

  it('a substitution is the fact only: the vikarie participates, the planned teachers do not', async () => {
    const { service } = setup();
    const event = await service.getCalendarEvent(caller(), W.l2Substituted, {});
    expect(event['teacherExceptions']).toEqual(
      expect.arrayContaining([
        { duty: { id: W.emp1 }, participates: false },
        { duty: { id: W.duty2Source }, participates: false },
      ]),
    );
    // Tea has neither post nor link: she is left out, not invented.
    expect(JSON.stringify(event)).not.toContain(W.t3);
  });

  it('a pupil named on a lesson outside its groups is a studentException', async () => {
    const { service } = setup();
    const adhoc = await service.getCalendarEvent(caller(), W.l3Adhoc, {});
    expect(adhoc['studentExceptions']).toEqual([{ student: { id: W.p4 }, participates: true }]);
    const l1 = await service.getCalendarEvent(caller(), W.l1, {});
    // P2 sits in 7A, the lesson's own group: no exception.
    expect(l1['studentExceptions']).toBeUndefined();
  });

  it('a pupil a replacing group takes off a lesson of its group is an S1 studentException that does not participate (Elevlistan i uppföljningen)', async () => {
    const { service, world } = setup();
    world.attendanceShared = true;
    world.addPupilList(WITH_SVA);
    const all = caller();
    for (const [schema, pending] of [
      ['CalendarEvents', service.listCalendarEvents(all, { ...WINDOW, expand: ['activity', 'attendance'], expandReferenceNames: 'true' })],
      ['Activities', service.listActivities(all, { expand: ['groups', 'teachers', 'syllabus'], expandReferenceNames: 'true' })],
      ['GroupsExpanded', service.listGroups(all, { expand: 'assignmentRoles', expandReferenceNames: 'true' })],
    ] as const) {
      expect({ schema, violations: checkSchema(await pending, schema) }).toEqual({ schema, violations: [] });
    }
    const event = await service.getCalendarEvent(all, lessonNamed('7A:s svenska').id, {});
    expect(checkSchema(event, 'CalendarEvent')).toEqual([]);
    expect(event['studentExceptions']).toEqual(
      [pupilNamed('Alva'), pupilNamed('Eva')].sort().map((id) => ({ student: { id }, participates: false })),
    );
    // The replacement itself is never emitted: SvA7 is an Undervisning group with its members, nothing more.
    const sva7 = WITH_SVA.groups.find((group) => group.name === 'SvA7')!;
    const group = await service.getGroup(all, sva7.id, {});
    expect(group['groupType']).toBe('Undervisning');
    expect(JSON.stringify(group)).not.toContain(sva7.replacesSubjectId!);
  });
});

describe('privacy, as properties of the output', () => {
  it('no absence reason, note, cause, HR figure, personnummer or EPPN in any answer', async () => {
    const { service, world } = setup();
    // Attendance shared: what it adds is held to the same line.
    world.attendanceShared = true;
    const all = caller();
    const bodies = [
      await service.listCalendarEvents(all, { ...WINDOW, expand: ['activity', 'attendance'] }),
      await service.listPersons(all, { expand: ['duties', 'responsibleFor', 'groupMemberships'] }),
      await service.listDuties(all, { expand: 'person' }),
      await service.listActivities(all, { expand: ['teachers', 'groups', 'syllabus'] }),
      await service.listGroups(all, { expand: 'assignmentRoles' }),
      await service.listAttendances(all, { expandReferenceNames: 'true' }),
      await service.listAbsences(all, { expandReferenceNames: 'true' }),
      await service.lookupAttendances(all, { students: [W.p1Source, W.p2, W.p4] }, {}),
    ];
    const text = JSON.stringify(bodies);
    expect(text).not.toContain(ABSENCE_TEXT);
    expect(text).not.toContain('Nedsättning');
    expect(text).not.toContain('070-1234567');
    // An absence's type and the leave decision's note are reasons by other names.
    for (const reason of ['Tandläkare', 'Approved leave', 'SICK', 'APPOINTMENT']) expect(text).not.toContain(reason);
    const keys = allKeys(bodies);
    for (const key of [
      'note', 'cancelCause', 'reductionPercent', 'teachingTargetMinutesPerWeek', 'dutyPercent', 'hoursPerYear', 'civicNo', 'payrollNumber',
      'eduPersonPrincipalNames', 'phoneNumbers', 'relationType', 'minutesPlanned', 'comment',
      'absenceReason', 'reporter', 'registeredBy', 'otherAttendanceMinutes',
    ]) {
      expect({ key, present: keys.has(key) }).toEqual({ key, present: false });
    }
  });

  it('securityMarking: the register\'s kind on the person, never "Ingen", and on a reference only with the name (20270111090000)', async () => {
    const { service, world } = setup();
    world.securityMarkings = [{ userId: W.p1, kind: 'SKYDDAD_FOLKBOKFORING' }, { userId: W.g1, kind: 'SEKRETESSMARKERING' }];
    const all = caller();
    const persons = (await service.listPersons(all, {})).data as Array<Record<string, unknown>>;
    const byName = (first: string) => persons.find((person) => person['givenName'] === first)!;
    expect(byName('Palle')['securityMarking']).toBe('Skyddad folkbokföring');
    expect(byName('Gun')['securityMarking']).toBe('Sekretessmarkering');
    // A person without the sync's kind (unmarked, or a mark by hand: the function gives neither) carries none.
    expect(persons.filter((person) => 'securityMarking' in person)).toHaveLength(2);
    expect(JSON.stringify(persons)).not.toContain('Ingen');
    // A reference: with the name, the marking; without it, the id alone.
    const named = JSON.stringify(await service.listGroups(all, { expandReferenceNames: 'true' }));
    expect(named).toContain('"securityMarking":"Skyddad folkbokföring"');
    const bare = await service.listGroups(all, {});
    expect(allKeys([bare]).has('securityMarking')).toBe(false);
    const responsibles = (await service.listPersons(all, {})).data as Array<Record<string, unknown>>;
    expect(JSON.stringify(responsibles.find((person) => person['givenName'] === 'Palle')!['responsibles'])).not.toContain('securityMarking');
  });

  it('securityMarking: a key that may not read persons learns nothing of who is protected, and the marks are not read for it', async () => {
    const { service, world } = setup();
    world.securityMarkings = [{ userId: W.p1, kind: 'SKYDDAD_FOLKBOKFORING' }];
    const groupsOnly = caller(['organisations.read', 'groups.read', 'duties.read', 'activities.read']);
    const bodies = [
      await service.listGroups(groupsOnly, { expandReferenceNames: 'true' }),
      await service.listDuties(groupsOnly, { expandReferenceNames: 'true' }),
    ];
    expect(allKeys(bodies).has('securityMarking')).toBe(false);
    expect(world.rawStatements.some((sql) => sql.includes('app.ss12000_security_markings'))).toBe(false);
  });

  it('a post with deltid in days and a limit on teaching in a row yields the same Duties as one without, with the opt-in on or off', async () => {
    // HR data on the post (20261123090000, 20261218090000): the Duty maps the
    // columns it names, so whatever else the row holds leaves nowhere.
    for (const share of [false, true]) {
      const plain = setup();
      plain.world.policy['shareEmploymentWithIntegrations'] = share;
      const limited = setup();
      limited.world.policy['shareEmploymentWithIntegrations'] = share;
      for (const post of limited.world.employments) {
        post['maxTeachingDaysPerWeek'] = 3;
        post['maxConsecutiveTeachingMinutes'] = 180;
        post['consecutiveBreakMinutes'] = 30;
      }
      const bodies = [
        JSON.stringify(await limited.service.listDuties(caller(), { expand: 'person' })),
        JSON.stringify(await limited.service.getDuty(caller(), W.emp1, {})),
      ];
      expect(bodies).toEqual([
        JSON.stringify(await plain.service.listDuties(caller(), { expand: 'person' })),
        JSON.stringify(await plain.service.getDuty(caller(), W.emp1, {})),
      ]);
      expect(bodies.join()).not.toMatch(/onsecutive|BreakMinutes|TeachingDays/);
      // Not a comparison of two empty answers.
      expect(bodies[1]).toContain(W.emp1);
    }
  });

  it('dutyPercent leaves only under the school\'s Fas 3 opt-in, and never the nedsättning', async () => {
    const { service, world } = setup();
    world.policy['shareEmploymentWithIntegrations'] = true;
    const [duty] = (await service.listDuties(caller(), {})).data;
    expect(duty).toMatchObject({ dutyPercent: 80, hoursPerYear: Math.round((1767 * 80) / 100) });
    expect(JSON.stringify(duty)).not.toContain('reduction');
  });

  it('guardians and every responsibles[] exist only for a key with responsibles.read', async () => {
    const { service } = setup();
    const without = caller(ALL_V2_SCOPES.filter((scope) => scope !== 'responsibles.read'));
    const persons = await service.listPersons(without, {});
    expect(persons.data.map((person) => person.id)).not.toContain(W.g1);
    expect(allKeys(persons).has('responsibles')).toBe(false);
    expect(JSON.stringify(persons)).not.toContain('gun@privat.se');
    await expect(service.listPersons(without, { expand: 'responsibleFor' })).rejects.toMatchObject({ status: 403, code: 'SCOPE_MISSING' });
  });

  it('a referenced name needs the referenced resource\'s scope (A5.8)', async () => {
    const { service } = setup();
    const groupsOnly = caller(['groups.read']);
    const groups = await service.listGroups(groupsOnly, { expandReferenceNames: 'true' });
    const members = groups.data.flatMap((group) => (group['groupMemberships'] as Array<{ person: Record<string, unknown> }> | undefined) ?? []);
    expect(members.length).toBeGreaterThan(0);
    expect(members.every((member) => member.person['displayName'] === undefined)).toBe(true);
    expect(JSON.stringify(groups)).not.toContain('Girgensohn');
    // The organisation's name needs organisations.read too.
    expect((groups.data[0]!['organisation'] as Record<string, unknown>)['displayName']).toBeUndefined();
    await expect(service.listGroups(groupsOnly, { expand: 'assignmentRoles' })).rejects.toMatchObject({ code: 'SCOPE_MISSING' });
    const full = await service.listGroups(caller(), { expandReferenceNames: 'true' });
    expect(JSON.stringify(full)).toContain('Girgensohn');
  });

  it('a DRAFT school emits the published grundschema, never the draft', async () => {
    const { service, world } = setup();
    world.publishMode = 'DRAFT';
    world.publications.push({ id: 'pub-1', schoolId: W.school, academicYearId: W.year, publishedAt: new Date('2026-09-01T08:00:00Z') });
    world.snapshotRanges.push({ id: 'pub-1', publishedAt: new Date('2026-09-01T08:00:00Z'), validFrom: new Date('2026-08-17'), validTo: new Date('2027-06-11') });
    world.publishedLessons.push({
      id: 'pl-1', schoolId: W.school, publicationId: 'pub-1', academicYearId: W.year, masterLessonId: W.m2, subjectId: W.mentorstid,
      studentGroupId: W.c8b, teacherId: W.t1, coTeacherId: null, roomId: null, dayOfWeek: 2, startTime: new Date('1970-01-01T08:00:00Z'),
      endTime: new Date('1970-01-01T09:00:00Z'), isLocked: false, isGenerated: false, isParked: false, recurrence: 'ALL_WEEKS',
      startDate: null, endDate: null, extraGroupIds: [], studentIds: [],
    });
    const activities = await service.listActivities(caller(), {});
    const ids = activities.data.map((activity) => activity.id);
    expect(ids).toContain(W.m2);
    expect(ids).not.toContain(W.m1); // a draft master the snapshot does not hold
    const m2 = activities.data.find((activity) => activity.id === W.m2)!;
    // The published teacher, not the draft's (T3); meta from the publication.
    expect(m2['teachers']).toEqual([{ duty: { id: W.emp1 } }]);
    expect((m2['meta'] as { modified: string }).modified).toBe('2026-09-01T08:00:00.000Z');
  });
});
