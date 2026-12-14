/**
 * M10 (a): når *Lägg det som går* en hel vecka från en TOM vecka, omgång för omgång, och var stannar den?
 *
 *   # veckorna, en gång (ingenting i optimization-engine/ skrivs):
 *   ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-export.py <katalog>
 *
 *   node_modules/.bin/ts-node --transpile-only scripts/bench/first-schedule-fill.ts <katalog> [--weeks a,b] [--rounds grade,grade-desc,group,school] [--cap 80]
 *                                                                  [--budget 20000] [--move] [--out rader.jsonl] [--dump katalog-för-läggningar]
 *
 *   `--units` (E14) lägger först de grupper ett ämne har i en årskurs, med elever från flera klasser, som EN enhet (en lektion för varje grupp vid samma tid), och sedan resten en bricka i taget.
 *   `--budget` är tjänstens 20 000 ms som förval: efter den begynns inga nya brickor (`TIME`). Mätningarna i DEPLOYMENT §35.11 kördes med 3 600 000, så att planerarens
 *   egen tid syns och inte tjänstens tak.
 *
 * VAD SOM KÖRS. `planFill` (src/board-fill/fill-plan.ts), samma funktion tjänsten kör och med tjänstens egna val (färst starter först, håll öppet, punkter, steg 5, tid 20 s),
 * över en vecka ur korpusen UTAN lektioner: varje post ger lessonsPerWeek brickor, som brädets *Att lägga*. Efter varje omgång är det som lades LÅSTA lektioner i världen
 * (som *Ta in* gör), och nästa omgång läser veckan med dem. Domaren frågas inte (provet har ingen databas): beskärningens ord står, så antalet lagda är ett övre tak för
 * vad domaren släpper igenom, och tiden är planerarens och inte domarens frågor till databasen eller Ta ins skrivningar.
 *
 * OMGÅNGARNA (`--rounds`):
 *   grade   en årskurs i taget, den lägsta först (`grade-desc`: den högsta först), som E7c ska göra det: årskursens brickor, högst `--cap` åt gången i grupp-ordning (`--cap` är 80, som mätningen kördes; `FILL_MAX_BRICKS` är 160 sedan E7c).
 *   group   en grupp eller klass i taget, som sidan gör det i dag: *En klass* tar en grupp eller klass med brickor (webben har inget sätt att välja 80 brickor fritt).
 *   school  allt i en enda omgång utan tak: tjänsten svarar 400 BOARD_FILL_TOO_MANY över `FILL_MAX_BRICKS` (80 när mätningen gjordes, 160 sedan E7c), så det här är vad planeraren skulle ha gjort utan taket.
 * Efter de planerade omgångarna kommer ÖVERSKOTTET: det som blev över läggs en omgång till med samma tak (som *Lägg det som går* en gång till, nu med lektionerna lagda),
 * så länge någon bricka läggs.
 *
 * VÄXLINGSTIDEN (ramtidens `changeoverMinutes`) håller brädet själv sedan E12 (`src/swaps/changeover.ts`), som motorn. Flaggan `--changeover`, som förr gjorde varje bricka längre för att
 * efterlikna det, är borta: den skulle räkna minuterna två gånger (g689 mätte 613 lagda i stället för 636). Talen med `+c5` i DEPLOYMENT §35.11 mättes före E12.
 * `--move`: efter omgångarna prövas *Får flytta* (`fillByMoving`, E7a PR 2, tak 30) på det som blev över, i två världar: som produkten har den (det påfyllningen lade är LÅST, och
 * "får flytta" flyttar aldrig en låst lektion) och, som övre tak, med samma lektioner olåsta (som om skolan hade lagt dem med Generera). Domaren säger ja till allt.
 *
 * Tiden skrivs med `uptime` bredvid: provet läser lasten, det skapar ingen.
 */
import { execSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fillByMoving } from '../../src/board-fill/fill-move';
import { planFill, windowOfFrames, type FillBrick, type FillLeft, type FillPlaced, type FillWorld } from '../../src/board-fill/fill-plan';
import { planUnits } from '../../src/board-fill/fill-units';
import { gradeSpanOf } from '../../src/optimization/room-eligibility';
import { classesWithoutBreakAmong } from '../../src/swaps/lunch-break';
import type { SwapLesson } from '../../src/swaps/swap-types';
import { worldOfWeek } from './fill-corpus';

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback;
};
const uptime = (): string => execSync('uptime').toString().trim().replace(/^.*load averages?: /, 'load ');

interface RequirementRow {
  id: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId?: string | null;
  lessonsPerWeek: number;
  minutesPerLesson: number;
}

type RoundKind = 'grade' | 'grade-desc' | 'group' | 'school';

interface Round {
  label: string;
  grade: number | null;
  bricks: FillBrick[];
}

/** Bricks of the week: lessonsPerWeek for each post, as the tray's *Att lägga* (a brick stands nowhere; the clock is a placeholder nothing reads). */
function bricksOf(requirements: readonly RequirementRow[]): FillBrick[] {
  const out: FillBrick[] = [];
  for (const requirement of requirements) {
    for (let nth = 1; nth <= requirement.lessonsPerWeek; nth += 1) {
      const key = `${requirement.id}#${nth}`;
      out.push({
        key,
        lesson: {
          id: `fill:${key}`,
          subjectId: requirement.subjectId,
          subjectName: requirement.subjectId.slice(0, 8),
          studentGroupId: requirement.studentGroupId,
          groupName: requirement.studentGroupId.slice(0, 8),
          teacherId: requirement.teacherId,
          coTeacherId: requirement.coTeacherId ?? null,
          roomId: null,
          dayOfWeek: 1,
          startMinutes: 0,
          endMinutes: requirement.minutesPerLesson,
          recurrence: 'ALL_WEEKS',
          startDate: null,
          endDate: null,
          isLocked: false,
          isGenerated: false,
          extraGroupIds: [],
          studentIds: [],
        },
      });
    }
  }
  return out;
}

/** The rounds of a week, in the order they are asked. A brick's year is the lowest of its group's span, which is what `GRADE` reads. */
function roundsOf(world: FillWorld, bricks: readonly FillBrick[], kind: RoundKind, cap: number): Round[] {
  const gradeOf = new Map<string, number | null>();
  const gradeOfBrick = (brick: FillBrick): number | null => {
    const id = brick.lesson.studentGroupId;
    if (!gradeOf.has(id)) gradeOf.set(id, gradeSpanOf(world.data.rosters, [id])?.min ?? null);
    return gradeOf.get(id)!;
  };
  const direction = kind === 'grade-desc' ? -1 : 1;
  const inOrder = [...bricks].sort((a, b) => direction * ((gradeOfBrick(a) ?? 99) - (gradeOfBrick(b) ?? 99)) || (a.lesson.studentGroupId < b.lesson.studentGroupId ? -1 : a.lesson.studentGroupId > b.lesson.studentGroupId ? 1 : 0) || (a.key < b.key ? -1 : 1));
  if (kind === 'school') return [{ label: 'hela skolan', grade: null, bricks: inOrder }];
  if (kind === 'group') {
    const byGroup = new Map<string, FillBrick[]>();
    for (const brick of inOrder) byGroup.set(brick.lesson.studentGroupId, [...(byGroup.get(brick.lesson.studentGroupId) ?? []), brick]);
    return [...byGroup.entries()].map(([id, list]) => ({ label: `grupp ${id.slice(0, 8)}`, grade: gradeOfBrick(list[0]!), bricks: list }));
  }
  const byGrade = new Map<number | null, FillBrick[]>();
  for (const brick of inOrder) byGrade.set(gradeOfBrick(brick), [...(byGrade.get(gradeOfBrick(brick)) ?? []), brick]);
  const rounds: Round[] = [];
  for (const [grade, list] of byGrade) {
    const parts = Math.ceil(list.length / cap);
    for (let part = 0; part < parts; part += 1) rounds.push({ label: `årskurs ${grade ?? '?'} (${part + 1}/${parts})`, grade, bricks: list.slice(part * cap, (part + 1) * cap) });
  }
  return rounds;
}

function lessonOfPlaced(entry: FillPlaced): SwapLesson {
  return { ...entry.brick.lesson, id: entry.brick.key, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId, isLocked: true, isGenerated: false };
}

async function main(): Promise<void> {
  const directory = process.argv[2];
  if (!directory || directory.startsWith('--')) throw new Error('Usage: first-schedule-fill.ts <katalog med veckor> [flaggor]');
  const only = flag('weeks', '').split(',').filter(Boolean);
  const kinds = flag('rounds', 'grade').split(',') as RoundKind[];
  const cap = Number(flag('cap', '80'));
  const budgetMs = Number(flag('budget', '20000'));
  const out = flag('out', '');
  const dump = flag('dump', '');
  const withMove = process.argv.includes('--move');
  const withUnits = process.argv.includes('--units');
  const growStarts = process.argv.includes('--grow');
  if (process.argv.includes('--changeover')) throw new Error('--changeover is gone: since E12 the board keeps the ramtid\u2019s minutes between two lessons itself, so the flag would count them twice.');
  if (out) writeFileSync(out, '');
  if (dump) mkdirSync(dump, { recursive: true });

  console.log(`# första schemat, påfyllningen ${new Date().toISOString()} cap=${cap} budget=${budgetMs} omgångar=${kinds}`);
  console.log(['vecka', 'omgångar', 'omgång', 'bricka_att_lägga', 'lagda', 'kvar', 'kvar_skäl', 'tid_ms', 'världar_ms', 'prov_ms', 'kostnad_ms', 'sammanlagt_lagda', 'last'].join('\t'));
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.json')).sort()) {
    const name = file.replace(/\.json$/, '');
    if (only.length > 0 && !only.includes(name)) continue;
    const doc = JSON.parse(readFileSync(join(directory, file), 'utf8'));
    const read = worldOfWeek(doc);
    const empty: FillWorld = read.world;
    const window = windowOfFrames(empty.data);
    const all = bricksOf(doc.request.requirements as RequirementRow[]);
    for (const kind of kinds) {
      let world: FillWorld = empty;
      const laid: Array<{ entry: FillPlaced; round: number }> = [];
      let carried: FillBrick[] = [];
      let totalMs = 0;
      const unitTotals: Array<{ families: number; cards: number; cardsLaid: number; partial: number; bricksInCards: number; ms: number; refused: Record<string, number> }> = [];
      const planned = roundsOf(empty, all, kind, cap);
      const row = (label: string, asked: number, placed: FillPlaced[], left: FillLeft[], stats: { elapsedMs: number; worldMs: number; probeMs: number; costMs: number }, roundNo: number, load: string): void => {
        const reasons: Record<string, number> = {};
        for (const entry of left) reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
        console.log([name, kind, label, asked, placed.length, left.length, JSON.stringify(reasons), stats.elapsedMs, stats.worldMs, stats.probeMs, stats.costMs, laid.length, load].join('\t'));
        if (out) appendFileSync(out, `${JSON.stringify({ week: name, view: doc.view, rounds: kind, cap, budgetMs, round: roundNo, label, asked, placed: placed.length, left: left.length, reasons, stats, cumulative: laid.length, total: all.length, load })}\n`);
      };
      let roundNo = 0;
      const ask = async (label: string, bricks: FillBrick[]): Promise<number> => {
        roundNo += 1;
        const load = uptime();
        // E14 (`--units`): the groups a subject has in a year are laid as one unit first, a lesson for each group at one time; the bricks no unit laid are the single step's.
        const units = withUnits ? await planUnits(world, bricks, window, { stepMinutes: 5, starts: 'POINTS', budgetMs, ...(growStarts ? { growStarts: true } : {}) }) : null;
        if (units) unitTotals.push(units.stats);
        const around: FillWorld = units && units.standing.length > 0 ? { ...world, data: { ...world.data, lessons: [...world.data.lessons, ...units.standing] } } : world;
        const plan = await planFill(around, units ? units.singles : bricks, window, { order: 'FEWEST', choice: 'KEEP_OPEN', stepMinutes: 5, starts: 'POINTS', budgetMs, ...(growStarts ? { growStarts: true } : {}) });
        const placedNow = [...(units ? units.placed : []), ...plan.placed];
        world = { ...world, data: { ...world.data, lessons: [...world.data.lessons, ...placedNow.map(lessonOfPlaced)] } };
        for (const entry of placedNow) laid.push({ entry, round: roundNo });
        const stats = { ...plan.stats, elapsedMs: plan.stats.elapsedMs + (units ? units.stats.ms : 0) };
        totalMs += stats.elapsedMs;
        row(label, bricks.length, placedNow, plan.left, stats, roundNo, load);
        carried = [...carried.filter((brick) => !bricks.includes(brick)), ...plan.left.map((entry) => entry.brick)];
        return placedNow.length;
      };
      for (const round of planned) await ask(round.label, round.bricks);
      // Överskottet: det som blev över, en omgång till med samma tak, så länge något läggs.
      for (let pass = 1; carried.length > 0 && pass <= 20; pass += 1) {
        const before = carried.length;
        const chunks: FillBrick[][] = [];
        for (let at = 0; at < carried.length; at += cap) chunks.push(carried.slice(at, at + cap));
        let placedNow = 0;
        for (const [index, chunk] of chunks.entries()) placedNow += await ask(`överskott ${pass}.${index + 1}`, chunk);
        if (placedNow === 0 || carried.length === before) break;
      }
      const finalLessons = world.data.lessons;
      const withoutBreak = classesWithoutBreakAmong(world.data, finalLessons);
      const units = withUnits ? unitTotals.reduce((sum, one) => ({ families: sum.families + one.families, cards: sum.cards + one.cards, cardsLaid: sum.cardsLaid + one.cardsLaid, partial: sum.partial + one.partial, bricksInCards: sum.bricksInCards + one.bricksInCards, ms: sum.ms + one.ms, refused: Object.fromEntries([...new Set([...Object.keys(sum.refused), ...Object.keys(one.refused)])].map((reason) => [reason, (sum.refused[reason] ?? 0) + (one.refused[reason] ?? 0)])) }), { families: 0, cards: 0, cardsLaid: 0, partial: 0, bricksInCards: 0, ms: 0, refused: {} as Record<string, number> }) : null;
      const summary = { week: name, view: doc.view, rounds: kind, withUnits, growStarts, rounds_asked: roundNo, bricks: all.length, laid: laid.length, left: carried.length, totalPlannerMs: totalMs, classesWithoutBreak: withoutBreak.length, ...(units ? { units } : {}) };
      console.log(`# ${JSON.stringify(summary)}`);
      if (out) appendFileSync(out, `${JSON.stringify({ summary })}\n`);
      if (withMove && carried.length > 0) {
        for (const variant of ['locked', 'unlocked'] as const) {
          const standingWorld: FillWorld = {
            ...world,
            data: { ...world.data, lessons: world.data.lessons.map((lesson) => (variant === 'locked' ? lesson : { ...lesson, isLocked: false, isGenerated: true })) },
          };
          // The bricks that are left, as a plan left them (the reason says what is missing; only a missing time or room is worth moving something for).
          const leftEntries: FillLeft[] = carried.map((brick) => ({ brick, reason: 'NO_FREE_START', freeStarts: 0 }));
          const started = Date.now();
          // maxWrites 80 is how the measurement of DEPLOYMENT §35.11 ran it, with `--cap` 80. The service lets one Ta in write FILL_MAX_WRITES (160) less the lessons the rounds before it
          // laid (board-fill.service.ts), so a run meant to look like the service's sets both numbers to the service's own: the numbers here reproduce a published measurement, and are not the service's.
          const moving = await fillByMoving(standingWorld, window, [], leftEntries, { maxMoved: 30, maxWrites: 80, deadline: started + 120_000, stepMinutes: 5, starts: 'POINTS', judge: async (sets) => sets.map(() => true) });
          const move = { week: name, rounds: kind, variant, leftBefore: carried.length, laidByMoving: moving.placed.length, moved: moving.moved.length, leftAfter: moving.left.length, cut: moving.cut, ms: Date.now() - started, load: uptime() };
          console.log(`# move ${JSON.stringify(move)}`);
          if (out) appendFileSync(out, `${JSON.stringify({ move })}\n`);
        }
      }
      if (dump) {
        writeFileSync(
          join(dump, `${name}.${kind}${withUnits ? '+u' : ''}${growStarts ? '+g' : ''}.json`),
          JSON.stringify({
            week: name,
            rounds: kind,
            cap,
            laid: laid.map(({ entry, round }) => ({ key: entry.brick.key, requirementId: entry.brick.key.split('#')[0], nth: Number(entry.brick.key.split('#')[1]), dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId, round, grade: gradeSpanOf(world.data.rosters, [entry.brick.lesson.studentGroupId])?.min ?? null })),
            left: carried.map((brick) => brick.key),
          }),
        );
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
