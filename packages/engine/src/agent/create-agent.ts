import type { AgentConfig } from "../config";
import { AgyCli } from "./agy-cli";
import { ClaudeCli } from "./claude-cli";
import { CodexCli } from "./codex-cli";
import { kindOf } from "./scan";
import type { AgentSessions } from "./session";

/** The sessions for the configured command: Codex's, Antigravity's, or Claude Code's. */
export function createAgentSessions(config: AgentConfig): AgentSessions {
  const kind = kindOf(config.command);
  return kind === "codex" ? new CodexCli(config) : kind === "agy" ? new AgyCli(config) : new ClaudeCli(config);
}
