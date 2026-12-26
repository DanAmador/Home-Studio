import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { cp, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { activeConfiguration, ConfigurationError, firstStartConfiguration, inspectConfigurationBundle, loadConfiguration, offersAdapter, unpackConfigurationBundle, type Configuration } from "./configuration";
import { ACCOUNT_ENV, defaultAgent, kindOf, modelsOf } from "./agent/scan";
import { findMedia, type MediaTools } from "./media/where";
import { isPackaged, programFile, programRoot } from "./program-root";
import { replaceFile } from "./replace-file";
import { seedSample } from "./sample-project";
import { Store } from "./store";

export interface ResolvedProducer {
  id: string;
  name: string;
  /** Absolute path of the producer's project; for a website with no folder of its own, its folder in the store (`sites/<id>`). */
  path: string;
  /** The key of the adapter that films it, as registered with the engine (`unity`, or one a shell adds). */
  adapter: string;
  /** Absolute path of the folder its shots are read from, in place. */
  shotsDir: string;
  /** Its producer module's entry file, absolute, if it names one (`"module": "video/homestudio/index.ts"`). */
  module: string | null;
  /** The config entry's other keys, for its adapter to read (a web producer's app URL, say). */
  settings: Record<string, unknown>;
  /** Its recipes and shots live in HomeStudio's store (`sites/<id>/`): a website registered by its URL alone. */
  stored?: boolean;
  /** Its own look in the studio, from its own folder (HomeStudio#94); null for HomeStudio's. */
  theme?: ProducerTheme | null;
  /** The brand kit new compositions in its projects start with (618); null when it names none. */
  brand?: string | null;
}

/**
 * A producer's look while it's open in the studio: a CSS file setting HomeStudio's variables (its
 * colours, radius and fonts), the files it names beside it (fonts), a logo for the header, and the
 * colour scheme the CSS is written for. Every file is in the CSS's folder, inside the producer's.
 */
export interface ProducerTheme {
  /** The CSS file, absolute. The engine serves its folder, read-only. */
  css: string;
  /** The logo, absolute, in the CSS's folder; null when it has none. */
  logo: string | null;
  scheme: "light" | "dark";
}

/** The `theme` entry of a producer at `root`, or null when it has none. */
function resolveTheme(raw: unknown, root: string, where: string): ProducerTheme | null {
  if (raw === undefined || raw === null) return null;
  const t = raw as Record<string, unknown>;
  const fail = (why: string) => new ConfigError(`${where}.theme ${why}`);
  if (typeof t !== "object" || Array.isArray(t)) throw fail('must be { "css": "<its CSS file>", "logo"?, "scheme"? }.');
  if (typeof t.css !== "string" || t.css.trim() === "" || !t.css.endsWith(".css")) throw fail("must name its CSS file, relative to the producer's path.");
  const inside = (folder: string, file: string) => !path.isAbsolute(path.relative(folder, file)) && !path.relative(folder, file).startsWith("..");
  const css = path.resolve(root, t.css);
  if (path.isAbsolute(t.css) || !inside(root, css)) throw fail("must stay inside the producer's folder.");
  let logo: string | null = null;
  if (t.logo !== undefined) {
    if (typeof t.logo !== "string" || t.logo.trim() === "" || path.isAbsolute(t.logo)) throw fail("logo must name a file relative to the producer's path.");
    logo = path.resolve(root, t.logo);
    if (!inside(path.dirname(css), logo)) throw fail("logo must sit in its CSS's folder, which is what the studio is served.");
  }
  if (t.scheme !== undefined && t.scheme !== "light" && t.scheme !== "dark") throw fail('scheme must be "light" or "dark".');
  return { css, logo, scheme: t.scheme === "light" ? "light" : "dark" };
}

/** A website's folder in the store, where its recipes and shots live when it has no folder of its own. */
export const siteFolder = (store: string, id: string) => path.join(store, "sites", id);
/** Where a stored website's recipe modules are, in its folder. */
export const SITE_RECIPES = "recipes/*.recipe.ts";

/**
 * A producer with no path of its own: a website whose recipes and shots live in the store. Its
 * shots are in `shots/` and its recipes in `recipes/` of its folder there, unless it says otherwise.
 */
export function storedProducer(store: string, entry: { id: string; name?: string; adapter: string; [key: string]: unknown }): ResolvedProducer {
  const { id, name, adapter, shotsDir, brand, path: _path, module: _module, ...settings } = entry;
  const folder = siteFolder(store, id);
  return {
    id,
    name: typeof name === "string" ? name : id,
    path: folder,
    adapter,
    shotsDir: path.resolve(folder, typeof shotsDir === "string" ? shotsDir : "shots"),
    module: null,
    settings: { recipes: SITE_RECIPES, ...settings },
    stored: true,
    brand: typeof brand === "string" && brand.trim() ? brand.trim() : null,
  };
}

/** The local agent CLI that answers agent jobs (HomeStudio#37): Claude Code's, Codex's or Antigravity's, told by its file's name (777). */
export interface AgentConfig {
  /** The CLI's path, `~` resolved. Never the shell's `claude`, which may be an alias. */
  command: string;
  /** Added to the engine's own environment for each session (`CLAUDE_CONFIG_DIR` or `CODEX_HOME` picks the account), `~` resolved. */
  env: Record<string, string>;
  model: string;
  /** How long one turn of a session may run before it is stopped. */
  timeoutMs: number;
  /**
   * Plugins loaded into the sessions that edit a composition, for their skills: an installed plugin's id
   * (`hyperframes@hyperframes`, found where the agent's account keeps its plugins, so an update follows) or
   * a plugin's folder, `~` resolved.
   */
  plugins: string[];
}

/**
 * The `prep` entry (HomeStudio map prep-recipes, #153): how this machine preps library recordings. Each key is the owner's
 * per machine, so it lives in homestudio.config.json, not the store.
 */
export interface PrepConfig {
  /** Folders of prep modules beside the repo's own `packages/prep-modules`, absolute (`~` resolved, else from the config's folder). */
  moduleFolders: string[];
  /** Capability to module ids: the owner's order of modules for it on this machine. */
  prefer: Record<string, string[]>;
  /** Which steps wait while a render or a film runs: `heavy` (the default), `all` or `none`. */
  yield?: "heavy" | "all" | "none";
}

export const AGENT_TIMEOUT_MS = 10 * 60_000;

export interface Config {
  host: "127.0.0.1";
  port: number;
  /** The folder holding homestudio.config.json. */
  root: string;
  /** That file, when the settings came from one: where a chosen agent is written (777). */
  file?: string;
  /**
   * What the engine keeps only to go faster, made again when it's gone (thumbnails, prep's sound and proxies, models, temp
   * files): the config's `cacheDir`, else `$HOMESTUDIO_CACHE`, else the system's cache folder (`systemCacheDir`), never the
   * program's folder or the store (696).
   */
  cacheDir: string;
  /** The ffmpeg every media call runs (`findMedia`: the setting, the bundle, the PATH). */
  ffmpeg: string;
  /** The ffprobe beside it, else the PATH's. */
  ffprobe: string;
  /** Where that ffmpeg came from. */
  ffmpegFrom: MediaTools["from"];
  /** The built UI, if there is one; the engine serves it. */
  uiDist: string | null;
  producers: ResolvedProducer[];
  /** Absolute path of HomeStudio's store: experiments, review flags, the queue. Outside every repo. */
  store: string;
  /** The CLI agent jobs run on; null when the config names none, and agent jobs are refused. */
  agent: AgentConfig | null;
  /** How this machine preps library recordings: no folders and no order of its own when the config says nothing. */
  prep: PrepConfig;
  /** The configuration the app started from (643): which parts are offered. Left out, Everything. */
  configuration?: Configuration;
  /** Whether Settings checks GitHub's latest release for a newer version (770); asked once on Setup. */
  updateNotice?: boolean;
}

const ID = /^[a-z0-9][a-z0-9-]*$/;

export class ConfigError extends Error {}

/** homestudio.config.json, found from $HOMESTUDIO_CONFIG, the user's config folder when packaged (770), or by walking up from `cwd`. */
export async function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Promise<Config> {
  const file = env.HOMESTUDIO_CONFIG ?? (isPackaged(env) ? path.join(userConfigDir(env), "homestudio.config.json") : findUp("homestudio.config.json", cwd));
  if (!file || !existsSync(file)) {
    throw new ConfigError(
      "No homestudio.config.json found. Copy homestudio.config.example.json to homestudio.config.json and point it at a producer.",
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`${file} is not valid JSON: ${(error as Error).message}`);
  }
  return { ...resolveConfig(raw, path.dirname(file), env), file };
}

/** The settings a first start writes: no producer, no agent command (one is looked for on the PATH), the store left to the configuration (636). */
export const DEFAULT_CONFIG = { port: 4710, producers: [], agent: {} } as const;

/** What lies beside a folder (648): a configuration's own folder, or a bundle still to unpack. */
type Beside = { folder: string } | { bundle: unknown };

const isConfiguration = (folder: string) => existsSync(path.join(folder, "configuration.json"));

function besideOf(root: string): Beside | undefined {
  const sub = path.join(root, "configuration");
  if (isConfiguration(sub)) return { folder: sub };
  if (isConfiguration(root)) return { folder: root };
  if (!existsSync(root) || !statSync(root).isDirectory()) return undefined;
  const bundles = readdirSync(root).filter((n) => n.endsWith(".homestudio-configuration.json")).sort();
  return bundles.length === 1 ? { bundle: JSON.parse(readFileSync(path.join(root, bundles[0]!), "utf8")) as unknown } : undefined;
}

/** The bundle's folder in `root`. One unpacked before is kept as it is: the user's own workflows, presets and preps are saved in it (770). */
function unpackBeside(root: string, bundle: unknown): string {
  const { summary, riskySteps } = inspectConfigurationBundle(bundle);
  const folder = path.join(root, summary.id);
  return isConfiguration(folder) ? folder : unpackConfigurationBundle(root, bundle, riskySteps.length === 0).folder;
}

/**
 * A configuration placed beside the app folder (648): `<root>/configuration/configuration.json`,
 * `<root>/configuration.json`, or a single `*.homestudio-configuration.json` bundle file unpacked beside it.
 */
export function findBesideConfiguration(root: string): string | undefined {
  const beside = besideOf(root);
  return beside && ("folder" in beside ? beside.folder : unpackBeside(root, beside.bundle));
}

const CONFIGURATION_SUBDIRS = ["workflows", "steps", "presets", "run-presets", "preps", "brand-kits"];

/**
 * The configuration placed in the program folder, copied (or unpacked) into the user's config folder, so the settings never point into
 * a program folder an update deletes (770). A copy already there is kept: it holds what the user saved since.
 */
async function copyBesideConfiguration(program: string, userFolder: string): Promise<string | undefined> {
  const beside = besideOf(program);
  if (!beside) return undefined;
  if ("bundle" in beside) return unpackBeside(userFolder, beside.bundle);
  const dest = path.join(userFolder, "configuration");
  if (isConfiguration(dest)) return dest;
  // Lying loose in the program folder, only its own parts are copied, not the program.
  const parts = beside.folder === program ? CONFIGURATION_SUBDIRS.filter((dir) => existsSync(path.join(program, dir))) : readdirSync(beside.folder).filter((name) => name !== "configuration.json");
  // configuration.json goes last: a copy cut off midway is not taken for a whole one, and the next start finishes it.
  for (const name of [...parts, "configuration.json"]) await cp(path.join(beside.folder, name), path.join(dest, name), { recursive: true, force: false });
  return dest;
}

/** Changes one key of the settings file and keeps the rest, its permissions, and a link to it (770, 777). */
export async function saveSetting(file: string, key: string, value: unknown): Promise<void> {
  const real = await realpath(file);
  const raw = JSON.parse(await readFile(real, "utf8")) as Record<string, unknown>;
  const staged = `${real}.${process.pid}.tmp`;
  await writeFile(staged, `${JSON.stringify({ ...raw, [key]: value }, null, 2)}\n`, { mode: (await stat(real)).mode });
  await replaceFile(staged, real);
}

/**
 * The settings file for this machine, written with the defaults when there is none (and the store's folder made), so a clean machine
 * starts instead of quitting. `created` says it was just written: the app opens Setup then.
 */
export async function loadOrCreateConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Promise<{ config: Config; created: boolean; file: string }> {
  const packaged = isPackaged(env);
  // `pnpm start` runs from packages/app: a first start writes the file at the repo's root (beside pnpm-workspace.yaml);
  // packaged, it lives in the user's config folder so replacing the program folder keeps settings across updates (770).
  const found = env.HOMESTUDIO_CONFIG ?? (packaged ? path.join(userConfigDir(env), "homestudio.config.json") : findUp("homestudio.config.json", cwd));
  const file = found ?? path.join(workspaceRoot(cwd) ?? path.resolve(cwd), "homestudio.config.json");
  const created = !existsSync(file);
  if (created) {
    await mkdir(path.dirname(file), { recursive: true });
    const configRoot = path.dirname(file);
    const beside = env.HOMESTUDIO_CONFIGURATION
      ? undefined
      : packaged
        ? (await copyBesideConfiguration(programRoot(env), configRoot)) ?? findBesideConfiguration(configRoot)
        : findBesideConfiguration(configRoot);
    const rel = beside ? path.relative(configRoot, beside) : "";
    const cfgRef = !beside ? (env.HOMESTUDIO_CONFIGURATION ? undefined : firstStartConfiguration(env)) : !rel ? "." : rel.startsWith(".") || path.isAbsolute(rel) ? rel : `./${rel}`;
    const initial = cfgRef ? { ...DEFAULT_CONFIG, configuration: cfgRef } : DEFAULT_CONFIG;
    await writeFile(file, `${JSON.stringify(initial, null, 2)}\n`, { flag: "wx" });
  }
  const config = await loadConfig({ ...env, HOMESTUDIO_CONFIG: file }, cwd);
  if (created) {
    const store = new Store(config.store);
    await store.ensure();
    await seedSample(store, config.configuration ?? activeConfiguration());
  }
  return { config, created, file };
}

export function resolveConfig(raw: unknown, root: string, env: NodeJS.ProcessEnv = {}): Config {
  const o = (raw ?? {}) as Record<string, unknown>;
  const port = Number(env.HOMESTUDIO_PORT ?? o.port ?? 4710);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`port must be 1-65535, got ${String(o.port)}`);
  }
  // A first start has no producer yet: an empty studio is a valid one.
  if (!Array.isArray(o.producers)) {
    throw new ConfigError("producers must be a list of producers (it may be empty).");
  }
  // The configuration (643, 648): `configuration` in the settings, HOMESTUDIO_CONFIGURATION, or a configuration placed beside the app folder. A producer whose adapter it
  // doesn't list is not listed; it stays in the settings file for a configuration that does.
  const named = env.HOMESTUDIO_CONFIGURATION ?? o.configuration ?? findBesideConfiguration(root);
  if (named !== undefined && typeof named !== "string") throw new ConfigError('configuration must name a configuration: "everything", "editor", "comedian", one a plug-in brings, or a folder.');
  let configuration: Configuration;
  try {
    configuration = loadConfiguration(typeof named === "string" ? (isHome(named) ? home(named) : named) : undefined, root, env);
  } catch (error) {
    if (error instanceof ConfigurationError) throw new ConfigError(error.message);
    throw error;
  }
  // The store (636): the setting names it when someone sets it on purpose; else the configuration's own folder in Documents, so each
  // configuration opens on its own work; else the one the app always had.
  const rawStore = env.HOMESTUDIO_STORE ?? o.store ?? (configuration.store ? path.join("~", "Documents", configuration.store) : "~/HomeStudio");
  if (typeof rawStore !== "string" || rawStore.trim() === "") throw new ConfigError("store must be a folder's path.");
  const store = isHome(rawStore) ? home(rawStore) : path.resolve(root, rawStore);
  // Models and temp files go in the system's cache folder (696), out of the program's folder and the store, so neither fills with what
  // can be made again; `cacheDir` in the config, or HOMESTUDIO_CACHE, moves them.
  if (o.cacheDir !== undefined && (typeof o.cacheDir !== "string" || o.cacheDir.trim() === "")) throw new ConfigError("cacheDir must be a folder's path.");
  const rawCache = typeof o.cacheDir === "string" ? o.cacheDir : env.HOMESTUDIO_CACHE?.trim() ? env.HOMESTUDIO_CACHE : null;
  const cacheDir = rawCache !== null ? (isHome(rawCache) ? home(rawCache) : path.resolve(root, rawCache)) : systemCacheDir(store, env);
  const seen = new Set<string>();
  const producers = o.producers.map((entry, i): ResolvedProducer => {
    const p = (entry ?? {}) as Record<string, unknown>;
    const where = `producers[${i}]`;
    if (typeof p.id !== "string" || !ID.test(p.id)) {
      throw new ConfigError(`${where}.id must be lowercase letters, digits and dashes.`);
    }
    if (seen.has(p.id)) throw new ConfigError(`${where}.id "${p.id}" is used twice.`);
    seen.add(p.id);
    if (typeof p.adapter !== "string" || !ID.test(p.adapter)) {
      throw new ConfigError(`${where}.adapter must name the adapter that films it, such as "browser".`);
    }
    // A website may leave its path out: it lives in the store.
    if (p.path === undefined) return storedProducer(store, { ...p, id: p.id, adapter: p.adapter });
    if (typeof p.path !== "string" || !path.isAbsolute(p.path)) {
      throw new ConfigError(`${where}.path must be an absolute path, or left out for a website whose recipes and shots live in the store.`);
    }
    const shotsDir = path.resolve(p.path, typeof p.shotsDir === "string" ? p.shotsDir : "video/shots");
    if (p.module !== undefined && (typeof p.module !== "string" || p.module.trim() === "")) {
      throw new ConfigError(`${where}.module must name its producer module's file, relative to its path.`);
    }
    if (p.brand !== undefined && (typeof p.brand !== "string" || p.brand.trim() === "")) {
      throw new ConfigError(`${where}.brand must name a brand kit.`);
    }
    const theme = resolveTheme(p.theme, path.resolve(p.path), where);
    const { id: _id, name: _name, path: _path, adapter: _adapter, shotsDir: _shotsDir, module: _module, theme: _theme, brand: _brand, ...settings } = p;
    return {
      id: p.id,
      name: typeof p.name === "string" ? p.name : p.id,
      path: path.resolve(p.path),
      adapter: p.adapter,
      shotsDir,
      module: typeof p.module === "string" ? path.resolve(p.path, p.module) : null,
      settings,
      stored: false,
      theme,
      brand: typeof p.brand === "string" ? p.brand.trim() : null,
    };
  });
  if (o.updateNotice !== undefined && typeof o.updateNotice !== "boolean") {
    throw new ConfigError("updateNotice must be true or false.");
  }
  // The built screens beside the settings file first (the end-to-end suite builds its own there), else the program's.
  const uiDist = [path.resolve(root, "packages/ui/dist"), programFile("ui", env)].find((dir) => existsSync(path.join(dir, "index.html"))) ?? null;
  return {
    host: "127.0.0.1",
    port,
    root,
    cacheDir,
    ...(({ ffmpeg, ffprobe, from }) => ({ ffmpeg, ffprobe, ffmpegFrom: from }))(findMedia(programRoot(env), env)),
    uiDist,
    producers: producers.filter((p) => offersAdapter(configuration, p.adapter)),
    configuration,
    ...(typeof o.updateNotice === "boolean" ? { updateNotice: o.updateNotice } : {}),
    store,
    agent: resolveAgent(o.agent, env),
    prep: resolvePrep(o.prep, root),
  };
}

/**
 * HomeStudio's folder in the user's config folder (770): `~/Library/Application Support/HomeStudio` on a Mac,
 * `%APPDATA%\HomeStudio` on Windows, `$XDG_CONFIG_HOME/HomeStudio` (else `~/.config/HomeStudio`) elsewhere.
 * Packaged installs keep `homestudio.config.json` and `.env` here so replacing the program folder keeps settings and keys.
 */
export function userConfigDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const userHome = (key: "HOME" | "USERPROFILE") => {
    const value = env[key]?.trim();
    return value && path.isAbsolute(value) ? value : homedir();
  };
  const base =
    platform === "darwin"
      ? path.join(userHome("HOME"), "Library", "Application Support")
      : platform === "win32"
        ? env.APPDATA && path.isAbsolute(env.APPDATA) ? env.APPDATA : path.join(userHome("USERPROFILE"), "AppData", "Roaming")
        : env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(userHome("HOME"), ".config");
  return path.join(base, "HomeStudio");
}

/**
 * HomeStudio's folder in the system's cache folder for one store (696): `~/Library/Caches` on a Mac, `%LOCALAPPDATA%` on
 * Windows, `$XDG_CACHE_HOME` (else `~/.cache`) elsewhere; one folder per store, named for it, so two stores never share a
 * recording's prep files.
 */
export function systemCacheDir(store: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(store);
  const tag = createHash("sha256").update(resolved).digest("hex").slice(0, 8);
  return path.join(systemCacheRoot(env, platform), `${path.basename(resolved) || "store"}-${tag}`);
}

/** HomeStudio's folder in the system's cache folder: every store's cache is in it, and the models they share. */
export function systemCacheRoot(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const base =
    platform === "darwin"
      ? path.join(homedir(), "Library", "Caches")
      : platform === "win32"
        ? env.LOCALAPPDATA && path.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : path.join(homedir(), "AppData", "Local")
        : env.XDG_CACHE_HOME && path.isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : path.join(homedir(), ".cache");
  return path.join(base, "HomeStudio");
}

/**
 * The one folder of model files, handed to every module (a request's `models`). Every HomeStudio on this computer shares it,
 * whichever release or store: a model is downloaded once. A cache put elsewhere (`cacheDir`, HOMESTUDIO_CACHE) keeps its own.
 */
export const modelsDir = (cacheDir: string, env: NodeJS.ProcessEnv = process.env): string =>
  path.join(path.dirname(path.resolve(cacheDir)) === systemCacheRoot(env) ? systemCacheRoot(env) : cacheDir, "models");

/** Where a cache was before 696, which the engine moves out of on start: the store's `.cache` and the program folder's `.homestudio/cache`. */
export const oldCacheDirs = (config: Pick<Config, "store" | "root" | "cacheDir">): string[] =>
  [path.join(config.store, ".cache"), path.join(config.root, ".homestudio", "cache")].filter((dir) => path.resolve(dir) !== path.resolve(config.cacheDir));

const isHome = (value: string) => value === "~" || value.startsWith("~/") || value.startsWith("~\\");

/** `~` and `~/…` in the owner's home; anything else as written. */
function home(value: string): string {
  return isHome(value) ? path.join(homedir(), value.slice(1)) : value;
}

/** The `agent` entry, or null when there is none. */
export function resolveAgent(raw: unknown, processEnv: NodeJS.ProcessEnv = process.env): AgentConfig | null {
  if (raw === undefined || raw === null) return null;
  const a = { ...(raw as Record<string, unknown>) };
  // No command set: an agent on the system path (777), else none (jobs are refused, and Setup says why).
  if (typeof a === "object" && a.command === undefined) {
    // An account named without a command says whose it is.
    const account = (a.env ?? {}) as Record<string, unknown>;
    const kind = account[ACCOUNT_ENV.claude] ? "claude" : account[ACCOUNT_ENV.codex] ? "codex" : undefined;
    const found = defaultAgent({ env: processEnv }, kind);
    if (!found) return null;
    a.command = found.command;
  }
  if (typeof a !== "object" || typeof a.command !== "string" || a.command.trim() === "") {
    throw new ConfigError('agent.command must be the agent CLI\'s path, such as "~/.local/bin/claude", "/opt/homebrew/bin/codex" or "~/.local/bin/agy".');
  }
  const env: Record<string, string> = {};
  if (a.env !== undefined) {
    if (typeof a.env !== "object" || a.env === null || Array.isArray(a.env)) throw new ConfigError("agent.env must be an object of strings.");
    for (const [name, value] of Object.entries(a.env)) {
      if (typeof value !== "string") throw new ConfigError(`agent.env.${name} must be a string.`);
      env[name] = home(value);
    }
  }
  if (a.model !== undefined && (typeof a.model !== "string" || a.model.trim() === "")) throw new ConfigError('agent.model must name a model, such as "sonnet" or "gpt-6.2-sol".');
  const timeoutMs = a.timeoutMs ?? AGENT_TIMEOUT_MS;
  if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ConfigError("agent.timeoutMs must be a positive whole number of milliseconds.");
  }
  const plugins = a.plugins ?? [];
  if (!Array.isArray(plugins) || plugins.some((p) => typeof p !== "string" || p.trim() === "")) {
    throw new ConfigError('agent.plugins must list plugins by id, such as "hyperframes@hyperframes", or by folder.');
  }
  const command = home(a.command);
  // A tier's name (haiku, sonnet, opus) is the agent's own model for it; any other name is passed on as written.
  const kind = kindOf(command);
  const models: Record<string, string> = modelsOf(kind, kind === "codex" ? env[ACCOUNT_ENV.codex] : undefined);
  const named = typeof a.model === "string" ? a.model : "sonnet";
  return { command, env, model: Object.hasOwn(models, named) ? models[named]! : named, timeoutMs, plugins: (plugins as string[]).map(home) };
}

/** The `prep` entry: its folders resolved, its order and its yield as the runner takes them. */
function resolvePrep(raw: unknown, root: string): PrepConfig {
  if (raw === undefined || raw === null) return { moduleFolders: [], prefer: {} };
  const p = raw as Record<string, unknown>;
  if (typeof p !== "object" || Array.isArray(p)) throw new ConfigError('prep must be { "moduleFolders"?, "prefer"?, "yield"? }.');
  const folders = p.moduleFolders ?? [];
  if (!Array.isArray(folders) || folders.some((f) => typeof f !== "string" || f.trim() === "")) {
    throw new ConfigError('prep.moduleFolders must list folders of prep modules, such as "~/prep-modules".');
  }
  const prefer: Record<string, string[]> = {};
  if (p.prefer !== undefined) {
    if (typeof p.prefer !== "object" || p.prefer === null || Array.isArray(p.prefer)) throw new ConfigError('prep.prefer must map a capability to module ids, such as { "people": ["people.bytetrack"] }.');
    for (const [capability, ids] of Object.entries(p.prefer)) {
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id.trim() === "")) throw new ConfigError(`prep.prefer.${capability} must list module ids.`);
      prefer[capability] = ids as string[];
    }
  }
  if (p.yield !== undefined && p.yield !== "heavy" && p.yield !== "all" && p.yield !== "none") throw new ConfigError('prep.yield must be "heavy", "all" or "none".');
  return {
    moduleFolders: (folders as string[]).map((f) => (isHome(f) ? home(f) : path.resolve(root, f))),
    prefer,
    ...(p.yield !== undefined ? { yield: p.yield } : {}),
  };
}

function workspaceRoot(from: string): string | null {
  const marker = findUp("pnpm-workspace.yaml", from);
  return marker ? path.dirname(marker) : null;
}

function findUp(name: string, from: string): string | null {
  let dir = path.resolve(from);
  for (;;) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
