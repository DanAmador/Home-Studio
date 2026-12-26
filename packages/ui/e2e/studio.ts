// A whole HomeStudio on a throwaway store: the screens built, the engine started on a temp folder with a config of its own,
// and the store given what the paths need (a recording, a project, a composition holding it, a cut of it). Nothing of the
// owner's is read or written: not ~/HomeStudio, not homestudio.config.json, not the engine on :4710.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";

const ui = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(ui, "../..");
const app = path.join(repo, "packages/app");

/** What the seed made, by the names the paths look for. */
export const SEED = {
  folder: "gig",
  file: "clip.mp4",
  project: "e2e-show",
  composition: "e2e-cut",
  title: "E2E cut",
  cut: "opener",
  words: ["Hello", "everyone", "welcome", "to", "the", "show", "tonight", "at", "the", "comedy", "club", "friends"],
} as const;

export interface Studio {
  /** The engine's address, which serves the built screens at `/` and its API at `/api`. */
  url: string;
  /** The throwaway folder: its config, its store, its log, its build. */
  root: string;
}

/**
 * The producers a plug-in brings to the suite (757): each `plugins/<id>/e2e/producers.json` is copied, with its folder, into the
 * throwaway folder's `plugins/<id>`, so a shot the suite writes there never lands in the repo. A producer's `path` is read from that
 * copy, and a command's leading `node` is this Node. No plug-in folder, no producer: the public app's suite runs on an empty studio.
 */
function pluginProducers(root: string): Record<string, unknown>[] {
  const plugins = path.join(repo, "plugins");
  if (!existsSync(plugins)) return [];
  return readdirSync(plugins).flatMap((id) => {
    const from = path.join(plugins, id, "e2e");
    if (!existsSync(path.join(from, "producers.json"))) return [];
    const into = path.join(root, "plugins", id);
    cpSync(from, into, { recursive: true, filter: (file) => !file.endsWith(".e2e.ts") });
    const entries = JSON.parse(readFileSync(path.join(into, "producers.json"), "utf8")) as Record<string, unknown>[];
    return entries.map((entry) => ({
      ...entry,
      path: path.resolve(into, typeof entry.path === "string" ? entry.path : "."),
      ...(Array.isArray(entry.command) && entry.command[0] === "node" ? { command: [process.execPath, ...entry.command.slice(1)] } : {}),
    }));
  });
}

const FAKE_CLAUDE = path.join(repo, "packages/engine/test/fake-claude.mjs");
const planOf = (root: string) => path.join(root, "fake-claude-plan.json");
const logOf = (root: string) => path.join(root, "fake-claude.log");

/** What the suite's stand-in assistant does with its next messages, one step each (the steps are in fake-claude.mjs); the last repeats. */
export function planClaude(root: string, steps: Record<string, unknown>[]): void {
  rmSync(logOf(root), { force: true });
  writeFileSync(planOf(root), JSON.stringify(steps));
}

/** The assistant of a studio: the stand-in, so nothing here asks the real Claude. The key makes it one that is signed in. */
function fakeAgent(root: string): Record<string, unknown> {
  planClaude(root, [{ output: {} }]);
  return { command: FAKE_CLAUDE, env: { FAKE_CLAUDE_PLAN: planOf(root), FAKE_CLAUDE_LOG: logOf(root), ANTHROPIC_API_KEY: "test" } };
}

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

export function run(cmd: string, args: string[], cwd: string, what: string, env: NodeJS.ProcessEnv = process.env) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`${what} failed (${r.error?.message ?? `exit ${r.status}`}):\n${(r.stderr || r.stdout || "").slice(-2000)}`);
}

/**
 * The screens as they ship: `HOMESTUDIO_E2E_DIST` names a build already made, from the repo's root (the three-system check
 * builds once and passes packages/ui/dist); without it, a fresh production build into the throwaway folder, so a stale dist is never what is tested.
 */
function buildScreens(root: string): void {
  const into = path.join(root, "packages/ui/dist");
  const made = process.env.HOMESTUDIO_E2E_DIST && path.resolve(repo, process.env.HOMESTUDIO_E2E_DIST);
  if (made) {
    if (!existsSync(path.join(made, "index.html"))) throw new Error(`HOMESTUDIO_E2E_DIST=${made} holds no index.html: build the screens first (pnpm build).`);
    cpSync(made, into, { recursive: true });
    return;
  }
  const vite = path.join(path.dirname(createRequire(path.join(ui, "package.json")).resolve("vite/package.json")), "bin/vite.js");
  // Vitest's own NODE_ENV, "test", would build React's development version, several times as slow as what ships.
  run(process.execPath, [vite, "build", "--outDir", into, "--emptyOutDir", "--logLevel", "warn"], ui, "Building the screens", { ...process.env, NODE_ENV: "production" });
}

/** The ffmpeg the engine would find (HOMESTUDIO_FFMPEG, then the PATH), which also makes the seed's recording and the hand tests' videos. */
export function ffmpeg(): string {
  const named = process.env.HOMESTUDIO_FFMPEG ?? "ffmpeg";
  const r = spawnSync(named, ["-version"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("The end-to-end suite needs ffmpeg on the PATH (or HOMESTUDIO_FFMPEG): the engine reads recordings with it, and the seed makes one.");
  return named;
}

/** Six seconds of colour bars and a tone: a recording with a picture and a sound, made here so the suite carries no media. */
function makeRecording(root: string): string {
  const file = path.join(root, SEED.file);
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file], root, "Making the seed recording");
  return file;
}

/**
 * The engine's own CLI entry (`pnpm --filter @homestudio/app start` runs the same file), as one node process with tsx loaded by
 * `--import`: no shell in between on Windows, and no second process (tsx's own CLI starts one) that a stop would leave running.
 */
function startEngine(root: string, port: number): ChildProcess {
  const tsx = pathToFileURL(createRequire(path.join(app, "package.json")).resolve("tsx")).href;
  const log = path.join(root, "engine.log");
  const child = spawn(process.execPath, ["--import", tsx, "src/main.ts"], {
    cwd: app,
    env: { ...process.env, HOMESTUDIO_CONFIG: path.join(root, "homestudio.config.json"), HOMESTUDIO_PORT: String(port), HOMESTUDIO_NO_OPEN: "1", HOMESTUDIO_STORE: path.join(root, "store"), HOMESTUDIO_CACHE: path.join(root, "cache") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out: string[] = [];
  const keep = (b: Buffer) => {
    out.push(b.toString());
    writeFileSync(log, out.join(""));
  };
  child.stdout!.on("data", keep);
  child.stderr!.on("data", keep);
  return child;
}

/**
 * Stops the engine and what it started (a render's Chromium, ffmpeg). On Mac and Linux SIGTERM runs its own shutdown, which ends
 * them; on Windows a kill ends only the one process and its children keep the temp folder's files open, so the tree is ended.
 */
function stopEngine(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  child.kill("SIGTERM");
}

async function waitForEngine(url: string, child: ChildProcess, root: string): Promise<void> {
  const end = Date.now() + 90_000;
  while (Date.now() < end) {
    if (child.exitCode !== null) break;
    const ok = await fetch(`${url}/api/producers`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  const log = existsSync(path.join(root, "engine.log")) ? readFileSync(path.join(root, "engine.log"), "utf8") : "";
  throw new Error(`The engine did not answer on ${url}${child.exitCode !== null ? ` (it stopped, exit ${child.exitCode})` : ""}:\n${log.slice(-2000)}`);
}

/** One API call, as the screens make it; a refusal stops the seed with what the engine said. */
export async function call<T>(url: string, method: string, route: string, body?: unknown, type = "application/json"): Promise<T> {
  const res = await fetch(`${url}/api/${route}`, { method, headers: body === undefined ? {} : { "content-type": type }, body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} /api/${route}: ${res.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Says the recording `<folder>/<file>` was heard, with these words from 0.3 s on, so the engine doesn't start its speech model on it. */
export function writeTranscript(root: string, recording: string, seconds: number, words: readonly string[]): void {
  const [folder, file] = recording.split("/") as [string, string];
  const metaDir = path.join(root, "store", "library", folder, ".meta");
  mkdirSync(metaDir, { recursive: true });
  writeFileSync(
    path.join(metaDir, `${file}.transcript.json`),
    JSON.stringify({
      file: recording,
      engine: "parakeet",
      model: "seed",
      seconds,
      words: words.map((text, i) => ({
        id: `w${i}`,
        text,
        start: Number((0.3 + i * 0.4).toFixed(2)),
        end: Number((0.6 + i * 0.4).toFixed(2)),
        confidence: null,
      })),
      silences: [],
      quiets: [],
      madeAt: new Date().toISOString(),
    }),
  );
}

/** The store the paths walk: a library folder with one recording, a project, a composition in it holding the recording, a cut of it. */
async function seed(url: string, root: string): Promise<void> {
  const clip = readFileSync(makeRecording(root));
  await call(url, "POST", `library/recordings?${new URLSearchParams({ folder: SEED.folder, name: SEED.file })}`, new Blob([new Uint8Array(clip)]), "video/mp4");
  writeTranscript(root, `${SEED.folder}/${SEED.file}`, 6, SEED.words);
  await call(url, "POST", "projects", { name: SEED.project });
  await call(url, "POST", "compositions", { name: SEED.composition, title: SEED.title, shots: [], width: 320, height: 180 });
  await call(url, "POST", `compositions/${SEED.composition}/recordings`, { recording: `${SEED.folder}/${SEED.file}` });
  await call(url, "PUT", `compositions/${SEED.composition}/project`, { project: SEED.project });
  await call(url, "POST", `compositions/${SEED.composition}/cuts/ranges`, { name: SEED.cut, from: 1, to: 3 });
}

interface QueuedJob {
  id: string;
  kind: "film" | "render";
}

/** Cancels every film and render still in the engine's queue and waits, up to 30 s, for both lanes to be empty. */
async function drain(url: string): Promise<void> {
  const lanes = async () => {
    const jobs = await call<{ lanes: { films: QueuedJob[]; renders: QueuedJob[] } }>(url, "GET", "jobs");
    return [...jobs.lanes.films, ...jobs.lanes.renders];
  };
  for (const job of await lanes()) {
    await call(url, "POST", job.kind === "film" ? `films/${job.id}/cancel` : `render-jobs/${job.id}/cancel`, {}).catch(() => undefined);
  }
  const end = Date.now() + 30_000;
  while ((await lanes()).length) {
    if (Date.now() > end) throw new Error("jobs still queued after 30 s");
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Another studio beside the suite's own, with nothing in its store: what a new person opens. It serves the screens `built` was
 * given, so they aren't built twice; its config names no producer.
 */
export const startEmptyStudio = (built: Pick<Studio, "root">) => startStudio({ built });

/** Starts it all; the answer's `stop` ends the engine and removes the throwaway folder (`HOMESTUDIO_E2E_KEEP=1` keeps it, to look at). */
export async function startStudio(empty?: { built: Pick<Studio, "root"> }): Promise<Studio & { stop: () => Promise<void> }> {
  const root = mkdtempSync(path.join(tmpdir(), "homestudio-e2e-"));
  let child: ChildProcess | undefined;
  let url: string | undefined;
  const stop = async () => {
    if (child && child.exitCode === null) {
      // A render the export path started may still be running: it is cancelled and the queue let empty first, so nothing the
      // engine started writes into the folder after it is removed (a render left running did, on the first try).
      if (url) await drain(url).catch((e: Error) => console.warn(`The engine's queue was not emptied before the stop: ${e.message}`));
      const ended = new Promise((r) => child!.once("exit", r));
      stopEngine(child);
      const exited = await Promise.race([ended.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 20_000))]);
      if (!exited) console.warn(`The engine (pid ${child.pid}) did not stop within 20 s.`);
    }
    if (process.env.HOMESTUDIO_E2E_KEEP) return;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch (error) {
      // A folder in the system's temp that won't go is the system's to clear, not a failed screen.
      console.warn(`The throwaway folder ${root} could not be removed: ${(error as Error).message}`);
    }
  };
  try {
    mkdirSync(path.join(root, "packages/ui"), { recursive: true });
    // The engine reads its version from the package.json beside its config, and serves packages/ui/dist from beside it too.
    cpSync(path.join(repo, "package.json"), path.join(root, "package.json"));
    writeFileSync(path.join(root, "homestudio.config.json"), `${JSON.stringify({ store: "store", producers: empty ? [] : pluginProducers(root), agent: empty ? {} : fakeAgent(root) }, null, 2)}\n`);
    if (empty) cpSync(path.join(empty.built.root, "packages/ui/dist"), path.join(root, "packages/ui/dist"), { recursive: true });
    else buildScreens(root);
    const port = await freePort();
    url = `http://127.0.0.1:${port}`;
    child = startEngine(root, port);
    await waitForEngine(url, child, root);
    if (!empty) await seed(url, root);
    return { url, root, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
