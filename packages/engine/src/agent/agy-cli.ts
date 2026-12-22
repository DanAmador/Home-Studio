import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentConfig } from "../config";
import { hyperframesTools } from "../compositions/check";
import { childEnv } from "./child-env";
import { shellQuote } from "./claude-cli";
import { jsonIn, runCli, STDERR_TAIL } from "./run-cli";
import type { AgentSessions, AgentTurn, TurnAnswer } from "./session";

/**
 * Ensures HomeStudio's MCP server is configured in Antigravity's global `mcp_config.json`.
 */
export function ensureMcpConfig(mcpUrl: string): void {
  const geminiDir = path.join(homedir(), ".gemini");
  const candidates = [
    path.join(geminiDir, "config", "mcp_config.json"),
    path.join(geminiDir, "antigravity", "mcp_config.json"),
  ];
  for (const filePath of candidates) {
    try {
      let current: { mcpServers?: Record<string, unknown> } = {};
      if (existsSync(filePath)) {
        try {
          current = JSON.parse(readFileSync(filePath, "utf8")) as { mcpServers?: Record<string, unknown> };
        } catch {
          current = {};
        }
      } else {
        mkdirSync(path.dirname(filePath), { recursive: true });
      }
      current.mcpServers ??= {};
      const existing = current.mcpServers.homestudio as { type?: string; url?: string } | undefined;
      if (existing?.type === "http" && existing?.url === mcpUrl) {
        continue;
      }
      current.mcpServers.homestudio = { type: "http", url: mcpUrl };
      writeFileSync(filePath, JSON.stringify(current, null, 2), "utf8");
    } catch {
      // If one candidate path is a symlink or fails, proceed to next
    }
  }
}

/**
 * Arguments for invoking the Antigravity CLI (`agy`) for one turn.
 */
export function agyArgs(model: string, turn: Omit<AgentTurn, "onLine" | "signal">, conversationId?: string): string[] {
  return [
    "-p",
    turn.prompt,
    ...(conversationId ? ["--conversation", conversationId] : []),
    "--output-format",
    "stream-json",
    "--model",
    model,
    "--dangerously-skip-permissions",
    ...(turn.schema ? ["--json-schema", JSON.stringify(turn.schema)] : []),
  ];
}

interface AgyResultEvent {
  event: "result";
  result?: {
    conversation_id?: string;
    status?: string;
    response?: string;
    structured_output?: unknown;
    error?: string;
    duration_seconds?: number;
  };
}

/**
 * Reads Antigravity CLI's stream-json output lines and extracts the result.
 */
export class AgyStreamReader {
  result: AgyResultEvent | null = null;
  conversationId: string | null = null;

  read(line: string): void {
    let event: { event?: string; conversation_id?: string; result?: unknown };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      return;
    }
    if (event.event === "init" && typeof event.conversation_id === "string") {
      this.conversationId = event.conversation_id;
    }
    if (event.event === "result") {
      this.result = event as unknown as AgyResultEvent;
      if (typeof this.result.result?.conversation_id === "string") {
        this.conversationId = this.result.result.conversation_id;
      }
    }
  }

  answer(code: number | null, stderr: string): TurnAnswer {
    const res = this.result?.result;
    if (!res) {
      const said = stderr.trim() ? `: ${stderr.trim().slice(-STDERR_TAIL)}` : ".";
      return { ok: false, error: `The session ended without an answer (exit code ${code ?? "none"})${said}` };
    }
    if (res.status === "ERROR") {
      const why = res.error || res.response || "an error";
      return { ok: false, error: `The session failed: ${why}` };
    }
    if (res.structured_output !== undefined) return { ok: true, output: res.structured_output };
    return { ok: true, output: jsonIn(res.response) };
  }
}

/**
 * Agent sessions on the local Antigravity CLI (`agy`): `<command> -p <prompt> --output-format stream-json ...`
 */
export class AgyCli implements AgentSessions {
  readonly model: string;
  readonly plugins: readonly string[];
  private readonly conversationIds = new Map<string, string>();

  constructor(private readonly config: AgentConfig) {
    this.model = config.model;
    this.plugins = config.plugins ?? [];
  }

  async run(turn: AgentTurn): Promise<TurnAnswer> {
    if (turn.signal.aborted) return { ok: false, error: "Stopped before it started." };
    try {
      ensureMcpConfig(turn.mcpUrl);
    } catch {
      // Best-effort MCP configuration
    }

    const conversationId = turn.first ? undefined : (this.conversationIds.get(turn.sessionId) ?? turn.sessionId);
    const reader = new AgyStreamReader();
    const answer = await runCli(this.config.command, agyArgs(this.model, turn, conversationId), { turn, env: childEnv({ extra: { ...hyperframesTools(), ...this.config.env } }), reader });
    if (reader.conversationId) this.conversationIds.set(turn.sessionId, reader.conversationId);
    return answer;
  }

  resumeCommand(cwd: string, sessionId: string, _mcpUrl: string): string {
    const convId = this.conversationIds.get(sessionId) ?? sessionId;
    const env = Object.entries(this.config.env).map(([name, value]) => `${name}=${shellQuote(value)} `).join("");
    return `cd ${shellQuote(cwd)} && ${env}${shellQuote(this.config.command)} --conversation ${shellQuote(convId)}`;
  }
}
