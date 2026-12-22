import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import type {
  FolderBindingAnswer,
  FolderBindingRequest,
  FolderBindingsAnswer,
  FolderPrepAnswer,
  FolderPrepRequest,
  PrepCapabilityChoice,
  PrepJob,
  PrepJobRequest,
  PrepModulesAnswer,
  PrepPreset,
  PrepPresetsAnswer,
  PrepSaveAnswer,
  Recording,
  RecordingPrepPlan,
  Requester,
  StalePrepFolder,
} from "@homestudio/contract/api";
import type { PrepRecipe, PrepUpdateAnswer } from "@homestudio/contract/prep";
import { LibraryError, workflowOf, type Library } from "../library";
import * as z from "zod/v4";
import type { ToolDeclaration } from "../operations";
import type { QueueFiles } from "../queue-files";
import type { PrepCatalog } from "./catalog";
import { BUILTIN_MODULES } from "./builtins";
import { PrepError } from "./errors";
import type { PrepLane } from "./lane";
import { behindOf, mergeFromPreset, presetHash, type PrepRecipes, validateRecipe } from "./recipes";
import { resolveCapability } from "./resolve";

export interface PrepRoutes {
  lane: PrepLane;
  recipes: PrepRecipes;
  catalog: PrepCatalog;
  library: Library;
  files: QueueFiles;
  /** The commit checked out in HomeStudio's own folder now, for the job to name. */
  commit: () => Promise<string | null>;
  /** The prep a folder uses: ticket 158's `prepOfFolder`; `default` until then. */
  recipeOf?: (folder: string) => Promise<string> | string;
}

const ERROR_OF = { 400: "bad_request", 404: "not_found", 409: "conflict", 507: "no_room" } as const;

/**
 * The prep routes (HomeStudio map prep-recipes, tickets 155 and 157): the modules found, the preps saved in the store,
 * and the prep jobs. A request is answered once its job is on disk, as films and renders are. Three are tools:
 * `prep`, `prep_folder` and `cancel_prep`. Run next and retry are the owner's, not Claude's.
 */
export function registerPrep(app: FastifyInstance, p: PrepRoutes): void {
  const { lane, recipes, catalog, library, files } = p;
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof PrepError || error instanceof LibraryError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
    throw error;
  };
  const recipeOf = async (folder: string, asked: string | undefined) => asked ?? (await p.recipeOf?.(folder)) ?? "default";
  const by = (asked: Requester | undefined): Requester => asked ?? "agent";

  /** How a capability resolves here: the runner's own answer (the config's order, a built-in it can't run), else the catalog's by priority. */
  const choose = (capability: string, use?: string): PrepCapabilityChoice => {
    const r = lane.resolve(capability, use) ?? resolveCapability(catalog.candidates(capability), capability, { use, where: catalog.where });
    return { capability, module: r.module?.id ?? null, why: r.why, passedOver: r.passedOver, outcome: r.outcome };
  };

  // The modules found, with each one's error or whether it can run here, and which one each capability would run here and why; `rescan` reads the folders again.
  app.get<{ Querystring: { rescan?: boolean } }>("/api/prep/modules", { schema: { querystring: { type: "object", properties: { rescan: { type: "boolean" } } } } }, async (req) => {
    if (req.query.rescan) await catalog.scan();
    const answer: PrepModulesAnswer = {
      modules: catalog.entries().map(({ id, dir, builtin, manifest, error, runs }) => ({ id, dir, builtin, manifest, error, runs })),
      capabilities: catalog.capabilities().map((c) => choose(c)),
    };
    return answer;
  });

  // The preps modules ship as data (`<module>/presets/<id>.json`): read-only, never run; the page saves a copy as the owner's.
  app.get("/api/prep/presets", async (): Promise<PrepPresetsAnswer> => ({ presets: await presetsOf(catalog.entries()) }));

  /** The shipped presets that are preps, by `<module>/<id>`: read each time, so a module updated on disk is seen. */
  const shipped = async () => new Map((await presetsOf(catalog.entries())).filter((x) => x.recipe).map((x) => [`${x.shippedBy}/${x.id}`, x.recipe!]));
  /** The shipped preset a saved copy came from, by its record, or, with none, by its id: [`<module>/<id>`, preset]. */
  const shippedFor = (all: Map<string, PrepRecipe>, copy: PrepRecipe) =>
    [...all].find(([key, r]) => (copy.from ? key === copy.from.preset : r.id === copy.id));
  /** A saved copy with `behind` when its shipped preset has changed since (315); a built-in and a prep no preset matches are left as they are. */
  const marked = (all: Map<string, PrepRecipe>, copy: PrepRecipe): PrepRecipe => {
    const found = shippedFor(all, copy);
    const behind = found && behindOf(copy, found[1], found[0]);
    return behind ? { ...copy, behind } : copy;
  };

  app.get("/api/preps", async () => {
    const all = await shipped();
    return { preps: (await recipes.list()).map((r) => marked(all, r)) };
  });
  app.get<{ Params: { id: string } }>("/api/preps/:id", async (req, reply) => {
    const prep = await recipes.get(req.params.id);
    return prep ? marked(await shipped(), prep) : reply.code(404).send({ error: "not_found", message: `No prep "${req.params.id}".` });
  });
  // A save runs nothing (155): it answers the recordings of the folders bound to it that now have a step to run, for "Re-run on N".
  // A copy of a shipped preset records which (315): `?preset=<module>/<id>` names it, a new prep of a preset's own id is one without; a copy saved again keeps its record.
  app.put<{ Params: { id: string }; Querystring: { preset?: string; where?: "store" | "configuration" }; Body: unknown }>("/api/preps/:id", { config: { tool: TOOLS.savePrep } }, async (req, reply) => {
    try {
      const body = req.body as Record<string, unknown> | null;
      let where = req.query.where ?? "store";
      if (typeof body === "object" && body !== null && !Array.isArray(body)) {
        if (body.where === "store" || body.where === "configuration") where = body.where;
        delete body.where;
        delete body.behind;
        if (body.from === undefined) {
          const was = await recipes.get(req.params.id);
          const all = await shipped();
          const key = req.query.preset ?? (was ? undefined : [...all].find(([, r]) => r.id === req.params.id)?.[0]);
          const preset = key === undefined ? undefined : all.get(key);
          if (key !== undefined && !preset) throw new PrepError(404, `No shipped preset "${key}".`);
          const from = preset ? { preset: key, hash: presetHash(preset), base: preset } : was?.from;
          if (from) body.from = from;
        }
      }
      const prep = where === "configuration" ? await recipes.saveToConfiguration(req.params.id, body) : await recipes.save(req.params.id, body);
      const answer: PrepSaveAnswer = { prep, stale: await staleUnder(prep) };
      return answer;
    } catch (error) {
      return fail(reply, error);
    }
  });

  // Takes the shipped preset's changes into the owner's copy (315): what the owner never changed from the preset it came from is the shipped one's now, what they did change stays and is listed in `kept`. Nothing runs: the steps it changed are stale, as a save leaves them.
  app.post<{ Params: { id: string } }>("/api/preps/:id/update-from-preset", async (req, reply) => {
    try {
      const copy = await recipes.get(req.params.id);
      if (!copy) throw new PrepError(404, `No prep "${req.params.id}".`);
      const found = shippedFor(await shipped(), copy);
      if (!found) throw new PrepError(404, `No shipped preset for "${req.params.id}"${copy.from ? ` (it came from "${copy.from.preset}")` : ""}.`);
      const [key, preset] = found;
      if (!behindOf(copy, preset, key)) return { prep: copy, changed: [], kept: [], stale: [] } satisfies PrepUpdateAnswer;
      const { recipe, changed, kept } = mergeFromPreset(copy, preset);
      const prep = await recipes.save(req.params.id, { ...recipe, from: { preset: key, hash: presetHash(preset), base: preset } });
      return { prep, changed, kept, stale: await staleUnder(prep) } satisfies PrepUpdateAnswer;
    } catch (error) {
      return fail(reply, error);
    }
  });

  /** The recordings of these that have a step to run under the prep, and no job on the way: what a prep of their folder would queue. */
  const waitingIn = async (recordings: Recording[], recipe: PrepRecipe): Promise<string[]> => {
    const out: string[] = [];
    for (const r of recordings) {
      if (r.missing || lane.liveFor(r.path)) continue;
      // A recording the prep can't be planned on is not one a re-run would fix.
      const preview = await lane.preview(r.path, recipe).catch(() => null);
      if (preview?.steps.some((s) => s.state === "queued")) out.push(r.path);
    }
    return out;
  };

  /** Every folder bound to the prep, with its recordings that have a step to run under it; folders with none are left out. */
  const staleUnder = async (recipe: PrepRecipe): Promise<StalePrepFolder[]> => {
    const stale: StalePrepFolder[] = [];
    for (const f of (await library.list()).folders) {
      if ((await library.prepOfFolder(f.name)) !== recipe.id) continue;
      const recordings = await waitingIn(f.recordings, recipe);
      if (recordings.length > 0) stale.push({ folder: f.name, recordings });
    }
    return stale;
  };

  // Every library folder and the prep it runs on arrival.
  app.get("/api/prep/bindings", async (): Promise<FolderBindingsAnswer> => ({ bindings: await Promise.all((await library.list()).folders.map((f) => library.folderBinding(f.name))) }));

  /** A folder's binding, and the recordings already in it that its prep would run a step on. */
  const bindingOf = async (folder: string): Promise<FolderBindingAnswer> => {
    const binding = await library.folderBinding(folder);
    const recipe = await recipes.get(binding.prep);
    const listing = (await library.list()).folders.find((f) => f.name === folder);
    return { ...binding, waiting: recipe && listing ? await waitingIn(listing.recordings, recipe) : [] };
  };
  app.get<{ Params: { folder: string } }>("/api/library/folders/:folder/prep-binding", async (req, reply) => {
    try {
      return await bindingOf(req.params.folder);
    } catch (error) {
      return fail(reply, error);
    }
  });
  // Binding runs nothing that is already in the folder (155): the answer's `waiting` is what `POST …/folders/:folder/prep` would queue.
  app.put<{ Params: { folder: string }; Body: FolderBindingRequest }>(
    "/api/library/folders/:folder/prep-binding",
    { schema: { body: { type: "object", required: ["prep"], additionalProperties: false, properties: { prep: { type: ["string", "null"], minLength: 1 } } } }, config: { tool: TOOLS.bindFolder } },
    async (req, reply) => {
      try {
        const prep = req.body.prep;
        // A workflow (`workflow:<id>`, ticket 271) is checked by the library, which says 404 for one not saved.
        if (prep !== null && workflowOf(prep) === null && !(await recipes.get(prep))) throw new PrepError(404, `No prep "${prep}".`);
        await library.bindFolder(req.params.folder, prep);
        return await bindingOf(req.params.folder);
      } catch (error) {
        return fail(reply, error);
      }
    },
  );

  // What the folder's prep (or `recipe`) would do to one recording now, nothing run: a step done that would run again is stale.
  app.get<{ Params: { folder: string; file: string }; Querystring: { recipe?: string } }>("/api/library/recordings/:folder/:file/prep", async (req, reply) => {
    const rec = `${req.params.folder}/${req.params.file}`;
    try {
      await library.read(rec);
      const id = await recipeOf(req.params.folder, req.query.recipe);
      const recipe = await recipes.get(id);
      if (!recipe) throw new PrepError(404, `No prep "${id}".`);
      let answer: RecordingPrepPlan;
      try {
        const preview = await lane.preview(rec, recipe);
        // A step the recording's live job of this prep has queued or running reads as the library and the track brief read it (`Library.prepView`): the plan alone calls it `queued` whatever the job is doing.
        const job = lane.liveFor(rec);
        const live = job?.recipe === id ? job.steps : [];
        const stateOf = (s: { id: string; state: (typeof preview.steps)[number]["state"] }) => {
          const j = live.find((l) => l.id === s.id)?.state;
          return j === "running" ? "running" : j === "queued" || j === "waiting" ? "queued" : s.state;
        };
        answer = {
          recording: rec,
          recipe: id,
          errors: preview.plan.errors.map((e) => e.message),
          steps: preview.steps.map((s) => {
            const planned = preview.plan.steps.find((p) => p.id === s.id)!;
            return { id: s.id, capability: planned.capability, implicit: planned.implicit, module: planned.module?.id ?? null, state: stateOf(s), why: s.why ?? s.error ?? planned.resolution.why, passedOver: planned.resolution.passedOver };
          }),
        };
      } catch (error) {
        if (!(error instanceof PrepError)) throw error;
        answer = { recording: rec, recipe: id, steps: [], errors: [error.message] };
      }
      return answer;
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.delete<{ Params: { id: string } }>("/api/preps/:id", async (req, reply) => {
    try {
      await recipes.remove(req.params.id);
      return reply.code(204).send();
    } catch (error) {
      return fail(reply, error);
    }
  });

  const prepBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      recipe: { type: "string" },
      params: { type: "object", additionalProperties: { type: "object" } },
      steps: { type: "array", minItems: 1, items: { type: "string" } },
      force: { type: "boolean" },
      next: { type: "boolean" },
      requestedBy: { enum: ["ui", "cli", "agent"] },
    },
  } as const;
  type Which = { Params: { folder: string; file: string } };
  // A request for steps, or `next`, goes before the arrivals waiting. `force` re-runs the steps named, or every step when none are.
  app.post<Which & { Body: PrepJobRequest | undefined }>(
    "/api/library/recordings/:folder/:file/prep",
    { schema: { body: prepBody }, config: { tool: TOOLS.prep } },
    async (req, reply) => {
      const rec = `${req.params.folder}/${req.params.file}`;
      try {
        const body = req.body ?? {};
        const recipe = await recipeOf(req.params.folder, body.recipe);
        let force: string[] = [];
        if (body.force) force = body.steps ?? (await planned(recipe, rec));
        const job = await lane.enqueue({ recording: rec, recipe, only: body.steps ?? null, force, ...(body.params ? { params: body.params } : {}), trigger: "asked", next: body.next ?? (body.steps !== undefined), requestedBy: by(body.requestedBy) }, await p.commit());
        await files.flush();
        if (!job) return reply.code(200).send({ queued: false, recording: await library.read(rec) });
        return reply.code(202).send(job);
      } catch (error) {
        return fail(reply, error);
      }
    },
  );

  /** Every step of a prep for this recording, so `force` without `steps` means all of them. */
  const planned = async (recipe: string, rec: string): Promise<string[]> => {
    const found = await recipes.get(recipe);
    if (!found) throw new PrepError(404, `No prep "${recipe}".`);
    return lane.stepIds(rec, found);
  };

  const folderBody = {
    type: "object",
    additionalProperties: false,
    properties: { recipe: { type: "string" }, all: { type: "boolean" }, force: { type: "boolean" }, requestedBy: { enum: ["ui", "cli", "agent"] } },
  } as const;
  // Every recording of a folder whose plan has a step to run, or all of them with `all`.
  app.post<{ Params: { folder: string }; Body: FolderPrepRequest | undefined }>(
    "/api/library/folders/:folder/prep",
    { schema: { body: folderBody }, config: { tool: TOOLS.prepFolder } },
    async (req, reply) => {
      try {
        const body = req.body ?? {};
        const listing = (await library.list()).folders.find((f) => f.name === req.params.folder);
        if (!listing) throw new LibraryError(404, `The library has no folder "${req.params.folder}".`);
        const recipe = await recipeOf(req.params.folder, body.recipe);
        const commit = await p.commit();
        const queued: PrepJob[] = [];
        const current: string[] = [];
        for (const r of listing.recordings) {
          if (r.missing) continue;
          if (lane.liveFor(r.path)) {
            current.push(r.path);
            continue;
          }
          const force = body.force ? await planned(recipe, r.path) : [];
          const job = await lane.enqueue({ recording: r.path, recipe, force, trigger: "asked", requestedBy: by(body.requestedBy), always: body.all === true }, commit);
          if (job) queued.push(job);
        }
        await files.flush();
        const answer: FolderPrepAnswer = { queued, current };
        return reply.code(queued.length > 0 ? 202 : 200).send(answer);
      } catch (error) {
        return fail(reply, error);
      }
    },
  );

  const act = (run: (id: string) => PrepJob | Promise<PrepJob>, status = 200) => async (req: { params: { id: string } }, reply: FastifyReply) => {
    try {
      const job = await run(req.params.id);
      await files.flush();
      return reply.code(status).send(job);
    } catch (error) {
      return fail(reply, error);
    }
  };
  app.post<{ Params: { id: string } }>("/api/prep-jobs/:id/cancel", { config: { tool: TOOLS.cancelPrep } }, act((id) => lane.cancel(id)));
  app.post<{ Params: { id: string } }>("/api/prep-jobs/:id/run-next", act((id) => lane.runNext(id)));
  app.post<{ Params: { id: string }; Body: { requestedBy?: Requester } | undefined }>(
    "/api/prep-jobs/:id/retry",
    { schema: { body: { type: "object", additionalProperties: false, properties: { requestedBy: { enum: ["ui", "cli", "agent"] } } } } },
    async (req, reply) => act(async (id) => lane.retry(id, by(req.body?.requestedBy), await p.commit()), 202)(req, reply),
  );
}

/**
 * The presets the engine's own modules ship, by id, each with its `<module>/<id>` key (gig-stress-test 333): what a workflow's prep step may
 * name before the store has it, read in its place and saved from at Run. Read each time, as `GET /api/prep/presets` reads them; a module
 * folder of the owner's is not read here. ponytail: a module is any folder with a `prep-module.json` that names its id.
 */
export async function shippedPreps(folder = BUILTIN_MODULES): Promise<Map<string, { key: string; recipe: PrepRecipe }>> {
  const entries: { id: string; dir: string; manifest: unknown }[] = [];
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    const dir = path.join(folder, name);
    const manifest = (await readFile(path.join(dir, "prep-module.json"), "utf8").then(JSON.parse, () => null)) as { id?: unknown } | null;
    if (typeof manifest?.id === "string") entries.push({ id: manifest.id, dir, manifest });
  }
  const shipped = new Map<string, { key: string; recipe: PrepRecipe }>();
  for (const p of await presetsOf(entries)) if (p.recipe && !p.error && !shipped.has(p.id)) shipped.set(p.id, { key: `${p.shippedBy}/${p.id}`, recipe: p.recipe });
  return shipped;
}

/** Every `presets/*.json` beside a module found, by module and file: read as they are now, each checked as a prep and kept with what is wrong with it. */
async function presetsOf(entries: { id: string; dir: string; manifest: unknown }[]): Promise<PrepPreset[]> {
  const out: PrepPreset[] = [];
  const seen = new Set<string>();
  for (const e of [...entries].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!e.manifest) continue;
    const dir = path.join(e.dir, "presets");
    const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).sort();
    for (const name of files) {
      const file = path.join(dir, name);
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(file, "utf8"));
      } catch (error) {
        out.push({ id: name.slice(0, -".json".length), shippedBy: e.id, file, recipe: null, error: `It isn't JSON: ${(error as Error).message}` });
        continue;
      }
      const checked = validateRecipe(raw);
      const id = typeof checked === "string" ? name.slice(0, -".json".length) : checked.id;
      const error = typeof checked === "string" ? checked : seen.has(id) ? `Another module ships a preset "${id}" already.` : null;
      seen.add(id);
      out.push({ id, shippedBy: e.id, file, recipe: typeof checked === "string" ? null : checked, error });
    }
  }
  return out;
}

const TOOLS = {
  prep: {
    name: "prep", set: "library",
    title: "Prep a recording",
    description:
      "Runs a library recording's prep: the steps that learn what is in it (its words, its sounds, who speaks, who is in the picture), each one a module that runs on this machine, cached by what it read, so a step whose input and params haven't changed is not run again. " +
      "Answers the job (202), or `queued: false` with the recording when every step is done already. To run a step again, name it in `steps` with `force`; the steps after it run only if its output changed. " +
      "Read how far it is in `library` (the recording's `prep`). Runs on the analyser beside renders and films, one at a time.",
    openWorld: true,
    fixed: { requestedBy: "agent" },
    args: {
      folder: "The recording's folder, from `library`.",
      file: "The recording's file, from `library`.",
      recipe: "A prep's id, from the library's folder; the folder's own when left out.",
      params: "Params for steps over the recipe's, by step id (`{ \"bits\": { \"cast\": \"host: Nathan; comedians: Juni, Kira\" } }`); kept with the recording's prep.",
      steps: "Step ids to run, and the steps they read; every step when left out.",
      force: "Run the steps named (every one when `steps` is left out) even when nothing changed.",
      next: "Run before the arrivals waiting. Left out, a request with `steps` goes first and a whole prep waits its turn.",
    },
  },
  prepFolder: {
    name: "prep_folder", set: "library",
    title: "Prep a folder",
    description:
      "Preps every recording of a library folder whose prep has a step to run (a recording whose steps are all done is left alone), or every one with `all`: how a folder is caught up after its prep was edited. " +
      "Answers the jobs queued and the recordings that already have one.",
    openWorld: true,
    fixed: { requestedBy: "agent" },
    args: { folder: "A library folder, from `library`.", recipe: "A prep's id; the folder's own when left out.", all: "Queue a job for every recording, even those with nothing to run.", force: "Run every step again." },
  },
  // 352: the prep page's save and the Library's binding.
  savePrep: {
    name: "save_prep", set: "library",
    title: "Save a prep",
    description:
      "Writes the prep `id` (a new one or over the old, which it replaces whole: read `GET /api/preps/:id` through the page first, or start from a preset with `preset`): `{ name, steps: [{ id, capability, params?, from? }] }`, each step a capability a module on this machine makes. Refused with the problems when it wouldn't run. Runs nothing: answers the prep and the recordings of the folders bound to it that now have a step to run.",
    input: {
      id: z.string().describe("The prep's id: lower case, digits and dashes."),
      prep: z.record(z.string(), z.unknown()).describe("The prep as the page saves it: `{ name, steps }`."),
      preset: z.string().optional().describe("`<module>/<id>` of a shipped preset this is a copy of."),
    },
    request: (args) => ({ params: { id: args.id }, body: args.prep, query: args.preset ? { preset: args.preset } : {} }),
  },
  bindFolder: {
    name: "bind_folder", set: "library",
    title: "Bind a folder to a prep",
    description:
      "Says which prep a library folder runs on each recording that arrives in it (a prep's id), or `workflow:<id>` to start that saved workflow on each one; null takes it off, and the folder runs `default`. Runs nothing already there: answers the binding and `waiting`, the recordings `prep_folder` would queue.",
    idempotent: true,
    args: { folder: "A library folder's name, from `library`.", prep: "A prep's id, or `workflow:<id>`; null for the default." },
  },
  cancelPrep: {
    name: "cancel_prep", set: "library",
    title: "Cancel a prep",
    description: "Destructive: stops a recording's prep. A waiting one is taken off the list; a running one has its module stopped, and the step it was in is lost (what finished before it is kept and is not run again).",
    effect: "destroy",
    args: { id: "A prep job's id, from `library`'s recording or the jobs list." },
  },
} satisfies Record<string, ToolDeclaration>;
