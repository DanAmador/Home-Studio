import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Conversation } from "@homestudio/contract/api";
import { CodexCli, codexArgs, CodexStreamReader } from "../src/agent/codex-cli";
import { readLine, type TurnTotals } from "../src/agent/conversations";
import type { AgentTurn } from "../src/agent/session";
import { installCodex } from "./codex-fixtures";

/** The Codex session (777), on a fake `codex` that prints a real turn's lines (`codex-stream.jsonl`). */

const MCP = "http://127.0.0.1:4710/mcp/compose";
const THREAD = "01a29038-f5bc-7ac1-8385-2deba7a095db";
let work: string;
beforeEach(async () => {
  work = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-codex-")));
});
const turn = (over: Partial<AgentTurn> = {}): AgentTurn => ({ sessionId: "ours", first: true, prompt: "Pick the clips.", cwd: work, mcpUrl: MCP, onLine: () => undefined, signal: new AbortController().signal, ...over });
const session = async (plan: Parameters<typeof installCodex>[1]) => {
  const { command, env, calls } = await installCodex(work, plan);
  return { calls, codex: new CodexCli({ command, env: { ...env, CODEX_HOME: "/homes/codex-work" }, model: "gpt-x", timeoutMs: 1000, plugins: [] }) };
};

describe("a Codex turn", () => {
  it("sends the prompt unchanged with the answer's shape after it, and reads the JSON answered", async () => {
    const { codex, calls } = await session([{ when: "Pick the clips.", say: '```json\n{"picks":[1]}\n```' }]);
    const lines: string[] = [];
    const schema = { type: "object", required: ["picks"] };
    expect(await codex.run(turn({ schema, onLine: (l) => lines.push(l) }))).toEqual({ ok: true, output: { picks: [1] } });
    const [call] = await calls();
    expect(call!.prompt.startsWith("Pick the clips.\n\n")).toBe(true);
    expect(call!.prompt.endsWith(JSON.stringify(schema))).toBe(true);
    expect(call).toMatchObject({ cwd: work, home: "/homes/codex-work" });
    expect(lines).toHaveLength(12);
  });

  it("goes on with the thread the first turn started, in this process and by its own id after a restart", async () => {
    const { codex, calls } = await session([{ when: "", say: "Done." }]);
    await codex.run(turn());
    await codex.run(turn({ first: false }));
    await codex.run(turn({ first: false, sessionId: "a-thread-kept" }));
    const resumed = (await calls()).map(({ args }) => (args[1] === "resume" ? args.at(-2) : null));
    expect(resumed).toEqual([null, THREAD, "a-thread-kept"]);
    expect(codex.resumeCommand(work, "ours", MCP)).toContain(`${THREAD}`);
  });

  it("says why a turn failed, and that a missing program couldn't start", async () => {
    const { codex } = await session([{ when: "", fail: "You’ve hit your usage limit." }]);
    expect(await codex.run(turn())).toEqual({ ok: false, error: "The session failed: You’ve hit your usage limit." });
    const missing = new CodexCli({ command: path.join(work, "gone", "codex"), env: {}, model: "m", timeoutMs: 1000, plugins: [] });
    expect((await missing.run(turn())).ok).toBe(false);
  });

  it("writes only when the turn may edit, and gives a turn that only answers no shell and no MCP server", () => {
    const edit = codexArgs("m", turn({ tools: { allowed: ["Edit"], denied: [] } })).join(" ");
    expect(edit).toContain("sandbox_mode=workspace-write");
    expect(edit).toContain(`mcp_servers.homestudio.url=${MCP}`);
    expect(codexArgs("m", turn()).join(" ")).toContain("sandbox_mode=read-only");
    const bare = codexArgs("m", turn({ tools: { allowed: [], denied: [] } })).join(" ");
    expect(bare).toContain("sandbox_mode=read-only");
    expect(bare).toContain("--disable shell_tool");
    expect(bare).not.toContain("mcp_servers");
    for (const args of [edit, bare]) for (const off of ["--disable apps", "--disable plugins", "web_search=disabled", "--ignore-user-config"]) expect(args).toContain(off);
  });
});

describe("a real turn's lines", () => {
  const lines = async () => (await readFile(path.join(import.meta.dirname, "codex-stream.jsonl"), "utf8")).trim().split("\n");

  it("are read past an error Codex got over, to its last words", async () => {
    const reader = new CodexStreamReader();
    for (const line of await lines()) reader.read(line);
    expect(reader.threadId).toBe(THREAD);
    expect(reader.answer(0, "").ok).toBe(true);
  });

  it("fill the conversation: its words, and each tool call, command and file change with how it ended", async () => {
    const conversation: Conversation = { composition: "c", sessionId: "ours", running: true, model: "m", skills: [], mcp: { url: MCP, status: null, tools: [] }, entries: [], resume: null, startedAt: null, updatedAt: null };
    const totals: TurnTotals = { seconds: null, costUsd: null };
    for (const line of await lines()) readLine(conversation, line, totals);
    expect(conversation.sessionId).toBe(THREAD);
    expect(conversation.mcp.status).toBe("connected");
    expect(conversation.entries.map((e) => (e.kind === "text" ? e.text : e.kind === "tool" ? [e.name, e.input, e.result, e.error] : e.kind))).toEqual([
      "I’ll locate the scene and its captions.",
      ["mcp__homestudio__composition", "{}", '{"title":"The set"}', false],
      ["Bash", "/bin/zsh -lc 'ls scenes'", "ls: scenes: No such file or directory", true],
      ["Edit", "update /work/index.html", "", false],
      "The caption is in.",
    ]);
  });
});
