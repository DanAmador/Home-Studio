import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentKind, AgentTier, InstalledAgent } from "@homestudio/contract/api";
import { onPath } from "../media/where";

/**
 * The AI agents on this machine (777), found the way the sb hub finds them: each account Claude Code keeps in `~/.claude` or
 * `~/.claude-<name>`, each Codex keeps in `~/.codex` or `~/.codex-<name>`, and Antigravity's `agy`, each with the model it runs
 * per tier. Only a program on the PATH counts: an account's folder without it can't answer anything.
 */

/** What HomeStudio can't promise of an agent, in a plain line beside it. */
export const AGY_CAVEAT = "Antigravity runs without asking permission: it can change files and run commands on this computer by itself, and HomeStudio adds itself to its settings.";

export const AGENT_NAMES: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };
/** The variable that names an account's folder. */
export const ACCOUNT_ENV = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } as const;

const CLAUDE_MODELS: Record<AgentTier, string> = { haiku: "haiku", sonnet: "sonnet", opus: "opus" };
const AGY_MODELS: Record<AgentTier, string> = { haiku: "gemini-4-hydrogen-medium", sonnet: "gemini-4-neon-medium", opus: "claude-opus-5-5-high" };
/** Codex before it has listed an account's own models. */
const CODEX_MODELS: Record<AgentTier, string> = { haiku: "gpt-6-luna", sonnet: "gpt-6.2-sol", opus: "gpt-6.3-astra" };
const CODEX_FAMILY: Record<AgentTier, string> = { haiku: "-luna", sonnet: "-sol", opus: "-astra" };

/** Which agent a command runs, by its file's name; anything unknown is taken as Claude Code's CLI. */
export function kindOf(command: string): AgentKind {
  const base = path.basename(command).toLowerCase();
  if (base.startsWith("codex")) return "codex";
  if (base.startsWith("agy") || base.includes("antigravity")) return "agy";
  return "claude";
}

const readJson = (file: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** The models an account's Codex lists, best first, as Codex itself last fetched them; a model on its way out isn't one. */
function codexModels(folder: string): Record<AgentTier, string> {
  const listed = readJson(path.join(folder, "models_cache.json"))?.models;
  const slugs = (Array.isArray(listed) ? (listed as { slug?: unknown; visibility?: unknown; upgrade?: unknown; priority?: unknown }[]) : [])
    .filter((m) => typeof m?.slug === "string" && m.visibility === "list" && !m.upgrade)
    .sort((a, b) => Number(a.priority ?? 1e9) - Number(b.priority ?? 1e9))
    .map((m) => m.slug as string);
  const of = (tier: AgentTier) => slugs.find((s) => s.endsWith(CODEX_FAMILY[tier]));
  return { haiku: of("haiku") ?? CODEX_MODELS.haiku, sonnet: of("sonnet") ?? CODEX_MODELS.sonnet, opus: of("opus") ?? slugs[0] ?? CODEX_MODELS.opus };
}

/** The model a kind of agent runs per tier, for the account in `folder` (the default one when unsaid). */
export function modelsOf(kind: AgentKind, folder?: string, home = homedir()): Record<AgentTier, string> {
  if (kind === "agy") return AGY_MODELS;
  return kind === "codex" ? codexModels(folder ?? path.join(home, ".codex")) : CLAUDE_MODELS;
}

/** The folders an agent keeps accounts in: its own first, then each named one. */
function accounts(home: string, base: string): { name: string | null; folder: string }[] {
  let named: string[] = [];
  try {
    named = readdirSync(home).filter((n) => n.startsWith(`${base}-`)).sort();
  } catch {
    // no home to read: only the default account is looked at
  }
  return [{ name: null, folder: path.join(home, base) }, ...named.map((n) => ({ name: n.slice(base.length + 1), folder: path.join(home, n) }))];
}

/** Whether an account has a login of its own: the files its CLI writes when it signs in. No secret is read out of them. */
function signedIn(kind: "claude" | "codex", at: { name: string | null; folder: string }, home: string, env: NodeJS.ProcessEnv): boolean {
  if (kind === "codex") return existsSync(path.join(at.folder, "auth.json"));
  if (existsSync(path.join(at.folder, ".credentials.json"))) return true;
  if (at.name === null && (env.ANTHROPIC_API_KEY || env.CLAUDE_CODE_OAUTH_TOKEN)) return true;
  // On a Mac the login itself is in the keychain; the account it is for is in this file, beside the default folder and inside a named one.
  return [path.join(at.folder, ".claude.json"), ...(at.name === null ? [path.join(home, ".claude.json")] : [])].some((f) => Boolean(readJson(f)?.oauthAccount));
}

export interface ScanOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/** An agent as the scan finds it: what the screens are told, and the folder its sessions sign in from (null for the program's own). */
export type FoundAgent = Omit<InstalledAgent, "chosen" | "running"> & { folder: string | null };

/** Every agent installed here. The default account of an installed program is listed signed in or not, so Setup can say how to sign in. */
export function scanAgents({ home = homedir(), env = process.env, platform = process.platform }: ScanOptions = {}): FoundAgent[] {
  const found: FoundAgent[] = [];
  for (const kind of ["claude", "codex"] as const) {
    const command = onPath(kind, env, platform);
    if (!command) continue;
    for (const at of accounts(home, `.${kind}`)) {
      const ok = signedIn(kind, at, home, env);
      if (!ok && at.name !== null) continue;
      found.push({
        id: at.name === null ? kind : `${kind}-${at.name}`,
        kind,
        name: at.name === null ? AGENT_NAMES[kind] : `${AGENT_NAMES[kind]} (${at.name})`,
        command,
        folder: at.name === null ? null : at.folder,
        signedIn: ok,
        models: modelsOf(kind, at.folder, home),
        note: ok ? null : "Not signed in.",
      });
    }
  }
  const agy = onPath("agy", env, platform);
  if (agy) found.push({ id: "agy", kind: "agy", name: AGENT_NAMES.agy, command: agy, folder: null, signedIn: null, models: AGY_MODELS, note: AGY_CAVEAT });
  return found;
}

/** Whether the configured agent's account has a login, for one whose sign-in can be seen from here (755). */
export function agentSignedIn(agent: { command: string; env: Record<string, string> }, { home = homedir(), env = process.env }: ScanOptions = {}): boolean {
  const kind = kindOf(agent.command);
  if (kind === "agy") return true;
  const own = path.join(home, `.${kind}`);
  const folder = path.resolve(agent.env[ACCOUNT_ENV[kind]] || own);
  return signedIn(kind, { name: folder === own ? null : path.basename(folder), folder }, home, { ...env, ...agent.env });
}

/**
 * The agent used while none was chosen: the first default account that is signed in, else the first installed. Never
 * Antigravity: it works without asking permission, so a person picks it after reading that. Never a named account
 * either: which of several to spend is the person's to say. `kind` asks for that agent alone.
 */
export function defaultAgent(options: ScanOptions = {}, kind?: AgentKind): FoundAgent | null {
  const own = scanAgents(options).filter((a) => a.kind !== "agy" && a.folder === null && (!kind || a.kind === kind));
  return own.find((a) => a.signedIn) ?? own[0] ?? null;
}
