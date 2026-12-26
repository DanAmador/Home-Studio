// Makes the download: one folder with HomeStudio, its Node and its ffmpeg in it, and the zip of that folder.
//   pnpm package --platform darwin-arm64|win32-x64     (this machine's, when left out)
//   pnpm package --tamper node|ffmpeg                  (spoils that download on purpose: the checksum must stop it)
// Everything fetched is named in scripts/pins.json with its sha256 and checked on every run, also when it was kept from the
// last one (dist/.downloads). The npm packages come through pnpm's lockfile, which carries their checksums. The Mac zip is
// made on a Mac (its exec bits); the Windows zip can be made on either.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs, promisify } from "node:util";

const repo = path.resolve(import.meta.dirname, "..");
const packages = path.join(repo, "packages");
const dist = path.join(repo, "dist");
const run = promisify(execFile);
const NAMES = { "darwin-arm64": "mac-arm64", "win32-x64": "win-x64" };
/** The adapters the download leaves out: neither shipped configuration lists them. */
const LEFT_OUT = ["@homestudio/adapter-unity", "@homestudio/adapter-browser"];
/** Prep modules compiled on the spot with Apple's Swift tools, which a friend's Mac doesn't have; ONNX modules do the same work. */
const SWIFT = ["audio-events-soundanalysis", "people-boxes-vision", "pose-vision", "speaking-light-asd"];

const say = (line) => console.log(`package: ${line}`);
const fail = (line) => {
  throw new Error(line);
};

const { values: asked } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== "--"), options: { platform: { type: "string" }, tamper: { type: "string" } } });
const platform = asked.platform ?? `${process.platform}-${process.arch}`;
const [os, cpu] = platform.split("-");
const exe = os === "win32" ? ".exe" : "";

async function main() {
  if (!NAMES[platform]) fail(`--platform must be one of ${Object.keys(NAMES).join(", ")}, not ${platform}.`);
  if (os === "darwin" && process.platform !== "darwin") fail("the Mac zip is made on a Mac.");
  const pins = JSON.parse(await readFile(path.join(import.meta.dirname, "pins.json"), "utf8"));
  if (asked.tamper && !pins[asked.tamper]) fail(`--tamper must be one of ${Object.keys(pins).join(", ")}, not ${asked.tamper}.`);
  const { version } = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8"));
  const name = `HomeStudio-${version}-${NAMES[platform]}`;

  // The downloads first: a wrong checksum stops here, before anything is built.
  const files = Object.entries(pins).flatMap(([tool, pin]) => (pin.files[platform] ?? fail(`pins.json has no ${tool} for ${platform}.`)).map((file) => ({ tool, ...file })));
  for (const file of files) if (!/^[0-9a-f]{64}$/.test(file.sha256 ?? "")) fail(`pins.json has no sha256 for ${file.tool} (${file.url}).`);
  const got = await Promise.allSettled(files.map(async (file) => (file.archive = await fetched(file))));
  for (const one of got) if (one.status === "rejected") throw one.reason;

  const work = await mkdtemp(path.join(tmpdir(), "homestudio-package-"));
  try {
    const out = path.join(work, name);
    await mkdir(out);
    // Every part runs to its end before the folder is cleared, whichever failed.
    const parts = await Promise.allSettled([bundle(out), cues(out), screens(out), modules(work, out), ownFiles(out, version), ...files.map((file, i) => unpack(file, path.join(work, `unpacked-${i}`), out))]);
    for (const part of parts) if (part.status === "rejected") throw part.reason;
    await checkFolder(out, parts[0].value);
    await writeZip(work, name);
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** The file's sha256, with one bit of its first byte turned when it is `spoiled`. */
async function sha256(file, spoiled = false) {
  const hash = createHash("sha256");
  let first = spoiled;
  for await (const chunk of createReadStream(file)) {
    if (first) chunk[0] ^= 1;
    first = false;
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/** One pinned download, from dist/.downloads when it is there, always checked against its sha256. */
async function fetched({ tool, url, sha256: pinned }) {
  const kept = path.join(dist, ".downloads", `${pinned.slice(0, 16)}-${path.basename(new URL(url).pathname)}`);
  if (!existsSync(kept)) {
    say(`downloading ${url}`);
    await mkdir(path.dirname(kept), { recursive: true });
    const answer = await fetch(url);
    if (!answer.ok || !answer.body) fail(`${url} answered ${answer.status}.`);
    const part = `${kept}.${process.pid}.part`;
    await pipeline(Readable.fromWeb(answer.body), createWriteStream(part));
    await rename(part, kept);
  }
  const spoiled = asked.tamper === tool;
  const got = await sha256(kept, spoiled);
  if (got !== pinned) {
    if (!spoiled) await rm(kept, { force: true });
    fail(`checksum mismatch for ${tool}: ${url}\n  pinned ${pinned}\n  got    ${got}`);
  }
  return kept;
}

/** The system's bsdtar reads and writes zip as well as tar; on Windows a GNU tar may come first on the PATH, so it is named in full. */
const tar = (...args) => run(process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar", args, { maxBuffer: 64 << 20 });

const walk = async (dir) => (await readdir(dir, { recursive: true, withFileTypes: true })).map((entry) => ({ entry, file: path.join(entry.parentPath, entry.name) }));

/** Unpacks an archive: `take` puts the files whose path ends so at their places. */
async function unpack({ archive, take, url }, at, out) {
  await mkdir(at);
  await tar("-xf", archive, "-C", at);
  const files = await walk(at);
  for (const [ending, to] of Object.entries(take)) {
    const found = files.find(({ entry, file }) => entry.isFile() && `/${path.relative(at, file).split(path.sep).join("/")}`.endsWith(`/${ending}`)) ?? fail(`${url} holds no ${ending}.`);
    await cp(found.file, path.join(out, to));
    if ([".exe", ".dll", ""].includes(path.extname(to))) await chmod(path.join(out, to), 0o755);
  }
}

const packageOf = (id) => id.split("/").slice(0, id.startsWith("@") ? 2 : 1).join("/");
const from = (name) => createRequire(path.join(packages, name, "package.json"));

/** The app and the engine as one main.mjs, npm packages left outside it. Answers the packages it asks for. */
async function bundle(out) {
  const outside = new Set();
  await from("engine")("esbuild").build({
    entryPoints: [path.join(packages, "app/src/main.ts")],
    outfile: path.join(out, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
    plugins: [
      {
        name: "npm-packages-stay-outside",
        setup: (b) =>
          b.onResolve({ filter: /^[^.]/ }, (a) => {
            if (a.kind === "entry-point" || path.isAbsolute(a.path)) return undefined;
            const left = LEFT_OUT.includes(a.path);
            if (a.path.startsWith("@homestudio/") && !left) return undefined;
            if (!left) outside.add(packageOf(a.path));
            return { path: a.path, external: true };
          }),
      },
    ],
  });
  return outside;
}

/** The scripts a composition carries (the cue runtime, and three.js for a 3D scene), made by the engine's own recipe (packages/runtime/src/bundle.ts) so the two can't differ. */
async function cues(out) {
  const built = await from("runtime")("esbuild").build({ entryPoints: [path.join(packages, "runtime/src/bundle.ts")], bundle: true, platform: "node", format: "cjs", external: ["esbuild"], write: false, logLevel: "silent" });
  const module = { exports: {} };
  new Function("module", "exports", "require", built.outputFiles[0].text)(module, module.exports, from("runtime"));
  const { runtimeScript, threeScript } = module.exports;
  const [script, three] = await Promise.all([runtimeScript(path.join(packages, "runtime/src/index.ts")), threeScript(path.join(packages, "runtime/src/three.ts"))]);
  await mkdir(path.join(out, "runtime"), { recursive: true });
  await writeFile(path.join(out, "runtime/homestudio-cues.js"), script);
  await writeFile(path.join(out, "runtime/three-gpu.js"), three);
}

/** pnpm: the one that started this script, else the PATH's. */
function pnpm(args, options) {
  const own = process.env.npm_execpath;
  if (own && /\.c?js$/.test(own)) return run(process.execPath, [own, ...args], options);
  return run("pnpm", args, { ...options, shell: process.platform === "win32" });
}

/** The built screens, without the plug-ins in this checkout (they are the owner's), built aside so packages/ui/dist stays as it is. */
async function screens(out) {
  const ui = path.join(packages, "ui");
  const vite = path.join(path.dirname(from("ui").resolve("vite/package.json")), "bin/vite.js");
  await run(process.execPath, [vite, "build", "--outDir", path.join(out, "ui"), "--emptyOutDir"], { cwd: ui, env: { ...process.env, NODE_ENV: "production", HOMESTUDIO_PLUGINS: "0" }, maxBuffer: 64 << 20 });
  await pnpm(["run", "check:ui-build", path.join(out, "ui")], { cwd: repo });
}

/** Takes every other package of this checkout out of a lockfile: a flat install lays out all it lists, the screens' packages too. */
async function onlyTheseImporters(file, keep) {
  let importers = false;
  let on = true;
  const kept = [];
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    if (/^\S/.test(line)) [importers, on] = [line === "importers:", true];
    const importer = importers && /^  (\S+):/.exec(line)?.[1].replaceAll("'", "");
    if (importer) on = keep.includes(importer);
    if (on) kept.push(line);
  }
  const left = kept.filter((line) => keep.some((name) => line === `  ${name}:` || line === `  ${name}: {}`)).length;
  if (left !== keep.length) fail(`pnpm-lock.yaml lists ${left} of the ${keep.length} packages the download needs: its layout changed.`);
  await writeFile(file, kept.join("\n"));
}

/** Has the root ask for a package too, so the flat folder's top one is the engine's version and not the one HyperFrames brings, which goes under it. */
async function rootAsksFor(stage, name, version) {
  const [lock, manifest] = [path.join(stage, "pnpm-lock.yaml"), path.join(stage, "package.json")];
  const text = await readFile(lock, "utf8");
  if (!text.includes("\n  .: {}\n")) fail("the root package.json has dependencies of its own now: add them to what rootAsksFor writes.");
  await writeFile(lock, text.replace("\n  .: {}\n", `\n  .:\n    dependencies:\n      ${name}:\n        specifier: ${version}\n        version: ${version}\n`));
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")), dependencies: { [name]: version } }));
}

/** node_modules for `platform`: the lockfile's versions, laid out flat with real files, since an unzip on Windows drops links. */
async function modules(work, out) {
  const stage = path.join(work, "stage");
  const names = ["engine", "runtime", "contract", "prep-modules", "adapter-command"];
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ...names.map((p) => `packages/${p}/package.json`)]) await cp(path.join(repo, file), path.join(stage, file));
  await onlyTheseImporters(path.join(stage, "pnpm-lock.yaml"), [".", ...names.map((p) => `packages/${p}`)]);
  await rootAsksFor(stage, "esbuild", JSON.parse(await readFile(path.join(packages, "engine/package.json"), "utf8")).dependencies.esbuild);
  const flat = ["--config.node-linker=hoisted", "--config.package-import-method=clone-or-copy"];
  await pnpm(["install", "--frozen-lockfile", "--prefer-offline", "--prod", "--ignore-scripts", ...flat, `--os=${os}`, `--cpu=${cpu}`], { cwd: stage, maxBuffer: 64 << 20, env: { ...process.env, CI: "1" } });
  for (const p of names) {
    const dir = path.join(stage, "packages", p, "node_modules");
    const own = existsSync(dir) ? (await readdir(dir)).filter((n) => n !== ".bin" && n !== "@homestudio") : [];
    if (own.length) fail(`packages/${p} needs its own version of ${own.join(", ")}, and one flat node_modules can't hold two. Bring the versions together.`);
  }
  const all = path.join(stage, "node_modules");
  for (const gone of [".bin", ".modules.yaml", ".pnpm", ".pnpm-workspace-state-v1.json", "@homestudio"]) await rm(path.join(all, gone), { recursive: true, force: true });
  // onnxruntime carries every system's binaries.
  const onnx = path.join(all, "onnxruntime-node/bin/napi-v6");
  for (const system of await readdir(onnx)) if (system !== os) await rm(path.join(onnx, system), { recursive: true });
  for (const arch of await readdir(path.join(onnx, os))) if (arch !== cpu) await rm(path.join(onnx, os, arch), { recursive: true });
  for (const { entry, file } of await walk(all)) if (entry.isFile() && /\.(map|d\.[cm]?ts)$/.test(entry.name)) await rm(file);
  // Each package's own .bin folder holds only shims.
  for (const { entry, file } of await walk(all)) if (entry.isDirectory() && entry.name === ".bin") await rm(file, { recursive: true, force: true });
  // Its tests carry a file named with a snowman, which crashes Windows' tar as it zips.
  await rm(path.join(all, "@fastify/send/test"), { recursive: true, force: true });
  await rename(all, path.join(out, "node_modules"));
}

/** HomeStudio's own files, each where packages/engine/src/program-root.ts looks for it in a program folder. */
async function ownFiles(out, version) {
  const copy = (file, to, filter) => cp(path.join(repo, file), path.join(out, to), { recursive: true, filter });
  const prep = path.join(packages, "prep-modules");
  await copy("packages/prep-modules", "prep-modules", (file) => !["node_modules", ...SWIFT].includes(path.relative(prep, file).split(path.sep)[0]));
  // who-said reads its samples with this one file of a Swift module.
  await copy("packages/prep-modules/speaking-light-asd/speaking.mjs", "prep-modules/speaking-light-asd/speaking.mjs");
  for (const id of ["editor", "comedian"]) await copy(`packages/engine/configurations/${id}`, `configurations/${id}`);
  await copy("packages/engine/configurations/parts", "configurations/parts");
  await copy("packages/engine/src/compositions/never-captioned.txt", "never-captioned.txt");
  await copy("docs/guide", "docs/guide");
  for (const file of [".claude/commands/work-comments.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "CHANGELOG.md"]) await copy(file, file);
  await writeFile(path.join(out, "package.json"), `${JSON.stringify({ name: "homestudio", version, private: true, type: "module", license: "MIT" }, null, 2)}\n`);
  await copy("scripts/licences/GPL-3.0.txt", `vendor/ffmpeg/${platform}/LICENSE.txt`);
  const launcher = os === "win32" ? "HomeStudio.cmd" : "HomeStudio.command";
  const text = await readFile(path.join(import.meta.dirname, "launchers", launcher), "utf8");
  // cmd.exe can lose its place in a batch file with bare line feeds.
  await writeFile(path.join(out, launcher), os === "win32" ? text.replace(/\r?\n/g, "\r\n") : text, { mode: 0o755 });
}

/** What would only show on a friend's machine: a link, a package nothing brought. */
async function checkFolder(out, imports) {
  const all = await walk(out);
  const links = all.filter(({ entry }) => entry.isSymbolicLink());
  if (links.length) fail(`the folder holds links, which an unzip on Windows drops: ${links.slice(0, 5).map(({ file }) => path.relative(out, file)).join(", ")}`);
  const odd = all.filter(({ entry }) => /[^\x20-\x7e]/.test(entry.name));
  if (odd.length) fail(`the folder holds names outside plain ASCII, which crash Windows' tar as it zips: ${odd.slice(0, 5).map(({ file }) => path.relative(out, file)).join(", ")}`);
  const needed = new Set([...imports, "onnxruntime-node", "sherpa-onnx-node", "hyperframes", "gsap"]);
  const missing = [...needed].filter((id) => !id.startsWith("node:") && !builtinModules.includes(id) && !existsSync(path.join(out, "node_modules", id, "package.json")));
  if (missing.length) fail(`the program asks for packages the folder lacks: ${missing.join(", ")}`);
  for (const file of [`runtime/node${exe}`, `vendor/ffmpeg/${platform}/ffmpeg${exe}`, `vendor/ffmpeg/${platform}/ffprobe${exe}`]) if (!existsSync(path.join(out, file))) fail(`the folder lacks ${file}.`);
  say(`${all.filter(({ entry }) => entry.isFile()).length} files, no links`);
}

async function writeZip(work, name) {
  const zip = path.join(dist, `${name}.zip`);
  const part = path.join(work, `${name}.zip`);
  if (os === "darwin") await run("/usr/bin/ditto", ["-c", "-k", "--norsrc", "--noextattr", "--noqtn", "--keepParent", path.join(work, name), part]);
  else await tar("--format", "zip", "-cf", part, "-C", work, name);
  await mkdir(dist, { recursive: true });
  await cp(part, zip);
  const sums = path.join(dist, "SHA256SUMS.txt");
  const others = existsSync(sums) ? (await readFile(sums, "utf8")).split("\n").filter((line) => line && !line.endsWith(`  ${name}.zip`)) : [];
  await writeFile(sums, `${[...others, `${await sha256(zip)}  ${name}.zip`].join("\n")}\n`);
  say(`${path.relative(repo, zip)}, ${((await lstat(zip)).size / 1e6).toFixed(0)} MB`);
}

main().catch((error) => {
  console.error(`package: ${error.message}`);
  for (const text of [error.stdout, error.stderr]) if (text) console.error(String(text).slice(-3000));
  process.exit(1);
});
