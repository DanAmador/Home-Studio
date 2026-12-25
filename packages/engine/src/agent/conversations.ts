import { randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { CompositionDetail, Conversation, ConversationEntry, ConversationMessage, Mention, ResolvedMention, Script } from "@homestudio/contract/api";
import { placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { SHOT_SEGMENT } from "../experiments";
import { MADE, type Store } from "../store";
import { COMPOSE_TOOLS } from "./compose";
import { firstPrompt, turnPrompt } from "./conversation-prompt";
import { NO_AGENT, type AgentSessions } from "./session";

const DIR = "conversations";
/** A turn the engine's restart stopped; the session is kept, so the owner can carry on. */
const RESTARTED = "Stopped: the engine restarted during this turn.";
/** How much of a tool's input and result an entry keeps: enough to read what it did, not the whole of it. */
const INPUT_CUT = 240;
const RESULT_CUT = 400;
/** Folders a composition's file listing leaves out: its footage, HyperFrames' own state, and git's. */
const UNLISTED = new Set(["shots", ".hyper", MADE, ".git", "node_modules", "fonts"]);

/** A message the conversations can't take: no agent, no such composition, or a turn already running. */
export class ConversationError extends Error {
  constructor(
    readonly status: 404 | 409 | 503,
    message: string,
  ) {
    super(message);
    this.name = "ConversationError";
  }
}

export interface ConversationsOptions {
  store: Store;
  /** What runs the turns; null without an agent in the config, and then every message is refused. */
  sessions: AgentSessions | null;
  /** The agent and account those sessions are on (`agentIdOf`); without it, a kept conversation is always resumed. */
  agentId?: string;
  /** HomeStudio's MCP server with the composition write tools. */
  composeMcpUrl: string;
  /** The composition as its page shows it; throws for one there isn't. */
  read(name: string): Promise<CompositionDetail>;
  /** Keeps what the turn wrote straight into the composition's files as one edit, named by what the owner asked. */
  capture(name: string, label: string): Promise<void>;
  /** How long one turn may run before it is stopped. */
  timeoutMs: number;
  /** The folders of the plugins the turns load, to tell their skills from the account's own. */
  pluginDirs?(): readonly string[];
  /** The mentions a message carries resolved to what they name now (HomeStudio#114); without it a message's mentions are only kept. */
  mentions?(name: string, mentions: Mention[]): Promise<ResolvedMention[]>;
  /** The composition's Script (T3.1), which the first turn is given (T3.4); without it, or when it can't be read, the turn goes without. */
  script?(name: string): Promise<Script>;
  /** Called with a copy of the conversation on every change. */
  emit(conversation: Conversation): void;
  /** Called, at most every half second, while a turn changes its composition's files, and once after a turn. */
  filesChanged(name: string): void;
  /** The composition's newest edit, in its edit log (T4.3): read as a turn starts and once it ends, and after each change a tool made (T4.2). */
  head?(name: string): Promise<{ id: string; label: string } | null>;
  /** Undoes the turn's edits, `before` (null: from the composition's first) to `after`, as one; throws a 409 when it changed after `after` (T4.3). */
  restoreTurn?(name: string, turn: { before: string | null; after: string }, message: string): Promise<unknown>;
  log?(message: string): void;
}

/** Cuts a text to `n` characters, with an ellipsis when it was longer. */
const cut = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** A tool's input as a line: its fields, the composition's name left out since every tool takes it. */
function inputText(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const { name: _name, ...rest } = input as Record<string, unknown>;
  return cut(JSON.stringify(rest), INPUT_CUT);
}

/** A tool result's text: a string, or the text blocks of a list. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "")).join("\n");
  return "";
}

/** A commit's plain words, as Undo names them: without `Composition: <name>, `. */
const plain = (subject: string) => subject.replace(/^Composition: [^,]+, /, "");

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const first = (v: unknown): Record<string, unknown> | null => (Array.isArray(v) ? obj(v[0]) : null);

/**
 * Where on the timeline a tool's change is (T4.2), when its input says so: its scene (`slot`), its cue, and
 * `time` in seconds of the composition. A scene's times (a cue's start, a split's `at`, a camera key's `t`)
 * are put on the composition by the scene's start, as the composition reads after the change.
 */
export function whereOf(tool: string, args: Record<string, unknown>, detail: CompositionDetail | null): { slot?: string; cue?: string; time?: number } {
  const cueArg = obj(args.cue);
  const edit = first(args.edits);
  const action = first(args.actions);
  const cue = str(cueArg?.id) ?? (/cue/.test(tool) || tool === "set_anchor" ? str(args.id) : undefined) ?? str(edit?.id);
  // Scenes at any depth, each with its absolute start: a cue's or a slot's scene may be inside a holding scene.
  const shots = detail ? placedLeaves(detail.shotsInOrder) : [];
  const found = cue ? shots.flatMap((s) => s.elements.map((e) => ({ s, e }))).find((x) => x.e.id === cue) : undefined;
  const slot = str(args.slot) ?? str(edit?.slot) ?? found?.s.slot;
  const scene = slot && detail ? sceneOf(detail.shotsInOrder, slot) : undefined;
  let time: number | undefined;
  if (slot) {
    const rel = num(cueArg?.start) ?? found?.e.start ?? num(args.at) ?? num(args.t) ?? num(action?.t) ?? num(edit?.start) ?? num(args.start);
    if (scene) time = scene.start + Math.min(Math.max(rel ?? 0, 0), scene.seconds);
  } else time = num(args.start) ?? num(args.time) ?? num(args.at);
  return { ...(slot ? { slot } : {}), ...(cue ? { cue } : {}), ...(time !== undefined ? { time: Math.round(time * 1000) / 1000 } : {}) };
}

/** The `result` event's numbers, kept for the turn's end entry. */
export interface TurnTotals {
  seconds: number | null;
  costUsd: number | null;
  /** agy's answers as they stream, by step: each `text_delta` is the next piece, so they're joined onto one entry. */
  answers?: Map<number, Extract<ConversationEntry, { kind: "text" }>>;
}

/**
 * Reads one line of a turn (Claude Code's, Antigravity's or Codex's JSON) into the conversation: its words and tool calls as
 * entries, each tool's result onto its call, the MCP server's status from `init`, and the result's
 * totals. Answers whether anything the page shows changed.
 */
export function readLine(conversation: Conversation, line: string, totals: TurnTotals, pluginDirs: readonly string[] = [], now = () => new Date().toISOString()): boolean {
  let event: {
    type?: string;
    subtype?: string;
    message?: { content?: unknown };
    mcp_servers?: { name?: string; status?: string }[];
    tools?: unknown;
    skills?: unknown;
    plugins?: { name?: string; path?: string }[];
    duration_ms?: number;
    total_cost_usd?: number;
    event?: string;
    init?: { tools?: unknown };
    result?: { duration_seconds?: number; total_cost_usd?: number };
    step_update?: {
      step_index?: number;
      step_type?: string;
      state?: string;
      text_delta?: string;
      tool_name?: string;
      tool_info?: { name?: string; parameters?: unknown; output?: unknown; error?: unknown };
    };
  };
  try {
    event = JSON.parse(line) as typeof event;
  } catch {
    return false;
  }
  if (event.type === "thread.started" || event.type?.startsWith("item.")) return readCodex(conversation, event as CodexEvent, now);
  if (event.event === "init" && event.init) {
    const tools = Array.isArray(event.init.tools) ? event.init.tools.filter((t): t is string => typeof t === "string") : [];
    const homestudioTools = tools.filter((t) => t.startsWith("mcp__homestudio__") || t.startsWith("homestudio_") || t.startsWith("homestudio:"));
    conversation.mcp = {
      ...conversation.mcp,
      status: "connected",
      tools: homestudioTools.map((t) => t.replace(/^(mcp__homestudio__|homestudio_|homestudio:)/, "")),
    };
    return true;
  }
  if (event.event === "result" && event.result) {
    totals.seconds = typeof event.result.duration_seconds === "number" ? Math.round(event.result.duration_seconds * 10) / 10 : null;
    totals.costUsd = typeof event.result.total_cost_usd === "number" ? event.result.total_cost_usd : null;
    return false;
  }
  if (event.event === "step_update" && event.step_update) {
    const step = event.step_update;
    // An answer streams as pieces, each the next part of it (ACTIVE, then the last with DONE): one entry grows as they come.
    if (step.step_type === "agent_response" && typeof step.text_delta === "string" && step.text_delta !== "") {
      const answers = (totals.answers ??= new Map());
      const key = step.step_index ?? -1;
      let entry = answers.get(key);
      if (!entry) {
        entry = { kind: "text", at: now(), text: "" };
        answers.set(key, entry);
        conversation.entries.push(entry);
      }
      entry.text = step.state === "DONE" ? (entry.text + step.text_delta).trim() : entry.text + step.text_delta;
      if (step.state === "DONE") answers.delete(key);
      return true;
    }
    if (step.step_type === "tool" && step.state === "ACTIVE" && step.tool_info) {
      const id = `step_${step.step_index ?? Date.now()}`;
      const name = step.tool_name ?? step.tool_info.name ?? "tool";
      conversation.entries.push({ kind: "tool", at: now(), id, name, input: inputText(step.tool_info.parameters), result: null, error: false });
      return true;
    }
    if (step.step_type === "tool" && (step.state === "DONE" || step.state === "ERROR") && step.tool_info) {
      const id = `step_${step.step_index ?? Date.now()}`;
      const call = conversation.entries.find((e): e is Extract<ConversationEntry, { kind: "tool" }> => e.kind === "tool" && e.id === id);
      if (call) {
        call.result = cut(resultText(step.tool_info.output ?? step.tool_info.error).trim(), RESULT_CUT);
        call.error = step.state === "ERROR";
        return true;
      }
    }
    return false;
  }
  if (event.type === "system" && event.subtype === "init") {
    const server = event.mcp_servers?.find((m) => m.name === "homestudio");
    const tools = Array.isArray(event.tools) ? event.tools.filter((t): t is string => typeof t === "string" && t.startsWith("mcp__homestudio__")) : [];
    conversation.mcp = { ...conversation.mcp, status: server?.status ?? "not connected", tools: tools.map((t) => t.slice("mcp__homestudio__".length)) };
    // A plugin's skills are named `<plugin>:<skill>`; the account's own, and the CLI's built-in plugins, aren't the ones it was given.
    const given = new Set((event.plugins ?? []).filter((p) => p.name && p.path && p.path !== "builtin" && pluginDirs.includes(p.path)).map((p) => p.name!));
    conversation.skills = Array.isArray(event.skills) ? event.skills.filter((k): k is string => typeof k === "string" && given.has(k.split(":")[0]!)) : [];
    return true;
  }
  if (event.type === "result") {
    totals.seconds = typeof event.duration_ms === "number" ? Math.round(event.duration_ms / 100) / 10 : null;
    totals.costUsd = typeof event.total_cost_usd === "number" ? event.total_cost_usd : null;
    return false;
  }
  if (!Array.isArray(event.message?.content)) return false;
  // The CLI's own message for an API failure (an expired login, say): the turn's end says it.
  if ((event.message as { model?: string }).model === "<synthetic>") return false;
  let changed = false;
  for (const block of event.message.content as { type?: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean }[]) {
    if (event.type === "assistant" && block.type === "text" && block.text?.trim()) {
      conversation.entries.push({ kind: "text", at: now(), text: block.text.trim() });
      changed = true;
    }
    if (event.type === "assistant" && block.type === "tool_use" && block.id && block.name && block.name !== "StructuredOutput") {
      conversation.entries.push({ kind: "tool", at: now(), id: block.id, name: block.name, input: inputText(block.input), result: null, error: false });
      changed = true;
    }
    if (event.type === "user" && block.type === "tool_result" && block.tool_use_id) {
      const call = conversation.entries.find((e): e is Extract<ConversationEntry, { kind: "tool" }> => e.kind === "tool" && e.id === block.tool_use_id);
      if (call) {
        call.result = cut(resultText(block.content).trim(), RESULT_CUT);
        call.error = block.is_error === true;
        changed = true;
      }
    }
  }
  return changed;
}

/** One of Codex's `exec --json` events. */
interface CodexEvent {
  type?: string;
  thread_id?: string;
  item?: { id?: string; type?: string; text?: string; server?: string; tool?: string; arguments?: unknown; result?: { content?: unknown } | null; error?: { message?: string } | null; command?: string; aggregated_output?: string; changes?: { path?: string; kind?: string }[]; status?: string };
}

/** Reads a Codex event into the conversation, as `readLine` does a Claude one: its words, its tool calls, commands and file changes. */
function readCodex(conversation: Conversation, { type, thread_id, item }: CodexEvent, now: () => string): boolean {
  if (type === "thread.started" && thread_id) {
    // The session's own id from here on, so it is resumed after a restart too.
    conversation.sessionId = thread_id;
    return true;
  }
  if (!item?.id || (type !== "item.started" && type !== "item.completed")) return false;
  if (item.type === "agent_message") {
    if (type !== "item.completed" || !item.text?.trim()) return false;
    conversation.entries.push({ kind: "text", at: now(), text: item.text.trim() });
    return true;
  }
  const call =
    item.type === "mcp_tool_call"
      ? { name: `mcp__${item.server}__${item.tool}`, input: inputText(item.arguments), result: item.error?.message ?? resultText(item.result?.content) }
      : item.type === "command_execution"
        ? { name: "Bash", input: cut(item.command ?? "", INPUT_CUT), result: item.aggregated_output ?? "" }
        : item.type === "file_change"
          ? { name: "Edit", input: cut((item.changes ?? []).map((c) => `${c.kind} ${c.path}`).join(", "), INPUT_CUT), result: "" }
          : null;
  if (!call) return false;
  // Its item ids start again each turn: the newest entry of that id still waiting is the one that ended.
  let entry = conversation.entries.findLast((e): e is Extract<ConversationEntry, { kind: "tool" }> => e.kind === "tool" && e.id === item.id && e.result === null);
  if (!entry) {
    entry = { kind: "tool", at: now(), id: item.id, name: call.name, input: call.input, result: null, error: false };
    conversation.entries.push(entry);
  }
  if (type === "item.completed") {
    entry.result = cut(call.result.trim(), RESULT_CUT);
    entry.error = item.status === "failed";
    if (item.type === "mcp_tool_call" && item.server === "homestudio" && !entry.error) conversation.mcp = { ...conversation.mcp, status: "connected" };
  }
  return true;
}

/** What the store keeps of a conversation; `running` is the engine's own state, never read back. */
type Kept = Omit<Conversation, "running" | "model" | "resume">;

/**
 * Claude in a composition (issue #51), in the background: one conversation per composition, whose
 * turns run one at a time as `claude -p` in the composition's folder, the first starting the session
 * and the rest resuming it. The page sends a message with what it shows; the conversation streams back
 * as engine events. Each is kept as `conversations/<name>.json`, its raw lines in `<name>.jsonl`
 * (both git-ignored: the composition's own commits carry what the owner asked).
 */
export class Conversations {
  private readonly conversations = new Map<string, Conversation>();
  private readonly running = new Map<string, AbortController>();
  /** The running turn's commits by composition: the head it started from, the newest seen, and its changes still being read. */
  private readonly turns = new Map<string, { before: string | null; last: string | null; reading: Promise<unknown> }>();
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ConversationsOptions) {}

  async load(): Promise<void> {
    await this.options.store.ignore(`${DIR}/`);
  }

  /** A composition's conversation; an empty one before its first message. */
  async get(name: string): Promise<Conversation> {
    await this.composition(name);
    return this.copy(await this.of(name));
  }

  /** Sends the owner's message as the next turn, which runs in the background. Answers the conversation with the message in it. */
  async send(name: string, message: ConversationMessage): Promise<Conversation> {
    const { sessions } = this.options;
    if (!sessions) throw new ConversationError(503, NO_AGENT);
    const detail = await this.composition(name);
    const conversation = await this.of(name);
    if (this.running.has(name)) throw new ConversationError(409, "Claude is still answering the last message; stop it, or wait.");

    // Another agent, or another account, can't resume the session: this message starts one, told the timeline afresh (777).
    if (!this.holds(conversation)) conversation.sessionId = null;
    if (this.options.agentId) conversation.agent = this.options.agentId;
    const first = conversation.sessionId === null;
    const skills = (sessions.plugins ?? []).some((p) => /hyperframes/i.test(p));
    const mentions = message.mentions?.length ? message.mentions : undefined;
    const resolved = mentions && this.options.mentions ? await this.options.mentions(name, mentions) : [];
    const planFirst = message.planFirst === true;
    const script = first ? await this.options.script?.(name).catch(() => null) : null;
    const prompt = first ? firstPrompt(detail, await listFiles(detail.folder), message.view, message.text, { skills, mentions: resolved, planFirst, script }) : turnPrompt(detail, message.view, message.text, resolved, planFirst);
    const before = (await this.head(name))?.id ?? null;
    if (this.running.has(name)) throw new ConversationError(409, "Claude is still answering the last message; stop it, or wait.");
    conversation.sessionId ??= randomUUID();
    conversation.startedAt ??= new Date().toISOString();
    conversation.resume = sessions.resumeCommand(detail.folder, conversation.sessionId, this.options.composeMcpUrl);
    conversation.entries.push({ kind: "user", at: new Date().toISOString(), text: message.text, view: message.view ?? null, ...(mentions ? { mentions } : {}), ...(planFirst ? { planFirst } : {}) });
    const abort = new AbortController();
    this.running.set(name, abort);
    this.turns.set(name, { before, last: before, reading: Promise.resolve() });
    this.changed(conversation);
    void this.turn(conversation, detail.folder, first, prompt, message.text, abort);
    return this.copy(conversation);
  }

  /**
   * A tool changed the composition (T4.2): while one of its turns runs, the change is added to the
   * conversation in the edit's words, with where it is on the timeline. A write that changed nothing adds nothing.
   */
  edited(name: string, tool: string, args: Record<string, unknown>): void {
    const turn = this.turns.get(name);
    const conversation = this.conversations.get(name);
    if (!turn || !conversation || !this.options.head) return;
    turn.reading = turn.reading
      .then(async () => {
        const head = await this.head(name);
        if (!head || head.id === turn.last) return;
        turn.last = head.id;
        const detail = await this.options.read(name).catch(() => null);
        conversation.entries.push({ kind: "change", at: new Date().toISOString(), tool, subject: plain(head.label), ...whereOf(tool, args, detail) });
        this.changed(conversation);
      })
      .catch((e) => this.options.log?.(`Couldn't note a change to ${name}: ${(e as Error).message}`));
  }

  /**
   * Undo this turn (T4.3): puts the composition back as it was before the `n`th message's turn (1 first),
   * as one change, while nothing else was edited since. Answers the conversation, that turn marked undone.
   */
  async undoTurn(name: string, n: number): Promise<Conversation> {
    await this.composition(name);
    const conversation = await this.of(name);
    if (this.running.has(name)) throw new ConversationError(409, "Claude is still answering; stop it first.");
    const asks = conversation.entries.flatMap((e, i) => (e.kind === "user" ? [i] : []));
    const from = asks[n - 1];
    if (from === undefined) throw new ConversationError(404, `This conversation has no turn ${n}.`);
    const ask = conversation.entries[from] as Extract<ConversationEntry, { kind: "user" }>;
    const end = conversation.entries.slice(from + 1, asks[n] ?? conversation.entries.length).find((e): e is Extract<ConversationEntry, { kind: "end" }> => e.kind === "end");
    if (!end?.after || end.before === end.after) throw new ConversationError(409, `Turn ${n} changed nothing to undo.`);
    if (end.undone) throw new ConversationError(409, `Turn ${n} is undone already.`);
    if (!this.options.restoreTurn) throw new ConversationError(503, "This engine can't undo a turn.");
    const words = cut(ask.text.trim().split("\n")[0] ?? "", 48);
    try {
      await this.options.restoreTurn(name, { before: end.before ?? null, after: end.after }, `Claude's turn ${n} (${words})`);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 409 || status === 404) throw new ConversationError(status, (error as Error).message);
      throw error;
    }
    end.undone = true;
    this.changed(conversation);
    this.options.filesChanged(name);
    return this.copy(conversation);
  }

  /** Stops the running turn. Answers whether one was running. */
  stop(name: string): boolean {
    const abort = this.running.get(name);
    abort?.abort("stop");
    return abort !== undefined;
  }

  /** Forgets the conversation, so the next message starts a new session told the timeline afresh. */
  async reset(name: string): Promise<Conversation> {
    await this.composition(name);
    if (this.running.has(name)) throw new ConversationError(409, "Claude is still answering; stop it first.");
    const fresh = this.empty(name);
    this.conversations.set(name, fresh);
    this.changed(fresh);
    return this.copy(fresh);
  }

  /** Stops every running turn, for the engine closing. */
  stopAll(): void {
    for (const abort of this.running.values()) abort.abort("closing");
  }

  flush(): Promise<void> {
    return this.writes.then(() => undefined);
  }

  private async turn(conversation: Conversation, folder: string, first: boolean, prompt: string, asked: string, abort: AbortController): Promise<void> {
    const { sessions, timeoutMs } = this.options;
    const name = conversation.composition;
    const totals: TurnTotals = { seconds: null, costUsd: null };
    const watcher = this.watch(name, folder);
    const timer = setTimeout(() => abort.abort("timeout"), timeoutMs);
    timer.unref();
    const said = conversation.entries.length;
    const pluginDirs = this.options.pluginDirs?.() ?? [];
    let answer;
    try {
      answer = await sessions!.run({
        sessionId: conversation.sessionId!,
        first,
        prompt,
        cwd: folder,
        mcpUrl: this.options.composeMcpUrl,
        tools: COMPOSE_TOOLS,
        plugins: true,
        signal: abort.signal,
        onLine: (line) => {
          this.write(() => this.options.store.appendLine(`${DIR}/${name}.jsonl`, line));
          if (readLine(conversation, line, totals, pluginDirs)) this.changed(conversation);
        },
      });
    } catch (error) {
      answer = { ok: false as const, error: (error as Error).message };
    } finally {
      clearTimeout(timer);
      watcher?.close();
    }
    const why = abort.signal.reason;
    const error = answer.ok
      ? null
      : why === "stop"
        ? "Stopped."
        : why === "closing"
          ? RESTARTED
          : why === "timeout"
          ? `Stopped after ${Math.round(timeoutMs / 60_000)} minutes without an answer.`
          : /authenticat|\/login|\b401\b/i.test(answer.error)
            ? `${answer.error} Log the agent's account in again (its CLI in a terminal, then /login) and send this again.`
            : answer.error;
    // A first turn that failed before Claude did anything (an expired login, say) leaves nothing worth resuming: the next message starts again, told the timeline.
    if (first && !answer.ok && conversation.entries.slice(said).every((e) => e.kind !== "tool")) {
      conversation.sessionId = null;
      conversation.resume = null;
    }
    // The changes its tools made are read in before the turn ends, so they come before its end.
    const turn = this.turns.get(name);
    await turn?.reading;
    this.turns.delete(name);
    const end: Extract<ConversationEntry, { kind: "end" }> = { kind: "end", at: new Date().toISOString(), ok: answer.ok, seconds: totals.seconds, costUsd: totals.costUsd, error };
    if (why !== "closing") {
      await this.options.capture(name, `Claude in ${name}: ${cut(asked.trim().split("\n")[0] ?? "", 72)}`).catch((e) => this.options.log?.(`Couldn't keep what Claude's turn wrote in ${name}: ${(e as Error).message}`));
      const after = (await this.head(name))?.id ?? null;
      if (turn && after && after !== turn.before) Object.assign(end, { before: turn.before, after });
    }
    // Codex names the session itself, once it started.
    if (conversation.sessionId) conversation.resume = sessions!.resumeCommand(folder, conversation.sessionId, this.options.composeMcpUrl);
    conversation.entries.push(end);
    this.running.delete(name);
    this.changed(conversation);
    this.options.filesChanged(name);
  }

  /** The number of the turn Claude is running on a composition (1 first), or null when none is: what its tools' edits are told. */
  turnOf(name: string): number | null {
    if (!this.running.has(name)) return null;
    return this.conversations.get(name)?.entries.filter((e) => e.kind === "user").length ?? null;
  }

  /** The composition's newest edit, or null when it can't be read. */
  private async head(name: string): Promise<{ id: string; label: string } | null> {
    return (await this.options.head?.(name).catch(() => null)) ?? null;
  }

  /** The composition, or a 404 for one there isn't. */
  private async composition(name: string): Promise<CompositionDetail> {
    if (!SHOT_SEGMENT.test(name)) throw new ConversationError(404, `No composition "${name}".`);
    try {
      return await this.options.read(name);
    } catch (error) {
      if ((error as { status?: number }).status === 404 || (error as NodeJS.ErrnoException).code === "ENOENT") throw new ConversationError(404, `No composition "${name}".`);
      throw error;
    }
  }

  private async of(name: string): Promise<Conversation> {
    const known = this.conversations.get(name);
    if (known) return known;
    const kept = await this.options.store.readJson<Kept>(`${DIR}/${name}.json`).catch(() => null);
    const conversation: Conversation = kept?.composition === name ? { ...this.empty(name), ...kept, running: false } : this.empty(name);
    // A turn the engine stopped mid-way never ended: say so.
    const last = conversation.entries.at(-1);
    if (last && last.kind !== "end") conversation.entries.push({ kind: "end", at: new Date().toISOString(), ok: false, seconds: null, costUsd: null, error: RESTARTED });
    if (!this.holds(conversation)) conversation.resume = null;
    else if (conversation.sessionId && this.options.sessions) conversation.resume = this.options.sessions.resumeCommand(this.options.store.path(`compositions/${name}`), conversation.sessionId, this.options.composeMcpUrl);
    this.conversations.set(name, conversation);
    return conversation;
  }

  /** Whether the agent running now holds this conversation's session. One kept from before 777 names none: it is never Codex's, which came with it. */
  private holds(conversation: Conversation): boolean {
    const { agentId } = this.options;
    return !agentId || (conversation.agent ? conversation.agent === agentId : !agentId.startsWith("codex"));
  }

  private empty(name: string): Conversation {
    return {
      composition: name,
      sessionId: null,
      model: this.options.sessions?.model ?? "",
      running: false,
      mcp: { url: this.options.composeMcpUrl, status: null, tools: [] },
      skills: [],
      resume: null,
      startedAt: null,
      updatedAt: null,
      entries: [],
    };
  }

  private copy(conversation: Conversation): Conversation {
    return { ...structuredClone(conversation), running: this.running.has(conversation.composition) };
  }

  /** Keeps and tells the conversation as it is now. */
  private changed(conversation: Conversation): void {
    conversation.updatedAt = new Date().toISOString();
    const copy = this.copy(conversation);
    const { running: _running, model: _model, resume: _resume, ...kept } = copy;
    this.write(() => this.options.store.writeJson(`${DIR}/${conversation.composition}.json`, kept));
    this.options.emit(copy);
  }

  private write(run: () => Promise<unknown>): void {
    this.writes = this.writes.then(run).catch((e) => this.options.log?.(`Couldn't keep a conversation: ${(e as Error).message}`));
  }

  /** The folder watched while a turn runs; changes are told at most every half second. */
  private watch(name: string, folder: string): FSWatcher | null {
    let timer: NodeJS.Timeout | null = null;
    try {
      return watch(folder, { recursive: true }, (_event, file) => {
        if (file && (/(^|\/)(\.git|\.hyper)(\/|$)/.test(file) || file.split(/[\\/]/)[0] === MADE)) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => this.options.filesChanged(name), 500);
      });
    } catch {
      return null;
    }
  }
}

/** A composition's files as the first turn lists them: the top level and `compositions/`, without footage or tooling. */
async function listFiles(folder: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string, depth: number) => {
    const entries = await readdir(path.join(folder, rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!UNLISTED.has(entry.name) && !entry.name.startsWith(".") && depth < 2) await walk(at, depth + 1);
      } else if (!entry.name.startsWith(".")) out.push(at);
    }
  };
  await walk("", 0);
  return out;
}
