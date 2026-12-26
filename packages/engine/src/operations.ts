import type { FastifyInstance } from "fastify";
import * as z from "zod/v4";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { CompositionShot } from "@homestudio/contract/api";
import { placedScenes } from "@homestudio/contract/scenes";
import { type EditScope, outOfScope, type ScopeReads, scopeText } from "./scope";
import type { ToolSet } from "./tool-sets";

/**
 * The engine operations that help an agent edit a video are its MCP tools (HomeStudio#107), each declared
 * on its own `/api` route (`config: { tool }`), so a tool can't drift from what its route does or takes.
 * Housekeeping and the owner's own operations (experiments, values, review flags, deleting renders…) stay
 * routes only. The route stays the one place the operation is done and checked: its tool is served on
 * `/mcp/compose` (a read on `/mcp` too) by
 * calling the route itself, its arguments split into the route's path, query and body, its answer the
 * route's. The tool's schema is the route's own (params, querystring, body), with words for each argument,
 * unless the declaration gives a narrower one where the route takes something loosely.
 */

declare module "fastify" {
  interface FastifyContextConfig {
    /** This route as an MCP tool. */
    tool?: ToolDeclaration;
  }
}

export interface ToolDeclaration {
  name: string;
  /** The one set it is listed in (tool-sets.ts): a session asking `?tools=<set>` gets it. */
  set: ToolSet;
  /** What it does, for an agent. A destructive one says so. */
  description: string;
  title?: string;
  /** Reads (served on `/mcp` too, though its route is a POST), writes (the default for a write route), or takes something away. */
  effect?: "read" | "write" | "destroy";
  /** Asked twice, does it do no more than once? A PUT's or DELETE's is, unless said. */
  idempotent?: boolean;
  /** It reaches past HomeStudio's own files: films in a producer's app, renders, transcribes. */
  openWorld?: boolean;
  /** Words for its arguments, by name, over the shared ones (`name`, `slot`, `producer`…). */
  args?: Record<string, string>;
  /** Its own schema, where the route's is looser than an agent should be told. Split into the request the same way. */
  input?: z.ZodRawShape;
  /** Body fields the tool always sends and never asks for (`requestedBy: "agent"`). */
  fixed?: Record<string, unknown>;
  /** Arguments left out of the derived schema (the tool sends them some other way, or not at all). */
  omit?: string[];
  /**
   * Whether Undo takes back what it changed (the studio's, or the Library's for a track edit; a film it also queued stays). Unsaid, an edit on a composition's own route
   * (`/api/compositions/:name…`) is one its history keeps, and nothing else is.
   */
  undo?: boolean;
  /** An edit of a composition takes `answers` (a comment's id: the edit is made for it, HomeStudio#113); false for one that isn't an edit, or is a comment's own. */
  answers?: boolean;
  /** The composition this call changes when its route isn't one of the composition's own (`/api/compositions/:name…`): a tool that makes one from elsewhere. Told as any edit is, so a page open on the list or the composition reads it again. */
  editsComposition?: (args: Record<string, unknown>) => string | undefined;
  /** A request the generic split can't make (a file's bytes as the body). */
  request?: (args: Record<string, unknown>) => Promise<OperationRequest> | OperationRequest;
}

export interface OperationRequest {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
}

/** An `/api` route as the registry saw it. */
export interface OperationRoute {
  method: string;
  url: string;
  tool: string | null;
  /** Its tool's set. */
  set: ToolSet | null;
}

/** A tool as an MCP server registers it. */
export interface OperationTool {
  name: string;
  set: ToolSet;
  title: string;
  description: string;
  inputSchema: z.ZodObject;
  annotations: ToolAnnotations;
  readOnly: boolean;
  /** Undo takes back what it changed; never for a read. */
  undo: boolean;
  /** Calls the route; `host` is the Host the MCP request came in on, which the engine's guard knows. With `scope`, a write outside it is refused (409 `out_of_scope`, scope.ts). */
  call(args: Record<string, unknown>, host: string, scope?: EditScope, headers?: Record<string, string>): Promise<{ status: number; body: unknown }>;
}

/** The arguments most tools share, in short words. */
const SHARED_ARGS: Record<string, string> = {
  name: "Composition.",
  slot: "Scene slot.",
  producer: "Producer.",
  recipe: "Recipe.",
};

type JsonSchema = { type?: unknown; properties?: Record<string, JsonSchema>; required?: string[]; description?: string; [k: string]: unknown };

/** What a composition edit's `answers` argument says (HomeStudio#113). */
const ANSWERS_WORDS = "Comment id.";

/** Keeps a tool description concise without cutting a leading "Destructive..." warning or breaking <=max bounds. */
export function compactDescription(text: string, max = 145): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "));
  if (sentence > max * 0.4) return `${cut.slice(0, sentence + 1).trim()}`;
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.45 ? cut.slice(0, space) : cut).trim()}…`;
}

function compactPropDesc(text: string, max = 45): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const dot = clean.indexOf(". ");
  if (dot > 6 && dot <= max) return clean.slice(0, dot + 1);
  const semi = clean.indexOf("; ");
  if (semi > 6 && semi <= max) return clean.slice(0, semi);
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 15 ? cut.slice(0, space) : cut).trim()}…`;
}

function compactJsonSchema(node: JsonSchema): JsonSchema {
  const out: JsonSchema = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "description" && typeof v === "string") {
      out[k] = compactPropDesc(v);
    } else if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = Object.fromEntries(Object.entries(v as Record<string, JsonSchema>).map(([pk, pv]) => [pk, compactJsonSchema(pv)]));
    } else if (k === "items" && v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = compactJsonSchema(v as JsonSchema);
    } else if (k === "additionalProperties" && v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = compactJsonSchema(v as JsonSchema);
    } else {
      out[k] = v;
    }
  }
  return out;
}
export const ANSWERS_HEADER = "x-answers";
/** The tool a request is a call of: its edits are an agent's, by that tool (`editing`). */
export const TOOL_HEADER = "x-homestudio-tool";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

export class Operations {
  private readonly seen: { method: string; url: string; schema: Record<string, JsonSchema | undefined>; tool?: ToolDeclaration }[] = [];
  /** A tool changed a composition: any agent's edit, the drawer's or another session's, so a studio open on it reads it again as it lands. */
  edited: (name: string, tool?: { name: string; args: Record<string, unknown> }) => void = () => undefined;
  /** What each scope's own edits left in its composition's history (what undo would take back after each), so its undo and redo touch only those. */
  private readonly scopedEdits = new Map<string, Set<string>>();

  /** Registered on the root instance before any route, so it sees every one, a plugin's too. */
  constructor(private readonly app: FastifyInstance) {
    app.addHook("onRoute", (route) => {
      if (!route.url.startsWith("/api/")) return;
      for (const method of [route.method].flat()) {
        if (method === "HEAD") continue;
        this.seen.push({ method, url: route.url, schema: (route.schema ?? {}) as Record<string, JsonSchema | undefined>, tool: route.config?.tool });
      }
    });
  }

  private scopeReads(host: string): ScopeReads {
    return scopeReadsOf(this.app, host);
  }

  /** Every `/api` route, with its tool when it has one. */
  routes(): OperationRoute[] {
    return this.seen.map(({ method, url, tool }) => ({ method, url, tool: tool?.name ?? null, set: tool?.set ?? null }));
  }

  /** The tools: the reads alone, or with `write` every one; with `sets`, only those sets' (every set when unsaid). */
  tools(write: boolean, sets?: ReadonlySet<ToolSet>): OperationTool[] {
    return this.seen
      .filter((r) => r.tool && (!sets || sets.has(r.tool.set)))
      .map((r) => this.toolOf(r.method, r.url, r.schema, r.tool!))
      .filter((t) => write || t.readOnly);
  }

  private toolOf(method: string, url: string, schema: Record<string, JsonSchema | undefined>, tool: ToolDeclaration): OperationTool {
    const pathParams = [...url.matchAll(/:(\w+)/g)].map((m) => m[1]!);
    const queryProps = Object.keys(schema.querystring?.properties ?? {});
    const omitted = new Set([...(tool.omit ?? []), ...Object.keys(tool.fixed ?? {})]);
    const words = { ...SHARED_ARGS, ...tool.args };
    const base = tool.input ? z.object(tool.input) : derivedInput(pathParams, schema, omitted, words, url);
    // An edit of a composition may be made for one of its comments.
    const answers = WRITE_METHODS.has(method) && url.startsWith("/api/compositions/:name") && tool.effect !== "read" && tool.answers !== false;
    // Listed without its `additionalProperties: {}`: the same schema said shorter, on every tool a session loads.
    const inputSchema = (answers ? base.extend({ answers: z.string().optional().describe(ANSWERS_WORDS) }) : base).meta({ additionalProperties: undefined });
    const readOnly = tool.effect === "read" || (tool.effect === undefined && !WRITE_METHODS.has(method));
    const destructive = tool.effect === "destroy";
    const undo = !readOnly && (tool.undo ?? url.startsWith("/api/compositions/:name"));
    const annotations: ToolAnnotations = {
      readOnlyHint: readOnly,
      destructiveHint: destructive,
      idempotentHint: tool.idempotent ?? (readOnly || method === "PUT" || method === "DELETE"),
      ...(tool.openWorld ? { openWorldHint: true } : {}),
    };
    const split = (args: Record<string, unknown>): OperationRequest => {
      const params: Record<string, unknown> = {};
      const query: Record<string, unknown> = {};
      const body: Record<string, unknown> = { ...tool.fixed };
      for (const [key, value] of Object.entries(args)) {
        if (value === undefined) continue;
        if (pathParams.includes(key)) params[key] = value;
        else if (queryProps.includes(key) || !BODY_METHODS.has(method)) query[key] = value;
        else body[key] = value;
      }
      return { params, query, body: BODY_METHODS.has(method) ? body : undefined };
    };
    return {
      name: tool.name,
      set: tool.set,
      title: tool.title ?? tool.name,
      description: compactDescription(tool.description),
      inputSchema,
      annotations,
      readOnly,
      undo,
      call: async (given, host, scope, extra) => {
        const { answers: forComment, ...args } = given;
        if (scope && !readOnly) {
          const refusal = await outOfScope(scope, { tool: tool.name, url, args }, this.scopeReads(host), this.scopedEdits.get(scopeText(scope)) ?? new Set());
          if (refusal) return { status: 409, body: { error: "out_of_scope", message: refusal } };
        }
        const request = tool.request ? await tool.request(args) : split(args);
        const path = url.replace(/:(\w+)/g, (_, key: string) => encodeURIComponent(String(request.params?.[key] ?? args[key] ?? "")));
        const query = Object.fromEntries(Object.entries(request.query ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
        const res = await this.app.inject({
          method: method as "POST",
          url: path,
          query,
          headers: { host, [TOOL_HEADER]: tool.name, ...(answers && typeof forComment === "string" && forComment ? { [ANSWERS_HEADER]: forComment } : {}), ...(request.body !== undefined && !Buffer.isBuffer(request.body) ? { "content-type": "application/json" } : {}), ...request.headers, ...extra },
          payload: request.body === undefined ? undefined : Buffer.isBuffer(request.body) ? request.body : JSON.stringify(request.body),
        });
        const text = res.body;
        let body: unknown = null;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }
        const elsewhere = tool.editsComposition?.(args);
        const edited = /^\/api\/compositions\/([^/?]+)/.exec(path)?.[1] ?? (elsewhere === undefined ? undefined : encodeURIComponent(elsewhere));
        if (!readOnly && edited && res.statusCode < 300) {
          this.edited(decodeURIComponent(edited), { name: tool.name, args });
          // What undo would take back now is this scope's edit; after an undo it's someone's earlier one, so that isn't noted.
          if (scope && tool.name !== "undo") {
            const next = await this.scopeReads(host).next(scope.composition, "undo");
            const key = scopeText(scope);
            if (next) this.scopedEdits.set(key, (this.scopedEdits.get(key) ?? new Set()).add(next));
          }
        }
        return { status: res.statusCode, body };
      },
    };
  }
}

/** The reads a scope is checked with, each the route's own answer. */
function scopeReadsOf(app: FastifyInstance, host: string): ScopeReads {
  const get = async <T>(url: string): Promise<T | null> => {
    const res = await app.inject({ method: "GET", url, headers: { host } });
    return res.statusCode < 300 ? (res.json() as T) : null;
  };
  const at = (name: string) => `/api/compositions/${encodeURIComponent(name)}`;
  return {
    // Every scene at any depth, each with its absolute start and the holding scenes it is inside.
    scenes: async (name) => {
      const top = (await get<{ shotsInOrder: CompositionShot[] }>(at(name)))?.shotsInOrder ?? [];
      return placedScenes(top).map((s) => ({ slot: s.slot, start: s.start, seconds: s.seconds, ...(s.path?.length ? { path: s.path } : {}) }));
    },
    comment: async (name, id) => (await get<{ comments: { id: string; start: number; end: number; element?: { slot: string } }[] }>(`${at(name)}/comments`))?.comments.find((c) => c.id === id) ?? null,
    framedSlot: async (name, src) => (await get<{ src: string; slot: string }[]>(`${at(name)}/framing`))?.find((s) => s.src === src)?.slot ?? null,
    next: async (name, which) => (await get<{ next: string | null }>(`${at(name)}/${which}`))?.next ?? null,
  };
}

/** The route's own schema as one object: its path's params, its query's and its body's properties, each with its words. */
function derivedInput(pathParams: string[], schema: Record<string, JsonSchema | undefined>, omitted: Set<string>, words: Record<string, string>, url: string): z.ZodObject {
  const properties: Record<string, JsonSchema> = {};
  const required = new Set<string>();
  const add = (key: string, prop: JsonSchema, need: boolean) => {
    if (omitted.has(key)) return;
    if (properties[key]) throw new Error(`${url}: "${key}" is both a path or query argument and a body field; give its tool its own input.`);
    const compacted = compactJsonSchema(prop);
    properties[key] = words[key] && !compacted.description ? { ...compacted, description: compactPropDesc(words[key]) } : compacted;
    if (need) required.add(key);
  };
  for (const key of pathParams) add(key, schema.params?.properties?.[key] ?? { type: "string" }, true);
  for (const part of [schema.querystring, schema.body]) {
    for (const [key, prop] of Object.entries(part?.properties ?? {})) add(key, prop, part?.required?.includes(key) ?? false);
  }
  return z.fromJSONSchema({ type: "object", properties, required: [...required] } as never) as z.ZodObject;
}
