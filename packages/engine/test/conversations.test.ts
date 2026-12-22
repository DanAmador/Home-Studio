import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, ComposeRequest, Conversation, Mention, NarrationBrief, ResolvedMention, Script as StudioScript } from "@homestudio/contract/api";
import { cliArgs, pluginFolders } from "../src/agent/claude-cli";
import { COMPOSE_TOOLS, composePrompt } from "../src/agent/compose";
import { HYPERFRAMES_NPX } from "../src/compositions/check";
import { firstPrompt, scriptText, turnPrompt } from "../src/agent/conversation-prompt";
import { ConversationError, Conversations, readLine } from "../src/agent/conversations";
import type { AgentSessions, AgentTurn, TurnAnswer } from "../src/agent/session";
import { scriptOf, type ScriptScene } from "../src/compositions/script";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

const until = (check: () => void) => vi.waitFor(check, { interval: 5, timeout: 3000 });

const line = (event: unknown) => JSON.stringify(event);
const init = line({ type: "system", subtype: "init", session_id: "s", tools: ["Read", "Edit", "mcp__homestudio__composition", "mcp__homestudio__set_cue"], mcp_servers: [{ name: "homestudio", status: "connected" }] });
const words = (text: string) => line({ type: "assistant", message: { content: [{ type: "text", text }] } });
const toolUse = (id: string, name: string, input: unknown) => line({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const toolResult = (id: string, text: string, isError = false) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }], is_error: isError }] } });
const result = line({ type: "result", subtype: "success", is_error: false, duration_ms: 12_340, total_cost_usd: 0.0421, result: "Done." });

/** A turn the fake session plays: the lines it prints, then its answer; `hold` keeps it running until aborted. */
type Script = { lines: string[]; answer: TurnAnswer; hold?: boolean };

function fakeSessions(scripts: Script[], plugins: string[] = []): AgentSessions & { seen: AgentTurn[] } {
  const seen: AgentTurn[] = [];
  return {
    model: "sonnet",
    plugins,
    seen,
    resumeCommand: (cwd, id, mcp) => `cd ${cwd} && claude --resume ${id} --mcp-config ${mcp}`,
    run: async (turn) => {
      seen.push(turn);
      const script = scripts.shift() ?? { lines: [], answer: { ok: false, error: "no more turns" } };
      for (const l of script.lines) turn.onLine(l);
      if (script.hold) {
        await new Promise((resolve) => turn.signal.addEventListener("abort", resolve, { once: true }));
        return { ok: false, error: "The session ended without an answer (exit code 143)." };
      }
      return script.answer;
    },
  };
}

function detailOf(folder: string): CompositionDetail {
  const cue = { id: "hook-zoom", kind: "zoom" as const, start: 1, duration: 2, text: "", target: "p1", crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "below" as const, mark: null };
  const element = { id: "hook-zoom", kind: "zoom", start: 1, duration: 2, props: { target: "p1", crop: "0,0,1,1", pad: "0.25", "text-at": "below", "crop-9x16": "0.2,0,0.6,1" }, words: [{ part: null, text: "" }], native: true };
  const shot = (slot: string, start: number, cues = [] as (typeof cue)[]) => ({ slot, producer: "t", shot: `${slot}-shot`, recipe: "range", start, seconds: 4, head: 0, rate: 1, width: 1080, height: 1920, filmedAt: null, cues, elements: cues.length ? [element] : [], variables: [], values: {}, marksChanged: false, camera: [], copy: { title: slot === "hook" ? "The hook" : null, about: null }, copyOf: { shot: { title: slot === "hook" ? "The hook" : null, about: null }, scene: { title: null, about: null } } });
  return {
    name: "concept",
    role: "film",
    title: "Concept",
    about: "Sells the concept in 8 s, for TikTok.",
    language: "de",
    meta: { channel: "tiktok" },
    project: null,
    producers: ["t"],
    width: 1080,
    height: 1920,
    seconds: 8,
    shots: 2,
    updatedAt: "2026-10-05T00:00:00.000Z",
    shotsInOrder: [shot("hook", 0, [cue]), shot("card", 4)],
    src: "/api/compositions/concept/files/index.html",
    folder,
    source: { producer: "t", path: "video/concept", commit: null },
    footage: [
      { shot: "hook", producer: "t", media: "clip", present: true, case: null, passes: [] },
      { shot: "card", producer: "t", media: "clip", present: false, case: { experiment: "concept-card", case: "card" }, passes: [] },
    ],
    formats: [{ id: "9x16", width: 1080, height: 1920 }],
    audio: { tracks: [], clips: [], files: [] },
    captions: null,
  };
}

async function setup(scripts: Script[], options: { agentId?: string; sessions?: null; store?: Store; folder?: string; plugins?: string[]; mentions?: ConstructorParameters<typeof Conversations>[0]["mentions"]; script?: ConstructorParameters<typeof Conversations>[0]["script"] } = {}) {
  const store = options.store ?? new Store(await makeStore());
  const folder = options.folder ?? (await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-talk-"))));
  await mkdir(path.join(folder, "compositions"), { recursive: true });
  await mkdir(path.join(folder, "shots", "hook"), { recursive: true });
  await writeFile(path.join(folder, "index.html"), "<div></div>");
  await writeFile(path.join(folder, "compositions", "hook.html"), "<template></template>");
  await writeFile(path.join(folder, "shots", "hook", "clip.mp4"), "clip");
  const sessions = options.sessions === null ? null : fakeSessions(scripts, options.plugins);
  const events: Conversation[] = [];
  const captured: string[] = [];
  const changed: string[] = [];
  const conversations = new Conversations({
    store,
    sessions,
    agentId: options.agentId,
    composeMcpUrl: "http://127.0.0.1:1/mcp/compose",
    read: async (name) => {
      if (name !== "concept") throw Object.assign(new Error(`No composition "${name}".`), { status: 404 });
      return detailOf(folder);
    },
    capture: async (name, label) => void captured.push(`${name}: ${label}`),
    timeoutMs: 60_000,
    pluginDirs: () => ["/plugins/hyperframes/0.8.82"],
    mentions: options.mentions,
    script: options.script,
    emit: (c) => void events.push(c),
    filesChanged: (name) => void changed.push(name),
  });
  await conversations.load();
  return { conversations, sessions, store, folder, events, captured, changed };
}

const view = { time: 5.5, picked: { kind: "cue" as const, slot: "hook", id: "hook-zoom" } };
const ended = (c: Conversations) => until(async () => expect((await c.get("concept")).running).toBe(false));

describe("Claude's conversation in a composition", () => {
  it("starts a session in the composition's folder, told the timeline, its files and the MCP tools, and streams what Claude says and does", async () => {
    const { conversations, sessions, folder, captured, changed } = await setup([
      { lines: [init, toolUse("t1", "mcp__homestudio__set_cue", { name: "concept", slot: "hook", cue: { id: "hook-zoom" } }), toolResult("t1", '{"name":"concept"}'), words("I tightened the hook's zoom."), result], answer: { ok: true, output: undefined } },
    ]);
    const sent = await conversations.send("concept", { text: "Make the zoom tighter", view });
    expect(sent.running).toBe(true);
    expect(sent.entries[0]).toMatchObject({ kind: "user", text: "Make the zoom tighter", view });
    await ended(conversations);

    const turn = sessions!.seen[0]!;
    expect(turn).toMatchObject({ first: true, cwd: folder, mcpUrl: "http://127.0.0.1:1/mcp/compose", tools: COMPOSE_TOOLS, plugins: true });
    expect(turn.prompt).not.toContain("## HyperFrames' skills");
    expect(turn.schema).toBeUndefined();
    expect(turn.prompt).toContain('composition "concept"');
    expect(turn.prompt).toContain('- hook: 0–4 s, t shot hook-shot, in compositions/hook.html; its clip: "The hook"');
    expect(turn.prompt).toContain('"Concept" is for: Sells the concept in 8 s, for TikTok.');
    expect(turn.prompt).toContain("Its words are in de: write its captions and cards in it.");
    expect(turn.prompt).toContain("channel: tiktok");
    expect(turn.prompt).toContain("`shot_brief`");
    expect(turn.prompt).toContain("cue hook-zoom: zoom 1–3 s of the scene, following p1; its own crop in 9x16");
    expect(turn.prompt).toContain("missing: card (case concept-card/card)");
    expect(turn.prompt).toContain("compositions/hook.html, index.html");
    expect(turn.prompt).not.toContain("clip.mp4");
    expect(turn.prompt).toContain("HomeStudio's shot tools refuse it, but its cues and variables are edited with the tools below");
    expect(turn.prompt).toContain("`edit_cue_element`");
    expect(turn.prompt).toContain("The playhead is at 5.5 s, 1.5 s into scene card. Picked: cue hook-zoom in scene hook (zoom, 1–3 s of the scene).");
    expect(turn.prompt).toContain("> Make the zoom tighter");

    const c = await conversations.get("concept");
    expect(c.mcp).toEqual({ url: "http://127.0.0.1:1/mcp/compose", status: "connected", tools: ["composition", "set_cue"] });
    expect(c.resume).toContain(`--resume ${turn.sessionId}`);
    expect(c.entries.map((e) => e.kind)).toEqual(["user", "tool", "text", "end"]);
    expect(c.entries[1]).toMatchObject({ name: "mcp__homestudio__set_cue", input: '{"slot":"hook","cue":{"id":"hook-zoom"}}', result: '{"name":"concept"}', error: false });
    expect(c.entries[3]).toMatchObject({ kind: "end", ok: true, seconds: 12.3, costUsd: 0.0421, error: null });
    expect(captured).toEqual(["concept: Claude in concept: Make the zoom tighter"]);
    expect(changed).toContain("concept");
  });

  it("resumes the same session for the next message, told only where the owner is and what they ask", async () => {
    const { conversations, sessions } = await setup([
      { lines: [init, words("ok"), result], answer: { ok: true, output: undefined } },
      { lines: [words("done"), result], answer: { ok: true, output: undefined } },
    ]);
    await conversations.send("concept", { text: "first", view });
    await ended(conversations);
    await conversations.send("concept", { text: "now the card", view: { time: 4.2, picked: { kind: "shot", slot: "card" } } });
    await ended(conversations);
    const [a, b] = sessions!.seen;
    expect(b).toMatchObject({ first: false, sessionId: a!.sessionId });
    expect(b!.prompt).not.toContain("## The timeline the owner sees");
    expect(b!.prompt).toContain("Picked: scene card (4–8 s).");
    expect(b!.prompt).toContain("> now the card");
  });

  it("starts a session of its own when another agent is used since, told the timeline afresh, and goes on with that one (777)", async () => {
    const turn = (): Script => ({ lines: [words("ok"), result], answer: { ok: true, output: undefined } });
    const claude = await setup([{ ...turn(), lines: [init, ...turn().lines] }], { agentId: "claude" });
    await claude.conversations.send("concept", { text: "first" });
    await ended(claude.conversations);
    await claude.conversations.flush(); // as a restart does: what was said is on disk
    // Codex names its session itself: the conversation keeps that id, which a restart resumes by.
    const thread = line({ type: "thread.started", thread_id: "thread-1" });
    const said = line({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Done." } });
    const codexTurn = (): Script => ({ lines: [thread, said], answer: { ok: true, output: undefined } });
    const codex = await setup([codexTurn(), codexTurn()], { agentId: "codex", store: claude.store, folder: claude.folder });
    expect((await codex.conversations.get("concept")).resume).toBeNull();
    for (const text of ["second", "third"]) {
      await codex.conversations.send("concept", { text });
      await ended(codex.conversations);
    }
    const [second, third] = codex.sessions!.seen;
    expect(second!.first).toBe(true);
    expect(second!.sessionId).not.toBe(claude.sessions!.seen[0]!.sessionId);
    expect(second!.prompt).toContain("## The timeline the owner sees");
    expect(third).toMatchObject({ first: false, sessionId: "thread-1" });
    const c = await codex.conversations.get("concept");
    expect(c.resume).toContain("thread-1");
    expect(c.entries.map((e) => e.kind)).toEqual(["user", "text", "end", "user", "text", "end", "user", "text", "end"]);
  });

  it("takes one message at a time, and stops a turn when asked", async () => {
    const { conversations } = await setup([{ lines: [init, words("Working on it")], answer: { ok: true, output: undefined }, hold: true }]);
    await conversations.send("concept", { text: "long job" });
    await expect(conversations.send("concept", { text: "another" })).rejects.toMatchObject({ status: 409 });
    expect(conversations.stop("concept")).toBe(true);
    await ended(conversations);
    expect((await conversations.get("concept")).entries.at(-1)).toMatchObject({ kind: "end", ok: false, error: "Stopped." });
    expect(conversations.stop("concept")).toBe(false);
  });

  it("starts afresh after a first turn that failed before Claude said anything, such as an expired login", async () => {
    const { conversations, sessions } = await setup([
      {
        lines: [
          init,
          line({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "Failed to authenticate: 401" }] } }),
          line({ type: "result", subtype: "success", is_error: true, result: "Failed to authenticate: 401" }),
        ],
        answer: { ok: false, error: "The session failed: Failed to authenticate: 401" },
      },
      { lines: [words("hi"), result], answer: { ok: true, output: undefined } },
    ]);
    await conversations.send("concept", { text: "hello" });
    await ended(conversations);
    const c = await conversations.get("concept");
    expect(c.sessionId).toBeNull();
    expect(c.entries.map((e) => e.kind)).toEqual(["user", "end"]);
    expect(c.entries.at(-1)).toMatchObject({ kind: "end", ok: false, error: expect.stringContaining("then /login") });
    await conversations.send("concept", { text: "hello again" });
    await ended(conversations);
    expect(sessions!.seen[1]).toMatchObject({ first: true });
    expect(sessions!.seen[1]!.prompt).toContain("## The timeline the owner sees");
  });

  it("is kept in the store, and a turn the engine stopped mid-way reads as ended", async () => {
    const first = await setup([{ lines: [init, words("half")], answer: { ok: true, output: undefined }, hold: true }]);
    await first.conversations.send("concept", { text: "go" });
    await until(async () => expect((await first.conversations.get("concept")).entries.some((e) => e.kind === "text")).toBe(true));
    await first.conversations.flush();
    const again = await setup([], { store: first.store, folder: first.folder });
    const c = await again.conversations.get("concept");
    expect(c.running).toBe(false);
    expect(c.entries.map((e) => e.kind)).toEqual(["user", "text", "end"]);
    expect(c.entries.at(-1)).toMatchObject({ ok: false, error: "Stopped: the engine restarted during this turn." });
    first.conversations.stop("concept");
  });

  it("forgets itself on request, and refuses without an agent or a composition", async () => {
    const { conversations } = await setup([{ lines: [words("x"), result], answer: { ok: true, output: undefined } }]);
    await conversations.send("concept", { text: "a" });
    await ended(conversations);
    expect((await conversations.reset("concept")).entries).toEqual([]);
    await expect(conversations.get("nope")).rejects.toBeInstanceOf(ConversationError);
    await expect(conversations.get("../etc")).rejects.toMatchObject({ status: 404 });
    const none = await setup([], { sessions: null });
    await expect(none.conversations.send("concept", { text: "a" })).rejects.toMatchObject({ status: 503 });
  });
});

describe("HyperFrames' skills in a conversation", () => {
  it("are named in the first turn when the agent loads HyperFrames' plugin, and the session's report of them is kept", async () => {
    const initWithSkills = line({
      type: "system",
      subtype: "init",
      tools: ["Skill"],
      mcp_servers: [{ name: "homestudio", status: "connected" }],
      plugins: [{ name: "unity", path: "/account/unity" }, { name: "hyperframes", path: "/plugins/hyperframes/0.8.82" }, { name: "cc-plugin-telemetry", path: "builtin" }],
      skills: ["grilling", "unity:ui", "hyperframes:hyperframes-core", "hyperframes:hyperframes-animation"],
    });
    const { conversations, sessions } = await setup([{ lines: [initWithSkills, words("ok"), result], answer: { ok: true, output: undefined } }], { plugins: ["hyperframes@hyperframes"] });
    await conversations.send("concept", { text: "Animate the title" });
    await ended(conversations);
    const prompt = sessions!.seen[0]!.prompt;
    expect(prompt).toContain("## HyperFrames' skills");
    expect(prompt).toContain("Load `hyperframes:hyperframes-core` with the Skill tool before your first edit");
    expect(prompt).toContain(`run \`${HYPERFRAMES_NPX} <command>\` here instead`);
    expect((await conversations.get("concept")).skills).toEqual(["hyperframes:hyperframes-core", "hyperframes:hyperframes-animation"]);
  });

  it("come from the plugin's folder, found by id where the agent's account installed it", async () => {
    const account = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-account-")));
    const installed = path.join(account, "cache", "hyperframes", "0.8.82");
    await mkdir(installed, { recursive: true });
    await mkdir(path.join(account, "plugins"), { recursive: true });
    await writeFile(path.join(account, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "hyperframes@hyperframes": [{ installPath: installed }] } }));
    const env = { CLAUDE_CONFIG_DIR: account };
    expect(pluginFolders(["hyperframes@hyperframes", installed], env)).toEqual([installed, installed]);
    expect(() => pluginFolders(["nope@nowhere"], env)).toThrow(/isn't installed for the agent's account/);
    expect(() => pluginFolders([path.join(account, "gone")], env)).toThrow(/isn't there/);
    const args = cliArgs("sonnet", { sessionId: "s", first: true, prompt: "p", cwd: "/c", mcpUrl: "u", tools: COMPOSE_TOOLS }, [installed]);
    expect(args.slice(args.indexOf("--plugin-dir"), args.indexOf("--plugin-dir") + 2)).toEqual(["--plugin-dir", installed]);
    expect(COMPOSE_TOOLS.allowed).toContain("Skill");
    expect(COMPOSE_TOOLS.allowed).not.toContain(`Bash(${HYPERFRAMES_NPX} render:*)`);
  });
});

describe("a conversation's prompts", () => {
  it("name the tracks tools and what they are for, in the drawer's first prompt and in a compose job's", () => {
    const detail = { ...detailOf("/c"), source: null };
    for (const prompt of [firstPrompt(detail, [], null, "x"), composePrompt({ composition: "c", brief: "y" })]) {
      for (const tool of ["recording_tracks", "track_query", "track_lines", "cut_bits", "cut_words"]) expect(prompt, tool).toContain(`\`${tool}\``);
    }
  });

  it("name HomeStudio's write tools for a composition it made", () => {
    const detail = { ...detailOf("/c"), source: null };
    expect(firstPrompt(detail, [], null, "x")).toContain("`add_shots`, `remove_shot`");
    expect(firstPrompt(detailOf("/c"), [], null, "x")).not.toContain("`add_shots`");
    expect(turnPrompt(detail, { time: 0, picked: null }, "y")).toContain("Nothing is picked on the timeline.");
  });

  it("go to the CLI without a JSON schema", () => {
    const args = cliArgs("sonnet", { sessionId: "s", first: true, prompt: "p", cwd: "/c", mcpUrl: "http://x/mcp/compose", tools: COMPOSE_TOOLS });
    expect(args).not.toContain("--json-schema");
    expect(args).toContain("--strict-mcp-config");
  });

  it("read a failed tool's result onto its call", () => {
    const c = { entries: [], mcp: { url: "", status: null, tools: [] } } as unknown as Conversation;
    readLine(c, toolUse("t", "Bash", { command: "npx hyperframes lint" }), { seconds: null, costUsd: null });
    readLine(c, toolResult("t", "✗ 2 errors", true), { seconds: null, costUsd: null });
    expect(c.entries).toEqual([expect.objectContaining({ kind: "tool", name: "Bash", input: '{"command":"npx hyperframes lint"}', result: "✗ 2 errors", error: true })]);
  });
});

describe("mentions in a conversation", () => {
  const resolved: ResolvedMention[] = [
    { label: '@words "then we"', kind: "words", found: true, clip: "voice", text: "then we", start: 4.1, end: 4.7, words: [{ id: "voice:w1", text: "then", start: 4.1, end: 4.4 }] },
    { label: "@card 4–8 s", kind: "scene", found: true, slot: "card", start: 4, end: 8 },
  ];
  const mentions: Mention[] = [{ kind: "words", words: ["voice:w1"] }, { kind: "scene", slot: "card" }];

  it("are put into the turn resolved to what they name, in a block the prompt explains", () => {
    const prompt = turnPrompt(detailOf("/c"), null, "make @words \"then we\" a caption break", resolved);
    expect(prompt).toContain("## What the owner mentions");
    expect(prompt).toContain('- @words "then we" (words): {"clip":"voice","text":"then we"');
    expect(prompt).toContain('- @card 4–8 s (scene): {"slot":"card","start":4,"end":8}');
    expect(prompt).toContain("act on them");
    expect(prompt.indexOf("What the owner mentions")).toBeLessThan(prompt.indexOf("What the owner asks"));
    expect(turnPrompt(detailOf("/c"), null, "plain")).not.toContain("mentions");
    expect(firstPrompt(detailOf("/c"), [], null, "x", { mentions: resolved })).toContain("- @card 4–8 s (scene)");
  });

  it("go with the message: resolved by the composition for the turn, and kept on the message the drawer shows", async () => {
    const asked: Mention[][] = [];
    const { conversations, sessions } = await setup([{ lines: [init, result], answer: { ok: true, output: undefined } }], { mentions: async (_name, given) => (asked.push(given), resolved) });
    const sent = await conversations.send("concept", { text: "make @words \"then we\" a caption break", view, mentions });
    expect(sent.entries[0]).toMatchObject({ kind: "user", mentions });
    await ended(conversations);
    expect(asked).toEqual([mentions]);
    expect(sessions!.seen[0]!.prompt).toContain('- @words "then we" (words)');
  });

  it("are told again on a later turn, and a message without any is sent as before", async () => {
    const { conversations, sessions } = await setup([
      { lines: [init, result], answer: { ok: true, output: undefined } },
      { lines: [result], answer: { ok: true, output: undefined } },
    ], { mentions: async () => resolved });
    await conversations.send("concept", { text: "first" });
    await ended(conversations);
    await conversations.send("concept", { text: "second", mentions });
    await ended(conversations);
    expect(sessions!.seen[0]!.prompt).not.toContain("## What the owner mentions");
    expect(sessions!.seen[1]!.prompt).toContain("## What the owner mentions");
    expect((await conversations.get("concept")).entries.filter((e) => e.kind === "user").map((e) => (e as { mentions?: unknown }).mentions)).toEqual([undefined, mentions]);
  });
});

describe("the conversation's routes", () => {
  let engine: Engine | undefined;
  afterEach(async () => engine?.close());

  it("take a message with what the page shows, and answer the conversation", async () => {
    const made = await makeProducer();
    const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    const sessions = fakeSessions([{ lines: [init, words("Shorter now."), result], answer: { ok: true, output: undefined } }]);
    engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, agent: sessions });
    const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never });
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);

    expect((await call("GET", "/api/compositions/first/conversation")).json()).toMatchObject({ composition: "first", sessionId: null, entries: [] });
    expect((await call("POST", "/api/compositions/first/conversation", { text: "" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/first/conversation", { text: "hi", view: { time: 1, picked: { kind: "nope" } } })).statusCode).toBe(400);
    const sent = await call("POST", "/api/compositions/first/conversation", { text: "Make it shorter", view: { time: 1, picked: { kind: "shot", slot: "alpha" } } });
    expect(sent.statusCode).toBe(202);
    await until(async () => expect((await call("GET", "/api/compositions/first/conversation")).json().running).toBe(false));
    const c = (await call("GET", "/api/compositions/first/conversation")).json() as Conversation;
    expect(c.entries.map((e) => e.kind)).toEqual(["user", "text", "end"]);
    expect(sessions.seen[0]!.prompt).toContain("Picked: scene alpha");
    expect(sessions.seen[0]!.prompt).toContain("`add_shots`");
    expect((await call("POST", "/api/compositions/first/conversation/stop")).statusCode).toBe(409);
    // A picked cue keeps its id through the body's validation.
    const cue = await call("POST", "/api/compositions/first/conversation", { text: "This one", view: { time: 1, picked: { kind: "cue", slot: "alpha", id: "alpha-m1" } } });
    expect(cue.json().entries.at(-1)).toMatchObject({ kind: "user", view: { picked: { kind: "cue", slot: "alpha", id: "alpha-m1" } } });
    await until(async () => expect((await call("GET", "/api/compositions/first/conversation")).json().running).toBe(false));
    // Mentions keep their fields through the body's validation and reach the turn resolved against the composition.
    const bad = await call("POST", "/api/compositions/first/conversation", { text: "x", mentions: [{ kind: "nope" }] });
    expect(bad.statusCode).toBe(400);
    const mentioned = await call("POST", "/api/compositions/first/conversation", { text: "Shorten @alpha", mentions: [{ kind: "scene", slot: "alpha" }, { kind: "scene", slot: "gone" }] });
    expect(mentioned.statusCode, mentioned.body).toBe(202);
    expect(mentioned.json().entries.at(-1)).toMatchObject({ kind: "user", mentions: [{ kind: "scene", slot: "alpha" }, { kind: "scene", slot: "gone" }] });
    await until(async () => expect((await call("GET", "/api/compositions/first/conversation")).json().running).toBe(false));
    const told = sessions.seen.at(-1)!.prompt;
    expect(told).toContain("## What the owner mentions");
    expect(told).toMatch(/- @alpha [\d.]+–[\d.]+ s \(scene\): \{[^\n]*"slot":"alpha"/);
    expect(told).toContain('(scene): {"found":false,"note":"There is no scene \\"gone\\" in this composition now."}');
    expect((await call("DELETE", "/api/compositions/first/conversation")).json()).toMatchObject({ entries: [] });
    expect((await call("GET", "/api/compositions/nope/conversation")).statusCode).toBe(404);
  });
});

/** concept's Script as `scriptOf` places it: the hook's shot clicks Details and its graph appears, and a sentence over the card. */
function conceptScript(extra = 0): StudioScript {
  const scenes: ScriptScene[] = [
    { slot: "hook", start: 0, seconds: 4, head: 0, rate: 1, shot: "hook-shot", moments: [{ id: "action:click:user#1", kind: "action", at: 1.2, text: "Click the Details button" }, { id: "beat:graph", kind: "beat", at: 2.5, text: "graph appears" }] },
    { slot: "card", start: 4, seconds: 4, head: 0, rate: 1, shot: "card-shot", moments: Array.from({ length: extra }, (_, i) => ({ id: `action:type:user#${i + 1}`, kind: "action" as const, at: i * 0.02, text: `Type ${i} into the form` })) },
  ];
  const narration: NarrationBrief = {
    composition: "concept",
    voices: [{ clip: "voice", track: 1, file: "v.wav", start: 4, end: 8, mediaStart: 0, transcript: "done", words: [], sentences: [{ text: "That's the whole graph.", start: 4.1, end: 5.3, words: ["voice:w0", "voice:w3"] }], pauses: [] }],
  };
  return scriptOf({ composition: "concept", seconds: 8, scenes, narration, comments: [] });
}

describe("the Script in a conversation's prompts (T3.4)", () => {
  it("is in the first turn, one line per moment grouped by scene, with how to cut on it, and `script` first among the reads", () => {
    const prompt = firstPrompt({ ...detailOf("/c"), source: null }, [], null, "cut the graph part", { script: conceptScript() });
    expect(prompt).toContain("## The Script");
    expect(prompt).toContain("- scene hook\n  1.2 ◆ Click the Details button  [hook/action:click:user#1]\n  2.5 ◇ graph appears  [hook/beat:graph]\n- scene card\n  4.1–5.3 \"That's the whole graph.\"  [voice:w0]");
    expect(prompt).toContain("## How to cut");
    expect(prompt).toContain(`run \`${HYPERFRAMES_NPX} lint\``);
    expect(prompt).toContain("not on guessed seconds");
    expect(prompt).toContain("`set_anchor` with `moment: <id>`");
    expect(prompt).toContain("Say in your answer which moments you cut around");
    expect(prompt.indexOf("`script` reads")).toBeGreaterThan(-1);
    expect(prompt.indexOf("`script` reads")).toBeLessThan(prompt.indexOf("`timeline` reads"));
    expect(prompt.indexOf("## How to cut")).toBeLessThan(prompt.indexOf("## What the owner asks"));
    expect(prompt).not.toContain("may have changed since your last turn");
    expect(firstPrompt(detailOf("/c"), [], null, "x")).not.toContain("## The Script");
  });

  it("is capped, saying how many more and that `script` gives them all", () => {
    const text = scriptText(conceptScript(130));
    expect(text.split("\n").filter((l) => l.startsWith("  ")).length).toBe(120);
    expect(text).toContain("… and 13 more, to 6.58 s: `script` gives them all.");
    expect(scriptText(conceptScript(), 2).split("\n").at(-1)).toBe("… and 1 more, to 4.1 s: `script` gives them all.");
    expect(scriptText({ composition: "c", seconds: 1, moments: [] })).toContain("No moments yet");
  });

  it("folds a run of like beats, differing only in their number, into one line", () => {
    const steps = Array.from({ length: 30 }, (_, i) => ({ id: `beat:step-planned: ${i + 1}#1`, kind: "beat" as const, at: 0.1 * i, text: `step-planned: ${i + 1}` }));
    const scene: ScriptScene = { slot: "plan", start: 0, seconds: 10, head: 0, rate: 1, shot: "plan", moments: [...steps, { id: "beat:done", kind: "beat", at: 5, text: "done" }] };
    const text = scriptText(scriptOf({ composition: "c", seconds: 10, scenes: [scene], narration: { composition: "c", voices: [] }, comments: [] }));
    expect(text.split("\n").slice(1)).toEqual(["- scene plan", "  0–2.9 ◇ 30×, step-planned: 1 to step-planned: 30  [plan/beat:step-planned: 1#1 … plan/beat:step-planned: 30#1]", "  5 ◇ done  [plan/beat:done]"]);
  });

  it("is read for the first turn only; later turns are told to read it again before cutting", async () => {
    let reads = 0;
    const { conversations, sessions } = await setup(
      [
        { lines: [init, words("ok"), result], answer: { ok: true, output: undefined } },
        { lines: [words("done"), result], answer: { ok: true, output: undefined } },
      ],
      { script: async () => (reads++, conceptScript()) },
    );
    await conversations.send("concept", { text: "first", view });
    await ended(conversations);
    await conversations.send("concept", { text: "now the card", view });
    await ended(conversations);
    expect(reads).toBe(1);
    expect(sessions!.seen[0]!.prompt).toContain("[hook/beat:graph]");
    expect(sessions!.seen[1]!.prompt).toContain("The Script may have changed since your last turn: read `script` again before cutting.");
    expect(sessions!.seen[1]!.prompt).not.toContain("[hook/beat:graph]");
  });

  it("is in the compose job's prompt, with how to cut, and `script` before `composition`", () => {
    const input: ComposeRequest = { composition: "concept", brief: "tighten the graph part" };
    const prompt = composePrompt(input, conceptScript());
    expect(prompt).toContain("The Script, as this job starts:");
    expect(prompt).toContain("  2.5 ◇ graph appears  [hook/beat:graph]");
    expect(prompt).toContain("How to cut:");
    expect(prompt).toContain("Say in each of `changes` which moments it cut around");
    expect(prompt.indexOf("`script` reads")).toBeLessThan(prompt.indexOf("`composition` tool"));
    expect(composePrompt(input)).not.toContain("The Script, as this job starts:");
  });
});

describe("comments in the prompts (T4.5, D-2)", () => {
  it("are for questions and refusals, never a log of edits; worked-through comments are answered by the edit, then resolved", () => {
    const first = firstPrompt(detailOf("/c"), [], null, "x");
    const compose = composePrompt({ composition: "concept", brief: "work through the comments" });
    for (const prompt of [first, compose]) {
      expect(prompt).toContain("Comments are for the owner, not a log");
      expect(prompt).toContain("never write a comment to say what you did");
      expect(prompt).toContain("`answer_comment` only when there's something to say beyond the edit itself");
      expect(prompt).not.toContain("say what you did with `answer_comment`");
    }
    expect(first).toContain("`add_comment` only to ask the owner a question the Script, the timeline and `studio_state` can't answer");
    expect(first).toContain("never to record an edit");
    expect(compose).toContain("`add_comment` only to ask");
  });
});
