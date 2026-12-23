import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { WorkflowRun } from "@homestudio/contract/api";
import type { AgentSessions, AgentTurn, TurnAnswer } from "../src/agent/session";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor, MAX_SESSIONS } from "../src/workflows/conductor";
import type { CallTool } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import type { Workflow } from "../src/workflows/run";

/** Claude's use through the conductor (709): at most MAX_SESSIONS sessions at once, a bad answer asked again, a timeout told as one, calls and model on the run. Check the words on a stub Claude. */

const TEXT = Array.from({ length: 150 }, (_, i) => `word${i}`);
const call: CallTool = async (tool) => (tool === "narration_brief" ? { composition: "show", voices: [{ clip: "c1", file: "show.m4a", words: TEXT.map((text, i) => ({ id: `c1:w${i}`, text, start: i, end: i + 0.5 })) }] } : {});
const words: Workflow = { id: "w", name: "W", inputs: { composition: "composition" }, nodes: [{ id: "check", node: "check-words", params: { piece_words: 50 } }] };
const GOOD = { sure: [], unsure: [], names: [] };

function rig(answer: (turn: AgentTurn, n: number) => Promise<TurnAnswer> | TurnAnswer, timeoutMs?: number) {
  const seen = { open: 0, peak: 0, turns: 0 };
  const sessions: AgentSessions = {
    model: "stub-model",
    resumeCommand: () => "",
    run: async (turn) => {
      const n = ++seen.turns;
      seen.peak = Math.max(seen.peak, ++seen.open);
      try {
        return await answer(turn, n);
      } finally {
        seen.open--;
      }
    },
  };
  const c = new Conductor({ store: new Store(mkdtempSync(path.join(tmpdir(), "claude-limits-"))), nodes: () => BUILTINS, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => true, compositionHead: async () => null, agent: { sessions, mcpUrl: "http://x/mcp", ...(timeoutMs ? { timeoutMs } : {}) } });
  const go = async (again?: string): Promise<WorkflowRun> => {
    const started = again ? await c.retry(again, { step: "check" }) : await c.run(words, { input: { composition: { kind: "composition", id: "show" } } });
    for (let i = 0; i < 400; i++) {
      const r = (await c.get(started.id))!;
      if (r.state !== "running") return r;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("never finished");
  };
  return { seen, go, c };
}

describe("Claude's use", () => {
  it("asks a malformed answer again and finishes, counting every call and naming the model", async () => {
    const r = rig((_, n) => ({ ok: true, output: n === 2 ? "not a list" : GOOD }));
    const run = await r.go();
    expect(run.state).toBe("done");
    expect(r.seen.turns).toBe(5); // the names, three pieces and one retry
    expect(run.claude.used).toBe(5);
    expect((run.claude as { model?: string }).model).toBe("stub-model");
    const asked = run.items.find((i) => i.id === "check@run")!.asked as unknown as { attempt: number; model: string }[];
    // In the order they ended: the retry of the first piece ends after its neighbours.
    expect(asked.map((a) => a.attempt)).toEqual([1, 1, 1, 1, 2]);
    expect(asked[0]!.model).toBe("stub-model");
    await r.c.stop();
  });

  it("keeps the finished pieces when a later one fails for good, and asks only the rest on Run again", async () => {
    let broken = true;
    const r = rig((turn) => (broken && turn.prompt.includes("w140:word140") ? { ok: false, error: "boom" } : { ok: true, output: GOOD }));
    const run = await r.go();
    expect(run.state).toBe("failed");
    const before = r.seen.turns;
    expect(before).toBe(1 + 2 + 3); // the names, two pieces, and three tries at the third
    broken = false;
    const again = await r.go(run.id);
    expect(again.state).toBe("done");
    expect(r.seen.turns - before).toBe(1); // the names and the two finished pieces are kept, only the third is asked
    await r.c.stop();
  });

  it("reads a timeout as a timeout and does not ask again", async () => {
    const r = rig((turn) => new Promise<TurnAnswer>((resolve) => turn.signal?.addEventListener("abort", () => resolve({ ok: false, error: "aborted" }))), 60);
    const run = await r.go();
    expect(run.state).toBe("failed");
    expect(run.items.find((i) => i.id === "check@run")!.error).toContain("timed out");
    expect(r.seen.turns).toBe(1);
    await r.c.stop();
  });

  it("lets one question's timeout end only its own try, and sends none that still waited (783)", async () => {
    // The names are answered; of the pieces, the second never is, the others answer after it has timed out.
    const aborted: number[] = [];
    const r = rig(
      (turn, n) =>
        new Promise<TurnAnswer>((resolve) => {
          turn.signal.addEventListener("abort", () => (aborted.push(n), resolve({ ok: false, error: "aborted" })));
          if (n === 1) resolve({ ok: true, output: GOOD });
          else if (!turn.prompt.includes("\nWords: w50:")) setTimeout(() => resolve({ ok: true, output: GOOD }), 100);
        }),
      300,
    );
    const run = await r.go();
    expect(run.state).toBe("failed");
    expect(run.items.find((i) => i.id === "check@run")!.error).toContain("timed out");
    expect(aborted).toEqual([3]);
    await r.c.stop();
  });

  it("never has more than MAX_SESSIONS sessions open across runs", async () => {
    const r = rig(async () => {
      await new Promise((go) => setTimeout(go, 30));
      return { ok: true, output: GOOD };
    });
    const runs = await Promise.all(Array.from({ length: 6 }, () => r.go()));
    expect(runs.every((x) => x.state === "done")).toBe(true);
    expect(r.seen.peak).toBeLessThanOrEqual(MAX_SESSIONS);
    expect(r.seen.peak).toBeGreaterThan(0);
    await r.c.stop();
  });
});
