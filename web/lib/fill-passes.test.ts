import { describe, expect, it, vi } from "vitest";
import type { FillRound } from "@/lib/fill-rounds";
import { FILL_PASSES_MAX, runFillPasses, type FillPassAnswer, type FillPassPorts } from "./fill-passes";

/*
 * PASS ON PASS IN ONE PRESS (E21): the order of the doors. A board is a number of bricks that a pass can lay some of; the doors are made of it, so that what is held is the run and not
 * the dialog or the gateway: when it plans afresh, when it asks, when it writes, when it stops.
 */

const round = (group: string, grade: number | null = 7): FillRound => ({ grade, groupIds: [group], count: 1 });

/** A board with `left` bricks in a number of rounds, of which each pass lays what `layPerPass` says (0 once they are out). */
function board(layPerPass: number[], rounds: FillRound[] = [round("a"), round("b", 6)]) {
  const calls: string[] = [];
  let pass = 0;
  let cancelled = false;
  let left = layPerPass.reduce((sum, n) => sum + n, 0) + 3;
  const ports: FillPassPorts<{ n: number }> = {
    async plan() {
      calls.push("plan");
      pass += 1;
      return left === 0 ? [] : rounds;
    },
    async propose(r, passed, at) {
      calls.push(`ask ${at.pass}.${at.round} passed=${passed}`);
      const wanted = at.round === 1 ? (layPerPass[pass - 1] ?? 0) : 0;
      return { proposal: { n: wanted }, asked: 2, placed: wanted > 0 ? wanted : 0 } satisfies FillPassAnswer<{ n: number }>;
    },
    async take(answer, at) {
      calls.push(`take ${at.pass}.${at.round}`);
      left -= answer.proposal.n;
      return { laid: answer.proposal.n, moved: 1 };
    },
    cancelled: () => cancelled,
  };
  return { ports, calls, cancel: () => { cancelled = true; } };
}

describe("pass on pass until a pass lays nothing", () => {
  it("plans each pass afresh, asks each round, takes in what is placed, and ends at the first pass that lays nothing", async () => {
    const { ports, calls } = board([4, 2, 0]);
    const result = await runFillPasses(ports);
    expect(result).toMatchObject({ passes: 3, tookIn: 2, laid: 6, moved: 2, stopped: "NOTHING" });
    expect(result.perPass.map((entry) => [entry.pass, entry.asked, entry.tookIn, entry.laid])).toEqual([[1, 2, 1, 4], [2, 2, 1, 2], [3, 2, 0, 0]]);
    expect(calls).toEqual([
      "plan", "ask 1.1 passed=0", "take 1.1", "ask 1.2 passed=0",
      "plan", "ask 2.1 passed=0", "take 2.1", "ask 2.2 passed=0",
      "plan", "ask 3.1 passed=0", "ask 3.2 passed=0",
    ]);
  });

  it("takes in nothing for a round that places nothing, and says so as a pass that laid nothing", async () => {
    const { ports, calls } = board([0]);
    const result = await runFillPasses(ports);
    expect(result).toMatchObject({ passes: 1, tookIn: 0, laid: 0, stopped: "NOTHING" });
    expect(calls.filter((call) => call.startsWith("take"))).toEqual([]);
  });

  it("ends when nothing is left that a fill can lay, before it asks anything", async () => {
    const empty: FillPassPorts<unknown> = { plan: async () => [], propose: vi.fn(), take: vi.fn(), cancelled: () => false };
    expect(await runFillPasses(empty)).toMatchObject({ passes: 0, stopped: "EMPTY", laid: 0 });
    expect(empty.propose).not.toHaveBeenCalled();
  });

  it("makes at most the cap, and says it was the cap that ended it", async () => {
    const { ports } = board([5, 5, 5, 5, 5, 5, 5, 5]);
    const result = await runFillPasses(ports);
    expect(FILL_PASSES_MAX).toBe(6);
    expect(result).toMatchObject({ passes: 6, stopped: "CAP", laid: 30, tookIn: 6 });
    expect((await runFillPasses(board([5, 5, 5, 5]).ports, 2))).toMatchObject({ passes: 2, stopped: "CAP", laid: 10 });
  });

  it("stops between steps when the person says stop, counts what was taken in, and cuts no write", async () => {
    const { ports, calls, cancel } = board([4, 4, 4]);
    const take = ports.take;
    ports.take = async (answer, at) => {
      cancel();
      return take(answer, at);
    };
    const result = await runFillPasses(ports);
    expect(result).toMatchObject({ passes: 1, tookIn: 1, laid: 4, stopped: "CANCELLED" });
    expect(calls).toEqual(["plan", "ask 1.1 passed=0", "take 1.1"]);
  });

  it("writes nothing for a question that was answered after the person said stop (the step before a write is a step too)", async () => {
    const { ports, calls, cancel } = board([4, 4]);
    const propose = ports.propose;
    ports.propose = async (round, passed, at) => {
      const answer = await propose(round, passed, at);
      cancel();
      return answer;
    };
    const result = await runFillPasses(ports);
    expect(result).toMatchObject({ passes: 1, tookIn: 0, laid: 0, stopped: "CANCELLED" });
    expect(calls).toEqual(["plan", "ask 1.1 passed=0"]);
  });

  it("stops before the first step when it was cancelled at once", async () => {
    const { ports, calls, cancel } = board([4]);
    cancel();
    expect(await runFillPasses(ports)).toMatchObject({ passes: 0, stopped: "CANCELLED" });
    expect(calls).toEqual([]);
  });

  it("goes on past what an earlier round of the same class asked and left, as a class over the cap does", async () => {
    const same = [round("a"), round("a"), round("b", 6)];
    const { ports, calls } = board([3, 0], same);
    await runFillPasses(ports);
    // The first round asked 2 and laid 3 (so left 0); the second is the same class and goes on past what the first left; the third is another class and passes nothing.
    expect(calls.filter((call) => call.startsWith("ask 1."))).toEqual(["ask 1.1 passed=0", "ask 1.2 passed=0", "ask 1.3 passed=0"]);
    const left = board([0], same);
    await runFillPasses(left.ports);
    expect(left.calls.filter((call) => call.startsWith("ask"))).toEqual(["ask 1.1 passed=0", "ask 1.2 passed=2", "ask 1.3 passed=0"]);
  });

  it("goes on without a round whose Ta in was refused when the door says nothing was written, and counts it; any other failure ends the run", async () => {
    const { ports } = board([4, 4, 0]);
    const take = ports.take;
    let writes = 0;
    ports.take = async (answer, at) => {
      writes += 1;
      if (writes === 1) throw new Error("the check refused");
      return take(answer, at);
    };
    ports.recover = (failure) => ((failure as Error).message === "the check refused" ? "REFUSED" : null);
    const result = await runFillPasses(ports);
    // The first pass laid nothing (its one write was refused), and a pass that lays nothing ends the run: the refusal is not asked over and over.
    expect(result).toMatchObject({ passes: 1, tookIn: 0, refused: 1, laid: 0, stopped: "NOTHING" });
    const other = board([4, 4]);
    const takeOther = other.ports.take;
    let n = 0;
    other.ports.take = async (answer, at) => {
      n += 1;
      if (n === 2) throw new Error("down");
      return takeOther(answer, at);
    };
    other.ports.recover = (failure) => ((failure as Error).message === "the check refused" ? "REFUSED" : null);
    expect(await runFillPasses(other.ports)).toMatchObject({ passes: 2, tookIn: 1, laid: 4, stopped: "FAILED" });
  });

  it("lays on with the rounds that were not refused, in the same pass", async () => {
    const three = [round("a"), round("b", 6), round("c", 5)];
    const calls: string[] = [];
    let pass = 0;
    const ports: FillPassPorts<{ round: string }> = {
      plan: async () => {
        pass += 1;
        return pass === 1 ? three : [];
      },
      propose: async (r, _passed, at) => ({ proposal: { round: r.groupIds[0]! }, asked: 2, placed: 2 }),
      take: async (answer) => {
        calls.push(answer.proposal.round);
        if (answer.proposal.round === "b") throw new Error("refused");
        return { laid: 2, moved: 0 };
      },
      recover: () => "REFUSED",
      cancelled: () => false,
    };
    const result = await runFillPasses(ports);
    expect(calls).toEqual(["a", "b", "c"]);
    expect(result).toMatchObject({ tookIn: 2, refused: 1, laid: 4 });
    expect(result.perPass[0]).toMatchObject({ asked: 3, tookIn: 2, refused: 1, laid: 4 });
  });

  it("does not ask a round again that the check has refused, in a later pass of the same run, and asks again one that the board had changed under (g769 M4)", async () => {
    const calls: string[] = [];
    let pass = 0;
    const two = [round("a"), round("b", 6)];
    const ports: FillPassPorts<{ round: string }> = {
      plan: async () => {
        pass += 1;
        return pass <= 3 ? two : [];
      },
      propose: async (r, _passed, at) => {
        calls.push(`ask ${at.pass}.${r.groupIds[0]}`);
        return { proposal: { round: r.groupIds[0]! }, asked: 2, placed: 2 };
      },
      take: async (answer, at) => {
        // Round a is always refused; round b lays in the first two passes, and is found changed under in the third.
        if (answer.proposal.round === "a") throw new Error("refused");
        if (at.pass === 3) throw new Error("changed");
        return { laid: at.pass === 1 ? 2 : 1, moved: 0 };
      },
      recover: (failure) => ((failure as Error).message === "refused" ? "REFUSED" : (failure as Error).message === "changed" ? "CHANGED" : null),
      cancelled: () => false,
    };
    const result = await runFillPasses(ports);
    // Round a is asked in pass 1 only; round b in every pass.
    expect(calls).toEqual(["ask 1.a", "ask 1.b", "ask 2.b", "ask 3.b"]);
    expect(result).toMatchObject({ passes: 3, refused: 1, changed: 1, laid: 3, stopped: "NOTHING" });
  });

  it("asks the next round of a class over the cap when the check refused its first: it holds other bricks (g769b)", async () => {
    const calls: string[] = [];
    const two: FillRound[] = [
      { grade: 7, groupIds: ["x"], count: 30 },
      { grade: 7, groupIds: ["x"], count: 30 },
    ];
    let pass = 0;
    const ports: FillPassPorts<{ at: number }> = {
      plan: async () => {
        pass += 1;
        return pass === 1 ? two : [];
      },
      propose: async (_r, passed, at) => {
        calls.push(`ask ${at.pass}.${at.round} passed=${passed}`);
        return { proposal: { at: at.round }, asked: 30, placed: 5 };
      },
      take: async (answer) => {
        if (answer.proposal.at === 1) throw new Error("refused");
        return { laid: 5, moved: 0 };
      },
      recover: (failure) => ((failure as Error).message === "refused" ? "REFUSED" : null),
      cancelled: () => false,
    };
    const result = await runFillPasses(ports);
    expect(calls).toEqual(["ask 1.1 passed=0", "ask 1.2 passed=30"]);
    expect(result).toMatchObject({ passes: 1, refused: 1, tookIn: 1, laid: 5 });
  });

  it("says which step threw when the run ends on a failure: a question, the reading of the tray, or a write", async () => {
    const asked = board([4]);
    asked.ports.propose = async () => {
      throw new Error("down");
    };
    expect(await runFillPasses(asked.ports)).toMatchObject({ stopped: "FAILED", failedAt: "ASK" });
    const planned = board([4]);
    planned.ports.plan = async () => {
      throw new Error("down");
    };
    expect(await runFillPasses(planned.ports)).toMatchObject({ stopped: "FAILED", failedAt: "PLAN" });
    const written = board([4]);
    written.ports.take = async () => {
      throw new Error("down");
    };
    expect(await runFillPasses(written.ports)).toMatchObject({ stopped: "FAILED", failedAt: "TAKE" });
  });

  it("returns what was taken in, and why, when a question or a write is refused", async () => {
    const { ports } = board([4, 4]);
    const take = ports.take;
    let writes = 0;
    ports.take = async (answer, at) => {
      writes += 1;
      if (writes === 2) throw new Error("refused");
      return take(answer, at);
    };
    const result = await runFillPasses(ports);
    expect(result).toMatchObject({ passes: 2, tookIn: 1, laid: 4, stopped: "FAILED" });
    expect((result.failure as Error).message).toBe("refused");
    const asking = board([4]);
    asking.ports.propose = async () => {
      throw new Error("down");
    };
    expect(await runFillPasses(asking.ports)).toMatchObject({ passes: 1, tookIn: 0, stopped: "FAILED" });
  });

  it("says each step as it begins", async () => {
    const { ports } = board([2, 0]);
    const steps: string[] = [];
    ports.step = (now) => steps.push(`${now.pass}.${now.round}.${now.stage}.${now.laid}`);
    await runFillPasses(ports);
    expect(steps).toEqual(["1.0.PLAN.0", "1.1.ASK.0", "1.1.TAKE.0", "1.2.ASK.2", "2.0.PLAN.2", "2.1.ASK.2", "2.2.ASK.2"]);
  });
});
