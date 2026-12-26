import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { CommentPass, CommentPassEntry, CommentPassList } from "@homestudio/contract/api";
import { DENIED_TOOLS } from "./agent/claude-cli";
import { codexCall, type CodexEvent } from "./agent/codex-cli";
import { resultText } from "./agent/conversations";
import { NO_AGENT, type AgentSessions, type AgentTurn, type TurnAnswer } from "./agent/session";
import { programFile, programRoot } from "./program-root";
import { type ToolSet, withToolSets } from "./tool-sets";

/**
 * The studio's "Work comments" button: a pass over the open comments, run by the assistant the owner chose (`agent/`, as the
 * Claude panel's turns are) with the project's `/work-comments` instructions, everything it does kept as entries the page
 * reads as it goes. One pass at a time; the last few are kept in memory.
 *
 * Claude Code runs the groups as subagents (the Agent tool) rather than `claude -p` from a shell, so their work streams into
 * the same entries, each under its group's label. Another assistant works them one after another.
 */

const KEEP = 8;
const MAX_ENTRIES = 3000;

/** The pass's prompt: the command's instructions (front matter dropped) on this composition, run from the studio; `subagents` when the assistant has the Agent tool. */
export function passPrompt(command: string, composition: string | null, subagents = true): string {
  const body = command.replace(/^---[\s\S]*?---\s*/, "").replaceAll("$ARGUMENTS", composition ?? "");
  return `${body}

You were started from HomeStudio's studio page ("Work comments"), headless, and the owner reads everything you do as it happens. ${subagents ? "Run each group as a subagent with the Agent tool, all groups at once, each one told its scope and its comments' briefs and held to its scenes by its own instructions;" : "Work the groups yourself, one after another, each held to its own scenes;"} don't start \`claude -p\` from a shell. Say in a line what you are about to do before each step, and end with the report.`;
}

/**
 * The MCP tool sets a pass loads (tool-sets.ts), its groups' subagents too, who share its server: the comments and their
 * briefs, what a comment can ask of its clip (scenes, cues, camera, sound and lines), and filming a producer's fix. Not a
 * source's cuts, the library, projects, renders or workflow runs.
 */
export const PASS_SETS: readonly ToolSet[] = ["studio", "comments", "scenes", "cues", "camera", "sound", "film", "shots"];

const PASS_TOOLS = ["mcp__homestudio__*", "Agent", "Task", "Read", "Grep", "Glob"];
const OWNER_TOOLS = ["Edit", "Write", "Bash"];

/** Set in the engine's own environment by the owner: restores the old pass, with a shell, a pen and the whole environment. */
export const UNRESTRICTED_SETTING = "HOMESTUDIO_COMMENT_PASS_UNRESTRICTED";

/**
 * What a pass may use, whichever assistant runs it. It edits through the studio's own tools; a shell and a pen (a producer
 * fix in its repo) are the owner's switch.
 */
export function passTurn(mcpUrl: string, unrestricted = false): Pick<AgentTurn, "mcpUrl" | "tools" | "unrestricted"> {
  return {
    mcpUrl: withToolSets(mcpUrl, PASS_SETS),
    tools: unrestricted ? { allowed: [...PASS_TOOLS, ...OWNER_TOOLS], denied: [] } : { allowed: PASS_TOOLS, denied: DENIED_TOOLS },
    unrestricted,
  };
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

/** The entries a Codex event makes: its words, each call as it starts, and the error of one that failed. */
function codexEntries({ type, item }: CodexEvent, at: string): CommentPassEntry[] {
  if (!item) return [];
  if (item.type === "agent_message") return type === "item.completed" && item.text?.trim() ? [{ at, who: "pass", kind: "text", text: item.text.trim() }] : [];
  const call = codexCall(item);
  if (call && type === "item.started") return [{ at, who: "pass", kind: "tool", text: toolWords(call.name, call.input) }];
  if (call?.failed && type === "item.completed") return [{ at, who: "pass", kind: "error", text: short(resultText(call.result), 400) }];
  return [];
}

/**
 * The entries one line of the assistant's JSON makes (Claude Code's, or Codex's): an assistant's words and tool calls, a tool's error,
 * a group's report when its Agent call returns. Lines of a group's own work carry its Agent call's id.
 */
export function entriesOf(line: string, groups: Groups, at = new Date().toISOString()): { entries: CommentPassEntry[]; result?: { ok: boolean; text: string; costUsd?: number } } {
  let msg: { type?: string; subtype?: string; is_error?: boolean; result?: string; total_cost_usd?: number; parent_tool_use_id?: string | null; message?: { content?: unknown } };
  try {
    msg = JSON.parse(line) ?? {};
  } catch {
    return { entries: [] };
  }
  if (msg.type?.startsWith("item.")) return { entries: codexEntries(msg as CodexEvent, at) };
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
      const text = resultText(part.content);
      const group = typeof part.tool_use_id === "string" ? groups.get(part.tool_use_id) : undefined;
      if (group) entries.push({ at, who: group, kind: "report", text: text.trim() });
      else if (part.is_error) entries.push({ at, who, kind: "error", text: short(text, 400) });
    }
  }
  return { entries };
}

export interface CommentPassOptions {
  /** The assistant in use now, read as a pass starts: its sessions, its name, and whether it has Claude Code's Agent tool. */
  agent(): { sessions: AgentSessions; name: string; subagents: boolean } | null;
  /** Why no pass can start with it, in plain words, or null when one can. */
  cannot(): Promise<string | null>;
  /** The engine's MCP endpoint that edits (`/mcp/compose`). */
  mcpUrl: string;
  /** Owner-only: give the pass a shell, file-writing and the engine's whole environment. Off unless set (or the engine started with HOMESTUDIO_COMMENT_PASS_UNRESTRICTED=1). */
  unrestricted?: boolean;
  /** Told whenever a pass changes. */
  changed: (id: string) => void;
}

export class CommentPasses {
  private readonly passes: CommentPass[] = [];
  private running: { pass: CommentPass; abort: AbortController } | null = null;
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly options: CommentPassOptions) {}

  async list(): Promise<CommentPassList> {
    return { passes: this.passes.map(({ entries: _entries, ...rest }) => rest), agent: this.options.agent()?.name ?? null, cannot: await this.options.cannot() };
  }

  get(id: string): CommentPass | null {
    return this.passes.find((p) => p.id === id) ?? null;
  }

  /** Starts a pass on a composition's open comments (every composition's when null); refused while one runs, or when the assistant can't do one. */
  async start(composition: string | null): Promise<CommentPass> {
    const cannot = await this.options.cannot();
    if (this.running) throw Object.assign(new Error("A comment pass is running already: stop it first, or read it."), { status: 409, id: this.running.pass.id });
    const agent = this.options.agent();
    if (cannot || !agent) throw Object.assign(new Error(cannot ?? NO_AGENT), { status: 409, code: "no_agent" });
    const instructions = programFile("workComments");
    if (!existsSync(instructions)) throw Object.assign(new Error(`The engine can't find the comment pass's instructions at ${instructions}.`), { status: 500 });
    const prompt = passPrompt(readFileSync(instructions, "utf8"), composition, agent.subagents);
    const pass: CommentPass = { id: randomUUID().slice(0, 8), composition, agent: agent.name, state: "running", startedAt: new Date().toISOString(), entries: [] };
    this.passes.unshift(pass);
    this.passes.splice(KEEP);
    const unrestricted = this.options.unrestricted ?? process.env[UNRESTRICTED_SETTING] === "1";
    const abort = new AbortController();
    this.running = { pass, abort };
    const groups: Groups = new Map();
    const add = (entries: CommentPassEntry[]) => {
      if (!entries.length) return;
      pass.entries.push(...entries);
      if (pass.entries.length > MAX_ENTRIES) pass.entries.splice(0, pass.entries.length - MAX_ENTRIES);
      this.touch(pass.id);
    };
    let result: ReturnType<typeof entriesOf>["result"];
    const onLine = (line: string) => {
      const read = entriesOf(line, groups);
      add(read.entries);
      result = read.result ?? result;
    };
    const end = (answer: TurnAnswer) => {
      this.running = null;
      if (pass.state === "running") pass.state = answer.ok ? "done" : "failed";
      // Codex has no closing line of its own: its last words are its report.
      const outcome = result?.text || (answer.ok ? pass.entries.findLast((e) => e.who === "pass" && e.kind === "text")?.text : pass.state === "failed" ? short(answer.error, 600) : undefined);
      if (outcome) pass.outcome = outcome;
      if (result?.costUsd !== undefined) pass.costUsd = result.costUsd;
      pass.endedAt = new Date().toISOString();
      this.touch(pass.id, true);
    };
    void agent.sessions
      .run({ sessionId: randomUUID(), first: true, prompt, cwd: programRoot(), ...passTurn(this.options.mcpUrl, unrestricted), onLine, signal: abort.signal })
      .catch((error: Error) => ({ ok: false as const, error: error.message }))
      .then(end);
    this.touch(pass.id, true);
    return pass;
  }

  /** Stops the running pass, if it's this one. */
  stop(id: string): boolean {
    if (!this.running || this.running.pass.id !== id) return false;
    this.running.pass.state = "stopped";
    this.running.abort.abort();
    return true;
  }

  close(): void {
    this.running?.abort.abort();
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
  app.get("/api/comment-passes", async () => passes.list());
  app.get<{ Params: { id: string } }>("/api/comment-passes/:id", async (req, reply) => passes.get(req.params.id) ?? reply.code(404).send({ error: "not_found", message: `There is no comment pass ${req.params.id}.` }));
  app.post<{ Body: { composition?: string | null } }>(
    "/api/comment-passes",
    { schema: { body: { type: "object", additionalProperties: false, properties: { composition: { type: ["string", "null"] } } } } },
    async (req, reply) => {
      try {
        return reply.code(201).send(await passes.start(req.body?.composition ?? null));
      } catch (error) {
        const e = error as Error & { status?: number; code?: string; id?: string };
        return reply.code(e.status ?? 500).send({ error: e.code ?? (e.status === 409 ? "conflict" : "failed"), message: e.message, ...(e.id ? { id: e.id } : {}) });
      }
    },
  );
  app.post<{ Params: { id: string } }>("/api/comment-passes/:id/stop", async (req, reply) => (passes.stop(req.params.id) ? { stopped: true } : reply.code(409).send({ error: "conflict", message: "That pass isn't running." })));
}
