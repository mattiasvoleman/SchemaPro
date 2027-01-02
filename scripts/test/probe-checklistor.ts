/**
 * The adapter probe's checks for Checklistor (20270129090000–20270129091000), through the real
 * InstructionService, ConsentService and AckService on the API's role, against real Postgres as CI runs it.
 * The RLS sections 430-434 prove what the arms, the triggers and the functions do; this proves what the gateway and
 * the adapter make of them: the casts of the uuid arrays, the refusals read back by SQLSTATE and by name, the
 * Kvittens request a consent is asked through and the answer its last confirmation writes, and the races, with real
 * concurrent connections. In a school of its own (slug <marker>-checklistor), swept whole before and after:
 *
 *   ca  the templates: an administrator makes and retires them, a teacher and a läsare cannot, a moment is named once
 *   cb  the groups and the roster: a teacher's own, a mentor's to look at, an administrator's all; the roster is read
 *       and recorded in the läslogg, the lists of templates and groups name nobody and are not
 *   cc  ticking: a teacher ticks the pupils they teach and no others, a second tick of the day is counted and not
 *       written, a colleague can be named as the instructor and a guardian cannot, a retired template and a day to come
 *       are refused with their codes
 *   cd  voiding: the writer, nobody else's, a reason is needed, the tick stays and the card says who and why
 *   ce  the proof is the pupil's: a change of class and a pupil who has left keep it, and a pupil who has left cannot be ticked
 *   cf  a consent list: a mentor makes one for their class and not another's; paper answers; a withdrawal is the list's
 *       state at once; a teacher who only teaches the pupil reads and writes nothing of a consent
 *   cg  the guardians asked through Kvittens (the rule ALL): the answer is written when the last guardian has confirmed,
 *       a request that is no consent's writes nothing, a withdrawn consent can be asked for again
 *   ch  a pupil marked as having a protected identity is named on the screen, as the register names them, and is left out of
 *       the sheet for paper (and counted), which a teacher, who cannot read the marks, prints too
 *   ci  races: two guardians confirm at once (ten rounds, one answer each), a list closed under writers (no answer
 *       after the close), the same tick twice at once (one proof)
 *   cj  a withdrawal staff write while a request is open is not undone by the request's last confirmation (the
 *       pupil stays withdrawn and the guardian's confirmation is not lost); asking again grants it
 *   ck  the same with the API's clock five seconds ahead of the database's when the request is made, and asking again with it five
 *       seconds behind: which came first, the withdrawal or the request, is read from one clock, the database's
 *   co  a guardian's no to a consent question: the list and the request read it, a yes after it says that it changes the answer,
 *       a consent taken back tells the list's maker in the inbox alone, and an ended list takes no answer and no change
 *   cp  races of the no: two guardians at once (a yes and a no, two changes, two noes), an ended list and a no staff write
 *       down, each under the other's open transaction
 *   cq  the rule of a consent's state against a model of it written here: named orders of answers, then random ones with two
 *       questions and more, custody that ends and comes, staff's answers and an ended list, compared after every step; and
 *       (in cp) a yes staff write down under a guardian's no
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { AckService } from '../../src/ack/ack.service';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CONSENT_FOOTER } from '../../src/checklists/checklists';
import { ConsentService } from '../../src/checklists/consent.service';
import { PupilOnboardingService } from '../../src/users/pupil-onboarding.service';
import { InstructionService } from '../../src/checklists/instruction.service';
import type { PrismaService } from '../../src/database/prisma.service';
import type { OutboxEntry } from '../../src/notifications/notification-outbox';
import { NotificationsService } from '../../src/notifications/notifications.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

/** The process's own Date, taken once when this module is loaded: whatever a window leaves behind, the clock comes back to this. */
const RealDate = globalThis.Date;
let clockWindowOpen = false;

/**
 * Runs `body` with this process's clock `ms` away from what it is: a Date made of nothing, Date.now() and Date() called as a function.
 * Prisma gives `@default(now())` its value from them, as it does in the API. The timers and `performance` are as they were. The clock is the
 * process's, so there is one window at a time: a second one that opens while the first is open is refused, since it would take the first's
 * shift for the real clock and, ending after the first, leave that shift behind for every check that follows.
 */
export async function withApiClock<T>(ms: number, body: () => Promise<T>): Promise<T> {
  if (clockWindowOpen) throw new Error('withApiClock: a window is already open, and the process has one clock');
  clockWindowOpen = true;
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length === 0 ? [target.now() + ms] : args, newTarget),
    get: (target, property, receiver) => (property === 'now' ? () => target.now() + ms : Reflect.get(target, property, receiver)),
    apply: (target) => new target(target.now() + ms).toString(),
  });
  try {
    return await body();
  } finally {
    globalThis.Date = RealDate;
    clockWindowOpen = false;
  }
}

export function checklistorSlug(marker: string): string {
  return `${marker}-checklistor`;
}

export async function sweepChecklistorSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [checklistorSlug(marker)]);
}

/** A refusal the gateway answers: the HTTP status and the code. */
const refusedWith = (status: number, code: string) => (error: unknown) => {
  assert.ok(error instanceof HttpException, `not an HTTP refusal: ${String(error)}`);
  assert.equal(error.getStatus(), status, `status ${error.getStatus()} (${JSON.stringify(error.getResponse())})`);
  assert.equal((error.getResponse() as { code?: string }).code, code, JSON.stringify(error.getResponse()));
  return true;
};

export async function checklistorChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepChecklistorSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await one<{ n: string }>(sql, params)).n);
  const today = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS d`)).d;
  const daysAgo = async (n: number) => (await one<{ d: string }>(`SELECT (($1::date) - $2::int)::text AS d`, [today, n])).d;
  // Days the checks use inside arrow functions, which cannot await.
  const inThreeDays = await daysAgo(-3);
  const dayMinus = { 2: await daysAgo(2), 3: await daysAgo(3), 4: await daysAgo(4), 9: await daysAgo(9), 30: await daysAgo(30) };

  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${marker} checklistor`, checklistorSlug(marker)],
  );
  const s = school.id;
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
     VALUES ($1, 'cl probe', $2::date - 200, $2::date + 200, true, now()) RETURNING id`,
    [s, today],
  );
  const group = async (name: string, kind = 'CLASS') =>
    (
      await one<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, $4::"StudentGroupKind", 7, now()) RETURNING id`,
        [s, year.id, name, kind],
      )
    ).id;
  const cl1 = await group('CLP1');
  const cl2 = await group('CLP2');
  const tg = await group('CLPSLJ', 'TEACHING_GROUP');
  const subject = await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, 'Slöjd', 'CLPS', now()) RETURNING id`, [s]);
  const person = async (role: string, label: string, extra: { adminProfile?: string; group?: string } = {}) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "studentGroupId", "authId", "isActive", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4::"UserRole", $5::"AdminProfile", $6, $7, true, now()) RETURNING id`,
      [s, `${marker}-cl-${label}@example.invalid`, label, role, extra.adminProfile ?? null, extra.group ?? null, authId],
    );
    return { id: row.id, authId };
  };
  const admin = await person('SCHOOL_ADMIN', 'admin', { adminProfile: 'FULL' });
  const lasare = await person('SCHOOL_ADMIN', 'lasare', { adminProfile: 'LASARE' });
  const t1 = await person('TEACHER', 't1');
  const t2 = await person('TEACHER', 't2');
  const t3 = await person('TEACHER', 't3');
  const p1 = await person('STUDENT', 'p1', { group: cl1 });
  const p2 = await person('STUDENT', 'p2', { group: cl1 });
  const p3 = await person('STUDENT', 'p3', { group: cl2 });
  const p4 = await person('STUDENT', 'p4', { group: cl1 });
  const g1 = await person('GUARDIAN', 'g1');
  const g2 = await person('GUARDIAN', 'g2');
  const g3 = await person('GUARDIAN', 'g3');
  for (const [g, p] of [[g1, p1], [g1, p2], [g2, p1], [g3, p3]] as const) {
    await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [s, g.id, p.id]);
  }
  await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3), ($1, $2, $4)`, [s, tg, p1.id, p3.id]);
  // t1 teaches the teaching group (p1, p3); t2 mentors CLP1 (p1, p2, p4) and teaches nobody; t3 has nothing to do with any of them.
  await owner.query(
    `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 1, '08:00', '09:00', now())`,
    [s, year.id, subject.id, tg, t1.id],
  );
  await owner.query(
    `INSERT INTO "TeacherDuties" ("schoolId", "userId", "academicYearId", kind, label, "minutesPerWeek", "studentGroupId", "updatedAt")
     VALUES ($1, $2, $3, 'MENTORSKAP', 'Mentor CLP1', 60, $4, now())`,
    [s, t2.id, year.id, cl1],
  );
  const as = (who: { id: string; authId: string }, role: Role, adminProfile?: 'FULL' | 'LASARE'): AuthenticatedUser => ({
    authId: who.authId, role, userId: who.id, schoolId: s, ...(adminProfile ? { adminProfile } : {}),
  });
  const asAdmin = as(admin, Role.SCHOOL_ADMIN, 'FULL');
  const asLasare = as(lasare, Role.SCHOOL_ADMIN, 'LASARE');
  const asT1 = as(t1, Role.TEACHER);
  const asT2 = as(t2, Role.TEACHER);
  const asT3 = as(t3, Role.TEACHER);
  const asG = (g: { id: string; authId: string }) => as(g, Role.GUARDIAN);

  const delivered: OutboxEntry[] = [];
  const delivery = { wants: () => true, emailConfigured: () => true, enqueue: (batch: OutboxEntry[]) => void delivered.push(...batch) };
  const notifications = new NotificationsService(api, delivery as never);
  const ack = new AckService(api, notifications);
  /** A yes to a consent question, which says that it is one. */
  const agree = (requestId: string, guardian: { id: string; authId: string }, change = false) => ack.confirm(requestId, asG(guardian), change, true);
  const instructions = new InstructionService(api);
  const consents = new ConsentService(api, ack);
  const names = (rows: Array<{ name: string }>) => rows.map((row) => row.name.split(' ')[0]).sort();

  await check('cm: withApiClock moves the process clock for one window at a time, and always puts it back', async () => {
    const before = globalThis.Date;
    try {
      const first = withApiClock(5_000, async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return [Date.now(), new Date().getTime(), typeof Date(), new Date(2020, 0, 2).getFullYear(), new Date() instanceof RealDate] as const;
      });
      await assert.rejects(() => withApiClock(-5_000, async () => undefined), /already open/);
      const [now, made, called, parts, instance] = await first;
      assert.ok(now - RealDate.now() > 3_000 && made - RealDate.now() > 3_000, 'the window did not move the clock');
      assert.equal(called, 'string', 'Date() as a function does not answer a string inside a window');
      assert.equal(globalThis.Date, RealDate, 'the clock was not put back');
      await assert.rejects(() => withApiClock(5_000, async () => { throw new Error('inside'); }), /inside/);
      assert.equal(globalThis.Date, RealDate, 'a window that threw left the clock moved');
      assert.ok(Math.abs(Date.now() - RealDate.now()) < 1_000);
      assert.ok((await withApiClock(2_000, async () => Date.now())) - RealDate.now() > 1_000, 'a window cannot be opened again');
      assert.deepEqual([parts, instance], [2020, true], 'a date made of parts, or an instance of Date, is not what it should be inside a window');
    } finally {
      globalThis.Date = before;
    }
  });

  let template = '';
  await check('ca: an administrator makes and retires templates; a teacher and a läsare cannot; a moment is named once in a subject', async () => {
    const made = await instructions.createTemplate({ title: 'Cirkelsågen', description: 'Skydd, nödstopp och arbetsställning.', subjectId: subject.id }, asAdmin);
    template = made.id;
    assert.deepEqual([made.subjectName, made.active, made.title], ['Slöjd', true, 'Cirkelsågen']);
    await assert.rejects(() => instructions.createTemplate({ title: '  cirkelsågen ', subjectId: subject.id }, asAdmin), refusedWith(409, 'CHECKLIST_TEMPLATE_EXISTS'));
    await assert.rejects(() => instructions.createTemplate({ title: 'Egen mall' }, asT1), 'a teacher made a template');
    await assert.rejects(() => instructions.createTemplate({ title: 'Läsarens' }, asLasare), 'a läsare made a template');
    await assert.rejects(() => instructions.createTemplate({ title: 'Utan ämne', subjectId: randomUUID() }, asAdmin), refusedWith(422, 'CHECKLIST_UNKNOWN_SUBJECT'));
    await assert.rejects(() => instructions.updateTemplate(randomUUID(), { title: 'Finns inte' }, asAdmin), (error: unknown) => (error as HttpException).getStatus() === 404);
    await instructions.updateTemplate(template, { active: false }, asAdmin);
    assert.deepEqual((await instructions.templates(asT1)).map((t) => t.title), [], 'a retired template is offered');
    assert.deepEqual((await instructions.templates(asT1, true)).map((t) => [t.title, t.active]), [['Cirkelsågen', false]]);
    const back = await instructions.updateTemplate(template, { active: true, description: null }, asAdmin);
    assert.equal(back.description, null);
    assert.equal((await instructions.templates(asT1)).length, 1);
    await assert.rejects(() => instructions.updateTemplate(template, { active: false }, asT1), 'a teacher retired a template');
  });

  await check('cb: a teacher’s groups are their lessons, a mentor’s class is for looking at, an administrator has them all; the roster is recorded in the läslogg', async () => {
    assert.deepEqual((await instructions.groups(asT1)).map((g) => [g.name, g.canTick, g.subjects]), [['CLPSLJ', true, ['Slöjd']]]);
    assert.deepEqual((await instructions.groups(asT2)).map((g) => [g.name, g.canTick]), [['CLP1', false]]);
    assert.deepEqual(await instructions.groups(asT3), []);
    assert.deepEqual((await instructions.groups(asAdmin)).map((g) => [g.name, g.canTick]), [['CLP1', true], ['CLP2', true], ['CLPSLJ', true]]);
    assert.deepEqual((await instructions.instructors(asT1)).map((i) => i.name.split(' ')[0]).sort(), ['admin', 'lasare', 't1', 't2', 't3']);

    const reads = () => count(`SELECT count(*) AS n FROM "PersonalDataAccess" WHERE "schoolId" = $1 AND kind = 'PEOPLE'`, [s]);
    const before = await reads();
    await instructions.templates(asT1);
    await instructions.groups(asT1);
    assert.equal(await reads(), before, 'the lists of templates and groups name nobody and were recorded');
    const roster = await instructions.roster(template, tg, asT1);
    assert.deepEqual(names(roster.rows), ['p1', 'p3']);
    assert.ok(roster.rows.every((row) => row.canTick && row.proofs.length === 0), 'a fresh roster has proofs or a pupil the teacher cannot tick');
    assert.deepEqual([roster.done, roster.pupils], [0, 2]);
    assert.ok((await reads()) > before, 'opening a roster was not recorded in the läslogg');
    // A mentor looks at their class and ticks nobody; a teacher with no pupils reads none.
    assert.deepEqual((await instructions.roster(template, cl1, asT2)).rows.map((row) => [row.name.split(' ')[0], row.canTick]), [['p1', false], ['p2', false], ['p4', false]]);
    assert.deepEqual((await instructions.roster(template, cl1, asT3)).rows, []);
    // The teacher reads only the pupils of a class that they teach: p1 of CLP1, and the class of p3.
    assert.deepEqual(names((await instructions.roster(template, cl1, asT1)).rows), ['p1']);
    await assert.rejects(() => instructions.roster(randomUUID(), tg, asT1), (error: unknown) => (error as HttpException).getStatus() === 404);
  });

  await check('cc: a teacher ticks the pupils they teach and no others; a second tick of the day is counted and not written', async () => {
    assert.deepEqual(await instructions.tick({ templateId: template, studentIds: [p1.id, p3.id], note: 'Genomgång' }, asT1), { written: 2, already: 0 });
    assert.deepEqual(await instructions.tick({ templateId: template, studentIds: [p1.id, p3.id] }, asT1), { written: 0, already: 2 });
    assert.equal(await count(`SELECT count(*) AS n FROM "InstructionProofs" WHERE "templateId" = $1`, [template]), 2);
    const row = await one<{ recordedById: string; instructorId: string; instructedOn: string }>(
      `SELECT "recordedById", "instructorId", "instructedOn"::text AS "instructedOn" FROM "InstructionProofs" WHERE "templateId" = $1 AND "studentId" = $2`, [template, p1.id]);
    assert.deepEqual([row.recordedById, row.instructorId, row.instructedOn], [t1.id, t1.id, today]);
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p2.id] }, asT1), refusedWith(403, 'CHECKLIST_NOT_YOUR_PUPIL'));
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p1.id, p2.id] }, asT2), refusedWith(403, 'CHECKLIST_NOT_YOUR_PUPIL'));
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p2.id] }, asLasare), 'a läsare ticked');
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p1.id], instructedOn: inThreeDays }, asT1), refusedWith(422, 'CHECKLIST_DATE_IN_THE_FUTURE'));
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p1.id], instructedOn: '2026-02-30' }, asT1), refusedWith(422, 'CHECKLIST_DATE_INVALID'));
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [g1.id] }, asAdmin), refusedWith(422, 'CHECKLIST_UNKNOWN_PUPIL'));
    await assert.rejects(() => instructions.tick({ templateId: randomUUID(), studentIds: [p1.id] }, asT1), (error: unknown) => (error as HttpException).getStatus() === 404);
    // A colleague gave the instruction; a guardian cannot have.
    const day = dayMinus[2];
    await instructions.tick({ templateId: template, studentIds: [p1.id], instructedOn: day, instructorId: t3.id }, asT1);
    const roster = await instructions.roster(template, tg, asT1);
    const mine = roster.rows.find((r) => r.name.startsWith('p1'))!;
    assert.deepEqual(mine.proofs.map((proof) => [proof.instructedOn, proof.instructorName?.split(' ')[0], proof.recordedByName?.split(' ')[0]]), [[today, 't1', 't1'], [day, 't3', 't1']]);
    assert.deepEqual([roster.done, roster.pupils], [2, 2]);
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p1.id], instructedOn: dayMinus[3], instructorId: g1.id }, asT1), refusedWith(422, 'CHECKLIST_INSTRUCTOR_IS_NOT_STAFF'));
    // A retired template takes no more.
    await instructions.updateTemplate(template, { active: false }, asAdmin);
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p3.id], instructedOn: dayMinus[4] }, asT1), refusedWith(409, 'CHECKLIST_TEMPLATE_RETIRED'));
    await instructions.updateTemplate(template, { active: true }, asAdmin);
    // An administrator ticks any pupil.
    assert.deepEqual(await instructions.tick({ templateId: template, studentIds: [p2.id, p4.id] }, asAdmin), { written: 2, already: 0 });
  });

  await check('cd: the writer voids their tick with a reason; nobody else’s; the tick stays and the card says who and why', async () => {
    const proofId = (await one<{ id: string }>(`SELECT id FROM "InstructionProofs" WHERE "templateId" = $1 AND "studentId" = $2 AND "instructedOn" = $3::date`, [template, p3.id, today])).id;
    await assert.rejects(() => instructions.voidProof(proofId, { reason: 'Fel elev' }, asT3), refusedWith(404, 'CHECKLIST_NOT_FOUND'));
    await assert.rejects(() => instructions.voidProof(proofId, { reason: 'Fel elev' }, asLasare), refusedWith(403, 'CHECKLIST_NOT_STAFF'));
    await assert.rejects(() => instructions.voidProof(proofId, { reason: '  ' }, asT1), refusedWith(422, 'CHECKLIST_REASON_NEEDED'));
    const first = await instructions.voidProof(proofId, { reason: ' Fel elev ' }, asT1);
    const second = await instructions.voidProof(proofId, { reason: 'En annan' }, asAdmin);
    assert.equal(second.voidedAt, first.voidedAt, 'voiding twice answered another time');
    assert.deepEqual(names((await instructions.roster(template, tg, asT1)).rows.filter((row) => row.proofs.length > 0)), ['p1']);
    const card = await consents.student(p3.id, asAdmin);
    const voided = card.proofs.find((proof) => proof.id === proofId)!;
    assert.deepEqual([voided.voidReason, voided.voidedByName?.split(' ')[0], voided.templateTitle, voided.subjectName], ['Fel elev', 't1', 'Cirkelsågen', 'Slöjd']);
    assert.ok(voided.voidedAt, 'a voided tick says when');
    // The same pupil, template and day can be ticked again; the corrected tick is the valid one.
    assert.deepEqual(await instructions.tick({ templateId: template, studentIds: [p3.id] }, asT1), { written: 1, already: 0 });
  });

  await check('ce: the proof is the pupil’s: a change of class and a pupil who has left keep it, and a pupil who has left cannot be ticked', async () => {
    await owner.query(`UPDATE "Users" SET "studentGroupId" = $2 WHERE id = $1`, [p1.id, cl2]);
    const moved = await consents.student(p1.id, asAdmin);
    assert.equal(moved.student.className, 'CLP2');
    assert.ok(moved.proofs.filter((proof) => !proof.voidedAt).length >= 2, 'the proofs did not follow the pupil to the new class');
    assert.deepEqual(names((await instructions.roster(template, cl2, asAdmin)).rows.filter((row) => row.proofs.length > 0)), ['p1', 'p3']);
    assert.deepEqual(names((await instructions.roster(template, tg, asT1)).rows.filter((row) => row.proofs.length > 0)), ['p1', 'p3'], 'the teacher’s own group lost the pupil’s proof');
    await owner.query(`UPDATE "Users" SET "isActive" = false WHERE id = $1`, [p1.id]);
    assert.ok((await consents.student(p1.id, asAdmin)).proofs.length >= 2, 'a pupil who has left lost their proofs');
    await assert.rejects(() => instructions.tick({ templateId: template, studentIds: [p1.id], instructedOn: dayMinus[9] }, asAdmin), refusedWith(422, 'CHECKLIST_UNKNOWN_PUPIL'));
    await owner.query(`UPDATE "Users" SET "isActive" = true, "studentGroupId" = $2 WHERE id = $1`, [p1.id, cl1]);
  });

  let list = '';
  await check('cf: a mentor makes a list for their class and not another’s; paper answers; a withdrawal is the state at once', async () => {
    const made = await consents.createList({ classId: cl1, title: 'Fotografering', body: 'Jag samtycker till att mitt barn fotograferas i skolans verksamhet.' }, asT2);
    list = made.id;
    assert.deepEqual([made.className, made.counts.pupils, made.counts.missing, made.createdByName?.split(' ')[0]], ['CLP1', 3, 3, 't2']);
    await assert.rejects(() => consents.createList({ classId: cl2, title: 'Fotografering', body: 'Text' }, asT2), 'a mentor made a list for a class they do not mentor');
    await assert.rejects(() => consents.createList({ classId: cl1, title: 'Fotografering', body: 'Text' }, asAdmin), refusedWith(409, 'CONSENT_LIST_EXISTS'));
    await assert.rejects(() => consents.createList({ classId: tg, title: 'Gruppen', body: 'Text' }, asAdmin), refusedWith(422, 'CONSENT_NOT_A_CLASS'));
    await assert.rejects(() => consents.createList({ classId: cl1, title: 'Läsarens', body: 'Text' }, asLasare), 'a läsare made a list');

    assert.deepEqual(await consents.record(list, { studentIds: [p1.id], kind: 'GRANTED', givenBy: 'mamma Anna', note: 'Lapp i facket.', givenOn: dayMinus[2] }, asT2), { written: 1 });
    await assert.rejects(() => consents.record(list, { studentIds: [p1.id], kind: 'GRANTED' }, asT1), refusedWith(403, 'CHECKLIST_NOT_YOUR_PUPIL'));
    await assert.rejects(() => consents.record(list, { studentIds: [p3.id], kind: 'GRANTED' }, asT2), refusedWith(403, 'CHECKLIST_NOT_YOUR_PUPIL'));
    await assert.rejects(() => consents.record(list, { studentIds: [p1.id], kind: 'GRANTED', givenOn: inThreeDays }, asT2), refusedWith(422, 'CHECKLIST_DATE_IN_THE_FUTURE'));
    await assert.rejects(() => consents.record(list, { studentIds: [p1.id], kind: 'GRANTED' }, asLasare), 'a läsare wrote an answer');
    let detail = await consents.detail(list, asT2);
    const row = (name: string) => detail.rows.find((r) => r.name.startsWith(name))!;
    assert.deepEqual([row('p1').state, row('p1').entry?.source, row('p1').entry?.givenBy, row('p1').entry?.recordedByName?.split(' ')[0], row('p2').state], ['GRANTED', 'REGISTERED', 'mamma Anna', 't2', 'MISSING']);
    // A no, and a consent taken back, show at once; the history keeps both.
    await consents.record(list, { studentIds: [p2.id], kind: 'DECLINED' }, asT2);
    await consents.record(list, { studentIds: [p1.id], kind: 'WITHDRAWN', note: 'Mamma ringde.' }, asT2);
    detail = await consents.detail(list, asT2);
    assert.deepEqual([row('p1').state, row('p2').state, row('p4').state], ['WITHDRAWN', 'DECLINED', 'MISSING']);
    assert.deepEqual(row('p1').history.map((entry) => entry.kind), ['WITHDRAWN', 'GRANTED']);
    assert.deepEqual([detail.list.counts.granted, detail.list.counts.declined, detail.list.counts.withdrawn, detail.list.counts.missing], [0, 1, 1, 1]);
    assert.equal(detail.canClose, true);
    // t1 teaches p1 and not the others: reads p1's row, not p2's or p4's, and writes nothing.
    const asTeaching = await consents.detail(list, asT1);
    assert.deepEqual(names(asTeaching.rows), ['p1']);
    assert.equal(asTeaching.rows[0]!.canWrite, false);
    assert.equal(asTeaching.canClose, false);
    // t3 teaches nobody here: no list and no pupil.
    assert.deepEqual(await consents.lists(asT3), []);
    await assert.rejects(() => consents.detail(list, asT3), (error: unknown) => (error as HttpException).getStatus() === 404);
    await assert.rejects(() => consents.student(p1.id, asT3), (error: unknown) => (error as HttpException).getStatus() === 404);
    assert.equal((await consents.student(p1.id, asT2)).consents.find((c) => c.listId === list)?.state, 'WITHDRAWN');
  });

  let asked = '';
  await check('cg: the guardians asked through Kvittens (the rule ALL): the answer is written when the last has confirmed', async () => {
    const utflykt = (await consents.createList({ classId: cl1, title: 'Utflykter', body: 'Jag samtycker till utflykter inom kommunen.' }, asT2)).id;
    asked = utflykt;
    await assert.rejects(() => consents.ask(utflykt, {}, asT2), refusedWith(409, 'ACK_DISABLED'));
    assert.deepEqual(await consents.settings(asT2), { kvittens: false });
    await owner.query(`INSERT INTO "AckSettings" ("schoolId", enabled) VALUES ($1, true) ON CONFLICT ("schoolId") DO UPDATE SET enabled = true`, [s]);
    assert.deepEqual(await consents.settings(asT2), { kvittens: true });
    await assert.rejects(() => consents.ask(utflykt, { studentIds: [p3.id] }, asT2), refusedWith(403, 'CHECKLIST_NOT_YOUR_PUPIL'));

    // Left to itself the ask goes to every pupil with no answer: p1 (two guardians), p2 (one) and p4 (none).
    const result = await consents.ask(utflykt, {}, asT2);
    assert.deepEqual([result.pupils, result.guardians, result.withoutGuardian], [2, 2, [p4.id]]);
    const request = await one<{ rule: string; title: string; body: string; authorId: string }>(`SELECT rule::text, title, body, "authorId" FROM "AckRequests" WHERE id = $1`, [result.requestId]);
    assert.deepEqual([request.rule, request.title, request.authorId], ['ALL', 'Samtycke: Utflykter', t2.id]);
    assert.ok(request.body.startsWith('Jag samtycker till utflykter inom kommunen.') && request.body.endsWith(CONSENT_FOOTER), 'the request does not carry the text and the sentence that a confirmation is the consent');
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentAsks" WHERE "listId" = $1 AND "ackRequestId" = $2`, [utflykt, result.requestId]), 1);
    assert.equal((await ack.mine(asG(g1))).items.map((item) => item.title).includes('Samtycke: Utflykter'), true, 'the guardian is not shown the request in Meddelanden');
    let detail = await consents.detail(utflykt, asT2);
    const row = (name: string) => detail.rows.find((r) => r.name.startsWith(name))!;
    assert.deepEqual([row('p1').state, row('p1').ask?.guardiansWaiting, row('p2').state, row('p4').state], ['ASKED', 2, 'ASKED', 'MISSING']);

    // A confirmation that says nothing about consent is refused, and nothing is written.
    await assert.rejects(() => ack.confirm(result.requestId, asG(g1)), refusedWith(400, 'CONSENT_ANSWER_REQUIRED'));
    assert.equal(await count(`SELECT count(*) AS n FROM "AckReceipts" WHERE "requestId" = $1 AND "ackedAt" IS NOT NULL`, [result.requestId]), 0, 'a refused confirmation was written');
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1`, [utflykt]), 0, 'a refused confirmation gave a consent');
    // The guardian of p2 only says yes: p2 is met; p1 still waits for the other.
    await agree(result.requestId, g1);
    detail = await consents.detail(utflykt, asT2);
    assert.deepEqual([row('p2').state, row('p2').entry?.source, row('p2').entry?.recordedByName, row('p1').state, row('p1').ask?.guardiansWaiting], ['GRANTED', 'KVITTENS', null, 'ASKED', 1]);
    await agree(result.requestId, g1);
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1`, [utflykt]), 1, 'a second tap wrote a second answer');
    await agree(result.requestId, g2);
    detail = await consents.detail(utflykt, asT2);
    assert.deepEqual([row('p1').state, detail.list.counts.granted, detail.list.counts.asked], ['GRANTED', 2, 0]);

    // A request that is no consent's writes nothing when it is confirmed.
    const plain = await ack.create({ title: 'Utflykt på torsdag', body: 'Vi åker kl. 8.', rule: 'ALL', studentIds: [p3.id] }, asAdmin);
    await ack.confirm(plain.id, asG(g3));
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "studentId" = $1`, [p3.id]), 0);

    // A consent taken back can be asked for again: the pupil is ASKED until the guardians confirm, and then GRANTED once more.
    await consents.record(utflykt, { studentIds: [p2.id], kind: 'WITHDRAWN' }, asT2);
    detail = await consents.detail(utflykt, asT2);
    assert.equal(row('p2').state, 'WITHDRAWN');
    const again = await consents.ask(utflykt, { studentIds: [p2.id] }, asT2);
    assert.deepEqual([again.pupils, again.guardians], [1, 1]);
    detail = await consents.detail(utflykt, asT2);
    assert.equal(row('p2').state, 'ASKED');
    await agree(again.requestId, g1);
    detail = await consents.detail(utflykt, asT2);
    assert.equal(row('p2').state, 'GRANTED');
    assert.deepEqual((await consents.detail(utflykt, asT2)).rows.find((r) => r.name.startsWith('p2'))!.history.map((entry) => entry.kind), ['GRANTED', 'WITHDRAWN', 'GRANTED']);

    // Nobody to ask: the only pupil with no answer, p4, has no guardian (Kvittens says so); and a list whose every pupil has answered.
    await assert.rejects(() => consents.ask(utflykt, {}, asT2), refusedWith(422, 'ACK_NO_GUARDIANS'));
    const answered = (await consents.createList({ classId: cl2, title: 'Alla har svarat', body: 'Text' }, asAdmin)).id;
    await consents.record(answered, { studentIds: [p3.id], kind: 'GRANTED' }, asAdmin);
    await assert.rejects(() => consents.ask(answered, {}, asAdmin), refusedWith(422, 'CONSENT_NOBODY_TO_ASK'));
    // An ended list takes no more answers or asks.
    await assert.rejects(() => consents.close(utflykt, asT1), refusedWith(404, 'CHECKLIST_NOT_FOUND'));
    const closed = await consents.close(utflykt, asT2);
    assert.equal((await consents.close(utflykt, asAdmin)).closedAt, closed.closedAt);
    await assert.rejects(() => consents.record(utflykt, { studentIds: [p1.id], kind: 'GRANTED' }, asT2), refusedWith(409, 'CONSENT_LIST_CLOSED'));
    await assert.rejects(() => consents.ask(utflykt, { studentIds: [p1.id] }, asT2), refusedWith(409, 'CONSENT_LIST_CLOSED'));
    assert.deepEqual((await consents.lists(asT2)).map((l) => l.title), ['Fotografering']);
    assert.deepEqual((await consents.lists(asT2, { includeClosed: true })).map((l) => l.title).sort(), ['Fotografering', 'Utflykter']);
    // The name is free again for the class.
    await consents.createList({ classId: cl1, title: 'Utflykter', body: 'Ny termin.' }, asT2);
  });

  await check('ch: a pupil marked as having a protected identity is named on the screen, as the register names them, and left out of the sheet for paper, which a teacher can print', async () => {
    await owner.query(`INSERT INTO "PersonProtections" ("userId", "schoolId", source) VALUES ($1, $2, 'MANUAL') ON CONFLICT DO NOTHING`, [p4.id, s]);
    // The screen: named, nothing held out.
    const detail = await consents.detail(list, asT2);
    assert.ok(detail.rows.some((row) => row.studentId === p4.id && row.name.startsWith('p4')), 'the marked pupil is not on the screen');
    assert.equal(detail.heldOut, 0);
    assert.ok((await instructions.roster(template, cl1, asAdmin)).rows.some((row) => row.studentId === p4.id));
    // A teacher reads no mark, and prints all the same: the gateway leaves the marked pupil out of the sheet and counts them.
    assert.equal((await api.withRls(asT2, (tx) => tx.personProtection.count())), 0, 'a teacher reads the register of marks');
    for (const who of [asT2, asAdmin]) {
      const paper = await consents.detail(list, who, true);
      assert.ok(!paper.rows.some((row) => row.studentId === p4.id) && !JSON.stringify(paper).includes(p4.id), 'the sheet names or carries the marked pupil');
      assert.deepEqual([paper.heldOut, paper.rows.length, paper.list.counts.pupils], [1, detail.rows.length - 1, detail.rows.length - 1]);
      const roster = await instructions.roster(template, cl1, who, true);
      assert.ok(!JSON.stringify(roster).includes(p4.id));
      assert.deepEqual([roster.heldOut, roster.pupils], [1, 2]);
    }
    // A class with nobody marked is printed whole.
    assert.deepEqual((await instructions.roster(template, cl2, asAdmin, true)).heldOut, 0);
    await owner.query(`DELETE FROM "PersonProtections" WHERE "userId" = $1`, [p4.id]);
    assert.equal((await consents.detail(list, asT2, true)).heldOut, 0);
  });

  await check('ci: races: two guardians confirm at once (one answer each time), a list closed under writers, the same tick twice at once', async () => {
    // Two guardians of p1 confirm at the same moment: each sees the other’s confirmation as not yet made, and the
    // answer is still written once, by whichever is last (the confirmations of a consent’s request take a lock).
    for (let round = 0; round < 10; round++) {
      const title = `Lopp ${round}`;
      const lopp = (await consents.createList({ classId: cl1, title, body: 'Text' }, asAdmin)).id;
      // The request is written the owner's way (the sender's limit of ten an hour is for logged-in writers), as the service writes it.
      const request = {
        requestId: (await one<{ id: string }>(`INSERT INTO "AckRequests" ("schoolId", "authorId", title, body, rule) VALUES ($1, $2, $3, 'Text', 'ALL') RETURNING id`, [s, admin.id, `Samtycke: ${title}`])).id,
      };
      await owner.query(`INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES ($1, $2, $3, $4), ($1, $2, $3, $5)`, [request.requestId, s, p1.id, g1.id, g2.id]);
      await owner.query(`INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES ($1, $2, $3)`, [request.requestId, s, lopp]);
      await Promise.all([agree(request.requestId, g1), agree(request.requestId, g2)]);
      const written = await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1 AND source = 'KVITTENS'`, [lopp]);
      assert.equal(written, 1, `round ${round}: two guardians confirmed at once and the answer was written ${written} times, not once`);
      await consents.close(lopp, asAdmin);
    }
    // A list closed under a writer, and a writer under a closing list: a connection of the API's role holds one side open, the other
    // is seen waiting on the list's row, and the side that comes second finds the first one's result.
    const held = async (who: { authId: string }): Promise<Client> => {
      const client = new Client({ connectionString: process.env['DATABASE_URL'] });
      await client.connect();
      await client.query('BEGIN');
      await client.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('app.chosen_school_id', $2, true)`, [JSON.stringify({ sub: who.authId }), s]);
      return client;
    };
    const waitUntilBlocked = async (fragment: string): Promise<void> => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if ((await owner.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1`, [`%${fragment}%`])).rowCount) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail(`nothing waited on a lock in ${fragment}`);
    };
    // (1) An answer is being written when the close comes: the close waits for it, and the answer is not later than the close.
    const first = (await consents.createList({ classId: cl1, title: 'Stängs 1', body: 'Text' }, asAdmin)).id;
    const writer = await held(admin);
    await writer.query(`INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES ($1, $2, $3, 'GRANTED', $4::date)`, [s, first, p1.id, today]);
    const closing = consents.close(first, asAdmin);
    await waitUntilBlocked('checklist_close_list');
    await writer.query('COMMIT');
    await writer.end();
    const closedAt = new Date((await closing).closedAt);
    const entry = await one<{ at: Date }>(`SELECT "recordedAt" AS at FROM "ConsentEntries" WHERE "listId" = $1`, [first]);
    assert.ok(entry.at.getTime() <= closedAt.getTime(), 'an answer written under the close is later than it');
    // (2) The close is being made when an answer comes: the answer waits for it, and is refused when it is done.
    const second = (await consents.createList({ classId: cl1, title: 'Stängs 2', body: 'Text' }, asAdmin)).id;
    const closer = await held(admin);
    await closer.query(`SELECT app.checklist_close_list($1::uuid)`, [second]);
    const writing = consents.record(second, { studentIds: [p1.id], kind: 'GRANTED' }, asAdmin).then(() => 'written', (error: unknown) => error);
    // The adapter qualifies the table ("public"."ConsentEntries"), so the fragment is the table's name.
    await waitUntilBlocked('ConsentEntries');
    await closer.query('COMMIT');
    await closer.end();
    const outcome = await writing;
    assert.ok(refusedWith(409, 'CONSENT_LIST_CLOSED')(outcome), `the answer under the close was ${String(outcome)}`);
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1`, [second]), 0, 'an answer was written to a list that had been closed');
    // The same tick twice at once is one proof.
    const day = dayMinus[30];
    const both = await Promise.all([
      instructions.tick({ templateId: template, studentIds: [p1.id], instructedOn: day }, asAdmin),
      instructions.tick({ templateId: template, studentIds: [p1.id], instructedOn: day }, asT1),
    ]);
    assert.equal(both.reduce((sum, r) => sum + r.written, 0), 1);
    assert.equal(await count(`SELECT count(*) AS n FROM "InstructionProofs" WHERE "templateId" = $1 AND "studentId" = $2 AND "instructedOn" = $3::date AND "voidedAt" IS NULL`, [template, p1.id, day]), 1);
  });

  await check('cj: a withdrawal written while a request is open is not undone by its last confirmation; asking again grants it (granskning #288)', async () => {
    const photo = (await consents.createList({ classId: cl1, title: 'Fotografering mellan', body: 'Jag samtycker.' }, asT2)).id;
    const first = await consents.ask(photo, { studentIds: [p1.id] }, asT2);
    assert.deepEqual([first.pupils, first.guardians], [1, 2]);
    // g1 says yes in the app, rings the school and takes the consent back (the mentor writes it down), and then g2 says yes to the request that is still open.
    await agree(first.requestId, g1);
    await consents.record(photo, { studentIds: [p1.id], kind: 'WITHDRAWN', givenBy: 'Vårdnadshavare 1', note: 'Ringde.' }, asT2);
    await agree(first.requestId, g2);
    const read = async () => (await consents.detail(photo, asT2)).rows.find((r) => r.name.startsWith('p1'))!;
    assert.equal((await read()).state, 'WITHDRAWN', 'the last confirmation of the older request undid the withdrawal');
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1 AND source = 'KVITTENS'`, [photo]), 0, 'a Kvittens answer was written over the withdrawal');
    assert.equal(await count(`SELECT count(*) AS n FROM "AckReceipts" WHERE "requestId" = $1 AND "ackedAt" IS NOT NULL`, [first.requestId]), 2, "a guardian's confirmation was lost with the withdrawal");
    // The school asks again: a request made after the withdrawal, confirmed by both, grants it again, and the history keeps all.
    const again = await consents.ask(photo, { studentIds: [p1.id] }, asT2);
    assert.equal((await read()).state, 'ASKED');
    await agree(again.requestId, g1);
    assert.equal((await read()).state, 'ASKED', 'one of two guardians was enough');
    await agree(again.requestId, g2);
    const row = await read();
    assert.equal(row.state, 'GRANTED');
    assert.deepEqual(row.history.map((entry) => entry.kind), ['GRANTED', 'WITHDRAWN']);
  });

  await check("ck: which came first, the withdrawal or the request, is read from the database's clock: with the API's clock five seconds ahead the withdrawal stands, and with it five behind asking again grants", async () => {
    const photo = (await consents.createList({ classId: cl1, title: 'Klockan', body: 'Jag samtycker.' }, asT2)).id;
    const read = async () => (await consents.detail(photo, asT2)).rows.find((r) => r.name.startsWith('p1'))!;
    /** Seconds from the database's clock to the time the API gave the request: what the two checks below stand on. */
    const given = async (id: string) =>
      Number((await one<{ s: string }>(`SELECT extract(epoch FROM "createdAt" - clock_timestamp()) AS s FROM "AckRequests" WHERE id = $1`, [id])).s);

    const early = await withApiClock(5_000, () => consents.ask(photo, { studentIds: [p1.id] }, asT2));
    assert.ok((await given(early.requestId)) > 2, 'the API did not give the request its time, so this says nothing');
    await agree(early.requestId, g1);
    await consents.record(photo, { studentIds: [p1.id], kind: 'WITHDRAWN', givenBy: 'Vårdnadshavare 1', note: 'Ringde.' }, asT2);
    await agree(early.requestId, g2);
    assert.equal((await read()).state, 'WITHDRAWN', "the last confirmation of the older request undid the withdrawal, since the API's clock was ahead");
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1 AND source = 'KVITTENS'`, [photo]), 0, 'a Kvittens answer was written over the withdrawal');

    const late = await withApiClock(-5_000, () => consents.ask(photo, { studentIds: [p1.id] }, asT2));
    assert.ok((await given(late.requestId)) < -2, 'the API did not give the request its time, so this says nothing');
    assert.equal((await read()).state, 'ASKED', "a request made after the withdrawal is open, though the API's clock was behind");
    await agree(late.requestId, g1);
    await agree(late.requestId, g2);
    assert.equal((await read()).state, 'GRANTED', "both confirmed the request made after the withdrawal, though the API's clock was behind");
  });

  await check('cl: a withdrawal whose transaction is still open and the last confirmation of a request made before it: the pupil ends withdrawn, whichever of them comes first', async () => {
    // A connection of the API's role with the caller's login, a transaction held open (the way ci holds a writer).
    const held = async (who: { authId: string }): Promise<Client> => {
      const client = new Client({ connectionString: process.env['DATABASE_URL'] });
      await client.connect();
      await client.query('BEGIN');
      await client.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('app.chosen_school_id', $2, true)`, [JSON.stringify({ sub: who.authId }), s]);
      return client;
    };
    /** Waits until the work has finished or is seen waiting on a lock in a statement that holds `fragment`: no sleeping for a time. */
    const settledOrBlocked = async (work: Promise<unknown>, fragment: string): Promise<'settled' | 'blocked'> => {
      let settled = false;
      void work.then(() => (settled = true), () => (settled = true));
      for (let attempt = 0; attempt < 400; attempt++) {
        if (settled) return 'settled';
        if ((await owner.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1 AND pid <> pg_backend_pid()`, [`%${fragment}%`])).rowCount) return 'blocked';
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return assert.fail(`the work neither finished nor waited on a lock: ${fragment}`);
    };
    const read = async (list: string) => (await consents.detail(list, asT2)).rows.find((r) => r.name.startsWith('p1'))!;
    const withdraw = (client: Client, list: string) =>
      client.query(`INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES ($1, $2, $3, 'WITHDRAWN', $4::date)`, [s, list, p1.id, today]);

    // (1) The withdrawal is written first and its transaction is not over when the second guardian confirms, which is the last confirmation of the
    // request: the confirmation must wait for the withdrawal (or see it), and not write an answer that is later than it.
    const first = (await consents.createList({ classId: cl1, title: 'Lås 1', body: 'Text' }, asT2)).id;
    const askedFirst = await consents.ask(first, { studentIds: [p1.id] }, asT2);
    await agree(askedFirst.requestId, g1);
    const writer = await held(t2);
    await withdraw(writer, first);
    const confirming = agree(askedFirst.requestId, g2);
    const howFirst = await settledOrBlocked(confirming, 'ack_confirm');
    await writer.query('COMMIT');
    await writer.end();
    await confirming;
    assert.equal((await read(first)).state, 'WITHDRAWN', `the last confirmation (${howFirst}) of a request made before the withdrawal, while the withdrawal's transaction was open, made the consent valid again`);
    assert.equal(await count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1 AND source = 'KVITTENS'`, [first]), 0, 'a Kvittens answer was written over the withdrawal');
    assert.equal(await count(`SELECT count(*) AS n FROM "AckReceipts" WHERE "requestId" = $1 AND "ackedAt" IS NOT NULL`, [askedFirst.requestId]), 2, "a guardian's confirmation was lost");

    // (2) The confirmation is made first and its transaction is not over when the withdrawal is written: the withdrawal waits, and is the later answer.
    const second = (await consents.createList({ classId: cl1, title: 'Lås 2', body: 'Text' }, asT2)).id;
    const askedSecond = await consents.ask(second, { studentIds: [p1.id] }, asT2);
    await agree(askedSecond.requestId, g1);
    const guardian = await held(g2);
    await guardian.query(`SELECT app.ack_confirm($1::uuid)`, [askedSecond.requestId]);
    const writing = consents.record(second, { studentIds: [p1.id], kind: 'WITHDRAWN' }, asT2);
    const howSecond = await settledOrBlocked(writing, 'ConsentEntries');
    await guardian.query('COMMIT');
    await guardian.end();
    await writing;
    const row = await read(second);
    assert.equal(row.state, 'WITHDRAWN', `the withdrawal (${howSecond}) written while the last confirmation's transaction was open is not the latest answer`);
    assert.deepEqual(row.history.map((entry) => entry.kind), ['WITHDRAWN', 'GRANTED']);
  });

  await check('cn: the page orders the answers and the requests to the microsecond, as the database does, and the last confirmation agrees (granskning #574, L-2)', async () => {
    // Times written by the owner to the microsecond, in one millisecond (a Date keeps milliseconds, so the page would have called them the same instant).
    const at = (us: string) => `${dayMinus[3]} 10:00:00.${us}+00`;
    const answer = (list: string, pupil: { id: string }, kind: string, us: string, id?: string) =>
      owner.query(
        `INSERT INTO "ConsentEntries" (id, "schoolId", "listId", "studentId", kind, "givenOn", "recordedAt")
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5::"ConsentEntryKind", $6::date, $7::timestamptz)`,
        [id ?? null, s, list, pupil.id, kind, dayMinus[3], at(us)],
      );
    /** A request made through the service (the link is stamped by the database's clock), then the link's time set to `us`. */
    const askedAt = async (list: string, pupil: { id: string }, us: string): Promise<string> => {
      const { requestId } = await consents.ask(list, { studentIds: [pupil.id] }, asT2);
      await owner.query(`UPDATE "ConsentAsks" SET "createdAt" = $1::timestamptz WHERE "ackRequestId" = $2`, [at(us), requestId]);
      return requestId;
    };
    const row = async (list: string, pupil: string) => (await consents.detail(list, asT2)).rows.find((r) => r.name.startsWith(pupil))!;
    const granted = (list: string, pupil: { id: string }) =>
      count(`SELECT count(*) AS n FROM "ConsentEntries" WHERE "listId" = $1 AND "studentId" = $2 AND kind = 'GRANTED'`, [list, pupil.id]);

    // (1) A withdrawal, and a request made 300 microseconds after it in the same millisecond: asked, and the last confirmation grants it again.
    const one1 = (await consents.createList({ classId: cl1, title: 'Mikro 1', body: 'Text' }, asT2)).id;
    await answer(one1, p2, 'WITHDRAWN', '123100');
    const request1 = await askedAt(one1, p2, '123400');
    assert.equal((await row(one1, 'p2')).state, 'ASKED', 'a request 300 microseconds after the withdrawal was not open on the page');
    await agree(request1, g1);
    assert.equal(await granted(one1, p2), 1, 'the database did not read the request as the later');
    assert.equal((await row(one1, 'p2')).state, 'GRANTED');

    // (2) The request 300 microseconds BEFORE the withdrawal: withdrawn on the page, and the last confirmation grants nothing.
    const two = (await consents.createList({ classId: cl1, title: 'Mikro 2', body: 'Text' }, asT2)).id;
    const request2 = await askedAt(two, p1, '123100');
    await answer(two, p1, 'WITHDRAWN', '123400');
    assert.equal((await row(two, 'p1')).state, 'WITHDRAWN', 'a request 300 microseconds before the withdrawal was open on the page');
    await agree(request2, g1);
    await agree(request2, g2);
    assert.equal(await granted(two, p1), 0, 'the database read the request as the later');
    assert.equal((await row(two, 'p1')).state, 'WITHDRAWN');

    // (3) Two answers 200 microseconds apart in one millisecond, the later with the LOWER id: the later by the clock is the answer, and the history is newest first.
    const three = (await consents.createList({ classId: cl1, title: 'Mikro 3', body: 'Text' }, asT2)).id;
    await answer(three, p4, 'GRANTED', '000700', 'ffffffff-0000-4000-8000-000000000001');
    await answer(three, p4, 'WITHDRAWN', '000900', '00000000-0000-4000-8000-000000000001');
    const later = await row(three, 'p4');
    assert.equal(later.state, 'WITHDRAWN');
    assert.deepEqual(later.history.map((entry) => entry.kind), ['WITHDRAWN', 'GRANTED']);

    // (4) The very same microsecond: the id decides, as the database's own order does.
    await answer(three, p2, 'GRANTED', '555555', '00000000-0000-4000-8000-0000000000d1');
    await answer(three, p2, 'WITHDRAWN', '555555', '00000000-0000-4000-8000-0000000000d2');
    assert.equal((await row(three, 'p2')).state, 'WITHDRAWN');
  });

  /** A connection of the API's role with the caller's login, its transaction held open. */
  const heldAs = async (who: { authId: string }): Promise<Client> => {
    const client = new Client({ connectionString: process.env['DATABASE_URL'] });
    await client.connect();
    await client.query('BEGIN');
    await client.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('app.chosen_school_id', $2, true)`, [JSON.stringify({ sub: who.authId }), s]);
    return client;
  };
  const waitingOn = async (fragment: string): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if ((await owner.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1 AND pid <> pg_backend_pid()`, [`%${fragment}%`])).rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`nothing waited on a lock in ${fragment}`);
  };
  /** Runs `work` while `who` holds a transaction of their own open, and lets go of it whatever the work does. */
  const whileHeld = async (who: { authId: string }, work: (held: Client) => Promise<void>): Promise<void> => {
    const held = await heldAs(who);
    try {
      await work(held);
    } finally {
      await held.query('ROLLBACK').catch(() => undefined);
      await held.end();
    }
  };
  /** A question about a consent on a list of CLP1's own, written the owner's way (the sender's limit of ten an hour is for logged-in writers). */
  const question = async (title: string, pairs: Array<[{ id: string }, { id: string }]>) => {
    const listId = (await consents.createList({ classId: cl1, title, body: 'Text' }, asAdmin)).id;
    const requestId = (await one<{ id: string }>(
      `INSERT INTO "AckRequests" ("schoolId", "authorId", title, body, rule) VALUES ($1, $2, $3, 'Text', 'ALL') RETURNING id`, [s, admin.id, `Samtycke: ${title}`])).id;
    for (const [pupil, guardian] of pairs) {
      await owner.query(`INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES ($1, $2, $3, $4)`, [requestId, s, pupil.id, guardian.id]);
    }
    await owner.query(`INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES ($1, $2, $3)`, [requestId, s, listId]);
    return { listId, requestId };
  };
  /** The list's answers, oldest first: kind/source, and * for one that has been taken back. */
  const written = async (listId: string): Promise<string> =>
    (await owner.query<{ row: string }>(
      `SELECT kind::text || '/' || source::text || CASE WHEN "retractedAt" IS NULL THEN '' ELSE '*' END AS row
         FROM "ConsentEntries" WHERE "listId" = $1 ORDER BY "recordedAt", id`, [listId])).rows.map((r) => r.row).join(',');
  const told = async (listId: string): Promise<string> =>
    (await owner.query<{ row: string }>(
      `SELECT "userId"::text || '|' || (meta -> 'children' -> 0 ->> 'name') || '|' || (meta ->> 'listTitle') AS row
         FROM "Notifications" WHERE type = 'CONSENT_WITHDRAWN' AND meta ->> 'listId' = $1 ORDER BY 1`, [listId])).rows.map((r) => r.row).join(',');

  await check("co: a guardian's no to a consent question, read by the list and the request; a yes after it says that it changes the answer; a consent taken back tells the list's maker; an ended list takes no answer", async () => {
    // The checks before have used the sender's ten messages of the hour.
    await owner.query(`UPDATE "AckRequests" SET "createdAt" = "createdAt" - interval '2 hours' WHERE "schoolId" = $1`, [s]);
    const photo = (await consents.createList({ classId: cl1, title: 'Nej och ja', body: 'Jag samtycker till fotografering.' }, asT2)).id;
    const { requestId } = await consents.ask(photo, { studentIds: [p1.id] }, asT2);
    const mine = async (g: { id: string; authId: string }) => (await ack.mine(asG(g))).items.find((item) => item.id === requestId)!;
    const row = async () => (await consents.detail(photo, asT2)).rows.find((r) => r.name.startsWith('p1'))!;
    assert.deepEqual([(await mine(g1)).consent, (await mine(g1)).answer, (await mine(g1)).closed], [true, null, false]);

    // Only a question about a consent is answered no.
    const plain = await ack.create({ title: 'Bara ett meddelande', body: 'Text', rule: 'ALL', studentIds: [p3.id] }, asAdmin);
    await assert.rejects(() => ack.decline(plain.id, asG(g3)), refusedWith(422, 'ACK_NOT_A_CONSENT_ASK'));
    assert.equal((await ack.mine(asG(g3))).items.find((item) => item.id === plain.id)!.consent, false);

    const no = await ack.decline(requestId, asG(g1));
    assert.equal((await ack.decline(requestId, asG(g1))).declinedAt, no.declinedAt, 'a second no was stamped anew');
    assert.deepEqual([(await row()).state, (await row()).entry?.source], ['DECLINED', 'KVITTENS']);
    assert.deepEqual([(await mine(g1)).answer, (await mine(g1)).answeredAt, (await mine(g1)).ackedAt], ['NO', no.declinedAt, null]);
    const staff = (await ack.detail(requestId, asT2)).pupils.find((pupil) => pupil.id === p1.id)!;
    assert.deepEqual([staff.met, staff.guardians.map((guardian) => guardian.state).sort(), staff.guardians.find((guardian) => guardian.id === g1.id)!.declinedAt], [false, ['DECLINED', 'WAITING'], no.declinedAt]);
    assert.equal(await told(photo), '', 'an ordinary no told somebody');

    await assert.rejects(() => agree(requestId, g1), refusedWith(409, 'ACK_ANSWER_CHANGE_NEEDED'));
    await agree(requestId, g2);
    assert.equal((await row()).state, 'DECLINED', 'the other guardian’s yes granted beside a no');
    await agree(requestId, g1, true);
    assert.equal((await row()).state, 'GRANTED');
    assert.equal((await mine(g1)).answer, 'YES');

    const queued = delivered.length;
    await ack.decline(requestId, asG(g1));
    assert.equal((await row()).state, 'WITHDRAWN');
    assert.deepEqual((await row()).history.map((entry) => [entry.kind, entry.retractedAt !== null]), [['WITHDRAWN', false], ['GRANTED', false], ['DECLINED', false]]);
    assert.equal((await consents.student(p1.id, asAdmin)).consents.find((c) => c.listId === photo)?.state, 'WITHDRAWN');
    assert.equal(await told(photo), `${t2.id}|p1 Probe|Nej och ja`, 'the maker of the list was not told, or somebody else was');
    assert.equal(delivered.length, queued, 'a consent taken back sent something out of Rastra');

    await consents.close(photo, asT2);
    await assert.rejects(() => agree(requestId, g1, true), refusedWith(409, 'ACK_CONSENT_LIST_CLOSED'));
    await assert.rejects(() => ack.decline(requestId, asG(g2)), refusedWith(409, 'ACK_CONSENT_LIST_CLOSED'));
    assert.deepEqual([(await mine(g1)).closed, (await mine(g1)).answer, (await mine(g2)).answer], [true, 'NO', 'YES']);
  });

  await check('cp: races of the no: two guardians at once, and an ended list and a no staff write down, each under the other’s open transaction', async () => {
    const both: Array<[{ id: string }, { id: string }]> = [[p1, g1], [p1, g2]];
    for (let round = 0; round < 5; round++) {
      // A yes and a no, from each side in turn.
      const mixed = await question(`Blandat ${round}`, both);
      const [yes, no] = round % 2 === 0 ? [g1, g2] : [g2, g1];
      await Promise.all([agree(mixed.requestId, yes!), ack.decline(mixed.requestId, asG(no!))]);
      assert.equal(await written(mixed.listId), 'DECLINED/KVITTENS', `round ${round}: a yes and a no at once`);

      // Two noes become one row; two changes at once grant once.
      await ack.decline(mixed.requestId, asG(yes!));
      await Promise.all([agree(mixed.requestId, g1, true), agree(mixed.requestId, g2, true)]);
      assert.equal(await written(mixed.listId), 'DECLINED/KVITTENS,GRANTED/KVITTENS', `round ${round}: two changes at once`);

      // Two noes at once after a yes: one withdrawal, told once.
      await Promise.all([ack.decline(mixed.requestId, asG(g1)), ack.decline(mixed.requestId, asG(g2))]);
      assert.equal(await written(mixed.listId), 'DECLINED/KVITTENS,GRANTED/KVITTENS,WITHDRAWN/KVITTENS', `round ${round}: two noes at once`);
      assert.equal(await told(mixed.listId), `${admin.id}|p1 Probe|Blandat ${round}`, `round ${round}: the withdrawal was not told exactly once`);
      await consents.close(mixed.listId, asAdmin);
    }

    // (1) The list is being ended when the no comes: the no waits, and is refused.
    const ending = await question('Avslutas', both);
    await whileHeld(admin, async (closer) => {
      await closer.query(`SELECT app.checklist_close_list($1::uuid)`, [ending.listId]);
      const late = ack.decline(ending.requestId, asG(g1)).then(() => 'answered', (error: unknown) => error);
      await waitingOn('ack_decline');
      await closer.query('COMMIT');
      assert.ok(refusedWith(409, 'ACK_CONSENT_LIST_CLOSED')(await late), 'a no under the close was taken');
    });
    assert.equal(await written(ending.listId), '');
    assert.equal(await count(`SELECT count(*) AS n FROM "AckReceipts" WHERE "requestId" = $1 AND "declinedAt" IS NOT NULL`, [ending.requestId]), 0);

    // (2) The no is being made when the list is ended: the end waits for it, and the no is not later than the end.
    const answering = await question('Svaras', both);
    let closedAt = new Date(0);
    await whileHeld(g1, async (guardian) => {
      await guardian.query(`SELECT app.ack_decline($1::uuid)`, [answering.requestId]);
      const closing = consents.close(answering.listId, asAdmin);
      await waitingOn('checklist_close_list');
      await guardian.query('COMMIT');
      closedAt = new Date((await closing).closedAt);
    });
    const entry = await one<{ at: Date }>(`SELECT "recordedAt" AS at FROM "ConsentEntries" WHERE "listId" = $1`, [answering.listId]);
    assert.ok(entry.at.getTime() <= closedAt.getTime(), 'a no written under the close is later than it');

    // (3) Staff write a no down while the last yes comes: the yes waits, and grants nothing.
    const paper = await question('Lapp', both);
    await agree(paper.requestId, g1);
    await whileHeld(admin, async (writer) => {
      await writer.query(`INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES ($1, $2, $3, 'DECLINED', $4::date)`, [s, paper.listId, p1.id, today]);
      const yes = agree(paper.requestId, g2);
      await waitingOn('ack_confirm');
      await writer.query('COMMIT');
      await yes;
    });
    assert.equal(await written(paper.listId), 'DECLINED/REGISTERED', 'a last yes granted over the no being written down');

    // (4) The other way: a guardian's no is open when staff write one down: the staff's waits, and is the later.
    const spoken = await question('Samtal', both);
    await whileHeld(g1, async (phone) => {
      await phone.query(`SELECT app.ack_decline($1::uuid)`, [spoken.requestId]);
      const recording = consents.record(spoken.listId, { studentIds: [p1.id], kind: 'DECLINED' }, asAdmin);
      await waitingOn('ConsentEntries');
      await phone.query('COMMIT');
      await recording;
    });
    assert.equal(await written(spoken.listId), 'DECLINED/KVITTENS,DECLINED/REGISTERED');

    // (5) Staff write a yes down while a guardian's no comes: the no waits, sees it, and takes it back with a word to the maker.
    const signed = await question('Underskrift', both);
    await whileHeld(admin, async (pen) => {
      await pen.query(`INSERT INTO "ConsentEntries" ("schoolId", "listId", "studentId", kind, "givenOn") VALUES ($1, $2, $3, 'GRANTED', $4::date)`, [s, signed.listId, p1.id, today]);
      const refusal = ack.decline(signed.requestId, asG(g1));
      await waitingOn('ack_decline');
      await pen.query('COMMIT');
      await refusal;
    });
    assert.equal(await written(signed.listId), 'GRANTED/REGISTERED,WITHDRAWN/KVITTENS', 'a no under the staff’s open yes did not withdraw it');
    assert.equal(await told(signed.listId), `${admin.id}|p1 Probe|Underskrift`);

    // (6) A no holds the link it answers by to its commit: a removal of the link waits for it, and a no under a removal waits and is refused.
    const lone = await person('STUDENT', 'cp-vardnad', { group: cl1 });
    const linked = async () => owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, g1.id, lone.id]);
    const unlinked = `DELETE FROM "GuardianStudents" WHERE "guardianId" = $1 AND "studentId" = $2`;
    await linked();
    const held = await question('Vårdnad', [[lone, g1]]);
    const remover = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
    await remover.connect();
    await whileHeld(asG(g1), async (saying) => {
      await saying.query('SELECT app.ack_decline($1::uuid)', [held.requestId]);
      try {
        await remover.query('BEGIN');
        await remover.query(`SET LOCAL lock_timeout = '2s'`);
        await assert.rejects(() => remover.query(unlinked, [g1.id, lone.id]), { code: '55P03' }, 'the link was removed under a no');
      } finally {
        await remover.query('ROLLBACK');
      }
    });
    await remover.query('BEGIN');
    await remover.query(unlinked, [g1.id, lone.id]);
    // Taken hold of at once, so that a refusal that comes before it is awaited is still read below.
    const afterwards = ack.decline(held.requestId, asG(g1)).then(() => undefined, (error: unknown) => error);
    await waitingOn('ack_decline');
    await remover.query('COMMIT');
    await remover.end();
    assert.ok(refusedWith(409, 'ACK_CUSTODY_ENDED')(await afterwards));
    assert.equal(await written(held.listId), '', 'a no of a guardian whose link was being removed was written');

    // (7) Staff's yes and then a guardian's no both wait for the list: the no is stamped before the yes, and still takes it back.
    const queued = await question('Hinner före', both);
    const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('consent-list:' || $1::text, 0))`, [queued.listId]);
      const granting = consents.record(queued.listId, { studentIds: [p1.id], kind: 'GRANTED' }, asAdmin);
      await waitingOn('ConsentEntries');
      const refusing = ack.decline(queued.requestId, asG(g1));
      await waitingOn('ack_decline');
      await holder.query('COMMIT');
      await Promise.all([granting, refusing]);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
    assert.equal(await written(queued.listId), 'GRANTED/REGISTERED,WITHDRAWN/KVITTENS', 'a no that waited behind the staff’s yes was lost');
    assert.equal(await told(queued.listId), `${admin.id}|p1 Probe|Hinner före`);
  });

  // cq: what the rows of a pupil on a list must be, worked out from what has happened and from nothing the database says.
  type Kind = 'GRANTED' | 'DECLINED' | 'WITHDRAWN';
  type Answer = 'YES' | 'NO';
  type Step =
    | { do: 'ask' }
    | { do: 'answer'; guardian: number; question: number; answer: Answer }
    | { do: 'staff'; kind: Kind }
    | { do: 'unlink'; guardian: number }
    | { do: 'link'; guardian: number }
    | { do: 'close' };
  const modelOf = () => {
    let now = 0;
    const custody = [true, true, false];
    const questions: Array<{ at: number; asked: number[]; answers: Array<{ answer: Answer; at: number; asked: number } | undefined> }> = [];
    const rows: Array<{ kind: Kind; source: 'KVITTENS' | 'REGISTERED'; retracted: boolean; at: number }> = [];
    const model = { custody, questions, notices: 0, closed: false, text: () => rows.map((row) => `${row.kind}/${row.source}${row.retracted ? '*' : ''}`).join(','), latest: () => [...rows].reverse().find((row) => !row.retracted), apply, shown };
    /** Whether the step can be taken as a screen offers it; the model has then taken it. */
    function apply(step: Step): boolean {
      if (step.do === 'ask') {
        const asked = [0, 1, 2].filter((guardian) => custody[guardian]);
        if (model.closed || asked.length === 0) return false;
        questions.push({ at: ++now, asked, answers: [] });
        return true;
      }
      if (step.do === 'staff') {
        if (model.closed) return false;
        rows.push({ kind: step.kind, source: 'REGISTERED', retracted: false, at: ++now });
        return true;
      }
      if (step.do === 'unlink' || step.do === 'link') {
        if (custody[step.guardian] === (step.do === 'link')) return false;
        custody[step.guardian] = step.do === 'link';
        return true;
      }
      if (step.do === 'close') {
        if (model.closed) return false;
        model.closed = true;
        return true;
      }
      const question = questions[step.question];
      if (model.closed || !question?.asked.includes(step.guardian) || !custody[step.guardian] || question.answers[step.guardian]?.answer === step.answer) return false;
      question.answers[step.guardian] = { answer: step.answer, at: ++now, asked: question.at };
      // A guardian's word: the latest answer they have given on any of the questions.
      const words = [0, 1, 2].map((guardian) => questions.map((q) => q.answers[guardian]).filter((a) => a !== undefined).sort((a, b) => b!.at - a!.at)[0]);
      const staffYes = Math.max(0, ...rows.filter((row) => row.source === 'REGISTERED' && row.kind === 'GRANTED').map((row) => row.at));
      const no = step.answer === 'NO' || words.some((word, guardian) => word?.answer === 'NO' && custody[guardian] && word.at > staffYes);
      // Yes: everyone who may answer now and has been asked anything said yes last, to a question put after staff's last no.
      const staffNo = Math.max(0, ...rows.filter((row) => row.source === 'REGISTERED' && row.kind !== 'GRANTED').map((row) => row.at));
      const askedNow = [0, 1, 2].filter((guardian) => custody[guardian] && questions.some((q) => q.asked.includes(guardian)));
      const yes =
        !no &&
        askedNow.length > 0 &&
        askedNow.every((guardian) => {
          const last = words[guardian];
          return last?.answer === 'YES' && last.asked > staffNo;
        });
      const latest = model.latest();
      if (no) {
        if (!latest) rows.push({ kind: 'DECLINED', source: 'KVITTENS', retracted: false, at: ++now });
        else if (latest.kind === 'GRANTED') {
          rows.push({ kind: 'WITHDRAWN', source: 'KVITTENS', retracted: false, at: ++now });
          model.notices += 1;
        } else if (step.answer === 'NO' && latest.at < questions.at(-1)!.at) {
          // A no given when the school has asked again since the no that counts is written again.
          rows.push({ kind: 'DECLINED', source: 'KVITTENS', retracted: false, at: ++now });
        }
      } else if (yes) {
        if (latest?.kind !== 'GRANTED') rows.push({ kind: 'GRANTED', source: 'KVITTENS', retracted: false, at: ++now });
      } else if (!words.some((word) => word?.answer === 'NO')) {
        for (const row of rows) if (row.source === 'KVITTENS' && row.kind !== 'GRANTED') row.retracted = true;
      }
      return true;
    }
    /** What the page says: a question newer than the row that counts, that somebody who may answer has not answered, comes before the row. */
    function shown(): string {
      const latest = model.latest();
      const waited = questions.some(
        (question) => (!latest || question.at > latest.at) && question.asked.some((guardian) => custody[guardian] && question.answers[guardian] === undefined),
      );
      return waited ? 'ASKED' : (latest?.kind ?? 'MISSING');
    }
    return model;
  };
  const said = (step: Step): string =>
    step.do === 'answer' ? `g${step.guardian + 1} ${step.answer}@${step.question + 1}` : step.do === 'staff' ? `staff ${step.kind}` : step.do === 'unlink' || step.do === 'link' ? `${step.do} g${step.guardian + 1}` : step.do;

  /** The steps through the services on a pupil and a list of their own, the database and the page compared with the model after each. Answers what
   * the rows and the page (consent-state.ts over the questions and app.ack_status) say in the end. */
  const play = async (label: string, steps: Step[]) => {
    const pupil = await person('STUDENT', `cq-${label}`, { group: cl1 });
    const guardians = [g1, g2, g3];
    for (const guardian of [g1, g2]) await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.id, pupil.id]);
    const listId = (await one<{ id: string }>(`INSERT INTO "ConsentLists" ("schoolId", "studentGroupId", title, body, "createdById") VALUES ($1, $2, $3, 'Text', $4) RETURNING id`, [s, cl1, `cq ${label}`, admin.id])).id;
    const model = modelOf();
    const requests: string[] = [];
    const taken: string[] = [];
    const shownNow = async () => (await consents.detail(listId, asAdmin)).rows.find((row) => row.name.startsWith(`cq-${label} `))!.state;
    for (const step of steps) {
      const before = step.do === 'answer' ? model.questions[step.question]?.answers[step.guardian]?.answer : undefined;
      if (!model.apply(step)) continue;
      taken.push(said(step));
      if (step.do === 'ask') {
        const requestId = (await one<{ id: string }>(`INSERT INTO "AckRequests" ("schoolId", "authorId", title, body, rule) VALUES ($1, $2, 'cq', 'Text', 'ALL') RETURNING id`, [s, admin.id])).id;
        for (const guardian of model.questions.at(-1)!.asked) {
          await owner.query(`INSERT INTO "AckReceipts" ("requestId", "schoolId", "studentId", "guardianId") VALUES ($1, $2, $3, $4)`, [requestId, s, pupil.id, guardians[guardian]!.id]);
        }
        await owner.query(`INSERT INTO "ConsentAsks" ("ackRequestId", "schoolId", "listId") VALUES ($1, $2, $3)`, [requestId, s, listId]);
        requests.push(requestId);
      } else if (step.do === 'answer') {
        if (step.answer === 'YES') await agree(requests[step.question]!, guardians[step.guardian]!, before === 'NO');
        else await ack.decline(requests[step.question]!, asG(guardians[step.guardian]!));
      } else if (step.do === 'staff') {
        await consents.record(listId, { studentIds: [pupil.id], kind: step.kind }, asAdmin);
      } else if (step.do === 'unlink') {
        await owner.query(`DELETE FROM "GuardianStudents" WHERE "guardianId" = $1 AND "studentId" = $2`, [guardians[step.guardian]!.id, pupil.id]);
      } else if (step.do === 'link') {
        await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardians[step.guardian]!.id, pupil.id]);
      } else {
        await consents.close(listId, asAdmin);
      }
      const where = `${label}: ${taken.join('; ')}`;
      assert.equal(await written(listId), model.text(), `the rows after ${where}`);
      assert.equal(await count(`SELECT count(*) AS n FROM "Notifications" WHERE type = 'CONSENT_WITHDRAWN' AND meta ->> 'listId' = $1`, [listId]), model.notices, `the notices after ${where}`);
      assert.equal(await shownNow(), model.shown(), `the page after ${where}`);
    }
    const page = await shownNow();
    // Out of the class again: the page of a later run's list reads every pupil of it.
    await owner.query(`UPDATE "Users" SET "studentGroupId" = NULL WHERE id = $1`, [pupil.id]);
    return { state: model.latest()?.kind ?? 'MISSING', page, notices: model.notices };
  };

  await check('cq: a consent’s state after every answer is the rule’s, in the named orders and in random ones', async () => {
    const ask: Step = { do: 'ask' };
    const answer = (guardian: number, answered: Answer, question: number): Step => ({ do: 'answer', guardian: guardian - 1, question: question - 1, answer: answered });
    const staff = (kind: Kind): Step => ({ do: 'staff', kind });
    const unlink = (guardian: number): Step => ({ do: 'unlink', guardian: guardian - 1 });
    const link = (guardian: number): Step => ({ do: 'link', guardian: guardian - 1 });
    const yes = [ask, answer(1, 'YES', 1), answer(2, 'YES', 1)];
    // What happened, the steps, what the rows say in the end, what the page says, and the notices of a consent taken back.
    const named: Array<[string, Step[], Kind | 'MISSING', string, number]> = [
      ['a no, then a yes of both to a new question, then the other’s no to the first', [ask, answer(1, 'NO', 1), ask, answer(1, 'YES', 2), answer(2, 'YES', 2), answer(2, 'NO', 1)], 'WITHDRAWN', 'WITHDRAWN', 1],
      ['a guardian’s latest word is no while a newer question is all but answered', [ask, ask, answer(1, 'YES', 2), answer(1, 'NO', 1), answer(2, 'YES', 2)], 'DECLINED', 'DECLINED', 0],
      ['staff’s yes on paper after a no, then the other’s no', [ask, answer(1, 'NO', 1), staff('GRANTED'), answer(2, 'NO', 1)], 'WITHDRAWN', 'WITHDRAWN', 1],
      ['a withdrawal, staff’s yes on paper, then the other’s no', [...yes, answer(1, 'NO', 1), staff('GRANTED'), answer(2, 'NO', 1)], 'WITHDRAWN', 'WITHDRAWN', 2],
      ['the only one who can answer says no after a yes', [ask, answer(2, 'NO', 1), unlink(2), answer(1, 'YES', 1), answer(1, 'NO', 1)], 'WITHDRAWN', 'WITHDRAWN', 1],
      ['yes, no and yes on two questions leaves everyone’s latest word yes', [...yes, answer(1, 'NO', 1), ask, answer(1, 'YES', 2)], 'GRANTED', 'GRANTED', 1],
      ['a new guardian who has not answered holds a yes back', [...yes, answer(1, 'NO', 1), unlink(1), link(3), ask, answer(2, 'YES', 2)], 'WITHDRAWN', 'ASKED', 1],
      ['a yes to the old question does not get past a new guardian who has not answered', [ask, answer(1, 'YES', 1), unlink(1), link(3), ask, answer(2, 'YES', 1)], 'MISSING', 'ASKED', 0],
      ['an old yes is not enough after staff’s no', [ask, answer(1, 'YES', 1), staff('DECLINED'), ask, answer(2, 'YES', 2)], 'DECLINED', 'ASKED', 0],
      ['and a yes to the question after it is', [ask, answer(1, 'YES', 1), staff('DECLINED'), ask, answer(2, 'YES', 2), answer(1, 'YES', 2)], 'GRANTED', 'GRANTED', 0],
      ['another no after a consent taken back is not a refusal', [...yes, answer(1, 'NO', 1), answer(2, 'NO', 1)], 'WITHDRAWN', 'WITHDRAWN', 1],
      ['a no taken back while a new guardian has not answered: the earlier consent counts again, and the page waits for the new one', [...yes, answer(2, 'NO', 1), unlink(1), link(3), ask, answer(2, 'YES', 1)], 'GRANTED', 'ASKED', 1],
      ['a no to a new question after a no is written again, so the page does not wait for the other', [ask, answer(1, 'NO', 1), ask, answer(1, 'NO', 2)], 'DECLINED', 'DECLINED', 0],
      ['a no to a new question after a consent taken back reads as a refusal of it', [...yes, answer(1, 'NO', 1), ask, answer(1, 'NO', 2)], 'DECLINED', 'DECLINED', 1],
      ['a no to the old question while a newer one waits turns a consent taken back into a refusal', [...yes, answer(1, 'NO', 1), ask, answer(2, 'NO', 1)], 'DECLINED', 'DECLINED', 1],
      ['the other’s no to the old question while nobody has answered the newer one', [ask, answer(1, 'NO', 1), ask, answer(2, 'NO', 1)], 'DECLINED', 'DECLINED', 0],
      ['the other’s yes to a new question while the one who said no has not answered it', [ask, answer(1, 'NO', 1), ask, answer(2, 'YES', 2)], 'DECLINED', 'ASKED', 0],
      ['a yes after the second no takes both rows of the noes back', [ask, answer(1, 'NO', 1), ask, answer(1, 'NO', 2), answer(1, 'YES', 2)], 'MISSING', 'ASKED', 0],
    ];
    for (const [index, [what, steps, state, page, notices]] of named.entries()) {
      assert.deepEqual(await play(`n${index + 1}`, steps), { state, page, notices }, what);
    }

    // A generator of its own with a fixed seed, so a failure is the same every run; PROBE_CONSENT_SEED and PROBE_CONSENT_RUNS explore.
    let seed = Number(process.env['PROBE_CONSENT_SEED'] ?? 20270102);
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * n);
    };
    const runs = Number(process.env['PROBE_CONSENT_RUNS'] ?? 60);
    for (let run = 0; run < runs; run++) {
      const steps: Step[] = [ask];
      let asked = 1;
      for (let i = 0, length = 5 + below(9); i < length; i++) {
        const pick = below(100);
        if (pick < 10) {
          steps.push(ask);
          asked += 1;
        } else if (pick < 70) steps.push({ do: 'answer', guardian: below(3), question: below(asked), answer: below(2) ? 'YES' : 'NO' });
        else if (pick < 84) steps.push(staff((['GRANTED', 'DECLINED', 'WITHDRAWN'] as const)[below(3)]!));
        else if (pick < 91) steps.push({ do: 'unlink', guardian: below(3) });
        else if (pick < 98) steps.push({ do: 'link', guardian: below(3) });
        else steps.push({ do: 'close' });
      }
      await play(`r${run}`, steps);
    }
  });

  await check('cr: a pupil of age: left out of the ask and of the guardians’ answers, marked on the list, and Ny elev says what the list says', async () => {
    await owner.query(`UPDATE "AckRequests" SET "createdAt" = "createdAt" - interval '2 hours' WHERE "schoolId" = $1`, [s]);
    const list = (await consents.createList({ classId: cl1, title: 'Myndig', body: 'Jag samtycker till fotografering.' }, asT2)).id;
    // Both are asked about while they are young: p1 (g1 and g2) and p2 (g1).
    const { requestId } = await consents.ask(list, { studentIds: [p1.id, p2.id] }, asT2);
    // And one question about p1 alone.
    const aloneList = (await consents.createList({ classId: cl1, title: 'Myndig ensam', body: 'Jag samtycker.' }, asT2)).id;
    const alone = (await consents.ask(aloneList, { studentIds: [p1.id] }, asT2)).requestId;
    const overview = async (id: string, who = asT2) => {
      const item = (await ack.list(who)).items.find((one) => one.id === id)!;
      return [item.pupils, item.met, item.waiting, item.allOfAge];
    };
    const onboarding = new PupilOnboardingService(api);
    const left = async () =>
      (await onboarding.read(p1.id, asAdmin)).remaining.flatMap((step) => ('listId' in step && step.listId === list ? [step.code] : []));
    const onList = async (who = asT2) =>
      (await consents.detail(list, who)).rows
        .filter((row) => /^p[12] /.test(row.name))
        .map((row) => [row.name.split(' ')[0], row.ofAge, row.state])
        .sort();
    assert.deepEqual(await left(), []);
    await owner.query(`INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES ($1, $3, $4::date), ($2, $3, $4::date)`, [p1.id, p3.id, s, today]);
    try {
      // The overview counts no pupil of age, as the request's page does; one about such a pupil alone says so.
      assert.deepEqual(await overview(requestId), [1, 0, 1, false]);
      assert.deepEqual(await overview(alone), [0, 0, 0, true]);
      // A pupil who is not on the list is no question of theirs, of age or not: 422, not a try again.
      await assert.rejects(() => consents.ask(list, { studentIds: [p3.id] }, asAdmin), refusedWith(422, 'CONSENT_PUPIL_NOT_ON_LIST'));
      assert.deepEqual(await onList(), [['p1', true, 'MISSING'], ['p2', false, 'ASKED']]);
      // A reader of the list is told of no pupil of age, and sees the same answers.
      assert.deepEqual(await onList(asLasare), [['p1', false, 'MISSING'], ['p2', false, 'ASKED']]);
      assert.deepEqual(await left(), ['CONSENT_NOT_RECORDED']);
      const own = (await ack.mine(asG(g1))).items.find((item) => item.id === requestId)!;
      assert.deepEqual(own.children.map((child) => [child.name.split(' ')[0], child.ofAge]).sort(), [['p1', true], ['p2', false]]);
      await assert.rejects(() => agree(requestId, g2), refusedWith(409, 'ACK_PUPIL_OF_AGE'));
      await assert.rejects(() => ack.decline(requestId, asG(g2)), refusedWith(409, 'ACK_PUPIL_OF_AGE'));
      await agree(requestId, g1);
      assert.deepEqual(await onList(), [['p1', true, 'MISSING'], ['p2', false, 'GRANTED']]);
      assert.deepEqual(await overview(requestId), [1, 1, 0, false]);
      const staff = (await ack.detail(requestId, asT2)).pupils;
      assert.deepEqual(staff.map((pupil) => [pupil.name.split(' ')[0], pupil.ofAge]).sort(), [['p1', true], ['p2', false]]);

      // A new question leaves the pupil of age out and says how many; with nobody else chosen there is none to send.
      await assert.rejects(() => consents.ask(list, { studentIds: [p1.id] }, asT2), refusedWith(422, 'CONSENT_ALL_OF_AGE'));
      const other = (await consents.createList({ classId: cl1, title: 'Myndig igen', body: 'Jag samtycker.' }, asT2)).id;
      const sent = await consents.ask(other, { studentIds: [p1.id, p2.id] }, asT2);
      assert.deepEqual([sent.pupils, sent.ofAge], [1, 1]);
      assert.equal(await count(`SELECT count(*) AS n FROM "AckReceipts" WHERE "requestId" = $1 AND "studentId" = $2`, [sent.requestId, p1.id]), 0);
    } finally {
      await owner.query(`DELETE FROM "PupilAdultDates" WHERE "userId" IN ($1, $2)`, [p1.id, p3.id]);
    }
  });

  await check('cs: a consent that stands is taken back after its list has ended and after the pupil has left, the guardian’s card says it beside a yes, and nothing else is written on such a list or pupil (D10)', async () => {
    await owner.query(`UPDATE "AckRequests" SET "createdAt" = "createdAt" - interval '2 hours' WHERE "schoolId" = $1`, [s]);
    const card = async (requestId: string, guardian = g1) =>
      (await ack.mine(asG(guardian))).items.find((item) => item.id === requestId)!;
    const staffNoOf = async (requestId: string, guardian = g1) =>
      (await card(requestId, guardian)).children.map((child) => [child.name.split(' ')[0], child.staffNo]).sort();
    const rowOf = async (listId: string, name: string, who = asT2) => (await consents.detail(listId, who)).rows.find((r) => r.name.startsWith(name))!;

    // A list that has ended: the consent given in the app can be taken back, and nothing else can be written.
    const ended = (await consents.createList({ classId: cl1, title: 'Avslutad', body: 'Jag samtycker.' }, asT2)).id;
    const { requestId } = await consents.ask(ended, { studentIds: [p2.id] }, asT2);
    await agree(requestId, g1);
    await consents.close(ended, asT2);
    assert.deepEqual([(await rowOf(ended, 'p2')).canWrite, (await rowOf(ended, 'p2')).canWithdraw, (await rowOf(ended, 'p4')).canWithdraw], [false, true, false]);
    assert.deepEqual(await staffNoOf(requestId), [['p2', false]]);
    for (const kind of ['GRANTED', 'DECLINED'] as const) {
      await assert.rejects(() => consents.record(ended, { studentIds: [p2.id], kind }, asT2), refusedWith(409, 'CONSENT_LIST_CLOSED'));
    }
    await assert.rejects(() => consents.record(ended, { studentIds: [p4.id], kind: 'WITHDRAWN' }, asT2), refusedWith(409, 'CONSENT_LIST_CLOSED'));
    await assert.rejects(() => consents.record(ended, { studentIds: [p2.id, p4.id], kind: 'WITHDRAWN' }, asT2), refusedWith(409, 'CONSENT_LIST_CLOSED'));
    // A teacher who is not the pupil's mentor is answered alike whether or not a consent stands.
    for (const pupil of [p2, p4]) {
      await assert.rejects(() => consents.record(ended, { studentIds: [pupil.id], kind: 'WITHDRAWN' }, asT1), refusedWith(409, 'CONSENT_LIST_CLOSED'));
    }
    assert.deepEqual([(await rowOf(ended, 'p2')).state, (await rowOf(ended, 'p2')).history.length], ['GRANTED', 1]);
    // Two withdrawals at once: both read the consent as standing and both wait for the list, and the database reads the latest
    // answer again once it has the list.
    const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('consent-list:' || $1::text, 0))`, [ended]);
      const both = [asT2, asAdmin].map((who) =>
        consents.record(ended, { studentIds: [p2.id], kind: 'WITHDRAWN' }, who).then(() => 'written', (error: unknown) => error));
      const waiting = () =>
        count(`SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND wait_event = 'advisory' AND query LIKE '%ConsentEntries%'`);
      for (let attempt = 0; (await waiting()) < 2; attempt++) {
        assert.ok(attempt < 160, 'the two withdrawals did not both wait for the list');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await holder.query('COMMIT');
      const outcomes = await Promise.all(both);
      // Either of the two may have the list first; refusedWith asserts, so it is asked about the refused one alone.
      const refused = outcomes.filter((outcome) => outcome !== 'written');
      assert.equal(refused.length, 1, `two withdrawals at once: ${outcomes.map(String).join(' | ')}`);
      refusedWith(409, 'CONSENT_LIST_CLOSED')(refused[0]);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
    assert.deepEqual([(await rowOf(ended, 'p2')).state, (await rowOf(ended, 'p2')).canWithdraw, (await rowOf(ended, 'p2')).history.length], ['WITHDRAWN', false, 2]);
    await assert.rejects(() => consents.record(ended, { studentIds: [p2.id], kind: 'WITHDRAWN' }, asT2), refusedWith(409, 'CONSENT_LIST_CLOSED'));
    assert.deepEqual([(await card(requestId)).answer, (await card(requestId)).closed, await staffNoOf(requestId)], ['YES', true, [['p2', true]]]);

    // A pupil who is of age answers for themself, and the card says nothing of the school's answer about them.
    await owner.query(`INSERT INTO "PupilAdultDates" ("userId", "schoolId", "adultFrom") VALUES ($1, $2, $3::date)`, [p2.id, s, today]);
    try {
      assert.deepEqual(await staffNoOf(requestId), [['p2', false]]);
    } finally {
      await owner.query(`DELETE FROM "PupilAdultDates" WHERE "userId" = $1`, [p2.id]);
    }

    // A no written after the question is said beside a yes, also when the other guardian has said no to a later one; a question asked
    // after it says nothing.
    const open = (await consents.createList({ classId: cl1, title: 'Öppen', body: 'Jag samtycker.' }, asT2)).id;
    const first = (await consents.ask(open, { studentIds: [p1.id] }, asT2)).requestId;
    await agree(first, g1);
    await consents.record(open, { studentIds: [p1.id], kind: 'DECLINED' }, asT2);
    assert.deepEqual(await staffNoOf(first), [['p1', true]]);
    const second = (await consents.ask(open, { studentIds: [p1.id] }, asT2)).requestId;
    await agree(second, g1);
    assert.deepEqual(await staffNoOf(second), [['p1', false]]);
    await ack.decline(second, asG(g2));
    assert.deepEqual([await staffNoOf(first), await staffNoOf(second)], [[['p1', true]], [['p1', false]]]);

    // A pupil who has left: Drift takes the consent back, a teacher (who has no such mentee) does not, and no other answer is written.
    const left = (await consents.createList({ classId: cl1, title: 'Slutat', body: 'Jag samtycker.' }, asT2)).id;
    await consents.record(left, { studentIds: [p1.id], kind: 'GRANTED' }, asT2);
    await owner.query(`UPDATE "Users" SET "isActive" = false WHERE id = $1`, [p1.id]);
    try {
      assert.deepEqual([(await rowOf(left, 'p1', asAdmin)).canWrite, (await rowOf(left, 'p1', asAdmin)).canWithdraw], [false, true]);
      await assert.rejects(() => consents.record(left, { studentIds: [p1.id], kind: 'GRANTED' }, asAdmin), refusedWith(422, 'CHECKLIST_UNKNOWN_PUPIL'));
      await assert.rejects(() => consents.record(left, { studentIds: [p1.id], kind: 'WITHDRAWN' }, asT2), 'a teacher wrote an answer for a pupil who has left');
      assert.deepEqual(await consents.record(left, { studentIds: [p1.id], kind: 'WITHDRAWN' }, asAdmin), { written: 1 });
      assert.equal((await rowOf(left, 'p1', asAdmin)).state, 'WITHDRAWN');
      await assert.rejects(() => consents.record(left, { studentIds: [p1.id], kind: 'WITHDRAWN' }, asAdmin), refusedWith(422, 'CHECKLIST_UNKNOWN_PUPIL'));
    } finally {
      await owner.query(`UPDATE "Users" SET "isActive" = true, "studentGroupId" = $2 WHERE id = $1`, [p1.id, cl1]);
    }
  });

  await sweepChecklistorSchool(owner, marker);
  void asked;
}
