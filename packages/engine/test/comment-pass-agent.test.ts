import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommentPass, CommentPassList, CommentThread } from "@homestudio/contract/api";
import { codexArgs } from "../src/agent/codex-cli";
import { entriesOf, passTurn } from "../src/comment-pass";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { installCodex } from "./codex-fixtures";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** "Work comments" runs on the assistant chosen (860): the stand-ins for Codex, Claude Code and Antigravity, one engine each. */

const SCENE = `<template id="title">
  <div id="title-root" data-composition-id="title" data-width="1280" data-height="720"><h1>Hello</h1></div>
  <script>window.__timelines["title"] = gsap.timeline({ paused: true });</script>
</template>`;
const FAKE_CLAUDE = path.join(import.meta.dirname, "fake-claude.mjs");

let engine: Engine | null = null;
/** The engine's own address, which it checks every request for. */
let host = "";
afterEach(async () => {
  await engine?.close();
  engine = null;
});

const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never, headers: { host } });
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
const lines = async (file: string) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
const openThreads = async () => (await call("GET", "/api/threads?composition=demo")).json<{ threads: CommentThread[] }>().threads;

/** An engine listening on a made-up machine with all three assistants signed in, `id` the one chosen, and two comments open on `demo`. */
async function start(id: "claude" | "codex" | "agy") {
  const work = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-pass-")));
  const home = path.join(work, "home");
  const bin = path.join(work, "bin");
  await mkdir(path.join(home, ".codex"), { recursive: true });
  await mkdir(bin);
  await writeFile(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@example.com" } }));
  await writeFile(path.join(home, ".codex", "auth.json"), "{}");
  const codex = await installCodex(bin, [{ when: "comment", comments: "demo", say: "Both comments are answered." }]);
  const claudeLog = path.join(work, "claude.jsonl");
  const agyLog = path.join(work, "agy.log");
  await writeFile(path.join(work, "claude-plan.json"), JSON.stringify([{ output: {} }]));
  await writeFile(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`);
  await writeFile(path.join(bin, "agy"), `#!/bin/sh\necho started >> "${agyLog}"\n`);
  for (const program of ["claude", "agy"]) await chmod(path.join(bin, program), 0o755);

  const { project } = await makeProducer();
  const file = path.join(work, "homestudio.config.json");
  await writeFile(file, JSON.stringify({ agent: { env: { ...codex.env, FAKE_CLAUDE_PLAN: path.join(work, "claude-plan.json"), FAKE_CLAUDE_LOG: claudeLog } } }));
  const config = resolveConfig({ port: await freePort(), store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: project }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  config.file = file;
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => "c0ffee", agentScan: { home, env: { PATH: bin } } });
  await engine.app.listen({ host: config.host, port: config.port });
  host = `${config.host}:${config.port}`;

  expect((await call("POST", "/api/agents", { id })).statusCode).toBe(200);
  expect((await call("POST", "/api/compositions", { name: "demo", shots: [], width: 1280, height: 720, producer: "t" })).statusCode).toBe(201);
  expect((await call("POST", "/api/compositions/demo/authored", { slot: "title", html: SCENE, seconds: 4 })).statusCode).toBeLessThan(300);
  for (const words of ["Make the headline bigger.", "End it sooner."]) expect((await call("POST", "/api/compositions/demo/comments", { start: 0, end: 2, words })).statusCode).toBe(201);
  expect(await openThreads()).toHaveLength(2);
  return { codex, claude: async () => (await lines(claudeLog)).map((l) => JSON.parse(l) as { args: string[]; prompt: string }), agy: () => lines(agyLog) };
}

const list = async () => (await call("GET", "/api/comment-passes")).json<CommentPassList>();
/** Starts a pass and waits for its end. */
async function pass(): Promise<CommentPass> {
  const started = await call("POST", "/api/comment-passes", { composition: "demo" });
  expect(started.statusCode, started.body).toBe(201);
  const { id } = started.json<CommentPass>();
  return vi.waitFor(async () => {
    const now = (await call("GET", `/api/comment-passes/${id}`)).json<CommentPass>();
    expect(now.state).not.toBe("running");
    return now;
  }, { interval: 20, timeout: 20_000 });
}

// The stand-in CLIs are shell scripts, which Windows can't start.
describe.skipIf(process.platform === "win32")("working through comments", () => {
  it("starts the Codex chosen, once, and both comments get their answer", async () => {
    const on = await start("codex");
    expect(await list()).toEqual({ passes: [], agent: "Codex", cannot: null });
    const done = await pass();
    expect(done).toMatchObject({ agent: "Codex", state: "done", outcome: "Both comments are answered." });
    expect(done.entries.filter((e) => e.text.startsWith("answer_comment"))).toHaveLength(2);

    const calls = await on.codex.calls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).not.toContain("Agent tool");
    expect(await on.claude()).toEqual([]);
    // Answered, a comment waits on the owner: no thread is left to work.
    expect(await openThreads()).toEqual([]);
    const { comments } = (await call("GET", "/api/compositions/demo/comments")).json<{ comments: { id: string }[] }>();
    expect(comments).toHaveLength(2);
    for (const c of comments) expect(JSON.stringify(c)).toContain(`Done: ${c.id}.`);
  });

  it("gives Claude Code the same tools as before, and no shell or pen", async () => {
    const on = await start("claude");
    expect(await pass()).toMatchObject({ agent: "Claude Code", state: "done" });
    const [only, ...more] = await on.claude();
    expect(more).toEqual([]);
    const flag = (name: string) => only!.args[only!.args.indexOf(name) + 1]!;
    expect(flag("--allowedTools")).toBe("mcp__homestudio__*,Agent,Task,Read,Grep,Glob");
    expect(flag("--permission-mode")).toBe("dontAsk");
    expect(only!.args).toContain("--strict-mcp-config");
    expect(flag("--mcp-config")).toContain("/mcp/compose?tools=studio,comments,scenes,cues,camera,sound,film,shots");
    for (const tool of ["Bash", "Edit", "Write"]) expect(flag("--disallowedTools").split(",")).toContain(tool);
    expect(only!.prompt).toContain("Agent tool");
    expect(await on.codex.calls()).toEqual([]);
  });

  it("says plainly that Antigravity can't, and starts nothing", async () => {
    const on = await start("agy");
    const why = "Antigravity can't work through comments: it runs without asking permission, so HomeStudio can't limit what it changes. Pick Claude Code or Codex in Settings.";
    expect(await list()).toEqual({ passes: [], agent: "Antigravity", cannot: why });
    const refused = await call("POST", "/api/comment-passes", { composition: "demo" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "no_agent", message: why });
    expect((await list()).passes).toEqual([]);
    expect([await on.agy(), await on.claude(), await on.codex.calls()]).toEqual([[], [], []]);
    expect(await openThreads()).toHaveLength(2);
  });
});

it("holds Codex to HomeStudio's tools: no shell, nothing written, only the pass's tool sets", () => {
  const args = codexArgs("m", { sessionId: "s", first: true, cwd: "/app", ...passTurn("http://x/mcp/compose") }).join(" ");
  expect(args).toContain("--disable shell_tool");
  expect(args).toContain("sandbox_mode=read-only");
  expect(args).toContain("mcp_servers.homestudio.url=http://x/mcp/compose?tools=studio,comments,scenes,cues,camera,sound,film,shots");
});

it("reads a real Codex turn's lines into what the page shows", async () => {
  const read = (await lines(path.join(import.meta.dirname, "codex-stream.jsonl"))).flatMap((l) => entriesOf(l, new Map()).entries.map((e) => [e.kind, e.text]));
  expect(read).toEqual([
    ["text", "I’ll locate the scene and its captions."],
    ["tool", "composition (name set)"],
    ["tool", "$ /bin/zsh -lc 'ls scenes'"],
    ["error", "ls: scenes: No such file or directory"],
    ["tool", "Edit update /work/index.html"],
    ["text", "The caption is in."],
  ]);
});
