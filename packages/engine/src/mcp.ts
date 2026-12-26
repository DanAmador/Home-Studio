import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as z from "zod/v4";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { type CreateTaskRequestHandlerExtra, InMemoryTaskStore, isTerminal, type TaskRequestHandlerExtra } from "@modelcontextprotocol/sdk/experimental/tasks";
import type { CallToolResult, ServerCapabilities, Task } from "@modelcontextprotocol/sdk/types.js";
import type { CatalogResponse, DescribeResponse, Producer, RecipeSpec } from "@homestudio/contract";
import type { DataColumn, JobsView, RenderJob, ShotSummary, ToolLine, ToolsView, WorkflowRunBrief } from "@homestudio/contract/api";
import { briefOf } from "./brief";
import type { ResolvedProducer } from "./config";
import { ContractViolation, ProducerUnavailable } from "./errors";
import { hyperframesSnapshot } from "./compositions/check";
import { CompositionError, type Compositions } from "./compositions/compositions";
import type { Operations } from "./operations";
import { ONLY_A_PERSON, onlyAPerson } from "./parity";
import type { ProducerFiles } from "./producer-files";
import { type EditScope, parseScope, ScopeError, scopeText } from "./scope";
import { readShotDetail, recipeLabel, scanShots, shotFile } from "./shots";
import { parseToolSets, TOOL_SET_NAMES, TOOL_SET_TITLES, type ToolSet, ToolSetError } from "./tool-sets";

/**
 * HomeStudio's MCP server at `/mcp`, for a local agent session (`claude -p`) that suggests a
 * recipe's variations. It only reads: what the producers describe, their catalogs, their shots,
 * the experiments in the store, and `check`, which never films. It names no platform: everything
 * comes through the Producer contract and the engine's own readers.
 *
 * Stateless Streamable HTTP with JSON answers: each POST gets its own server and transport, so
 * nothing is kept between calls and no stream is held open. The one thing kept is the tasks (466):
 * a client that says it watches tasks gets one for a long job (a run, a render, a transcription),
 * held in the engine process, so the POSTs that ask after it find it whichever server answers them.
 */

/** What the MCP server reads, all of it the engine's own. */
export interface McpSources {
  producers: ResolvedProducer[];
  files: ProducerFiles;
  /** The Producer the engine made for a configured producer. */
  producer(id: string): Producer | undefined;
  /** The engine's remembered `describe` and `catalog`, so an agent asking often doesn't ask the producer each time. */
  describe(id: string, producer: Producer): Promise<DescribeResponse>;
  catalog(id: string, producer: Producer): Promise<CatalogResponse>;
  /** The store's compositions: read on `/mcp`, edited on `/mcp/compose` (a compose job's session). */
  compositions?: Compositions;
  /** The tools declared on the engine's routes (HomeStudio#107): the reads on both endpoints, every one on `/mcp/compose`. */
  operations?: Operations;
}

const INSTRUCTIONS =
  "HomeStudio MCP — Producers: `producers`, `recipe`, `catalog`, `check`, `shots`, `shot_brief`, `film`. " +
  "Runs: `nodes`, `plan_run`, `run_workflow`, `runs`, `run_status`, `check_workflow`, `save_workflow`. " +
  "Library: `library`, `prep`, `recording_tracks`, `track_query`, `track_lines`, `cut_bits`. " +
  "Cuts: `cuts`, `add_cut`, `edit_cut_edges`, `set_cut_state`, `render_cut`. " +
  "Compose: `composition`, `timeline`, `script`, `studio_state`, `mention`, `set_cue`, `set_camera`, `render`, `undo`.";

/** The tools written in this file rather than on a route, each with its title: all of them read. The first five are in the set `shots`, the last two in `studio`. */
const OWN_TOOLS = {
  producers: "Producers",
  recipe: "Recipe",
  catalog: "Catalog",
  shots: "Shots",
  shot_brief: "Shot brief",
  composition: "Composition",
  snapshot: "Look at a format",
} as const;
const OWN_STUDIO: ReadonlySet<string> = new Set(["composition", "snapshot"]);

/** What Claude can do, for a page (`GET /api/tools`): every tool `/mcp/compose` lists, under its group, and what only a person can do. */
export function toolsView(operations: Operations): ToolsView {
  const own = Object.entries(OWN_TOOLS).map(([name, title]): ToolLine => ({ name, title, group: OWN_STUDIO.has(name) ? "studio" : "shots", does: "reads", undo: false }));
  const declared = operations.tools(true).map((t): ToolLine => ({ name: t.name, title: t.title, group: t.set, does: t.readOnly ? "reads" : t.annotations.destructiveHint ? "deletes" : "changes", undo: t.undo }));
  return {
    groups: TOOL_SET_NAMES.map((id) => ({ id, title: TOOL_SET_TITLES[id] })),
    tools: [...own, ...declared],
    onlyYou: onlyAPerson(),
  };
}

const SHOTS_LIMIT = 50;
const CATALOG_LIMIT = 50;
const TEXT_CUT = 80;

/** A question the tools can't answer: an unknown producer, recipe, kind or shot. Its message lists what there is. */
class NotFound extends Error {}

/**
 * Answers `/mcp`, read-only, and `/mcp/compose`, the same tools plus the ones that edit a composition,
 * for a compose job's session (issue #30). GET and DELETE are a 405: a stateless server has no stream
 * to open or session to end.
 */
export function registerMcp(app: FastifyInstance, sources: McpSources): Assistants {
  const assistants: Assistants = new Map();
  const tasks: Tasks = { store: new EngineTasks(), app, closed: false };
  app.addHook("onClose", async () => {
    tasks.closed = true;
    tasks.store.cleanup();
  });
  // `/mcp/assistant` is `/mcp/compose` for the tools a person connects (connect-an-assistant page, ships 469): the studio's own agents use the other two, so only this one shows as connected.
  for (const [url, write] of [["/mcp", false], ["/mcp/compose", true], [ASSISTANT_PATH, true]] as const) {
    app.post(url, (req, reply) => {
      if (url === ASSISTANT_PATH) noteAssistant(assistants, req);
      return handle(req, reply, sources, write, tasks);
    });
    app.route({
      method: ["GET", "DELETE"],
      url,
      handler: (_req, reply) =>
        reply.code(405).header("allow", "POST").send({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }),
    });
  }
  return assistants;
}

/** The path an assistant is pointed at. */
export const ASSISTANT_PATH = "/mcp/assistant";

/** Each client's name (what it said in `initialize`, else its user agent) and when it last asked. */
export type Assistants = Map<string, string>;

function noteAssistant(assistants: Assistants, req: FastifyRequest): void {
  const body = req.body as { params?: { clientInfo?: { name?: unknown } } } | undefined;
  const said = body?.params?.clientInfo?.name;
  const agent = String(req.headers["user-agent"] ?? "").split(/[\s/]/)[0];
  const name = typeof said === "string" && said ? said : agent || "an assistant";
  assistants.set(name, new Date().toISOString());
}

/**
 * One POST: a fresh server and transport answer it, then both close. `/mcp/compose?scope=<composition>:<slot>[,<slot>][@<start>-<end>]`
 * holds the session's edits to that clip (scope.ts): reads stay open, a write outside it is refused. `?tools=runs,cut` (on any
 * of the endpoints) lists only those sets' tools (tool-sets.ts); without it, every tool.
 */
async function handle(req: FastifyRequest, reply: FastifyReply, sources: McpSources, write: boolean, tasks: Tasks): Promise<FastifyReply> {
  const query = req.query as { scope?: unknown; tools?: unknown } | undefined;
  const said = query?.scope;
  let scope: EditScope | undefined;
  let sets: Set<ToolSet> | undefined;
  try {
    if (write && typeof said === "string" && said) scope = parseScope(said);
    sets = parseToolSets(query?.tools);
  } catch (error) {
    if (error instanceof ScopeError || error instanceof ToolSetError) return reply.code(400).send({ jsonrpc: "2.0", error: { code: -32602, message: error.message }, id: null });
    throw error;
  }
  const server = buildServer(sources, write, req.headers.host ?? "127.0.0.1", scope, sets, { tasks, plainCall: isPlainCall(req.body) });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(toRequest(req), { parsedBody: req.body });
    reply.code(response.status);
    response.headers.forEach((value, name) => {
      if (name.toLowerCase() !== "content-length") reply.header(name, value);
    });
    const text = response.body ? await response.text() : undefined;
    return reply.send(text && isToolsList(req.body) ? compactToolsList(text) : text);
  } finally {
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

/** The POST asks for `tools/list`. */
function isToolsList(body: unknown): boolean {
  const item = (m: unknown) => (m as { method?: unknown } | null)?.method === "tools/list";
  return Array.isArray(body) ? body.some(item) : item(body);
}

const OMIT_PROP_DESC = new Set([
  "answers", "name", "slot", "producer", "recipe", "title", "about", "text", "from", "to", "start", "end", "duration", "run", "item", "node",
  "id", "kind", "format", "formats", "language", "languages", "folder", "file", "recording", "q", "limit", "tags", "url", "label",
  "width", "height", "volume", "gain", "fadeIn", "fadeOut", "muted", "solo", "voice", "duck", "rate", "speed", "hold", "head",
  "index", "path", "step", "preset", "project", "brand", "quality", "replace", "confirm", "apply", "edited", "force", "stale", "recursive", "link", "full",
]);

function stripSchemaWireBoilerplate(node: unknown, propName?: string): unknown {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((v) => stripSchemaWireBoilerplate(v));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "$schema" || (k === "additionalProperties" && v === false)) continue;
    if (k === "description" && typeof v === "string") {
      if (propName && OMIT_PROP_DESC.has(propName)) continue;
      if (v.length <= 36) {
        out[k] = v;
      } else {
        const clean = v.replace(/\s+/g, " ").trim();
        const dot = clean.indexOf(". ");
        const semi = clean.indexOf("; ");
        const stop = dot > 5 && dot <= 36 ? dot + 1 : semi > 5 && semi <= 36 ? semi : -1;
        out[k] = stop > 0 ? clean.slice(0, stop) : `${clean.slice(0, 35).trim()}…`;
      }
    } else if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, stripSchemaWireBoilerplate(pv, pk)]));
    } else {
      out[k] = stripSchemaWireBoilerplate(v);
    }
  }
  return out;
}

function compactToolsList(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    const shrinkResult = (msg: unknown) => {
      const tools = (msg as { result?: { tools?: Record<string, unknown>[] } } | null)?.result?.tools;
      if (!Array.isArray(tools)) return;
      for (const t of tools) {
        delete t.title;
        // What a tool that says nothing means by the protocol.
        if ((t.execution as { taskSupport?: string } | undefined)?.taskSupport === "forbidden") delete t.execution;
        if (t.inputSchema) t.inputSchema = stripSchemaWireBoilerplate(t.inputSchema);
        if (t.outputSchema) t.outputSchema = stripSchemaWireBoilerplate(t.outputSchema);
      }
    };
    if (Array.isArray(parsed)) parsed.forEach(shrinkResult);
    else shrinkResult(parsed);
    return JSON.stringify(parsed);
  } catch {
    return text;
  }
}

/** Fastify's request as the web Request the transport reads; its body is passed already parsed. */
function toRequest(req: FastifyRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return new Request(`http://${req.headers.host ?? "127.0.0.1"}${req.url}`, { method: req.method, headers });
}

/** Typed output schemas for the 9 tools agents chain most (465); HTTP routes stay unchanged. */
const CHAINED_OUTPUT_SCHEMAS: Record<string, z.ZodObject> = {
  runs: z.looseObject({ runs: z.array(z.looseObject({ id: z.string(), workflow: z.string(), state: z.string() })) }),
  run_status: z.looseObject({ id: z.string(), state: z.string() }),
  plan_run: z.looseObject({ items: z.array(z.unknown()), claude: z.looseObject({ calls: z.number(), cap: z.number() }), waiting: z.array(z.string()) }),
  nodes: z.looseObject({ nodes: z.array(z.looseObject({ id: z.string() })) }),
  timeline: z.looseObject({ composition: z.string(), seconds: z.number(), scenes: z.array(z.unknown()) }),
  script: z.looseObject({ composition: z.string(), seconds: z.number(), moments: z.array(z.unknown()) }),
  track_lines: z.looseObject({ recording: z.string(), total: z.number(), lines: z.array(z.string()) }),
  cuts: z.looseObject({ source: z.string(), ranges: z.array(z.unknown()), cuts: z.array(z.unknown()) }),
  library: z.looseObject({ folders: z.array(z.looseObject({ name: z.string(), recordings: z.array(z.unknown()) })) }),
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

/** The engine's tasks, and whether this POST calls a tool without asking for a task (it is then served today's answer). */
interface TaskContext {
  tasks: Tasks;
  plainCall: boolean;
}

function buildServer(sources: McpSources, write: boolean, host: string, scope?: EditScope, sets?: ReadonlySet<ToolSet>, context?: TaskContext): McpServer {
  const base = write ? `${INSTRUCTIONS} ${COMPOSE_INSTRUCTIONS}${scope ? ` ${scopeInstructions(scope)}` : ""}` : INSTRUCTIONS;
  const instructions = sets ? `${base} ${setsInstructions(sets)}` : base;
  const server = new McpServer(
    { name: "homestudio", version: "0.1.0" },
    context ? { instructions, capabilities: TASK_CAPABILITIES, taskStore: context.tasks.store } : { instructions },
  );
  /** This file's own tools are each in a set too: left out when the session asked for other sets. */
  const wants = (set: ToolSet) => !sets || sets.has(set);
  const producerArg = z.string().describe("Producer id.");
  const recipeArg = z.string().describe("Recipe name.");

  /** The configured producer and the Producer that answers for it. */
  const find = (id: string) => {
    const configured = sources.producers.find((p) => p.id === id);
    const producer = sources.producer(id);
    if (!configured || !producer) throw new NotFound(`No producer "${id}". There are: ${list(sources.producers.map((p) => p.id))}.`);
    return { configured, producer };
  };
  const describe = (id: string) => {
    const { producer } = find(id);
    return sources.describe(id, producer);
  };

  if (wants("shots"))
    server.registerTool(
      "producers",
      { title: OWN_TOOLS.producers, description: "The producers HomeStudio films with: id, name and the adapter that drives each.", inputSchema: {}, annotations: READ_ONLY },
      () => answer(async () => sources.producers.map((p) => ({ id: p.id, name: p.name, adapter: p.adapter }))),
    );

  if (wants("shots"))
    server.registerTool(
      "recipe",
      {
        title: OWN_TOOLS.recipe,
        description:
          "List a producer's recipes (omit `name`), or inspect one recipe's parameters, parameter rules, and value types.",
        inputSchema: { producer: producerArg, name: recipeArg.optional() },
        annotations: READ_ONLY,
      },
      ({ producer, name }) =>
        answer(async () => {
          const described = await describe(producer);
          if (name === undefined) return described.recipes.map((r) => ({ name: r.name, about: r.about, parameters: r.parameters.map((p) => p.name) }));
          const recipe = recipeIn(described.recipes, name);
          return { recipe, valueTypes: described.valueTypes };
        }),
    );

  if (wants("shots"))
    server.registerTool(
      "catalog",
      {
        title: OWN_TOOLS.catalog,
        description: "Search catalog entries a recipe's `entry`/`entries` parameters accept, filtered by `kind` and `search`, with kind counts.",
        inputSchema: {
          producer: producerArg,
          kind: z.string().optional().describe("Filter by kind."),
          search: z.string().optional().describe("Case-insensitive match on id, title, or tag."),
          limit: z.number().int().min(1).max(500).optional().describe(`Max entries (default ${CATALOG_LIMIT}).`),
        },
        annotations: READ_ONLY,
      },
      ({ producer, kind, search, limit = CATALOG_LIMIT }) =>
        answer(async () => {
          const catalog = await sources.catalog(producer, find(producer).producer);
          if (kind !== undefined && !Object.hasOwn(catalog.kinds, kind)) throw new NotFound(`No kind "${kind}". There are: ${list(Object.keys(catalog.kinds))}.`);
          const needle = search?.toLowerCase();
          const matches = catalog.entries.filter(
            (e) => (kind === undefined || e.kind === kind) && (needle === undefined || [e.id, e.title, ...e.tags].some((t) => t.toLowerCase().includes(needle))),
          );
          const kinds = Object.entries(catalog.kinds).map(([name, k]) => ({
            kind: name,
            title: k.title,
            nameBy: k.nameBy,
            entries: catalog.entries.filter((e) => e.kind === name).length,
          }));
          const entries = matches.slice(0, limit).map(({ kind, id, title, text, tags, facts }) => ({ kind, id, title, text, tags, facts }));
          return { kinds, matched: matches.length, entries };
        }),
    );

  if (wants("shots"))
    server.registerTool(
      "shots",
      {
        title: OWN_TOOLS.shots,
        description:
          "Filmed shots. Pass `recipe` to list shots newest first (id, parameters, experiment, case, review, marks), or `id` for one shot's manifest, health, marks, and data-track column summary.",
        inputSchema: {
          producer: producerArg,
          recipe: recipeArg.optional(),
          id: z.string().optional().describe("Shot id (`name` or `experiment/case`); omit `recipe`."),
          limit: z.number().int().min(1).max(500).optional().describe(`With \`recipe\`: max shots (default ${SHOTS_LIMIT}).`),
        },
        annotations: READ_ONLY,
      },
      ({ producer, recipe, id, limit = SHOTS_LIMIT }) =>
        answer(async () => {
          const { configured } = find(producer);
          if (id !== undefined) {
            const detail = await readShotDetail(configured, id, await sources.files.context(producer));
            if (!detail) throw new NotFound(`No shot "${id}" in ${producer}.`);
            const rows = detail.columns.length ? await dataRows(configured, id) : [];
            const { shot, manifest, experiment } = detail;
            return {
              shot: { id: shot.id, review: shot.review, experiment: shot.group, case: shot.case, values: shot.values, health: shot.health },
              manifest,
              experiment,
              marks: await sources.files.marks(producer, id).catch((error: Error) => ({ unreadable: error.message })),
              data: { rows: detail.rows, columns: detail.columns.map((c) => columnSummary(c, rows)) },
            };
          }
          if (recipe === undefined) throw new NotFound("Give `recipe` to list its shots, or `id` for one shot.");
          const scanned = await scanShots(configured, await sources.files.context(producer));
          const made = scanned.shots.filter((s) => s.recipe !== null && sameRecipe(s.recipe, recipe)).sort(newestFirst);
          const shots = await Promise.all(made.slice(0, limit).map((s) => shotLine(configured, s, sources.files)));
          return { recipe, matched: made.length, shots };
        }),
    );

  if (wants("shots"))
    server.registerTool(
      "shot_brief",
      {
        title: OWN_TOOLS.shot_brief,
        description:
          "What a filmed shot did in seconds: clip copy, actions (verb, target, words, box), beats, tracked regions, and pinned marks (case-pinned marks carry onto newer shots).",
        inputSchema: { producer: producerArg, id: z.string().describe("Shot id (`name` or `experiment/case`).") },
        annotations: READ_ONLY,
      },
      ({ producer, id }) =>
        answer(async () => {
          const { configured } = find(producer);
          const manifestFile = await shotFile(configured, id, "manifest");
          if (!manifestFile) throw new NotFound(`No shot "${id}" in ${producer}.`);
          const [manifest, rows, marks] = await Promise.all([readJson(manifestFile), dataRows(configured, id), sources.files.marks(producer, id).catch(() => [])]);
          return briefOf({ producer, shot: id, manifest, rows, marks });
        }),
    );

  if (sources.compositions) compositionTools(server, sources.compositions, write, sets);
  // Each declared on its route and served by calling it: its answer is the route's, a refusal its error.
  for (const tool of sources.operations?.tools(write, sets) ?? []) {
    const outputSchema = CHAINED_OUTPUT_SCHEMAS[tool.name];
    const config = {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(outputSchema ? { outputSchema } : {}),
      annotations: tool.annotations,
    };
    const watch = WATCHED.get(tool.name);
    // A long job's tool says it takes a task (466); a call that asks for none is served as before, answering at once.
    if (context && watch !== undefined && !context.plainCall) {
      const { tasks } = context;
      server.experimental.tasks.registerToolTask(tool.name, { ...config, execution: { taskSupport: "optional" } }, {
        createTask: async (args: unknown, extra: CreateTaskRequestHandlerExtra) => {
          const task = await extra.taskStore.createTask({ ttl: Math.max(extra.taskRequestedTtl ?? 0, TASK_TTL), pollInterval: TASK_POLL });
          void follow(tasks, task.taskId, () => tool.call(args as Record<string, unknown>, host, scope), watch, host);
          return { task };
        },
        getTask: (_args: unknown, extra: TaskRequestHandlerExtra) => extra.taskStore.getTask(extra.taskId),
        getTaskResult: async (_args: unknown, extra: TaskRequestHandlerExtra) => (await extra.taskStore.getTaskResult(extra.taskId)) as CallToolResult,
      });
      continue;
    }
    server.registerTool(tool.name, config, async (args: Record<string, unknown>) => routeResult(await tool.call(args, host, scope), Boolean(outputSchema)));
  }
  return server;
}

/** A route's answer as its tool's: a refusal as its error, anything else as its JSON (plus structuredContent when typed). */
function routeResult({ status, body }: { status: number; body: unknown }, structured = false): CallToolResult {
  if (status >= 400) {
    const refusal = (body ?? {}) as { error?: string; message?: string };
    return failure(refusal.error ?? `http_${status}`, refusal.message ?? JSON.stringify(body));
  }
  const text = body === null ? JSON.stringify({ ok: true }) : typeof body === "string" ? body : JSON.stringify(body);
  if (!structured) return { content: [{ type: "text", text }] };
  const structuredContent = Array.isArray(body)
    ? { runs: body }
    : body && typeof body === "object"
      ? (body as Record<string, unknown>)
      : { value: body };
  return { content: [{ type: "text", text }], structuredContent };
}

// ---- tasks (466) ----------------------------------------------------------------------------------------------------

/**
 * MCP's tasks (experimental in the SDK): a client that says so in its call gets a task at once, and the job's end through
 * `tasks/get` and `tasks/result`, which it watches itself (Claude Code backgrounds the call), instead of polling `run_status`.
 * Every POST has a server of its own, so the tasks live here, one store per engine.
 */
const TASK_CAPABILITIES: ServerCapabilities = { tasks: { cancel: {}, requests: { tools: { call: {} } } } };
/** How long a task is kept: at least this from when it starts, whatever shorter the client asked (a run may wait days on a Review); then as long again after it ends. */
const TASK_TTL = 24 * 60 * 60 * 1000;
/** How often a client is told to ask after it. */
const TASK_POLL = 2000;
/** How long one look at a run waits for a change, and the wait between looks at the render lane. */
const RUN_HOLD_SECONDS = 10;
const JOBS_EVERY_MS = 1000;

/** The engine's task store, which says when a client cancels a task so its job is stopped too. */
class EngineTasks extends InMemoryTaskStore {
  private readonly stops = new Map<string, () => void>();
  onCancel(taskId: string, stop: () => void): void {
    this.stops.set(taskId, stop);
  }
  forget(taskId: string): void {
    this.stops.delete(taskId);
  }
  override async updateTaskStatus(taskId: string, status: Task["status"], statusMessage?: string, sessionId?: string): Promise<void> {
    await super.updateTaskStatus(taskId, status, statusMessage, sessionId);
    if (status !== "cancelled") return;
    const stop = this.stops.get(taskId);
    this.stops.delete(taskId);
    stop?.();
  }
}

interface Tasks {
  store: EngineTasks;
  app: FastifyInstance;
  /** The engine stopped: the jobs' watchers stop too. */
  closed: boolean;
}

/** An engine route asked from inside, as a tool's call is. */
type Ask = (method: "GET" | "POST", url: string) => Promise<{ status: number; body: unknown }>;

/** How a job's end is watched, from what its tool answered; null when that answer is its end (a transcription answers its words). */
interface Watch {
  /** Its end: the answer the task gives, and whether it failed. Null when the task was cancelled or the engine stopped. */
  end(answer: unknown, ask: Ask, note: (words: string) => Promise<void>, over: () => Promise<boolean>): Promise<{ failed: boolean; answer: unknown } | null>;
  /** Stops the job when the client cancels its task. */
  stop(answer: unknown, ask: Ask): Promise<void>;
}

const RUN_ENDED = new Set(["done", "failed", "cancelled"]);

/** A run, watched with its short status (462) held until it changes; it ends as that short answer. Parked on a Review, it stays working and says so. */
const watchRun: Watch = {
  async end(answer, ask, note, over) {
    const id = (answer as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return { failed: false, answer };
    for (;;) {
      if (await over()) return null;
      const { status, body } = await ask("GET", `/api/workflow-runs/${encodeURIComponent(id)}?brief=true&wait_seconds=${RUN_HOLD_SECONDS}`);
      if (status >= 400) return { failed: true, answer: body };
      const brief = body as WorkflowRunBrief;
      if (RUN_ENDED.has(brief.state)) return { failed: brief.state !== "done", answer: brief };
      await note(runWords(brief));
    }
  },
  async stop(answer, ask) {
    const id = (answer as { id?: unknown } | null)?.id;
    if (typeof id === "string") await ask("POST", `/api/workflow-runs/${encodeURIComponent(id)}/cancel`);
  },
};

function runWords(brief: WorkflowRunBrief): string {
  const counts = Object.entries(brief.counts).map(([state, n]) => `${n} ${state}`).join(", ");
  const parked = brief.parked.length ? `; waiting on the owner: ${brief.parked.map((p) => p.id).join(", ")}` : "";
  const running = brief.running.find((r) => r.progress?.percent !== undefined);
  const progress = running ? `; ${running.id} ${Math.round(running.progress!.percent!)}%` : "";
  return `${brief.state}: ${counts}${progress}${parked}`;
}

/** A render's jobs, watched in the render lane until every one has ended; it ends as their states, render ids and errors. */
const watchRenders: Watch = {
  async end(answer, ask, note, over) {
    const ids = new Set(jobsOf(answer).map((j) => j.id));
    if (!ids.size) return { failed: false, answer };
    for (;;) {
      if (await over()) return null;
      const { status, body } = await ask("GET", "/api/jobs");
      if (status >= 400) return { failed: true, answer: body };
      const view = body as JobsView;
      const live = view.lanes.renders.filter((j) => ids.has(j.id));
      if (!live.length) {
        const ended = view.ended.filter((j): j is RenderJob => j.kind === "render" && ids.has(j.id));
        const jobs = [...ids].map((id) => {
          const j = ended.find((e) => e.id === id);
          return j ? { id, composition: j.composition, format: j.format, render: j.render, state: j.state, error: j.error, ...(j.warning ? { warning: j.warning } : {}) } : { id, state: "unknown" };
        });
        return { failed: jobs.some((j) => j.state !== "done"), answer: { jobs } };
      }
      await note(live.map((j) => `${j.format ?? j.composition} ${j.state}${j.progress ? ` ${Math.round(j.progress.percent)}% ${j.progress.phase}` : ""}`).join("; "));
      await pause(JOBS_EVERY_MS);
    }
  },
  async stop(answer, ask) {
    for (const job of jobsOf(answer)) await ask("POST", `/api/render-jobs/${encodeURIComponent(job.id)}/cancel`);
  },
};

const jobsOf = (answer: unknown): RenderJob[] => [answer].flat().filter((j): j is RenderJob => typeof (j as RenderJob | null)?.id === "string");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/** The tools that take a task, each with how its job's end is watched. */
const WATCHED = new Map<string, Watch | null>([
  ["run_workflow", watchRun],
  ["render", watchRenders],
  ["transcribe", null],
]);

/** What a failed result says, short: its `message` (a refusal's), else its text. */
function failedWords(result: CallToolResult): string {
  const text = (result.content[0] as { text?: string } | undefined)?.text ?? "";
  try {
    const said = JSON.parse(text) as { message?: unknown; state?: unknown; failed?: { id: string; error?: string }[] };
    if (typeof said.message === "string") return said.message;
    if (Array.isArray(said.failed) && said.failed.length) return `${String(said.state)}: ${said.failed.map((f) => `${f.id}${f.error ? ` (${f.error})` : ""}`).join(", ")}`;
  } catch {
    // Not JSON: its text as it is.
  }
  return text.slice(0, 500);
}

/** The POST is a call of a tool that doesn't ask for a task: a client without tasks, or one that chose to wait. */
function isPlainCall(body: unknown): boolean {
  const message = body as { method?: unknown; params?: { task?: unknown } } | null;
  return !Array.isArray(body) && message?.method === "tools/call" && !message.params?.task;
}

/** Starts the job, watches it to its end and stores that as the task's result; a task cancelled meanwhile stops the job and keeps no result. */
async function follow(tasks: Tasks, taskId: string, start: () => Promise<{ status: number; body: unknown }>, watch: Watch | null, host: string): Promise<void> {
  const { store, app } = tasks;
  const ask: Ask = async (method, url) => {
    const res = await app.inject({ method, url, headers: { host } });
    let body: unknown = null;
    try {
      body = res.body ? JSON.parse(res.body) : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body };
  };
  const over = async () => tasks.closed || (await store.getTask(taskId).then((t) => !t || isTerminal(t.status)));
  let noted = "";
  const note = async (words: string) => {
    if (words === noted) return;
    noted = words;
    await store.updateTaskStatus(taskId, "working", words).catch(() => undefined);
  };
  let result: CallToolResult;
  let failed: boolean;
  try {
    const started = await start();
    result = routeResult(started);
    failed = result.isError === true;
    if (!failed && watch) {
      store.onCancel(taskId, () => void watch.stop(started.body, ask).catch(() => undefined));
      // The client may have cancelled while the job was being started.
      if (await over()) {
        if (!tasks.closed) await watch.stop(started.body, ask).catch(() => undefined);
        return;
      }
      const end = await watch.end(started.body, ask, note, over);
      if (!end) return;
      result = { ...(end.failed ? { isError: true } : {}), content: [{ type: "text", text: JSON.stringify(end.answer) }] };
      failed = end.failed;
    }
  } catch (error) {
    if (tasks.closed) return;
    result = failure("task_failed", error instanceof Error ? error.message : String(error));
    failed = true;
  } finally {
    store.forget(taskId);
  }
  if (await over()) return;
  // A failed task's words are in its status too: a client may read only that (the SDK's own does).
  if (failed) await note(failedWords(result));
  await store.storeTaskResult(taskId, failed ? "failed" : "completed", result).catch(() => undefined);
}

const COMPOSE_INSTRUCTIONS =
  "Compose tools edit compositions atomically (each supports `undo`/`redo`). Read with `timeline`, `script`, `studio_state`, `mention`. " +
  "Library tracks and words: `recording_tracks`, `track_query`, `track_lines`, `cut_bits`, `cut_words`, `recut`, `cuts`. " +
  "Runs: watch with `run_status` (`since`/`wait_seconds`), never poll. " +
  `${ONLY_A_PERSON}; deletes and holds are the owner's too.`;

const setsInstructions = (sets: ReadonlySet<ToolSet>) =>
  `This session loaded only the tool sets ${[...sets].join(", ")}: a tool named above that isn't listed is in another set, and isn't here.`;

const scopeInstructions = (scope: EditScope) =>
  `This session is held to ${scopeText(scope)}: the composition "${scope.composition}", its scene${scope.slots.length > 1 ? "s" : ""} ${scope.slots.join(", ")}${scope.range ? `, ${scope.range.start}–${scope.range.end} s of the cut` : ""}. ` +
  "Everything reads as usual; an edit of anything else (another scene, another composition, the whole cut's order, sound or formats, a comment on another clip, an undo of someone else's change) is refused as `out_of_scope`.";

/** The compositions, to read; with `write`, the tools that edit one. Every edit answers with the composition as it is after it. */
function compositionTools(server: McpServer, compositions: Compositions, write: boolean, sets?: ReadonlySet<ToolSet>): void {
  // Both are in `studio`.
  if (sets && !sets.has("studio")) return;
  const nameArg = z.string().describe("Composition name.");
  const edit = (run: () => Promise<unknown>) =>
    answer(async () => {
      try {
        return await run();
      } catch (error) {
        if (error instanceof CompositionError) throw new NotFound(error.message);
        throw error;
      }
    });

  server.registerTool(
    "composition",
    {
      title: OWN_TOOLS.composition,
      description:
        "List compositions (omit `name`), or inspect one in full: metadata, shots, cues, cue elements, variables, marksChanged, and formats.",
      inputSchema: { name: nameArg.optional() },
      annotations: READ_ONLY,
    },
    ({ name }) => edit(() => (name === undefined ? compositions.list() : compositions.read(name))),
  );
  // narration_brief is a route's tool now (GET /api/compositions/:name/narration), so a workflow run's step can call it too.
  if (!write) return;

  server.registerTool(
    "snapshot",
    {
      title: OWN_TOOLS.snapshot,
      description: "Render PNG frames of a composition format (`16x9`, `9x16`, …) at given seconds into `.hyper/snapshots/`.",
      inputSchema: { name: nameArg, format: z.string().optional().describe("Format id; default is index."), at: z.array(z.number().min(0)).min(1).max(6).describe("Seconds to capture.") },
      annotations: READ_ONLY,
    },
    ({ name, format, at }) => edit(() => compositions.snapshot(name, format, at, hyperframesSnapshot)),
  );
}

/** A tool's answer as compact JSON; a refusal, a contract fault or a miss as an error result the agent can read. */
async function answer(run: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await run()) }] };
  } catch (error) {
    if (error instanceof ProducerUnavailable) return failure(error.refusal, error.message);
    if (error instanceof ContractViolation) return failure("contract_violation", error.message);
    if (error instanceof NotFound) return failure("not_found", error.message);
    throw error;
  }
}

function failure(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: code, message }) }] };
}

const list = (names: string[]) => names.map((n) => `"${n}"`).join(", ") || "none";

/** Older manifests name a recipe by its script path, so `ShootingRange` and `.../ShootingRange.cs` are one recipe. */
function sameRecipe(a: string, b: string): boolean {
  return a === b || recipeLabel(a) === recipeLabel(b);
}

function recipeIn(recipes: RecipeSpec[], name: string): RecipeSpec {
  const recipe = recipes.find((r) => r.name === name) ?? recipes.find((r) => sameRecipe(r.name, name));
  if (!recipe) throw new NotFound(`No recipe "${name}". There are: ${list(recipes.map((r) => r.name))}.`);
  return recipe;
}

const newestFirst = (a: ShotSummary, b: ShotSummary) => (b.filmedAt ?? "").localeCompare(a.filmedAt ?? "") || a.id.localeCompare(b.id);

/** One shot as `shots` lists it: its parameters from its manifest, its marks counted. */
async function shotLine(producer: ResolvedProducer, shot: ShotSummary, files: ProducerFiles) {
  const [manifest, marks] = await Promise.all([
    readJson(await shotFile(producer, shot.id, "manifest")),
    files.marks(producer.id, shot.id).then((m) => m.length, () => null),
  ]);
  return {
    id: shot.id,
    filmedAt: shot.filmedAt,
    parameters: (manifest as { parameters?: unknown } | null)?.parameters ?? null,
    experiment: shot.group,
    case: shot.case,
    values: shot.values,
    review: shot.review,
    marks,
    health: shot.health.map((h) => h.code),
  };
}

async function readJson(file: string | null): Promise<unknown> {
  if (!file) return null;
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/** The shot's data rows, read only to summarize them. `readShotDetail` has already checked them against the schema. */
async function dataRows(producer: ResolvedProducer, id: string): Promise<Record<string, unknown>[]> {
  const rows = await readJson(await shotFile(producer, id, "data"));
  return Array.isArray(rows) ? rows : [];
}

/** A column in a few numbers: where it starts and ends, its range, or how often it is true. */
function columnSummary(column: DataColumn, rows: Record<string, unknown>[]) {
  const { name, type, constant } = column;
  const values = rows.map((r) => r[name]);
  if (type === "number") {
    const numbers = values.filter((v): v is number => typeof v === "number");
    return { name, type, constant, min: column.min, max: column.max, first: numbers[0] ?? null, last: numbers.at(-1) ?? null };
  }
  if (type === "boolean") {
    const flags = values.filter((v): v is boolean => typeof v === "boolean");
    const share = flags.length ? Math.round((flags.filter(Boolean).length / flags.length) * 1000) / 1000 : null;
    return { name, type, constant, trueShare: share };
  }
  if (type === "text") {
    const texts = values.filter((v): v is string => typeof v === "string").map((t) => (t.length > TEXT_CUT ? `${t.slice(0, TEXT_CUT)}…` : t));
    return { name, type, constant, first: texts[0] ?? null, last: texts.at(-1) ?? null };
  }
  return { name, type, constant };
}
