import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { openComposition } from "@hyperframes/sdk";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { CompositionDetail, CompositionShot, VariableValue } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import type { AppliedFormula, Formula, FormulaApplication, FormulaBlock, FormulaList, FormulaOverlay, FormulaStep, SaveFormula } from "@homestudio/contract/formulas";
import { VARIABLE_ID } from "@homestudio/contract/variables";
import { CatalogUnavailable } from "./catalog";
import { CompositionError } from "./compositions/record";
import { filesOf } from "./compositions/edits";
import { componentApplied, holderFile, isSceneHost, madeFromBlock, type NewOverlay } from "./compositions/root";
import { sceneRootOf } from "./compositions/scene-shots";
import { valuesOf } from "./compositions/variables";
import { SHOT_SEGMENT, slug } from "./experiments";
import { appliedAlready, mergeSnippet, mountSubcomposition, shapeOf } from "./hyperframes-apply";
import { addWithCli, asTemplate, type AddItem, InstallFailed, placedAt, rootNamed } from "./hyperframes-items";
import { Store, StoreError } from "./store";
import type { ToolDeclaration } from "./operations";

/**
 * Formulas (HomeStudio#125, map #118): what a composition is made of, saved under a name to use again. A formula is
 * the owner's and not one cut's, so it is kept in the store beside the compositions and not inside one.
 *
 * **Where.** `<store>/formulas/<id>.json`, one file per formula, written whole and atomically (`Store.writeJson`),
 * as the store holds everything else that is neither a composition nor footage: a hold, a mark, a recipe's shots,
 * the connections. One file each, and not one `formulas.json`, so that two saves of two formulas cannot lose each
 * other, a formula is a file the owner can read, move and commit by hand as the store's other JSON is, and a
 * listing is the folder. The id is the name made a file name (`slug`, the store's own rule for one), so two names
 * that differ in case or punctuation are one formula and a save over it asks first. It is not under
 * `compositions/`, whose folders are HyperFrames projects, and it is not in a composition's folder, which Undo,
 * copying and deleting a composition would each reach.
 *
 * **What a save reads.** Only what the composition says of itself (HomeStudio#123, #131, #143), walking its scenes
 * in the order of the cut at any depth: a scene whose own root says `data-block` is a block application, with the
 * second it starts at and how long it plays, the fit its host says (`data-fit`, and `data-fit-<format id>`) and the
 * values its host holds for the variables it declares (`data-variable-values`); each component its root lists in
 * `data-components`, in that order, follows as a component application to that scene. A scene no block made but a
 * component was applied to still keeps the components, found by its second. A scene that says neither is not in the
 * formula at all. Values and fits are carried only where there are any (147 of 210 blocks declare no variables, and
 * no component's can be set from here).
 *
 * **An empty composition is refused**, with a 400 that says why, and is not saved as an empty formula. A formula is
 * the thing re-applying reconciles a composition to, so an empty one would say "made of nothing" and a reconcile
 * could read it as a reason to take everything away; and nothing about a composition that holds no block and no
 * component is worth a name. Saving one is far likelier to be a mistake (the wrong composition, or one never
 * built from the registry) than a wish, and a refusal says so where an empty file would sit quietly in the list.
 */

export const FORMULAS = "formulas";

export class FormulaError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "FormulaError";
  }
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** A formula's id from the name it was given; null for a name with no letter or digit to make one of. */
export const idOf = (name: string): string | null => (/[a-z0-9]/i.test(name) ? slug(name) : null);

/** What a scene's host says of it, by slot: the attributes a formula reads (`data-fit*`, `data-variable-values` comes with the detail). */
export type Hosts = ReadonlyMap<string, Readonly<Record<string, string>>>;

/**
 * A fit as a scene's host says it, apart from the words it does not read: the shared `data-fit` where it is
 * `whole` or `fill`, and each format's own word by format id as the host says it.
 */
function fitsOf(host: Readonly<Record<string, string>> | undefined): Pick<FormulaBlock, "fit" | "fits"> {
  const shared = host?.["data-fit"];
  const own = Object.entries(host ?? {}).filter(([k]) => k.startsWith("data-fit-")).map(([k, v]): [string, string] => [k.slice("data-fit-".length), v]);
  return {
    ...(shared === "whole" || shared === "fill" ? { fit: shared } : {}),
    ...(own.length ? { fits: Object.fromEntries(own) } : {}),
  };
}

/**
 * The applications a composition is made of, in order: the heart of a save, pure so it is read without a store.
 * `hosts` is what the hosts of its scenes say, by slot (`hostsOf`); the rest is the composition's detail.
 */
export function applicationsOf(shots: readonly CompositionShot[], hosts: Hosts): FormulaApplication[] {
  const out: FormulaApplication[] = [];
  const walk = (level: readonly CompositionShot[], base: number) => {
    for (const s of [...level].sort((a, b) => a.start - b.start)) {
      const at = r3(base + s.start);
      let scene: { application: number } | { at: number; seconds: number } = { at, seconds: s.seconds };
      if (s.block) {
        scene = { application: out.length };
        const values = Object.keys(s.values ?? {}).length ? { values: { ...s.values } } : {};
        out.push({ kind: "block", block: s.block, at, seconds: s.seconds, ...fitsOf(hosts.get(s.slot)), ...values });
      }
      for (const component of s.components ?? []) out.push({ kind: "component", component, to: scene });
      // The blocks laid over it (HomeStudio#144), named the way a component names the scene it was applied to, and
      // carrying the offset into the scene rather than a second of the cut, which is how the mount itself records it.
      for (const o of s.overlays ?? []) out.push({ kind: "overlay", block: o.block, over: scene, start: o.at, seconds: o.seconds });
      // A holding scene's scenes start from its own start.
      if (s.scenes) walk(s.scenes, at);
    }
  };
  walk(shots, 0);
  return out;
}

/** What the hosts of a composition's scenes say now, by slot: `index.html`'s for the top level, and the holding scene's file for a scene inside one. */
export async function hostsOf(folder: string, shots: readonly CompositionShot[]): Promise<Hosts> {
  const files = new Map<string, Map<string, Readonly<Record<string, string>>>>();
  const hostsIn = async (rel: string) => {
    const known = files.get(rel);
    if (known) return known;
    const found = new Map<string, Readonly<Record<string, string>>>();
    const html = await readFile(path.join(folder, rel), "utf8").catch(() => "");
    if (html.includes("data-composition-src")) {
      for (const e of (await openComposition(html)).getElements()) {
        const slot = e.attributes["data-composition-id"];
        if (slot && isSceneHost(e.attributes) && !found.has(slot)) found.set(slot, e.attributes);
      }
    }
    files.set(rel, found);
    return found;
  };
  const out = new Map<string, Readonly<Record<string, string>>>();
  const walk = async (level: readonly CompositionShot[]) => {
    for (const s of level) {
      const holder = s.path?.at(-1);
      const host = (await hostsIn(holder ? holderFile(holder) : "index.html")).get(s.slot);
      if (host) out.set(s.slot, host);
      if (s.scenes) await walk(s.scenes);
    }
  };
  await walk(shots);
  return out;
}

/** What `Formulas` needs of the compositions: one read, and where one lives on disk. */
export interface FormulaSource {
  read(name: string): Promise<CompositionDetail>;
  folder(name: string): string;
}

export class Formulas {
  constructor(
    private readonly store: Store,
    private readonly source: FormulaSource,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private rel = (id: string) => `${FORMULAS}/${id}.json`;

  /** Every formula, by name. */
  async list(): Promise<FormulaList> {
    const files = (await this.store.list(FORMULAS)).filter((f) => f.endsWith(".json"));
    const formulas = (await Promise.all(files.map((f) => this.store.readJson<Formula>(`${FORMULAS}/${f}`)))).filter((f): f is Formula => f !== null);
    return { formulas: formulas.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id)) };
  }

  async read(id: string): Promise<Formula> {
    const found = SHOT_SEGMENT.test(id) ? await this.store.readJson<Formula>(this.rel(id)) : null;
    if (!found) throw new FormulaError(404, `No formula "${id}".`);
    return found;
  }

  /** What a composition is made of, read into a formula and saved under a name. */
  async save(request: SaveFormula): Promise<Formula> {
    const name = request.name.trim();
    const id = idOf(name);
    if (!id) throw new FormulaError(400, "Name the formula with at least one letter or digit.");
    const detail = await this.source.read(request.composition);
    const applications = applicationsOf(detail.shotsInOrder, await hostsOf(this.source.folder(request.composition), detail.shotsInOrder));
    if (!applications.length) {
      throw new FormulaError(400, `${request.composition} is made of no block and no component of HyperFrames' registry, so there is nothing to save: a formula says what a composition is made of, and a scene written by hand or filmed says nothing.`);
    }
    // Read before it is written over, so a file that isn't JSON stops the save and is never replaced unread.
    if ((await this.store.readJson<Formula>(this.rel(id))) && request.replace !== true) {
      throw new FormulaError(409, `A formula called "${id}" is saved already; send replace to save over it.`);
    }
    const formula: Formula = { id, name, from: request.composition, savedAt: this.now().toISOString(), applications };
    await this.store.writeJson(this.rel(id), formula);
    return formula;
  }

  /** A formula taken out of the store. One that isn't there is a 404, as a read of it is; what it was applied to keeps what it put there. */
  async remove(id: string): Promise<void> {
    await this.read(id);
    await this.store.remove(this.rel(id));
  }
}

/**
 * `GET /api/formulas`, `GET /api/formulas/:id`, `POST /api/formulas`, `DELETE /api/formulas/:id`, and `POST /api/compositions/:name/formulas/:id`,
 * which applies one (HomeStudio#126): the apply is under the composition, as the install of one of the registry's
 * items is, since it is a change of that composition and answers it as every other change does.
 */
export function registerFormulas(app: FastifyInstance, formulas: Formulas, apply: FormulaApply): void {
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof FormulaError || error instanceof CompositionError) {
        return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
      }
      // HyperFrames' own: the registry couldn't be read, or `add` couldn't be run or failed.
      if (error instanceof CatalogUnavailable) return reply.code(502).send({ error: "catalog_unavailable", message: error.message });
      if (error instanceof InstallFailed) return reply.code(502).send({ error: "install_failed", message: error.message });
      // A file in formulas/ that can't be read is a 409, never overwritten.
      if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
      throw error;
    }
  };
  const body = {
    type: "object",
    required: ["composition", "name"],
    additionalProperties: false,
    properties: { composition: { type: "string", minLength: 1, maxLength: 200 }, name: { type: "string", minLength: 1, maxLength: 100 }, replace: { type: "boolean" } },
  } as const;
  app.get("/api/formulas", async (_req, reply) => run(reply, () => formulas.list()));
  app.get<{ Params: { id: string } }>("/api/formulas/:id", async (req, reply) => run(reply, () => formulas.read(req.params.id)));
  app.post<{ Body: SaveFormula }>("/api/formulas", { schema: { body }, config: { tool: FORMULA_TOOLS.save } }, async (req, reply) => run(reply, async () => reply.code(201).send(await formulas.save(req.body))));
  app.delete<{ Params: { id: string } }>("/api/formulas/:id", async (req, reply) =>
    run(reply, async () => {
      await formulas.remove(req.params.id);
      return reply.code(204).send();
    }),
  );
  // Nothing to say beyond the two names: the formula is what is applied and it carries everything it applies.
  app.post<{ Params: { name: string; id: string } }>("/api/compositions/:name/formulas/:id", { config: { tool: FORMULA_TOOLS.apply } }, async (req, reply) => run(reply, () => apply.apply(req.params.name, req.params.id)));
}

/**
 * Applying a formula (HomeStudio#126): `POST /api/compositions/:name/formulas/:id` makes a composition say what the
 * formula says it is made of — installs what is missing, puts each block on the cut where the formula says, applies
 * the components to the right scenes and sets the values.
 *
 * **Applying twice leaves the composition as it was after the first time.** An application reconciles, and the
 * annotations are what it compares: a block the composition says it has (`data-block` on a scene's own root) is not
 * put on again, a component the scene says is applied to it (`data-components`) is not merged again. Not the files,
 * which an install leaves in the folder whether a scene plays them or not, and not the slots, which a scene is free
 * to be named anything by. That is what #123 put the annotations there for. So a second application finds every
 * piece said already, writes no file, and the composition's history records nothing: `editRead` keeps a change only
 * where a file differs, so there is nothing for Undo to take back and the answer says `changed: false`.
 *
 * **A drifted composition keeps its drift.** The owner may have moved the intro, trimmed it, grouped it into a
 * holding scene or deleted it, and may have typed other words into it. Applying the formula again then:
 * - **puts back only what is gone.** A block no scene says it was made from is put on the cut at the formula's
 *   second; a block some scene says it was made from stays exactly where that scene is.
 * - **never moves, retimes or refits what is there.** A formula's `at` and `seconds` are where the piece sat in the
 *   cut it was read from, and the cut it is applied to has its own order and its own lengths: moving a scene back
 *   would undo an edit the owner made on purpose and shift everything after it, and a formula is a list of what a
 *   composition is made of, not a cut. So position, length and fit are the cut's, and only a scene the formula puts
 *   on now is placed with the second, the length and the fit the formula records.
 * - **sets the values the formula names,** and leaves a value it does not name as it is. The values are the formula's
 *   own substance — "my devlog opener" is the title card *with these words* — so a formula whose words have changed
 *   writes them over the ones there, on the scene that is there, and never makes a second scene to hold them.
 * - **takes nothing away.** A scene the formula does not name is left alone, as is a component the formula does not
 *   name on a scene it does. A formula says what a composition is made of, not all it may hold, and a reconcile that
 *   removed things would make applying a formula to a finished cut a way to lose work.
 *
 * A formula's per-format fit (`fits`, `data-fit-<format id>`) is not written: a fit is made true by the transform
 * `syncHosts` writes from it (`syncFits`), which runs where a scene is placed and where the hosts are written again,
 * and there is no operation in a composition's queue that says a fit by itself, so the attribute written alone would
 * sit there with last change's transform under it. A block this puts on the cut is placed with the shared fit the
 * formula records, which the placement makes true; a format's own fit stays the owner's to say, as #131 left it.
 *
 * **A name the registry no longer has refuses the whole application**, with a 404 that names it, before anything is
 * installed or written. The names are all checked against one catalog read, so refusing costs nothing; a formula is
 * an ordered whole, where the outro belongs with the intro, and half of one applied leaves a composition that the
 * formula does not describe and that applying it again cannot finish, since every piece that did land reads as
 * applied already. What this cut has not got is another matter: a component whose scene is not in this composition,
 * or that cannot be merged into the scene it names, is skipped and said in its step, because the rest of the formula
 * is still true of this cut.
 *
 * **One application is one change.** Every install, placement, component and value lands inside one
 * `writeInFolder`, which runs in the composition's queue and records one change at the end (`editRead`), so Undo
 * takes the whole application back and never half of it. And because a write in the middle can fail, the folder's
 * files are read before the first one (`filesOf`, the history's own reading of a composition) and written back as
 * they were if any step throws, so an application that is refused leaves the composition exactly as it stood,
 * `composition.json` and the hosts with it, and no change is recorded at all.
 */

/** A scene's host as the files have it, and what its scene says it is made of: the cut flattened in its own order. */
export interface CutScene {
  slot: string;
  /** The second of the cut it starts at, and how long it plays: a holding scene's start added to its scenes'. */
  at: number;
  seconds: number;
  block?: string;
  components: string[];
  /** The blocks laid over it, by the registry's name: what tells an apply that a mount is there already (HomeStudio#146). */
  overlays: string[];
  values: Record<string, VariableValue>;
  /** The file its host is in: `index.html`, or the file of the holding scene it is inside. */
  file: string;
}

/** The cut flattened in its own order, at any depth, as a formula reads it (`applicationsOf`'s own walk). */
export function cutOf(shots: readonly CompositionShot[], base = 0, file = "index.html"): CutScene[] {
  const out: CutScene[] = [];
  for (const s of [...shots].sort((a, b) => a.start - b.start)) {
    const at = r3(base + s.start);
    out.push({ slot: s.slot, at, seconds: s.seconds, ...(s.block ? { block: s.block } : {}), components: [...(s.components ?? [])], overlays: (s.overlays ?? []).map((o) => o.block), values: { ...(s.values ?? {}) }, file });
    if (s.scenes) out.push(...cutOf(s.scenes, at, holderFile(s.slot)));
  }
  return out;
}

/** The same second, as the cut's own rounding says it (`r3`). */
const sameSecond = (a: number, b: number) => Math.abs(a - b) < 0.0005;

/** A scene put on the cut and a scene's HTML rewritten, as `writeInFolder` hands them over. */
type Place = (scene: { slot: string; html: string; seconds: number; at?: number; fit?: "whole" | "fill" }) => Promise<void>;
type Rewrite = (slot: string, next: (html: string) => string | Promise<string>) => Promise<void>;
/** A block laid over a scene, as `writeInFolder` hands it over (HomeStudio#144): the overlay's own host and file. */
type Mount = (slot: string, overlay: NewOverlay) => Promise<{ slot: string; over: string; start: number; seconds: number }>;

/** What applying needs of the compositions beyond a read: the one change it all lands in, a scene's HTML, and a free slot. */
export interface FormulaApplySource extends FormulaSource {
  writeInFolder<T>(name: string, label: string, write: (folder: string, place: Place, edit: Rewrite, mount: Mount) => Promise<T>): Promise<{ result: T; composition: CompositionDetail }>;
  sceneHtml(name: string, slot: string): Promise<{ authored: boolean; html: string }>;
  freeSlotFor(name: string, base: string): Promise<string>;
}

/**
 * Every block and component the formula names, as the registry has it now: a name the registry has not got, or has
 * as the other kind, refuses the whole application before anything runs, and so does a formula whose own record
 * does not read (a component naming a block application that is not one, a value that cannot be a variable's).
 */
export function checkedAgainst(formula: Formula, items: readonly CatalogItem[]): Map<string, CatalogItem> {
  const byName = new Map<string, CatalogItem>();
  // By name, so a formula that names one lost item twice says it once.
  const missing = new Set<string>();
  const wrong = new Set<string>();
  for (const [i, a] of formula.applications.entries()) {
    const name = a.kind === "component" ? a.component : a.block;
    const item = items.find((x) => x.name === name);
    // An overlay is a block of the registry too: what the formula records of it is where it goes, not what it is.
    const wanted = a.kind === "overlay" ? "block" : a.kind;
    if (!item) missing.add(name);
    else if (item.type !== wanted) wrong.add(`${name} is a ${item.type} now and the formula has it as a ${wanted}`);
    else byName.set(name, item);
    // A component names the scene it went into and an overlay the scene it covers, both the same way and with the same rule.
    const names = a.kind === "component" ? a.to : a.kind === "overlay" ? a.over : null;
    if (names && "application" in names) {
      const made = formula.applications[names.application];
      if (names.application >= i || !made || made.kind !== "block") {
        const what = a.kind === "component" ? `applies "${name}" to` : `lays "${name}" over`;
        throw new FormulaError(400, `The formula "${formula.id}" ${what} the scene of application ${names.application}, which is not a block put on the cut before it, so nothing was applied.`);
      }
    }
    if (a.kind === "block") {
      for (const [id, v] of Object.entries(a.values ?? {})) {
        if (!VARIABLE_ID.test(id)) throw new FormulaError(400, `The formula "${formula.id}" gives "${a.block}" a value for "${id}", which can't name a variable, so nothing was applied.`);
        if (!["string", "number", "boolean"].includes(typeof v)) throw new FormulaError(400, `The formula "${formula.id}" gives "${a.block}"'s ${id} a value that is not a string, a number or a boolean, so nothing was applied.`);
      }
    }
  }
  if (missing.size || wrong.size) {
    const has = missing.size ? `has no ${[...missing].map((n) => `"${n}"`).join(", ")}` : "";
    throw new FormulaError(404, `HyperFrames' registry ${has}${missing.size && wrong.size ? ", and " : ""}${[...wrong].join(", ")}: the formula "${formula.id}" was not applied at all, and nothing was installed or put on the cut.`);
  }
  return byName;
}

/** The folder's files put back as they were, for an application that could not be finished: what was written goes, what was changed is written again. */
export async function putBack(folder: string, before: ReadonlyMap<string, Buffer>): Promise<void> {
  const now = await filesOf(folder);
  for (const rel of now.keys()) if (!before.has(rel)) await rm(path.join(folder, rel), { force: true });
  for (const [rel, was] of before) {
    if (now.get(rel)?.equals(was)) continue;
    await mkdir(path.dirname(path.join(folder, rel)), { recursive: true });
    await writeFile(path.join(folder, rel), was);
  }
}

/**
 * The values a scene's host holds, set to what the formula says: merged, so a value the formula does not name stays,
 * and written only where one differs, so an application that says what is said already writes no file and records no
 * change. The host is in `index.html`, or in the file of the holding scene the scene is inside, as `variables.ts`
 * writes them; the ids it wrote are answered.
 */
async function sayValues(folder: string, file: string, slot: string, values: Record<string, VariableValue>): Promise<string[]> {
  const rel = path.join(folder, file);
  const text = await readFile(rel, "utf8").catch(() => null);
  if (text === null) return [];
  const doc = await openComposition(text);
  const host = doc.getElements().find((e) => e.attributes["data-composition-id"] === slot && isSceneHost(e.attributes));
  if (!host) return [];
  const now = valuesOf(host.attributes["data-variable-values"]);
  const written = Object.entries(values).filter(([id, v]) => now[id] !== v).map(([id]) => id);
  if (!written.length) return [];
  doc.setAttribute(host.id, "data-variable-values", JSON.stringify({ ...now, ...values }));
  await writeFile(rel, doc.serialize());
  return written;
}

/** Applying a formula to a composition: one change, reconciling what the composition's annotations say it is made of. */
export class FormulaApply {
  constructor(
    private readonly formulas: Formulas,
    private readonly source: FormulaApplySource,
    private readonly catalog: { all(): Promise<CatalogItem[]> },
    private readonly add: AddItem = addWithCli,
  ) {}

  /** The formula applied to the composition, as one change: what each application came to, and the composition after. */
  async apply(composition: string, id: string): Promise<AppliedFormula> {
    const formula = await this.formulas.read(id);
    const items = await this.catalog.all();
    const byName = checkedAgainst(formula, items);
    const { result, composition: detail } = await this.source.writeInFolder(composition, `applied formula ${formula.name}`, async (folder, place, edit, mount) => {
      const before = await filesOf(folder);
      try {
        return await this.run(composition, formula, byName, folder, place, edit, mount);
      } catch (error) {
        // A step that cannot be finished leaves the composition as it stood: nothing is kept, and nothing recorded.
        await putBack(folder, before);
        throw error;
      }
    });
    const changed = result.files.length > 0 || result.steps.some((s) => s.placed || s.applied || s.values?.length);
    return { formula: { id: formula.id, name: formula.name }, steps: result.steps, changed, files: result.files, composition: detail };
  }

  /** Every application in the formula's order, inside the one change: the composition as it stands is read first, and is what each step compares itself with. */
  private async run(composition: string, formula: Formula, byName: Map<string, CatalogItem>, folder: string, place: Place, edit: Rewrite, mount: Mount): Promise<{ steps: FormulaStep[]; files: string[] }> {
    const detail = await this.source.read(composition);
    // The cut as the owner left it: a scene a component names by its second is found here, before this application
    // put anything on the cut and moved the seconds of what follows.
    const cut = cutOf(detail.shotsInOrder);
    const steps: FormulaStep[] = [];
    const files: string[] = [];
    /** The scene each block application reached, by its index: what a component applied to it names. */
    const scenes = new Map<number, { slot: string; file: string }>();
    /** The slots the applications have taken, so a formula naming one block twice reaches two scenes. */
    const taken = new Set<string>();
    /** What each scene says is applied to it, with what this application has merged in since. */
    const components = new Map(cut.map((s) => [s.slot, new Set(s.components)]));
    /** What each scene already has laid over it, with what this application has mounted since: the twice test for an overlay (HomeStudio#146). */
    const overlays = new Map(cut.map((s) => [s.slot, new Set(s.overlays)]));
    /** A block's own markup as it was before this application made a scene of it, so a second scene from it is made from the block and not from the first scene with whatever was merged into it. */
    const pages = new Map<string, string>();

    for (const [i, a] of formula.applications.entries()) {
      if (a.kind === "block") {
        const item = byName.get(a.block)!;
        const step: FormulaStep = { application: i, kind: "block", name: item.name };
        const said = cut.find((s) => s.block === item.name && !taken.has(s.slot));
        const scene = said ? { slot: said.slot, file: said.file } : { slot: await this.placeBlock(composition, item, a, folder, place, cut, pages, files), file: "index.html" };
        if (said) taken.add(said.slot);
        else {
          step.placed = true;
          components.set(scene.slot, new Set());
          overlays.set(scene.slot, new Set());
        }
        taken.add(scene.slot);
        scenes.set(i, scene);
        step.slot = scene.slot;
        const values = a.values && Object.keys(a.values).length ? await sayValues(folder, scene.file, scene.slot, a.values) : [];
        if (values.length) step.values = values;
        steps.push(step);
        continue;
      }
      if (a.kind === "overlay") {
        const item = byName.get(a.block)!;
        const step: FormulaStep = { application: i, kind: "overlay", name: item.name };
        const over = "application" in a.over ? scenes.get(a.over.application) : this.sceneAt(cut, a.over);
        if (!over) {
          step.skipped =
            "application" in a.over
              ? `the block of application ${a.over.application} reached no scene for it to go over.`
              : `"${composition}" has no scene playing ${a.over.seconds} s from ${a.over.at} s, the scene the formula lays "${item.name}" over, so it was not mounted anywhere.`;
          steps.push(step);
          continue;
        }
        step.over = over.slot;
        // Already over that scene: the annotation says so, which is what makes a second application change nothing.
        if (overlays.get(over.slot)?.has(item.name)) {
          steps.push(step);
          continue;
        }
        const mounted = await this.mountBlock(composition, item, a, over.slot, folder, mount, files);
        if (typeof mounted === "string") step.skipped = mounted;
        else {
          overlays.get(over.slot)?.add(item.name) ?? overlays.set(over.slot, new Set([item.name]));
          step.slot = mounted.slot;
          step.mounted = true;
        }
        steps.push(step);
        continue;
      }
      const item = byName.get(a.component)!;
      const step: FormulaStep = { application: i, kind: "component", name: item.name };
      const to = "application" in a.to ? scenes.get(a.to.application) : this.sceneAt(cut, a.to);
      if (!to) {
        step.skipped = "application" in a.to ? `the block of application ${a.to.application} reached no scene.` : `"${composition}" has no scene playing ${a.to.seconds} s from ${a.to.at} s, the scene no block made that the formula applies it to, so it was not applied anywhere.`;
        steps.push(step);
        continue;
      }
      step.slot = to.slot;
      if (components.get(to.slot)?.has(item.name)) {
        steps.push(step);
        continue;
      }
      const applied = await this.applyComponent(composition, item, to.slot, folder, edit, files);
      if (applied === true) {
        components.get(to.slot)?.add(item.name);
        step.applied = true;
      } else step.skipped = applied;
      steps.push(step);
    }
    return { steps, files };
  }

  /** The scene a component names by the second it plays at, a scene no block made: the one that starts there, its length preferred where two do. */
  private sceneAt(cut: readonly CutScene[], to: { at: number; seconds: number }): { slot: string; file: string } | undefined {
    const there = cut.filter((s) => sameSecond(s.at, to.at));
    const found = there.find((s) => sameSecond(s.seconds, to.seconds)) ?? there[0];
    return found && { slot: found.slot, file: found.file };
  }

  /**
   * A block the composition does not say it is made of, installed where it is not in the folder and put on the cut
   * as a scene at the formula's second, with the length and the fit the formula records: the registry ships a block
   * as a whole page, and a scene is a template whose root is named for its slot (`asTemplate`, `rootNamed`), saying
   * on its own root which block made it (`madeFromBlock`). Answers the slot it became.
   */
  private async placeBlock(composition: string, item: CatalogItem, a: FormulaBlock, folder: string, place: Place, cut: readonly CutScene[], pages: Map<string, string>, files: string[]): Promise<string> {
    const named = cut.find((s) => s.slot === item.name);
    if (named && named.block !== item.name) {
      throw new FormulaError(409, `"${composition}" has a scene called "${item.name}" that the block "${item.name}" did not make, and that is the file HyperFrames installs the block to: nothing was applied.`);
    }
    let page = pages.get(item.name);
    if (page === undefined) {
      let where = await placedAt(folder, item);
      if (!where) {
        const installed = await this.add(folder, item.name);
        files.push(...installed.written);
        where = await placedAt(folder, item);
      }
      if (!where) throw new InstallFailed(`HyperFrames' add wrote no file for the block "${item.name}".`);
      page = await readFile(path.join(folder, where), "utf8");
      pages.set(item.name, page);
    }
    const root = sceneRootOf(page);
    if (!root) throw new CompositionError(400, `The block "${item.name}" has no root (an element with data-composition-id), so it was not put on the cut.`);
    const seconds = a.seconds > 0 ? a.seconds : root.seconds > 0 ? root.seconds : (item.duration ?? 0);
    if (!(seconds > 0)) throw new CompositionError(400, `The block "${item.name}" does not say how long it lasts, so it was not put on the cut.`);
    const slot = await this.source.freeSlotFor(composition, item.name);
    await place({ slot, html: madeFromBlock(asTemplate(rootNamed(page, root.id, slot), slot), item.name), seconds, at: a.at, fit: a.fit ?? "whole" });
    return slot;
  }

  /**
   * A block laid **over** the scene, installed first where it is not in the folder (HomeStudio#146): the mount of
   * #144, reached through `writeInFolder`'s `mount`, so the overlay gets its host beside that scene's host and its
   * own file — and so a formula replaying a follow badge lays it over the scene it was over, instead of putting a
   * nine-second badge on black into the cut, which is what this did before.
   *
   * The formula's `start` is the offset into the scene and not a second of the cut, so it lands in the same place
   * in a cut whose scenes sit at other seconds; `syncOverlays` cuts the length to what this scene allows, which is
   * why a shorter scene here is not a refusal. Answers where it landed, or the words for why it could not.
   */
  private async mountBlock(composition: string, item: CatalogItem, a: FormulaOverlay, slot: string, folder: string, mount: Mount, files: string[]): Promise<{ slot: string } | string> {
    let where = await placedAt(folder, item);
    if (!where) {
      const installed = await this.add(folder, item.name);
      files.push(...installed.written);
      where = await placedAt(folder, item);
    }
    if (!where) throw new InstallFailed(`HyperFrames' add wrote no file for the block "${item.name}".`);
    const page = await readFile(path.join(folder, where), "utf8");
    const root = sceneRootOf(page);
    if (!root) throw new CompositionError(400, `The block "${item.name}" has no root (an element with data-composition-id), so it was not mounted over "${slot}".`);
    const seconds = a.seconds > 0 ? a.seconds : root.seconds > 0 ? root.seconds : (item.duration ?? 0);
    if (!(seconds > 0)) throw new CompositionError(400, `The block "${item.name}" does not say how long it lasts, so it was not mounted over "${slot}".`);
    try {
      const { slot: id } = await mount(slot, { block: item.name, at: a.start, seconds, file: (made: string) => asTemplate(rootNamed(page, root.id, made), made) });
      return { slot: id };
    } catch (error) {
      // A scene with nothing left at that second, or one that already holds it: the rest of the formula still runs.
      if (error instanceof CompositionError) return error.message;
      throw error;
    }
  }

  /**
   * A component merged into the scene, installed first where it is not in the folder: `hyperframes-apply.ts`'s own
   * reading of what the registry's components are and where each goes in a scene, as the apply route uses it.
   * True when it was applied; the words for why it was not, for a component this scene cannot take. The steps are
   * the apply route's (`hyperframes-items.ts`), which refuses with a status where this answers words and goes on
   * with the rest of the formula; the reading of the component is the one place's, and if a third caller ever wants
   * it, the walk from "where is its file" to "merge it and say so" is what to lift out of both.
   */
  private async applyComponent(composition: string, item: CatalogItem, slot: string, folder: string, edit: Rewrite, files: string[]): Promise<true | string> {
    const scene = await this.source.sceneHtml(composition, slot);
    if (!scene.authored) return `"${slot}" isn't an authored scene: its file is HomeStudio's own (its footage and cues), so nothing was merged into it.`;
    let where = await placedAt(folder, item);
    if (!where) {
      const installed = await this.add(folder, item.name);
      files.push(...installed.written);
      where = await placedAt(folder, item);
    }
    if (!where) throw new InstallFailed(`HyperFrames' add wrote no file for the component "${item.name}".`);
    const file = await readFile(path.join(folder, where), "utf8").catch(() => "");
    const shape = shapeOf(file);
    if (shape.kind === "page") return `the component "${item.name}" is a whole page with its own helpers and no template, which is read and rebuilt, not merged into a scene.`;
    if (shape.kind === "snippet" && !shape.markup && !shape.styles.length && !shape.scripts.length) return `the component "${item.name}" has nothing to merge: it is only a comment on how to build it.`;
    // The record is the annotation, and this is the markup: a scene that holds the component without saying so
    // (a block that ships with it) is not merged into a second time either.
    const holds = appliedAlready(scene.html, { name: item.name, shape });
    if (holds) return `"${slot}" holds ${holds} without saying it is made of it, so it was not merged in a second time.`;
    const seconds = sceneRootOf(scene.html)?.seconds ?? 0;
    await edit(slot, (html) => {
      const next = shape.kind === "snippet" ? mergeSnippet(html, shape) : mountSubcomposition(html, shape.id, where!, seconds > 0 ? seconds : 1, !!item.tags?.includes("background"));
      if (!next) throw new CompositionError(400, `"${slot}" has no root (an element with data-composition-id) to put the component in, so nothing was applied.`);
      return componentApplied(next, item.name);
    });
    return true;
  }
}

/** 352: the studio's formula buttons, as tools. */
const FORMULA_TOOLS = {
  save: {
    name: "save_formula", set: "cues",
    title: "Save a formula",
    description: "Saves a composition's look and structure as a formula named `name` (from the composition `composition`), to apply to another: `replace` writes over one of that name. Answers the formula.",
    args: { composition: "The composition it is saved from.", name: "The formula's name.", replace: "Write over a formula of that name." },
  },
  apply: {
    name: "apply_formula", set: "cues",
    title: "Apply a formula",
    description: "Applies a saved formula (`id`, from the formulas the page lists) to the composition: its look and structure, on the composition's own footage. One change Undo takes back.",
    args: { id: "The formula's id." },
  },
} satisfies Record<string, ToolDeclaration>;
