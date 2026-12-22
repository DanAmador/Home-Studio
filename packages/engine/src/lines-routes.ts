import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Line, LineKind, LinesAnswer } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { CompositionError } from "./compositions/record";
import type { Compositions } from "./compositions/compositions";
import { linesOfManifest, linesOfRows, parseDataJs, soundLines, wordLines } from "./compositions/take-lines";
import type { Library } from "./library";
import { LibraryError } from "./library";
import type { ResolvedProducer } from "./config";
import { shotFile } from "./shots";
import { trackReader, type TrackRoutesDeps } from "./tracks/routes";

/**
 * The one lines route (ticket 565, 566): `GET /api/lines?file=&kinds=&from=&to=` serves a file's timed lines, the file's own seconds,
 * and `GET /api/compositions/:name/script/lines?kinds=` those of every scene's file placed in the composition's.
 * A library recording (`<folder>/<file>`) serves its words (uncorrected: corrections live per composition) and its sounds;
 * a shot (`<producer>/<shot>`) serves its actions and steps. `…/script/lines`, not `…/lines`: that one is the Languages route.
 */
export interface LinesDeps extends Pick<TrackRoutesDeps, "library" | "store" | "recipeQueries"> {
  library: Library;
  compositions: Compositions;
  producerOf: (id: string) => ResolvedProducer | null;
}

const KINDS: LineKind[] = ["word", "action", "sound", "step"];
const NONE = "has neither a voice nor recorded actions, so it has no lines.";

/** The data of a composition's own copy of a scene's shot, or the producer's. */
type Reader = ReturnType<typeof makeReader>;

function makeReader(deps: LinesDeps) {
  const tracks = trackReader(deps);
  const takeOf = async (producer: string, shot: string, own?: { name: string; slot: string }): Promise<Line[]> => {
    const ref = `${producer}/${shot}`;
    const p = deps.producerOf(producer);
    // The composition's own film of it is what plays; the producer's shot is where it was filmed.
    const copy = own ? await deps.store.readText(`compositions/${own.name}/shots/${own.slot}/data.js`).catch(() => null) : null;
    const text = copy ?? (p ? await readFile((await shotFile(p, shot, "data")) ?? "\0", "utf8").catch(() => null) : null);
    const data = text ? parseDataJs(text) : null;
    const fromRows = data ? linesOfRows(ref, data) : [];
    if (fromRows.some((l) => l.kind === "action")) return fromRows;
    const manifestFile = p ? await shotFile(p, shot, "manifest") : null;
    const manifest = manifestFile ? ((await readFile(manifestFile, "utf8").then((t) => JSON.parse(t) as unknown, () => null)) as { fps?: unknown; actions?: unknown } | null) : null;
    return [...(manifest ? linesOfManifest(ref, manifest) : []), ...fromRows];
  };
  /** A recording's words and sounds: a voice's words, an audio-events track's stretches. A recording that is not in the library is a 404. */
  const recordingOf = async (rec: string, want: Set<LineKind>): Promise<Line[]> => {
    const out: Line[] = [];
    if (want.has("word")) out.push(...wordLines(rec, await deps.library.transcriptOf(rec).catch((e) => (e instanceof LibraryError && e.status === 404 && /no transcript/.test(e.message) ? { words: [] } : Promise.reject(e)))));
    if (want.has("sound")) {
      const track = (await tracks.read(rec)).set.tracks["audio-events"];
      if (track) out.push(...soundLines(rec, track));
    }
    return out;
  };
  return { takeOf, recordingOf };
}

/** The lines of one file by its ref: a library ref has a folder and a file (`folder/file.ext`), a shot ref a producer and a shot. */
async function linesOf(deps: LinesDeps, reader: Reader, file: string, want: Set<LineKind>): Promise<Line[]> {
  const [first = "", ...rest] = file.split("/");
  const shot = rest.join("/");
  if (deps.producerOf(first) && shot) return (await reader.takeOf(first, shot)).filter((l) => want.has(l.kind));
  return reader.recordingOf(file, want);
}

const kindsOf = (raw: string | undefined): Set<LineKind> => {
  const named = (raw ?? "").split(",").map((k) => k.trim()).filter((k): k is LineKind => (KINDS as string[]).includes(k));
  return new Set(named.length > 0 ? named : KINDS);
};

export function registerLinesRoutes(app: FastifyInstance, deps: LinesDeps): void {
  const reader = makeReader(deps);
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof LibraryError || error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    throw error;
  };
  const query = { type: "object", properties: { kinds: { type: "string" }, from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 } } } as const;

  app.get<{ Querystring: { file: string; kinds?: string; from?: number; to?: number } }>(
    "/api/lines",
    { schema: { querystring: { ...query, required: ["file"], properties: { ...query.properties, file: { type: "string", minLength: 3 } } } } },
    async (req, reply) => {
      try {
        const { file, from = 0, to = Infinity } = req.query;
        const all = await linesOf(deps, reader, file, kindsOf(req.query.kinds));
        const lines = all.filter((l) => l.end >= from && l.start < to);
        const answer: LinesAnswer = { file, lines, ...(all.length === 0 ? { note: `${file} ${NONE}` } : {}) };
        return answer;
      } catch (error) {
        return fail(reply, error);
      }
    },
  );

  const scriptQuery = { type: "object", properties: { kinds: { type: "string" } } } as const;

  app.get<{ Params: { name: string }; Querystring: { kinds?: string } }>(
    "/api/compositions/:name/script/lines",
    {
      schema: { querystring: scriptQuery },
      config: {
        tool: {
          name: "script_lines", set: "studio",
          title: "Composition lines",
          description:
            "The composition's timed lines placed on its timeline: words, actions, sounds and steps, each with `at` and `until` in composition seconds, `slot` and `path`. Changes nothing.",
          effect: "read",
          args: { kinds: "Comma-separated line kinds (`word`, `action`, `sound`, `step`); every kind when left out." },
        },
      },
    },
    async (req, reply) => {
    try {
      const want = kindsOf(req.query.kinds);
      const detail = await deps.compositions.read(req.params.name);
      const lines: LinesAnswer["lines"] = [];
      for (const s of placedLeaves(detail.shotsInOrder)) {
        let own: Line[] = [];
        let file: string | null = null;
        if (s.recording) {
          file = s.recording;
          own = await reader.recordingOf(s.recording, want).catch(() => []);
          if (want.has("word")) {
            // The composition's corrections lie over the heard words.
            const kept = await deps.compositions.transcript(req.params.name, s.recording).catch(() => null);
            if (kept) own = [...wordLines(s.recording, kept), ...own.filter((l) => l.kind !== "word")];
          }
        } else if (s.producer && s.shot && !s.composition && !s.authored) {
          file = `${s.producer}/${s.shot}`;
          own = (await reader.takeOf(s.producer, s.shot, { name: req.params.name, slot: s.slot })).filter((l) => want.has(l.kind));
        }
        if (!file) continue;
        const rate = s.rate || 1;
        for (const l of own) {
          const from = s.start + (l.start - s.head) / rate;
          const to = s.start + (l.end - s.head) / rate;
          const edge = s.start + s.seconds;
          // A line that begins before the scene's head and runs into it plays from the scene's start, as a Script moment does.
          const kept = to > from ? to > s.start + 1e-6 && from < edge - 1e-6 : from >= s.start - 1e-6 && from < edge - 1e-6;
          if (!kept) continue;
          const at = Math.max(from, s.start);
          lines.push({ ...l, at: Math.round(at * 1000) / 1000, until: Math.round(Math.min(edge, Math.max(to, at)) * 1000) / 1000, slot: s.slot, path: [...(s.path ?? []), s.slot] });
        }
      }
      lines.sort((a, b) => a.at! - b.at!);
      const answer: LinesAnswer = { lines };
      return answer;
    } catch (error) {
      return fail(reply, error);
    }
  });
}
