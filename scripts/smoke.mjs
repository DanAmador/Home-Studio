// Proves a download (`pnpm package`) needs nothing but itself: unpacks it as a friend would, starts it from its launcher with
// an empty home folder and only the system's own programs on the PATH, passes Setup, opens the page in this machine's
// Chrome, finds the editor's three project kinds, renders 5 seconds with it and looks at the video. Leaves nothing behind.
//   node scripts/smoke.mjs [the zip]      (this machine's newest in dist/, when left out)
//   --twice                               unpacks a second fresh program folder and verifies it keeps the config and skips Setup
//   --picture page.png                    keeps a picture of the page it opened
//   --no-browser                          (Windows) hides Chrome and Edge from it: it must download its own, once
//   --keep                                leaves the temp folder, to look into a failure
// Of packages it uses only what is inside the zip: it runs from a bare PATH too, without this checkout's node_modules.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";

const run = promisify(execFile);
const windows = process.platform === "win32";
const exe = windows ? ".exe" : "";
const platform = `${process.platform}-${process.arch}`;
const SECONDS = 5;
const SIZE = { width: 1280, height: 720 };
/** The card's colour: a frame of any other is a render Chrome didn't draw. */
const COLOUR = [24, 160, 88];
const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const PATH = windows ? system32 : "/usr/bin:/bin";
/** What a download opens as, and the project kinds New project offers in it, in order. */
const EDITOR = { id: "editor", kinds: ["blank", "trailer", "show"] };
/** What a program leaves in a home folder when it goes and fetches what the download, or this machine, already has. */
const FETCHED = [".cache/hyperframes", ".cache/puppeteer", ".npm"];
/** What HyperFrames (0.10.58) writes itself in `.cache/hyperframes`, fetching nothing: its locks, compiled code and edit history. Anything else there was fetched. */
const HYPERFRAMES_OWN = ["locks", "node-compile-cache", "history"];

const { values: asked, positionals } = parseArgs({ allowPositionals: true, options: { picture: { type: "string" }, keep: { type: "boolean" }, twice: { type: "boolean" }, "no-browser": { type: "boolean" } } });
const started = Date.now();
const say = (line) => console.log(`smoke: ${((Date.now() - started) / 1000).toFixed(0).padStart(3)} s  ${line}`);
const fail = (line) => {
  throw new Error(line);
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function newestZip() {
  const dist = path.resolve(import.meta.dirname, "../dist");
  const ending = `${windows ? "-win-" : "-mac-"}${process.arch}.zip`;
  const names = existsSync(dist) ? (await readdir(dist)).filter((name) => name.endsWith(ending)) : [];
  const zips = await Promise.all(names.map(async (name) => ({ file: path.join(dist, name), at: (await stat(path.join(dist, name))).mtimeMs })));
  return zips.sort((a, b) => b.at - a.at)[0]?.file ?? fail(`dist/ holds no HomeStudio zip for this machine (…${ending}). Make one with \`pnpm package\`.`);
}

const freePort = () =>
  new Promise((done, failed) => {
    const server = createServer().once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

/** The friend's machine: an empty home, the system's programs, nothing of this one's settings. */
function bareEnv(home, temp, port) {
  const env = { PATH, HOMESTUDIO_PORT: String(port), HOMESTUDIO_NO_OPEN: "1" };
  if (!windows) return { ...env, HOME: home, TMPDIR: temp, LANG: "en_US.UTF-8" };
  const local = path.join(home, "AppData", "Local");
  // What Windows itself tells every program.
  const own = Object.fromEntries(["SystemDrive", "windir", "ProgramData", "ALLUSERSPROFILE", "PUBLIC", "OS", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  return { ...env, ...own, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: path.join(home, "AppData", "Roaming"), TEMP: temp, TMP: temp, SystemRoot: path.dirname(system32), ComSpec: path.join(system32, "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD", ...(asked["no-browser"] ? {} : programFolders()) };
}

/** Where Windows keeps its programs, which every Windows machine says: how HomeStudio finds Chrome and Edge. */
const programFolders = () => Object.fromEntries(["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));

/** This machine's Chrome, to look at the page with. */
function machineChrome() {
  const places = windows ? Object.values(programFolders()).map((root) => path.join(root, "Google/Chrome/Application/chrome.exe")) : ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return places.find((file) => existsSync(file)) ?? fail("this machine has no Chrome to open the page with.");
}

/** Starts the launcher as a double click does; its output is kept for a failure. */
function launch(folder, env) {
  const options = { cwd: path.dirname(folder), env, stdio: ["ignore", "pipe", "pipe"] };
  // `call` and the outer quotes: cmd.exe drops the first and last quote of what follows /c.
  const child = windows
    ? spawn(env.ComSpec, ["/d", "/s", "/c", `"call "${path.join(folder, "HomeStudio.cmd")}""`], { ...options, windowsVerbatimArguments: true })
    : spawn(path.join(folder, "HomeStudio.command"), [], { ...options, detached: true });
  const app = { child, log: "", ended: null };
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => (app.log += text));
  child.on("error", (error) => (app.ended = error.message));
  child.on("exit", (code, signal) => (app.ended ??= `it ended (${signal ?? code})`));
  return app;
}

/** Ends what this script started, and all it started in turn. */
async function stop({ child, ended }) {
  if (ended || !child.pid) return;
  const gone = new Promise((done) => child.once("exit", done));
  if (windows) await run(path.join(system32, "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"]).catch(() => {});
  else {
    const signal = (name) => {
      try {
        process.kill(-child.pid, name);
      } catch {
        // The whole group has ended.
      }
    };
    signal("SIGTERM");
    await Promise.race([gone, wait(10_000)]);
    signal("SIGKILL");
  }
  await Promise.race([gone, wait(10_000)]);
}

/** Asks until `get` answers something, the app ends, or the time is up. */
async function until(what, seconds, app, get) {
  const end = Date.now() + seconds * 1000;
  let last = "";
  while (Date.now() < end) {
    if (app.ended) fail(`HomeStudio stopped while waiting for ${what}: ${app.ended}`);
    try {
      const got = await get();
      if (got) return got;
    } catch (error) {
      if (error.final) throw error;
      last = ` (${error.cause?.code ?? error.message})`;
    }
    await wait(500);
  }
  return fail(`no ${what} after ${seconds} seconds${last}`);
}

async function ask(base, method, url, body) {
  const answer = await fetch(base + url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) });
  const text = await answer.text();
  if (!answer.ok) fail(`${method} ${url} answered ${answer.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

/** Opens the page in this machine's Chrome, through the puppeteer-core the download renders with; answers the words on it. */
async function openPage(folder, chrome, url) {
  const module = createRequire(path.join(folder, "package.json"))("puppeteer-core");
  const browser = await (module.default ?? module).launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1440, height: 900 }, timeout: 120_000 });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
    const words = () => document.getElementById("root")?.innerText.replace(/\s+/g, " ").trim() ?? "";
    // The sample project comes from the engine: seeing it proves the page and the engine talk.
    await page.waitForFunction(() => document.getElementById("root")?.innerText.includes("sample-project"), { timeout: 60_000 }).catch(async () => fail(`the page never showed the sample project: "${(await page.evaluate(words)).slice(0, 300)}" ${errors.join("; ")}`));
    const drawn = await page.evaluate(words);
    await page.evaluate(() => [...document.querySelectorAll("button")].find((button) => button.innerText.trim() === "New project")?.click());
    await page.waitForSelector("input[name=kind]", { timeout: 30_000 }).catch(() => fail("New project never asked which kind."));
    const kinds = await page.$$eval("input[name=kind]", (inputs) => inputs.map((input) => input.value));
    if (kinds.join() !== EDITOR.kinds.join()) fail(`New project offers ${kinds.join(", ")}, not ${EDITOR.kinds.join(", ")}.`);
    if (errors.length) fail(`the page threw: ${errors.join("; ")}`);
    if (asked.picture) await page.screenshot({ path: path.resolve(asked.picture) });
    return drawn;
  } finally {
    await browser.close();
  }
}

const card = `<template id="smoke">
  <style>#smoke-root { position: absolute; inset: 0; background: rgb(${COLOUR.join(", ")}); }</style>
  <div id="smoke-root" data-composition-id="smoke" data-width="${SIZE.width}" data-height="${SIZE.height}"></div>
  <script>window.__timelines["smoke"] = gsap.timeline({ paused: true });</script>
</template>
`;

function userConfigFile(home) {
  return windows
    ? path.join(home, "AppData", "Roaming", "HomeStudio", "homestudio.config.json")
    : path.join(home, "Library", "Application Support", "HomeStudio", "homestudio.config.json");
}

async function unpackZip(zip, into) {
  await mkdir(into, { recursive: true });
  if (windows) await run(path.join(system32, "tar.exe"), ["-xf", zip, "-C", into]);
  else await run("/usr/bin/ditto", ["-x", "-k", zip, into]);
  const name = (await readdir(into)).find((entry) => entry.startsWith("HomeStudio-")) ?? fail("the zip holds no HomeStudio folder.");
  return path.join(into, name);
}

async function main() {
  if (!["darwin-arm64", "win32-x64"].includes(platform)) fail(`there is no download for ${platform}.`);
  const zip = path.resolve(positionals[0] ?? (await newestZip()));
  if (!existsSync(zip)) fail(`${zip} isn't there.`);
  // A space in the path: a friend's folders have them.
  const work = path.join(await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-smoke-"))), "My Downloads");
  const home = path.join(work, "home");
  const temp = path.join(work, "temp");
  let app = null;
  try {
    for (const dir of [home, temp]) await mkdir(dir, { recursive: true });
    say(`unpacking ${path.basename(zip)}`);
    const folder = await unpackZip(zip, path.join(work, "first"));
    const { version } = JSON.parse(await readFile(path.join(folder, "package.json"), "utf8"));

    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = bareEnv(home, temp, port);
    app = launch(folder, env);

    const setup = await until("Setup", 120, app, () => ask(base, "GET", "/api/setup"));
    const ffmpeg = setup.programs.find((program) => program.id === "ffmpeg");
    if (!ffmpeg?.ok || (ffmpeg.detail !== "Included with HomeStudio" && !ffmpeg.detail.startsWith(folder))) fail(`Setup found another ffmpeg than the download's: ${ffmpeg?.detail}`);
    say(`Setup is up, with the download's own ffmpeg`);
    await ask(base, "POST", "/api/setup/continue", { updateNotice: true });
    const answered = await until("the studio after Setup", 120, app, () => ask(base, "GET", "/api/version"));
    if (answered.version !== version) fail(`/api/version answers ${answered.version}, the folder is ${version}.`);
    const configFile = userConfigFile(home);
    if (!existsSync(configFile)) fail(`expected config in user config folder: ${configFile}`);
    if (existsSync(path.join(folder, "homestudio.config.json"))) fail(`config was written inside the program folder: ${folder}`);
    const savedConfig = JSON.parse(await readFile(configFile, "utf8"));
    if (savedConfig.updateNotice !== true) fail(`expected updateNotice: true in ${configFile}, got ${JSON.stringify(savedConfig.updateNotice)}`);
    say(`past Setup, version ${answered.version}, config saved in user config folder`);

    const { models } = await ask(base, "GET", "/api/models");
    if (!models.length || models.some((model) => model.here)) fail(`the studio should offer its models, none of them here yet: ${JSON.stringify(models)}`);
    say(`the studio offers its ${models.length} models`);

    const configuration = await ask(base, "GET", "/api/configuration");
    if (configuration.id !== EDITOR.id || configuration.projectKinds.join() !== EDITOR.kinds.join()) fail(`it runs the configuration ${configuration.id} with ${configuration.projectKinds.join(", ")}, not ${EDITOR.id} with ${EDITOR.kinds.join(", ")}.`);
    const drawn = await openPage(folder, machineChrome(), `${base}/`);
    say(`the page opens: "${drawn.slice(0, 80)}"`);
    say(`it is the editor, and New project offers ${EDITOR.kinds.join(", ")}`);

    await ask(base, "POST", "/api/compositions", { name: "smoke", shots: [], ...SIZE });
    await ask(base, "POST", "/api/compositions/smoke/authored", { slot: "smoke", html: card, seconds: SECONDS });
    const jobs = await ask(base, "POST", "/api/renders", { composition: "smoke" });
    say("rendering");
    const record = await until("render", 600, app, async () => {
      const job = await ask(base, "GET", "/api/jobs").then(({ lanes, ended }) => [...lanes.renders, ...ended].find((one) => one.id === jobs[0].id));
      if (job && ["failed", "cancelled"].includes(job.state)) throw Object.assign(new Error(`the render ${job.state}: ${job.error}`), { final: true });
      return (await ask(base, "GET", "/api/renders?composition=smoke")).find((one) => one.file);
    });
    const url = `/api/renders/${["smoke", record.format, record.id].filter(Boolean).map(encodeURIComponent).join("/")}/render.mp4`;
    const video = path.join(temp, "render.mp4");
    const answer = await fetch(base + url);
    if (!answer.ok) fail(`${url} answered ${answer.status}`);
    await writeFile(video, Buffer.from(await answer.arrayBuffer()));

    const tool = (id) => path.join(folder, "vendor/ffmpeg", platform, id + exe);
    const probe = JSON.parse((await run(tool("ffprobe"), ["-v", "error", "-show_format", "-show_streams", "-of", "json", video], { env })).stdout);
    const picture = probe.streams.find((stream) => stream.codec_type === "video") ?? fail("the render has no picture.");
    const seconds = Number(probe.format.duration);
    if (Math.abs(seconds - SECONDS) > 0.2) fail(`the render is ${seconds} s long, not ${SECONDS}.`);
    if (picture.width !== SIZE.width || picture.height !== SIZE.height) fail(`the render is ${picture.width}x${picture.height}, not ${SIZE.width}x${SIZE.height}.`);
    const { stdout: pixel } = await run(tool("ffmpeg"), ["-v", "error", "-ss", "2", "-i", video, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { env, encoding: "buffer" });
    if (pixel.length !== 3 || COLOUR.some((value, i) => Math.abs(value - pixel[i]) > 12)) fail(`the picture is the colour ${[...pixel]}, not ${COLOUR}: Chrome didn't draw the card.`);
    say(`rendered ${seconds.toFixed(2)} s, ${picture.width}x${picture.height} ${picture.codec_name}, the right picture`);

    const browser = setup.programs.find((program) => program.id === "browser") ?? fail("Setup says nothing of a browser.");
    if (browser.ok === Boolean(asked["no-browser"])) fail(`Setup is wrong about the browser: ${browser.detail}`);
    say(`Setup said of the browser: ${browser.detail}`);
    const own = path.join(home, ".cache/hyperframes/chrome");
    if (asked["no-browser"]) {
      if (!existsSync(own)) fail("it rendered with no browser to be found and none downloaded.");
      await rm(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      say("it downloaded its own Chrome and rendered with it");
    }
    const inFetched = async (dir) => (existsSync(path.join(home, dir)) ? (await readdir(path.join(home, dir))).map((name) => `${dir}/${name}`) : []);
    const kept = HYPERFRAMES_OWN.map((name) => `.cache/hyperframes/${name}`);
    const fetched = asked["no-browser"] ? [] : (await Promise.all(FETCHED.map(inFetched))).flat().filter((name) => !kept.includes(name));
    if (fetched.length) fail(`the download went and fetched something: ${fetched.join(", ")} in the home folder.`);
    if (!asked["no-browser"]) say(`nothing was fetched into the home folder (${(await readdir(home)).join(", ") || "empty"})`);

    if (asked.twice) {
      const firstConfigRaw = await readFile(configFile, "utf8");
      await stop(app);
      app = null;
      await rm(path.join(work, "first"), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      say(`unpacking ${path.basename(zip)} into a fresh second folder`);
      const folder2 = await unpackZip(zip, path.join(work, "second"));
      const port2 = await freePort();
      const base2 = `http://127.0.0.1:${port2}`;
      const env2 = bareEnv(home, temp, port2);
      app = launch(folder2, env2);
      const second = await until("the studio on second start (skipping Setup)", 120, app, async () => {
        const res = await fetch(`${base2}/api/version`);
        const type = res.headers.get("content-type") ?? "";
        if (res.ok && /text\/html/i.test(type)) {
          throw Object.assign(new Error("second start opened Setup instead of skipping it"), { final: true });
        }
        if (!res.ok || !/json/i.test(type)) return null;
        return await res.json();
      });
      if (second.version !== version) fail(`second start /api/version answers ${second.version}, expected ${version}.`);
      if (second.updateNotice !== true) fail(`second start lost updateNotice: ${JSON.stringify(second.updateNotice)}`);
      if (existsSync(path.join(folder2, "homestudio.config.json"))) fail(`second start wrote a config inside ${folder2}`);
      const secondConfigRaw = await readFile(configFile, "utf8");
      if (secondConfigRaw !== firstConfigRaw) fail(`second start changed ${configFile}`);
      say(`second unzip skipped Setup and kept the single config in ${configFile}`);
    }
  } catch (error) {
    if (app?.log) console.error(`HomeStudio said:\n${app.log.slice(-4000)}`);
    throw error;
  } finally {
    if (app) await stop(app);
    if (asked.keep) say(`kept ${work}`);
    else await rm(path.dirname(work), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

main().then(
  () => say("passed"),
  (error) => {
    console.error(`smoke: FAILED: ${error.message}`);
    process.exit(1);
  },
);
