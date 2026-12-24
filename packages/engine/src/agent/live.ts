import { readFile } from "node:fs/promises";
import { resolveAgent, type AgentConfig } from "../config";
import { createAgentSessions } from "./create-agent";
import { NO_AGENT, type AgentSessions } from "./session";

/**
 * The agent this engine runs on now, so one picked while it runs is used at once (788). `config.agent` is kept the same as it,
 * so whatever reads that when it asks gets the new one. A turn under way keeps the CLI it started on, and so do a session's
 * later turns: another agent holds no transcript to resume.
 */
export class LiveAgent {
  /** `through`, or null while there is no agent. */
  get sessions(): AgentSessions | null {
    return this.current ? this.through : null;
  }
  /** What every turn goes through. With no agent, a turn fails saying so. */
  readonly through: AgentSessions;
  private current: AgentSessions | null;
  /** The CLI each session started on, which holds its transcript. */
  private readonly started = new Map<string, AgentSessions>();

  /** `shell` is a shell's own sessions (`EngineOptions.agent`), which no pick replaces. */
  constructor(
    private readonly config: { agent: AgentConfig | null; file?: string },
    private readonly shell?: AgentSessions,
    private readonly env?: NodeJS.ProcessEnv,
  ) {
    this.current = shell ?? (config.agent ? createAgentSessions(config.agent) : null);
    const now = () => this.current;
    const of = (sessionId: string) => this.started.get(sessionId) ?? this.current;
    this.through = {
      get model() {
        return now()?.model ?? "";
      },
      get plugins() {
        return now()?.plugins;
      },
      run: (turn) => {
        const on = turn.first ? this.current : of(turn.sessionId);
        if (!on) return Promise.resolve({ ok: false, error: NO_AGENT });
        this.started.set(turn.sessionId, on);
        return on.run(turn);
      },
      resumeCommand: (cwd, sessionId, mcpUrl) => of(sessionId)?.resumeCommand(cwd, sessionId, mcpUrl) ?? "",
    };
  }

  /** Takes up the agent the settings file now names. */
  async adopt(): Promise<void> {
    if (this.shell || !this.config.file) return;
    const agent = resolveAgent((JSON.parse(await readFile(this.config.file, "utf8")) as { agent?: unknown }).agent, this.env);
    this.current = agent ? createAgentSessions(agent) : null;
    this.config.agent = agent;
  }
}
