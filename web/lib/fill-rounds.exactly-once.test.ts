import { describe, expect, it } from "vitest";
import type { TrayBrick } from "@/lib/board-tray";
import { bricksOfRound, planRounds } from "./fill-rounds";

/* The rounds of planRounds cover every brick exactly once, whatever the school looks like, and bricksOfRound over an evolving tray never asks a brick twice or drops one (E7c). */

const brick = (group: string, post: string, nth: number): TrayBrick => ({
  postId: post,
  nth,
  partKey: post,
  lessonId: null,
  studentGroupId: group,
  subjectId: "s1",
  teacherId: "t1",
  coTeacherId: null,
  minutes: 60,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
});

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const keyOf = (b: TrayBrick) => `${b.postId}|${b.nth}`;

describe("planRounds covers every brick exactly once", () => {
  it("holds over 400 random schools: counts, the cap, one year per round, the order of the years, and the sequential walk", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rand = rng(seed);
      const cap = [5, 10, 40, 80][Math.floor(rand() * 4)]!;
      const groupCount = Math.floor(rand() * 25);
      const groups = new Map<string, { name: string; gradeLevel?: number | null }>();
      const bricks: TrayBrick[] = [];
      for (let g = 0; g < groupCount; g++) {
        const id = `g${g}`;
        const grade = rand() < 0.15 ? null : 1 + Math.floor(rand() * 9);
        if (rand() < 0.9) groups.set(id, { name: `${grade ?? "x"}${String.fromCharCode(65 + Math.floor(rand() * 4))}${g}`, gradeLevel: rand() < 0.1 ? undefined : grade });
        const posts = 1 + Math.floor(rand() * 6);
        for (let p = 0; p < posts; p++) {
          const lessons = Math.floor(rand() * (rand() < 0.1 ? 40 : 6));
          for (let n = 1; n <= lessons; n++) bricks.push(brick(id, `${id}-p${p}`, n));
        }
      }
      const rounds = planRounds(bricks, groups, cap);
      const perGroup = new Map<string, number>();
      for (const entry of bricks) perGroup.set(entry.studentGroupId, (perGroup.get(entry.studentGroupId) ?? 0) + 1);
      // The counts add up to the bricks, per group too.
      expect(rounds.reduce((sum, round) => sum + round.count, 0), `seed ${seed} total`).toBe(bricks.length);
      const planned = new Map<string, number>();
      for (const round of rounds) {
        expect(round.count, `seed ${seed} round size`).toBeGreaterThan(0);
        expect(round.count, `seed ${seed} cap`).toBeLessThanOrEqual(cap);
        for (const id of round.groupIds) {
          const grade = groups.get(id)?.gradeLevel ?? null;
          expect(grade, `seed ${seed} one year in a round`).toBe(round.grade);
        }
      }
      // A group that is not over the cap sits in exactly one round; one over the cap in several, each of its own.
      const roundsOf = new Map<string, number>();
      for (const round of rounds) for (const id of round.groupIds) roundsOf.set(id, (roundsOf.get(id) ?? 0) + 1);
      for (const [id, count] of perGroup) {
        const expected = Math.ceil(count / cap);
        expect(roundsOf.get(id) ?? 0, `seed ${seed} rounds of ${id}`).toBe(expected);
        planned.set(id, expected);
      }
      // Years come highest first, groups with no year last.
      const order = rounds.map((round) => round.grade ?? -Infinity);
      expect(order, `seed ${seed} order`).toEqual([...order].sort((a, b) => b - a));
      // The sequential walk: take each round in with every brick laid; what each round asks is exactly the plan and nothing is asked twice.
      let tray = [...bricks];
      const asked = new Set<string>();
      for (const round of rounds) {
        const ask = bricksOfRound(round, tray, cap);
        expect(ask.length, `seed ${seed} asks what was planned`).toBe(round.count);
        for (const entry of ask) {
          expect(asked.has(keyOf(entry)), `seed ${seed} ${keyOf(entry)} asked twice`).toBe(false);
          asked.add(keyOf(entry));
        }
        const laid = new Set(ask.map(keyOf));
        tray = tray.filter((entry) => !laid.has(keyOf(entry)));
      }
      expect(tray.length, `seed ${seed} nothing left`).toBe(0);
    }
  }, 60_000);

  it("takes the classes of a year in the order of their names, not of their ids", () => {
    const named = new Map([
      ["z-first", { name: "7A", gradeLevel: 7 }],
      ["a-last", { name: "7B", gradeLevel: 7 }],
    ]);
    const tray = [brick("a-last", "p1", 1), brick("z-first", "p2", 1)];
    expect(planRounds(tray, named, 80)).toEqual([{ grade: 7, groupIds: ["z-first", "a-last"], count: 2 }]);
  });
});
