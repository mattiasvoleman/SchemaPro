/**
 * M12: *Lägg det som går* på en hel skola, genom domaren. M10 (`first-schedule-fill.ts`) mätte planeraren över en vecka i minnet utan domare, databas, *Ta in* eller
 * versioner; det här kör SAMMA vecka som rader i en databas (prisma/provskola.ts, `npm run db:seed-provskola`) genom gatewayens egna tjänster, som webbens dialog
 * anropar dem: `BoardTrayService.trayOfYear`, `BoardFillService.propose` och `.apply` under radnivåskyddet som skolans administratör, med en version sparad före varje *Ta in*.
 *
 *   DIRECT_URL=<ägaren> DATABASE_URL=<app_authenticated> npm run db:seed-provskola -- --reset
 *   DIRECT_URL=<ägaren> DATABASE_URL=<app_authenticated> node_modules/.bin/ts-node --transpile-only scripts/bench/first-schedule-judge.ts [flaggor]
 *
 *   --budget 20000      förslagets tid i ms (tjänstens egen är 20 000; M10 mätte med 3 600 000 för att se planerarens egen tid)
 *   --move 30           *Får flytta* (högst så många lektioner) i passen över det som blev över; 0 = av (standard)
 *   --passes 6          högst så många pass över det som blev över; ett pass som inte lägger något avslutar körningen
 *   --reset             gör om provskolan först (npm run db:seed-provskola -- --reset), så att brädet är tomt; utan den körs den på brädet som det står
 *   --room-names mixed|by-type   med --reset: namnen på salarna (`Sal 01` i id:ns ordning, standard, eller `Gymnastiksal 1`: se PlanOptions.roomNames i prisma/provskola.ts)
 *   --group-years       med --reset: undervisningsgrupperna får ett eget värde i fältet *Årskurs* (som en skola som fyllt i det har). Sedan E15b räknar dialogen en grupps år ur medlemmarnas
 *                       klasser, och fältet gäller bara en grupp utan medlemmar, så flaggan ändrar inte vad som läggs (utan den har en undervisningsgrupp inget eget år, och det spelar ingen roll)
 *   --week <fil>        bygg provskolan ur en annan veckas dokument (se db:seed-provskola); filen läses, och namnges aldrig i utskriften
 *   --label <text>      en etikett på raderna (väljer vilken körning de hör till)
 *   --out rader.jsonl   en rad per förslag och en sammanfattning, som M10:s
 *
 * VAD SOM KÖRS. Det webbens dialog gör med *Hela skolan*: brickorna som går att lägga läses ur facket, `planRounds` (web/lib/fill-rounds.ts, E7c) delar dem i omgångar om
 * högst 160 brickor, en årskurs i taget med den högsta först, och varje omgång är ett förslag (`scope: BRICKS`), en version och ett *Ta in*. Efter omgångarna kommer *Föreslå det som
 * blev över*: det som finns kvar planeras i omgångar på nytt, tills ett pass inte lägger något. `onward` (fill-dialog.tsx) räknar vidare på samma sätt. Gruppernas år är de
 * facket skickar, som dialogen räknar dem (E15b: en undervisningsgrupp i sina medlemmars klassers år), så en omgång är det en schemaläggare får.
 *
 * VAD SOM INTE KÖRS. Ingen webbläsare och inget HTTP-lager: tjänsterna anropas direkt, så tiderna är tjänsternas, inte nätets, och en fråga som webben ställer mellan två
 * omgångar (att läsa facket igen) är samma anrop. Notiser och realtid är tomma (provskolan har inga vårdnadshavare och inga som lyssnar). Lasten på maskinen skrivs vid varje rad.
 */
import { execSync } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { appendFileSync, writeFileSync } from 'node:fs';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { BoardFillService } from '../../src/board-fill/board-fill.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { bricksOfRound, planRounds, spanOfGroup, type FillRound } from '../../web/lib/fill-rounds';

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback;
};
const has = (name: string): boolean => process.argv.includes(`--${name}`);
const uptime = (): string => execSync('uptime').toString().trim().replace(/^.*load averages?: /, 'load ');
const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The most a proposal and a Ta in hold (src/board-fill/dto/fill.dto.ts). */
const FILL_MAX_BRICKS = 160;

interface Brick {
  postId: string;
  nth: number;
  teacherId: string | null;
  minutes: number;
  studentGroupId: string;
  blockId: string | null;
  card?: number;
  cannotPlace: 'BLOCK' | 'NO_TEACHER' | null;
}

/** What the dialog's `layableAmong` does for the whole school: the bricks the fill lays (a block's cards whole, never a brick with no teacher). */
const layableOf = (bricks: readonly Brick[]): Brick[] => bricks.filter((brick) => (brick.card !== undefined ? true : !brick.cannotPlace));

async function main(): Promise<void> {
  const ownerUrl = process.env['PROBE_OWNER_URL'] ?? process.env['DIRECT_URL'];
  if (!ownerUrl || !process.env['DATABASE_URL']) throw new Error('Set DIRECT_URL (or PROBE_OWNER_URL) to the table owner and DATABASE_URL to app_authenticated.');
  Logger.overrideLogger(['error']);
  const budgetMs = Number(flag('budget', '20000'));
  const moveCap = Number(flag('move', '0'));
  const maxPasses = Number(flag('passes', '6'));
  const label = flag('label', '');
  const out = flag('out', '');
  const week = flag('week', '');
  if (out) writeFileSync(out, '');
  if (has('reset')) {
    const names = flag('room-names', '');
    try {
      execSync(`npm run --silent db:seed-provskola -- --reset${week ? ` --week ${JSON.stringify(week)}` : ''}${names ? ` --room-names ${names}` : ''}${has('group-years') ? ' --group-years' : ''}`, {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, DATABASE_URL: ownerUrl, DIRECT_URL: ownerUrl },
      });
    } catch (error) {
      // The reason the seed gave (a week it refuses, say) is the answer; the command line is not, since it names the week's file.
      const stderr = String((error as { stderr?: Buffer | string }).stderr ?? '');
      throw new Error(`The school was not made: ${stderr.split('\n').find((line) => line.startsWith('Seeding failed')) ?? (stderr.trim().slice(0, 400) || 'no reason given')}`);
    }
  }

  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined } as never;
  const notifications = {
    recipientsForLessons: async () => [],
    recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => []),
    notifyUsers: async () => 0,
    deliverCommitted: async () => undefined,
  } as never;
  const masters = new MasterLessonsService(api, realtime, notifications);
  const tray = new BoardTrayService(api, masters);
  const versions = new ScheduleVersionsService(api, notifications as never);
  const possible = new PossibleTimesService(api, masters);
  const fill = new BoardFillService(api, tray, masters, possible, versions);
  fill.budgetMs = budgetMs;

  const admin = (await owner.query(`SELECT u.id, u."authId", u."schoolId" FROM "Users" u JOIN "Schools" s ON s.id = u."schoolId" WHERE s.slug = 'provskolan' AND u.role = 'SCHOOL_ADMIN'`)).rows[0];
  if (!admin) throw new Error('There is no provskolan: run npm run db:seed-provskola first.');
  const yearId: string = (await owner.query(`SELECT id FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`, [admin.schoolId])).rows[0].id;
  const user: AuthenticatedUser = { authId: admin.authId, role: Role.SCHOOL_ADMIN, userId: admin.id, schoolId: admin.schoolId, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false };

  // The year each group's lessons count under in the report: a class's own, a teaching group's the lowest of its members' classes.
  const spanRows = (
    await owner.query(
      `SELECT g.id, coalesce(g."gradeLevel", min(c."gradeLevel")) AS grade
         FROM "StudentGroups" g
         LEFT JOIN "StudentGroupMembers" m ON m."studentGroupId" = g.id
         LEFT JOIN "Users" p ON p.id = m."studentId"
         LEFT JOIN "StudentGroups" c ON c.id = p."studentGroupId"
        WHERE g."schoolId" = $1 GROUP BY g.id, g."gradeLevel"`,
      [admin.schoolId],
    )
  ).rows as Array<{ id: string; grade: number | null }>;
  const gradeOfGroup = new Map(spanRows.map((row) => [row.id, row.grade]));
  // The groups as the web's list has them: a class has its year, a teaching group none of its own.
  const groupRows = (await owner.query(`SELECT id, name, "gradeLevel" FROM "StudentGroups" WHERE "schoolId" = $1`, [admin.schoolId])).rows as Array<{ id: string; name: string; gradeLevel: number | null }>;

  type Tray = { bricks: Brick[]; tally: { lessons: number; laid: number; left: number }; groups: Array<{ studentGroupId: string; left: number; gradeSpan?: { min: number; max: number } | null }> };
  const readTray = async (): Promise<Tray> => (await tray.trayOfYear(yearId, undefined, user, { withGrades: true })) as unknown as Tray;
  const named = (list: readonly Brick[]) => list.map(({ postId, teacherId, minutes, nth }) => ({ postId, teacherId, minutes, nth }));

  const first = await readTray();
  const all = first.tally.lessons;
  console.log(`# första schemat genom domaren ${new Date().toISOString()} label=${label} budget=${budgetMs} move=${moveCap} lektioner=${all} brickor=${first.bricks.length}`);
  console.log(['pass', 'omgång', 'år', 'bad_om', 'lagda', 'kvar', 'skäl', 'förslag_ms', 'taIn_ms', 'sammanlagt_lagda', 'last'].join('\t'));

  let run: { rounds: FillRound[]; planned: number; passAt: number; at: number; passed: number } = { rounds: [], planned: 0, passAt: 0, at: 0, passed: 0 };
  // A round's year of a group, as the dialog gives planRounds it in the whole school's fill: the highest of the years its pupils are in, which the tray sends (fill-dialog.tsx, roundGroups).
  const sent = new Map(first.groups.map((group) => [group.studentGroupId, group.gradeSpan]));
  const groupById = new Map(groupRows.map((row) => [row.id, { name: row.name, gradeLevel: spanOfGroup(sent.get(row.id), row.gradeLevel)?.max ?? null }]));

  let board = first;
  let layable = layableOf(board.bricks);
  const plan = () => planRounds(layable as never, groupById, FILL_MAX_BRICKS);
  run = { rounds: plan(), planned: 0, passAt: 0, at: 0, passed: 0 };
  run.planned = run.rounds.length;
  let pass = 0;
  let laidTotal = 0;
  let laidThisPass = 0;
  let proposals = 0;
  let totalProposeMs = 0;
  let totalApplyMs = 0;
  const reasonsTotal: Record<string, number> = {};
  const row = (record: Record<string, unknown>): void => {
    if (out) appendFileSync(out, `${JSON.stringify({ label, ...record })}\n`);
  };

  for (let guard = 0; guard < 200; guard += 1) {
    let round = run.rounds[run.at] ?? null;
    if (round === null) {
      // Föreslå det som blev över: what is left is planned in rounds of its own, while the last pass laid something.
      if (layable.length === 0 || pass >= maxPasses || (pass > 0 && laidThisPass === 0)) break;
      const more = plan();
      if (more.length === 0) break;
      pass += 1;
      laidThisPass = 0;
      run = { ...run, rounds: [...run.rounds, ...more], passAt: run.rounds.length, passed: 0 };
      round = run.rounds[run.at]!;
    }
    const list = bricksOfRound(round, layable as never, FILL_MAX_BRICKS, run.passed) as unknown as Brick[];
    if (list.length === 0) {
      run = { ...run, at: run.at + 1, passed: 0 };
      continue;
    }
    const moving = pass > 0 && moveCap > 0 ? { mayMove: { max: moveCap } } : {};
    const load = uptime();
    const startedAt = Date.now();
    const proposal = await fill.propose({ academicYearId: yearId, scope: 'BRICKS', bricks: named(list), ...moving } as never, user);
    const proposeMs = Date.now() - startedAt;
    proposals += 1;
    totalProposeMs += proposeMs;
    const reasons: Record<string, number> = {};
    for (const entry of proposal.left) reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
    for (const [reason, count] of Object.entries(reasons)) reasonsTotal[reason] = (reasonsTotal[reason] ?? 0) + count;

    let applyMs = 0;
    let laid = 0;
    let moved = 0;
    let versionId: string | null = null;
    let refused: string | null = null;
    if (proposal.placed.length > 0) {
      const t0 = Date.now();
      try {
        const applied = await fill.apply(
          {
            academicYearId: yearId,
            basis: proposal.basis,
            items: proposal.placed.map((entry) => {
              const moves = (proposal.moved ?? []).filter((move) => move.forBrick === entry.key);
              return {
                key: entry.key,
                dayOfWeek: entry.dayOfWeek,
                startTime: clock(entry.startMinutes),
                roomId: entry.roomId,
                ...(moves.length > 0 ? { moves: moves.map((move) => ({ lessonId: move.lessonId, dayOfWeek: move.to.dayOfWeek, startTime: clock(move.to.startMinutes), ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}) })) } : {}),
              };
            }),
            versionName: `Före påfyllning: ${round.grade === null ? 'grupper' : `åk ${round.grade}`}`,
          } as never,
          user,
        );
        laid = applied.laid.length;
        moved = applied.moved.length;
        versionId = applied.versionId;
      } catch (failure) {
        refused = failure instanceof Error ? `${failure.constructor.name}: ${failure.message}` : String(failure);
      }
      applyMs = Date.now() - t0;
      totalApplyMs += applyMs;
    }
    laidTotal += laid;
    laidThisPass += laid;
    board = await readTray();
    layable = layableOf(board.bricks);
    const roundNo = run.at + 1;
    console.log([pass, roundNo, round.grade ?? '-', list.length, laid, proposal.left.length, JSON.stringify(reasons), proposeMs, applyMs, laidTotal, load].join('\t'));
    row({ kind: 'round', pass, round: roundNo, grade: round.grade, groups: round.groupIds.length, asked: proposal.asked, placed: proposal.placed.length, laid, moved, left: proposal.left.length, reasons, truncated: proposal.truncated, stats: proposal.stats, proposeMs, applyMs, versionId, refused, laidTotal, load, classesWithoutBreak: proposal.classesWithoutBreak?.length ?? 0 });
    if (refused !== null) console.log(`# Ta in nekades: ${refused}`);
    const unlaid = Math.max(0, proposal.asked - laid);
    const sameClass = run.rounds[run.at]?.groupIds[0] === run.rounds[run.at + 1]?.groupIds[0];
    run = { ...run, at: run.at + 1, passed: sameClass ? run.passed + unlaid : 0 };
  }

  // The report: what stands on the board, and what is left, by year (a class's own, a teaching group's the lowest of its classes').
  const perGrade: Record<string, { lessons: number; left: number }> = {};
  const postRows = (await owner.query(`SELECT id, "studentGroupId", "lessonsPerWeek" FROM "TeachingRequirements" WHERE "schoolId" = $1`, [admin.schoolId])).rows as Array<{ id: string; studentGroupId: string; lessonsPerWeek: number }>;
  const gradeOfPost = new Map(postRows.map((post) => [post.id, String(gradeOfGroup.get(post.studentGroupId) ?? '?')]));
  for (const post of postRows) {
    const grade = gradeOfPost.get(post.id)!;
    perGrade[grade] = { lessons: (perGrade[grade]?.lessons ?? 0) + post.lessonsPerWeek, left: perGrade[grade]?.left ?? 0 };
  }
  for (const brick of board.bricks) {
    const grade = gradeOfPost.get(brick.postId) ?? '?';
    perGrade[grade] = { lessons: perGrade[grade]?.lessons ?? 0, left: (perGrade[grade]?.left ?? 0) + 1 };
  }
  const versionCount = Number((await owner.query(`SELECT count(*) AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [admin.schoolId])).rows[0].n);
  const summary = {
    label,
    budgetMs,
    moveCap,
    groupYears: has('group-years'),
    roomNames: flag('room-names', 'mixed'),
    lessons: all,
    laid: laidTotal,
    left: board.tally.left,
    // What stands on the board of what it asks, and not only what this run laid: a run without --reset starts on the board as it stands.
    onBoard: board.tally.laid,
    share: Number((board.tally.laid / all).toFixed(4)),
    proposals,
    passes: pass,
    plannedRounds: run.planned,
    versions: versionCount,
    proposeMsTotal: totalProposeMs,
    applyMsTotal: totalApplyMs,
    leftReasons: reasonsTotal,
    perGrade,
    load: uptime(),
  };
  console.log(`# ${JSON.stringify(summary)}`);
  row({ kind: 'summary', ...summary });
  await owner.end();
  // The services' pool stays open: the run is over.
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
