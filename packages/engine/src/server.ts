import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { shotActionsOf } from "./action-events";
import path from "node:path";
import { Readable } from "node:stream";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyPluginAsync, type FastifyReply, type FastifyRequest } from "fastify";
import type { CatalogResponse, CheckRequest, CheckResponse, DescribeResponse, Producer, ShotManifest } from "@homestudio/contract";
import type { Problem, RecordRequest } from "@homestudio/contract";
import { placedLeaves } from "@homestudio/contract/scenes";
import type { ConfigurationBundle, ConfigurationImportAnswer, ConfigurationSummary, ProducerCheckLine, ProducerCheckResult, ModelsView, ToolsView, PostFolderView, ProgramsView, SaveToFolderResult, StorageRowId, StorageView, ConversationMessage, Export, ExportsView, FilmJob, FilmJobRequest, HoldRequest, Job, JobsView, LibraryReading, ProducerSummary, RecordRun, RenderJob, RenderQuality, RenderRecord, RangeSetState, RenderRequest, Requester, ReviewRequest, ShotMarks, VerifyAllReport, VerifyAllStarted, Worker } from "@homestudio/contract/api";
import type { Adapters } from "./adapter";
import type { KeepAwake } from "./awake";
import { pluginFolders } from "./agent/claude-cli";
import { agentIdOf, noAgentReason } from "./agent/choose";
import { noPassReason } from "./agent/create-agent";
import { AGENT_NAMES, kindOf, type ScanOptions } from "./agent/scan";
import { programsOf } from "./programs";
import { CommentPasses, registerCommentPasses } from "./comment-pass";
import { ConversationError, Conversations } from "./agent/conversations";
import { determinismReport, reportMarkdown } from "./determinism";
import { AgentLane } from "./agent/lane";
import { LiveAgent } from "./agent/live";
import { registerAgent, registerAgents } from "./agent/routes";
import type { AgentSessions } from "./agent/session";
import { AGENT_TIMEOUT_MS, ConfigError, modelsDir, oldCacheDirs, type Config, type ResolvedProducer } from "./config";
import { ModelShelf } from "./models";
import { moveOldCaches, shareModels, Storage } from "./storage";
import { ContractViolation, ProducerUnavailable } from "./errors";
import { EventHub, StatusBoard, watchShots } from "./events";
import { sendFile } from "./files";
import { SHOT_SEGMENT } from "./experiments";
import { FilmQueue, FilmRequestError, KEPT_ENDED } from "./films";
import { headCommit } from "./git";
import { appVersion } from "./version";
import { guardHosts } from "./guard";
import { Holds } from "./holds";
import { MarksError, parseMarks } from "./marks";
import { shotCaseIn } from "./shot-case";
import { ASSISTANT_PATH, registerMcp, toolsView } from "./mcp";
import { Operations } from "./operations";
import { editingOf, RUN_HEADER, runHeader } from "./made-by";
import { CAPTIONS_SRC, neverCaptioned, neverCaptionedWarning } from "./compositions/captions";
import { editing } from "./compositions/edits";
import { registerStudioState } from "./studio-state";
import { mentionItem, registerMentions, resolve as resolveMentionsOf } from "./compositions/mention-routes";
import { getPostFolder, PostFolderError, saveExportsToFolder, setPostFolder } from "./post-folder";
import { ProducerFiles } from "./producer-files";
import type { ToolDeclaration } from "./operations";
import { ModuleBundles, ModuleError } from "./producer-module";
import { QueueFiles } from "./queue-files";
import { readShotDetail, readShotSummary, scanShots, shotFile, type ShotFile } from "./shots";
import { Store, StoreError } from "./store";
import { Library, split, toTrash } from "./library";
import { freeBytes, noRoom } from "./disk";
import { Catalog, type ReadCatalog } from "./catalog";
import { registerCatalog } from "./catalog-routes";
import { Stills, stillOfBlock } from "./catalog-stills";
import { FormulaApply, Formulas, registerFormulas } from "./formulas";
import { Brands } from "./brands";
import { registerFonts } from "./offline";
import { applyLook, registerLooks } from "./looks";
import { addWithCli, registerHyperframesItems, type AddItem } from "./hyperframes-items";
import { registerCutBits, retitleShorts } from "./cut-bits";
import { registerCuts } from "./compositions/cuts";
import { seedSample } from "./sample-project";
import { ProjectPicks, registerProjects } from "./compositions/projects";
import { registerLibrary } from "./library-routes";
import type { FileWindow } from "./pick-files";
import { Thumbnails } from "./thumbs";
import { sceneLanded } from "./compositions/scene-shots";
import { registerThemes, themeSummary } from "./themes";
import { RecordRunError, RecordRuns } from "./record-runs";
import { VerifyAllRuns } from "./verify-all";
import { Outdated } from "./outdated";
import { actionStatuses, reachedOf } from "./statuses";
import { recipeNamed, registerVariations } from "./variations";
import { type CarouselDeps, carouselRenderer } from "./carousel";
import { ffmpegHeadCutter, ffmpegLoudness, ffmpegShrinker, FORMAT_DIR, hyperframesRenderer, KEPT_FAILED, laneRecords, listRenders, RenderLane, RenderRequestError, type Renderer } from "./renders";
import { reveal } from "./processes";
import { listExports, readExport, shotLineages, zipEntries, type ExportSources } from "./exports";
import { zipOf } from "./zip";
import { analyserWorker, rendererWorker, workerFor } from "./workers";
import { BUILTIN_MODULES, DEFAULT_PREP, libraryBuiltins } from "./prep/builtins";
import { activeConfiguration, ConfigurationError, exportConfigurationBundle, inspectConfigurationBundle, loadConfiguration, offersAdapter, offersDestination, readConfiguration, shipped, unpackConfigurationBundle, useConfiguration } from "./configuration";
import { shippedWorkflows, workflowOf } from "./workflows/builtins";
import { PrepCatalog } from "./prep/catalog";
import { nodeRegistry, registerNodes, stampNodes } from "./workflows/nodes";
import { Conductor } from "./workflows/conductor";
import { prepWorkflows } from "./workflows/prep-workflows";
import { registerWorkflows } from "./workflows/routes";
import { PrepLane } from "./prep/lane";
import { PrepRecipes } from "./prep/recipes";
import { type PrepBuiltin, PrepRunner } from "./prep/runner";
import { registerPrep } from "./prep/routes";
import { registerLinesRoutes } from "./lines-routes";
import { registerTrackRoutes, relayEdits } from "./tracks/routes";
import { readEdits } from "./tracks/edits";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { Compositions } from "./compositions/compositions";
import { splitKey } from "./compositions/languages";
import { HYPERFRAMES_CLI, hyperframesCheck } from "./compositions/check";
import { registerCompositions } from "./compositions/routes";
import { keepOutOfLog, registerConnections, type ConnectionRouteOptions } from "./connections/routes";
import { registerNesting } from "./compositions/nesting-routes";
import { registerAlternatives } from "./compositions/alternatives-routes";
import { sherpaParakeet } from "./compositions/parakeet";
import { allModels, GERMAN_MODEL, installedCli, modelDownloads, speechTranscriber, type Transcriber, WHISPER_MODEL, whisperDtw } from "./compositions/transcript";
import { adoptLegacyModels, lendWhisper } from "./legacy-models";
import { setScratchRoot } from "./scratch";
import { moveFile } from "./replace-file";
import { programFile } from "./program-root";

const MEDIA: Record<ShotFile, string> = {
  clip: "video/mp4",
  still: "image/png",
  scene: "text/html; charset=utf-8",
  thumb: "image/png",
  data: "application/json; charset=utf-8",
  manifest: "application/json; charset=utf-8",
};

/** How long `/api/recipes` and `/api/catalog` answer from memory, so a form that asks often doesn't ask the Editor each time. */
const RECIPES_TTL_MS = 10_000;
/** How long adding a shot waits for its case to be saved before answering without it. */
const CASES_WAIT_MS = 3_000;
const CATALOG_TTL_MS = 60_000;

const ERROR_OF = { 400: "bad_request", 404: "not_found", 409: "conflict", 507: "no_room" } as const;

/** What is answered while the engine still takes up its queues (856): that it is there, and how far its start is. */
const AT_ONCE: ReadonlySet<string> = new Set(["/api/health", "/api/version", "/api/diagnostics", "/api/library-reading"]);

/** What a person is told when the engine hit something it didn't expect: no stack, no paths, no message of the failure's. */
export const GENERAL_ERROR = "Something went wrong inside HomeStudio. It has been written to the log; Copy diagnostics (in Settings) gives the details to send along.";

const LOG_MAX_BYTES = 1_000_000;
const LOG_KEPT = 3;
const SECRET_NAME = /key|token|secret|password|passwd|auth|credential|cookie/i;

/** `text` with every secret it could hold taken out: the values of secret-named environment variables, `name=value` pairs, bearer tokens, key-shaped strings and OAuth codes in a URL. */
export function redact(text: string, extra: Iterable<string> = []): string {
  let out = text;
  const values = [...Object.entries(process.env).filter(([k, v]) => v && v.length >= 6 && SECRET_NAME.test(k)).map(([, v]) => v as string), ...extra];
  for (const v of values) if (v.length >= 6) out = out.split(v).join("[hidden]");
  return out
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, "$1 [hidden]")
    .replace(/((?:key|token|secret|password|passwd|auth|credential|cookie)[\w-]{0,40}["']?\s*[=:]\s*["']?)[^\s"',;&]+/gi, "$1[hidden]")
    .replace(/\b(?:sk|pk|ghp|gho|ghs|xox[a-z]|AIza|ya29)[\w.-]{12,}/g, "[hidden]")
    .replace(/([?&](?:code|state|access_token|refresh_token|id_token)=)[^&\s]+/gi, "$1[hidden]");
}

/** The engine's log: one file under the store, a line per event, rotated at 1 MB with three older ones kept. */
export class EngineLog {
  readonly file: string;
  constructor(readonly dir: string, private readonly secrets: () => string[] = () => []) {
    this.file = path.join(dir, "engine.log");
  }

  write(level: "info" | "warn" | "error" | "fatal", message: string, error?: unknown): void {
    const detail = error === undefined ? "" : ` | ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
    const line = redact(`${new Date().toISOString()} ${level} ${message}${detail}`, this.secrets()).replace(/\r?\n\s*/g, " ⏎ ");
    try {
      mkdirSync(this.dir, { recursive: true });
      if (existsSync(this.file) && statSync(this.file).size >= LOG_MAX_BYTES) this.rotate();
      appendFileSync(this.file, `${line}\n`);
    } catch {
      /* a full or read-only disk must not take the engine down with it */
    }
  }

  private rotate(): void {
    rmSync(`${this.file}.${LOG_KEPT}`, { force: true });
    for (let i = LOG_KEPT - 1; i >= 1; i--) if (existsSync(`${this.file}.${i}`)) renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`);
    renameSync(this.file, `${this.file}.1`);
  }

  /** The last `n` lines, newest last. */
  tail(n: number): string[] {
    try {
      return readFileSync(this.file, "utf8").split("\n").filter(Boolean).slice(-n);
    } catch {
      return [];
    }
  }

  /** A note of the last crash beside the log, for whoever opens the folder. */
  crashNote(message: string, error: unknown): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      const what = redact(error instanceof Error ? (error.stack ?? error.message) : String(error), this.secrets());
      writeFileSync(path.join(this.dir, "last-crash.txt"), `HomeStudio stopped at ${new Date().toISOString()}.\n${message}\n\n${what}\n\nThe whole story is in engine.log beside this file.\n`);
    } catch {
      /* as above */
    }
  }
}

let current: EngineLog | null = null;

/** Starts (or returns) the log in `<store>/logs`. The shell calls it before the engine so a start that fails is written too. */
export function openLog(storeRoot: string, secrets: () => string[] = () => []): EngineLog {
  const dir = path.join(path.resolve(storeRoot), "logs");
  if (!current || current.dir !== dir) current = new EngineLog(dir, secrets);
  return current;
}

/** Writes an unexpected error to the log if one is open; to stderr always. */
export function logProblem(message: string, error: unknown, fatal = false): void {
  current?.write(fatal ? "fatal" : "error", message, error);
  if (fatal) current?.crashNote(message, error);
  if (!current) console.error(redact(`${message}: ${error instanceof Error ? error.message : String(error)}`));
}

/** The text Copy diagnostics gives: version, system, the last log lines; secrets taken out twice over (at write, and again here). */
export function diagnosticsText(log: EngineLog | null, extra: { secrets?: string[]; programs?: string; root?: string } = {}): string {
  const { version, storeVersion } = appVersion(extra.root);
  const lines = [
    `HomeStudio ${version} (store version ${storeVersion})`,
    `System: ${process.platform} ${os.release()} ${process.arch}, node ${process.version}`,
    `Memory: ${Math.round(os.freemem() / 1e9)} GB free of ${Math.round(os.totalmem() / 1e9)} GB`,
    `Uptime: ${Math.round(process.uptime())} s`,
    `Time: ${new Date().toISOString()}`,
    "",
    `Last log lines${log ? ` (${log.file})` : ""}:`,
    ...(log?.tail(40) ?? ["(no log yet)"]),
  ];
  return redact(lines.join("\n"), extra.secrets ?? []).split(os.homedir()).join("~");
}

export interface EngineOptions {
  config: Config;
  /** Routes a shell adds. Each plugin is registered on the engine's Fastify instance before it listens. */
  routes?: FastifyPluginAsync[];
  /**
   * The adapters this engine can film with, by the key a producer's `adapter` names. The engine
   * ships none of its own: HomeStudio's `main.ts` registers `browser`, `command` and its plug-ins', a shell adds its own.
   */
  adapters: Adapters;
  /** How long to wait at start for another engine to let go of the store before StoreBusy. Default 5 s. */
  queueWaitMs?: number;
  /** The commit checked out in a folder (a producer's, HomeStudio's own); the default asks git. */
  commitOf?: (dir: string) => Promise<string | null>;
  /** What reads HyperFrames' registry catalog and what runs its `add`: the pinned CLI by default; tests hand their own, so none reaches the network. */
  hyperframes?: { readCatalog?: ReadCatalog; add?: AddItem };
  /**
   * What answers agent jobs, in place of the config's agent CLI: a shell's own (another
   * account, another runner). Without either, the agent routes answer 503.
   */
  agent?: AgentSessions;
  /** Where to scan for installed/signed-in AI agents (`/api/agents` and pre-run readiness check); defaults to this machine's home and env. */
  agentScan?: ScanOptions;
  /** Keeps the machine awake while films are queued or running: HomeStudio's `main.ts` gives `caffeinate`. Without it, nothing is kept awake. */
  keepAwake?: KeepAwake;
  /** Shows a file (selected) or a folder in the file manager (Reveal), answering whether one opened; a test gives its own so no window opens. */
  reveal?: (target: string, kind: "file" | "folder") => Promise<boolean>;
  /** Renders compositions: the pinned HyperFrames CLI unless a test or shell gives its own. */
  renderer?: Renderer;
  /** What the YouTube connection reaches (734): Google and YouTube themselves unless a test gives fakes, so no test touches a real channel. */
  connections?: Pick<ConnectionRouteOptions, "env" | "fetch_" | "api">;
  /** What draws a carousel's slides and reads body pose for its frames: HyperFrames' snapshot and pose-vision unless a test gives its own (`pose: null` for none). */
  carousel?: Pick<CarouselDeps, "snap" | "pose">;
  /** Transcribes a voice: Parakeet through sherpa-onnx, German again by Whisper, unless a test or shell gives its own. */
  transcriber?: Transcriber;
  /** What downloads the models once a person said so: `fetch` unless a test gives its own. */
  fetchModel?: typeof fetch;
  /** The file window `Choose files` opens (789); a test passes a fake one. */
  fileWindow?: FileWindow;
  /**
   * Prep (HomeStudio map prep-recipes): what learns things about a library recording. `moduleFolders` are the owner's
   * (and a shell's or producer's) folders of prep modules, read beside the repo's own `packages/prep-modules`;
   * `prefer` is the owner's order of modules per capability on this machine; `yield` says which steps wait for a
   * render or film (`heavy` by default); `builtins` are the engine functions a `run.builtin` manifest names; `recipes`
   * are preps the engine has of its own, whatever the store holds.
   */
  prep?: { moduleFolders?: string[]; prefer?: Record<string, string[]>; yield?: "heavy" | "all" | "none"; builtins?: Record<string, PrepBuiltin>; recipes?: Record<string, PrepRecipe> };
  /**
   * The caller listens first and then calls `start` (856): the page is served at once and what takes long goes on behind it.
   * Without it `createEngine` answers an engine that has started.
   */
  startLater?: boolean;
}

export interface Engine {
  app: FastifyInstance;
  /** Its `/api` routes, and the MCP tools declared on them (HomeStudio#107). */
  operations: Operations;
  /**
   * Takes up what the last engine left (exports, films, preps, runs) and reads the library, once however often it is asked.
   * Until the queues are taken up every API call waits; the library is read behind them. Rejects when a queue can't be taken up.
   */
  start(): Promise<void>;
  close(): Promise<void>;
}

/** Does one part of starting and writes how long it took to the log (856). */
export async function timedPart<T>(log: EngineLog, part: string, work: () => Promise<T>): Promise<T> {
  const from = performance.now();
  try {
    return await work();
  } finally {
    log.write("info", `start: ${part} ${Math.round(performance.now() - from)} ms`);
  }
}

/** Remembers each key's answer for `ttlMs`. Callers who arrive while it loads share the one call, and a failure isn't remembered. */
function remember<T>(ttlMs: number) {
  const hits = new Map<string, { at: number; value: Promise<T> }>();
  const get = (key: string, load: () => Promise<T>): Promise<T> => {
    const hit = hits.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = load();
    hits.set(key, { at: Date.now(), value });
    value.catch(() => {
      if (hits.get(key)?.value === value) hits.delete(key);
    });
    return value;
  };
  /** The next call for `key` asks again: what it answers has changed. */
  return Object.assign(get, { forget: (key: string) => void hits.delete(key) });
}

/**
 * The engine as a library: a shell calls this with its own routes, then listens. It creates the
 * store and holds it until `close`; it rejects with StoreBusy while another engine runs that store.
 */
export async function createEngine(options: EngineOptions): Promise<Engine> {
  const app = Fastify({ logger: { level: process.env.HOMESTUDIO_LOG ?? "warn" }, disableRequestLogging: keepOutOfLog });
  // Who each request is by, for its length (352, made-by.ts): a tool's call is Claude's by that tool, a run's call (its run header) the run's item, anything else the person on a page.
  app.addHook("onRequest", (req, _reply, done) => editing.run(editingOf(req.headers), done));

  // The store's first use is the engine's start (ruling K3/S9): created now, and this engine's from now on.
  const store = new Store(options.config.store);
  await store.ensure();
  await seedSample(store, options.config.configuration ?? activeConfiguration());
  // The configuration this engine started from (643) decides every list it builds; switching is a restart, not a rebuild.
  useConfiguration(options.config.configuration);
  const log = openLog(store.root, () => Object.values(options.config.agent?.env ?? {}));
  log.write("info", `engine starting on port ${options.config.port}`);
  // The caches from before 696 (the store's .cache, the program folder's) move to the system's cache folder before anything writes there.
  await moveOldCaches(options.config.cacheDir, oldCacheDirs(options.config), (m) => log.write("info", m)).catch((error: unknown) => log.write("warn", "The old caches weren't moved", error));
  await shareModels(options.config.cacheDir).catch((error: unknown) => log.write("warn", "The models weren't moved to the shared folder", error));
  // Whatever a route throws that nobody expected: written down in full, answered in one general sentence. A refusal (4xx) keeps its own words.
  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    if (status >= 500) log.write("error", `${req.method} ${req.url.split("?")[0]} answered ${status}`, error);
    if (status === 500) return reply.code(500).send({ error: "internal", message: GENERAL_ERROR });
    return reply.send(error); // a refusal keeps Fastify's own answer, with its own words
  });
  app.get("/api/diagnostics", async () => ({ text: diagnosticsText(log, { secrets: Object.values(options.config.agent?.env ?? {}) }) }));
  app.get("/api/version", async () => ({
    ...appVersion(),
    ...(options.config.updateNotice !== undefined ? { updateNotice: options.config.updateNotice } : {}),
  }));
  const files = new QueueFiles(store, { port: options.config.port, waitMs: options.queueWaitMs, log: (m) => app.log.error(m) });
  await files.claim(); // a second engine on this store stops here with StoreBusy
  try {
    const engine = await assemble(options, app, store, files, log);
    if (!options.startLater) await engine.start();
    return engine;
  } catch (error) {
    // Whatever threw after the claim (a queue file to move aside, a shell's producerFor or plugin), the next engine may take the store.
    await files.release().catch(() => undefined);
    throw error;
  }
}

/** The registered adapter a producer names. */
function adapterOf(adapters: Adapters, producer: ResolvedProducer) {
  const adapter = Object.hasOwn(adapters, producer.adapter) ? adapters[producer.adapter] : undefined;
  if (adapter) return adapter;
  const known = Object.keys(adapters).map((k) => `"${k}"`).join(", ") || "none";
  throw new ConfigError(`Producer "${producer.id}" names the adapter "${producer.adapter}", which this engine doesn't have. It has: ${known}. An adapter HomeStudio doesn't ship comes in a plug-in, in the plugins folder beside the app.`);
}

/** Everything the engine runs once it holds the store. */
async function assemble(options: EngineOptions, app: FastifyInstance, store: Store, files: QueueFiles, log: EngineLog): Promise<Engine> {
  const { config, routes = [], adapters: registered, commitOf = headCommit } = options;
  const saved = await files.load(KEPT_ENDED, KEPT_FAILED);

  guardHosts(app, config.port);
  // The page is served at once; what it asks waits until the queues are taken up, so no answer leaves out a saved export and no new one is lost (856).
  let opened!: () => void;
  let refused!: (error: unknown) => void;
  const open = new Promise<void>((yes, no) => ([opened, refused] = [yes, no]));
  open.catch(() => undefined); // said by `start`
  app.addHook("onRequest", async (req) => {
    const at = req.url.split("?")[0]!;
    if ((at.startsWith("/api/") && !AT_ONCE.has(at)) || at.startsWith("/mcp")) await open;
  });
  // Before any route, so it sees each one and the tool it declares.
  const operations = new Operations(app);
  const hub = new EventHub();
  operations.edited = (name) => hub.emit({ type: "composition-files", name });
  // A mark pinned to an event lives with the shot's case (ADR 0004), read off the producer's shots folder.
  // And a mark pinned to an action finds it by its verb and who (HomeStudio#90), read off the shot's manifest and data track.
  const shotJson = async (file: string | null): Promise<unknown> => (file ? JSON.parse(await readFile(file, "utf8")) : null);
  const producerFiles: ProducerFiles = new ProducerFiles(
    store,
    async (id, shot) => {
      const producer = config.producers.find((p) => p.id === id);
      return producer ? shotCaseIn(producer.shotsDir, shot, await producerFiles.experimentsSeen(id)) : null;
    },
    async (id, shot) => {
      const producer = config.producers.find((p) => p.id === id);
      if (!producer) return null;
      const [manifest, rows] = await Promise.all([shotJson(await shotFile(producer, shot, "manifest")), shotJson(await shotFile(producer, shot, "data")).catch(() => [])]);
      return shotActionsOf(manifest, Array.isArray(rows) ? rows : []);
    },
  );
  const thumbs = new Thumbnails(config.cacheDir, config.ffmpeg);
  const adapters = new Map(
    config.producers.map((p) => {
      const entry = adapterOf(registered, p);
      return [p.id, { producer: p, adapter: entry.create(p), worker: entry.worker ?? "worker", label: entry.label ?? p.adapter }];
    }),
  );
  const holds = new Holds(store, (producer, hold) => hub.emit({ type: "hold", producer, hold }));
  await holds.load(new Set(config.producers.map((p) => p.id)));
  const awake = options.keepAwake;
  // Kept awake while either lane has work: a sleeping Mac films nothing and renders nothing.
  const busy = () => awake?.set(queue.view().lanes.films.length > 0 || renders.view().live.length > 0 || preps.view().live.length > 0);
  /** Shots a composition waits on, by `<producer>/<shot>`: when one lands, it goes in (HomeStudio#47). */
  const landings = new Map<string, (job: FilmJob) => Promise<unknown>>();
  /** Verify-all runs (HomeStudio#220): the dry films they queued are read back from the jobs the queue announces. */
  const verifyRuns = new VerifyAllRuns();
  const announce = (job: Job) => {
    hub.emit({ type: "job", job });
    if (job.kind === "film") verifyRuns.observe(job);
    busy();
    if (job.kind === "film" && job.state === "done" && !job.dry) {
      const then = landings.get(`${job.producer}/${job.shot}`);
      landings.delete(`${job.producer}/${job.shot}`);
      then?.(job).catch((error: unknown) => app.log.error(error instanceof Error ? error.message : String(error)));
    }
  };
  const records = laneRecords(files);
  /** Where a verify runs: the engine's cache, never a shots folder. */
  const verifyRoot = path.join(config.cacheDir, "verify");
  const queue: FilmQueue = new FilmQueue(adapters, announce, {
    record: records.films,
    commitOf,
    held: (producer) => holds.isHeld(producer),
    halt: (producer, detail) => holds.set(producer, "halted", detail),
    verifyFolder: (job) => path.join(verifyRoot, job.id),
    // Each schedule action's status from the run (HomeStudio#82), by the recipe as its producer describes it.
    statusesOf: async (job, outcome) => {
      const reached = reachedOf(outcome);
      if (!reached) return null;
      const described = await recipes(job.producer, () => adapters.get(job.producer)!.adapter.describe());
      const recipe = described.recipes.find((r) => r.name === job.recipe);
      return recipe ? actionStatuses(recipe, described.valueTypes, job.parameters, reached, outcome.state === "failed") : null;
    },
    // A scene that lands is linted, and gets its thumbnail.
    landed: sceneLanded,
  });
  const byId = new Map(config.producers.map((p) => [p.id, p]));
  const producerOf = (id: string): ResolvedProducer | null => byId.get(id) ?? null;

  // Compositions: HyperFrames projects in the store, edited through the SDK (issue #30).
  const compositions = new Compositions(store, producerOf, producerFiles, config.ffmpeg);
  setScratchRoot(path.join(config.cacheDir, "tmp"));
  adoptLegacyModels(modelsDir(config.cacheDir), config.root);
  // The models, in the folder every store shares: downloaded only when a person says so (857), from the page's line or Settings. What a step needs
  // and isn't here is told to the shelf, and what stopped for it goes on when it arrived.
  const modelsAt = modelsDir(config.cacheDir);
  const models = new ModelShelf(modelDownloads(modelsAt, config.configuration), options.fetchModel, {
    others: allModels(modelsAt).filter((m) => !modelDownloads(modelsAt, config.configuration).some((one) => one.id === m.id)),
    file: path.join(config.cacheDir, "models-wanted.json"),
    changed: () => hub.emit({ type: "models" }),
    resume: (waiting) => {
      speech = hears();
      for (const w of waiting) {
        const again = w.kind === "made" ? library.madeByHand(w.recording, { capability: w.capability, params: w.params }) : w.kind === "prep" ? preps.enqueue({ recording: w.recording, recipe: w.recipe, only: w.only, params: w.params, trigger: "arrival", requestedBy: "ui" }) : compositions.transcribe(w.name, w.file);
        void again.catch((error: unknown) => app.log.warn(`${w.kind === "voice" ? `${w.name}/${w.file}` : w.recording} waited for a model and didn't go on: ${error instanceof Error ? error.message : String(error)}`));
      }
    },
  });
  const transcribeDir = path.join(config.cacheDir, "transcribe");
  const hears = () =>
    speechTranscriber(
      transcribeDir,
      config.ffmpeg,
      sherpaParakeet({ models: modelsAt, scratchRoot: transcribeDir, ffmpeg: config.ffmpeg, fetcher: () => models.require(["parakeet"]) }),
      async (args, cwd, o) => {
        await models.require([GERMAN_MODEL]);
        lendWhisper(modelsAt, `ggml-${WHISPER_MODEL}.bin`);
        return installedCli(args, cwd, o);
      },
      whisperDtw(modelsAt),
    );
  // Made again when a model arrives: with Whisper here English is heard by both (516).
  let speech = hears();
  const transcriber: Transcriber = options.transcriber ?? Object.defineProperty<Transcriber>((audio, o) => speech(audio, o), "hearAgain", { get: () => speech.hearAgain });
  compositions.transcribeWith(
    transcriber,
    (name, file, transcript) => hub.emit({ type: "transcript", name, file, transcript }),
    (ids, name, file, asked) => void models.need(ids, { kind: "voice", name, file }, asked),
  );
  // The agent is picked while the engine runs (788), so what asks it reads it when it asks, never a copy taken here.
  const live = new LiveAgent(config, options.agent, options.agentScan?.env);
  const agentArgv = () => (config.agent ? [config.agent.command, "--model", config.agent.model] : null);
  const studies = compositions.whoSaidWith({ busy: () => yieldTo() !== null, needsVoices: () => models.require(["speakers"]), warn: (message) => app.log.warn(message), get agent() { return agentArgv(); }, get agentEnv() { return config.agent?.env; }, cacheDir: config.cacheDir, ffmpeg: config.ffmpeg, ffprobe: config.ffprobe });
  compositions.beatsWith((name, file) => hub.emit({ type: "beats", name, file }));
  const picks = new ProjectPicks(store);
  // The library of recordings (HomeStudio#112): kept once in the store, referred to by compositions, prepped when they come in (wired to the prep below).
  const library = new Library({
    store,
    ffmpeg: config.ffmpeg,
    ffprobe: config.ffprobe,
    thumbs,
    cacheDir: config.cacheDir,
    changed: () => hub.emit({ type: "library" }),
    warn: (message) => app.log.warn(message),
    usedBy: (recording) => compositions.playingRecording(recording),
    pickMoved: (from, to) => picks.recordingMoved(from, to),
  });
  compositions.library = library;

  // Renders (issue #31): the renderer's lane, beside the films, into renders/<composition>/<id>/.
  const rendersRoot = path.join(config.store, "renders");
  const renders: RenderLane = new RenderLane({
    root: rendersRoot,
    renderer: options.renderer ?? hyperframesRenderer(),
    stills: carouselRenderer({ compositions, library, ffmpeg: config.ffmpeg, cacheDir: config.cacheDir, ...options.carousel }),
    cut: ffmpegHeadCutter(config.ffmpeg),
    // A test's fake renderer writes no real mp4 for ffmpeg to measure.
    normalize: options.renderer ? undefined : ffmpegLoudness(config.ffmpeg),
    // 1080p unless full size is asked for (520); a test's fake mp4 isn't a video to shrink either.
    shrink: options.renderer ? undefined : ffmpegShrinker(config.ffmpeg),
    record: records.renders,
    emit: announce,
    context: {
      folderOf: (name) => (existsSync(path.join(compositions.folder(name), "composition.json")) ? compositions.folder(name) : null),
      describe: async (name) => {
        const detail = await compositions.read(name);
        // The film each scene plays: a newer film of its case put in since (its manifest's filmedAt), else the shot it was made from.
        const playing = await compositions.playing(name);
        const filmedAtOf = async (producer: string, shot: string) => {
          const file = byId.has(producer) ? await shotFile(byId.get(producer)!, shot, "manifest") : null;
          const manifest = file ? await readFile(file, "utf8").then((t) => JSON.parse(t) as { filmedAt?: unknown }).catch(() => null) : null;
          return typeof manifest?.filmedAt === "string" ? manifest.filmedAt : null;
        };
        return {
          width: detail.width,
          height: detail.height,
          seconds: detail.seconds,
          shots: await Promise.all(
            placedLeaves(detail.shotsInOrder).map(async ({ slot, producer, shot, start, seconds, filmedAt }) => {
              const played = playing.get(slot) ?? shot;
              return { slot, producer, shot: played, start, seconds, filmedAt: played === shot ? filmedAt : await filmedAtOf(producer, played) };
            }),
          ),
        };
      },
      stillsOf: async (name, format) => {
        const found = (await compositions.read(name)).formats.find((f) => f.id === splitKey(format).format);
        return found?.kind === "stills" ? { width: found.width, height: found.height } : null;
      },
      formatRoot: async (name, format) => {
        const entry = await compositions.writeFormatRoot(name, format);
        const size = (await compositions.read(name)).formats.find((f) => f.id === splitKey(format).format)!;
        return { entry, width: size.width, height: size.height };
      },
      linkRefs: (name) => compositions.linkRefs(compositions.folder(name), true),
      madeHere: (name) => compositions.madeHere(name),
      // A range's look (514): the brand kit, its own end card and its picture, read when its render starts.
      rangeLook: async (id) => ({ brand: await brands.read(id), card: await brands.endCardHtml(id), picture: await brands.picturePath(id) }),
      producerCommits: async (ids) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, byId.has(id) ? await commitOf(byId.get(id)!.path) : null] as const))),
      lastEdit: async (name) => (await compositions.editHead(name))?.id ?? null,
      // What its captions show (427), as `captions.html` has them: a composition with none shows nothing.
      captionWarning: async (name, range) =>
        neverCaptionedWarning(neverCaptioned(await readFile(path.join(compositions.folder(name), CAPTIONS_SRC), "utf8").catch(() => ""), undefined, range)),
    },
  });

  // Preps: the analyser's lane, beside the films and renders. What learns things about a recording runs as modules the catalog finds;
  // a heavy step waits at a step boundary while a render or a film runs, and never the other way round.
  const prepCatalog = new PrepCatalog({ builtin: [BUILTIN_MODULES], folders: options.prep?.moduleFolders ?? [], log: (m) => app.log.warn(m) });
  const ffprobe = config.ffprobe;
  /** What the work nobody waits for (preps, the studying of faces) stands aside for: a render or a film running now. */
  const yieldTo = (): string | null => {
    const render = renders.running();
    if (render) return `the render of ${render.composition}`;
    const film = queue.view().lanes.films.find((j) => j.state === "checking" || j.state === "filming");
    return film ? `the film of ${film.shot}` : null;
  };
  const prepRunner = new PrepRunner({
    library,
    // A damaged prep record is read as none and said in the engine's log (prep-recipes#180).
    warn: (m) => app.log.warn(m),
    root: library.root,
    cacheDir: config.cacheDir,
    catalog: prepCatalog,
    prefer: options.prep?.prefer,
    // The library's own steps (probe, audio, peaks, words) with the engine's ffmpeg and transcriber; a shell or a test may add or replace.
    builtins: { ...libraryBuiltins({ ffmpeg: config.ffmpeg, ffprobe, root: library.root, transcriber }), ...options.prep?.builtins },
    yield: options.prep?.yield,
    // A module that asks Claude does so on the agent's own account and model, as agent jobs do: the model rides on the command, and
    // the account's env goes only into the process of a module that says it uses the agent, never on a command line or into a request.
    tools: { ffmpeg: config.ffmpeg, ffprobe, get agent() { return agentArgv(); } },
    get agentEnv() { return config.agent?.env; },
    // A query a step reads is evaluated at the owner's own params for it (HomeStudio#162), so a moved bar marks the step stale.
    edits: (rec) => readEdits(store, rec),
    yieldTo,
    needs: async (ids, { made, ...what }) => {
      if (!made) return models.need(ids, { kind: "prep", ...what });
      // A person or Claude asked for this by hand: a model put off with Not now is offered again, and what asked has to ask again.
      const why = await models.need(ids, { kind: "made", recording: what.recording, ...made }, true);
      return why && `${why} Then ask for it again.`;
    },
  });
  const prepRecipes = new PrepRecipes(store, { [DEFAULT_PREP.id]: DEFAULT_PREP, ...options.prep?.recipes });
  // The library page reads a recording's steps and transcript from the prep, so it reads again when a step changes state, never for progress.
  const stepsSeen = new Map<string, string>();
  const preps = new PrepLane({
    runner: prepRunner,
    recipes: prepRecipes,
    // Room for what a prep writes (696): about the recording's own size again, in the cache (its sound, proxies) and beside it in the library (a cleaned copy).
    room: async (rec) => {
      const file = await library.realPath(rec).catch(() => null);
      const bytes = file ? ((await stat(file).catch(() => null))?.size ?? 0) : 0;
      return noRoom(config.cacheDir, bytes, `a prep of ${rec}`) ?? noRoom(library.root, bytes, `a prep of ${rec}`);
    },
    emit: (job) => {
      announce(job);
      if (job.kind !== "prep") return;
      // A person or Claude asked for it: a model put off with Not now is offered again if this needs it.
      if (job.state === "queued" && (job.trigger === "asked" || job.trigger === "retry")) models.askAgain();
      const now = `${job.state}|${job.steps.map((s) => s.state).join(",")}`;
      if (stepsSeen.get(job.id) !== now) hub.emit({ type: "library" });
      if (job.state === "queued" || job.state === "running") stepsSeen.set(job.id, now);
      else stepsSeen.delete(job.id);
      // The owner's track edits are found again on what the run made, so a lost one is said when it happens (HomeStudio#160).
      if (job.state === "done") {
        void relayEdits({ library, store }, job.recording).catch(() => undefined);
        // A regions track the run made reaches the recording's shared film now, not on the page's next read (HomeStudio#172).
        void library.filmScript(job.recording).catch(() => undefined);
      }
    },
    record: records.preps,
  });
  library.wire({ lane: preps, runner: prepRunner, recipes: prepRecipes });

  // Agent jobs (issue #37): a lane of their own beside the films, fed by the MCP server below. Loaded before anything runs, so a job a crash left running is failed first.
  const agentTimeout = () => config.agent?.timeoutMs ?? AGENT_TIMEOUT_MS;
  // Made with or without an agent: one may be picked while the engine runs, and its routes refuse until then.
  const agents = new AgentLane({
    store,
    sessions: live.through,
    producerOf,
    adapterOf: (id) => adapters.get(id)?.adapter ?? null,
    mcpUrl: `http://${config.host}:${config.port}/mcp`,
    composeMcpUrl: `http://${config.host}:${config.port}/mcp/compose`,
    compositionFolder: (name) => (existsSync(path.join(compositions.folder(name), "composition.json")) ? compositions.folder(name) : null),
    script: (name) => compositions.script(name),
    // A check reads the folder as a render does, so what it refers to is linked in for its length (ADR 0005).
    checkComposition: async (folder) => {
      await compositions.freshOldRuntime(path.basename(folder));
      const unlink = await compositions.linkRefs(folder);
      try {
        return await hyperframesCheck(folder);
      } finally {
        await unlink();
      }
    },
    captureComposition: (name, label) => compositions.outside(name, label, "agent"),
    get timeoutMs() { return agentTimeout(); },
    emit: (job) => hub.emit({ type: "agent", job }),
    log: (m) => app.log.error(m),
  });
  await agents.load();

  const board = new StatusBoard(new Map([...adapters].map(([id, { adapter }]) => [id, adapter])), hub);
  // What runs from here is what `close` stops, and what a plugin that throws below mustn't leave behind.
  const stops = config.producers.map((p) => watchShots(p, hub));
  const beat = setInterval(() => hub.heartbeat(), 25_000);
  beat.unref();

  const describing = remember<DescribeResponse>(RECIPES_TTL_MS);
  /** Each producer's last describe answer, kept: what an outdated shot's recipe file is read from, without asking a busy producer again. */
  const described = new Map<string, DescribeResponse>();
  const recipes = (id: string, load: () => Promise<DescribeResponse>) =>
    describing(id, () =>
      load().then((d) => {
        described.set(id, d);
        return d;
      }),
    );
  /**
   * Why a shot is outdated (HomeStudio#82): its recipe's file, as its producer last described it,
   * or an app path its config declares, changed since its manifest's commit. A producer not yet
   * described is asked, unless it's filming, for a moment at most.
   */
  const outdated = new Outdated();
  /** A producer's recipes as it last described them; one not yet described is asked, unless it's filming, for `wait` ms at most. */
  const describedNow = async (id: string, wait = 1500): Promise<DescribeResponse | undefined> => {
    const known = described.get(id);
    const adapter = adapters.get(id)?.adapter;
    if (known || !adapter || queue.filming(id)) return known;
    const asked = recipes(id, () => adapter.describe()).catch(() => undefined);
    return Promise.race([asked, new Promise<undefined>((r) => setTimeout(() => r(undefined), wait).unref())]);
  };
  const outdatedOf = async (producer: ResolvedProducer, manifest: Pick<ShotManifest, "recipe" | "commit">, wait?: number): Promise<string | null> => {
    const known = await describedNow(producer.id, wait);
    const name = known ? recipeNamed(manifest.recipe, known) : null;
    const file = known?.recipes.find((r) => r.name === name)?.file ?? null;
    return outdated.why(producer, manifest, file);
  };
  // The Script reads a shot's data-track events and timed settings by its recipe as its producer describes it (T3.5),
  // waited for longer than an outdated flag is: a game's Editor answers its first describe in a few seconds.
  // A read of a composition, a clip's swap candidates and a swap wait only briefly, as the outdated flag does: none of them stalls on an Editor.
  const recipeWithin = (wait: number) => async (id: string, written: unknown) => {
    const known = await describedNow(id, wait);
    const name = known ? recipeNamed(written, known) : null;
    return known?.recipes.find((r) => r.name === name) ?? null;
  };
  compositions.describeWith(recipeWithin(8000), recipeWithin(300));
  // An authored scene's linked footage is told outdated in every read of its composition, so a producer not yet described is waited for briefly.
  compositions.outdatedWith((id, manifest) => (byId.has(id) ? outdatedOf(byId.get(id)!, manifest, 300) : Promise.resolve(null)));
  /** What a read of a producer's shots needs from the store, and whether each is outdated. */
  const shotContext = async (producer: ResolvedProducer) => ({ ...(await producerFiles.context(producer.id)), outdated: (m: ShotManifest) => outdatedOf(producer, m) });
  const catalogs = remember<CatalogResponse>(CATALOG_TTL_MS);
  // A recording done wrote a recipe: the producer's recipes are asked again.
  const recordRuns = new RecordRuns((run) => hub.emit({ type: "record", run }), (id) => describing.forget(id));

  const notFound = (what: string) => ({ error: "not_found", message: what });
  const query = { type: "object", required: ["producer"], properties: { producer: { type: "string" }, id: { type: "string" } } } as const;

  app.get("/api/health", async () => ({ ok: true, producers: config.producers.length }));

  const configurationSummary = async (): Promise<ConfigurationSummary> => {
    const c = activeConfiguration();
    const fixed = c.fixed === true;
    const looks = (await brands.list()).brands.length;
    return {
      id: c.id,
      name: c.name,
      look: c.look,
      projectKinds: c.projectKinds,
      ownerTools: c.ownerTools !== false,
      fixed,
      counts: {
        steps: workflowNodes().filter((n) => !n.runs || n.runs.ok !== false).length,
        workflows: shippedWorkflows().length,
        producers: config.producers.filter((p) => offersAdapter(c, p.adapter)).length,
        destinations: offersDestination(c, "youtube") ? 1 : 0,
        looks,
      },
      ...(fixed
        ? {}
        : {
            available: shipped().map((id) => {
              const s = loadConfiguration(id, config.root);
              return { id: s.id, name: s.name };
            }),
          }),
    };
  };

  app.get("/api/configuration", async (): Promise<ConfigurationSummary> => configurationSummary());

  app.post("/api/configuration/reload", async (): Promise<ConfigurationSummary> => {
    const cur = activeConfiguration();
    const next = readConfiguration(cur.folder);
    useConfiguration(cur.fixed ? { ...next, fixed: true } : next);
    registry = null;
    return configurationSummary();
  });

  app.post<{ Body: { configuration: string } }>(
    "/api/configuration/switch",
    { schema: { body: { type: "object", required: ["configuration"], additionalProperties: false, properties: { configuration: { type: "string", minLength: 1 } } } } },
    async (req, reply): Promise<ConfigurationSummary | FastifyReply> => {
      if (activeConfiguration().fixed) {
        return reply.code(403).send({ error: "forbidden", message: "This configuration is fixed on this machine." });
      }
      try {
        const next = loadConfiguration(req.body.configuration, config.root);
        useConfiguration(next);
        registry = null;
        return configurationSummary();
      } catch (error) {
        return reply.code(404).send(notFound(error instanceof Error ? error.message : String(error)));
      }
    },
  );

  app.get("/api/configuration/export", async (_req, reply): Promise<ConfigurationBundle> => {
    const bundle = exportConfigurationBundle(activeConfiguration());
    void reply.header("Content-Disposition", `attachment; filename="${activeConfiguration().id}.homestudio-configuration.json"`);
    return bundle;
  });

  app.post<{ Body: { bundle: unknown; confirm?: boolean } }>(
    "/api/configuration/import",
    { schema: { body: { type: "object", required: ["bundle"], additionalProperties: false, properties: { bundle: { type: "object" }, confirm: { type: "boolean" } } } } },
    async (req, reply): Promise<ConfigurationImportAnswer | FastifyReply> => {
      if (activeConfiguration().fixed) {
        return reply.code(403).send({ error: "forbidden", message: "This configuration is fixed on this machine." });
      }
      try {
        const inspected = inspectConfigurationBundle(req.body.bundle);
        if (inspected.riskySteps.length > 0 && req.body.confirm !== true) {
          return { imported: false, requiresConfirmation: true, summary: inspected.summary, riskySteps: inspected.riskySteps };
        }
        const unpacked = unpackConfigurationBundle(path.join(store.root, "configurations"), req.body.bundle, inspected.riskySteps.length === 0 || req.body.confirm === true);
        useConfiguration(unpacked);
        registry = null;
        return {
          imported: true,
          requiresConfirmation: false,
          summary: inspected.summary,
          riskySteps: inspected.riskySteps,
          configuration: await configurationSummary(),
        };
      } catch (error) {
        if (error instanceof ConfigurationError) return reply.code(400).send({ error: "bad_request", message: error.message });
        throw error;
      }
    },
  );

  const producerBrand = async (p: ResolvedProducer): Promise<string | null> =>
    p.brand ?? (p.module ? ((await modules.load(p).catch(() => null))?.brand?.trim() || null) : null);

  app.get("/api/producers", async (): Promise<ProducerSummary[]> =>
    Promise.all(
      config.producers
        .filter((p) => offersAdapter(activeConfiguration(), p.adapter))
        .map(async (p) => ({
        id: p.id,
        name: p.name,
        path: p.path,
        adapter: p.adapter,
        adapterLabel: adapters.get(p.id)!.label,
        worker: adapters.get(p.id)!.worker,
        shotsDir: p.shotsDir,
        shotsDirExists: existsSync(p.shotsDir),
        module: p.module ? `/api/producers/${p.id}/module.js` : null,
        theme: themeSummary(p),
        record: !!adapters.get(p.id)!.adapter.recorder?.(),
        brand: await producerBrand(p),
      })),
    ),
  );

  app.post<{ Params: { id: string } }>("/api/producers/:id/check", async (req, reply): Promise<ProducerCheckResult | FastifyReply> => {
    const p = byId.get(req.params.id);
    const entry = adapters.get(req.params.id);
    if (!p || !entry) return reply.code(404).send(notFound(`No producer "${req.params.id}".`));
    const lines: ProducerCheckLine[] = [];

    if (!p.stored && !existsSync(p.path)) {
      lines.push({
        id: "path",
        label: "Project folder",
        ok: false,
        detail: `Folder not found at ${p.path}. Fix "path" for "${p.id}" in homestudio.config.json and restart HomeStudio.`,
      });
    } else {
      lines.push({
        id: "path",
        label: "Project folder",
        ok: true,
        detail: p.stored
          ? `${p.path} (stored site folder)`
          : existsSync(p.shotsDir)
            ? `${p.path} (shots in ${p.shotsDir})`
            : `${p.path} (shots folder ${p.shotsDir} will be created when it films)`,
      });
    }

    try {
      const status = await entry.adapter.status();
      if (status.ready) {
        lines.push({ id: "worker", label: `Worker (${entry.worker})`, ok: true, detail: status.detail || `The ${entry.worker} is ready.` });
      } else {
        lines.push({
          id: "worker",
          label: `Worker (${entry.worker})`,
          ok: false,
          detail: status.detail || `The ${entry.worker} isn't ready (${status.refusal ?? "unavailable"}). Start it and check again.`,
        });
      }
    } catch (error) {
      lines.push({
        id: "worker",
        label: `Worker (${entry.worker})`,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      const described = await entry.adapter.describe();
      if (described.recipes.length === 0) {
        lines.push({
          id: "recipe",
          label: "Dry recipe check",
          ok: false,
          detail: `No recipes found for "${p.id}". Add a recipe to the producer folder and check again.`,
        });
      } else {
        const first = described.recipes[0]!;
        const defaults = Object.fromEntries(first.parameters.filter((param) => param.default !== undefined).map((param) => [param.name, param.default]));
        const checked = await entry.adapter.check({ recipe: first.name, parameters: defaults });
        lines.push(
          checked.ok
            ? {
                id: "recipe",
                label: "Dry recipe check",
                ok: true,
                detail: `${described.recipes.length} ${described.recipes.length === 1 ? "recipe" : "recipes"}; "${first.name}" passed a dry check.`,
              }
            : {
                id: "recipe",
                label: "Dry recipe check",
                ok: false,
                detail: `"${first.name}" refused a dry check: ${checked.problems.map((pr) => pr.message).join("; ") || "check its default parameters"}.`,
              },
        );
      }
    } catch (error) {
      lines.push({
        id: "recipe",
        label: "Dry recipe check",
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }

    return { producer: p.id, ok: lines.every((l) => l.ok), lines };
  });
  registerThemes(app, (id) => byId.get(id) ?? null);

  // Producer modules (issue #41): bundled on request, cached until a file of theirs changes.
  const modules = new ModuleBundles();
  app.get<{ Params: { id: string } }>("/api/producers/:id/module.js", async (req, reply) => {
    const producer = byId.get(req.params.id);
    if (!producer) return reply.code(404).send(notFound(`No producer "${req.params.id}".`));
    try {
      const text = await modules.bundle(producer);
      if (text === null) return reply.code(404).send(notFound(`${producer.id} names no producer module.`));
      return reply.type("text/javascript; charset=utf-8").header("cache-control", "no-cache").send(text);
    } catch (error) {
      if (error instanceof ModuleError) return reply.code(422).send({ error: "module_failed", message: error.message });
      throw error;
    }
  });

  app.get<{ Querystring: { producer: string } }>("/api/status", { schema: { querystring: query } }, async (req, reply) => {
    const status = await board.get(req.query.producer);
    return status ?? reply.code(404).send(notFound(`No producer "${req.query.producer}".`));
  });

  app.get<{ Querystring: { producer: string } }>("/api/shots", { schema: { querystring: query } }, async (req, reply) => {
    const producer = producerOf(req.query.producer);
    if (!producer) return reply.code(404).send(notFound(`No producer "${req.query.producer}".`));
    return scanShots(producer, await shotContext(producer));
  });

  app.get<{ Querystring: { producer: string; id: string } }>(
    "/api/shot",
    { schema: { querystring: { ...query, required: ["producer", "id"] } } },
    async (req, reply) => {
      const producer = producerOf(req.query.producer);
      if (!producer) return reply.code(404).send(notFound(`No producer "${req.query.producer}".`));
      const detail = await readShotDetail(producer, req.query.id, await shotContext(producer));
      return detail ?? reply.code(404).send(notFound(`No shot "${req.query.id}" in ${producer.id}.`));
    },
  );

  const reviewBody = {
    type: "object",
    required: ["producer", "shot", "flag"],
    properties: { producer: { type: "string" }, shot: { type: "string" }, flag: { enum: ["new", "kept", "dropped"] } },
  } as const;

  app.put<{ Body: ReviewRequest }>("/api/review", { schema: { body: reviewBody } }, async (req, reply) => {
    const { producer: id, shot, flag } = req.body;
    const producer = producerOf(id);
    if (!producer) return reply.code(404).send(notFound(`No producer "${id}".`));
    if (!(await readShotSummary(producer, shot))) return reply.code(404).send(notFound(`No shot "${shot}" in ${id}.`));
    await producerFiles.setReview(id, shot, flag);
    hub.emit({ type: "review", producer: id, shot, flag });
    return { producer: id, shot, flag };
  });

  // A shot's marks (issue #29): read and replaced whole. A store file that can't be read is a 409, never overwritten.
  const marksQuery = { type: "object", required: ["producer", "shot"], properties: { producer: { type: "string" }, shot: { type: "string" } } } as const;
  const marksBody = {
    type: "object",
    required: ["producer", "shot", "marks"],
    properties: { producer: { type: "string" }, shot: { type: "string" }, marks: { type: "array" } },
  } as const;
  const unreadable = (reply: FastifyReply, error: unknown) => {
    if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
    throw error;
  };

  app.get<{ Querystring: { producer: string; shot: string } }>("/api/marks", { schema: { querystring: marksQuery } }, async (req, reply) => {
    const { producer: id, shot } = req.query;
    const producer = producerOf(id);
    if (!producer) return reply.code(404).send(notFound(`No producer "${id}".`));
    if (!(await readShotSummary(producer, shot))) return reply.code(404).send(notFound(`No shot "${shot}" in ${id}.`));
    try {
      const marks: ShotMarks = { producer: id, shot, case: await producerFiles.caseOf(id, shot), marks: await producerFiles.marks(id, shot) };
      return marks;
    } catch (error) {
      return unreadable(reply, error);
    }
  });

  app.put<{ Body: ShotMarks }>("/api/marks", { schema: { body: marksBody } }, async (req, reply) => {
    const { producer: id, shot } = req.body;
    const producer = producerOf(id);
    if (!producer) return reply.code(404).send(notFound(`No producer "${id}".`));
    if (!(await readShotSummary(producer, shot))) return reply.code(404).send(notFound(`No shot "${shot}" in ${id}.`));
    let marks;
    try {
      marks = parseMarks(req.body.marks);
    } catch (error) {
      if (error instanceof MarksError) return reply.code(400).send({ error: "bad_request", message: error.message });
      throw error;
    }
    try {
      await producerFiles.saveMarks(id, shot, marks);
    } catch (error) {
      return unreadable(reply, error);
    }
    const saved: ShotMarks = { producer: id, shot, case: await producerFiles.caseOf(id, shot), marks };
    return saved;
  });

  app.get<{ Params: { file: string }; Querystring: { producer: string; id: string } }>(
    "/api/shot/:file",
    { schema: { querystring: { ...query, required: ["producer", "id"] } } },
    async (req, reply) => {
      const producer = producerOf(req.query.producer);
      if (!producer) return reply.code(404).send(notFound(`No producer "${req.query.producer}".`));
      const { file } = req.params;

      if (file === "thumb") {
        const summary = await readShotSummary(producer, req.query.id);
        // A scene's thumbnail is the picture its film snapshotted (thumb.png).
        const source = summary && (await shotFile(producer, req.query.id, summary.media === "clip" ? "clip" : summary.media === "scene" ? "thumb" : "still"));
        if (!summary || !source) return reply.code(404).send(notFound("Nothing to take a thumbnail from."));
        const jpeg = await thumbs.get(producer.id, req.query.id, source, (summary.durationSeconds ?? 0) * 0.3);
        if (!jpeg) return reply.code(501).send({ error: "no_thumbnail", message: "ffmpeg could not cut a thumbnail." });
        return sendFile(req, reply, jpeg, "image/jpeg");
      }

      if (!(file in MEDIA)) return reply.code(404).send(notFound(`No such file "${file}".`));
      const path = await shotFile(producer, req.query.id, file as ShotFile);
      if (!path) return reply.code(404).send(notFound(`${req.query.id} has no ${file}.`));
      return sendFile(req, reply, path, MEDIA[file as ShotFile]);
    },
  );

  app.get("/api/events", (_req, reply) => {
    reply.hijack();
    hub.add(reply.raw);
  });

  /** Asks a producer's adapter. An unknown producer is a 404; a producer that can't take it is a 503 with its refusal code, and an answer the contract rejects a 502. */
  async function ask<T>(reply: FastifyReply, id: string, call: (adapter: Producer) => Promise<T>): Promise<T | FastifyReply> {
    const entry = adapters.get(id);
    if (!entry) return reply.code(404).send(notFound(`No producer "${id}".`));
    try {
      return await call(entry.adapter);
    } catch (error) {
      if (error instanceof ProducerUnavailable) return reply.code(503).send({ error: error.refusal, message: error.message });
      if (error instanceof ContractViolation) return reply.code(502).send({ error: "contract_violation", message: error.message });
      throw error;
    }
  }

  const checkBody = {
    type: "object",
    required: ["producer", "recipe", "parameters"],
    properties: { producer: { type: "string" }, recipe: { type: "string" }, parameters: { type: "object" } },
  } as const;
  const filmBody = {
    ...checkBody,
    properties: { ...checkBody.properties, shot: { type: "string" }, requestedBy: { enum: ["ui", "cli", "agent"] }, dry: { type: "boolean" } },
  } as const;

  app.get<{ Querystring: { producer: string } }>("/api/recipes", { schema: { querystring: query } }, (req, reply) =>
    ask(reply, req.query.producer, (adapter) => recipes(req.query.producer, () => adapter.describe())),
  );

  app.get<{ Querystring: { producer: string } }>("/api/catalog", { schema: { querystring: query } }, (req, reply) =>
    ask(reply, req.query.producer, (adapter) => catalogs(req.query.producer, () => adapter.catalog())),
  );

  app.post<{ Body: CheckRequest & { producer: string } }>("/api/check", { schema: { body: checkBody }, config: { tool: CHECK_TOOL } }, (req, reply): Promise<CheckResponse | FastifyReply> =>
    ask(reply, req.body.producer, (adapter) => adapter.check({ recipe: req.body.recipe, parameters: req.body.parameters })),
  );

  // Saved values, and experiments checked and queued case by case (issue #37).
  const variations = registerVariations(app, {
    producerOf,
    adapterOf: (id) => adapters.get(id)?.adapter ?? null,
    files: producerFiles,
    queue,
    flush: () => files.flush(),
    homestudioCommit: () => commitOf(config.root),
    shots: async (id) => scanShots(byId.get(id)!, await shotContext(byId.get(id)!)),
    recipes: (id) => recipes(id, () => adapters.get(id)!.adapter.describe()),
    forgetRecipes: (id) => describing.forget(id),
    catalog: async (id) => (await catalogs(id, () => adapters.get(id)!.adapter.catalog())).entries,
    module: (id) => modules.load(byId.get(id)!),
    compositions,
    awaitFilm: (shot, then) => landings.set(shot, then),
    filesChanged: (name) => hub.emit({ type: "composition-files", name }),
    outdated: (id, manifest) => (byId.has(id) ? outdatedOf(byId.get(id)!, manifest) : Promise.resolve(null)),
  });

  // A shot added to a composition is saved as a case of it (ADR 0002), so a newer film of it can go in.
  // A producer filming in its Editor says its recipes only after the film: the add answers without its cases then, and the page reads them once they're saved.
  compositions.savesCases = (name) => {
    let late = false;
    const saving = variations.saveCompositionCases(name);
    saving.then(() => late && hub.emit({ type: "composition-files", name }), () => undefined);
    return Promise.race([saving, new Promise((_, reject) => setTimeout(() => ((late = true), reject(new Error("Still saving its cases."))), CASES_WAIT_MS).unref())]);
  };
  // "Write it for me" runs in the store's root: a compose job may hold the composition's folder, and this turn needs nothing in it.
  registerCompositions(app, compositions, { get sessions() { return live.sessions; }, cwd: store.root, mcpUrl: `http://${config.host}:${config.port}/mcp`, get timeoutMs() { return agentTimeout(); } }, (name) => conductor.dropComposition(name));
  registerConnections(app, { store, port: config.port, compositions, ...options.connections });
  registerLibrary(app, library, compositions, options.fileWindow);
  // Before the engine has begun reading it is as far as nothing; without `startLater` nothing is read ahead.
  app.get("/api/library-reading", async (): Promise<LibraryReading> => ({ reading: library.reading ?? (options.startLater && !reading ? { done: 0, total: null } : null) }));
  registerPrep(app, { lane: preps, recipes: prepRecipes, catalog: prepCatalog, library, files, commit: () => commitOf(config.root), recipeOf: (folder) => library.prepOfFolder(folder) });
  const recipeQueries = async (rec: string) => (await prepRecipes.get(await library.recipeOfRecording(rec)))?.queries ?? [];
  registerTrackRoutes(app, { library, store, recipeQueries, retitled: (rec, changes) => retitleShorts(compositions, rec, changes) });
  registerLinesRoutes(app, { library, store, recipeQueries, compositions, producerOf });
  const brands = new Brands(store);
  compositions.onCreated = async (detail, req) => {
    const prodId = req.producer ?? detail.producers[0];
    const prod = prodId ? byId.get(prodId) : undefined;
    const brandId = prod ? await producerBrand(prod) : null;
    if (!brandId) return detail;
    const hasBrand = await brands.read(brandId).then(() => true, () => false);
    if (!hasBrand) return detail;
    const applied = await applyLook(
      { brands, compositions },
      detail.name,
      { brand: brandId, cards: detail.shotsInOrder.length > 0, ...(req.title ? { title: req.title } : {}) },
      { fromProducer: prod!.id },
    );
    return applied.composition;
  };
  registerCutBits(app, { library, store, recipeQueries, compositions, brands });
  // A range's render (348) joins the lane as any render asked for does.
  const cutsDeps = { compositions, store, rendersRoot, bits: { library, store, recipeQueries, compositions, brands }, sound: library, picture: library, render: (request: RenderRequest) => queueRenders(request), jobs: () => [...renders.view().live, ...renders.view().ended],
    decided: (run: string, source: string, id: string, state: RangeSetState) => conductor.decided(run, source, id, state).catch((error: unknown) => app.log.error(`Run ${run} wasn't told its cut is ${state}: ${error instanceof Error ? error.message : String(error)}`)) };
  registerCuts(app, cutsDeps);
  registerProjects(app, { compositions, library, rendersRoot, picks, producerOf, producerBrand: async (id) => (byId.has(id) ? producerBrand(byId.get(id)!) : null) });
  // One catalog read for both: the search the studio shows and the check an install makes before it runs anything.
  const hyperframesCatalog = new Catalog(options.hyperframes?.readCatalog);
  // A block the registry has no picture of is given one (HomeStudio#135): in the engine's cache, never in a composition.
  const stills = new Stills(path.join(config.cacheDir, "hyperframes-stills", HYPERFRAMES_CLI.replace("@", "-")), hyperframesCatalog, stillOfBlock(options.hyperframes?.add ?? addWithCli));
  registerCatalog(app, hyperframesCatalog, stills);
  registerHyperframesItems(app, compositions, hyperframesCatalog, options.hyperframes?.add);
  // Formulas (HomeStudio#125): what a composition is made of, saved in the store beside the compositions; and
  // applying one to a composition (HomeStudio#126), which installs, places and applies through the same catalog
  // and the same `add` the install route uses, as one change.
  const formulas = new Formulas(store, compositions);
  registerFormulas(app, formulas, new FormulaApply(formulas, compositions, hyperframesCatalog, options.hyperframes?.add));
  registerLooks(app, { brands, compositions });
  registerFonts(app);
  const studio = registerStudioState(app);
  registerMentions(app, compositions, studio);
  // The studio's "Work comments": a pass over the open comments by the assistant in use, read as it goes.
  const commentPasses = new CommentPasses({
    agent: () => {
      const kind = kindOf(config.agent?.command ?? "claude");
      return live.sessions && { sessions: live.sessions, name: AGENT_NAMES[kind], subagents: kind === "claude" };
    },
    cannot: async () => (options.agent ? null : ((config.agent && noPassReason(config.agent.command)) ?? noAgentReason(config.file, config.agent, "Working through comments", options.agentScan))),
    mcpUrl: `http://${config.host}:${config.port}/mcp/compose`,
    changed: (id) => hub.emit({ type: "comment-pass", id }),
  });
  registerCommentPasses(app, commentPasses);
  registerNesting(app, compositions);
  registerAlternatives(app, compositions);
  compositions.studio = studio;
  compositions.followed = (name) => hub.emit({ type: "composition-files", name });
  // HyperFrames' own inspector in the studio (ADR 0006): its studio API, in-process, over the compositions' folders.
  // Its writes are on the live page already (the inspector patched it): the event says so, and the page reloads its player only when the inspector asked.
  // A render it asks for joins the render lane as the owner's Export does; its state reads the lane's job.
  const bridge = compositions.studioBridge((name) => hub.emit({ type: "composition-files", name, by: "inspector" }), undefined, {
    queue: async (request) => (await queueRenders(request))[0]!,
    cancel: (id) => {
      renders.cancel(id);
      void files.flush();
    },
    job: (id) => [...renders.view().live, ...renders.view().ended].find((j) => j.id === id) ?? null,
    file: (job) => (job.state === "done" && job.render ? path.join(rendersRoot, job.composition, job.format ?? "", job.render, "render.mp4") : null),
    remove: (composition, format, render) => renders.remove(composition, format, render),
  });
  await app.register(async (scope) => {
    // Its routes read their bodies themselves: JSON, a file's text, an upload.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    const studioApi = async (req: FastifyRequest, reply: FastifyReply) => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(key, value);
      const body = Buffer.isBuffer(req.body) && req.method !== "GET" && req.method !== "HEAD" ? new Uint8Array(req.body) : undefined;
      const answer = await bridge.handle(new Request(`http://engine${req.url.slice("/api".length)}`, { method: req.method, headers, body }));
      reply.code(answer.status);
      // A body that carries its own length (a render's file, streamed off the disk by the bridge) is sent on as the
      // stream it is, with that length; reading it into a buffer here would hold the whole file in memory.
      const streamed = answer.body !== null && answer.headers.has("content-length");
      answer.headers.forEach((value, key) => {
        if ((key !== "content-length" || streamed) && key !== "transfer-encoding") reply.header(key, value);
      });
      return reply.send(streamed ? Readable.fromWeb(answer.body as never) : Buffer.from(await answer.arrayBuffer()));
    };
    // Not POST: that is New project's (ADR 0010).
    scope.route({ method: ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"], url: "/api/projects", handler: studioApi });
    scope.all("/api/projects/*", studioApi);
    // The studio's render panel follows a render it asked for here: progress, cancel, view and delete by the job's id.
    scope.all("/api/render/*", studioApi);
  });

  // Claude on the composition page (issue #51): a conversation per composition, its turns in the background in the composition's folder.
  const conversations = new Conversations({
    store,
    get sessions() { return live.sessions; },
    get agentId() { return config.agent && !options.agent ? agentIdOf(config.agent) : undefined; },
    composeMcpUrl: `http://${config.host}:${config.port}/mcp/compose`,
    read: (name) => compositions.read(name),
    capture: async (name, label) => void (await compositions.outside(name, label, "claude")),
    get timeoutMs() { return agentTimeout(); },
    mentions: (name, mentions) => resolveMentionsOf(compositions, name, mentions),
    script: (name) => compositions.script(name),
    pluginDirs: () => {
      try {
        return config.agent ? pluginFolders(config.agent.plugins, config.agent.env) : [];
      } catch {
        return [];
      }
    },
    emit: (conversation) => hub.emit({ type: "conversation", conversation }),
    filesChanged: (name) => hub.emit({ type: "composition-files", name }),
    head: (name) => compositions.editHead(name),
    restoreTurn: (name, turn, message) => compositions.restoreTurn(name, turn, message),
    log: (m) => app.log.error(m),
  });
  await conversations.load();
  compositions.turnOf = (name) => conversations.turnOf(name);
  // Each change a tool makes while a turn runs is one of that turn's change entries (T4.2).
  const toldEdited = operations.edited;
  operations.edited = (name, tool) => {
    toldEdited(name, tool);
    if (tool) conversations.edited(name, tool.name, tool.args);
  };
  const talk = async <T>(reply: FastifyReply, run: () => Promise<T>) => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ConversationError) return reply.code(error.status).send({ error: error.status === 503 ? "no_agent" : error.status === 409 ? "conflict" : "not_found", message: error.message });
      throw error;
    }
  };
  const viewSchema = {
    type: "object",
    additionalProperties: false,
    required: ["time", "picked"],
    properties: {
      time: { type: "number", minimum: 0 },
      // No `additionalProperties: false` in the branches: Fastify's Ajv removes what a branch doesn't name while it tries it, so a cue's `id` would be gone before its own branch.
      picked: {
        anyOf: [
          { type: "null" },
          { type: "object", required: ["kind", "slot", "id"], properties: { kind: { const: "cue" }, slot: { type: "string" }, id: { type: "string" } } },
          { type: "object", required: ["kind", "slot"], properties: { kind: { const: "shot" }, slot: { type: "string" } } },
        ],
      },
    },
  } as const;
  const messageSchema = { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string", minLength: 1, maxLength: 20_000 }, view: viewSchema, mentions: { type: "array", maxItems: 100, items: mentionItem }, planFirst: { type: "boolean" } } } as const;
  app.get<{ Params: { name: string } }>("/api/compositions/:name/conversation", (req, reply) => talk(reply, () => conversations.get(req.params.name)));
  app.post<{ Params: { name: string }; Body: ConversationMessage }>("/api/compositions/:name/conversation", { schema: { body: messageSchema } }, (req, reply) =>
    talk(reply, async () => reply.code(202).send(await conversations.send(req.params.name, req.body))),
  );
  app.post<{ Params: { name: string } }>("/api/compositions/:name/conversation/stop", (req, reply) =>
    talk(reply, async () => (conversations.stop(req.params.name) ? conversations.get(req.params.name) : reply.code(409).send({ error: "conflict", message: "Claude isn't answering anything." }))),
  );
  app.delete<{ Params: { name: string } }>("/api/compositions/:name/conversation", (req, reply) => talk(reply, () => conversations.reset(req.params.name)));
  // Undo this turn (T4.3): the composition as it was before the `n`th message's turn, as one change.
  app.post<{ Params: { name: string; n: number } }>(
    "/api/compositions/:name/conversation/turns/:n/undo",
    { schema: { params: { type: "object", required: ["name", "n"], properties: { name: { type: "string" }, n: { type: "integer", minimum: 1 } } } } },
    (req, reply) => talk(reply, () => conversations.undoTurn(req.params.name, req.params.n)),
  );

  // The agent's read-only view of the same producers, through the same remembered describe and catalog (issue #37).
  const assistants = registerMcp(app, {
    producers: config.producers,
    files: producerFiles,
    producer: (id) => adapters.get(id)?.adapter,
    describe: (id, producer) => recipes(id, () => producer.describe()),
    catalog: (id, producer) => catalogs(id, () => producer.catalog()),
    compositions,
    operations,
  });

  // What Claude can do, and what only a person can (859).
  app.get("/api/tools", async (): Promise<ToolsView> => toolsView(operations));

  // The connect-an-assistant page: the address an assistant is pointed at, and who asked it lately.
  app.get("/api/assistants", async (req) => ({
    url: `http://${req.headers.host ?? `${config.host}:${config.port}`}${ASSISTANT_PATH}`,
    seen: [...assistants].map(([name, at]) => ({ name, at })).sort((a, b) => b.at.localeCompare(a.at)),
  }));

  registerAgent(app, () => (live.sessions ? agents : null));
  registerAgents(app, live, config, options.agentScan);
  app.get("/api/programs", async (): Promise<ProgramsView> => ({ programs: programsOf(config) }));

  app.get("/api/films", async (): Promise<FilmJob[]> => queue.list());

  app.get("/api/jobs", async (): Promise<JobsView> => {
    const films = queue.view();
    const rendered = renders.view();
    // Newest ended first, across both lanes.
    const ended = [...films.ended, ...rendered.ended, ...preps.view().ended].sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? "")).slice(0, KEPT_ENDED);
    const prepped = preps.view();
    return { lanes: { films: films.lanes.films, renders: rendered.live, preps: prepped.live }, ended };
  });

  app.post<{ Body: FilmJobRequest }>("/api/films", { schema: { body: filmBody }, config: { tool: FILM_TOOL } }, async (req, reply) => {
    // Read now, so the job names the code that asked for it even after `tsx watch` restarted the engine on a newer one.
    const homestudio = await commitOf(config.root);
    try {
      const job = queue.enqueue(req.body, homestudio);
      // Answered once it is written down: a 202 is a promise to film it, even across a crash.
      await files.flush();
      return reply.code(202).send(job);
    } catch (error) {
      if (error instanceof FilmRequestError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
      throw error;
    }
  });

  // A failed verify's picture of the page where it stopped (HomeStudio#82), from its folder in the cache.
  app.get<{ Params: { id: string } }>("/api/films/:id/failure.png", async (req, reply) => {
    const job = queue.list().find((j) => j.id === req.params.id);
    const file = job?.dry && job.outcome?.state === "failed" ? job.outcome.screenshot : undefined;
    if (!file || path.dirname(file) !== path.join(verifyRoot, job!.id) || !existsSync(file)) return reply.code(404).send(notFound(`No failure picture for the film "${req.params.id}".`));
    return sendFile(req, reply, file, "image/png");
  });

  /** Cancel and run next: the job as it is now, written down before the answer. */
  const actOnFilm = (act: (id: string) => FilmJob) => async (req: { params: { id: string } }, reply: FastifyReply) => {
    try {
      const job = act(req.params.id);
      await files.flush();
      return reply.send(job);
    } catch (error) {
      if (error instanceof FilmRequestError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
      throw error;
    }
  };
  const workerOfProducer = (id: string): Worker => workerFor(id, queue.running(id), holds.get(id), board.cached(id));
  app.get("/api/workers", async (): Promise<Worker[]> => [...config.producers.map((p) => workerOfProducer(p.id)), rendererWorker(renders.running()), analyserWorker(preps.running(), preps.waitingOn())]);

  const renderError = (reply: FastifyReply, error: unknown) => {
    if (error instanceof RenderRequestError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
    throw error;
  };
  const renderBody = {
    type: "object",
    required: ["composition"],
    additionalProperties: false,
    properties: {
      composition: { type: "string" },
      label: { type: "string" },
      quality: { enum: ["draft", "looks", "delivery"] },
      formats: { type: "array", minItems: 1, maxItems: 8, items: { type: "string", pattern: FORMAT_DIR.source } },
      languages: { type: "array", minItems: 1, maxItems: 16, items: { type: "string", maxLength: 35 } },
      range: { type: "object", required: ["from", "to"], additionalProperties: false, properties: { from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 } } },
      loudness: { type: ["number", "null"], minimum: -40, maximum: -5 },
      full: { type: "boolean" },
      requestedBy: { enum: ["ui", "cli", "agent"] },
      run: { type: "string" },
    },
  } as const;
  // Does each recipe film the same twice (issue #49)? Every case with two takes, compared. One report at a time: ffmpeg reads every frame.
  let reporting = false;
  const determinismBody = { type: "object", additionalProperties: false, required: ["producer"], properties: { producer: { type: "string" }, experiments: { type: "array", maxItems: 200, items: { type: "string", pattern: SHOT_SEGMENT.source } } } } as const;
  app.post<{ Body: { producer: string; experiments?: string[] } }>("/api/determinism", { schema: { body: determinismBody } }, async (req, reply) => {
    const producer = producerOf(req.body.producer);
    if (!producer) return reply.code(404).send(notFound(`No producer "${req.body.producer}".`));
    if (reporting) return reply.code(409).send({ error: "conflict", message: "A determinism report is being made already." });
    reporting = true;
    try {
      // Two views of one case are a view check: their data tracks must match, their pictures aren't compared (ADR 0003).
      const experiments = await producerFiles.experiments(producer.id);
      const report = await determinismReport(producer.id, producer.shotsDir, config.ffmpeg, req.body.experiments, undefined, (name) => experiments.get(name)?.views as Record<string, Record<string, unknown>> | undefined);
      const file = `reports/determinism-${producer.id}-${report.at.replace(/[:.]/g, "-")}.md`;
      await store.writeText(file, reportMarkdown(report));
      return { ...report, file };
    } finally {
      reporting = false;
    }
  });

  /**
   * Queues a render of each format asked for (every one of the composition's when unsaid), one job each (ADR 0003); once the
   * composition speaks more than one language, one job per format and language asked for (every one when unsaid), its format
   * `<format>.<language>` (ADR 0008). A carousel's slides are its voice's words, so it renders once. Answers the jobs; throws RenderRequestError.
   */
  const queueRenders = async (body: RenderRequest): Promise<RenderJob[]> => {
    const homestudio = await commitOf(config.root);
    const { formats: asked, languages: spoken, ...request } = body;
    const detail = existsSync(path.join(compositions.folder(request.composition), "composition.json")) ? await compositions.read(request.composition) : null;
    const known = detail ? detail.formats.map((f) => f.id) : [];
    const unknown = (asked ?? []).filter((f) => !known.includes(f));
    if (known.length && unknown.length) throw new RenderRequestError(400, `"${request.composition}" doesn't render in ${unknown.join(", ")}. It renders in ${known.join(", ")}.`);
    const languages = detail ? (detail.languages ?? [detail.language.toLowerCase()]) : [];
    const askedLanguages = spoken?.map((l) => l.toLowerCase());
    const unspoken = (askedLanguages ?? []).filter((l) => !languages.includes(l));
    if (detail && unspoken.length) throw new RenderRequestError(400, `"${request.composition}" doesn't speak ${unspoken.join(", ")}. It speaks ${languages.join(", ")}.`);
    const stills = new Set(detail?.formats.filter((f) => f.kind === "stills").map((f) => f.id));
    const formats = (asked ?? (known.length ? known : [null])).flatMap((format) => (format && languages.length > 1 && !stills.has(format) ? (askedLanguages ?? languages).map((l) => `${format}.${l}`) : [format]));
    // Room on the disk for all of them, before any is queued (696).
    await renders.checkRoom(request.composition, request, formats.length);
    const batch = randomUUID();
    const jobs = formats.map((format) => renders.enqueue({ ...request, format, batch }, homestudio));
    await files.flush();
    return jobs;
  };
  app.post<{ Body: RenderRequest }>("/api/renders", { schema: { body: renderBody }, config: { tool: RENDER_TOOL } }, async (req, reply) => {
    try {
      return reply.code(202).send(await queueRenders(req.body));
    } catch (error) {
      return renderError(reply, error);
    }
  });
  app.get<{ Querystring: { composition: string } }>(
    "/api/renders",
    { schema: { querystring: { type: "object", required: ["composition"], properties: { composition: { type: "string" } } } } },
    async (req): Promise<RenderRecord[]> => listRenders(rendersRoot, req.query.composition),
  );
  app.get<{ Params: { composition: string; id: string } }>("/api/renders/:composition/:id/render.mp4", async (req, reply) => {
    const { composition, id } = req.params;
    const file = path.join(rendersRoot, composition, id, "render.mp4");
    if (!SHOT_SEGMENT.test(composition) || !SHOT_SEGMENT.test(id) || !existsSync(file)) return reply.code(404).send(notFound(`No render "${composition}/${id}".`));
    return sendFile(req, reply, file, "video/mp4");
  });
  app.get<{ Params: { composition: string; format: string; id: string } }>("/api/renders/:composition/:format/:id/render.mp4", async (req, reply) => {
    const { composition, format, id } = req.params;
    const file = path.join(rendersRoot, composition, format, id, "render.mp4");
    if (!SHOT_SEGMENT.test(composition) || !FORMAT_DIR.test(format) || !SHOT_SEGMENT.test(id) || !existsSync(file)) return reply.code(404).send(notFound(`No render "${composition}/${format}/${id}".`));
    return sendFile(req, reply, file, "video/mp4");
  });
  /** A finished render's picture for the Exports page: one frame of its mp4, cut once and kept. */
  for (const route of ["/api/renders/:composition/:id/thumb.jpg", "/api/renders/:composition/:format/:id/thumb.jpg"]) {
    app.get<{ Params: { composition: string; format?: string; id: string } }>(route, async (req, reply) => {
      const { composition, format, id } = req.params;
      const file = path.join(rendersRoot, composition, format ?? "", id, "render.mp4");
      if (!SHOT_SEGMENT.test(composition) || (format !== undefined && !FORMAT_DIR.test(format)) || !SHOT_SEGMENT.test(id) || !existsSync(file)) return reply.code(404).send(notFound("No such render."));
      const jpeg = await thumbs.get("renders", [composition, format, id].filter(Boolean).join("/"), file, 0.5);
      if (!jpeg) return reply.code(501).send({ error: "no_thumbnail", message: "ffmpeg could not cut a thumbnail." });
      return sendFile(req, reply, jpeg, "image/jpeg");
    });
  }
  /** A stills render's slides and its `stills.json`, served from its folder. */
  app.get<{ Params: { composition: string; format: string; id: string; file: string } }>("/api/renders/:composition/:format/:id/:file", async (req, reply) => {
    const { composition, format, id, file } = req.params;
    const found = path.join(rendersRoot, composition, format, id, file);
    if (!SHOT_SEGMENT.test(composition) || !FORMAT_DIR.test(format) || !SHOT_SEGMENT.test(id) || !/^(slide-\d+\.jpg|stills\.json)$/.test(file) || !existsSync(found)) return reply.code(404).send(notFound(`No file "${file}" in the render "${composition}/${format}/${id}".`));
    return sendFile(req, reply, found, file.endsWith(".json") ? "application/json" : "image/jpeg");
  });
  /** Deletes a finished render, made before formats (`:composition/:id`) or in one (`:composition/:format/:id`). */
  app.delete<{ Params: { composition: string; format?: string; id: string } }>("/api/renders/:composition/:id", deleteRender);
  app.delete<{ Params: { composition: string; format?: string; id: string } }>("/api/renders/:composition/:format/:id", deleteRender);
  async function deleteRender(req: { params: { composition: string; format?: string; id: string } }, reply: FastifyReply) {
    try {
      const { composition, id } = req.params;
      const format = req.params.format ?? null;
      const folder = path.join(rendersRoot, composition, format ?? "", id);
      const named = SHOT_SEGMENT.test(composition) && (format === null || FORMAT_DIR.test(format)) && SHOT_SEGMENT.test(id);
      const rendering = renders.view().live.some((j) => j.composition === composition && (j.format ?? null) === format && j.render === id);
      // A render that is still rendering, missing or badly named is refused by `remove`, as before; a finished one goes to the trash first.
      if (named && !rendering && existsSync(folder)) {
        await toTrash(store, `exports/${composition}/${format ?? "_"}`, id, folder);
        return reply.code(204).send();
      }
      await renders.remove(composition, format, id);
      return reply.code(204).send();
    } catch (error) {
      return renderError(reply, error);
    }
  }
  // The trash (`.trash` in the store): what was deleted and can be put back, its size, and Empty trash.
  const trashRoot = store.path(".trash");
  const STAMPED = /^(.+)-(\d{4}-\d\d-\d\dT[\d-]+Z)(\.[\w.]+)?$/;
  const sizeOf = async (at: string): Promise<number> => {
    const s = await stat(at).catch(() => null);
    if (!s) return 0;
    if (!s.isDirectory()) return s.size;
    let n = 0;
    for (const e of await readdir(at).catch(() => [] as string[])) n += await sizeOf(path.join(at, e));
    return n;
  };
  /** What the trash holds, newest first: a kind's items sit `depth` folders down (`exports/<composition>/<format>/<id>-<when>`). */
  const trashItems = async () => {
    const kinds: Record<string, number> = { compositions: 0, renders: 0, exports: 2, recordings: 1, "recording-edits": 1 };
    const items: { id: string; kind: string; name: string; when: string; bytes: number; restorable: boolean }[] = [];
    for (const [kind, depth] of Object.entries(kinds)) {
      const walk = async (dir: string, parts: string[]): Promise<void> => {
        for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
          if (parts.length < depth) {
            if (e.isDirectory()) await walk(path.join(dir, e.name), [...parts, e.name]);
            continue;
          }
          const m = STAMPED.exec(e.name);
          if (!m) continue;
          const shown = kind === "exports" ? [parts[0], parts[1] === "_" ? null : parts[1], m[1]].filter(Boolean).join("/") : [...parts, m[1]].join("/");
          items.push({ id: [kind, ...parts, e.name].join("/"), kind, name: shown, when: m[2]!, bytes: await sizeOf(path.join(dir, e.name)), restorable: kind !== "recording-edits" });
        }
      };
      await walk(path.join(trashRoot, kind), []);
    }
    return items.sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
  };
  app.get("/api/trash", async () => {
    return { bytes: await sizeOf(trashRoot), items: await trashItems() };
  });
  // Storage (696): what takes room, by kind, with Clear on each; the disk's free space beside it.
  const storage = new Storage({
    store: config.store,
    cacheDir: config.cacheDir,
    oldCaches: oldCacheDirs(config),
    busy: () => (renders.running() ? "a render is running" : preps.running() ? "a prep is running" : null),
  });
  app.get("/api/models", async (): Promise<ModelsView> => models.view());
  app.post<{ Params: { id: string } }>("/api/models/:id/download", async (req, reply) => {
    if (!models.download(req.params.id)) return reply.code(404).send({ error: "not_found", message: `No model "${req.params.id}".` });
    return models.view();
  });
  app.post("/api/models/not-now", async (): Promise<ModelsView> => {
    models.notNow();
    return models.view();
  });
  app.get("/api/storage", async (): Promise<StorageView> => ({ rows: await storage.rows(), free: freeBytes(config.store), cacheDir: config.cacheDir }));
  app.post<{ Params: { id: StorageRowId } }>(
    "/api/storage/:id/clear",
    { schema: { params: { type: "object", required: ["id"], properties: { id: { enum: ["trash", "caches", "snapshots", "proxies", "models", "old"] } } } } },
    async (req, reply) => {
      const done = await storage.clear(req.params.id);
      if ("busy" in done) return reply.code(409).send({ error: "conflict", message: `Not now: ${done.busy}, and it may be reading these files. Clear them once it ends.` });
      app.log.info(`Storage: cleared ${req.params.id}, ${done.freed} bytes`);
      return done;
    },
  );
  app.delete("/api/trash", async (_req, reply) => {
    const freed = await sizeOf(trashRoot);
    await rm(trashRoot, { recursive: true, force: true });
    return reply.send({ freed });
  });
  app.post<{ Body: { id: string } }>("/api/trash/restore", { schema: { body: { type: "object", required: ["id"], additionalProperties: false, properties: { id: { type: "string", maxLength: 400 } } } } }, async (req, reply) => {
    const item = (await trashItems()).find((i) => i.id === req.body.id);
    if (!item) return reply.code(404).send(notFound(`Nothing in the trash is "${req.body.id}".`));
    if (!item.restorable) return reply.code(409).send({ error: "conflict", message: `${item.name} can't be restored by itself: it comes back with its recording.` });
    const from = path.join(trashRoot, item.id);
    const [kind, ...rest] = item.id.split("/");
    const when = item.when;
    let to: string;
    if (kind === "compositions") to = compositions.folder(item.name);
    else if (kind === "renders") to = path.join(rendersRoot, item.name);
    else if (kind === "exports") to = path.join(rendersRoot, ...item.name.split("/"));
    else to = path.join(library.root, rest[0]!, item.name.slice(rest[0]!.length + 1));
    if (existsSync(to)) return reply.code(409).send({ error: "conflict", message: `${item.name} already exists: rename or delete it first.` });
    await mkdir(path.dirname(to), { recursive: true });
    await moveFile(from, to);
    // A composition comes back with the renders it took.
    if (kind === "compositions") {
      const taken = path.join(trashRoot, "renders", `${item.name}-${when}`);
      if (existsSync(taken) && !existsSync(path.join(rendersRoot, item.name))) await moveFile(taken, path.join(rendersRoot, item.name));
    }
    hub.emit({ type: "library" });
    return { restored: item.name, kind };
  });
  app.post<{ Params: { id: string } }>("/api/render-jobs/:id/cancel", { config: { tool: JOB_TOOLS.cancelRender } }, async (req, reply): Promise<RenderJob | FastifyReply> => {
    try {
      const job = renders.cancel(req.params.id);
      await files.flush();
      return job;
    } catch (error) {
      return renderError(reply, error);
    }
  });

  // Job control: a waiting render made the next, a failed or cancelled one tried again, a finished one rendered again.
  /**
   * The format a render of this composition goes in: the one it was made in, if the composition still has it. A render
   * made before formats goes in the composition's own size, else its first. `409` when the format is gone.
   */
  const formatFor = async (composition: string, format: string | null, size?: { width: number; height: number }): Promise<string | null> => {
    if (!existsSync(path.join(compositions.folder(composition), "composition.json"))) return format;
    const detail = await compositions.read(composition);
    const known = detail.formats;
    if (known.length === 0) return format;
    if (format !== null) {
      // A language's render (`16x9.es`, ADR 0008) goes in it while the composition still speaks it.
      const { format: id, language } = splitKey(format);
      if (known.some((f) => f.id === id) && (!language || (detail.languages ?? [detail.language.toLowerCase()]).includes(language))) return format;
      throw new RenderRequestError(409, `"${composition}" doesn't render in ${format} any more. It renders in ${known.map((f) => f.id).join(", ")}.`);
    }
    return (size ? known.find((f) => f.width === size.width && f.height === size.height) : undefined)?.id ?? known[0]!.id;
  };
  const jobBody = {
    type: "object",
    additionalProperties: false,
    properties: { requestedBy: { enum: ["ui", "cli", "agent"] }, quality: { enum: ["draft", "looks", "delivery"] }, full: { type: "boolean" } },
  } as const;
  /** Makes a waiting render the next to run, behind the one running. Answers the job. */
  app.post<{ Params: { id: string } }>("/api/render-jobs/:id/run-next", async (req, reply): Promise<RenderJob | FastifyReply> => {
    try {
      const job = renders.runNext(req.params.id);
      await files.flush();
      return job;
    } catch (error) {
      return renderError(reply, error);
    }
  });
  /** Renders a failed or cancelled job again: a new job of the same request, which it answers. */
  app.post<{ Params: { id: string }; Body: { requestedBy?: Requester } | undefined }>("/api/render-jobs/:id/retry", { schema: { body: jobBody }, config: { tool: JOB_TOOLS.retryRender } }, async (req, reply) => {
    try {
      const { live, ended } = renders.view();
      const job = [...live, ...ended].find((j) => j.id === req.params.id);
      if (!job) throw new RenderRequestError(404, `No render job "${req.params.id}".`);
      const format = await formatFor(job.composition, job.format);
      await renders.checkRoom(job.composition, job);
      const retried = renders.retry(job.id, req.body?.requestedBy ?? "agent", await commitOf(config.root), format);
      await files.flush();
      return reply.code(202).send(retried);
    } catch (error) {
      return renderError(reply, error);
    }
  });
  /** Renders a finished render again: the same composition, format, range and label, at its quality or the one asked for. A new request of its own. */
  const renderAgain = async (req: { params: { composition: string; format?: string; id: string }; body: { requestedBy?: Requester; quality?: RenderQuality; full?: boolean } | undefined }, reply: FastifyReply) => {
    try {
      const { composition, format = null, id } = req.params;
      const record = (await listRenders(rendersRoot, composition)).find((r) => r.id === id && (r.format ?? null) === format);
      if (!record) throw new RenderRequestError(404, `No render "${[composition, format, id].filter(Boolean).join("/")}".`);
      const picked = await formatFor(composition, record.format ?? null, { width: record.width, height: record.height });
      await renders.checkRoom(composition, { range: record.range ?? null, quality: req.body?.quality ?? record.quality });
      const job = renders.enqueue(
        { composition, label: record.label ?? undefined, quality: req.body?.quality ?? record.quality, range: record.range ?? undefined, full: req.body?.full ?? record.full, format: picked, batch: randomUUID(), requestedBy: req.body?.requestedBy ?? "agent" },
        await commitOf(config.root),
      );
      await files.flush();
      return reply.code(202).send(job);
    } catch (error) {
      return renderError(reply, error);
    }
  };
  app.post<{ Params: { composition: string; format: string; id: string }; Body: { requestedBy?: Requester; quality?: RenderQuality; full?: boolean } | undefined }>("/api/exports/:composition/:format/:id/render-again", { schema: { body: jobBody }, config: { tool: JOB_TOOLS.renderAgain } }, renderAgain);
  app.post<{ Params: { composition: string; id: string }; Body: { requestedBy?: Requester; quality?: RenderQuality; full?: boolean } | undefined }>("/api/exports/:composition/:id/render-again", { schema: { body: jobBody } }, renderAgain);

  // Exports: every render of every composition as one list, with the jobs that have no folder yet or ended without one.
  const exportSources = async (): Promise<ExportSources> => {
    const view = renders.view();
    const listed = new Map((await compositions.listed()).map((c) => [c.summary.name, c]));
    return {
      root: rendersRoot,
      titles: new Map([...listed].map(([name, c]) => [name, c.summary.title])),
      ships: await compositions.ships([...listed.keys()]),
      cutNames: async (name) => new Map((listed.get(name)?.cuts ?? []).map((r) => [r.id, r.name])),
      jobs: [...view.live, ...view.ended],
      lineage: shotLineages(producerOf, (id) => producerFiles.context(id)),
      footage: async (name) => {
        const c = listed.get(name);
        return c ? compositions.sceneFootage(c) : null;
      },
    };
  };
  app.get<{ Querystring: { composition?: string; format?: string; state?: RenderJob["state"]; batch?: string; run?: string; since?: string; limit?: number; lineage?: boolean } }>(
    "/api/exports",
    {
      config: { tool: JOB_TOOLS.exports },
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            composition: { type: "string" },
            format: { type: "string" },
            state: { enum: ["queued", "rendering", "done", "failed", "cancelled"] },
            batch: { type: "string" },
            run: { type: "string" },
            since: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 500 },
            lineage: { type: "boolean" },
          },
        },
      },
    },
    async (req): Promise<ExportsView> => listExports(await exportSources(), req.query),
  );
  /**
   * The finished renders a filter keeps, as one zip (the Exports page's "Download all"): the same filters as the list, or `id`s
   * (the page's own picks, which the engine can't filter by: producer, project). A GET, so it is a download link and no tool.
   * It sits under `/api/exports/` because a top-level word can clash with the HyperFrames bridge's proxy paths.
   */
  app.get<{ Querystring: { composition?: string; format?: string; batch?: string; run?: string; since?: string; id?: string[] } }>(
    "/api/exports/zip",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { composition: { type: "string" }, format: { type: "string" }, batch: { type: "string" }, run: { type: "string" }, since: { type: "string" }, id: { type: "array", items: { type: "string" } } },
        },
      },
    },
    async (req, reply) => {
      const { id, ...query } = req.query;
      const picked = new Set(id);
      const kept = (await listExports(await exportSources(), { ...query, state: "done" })).exports.filter((e) => !id || picked.has(e.id));
      const entries = zipEntries(rendersRoot, kept);
      if (entries.length === 0) return reply.code(404).send(notFound("No finished render matches these filters."));
      const name = ["exports", query.run, query.composition, query.format].filter(Boolean).join("-").replace(/[^\w.-]/g, "-");
      return reply.header("Content-Type", "application/zip").header("Content-Disposition", `attachment; filename="${name}.zip"`).send(Readable.from(zipOf(entries)));
    },
  );
  /** The chosen post folder for saving approved clips and their captions (posting-queue 816). */
  app.get("/api/post-folder", async (): Promise<PostFolderView> => getPostFolder(store));
  app.put<{ Body: { folder: string | null } }>(
    "/api/post-folder",
    {
      schema: {
        body: {
          type: "object",
          required: ["folder"],
          additionalProperties: false,
          properties: { folder: { type: ["string", "null"] } },
        },
      },
    },
    async (req, reply): Promise<PostFolderView | FastifyReply> => {
      try {
        return await setPostFolder(store, req.body.folder);
      } catch (error) {
        if (error instanceof PostFolderError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : "bad_request", message: error.message });
        throw error;
      }
    },
  );
  /** Copies one or several finished exports and their captions into the chosen post folder, numbered in the order given (posting-queue 816). */
  app.post<{ Body: { ids: string[] } }>(
    "/api/exports/save-to-folder",
    {
      schema: {
        body: {
          type: "object",
          required: ["ids"],
          additionalProperties: false,
          properties: { ids: { type: "array", minItems: 1, maxItems: 500, items: { type: "string", minLength: 1 } } },
        },
      },
    },
    async (req, reply): Promise<SaveToFolderResult | FastifyReply> => {
      const { exports: all } = await listExports(await exportSources(), { state: "done" });
      const byExportId = new Map(all.map((e) => [e.id, e]));
      const picked: Export[] = [];
      for (const id of req.body.ids) {
        const found = byExportId.get(id);
        if (!found) return reply.code(404).send(notFound(`No finished export "${id}".`));
        picked.push(found);
      }
      try {
        return await saveExportsToFolder({
          store,
          rendersRoot,
          exports: picked,
          deliveryOf: (comp) => compositions.delivery(comp),
        });
      } catch (error) {
        if (error instanceof PostFolderError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : "bad_request", message: error.message });
        throw error;
      }
    },
  );
  const oneExport = async (req: { params: { composition?: string; format?: string; id?: string; job?: string } }, reply: FastifyReply): Promise<Export | FastifyReply> => {
    const { composition, format, id, job } = req.params;
    const name = job ?? [composition, format, id].filter(Boolean).join("/");
    return (await readExport(await exportSources(), name)) ?? reply.code(404).send(notFound(`No export "${name}".`));
  };
  /** One export with every shot's lineage: a render by its path (`:composition/:format/:id`, `:composition/:id` before formats), or a job with no render by its id. */
  /**
   * Show in folder (Reveal): shows a finished render's file selected in its folder in the system's file manager, through the
   * one door's `reveal` (Explorer on Windows, Finder on a Mac), and answers the folder's path with whether a window opened
   * (false on a server with no display: the page shows the path to copy). A render with no single file (a carousel's
   * slides) opens its folder.
   */
  app.post<{ Params: { composition: string; format: string; id: string } }>("/api/exports/:composition/:format/:id/show-in-folder", async (req, reply) => {
    const { composition, format, id } = req.params;
    const folder = path.join(rendersRoot, composition, format, id);
    if (!SHOT_SEGMENT.test(composition) || !FORMAT_DIR.test(format) || !SHOT_SEGMENT.test(id) || !existsSync(folder)) return reply.code(404).send(notFound(`No render "${composition}/${format}/${id}".`));
    const name = (await readExport(await exportSources(), `${composition}/${format}/${id}`))?.file?.split("/").pop();
    const file = name ? path.join(folder, decodeURIComponent(name)) : null;
    const opened = file && existsSync(file) ? await (options.reveal ?? reveal)(file, "file") : await (options.reveal ?? reveal)(folder, "folder");
    return { path: folder, opened };
  });
  app.get<{ Params: { composition: string; format: string; id: string } }>("/api/exports/:composition/:format/:id", oneExport);
  app.get<{ Params: { composition: string; id: string } }>("/api/exports/:composition/:id", oneExport);
  app.get<{ Params: { job: string } }>("/api/exports/:job", oneExport);

  // The hold switch: on while the owner works in Unity; off clears a halt too, and lets the waiting films run.
  app.put<{ Params: { id: string }; Body: HoldRequest }>(
    "/api/producers/:id/hold",
    { schema: { body: { type: "object", required: ["on"], additionalProperties: false, properties: { on: { type: "boolean" } } } } },
    async (req, reply) => {
      const { id } = req.params;
      if (!byId.has(id)) return reply.code(404).send(notFound(`No producer "${id}".`));
      if (req.body.on) holds.set(id, "owner", null);
      else holds.clear(id);
      await holds.flush();
      if (!req.body.on) queue.wake();
      return workerOfProducer(id);
    },
  );

  // Record (HomeStudio#95): a performance played into a producer's app in its recorder's window, kept with a recipe written from it on Done.
  const recordBody = {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", pattern: SHOT_SEGMENT.source, maxLength: 80 },
      about: { type: "string", maxLength: 2000 },
      script: { type: "string", maxLength: 500 },
      headless: { type: "boolean" },
      // Where it starts (one of the producer's places, with its route's params) and its fixture's parameters: the recorder is given them as they are.
      start: {
        type: "object",
        required: ["place"],
        additionalProperties: false,
        properties: { place: { type: "string", minLength: 1, maxLength: 200 }, params: { type: "object" } },
      },
      parameters: { type: "object" },
    },
  } as const;
  const recordError = (reply: FastifyReply, error: unknown) => {
    if (error instanceof RecordRunError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
    throw error;
  };
  app.get<{ Params: { id: string } }>("/api/producers/:id/record", { config: { tool: RECORD_STATUS_TOOL } }, async (req, reply): Promise<RecordRun | null | FastifyReply> =>
    byId.has(req.params.id) ? recordRuns.get(req.params.id) : reply.code(404).send(notFound(`No producer "${req.params.id}".`)),
  );
  app.post<{ Params: { id: string }; Body: RecordRequest }>("/api/producers/:id/record", { schema: { body: recordBody }, config: { tool: RECORD_TOOL } }, async (req, reply) => {
    const { id } = req.params;
    const entry = adapters.get(id);
    if (!entry) return reply.code(404).send(notFound(`No producer "${id}".`));
    const recorder = entry.adapter.recorder?.() ?? null;
    if (!recorder) return reply.code(404).send(notFound(`${entry.producer.name} has no recorder.`));
    try {
      return reply.code(202).send(recordRuns.start(id, recorder, req.body, queue.filming(id) ? `${entry.producer.name} is filming: record once its film ends.` : null));
    } catch (error) {
      return recordError(reply, error);
    }
  });
  app.post<{ Params: { id: string } }>("/api/producers/:id/record/cancel", { config: { tool: JOB_TOOLS.cancelRecord } }, async (req, reply) => {
    if (!byId.has(req.params.id)) return reply.code(404).send(notFound(`No producer "${req.params.id}".`));
    try {
      return recordRuns.cancel(req.params.id);
    } catch (error) {
      return recordError(reply, error);
    }
  });

  // Every recipe of a producer re-verified on what is checked out (HomeStudio#220): check on its defaults, a dry film for each that passes, one report.
  app.post<{ Params: { id: string } }>("/api/producers/:id/verify-all", { config: { tool: VERIFY_ALL_TOOL } }, (req, reply) =>
    ask(reply, req.params.id, async (adapter) => {
      const id = req.params.id;
      const described = await recipes(id, () => adapter.describe());
      // Every check first, so a producer that can't answer leaves nothing queued.
      const checked: { recipe: string; problems?: Problem[] }[] = [];
      for (const { name } of described.recipes) {
        const check = await adapter.check({ recipe: name, parameters: {} });
        checked.push(check.ok ? { recipe: name } : { recipe: name, problems: check.problems });
      }
      const run = verifyRuns.start(id, checked);
      const homestudio = await commitOf(config.root);
      const jobs: VerifyAllStarted["jobs"] = [];
      try {
        for (const { recipe, problems } of checked) {
          if (problems) continue;
          const shot = run.shots.get(recipe)!;
          jobs.push({ recipe, job: queue.enqueue({ producer: id, recipe, parameters: {}, shot, dry: true }, homestudio).id, shot });
        }
      } catch (error) {
        if (error instanceof FilmRequestError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
        throw error;
      } finally {
        await files.flush();
      }
      const started: VerifyAllStarted = { run: run.run, producer: id, startedAt: run.startedAt, jobs, refused: checked.filter((c) => c.problems).map((c) => ({ recipe: c.recipe, problems: c.problems! })) };
      return reply.code(202).send(started);
    }),
  );
  app.get<{ Params: { id: string; run: string } }>("/api/producers/:id/verify-all/:run", { config: { tool: VERIFY_ALL_REPORT_TOOL } }, async (req, reply): Promise<VerifyAllReport | FastifyReply> => {
    if (!byId.has(req.params.id)) return reply.code(404).send(notFound(`No producer "${req.params.id}".`));
    return verifyRuns.report(req.params.id, req.params.run) ?? reply.code(404).send(notFound(`No verify-all run "${req.params.run}" of ${req.params.id}: a run is kept until the engine stops.`));
  });

  app.post<{ Params: { id: string } }>("/api/films/:id/cancel", { config: { tool: JOB_TOOLS.cancelFilm } }, actOnFilm((id) => queue.cancel(id)));
  app.post<{ Params: { id: string } }>("/api/films/:id/run-next", actOnFilm((id) => queue.runNext(id)));

  // Workflow runs (workflows map, ticket 252): on the lanes above, their nodes' tools called as Claude's are. The registry is made at first use, once every tool's route is in.
  let registry: ReturnType<typeof nodeRegistry> | null = null;
  const workflowNodes = () => (registry ??= nodeRegistry(operations.tools(true), prepCatalog)).list();
  const conductor = new Conductor({
    store,
    ffmpeg: config.ffmpeg,
    nodes: workflowNodes,
    claude: (workflow) => (options.agent ? null : noAgentReason(config.file, config.agent, workflow, options.agentScan)),
    stamp: (list) => stampNodes(list, prepCatalog, prepCatalog.machine),
    call: async (name, args, at) => {
      const tool = operations.tools(true).find((t) => t.name === name);
      if (!tool) throw new Error(`No tool "${name}".`);
      // A run's call says its run and item (352): what it makes is the run's, not Claude's.
      const { status, body } = await tool.call(args, `127.0.0.1:${config.port}`, undefined, at ? { [RUN_HEADER]: runHeader(at) } : undefined);
      if (status >= 300) throw new Error(`${name} answered ${status}: ${(body as { message?: string } | null)?.message ?? JSON.stringify(body)}`);
      return body;
    },
    hub,
    held: (producer) => holds.isHeld(producer),
    get agent() {
      return live.sessions ? { sessions: live.sessions, mcpUrl: `http://${config.host}:${config.port}/mcp`, timeoutMs: config.agent?.timeoutMs } : undefined;
    },
    // A job a lane still lists, live or ended, else its line in the queue's history (248 R5).
    job: async (id) => {
      const listed = [...renders.view().live, ...renders.view().ended, ...preps.view().live, ...preps.view().ended, ...queue.list()].find((j) => j.id === id) ?? agents.get(id);
      if (listed) return listed;
      // ponytail: reads the whole history file, once per job a restart looks up.
      const line = ((await store.readText("queue/history.jsonl")) ?? "").split("\n").findLast((l) => l.includes(`"id":${JSON.stringify(id)}`));
      try {
        return line ? (JSON.parse(line) as Job) : null;
      } catch {
        return null;
      }
    },
    cancelJob: (id) => {
      for (const cancel of [renders.cancel.bind(renders), preps.cancel.bind(preps), queue.cancel.bind(queue), (j: string) => agents.cancel(j)]) {
        try {
          cancel(id);
          return;
        } catch {
          /* not this lane's, or it ended */
        }
      }
    },
    exists: (name) => {
      try {
        return existsSync(path.join(compositions.folder(name), "composition.json"));
      } catch {
        return false;
      }
    },
    compositionHead: async (name) => (await compositions.editHead(name))?.id ?? null,
    log: (m) => app.log.error(m),
  });
  registerWorkflows(app, store, conductor, workflowNodes, cutsDeps, prepWorkflows(store, prepRecipes, prepCatalog, options.prep?.prefer), (list) => stampNodes(list, prepCatalog, prepCatalog.machine));
  // A new file in a folder bound to a workflow starts a run of it with the recording as its input (ticket 271).
  library.wireWorkflows(async (id, recording) => {
    const workflow = await workflowOf(store, id);
    if (!workflow) throw new Error(`No workflow "${id}".`);
    // The file goes to the workflow's one open input that takes a recording (a composition input wraps it, 283).
    const open = Object.entries(workflow.inputs ?? {}).filter(([, kind]) => kind === "recording" || kind === "composition");
    // Several: the one plain recording input is the file's (Comedian set's composition input is for a stack, 295).
    const into = open.length === 1 ? open : open.filter(([, kind]) => kind === "recording");
    if (into.length !== 1) throw new Error(`"${id}" has ${open.length} open inputs that take a recording or composition; a bound folder needs exactly one.`);
    // A folder's arrival starts it: the engine's own (352).
    await conductor.run(workflow, { input: { [into[0]![0]]: { kind: "recording", id: recording } } }, { by: "engine", at: new Date().toISOString() });
  });

  const stopping = () => Object.assign(new Error("HomeStudio is closing."), { statusCode: 503 });
  let closing = false;
  let starting: Promise<void> | null = null;
  let reading: Promise<void> | null = null;

  const close = async () => {
    clearInterval(beat);
    // A start still going on is let finish what it is at: the queues are never half taken up.
    closing = true;
    library.stop();
    if (starting) await Promise.race([open.catch(() => undefined), starting.catch(() => undefined)]);
    else refused(stopping());
    await bridge.close();
    await conductor.stop();
    queue.stop();
    renders.stop();
    preps.stop();
    studies.stop();
    conversations.stopAll();
    commentPasses.close();
    recordRuns.stopAll();
    awake?.stop();
    agents.stop();
    stops.forEach((stop) => stop());
    board.stop();
    hub.closeAll();
    await app.close();
    // The recordings being read now, but never a drive that doesn't answer.
    if (reading) await Promise.race([reading, new Promise((yes) => setTimeout(yes, 2_000).unref())]);
    await agents.flush();
    await conversations.flush();
    // After the routes have closed, so a film queued while closing is written down too; then the next engine may take the store.
    await files.flush();
    await holds.flush();
    await files.release();
  };

  try {
    // After every route that declares a tool: it checks the nodes' tools are among them.
    registerNodes(app, operations.tools(true), prepCatalog, prepCatalog.machine);
    // A shell's routes are registered after the engine's own; find-my-way prefers a static route over the UI's wildcard either way, so a shell's /api route is never answered by the catch-all.
    for (const plugin of routes) await app.register(plugin);

    // The user's guide (docs/guide), linked from Settings: plain pages, read from the program's folder.
    app.get<{ Params: { page?: string } }>("/guide/:page?", async (req, reply) => {
      if (req.url.split("?")[0] === "/guide") return reply.redirect("/guide/");
      const page = (req.params.page || "index").replace(/\.html$/, "");
      if (!/^[a-z-]+$/.test(page)) return reply.code(404).send(notFound("No such page."));
      const html = await readFile(path.join(programFile("guide"), `${page}.html`), "utf8").catch(() => null);
      return html === null ? reply.code(404).send(notFound("No such page.")) : reply.type("text/html; charset=utf-8").send(html);
    });

    if (config.uiDist) {
      await app.register(fastifyStatic, { root: config.uiDist, wildcard: false });
      // Client-side routes get the app; an API route that doesn't exist stays a JSON 404.
      app.get("/*", (req, reply) =>
        req.url.startsWith("/api/") ? reply.code(404).send(notFound("No such API route.")) : reply.sendFile("index.html"),
      );
    }
  } catch (error) {
    // A shell's plugin threw: the caller never gets an engine to close, so close what was started.
    await close().catch(() => undefined);
    throw error;
  }

  const takeUp = async () => {
    // What a recording's list and the preps ask which modules run here.
    await timedPart(log, "prep", () => prepCatalog.scan());
    // Links in a composition's refs/ left by a run the last engine never ended (HomeStudio#116): no run holds any yet.
    await timedPart(log, "compositions", () => compositions.clearLeftoverRefs());
    if (closing) return;
    // Last, so an engine that failed to start never films what the last one left.
    await timedPart(log, "renders", async () => {
      queue.start(saved);
      await renders.start(saved);
      preps.start(saved);
    });
    // A model that came while the engine was off: what waited for it goes on.
    await models.settle();
    busy();
    // What an earlier start left queued waits for an agent, as the next job asked for takes it along.
    if (live.sessions) agents.start();
  };
  const start = () =>
    (starting ??= (async () => {
      try {
        await takeUp();
      } catch (error) {
        refused(error);
        throw error;
      }
      // Closed before the queues were taken up: nothing is let in, or it would be written over what they hold.
      if (closing) return refused(stopping());
      opened();
      // Behind the page, with nothing waiting on it: a list that needs a recording not read yet reads it itself.
      if (options.startLater) reading = timedPart(log, "library", () => library.readAll()).then(() => undefined, (error: unknown) => log.write("warn", "The library wasn't read at start", error));
      // After the lanes, so the jobs a run waits on are theirs again when it looks them up.
      await timedPart(log, "runs", () => conductor.start()).catch((error: unknown) => app.log.error(`Workflow runs weren't taken up: ${error instanceof Error ? error.message : String(error)}`));
    })());
  return { app, close, operations, start };
}

/** 352: the Exports page's buttons and its list, as tools. Holds and run-next stay the owner's (parity.ts). */
const JOB_TOOLS = {
  exports: {
    name: "exports", set: "runs",
    title: "Every render",
    description:
      "Every render of every composition, newest first, with the jobs that wait, run or ended without one: each with its composition, format, range, label, state, quality, its run (a workflow's), the cut it renders, who asked (`requestedBy`) and what made it (`madeBy`: a person, Claude by a tool, a run's item), and whether the composition changed since. Filter by `composition`, `format`, `state`, `batch`, `run` (a workflow run's id), `since` (ISO), `limit`.",
    effect: "read",
    args: { composition: "A composition's name.", format: "A format id: `9x16`.", batch: "The request several formats were rendered for.", run: "A workflow run's id: only what it made.", since: "ISO time: renders after it.", limit: "At most this many.", lineage: "Each shot's films back to the shot it was made from." },
  },
  renderAgain: {
    name: "render_again", set: "render",
    title: "Render again",
    description: "Renders a finished render again (`composition`, `format`, `id`, from `exports`): the same composition, format, range, label and size, at its quality or `quality`. Answers the new job.",
    openWorld: true,
    fixed: { requestedBy: "agent" },
    args: { composition: "Its composition.", format: "Its format.", id: "The render's id.", quality: "`draft`, `looks` or `delivery`; its own when left out.", full: "true: at the composition's own size (4K for a 2160x3840 one); false: 1080p. Its own when left out." },
  },
  retryRender: { name: "retry_render", set: "render", title: "Retry a render", description: "Renders a failed or cancelled render job again (its job id, from `exports`): a new job of the same request, which it answers.", openWorld: true, idempotent: false, fixed: { requestedBy: "agent" }, args: { id: "The render job's id." } },
  cancelRender: { name: "cancel_render", set: "render", title: "Cancel a render", description: "Destructive: stops a waiting or running render job (its id, from `exports`); a render that is done stays.", effect: "destroy", args: { id: "The render job's id." } },
  cancelFilm: { name: "cancel_film", set: "film", title: "Cancel a film", description: "Destructive: stops a waiting or running film job (its id, from `film`'s answer or `record_status`); what it filmed so far isn't kept.", effect: "destroy", args: { id: "The film job's id." } },
  cancelRecord: { name: "cancel_recording", set: "film", title: "Cancel a recording", description: "Destructive: stops the performance a producer is recording (`record`); nothing it recorded is kept.", effect: "destroy", args: { id: "The producer's id." } },
} satisfies Record<string, ToolDeclaration>;

const CHECK_TOOL: ToolDeclaration = {
  name: "check", set: "shots",
  title: "Check",
  description:
    "Asks the producer whether a recipe would film with these parameters, without filming. Answers ok and a list of problems, each naming " +
    "its parameter. Parameters left out take the recipe's defaults.",
  effect: "read",
  args: { parameters: "Parameter name to value, as `recipe` describes them." },
};

const FILM_TOOL: ToolDeclaration = {
  name: "film", set: "film",
  title: "Film a recipe",
  description:
    "Queues a film of a producer's recipe with these parameters (`check` them first), into the producer's shots folder as `shot` (a new name, or `<experiment>/<case>`): " +
    "it plays in the owner's app (a Unity Editor goes into Play mode), so film only what the edit needs and the owner wants. With `dry`, it's a verify: played without keeping footage, " +
    "answering whether each action was reached. Answers the job; `shots` and `add_shots` take the shot once it lands.",
  openWorld: true,
  fixed: { requestedBy: "agent" },
  args: { shot: "Where it lands in the shots folder: a new name, or `<experiment>/<case>`.", dry: "A verify: played, nothing kept.", parameters: "Parameter name to value, as `recipe` describes them." },
};

const RECORD_ID_WORDS = "A producer's id, from `producers`: one whose entry in the studio offers Record.";

const RECORD_TOOL: ToolDeclaration = {
  name: "record", set: "film",
  title: "Record a performance",
  description:
    "Starts a recording in a producer's recorder, as the studio's Record does, and answers at once with the run (state `recording`); it ends on its own when a scripted performance has played. " +
    "A scripted one (`script`, with `headless` for no window) needs no person; without a `script` the recorder opens its window and waits for the owner, so record unscripted only when he asks. " +
    "It keeps the performance and writes a recipe called `name` from it: follow the run with `record_status`, then `film` that recipe, `shots` lists the shot once it lands, and `create_composition` makes a composition of it. " +
    "`start` is one of the producer's places (catalog kind `place`, with its route's params) and `parameters` its fixture's, handed to the recorder as they are. " +
    "Refused with a 409 while the producer records or films already (one at a time), a 404 for a producer with no recorder.",
  openWorld: true,
  args: {
    id: RECORD_ID_WORDS,
    name: "The performance's and its recipe's name: lowercase letters, digits and single dashes, a new one.",
    about: "What it shows, in a sentence: the recipe's `about`.",
    script: "A scripted performance to play in place of a person's; what it names is the recorder's own.",
    headless: "Without a window: only a scripted performance can be played so.",
    start: "Where it starts: `{ place, params }`, a place from the producer's catalog.",
    parameters: "The producer's fixture parameters (a sample, a seed), as its recipes take them.",
  },
};

const RECORD_STATUS_TOOL: ToolDeclaration = {
  name: "record_status", set: "film",
  title: "Record run",
  description:
    "The producer's recording now, or its last: its `state` (`recording`, `done`, `cancelled`, `failed`), the clips and moments so far, and when it ended its `outcome` " +
    "(the performance kept and the recipe written, `clips` counted, or why nothing was). `{ ok: true }` and nothing more when it has had none since the engine started. Asked again until `state` is not `recording`.",
  args: { id: RECORD_ID_WORDS },
};

const VERIFY_ALL_TOOL: ToolDeclaration = {
  name: "verify_all", set: "film",
  title: "Verify every recipe",
  description:
    "Re-verifies every recipe of a producer against what is checked out: `check`s each recipe on its defaults, and queues a dry film (a verify: played in the owner's app, nothing kept) " +
    "for each that passes, named `verify-all-<run>/<recipe>`. Answers at once (202) with the `run` and, per recipe, its job (`jobs`) or the problems that refused it (`refused`); " +
    "follow the run with `verify_all_report`, asked again until its state is `done`. It plays every passing recipe one after another in the owner's app (a Unity Editor goes into Play mode), " +
    "so start it only when he wants the whole producer re-verified. Refused with a 404 for a producer that does not exist, a 503 when the producer cannot be asked.",
  openWorld: true,
  args: { id: "A producer's id, from `producers`." },
};

const VERIFY_ALL_REPORT_TOOL: ToolDeclaration = {
  name: "verify_all_report", set: "film",
  title: "Verify-all report",
  description:
    "Which recipes of a verify-all run still work and where the broken ones broke. Per recipe its `state`: `verified` (every action reached, with its `frames` and `beats`), " +
    "`failed` (its `firstFailure`: the `section` it failed in (stage, setup or clip), the clip, the action's `index` in its section, what it does and to whom, why, and a `residue` when its provider says the action is not version-proof; or a `message` when no action is to blame), " +
    "`refused` (check said no to its defaults: its `problems`, nothing was filmed), `running` or `queued`. The run's `state` is `running` until every recipe has ended. " +
    "A 404 for a producer or run that does not exist (a run is kept in memory until the engine stops).",
  args: { id: "A producer's id, from `producers`.", run: "The run's id, as `verify_all` answered it." },
};

const RENDER_TOOL: ToolDeclaration = {
  name: "render", set: "render",
  title: "Render",
  description:
    "Queues a render of a composition to MP4, one job per format (every format it has when `formats` is left out) and, once it speaks more than one language, per language, to check the result: `draft` is quick, `looks` for judging, `delivery` the final. " +
    "With `range`, only that part of it, in the composition's seconds (a scene's span, or what the owner marked). " +
    "A video bigger than 1080p comes out at a short edge of 1080 unless `full` is asked for, only when the owner says so (4K fills his disk). " +
    "Answers the jobs; the renders land beside the composition's.",
  openWorld: true,
  fixed: { requestedBy: "agent" },
  omit: ["run"],
  args: {
    composition: "A composition's name, from `composition` without a name.",
    label: "A word for this render.",
    formats: "Format ids, from `composition`'s formats.",
    languages: "Language tags, from `lines`: one job per format and language. Every language it speaks when left out.",
    range: "`{ from, to }`, seconds of the composition: only that part is rendered. The whole cut when left out.",
    full: "true to render at the composition's own size (4K for a 2160x3840 one), only when the owner asks for it; 1080p short edge when left out.",
  },
};
