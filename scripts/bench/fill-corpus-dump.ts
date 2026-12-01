/**
 * E7b:s mätning, steg 1: vad påfyllningen (E7a) lägger och lämnar på korpusens veckor, som en rad per körning till `ask-engine-corpus.py exp2`.
 *
 *   npx ts-node --transpile-only scripts/bench/fill-corpus-dump.ts <katalog med veckor> <ut.jsonl> [--n 20,100] [--modes scatter,class] [--seeds 1,2,3,4,5]
 *
 * Samma borttagning och samma planerare som `fill-corpus.ts` (importerad, inte kopierad), med E7a:s val: färst starter först, håll öppet, punkter.
 * Raden bär borttagna nycklar, det som lades (dag, minuter, sal) och det som blev över med skäl. Domaren frågas inte (provet har ingen databas).
 */
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { planFill, windowOfFrames, type FillBrick, type FillWorld } from '../../src/board-fill/fill-plan';
import { removalOf, worldOfWeek } from './fill-corpus';

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback;
};

async function main(): Promise<void> {
  const directory = process.argv[2];
  const out = process.argv[3];
  if (!directory || !out || directory.startsWith('--')) throw new Error('Usage: fill-corpus-dump.ts <katalog> <ut.jsonl> [flaggor]');
  const sizes = flag('n', '20,100').split(',').map(Number);
  const modes = flag('modes', 'scatter,class').split(',') as Array<'scatter' | 'class'>;
  const seeds = flag('seeds', '1,2,3,4,5').split(',').map(Number);
  // --lock: every lesson of the witness is one the generation keeps (a school laid by hand), which is when the class's lunch break is asked of what the fill lays.
  const lock = process.argv.includes('--lock');
  writeFileSync(out, '');
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.json')).sort()) {
    const name = file.replace(/\.json$/, '');
    const doc = JSON.parse(readFileSync(join(directory, file), 'utf8'));
    const read = worldOfWeek(doc);
    const { lessons } = read;
    const world: FillWorld = lock ? { ...read.world, data: { ...read.world.data, lessons: read.world.data.lessons.map((lesson) => ({ ...lesson, isLocked: true, isGenerated: false })) } } : read.world;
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
          appendFileSync(
            out,
            `${JSON.stringify({
              week: name,
              mode,
              n: removed.length,
              seed,
              removed: [...gone],
              placed: plan.placed.map((entry) => ({ key: entry.brick.key, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId })),
              left: plan.left.map((entry) => [entry.brick.key, entry.reason]),
              elapsedMs: plan.stats.elapsedMs,
            })}\n`,
          );
          console.log(name, mode, count, seed, `${plan.placed.length}/${removed.length}`, plan.stats.elapsedMs);
        }
      }
    }
  }
}

void main();
