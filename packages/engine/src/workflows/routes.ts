import type { FastifyInstance, FastifyReply } from "fastify";
import { type RunCuts, type SaveRunPresetRequest, type SourceCuts, stretchOf, type Workflow, type WorkflowForm, type WorkflowContinueRequest, withPreset, type WorkflowPlan, type WorkflowRun, type WorkflowRunBrief, type WorkflowRunListing, type WorkflowRunRequest, type WorkflowRunState } from "@homestudio/contract/api";
import { activeConfiguration, writeConfigurationWorkflow } from "../configuration";
import { type CutsDeps, sourceCuts } from "../compositions/cuts";
import type { Store } from "../store";
import { type Conductor, named, WorkflowError } from "./conductor";
import type { NodeEntry } from "./nodes";
import { shippedWorkflows, workflowOf } from "./builtins";
import { check, formOf, sha256, summary } from "./run";
import { readPresets, savePreset } from "./presets";
import { madeByNow } from "../made-by";
import { PREP_WORKFLOW, type PrepWorkflows, runnable } from "./prep-workflows";

/**
 * The workflow routes (workflows map, ticket 252): the workflow files in the store's `workflows/`, a dry Plan, a Run,
 * and a run's Continue and Cancel. Claude's tools for them (267) are declared here, on the routes, as operations.ts does for
 * every tool: check, save, plan, run, status and cancel. Continue is the owner's: a parked Review is his yes (or his no, with
 * `drop`, taken back with `undrop`), and a capped item is his to raise. A source's cuts (330 R2) are read in `compositions/cuts.ts`;
 * a run's cuts (340) are those, kept to the run.
 */

/** Whether an item of the run started or ended after `since`. */
const briefChanged = (run: WorkflowRun, since: string) => run.items.some((i) => (i.startedAt ?? "") > since || (i.endedAt ?? "") > since);
const ERROR_OF = { 400: "bad_request", 404: "not_found", 409: "conflict", 503: "stopping" } as const;
const ID = { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$" } as const;
const idParams = { type: "object", required: ["id"], properties: { id: ID } } as const;
const runParams = { type: "object", required: ["run"], properties: { run: ID } } as const;
const runBody = {
  type: "object",
  additionalProperties: false,
  properties: {
    preset: { type: "string", minLength: 1, description: "One of the workflow's `presets` by id (Find moments: `stand-up`, `talk`, `every-moment`): the run runs that preset's steps and asks its inputs. Left out, the workflow's own steps." },
    input: {
      type: "object",
      description:
        'The values the run starts from, by name, each `{ kind, id }` (or a list of them): the workflow\'s `inputs` as it is run whole (`{ "recording": { "kind": "recording", "id": "devlog/set.mp4" } }`), or, with `startFrom`, the inputs of that step by its node\'s port names (`{ "composition": { "kind": "composition", "id": "my-short" } }` for the review node; an `approved` input is only for a person\'s run, an assistant\'s is refused). A list fans out: one branch per element, as one run (three recordings make three branches). A recording is `<folder>/<file>`, a composition or approved composition its name, a bit its segment id; a recording sent to a composition input is wrapped in a new composition playing it, named after the recording.',
    },
    overrides: { type: "object", additionalProperties: { type: "object" }, description: "Params for this run only, by step id, over the file's: `{ \"pick\": { \"count\": 5 } }`. The file is not changed." },
    project: { type: ["string", "null"], description: "The project this run is for, a name `projects` lists; null for none (Loose). Left out, the first input that has a project gives it (a recording its folder's, a composition its own, a cut its source's). The run says which, as `project` and `projectFrom`." },
    startFrom: { type: "string", minLength: 1, description: "A step's id: the run makes items for that step and the steps below it only, reading that step's inputs from `input` and not from the steps above it." },
  },
} as const;
const workflowProperties = {
  name: { type: "string", minLength: 1, description: "What the workflow is called in the page." },
  summary: { type: "string", description: "One line in plain words, shown on its card." },
  tag: { type: "string", enum: ["prep", "line-up", "find-moments", "finish", "publish", "check"], description: "What kind of job it is; the Workflows page groups by it. Left out, it sits under Yours." },
  about: { type: "string", description: "A sentence on what it does." },
  nodes: { type: "array", description: "The steps in run order, each `{ id, node, from?, params? }`: `id` its own name here (lower case, digits, dashes), `node` a node's id from `nodes`, `from` where each input port comes from, `params` over the node's defaults.", items: { type: "object" } },
  inputs: { type: "object", description: 'The open inputs a run binds, by name, each the kind of value it is: `{ "recording": "recording" }`. A port with no `from` reads the input of its own name.' },
  form: { type: "object", description: "What to say of each question of the run form, by the run input it asks: `{ \"count\": { \"label\": \"How many\", \"example\": \"5\", \"help\": \"…\" } }`.", additionalProperties: { type: "object" } },
  defaultPreset: { type: "string", description: "The id of the preset the run form opens on." },
  presets: { type: "array", description: "The ways to run it, one picked at Run by `preset`: each `{ id, name, summary?, nodes?, inputs? }`, its own steps and inputs in place of the workflow's, or with no `nodes` the workflow's own. Each is checked as the workflow is.", items: { type: "object", required: ["id", "name"] } },
} as const;

/** The file's shape, concise so tool descriptions stay under 480 chars. */
const FILE_SHAPE =
  'Workflow `{ name, inputs?, nodes }`: `nodes` lists `{ id, node, from?, params? }`. Edges are implied by `from` (`"<step>.<port>"` or run input name; omitted defaults to input name). A `"workflow"` node embeds another workflow.';
/** What `run_workflow` and `plan_run` say of where a run starts; a client's tool list keeps the first sentence of a description only (`compactDescription`). */
export const RUN_WORDS =
  'Pass `input` (`{ "<name>": { kind, id } }`). With `startFrom`, binds that step\'s inputs directly (e.g. `{"id":"carousel-set","startFrom":"review","input":{"composition":{"kind":"composition","id":"my-short"}}}`). Only a person passes Review: your run can\'t take an `approved` input. `overrides` override step params.';

/** A run's input in a few words for the Runs list: each recording's file, composition's or cut's source's name, three at most. */
function inputLabel(run: WorkflowRun): string {
  const names = Object.values(run.input)
    .flat()
    .flatMap((v) => (v.kind === "recording" ? [v.id.split("/").pop()!] : v.kind === "cut" ? [typeof v.data?.source === "string" ? v.data.source : v.id] : v.kind === "composition" || v.kind === "approved" ? [v.id] : []));
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
}

/** `ranOn` of a run's listing: its recordings by their whole path, a try's stretch with them, else all it was given. */
function ranOn(run: WorkflowRun): string {
  const recordings = Object.values(run.input).flat().flatMap((v) => (v.kind === "recording" ? [v.id] : []));
  return sha256(recordings.length > 0 ? [recordings, stretchOf(run.input)] : run.input).slice(0, 12);
}

export function registerWorkflows(app: FastifyInstance, store: Store, conductor: Conductor, nodes: () => NodeEntry[], cuts?: CutsDeps, prep?: PrepWorkflows, stamp: (list: NodeEntry[]) => Promise<NodeEntry[]> = async (list) => list): void {
  const file = (id: string) => `workflows/${id}.json`;
  const refuse = (reply: FastifyReply, error: unknown) => {
    if (!(error instanceof WorkflowError)) throw error;
    return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message, ...(error.problems ? { problems: error.problems } : {}) });
  };
  const noWorkflow = (reply: FastifyReply, id: string) => reply.code(404).send({ error: "not_found", message: `No workflow "${id}".` });

  app.get("/api/workflows", async (): Promise<Workflow[]> => {
    const names = (await store.list("workflows")).filter((n) => n.endsWith(".json"));
    const saved = (await Promise.all(names.map((n) => store.readJson<Workflow>(`workflows/${n}`)))).filter((w): w is Workflow => w !== null);
    const shown = [...saved, ...shippedWorkflows().filter((b) => !saved.some((w) => w.id === b.id))];
    // A Prep workflow is a recipe drawn on read (500); a saved workflow of the same id wins, as for a built-in.
    return [...shown, ...((await prep?.list()) ?? []).filter((p) => !shown.some((w) => w.id === p.id))];
  });

  app.get<{ Params: { id: string } }>("/api/workflows/:id", { schema: { params: idParams } }, async (req, reply) => (await workflowOf(store, req.params.id, prep)) ?? noWorkflow(reply, req.params.id));

  /** Whether a workflow would run, which is the same `check` a save and a run make; the problems, each with its path, are the answer and not an error. */
  app.post<{ Body: Omit<Workflow, "id" | "name"> & { id?: string; name?: string } }>(
    "/api/workflows/check",
    {
      schema: { body: { type: "object", required: ["nodes"], properties: workflowProperties } },
      config: { tool: { name: "check_workflow", set: "runs", title: "Check a workflow", description: `Validates a workflow without saving (Edges are implied by \`from\`); call \`nodes\` first. ${FILE_SHAPE}`, effect: "read" } },
    },
    async (req) => {
      // Stamped with what this machine can run (561): a step it can't is a problem, a track it lacks a note.
      const { problems, ports, notes } = check({ id: req.body.id ?? "check", name: req.body.name ?? "check", ...req.body }, await stamp(nodes()), await named(store));
      return { ok: problems.length === 0, problems, ports, notes };
    },
  );

  /** Saves a workflow once it would run: each node known, each `from` a step above it or an input, kinds that connect, params that fit. A save without a `layout` keeps the page's. */
  app.put<{ Params: { id: string }; Querystring: { where?: "store" | "configuration" }; Body: Omit<Workflow, "id"> & { where?: "store" | "configuration" } }>(
    "/api/workflows/:id",
    {
      schema: {
        params: idParams,
        querystring: { type: "object", properties: { where: { type: "string", enum: ["store", "configuration"] } } },
        body: { type: "object", required: ["name", "nodes"], properties: { ...workflowProperties, layout: { type: "object" }, copiedFrom: { type: "object", required: ["id"], properties: { id: { type: "string" } }, description: "The workflow this is a copy of, when it is saved as one for the first time (a built-in's Edit a copy): kept by later saves." } } },
      },
      config: { tool: { name: "save_workflow", set: "runs", title: "Save a workflow", description: `Saves or replaces workflow \`id\` once valid (Edges are implied by \`from\`). ${FILE_SHAPE}`, omit: ["layout", "where"], args: { id: "Workflow id (lowercase, digits, dashes)." } } },
    },
    async (req, reply) => {
      // A Prep workflow is its recipe (500): a file saved under its id would shadow the recipe the runner runs.
      if (req.params.id.startsWith(PREP_WORKFLOW)) return reply.code(409).send({ error: "conflict", message: `"${req.params.id}" is a Prep workflow: it is its prep recipe, so save the recipe (save_prep, or PUT /api/preps/<recipe id>), not a workflow file.` });
      if ((req.body as { id?: unknown }).id !== undefined && (req.body as { id?: unknown }).id !== req.params.id) return reply.code(400).send({ error: "bad_request", message: `The body's id "${(req.body as { id?: unknown }).id}" isn't the path's "${req.params.id}".`, problems: ["id"] });
      // A copy read from the list may still say it is built in; saved, it is the owner's own.
      const { builtin: _builtin, from: _from, madeBy: _madeBy, copiedFrom: asked, where: whereBody, ...body } = req.body as Omit<Workflow, "id"> & { where?: "store" | "configuration" };
      const where = req.query.where ?? whereBody ?? "store";
      const workflow: Workflow = { ...body, id: req.params.id };
      const { problems } = check(workflow, nodes(), await named(store));
      if (problems.length > 0) return reply.code(400).send({ error: "bad_request", message: problems.join(" "), problems });
      // The page's positions are its own: a save that has none (a tool's) keeps the old.
      const old = where === "configuration" ? await workflowOf(store, workflow.id) : await store.readJson<Workflow>(file(workflow.id));
      const layout = workflow.layout ?? old?.layout;
      // What saved it, and what it was first a copy of (352): kept by later saves; the source's hash is the one a run of it would say.
      const source = old?.copiedFrom ?? (asked?.id && asked.id !== workflow.id ? await workflowOf(store, asked.id) : null);
      const copiedFrom = source && "workflowHash" in source ? source : source ? { id: source.id, workflowHash: sha256({ ...source, layout: undefined }) } : null;
      const saved: Workflow = { ...workflow, ...(layout ? { layout } : {}), ...(copiedFrom ? { copiedFrom } : {}), madeBy: madeByNow() };
      if (where === "configuration") {
        writeConfigurationWorkflow(saved);
        return { ...saved, from: "configuration" as const };
      }
      await store.writeJson(file(workflow.id), saved);
      return saved;
    },
  );

  /** The run form (579): the questions of the preset picked (the query, else the default, else the first with no steps of its own, else the first), and the presets, the user's first. */
  app.get<{ Params: { id: string }; Querystring: { preset?: string } }>("/api/workflows/:id/form", { schema: { params: idParams, querystring: { type: "object", properties: { preset: { type: "string" } } } } }, async (req, reply): Promise<WorkflowForm | undefined> => {
    const workflow = await workflowOf(store, req.params.id, prep);
    if (!workflow) return noWorkflow(reply, req.params.id) as never;
    const mine = await readPresets(store, workflow.id);
    const built = (workflow.presets ?? []).map((p) => ({ id: p.id, name: p.name, ...(p.summary ? { summary: p.summary } : {}), answers: {}, by: "built-in" as const }));
    const presets = [...mine, ...built];
    const wanted = req.query.preset ?? workflow.defaultPreset;
    const preset = presets.find((p) => p.id === wanted) ?? (workflow.presets ?? []).filter((p) => !p.nodes).map((p) => presets.find((x) => x.id === p.id)).find(Boolean) ?? presets[0] ?? null;
    if (req.query.preset && preset?.id !== req.query.preset) return reply.code(404).send({ error: "not_found", message: `"${workflow.id}" has no preset "${req.query.preset}".` }) as never;
    const steps = preset?.by === "you" ? preset.steps : preset?.id;
    const chosen = withPreset(workflow, steps) ?? workflow;
    const optional = activeConfiguration().optionalQuestions ?? [];
    const questions = formOf(chosen, nodes(), await named(store)).map((q) => (optional.includes(q.id) ? { ...q, required: false } : q));
    return { questions, presets, preset: preset?.id ?? null, agent: await conductor.agentMissing(runnable(chosen), preset?.by === "you" ? preset.answers : {}) };
  });

  app.post<{ Params: { id: string }; Body: SaveRunPresetRequest }>(
    "/api/workflows/:id/presets",
    { schema: { params: idParams, body: { type: "object", required: ["name", "answers"], additionalProperties: false, properties: { name: { type: "string", minLength: 1 }, answers: { type: "object" }, steps: { type: "string" }, where: { type: "string", enum: ["store", "configuration"] } } } } },
    async (req, reply) => {
      const workflow = await workflowOf(store, req.params.id, prep);
      if (!workflow) return noWorkflow(reply, req.params.id);
      if (req.body.steps && !workflow.presets?.some((p) => p.id === req.body.steps)) return reply.code(400).send({ error: "bad_request", message: `"${workflow.id}" has no preset "${req.body.steps}" to sit on.`, problems: ["steps"] });
      try {
        return reply.code(201).send(await savePreset(store, workflow.id, req.body));
      } catch (error) {
        return refuse(reply, error);
      }
    },
  );

  /** Reads the workflow, then answers what `act` makes of it. */
  const withWorkflow =
    <T>(act: (workflow: Workflow, body: WorkflowRunRequest) => Promise<T>, code = 200) =>
    async (req: { params: { id: string }; body?: WorkflowRunRequest }, reply: FastifyReply) => {
      const workflow = await workflowOf(store, req.params.id, prep);
      if (!workflow) return noWorkflow(reply, req.params.id);
      try {
        // A preset (495) runs its own steps; a Prep workflow runs as the one `prep` step that runs its recipe (500).
        let body = req.body ?? {};
        let preset = body.preset;
        // A preset that is the user's (579): its answers under what the request gives, on the steps of the built-in preset it sits on.
        const mine = preset ? (await readPresets(store, workflow.id)).find((p) => p.id === preset) : undefined;
        if (mine) {
          body = { ...body, input: { ...mine.answers, ...(body.input ?? {}) } };
          preset = mine.steps;
          delete body.preset;
          if (preset) body.preset = preset;
        }
        const chosen = withPreset(workflow, preset);
        if (!chosen) return reply.code(400).send({ error: "bad_request", message: `"${workflow.id}" has no preset "${preset}"${workflow.presets?.length ? `: it has ${workflow.presets.map((p) => p.id).join(", ")}` : ""}.`, problems: ["preset"] });
        return reply.code(code).send(await act(runnable(chosen), body));
      } catch (error) {
        return refuse(reply, error);
      }
    };

  app.post<{ Params: { id: string }; Body: WorkflowRunRequest }>(
    "/api/workflows/:id/plan",
    { schema: { params: idParams, body: runBody }, config: { tool: { name: "plan_run", set: "runs", title: "Plan a workflow run", description: `Dry-plans a workflow run without running steps or calling Claude: returns items and Claude call count. ${RUN_WORDS}`, effect: "read", args: { id: "Saved workflow id." } } } },
    withWorkflow((w, body): Promise<WorkflowPlan> => conductor.plan(w, body)),
  );
  app.post<{ Params: { id: string }; Body: WorkflowRunRequest }>(
    "/api/workflows/:id/run",
    { schema: { params: idParams, body: runBody }, config: { tool: { name: "run_workflow", set: "runs", title: "Run a workflow", description: `Starts a workflow run (\`"startFrom": "review"\` skips upstream steps; only a person passes Review); watch via \`run_status\`. ${RUN_WORDS}`, openWorld: true, args: { id: "Saved workflow id." } } } },
    withWorkflow((w, body): Promise<WorkflowRun> => conductor.run(w, body), 202),
  );

  /**
   * The runs in the store, those waiting on the owner first and each group newest first. `workflow` and `state` keep the runs
   * of that workflow or in that state; `composition` those with a Review waiting on that composition (the studio's bar asks).
   */
  app.get<{ Querystring: { workflow?: string; state?: WorkflowRunState; composition?: string; project?: string } }>(
    "/api/workflow-runs",
    {
      schema: { querystring: { type: "object", properties: { workflow: { type: "string" }, state: { enum: ["running", "parked", "done", "failed", "cancelled"] }, composition: { type: "string" }, project: { type: "string" } } } },
      // 352: the Runs list, as a tool.
      config: { tool: { name: "runs", set: "runs", title: "Workflow runs", description: "The workflow runs in the store, those waiting on the owner first, then each group newest first: each with its state, its items' counts, its Claude calls and the Reviews it waits on (`waiting`). `workflow` and `state` keep the runs of that workflow or in that state; `composition` those with a Review waiting on it, `project` those started in that project (an empty one, those in none). Read one run whole with `run_status`.", effect: "read", args: { workflow: "A workflow's id.", state: "running, parked, done, failed or cancelled.", composition: "A composition's name." } } },
    },
    async (req): Promise<WorkflowRunListing[]> => {
      const { workflow, state, composition, project } = req.query;
      const listed = (await conductor.list()).map((run): WorkflowRunListing => {
        // A step that syncs sound is Continued with its offsets in the run panel, not by a bar.
        const sync = (step: string) => run.nodes.find((n) => n.id === step)?.node === "review-sync";
        const waiting = run.items
          .filter((i) => i.state === "parked" && i.parked === "review" && !sync(i.node))
          .flatMap((i) => [i.inputs.composition, i.inputs.cut].flat().flatMap((v) => (v?.kind === "composition" ? [{ item: i.id, composition: v.id }] : v?.kind === "cut" && typeof v.data?.source === "string" ? [{ item: i.id, composition: v.data.source, cut: v.id }] : [])));
        return { ...summary(run), startedAt: run.startedAt, ...(run.endedAt ? { endedAt: run.endedAt } : {}), ...(run.madeBy ? { madeBy: run.madeBy } : {}), project: run.project ?? null, ...(run.projectFrom ? { projectFrom: run.projectFrom } : {}), inputLabel: inputLabel(run), ranOn: ranOn(run), parked: run.items.filter((i) => i.state === "parked").length, waiting };
      });
      return listed
        .filter((r) => (!workflow || r.workflow === workflow) && (!state || r.state === state) && (!composition || r.waiting.some((w) => w.composition === composition)) && (project === undefined || r.project === (project === "" ? null : project)))
        .sort((a, b) => Number(b.parked > 0) - Number(a.parked > 0) || b.startedAt.localeCompare(a.startedAt));
    },
  );

  /** The short answer (462): state, counts, Claude calls, failures, what is running with its job's progress, and with `since` what changed. */
  const briefOf = async (run: WorkflowRun, since?: string): Promise<WorkflowRunBrief> => {
    const s = summary(run);
    const touched = (i: WorkflowRun["items"][number]) => [i.startedAt, i.endedAt].filter(Boolean).sort().pop() ?? "";
    const running = run.items.filter((i) => i.state === "running" || i.state === "queued");
    return {
      id: s.id,
      workflow: s.workflow,
      state: s.state,
      counts: s.counts,
      claude: run.claude,
      at: new Date().toISOString(),
      ...(since ? { changed: run.items.filter((i) => touched(i) > since).map((i) => ({ id: i.id, state: i.state, ...(i.error ? { error: i.error } : {}) })) } : {}),
      failed: run.items.filter((i) => i.state === "failed").map((i) => ({ id: i.id, ...(i.error ? { error: i.error } : {}) })),
      running: await Promise.all(running.map(async (i) => ({ id: i.id, ...(await conductor.progressOf(i).then((p) => (p ? { progress: p } : {}))) }))),
      parked: run.items.filter((i) => i.state === "parked").map((i) => ({ id: i.id, ...(i.parked ? { why: i.parked } : {}) })),
    };
  };

  app.get<{ Params: { run: string }; Querystring: { brief?: boolean; since?: string; item?: string; detail?: "full"; wait_seconds?: number } }>(
    "/api/workflow-runs/:run",
    {
      schema: {
        params: runParams,
        querystring: {
          type: "object",
          properties: {
            brief: { type: "boolean" },
            since: { type: "string", description: "A time from an earlier answer's `at`: the answer adds the items that started or ended after it (`changed`)." },
            item: { type: "string", description: "One item's id from the run: it is answered alone, its state, error and jobs; with `detail: \"full\"` whole, its inputs, outputs and Claude turns." },
            detail: { enum: ["full"], description: "With `item`: the item whole." },
            wait_seconds: { type: "number", minimum: 0, maximum: 60, description: "Hold the answer up to this long until an item changes (from the run as it is now, or after `since`), then answer; a run that has ended answers at once." },
          },
        },
      },
      config: { tool: { name: "run_status", set: "runs", title: "A workflow run's status", description: "A short answer by default, a few hundred bytes (not the run: it can be 160 KB): the run's state (running, parked, done, failed, cancelled), item counts per state, the Claude calls used against the cap, the failed items with their errors, the running ones with their job's progress, the parked ones, and `at`. Give `at` back as `since` to get only the items that changed after it (`changed`). `wait_seconds` (up to 60) holds the answer until something changes, so watch a run with that instead of polling. `item` (an id from `failed`, `running`, `changed`) answers that one item; add `detail: \"full\"` for it whole, with its inputs, outputs and Claude turns. A run that has ended is found here until the engine restarts, and by its file after.", effect: "read", omit: ["brief"], args: { run: "A run's id, from `run_workflow`." }, request: (args) => ({ params: { run: args.run }, query: { ...args, run: undefined, brief: true } }) } },
    },
    async (req, reply) => {
      const { run: id } = req.params;
      let run = await conductor.get(id);
      if (!run) return reply.code(404).send({ error: "not_found", message: `No workflow run "${id}".` });
      // The Runs page asks for none of these: it gets the run whole, as it always did.
      if (!req.query.brief) return run;
      const { item: wanted, detail, since } = req.query;
      if (wanted) {
        const item = run.items.find((i) => i.id === wanted);
        if (!item) return reply.code(404).send({ error: "not_found", message: `Run "${id}" has no item "${wanted}"; its items are listed by \`failed\`, \`running\` and \`changed\`.` });
        if (detail === "full") return item;
        const progress = await conductor.progressOf(item);
        const { inputs: _inputs, outputs, asked, ...rest } = item;
        return { ...rest, ...(progress ? { progress } : {}), ...(outputs ? { outputs: Object.keys(outputs) } : {}), ...(asked ? { asked: asked.length } : {}) };
      }
      const mark = (r: WorkflowRun) => r.items.map((i) => `${i.id}:${i.state}:${i.endedAt ?? ""}`).join("|") + r.state + r.claude.used;
      const wait = Math.min(60, req.query.wait_seconds ?? 0) * 1000;
      if (wait > 0 && (run.state === "running" || run.state === "parked")) {
        const before = mark(run);
        const changed = (r: WorkflowRun) => (since ? briefChanged(r, since) : mark(r) !== before);
        const until = Date.now() + wait;
        // ponytail: polls the run twice a second; a hub subscription would answer sooner but needs the conductor to hand its hub out.
        while (!changed(run) && (run.state === "running" || run.state === "parked") && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          run = (await conductor.get(id)) ?? run;
        }
        const answer = await briefOf(run, since);
        return !changed(run) && (run.state === "running" || run.state === "parked") ? { ...answer, unchanged: true } : answer;
      }
      return briefOf(run, since);
    },
  );

  app.post<{ Params: { run: string }; Body: WorkflowContinueRequest }>(
    "/api/workflow-runs/:run/continue",
    { schema: { params: runParams, body: { type: "object", additionalProperties: false, properties: { item: { type: "string", minLength: 1 }, all: { type: "boolean" }, outputs: { type: "object" }, drop: { type: "boolean" }, undrop: { type: "boolean" } } } } },
    async (req, reply) => {
      const { item, all, outputs, drop, undrop } = req.body ?? {};
      if (!item && all !== true) return reply.code(400).send({ error: "bad_request", message: "Say which parked item goes on (`item`), or `all: true`.", problems: ["item"] });
      if (outputs && (all === true || !item)) return reply.code(400).send({ error: "bad_request", message: "An edited value goes on with one item (`item`), not `all`.", problems: ["outputs"] });
      // A reject is one cut's (330 R4): `all` with `drop` would reject everything waiting, which no one asks for in one click.
      if (drop === true && (all === true || !item || outputs)) return reply.code(400).send({ error: "bad_request", message: "A drop rejects one item (`item`), with no `all` and no `outputs`.", problems: ["drop"] });
      // Undo a reject (340): one item, nothing else said with it.
      if (undrop === true && (all === true || !item || outputs || drop === true)) return reply.code(400).send({ error: "bad_request", message: "An undrop brings one rejected item back (`item`), with no `all`, `outputs` or `drop`.", problems: ["undrop"] });
      try {
        if (undrop === true) return await conductor.undrop(req.params.run, item!);
        return await conductor.continue(req.params.run, all === true ? null : item!, outputs, drop === true);
      } catch (error) {
        return refuse(reply, error);
      }
    },
  );

  /**
   * A run's cuts (340): each source the run cut (a cut's `meta:source` names the run, or the unit it was restored from was the
   * run's), as its Cuts board lists it, kept to the cuts of this run, those restored from its dropped units, and its dropped units.
   */
  if (cuts)
    app.get<{ Params: { run: string } }>("/api/workflow-runs/:run/cuts", { schema: { params: runParams } }, async (req, reply) => {
      const id = req.params.run;
      const run = await conductor.get(id).catch(() => null);
      if (!run) return reply.code(404).send({ error: "not_found", message: `No workflow run "${id}".` });
      const mine = (await cuts.compositions.list()).flatMap((c) => (c.cut && (c.cut.source.run === id || c.cut.source.dropped?.startsWith(`${id}:`)) ? [c.cut.source.source] : []));
      // The sources its cuts are ranges of (349), as its items made them, and the ranges it marked or kept.
      const marked = new Set<string>();
      for (const i of run.items)
        for (const v of Object.values(i.outputs ?? {}).flat())
          if (v?.kind === "cut" && typeof v.data?.source === "string") {
            mine.push(v.data.source);
            marked.add(v.id);
          }
      const sources: SourceCuts[] = [];
      for (const source of [...new Set(mine)].sort()) {
        const all = await sourceCuts(cuts, source);
        const dropped = all.dropped.filter((d) => d.run === id);
        const restored = new Set(dropped.flatMap((d) => d.restored ?? []));
        sources.push({ ...all, cuts: all.cuts.filter((c) => c.run === id || restored.has(c.name)), ranges: all.ranges.filter((r) => r.madeBy.run === id || marked.has(r.id)), dropped });
      }
      return { run: id, sources } satisfies RunCuts;
    });

  /** Run again (inspects-runs 450): a failed item, or every failed item of a step, in the same run; what is above it is not run again. */
  app.post<{ Params: { run: string }; Body: { item?: string; step?: string } }>(
    "/api/workflow-runs/:run/retry",
    {
      schema: { params: runParams, body: { type: "object", additionalProperties: false, properties: { item: { type: "string", minLength: 1 }, step: { type: "string", minLength: 1 } } } },
      config: { tool: { name: "run_again", set: "runs", title: "Run a failed step again", description: "Runs a failed item of a workflow run again, in the same run (`item`, its id from `run_status`), or every failed item of one step (`step`, the step's id). What its failure skipped below it runs too; the steps above it are not run again, so their work and Claude calls aren't redone. Fix what made it fail first (the error says). A cancelled run is refused, and so is an item that hasn't failed.", args: { run: "A run's id.", item: "A failed item's id.", step: "A step's id: every failed item of it." } } },
    },
    async (req, reply) => {
      const { item, step } = req.body ?? {};
      if (!item === !step) return reply.code(400).send({ error: "bad_request", message: "Say which failed item runs again (`item`), or which step's failed items (`step`), not both.", problems: ["item"] });
      try {
        return await conductor.retry(req.params.run, item ? { item } : { step: step! });
      } catch (error) {
        return refuse(reply, error);
      }
    },
  );

  app.post<{ Params: { run: string } }>("/api/workflow-runs/:run/cancel", { schema: { params: runParams }, config: { tool: { name: "cancel_run", set: "runs", title: "Cancel a workflow run", description: "Stops a run that hasn't ended: what hasn't run is skipped and the jobs it started are cancelled. What it already made stays. A run that has ended is refused.", args: { run: "A run's id, from `run_workflow`." } } } }, async (req, reply) => {
    try {
      return await conductor.cancel(req.params.run);
    } catch (error) {
      return refuse(reply, error);
    }
  });
}
