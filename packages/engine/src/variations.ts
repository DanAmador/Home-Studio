import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { CatalogEntry, DescribeResponse, Experiment, Producer } from "@homestudio/contract";
import type { ProducerModule } from "@homestudio/contract/module";
import { normalise } from "@homestudio/runtime/values";
import type { CaseRef, CasesFromShots, CompositionDetail, ExperimentAnswer, ExperimentCase, ExperimentCheck, ExperimentRequest, FilmJob, FootageAnswer, FootageOutdated, FootagePass, FormatNeeds, FormatPassesAnswer, LinkedFootage, SavedExperiment, SaveValueRequest, SavedValues, SceneFootage, SceneVariables, ShotList } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { linkableParameters, linkOf } from "@homestudio/contract/variables";
import { casesOfShots, type ShotOfRecipe } from "./cases";
import { applyPlan, duplicates, planViews, type ViewPlan } from "./views";
import { CompositionError, type Compositions } from "./compositions/compositions";
import { caseValuesOf, parseCaseRef } from "./compositions/linked-footage";
import { needsOf } from "./compositions/pass-needs";
import { passShot, viewFor } from "./compositions/passes";
import { linksFor } from "./compositions/scene-link";
import type { ResolvedProducer } from "./config";
import { ContractViolation, ProducerUnavailable } from "./errors";
import { expandExperiment, ExperimentError, parseExperiment } from "./experiments";
import { FilmRequestError, type FilmQueue } from "./films";
import type { ProducerFiles } from "./producer-files";
import * as z from "zod/v4";
import type { ToolDeclaration } from "./operations";
import { filmsOfCase, newestFilm, takeAndClip } from "./shot-case";
import { StoreError } from "./store";

/** What the variation routes need of the engine. */
/** A recipe put into a composition as a new scene: its values over the recipe's defaults, and who asked. */
export interface SceneRequest {
  producer: string;
  recipe: string;
  set?: Record<string, unknown>;
  requestedBy?: "ui" | "cli" | "agent";
}

export interface VariationSources {
  producerOf(id: string): ResolvedProducer | null;
  adapterOf(id: string): Producer | null;
  files: ProducerFiles;
  queue: FilmQueue;
  /** Writes the queue down, so a 202 is a promise to film even across a crash. */
  flush(): Promise<void>;
  /** HomeStudio's own commit, for the films' manifests. */
  homestudioCommit(): Promise<string | null>;
  /** The producer's shots, grouped as the shot browser shows them. */
  shots(id: string): Promise<ShotList>;
  /** The producer's recipes, as describe answers. */
  recipes(id: string): Promise<DescribeResponse>;
  /** Its next `recipes` asks it again: a recipe was written into it. */
  forgetRecipes?(id: string): void;
  /** Its catalog's entries, for its module to read older text forms by. */
  catalog(id: string): Promise<CatalogEntry[]>;
  /** Its producer module, or null; a module that won't load counts as none. */
  module(id: string): Promise<ProducerModule | null>;
  compositions: Compositions;
  /** Runs `then` with the job once the film making `<producer>/<shot>` lands. */
  awaitFilm(shot: string, then: (job: FilmJob) => Promise<unknown>): void;
  /** Emits that the composition's files changed. */
  filesChanged(name: string): void;
  /** Why a producer's shot is outdated, by its manifest's recipe and commit, or null (`outdated.ts`). */
  outdated(producer: string, manifest: { recipe: string; commit: string }): Promise<string | null>;
}

/** A shot folder's manifest's recipe, commit and filmedAt, or null when it has none to read. */
async function manifestIn(folder: string): Promise<{ recipe: string; commit: string; filmedAt: string | null } | null> {
  const m = await readFile(path.join(folder, "manifest.json"), "utf8").then((t) => JSON.parse(t) as Record<string, unknown>).catch(() => null);
  return asManifest(m);
}

const asManifest = (m: Record<string, unknown> | null) =>
  m && typeof m.recipe === "string" && typeof m.commit === "string" ? { recipe: m.recipe, commit: m.commit, filmedAt: typeof m.filmedAt === "string" ? m.filmedAt : null } : null;

/**
 * A shot's values as the JSON its recipe takes now: each read through `normalise`, with the producer
 * module's reader of its older text forms (`Barrel+Barrel`, `""` for an empty list). A value that can't
 * be read, or that the recipe no longer takes, is left out, so the recipe's default holds.
 */
export function valuesOf(parameters: Record<string, unknown>, recipe: DescribeResponse["recipes"][number] | undefined, module: ProducerModule | null, catalog: CatalogEntry[]): Record<string, unknown> {
  if (!recipe) return parameters;
  const readText = module?.hints?.readText;
  const out: Record<string, unknown> = {};
  for (const spec of recipe.parameters) {
    if (!(spec.name in parameters)) continue;
    const value = normalise(spec, parameters[spec.name], readText ? (s, text) => readText(s, text, catalog) : undefined);
    if (value !== undefined) out[spec.name] = value;
  }
  return out;
}

/** The recipe a manifest names, by the producer's own name for it: as written, else its script kebab-cased and through the recipes' declared older names. */
export function recipeNamed(written: unknown, described: DescribeResponse): string | null {
  if (typeof written !== "string" || written === "") return null;
  if (described.recipes.some((r) => r.name === written)) return written;
  const kebab = written.split("/").pop()!.replace(/\.(cs|mjs|js|ts)$/i, "").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  return described.recipes.find((r) => r.name === kebab || r.aliases?.includes(kebab))?.name ?? null;
}

/** Filming a case again lands beside the old shot (`<case>-2`, …) rather than over it; past this many, something is wrong. */
const MAX_AGAIN = 99;

/**
 * Saved values and variations (HomeStudio#37): values of a producer's value types kept by name for
 * any recipe, and experiments saved, checked case by case, and queued as one film per case. Built on
 * the producer contract alone, so it works for every producer.
 */
export function registerVariations(
  app: FastifyInstance,
  sources: VariationSources,
): { addRecipeScene: (name: string, request: SceneRequest) => Promise<{ status: number; body: unknown }>; saveCompositionCases: (name: string) => Promise<CasesFromShots> } {
  const { files, queue } = sources;
  const notFound = (reply: FastifyReply, what: string) => reply.code(404).send({ error: "not_found", message: what });
  const conflict = (reply: FastifyReply, error: unknown) => {
    if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
    throw error;
  };
  const producerQuery = { type: "object", required: ["producer"], properties: { producer: { type: "string" }, recipe: { type: "string" } } } as const;

  // ---- saved values ----

  app.get<{ Querystring: { producer: string } }>("/api/values", { schema: { querystring: producerQuery } }, async (req, reply) => {
    if (!sources.producerOf(req.query.producer)) return notFound(reply, `No producer "${req.query.producer}".`);
    try {
      return await files.values(req.query.producer);
    } catch (error) {
      return conflict(reply, error);
    }
  });

  const valueBody = {
    type: "object",
    required: ["producer", "type", "name", "value"],
    properties: { producer: { type: "string" }, type: { type: "string", minLength: 1 }, name: { type: "string", minLength: 1, maxLength: 80 }, value: {} },
  } as const;

  app.put<{ Body: SaveValueRequest }>("/api/values", { schema: { body: valueBody } }, async (req, reply): Promise<SavedValues | FastifyReply> => {
    const { producer, type, name, value } = req.body;
    if (!sources.producerOf(producer)) return notFound(reply, `No producer "${producer}".`);
    try {
      return await files.saveValue(producer, type, name, value);
    } catch (error) {
      return conflict(reply, error);
    }
  });

  const valueQuery = { type: "object", required: ["producer", "type", "name"], properties: { producer: { type: "string" }, type: { type: "string" }, name: { type: "string" } } } as const;

  app.delete<{ Querystring: { producer: string; type: string; name: string } }>("/api/values", { schema: { querystring: valueQuery } }, async (req, reply) => {
    const { producer, type, name } = req.query;
    if (!sources.producerOf(producer)) return notFound(reply, `No producer "${producer}".`);
    try {
      return await files.saveValue(producer, type, name, undefined);
    } catch (error) {
      return conflict(reply, error);
    }
  });

  // ---- experiments ----

  app.get<{ Querystring: { producer: string; recipe?: string } }>("/api/experiments", { schema: { querystring: producerQuery } }, async (req, reply) => {
    if (!sources.producerOf(req.query.producer)) return notFound(reply, `No producer "${req.query.producer}".`);
    const saved: SavedExperiment[] = [...(await files.experiments(req.query.producer))]
      .filter(([, e]) => req.query.recipe === undefined || e.recipe === req.query.recipe)
      .map(([name, experiment]) => ({ name, experiment }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return saved;
  });

  const casesQuery = { type: "object", required: ["producer", "name"], properties: { producer: { type: "string" }, name: { type: "string" } } } as const;

  /**
   * A saved experiment's cases as its films would send them, in order, with nothing asked of the producer: what a grid of
   * its cases is drawn from (each case's point on it), and what a cell's Film sends. Each case's `check` is null.
   */
  app.get<{ Querystring: { producer: string; name: string } }>("/api/experiments/cases", { schema: { querystring: casesQuery } }, async (req, reply) => {
    if (!sources.producerOf(req.query.producer)) return notFound(reply, `No producer "${req.query.producer}".`);
    const experiment = (await files.experiments(req.query.producer)).get(req.query.name);
    if (!experiment) return notFound(reply, `No saved experiment "${req.query.name}" in ${req.query.producer}.`);
    try {
      const cases: ExperimentCase[] = expandExperiment(experiment).map((c) => ({ ...c, check: null }));
      return { cases, ok: true, problems: [] } satisfies ExperimentCheck;
    } catch (error) {
      if (error instanceof ExperimentError) return { cases: [], ok: false, problems: error.problems.length ? error.problems : [error.message] } satisfies ExperimentCheck;
      throw error;
    }
  });

  /** Expands an experiment and asks the producer's check about every case, one at a time (the Editor runs one command at a time). */
  async function check(producer: Producer, experiment: unknown): Promise<ExperimentCheck & { parsed?: ReturnType<typeof parseExperiment> }> {
    let parsed;
    let combos;
    try {
      parsed = parseExperiment(experiment);
      combos = expandExperiment(parsed);
    } catch (error) {
      if (error instanceof ExperimentError) return { cases: [], ok: false, problems: error.problems.length ? error.problems : [error.message] };
      throw error;
    }
    const cases: ExperimentCase[] = [];
    for (const combo of combos) {
      try {
        cases.push({ ...combo, check: await producer.check({ recipe: parsed.recipe, parameters: combo.parameters }) });
      } catch (error) {
        if (!(error instanceof ProducerUnavailable)) throw error;
        cases.push({ ...combo, check: null, unchecked: { code: error.refusal, message: error.message } });
      }
    }
    return { cases, ok: cases.every((c) => c.check === null || c.check.ok), problems: [], parsed };
  }

  const unavailable = (reply: FastifyReply, error: unknown) => {
    if (error instanceof ContractViolation) return reply.code(502).send({ error: "contract_violation", message: error.message });
    throw error;
  };

  const checkBody = { type: "object", required: ["producer", "experiment"], properties: { producer: { type: "string" }, experiment: { type: "object" } } } as const;

  /** Checks an experiment without saving or queuing anything: what the Vary panel shows as you edit. */
  app.post<{ Body: { producer: string; experiment: unknown } }>("/api/experiments/check", { schema: { body: checkBody } }, async (req, reply) => {
    const producer = sources.adapterOf(req.body.producer);
    if (!producer) return notFound(reply, `No producer "${req.body.producer}".`);
    try {
      const { parsed: _parsed, ...answer } = await check(producer, req.body.experiment);
      return answer;
    } catch (error) {
      return unavailable(reply, error);
    }
  });

  const experimentBody = {
    type: "object",
    required: ["producer", "name", "experiment"],
    properties: {
      producer: { type: "string" },
      name: { type: "string" },
      experiment: { type: "object" },
      queue: { type: "boolean" },
      requestedBy: { enum: ["ui", "cli", "agent"] },
    },
  } as const;

  /**
   * Saves an experiment, checks every case, and, when asked and none failed, queues one film per case
   * into `<name>/<case>`. A case filmed before lands beside it as `<case>-2`. Saved whenever it expands,
   * so a variation that fails a check is kept to fix.
   */
  app.post<{ Body: ExperimentRequest }>("/api/experiments", { schema: { body: experimentBody } }, async (req, reply) => {
    const { producer: id, name, requestedBy = "ui" } = req.body;
    const producer = sources.adapterOf(id);
    if (!producer) return notFound(reply, `No producer "${id}".`);
    let checked;
    try {
      checked = await check(producer, req.body.experiment);
    } catch (error) {
      return unavailable(reply, error);
    }
    const { parsed, ...result } = checked;
    const answer: ExperimentAnswer = { ...result, name, jobs: [] };
    if (!parsed || result.problems.length) return reply.code(422).send(answer);
    try {
      await files.saveExperiment(id, name, parsed);
    } catch (error) {
      if (error instanceof StoreError) return reply.code(400).send({ error: "bad_request", message: error.message });
      throw error;
    }
    if (!req.body.queue) return answer;
    if (!result.ok) return reply.code(422).send(answer);

    const homestudio = await sources.homestudioCommit();
    const jobs: FilmJob[] = [];
    for (const c of result.cases) jobs.push(enqueueAgain({ producer: id, recipe: parsed.recipe, parameters: c.parameters, requestedBy }, `${name}/${c.name}`, homestudio));
    await sources.flush();
    return reply.code(202).send({ ...answer, jobs });
  });

  /**
   * Taking the view out of the cases (HomeStudio#53, ADR 0003): the plan for every experiment saved before
   * views, by the view parameters each recipe declares (`role: "view"`), or by `parameters` when asked
   * (a preview, before the producer declares them), and the experiments that hold the same cases twice.
   * Nothing is written unless `apply`, which saves each planned experiment as the plan says.
   */
  const viewsBody = {
    type: "object",
    required: ["producer"],
    additionalProperties: false,
    properties: { producer: { type: "string" }, parameters: { type: "array", maxItems: 100, items: { type: "string" } }, apply: { type: "boolean" } },
  } as const;
  app.post<{ Body: { producer: string; parameters?: string[]; apply?: boolean } }>("/api/experiments/views", { schema: { body: viewsBody } }, async (req, reply) => {
    const { producer: id, parameters, apply = false } = req.body;
    if (!sources.producerOf(id)) return notFound(reply, `No producer "${id}".`);
    let described: DescribeResponse | null = null;
    if (!parameters) {
      try {
        described = await sources.recipes(id);
      } catch (error) {
        return unavailable(reply, error);
      }
    }
    const declared = (recipe: string) => new Set((described?.recipes.find((r) => r.name === recipe)?.parameters ?? []).filter((p) => p.role === "view").map((p) => p.name));
    const asked = parameters ? new Set(parameters) : null;
    const experiments = await files.experiments(id);
    const plans: ViewPlan[] = [];
    for (const [name, experiment] of [...experiments].sort(([a], [b]) => a.localeCompare(b))) {
      const plan = planViews(name, experiment, asked ?? declared(experiment.recipe));
      if (plan) plans.push(plan);
    }
    if (apply) {
      for (const plan of plans) await files.saveExperiment(id, plan.experiment, applyPlan(experiments.get(plan.experiment)!, plan));
    }
    return { producer: id, source: asked ? "asked" : "describe", plans, duplicates: duplicates(experiments), applied: apply && plans.length > 0 };
  });

  /**
   * Every shot's recipe and values saved as a case (HomeStudio#47), so footage can be deleted and filmed
   * again from its case. Merged into the experiments the store already holds: a case already there is
   * kept as it is. Each case is checked, one at a time, and saved even when its check fails, so the
   * answer says which won't film as they are. With `dryRun`, nothing is checked or saved.
   */
  const fromShotsBody = { type: "object", required: ["producer"], additionalProperties: false, properties: { producer: { type: "string" }, dryRun: { type: "boolean" } } } as const;
  app.post<{ Body: { producer: string; dryRun?: boolean } }>("/api/experiments/from-shots", { schema: { body: fromShotsBody } }, async (req, reply): Promise<CasesFromShots | FastifyReply> => {
    const { producer: id, dryRun = false } = req.body;
    const resolved = sources.producerOf(id);
    const producer = sources.adapterOf(id);
    if (!resolved || !producer) return notFound(reply, `No producer "${id}".`);
    let described: DescribeResponse;
    try {
      described = await sources.recipes(id);
    } catch (error) {
      if (error instanceof ProducerUnavailable) return reply.code(503).send({ error: error.refusal, message: error.message });
      throw error;
    }
    const list = await sources.shots(id);
    const { module, catalog } = await readersOf(id);
    const shots = await Promise.all(
      list.shots.map(async (s) => {
        const manifest = await readFile(path.join(resolved.shotsDir, ...s.id.split("/"), "manifest.json"), "utf8").then((t) => JSON.parse(t) as Record<string, unknown>).catch(() => null);
        const parameters = manifest && typeof manifest.parameters === "object" && manifest.parameters !== null ? (manifest.parameters as Record<string, unknown>) : null;
        const recipe = parameters ? recipeNamed(manifest!.recipe, described) : null;
        const spec = described.recipes.find((r) => r.name === recipe);
        // A take's shot films its take's case with its clip named: saved, it is a case of its own folder's name, so the case itself keeps filming the whole take.
        const kase = s.group && s.take !== null && s.clip !== null ? s.name : s.case;
        return { id: s.id, group: s.group, case: kase, recipe, parameters: valuesOf(parameters ?? {}, spec, module, catalog), filmedAt: s.filmedAt };
      }),
    );
    if (dryRun) return { ...preview(shots), left: casesOfShots(shots).left };
    const saved = await saveCases(id, producer, shots);
    if ("error" in saved) return unavailable(reply, saved.error);
    return saved.answer;
  });

  /** What reads a producer's older text forms: its module and its catalog. Neither is required. */
  async function readersOf(id: string) {
    return { module: await sources.module(id).catch(() => null), catalog: await sources.catalog(id).catch(() => [] as CatalogEntry[]) };
  }

  /** The experiments cases would be added to, without checking or saving anything. */
  function preview(shots: ShotOfRecipe[]): Pick<CasesFromShots, "experiments"> {
    return { experiments: casesOfShots(shots).save.map(({ name, experiment, from }) => ({ name, recipe: experiment.recipe, added: (experiment.cases ?? []).map((c) => ({ case: c.name, from: from[c.name]! })), failed: [] })) };
  }

  /**
   * Saves shots as cases, merged into the experiments the store holds (a case already there is kept as
   * it is), checking each new one. Answers the cases each shot became, by shot id, beside the answer.
   */
  async function saveCases(id: string, producer: Producer, shots: ShotOfRecipe[]): Promise<{ answer: CasesFromShots; caseOf: Map<string, { experiment: string; case: string }> } | { error: unknown }> {
    const { save, left } = casesOfShots(shots);
    const saved = await files.experiments(id);
    const answer: CasesFromShots = { experiments: [], left };
    const caseOf = new Map<string, { experiment: string; case: string }>();
    for (const { name, experiment, from } of save) {
      for (const [c, shot] of Object.entries(from)) caseOf.set(shot, { experiment: name, case: c });
      const before = saved.get(name);
      const known = new Set(before && "cases" in before ? (before.cases ?? []).map((c) => c.name) : []);
      const added = (experiment.cases ?? []).filter((c) => !known.has(c.name));
      if (added.length === 0) continue;
      const merged = before ? { ...before, cases: [...("cases" in before ? (before.cases ?? []) : []), ...added] } : experiment;
      const entry = { name, recipe: experiment.recipe, added: added.map((c) => ({ case: c.name, from: from[c.name]! })), failed: [] as { case: string; problems: string[] }[] };
      let checked;
      try {
        checked = await check(producer, merged);
      } catch (error) {
        return { error };
      }
      if (!checked.parsed) {
        entry.failed.push({ case: "*", problems: checked.problems });
      } else {
        await files.saveExperiment(id, name, checked.parsed);
        const fresh = new Set(added.map((c) => c.name));
        for (const c of checked.cases) if (fresh.has(c.name) && c.check && !c.check.ok) entry.failed.push({ case: c.name, problems: c.check.problems.map((p) => p.message) });
      }
      answer.experiments.push(entry);
    }
    return { answer, caseOf };
  }

  /**
   * A composition's shots saved as cases (HomeStudio#47): each one its composition plays without a case has its recipe and values, as
   * its manifest says, saved as a case of `<composition>-<recipe>`, and the composition notes which case each shot is. A shot of no
   * recipe the producer describes (a UI still, for now) stays without one. A shot added to a composition is saved so when it's added
   * (HomeStudio#91). In the same change, each scene played from a case with no variables yet gets its case's values as its variables
   * (spec Goal 16). Throws CompositionError, ProducerUnavailable, or what checking a case threw.
   */
  async function saveCompositionCases(name: string): Promise<CasesFromShots> {
    const { compositions } = sources;
    const detail = await compositions.read(name);
    const answer: CasesFromShots = { experiments: [], left: [] };
    const cases = new Map<string, { experiment: string; case: string }>();
    const links: SceneVariables[] = [];
    for (const producerId of new Set(detail.footage.map((f) => f.producer))) {
      const producer = sources.adapterOf(producerId);
      if (!producer) continue;
      const described = await sources.recipes(producerId);
      const { module, catalog } = await readersOf(producerId);
      const resolved = sources.producerOf(producerId)!;
      const shots: ShotOfRecipe[] = [];
      // Only the shots it plays without a case: one it has a case for keeps it.
      for (const f of detail.footage.filter((f) => f.producer === producerId && !f.case)) {
        const manifest = detail.source ? compositions.manifestOf(detail.name, f.shot) : await readFile(path.join(resolved.shotsDir, ...sceneOf(detail.shotsInOrder, f.shot)!.shot.split("/"), "manifest.json"), "utf8").then((t) => JSON.parse(t) as Record<string, unknown>).catch(() => null);
        const parameters = manifest && typeof manifest.parameters === "object" && manifest.parameters !== null ? (manifest.parameters as Record<string, unknown>) : null;
        const recipe = parameters ? recipeNamed(manifest!.recipe, described) : null;
        const spec = described.recipes.find((r) => r.name === recipe);
        shots.push({ id: f.shot, group: recipe ? `${detail.name}-${recipe}` : null, case: f.shot, recipe, parameters: valuesOf(parameters ?? {}, spec, module, catalog), filmedAt: typeof manifest?.filmedAt === "string" ? manifest.filmedAt : null });
      }
      if (shots.length > 0) {
        const saved = await saveCases(producerId, producer, shots);
        if ("error" in saved) throw saved.error;
        answer.experiments.push(...saved.answer.experiments);
        answer.left.push(...saved.answer.left);
        for (const [shot, ref] of saved.caseOf) cases.set(shot, ref);
      }
      links.push(...linksFor(detail, cases, producerId, described.recipes, catalog, await files.experiments(producerId)));
    }
    await compositions.setCases(detail.name, cases, links);
    return answer;
  }

  app.post<{ Params: { name: string } }>("/api/compositions/:name/cases", async (req, reply) => {
    try {
      return await saveCompositionCases(req.params.name);
    } catch (error) {
      if (error instanceof CompositionError) return reply.code(error.status).send({ error: "not_found", message: error.message });
      if (error instanceof ProducerUnavailable) return reply.code(503).send({ error: error.refusal, message: error.message });
      return unavailable(reply, error);
    }
  });

  /**
   * Films each of a composition's clips a second time from its case (HomeStudio#49), beside its first film
   * (`<case>-2`, …), so the determinism report has two films to compare. The composition keeps its footage.
   * `…/takes` is its old name, from before a take meant one run of several shots (HomeStudio#86).
   */
  const secondFilmsBody = { type: "object", additionalProperties: false, properties: { requestedBy: { enum: ["ui", "cli", "agent"] } } } as const;
  const secondFilms = async (req: FastifyRequest<{ Params: { name: string }; Body: { requestedBy?: "ui" | "cli" | "agent" } }>, reply: FastifyReply) => {
    let detail;
    try {
      detail = await sources.compositions.read(req.params.name);
    } catch (error) {
      if (error instanceof CompositionError) return reply.code(error.status).send({ error: "not_found", message: error.message });
      throw error;
    }
    const answer = { queued: [] as { shot: string; job: string }[], uncased: [] as string[] };
    const homestudio = await sources.homestudioCommit();
    for (const f of detail.footage.filter((x) => x.media === "clip")) {
      const saved = f.case ? (await files.experiments(f.producer)).get(f.case.experiment) : undefined;
      const set = saved && "cases" in saved ? saved.cases?.find((c) => c.name === f.case!.case)?.set : undefined;
      if (!f.case || !saved || !set) {
        answer.uncased.push(f.shot);
        continue;
      }
      const job = enqueueAgain({ producer: f.producer, recipe: saved.recipe, parameters: { ...(saved.fixed ?? {}), ...set }, requestedBy: req.body?.requestedBy ?? "agent" }, `${f.case.experiment}/${f.case.case}`, homestudio);
      answer.queued.push({ shot: f.shot, job: job.id });
    }
    await sources.flush();
    return answer;
  };
  for (const route of ["/api/compositions/:name/second-films", "/api/compositions/:name/takes"]) {
    app.post<{ Params: { name: string }; Body: { requestedBy?: "ui" | "cli" | "agent" } }>(route, { schema: { body: secondFilmsBody } }, secondFilms);
  }

  /**
   * Films back a composition's missing shots (HomeStudio#47): a shot whose clip or still is gone goes
   * back in from its case's newest film, or, when its case hasn't been filmed, from a film queued now,
   * which goes in once it lands. When asked to overwrite, or for specific shots, each is filmed again
   * from its case and put back in when it lands, replacing the footage there.
   */
  const refilmBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      requestedBy: { enum: ["ui", "cli", "agent"] },
      shots: { type: "array", maxItems: 200, items: { type: "string", minLength: 1, maxLength: 200 } },
      overwrite: { type: "boolean" },
      outdated: { type: "boolean" },
      format: { type: "string", pattern: "^\\d+x\\d+$" },
    },
  } as const;
  app.post<{ Params: { name: string }; Body: { requestedBy?: "ui" | "cli" | "agent"; shots?: string[]; overwrite?: boolean; outdated?: boolean; format?: string } }>("/api/compositions/:name/refilm", { schema: { body: refilmBody }, config: { tool: REFILM_TOOL } }, async (req, reply) => {
    const { compositions } = sources;
    let detail;
    try {
      detail = await compositions.read(req.params.name);
    } catch (error) {
      if (error instanceof CompositionError) return reply.code(error.status).send({ error: "not_found", message: error.message });
      throw error;
    }
    // A shot a composition made before plays without a case (HomeStudio#91): its case is saved now, if its producer can say its recipe.
    if (!detail.source && detail.footage.some((f) => !f.case)) {
      await saveCompositionCases(detail.name).catch(() => null);
      detail = await compositions.read(req.params.name);
    }
    const answer = { copied: [] as string[], queued: [] as { shot: string; job: string }[], uncased: [] as string[] };
    const homestudio = await sources.homestudioCommit();
    if (req.body?.format) return filmPasses(detail, req.body.format, req.body, answer, homestudio, reply);
    if (req.body?.outdated) return filmOutdated(detail, req.body.requestedBy ?? "agent", answer, homestudio);
    const overwrite = req.body?.overwrite ?? false;
    const requestedShots = req.body?.shots;
    const targets = requestedShots && requestedShots.length > 0
      ? detail.footage.filter((f) => requestedShots.includes(f.shot))
      : overwrite
        ? detail.footage
        : detail.footage.filter((f) => !f.present);

    const mustFilm = overwrite || (requestedShots !== undefined && requestedShots.length > 0);

    for (const f of targets) {
      if (!f.case) {
        answer.uncased.push(f.shot);
        continue;
      }
      const producer = sources.producerOf(f.producer);
      const saved = (await files.experiments(f.producer)).get(f.case.experiment);
      const set = saved && "cases" in saved ? saved.cases?.find((c) => c.name === f.case!.case)?.set : undefined;
      if (!producer || !saved || !set) {
        answer.uncased.push(f.shot);
        continue;
      }
      if (!mustFilm) {
        const filmed = await newestFilm(producer.shotsDir, f.case, await files.experiments(f.producer));
        if (filmed) {
          await compositions.putFootage(detail.name, f.shot, f.producer, filmed);
          sources.filesChanged(detail.name);
          answer.copied.push(f.shot);
          continue;
        }
      }
      const job = enqueueAgain({ producer: f.producer, recipe: saved.recipe, parameters: { ...(saved.fixed ?? {}), ...set }, requestedBy: req.body?.requestedBy ?? "agent" }, `${f.case.experiment}/${f.case.case}`, homestudio);
      const shot = f.shot;
      sources.awaitFilm(`${f.producer}/${job.shot}`, async (landed) => {
        const filmed = landedShot(producer.shotsDir, landed, f.case?.clip);
        if (filmed === null) return console.warn(`${detail.name}: the film of ${job.shot} has no clip "${f.case?.clip}": ${shot}'s footage is left as it was.`);
        await compositions.putFootage(detail.name, shot, f.producer, filmed);
        sources.filesChanged(detail.name);
      });
      answer.queued.push({ shot: f.shot, job: job.id });
    }
    await sources.flush();
    return answer;
  });

  /**
   * Refilm outdated (HomeStudio#82): each shot whose film is outdated, and that has no newer film
   * that isn't, is filmed again from its case, beside its films. The new film is offered (`newer` in
   * the composition's outdated footage), never put in by itself: the composition keeps what it plays
   * until someone puts the new one in (ADR 0002).
   */
  async function filmOutdated(detail: CompositionDetail, requestedBy: "ui" | "cli" | "agent", answer: { copied: string[]; queued: { shot: string; job: string }[]; uncased: string[] }, homestudio: string | null) {
    for (const f of await footageOutdated(detail)) {
      if (!f.outdated || (f.newer && !f.newer.outdated)) continue;
      const footage = detail.footage.find((x) => x.shot === f.shot)!;
      const saved = footage.case ? (await files.experiments(f.producer)).get(footage.case.experiment) : undefined;
      const set = saved && "cases" in saved ? saved.cases?.find((c) => c.name === footage.case!.case)?.set : undefined;
      if (!footage.case || !saved || !set) {
        answer.uncased.push(f.shot);
        continue;
      }
      const job = enqueueAgain({ producer: f.producer, recipe: saved.recipe, parameters: { ...(saved.fixed ?? {}), ...set }, requestedBy }, `${footage.case.experiment}/${footage.case.case}`, homestudio);
      answer.queued.push({ shot: f.shot, job: job.id });
    }
    await sources.flush();
    return answer;
  }

  /** Each shot the composition plays: whether its film is outdated, and a newer film of its case on offer. */
  async function footageOutdated(detail: CompositionDetail): Promise<FootageOutdated[]> {
    const playing = await sources.compositions.playing(detail.name);
    const out: FootageOutdated[] = [];
    for (const f of detail.footage) {
      const producer = sources.producerOf(f.producer);
      const id = playing.get(f.shot) ?? null;
      const played = detail.source ? asManifest(sources.compositions.manifestOf(detail.name, f.shot)) : producer && id ? await manifestIn(path.join(producer.shotsDir, ...id.split("/"))) : null;
      const outdated = played ? await sources.outdated(f.producer, played) : null;
      let newer: FootageOutdated["newer"] = null;
      if (producer && f.case) {
        const filmed = await newestFilm(producer.shotsDir, f.case, await files.experiments(f.producer));
        const m = filmed && filmed !== id ? await manifestIn(path.join(producer.shotsDir, ...filmed.split("/"))) : null;
        if (filmed && m && (!played?.filmedAt || (m.filmedAt ?? "") > played.filmedAt)) newer = { shot: filmed, filmedAt: m.filmedAt, outdated: await sources.outdated(f.producer, m) };
      }
      out.push({ shot: f.shot, producer: f.producer, playing: id, outdated, newer });
    }
    return out;
  }

  app.get<{ Params: { name: string } }>("/api/compositions/:name/outdated", async (req, reply) => {
    try {
      return await footageOutdated(await sources.compositions.read(req.params.name));
    } catch (error) {
      if (error instanceof CompositionError) return reply.code(error.status).send({ error: "not_found", message: error.message });
      throw error;
    }
  });

  /**
   * Puts a film of a shot's case in to play, an offered newer film taken: beside the films its scene holds, so the one
   * it played stays a choice (`add_scene_alternative`). Only a film of its own case.
   */
  const useBody = { type: "object", required: ["shot"], additionalProperties: false, properties: { shot: { type: "string", minLength: 1, maxLength: 200 } } } as const;
  app.put<{ Params: { name: string; shot: string }; Body: { shot: string } }>("/api/compositions/:name/footage/:shot", { schema: { body: useBody }, config: { tool: LINKED_TOOLS.newer } }, async (req, reply) => {
    const { compositions } = sources;
    try {
      const detail = await compositions.read(req.params.name);
      const f = detail.footage.find((x) => x.shot === req.params.shot);
      if (!f) return reply.code(404).send({ error: "not_found", message: `"${detail.name}" plays no shot "${req.params.shot}".` });
      const own = f.case ? `${f.case.experiment}/${f.case.case}` : null;
      const film = req.body.shot;
      const producer = sources.producerOf(f.producer);
      const ofCase = f.case && producer ? await filmsOfCase(producer.shotsDir, f.case, await files.experiments(f.producer)) : [];
      if (!own || !ofCase.includes(film)) {
        return reply.code(409).send({ error: "conflict", message: own ? `"${film}" isn't a film of ${f.shot}'s case, ${own}.` : `${f.shot} has no case, so no other film of it can go in.` });
      }
      const updated = await compositions.putFootage(detail.name, f.shot, f.producer, film);
      sources.filesChanged(detail.name);
      return updated;
    } catch (error) {
      if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : "conflict", message: error.message });
      throw error;
    }
  });

  /**
   * A format's passes (ADR 0003): each shot's case filmed once more through the experiment's view for
   * the format's shape (`tall` for 9:16), which is made at 4K for that shape when the experiment has
   * none. The case's own values stay the case's; the view's size and camera win over any the case still
   * holds. Each lands as `<experiment>/<case>-in-<view>` and goes in as the shot's pass in that format.
   * Without `overwrite` or named shots, a pass already filmed is put in rather than filmed again.
   */
  async function filmPasses(
    detail: CompositionDetail,
    formatId: string,
    body: { requestedBy?: "ui" | "cli" | "agent"; shots?: string[]; overwrite?: boolean },
    answer: { copied: string[]; queued: { shot: string; job: string }[]; uncased: string[] },
    homestudio: string | null,
    reply: FastifyReply,
  ) {
    const { compositions } = sources;
    const format = detail.formats.slice(1).find((f) => f.id === formatId);
    if (!format) return reply.code(404).send({ error: "not_found", message: `"${detail.name}" has no format ${formatId} besides its own (${detail.formats[0]?.id}).` });
    const view = viewFor(format);
    const named = body.shots && body.shots.length > 0;
    const mustFilm = (body.overwrite ?? false) || !!named;
    const targets = detail.footage.filter((f) => (named ? body.shots!.includes(f.shot) : true));
    for (const f of targets) {
      const producer = f.case ? sources.producerOf(f.producer) : undefined;
      const saved = f.case ? (await files.experiments(f.producer)).get(f.case.experiment) : undefined;
      const set = saved && "cases" in saved ? saved.cases?.find((c) => c.name === f.case!.case)?.set : undefined;
      if (!f.case || !producer || !saved || !set) {
        answer.uncased.push(f.shot);
        continue;
      }
      // The experiment keeps the view by name, so the owner can tune its camera once for every case.
      let views = saved.views ?? {};
      if (!views[view.name]) {
        views = { ...views, [view.name]: { size: view.size } };
        await files.saveExperiment(f.producer, f.case.experiment, { ...saved, views });
      }
      const shot = passShot(f.case.experiment, f.case.case, view.name);
      if (!mustFilm) {
        const [experiment, pass] = shot.split("/") as [string, string];
        const filmed = await newestFilm(producer.shotsDir, { experiment, case: pass, ...(f.case.clip ? { clip: f.case.clip } : {}) }, await files.experiments(f.producer));
        if (filmed) {
          await compositions.putPass(detail.name, f.shot, f.producer, filmed, format.id);
          sources.filesChanged(detail.name);
          answer.copied.push(f.shot);
          continue;
        }
      }
      const parameters = { ...(saved.fixed ?? {}), ...set, ...views[view.name] };
      const job = enqueueAgain({ producer: f.producer, recipe: saved.recipe, parameters, requestedBy: body.requestedBy ?? "agent" }, shot, homestudio);
      const slot = f.shot;
      const clip = f.case.clip;
      sources.awaitFilm(`${f.producer}/${job.shot}`, async (landed) => {
        const filmed = landedShot(producer.shotsDir, landed, clip);
        if (filmed === null) return console.warn(`${detail.name}: the film of ${job.shot} has no clip "${clip}": ${slot}'s ${format.id} pass is left as it was.`);
        await compositions.putPass(detail.name, slot, f.producer, filmed, format.id);
        sources.filesChanged(detail.name);
      });
      answer.queued.push({ shot: f.shot, job: job.id });
    }
    await sources.flush();
    return answer;
  }

  /**
   * A recipe put into a composition as a new scene, before it's filmed: its values (the recipe's
   * defaults where left out) are saved as a new case of `<composition>-<recipe>`, named after the
   * scene, and checked; the scene holds its place on the timeline and is filmed from the case at once,
   * playing the film once it lands. A case check refuses adds nothing.
   */
  const sceneBody = {
    type: "object",
    required: ["producer", "recipe"],
    additionalProperties: false,
    properties: {
      producer: { type: "string" },
      recipe: { type: "string", minLength: 1 },
      set: { type: "object" },
      requestedBy: { enum: ["ui", "cli", "agent"] },
    },
  } as const;
  /** Adds a recipe to a composition as a new scene (below): what the route and Claude's `add_recipe_scene` both do. */
  async function addRecipeScene(name: string, request: SceneRequest): Promise<{ status: number; body: unknown }> {
    const { compositions } = sources;
    const { producer: id, recipe, requestedBy = "ui" } = request;
    const set = request.set ?? {};
    const adapter = sources.adapterOf(id);
    if (!adapter || !sources.producerOf(id)) return { status: 404, body: { error: "not_found", message: `No producer "${id}".` } };
    let slot: string;
    try {
      slot = await compositions.freeSlotFor(name, recipe);
    } catch (error) {
      if (error instanceof CompositionError) return { status: error.status, body: { error: error.status === 404 ? "not_found" : "conflict", message: error.message } };
      throw error;
    }
    const spec = (await sources.recipes(id)).recipes.find((r) => r.name === recipe);
    if (!spec) return { status: 404, body: { error: "not_found", message: `${id} has no recipe "${recipe}".` } };
    const experimentName = `${name}-${recipe}`;
    const before = (await files.experiments(id)).get(experimentName);
    const merged = before ? { ...before, cases: [...("cases" in before ? (before.cases ?? []) : []), { name: slot, set }] } : { recipe, cases: [{ name: slot, set }] };
    const checked = await check(adapter, merged);
    const mine = checked.cases.find((c) => c.name === slot || c.name.endsWith(`/${slot}`));
    if (!checked.parsed || (mine?.check && !mine.check.ok)) {
      return { status: 422, body: { error: "unprocessable", message: [...checked.problems, ...(mine?.check?.problems ?? []).map((p) => p.message)].join(" ") || "Check refused it.", problems: mine?.check?.problems ?? [] } };
    }
    await files.saveExperiment(id, experimentName, checked.parsed);
    const length = spec.length ? Number(set[spec.length] ?? spec.parameters.find((p) => p.name === spec.length)?.default) : NaN;
    // Its new case's values as the scene's variables from the start (spec Goal 16); a scene recipe's scene declares its own.
    const variables = spec.media === "scene" ? undefined : linkOf(linkableParameters(spec.parameters), caseValuesOf(checked.parsed, slot) ?? { ...(checked.parsed.fixed ?? {}), ...set }, (await readersOf(id)).catalog);
    const detail = await compositions.addCaseScene(name, { slot, producer: id, recipe, case: { experiment: experimentName, case: slot }, seconds: Number.isFinite(length) && length > 0 ? length : 5, ...(variables ? { variables } : {}) });
    const homestudio = await sources.homestudioCommit();
    const job = enqueueAgain({ producer: id, recipe, parameters: { ...(checked.parsed.fixed ?? {}), ...set }, requestedBy }, `${experimentName}/${slot}`, homestudio);
    sources.awaitFilm(`${id}/${job.shot}`, async () => {
      await compositions.putFootage(name, slot, id, job.shot);
      sources.filesChanged(name);
    });
    await sources.flush();
    return { status: 201, body: { composition: detail, slot, job } };
  }

  app.post<{ Params: { name: string }; Body: SceneRequest }>("/api/compositions/:name/scenes", { schema: { body: sceneBody }, config: { tool: SCENE_TOOL } }, async (req, reply) => {
    try {
      const { status, body } = await addRecipeScene(req.params.name, req.body);
      return reply.code(status).send(body);
    } catch (error) {
      return unavailable(reply, error);
    }
  });

  /**
   * "Make it a recipe" (CONTEXT.md, "Authored scene"): an authored scene's HTML written as a recipe of the
   * store's scenes producer, saved as a case of `<composition>-<recipe>` and filmed at once (a scene films
   * in a moment), its scene playing the film by reference once it lands; until then it plays as it was.
   */
  async function makeSceneRecipe(name: string, slot: string, recipe: string, requestedBy: "ui" | "cli" | "agent"): Promise<{ status: number; body: unknown }> {
    const { compositions } = sources;
    const producer = sources.producerOf(SCENES);
    const adapter = sources.adapterOf(SCENES);
    if (!producer || !adapter) return { status: 404, body: { error: "not_found", message: `No "${SCENES}" producer to make it a recipe of: homestudio.config.json lists it as { "id": "scenes", "adapter": "command", "command": ["node", "producer.mjs"] }, with its producer.mjs in the store's sites/scenes.` } };
    try {
      await compositions.sceneRecipe(name, slot, producer.path, recipe);
    } catch (error) {
      if (error instanceof CompositionError) return { status: error.status, body: { error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message } };
      throw error;
    }
    sources.forgetRecipes?.(SCENES);
    if (!(await sources.recipes(SCENES)).recipes.some((r) => r.name === recipe)) return { status: 502, body: { error: "bad_producer", message: `The scenes producer doesn't describe "${recipe}" after it was written.` } };
    const experimentName = `${name}-${recipe}`;
    const before = (await files.experiments(SCENES)).get(experimentName);
    const merged = before ? { ...before, cases: [...("cases" in before ? (before.cases ?? []) : []), { name: slot, set: {} }] } : { recipe, cases: [{ name: slot, set: {} }] };
    const checked = await check(adapter, merged);
    if (!checked.parsed) return { status: 422, body: { error: "unprocessable", message: checked.problems.join(" ") || "Check refused it." } };
    await files.saveExperiment(SCENES, experimentName, checked.parsed);
    const detail = await compositions.authoredToCase(name, slot, { producer: SCENES, recipe, case: { experiment: experimentName, case: slot } });
    const job = enqueueAgain({ producer: SCENES, recipe, parameters: { ...(checked.parsed.fixed ?? {}) }, requestedBy }, `${experimentName}/${slot}`, await sources.homestudioCommit());
    sources.awaitFilm(`${SCENES}/${job.shot}`, async () => {
      await compositions.putFootage(name, slot, SCENES, job.shot);
      sources.filesChanged(name);
    });
    await sources.flush();
    return { status: 201, body: { composition: detail, slot, recipe, job } };
  }

  const recipeBody = { type: "object", required: ["recipe"], additionalProperties: false, properties: { recipe: { type: "string" }, requestedBy: { enum: ["ui", "cli", "agent"] } } } as const;
  app.post<{ Params: { name: string; slot: string }; Body: { recipe: string; requestedBy?: "ui" | "cli" | "agent" } }>(
    "/api/compositions/:name/scenes/:slot/recipe",
    { schema: { body: recipeBody }, config: { tool: LINKED_TOOLS.sceneRecipe } },
    async (req, reply) => {
      try {
        const { status, body } = await makeSceneRecipe(req.params.name, req.params.slot, req.body.recipe, req.body.requestedBy ?? "ui");
        return reply.code(status).send(body);
      } catch (error) {
        return unavailable(reply, error);
      }
    },
  );

  // ---- footage an authored scene names by its case (`data-case`)

  /** A composition error as its answer: 404, 409, 400. */
  const compositionError = (reply: FastifyReply, error: unknown) => {
    if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    if (error instanceof ProducerUnavailable) return reply.code(503).send({ error: error.refusal, message: error.message });
    return unavailable(reply, error);
  };

  /** The saved experiment and the combination a linked footage's case films, or why there's none. */
  async function caseOfLink(link: LinkedFootage): Promise<{ experiment: Experiment; parameters: Record<string, unknown> }> {
    let experiment = (await files.experiments(link.producer)).get(link.case.experiment);
    if (!experiment || !(experiment.cases ?? []).some((c) => c.name === link.case.case)) {
      // An unsaved case (ADR 0002: every shot is filmed from a case) is saved from its film's manifest the first time it's filmed.
      if (!link.recipe || !link.values) throw new CompositionError(404, `${link.producer} has no saved case ${link.case.experiment}/${link.case.case}, and its film's manifest names no recipe this producer describes.`);
      if (experiment && experiment.recipe !== link.recipe) throw new CompositionError(409, `${link.case.experiment} films ${experiment.recipe}, but ${link.case.case}'s film is of ${link.recipe}.`);
      // A film's camera is a view, never part of its case (ADR 0003): without the recipe's description it can't be told from the case.
      const spec = (
        await sources.recipes(link.producer).catch((error: unknown) => {
          if (error instanceof ProducerUnavailable || error instanceof ContractViolation) throw error;
          return null;
        })
      )?.recipes.find((r) => r.name === link.recipe);
      if (!spec) throw new CompositionError(409, `${link.producer} can't describe ${link.recipe} now, so its film's camera can't be told from its case: try again when the producer is ready.`);
      const isView = (k: string) => spec?.parameters.find((p) => p.name === k)?.role === "view";
      const fixed = experiment?.fixed ?? {};
      const set = Object.fromEntries(Object.entries(link.values).filter(([k, v]) => !isView(k) && JSON.stringify(fixed[k]) !== JSON.stringify(v)));
      const view = Object.fromEntries(Object.entries(link.values).filter(([k]) => isView(k)));
      const views = Object.keys(view).length ? { ...(experiment?.views ?? {}), [link.case.case]: view } : experiment?.views;
      experiment = parseExperiment({ ...(experiment ?? { recipe: link.recipe }), ...(views ? { views } : {}), cases: [...(experiment?.cases ?? []), { name: link.case.case, set, ...(Object.keys(view).length ? { view: link.case.case } : {}) }] });
      await files.saveExperiment(link.producer, link.case.experiment, experiment);
    }
    let combo;
    try {
      combo = expandExperiment(experiment).find((c) => c.name === link.case.case);
    } catch (error) {
      if (!(error instanceof ExperimentError)) throw error;
    }
    return { experiment, parameters: combo?.parameters ?? { ...(experiment.fixed ?? {}), ...experiment.cases!.find((c) => c.name === link.case.case)!.set } };
  }

  /** Films a linked footage's case again; once the film lands, every element of every scene of the composition naming it plays it (one change). */
  async function filmLinked(name: string, slot: string, link: LinkedFootage, requestedBy: "ui" | "cli" | "agent"): Promise<FilmJob> {
    const { experiment, parameters } = await caseOfLink(link);
    const job = enqueueAgain({ producer: link.producer, recipe: experiment.recipe, parameters, requestedBy }, `${link.case.experiment}/${link.case.case}`, await sources.homestudioCommit());
    sources.awaitFilm(`${link.producer}/${job.shot}`, async (landed) => {
      const filmed = landedShot(sources.producerOf(link.producer)?.shotsDir ?? "", landed, link.case.clip);
      if (filmed === null) return console.warn(`${name}: the film of ${job.shot} has no clip "${link.case.clip}": ${slot}'s footage is left as it was.`);
      await sources.compositions.putLinkedFootage(name, slot, link.ref, filmed, true);
      sources.filesChanged(name);
    });
    await sources.flush();
    return job;
  }

  app.get<{ Params: { name: string; slot: string } }>("/api/compositions/:name/scenes/:slot/footage", { config: { tool: FOOTAGE_TOOL } }, async (req, reply): Promise<SceneFootage | FastifyReply> => {
    try {
      const links = await sources.compositions.linkedFootage(req.params.name, req.params.slot);
      const described = new Map<string, DescribeResponse | null>();
      for (const producer of new Set(links.map((l) => l.producer))) described.set(producer, await sources.recipes(producer).catch(() => null));
      return { slot: req.params.slot, footage: links.map((l) => ({ ...l, parameters: described.get(l.producer)?.recipes.find((r) => r.name === l.recipe)?.parameters ?? null })) };
    } catch (error) {
      return compositionError(reply, error);
    }
  });

  const footageBody = {
    type: "object",
    required: ["case", "values"],
    additionalProperties: false,
    properties: { case: { type: "string", minLength: 3, maxLength: 300 }, values: { type: "object" }, refilm: { type: "boolean" }, requestedBy: { enum: ["ui", "cli", "agent"] } },
  } as const;
  app.put<{ Params: { name: string; slot: string }; Body: { case: string; values: Record<string, unknown>; refilm?: boolean; requestedBy?: "ui" | "cli" | "agent" } }>(
    "/api/compositions/:name/scenes/:slot/footage",
    { schema: { body: footageBody }, config: { tool: SET_FOOTAGE_TOOL } },
    async (req, reply): Promise<FootageAnswer | FastifyReply> => {
      const { name, slot } = req.params;
      try {
        const link = await sources.compositions.linkedFootageOf(name, slot, req.body.case);
        const producer = sources.adapterOf(link.producer);
        if (!producer) return notFound(reply, `No producer "${link.producer}".`);
        const { experiment } = await caseOfLink(link);
        const cases = (experiment.cases ?? []).map((c) => {
          if (c.name !== link.case.case) return c;
          const set = { ...c.set };
          for (const [k, v] of Object.entries(req.body.values)) {
            if (v === null) delete set[k];
            else set[k] = v;
          }
          return { ...c, set };
        });
        let parsed;
        try {
          parsed = parseExperiment({ ...experiment, cases });
        } catch (error) {
          if (error instanceof ExperimentError) return reply.code(422).send({ error: "unprocessable", message: [error.message, ...error.problems].join(" ") });
          throw error;
        }
        const combo = expandExperiment(parsed).find((c) => c.name === link.case.case);
        const problems: string[] = [];
        if (combo) {
          try {
            const answer = await producer.check({ recipe: parsed.recipe, parameters: combo.parameters });
            if (!answer.ok) problems.push(...answer.problems.map((p) => p.message));
          } catch (error) {
            // The producer can't check now (in Play, filming): saved as is; the queue checks it again before it films.
            if (!(error instanceof ProducerUnavailable)) throw error;
          }
        }
        // Saved whenever it parses, as an experiment is, so a value check refuses is kept to fix; only a passing one films.
        await files.saveExperiment(link.producer, link.case.experiment, parsed);
        const job = req.body.refilm && problems.length === 0 ? await filmLinked(name, slot, link, req.body.requestedBy ?? "agent") : null;
        return { footage: await sources.compositions.linkedFootageOf(name, slot, link.ref), problems, job };
      } catch (error) {
        return compositionError(reply, error);
      }
    },
  );

  const refilmFootageBody = { type: "object", required: ["case"], additionalProperties: false, properties: { case: { type: "string", minLength: 3, maxLength: 300 }, requestedBy: { enum: ["ui", "cli", "agent"] } } } as const;
  app.post<{ Params: { name: string; slot: string }; Body: { case: string; requestedBy?: "ui" | "cli" | "agent" } }>(
    "/api/compositions/:name/scenes/:slot/footage/refilm",
    { schema: { body: refilmFootageBody }, config: { tool: LINKED_TOOLS.refilm } },
    async (req, reply): Promise<FootageAnswer | FastifyReply> => {
      const { name, slot } = req.params;
      try {
        const link = await sources.compositions.linkedFootageOf(name, slot, req.body.case);
        const job = await filmLinked(name, slot, link, req.body.requestedBy ?? "agent");
        return reply.code(202).send({ footage: link, problems: [], job });
      } catch (error) {
        return compositionError(reply, error);
      }
    },
  );

  /**
   * A linked case filmed once more through the experiment's view for a format's shape (`tall` for 9:16): the case's own
   * values stay, the view's size and camera win. It lands as `<experiment>/<case>-in-<view>`, where the format's build finds it.
   */
  const passBody = { type: "object", required: ["case", "format"], additionalProperties: false, properties: { case: { type: "string", minLength: 3, maxLength: 300 }, format: { type: "string", pattern: "^\\d+x\\d+$" }, requestedBy: { enum: ["ui", "cli", "agent"] } } } as const;
  /** Whether the queue holds a pass film of `shot` (or its refilm, `<shot>-2`…) for the producer, waiting, being checked or filming. */
  function passIsFilming(producer: string, shot: string): boolean {
    const again = (s: string) => s === shot || (s.startsWith(`${shot}-`) && /^\d+$/.test(s.slice(shot.length + 1)));
    return queue.list().some((j) => j.producer === producer && again(j.shot) && ["queued", "checking", "filming"].includes(j.state));
  }

  /** Films one linked case (`ref`, read from scene `slot`) through the view for `formatId`'s shape, and lands nowhere: the format's build finds the pass in the producer's store. */
  async function filmLinkedPass(name: string, slot: string, ref: string, formatId: string, requestedBy: "ui" | "cli" | "agent", skipIfFilming = false): Promise<FilmJob> {
    const detail = await sources.compositions.read(name);
    const format = detail.formats.slice(1).find((f) => f.id === formatId);
    if (!format) throw new CompositionError(409, `${formatId} is "${name}"'s own shape or one it doesn't render in: a pass is filmed for another format.`);
    const link = await sources.compositions.linkedFootageOf(name, slot, ref);
    const { experiment } = await caseOfLink(link);
    const view = viewFor(format);
    // The experiment keeps the view by name, so the owner can tune its camera once for every case.
    const views = experiment.views?.[view.name] ? experiment.views : { ...(experiment.views ?? {}), [view.name]: { size: view.size } };
    if (views !== experiment.views) await files.saveExperiment(link.producer, link.case.experiment, { ...experiment, views });
    // The case's own values and the tall view's, never the case's own view: the view's camera is the pass's (as `filmPasses` has it).
    const caseSet = experiment.cases?.find((c) => c.name === link.case.case)?.set ?? {};
    const parameters = { ...(experiment.fixed ?? {}), ...caseSet, ...views[view.name] };
    const shot = passShot(link.case.experiment, link.case.case, view.name);
    const commit = await sources.homestudioCommit();
    // Checked here, with nothing awaited before the enqueue, so two overlapping Film alls can't both film the case.
    if (skipIfFilming && passIsFilming(link.producer, shot)) throw new CompositionError(409, "a pass is being filmed");
    const job = enqueueAgain({ producer: link.producer, recipe: experiment.recipe, parameters, requestedBy }, shot, commit);
    // Nothing to put in: the format's build finds the pass in the producer's store by its case.
    sources.awaitFilm(`${link.producer}/${job.shot}`, async () => sources.filesChanged(name));
    await sources.flush();
    return job;
  }

  app.post<{ Params: { name: string; slot: string }; Body: FootagePass }>(
    "/api/compositions/:name/scenes/:slot/footage/pass",
    { schema: { body: passBody } },
    async (req, reply) => {
      const { name, slot } = req.params;
      try {
        const job = await filmLinkedPass(name, slot, req.body.case, req.body.format, req.body.requestedBy ?? "agent");
        return reply.code(202).send({ job });
      } catch (error) {
        return compositionError(reply, error);
      }
    },
  );

  /** A format other than the composition's own, or the 404/409 that says why not. */
  async function otherFormat(name: string, formatId: string): Promise<void> {
    const formats = (await sources.compositions.read(name)).formats;
    if (!formats.some((f) => f.id === formatId)) throw new CompositionError(404, `"${name}" has no format ${formatId}.`);
    if (formats[0]?.id === formatId) throw new CompositionError(409, `${formatId} is "${name}"'s own shape: a pass is filmed for another format.`);
  }

  /** What a format other than the composition's own needs: its game footage by case, and what is framed by crop. */
  app.get<{ Params: { name: string; format: string } }>("/api/compositions/:name/formats/:format/needs", { config: { tool: FORMAT_NEEDS_TOOL } }, async (req, reply): Promise<FormatNeeds | FastifyReply> => {
    try {
      await otherFormat(req.params.name, req.params.format);
      return needsOf(await sources.compositions.framing(req.params.name), req.params.format);
    } catch (error) {
      return compositionError(reply, error);
    }
  });

  /** The formats a Film all is running for now, `<composition>/<format>`. */
  const filmingAll = new Set<string>();
  /** Film all: one pass per case a format needs (none yet, or its case changed since), however many clips play it. */
  const formatPassesBody = { type: "object", additionalProperties: false, properties: { requestedBy: { enum: ["ui", "cli", "agent"] } } } as const;
  app.post<{ Params: { name: string; format: string }; Body: { requestedBy?: "ui" | "cli" | "agent" } | undefined }>(
    "/api/compositions/:name/formats/:format/passes",
    { schema: { body: formatPassesBody }, config: { tool: FORMAT_PASSES_TOOL } },
    async (req, reply) => {
      const { name, format: formatId } = req.params;
      // Set before anything is awaited: a second Film all for the same format while one runs films nothing.
      const key = `${name}/${formatId}`;
      const busy = filmingAll.has(key);
      if (!busy) filmingAll.add(key);
      try {
        await otherFormat(name, formatId);
        const format = (await sources.compositions.read(name)).formats.find((f) => f.id === formatId)!;
        const needs = needsOf(await sources.compositions.framing(name), formatId);
        const answer: FormatPassesAnswer = { queued: [], playing: needs.footage.filter((r) => r.state === "plays").length, skipped: [] };
        const wanted = needs.footage.filter((r) => r.state === "needs" || r.state === "outdated");
        if (busy) {
          for (const row of wanted) answer.skipped.push({ ref: row.ref, why: `Film all is already running for ${formatId}` });
          return reply.code(202).send(answer);
        }
        for (const row of wanted) {
          // A pass of this case already waiting or filming, or its refilm (`…-in-tall-2`).
          const at = parseCaseRef(row.ref);
          if (at && passIsFilming(at.producer, passShot(at.case.experiment, at.case.case, viewFor(format).name))) {
            answer.skipped.push({ ref: row.ref, why: "a pass is being filmed" });
            continue;
          }
          try {
            answer.queued.push({ ref: row.ref, job: await filmLinkedPass(name, row.clips[0]!.slot, row.ref, formatId, req.body?.requestedBy ?? "agent", true) });
          } catch (error) {
            // One case that can't be filmed doesn't stop the others.
            answer.skipped.push({ ref: row.ref, why: error instanceof Error ? error.message : String(error) });
          }
        }
        return reply.code(202).send(answer);
      } catch (error) {
        return compositionError(reply, error);
      } finally {
        if (!busy) filmingAll.delete(key);
      }
    },
  );

  /** Puts a film of a linked footage's case in, in its elements' place: its newest on offer, or one named. Only a film of its own case. */
  const useFilmBody = { type: "object", required: ["case"], additionalProperties: false, properties: { case: { type: "string", minLength: 3, maxLength: 300 }, shot: { type: "string", minLength: 1, maxLength: 300 } } } as const;
  app.post<{ Params: { name: string; slot: string }; Body: { case: string; shot?: string } }>(
    "/api/compositions/:name/scenes/:slot/footage/use",
    { schema: { body: useFilmBody }, config: { tool: LINKED_TOOLS.use } },
    async (req, reply) => {
      const { name, slot } = req.params;
      try {
        const link = await sources.compositions.linkedFootageOf(name, slot, req.body.case);
        const film = req.body.shot ?? link.newest;
        if (!film) return notFound(reply, `Case ${link.ref} has no film yet: refilm_footage films it.`);
        if (!(await sources.compositions.isFilmOfLink(link, film))) return reply.code(409).send({ error: "conflict", message: `"${film}" isn't a film of case ${link.ref}.` });
        const detail = await sources.compositions.putLinkedFootage(name, slot, link.ref, film);
        sources.filesChanged(name);
        return detail;
      } catch (error) {
        return compositionError(reply, error);
      }
    },
  );

  /** Queues a case's film into its folder, or the next free `-2`, `-3`… when it was filmed (or is queued) already. */
  function enqueueAgain(request: Omit<Parameters<FilmQueue["enqueue"]>[0], "shot">, shot: string, homestudio: string | null): FilmJob {
    for (let n = 1; ; n++) {
      try {
        return queue.enqueue({ ...request, shot: n === 1 ? shot : `${shot}-${n}` }, homestudio);
      } catch (error) {
        if (!(error instanceof FilmRequestError && error.status === 409) || n >= MAX_AGAIN) throw error;
      }
    }
  }

  return { addRecipeScene, saveCompositionCases };
}

/**
 * The shot a landed film puts in a scene: its own folder, or, for a take (which makes no folder of its own: its clips'
 * shots land beside it), the shot of the scene's clip, else (the case naming no clip) the take's first; null when the
 * case names a clip the film lacks, so the scene keeps what it plays.
 */
export function landedShot(shotsDir: string, job: FilmJob, clip: string | undefined): string | null {
  const shots = job.outcome?.state === "done" ? job.outcome.shots : undefined;
  const shot = clip === undefined ? shots?.[0] : shots?.find((s) => takeAndClip(s.manifest).clip === clip);
  if (clip !== undefined && shots?.length && !shot) return null;
  return shot ? path.relative(shotsDir, shot.folder).split(path.sep).join("/") : job.shot;
}

const REFILM_TOOL: ToolDeclaration = {
  name: "refilm", set: "film", undo: false,
  title: "Film footage again",
  description:
    "Films a composition's footage again from each scene's case, in the owner's app: with nothing said, only shots whose footage is missing (copied back from a film of their case when there is one); " +
    "`outdated` the shots whose recipe changed since they were filmed (the new film is offered, never swapped in); `shots` those shots, put back in when they land; `overwrite` every shot. " +
    "`format` films a format's own pass where a producer films its own view. Answers what was copied, queued and has no case.",
  openWorld: true,
  fixed: { requestedBy: "agent" },
  args: { shots: "Shot names, from `composition`'s footage.", format: "A format's id, for its own pass." },
};

const FOOTAGE_TOOL: ToolDeclaration = {
  name: "scene_footage", set: "film",
  title: "Read a scene's linked footage",
  description:
    "An authored scene's footage that names the case filming it (a `<video>` or still `<img>` with `data-case=\"<producer>:<experiment>/<case>\"`), one per case: " +
    "the elements playing it, the producer's shot they play now, the case's recipe and the values it films with, and the recipe's parameters (type, default, about; null when the producer can't say now). " +
    "Change them with `set_footage_parameters` (with `values: {}` and `refilm: true` it films the case as it is); swap the film an element plays with `footage_candidates` and `swap_footage`.",
  effect: "read",
};

const SET_FOOTAGE_TOOL: ToolDeclaration = {
  name: "set_footage_parameters", set: "film", undo: false,
  title: "Set a linked footage's parameters",
  description:
    "Changes the parameters of the case an authored scene's footage names (`scene_footage`): `values` over the case's own (a null takes one back to the experiment's or the recipe's default), saved in the producer's store and checked. " +
    "The footage doesn't change until it's filmed again: `refilm: true` films it at once in the owner's app when the check passes, and the new film plays in every element of every scene of the composition naming the case once it lands (one change Undo takes back).",
  openWorld: true,
  answers: false,
  fixed: { requestedBy: "agent" },
  args: { case: "The case as its elements write it, `game:playtest/open-title`.", values: "Parameter name to value, as `recipe` describes them; null takes one back.", refilm: "Film it again at once when the check passes." },
};



const FORMAT_NEEDS_TOOL: ToolDeclaration = {
  name: "format_needs", set: "camera",
  title: "What a format needs",
  description:
    "What a format other than the composition's own still needs: its game footage by case (a pass plays, is needed, is outdated, or the clip has no case) with where Auto's crop loses the action meanwhile, " +
    "and the clips and stills framed by crop.",
  effect: "read",
  args: { format: "A format id other than the composition's own, `9x16`." },
};

const FORMAT_PASSES_TOOL: ToolDeclaration = {
  name: "film_format_passes", set: "camera", undo: false,
  title: "Film all the passes a format needs",
  description:
    "Films every tall (or square) pass a format needs, one per case however many clips play it, through the experiment's view for the format's shape: the cases with none and those whose case changed since. " +
    "A case whose pass is being filmed is skipped. Nothing else is filmed; it waits on Hold like any film. Refused for the composition's own shape.",
  openWorld: true,
  answers: false,
  fixed: { requestedBy: "agent" },
  args: { format: "A format id other than the composition's own, `9x16`." },
};


/** The store's scenes producer: what "Make it a recipe" writes an authored scene into. */
export const SCENES = "scenes";


const SCENE_TOOL: ToolDeclaration = {
  name: "add_recipe_scene", set: "scenes",
  title: "Add a recipe as a scene",
  description:
    "Puts a recipe into a composition HomeStudio made as a new last scene: `set` (over the recipe's defaults; see `recipe` for its parameters and `check` first) is saved as a new case, " +
    "and the case is FILMED in the owner's app at once; the scene holds its place until the film lands. Only when the owner asks for a new scene. Brought-in compositions refuse it.",
  openWorld: true,
  fixed: { requestedBy: "agent" },
  args: { set: "Parameter name to value, over the recipe's defaults." },
};

/** 352: the studio's footage buttons that had no tool. */
const LINKED_TOOLS = {
  sceneRecipe: {
    name: "make_scene_recipe", set: "scenes",
    title: "Make a scene a recipe",
    description: "Turns a scene into a recipe scene of `recipe` (a producer's, from `recipe`): its footage is then filmed from that recipe and its parameters, and a film is queued. Answers the composition, the scene's slot, the recipe and the film job.",
    openWorld: true,
    fixed: { requestedBy: "agent" },
    args: { recipe: "A recipe's name." },
  },
  refilm: {
    name: "refilm_footage", set: "film", undo: false,
    title: "Film a linked footage's case again",
    description: "Films the case an authored scene's linked footage names (`case`, from `scene_footage`) again on its producer: the new film is offered, and `use_footage_film` puts it in. Answers the footage and the film job.",
    openWorld: true,
    fixed: { requestedBy: "agent" },
    args: { case: "The linked footage's case, from `scene_footage`." },
  },
  use: {
    name: "use_footage_film", set: "film",
    title: "Use a film of a linked footage's case",
    description: "Puts a film of a linked footage's case in, in its elements' place: its newest on offer, or `shot`. Only a film of its own case. One change Undo takes back.",
    args: { case: "The linked footage's case, from `scene_footage`.", shot: "A film of that case; its newest when left out." },
  },
  newer: {
    name: "use_newer_footage", set: "film",
    title: "Use a newer film of a shot's case",
    description: "Puts an offered newer film of a scene's shot's case in to play (`shot`, the film; the path's `shot`, the one it plays now, from `composition`'s footage), beside the films its scene holds, so the one it played stays a choice. One change Undo takes back.",
    input: { name: z.string().describe("A composition's name."), playing: z.string().describe("The shot it plays now, from `composition`'s footage."), shot: z.string().describe("The newer film to play.") },
    request: (args) => ({ params: { name: args.name, shot: args.playing }, body: { shot: args.shot } }),
  },
} satisfies Record<string, ToolDeclaration>;
