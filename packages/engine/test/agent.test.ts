import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentJob, AgentJobState, VariationsRequest, VariationsResult } from "@homestudio/contract/api";
import { ALLOWED_TOOLS, DENIED_INSTALLS, DENIED_READS, ClaudeCli, shellQuote, StreamReader } from "../src/agent/claude-cli";
import { AgentLane } from "../src/agent/lane";
import { CASES_SCHEMA } from "../src/agent/prompt";
import type { AgentSessions, AgentTurn, TurnAnswer } from "../src/agent/session";
import { AGENT_TIMEOUT_MS, ConfigError, resolveConfig } from "../src/config";
import { ProducerUnavailable } from "../src/errors";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** Fastify's `inject` sends `host: localhost:80`. */
const INJECT_PORT = 80;
const FAKE_CLAUDE = path.join(import.meta.dirname, "fake-claude.mjs");
const STREAM_LINES = 6;

let engine: Engine | null;
let fake: FakeProducer;
let project: string;
let store: string;
let work: string;

beforeEach(async () => {
  project = (await makeProducer()).project;
  store = await makeStore();
  work = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-agent-")));
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = null;
});

afterEach(async () => {
  await engine?.close();
});

const logFile = () => path.join(work, "calls.jsonl");

/** The first session was told to stop. Windows has no SIGTERM to catch: its tree is ended (`stopTree`), so its process is gone. */
async function stopped(): Promise<void> {
  if (process.platform !== "win32") return expect(await readFile(`${logFile()}.signals`, "utf8")).toBe("SIGTERM 0\n");
  const pid = Number(await readFile(`${logFile()}.pid`, "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
}

/** Starts an engine whose agent is the fake CLI, answering `plan` (one step per invocation). Without a plan, no agent. */
async function start(plan: unknown[] | null, agent: Record<string, unknown> = {}): Promise<Engine> {
  if (plan) await writeFile(path.join(work, "plan.json"), JSON.stringify(plan));
  const env = { FAKE_CLAUDE_PLAN: path.join(work, "plan.json"), FAKE_CLAUDE_LOG: logFile(), CLAUDE_CONFIG_DIR: "~/.claude-test" };
  const config = resolveConfig(
    {
      port: INJECT_PORT,
      store,
      producers: [{ id: "t", adapter: "fake", path: project }],
      ...(plan ? { agent: { command: FAKE_CLAUDE, env, ...agent } } : {}),
    },
    project,
    { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" },
  );
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "c0ffee" });
  return engine;
}

const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never });

const ask = (over: Partial<VariationsRequest> = {}): VariationsRequest => ({
  producer: "t",
  recipe: "cover",
  prompt: "three weapons that knock the bulky body out fastest",
  values: { seconds: 4, holds: "Fist" },
  ...over,
});

async function enqueue(over: Partial<VariationsRequest> = {}): Promise<AgentJob> {
  const answer = await call("POST", "/api/agent/variations", ask(over));
  expect(answer.statusCode).toBe(202);
  return answer.json() as AgentJob;
}

const job = async (id: string) => (await call("GET", `/api/agent/jobs/${id}`)).json() as AgentJob;
const until = (check: () => Promise<void> | void) => vi.waitFor(check, { interval: 10, timeout: 5000 });
const reaches = (id: string, state: AgentJobState) => until(async () => expect((await job(id)).state).toBe(state));

/** Each invocation of the fake CLI: its args, cwd and CLAUDE_CONFIG_DIR. */
async function calls(): Promise<{ args: string[]; prompt: string; cwd: string; configDir: string | null }[]> {
  if (!existsSync(logFile())) return [];
  return (await readFile(logFile(), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

const bat = { name: "bat", set: { holds: "Bat" }, why: "A bat swings wide." };
const gun = { name: "gun", set: { holds: "Revolver" }, why: "A revolver knocks from afar." };
const fixedGun = { name: "gun", set: { holds: "Shotgun" }, why: "A shotgun is allowed and knocks hard." };

describe("asking for variations", () => {
  it("runs the configured CLI in the producer's folder with every flag, and checks each case over the current values", async () => {
    await start([{ output: { cases: [bat, gun] } }]);
    const queued = await enqueue();
    expect(queued).toMatchObject({ kind: "variations", state: "queued", cwd: project, model: "sonnet", turns: 0, error: null, result: null });
    // Each path quoted as a shell reads it: bare on a Mac, quoted where Windows' backslashes are in it (764).
    const env = `FAKE_CLAUDE_PLAN=${shellQuote(path.join(work, "plan.json"))} FAKE_CLAUDE_LOG=${shellQuote(logFile())} CLAUDE_CONFIG_DIR=${shellQuote(path.join(homedir(), ".claude-test"))}`;
    expect(queued.resume).toBe(`cd ${shellQuote(project)} && ${env} ${shellQuote(FAKE_CLAUDE)} --resume ${queued.sessionId} --mcp-config '{"mcpServers":{"homestudio":{"type":"http","url":"http://127.0.0.1:80/mcp?tools=shots"}}}'`);

    await reaches(queued.id, "done");
    const [first, ...more] = await calls();
    expect(more).toEqual([]);
    expect(first!.cwd).toBe(project);
    expect(first!.configDir).toBe(path.join(homedir(), ".claude-test"));
    const { args, prompt } = first!;
    expect(args[0]).toBe("-p");
    expect(args).not.toContain(prompt);
    expect(prompt).toContain('the recipe "cover" of the HomeStudio producer "t"');
    expect(prompt).toContain("> three weapons that knock the bulky body out fastest");
    expect(prompt).toContain('"holds": "Fist"');
    expect(prompt).toContain("`recipe` first");
    expect(flag(args, "--session-id")).toBe(queued.sessionId);
    expect(args).not.toContain("--resume");
    expect(flag(args, "--output-format")).toBe("stream-json");
    expect(args).toContain("--verbose");
    expect(flag(args, "--model")).toBe("sonnet");
    expect(JSON.parse(flag(args, "--json-schema")!)).toEqual(CASES_SCHEMA);
    expect(JSON.parse(flag(args, "--mcp-config")!)).toEqual({ mcpServers: { homestudio: { type: "http", url: "http://127.0.0.1:80/mcp?tools=shots" } } });
    expect(args).toContain("--strict-mcp-config");
    expect(flag(args, "--allowedTools")).toBe(ALLOWED_TOOLS.join(","));
    expect(ALLOWED_TOOLS).toEqual(["mcp__homestudio__*", "Read(./**)"]);
    expect(flag(args, "--disallowedTools")).toBe(["Bash", "Edit", "Write", "NotebookEdit", ...DENIED_READS, ...DENIED_INSTALLS].join(","));

    expect(fake.checks).toEqual([
      { recipe: "cover", parameters: { seconds: 4, holds: "Bat" } },
      { recipe: "cover", parameters: { seconds: 4, holds: "Revolver" } },
    ]);
    const done = await job(queued.id);
    expect(done).toMatchObject({ turns: 1, error: null });
    expect(done.startedAt).not.toBeNull();
    expect(done.endedAt).not.toBeNull();
    expect(done.result).toEqual({ cases: [{ ...bat, check: { ok: true, problems: [] } }, { ...gun, check: { ok: true, problems: [] } }] });
  });

  it("names the shot to start from when there is one", async () => {
    await start([{ output: { cases: [bat] } }]);
    const queued = await enqueue({ fromShot: "exp/a" });
    await reaches(queued.id, "done");
    expect((await calls())[0]!.prompt).toContain('started from the shot "exp/a"');
  });

  it("sends the failing checks back to the same session once, and keeps the corrected cases", async () => {
    const refused = { ok: false, problems: [{ code: "invalid_parameter" as const, parameter: "holds", message: "No item Revolver." }] };
    fake.checkAnswer = () => (fake.checks.at(-1)!.parameters.holds === "Revolver" ? refused : { ok: true, problems: [] });
    await start([{ output: { cases: [bat, gun] } }, { output: { cases: [bat, fixedGun] } }]);
    const queued = await enqueue();
    await reaches(queued.id, "done");

    const [first, second, ...more] = await calls();
    expect(more).toEqual([]);
    expect(flag(second!.args, "--resume")).toBe(queued.sessionId);
    expect(flag(first!.args, "--session-id")).toBe(queued.sessionId);
    expect(second!.args).not.toContain("--session-id");
    expect(second!.prompt).toContain('- case "gun", parameter "holds": No item Revolver.');
    // Every other flag is the first turn's.
    const rest = (args: string[]) => args.slice(2).filter((a) => a !== "--resume" && a !== "--session-id" && a !== queued.sessionId);
    expect(rest(second!.args)).toEqual(rest(first!.args));

    const done = await job(queued.id);
    expect(done.turns).toBe(2);
    expect((done.result as VariationsResult).cases.map((c) => [c.name, c.set, c.check?.ok])).toEqual([
      ["bat", { holds: "Bat" }, true],
      ["gun", { holds: "Shotgun" }, true],
    ]);
  });

  it("resumes only once: cases that still fail their check end the job done, with the check to show", async () => {
    fake.checkAnswer = () => ({ ok: false, problems: [{ code: "invalid_parameter", parameter: "holds", message: "No." }] });
    await start([{ output: { cases: [gun] } }]);
    const queued = await enqueue();
    await reaches(queued.id, "done");
    expect(await calls()).toHaveLength(2);
    expect(((await job(queued.id)).result as VariationsResult).cases[0]!.check).toMatchObject({ ok: false });
  });

  it("marks a case the producer couldn't check unchecked, without failing the job or resuming", async () => {
    fake.checkAnswer = () => Promise.reject(new ProducerUnavailable("filming", "HomeStudio is filming."));
    await start([{ output: { cases: [bat] } }]);
    const queued = await enqueue();
    await reaches(queued.id, "done");
    expect(await calls()).toHaveLength(1);
    expect(((await job(queued.id)).result as VariationsResult).cases[0]).toEqual({ ...bat, check: null, unchecked: { code: "filming", message: "HomeStudio is filming." } });
  });

  it("asks once more when the answer doesn't fit the schema, then fails with the reason", async () => {
    await start([{ output: { cases: [{ name: "Big Bat", set: {}, why: "x" }] } }, { output: { nope: true } }]);
    const queued = await enqueue();
    await reaches(queued.id, "failed");
    const [, second] = await calls();
    expect(second!.prompt).toContain("didn't fit the schema: /cases/0/name must match pattern");
    expect(flag(second!.args, "--resume")).toBe(queued.sessionId);
    const failed = await job(queued.id);
    expect(failed.error).toMatch(/still didn't fit the schema after a fix-up: .*must have required property 'cases'/);
    expect(failed.turns).toBe(2);
    expect(fake.checks).toEqual([]);
  });

  it("fails with the session's own words when it ends in an error, or without an answer", async () => {
    await start([{ error: "Failed to authenticate: OAuth session expired and could not be refreshed" }, { exit: 3 }]);
    const expired = await enqueue();
    await reaches(expired.id, "failed");
    expect((await job(expired.id)).error).toBe("The session failed: Failed to authenticate: OAuth session expired and could not be refreshed");

    const gone = await enqueue();
    await reaches(gone.id, "failed");
    expect((await job(gone.id)).error).toBe("The session ended without an answer (exit code 3): fake-claude: gave up");
  });

  it("stops a session that runs past its timeout with SIGTERM, and fails the job", async () => {
    await start([{ hang: true }], { timeoutMs: 300 });
    const queued = await enqueue();
    await reaches(queued.id, "failed");
    expect((await job(queued.id)).error).toBe("The session took longer than 300 ms and was stopped.");
    await until(stopped);
  });

  it("runs one job at a time, in the order asked", async () => {
    const hold = path.join(work, "go");
    await start([{ hold, output: { cases: [bat] } }, { output: { cases: [gun] } }]);
    const first = await enqueue();
    const second = await enqueue({ prompt: "something else" });
    await reaches(first.id, "running");
    // "running" is set at the spawn; the fake CLI writes down its call once node has started it.
    await until(async () => expect(await calls()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    expect((await job(second.id)).state).toBe("queued");
    expect(await calls()).toHaveLength(1);

    await writeFile(hold, "");
    await reaches(second.id, "done");
    const [a, b] = [await job(first.id), await job(second.id)];
    expect(a.state).toBe("done");
    expect(b.startedAt! >= a.endedAt!).toBe(true);
    expect((await calls()).map((c) => flag(c.args, "--session-id"))).toEqual([first.sessionId, second.sessionId]);
    // Newest first.
    expect(((await call("GET", "/api/agent/jobs")).json() as AgentJob[]).map((j) => j.id)).toEqual([second.id, first.id]);
  });

  it("cancels a running session with SIGTERM, a queued job at once, and refuses an ended or unknown one", async () => {
    await start([{ hang: true }]);
    const running = await enqueue();
    const waiting = await enqueue();
    await until(async () => expect(await calls()).toHaveLength(1));

    const queuedCancel = await call("POST", `/api/agent/jobs/${waiting.id}/cancel`);
    expect(queuedCancel.json()).toMatchObject({ state: "cancelled", error: "Cancelled before it ran." });

    expect((await call("POST", `/api/agent/jobs/${running.id}/cancel`)).statusCode).toBe(200);
    await reaches(running.id, "cancelled");
    expect((await job(running.id)).error).toBe("Cancelled while it ran.");
    await until(stopped);
    expect(await calls()).toHaveLength(1);

    expect((await call("POST", `/api/agent/jobs/${running.id}/cancel`)).statusCode).toBe(409);
    expect((await call("POST", "/api/agent/jobs/nope/cancel")).statusCode).toBe(404);
    expect((await call("GET", "/api/agent/jobs/nope")).statusCode).toBe(404);
  });

  it("refuses an unknown producer and a request without a sentence", async () => {
    await start([{ output: { cases: [bat] } }]);
    expect((await call("POST", "/api/agent/variations", ask({ producer: "nope" }))).statusCode).toBe(404);
    expect((await call("POST", "/api/agent/variations", ask({ prompt: "" }))).statusCode).toBe(400);
  });
});

describe("the store", () => {
  it("keeps each job as agents/<id>.json once it ends, beside its raw stream lines in a .jsonl the .gitignore leaves out", async () => {
    await start([{ output: { cases: [bat] } }]);
    const queued = await enqueue();
    await reaches(queued.id, "done");
    await until(async () => expect(JSON.parse(await readFile(path.join(store, "agents", `${queued.id}.json`), "utf8"))).toEqual(await job(queued.id)));

    const lines = (await readFile(path.join(store, "agents", `${queued.id}.jsonl`), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines).toHaveLength(STREAM_LINES);
    expect(lines.map((l) => l.type)).toEqual(["system", "assistant", "user", "assistant", "user", "result"]);
    expect(lines.every((l) => l.session_id === queued.sessionId)).toBe(true);
    expect(lines.at(-1).structured_output).toEqual({ cases: [bat] });

    expect(await readFile(path.join(store, ".gitignore"), "utf8")).toContain("agents/*.jsonl\n");
  });

  it("adds the transcripts to the .gitignore of a store made before they were ignored", async () => {
    const old = new Store(store);
    await old.ensure();
    await writeFile(path.join(store, ".gitignore"), "*.mp4\nqueue/\n");
    await start([{ output: { cases: [bat] } }]);
    expect(await readFile(path.join(store, ".gitignore"), "utf8")).toBe("*.mp4\nqueue/\nagents/*.jsonl\nconversations/\n");
  });

  it("fails a job that was running when the engine stopped, and runs the queued ones on start", async () => {
    const kept = new Store(store);
    const base = { kind: "variations", input: ask(), cwd: project, resume: "", model: "sonnet", turns: 0, startedAt: null, endedAt: null, error: null, result: null };
    const crashed = { ...base, id: "a1", sessionId: "11111111-1111-4111-8111-111111111111", state: "running", turns: 1, enqueuedAt: "2026-10-04T10:00:00.000Z" };
    const checking = { ...base, id: "a2", sessionId: "22222222-2222-4222-8222-222222222222", state: "checking", turns: 1, enqueuedAt: "2026-10-04T10:01:00.000Z" };
    const waiting = { ...base, id: "a3", sessionId: "33333333-3333-4333-8333-333333333333", state: "queued", enqueuedAt: "2026-10-04T10:02:00.000Z" };
    for (const j of [crashed, checking, waiting]) await kept.writeJson(`agents/${j.id}.json`, j);

    await start([{ output: { cases: [bat] } }]);
    for (const id of ["a1", "a2"]) {
      const failed = await job(id);
      expect(failed).toMatchObject({ state: "failed", error: "The engine restarted while this job ran." });
      expect(failed.endedAt).not.toBeNull();
    }
    await reaches("a3", "done");
    expect(flag((await calls())[0]!.args, "--session-id")).toBe(waiting.sessionId);
  });

  it("leaves a job running when the engine closes under it, for the next start to fail", async () => {
    await start([{ hang: true }]);
    const queued = await enqueue();
    await reaches(queued.id, "running");
    await until(async () => expect(await calls()).toHaveLength(1));
    await engine!.close();
    engine = null;
    expect(JSON.parse(await readFile(path.join(store, "agents", `${queued.id}.json`), "utf8")).state).toBe("running");
    await until(stopped);

    await start([{ output: { cases: [bat] } }]);
    expect(await job(queued.id)).toMatchObject({ state: "failed", error: "The engine restarted while this job ran." });
  });
});

describe("without an agent", () => {
  it("answers every agent route with 503 no_agent", async () => {
    await start(null);
    for (const [method, url] of [
      ["POST", "/api/agent/variations"],
      ["GET", "/api/agent/jobs"],
      ["GET", "/api/agent/jobs/x"],
      ["POST", "/api/agent/jobs/x/cancel"],
    ] as const) {
      const answer = await call(method, url, method === "POST" && url.endsWith("variations") ? ask() : undefined);
      expect(answer.statusCode, url).toBe(503);
      expect(answer.json()).toMatchObject({ error: "no_agent" });
    }
  });

  it("uses a shell's own sessions instead of the CLI, and announces each change", async () => {
    const turns: AgentTurn[] = [];
    const sessions: AgentSessions = {
      model: "shell-model",
      run: async (turn): Promise<TurnAnswer> => (turns.push(turn), { ok: true, output: { cases: [bat] } }),
      resumeCommand: (cwd, id) => `open ${cwd} ${id}`,
    };
    const config = resolveConfig({ port: INJECT_PORT, store, producers: [{ id: "t", adapter: "fake", path: project }] }, project, { HOMESTUDIO_FFMPEG: "x" });
    engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, agent: sessions });
    const queued = await enqueue();
    expect(queued).toMatchObject({ model: "shell-model", resume: `open ${project} ${queued.sessionId}` });
    await reaches(queued.id, "done");
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ first: true, cwd: project, sessionId: queued.sessionId, mcpUrl: "http://127.0.0.1:80/mcp?tools=shots" });
  });
});

describe("the lane's events", () => {
  it("emits the job on every change: queued, running, checking, done", async () => {
    const states: AgentJobState[] = [];
    const kept = new Store(store);
    const lane = new AgentLane({
      store: kept,
      sessions: { model: "m", run: async () => ({ ok: true, output: { cases: [bat] } }), resumeCommand: () => "" },
      producerOf: (id) => (id === "t" ? { id, name: id, path: project, adapter: "fake", shotsDir: project, module: null, settings: {} } : null),
      adapterOf: () => fake,
      mcpUrl: "http://127.0.0.1:1/mcp",
      timeoutMs: AGENT_TIMEOUT_MS,
      emit: (job) => states.push(job.state),
    });
    await lane.load();
    lane.start();
    const queued = lane.enqueue(ask());
    await until(() => expect(lane.get(queued.id)?.state).toBe("done"));
    await lane.flush();
    expect(states).toEqual(["queued", "running", "checking", "done"]);
  });
});

describe("reading the CLI's stream", () => {
  const read = async (file: string) => {
    const reader = new StreamReader();
    for (const line of (await readFile(path.join(import.meta.dirname, file), "utf8")).split("\n").filter(Boolean)) reader.read(line);
    return reader;
  };

  it("takes the answer from the result event's structured_output", async () => {
    const reader = await read("agent-stream.jsonl");
    expect(reader.answer(0, "")).toEqual({ ok: true, output: {} });
  });

  it("fails on a recorded expired login, which the CLI reports as subtype success with is_error", async () => {
    const reader = await read("agent-auth-failed.jsonl");
    expect(reader.answer(1, "")).toEqual({ ok: false, error: "The session failed: Failed to authenticate: OAuth session expired and could not be refreshed" });
  });

  it("falls back to the StructuredOutput tool's input, then to the result text as JSON", () => {
    const tool = new StreamReader();
    tool.read(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "StructuredOutput", input: { cases: [] } }] } }));
    tool.read(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done" }));
    expect(tool.answer(0, "")).toEqual({ ok: true, output: { cases: [] } });

    const text = new StreamReader();
    text.read("not json");
    text.read(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: '{"cases":[]}' }));
    expect(text.answer(0, "")).toEqual({ ok: true, output: { cases: [] } });
  });

  it("says when the command can't be started", async () => {
    const cli = new ClaudeCli({ command: path.join(work, "no-such-claude"), env: {}, model: "sonnet", timeoutMs: 1000, plugins: [] });
    const answer = await cli.run({ sessionId: "s", first: true, prompt: "p", cwd: work, schema: {}, mcpUrl: "u", onLine: () => undefined, signal: new AbortController().signal });
    expect(answer).toMatchObject({ ok: false, error: expect.stringContaining("Couldn't start") });
  });
});

describe("a long prompt", () => {
  it("reaches the CLI on standard input, not in its command line", async () => {
    const plan = path.join(work, "plan.json");
    await writeFile(plan, JSON.stringify([{ output: { cases: [bat] } }]));
    const log = path.join(work, "long.jsonl");
    const cli = new ClaudeCli({ command: FAKE_CLAUDE, env: { FAKE_CLAUDE_PLAN: plan, FAKE_CLAUDE_LOG: log }, model: "sonnet", timeoutMs: 20000, plugins: [] });
    const prompt = `${"Zoom on the fat body. ".repeat(9091)}end`;
    expect(prompt.length).toBeGreaterThan(200_000);
    const answer = await cli.run({ sessionId: "s1", first: true, prompt, cwd: work, mcpUrl: "http://127.0.0.1:80/mcp", onLine: () => undefined, signal: new AbortController().signal });
    expect(answer).toEqual({ ok: true, output: { cases: [bat] } });
    const [call] = (await readFile(log, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; prompt: string });
    expect(call!.prompt).toBe(prompt);
    expect(call!.args.every((a) => a.length < 5000)).toBe(true);
  });
});

describe("the agent config", () => {
  const resolve = (agent: unknown) => resolveConfig({ producers: [{ id: "t", adapter: "fake", path: "/p" }], agent }, "/r").agent;

  it("is null when absent, and resolves ~ in the command and env with a sonnet default and ten minutes", () => {
    expect(resolve(undefined)).toBeNull();
    expect(resolve({ command: "~/.local/bin/claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-personal", X: "a~b" } })).toEqual({
      command: path.join(homedir(), ".local/bin/claude"),
      env: { CLAUDE_CONFIG_DIR: path.join(homedir(), ".claude-personal"), X: "a~b" },
      model: "sonnet",
      timeoutMs: 600_000,
      plugins: [],
    });
    expect(resolve({ command: "c", plugins: ["hyperframes@hyperframes", "~/plugins/mine"] })!.plugins).toEqual(["hyperframes@hyperframes", path.join(homedir(), "plugins/mine")]);
    expect(resolve({ command: "/bin/claude", model: "opus", timeoutMs: 5000 })).toMatchObject({ model: "opus", timeoutMs: 5000 });
  });

  it("refuses an agent with env or timeout of the wrong kind", () => {
    expect(() => resolve({ command: "c", env: { A: 1 } })).toThrow(ConfigError);
    expect(() => resolve({ command: "c", timeoutMs: -1 })).toThrow(ConfigError);
    expect(() => resolve({ command: "c", plugins: "hyperframes" })).toThrow(ConfigError);
  });
});
