/**
 * E7b:s mätning: vad "får flytta" (E7a PR 2, `fillByMoving`) lägger av det påfyllningen lämnade, på korpusens veckor.
 *
 *   npx ts-node --transpile-only scripts/bench/fill-corpus-move.ts <katalog med veckor> <ut.jsonl> [--n 20,100] [--modes scatter,class] [--seeds 1,2,3,4,5] [--cap 30]
 *
 * Samma borttagning och samma planerare som `fill-corpus-dump.ts`; för de körningar som lämnade något över körs sedan `fillByMoving` med ett tak.
 * Domaren frågas inte (provet har ingen databas): `judge` säger ja till allt, så talen är ett övre tak för vad domaren släpper igenom.
 */
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fillByMoving } from '../../src/board-fill/fill-move';
import { planFill, windowOfFrames, type FillBrick, type FillWorld } from '../../src/board-fill/fill-plan';
import { removalOf, worldOfWeek } from './fill-corpus';

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback;
};

async function main(): Promise<void> {
  const directory = process.argv[2];
  const out = process.argv[3];
  if (!directory || !out || directory.startsWith('--')) throw new Error('Usage: fill-corpus-move.ts <katalog> <ut.jsonl> [flaggor]');
  const sizes = flag('n', '20,100').split(',').map(Number);
  const modes = flag('modes', 'scatter,class').split(',') as Array<'scatter' | 'class'>;
  const seeds = flag('seeds', '1,2,3,4,5').split(',').map(Number);
  const cap = Number(flag('cap', '30'));
  writeFileSync(out, '');
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.json')).sort()) {
    const name = file.replace(/\.json$/, '');
    const doc = JSON.parse(readFileSync(join(directory, file), 'utf8'));
    const { world, lessons } = worldOfWeek(doc);
    const classIds = new Set<string>(doc.request.groups.map((group: { id: string }) => group.id));
    const window = windowOfFrames(world.data);
    for (const mode of modes) {
      for (const count of sizes) {
        for (const seed of seeds) {
          const removed = removalOf(lessons, classIds, doc.cohorts, count, mode, seed);
          const gone = new Set(removed.map((lesson) => lesson.id));
          const bricks: FillBrick[] = removed.map((lesson) => ({
            key: lesson.id,
            lesson: { ...lesson, id: `fill:${lesson.id}`, dayOfWeek: 1, startMinutes: 0, endMinutes: lesson.endMinutes - lesson.startMinutes, roomId: null, isLocked: false, isGenerated: false },
          }));
          const thinned: FillWorld = { ...world, data: { ...world.data, lessons: world.data.lessons.filter((lesson) => !gone.has(lesson.id)) } };
          const plan = await planFill(thinned, bricks, window, { order: 'FEWEST', choice: 'KEEP_OPEN', stepMinutes: 30, starts: 'POINTS' });
          if (plan.left.length === 0) continue;
          const started = Date.now();
          const moving = await fillByMoving(thinned, window, plan.placed, plan.left, {
            maxMoved: cap,
            deadline: started + 20_000,
            stepMinutes: 30,
            starts: 'POINTS',
            judge: async (sets) => sets.map(() => true),
          });
          appendFileSync(
            out,
            `${JSON.stringify({
              week: name,
              mode,
              n: removed.length,
              seed,
              cap,
              leftBefore: plan.left.map((entry) => [entry.brick.key, entry.reason]),
              laidByMoving: moving.placed.map((entry) => [entry.brick.key, entry.moves ?? 0]),
              moved: moving.moved.length,
              leftAfter: moving.left.map((entry) => [entry.brick.key, entry.reason]),
              cut: moving.cut,
              ms: Date.now() - started,
              stats: moving.stats,
            })}\n`,
          );
          console.log(name, mode, count, seed, `left ${plan.left.length} -> ${moving.left.length}`, `moved ${moving.moved.length}`, `${Date.now() - started} ms`);
        }
      }
    }
  }
}

void main();
