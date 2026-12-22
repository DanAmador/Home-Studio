import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentJob, ComposeResult } from "@homestudio/contract/api";
import { cliArgs } from "../src/agent/claude-cli";
import { COMPOSE_SCHEMA, COMPOSE_TOOLS } from "../src/agent/compose";
import { HYPERFRAMES_NPX } from "../src/compositions/check";
import { AgentLane } from "../src/agent/lane";
import type { AgentTurn, TurnAnswer } from "../src/agent/session";
import { AGENT_TIMEOUT_MS } from "../src/config";
import { Store } from "../src/store";
import { makeStore } from "./fixtures";

const until = (check: () => void) => vi.waitFor(check, { interval: 5, timeout: 3000 });
const answer = { summary: "Two shots, the fat body zoomed in.", changes: [{ what: "a zoom on p1", why: "the brief asks for the fat body" }], missingShots: [] };

/** A lane with one composition, a scripted session and a scripted HyperFrames check. */
async function setup(turns: TurnAnswer[], checks: { passed: boolean; findings: string }[]) {
  const store = new Store(await makeStore());
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-comp-")));
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "composition.json"), "{}");
  const seen: AgentTurn[] = [];
  const captured: string[] = [];
  const lane = new AgentLane({
    store,
    sessions: { model: "sonnet", run: async (turn) => (seen.push(turn), turns.shift() ?? { ok: false, error: "no more turns" }), resumeCommand: (cwd, id, mcp) => `${cwd} ${id} ${mcp}` },
    producerOf: () => null,
    adapterOf: () => null,
    mcpUrl: "http://127.0.0.1:1/mcp",
    composeMcpUrl: "http://127.0.0.1:1/mcp/compose",
    compositionFolder: (name) => (name === "demo" ? folder : null),
    checkComposition: async () => checks.shift() ?? { passed: true, findings: "" },
    captureComposition: async (name, label) => void captured.push(`${name}: ${label}`),
    timeoutMs: AGENT_TIMEOUT_MS,
    emit: () => undefined,
  });
  await lane.load();
  lane.start();
  return { lane, folder, seen, captured };
}

const done = async (lane: AgentLane, id: string): Promise<AgentJob> => {
  await until(() => expect(["done", "failed"]).toContain(lane.get(id)?.state));
  return lane.get(id)!;
};

describe("a compose job", () => {
  it("runs its session in the composition's folder, with the write tools and the compose MCP, then checks and records what it wrote as one edit", async () => {
    const { lane, folder, seen, captured } = await setup([{ ok: true, output: answer }], [{ passed: true, findings: "" }]);
    const queued = lane.enqueueCompose({ composition: "demo", brief: "Zoom on the fat body." });
    expect(queued).toMatchObject({ kind: "compose", cwd: folder, resume: expect.stringContaining("/mcp/compose?tools=studio,") });
    const job = await done(lane, queued.id);
    expect(job.state).toBe("done");
    expect(job.result as ComposeResult).toEqual({ ...answer, check: { passed: true, findings: "" } });
    expect(seen[0]).toMatchObject({ cwd: folder, first: true, mcpUrl: "http://127.0.0.1:1/mcp/compose?tools=studio,scenes,cues,camera,sound,library,comments,shots", schema: COMPOSE_SCHEMA, tools: COMPOSE_TOOLS });
    expect(seen[0]!.prompt).toContain("Zoom on the fat body.");
    expect(captured).toEqual(["demo: by the agent: Two shots, the fat body zoomed in."]);
  });

  it("sends HyperFrames' findings back to the same session once, then ends with what the check says", async () => {
    const { lane, seen } = await setup(
      [{ ok: true, output: answer }, { ok: true, output: answer }],
      [{ passed: false, findings: "✗ #cap 1:1 contrast" }, { passed: false, findings: "✗ still" }],
    );
    const job = await done(lane, lane.enqueueCompose({ composition: "demo", brief: "b" }).id);
    expect(seen.map((t) => t.first)).toEqual([true, false]);
    expect(seen[1]!.sessionId).toBe(seen[0]!.sessionId);
    expect(seen[1]!.prompt).toContain("✗ #cap 1:1 contrast");
    expect(job).toMatchObject({ state: "done", turns: 2 });
    expect((job.result as ComposeResult).check).toEqual({ passed: false, findings: "✗ still" });
  });

  it("sends a malformed answer back once, and fails if it's still malformed", async () => {
    const { lane, seen } = await setup([{ ok: true, output: { summary: 3 } }, { ok: true, output: {} }], []);
    const job = await done(lane, lane.enqueueCompose({ composition: "demo", brief: "b" }).id);
    expect(seen).toHaveLength(2);
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/still didn't fit the schema/);
  });

  it("refuses a composition there isn't", async () => {
    const { lane } = await setup([], []);
    expect(() => lane.enqueueCompose({ composition: "none", brief: "b" })).toThrow(/No composition "none"/);
  });
});

describe("a session's tools", () => {
  it("are the read-only set unless the turn says, and a compose turn's own when it does", () => {
    const turn = { sessionId: "s", first: true, prompt: "p", cwd: "/c", schema: {}, mcpUrl: "u" };
    const at = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
    expect(at(cliArgs("m", turn), "--allowedTools")).toBe("mcp__homestudio__*,Read(./**)");
    const compose = cliArgs("m", { ...turn, tools: COMPOSE_TOOLS });
    expect(at(compose, "--allowedTools")).toContain(`Edit,Write,Skill,Bash(${HYPERFRAMES_NPX} lint:*)`);
    expect(at(compose, "--disallowedTools")).toMatch(/^NotebookEdit,WebFetch,WebSearch,Read\(/);
  });
});
