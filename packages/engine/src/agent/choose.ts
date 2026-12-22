import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import type { AgentsView } from "@homestudio/contract/api";
import { resolveAgent, saveSetting, type AgentConfig } from "../config";
import { ACCOUNT_ENV, AGENT_NAMES, agentSignedIn, AGY_CAVEAT, kindOf, modelsOf, scanAgents, type ScanOptions } from "./scan";

/** A choice that can't be kept: no such agent, or no settings file to write it in. */
export class AgentChoiceError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message);
  }
}

/** The account's own folder a config signs in from, or null for the program's default one. */
function folderOf(agent: AgentConfig, home: string): string | null {
  const kind = kindOf(agent.command);
  const folder = kind === "agy" ? undefined : agent.env[ACCOUNT_ENV[kind]];
  return !folder || path.resolve(folder) === path.join(home, `.${kind}`) ? null : path.resolve(folder);
}

/** The id the scan gives this agent and account, so a session is known by who holds it. */
export function agentIdOf(agent: AgentConfig, home = homedir()): string {
  const kind = kindOf(agent.command);
  const folder = folderOf(agent, home);
  if (!folder) return kind;
  const base = path.basename(folder);
  return path.dirname(folder) === home && base.startsWith(`.${kind}-`) ? `${kind}-${base.slice(kind.length + 2)}` : `${kind}:${folder}`;
}

const settings = async (file: string | undefined): Promise<Record<string, unknown> | null> => (file && existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>) : null);

/** Every agent found here, which one the settings name, and which one `running` is. One the settings name by hand and the scan doesn't find is listed too. */
export async function listAgents(file: string | undefined, running: AgentConfig | null, scan: ScanOptions = {}): Promise<AgentsView> {
  const raw = await settings(file);
  const chosen = raw ? resolveAgent(raw.agent, scan.env) : running;
  const ids = { chosen: chosen && agentIdOf(chosen, scan.home), running: running && agentIdOf(running, scan.home) };
  const found: Omit<AgentsView["agents"][number], "chosen" | "running">[] = scanAgents(scan).map(({ folder: _folder, ...agent }) => agent);
  for (const agent of [chosen, running]) {
    if (!agent) continue;
    const id = agentIdOf(agent, scan.home);
    if (found.some((a) => a.id === id)) continue;
    const kind = kindOf(agent.command);
    found.push({ id, kind, name: `${AGENT_NAMES[kind]} (from the settings file)`, command: agent.command, signedIn: null, models: modelsOf(kind, folderOf(agent, scan.home ?? homedir()) ?? undefined, scan.home), note: kind === "agy" ? AGY_CAVEAT : null });
  }
  return { agents: found.map((a) => ({ ...a, chosen: a.id === ids.chosen, running: a.id === ids.running })) };
}

/**
 * Why no AI agent can answer a run of `what` (a workflow's name) now, or null when one can (755): none installed, none picked, one picked
 * that this engine wasn't started with, or one that is signed out. Each names its own way out.
 */
export async function noAgentReason(file: string | undefined, running: AgentConfig | null, what: string, scan: ScanOptions = {}): Promise<string | null> {
  if (running && agentSignedIn(running, scan)) return null;
  const { agents } = await listAgents(file, running, scan);
  if (running) {
    const kind = kindOf(running.command);
    // Settings offers Sign in only for an agent the scan lists as signed out; another account's is its owner's to do.
    if (agents.some((a) => a.running && a.signedIn === false)) return `${AGENT_NAMES[kind]} is not signed in. Sign in to it in Settings.`;
    return `${AGENT_NAMES[kind]} is not signed in. Run "${kind === "claude" ? "claude auth login" : "codex login"}" for the account in the settings file.`;
  }
  const needs = `${what} needs an AI agent:`;
  const next = agents.find((a) => a.chosen) ?? agents.find((a) => a.kind !== "agy");
  if (next) return `${needs} close HomeStudio and open it again to use ${next.name}`;
  if (agents.length > 0) return `${needs} pick ${agents[0]!.name} in Settings`;
  return `${needs} install Claude Code, Codex or Antigravity`;
}

/** Writes the agent to use in the settings file, everything else there kept, and answers the list as it then is. */
export async function chooseAgent(file: string | undefined, id: string, running: AgentConfig | null, scan: ScanOptions = {}): Promise<AgentsView> {
  const picked = scanAgents(scan).find((a) => a.id === id);
  if (!picked) throw new AgentChoiceError(404, `No agent "${id}" is installed here.`);
  const raw = await settings(file);
  if (!file || !raw) throw new AgentChoiceError(409, "HomeStudio has no settings file to keep the choice in.");
  const { command, model, env, ...kept } = (raw.agent ?? {}) as { command?: unknown; model?: unknown; env?: Record<string, string> };
  const { [ACCOUNT_ENV.claude]: _claude, [ACCOUNT_ENV.codex]: _codex, ...others } = env ?? {};
  const account = picked.folder && picked.kind !== "agy" ? { [ACCOUNT_ENV[picked.kind]]: picked.folder } : {};
  const agent = {
    ...kept,
    command: picked.command,
    // A model is one agent's own: it stays only while the agent does.
    ...(model !== undefined && typeof command === "string" && kindOf(command) === picked.kind ? { model } : {}),
    ...(Object.keys(others).length + Object.keys(account).length > 0 ? { env: { ...others, ...account } } : {}),
  };
  await saveSetting(file, "agent", agent);
  return listAgents(file, running, scan);
}
