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
 *   --unlock            E17: *Lås upp omgången* (E13, `FillReleaseService`) efter varje *Ta in*: lektionerna som lades och flyttades lämnas till motorn, olåsta och maskinens, så att kedjan har något att flytta
 *   --make-room         E17: *Gör plats* på det som blev över, en bricka i taget som en person gör det: första tiden *I vägen* nämner, `SwapsService.suggest` med `makeRoom` (tre nivåer, annan ledig sal),
 *                       och förslaget tas in med `apply` (`forBrick` och `lay`). Tre handlingar för en lyckad bricka (tid, Gör plats, Tillämpa), två för en som inte gick
 *   --diagnose          E17, med --make-room: innan Gör plats lägger en bricka frågas planeraren om just den brickan (ett förslag som inte tas in), så att `plannerSaid` i `hand` och i raderna
 *                       visar om planeraren hade lagt den eller vilket skäl den gav, där Gör plats fann en tid
 *   --pick-room         E17, med --make-room: en bricka som läggs på en tid där inget står i vägen får en sal som en person väljer i fälten (`WhatFitsService.roomChoices`: den första lediga sal som
 *                       generatorn skulle välja); finns ingen läggs den utan sal, som annars. Utan flaggan läggs brickan i den sal förslaget har, och brickan har ingen
 *   --field-room        E17 (granskning g762), med --make-room: frågan om Gör plats ställs som läggformuläret ställer den (web/components/schedule/tray.tsx): först `WhatFitsService.roomChoices` för tiden, den bästa
 *                       lediga salen (state FREE, rank 1) skickas som brickans `roomId` in i `suggest` (som webben, med `otherRooms` och `limit` 8), och brickan läggs i förslagets sal. Finns ingen ledig sal
 *                       frågas brickan utan sal, som formuläret gör
 *   --times             E19: efter kedjan, för varje bricka som blev över, som läggformuläret: *Möjliga tider* (`PossibleTimesService`), den första tiden, salen som formuläret väljer (`roomChoices`) och
 *                       *Lägg* (`BoardTrayService.lay`), tills inget går
 *   --fits              E19: efter kedjan, dörren *Vad kan ligga här* (`WhatFitsService`): för varje tid på veckan (var halvtimme 08:00–16:00) frågas de brickor som blev över, och den första som får plats
 *                       läggs där, i den sal svaret anger eller den formuläret väljer; högst tre varv
 *   --sample-times N    E19: på det tomma brädet (före omgångarna), för N delar av brickorna spridda över facket: *Möjliga tider* (`PossibleTimesService`, de nio bästa tiderna), och för varje tid om en sal är ledig
 *                       då (`roomChoices`, första FREE). Ingenting läggs, och körningen slutar efter provet. Visar vad tidernas ordning gör med salarna där salarna inte är slut
 *   --stop-after-rounds K   E18: efter K omgångar (en årskurs i taget, den högsta först) slutar körningen, och med --sample-times görs provet på det som då ligger kvar i facket: salarna har då tagit slut olika
 *   --no-give-room      E19: frågorna *Möjliga tider* och *Vad kan ligga här* som de var före E19 (en bricka utan sal frågas inte efter någon sal, och inga tider sägs sakna sal): `PossibleTimesService.giveRoom` av
 *   --unlock-in-the-way E20 (b), med --make-room: när Gör plats svarar att en låst lektion står i vägen (`LOCKED_IN_THE_WAY`) trycker personen *Lämna de låsta till motorn* (webbens knapp i
 *                       Gör plats-listan): de låsta lektionerna bland dem som står där lämnas över (`FillReleaseService.release`, samma väg som *Lås upp omgången*), och samma tid frågas
 *                       om en gång. Utan flaggan frågas inte om, och en lektion handen lagt eller flyttat förblir låst
 *   --hand-over         E20 (b), med --make-room: en övre gräns och ingen knapp i produkten: allt handen lägger och flyttar lämnas till motorn direkt efteråt, som *Lämna lektionerna till motorn
 *                       när de är lagda* gör för *Ta in*. Det visar vad handens låsta lektioner kostar kedjan och Gör plats
 *   --again             E20 (a), efter --make-room: *Föreslå det som blev över* igen, som toasten efter en Gör plats erbjuder det: kedjans pass över det som blev över, på brädet som handen lämnade det
 *                       (med --move och --unlock som i första kedjan), tills ett pass inte lägger något
 *   --one-press         E21: efter handen (--make-room), *Lägg det som blev över, pass för pass* som dialogen kör det (src/board-fill/fill-passes.ts, samma text som web/lib/fill-passes.ts): pass efter pass över det som blev kvar, varje
 *                       omgång frågad ur facket som det står och tagen in med `apply` (och `release` med --unlock), tills ett pass inte lägger något eller högst `--one-press-cap` pass (6). Ett tryck
 *   --one-press-cap N   E21: taket på antalet pass i ett tryck (standard 6, dialogens FILL_PASSES_MAX)
 *   --week <fil>        bygg provskolan ur en annan veckas dokument (se db:seed-provskola); filen läses, och namnges aldrig i utskriften
 *   --label <text>      en etikett på raderna (väljer vilken körning de hör till)
 *   --out rader.jsonl   en rad per förslag och en sammanfattning, som M10:s
 *
 * VAD SOM KÖRS. Det webbens dialog gör med *Hela skolan*: brickorna som går att lägga läses ur facket, `planRounds` (src/board-fill/fill-rounds.ts, samma text som dialogens, E7c) delar dem i omgångar om
 * högst 160 brickor, en årskurs i taget med den högsta först, och varje omgång är ett förslag (`scope: BRICKS`), en version och ett *Ta in*. Efter omgångarna kommer *Föreslå det som
 * blev över*: det som finns kvar planeras i omgångar på nytt, tills ett pass inte lägger något. `onward` (fill-dialog.tsx) räknar vidare på samma sätt. Gruppernas år är de
 * facket skickar, som dialogen räknar dem (E15b: en undervisningsgrupp i sina medlemmars klassers år), så en omgång är det en schemaläggare får.
 *
 * STEGEN, KUMULATIVA I EN KÖRNING (E17): omgångarna (med `--unlock` släpps varje omgång efter sitt *Ta in*), *Föreslå det som blev över* (med `--move` är det kedjan, *Får flytta*), och sist `--make-room`.
 * Sammanfattningen ger tillståndet efter var och en (`afterRounds`, `afterChain`, `afterMakeRoom`: lagda, kvar, flyttade lektioner och tjänstetid), så en körning ger alla tre.
 * SALARNA LEKTIONERNA STÅR I (E18b): `census` räknar ur raderna när körningen är slut, och `censusAt` efter omgångarna, kedjan och handen, hur många lektioner vars ämne kräver en sort sal som står i
 * en sal av annan sort (`wrongKind`; domaren frågar ingen sort), hur många vanliga lektioner som står i en sal av en sort som något ämne kräver (`ordinaryInSpecial`) och hur många som saknar sal (`noRoom`).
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
import { FillReleaseService } from '../../src/board-fill/fill-release.service';
import { FILL_PASSES_MAX, runFillPasses, type FillPassPorts } from '../../src/board-fill/fill-passes';
import { bricksOfRound, planRounds, spanOfGroup, type FillRound } from '../../src/board-fill/fill-rounds';
import { WhatFitsService } from '../../src/calendar/what-fits.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { SwapsService } from '../../src/swaps/swaps.service';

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
  partKey: string;
  lessonId: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
  subjectId: string;
  minutes: number;
  studentGroupId: string;
  recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
  startDate: string | null;
  endDate: string | null;
  blockId: string | null;
  card?: number;
  cannotPlace: 'BLOCK' | 'NO_TEACHER' | null;
}

/** A time a left brick is blocked at, as the proposal says it (FillBlockedTime): the first is what a person reads under *I vägen*. */
interface BlockedTime {
  dayOfWeek: number;
  startMinutes: number;
}

/** What the dialog's `layableAmong` does for the whole school: the bricks the fill lays (a block's cards whole, never a brick with no teacher). */
const layableOf = (bricks: readonly Brick[]): Brick[] => bricks.filter((brick) => (brick.card !== undefined ? true : !brick.cannotPlace));

/**
 * How long the process could not answer anything else: the API would be the same process, so a stretch of pure counting holds up every other request. A timer every 20 ms notes how late it came;
 * stretches over 250 ms are counted. `stop` answers the figures with the processor seconds the run took.
 */
function watchTheLoop(): () => { longestStallMs: number; stallsOver250ms: number; stalledMs: number; cpuSeconds: number } {
  const step = 20;
  let last = Date.now();
  let longest = 0;
  let count = 0;
  let total = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    const late = now - last - step;
    last = now;
    if (late > longest) longest = late;
    if (late > 250) {
      count += 1;
      total += late;
    }
  }, step);
  const before = process.cpuUsage();
  return () => {
    clearInterval(timer);
    const used = process.cpuUsage(before);
    return { longestStallMs: longest, stallsOver250ms: count, stalledMs: total, cpuSeconds: Math.round((used.user + used.system) / 1e6) };
  };
}

async function main(): Promise<void> {
  const ownerUrl = process.env['PROBE_OWNER_URL'] ?? process.env['DIRECT_URL'];
  if (!ownerUrl || !process.env['DATABASE_URL']) throw new Error('Set DIRECT_URL (or PROBE_OWNER_URL) to the table owner and DATABASE_URL to app_authenticated.');
  Logger.overrideLogger(['error']);
  const budgetMs = Number(flag('budget', '20000'));
  const moveCap = Number(flag('move', '0'));
  const maxPasses = Number(flag('passes', '6'));
  const unlock = has('unlock');
  const makeRoom = has('make-room');
  const unlockInTheWay = has('unlock-in-the-way');
  const handOver = has('hand-over');
  const again = has('again');
  const onePress = has('one-press');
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
    childrenToName: async () => new Map(),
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
  const release = new FillReleaseService(api, masters, versions);
  const whatFits = new WhatFitsService(api, possible);
  const swaps = new SwapsService(api, masters, versions, realtime, notifications);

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

  const stopWatch = watchTheLoop();
  const first = await readTray();
  const all = first.tally.lessons;
  console.log(`# första schemat genom domaren ${new Date().toISOString()} label=${label} budget=${budgetMs} move=${moveCap} unlock=${unlock} makeRoom=${makeRoom} lektioner=${all} brickor=${first.bricks.length}`);
  console.log(['pass', 'omgång', 'år', 'bad_om', 'lagda', 'kvar', 'skäl', 'förslag_ms', 'taIn_ms', 'sammanlagt_lagda', 'last'].join('\t'));

  let run: { rounds: FillRound[]; planned: number; passAt: number; at: number; passed: number } = { rounds: [], planned: 0, passAt: 0, at: 0, passed: 0 };
  // A round's year of a group, as the dialog gives planRounds it in the whole school's fill: the highest of the years its pupils are in, which the tray sends (fill-dialog.tsx, roundGroups).
  const sent = new Map(first.groups.map((group) => [group.studentGroupId, group.gradeSpan]));
  const groupById = new Map(groupRows.map((row) => [row.id, { name: row.name, gradeLevel: spanOfGroup(sent.get(row.id), row.gradeLevel)?.max ?? null }]));

  /** Möjliga tider for a sample of the bricks left on the board (E19): is a room free at the best time, and at how many of the nine best? Nothing is laid, and the run ends. */
  const sampleTimes = async (tray: Tray): Promise<never> => {
    // Möjliga tider for a sample of the bricks on the board (E19): is a room free at the best time, and at how many of the nine best? The bricks are laid by nobody.
    possible.giveRoom = !has('no-give-room');
    const sampleOf = (brick: Brick) => ({
      academicYearId: yearId,
      studentGroupId: brick.studentGroupId,
      subjectId: brick.subjectId,
      minutes: brick.minutes,
      ...(brick.teacherId !== null ? { teacherId: brick.teacherId } : {}),
      ...(brick.coTeacherId !== null ? { coTeacherId: brick.coTeacherId } : {}),
      recurrence: brick.recurrence,
      ...(brick.startDate !== null ? { startDate: brick.startDate } : {}),
      ...(brick.endDate !== null ? { endDate: brick.endDate } : {}),
    });
    const parts: Brick[] = [];
    for (const entry of tray.bricks) if (entry.cannotPlace === null && !parts.some((other) => other.postId === entry.postId && other.teacherId === entry.teacherId && other.minutes === entry.minutes)) parts.push(entry);
    const wanted = Number(flag('sample-times', '0'));
    const stride = Math.max(1, Math.floor(parts.length / wanted));
    const sampled = parts.filter((_, index) => index % stride === 0).slice(0, wanted);
    const counts = { sampled: sampled.length, asked: 0, noOption: 0, firstHasRoom: 0, firstRoomless: 0, flaggedRoomless: 0, optionsWithRoom: 0, options: 0 };
    for (const brick of sampled) {
      const times = await possible.possibleTimes({ brick: sampleOf(brick), from: '07:00', to: '18:00', stepMinutes: 5, limit: 9 } as never, user);
      counts.asked += 1;
      if (times.options.length === 0) {
        counts.noOption += 1;
        continue;
      }
      for (const [index, option] of times.options.entries()) {
        const choices = await whatFits.roomChoices({ brick: sampleOf(brick), dayOfWeek: option.dayOfWeek, startTime: clock(option.startMinutes) } as never, user);
        const free = choices.rooms.some((room) => room.state === 'FREE' && room.rank === 1);
        counts.options += 1;
        if (free) counts.optionsWithRoom += 1;
        if (index === 0) {
          if (free) counts.firstHasRoom += 1;
          else counts.firstRoomless += 1;
          if (option.roomless) counts.flaggedRoomless += 1;
        }
      }
    }
    console.log(`# Möjliga tider på det tomma brädet (${possible.giveRoom ? 'efter' : 'före'} E19): ${JSON.stringify(counts)}`);
    if (out) appendFileSync(out, `${JSON.stringify({ label, kind: 'sample-times', giveRoom: possible.giveRoom, ...counts })}\n`);
    process.exit(0);
  };
  const stopAfterRounds = Number(flag('stop-after-rounds', '0'));
  if (Number(flag('sample-times', '0')) > 0 && stopAfterRounds === 0) await sampleTimes(first);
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
  let movedTotal = 0;
  let roomlessTotal = 0;
  let releasedTotal = 0;
  let keptFromRelease = 0;
  let releaseMs = 0;
  /** What stands and is left at the end of a step, and what the step cost in the services' time. */
  const state = (): { laid: number; left: number; moved: number } => ({ laid: board.tally.laid, left: board.tally.left, moved: movedTotal });
  let afterRounds: { laid: number; left: number; moved: number; proposeMs: number; applyMs: number } | null = null;
  // THE ROOMS THE LESSONS STAND IN (E18b): what the judge does not check (it asks no kind of room), counted from the rows. `wrongKind`: a lesson of a subject that demands a kind of room that stands in a room
  // of another kind (what `roomAllowed` refuses); `ordinaryInSpecial`: a lesson of a subject that demands none that stands in a room of a kind that some subject demands; `noRoom`: a lesson with no room.
  type Census = { lessons: number; wrongKind: number; ordinaryInSpecial: number; noRoom: number };
  const censusOf = async (): Promise<Census> =>
    (
      await owner.query(
        `SELECT count(*)::int AS lessons,
                count(*) FILTER (WHERE s."requiredRoomTypeId" IS NOT NULL AND ml."roomId" IS NOT NULL AND r."roomTypeId" IS DISTINCT FROM s."requiredRoomTypeId")::int AS "wrongKind",
                count(*) FILTER (WHERE s."requiredRoomTypeId" IS NULL AND r."roomTypeId" IN (SELECT "requiredRoomTypeId" FROM "Subjects" WHERE "schoolId" = $1 AND "requiredRoomTypeId" IS NOT NULL))::int AS "ordinaryInSpecial",
                count(*) FILTER (WHERE ml."roomId" IS NULL)::int AS "noRoom"
           FROM "MasterLessons" ml
           JOIN "Subjects" s ON s.id = ml."subjectId"
           LEFT JOIN "Rooms" r ON r.id = ml."roomId"
          WHERE ml."schoolId" = $1 AND ml."academicYearId" = $2 AND NOT ml."isParked"`,
        [admin.schoolId, yearId],
      )
    ).rows[0] as Census;
  /** The census after each step (the rounds, the chain, the hand), so that what each step put in a room of another kind can be told (DEPLOYMENT §35.23). */
  const censusAt: Record<string, Census> = {};
  /** What the last proposal said was blocking each brick it left, by the brick's part: the list a person reads once (the dialog does not ask again after each hand action). */
  const blockedOf = new Map<string, BlockedTime[]>();
  const partOf = (brick: Pick<Brick, 'postId' | 'teacherId' | 'minutes'>): string => `${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}`;
  const row = (record: Record<string, unknown>): void => {
    if (out) appendFileSync(out, `${JSON.stringify({ label, at: Date.now(), ...record })}\n`);
  };

  /** The most passes over what is left that may have been made: a run again (--again) is given as many as the first. */
  let passCap = maxPasses;
  /** Pass over pass, round over round, until what is left is laid or a pass lays nothing: the dialog's *Föreslå det som blev över*, pressed until it is no use. */
  const chainPasses = async (): Promise<void> => {
  for (let guard = 0; guard < 200; guard += 1) {
    if (stopAfterRounds > 0 && run.at >= stopAfterRounds) {
      board = await readTray();
      console.log(`# Stannar efter ${run.at} omgångar: ${board.tally.laid} lagda, ${board.tally.left} kvar`);
      if (Number(flag('sample-times', '0')) > 0) await sampleTimes(board);
      process.exit(0);
    }
    let round = run.rounds[run.at] ?? null;
    if (round === null) {
      // Föreslå det som blev över: what is left is planned in rounds of its own, while the last pass laid something.
      if (afterRounds === null) {
        afterRounds = { ...state(), proposeMs: totalProposeMs, applyMs: totalApplyMs };
        censusAt['rounds'] = await censusOf();
      }
      if (layable.length === 0 || pass >= passCap || (pass > 0 && laidThisPass === 0)) break;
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
    for (const entry of proposal.left) {
      reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
      const times = (entry as unknown as { inTheWay?: Array<{ dayOfWeek: number; startMinutes: number }> }).inTheWay;
      const known = (list: Brick[]) => list.find((brick) => `${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}|${brick.nth}` === entry.key);
      const left = known(list);
      if (left && times && times.length > 0) blockedOf.set(partOf(left), times.map(({ dayOfWeek, startMinutes }) => ({ dayOfWeek, startMinutes })));
    }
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
        roomlessTotal += applied.laid.filter((entry) => entry.noRoom).length;
        moved = applied.moved.length;
        movedTotal += moved;
        versionId = applied.versionId;
        if (unlock) {
          // Lås upp omgången, as the dialog does after a Ta in: the lessons it laid and the ones it moved are handed to the engine.
          const handed = [...applied.laid.map((entry) => entry.lessonId), ...applied.moved];
          if (handed.length > 0) {
            const r0 = Date.now();
            const result = await release.release({ academicYearId: yearId, lessonIds: [...new Set(handed)], versionName: 'Lås upp omgången' } as never, user);
            releaseMs += Date.now() - r0;
            releasedTotal += result.released;
            keptFromRelease += result.kept.length;
          }
        }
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
  };
  await chainPasses();

  const afterChain = { ...state(), proposeMs: totalProposeMs, applyMs: totalApplyMs, passes: pass };
  censusAt['chain'] = await censusOf();

  // GÖR PLATS på det som blev över, en bricka i taget som en person gör det (E17): under *I vägen* står de första tiderna som hålls av något; personen väljer en, trycker *Gör plats* och
  // *Tillämpa*. Listan läses en gång (dialogen frågar inte om efter varje handling), men brickan, dess del och dess nyckel läses ur facket varje gång: en lagd bricka numrerar om resten.
  // `proposed`: the proposals Gör plats made (one with a place for the brick); `applyRefused`: those the judge refused at Tillämpa (nothing written: the moves go with the lay), by the code the gateway gave.
  const hand = {
    parts: 0,
    noTime: 0,
    asked: 0,
    noProposal: 0,
    proposed: 0,
    free: 0,
    laid: 0,
    /** Of the bricks laid, the ones laid with no room (`Utan sal`): the answer's `lay.roomId` is the brick's own room, and a brick has none. */
    noRoom: 0,
    moves: 0,
    applyRefused: 0,
    applyRefusedBy: {} as Record<string, number>,
    suggestFailed: 0,
    stuckBy: {} as Record<string, number>,
    /** --pick-room: of the bricks laid at a time nothing stood in, those that were given a free room, and those where no room that the generator would choose was free. */
    roomPicked: 0,
    noRoomFree: 0,
    /** --field-room: of the questions, those asked with the room the form's field shows (the best free room at the time), and those asked with none because no room was free then. */
    askedWithRoom: 0,
    askedNoFreeRoom: 0,
    /** --field-room: of the proposals, those whose lay keeps the room asked with, those that give another, and those that give none though one was asked with. */
    layKept: 0,
    layChanged: 0,
    layDropped: 0,
    /** --diagnose: what the planner says of each brick Gör plats lays, asked just before: `PLACED` (it would have laid it), or its reason. */
    plannerSaid: {} as Record<string, number>,
    actions: 0,
    suggestMs: 0,
    applyMs: 0,
    byDepth: {} as Record<string, number>,
    /** --unlock-in-the-way: the questions that stopped on a locked lesson and were asked again after the button, the lessons it handed over and the gateway kept, and the bricks that were then laid. */
    unlockAsked: 0,
    unlockedLessons: 0,
    unlockKept: 0,
    unlockProposed: 0,
    unlockLaid: 0,
    /** --unlock-in-the-way: the questions that stopped on a locked lesson where the web would not offer the button, since the hand-over keeps a lesson that holds the time (g768b M1). */
    unlockNotOffered: 0,
    /** --hand-over: the lessons the hand laid or moved that were handed to the engine at once, and the ones the gateway kept. */
    handedOver: 0,
    handedKept: 0,
  };
  /** What *Lås upp omgången* does for a list of lessons (the route the buttons call), counted into the hand's own figures. */
  const handOverTo = async (ids: readonly string[], name: string): Promise<{ released: number; kept: number }> => {
    const result = await release.release({ academicYearId: yearId, lessonIds: [...new Set(ids)], versionName: name } as never, user);
    return { released: result.released, kept: result.kept.length };
  };
  const codeOf = (failure: unknown): string => {
    const body = typeof (failure as { getResponse?: unknown }).getResponse === 'function' ? ((failure as { getResponse: () => unknown }).getResponse() as { code?: string; params?: { reason?: string } }) : null;
    const code = body?.code ?? (failure instanceof Error ? failure.constructor.name : 'UNKNOWN');
    return body?.params?.reason ? `${code}:${body.params.reason}` : code;
  };
  const slotBody = (slot: { dayOfWeek: number; startMinutes: number; endMinutes: number }) => ({ dayOfWeek: slot.dayOfWeek, startTime: clock(slot.startMinutes), endTime: clock(slot.endMinutes) });
  const subjectOf = (brick: Brick) => ({
    academicYearId: yearId,
    studentGroupId: brick.studentGroupId,
    subjectId: brick.subjectId,
    minutes: brick.minutes,
    ...(brick.teacherId !== null ? { teacherId: brick.teacherId } : {}),
    ...(brick.coTeacherId !== null ? { coTeacherId: brick.coTeacherId } : {}),
    recurrence: brick.recurrence,
    ...(brick.startDate !== null ? { startDate: brick.startDate } : {}),
    ...(brick.endDate !== null ? { endDate: brick.endDate } : {}),
  });
  // MÖJLIGA TIDER och VAD KAN LIGGA HÄR (E19), efter kedjan och före Gör plats: det en person gör med verktygen som frågar efter en tid, och som lägger brickan i en sal som formuläret väljer.
  possible.giveRoom = !has('no-give-room');
  const tools = {
    giveRoom: possible.giveRoom,
    times: { parts: 0, asked: 0, none: 0, firstRoomless: 0, laid: 0, laidRoom: 0, laidNoRoom: 0, refused: 0, refusedBy: {} as Record<string, number>, askMs: 0 },
    fits: { asks: 0, fitting: 0, laid: 0, laidRoom: 0, laidNoRoom: 0, firstWasRoomless: 0, refused: 0, refusedBy: {} as Record<string, number>, askMs: 0, passes: 0 },
  };
  /** As the form lays: the room the gateway's answer names, else the best free room at the time (`roomChoices`), else none; judged as a hand edit is. */
  const layAs = async (brick: Brick, dayOfWeek: number, startMinutes: number, answered: string | null): Promise<{ ok: true; noRoom: boolean } | { ok: false; code: string }> => {
    let room = answered;
    if (room === null) {
      const choices = await whatFits.roomChoices({ brick: subjectOf(brick), dayOfWeek, startTime: clock(startMinutes) } as never, user);
      room = choices.rooms.find((entry) => entry.state === 'FREE' && entry.rank === 1)?.roomId ?? null;
    }
    try {
      const laid = await tray.lay(
        { academicYearId: yearId, postId: brick.postId, teacherId: brick.teacherId, minutes: brick.minutes, partKey: brick.partKey, ...(brick.lessonId !== null ? { lessonId: brick.lessonId } : {}), dayOfWeek, startTime: clock(startMinutes), roomId: room } as never,
        user,
      );
      return { ok: true, noRoom: laid.noRoom };
    } catch (failure) {
      return { ok: false, code: codeOf(failure) };
    }
  };
  if (has('times')) {
    board = await readTray();
    const parts = [...new Set(board.bricks.filter((brick) => brick.cannotPlace === null).map(partOf))];
    tools.times.parts = parts.length;
    for (const part of parts) {
      for (let more = 0; more < 40; more += 1) {
        board = await readTray();
        const brick = board.bricks.find((entry) => entry.cannotPlace === null && partOf(entry) === part);
        if (!brick) break;
        const t0 = Date.now();
        const times = await possible.possibleTimes({ brick: subjectOf(brick), from: '07:00', to: '18:00', stepMinutes: 5, limit: 9 } as never, user);
        tools.times.askMs += Date.now() - t0;
        tools.times.asked += 1;
        const first = times.options[0];
        if (!first) {
          tools.times.none += 1;
          break;
        }
        if (first.roomless) tools.times.firstRoomless += 1;
        const result = await layAs(brick, first.dayOfWeek, first.startMinutes, first.lessons[0]?.roomId ?? null);
        if (!result.ok) {
          tools.times.refused += 1;
          tools.times.refusedBy[result.code] = (tools.times.refusedBy[result.code] ?? 0) + 1;
          break;
        }
        tools.times.laid += 1;
        if (result.noRoom) tools.times.laidNoRoom += 1;
        else tools.times.laidRoom += 1;
      }
    }
    board = await readTray();
    console.log(`# Möjliga tider: ${tools.times.laid} lagda (${tools.times.laidRoom} med sal, ${tools.times.laidNoRoom} utan), ${tools.times.none} utan tid, ${tools.times.refused} nekade av domaren, första tiden utan sal ${tools.times.firstRoomless} gånger`);
  }
  if (has('fits')) {
    let progress = true;
    for (let pass = 0; pass < 3 && progress; pass += 1) {
      progress = false;
      tools.fits.passes += 1;
      for (let day = 1; day <= 5; day += 1) {
        for (let start = 480; start <= 960; start += 30) {
          board = await readTray();
          const asked: Brick[] = [];
          for (const entry of board.bricks) if (entry.cannotPlace === null && !asked.some((other) => partOf(other) === partOf(entry))) asked.push(entry);
          if (asked.length === 0) break;
          const t0 = Date.now();
          const answer = await whatFits.whatFits({ academicYearId: yearId, dayOfWeek: day, startTime: clock(start), candidates: asked.map((entry) => ({ brick: subjectOf(entry) })) } as never, user);
          tools.fits.askMs += Date.now() - t0;
          tools.fits.asks += 1;
          if (answer.fits.length === 0) continue;
          tools.fits.fitting += 1;
          const best = answer.answers[answer.fits[0]!]!;
          if (best.roomless === true) tools.fits.firstWasRoomless += 1;
          const result = await layAs(asked[best.index]!, day, start, best.lessons?.[0]?.roomId ?? null);
          if (!result.ok) {
            tools.fits.refused += 1;
            tools.fits.refusedBy[result.code] = (tools.fits.refusedBy[result.code] ?? 0) + 1;
            continue;
          }
          progress = true;
          tools.fits.laid += 1;
          if (result.noRoom) tools.fits.laidNoRoom += 1;
          else tools.fits.laidRoom += 1;
        }
      }
    }
    board = await readTray();
    console.log(`# Vad kan ligga här: ${tools.fits.laid} lagda (${tools.fits.laidRoom} med sal, ${tools.fits.laidNoRoom} utan) på ${tools.fits.asks} frågor, den bästa utan sal ${tools.fits.firstWasRoomless} gånger, ${tools.fits.refused} nekade av domaren`);
  }
  const afterTools = has('times') || has('fits') ? { ...state(), tools } : null;

  if (makeRoom) {
    board = await readTray();
    const parts = [...new Set(board.bricks.filter((brick) => brick.cannotPlace === null).map(partOf))];
    hand.parts = parts.length;
    const load = uptime();
    for (const part of parts) {
      const times = (blockedOf.get(part) ?? []).slice(0, 2);
      if (times.length === 0) {
        hand.noTime += 1;
        continue;
      }
      for (let more = 0; more < 40; more += 1) {
        board = await readTray();
        const brick = board.bricks.find((entry) => entry.cannotPlace === null && partOf(entry) === part);
        if (!brick) break;
        let laidHere = false;
        for (const time of times) {
          hand.asked += 1;
          hand.actions += 2;
          const s0 = Date.now();
          let proposalFor: Awaited<ReturnType<SwapsService['suggest']>>['proposals'][number] | undefined;
          /** --unlock-in-the-way: the question was asked again after the lessons in the way were handed over. */
          let afterUnlock = false;
          try {
            let askedRoom = null as string | null;
            /** `again`: the question after the button; it is not a new question of the form's field, so the field's figures count it once (g768 L9). */
            const askOnce = async (again = false) => {
              askedRoom = null;
              if (has('field-room')) {
                // The form's field: the rooms for the time in the fields, and the best free one is what it shows (tray.tsx `best`), sent with the brick when Gör plats is pressed.
                const choices = await whatFits.roomChoices({ brick: subjectOf(brick), dayOfWeek: time.dayOfWeek, startTime: clock(time.startMinutes) } as never, user);
                askedRoom = choices.rooms.find((room) => room.state === 'FREE' && room.rank === 1)?.roomId ?? null;
                if (!again) {
                  if (askedRoom !== null) hand.askedWithRoom += 1;
                  else hand.askedNoFreeRoom += 1;
                }
              }
              return swaps.suggest(
                has('field-room')
                  ? ({ brick: { ...subjectOf(brick), ...(askedRoom !== null ? { roomId: askedRoom } : {}) }, limit: 8, makeRoom: { dayOfWeek: time.dayOfWeek, startTime: clock(time.startMinutes), otherRooms: true } } as never)
                  : ({ brick: subjectOf(brick), limit: 1, makeRoom: { dayOfWeek: time.dayOfWeek, startTime: clock(time.startMinutes), depth: 3, otherRooms: true } } as never),
                user,
              );
            };
            let suggestion = await askOnce();
            // E20 (b): a locked lesson stands in the way and there is no proposal. The person presses *Lämna de låsta till motorn* (the lessons of the blockers that are locked, as the web names them) and the
            // same time is asked again, once. Nothing is handed over without the flag: the hand's lessons stay locked.
            if (unlockInTheWay && !suggestion.proposals[0] && suggestion.makeRoom?.stuck === 'LOCKED_IN_THE_WAY') {
              // The lessons the web names and sends: the locked ones of the units that stand there that the hand-over gives to the engine (`releasableLessonIds`, E20), not every member of a unit.
              // And only when the hand-over frees every locked unit whole (`freesAll`, g768b M1): the web does not offer the button where the time stays locked by a lesson the hand-over keeps.
              const lockedThere = suggestion.makeRoom.blockers.filter((blocker) => blocker.isLocked);
              const freesAll = lockedThere.every((blocker) => blocker.lockedLessonIds.length > 0 && blocker.lockedLessonIds.every((id) => blocker.releasableLessonIds.includes(id)));
              const inTheWay = freesAll ? [...new Set(lockedThere.flatMap((blocker) => blocker.releasableLessonIds))] : [];
              if (!freesAll) hand.unlockNotOffered += 1;
              if (inTheWay.length > 0) {
                hand.unlockAsked += 1;
                hand.actions += 1;
                const handed = await handOverTo(inTheWay, 'Lås upp det som står i vägen');
                hand.unlockedLessons += handed.released;
                hand.unlockKept += handed.kept;
                suggestion = await askOnce(true);
                afterUnlock = true;
              }
            }
            proposalFor = suggestion.proposals[0];
            if (has('field-room') && proposalFor?.lay && askedRoom !== null) {
              if (proposalFor.lay.roomId === askedRoom) hand.layKept += 1;
              else if (proposalFor.lay.roomId === null) hand.layDropped += 1;
              else hand.layChanged += 1;
            }
            // One row per question, so that what Gör plats answered at each time can be read afterwards (a time the brick was said to be blocked at and that nothing holds any more, say).
            row({ kind: 'make-room-ask', grade: String(gradeOfGroup.get(brick.studentGroupId) ?? '?'), asked: time, blockers: suggestion.makeRoom?.blockers.length ?? null, stuck: suggestion.makeRoom?.stuck ?? null, proposals: suggestion.proposals.length, moves: proposalFor ? proposalFor.moves.length : null, depth: proposalFor?.depth ?? null, lay: proposalFor?.lay ? { ...proposalFor.lay.slot, roomId: proposalFor.lay.roomId } : null, askedRoom });
            const stuck = suggestion.makeRoom?.stuck;
            if (!proposalFor && stuck) hand.stuckBy[stuck] = (hand.stuckBy[stuck] ?? 0) + 1;
          } catch (failure) {
            hand.suggestFailed += 1;
            console.log(`# Gör plats nekades att svara: ${failure instanceof Error ? `${failure.constructor.name}: ${failure.message.slice(0, 160)}` : String(failure)}`);
          }
          hand.suggestMs += Date.now() - s0;
          if (!proposalFor || !proposalFor.lay) {
            hand.noProposal += 1;
            continue;
          }
          hand.proposed += 1;
          hand.actions += 1;
          if (afterUnlock) hand.unlockProposed += 1;
          if (has('diagnose')) {
            const one = await fill.propose({ academicYearId: yearId, scope: 'BRICKS', bricks: named([brick]), ...(moveCap > 0 ? { mayMove: { max: moveCap } } : {}) } as never, user);
            const said = one.placed.length > 0 ? 'PLACED' : (one.left[0]?.reason ?? 'NOTHING');
            hand.plannerSaid[`${proposalFor.moves.length === 0 ? 'free' : 'moves'}:${said}`] = (hand.plannerSaid[`${proposalFor.moves.length === 0 ? 'free' : 'moves'}:${said}`] ?? 0) + 1;
          }
          const a0 = Date.now();
          try {
            let pickedRoom: string | null = proposalFor.lay.roomId;
            if (has('pick-room') && proposalFor.moves.length === 0 && pickedRoom === null) {
              const choices = await whatFits.roomChoices({ brick: subjectOf(brick), dayOfWeek: proposalFor.lay.slot.dayOfWeek, startTime: clock(proposalFor.lay.slot.startMinutes) } as never, user);
              const free = choices.rooms.find((room) => room.state === 'FREE' && room.allowed);
              if (free) {
                pickedRoom = free.roomId;
                hand.roomPicked += 1;
              } else hand.noRoomFree += 1;
            }
            const layBody = {
              academicYearId: yearId,
              postId: brick.postId,
              teacherId: brick.teacherId,
              minutes: brick.minutes,
              partKey: brick.partKey,
              ...(brick.lessonId !== null ? { lessonId: brick.lessonId } : {}),
              dayOfWeek: proposalFor.lay.slot.dayOfWeek,
              startTime: clock(proposalFor.lay.slot.startMinutes),
              roomId: pickedRoom,
            };
            if (proposalFor.moves.length === 0) {
              // Nothing stands in the way (no lesson of the teacher's or the class's holds the time, and the search asks nothing of the room of a brick that has none): the answer has no move, and apply
              // takes at least one (ArrayMinSize: a Tillämpa of this proposal is a 400 in the product), so the brick is laid as a person lays it on a free time, by Lägg, and this is not Gör plats's work.
              // The time was held by an earlier Gör plats's lay or never held: --diagnose says NO_ROOM of the bricks that were never held (a time with no free room), and --field-room that the form's field has no room then.
              hand.free += 1;
              const layAnswer = await tray.lay(layBody as never, user);
              if (layAnswer.noRoom) hand.noRoom += 1;
              if (handOver) {
                const handed = await handOverTo([layAnswer.lesson.id], 'Lämnat till motorn');
                hand.handedOver += handed.released;
                hand.handedKept += handed.kept;
              }
            } else {
            const applied = await swaps.apply(
              {
                forBrick: true,
                moves: proposalFor.moves.map((move) => ({ lessonId: move.lessonId, from: slotBody(move.from), to: slotBody(move.to), ...(move.room ? { room: { from: move.room.from, to: move.room.to } } : {}) })),
                lay: layBody,
                versionName: 'Gör plats',
              } as never,
              user,
            );
            if (applied.laid?.noRoom) hand.noRoom += 1;
            if (handOver) {
              // What the apply laid and the lessons it moved (and locked), handed over at once.
              const handed = await handOverTo([...(applied.laid ? [applied.laid.lesson.id] : []), ...proposalFor.moves.map((move) => move.lessonId)], 'Lämnat till motorn');
              hand.handedOver += handed.released;
              hand.handedKept += handed.kept;
            }
            }
            hand.laid += 1;
            if (afterUnlock) hand.unlockLaid += 1;
            hand.moves += proposalFor.moves.length;
            hand.byDepth[String(proposalFor.depth ?? 0)] = (hand.byDepth[String(proposalFor.depth ?? 0)] ?? 0) + 1;
            laidHere = true;
          } catch (failure) {
            hand.applyRefused += 1;
            const code = codeOf(failure);
            hand.applyRefusedBy[code] = (hand.applyRefusedBy[code] ?? 0) + 1;
            console.log(`# Tillämpa nekades: ${code}: ${failure instanceof Error ? failure.message.slice(0, 160) : String(failure)}`);
          }
          hand.applyMs += Date.now() - a0;
          if (laidHere) break;
        }
        if (!laidHere) break;
      }
    }
    board = await readTray();
    console.log(`# Gör plats: ${hand.laid} lagda av ${hand.parts} delar med brickor kvar, ${hand.noTime} utan tid ur I vägen, ${hand.proposed} förslag (${hand.free} utan flytt: lagda med Lägg, inte med Tillämpa) och ${hand.applyRefused} nekade vid Tillämpa, ${hand.noProposal} frågor utan förslag, ${hand.moves} flyttade lektioner, ${hand.actions} handlingar (${load})`);
    row({ kind: 'make-room', ...hand, load });
  }
  /** The state when the hand is done: what Gör plats and Lägg laid, before any new pass over what is left. */
  const afterHand = makeRoom ? { ...state(), hand } : null;
  // The census of the hand alone, before `again` and the one press (E18b): taken at the end of the run it would count their lessons too, and be the same as `census`.
  censusAt['hand'] = await censusOf();

  // FÖRESLÅ DET SOM BLEV ÖVER IGEN (E20 a): the toast of a Gör plats that laid a brick offers it, and the dialog's own button does after a pass. The passes run as the first chain's did (with --move and --unlock),
  // on the board as the hand left it, until a pass lays nothing. `laidBy` is what they laid and `movedBy` what they moved.
  let afterAgain: { laid: number; left: number; moved: number; laidBy: number; movedBy: number; passes: number; proposeMs: number; applyMs: number } | null = null;
  if (again) {
    const before = state();
    const [proposeBefore, applyBefore, passBefore] = [totalProposeMs, totalApplyMs, pass];
    board = await readTray();
    layable = layableOf(board.bricks);
    laidThisPass = 1;
    passCap = pass + maxPasses;
    await chainPasses();
    board = await readTray();
    const after = state();
    afterAgain = { ...after, laidBy: after.laid - before.laid, movedBy: after.moved - before.moved, passes: pass - passBefore, proposeMs: totalProposeMs - proposeBefore, applyMs: totalApplyMs - applyBefore };
    console.log(`# Föreslå det som blev över igen: +${afterAgain.laidBy} lagda (${after.left} kvar) i ${afterAgain.passes} pass, ${afterAgain.movedBy} flyttade`);
    row({ kind: 'again', ...afterAgain });
  }

  // LÄGG DET SOM BLEV ÖVER, PASS FÖR PASS (E21): what the dialog's button runs in one press, by the same code (src/board-fill/fill-passes.ts, the text of web/lib/fill-passes.ts) with the services behind its four doors. Each round is asked of the
  // tray as it stands and taken in by the apply (and the hand-over with --unlock), as the dialog's Ta in is; the judge is the gateway's own at each apply. A person who presses once a round does
  // the same, round after round, and `presses` counts those: a Föreslå and a Ta in for each round that laid, and a Föreslå for one that did not.
  let afterOnePress: (ReturnType<typeof state> & { laidBy: number; movedBy: number; passes: number; asked: number; tookIn: number; refused: number; refusals: string[]; stopped: string; perPass: unknown; presses: number; proposeMs: number; applyMs: number; failure?: string }) | null = null;
  if (onePress) {
    const before = state();
    const [proposeBefore, applyBefore, passBefore] = [totalProposeMs, totalApplyMs, pass];
    const cap = Number(flag('one-press-cap', String(FILL_PASSES_MAX)));
    const pressLog = { presses: 0 };
    type Held = Awaited<ReturnType<BoardFillService['propose']>>;
    const refusals: string[] = [];
    const ports: FillPassPorts<{ proposal: Held; round: FillRound }> = {
      cancelled: () => false,
      // A write the gateway refused wrote nothing (the whole Ta in is one transaction): the round is left as it was and the others go on, as the dialog does with a refusal of the check or a board that had changed.
      recover: (failure) => {
        refusals.push(failure instanceof Error ? `${failure.constructor.name}: ${failure.message.slice(0, 120)}` : String(failure));
        // Every failure of the apply is let through here (the dialog lets only the check's no and a changed board through), and is a refusal: the round is not asked again in the press.
        return 'REFUSED';
      },
      plan: async () => {
        board = await readTray();
        layable = layableOf(board.bricks);
        return planRounds(layable as never, groupById, FILL_MAX_BRICKS);
      },
      propose: async (round, passed, at) => {
        board = await readTray();
        layable = layableOf(board.bricks);
        const list = bricksOfRound(round, layable as never, FILL_MAX_BRICKS, passed) as unknown as Brick[];
        if (list.length === 0) return null;
        const q0 = Date.now();
        const proposal = await fill.propose({ academicYearId: yearId, scope: 'BRICKS', bricks: named(list), ...(moveCap > 0 ? { mayMove: { max: moveCap } } : {}) } as never, user);
        const ms = Date.now() - q0;
        totalProposeMs += ms;
        proposals += 1;
        pressLog.presses += 1;
        const reasons: Record<string, number> = {};
        for (const entry of proposal.left) reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
        row({ kind: 'one-press-round', pass: passBefore + at.pass, round: at.round, asked: proposal.asked, placed: proposal.placed.length, left: proposal.left.length, reasons, truncated: proposal.truncated, proposeMs: ms, load: uptime() });
        return { proposal: { proposal, round }, asked: proposal.asked, placed: proposal.placed.length };
      },
      take: async (answer, at) => {
        const { proposal, round } = answer.proposal;
        const t0 = Date.now();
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
        totalApplyMs += Date.now() - t0;
        pressLog.presses += 1;
        roomlessTotal += applied.laid.filter((entry) => entry.noRoom).length;
        movedTotal += applied.moved.length;
        if (unlock) {
          const handed = [...applied.laid.map((entry) => entry.lessonId), ...applied.moved];
          if (handed.length > 0) {
            const result = await release.release({ academicYearId: yearId, lessonIds: [...new Set(handed)], versionName: 'Lås upp omgången' } as never, user);
            releasedTotal += result.released;
            keptFromRelease += result.kept.length;
          }
        }
        row({ kind: 'one-press-take', pass: passBefore + at.pass, round: at.round, laid: applied.laid.length, moved: applied.moved.length });
        return { laid: applied.laid.length, moved: applied.moved.length };
      },
    };
    const result = await runFillPasses(ports, cap);
    board = await readTray();
    layable = layableOf(board.bricks);
    pass = passBefore + result.passes;
    laidTotal += result.laid;
    const after = state();
    afterOnePress = {
      ...after,
      laidBy: after.laid - before.laid,
      movedBy: after.moved - before.moved,
      passes: result.passes,
      asked: result.asked,
      tookIn: result.tookIn,
      refused: result.refused,
      refusals,
      stopped: result.stopped,
      perPass: result.perPass,
      // The one press that starts it is one, against a Föreslå and a Ta in for each round a person would press (`presses` is the proposals asked and the writes made).
      presses: pressLog.presses,
      proposeMs: totalProposeMs - proposeBefore,
      applyMs: totalApplyMs - applyBefore,
      ...(result.failure !== undefined ? { failure: result.failure instanceof Error ? result.failure.message : String(result.failure) } : {}),
    };
    console.log(`# Ett tryck: +${afterOnePress.laidBy} lagda (${after.left} kvar) i ${result.passes} pass, ${result.tookIn} Ta in av ${result.asked} frågade omgångar, ${pressLog.presses} tryck för hand, stoppade av ${result.stopped}`);
    row({ kind: 'one-press', ...afterOnePress });
  }

  // SKÄLEN FÖR DET SOM ÄR KVAR (E17), per årskurs: ett förslag över det som blev över som inte tas in, så att varje bricka får sitt skäl som en person ser det under *Blev över*. En bricka som
  // inte går att lägga alls (parallellt block, ingen lärare) har sitt skäl ur facket. Efter Gör plats om den är på, annars efter kedjan.
  const leftBy: Record<string, Record<string, number>> = {};
  const bump = (grade: string, reason: string): void => {
    leftBy[grade] = leftBy[grade] ?? {};
    leftBy[grade]![reason] = (leftBy[grade]![reason] ?? 0) + 1;
  };
  const placedAtTheEnd = { bricks: 0, asked: 0, proposeMs: 0 };
  {
    board = await readTray();
    layable = layableOf(board.bricks);
    // The year of the report below (a class's own, a teaching group's the lowest of its classes'), so that the rows add up to its `perGrade`.
    const gradeOf = (studentGroupId: string): string => String(gradeOfGroup.get(studentGroupId) ?? '?');
    for (const brick of board.bricks) if (!layable.includes(brick)) bump(gradeOf(brick.studentGroupId), brick.cannotPlace ?? 'NOT_LAYABLE');
    const rounds = plan();
    for (const round of rounds) {
      const list = bricksOfRound(round, layable as never, FILL_MAX_BRICKS, 0) as unknown as Brick[];
      if (list.length === 0) continue;
      const q0 = Date.now();
      const proposal = await fill.propose({ academicYearId: yearId, scope: 'BRICKS', bricks: named(list), ...(moveCap > 0 ? { mayMove: { max: moveCap } } : {}) } as never, user);
      placedAtTheEnd.proposeMs += Date.now() - q0;
      placedAtTheEnd.asked += list.length;
      placedAtTheEnd.bricks += proposal.placed.length;
      const byKey = new Map(list.map((entry) => [`${entry.postId}|${entry.teacherId ?? '-'}|${entry.minutes}|${entry.nth}`, entry]));
      for (const entry of proposal.left) bump(gradeOf(byKey.get(entry.key)?.studentGroupId ?? ''), entry.reason);
    }
    console.log(`# Skälen för det som är kvar (${board.tally.left} brickor), per årskurs: ${JSON.stringify(leftBy)}; ${placedAtTheEnd.bricks} av ${placedAtTheEnd.asked} hade ändå gått att lägga (ej tagna in)`);
    row({ kind: 'left-after', leftBy, placedAtTheEnd, afterMakeRoom: makeRoom });
  }
  const afterMakeRoom = afterHand;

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
  const census = await censusOf();
  console.log(`# Salarna lektionerna står i: ${JSON.stringify(census)}`);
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
    unlock,
    makeRoom,
    // E17: the state after each step (the last is the board's), and what the hand-over and Gör plats cost.
    afterRounds,
    afterChain,
    afterTools,
    afterMakeRoom,
    unlockInTheWay,
    handOver,
    again,
    afterAgain,
    census,
    censusAt,
    onePress,
    afterOnePress,
    leftBy,
    placedAtTheEnd,
    movedTotal,
    roomlessTotal,
    release: { released: releasedTotal, kept: keptFromRelease, ms: releaseMs },
    // The process's own, the report's proposals included.
    loop: stopWatch(),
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
