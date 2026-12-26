import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { createStudioApi, type ResolvedProject } from "@hyperframes/studio-server";
import type { RenderJob, RenderQuality, RenderRequest } from "@homestudio/contract/api";
import { parseRange } from "../files";
import { formatId } from "./project";
import type { CompositionFolders } from "./record";

/**
 * HyperFrames' own element editing inside HomeStudio (ADR 0006). The studio's inspector (`@hyperframes/studio`'s
 * PropertyPanel and canvas overlay, in the UI over HomeStudio's player) reads and patches a project's files through
 * HyperFrames' studio API. The engine serves that API itself, in-process, at `/api/projects/*`, each composition one
 * project, its folder in the store; and once its writes pause, records what they changed as a change of the
 * composition's own, so Undo, Redo and a comment's `answeredBy` read it as any other.
 */

/** HomeStudio's own files in a composition's folder, which it writes and commits itself. */
const HOMESTUDIO_FILES = new Set(["composition.json", "comments.json", "delivery.json"]);

/** What a change says it changed: a scene's HTML by its name, the root's, or the file. */
export function editedMessage(name: string, files: string[]): string {
  const said = files.map((f) => (f === "index.html" ? "the root's HTML" : /^compositions\/([^/]+)\.html$/.test(f) ? `${/^compositions\/([^/]+)\.html$/.exec(f)![1]}'s HTML` : f));
  const named = said.length <= 2 ? said.join(" and ") : `${said.slice(0, 2).join(", ")} and ${said.length - 2} more ${said.length - 2 === 1 ? "file" : "files"}`;
  return `Composition: ${name}, ${named} edited in the inspector`;
}

/** What the bridge needs of HomeStudio's render queue: the owner's own way of asking for a render, and the lane's jobs to read and cancel. */
export interface StudioRenders {
  /** Queues a render as `POST /api/renders` does, the same job the owner's Export makes; answers the first job. Throws what the request is refused with. */
  queue(request: RenderRequest): Promise<RenderJob>;
  /** Cancels a job, as `POST /api/render-jobs/:id/cancel` does; throws when it has ended. */
  cancel(id: string): void;
  /** The job as the lane has it now, live or ended. */
  job(id: string): RenderJob | null;
  /** The finished render's mp4 where the lane wrote it, or null while it has none. */
  file(job: RenderJob): string | null;
  /** Deletes a finished render, as `DELETE /api/renders/:composition/:format/:id` does; throws `404` for one the lane hasn't and `409` for one still rendering. */
  remove(composition: string, format: string | null, render: string): Promise<void>;
}

/** HyperFrames' quality words onto HomeStudio's. */
const QUALITY: Record<string, RenderQuality> = { draft: "draft", standard: "looks", high: "delivery" };

/**
 * Why HomeStudio won't render what HyperFrames' render request asks for, or null when it can. A render here is the
 * whole cut of a composition in one of its declared formats (ADR 0003), as an mp4, as edited: what the request asks
 * beyond that is refused rather than dropped, so nothing is made that isn't what was asked for. The frame rate is
 * not checked: HyperFrames' route fills in 30 when the client names none, and the adapter cannot tell that from a choice.
 */
export function refusalOf(asked: { format?: unknown; composition?: unknown; variables?: unknown; resolution?: unknown }): string | null {
  const { format, composition, variables, resolution } = asked;
  if (typeof format === "string" && format !== "mp4")
    return `HyperFrames asked for a ${format} render. HomeStudio's renders are mp4 files (render.mp4), and a ${format} would not be the video it records, so nothing was queued.`;
  if (typeof resolution === "string" && resolution !== "" && resolution !== "auto")
    return `HyperFrames asked for the output resolution "${resolution}". A HomeStudio render is made at its format's own picture size and has no resolution to scale to, so nothing was queued rather than a render at another size.`;
  if (typeof variables === "object" && variables !== null && Object.keys(variables).length > 0)
    return `HyperFrames asked to override the composition's variables (${Object.keys(variables).join(", ")}). A HomeStudio render plays the composition as it is edited and takes no overrides, so nothing was queued rather than a render that ignores them.`;
  if (typeof composition === "string" && composition !== "" && composition !== "index.html")
    return `HyperFrames asked to render one file of the composition, "${composition}". A scene on its own is not a format of the composition: only its whole cut in one of its declared shapes is rendered, so nothing was queued. Render the composition itself.`;
  return null;
}

/**
 * A finished render's mp4 as a response whose body is read off the disk as it is sent, never held whole. The view
 * answers a `Range` as the renders' own route does (`parseRange`): `206` with the bytes asked for and the `Content-Range`
 * that says where they sit, `416` for a range past the end; the download is always the whole file, as an attachment.
 * The `Content-Length` is the number of bytes the body will carry, so the engine's reply can stay unchunked.
 */
function streamRender(request: Request, file: string, size: number, inline: boolean): Response {
  const headers: Record<string, string> = {
    "Content-Type": "video/mp4",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="render.mp4"`,
    "Cache-Control": "no-cache",
  };
  if (inline) headers["Accept-Ranges"] = "bytes";
  const range = inline ? parseRange(request.headers.get("range") ?? undefined, size) : null;
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  const [start, end] = range ? [range.start, range.end] : [0, size - 1];
  headers["Content-Length"] = String(size === 0 ? 0 : end - start + 1);
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  const status = range ? 206 : 200;
  // An empty file has no byte to read, and a `HEAD` is answered with the headers alone.
  if (size === 0 || request.method === "HEAD") return new Response(null, { status, headers });
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream<Uint8Array>, { status, headers });
}

const READS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Calls that write but change none of the composition's files: the picked element said to agents, renders, pictures of it. */
const NOT_EDITS = /^\/projects\/[^/]+\/(selection|render|renders|thumbnail)(\/|$)/;
/** How long a stream of writes may go on before what it changed is recorded anyway. */
const LONGEST_MS = 3000;

export class StudioBridge {
  private made: ReturnType<typeof createStudioApi> | null = null;
  /** The intervals the studio API started as it was made (its render jobs' clean-up), stopped as the engine closes. */
  private readonly intervals: ReturnType<typeof setInterval>[] = [];
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** When the first write not yet recorded came, by composition. */
  private readonly since = new Map<string, number>();
  private readonly flushing = new Map<string, Promise<void>>();
  /** The lane's job id for each render HyperFrames started here, by the id HyperFrames knows it as (its own `jobId`, never the lane's). */
  private readonly laneJobs = new Map<string, string>();

  constructor(
    private readonly io: CompositionFolders,
    /** Told once a change is recorded, so the page reads the composition again. */
    private readonly changed: (name: string) => void,
    /** How long writes must pause before what they changed is recorded, as one change. */
    private readonly quietMs = 500,
    /** HomeStudio's render queue, which a render asked for through HyperFrames' API joins. Without it none is rendered. */
    private readonly renders?: StudioRenders,
  ) {}

  /** The studio API, made on its first request: an engine nobody edits elements in starts none of it. */
  private get api(): ReturnType<typeof createStudioApi> {
    if (this.made) return this.made;
    const project = async (id: string): Promise<ResolvedProject | null> => {
      if (id !== path.basename(id) || id.startsWith(".")) return null;
      const record = await this.io.record(id).catch(() => null);
      return record ? { id, dir: this.io.folder(id), title: id } : null;
    };
    // The intervals it starts as it's made are noted, to stop with the engine.
    const own = globalThis.setInterval;
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const interval = own(...args);
      this.intervals.push(interval);
      return interval;
    }) as typeof setInterval;
    try {
      this.made = createStudioApi({
        listProjects: async () => (await Promise.all((await this.io.folders()).map(project))).filter((p): p is ResolvedProject => p !== null),
        resolveProject: project,
        // HomeStudio's player plays the composition; the studio API here only reads and edits its files.
        bundle: async () => null,
        lint: () => ({ findings: [] }),
        runtimeUrl: "",
        rendersDir: (p) => path.join(p.dir, "renders"),
        startRender: (opts) => this.startRender(opts),
      });
    } finally {
      globalThis.setInterval = own;
    }
    return this.made;
  }

  /**
   * Answers one request of HyperFrames' studio API (`/api/projects/<composition>/…`, given as `/projects/…`). A write
   * to a composition brought in from a producer is refused, as HomeStudio's own edits are; one that changes files
   * is recorded once writes to that composition pause.
   */
  async handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    // `/render/<job>/…` (a render's progress, cancel, view, delete) belongs to no composition's files.
    const name = pathname.startsWith("/projects/") ? decodeURIComponent(pathname.split("/")[2] ?? "") : "";
    if (request.method === "POST" && /^\/projects\/[^/]+\/render$/.test(pathname) && (await this.io.record(name).catch(() => null))) {
      // A render HomeStudio won't make is answered as the client error it is, before HyperFrames' route queues anything.
      const body = (await request.clone().json().catch(() => null)) as Record<string, unknown> | null;
      const refusal = body && typeof body === "object" ? refusalOf({ ...body, resolution: body.resolution }) : null;
      if (refusal) return Response.json({ error: refusal }, { status: 422 });
    }
    // HyperFrames' own delete unlinks `<its job id>.mp4` beside the output, and a HomeStudio render is a folder of its
    // own named for the render, so nothing there ever matches and the panel's button would say it deleted what it left.
    // A render it started here goes through the lane's own delete instead, found by the lane job HyperFrames' id stands
    // for; a job that is not the lane's is left to HyperFrames to answer.
    const deleting = request.method === "DELETE" ? /^\/render\/([^/]+)$/.exec(pathname) : null;
    if (deleting && this.renders) {
      const asked = decodeURIComponent(deleting[1]!);
      const job = this.laneJob(asked);
      if (job && !job.render) return Response.json({ error: `"${job.composition}" hasn't started rendering, so it has no render to delete: cancel it instead.` }, { status: 409 });
      if (job?.render) {
        try {
          await this.renders.remove(job.composition, job.format ?? null, job.render);
          this.laneJobs.delete(asked);
          return new Response(null, { status: 204 });
        } catch (error) {
          // The lane refuses with the status it means: `404` for a render it hasn't, `409` for one still rendering.
          const refused = (error as { status?: unknown } | undefined)?.status;
          const said = refused === 400 || refused === 404 || refused === 409 ? refused : 500;
          return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: said });
        }
      }
    }
    // HyperFrames' view and download read the whole render file into memory before answering, and its view advertises
    // byte ranges it then ignores. A render it started here is a real delivery render, maybe hundreds of megabytes, so
    // both stream the file instead, as the renders' own route does, and the view answers a `Range` with the bytes asked for.
    const reading = request.method === "GET" || request.method === "HEAD" ? /^\/render\/([^/]+)\/(view|download)$/.exec(pathname) : null;
    if (reading && this.renders) {
      const job = this.laneJob(decodeURIComponent(reading[1]!));
      const file = job ? this.renders.file(job) : null;
      const info = file ? await stat(file).catch(() => null) : null;
      if (file && info?.isFile()) return streamRender(request, file, info.size, reading[2] === "view");
    }
    const writes = !READS.has(request.method) && !NOT_EDITS.test(pathname);
    if (writes && name) {
      const record = await this.io.record(name).catch(() => null);
      const file = decodeURIComponent(pathname.split("/").slice(4).join("/"));
      if (HOMESTUDIO_FILES.has(file)) return Response.json({ error: "conflict", message: `${file} is HomeStudio's own record of "${name}"; it changes through HomeStudio.` }, { status: 409 });
      if (record?.source) return Response.json({ error: "conflict", message: `"${name}" was brought in from ${record.source.producer}'s ${record.source.path} as it was, so HomeStudio doesn't edit it.` }, { status: 409 });
      await this.io.ignoreStudio();
    }
    const response = await this.api.fetch(request);
    if (writes && name && response.ok) this.wrote(name);
    return response;
  }

  /** The lane's job for a render HyperFrames knows by its own job id, or null when the render is not one it started here. */
  private laneJob(asked: string): RenderJob | null {
    const laneId = this.laneJobs.get(asked);
    return laneId && this.renders ? this.renders.job(laneId) : null;
  }

  /**
   * A render asked for through HyperFrames' API (`POST /projects/:id/render`), made the owner's own way: one render job of
   * the composition's own format, in the render lane, that HyperFrames' state reads and cancels. The job is queued as
   * the owner's Export queues one (`POST /api/renders`), so it has the same rules, the same folder and the same record.
   * The state is read off the lane's job each time HyperFrames looks, so it can't drift from it; its output is the
   * render's own file, where the lane wrote it, and not a copy.
   */
  private startRender(opts: Parameters<Parameters<typeof createStudioApi>[0]["startRender"]>[0]): ReturnType<Parameters<typeof createStudioApi>[0]["startRender"]> {
    const { renders } = this;
    const failed = (error: string) => ({ id: opts.jobId, status: "failed" as const, progress: 0, error, outputPath: opts.outputPath });
    if (!renders) return failed("This engine has no render queue for HyperFrames' render to join, so nothing was queued.");
    const refusal = refusalOf({ format: opts.format, composition: opts.composition, variables: opts.variables, resolution: opts.outputResolution });
    if (refusal) return failed(refusal);
    let job: RenderJob | null = null;
    let failure: string | null = null;
    let withdrawn = false;
    // HyperFrames' route says a job is cancelled before it calls cancel(); it stays so until the lane ends the job.
    let said = false;
    const cancelJob = (id: string) => {
      try {
        renders.cancel(id);
      } catch {
        /* it ended already */
      }
    };
    void (async () => {
      const own = await this.io.ownSize(opts.project.id);
      return renders.queue({ composition: opts.project.id, quality: QUALITY[opts.quality] ?? "looks", formats: [formatId(own.width, own.height)], requestedBy: "ui" });
    })().then(
      (made) => {
        job = made;
        // HyperFrames knows this render by its own `jobId`, so its delete can find the lane's job again.
        this.laneJobs.set(opts.jobId, made.id);
        if (withdrawn) cancelJob(made.id);
      },
      (error: unknown) => {
        failure = error instanceof Error ? error.message : String(error);
      },
    );
    const now = (): RenderJob | null => (job ? (renders.job(job.id) ?? job) : null);
    return {
      id: opts.jobId,
      get status() {
        const at = now();
        if (failure !== null) return "failed";
        if (at?.state === "done") return "complete";
        if (at?.state === "failed" || at?.state === "cancelled") return at.state;
        return said ? "cancelled" : "rendering";
      },
      set status(value) {
        if (value === "cancelled") said = true;
      },
      get progress() {
        const at = now();
        return at?.state === "done" ? 100 : (at?.progress?.percent ?? 0);
      },
      get stage() {
        const at = now();
        return at?.progress?.phase ?? (at?.state === "queued" ? "Waiting for the renderer" : "Queueing");
      },
      get error() {
        return failure ?? now()?.error ?? undefined;
      },
      get outputPath() {
        const at = now();
        return (at && renders.file(at)) ?? opts.outputPath;
      },
      cancel: () => {
        withdrawn = true;
        if (job) cancelJob(job.id);
      },
    };
  }

  /** Records now what was written to `name` and not yet recorded. */
  flush(name: string): Promise<void> {
    const timer = this.timers.get(name);
    if (timer) clearTimeout(timer);
    this.timers.delete(name);
    this.since.delete(name);
    const run = (this.flushing.get(name) ?? Promise.resolve()).then(() =>
      this.io
        .one(
          name,
          async () => {
            await this.io.settle(name);
            await this.io.mix(name);
            const kept = await this.io.edits.outside(name, (files) => editedMessage(name, files).replace(/^Composition: [^,]+, /, ""), "studio");
            if (!kept) return false;
            await this.io.afterEdit(name);
            return true;
          },
          { outside: false },
        )
        .then(
          (recorded) => {
            if (recorded) this.changed(name);
          },
          (error: unknown) => console.error(`The inspector's change to ${name} wasn't recorded: ${error instanceof Error ? error.message : String(error)}`),
        ),
    );
    this.flushing.set(name, run);
    return run;
  }

  /** Commits what is waiting for every composition, and stops the studio API's intervals: as the engine closes. */
  async close(): Promise<void> {
    await Promise.all([...this.timers.keys()].map((name) => this.flush(name)));
    for (const interval of this.intervals.splice(0)) clearInterval(interval);
  }

  private wrote(name: string): void {
    const timer = this.timers.get(name);
    if (timer) clearTimeout(timer);
    const first = this.since.get(name) ?? Date.now();
    this.since.set(name, first);
    const wait = Math.max(0, Math.min(this.quietMs, first + LONGEST_MS - Date.now()));
    this.timers.set(
      name,
      setTimeout(() => void this.flush(name), wait),
    );
  }
}
