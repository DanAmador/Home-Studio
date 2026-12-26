/**
 * The small environment a child program is started with (ticket 690). The engine's own environment holds
 * the account's secrets (the YouTube OAuth client, any key in `.env`); a child gets only what a program
 * needs to run (its search path, home, locale, temp folder, the proxy), plus what its caller names on purpose.
 */

/** Names a program needs to run, and nothing that signs in to anything. Matched case-insensitively on Windows, where names are. */
const BASE = [
  "PATH", "HOME", "USER", "USERNAME", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "TMPDIR", "TEMP", "TMP",
  // Windows, without which a program can't find its own system folders.
  "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "HOMEDRIVE", "HOMEPATH",
  // Where a program keeps its caches and models, and how Python and CUDA find theirs.
  "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "HF_HOME", "TORCH_HOME", "CUDA_VISIBLE_DEVICES", "PYTHONUNBUFFERED", "PYTHONIOENCODING", "VIRTUAL_ENV",
  // Reaching the network through the machine's proxy.
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS",
];

/** What the Claude CLI signs in with, when the account uses a key or token rather than its stored login: for the agent's own session, and nothing else. */
export const CLAUDE_SIGN_IN = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

/** Names that hold a secret whatever a caller asks for; a name passed in `extra` is the owner's own choice, so these only guard `pass`. */
export const SECRET_NAME = /(secret|token|password|passwd|credential|api[_-]?key|private[_-]?key|^HOMESTUDIO_)/i;

export interface ChildEnvOptions {
  /** Names to take from the engine's environment besides the base ones (the Claude sign-in, for the agent's session). */
  pass?: readonly string[];
  /** Set on purpose by the owner's config or a manifest, taken as it is. */
  extra?: Record<string, string | undefined>;
  /** The environment to take from; the engine's own when unsaid. */
  from?: NodeJS.ProcessEnv;
  /** Everything in it, for a turn the owner unrestricted. */
  whole?: boolean;
}

/** The environment for one child program. */
export function childEnv({ pass = [], extra = {}, from = process.env, whole = false }: ChildEnvOptions = {}): NodeJS.ProcessEnv {
  const wanted = new Set([...BASE, ...pass].map((n) => n.toLowerCase()));
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(from)) {
    if (value === undefined || !(whole || wanted.has(name.toLowerCase()))) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(extra)) if (value !== undefined) env[name] = value;
  return env;
}
