/**
 * HOW LONG A PROPOSAL HOLDS THE EVENT LOOP, AND WHAT IT ANSWERS. The board as it stands in Provskolan is asked every round the dialog would ask of it (src/board-fill/fill-rounds.ts, the text of the dialog's own); nothing is taken in, so
 * the run can be repeated on the same board and its answers compared. Each proposal is timed, the longest stretch the process could not answer anything else in is noted (a timer every 5 ms: how late it
 * came), and the answer, without its times, is written to --out, one JSON line a proposal.
 *
 *   DIRECT_URL=<the owner> DATABASE_URL=<app_authenticated> npm run db:seed-provskola -- --reset [--week <file>]
 *   DIRECT_URL=… DATABASE_URL=… node_modules/.bin/ts-node --transpile-only scripts/bench/proposal-loop.ts [--move 30] [--budget 3600000] [--only 3] [--pick 2,2] [--pair] [--out answers.jsonl]
 *
 * --pick: these proposals only, by number, in this order. --pair: the first two asked at once, after each alone, as two schools would. A board with lessons left on it (for --move) is made by
 * scripts/bench/first-schedule-judge.ts --passes 0 --unlock.
 */
import { Logger } from '@nestjs/common';
import { appendFileSync, writeFileSync } from 'fs';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import { PrismaService } from '../../src/database/prisma.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { BoardFillService } from '../../src/board-fill/board-fill.service';
import { FILL_MAX_BRICKS } from '../../src/board-fill/dto/fill.dto';
import { bricksOfRound, planRounds, spanOfGroup } from '../../src/board-fill/fill-rounds';
import type { AuthenticatedUser } from '../../src/common/interfaces/authenticated-user.interface';

/** A tray brick, as the judge script reads it (the fields asked here). */
interface Brick {
  postId: string;
  teacherId: string | null;
  minutes: number;
  nth: number;
  card?: number;
  cannotPlace: 'BLOCK' | 'NO_TEACHER' | null;
}

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const has = (name: string): boolean => process.argv.includes(`--${name}`);

/** Timer drift while `body` runs: the longest stretch with no turn of the loop, and how many stretches were over 200 ms. */
async function watched<T>(body: () => Promise<T>): Promise<{ value: T; ms: number; longestStallMs: number; over200: number; stalledMs: number }> {
  const step = 5;
  let last = performance.now();
  let longest = 0;
  let over = 0;
  let stalled = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    const late = now - last - step;
    last = now;
    if (late > longest) longest = late;
    if (late > 200) over += 1;
    if (late > 50) stalled += late;
  }, step);
  const started = performance.now();
  try {
    const value = await body();
    // The last stretch: the body may end without the timer having had a turn since.
    await new Promise((resolve) => setTimeout(resolve, step * 2));
    return { value, ms: Math.round(performance.now() - started), longestStallMs: Math.round(longest), over200: over, stalledMs: Math.round(stalled) };
  } finally {
    clearInterval(timer);
  }
}

async function main(): Promise<void> {
  const ownerUrl = process.env['PROBE_OWNER_URL'] ?? process.env['DIRECT_URL'];
  if (!ownerUrl || !process.env['DATABASE_URL']) throw new Error('Set DIRECT_URL (or PROBE_OWNER_URL) to the table owner and DATABASE_URL to app_authenticated.');
  Logger.overrideLogger(['error']);
  const moveCap = Number(flag('move', '0'));
  const budgetMs = Number(flag('budget', '3600000'));
  const only = Number(flag('only', '0'));
  const out = flag('out', '');
  if (out) writeFileSync(out, '');

  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined } as never;
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => []), notifyUsers: async () => 0, deliverCommitted: async () => undefined } as never;
  const masters = new MasterLessonsService(api, realtime, notifications);
  const tray = new BoardTrayService(api, masters);
  const versions = new ScheduleVersionsService(api, notifications);
  const fill = new BoardFillService(api, tray, masters, new PossibleTimesService(api, masters), versions);
  fill.budgetMs = budgetMs;

  const admin = (await owner.query(`SELECT u.id, u."authId", u."schoolId" FROM "Users" u JOIN "Schools" s ON s.id = u."schoolId" WHERE s.slug = 'provskolan' AND u.role = 'SCHOOL_ADMIN'`)).rows[0];
  if (!admin) throw new Error('There is no provskolan: run npm run db:seed-provskola first.');
  const yearId: string = (await owner.query(`SELECT id FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`, [admin.schoolId])).rows[0].id;
  const user: AuthenticatedUser = { authId: admin.authId, role: Role.SCHOOL_ADMIN, userId: admin.id, schoolId: admin.schoolId, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false };
  const groupRows = (await owner.query(`SELECT id, name, "gradeLevel" FROM "StudentGroups" WHERE "schoolId" = $1`, [admin.schoolId])).rows as Array<{ id: string; name: string; gradeLevel: number | null }>;

  const board = (await tray.trayOfYear(yearId, undefined, user, { withGrades: true })) as unknown as { bricks: Brick[]; tally: { left: number }; groups: Array<{ studentGroupId: string; gradeSpan?: { min: number; max: number } | null }> };
  const sent = new Map(board.groups.map((group) => [group.studentGroupId, group.gradeSpan]));
  const groupById = new Map(groupRows.map((row) => [row.id, { name: row.name, gradeLevel: spanOfGroup(sent.get(row.id), row.gradeLevel)?.max ?? null }]));
  const layable = board.bricks.filter((brick) => (brick.card !== undefined ? true : !brick.cannotPlace));
  const rounds = planRounds(layable as never, groupById, FILL_MAX_BRICKS);
  const pick = flag('pick', '')
    .split(',')
    .filter(Boolean)
    .map(Number);
  const every = rounds
    .map((round) => bricksOfRound(round, layable as never, FILL_MAX_BRICKS, 0) as unknown as Brick[])
    .filter((list) => list.length > 0)
    .map((list) => ({ academicYearId: yearId, scope: 'BRICKS', bricks: list.map(({ postId, teacherId, minutes, nth }) => ({ postId, teacherId, minutes, nth })), ...(moveCap > 0 ? { mayMove: { max: moveCap } } : {}) }));
  const bodies = pick.length > 0 ? pick.map((number) => every[number - 1]!) : every.slice(0, only > 0 ? only : undefined);

  /** The answer without what depends on the clock. */
  const answerOf = (proposal: Awaited<ReturnType<BoardFillService['propose']>>): unknown => {
    const { stats: _stats, ...rest } = proposal as unknown as Record<string, unknown>;
    return rest;
  };
  const report = (label: string, result: { ms: number; longestStallMs: number; over200: number; stalledMs: number }, proposal: Awaited<ReturnType<BoardFillService['propose']>>): void => {
    console.log([label, `asked ${proposal.asked}`, `placed ${proposal.placed.length}`, `${result.ms} ms`, `längsta ${result.longestStallMs} ms`, `över200 ${result.over200}`, `stod ${result.stalledMs} ms`, proposal.truncated ? 'TIME' : ''].join('\t'));
    if (out) appendFileSync(out, `${JSON.stringify({ label, ms: result.ms, longestStallMs: result.longestStallMs, over200: result.over200, stalledMs: result.stalledMs, answer: answerOf(proposal) })}\n`);
  };

  console.log(`# ${bodies.length} förslag, move=${moveCap}, budget=${budgetMs}, brickor kvar ${board.tally.left}`);
  let worst = 0;
  for (const [at, body] of bodies.entries()) {
    const result = await watched(() => fill.propose(body as never, user));
    worst = Math.max(worst, result.longestStallMs);
    report(`förslag ${at + 1}`, result, result.value);
  }
  console.log(`# längsta stillestånd ${worst} ms`);
  if (has('pair') && bodies.length >= 2) {
    const both = await watched(async () =>
      Promise.all(
        bodies.slice(0, 2).map(async (body) => {
          const started = performance.now();
          const proposal = await fill.propose(body as never, user);
          return { proposal, ms: Math.round(performance.now() - started) };
        }),
      ),
    );
    for (const [at, one] of both.value.entries()) report(`två samtidigt, ${at + 1}`, { ms: one.ms, longestStallMs: both.longestStallMs, over200: both.over200, stalledMs: both.stalledMs }, one.proposal);
  }
  await owner.end();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
