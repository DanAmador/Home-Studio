import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { runtimeScript } from "@homestudio/runtime/bundle";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hyperframesTools } from "../src/compositions/check";
import { loadOrCreateConfig, userConfigDir } from "../src/config";
import { installedBrowser } from "../src/media/where";
import { isPackaged, programFile, programRoot } from "../src/program-root";
import { stopTree } from "../src/processes";
import { browserNeverRan, browserToUse, refuseBrowser, wakeBrowser } from "../src/render-browser";

/** HomeStudio run from one program folder (765): the app bundled to `main.mjs`, its files beside it, and no source tree. */

const repo = path.resolve(import.meta.dirname, "../../..");
const packages = path.join(repo, "packages");
/** The adapter the download leaves out. */
const LEFT_OUT = ["@homestudio/adapter-browser"];

const dirs: string[] = [];
const tmp = async (name: string) => {
  const dir = await mkdtemp(path.join(tmpdir(), `homestudio-${name}-`));
  dirs.push(dir);
  return dir;
};
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))));

/** A program folder: the bundle, the npm packages the engine names (tsx is not one), and each piece at its packaged place. */
async function programFolder(): Promise<string> {
  const home = await tmp("program");
  await build({
    entryPoints: [path.join(packages, "app/src/main.ts")],
    outfile: path.join(home, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "error",
    plugins: [
      {
        name: "npm-packages-stay-outside",
        setup: (b) =>
          b.onResolve({ filter: /^[^.]/ }, (a) => {
            if (a.kind === "entry-point" || path.isAbsolute(a.path)) return undefined;
            return a.path.startsWith("@homestudio/") && !LEFT_OUT.includes(a.path) ? undefined : { path: a.path, external: true };
          }),
      },
    ],
  });
  const { dependencies } = JSON.parse(await readFile(path.join(packages, "engine/package.json"), "utf8")) as { dependencies: Record<string, string> };
  for (const name of Object.keys(dependencies).filter((n) => !n.startsWith("@homestudio/"))) {
    const at = path.join(home, "node_modules", name);
    await mkdir(path.dirname(at), { recursive: true });
    await symlink(path.join(packages, "engine/node_modules", name), at, "junction");
  }
  const env = { HOMESTUDIO_HOME: home };
  await cp(path.join(packages, "prep-modules"), programFile("prepModules", env), { recursive: true, filter: (from) => path.basename(from) !== "node_modules" });
  for (const id of ["comedian", "editor"]) await cp(path.join(packages, "engine/configurations", id), path.join(programFile("configurations", env), id), { recursive: true });
  await cp(path.join(repo, "docs/guide"), programFile("guide", env), { recursive: true });
  await cp(path.join(packages, "engine/src/compositions/never-captioned.txt"), programFile("neverCaptioned", env));
  await mkdir(path.dirname(programFile("cues", env)), { recursive: true });
  await writeFile(programFile("cues", env), await runtimeScript());
  await mkdir(programFile("ui", env));
  await writeFile(path.join(programFile("ui", env), "index.html"), "<title>The packaged screens</title>");
  await writeFile(path.join(home, "package.json"), JSON.stringify({ name: "homestudio", version: "7.6.5", type: "module" }));
  return home;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

describe("the program folder", () => {
  let home: string;
  beforeAll(async () => void (home = await programFolder()), 60_000);

  it.each([
    ["HOMESTUDIO_HOME, started from another folder", true],
    ["the bundle's own folder, with no setting", false],
  ])("starts from %s and finds its files there", async (_how, named) => {
    const elsewhere = await tmp("elsewhere");
    const port = await freePort();
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: elsewhere, USERPROFILE: elsewhere, APPDATA: path.join(elsewhere, "AppData", "Roaming"), XDG_CONFIG_HOME: path.join(elsewhere, ".config"), HOMESTUDIO_STORE: path.join(elsewhere, "store"), HOMESTUDIO_CACHE: path.join(elsewhere, "cache"), HOMESTUDIO_PORT: String(port), HOMESTUDIO_NO_OPEN: "1" };
    for (const name of ["HOMESTUDIO_HOME", "HOMESTUDIO_RELEASE", "HOMESTUDIO_CONFIGURATION", "npm_lifecycle_event"]) delete env[name];
    if (named) env.HOMESTUDIO_HOME = home;
    const child: ChildProcess = spawn(process.execPath, [path.join(home, "main.mjs")], { cwd: elsewhere, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const ended = new Promise((resolve) => child.once("exit", resolve));
    let said = "";
    for (const out of [child.stdout!, child.stderr!]) out.on("data", (b: Buffer) => (said += b.toString()));
    const url = `http://127.0.0.1:${port}`;
    /** Asks until it is answered as `ok` says, or the program ends. */
    const ask = async (route: string, init: RequestInit = {}, ok = (r: Response) => r.ok): Promise<Response> => {
      for (const end = Date.now() + 40_000; Date.now() < end && child.exitCode === null; await new Promise((r) => setTimeout(r, 100))) {
        const answer = await fetch(url + route, init).catch(() => null);
        if (answer && ok(answer)) return answer;
      }
      throw new Error(`${route} was not answered (exit ${child.exitCode}):\n${said}`);
    };
    try {
      // A first start opens Setup on the port until it is told to go on; Setup answers any address with its page.
      await ask("/api/setup/continue", { method: "POST" });
      const version = await ask("/api/version", {}, (r) => r.ok && /json/.test(r.headers.get("content-type") ?? ""));
      expect(await version.json()).toMatchObject({ version: "7.6.5" });
      expect(await (await ask("/api/configuration")).json()).toMatchObject({ id: "editor" });
      expect(await (await ask("/")).text()).toContain("The packaged screens");
      expect(await (await ask("/guide/install")).text()).toContain("Install");
      expect(existsSync(path.join(userConfigDir(env), "homestudio.config.json"))).toBe(true);
      expect(existsSync(path.join(home, "homestudio.config.json"))).toBe(false);
      // A new composition carries the cue runtime the folder ships, built by nobody here.
      const made = await fetch(`${url}/api/compositions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "from-a-folder", shots: [], width: 320, height: 180 }) });
      expect(made.status, await made.clone().text()).toBeLessThan(300);
      const files = await readdir(path.join(elsewhere, "store"), { recursive: true });
      const cues = files.find((f) => path.basename(f) === "homestudio-cues.js");
      expect(cues, files.join("\n")).toBeDefined();
      expect(await readFile(path.join(elsewhere, "store", cues!), "utf8")).toBe(await readFile(path.join(home, "runtime/homestudio-cues.js"), "utf8"));
    } finally {
      stopTree(child, { group: true, signal: "SIGTERM" });
      await ended;
      await rm(path.join(home, "homestudio.config.json"), { force: true });
    }
  }, 90_000);

  it("writes a first start's settings in the user's config folder, as the editor's", async () => {
    const elsewhere = await tmp("cwd");
    const env = { HOME: elsewhere, USERPROFILE: elsewhere, APPDATA: path.join(elsewhere, "AppData", "Roaming"), XDG_CONFIG_HOME: path.join(elsewhere, ".config"), HOMESTUDIO_HOME: home, HOMESTUDIO_STORE: path.join(elsewhere, "store") };
    const { config, file } = await loadOrCreateConfig(env, elsewhere);
    expect(file).toBe(path.join(userConfigDir(env), "homestudio.config.json"));
    expect(existsSync(path.join(home, "homestudio.config.json"))).toBe(false);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ configuration: "editor" });
    expect(config.uiDist).toBe(path.join(home, "ui"));
  });

  it("loads .env keys from the user's config folder when packaged (770)", async () => {
    const elsewhere = await tmp("env-home");
    const customStore = path.join(elsewhere, "store-from-dotenv");
    const port = await freePort();
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: elsewhere, USERPROFILE: elsewhere, APPDATA: path.join(elsewhere, "AppData", "Roaming"), XDG_CONFIG_HOME: path.join(elsewhere, ".config"), HOMESTUDIO_HOME: home, HOMESTUDIO_CACHE: path.join(elsewhere, "cache"), HOMESTUDIO_PORT: String(port), HOMESTUDIO_NO_OPEN: "1" };
    for (const name of ["HOMESTUDIO_STORE", "HOMESTUDIO_RELEASE", "HOMESTUDIO_CONFIGURATION", "npm_lifecycle_event"]) delete env[name];
    const cfgDir = userConfigDir(env);
    await mkdir(cfgDir, { recursive: true });
    await writeFile(path.join(cfgDir, ".env"), `HOMESTUDIO_STORE=${customStore}\n`);
    const child: ChildProcess = spawn(process.execPath, [path.join(home, "main.mjs")], { cwd: elsewhere, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const ended = new Promise((resolve) => child.once("exit", resolve));
    let said = "";
    for (const out of [child.stdout!, child.stderr!]) out.on("data", (b: Buffer) => (said += b.toString()));
    const url = `http://127.0.0.1:${port}`;
    try {
      let ready = false;
      for (const end = Date.now() + 40_000; Date.now() < end && child.exitCode === null; await new Promise((r) => setTimeout(r, 100))) {
        const res = await fetch(`${url}/api/setup/continue`, { method: "POST" }).catch(() => null);
        if (res?.ok) {
          ready = true;
          break;
        }
      }
      expect(ready, said).toBe(true);
      expect(existsSync(customStore)).toBe(true);
    } finally {
      stopTree(child, { group: true, signal: "SIGTERM" });
      await ended;
    }
  }, 60_000);
});

describe("where the program's files are", () => {
  it("is the source tree from source, each piece in its place", () => {
    expect(programRoot({})).toBe(repo);
    expect(isPackaged({})).toBe(false);
    for (const piece of ["prepModules", "configurations", "guide", "cues", "three", "neverCaptioned", "workComments"] as const) expect(existsSync(programFile(piece, {})), piece).toBe(true);
  });
});

describe("what HyperFrames is told to use", () => {
  const bare = { ffmpeg: "ffmpeg", ffprobe: "ffprobe", from: "missing" } as const;
  it("is the engine's own ffmpeg and the browser on this computer, unless a setting names another", () => {
    const media = { ffmpeg: path.resolve("/a/ffmpeg"), ffprobe: path.resolve("/a/ffprobe"), from: "bundled" } as const;
    const chrome = path.resolve("/a/chrome");
    expect(hyperframesTools({}, media, chrome)).toEqual({ HYPERFRAMES_FFMPEG_PATH: media.ffmpeg, HYPERFRAMES_FFPROBE_PATH: media.ffprobe, HYPERFRAMES_BROWSER_PATH: chrome, PRODUCER_EXPERIMENTAL_FAST_CAPTURE: "false" });
    expect(hyperframesTools({ HYPERFRAMES_BROWSER_PATH: "/my/chrome" }, media, chrome)).toEqual({ HYPERFRAMES_FFMPEG_PATH: media.ffmpeg, HYPERFRAMES_FFPROBE_PATH: media.ffprobe, HYPERFRAMES_BROWSER_PATH: "/my/chrome" });
    // Nothing found: HyperFrames looks for itself.
    expect(hyperframesTools({}, bare, null)).toEqual({});
  });

  it("finds Chrome first, Edge on Windows without it, and says when there is neither", () => {
    const windows = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
    const chrome = "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const having = (...files: string[]) => (file: string) => files.includes(file);
    expect(installedBrowser(windows, "win32", having(edge, chrome))).toEqual({ name: "Google Chrome", file: chrome });
    expect(installedBrowser(windows, "win32", having(edge))).toEqual({ name: "Microsoft Edge", file: edge });
    expect(installedBrowser(windows, "win32", having())).toBeNull();
    const mac = "/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    expect(installedBrowser({ HOME: "/Users/me" }, "darwin", having(mac))?.file).toBe(mac);
  });

  it("names no browser from source, where HyperFrames keeps the Chrome it was tested with", () => {
    expect(browserToUse({})).toBeNull();
    expect(refuseBrowser({})).toBe(false);
  });

  it.skipIf(process.platform === "linux")("leaves a browser that won't start alone, so HyperFrames downloads its own", async () => {
    const root = await tmp("browser");
    const file = path.join(root, process.platform === "win32" ? "Google/Chrome/Application/chrome.exe" : "Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    const env = { HOMESTUDIO_HOME: root, HOME: root, ProgramFiles: root };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "not a program", { mode: 0o644 });
    expect(browserToUse(env)?.file).toBe(file);
    await wakeBrowser(env);
    expect(browserToUse(env)).toBeNull();
  });

  it("tells a browser that never ran from a composition that is wrong", () => {
    expect(browserNeverRan("✗  Chrome cannot start\n Failed to run")).toBe(true);
    expect(browserNeverRan("Error: Failed to launch the browser process!")).toBe(true);
    expect(browserNeverRan("Composition has no timeline")).toBe(false);
  });
});
