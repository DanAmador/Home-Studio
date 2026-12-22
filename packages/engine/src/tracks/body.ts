import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Transcript } from "@homestudio/contract/api";
import type { FilmData, Segment, TrackEvent, TrackHead, TrackIndex, TrackKind } from "@homestudio/contract/tracks";

/** A library folder's sidecars live in this folder beside the recordings. */
export const META = ".meta";
/** The hop a curve is made at when its head doesn't say (154: 0.04 s). */
export const HOP = 0.04;

const KINDS: readonly TrackKind[] = ["words", "curve", "events", "segments", "regions"];

/** A words track's body is the library Transcript as it lies on disk; `speakers` names the segments track that says who spoke (154). */
export type WordsBody = Transcript & { speakers?: string };

/** One track's body as read, with the hash of its bytes (what `QueryAnswer.read` quotes). A curve's bytes are channel-major Uint8. */
export type LoadedBody = { hash: string } & (
  | { kind: "words"; transcript: WordsBody }
  | { kind: "curve"; bytes: Uint8Array }
  | { kind: "events"; events: TrackEvent[] }
  | { kind: "segments"; segments: Segment[] }
  | { kind: "regions"; data: FilmData }
);

/** What `<file>.tracks.json` and the bodies it names say now. */
export interface Loaded {
  recording: string;
  seconds: number;
  /** Heads that have a readable body, normalised: a curve's hop, start and frames and a regions track's rates always there. */
  heads: TrackHead[];
  bodies: Map<string, LoadedBody>;
  /** Heads that were left out, and why: a body missing or not what its kind says. */
  problems: { track: string; message: string }[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Parsed bodies by file, kept while the file's size and mtime are the same: a lane's curve is read once, not per bar move. */
const cache = new Map<string, { stamp: string; body: LoadedBody }>();
const CACHED = 48;

async function readBody(file: string, kind: TrackKind): Promise<LoadedBody> {
  const info = await stat(file);
  const stamp = `${info.mtimeMs}:${info.size}`;
  const key = `${kind}|${file}`;
  const hit = cache.get(key);
  if (hit?.stamp === stamp) return hit.body;
  const raw = await readFile(file);
  const hash = createHash("sha256").update(raw).digest("hex");
  let body: LoadedBody;
  if (kind === "curve") body = { kind, hash, bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) };
  else {
    const value = JSON.parse(raw.toString("utf8")) as unknown;
    if (kind === "words") {
      if (!isObject(value) || !Array.isArray(value.words)) throw new Error("a words body is a transcript with a words list");
      body = { kind, hash, transcript: value as unknown as WordsBody };
    } else if (kind === "regions") {
      if (!isObject(value) || !Array.isArray(value.rows)) throw new Error("a regions body is FilmData, with rows");
      body = { kind, hash, data: value as unknown as FilmData };
    } else {
      if (!Array.isArray(value)) throw new Error(`a ${kind} body is a list`);
      body = kind === "events" ? { kind, hash, events: value as TrackEvent[] } : { kind, hash, segments: value as Segment[] };
    }
  }
  cache.delete(key);
  cache.set(key, { stamp, body });
  if (cache.size > CACHED) cache.delete(cache.keys().next().value!);
  return body;
}

/**
 * A recording's tracks: `<meta>/<file>.tracks.json` and each body it names. A recording nothing has prepped has an
 * empty index. A head whose body is missing or isn't its kind's shape is left out and listed in `problems`, so the rest still reads.
 */
export async function loadTracks(meta: string, rec: string, seconds: number | null): Promise<Loaded> {
  const file = rec.slice(rec.indexOf("/") + 1);
  const text = await readFile(path.join(meta, `${file}.tracks.json`), "utf8").catch(() => null);
  const index = text === null ? null : (JSON.parse(text) as Partial<TrackIndex>);
  const out: Loaded = { recording: rec, seconds: index?.seconds || seconds || 0, heads: [], bodies: new Map(), problems: [] };
  for (const raw of Array.isArray(index?.tracks) ? index.tracks : []) {
    const id = typeof raw?.id === "string" ? raw.id : "";
    if (id === "" || !KINDS.includes(raw.kind) || typeof raw.file !== "string" || path.basename(raw.file) !== raw.file) {
      out.problems.push({ track: id, message: "its head has no id, a known kind or a plain file name" });
      continue;
    }
    if (out.bodies.has(id)) continue;
    try {
      const body = await readBody(path.join(meta, raw.file), raw.kind);
      out.heads.push(normalised(raw, body));
      out.bodies.set(id, body);
    } catch (error) {
      out.problems.push({ track: id, message: (error as NodeJS.ErrnoException).code === "ENOENT" ? `its body ${raw.file} is missing` : `its body ${raw.file} can't be read: ${(error as Error).message}` });
    }
  }
  return out;
}

/** A head with what its body can say filled in where the runner's index left it out. */
function normalised(head: TrackHead, body: LoadedBody): TrackHead {
  const labels = Array.isArray(head.labels) ? head.labels : [];
  if (head.kind === "curve" && body.kind === "curve") {
    const channels = Math.max(1, labels.length);
    const frames = Number.isInteger(head.frames) && head.frames > 0 && head.frames * channels <= body.bytes.length ? head.frames : Math.floor(body.bytes.length / channels);
    return { ...head, labels, hop: head.hop > 0 ? head.hop : HOP, start: Number.isFinite(head.start) ? head.start : 0, frames };
  }
  if (head.kind === "regions" && body.kind === "regions") {
    const fps = head.fps > 0 ? head.fps : body.data.fps || 30;
    return { ...head, labels, fps, sampleFps: head.sampleFps > 0 ? head.sampleFps : fps };
  }
  return { ...head, labels };
}
