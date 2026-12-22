import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";

/**
 * HomeStudio's own name on the store's commits, unsigned, and no hooks at all (`--no-verify` would
 * skip only two of them, and a global core.hooksPath would still run): the store is HomeStudio's,
 * and a commit must never wait on a prompt, the owner's identity or the owner's hooks.
 */
const AS_HOMESTUDIO = ["-c", "user.name=HomeStudio", "-c", "user.email=homestudio@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];

export class GitError extends Error {
  constructor(readonly args: string[], message: string) {
    super(message);
    this.name = "GitError";
  }
}

/**
 * The environment git runs in, without any GIT_* variable: an exported GIT_AUTHOR_NAME would beat
 * the identity above, and a leaked GIT_DIR, GIT_WORK_TREE or GIT_INDEX_FILE would aim the store's
 * commands at another repo.
 */
function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
  return { ...env, GIT_TERMINAL_PROMPT: "0" };
}

/**
 * git's own path on `env`'s PATH, as the shell finds it. Spawned bare, "git" costs a failed spawn for
 * every PATH entry ahead of it (about 4 ms each on macOS), and pnpm puts twenty there.
 */
function gitOn(env: NodeJS.ProcessEnv): string {
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, "git");
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* not here */
    }
  }
  return "git";
}

/** How long a git call may take. The queue reads a commit before every try, so a git that hangs would hold the lane. */
export const GIT_TIMEOUT_MS = 10_000;

/** Runs git in `cwd` as HomeStudio, and returns stdout. Never prompts, and gives up after `timeoutMs`. */
export function git(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<string> {
  const env = gitEnv();
  return new Promise((resolve, reject) => {
    execFile(
      gitOn(env),
      [...AS_HOMESTUDIO, ...args],
      // SIGTERM (the default), not SIGKILL: git removes its lock files on SIGTERM, so a later commit isn't refused for them.
      { cwd, env, maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs },
      (error, stdout, stderr) => {
        if (!error) return resolve(String(stdout));
        const timedOut = error.killed && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        const why = timedOut ? `didn't answer within ${timeoutMs / 1000} s` : String(stderr).trim() || error.message;
        reject(new GitError(args, `git ${args.join(" ")} in ${cwd}: ${why}`));
      },
    );
  });
}

/**
 * Runs git as `git` does, but answers its exit code, stdout and stderr rather than refusing on a non-zero exit (a
 * commit with nothing to commit exits 1). Messages are English (`LC_ALL=C`) so a caller may read them. Never prompts.
 */
export function gitRun(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<{ code: number; stdout: string; stderr: string }> {
  const env = { ...gitEnv(), LC_ALL: "C", LANGUAGE: "C" };
  return new Promise((resolve, reject) => {
    execFile(gitOn(env), [...AS_HOMESTUDIO, ...args], { cwd, env, maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs }, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
      const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
      // A number is git's own exit status; anything else (a timeout, a missing git, a full buffer) is a failure to run it.
      if (typeof code !== "number" || error.killed) return reject(new GitError(args, `git ${args.join(" ")} in ${cwd}: ${error.killed ? `didn't answer within ${timeoutMs / 1000} s` : String(stderr).trim() || error.message}`));
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** The commit checked out in `dir`, or null when it isn't a git work tree or git is missing. Never changes anything. */
export async function headCommit(dir: string): Promise<string | null> {
  try {
    return (await git(dir, ["rev-parse", "HEAD"])).trim() || null;
  } catch {
    return null;
  }
}
