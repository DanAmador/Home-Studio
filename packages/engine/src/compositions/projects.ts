import type { FastifyInstance, FastifyReply } from "fastify";
import { existsSync } from "node:fs";
import path from "node:path";
import * as z from "zod/v4";
import { PROJECT_KINDS, type CompositionSummary, type MadeBy, type NewProjectRequest, type ProjectEdit, type ProjectKind, type ProjectPick, type ProjectPicksRequest, type ProjectRecordings, type ProjectRequest, type ProjectsAnswer, type ProjectSource, type ProjectSummary, type ProjectWorkflow } from "@homestudio/contract/api";
import { kindOfName, LibraryError, type Library } from "../library";
import { madeByNow } from "../made-by";
import type { ToolDeclaration } from "../operations";
import type { Store } from "../store";
import { listRenders } from "../renders";
import { CompositionError, type Compositions } from "./compositions";

/**
 * Projects (gig-stress-test 347): what a piece of work is for, the top unit the owner finds his work by. Nothing is stored for
 * one but a composition's `meta:project` and a library folder's `project`: a project is the compositions that name it (or whose
 * footage's folder or producer gives it, `detail.list`) and the folders set in it or named it. Loose holds the compositions none gives one.
 */

export interface ProjectsDeps {
  compositions: Compositions;
  library: Library | null;
  rendersRoot: string;
  picks: ProjectPicks;
  /** A producer's shots folder and optional default brand kit, by its id; null for one the engine doesn't know. */
  producerOf: (id: string) => { shotsDir: string; name?: string; brand?: string | null } | null;
  /** Async lookup for a producer's default brand (e.g. from its module), when config doesn't name one. */
  producerBrand?: (id: string) => Promise<string | null>;
}

type StoredPick = ProjectPick & { madeBy: MadeBy };
interface StoredProject {
  madeBy: MadeBy;
  picks: StoredPick[];
  /** What it is called; unsaid until it is renamed (a project worked out from a folder is titled from its name). */
  title?: string;
  brand?: string;
  preset?: string;
  workflow?: ProjectWorkflow;
  kind?: ProjectKind;
  createdAt?: string;
}
interface ProjectsFile {
  projects: Record<string, StoredProject>;
}

/** A project's name made readable: dashes to spaces, the first letter capital (`gig-night` is `Gig night`). */
export const titleFromName = (name: string): string => {
  const words = name.replace(/-+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const FILE = "projects.json";
const samePick = (a: ProjectPick, b: ProjectPick) => (a.kind === "recording" ? b.kind === "recording" && a.recording === b.recording : b.kind === "shot" && a.producer === b.producer && a.shot === b.shot);

/** What a project picked (ADR 0010): `projects.json` at the store's root, written whole (staged, then renamed) one write at a time. A pick only points. */
export class ProjectPicks {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private store: Store) {}

  /** One write at a time: each reads the file as the one before left it. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async read(): Promise<ProjectsFile> {
    const said = await this.store.readJson<ProjectsFile>(FILE).catch(() => null);
    return said && typeof said.projects === "object" && said.projects ? said : { projects: {} };
  }

  /** A project with nothing in it (New project). Throws CompositionError 409 when `has` says a project of that name is there already. */
  make(name: string, has: (name: string) => Promise<boolean>, kind?: ProjectKind): Promise<void> {
    return this.serial(async () => {
      const file = await this.read();
      if (file.projects[name] || (await has(name))) throw new CompositionError(409, `There is a project "${name}" already.`);
      file.projects[name] = { madeBy: madeByNow(), picks: [], ...(kind ? { kind } : {}) };
      await this.store.writeJson(FILE, file);
    });
  }

  /**
   * A project's title, brand, preset and workflow changed (the entry made if it has none: a project worked out from a folder becomes
   * a stored one here). Nothing is written when nothing changes; `known` says whether `name` is a project without an entry.
   */
  edit(name: string, edit: ProjectEdit, known: boolean): Promise<boolean> {
    return this.serial(async () => {
      const file = await this.read();
      const before = file.projects[name];
      if (!before && !known) return false;
      const next: StoredProject = { ...(before ?? { madeBy: madeByNow(), picks: [] }) };
      const set = <K extends "brand" | "preset" | "workflow">(key: K, value: StoredProject[K] | null | undefined) => {
        if (value === undefined) return;
        if (value === null) delete next[key];
        else next[key] = value;
      };
      if (edit.title !== undefined) next.title = edit.title.trim();
      set("brand", edit.brand);
      set("preset", edit.preset);
      set("workflow", edit.workflow);
      if (edit.kind !== undefined) next.kind = edit.kind;
      if (before && JSON.stringify(before) === JSON.stringify(next)) return true;
      next.createdAt ??= next.madeBy.at;
      file.projects[name] = next;
      await this.store.writeJson(FILE, file);
      return true;
    });
  }

  /** Picks put in and taken out of `name`'s entry (made if it has none and something is put in); nothing is written when nothing changes. */
  change(name: string, add: ProjectPick[], remove: ProjectPick[]): Promise<void> {
    return this.serial(async () => {
      const file = await this.read();
      const before = file.projects[name];
      const picks = (before?.picks ?? []).filter((p) => !remove.some((r) => samePick(p, r)));
      let changed = picks.length !== (before?.picks.length ?? 0);
      for (const a of add) {
        if (picks.some((p) => samePick(p, a))) continue;
        picks.push({ ...a, madeBy: madeByNow() });
        changed = true;
      }
      if (!changed) return;
      file.projects[name] = { ...before, madeBy: before?.madeBy ?? madeByNow(), picks };
      await this.store.writeJson(FILE, file);
    });
  }

  /** A recording renamed or moved: every pick naming it names `to`, in every project; with `to` null it is gone, and so are those picks. */
  recordingMoved(from: string, to: string | null): Promise<void> {
    return this.serial(async () => {
      const file = await this.read();
      let changed = false;
      for (const entry of Object.values(file.projects)) {
        const next: StoredPick[] = [];
        for (const p of entry.picks) {
          if (p.kind !== "recording" || p.recording !== from) next.push(p);
          else {
            changed = true;
            if (to !== null && !next.some((q) => q.kind === "recording" && q.recording === to)) next.push({ ...p, recording: to });
          }
        }
        entry.picks = next;
      }
      if (changed) await this.store.writeJson(FILE, file);
    });
  }
}

/** A project with no kind chosen reads as what it holds: cuts make a show, a producer's footage a tutorial, else blank. */
const guessKind = (_compositions: number, cuts: number, fromProducer: boolean): ProjectKind => (cuts > 0 ? "show" : fromProducer ? "tutorial" : "blank");

/** Every project, the one with the latest work first, Loose last. */
export async function projects(deps: ProjectsDeps): Promise<ProjectsAnswer> {
  // The three reads wait on nothing of one another.
  const [listed, storedFile, library] = await Promise.all([deps.compositions.listed(), deps.picks.read(), deps.library ? deps.library.outline() : null]);
  const byName = new Map<string | null, { list: CompositionSummary[]; folders: ProjectSummary["folders"]; from: Set<ProjectSource> }>();
  const of = (name: string | null) => byName.get(name) ?? byName.set(name, { list: [], folders: [], from: new Set() }).get(name)!;
  const stored = storedFile.projects;
  for (const name of Object.keys(stored)) of(name);
  const recordings = new Map<string, boolean>();
  // Each one's own files are read once for all of it: its summary, its takes and its cuts.
  const whole = new Map(listed.map((l) => [l.summary.name, l]));
  for (const { summary: c } of listed) {
    const p = of(c.project);
    p.list.push(c);
    if (c.projectFrom) p.from.add(c.projectFrom);
  }
  for (const f of library ?? []) {
    const p = of(f.project ?? f.name);
    for (const r of f.recordings) recordings.set(r.path, r.missing);
    p.folders.push({ name: f.name, recordings: f.recordings.length });
    p.from.add("folder");
  }
  const out: ProjectSummary[] = [];
  for (const [name, p] of byName) {
    const list = p.list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    let lastRender: string | null = null;
    // Each composition's renders are listed at once, not one after another.
    for (const renders of await Promise.all(list.map((c) => listRenders(deps.rendersRoot, c.name))))
      for (const r of renders) if ((r.file !== null || (r.files?.length ?? 0) > 0) && r.startedAt > (lastRender ?? "")) lastRender = r.startedAt;
    // The filmed takes its compositions play: a scene with a producer's shot, each with whether its clip is on disk.
    const takes = (await Promise.all(list.map((c) => deps.compositions.takes(whole.get(c.name)!)))).flat();
    const entry = name === null ? undefined : stored[name];
    // A cut is a range in a composition's cuts.json, or a composition cut from a span that no range made.
    const ranged = list.reduce((n, c) => n + whole.get(c.name)!.cuts.length, 0);
    // A composition made in the producer's own project says that project itself; its producer still counts.
    const ofProducer = (c: CompositionSummary) => c.projectFrom === "producer" || (c.projectFrom === "meta" && !!c.producers[0] && (deps.producerOf(c.producers[0])?.name ?? c.producers[0]) === name);
    const producers = [...new Set(list.filter(ofProducer).map((c) => c.producers[0]!))];
    let defaultBrand = producers.map((id) => deps.producerOf(id)?.brand).find((b): b is string => !!b);
    if (!defaultBrand && deps.producerBrand) {
      for (const id of producers) {
        const b = await deps.producerBrand(id).catch(() => null);
        if (b) {
          defaultBrand = b;
          break;
        }
      }
    }
    const brand = entry?.brand ?? defaultBrand;
    out.push({
      name,
      id: name,
      ...(name === null ? {} : { kind: entry?.kind ?? guessKind(list.length, ranged + list.filter((c) => c.cut && !c.cut.source.cut).length, list.some(ofProducer)), ...(entry?.kind ? {} : { kindGuessed: true }) }),
      title: name === null ? "Loose" : (entry?.title ?? titleFromName(name)),
      ...(brand ? { brand } : {}),
      ...(entry?.preset ? { preset: entry.preset } : {}),
      ...(entry?.workflow ? { workflow: entry.workflow } : {}),
      createdAt: entry ? (entry.createdAt ?? entry.madeBy.at) : null,
      compositions: list.map((c) => c.name),
      cuts: ranged + list.filter((c) => c.cut && !c.cut.source.cut).length,
      folders: p.folders,
      producers,
      from: [...p.from].sort(),
      lastRender,
      updatedAt: list[0]?.updatedAt ?? null,
      takes,
      picks: (name === null ? [] : (stored[name]?.picks ?? [])).map((pick) => {
        const gone = pick.kind === "recording" ? recordings.get(pick.recording) !== false : !existsSync(path.join(deps.producerOf(pick.producer)?.shotsDir ?? "\0", pick.shot));
        return gone ? { ...pick, missing: true } : pick;
      }),
    });
  }
  const latest = (p: ProjectSummary) => [p.lastRender ?? "", p.updatedAt ?? ""].sort().pop()!;
  return { projects: out.sort((a, b) => (a.name === null ? 1 : b.name === null ? -1 : latest(b).localeCompare(latest(a)) || a.name.localeCompare(b.name))) };
}

/** `GET /api/projects-list` (the `projects` tool), and `PUT /api/compositions/:name/project` (`move_to_project`), which answers the composition's summary after, with what put it in its project. */
export function registerProjects(app: FastifyInstance, deps: ProjectsDeps): void {
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    throw error;
  };
  app.get("/api/projects-list", { config: { tool: TOOLS.projects } }, async () => projects(deps));
  // For the project's page alone, so no tool: the library's own answer waits until every recording is read, this one reads none.
  app.get<{ Params: { name: string } }>("/api/projects/:name/recordings", async (req): Promise<ProjectRecordings> => {
    const { name } = req.params;
    const stored = (await deps.picks.read()).projects;
    const picked = new Set((Object.hasOwn(stored, name) ? stored[name]!.picks : []).flatMap((p) => (p.kind === "recording" ? [p.recording] : [])));
    const folders = deps.library ? await deps.library.outline() : [];
    const held = folders.flatMap((f) => ((f.project ?? f.name) === name ? f.recordings : f.recordings.filter((r) => picked.has(r.path))));
    return { recordings: held.flatMap(({ path: at, missing }) => { const kind = kindOfName(at); return kind && !missing ? [{ path: at, kind }] : []; }) };
  });
  const nameOf = (raw: string) => {
    const name = raw.trim();
    if (name === "" || name.length > 100) throw new CompositionError(400, "A project's name is 1 to 100 characters.");
    return name;
  };
  /** Whether a composition names it or a library folder is in it (set, else its own name): what a project is without an entry. */
  const named = async (name: string) =>
    (await deps.compositions.list()).some((c) => c.project === name) || (deps.library ? (await deps.library.outline()).some((f) => (f.project ?? f.name) === name) : false);
  const pickShape = { type: "object", required: ["kind"], properties: { kind: { enum: ["recording", "shot"] }, recording: { type: "string", minLength: 3 }, producer: { type: "string", minLength: 1 }, shot: { type: "string", minLength: 1 } }, additionalProperties: false } as const;
  app.post<{ Body: NewProjectRequest }>("/api/projects", { schema: { body: { type: "object", required: ["name"], additionalProperties: false, properties: { name: { type: "string", minLength: 1, maxLength: 100 }, kind: { enum: PROJECT_KINDS } } } }, config: { tool: TOOLS.newProject } }, async (req, reply) => {
    try {
      const name = nameOf(req.body.name);
      await deps.picks.make(name, named, req.body.kind);
      return reply.code(201).send((await projects(deps)).projects.find((p) => p.name === name));
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.put<{ Params: { name: string }; Body: ProjectPicksRequest }>(
    "/api/projects/:name/picks",
    { schema: { body: { type: "object", additionalProperties: false, properties: { add: { type: "array", items: pickShape }, remove: { type: "array", items: pickShape } } } }, config: { tool: TOOLS.pick } },
    async (req, reply) => {
      try {
        const name = nameOf(req.params.name);
        const asked = (list: ProjectPick[] | undefined): ProjectPick[] =>
          (list ?? []).map((p) => {
            if (p.kind === "recording" && "recording" in p && typeof p.recording === "string" && !("producer" in p) && !("shot" in p)) return { kind: "recording", recording: p.recording };
            if (p.kind === "shot" && "producer" in p && "shot" in p && typeof p.producer === "string" && typeof p.shot === "string" && !("recording" in p)) return { kind: "shot", producer: p.producer, shot: p.shot };
            throw new CompositionError(400, 'A pick is { kind: "recording", recording } or { kind: "shot", producer, shot }.');
          });
        const add = asked(req.body.add);
        const remove = asked(req.body.remove);
        const known = (await named(name)) || Object.hasOwn((await deps.picks.read()).projects, name);
        if (!known && add.length === 0) throw new CompositionError(404, `There is no project "${name}".`);
        const inFolder = new Set<string>();
        const folders = deps.library ? await deps.library.outline() : [];
        for (const f of folders) if ((f.project ?? f.name) === name) inFolder.add(f.name);
        const fresh: ProjectPick[] = [];
        for (const p of add) {
          if (p.kind === "recording") {
            if (!deps.library) throw new CompositionError(404, "The library isn't on.");
            await deps.library.read(p.recording).catch((e: unknown) => {
              throw e instanceof LibraryError ? new CompositionError(e.status === 409 ? 409 : e.status === 404 ? 404 : 400, e.message) : e;
            });
            if (inFolder.has(p.recording.split("/")[0]!)) continue;
          } else {
            const dir = deps.producerOf(p.producer)?.shotsDir;
            if (!dir) throw new CompositionError(404, `There is no producer "${p.producer}".`);
            if (!existsSync(path.join(dir, p.shot))) throw new CompositionError(404, `${p.producer} has no shot "${p.shot}".`);
          }
          fresh.push(p);
        }
        await deps.picks.change(name, fresh, remove);
        return (await projects(deps)).projects.find((p) => p.name === name);
      } catch (error) {
        return fail(reply, error);
      }
    },
  );
  app.patch<{ Params: { name: string }; Body: ProjectEdit }>(
    "/api/projects/:name",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            title: { type: "string", minLength: 1, maxLength: 100 },
            brand: { type: ["string", "null"], minLength: 1, maxLength: 100 },
            preset: { type: ["string", "null"], minLength: 1, maxLength: 100 },
            kind: { enum: PROJECT_KINDS },
            workflow: { type: ["object", "null"], required: ["id"], additionalProperties: false, properties: { id: { type: "string", minLength: 1, maxLength: 100 }, preset: { type: "string", minLength: 1, maxLength: 100 } } },
          },
        },
      },
      config: { tool: TOOLS.edit },
    },
    async (req, reply) => {
      try {
        const name = nameOf(req.params.name);
        if (req.body.title !== undefined && req.body.title.trim() === "") throw new CompositionError(400, "A project's title is 1 to 100 characters.");
        const known = (await projects(deps)).projects.some((p) => p.name === name);
        if (!(await deps.picks.edit(name, req.body, known))) throw new CompositionError(404, `There is no project "${name}".`);
        return (await projects(deps)).projects.find((p) => p.name === name);
      } catch (error) {
        return fail(reply, error);
      }
    },
  );
  const body = { type: "object", required: ["project"], additionalProperties: false, properties: { project: { type: ["string", "null"], maxLength: 100 } } } as const;
  app.put<{ Params: { name: string }; Body: ProjectRequest }>("/api/compositions/:name/project", { schema: { body }, config: { tool: TOOLS.move } }, async (req, reply) => {
    try {
      await deps.compositions.setProject(req.params.name, req.body.project);
      const after = (await deps.compositions.list()).find((c) => c.name === req.params.name);
      if (!after) throw new CompositionError(404, `No composition "${req.params.name}".`);
      return after;
    } catch (error) {
      return fail(reply, error);
    }
  });
}

const PICK = z.union([
  z.object({ kind: z.literal("recording"), recording: z.string().describe("A library recording's name, `<folder>/<file>`, from `library`.") }),
  z.object({ kind: z.literal("shot"), producer: z.string().describe("A producer's id."), shot: z.string().describe("The shot's id: its folder under the producer's shots, `cover` or `exp/case`.") }),
]);

const TOOLS = {
  newProject: {
    name: "new_project", set: "projects",
    title: "New project",
    description: "Makes a project with nothing in it, to pick recordings and shots for (`pick_for_project`) before anything is cut. Refused (409) for a name a project has already: one from `projects`. Answers its summary.",
    args: { name: "The project's name, at most 100 characters.", kind: "Optional: show, tutorial, trailer or blank." },
  },
  pick: {
    name: "pick_for_project", set: "projects",
    title: "Pick for a project",
    description:
      "Puts single library recordings and producer shots in a project, or takes them out; a pick only points, nothing is copied or moved, and one recording or shot may be picked for several projects. " +
      "A recording in a folder the project already holds is listed once and not written. A recording that is renamed or moved keeps its pick under its new name; one taken out of the library loses it. " +
      "Answers the project's summary, `picks` listing each with who picked it and `missing` when what it points at is gone.",
    idempotent: true,
    input: {
      name: z.string().describe("The project's name, from `projects` (or `new_project`); a name no project has is made when something is put in."),
      add: z.array(PICK).optional().describe("What to put in."),
      remove: z.array(PICK).optional().describe("What to take out; one that isn't picked is left."),
    },
  },
  edit: {
    name: "edit_project", set: "projects",
    title: "Edit a project",
    description:
      "Renames a project (its title; its name, which compositions and folders point at, stays), or sets the brand and preset its runs start from, or the workflow it runs by default. A field left out stays; null takes a brand, preset or workflow off. " +
      "A project worked out from a folder or producer is stored by the first edit. Answers its summary; 404 for a name no project has.",
    idempotent: true,
    input: {
      name: z.string().describe("The project's name, from `projects`."),
      title: z.string().optional().describe("What it is called, 1 to 100 characters."),
      brand: z.string().nullable().optional().describe("The brand its runs look like; null to take it off."),
      preset: z.string().nullable().optional().describe("The preset its runs start from; null to take it off."),
      workflow: z.object({ id: z.string(), preset: z.string().optional() }).nullable().optional().describe("The workflow it runs by default and its preset; null to take it off."),
      kind: z.enum(["show", "tutorial", "trailer", "blank"]).optional().describe("What it is for: show (a recording in, clips out), tutorial (a producer's recipes in, a captioned film out), trailer (shots and a full timeline), blank."),
    },
  },
  projects: {
    name: "projects", set: "projects",
    title: "Projects",
    description:
      "Every project: what a piece of work is for (a gig, a tutorial series, a game), the top unit the owner finds his work by. Each lists its compositions (newest first), how many are cuts, its library folders " +
      "(with how many recordings each holds), the producers whose footage put compositions in it, `from` (what put them there: `meta`, a composition's own project set by `move_to_project`; `folder`, its footage's library folder; " +
      "`producer`, its footage's producer), when its newest render began and its newest change. A composition is in its own project, else its footage's folder's (that folder's project, else the folder's name), else its first producer's name. " +
      "`name` null is Loose: the compositions none of these gives a project. Latest work first, Loose last.",
    effect: "read",
  },
  move: {
    name: "move_to_project", set: "projects",
    title: "Move to project",
    description:
      "Moves a composition into a project by name (one from `projects`, or a new name, which makes that project): writes its `meta:project`, its other meta kept. One change Undo takes back; a render of it isn't made stale by it. " +
      "`project` null or empty takes the one it names off: it is then in its footage's project (its library folder's, else its producer's), else Loose. Answers the composition's summary, `project` and `projectFrom` saying where it is now and what put it there.",
    idempotent: true,
    args: { project: "The project's name, at most 100 characters; null or empty to take its own off." },
  },
} satisfies Record<string, ToolDeclaration>;
