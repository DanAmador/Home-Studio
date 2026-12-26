/**
 * The seam between the agent lane and whatever answers it. HomeStudio's own is an agent CLI on this machine
 * (`create-agent.ts`: Claude Code, Codex or Antigravity); a shell may pass its own through `EngineOptions.agent`, to point at
 * another account or something else that keeps sessions.
 */

/** What a step that needs an agent says when there is none. */
export const NO_AGENT = "No AI agent is set up. Install Claude Code, Codex or Antigravity and sign in to it, then pick it in Settings.";

/** One turn of a session: its first, or a later one that resumes it. */
export interface AgentTurn {
  sessionId: string;
  /** The first turn starts the session under `sessionId`; a later one resumes it, so the job is one transcript. */
  first: boolean;
  prompt: string;
  /** Where the session runs: the producer's folder, which it may read, or a composition's, which it may edit. */
  cwd: string;
  /** The JSON Schema the answer must fit; a conversation's turn has none, and answers in words. */
  schema?: object;
  /** HomeStudio's MCP server, the session's view of the producers (and, for a compose job, its composition). */
  mcpUrl: string;
  /** Loads the config's plugins (HyperFrames' skills, say), for a session that edits a composition. */
  plugins?: boolean;
  /** Folders besides `cwd` it may read (the library's), absolute. */
  readRoots?: string[];
  /** The tools it may use; HomeStudio's read-only set when unsaid. */
  tools?: { allowed: string[]; denied: string[] };
  /** The owner's own switch (comment-pass.ts): the engine's whole environment, and no read or install denied. */
  unrestricted?: boolean;
  /** Each line the session prints, as it arrives, for the job's transcript. */
  onLine(line: string): void;
  /** Aborted to stop the turn; the session's process is sent SIGTERM. */
  signal: AbortSignal;
}

/** What a turn came to: the structured answer (undefined when it gave none), or why there is none. */
export type TurnAnswer = { ok: true; output: unknown } | { ok: false; error: string };

export interface AgentSessions {
  /** The model the sessions run on, recorded on each job. */
  readonly model: string;
  /** The plugins a turn with `plugins` loads, as the config names them. */
  readonly plugins?: readonly string[];
  run(turn: AgentTurn): Promise<TurnAnswer>;
  /** What the owner pastes in a terminal to open a session again. */
  resumeCommand(cwd: string, sessionId: string, mcpUrl: string): string;
}
