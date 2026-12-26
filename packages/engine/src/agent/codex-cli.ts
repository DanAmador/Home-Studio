import type { AgentConfig } from "../config";
import { hyperframesTools } from "../compositions/check";
import { childEnv } from "./child-env";
import { shellQuote } from "./claude-cli";
import { jsonIn, runCli, STDERR_TAIL, type LineReader } from "./run-cli";
import type { AgentSessions, AgentTurn, TurnAnswer } from "./session";

/**
 * The Codex CLI's arguments for one turn: `codex exec --json …`, the prompt on standard input (`-`). Its sandbox stands in for
 * the tool lists Claude Code takes: a turn that may edit writes in its own folder only, any other writes nothing, neither
 * reaches the network, a turn that denies Bash has no shell and makes no pictures, and one that only answers has no MCP server
 * either. The account's own config, connected apps and plug-ins stay out, as Claude's `--strict-mcp-config` keeps them.
 * Settings go in as `-c`, which `exec resume` takes too.
 */
export function codexArgs(model: string, turn: Omit<AgentTurn, "onLine" | "signal" | "prompt">, threadId?: string): string[] {
  const bare = turn.tools !== undefined && turn.tools.allowed.length === 0 && !turn.readRoots?.length;
  const shell = !bare && !turn.tools?.denied.includes("Bash");
  const writes = turn.tools?.allowed.some((t) => t === "Edit" || t === "Write") ?? false;
  return [
    "exec",
    ...(threadId ? ["resume"] : []),
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    ...(bare ? ["--ephemeral"] : []),
    "--model",
    model,
    // Codex reads a value that isn't TOML as the word itself, so none needs quotes (a Windows codex.cmd passes through cmd.exe).
    "-c",
    `sandbox_mode=${writes ? "workspace-write" : "read-only"}`,
    "-c",
    "approval_policy=never",
    "-c",
    "web_search=disabled",
    "--disable",
    "apps",
    "--disable",
    "plugins",
    // Picture making goes off as a setting: an older Codex refuses to start over a `--disable` it doesn't know, and skips a setting.
    ...(shell ? [] : ["--disable", "shell_tool", "-c", "features.image_generation=false"]),
    ...(bare ? [] : ["-c", `mcp_servers.homestudio.url=${turn.mcpUrl}`, "-c", "mcp_servers.homestudio.default_tools_approval_mode=approve"]),
    ...(threadId ? [threadId] : []),
    "-",
  ];
}

/**
 * The prompt as Codex is sent it: the step's own, and after it the answer's shape, which Claude Code gets as an argument. Not
 * Codex's `--output-schema`: that refuses a schema with an optional or free-form field, and the steps' have both.
 */
export const codexPrompt = (turn: Pick<AgentTurn, "prompt" | "schema">): string =>
  turn.schema ? `${turn.prompt}\n\nAnswer with one JSON object and nothing else, no code fence. It must fit this JSON Schema:\n${JSON.stringify(turn.schema)}` : turn.prompt;

/** One of Codex's `exec --json` events. */
export interface CodexEvent {
  type?: string;
  thread_id?: string;
  message?: string;
  error?: { message?: string };
  item?: { id?: string; type?: string; text?: string; server?: string; tool?: string; arguments?: unknown; result?: { content?: unknown } | null; error?: { message?: string } | null; command?: string; aggregated_output?: string; changes?: { path?: string; kind?: string }[]; status?: string };
}

/** A Codex item that is a tool call, a command or a file change, in the names and inputs Claude Code gives them; null for any other. */
export function codexCall(item: NonNullable<CodexEvent["item"]>): { name: string; input: Record<string, unknown>; result: unknown; failed: boolean } | null {
  const failed = item.status === "failed";
  if (item.type === "mcp_tool_call") return { name: `mcp__${item.server}__${item.tool}`, input: (item.arguments ?? {}) as Record<string, unknown>, result: item.error?.message ?? item.result?.content, failed };
  if (item.type === "command_execution") return { name: "Bash", input: { command: item.command ?? "" }, result: item.aggregated_output, failed };
  if (item.type === "file_change") return { name: "Edit", input: { file_path: (item.changes ?? []).map((c) => `${c.kind} ${c.path}`).join(", ") }, result: undefined, failed };
  return null;
}

/** Reads `codex exec --json` lines: the session's own id, its last words, and how the turn ended. */
export class CodexStreamReader implements LineReader {
  threadId: string | null = null;
  private said: string | undefined;
  private done = false;
  private failure: string | null = null;

  read(line: string): void {
    let event: CodexEvent | null;
    try {
      event = JSON.parse(line) as CodexEvent | null;
    } catch {
      return; // the CLI talking, kept in the transcript only
    }
    if (event?.type === "thread.started" && event.thread_id) this.threadId = event.thread_id;
    if (event?.type === "item.completed" && event.item?.type === "agent_message" && typeof event.item.text === "string") this.said = event.item.text;
    if (event?.type === "turn.completed") this.done = true;
    // An `error` may be one it got over (a dropped connection): it counts only when the turn never completed.
    if (event?.type === "error" || event?.type === "turn.failed") this.failure = event.error?.message ?? event.message ?? this.failure ?? "an error";
  }

  answer(code: number | null, stderr: string): TurnAnswer {
    if (this.done) return { ok: true, output: jsonIn(this.said) };
    if (this.failure) return { ok: false, error: `The session failed: ${this.failure}` };
    const why = stderr.trim() ? `: ${stderr.trim().slice(-STDERR_TAIL)}` : ".";
    return { ok: false, error: `The session ended without an answer (exit code ${code ?? "none"})${why}` };
  }
}

/** Agent sessions on the local Codex CLI. `CODEX_HOME` in the config's env picks the account. */
export class CodexCli implements AgentSessions {
  readonly model: string;
  /** Codex names its sessions itself: each of ours and the thread it became. */
  private readonly threads = new Map<string, string>();

  constructor(private readonly config: AgentConfig) {
    this.model = config.model;
  }

  async run(turn: AgentTurn): Promise<TurnAnswer> {
    if (turn.signal.aborted) return { ok: false, error: "Stopped before it started." };
    const reader = new CodexStreamReader();
    const answer = await runCli(this.config.command, codexArgs(this.model, turn, turn.first ? undefined : this.thread(turn.sessionId)), {
      turn,
      env: childEnv({ whole: turn.unrestricted, extra: { ...hyperframesTools(), ...this.config.env } }),
      input: codexPrompt(turn),
      reader,
    });
    if (reader.threadId) this.threads.set(turn.sessionId, reader.threadId);
    return answer;
  }

  /** A session kept from before a restart is known by its thread already (conversations.ts keeps that). */
  private thread(sessionId: string): string {
    return this.threads.get(sessionId) ?? sessionId;
  }

  resumeCommand(cwd: string, sessionId: string, mcpUrl: string): string {
    const env = Object.entries(this.config.env).map(([name, value]) => `${name}=${shellQuote(value)} `).join("");
    return `cd ${shellQuote(cwd)} && ${env}${shellQuote(this.config.command)} resume -c ${shellQuote(`mcp_servers.homestudio.url=${mcpUrl}`)} ${this.thread(sessionId)}`;
  }
}
