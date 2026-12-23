import { hyperframesBin, runHyperframes as runCli } from "../hyperframes-cli";
import { createRequire } from "node:module";
import path from "node:path";
import { hostMedia } from "../media/where";
import { browserToUse } from "../render-browser";

const require = createRequire(import.meta.url);

/**
 * The version of `@hyperframes/core` installed beside the engine, which is the version of the sdk and the player's
 * runtime too: the one number the CLI follows, so the CLI that checks and renders a composition's files and the
 * packages that open them cannot drift apart. `pnpm up @hyperframes/*` moves the pin with them. It is read from the
 * package's own `package.json` (core exports it), never typed a second time.
 */
function installedCoreVersion(): string {
  const { version } = require("@hyperframes/core/package.json") as { version?: unknown };
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("@hyperframes/core is installed without a version HomeStudio can pin the HyperFrames CLI to.");
  return version;
}

/**
 * The one HyperFrames CLI every command HomeStudio runs goes through (`check`, `snapshot`, `lint`, `render`,
 * `transcribe`, `catalog`) and the compose agent's own launcher: `hyperframes@` and the installed core's version.
 * Not latest, which moves several times a day and shifts what `check` accepts.
 */
export const HYPERFRAMES_CLI = `hyperframes@${installedCoreVersion()}`;

/** What a compose session types to run that CLI: its allow rules and its prompts both name this, so a rule always matches the command it was told to run. */
export const HYPERFRAMES_NPX = `${process.execPath} ${hyperframesBin()}`;

/**
 * The ffmpeg, ffprobe and browser HyperFrames is to use, by its own variables: the engine's own ffmpeg, and the Chrome or Edge
 * on this computer. Without them it looks on the PATH only, and downloads a Chrome of its own. What the engine didn't find is left out, so HyperFrames
 * looks for itself; a variable already set in the engine's environment wins.
 *
 * A browser of the computer's own takes plain screenshots: HyperFrames' fast capture leans on an unfinished Chrome feature
 * (`drawElementImage`) that changes between versions, and Chrome 159 already refuses how HyperFrames asks for it.
 */
export function hyperframesTools(env: NodeJS.ProcessEnv = process.env, media = hostMedia(), browser = browserToUse(env)?.file ?? null): Record<string, string> {
  const set = { HYPERFRAMES_FFMPEG_PATH: media.ffmpeg, HYPERFRAMES_FFPROBE_PATH: media.ffprobe, HYPERFRAMES_BROWSER_PATH: browser };
  const tools = Object.fromEntries(Object.entries(set).flatMap(([name, found]) => (env[name] ? [[name, env[name]]] : found && path.isAbsolute(found) ? [[name, found]] : []))) as Record<string, string>;
  return browser && tools.HYPERFRAMES_BROWSER_PATH === browser ? { PRODUCER_EXPERIMENTAL_FAST_CAPTURE: "false", ...tools } : tools;
}

/** The environment every HyperFrames CLI process starts with: the programs it runs (`hyperframesTools`), and the CLI's own usage reporting is off (`HYPERFRAMES_NO_TELEMETRY`, and the common `DO_NOT_TRACK`). Every place that starts the CLI passes this. */
export const hyperframesEnv = (): NodeJS.ProcessEnv => ({ ...process.env, ...hyperframesTools(), HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1" });

/**
 * Every outside host the engine and the screens can contact, and why. The Setup page lists these; a test
 * fails when a source file names a host that is not here. Loopback and XML namespaces are not addresses.
 */
export const OUTSIDE_ADDRESSES: Record<string, string> = {
  "www.youtube.com": "YouTube: publishing and reading a channel's videos",
  "www.googleapis.com": "YouTube's API",
  "oauth2.googleapis.com": "Google sign-in for YouTube",
  "accounts.google.com": "Google sign-in for YouTube",
  "fonts.googleapis.com": "A font the app does not ship (the common ones come with it), only while online",
  "cdn.jsdelivr.net": "Only a hand-written composition may name it; the app ships the animation library itself",
  "huggingface.co": "Speech, laugh and framing models, downloaded once",
  "github.com": "Speaker models, downloaded once",
  "storage.googleapis.com": "A small Chrome that draws the videos, downloaded once and only when no Chrome or Edge on this computer can",
  "claude.com": "Claude",
  "developers.openai.com": "Codex: only the link Setup shows for installing it",
  "api.github.com": "GitHub releases: only when you tick the version notice in Settings",
};

const CHECK_TIMEOUT_MS = 5 * 60_000;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/**
 * `hyperframes check` of a composition's folder: lint, runtime, layout, motion and contrast. Passed,
 * or the lines that say what's wrong, for a compose session to fix.
 */
export function hyperframesCheck(folder: string): Promise<{ passed: boolean; findings: string }> {
  return new Promise((resolve) => {
    runCli(["check"], { cwd: folder, timeout: CHECK_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, env: hyperframesEnv() }, (error, stdout, stderr) => {
      const text = `${stdout}\n${stderr}`.replace(ANSI, "");
      const passed = !error && /Check passed/.test(text);
      const findings = text
        .split("\n")
        .filter((line) => /✗|error|warning|Try |source /i.test(line) && !/0 errors, 0 warnings/.test(line))
        .join("\n")
        .trim();
      resolve({ passed, findings: passed ? "" : findings || text.trim().slice(-2000) });
    });
  });
}

/**
 * `hyperframes snapshot` of a project folder at given seconds, into `out`: one PNG per moment and a
 * contact sheet. Answers the files written, or throws with the CLI's last lines.
 */
export function hyperframesSnapshot(folder: string, at: number[], out: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const args = ["snapshot", "--at", at.join(","), "--no-end", "-o", out];
    runCli(args, { cwd: folder, timeout: CHECK_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, env: hyperframesEnv() }, (error, stdout, stderr) => {
      const text = `${stdout}\n${stderr}`.replace(ANSI, "");
      if (error) return reject(new Error(text.trim().split("\n").slice(-6).join("\n") || error.message));
      resolve([...text.matchAll(/(\S+\.(?:png|jpg))\s*$/gm)].map((m) => m[1]!));
    });
  });
}

/** One thing `hyperframes lint` found: its rule, how bad, what it says and where. */
export interface LintFinding {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  file?: string;
  line?: number;
  fixHint?: string;
}

/** `hyperframes lint --json` of a project folder: static rules only, about a second. Throws when the CLI doesn't answer. */
export function hyperframesLint(folder: string): Promise<LintFinding[]> {
  return new Promise((resolve, reject) => {
    runCli(["lint", "--json"], { cwd: folder, timeout: CHECK_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, env: hyperframesEnv() }, (error, stdout, stderr) => {
      try {
        const text = stdout.replace(ANSI, "");
        const parsed = JSON.parse(text.slice(text.indexOf("{"))) as { findings?: LintFinding[] };
        resolve(parsed.findings ?? []);
      } catch {
        reject(new Error(`hyperframes lint didn't answer: ${`${stderr}\n${error?.message ?? ""}`.trim().split("\n").slice(-4).join("\n")}`));
      }
    });
  });
}

/** Lint findings in words, one a line: `error video_missing_muted (line 14): <video id="bad"> … Fix: …`. */
export const lintWords = (findings: LintFinding[]): string =>
  findings.map((f) => `${f.severity} ${f.code}${f.line ? ` (line ${f.line})` : ""}: ${f.message}${f.fixHint ? ` Fix: ${f.fixHint}` : ""}`).join("\n");
