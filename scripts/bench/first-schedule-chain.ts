/**
 * E15, steg 0: hur många av brickorna som *Lägg det som går* lämnar lägger en kedja av ett eller två byten?
 *
 *   node_modules/.bin/ts-node --transpile-only scripts/bench/first-schedule-chain.ts <veckan.json> <dumpen.json> [--chains 1,2] [--targets 60] [--per-unit 8]
 *                                                                                  [--candidates 300] [--passes 1] [--product] [--max-moved 30] [--out rader.jsonl]
 *
 *   `--chains` hur många lektioner en kedja får flytta; `--targets` hur många av en brickas tider som prövas; `--per-unit` och `--candidates` är sökningens egna gränser
 *   (`--per-unit 0` är alla landningar); `--passes` tar de överblivna ett varv till så länge något läggs. `--product` kör i stället produktens egen omgång, *Får flytta* (`fillByMoving`), med
 *   högst `--max-moved` flyttade i allt, över samma överblivna och i samma två världar.
 *
 *   `--dump <fil>` (M15) skriver det som står efter den SISTA kedjegränsen i den öppna världen, i samma form som fyllningens dump.
 *
 *   <veckan.json>  en vecka ur first-schedule-export.py (eller form_week.py)
 *   <dumpen.json>  vad first-schedule-fill.ts --dump skrev för samma vecka: det lagda och de överblivna
 *
 * VAD SOM KÖRS. Brickorna tas en i taget, i dumpens ordning, och varje lagd kedja står kvar för nästa (som en omgång i produkten skulle göra). För varje bricka prövas veckans
 * tider med färst lektioner i vägen först: en ledig start läggs direkt, annars frågas *Gör plats* (`searchMakeRoom`, E5a, samma sökning som `POST /swaps/suggest`) om den första
 * kedjan vid den tiden. Två gränser för kedjan:
 *   1   en flyttad lektion (djup 1, högst två enheter med brickan);
 *   2   högst två flyttade lektioner (djup 2): två som står i vägen och går till lediga tider, eller en som knuffar undan en till.
 * och två världar, som M10:s `--move`:
 *   låst     det påfyllningen lade är låst, som produkten har det: ingen kedja får flytta det;
 *   öppet    samma lektioner får flyttas (en lektion som flyttats är sedan låst, som en handändring lämnar den).
 * Domaren har ingen databas här och säger ja: talen är ett tak. Raderna säger också hur många klasser som står utan lunchrast efteråt.
 */
import { execSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { costOf, roomsByFit, type PossibleSubject, type PossibleWorld } from '../../src/calendar/possible-times';
import { fillByMoving } from '../../src/board-fill/fill-move';
import { pointsOf, startTimesOf, type FillLeft, type FillWorld } from '../../src/board-fill/fill-plan';
import { windowOfFrames } from '../../src/board-fill/fill-plan';
import { classesWithoutBreakAmong } from '../../src/swaps/lunch-break';
import { searchMakeRoom } from '../../src/swaps/swap-make-room';
import { SwapContext } from '../../src/swaps/swap-context';
import { makeRoomWorldOf } from '../../src/swaps/swap-rooms';
import type { SwapLesson } from '../../src/swaps/swap-types';
import { worldOfWeek } from './fill-corpus';

interface Laid {
  key: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  roomId: string | null;
}

interface Requirement {
  id: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId?: string | null;
  minutesPerLesson: number;
}

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback;
};
const load = (): string => execSync('uptime').toString().trim().replace(/^.*load averages?: /, '');

function lessonOf(requirement: Requirement, key: string): SwapLesson {
  return {
    id: key,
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
  };
}

async function main(): Promise<void> {
  const [weekFile, dumpFile] = [process.argv[2], process.argv[3]];
  if (!weekFile || !dumpFile) throw new Error('Usage: first-schedule-chain.ts <veckan.json> <dumpen.json> [--targets 60] [--out rader.jsonl]');
  const targetsMax = Number(flag('targets', '60'));
  const out = flag('out', '');
  const perUnit = Number(flag('per-unit', '8'));
  const maxCandidates = Number(flag('candidates', '300'));
  const passes = Number(flag('passes', '1'));
  const chains = flag('chains', '1,2').split(',').map(Number);
  const dumpTo = flag('dump', '');
  if (out) writeFileSync(out, '');

  const doc = JSON.parse(readFileSync(weekFile, 'utf8'));
  const dump = JSON.parse(readFileSync(dumpFile, 'utf8')) as { week: string; rounds: string; laid: Laid[]; left: string[] };
  const read = worldOfWeek(doc);
  const world: FillWorld = read.world;
  const window = windowOfFrames(world.data);
  const requirementOf = new Map((doc.request.requirements as Requirement[]).map((r) => [r.id, r]));
  const templateOf = (key: string): SwapLesson => lessonOf(requirementOf.get(key.split('#')[0]!)!, key);
  const laid: SwapLesson[] = dump.laid.map((entry) => ({ ...templateOf(entry.key), dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId, isLocked: true }));
  console.log(`# ${dump.week} ${dump.rounds}: ${laid.length} lagda, ${dump.left.length} kvar, ${load()}`);

  if (process.argv.includes('--product')) {
    const maxMoved = Number(flag('max-moved', '30'));
    for (const variant of ['låst', 'öppet'] as const) {
      const started = Date.now();
      const standing: FillWorld = { ...world, data: { ...world.data, lessons: [...world.data.lessons, ...laid.map((lesson) => (variant === 'låst' ? lesson : { ...lesson, isLocked: false, isGenerated: true }))] } };
      const left: FillLeft[] = dump.left.map((key) => ({ brick: { key, lesson: templateOf(key) }, reason: 'NO_FREE_START', freeStarts: 0 }));
      const moving = await fillByMoving(standing, window, [], left, { maxMoved, deadline: started + Number(flag('budget', '600000')), stepMinutes: 5, starts: 'POINTS', judge: (sets) => Promise.resolve(sets.map(() => true)), limit: Number(flag('limit', '2')), targets: Number(flag('compare', '6')), searchTargets: Number(flag('search', '30')) });
      const row = { week: dump.week, rounds: dump.rounds, chain: 'product', variant, maxMoved, leftBefore: dump.left.length, placed: moving.placed.length, moved: moving.moved.length, leftAfter: moving.left.length, ms: Date.now() - started, load: load() };
      console.log(`# chain ${JSON.stringify(row)}`);
      if (out) appendFileSync(out, `${JSON.stringify(row)}\n`);
    }
    return;
  }

  for (const chain of chains) {
    const depth = chain;
    const maxUnits = chain + 1;
    for (const variant of ['låst', 'öppet'] as const) {
      const started = Date.now();
      let standing: SwapLesson[] = [...world.data.lessons, ...laid.map((lesson) => (variant === 'låst' ? lesson : { ...lesson, isLocked: false, isGenerated: true }))];
      const placedBy = new Array<number>(maxUnits).fill(0);
      let remains: string[] = [...dump.left];
      let searches = 0;
      for (let pass = 1; pass <= passes; pass += 1) {
      const asked = remains;
      remains = [];
      for (const key of asked) {
        const template = templateOf(key);
        const needs = world.needsOf(template);
        const allowed = needs === null ? [] : roomsByFit(world.rooms, needs, undefined, world.lockedRoomsOf?.(template, needs) ?? null);
        const lesson: SwapLesson = { ...template, roomId: allowed[0]?.id ?? null };
        const data = { ...world.data, lessons: standing };
        const context = new SwapContext(data, { unplaced: [lesson], closedWeeks: world.closedWeeks, sharedRooms: world.sharedRooms });
        const possible: PossibleWorld = { context, rooms: world.rooms, wishes: world.wishes, needsOf: world.needsOf, ...(world.lockedRoomsOf ? { lockedRoomsOf: world.lockedRoomsOf } : {}) };
        const unit = context.unitOf.get(lesson.id)!;
        const subject: PossibleSubject = { unit, lesson, unplaced: true };
        const roomWorld = makeRoomWorldOf(possible, { otherRooms: true });
        const length = lesson.endMinutes - lesson.startMinutes;
        const points = pointsOf(data, window);

        // The times of the week, those with the fewest lessons in the way first (a time a rule shuts is none), the cheapest of those first.
        const targets: Array<{ dayOfWeek: number; startMinutes: number; inTheWay: number; score: number; rooms: ReadonlyMap<string, string> | undefined }> = [];
        for (const dayOfWeek of window.days) {
          for (const startMinutes of startTimesOf(points, window, 5, length)) {
            const to = { dayOfWeek, startMinutes, endMinutes: startMinutes + length };
            const own = roomWorld.inTheWay(unit, to);
            const other = roomWorld.otherRoom?.(unit, to);
            const way = other && !other.closed && (own.closed || other.lessons.length < own.lessons.length) ? other : own;
            if (way.closed || way.lessons.length > maxUnits - 1) continue;
            if (variant === 'låst' && way.lessons.length > 0) continue;
            const score = costOf(possible, subject, { dayOfWeek, startMinutes, rooms: new Map([[lesson.id, lesson.roomId]]), roomChanged: false }).score;
            targets.push({ dayOfWeek, startMinutes, inTheWay: way.lessons.length, score, rooms: way.rooms });
          }
        }
        targets.sort((a, b) => a.inTheWay - b.inTheWay || a.score - b.score || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes);

        const startsOfSchool = [...new Set(standing.map((other) => other.startMinutes))].sort((a, b) => a - b);
        let done = false;
        for (const target of targets.slice(0, targetsMax)) {
          if (target.inTheWay === 0) {
            standing = [...standing, { ...lesson, dayOfWeek: target.dayOfWeek, startMinutes: target.startMinutes, endMinutes: target.startMinutes + length, roomId: target.rooms?.get(lesson.id) ?? lesson.roomId, isLocked: true }];
            placedBy[0]! += 1;
            done = true;
            break;
          }
          searches += 1;
          const result = await searchMakeRoom({
            picked: unit,
            placed: false,
            target: { dayOfWeek: target.dayOfWeek, startMinutes: target.startMinutes },
            unitOf: context.unitOf,
            starts: startsOfSchool,
            days: window.days,
            world: roomWorld,
            soft: (moves) => context.soft.evaluate(moves),
            judge: (sets) => Promise.resolve(sets.map(() => true)),
            limit: 1,
            budgetMs: 400,
            depth,
            maxUnits,
            ...(perUnit > 0 ? { perUnit } : {}),
            ...(maxCandidates > 0 ? { maxCandidates } : {}),
          });
          const proposal = result.proposals[0];
          if (!proposal) continue;
          const byId = new Map(proposal.moves.map((move) => [move.lessonId, move]));
          const own = byId.get(lesson.id)!;
          standing = standing.map((other) => {
            const move = byId.get(other.id);
            return move ? { ...other, dayOfWeek: move.to.dayOfWeek, startMinutes: move.to.startMinutes, endMinutes: move.to.endMinutes, roomId: move.room?.to ?? other.roomId, isLocked: true, isGenerated: false } : other;
          });
          standing = [...standing, { ...lesson, dayOfWeek: own.to.dayOfWeek, startMinutes: own.to.startMinutes, endMinutes: own.to.endMinutes, roomId: own.room?.to ?? lesson.roomId, isLocked: true }];
          placedBy[proposal.moves.length - 1]! += 1;
          done = true;
          break;
        }
        if (!done) remains.push(key);
      }
      if (remains.length === asked.length) break;
      }
      const row = {
        week: dump.week,
        rounds: dump.rounds,
        chain,
        variant,
        targetsMax,
        perUnit,
        maxCandidates,
        passes,
        leftBefore: dump.left.length,
        placedByMoves: placedBy,
        leftAfter: remains.length,
        searches,
        // Class days with no lunch break on the board the chain leaves: as the board asks it (the lessons Generera keeps, so a lesson handed over counts for nothing), and with
        // every lesson that stands counted (what the pupils would get if the board were published as it is).
        classesWithoutBreak: classesWithoutBreakAmong({ ...world.data, lessons: standing }, standing).length,
        classesWithoutBreakAllLessons: classesWithoutBreakAmong({ ...world.data, lessons: standing.map((lesson) => ({ ...lesson, isLocked: true })) }, standing).length,
        ms: Date.now() - started,
        load: load(),
      };
      console.log(`# chain ${JSON.stringify(row)}`);
      if (out) appendFileSync(out, `${JSON.stringify(row)}\n`);
      if (dumpTo && variant === 'öppet' && chain === chains[chains.length - 1]) {
        const own = standing.filter((lesson) => requirementOf.has(lesson.id.split('#')[0]!));
        writeFileSync(dumpTo, JSON.stringify({ week: dump.week, rounds: dump.rounds, laid: own.map((lesson) => ({ key: lesson.id, requirementId: lesson.id.split('#')[0], nth: Number(lesson.id.split('#')[1]), dayOfWeek: lesson.dayOfWeek, startMinutes: lesson.startMinutes, endMinutes: lesson.endMinutes, roomId: lesson.roomId })), left: remains }));
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
