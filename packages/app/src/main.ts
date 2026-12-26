import { existsSync } from "node:fs";
import path from "node:path";
import { caffeinate, ConfigError, createEngine, StoreBusy, StoreError, type Config } from "@homestudio/engine";
import { openLog, logProblem, timedPart } from "../../engine/src/server";
import { loadOrCreateConfig, userConfigDir } from "../../engine/src/config";
import { startProgram } from "../../engine/src/processes";
import { isPackaged, programRoot } from "../../engine/src/program-root";
import { builtInAdapters } from "./adapters";
import { isEntry } from "./is-entry";
import { createSetupServer } from "./setup-page";

/** First start: the Setup page on the engine's port, until "Open HomeStudio" hands the port to the engine. */
async function setup(config: Config, start: () => Promise<void>) {
  const server = createSetupServer(config, start);
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(config.port, config.host, resolve));
  const page = `http://${config.host}:${config.port}/`;
  console.log(`First start: Setup is at ${page}`);
  if (!process.env.HOMESTUDIO_NO_OPEN) {
    const [cmd, args] = process.platform === "darwin" ? ["open", [page]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", page]] : ["xdg-open", [page]];
    try {
      startProgram(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    } catch {
      // Opening the browser is best-effort; the URL is printed above.
    }
  }
}

/** A start that can't go on, in words for a person: what is wrong and what to do, never a stack. */
function plainStop(error: unknown, config?: Config): boolean {
  if (error instanceof ConfigError || error instanceof StoreBusy || error instanceof StoreError) {
    console.error(error.message);
    return true;
  }
  if ((error as { code?: string })?.code === "EADDRINUSE") {
    console.error(`HomeStudio can't start: port ${config?.port ?? "(its port)"} is already in use, most likely by another HomeStudio that is still open. Close it, or set another "port" in homestudio.config.json.`);
    return true;
  }
  return false;
}

/** Signals that trigger a clean shutdown: Ctrl+C, a stop, and on Windows closing the console window (SIGHUP) or Ctrl+Break (SIGBREAK). */
export function shutdownSignals(platform: NodeJS.Platform = process.platform): NodeJS.Signals[] {
  return ["SIGINT", "SIGTERM", "SIGHUP", ...(platform === "win32" ? (["SIGBREAK"] as const) : [])];
}

/** Registers clean shutdown on every stop signal so each closes the engine once and exits. Returns an uninstall callback. */
export function installShutdown(
  close: () => Promise<void>,
  o: {
    target?: Pick<NodeJS.Process, "on" | "off">;
    exit?: (code: number) => void;
    platform?: NodeJS.Platform;
  } = {},
): () => void {
  const target = o.target ?? process;
  const exit = o.exit ?? ((code) => process.exit(code));
  const signals = shutdownSignals(o.platform);
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void close().then(() => exit(0), () => exit(1));
  };
  for (const signal of signals) target.on(signal, shutdown);
  return () => {
    for (const signal of signals) target.off(signal, shutdown);
  };
}

async function runEngine(config: Config) {
  // The config's prep (its module folders, its order per capability, which steps yield) is this machine's.
  const log = openLog(config.store, () => Object.values(config.agent?.env ?? {}));
  // The page is served first and the rest follows behind it (856).
  const engine = await timedPart(log, "parts", async () => createEngine({ startLater: true, config, adapters: await builtInAdapters(), keepAwake: process.platform === "darwin" ? caffeinate() : undefined, prep: config.prep }));
  try {
    await engine.app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await engine.close().catch(() => undefined); // lets go of the store
    throw error;
  }
  log.write("info", `start: page served ${Math.round(performance.now())} ms after the program began`);
  console.log(`HomeStudio engine on http://${config.host}:${config.port}`);
  for (const p of config.producers) console.log(`  producer ${p.id}: ${p.shotsDir}`);
  if (config.uiDist) console.log("  serving the built UI at /");

  // Ctrl+C, a stop, and on Windows closing the console window (SIGHUP, with a few seconds before Windows ends
  // the process) or Ctrl+Break (SIGBREAK): each lets go of the store and the producers once (764).
  installShutdown(() => engine.close());
  try {
    await engine.start();
  } catch (error) {
    await engine.close().catch(() => undefined);
    throw error;
  }
}

async function boot() {
  // The secrets beside the config (`.env.example` says which): an account's keys don't belong in
  // homestudio.config.json, which is the shape of the studio. Read once, so a change needs a restart.
  // Packaged, they live in the user's config folder beside homestudio.config.json so replacing the program folder keeps them (770).
  const envDirs = [
    ...(process.env.HOMESTUDIO_CONFIG ? [path.dirname(path.resolve(process.env.HOMESTUDIO_CONFIG))] : []),
    ...(isPackaged() ? [userConfigDir()] : []),
    process.cwd(),
    programRoot(),
  ];
  for (const dir of envDirs) {
    const file = path.join(dir, ".env");
    if (existsSync(file)) {
      process.loadEnvFile(file);
      break;
    }
  }

  let started: Config | undefined;
  const crash = (what: string) => (error: unknown) => {
    logProblem(what, error, true);
    console.error(`HomeStudio hit an unexpected error and stopped. A note is in ${path.join(started?.store ?? "the store", "logs")}; Copy diagnostics in Settings, or send that folder.`);
    process.exit(1);
  };
  process.on("uncaughtException", crash("uncaught exception"));
  process.on("unhandledRejection", crash("unhandled rejection"));

  try {
    const loaded = performance.now();
    const { config, created } = await loadOrCreateConfig();
    started = config;
    const log = openLog(config.store, () => Object.values(started?.agent?.env ?? {}));
    log.write("info", "HomeStudio starting");
    log.write("info", `start: program ${Math.round(loaded)} ms`);
    log.write("info", `start: configuration ${Math.round(performance.now() - loaded)} ms`);
    // Setup may have written the agent to use: the engine starts with the settings as they then are.
    if (created) await setup(config, async () => runEngine((started = (await loadOrCreateConfig()).config)));
    else await runEngine(config);
  } catch (error) {
    // Said to people, without a stack: a config to fix, another engine on the store, or a store file to move aside.
    if (plainStop(error, started)) {
      if (!(error instanceof ConfigError)) logProblem("start refused", error);
      process.exit(1);
    }
    throw error;
  }
}

if (isEntry(import.meta.url)) await boot();
