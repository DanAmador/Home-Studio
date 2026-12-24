import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentJob, AgentsView, WorkflowForm } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** An agent picked while the engine runs is the one the next question goes to, and a session stays where it started (788). */

const FAKE_CLAUDE = path.join(import.meta.dirname, "fake-claude.mjs");
const bat = { name: "bat", set: { holds: "Bat" }, why: "A bat swings wide." };
const gun = { name: "gun", set: { holds: "Revolver" }, why: "A revolver knocks from afar." };

let engine: Engine | null = null;
let fake: FakeProducer;
let work: string;
let home: string;
afterEach(async () => {
  await engine?.close();
  engine = null;
});

const log = () => path.join(work, "calls.jsonl");
const release = () => path.join(work, "release");
const calls = async (): Promise<{ args: string[]; configDir: string | null }[]> =>
  (await readFile(log(), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never });
const until = (check: () => Promise<void>) => vi.waitFor(check, { interval: 10, timeout: 10_000 });
const ask = () => call("POST", "/api/agent/variations", { producer: "t", recipe: "cover", prompt: "three weapons", values: { seconds: 4, holds: "Fist" } });
const done = (id: string) => until(async () => expect(((await call("GET", `/api/agent/jobs/${id}`)).json() as AgentJob).state).toBe("done"));
const formAgent = async () => (await call("GET", "/api/workflows/find-moments/form?preset=stand-up")).json<WorkflowForm>().agent;

/** An engine that starts with no agent chosen, on a made-up machine with Claude Code installed under two accounts. */
async function start(plan: unknown[]) {
  const { project } = await makeProducer();
  work = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-live-")));
  home = path.join(work, "home");
  const bin = path.join(work, "bin");
  await mkdir(path.join(home, ".claude-work"), { recursive: true });
  await mkdir(bin);
  const account = JSON.stringify({ oauthAccount: { emailAddress: "a@example.com" } });
  await writeFile(path.join(home, ".claude.json"), account);
  await writeFile(path.join(home, ".claude-work", ".claude.json"), account);
  await writeFile(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`);
  await chmod(path.join(bin, "claude"), 0o755);
  await writeFile(path.join(work, "plan.json"), JSON.stringify(plan));
  const file = path.join(work, "homestudio.config.json");
  await writeFile(file, JSON.stringify({ agent: { env: { FAKE_CLAUDE_PLAN: path.join(work, "plan.json"), FAKE_CLAUDE_LOG: log() } } }));
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: project }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  config.file = file;
  expect(config.agent).toBeNull();
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "c0ffee", agentScan: { home, env: { PATH: bin } } });
}

// The stand-in CLI is a shell script, which Windows can't start.
describe.skipIf(process.platform === "win32")("an agent picked while the engine runs", () => {
  it("answers the next question with no restart", async () => {
    await start([{ output: { cases: [bat] } }]);
    expect(await formAgent()).toBe("Find clips needs an AI agent: pick Claude Code");
    expect((await ask()).statusCode).toBe(503);

    const picked = await call("POST", "/api/agents", { id: "claude" });
    expect(picked.statusCode).toBe(200);
    expect(picked.json<AgentsView>().agents.find((a) => a.id === "claude")).toMatchObject({ chosen: true, running: true });

    expect(await formAgent()).toBeNull();
    const job = await ask();
    expect(job.statusCode).toBe(202);
    await done(job.json<AgentJob>().id);
    expect(await calls()).toHaveLength(1);
  });

  it("never moves a turn under way, nor the session it belongs to, to the newly picked one", async () => {
    await start([]);
    await writeFile(path.join(work, "plan.json"), JSON.stringify([{ hold: release(), output: { cases: [bat, gun] } }, { output: { cases: [bat] } }]));
    fake.checkAnswer = () => (fake.checks.at(-1)!.parameters.holds === "Revolver" ? { ok: false, problems: [{ code: "invalid_parameter", parameter: "holds", message: "No." }] } : { ok: true, problems: [] });
    await call("POST", "/api/agents", { id: "claude" });
    const first = (await ask()).json<AgentJob>();
    await until(async () => expect(await calls()).toHaveLength(1));

    expect((await call("POST", "/api/agents", { id: "claude-work" })).statusCode).toBe(200);
    await writeFile(release(), "");
    await done(first.id);
    await done((await ask()).json<AgentJob>().id);

    const [turn, resumed, next] = await calls();
    const work2 = path.join(home, ".claude-work");
    expect([turn!.configDir, resumed!.configDir, next!.configDir]).toEqual([null, null, work2]);
    expect(resumed!.args).toContain("--resume");
  });
});
