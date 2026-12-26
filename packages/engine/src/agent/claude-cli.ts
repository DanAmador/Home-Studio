import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentConfig } from "../config";
import { hyperframesTools } from "../compositions/check";
import { CLAUDE_SIGN_IN, childEnv } from "./child-env";
import { runCli, STDERR_TAIL } from "./run-cli";
import type { AgentSessions, AgentTurn, TurnAnswer } from "./session";

/** What a session may use: HomeStudio's MCP tools, and reading its own folder (the rule is relative to where it runs). Grep and Glob follow the Read rules. */
export const ALLOWED_TOOLS = ["mcp__homestudio__*", "Read(./**)"];
/**
 * Never readable, wherever the session runs and whatever its folders are: the store's connections (the YouTube
 * token), the engine's config and `.env`, and the settings and logins of the assistants on this machine. A deny wins over an allow.
 */
export const DENIED_READS = [
  "Read(//**/connections/**)",
  "Read(//**/homestudio.config*.json)",
  "Read(//**/.env)",
  "Read(//**/.env.*)",
  "Read(//**/settings.json)",
  "Read(//**/settings.local.json)",
  "Read(//**/mcp_config.json)",
  "Read(//**/.claude.json)",
  "Read(~/.claude/**)",
  "Read(~/.claude-*/**)",
  "Read(~/.gemini/**)",
  "Read(~/.ssh/**)",
  "Read(~/.aws/**)",
  "Read(~/.config/**)",
  "Read(~/.npmrc)",
];
/** Programs that put new code on the machine: a session never installs a package, whatever it was let run. */
export const DENIED_INSTALLS = ["npm", "pnpm", "yarn", "bun", "pip", "pip3", "pipx", "uv", "brew", "cargo", "gem", "go", "winget", "choco", "apt", "apt-get"].map((c) => `Bash(${c}:*)`);
/** Taken away outright, so an `allow` in the account's own settings can't hand the session a shell or a pen. */
export const DENIED_TOOLS = ["Bash", "Edit", "Write", "NotebookEdit", ...DENIED_READS];

/** `Read` rules for folders besides its own (the library's), as absolute-path rules. */
export const readRoots = (roots: readonly string[] = []) => roots.map((root) => `Read(//${root.replaceAll("\\", "/").replace(/^\/+/, "")}/**)`);

/**
 * The CLI's arguments for one turn. `-p` is a switch; the prompt isn't an argument but goes in on standard
 * input (Windows caps a command line near 32,000 characters; a transcript is far longer). Tool lists are comma-joined.
 */
export function cliArgs(model: string, turn: Omit<AgentTurn, "onLine" | "signal">, pluginDirs: string[] = []): string[] {
  // A turn that lists no allowed tools is a step that only answers: no MCP server, no built-in tool.
  const bare = turn.tools !== undefined && turn.tools.allowed.length === 0 && !turn.readRoots?.length;
  const mcp = { mcpServers: bare ? {} : { homestudio: { type: "http", url: turn.mcpUrl } } };
  return [
    "-p",
    ...(turn.first ? ["--session-id", turn.sessionId] : ["--resume", turn.sessionId]),
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    model,
    ...(turn.schema ? ["--json-schema", JSON.stringify(turn.schema)] : []),
    "--mcp-config",
    JSON.stringify(mcp),
    "--strict-mcp-config",
    ...pluginDirs.flatMap((dir) => ["--plugin-dir", dir]),
    "--permission-mode",
    "dontAsk",
    ...(bare ? ["--tools", ""] : []),
    "--allowedTools",
    [...(turn.tools?.allowed ?? ALLOWED_TOOLS), ...readRoots(turn.readRoots)].join(","),
    // The reads and installs stay denied for a caller's own list too, unless the owner unrestricted the turn.
    ...(turn.unrestricted ? [] : ["--disallowedTools", [...new Set([...(turn.tools?.denied ?? DENIED_TOOLS), ...DENIED_READS, ...DENIED_INSTALLS])].join(",")]),
  ];
}

/**
 * The folders of the plugins a config names: a folder as it is, an id where the account keeps its
 * installed plugins (`<CLAUDE_CONFIG_DIR or ~/.claude>/plugins/installed_plugins.json`), so the
 * plugin manager's updates are followed. Throws, in words, for one that isn't there.
 */
export function pluginFolders(plugins: readonly string[], env: Record<string, string>): string[] {
  const configDir = env.CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude");
  const index = path.join(configDir, "plugins", "installed_plugins.json");
  let installed: Record<string, { installPath?: string }[]> | null = null;
  return plugins.map((plugin) => {
    if (path.isAbsolute(plugin)) {
      if (!existsSync(plugin)) throw new Error(`The plugin folder ${plugin} isn't there.`);
      return plugin;
    }
    installed ??= (() => {
      try {
        return (JSON.parse(readFileSync(index, "utf8")) as { plugins?: Record<string, { installPath?: string }[]> }).plugins ?? {};
      } catch {
        return {};
      }
    })();
    const dir = installed[plugin]?.find((p) => p.installPath && existsSync(p.installPath))?.installPath;
    if (!dir) throw new Error(`The plugin ${plugin} isn't installed for the agent's account (${index}): install it there, or name its folder in agent.plugins.`);
    return dir;
  });
}

/** A word as a POSIX shell reads it back: bare when it is safe, else single-quoted. */
export function shellQuote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The stream-json events this reads; everything else is only kept in the transcript. */
interface ResultEvent {
  type: "result";
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
  structured_output?: unknown;
}

/**
 * Reads a session's stream-json lines. The answer is the last `result` event's `structured_output`;
 * the input of the last `StructuredOutput` tool call stands in when an older CLI leaves that out.
 */
export class StreamReader {
  result: ResultEvent | null = null;
  private toolOutput: unknown = undefined;

  read(line: string): void {
    let event: { type?: unknown; message?: { content?: unknown } };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      return; // a line that isn't JSON is the CLI talking, kept in the transcript only
    }
    if (event.type === "result") this.result = event as ResultEvent;
    if (event.type === "assistant" && Array.isArray(event.message?.content)) {
      for (const block of event.message.content as { type?: string; name?: string; input?: unknown }[]) {
        if (block.type === "tool_use" && block.name === "StructuredOutput") this.toolOutput = block.input;
      }
    }
  }

  /** What the turn came to, once the process has ended with `code`. */
  answer(code: number | null, stderr: string): TurnAnswer {
    const result = this.result;
    if (!result) {
      const said = stderr.trim() ? `: ${stderr.trim().slice(-STDERR_TAIL)}` : ".";
      return { ok: false, error: `The session ended without an answer (exit code ${code ?? "none"})${said}` };
    }
    // An API error (an expired login, say) still reads `subtype: "success"`; `is_error` is what tells.
    if (result.is_error || result.subtype !== "success") {
      const why = typeof result.result === "string" && result.result ? result.result : (result.subtype ?? "an error");
      return { ok: false, error: `The session failed: ${why}` };
    }
    if (result.structured_output !== undefined) return { ok: true, output: result.structured_output };
    if (this.toolOutput !== undefined) return { ok: true, output: this.toolOutput };
    try {
      return { ok: true, output: typeof result.result === "string" ? JSON.parse(result.result) : undefined };
    } catch {
      return { ok: true, output: undefined };
    }
  }
}

/**
 * Agent sessions on the local Claude Code CLI: `<command> -p --output-format stream-json …` with the prompt on stdin,
 * in the producer's folder, with the engine's environment plus the config's (`CLAUDE_CONFIG_DIR`
 * picks the account). Always the configured path: the owner's shell `claude` may be an alias.
 */
export class ClaudeCli implements AgentSessions {
  readonly model: string;
  readonly plugins: readonly string[];

  constructor(private readonly config: AgentConfig) {
    this.model = config.model;
    this.plugins = config.plugins ?? [];
  }

  async run(turn: AgentTurn): Promise<TurnAnswer> {
    if (turn.signal.aborted) return { ok: false, error: "Stopped before it started." };
    let dirs: string[] = [];
    try {
      if (turn.plugins) dirs = pluginFolders(this.plugins, this.config.env);
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
    return runCli(this.config.command, cliArgs(this.model, turn, dirs), {
      turn,
      env: childEnv({ whole: turn.unrestricted, pass: CLAUDE_SIGN_IN, extra: { ...hyperframesTools(), ...this.config.env } }),
      input: turn.prompt,
      reader: new StreamReader(),
    });
  }

  /** Reopens the session in a terminal, with HomeStudio's tools still there, to keep talking to it. */
  resumeCommand(cwd: string, sessionId: string, mcpUrl: string): string {
    const env = Object.entries(this.config.env).map(([name, value]) => `${name}=${shellQuote(value)} `).join("");
    const mcp = shellQuote(JSON.stringify({ mcpServers: { homestudio: { type: "http", url: mcpUrl } } }));
    return `cd ${shellQuote(cwd)} && ${env}${shellQuote(this.config.command)} --resume ${sessionId} --mcp-config ${mcp}`;
  }
}
