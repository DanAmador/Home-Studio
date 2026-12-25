import { type ChildProcess, type ChildProcessWithoutNullStreams, execFile, type ExecFileOptions, spawn, type SpawnOptions } from "node:child_process";
import path from "node:path";
import { onPath } from "./media/where";

/**
 * The engine's one door for outside programs (one-clean-program 562). `startProgram` starts one, `stopTree` and
 * `stopPid` stop it with everything it started, `commandOfPid` says what a process id runs. The media module's
 * `execTimed` is the door for a program that answers once. A test (one-door.test.ts) fails for any other file that
 * imports node:child_process, bar the agent command lines and git.
 */

/**
 * Starts a program, no shell. On Mac and Linux it leads a process group of its own (so `stopTree` with `group` ends
 * what it started too); on Windows it has no window and `taskkill /T` ends its tree. `signal` aborts it as `stopTree`
 * does (SIGTERM to the group) and `timeoutMs` stops it the same way when it runs past; both are optional. The result is typed
 * with its three pipes: one the caller set to `ignore` or a file is null at run time, so a caller touches only what it piped.
 */
export function startProgram(command: string, args: string[], o: SpawnOptions & { signal?: AbortSignal; timeoutMs?: number } = {}): ChildProcessWithoutNullStreams {
  const { signal, timeoutMs, ...rest } = o;
  const run = launchOf(command, args, rest.env ?? process.env);
  const child = spawn(run.command, run.args, { ...rest, detached: rest.detached ?? process.platform !== "win32", windowsHide: true, ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) }) as ChildProcessWithoutNullStreams;
  if (timeoutMs !== undefined) {
    const timer = setTimeout(() => stopTree(child, { group: true, signal: "SIGTERM" }), timeoutMs);
    timer.unref();
    child.once("close", () => clearTimeout(timer));
  }
  if (signal) {
    const stop = () => stopTree(child, { group: true, signal: "SIGTERM" });
    if (signal.aborted) stop();
    else {
      signal.addEventListener("abort", stop, { once: true });
      child.once("close", () => signal.removeEventListener("abort", stop));
    }
  }
  return child;
}

/**
 * Stopping a program and everything it started, on Mac, Linux and Windows (leans-on-packages 451, ships 229 A2/B2).
 * On Mac and Linux a child started with `detached: true` leads its own process group, and the whole group is sent the
 * signal; one started without it is sent the signal alone. On Windows a negative pid means nothing, so `taskkill /T /F`
 * ends the child and its children, hidden, with a time limit of its own. A program already ended counts as stopped.
 */
export function stopTree(child: ChildProcess, o: { group?: boolean; signal?: NodeJS.Signals } = {}): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }, () => undefined);
    return;
  }
  try {
    if (o.group) process.kill(-pid, o.signal ?? "SIGKILL");
    else child.kill(o.signal ?? "SIGKILL");
  } catch {
    // Already ended: stopped.
  }
}

/** `stopTree` for a program known only by its process id (one a restarted engine finds again): its whole group on Mac and Linux, its tree on Windows. */
export function stopPid(pid: number, signal: NodeJS.Signals = "SIGKILL"): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }, () => undefined);
    return true;
  }
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * The command line a process id runs, "" when there is none (the process is gone). `ps` on Mac and Linux. On Windows
 * the whole command line from PowerShell's process table (640): `tasklist` alone gives only the image name, and a
 * producer started through cmd.exe (a `pnpm` or `npx` command) is `cmd.exe` there, so a restarted engine could not
 * tell it was the producer's and Cancel left it running. `tasklist`'s image name is the fallback where PowerShell
 * answers nothing.
 */
export async function commandOfPid(pid: number, platform: NodeJS.Platform = process.platform): Promise<string> {
  for (const [program, args] of pidLookups(pid, platform)) {
    const line = await new Promise<string>((resolve) => execFile(program, args, { windowsHide: true, timeout: 10_000 }, (error, stdout) => resolve(error || /^INFO:/.test(stdout.trim()) ? "" : stdout.trim())));
    if (line) return line;
  }
  return "";
}

/** What `commandOfPid` asks, in order, on `platform`. */
export function pidLookups(pid: number, platform: NodeJS.Platform = process.platform): [string, string[]][] {
  if (!Number.isInteger(pid) || pid <= 0) return [];
  if (platform !== "win32") return [["ps", ["-p", String(pid), "-o", "command="]]];
  return [
    ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]],
    ["tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]],
  ];
}

/** `execFile` through the door: no shell, no window on Windows unless `windowsHide` is false, and what it answers in the callback. Past `options.timeout` it is stopped with its tree. */
export function runFile(command: string, args: string[], options: ExecFileOptions, done: (error: Error | null, stdout: string, stderr: string) => void): ChildProcess {
  const { timeout, ...rest } = options;
  const run = launchOf(command, args, rest.env ?? process.env);
  const child = execFile(run.command, run.args, { windowsHide: true, ...rest, encoding: "utf8", ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) }, (error, stdout, stderr) => {
    if (timer) clearTimeout(timer);
    done(error, String(stdout), String(stderr));
  });
  const timer = timeout ? setTimeout(() => stopTree(child), timeout) : null;
  timer?.unref();
  return child;
}

/**
 * What actually starts `command` with `args` on this system (one-studio-every-maker 640). On Mac and Linux, and on
 * Windows for a program that is an .exe, it is the command itself. On Windows a bare name the PATH has only as a
 * .cmd or .bat (`pnpm`, `npx`, `yarn`, a package's own command in node_modules/.bin), or such a file named whole,
 * can't be started without a shell: Node answers ENOENT for the bare name and EINVAL for the file. So it is started
 * through cmd.exe, with every argument quoted for it, the command line passed as written (`verbatim`), so a
 * producer's `["pnpm", "tsx", "producer.ts"]` runs its check on Windows as it does on a Mac. A .js, .mjs or .cjs file
 * named whole runs through this node, which Windows has no other way to start.
 */
export function launchOf(command: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): { command: string; args: string[]; verbatim: boolean } {
  const plain = { command, args, verbatim: false };
  if (platform !== "win32") return plain;
  const named = /[\\/]/.test(command) || path.win32.extname(command) !== "" ? command : (onPath(command, env, platform) ?? command);
  // A JavaScript file (an agent CLI's own cli.js, a test's fake) has no program Windows would start it with: node does (764).
  if (/\.(m|c)?js$/i.test(named)) return { command: process.execPath, args: [named, ...args], verbatim: false };
  if (!/\.(cmd|bat)$/i.test(named)) return named === command ? plain : { command: named, args, verbatim: false };
  // The quoting cross-spawn uses: each argument quoted as the C runtime reads it, then cmd's own characters escaped,
  // twice for a node_modules/.bin shim, which hands its arguments to a second cmd.
  const shim = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(named);
  const line = [escapeForCmd(path.win32.normalize(named)), ...args.map((a) => quoteForCmd(a, shim))].join(" ");
  return { command: env.ComSpec ?? env.COMSPEC ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const escapeForCmd = (text: string) => text.replace(CMD_META, "^$1");
function quoteForCmd(arg: string, twice: boolean): string {
  // As the C runtime reads a quoted argument: backslashes before a quote, or before the closing one, are doubled.
  let quoted = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  quoted = escapeForCmd(`"${quoted}"`);
  return twice ? escapeForCmd(quoted) : quoted;
}

/**
 * What shows `target` in the system's file manager (Reveal), or null on a Linux with no display (a server): the owner
 * copies the path instead. A file is shown selected in its folder (Finder's `open -R`, Explorer's `/select,`); Linux's
 * file managers have no common way to select, so its folder is opened. Explorer's `/select,` must reach it as one
 * argument with the path quoted inside it, which Node's own quoting would wrap whole, so that one is `verbatim`.
 */
export function revealCommand(target: string, kind: "file" | "folder", platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { command: string; args: string[]; verbatim: boolean } | null {
  if (platform === "darwin") return { command: "open", args: kind === "file" ? ["-R", target] : [target], verbatim: false };
  if (platform === "win32") {
    const at = path.win32.normalize(target);
    return kind === "file" ? { command: "explorer.exe", args: [`/select,"${at}"`], verbatim: true } : { command: "explorer.exe", args: [`"${at}"`], verbatim: true };
  }
  if (!(env.DISPLAY || env.WAYLAND_DISPLAY)) return null;
  return { command: "xdg-open", args: [kind === "file" ? path.dirname(target) : target], verbatim: false };
}

/** Shows a file (selected) or a folder in the file manager; answers whether one was started (false: no display). Explorer exits 1 on success, so an exit code says nothing. */
export function reveal(target: string, kind: "file" | "folder"): Promise<boolean> {
  const cmd = revealCommand(target, kind);
  if (!cmd) return Promise.resolve(false);
  return new Promise((resolve) =>
    runFile(cmd.command, cmd.args, { timeout: 10_000, ...(cmd.verbatim ? { windowsVerbatimArguments: true } : {}) }, (error: (Error & { code?: unknown }) | null) => resolve(!error || typeof error.code === "number")),
  );
}
