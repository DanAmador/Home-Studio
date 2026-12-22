import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { CommentPass, CommentPassEntry } from "@homestudio/contract/api";
import { startProgram, stopTree } from "./processes";
import { programFile, programRoot } from "./program-root";
import { type ToolSet, withToolSets } from "./tool-sets";

/**
 * The studio's "Work comments" button: a pass over the open comments, run by the Claude Code CLI (the
 * owner's own login) with the project's `/work-comments` instructions, everything it does kept as
 * entries the page reads as it goes. One pass at a time; the last few are kept in memory.
 *
 * The pass runs its groups as subagents (the Agent tool) rather than `claude -p` from a shell, so their
 * work streams into the same entries, each under its group's label.
 */

const KEEP = 8;
const MAX_ENTRIES = 3000;
const KILL_AFTER_MS = 5000;

/** The pass's prompt: the command's instructions (front matter dropped) on this composition, run from the studio. */
export function passPrompt(command: string, composition: string | null): string {
  const body = command.replace(/^---[\s\S]*?---\s*/, "").replaceAll("$ARGUMENTS", composition ?? "");
  return `${body}

You were started from HomeStudio's studio page ("Work comments"), headless, and the owner reads everything you do as it happens. Run each group as a subagent with the Agent tool, all groups at once, each one told its scope and its comments' briefs and held to its scenes by its own instructions; don't start \`claude -p\` from a shell. Say in a line what you are about to do before each step, and end with the report.`;
}

/**
 * The MCP tool sets a pass loads (tool-sets.ts), its groups' subagents too, who share its server: the comments and their
 * briefs, what a comment can ask of its clip (scenes, cues, camera, sound and lines), and filming a producer's fix. Not a
 * source's cuts, the library, projects, renders or workflow runs.
 */
export const PASS_SETS: readonly ToolSet[] = ["studio", "comments", "scenes", "cues", "camera", "sound", "film", "shots"];

/**
 * The CLI's arguments for a pass. The prompt is not among them: it is written to the CLI's stdin (764), as a drawer turn's
 * is, since on Windows a `claude.cmd` runs through cmd.exe, whose command line stops at 8191 characters.
 */
export function passArgs(mcpUrl: string, model?: string, unrestricted = false): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    ...(model ? ["--model", model] : []),
    "--mcp-config",
    JSON.stringify({ mcpServers: { homestudio: { type: "http", url: withToolSets(mcpUrl, PASS_SETS) } } }),
    "--strict-mcp-config",
    "--permission-mode",
    "dontAsk",
    // The pass edits through the studio's own tools. A shell and a pen (a producer fix in its repo) are the owner's switch.
    "--allowedTools",
    [...PASS_TOOLS, ...(unrestricted ? OWNER_TOOLS : [])].join(","),
  ];
}

const PASS_TOOLS = ["mcp__homestudio__*", "Agent", "Task", "Read", "Grep", "Glob"];
const OWNER_TOOLS = ["Edit", "Write", "Bash"];

/** Set in the engine's own environment by the owner: restores the old pass, with a shell, a pen and the whole environment. */
export const UNRESTRICTED_SETTING = "HOMESTUDIO_COMMENT_PASS_UNRESTRICTED";

/** What the CLI needs to start and find the owner's login, and nothing that is a key, token or secret. */
const KEPT = /^(PATH|HOME|USER|USERNAME|LOGNAME|SHELL|TERM|LANG|TMPDIR|TEMP|TMP|TZ|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(\(X86\))?|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATHEXT|HOMEDRIVE|HOMEPATH|CLAUDE_CONFIG_DIR|LC_[A-Z]+|XDG_[A-Z_]+|(HTTPS?|NO|ALL)_PROXY|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS)$/i;

/** The environment a pass is started with: a trimmed one, or the engine's own when the owner allowed it. */
export function passEnv(env: NodeJS.ProcessEnv, unrestricted = false): NodeJS.ProcessEnv {
  if (unrestricted) return env;
  return Object.fromEntries(Object.entries(env).filter(([name]) => KEPT.test(name)));
}

const short = (s: string, n: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

/** A tool call in a few words: its name without the server's prefix, and the arguments that say what it touches. */
export function toolWords(name: string, input: Record<string, unknown>): string {
  const tool = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "");
  if (tool === "Bash") return `$ ${short(String(input.command ?? ""), 160)}`;
  if (tool === "Read" || tool === "Edit" || tool === "Write") return `${tool} ${String(input.file_path ?? "")}`;
  if (tool === "Agent" || tool === "Task") return `Agent: ${String(input.description ?? "")}`;
  const keys = ["name", "id", "slot", "composition", "recipe", "shot", "at"].filter((k) => input[k] !== undefined);
  const said = keys.map((k) => `${k} ${typeof input[k] === "string" ? input[k] : JSON.stringify(input[k])}`).join(", ");
  const words = typeof input.words === "string" ? ` "${short(input.words, 120)}"` : "";
  return `${tool}${said ? ` (${said})` : ""}${words}`;
}

/** What the pass has learned of its groups: each Agent call's id and its label. */
export type Groups = Map<string, string>;

/**
 * The entries one line of the CLI's stream-json makes: an assistant's words and tool calls, a tool's error,
 * a group's report when its Agent call returns. Lines of a group's own work carry its Agent call's id.
 */
export function entriesOf(line: string, groups: Groups, at = new Date().toISOString()): { entries: CommentPassEntry[]; result?: { ok: boolean; text: string; costUsd?: number } } {
  let msg: { type?: string; subtype?: string; is_error?: boolean; result?: string; total_cost_usd?: number; parent_tool_use_id?: string | null; message?: { content?: unknown } };
  try {
    msg = JSON.parse(line);
  } catch {
    return { entries: [] };
  }
  if (msg.type === "result") return { entries: [], result: { ok: msg.subtype === "success" && !msg.is_error, text: msg.result ?? msg.subtype ?? "", ...(typeof msg.total_cost_usd === "number" ? { costUsd: msg.total_cost_usd } : {}) } };
  const who = msg.parent_tool_use_id ? (groups.get(msg.parent_tool_use_id) ?? "group") : "pass";
  const content = Array.isArray(msg.message?.content) ? (msg.message!.content as Record<string, unknown>[]) : [];
  const entries: CommentPassEntry[] = [];
  for (const part of content) {
    if (msg.type === "assistant" && part.type === "text" && typeof part.text === "string" && part.text.trim()) entries.push({ at, who, kind: "text", text: part.text.trim() });
    if (msg.type === "assistant" && part.type === "tool_use") {
      const input = (part.input ?? {}) as Record<string, unknown>;
      const name = String(part.name ?? "");
      if ((name === "Agent" || name === "Task") && typeof part.id === "string") groups.set(part.id, String(input.description ?? `group ${groups.size + 1}`));
      entries.push({ at, who, kind: "tool", text: toolWords(name, input) });
    }
    if (msg.type === "user" && part.type === "tool_result") {
      const text = Array.isArray(part.content) ? (part.content as { text?: string }[]).map((c) => c.text ?? "").join("\n") : String(part.content ?? "");
      const group = typeof part.tool_use_id === "string" ? groups.get(part.tool_use_id) : undefined;
      if (group) entries.push({ at, who: group, kind: "report", text: text.trim() });
      else if (part.is_error) entries.push({ at, who, kind: "error", text: short(text, 400) });
    }
  }
  return { entries };
}

export interface CommentPassOptions {
  /** The Claude Code CLI. */
  command: string;
  model?: string;
  /** The engine's MCP endpoint that edits (`/mcp/compose`). */
  mcpUrl: string;
  /** Owner-only: give the pass a shell, file-writing and the engine's whole environment. Off unless set (or the engine started with HOMESTUDIO_COMMENT_PASS_UNRESTRICTED=1). */
  unrestricted?: boolean;
  /** Told whenever a pass changes. */
  changed: (id: string) => void;
}

export class CommentPasses {
  private readonly passes: CommentPass[] = [];
  private running: { pass: CommentPass; child: ChildProcess } | null = null;
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly options: CommentPassOptions) {}

  list(): Omit<CommentPass, "entries">[] {
    return this.passes.map(({ entries: _entries, ...rest }) => rest);
  }

  get(id: string): CommentPass | null {
    return this.passes.find((p) => p.id === id) ?? null;
  }

  /** Starts a pass on a composition's open comments (every composition's when null); refused while one runs. */
  start(composition: string | null): CommentPass {
    if (this.running) throw Object.assign(new Error("A comment pass is running already: stop it first, or read it."), { status: 409, id: this.running.pass.id });
    const instructions = programFile("workComments");
    if (!existsSync(instructions)) throw Object.assign(new Error(`The engine can't find the comment pass's instructions at ${instructions}.`), { status: 500 });
    const prompt = passPrompt(readFileSync(instructions, "utf8"), composition);
    const command = this.options.command.replace(/^~(?=\/)/, homedir());
    const pass: CommentPass = { id: randomUUID().slice(0, 8), composition, state: "running", startedAt: new Date().toISOString(), entries: [] };
    this.passes.unshift(pass);
    this.passes.splice(KEEP);
    const unrestricted = this.options.unrestricted ?? process.env[UNRESTRICTED_SETTING] === "1";
    const child = startProgram(command, passArgs(this.options.mcpUrl, this.options.model, unrestricted), { cwd: programRoot(), env: passEnv(process.env, unrestricted), stdio: ["pipe", "pipe", "pipe"] });
    // A CLI that ends before reading it all (or never starts) breaks the pipe; the close and `error` events say why.
    child.stdin.on("error", () => undefined);
    child.stdin.end(prompt);
    this.running = { pass, child };
    const groups: Groups = new Map();
    const add = (entries: CommentPassEntry[]) => {
      if (!entries.length) return;
      pass.entries.push(...entries);
      if (pass.entries.length > MAX_ENTRIES) pass.entries.splice(0, pass.entries.length - MAX_ENTRIES);
      this.touch(pass.id);
    };
    let buffer = "";
    let stderr = "";
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        const { entries, result } = entriesOf(line, groups);
        add(entries);
        if (result) {
          pass.outcome = result.text;
          if (result.costUsd !== undefined) pass.costUsd = result.costUsd;
          if (!result.ok) pass.state = "failed";
        }
      }
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-2000)));
    const end = (state: CommentPass["state"], why?: string) => {
      if (this.running?.pass !== pass) return;
      this.running = null;
      if (pass.state === "running") pass.state = state;
      if (why && !pass.outcome) pass.outcome = why;
      pass.endedAt = new Date().toISOString();
      this.touch(pass.id, true);
    };
    child.on("error", (error) => end("failed", `The CLI didn't start: ${error.message}`));
    child.on("close", (code, signal) => end(signal ? "stopped" : code === 0 ? "done" : "failed", code === 0 ? undefined : short(stderr || `It ended with code ${code}.`, 600)));
    this.touch(pass.id, true);
    return pass;
  }

  /** Stops the running pass, if it's this one. */
  stop(id: string): boolean {
    if (!this.running || this.running.pass.id !== id) return false;
    const { child, pass } = this.running;
    pass.state = "stopped";
    stopTree(child, { group: true, signal: "SIGTERM" });
    setTimeout(() => stopTree(child, { group: true }), KILL_AFTER_MS).unref();
    return true;
  }

  close(): void {
    if (this.running) stopTree(this.running.child, { group: true, signal: "SIGTERM" });
  }

  /** Tells the page a pass changed, at most every 400 ms while it streams. */
  private touch(id: string, now = false): void {
    this.pending.add(id);
    const flush = () => {
      this.timer = null;
      for (const p of this.pending) this.options.changed(p);
      this.pending.clear();
    };
    if (now) {
      if (this.timer) clearTimeout(this.timer);
      flush();
    } else if (!this.timer) this.timer = setTimeout(flush, 400);
  }
}

export function registerCommentPasses(app: FastifyInstance, passes: CommentPasses): void {
  app.get("/api/comment-passes", async () => ({ passes: passes.list() }));
  app.get<{ Params: { id: string } }>("/api/comment-passes/:id", async (req, reply) => passes.get(req.params.id) ?? reply.code(404).send({ error: "not_found", message: `There is no comment pass ${req.params.id}.` }));
  app.post<{ Body: { composition?: string | null } }>(
    "/api/comment-passes",
    { schema: { body: { type: "object", additionalProperties: false, properties: { composition: { type: ["string", "null"] } } } } },
    async (req, reply) => {
      try {
        return reply.code(201).send(passes.start(req.body?.composition ?? null));
      } catch (error) {
        const e = error as Error & { status?: number; id?: string };
        return reply.code(e.status ?? 500).send({ error: e.status === 409 ? "conflict" : "failed", message: e.message, ...(e.id ? { id: e.id } : {}) });
      }
    },
  );
  app.post<{ Params: { id: string } }>("/api/comment-passes/:id/stop", async (req, reply) => (passes.stop(req.params.id) ? { stopped: true } : reply.code(409).send({ error: "conflict", message: "That pass isn't running." })));
}
