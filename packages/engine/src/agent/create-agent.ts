import type { AgentConfig } from "../config";
import { AgyCli } from "./agy-cli";
import { ClaudeCli } from "./claude-cli";
import { CodexCli } from "./codex-cli";
import { AGENT_NAMES, kindOf } from "./scan";
import type { AgentSessions } from "./session";

/** The sessions for the configured command: Codex's, Antigravity's, or Claude Code's. */
export function createAgentSessions(config: AgentConfig): AgentSessions {
  const kind = kindOf(config.command);
  return kind === "codex" ? new CodexCli(config) : kind === "agy" ? new AgyCli(config) : new ClaudeCli(config);
}

/**
 * Why the configured command can't work through comments, or null when it can. A pass is held to the comment tools; Antigravity
 * runs with every permission given (`agyArgs`), so nothing here can hold it to them.
 */
export function noPassReason(command: string): string | null {
  if (kindOf(command) !== "agy") return null;
  return `${AGENT_NAMES.agy} can't work through comments: it runs without asking permission, so HomeStudio can't limit what it changes. Pick ${AGENT_NAMES.claude} or ${AGENT_NAMES.codex} in Settings.`;
}
