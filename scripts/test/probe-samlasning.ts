/**
 * Samläsning through the application Nest builds, against Postgres as the API role: a lesson two classes sit answers each class's post (src/common/lesson-posts.ts), in every
 * reader that asks how many lessons a post has left.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-samlasning.ts
 *
 * With AI_ENGINE_URL and AI_ENGINE_API_KEY naming a real engine of this tree, the last step runs *Generera* too; without them that step says it was not run.
 *
 *   (sl-a)  the engine is asked one lesson fewer for each class's post, is sent the shared lesson once, and both posts' distribution counts its day;
 *   (sl-b)  Att lägga has one brick fewer for each class, and none for a post that two shared terms answer;
 *   (sl-c)  the week of förläggningar and the post's dialog count the shared lesson: a second row for the class it is not of its own is one too many;
 *   (sl-d)  Håll resten lets go of the machine's lesson of the second class that the shared one now answers;
 *   (sl-e)  Lås upp leaves the class's spring lesson with the school: with the autumn it is samläst in, it runs the post's weeks;
 *   (sl-f)  Generera, with a real engine: neither class gets the shared lesson a second time.
 *   (sl-g)  a school whose förläggningar stood before the shared lesson counted: Kontrollera veckan, Generera and the dialog refuse with the shared lesson named (OVER_DEMAND_SHARED);
 *   (sl-h)  a block that counts a shared lesson one of its classes sits is refused with it named (BLOCK_PARTLY_LOCKED_BY_SHARED).
 *           With an engine, both then run Generera once the school has done what the sentence says.
 *   (sl-i)  a class with its own lessons beside the shared one gets more than the post gives: the check before a run and the one before a publication say which post, and
 *           nothing is refused.
 *
 * A school of its own, planted and dropped by this probe.
 */
import { strict as assert } from 'node:assert';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { parseDay } from '../../src/calendar/school-weeks';
import type { PrismaService } from '../../src/database/prisma.service';
import { readGateLessons, sharedOverFinding } from '../../src/publication/publication-gates.reader';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-samlasning';

let failures = 0;

function summarise(error: unknown): string {
  if (error instanceof HttpException) return `${error.name} ${error.getStatus()} ${JSON.stringify(error.getResponse())}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${summarise(error).replace(/\n/g, '\n     ')}`);
  }
}

const WORLD: World = {
  classes: [
    { key: '7A', grade: 7 },
    { key: '7B', grade: 7 },
    { key: '8A', grade: 8 },
  ],
  teachers: ['Idrott', 'Matte', 'Slöjd', 'Bild', 'Musik'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Idrott', 'Matematik', 'Slöjd', 'Bild', 'Musik'],
  lessons: [
    // One Idrott lesson of both classes, on Mondays, and Slöjd in two halves of the year: the autumn of both classes, the spring of 7B alone.
    { key: 'shared', class: '7A', extra: ['7B'], subject: 'Idrott', teacher: 'Idrott', room: 'R1', day: 1, start: '10:00', minutes: 60 },
    { key: 'autumn', class: '7A', extra: ['7B'], subject: 'Slöjd', teacher: 'Slöjd', room: 'R2', day: 2, start: '10:00', minutes: 60, endDate: '2026-12-20' },
    { key: 'spring', class: '7B', subject: 'Slöjd', teacher: 'Slöjd', room: 'R2', day: 2, start: '10:00', minutes: 60, startDate: '2026-12-21' },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '16:00' }],
  meals: [],
};

async function main(): Promise<void> {
  const engine = Boolean(process.env['AI_ENGINE_URL'] && process.env['AI_ENGINE_API_KEY']);
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  try {
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    process.env['AI_ENGINE_URL'] ??= 'http://127.0.0.1:1';
    process.env['AI_ENGINE_API_KEY'] ??= 'probe-key-for-no-engine-at-all';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    // AppModule first, as main.ts reads it (see probe-forlagda-poster.ts).
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      await run(owner, app, engine);
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error: unknown) => console.error(`the probe's school was not dropped: ${summarise(error)}`));
    await owner.end();
  }
  if (failures > 0) {
    console.error(`==> Samläsning probe FAILED: ${failures} step(s)`);
    process.exitCode = 1;
  } else {
    console.log('==> Samläsning probe passed');
  }
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext, engine: boolean): Promise<void> {
  const { PrismaService: Prisma } = await import('../../src/database/prisma.service');
  const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
  const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
  const { RequirementPlacementsService } = await import('../../src/requirement-placements/requirement-placements.service');
  const { FillReleaseService } = await import('../../src/board-fill/fill-release.service');
  const { WeekCheckService } = await import('../../src/optimization/week-check.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const api = resolve(Prisma) as PrismaService;
  const proxy = resolve(OptimizationProxyService);
  const tray = resolve(BoardTrayService);
  const week = resolve(RequirementPlacementsService);
  const release = resolve(FillReleaseService);
  const weekCheck = resolve(WeekCheckService);
  /** What Kontrollera veckan and then Generera say, each as its conflict lines with names. */
  const refusals = async () => {
    const checked = await weekCheck.check(year, w.caller);
    const generated = await proxy.triggerScheduling(year, w.caller);
    assert.equal(checked.verdict, 'IMPOSSIBLE', `Kontrollera veckan said ${checked.verdict}`);
    assert.equal(generated.status, 'INFEASIBLE', `Generera answered ${generated.status}`);
    return [checked.conflicts?.conflicts ?? [], generated.conflicts?.conflicts ?? []];
  };
  const runs = async () => {
    const answer = await proxy.triggerScheduling(year, w.caller);
    assert.ok(['OPTIMAL', 'FEASIBLE'].includes(answer.status), `Generera answered ${answer.status} ${JSON.stringify(answer.conflicts?.conflicts ?? '')}`);
  };

  const w = await plant(owner, SLUG, WORLD);
  const year = w.year;
  const groupName = new Map([...w.classId].map(([name, id]) => [id, name]));
  const subjectName = new Map([...w.subjectId].map(([name, id]) => [id, name]));
  const posts = new Map<string, string>();
  const post = async (cls: string, subject: string, teacher: string, lessons: number) => {
    const row = await owner.query<{ id: string }>(
      `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 60, 'ALL_WEEKS', now()) RETURNING id`,
      [w.school, year, w.subjectId.get(subject), w.classId.get(cls), w.teacherId.get(teacher), lessons],
    );
    posts.set(`${cls} ${subject}`, row.rows[0]!.id);
  };
  for (const cls of ['7A', '7B']) {
    await post(cls, 'Idrott', 'Idrott', 2);
    await post(cls, 'Matematik', 'Matte', 3);
  }
  await post('7B', 'Slöjd', 'Slöjd', 1);
  await owner.query(`UPDATE "Subjects" SET "maxLessonsPerDay" = 1 WHERE id = $1`, [w.subjectId.get('Idrott')]);

  const prepare = (options?: { holdGenerated: true }) => api.withRls(w.caller, (tx) => proxy.prepareSchedule(tx, year, w.caller, options));
  /** What the engine is asked, as `class subject` -> the post's entry. */
  const asked = async () => {
    const prepared = await prepare();
    assert.ok(prepared.ready, `the week was refused: ${JSON.stringify(prepared.ready ? null : prepared.refusal)}`);
    const real = new Map([...prepared.anonMaps.requirementAnonMap].map(([id, anon]) => [anon, id]));
    const nameOf = new Map([...posts].map(([name, id]) => [id, name]));
    return { prepared, entries: new Map(prepared.payload.requirements.map((entry) => [nameOf.get(real.get(entry.id) ?? entry.id)!, entry])) };
  };
  const mondayAndTuesday = async () => (await owner.query<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1`, [year])).rows.map((row) => row.id);

  await check('(sl-a) the engine is asked one lesson fewer for each class’s Idrott, is sent the shared lesson once, and both posts count its Monday', async () => {
    const { prepared, entries } = await asked();
    assert.equal(entries.get('7A Idrott')?.lessonsPerWeek, 1);
    assert.equal(entries.get('7B Idrott')?.lessonsPerWeek, 1);
    assert.equal(entries.get('7A Matematik')?.lessonsPerWeek, 3);
    assert.equal(entries.get('7B Matematik')?.lessonsPerWeek, 3);
    assert.equal(entries.get('7B Slöjd'), undefined, 'the two shared terms answer 7B Slöjd');
    assert.deepEqual(entries.get('7A Idrott')?.lockedDays, [1]);
    assert.deepEqual(entries.get('7B Idrott')?.lockedDays, [1]);
    const idrott = prepared.payload.fixedLessons.filter((lesson) => lesson.dayOfWeek === 1);
    assert.equal(idrott.length, 1, 'the shared lesson is sent once');
    assert.equal(idrott[0]!.extraGroupIds?.length, 1);
  });

  const bricksBy = async () => {
    const answer = await tray.trayOfYear(year, undefined, w.caller);
    const counted: Record<string, number> = {};
    for (const brick of answer.bricks) {
      const key = `${groupName.get(brick.studentGroupId)} ${subjectName.get(brick.subjectId)}`;
      counted[key] = (counted[key] ?? 0) + 1;
    }
    return { counted, tally: answer.tally };
  };

  await check('(sl-b) Att lägga has one Idrott brick per class, three Matematik each, and none for 7B Slöjd', async () => {
    const { counted, tally } = await bricksBy();
    assert.deepEqual(counted, { '7A Idrott': 1, '7B Idrott': 1, '7A Matematik': 3, '7B Matematik': 3 });
    assert.equal(tally.laid, 3, 'the shared Idrott lesson answers two posts and the terms one');
  });

  await check('(sl-c) the week and the dialog count the shared lesson: one förläggning for 7B Idrott stands, a second is one too many', async () => {
    const id = posts.get('7B Idrott')!;
    const row = (dayOfWeek: number) => ({ dayOfWeek, startTime: '13:00', minutes: 60, recurrence: 'ALL_WEEKS' as const });
    try {
      const one = await week.replace(id, { placements: [row(3)] }, w.caller);
      assert.deepEqual(one.verdicts.map((verdict) => verdict.ok), [true]);
      await assert.rejects(week.replace(id, { placements: [row(3), row(4)] }, w.caller), (error: unknown) => summarise(error).includes('OVER_DEMAND'));
      const listed = await week.listOfPost(id, w.caller);
      assert.deepEqual(listed.verdicts.map((verdict) => verdict.ok), [true]);
      const board = await week.boardOfYear(year, w.caller);
      const partsOf = (post: string) => board.posts.find((entry) => entry.id === posts.get(post))!.parts.map((part) => [part.count, part.locked, part.placed, part.left]);
      assert.deepEqual(partsOf('7B Idrott'), [[2, 1, 1, 0]]);
      assert.deepEqual(partsOf('7A Idrott'), [[2, 1, 0, 1]]);
    } finally {
      await week.replace(id, { placements: [] }, w.caller);
    }
  });

  await check('(sl-d) Håll resten lets go of the machine’s lesson of 7B Idrott that the shared one answers, and holds the other', async () => {
    const before = await mondayAndTuesday();
    for (const day of [3, 4]) {
      await owner.query(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, '13:00', '14:00', false, true, 'ALL_WEEKS', now())`,
        [w.school, year, w.subjectId.get('Idrott'), w.classId.get('7B'), w.teacherId.get('Idrott'), w.roomId.get('R3'), day],
      );
    }
    try {
      const prepared = await prepare({ holdGenerated: true });
      assert.ok(prepared.ready, `the week with held lessons was refused: ${JSON.stringify(prepared.ready ? null : (prepared.error ? summarise(prepared.error) : prepared.refusal))}`);
      assert.equal(prepared.heldLessons, 1);
      assert.equal(prepared.released.MORE_THAN_ASKED, 1);
    } finally {
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND NOT (id = ANY($2::uuid[]))`, [year, before]);
    }
  });

  await check('(sl-e) Lås upp leaves 7B’s spring lesson with the school: with the autumn it is samläst in, it runs the post’s weeks', async () => {
    const spring = w.lessonId.get('spring')!;
    const answer = await release.release({ academicYearId: year, lessonIds: [spring] }, w.caller);
    assert.equal(answer.released, 0);
    assert.deepEqual(answer.kept, [{ lessonId: spring, reason: 'CUT' }]);
  });

  await check('(sl-g) a förläggning saved before the shared lesson counted: Kontrollera veckan, Generera and the dialog name the lesson the class already gets', async () => {
    const id = posts.get('7B Idrott')!;
    for (const day of [3, 4]) {
      await owner.query(
        `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, recurrence, "updatedAt") VALUES ($1, $2, $3, '13:00', 60, 'ALL_WEEKS', now())`,
        [w.school, id, day],
      );
    }
    const named = { reason: 'OVER_DEMAND_SHARED', sharedSubject: 'Idrott', sharedClass: '7A', sharedDay: 1, sharedStart: '10:00', sharedEnd: '11:00', sharedMore: 0 };
    try {
      for (const lines of await refusals()) {
        assert.deepEqual(lines.map((line) => line.code), ['PLACEMENT_CANNOT_STAND', 'PLACEMENT_CANNOT_STAND']);
        for (const line of lines) for (const [key, value] of Object.entries(named)) assert.equal(line.params?.[key], value, `${key} is ${String(line.params?.[key])}`);
      }
      const listed = await week.listOfPost(id, w.caller);
      assert.deepEqual(listed.verdicts.map((verdict) => [verdict.ok, verdict.reason, verdict.params?.['sharedClass']]), [[false, 'OVER_DEMAND_SHARED', '7A'], [false, 'OVER_DEMAND_SHARED', '7A']]);
      if (engine) {
        // The sentence says the förläggning can be removed: with one of the two gone, the week is laid.
        await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "requirementId" = $1 AND "dayOfWeek" = 4`, [id]);
        await runs();
      }
    } finally {
      await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "requirementId" = $1`, [id]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isGenerated"`, [year]);
    }
  });

  await check('(sl-h) a block that counts a shared lesson one of its classes sits: Kontrollera veckan and Generera name it, and what the school can do', async () => {
    const lesson = (
      await owner.query<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 5, '10:00', '11:00', false, false, 'ALL_WEEKS', now()) RETURNING id`,
        [w.school, year, w.subjectId.get('Bild'), w.classId.get('8A'), w.teacherId.get('Bild')],
      )
    ).rows[0]!.id;
    await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [w.school, lesson, w.classId.get('7B')]);
    const block = (await owner.query<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Estet', now()) RETURNING id`, [w.school, year])).rows[0]!.id;
    await post('7B', 'Bild', 'Bild', 1);
    await post('7A', 'Musik', 'Musik', 1);
    const members = [posts.get('7B Bild')!, posts.get('7A Musik')!];
    await owner.query(`UPDATE "TeachingRequirements" SET "blockId" = $2 WHERE id = ANY($1::uuid[])`, [members, block]);
    try {
      for (const lines of await refusals()) {
        assert.deepEqual(lines.map((line) => line.code), ['BLOCK_PARTLY_LOCKED_BY_SHARED']);
        const params = lines[0]!.params ?? {};
        assert.deepEqual(
          [params['block'], params['forClass'], params['sharedSubject'], params['sharedClass'], params['sharedDay'], params['sharedStart'], params['other']],
          ['Estet', '7B', 'Bild', '8A', 5, '10:00', 'NONE'],
        );
      }
      if (engine) {
        // The sentence says to take the class out of the shared lesson: with that done, the block is laid.
        await owner.query(`DELETE FROM "MasterLessonGroups" WHERE "masterLessonId" = $1`, [lesson]);
        await runs();
      }
    } finally {
      await owner.query(`DELETE FROM "TeachingRequirements" WHERE id = ANY($1::uuid[])`, [members]);
      await owner.query(`DELETE FROM "TeachingBlocks" WHERE id = $1`, [block]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1 OR ("academicYearId" = $2 AND "isGenerated")`, [lesson, year]);
    }
  });

  await check('(sl-i) two locked Idrott lessons of 7B’s own beside the shared one: the check before a run says 7B Idrott has three and gives two, and refuses nothing', async () => {
    const before = await mondayAndTuesday();
    for (const day of [3, 4]) {
      await owner.query(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, '13:00', '14:00', true, false, 'ALL_WEEKS', now())`,
        [w.school, year, w.subjectId.get('Idrott'), w.classId.get('7B'), w.teacherId.get('Idrott'), w.roomId.get('R3'), day],
      );
    }
    const expected = [{ groupName: '7B', subjectName: 'Idrott', has: 3, gives: 2, shared: [{ className: '7A', dayOfWeek: 1, startTime: '10:00', endTime: '11:00' }] }];
    try {
      const prepared = await prepare();
      assert.ok(prepared.ready, `the week was refused: ${JSON.stringify(prepared.ready ? null : prepared.refusal)}`);
      assert.deepEqual(prepared.overPosts, expected);
      if (engine) {
        const checked = await weekCheck.check(year, w.caller);
        assert.notEqual(checked.verdict, 'IMPOSSIBLE');
        assert.deepEqual(checked.overPosts, expected);
      }
      // The check before a publication says the same, read as the API role, and asks nothing.
      const range = (await owner.query<{ from: string; to: string }>(`SELECT to_char("startDate", 'YYYY-MM-DD') AS "from", to_char("endDate", 'YYYY-MM-DD') AS "to" FROM "AcademicYears" WHERE id = $1`, [year])).rows[0]!;
      const published = await api.withRls(w.caller, async (tx) => {
        const client = tx as PrismaClient;
        return sharedOverFinding(client, { id: year, startDate: parseDay(range.from), endDate: parseDay(range.to) }, await readGateLessons(client, year));
      });
      assert.deepEqual(published.entries, [{ label: 'Idrott · 7B: 3 lektioner i veckan, posten ger 2 (samläst med 7A mån 10:00–11:00)', groupId: w.classId.get('7B') }]);
    } finally {
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND NOT (id = ANY($2::uuid[]))`, [year, before]);
    }
  });

  if (!engine) {
    console.log('--   (sl-f) not run: no AI_ENGINE_URL and AI_ENGINE_API_KEY name an engine');
    return;
  }
  await check('(sl-f) Generera with the engine: each class has two Idrott lessons, the shared one among them, on two days', async () => {
    const answer = await proxy.triggerScheduling(year, w.caller);
    assert.ok(['OPTIMAL', 'FEASIBLE'].includes(answer.status), `Generera answered ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    const rows = (
      await owner.query<{ subject: string; day: number; groups: string[] }>(
        `SELECT s.name AS subject, m."dayOfWeek" AS day, ARRAY[g.name] || ARRAY(SELECT x.name FROM "MasterLessonGroups" mg JOIN "StudentGroups" x ON x.id = mg."studentGroupId" WHERE mg."masterLessonId" = m.id) AS groups
           FROM "MasterLessons" m JOIN "Subjects" s ON s.id = m."subjectId" JOIN "StudentGroups" g ON g.id = m."studentGroupId" WHERE m."academicYearId" = $1 AND NOT m."isParked"`,
        [year],
      )
    ).rows;
    for (const cls of ['7A', '7B']) {
      const idrott = rows.filter((row) => row.subject === 'Idrott' && row.groups.includes(cls));
      assert.equal(idrott.length, 2, `${cls} has ${idrott.length} Idrott lessons`);
      assert.equal(new Set(idrott.map((row) => row.day)).size, 2, `${cls}'s Idrott lessons are on one day`);
      assert.equal(rows.filter((row) => row.subject === 'Matematik' && row.groups.includes(cls)).length, 3);
    }
  });
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
