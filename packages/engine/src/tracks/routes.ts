import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import * as z from "zod/v4";
import type { RecordingPrep } from "@homestudio/contract/api";
import { answer, decimate, patchLabel, QueryError, evaluateNamed, type NamedTrackQuery, type SpanQuery, type TrackEdits } from "@homestudio/contract/tracks";
import { LibraryError, split } from "../library";
import type { ToolDeclaration } from "../operations";
import type { Store } from "../store";
import { StoreError } from "../store";
import { loadTracks, META } from "./body";
import { applyPatch, readEdits, relay, TrackError, writeEdits, type TrackEditPatch } from "./edits";
import { historyOf } from "./history";
import { readTracks, type TrackRead } from "./reader";
import { linesOf, SPAN_CAP, tracksBrief, withWordsOn, type LinesRequest } from "./tools";

// Edits are read, changed and written one at a time per recording, whoever writes them.
const locks = new Map<string, Promise<unknown>>();
function locked<T>(rec: string, work: () => Promise<T>): Promise<T> {
  const next = (locks.get(rec) ?? Promise.resolve()).then(work, work);
  const tail = next.catch(() => undefined);
  locks.set(rec, tail);
  void tail.then(() => locks.get(rec) === tail && locks.delete(rec));
  return next;
}

/** What the routes read: the library (its root and its recordings), the store the edits live in, and the recipe queries a recording is prepped by. */
export interface TrackRoutesDeps {
  /** `Library` itself fits: `root` is `<store>/library`, `read` answers a recording or throws a 404. */
  library: { root: string; read(rec: string): Promise<{ seconds: number | null; prep?: RecordingPrep | null }> };
  store: Store;
  /** The saved queries of the recipe(s) a recording is prepped by (`PrepRecipe.queries`); none until prep says (ticket 158). */
  recipeQueries?: (rec: string) => Promise<NamedTrackQuery[]> | NamedTrackQuery[];
  /** Told of each bit the owner retitled, so the shorts cut from it can take the new title (ticket 187); a failure is logged and never fails the edit. */
  retitled?: (rec: string, changes: BitRetitled[]) => Promise<unknown>;
}

/** A bit whose title the owner changed: its edges and the words it was called by before (its title, its id, its label's name), and what it is called now. */
export interface BitRetitled {
  from: number;
  to: number;
  was: string[];
  now: string;
}

/** The bits whose shown title differs between two readings of a recording's tracks. */
export function retitledBits(before: TrackRead, after: TrackRead): BitRetitled[] {
  const out: BitRetitled[] = [];
  for (const t of after.tracks) {
    if (t.kind !== "segments") continue;
    const was = before.tracks.find((x) => x.id === t.id);
    if (was?.kind !== "segments") continue;
    const calling = (track: typeof t, s: (typeof t.segments)[number]): string => s.title ?? track.names.find((n) => n.id === s.label)?.name ?? s.label;
    for (const s of t.segments) {
      const b = was.segments.find((x) => x.id === s.id);
      if (!b || (b.title ?? "") === (s.title ?? "")) continue;
      const now = calling(t, s);
      const old = [b.title, b.id, b.label, calling(was, b)].filter((x): x is string => !!x);
      if (!old.includes(now)) out.push({ from: b.start, to: b.end, was: old, now });
    }
  }
  return out;
}

/** The listing `GET …/tracks` answers: the heads with the owner's names, no bodies. */
export interface TracksListing {
  recording: string;
  seconds: number;
  tracks: (Omit<TrackRead["tracks"][number], "transcript" | "events" | "segments" | "data"> & { count?: number })[];
  /** Every query a ref may name: the recording's own, then the recipe's. */
  queries: NamedTrackQuery[];
  /** The recording's params by query handle. */
  params: TrackEdits["params"];
  lost: NonNullable<TrackEdits["lost"]>;
  problems: TrackRead["problems"];
  read: Record<string, string>;
}

export interface QueryBody {
  handle?: string;
  query?: SpanQuery;
  params?: Record<string, number>;
  /** Keep this many spans; `count` still says how many there are. */
  cap?: number;
  /** Say what is said in each span (`words`), for reading what a query found. */
  withWords?: boolean;
}

/**
 * What the routes (and the bits cut, `cut-bits.ts`) read a recording's tracks with: `loaded` the bodies and the library's
 * own view of the recording (its prep), `read` the tracks as they read with the owner's edits laid over and the recipe's queries.
 */
export function trackReader(deps: Pick<TrackRoutesDeps, "library" | "store" | "recipeQueries">) {
  const { library, store } = deps;
  const recipe = async (rec: string) => (await deps.recipeQueries?.(rec)) ?? [];
  /** The recording's bodies, loaded; a 404 when the library has no such recording. */
  const loaded = async (rec: string) => {
    const [folder] = split(rec);
    const info = await library.read(rec);
    return { loaded: await loadTracks(path.join(library.root, folder, META), rec, info.seconds), info };
  };
  const load = async (rec: string) => (await loaded(rec)).loaded;
  const read = async (rec: string): Promise<TrackRead> => readTracks(await load(rec), await readEdits(store, rec), await recipe(rec));
  return { recipe, loaded, load, read };
}

/**
 * The tracks routes (HomeStudio map prep-recipes, ticket 160), named as the library's are, by `<folder>/<file>`:
 * `GET …/tracks` the index with names, `GET …/tracks/:id` one track as read (its body with the owner's edits laid
 * over), `GET …/tracks/:id/curve/:label` a channel's bytes or, with `bins`, its max per bin, `POST …/tracks/query` a
 * saved or ad-hoc query read now, `PATCH …/tracks/edits` the owner's edits and `DELETE …/tracks/edits/lost` letting
 * lost ones go. Nothing here starts a job: a different bar is a different answer from the same bodies.
 * Claude reads them through three tools (ticket 164): `recording_tracks` (`GET …/track-brief`: what is there and how far
 * its prep is, no bodies), `track_query` (the query route, capped at 300 spans) and `track_lines` (`POST …/track-lines`:
 * the words as numbered lines with where a query's spans begin). A curve is never sent to it as numbers.
 */
export function registerTrackRoutes(app: FastifyInstance, deps: TrackRoutesDeps): void {
  const { store } = deps;
  const history = historyOf(store);
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof LibraryError || error instanceof TrackError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    if (error instanceof QueryError) return reply.code(400).send({ error: "bad_request", message: error.message });
    if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
    throw error;
  };
  type Which = { Params: { folder: string; file: string } };
  const at = (req: { params: { folder: string; file: string } }) => `${req.params.folder}/${req.params.file}`;

  const { recipe, loaded, load, read } = trackReader(deps);

  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      return fail(reply, error);
    }
  };

  app.get<Which>("/api/library/recordings/:folder/:file/tracks", async (req, reply) =>
    run(reply, async (): Promise<TracksListing> => {
      const r = await read(at(req));
      const tracks = r.tracks.map((t) => {
        const { transcript, events, segments, data, ...head } = t as typeof t & { transcript?: { words: unknown[] }; events?: unknown[]; segments?: unknown[]; data?: { rows: unknown[] } };
        const count = transcript?.words.length ?? events?.length ?? segments?.length ?? data?.rows.length;
        return { ...head, ...(count !== undefined ? { count } : {}) };
      });
      return { recording: r.recording, seconds: r.seconds, tracks, queries: r.set.queries ?? [], params: r.edits.params, lost: r.edits.lost ?? [], problems: r.problems, read: r.read };
    }),
  );

  app.get<Which & { Params: { id: string } }>("/api/library/recordings/:folder/:file/tracks/:id", async (req, reply) =>
    run(reply, async () => {
      const found = (await read(at(req))).tracks.find((t) => t.id === req.params.id);
      if (!found) throw new TrackError(404, `${at(req)} has no track "${req.params.id}".`);
      return found;
    }),
  );

  const curveQuery = {
    type: "object",
    properties: { bins: { type: "integer", minimum: 1, maximum: 100_000 }, from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 } },
  } as const;
  app.get<Which & { Params: { id: string; label: string }; Querystring: { bins?: number; from?: number; to?: number } }>(
    "/api/library/recordings/:folder/:file/tracks/:id/curve/:label",
    { schema: { querystring: curveQuery } },
    async (req, reply) =>
      run(reply, async () => {
        const rec = at(req);
        const r = await read(rec);
        const track = r.set.tracks[req.params.id];
        if (track?.kind !== "curve") throw new TrackError(404, `${rec} has no curve track "${req.params.id}".`);
        const want = req.params.label.toLowerCase();
        const label = track.labels.find((l) => l === req.params.label) ?? track.labels.find((l) => track.names?.some((n) => n.id === l && n.name?.toLowerCase() === want));
        if (label === undefined) throw new TrackError(404, `Track "${track.id}" has no channel "${req.params.label}".`);
        const i = track.labels.indexOf(label);
        const channel = track.bytes.subarray(i * track.frames, (i + 1) * track.frames);
        const { bins, from, to } = req.query;
        void reply.header("x-curve-hop", String(track.hop)).header("x-curve-start", String(track.start)).header("x-curve-frames", String(track.frames));
        if (bins === undefined) return reply.header("content-type", "application/octet-stream").send(Buffer.from(channel.buffer, channel.byteOffset, channel.byteLength));
        const lo = from === undefined ? 0 : Math.max(0, Math.floor((from - track.start) / track.hop));
        const hi = to === undefined ? track.frames : Math.min(track.frames, Math.ceil((to - track.start) / track.hop));
        const d = decimate(channel, bins, lo, hi, 1 / 255);
        const r3 = (x: number) => Math.round(x * 1000) / 1000;
        return { track: track.id, label, hop: track.hop, start: track.start, frames: track.frames, from: r3(track.start + lo * track.hop), to: r3(track.start + hi * track.hop), bins, min: Array.from(d.min, r3), max: Array.from(d.max, r3) };
      }),
  );

  const queryBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      handle: { type: "string", minLength: 1 },
      query: { type: "object", required: ["op"] },
      params: { type: "object", additionalProperties: { type: "number" } },
      cap: { type: "integer", minimum: 1 },
      withWords: { type: "boolean" },
    },
  } as const;
  app.post<Which & { Body: QueryBody }>("/api/library/recordings/:folder/:file/tracks/query", { schema: { body: queryBody }, config: { tool: TOOLS.query } }, async (req, reply) =>
    run(reply, async () => {
      const { handle, query, params, cap, withWords } = req.body;
      if ((handle === undefined) === (query === undefined)) throw new TrackError(400, "Name a saved query (handle) or give a query, not both and not neither.");
      const r = await read(at(req));
      const found = answer(r.set, { recording: at(req), handle, query, params, cap, read: r.read });
      return withWords ? withWordsOn(r.set, found) : found;
    }),
  );

  // What a recording's tracks are and how far its prep is, for Claude: no bodies, a curve as its peaks.
  app.get<Which>("/api/library/recordings/:folder/:file/track-brief", { config: { tool: TOOLS.brief } }, async (req, reply) =>
    run(reply, async () => {
      const rec = at(req);
      const { loaded: l, info } = await loaded(rec);
      return tracksBrief(readTracks(l, await readEdits(store, rec), await recipe(rec)), info.prep ?? null);
    }),
  );

  const linesBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      markers: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 8 },
      params: { type: "object", additionalProperties: { type: "object", additionalProperties: { type: "number" } } },
      from: { type: "number", minimum: 0 },
      to: { type: "number", minimum: 0 },
      track: { type: "string", minLength: 1 },
      gap: { type: "number", minimum: 0.1 },
      limit: { type: "integer", minimum: 1 },
      words: { type: "boolean" },
    },
  } as const;
  app.post<Which & { Body: LinesRequest | undefined }>("/api/library/recordings/:folder/:file/track-lines", { schema: { body: linesBody }, config: { tool: TOOLS.lines } }, async (req, reply) =>
    run(reply, async () => linesOf(await read(at(req)), req.body ?? {})),
  );

  const patchBody = {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      segments: { type: "object" },
      added: { type: "object" },
      labels: { type: "object" },
      params: { type: "object" },
      queries: { type: "object", additionalProperties: false, properties: { put: { type: "array" }, remove: { type: "array", items: { type: "string" } } } },
    },
  } as const;
  app.patch<Which & { Body: TrackEditPatch }>("/api/library/recordings/:folder/:file/tracks/edits", { schema: { body: patchBody }, config: { tool: TOOLS.editTracks } }, async (req, reply) =>
    run(reply, () =>
      locked(at(req), async () => {
        const rec = at(req);
        if (!Object.values(req.body ?? {}).some((v) => v !== undefined)) throw new TrackError(400, "Nothing to change: send segments, added, labels, params or queries.");
        const loaded = await load(rec);
        const queries = await recipe(rec);
        // The edits are found again on the bodies as they are first, so the patch is made on what they say now.
        const was = await readEdits(store, rec);
        const next = applyPatch(loaded, relay(loaded, was), req.body, queries);
        // A query the owner puts has to read: it is run on this recording before it is kept.
        const after = readTracks(loaded, next, queries);
        const set = after.set;
        for (const put of req.body.queries?.put ?? []) evaluateNamed(put.handle, set);
        await writeEdits(store, next);
        await history.record(rec, patchLabel(req.body), was, next);
        // The shorts cut from a bit the owner has now named take the name, as their own change (ticket 187).
        const changes = req.body.segments && deps.retitled ? retitledBits(readTracks(loaded, relay(loaded, was), queries), after) : [];
        if (changes.length > 0) await deps.retitled!(rec, changes).catch((error) => req.log.warn({ err: error }, "retitling the shorts of a bit failed"));
        return next;
      }),
    ),
  );

  app.delete<Which>("/api/library/recordings/:folder/:file/tracks/edits/lost", async (req, reply) =>
    run(reply, () =>
      locked(at(req), async () => {
        const rec = at(req);
        const was = await readEdits(store, rec);
        const next = relay(await load(rec), was);
        delete next.lost;
        await writeEdits(store, next);
        await history.record(rec, "lost edits let go", was, next);
        return next;
      }),
    ),
  );

  // Undo and Redo of the owner's edits on a recording's tracks, and the log of them (ticket 180). The stacks outlast a restart in `<file>.undo.json` beside the edits (ticket 190).
  app.get<Which>("/api/library/recordings/:folder/:file/tracks/edits/undo", async (req, reply) => run(reply, async () => ({ next: (await history.next(at(req))).undo })));
  app.get<Which>("/api/library/recordings/:folder/:file/tracks/edits/redo", async (req, reply) => run(reply, async () => ({ next: (await history.next(at(req))).redo })));
  app.post<Which>("/api/library/recordings/:folder/:file/tracks/edits/undo", { config: { tool: TOOLS.undoTracks } }, async (req, reply) => run(reply, () => locked(at(req), () => history.undo(at(req)))));
  app.post<Which>("/api/library/recordings/:folder/:file/tracks/edits/redo", { config: { tool: TOOLS.redoTracks } }, async (req, reply) => run(reply, () => locked(at(req), () => history.redo(at(req)))));
  app.get<Which & { Querystring: { limit?: number } }>(
    "/api/library/recordings/:folder/:file/tracks/edits/log",
    { schema: { querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 1000 } } } } },
    async (req, reply) => run(reply, async () => ({ entries: await history.entries(at(req), req.query.limit) })),
  );
}

/**
 * The owner's edits found again on a recording's bodies and written: what to run after a prep run has replaced them
 * (154), so a lost edit is recorded when the run happens and not only when it is next read.
 */
export function relayEdits(deps: Pick<TrackRoutesDeps, "library" | "store">, rec: string): Promise<TrackEdits> {
  return locked(rec, async () => {
    const [folder] = split(rec);
    const info = await deps.library.read(rec);
    const stored = await readEdits(deps.store, rec);
    const next = relay(await loadTracks(path.join(deps.library.root, folder, META), rec, info.seconds), stored);
    if (JSON.stringify(next) !== JSON.stringify(stored)) {
      await writeEdits(deps.store, next);
      // What Undo would write no longer matches what the run's re-lay left.
      await historyOf(deps.store).forget(rec);
    }
    return next;
  });
}

/** `<folder>/<file>` as the routes take it: the folder is up to the first slash. */
const where = (args: Record<string, unknown>) => {
  const rec = String(args.recording ?? "");
  const i = rec.indexOf("/");
  return { folder: i < 0 ? rec : rec.slice(0, i), file: i < 0 ? "" : rec.slice(i + 1) };
};
const recordingArg = z.string().describe("`<folder>/<file>`, from `library`.");

const TOOLS = {
  brief: {
    name: "recording_tracks", set: "library",
    title: "A recording's tracks",
    description:
      "What the prep learned of a library recording, in words and no bodies: each track (its words, its sounds, who speaks, its sections such as bits, who is in the picture) with its kind, who made it and when, a summary, its labels with the owner's names " +
      "(a speaker called Heckler, a region linked to a speaker) and a segments track whole (id, label, start, end, title, tags, in the recording's own seconds); a curve only as each channel's peak. " +
      "`queries` are the saved queries with their handles and the params they read now (a bar) and how many spans each finds; read them with `track_query`, or mark them in the text with `track_lines`. " +
      "`prep` says each step of the prep and how it stands, and `notReady` the steps stale, queued, running or failed: say so before cutting from them, and re-run with `prep { steps, force: true }`.",
    effect: "read",
    input: { recording: recordingArg },
    request: (args: Record<string, unknown>) => ({ params: where(args) }),
  },
  query: {
    name: "track_query", set: "library",
    title: "Query a recording's tracks",
    description:
      "Reads a saved query (`handle`, from `recording_tracks`) or an ad-hoc one (`query`, a tree of ops: spans, words, silences, above, minLength, mergeGaps, pad, and, or, not, near, within, link, score) now, over the recording's tracks as the owner has edited them: " +
      "the spans in the recording's own seconds (`start`, `end`, `label`, a segment's `ids`, `scores` and `rank` for a `score` query), how many there are and their seconds together. " +
      "`params` overrides the query's knobs for this call only (a bar), so a different bar is a different answer from the same bodies and nothing is run again. " +
      "At most 300 spans are answered (`cap` for fewer, `truncated` says there are more); `withWords` adds what is said in each span. Writes nothing.",
    effect: "read",
    input: {
      recording: recordingArg,
      handle: z.string().min(1).optional().describe("A saved query's handle, from `recording_tracks`. Give this or `query`."),
      query: z.record(z.string(), z.unknown()).optional().describe("An ad-hoc span query: `{ op: \"spans\", track: \"bits\" }`, `{ op: \"minLength\", of: …, seconds: 3 }`. Give this or `handle`."),
      params: z.record(z.string(), z.number()).optional().describe("Params of the saved query for this call, by name."),
      cap: z.number().int().min(1).max(SPAN_CAP).optional().describe(`Answer at most this many spans; ${SPAN_CAP} when left out.`),
      withWords: z.boolean().optional().describe("Add `words`, what is said in each span."),
    },
    request: (args: Record<string, unknown>) => ({ params: where(args), body: { handle: args.handle, query: args.query, params: args.params, cap: Math.min(Number(args.cap ?? SPAN_CAP), SPAN_CAP), withWords: args.withWords } }),
  },
  lines: {
    name: "track_lines", set: "library",
    title: "A recording's words as lines",
    description:
      "A recording's words as numbered lines, `12 3:41 <w120-w131> Heckler: …`, the way to read what was said: a line is a sentence, a pause or a change of speaker, and carries the speaker's name when a speakers track says who talked. " +
      "`<w120-w131>` are the ids of the line's first and last words (the ids run in order; `words: true` puts every word's id in front of it, `w123:so`): `cut_words` takes them as `from` and `to` (several runs go in its `runs`) to cut words out of the recording's voice on a composition, `edit_word` as `id`. " +
      "`markers` are saved queries (handles, from `recording_tracks`) whose spans are written into the text where each begins as `[HANDLE n s]`, n its place among that handle's spans and s its length in seconds, so a laugh stands at the end of the line it follows. " +
      "`from` and `to` (seconds of the recording) keep the lines that start in that range, and the line numbers are the whole transcript's either way; at most 400 lines come back, with `truncated` and `next` (the second to ask from) when there are more. Writes nothing.",
    effect: "read",
    input: {
      recording: recordingArg,
      markers: z.array(z.string().min(1)).max(8).optional().describe("Saved queries to mark in the text, by handle."),
      params: z.record(z.string(), z.record(z.string(), z.number())).optional().describe("Params for the markers for this call: `{ laughs: { bar: 0.4 } }`."),
      from: z.number().min(0).optional().describe("Seconds of the recording: lines that start at or after it."),
      to: z.number().min(0).optional().describe("Seconds of the recording: lines that start before it."),
      track: z.string().min(1).optional().describe("A words track's id, when the recording has more than one."),
      gap: z.number().min(0.1).optional().describe("A pause of this many seconds ends a line; 1 when left out."),
      limit: z.number().int().min(1).max(400).optional().describe("At most this many lines; 400 when left out."),
      words: z.boolean().optional().describe("Put every word's id in front of it, `w123:so`, to pick a run inside a line; a line carries only its first and last ids when left out."),
    },
    request: (args: Record<string, unknown>) => {
      const { recording: _recording, ...body } = args;
      return { params: where(args), body };
    },
  },
  // 352: the track bands' edits, as the Library page makes them.
  editTracks: {
    name: "edit_tracks", set: "library", undo: true,
    title: "Edit a recording's tracks",
    description:
      "Changes what the prep learned of a library recording, as the track bands do: `segments` (track id, then segment id: `{ start?, end?, title?, tags?, removed? }`), `added` (track id: segments drawn by hand, `{ label, start, end, title?, tags? }`), `labels` (track id, then label id: `{ name?, link? }`, a speaker's or a person's name), `params` (query handle, then param: a value, null for the recipe's) and `queries` (`put` named queries, `remove` by handle). " +
      "Each patch is one change `undo_track_edit` takes back. Answers the recording's edits as they are now. Read `recording_tracks` and `track_lines` first for ids and labels.",
    args: { folder: "The recording's folder, from `library`.", file: "The recording's file, from `library`." },
  },
  undoTracks: { name: "undo_track_edit", set: "library", title: "Undo a track edit", description: "Takes back the last edit of a library recording's tracks (by anyone), as the Library page's Undo does. Answers the edits after, and what it undid.", idempotent: false, args: { folder: "The recording's folder.", file: "The recording's file." } },
  redoTracks: { name: "redo_track_edit", set: "library", undo: true, title: "Redo a track edit", description: "Brings back the last track edit `undo_track_edit` took back on a library recording, while nothing changed since.", idempotent: false, args: { folder: "The recording's folder.", file: "The recording's file." } },
} satisfies Record<string, ToolDeclaration>;
