import { MASS_EDIT_MAX_PASSES, couldHaveMadeRoom, orderOf, ringOf, writeUntilStill, type Attempt, type PlannedItem } from './mass-edit-plan';

/**
 * E5b: the loop that writes a selection (mass-edit-plan.ts) against EVERY small world, not against a few made-up ones (beslut 11, as E5a's search is held to an
 * exhaustive check). The world is a day of three one-hour places, three lessons, each with a class, a teacher and a room, and a clash is what the hand edit's judge
 * calls one at its core: two lessons in one place that share a class, a teacher or a room. `attempt` is that judge over the model, with a write that is kept when it
 * goes and not made when it does not, which is the contract the service gives the loop (a savepoint rolled back).
 *
 * What is held, for every world, every selection and every change that the world can be asked:
 *   1. SOUND. The timetable the loop leaves has no clash, and every lesson it says went through holds what the change gave it.
 *   2. ACCOUNTED FOR. Every lesson of the selection is either written or refused, and none twice.
 *   3. STILL. A lesson it refused is refused again alone, on the timetable it left (no lesson it could still have written is left).
 *   4. ORDER-FREE FOR WHAT IS POSSIBLE. If some order of the selection writes every lesson, the loop writes every lesson, for any order the list was given in: "20 go,
 *      2 clash" is not an accident of the list's order. The order made by orderOf is what does it: one pass writes as many as two.
 *   5. BACK. The inverse of what it wrote, taken in the reverse order, puts the timetable back exactly, and every step of it goes.
 */

type Lesson = { id: string; group: 'A' | 'B'; teacher: 'T1' | 'T2'; room: 'R1' | 'R2'; slot: number };
type Change = { slot?: number; room?: 'R1' | 'R2'; teacher?: 'T1' | 'T2' };
type World = Lesson[];

const PLACES = 3;
const SLOT_MIN = 60;

const clashes = (world: World): boolean =>
  world.some((a, i) => world.some((b, j) => i < j && a.slot === b.slot && (a.group === b.group || a.teacher === b.teacher || a.room === b.room)));

const planned = (lesson: Lesson, change: Change): PlannedItem => ({
  lessonId: lesson.id,
  from: { dayOfWeek: 1, startMinutes: lesson.slot * SLOT_MIN, endMinutes: (lesson.slot + 1) * SLOT_MIN },
  to: change.slot === undefined || change.slot === lesson.slot ? null : { dayOfWeek: 1, startMinutes: change.slot * SLOT_MIN, endMinutes: (change.slot + 1) * SLOT_MIN },
});

/** The judge over the model: the lesson with the change, kept when the timetable has no clash with it and left as it was when it has. */
function modelAttempt(world: World) {
  return async (item: { lessonId: string; change: Change }): Promise<Attempt<Lesson, string>> => {
    const index = world.findIndex((lesson) => lesson.id === item.lessonId);
    const before = world[index]!;
    world[index] = { ...before, ...item.change };
    if (clashes(world)) {
      world[index] = before;
      return { kind: 'REFUSED', refusal: 'CLASH' };
    }
    return { kind: 'APPLIED', result: before };
  };
}

const copy = (world: World): World => world.map((lesson) => ({ ...lesson }));

/** Every clash-free timetable of three lessons on three places: 2 classes x 2 teachers x 2 rooms x 3 places each, as many as the model allows. */
function worlds(): World[] {
  const options = (['A', 'B'] as const).flatMap((group) =>
    (['T1', 'T2'] as const).flatMap((teacher) => (['R1', 'R2'] as const).flatMap((room) => [0, 1, 2].map((slot) => ({ group, teacher, room, slot })))),
  );
  const found: World[] = [];
  for (const a of options)
    for (const b of options)
      for (const c of options) {
        const world: World = [
          { id: 'a', ...a },
          { id: 'b', ...b },
          { id: 'c', ...c },
        ];
        if (!clashes(world)) found.push(world);
      }
  return found;
}

/** The changes asked of a selection: the same for all (a place, a room, a teacher), and a shift of one place either way, which is a different place for each. */
function changesOf(selected: Lesson[]): Array<{ name: string; byId: Map<string, Change> }> {
  const all: Array<{ name: string; byId: Map<string, Change> }> = [];
  for (let slot = 0; slot < PLACES; slot += 1) all.push({ name: `to place ${slot}`, byId: new Map(selected.map((lesson) => [lesson.id, { slot }])) });
  for (const room of ['R1', 'R2'] as const) all.push({ name: `room ${room}`, byId: new Map(selected.map((lesson) => [lesson.id, { room }])) });
  for (const teacher of ['T1', 'T2'] as const) all.push({ name: `teacher ${teacher}`, byId: new Map(selected.map((lesson) => [lesson.id, { teacher }])) });
  for (const step of [1, -1]) {
    // A shift that leaves the day is not asked: the lessons that would be moved off it are not part of the selection's change.
    if (selected.every((lesson) => lesson.slot + step >= 0 && lesson.slot + step < PLACES)) {
      all.push({ name: `shift ${step}`, byId: new Map(selected.map((lesson) => [lesson.id, { slot: lesson.slot + step }])) });
    }
  }
  return all;
}

const subsets = <T,>(list: T[]): T[][] => list.reduce<T[][]>((acc, item) => [...acc, ...acc.map((rest) => [...rest, item])], [[]]).filter((subset) => subset.length > 0);

const permutations = <T,>(list: T[]): T[][] => (list.length <= 1 ? [list] : list.flatMap((item, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [item, ...rest])));

describe('mass-edit-plan: orderOf', () => {
  const item = (lessonId: string, from: number, to: number | null): PlannedItem => ({
    lessonId,
    from: { dayOfWeek: 1, startMinutes: from, endMinutes: from + 60 },
    to: to === null ? null : { dayOfWeek: 1, startMinutes: to, endMinutes: to + 60 },
  });

  it('puts a lesson after the lesson whose place it moves into, and keeps the order given where nothing depends on anything', () => {
    // 08:00 -> 09:00 and 09:00 -> 10:00: the second goes first, or the first meets it.
    expect(orderOf([item('a', 480, 540), item('b', 540, 600)]).map((entry) => entry.lessonId)).toEqual(['b', 'a']);
    // A day shifted back: the first goes first.
    expect(orderOf([item('a', 480, 420), item('b', 540, 480)]).map((entry) => entry.lessonId)).toEqual(['a', 'b']);
    // Nothing moves into anything: as given.
    expect(orderOf([item('c', 600, 840), item('a', 480, null), item('b', 540, 720)]).map((entry) => entry.lessonId)).toEqual(['c', 'a', 'b']);
  });

  it('does not lose a lesson in a ring, and a place on another day is another place', () => {
    const ring = orderOf([item('a', 480, 540), item('b', 540, 480)]);
    expect(ring.map((entry) => entry.lessonId).sort()).toEqual(['a', 'b']);
    const otherDay = { ...item('b', 540, 600), from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600 } };
    expect(orderOf([item('a', 480, 540), otherDay]).map((entry) => entry.lessonId)).toEqual(['a', 'b']);
  });
});

describe('mass-edit-plan: orderOf and the minutes between two lessons (changeover.ts, g681)', () => {
  const item = (lessonId: string, from: number, to: number | null, corridor?: number): PlannedItem => ({
    lessonId,
    from: { dayOfWeek: 1, startMinutes: from, endMinutes: from + 60 },
    to: to === null ? null : { dayOfWeek: 1, startMinutes: to, endMinutes: to + 60 },
    ...(corridor === undefined ? {} : { corridor }),
  });

  it('puts a lesson that is moved to within the corridor of the place another leaves after it: 08:00 -> 09:00 and 10:00 -> 11:00 with ten minutes between lessons', () => {
    // Without a corridor the two do not touch (09:00-10:00 and 10:00-11:00): as given.
    expect(orderOf([item('a', 480, 540), item('b', 600, 660)]).map((entry) => entry.lessonId)).toEqual(['a', 'b']);
    // With ten minutes the first lesson's new place runs into the second's old one: the second goes first, whatever the order of the list.
    expect(orderOf([item('a', 480, 540, 10), item('b', 600, 660, 10)]).map((entry) => entry.lessonId)).toEqual(['b', 'a']);
    expect(orderOf([item('b', 600, 660, 10), item('a', 480, 540, 10)]).map((entry) => entry.lessonId)).toEqual(['b', 'a']);
  });

  it('tries a lesson again that a lesson went through for within its corridor (the second pass), and not one that is further away', () => {
    expect(couldHaveMadeRoom(item('a', 480, 540, 10), [item('b', 600, 660, 10)])).toBe(true);
    expect(couldHaveMadeRoom(item('a', 480, 540, 10), [item('b', 615, 675, 10)])).toBe(false);
    expect(couldHaveMadeRoom(item('a', 480, 540), [item('b', 600, 660)])).toBe(false);
  });
});

describe('mass-edit-plan: orderOf and the resources a lesson takes', () => {
  // Three lessons at one place (08:00-09:00), each in a room of its own; the change gives each the room of the next and the last a free one.
  const here = { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 };
  const inRoom = (lessonId: string, from: string, to: string, over: Partial<PlannedItem> = {}): PlannedItem => ({
    lessonId,
    from: here,
    to: null,
    holds: { from: [`room:${from}`], to: [`room:${to}`] },
    ...over,
  });

  it('puts a lesson that takes a room after the lesson that lets it go, whatever the order of the list (a chain of rooms)', () => {
    const chain = [inRoom('a', 'r1', 'r2'), inRoom('b', 'r2', 'r3'), inRoom('c', 'r3', 'r4')];
    expect(orderOf(chain).map((entry) => entry.lessonId)).toEqual(['c', 'b', 'a']);
    expect(orderOf([...chain].reverse()).map((entry) => entry.lessonId)).toEqual(['c', 'b', 'a']);
  });

  it('holds a teacher to the same, and a co-teacher is a teacher', () => {
    const teacher = (lessonId: string, from: string, to: string): PlannedItem => ({ lessonId, from: here, to: null, holds: { from: [`teacher:${from}`], to: [`teacher:${to}`] } });
    expect(orderOf([teacher('a', 't1', 't2'), teacher('b', 't2', 't3')]).map((entry) => entry.lessonId)).toEqual(['b', 'a']);
  });

  it('waits only for a lesson at the same time that lets the resource go, and for no lesson that keeps it', () => {
    const elsewhere = { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 };
    // b holds r2 at another time: a does not wait for it.
    expect(orderOf([inRoom('a', 'r1', 'r2'), inRoom('b', 'r2', 'r3', { from: elsewhere })]).map((entry) => entry.lessonId)).toEqual(['a', 'b']);
    // b keeps r2 (changes nothing about it): a is refused whatever the order, so it is not made to wait for b.
    expect(orderOf([inRoom('a', 'r1', 'r2'), inRoom('b', 'r2', 'r2')]).map((entry) => entry.lessonId)).toEqual(['a', 'b']);
    // A lesson that names no resources is ordered as before.
    expect(orderOf([{ lessonId: 'a', from: here, to: null }, { lessonId: 'b', from: here, to: null }]).map((entry) => entry.lessonId)).toEqual(['a', 'b']);
  });

  it('writes every lesson of a row of rooms that some order writes, in every order of the list (every assignment of three lessons to rooms, three of four)', async () => {
    // The model's clash is two lessons in one place that share a room. Every injective assignment of three lessons to three of four rooms, and every room each could be given.
    const rooms = ['r1', 'r2', 'r3', 'r4'];
    const assignments = rooms.flatMap((x) => rooms.flatMap((y) => rooms.flatMap((z) => (new Set([x, y, z]).size === 3 ? [[x, y, z]] : []))));
    let rowsOfRooms = 0;
    for (const start of assignments) {
      for (const change of rooms.flatMap((x) => rooms.flatMap((y) => rooms.map((z) => [x, y, z])))) {
        const items = ['a', 'b', 'c'].map((lessonId, index) => ({ ...inRoom(lessonId, start[index]!, change[index]!), goes: change[index]! }));
        const attemptIn = (world: string[]) => async (item: { lessonId: string; goes: string }): Promise<Attempt<string, string>> => {
          const at = ['a', 'b', 'c'].indexOf(item.lessonId);
          const before = world[at]!;
          world[at] = item.goes;
          if (world.some((room, other) => other !== at && room === item.goes)) {
            world[at] = before;
            return { kind: 'REFUSED', refusal: 'ROOM' };
          }
          return { kind: 'APPLIED', result: before };
        };
        for (const given of [items, [...items].reverse()]) {
          const out = await writeUntilStill(orderOf(given), attemptIn([...start]));
          if (out.refused.length === 0) continue;
          // Some order of the three that writes all of them means the loop should have.
          const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
          for (const order of orders) {
            const world = [...start];
            let wrote = true;
            for (const index of order) if ((await attemptIn(world)(items[index]!)).kind === 'REFUSED') wrote = false;
            if (wrote) throw new Error(`an order writes every lesson and the loop did not: ${start.join()} -> ${change.join()} listed ${given.map((entry) => entry.lessonId).join('')}`);
          }
        }
        rowsOfRooms += 1;
      }
    }
    expect(rowsOfRooms).toBeGreaterThan(1000);
  });
});

describe('mass-edit-plan: ringOf, the lessons that wait for each other (g535 L-6)', () => {
  const here = { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 };
  const there = { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 };
  /** A lesson that stays at `from` in time and has its resources changed. */
  const holding = (lessonId: string, from: string[], to: string[], over: Partial<PlannedItem> = {}): PlannedItem => ({ lessonId, from: here, to: null, holds: { from, to }, ...over });
  const moving = (lessonId: string, from: PlannedItem['from'], to: PlannedItem['from']): PlannedItem => ({ lessonId, from, to });

  it('finds two lessons that take each other\'s teacher, and two that take each other\'s room, at one time', () => {
    expect([...ringOf([holding('a', ['teacher:t1'], ['teacher:t2']), holding('b', ['teacher:t2'], ['teacher:t1'])])].sort()).toEqual(['a', 'b']);
    expect([...ringOf([holding('a', ['room:r1'], ['room:r2']), holding('b', ['room:r2'], ['room:r1'])])].sort()).toEqual(['a', 'b']);
    // A co-teacher is a teacher, and a ring of three is a ring of three.
    expect([...ringOf([holding('a', ['teacher:t1'], ['teacher:t2']), holding('b', ['teacher:t2'], ['teacher:t3']), holding('c', ['teacher:t3'], ['teacher:t1'])])].sort()).toEqual(['a', 'b', 'c']);
  });

  it('finds two lessons that move into each other\'s place', () => {
    expect([...ringOf([moving('a', here, there), moving('b', there, here)])].sort()).toEqual(['a', 'b']);
  });

  it('finds no ring in a chain (the last takes what no lesson holds), and none in lessons that do not take what the other holds', () => {
    expect([...ringOf([holding('a', ['room:r1'], ['room:r2']), holding('b', ['room:r2'], ['room:r3']), holding('c', ['room:r3'], ['room:r4'])])]).toEqual([]);
    expect([...ringOf([holding('a', ['teacher:t1'], ['teacher:t2']), holding('b', ['teacher:t3'], ['teacher:t4'])])]).toEqual([]);
    expect([...ringOf([moving('a', here, there), moving('b', there, { dayOfWeek: 1, startMinutes: 600, endMinutes: 660 })])]).toEqual([]);
    expect([...ringOf([])]).toEqual([]);
  });

  it('is at one time only: two lessons that would take each other\'s teacher on different days wait for nothing', () => {
    const otherDay = { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 };
    expect([...ringOf([holding('a', ['teacher:t1'], ['teacher:t2']), holding('b', ['teacher:t2'], ['teacher:t1'], { from: otherDay })])]).toEqual([]);
  });

  describe('a ring is lessons that could be in each other\'s way (g544)', () => {
    const slot = (startMinutes: number, endMinutes: number) => ({ dayOfWeek: 1, startMinutes, endMinutes });
    /** A lesson held against `keys` (its class, its teacher) wherever it stands. */
    const held = (lessonId: string, from: PlannedItem['from'], to: PlannedItem['from'], keys: string[]): PlannedItem => ({ lessonId, from, to, holds: { from: keys, to: keys } });

    it('finds no ring in two lessons that stand over each other\'s places and are held against nothing in common: each is refused for the lessons beside it, and neither waits for the other', () => {
      expect([...ringOf([held('a', here, there, ['group:a', 'teacher:a', 'room:a']), held('b', there, here, ['group:b', 'teacher:b', 'room:b'])])]).toEqual([]);
    });

    it('finds the ring of two lessons of one class that exchange times, and of two that share a teacher', () => {
      expect([...ringOf([held('a', here, there, ['group:c', 'teacher:a']), held('b', there, here, ['group:c', 'teacher:b'])])].sort()).toEqual(['a', 'b']);
      expect([...ringOf([held('a', here, there, ['group:a', 'teacher:t']), held('b', there, here, ['group:b', 'teacher:t'])])].sort()).toEqual(['a', 'b']);
    });

    it('finds no ring in two lessons of one class that are moved to overlap each other: whatever the order, and in a swap too, they clash at the end', () => {
      // a: 08:00-09:00 -> 08:30-09:30 and b: 09:00-10:00 -> 08:15-09:15: each stands over the other's old place, and they stand over each other at the end.
      expect([...ringOf([held('a', slot(480, 540), slot(510, 570), ['group:c', 'teacher:a']), held('b', slot(540, 600), slot(495, 555), ['group:c', 'teacher:b'])])]).toEqual([]);
    });

    it('still finds the ring of teachers of two lessons that hold one time (what they take is what the other holds, and they end holding different things)', () => {
      const keys = (lessonId: string, from: string[], to: string[]): PlannedItem => ({ lessonId, from: here, to: null, holds: { from: ['group:' + lessonId, ...from], to: ['group:' + lessonId, ...to] } });
      expect([...ringOf([keys('a', ['teacher:t1'], ['teacher:t2']), keys('b', ['teacher:t2'], ['teacher:t1'])])].sort()).toEqual(['a', 'b']);
    });
  });

  it('leaves out a lesson that waits for a ring without being in it', () => {
    // c takes the room a lets go of, so c waits for a; a and b wait for each other; nothing waits for c.
    const ring = ringOf([
      holding('a', ['teacher:t1', 'room:r1'], ['teacher:t2', 'room:r9']),
      holding('b', ['teacher:t2'], ['teacher:t1']),
      holding('c', ['room:r5'], ['room:r1']),
    ]);
    expect([...ring].sort()).toEqual(['a', 'b']);
  });
});

describe('mass-edit-plan: writeUntilStill over every small world', () => {
  const allWorlds = worlds();

  it('has enough worlds to mean something', () => {
    expect(allWorlds.length).toBeGreaterThan(1000);
  });

  it('is sound, accounts for every lesson, is still when it ends, and is as good as the best order (1 to 4)', async () => {
    let runs = 0;
    let clashing = 0;
    let shifted = 0;
    for (const start of allWorlds) {
      for (const selected of subsets(start)) {
        for (const change of changesOf(selected)) {
          const items = selected.map((lesson) => ({ lessonId: lesson.id, change: change.byId.get(lesson.id)!, planned: planned(lesson, change.byId.get(lesson.id)!) }));
          // The list's order is the reverse of the one that would suit a shift: the loop must not depend on it.
          for (const given of [items, [...items].reverse()]) {
            const world = copy(start);
            const out = await writeUntilStill(
              orderOf(given.map((entry) => ({ ...entry, ...entry.planned }))),
              modelAttempt(world),
            );
            runs += 1;
            const label = `${JSON.stringify(start)} ${change.name} of ${selected.map((l) => l.id).join('')}`;
            // The order alone settles it: one pass writes as many lessons as the loop does with its second.
            const oneWorld = copy(start);
            const onePass = await writeUntilStill(orderOf(given.map((entry) => ({ ...entry, ...entry.planned }))), modelAttempt(oneWorld), 1);
            if (onePass.applied.length !== out.applied.length) throw new Error(`the order does not settle it alone: ${label}`);
            // 1. Sound.
            if (clashes(world)) throw new Error(`a clash is left: ${label}`);
            for (const { item } of out.applied) {
              const held = world.find((lesson) => lesson.id === item.lessonId)!;
              if (item.change.slot !== undefined && held.slot !== item.change.slot) throw new Error(`a lesson it wrote does not hold its place: ${label}`);
              if (item.change.room !== undefined && held.room !== item.change.room) throw new Error(`a lesson it wrote does not hold its room: ${label}`);
              if (item.change.teacher !== undefined && held.teacher !== item.change.teacher) throw new Error(`a lesson it wrote does not hold its teacher: ${label}`);
            }
            // 2. Accounted for.
            const ids = [...out.applied.map((entry) => entry.item.lessonId), ...out.refused.map((entry) => entry.item.lessonId)].sort();
            if (ids.join() !== selected.map((lesson) => lesson.id).sort().join()) throw new Error(`a lesson is lost or counted twice: ${label}`);
            // 3. Still: a refused lesson is refused again alone, on what was left.
            for (const { item } of out.refused) {
              const alone = copy(world);
              const again = await modelAttempt(alone)(item);
              if (again.kind === 'APPLIED') throw new Error(`a lesson it refused could still go: ${label} (${item.lessonId})`);
              clashing += 1;
            }
            // 4. As good as the best order: when some order writes every lesson, so does the loop.
            if (out.refused.length > 0) {
              for (const order of permutations(selected.map((lesson) => lesson.id))) {
                const trial = copy(start);
                let all = true;
                for (const id of order) {
                  const entry = items.find((candidate) => candidate.lessonId === id)!;
                  if ((await modelAttempt(trial)(entry)).kind === 'REFUSED') {
                    all = false;
                    break;
                  }
                }
                if (all) throw new Error(`an order writes every lesson and the loop did not: ${label} order ${order.join('')}`);
              }
            } else if (change.name.startsWith('shift')) {
              shifted += 1;
            }
          }
        }
      }
    }
    expect(runs).toBeGreaterThan(50_000);
    // The worlds are not all easy: lessons are refused, and shifts that go whole are among them.
    expect(clashing).toBeGreaterThan(1000);
    expect(shifted).toBeGreaterThan(1000);
  }, 120_000);

  it('puts the timetable back when the inverse of what it wrote is taken in the reverse order, every step going (5)', async () => {
    let restored = 0;
    for (const start of allWorlds) {
      for (const selected of subsets(start)) {
        for (const change of changesOf(selected)) {
          const items = selected.map((lesson) => ({ lessonId: lesson.id, change: change.byId.get(lesson.id)!, planned: planned(lesson, change.byId.get(lesson.id)!) }));
          const world = copy(start);
          const out = await writeUntilStill(orderOf(items.map((entry) => ({ ...entry, ...entry.planned }))), modelAttempt(world));
          // What each written lesson held before: `result` of the model's attempt, which is the lesson as it stood.
          for (const { item, result } of [...out.applied].reverse()) {
            const back = await modelAttempt(world)({
              lessonId: item.lessonId,
              change: { slot: result.slot, room: result.room, teacher: result.teacher },
            });
            if (back.kind === 'REFUSED') throw new Error(`a step back was refused: ${JSON.stringify(start)} ${change.name}`);
          }
          expect(world).toEqual(start);
          restored += 1;
        }
      }
    }
    expect(restored).toBeGreaterThan(20_000);
  }, 120_000);

  it('writes the same lessons when the second pass tries only the lessons that something went through for, and tries fewer (g535 M-6)', async () => {
    let tries = 0;
    let triesWithRule = 0;
    for (const start of allWorlds) {
      for (const selected of subsets(start)) {
        for (const change of changesOf(selected)) {
          const items = selected.map((lesson) => ({ change: change.byId.get(lesson.id)!, ...planned(lesson, change.byId.get(lesson.id)!) }));
          for (const given of [items, [...items].reverse()]) {
            const counted = (world: World, count: () => void) => {
              const judge = modelAttempt(world);
              return async (item: { lessonId: string; change: Change }) => {
                count();
                return judge(item);
              };
            };
            const every = await writeUntilStill(orderOf(given), counted(copy(start), () => (tries += 1)));
            const pruned = await writeUntilStill(orderOf(given), counted(copy(start), () => (triesWithRule += 1)), MASS_EDIT_MAX_PASSES, (item, _refusal, since) => couldHaveMadeRoom(item, since));
            const ids = (out: typeof every) => out.applied.map((entry) => entry.item.lessonId).join();
            if (ids(pruned) !== ids(every)) throw new Error(`the second pass left a lesson that could go: ${JSON.stringify(start)} ${change.name} of ${selected.map((l) => l.id).join('')}`);
          }
        }
      }
    }
    expect(triesWithRule).toBeLessThan(tries);
  }, 120_000);

  it('does not try again a lesson that no lesson went through for, and does try the one a lesson let go of its place for', async () => {
    const at = (lessonId: string, from: number, to: number | null): PlannedItem & { lessonId: string } => ({
      lessonId,
      from: { dayOfWeek: 1, startMinutes: from, endMinutes: from + 60 },
      to: to === null ? null : { dayOfWeek: 1, startMinutes: to, endMinutes: to + 60 },
    });
    const tried: string[] = [];
    // `a` goes at once. `b` asks for a place far from where `a` stood and is refused, `c` asks for the place `a` left and is refused until `a` has gone.
    const a = at('a', 480, 1200);
    const b = at('b', 600, 660);
    const c = at('c', 720, 480);
    let aHasGone = false;
    const out = await writeUntilStill(
      [c, b, a],
      async (item) => {
        tried.push(item.lessonId);
        if (item.lessonId === 'a') {
          aHasGone = true;
          return { kind: 'APPLIED', result: 'a' } as Attempt<string, string>;
        }
        return item.lessonId === 'c' && aHasGone ? ({ kind: 'APPLIED', result: 'c' } as Attempt<string, string>) : ({ kind: 'REFUSED', refusal: 'CLASH' } as Attempt<string, string>);
      },
      MASS_EDIT_MAX_PASSES,
      (item, _refusal, since) => couldHaveMadeRoom(item, since),
    );
    expect(out.applied.map((entry) => entry.item.lessonId)).toEqual(['a', 'c']);
    expect(out.refused.map((entry) => entry.item.lessonId)).toEqual(['b']);
    // c and b were tried first and refused, a went, and only c was tried again: b asks for a place that a did not stand in.
    expect(tried).toEqual(['c', 'b', 'a', 'c']);
  });

  it('gives the same answer twice for the same asking', async () => {
    const start = allWorlds[Math.floor(allWorlds.length / 2)]!;
    const selected = start;
    const change = changesOf(selected)[0]!;
    const items = selected.map((lesson) => ({ change: change.byId.get(lesson.id)!, ...planned(lesson, change.byId.get(lesson.id)!) }));
    const first = await writeUntilStill(orderOf(items), modelAttempt(copy(start)));
    const second = await writeUntilStill(orderOf(items), modelAttempt(copy(start)));
    expect(second.applied.map((entry) => entry.item.lessonId)).toEqual(first.applied.map((entry) => entry.item.lessonId));
    expect(second.refused.map((entry) => entry.item.lessonId)).toEqual(first.refused.map((entry) => entry.item.lessonId));
  });

  it('stops after the passes it is given, and a pass that writes nothing ends it sooner', async () => {
    let tries = 0;
    const out = await writeUntilStill(
      [{ lessonId: 'x' }, { lessonId: 'y' }],
      async () => {
        tries += 1;
        return { kind: 'REFUSED', refusal: 'no' } as Attempt<never, string>;
      },
      MASS_EDIT_MAX_PASSES,
    );
    // One pass of two tries, and nothing went, so no second.
    expect(tries).toBe(2);
    expect(out.refused.map((entry) => entry.item.lessonId)).toEqual(['x', 'y']);
    // A chain that needs a pass for each link is cut at the passes given.
    let live = 3;
    const chain = await writeUntilStill(
      [{ lessonId: 'p' }, { lessonId: 'q' }, { lessonId: 'r' }],
      async (item) => {
        // `p` goes only when `q` has, and `q` only when `r` has: the order given is the worst, and each pass writes one.
        const goes = (item.lessonId === 'r' && live === 3) || (item.lessonId === 'q' && live === 2) || (item.lessonId === 'p' && live === 1);
        if (goes) live -= 1;
        return goes ? ({ kind: 'APPLIED', result: item.lessonId } as Attempt<string, string>) : ({ kind: 'REFUSED', refusal: 'wait' } as Attempt<string, string>);
      },
      2,
    );
    expect(chain.applied.map((entry) => entry.item.lessonId)).toEqual(['r', 'q']);
    expect(chain.refused.map((entry) => entry.item.lessonId)).toEqual(['p']);
  });
});
